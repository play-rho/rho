/**
 * The fast leg of the optimizer migration's differential gate: a
 * representative subset of the corpus compiled under both pipeline
 * engines (`optPipeline: "legacy"` the default, `optPipeline: "oir"` the
 * ADR's step-2 engine) and run in-process, judged on stdout bytes,
 * stderr bytes, exit status, trap behavior and the exit leak count —
 * never on wall-clock. The full sweep over every corpus program (the
 * byte-identity fixture's enumeration, every `examples/*.rho`, every
 * `tests/examples/*.test.rho` suite, the dedicated parity pins — each
 * at every opt level) over both SIMD axes is the explicit script:
 * `node tools/oir-parity.mjs` (see that file's header for the oracle,
 * the axes and the corpus definition).
 *
 * The subset exercises every parity dimension at least once: the
 * fixture's loop-bearing and RC-heavy examples at every opt level, the
 * none-level byte law (the OIR step stands down there — the bytes must
 * EQUAL the legacy bytes, not just behave), the switch variants, the
 * float-bit-pattern pins (NaN, `-0.0`, f32 rounding), the trap pins
 * (both pipelines must fail the run the same way with agreeing
 * pre-trap stdout), the i64 wrap-and-relay pin, the block-argument
 * join pin, and the tests/examples suites. The A/B switches' off build
 * rides both engines too, and the SIMD-off axis's representative
 * drives run in their own block: the baseline surface under both
 * engines, and the E0300 refusal-agreement law for a SIMD-calling
 * program.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadGateSkip } from "./load-gate.mjs";
import { differentialCorpus, parityEntry } from "./oir-parity.mjs";

// The both-engines legs compile every corpus program twice; on a
// saturated machine they skip with a named line rather than pile their
// compiles onto the runner (the same pattern the wasmparity fast leg
// rides — parity is bytes, never time, but a dead runner is a dead run).
const loadSkip = loadGateSkip();

const corpus = loadSkip === false ? differentialCorpus() : [];
const entryOf = (label) => {
  const entry = corpus.find((p) => p.label === label);
  assert.ok(entry !== undefined, `subset label must track the corpus — '${label}' is missing; update SUBSET after a rename`);
  return entry;
};

/**
 * The representative subset: one label list per corpus group. Every
 * label must exist in the corpus (a rename breaks the pin loudly). The
 * corpus's labels carry their opt level; the SIMD axis rides the
 * comparison — the off-axis drives live in the SIMD block below.
 */
const SUBSET = [
  // The fixture's loop-bearing and RC-heavy examples, at the levels the
  // OIR step fires at and stands down at.
  "fixture/examples/loops@speed",
  "fixture/examples/loops@size",
  "fixture/examples/loops@none",
  "fixture/examples/arc-dial@speed",
  "fixture/examples/sort-once@speed",
  "fixture/examples/mlp-xor@speed",
  "fixture/examples/bounds-and-unchecked@speed",
  "fixture/inline/vec-zip@speed",
  // The switch variants: the off-build plumbing under both engines.
  "fixture/examples/arc-dial@speed+ab-off",
  "fixture/examples/fibonacci@none+tailcall-off",
  // The tests corpora slice (std/test suites compiled the way the
  // example-tests leg compiles them).
  "fixture/tests/basics.test.rho@speed",
  "fixture/tests/collections.test.rho@speed",
  // The whole-examples and pin-suite groups' representatives.
  "examples/loops.rho@speed",
  "examples/bigint-counting.rho@speed",
  "examples/collections.rho@speed",
  "tests/examples/basics.test.rho@speed",
  "tests/examples/numbers-bits.test.rho@speed",
];

/**
 * The pins: every dedicated parity program rides the fast leg — they
 * are the ADR's named laws made observable (float bit patterns
 * including NaN and -0, the trap shapes, the integer wrap, the i64
 * relay, the block-argument joins, the loop carry with break/continue).
 */
const PIN_LABELS = [
  "pin/float-nan-and-negzero@speed",
  "pin/float-f32-rounding@speed",
  "pin/float-nan-through-loop@speed",
  "pin/int-wrap-and-fold@speed",
  "pin/i64-relay-and-print@speed",
  "pin/if-join-block-args@speed",
  "pin/loop-carry-and-continue@speed",
  "pin/labeled-break-flag-protocol@speed",
  "pin/trap-oob-after-print@speed",
  "pin/trap-div-zero@speed",
  "pin/blockscope-and-nested-if@speed",
];

describe("oir differential gate (fast subset, both engines)", () => {
  it("the corpus exists and covers all five program sources", () => {
    if (loadSkip !== false) return assert.ok(true, loadSkip);
    assert.ok(corpus.length >= 280, `expected the full corpus (>= 280 programs), found ${corpus.length}`);
    for (const [prefix, floor] of [
      ["fixture/", 60],
      ["examples/", 80],
      ["tests/examples/", 15],
      ["kernels/", 30],
      ["pin/", 10],
    ]) {
      const n = corpus.filter((p) => p.label.startsWith(prefix)).length;
      assert.ok(n >= floor, `expected >= ${floor} corpus programs under ${prefix}, found ${n}`);
    }
  });

  it("every subset label exists in the corpus", () => {
    if (loadSkip !== false) return assert.ok(true, loadSkip);
    const labels = new Set(corpus.map((p) => p.label));
    const missing = [...SUBSET, ...PIN_LABELS].filter((label) => !labels.has(label));
    assert.deepEqual(missing, [], "subset labels must track the corpus — update SUBSET after a rename");
  });

  for (const label of SUBSET) {
    it(`${label}: identical answers under legacy and oir`, { skip: loadSkip }, async () => {
      const verdict = await parityEntry(entryOf(label));
      assert.equal(
        verdict.class,
        "ok",
        `${label}: the differential gate broke — ${verdict.class}${verdict.kind ? `/${verdict.kind}` : ""}\n${verdict.detail}`,
      );
    });
  }

  for (const label of PIN_LABELS) {
    it(`${label}: the ADR's named law holds under both engines`, { skip: loadSkip }, async () => {
      const verdict = await parityEntry(entryOf(label));
      assert.ok(
        verdict.class === "ok" || verdict.class === "ok-trap",
        `${label}: ${verdict.class}${verdict.kind ? `/${verdict.kind}` : ""}\n${verdict.detail}`,
      );
    });
  }

  it("the none level's bytes are the legacy bytes exactly (the OIR step stands down)", async () => {
    if (loadSkip !== false) return assert.ok(true, loadSkip);
    const verdict = await parityEntry(entryOf("fixture/examples/loops@none"));
    assert.equal(verdict.class, "ok");
    assert.equal(verdict.bytesDiffer, false, "the none level's OIR bytes must equal the legacy bytes");
  });

  it("the modeled shapes' bytes differ (an OIR pass that changed nothing would be suspect)", async () => {
    if (loadSkip !== false) return assert.ok(true, loadSkip);
    // The canary points at an entry where the rewrite demonstrably fires:
    // the loop-shaped one the pin carries now that the substrate converts
    // every function — bigint-counting's i64 counting loops fold and
    // common through the OIR form (the loop bodies ride the same value
    // graph), so the rewrite's bytes differ from the legacy oracle's.
    const verdict = await parityEntry(entryOf("examples/bigint-counting.rho@speed"));
    assert.equal(verdict.class, "ok");
    assert.equal(verdict.bytesDiffer, true, "the OIR engine's point is to change bytes where it fires");
  });

  it("the census rides the fast leg: no subset program declines conversion", async () => {
    if (loadSkip !== false) return assert.ok(true, loadSkip);
    // The census law in miniature: every comparison the fast leg runs
    // already compiles under the OIR engine — a census-red verdict (a
    // declined function, any reason) is a gate failure of its own, never
    // a parity pass. The whole-corpus census is the sweep's own tally
    // (census-red counts beside the divergences and the compile errors).
    for (const label of SUBSET) {
      const verdict = await parityEntry(entryOf(label));
      assert.notEqual(verdict.class, "census-red", `${label}: ${verdict.detail}`);
    }
  });
});

describe("oir differential gate (the SIMD-off axis)", () => {
  // The baseline surface (build.features = []): the vectorizer stands
  // down by capability and the checker refuses every SIMD call, so the
  // off axis is the loop passes' own net — every loop still runs through
  // the OIR-converted bodies with no v128 in the module. The drives here
  // are the axis's representative slice; the full sweep runs the whole
  // corpus on both axes.
  it("a loop-bearing program's off build answers identically under both engines", async () => {
    if (loadSkip !== false) return assert.ok(true, loadSkip);
    for (const label of ["fixture/examples/loops@speed", "fixture/inline/vec-zip@speed"]) {
      const verdict = await parityEntry(entryOf(label), "off");
      assert.equal(verdict.class, "ok", `${label}: ${verdict.class} ${verdict.detail}`);
      assert.equal(verdict.bytesDiffer, true, `${label}: the vectorizer's stand-down must not erase the OIR engine's own rewrite bytes`);
    }
  });

  it("the none level's off build keeps the byte-identity law", async () => {
    if (loadSkip !== false) return assert.ok(true, loadSkip);
    const verdict = await parityEntry(entryOf("fixture/examples/loops@none"), "off");
    assert.equal(verdict.class, "ok");
    assert.equal(verdict.bytesDiffer, false, "both engines stand down at none — the bytes are the legacy bytes, off axis included");
  });

  it("a SIMD-calling program refuses identically under both engines (the surface law)", async () => {
    if (loadSkip !== false) return assert.ok(true, loadSkip);
    const verdict = await parityEntry(entryOf("examples/simd-lanes.rho@speed"), "off");
    assert.equal(verdict.class, "simd-refused-both", `the off build's E0300 refusal is the surface law: ${verdict.class} ${verdict.detail}`);
    const suiteVerdict = await parityEntry(entryOf("tests/examples/numbers-bits.test.rho@speed"), "off");
    assert.equal(suiteVerdict.class, "simd-refused-both", `the raw-intrinsic suite refuses the same way: ${suiteVerdict.class}`);
  });
});

describe("oir conversion census (the whole corpus, compile-only)", () => {
  // The census law at full width: every program the differential corpus
  // carries compiles under the OIR engine and declines NO function — the
  // bail tally of any spelling reds with its program and reason. A
  // declined function rides the MIR pass and could drift from the
  // converted ones without the differential ever seeing the seam, so the
  // census is its own gate leg, beside the parity the sweep judges. The
  // leg is compile-only (one engine, one level — the full sweep re-checks
  // the census at every level and SIMD axis, with the record to name it);
  // on a saturated machine it skips with the load gate like the
  // compiles-twice legs above.
  it("no function declines conversion, for any reason, over the whole corpus", async () => {
    if (loadSkip !== false) return assert.ok(true, loadSkip);
    const declines = [];
    let compiled = 0;
    for (const entry of corpus) {
      const result = entry.compile("oir", undefined);
      if (!result.ok) continue; // a refusing program (E0300 under the off build, a project-only unit) is the sweep's own law
      compiled++;
      const bailed = result.counter?.bailedFuncs ?? 0;
      const reasons = Object.entries(result.counter?.bailReasons ?? {});
      if (bailed > 0 || reasons.length > 0) {
        declines.push(`${entry.label}: ${bailed} bailed (${reasons.map(([r, n]) => `${r} x${n}`).join(", ")})`);
      }
    }
    assert.ok(
      compiled >= 250,
      `the census compiled ${compiled} corpus programs — expected the whole corpus (>= 250); a compile regression narrows the census`,
    );
    assert.deepEqual(declines, [], "every function of every corpus program must convert — a decline is a construction bug, not a shape");
  });
});
