// pexpr.c — expression parsing.
//
// The precedence ladder (spec/syntax.md §6.1), highest binding last:
//   || < && < | < ^ < & < (== !=) < (< <= > >=) < (<< >>) < (+ -)
//   < (* / %) < as < unary < postfix
// All binary levels are left-associative.

#include "parse_i.h"

static Expr *parse_primary(Pc *pc);

static Expr *mk(Pc *pc, ExprKind k, Span start) {
  Expr *e = NEW(pc, Expr);
  e->k = k;
  e->span = start;
  return e;
}

typedef struct {
  TokKind tok;
  OpKind op;
} OpPair;

// level 0 parses first (loosest); each level's operands are level+1.
static const OpPair k_levels[][5] = {
    {{T_OROR, OP_LOR}, {0, 0}, {0, 0}, {0, 0}, {0, 0}},
    {{T_ANDAND, OP_LAND}, {0, 0}, {0, 0}, {0, 0}, {0, 0}},
    {{T_PIPE, OP_OR}, {0, 0}, {0, 0}, {0, 0}, {0, 0}},
    {{T_CARET, OP_XOR}, {0, 0}, {0, 0}, {0, 0}, {0, 0}},
    {{T_AMP, OP_AND}, {0, 0}, {0, 0}, {0, 0}, {0, 0}},
    {{T_EQEQ, OP_EQ}, {T_NE, OP_NE}, {0, 0}, {0, 0}, {0, 0}},
    {{T_LT, OP_LT}, {T_GT, OP_GT}, {T_LE, OP_LE}, {T_GE, OP_GE}, {0, 0}},
    {{T_SHL, OP_SHL}, {T_SHR, OP_SHR}, {0, 0}, {0, 0}, {0, 0}},
    {{T_PLUS, OP_ADD}, {T_MINUS, OP_SUB}, {0, 0}, {0, 0}, {0, 0}},
    {{T_STAR, OP_MUL}, {T_SLASH, OP_DIV}, {T_PERCENT, OP_MOD}, {0, 0}, {0, 0}},
};
#define N_LEVELS 10

static Expr *parse_level(Pc *pc, int level);

Expr *parse_expr(Pc *pc) { return parse_level(pc, 0); }

static Expr *parse_as(Pc *pc);
static Expr *parse_postfix(Pc *pc);
static Expr *parse_block_as_expr(Pc *pc);

static Expr *parse_level(Pc *pc, int level) {
  if (level >= N_LEVELS) return parse_as(pc);
  Span start = pc->t->span;
  Expr *l = parse_level(pc, level + 1);
  for (;;) {
    const OpPair *hit = NULL;
    for (const OpPair *p = k_levels[level]; p->tok; p++) {
      if (at(pc, p->tok)) {
        hit = p;
        break;
      }
    }
    if (!hit) return l;
    advance(pc);
    Expr *r = parse_level(pc, level + 1);
    Expr *e = mk(pc, X_BIN, start);
    e->u.bin.op = hit->op;
    e->u.bin.l = l;
    e->u.bin.r = r;
    l = e;
  }
}

// `as` sits between the multiplicative level and unary: a chain of
// casts applies left to right ((e as T) as U).
static Expr *parse_as(Pc *pc) {
  Span start = pc->t->span;
  // unary
  Expr *e;
  switch (pc->t->kind) {
    case T_MINUS: {
      advance(pc);
      e = mk(pc, X_UN, start);
      e->u.un.op = OP_NEG;
      e->u.un.e = parse_as(pc);
      break;
    }
    case T_NOT: {
      advance(pc);
      e = mk(pc, X_UN, start);
      e->u.un.op = OP_NOT;
      e->u.un.e = parse_as(pc);
      break;
    }
    case T_STAR: {
      advance(pc);
      e = mk(pc, X_UN, start);
      e->u.un.op = OP_DEREF;
      e->u.un.e = parse_as(pc);
      break;
    }
    case T_TILDE: {
      advance(pc);
      e = mk(pc, X_UN, start);
      e->u.un.op = OP_BNOT;
      e->u.un.e = parse_as(pc);
      break;
    }
    default:
      e = parse_postfix(pc);
      break;
  }
  while (at(pc, T_AS)) {
    advance(pc);
    Expr *c = mk(pc, X_AS, start);
    c->u.as_.e = e;
    c->u.as_.to = parse_type(pc);
    e = c;
  }
  return e;
}

// ------------------------------------------------------------- postfix

static CallArg parse_one_arg(Pc *pc) {
  CallArg a = {.span = pc->t->span};
  if (at(pc, T_MUT)) {
    advance(pc);
    a.mut = true;
    a.val = parse_expr(pc);
    return a;
  }
  // named argument: ident ':' expr (an expression can never contain a
  // bare ':' so this is unambiguous)
  if (at(pc, T_IDENT) && peek_at(pc, 1)->kind == T_COLON) {
    a.named = true;
    a.name = pc->t->sval;
    advance(pc);
    advance(pc);
    a.val = parse_expr(pc);
    return a;
  }
  a.val = parse_expr(pc);
  return a;
}

static Expr *parse_postfix(Pc *pc) {
  Span start = pc->t->span;
  Expr *e = parse_primary(pc);
  for (;;) {
    if (at(pc, T_DOT)) {
      advance(pc);
      Expr *f = mk(pc, X_FIELD, start);
      f->u.field.base = e;
      f->u.field.name = expect_ident(pc, "field or method name after '.'");
      e = f;
      continue;
    }
    if (at(pc, T_LPAREN)) {
      advance(pc);
      Expr *c = mk(pc, X_CALL, start);
      c->u.call.callee = e;
      while (!at(pc, T_RPAREN)) {
        CallArg a = parse_one_arg(pc);
        CallArg *stored = NEW(pc, CallArg);
        *stored = a;
        APUSH(pc, c->u.call.args, c->u.call.nargs, *stored);
        if (!eat(pc, T_COMMA)) break;
      }
      expect(pc, T_RPAREN, "to close call arguments");
      e = c;
      continue;
    }
    if (at(pc, T_LBRACK)) {
      advance(pc);
      Expr *lo = NULL, *hi = NULL;
      if (!at(pc, T_DOTDOT)) lo = parse_expr(pc);
      if (at(pc, T_DOTDOT)) {
        advance(pc);
        if (!at(pc, T_RBRACK)) hi = parse_expr(pc);
        Expr *sl = mk(pc, X_SLICE, start);
        sl->u.slice.base = e;
        sl->u.slice.lo = lo;
        sl->u.slice.hi = hi;
        e = sl;
        expect(pc, T_RBRACK, "to close slice");
      } else {
        if (!lo)
          d_err(pc->t->span, "empty index brackets (did you mean a slice?)");
        Expr *ix = mk(pc, X_INDEX, start);
        ix->u.index.base = e;
        ix->u.index.idx = lo;
        e = ix;
        expect(pc, T_RBRACK, "to close index");
      }
      continue;
    }
    if (at(pc, T_QUESTION)) {
      advance(pc);
      Expr *q = mk(pc, X_Q, start);
      q->u.q.e = e;
      e = q;
      continue;
    }
    return e;
  }
}

// ------------------------------------------------------------- primary

static Expr *parse_if_expr(Pc *pc) {
  Span start = pc->t->span;
  expect(pc, T_IF, "'if'");
  Expr *e = mk(pc, X_IF, start);
  e->u.if_.cond = parse_expr(pc);
  e->u.if_.then = parse_block_as_expr(pc);
  if (!eat(pc, T_ELSE))
    d_err(start, "an if expression requires an else branch");
  if (at(pc, T_IF)) {
    e->u.if_.els = parse_if_expr(pc);
  } else {
    e->u.if_.els = parse_block_as_expr(pc);
  }
  return e;
}

// A block in expression position: its tail expression is its value.
Expr *parse_block_as_expr(Pc *pc) {
  Span start = pc->t->span;
  Block *b = parse_block(pc);
  Expr *e = mk(pc, X_BLOCK, start);
  e->u.block.b = b;
  return e;
}

static Expr *parse_match_expr(Pc *pc) {
  Span start = pc->t->span;
  expect(pc, T_MATCH, "'match'");
  Expr *e = mk(pc, X_MATCH, start);
  e->u.match.scrut = parse_expr(pc);
  expect(pc, T_LBRACE, "'{' to open match arms");
  e->u.match.arms = parse_arms(pc, &e->u.match.narms);
  expect(pc, T_RBRACE, "'}' to close match");
  return e;
}

static Expr *parse_closure(Pc *pc) {
  Span start = pc->t->span;
  expect(pc, T_FN, "'fn'");
  Expr *e = mk(pc, X_CLOSURE, start);
  parse_params(pc, &e->u.closure.params, &e->u.closure.nparams);
  if (eat(pc, T_ARROW)) e->u.closure.ret = parse_type(pc);
  e->u.closure.body = parse_block(pc);
  return e;
}

static Expr *parse_new(Pc *pc) {
  Span start = pc->t->span;
  expect(pc, T_NEW, "'new'");
  Expr *e = mk(pc, X_NEW, start);
  e->u.new_.ty = parse_type(pc);
  expect(pc, T_LBRACE, "'{' to open constructor fields");
  while (!at(pc, T_RBRACE)) {
    FieldInit f = {.name = expect_ident(pc, "field name")};
    expect(pc, T_COLON, "':' after field name");
    f.val = parse_expr(pc);
    FieldInit *stored = NEW(pc, FieldInit);
    *stored = f;
    APUSH(pc, e->u.new_.fields, e->u.new_.nfields, *stored);
    if (!eat(pc, T_COMMA)) break;
  }
  expect(pc, T_RBRACE, "to close constructor");
  return e;
}

static Expr *parse_primary(Pc *pc) {
  Span start = pc->t->span;
  switch (pc->t->kind) {
    case T_INT: {
      Expr *e = mk(pc, X_INT, start);
      e->u.lint.v = pc->t->ival;
      e->u.lint.oom = pc->t->oom;
      advance(pc);
      return e;
    }
    case T_FLOAT: {
      Expr *e = mk(pc, X_FLOAT, start);
      e->u.lfloat.v = pc->t->fval;
      // keep the raw spelling for the fit law (round-to-zero detection)
      size_t n = 0;
      while (start.off + n < start.f->len) {
        char c = start.f->text[start.off + n];
        if (c == '(' || c == ')' || c == ',' || c == ';' || c == ' ' ||
            c == '\n' || c == '\t' || c == ']' || c == '}')
          break;
        n++;
      }
      e->u.lfloat.text = sym_intern(pc->ar, start.f->text + start.off, n);
      advance(pc);
      return e;
    }
    case T_TRUE:
    case T_FALSE: {
      Expr *e = mk(pc, X_BOOL, start);
      e->u.lbool.v = pc->t->kind == T_TRUE;
      advance(pc);
      return e;
    }
    case T_STRING: {
      Expr *e = mk(pc, X_STRING, start);
      e->u.lstr.v = pc->t->sval;
      e->u.lstr.len = pc->t->slen;
      e->u.lstr.raw = pc->t->raw;
      advance(pc);
      return e;
    }
    case T_SELF: {
      // `self` inside methods is an ordinary identifier to the checker
      Expr *e = mk(pc, X_IDENT, start);
      e->u.ident.name = sym_cstr(pc->ar, "self");
      advance(pc);
      return e;
    }
    case T_WEAK: {
      // `weak.from(p)` parses as a virtual ident named "weak"; only
      // the .from member exists (the checker enforces it)
      if (peek_at(pc, 1)->kind != T_DOT) {
        d_err(pc->t->span, "expected 'weak.from(...)'");
      }
      Expr *e = mk(pc, X_IDENT, start);
      e->u.ident.name = sym_cstr(pc->ar, "weak");
      advance(pc);
      return e;
    }
    case T_IDENT: {
      // make([]T, n) — the builtin allocation form reserves the
      // `make([` shape; a user function may still own the name `make`.
      if (pc->t->sval == sym_cstr(pc->ar, "make") &&
          peek_at(pc, 1)->kind == T_LPAREN &&
          peek_at(pc, 2)->kind == T_LBRACK &&
          peek_at(pc, 3)->kind == T_RBRACK) {
        advance(pc); // make
        advance(pc); // (
        Expr *e = mk(pc, X_MAKE, start);
        e->u.make_.elem = parse_type(pc); // []T
        expect(pc, T_COMMA, "between element type and count in make");
        e->u.make_.count = parse_expr(pc);
        expect(pc, T_RPAREN, "to close make");
        return e;
      }
      Expr *e = mk(pc, X_IDENT, start);
      e->u.ident.name = pc->t->sval;
      advance(pc);
      return e;
    }
    case T_LPAREN: {
      advance(pc);
      Expr *e = parse_expr(pc);
      expect(pc, T_RPAREN, "to close parenthesis");
      return e;
    }
    case T_NEW: return parse_new(pc);
    case T_IF: return parse_if_expr(pc);
    case T_MATCH: return parse_match_expr(pc);
    case T_FN: return parse_closure(pc);
    case T_LBRACK: {
      advance(pc);
      Expr *e = mk(pc, X_ARRAY, start);
      while (!at(pc, T_RBRACK)) {
        APUSH(pc, e->u.array.items, e->u.array.nitems, parse_expr(pc));
        if (!eat(pc, T_COMMA)) break;
      }
      expect(pc, T_RBRACK, "to close slice literal");
      return e;
    }
    default:
      d_err(pc->t->span, "expected an expression, found %s",
            tok_spell(pc->t->kind));
  }
  return NULL;
}
