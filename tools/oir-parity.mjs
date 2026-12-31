/**
 * The differential gate (spec/internals/optimization-ir.md, decision 4
 * and the flip decision): every corpus program compiles through the ONE
 * pipeline — the structured-SSA substrate —
 * and its module runs in-process (the `rho run` engine path: the CLI's
 * byte-exact WASI shim, the built-in clock, main() called directly),
 * judged against the RECORDED oracle face
 * (lab/results/oir-baseline-2026-12-31-corpuswiden.json — the
 * corpuswiden wave's re-recorded face; the predecessor faces carry the
 * supersededBy headers): the observable outputs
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
 * never lands in the bytes. The hash the gate compares is the NORMALIZED
 * law (`normalizedModuleHash` below): the display path's spelling is
 * masked to a stable placeholder before the digest — the ONE canonical
 * transformation applied identically to the recorded face and the live
 * compile, byte-exact everywhere else — so the face binds from any
 * checkout spelling (the 2026-12-30 checkout-path artifact's cure; the
 * masked hash makes the fixed display path checkout-independent in the
 * compared domain, and a face whose hash column predates the law
 * migrates once through `tools/oir-parity-hashmigrate.mjs`). There is no live legacy
 * engine to race — the seven legacy pass files are gone — so parity
 * rides the recorded oracle, and `--opt none` remains the live oracle
 * in the older sense: at the none level no optimizing pass runs on
 * either side of the record, so the tree's none bytes must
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
 * the dedicated parity pins at every opt level, and — since the
 * corpuswiden wave (the batch gate's speed-level tensors miscompile
 * slipped past a corpus that carried no tests/ shape beyond
 * tests/examples) — every suite the `tests/` tree ships at every opt
 * level: `tests/tensors`, `tests/language`, `tests/kernels`,
 * `tests/ndarray`, `tests/std-docs` and `tests/syntax` compiled the way
 * their own fast-suite legs compile them, the core-builtins pin suite
 * in its concat shape (the module source + the suite, one namespace —
 * the shape tools/core-builtins.test.mjs compiles), and the two
 * main-less language trap-record fixtures riding the named no-main
 * class. The tensors group names its directory as the run legs' fs
 * seed — the same preopen root `rho test tests/tensors` spells — so a
 * fixtures-reading suite's recorded face carries the real computation,
 * never a fixtures-absent skip path. Two named exclusions keep the
 * corpus's rows runnable at every level: `tests/threads` (the threads
 * tier is a THIRD build axis — the manifest's `features = ["threads"]`
 * plus a worker-pool host — not a shape the opt-level x SIMD axes can
 * carry; its coverage rides tools/threads.test.mjs and
 * tools/parallel.test.mjs), `tests/syntax/const-generics.rho` (its
 * none-level spelling carries a 4096-parameter function the host
 * engines refuse to construct — the group's comment names it), and
 * `tests/tensors/golden.test.rho`, whose speed-level face on this tree
 * is a deterministic raw out-of-bounds trap — the live speed-pass
 * miscompile the batch gate's tensors leg found, the bug the goldsplice
 * lane owns the cure for; the row joins the corpus beside that cure's
 * re-record (the group's comment names the evidence).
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

import { readFileSync, readdirSync, statSync, mkdirSync, mkdtempSync, writeFileSync, rmSync, cpSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject, rhoClockImports } from "../packages/compiler/dist/src/index.js";
import { wasiByteImports } from "../packages/cli/dist/wasi.js";
import { diskResolver, stdScopes } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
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
  readOnlyCallOpt: false,
  readOnlyParamsOpt: false,
  devirtInterOpt: false,
  borrowBindingsInlineOpt: false,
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
const PIN_DISPLAY_PATH = join(ROOT, "tools", ".oir-parity-pin.rho");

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

/** The dedicated parity pins, exported for the gate's self-test (the
 * display-path pins compile a pin's real source at synthetic paths). */
export const parityPins = PINS;

/** The display identity the standalone group compiles with (the compiler
 * bakes `modulePath ?? path` — the fixed corpus/... spelling keeps the
 * checkout's absolute layout out of the bytes; the normalized hash masks
 * it out of the compared domain entirely). One formula, used by both the
 * compile and the entry's `displayPath` field. */
function standaloneDisplayPath(label) {
  return `corpus/${label.replace(/@.*$/, "")}`;
}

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
    modulePath: standaloneDisplayPath(label),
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

/** One `tests/<group>/*.rho` program compiled the way its own fast-suite
 * leg compiles it: the group directory as the scope (the manifest's
 * declared routes resolve through the repo dependency table), the disk
 * resolver, and no dependency-unit hints beyond what the legs spell.
 * The display identity is `corpus/tests/<group>/<name>` — stable per
 * file across the opt levels, the same law the fixture group's spelling
 * follows. */
function dirSuite(group, file, extra) {
  const source = readFileSync(file, "utf8");
  const compiled = compileProject(source, {
    path: file,
    modulePath: `corpus/tests/${group}/${basename(file)}`,
    scopes: [{ dir: join(ROOT, "tests", group), dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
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

/** The core-builtins pin suite's lawful compile shape
 * (tools/core-builtins.test.mjs): the core.builtins module's source with
 * the suite text appended after it — one namespace, no std dependency
 * and no manifest (the suite drives the module's functions with the
 * language's own vocabulary alone; the module's one import is the
 * compiler's own `core/raw` door). The suite file alone refuses (E0224 —
 * its checks call the module's functions), so the corpus carries the
 * CONCAT, the shape its leg runs green and leak-free. */
function coreBuiltinsConcat(extra) {
  const modSource = readFileSync(join(ROOT, "packages", "core", "builtins", "mod.rho"), "utf8");
  const suiteSource = readFileSync(join(ROOT, "tests", "core-builtins", "core-builtins.test.rho"), "utf8");
  const compiled = compileProject(`${modSource}\n${suiteSource}`, {
    path: join(ROOT, "packages", "core", "builtins", "mod.rho"),
    modulePath: "corpus/tests/core-builtins/core-builtins.test.rho",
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
 * One corpus entry: `{ label, compile(extra), fsSeed? }` — `extra` is
 * the axis runner's build option (the SIMD-off axis's features list),
 * never a level override, and an entry may name `fsSeed`: a directory
 * whose committed files the run legs copy beside their seeded
 * input.txt (the fixtures a suite reads through its preopen root —
 * `rho test` spells the same root). Compilation happens at most once
 * per axis per entry per run (the caller caches nothing; each axis
 * compiles its own modules).
 */
function byteidentityEntries() {
  const entries = [];
  // The fixture group's display identity: `corpus/${name}.rho` — the same
  // string the compile spells (compileFixture's modulePath), carried on
  // the entry so the normalized hash masks exactly what the module baked.
  const push = (label, displayPath, compile) => entries.push({ label, displayPath, compile });
  for (const example of EXAMPLES) {
    for (const opt of ["speed", "size", "none"]) {
      push(`fixture/examples/${example}@${opt}`, `corpus/${example}.rho`, (extra) =>
        compileFixture(exampleSource(example), example, { opt }, extra));
    }
  }
  for (const opt of ["speed", "size", "none"]) {
    push(`fixture/inline/vec-zip@${opt}`, "corpus/vec-zip.rho", (extra) =>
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
        `corpus/${file}`,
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
  push("fixture/examples/arc-dial@speed+ab-off", "corpus/arc-dial.rho", (extra) =>
    compileFixture(exampleSource("arc-dial"), "arc-dial", { opt: "speed", ...ALL_AB_OFF }, extra));
  push("fixture/examples/loops@speed+ab-off", "corpus/loops.rho", (extra) =>
    compileFixture(exampleSource("loops"), "loops", { opt: "speed", ...ALL_AB_OFF }, extra));
  push("fixture/examples/fibonacci@none+tailcall-off", "corpus/fibonacci.rho", (extra) =>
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
 * level, then the rest of the `tests/` tree's program suites (tensors,
 * language, kernels, ndarray, std-docs, syntax — the corpuswiden
 * widening) and the core-builtins concat pin, then every
 * `lab/kernels/*.rho` at every opt level, then the dedicated pins at
 * every opt level. Each entry's label carries its level (`@speed` /
 * `@size` / `@none`); the SIMD axis rides the comparison, not the
 * label.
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
            displayPath: standaloneDisplayPath(`examples/${name}`),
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
          displayPath: `corpus/${name}`,
          compile: (extra) => testSuite(name, file, { opt, ...extra }),
        });
      }
    }
  }
  // The tests/ tree's remaining program suites, one group per directory —
  // the widening the corpuswiden wave landed (the shapes the batch gate's
  // speed-level tensors miscompile would have exercised had the corpus
  // carried them). Every group compiles the way its own fast-suite leg
  // compiles (dirSuite's scope-dir law); the tensors group names its own
  // directory as the run legs' fs seed because the golden bytes suite
  // reads its committed fixtures through the preopen root (`rho test
  // tests/tensors` spells the same root) — without the seed the row
  // would carry the suite's fixtures-absent skip face, not the
  // computation the gate exists to watch. The two main-less language
  // trap-record fixtures ride the named no-main class (compile parity
  // only), exactly as the class names them. `tests/threads` stays out:
  // the threads tier is a third build axis (features = ["threads"] plus
  // a worker-pool host), not a shape the opt-level x SIMD axes carry.
  for (const group of ["tensors", "language", "kernels", "ndarray", "std-docs", "syntax"]) {
    const groupDir = join(ROOT, "tests", group);
    // The fs seed is the group directory itself: a run leg that binds an
    // fs tier copies the group's committed files (the golden fixtures)
    // beside its input.txt, and a program's writes land in the leg's own
    // temp root, never in the tree.
    const fsSeed = group === "tensors" ? groupDir : undefined;
    for (const name of readdirSync(groupDir).sort()) {
      const file = join(groupDir, name);
      if (!name.endsWith(".rho") || !statSync(file).isFile()) continue;
      // const-generics.rho stays out, named: its `sumTo[4096]`
      // instantiation passes `[f64; 4096]` by value, and at the none
      // level — where no optimizing pass runs to dissolve the call — the
      // lowered module carries a 4096-parameter function the host
      // engines refuse to CONSTRUCT (V8: "param count of 4096 exceeds
      // internal limit of 1000"; the speed and size levels re-spell the
      // call and construct fine). A corpus row needs a runnable face at
      // every level, so the file cannot ride the matrix until the
      // lowerer spells big by-value arrays some engine-constructible
      // way; its coverage rides the syntax leg at the default level.
      if (group === "syntax" && name === "const-generics.rho") continue;
      // golden.test.rho stays out, named: the golden-bytes verification
      // suite TRAPS at the speed level on this tree — "memory access out
      // of bounds", deterministically, on BOTH SIMD axes, with no trap
      // record written (a raw OOB past the checked path), while the same
      // suite with the same committed fixtures runs clean and leak-free
      // at size and none. A level-dependent face over identical inputs is
      // a speed-pass miscompile — the batch gate's own tensors finding
      // (tools/tensors-tests.test.mjs compiles at the default speed and
      // traps the same way), the live bug the goldsplice lane owns the
      // cure for. Recording the trap as the row's face would green-light
      // the miscompile forever, and recording anything else would be a
      // face the tree does not answer — so the row joins the corpus only
      // when the suite's checks pass again at every level, and the
      // re-record beside that cure carries it.
      if (group === "tensors" && name === "golden.test.rho") continue;
      for (const opt of ["speed", "size", "none"]) {
        programs.push({
          label: `tests/${group}/${name}@${opt}`,
          displayPath: `corpus/tests/${group}/${name}`,
          ...(fsSeed !== undefined ? { fsSeed } : {}),
          compile: (extra) => dirSuite(group, file, { opt, ...extra }),
        });
      }
    }
  }
  // The core-builtins pin suite in its concat shape — the suite file
  // alone refuses (E0224); its leg's lawful shape is the module source
  // with the suite appended (coreBuiltinsConcat's doc names it).
  for (const opt of ["speed", "size", "none"]) {
    programs.push({
      label: `tests/core-builtins/core-builtins.test.rho@${opt}`,
      displayPath: "corpus/tests/core-builtins/core-builtins.test.rho",
      compile: (extra) => coreBuiltinsConcat({ opt, ...extra }),
    });
  }
  const kernelsDir = join(ROOT, "lab", "kernels");
  for (const name of readdirSync(kernelsDir).sort()) {
    const file = join(kernelsDir, name);
    if (name.endsWith(".rho") && statSync(file).isFile()) {
      for (const opt of ["speed", "size", "none"]) {
        programs.push({
          label: `kernels/${name}@${opt}`,
          displayPath: standaloneDisplayPath(`kernels/${name}`),
          compile: (extra) => standalone(`kernels/${name}`, file, { opt, ...extra }),
        });
      }
    }
  }
  for (const pin of PINS) {
    for (const opt of ["speed", "size", "none"]) {
      programs.push({
        label: `${pin.label}@${opt}`,
        // The pins spell no modulePath: the display identity IS the
        // ROOT-derived absolute path — the one group whose display path
        // is checkout-bound, which is exactly why the normalized hash's
        // source-name masking exists.
        displayPath: PIN_DISPLAY_PATH,
        compile: (extra) => {
          const compiled = compileProject(pin.source, {
            path: PIN_DISPLAY_PATH,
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
 * never dropped), so `live` stays undefined there. `fsSeed` names a
 * directory whose committed files the leg copies into its temp root
 * beside the seeded input.txt — a corpus entry's fs seed, the fixtures
 * a suite reads through its preopen root; the program's own writes land
 * in the temp root, never in the tree.
 */
export { nodeLeg };
async function nodeLeg(wasm, fsSeed = undefined) {
  const stdout = [];
  const stderr = [];
  let fsDir = null;
  if (importsFsTier(new WebAssembly.Module(wasm))) {
    fsDir = mkdtempSync(join(tmpdir(), "rho-oir-parity-fs-"));
    writeFileSync(join(fsDir, "input.txt"), EXAMPLE_FS_INPUT, "utf8");
    if (fsSeed !== undefined) cpSync(fsSeed, fsDir, { recursive: true });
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
 * Exported for the face-hash migration (tools/oir-parity-hashmigrate.mjs),
 * which re-runs the recorded rows' compiles on both axes.
 */
export const SIMD_OFF_BUILD = { build: { features: [] } };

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

/* ------------------------------------------------------------------ */
/* The display-path normalization (the checkout-bound hash's cure)     */
/* ------------------------------------------------------------------ */

/**
 * The one place a compile's display path lands in the module bytes is the
 * trap record (datasection.ts's source-name segment, ir.ts's
 * TRAP_SOURCE_NAME): `[u32 LE byte count][UTF-8 bytes]`, its own data
 * segment at a fixed address inside a fixed-size reservation — plus the
 * Result-main Err epilogue's ` at <file>:<line>:<col>` suffix
 * (lower/returns.ts's siteSuffix), which rides a string-pool object whose
 * `len`/`capacity` header words cover the whole message. Both spellings
 * carry the path verbatim; a module compiled at a different checkout (the
 * pins compile without a `modulePath`, so their display path is the
 * ROOT-derived absolute path) hashes differently before any compiler or
 * program change — the 2026-12-30 diagnosis
 * (lab/results/oir-nonebytes-checkout-path-2026-12-30.json) proved the
 * artifact byte-exactly on pin/trap-div-zero@none.
 *
 * The law here: ONE canonical transformation, applied identically to the
 * recorded face and the live compile — find every occurrence of the
 * display path this compile baked, mask its spelling to the placeholder
 * below, rewrite exactly the length fields that cover it, and leave every
 * other byte untouched. The digest then depends on the module's own bytes,
 * never on where the checkout sits.
 *
 * - The source-name segment splices to `[u32 LE 16][<placeholder>]`, and
 *   its vector-length LEB and the data section's size LEB re-encode (the
 *   reservation is fixed-width — no address in any other segment or in
 *   the code moves with the path's length, verified byte-exactly on the
 *   diagnosis's own probe).
 * - A site-suffix occurrence splices to `<placeholder>` and its pool
 *   object's `len` and `capacity` words rewrite to the masked message
 *   length. Rows whose display path is checkout-stable (every
 *   `modulePath`-spelling group) mask deterministically; a row whose
 *   CHECKOUT-BOUND path rode a site suffix would also shift the pool
 *   layout addresses the code bakes — bytes no hash mask can equate — so
 *   such a row reds as a finding and the row's display path is the fix
 *   (the corpus's Result-main groups all spell a `modulePath` today).
 * - An occurrence matching neither lawful spelling is a loud failure: the
 *   mask is precise, never a broad fuzzy hash, and a new spelling must
 *   update this law consciously.
 *
 * The placeholder's length is fixed (16 bytes), so the masked form is
 * independent of the path's spelling and length alike; a module carrying
 * no occurrence of its display path is returned untouched (identity —
 * byte-exact everywhere else).
 */
const DISPLAY_PATH_PLACEHOLDER = Buffer.from("rho-display-path", "utf8"); // 16 bytes
const PLACEHOLDER_LEN = DISPLAY_PATH_PLACEHOLDER.length;

/** Unsigned LEB128 read: `{ value, start, end }` at `p`. */
function readLebU32(buf, p) {
  let result = 0;
  let shift = 0;
  const start = p;
  for (;;) {
    if (p >= buf.length) throw new Error("normalizeModuleForHash: LEB runs past the module end");
    const b = buf[p++];
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
    if (shift > 28) throw new Error("normalizeModuleForHash: LEB exceeds the u32 range");
  }
  return { value: result >>> 0, start, end: p };
}

/** Signed LEB128 read (the data segments' i32.const addresses are s32). */
function readLebS32(buf, p) {
  let result = 0;
  let shift = 0;
  const start = p;
  for (;;) {
    if (p >= buf.length) throw new Error("normalizeModuleForHash: signed LEB runs past the module end");
    const b = buf[p++];
    result |= (b & 0x7f) << shift;
    shift += 7;
    if ((b & 0x80) === 0) {
      if (shift < 32 && (b & 0x40) !== 0) result |= -1 << shift; // sign-extend
      break;
    }
    if (shift > 34) throw new Error("normalizeModuleForHash: signed LEB exceeds the s32 range");
  }
  return { value: result | 0, start, end: p };
}

/** Minimal unsigned LEB128 encoding (the ByteWriter.u32 spelling). */
function writeLebU32(value) {
  const out = [];
  let v = value >>> 0;
  for (;;) {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    out.push(byte);
    if (v === 0) break;
  }
  return Buffer.from(out);
}

/** Fixed-width little-endian u32 (the ByteWriter.rawU32 spelling). */
function writeRawU32(value) {
  const v = value >>> 0;
  return Buffer.from([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);
}

/** Top-level section walk: `{ id, sizeLebStart, sizeLebEnd, size, bodyStart, bodyEnd }` each. */
function walkSections(buf) {
  const sections = [];
  let p = 8; // magic + version
  while (p < buf.length) {
    const id = buf[p];
    const size = readLebU32(buf, p + 1);
    const bodyStart = size.end;
    const bodyEnd = bodyStart + size.value;
    if (bodyEnd > buf.length) throw new Error(`normalizeModuleForHash: section id ${id} runs past the module end`);
    sections.push({ id, sizeLebStart: p + 1, sizeLebEnd: size.end, size: size.value, bodyStart, bodyEnd });
    p = bodyEnd;
  }
  if (p !== buf.length) throw new Error("normalizeModuleForHash: sections do not tile the module");
  return sections;
}

/**
 * The data section's segment walk (serializeDataSection's exact shape:
 * `u32 count`, then per segment `0x00` | `0x41 <s32 addr>` `0x0b` |
 * `u32 len` | bytes). The segment's vector-length LEB start/end ride the
 * row — the mask rewrites the LEB and the body together.
 */
function walkDataSegments(buf, sec) {
  let p = sec.bodyStart;
  const count = readLebU32(buf, p);
  p = count.end;
  const segs = [];
  for (let i = 0; i < count.value; i++) {
    const flags = buf[p++];
    if (flags !== 0x00) throw new Error(`normalizeModuleForHash: data segment ${i} carries flags ${flags} — the emitter spells active-memory-0 only`);
    const op = buf[p++];
    if (op !== 0x41) throw new Error(`normalizeModuleForHash: data segment ${i}'s offset expr does not open with i32.const`);
    const addr = readLebS32(buf, p);
    p = addr.end;
    if (buf[p++] !== 0x0b) throw new Error(`normalizeModuleForHash: data segment ${i}'s offset expr does not end`);
    const vecLen = readLebU32(buf, p);
    p = vecLen.end;
    const dataStart = p;
    const dataEnd = p + vecLen.value;
    if (dataEnd > sec.bodyEnd) throw new Error(`normalizeModuleForHash: data segment ${i} runs past the section body`);
    p = dataEnd;
    segs.push({ index: i, addr: addr.value, vecLenStart: vecLen.start, vecLenEnd: vecLen.end, vecLen: vecLen.value, dataStart, dataEnd });
  }
  if (p !== sec.bodyEnd) throw new Error("normalizeModuleForHash: data segments do not tile the section body");
  return segs;
}

/**
 * The normalized module bytes: every occurrence of `displayPath` (the
 * display identity this compile baked — the compiler's `modulePath ??
 * path` choice) masked per the law above; identity when the module
 * carries none. The transform is pure byte surgery with structural
 * verification at every step — a spelling it cannot classify precisely
 * throws, never guesses.
 */
export function normalizeModuleForHash(wasm, displayPath) {
  if (displayPath === undefined || displayPath === null) return wasm;
  const buf = Buffer.from(wasm.buffer, wasm.byteOffset, wasm.byteLength);
  const needle = Buffer.from(displayPath, "utf8");
  const pathLen = needle.length;
  const occurrences = [];
  let at = 0;
  while ((at = buf.indexOf(needle, at)) !== -1) {
    occurrences.push(at);
    at += 1;
  }
  if (occurrences.length === 0) return wasm; // the module carries no path: identity

  // Classify every occurrence against the two lawful spellings.
  const kinds = occurrences.map((o) => {
    if (o >= 4 && buf.readUInt32LE(o - 4) === pathLen) return { at: o, kind: "source-name" };
    if (o >= 4 && buf.toString("latin1", o - 4, o) === " at ") return { at: o, kind: "site-suffix" };
    throw new Error(
      `normalizeModuleForHash: the display path appears in an unclassified spelling at ${o} — the mask's law is the trap record's source-name segment and the Result-err site suffix; a new spelling must update it consciously`,
    );
  });
  const sourceNames = kinds.filter((k) => k.kind === "source-name");
  const siteSuffixes = kinds.filter((k) => k.kind === "site-suffix");

  // The data section and its segments: every classified occurrence must
  // sit inside one, and the source-name spelling must be exactly a
  // segment's whole body ([u32 len][path] — the emit side's shape).
  const dataSec = walkSections(buf).filter((s) => s.id === 11);
  if (dataSec.length !== 1) throw new Error(`normalizeModuleForHash: expected one data section, found ${dataSec.length}`);
  const segs = walkDataSegments(buf, dataSec[0]);
  const segOf = (start, end) => segs.find((s) => start >= s.dataStart && end <= s.dataEnd);

  // The splices, in original offsets: [start, end, replacement].
  const splices = [];

  if (sourceNames.length > 0) {
    // The source-name segment's whole body IS the spelling: verify, then
    // splice vector-length LEB + length word + path together.
    if (sourceNames.length !== 1) {
      throw new Error(`normalizeModuleForHash: the source-name spelling appears ${sourceNames.length} times — the emit side writes one segment`);
    }
    const o = sourceNames[0].at;
    const seg = segOf(o - 4, o + pathLen);
    if (seg === undefined) throw new Error("normalizeModuleForHash: the source-name spelling does not sit inside one data segment");
    if (seg.dataStart !== o - 4 || seg.dataEnd !== o + pathLen) {
      throw new Error(`normalizeModuleForHash: the source-name segment is not exactly [u32 len][path] (body [${seg.dataStart},${seg.dataEnd}), spelling [${o - 4},${o + pathLen}))`);
    }
    if (seg.vecLen !== pathLen + 4) {
      throw new Error(`normalizeModuleForHash: the source-name segment's vector length ${seg.vecLen} != 4 + ${pathLen}`);
    }
    const newSegLen = 4 + PLACEHOLDER_LEN;
    splices.push({
      start: seg.vecLenStart,
      end: seg.dataEnd,
      replacement: Buffer.concat([writeLebU32(newSegLen), writeRawU32(PLACEHOLDER_LEN), DISPLAY_PATH_PLACEHOLDER]),
    });
  }

  for (const s of siteSuffixes) {
    const o = s.at;
    const seg = segOf(o, o + pathLen);
    if (seg === undefined) throw new Error("normalizeModuleForHash: the site-suffix spelling does not sit inside one data segment");
    // The pool object header rides 24 bytes before the message bytes; the
    // message starts at `o - 4` (` at `), so `len` is at o-16 and
    // `capacity` at o-12 (lower/core.ts's addString layout). The ASCII
    // message's capacity word carries STR_ASCII_FLAG in bit 31 — the mask
    // keeps the flag and rewrites the length bits; an unflagged (non-ASCII)
    // message would ride a side-index block the splice cannot rewrite, so
    // it is a loud failure, not a guess.
    const lenWord = buf.readUInt32LE(o - 16);
    const capWord = buf.readUInt32LE(o - 12);
    const STR_ASCII_FLAG = 0x80000000;
    const msgStart = o - 4;
    const msgEnd = msgStart + lenWord;
    if (lenWord <= pathLen || capWord !== ((lenWord | STR_ASCII_FLAG) >>> 0)) {
      throw new Error(`normalizeModuleForHash: the site-suffix pool header reads len=${lenWord} cap=${capWord} — not the ASCII addString shape (or the path rides a non-ASCII message, which the mask does not normalize)`);
    }
    if (msgEnd > seg.dataEnd || msgEnd <= o + pathLen) {
      throw new Error(`normalizeModuleForHash: the site-suffix message [${msgStart},${msgEnd}) does not stay inside its segment past the path`);
    }
    for (let i = o + pathLen; i < msgEnd; i++) {
      const c = buf[i];
      if (c < 0x20 || c >= 0x7f) {
        throw new Error(`normalizeModuleForHash: the site-suffix message tail is not printable at ${i} — not the ':<line>:<col>' spelling`);
      }
    }
    const newLen = lenWord - pathLen + PLACEHOLDER_LEN;
    splices.push({ start: o - 16, end: o - 12, replacement: writeRawU32(newLen) }); // len
    splices.push({ start: o - 12, end: o - 8, replacement: writeRawU32(newLen | STR_ASCII_FLAG) }); // capacity
    splices.push({ start: o, end: o + pathLen, replacement: DISPLAY_PATH_PLACEHOLDER });
    // The object's tail pad: addString pads the POOL total to 4 after each
    // object (pool-relative — the segment's own data start is generally not
    // module-aligned), so the pad is (4 - len%4) % 4. The splice above
    // leaves the original pad in place (its size rides the ORIGINAL path
    // length); re-pad canonically to the masked length so the data section
    // carries no trace of the original spelling's length.
    const originalPad = (4 - (lenWord % 4)) % 4;
    const newPad = (4 - (newLen % 4)) % 4;
    splices.push({ start: msgEnd, end: msgEnd + originalPad, replacement: Buffer.alloc(newPad) });
  }

  // The enclosing lengths: each touched segment's vector-length LEB, then
  // the data section's size LEB. The source-name splice already rewrites
  // its own segment's LEB (it spans the LEB and the body together), so
  // only the other touched segments get a LEB rewrite here.
  const bodyDeltaOf = (s) => s.replacement.length - (s.end - s.start);
  const touchedSegs = [
    ...new Set(
      splices
        .map((s) => segOf(s.start, s.end))
        .filter((s) => s !== undefined)
        .map((s) => s.index),
    ),
  ];
  for (const idx of touchedSegs) {
    const seg = segs[idx];
    const delta = splices
      .filter((s) => s.start >= seg.dataStart && s.end <= seg.dataEnd)
      .reduce((acc, s) => acc + bodyDeltaOf(s), 0);
    if (delta === 0) continue;
    splices.push({ start: seg.vecLenStart, end: seg.vecLenEnd, replacement: writeLebU32(seg.vecLen + delta) });
  }
  // The section size: the body's net change across every splice inside it
  // (the source-name splice's LEB rewrite included; the section-header
  // splice added last is outside the body by construction).
  const sectionDelta = splices
    .filter((s) => s.start >= dataSec[0].bodyStart && s.end <= dataSec[0].bodyEnd)
    .reduce((acc, s) => acc + bodyDeltaOf(s), 0);
  if (sectionDelta !== 0) {
    const newSize = dataSec[0].size + sectionDelta;
    splices.push({ start: dataSec[0].sizeLebStart, end: dataSec[0].sizeLebEnd, replacement: writeLebU32(newSize) });
  }

  // Assemble: splices must be disjoint and ordered; everything outside
  // them rides byte-exact.
  splices.sort((a, b) => a.start - b.start);
  for (let i = 1; i < splices.length; i++) {
    if (splices[i].start < splices[i - 1].end) {
      throw new Error(`normalizeModuleForHash: overlapping splices at ${splices[i].start} and [${splices[i - 1].start},${splices[i - 1].end})`);
    }
  }
  const parts = [];
  let cursor = 0;
  for (const s of splices) {
    if (s.start > cursor) parts.push(buf.subarray(cursor, s.start));
    parts.push(s.replacement);
    cursor = s.end;
  }
  if (cursor < buf.length) parts.push(buf.subarray(cursor));
  return Buffer.concat(parts);
}

/**
 * The gate's digest: sha256 over the normalized bytes. BOTH sides of every
 * comparison run through this — the live compile right here, and the
 * recorded face's hash column (written by `--baseline-out`, re-derived for
 * a pre-law face by tools/oir-parity-hashmigrate.mjs) — so the none-level
 * byte law stays byte-exact and only the display path's spelling leaves
 * the domain.
 */
export function normalizedModuleHash(wasm, displayPath) {
  return shaOf(normalizeModuleForHash(wasm, displayPath));
}

/**
 * One row of the flip's baseline (the oracle's observable face for one
 * corpus program on one SIMD axis): the run digests both the migrated
 * tree and its successors compare against. Recorded by the two-engine
 * sweep with `--baseline-out`; consumed by the single-pipeline gate's
 * `--vs-baseline` mode.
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
  // declined function rides its unoptimized original body and could drift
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
  // The digest is the NORMALIZED law: the display path's spelling is
  // masked out of the compared domain (both sides identically), so the
  // law stays byte-exact without pinning the checkout's layout. The
  // host-clock class is the named exemption: its compile folds the
  // clock the module imports, so its bytes differ between any two runs
  // by construction; its behavior digests still hold against the record.
  const hash = normalizedModuleHash(r.wasm, entry.displayPath);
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
  const n = await nodeLeg(r.wasm, entry.fsSeed);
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
      const w = wasmtimeLeg(r.wasm, wasmtimeBin, entry.fsSeed);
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
  const wasmSha = normalizedModuleHash(r.wasm, entry.displayPath);
  const n = await nodeLeg(r.wasm, entry.fsSeed);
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
    const w = wasmtimeLeg(r.wasm, wasmtimeBin, entry.fsSeed);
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
      "oir-parity: the gate rides the recorded oracle — pass --vs-baseline <lab/results/oir-baseline-*.json>",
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
    runner: "node tools/oir-parity.mjs --vs-baseline lab/results/oir-baseline-2026-12-31-corpuswiden.json --record " + path,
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
      census_law: "every corpus program's compile reports zero declined functions — a bail reason of any spelling is a census-red verdict, a gate failure of its own (a declined function would ride its unoptimized original body unwatched by the differential)",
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
