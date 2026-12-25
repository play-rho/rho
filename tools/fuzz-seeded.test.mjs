/**
 * The fuzz harness's seeded reproducibility, pinned with short runs so the
 * fast suite stays fast: the same seeds drive the same draws, so two runs
 * over the same seed window print the same summary (modulo the elapsed-time
 * figures) and exit 0 — and the gen seed that once exposed the
 * canonicalizer's span-key false positive (`segmentSpans` escaping the
 * AST-comparison filter, fixed 2026-12) stays green. Each family rides the
 * same pin — deterministic draws and verdicts over its window — and every
 * family has a standing leg here: gen, routes (manifest/resolver shapes),
 * fmtgen (the formatter over comment-placed corpora), smap (the sourcemap
 * laws), and the six remaining families' two-seed smokes (multi projects,
 * extern host shims, inflate streams, corpus mutants, surface API shapes,
 * manifest tables). The temp directories the routes family lays its
 * packages under differ per run, but the accept/refuse shape and every
 * counter a summary carries must not.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const FUZZ = fileURLToPath(new URL("./fuzz.mjs", import.meta.url));

function fuzz(...args) {
  const proc = spawnSync(process.execPath, [FUZZ, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/**
 * Strip the elapsed-time figures the run legitimately varies in. The
 * summary's trailing ", Ns" rides the whole run's wall time, so the strip
 * must anchor past the summary line's own newline — a plain `$` never
 * matches before it, and two back-to-back runs that straddle a second
 * boundary would compare unequal on the one figure the law says to aside.
 */
const detime = (s) => s.replace(/\(\d+ s\)/g, "(T s)").replace(/, \d+s(?=\n|$)/, ", Ts");

describe("the fuzz harness's seeded reproducibility", () => {
  it("the same seeds twice print the same findings summary and exit 0", () => {
    const a = fuzz("--seeds", "6", "--mode", "gen", "--quiet");
    const b = fuzz("--seeds", "6", "--mode", "gen", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    assert.match(a.stdout, /^FUZZ OK — 6 seeds,/);
    assert.equal(
      detime(a.stdout),
      detime(b.stdout),
      "same seed window, same draws: the summaries must agree byte for byte (times aside)",
    );
  });

  it("the gen seeds that exposed the segmentSpans canon false positive stay green", () => {
    // Seeds 1-2 generate a From impl whose qualified callee carries
    // segmentSpans beside a formatter layout change; before the canon filter
    // dropped plural span keys, seed 2 failed as "formatter changed the AST".
    const run = fuzz("--seeds", "2", "--start", "1", "--mode", "gen");
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /^FUZZ OK — 2 seeds,/m);
    assert.equal(run.stdout.includes("FUZZ FAIL"), false);
  });

  it("the routes family is deterministic in its draws and fires every law", () => {
    const a = fuzz("--seeds", "5", "--mode", "routes", "--quiet");
    const b = fuzz("--seeds", "5", "--mode", "routes", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    assert.match(a.stdout, /routes \d+ accepted \/ \d+ refused \(\d+ keyword pins/);
    assert.equal(detime(a.stdout), detime(b.stdout), "same seeds, same route shapes, same verdicts");
  });

  it("the fmtgen family is deterministic and its whole-line placement pin fires", () => {
    const a = fuzz("--seeds", "5", "--mode", "fmtgen", "--quiet");
    const b = fuzz("--seeds", "5", "--mode", "fmtgen", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    assert.match(a.stdout, /fmtgen 5 cases \+ \d+ parse pins/);
    assert.equal(detime(a.stdout), detime(b.stdout), "same seeds, same comment placements, same verdicts");
  });

  it("the smap family is deterministic and its laws fire", () => {
    const a = fuzz("--seeds", "5", "--mode", "smap", "--quiet");
    const b = fuzz("--seeds", "5", "--mode", "smap", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    assert.match(a.stdout, /smap \d+ maps \/ \d+ entries \(\d+ file-set equalities/);
    assert.equal(detime(a.stdout), detime(b.stdout), "same seeds, same maps, same verdicts");
  });

  // The remaining families' standing HEAD legs: two deterministic seeds
  // each, the same shape — exit 0, the family's own counters in the
  // summary, and two runs whose summaries agree byte for byte (times
  // aside). Every family here stays a fraction of a second per seed; the
  // counts pinned are the two-seed window's exact draws.
  it("the multi family is deterministic over its project shapes", () => {
    const a = fuzz("--seeds", "2", "--start", "1", "--mode", "multi", "--quiet");
    const b = fuzz("--seeds", "2", "--start", "1", "--mode", "multi", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    assert.match(a.stdout, /^FUZZ OK — 2 seeds, 8 programs executed, 0 cleanly rejected,/);
    assert.match(a.stdout, /formatter: 8 structural, semantic oracle 2 compared/);
    assert.equal(detime(a.stdout), detime(b.stdout), "same seeds, same projects, same verdicts");
  });

  it("the extern family is deterministic over its host shims", () => {
    const a = fuzz("--seeds", "2", "--start", "1", "--mode", "extern", "--quiet");
    const b = fuzz("--seeds", "2", "--start", "1", "--mode", "extern", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    assert.match(a.stdout, /^FUZZ OK — 2 seeds, 4 programs executed, 0 cleanly rejected,/);
    assert.match(a.stdout, /formatter: 2 structural, semantic oracle 2 compared/);
    assert.equal(detime(a.stdout), detime(b.stdout), "same seeds, same externs, same verdicts");
  });

  it("the inflate family is deterministic over its generated streams", () => {
    const a = fuzz("--seeds", "2", "--start", "1", "--mode", "inflate", "--quiet");
    const b = fuzz("--seeds", "2", "--start", "1", "--mode", "inflate", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    // Each seed's driver compiles and runs (2 programs executed) and its
    // own source is emitted canonical, so the formatter oracle skips
    // unchanged twice.
    assert.match(a.stdout, /^FUZZ OK — 2 seeds, 4 programs executed, 0 cleanly rejected,/);
    assert.match(a.stdout, /semantic oracle 0 compared \/ 2 skipped \(unchanged 2/);
    assert.equal(detime(a.stdout), detime(b.stdout), "same seeds, same streams, same verdicts");
  });

  it("the mut family is deterministic over its corpus mutants", () => {
    const a = fuzz("--seeds", "2", "--start", "1", "--mode", "mut", "--quiet");
    const b = fuzz("--seeds", "2", "--start", "1", "--mode", "mut", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    // The pinned window's draws: both seeds' mutants of the corpus
    // sources are cleanly rejected (the usual outcome for a small window
    // — a mutation usually breaks the source), which is the family's
    // honest verdict for these seeds, not a skipped run.
    assert.match(a.stdout, /^FUZZ OK — 2 seeds, 0 programs executed, 2 cleanly rejected,/);
    assert.equal(detime(a.stdout), detime(b.stdout), "same seeds, same mutants, same verdicts");
  });

  it("the surface family is deterministic over its API shapes and oom forms", () => {
    const a = fuzz("--seeds", "2", "--start", "1", "--mode", "surface", "--quiet");
    const b = fuzz("--seeds", "2", "--start", "1", "--mode", "surface", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    assert.match(a.stdout, /^FUZZ OK — 2 seeds, 4 programs executed, 0 cleanly rejected,/);
    assert.match(a.stdout, /surface 2 runs \+ 0 oom shapes/);
    assert.equal(detime(a.stdout), detime(b.stdout), "same seeds, same shapes, same verdicts");
  });

  it("the manifest family is deterministic over its rho.toml shapes", () => {
    const a = fuzz("--seeds", "2", "--start", "1", "--mode", "manifest", "--quiet");
    const b = fuzz("--seeds", "2", "--start", "1", "--mode", "manifest", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    // The pinned window's draws: one manifest accepted (compiled), one
    // refused — the pair the family's accept/refuse laws answer for.
    assert.match(a.stdout, /manifest 1 accepted \/ 1 refused \(1 mutated/);
    assert.equal(detime(a.stdout), detime(b.stdout), "same seeds, same manifests, same verdicts");
  });
});
