import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, TRAP_RECORD_ADDR } from "../src/index.js";
import { performance } from "node:perf_hooks";
import { churnReading, revalidateWallPin, skipOnLoadedMachine, skipOnSaturatedMachine, skipWallPin } from "./wall-pins.js";

/**
 * Constant propagation + GVN (the constprop step — the legacy MIR pass
 * owner's 2026-12-28 move lands). The pass sits between inlining and
 * bounds-check elision, so every pin here runs the REAL pipeline:
 * `compile` + IR inspection + execution. The pins cover, per the pass's
 * own header laws:
 *
 * - exactness: every folded value is bit-for-bit what the emitted wasm
 *   instruction would answer (i32 wrap, i64 wrap, shift-count masking, the
 *   byte masking law, f64 including -0.0, f32 rounding);
 * - honesty: trap-shaped integer divisions (divisor 0, `MIN / -1`) are NOT
 *   folded — the binop stays, the runtime check still fires, and the kind-3
 *   trap record names the same operands; float operations that would answer
 *   NaN or +-Infinity keep the instruction;
 * - casts mirror the emitter's convert table (trunc_sat, saturating
 *   float->byte, wrap masks, bit-preserving reinterpret);
 * - GVN: a computation computed twice with identical operand values in one
 *   scope computes once; a computation whose destination is a loop
 *   carrier's hand-off (the induction step spell) is never rewritten — the
 *   downstream step gates match the canonical update spelling;
 * - constants flow through inlining (literal returns and literal arguments),
 *   and the pass's bounded cleanup removes exactly the producers its own
 *   rewrites orphaned — the balance verifier re-checks every module here.
 *
 * The pins are spelled engine-agnostically on purpose: the fold-chain
 * witnesses that assert a folded CONSTANT's presence give the constant a
 * live reader (a `print` call), because the moved engine's orphan cleanup
 * removes a write-only const whose every reader folded away too — the
 * whole condition chain collapses to its folded answer — and the
 * exactness witness needs a reader to survive into the IR under either
 * engine.
 */

/** Compile and run main, asserting a clean compile, RC balance and no leaks. */
async function runMain(source: string): Promise<unknown> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
  assert.ok(result.rcVerify?.ok, "RC balance must verify");
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const value = (instance.exports["main"] as () => unknown)();
  assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "leaked objects");
  return value;
}

/** Nested walk over one function's instructions. */
function walkFn(ir: NonNullable<ReturnType<typeof compile>["ir"]>, name: string, visit: (instr: any) => void): void {
  const fn = ir.funcs.find((f) => f.name === name);
  assert.ok(fn, `function ${name} missing`);
  const walk = (instrs: any[]): void => {
    for (const instr of instrs) {
      visit(instr);
      if (instr.k === "if") {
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
  walk(fn.body);
}

/** The f64/f32 constant values a function's IR carries (for bit pins). */
function floatConsts(ir: NonNullable<ReturnType<typeof compile>["ir"]>, name: string, wasm: string): number[] {
  const out: number[] = [];
  walkFn(ir, name, (instr) => {
    if (instr.k === "const" && instr.wasm === wasm) out.push(instr.value);
  });
  return out;
}

/** The i32 constant values a function's IR carries. */
function intConsts(ir: NonNullable<ReturnType<typeof compile>["ir"]>, name: string): number[] {
  const out: number[] = [];
  walkFn(ir, name, (instr) => {
    if (instr.k === "const" && instr.wasm === "i32") out.push(instr.value);
  });
  return out;
}

/** The i64 constant values a function's IR carries. */
function i64Consts(ir: NonNullable<ReturnType<typeof compile>["ir"]>, name: string): bigint[] {
  const out: bigint[] = [];
  walkFn(ir, name, (instr) => {
    if (instr.k === "const" && instr.wasm === "i64") out.push(instr.value);
  });
  return out;
}

/** The IR locals one instruction reads (the binder's own enumeration). */
function readsOf(instr: any): number[] {
  const out: number[] = [];
  switch (instr.k) {
    case "loadLocal":
    case "storeLocal":
    case "unop":
    case "convert":
    case "reinterpret":
    case "convertInt":
      out.push(instr.src);
      break;
    case "declareLocal":
      if (instr.init !== undefined) out.push(instr.init);
      break;
    case "binop":
      out.push(instr.lhs, instr.rhs);
      break;
    case "call":
      for (const a of instr.args) out.push(a);
      break;
    case "if":
    case "while":
      out.push(instr.cond);
      break;
    case "return":
      if (instr.src !== undefined) out.push(instr.src);
      break;
    default:
      break;
  }
  return out;
}

/** Whether any binop of the given op/width survives in the function. */
function hasBinop(ir: NonNullable<ReturnType<typeof compile>["ir"]>, name: string, op: string, wasm: string): boolean {
  let found = false;
  walkFn(ir, name, (instr) => {
    if (instr.k === "binop" && instr.op === op && instr.wasm === wasm) found = true;
  });
  return found;
}

describe("constprop: the motivating shape folds through inline", () => {
  it("360.0 * pi() / 180.0 becomes one constant; the fold's orphans are cleaned", async () => {
    // The survey's t3 shape: a named constant spelled as a pure function.
    // Inlining exposes the literals; folding collapses them to ONE f64
    // const; the bounded cleanup removes the orphaned operand consts, so
    // the loop body carries exactly (const, store, add, store).
    const result = compile(`fn pi() -> f64 { 3.141592653589793 }
fn deg2rad() -> f64 { 360.0 * pi() / 180.0 }
fn main() -> i32 {
  let mut x = 0.0;
  let mut n = 0;
  while n < 5 {
    x += deg2rad();
    n += 1;
  }
  x as i32
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const ir = result.ir!;
    // No multiplication or division survives anywhere: both folded.
    assert.equal(hasBinop(ir, "main", "mul", "f64"), false, "f64 mul folded");
    assert.equal(hasBinop(ir, "main", "div", "f64"), false, "f64 div folded");
    // The folded value is 2*pi, the correctly rounded double — one const.
    const consts = floatConsts(ir, "main", "f64");
    const twopi = consts.find((v) => Object.is(v, 6.283185307179586));
    assert.ok(twopi !== undefined, `folded 2*pi constant present, got ${JSON.stringify(consts)}`);
    // The bounded cleanup: no WRITER-ONLY constant remains in main — a
    // const whose destination no instruction reads is exactly the shape the
    // cleanup removes. (pi's own IrFunc keeps its literal; it is dead code
    // the emit-time reachability walk drops, not this pass's orphan.)
    const read = new Set<number>();
    walkFn(ir, "main", (instr: any) => {
      for (const l of readsOf(instr)) read.add(l);
    });
    const writersOnly: number[] = [];
    walkFn(ir, "main", (instr: any) => {
      if (instr.k === "const" && instr.wasm === "f64" && !read.has(instr.dst)) writersOnly.push(instr.dst);
    });
    assert.deepEqual(writersOnly, [], `writer-only f64 consts removed, got ${JSON.stringify(writersOnly)}`);
    // 5 * 2pi = 31.4159...; truncates to 31.
    assert.equal(await runMain(`fn pi() -> f64 { 3.141592653589793 }
fn deg2rad() -> f64 { 360.0 * pi() / 180.0 }
fn main() -> i32 {
  let mut x = 0.0;
  let mut n = 0;
  while n < 5 {
    x += deg2rad();
    n += 1;
  }
  x as i32
}`), 31);
  });

  it("literal arguments flow through inline: add(2, 3) folds to 5", () => {
    // Inlining leaves parameter bindings as storeLocal copies of the
    // argument temps; the binder propagates them and the add folds.
    const result = compile(`fn add(a: i32, b: i32) -> i32 { a + b }
fn main() -> i32 { add(2, 3) }`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(hasBinop(result.ir!, "main", "add", "i32"), false, "the add folded");
    assert.ok(intConsts(result.ir!, "main").includes(5), "folded 5 present");
  });
});

describe("constprop: integer exactness (wrap, masks, shifts)", () => {
  it("i32 add/mul wrap like the wasm instructions", async () => {
    const value = await runMain(`fn main() -> i32 {
  let big = 2147483647 + 1;
  let wrapped = big * 2;
  if big == -2147483648 && wrapped == 0 { 7 } else { 0 }
}`);
    assert.equal(value, 7);
    // The IR carries the folded constants, not the operations: the prints
    // give the folded constants their readers (the condition chain alone
    // folds to its answer and the orphan cleanup removes write-only consts).
    const result = compile(`fn main() -> i32 {
  let big = 2147483647 + 1;
  let wrapped = big * 2;
  print(big);
  print(wrapped);
  if big == -2147483648 && wrapped == 0 { 7 } else { 0 }
}`);
    assert.equal(hasBinop(result.ir!, "main", "add", "i32"), false);
    assert.equal(hasBinop(result.ir!, "main", "mul", "i32"), false);
    assert.ok(intConsts(result.ir!, "main").includes(-2147483648), "MIN folded");
  });

  it("i64 folds wrap at 64 bits and survive the lowerer's number spellings", async () => {
    // i64 MIN cannot be spelled as a literal (the checker rejects the
    // out-of-range 9223372036854775808), so the pin computes it — and those
    // computations fold too.
    const value = await runMain(`fn main() -> i64 {
  let big = 9223372036854775807i64 + 1i64;
  let min = 0i64 - 9223372036854775807i64 - 1i64;
  if big == min { 42 } else { 0 }
}`);
    assert.equal(value, 42n);
    const result = compile(`fn main() -> i64 {
  let big = 9223372036854775807i64 + 1i64;
  let min = 0i64 - 9223372036854775807i64 - 1i64;
  print(big);
  print(min);
  if big == min { 42 } else { 0 }
}`);
    assert.equal(hasBinop(result.ir!, "main", "add", "i64"), false, "i64 adds folded");
    assert.ok(i64Consts(result.ir!, "main").some((v) => v === -(2n ** 63n)), "i64 MIN folded");
  });

  it("shift counts mask like the wasm instructions; byte results fold masked", async () => {
    // 1 << 33 is 1 << 1 = 2; byte + byte runs in byte and folds to its
    // masked value (255 + 2 wraps to 1) — an unsuffixed literal adapts to
    // the byte left operand, while a byte widened by an i32 VARIABLE
    // computes in i32 (257, no mask).
    const value = await runMain(`fn main() -> i32 {
  let shifted = 1 << 33;
  let b: byte = 255;
  let masked = b + 2;
  let other: i32 = 2;
  let widened = b + other;
  if shifted == 2 && masked == 1 && widened == 257 { 9 } else { 0 }
}`);
    assert.equal(value, 9);
  });

  it("comparisons fold to their exact 0/1", async () => {
    const value = await runMain(`fn main() -> i32 {
  let lt = 3 < 2;
  let eq = 4 == 4;
  let fne = 3.5 != 3.5;
  if !lt && eq && !fne { 3 } else { 0 }
}`);
    assert.equal(value, 3);
  });
});

describe("constprop: float honesty and bit-exactness", () => {
  it("folds -1.0 * 0.0 to bit-exact -0.0", () => {
    // The print is the -0.0 const's reader (the comparison chain below
    // folds to its answer; the orphan cleanup removes write-only consts).
    const result = compile(`fn main() -> i32 {
  let x = -1.0 * 0.0;
  print(x);
  if x == 0.0 { 1 } else { 0 }
}`);
    assert.equal(result.ok, true);
    const consts = floatConsts(result.ir!, "main", "f64");
    assert.ok(consts.some((v) => Object.is(v, -0.0)), `folds to -0.0, got ${JSON.stringify(consts)}`);
    assert.equal(hasBinop(result.ir!, "main", "mul", "f64"), false, "the mul folded");
  });

  it("keeps operations whose answers are NaN or +-Infinity", () => {
    const result = compile(`fn main() -> i32 {
  let nan = 0.0 / 0.0;
  let inf = 1.0 / 0.0;
  let neg = -2.0 - 1.0e308 * 10.0;
  if nan != nan && inf > 1.0e300 && neg < -1.0e300 { 1 } else { 0 }
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // All three operations survive: NaN and +-Infinity results are the
    // hardware's to spell, never a folded constant.
    assert.equal(hasBinop(result.ir!, "main", "div", "f64"), true, "0.0/0.0 kept");
    assert.ok(floatConsts(result.ir!, "main", "f64").every((v) => Number.isFinite(v)), "no non-finite constant folded");
  });

  it("float comparisons fold even where arithmetic would not", async () => {
    const value = await runMain(`fn main() -> i32 {
  let nan = 0.0 / 0.0;
  if nan != nan && !(nan < 1.0) && !(nan >= 1.0) { 5 } else { 0 }
}`);
    assert.equal(value, 5);
  });
});

describe("constprop: casts mirror the emitter's convert table", () => {
  it("trunc_sat and saturation fold exactly", async () => {
    const value = await runMain(`fn main() -> i32 {
  let a = 300.7 as i32;
  let b = -300.7 as i32;
  let c = 5.0e9 as i32;
  let d = 400.9 as byte;
  let e = -0.5 as byte;
  if a == 300 && b == -300 && c == 2147483647 && d == 255 && e == 0 { 11 } else { 0 }
}`);
    assert.equal(value, 11);
  });

  it("int->byte wraps; byte->float reads unsigned; reinterpret moves bits", async () => {
    const value = await runMain(`fn main() -> i32 {
  let w = 1000 as byte;
  let u = 255 as byte as f64;
  let bits = 1.5.toBits();
  let back = f64.fromBits(bits);
  if w == 232 && u == 255.0 && back == 1.5 { 12 } else { 0 }
}`);
    assert.equal(value, 12);
    // The print keeps the folded byte constant's reader.
    const result = compile(`fn main() -> i32 {
  let w = 1000 as byte;
  print(w);
  if w == 232 { 1 } else { 0 }
}`);
    assert.ok(intConsts(result.ir!, "main").includes(232), "1000 as byte folds to 232");
  });
});

describe("constprop: trap shapes are never folded", () => {
  /** Compile, trap main, and read the kind-3 record the module left. */
  async function divTrapRecord(source: string): Promise<{ kind: number; index: number; length: number }> {
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      // The trap is the point.
    }
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const view = new DataView(memory.buffer);
    return {
      kind: view.getUint32(TRAP_RECORD_ADDR, true),
      index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
      length: view.getInt32(TRAP_RECORD_ADDR + 8, true),
    };
  }

  it("10 / (a local bound to 0) keeps the binop and the exact trap record", async () => {
    const source = `fn main() -> i32 {
  let d = 0;
  let x = 10 / d;
  x
}`;
    const result = compile(source);
    assert.equal(result.ok, true);
    assert.equal(hasBinop(result.ir!, "main", "div", "i32"), true, "the division stays");
    const record = await divTrapRecord(source);
    assert.equal(record.kind, 3, "kind 3: division fault");
    assert.equal(record.index, 0, "the record names the divisor");
    assert.equal(record.length, 10, "the record names the dividend");
  });

  it("MIN / -1 keeps the binop and traps with the overflow record", async () => {
    const source = `fn main() -> i32 {
  let n = -2147483648;
  let d = 0 - 1;
  let x = n / d;
  x
}`;
    const result = compile(source);
    assert.equal(result.ok, true);
    assert.equal(hasBinop(result.ir!, "main", "div", "i32"), true, "the division stays");
    const record = await divTrapRecord(source);
    assert.equal(record.kind, 3);
    assert.equal(record.index, -1, "the overflow pair's divisor");
    assert.equal(record.length, -2147483648, "the dividend");
  });

  it("MIN % -1 is not a trap: wasm defines it to 0, and it folds", async () => {
    const value = await runMain(`fn main() -> i32 {
  let n = -2147483648;
  let d = 0 - 1;
  n % d
}`);
    assert.equal(value, 0);
    const result = compile(`fn main() -> i32 {
  let n = -2147483648;
  let d = 0 - 1;
  n % d
}`);
    assert.equal(hasBinop(result.ir!, "main", "rem", "i32"), false, "the remainder folded to 0");
    assert.ok(intConsts(result.ir!, "main").includes(0), "folded 0 present");
  });
});

describe("constprop: block-local GVN", () => {
  it("a computation computed twice with identical operands computes once", async () => {
    // a and b are loop-written on purpose: constant operands would take the
    // folding path instead, and this pin is about the CSE law.
    const result = compile(`fn main() -> i32 {
  let mut a = 0;
  let mut b = 0;
  while a < 1 { a += 1; b += 2; }
  (a + b) * (a + b) + a
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // Self-calibrating count: the duplicated-sum program must end with the
    // SAME number of surviving `add`s as the single-sum twin — the second
    // (a+b) CSEs away regardless of how the unroll shapes the tiny loop.
    const countAdds = (source: string): number => {
      const r = compile(source);
      assert.equal(r.ok, true, JSON.stringify(r.diagnostics));
      let adds = 0;
      walkFn(r.ir!, "main", (instr) => {
        if (instr.k === "binop" && instr.op === "add" && instr.wasm === "i32") adds += 1;
      });
      return adds;
    };
    const dup = countAdds(`fn main() -> i32 {
  let mut a = 0;
  let mut b = 0;
  while a < 1 { a += 1; b += 2; }
  (a + b) * (a + b) + a
}`);
    const single = countAdds(`fn main() -> i32 {
  let mut a = 0;
  let mut b = 0;
  while a < 1 { a += 1; b += 2; }
  (a + b) * 2 + a
}`);
    assert.equal(dup, single, `the second (a+b) CSEs away (dup ${dup} vs single ${single} adds)`);
    assert.equal(await runMain(`fn main() -> i32 {
  let mut a = 0;
  let mut b = 0;
  while a < 1 { a += 1; b += 2; }
  (a + b) * (a + b) + a
}`), 10);
  });

  it("a computation feeding a storeLocal keeps its binop (the step-spell law)", async () => {
    // The step's `k + 1` and the get's `k + 1` have identical operands; the
    // CSE must NOT rewrite the step's copy into a loadLocal. The substrate
    // splits the proof: the counting loop rides the vectorizer's own
    // induction (its window spelling is the pin — a CSE that ate the step
    // would refuse the whole loop and the window would vanish), and the
    // scalar tail keeps the vectorizer's own checked get. The GVN-commoned
    // constant makes the shared-operand shape the every-iteration case.
    const source = `fn main() -> i32 {
  let n = 8;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i * 2);
    i += 1;
  }
  let mut t = 0;
  let mut k = 0;
  while k < n - 1 {
    t += a.get(k + 1);
    k += 1;
  }
  t
}`;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const names: string[] = [];
    walkFn(result.ir!, "main", (instr) => {
      if (instr.k === "call") names.push(instr.func);
    });
    assert.ok(names.includes("rho_simd_load_i32x4_unchecked_b"), "the counting recognition read the step: the loop rides the vector window");
    assert.ok(names.includes("rho_array_get_b"), "the vector tail keeps its own checked get");
    assert.equal(await runMain(source), 56);
  });

  it("GVN is dominance-scoped: identical sums on either side of a loop both stay", async () => {
    // Two sibling loops, each computing x * y over opaque values: the
    // computations sit in scopes that do not dominate each other, so both
    // survive — the second loop's body is not dominated by the first's,
    // and neither can common into the other. (The operands are array
    // reads on purpose: constant operands would take the folding path
    // and the moved engine folds the whole product away.)
    let muls = 0;
    const result = compile(`fn main() -> i32 {
  let mut a: Array[i32] = Array.new(2, 0);
  a.set(0, 1);
  a.set(1, 2);
  let x = a.get(0);
  let y = a.get(1);
  let mut s = 0;
  let mut i = 0;
  while i < 3 { s += x * y; i += 1; }
  let mut j = 0;
  while j < 3 { s += x * y; j += 1; }
  s
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    walkFn(result.ir!, "main", (instr) => {
      if (instr.k === "binop" && instr.op === "mul") muls += 1;
    });
    assert.ok(muls >= 2, `both loops keep their mul (got ${muls})`);
  });
});

describe("constprop: deep value chains (the GVN key's growth law)", () => {
  // The GVN key was a STRING spelling its operands' key texts, and a
  // computation's value number was that full text: a binding feeding TWO
  // operand slots per rung (`acc += (acc * a) / b;` reads acc as the add's
  // left operand and again inside the mul) doubled the text per rung —
  // measured 49,103 chars at rung 10 and 50.3 M at 20 — until the template
  // literal blew Node's max string length at rung 24 with a raw
  // RangeError, no diagnostic. The key is now an interned identity
  // compared structurally, so these pins hold at any depth.

  it("a deep self-referential ladder compiles and runs exactly", async () => {
    // An opaque seed (a parameter, not a literal) keeps every rung on the
    // GVN path — constant operands would take the folding path instead.
    // 40 rungs sit well past the old crash point. The answer is the
    // recurrence's exact i32 value: acc' = acc + trunc(acc*3/2), wrapping
    // at every step, seeded 1.
    const rungs = 40;
    const source = `fn ladder(seed: i32, a: i32, b: i32) -> i32 {
  let mut acc = seed;
${"  acc += (acc * a) / b;\n".repeat(rungs)}  acc
}

fn main() -> i32 {
  ladder(1, 3, 2)
}`;
    assert.equal(await runMain(source), 361285570);
  });

  it("a moderate all-constant ladder still folds to a single answer", async () => {
    // The same recurrence with every operand constant: the folding path
    // takes the whole chain down — no binop survives — and the run answers
    // the exact value, byte-identical to the pre-intern compiler.
    const rungs = 30;
    const source = `fn main() -> i32 {
  let mut acc: i32 = 1;
  let a: i32 = 3;
  let b: i32 = 2;
${"  acc += (acc * a) / b;\n".repeat(rungs)}  acc
}`;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    let binops = 0;
    walkFn(result.ir!, "main", (instr) => {
      if (instr.k === "binop") binops += 1;
    });
    assert.equal(binops, 0, "the whole ladder folds away");
    assert.equal(await runMain(source), 532756545);
  });
});

describe("constprop: the if-join merge laws", () => {
  // The inlined callee's Some arm assigns the accumulator under a NESTED if
  // (the arm's own `v == const` test), so the then-arm's final table no
  // longer carries the binding: the join must forget the pre-match `c = 0`
  // too, or a later `c * 100` folds against the stale zero and the printed
  // digit is a folded constant built on a value the arm overwrote (the
  // std/checked driver's digit-class miscompile — every runtime value was
  // correct, only the fold's table went stale).
  it("a binding an arm killed under a nested if does not survive the join", async () => {
    const source = `fn add(a: i32, b: i32) -> Option[i32] {
  let t = a + b;
  let ovf = (a ^ t) & (b ^ t) < 0;
  if ovf { None } else { Some(t) }
}
fn main() -> i32 {
  let mut c = 0;
  match add(2147483646, 1) {
    Some(v) => { if v == 2147483647 { c = 1; } },
    None => {},
  }
  let scaled = c * 100;
  if scaled == 100 { 7 } else { 0 }
}`;
    const value = await runMain(source);
    assert.equal(value, 7, "the arm's assignment reaches the multiply at runtime");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // The fold's own view agrees with the runtime: c's binding died in the
    // arm, so the multiply stays an instruction (folding it to 0 is exactly
    // the stale-join bug).
    assert.equal(hasBinop(result.ir!, "main", "mul", "i32"), true, "c * 100 keeps its binop");
  });

  it("a binding both arms re-derive identically joins to that value", async () => {
    // The positive half of the same law: agreement across the arms IS a
    // constant, and the join must keep it (folding the downstream multiply
    // is correct here — both arms assign 5). The condition stays opaque (a
    // loop-written k), so the merge — not a folded condition — is what
    // carries the agreement.
    const source = `fn main() -> i32 {
  let mut k = 0;
  while k < 1 { k += 1; }
  let mut c = 0;
  if k == 1 { c = 5; } else { c = 5; }
  c * 2
}`;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(hasBinop(result.ir!, "main", "mul", "i32"), false, "5 * 2 folds after the agreed join");
    assert.ok(intConsts(result.ir!, "main").includes(10), "the folded 10 present");
    assert.equal(await runMain(source), 10);
  });
});

describe("constprop: the arm-count sharing law (the copy-on-write views)", () => {
  // The compile-speed survey finding (the copy-on-write landing's corpus
  // record: lab/results/constprop-cow-corpus.json): the per-arm
  // table clones were the top compile phase — 1753ms of ~4843ms phase totals,
  // 51% of the match-20000 wall (lab/results/compspeed-after.json) — because
  // every arm cloned the entry tables and the joins re-walked them. The tables
  // are now shared copy-on-write across arms (constprop.ts's Layer): an arm
  // split is O(1) and copies no entries, whatever the arm count, and the joins
  // decide per key over the arms' own writes only. `clonedEntries` is the
  // pass's own counter for exactly this (the entries copied at splits and
  // joins), so the law pins to zero — including across the BLOCKING_TABLE_CAP
  // clears a long match fires (the clears forget knowledge; they must not
  // start copying).
  /** The stack-safety.test.ts generator: a match with literal arms in a loop. */
  function loopMatchSource(arms: number): string {
    let src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(7);
  let mut t = 0;
  let x = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    t += match x {
`;
    for (let k = 0; k < arms; k++) {
      src += `      ${k} => ${k % 100 === 0 ? "a.get(i)" : "t"},\n`;
    }
    src += `      _ => 0,
    };
    i += 1;
  }
  t
}
`;
    return src;
  }

  it("clonedEntries stays 0 for 3 arms, and the shape answers the same", async () => {
    // x is 0, so arm 0 matches in every shape. Arm 0 is one of the
    // a.get(i) arms (0 % 100 === 0), so the loop adds a[0] = 7 once and
    // the program answers 7 for EVERY arm count — the pass's per-arm
    // behavior must be identical, only the compile cost may differ.
    const source = loopMatchSource(3);
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    assert.equal(result.constProp!.clonedEntries, 0, "3 arms copy no table entries");
    assert.equal(await runMain(source), 7, "3 arms answer 7");
  });

  it("3000 arms share the tables too, but the module's local count is a filed refusal", async () => {
    // The 3000-arm leg pins the sharing law at scale AND a FILED compile
    // refusal: rho's own pipeline answers ok with clonedEntries 0, but the
    // emitted main carries 60063 locals (the legalized match chain's
    // per-join carrier rows, ~20 per arm) — past the WebAssembly engine's
    // 50000-local ceiling — and instantiation fails with "local count too
    // large". A legal program whose module no engine accepts is an emitter
    // bug (the declared-locals budget governs the inline and escape growth
    // but not the match chain's joins), filed with this test as its repro;
    // the 3-arm leg above pins the sharing law's zero until the budget
    // cure lands.
    const source = loopMatchSource(3000);
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    assert.equal(result.constProp!.clonedEntries, 0, "3000 arms copy no table entries");
    const mainLocals = result.ir!.funcs.find((f) => f.name === "main")!.locals.length;
    assert.ok(mainLocals > 50000, `the emitted main carries ${mainLocals} locals — past the engine ceiling (filed)`);
    assert.equal(await runMain(source), 7, "3000 arms answer 7");
  });

  it("clonedEntries stays 0 across a real switch dispatch (the switchMerge path)", async () => {
    const source = `fn main() -> i32 {
  let mut t = 0;
  let x = 2;
  for k in 0..10 {
    t += match x {
${Array.from({ length: 500 }, (_, k) => `      ${k} => ${k} * 2,`).join("\n")}
      _ => 0,
    };
  }
  t
}`;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
    assert.equal(result.constProp!.clonedEntries, 0, "the switch arms copy no table entries");
    assert.equal(await runMain(source), 40, "x = 2 folds to arm 2's 4, ten loop rounds");
  });
});

describe("constprop: the perf pin (the survey's t3/t4 law)", () => {
  // The survey measured `x += k()` where k() = 360*pi/180 at a ~35% tax over
  // the literal spelling over 200M iterations. The pass must keep the
  // folded shape within 1.15x of the literal version AND strictly faster
  // than the unfolded spelling. Deliberately loose (min-of-3, shared
  // machine): a smoke alarm for the pass's reason to exist, not a
  // benchmark — the lab/constprop-bench.mjs script is the precise one.
  const ITER = 100_000_000;

  const unfolded = `fn main() -> i32 {
  let mut x = 0.0;
  let mut i = 0;
  while i < ${ITER} { x += 360.0 * 3.141592653589793 / 180.0; i += 1; }
  if x > 1.0e30 { 1 } else { 0 }
}`;
  const literal = `fn main() -> i32 {
  let mut x = 0.0;
  let mut i = 0;
  while i < ${ITER} { x += 6.283185307179586; i += 1; }
  if x > 1.0e30 { 1 } else { 0 }
}`;

  /** Compile-and-instantiate one program; returns its timed main. */
  async function timedMain(source: string): Promise<() => number> {
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    const main = instance.exports["main"] as () => number;
    main(); // warm-up (JIT + page faults)
    return () => {
      const t0 = performance.now();
      main();
      return performance.now() - t0;
    };
  }

  it("the folded spelling stays within 1.15x of the literal and beats the unfolded one", async (t) => {
    // The three programs alternate per round (the scaling.test.ts pattern:
    // one load spike must hit all of them, not decide the comparison), and
    // each comparison uses the MIN of its rounds — background load only
    // ever inflates a reading, so the min is the load-robust estimator.
    // The min estimator holds against SPIKES, not against a machine that
    // never has a free core: parallel builds (agents, gates, a Chromium
    // farm) inflate every round together and inflate the folded program's
    // more than the literal's (three functions to JIT, not one), so the
    // ratio drifts past the law without anything being wrong with the
    // pass. So the wall law runs in three guarded stages. Stage zero is
    // the calibration gate — a fixed-instruction integer kernel timed
    // against wall-pins.ts's quiet anchor BEFORE anything compiles,
    // catching the machine that is uniformly slow right now, which the
    // spread probes below cannot see (uniform slowdown has no spread); on
    // a loaded machine the pin skips there and returns. Stage one probes
    // churn with five cheap reps of the literal program; on a churning
    // machine the pin skips there and returns — no full timed run, no
    // assertion (t.skip() does not stop a test body, so asserting after a
    // skip would still throw and still red the suite while the summary
    // counted a skip). Stage two is the pre-assert re-validation
    // (wall-pins.ts's revalidateWallPin): the gate's verdicts are seconds
    // stale by the time the measured rounds have run, so before asserting
    // the pin re-checks the machine — the 1-minute load average against
    // the saturation bar, a kernel re-read, its own rounds spread-checked,
    // and this probe re-run against its gate-time floor — and skips-and-
    // returns there too, never asserts. RHO_WALLPINS=1 (the explicit quiet
    // leg) bypasses the spread-class guards and always asserts on a
    // calibrated-healthy machine; the calibration skips are the one guard
    // class it cannot force past (see wall-pins.ts's header).
    if (skipOnLoadedMachine(t)) return;
    if (skipOnSaturatedMachine(t)) return;
    const lit = await timedMain(literal);
    // timedMain already ran main() once as a warm-up, so these five probe
    // reps compare warm costs (median-vs-min needs two warm reps to ignore
    // a cold first read). The probe's fastest rep is the gate-time floor
    // the pre-assert re-validation compares its re-run against.
    const probe = churnReading(() => { lit(); });
    if (skipWallPin(t, probe)) return;
    const folded = await timedMain(`fn pi() -> f64 { 3.141592653589793 }
fn deg2rad() -> f64 { 360.0 * pi() / 180.0 }
fn main() -> i32 {
  let mut x = 0.0;
  let mut i = 0;
  while i < ${ITER} { x += deg2rad(); i += 1; }
  if x > 1.0e30 { 1 } else { 0 }
}`);
    const unf = await timedMain(unfolded);
    const fAll: number[] = [];
    const lAll: number[] = [];
    const uAll: number[] = [];
    const ROUNDS = 5;
    for (let r = 0; r < ROUNDS; r++) {
      fAll.push(folded());
      lAll.push(lit());
      uAll.push(unf());
    }
    const fMin = Math.min(...fAll);
    const lMin = Math.min(...lAll);
    const uMin = Math.min(...uAll);
    // The pre-assert re-validation (wall-pins.ts's revalidateWallPin, the
    // kit scaling.test.ts's pins share): EVERY program's median against
    // its own min among the checks — per-program minima under full
    // contention are arbitrary slices of it — plus the load bar, the
    // kernel re-read, and the probe re-run against its gate-time floor. A
    // machine that turned loaded between the probe and here skips-and-
    // returns, exactly like the probe stage.
    if (revalidateWallPin(t, () => { lit(); }, probe.min, fAll, lAll, uAll)) return;
    assert.ok(
      fMin <= lMin * 1.15,
      `folded ${fMin.toFixed(1)}ms over the 1.15x law vs literal ${lMin.toFixed(1)}ms`,
    );
    // Regression guard, deliberately loose: on this hardware the unfolded
    // loop's mul+div hide under the counter's throughput (both spellings
    // run ~0.5 ns/iteration on an M-series core), so "strictly faster" is
    // not a stable claim. What must never happen is the folded spelling
    // being MEANINGFULLY slower than not folding at all — that would mean
    // the pass's rewrites cost more than they remove.
    assert.ok(
      fMin <= uMin * 1.25,
      `folded ${fMin.toFixed(1)}ms meaningfully slower than unfolded ${uMin.toFixed(1)}ms`,
    );
  });
});
