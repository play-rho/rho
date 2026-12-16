/**
 * Recursive-descent + Pratt expression parser for rho with error recovery.
 * Collects multiple diagnostics instead of aborting on the first syntax error.
 */
import { Module } from "./ast.js";
import { Diagnostic } from "./span.js";
export interface ParseResult {
    module: Module;
    diagnostics: Diagnostic[];
}
/**
 * Lex and parse rho source code into an AST Module plus all collected diagnostics.
 */
export declare function parse(source: string): ParseResult;
//# sourceMappingURL=parser.d.ts.map