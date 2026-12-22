import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  compileProject,
  instantiateRho,
  readRhoAbi,
  RHO_ABI_MAJOR,
  RHO_ABI_MINOR,
  sha256BytesHex,
  sha256Hex,
} from "../src/index.js";

// Build-time constants and build identity (todo item 86): a `const
// NAME: T = …;` whose initializer the BUILD supplies — `EmitOptions.define`
// (the CLI's `--set`, the manifest's `[build.define]`, the plugins'
// `define`) parses the raw text against the declared type and the
// synthesized literal becomes the initializer, so both const families (the
// source-inlined scalar literal and the folded aggregate/expression family)
// carry the build's value to every use site. The defines and the build id
// are identity inputs: two builds of one source with the same table are
// byte-identical, and `--build-id`'s computed modes are stable functions of
// their inputs.
//
// Every program compiles through the real pipeline, runs in-process, and
// its prints are captured through the WASI write shim.

type WasiWrite = (text: string, fd: number) => void;

/** Compile (asserting ok) and run main, capturing the program's stdout. */
async function runMain(
  source: string,
  opts?: Parameters<typeof compile>[1],
): Promise<{ stdout: string }> {
  let stdout = "";
  const sink: WasiWrite = (_text, fd) => {
    if (fd !== 2) stdout += _text;
  };
  const result = compile(source, opts);
  assert.equal(result.ok, true, `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`);
  assert.ok(result.wasm, "expected wasm output");
  const instance = await instantiateRho(result.wasm.slice(), sink);
  const main = instance.exports["main"] as () => unknown;
  main();
  return { stdout };
}

/** The shared program: five overridable constants, one folded over another. */
const SOURCE = [
  'const GIT_HASH: string = "dev";',
  'const SCALE: i32 = 1;',
  'const RATE: f64 = 0.5;',
  'const VERBOSE: bool = false;',
  'const MODE_WIDE: i64 = 10;',
  'const TENTHS: i32 = SCALE * 2 + 1;',
  'fn main() -> i32 {',
  '  println("hash=${GIT_HASH}");',
  '  println("scale=${SCALE}");',
  '  println("rate=${RATE}");',
  '  println("verbose=${VERBOSE}");',
  '  println("wide=${MODE_WIDE}");',
  '  println("tenth=${TENTHS}");',
  '  0',
  '}',
].join("\n");

describe("build-time constant overrides", () => {
  it("an override reaches every use site at runtime, the folded family included", async () => {
    const { stdout } = await runMain(SOURCE, {
      build: {
        define: {
          GIT_HASH: "9f3a1c2",
          SCALE: "7",
          RATE: "1.25",
          VERBOSE: "true",
          MODE_WIDE: "4000000000",
        },
      },
    });
    const lines = stdout.split("\n");
    assert.equal(lines[0], "hash=9f3a1c2");
    assert.equal(lines[1], "scale=7");
    assert.equal(lines[2], "rate=1.25");
    assert.equal(lines[3], "verbose=true");
    assert.equal(lines[4], "wide=4000000000"); // the i64 override survives the host reading
    assert.equal(lines[5], "tenth=15"); // the folded const-expr family reads the overridden SCALE
  });

  it("the plain build keeps the source values", async () => {
    const { stdout } = await runMain(SOURCE);
    const lines = stdout.split("\n");
    assert.equal(lines[0], "hash=dev");
    assert.equal(lines[1], "scale=1");
    assert.equal(lines[5], "tenth=3");
  });

  it("two builds with the same inputs — defines included — are byte-identical; a different value differs", () => {
    const a = compile(SOURCE, { build: { define: { SCALE: "7", GIT_HASH: "abc" } } });
    const b = compile(SOURCE, { build: { define: { GIT_HASH: "abc", SCALE: "7" } } });
    const c = compile(SOURCE, { build: { define: { SCALE: "8", GIT_HASH: "abc" } } });
    assert.ok(a.wasm && b.wasm && c.wasm);
    assert.equal(Buffer.compare(Buffer.from(a.wasm), Buffer.from(b.wasm)), 0, "same defines, different key order: identical");
    assert.notEqual(Buffer.compare(Buffer.from(a.wasm), Buffer.from(c.wasm)), 0, "a different value changes the bytes");
  });

  it("an overridden build with a computed identity is byte-identical across compiles", () => {
    const a = compile(SOURCE, { build: { define: { SCALE: "7" }, buildId: "content" } });
    const b = compile(SOURCE, { build: { define: { SCALE: "7" }, buildId: "content" } });
    assert.ok(a.wasm && b.wasm);
    assert.equal(Buffer.compare(Buffer.from(a.wasm), Buffer.from(b.wasm)), 0);
  });

  it("a mismatched override refuses with E0233 naming the constant and the value", () => {
    const cases: [string, Record<string, string>][] = [
      ["bool into an int constant", { SCALE: "true" }],
      ["text into a float constant", { RATE: "fast" }],
      ["an int into a bool constant", { VERBOSE: "1" }],
      ["an out-of-range int", { SCALE: "3000000000" }],
    ];
    for (const [what, define] of cases) {
      const result = compile(SOURCE, { build: { define } });
      assert.equal(result.ok, false, `${what}: expected refusal`);
      const hit = result.diagnostics.find((d) => d.code === "E0233");
      assert.ok(hit, `${what}: expected an E0233, got ${result.diagnostics.map((d) => d.code).join(",")}`);
      assert.match(hit.message, /does not fit the declared type/);
      const name = Object.keys(define)[0]!;
      assert.ok(hit.message.includes(`'${name}'`), `${what}: the message names the constant`);
      assert.ok(hit.message.includes(`'${define[name]}'`), `${what}: the message names the value`);
    }
  });

  it("a string constant takes any text verbatim — digits included", async () => {
    const { stdout } = await runMain(SOURCE, { build: { define: { GIT_HASH: "12345" } } });
    assert.ok(stdout.startsWith("hash=12345"));
  });

  it("an override of an aggregate constant refuses with E0233", () => {
    const result = compile("const PAIR: (i32, i32) = (1, 2);\nfn main() -> i32 { 0 }", {
      build: { define: { PAIR: "5" } },
    });
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.some((d) => d.code === "E0233"));
  });

  it("integer overrides read the source literal spellings: hex and binary, sign included", async () => {
    const src = "const A: i32 = 0;\nconst B: i32 = 0;\nfn main() -> i32 { print(\"v=${A + B}\"); 0 }";
    const { stdout } = await runMain(src, { build: { define: { A: "-0x10", B: "0b1000" } } });
    assert.equal(stdout.trim(), "v=-8");
  });

  it("an unknown override name is the W0214 warning naming the key; the build still succeeds", () => {
    const result = compile(SOURCE, { build: { define: { NOT_DECLARED: "1" } } });
    assert.equal(result.ok, true);
    const warning = result.diagnostics.find((d) => d.severity === "warning" && d.code === "W0214");
    assert.ok(warning, "expected the W0214 warning");
    assert.ok(warning.message.includes("'NOT_DECLARED'"), "the warning names the key");
  });

  it("an imported unit's constant overrides through its qualified name", async () => {
    const root = "import \"lib\";\nfn main() -> i32 { println(\"lib scale=${lib.SCALE}\"); 0 }";
    const libSource = "pub const SCALE: i32 = 1;\n";
    const project = compileProject(root, {
      build: { define: { "lib.SCALE": "12" } },
      resolve: (candidate: string) => (candidate === "lib.rho" ? libSource : null),
    });
    assert.equal(project.result.ok, true, project.result.diagnostics.map((d) => d.message).join("; "));
    let stdout = "";
    const instance = await instantiateRho(project.result.wasm!.slice(), (text) => { stdout += text; });
    (instance.exports["main"] as () => unknown)();
    assert.equal(stdout.trim(), "lib scale=12");
  });
});

describe("build identity", () => {
  it("a literal build id records verbatim; the default records the empty string", () => {
    const plain = compile(SOURCE);
    const marked = compile(SOURCE, { build: { buildId: "v2.3.1" } });
    assert.ok(plain.wasm && marked.wasm);
    assert.equal(readRhoAbi(plain.wasm)!.buildId, "");
    assert.deepEqual(readRhoAbi(plain.wasm)!.abiVersion, { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR });
    assert.equal(readRhoAbi(marked.wasm)!.buildId, "v2.3.1");
  });

  it("the content mode digests source + defines: stable for the same inputs, different otherwise", () => {
    const a = compile(SOURCE, { build: { buildId: "content", define: { SCALE: "7" } } });
    const b = compile(SOURCE, { build: { buildId: "content", define: { SCALE: "7" } } });
    const c = compile(SOURCE, { build: { buildId: "content", define: { SCALE: "8" } } });
    const d = compile(SOURCE.replace("SCALE: i32 = 1;", "SCALE: i32 = 9;"), {
      build: { buildId: "content", define: { SCALE: "7" } },
    });
    assert.ok(a.wasm && b.wasm && c.wasm && d.wasm);
    const id = readRhoAbi(a.wasm)!.buildId;
    assert.equal(id.length, 64, "the identity is one SHA-256 hex string");
    assert.equal(id, readRhoAbi(b.wasm)!.buildId, "same source and defines: same identity");
    assert.notEqual(id, readRhoAbi(c.wasm)!.buildId, "a different define changes the identity");
    assert.notEqual(id, readRhoAbi(d.wasm)!.buildId, "a different source changes the identity");
    // The content digest is exactly the documented input framing.
    assert.equal(id, sha256Hex(SOURCE + "\u0000SCALE\u00017"));
  });

  it("the module-hash mode digests the module's pre-section bytes", () => {
    const a = compile(SOURCE, { build: { buildId: "module-hash" } });
    const b = compile(SOURCE, { build: { buildId: "module-hash" } });
    const plain = compile(SOURCE);
    assert.ok(a.wasm && b.wasm && plain.wasm);
    assert.equal(readRhoAbi(a.wasm)!.buildId, readRhoAbi(b.wasm)!.buildId, "stable over the same inputs");
    assert.equal(readRhoAbi(a.wasm)!.buildId.length, 64);
    // And the digest is exactly what the definition says: the hash of the
    // plain build's bytes before its rho_abi section.
    assert.equal(readRhoAbi(a.wasm)!.buildId, sha256BytesHex(prefixBeforeAbi(plain.wasm)));
  });

  it("the hash build id changes the section and nothing else", () => {
    const plain = compile(SOURCE);
    const hashed = compile(SOURCE, { build: { buildId: "module-hash" } });
    const literal = compile(SOURCE, { build: { buildId: "build-42" } });
    assert.ok(plain.wasm && hashed.wasm && literal.wasm);
    // With the rho_abi sections stripped, the three modules are the same
    // bytes — the identity rides the section alone.
    const p = stripRhoAbi(plain.wasm);
    const h = stripRhoAbi(hashed.wasm);
    const l = stripRhoAbi(literal.wasm);
    assert.equal(Buffer.compare(p, h), 0, "hash vs none: the code is unchanged");
    assert.equal(Buffer.compare(p, l), 0, "a literal id vs none: the code is unchanged");
  });
});

// --- the section helpers: walk the wasm sections by hand ---

function leb(data: Uint8Array, at: number): { value: number; next: number } {
  let result = 0;
  let shift = 0;
  let p = at;
  for (;;) {
    const byte = data[p++]!;
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
  }
  return { value: result >>> 0, next: p };
}

function sectionName(data: Uint8Array, at: number): { name: string; next: number } {
  const len = leb(data, at);
  return { name: new TextDecoder().decode(data.subarray(len.next, len.next + len.value)), next: len.next + len.value };
}

/** Every section's bytes except the custom section named rho_abi. */
function stripRhoAbi(wasm: Uint8Array): Buffer {
  assert.equal(wasm[1], 0x61, "wasm magic"); // 'a' of '\0asm'
  const chunks: Buffer[] = [Buffer.from(wasm.subarray(0, 8))];
  let p = 8;
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const { value: size, next } = leb(wasm, p);
    const end = next + size;
    if (id === 0 && sectionName(wasm, next).name === "rho_abi") {
      p = end;
      continue;
    }
    chunks.push(Buffer.from(wasm.subarray(p, end)));
    p = end;
  }
  assert.equal(p, wasm.length, "the section walk covers the module");
  return Buffer.concat(chunks);
}

/** The module's bytes before its rho_abi custom section (the module-hash digest's input). */
function prefixBeforeAbi(wasm: Uint8Array): Uint8Array {
  let p = 8;
  let prefixEnd = wasm.length;
  while (p < wasm.length) {
    const sectionStart = p;
    const id = wasm[p++]!;
    const { value: size, next } = leb(wasm, p);
    const end = next + size;
    if (id === 0 && sectionName(wasm, next).name === "rho_abi") {
      prefixEnd = sectionStart;
      break;
    }
    p = end;
  }
  return wasm.subarray(0, prefixEnd);
}
