import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
/**
 * Induction-address strength reduction. Every counting loop whose element
 * sites the hoist claimed and whose indexes resolve to `m * i + R` over the
 * induction gets one loop-carried address register per site; the register's
 * lockstep with the induction is the soundness law, so every test here pins
 * either the register's presence (the IR carries `addrLocal`) or — for the
 * refused shapes — its absence with the exact value a run must still produce.
 *
 * The refused shapes below are the ones the register law cannot hold across:
 * a `continue` path that duplicates the induction's step (the register would
 * advance once while the induction advances twice), a site whose hoisted
 * pointer word the hoist wrote for an inner loop (the word does not exist
 * before the outer loop's prologue would read it), an index independent of
 * the induction (nothing to reduce), and a non-affine index.
 */
/** The main function's element-access calls, with their annotations. */
function siteInstrs(ir) {
    const out = [];
    const walk = (instrs) => {
        for (const instr of instrs) {
            if (instr.k === "call" && /rho_(array|bytes)_(get|set)/.test(instr.func)) {
                out.push({ func: instr.func, addr: instr.addrLocal !== undefined });
            }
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
async function runMain(source) {
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    const instance = await instantiateRho(result.wasm.slice(), () => { });
    const value = instance.exports["main"]();
    assert.equal(instance.exports["__rho_live_objects"](), 0, "leaked objects");
    return value;
}
function buildList(n) {
    const lines = ["  let a: Array[i32] = array_new();"];
    for (let i = 0; i < n; i++)
        lines.push(`  a.push(${i * 2});`);
    return lines.join("\n");
}
describe("strength: the register fires", () => {
    it("a manual counting loop reduces its bare-counter site", () => {
        const result = compile(`fn main() -> i32 {
${buildList(8)}
  let mut s = 0;
  let mut i = 0;
  let n = a.len();
  while i < n { s += a.get(i); i += 1; }
  s
}`);
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
        const sites = siteInstrs(result.ir);
        assert.ok(sites.every((s) => s.func.includes("_unchecked")), `elided: ${JSON.stringify(sites)}`);
        // The counting loop unrolls (unroll.ts): the group's two body copies and
        // the tail loop each carry the site. The group copies get their own
        // address registers (the register delta follows the induction's +2 step);
        // the tail's site is refused — its start is the group loop's exit write,
        // which the domination law will not chase across — and runs at most once,
        // so it keeps the plain arithmetic.
        assert.equal(sites.length, 3);
        assert.ok(sites[0].addr && sites[1].addr, "the group copies carry address registers");
        assert.ok(!sites[2].addr, "the tail's site refuses the register (start behind the group loop)");
    });
    it("a for-in loop reduces its implicit element read (const-init cursor)", () => {
        // The lowerer const-initializes a for-in's cursor temp directly — a
        // spelling the start law now resolves like the declare spelling.
        const result = compile(`fn main() -> i32 {
${buildList(8)}
  let mut s = 0;
  for v in a { s += v; }
  s
}`);
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
        const sites = siteInstrs(result.ir);
        // Unrolled like the manual counting loop: one site per group copy plus
        // the tail's. The group copies register; the tail's start sits behind the
        // group loop, so the domination law refuses it its register.
        assert.equal(sites.length, 3);
        assert.ok(sites.every((s) => s.func.includes("_unchecked")), `elided: ${JSON.stringify(sites)}`);
        assert.ok(sites[0].addr && sites[1].addr, "the group copies carry address registers");
        assert.ok(!sites[2].addr, "the tail's site keeps the plain arithmetic");
    });
    it("a for-range loop over a const bound reduces its site (copy-init cursor)", () => {
        const result = compile(`fn main() -> i32 {
${buildList(8)}
  let mut s = 0;
  for i in 0..8 { s += a.get(i); }
  s
}`);
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
        const sites = siteInstrs(result.ir);
        assert.equal(sites.length, 1);
        assert.ok(sites[0].addr, "the for-range site carries an address register");
    });
    it("the register's values are exact across a loop the inner pass skipped", async () => {
        // The nested shape: the inner loop's pass refuses the site (the index is
        // independent of the inner induction), the outer pass reduces it. Every
        // element must be read exactly twice (once per inner iteration).
        const value = await runMain(`fn main() -> i32 {
${buildList(4)}
  let mut sum = 0;
  for i in 0..4 {
    let mut j = 0;
    while j < 2 {
      sum += a.get(i);
      j += 1;
    }
  }
  sum
}`);
        assert.equal(value, (0 + 2 + 4 + 6) * 2);
    });
});
describe("strength: the refusals", () => {
    it("a continue path that duplicates the step refuses the register", async () => {
        // The lowerer re-emits the step under the continue's guard `if`. Two
        // advancing writes mean the register cannot stay in lockstep, so the
        // site keeps its per-access address arithmetic — and the run must be
        // exact: the skipped element contributes nothing, the others once.
        const result = compile(`fn main() -> i32 {
${buildList(4)}
  let mut sum = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    if i == 0 { i += 1; continue; }
    sum += a.get(i);
    i += 1;
  }
  sum * 100 + i
}`);
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
        const sites = siteInstrs(result.ir);
        assert.equal(sites.length, 1);
        assert.ok(!sites[0].addr, "the duplicated-step loop refuses the register");
        const value = await runMain(`fn main() -> i32 {
${buildList(4)}
  let mut sum = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    if i == 0 { i += 1; continue; }
    sum += a.get(i);
    i += 1;
  }
  sum * 100 + i
}`);
        assert.equal(value, (2 + 4 + 6) * 100 + 4);
    });
    it("a site whose hoisted pointer is an inner loop's word refuses the outer register", () => {
        // The hoist claimed the site for the inner loop, so the pointer word is
        // loaded inside the outer loop; an outer register would read it before
        // it exists. The site stays with the hoist's per-access header load.
        const result = compile(`fn main() -> i32 {
${buildList(4)}
  let mut sum = 0;
  for i in 0..4 {
    let mut j = 0;
    while j < 2 { sum += a.get(i); j += 1; }
  }
  sum
}`);
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
        const sites = siteInstrs(result.ir);
        assert.equal(sites.length, 1);
        assert.ok(!sites[0].addr, "the inner-claimed pointer word refuses the outer register");
    });
    it("an index independent of the induction reduces nothing", () => {
        const result = compile(`fn main() -> i32 {
${buildList(4)}
  let mut s = 0;
  let mut k = 0;
  while k < 4 { s += a.get(0); k += 1; }
  s
}`);
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
        const sites = siteInstrs(result.ir);
        assert.equal(sites.length, 1);
        assert.ok(!sites[0].addr, "m = 0: nothing to reduce");
    });
    it("a non-affine index refuses the register", () => {
        const result = compile(`fn main() -> i32 {
${buildList(8)}
  let mut s = 0;
  let mut k = 0;
  while k < 8 { s += a.get((k * 7) % 8); k += 1; }
  s
}`);
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
        const sites = siteInstrs(result.ir);
        assert.equal(sites.length, 1);
        assert.ok(!sites[0].addr, "the modulo leaves affine form");
    });
});
//# sourceMappingURL=strength.test.js.map