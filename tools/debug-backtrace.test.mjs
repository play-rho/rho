import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { run } from "../packages/compiler/dist/src/index.js";

/**
 * The debug-build backtrace law end to end, through `run()` — the same entry
 * `rho run` drives: with `debug = true` a trap prints the shadow call stack
 * under the trap's own line — `at <fn> (<file>:<line>:<col>) ← ...`,
 * innermost first, the frames that were in flight when the run ended — and a
 * runaway recursion's trace is depth-capped at 20 frames with `... N more`
 * naming the rest. The release build of the SAME program carries no trace at
 * all (it pushes no entries), and a clean run has nothing to show.
 *
 * Expectations live in the code, never in comments; the compared strings are
 * the run's own failure report and the `trace` field, the words `rho run`
 * prints.
 */

const LIST_OVERFLOW = `fn sum(list: Array[i32], i: i32) -> i32 {
  if i >= list.len() {
    2147483647
  } else {
    sum(list, i + 1) + list.get(i)
  }
}
fn main() -> i32 {
  let mut list: Array[i32] = Array.new();
  let mut k = 0;
  while k < 64 {
    list.push(5);
    k += 1;
  }
  sum(list, 0)
}`;

describe("debug builds print a shadow-stack backtrace after a trap", () => {
  it("the list-overflow program prints its rho stack with locations", async () => {
    const debug = await run(LIST_OVERFLOW, { path: "list.rho", build: { debug: true } });
    assert.equal(debug.ok, false);
    assert.equal(debug.error, "integer overflow at list.rho:5:5", "the trap line comes first");
    // The whole stack is main plus the 63 in-flight sum frames; the render
    // shows the innermost 20 (all sum, at the recursive call site) and
    // elides the rest — the outermost frames, main among them, behind the
    // "... 44 more" tail.
    const frame = "sum (list.rho:5:5)";
    const expected = `at ${frame}${Array.from({ length: 19 }, () => ` ← ${frame}`).join("")} ← ... 44 more`;
    assert.equal(debug.trace, expected);
  });

  it("a shallow trap names the caller chain up to main", async () => {
    // A chain the inliner keeps (bodies padded past its per-caller cap): the
    // trapping add is inner's (the record's line), middle and main are the
    // trace's two frames.
    const pad = Array.from({ length: 40 }, (_, k) => `  s += ${k + 1};`).join("\n");
    const source = `fn inner() -> i32 {
  let mut s = 0;
${pad}
  let big = 2147483647;
  s + big
}
fn middle(x: i32) -> i32 {
  let mut s = x;
${pad}
  s + inner()
}
fn main() -> i32 {
  middle(2)
}`;
    const debug = await run(source, { path: "chain.rho", build: { debug: true } });
    assert.equal(debug.ok, false);
    assert.equal(debug.error, "integer overflow at chain.rho:44:3");
    assert.equal(debug.trace, "at middle (chain.rho:88:7) ← main (chain.rho:91:3)");
  });

  it("a release run carries no trace, and a clean run has nothing to show", async () => {
    const release = await run(LIST_OVERFLOW, { path: "list.rho" });
    assert.equal(release.ok, true, `release wraps through: ${release.error ?? release.stdout}`);
    assert.equal(release.trace, undefined, "a release build pushes no entries");
    const clean = await run(`fn main() -> i32 {\n  7\n}`, { path: "clean.rho", build: { debug: true } });
    assert.equal(clean.ok, true);
    assert.equal(clean.trace, undefined, "a finished run pops every entry");
  });
});
