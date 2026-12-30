import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, instantiateRho } from "../src/index.js";
import type { IrInstr, IrModule, VectorizeRemark } from "../src/index.js";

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
 * All of these are reachable from real source — none is a defensive
 * guard. The vocabulary's remaining strings are pinned in the sibling
 * files:
 * `bounds` and `guard is not a length proof` in vec-guard, the offset
 * windows' five (`access index is not the counter`, `offset base is not
 * invariant`, `offset mismatch`, `offset alignment`, `negative constant
 * offset`) in vec-offset, and `body shape` / `unsupported call` /
 * `trap parity` / `heap element` / `unsupported op` / `shift count` /
 * `bound receiver is unstable` — the one row whose refusal no source
 * spelling reaches any more (the registry's note carries its law).
 * vec-guard and vec-offset pin `body shape` too.
 *
 * One string retired with the substrate move: `guard is not a length
 * proof` belonged to the legacy stretch-guard admission, which the OIR
 * walk does not carry — the range law emits its per-receiver conjunct
 * instead and never scans the early-return guards, so no
 * default-pipeline source spelling names it any more. The string
 * survives in the legacy walk inside the vectorizer step (the
 * conversion-bail fallback's own scan, `oir/mirvec.ts`); the shapes that
 * used to name it are re-voiced in vec-guard as the firing pins they now
 * are.
 *
 * The refusal is half of each row's law; the other half is the legal
 * scalar fallback, and the second describe below pins it: one
 * self-contained program per driver-reachable reason, asserted against
 * its exact remark and then RUN — printed bytes held to the scalar
 * twin's answers, the leak count held at zero, the trap-parity row run
 * to the trap the source itself spells. A wording change anywhere in the
 * walks reds this file twice (the string pin and the run row's remark).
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

/** Every runtime call name in the module, through nesting (the bulk-copy
 * pins read the rewrite's helpers off the same IR). */
function callsOf(ir: IrModule): string[] {
  const out: string[] = [];
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call") out.push(instr.func);
      else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "blockScope") walk(instr.body);
    }
  };
  for (const fn of ir.funcs) walk(fn.body);
  return out;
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

/** Compile, run main(), assert exit 0, the printed lines and zero leaks. */
async function runMain(source: string): Promise<string[]> {
  const result = compileOk(source);
  let printed = "";
  const instance = await instantiateRho(result.wasm!.slice(), (t) => {
    printed += t;
  });
  const code = (instance.exports["main"] as () => number)();
  assert.equal(code, 0, "main returned 0");
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  assert.equal(live, 0, "the run must be leak-free");
  return printed.split("\n");
}

/** Run main() and return what printed before the trap (the run throws). */
async function runUntilTrap(source: string): Promise<string[]> {
  const result = compileOk(source);
  let printed = "";
  const instance = await instantiateRho(result.wasm!.slice(), (t) => {
    printed += t;
  });
  assert.throws(() => (instance.exports["main"] as () => number)(), "the run traps");
  return printed.split("\n");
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
    // Forty independent element reads into distinct cells are sites the
    // walk admits — every (receiver, base) pair is clean — but forty
    // lowered sites ride past the 96-instruction cap the duplicated body
    // must stay under, and the budget check (which runs after the
    // statement walk, so a body the sites refuse names its site law)
    // names the refusal.
    const stmts = Array.from({ length: 40 }, (_, k) => `    out[${k}] = a[i];`).join("\n");
    assertRefused(
      `fn big(mut out: Array[f32], a: Array[f32]) -> i32 {
  let n = a.len();
  let mut i = 0;
  while i < n {
${stmts}
    i += 1;
  }
  0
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

  it("a re-bound receiver rides the substrate's per-receiver conjuncts, or refuses at the site layer", () => {
    // The substrate's move changed what a re-bound receiver means to the
    // walk. `x` is written twice (the init and the arm), so `x.len()`
    // could be read off one object while the loop iterates another — the
    // legacy law refused such a bound outright (`bound receiver is
    // unstable`, a site the flip left spelled in both walks but no source
    // spelling reaches any more). The substrate reads the SITE instead:
    // with the re-bound receiver out of the body, the window's per-
    // (receiver, base) range conjuncts prove the walk over the one array
    // the body names (the same law the two-receiver min-bound prelude
    // spells in the bounds pass), and the loop VECTORIZES; with the
    // re-bound receiver IN the body, the site layer refuses the shape
    // before the bound law runs.
    const stable = compileOk(`fn stable(a: Array[f32], b: Array[f32], pick: bool) -> f32 {
  let mut x = a;
  if pick {
    x = b;
  }
  let n = x.len();
  let mut s: f32 = 0.0;
  let mut i = 0;
  while i < n {
    s = s + a[i];
    i += 1;
  }
  s
}
fn main() -> i32 { 0 }`, { vectorizeReport: true });
    const stableRem = remarkFor(stable.vectorizeReport?.remarks ?? [], "stable");
    assert.equal(stableRem.vectorized, true, `the stable-body spelling vectorizes: ${JSON.stringify(stableRem)}`);
    const inBody = compileOk(`fn inbody(a: Array[f32], b: Array[f32], pick: bool) -> f32 {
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
fn main() -> i32 { 0 }`, { vectorizeReport: true });
    const inBodyRem = remarkFor(inBody.vectorizeReport?.remarks ?? [], "inbody");
    assert.equal(inBodyRem.vectorized, false, `the re-bound receiver in the body stays scalar: ${JSON.stringify(inBodyRem)}`);
    assert.equal(inBodyRem.reason, "body shape", `the site layer refuses it first: ${JSON.stringify(inBodyRem)}`);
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

  it("a bound the loop itself re-writes is not a stable length", () => {
    // The bound local is re-defined inside the body (`cell = n`), so no
    // length proof survives the loop: the value the condition compares
    // against is a different definition every iteration, and a window
    // proven off the first iteration's bound would run past the array on
    // any later one.
    assertRefused(
      `fn rewritten(a: Array[i32], n: i32) -> i32 {
  let mut cell = n;
  let mut i = 0;
  let mut s = 0;
  while i < cell {
    s += i;
    cell = n;
    i += 1;
  }
  s
}
fn main() -> i32 { rewritten(Array.new(4, 0), 4) }`,
      "rewritten",
      "bound is not a length",
    );
  });
});

// ---------------------------------------------------------------------------
// The legal scalar fallback: the OTHER half of every refusal. A refusal is
// not a dead end — the pass leaves the original loop whole as the scalar
// tail, so every refused program must still compile, run, and answer exactly
// what the scalar twin answers (the range law's own wording: a trip any
// conjunct cuts short hands the rest to the original checked accesses,
// which trap exactly where the scalar traps). The rows below drive one
// self-contained program per driver-reachable refusal reason: each pins the
// exact remark (`vectorized === false`, the reason string above), then runs
// main and holds the printed bytes and the leak count (`__rho_live_objects`
// === 0) — the trap-parity row runs its scalar twin to the trap the source
// itself spells. The two registry rows no source spelling reaches
// (`bound receiver is unstable`, `offset mismatch`) and the rewrite's own
// defensive bail (`emission bail`) have no run leg by the same record that
// leaves them unpinned: no source program fires them.
// ---------------------------------------------------------------------------

describe("vec-reasons: the legal scalar fallback — every refused program runs its scalar twin", () => {
  it("not a counting loop: the != trip still sums", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(9, 3);
  let n = a.len();
  let mut i = 0;
  let mut s = 0;
  while i != n {
    s += a[i];
    i += 1;
  }
  println("\${s}");
  0
}`;
    assertRefused(src, "main", "not a counting loop");
    assert.deepEqual(await runMain(src), ["27", ""], "the scalar sum");
  });

  it("step is not +1: the stride-2 trip still sums its elements", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(8, 5);
  let n = a.len();
  let mut i = 0;
  let mut s = 0;
  while i < n {
    s += a[i];
    i += 2;
  }
  println("\${s}");
  0
}`;
    assertRefused(src, "main", "step is not +1");
    assert.deepEqual(await runMain(src), ["20", ""], "the scalar stride-2 sum");
  });

  it("counter start is not a constant: the runtime seed still sums from it", async () => {
    const src = `fn tailSum(a: Array[i32], start: i32) -> i32 {
  let n = a.len();
  let mut i = start;
  let mut s = 0;
  while i < n {
    s += a[i];
    i += 1;
  }
  s
}
fn main() -> i32 {
  println("\${tailSum(Array.new(6, 2), 1)}");
  0
}`;
    assertRefused(src, "tailSum", "counter start is not a constant");
    assert.deepEqual(await runMain(src), ["10", ""], "the scalar tail sum");
  });

  it("bound is not a length: the rewritten bound still counts its scalar trip", async () => {
    const src = `fn rewritten(a: Array[i32], n: i32) -> i32 {
  let mut cell = n;
  let mut i = 0;
  let mut s = 0;
  while i < cell {
    s += i;
    cell = n;
    i += 1;
  }
  s
}
fn main() -> i32 {
  println("\${rewritten(Array.new(4, 0), 4)}");
  0
}`;
    assertRefused(src, "rewritten", "bound is not a length");
    assert.deepEqual(await runMain(src), ["6", ""], "the scalar trip's sum");
  });

  it("mixed families: the i32-to-Bytes copy still stores the low bytes", async () => {
    const src = `fn main() -> i32 {
  let src: Array[i32] = [7, 8, 9, 10, 11, 12];
  let mut dst: Bytes = Bytes.new(6, 0);
  let n = src.len();
  let mut j = 0;
  while j < n {
    dst[j] = src[j];
    j += 1;
  }
  println("\${dst[0]} \${dst[5]}");
  0
}`;
    assertRefused(src, "main", "mixed families");
    assert.deepEqual(await runMain(src), ["7 12", ""], "the scalar byte answers");
  });

  it("reassociation: the Bytes reduction still accumulates byte for byte", async () => {
    const src = `fn main() -> i32 {
  let mut b: Bytes = Bytes.new(5, 40);
  let n = b.len();
  let mut total: byte = 0;
  let mut j = 0;
  while j < n {
    total += b[j];
    j += 1;
  }
  println("\${total as i32}");
  0
}`;
    assertRefused(src, "main", "reassociation");
    assert.deepEqual(await runMain(src), ["200", ""], "the scalar byte sum");
  });

  it("size budget: the oversized body still computes every site", async () => {
    const stmts = Array.from({ length: 40 }, (_, k) => `    out[${k}] = a[i];`).join("\n");
    const src = `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(64, 2.0);
  let mut out: Array[f32] = Array.new(64, 0.0);
  let n = a.len();
  let mut i = 0;
  while i < n {
${stmts}
    i += 1;
  }
  println("\${out[39] as i32}");
  0
}`;
    assertRefused(src, "main", "size budget");
    assert.deepEqual(await runMain(src), ["2", ""], "the scalar body's own answers");
  });

  it("narrow mask: the u16 add still wraps at sixteen bits", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[u16] = Array.new(64, 60000);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a[j] = a[j] + 10000;
    j += 1;
  }
  println("\${a[0]} \${a[63]}");
  0
}`;
    assertRefused(src, "main", "narrow mask");
    assert.deepEqual(await runMain(src), ["4464 4464", ""], "the masked scalar answers");
  });

  it("family budget: the ninth loop stays scalar and every loop still answers", async () => {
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
fn main() -> i32 {
  let a: Array[f32] = Array.new(40, 1.0);
  let b: Array[f32] = Array.new(40, 2.0);
  let out: Array[f32] = Array.new(40, 0.0);
  nine(out, a, b);
  println("\${(out[0] + out[39]) as i32}");
  0
}`;
    const mine = remarksOf(src).filter((m) => m.fn === "nine");
    assert.equal(mine.length, 9, `nine loops, nine remarks: ${JSON.stringify(mine)}`);
    const budget = mine.filter((m) => m.vectorized === false && m.reason === "family budget");
    assert.equal(budget.length, 1, `exactly one refusal names the budget: ${JSON.stringify(mine)}`);
    assert.deepEqual(await runMain(src), ["6", ""], "every loop's scalar answers");
  });

  it("operand shape: the invariant-scalar reduction still accumulates", async () => {
    const src = `fn main() -> i32 {
  let a: Array[i32] = Array.new(6, 3);
  let n = a.len();
  let k = a[0];
  let mut total = 0;
  let mut i = 0;
  while i < n {
    total += k;
    i += 1;
  }
  println("\${total}");
  0
}`;
    assertRefused(src, "main", "operand shape");
    assert.deepEqual(await runMain(src), ["18", ""], "the scalar accumulation");
  });

  it("alias: the read-after-write body still answers the interleaved order", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(4, 5);
  let mut b: Array[i32] = Array.new(4, 7);
  let n = a.len();
  let mut i = 0;
  while i < n {
    a[i] = b[i] + 1;
    b[i] = a[i] * 2;
    i += 1;
  }
  println("\${a[0]} \${b[0]}");
  0
}`;
    assertRefused(src, "main", "alias");
    assert.deepEqual(await runMain(src), ["8 16", ""], "the scalar interleaved order");
  });

  it("body shape: the nested control still runs its guarded writes", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(8, 1);
  let n = a.len();
  let mut j = 0;
  while j < n {
    if j % 2 == 0 {
      a[j] = a[j] + 1;
    }
    j += 1;
  }
  println("\${a[0]} \${a[1]}");
  0
}`;
    assertRefused(src, "main", "body shape");
    assert.deepEqual(await runMain(src), ["2 1", ""], "the scalar guarded answers");
  });

  it("unsupported call: the user-calling body still computes through the callee", async () => {
    const pad = Array.from({ length: 16 }, (_, k) => `  y = y + ${k + 1}.0;`).join("\n");
    const src = `fn half(x: f32) -> f32 {
  let mut y = x;
${pad}
  y / 2.0
}
fn main() -> i32 {
  let mut a: Array[f32] = Array.new(8, 4.0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a[j] = half(a[j]);
    j += 1;
  }
  println("\${a[0] as i32}");
  0
}`;
    assertRefused(src, "main", "unsupported call");
    assert.deepEqual(await runMain(src), ["70", ""], "the scalar callee's answers");
  });

  it("trap parity: the over-tripping fixed-array copy traps exactly where the scalar traps", async () => {
    const src = `fn main() -> i32 {
  let a: [f32; 16] = [1.5; 16];
  let mut d: [f32; 16] = [0.0; 16];
  let mut i = 0;
  while i < 20 {
    d[i] = a[i];
    i += 1;
  }
  0
}`;
    assertRefused(src, "main", "trap parity");
    assert.deepEqual(await runUntilTrap(src), [""], "nothing prints before the scalar trap");
  });

  it("heap element: the reference-element copy still owns and releases each element", async () => {
    const src = `fn main() -> i32 {
  let src: Array[string] = ["aa", "bb", "cc", "dd"];
  let mut dst: Array[string] = Array.new(4, "");
  let n = src.len();
  let mut j = 0;
  while j < n {
    dst[j] = src[j];
    j += 1;
  }
  println("\${dst[0]} \${dst[3]}");
  0
}`;
    assertRefused(src, "main", "heap element");
    assert.deepEqual(await runMain(src), ["aa dd", ""], "the scalar copy's answers, leak-free");
  });

  it("integer division: the runtime-divisor body still keeps the scalar trap law", async () => {
    const src = `fn divHalf(a: Array[i32], d: i32) -> i32 {
  let n = a.len();
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a[j] / d;
    j += 1;
  }
  s
}
fn main() -> i32 {
  println("\${divHalf(Array.new(6, 9), 2)}");
  0
}`;
    assertRefused(src, "divHalf", "integer division");
    assert.deepEqual(await runMain(src), ["24", ""], "the scalar division's answers");
  });

  it("unsupported op: the convert in the body still widens per element", async () => {
    const src = `fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 7);
  let n = a.len();
  let mut s: f64 = 0.0;
  let mut j = 0;
  while j < n {
    s += a[j] as f64;
    j += 1;
  }
  println("\${s as i32}");
  0
}`;
    assertRefused(src, "main", "unsupported op");
    assert.deepEqual(await runMain(src), ["28", ""], "the scalar widening's answers");
  });

  it("shift count: the counter-derived count still shifts per element", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(4, 3);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a[j] = a[j] << j;
    j += 1;
  }
  println("\${a[0]} \${a[1]} \${a[2]} \${a[3]}");
  0
}`;
    assertRefused(src, "main", "shift count");
    assert.deepEqual(await runMain(src), ["3 6 12 24", ""], "the scalar shift answers");
  });

  it("bounds: the call after the length read still answers over the true length", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(5, 4);
  let n = a.len();
  print("x");
  let mut s = 0;
  let mut i = 0;
  while i < n {
    s += a[i];
    i += 1;
  }
  println("\${s}");
  0
}`;
    assertRefused(src, "main", "bounds");
    assert.deepEqual(await runMain(src), ["x20", ""], "the scalar answers behind the call");
  });

  it("access index is not the counter: the constant index still writes its cell", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(4, 10);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a[0] = a[0] + 1;
    j += 1;
  }
  println("\${a[0]}");
  0
}`;
    assertRefused(src, "main", "access index is not the counter");
    assert.deepEqual(await runMain(src), ["14", ""], "the scalar cell's answers");
  });

  it("negative constant offset: the shifted trip still reads its window", async () => {
    const src = `fn main() -> i32 {
  let a: Array[i32] = Array.new(6, 5);
  let n = a.len();
  let mut s = 0;
  let mut j = 2;
  while j < n {
    s += a[j - 2];
    j += 1;
  }
  println("\${s}");
  0
}`;
    assertRefused(src, "main", "negative constant offset");
    assert.deepEqual(await runMain(src), ["20", ""], "the scalar shifted reads");
  });

  it("offset base is not invariant: the loop-written base still walks its addresses", async () => {
    const src = `fn main() -> i32 {
  let a: Array[i32] = Array.new(8, 3);
  let mut out: Array[i32] = Array.new(8, 0);
  let m = 4;
  let mut b0 = 1;
  let mut j = 0;
  while j < m {
    out[b0 + j] = a[b0 + j];
    j += 1;
    b0 = b0 + 1;
  }
  println("\${out[0]} \${out[1]} \${out[4]}");
  0
}`;
    assertRefused(src, "main", "offset base is not invariant");
    // Both b0 and j advance per iteration, so the scalar writes land at
    // 1, 3, 5, 7 — out[1] holds the 3, out[0] and out[4] hold the zero.
    assert.deepEqual(await runMain(src), ["0 3 0", ""], "the scalar walk's answers");
  });

  it("offset alignment: the provably misaligned pair still replays element for element", async () => {
    // One receiver on both sides — the pair is may-alias by birth, so the
    // (write exact, read +1) phases take the distance law and the constant
    // distance one short of the step refuses. The PURE copy spelling of
    // this pair is the bulk-copy rewrite's shape now (bulkcopy.ts's
    // word-slot law; the vectorizer never sees the loop, and the overlap
    // twin's scalar replay answers the same smear), so the vectorizer's
    // own offset-alignment refusal pins on the COMPUTED twin (`* 2`) —
    // the same window pair, a body the bulk law refuses — and the run
    // asserts the computed chain's answers.
    const pureCopy = `fn main() -> i32 {
  let mut a: Array[i32] = [11, 12, 13, 14, 15, 16, 17, 18];
  let m = a.len() - 1;
  let mut j = 0;
  while j < m {
    a[j] = a[1 + j];
    j += 1;
  }
  println("\${a[0]} \${a[6]} \${a[7]}");
  0
}`;
    assert.ok(callsOf(compileOk(pureCopy).ir!).includes("__rho_words_copy"), "the pure pair rides the word copy");
    assert.deepEqual(await runMain(pureCopy), ["12 18 18", ""], "the overlap twin's scalar replay");
    const computed = `fn main() -> i32 {
  let mut a: Array[i32] = [11, 12, 13, 14, 15, 16, 17, 18];
  let m = a.len() - 1;
  let mut j = 0;
  while j < m {
    a[j] = a[1 + j] * 2;
    j += 1;
  }
  println("\${a[0]} \${a[6]} \${a[7]}");
  0
}`;
    assertRefused(computed, "main", "offset alignment");
    assert.deepEqual(await runMain(computed), ["24 36 18", ""], "the computed chain's answers");
  });

  it("fix element: the SIMD-vector member word still copies member for member", async () => {
    const src = `fn main() -> i32 {
  let a: [F32x4; 4] = [F32x4.splat(1.0); 4];
  let mut d: [F32x4; 4] = [F32x4.splat(0.0); 4];
  let mut i = 0;
  while i < 4 {
    d[i] = a[i];
    i += 1;
  }
  println("copied \${i}");
  0
}`;
    assertRefused(src, "main", "fix element");
    assert.deepEqual(await runMain(src), ["copied 4", ""], "the scalar member copy");
  });
});

// ---------------------------------------------------------------------------
// The enumeration pin: the refusal vocabulary is a machine-checked set.
// The vectorizer's reasons live as string literals in the two vectorizer
// sources — `oir/vec.ts`'s recognition walk (`fail("...")` calls and the
// site-level `{ reason: "..." }` refusals it composes) and `oir/mirvec.ts`'s
// per-function fallback walk (`fail("...")` — the all-or-nothing law gives
// every function exactly one vectorizer path). This file is the registry:
// the test reads the compiled sources, extracts every literal of those two
// shapes, and holds the union to the table below string for string, both
// directions —
//
//  - a new refusal site lands in either walk: the extraction finds a
//    string the table does not name, and this pin reds until a row lands
//    here (with the minimal loop whose refusal spells it);
//  - a refusal site is renamed or removed: the extraction misses a string
//    the table names, and the pin reds until the table and its behavioral
//    pins move with it.
//
// The `pinnedIn` cell names the sibling file whose minimal loop refuses
// with that exact string (machine-checked below: the named file's compiled
// source must still contain the string). The site-layer helpers also spell
// a few refusal strings as bare returns (`guard is not a length proof`,
// `fix element`) — those are pinned behaviorally in vec-guard and
// vec-fixed and never flow through the extracted shapes, so the table
// carries the mechanically extracted vocabulary exactly.
// ---------------------------------------------------------------------------

const HERE = fileURLToPath(new URL(".", import.meta.url));
const VEC_SOURCE = readFileSync(join(HERE, "..", "src", "oir", "vec.js"), "utf8");
const MIRVEC_SOURCE = readFileSync(join(HERE, "..", "src", "oir", "mirvec.js"), "utf8");

/** Every reason string the two walks emit through the extracted shapes:
 * the `fail("...")` calls and the site-level `reason: "..."` literals. */
function extractedReasons(): Set<string> {
  const found = new Set<string>();
  for (const source of [VEC_SOURCE, MIRVEC_SOURCE]) {
    for (const m of source.matchAll(/\bfail\("([^"]+)"\)/g)) found.add(m[1]!);
    for (const m of source.matchAll(/\breason:\s*"([^"]+)"/g)) found.add(m[1]!);
  }
  return found;
}

/** The registry: every reason the vectorizer can name, with the sibling
 * file whose minimal loop refuses with exactly it. A row whose refusal no
 * spelling reaches any more carries `pinnedIn: null` and the note that
 * states why — the drift laws below still hold it (the string must stay
 * spelled in a walk; the day a spelling reaches the refusal again, the
 * row gains its behavioral pin). */
const VOCABULARY: ReadonlyArray<{ reason: string; pinnedIn: string | null; note?: string }> = [
  { reason: "access index is not the counter", pinnedIn: "vec-offset.test.js" },
  { reason: "alias", pinnedIn: "vec-reasons.test.js" },
  { reason: "body shape", pinnedIn: "vec-guard.test.js" },
  { reason: "bound is not a length", pinnedIn: "vec-reasons.test.js" },
  { reason: "bound receiver is unstable", pinnedIn: null, note: "the refusal site survives in both walks, but no source spelling reaches it: the per-(receiver, base) range conjuncts prove the window the legacy law refused, or the site layer refuses the shape first" },
  { reason: "bounds", pinnedIn: "vec-guard.test.js" },
  { reason: "counter start is not a constant", pinnedIn: "vec-reasons.test.js" },
  { reason: "emission bail", pinnedIn: null, note: "the rewrite's own defensive bail (oir/vec.ts, the application site): emitRewrite hands the original loop back alone when an image cannot be spelled — unreachable while the recognition walk's plan invariants hold (every consumed value is planned before the rewrite runs), recorded as the loop's refusal should it ever fire, and the plan then consumes no budget slot" },
  { reason: "family budget", pinnedIn: "vec-reasons.test.js" },
  { reason: "heap element", pinnedIn: "vec.test.js" },
  { reason: "integer division", pinnedIn: "vec.test.js" },
  { reason: "mixed families", pinnedIn: "vec-reasons.test.js" },
  { reason: "narrow mask", pinnedIn: "vec-reasons.test.js" },
  { reason: "negative constant offset", pinnedIn: "vec-offset.test.js" },
  { reason: "not a counting loop", pinnedIn: "vec-reasons.test.js" },
  { reason: "offset alignment", pinnedIn: "vec-offset.test.js" },
  { reason: "offset base is not invariant", pinnedIn: "vec-offset.test.js" },
  { reason: "offset mismatch", pinnedIn: null, note: "the refusal site survives in the legacy walk only (oir/mirvec.ts, the conversion-bail fallback): the substrate's range law carries one conjunct per (receiver, base) pair and the dependence law aligns a store-load pair whose distance is a window-step multiple, so the one-receiver-two-bases shape the legacy law refused fires under the substrate (vec-offset's runtime twin pins the fired window's exactness); no default-pipeline spelling reaches the refusal today" },
  { reason: "operand shape", pinnedIn: "vec-reasons.test.js" },
  { reason: "reassociation", pinnedIn: "vec-reasons.test.js" },
  { reason: "shift count", pinnedIn: "vec.test.js" },
  { reason: "size budget", pinnedIn: "vec-reasons.test.js" },
  { reason: "step is not +1", pinnedIn: "vec-reasons.test.js" },
  { reason: "trap parity", pinnedIn: "vec.test.js" },
  { reason: "unsupported call", pinnedIn: "vec.test.js" },
  { reason: "unsupported op", pinnedIn: "vec.test.js" },
];

describe("vec-reasons: the refusal vocabulary, enumerated against the vectorizer's sources", () => {
  it("the extracted vocabulary is exactly the registry, both directions", () => {
    const extracted = extractedReasons();
    const registered = new Set(VOCABULARY.map((row) => row.reason));
    const strays = [...extracted].filter((r) => !registered.has(r));
    assert.deepEqual(
      strays,
      [],
      `the vectorizer emits reason(s) the registry does not name: ${JSON.stringify(strays)} — land a row in vec-reasons.test.ts's VOCABULARY with the minimal loop whose refusal spells it`,
    );
    const missing = [...registered].filter((r) => !extracted.has(r));
    assert.deepEqual(
      missing,
      [],
      `the registry names reason(s) neither walk emits any more: ${JSON.stringify(missing)} — the refusal site was renamed or removed; move the registry row and its behavioral pin with it`,
    );
  });

  it("every registry row carries its pin: a behavioral file, or the unreachable note", () => {
    for (const row of VOCABULARY) {
      if (row.pinnedIn === null) {
        assert.ok(
          row.note !== undefined && row.note.length > 20,
          `${row.reason}: a row without a behavioral pin must state why the refusal is unreachable`,
        );
        continue;
      }
      const pinSource = readFileSync(join(HERE, row.pinnedIn), "utf8");
      assert.ok(
        pinSource.includes(`"${row.reason}"`),
        `${row.reason}: the registry names ${row.pinnedIn} as its behavioral pin, but that file no longer carries the exact string — the pin moved or the refusal was reworded; update the registry and the pin together`,
      );
    }
  });

  it("every registry row's string is still spelled in a vectorizer source", () => {
    // The belt over the braces: the registry names only strings the walks
    // actually spell (the extraction law above holds the set equality;
    // this re-reads the two sources directly, so a registry row whose
    // literal vanished from both files reds even if the extraction shapes
    // drift past it).
    for (const row of VOCABULARY) {
      const spelled = VEC_SOURCE.includes(`"${row.reason}"`) || MIRVEC_SOURCE.includes(`"${row.reason}"`);
      assert.ok(
        spelled,
        `${row.reason}: neither oir/vec.ts nor oir/mirvec.ts spells this string any more — the refusal moved or was reworded; update the registry row and its behavioral pin together`,
      );
    }
  });
});
