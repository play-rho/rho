import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/index.js";
import type { VectorizeRemark } from "../src/index.js";

/**
 * The vectorizer's refusal vocabulary, pinned string for string: one minimal
 * loop per reason, each asserting the remark's `vectorized === false` and the
 * exact reason text. The strings are a machine-stable surface twice over —
 * the CLI renders them verbatim into `vec <fn> @<span> scalar reason="..."`
 * lines (`rho build --vectorize-report`, pinned in the CLI's build suite) —
 * so a rewording anywhere in vec.ts's `fail(...)` calls is a breaking change
 * by construction and this file makes it a reviewed one.
 *
 * The eleven reasons the sibling vec files leave unpinned, with the loop
 * that names each:
 *
 * - `not a counting loop` — a `while` whose condition is not the
 *   `k < end` two-load shape (`i != n`);
 * - `step is not +1` — the counter steps by 2;
 * - `counter start is not a constant` — the counter starts from a runtime
 *   value (a parameter);
 * - `mixed families` — one body needs two lane families (the Bytes flavor's
 *   wrap ops ride i8x16 and its bitwise ops i32x4; an add beside an xor
 *   would need one constant splatted two ways) — and one body whose loads
 *   and stores disagree (an i32 load feeding a Bytes store: the store
 *   widens only under its own flavor);
 * - `reassociation` — a Bytes reduction (the byte window's lanes are packed
 *   4-byte groups; chaining them onto the accumulator would reorder the
 *   elements);
 * - `size budget` — a body the rewrite would duplicate past the instruction
 *   budget;
 * - `narrow mask` — a word-slot narrow array's op (`Array[u16]` add) whose
 *   production mask has no lane twin;
 * - `family budget` — the ninth candidate loop of one function (the
 *   per-function cap);
 * - `operand shape` — a reduction whose root is not a window (the
 *   accumulator only ever absorbs a loop-invariant scalar);
 * - `bound receiver is unstable` — the bound's receiver is a re-bound
 *   local, so `end` could outlive the length it was read from;
 * - `alias` — a body that reads a slot the same iteration already wrote.
 *
 * All eleven are reachable from real source — none is a defensive guard.
 * The vocabulary's remaining strings are pinned in the sibling files:
 * `bounds` and `guard is not a length proof` in vec-guard, the offset
 * windows' five (`access index is not the counter`, `offset base is not
 * invariant`, `offset mismatch`, `offset alignment`, `negative constant
 * offset`) in vec-offset, and `body shape` / `unsupported call` /
 * `trap parity` / `heap element` / `unsupported op` / `shift count` /
 * `bound is not a length` in vec (vec-guard and vec-offset pin `body
 * shape` too).
 */

/** Compile and assert ok, returning the full result. */
function compileOk(source: string, opts?: Parameters<typeof compile>[1]) {
  const result = compile(source, opts);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  return result;
}

/** The remarks of a reported compile. */
function remarksOf(source: string): VectorizeRemark[] {
  const r = compileOk(source, { vectorizeReport: true });
  assert.ok(r.vectorizeReport, "the reported compile carries the report");
  return r.vectorizeReport.remarks;
}

/** The one remark naming `fn`, failing with the whole report when absent. */
function remarkFor(remarks: VectorizeRemark[], fn: string): VectorizeRemark {
  const found = remarks.filter((m) => m.fn === fn);
  assert.ok(found.length > 0, `no remark for ${fn}: ${JSON.stringify(remarks)}`);
  assert.equal(found.length, 1, `exactly one remark should name ${fn}: ${JSON.stringify(remarks)}`);
  return found[0]!;
}

/** Compile `source` and pin its single loop's refusal to `reason`. */
function assertRefused(source: string, fn: string, reason: string): void {
  const rem = remarkFor(remarksOf(source), fn);
  assert.equal(rem.vectorized, false, `the loop must stay scalar: ${JSON.stringify(rem)}`);
  assert.equal(rem.reason, reason, `the refusal must name the law: ${JSON.stringify(rem)}`);
}

describe("vec-reasons: the refusal vocabulary, pinned string for string", () => {
  it("a `!=` condition is not a counting loop", () => {
    assertRefused(
      `fn f(n: i32) -> i32 {
  let mut i = 0;
  while i != n { i += 1; }
  i
}
fn main() -> i32 { 0 }`,
      "f",
      "not a counting loop",
    );
  });

  it("a stride-2 counter is not a +1 step", () => {
    assertRefused(
      `fn stride(a: Array[f32], n: i32) -> f32 {
  let mut i = 0;
  let mut s: f32 = 0.0;
  while i < n {
    s += a[i];
    i += 2;
  }
  s
}
fn main() -> i32 { 0 }`,
      "stride",
      "step is not +1",
    );
  });

  it("a counter started from a parameter has no constant start", () => {
    assertRefused(
      `fn offset(a: Array[f32], start: i32) -> f32 {
  let n = a.len();
  let mut i = start;
  let mut s: f32 = 0.0;
  while i < n {
    s += a[i];
    i += 1;
  }
  s
}
fn main() -> i32 { 0 }`,
      "offset",
      "counter start is not a constant",
    );
  });

  it("a byte wrap add beside a bitwise xor needs two lane families", () => {
    // The Bytes flavor splits: `+` rides the i8x16 wrap family, `^` the
    // lane-blind i32x4 words — one candidate carries one family.
    assertRefused(
      `fn byteMix(mut b: Bytes) -> i32 {
  let n = b.len();
  let mut i = 0;
  while i < n {
    b[i] = (b[i] + 1) ^ 255;
    i += 1;
  }
  0
}
fn main() -> i32 { 0 }`,
      "byteMix",
      "mixed families",
    );
  });

  it("an i32 load feeding a Bytes store is a cross-flavor store the widening refuses", () => {
    // The store site's own flavor is the per-element narrowing the scalar
    // spelling applies (`pixels[k] = words[k]` stores the low byte of each
    // word). The loads agree on i32, and a window under the LOAD's family
    // at the Bytes receiver would write wide words at the wrong stride and
    // run past the byte buffer — the stores ride their own family, the
    // cross-flavor mix refuses, and the scalar tail keeps the loop.
    assertRefused(
      `fn copyWords(mut pixels: Bytes, words: Array[i32]) -> i32 {
  let n = pixels.len();
  let mut k = 0;
  while k < n {
    pixels[k] = words[k];
    k += 1;
  }
  0
}
fn main() -> i32 { 0 }`,
      "copyWords",
      "mixed families",
    );
  });

  it("a Bytes reduction refuses with the packed-lane law", () => {
    // The all-byte accumulator keeps the add off the widening lattice (no
    // convert rides between the get and the add), so the refusal is the
    // reduction/flavor law itself, not the widening's.
    assertRefused(
      `fn bytesSum(mut b: Bytes) -> i32 {
  let n = b.len();
  let mut total: byte = 0;
  let mut j = 0;
  while j < n {
    total += b[j];
    j += 1;
  }
  total as i32
}
fn main() -> i32 { 0 }`,
      "bytesSum",
      "reassociation",
    );
  });

  it("a body past the rewrite's size budget refuses on the budget", () => {
    // Twenty-five `s += 1.0` statements lower past the 96-instruction cap
    // the duplicated body must stay under; the budget check runs before the
    // body walk, so the budget names the refusal.
    assertRefused(
      `fn big(a: Array[f32]) -> f32 {
  let n = a.len();
  let mut i = 0;
  let mut s: f32 = 0.0;
  while i < n {
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    s += 1.0;
    i += 1;
  }
  s
}
fn main() -> i32 { 0 }`,
      "big",
      "size budget",
    );
  });

  it("a word-slot narrow array's add refuses on its production mask", () => {
    // Array[u16] elements ride full 4-byte words; the scalar op masks at
    // production and the lane vocabulary has no 16-bit mask.
    assertRefused(
      `fn narrowAdd(mut a: Array[u16], b: Array[u16]) -> i32 {
  let n = a.len();
  let mut i = 0;
  while i < n {
    a[i] = a[i] + b[i];
    i += 1;
  }
  0
}
fn main() -> i32 { 0 }`,
      "narrowAdd",
      "narrow mask",
    );
  });

  it("the ninth candidate loop of one function refuses on the family budget", () => {
    // Nine clean map loops share one function: the first eight plans are
    // collected, the ninth is recognized past the per-function cap and its
    // remark names the budget. The cap's remark lands during collection,
    // the vectorized remarks during the rewrite, so the pin reads the set,
    // not an order.
    const loop = (n: number) => `  i = 0;
  let n${n} = a.len();
  while i < n${n} { out[i] = a[i] + b[i]; i += 1; }
`;
    const src = `fn nine(mut out: Array[f32], a: Array[f32], b: Array[f32]) -> i32 {
  let mut i = 0;
  let n0 = a.len();
  while i < n0 { out[i] = a[i] + b[i]; i += 1; }
${[1, 2, 3, 4, 5, 6, 7, 8].map(loop).join("")}  0
}
fn main() -> i32 { 0 }`;
    const mine = remarksOf(src).filter((m) => m.fn === "nine");
    assert.equal(mine.length, 9, `nine loops, nine remarks: ${JSON.stringify(mine)}`);
    const budget = mine.filter((m) => m.vectorized === false && m.reason === "family budget");
    assert.equal(budget.length, 1, `exactly one refusal names the budget: ${JSON.stringify(mine)}`);
    const fired = mine.filter((m) => m.vectorized === true);
    assert.equal(fired.length, 8, `the cap admits eight rewrites: ${JSON.stringify(mine)}`);
    for (const rem of fired) assert.equal(rem.width, 4, `every admitted loop rides the 4-wide window: ${JSON.stringify(rem)}`);
  });

  it("a reduction whose root is a loop-invariant scalar has no window to chain", () => {
    // `total += k` never touches a container: the exact-order chain's root
    // plans to nothing, and the refusal names the operand law.
    assertRefused(
      `fn flat(k: f32, n: i32) -> f32 {
  let mut total: f32 = 0.0;
  let mut i = 0;
  while i < n {
    total += k;
    i += 1;
  }
  total
}
fn main() -> i32 { 0 }`,
      "flat",
      "operand shape",
    );
  });

  it("a re-bound receiver leaves the bound without a stable length", () => {
    // `x` is written twice (the init and the arm), so `x.len()` could be
    // read off one object while the loop iterates another.
    assertRefused(
      `fn unstable(a: Array[f32], b: Array[f32], pick: bool) -> f32 {
  let mut x = a;
  if pick {
    x = b;
  }
  let n = x.len();
  let mut i = 0;
  while i < n {
    x[i] = 1.0;
    i += 1;
  }
  0.0
}
fn main() -> i32 { 0 }`,
      "unstable",
      "bound receiver is unstable",
    );
  });

  it("a body that reads a slot it already wrote this iteration refuses as an alias", () => {
    // The map shape is gets-then-sets: the second statement's get of `a`
    // runs after the first statement's set, so the windowed loads-then-
    // stores order would answer values the scalar's interleaved order
    // never produced.
    assertRefused(
      `fn aliasy(mut a: Array[f32], mut b: Array[f32]) -> f32 {
  let n = a.len();
  let mut i = 0;
  while i < n {
    a[i] = b[i] + 1.0;
    b[i] = a[i] * 2.0;
    i += 1;
  }
  0.0
}
fn main() -> i32 { 0 }`,
      "aliasy",
      "alias",
    );
  });
});
