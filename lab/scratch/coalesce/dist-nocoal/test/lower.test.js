import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/index.js";
describe("lowering: string interpolation robustness", () => {
    it("an interpolation of a checker-rejected expression reports the error without throwing", () => {
        // The checker rejects `undefinedVar` before lowering ever runs, so the
        // interpolation lowering never sees a rejected expression through
        // `compile` — this pins that contract end to end: a clean ok:false result
        // carrying the checker's own diagnostic, with no exception from either
        // pass and no wasm emitted.
        const result = compile('fn main() -> i32 { let s = "${undefinedVar}"; return s.len(); }');
        assert.equal(result.ok, false);
        assert.ok(result.diagnostics.some((d) => d.message === "undefined variable 'undefinedVar'"), JSON.stringify(result.diagnostics.map((d) => d.message)));
        assert.equal(result.wasm, undefined);
    });
    it("an interpolation of a rejected call keeps every checker diagnostic, still without throwing", () => {
        // Same contract with the rejected expression being a call whose arguments
        // are also wrong: the diagnostics list stays the checker's, in full.
        const result = compile('fn main() -> i32 { let s = "${nope(true, 2)}"; return s.len(); }');
        assert.equal(result.ok, false);
        const messages = result.diagnostics.map((d) => d.message);
        assert.ok(messages.some((m) => m.includes("undefined function 'nope'")), JSON.stringify(messages));
        assert.equal(result.wasm, undefined);
    });
});
//# sourceMappingURL=lower.test.js.map