// The incremental-lowering scaling gate (item 117): the wall claim over the
// synthetic multi-file project — the cold compile (everything lowered and
// fingerprinted), the rebuild after one function's edit (only that function
// and its callers re-lower; every other function replays), and the byte
// identity between the two paths.
//
// The wall law is wall-pins.ts's, followed in full: the calibration gate
// opens the pin (a uniformly slow machine skips, named), the churn probe
// skips on visible spread, the saturation re-read skips at the load bar, and
// every bound re-validates the clock before it throws — one more re-measure
// round on a re-validated quiet clock, then the bound throws. The byte
// identity and the re-emitted-set counts are NOT wall claims: they read the
// compiled bytes and the session's counters, they are load-immune, and they
// run unconditionally.
//
// The recorded measurement this gate guards lives in
// lab/results/incremental-scaling.json (lab/incremental-scaling.mjs writes
// it; the 2,000-file record on the reference machine re-lowered exactly 3
// functions — the edited leaf, its module entry, and main — and replayed the
// other 21,999 byte-identically). The 200-file fixture here is the fast
// suite's affordable shape; the ceilings carry the house 4-8x headroom over
// a loaded observation, so they bite only an absurd regression (a
// fingerprint walk gone quadratic, a replay that stopped reusing).

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { describe, it, type TestContext } from "node:test";

import { compileProject, FunctionReuseCache, type ProjectOptions } from "../src/index.js";
import {
  churnReading,
  compileInflatedOverAnchor,
  compileInflationSkipMessage,
  revalidateWallPin,
  skipOnLoadedMachine,
  skipOnReloadedMachine,
  skipOnSaturatedMachine,
  skipWallPin,
} from "./wall-pins.js";

const FILE_COUNT = 200;
const FUNCS_PER_FILE = 10;

/** The synthetic shape at scale: every file chains helpers under one entry. */
function fileSource(i: number): string {
  const parts: string[] = [];
  for (let f = 0; f < FUNCS_PER_FILE - 1; f++) {
    parts.push(`fn helper_${i}_${f}(x: i32) -> i32 {
  let mut acc = x + ${f};
  for j in 0..x { if j % 3 == 0 { acc += j; } else { acc -= j / 2; } }
  return acc;
}`);
  }
  parts.push(`fn helper_${i}_${FUNCS_PER_FILE - 1}(x: i32) -> i32 {
  let mut acc = x * 2;
  for j in 0..x { acc += j % 7; }
  return acc;
}`);
  const calls = Array.from({ length: FUNCS_PER_FILE - 1 }, (_, f) => `  total += helper_${i}_${f}(x);`).join("\n");
  parts.push(`pub fn entry_${i}(x: i32) -> i32 {
  let mut total = helper_${i}_${FUNCS_PER_FILE - 1}(x);
${calls}
  return total;
}`);
  return `${parts.join("\n\n")}\n`;
}

function rootSource(): string {
  const imports = Array.from({ length: FILE_COUNT }, (_, i) => `import "lib/mod${i}";`).join("\n");
  const calls = Array.from({ length: FILE_COUNT }, (_, i) => `  total += mod${i}.entry_${i}(i);`).join("\n");
  return `${imports}

fn main() -> i32 {
  let mut total = 0;
  for i in 0..${FILE_COUNT} {
${calls}
  }
  return total;
}
`;
}

/** One real tree per variant; the caller removes it. */
function makeTree(chainLast: "v1" | "v2"): { entry: string; resolve: NonNullable<ProjectOptions["resolve"]>; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "rho-incremental-scaling-"));
  writeFileSync(join(dir, "main.rho"), rootSource());
  mkdirSync(join(dir, "lib"));
  for (let i = 0; i < FILE_COUNT; i++) {
    let source = fileSource(i);
    if (i === 0 && chainLast === "v2") {
      // The edit: one leaf helper's body changes.
      source = source.replace("let mut acc = x * 2;", "let mut acc = x * 3;");
    }
    writeFileSync(join(dir, "lib", `mod${i}.rho`), source);
  }
  const entry = join(dir, "main.rho");
  const resolve: NonNullable<ProjectOptions["resolve"]> = (candidate, importingFile) => {
    const rooted = candidate.startsWith("/")
      ? candidate
      : join(importingFile === "<root>" ? dir : join(importingFile, ".."), candidate);
    try {
      return readFileSync(rooted.endsWith(".rho") ? rooted : `${rooted}.rho`, "utf8");
    } catch {
      return null;
    }
  };
  return { entry, resolve, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** One timed compile of a tree's entry; asserts the compile answered bytes. */
function timedCompile(entry: string, resolve: NonNullable<ProjectOptions["resolve"]>, reuse?: FunctionReuseCache): { ms: number; wasm: Uint8Array } {
  const start = performance.now();
  const result = compileProject(readFileSync(entry, "utf8"), { path: entry, resolve, ...(reuse !== undefined ? { reuse } : {}) });
  const ms = performance.now() - start;
  assert.equal(result.result.ok, true, JSON.stringify(result.result.diagnostics.slice(0, 3)));
  assert.ok(result.result.wasm !== undefined);
  return { ms, wasm: result.result.wasm };
}

/**
 * The wall gate: the scaling suite's shape, over the multi-file compile. The
 * gate probe is a single-file compile (small enough to rep five times
 * cheaply); the compile anchor is its measured quiet reference.
 */
const PROBE_QUIET_ANCHOR_MS = 25;
const PROBE_INFLATION_FACTOR = 3;

function probeCompile(): void {
  const source = `fn probe(x: i32) -> i32 {
  let mut acc = x;
  for j in 0..x { acc += j % 7; }
  return acc;
}
fn main() -> i32 { return probe(9); }
`;
  const r = compileProject(source, { path: "<memory>/probe.rho", resolve: () => null });
  assert.equal(r.result.ok, true);
}

type WallGate = { skipped: true } | { skipped: false; probeMinMs: number };

function wallGate(t: TestContext): WallGate {
  if (skipOnLoadedMachine(t)) return { skipped: true };
  if (skipOnSaturatedMachine(t)) return { skipped: true };
  probeCompile();
  const reading = churnReading(probeCompile);
  if (skipWallPin(t, reading)) return { skipped: true };
  if (compileInflatedOverAnchor(PROBE_QUIET_ANCHOR_MS, PROBE_INFLATION_FACTOR, reading.min)) {
    t.skip(compileInflationSkipMessage(PROBE_QUIET_ANCHOR_MS, PROBE_INFLATION_FACTOR, reading.min));
    return { skipped: true };
  }
  return { skipped: false, probeMinMs: reading.min };
}

// The ceilings: today's loaded-machine observations at this size are cold
// ~5s and warm ~4s (2026-12-23, load average 154-167, seven agents); a quiet
// machine of the anchor's class reads several times under that. 30s bites a
// fingerprint walk gone quadratic and a replay that stopped reusing, and
// carries the house headroom over uniform load inflation.
const COLD_CEILING_MS = 30_000;
const WARM_CEILING_MS = 30_000;

describe("incremental lowering scaling", () => {
  it("a 200-file project compiles cold and rebuilds warm under the ceilings, byte-identically", (t) => {
    const gate = wallGate(t);
    if (gate.skipped) return;
    const v1 = makeTree("v1");
    const v2 = makeTree("v2");
    try {
      const cache = new FunctionReuseCache();
      cache.collectNames();
      const cold = timedCompile(v1.entry, v1.resolve, cache);
      const warm = timedCompile(v2.entry, v2.resolve, cache);
      const full = timedCompile(v2.entry, v2.resolve);
      // The load-immune pins first (they hold on any clock).
      assert.equal(cache.last?.stats.lowered, 3, `the edit re-lowers the leaf, its entry and main; lowered ${JSON.stringify(cache.last?.names.lowered)}`);
      assert.ok((cache.last?.stats.reused ?? 0) > FILE_COUNT * FUNCS_PER_FILE - 10, "every other function replays");
      assert.equal(cache.last?.stats.fellBack, 0);
      // The file-hash short-circuit: the second build fingerprints only the
      // touched files' functions (the edited mod0's eleven — ten helpers and
      // the entry — plus main) — every other file admits its recorded
      // fingerprints without the walk.
      assert.equal(
        cache.last?.stats.fingerprintsComputed,
        FUNCS_PER_FILE + 2,
        `the edit must fingerprint mod0's functions and main only; computed ${cache.last?.stats.fingerprintsComputed}`,
      );
      assert.ok(
        Buffer.from(warm.wasm).equals(Buffer.from(full.wasm)),
        "the incremental rebuild must be byte-identical to a from-scratch compile",
      );
      // The wall claims, re-validated immediately before they throw.
      if (revalidateWallPin(t, probeCompile, gate.probeMinMs, [cold.ms], [warm.ms])) return;
      const overCeiling = () => cold.ms >= COLD_CEILING_MS || warm.ms >= WARM_CEILING_MS;
      if (overCeiling()) {
        const coldAgain = timedCompile(v1.entry, v1.resolve, cache);
        const warmAgain = timedCompile(v2.entry, v2.resolve, cache);
        if (skipOnReloadedMachine(t)) return;
        if (revalidateWallPin(t, probeCompile, gate.probeMinMs, [cold.ms, coldAgain.ms], [warm.ms, warmAgain.ms])) return;
        assert.ok(
          Math.min(cold.ms, coldAgain.ms) < COLD_CEILING_MS,
          `the 200-file cold compile took ${Math.min(cold.ms, coldAgain.ms).toFixed(0)}ms, over the ${COLD_CEILING_MS}ms ceiling`,
        );
        assert.ok(
          Math.min(warm.ms, warmAgain.ms) < WARM_CEILING_MS,
          `the 200-file incremental rebuild took ${Math.min(warm.ms, warmAgain.ms).toFixed(0)}ms, over the ${WARM_CEILING_MS}ms ceiling`,
        );
      }
    } finally {
      v1.cleanup();
      v2.cleanup();
    }
  });
});
