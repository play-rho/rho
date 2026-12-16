import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, lowerModule } from "../src/index.js";
import { isHeapLocal, instrConsumes } from "../src/ir.js";
const prim = (name, wasm) => ({
    kind: "prim",
    name,
    wasm,
    heap: false,
});
const I32 = prim("i32", "i32");
const I64 = prim("i64", "i64");
const STRING = prim("string", "i32");
/**
 * `instrConsumes` is the ownership predicate IR-level reasoning leans on
 * (borrow checks in probes, RC reasoning in tooling): it answers whether an
 * instruction takes ownership of an operand slot. These tests pin the answer
 * for every instruction family, including the two documented exceptions (a
 * call's borrowed receiver and an optional operand).
 */
describe("ir: instrConsumes ownership predicate", () => {
    const cases = [
        [{ k: "binop", dst: 1, op: "add", wasm: "i32", lhs: 2, rhs: 3 }, 2, true, "binop consumes lhs"],
        [{ k: "binop", dst: 1, op: "add", wasm: "i32", lhs: 2, rhs: 3 }, 3, true, "binop consumes rhs"],
        [{ k: "binop", dst: 1, op: "add", wasm: "i32", lhs: 2, rhs: 3 }, 9, false, "binop ignores others"],
        [{ k: "unop", dst: 1, op: "neg", wasm: "i32", src: 2 }, 2, true, "unop consumes src"],
        [{ k: "convert", dst: 1, src: 2, from: I32, to: I64 }, 2, true, "convert consumes src"],
        [{ k: "call", func: "f", args: [2, 3] }, 2, true, "call consumes first arg"],
        [{ k: "call", func: "f", args: [2, 3] }, 3, true, "call consumes second arg"],
        [
            { k: "call", func: "f", args: [2, 3], borrowRecv: true },
            2,
            false,
            "a borrowed receiver is not consumed",
        ],
        [
            { k: "call", func: "f", args: [2, 3], borrowRecv: true },
            3,
            true,
            "a borrowed call still consumes later args",
        ],
        [{ k: "storeLocal", dst: 4, src: 2, wasm: "i32" }, 2, true, "storeLocal consumes src"],
        [{ k: "declareLocal", local: 4 }, 9, false, "declareLocal without init consumes nothing"],
        [{ k: "declareLocal", local: 4, init: 2 }, 2, true, "declareLocal consumes its init"],
        [
            { k: "allocStruct", dst: 1, typeId: 3, size: 8, fields: [{ offset: 0, src: 2, wasm: "i32" }] },
            2,
            true,
            "allocStruct consumes field values",
        ],
        [
            {
                k: "allocEnum",
                dst: 1,
                typeId: 3,
                size: 8,
                variantTag: 0,
                payloads: [{ slot: 0, offset: 4, src: 2, wasm: "i32" }],
            },
            2,
            true,
            "allocEnum consumes payloads",
        ],
        [
            {
                k: "allocClosure",
                dst: 1,
                typeId: 3,
                size: 16,
                fnSlot: 0,
                captures: [{ offset: 8, src: 2, wasm: "i32" }],
            },
            2,
            true,
            "allocClosure consumes captures",
        ],
        [
            { k: "callIndirect", dst: 1, callee: 2, slot: 5, args: [3], paramWasm: ["i32"], retWasm: "i32" },
            2,
            true,
            "callIndirect consumes its callee",
        ],
        [
            { k: "callIndirect", dst: 1, callee: 2, slot: 5, args: [3], paramWasm: ["i32"], retWasm: "i32" },
            3,
            true,
            "callIndirect consumes its args",
        ],
        [{ k: "return", src: 2 }, 2, true, "return consumes its value"],
        [{ k: "return" }, 2, false, "a unit return consumes nothing"],
        [{ k: "if", cond: 2, then: [], else: [] }, 2, true, "if consumes its condition"],
        [{ k: "while", condInstrs: [], cond: 2, body: [] }, 2, true, "while consumes its condition"],
        [{ k: "dup", dst: 1, src: 2 }, 2, false, "dup copies without consuming"],
        [{ k: "drop", local: 2 }, 2, false, "drop takes a local, not an operand"],
        [{ k: "loadStaticString", dst: 1, dataOffset: 0, len: 3 }, 2, false, "static string loads own dst"],
    ];
    it("answers per instruction family exactly as the RC pass treats ownership", () => {
        for (const [instr, operand, expected, why] of cases) {
            assert.equal(instrConsumes(instr, operand), expected, `${why} (${instr.k})`);
        }
    });
    it("isHeapLocal reads the local's heap flag", () => {
        const heap = {
            index: 0,
            name: "s",
            type: STRING,
            wasm: "i32",
            heap: true,
            isParam: false,
            isTemp: false,
        };
        const plain = { ...heap, heap: false };
        assert.equal(isHeapLocal(heap), true);
        assert.equal(isHeapLocal(plain), false);
    });
    it("classifies the locals of a lowered module consistently with their types", () => {
        const res = check('fn main() -> i32 { let s = "x"; return s.len(); }');
        assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
        const ir = lowerModule(res);
        const stringLocal = ir.funcs[0].locals.find((l) => !l.isParam);
        assert.ok(stringLocal, "expected the string local");
        assert.equal(isHeapLocal(stringLocal), true, "a string local lives on the heap");
    });
});
//# sourceMappingURL=ir.test.js.map