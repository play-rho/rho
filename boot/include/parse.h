// parse.h — the parser surface (recursive descent over the token stream).

#ifndef PARSE_H
#define PARSE_H

#include "ast.h"

typedef struct {
  Arena *ar;
  Lexed *lx;
  Token *t;    // current token
  size_t pos;
  int depth;   // recursion guard
} Pc;

// Parses one whole file as a module. On error reports and aborts.
Module *parse_module(Arena *ar, Lexed *lx);

// Exposed for the formatter and tests:
TypeNode *parse_type(Pc *pc);
Expr *parse_expr(Pc *pc);
Block *parse_block(Pc *pc);
Pattern *parse_pattern(Pc *pc);

// Token helpers shared by parser and formatter:
bool tok_is(Token *t, TokKind k);
Sym tok_text(Pc *pc, Token *t); // identifier spelling as Sym

#endif // PARSE_H
