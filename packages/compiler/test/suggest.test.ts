import { describe, it } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { closestName, DIAGNOSTIC_LIMIT_CODE, MAX_DIAGNOSTICS } from "../src/span.js";
import { check } from "../src/index.js";
import {
  churnReading,
  revalidateWallPin,
  skipOnLoadedMachine,
  skipOnReloadedMachine,
  skipOnSaturatedMachine,
  skipWallPin,
} from "./wall-pins.js";

/**
 * The did-you-mean pins: `closestName`'s exact answers (the contract the
 * error-path optimization must prove lossless against), the diagnostic-tape
 * budget gate (suggestions past the cap are pure waste), and the scaled
 * typo-compile's wall staying linear-band against its clean twin.
 */

describe("suggest: closestName captured answers", () => {
  // Every row was proved by hand against the documented law (span.ts's
  // closestName header) before the error-path optimization landed: the
  // restricted Damerau-Levenshtein distance of each pair, then the
  // acceptance filter — one edit always close enough, two edits only for a
  // name of six letters or more, never a distance as large as the name is
  // long, and the winner must be unique (a tie returns undefined). The
  // prefilter and the map-iteration change must keep every row identical.
  const cases: { name: string; pool: string[]; want: string | undefined; why: string }[] = [
    {
      name: "coutn",
      pool: ["count", "print", "setup"],
      want: "count",
      why: "one transposition to count (dl 1; print and setup sit at dl 4)",
    },
    {
      name: "lenght",
      pool: ["length", "weight"],
      want: "length",
      why: "one transposition to length; weight's two substitutions are accepted (name is 6 letters) but lose on the minimum",
    },
    { name: "countt", pool: ["count"], want: "count", why: "one deletion" },
    { name: "coont", pool: ["count"], want: "count", why: "one substitution" },
    { name: "coutnt", pool: ["count"], want: "count", why: "one deletion of the stray t" },
    {
      name: "cnt",
      pool: ["count"],
      want: undefined,
      why: "two insertions (dl 2) inside a 3-letter name — a guess, refused",
    },
    {
      name: "abc",
      pool: ["xyz"],
      want: undefined,
      why: "dl 3 is as large as the name is long — never a suggestion",
    },
    {
      name: "count",
      pool: ["count", "county"],
      want: "county",
      why: "the identical spelling is skipped (an exact use never reaches the suggestion path), county is one append away",
    },
    {
      name: "coutn",
      pool: ["count", "count"],
      want: undefined,
      why: "the same spelling twice at the winning distance is a tie (the checker's tables can repeat a name)",
    },
    {
      name: "prrint",
      pool: ["print", "prints"],
      want: "print",
      why: "the one-edit candidate beats the two-edit one",
    },
    {
      name: "computeValu10",
      pool: ["computeValue0", "computeValue10"],
      want: undefined,
      why: "two distinct one-edit winners tie (substitute 1->e vs insert e) — the evidence cannot pick",
    },
    { name: "", pool: ["count"], want: undefined, why: "an empty name matches nothing" },
    { name: "coutn", pool: [], want: undefined, why: "an empty pool answers nothing" },
    {
      name: "revseOrder",
      pool: ["reverseOrder"],
      want: "reverseOrder",
      why: "two deletions (dl 2) on a 10-letter name — the two-edit acceptance law",
    },
    {
      name: "pxxnt",
      pool: ["print"],
      want: undefined,
      why: "two substitutions (dl 2) inside a 5-letter name — one edit under the acceptance line",
    },
  ];

  for (const { name, pool, want, why } of cases) {
    it(`${JSON.stringify(name)} over [${pool.join(", ")}] -> ${want === undefined ? "undefined" : JSON.stringify(want)}`, () => {
      assert.equal(closestName(name, pool), want, why);
    });
  }

  it("chained candidate sets answer exactly like the concatenated pool", () => {
    // The checker's hot sites hand closestName the name tables' iterables
    // instead of one materialized array; this pins the equivalence at the
    // function's own level for the whole captured battery (same order, same
    // duplicates, so the same tie counting), split at every boundary.
    for (const { name, pool, want } of cases) {
      for (let cut = 0; cut <= pool.length; cut++) {
        assert.equal(
          closestName(name, pool.slice(0, cut), pool.slice(cut)),
          want,
          `${JSON.stringify(name)} split at ${cut}`,
        );
      }
    }
  });
});

describe("suggest: the diagnostic-tape budget gate", () => {
  // The suggestion scan runs on the error path only, and a diagnostic the
  // cap dropped never carries one — so a compile whose tape is already at
  // MAX_DIAGNOSTICS must record exactly what the uncapped prefix records.
  // The pair below shares one declaration set (the suggestion pool is
  // identical) and one body prefix; the saturated module appends twenty
  // miss sites past the cap. Before the gate those sites still scanned
  // (compute-then-cap); after it they skip — and the first MAX_DIAGNOSTICS
  // recorded diagnostics must be identical either way, suggestions included.
  const EXTRA = 20;

  // The helpers spell `q<i>zHelper` and each miss site appends one letter
  // (`q<i>zHelperx`): a one-deletion typo whose ONLY one-edit neighbor in
  // the whole pool is its own helper (every pool name ends at `r`, none at
  // `x`), so every recorded site names its own helper and no tie can blur
  // the identity claim.
  function helperFixture(typoCalls: number): string {
    const parts: string[] = [];
    for (let i = 0; i < MAX_DIAGNOSTICS + EXTRA; i++) {
      parts.push(`fn q${i}zHelper(v: i32) -> i32 { return v + ${i}; }`);
    }
    const calls: string[] = [];
    for (let i = 0; i < typoCalls; i++) calls.push(`  acc += q${i}zHelperx(1);`);
    parts.push(`fn main() -> i32 {
  let mut acc = 0;
${calls.join("\n")}
  return acc;
}`);
    return parts.join("\n\n");
  }

  it("a saturated tape records the same diagnostics as the uncapped prefix", () => {
    const uncapped = check(helperFixture(MAX_DIAGNOSTICS));
    const saturated = check(helperFixture(MAX_DIAGNOSTICS + EXTRA));

    // The uncapped compile fills the tape exactly once over, with no
    // truncation note; every site's did-you-mean is recorded.
    assert.equal(uncapped.diagnostics.length, MAX_DIAGNOSTICS);
    assert.ok(!uncapped.diagnostics.some((d) => d.code === DIAGNOSTIC_LIMIT_CODE), "no truncation note under the cap");
    for (let i = 0; i < MAX_DIAGNOSTICS; i++) {
      const diag = uncapped.diagnostics[i]!;
      assert.equal(diag.code, "E0224");
      assert.match(diag.message, /^undefined function 'q\d+zHelperx' — did you mean 'q\d+zHelper'\?$/);
      assert.equal(diag.suggestion, `q${i}zHelper`, `site ${i} names its own helper`);
    }

    // The saturated compile records the same first MAX_DIAGNOSTICS entries
    // and appends exactly one truncation note.
    assert.equal(saturated.diagnostics.length, MAX_DIAGNOSTICS + 1);
    const note = saturated.diagnostics[MAX_DIAGNOSTICS]!;
    assert.equal(note.code, DIAGNOSTIC_LIMIT_CODE);
    assert.equal(note.severity, "warning");
    for (let i = 0; i < MAX_DIAGNOSTICS; i++) {
      assert.deepEqual(saturated.diagnostics[i], uncapped.diagnostics[i], `entry ${i} identical under the gate`);
    }
  });

  it("a saturated tape records the same identifier suggestions (the write-side twin)", () => {
    // The identifier-miss side of the gate (`suggestIdentifiers`, behind the
    // undefined-variable voice): the same fixture shape, the misses spelled
    // as value reads instead of calls.
    function readFixture(missReads: number): string {
      const parts: string[] = [];
      for (let i = 0; i < MAX_DIAGNOSTICS + EXTRA; i++) {
        parts.push(`fn q${i}zHelper(v: i32) -> i32 { return v + ${i}; }`);
      }
      const reads: string[] = [];
      for (let i = 0; i < missReads; i++) reads.push(`  acc += q${i}zHelperx;`);
      parts.push(`fn main() -> i32 {
  let mut acc = 0;
${reads.join("\n")}
  return acc;
}`);
      return parts.join("\n\n");
    }

    const uncapped = check(readFixture(MAX_DIAGNOSTICS));
    const saturated = check(readFixture(MAX_DIAGNOSTICS + EXTRA));

    assert.equal(uncapped.diagnostics.length, MAX_DIAGNOSTICS);
    assert.ok(!uncapped.diagnostics.some((d) => d.code === DIAGNOSTIC_LIMIT_CODE), "no truncation note under the cap");
    for (let i = 0; i < MAX_DIAGNOSTICS; i++) {
      const diag = uncapped.diagnostics[i]!;
      assert.equal(diag.code, "E0207");
      assert.equal(diag.suggestion, `q${i}zHelper`, `read ${i} names its own helper`);
    }

    assert.equal(saturated.diagnostics.length, MAX_DIAGNOSTICS + 1);
    assert.equal(saturated.diagnostics[MAX_DIAGNOSTICS]!.code, DIAGNOSTIC_LIMIT_CODE);
    for (let i = 0; i < MAX_DIAGNOSTICS; i++) {
      assert.deepEqual(saturated.diagnostics[i], uncapped.diagnostics[i], `entry ${i} identical under the gate`);
    }
  });
});

describe("suggest scaling: the typo compile rides the clean cadence", () => {
  // The complexity survey's did-you-mean item, pinned at scale: a module of
  // N functions where ONE misspelled helper is called from M miss sites —
  // every miss used to spread a fresh ~N-name candidate array and walk it
  // through the Damerau-Levenshtein scan, for every site, including the
  // sites whose diagnostic the MAX_DIAGNOSTICS cap had already dropped
  // (measured 2026-12-23 on this shape at 2000 functions / 4000 sites: 3.98x
  // and 4.10x wall per 2x of input, ~360x the clean twin's check wall, 2.39s
  // of a 3.08s compile inside identifierDistance). After the budget gate,
  // the direct map iterables and the length-window prefilter, the same shape
  // reads 11.6x the clean twin (the bounded-within-cap scans: exactly
  // MAX_DIAGNOSTICS recorded sites each scan the pool once) on the clean
  // twin's own cadence (2.01x and 1.97x per 2x vs the twin's 1.84x/1.78x).
  // The assertions are the shape's ratios, never an absolute clock: the
  // typo check must stay a bounded factor over its clean twin, and doubling
  // the shape must keep the clean twin's cadence. The ceiling is the
  // scaling suite's own 5s flat bound over ~0.23s of quiet work (~22x
  // headroom), which catches a constant-factor blowup the ratios could
  // miss; uniform machine inflation of that order trips the calibration
  // gate long before it could manufacture a false red here, so this pin
  // adds no compile-anchor guard of its own.
  const BASE_N = 1000;
  const RATIO_LIMIT = 25;
  const CADENCE_LIMIT = 3;
  const CADENCE_SLACK_MS = 30;
  const CEILING_MS = 5_000;
  const ROUNDS = 3;

  function surveyModule(nFns: number, missSites: number, typo: boolean): string {
    const callee = typo ? "averageOfSampels" : "averageOfSamples";
    const parts: string[] = [];
    for (let i = 0; i < nFns; i++) {
      parts.push(`fn computeValue${i}(a: i32, b: i32) -> i32 {
  let x = a * ${i + 1} + b;
  return x % 1000 + a;
}`);
    }
    // The typo is a one-transposition miss of a helper whose spelling sits
    // far from the pool, so every recorded site suggests exactly one name
    // and no tie can blur the shape.
    parts.push(`fn averageOfSamples(xs: i32, w: i32) -> i32 {
  return xs * w / 8 + 3;
}`);
    const body: string[] = ["fn main() -> i32 {", "  let mut acc = 0;"];
    for (let i = 0; i < missSites; i++) body.push(`  acc += ${callee}(3, ${i});`);
    body.push("  return acc;", "}");
    parts.push(body.join("\n"));
    return parts.join("\n\n");
  }

  /** One timed check; the typo side asserts the capped-tape shape. */
  function timedCheckMs(source: string, typo: boolean): number {
    const start = performance.now();
    const r = check(source);
    const ms = performance.now() - start;
    if (typo) {
      assert.equal(r.ok, false, "the typo module must fail its check");
      assert.equal(r.diagnostics.length, MAX_DIAGNOSTICS + 1, "the tape must cap with its truncation note");
    } else {
      assert.equal(r.ok, true, `the clean twin must pass: ${JSON.stringify(r.diagnostics.slice(0, 3))}`);
    }
    return ms;
  }

  it("4000 miss sites over 2000 functions stay a bounded factor over the clean twin", (t) => {
    if (skipOnLoadedMachine(t)) return;
    if (skipOnSaturatedMachine(t)) return;
    const cleanLargeSrc = surveyModule(BASE_N * 2, (BASE_N * 2) * 2, false);
    const typoLargeSrc = surveyModule(BASE_N * 2, (BASE_N * 2) * 2, true);
    const cleanSmallSrc = surveyModule(BASE_N, BASE_N * 2, false);
    const typoSmallSrc = surveyModule(BASE_N, BASE_N * 2, true);
    // The churn probe rides the large clean leg's own workload (~20ms quiet:
    // big enough for a scheduling gap to show, cheap enough for five reps).
    const probe = () => timedCheckMs(cleanLargeSrc, false);
    probe();
    const reading = churnReading(probe);
    if (skipWallPin(t, reading)) return;
    // Warm every leg once, then alternate the four so one load spike hits
    // them together; the min of each leg is the reading (load inflates a
    // wall, never deflates it).
    timedCheckMs(cleanSmallSrc, false);
    timedCheckMs(typoSmallSrc, true);
    probe();
    const cleanSmall: number[] = [], typoSmall: number[] = [], cleanLarge: number[] = [], typoLarge: number[] = [];
    for (let r = 0; r < ROUNDS; r++) {
      cleanSmall.push(timedCheckMs(cleanSmallSrc, false));
      typoSmall.push(timedCheckMs(typoSmallSrc, true));
      cleanLarge.push(timedCheckMs(cleanLargeSrc, false));
      typoLarge.push(timedCheckMs(typoLargeSrc, true));
    }
    const mins = () => ({
      cleanSmallMs: Math.min(...cleanSmall),
      typoSmallMs: Math.min(...typoSmall),
      cleanLargeMs: Math.min(...cleanLarge),
      typoLargeMs: Math.min(...typoLarge),
    });
    let { cleanSmallMs, typoSmallMs, cleanLargeMs, typoLargeMs } = mins();
    if (revalidateWallPin(t, probe, reading.min, typoSmall, cleanSmall, typoLarge, cleanLarge)) return;
    const ratio = (ty: number, cl: number) => ty / cl;
    const overBounds = () =>
      typoLargeMs >= CEILING_MS ||
      ratio(typoLargeMs, cleanLargeMs) > RATIO_LIMIT ||
      ratio(typoSmallMs, cleanSmallMs) > RATIO_LIMIT ||
      typoLargeMs > CADENCE_LIMIT * typoSmallMs + CADENCE_SLACK_MS;
    if (overBounds()) {
      // One more alternating round on a re-validated quiet clock; the mins
      // throw only if the breach survives it.
      cleanSmall.push(timedCheckMs(cleanSmallSrc, false));
      typoSmall.push(timedCheckMs(typoSmallSrc, true));
      cleanLarge.push(timedCheckMs(cleanLargeSrc, false));
      typoLarge.push(timedCheckMs(typoLargeSrc, true));
      if (skipOnReloadedMachine(t)) return;
      ({ cleanSmallMs, typoSmallMs, cleanLargeMs, typoLargeMs } = mins());
    }
    assert.ok(typoLargeMs < CEILING_MS, `the 4000-site typo check took ${typoLargeMs.toFixed(0)}ms, over the ${CEILING_MS}ms ceiling`);
    assert.ok(
      ratio(typoLargeMs, cleanLargeMs) <= RATIO_LIMIT,
      `the typo check at 2000 functions / 4000 sites reads ${ratio(typoLargeMs, cleanLargeMs).toFixed(1)}x its clean twin (${typoLargeMs.toFixed(0)}ms vs ${cleanLargeMs.toFixed(0)}ms) — the did-you-mean scan has slipped off its budget: past the cap it must not run at all`,
    );
    assert.ok(
      ratio(typoSmallMs, cleanSmallMs) <= RATIO_LIMIT,
      `the typo check at 1000 functions / 2000 sites reads ${ratio(typoSmallMs, cleanSmallMs).toFixed(1)}x its clean twin (${typoSmallMs.toFixed(0)}ms vs ${cleanSmallMs.toFixed(0)}ms)`,
    );
    assert.ok(
      typoLargeMs <= CADENCE_LIMIT * typoSmallMs + CADENCE_SLACK_MS,
      `doubling the shape took the typo check ${typoSmallMs.toFixed(0)}ms -> ${typoLargeMs.toFixed(0)}ms (${(typoLargeMs / typoSmallMs).toFixed(2)}x per 2x, over the ${CADENCE_LIMIT}x cadence bound) — the scan is scaling worse than its pool`,
    );
  });
});
