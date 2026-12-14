/**
 * Indentation for rho source as a pure function of the text: what Enter
 * leaves on the new line, where a closing bracket typed at the start of a
 * line belongs, and what re-indenting a line asks for.
 *
 * A line goes one unit further in than the code line above it when that
 * line leaves the expression unfinished: a bracket still open, or one of
 * rho's continuation endings — `&&`, `||`, `->`, `|>`, `=` (which covers
 * the comparison spellings) or `,`. That is the hand-written twin of the
 * formatter's wrapping, which also breaks after an operator. A line that
 * starts with a closing bracket lines up with the line holding the bracket
 * it closes, and a line that starts with `else` lines up with the line
 * holding the brace it follows. Indentation is always relative to what is
 * already in the document, so a block indented by hand stays put. Brackets
 * and operators inside strings, character literals, line comments and rho's
 * nested block comments never count.
 */

/** What one indentation question knows about the document. */
export interface IndentInput {
  /** The lines above the one being indented, in document order. */
  above: readonly string[];
  /**
   * The indentation column of each line in `above`, for the ones an editor
   * re-indenting a whole block has already moved: the lines below must
   * follow where those were put, not where they were. A line's own leading
   * whitespace stands in wherever this leaves it out.
   */
  aboveIndented?: readonly (number | undefined)[];
  /** The part of that line before the cursor; `""` when the cursor starts the line. */
  before: string;
  /** The rest of the line after the cursor. */
  after: string;
  /** Columns of one indent step. */
  unit: number;
  /** Columns a tab counts as. */
  tabSize: number;
}

const SLASH = 47;
const STAR = 42;
const QUOTE = 34;
const APOS = 39;
const BACKSLASH = 92;

function isOpen(ch: number): boolean {
  return ch === 123 /* { */ || ch === 91 /* [ */ || ch === 40 /* ( */;
}

function isClose(ch: number): boolean {
  return ch === 125 /* } */ || ch === 93 /* ] */ || ch === 41 /* ) */;
}

/** The column where `text`'s leading whitespace ends. */
function indentationOf(text: string, tabSize: number): number {
  let column = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 32) {
      column++;
    } else if (ch === 9) {
      column += tabSize - (column % tabSize);
    } else {
      break;
    }
  }
  return column;
}

/** The index just past the string literal opening at `open`, or the end of the line. */
function stringEnd(text: string, open: number): number {
  for (let i = open + 1; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === BACKSLASH) i++;
    else if (ch === QUOTE) return i + 1;
  }
  // rho strings end with their line; an unterminated one is an error anyway.
  return text.length;
}

/** The index just past the character literal opening at `open`, or `open + 1`. */
function charEnd(text: string, open: number): number {
  // One character, or a backslash and the one it escapes.
  let i = open + 2;
  if (text.charCodeAt(open + 1) === BACKSLASH) i++;
  // An escape spelling more (`'\x41'`) runs on to the closing quote.
  const close = text.indexOf("'", i);
  return close !== -1 && close - open <= 12 ? close + 1 : open + 1;
}

/** What the scanner carries from one line to the next: whether it is inside a block comment, and how deep, plus the bracket event the text last showed (an `else` line follows the close of its block). */
interface ScanState {
  commentDepth: number;
  lastClosedOpener: number;
  lastEvent: "open" | "close";
}

/**
 * Bring `stack` up to date with `text`: one entry per bracket left open, the
 * indentation of the line that opened it. A closer pops whatever is on top;
 * one with nothing to close (a stray `}`) is ignored. Returns the index of
 * the last character that holds code on this line — a string or character
 * literal counts as one, its closing quote — or -1 when the line holds
 * nothing but a comment.
 */
function scan(text: string, indent: number, stack: number[], state: ScanState): number {
  let lastSig = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
    if (state.commentDepth > 0) {
      if (ch === SLASH && next === STAR) {
        state.commentDepth++;
        i++;
      } else if (ch === STAR && next === SLASH) {
        state.commentDepth--;
        i++;
      }
      continue;
    }
    if (ch === SLASH && next === SLASH) return lastSig;
    if (ch === SLASH && next === STAR) {
      state.commentDepth = 1;
      i++;
      continue;
    }
    if (ch === QUOTE) {
      i = stringEnd(text, i) - 1;
      lastSig = i;
      continue;
    }
    if (ch === APOS) {
      i = charEnd(text, i) - 1;
      lastSig = i;
      continue;
    }
    if (isOpen(ch)) {
      stack.push(indent);
      lastSig = i;
      state.lastEvent = "open";
    } else if (isClose(ch) && stack.length > 0) {
      state.lastClosedOpener = stack.pop()!;
      lastSig = i;
      state.lastEvent = "close";
    } else if (ch !== 32 && ch !== 9) {
      lastSig = i;
    }
  }
  return lastSig;
}

/**
 * True when the code part of a line, ending at `lastSig`, continues an
 * expression past the line: a `&&`, `||`, `->`, `|>` or `=` at line end
 * (`=` covers `==`, `!=`, `<=` and `>=`). A trailing `,` is deliberately
 * not here: it separates siblings of one list, and the bracket stack
 * already keeps those at one level — an operator hands the expression on
 * to the line below. Operators inside a string or character literal never
 * reach here: `lastSig` is that literal's closing quote.
 */
function endsWithContinuation(text: string, lastSig: number): boolean {
  if (lastSig < 0) return false;
  const last = text.charCodeAt(lastSig);
  const prev = lastSig > 0 ? text.charCodeAt(lastSig - 1) : 0;
  return (
    last === 61 /* = */ ||
    (last === 38 /* & */ && prev === 38) ||
    (last === 124 /* | */ && prev === 124) ||
    (last === 62 /* > */ && (prev === 45 /* - */ || prev === 124 /* | */))
  );
}

/**
 * The column the line should be indented to, for a cursor that sits between
 * `before` and `after`. A new line after the cursor takes that indentation;
 * so does the cursor's line itself when the cursor starts it (`before` is
 * blank and `after` is the line).
 */
export function indentColumn(input: IndentInput): number {
  const { above, aboveIndented, before, after, unit, tabSize } = input;
  // One entry per bracket the text so far leaves open: the indentation of the line that opened it.
  const stack: number[] = [];
  const state: ScanState = { commentDepth: 0, lastClosedOpener: 0, lastEvent: "open" };
  // The last line that holds code, and how it leaves the expression: an
  // open bracket, an operator continuation, or finished. `prevOpensOp`
  // carries the line before, so a chain of continuations (`a &&\n  b &&`)
  // is recognized as one already-established level instead of stacking a
  // unit per line — the flat shape the formatter's wrapping produces.
  let codeIndent = 0;
  let opensBracket = false;
  let opensOp = false;
  let prevOpensOp = false;
  let hasCode = false;
  // The indentation of the line a wrapped chain hangs from: the statement
  // line that ends with the first operator. The chain's last operand returns
  // the next line to it.
  let chainBase: number | undefined = undefined;

  const take = (text: string, indent: number): void => {
    const depth = stack.length;
    const lastSig = scan(text, indent, stack, state);
    prevOpensOp = opensOp;
    codeIndent = indent;
    opensBracket = stack.length > depth;
    opensOp = !opensBracket && endsWithContinuation(text, lastSig);
    if (opensOp && !prevOpensOp) chainBase = indent;
    else if (opensBracket) chainBase = undefined;
    hasCode = true;
  };

  above.forEach((line, index) => {
    if (line.trim() !== "") take(line, aboveIndented?.[index] ?? indentationOf(line, tabSize));
  });
  // The text before the cursor is the line the new line follows.
  if (before.trim() !== "") take(before, indentationOf(before, tabSize));

  // A line that starts with a closing bracket lines up with the line that
  // opened the bracket it closes.
  const content = after.trimStart();
  if (content !== "" && isClose(content.charCodeAt(0)) && stack.length > 0) {
    return stack[stack.length - 1]!;
  }
  // A line that starts with `else` lines up with the line that opened the
  // block whose `}` it follows — the scan remembers that opener.
  if (
    content.startsWith("else") &&
    !isIdentChar(content.charCodeAt(4)) &&
    state.lastEvent === "close"
  ) {
    return state.lastClosedOpener;
  }
  // The line after a wrapped chain's last operand returns to the level the
  // chain hangs from: the last line ended the chain (no operator, no open
  // bracket) and the one before it continued it.
  if (chainBase !== undefined && hasCode && !opensBracket && !opensOp && prevOpensOp) {
    return chainBase;
  }
  const deeper = opensBracket || (opensOp && !prevOpensOp);
  return hasCode ? codeIndent + (deeper ? unit : 0) : 0;
}

/** True when a code point can continue the identifier `else` starts. */
function isIdentChar(ch: number): boolean {
  return (
    (ch >= 97 && ch <= 122) /* a-z */ ||
    (ch >= 65 && ch <= 90) /* A-Z */ ||
    (ch >= 48 && ch <= 57) /* 0-9 */ ||
    ch === 95 /* _ */
  );
}
