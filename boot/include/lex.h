// lex.h — the lexical layer (B1.1/B1.2).
//
// Law (spec syntax §1–§2):
//   - spans are byte offsets into the file's normalized (\n-only)
//     text; `lex_normalize` rewrites \r\n → \n and validates UTF-8
//     (invalid UTF-8 is a diagnostic, not a crash)
//   - comments never form tokens: they are recorded in a side-table
//     (line + byte span into the normalized text) for fmt's replay
//   - keywords are the final 0.1.0 set — `new` is not among them,
//     `panic` and `make` are reserved syntax words
//   - numbers: dec/hex/bin with `_` strictly between same-base
//     digits (the restrictive reading of "underscores separate
//     digits"); a number immediately followed by an identifier
//     character is malformed; a value that cannot fit u64 (every
//     integer type is narrower) or a float that rounds to ±inf or
//     to zero from a nonzero mantissa is out of range — it can fit
//     no consumer, so the lexer owns the error
//   - strings: single-line with exactly the escape set; triple-
//     quoted fully verbatim to the FIRST subsequent `"""`
//
// Diagnostics (B1.2 catalog): "unknown escape …", "unterminated
// string literal", "unterminated triple-quoted string literal",
// "raw newline in single-line string literal", "malformed \\x
// escape", "malformed \\u escape", "invalid code point in \\u
// escape", "stray character …", "misplaced '_' in number literal",
// "malformed number literal", "unknown integer suffix '<run>'"
// (CUT 11c — ints only; floats keep the malformed text),
// "integer literal out of range",
// "float literal out of range", "source is not valid UTF-8",
// "malformed binary literal", "malformed hex literal", "malformed
// exponent".

#ifndef LEX_H
#define LEX_H

#include "rho.h"

typedef enum {
    T_EOF = 0,
    // literals
    T_INT, T_FLOAT, T_STRING,
    T_TRUE, T_FALSE,
    // names and keywords
    T_IDENT,
    T_FN, T_LET, T_MUT, T_CONST, T_STATIC, T_EXTERN, T_STRUCT, T_ENUM,
    T_TRAIT, T_IMPL, T_FOR, T_DYN, T_TEST, T_USE, T_PUB, T_AS,
    T_TYPE,     // W.0.4.0 §30: associated type seats
    T_WHERE,    // A1 (0.4.0): the where clause — syntax §4.1
    T_IF, T_ELSE, T_WHILE, T_LOOP, T_MATCH, T_RETURN, T_DEFER,
    T_BECOME,   // W.0.2.3i3: the guaranteed tail call
    T_BREAK, T_CONTINUE, T_PANIC, T_MAKE, T_NULL, T_SELFTY, T_WEAK,
    // builtin type names (reserved words)
    T_I8, T_I16, T_I32, T_I64, T_U8, T_U16, T_U32, T_U64, T_USIZE,
    T_F32, T_F64, T_BOOLTY, T_STRINGTY,
    // punctuation and operators
    T_LP, T_RP, T_LBRACE, T_RBRACE, T_LBRACK, T_RBRACK,
    T_COMMA, T_SEMI, T_COLON, T_DOT, T_DOTDOT, T_ELLIPSIS,
    T_DOTDOTEQ,  // A5 (0.4.0): the closed range — a..=b
    T_ARROW, T_FATARROW,
    T_PLUS, T_MINUS, T_STAR, T_SLASH, T_PERCENT,
    T_AMP, T_PIPE, T_CARET, T_TILDE, T_BANG,
    T_SHL, T_SHR,
    T_LT, T_GT, T_LE, T_GE, T_EQEQ, T_NE,
    T_EQ,                       // '=' — assignment (statement level)
    T_PLUSEQ, T_MINUSEQ, T_STAREQ, T_SLASHEQ, T_MODEQ,
    T_ANDEQ, T_OREQ, T_XOREQ, T_SHLEQ, T_SHREQ,
    T_AMPAMP, T_PIPEPIPE,
    T_QUESTION,
    T_ATTR,     // W.0.4.0 §31: the attribute opener '#[' — the
                // one attribute seat repr(C) rides; '#' alone
                // keeps the stray-character refusal
    T_V128TY,   // W.0.2.3j: the v128 builtin type name
    T_LABEL,    // B3 (W.R19): the label sigil — 'outer: (syntax §6.2;
                // rho has no char literal, so the apostrophe owns
                // the label namespace)
} TokenKind;

const char *tok_str(TokenKind k);

typedef struct {
    TokenKind kind;
    Span span;
    Sym ident;              // T_IDENT; T_INT reuses it for the CUT 11c
                            // width suffix ("0usize" — SYM_NONE if bare)
    u64 ival;               // T_INT — non-negative; '-' is an operator
    double fval;            // T_FLOAT
    const char *sval;       // T_STRING — decoded bytes (arena)
    usize slen;             // NUL never terminates a string
    bool triple;            // triple-quoted source form (fmt replay)
} Token;

// A comment: byte span [off, off+len) into the normalized text,
// starting at '//', excluding the newline. Line is 1-based.
typedef struct {
    u32 line, off, len;
} Comment;

// Normalize \r\n → \n and validate UTF-8. Returns an arena copy, or
// NULL after recording the diagnostic.
char *lex_normalize(const char *src);

// Lex normalized `text` (as returned by lex_normalize) into a
// T_EOF-terminated token array plus the comment side-table.
// Returns false when diagnostics were recorded; recovery keeps
// lexing past recoverable errors so several can report at once.
bool lex(const char *fname, const char *text, Token **toks,
         Comment **comments);

#endif // LEX_H
