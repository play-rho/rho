// parse_i.h — parser internals shared by parse.c and pexpr.c.

#ifndef PARSE_I_H
#define PARSE_I_H

#include "parse.h"
#include "diag.h"

typedef struct {
    Token *toks;
    usize pos;
    const char *fname;
    const char *text;      // normalized source (for end_line stamps)
    Comment *comments;
    bool ok;
    // Set while parsing an if/while condition or match scrutinee:
    // a struct literal at this level must be parenthesized (syntax
    // §6.2) — its braces are indistinguishable from the block's.
    // Cleared for the duration of any bracketed descent (paren,
    // call args, index/slice, struct-literal fields, make args).
    bool no_struct_lit;
} P;

Token *p_cur(P *p);
TokenKind p_kind(P *p);
bool p_at(P *p, TokenKind k);
bool p_eat(P *p, TokenKind k);
Token *p_expect(P *p, TokenKind k, const char *what);
Sym p_expect_ident(P *p, const char *what);
Node *p_new(P *p, NodeKind kind);
void p_stamp_end(P *p, Node *n);          // B2.3 end_line stamp
void p_err(P *p, const char *fmt, ...)
    __attribute__((format(printf, 2, 3)));
void p_err_at(P *p, Token *t, const char *fmt, ...)
    __attribute__((format(printf, 3, 4)));

// parse.c (types and declarations; statements)
Ty *parse_type(P *p);
bool parse_params(P *p, Param **out, bool *variadic);
Node *parse_block(P *p);
Node *parse_stmt(P *p);
Node **parse_call_args(P *p, bool **arg_mut);   // after '(' consumed

// pexpr.c
Node *parse_expr(P *p);
Node *parse_pattern(P *p);               // single alternative (no '|')
Node *parse_or_pattern(P *p);

#endif // PARSE_I_H
