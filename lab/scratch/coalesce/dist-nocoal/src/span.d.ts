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
export type Severity = "error" | "warning";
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
}
export declare function makeSpan(start: number, end: number): Span;
export declare function mergeSpans(a: Span, b: Span): Span;
export declare function makeError(message: string, span: Span, code?: string): Diagnostic;
export declare function makeWarning(message: string, span: Span, code?: string): Diagnostic;
/**
 * Per-phase cap on reported diagnostics. Error recovery keeps diagnostics
 * proportional to the actual mistakes (one per bad token, statement, or
 * expression), so pathological input — a file of thousands of garbage
 * characters — would otherwise flood the user with thousands of near-duplicate
 * reports. Past the cap a phase drops further diagnostics and appends one
 * E0008 note saying the list was truncated; the caller fixes the first ones
 * and recompiles, exactly as with any other error.
 */
export declare const MAX_DIAGNOSTICS = 100;
/** Code of the truncation note (one law, shared by every phase). */
export declare const DIAGNOSTIC_LIMIT_CODE = "E0008";
/** The truncation note a phase appends when it hits `MAX_DIAGNOSTICS`. */
export declare function diagnosticLimitNote(): Diagnostic;
/**
 * Render `text` for embedding between quotes in a diagnostic message.
 * Control characters (C0, C1, DEL) and the BOM are invisible or terminal-hostile,
 * so they are spelled `\u{XXXX}`; every other character — including printable
 * non-ASCII — passes through verbatim.
 */
export declare function visibleText(text: string): string;
/**
 * Convert a 0-based character offset in `source` to 1-based line and column numbers.
 */
export declare function offsetToLineCol(source: string, offset: number): LineCol;
/**
 * Format a diagnostic with file location and a single-line source snippet.
 */
export declare function formatDiagnostic(source: string, diag: Diagnostic, filename?: string): string;
//# sourceMappingURL=span.d.ts.map