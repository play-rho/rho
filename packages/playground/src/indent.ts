/**
 * Indentation for rho source as a pure function of the text: what Enter
 * leaves on the new line, where a closing bracket typed at the start of a
 * line belongs, and what re-indenting a line asks for.
 *
 * The rule follows brackets only, which is all the layout needs. A line goes
 * one unit further in than the code line above it when that line leaves a
 * bracket open, and a line that starts with a closing bracket lines up with
 * the line holding the bracket it closes. Indentation is always relative to
 * what is already in the document, so a block indented by hand stays put.
 * Brackets inside strings, character literals, line comments and rho's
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

/** What the scanner carries from one line to the next: whether it is inside a block comment, and how deep. */
interface ScanState {
  commentDepth: number;
}

/**
 * Bring `stack` up to date with `text`: one entry per bracket left open, the
 * indentation of the line that opened it. A closer pops whatever is on top;
 * one with nothing to close (a stray `}`) is ignored.
 */
function scan(text: string, indent: number, stack: number[], state: ScanState): void {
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
    if (ch === SLASH && next === SLASH) return;
    if (ch === SLASH && next === STAR) {
      state.commentDepth = 1;
      i++;
      continue;
    }
    if (ch === QUOTE) {
      i = stringEnd(text, i) - 1;
      continue;
    }
    if (ch === APOS) {
      i = charEnd(text, i) - 1;
      continue;
    }
    if (isOpen(ch)) stack.push(indent);
    else if (isClose(ch) && stack.length > 0) stack.pop();
  }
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
  const state: ScanState = { commentDepth: 0 };
  // The last line that holds code, and whether it ends with a bracket still open.
  let codeIndent = 0;
  let codeOpens = false;
  let hasCode = false;

  const take = (text: string, indent: number): void => {
    const depth = stack.length;
    scan(text, indent, stack, state);
    codeIndent = indent;
    codeOpens = stack.length > depth;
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
  return hasCode ? codeIndent + (codeOpens ? unit : 0) : 0;
}
