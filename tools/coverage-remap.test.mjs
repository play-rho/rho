/**
 * The coverage tool's own laws, over the helpers tools/coverage.mjs exports
 * for exactly this: a package whose directory matches no test files is a
 * code-2 answer, never a crash (the "package with no tests" edge), and the
 * V8 range reduction keeps the deepest range's count — a zero-count block
 * nested inside a called function is genuinely uncovered, the law a plain
 * union of covered ranges would break.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SUITES, runSuite, effectiveSegments } from "./coverage.mjs";

describe("the coverage tool's laws", () => {
  it("a suite whose directory matches no test files answers code 2, not a crash", () => {
    // A synthetic suite over a real package's built sources with a pattern
    // that matches nothing: the "package with no tests" edge. runSuite
    // refuses to spawn `node --test` with an empty file list and reports the
    // distinct code 2, which main() counts as a failed suite.
    const probe = "__coverage-remap-probe__";
    const dir = mkdtempSync(join(tmpdir(), "rho-cov-probe-"));
    try {
      mkdirSync(join(dir, "dist", "src"), { recursive: true });
      writeFileSync(join(dir, "dist", "src", "plain.js"), "export {};\n");
      const previous = SUITES[probe];
      SUITES[probe] = { cwd: "packages/compiler", pattern: /^definitely-no-tests\.js$/, dir: "dist/src" };
      let result;
      try {
        result = runSuite(probe, join(dir, "cov"));
      } finally {
        if (previous === undefined) delete SUITES[probe];
        else SUITES[probe] = previous;
      }
      assert.deepEqual(result, { code: 2, files: [] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("effectiveSegments keeps the deepest range's count: a zero block under a hot frame stays uncovered", () => {
    // The documented law, as a shape: a cold block (count 0) nested inside a
    // hot function (count 1). A union of covered ranges would call the whole
    // [0,100) span covered; the deepest-count rule keeps 10..20 at zero.
    assert.deepEqual(
      effectiveSegments([
        { startOffset: 0, endOffset: 100, count: 1 },
        { startOffset: 10, endOffset: 20, count: 0 },
      ]),
      [
        { start: 0, end: 10, count: 1 },
        { start: 10, end: 20, count: 0 },
        { start: 20, end: 100, count: 1 },
      ],
    );
    // A hot block nested in a cold frame keeps its own count too — the
    // mirror side of the same law.
    assert.deepEqual(
      effectiveSegments([
        { startOffset: 0, endOffset: 50, count: 0 },
        { startOffset: 20, endOffset: 30, count: 7 },
      ]),
      [
        { start: 0, end: 20, count: 0 },
        { start: 20, end: 30, count: 7 },
        { start: 30, end: 50, count: 0 },
      ],
    );
    // Disjoint ranges pass through unchanged, in order; an empty range
    // (end <= start) contributes nothing.
    assert.deepEqual(
      effectiveSegments([
        { startOffset: 0, endOffset: 4, count: 2 },
        { startOffset: 9, endOffset: 12, count: 3 },
        { startOffset: 5, endOffset: 5, count: 9 },
      ]),
      [
        { start: 0, end: 4, count: 2 },
        { start: 9, end: 12, count: 3 },
      ],
    );
  });
});
