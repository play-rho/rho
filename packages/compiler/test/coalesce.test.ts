import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import { coalesceTempLocals } from "../src/coalesce.js";
import type { IrFunc, IrInstr, IrLocal, IrModule } from "../src/ir.js";

/**
 * Temp-local coalescing (coalesce.ts). The pass renames the dominated reads
 * of write-once `loadLocal` copies onto their sources and deletes the copy
 * when every read renamed. These tests pin the folded SHAPES — exact
 * instruction-kind counts in `main`'s body — because a regression in the
 * read enumeration (either switch) re-adds the copy pairs and shows up here
 * as surviving `loadLocal` instructions.
 *
 * The SIMD shapes are the load-bearing pins: `simdSplat` / `simdExtractLane`
 * read `src`, and `simdReplaceLane` reads `src` AND `value`, so both
 * switches must enumerate all three kinds. A pass that counted a read kind
 * it never renamed (or renamed a kind it never counted) could delete a copy
 * while a read survives — a read of a never-written local. The
 * `noDanglingReads` invariant below fails loudly on exactly that shape.
 */

/** Per-instruction-kind counts over one function's body, nested flow included. */
function kindCounts(ir: NonNullable<ReturnType<typeof compile>["ir"]>, funcName: string): Record<string, number> {
  const fn = ir.funcs.find((f) => f.name === funcName);
  assert.ok(fn, `function ${funcName} missing`);
  const counts: Record<string, number> = {};
  const walk = (instrs: any[]): void => {
    for (const instr of instrs) {
      counts[instr.k] = (counts[instr.k] ?? 0) + 1;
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
  return counts;
}

/**
 * The coalescing soundness invariant, per function: every local some
 * instruction reads is either a parameter or written somewhere in the same
 * function. A coalescing bug that deletes a copy while a read survives
 * (the miscompile the SIMD enumeration guards against) leaves exactly the
 * dangling read this check names.
 */
function noDanglingReads(ir: NonNullable<ReturnType<typeof compile>["ir"]>): void {
  for (const fn of ir.funcs) {
    // Local indices are per-function: the write/read sets reset per fn.
    const writes = new Set<number>();
    const reads = new Set<number>();
    const params = new Set(fn.params.map((p) => p.index));
    const walk = (instrs: any[]): void => {
      for (const instr of instrs) {
        switch (instr.k) {
          case "const":
          case "loadStaticString":
          case "loadLocal":
          case "storeLocal":
          case "dup":
          case "binop":
          case "unop":
          case "simdSplat":
          case "simdExtractLane":
          case "simdReplaceLane":
          case "convert":
          case "reinterpret":
          case "convertInt":
          case "enumTag":
          case "loadField":
          case "loadPayload":
          case "concatN":
          case "allocStruct":
          case "allocEnum":
          case "allocClosure":
          case "allocDyn":
            writes.add(instr.dst);
            break;
          case "declareLocal":
            writes.add(instr.local);
            break;
          case "call":
          case "callIndirect":
            if (instr.dst !== undefined) writes.add(instr.dst);
            break;
          default:
            break;
        }
        switch (instr.k) {
          case "loadLocal":
          case "storeLocal":
          case "unop":
          case "convert":
          case "reinterpret":
          case "convertInt":
          case "simdSplat":
          case "simdExtractLane":
            reads.add(instr.src);
            break;
          case "simdReplaceLane":
            reads.add(instr.src);
            reads.add(instr.value);
            break;
          case "declareLocal":
            if (instr.init !== undefined) reads.add(instr.init);
            break;
          case "binop":
            reads.add(instr.lhs);
            reads.add(instr.rhs);
            break;
          case "enumTag":
          case "loadField":
          case "loadPayload":
          case "drop":
          case "dropField":
            reads.add(instr.local);
            break;
          case "storeField":
            reads.add(instr.local);
            reads.add(instr.src);
            break;
          case "dupReg":
            reads.add(instr.reg);
            break;
          case "dup":
            reads.add(instr.src);
            break;
          case "call":
            for (const a of instr.args) reads.add(a);
            break;
          case "callIndirect":
            reads.add(instr.callee);
            reads.add(instr.slot);
            for (const a of instr.args) reads.add(a);
            break;
          case "if":
          case "while":
            reads.add(instr.cond);
            break;
          case "return":
            if (instr.src !== undefined) reads.add(instr.src);
            break;
          case "concatN":
            for (const p of instr.pieces) reads.add(p);
            break;
          case "allocStruct":
            for (const f of instr.fields) reads.add(f.src);
            break;
          case "allocEnum":
            for (const p of instr.payloads) reads.add(p.src);
            break;
          case "allocClosure":
            for (const c of instr.captures) reads.add(c.src);
            break;
          case "allocDyn":
            reads.add(instr.payload);
            break;
          default:
            break;
        }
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
    for (const r of reads) {
      assert.ok(
        writes.has(r) || params.has(r),
        `function ${fn.name}: local ${r} is read but never written (a deleted copy left a dangling read)`,
      );
    }
  }
}

async function runMain(source: string): Promise<unknown> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
  assert.ok(result.rcVerify?.ok, "RC balance must verify");
  noDanglingReads(result.ir!);
  const instance = await instantiateRho(result.wasm!.slice());
  const value = (instance.exports["main"] as () => unknown)();
  assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "leaked objects");
  return value;
}

describe("coalesce: the operand copies fold", () => {
  it("a straight-line expression keeps zero loadLocal copies", async () => {
    const value = await runMain(`fn main() -> i32 {
  let a = 6;
  let b = a * 7;
  b + a
}`);
    assert.equal(value, 48);
  });

  it("the scalar fold leaves const/declareLocal/binop/return exactly", () => {
    // `a` is loop-written on purpose: a constant `a` would hand the whole
    // expression to the constant-folding pass (constprop.ts, upstream of
    // coalesce in the pipeline) and leave this test nothing to rename.
    const result = compile(`fn main() -> i32 {
  let mut a = 0;
  while a < 1 { a += 1; }
  let b = a * 7;
  b + a
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // Every operand copy renamed onto its producer's dst: the counts are the
    // four producers/declarations plus the return — nothing else survives
    // (no loadLocal: every copy renamed or was the step's own spelling).
    assert.deepEqual(kindCounts(result.ir!, "main"), {
      const: 4,
      declareLocal: 2,
      while: 1,
      binop: 4,
      storeLocal: 1,
      return: 1,
    });
  });

  it("a producer chain ((a+b)*(a+b)) collapses to its producers", () => {
    // Opaque a/b (loop-written) keep both sums alive for coalesce: the
    // second sum is the constant-folding pass's CSE shape when the operands
    // are constants, and this test pins coalesce's own copy law instead.
    const result = compile(`fn main() -> i32 {
  let mut a = 0;
  let mut b = 0;
  while a < 1 { a += 1; b += 2; }
  (a + b) * (a + b) + a
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // The second (a+b) is gone: with identical opaque operands it is the
    // constant-folding pass's CSE copy upstream, and its orphaned operand
    // chains are what the folding pass's own bounded cleanup removes — so
    // nothing survives for coalesce here either (no loadLocal).
    assert.deepEqual(kindCounts(result.ir!, "main"), {
      const: 5,
      declareLocal: 2,
      while: 1,
      binop: 6,
      storeLocal: 2,
      return: 1,
    });
  });

  it("v128 operand copies fold for splat, extract and replace alike", async () => {
    const value = await runMain(`fn main() -> i32 {
  let mut xs: Array[f32] = Array.new();
  let mut i = 0;
  while i < 8 {
    xs.push((i + 1) as f32);
    i = i + 1;
  }
  let s = xs.loadF32x4(0).bits();
  let m = s.f32x4Mul(s);
  let one = 2.0f32.f32x4Splat();
  let a = m.f32x4Add(one);
  let k = (7).i32x4Splat().i32x4ReplaceLane(1, 9);
  (a.f32x4ExtractLane(0) + a.f32x4ExtractLane(3)) as i32 + k.i32x4ExtractLane(1)
}`);
    // s = [1,2,3,4]; m = s*s = [1,4,9,16]; a = m+2 = [3,6,11,18];
    // lanes 0+3 = 21; k = [7,9,7,7], lane 1 = 9 -> 30.
    assert.equal(value, 30);
  });

  it("the simd fold's exact shape: no loadLocal survives, all three kinds present", () => {
    const result = compile(`fn main() -> i32 {
  let mut xs: Array[f32] = Array.new();
  let mut i = 0;
  while i < 8 {
    xs.push((i + 1) as f32);
    i = i + 1;
  }
  let s = xs.loadF32x4(0).bits();
  let m = s.f32x4Mul(s);
  let one = 2.0f32.f32x4Splat();
  let a = m.f32x4Add(one);
  let k = (7).i32x4Splat().i32x4ReplaceLane(1, 9);
  (a.f32x4ExtractLane(0) + a.f32x4ExtractLane(3)) as i32 + k.i32x4ExtractLane(1)
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const counts = kindCounts(result.ir!, "main");
    // The load-bearing pin: every v128/scalar operand copy renamed onto its
    // producer's dst — a regression in either switch re-adds loadLocal here.
    assert.equal(counts.loadLocal, undefined, `loadLocal survived: ${JSON.stringify(counts)}`);
    assert.equal(counts.simdSplat, 2);
    assert.equal(counts.simdReplaceLane, 1);
    assert.equal(counts.simdExtractLane, 3);
  });

  it("the replace lane's VALUE operand is a counted, renamed read too", async () => {
    // The pinned shape above feeds replace a literal, so only `src` rode a
    // copy. Here the value side is a local as well: the enumeration must
    // count AND rename `value` (simdReplaceLane reads src AND value), or the
    // copy survives (perf rot) — or worse, the rename fires without the
    // count and a dangling read survives the deleted copy.
    const value = await runMain(`fn main() -> i32 {
  let nine = 9;
  let k = (7).i32x4Splat().i32x4ReplaceLane(1, nine);
  let lane = k.i32x4ExtractLane(1);
  let mut src = (2.0f32).f32x4Splat();
  let mut mul = 3.0f32;
  src = src.f32x4ReplaceLane(2, mul);
  (src.f32x4ExtractLane(2) * 10.0) as i32 + lane
}`);
    // k lane 1 = 9; src lane 2 = 3.0 -> 30; 9 + 30 = 39.
    assert.equal(value, 39);
    const result = compile(`fn main() -> i32 {
  let nine = 9;
  let k = (7).i32x4Splat().i32x4ReplaceLane(1, nine);
  let lane = k.i32x4ExtractLane(1);
  let mut src = (2.0f32).f32x4Splat();
  let mut mul = 3.0f32;
  src = src.f32x4ReplaceLane(2, mul);
  (src.f32x4ExtractLane(2) * 10.0) as i32 + lane
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    noDanglingReads(result.ir!);
    const counts = kindCounts(result.ir!, "main");
    // Both replace calls folded their value-side copies (and the f32x4 splat
    // and extract folded their src sides): no loadLocal may survive.
    assert.equal(counts.loadLocal, undefined, `loadLocal survived: ${JSON.stringify(counts)}`);
    assert.equal(counts.simdReplaceLane, 2);
  });

  it("a v128 copy past a rewrite of its source keeps the copy (the veto law)", () => {
    // The lowerer never spells this shape (a temp's reader sits
    // adjacent to its writer, and rho has no statement forms inside
    // expressions), so the law is pinned at the IR level, the way the pass
    // consumes it: a temp copy `t = v`, then a write to `v`, then a SIMD
    // read of `t`. The forward scan must stop at the rewrite and keep the
    // copy — a pass that renamed past the veto strands the extract on the
    // NEW value (3) where the copy law says the OLD one (1).
    const local = (index: number, wasm: "f32" | "v128", isTemp: boolean): IrLocal => ({
      index,
      type: { kind: "prim", name: wasm, wasm, heap: false },
      wasm,
      heap: false,
      isParam: false,
      isTemp,
    });
    const module = (withRewrite: boolean): IrFunc => ({
      name: "veto",
      params: [],
      locals: [local(0, "v128", false), local(1, "v128", true), local(2, "f32", false), local(3, "f32", false), local(4, "f32", false)],
      retType: { kind: "prim", name: "i32", wasm: "i32", heap: false },
      wasmRet: "i32",
      body: [
        { k: "const", dst: 3, wasm: "f32", value: 1 },
        { k: "simdSplat", dst: 0, src: 3, lanes: "f32x4" }, // v = 1.0 splat
        { k: "loadLocal", dst: 1, src: 0, wasm: "v128" }, // t = v (the copy)
        ...(withRewrite
          ? [
              { k: "const", dst: 4, wasm: "f32", value: 3 },
              { k: "simdSplat", dst: 0, src: 4, lanes: "f32x4" }, // v = 3.0 splat (the veto)
            ]
          : []),
        { k: "simdExtractLane", dst: 2, src: 1, lane: 0, lanes: "f32x4" }, // d = t[0]
      ] as IrInstr[],
    });
    const vetoed: IrModule = { structs: [], enums: [], funcs: [module(true)], stringPool: { bytes: [], entries: new Map() }, heapStart: 0 };
    coalesceTempLocals(vetoed);
    const body = vetoed.funcs[0]!.body;
    assert.equal(body.some((i) => i.k === "loadLocal"), true, "the copy survived the veto");
    const extract = body.find((i) => i.k === "simdExtractLane") as { src: number };
    assert.equal(extract.src, 1, "the SIMD read still names the copy, never the rewritten source");

    // The dominance twin: the same copy with NO rewrite between — the fold
    // renames the extract's read onto v and deletes the copy.
    const clean: IrModule = { structs: [], enums: [], funcs: [module(false)], stringPool: { bytes: [], entries: new Map() }, heapStart: 0 };
    coalesceTempLocals(clean);
    const foldedBody = clean.funcs[0]!.body;
    assert.equal(foldedBody.some((i) => i.k === "loadLocal"), false, "the fold deleted the copy");
    const foldedExtract = foldedBody.find((i) => i.k === "simdExtractLane") as { src: number };
    assert.equal(foldedExtract.src, 0, "the SIMD read renamed onto the source");
  });
});

describe("coalesce: the reads ledger tracks renames", () => {
  // A copy-of-copy chain with a SHARED middle reader: the GVN pass (upstream
  // in the pipeline) rewrites a repeated `k / 64` into a loadLocal copy, the
  // lowerer spills the first site's index into another copy, and the middle
  // local ends up read by the spill AND the store — two readers, where the
  // backward copy walk's earlier rename moved one onto it. The ledger must
  // follow, or the early exit splices the middle copy with the store's index
  // still naming it (the std/bitset clearRange corruption: the element store
  // wrote a dangling local). Every reader renames; the run answers exactly.
  it("a copy fed by another copy renames all of its readers", async () => {
    const source = `fn bump(mut w: Array[i64], k: i32) -> i32 {
  w.set(k / 64, w.get(k / 64) + 1i64);
  w.get(k / 64) as i32
}
fn main() -> i32 {
  let mut words: Array[i64] = Array.new();
  words.push(5i64);
  words.push(0i64);
  bump(words, 3)
}`;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    assert.equal((instance.exports["main"] as () => unknown)(), 6, "the store's index renamed with the get's");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "leaked objects");
  });
});
