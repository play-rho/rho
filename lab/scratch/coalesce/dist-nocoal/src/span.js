/**
 * Source span and diagnostic types and helpers.
 * Pure TypeScript with zero Node-only dependencies for browser compatibility.
 */
export function makeSpan(start, end) {
    return { start, end };
}
export function mergeSpans(a, b) {
    return {
        start: Math.min(a.start, b.start),
        end: Math.max(a.end, b.end),
    };
}
export function makeError(message, span, code) {
    if (code !== undefined) {
        return { severity: "error", message, start: span.start, end: span.end, code };
    }
    return { severity: "error", message, start: span.start, end: span.end };
}
export function makeWarning(message, span, code) {
    if (code !== undefined) {
        return { severity: "warning", message, start: span.start, end: span.end, code };
    }
    return { severity: "warning", message, start: span.start, end: span.end };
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
export function diagnosticLimitNote() {
    return makeWarning(`too many diagnostics; stopped reporting after ${MAX_DIAGNOSTICS}`, makeSpan(0, 0), DIAGNOSTIC_LIMIT_CODE);
}
/**
 * Render `text` for embedding between quotes in a diagnostic message.
 * Control characters (C0, C1, DEL) and the BOM are invisible or terminal-hostile,
 * so they are spelled `\u{XXXX}`; every other character — including printable
 * non-ASCII — passes through verbatim.
 */
export function visibleText(text) {
    let out = "";
    for (const ch of text) {
        const cp = ch.codePointAt(0);
        if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || cp === 0xfeff) {
            out += `\\u{${cp.toString(16)}}`;
        }
        else {
            out += ch;
        }
    }
    return out;
}
/**
 * Convert a 0-based character offset in `source` to 1-based line and column numbers.
 */
export function offsetToLineCol(source, offset) {
    const clamped = Math.max(0, Math.min(offset, source.length));
    let line = 1;
    let col = 1;
    for (let i = 0; i < clamped; i++) {
        if (source.charCodeAt(i) === 10) {
            line++;
            col = 1;
        }
        else {
            col++;
        }
    }
    return { line, col };
}
/**
 * Format a diagnostic with file location and a single-line source snippet.
 */
export function formatDiagnostic(source, diag, filename) {
    const loc = offsetToLineCol(source, diag.start);
    const headerPrefix = filename ? `${filename}:${loc.line}:${loc.col}: ` : `${loc.line}:${loc.col}: `;
    const codeSuffix = diag.code ? `[${diag.code}]` : "";
    const header = `${headerPrefix}${diag.severity}${codeSuffix}: ${diag.message}`;
    const lines = source.split("\n");
    const lineText = lines[loc.line - 1];
    if (lineText === undefined) {
        return header;
    }
    const endLoc = offsetToLineCol(source, Math.max(diag.end, diag.start));
    const caretCount = endLoc.line === loc.line
        ? Math.max(1, endLoc.col - loc.col)
        : Math.max(1, lineText.length - loc.col + 1);
    const lineNumStr = String(loc.line);
    const gutterPad = " ".repeat(lineNumStr.length);
    const caretPad = " ".repeat(Math.max(0, loc.col - 1));
    const carets = "^".repeat(caretCount);
    return `${header}\n${gutterPad} |\n${lineNumStr} | ${lineText}\n${gutterPad} | ${caretPad}${carets}`;
}
//# sourceMappingURL=span.js.map