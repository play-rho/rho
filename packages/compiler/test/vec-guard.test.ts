import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrInstr, IrModule, VectorizeRemark } from "../src/index.js";

/**
 * The checked-wrapper spellings under the structured-SSA vectorizer (the
 * pipeline's one vectorizer step; a function whose conversion bails keeps
 * its original body — the fallback retirement left no second walk).
 *
 * What changed with the substrate, and what this file now pins. The
 * legacy pass scanned the loop's straight-line prefix for early-return
 * length guards and, when the discharge law could read one (`len(Y) >=
 * end` spelled `<`, mirrored `>`, or `!=`), replaced the min-bound
 * prelude's conjunct for that receiver — the remark named the count
 * (`guardsDischarged`) and every unreadable guard refused the loop
 * (`guard is not a length proof`). The substrate walk carries neither:
 * the scanned stretch reads the loop's own block, an early-return `if`
 * sits before it and is simply not scanned, and the range law emits its
 * per-receiver hoisted conjunct unconditionally — the legacy build chase
 * and the stretch-guard discharge were optimizations of that law
 * (conjuncts a proof made unnecessary), and the conjunct is emitted
 * instead (`spec/internals/optimization-ir.md`, the vectorizer slice;
 * the fired shapes are the same, the main condition carries more terms).
 * So the wrapper spellings below all FIRE; the remark carries no
 * discharge count (the field is `undefined`, asserted here so the
 * retirement is pinned, not silent), the prelude carries the conjunct
 * reads beside the guards' own reads, and the guard text is dead weight
 * the recognizer never reads.
 *
 * The laws pinned beside the firing pins:
 * - trap parity: the guard still runs whole before the loop — a too-short
 *   output takes the refusal path with nothing written, under both builds;
 * - the two-arm bit-identity law: every fired shape answers the same
 *   printed bytes with SIMD on and off, one representative per width
 *   family (f64, f32, i32), plus the odd sizes that exercise the scalar
 *   tail;
 * - the off-tier build stays byte-identical: a loop the law still refuses
 *   (`bounds` — a call between the length read and the loop's own
 *   condition) compiles to exactly the `features: []` control's bytes;
 * - a data-dependent guard in the stretch (the divisor scan) still
 *   answers whole: the scan loop itself refuses with `body shape`, the
 *   clean loop behind it fires, and the scan's answer gates the fired
 *   loop's execution exactly as the scalar spelling does.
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

function simdNames(ir: IrModule): string[] {
  const out: string[] = [];
  const walk = (instrs: IrInstr[]): void => {
    for (const ins of instrs) {
      if (ins.k === "call" && ins.func.startsWith("rho_simd_")) out.push(ins.func);
      else if (ins.k === "if") {
        walk(ins.then);
        walk(ins.else);
      } else if (ins.k === "while") {
        walk(ins.condInstrs);
        walk(ins.body);
      } else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  for (const f of ir.funcs) walk(f.body);
  return out;
}

function remarksOf(source: string, opts?: Parameters<typeof compile>[1]): VectorizeRemark[] {
  const r = compileOk(source, { vectorizeReport: true, ...opts });
  return r.vectorizeReport?.remarks ?? [];
}

function remarkFor(remarks: VectorizeRemark[], fn: string): VectorizeRemark {
  const found = remarks.filter((m) => m.fn === fn);
  assert.ok(found.length > 0, `no remark for ${fn}: ${JSON.stringify(remarks)}`);
  return found[0]!;
}

/** Count of len calls in one function's body (the reads a min-bound prelude adds). */
function lenCallsInFn(ir: IrModule, fnName: string): number {
  let n = 0;
  const walk = (instrs: IrInstr[]): void => {
    for (const ins of instrs) {
      if (ins.k === "call" && /^rho_(array|bytes)_len(_unchecked)?(_b)?$/.test(ins.func)) n += 1;
      else if (ins.k === "if") {
        walk(ins.then);
        walk(ins.else);
      } else if (ins.k === "while") {
        walk(ins.condInstrs);
        walk(ins.body);
      } else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  const f = ir.funcs.find((fn) => fn.name === fnName);
  if (f !== undefined) walk(f.body);
  return n;
}

/** Every `and` binop in one function (the min-bound conjunct chain's glue). */
function andsInFn(ir: IrModule, fnName: string): number {
  let n = 0;
  const walk = (instrs: IrInstr[]): void => {
    for (const ins of instrs) {
      if (ins.k === "binop" && ins.op === "and" && ins.wasm === "i32") n += 1;
      else if (ins.k === "if") {
        walk(ins.then);
        walk(ins.else);
      } else if (ins.k === "while") {
        walk(ins.condInstrs);
        walk(ins.body);
      } else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  const f = ir.funcs.find((fn) => fn.name === fnName);
  if (f !== undefined) walk(f.body);
  return n;
}

/** Compile, run main(), assert zero leaks, return the printed bytes. */
async function runMain(source: string, opts?: Parameters<typeof compile>[1]): Promise<string> {
  const result = compileOk(source, opts);
  let printed = "";
  const instance = await instantiateRho(result.wasm!.slice(), (t) => {
    printed += t;
  });
  (instance.exports["main"] as () => void)();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  assert.equal(live, 0, "the run must be leak-free");
  return printed;
}

// -- the checked-wrapper spellings (the shapes the library kernels lower to) --

describe("vec-guard: the wrapper spellings fire", () => {
  /** The merged wrapper: the library's checked-wrapper-over-bare-core
   * architecture after the inliner splices the core in — the guards and
   * the loop in one body. */
  const mergedWrapper = `fn axpyInto(mut out: Array[f64], alpha: f64, x: Array[f64], y: Array[f64]) -> bool {
  let n = x.len();
  if y.len() != n {
    return false;
  }
  if out.len() < n {
    return false;
  }
  let n2 = x.len();
  let mut i = 0;
  while i < n2 {
    out[i] = alpha * x[i] + y[i];
    i += 1;
  }
  true
}
fn main() -> i32 { 0 }`;

  it("the merged checked wrapper fires: the guards stay unread, the conjuncts and the one-time chain are emitted", () => {
    const rem = remarkFor(remarksOf(mergedWrapper), "axpyInto");
    assert.equal(rem.vectorized, true, `the merged wrapper's loop fires: ${JSON.stringify(rem)}`);
    // The discharge retired with the legacy scan: the remark carries no
    // discharge count, and the range law's per-receiver conjunct is
    // emitted instead (spec/internals/optimization-ir.md, the vectorizer
    // slice). Pinning the absence keeps the retirement reviewed, not
    // silent.
    assert.equal(rem.guardsDischarged, undefined, "the discharge field is retired");
    const r = compileOk(mergedWrapper);
    // Nine len reads: the wrapper's own four (`n`, both guard conditions,
    // `n2`), the bounds pass's one-time chain for the two non-tied
    // receivers (y and out — the loop bound `n2` is x's snapshot, and the
    // whole-window law spells each other receiver's check once against
    // that tie), the range law's hoisted read per widened receiver (y,
    // out) and the scalar tail's bound re-read. Four `and`s: the main
    // condition carries the widened conjuncts the legacy guards used to
    // replace, and the chain's decision carries its own.
    assert.equal(lenCallsInFn(r.ir!, "axpyInto"), 9, "the guards' own reads stay; the chain's and the conjunct reads join them");
    assert.equal(andsInFn(r.ir!, "axpyInto"), 4, "the main condition carries the widened conjuncts; the chain carries its decision");
    assert.ok(simdNames(r.ir!).length > 0);
  });

  it("the wrapper-over-core call graph fires the same way (the inliner's merge)", async () => {
    const src = `fn axpyCore(mut out: Array[f64], alpha: f64, x: Array[f64], y: Array[f64]) {
  let n = x.len();
  let mut i = 0;
  while i < n {
    out[i] = alpha * x[i] + y[i];
    i += 1;
  }
}
fn axpyInto(mut out: Array[f64], alpha: f64, x: Array[f64], y: Array[f64]) -> bool {
  let n = x.len();
  if y.len() != n {
    return false;
  }
  if out.len() < n {
    return false;
  }
  axpyCore(out, alpha, x, y);
  true
}
fn main() -> i32 {
  let x: Array[f64] = Array.new(64, 1.5);
  let y: Array[f64] = Array.new(64, 2.0);
  let mut z: Array[f64] = Array.new(64, 0.0);
  axpyInto(z, 1.25, x, y);
  println("\${z[7]}");
  0
}`;
    const rem = remarkFor(remarksOf(src), "axpyInto");
    assert.equal(rem.vectorized, true, `the merged wrapper fires: ${JSON.stringify(rem)}`);
    assert.equal(rem.guardsDischarged, undefined, "the discharge field is retired");
    const printed = await runMain(src);
    assert.equal(printed, "3.875\n");
  });

  it("the guard-plus-loop helper (the naive-checked spelling) fires", () => {
    const src = `fn axpy(mut z: Array[f64], x: Array[f64], y: Array[f64]) -> bool {
  let n = x.len();
  if y.len() != n {
    return false;
  }
  if z.len() < n {
    return false;
  }
  let mut i = 0;
  while i < n {
    z[i] = 1.25 * x[i] + y[i];
    i += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "axpy");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.guardsDischarged, undefined, "the discharge field is retired");
    assert.ok(simdNames(compileOk(src).ir!).length > 0);
  });

  it("the f32 twin fires (width 4)", () => {
    const src = `fn scaleInto(mut out: Array[f32], src: Array[f32], k: f32) -> bool {
  let n = src.len();
  if out.len() < n {
    return false;
  }
  let mut i = 0;
  while i < n {
    out[i] = src[i] * k;
    i += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "scaleInto");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.guardsDischarged, undefined, "the discharge field is retired");
    assert.equal(rem.width, 4);
    assert.ok(rem.family!.startsWith("f32x4"), `family: ${rem.family}`);
  });

  it("the i32 twin fires (width 4)", () => {
    const src = `fn addInto(mut out: Array[i32], a: Array[i32], b: Array[i32]) -> bool {
  let n = a.len();
  if b.len() != n {
    return false;
  }
  if out.len() < n {
    return false;
  }
  let mut i = 0;
  while i < n {
    out[i] = a[i] + b[i];
    i += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "addInto");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.guardsDischarged, undefined, "the discharge field is retired");
    assert.ok(rem.family!.startsWith("i32x4"), `family: ${rem.family}`);
  });

  it("the mirrored `end > len(Y)` spelling fires under the emitted conjunct", () => {
    // The body rides a COMPUTED step (`* 2.0`): the pure element copy this
    // guard once rode is the bulk-copy rewrite's shape now (bulkcopy.ts's
    // word-slot law takes it before the vectorizer sees the loop — the
    // word-copy pins live in bulkcopy-words.test.ts), so the guard law
    // pins on the computed twin.
    const src = `fn copyInto(mut dst: Array[f64], src: Array[f64]) -> bool {
  let n = src.len();
  if n > dst.len() {
    return false;
  }
  let mut i = 0;
  while i < n {
    dst[i] = src[i] * 2.0;
    i += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "copyInto");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.guardsDischarged, undefined, "the discharge field is retired");
    assert.equal(simdNames(compileOk(src).ir!).length > 0, true, "the computed twin rides the window walk");
  });

  it("a hoisted guard length (`let m = y.len()`) fires", () => {
    const src = `fn zip(mut z: Array[f32], a: Array[f32], y: Array[f32]) -> bool {
  let n = a.len();
  let m = y.len();
  if m != n {
    return false;
  }
  let mut i = 0;
  while i < n {
    z[i] = a[i] + y[i];
    i += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "zip");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.guardsDischarged, undefined, "the discharge field is retired");
  });

  it("a guard against a second len read of the bound's own receiver fires", () => {
    // The wrapper spells `let n = x.len()` where the loop bound is another
    // read of x — the guard compares against the value, not the slot.
    const src = `fn zip(mut z: Array[f32], a: Array[f32], y: Array[f32]) -> bool {
  let n = a.len();
  if y.len() != a.len() {
    return false;
  }
  let mut i = 0;
  while i < n {
    z[i] = a[i] + y[i];
    i += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "zip");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.guardsDischarged, undefined, "the discharge field is retired");
  });

  it("an enum-building exit arm (the library's Err path) discharges", () => {
    const src = `enum Err {
  TooSmall(i32, i32),
}
fn scaleInto(mut out: Array[f64], src: Array[f64], k: f64) -> Result[unit, Err] {
  let n = src.len();
  if out.len() < n {
    return Err(Err.TooSmall(n, out.len()));
  }
  let mut i = 0;
  while i < n {
    out[i] = src[i] * k;
    i += 1;
  }
  Ok(())
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "scaleInto");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.guardsDischarged, undefined, "the discharge field is retired");
  });
});

// -- the unread guards: shapes the legacy scan refused, the substrate fires --

describe("vec-guard: the unread guards fire with their conjuncts", () => {
  it("an `n == 0` empty check is not scanned: the loop fires", () => {
    // The legacy scan read every early-return `if` in the stretch and
    // refused the loop when the condition proved no length (`guard is not
    // a length proof`). The substrate's scan reads the loop's own block —
    // the guard sits before it, is never read, and the range law's
    // conjunct carries the safety instead. The body rides a COMPUTED step
    // (`+ 1.0`): the pure element copy is the bulk-copy rewrite's shape
    // now (bulkcopy.ts's word-slot law takes it before the vectorizer —
    // the word-copy pins live in bulkcopy-words.test.ts).
    const src = `fn head(mut out: Array[f32], a: Array[f32]) -> bool {
  let n = a.len();
  if n == 0 {
    return false;
  }
  let mut i = 0;
  while i < n {
    out[i] = a[i] + 1.0;
    i += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "head");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.guardsDischarged, undefined, "the discharge field is retired");
    assert.ok(simdNames(compileOk(src).ir!).length > 0);
  });

  it("the mirrored `len(Y) > end` polarity fires: the conjunct carries the safety", () => {
    // The legacy refusal named the polarity useless for a discharge; the
    // substrate never reads the guard, so the loop fires with y's own
    // `i + step <= len(Y)` conjunct — the main mask cuts where y runs
    // short and the scalar tail hands the rest to the checked accesses.
    const src = `fn bad(mut out: Array[f32], a: Array[f32], y: Array[f32]) -> bool {
  let n = a.len();
  if y.len() > n {
    return false;
  }
  let mut i = 0;
  while i < n {
    out[i] = a[i] + y[i];
    i += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "bad");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.guardsDischarged, undefined, "the discharge field is retired");
  });

  it("`eq` and `le` prove nothing the trip count can use", () => {
    const eq = `fn eqG(mut out: Array[f32], a: Array[f32], y: Array[f32]) -> bool {
  let n = a.len();
  if y.len() == n {
    return false;
  }
  let mut i = 0;
  while i < n {
    out[i] = a[i] + y[i];
    i += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    assert.equal(remarkFor(remarksOf(eq), "eqG").vectorized, true);
    assert.equal(remarkFor(remarksOf(eq), "eqG").guardsDischarged, undefined, "the discharge field is retired");
    const le = `fn leG(mut out: Array[f32], a: Array[f32], y: Array[f32]) -> bool {
  let n = a.len();
  if y.len() <= n {
    return false;
  }
  let mut i = 0;
  while i < n {
    out[i] = a[i] + y[i];
    i += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    assert.equal(remarkFor(remarksOf(le), "leG").vectorized, true);
  });

  it("a data-dependent guard in the stretch (a divisor scan): the scan refuses, the clean loop behind it fires, the answer still gates", async () => {
    // The scan loop refuses at its own body (the nested if names `body
    // shape`); the clean add loop behind it fires — the scan's
    // data-dependent guard sits before that loop's block and is not part
    // of its scanned stretch. The runtime twin proves the guard still
    // answers whole: a zero in b returns false with the output untouched,
    // and only the all-nonzero run reaches the fired loop.
    const src = `fn guardedAdd(mut out: Array[i32], a: Array[i32], b: Array[i32]) -> bool {
  let n = a.len();
  let mut j = 0;
  while j < n {
    if b[j] == 0 {
      return false;
    }
    j += 1;
  }
  let mut i = 0;
  while i < n {
    out[i] = a[i] + b[i];
    i += 1;
  }
  true
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(8, 3);
  let mut hit: Array[i32] = Array.new(8, 2);
  hit.set(4, 0);
  let mut clean: Array[i32] = Array.new(8, 0);
  if guardedAdd(clean, a, hit) {
    println("clean ran");
  } else {
    println("clean refused \${clean[4]}");
  }
  let mut ok: Array[i32] = Array.new(8, 0);
  if guardedAdd(ok, a, Array.new(8, 2)) {
    println("ran \${ok[4]}");
  } else {
    println("refused");
  }
  0
}`;
    const remarks = remarksOf(src);
    const reasons = remarks.filter((m) => m.fn === "guardedAdd").map((m) => m.reason);
    assert.ok(reasons.includes("body shape"), `the scan loop's own refusal: ${JSON.stringify(reasons)}`);
    assert.ok(simdNames(compileOk(src).ir!).length > 0, "the clean loop behind the guard fires");
    const printed = await runMain(src);
    assert.equal(printed, "clean refused 0\nran 5\n");
  });

  it("a guard whose exit arm writes a candidate slot fires: the loop reads the pre-guard binding", async () => {
    // The legacy discharge refused this shape (`bounds`): a candidate's
    // word rebinding in the guard's exit arm broke the scanned-stretch
    // stability the fact needed. The substrate never reads the guard, so
    // there is no stability question — the loop's receiver is the
    // pre-guard binding (the 64-cell buffer), the exit arm's rebinding
    // only ever happens on the path that returns before the loop.
    const src = `fn rebindy(x: Array[f32]) -> i32 {
  let n = x.len();
  let mut buf: Array[f32] = Array.new(64, 0.0);
  if x.len() != n {
    buf = Array.new(1, 0.0);
    return 1;
  }
  let mut i = 0;
  while i < n {
    buf[i] = x[i] + 1.0;
    i += 1;
  }
  buf[3] as i32
}
fn main() -> i32 {
  let x: Array[f32] = Array.new(8, 8.0);
  println("\${rebindy(x)}");
  0
}`;
    const rem = remarkFor(remarksOf(src), "rebindy");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.guardsDischarged, undefined, "the discharge field is retired");
    const printed = await runMain(src);
    assert.equal(printed, "9\n");
  });

  it("the refused build stays byte-identical to the off-tier control", () => {
    // A loop the law still refuses — here `bounds`, the call-free-region
    // law (a call between the length read and the loop's own condition
    // voids the length's stability) — keeps the whole module off the
    // SIMD tier: no rho_simd_* call joins the IR and the bytes equal the
    // `features: []` control's exactly.
    const src = `fn noisy(a: Array[f32]) -> f32 {
  let n = a.len();
  print("x");
  let mut acc: f32 = 0.0;
  let mut i = 0;
  while i < n {
    acc += a[i];
    i += 1;
  }
  acc
}
fn main() -> i32 { noisy(Array.new(4, 1.0)); print("\\n"); 0 }`;
    const refused = compileOk(src);
    const control = compileOk(src, { build: { features: [] } });
    assert.deepEqual(refused.wasm, control.wasm, "the refused build's bytes equal the off-tier control's");
    assert.equal(simdNames(refused.ir!).length, 0);
    const remarks = remarksOf(src);
    const reasons = remarks.filter((m) => m.fn === "noisy").map((m) => m.reason);
    assert.ok(reasons.includes("bounds"), `the call-free-region refusal: ${JSON.stringify(reasons)}`);
  });
});

// -- exactness: the admitted shapes answer their scalar twins -----------------

describe("vec-guard: the admitted shapes stay exact", () => {
  /** The checked wrapper shape over one width family, driven over the odd
   * sizes (every one exercises the scalar tail) and one big size. */
  const sweepOf = (ty: "f64" | "f32" | "i32", zero: string, av: string, bv: string, ret: string): string =>
    `fn addInto(mut out: Array[${ty}], a: Array[${ty}], b: Array[${ty}]) -> bool {
  let n = a.len();
  if b.len() != n {
    return false;
  }
  if out.len() < n {
    return false;
  }
  let mut i = 0;
  while i < n {
    out[i] = a[i] + b[i];
    i += 1;
  }
  true
}
fn driver(n: i32) -> i32 {
  let a: Array[${ty}] = Array.new(n, ${av});
  let b: Array[${ty}] = Array.new(n, ${bv});
  let mut out: Array[${ty}] = Array.new(n, ${zero});
  if !addInto(out, a, b) {
    return -1;
  }
  let mut acc: ${ty} = ${zero};
  let mut i = 0;
  while i < n {
    acc += out[i];
    i += 1;
  }
  ${ret}
}
fn main() -> i32 {
  let mut total: i32 = 0;
  let mut n = 1;
  while n <= 257 {
    total += driver(n);
    n += 1;
  }
  println("\${total} \${driver(1000)} \${driver(1)} \${driver(2)}");
  0
}`;

  it("the f64 wrapper answers the scalar twin for every size 1..257 and a big size", async () => {
    // every cell is 3.75; the driver's sum is 3.75 * n, truncated to i32 —
    // floor(15n/4) — exact in f32/f64 at every size here.
    let want = 0;
    for (let n = 1; n <= 257; n++) want += Math.floor((15 * n) / 4);
    const printed = await runMain(sweepOf("f64", "0.0", "1.5", "2.25", "acc as i32"));
    assert.equal(printed, `${want} 3750 3 7\n`);
  });

  it("the f32 wrapper answers the scalar twin for every size 1..257 and a big size", async () => {
    let want = 0;
    for (let n = 1; n <= 257; n++) want += Math.floor((15 * n) / 4);
    const printed = await runMain(sweepOf("f32", "0.0", "1.5", "2.25", "acc as i32"));
    assert.equal(printed, `${want} 3750 3 7\n`);
  });

  it("the i32 wrapper answers the scalar twin for every size 1..257 and a big size", async () => {
    let want = 0;
    for (let n = 1; n <= 257; n++) want += 8 * n;
    const printed = await runMain(sweepOf("i32", "0", "3", "5", "acc"));
    assert.equal(printed, `${want} 8000 8 16\n`);
  });

  it("the guard runs whole before the loop: a too-short output refuses with nothing written, under both builds", async () => {
    const src = `fn addInto(mut out: Array[f64], a: Array[f64], b: Array[f64]) -> bool {
  let n = a.len();
  if b.len() != n {
    return false;
  }
  if out.len() < n {
    return false;
  }
  let mut i = 0;
  while i < n {
    out[i] = a[i] + b[i];
    i += 1;
  }
  true
}
fn main() -> i32 {
  let a: Array[f64] = Array.new(64, 1.5);
  let b: Array[f64] = Array.new(64, 2.0);
  let mut out: Array[f64] = Array.new(8, 7.5);
  if !addInto(out, a, b) {
    println("refused \${out[7]}");
  } else {
    println("ran \${out[7]}");
  }
  0
}`;
    const on = await runMain(src);
    const off = await runMain(src, { build: { features: [] } });
    assert.equal(on, off, "the guard's answer is build-independent");
    assert.equal(on, "refused 7.5\n", "the too-short output refuses with every cell untouched");
  });

  it("two arms per width family: SIMD on and off print the same bytes", async () => {
    const arms = (
      ty: "f64" | "f32" | "i32",
      zero: string,
      av: string,
      bv: string,
    ): string => `fn addInto(mut out: Array[${ty}], a: Array[${ty}], b: Array[${ty}]) -> bool {
  let n = a.len();
  if b.len() != n {
    return false;
  }
  if out.len() < n {
    return false;
  }
  let mut i = 0;
  while i < n {
    out[i] = a[i] + b[i];
    i += 1;
  }
  true
}
fn main() -> i32 {
  let a: Array[${ty}] = Array.new(4096, ${av});
  let b: Array[${ty}] = Array.new(4096, ${bv});
  let mut out: Array[${ty}] = Array.new(4096, ${zero});
  let mut r = 0;
  let mut acc: ${ty} = ${zero};
  while r < 20 {
    if !addInto(out, a, b) {
      return 1;
    }
    acc += out[4095];
    r += 1;
  }
  println("\${acc}");
  0
}`;
    for (const [ty, zero, av, bv] of [
      ["f64", "0.0", "1.5", "2.25"],
      ["f32", "0.0", "1.5", "2.25"],
      ["i32", "0", "3", "5"],
    ] as const) {
      const on = await runMain(arms(ty, zero, av, bv));
      const off = await runMain(arms(ty, zero, av, bv), { build: { features: [] } });
      assert.equal(on, off, `${ty}: the two arms print the same bytes`);
    }
  });
});
