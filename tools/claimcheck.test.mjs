/**
 * The claimcheck runner's own laws, pinned with filtered runs so the suite
 * stays fast (a non-matching filter skips every registry probe without
 * running it): the lone argument is a probe-name filter, non-matching
 * registry probes report SKIP while the runner's own inline probes still
 * run, the tally line names GREEN and RED and SKIP, and the process exits 0
 * either way — the gate is the unfiltered run's tally, RED=0. The leak gate
 * every probe and example pin rides is pinned too: a deliberately leaking
 * module answers a nonzero live count, so the `live === 0` checks can
 * actually reject.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { P } from "./claim-registry.mjs";

const CLAIMCHECK = fileURLToPath(new URL("./claimcheck.mjs", import.meta.url));

/** Run claimcheck with a filter; return the exit status, the tally and the body. */
function claimcheck(filter) {
  const proc = spawnSync(process.execPath, [CLAIMCHECK, filter], { encoding: "utf8" });
  console.error("[probe6]", filter, "status:", proc.status);
  if (proc.error) throw proc.error;
  const tally = proc.stdout.split("\n").find((l) => l.startsWith("GREEN=")) ?? "";
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr, tally };
}

describe("the claimcheck runner's own laws", () => {
  it("a probe-name filter runs the matching probe: GREEN, RED=0, exit 0", () => {
    const run = claimcheck("devirt/post-inline-inlined-caller");
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.equal(run.stderr, "", "a green run keeps stderr clean");
    const match = /^GREEN=(\d+) RED=(\d+) SKIP=(\d+)$/.exec(run.tally);
    assert.ok(match, `the tally line names all three counts, found: ${run.tally}`);
    assert.equal(match[2], "0");
    assert.ok(Number(match[1]) >= 1, "the named probe ran green");
    assert.ok(Number(match[3]) >= 1, "the rest reported SKIP");
    assert.match(run.stdout, /^OK  devirt\/post-inline-inlined-caller -> /m);
  });

  it("a filter matching nothing skips every registry probe and still exits 0", () => {
    const run = claimcheck("zzz-no-such-probe");
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const match = /^GREEN=(\d+) RED=(\d+) SKIP=(\d+)$/.exec(run.tally);
    assert.ok(match, `the tally line is present, found: ${run.tally}`);
    assert.equal(match[2], "0");
    assert.equal(Number(match[3]), P.length, "every registry probe reported SKIP");
    // The runner's own inline probes (not registry rows) still ran green.
    assert.ok(Number(match[1]) >= 1, "the inline probes ran beside the skipped registry");
    assert.equal(run.stdout.includes("RED "), false);
  });

  it("the leak gate rejects a deliberately leaking module: live > 0 after main", async () => {
    // Every claimcheck probe and every showcased example ends `live === 0`.
    // That gate can only reject when the counter actually counts — so the
    // negative rides here: a self-referencing pair (the classic cycle shape)
    // keeps its objects live past main's return, and a clean twin reads 0.
    const leaky = compile(
      [
        "struct Node { next: Option[Node] }",
        "fn main() -> i32 {",
        "  let mut a = Node { next: None };",
        "  let mut b = Node { next: None };",
        "  a.next = Some(b);",
        "  b.next = Some(a);",
        "  0",
        "}",
      ].join("\n"),
      { path: "probe-leak-gate.rho" },
    );
    assert.ok(leaky.ok, leaky.ok ? "" : leaky.diagnostics[0].message);
    const leakyInstance = await instantiateRho(leaky.wasm.slice());
    leakyInstance.exports.main();
    assert.ok(
      leakyInstance.exports.__rho_live_objects() > 0,
      "the leaking pair stays live past main — the gate's nonzero side",
    );
    const clean = compile(
      [
        "struct Node { n: i32 }",
        "fn main() -> i32 {",
        "  let a = Node { n: 1 };",
        "  if a.n != 1 { return 1; }",
        "  0",
        "}",
      ].join("\n"),
      { path: "probe-leak-gate-clean.rho" },
    );
    assert.ok(clean.ok, clean.ok ? "" : clean.diagnostics[0].message);
    const cleanInstance = await instantiateRho(clean.wasm.slice());
    cleanInstance.exports.main();
    assert.equal(cleanInstance.exports.__rho_live_objects(), 0);
  });
});
