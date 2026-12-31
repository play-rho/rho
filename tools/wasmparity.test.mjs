/**
 * The fast leg of the wasm engine parity sweep: a representative subset of
 * the corpus — every program compiled once through the real pipeline, run
 * under the in-process engine (`rho run`'s own path) AND under the external
 * `wasmtime` reference engine, judged on bytes and exit codes, never on
 * wall-clock. The full sweep over all corpus programs is the explicit
 * script: `node tools/wasmparity.mjs` (see tools/wasmparity.mjs's header
 * for the oracle and the corpus definition).
 *
 * The subset here is chosen to exercise every parity dimension at least
 * once: a value-returning main (the status relay), stdin at end-of-input,
 * stderr bytes, SIMD, BigInt/i64 results, checked arithmetic, seeded RNG,
 * JSON, a std/test harness driver, a manifest-built example project with
 * its own suite, the std drivers (relative imports, no scopes), the tests/
 * language pins, a deliberate trap under both engines (pre-trap stdout
 * must agree), the status relay at the top of wasmtime's accepted window,
 * and the pinned boundary where wasmtime REFUSES the relay outright
 * (statuses outside its [0..126) window — pinned so a wasmtime that
 * widens the window flips this pin into a full parity check, and any
 * change is a decision). The host-clock exclusion is pinned too: a module
 * importing `rho_clock` is one `rho run --wasmtime` refuses up front.
 *
 * The leg skips cleanly, with a message, when no wasmtime binary answers
 * (`RHO_WASMTIME` names one explicitly) — the same pattern the Chrome legs
 * use for a missing browser.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadGateSkip } from "./load-gate.mjs";
import {
  collectCorpus,
  engineClass,
  findWasmtime,
  inlineProgram,
  nodeLeg,
  parityEntry,
  wasmtimeLeg,
} from "./wasmparity.mjs";

// The load gate (tools/load-gate.mjs): the both-engines legs compile and
// spawn every corpus program twice; on a saturated machine they skip with
// a named line rather than pile their process storms onto the runner. A
// missing wasmtime names its own more specific reason.
const loadSkip = loadGateSkip();

const skip =
  findWasmtime() === undefined
    ? "no wasmtime binary found (the reference engine the parity oracle needs; set RHO_WASMTIME)"
    : loadSkip;

/**
 * The representative subset: corpus labels, one list per source group.
 * Every label must exist in the corpus (a rename breaks the pin loudly)
 * and must stay engine-eligible — a program that starts importing the
 * host clock or another extern fails here with the classification, which
 * is the maintenance signal: re-pin it with a program that keeps both
 * engines honest.
 */
const SUBSET = [
  // examples/: the status relay, stdin EOF, stderr bytes, SIMD, i64/BigInt,
  // checked arithmetic, seeded RNG, JSON, the std/test harness, collections,
  // closures, loops, the Show trait, fixed arrays, binary stdin at EOF.
  "examples/fibonacci.rho",
  "examples/result.rho",
  "examples/printing.rho",
  "examples/shared-captures.rho",
  "examples/read-line.rho",
  "examples/stderr.rho",
  "examples/loops.rho",
  "examples/collection-literals.rho",
  "examples/seeded-darts.rho",
  "examples/image-from-stdin.rho",
  "examples/simd-lanes.rho",
  "examples/checked-arith.rho",
  "examples/test-suite.rho",
  "examples/bigint-counting.rho",
  "examples/json-walk.rho",
  "examples/fixed-arrays.rho",
  "examples/loop-consts.rho",
  "examples/show-trait.rho",
  // The file tools: the fs tier's import set — the
  // sweep binds a seeded temp root on both legs, and the same compiled
  // module must print byte-identical bytes under wasmtime's native preview1
  // and the Node shim.
  "examples/cat.rho",
  "examples/wc.rho",
  "examples/grep.rho",
  // The std/fs driver: the whole file seam — round trip, seek, append,
  // listDir's dirent walk, every positioned refusal — under both engines.
  "std/tests/fs_api.rho",
  // examples/projects/: the manifest-built pipeline — one entry and the
  // project's own in-code suite, compiled through the manifest exactly the
  // way `rho run`/`rho test` build them.
  "examples/projects/geometry/src/main.rho (manifest entry)",
  "examples/projects/geometry/src/main.test.rho",
  // std/tests/: the std drivers — relative imports into the on-disk std
  // root, float parsing and math at the edges, SIMD, text encodings. (The
  // drivers are all in the full sweep; these five keep the fast leg quick —
  // a heavy driver like random_dist costs seconds under wasmtime alone.)
  "std/tests/arrays_api.rho",
  "std/tests/math_edge.rho",
  "std/tests/parse_f64.rho",
  "std/tests/simd_raw_api.rho",
  "std/tests/text_enc.rho",
  // tests/: the language pins, the example-pinning suites, and the
  // linalg engine-parity checksums — the dense linear algebra's
  // deterministic bit patterns pinned as literals, byte-identical under
  // both engines (the whole tests/ndarray tree rides the full sweep).
  "tests/examples/basics.test.rho",
  "tests/language/bare-none.test.rho",
  "tests/std-docs/numeric.test.rho",
  "tests/ndarray/linalg-engines.test.rho",
  // The corpuswiden groups' representative: the tensors suite shapes ride
  // the fast leg too — the fixture-reading suite class the widening
  // carries, whose fs seed both engines must see identically. (golden
  // .test.rho itself joins beside the goldsplice cure; the corpus's
  // comment names the evidence.)
  "tests/tensors/hostile.test.rho",
];

describe("wasm engine parity (fast subset, both engines)", () => {
  it("the corpus exists and covers all four program sources", () => {
    const all = collectCorpus();
    assert.ok(all.length >= 150, `expected the full corpus (>= 150 programs), found ${all.length}`);
    for (const [prefix, floor] of [
      ["examples/", 60],
      ["examples/projects/", 4],
      ["std/tests/", 40],
      ["tests/", 15],
    ]) {
      const n = all.filter((p) => p.label.startsWith(prefix)).length;
      assert.ok(n >= floor, `expected >= ${floor} corpus programs under ${prefix}, found ${n}`);
    }
  });

  it("every subset label exists in the corpus", () => {
    const labels = new Set(collectCorpus().map((p) => p.label));
    const missing = SUBSET.filter((label) => !labels.has(label));
    assert.deepEqual(missing, [], "subset labels must track the corpus — update SUBSET after a rename");
  });

  for (const label of SUBSET) {
    it(`${label}: identical stdout, stderr and exit status under both engines`, { skip }, async () => {
      const entry = collectCorpus().find((p) => p.label === label);
      const verdict = await parityEntry(entry, findWasmtime());
      assert.equal(
        verdict.class,
        "ok",
        `${label}: engine parity broke — ${verdict.class}${verdict.kind ? `/${verdict.kind}` : ""}\n${verdict.detail}`,
      );
    });
  }
});

describe("wasm engine parity (engine boundary pins)", () => {
  it("the status relay agrees at the top of wasmtime's accepted window: main() -> 125 exits 125 under both engines", { skip }, async () => {
    const verdict = await parityEntry(inlineProgram("pin/status-125", "fn main() -> i32 {\n  125\n}\n"), findWasmtime());
    assert.equal(verdict.class, "ok", `status 125 must relay identically under both engines — ${verdict.detail}`);
    assert.equal(verdict.node.status, 125);
  });

  it("pinned boundary: wasmtime refuses the status relay outside [0..126) while the in-process engine exits with the value", { skip }, async () => {
    // The spec promises main's low byte (0..255) as the process status;
    // wasmtime 40 refuses proc_exit codes outside [0..126). The full sweep
    // classifies such programs as `status-refused`; this pin holds the
    // boundary's exact shape so a wasmtime that widens the window — or a
    // rho that changes the relay — flips it into a visible decision,
    // never a silent drift.
    const entry = inlineProgram("pin/status-200", "fn main() -> i32 {\n  200\n}\n");
    const wasm = entry.compile().wasm;
    assert.equal(engineClass(wasm), "eligible", "a plain status-returning main is engine-eligible");
    const node = await nodeLeg(wasm);
    assert.equal(node.ended, "returned");
    assert.equal(node.status, 200, "the in-process engine relays the full low byte");
    const external = wasmtimeLeg(wasm, findWasmtime());
    assert.equal(external.status, 1, "wasmtime refuses the out-of-window status with its own status 1");
    assert.match(
      external.stderr.toString("utf8"),
      /exit with invalid exit status outside of \[0\.\.126\)/,
      "wasmtime's refusal names the accepted window",
    );
    assert.equal(external.stdout.length, 0, "a refused run produced no program stdout");
  });

  it("a trapped run fails under both engines with bit-for-bit agreeing pre-trap stdout", { skip }, async () => {
    const verdict = await parityEntry(
      inlineProgram(
        "pin/trap-both",
        'fn main() -> i32 {\n  println("before");\n  let mut a: Array[i32] = Array.new();\n  a.push(1);\n  a.get(5)\n}\n',
      ),
      findWasmtime(),
    );
    assert.equal(verdict.class, "ok-trap", `both engines must fail the run with agreeing stdout — ${verdict.detail}`);
    assert.match(verdict.detail, /pre-trap stdout agrees/);
  });

  it("a unit main exits 0 under both engines", { skip }, async () => {
    const verdict = await parityEntry(
      inlineProgram("pin/unit-main", 'fn main() {\n  println("unit");\n}\n'),
      findWasmtime(),
    );
    assert.equal(verdict.class, "ok", `unit main must agree — ${verdict.detail}`);
    assert.equal(verdict.wasmtime.status, 0);
  });

  it("a host-clock module is classified out of the wasmtime leg, the way rho run --wasmtime refuses it", () => {
    const entry = collectCorpus().find((p) => p.label === "examples/extern-clock.rho");
    assert.ok(entry !== undefined, "the extern-clock example must stay in the corpus");
    assert.equal(engineClass(entry.compile().wasm), "host-clock");
  });
});
