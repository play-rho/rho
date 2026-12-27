import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  makeSpan,
  mergeSpans,
  makeError,
  makeWarning,
  offsetToLineCol,
  formatDiagnostic,
  MAX_SNIPPET_LINE,
} from "../src/index.js";

describe("span: diagnostic constructors and offset mapping", () => {
  it("makeError and makeWarning carry severity, span and optional code", () => {
    const span = makeSpan(3, 7);
    const plain = makeError("boom", span);
    assert.deepEqual(
      { severity: plain.severity, message: plain.message, start: plain.start, end: plain.end },
      { severity: "error", message: "boom", start: 3, end: 7 },
    );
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
    const diag = makeError("mismatched return", makeSpan(28, 32), "E0207");
    const text = formatDiagnostic(src, diag);
    assert.equal(
      text,
      [
        "2:10: error[E0207]: mismatched return",
        "  |",
        "2 |   return true;",
        "  |          ^^^^",
      ].join("\n"),
      JSON.stringify(text),
    );
    // A filename prefixes the header; a span past the last line renders header-only.
    assert.ok(formatDiagnostic(src, diag, "main.rho").startsWith("main.rho:2:10: "));
    const pastEnd = makeError("oops", makeSpan(500, 505));
    assert.ok(formatDiagnostic(src, pastEnd).includes("oops"));
  });

  it("a long source line clips to a window around the span, the cuts named, the caret honest", () => {
    // One machine-generated line, far past the cap, with the span deep in
    // the middle: the whole-line echo used to answer kilobytes of stderr.
    const prefix = "fn main() -> i32 {\n";
    const line = `  let s = "${"a".repeat(600)}" + tail_name + "${"b".repeat(700)}";`;
    const src = `${prefix}${line}\n  return 0;\n}`;
    const spanStart = line.indexOf("tail_name");
    const at = prefix.length + spanStart;
    const diag = makeError("undefined name", makeSpan(at, at + 9), "E0207");
    const text = formatDiagnostic(src, diag);
    const rendered = text.split("\n");
    // The header still names the true deep column; only the snippet clips.
    const loc = offsetToLineCol(src, diag.start);
    assert.equal(loc.line, 2);
    assert.ok(rendered[0]!.startsWith(`2:${loc.col}: error[E0207]: undefined name`), rendered[0]);
    // The quoted window is bounded and both cuts are named.
    const quoted = rendered[2]!;
    assert.ok(quoted.startsWith("2 | … "), "the left cut is named");
    assert.match(quoted, / \… \(\+\d+ chars\)$/, "the right cut names the omitted count");
    assert.ok(quoted.length < MAX_SNIPPET_LINE + 40, `quoted length ${quoted.length}`);
    // The caret sits under the span's own columns inside the window.
    const caretLine = rendered[3]!;
    assert.equal(caretLine.split("^").length - 1, 9, "one caret per span column");
    const caretAt = caretLine.indexOf("^");
    const shownSpanAt = quoted.indexOf("tail_name");
    // The gutter prefixes agree ("  | " and "2 | " are both 4 chars), so
    // honest caret math puts the run exactly under the span's text.
    assert.equal(caretAt, shownSpanAt, `caret at ${caretAt}, span text at ${shownSpanAt}`);
  });

  it("a span near a long line's start clips the right side only, near the end the left only", () => {
    const prefix = "fn main() -> i32 {\n";
    const headLine = `  let s = "${"b".repeat(900)}";`;
    const headSrc = `${prefix}${headLine}\n  return 0;\n}`;
    const atStart = makeError("boom", makeSpan(prefix.length + 2, prefix.length + 5));
    const startText = formatDiagnostic(headSrc, atStart).split("\n");
    assert.equal(startText[1], "  |", "the gutter shape is unchanged");
    assert.ok(startText[2]!.startsWith("2 |   let s = "), "no left mark: the window opens at the line's start");
    assert.match(startText[2]!, / \… \(\+\d+ chars\)$/);

    const tailLine = `  return "${"c".repeat(900)}" .len();`;
    const tailSrc = `${prefix}${tailLine}\n}`;
    const dotLen = prefix.length + tailLine.indexOf(".len");
    const atEnd = makeError("boom", makeSpan(dotLen, dotLen + 4));
    const endText = formatDiagnostic(tailSrc, atEnd).split("\n");
    assert.match(endText[2]!, /^2 \| … /, "the left cut is named");
    assert.doesNotMatch(endText[2]!, /\(\+\d+ chars\)/, "no right mark: the window closes at the line's end");
    const endCaret = endText[3]!.indexOf("^");
    assert.equal(endText[2]!.indexOf(".len"), endCaret, "the caret rides the window to the line's end");
  });

  it("the clip never touches the data: the diagnostic's span fields ride unchanged", () => {
    const prefix = "fn main() -> i32 {\n";
    const line = `  let s = "${"d".repeat(1000)}" + tail_name;`;
    const src = `${prefix}${line}\n  return 0;\n}`;
    const at = prefix.length + line.indexOf("tail_name");
    const diag = makeError("undefined name", makeSpan(at, at + 9), "E0207");
    formatDiagnostic(src, diag);
    assert.deepEqual(
      { severity: diag.severity, message: diag.message, start: diag.start, end: diag.end, code: diag.code },
      { severity: "error", message: "undefined name", start: at, end: at + 9, code: "E0207" },
      "the rendered text's clip is display-only",
    );
  });
});
