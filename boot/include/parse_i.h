// parse_i.h — internal parser cursor helpers, shared by parse.c and
// pexpr.c. Not part of the public parse surface (parse.h).

#ifndef PARSE_I_H
#define PARSE_I_H

#include "parse.h"

Token *pc_peek(Pc *pc);
Token *pc_peek_at(Pc *pc, size_t ahead);
Token *pc_advance(Pc *pc);
bool pc_at(Pc *pc, TokKind k);
bool pc_eat(Pc *pc, TokKind k);
Span pc_prev_end(Pc *pc);
void pc_expect(Pc *pc, TokKind k, const char *what);
Sym pc_expect_ident(Pc *pc, const char *what);

// Shared grammar pieces (parse.c) used by pexpr.c:
void parse_params(Pc *pc, Param **out, size_t *nout);
MatchArm *parse_arms(Pc *pc, size_t *narms);

#define NEW(pc_, T) ((T *)arena_zalloc((pc_)->ar, sizeof(T), 8))
#define peek(pc) pc_peek(pc)
#define peek_at(pc, a) pc_peek_at(pc, a)
#define advance(pc) pc_advance(pc)
#define at(pc, k) pc_at(pc, k)
#define eat(pc, k) pc_eat(pc, k)
#define prev_end(pc) pc_prev_end(pc)
#define expect(pc, k, w) pc_expect(pc, k, w)
#define expect_ident(pc, w) pc_expect_ident(pc, w)

#define APUSH(pc_, arr, n, x) APUSH_AR((pc_)->ar, arr, n, x)

#endif // PARSE_I_H
