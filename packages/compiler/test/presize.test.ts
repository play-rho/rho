import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The computed-fill pre-sizing rewrite (presize.ts), recognition edges
 * included: the pass turns `fresh array + counting push loop storing one
 * computed scalar per iteration` into one exact-capacity constructor call
 * plus bounds-proven element stores, writing the length once after the loop.
 * Every test pins WHICH side of that law a shape lands on — the new_cap /
 * set_unchecked calls appearing (or not) in the rewritten IR — and, where it
 * fires, the run's exact values (bit-exact against the push semantics) with
 * zero leaks.
 *
 * The uniform-constant fills stay with bulkfill.ts (a one-instruction
 * memory.fill beats a store loop); those shapes must NOT be pre-sized.
 */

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

/** Runtime call names per function, through nesting (post-rc-insert names). */
function callsPerFn(ir: { funcs: Array<{ name: string; body: unknown[] }> }): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const walk = (instrs: any[], calls: string[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call") calls.push(instr.func);
      else if (instr.k === "if") {
        walk(instr.then, calls);
        walk(instr.else, calls);
      } else if (instr.k === "while") {
        walk(instr.condInstrs, calls);
        walk(instr.body, calls);
      } else if (instr.k === "blockScope") {
        walk(instr.body, calls);
      }
    }
  };
  for (const fn of ir.funcs) {
    const calls: string[] = [];
    walk(fn.body, calls);
    out.set(fn.name, calls);
  }
  return out;
}

function compileOk(source: string) {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  assert.ok(result.ir, "expected the lowered IR on the result");
  assert.equal(result.rcVerify?.ok, true, "RC balance must verify on the rewritten module");
  return result;
}

/** The module carries a preallocating constructor iff the rewrite fired. */
function fired(source: string): boolean {
  return callsOf(compileOk(source).ir!).some((name) => name.includes("_new_cap"));
}

/** Compile, run main(), return the module's stdout. */
async function runMain(source: string): Promise<string> {
  const result = compileOk(source);
  let out = "";
  const instance = await instantiateRho(result.wasm!.slice(), (chunk) => {
    out += chunk;
  });
  (instance.exports["main"] as () => number)();
  assert.equal(
    (instance.exports.__rho_live_objects as () => number)(),
    0,
    "no live objects after main",
  );
  return out;
}

describe("presize: computed-fill recognition (fires)", () => {
  it("fires on the canonical word-slot fill: fresh array, counting loop, one computed push", () => {
    const src = `fn fill(n: i32) -> i64 {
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
fn main() -> i32 { fill(10) as i32 }
`;
    assert.equal(fired(src), true);
  });

  it("fires on the f32 fill with a computed value (fir's shape)", () => {
    const src = `fn fill(n: i32) -> f32 {
  let mut a: Array[f32] = Array.new();
  let mut state: i32 = 12345;
  let mut i = 0;
  while i < n {
    state = state * 1664525 + 1013904223;
    let u = state >> 8 & 16777215;
    a.push(u as f32 * 0.00000011920929 - 1.0);
    i += 1;
  }
  let mut s: f32 = 0.0;
  for v in a { s += v; }
  s
}
fn main() -> i32 { 0 }
`;
    assert.equal(fired(src), true);
  });

  it("fires on the Bytes fill (fnv's shape)", () => {
    const src = `fn fill(n: i32) -> i32 {
  let mut b: Bytes = Bytes.new();
  let mut state: i32 = 999;
  let mut i = 0;
  while i < n {
    state = state * 1664525 + 1013904223;
    b.push(state >> 16 & 255);
    i += 1;
  }
  let mut s = 0;
  for x in b { s += x as i32; }
  s
}
fn main() -> i32 { 0 }
`;
    assert.equal(fired(src), true);
  });

  it("the rewritten fill is value-identical to the push semantics, including the LCG unroll's group stores", async () => {
    // The LCG recurrence unroll downstream clones the store segment four
    // times per group iteration; the store's index must step per element
    // (through the index copy this pass emits) or every group element lands
    // on one slot. The twin refuses the rewrite by writing its bound between
    // the allocation and the loop, so it runs the plain push semantics and
    // both checksums must agree exactly.
    const src = `fn fillFast(n: i32) -> i64 {
  let mut a: Array[i32] = Array.new();
  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < n {
    state = state * 1664525 + 1013904223;
    let u = state >> 16 & 255;
    a.push(u * (i + 1));
    i += 1;
  }
  let mut s: i64 = 0;
  for v in a { s += v as i64; }
  s * 1000 + a.len() as i64
}
fn fillSlow(n: i32) -> i64 {
  let mut a: Array[i32] = Array.new();
  let bound = n;
  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < bound {
    state = state * 1664525 + 1013904223;
    let u = state >> 16 & 255;
    a.push(u * (i + 1));
    i += 1;
  }
  let mut s: i64 = 0;
  for v in a { s += v as i64; }
  s * 1000 + a.len() as i64
}
fn main() -> i32 {
  let fast = fillFast(37);
  let slow = fillSlow(37);
  if fast != slow { println("MISMATCH \${fast} vs \${slow}"); return 1; }
  println("\${fast}");
  0
}
`;
    assert.equal(fired(src), true, "the fast twin fires");
    const out = await runMain(src);
    assert.ok(out.includes("MISMATCH") === false, `twins disagree: ${out}`);
    assert.ok(/^\d+$/.test(out.trim()), `checksum printed: ${out}`);
  });

  it("zero and negative bounds: zero iterations, the length stays 0, nothing leaks", async () => {
    const src = `fn fill(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  a.len()
}
fn main() -> i32 { println("\${fill(0)} \${fill(0 - 4)} \${fill(5)}"); 0 }
`;
    const out = await runMain(src);
    assert.equal(out.trim(), "0 0 5");
  });

  it("the length after the loop is the push loop's exact length, and later pushes still append", async () => {
    const src = `fn fill(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i * 7);
    i += 1;
  }
  a.push(100);
  a.push(101);
  let mut s = 0;
  for v in a { s += v; }
  s * 10 + a.len()
}
fn main() -> i32 { println("\${fill(4)}"); 0 }
`;
    // 0+7+14+21 + 100 + 101 = 243, len 6 -> 2436
    const out = await runMain(src);
    assert.equal(out.trim(), "2436");
  });

  it("the counter stays readable after the loop and holds the push loop's final value", async () => {
    const src = `fn fill(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  i * 100 + a.len()
}
fn main() -> i32 { println("\${fill(6)} \${fill(0)}"); 0 }
`;
    const out = await runMain(src);
    assert.equal(out.trim(), "606 0"); // i = 6, len = 6 -> 606; n = 0 -> i = 0, len = 0
  });

  it("every constructor family member fires and runs: f64 (the 8f constructor), Array[byte] (the 1 constructor), bool and char (word tags), i64 (the 8 constructor), f32 (word slots) and Bytes", async () => {
    // The full family, each member driven through the same rewrite+run shape:
    // Array[f64] lowers to rho_array_new_cap8f / rho_array_set8f_unchecked;
    // Array[byte] to the `1` twins (distinct from the Bytes fill the fnv
    // shape pins); bool and char ride the unsuffixed word helpers with their
    // own element tags; Array[i64] to the `8` twins (distinct from 8f);
    // Array[f32] to the unsuffixed word helpers beside i32; Bytes to
    // rho_bytes_new_cap / rho_bytes_set_unchecked. The run pins every
    // member's rewritten fill bit-exact against its push semantics.
    const f64Fill = `fn fill(n: i32) -> f64 {
  let mut a: Array[f64] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i as f64 * 0.5);
    i += 1;
  }
  let mut s: f64 = 0.0;
  for v in a { s += v; }
  s
}
fn main() -> i32 { 0 }
`;
    const byteFill = `fn fill(n: i32) -> i32 {
  let mut a: Array[byte] = Array.new();
  let mut i = 0;
  while i < n {
    a.push((i % 251) as byte);
    i += 1;
  }
  let mut s = 0;
  for x in a { s += x as i32; }
  s
}
fn main() -> i32 { 0 }
`;
    const boolFill = `fn fill(n: i32) -> i32 {
  let mut a: Array[bool] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i % 2 == 0);
    i += 1;
  }
  let mut s = 0;
  for b in a { if b { s += 1; } }
  s
}
fn main() -> i32 { 0 }
`;
    // The char value casts byte-first: a bare i32 -> char cast is refused
    // unless the range is provable, and a CONSTANT char push would be
    // bulkfill's uniform fill, not this pass's computed one.
    const charFill = `fn fill(n: i32) -> i32 {
  let mut a: Array[char] = Array.new();
  let mut i = 0;
  while i < n {
    a.push((i % 26) as byte as char);
    i += 1;
  }
  let mut s = 0;
  for c in a { s += c as i32; }
  s
}
fn main() -> i32 { 0 }
`;
    const i64Fill = `fn fill(n: i32) -> i64 {
  let mut a: Array[i64] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i as i64 * 3);
    i += 1;
  }
  let mut s: i64 = 0;
  for v in a { s += v; }
  s
}
fn main() -> i32 { 0 }
`;
    const f32Fill = `fn fill(n: i32) -> f32 {
  let mut a: Array[f32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i as f32 * 0.5);
    i += 1;
  }
  let mut s: f32 = 0.0;
  for v in a { s += v; }
  s
}
fn main() -> i32 { 0 }
`;
    const bytesFill = `fn fill(n: i32) -> i32 {
  let mut b: Bytes = Bytes.new();
  let mut i = 0;
  while i < n {
    b.push((i * 7) & 255);
    i += 1;
  }
  let mut s = 0;
  for x in b { s += x as i32; }
  s
}
fn main() -> i32 { 0 }
`;
    assert.equal(fired(f64Fill), true, "the f64 fill pre-sizes through the 8f constructor");
    assert.equal(fired(byteFill), true, "the Array[byte] fill pre-sizes through the 1 constructor");
    assert.equal(fired(boolFill), true, "the bool fill pre-sizes through the word constructor");
    assert.equal(fired(charFill), true, "the char fill pre-sizes through the word constructor");
    // The exact names, not just the _new_cap substring: the i64 fill must
    // land on the `8` constructor (distinct from 8f), f32 on the unsuffixed
    // word constructor beside i32, Bytes on rho_bytes_new_cap.
    assert.equal(callsOf(compileOk(i64Fill).ir!).includes("rho_array_new_cap8"), true, "the i64 fill pre-sizes through the 8 constructor");
    assert.equal(callsOf(compileOk(f32Fill).ir!).includes("rho_array_new_cap"), true, "the f32 fill pre-sizes through the word constructor");
    assert.equal(callsOf(compileOk(bytesFill).ir!).includes("rho_bytes_new_cap"), true, "the Bytes fill pre-sizes through rho_bytes_new_cap");
    // The rewritten fills are bit-exact against the push semantics: f64 sums
    // exact halves, the byte sum is the seeded ring, the bool count and the
    // char code-point sum match the loop.
    const src = `fn fillF64(n: i32) -> f64 {
  let mut a: Array[f64] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i as f64 * 0.5);
    i += 1;
  }
  let mut s: f64 = 0.0;
  for v in a { s += v; }
  s
}
fn fillByte(n: i32) -> i32 {
  let mut a: Array[byte] = Array.new();
  let mut i = 0;
  while i < n {
    a.push((i % 251) as byte);
    i += 1;
  }
  let mut s = 0;
  for x in a { s += x as i32; }
  s
}
fn fillBool(n: i32) -> i32 {
  let mut a: Array[bool] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i % 2 == 0);
    i += 1;
  }
  let mut s = 0;
  for b in a { if b { s += 1; } }
  s
}
fn fillChar(n: i32) -> i32 {
  let mut a: Array[char] = Array.new();
  let mut i = 0;
  while i < n {
    a.push((i % 26) as byte as char);
    i += 1;
  }
  let mut s = 0;
  for c in a { s += c as i32; }
  s
}
fn fillI64(n: i32) -> i64 {
  let mut a: Array[i64] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i as i64 * 3);
    i += 1;
  }
  let mut s: i64 = 0;
  for v in a { s += v; }
  s
}
fn fillF32(n: i32) -> f32 {
  let mut a: Array[f32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i as f32 * 0.5);
    i += 1;
  }
  let mut s: f32 = 0.0;
  for v in a { s += v; }
  s
}
fn fillBytes(n: i32) -> i32 {
  let mut b: Bytes = Bytes.new();
  let mut i = 0;
  while i < n {
    b.push((i * 7) & 255);
    i += 1;
  }
  let mut s = 0;
  for x in b { s += x as i32; }
  s
}
fn main() -> i32 {
  let w: i64 = fillI64(10);
  let d: f64 = fillF64(9);
  let f: f32 = fillF32(9);
  println("\${fillByte(300)} \${fillBool(7)} \${fillChar(5)} \${fillBytes(10)} \${w} \${d == 18.0} \${f == 18.0}");
  0
}
`;
    const out = await runMain(src);
    // bytes: sum(i%251, i in 0..299) = 31375 (0..250) + 1176 (0..48) = 32551;
    // bools in 0..6: i=0,2,4,6 -> 4; chars: (i%26) over i=0..4 sums 10;
    // Bytes: (i*7)&255 over i=0..9, every term below 256, sums 315;
    // i64: 3 * (0+..+9) = 135; the f64 and f32 fills over 0..8 are both
    // 0+0.5+...+4.0 = 18.0 (exact halves in either width)
    assert.equal(out.trim(), "32551 4 10 315 135 true true");
  });
});

describe("presize: refusals (does not fire)", () => {
  it("refuses the uniform-constant fill: bulkfill owns it (one memory.fill, not a store loop)", () => {
    const src = `fn fill(len: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < len {
    a.push(0);
    i += 1;
  }
  a.len()
}
fn main() -> i32 { 0 }
`;
    assert.equal(fired(src), false);
    const calls = callsOf(compileOk(src).ir!);
    assert.ok(calls.some((n) => n.includes("fill_new")), "bulkfill took the constant fill");
  });

  it("refuses a heap-valued push (Array[string]): the element's RC belongs to the call shapes", () => {
    const src = `fn fill(n: i32) -> i32 {
  let mut a: Array[string] = Array.new();
  let mut i = 0;
  while i < n {
    a.push("x" + "y");
    i += 1;
  }
  a.len()
}
fn main() -> i32 { 0 }
`;
    assert.equal(fired(src), false);
  });

  it("refuses a second call in the body (a get alongside the push)", () => {
    const src = `fn fill(a: Array[i32], n: i32) -> i32 {
  let mut b: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    b.push(a.get(i) + 1);
    i += 1;
  }
  b.len()
}
fn main() -> i32 { 0 }
`;
    assert.equal(fired(src), false);
  });

  it("refuses a bound written between the allocation and the loop", () => {
    // A `let n` between the alloc and the loop: the constructor would read
    // the bound before the write that the condition sees.
    const src = `fn fill(base: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let n = base + 3;
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  a.len()
}
fn main() -> i32 { 0 }
`;
    assert.equal(fired(src), false);
  });

  it("refuses a bound written inside the loop (a moving bound)", () => {
    const src = `fn fill(start: i32) -> i32 {
  let mut n = start + 20;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    n -= 1;
    i += 1;
  }
  a.len()
}
fn main() -> i32 { 0 }
`;
    assert.equal(fired(src), false);
  });

  it("refuses control flow in the body (an if guarding the push)", () => {
    const src = `fn fill(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    if i % 2 == 0 {
      a.push(i);
    }
    i += 1;
  }
  a.len()
}
fn main() -> i32 { 0 }
`;
    assert.equal(fired(src), false);
  });

  it("refuses a non-canonical step (i += 2): slot 1 would never be written", () => {
    const src = `fn fill(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 2;
  }
  a.len()
}
fn main() -> i32 { 0 }
`;
    assert.equal(fired(src), false);
  });

  it("refuses a second push in the body (two appends per iteration)", () => {
    const src = `fn fill(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    a.push(i * 2);
    i += 1;
  }
  a.len()
}
fn main() -> i32 { 0 }
`;
    assert.equal(fired(src), false);
  });

  it("refuses a non-fresh receiver (a second fill loop on the same array keeps its pushes)", () => {
    const src = `fn fill(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  let mut j = 0;
  while j < n {
    a.push(j * 10);
    j += 1;
  }
  a.len()
}
fn main() -> i32 { 0 }
`;
    // The FIRST loop fires (fresh receiver); the second loop's pushes append
    // and must stay pushes.
    assert.equal(fired(src), true);
    const calls = callsOf(compileOk(src).ir!);
    assert.equal(calls.filter((n) => n.includes("rho_array_push")).length, 1, "the second loop keeps one push call");
  });

  it("refuses when the allocation is consumed by something else (not the one declare)", () => {
    // The array leaks into a call before the loop: no fresh-receiver proof.
    const src = `fn take(a: Array[i32]) -> i32 { a.len() }
fn fill(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let ignored = take(a);
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  a.len()
}
fn main() -> i32 { 0 }
`;
    assert.equal(fired(src), false);
  });

  it("refuses the step-before-push order (the store's index is the counter the push site reads)", () => {
    // The rewrite's store index is a copy of the counter taken AT the push's
    // position, so the shape only means "store at the push's index" when the
    // counter's step runs AFTER the push in every iteration — the canonical
    // spelling, where the copy reads the pre-step counter and the pre-step
    // counter equals the array's current length. With the step first
    // (`i += 1; a.push(v)`), the push still lands at the array's current
    // length (the PRE-step counter), but a copy at the push site reads the
    // post-step value: every store one element late, element 0 never
    // written, the last store one past the capacity. The order refuses the
    // rewrite and the pushes stay.
    const src = `fn fill(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    i += 1;
    a.push(i * 10);
  }
  a.len()
}
fn main() -> i32 { 0 }
`;
    assert.equal(fired(src), false, "the step-first order keeps its pushes");
  });
});

describe("presize: the step-before-push order runs the push semantics exactly", () => {
  // The wrong-code face the refusal answers: a counting loop whose step
  // precedes the push builds the same length (one push per iteration, the
  // length equal to the bound at exit) but stores each value at the
  // pre-step counter's index. The rewritten module must compute the exact
  // push semantics — this pin reded on the tree that copied the counter at
  // the push site (values shifted one slot up, element 0 stale, the last
  // store past the capacity).
  it("the step-first fill sums exactly and holds its exact length", async () => {
    const src = `fn fill(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    i += 1;
    a.push(i * 10);
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a.get(j);
    j += 1;
  }
  s * 100 + a.len()
}
fn main() -> i32 { println("\${fill(5)}"); 0 }
`;
    // pushes 10..50 (five elements at indices 0..4): 150 * 100 + 5
    const out = await runMain(src);
    assert.equal(out.trim(), "15005");
  });

  it("the step-first fill's element 0 and last element carry the first and last pushed values", async () => {
    const src = `fn fill(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    i += 1;
    a.push(i * 10);
  }
  a.get(0) * 100000 + a.get(1) * 10000 + a.get(2) * 1000 + a.get(3) * 100 + a.get(4) * 10 + a.len()
}
fn main() -> i32 { println("\${fill(5)}"); 0 }
`;
    // [10, 20, 30, 40, 50], length 5: 10*100000 + 20*10000 + 30*1000
    //   + 40*100 + 50*10 + 5 = 1234505
    const out = await runMain(src);
    assert.equal(out.trim(), "1234505");
  });
});

describe("presize: the LCG unroll composition, proven", () => {
  // The twins module from the recognition block: fillFast is the canonical
  // presizable LCG fill; fillSlow writes its bound between the allocation
  // and the loop, so presize refuses it and the unroll refuses its push.
  const twinsSrc = `fn fillFast(n: i32) -> i64 {
  let mut a: Array[i32] = Array.new();
  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < n {
    state = state * 1664525 + 1013904223;
    let u = state >> 16 & 255;
    a.push(u * (i + 1));
    i += 1;
  }
  let mut s: i64 = 0;
  for v in a { s += v as i64; }
  s * 1000 + a.len() as i64
}
fn fillSlow(n: i32) -> i64 {
  let mut a: Array[i32] = Array.new();
  let bound = n;
  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < bound {
    state = state * 1664525 + 1013904223;
    let u = state >> 16 & 255;
    a.push(u * (i + 1));
    i += 1;
  }
  let mut s: i64 = 0;
  for v in a { s += v as i64; }
  s * 1000 + a.len() as i64
}
fn main() -> i32 { 0 }
`;

  it("both twins pre-size now: five element stores replace the push in each (the write-once bound is proven under the substrate)", () => {
    // The legacy pre-size pass refused fillSlow (its bound was written
    // between the allocation and the loop) and the pin drew the firing
    // line there. The substrate's bound law proves the write-once local
    // (`bound = n`) exactly like a parameter — the same law the vec pins
    // re-recorded — so both twins pre-size, and the unroll groups both
    // fills: 4 group clones + 1 tail = 5 stores where the push loop had
    // one, no push surviving either rewrite. The distinguishing refusals
    // (the second fill loop, the consumed allocation) keep their own pins
    // above.
    assert.equal(fired(twinsSrc), true, "the twins pre-size");
    const perFn = callsPerFn(compileOk(twinsSrc).ir!);
    for (const name of ["fillFast", "fillSlow"]) {
      const calls = perFn.get(name)!;
      assert.equal(calls.filter((n) => n.includes("set_unchecked")).length, 5, `${name}: 4 group clones + 1 tail`);
      assert.equal(calls.filter((n) => n.includes("rho_array_push")).length, 0, `${name}: no push survives the two rewrites`);
    }
  });

  it("the unrolled presized fill is exact at the group edges: a multiple of four (no tail) and fewer than one group (empty group, tail only) (hole: the group/tail boundary at the composition — the twins ran n=37 only; class c)", async () => {
    const src = `fn fill(n: i32) -> i64 {
  let mut a: Array[i32] = Array.new();
  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < n {
    state = state * 1664525 + 1013904223;
    let u = state >> 16 & 255;
    a.push(u * (i + 1));
    i += 1;
  }
  let mut s: i64 = 0;
  for v in a { s += v as i64; }
  s * 1000 + a.len() as i64
}
fn main() -> i32 { println("\${fill(8)} \${fill(3)} \${fill(0)}"); 0 }
`;
    assert.equal(fired(src), true, "the fill pre-sizes");
    // The i32 ring model of the checksum: (byte * (i+1)) summed, times 1000,
    // plus the exact length.
    const checksum = (n: number): number => {
      let state = 123456789 | 0;
      let sum = 0;
      const len = Math.max(0, n);
      for (let i = 0; i < len; i++) {
        state = (Math.imul(state, 1664525) + 1013904223) | 0;
        const u = ((state >> 16) & 255) * (i + 1);
        sum += u;
      }
      return sum * 1000 + len;
    };
    const out = await runMain(src);
    assert.equal(out.trim(), `${checksum(8)} ${checksum(3)} ${checksum(0)}`);
  });
});

describe("presize: the slice view's length as the bound", () => {
  it("keeps its pushes on `while i < s.len()` — the view's len word stays untied (the slice residue)", async () => {
    // The legacy pass materialized the view's len word before the
    // allocation and pre-sized with it; under the substrate the view's
    // len word is the slice residue (the facts layer's length tie does
    // not reach the view word at this spelling), so the pre-size pass
    // refuses and the fill keeps its pushes. The run answers exactly.
    const src = `fn main() -> i32 {
  let mut src: Array[i32] = Array.new();
  let mut k = 0;
  while k < 32 { src.push(k); k += 1; }
  let s = src[8..24];
  let mut out: Array[i32] = Array.new();
  let mut i = 0;
  while i < s.len() {
    out.push(i * i);
    i += 1;
  }
  let mut sum = 0;
  for v in out { sum += v; }
  sum
}
`;
    assert.equal(fired(src), false, "the view-bound fill keeps its pushes (the residue)");
    // sum of i*i for i in 0..16 = 1240
    const { value, live } = await (async () => {
      const result = compileOk(src);
      const instance = await instantiateRho(result.wasm!.slice(), () => {});
      return {
        value: (instance.exports["main"] as () => number)(),
        live: (instance.exports["__rho_live_objects"] as () => number)(),
      };
    })();
    assert.equal(value, 1240);
    assert.equal(live, 0);
  });

  it("the f64 twin over the view-bound fill keeps its pushes (the residue) and stays bit-exact", async () => {
    // The same slice residue as the i32 twin above; the run answers
    // exactly and leak-free.
    const src = `fn main() -> i32 {
  let mut src: Array[i32] = Array.new();
  let mut k = 0;
  while k < 24 { src.push(k); k += 1; }
  let s = src[4..20];
  let mut out: Array[f64] = Array.new();
  let mut i = 0;
  while i < s.len() {
    out.push(0.5 * (i as f64));
    i += 1;
  }
  let mut acc = 0.0;
  for v in out { acc += v; }
  if acc == 60.0 { return out.len(); }
  return -1;
}
`;
    assert.equal(fired(src), false, "the view-bound fill keeps its pushes (the residue)");
    const result = compileOk(src);
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    assert.equal((instance.exports["main"] as () => number)(), 16);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("refuses when the view's words move inside the region (a rebind is a moving bound)", async () => {
    // The rebind spells through a second root delivered by a helper: a
    // same-root re-slice is refused by the move law itself, and a slice
    // expression over an outer binding refuses inside a loop (the loop
    // rule), so the moving-bound shape that presize must refuse is the
    // helper's view of another array landing in the binding.
    const src = `fn pick(a: Slice[i32], b: Slice[i32], t: i32) -> Slice[i32] {
  if t == 0 { a } else { b }
}
fn main() -> i32 {
  let mut src: Array[i32] = Array.new();
  let mut k = 0;
  while k < 32 { src.push(k); k += 1; }
  let mut other: Array[i32] = Array.new();
  let mut g = 0;
  while g < 8 { other.push(g); g += 1; }
  let v2 = other[0..8];
  let mut s = src[8..24];
  let mut out: Array[i32] = Array.new();
  let mut i = 0;
  while i < s.len() {
    out.push(i);
    if i == 4 {
      s = pick(s, v2, 1);
    }
    i += 1;
  }
  return out.len();
}
`;
    assert.equal(fired(src), false, "a view whose words move inside the body keeps its pushes");
  });

  it("refuses when a second view replaces the bound's source between the allocation and the loop", async () => {
    // The span-write law: the bound's ROOT must be stable from the hoisted
    // read to the loop's exit; a rebind in the span (between the allocation
    // and the while) makes the capacity argument disagree with the
    // condition's reads. The rebind spells through a second root — a
    // same-root re-slice is refused by the move law itself.
    const src = `fn main() -> i32 {
  let mut src: Array[i32] = Array.new();
  let mut k = 0;
  while k < 32 { src.push(k); k += 1; }
  let mut other: Array[i32] = Array.new();
  let mut g = 0;
  while g < 8 { other.push(g); g += 1; }
  let mut s = src[8..24];
  let mut out: Array[i32] = Array.new();
  s = other[0..8];
  let mut i = 0;
  while i < s.len() {
    out.push(i);
    i += 1;
  }
  return out.len();
}
`;
    assert.equal(fired(src), false, "a bound rooted at a view rebound inside the span keeps its pushes");
  });
});
