/**
 * The computed-fill pre-sizing rewrite's ORDER law, attacked adversarially.
 *
 * presize.ts turns `fresh array + counting push loop storing one computed
 * scalar per iteration` into one exact-capacity constructor plus unchecked
 * stores. The store's index is a copy of the counter taken AT the push's
 * position, so the copy means "the push's index" only while the counter's
 * step runs AFTER the push in every iteration (the body is flat, list order
 * is execution order) — the canonical spelling, where the pre-step counter
 * equals the array's current length. The order law (`stepPos < pushPos`
 * refuses) exists because the step-first spelling breaks that agreement: the
 * copy reads the post-step value while the push still lands at the pre-step
 * index — every store one element late, element 0 never written, the last
 * store past the capacity (the recorded face: fill(5) read 60 against the
 * push semantics' 30).
 *
 * This wave holds the law's boundary adversarially: every shape one step
 * away from the canonical fill — the step written first, the counter written
 * twice, the counter stepped inside a nested inner loop, the push guarded by
 * an if whose else also pushes, the counter stepped conditionally — must
 * land on the SAME side: no rewrite (no preallocating constructor anywhere
 * in the module), the pushes stay checked, and the run answers the exact
 * push semantics with a clean balance at every optimization level. A shape
 * that fired here would store elements the push sequence never stored; a
 * value that moved across levels would be an opt-gated miscompile — the
 * differential (none/size/speed answering identically) is the pin.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

type Opt = "none" | "size" | "speed";
const LEVELS: Opt[] = ["none", "size", "speed"];

function compileOk(source: string, opt: Opt) {
  const result = compile(source, { opt });
  assert.equal(
    result.ok,
    true,
    `compile failed at opt ${opt}: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  assert.ok(result.ir, "expected the lowered IR on the result");
  assert.equal(result.rcVerify?.ok, true, `RC balance must verify at opt ${opt}`);
  return result;
}

/** Every runtime call name in the module, through nesting. */
function callsOf(ir: { funcs: Array<{ body: unknown[] }> }): string[] {
  const out: string[] = [];
  const walk = (instrs: any[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call") out.push(instr.func);
      else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  for (const fn of ir.funcs) walk(fn.body);
  return out;
}

/** The module carries a preallocating constructor iff the rewrite fired. */
function fired(source: string, opt: Opt): boolean {
  return callsOf(compileOk(source, opt).ir!).some((name) => name.includes("_new_cap"));
}

/** The rewrite must NOT fire at any OPTIMIZING level: the pushes stay. */
function refusesAtEveryLevel(source: string): void {
  for (const opt of ["size", "speed"] as const) {
    assert.equal(
      fired(source, opt),
      false,
      `the order law must refuse the rewrite at opt ${opt} — the pushes stay checked`,
    );
  }
}

/** Compile, run main, assert its exact value and a clean balance at `opt`. */
async function runMain(source: string, opt: Opt, expected: number): Promise<void> {
  const result = compileOk(source, opt);
  let out = "";
  const instance = await instantiateRho(result.wasm!.slice(), (chunk) => {
    out += chunk;
  });
  const value = (instance.exports["main"] as () => number)();
  assert.equal(value, expected, `main answered ${value}, expected ${expected} (opt ${opt})`);
  assert.equal(
    (instance.exports.__rho_live_objects as () => number)(),
    0,
    `no live objects after main (opt ${opt})`,
  );
  assert.equal(out, "", "the fill program prints nothing");
}

/** One shape's whole face: no rewrite anywhere, push semantics at every level. */
async function differentialRefusal(source: string, expected: number): Promise<void> {
  refusesAtEveryLevel(source);
  for (const opt of LEVELS) {
    await runMain(source, opt, expected);
  }
}

const STEP_FIRST = `fn fill(n: i32) -> i64 {
  let mut a: Array[i64] = Array.new();
  let mut i = 0;
  while i < n {
    i += 1;
    a.push(i as i64 * 2);
  }
  let mut s: i64 = 0;
  for v in a { s += v; }
  s
}
fn main() -> i32 { fill(5) as i32 }
`;

const CANONICAL = `fn fill(n: i32) -> i64 {
  let mut a: Array[i64] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i as i64 * 2);
    i += 1;
  }
  let mut s: i64 = 0;
  for v in a { s += v; }
  s
}
fn main() -> i32 { fill(5) as i32 }
`;

const DOUBLE_STEP = `fn fill(n: i32) -> i64 {
  let mut a: Array[i64] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i as i64 * 2);
    i += 1;
    i += 1;
  }
  let mut s: i64 = 0;
  for v in a { s += v; }
  s
}
fn main() -> i32 { fill(5) as i32 }
`;

const NESTED_STEP = `fn fill(n: i32) -> i64 {
  let mut a: Array[i64] = Array.new();
  let mut i = 0;
  while i < n {
    let mut j = 0;
    while j < 3 {
      j += 1;
      i += 1;
    }
    a.push(i as i64 * 2);
  }
  let mut s: i64 = 0;
  for v in a { s += v; }
  s
}
fn main() -> i32 { fill(5) as i32 }
`;

const GUARDED_ELSE_PUSH = `fn fill(n: i32) -> i64 {
  let mut a: Array[i64] = Array.new();
  let mut i = 0;
  while i < n {
    if i % 2 == 0 {
      a.push(i as i64 * 2);
    } else {
      a.push(i as i64 * 3);
    }
    i += 1;
  }
  let mut s: i64 = 0;
  for v in a { s += v; }
  s
}
fn main() -> i32 { fill(5) as i32 }
`;

const CONDITIONAL_STEP = `fn fill(n: i32, skip: i32) -> i64 {
  let mut a: Array[i64] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i as i64);
    if skip == 0 {
      i += 1;
    } else {
      i += 2;
    }
  }
  let mut s: i64 = 0;
  for v in a { s += v; }
  s
}
fn main() -> i32 { (fill(9, 0) + fill(9, 1)) as i32 }
`;

describe("presize order law: the canonical shape still fires", () => {
  it("the step-after-push fill pre-sizes at every optimizing level (control)", () => {
    for (const opt of ["size", "speed"] as const) {
      assert.equal(fired(CANONICAL, opt), true, `the canonical fill fires at opt ${opt}`);
    }
  });

  it("the canonical fill answers the push semantics identically at every level", async () => {
    // n(0) .. n(4) = 0+2+4+6+8 = 20.
    for (const opt of LEVELS) {
      await runMain(CANONICAL, opt, 20);
    }
  });
});

describe("presize order law: the step-first shape refuses, pushes stay, values exact", () => {
  it("the rewrite refuses at every level (the order law's own face)", () => {
    refusesAtEveryLevel(STEP_FIRST);
  });

  it("the step-first fill answers the PUSH semantics — 30, never the miscompiled 60", async () => {
    // The push sequence appends at the pre-step counter: slots 0..4 carry
    // (i+1)*2 for i = 0..4, summed 30. The uncured pass stored the
    // post-step counter — fill(5) read 60. The differential is the anchor:
    // every level answers the pushes.
    for (const opt of LEVELS) {
      await runMain(STEP_FIRST, opt, 30);
    }
  });
});

describe("presize order law: shapes one step away refuse the same way", () => {
  it("the counter written twice in the body keeps its pushes", async () => {
    // stepWrites must be exactly one; two steps are not the canonical
    // counting shape. Push semantics: slots 0, 4, 8 (i = 0, 2, 4) — sum 12,
    // the array's own push length 3.
    await differentialRefusal(DOUBLE_STEP, 12);
  });

  it("the counter stepped inside a nested inner loop keeps its pushes", async () => {
    // Nesting of any kind refuses (an iteration must never be skipped or
    // doubled). Push semantics: i advances 3 per outer pass — slots 6, 12 —
    // sum 18.
    await differentialRefusal(NESTED_STEP, 18);
  });

  it("the push guarded by an if whose else also pushes keeps its pushes", async () => {
    // Two pushes behind control flow: not the one-flat-call body. Push
    // semantics over 0..4: even i push *2 (0, 4, 8), odd i push *3 (3, 9) —
    // sum 24, length 5.
    await differentialRefusal(GUARDED_ELSE_PUSH, 24);
  });

  it("the counter stepped conditionally keeps its pushes", async () => {
    // The guard-push class the order law anchors on: the step lives behind
    // an if, so the body is not flat and the counter's write count is not
    // one. Push semantics: fill(9, 0) pushes 0..8 (sum 36), fill(9, 1)
    // pushes 0, 2, 4, 6, 8 (sum 20) — 56.
    await differentialRefusal(CONDITIONAL_STEP, 56);
  });
});
