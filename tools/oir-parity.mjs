/**
 * The optimizer migration's differential gate (spec/internals/
 * optimization-ir.md, decision 4): every corpus program compiles through
 * the real pipeline TWICE — once with the default `optPipeline: "legacy"`
 * engine and once with `optPipeline: "oir"` — and both modules run
 * in-process (the `rho run` engine path: the CLI's byte-exact WASI shim,
 * the built-in clock, main() called directly). The parity law is
 * semantic, not byte-identical — an OIR pass may produce different bytes
 * (its point is to) — so the gate compares:
 *
 *   - stdout bytes and stderr bytes,
 *   - the exit status (main's low-byte relay),
 *   - trap behavior: a run that traps under one engine must trap under
 *     the other, with the stdout written before the failure agreeing
 *     bit-for-bit (the trap record's own bytes ride stderr),
 *   - `__rho_live_objects()` at exit for every clean run — the leak
 *     check both engines must answer 0 to,
 *   - the float answers as PRINTED bytes, which carry the bit patterns:
 *     the printer's spelling is round-trip exact, so an equal byte
 *     stream is an equal bit stream; the dedicated pins make the ADR's
 *     named shapes observable end to end (NaN propagation, `-0.0`, f32
 *     rounding, and a `reinterpret`-free build's only lawful NaN
 *     producers — division by zero and the math builtins).
 *
 * The corpus runs over TWO AXES:
 *
 * - **The opt level, explicit**: `speed`, `size` and `none` — every
 *   corpus program compiles at every level, not just the fixture's
 *   slice. At `none` the OIR step stands down, so its bytes must equal
 *   the legacy bytes exactly — a free extra assertion the gate carries.
 * - **The SIMD surface, on and off**: `on` is the default build; `off`
 *   compiles with `build: { features: [] }` — the baseline surface the
 *   features tier law defines (project.ts's checker gate and the
 *   vectorizer's by-capability refusal both read it). The off axis is
 *   the loop passes' own regression net: the vectorizer stands down and
 *   every loop still runs through the OIR-converted bodies. A program
 *   that CALLS the SIMD surface refuses with E0300 under the off build;
 *   both engines must refuse identically (the refusal is the surface
 *   law, and a one-engine refusal is a divergence).
 *
 * The corpus is every program the repo's own legs already exercise: the
 * byte-identity fixture's corpus (tools/byteidentity.mjs's enumeration —
 * the examples at every opt level, the vectorizer-active shape, the
 * tests corpora slice, the switch variants), the whole `examples/`
 * directory at every opt level, the `tests/examples/*.test.rho` pin
 * suites at every opt level, and the dedicated parity pins at every opt
 * level.
 *
 * The two legs are one engine (Node's WebAssembly) under two
 * pipelines — the gate that clears flips a configuration, not a code
 * event. This module is both the harness the fast leg
 * (tools/oir-parity.test.mjs) drives over a representative subset and
 * the full-sweep runner:
 *
 *   node tools/oir-parity.mjs                          # the whole corpus, both axes
 *   node tools/oir-parity.mjs <filter>                 # one label substring
 *   node tools/oir-parity.mjs --record <path> [filter] # also write the A/B record
 *
 * The unfiltered run is the gate: the tally's divergences and compile
 * errors must be 0. With `--record`, the run writes the A/B record the
 * migration's evidence law names (lab/results/oir-parity-<date>.json:
 * the engines, the corpus, the per-comparison verdicts and the tally).
 * The machine's load is recorded with the run (the compile-twice legs
 * are CPU-bound; on a saturated machine the WALLS are meaningless but
 * the verdicts are not — parity is bytes, never time).
 */

import { readFileSync, readdirSync, statSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject, rhoClockImports } from "../packages/compiler/dist/src/index.js";
import { wasiByteImports } from "../packages/cli/dist/wasi.js";
import { diskResolver, stdScopes } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { hashWasm } from "./byteidentity.mjs";
import { EXAMPLE_FS_INPUT, importsFsTier } from "./wasmparity.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/**
 * Every A/B switch off, the byte-identity fixture's variant spelling —
 * the off-build plumbing must agree under both engines like the plain
 * builds do.
 */
const ALL_AB_OFF = {
  tailCallOpt: false,
  borrowSandwichOpt: false,
  elementGetBorrowOpt: false,
  boundsCompoundOpt: false,
  readOnlyCallOpt: false,
  readOnlyParamsOpt: false,
  devirtInterOpt: false,
  strengthDivRemOpt: false,
};

const EXAMPLES = [
  "fibonacci",
  "tail-recursion",
  "loops",
  "collections",
  "structs-and-traits",
  "result",
  "closures",
  "generics",
  "fixed-arrays",
  "bounds-and-unchecked",
  "slice-walks",
  "simd-lanes",
  "word-frequency",
  "sort-once",
  "mlp-xor",
  "arc-dial",
];

const TEST_FILES = ["basics.test.rho", "structs.test.rho", "collections.test.rho", "ml-random.test.rho"];

/**
 * The dedicated parity pins: one source each for a law the ADR names.
 * Every pin compiles under both engines and runs under both; the trap
 * pins must trap under both with agreeing pre-trap stdout, the float
 * pins make NaN/-0/f32 bit shapes observable through the printer, the
 * join pin carries disagreeing if-arm values into block arguments, and
 * the wrap pin holds the integer fold's wrapping to the wasm semantics.
 */
const PINS = [
  {
    label: "pin/float-nan-and-negzero",
    source: `fn main() -> i32 {
  let nan = 0.0 / 0.0;
  let neg0 = -1.0 * 0.0;
  let pos0 = 0.0;
  print(nan);
  print(nan == nan);
  print(nan < 1.0);
  print(nan >= 1.0);
  print(neg0);
  print(neg0 == pos0);
  print(1.0 / neg0);
  print(neg0 + pos0);
  print(pos0 + neg0);
  print(-(neg0));
  let f = if nan > 0.0 { 1.0 } else { 2.0 };
  print(f);
  0
}`,
  },
  {
    label: "pin/float-f32-rounding",
    source: `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(8, 0.0);
  a.set(0, 16777216.0);
  a.set(1, 16777217.0);
  a.set(2, 0.1);
  a.set(3, 1.0 / 3.0);
  a.set(4, 3.4028235 as f32 * 10.0 as f32);
  a.set(5, -1.0 * 0.0);
  let mut i = 0;
  let n = a.len();
  while i < n {
    print(a.get(i));
    i += 1;
  }
  print(a.get(2) + a.get(3));
  print(a.get(0) == a.get(1));
  0
}`,
  },
  {
    label: "pin/float-nan-through-loop",
    source: `fn main() -> i32 {
  let mut acc = 1.0;
  let mut i = 0;
  while i < 6 {
    acc = acc * 10.0;
    i += 1;
  }
  print(acc);
  let over = acc * acc * acc * acc * acc;
  print(over);
  print(over == over);
  print(over - over);
  let d = 1.0 / over;
  print(d);
  print(d == d);
  0
}`,
  },
  {
    label: "pin/int-wrap-and-fold",
    source: `fn main() -> i32 {
  let big = 2147483647;
  let wrapped = big + 1;
  print(wrapped);
  print(wrapped > 0);
  let m = (-2147483647 - 1);
  print(m - 1);
  let prod = 65536 * 65536;
  print(prod);
  let folded = 2 + 3 * 4 - 1;
  print(folded);
  let mut i = 2147483646;
  i += 1;
  i += 1;
  print(i);
  0
}`,
  },
  {
    label: "pin/i64-relay-and-print",
    source: `fn main() -> i64 {
  let big: i64 = 9223372036854775807;
  print(big);
  print(big + 1);
  let mut acc: i64 = 0;
  let mut i = 0;
  while i < 40 {
    acc = acc * 2 + 1;
    i += 1;
  }
  print(acc);
  acc
}`,
  },
  {
    label: "pin/if-join-block-args",
    source: `fn classify(x: i32) -> i32 {
  let mut v = 0;
  if x > 10 { v = x * 2; } else { v = x + 100; }
  let mut w = 0;
  if x > 10 { w = 7; }
  print(v + w);
  v
}

fn main() -> i32 {
  let mut i = 0;
  let mut s = 0;
  while i < 20 {
    s += classify(i);
    i += 3;
  }
  print(s);
  0
}`,
  },
  {
    label: "pin/loop-carry-and-continue",
    source: `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(32, 0);
  let n = a.len();
  let mut sum = 0;
  let mut i = 0;
  while i < n {
    if i % 3 == 0 { i += 1; continue; }
    if i == 17 { break; }
    let x = i * 3;
    let y = i * 3;
    sum += x + y + a.get(i);
    a.set(i, x);
    i += 1;
  }
  print(sum);
  print(a.get(5) + a.get(6));
  0
}`,
  },
  {
    label: "pin/trap-oob-after-print",
    source: `fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 0);
  println("before");
  let mut i = 0;
  let mut s = 0;
  while i < 3 {
    s += a.get(i);
    i += 1;
  }
  print(s);
  println("mid");
  print(a.get(9));
  println("after");
  0
}`,
  },
  {
    label: "pin/trap-div-zero",
    source: `fn main() -> i32 {
  let mut i = 12;
  println("before");
  while i > 0 {
    i -= 4;
  }
  print(i);
  println("mid");
  let z = 1 / i;
  print(z);
  println("after");
  0
}`,
  },
  {
    // The inliner spells every call site a `blockScope` region (early
    // returns included), so an inlined callee with an early return puts
    // the construction's scope walk and its leave edge through their
    // paces inside a loop body.
    label: "pin/blockscope-and-nested-if",
    source: `fn pick(x: i32) -> i32 {
  if x > 6 {
    return x * 1000;
  }
  let doubled = x * 2;
  if doubled > 8 {
    if doubled % 3 == 0 {
      return doubled + 7;
    }
    return doubled;
  }
  doubled + 1
}

fn main() -> i32 {
  let mut total = 0;
  let mut i = 0;
  while i < 10 {
    total += pick(i);
    i += 1;
  }
  print(total);
  0
}`,
  },
];

/** A standalone program compiled at one engine spelling: the CLI's
 * single-file compile shape, the wasmparity corpus's own. `extra` rides
 * the axis runner (the SIMD-off build's features list). */
function standalone(label, file, engine, extra) {
  const source = readFileSync(file, "utf8");
  const compiled = compileProject(source, {
    path: file,
    resolve: diskResolver(),
    scopes: [{ dir: dirname(file), dependencies: repoDependencyTable() }],
    ...(engine === "oir" ? { optPipeline: "oir" } : {}),
    ...extra,
  });
  return {
    ok: compiled.result.ok === true,
    wasm: compiled.result.wasm,
    diagnostics: compiled.result.diagnostics ?? [],
    counter: compiled.result.constProp,
  };
}

/** One `tests/examples/*.test.rho` suite compiled the way the
 * example-tests leg compiles them (the dependency-unit table). */
function testSuite(label, file, engine, extra) {
  const source = readFileSync(file, "utf8");
  const compiled = compileProject(source, {
    path: file,
    modulePath: `corpus/${label}`,
    scopes: [{ dir: join(ROOT, "tests", "examples"), dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
    dependencyUnits: ["test"],
    ...(engine === "oir" ? { optPipeline: "oir" } : {}),
    ...extra,
  });
  return {
    ok: compiled.result.ok === true,
    wasm: compiled.result.wasm,
    diagnostics: compiled.result.diagnostics ?? [],
    counter: compiled.result.constProp,
  };
}

/**
 * One byte-identity fixture shape compiled at one engine spelling: the
 * same compileProject call the fixture harness makes (the fixed
 * `corpus/...` display path, the std scopes), so the gate's fixtures are
 * the fixture's own programs — with the full result (not just the bytes)
 * so both engines' diagnostics and counters are visible.
 */
function compileFixture(source, name, opts, engine, extra) {
  const compiled = compileProject(source, {
    path: join(ROOT, "examples", `${name}.rho`),
    modulePath: `corpus/${name}.rho`,
    scopes: stdScopes(),
    resolve: diskResolver(),
    ...opts,
    ...(engine === "oir" ? { optPipeline: "oir" } : {}),
    ...extra,
  });
  return resultOf(compiled.result);
}

/** One fixture example's source, read once per run. */
function exampleSource(example) {
  return readFileSync(join(ROOT, "examples", `${example}.rho`), "utf8");
}

const VEC_ZIP_SOURCE = `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(1024, 0.0);
  let mut b: Array[f32] = Array.new(1024, 0.0);
  let mut c: Array[f32] = Array.new(1024, 0.0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    c.set(j, a.get(j) + b.get(j));
    j += 1;
  }
  0
}`;

/**
 * One corpus entry: `{ label, compile(engine, extra) }` — the engine is
 * "legacy" (the default pipeline) or "oir"; `extra` is the axis runner's
 * build option (the SIMD-off axis's features list), never an engine or
 * level override. Compilation happens at most once per axis per engine
 * per entry per run (the caller caches nothing; each axis compiles its
 * own modules).
 */
function byteidentityEntries() {
  const entries = [];
  const push = (label, compile) => entries.push({ label, compile });
  for (const example of EXAMPLES) {
    for (const opt of ["speed", "size", "none"]) {
      push(`fixture/examples/${example}@${opt}`, (engine, extra) =>
        compileFixture(exampleSource(example), example, { opt }, engine, extra));
    }
  }
  for (const opt of ["speed", "size", "none"]) {
    push(`fixture/inline/vec-zip@${opt}`, (engine, extra) =>
      compileFixture(VEC_ZIP_SOURCE, "vec-zip", { opt }, engine, extra));
  }
  const testsDir = join(ROOT, "tests", "examples");
  const testScopes = [{ dir: testsDir, dependencies: repoDependencyTable() }];
  for (const file of TEST_FILES) {
    const source = readFileSync(join(testsDir, file), "utf8");
    const path = join(testsDir, file);
    for (const opt of ["speed", "size", "none"]) {
      push(
        `fixture/tests/${file}@${opt}`,
        (engine, extra) => {
          const compiled = compileProject(source, {
            path,
            modulePath: `corpus/${file}`,
            scopes: testScopes,
            resolve: diskResolver(),
            dependencyUnits: ["test"],
            ...(opt === undefined ? {} : { opt }),
            ...(engine === "oir" ? { optPipeline: "oir" } : {}),
            ...extra,
          });
          return resultOf(compiled.result);
        },
      );
    }
  }
  push("fixture/examples/arc-dial@speed+ab-off", (engine, extra) =>
    compileFixture(exampleSource("arc-dial"), "arc-dial", { opt: "speed", ...ALL_AB_OFF }, engine, extra));
  push("fixture/examples/loops@speed+ab-off", (engine, extra) =>
    compileFixture(exampleSource("loops"), "loops", { opt: "speed", ...ALL_AB_OFF }, engine, extra));
  push("fixture/examples/fibonacci@none+tailcall-off", (engine, extra) =>
    compileFixture(exampleSource("fibonacci"), "fibonacci", { opt: "none", tailCallOpt: false }, engine, extra));
  return entries;
}

function resultOf(result) {
  return {
    ok: result.ok === true,
    wasm: result.wasm,
    diagnostics: result.diagnostics ?? [],
    counter: result.constProp,
  };
}

/**
 * The whole differential corpus, in a stable order: the byte-identity
 * fixture's enumeration, then every `examples/*.rho` at every opt
 * level, then the `tests/examples/*.test.rho` suites at every opt
 * level, then the dedicated pins at every opt level. Each entry's label
 * carries its level (`@speed` / `@size` / `@none`); the SIMD axis rides
 * the comparison, not the label.
 */
export function differentialCorpus() {
  const programs = [];
  for (const entry of byteidentityEntries()) programs.push(entry);
  const examplesDir = join(ROOT, "examples");
  for (const name of readdirSync(examplesDir).sort()) {
    if (name.endsWith(".rho")) {
      const file = join(examplesDir, name);
      if (statSync(file).isFile()) {
        for (const opt of ["speed", "size", "none"]) {
          programs.push({
            label: `examples/${name}@${opt}`,
            compile: (engine, extra) => standalone(`examples/${name}`, file, engine, { opt, ...extra }),
          });
        }
      }
    }
  }
  const testsDir = join(ROOT, "tests", "examples");
  for (const name of readdirSync(testsDir).sort()) {
    if (name.endsWith(".rho")) {
      const file = join(testsDir, name);
      for (const opt of ["speed", "size", "none"]) {
        programs.push({
          label: `tests/examples/${name}@${opt}`,
          compile: (engine, extra) => testSuite(name, file, engine, { opt, ...extra }),
        });
      }
    }
  }
  for (const pin of PINS) {
    for (const opt of ["speed", "size", "none"]) {
      programs.push({
        label: `${pin.label}@${opt}`,
        compile: (engine, extra) => {
          const compiled = compileProject(pin.source, {
            path: join(ROOT, "tools", ".oir-parity-pin.rho"),
            resolve: diskResolver(),
            scopes: [{ dir: ROOT, dependencies: repoDependencyTable() }],
            opt,
            ...(engine === "oir" ? { optPipeline: "oir" } : {}),
            ...extra,
          });
          return resultOf(compiled.result);
        },
      });
    }
  }
  return programs;
}

/* ------------------------------------------------------------------ */
/* The in-process run leg (rho run's engine path, live sampled after)  */
/* ------------------------------------------------------------------ */

/**
 * One module through the in-process engine. The live-object count is
 * sampled AFTER main returns (the leak check the parity law names); a
 * trapped run has no meaningful live count (the in-flight frames were
 * never dropped), so `live` stays undefined there.
 */
export { nodeLeg };
async function nodeLeg(wasm) {
  const stdout = [];
  const stderr = [];
  let fsDir = null;
  if (importsFsTier(new WebAssembly.Module(wasm))) {
    fsDir = mkdtempSync(join(tmpdir(), "rho-oir-parity-fs-"));
    writeFileSync(join(fsDir, "input.txt"), EXAMPLE_FS_INPUT, "utf8");
  }
  try {
    const host = wasiByteImports(
      (bytes, fd) => {
        (fd === 2 ? stderr : stdout).push(bytes);
      },
      () => null,
      fsDir === null ? undefined : { root: fsDir },
    );
    const imports = { ...rhoClockImports(), ...host.imports };
    let instance;
    try {
      ({ instance } = await WebAssembly.instantiate(wasm.slice(), imports));
    } catch (err) {
      // An import set no bound shim serves (an extern the host does not
      // carry): a named failure of THIS leg, compared against the other
      // leg's failure below — never a dead sweep.
      return {
        ended: "unbind",
        status: 1,
        error: String(err.message ?? err).slice(0, 200),
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
        live: undefined,
      };
    }
    host.attach(instance);
    const main = instance.exports["main"];
    if (typeof main !== "function") {
      return { ended: "no-main", status: 1, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), live: undefined };
    }
    let ret;
    try {
      ret = main();
    } catch (err) {
      const ended = err instanceof WebAssembly.RuntimeError ? "trap" : "error";
      return {
        ended,
        status: 1,
        error: String(err.message ?? err).slice(0, 200),
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
        live: undefined,
      };
    }
    const status =
      typeof ret === "number" ? ret & 255 : typeof ret === "bigint" ? Number(ret & 255n) : 0;
    const liveExport = instance.exports["__rho_live_objects"];
    const live = typeof liveExport === "function" ? liveExport() : undefined;
    return { ended: "returned", status, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), live };
  } finally {
    if (fsDir !== null) rmSync(fsDir, { recursive: true, force: true });
  }
}

/** First index where the two buffers differ, or -1 when they are equal. */
function firstDiff(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return i;
  }
  return a.length === b.length ? -1 : n;
}

/** A short printable head for a divergence report. */
function head(buf, at = 0) {
  return JSON.stringify(buf.toString("utf8", at, at + 100));
}

/**
 * The SIMD-off axis's build options: the baseline surface — a build
 * whose features list omits "simd" rejects every SIMD call at its site
 * (the checker's E0300) and stands the vectorizer down by capability.
 */
const SIMD_OFF_BUILD = { build: { features: [] } };

/** One diagnostic list's code sequence, for the refusal-agreement law. */
function refusalCodes(diagnostics) {
  return diagnostics.map((d) => `${d.code ?? d.severity}`).join(",");
}

/**
 * One program through both pipelines on one SIMD axis (`"on"` — the
 * default build — or `"off"` — the baseline surface). Verdict classes:
 *
 *   ok                — clean under both: statuses, both streams and the
 *                       exit leak count agree
 *   ok-trap           — both pipelines failed the run the same way; the
 *                       pre-failure stdout agrees bit-for-bit
 *   simd-refused-both — the off build refuses the program's SIMD calls
 *                       (E0300) under BOTH engines identically — the
 *                       surface law, named and excluded, never counted
 *                       green silently
 *   unbind-both       — both pipelines' modules declare an import set the
 *                       leg cannot bind (an extern the host does not carry)
 *                       — excluded, named, never counted green
 *   no-main           — a library unit: nothing to run (compile parity only)
 *   compile-error     — a pipeline failed to compile where the law does
 *                       not name the refusal (a gate failure)
 *   divergence        — the parity failure; `kind` names the drift
 */
export async function parityEntry(entry, simd = "on") {
  const extra = simd === "off" ? SIMD_OFF_BUILD : undefined;
  const compileOf = (engine) => entry.compile(engine, extra);
  const legacy = compileOf("legacy");
  if (!legacy.ok) {
    const oir = compileOf("oir");
    const legacyCodes = refusalCodes(legacy.diagnostics);
    const oirCodes = oir.ok ? "" : refusalCodes(oir.diagnostics);
    if (!oir.ok && legacyCodes === oirCodes && legacyCodes.includes("E0300")) {
      return {
        label: entry.label,
        simd,
        class: "simd-refused-both",
        detail: `the off build refuses the SIMD surface under both engines identically (${legacyCodes})`,
      };
    }
    if (!oir.ok) {
      return {
        label: entry.label,
        simd,
        class: "compile-error",
        detail: `both engines refuse, differently — legacy (${legacyCodes}) vs oir (${oirCodes})`,
      };
    }
    return {
      label: entry.label,
      simd,
      class: "compile-error",
      detail: `legacy: ${legacy.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; ").slice(0, 300)}`,
    };
  }
  const oir = compileOf("oir");
  if (!oir.ok) {
    return {
      label: entry.label,
      simd,
      class: "compile-error",
      detail: `oir: ${oir.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; ").slice(0, 300)}`,
    };
  }
  // The none-level law: the OIR step stands down there, so the bytes are
  // the legacy bytes exactly — both SIMD axes.
  const level = /@none/.test(entry.label) ? "none" : undefined;
  if (level === "none" && hashWasm(legacy.wasm) !== hashWasm(oir.wasm)) {
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "none-level-bytes",
      detail: "the OIR step stood down at the none level but the bytes moved",
    };
  }
  const n1 = await nodeLeg(legacy.wasm);
  if (n1.ended === "no-main") {
    return { label: entry.label, simd, class: "no-main", detail: "excluded — the unit defines no main; compile parity only" };
  }
  const n2 = await nodeLeg(oir.wasm);
  if (n1.ended === "unbind" || n2.ended === "unbind") {
    if (n1.ended === "unbind" && n2.ended === "unbind" && n1.error === n2.error) {
      return { label: entry.label, simd, class: "unbind-both", detail: `excluded — neither leg can bind the import set (${n1.error})` };
    }
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "unbind-drift",
      detail: `one pipeline's module binds and the other's does not (${n1.error ?? "bound"} vs ${n2.error ?? "bound"})`,
    };
  }
  if (n1.ended !== n2.ended) {
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "ended-drift",
      detail: `legacy ${n1.ended} (${n1.error ?? ""}) vs oir ${n2.ended} (${n2.error ?? ""}); pre-failure stdout ${at(n1.stdout, n2.stdout)}`,
    };
  }
  const outAt = firstDiff(n1.stdout, n2.stdout);
  if (outAt >= 0) {
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "stdout-drift",
      detail: `stdout differs at byte ${outAt}: legacy ${head(n1.stdout, outAt)} vs oir ${head(n2.stdout, outAt)}`,
    };
  }
  const errAt = firstDiff(n1.stderr, n2.stderr);
  if (errAt >= 0) {
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "stderr-drift",
      detail: `stderr differs at byte ${errAt}: legacy ${head(n1.stderr, errAt)} vs oir ${head(n2.stderr, errAt)}`,
    };
  }
  if (n1.status !== n2.status) {
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "status-drift",
      detail: `exit status ${n1.status} under legacy vs ${n2.status} under oir (stdout agrees, ${n1.stdout.length} bytes)`,
    };
  }
  if (n1.ended === "returned" && n1.live !== n2.live) {
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "leak-drift",
      detail: `__rho_live_objects at exit: legacy ${n1.live} vs oir ${n2.live}`,
    };
  }
  if (n1.ended === "returned" && n1.live !== 0) {
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "leak",
      detail: `both pipelines leak: ${n1.live} live object(s) at exit`,
    };
  }
  if (n1.ended === "returned") {
    return {
      label: entry.label,
      simd,
      class: "ok",
      detail: `status ${n1.status}, stdout ${n1.stdout.length}B, stderr ${n1.stderr.length}B, live ${n1.live} — agree`,
      bytesDiffer: hashWasm(legacy.wasm) !== hashWasm(oir.wasm),
    };
  }
  return {
    label: entry.label,
    simd,
    class: "ok-trap",
    detail: `both pipelines failed the run (${n1.ended}${n1.error ? `: ${n1.error}` : ""}); pre-failure stdout agrees (${n1.stdout.length} bytes)`,
    bytesDiffer: hashWasm(legacy.wasm) !== hashWasm(oir.wasm),
  };
}

function at(a, b) {
  const d = firstDiff(a, b);
  return d < 0 ? "agrees" : `differs at ${d}`;
}

/**
 * Run the differential over `programs` across the SIMD axes (default
 * both), calling `onResult` per comparison. Returns the tally: compared
 * -green (ok + ok-trap), the exclusions, the compile errors and the
 * divergences, with the divergence kinds and the byte-difference count
 * broken out (an OIR pass that produced byte-identical output everywhere
 * would be suspect — the point is to change bytes), plus every verdict
 * row for the record writer.
 */
export async function runDifferential(programs, onResult = undefined, axes = ["on", "off"]) {
  const tally = {
    total: programs.length * axes.length,
    ok: 0,
    okTrap: 0,
    simdRefusedBoth: 0,
    unbindBoth: 0,
    noMain: 0,
    compileError: 0,
    diverged: 0,
    bytesDiffer: 0,
    byAxis: {},
  };
  const kinds = {};
  const verdicts = [];
  for (const simd of axes) {
    const axisTally = {
      comparisons: programs.length,
      ok: 0,
      "ok-trap": 0,
      "simd-refused-both": 0,
      "unbind-both": 0,
      "no-main": 0,
      "compile-error": 0,
      divergence: 0,
    };
    tally.byAxis[simd] = axisTally;
    for (const entry of programs) {
      const verdict = await parityEntry(entry, simd);
      verdicts.push(verdict);
      if (verdict.class === "ok") tally.ok++;
      else if (verdict.class === "ok-trap") tally.okTrap++;
      else if (verdict.class === "simd-refused-both") tally.simdRefusedBoth++;
      else if (verdict.class === "unbind-both") tally.unbindBoth++;
      else if (verdict.class === "no-main") tally.noMain++;
      else if (verdict.class === "compile-error") tally.compileError++;
      else {
        tally.diverged++;
        kinds[verdict.kind] = (kinds[verdict.kind] ?? 0) + 1;
      }
      if (verdict.bytesDiffer) tally.bytesDiffer++;
      axisTally[verdict.class]++;
      onResult?.(verdict);
    }
  }
  return { tally, kinds, verdicts };
}

/** The sweep's own main: the whole corpus over both axes, a
 * per-divergence report, the gate, and — with `--record <path>` — the
 * A/B record the migration's evidence law names. */
export async function sweepMain(argv) {
  const args = argv.slice(2);
  let recordPath;
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--record") {
      recordPath = args[++i];
      if (!recordPath) {
        console.error("oir-parity: --record needs a path");
        process.exit(2);
      }
    } else {
      rest.push(args[i]);
    }
  }
  const filter = rest[0];
  const all = differentialCorpus();
  const programs = filter ? all.filter((p) => p.label.includes(filter)) : all;
  const load = await import("node:os");
  const loadStart = load.loadavg();
  console.log(
    `oir differential sweep — ${programs.length} corpus programs x 2 SIMD axes, loadavg ${loadStart
      .map((x) => x.toFixed(2))
      .join("/")}`,
  );
  const started = Date.now();
  const { tally, kinds, verdicts } = await runDifferential(programs, (verdict) => {
    if (verdict.class === "ok") return; // the tally line speaks for the green
    const tag =
      verdict.class === "divergence"
        ? "RED"
        : verdict.class === "compile-error"
          ? "COMPILE"
          : "SKIP";
    console.log(
      `${tag} ${verdict.label} [${verdict.simd}/${verdict.class}${verdict.kind ? `/${verdict.kind}` : ""}] ${verdict.detail}`,
    );
  });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `oir-parity: ${tally.total} comparisons (${programs.length} programs x on/off) — ${tally.ok} parity ok, ` +
      `${tally.okTrap} failed-under-both (pre-failure stdout agrees), ${tally.simdRefusedBoth} simd-refused-under-both, ` +
      `${tally.unbindBoth} unbindable-under-both, ${tally.noMain} library units, ` +
      `${tally.compileError} compile errors, ${tally.diverged} divergences ` +
      `${Object.keys(kinds).length > 0 ? `(${Object.entries(kinds).map(([k, v]) => `${k} ${v}`).join(", ")})` : ""} — ` +
      `the OIR engine's bytes differ on ${tally.bytesDiffer} of the green entries — ${seconds}s`,
  );
  const diverged = tally.diverged + tally.compileError > 0;
  if (recordPath !== undefined) {
    writeRecord(recordPath, { loadStart, loadEnd: load.loadavg(), all, programs, tally, kinds, verdicts, seconds, diverged }, load);
  }
  process.exit(diverged ? 1 : 0);
}

/** The A/B record: the engines, the corpus, the method, the machine and
 * every verdict row — the schema the other lab/results records speak
 * (date, what, adr, runner, method, machine, then the numbers). */
function writeRecord(path, { loadStart, loadEnd, all, programs, tally, kinds, verdicts, seconds, diverged }, load) {
  const record = {
    date: new Date().toISOString().slice(0, 10),
    what: "the oir differential gate's widened sweep: the corpus at every opt level (speed, size, none) with SIMD on and off, the structured-SSA pipeline vs the legacy oracle",
    adr: "spec/internals/optimization-ir.md (decision 4, the differential gate; the owner's 2026-12-28 decision)",
    runner: "node tools/oir-parity.mjs --record " + path,
    verdict: diverged ? "RED — the gate broke" : "GREEN — every comparison agrees (or refuses identically under the named law)",
    engines: {
      legacy: "the default pipeline (CompileOptions.optPipeline unset, i.e. 'legacy') — the semantic oracle",
      oir: "the structured-SSA pipeline (CompileOptions.optPipeline: 'oir') — the substrate under migration",
    },
    method: {
      parity: "stdout bytes, stderr bytes, exit status, trap agreement (pre-failure stdout bit-for-bit), __rho_live_objects at exit; the float bit patterns ride the printed bytes (the printer is round-trip exact)",
      axes: ["simd on: the default build", "simd off: build.features = [] — the baseline surface; the checker refuses every SIMD call (E0300) and the vectorizer stands down by capability"],
      opt_levels: ["speed", "size", "none"],
      none_law: "at the none level the OIR step stands down — its bytes must equal the legacy bytes exactly, both SIMD axes",
      refusal_law: "an E0300 refusal under the off build must come from both engines with the same diagnostic codes; any other compile refusal is a gate failure",
      exclusions: "unbind-both (an import set the host leg cannot bind) and no-main (library units) are named, never counted green silently",
    },
    machine: {
      platform: `${load.platform()} ${load.arch()} ${load.release()}`,
      node: process.version,
      cpus: load.cpus().length,
      loadavg_start: loadStart,
      loadavg_end: loadEnd,
      load_note: "the compile-twice legs are CPU-bound; on a saturated machine the walls are meaningless but the verdicts are not — parity is bytes, never time",
    },
    corpus: {
      programs: programs.length,
      of_catalog: all.length,
      comparisons: tally.total,
      by_prefix: Object.entries(
        programs.reduce((acc, p) => {
          const prefix = p.label.split("/")[0];
          acc[prefix] = (acc[prefix] ?? 0) + 1;
          return acc;
        }, {}),
      ).map(([prefix, n]) => `${prefix}: ${n}`),
    },
    tally: {
      ...tally,
      kinds,
      seconds,
    },
    verdicts: verdicts.map((v) => ({
      label: v.label,
      simd: v.simd,
      class: v.class,
      ...(v.kind !== undefined ? { kind: v.kind } : {}),
      ...(v.bytesDiffer !== undefined ? { bytes_differ: v.bytesDiffer } : {}),
      detail: v.detail,
    })),
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(record, null, 1) + "\n");
  console.log(`oir-parity: record written to ${path} (${verdicts.length} verdict rows)`);
}

const ENTRY = fileURLToPath(import.meta.url);
if (process.argv[1] && process.argv[1] === ENTRY) {
  await sweepMain(process.argv);
}
