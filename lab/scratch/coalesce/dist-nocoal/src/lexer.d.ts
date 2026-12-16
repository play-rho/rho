/**
 * Lexical analyzer for rho.
 * Produces a flat token stream with exact source spans and collects diagnostics on invalid input.
 */
import { Diagnostic, Span } from "./span.js";
export type TokenKind = "Fn" | "Let" | "Mut" | "Struct" | "Enum" | "Match" | "If" | "Else" | "While" | "Return" | "Break" | "Continue" | "True" | "False" | "Pub" | "Import" | "Trait" | "Impl" | "For" | "As" | "Dyn" | "Extern" | "Ident" | "IntLit" | "FloatLit" | "StringLit" | "CharLit" | "Plus" | "Minus" | "Star" | "StarEq" | "Slash" | "SlashEq" | "Percent" | "PercentEq" | "EqEq" | "BangEq" | "Lt" | "LtEq" | "Gt" | "GtEq" | "AmpAmp" | "PipePipe" | "Amp" | "Pipe" | "Caret" | "Shl" | "Shr" | "AmpEq" | "PipeEq" | "CaretEq" | "ShlEq" | "ShrEq" | "Bang" | "Eq" | "PlusEq" | "MinusEq" | "Arrow" | "FatArrow" | "ColonColon" | "Dot" | "DotDot" | "DotDotEq" | "Comma" | "Colon" | "Semi" | "LParen" | "RParen" | "LBrace" | "RBrace" | "LBracket" | "RBracket" | "Question" | "Eof" | "Invalid";
export interface Token {
    kind: TokenKind;
    text: string;
    span: Span;
}
export interface LexResult {
    tokens: Token[];
    diagnostics: Diagnostic[];
}
/** A comment skipped by the lexer. `text` is the verbatim source slice. */
export interface CommentToken {
    text: string;
    start: number;
    end: number;
}
export declare const KEYWORDS: Readonly<Record<string, TokenKind>>;
/** One piece of a string token: literal text, or the source of an embedded expression. */
export interface InterpPiece {
    kind: "text" | "expr";
    /** Without the quotes, and without `${` and `}`. */
    text: string;
    /** Offset of `text` inside the token's text. */
    start: number;
}
/**
 * Split the text of a string token (quotes included) into its literal text and
 * embedded expressions.
 */
export declare function splitInterpolation(raw: string): InterpPiece[];
/**
 * Tokenize rho source text into a stream of tokens ending with `Eof`.
 * Comments are not tokens; when `onComment` is given it receives each one
 * in source order.
 */
export declare function tokenize(source: string, onComment?: (comment: CommentToken) => void): LexResult;
/**
 * Unescape the text between the quotes of a string literal.
 */
export declare function unescapeStringText(inner: string): string;
/**
 * Unescape the contents of a lexed StringLit token (including surrounding quotes).
 */
export declare function unescapeStringLiteral(raw: string): string;
/**
 * Unescape a lexed CharLit token into its Unicode scalar code point.
 */
export declare function unescapeCharLiteral(raw: string): number;
/**
 * List every comment in `source` in source order.
 * Comment-looking text inside string and character literals is not a comment.
 */
export declare function scanComments(source: string): CommentToken[];
//# sourceMappingURL=lexer.d.ts.map