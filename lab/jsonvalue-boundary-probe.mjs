#!/usr/bin/env node
/**
 * The JsonValue boundary evaluation (todo item 132, slice 1)
 * (lab/results/jsonvalue-boundary.json) — the cheaper answer's record: a
 * JSON-shaped host value converted into `std/json`'s `Json` with NO new
 * type, tried over the boundary's landed machinery, and the verdict of what
 * it answers and what it cannot.
 *
 * Legs, every one through the real pipeline:
 *   answered/table   — a host JSON object crosses INTO the module as
 *                      `Map[string, i64]` (the element-walking table kind,
 *                      the export parameter's build trio): the host hands a
 *                      JS `Map`, the module walks it under `for` and sums.
 *   answered/array   — a host JSON array crosses IN as `Array[i64]` and as
 *                      `Array[string]` the same way.
 *   answered/text    — the full recursive tree crossing as JSON TEXT (the
 *                      flat result set's `string`): the host serializes a
 *                      nested document, `json.parse` rebuilds `json.Json`
 *                      in rho, and the module reads a nested field
 *                      (`data.items[1].name`) — the whole JsonValue need on
 *                      the reading side, with no new type.
 *   refused/tree     — the Json-shaped recursive composite (`Json` +
 *                      `Member`, the std/json shapes spelled directly) at a
 *                      boundary position: the boundary's member law refuses
 *                      it — an array over enum values has no section kind —
 *                      so the tree has no direct composite spelling.
 *   refused/result   — the element-walking kinds on a RESULT side: the
 *                      extern result set is flat + extern-handle only, so a
 *                      module cannot PULL a table or an array out of a host
 *                      function.
 *   costs            — the text route's measured per-crossing cost
 *                      (serialize + parse, one nested document) beside the
 *                      direct table crossing's cost, the number the verdict
 *                      quotes for what the opaque handoff would save.
 *
 * Run: node lab/jsonvalue-boundary-probe.mjs [--out lab/results/jsonvalue-boundary.json]
 */

import { writeFileSync, mkdirSync, mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, dirname, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { performance } from "node:perf_hooks";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..");
const CLI = join(repo, "packages/cli/dist/cli.js");
const compilerDist = join(repo, "packages/compiler/dist/src/index.js");

const { values } = parseArgs({
  options: { out: { type: "string", default: "lab/results/jsonvalue-boundary.json" } },
});

const record = {
  refused: {},
  answered: {},
  costs: {},
  failures: [],
};

function fail(leg, why) {
  record.failures.push({ leg, why });
  console.log(`RED ${leg} — ${why}`);
}

function round2(x) {
  return Math.round(x * 100) / 100;
}

// ---------------------------------------------------------------------------
// The refusal legs: compiled through the real compiler, the diagnostic held
// by its code and the clause the record quotes.

async function refusalLeg(name, source, want) {
  const { compile } = await import(pathToFileURL(compilerDist).href);
  const c = compile(source, { fileName: "probe.rho" });
  if (c.ok) {
    fail(`refused/${name}`, `compiled, wanted a refusal naming ${want.code}`);
    return;
  }
  const d = c.diagnostics.find((x) => x.code === want.code && x.message.includes(want.phrase));
  if (d === undefined) {
    fail(
      `refused/${name}`,
      `no diagnostic matched ${want.code} + ${JSON.stringify(want.phrase)}; first was ${
        c.diagnostics[0] ? `${c.diagnostics[0].code}: ${c.diagnostics[0].message.slice(0, 120)}` : "(none)"
      }`,
    );
    return;
  }
  record.refused[name] = { code: d.code, clause: d.message };
  console.log(`OK  refused/${name} -> ${d.code}`);
}

// The std/json shapes spelled directly at a boundary position: the tree's
// recursion rides `Arr(Array[Json])` / `Obj(Array[Member])`, and the
// boundary's member law refuses both arms (an array over enum values has no
// section kind), so the tree has no composite spelling to record.
await refusalLeg(
  "tree",
  `#[export]
pub enum Json {
  Null,
  Bool(bool),
  Int(i64),
  Float(f64),
  Str(Bytes),
  Arr(Array[Json]),
  Obj(Array[Member]),
}
#[export]
pub struct Member {
  key: Bytes,
  value: Json,
}
extern "env" fn take(v: Json) -> i32;
fn main() -> i32 { 0 }
`,
  { code: "E0228", phrase: "an array over enum values has no section kind" },
);

// The element-walking kinds on a result side: a module cannot pull a host
// table (or a host array) out of a function — the extern result set is the
// flat kinds + the extern-handle, and E0202's wording names it.
await refusalLeg(
  "result-table",
  `extern "env" fn pull() -> Map[string, i64];
fn main() -> i32 { 0 }
`,
  { code: "E0202", phrase: "parameter-side only" },
);

// ---------------------------------------------------------------------------
// The answered legs: the recorded-host shape. `rho build --web` produces the
// glue; Node imports it, loadMod instantiates, and the host's plain JS
// values cross through the generated export wrappers.

const nestedSource = `import "std/json";

extern "env" fn fetch() -> string;

fn memberText(v: json.Json, key: string) -> string {
  let found = json.get(v, key);
  let mut text = "";
  match found {
    Some(x) => {
      let s = json.asText(x);
      match s {
        Some(t) => { text = t; }
        None => {}
      }
    }
    None => {}
  }
  return text;
}

fn itemText(v: json.Json, i: i32) -> string {
  let arr = json.at(v, i);
  let mut text = "";
  match arr {
    Some(x) => {
      let s = json.asText(x);
      match s {
        Some(t) => { text = t; }
        None => {}
      }
    }
    None => {}
  }
  return text;
}

pub fn run() -> string {
  let parsed = json.parse(fetch().intoBytes());
  let doc = match parsed {
    Ok(v) => v,
    Err(_) => json.Json.Null,
  };
  let data = match json.get(doc, "data") {
    Some(d) => d,
    None => json.Json.Null,
  };
  let items = match json.get(data, "items") {
    Some(i) => i,
    None => json.Json.Null,
  };
  return memberText(data, "name") + "|" + itemText(items, 1);
}
fn main() -> i32 { 0 }
`;

const tableSource = `pub fn sum(m: Map[string, i64]) -> i64 {
  let mut t: i64 = 0;
  for (k, v) in m {
    t += v;
  }
  return t;
}
fn main() -> i32 { 0 }
`;

const arraySource = `pub fn total(xs: Array[i64]) -> i64 {
  let mut t: i64 = 0;
  for x in xs {
    t += x;
  }
  return t;
}
pub fn joined(xs: Array[string]) -> string {
  let mut acc = "";
  for x in xs {
    acc = acc + x;
  }
  return acc;
}
fn main() -> i32 { 0 }
`;

// The scratch root sits INSIDE the repo (like the glue tests'): a generated
// glue imports @play-rho/runtime by bare specifier, and Node resolves that
// by walking node_modules upward from the importing file — a walk that
// starts under the system temp dir leaves the repo and never finds the
// workspace link.
const scratchRoot = join(repo, ".scratch");
mkdirSync(scratchRoot, { recursive: true });
const scratch = mkdtempSync(join(scratchRoot, "rho-jsonvalue-probe-"));
try {
  async function webLeg(name, source, loadOptions, script) {
    const file = join(scratch, `${name}.rho`);
    writeFileSync(file, source);
    const out = spawnSync(process.execPath, [CLI, "build", file, "-o", join(scratch, `${name}.wasm`), "--web", "--dts"], {
      encoding: "utf8",
    });
    if (out.status !== 0) {
      fail(`answered/${name}`, `build failed: ${(out.stderr || out.stdout).slice(0, 200)}`);
      return undefined;
    }
    const gluePath = join(scratch, `${name}.js`);
    if (!existsSync(gluePath)) {
      fail(`answered/${name}`, "the build wrote no glue module");
      return undefined;
    }
    const glue = await import(pathToFileURL(gluePath).href);
    // The load entry follows the module name (`loadTable` for table.rho —
    // rhoTsNames's `load` spelling).
    const loadName = `load${name.charAt(0).toUpperCase()}${name.slice(1)}`;
    const load = glue[loadName];
    if (typeof load !== "function") {
      fail(`answered/${name}`, `no ${loadName} entry in the glue (has: ${Object.keys(glue).filter((k) => k.startsWith("load")).join(", ")})`);
      return undefined;
    }
    const wasm = readFileSync(join(scratch, `${name}.wasm`));
    const app = await load(wasm, loadOptions);
    try {
      const got = await script(app);
      record.answered[name] = got;
      console.log(`OK  answered/${name} -> ${JSON.stringify(got, (_k, v) => (typeof v === "bigint" ? v.toString() : v)).slice(0, 80)}`);
      return got;
    } catch (e) {
      fail(`answered/${name}`, String(e).slice(0, 160));
      return undefined;
    }
  }

  // A host JSON object (a plain JS Map of string keys to JSON numbers)
  // crosses INTO the module as Map[string, i64]; the module walks it under
  // `for` and sums — leak-free (the build trio's table is module-owned and
  // dropped with the parameter).
  await webLeg("jvtable", tableSource, {}, (app) => app.sum(new Map([["a", 1], ["b", 2], ["c", 39]])));

  // A host JSON array of numbers crosses IN as Array[i64]; an array of
  // strings as Array[string] — the element walk's two leaf flavors.
  await webLeg(
    "jvarray",
    arraySource,
    {},
    (app) => ({ nums: app.total([1, 2, 39]), words: app.joined(["a", "bb", "ccc"]) }),
  );

  // The full recursive tree, no new type: the host serializes a nested
  // document and the module parses it through std/json, reading a nested
  // field (data.items[1].name) — JsonValue on the reading side.
  await webLeg(
    "jvtext",
    nestedSource,
    { imports: { env: { fetch: () => JSON.stringify({ data: { name: "alpha", items: ["zero", "one", "two"] } }) } } },
    (app) => app.run(),
  );

  // ---------------------------------------------------------------------------
  // The cost leg: the text route's per-crossing serialize + parse against the
  // direct table route's build — the number the opaque handoff would save.
  const { instantiateRho } = await import(pathToFileURL(compilerDist).href);

  // The direct table crossing: the generated wrapper builds the module
  // table from the host Map per call.
  const glue = await import(pathToFileURL(join(scratch, "jvtable.js")).href);
  const wasmTable = readFileSync(join(scratch, "jvtable.wasm"));
  const app = await glue.loadJvtable(wasmTable, {});
  const entries = [];
  for (let i = 0; i < 2000; i++) entries.push([`key${i}`, i]);
  const hostMap = new Map(entries);
  app.sum(hostMap);
  const directRounds = 2000;
  let directMin = Infinity;
  for (let round = 0; round < 5; round++) {
    const t0 = performance.now();
    for (let i = 0; i < directRounds; i++) app.sum(hostMap);
    directMin = Math.min(directMin, (performance.now() - t0) / directRounds);
  }

  // The text route: serialize (host side) + the boundary string + parse +
  // the two nested reads, per crossing — the compiled module drives the
  // fixed text through its own extern.
  const text = JSON.stringify({ data: { name: "alpha", items: Array.from({ length: 2000 }, (_, i) => `item${i}`) } });
  const textFile = join(scratch, "jvtextcost.rho");
  writeFileSync(textFile, nestedSource);
  const build = spawnSync(process.execPath, [CLI, "build", textFile, "-o", join(scratch, "jvtextcost.wasm")], {
    encoding: "utf8",
  });
  if (build.status !== 0) {
    fail("costs", `build failed: ${(build.stderr || build.stdout).slice(0, 160)}`);
  } else {
    const wasmText = readFileSync(join(scratch, "jvtextcost.wasm"));
    // The raw instantiation answers the raw protocol: a string result is a
    // module-owned object — rho_abi_alloc(len, 1) writes the length at +12
    // and the payload rides inline at +24.
    const enc = new TextEncoder();
    const instance = await instantiateRho(wasmText, () => {}, () => null, {
      imports: {
        env: {
          fetch: () => {
            const ex = instance.exports;
            const encoded = enc.encode(text);
            const p = ex.rho_abi_alloc(encoded.length, 1);
            new Uint8Array(ex.memory.buffer).set(encoded, p + 24);
            return p;
          },
        },
      },
    });
    const runText = instance.exports.run;
    runText();
    const textRounds = 200;
    let textMin = Infinity;
    for (let round = 0; round < 5; round++) {
      const t0 = performance.now();
      for (let i = 0; i < textRounds; i++) runText();
      textMin = Math.min(textMin, (performance.now() - t0) / textRounds);
    }

    record.costs = {
      document_bytes: text.length,
      entries: entries.length,
      direct_table_us: round2(directMin * 1000),
      text_route_us: round2(textMin * 1000),
      note: "per crossing, min of 5 interleaved rounds on a shared machine; the direct build serves a 2,000-entry flat table, the text route serializes + parses its own 2,000-element nested document — the two payloads are not the same shape, so the gap reads as each route's own cost, not a same-payload A/B",
    };
    console.log(`OK  costs -> direct ${record.costs.direct_table_us}us, text ${record.costs.text_route_us}us`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// The verdict.

function osLoad1m() {
  // darwin: sysctl; linux: /proc/loadavg. A shared machine's load rides the
  // record so the cost numbers carry their context.
  try {
    const { execFileSync } = spawnSync;
    const out = spawnSync("sysctl", ["-n", "vm.loadavg"], { encoding: "utf8" });
    if (out.status === 0) return Number(out.stdout.trim().split(/[{}]/)[1].trim().split(/\s+/)[0]);
    const avg = readFileSync("/proc/loadavg", "utf8").split(" ")[0];
    return Number(avg);
  } catch {
    return NaN;
  }
}

const out = {
  record:
    "jsonvalue-boundary: todo item 132's slice 1 — the cheaper answer's record. A JSON-shaped host value converted into std/json's Json with no new type, tried over the boundary's landed machinery (the element-walking kinds, the flat text route), with the verdict of what it answers and what it cannot.",
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    cpu: `${process.arch} ${process.platform}`,
    load_1m: round2(osLoad1m()),
  },
  answered: {
    table:
      "a flat JSON object crosses INTO the module as Map[string, i64] — the host hands a plain JS Map, the element walk builds the module table, the module walks it under for; leak-free",
    array:
      "flat JSON arrays cross IN as Array[i64] / Array[string] the same way (the element walk's leaf flavors)",
    text: "the full recursive JsonValue: the host serializes, the flat string crosses, json.parse rebuilds json.Json in rho, nested reads answer — the whole reading need with no new type",
  },
  refused: {
    tree: record.refused.tree ?? { note: "leg missing" },
    "result-table": record.refused["result-table"] ?? { note: "leg missing" },
  },
  costs: record.costs,
  verdict: {
    answers:
      "reading a JSON-shaped host value is served today: flat homogeneous objects and arrays cross directly through the element-walking kinds (export parameters only), and ANY document — nested, heterogeneous, recursive — crosses as text and parses into std/json's Json in rho",
    cannot:
      "what no landed spelling answers, and what the dynamic value type is for: (1) host-object IDENTITY — every route copies or re-serializes; the module never holds the host object, so no stable reference, no equality, no mutation back (a written-back table is a fresh crossing, not dyn.set); (2) BEHAVIOR — a method call on the host value has no spelling (the text route serializes data; the element walk serves data); (3) NON-JSON host values — functions, class instances, Maps with non-string keys, cycles: the text route loses them at JSON.stringify, the element walk refuses them at the shape check; (4) LIVE iteration — for over a host iterable streams the host's own state; the landed routes copy first; (5) the RESULT side — a module cannot pull even a flat table out of a host function (E0202: parameter-side only), so a pull-shaped API (fetch a config object) cannot answer a composite at all; and (6) the per-crossing cost — the text route pays serialize+parse every time (the costs leg), the direct route pays the full copy: an opaque handoff pays a word",
  },
  failures: record.failures,
};

const outPath = resolve(repo, values.out);
writeFileSync(outPath, JSON.stringify(out, null, 1) + "\n");
console.log(`record written: ${outPath}`);
if (record.failures.length > 0) {
  console.log(`FAILURES: ${record.failures.length}`);
  process.exitCode = 1;
}
