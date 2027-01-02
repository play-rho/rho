// std/toml: the TOML conformance corpus and the manifest conformance leg.
//
// The corpus is the official toml-test 1.0.0 set, vendored under
// std/tests/fixtures/toml (see its PROVENANCE.md): every valid case must
// parse to the tree its .json twin names, and every invalid case must
// return a ParseErr naming a reason. The transport is byte-exact: this
// file generates one rho driver with every fixture embedded as a hex
// string (the driver decodes the hex, parses, and prints a digest line
// per case), compiles the driver once through the real pipeline, runs it
// once, and checks the lines from the Node side. The digest captures the
// whole tree — key bytes, entry order (the parsed tree's sorted law),
// payloads, float bits through the shortest round-trip spelling, and the
// datetimes' normalized T/Z spellings the toml-test json files carry.
//
// The manifest leg rides the same driver: every rho.toml in this
// repository parses, and formatDoc∘parse is a fixed point whose reparse
// is equal — parse, format, reparse, reformat, compare.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  compileProject,
  generateDeclarations,
  instantiateRho,
} from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { driverLines, gatedDescribe, root, testsDir, rhoFloat } from "./std-test-shared.mjs";

const FIXTURES = join(testsDir, "fixtures", "toml");

/** The corpus: every vendored case, [relativeName, tomlBytes, jsonText?]. */
function loadCorpus() {
  const cases = [];
  const walk = (dir, rel) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = join(dir, entry.name);
      const relName = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(full, relName);
      } else if (entry.name.endsWith(".toml")) {
        const tomlBytes = readFileSync(full);
        const jsonPath = full.replace(/\.toml$/, ".json");
        const jsonText = existsSync(jsonPath) ? readFileSync(jsonPath, "utf8") : undefined;
        cases.push([relName.replace(/\.toml$/, ""), tomlBytes, jsonText]);
      }
    }
  };
  walk(FIXTURES, "");
  return cases;
}

/** The repo's own manifests, [displayPath, bytes]. */
function loadManifests() {
  const out = [];
  const skip = (dir, name) => name === "node_modules" || name === "target" || name === "dist" || name === "fixtures";
  const walk = (dir, rel) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.isDirectory()) {
        if (!skip(dir, entry.name)) walk(join(dir, entry.name), rel === "" ? entry.name : `${rel}/${entry.name}`);
      } else if (entry.name === "rho.toml") {
        out.push([rel === "" ? "rho.toml" : `${rel}/rho.toml`, readFileSync(join(dir, entry.name))]);
      }
    }
  };
  walk(root, "");
  return out;
}

// The digest's float text: the exact spelling the rho driver's Show law
// prints — the std-test-shared twin for finite values, the specials by
// name (a NaN's sign is not representable; every spelling parses to the
// one NaN).
function floatText(v) {
  if (Number.isNaN(v)) return "nan";
  if (v === Infinity) return "inf";
  if (v === -Infinity) return "-inf";
  // The corpus's zero law: every zero spelling digests positive — the
  // fixture json carries "0" for all of them.
  if (v === 0) return "0.0";
  return rhoFloat(v);
}

// The fixture json's float strings spell inf/nan in TOML's own words
// ("inf", "+Inf", "-nan") — not JavaScript's — so the read names them.
function numOf(s) {
  const t = String(s).trim().toLowerCase();
  if (t === "inf" || t === "+inf") return Infinity;
  if (t === "-inf") return -Infinity;
  if (t === "nan" || t === "+nan" || t === "-nan") return NaN;
  return Number(s);
}

/** The expected digest of a toml-test json tree. */
function digestOf(j) {
  if (Array.isArray(j)) {
    return `a(${j.map(digestOf).join(",")})`;
  }
  if (j !== null && typeof j === "object" && typeof j.type === "string") {
    switch (j.type) {
      case "string":
        return `s:${Buffer.from(j.value, "utf8").toString("hex")}`;
      case "integer":
        return `i:${BigInt(j.value)}`;
      case "float":
        return `f:${floatText(numOf(j.value))}`;
      case "bool":
        return `b:${j.value}`;
      case "datetime":
      case "datetime-local":
      case "date-local":
      case "time-local":
        return `d:${Buffer.from(j.value, "utf8").toString("hex")}`;
      default:
        throw new Error(`unknown leaf type ${j.type}`);
    }
  }
  const keys = Object.keys(j).sort((a, b) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8")));
  return `t(${keys.map((k) => `${Buffer.from(k, "utf8").toString("hex")}=${digestOf(j[k])}`).join(",")})`;
}

/** The generated driver: one runOne line per corpus case, one
    checkManifest line per repo manifest. */
function driverSource(corpus, manifests) {
  const parts = [];
  parts.push(`import "std/toml";

// The corpus runner: hex in, one digest line out per case. The hex
// spelling is the byte-exact transport (fixtures may carry raw control
// bytes or invalid UTF-8); the driver never executes fixture content —
// it parses it.
fn hexVal(c: i32) -> i32 {
  if c >= 0x30 && c <= 0x39 {
    c - 0x30
  } else {
    if c >= 0x61 && c <= 0x66 {
      c - 0x61 + 10
    } else {
      c - 0x41 + 10
    }
  }
}

fn doc(s: string) -> Bytes {
  let cs = s.chars();
  let mut b: Bytes = Bytes.new(cs.len() / 2);
  let mut i = 0;
  while i < cs.len() {
    let hi = hexVal(cs[i] as i32);
    let lo = hexVal(cs[i + 1] as i32);
    b.push(hi * 16 + lo);
    i += 2;
  }
  b
}

fn hex(b: Bytes) -> string {
  let mut out = "";
  let digits = "0123456789abcdef".chars();
  let n = b.len();
  let mut i = 0;
  while i < n {
    let c = b[i];
    out = out + "\${digits[c >> 4 & 0xF] as char}" + "\${digits[c & 0xF] as char}";
    i += 1;
  }
  out
}

// The digest's datetime: the toml-test json files carry the normalized
// spellings — the date-time separator spelled T, the UTC offset Z — so
// the digest normalizes the same two positions (a space or lower-case t
// at the date-time seam, a lower-case z at the end).
fn normDt(b: Bytes) -> Bytes {
  let n = b.len();
  let mut out: Bytes = Bytes.new(n + 2);
  let mut i = 0;
  while i < n {
    let c = b[i];
    if i == 10 && (c == 0x20 || c == 0x74) {
      out.push(0x54);
      i += 1;
      continue;
    }
    if i == n - 1 && c == 0x7A {
      out.push(0x5A);
      i += 1;
      continue;
    }
    if c == 0x2E && i + 1 < n && b[i + 1] >= 0x30 && b[i + 1] <= 0x39 {
      // The fraction: the corpus's json spells at least three digits,
      // so a shorter run pads with zeros; a longer run rides as-is.
      out.push(c);
      i += 1;
      let mut count = 0;
      while i < n && b[i] >= 0x30 && b[i] <= 0x39 {
        out.push(b[i]);
        count += 1;
        i += 1;
      }
      while count < 3 {
        out.push(0x30);
        count += 1;
      }
      continue;
    }
    out.push(c);
    i += 1;
  }
  out
}

fn floatText(x: f64) -> string {
  if x != x {
    "f:nan"
  } else {
    if x == 1.0 / 0.0 {
      "f:inf"
    } else {
      if x == 0.0 - 1.0 / 0.0 {
        "f:-inf"
      } else {
        if x == 0.0 {
          "f:0.0"
        } else {
          "f:\${x}"
        }
      }
    }
  }
}

fn digest(v: toml.TomlValue) -> string {
  match v {
    toml.TomlValue.Table(entries) => {
      let mut out = "t(";
      let n = entries.len();
      let mut i = 0;
      while i < n {
        let e = entries[i];
        out = out + hex(e.key) + "=" + digest(e.val);
        if i + 1 < n {
          out = out + ",";
        }
        i += 1;
      }
      out + ")"
    },
    toml.TomlValue.Arr(items) => {
      let mut out = "a(";
      let n = items.len();
      let mut i = 0;
      while i < n {
        out = out + digest(items[i]);
        if i + 1 < n {
          out = out + ",";
        }
        i += 1;
      }
      out + ")"
    },
    toml.TomlValue.Str(s) => "s:" + hex(s),
    toml.TomlValue.Int(x) => "i:" + "\${x}",
    toml.TomlValue.Float(x) => floatText(x),
    toml.TomlValue.Bool(x) => {
      if x {
        "b:true"
      } else {
        "b:false"
      }
    },
    toml.TomlValue.Datetime(s) => "d:" + hex(normDt(s)),
    toml.TomlValue.Null => "null",
  }
}

fn runOne(name: string, d: Bytes) {
  let r = toml.parse(d);
  match r {
    Ok(v) => println(name + " " + digest(v)),
    Err(e) => println(name + " ERR " + e.msg),
  }
}

// The manifest conformance leg: parse, format, reparse, reformat — the
// fixed point and the value equality the repository's manifests must
// hold.
fn checkManifest(name: string, d: Bytes) {
  let r = toml.parse(d);
  match r {
    Err(e) => println(name + " PARSE-ERR " + e.msg),
    Ok(v) => {
      let f1 = v.formatDoc();
      let r2 = toml.parse(f1.intoBytes());
      match r2 {
        Err(e) => println(name + " REPARSE-ERR " + e.msg),
        Ok(v2) => {
          let f2 = v2.formatDoc();
          if f1 != f2 {
            println(name + " NOT-FIXED-POINT");
          } else {
            if v.equal(v2) {
              println(name + " OK");
            } else {
              println(name + " VALUE-DRIFT");
            }
          }
        },
      }
    },
  }
}

fn main() -> i32 {
`);
  for (const [name, bytes] of corpus) {
    parts.push(`  runOne("${name}", doc("${bytes.toString("hex")}"));\n`);
  }
  for (const [name, bytes] of manifests) {
    parts.push(`  checkManifest("${name}", doc("${bytes.toString("hex")}"));\n`);
  }
  parts.push("  0\n}\n");
  return parts.join("");
}

gatedDescribe("std/toml — the toml-test corpus and the manifest leg", () => {
  it("every vendored case rides the corpus and the repo's manifests are listed", () => {
    const corpus = loadCorpus();
    const valid = corpus.filter(([, , json]) => json !== undefined);
    const invalid = corpus.filter(([, , json]) => json === undefined);
    assert.ok(valid.length >= 150, `expected the vendored valid corpus, found ${valid.length}`);
    assert.ok(invalid.length >= 250, `expected the vendored invalid corpus, found ${invalid.length}`);
    const manifests = loadManifests();
    assert.ok(manifests.length >= 20, `expected the repository's rho.toml set, found ${manifests.length}`);
  });

  it("the valid corpus parses to its json tree; the invalid corpus refuses with a reason; every rho.toml re-formats to the fixed point", async () => {
    const corpus = loadCorpus();
    const manifests = loadManifests();
    const src = driverSource(corpus, manifests);
    const driverPath = join(testsDir, "toml_corpus.generated.rho");
    const project = compileProject(src, {
      path: driverPath,
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    assert.equal(
      project.result.ok,
      true,
      `the corpus driver must compile:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
    assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
    let out = "";
    const instance = await instantiateRho(project.result.wasm.slice(), (chunk, fd) => {
      if (fd === 1) out += chunk;
    });
    instance.exports.main();
    assert.equal(instance.exports.__rho_live_objects(), 0, "the corpus run must end leak-free");

    const lines = out.split("\n").filter((l) => l !== "");
    assert.equal(lines.length, corpus.length + manifests.length, "one line per case and per manifest");

    const byName = new Map(corpus.map(([name]) => [name, undefined]));
    const byDigest = new Map();
    for (const [name, , json] of corpus) {
      if (json !== undefined) byDigest.set(name, digestOf(JSON.parse(json)));
    }
    const manifestNames = new Set(manifests.map(([name]) => name));
    let manifestCount = 0;
    const failures = [];
    for (const line of lines) {
      const at = line.indexOf(" ");
      assert.ok(at > 0, `a digest line names its case: ${line.slice(0, 60)}`);
      const name = line.slice(0, at);
      const rest = line.slice(at + 1);
      if (manifestNames.has(name)) {
        if (rest !== "OK") failures.push(`${name}: ${rest}`);
        else manifestCount += 1;
        continue;
      }
      assert.ok(byName.has(name), `the line names a corpus case: ${name}`);
      if (byDigest.has(name)) {
        if (rest !== byDigest.get(name)) {
          failures.push(`${name}: got ${rest.slice(0, 120)} want ${byDigest.get(name).slice(0, 120)}`);
        }
      } else {
        if (!rest.startsWith("ERR ") || rest.length <= 4) {
          failures.push(`${name}: invalid case accepted, got: ${rest.slice(0, 100)}`);
        }
      }
    }
    assert.equal(manifestCount, manifests.length, "every manifest reported");
    assert.deepEqual(failures, [], `${failures.length} corpus lines off`);
  });
});

// The unit's own API law: the driver calls every public function through
// the real compiler and the exact lines pin the answers — the scalar
// literal forms, the positioned errors, the table rules, the access API,
// equality, both writers, and the synthesized encode/decode entries.
const TOML_API_OUT = [
  "v1=b = true",
  "f = 3.5",
  "i = -42",
  "l = \"raw \\\\ value\"",
  "s = \"hello\"",
  "",
  "v2=bin = 13",
  "i = 3735928559",
  "neg = -9223372036854775808",
  "o = 493",
  "",
  "v3=big = 6.626e-34",
  "inf = inf",
  "nan = nan",
  "small = -1e-7",
  "",
  "v4=a = 1979-05-27T07:32:00Z",
  "b = 1979-05-27 07:32:00.999999",
  "c = 1979-05-27",
  "d = 07:32:00",
  "",
  "v5=arr = [1, \"two\", [3], { x = 4 }]",
  "",
  "v6=[table]",
  "[table.sub]",
  "k = 1",
  "\"q r\" = 2",
  "",
  "v7=[dotted]",
  "[dotted.sub]",
  "key = 1",
  "other = 2",
  "",
  "v8=[[fruit]]",
  "name = \"apple\"",
  "[[fruit]]",
  "name = \"banana\"",
  "",
  "e1=ERR unterminated string@1:18",
  "e2=ERR duplicate table@3:1",
  "e3=ERR inline table takes no trailing comma@1:14",
  "e4=ERR leading zero in number@1:5",
  "e5=ERR bad digits in number@1:5",
  "e6=ERR a signed integer takes no radix prefix@1:6",
  "e7=ERR expected a value@1:5",
  "e8=ERR month out of range@1:5",
  "e9=ERR day out of range for month@1:5",
  "e10=ERR duplicate key@1:19",
  "e11=ERR table already defined by a dotted key@3:1",
  "e12=ERR inline table cannot be reopened by a header@3:1",
  "e13=ERR unterminated array@1:10",
  "e14=ERR expected ',' or ']' in array@1:8",
  "e15=ERR integer out of range@1:5",
  "e16=ERR bad float special@1:5",
  "e17=ERR unterminated inline table@1:12",
  "e18=ERR expected ',' or '}' in inline table@1:13",
  "e19=ERR bad key in inline table@1:7",
  "e20=ERR expected '=' in inline table@1:9",
  "e21=ERR dotted key walks a non-table@2:5",
  "e22=ERR bad datetime@1:5",
  "e23=ERR bad key@1:2",
  "e24=ERR expected '=' after key@1:3",
  "e25=ERR expected end of line@1:7",
  "e26=ERR control character in document@2:1",
  "e27=ERR unterminated string@1:6",
  "e28=k = \"\\\"\\\"\"",
  "",
  "e29=ERR unterminated string@1:8",
  "e30=ERR control character in document@1:7",
  "e31=ERR bad table header@1:4",
  "e32=ERR bad key@1:3",
  "e33=ERR a dotted key cannot write through a table header@3:5",
  "e34=ERR an inline table is closed@3:5",
  "e35=ERR a dotted key cannot walk an array of tables@3:5",
  "e36=ERR array of tables duplicated or misnamed@2:1",
  "e37=ERR array of tables cannot be reopened as a table@2:1",
  "e38=ERR a scalar key cannot hold a table@2:1",
  "e39=ERR invalid UTF-8 in document@1:5",
  "m1=some",
  "m2=demo",
  "m3=some",
  "m4=some",
  "m5=none",
  "m6=1",
  "m7=true",
  "m8=none",
  "m9=1",
  "m10=@rho-libs/ini",
  "m11=1",
  "m12=2",
  "m13=20",
  "m14=true",
  "m15=true",
  "m16=some",
  "m17=1979-05-27T07:32:00Z",
  "m18=none",
  // The remaining accessors: shape-strict asBool/asFloat (only the exact
  // variant answers Some, the Null stand-in included), asArray over an
  // array of tables (the [[fruit]] element list) and its None law, and
  // findEntry's hit/miss/non-table scan.
  "m19=some none none",
  "m20=false 2.5 none",
  "m21=2 1 none none",
  "m22=none none",
  "m23=some none none",
  "q1=true",
  "q2=true",
  "q3=false",
  "q4=true",
  "q5=true",
  "w1={ k = { a = [1, { c = 3 }], b = 2 } }",
  "w2=true",
  "w3=true",
  "w4={ d = 1979-05-27T07:32:00Z }",
  // The writer's re-escape law at exact bytes: the parsed \u0001 escape
  // (decoded to the control byte the raw form refuses at e30) comes back
  // as the \u00XX spelling with lower-case hex; formatDoc ends the
  // document with its newline, like every doc() row.
  "w5=k = \"a\\u0001b\"\n",
  "t1=true",
  "t2=true",
  "t3=a datetime does not ride the tree",
  "t4=null does not fit a TOML document",
  "t5=^0.1.0",
  "t6={ x = 3, y = 4 }",
  "t7=null does not fit a TOML document",
  "t8=78",
  "t9=field 'x': missing",
  // Hostile: the depth law at scale — ten thousand nested arrays parse,
  // format byte-identically and compare equal (every walk on an explicit
  // stack, so the depth never touches the call stack); the inline-table
  // spelling rides the same machine's other frame arm at two thousand;
  // ten thousand open arrays that never close refuse positioned at the
  // input's end (line 1, col 10005).
  "ad1=true",
  "ad2=true",
  "ad3=16009",
  "ad4=ERR unterminated array@1:10005",
  // Hostile: a UTF-8 BOM is not whitespace to this unit — the bytes pass
  // both document gates and refuse as the key grammar's own error at
  // line 1 col 1 (csv and ini skip one; toml takes raw bytes).
  "ad5=ERR bad key@1:1",
  // Hostile: duplicate keys at scale — two thousand distinct keys parse,
  // and the one duplicate refuses at its own line and column.
  "ad6=ERR duplicate key@2001:4",
].join("\n") + "\n";

gatedDescribe("std/toml — the unit's API law", () => {
  it("driver: parse, the writers, the access API, the table rules and the tree conversions answer their exact lines", async () => {
    const out = await driverLines("toml_api.rho");
    assert.equal(out, TOML_API_OUT);
  });

  it("datetime validation answers the shared month-length and leap-century law (1900, 2000, 2100)", async () => {
    const out = await driverLines("toml_dates.rho");
    const refused = "ERR day out of range for month@1:5";
    assert.equal(
      out,
      [
        "feb-2000=ok",
        `feb-1900=${refused}`,
        `feb-2100=${refused}`,
        "feb-2024=ok",
        `feb-2026=${refused}`,
        `apr-31=${refused}`,
        `jun-31=${refused}`,
        `sep-31=${refused}`,
        `nov-31=${refused}`,
        `feb-30=${refused}`,
        "jan-31=ok",
        "dec-31=ok",
        "",
      ].join("\n"),
    );
  });
});

// The .d.ts law: a library whose surface rides std/toml compiles through
// the real pipeline and its rho_abi section writes the declarations —
// the .d.ts a TS consumer of the built artifact reads. The row is the
// pointer flavor's (Bytes in, the Result pointer out) beside the header
// law the flavor always spells.
gatedDescribe("std/toml — the .d.ts law", () => {
  it("a manifest-reading library's declarations generate and name its export row", () => {
    const src = [
      'import "std/toml";',
      "",
      "/// Parse a manifest; answers 0 when it reads, the error's reason otherwise.",
      "pub fn manifestDoc(text: Bytes) -> Result[i32, string] {",
      "  match toml.parse(text) {",
      "    Ok(v) => {",
      '      let _ = v.getPath("package.name");',
      "      Ok(0)",
      "    },",
      "    Err(e) => Err(e.msg),",
      "  }",
      "}",
      "",
      "fn main() -> i32 { 0 }",
      "",
    ].join("\n");
    const project = compileProject(src, {
      path: join(testsDir, "toml_dts.rho"),
      build: { library: true, moduleName: "tomlread" },
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    assert.equal(
      project.result.ok,
      true,
      `the library must compile:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
    assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
    const dts = generateDeclarations(project.result.wasm, { moduleName: "tomlread" });
    assert.ok(dts, "the declarations generate");
    assert.ok(
      dts.text.includes("export declare function manifestDoc(text: number): number;"),
      "the .d.ts names the export row",
    );
    assert.ok(
      dts.text.includes("Non-scalar values cross as one number"),
      "the .d.ts header states the pointer law",
    );
  });
});
