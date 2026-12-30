/**
 * The differential gate (spec/internals/optimization-ir.md, decision 4
 * and the flip decision): every corpus program compiles through the ONE
 * pipeline — the structured-SSA substrate, the default since the flip —
 * and its module runs in-process (the `rho run` engine path: the CLI's
 * byte-exact WASI shim, the built-in clock, main() called directly),
 * judged against the RECORDED oracle face
 * (lab/results/oir-baseline-2026-12-30-retake.json): the observable outputs
 * the flip-era green sweep recorded, re-taken as the tree moved — after
 * the counting cures legitimately moved the none-level RC spelling,
 * after the day's backend cures and the facts-precision change
 * legitimately moved the recorded module hashes, after the lowering
 * cures re-spelled every compilable module's bytes (the disposal walk's
 * dense jump table the widest mover) while the edited examples moved
 * their printed lines, and after the residue cures moved the last
 * bailing functions onto the substrate (every observable output
 * agreeing; the predecessor files carry the supersededBy headers) —
 * the `--baseline-out` mode re-records it off a green run only, and the
 * corpus compiles with a fixed display path so the checkout layout
 * never lands in the bytes. After the flip there is no live legacy
 * engine to race — the seven legacy pass files are gone — so parity
 * rides the recorded oracle, and `--opt none` remains the live oracle
 * in the older sense: at the none level no optimizing pass runs on
 * either side of the record, so the flipped tree's none bytes must
 * equal the baseline's none bytes EXACTLY (the module hash pins it).
 * The gate compares:
 *
 *   - stdout bytes and stderr bytes (sha256 against the recorded row),
 *   - the exit status (main's low-byte relay),
 *   - trap behavior: a run that traps must trap exactly where the
 *     recorded oracle trapped, with the stdout written before the
 *     failure agreeing bit-for-bit (the trap record's own bytes ride
 *     stderr),
 *   - `__rho_live_objects()` at exit for every clean run — the leak
 *     check the oracle answered 0 to and the flipped tree must answer 0
 *     to,
 *   - the float answers as PRINTED bytes, which carry the bit patterns:
 *     the printer's spelling is round-trip exact, so an equal byte
 *     stream is an equal bit stream; the dedicated pins make the ADR's
 *     named shapes observable end to end (NaN propagation, `-0.0`, f32
 *     rounding, and a `reinterpret`-free build's only lawful NaN
 *     producers — division by zero and the math builtins).
 *
 * The corpus runs over TWO AXES (the baseline rows carry both):
 *
 * - **The opt level, explicit**: `speed`, `size` and `none` — every
 *   corpus program compiles at every level, not just the fixture's
 *   slice. At `none` no optimizing pass runs on either side of the
 *   record, so the flipped tree's bytes must equal the recorded bytes
 *   EXACTLY — the module hash pins it, a free extra assertion the gate
 *   carries.
 * - **The SIMD surface, on and off**: `on` is the default build; `off`
 *   compiles with `build: { features: [] }` — the baseline surface the
 *   features tier law defines (project.ts's checker gate and the
 *   vectorizer's by-capability refusal both read it). The off axis is
 *   the loop passes' own regression net: the vectorizer stands down and
 *   every loop still runs through the substrate-converted bodies. A
 *   program that CALLS the SIMD surface refuses with E0300 under the
 *   off build; the flipped tree must refuse exactly as the recorded
 *   oracle refused (the refusal is the surface law, and a drift in the
 *   refusal is a divergence).
 *
 * The runs ride TWO ENGINES: Node's WebAssembly (the in-process leg,
 * the leak check included) and, when a `wasmtime` answers on PATH (or
 * `RHO_WASMTIME` names one), the reference runtime — the same
 * `wasmtime run` mirror the engine-parity sweep drives. The wasmtime
 * leg re-runs the module and holds the recorded face's law (stdout
 * bytes, exit status, trap agreement);
 * `__rho_live_objects` is observable only in-process, so the leak check
 * rides the node leg alone. A module whose imports the host does not
 * bind stays excluded as the row names it.
 *
 * The gate also carries THE CENSUS: every corpus program's compile must
 * report zero declined functions — a bail reason of any spelling is a
 * `census-red` verdict, a gate failure by itself. The conversion
 * surface is the whole language the pipeline lowers; the census is how
 * a decline gets caught the day it appears.
 *
 * The corpus is every program the repo's own legs already exercise: the
 * byte-identity fixture's corpus (tools/byteidentity.mjs's enumeration —
 * the examples at every opt level, the vectorizer-active shape, the
 * tests corpora slice, the switch variants), the whole `examples/`
 * directory at every opt level, the whole `tests/examples/*.test.rho`
 * set at every opt level, every `lab/kernels/*.rho` at every opt level,
 * and the dedicated parity pins at every opt level.
 *
 * This module is both the harness the fast leg (tools/oir-parity.test.mjs)
 * drives over a representative subset and the full-sweep runner:
 *
 *   node tools/oir-parity.mjs --vs-baseline <rows>                     # the flipped tree vs the recorded oracle
 *   node tools/oir-parity.mjs --vs-baseline <rows> <filter>            # one label substring
 *   node tools/oir-parity.mjs --vs-baseline <rows> --record <path> [f] # also write the A/B record
 *   node tools/oir-parity.mjs --baseline-out <rows>                    # re-record the oracle face (green runs only)
 *
 * The unfiltered run is the gate: the tally's divergences, compile
 * errors and census reds must be 0. With `--record`, the run writes the
 * A/B record the migration's evidence law names
 * (lab/results/oir-parity-<date>.json: the engines, the corpus, the
 * per-comparison verdicts and the tally, plus the compile-time A/B —
 * the whole-corpus legacy/oir compile times with the per-program worst
 * named). The machine's load is recorded with the run (the
 * compile-twice legs are CPU-bound; on a saturated machine the WALLS
 * are meaningless but the verdicts are not — parity is bytes, never
 * time; the A/B margins are read only off quiet-machine runs).
 */

import { readFileSync, readdirSync, statSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject, rhoClockImports } from "../packages/compiler/dist/src/index.js";
import { wasiByteImports } from "../packages/cli/dist/wasi.js";
import { diskResolver, stdScopes } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { hashWasm } from "./byteidentity.mjs";
import { EXAMPLE_FS_INPUT, engineClass, findWasmtime, importsFsTier, wasmtimeLeg } from "./wasmparity.mjs";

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
    // The labeled break/continue flag protocol, end to end: the lowerer
    // spells the flag's `!= 0` test before the flag's first store (the
    // wasm zero-init read) and its stores ride plain scalar slots the
    // conversion dissolves. The construction models the zero-init read
    // and re-materializes a dissolved write to any slot a read
    // synthesized as undefined (the cell fixup), so the break-outer
    // protocol answers the FIRST cross match — a dataset with several
    // makes the difference observable (a missing break would answer the
    // last one, a missing reset the wrong exit).
    label: "pin/labeled-break-flag-protocol",
    source: `fn firstCross(a: Array[i32], b: Array[i32]) -> i32 {
  outer: for i in 0..a.len() {
    for j in 0..b.len() {
      if a[i] == b[j] {
        return a[i] * 100 + i * 10 + j;
      }
    }
  }
  -1
}
fn firstCrossHit(a: Array[i32], b: Array[i32]) -> i32 {
  let mut hit = -1;
  outer: for i in 0..a.len() {
    for j in 0..b.len() {
      if a[i] == b[j] {
        hit = a[i];
        break outer;
      }
    }
  }
  hit
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut b: Array[i32] = Array.new();
  for n in 1..6 {
    a.push(n * 3);
    b.push(n * 5);
  }
  print(firstCross(a, b));
  print(firstCrossHit(a, b));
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

/** A standalone program compiled at one axis spelling: the CLI's
 * single-file compile shape, the wasmparity corpus's own. `extra` rides
 * the axis runner (the SIMD-off build's features list) and the corpus
 * walker's opt level. The fixed display path keeps the one place a path
 * lands in the bytes (the trap source name) off the checkout's absolute
 * layout — the same law the byte-identity fixture's compile spells — so
 * the none-level module hashes are checkout-stable. */
function standalone(label, file, extra) {
  const source = readFileSync(file, "utf8");
  const compiled = compileProject(source, {
    path: file,
    modulePath: `corpus/${label.replace(/@.*$/, "")}`,
    resolve: diskResolver(),
    scopes: [{ dir: dirname(file), dependencies: repoDependencyTable() }],
    ...extra,
  });
  return {
    ok: compiled.result.ok === true,
    wasm: compiled.result.wasm,
    diagnostics: compiled.result.diagnostics ?? [],
    counter: compiled.result.constProp,
    census: compiled.result.bailCensus,
  };
}

/** One `tests/examples/*.test.rho` suite compiled the way the
 * example-tests leg compiles them (the dependency-unit table). */
function testSuite(label, file, extra) {
  const source = readFileSync(file, "utf8");
  const compiled = compileProject(source, {
    path: file,
    modulePath: `corpus/${label}`,
    scopes: [{ dir: join(ROOT, "tests", "examples"), dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
    dependencyUnits: ["test"],
    ...extra,
  });
  return {
    ok: compiled.result.ok === true,
    wasm: compiled.result.wasm,
    diagnostics: compiled.result.diagnostics ?? [],
    counter: compiled.result.constProp,
    census: compiled.result.bailCensus,
  };
}

/**
 * One byte-identity fixture shape compiled at one engine spelling: the
 * same compileProject call the fixture harness makes (the fixed
 * `corpus/...` display path, the std scopes), so the gate's fixtures are
 * the fixture's own programs — with the full result (not just the bytes)
 * so both engines' diagnostics and counters are visible.
 */
function compileFixture(source, name, opts, extra) {
  const compiled = compileProject(source, {
    path: join(ROOT, "examples", `${name}.rho`),
    modulePath: `corpus/${name}.rho`,
    scopes: stdScopes(),
    resolve: diskResolver(),
    ...opts,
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
 * One corpus entry: `{ label, compile(extra) }` — `extra` is the axis
 * runner's build option (the SIMD-off axis's features list), never a
 * level override. Compilation happens at most once per axis per entry
 * per run (the caller caches nothing; each axis compiles its own
 * modules).
 */
function byteidentityEntries() {
  const entries = [];
  const push = (label, compile) => entries.push({ label, compile });
  for (const example of EXAMPLES) {
    for (const opt of ["speed", "size", "none"]) {
      push(`fixture/examples/${example}@${opt}`, (extra) =>
        compileFixture(exampleSource(example), example, { opt }, extra));
    }
  }
  for (const opt of ["speed", "size", "none"]) {
    push(`fixture/inline/vec-zip@${opt}`, (extra) =>
      compileFixture(VEC_ZIP_SOURCE, "vec-zip", { opt }, extra));
  }
  const testsDir = join(ROOT, "tests", "examples");
  const testScopes = [{ dir: testsDir, dependencies: repoDependencyTable() }];
  for (const file of TEST_FILES) {
    const source = readFileSync(join(testsDir, file), "utf8");
    const path = join(testsDir, file);
    for (const opt of ["speed", "size", "none"]) {
      push(
        `fixture/tests/${file}@${opt}`,
        (extra) => {
          const compiled = compileProject(source, {
            path,
            modulePath: `corpus/${file}`,
            scopes: testScopes,
            resolve: diskResolver(),
            dependencyUnits: ["test"],
            ...(opt === undefined ? {} : { opt }),
            ...extra,
          });
          return resultOf(compiled.result);
        },
      );
    }
  }
  push("fixture/examples/arc-dial@speed+ab-off", (extra) =>
    compileFixture(exampleSource("arc-dial"), "arc-dial", { opt: "speed", ...ALL_AB_OFF }, extra));
  push("fixture/examples/loops@speed+ab-off", (extra) =>
    compileFixture(exampleSource("loops"), "loops", { opt: "speed", ...ALL_AB_OFF }, extra));
  push("fixture/examples/fibonacci@none+tailcall-off", (extra) =>
    compileFixture(exampleSource("fibonacci"), "fibonacci", { opt: "none", tailCallOpt: false }, extra));
  return entries;
}

function resultOf(result) {
  return {
    ok: result.ok === true,
    wasm: result.wasm,
    diagnostics: result.diagnostics ?? [],
    counter: result.constProp,
    census: result.bailCensus,
  };
}

/**
 * One compile's decline summary across the WHOLE census surface: the
 * constprop counters (the gate's original channel) and the per-pass
 * bailCensus (pipeline.ts's outputs — the conversion split of every
 * substrate pass that ran). Undefined when nothing declined; otherwise
 * the named detail a census-red verdict carries.
 */
function censusDeclineOf(r) {
  const parts = [];
  const bailed = r.counter?.bailedFuncs ?? 0;
  const bailReasons = Object.entries(r.counter?.bailReasons ?? {});
  if (bailed > 0 || bailReasons.length > 0) {
    parts.push(`constprop ${bailed} bailed (${bailReasons.map(([rn, n]) => `${rn} x${n}`).join(", ")})`);
  }
  for (const [pass, e] of Object.entries(r.census ?? {})) {
    const reasons = Object.entries(e.bailReasons ?? {});
    if ((e.bailedFuncs ?? 0) > 0 || reasons.length > 0) {
      parts.push(`${pass} ${e.bailedFuncs ?? 0} bailed (${reasons.map(([rn, n]) => `${rn} x${n}`).join(", ")})`);
    }
  }
  return parts.length > 0 ? `the compile declined: ${parts.join("; ")}` : undefined;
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
            compile: (extra) => standalone(`examples/${name}`, file, { opt, ...extra }),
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
          compile: (extra) => testSuite(name, file, { opt, ...extra }),
        });
      }
    }
  }
  const kernelsDir = join(ROOT, "lab", "kernels");
  for (const name of readdirSync(kernelsDir).sort()) {
    const file = join(kernelsDir, name);
    if (name.endsWith(".rho") && statSync(file).isFile()) {
      for (const opt of ["speed", "size", "none"]) {
        programs.push({
          label: `kernels/${name}@${opt}`,
          compile: (extra) => standalone(`kernels/${name}`, file, { opt, ...extra }),
        });
      }
    }
  }
  for (const pin of PINS) {
    for (const opt of ["speed", "size", "none"]) {
      programs.push({
        label: `${pin.label}@${opt}`,
        compile: (extra) => {
          const compiled = compileProject(pin.source, {
            path: join(ROOT, "tools", ".oir-parity-pin.rho"),
            resolve: diskResolver(),
            scopes: [{ dir: ROOT, dependencies: repoDependencyTable() }],
            opt,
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
 * default build — or `"off"` — the baseline surface). When
 * `wasmtimeBin` names the reference runtime, the two modules also run
 * under `wasmtime run` and the same parity law holds there. Verdict
 * classes:
 *
 *   ok                — clean under both: statuses, both streams and the
 *                       exit leak count agree (the wasmtime leg agrees
 *                       too, when it ran)
 *   ok-trap           — both pipelines failed the run the same way; the
 *                       pre-failure stdout agrees bit-for-bit
 *   simd-refused-both — the off build refuses the program's SIMD calls
 *                       (E0300) under BOTH engines identically — the
 *                       surface law, named and excluded, never counted
 *                       green silently
 *   unbind-both       — both pipelines' modules declare an import set the
 *                       legs cannot bind (an extern the host does not carry)
 *                       — excluded, named, never counted green
 *   no-main           — a library unit: nothing to run (compile parity only)
 *   compile-error     — a pipeline failed to compile where the law does
 *                       not name the refusal (a gate failure)
 *   census-red        — the OIR engine's compile declined at least one
 *                       function of the program (the conversion surface
 *                       is the whole language; a decline is a gate failure)
 *   divergence        — the parity failure; `kind` names the drift
 *
 * The verdict carries the wall-clock of both compiles (`legacyMs`,
 * `oirMs`) — the compile-time A/B the record summarizes; the verdicts
 * themselves are bytes, never time.
 */
/** Hex sha256 of one byte buffer (the baseline rows' digest). */
function shaOf(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/**
 * One row of the flip's baseline (the oracle's observable face for one
 * corpus program on one SIMD axis): the run digests both the migrated
 * tree and its successors compare against. Recorded by the two-engine
 * sweep with `--baseline-out`; consumed by the single-pipeline gate's
 * `--vs-baseline` mode after the flip.
 */
// (the shape is documented at the write site in parityEntry)

/**
 * One program through the flipped tree's single pipeline on one SIMD
 * axis, judged against the recorded oracle face (`baseline` — the rows
 * the pre-flip green sweep's `--baseline-out` wrote). Verdict classes:
 *
 *   ok                — clean: statuses, both streams and the exit leak
 *                       count equal the recorded row's (the wasmtime leg
 *                       agrees with the row's face, when both ran)
 *   ok-trap           — the run fails exactly where the oracle failed,
 *                       with the pre-failure stdout equal
 *   simd-refused      — the off build refuses the program's SIMD calls
 *                       with the recorded codes (the surface law)
 *   unbind            — the module declares an import set the host does
 *                       not carry, as the row records
 *   no-main           — a library unit: nothing to run (compile parity
 *                       against the row's class only)
 *   baseline-miss     — the corpus moved under the baseline (a gate
 *                       failure: re-record the baseline beside the change)
 *   compile-error     — the flipped tree refuses where the oracle
 *                       compiled, or refuses with different codes
 *   census-red        — the compile declined at least one function (a
 *                       gate failure by itself)
 *   divergence        — the parity failure; `kind` names the drift
 *
 * The none level's row pins the module hash exactly (no optimizing pass
 * runs on either side of the record). Every green row's compile wall is
 * carried on the verdict — the flipped tree's compile-time line of the
 * record joins it against the pre-flip record's legacy walls.
 */
export async function baselineEntry(entry, simd = "on", wasmtimeBin = undefined, baseline = undefined) {
  const extra = simd === "off" ? SIMD_OFF_BUILD : undefined;
  const key = `${entry.label}|${simd}`;
  const row = baseline?.rows[key];
  const t0 = performance.now();
  const r = entry.compile(extra);
  const ms = performance.now() - t0;
  if (row === undefined) {
    return { label: entry.label, simd, class: "baseline-miss", detail: `no recorded oracle row for ${key} — the corpus moved under the baseline; re-record it beside the change` };
  }
  if (!r.ok) {
    const codes = refusalCodes(r.diagnostics);
    if (row.class === "simd-refused-both" && codes === row.refusalCodes) {
      return {
        label: entry.label,
        simd,
        class: "simd-refused",
        detail: `the off build refuses the SIMD surface exactly as the oracle did (${codes})`,
        compileMs: ms,
      };
    }
    if (row.class === "simd-refused-both") {
      return {
        label: entry.label,
        simd,
        class: "divergence",
        kind: "refusal-codes-drift",
        detail: `the off build refuses with ${codes}, the oracle refused with ${row.refusalCodes}`,
        compileMs: ms,
      };
    }
    return {
      label: entry.label,
      simd,
      class: "compile-error",
      detail: `the flipped tree refuses where the oracle compiled: ${r.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; ").slice(0, 300)}`,
      compileMs: ms,
    };
  }
  if (row.class === "compile-error" || row.class === "simd-refused-both") {
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "compile-face-drift",
      detail: `the flipped tree compiles where the recorded oracle's face is '${row.class}'`,
      compileMs: ms,
    };
  }
  // The census: the compile declines no function — the bail tally of any
  // spelling is a gate failure of its own, never a parity pass (a
  // declined function rides the in-step MIR treatment and could drift
  // from the converted ones without the differential ever seeing the
  // seam).
  const decline = censusDeclineOf(r);
  if (decline !== undefined) {
    return {
      label: entry.label,
      simd,
      class: "census-red",
      detail: decline,
      compileMs: ms,
    };
  }
  // The none level's byte law: no optimizing pass runs there on either
  // side of the record — the bytes equal the recorded module exactly.
  // The host-clock class is the named exemption: its compile folds the
  // clock the module imports, so its bytes differ between any two runs
  // by construction; its behavior digests still hold against the record.
  const hash = hashWasm(r.wasm);
  const clockClass = engineClass(r.wasm) === "host-clock";
  if (/@none/.test(entry.label) && row.wasmSha !== undefined && hash !== row.wasmSha && !clockClass) {
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "none-level-bytes",
      detail: "the none level's bytes moved off the recorded oracle's",
      compileMs: ms,
    };
  }
  const n = await nodeLeg(r.wasm);
  if (row.class === "unbind-both") {
    if (n.ended === "unbind" && n.error === row.unbindError) {
      return { label: entry.label, simd, class: "unbind", detail: `excluded — the import set the host does not carry, as recorded (${n.error})` };
    }
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "unbind-drift",
      detail: `the import-binding face moved off the record (${n.ended}${n.error ? `: ${n.error}` : ""} vs recorded '${row.unbindError}')`,
      compileMs: ms,
    };
  }
  if (row.class === "no-main") {
    if (n.ended === "no-main") {
      return { label: entry.label, simd, class: "no-main", detail: "excluded — the unit defines no main; compile parity only, as recorded" };
    }
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "no-main-drift",
      detail: `the unit grew a main the record does not carry (${n.ended})`,
      compileMs: ms,
    };
  }
  if (n.ended === "unbind") {
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "unbind-drift",
      detail: `the module stopped binding an import set the oracle bound (${n.error ?? "unbind"})`,
      compileMs: ms,
    };
  }
  if (n.ended === "no-main") {
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "no-main-drift",
      detail: "the unit lost its main",
      compileMs: ms,
    };
  }
  if (n.ended !== row.ended) {
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "ended-drift",
      detail: `ended ${n.ended} (${n.error ?? ""}) vs recorded '${row.ended}'${row.error ? ` (${row.error})` : ""}; pre-failure stdout ${at2(n.stdout, row)}`,
      compileMs: ms,
    };
  }
  const outSha = shaOf(n.stdout);
  if (outSha !== row.stdoutSha) {
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "stdout-drift",
      detail: `stdout moved off the recorded oracle's (${n.stdout.length}B now, recorded digest ${row.stdoutSha.slice(0, 12)})`,
      compileMs: ms,
    };
  }
  const errSha = shaOf(n.stderr);
  if (errSha !== row.stderrSha) {
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "stderr-drift",
      detail: "stderr moved off the recorded oracle's",
      compileMs: ms,
    };
  }
  if (n.status !== row.status) {
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "status-drift",
      detail: `exit status ${n.status} vs recorded ${row.status} (stdout agrees, ${n.stdout.length} bytes)`,
      compileMs: ms,
    };
  }
  if (n.ended === "returned" && n.live !== row.live) {
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "leak-drift",
      detail: `__rho_live_objects at exit: ${n.live} vs recorded ${row.live}`,
      compileMs: ms,
    };
  }
  if (n.ended === "returned" && n.live !== 0) {
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "leak",
      detail: `${n.live} live object(s) at exit — the leak law the oracle already held`,
      compileMs: ms,
    };
  }
  // The reference-runtime leg: the module under `wasmtime run`, against
  // the row's recorded face. The live-object count is observable only
  // in-process — the leak law rides the node leg alone.
  let wasmtimeNote = "";
  if (wasmtimeBin !== undefined) {
    const c = engineClass(r.wasm);
    if (c === "eligible" && row.wasmtime !== null && row.wasmtime !== undefined) {
      const w = wasmtimeLeg(r.wasm, wasmtimeBin);
      if (w.spawnError !== null) {
        wasmtimeNote = `; wasmtime unavailable (${w.spawnError})`;
      } else {
        const wOut = shaOf(w.stdout);
        const clean = w.status === 0;
        const cleanRow = row.wasmtime.status === 0;
        if (clean !== cleanRow) {
          return {
            label: entry.label,
            simd,
            class: "divergence",
            kind: "wasmtime-ended-drift",
            detail: `wasmtime: exited ${w.status}, recorded ${row.wasmtime.status}; pre-failure stdout ${wOut === row.wasmtime.stdoutSha ? "agrees" : "differs"}`,
            compileMs: ms,
          };
        }
        if (wOut !== row.wasmtime.stdoutSha) {
          return {
            label: entry.label,
            simd,
            class: "divergence",
            kind: "wasmtime-stdout-drift",
            detail: `wasmtime: stdout moved off the recorded oracle's`,
            compileMs: ms,
          };
        }
        if (w.status !== row.wasmtime.status) {
          return {
            label: entry.label,
            simd,
            class: "divergence",
            kind: "wasmtime-status-drift",
            detail: `wasmtime: exit status ${w.status} vs recorded ${row.wasmtime.status} (stdout agrees, ${w.stdout.length} bytes)`,
            compileMs: ms,
          };
        }
        wasmtimeNote = `; wasmtime agrees (status ${w.status}, stdout ${w.stdout.length}B)`;
      }
    } else if (row.wasmtime === null) {
      wasmtimeNote = "; wasmtime excluded (the row carries no reference-runtime face)";
    } else {
      wasmtimeNote = `; wasmtime excluded (${c})`;
    }
  }
  if (n.ended === "returned") {
    return {
      label: entry.label,
      simd,
      class: "ok",
      detail: `status ${n.status}, stdout ${n.stdout.length}B, stderr ${n.stderr.length}B, live ${n.live} — the recorded oracle's face, held${wasmtimeNote}`,
      compileMs: ms,
      bytesMoved: hash !== row.wasmSha,
      // The produced module's own hash beside the moved flag: the drift
      // alarm's first input — the record names what the bytes became.
      moduleSha: hash,
    };
  }
  return {
    label: entry.label,
    simd,
    class: "ok-trap",
    detail: `the run failed as the oracle did (${n.ended}${n.error ? `: ${n.error}` : ""}); pre-failure stdout agrees (${n.stdout.length} bytes)${wasmtimeNote}`,
    compileMs: ms,
    bytesMoved: hash !== row.wasmSha,
    moduleSha: hash,
  };
}

/** The recorded-row cousin of `at`: where the live stdout first leaves
 * the row's recorded digest — by length head only (the digest is the
 * law; the head is for the human reading the red line). */
function at2(buf, row) {
  return `${buf.length}B (recorded digest ${row.stdoutSha.slice(0, 12)})`;
}

function at(a, b) {
  const d = firstDiff(a, b);
  return d < 0 ? "agrees" : `differs at ${d}`;
}

/**
 * Run the differential over `programs` across the SIMD axes (default
 * both), calling `onResult` per comparison. Returns the tally: compared
 * -green (ok + ok-trap), the exclusions, the compile errors, the census
 * reds and the divergences, with the divergence kinds and the
 * byte-difference count broken out (an OIR pass that produced
 * byte-identical output everywhere would be suspect — the point is to
 * change bytes), plus every verdict row for the record writer and the
 * compile-time A/B the rows carry.
 */
export async function runDifferential(programs, onResult = undefined, axes = ["on", "off"], wasmtimeBin = undefined, baseline = undefined) {
  const tally = {
    total: programs.length * axes.length,
    ok: 0,
    okTrap: 0,
    simdRefused: 0,
    unbind: 0,
    noMain: 0,
    compileError: 0,
    censusRed: 0,
    baselineMiss: 0,
    diverged: 0,
    bytesMoved: 0,
    byAxis: {},
  };
  const kinds = {};
  const verdicts = [];
  for (const simd of axes) {
    const axisTally = {
      comparisons: programs.length,
      ok: 0,
      "ok-trap": 0,
      "simd-refused": 0,
      unbind: 0,
      "no-main": 0,
      "compile-error": 0,
      "census-red": 0,
      "baseline-miss": 0,
      divergence: 0,
    };
    tally.byAxis[simd] = axisTally;
    for (const entry of programs) {
      const verdict = await baselineEntry(entry, simd, wasmtimeBin, baseline);
      verdicts.push(verdict);
      if (verdict.class === "ok") tally.ok++;
      else if (verdict.class === "ok-trap") tally.okTrap++;
      else if (verdict.class === "simd-refused") tally.simdRefused++;
      else if (verdict.class === "unbind") tally.unbind++;
      else if (verdict.class === "no-main") tally.noMain++;
      else if (verdict.class === "compile-error") tally.compileError++;
      else if (verdict.class === "census-red") tally.censusRed++;
      else if (verdict.class === "baseline-miss") tally.baselineMiss++;
      else {
        tally.diverged++;
        kinds[verdict.kind] = (kinds[verdict.kind] ?? 0) + 1;
      }
      if (verdict.bytesMoved) tally.bytesMoved++;
      axisTally[verdict.class]++;
      onResult?.(verdict);
    }
  }
  return { tally, kinds, verdicts };
}

/* ------------------------------------------------------------------ */
/* The baseline writer (--baseline-out): the oracle face, re-recorded  */
/* ------------------------------------------------------------------ */

/**
 * One corpus program's observable face on one SIMD axis, recorded for
 * the baseline: the compile's digest, the in-process leg's stdout/stderr
 * digests, exit status, trap shape, `__rho_live_objects` at exit, and
 * the wasmtime leg's face where the reference runtime ran. The laws the
 * comparison reads hold here too: the census (a declined function fails
 * the run — the writer refuses a red run whole), the leak law, and the
 * surface law (an E0300 refusal under the off build is a named row,
 * never a failure). Everything else a compile refusal spells is a
 * failure: the baseline is only the green run's face.
 */
export async function recordBaselineEntry(entry, simd, wasmtimeBin, sink) {
  const extra = simd === "off" ? SIMD_OFF_BUILD : undefined;
  const key = `${entry.label}|${simd}`;
  const r = entry.compile(extra);
  if (!r.ok) {
    const codes = refusalCodes(r.diagnostics);
    if (codes.includes("E0300")) {
      sink.set(key, { class: "simd-refused-both", refusalCodes: codes });
      return { label: entry.label, simd, class: "simd-refused", detail: `the off build refuses the SIMD surface (${codes})` };
    }
    return {
      label: entry.label,
      simd,
      class: "compile-error",
      detail: `the compile refused where the baseline records a face: ${r.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; ").slice(0, 300)}`,
    };
  }
  const decline = censusDeclineOf(r);
  if (decline !== undefined) {
    return {
      label: entry.label,
      simd,
      class: "census-red",
      detail: decline,
    };
  }
  const wasmSha = hashWasm(r.wasm);
  const n = await nodeLeg(r.wasm);
  if (n.ended === "unbind") {
    sink.set(key, { class: "unbind-both", unbindError: n.error });
    return { label: entry.label, simd, class: "unbind", detail: `the import set the host does not carry (${n.error})` };
  }
  if (n.ended === "no-main") {
    sink.set(key, { class: "no-main" });
    return { label: entry.label, simd, class: "no-main", detail: "the unit defines no main; compile parity only" };
  }
  if (n.ended === "returned" && n.live !== 0) {
    return {
      label: entry.label,
      simd,
      class: "divergence",
      kind: "leak",
      detail: `${n.live} live object(s) at exit — the leak law the baseline must record clean`,
    };
  }
  const row = {
    class: n.ended === "returned" ? "ok" : "ok-trap",
    ended: n.ended,
    status: n.status,
    stdoutSha: shaOf(n.stdout),
    stderrSha: shaOf(n.stderr),
    live: n.live,
    wasmSha,
    wasmtime: null,
  };
  if (wasmtimeBin !== undefined && engineClass(r.wasm) === "eligible") {
    const w = wasmtimeLeg(r.wasm, wasmtimeBin);
    if (w.spawnError === null) {
      row.wasmtime = { status: w.status, stdoutSha: shaOf(w.stdout) };
    }
  }
  sink.set(key, row);
  return { label: entry.label, simd, class: row.class, detail: row.class === "ok" ? "clean" : `ended ${n.ended} as the face records` };
}

/**
 * The record mode: every corpus program at every opt level on both SIMD
 * axes, its green face into the sink, the file written only off a run
 * with zero failures (compile refusals beyond the surface law, census
 * reds and leaks are failures). `__abRecord` carries forward from the
 * baseline it replaces when that file exists — the recorded legacy
 * walls are the compile-time margin's join, and re-recording the face
 * must not orphan them.
 */
async function recordBaselineMain(baselineOut, wasmtimeBin, load) {
  const all = differentialCorpus();
  const loadStart = load.loadavg();
  console.log(
    `baseline record sweep — ${all.length} corpus programs x 2 SIMD axes, wasmtime ${wasmtimeBin ?? "absent"}, loadavg ${loadStart.map((x) => x.toFixed(2)).join("/")}`,
  );
  const sink = new Map();
  const failures = [];
  const started = Date.now();
  for (const simd of ["on", "off"]) {
    for (const entry of all) {
      const verdict = await recordBaselineEntry(entry, simd, wasmtimeBin, sink);
      if (verdict.class === "compile-error" || verdict.class === "census-red" || verdict.class === "divergence") {
        failures.push(verdict);
        console.log(`RED ${verdict.label} [${verdict.simd}/${verdict.class}${verdict.kind ? `/${verdict.kind}` : ""}] ${verdict.detail}`);
      }
    }
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `oir-parity baseline: ${sink.size} rows written from ${all.length * 2} comparisons, ${failures.length} failures — ${seconds}s`,
  );
  if (failures.length > 0) {
    console.error("oir-parity: refusing to write a baseline off a red run — the oracle's face is only the green run's");
    process.exit(1);
  }
  let abRecord;
  try {
    abRecord = JSON.parse(readFileSync(baselineOut, "utf8")).__abRecord;
  } catch {
    abRecord = undefined;
  }
  const record = {
    date: new Date().toISOString().slice(0, 10),
    what: "the differential gate's baseline: the one pipeline's observable face (stdout/stderr digests, exit status, trap shape, __rho_live_objects, module hashes, the wasmtime leg where it ran) for every corpus program at every opt level on both SIMD axes, recorded off a green sweep (a red run refuses to write)",
    adr: "spec/internals/optimization-ir.md (the flip decision; the recorded-face gate)",
    runner: `node tools/oir-parity.mjs --baseline-out ${baselineOut}`,
    engines_note: "recorded on the one pipeline (the flip left no second engine): the row is the face the gate's successors compare against; __abRecord carries the pre-flip sweep's legacy compile walls forward for the compile-time margin's join",
    ...(abRecord !== undefined ? { __abRecord: abRecord } : {}),
    wasmtime: wasmtimeBin ?? "absent",
    programs: all.length,
    rows: Object.fromEntries([...sink.entries()].sort(([a], [b]) => (a < b ? -1 : 1))),
    machine: {
      platform: `${load.platform()} ${load.arch()} ${load.release()}`,
      node: process.version,
      cpus: load.cpus().length,
      loadavg_start: loadStart,
      loadavg_end: load.loadavg(),
      load_note: "the verdicts are bytes, never time — a loaded machine cannot bend them",
    },
  };
  mkdirSync(dirname(baselineOut), { recursive: true });
  writeFileSync(baselineOut, JSON.stringify(record, null, 1) + "\n");
  console.log(`oir-parity: baseline written to ${baselineOut} (${sink.size} rows)`);
}

/** The sweep's own main: the whole corpus over both axes, a
 * per-divergence report, the gate, and — with `--record <path>` — the
 * A/B record the migration's evidence law names. */
export async function sweepMain(argv) {
  const args = argv.slice(2);
  let recordPath;
  let baselinePath;
  let baselineOut;
  let noWasmtime = false;
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--record") {
      recordPath = args[++i];
      if (!recordPath) {
        console.error("oir-parity: --record needs a path");
        process.exit(2);
      }
    } else if (args[i] === "--baseline-out") {
      baselineOut = args[++i];
      if (!baselineOut) {
        console.error("oir-parity: --baseline-out needs a path");
        process.exit(2);
      }
    } else if (args[i] === "--vs-baseline") {
      baselinePath = args[++i];
      if (!baselinePath) {
        console.error("oir-parity: --vs-baseline needs the recorded rows' path");
        process.exit(2);
      }
    } else if (args[i] === "--no-wasmtime") {
      noWasmtime = true;
    } else {
      rest.push(args[i]);
    }
  }
  if (baselineOut !== undefined) {
    const wasmtimeBin0 = noWasmtime ? undefined : findWasmtime();
    await recordBaselineMain(baselineOut, wasmtimeBin0, await import("node:os"));
    process.exit(0);
  }
  if (baselinePath === undefined) {
    console.error(
      "oir-parity: the gate rides the recorded oracle since the flip — pass --vs-baseline <lab/results/oir-baseline-*.json>",
    );
    process.exit(2);
  }
  const filter = rest[0];
  const all = differentialCorpus();
  const programs = filter ? all.filter((p) => p.label.includes(filter)) : all;
  const wasmtimeBin = noWasmtime ? undefined : findWasmtime();
  const load = await import("node:os");
  const loadStart = load.loadavg();
  const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
  console.log(
    `differential sweep (the flipped tree vs the recorded oracle, ${baselinePath}) — ${programs.length} corpus programs x 2 SIMD axes, wasmtime ${wasmtimeBin ?? "absent"}, loadavg ${loadStart
      .map((x) => x.toFixed(2))
      .join("/")}`,
  );
  const started = Date.now();
  const { tally, kinds, verdicts } = await runDifferential(programs, (verdict) => {
    if (verdict.class === "ok") return; // the tally line speaks for the green
    const tag =
      verdict.class === "divergence"
        ? "RED"
        : verdict.class === "compile-error" || verdict.class === "baseline-miss"
          ? "COMPILE"
          : verdict.class === "census-red"
            ? "CENSUS"
            : "SKIP";
    console.log(
      `${tag} ${verdict.label} [${verdict.simd}/${verdict.class}${verdict.kind ? `/${verdict.kind}` : ""}] ${verdict.detail}`,
    );
  }, ["on", "off"], wasmtimeBin, baseline);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `oir-parity: ${tally.total} comparisons (${programs.length} programs x on/off) — ${tally.ok} parity ok, ` +
      `${tally.okTrap} failed-as-recorded (pre-failure stdout agrees), ${tally.simdRefused} simd-refused-as-recorded, ` +
      `${tally.unbind} unbindable-as-recorded, ${tally.noMain} library units, ` +
      `${tally.compileError} compile errors, ${tally.censusRed} census reds, ${tally.baselineMiss} baseline misses, ` +
      `${tally.diverged} divergences ` +
      `${Object.keys(kinds).length > 0 ? `(${Object.entries(kinds).map(([k, v]) => `${k} x${v}`).join(", ")})` : ""} — ` +
      `the bytes moved off the recorded module on ${tally.bytesMoved} green entries (the optimizer's own rewrites) — ${seconds}s`,
  );
  const ab = compileAbFromBaseline(verdicts, baseline);
  if (ab !== undefined) {
    console.log(
      `oir-parity compile time: the flipped tree ${ab.flippedTotalMs}ms vs the recorded legacy oracle's ${ab.legacyTotalMs}ms ` +
        `over ${ab.compared} program×axis compiles — whole-corpus ratio ${ab.wholeCorpusRatio.toFixed(3)}x; ` +
        `worst ${ab.worst.label} [${ab.worst.simd}] ${ab.worst.ratio.toFixed(3)}x` +
        `${wasmtimeBin === undefined ? " (wasmtime absent — the reference-runtime leg did not run)" : ""}`,
    );
  }
  const diverged = tally.diverged + tally.compileError + tally.censusRed + tally.baselineMiss > 0;
  if (recordPath !== undefined) {
    writeRecord(recordPath, { loadStart, loadEnd: load.loadavg(), all, programs, tally, kinds, verdicts, seconds, diverged, ab, wasmtime: wasmtimeBin ?? "absent", baselinePath }, load);
  }
  process.exit(diverged ? 1 : 0);
}

/**
 * The compile-time line of the post-flip record: the flipped tree's own
 * compile walls (the verdict rows carry them) against the pre-flip
 * sweep's LEGACY walls, joined per (label, simd) off the pre-flip A/B
 * record (`baseline.__abRecord` — the same sweep that wrote the baseline
 * rows wrote the legacy/oir A/B record beside them, and the baseline
 * names it). The margin is read only off a quiet machine (the record's
 * load note says so); the walls are the only time the gate reads.
 */
function compileAbFromBaseline(verdicts, baseline) {
  const abPath = baseline.__abRecord;
  if (abPath === undefined) return undefined;
  let legacy;
  try {
    legacy = JSON.parse(readFileSync(abPath, "utf8"));
  } catch {
    return undefined;
  }
  const legacyWalls = new Map();
  for (const v of legacy.verdicts ?? []) {
    if (v.legacy_ms === undefined) continue;
    legacyWalls.set(`${v.label}|${v.simd}`, v.legacy_ms);
  }
  const rows = [];
  for (const v of verdicts) {
    const lm = legacyWalls.get(`${v.label}|${v.simd}`);
    if (lm === undefined || v.compileMs === undefined) continue;
    rows.push({ label: v.label, simd: v.simd, legacyMs: lm, flippedMs: v.compileMs });
  }
  if (rows.length === 0) return undefined;
  rows.sort((a, b) => b.flippedMs / b.legacyMs - a.flippedMs / a.legacyMs);
  const legacyTotal = rows.reduce((s, r) => s + r.legacyMs, 0);
  const flippedTotal = rows.reduce((s, r) => s + r.flippedMs, 0);
  return {
    compared: rows.length,
    legacyTotalMs: Math.round(legacyTotal),
    flippedTotalMs: Math.round(flippedTotal),
    wholeCorpusRatio: legacyTotal > 0 ? flippedTotal / legacyTotal : 0,
    worst: { label: rows[0].label, simd: rows[0].simd, legacyMs: rows[0].legacyMs, flippedMs: Math.round(rows[0].flippedMs), ratio: rows[0].flippedMs / rows[0].legacyMs },
    best: {
      label: rows[rows.length - 1].label,
      simd: rows[rows.length - 1].simd,
      ratio: rows[rows.length - 1].flippedMs / rows[rows.length - 1].legacyMs,
    },
    top10: rows.slice(0, 10).map((r) => ({ label: r.label, simd: r.simd, legacyMs: r.legacyMs, flippedMs: Math.round(r.flippedMs), ratio: Math.round((r.flippedMs / r.legacyMs) * 1000) / 1000 })),
  };
}


/** The post-flip sweep's record: the flipped pipeline judged against the
 * recorded legacy-oracle face — the schema the other lab/results records
 * speak (date, what, adr, runner, method, machine, then the numbers). */
function writeRecord(path, { loadStart, loadEnd, all, programs, tally, kinds, verdicts, seconds, diverged, ab, wasmtime, baselinePath }, load) {
  const record = {
    date: new Date().toISOString().slice(0, 10),
    what: "the differential gate's post-flip sweep: the single pipeline (the flip left one optimizer, on the structured-SSA substrate) over the whole corpus at every opt level (speed, size, none) with SIMD on and off under Node's WebAssembly and wasmtime, every observable output held to the RECORDED legacy-oracle face (lab/results/oir-baseline-*.json), with the conversion census (zero declined functions) and the compile-time margin against the recorded legacy walls",
    adr: "spec/internals/optimization-ir.md (decision 4, the differential gate; the flip's law)",
    runner: "node tools/oir-parity.mjs --vs-baseline lab/results/oir-baseline-2026-12-30-retake.json --record " + path,
    verdict: diverged ? "RED — the gate broke" : "GREEN — every comparison agrees with the recorded oracle's face (or refuses identically under the named law)",
    pipeline: {
      the_pipeline: "one optimizer since the flip: the structured-SSA substrate's passes are the pipeline — the legacy pass files and the optPipeline engine switch are gone (the stale spellings refuse: tools/oir-flip pins, the CLI and manifest refusal pins)",
      recorded_oracle: `the baseline rows recorded off the pre-flip tree's green two-engine sweep (${baselinePath}); both engines agreed on every row there, so the row is either engine's face`,
      wasmtime,
    },
    method: {
      parity: "stdout bytes, stderr bytes, exit status, trap agreement (pre-failure stdout bit-for-bit), __rho_live_objects at exit (in-process only) — each held to the recorded row's digest, not to a live second engine",
      wasmtime_leg: "each eligible module re-runs under `wasmtime run` and its face held to the recorded wasmtime row (status, stdout digest); __rho_live_objects is observable only in-process, so the leak law rides the node leg alone",
      axes: ["simd on: the default build", "simd off: build.features = [] — the baseline surface; the checker refuses every SIMD call (E0300) and the vectorizer stands down by capability"],
      opt_levels: ["speed", "size", "none"],
      none_law: "at the none level no optimizing pass runs on either side of the record — the flipped tree's bytes must EQUAL the recorded module hash exactly, both SIMD axes; the named exemption is the host-clock class, whose compile folds the clock its module imports, so its bytes differ between any two runs by construction and its behavior digests carry the law there",
      refusal_law: "an E0300 refusal under the off build must carry the recorded diagnostic codes; any other compile refusal is a gate failure",
      census_law: "every corpus program's compile reports zero declined functions — a bail reason of any spelling is a census-red verdict, a gate failure of its own (a declined function would ride its MIR treatment unwatched by the differential)",
      exclusions: "unbind (an import set the host leg cannot bind, as recorded) and no-main (library units) are named, never counted green silently; wasmtime skips the non-eligible classes (oom-hook, host-clock, extern) by the same classification rho run --wasmtime applies",
      oracle_note: "with the legacy pass files gone, --opt none remains the LIVE oracle the repo's own suites always had: its bytes were pinned exactly by the baseline record, and the optimizing levels' observable behavior is held to the recorded face",
    },
    machine: {
      platform: `${load.platform()} ${load.arch()} ${load.release()}`,
      node: process.version,
      cpus: load.cpus().length,
      loadavg_start: loadStart,
      loadavg_end: loadEnd,
      load_note: "the verdicts are bytes, never time — a loaded machine cannot bend them; the compile margin below is read only off a quiet window (the recorded legacy walls come from the pre-flip sweep's own quiet retake)",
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
    compile_ab: ab === undefined ? "the recorded legacy walls' path is missing — no margin stated" : {
      ...ab,
      note: `the flipped tree's compile walls (this run, loadavg ${loadStart[1].toFixed(1)} -> ${loadEnd[1].toFixed(1)} on ${load.cpus()} cpus — the machine record below names it) against the pre-flip green sweep's LEGACY walls, joined per (label, simd) off the baseline's __abRecord; each program's wall is the sum over the SIMD axes; the margin is read only off a quiet window`,
    },
    verdicts: verdicts.map((v) => ({
      label: v.label,
      simd: v.simd,
      class: v.class,
      ...(v.kind !== undefined ? { kind: v.kind } : {}),
      ...(v.compileMs !== undefined ? { compile_ms: Math.round(v.compileMs) } : {}),
      ...(v.bytesMoved !== undefined ? { bytes_moved: v.bytesMoved } : {}),
      ...(v.moduleSha !== undefined ? { module_sha: v.moduleSha } : {}),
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
