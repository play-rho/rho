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
    // four producers plus the return — nothing else survives (no loadLocal:
    // every copy renamed or was the step's own spelling). The structured-SSA
    // pipeline's legalized output carries no declareLocal instrs — the
    // substrate's homing declares the locals in its own spelling — so the
    // census's declare rows are gone; the surviving kinds are exact.
    assert.deepEqual(kindCounts(result.ir!, "main"), {
      const: 4,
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
    // nothing survives for coalesce here either (no loadLocal). The
    // structured-SSA spelling's step stores put three storeLocal rows here
    // where the old spelling kept two beside its declare rows; the no-copy
    // law is the count that matters.
    assert.deepEqual(kindCounts(result.ir!, "main"), {
      const: 5,
      while: 1,
      binop: 6,
      storeLocal: 3,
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
    const vetoed: IrModule = { structs: [], enums: [], funcs: [module(true)], stringPool: { bytes: new Uint8Array(0), entries: new Map() }, heapStart: 0 };
    coalesceTempLocals(vetoed);
    const body = vetoed.funcs[0]!.body;
    assert.equal(body.some((i) => i.k === "loadLocal"), true, "the copy survived the veto");
    const extract = body.find((i) => i.k === "simdExtractLane") as { src: number };
    assert.equal(extract.src, 1, "the SIMD read still names the copy, never the rewritten source");

    // The dominance twin: the same copy with NO rewrite between — the fold
    // renames the extract's read onto v and deletes the copy.
    const clean: IrModule = { structs: [], enums: [], funcs: [module(false)], stringPool: { bytes: new Uint8Array(0), entries: new Map() }, heapStart: 0 };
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

describe("coalesce: the depth-3 cascade and the loop-carried veto", () => {
  // The pass consumes IR directly, and the lowerer never spells a
  // copy-of-copy-of-producer chain beside a loop-carried write (its temps
  // sit adjacent to their readers), so the cascade's law is pinned at the
  // IR level, the way the v128 veto twin above is. The shape: producer `s`,
  // copy `t1 = s`, copy `t2 = t1` (the depth-3 chain), and a reader that
  // consumes `t2` TWICE on one instruction (`t2 + t2` — the occurrence
  // law the reads ledger lives by; a boolean rename would half-count the
  // pair and keep a dead copy). The veto query is the snapshot's binary
  // search ("is the source written anywhere inside this subtree?"), and the
  // write it must find sits inside a `while` body — the loop-carried chain —
  // invisible to the scan's flat writer check.

  const i32Local = (index: number, isTemp: boolean): IrLocal => ({
    index,
    type: { kind: "prim", name: "i32", wasm: "i32", heap: false },
    wasm: "i32",
    heap: false,
    isParam: false,
    isTemp,
  });
  // 0: s the producer (a temp only the copies read), 1: t1, 2: t2, 3: c the
  // loop counter, 4: d the reader's slot, 5.. the condition/step temps.
  const locals = (): IrLocal[] => Array.from({ length: 11 }, (_, i) => i32Local(i, i === 1 || i === 2));
  const body = (withLoopCarriedWrite: boolean): IrInstr[] => [
    ...(withLoopCarriedWrite ? [{ k: "const", dst: 3, wasm: "i32", value: 0 }] : []),
    { k: "const", dst: 0, wasm: "i32", value: 7 }, // s = 7 (the producer's seed)
    { k: "loadLocal", dst: 1, src: 0, wasm: "i32" }, // t1 = s (the first copy)
    { k: "loadLocal", dst: 2, src: 1, wasm: "i32" }, // t2 = t1 (fed by the copy)
    ...(withLoopCarriedWrite
      ? [
          {
            k: "while",
            condInstrs: [
              { k: "const", dst: 6, wasm: "i32", value: 3 },
              { k: "binop", dst: 5, op: "lt", wasm: "i32", lhs: 3, rhs: 6 },
            ],
            cond: 5,
            body: [
              { k: "const", dst: 8, wasm: "i32", value: 1 },
              { k: "binop", dst: 7, op: "add", wasm: "i32", lhs: 0, rhs: 8 }, // s + 1
              { k: "storeLocal", dst: 0, src: 7, wasm: "i32" }, // s = s + 1 (the subtree write)
              { k: "const", dst: 10, wasm: "i32", value: 1 },
              { k: "binop", dst: 9, op: "add", wasm: "i32", lhs: 3, rhs: 10 }, // c + 1
              { k: "storeLocal", dst: 3, src: 9, wasm: "i32" }, // c = c + 1
            ],
          },
        ]
      : []),
    { k: "binop", dst: 4, op: "add", wasm: "i32", lhs: 2, rhs: 2 }, // d = t2 + t2 (two occurrences)
    { k: "return", src: 4 },
  ] as IrInstr[];
  const moduleOf = (withLoopCarriedWrite: boolean): IrModule => ({
    structs: [],
    enums: [],
    funcs: [
      {
        name: "cascade",
        params: [],
        locals: locals(),
        retType: { kind: "prim", name: "i32", wasm: "i32", heap: false },
        wasmRet: "i32",
        body: body(withLoopCarriedWrite),
      },
    ],
    stringPool: { bytes: new Uint8Array(0), entries: new Map() },
    heapStart: 0,
  });

  it("a copy fed by a copy fed by a rewritten producer cascades fully: every read lands on the producer, occurrences included", () => {
    const clean = moduleOf(false);
    coalesceTempLocals(clean);
    noDanglingReads(clean);
    const out = clean.funcs[0]!.body;
    assert.equal(out.some((i) => i.k === "loadLocal"), false, "both copies of the chain folded");
    assert.deepEqual(
      out.map((i) => i.k),
      ["const", "binop", "return"],
      "the chain collapses to its producer, the reader and the return",
    );
    const add = out.find((i) => i.k === "binop") as { lhs: number; rhs: number };
    assert.equal(add.lhs, 0, "the first occurrence renamed onto the producer");
    assert.equal(add.rhs, 0, "the second occurrence renamed too: the ledger counted both");
  });

  it("a loop-carried write inside the while's subtree vetoes exactly where the source turns loop-carried: the chain folds above it, the shadowed link keeps its copy", () => {
    // The producer turns loop-carried: its write sits inside the while's
    // body, invisible to the scan's flat writer check — only the subtree
    // query (the snapshot's binary search) can answer "written inside". The
    // cascade folds every link whose own source stays flat: t2's source is
    // t1, written nowhere, so t2's post-loop readers rename onto t1 ACROSS
    // the loop and t2 splices. t1's source is s — and THAT query's binary
    // search finds the body's storeLocal, so the scan vetoes at the loop
    // and t1 keeps its slot, spelled from the producer's seed as it was,
    // with the post-loop reader naming it. A pass that renamed past the
    // veto strands the reader on the loop's FINAL s (three iterations lift
    // 7 to 10, so 20) where the copy law says the seed's copy (14).
    const vetoed = moduleOf(true);
    coalesceTempLocals(vetoed);
    noDanglingReads(vetoed);
    const out = vetoed.funcs[0]!.body;
    const copies = out.filter((i) => i.k === "loadLocal");
    assert.equal(copies.length, 1, `exactly the vetoed link survives: ${JSON.stringify(out.map((i) => i.k))}`);
    const kept = copies[0] as { dst: number; src: number };
    assert.equal(kept.dst, 1, "the surviving copy is t1 — the link whose source goes loop-carried");
    assert.equal(kept.src, 0, "the surviving link keeps its spelled feed from the producer; t2's readers folded onto it across the loop");
    const add = out.find((i) => i.k === "binop" && (i as { dst: number }).dst === 4) as { lhs: number; rhs: number };
    assert.equal(add.lhs, 1, "the post-loop reader renamed onto the flat link (t1), never past the veto onto s");
    assert.equal(add.rhs, 1, "both occurrences renamed together");
    // The loop-carried chain itself is untouched: the while still writes s
    // once per iteration.
    const loop = out.find((i) => i.k === "while") as { body: IrInstr[] };
    assert.equal(
      loop.body.some((i) => i.k === "storeLocal" && (i as { dst: number }).dst === 0),
      true,
      "the producer's loop-carried write survives",
    );
  });

  it("a loop-carried chain through the real pipeline answers exactly", async () => {
    // The source-level twin: a loop-carried producer feeding the repeated
    // operand shapes the lowerer spills into copies, run through the whole
    // pipeline — the renames must move no value.
    const value = await runMain(`fn main() -> i32 {
  let mut s = 7;
  let mut i = 0;
  while i < 4 {
    s = s * 2 + i;
    i += 1;
  }
  let a = s * 2;
  let b = a + s * 2;
  a + b + s
}`);
    // s = ((((7*2+0)*2+1)*2+2)*2+3) = 123; a = 246; b = 492; 246+492+123 = 861.
    assert.equal(value, 861);
  });
});
