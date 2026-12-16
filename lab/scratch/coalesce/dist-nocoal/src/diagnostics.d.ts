/**
 * The compiler's diagnostic codes as data: one row per allocated code, with
 * the phase block it belongs to, the family it names, and what the family
 * covers. This module is the single source of truth for that surface. It is
 * pure data with zero imports (Node-free, browser-safe), so every consumer
 * can import it cheaply:
 *
 * - the drift census (`packages/compiler/test/diagnostics-codes.test.ts`)
 *   walks the compiled diagnostic surface and asserts the codes the compiler
 *   can emit match this table exactly, and that the spec pages document it;
 * - `rho doc`, the website and the playground read the same rows instead of
 *   a hand copy, so documentation and tooling agree by construction.
 *
 * Allocation policy (mirrored in `spec/overview.md` under "Diagnostics"):
 *
 * - Codes are grouped by phase into blocks: `E0001`-`E0009` lexing, `E0100`
 *   parsing, `E02xx` type checking and the project driver, `E0900` emission,
 *   `W02xx` checker warnings.
 * - Inside a block, each family holds exactly one code. The next new family
 *   takes the next unallocated number in its block; numbers are never
 *   reused and never skipped, so a block stays gap-free.
 * - `E0200` is the checker's fallback voice: general type, binding and
 *   statement errors, and anything a raise site does not place in a family.
 *   Every other checker family owns its code outright, and every raise site
 *   carries exactly one family code (or the fallback).
 * - `E0008` is phase-wide: it is the truncation note any phase appends when
 *   it stops reporting at `MAX_DIAGNOSTICS`, so it belongs to no family.
 * - Warning codes keep the same shape with a `W` prefix; `W0200` is the
 *   checker's warning voice, `W0201` names the naming-style lint (the
 *   first warning family to split out), and `W0202` names the deprecation
 *   lint for the legacy bare constructor builtins (the second). Warning
 *   families take the next unallocated number in the warning block under
 *   the same rules.
 */
/** One allocated diagnostic code and the family it names. */
export interface DiagnosticCodeInfo {
    code: string;
    /** The phase block the code belongs to. */
    phase: string;
    /** Short family name (one code per family inside a block). */
    family: string;
    /** What the family covers, phrased for the docs table. */
    summary: string;
    /** A representative message from the family, for the docs table. */
    example: string;
}
export declare const DIAGNOSTIC_CODES: readonly DiagnosticCodeInfo[];
//# sourceMappingURL=diagnostics.d.ts.map