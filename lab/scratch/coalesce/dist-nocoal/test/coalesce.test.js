import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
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
function kindCounts(ir, funcName) {
    const fn = ir.funcs.find((f) => f.name === funcName);
    assert.ok(fn, `function ${funcName} missing`);
    const counts = {};
    const walk = (instrs) => {
        for (const instr of instrs) {
            counts[instr.k] = (counts[instr.k] ?? 0) + 1;
            if (instr.k === "if") {
                walk(instr.then);
                walk(instr.else);
            }
            else if (instr.k === "while") {
                walk(instr.condInstrs);
                walk(instr.body);
            }
            else if (instr.k === "blockScope") {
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
function noDanglingReads(ir) {
    for (const fn of ir.funcs) {
        // Local indices are per-function: the write/read sets reset per fn.
        const writes = new Set();
        const reads = new Set();
        const params = new Set(fn.params.map((p) => p.index));
        const walk = (instrs) => {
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
                        if (instr.dst !== undefined)
                            writes.add(instr.dst);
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
                        if (instr.init !== undefined)
                            reads.add(instr.init);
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
                        for (const a of instr.args)
                            reads.add(a);
                        break;
                    case "callIndirect":
                        reads.add(instr.callee);
                        reads.add(instr.slot);
                        for (const a of instr.args)
                            reads.add(a);
                        break;
                    case "if":
                    case "while":
                        reads.add(instr.cond);
                        break;
                    case "return":
                        if (instr.src !== undefined)
                            reads.add(instr.src);
                        break;
                    case "concatN":
                        for (const p of instr.pieces)
                            reads.add(p);
                        break;
                    case "allocStruct":
                        for (const f of instr.fields)
                            reads.add(f.src);
                        break;
                    case "allocEnum":
                        for (const p of instr.payloads)
                            reads.add(p.src);
                        break;
                    case "allocClosure":
                        for (const c of instr.captures)
                            reads.add(c.src);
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
                }
                else if (instr.k === "while") {
                    walk(instr.condInstrs);
                    walk(instr.body);
                }
                else if (instr.k === "blockScope") {
                    walk(instr.body);
                }
            }
        };
        walk(fn.body);
        for (const r of reads) {
            assert.ok(writes.has(r) || params.has(r), `function ${fn.name}: local ${r} is read but never written (a deleted copy left a dangling read)`);
        }
    }
}
async function runMain(source) {
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    noDanglingReads(result.ir);
    const instance = await instantiateRho(result.wasm.slice());
    const value = instance.exports["main"]();
    assert.equal(instance.exports["__rho_live_objects"](), 0, "leaked objects");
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
        const result = compile(`fn main() -> i32 {
  let a = 6;
  let b = a * 7;
  b + a
}`);
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
        // Every operand copy renamed onto its producer's dst: the counts are the
        // four producers/declarations plus the return — nothing else survives.
        assert.deepEqual(kindCounts(result.ir, "main"), {
            const: 2,
            declareLocal: 2,
            binop: 2,
            return: 1,
        });
    });
    it("a producer chain ((a+b)*(a+b)) collapses to its producers", () => {
        const result = compile(`fn main() -> i32 {
  let a = 3;
  let b = 4;
  (a + b) * (a + b) + a
}`);
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
        assert.deepEqual(kindCounts(result.ir, "main"), {
            const: 2,
            declareLocal: 2,
            binop: 4,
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
  let s = xs.loadF32x4(0);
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
  let s = xs.loadF32x4(0);
  let m = s.f32x4Mul(s);
  let one = 2.0f32.f32x4Splat();
  let a = m.f32x4Add(one);
  let k = (7).i32x4Splat().i32x4ReplaceLane(1, 9);
  (a.f32x4ExtractLane(0) + a.f32x4ExtractLane(3)) as i32 + k.i32x4ExtractLane(1)
}`);
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
        const counts = kindCounts(result.ir, "main");
        // The load-bearing pin: every v128/scalar operand copy renamed onto its
        // producer's dst — a regression in either switch re-adds loadLocal here.
        assert.equal(counts.loadLocal, undefined, `loadLocal survived: ${JSON.stringify(counts)}`);
        assert.equal(counts.simdSplat, 2);
        assert.equal(counts.simdReplaceLane, 1);
        assert.equal(counts.simdExtractLane, 3);
    });
});
//# sourceMappingURL=coalesce.test.js.map