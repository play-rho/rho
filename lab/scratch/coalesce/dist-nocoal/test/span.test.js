import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { makeSpan, mergeSpans, makeError, makeWarning, offsetToLineCol, formatDiagnostic, } from "../src/index.js";
describe("span: diagnostic constructors and offset mapping", () => {
    it("makeError and makeWarning carry severity, span and optional code", () => {
        const span = makeSpan(3, 7);
        const plain = makeError("boom", span);
        assert.deepEqual({ severity: plain.severity, message: plain.message, start: plain.start, end: plain.end }, { severity: "error", message: "boom", start: 3, end: 7 });
        assert.equal(plain.code, undefined, "no code unless one is given");
        assert.equal(makeError("boom", span, "E0900").code, "E0900");
        const warn = makeWarning("meh", span);
        assert.equal(warn.severity, "warning");
        assert.equal(warn.code, undefined);
        assert.equal(makeWarning("meh", span, "W0200").code, "W0200");
    });
    it("mergeSpans takes the outer bounds in either order", () => {
        assert.deepEqual(mergeSpans(makeSpan(5, 9), makeSpan(1, 3)), { start: 1, end: 9 });
        assert.deepEqual(mergeSpans(makeSpan(0, 2), makeSpan(4, 6)), { start: 0, end: 6 });
    });
    it("offsetToLineCol tracks newlines and clamps to the source bounds", () => {
        const src = "ab\ncd\n\n e";
        assert.deepEqual(offsetToLineCol(src, 0), { line: 1, col: 1 });
        assert.deepEqual(offsetToLineCol(src, 2), { line: 1, col: 3 });
        assert.deepEqual(offsetToLineCol(src, 3), { line: 2, col: 1 }, "offset right after a newline");
        assert.deepEqual(offsetToLineCol(src, 4), { line: 2, col: 2 });
        assert.deepEqual(offsetToLineCol(src, 7), { line: 4, col: 1 }, "two blank newlines advance two lines");
        assert.deepEqual(offsetToLineCol(src, 8), { line: 4, col: 2 }, "blank line then content");
        assert.deepEqual(offsetToLineCol(src, src.length + 50), { line: 4, col: 3 }, "clamped high");
        assert.deepEqual(offsetToLineCol(src, -5), { line: 1, col: 1 }, "clamped low");
    });
    it("formatDiagnostic renders a gutter, the source line and a caret under the span", () => {
        const src = "fn main() -> i32 {\n  return true;\n}\n";
        // "true" occupies offsets 28..32 (line 2, columns 10..13, 1-based).
        const diag = makeError("mismatched return", makeSpan(28, 32), "E0200");
        const text = formatDiagnostic(src, diag);
        assert.equal(text, [
            "2:10: error[E0200]: mismatched return",
            "  |",
            "2 |   return true;",
            "  |          ^^^^",
        ].join("\n"), JSON.stringify(text));
        // A filename prefixes the header; a span past the last line renders header-only.
        assert.ok(formatDiagnostic(src, diag, "main.rho").startsWith("main.rho:2:10: "));
        const pastEnd = makeError("oops", makeSpan(500, 505));
        assert.ok(formatDiagnostic(src, pastEnd).includes("oops"));
    });
});
//# sourceMappingURL=span.test.js.map