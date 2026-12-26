/**
 * Source span and diagnostic types and helpers.
 * Pure TypeScript with zero Node-only dependencies for browser compatibility.
 */

export interface Span {
  start: number;
  end: number;
}

export interface LineCol {
  line: number;
  col: number;
}

/**
 * The severity one diagnostic reports at. `"hint"` is the lint table's
 * advisory voice (the disposition law in spec/internals/diagnostics.md): a
 * hint reports on every surface but never gates — `rho lint` exits 0 while
 * only hints stand, and the language server publishes the LSP's Hint
 * severity for it.
 */
export type Severity = "error" | "warning" | "hint";

/**
 * One secondary label under a diagnostic: a span of the same file plus the
 * one-line reason that span matters ("expected 'i32' because of this
 * annotation"). Notes never replace the primary message — they point at the
 * second place the reader needs. The CLI renders each note as its own
 * labeled snippet under the main one, and the language server maps them to
 * LSP `relatedInformation`.
 */
export interface DiagnosticNote {
  start: number;
  end: number;
  message: string;
}

/**
 * The structured payload a quick-fix layer matches on, instead of parsing
 * message text. `fix` names the mechanical-fix family ("rename",
 * "remove-type-args", "make-pub", ...); the remaining keys carry the values
 * that family needs (the offending name, the suggested spelling, the
 * qualified callee). Open by design — a family declares the keys it reads —
 * but every value stays a JSON scalar so `--diagnostics json` and the LSP's
 * `data` field carry it verbatim.
 */
export interface DiagnosticData {
  fix?: string;
  name?: string;
  suggested?: string;
  kind?: string;
  callee?: string;
  [key: string]: string | number | boolean | undefined;
}

/**
 * The structured fields a raise site can attach to one diagnostic, beyond
 * message and span — the optional voice of `Diagnostic`.
 */
export interface DiagnosticExtra {
  notes?: DiagnosticNote[];
  help?: string;
  suggestion?: string;
  data?: DiagnosticData;
}

export interface Diagnostic {
  severity: Severity;
  message: string;
  start: number;
  end: number;
  code?: string;
  /**
   * The file the diagnostic belongs to, for multi-file programs (the path as
   * the caller provided it). Single-file diagnostics leave it unset.
   */
  file?: string;
  /**
   * True when the failure this diagnostic reports is derivative: it was born
   * from an earlier error (which the message names), not from an independent
   * mistake at this span. The checker sets it only where the causal link is
   * proven — a name use that the dropped bindings of an unresolved pattern
   * would have satisfied. The human tally splits the count (`N errors in
   * M files (R roots, D downstream)`) so one root cause stops reading as a wall
   * of unrelated bugs; `--diagnostics json` carries the flag additively
   * (present only when true) and every diagnostic stays in the list either
   * way — nothing is hidden from tooling.
   */
  downstream?: boolean;
  /**
   * Secondary labels under this diagnostic, each a same-file span plus the
   * reason that span matters — the annotation a mismatch came from, the
   * pattern whose dropped bindings a use reads through, the declaration a
   * law points back at. Present only where the raise site knows the second
   * place; a diagnostic without notes carries one message and one span as
   * before. The CLI renders each note as a labeled snippet under the main
   * one; the language server maps them to `relatedInformation`.
   */
  notes?: DiagnosticNote[];
  /**
   * The footer line printed under the diagnostic when the raise site can say
   * the cure in one sentence beyond the message — rustc's `help:` section.
   * The CLI prints `help: <text>` after the notes; the language server
   * appends it to the published message's footer.
   */
  help?: string;
  /**
   * The structured did-you-mean: the one name a mistyped identifier most
   * plausibly meant, when the raise site found it. The message keeps its
   * human clause; this field is the machine-readable twin a fix layer
   * consumes without parsing text (the quick fix renames to it directly).
   */
  suggestion?: string;
  /**
   * The structured payload a quick-fix layer matches on (`data.fix` names
   * the family; the other keys carry the family's values) — so code actions
   * never parse message text. Present only on diagnostics whose fix family
   * the tooling offers; absent means "no known mechanical shape".
   */
  data?: DiagnosticData;
  /**
   * The mechanical edit the lint voice offers for this diagnostic, when the
   * shape has one proven safe: `rho lint --fix` applies the edits in place
   * and the language server offers them as quick fixes. A diagnostic
   * without the field has no mechanical fix — it reports and the change is
   * by hand. Edits are non-overlapping `{start, end, text}` slices over the
   * diagnostic's own file's source, applied right-to-left; a zero-width
   * span inserts. Comments never sit inside a nonzero edit's region (the
   * lint refuses the fix rather than lose one — the formatter's law).
   */
  fix?: DiagnosticFix;
}

/** The mechanical edits one fixable diagnostic offers (see `Diagnostic.fix`). */
export interface DiagnosticFix {
  /** The edits, in any order; appliers sort by position and refuse overlaps. */
  edits: DiagnosticEdit[];
}

/** One edit: replace `[start, end)` with `text` (a zero-width span inserts). */
export interface DiagnosticEdit {
  start: number;
  end: number;
  text: string;
}

export function makeSpan(start: number, end: number): Span {
  return { start, end };
}

export function mergeSpans(a: Span, b: Span): Span {
  return {
    start: Math.min(a.start, b.start),
    end: Math.max(a.end, b.end),
  };
}

export function makeError(message: string, span: Span, code?: string): Diagnostic {
  if (code !== undefined) {
    return { severity: "error", message, start: span.start, end: span.end, code };
  }
  return { severity: "error", message, start: span.start, end: span.end };
}

export function makeWarning(message: string, span: Span, code?: string): Diagnostic {
  if (code !== undefined) {
    return { severity: "warning", message, start: span.start, end: span.end, code };
  }
  return { severity: "warning", message, start: span.start, end: span.end };
}

export function makeHint(message: string, span: Span, code?: string): Diagnostic {
  if (code !== undefined) {
    return { severity: "hint", message, start: span.start, end: span.end, code };
  }
  return { severity: "hint", message, start: span.start, end: span.end };
}

/**
 * Per-phase cap on reported diagnostics. Error recovery keeps diagnostics
 * proportional to the actual mistakes (one per bad token, statement, or
 * expression), so pathological input — a file of thousands of garbage
 * characters — would otherwise flood the user with thousands of near-duplicate
 * reports. Past the cap a phase drops further diagnostics and appends one
 * E0008 note saying the list was truncated; the caller fixes the first ones
 * and recompiles, exactly as with any other error.
 */
export const MAX_DIAGNOSTICS = 100;

/** Code of the truncation note (one law, shared by every phase). */
export const DIAGNOSTIC_LIMIT_CODE = "E0008";

/** The truncation note a phase appends when it hits `MAX_DIAGNOSTICS`. */
export function diagnosticLimitNote(): Diagnostic {
  return makeWarning(
    `too many diagnostics; stopped reporting after ${MAX_DIAGNOSTICS}`,
    makeSpan(0, 0),
    DIAGNOSTIC_LIMIT_CODE,
  );
}

/**
 * The longest source line a diagnostic's snippet quotes whole. A
 * machine-generated line can be tens of kilobytes, and the snippet used to
 * echo it whole — one diagnostic on one ~100 KB line answered ~80 KB of
 * stderr. Past the cap the DISPLAY clips a window around the span (each cut
 * side named by a `…` marker, the right one with the omitted count) while
 * the caret stays honest — it points at the span's columns inside the shown
 * window. Only the display clips: the Diagnostic itself is untouched, so
 * the JSON reporters carry the full span.
 */
export const MAX_SNIPPET_LINE = 200;

/** The context shown left of the span when a long line clips around it. */
const SNIPPET_LEFT_CONTEXT = 24;

/**
 * The edit distance between two identifiers: the restricted (optimal-string-
 * alignment) Damerau-Levenshtein over the raw spellings — one DP row plus a
 * transposition check, cheap because identifiers are short. A transposition
 * costs ONE edit, which is the weight a swapped pair of letters carries to a
 * reader: `coutn` sits one edit from `count`, not two.
 */
function identifierDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let twoPrevious: number[] | undefined;
  let previous: number[] = [];
  for (let j = 0; j <= b.length; j++) previous.push(j);
  for (let i = 1; i <= a.length; i++) {
    const current: number[] = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      let value = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
      if (
        i > 1 &&
        j > 1 &&
        a.charCodeAt(i - 1) === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === b.charCodeAt(j - 1)
      ) {
        value = Math.min(value, (twoPrevious?.[j - 2] ?? Number.POSITIVE_INFINITY) + 1);
      }
      current.push(value);
    }
    twoPrevious = previous;
    previous = current;
  }
  return previous[b.length]!;
}

/**
 * The one name a mistyped identifier most plausibly meant, or undefined when
 * none sits close enough — a suggestion names the cure, never a guess. The
 * law: one edit always close enough (a transposition, insertion, deletion or
 * substitution of a real spelling is the typo), two edits only for a name of
 * six letters or more (two edits inside a short name is a guess — `make`
 * must not read as `main`), never a distance as large as the written name is
 * long, and the winner must be unique — a tie says the evidence cannot pick,
 * so nothing fires and a typo never earns a false hint.
 *
 * The candidate sets are walked in argument order, exactly as if the caller
 * had concatenated them into one list — duplicates across sets keep counting
 * as ties — so the hot error paths can hand the name tables' iterables
 * directly instead of materializing a fresh array per miss site.
 *
 * The scan prefilters losslessly by length: the edit distance is never
 * smaller than the length difference, so a candidate whose length differs
 * from the written name by more than the best distance so far can neither
 * win nor tie, and it skips the DP walk entirely. The window starts at the
 * acceptance law's own ceiling (one edit for a short name, two edits — and
 * never more than the name has letters — otherwise) and tightens as better
 * candidates arrive. Answers are unchanged: every skipped candidate's
 * distance provably exceeds the current best, so it could neither beat nor
 * tie it, and the window only ever shrinks.
 */
export function closestName(name: string, ...candidateSets: Iterable<string>[]): string | undefined {
  let best: string | undefined;
  let bestDistance = Infinity;
  let ties = 0;
  let window = name.length < 6 ? 1 : Math.min(2, name.length - 1);
  for (const candidates of candidateSets) {
    for (const candidate of candidates) {
      if (candidate === name) continue;
      if (Math.abs(name.length - candidate.length) > window) continue;
      const distance = identifierDistance(name, candidate);
      if (distance > 2) continue;
      if (distance >= name.length) continue;
      if (distance > 1 && name.length < 6) continue;
      if (distance < bestDistance) {
        best = candidate;
        bestDistance = distance;
        // The best distance is also the window: a later candidate with a
        // larger length difference cannot reach it (distance >= length
        // difference), so it cannot win or tie.
        window = distance;
        ties = 1;
      } else if (distance === bestDistance) {
        ties++;
      }
    }
  }
  return ties === 1 ? best : undefined;
}

/**
 * Render `text` for embedding between quotes in a diagnostic message.
 * Control characters (C0, C1, DEL) and the BOM are invisible or terminal-hostile,
 * so they are spelled `\u{XXXX}`; every other character — including printable
 * non-ASCII — passes through verbatim.
 */
export function visibleText(text: string): string {
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || cp === 0xfeff) {
      out += `\\u{${cp.toString(16)}}`;
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Convert a 0-based character offset in `source` to 1-based line and column numbers.
 */
export function offsetToLineCol(source: string, offset: number): LineCol {
  const clamped = Math.max(0, Math.min(offset, source.length));
  let line = 1;
  let col = 1;
  for (let i = 0; i < clamped; i++) {
    if (source.charCodeAt(i) === 10) {
      line++;
      col = 1;
    } else {
      col++;
    }
  }
  return { line, col };
}

/**
 * Format a diagnostic with file location and a single-line source snippet.
 * A diagnostic's notes render as rustc-shaped labeled snippets under the
 * main one (`note: <message>` over its own caret line), the structured
 * did-you-mean prints as a `help: did you mean 'x'?` line, and `help` prints
 * as the footer `help: <text>`. Only the main header carries the
 * `file:line:col: severity[code]:` shape — the note and help lines never
 * restate it, so a problem matcher keyed on that shape cannot misread them
 * as separate diagnostics.
 */
export function formatDiagnostic(
  source: string,
  diag: Diagnostic,
  filename?: string,
): string {
  const loc = offsetToLineCol(source, diag.start);
  const headerPrefix = filename ? `${filename}:${loc.line}:${loc.col}: ` : `${loc.line}:${loc.col}: `;
  const codeSuffix = diag.code ? `[${diag.code}]` : "";
  const header = `${headerPrefix}${diag.severity}${codeSuffix}: ${diag.message}`;

  const lines = source.split("\n");
  const out: string[] = [header];
  const main = renderSnippet(lines, source, diag.start, diag.end);
  if (main !== undefined) out.push(main);

  for (const note of diag.notes ?? []) {
    out.push("");
    out.push(`note: ${note.message}`);
    const noteSnippet = renderSnippet(lines, source, note.start, note.end);
    if (noteSnippet !== undefined) out.push(noteSnippet);
  }
  if (diag.suggestion !== undefined) {
    out.push("");
    out.push(`help: did you mean '${diag.suggestion}'?`);
  }
  if (diag.help !== undefined) {
    out.push("");
    out.push(`help: ${diag.help}`);
  }
  return out.join("\n");
}

/**
 * One labeled snippet in the rustc gutter shape: a blank ` |` line, the
 * numbered source line, and a caret run under the span's columns (spanning
 * to end-of-line for a span that crosses lines). A line past
 * `MAX_SNIPPET_LINE` clips to a window around the span, each cut side
 * marked; the caret math rides the window, never the raw columns.
 * Undefined when the span points outside the source.
 */
function renderSnippet(lines: string[], source: string, start: number, end: number): string | undefined {
  const loc = offsetToLineCol(source, start);
  const lineText = lines[loc.line - 1];
  if (lineText === undefined) {
    return undefined;
  }
  const endLoc = offsetToLineCol(source, Math.max(end, start));
  const caretCount =
    endLoc.line === loc.line
      ? Math.max(1, endLoc.col - loc.col)
      : Math.max(1, lineText.length - loc.col + 1);
  const lineNumStr = String(loc.line);
  const gutterPad = " ".repeat(lineNumStr.length);
  let shown = lineText;
  let caretPadWidth = Math.max(0, loc.col - 1);
  let carets = caretCount;
  if (lineText.length > MAX_SNIPPET_LINE) {
    // The span's own columns anchor the window: as much left context as the
    // cap allows, the span's start always inside, the rest of the cap to
    // the right. A cut is a marker, the right one naming the omitted count.
    const spanStart = Math.min(Math.max(loc.col - 1, 0), lineText.length);
    const windowStart = Math.max(
      0,
      Math.min(spanStart - SNIPPET_LEFT_CONTEXT, lineText.length - MAX_SNIPPET_LINE),
    );
    const windowEnd = Math.min(lineText.length, windowStart + MAX_SNIPPET_LINE);
    const leftMark = windowStart > 0 ? "… " : "";
    const omitted = lineText.length - windowEnd;
    const rightMark = omitted > 0 ? ` … (+${omitted} chars)` : "";
    shown = `${leftMark}${lineText.slice(windowStart, windowEnd)}${rightMark}`;
    caretPadWidth = leftMark.length + Math.max(0, spanStart - windowStart);
    carets = Math.max(1, Math.min(caretCount, windowEnd - spanStart));
  }
  const caretPad = " ".repeat(caretPadWidth);
  return `${gutterPad} |\n${lineNumStr} | ${shown}\n${gutterPad} | ${caretPad}${"^".repeat(carets)}`;
}
