// parse.c — declarations, types, statements, patterns.
// Expressions live in pexpr.c; the shared cursor helpers live here.

#include "parse_i.h"

bool tok_is(Token *t, TokKind k) { return t->kind == k; }

Sym tok_text(Pc *pc, Token *t) {
  (void)pc;
  if (t->kind == T_IDENT) return t->sval;
  return NULL;
}

Token *pc_peek(Pc *pc) { return pc->t; }

Token *pc_peek_at(Pc *pc, size_t ahead) {
  size_t p = pc->pos + ahead;
  if (p >= pc->lx->ntoks) p = pc->lx->ntoks - 1;
  return &pc->lx->toks[p];
}

Token *pc_advance(Pc *pc) {
  Token *t = pc->t;
  if (pc->t->kind != T_EOF) {
    pc->pos++;
    pc->t = &pc->lx->toks[pc->pos];
  }
  return t;
}

bool pc_at(Pc *pc, TokKind k) { return pc->t->kind == k; }

bool pc_eat(Pc *pc, TokKind k) {
  if (pc_at(pc, k)) {
    pc_advance(pc);
    return true;
  }
  return false;
}

Span pc_prev_end(Pc *pc) {
  // span of the token just before the current one (end of a construct)
  size_t p = pc->pos > 0 ? pc->pos - 1 : 0;
  Span s = pc->lx->toks[p].span;
  if (s.f) s.off += 1;
  return s;
}

void pc_expect(Pc *pc, TokKind k, const char *what) {
  if (!pc_at(pc, k)) {
    d_err(pc->t->span, "expected %s, found %s", what, tok_spell(pc->t->kind));
  }
  pc_advance(pc);
}

Sym pc_expect_ident(Pc *pc, const char *what) {
  if (!pc_at(pc, T_IDENT))
    d_err(pc->t->span, "expected %s (an identifier), found %s", what,
          tok_spell(pc->t->kind));
  Sym s = pc->t->sval;
  pc_advance(pc);
  return s;
}

#define NEW(pc_, T) ((T *)arena_zalloc((pc_)->ar, sizeof(T), 8))
#define peek(pc) pc_peek(pc)
#define peek_at(pc, a) pc_peek_at(pc, a)
#define advance(pc) pc_advance(pc)
#define at(pc, k) pc_at(pc, k)
#define eat(pc, k) pc_eat(pc, k)
#define prev_end(pc) pc_prev_end(pc)
#define expect(pc, k, w) pc_expect(pc, k, w)
#define expect_ident(pc, w) pc_expect_ident(pc, w)

// ---------------------------------------------------------------- types

TypeNode *parse_type(Pc *pc) {
  Span start = pc->t->span;
  TypeNode *t = NEW(pc, TypeNode);
  t->span = start;
  switch (pc->t->kind) {
    case T_STAR: {
      advance(pc);
      t->k = TN_PTR;
      t->elem = parse_type(pc);
      break;
    }
    case T_QUESTION: {
      advance(pc);
      // ?T parses as Option[T] (one absence mechanism)
      t->k = TN_APP;
      t->name = sym_cstr(pc->ar, "Option");
      size_t na_ = 0;
      APUSH(pc, t->args, na_, parse_type(pc));
      t->nargs = na_;
      break;
    }
    case T_LBRACK: {
      advance(pc);
      expect(pc, T_RBRACK, "after []");
      t->k = TN_SLICE;
      t->elem = parse_type(pc);
      break;
    }
    case T_FN: {
      advance(pc);
      t->k = TN_FN;
      expect(pc, T_LPAREN, "after 'fn' in type");
      while (!at(pc, T_RPAREN)) {
        APUSH(pc, t->params, t->nparams, parse_type(pc));
        if (!eat(pc, T_COMMA)) break;
      }
      expect(pc, T_RPAREN, "to close parameter list");
      if (eat(pc, T_ARROW)) t->ret = parse_type(pc);
      break;
    }
    case T_DYN: {
      advance(pc);
      t->k = TN_DYN;
      t->name = expect_ident(pc, "trait name after 'dyn'");
      break;
    }
    case T_WEAK: {
      // weak[T]: the non-owning view over a box
      advance(pc);
      expect(pc, T_LBRACK, "to open weak's type argument");
      t->k = TN_WEAK;
      t->elem = parse_type(pc);
      expect(pc, T_RBRACK, "to close weak's type argument");
      break;
    }
    case T_SELF: {
      advance(pc);
      t->k = TN_APP;
      t->name = sym_cstr(pc->ar, "Self");
      break;
    }
    case T_I8: case T_I16: case T_I32: case T_I64:
    case T_U8: case T_U16: case T_U32: case T_U64: case T_USIZE:
    case T_F32: case T_F64: case T_BOOL: case T_STRING_KW: {
      static const struct { TokKind k; const char *n; } b[] = {
          {T_I8, "i8"},     {T_I16, "i16"},   {T_I32, "i32"}, {T_I64, "i64"},
          {T_U8, "u8"},     {T_U16, "u16"},   {T_U32, "u32"}, {T_U64, "u64"},
          {T_USIZE, "usize"}, {T_F32, "f32"}, {T_F64, "f64"}, {T_BOOL, "bool"},
          {T_STRING_KW, "string"},
      };
      for (size_t i = 0; i < sizeof b / sizeof b[0]; i++) {
        if (b[i].k == pc->t->kind) {
          t->k = TN_APP;
          t->name = sym_cstr(pc->ar, b[i].n);
          advance(pc);
          break;
        }
      }
      break;
    }
    case T_IDENT: {
      t->k = TN_APP;
      t->name = pc->t->sval;
      advance(pc);
      if (at(pc, T_LBRACK)) {
        advance(pc);
        while (!at(pc, T_RBRACK)) {
          APUSH(pc, t->args, t->nargs, parse_type(pc));
          if (!eat(pc, T_COMMA)) break;
        }
        expect(pc, T_RBRACK, "to close generic arguments");
      }
      break;
    }
    default:
      d_err(pc->t->span, "expected a type, found %s", tok_spell(pc->t->kind));
  }
  return t;
}

// ---------------------------------------------------------------- generics

static void parse_generics(Pc *pc, Bound ***out, size_t *nout) {
  expect(pc, T_LBRACK, "to open generics");
  if (at(pc, T_RBRACK))
    d_err(pc->t->span, "empty generics list");
  // Bounds grammar: once a ':' introduces a bound list, every
  // identifier up to ']' is a bound of that parameter — a comma never
  // returns to parameter position.
  bool bounds_mode = false;
  Bound *cur = NULL;
  while (!at(pc, T_RBRACK)) {
    Sym id = expect_ident(pc, bounds_mode ? "trait bound name" : "generic parameter name");
    if (bounds_mode && cur) {
      APUSH(pc, cur->bounds, cur->nbounds, id);
    } else {
      cur = NEW(pc, Bound);
      cur->name = id;
      APUSH(pc, *out, *nout, cur);
    }
    if (eat(pc, T_COLON)) {
      bounds_mode = true;
      continue; // the identifiers that follow are bounds of cur
    }
    if (!eat(pc, T_COMMA)) break;
  }
  expect(pc, T_RBRACK, "to close generics");
}

// ---------------------------------------------------------------- params

static Param parse_param(Pc *pc) {
  Param p = {0};
  p.span = pc->t->span;
  if (eat(pc, T_MUT)) p.is_mut = true;
  Sym name = expect_ident(pc, "parameter name");
  p.name = name;
  // bare receiver: `self` / `mut self` without a type annotation
  // (legal in trait sigs, impl methods, and dotted method decls)
  if (name == sym_cstr(pc->ar, "self") && !at(pc, T_COLON)) {
    p.bare_self = true;
    return p;
  }
  expect(pc, T_COLON, "after parameter name");
  p.ty = parse_type(pc);
  if (eat(pc, T_ELLIPSIS)) p.variadic = true;
  return p;
}

void parse_params(Pc *pc, Param **out, size_t *nout) {
  expect(pc, T_LPAREN, "to open parameters");
  while (!at(pc, T_RPAREN)) {
    Param p = parse_param(pc);
    Param *stored = NEW(pc, Param);
    *stored = p;
    APUSH(pc, *out, *nout, *stored);
    if (p.variadic) {
      if (!eat(pc, T_COMMA)) break;
      if (at(pc, T_RPAREN))
        d_err(p.span, "a variadic parameter must be the last parameter");
      continue;
    }
    if (!eat(pc, T_COMMA)) break;
  }
  expect(pc, T_RPAREN, "to close parameters");
  if (*nout > 0) {
    for (size_t i = 0; i + 1 < *nout; i++) {
      if ((*out)[i].variadic)
        d_err((*out)[i].span, "a variadic parameter must be the last parameter");
    }
  }
}

// ---------------------------------------------------------------- decls

static Decl *parse_fn_rest(Pc *pc, bool is_pub, Sym owner, Sym name, Span start);

// A function name position also accepts the builtin type words: the
// prelude spells `fn i32.to_str(self: i32) -> string`.
const char *tok_text_of(TokKind k);

static bool name_like(TokKind k) {
  switch (k) {
    case T_IDENT:
    case T_I8: case T_I16: case T_I32: case T_I64:
    case T_U8: case T_U16: case T_U32: case T_U64: case T_USIZE:
    case T_F32: case T_F64: case T_BOOL: case T_STRING_KW:
      return true;
    default:
      return false;
  }
}

static Sym parse_name(Pc *pc, const char *what) {
  if (!name_like(pc->t->kind))
    d_err(pc->t->span, "expected %s (an identifier), found %s", what,
          tok_spell(pc->t->kind));
  Sym s = pc->t->kind == T_IDENT
               ? pc->t->sval
               : sym_cstr(pc->ar, tok_text_of(pc->t->kind));
  advance(pc);
  return s;
}

static Decl *parse_decl(Pc *pc, bool is_pub) {
  Span start = pc->t->span;
  switch (pc->t->kind) {
    case T_FN: {
      advance(pc);
      Sym name = parse_name(pc, "function name");
      Sym owner = NULL;
      if (eat(pc, T_DOT)) owner = name, name = expect_ident(pc, "method name");
      return parse_fn_rest(pc, is_pub, owner, name, start);
    }
    case T_STRUCT: {
      advance(pc);
      Decl *d = NEW(pc, Decl);
      d->k = D_STRUCT;
      d->span = start;
      d->is_pub = is_pub;
      d->name = expect_ident(pc, "struct name");
      if (at(pc, T_LBRACK)) parse_generics(pc, &d->u.str.generics, &d->u.str.ngenerics);
      expect(pc, T_LBRACE, "to open struct body");
      while (!at(pc, T_RBRACE)) {
        FieldDef f = {.span = pc->t->span};
        f.name = expect_ident(pc, "field name");
        expect(pc, T_COLON, "after field name");
        f.ty = parse_type(pc);
        FieldDef *stored = NEW(pc, FieldDef);
        *stored = f;
        APUSH(pc, d->u.str.fields, d->u.str.nfields, *stored);
        if (!eat(pc, T_COMMA)) break;
      }
      expect(pc, T_RBRACE, "to close struct body");
      d->end = prev_end(pc);
      return d;
    }
    case T_ENUM: {
      advance(pc);
      Decl *d = NEW(pc, Decl);
      d->k = D_ENUM;
      d->span = start;
      d->is_pub = is_pub;
      d->name = expect_ident(pc, "enum name");
      if (at(pc, T_LBRACK)) parse_generics(pc, &d->u.enu.generics, &d->u.enu.ngenerics);
      expect(pc, T_LBRACE, "to open enum body");
      while (!at(pc, T_RBRACE)) {
        VariantDef v = {.span = pc->t->span};
        v.name = expect_ident(pc, "variant name");
        if (eat(pc, T_LPAREN)) {
          while (!at(pc, T_RPAREN)) {
            APUSH(pc, v.payload, v.npayload, parse_type(pc));
            if (!eat(pc, T_COMMA)) break;
          }
          expect(pc, T_RPAREN, "to close variant payload");
        } else if (eat(pc, T_LBRACE)) {
          while (!at(pc, T_RBRACE)) {
            FieldDef f = {.span = pc->t->span};
            f.name = expect_ident(pc, "variant field name");
            expect(pc, T_COLON, "after variant field name");
            f.ty = parse_type(pc);
            FieldDef *stored = NEW(pc, FieldDef);
            *stored = f;
            APUSH(pc, v.fields, v.nfields, *stored);
            if (!eat(pc, T_COMMA)) break;
          }
          expect(pc, T_RBRACE, "to close variant fields");
        }
        VariantDef *stored = NEW(pc, VariantDef);
        *stored = v;
        APUSH(pc, d->u.enu.variants, d->u.enu.nvariants, *stored);
        if (!eat(pc, T_COMMA)) break;
      }
      expect(pc, T_RBRACE, "to close enum body");
      d->end = prev_end(pc);
      return d;
    }
    case T_TRAIT: {
      advance(pc);
      Decl *d = NEW(pc, Decl);
      d->k = D_TRAIT;
      d->span = start;
      d->is_pub = is_pub;
      d->name = expect_ident(pc, "trait name");
      expect(pc, T_LBRACE, "to open trait body");
      while (!at(pc, T_RBRACE)) {
        TraitSig s = {.span = pc->t->span};
        expect(pc, T_FN, "method signature in trait body");
        s.name = expect_ident(pc, "method name");
        parse_params(pc, &s.params, &s.nparams);
        if (eat(pc, T_ARROW)) s.ret = parse_type(pc);
        TraitSig *stored = NEW(pc, TraitSig);
        *stored = s;
        APUSH(pc, d->u.trait.sigs, d->u.trait.nsigs, *stored);
        s.end = prev_end(pc);
        stored->end = s.end;
        if (!eat(pc, T_COMMA)) break;
      }
      expect(pc, T_RBRACE, "to close trait body");
      d->end = prev_end(pc);
      return d;
    }
    case T_IMPL: {
      advance(pc);
      Decl *d = NEW(pc, Decl);
      d->k = D_IMPL;
      d->span = start;
      d->name = sym_cstr(pc->ar, "(impl)");
      // impl Trait for Type { fns }
      Sym trait = expect_ident(pc, "trait name after 'impl'");
      expect(pc, T_FOR, "between trait and type");
      d->u.impl_.trait = trait;
      d->u.impl_.target = parse_type(pc);
      expect(pc, T_LBRACE, "to open impl body");
      while (!at(pc, T_RBRACE)) {
        expect(pc, T_FN, "function in impl body");
        Sym mname = parse_name(pc, "method name");
        Sym mowner = NULL;
        if (eat(pc, T_DOT)) mowner = mname, mname = expect_ident(pc, "method name");
        Decl *f = parse_fn_rest(pc, false, mowner, mname, pc->lx->toks[pc->pos > 0 ? pc->pos - 1 : 0].span);
        APUSH(pc, d->u.impl_.fns, d->u.impl_.nfns, f);
      }
      expect(pc, T_RBRACE, "to close impl body");
      d->end = prev_end(pc);
      return d;
    }
    case T_CONST: {
      advance(pc);
      Decl *d = NEW(pc, Decl);
      d->k = D_CONST;
      d->span = start;
      d->is_pub = is_pub;
      d->name = expect_ident(pc, "const name");
      if (eat(pc, T_COLON)) d->u.const_.ty = parse_type(pc);
      expect(pc, T_ASSIGN, "in const declaration");
      d->u.const_.init = parse_expr(pc);
      expect(pc, T_SEMI, "after const initializer");
      d->end = prev_end(pc);
      return d;
    }
    case T_STATIC: {
      advance(pc);
      Span st = pc->t->span;
      expect(pc, T_MUT, "'static mut' (the only static form)");
      Decl *d = NEW(pc, Decl);
      d->k = D_STATIC;
      d->span = start;
      d->name = expect_ident(pc, "static name");
      expect(pc, T_COLON, "after static name");
      d->u.static_.ty = parse_type(pc);
      expect(pc, T_ASSIGN, "in static declaration");
      d->u.static_.init = parse_expr(pc);
      expect(pc, T_SEMI, "after static initializer");
      d->end = prev_end(pc);
      (void)st;
      return d;
    }
    case T_EXTERN: {
      advance(pc);
      Decl *d = NEW(pc, Decl);
      d->k = D_EXTERN;
      d->span = start;
      d->is_pub = is_pub;
      d->name = expect_ident(pc, "extern name");
      expect(pc, T_COLON, "after extern name");
      d->u.extern_.ty = parse_type(pc);
      if (d->u.extern_.ty->k != TN_FN)
        d_err(d->u.extern_.ty->span, "an extern declaration needs a fn type");
      expect(pc, T_SEMI, "after extern declaration");
      d->end = prev_end(pc);
      return d;
    }
    case T_USE: {
      advance(pc);
      Decl *d = NEW(pc, Decl);
      d->k = D_USE;
      d->span = start;
      d->is_pub = is_pub;
      d->name = sym_cstr(pc->ar, "(use)");
      UsePath up = {0};
      for (;;) {
        Sym seg = expect_ident(pc, "use path segment");
        APUSH(pc, up.segs, up.nsegs, seg);
        if (!eat(pc, T_DOT)) break;
        if (at(pc, T_STAR)) { // pub use sub.*;
          if (!is_pub)
            d_err(pc->t->span, "the '.*' re-export form is only legal in 'pub use'");
          advance(pc);
          up.star = true;
          break;
        }
        if (at(pc, T_LBRACE)) { // brace sugar
          advance(pc);
          if (at(pc, T_RBRACE))
            d_err(pc->t->span, "empty use brace list");
          while (!at(pc, T_RBRACE)) {
            UseItem it = {0};
            it.item = expect_ident(pc, "item name in use braces");
            if (eat(pc, T_AS)) it.alias = expect_ident(pc, "alias name");
            APUSH(pc, up.items, up.nitems, it);
            if (!eat(pc, T_COMMA)) break;
          }
          expect(pc, T_RBRACE, "to close use braces");
          break;
        }
      }
      if (!up.star && at(pc, T_AS)) {
        advance(pc);
        up.alias = expect_ident(pc, "alias after 'as'");
      }
      expect(pc, T_SEMI, "after use statement");
      d->u.use_.path = up;
      d->end = prev_end(pc);
      return d;
    }
    case T_TEST: {
      advance(pc);
      Decl *d = NEW(pc, Decl);
      d->k = D_TEST;
      d->span = start;
      if (!at(pc, T_STRING))
        d_err(pc->t->span, "expected a test name string, found %s",
              tok_spell(pc->t->kind));
      d->u.test_.name = sym_intern(pc->ar, pc->t->sval, pc->t->slen);
      advance(pc);
      d->u.test_.body = parse_block(pc);
      d->end = prev_end(pc);
      return d;
    }
    default:
      d_err(pc->t->span, "expected a declaration, found %s",
            tok_spell(pc->t->kind));
  }
  return NULL;
}

static Decl *parse_fn_rest(Pc *pc, bool is_pub, Sym owner, Sym name, Span start) {
  Decl *d = NEW(pc, Decl);
  d->k = D_FN;
  d->span = start;
  d->is_pub = is_pub;
  d->owner = owner;
  d->name = name;
  if (at(pc, T_LBRACK)) parse_generics(pc, &d->u.fn.generics, &d->u.fn.ngenerics);
  parse_params(pc, &d->u.fn.params, &d->u.fn.nparams);
  if (eat(pc, T_ARROW)) d->u.fn.ret = parse_type(pc);
  d->u.fn.body = parse_block(pc);
  for (size_t i = 0; i < d->u.fn.nparams; i++)
    if (d->u.fn.params[i].variadic) d->u.fn.variadic = true;
  d->end = prev_end(pc);
  return d;
}

// ---------------------------------------------------------------- patterns

// Parses a pattern alternative (one `pattern` of the or-pattern).
Pattern *parse_pattern(Pc *pc) {
  Span start = pc->t->span;
  Pattern *p = NEW(pc, Pattern);
  p->span = start;
  switch (pc->t->kind) {
    case T_INT: case T_FLOAT: case T_TRUE: case T_FALSE: case T_STRING: {
      p->k = P_LIT;
      p->u.lit.lit = NEW(pc, Expr);
      Expr *e = p->u.lit.lit;
      e->span = start;
      e->end = start;
      switch (pc->t->kind) {
        case T_INT:
          e->k = X_INT;
          e->u.lint.v = pc->t->ival;
          e->u.lint.oom = pc->t->oom;
          break;
        case T_FLOAT:
          e->k = X_FLOAT;
          e->u.lfloat.v = pc->t->fval;
          break;
        case T_TRUE: case T_FALSE:
          e->k = X_BOOL;
          e->u.lbool.v = pc->t->kind == T_TRUE;
          break;
        case T_STRING:
          e->k = X_STRING;
          e->u.lstr.v = pc->t->sval;
          e->u.lstr.len = pc->t->slen;
          e->u.lstr.raw = pc->t->raw;
          break;
        default: break;
      }
      advance(pc);
      return p;
    }
    case T_IDENT: {
      Sym first = pc->t->sval;
      advance(pc);
      if (first == sym_cstr(pc->ar, "_") && !at(pc, T_DOT)) {
        p->k = P_WILD;
        return p;
      }
      // path: seg(.seg)* then optional (patterns) or { binders }
      Sym segs[16];
      size_t nsegs = 0;
      Sym cur = first;
      for (;;) {
        if (nsegs == 16)
          d_err(start, "pattern path too deep");
        segs[nsegs++] = cur;
        if (at(pc, T_DOT)) {
          advance(pc);
          cur = expect_ident(pc, "path segment after '.'");
          continue;
        }
        break;
      }
      if (at(pc, T_LPAREN)) {
        advance(pc);
        p->k = P_TUPLE;
        p->u.tuple.nsegs = nsegs;
        p->u.tuple.segs = arena_dup(pc->ar, segs, nsegs * sizeof(Sym));
        while (!at(pc, T_RPAREN)) {
          APUSH(pc, p->u.tuple.items, p->u.tuple.nitems, parse_pattern(pc));
          if (!eat(pc, T_COMMA)) break;
        }
        expect(pc, T_RPAREN, "to close pattern payload");
      } else if (at(pc, T_LBRACE)) {
        advance(pc);
        p->k = P_BRACED;
        p->u.braced.nsegs = nsegs;
        p->u.braced.segs = arena_dup(pc->ar, segs, nsegs * sizeof(Sym));
        while (!at(pc, T_RBRACE)) {
          PatField f = {0};
          f.name = expect_ident(pc, "binder or field name");
          if (eat(pc, T_COLON)) f.pat = parse_pattern(pc);
          PatField *stored = NEW(pc, PatField);
          *stored = f;
          APUSH(pc, p->u.braced.fields, p->u.braced.nfields, *stored);
          if (!eat(pc, T_COMMA)) break;
        }
        expect(pc, T_RBRACE, "to close pattern fields");
      } else {
        if (nsegs == 1) {
          p->k = P_BIND;
          p->u.bind.name = first;
        } else {
          // a full path without payload: a unit-variant pattern
          p->k = P_TUPLE;
          p->u.tuple.nsegs = nsegs;
          p->u.tuple.segs = arena_dup(pc->ar, segs, nsegs * sizeof(Sym));
          p->u.tuple.nitems = 0;
        }
      }
      return p;
    }
    default:
      d_err(pc->t->span, "expected a pattern, found %s", tok_spell(pc->t->kind));
  }
  return p;
}

// ---------------------------------------------------------------- statements

static OpKind op_assign_of(TokKind k) {
  switch (k) {
    case T_PLUSEQ: return OP_ADD;
    case T_MINUSEQ: return OP_SUB;
    case T_STAREQ: return OP_MUL;
    case T_SLASHEQ: return OP_DIV;
    case T_PCTEQ: return OP_MOD;
    case T_AMPEQ: return OP_AND;
    case T_PIPEEQ: return OP_OR;
    case T_CARETEQ: return OP_XOR;
    case T_SHLEQ: return OP_SHL;
    case T_SHREQ: return OP_SHR;
    default: return OP_ADD;
  }
}

static Stmt *parse_stmt(Pc *pc);

Block *parse_block(Pc *pc) {
  Span start = pc->t->span;
  expect(pc, T_LBRACE, "'{' to open a block");
  Block *b = NEW(pc, Block);
  b->span = start;
  while (!at(pc, T_RBRACE) && !at(pc, T_EOF)) {
    if (at(pc, T_SEMI))
      d_err(pc->t->span, "empty statements (';') are not part of a block");
    Stmt *s = parse_stmt(pc);
    if (s->sem == (void *)1) {
      // statement ended at '}': the block's tail expression
      b->tail = s->u.expr.e;
      break;
    }
    APUSH(pc, b->stmts, b->nstmts, s);
  }
  expect(pc, T_RBRACE, "'}' to close the block");
  b->end = prev_end(pc);
  return b;
}

MatchArm *parse_arms(Pc *pc, size_t *narms) {
  MatchArm *arms = NULL;
  while (!at(pc, T_RBRACE)) {
    MatchArm a = {.span = pc->t->span};
    for (;;) {
      APUSH(pc, a.alts, a.nalts, parse_pattern(pc));
      if (!eat(pc, T_PIPE)) break;
    }
    if (eat(pc, T_IF)) a.guard = parse_expr(pc);
    expect(pc, T_FATARROW, "'=>' after match arm pattern");
    if (at(pc, T_LBRACE)) {
      a.body = parse_block(pc);
    } else {
      a.expr = parse_expr(pc);
    }
    a.end = prev_end(pc);
    MatchArm *stored = NEW(pc, MatchArm);
    *stored = a;
    APUSH(pc, arms, *narms, *stored);
    if (!eat(pc, T_COMMA)) {
      // arms are comma-separated; a newline is not a separator
      if (!at(pc, T_RBRACE))
        d_err(pc->t->span, "expected ',' or '}' after match arm, found %s",
              tok_spell(pc->t->kind));
    }
  }
  return arms;
}

static Stmt *parse_stmt(Pc *pc) {
  Span start = pc->t->span;
  Stmt *s = NEW(pc, Stmt);
  s->span = start;
  switch (pc->t->kind) {
    case T_LET: {
      advance(pc);
      s->k = S_LET;
      s->u.let_.is_mut = eat(pc, T_MUT);
      s->u.let_.name = expect_ident(pc, "binding name");
      if (eat(pc, T_COLON)) s->u.let_.ty = parse_type(pc);
      expect(pc, T_ASSIGN, "'=' in let statement");
      s->u.let_.init = parse_expr(pc);
      expect(pc, T_SEMI, "';' after let initializer");
      s->end = prev_end(pc);
      return s;
    }
    case T_IF: {
      advance(pc);
      s->k = S_IF;
      s->u.if_.cond = parse_expr(pc);
      s->u.if_.then = parse_block(pc);
      if (eat(pc, T_ELSE)) {
        if (at(pc, T_IF)) {
          s->u.if_.else_if = parse_stmt(pc); // else-if chain
        } else {
          s->u.if_.else_block = parse_block(pc);
        }
      }
      eat(pc, T_SEMI); // tolerate a stray ';' after }
      s->end = prev_end(pc);
      return s;
    }
    case T_WHILE: case T_LOOP: {
      bool is_while = at(pc, T_WHILE);
      advance(pc);
      s->k = is_while ? S_WHILE : S_LOOP;
      if (is_while) {
        s->u.while_.cond = parse_expr(pc);
        s->u.while_.body = parse_block(pc);
      } else {
        s->u.loop_.body = parse_block(pc);
      }
      eat(pc, T_SEMI);
      s->end = prev_end(pc);
      return s;
    }
    case T_MATCH: {
      advance(pc);
      s->k = S_MATCH;
      s->u.match.scrut = parse_expr(pc);
      expect(pc, T_LBRACE, "'{' to open match arms");
      s->u.match.arms = parse_arms(pc, &s->u.match.narms);
      expect(pc, T_RBRACE, "'}' to close match");
      eat(pc, T_SEMI);
      s->end = prev_end(pc);
      return s;
    }
    case T_RETURN: {
      advance(pc);
      s->k = S_RETURN;
      if (!at(pc, T_SEMI)) s->u.ret.val = parse_expr(pc);
      expect(pc, T_SEMI, "';' after return");
      s->end = prev_end(pc);
      return s;
    }
    case T_DEFER: {
      advance(pc);
      s->k = S_DEFER;
      // defer expr; | defer lvalue op= expr;
      Expr *first = parse_expr(pc);
      if (at(pc, T_ASSIGN) || at(pc, T_PLUSEQ) || at(pc, T_MINUSEQ) ||
          at(pc, T_STAREQ) || at(pc, T_SLASHEQ) || at(pc, T_PCTEQ) ||
          at(pc, T_AMPEQ) || at(pc, T_PIPEEQ) || at(pc, T_CARETEQ) ||
          at(pc, T_SHLEQ) || at(pc, T_SHREQ)) {
        s->u.defer_.is_assign = true;
        s->u.defer_.target = first;
        TokKind opk = pc->t->kind;
        advance(pc);
        s->u.defer_.op = op_assign_of(opk);
        s->u.defer_.plain = opk == T_ASSIGN;
        s->u.defer_.val = parse_expr(pc);
      } else {
        s->u.defer_.is_assign = false;
        s->u.defer_.val = first;
      }
      expect(pc, T_SEMI, "';' after defer");
      s->end = prev_end(pc);
      return s;
    }
    case T_BREAK: {
      advance(pc);
      s->k = S_BREAK;
      if (at(pc, T_IDENT)) s->u.brk.label = pc->t->sval, advance(pc);
      expect(pc, T_SEMI, "';' after break");
      s->end = prev_end(pc);
      return s;
    }
    case T_CONTINUE: {
      advance(pc);
      s->k = S_CONTINUE;
      if (at(pc, T_IDENT)) s->u.cont.label = pc->t->sval, advance(pc);
      expect(pc, T_SEMI, "';' after continue");
      s->end = prev_end(pc);
      return s;
    }
    case T_IDENT: {
      // label: while / label: loop
      if (peek_at(pc, 1)->kind == T_COLON &&
          (peek_at(pc, 2)->kind == T_WHILE || peek_at(pc, 2)->kind == T_LOOP)) {
        Sym label = pc->t->sval;
        advance(pc); // ident
        advance(pc); // :
        bool is_while = at(pc, T_WHILE);
        advance(pc);
        s->k = is_while ? S_WHILE : S_LOOP;
        if (is_while) {
          s->u.while_.label = label;
          s->u.while_.cond = parse_expr(pc);
          s->u.while_.body = parse_block(pc);
        } else {
          s->u.loop_.label = label;
          s->u.loop_.body = parse_block(pc);
        }
        eat(pc, T_SEMI);
        s->end = prev_end(pc);
        return s;
      }
      // fallthrough to expression statement
      break;
    }
    default: break;
  }
  // assignment or expression statement
  Expr *e = parse_expr(pc);
  switch (pc->t->kind) {
    case T_ASSIGN: case T_PLUSEQ: case T_MINUSEQ: case T_STAREQ:
    case T_SLASHEQ: case T_PCTEQ: case T_AMPEQ: case T_PIPEEQ:
    case T_CARETEQ: case T_SHLEQ: case T_SHREQ: {
      s->k = S_ASSIGN;
      s->u.assign.target = e;
      TokKind opk = pc->t->kind;
      advance(pc);
      s->u.assign.op = op_assign_of(opk);
      s->u.assign.plain = opk == T_ASSIGN;
      s->u.assign.val = parse_expr(pc);
      expect(pc, T_SEMI, "';' after assignment");
      break;
    }
    case T_SEMI: {
      advance(pc);
      s->k = S_EXPR;
      s->u.expr.e = e;
      break;
    }
    case T_RBRACE: {
      // tail expression (block value) — only valid as the last stmt
      s->k = S_EXPR;
      s->u.expr.e = e;
      // caller (parse_block) moves it to b->tail via S_EXPR + no semicolon:
      // we mark by leaving a flag — reuse `sem` as tail marker
      s->sem = (void *)1;
      break;
    }
    default:
      d_err(pc->t->span, "expected ';' or an assignment operator, found %s",
            tok_spell(pc->t->kind));
  }
  s->end = prev_end(pc);
  return s;
}

// ---------------------------------------------------------------- module

Module *parse_module(Arena *ar, Lexed *lx) {
  Pc pc = {.ar = ar, .lx = lx, .t = &lx->toks[0], .pos = 0, .depth = 0};
  Module *m = NEW(&pc, Module);
  m->file = lx->file;
  m->path = lx->file->path;
  m->name = sym_cstr(ar, path_stem(ar, lx->file->path));
  while (!at(&pc, T_EOF)) {
    bool is_pub = eat(&pc, T_PUB);
    Decl *d = parse_decl(&pc, is_pub);
    d->mod = m;
    APUSH(&pc, m->decls, m->ndecls, d);
  }
  return m;
}

// Spelling of a name-position token (ident or builtin type word).
const char *tok_text_of(TokKind k) {
  switch (k) {
    case T_IDENT: return NULL; // handled by the caller via sval
    case T_I8: return "i8"; case T_I16: return "i16";
    case T_I32: return "i32"; case T_I64: return "i64";
    case T_U8: return "u8"; case T_U16: return "u16";
    case T_U32: return "u32"; case T_U64: return "u64";
    case T_USIZE: return "usize";
    case T_F32: return "f32"; case T_F64: return "f64";
    case T_BOOL: return "bool"; case T_STRING_KW: return "string";
    default: return NULL;
  }
}
