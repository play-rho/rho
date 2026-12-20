/**
 * The std tree's own lint gate (the documentation-coverage law of the std
 * suite): every shipped unit carries a `///` paragraph above every pub item
 * (W0208) and a fenced `rho` example in its header run (W0209). A std unit
 * without either fails THIS suite — the lint command's exit status alone
 * cannot be the gate, because the tree's manual-index-loop findings (W0210,
 * the style backlog the lint command records but does not gate) also hold
 * the exit at 1.
 *
 * The run is `rho lint std` from the repository root, exactly the command a
 * maintainer types: the files lint as the modules they ship as, under the
 * std root the command detects, so the W0209 law applies. This test reads
 * the same report the human sees and pins the doc lints to zero; the style
 * backlog's size is recorded here (and asserted non-empty, so the lint's
 * std coverage is proven, never assumed) without gating on a moving number.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const CLI = join(fileURLToPath(new URL("../../../packages/cli/", import.meta.url)), "dist", "cli.js");
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

function lintStd() {
  const run = spawnSync(process.execPath, [CLI, "lint", "std"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (run.error) throw run.error;
  return run;
}

describe("the std tree's documentation-coverage gate", () => {
  const run = lintStd();

  it("rho lint runs over the whole tree and produces a report", () => {
    assert.ok(
      /findings? in \d+ files|clean \(\d+ files?\)/.test(run.stdout),
      `the lint summary is missing:\n${run.stdout}\n${run.stderr}`,
    );
  });

  it("every pub item of every unit carries a /// paragraph (W0208: zero)", () => {
    const hits = run.stderr.split("\n").filter((line) => line.includes("warning[W0208]"));
    assert.deepEqual(hits, [], `undocumented pub items in std:\n${hits.join("\n")}`);
  });

  it("every unit's header run carries a fenced rho example (W0209: zero)", () => {
    const hits = run.stderr.split("\n").filter((line) => line.includes("warning[W0209]"));
    assert.deepEqual(hits, [], `units without a module example:\n${hits.join("\n")}`);
  });

  it("the manual-index-loop backlog over std is recorded (non-empty, the count prints)", () => {
    const hits = run.stderr.split("\n").filter((line) => line.includes("warning[W0210]"));
    assert.ok(hits.length > 0, "the W0210 lint must see std's real loops — zero hits means the lint went silent");
    // The count is the record todo 13 asks the test to keep: printed on
    // every run, so a rewrite session can watch it fall without the suite
    // pinning a moving number.
    console.log(`std manual-index-loop backlog (W0210): ${hits.length} finding(s)`);
  });
});
