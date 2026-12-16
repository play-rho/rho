/**
 * Deterministic source code formatter for rho.
 * 2-space indentation, clean spacing around operators/braces/items, idempotent.
 *
 * Comments are never dropped. Own-line comments stay attached above the
 * statement, item, field, variant or match arm that follows them; same-line
 * comments stay on the line they annotate. A comment the formatter cannot
 * place without moving it (for example inside an expression or a declaration
 * header) makes the whole source come back unchanged, reported through
 * `formatResult`.
 *
 * Lines longer than the print width (100 columns) break at the argument
 * lists of calls and declaration headers, at collection and struct
 * literals, and at the top-level operators of binary chains, whose
 * operators stay at the end of their line. Children of a broken form come
 * out one indent unit deeper with the trailing commas every other
 * multi-line container uses. A line whose overflow no break point can
 * shorten — a long string literal, a long import path, a bare identifier —
 * keeps its one-line form. A run of imports — consecutive `import` items
 * separated by nothing but whitespace and comments — is one canonical
 * block: sorted by the import path as written, with no empty lines
 * inside, each comment keeping the import it describes (see
 * `printImportRun`). Everything is still comment-gated: a comment the
 * printer cannot place leaves the source untouched.
 *
 * Zero Node-only dependencies for browser compatibility.
 */
import { Diagnostic } from "./span.js";
export interface FormatResult {
    /** The formatted text. Equal to the input when nothing was reformatted. */
    text: string;
    /** True when `text` differs from the input. */
    changed: boolean;
    /** Parse errors. Non-empty means the input was left untouched. */
    diagnostics: Diagnostic[];
    /**
     * Comments that cannot be printed without moving them. When non-zero the
     * input is returned untouched so that no comment is ever lost.
     */
    unplacedComments: number;
}
/** The column a logical line may not run past; `rho fmt` and the editors share it. */
export declare const FORMAT_WIDTH = 100;
/**
 * Format rho source code, reporting why nothing was reformatted when that
 * happens. The input is returned untouched when it has syntax errors or
 * holds a comment the printer cannot place.
 */
export declare function formatResult(source: string): FormatResult;
/**
 * Format valid rho source code deterministically.
 * Returns the original source unchanged if it contains syntax errors or a
 * comment the printer cannot place (see `formatResult`).
 */
export declare function format(source: string): string;
//# sourceMappingURL=format.d.ts.map