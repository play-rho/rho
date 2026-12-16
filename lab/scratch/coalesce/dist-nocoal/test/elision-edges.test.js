import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
/**
 * Bounds-check elision edges the main suite never walks: a proven counting
 * loop whose body contains a NESTED `while` (the elision walk must descend
 * the inner loop's condition and body through its `while` arm), and the
 * write-count refusal (a length local written twice must never carry the
 * proof). Names are inspected in the IR the pass actually rewrites.
 */
/** Every runtime call name in the function, through nesting. */
function callsOf(fn) {
    const out = [];
    const walk = (instrs) => {
        for (const instr of instrs) {
            if (instr.k === "call")
                out.push(instr.func);
            else if (instr.k === "if") {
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
    return out;
}
async function runMain(source) {
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => `${d.code}: ${d.message}`)));
    const instance = await instantiateRho(result.wasm.slice(), () => { });
    const value = instance.exports["main"]();
    const liveObjects = instance.exports["__rho_live_objects"]();
    return { value, liveObjects };
}
describe("bounds-check elision edges", () => {
    it("a proven loop with a nested scalar while still elides, through the while arm", async () => {
        const src = `
      fn main() -> i32 {
        let a: Array[i32] = array_new();
        a.push(10);
        a.push(20);
        a.push(30);
        let mut sum = 0;
        for i in 0..a.len() {
          let mut j = 0;
          while j < 2 {
            sum += a.get(i);
            j += 1;
          }
        }
        sum
      }
    `;
        const result = compile(src);
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
        const names = callsOf(result.ir.funcs.find((fn) => fn.name === "main"));
        assert.ok(names.includes("rho_array_get_unchecked_b"), `get elided: ${names.join(",")}`);
        assert.ok(!names.includes("rho_array_get") && !names.includes("rho_array_get_b"), "no checked get left");
        // The nested loop must not have broken the proof: the values are exact.
        const { value, liveObjects } = await runMain(src);
        assert.equal(value, 120); // (10 + 20 + 30) * 2
        assert.equal(liveObjects, 0);
    });
    it("a length local written twice never carries the proof", async () => {
        const src = `
      fn main() -> i32 {
        let a: Array[i32] = array_new();
        a.push(7);
        a.push(8);
        let mut n = a.len();
        let mut sum = 0;
        for i in 0..n {
          sum += a.get(i);
        }
        n = 0;
        sum
      }
    `;
        const result = compile(src);
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
        const names = callsOf(result.ir.funcs.find((fn) => fn.name === "main"));
        // The second write to `n` breaks the write-once rule, so the access
        // keeps its bounds check even though the loop shape otherwise matches.
        assert.ok(!names.some((c) => c.includes("_unchecked")), `nothing elided: ${names.join(",")}`);
        const { value, liveObjects } = await runMain(src);
        assert.equal(value, 15);
        assert.equal(liveObjects, 0);
    });
    it("a length local written once before the loop still carries the proof", async () => {
        const src = `
      fn main() -> i32 {
        let a: Array[i32] = array_new();
        a.push(7);
        a.push(8);
        let n = a.len();
        let mut sum = 0;
        for i in 0..n {
          sum += a.get(i);
        }
        sum
      }
    `;
        const result = compile(src);
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
        const names = callsOf(result.ir.funcs.find((fn) => fn.name === "main"));
        assert.ok(names.includes("rho_array_get_unchecked_b"), `get elided: ${names.join(",")}`);
        const { value } = await runMain(src);
        assert.equal(value, 15);
    });
});
//# sourceMappingURL=elision-edges.test.js.map