// check_stmt.c — statement checking: let/assign with the mut view
// law, control flow with labels, match statements (patterns,
// binders, or-patterns, guards, exhaustiveness), defer, return;
// pattern checking; closure-capture glue; the fn body driver.

#include "check_i.h"

static void ck_stmt_single(Ck *ck, Stmt *s);
static void ck_stmt_labels_single(Stmt *s, Sym **out, size_t *n, Ck *ck);

// capture bookkeeping (CapList defined in check_expr.c)
typedef struct CapList {
  Local **caps;
  size_t ncaps;
} CapList;

void ck_set_capture_ctx(Ck *ck, CapList *caps) { ck->caps = caps; }

// ------------------------------------------------------------ lvalues

// Finds the root binding of an lvalue chain for the mut law.
static Local *lvalue_root(Ck *ck, Expr *e) {
  if (e->k == X_IDENT) return scope_find(ck, e->u.ident.name);
  if (e->k == X_FIELD) return lvalue_root(ck, e->u.field.base);
  if (e->k == X_INDEX) return lvalue_root(ck, e->u.index.base);
  return NULL;
}

static void check_lvalue(Ck *ck, Expr *e, bool need_mut, const char *what) {
  Local *root = lvalue_root(ck, e);
  if (e->k != X_IDENT && e->k != X_FIELD && e->k != X_INDEX)
    ck_err_at(e->span, "the left side of %s must be a name, field, or element",
              what);
  if (!root)
    ck_err_at(e->span,
              "%s needs a binding root (parameters and locals, not globals)",
              what);
  if (need_mut && !root->is_mut)
    ck_err_at(e->span,
              "cannot write through '%s': the binding is not mut "
              "(declare it 'let mut')",
              root->name);
}

// ------------------------------------------------------------ patterns

// Binds pattern `p` against type `t` into the current scope.
static void check_pattern(Ck *ck, Pattern *p, Ty *t) {
  p->ty = t;
  switch (p->k) {
    case P_WILD:
      return;
    case P_LIT: {
      Expr *lit = p->u.lit.lit;
      switch (lit->k) {
        case X_INT:
          if (t->k != TY_INT)
            ck_err_at(p->span, "an int pattern cannot match %s", ty_str(t));
          check_int_lit_quiet(ck, lit, t);
          break;
        case X_FLOAT:
          if (t->k != TY_FLOAT)
            ck_err_at(p->span, "a float pattern cannot match %s", ty_str(t));
          break;
        case X_BOOL:
          if (t->k != TY_BOOL)
            ck_err_at(p->span, "a bool pattern cannot match %s", ty_str(t));
          break;
        case X_STRING:
          if (t->k != TY_STRING)
            ck_err_at(p->span, "a string pattern cannot match %s", ty_str(t));
          break;
        default:
          ck_err_at(p->span, "not a literal pattern");
      }
      return;
    }
    case P_BIND:
      p->sem = scope_bind(ck, p->u.bind.name, t, false, p->span);
      return;
    case P_TUPLE:
    case P_BRACED: {
      bool tuple = p->k == P_TUPLE;
      Sym *segs = tuple ? p->u.tuple.segs : p->u.braced.segs;
      size_t nsegs = tuple ? p->u.tuple.nsegs : p->u.braced.nsegs;
      VariantDef *v = NULL;
      Decl *ed = NULL;
      if (t->k == TY_ENUM) {
        ed = t->decl;
        // bare name resolves against the scrutinee's enum first; full
        // paths must name a variant of THIS enum
        Sym vname = segs[nsegs - 1];
        v = enum_find_variant(ed, vname);
        if (!v)
          ck_err_at(p->span, "enum '%s' has no variant '%s'", ed->name,
                    vname);
      } else if (t->k == TY_STRUCT && !tuple) {
        // struct pattern on a struct value
        Decl *sd = t->decl;
        Sym fname = segs[nsegs - 1];
        if (nsegs != 1 || fname != sd->name)
          ck_err_at(p->span, "a struct pattern for %s must spell its path",
                    ty_str(t));
        for (size_t i = 0; i < p->u.braced.nfields; i++) {
          PatField *pf = &p->u.braced.fields[i];
          size_t fi = (size_t)-1;
          for (size_t k = 0; k < sd->u.str.nfields; k++)
            if (sd->u.str.fields[k].name == pf->name) fi = k;
          if (fi == (size_t)-1)
            ck_err_at(p->span, "struct '%s' has no field '%s'", sd->name,
                      pf->name);
          extern Ty *ck_field_type_at(Ck * ck, Decl * sd, Ty * agg, size_t fi);
          Ty *ft = ck_field_type_at(ck, sd, t, fi);
          if (pf->pat) check_pattern(ck, pf->pat, ft);
          else scope_bind(ck, pf->name, ft, false, p->span);
        }
        p->sem = sd;
        return;
      } else {
        ck_err_at(p->span, "a variant pattern cannot match %s", ty_str(t));
      }

      p->sem = v;
      // payload typing under the enum's instantiation
      Module *ehome = ((Symbol *)ed->sem)->home;
      TVec tv = {0};
      for (size_t i = 0; i < ed->u.enu.ngenerics; i++)
        APUSH_AR(ck->ar, tv.names, tv.n, ed->u.enu.generics[i]->name);
      Sym *names = NULL;
      size_t nn = 0;
      for (size_t i = 0; i < ed->u.enu.ngenerics; i++)
        APUSH_AR(ck->ar, names, nn, ed->u.enu.generics[i]->name);

      if (v->npayload > 0 || (v->nfields == 0 && v->npayload == 0)) {
        // unit variant or tuple payload
        if (v->npayload == 0 && (tuple ? p->u.tuple.nitems != 0 : p->u.braced.nfields != 0))
          ck_err_at(p->span, "variant '%s' carries no payload", v->name);
        if (!tuple && p->u.braced.nfields > 0 && v->nfields == 0 && v->npayload == 0)
          ck_err_at(p->span, "unit variant '%s' takes neither braces nor parens", v->name);
        if (v->npayload > 0) {
          if (!tuple)
            ck_err_at(p->span,
                      "tuple variant '%s' binds positionally (use parens)",
                      v->name);
          if (p->u.tuple.nitems != v->npayload)
            ck_err_at(p->span, "variant '%s' takes %zu payload pattern%s",
                      v->name, v->npayload, v->npayload == 1 ? "" : "s");
          for (size_t i = 0; i < v->npayload; i++) {
            Ty *raw = ck_resolve_type(ck, ehome, v->payload[i], &tv);
            check_pattern(ck, p->u.tuple.items[i], t->nargs ? ck_subst(ck, raw, names, t->args, nn) : raw);
          }
        }
      } else {
        // struct-form payload
        if (tuple)
          ck_err_at(p->span,
                    "struct-form variant '%s' binds by field name (use braces)",
                    v->name);
        for (size_t i = 0; i < p->u.braced.nfields; i++) {
          PatField *pf = &p->u.braced.fields[i];
          FieldDef *fd = NULL;
          for (size_t k = 0; k < v->nfields; k++)
            if (v->fields[k].name == pf->name) fd = &v->fields[k];
          if (!fd)
            ck_err_at(p->span, "variant '%s' has no field '%s'", v->name,
                      pf->name);
          Ty *raw = ck_resolve_type(ck, ehome, fd->ty, &tv);
          if (pf->pat) check_pattern(ck, pf->pat, t->nargs ? ck_subst(ck, raw, names, t->args, nn) : raw);
          else scope_bind(ck, pf->name, t->nargs ? ck_subst(ck, raw, names, t->args, nn) : raw, false, p->span);
        }
      }
      return;
    }
  }
}

// binder name set of an alternative (for the or-pattern law)
static void pattern_binders(Ck *ck, Pattern *p, Sym **out, size_t *n) {
  switch (p->k) {
    case P_WILD: case P_LIT:
      return;
    case P_BIND:
      APUSH_AR(ck->ar, *out, *n, p->u.bind.name);
      return;
    case P_TUPLE:
      for (size_t i = 0; i < p->u.tuple.nitems; i++)
        pattern_binders(ck, p->u.tuple.items[i], out, n);
      return;
    case P_BRACED:
      for (size_t i = 0; i < p->u.braced.nfields; i++) {
        if (p->u.braced.fields[i].pat)
          pattern_binders(ck, p->u.braced.fields[i].pat, out, n);
        else
          APUSH_AR(ck->ar, *out, *n, p->u.braced.fields[i].name);
      }
      return;
  }
}

static bool same_binder_set(Ck *ck, Sym *a, size_t na, Sym *b, size_t nb) {
  if (na != nb) return false;
  for (size_t i = 0; i < na; i++) {
    bool found = false;
    for (size_t j = 0; j < nb; j++)
      if (a[i] == b[j]) found = true;
    if (!found) return false;
  }
  return true;
}

// exhaustive: every variant covered by an unguarded alternative (or _)
static bool arms_exhaustive(Ck *ck, MatchArm *arms, size_t narms, Ty *t) {
  bool has_wild = false;
  for (size_t i = 0; i < narms; i++) {
    if (arms[i].guard) continue; // guards never close exhaustiveness
    for (size_t j = 0; j < arms[i].nalts; j++) {
      Pattern *p = arms[i].alts[j];
      if (p->k == P_WILD) has_wild = true;
    }
  }
  if (has_wild) return true;
  if (t->k == TY_BOOL) {
    bool t_seen = false, f_seen = false;
    for (size_t i = 0; i < narms; i++) {
      if (arms[i].guard) continue;
      for (size_t j = 0; j < arms[i].nalts; j++) {
        Pattern *p = arms[i].alts[j];
        if (p->k == P_LIT && p->u.lit.lit->k == X_BOOL) {
          if (p->u.lit.lit->u.lbool.v) t_seen = true;
          else f_seen = true;
        }
        if (p->k == P_BIND) return true; // a binder covers everything
      }
    }
    return t_seen && f_seen;
  }
  if (t->k != TY_ENUM) return false; // non-enum scrutinees need _
  Decl *ed = t->decl;
  for (size_t v = 0; v < ed->u.enu.nvariants; v++) {
    Sym vn = ed->u.enu.variants[v].name;
    bool covered = false;
    for (size_t i = 0; i < narms && !covered; i++) {
      if (arms[i].guard) continue;
      for (size_t j = 0; j < arms[i].nalts && !covered; j++) {
        Pattern *p = arms[i].alts[j];
        if (p->k == P_BIND) covered = true; // binder covers all
        if ((p->k == P_TUPLE || p->k == P_BRACED)) {
          Sym *segs = p->k == P_TUPLE ? p->u.tuple.segs : p->u.braced.segs;
          size_t ns = p->k == P_TUPLE ? p->u.tuple.nsegs : p->u.braced.nsegs;
          if (segs[ns - 1] == vn) covered = true;
        }
      }
    }
    if (!covered) return false;
  }
  return true;
}

// ------------------------------------------------------------ match

Ty *ck_match_expr(Ck *ck, Expr *e, Ty *want) {
  Ty *st = ck_expr(ck, e->u.match.scrut, NULL);
  Ty *arm_ty = NULL;
  for (size_t i = 0; i < e->u.match.narms; i++) {
    MatchArm *a = &e->u.match.arms[i];
    scope_push(ck);
    Sym *ref_set = NULL;
    size_t ref_n = 0;
    for (size_t j = 0; j < a->nalts; j++) {
      check_pattern(ck, a->alts[j], st);
      Sym *set = NULL;
      size_t n = 0;
      pattern_binders(ck, a->alts[j], &set, &n);
      if (j == 0) {
        ref_set = set;
        ref_n = n;
      } else if (!same_binder_set(ck, set, n, ref_set, ref_n)) {
        ck_err_at(a->span,
                  "or-pattern alternatives must bind the identical name set");
      }
    }
    if (a->guard) {
      Ty *gt = ck_expr(ck, a->guard, ty_bool());
      if (!ty_eq(gt, ty_bool()))
        ck_err_at(a->guard->span, "a guard must be bool");
    }
    if (a->body) {
      ck_block(ck, a->body, want);
      Ty *bt = a->body->tail ? a->body->tail->ty : ty_unit();
      if (!arm_ty) arm_ty = bt;
      else if (!ty_eq(arm_ty, bt) && !(want && ty_eq(bt, ty_unit()) == false))
        ck_err_at(a->span, "match arms have different types (%s vs %s)",
                  ty_str(arm_ty), ty_str(bt));
    } else if (a->expr) {
      Ty *at = ck_expr(ck, a->expr, want ? want : arm_ty);
      if (!arm_ty) arm_ty = at;
      else if (!ty_eq(arm_ty, at))
        ck_err_at(a->expr->span,
                  "match arms have different types (%s vs %s)", ty_str(arm_ty),
                  ty_str(at));
    }
    scope_pop(ck);
  }
  if (!arms_exhaustive(ck, e->u.match.arms, e->u.match.narms, st))
    ck_err_at(e->span, "the match is not exhaustive (cover every variant or "
                       "add '_')");
  e->ty = arm_ty ? arm_ty : ty_unit();
  return e->ty;
}

// ------------------------------------------------------------ statements

static void check_assign(Ck *ck, Stmt *s) {
  Ty *tt = ck_expr(ck, s->u.assign.target, NULL);
  bool need_mut = true; // stores through the root binding
  check_lvalue(ck, s->u.assign.target, need_mut, "assignment");
  Ty *vt = ck_expr(ck, s->u.assign.val, tt);
  if (!ty_eq(tt, vt))
    ck_err_at(s->span, "assignment type mismatch: %s vs %s (widen with 'as')",
              ty_str(tt), ty_str(vt));
  if (!s->u.assign.plain && (tt->k == TY_STRING) && s->u.assign.op == OP_ADD) {
    // string concat compound assign is fine
  }
  if (!s->u.assign.plain &&
      !((tt->k == TY_INT || tt->k == TY_FLOAT) ||
        (tt->k == TY_STRING && s->u.assign.op == OP_ADD)))
    ck_err_at(s->span, "compound assignment needs numeric (or string +=) "
                       "operands (got %s)",
              ty_str(tt));
}

void ck_block(Ck *ck, Block *b, Ty *want_tail) {
  for (size_t i = 0; i < b->nstmts; i++) {
    Stmt *s = b->stmts[i];
    switch (s->k) {
      case S_LET: {
        Ty *want = NULL;
        if (s->u.let_.ty)
          want = ck_resolve_type(ck, ck->mod, s->u.let_.ty, NULL);
        Ty *it = ck_expr(ck, s->u.let_.init, want);
        if (want && !ty_eq(want, it) && !(expr_is_literal(s->u.let_.init)))
          ck_err_at(s->span, "let type mismatch: annotation %s, initializer %s",
                    ty_str(want), ty_str(it));
        Ty *bt = want ? want : it;
        // a let may not shadow a root build parameter
        if (ck->g->root != ck->mod) {
          Symbol *rc = symtab_get(ck->g->root->sem, s->u.let_.name);
          if (rc && rc->k == SY_CONST)
            ck_err_at(s->span,
                      "'%s' shadows a root build parameter (not allowed)",
                      s->u.let_.name);
        }
        s->sem = scope_bind(ck, s->u.let_.name, bt, s->u.let_.is_mut, s->span);
        break;
      }
      case S_ASSIGN:
        check_assign(ck, s);
        break;
      case S_IF: {
        Ty *ct = ck_expr(ck, s->u.if_.cond, ty_bool());
        if (!ty_eq(ct, ty_bool()))
          ck_err_at(s->span, "an if condition must be bool (got %s)",
                    ty_str(ct));
        // comptime-known condition: only the live branch is checked
        // (the dead arm is parsed, never checked — it may name
        // names that do not exist)
        {
          extern bool ck_fold_cond(Ck * ck, Expr * e, bool * out);
          bool live;
          if (ck_fold_cond(ck, s->u.if_.cond, &live)) {
            s->u.if_.fold = live ? 1 : -1;
            if (live) {
              scope_push(ck);
              ck_block(ck, s->u.if_.then, NULL);
              scope_pop(ck);
            } else if (s->u.if_.else_if) {
              scope_push(ck);
              ck_stmt_single(ck, s->u.if_.else_if);
              scope_pop(ck);
            } else if (s->u.if_.else_block) {
              scope_push(ck);
              ck_block(ck, s->u.if_.else_block, NULL);
              scope_pop(ck);
            }
            break;
          }
        }
        scope_push(ck);
        ck_block(ck, s->u.if_.then, NULL);
        scope_pop(ck);
        if (s->u.if_.else_if) {
          scope_push(ck);
          ck_stmt_single(ck, s->u.if_.else_if);
          scope_pop(ck);
        }
        if (s->u.if_.else_block) {
          scope_push(ck);
          ck_block(ck, s->u.if_.else_block, NULL);
          scope_pop(ck);
        }
        break;
      }
      case S_WHILE: {
        Ty *ct = ck_expr(ck, s->u.while_.cond, ty_bool());
        if (!ty_eq(ct, ty_bool()))
          ck_err_at(s->span, "a while condition must be bool");
        scope_push(ck);
        ck_block(ck, s->u.while_.body, NULL);
        scope_pop(ck);
        break;
      }
      case S_LOOP: {
        scope_push(ck);
        ck_block(ck, s->u.loop_.body, NULL);
        scope_pop(ck);
        break;
      }
      case S_MATCH: {
        Ty *st = ck_expr(ck, s->u.match.scrut, NULL);
        for (size_t i = 0; i < s->u.match.narms; i++) {
          MatchArm *a = &s->u.match.arms[i];
          scope_push(ck);
          Sym *ref_set = NULL;
          size_t ref_n = 0;
          for (size_t j = 0; j < a->nalts; j++) {
            check_pattern(ck, a->alts[j], st);
            Sym *set = NULL;
            size_t n = 0;
            pattern_binders(ck, a->alts[j], &set, &n);
            if (j == 0) {
              ref_set = set;
              ref_n = n;
            } else if (!same_binder_set(ck, set, n, ref_set, ref_n)) {
              ck_err_at(a->span,
                        "or-pattern alternatives must bind the identical "
                        "name set");
            }
          }
          if (a->guard) {
            Ty *gt = ck_expr(ck, a->guard, ty_bool());
            if (!ty_eq(gt, ty_bool()))
              ck_err_at(a->guard->span, "a guard must be bool");
          }
          if (a->body) ck_block(ck, a->body, NULL);
          else if (a->expr) ck_expr(ck, a->expr, NULL);
          scope_pop(ck);
        }
        if (!arms_exhaustive(ck, s->u.match.arms, s->u.match.narms, st))
          ck_err_at(s->span,
                    "the match is not exhaustive (cover every variant or add "
                    "'_')");
        break;
      }
      case S_RETURN: {
        if (s->u.ret.val) {
          Ty *vt = ck_expr(ck, s->u.ret.val, ck->ret_ty);
          if (!ty_eq(ck->ret_ty, vt))
            ck_err_at(s->span, "return type mismatch: %s vs %s",
                      ty_str(ck->ret_ty), ty_str(vt));
        } else if (!ty_eq(ck->ret_ty, ty_unit())) {
          ck_err_at(s->span, "the function returns %s — 'return' needs a value",
                    ty_str(ck->ret_ty));
        }
        break;
      }
      case S_DEFER:
        if (s->u.defer_.is_assign) {
          Ty *tt = ck_expr(ck, s->u.defer_.target, NULL);
          check_lvalue(ck, s->u.defer_.target, true, "deferred assignment");
          Ty *vt = ck_expr(ck, s->u.defer_.val, tt);
          if (!ty_eq(tt, vt))
            ck_err_at(s->span, "deferred assignment type mismatch");
        } else {
          Ty *t = ck_expr(ck, s->u.defer_.val, NULL);
          if (t->k == TY_FN)
            ck_err_at(s->span, "a deferred expression is a call");
        }
        break;
      case S_BREAK: case S_CONTINUE:
        // label existence checked by the fn-level pass below
        break;
      case S_EXPR:
        ck_expr(ck, s->u.expr.e, NULL);
        break;
    }
  }
  if (b->tail) {
    Ty *t = ck_expr(ck, b->tail, want_tail);
    if (want_tail && !ty_eq(want_tail, t) && !expr_is_literal(b->tail))
      ck_err_at(b->tail->span, "the block's value is %s, expected %s",
                ty_str(t), ty_str(want_tail));
  }
}

// one nested statement (else-if chains)
static void ck_stmt_single(Ck *ck, Stmt *s) {
  Block tmp = {.stmts = &s, .nstmts = 1, .tail = NULL, .span = s->span};
  ck_block(ck, &tmp, NULL);
}

// label collection: function-unique namespace
static void collect_labels(Block *b, Sym **out, size_t *n, Ck *ck) {
  for (size_t i = 0; i < b->nstmts; i++) {
    Stmt *s = b->stmts[i];
    Sym lbl = NULL;
    if (s->k == S_WHILE && s->u.while_.label) lbl = s->u.while_.label;
    if (s->k == S_LOOP && s->u.loop_.label) lbl = s->u.loop_.label;
    if (lbl) {
      for (size_t j = 0; j < *n; j++)
        if ((*out)[j] == lbl)
          ck_err_at(s->span, "label '%s' is used twice in this function", lbl);
      APUSH_AR(ck->ar, *out, *n, lbl);
    }
    // recurse
    if (s->k == S_IF) {
      collect_labels(s->u.if_.then, out, n, ck);
      if (s->u.if_.else_if) ck_stmt_labels_single(s->u.if_.else_if, out, n, ck);
      if (s->u.if_.else_block) collect_labels(s->u.if_.else_block, out, n, ck);
    }
    if (s->k == S_WHILE) collect_labels(s->u.while_.body, out, n, ck);
    if (s->k == S_LOOP) collect_labels(s->u.loop_.body, out, n, ck);
    if (s->k == S_MATCH)
      for (size_t j = 0; j < s->u.match.narms; j++)
        if (s->u.match.arms[j].body)
          collect_labels(s->u.match.arms[j].body, out, n, ck);
  }
}

static void ck_stmt_labels_single(Stmt *s, Sym **out, size_t *n, Ck *ck) {
  if (s->k == S_IF) {
    Sym lbl = NULL;
    collect_labels(s->u.if_.then, out, n, ck);
    if (s->u.if_.else_if) ck_stmt_labels_single(s->u.if_.else_if, out, n, ck);
    if (s->u.if_.else_block) collect_labels(s->u.if_.else_block, out, n, ck);
    (void)lbl;
  }
}

static void check_break_labels(Ck *ck, Block *b, Sym *labels, size_t nlabels) {
  for (size_t i = 0; i < b->nstmts; i++) {
    Stmt *s = b->stmts[i];
    if (s->k == S_BREAK && s->u.brk.label) {
      bool ok = false;
      for (size_t j = 0; j < nlabels; j++)
        if (labels[j] == s->u.brk.label) ok = true;
      if (!ok) ck_err_at(s->span, "unknown label '%s'", s->u.brk.label);
    }
    if (s->k == S_CONTINUE && s->u.cont.label) {
      bool ok = false;
      for (size_t j = 0; j < nlabels; j++)
        if (labels[j] == s->u.cont.label) ok = true;
      if (!ok) ck_err_at(s->span, "unknown label '%s'", s->u.cont.label);
    }
    if (s->k == S_IF) {
      check_break_labels(ck, s->u.if_.then, labels, nlabels);
      if (s->u.if_.else_if) {
        Block one = {.stmts = &s->u.if_.else_if, .nstmts = 1};
        check_break_labels(ck, &one, labels, nlabels);
      }
      if (s->u.if_.else_block)
        check_break_labels(ck, s->u.if_.else_block, labels, nlabels);
    }
    if (s->k == S_WHILE) check_break_labels(ck, s->u.while_.body, labels, nlabels);
    if (s->k == S_LOOP) check_break_labels(ck, s->u.loop_.body, labels, nlabels);
    if (s->k == S_MATCH)
      for (size_t j = 0; j < s->u.match.narms; j++)
        if (s->u.match.arms[j].body)
          check_break_labels(ck, s->u.match.arms[j].body, labels, nlabels);
  }
}

// ------------------------------------------------------------ fn bodies

static void ck_set_ambient(Ck *ck, FnSym *f) {
  Sym *names = NULL;
  size_t n = 0;
  if (f->owner_decl) {
    Decl *od = f->owner_decl;
    size_t ng = od->k == D_STRUCT ? od->u.str.ngenerics : od->u.enu.ngenerics;
    for (size_t i = 0; i < ng; i++)
      APUSH_AR(ck->ar, names, n,
               od->k == D_STRUCT ? od->u.str.generics[i]->name
                                 : od->u.enu.generics[i]->name);
  }
  if (f->decl)
    for (size_t i = 0; i < f->decl->u.fn.ngenerics; i++)
      APUSH_AR(ck->ar, names, n, f->decl->u.fn.generics[i]->name);
  ck->ambient.names = names;
  ck->ambient.n = n;
}

static void check_one_fn(Ck *ck, Module *m, FnSym *f) {
  Decl *d = f->decl;
  if (!d || !d->u.fn.body) return;
  ck->mod = m;
  ck->meth_owner = f->owner_decl;
  ck_set_ambient(ck, f);
  ck->fn = f;
  ck->ret_ty = f->ret;
  ck->level = 1;
  ck->caps = NULL;
  scope_push(ck); // the fn's base scope
  Local **plocs = NULL;
  size_t nploc = 0;
  for (size_t i = 0; i < d->u.fn.nparams; i++) {
    Param *p = &d->u.fn.params[i];
    Ty *pt = f->params[i];
    if (p->variadic) pt = ty_slice(pt); // body sees []T
    Local *loc = scope_bind(ck, p->name, pt, p->is_mut, p->span);
    APUSH_AR(ck->ar, plocs, nploc, loc);
  }
  f->param_locals = (void **)plocs;
  Sym *labels = NULL;
  size_t nlabels = 0;
  collect_labels(d->u.fn.body, &labels, &nlabels, ck);
  check_break_labels(ck, d->u.fn.body, labels, nlabels);
  ck_block(ck, d->u.fn.body, f->ret);
  scope_pop(ck);
  ck->ambient.n = 0;
}

// Re-check a generic fn's body under an instantiation's concrete
// substitution: sem/ty on the SHARED AST is overwritten in place
// (the emitter re-instantiates each instance right before emitting
// its body — one live checking at a time).
void ck_instantiate(Ck *ck, Inst *inst) {
  FnSym *orig = inst->orig;
  Decl *d = orig->decl;
  Module *m0 = ck->mod;
  FnSym *f0 = ck->fn;
  Ty *r0 = ck->ret_ty;
  void *scope0 = ck->scope;
  ck->mod = orig->sym ? orig->sym->home : ck->g->root;
  ck->vsub.on = true;
  ck->vsub.names = inst->names;
  ck->vsub.tys = inst->tys;
  ck->vsub.n = inst->n;
  ck->fn = inst->syn;
  ck->ret_ty = inst->syn->ret;
  ck->level = 1;
  ck->meth_owner = orig->owner_decl;
  ck->caps = NULL;
  scope_push(ck);
  Local **plocs = NULL;
  size_t nploc = 0;
  for (size_t i = 0; i < d->u.fn.nparams; i++) {
    Param *p = &d->u.fn.params[i];
    Ty *pt = inst->syn->params[i];
    Local *loc = scope_bind(ck, p->name, pt, p->is_mut, p->span);
    APUSH_AR(ck->ar, plocs, nploc, loc);
  }
  inst->syn->param_locals = (void **)plocs;
  Sym *labels = NULL;
  size_t nlabels = 0;
  collect_labels(d->u.fn.body, &labels, &nlabels, ck);
  check_break_labels(ck, d->u.fn.body, labels, nlabels);
  ck_block(ck, d->u.fn.body, inst->syn->ret);
  scope_pop(ck);
  ck->ambient.n = 0;
  ck->vsub.on = false;
  ck->mod = m0;
  ck->fn = f0;
  ck->ret_ty = r0;
  ck->scope = scope0;
}

void ck_fn_bodies_module(Ck *ck, Module *m) {
  SymTab *st = m->sem;
  for (MapEnt *e = st->by_name.first; e; e = e->next) {
    Symbol *s = e->val;
    if (s->k != SY_FN || s->home != m) continue;
    for (FnSym *f = s->fns; f; f = f->next_same_name)
      check_one_fn(ck, m, f);
  }
  // impl-block fns
  for (size_t i = 0; i < m->ndecls; i++) {
    Decl *d = m->decls[i];
    if (d->k != D_IMPL) continue;
    for (size_t j = 0; j < d->u.impl_.nfns; j++) {
      FnSym *f = d->u.impl_.fns[j]->sem;
      if (f) check_one_fn(ck, m, f);
    }
  }
  // test blocks are checked like void fns
  for (size_t i = 0; i < m->ndecls; i++) {
    Decl *d = m->decls[i];
    if (d->k != D_TEST) continue;
    ck->mod = m;
    ck->fn = NULL;
    ck->ret_ty = ty_unit();
    ck->level = 1;
    ck->caps = NULL;
    scope_push(ck);
    ck_block(ck, d->u.test_.body, ty_unit());
    scope_pop(ck);
  }
}
