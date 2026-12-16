import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
/**
 * The bulk-fill rewrite's recognition edges (bulkfill.ts), the branches the
 * accidental coverage of the main suite never walks. The pass turns `fresh
 * array + counting push loop storing one constant` into one `memory.fill`
 * helper call; every test here pins WHICH side of that law a shape lands on
 * — the fill_new helper call appearing (or not) in the IR the pass actually
 * rewrote — and, where it fires, the run's exact value with zero leaks.
 *
 * The bound must ride a parameter: a literal bound's loop is unrolled before
 * this pass runs, and a local-bound `let n = 40;` written between the
 * allocation and the loop is the span write the recognition refuses (pinned
 * in the claimcheck opt/bulkfill-fires probe's twin).
 */
/** Every runtime call name in the module, through nesting. */
function callsOf(ir) {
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
    for (const fn of ir.funcs)
        walk(fn.body);
    return out;
}
function compileOk(source) {
    const result = compile(source);
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
    assert.ok(result.ir, "expected the lowered IR on the result");
    return result;
}
/** The module carries a fill_new helper call iff the rewrite fired. */
function fired(source) {
    return callsOf(compileOk(source).ir).find((name) => name.includes("fill_new"));
}
/** Compile, run main(), return its value and the live-object count. */
async function runMain(source) {
    const result = compileOk(source);
    const instance = await instantiateRho(result.wasm.slice(), () => { });
    const value = instance.exports["main"]();
    const live = instance.exports["__rho_live_objects"]();
    return { value, live };
}
/**
 * The canonical shape over element type `t`, pushed constant `v`: the fill
 * loop pushes under a parameter-bounded counter, the read loop sums what was
 * pushed (`a.len()`, so a refused step shape's shorter array reads exactly
 * its own elements), and main() answers 0 iff the checksum equals `want` —
 * 0 for a zero fill, 5 for five pushed ones (a 1.5 truncates to 1 per
 * element).
 */
const fillOf = (t, v, opts) => {
    const step = opts?.step ?? "i + 1";
    const want = opts?.want ?? 0;
    return (`fn fill(n: i32) -> i64 {\n` +
        `  let a: Array[${t}] = array_new();\n` +
        `  let mut i = 0;\n` +
        `  while i < n {\n` +
        `    a.push(${v});\n` +
        `    i = ${step};\n` +
        `  }\n` +
        `  let mut s: i64 = 0;\n` +
        `  let mut k = 0;\n` +
        `  while k < a.len() {\n` +
        `    s += a.get(k) as i64;\n` +
        `    k += 1;\n` +
        `  }\n` +
        `  s\n` +
        `}\n` +
        `fn main() -> i32 {\n` +
        `  let x = fill(5);\n` +
        `  if x == ${want}i64 {\n` +
        `    return 0;\n` +
        `  }\n` +
        `  return 1;\n` +
        `}\n`);
};
describe("bulkfill: the uniform-byte law over every slot width", () => {
    it("an all-zero i64 pattern fires the 8-byte helper", async () => {
        const source = fillOf("i64", "0i64");
        assert.equal(fired(source), "__rho_array_fill_new8");
        const { value, live } = await runMain(source);
        assert.equal(value, 0, "the fill paints zeros, so the checksum is exactly zero");
        assert.equal(live, 0);
    });
    it("a non-uniform i64 pattern refuses and the push loop keeps the exact values", async () => {
        const source = fillOf("i64", "1i64", { want: 5 });
        assert.equal(fired(source), undefined, "the 8 bytes of 1 are not the same byte");
        const { value, live } = await runMain(source);
        assert.equal(value, 0, "five elements of 1: the refused rewrite runs exactly");
        assert.equal(live, 0);
    });
    it("an all-zero f64 bit pattern fires; 1.5's bits refuse", async () => {
        const zeros = fillOf("f64", "0.0");
        assert.equal(fired(zeros), "__rho_array_fill_new8", "0.0's 8 bytes are all zero");
        const { value, live } = await runMain(zeros);
        assert.equal(value, 0);
        assert.equal(live, 0);
        const mixed = fillOf("f64", "1.5", { want: 5 });
        assert.equal(fired(mixed), undefined, "1.5's bytes differ across the slot");
        const refused = await runMain(mixed);
        assert.equal(refused.value, 0, "five elements of 1.5 truncate to 5");
        assert.equal(refused.live, 0);
    });
    it("an all-zero f32 bit pattern fires the 4-byte helper", async () => {
        const source = fillOf("f32", "0.0");
        assert.equal(fired(source), "__rho_array_fill_new");
        const { value, live } = await runMain(source);
        assert.equal(value, 0);
        assert.equal(live, 0);
    });
    it("a byte slot takes any constant: the store keeps the low byte", async () => {
        // 7 paints every byte slot; the checksum over 5 elements of 7 is 35.
        const source = fillOf("byte", "7", { want: 35 });
        assert.equal(fired(source), "__rho_array_fill_new1");
        const { value, live } = await runMain(source);
        assert.equal(value, 0, "35 == 35: the fill painted exactly five 7s");
        assert.equal(live, 0);
    });
});
describe("bulkfill: the step and init-chain shapes", () => {
    it("the step spelled `i = 1 + i` fires — the constant may sit on the left", async () => {
        const source = fillOf("i32", "0", { step: "1 + i" });
        assert.equal(fired(source), "__rho_array_fill_new");
        const { value, live } = await runMain(source);
        assert.equal(value, 0);
        assert.equal(live, 0);
    });
    it("a step of two refuses: only +1 counting is the shape", async () => {
        const source = fillOf("i32", "0", { step: "i + 2" });
        assert.equal(fired(source), undefined, "a stride-2 counter is not the shape");
        const { value, live } = await runMain(source);
        assert.equal(value, 0, "three elements pushed (0, 2, 4), all zero: checksum 0");
        assert.equal(live, 0);
    });
    it("the counter's zero rides a write-once copy chain and still fires", async () => {
        const source = `fn fill(n: i32) -> i32 {\n  let z = 0;\n  let a: Array[i32] = array_new();\n  let mut i = z;\n  while i < n {\n    a.push(0);\n    i += 1;\n  }\n  return a.len();\n}\nfn main() -> i32 {\n  let x = fill(5);\n  if x == 5 {\n    return 0;\n  }\n  return 1;\n}\n`;
        assert.equal(fired(source), "__rho_array_fill_new", "the zero chases through the copy to a const");
        const { value, live } = await runMain(source);
        assert.equal(value, 0);
        assert.equal(live, 0);
    });
});
describe("bulkfill: the dead-counter walk covers every instruction kind", () => {
    it("a firing fill shares its function with structs, enums, closures, dyn boxes and concat", async () => {
        // The counter-dead check walks the WHOLE function counting the counter's
        // reads; every surrounding declaration kind must survive that walk with
        // its reads counted as it has them (nothing reads the counter here, so
        // the rewrite fires and the run stays exact).
        const source = [
            "enum E {",
            "  A,",
            "  B(i32)",
            "}",
            "struct P {",
            "  x: i32",
            "}",
            "trait Area {",
            "  fn area(self) -> i32;",
            "}",
            "impl Area for P {",
            "  fn area(self) -> i32 {",
            "    self.x",
            "  }",
            "}",
            "fn fill(n: i32) -> i32 {",
            "  let p = P { x: 1 };",
            "  let q = P { x: 2 };",
            "  let e = E::B(2);",
            "  let f = fn(b: i32) -> i32 {",
            "    return b + 1;",
            "  };",
            "  let v = f(1);",
            '  let s = "a" + "b" + "c";',
            "  let shapes: Array[dyn Area] = array_new();",
            "  shapes.push(q);",
            "  let a: Array[i32] = array_new();",
            "  let mut i = 0;",
            "  while i < n {",
            "    a.push(0);",
            "    i += 1;",
            "  }",
            "  let mut total = a.len() + v + s.len() + shapes.len();",
            "  match e {",
            "    E::A => { total += 0; }",
            "    E::B(m) => { total += m; }",
            "  }",
            "  return total;",
            "}",
            "fn main() -> i32 {",
            "  let x = fill(5);",
            "  if x == 13 {",
            "    return 0;",
            "  }",
            "  return 1;",
            "}",
        ].join("\n");
        assert.equal(fired(source), "__rho_array_fill_new");
        const { value, live } = await runMain(source);
        assert.equal(value, 0, "13 == 13: every surrounding value survived the rewrite");
        assert.equal(live, 0);
    });
});
//# sourceMappingURL=bulkfill-edges.test.js.map