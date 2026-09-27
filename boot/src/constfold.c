// constfold.c — comptime evaluation: const/static types and values
// fold in a fixpoint (cross-module through use bindings); cycles and
// non-comptime initializers are errors, never silent zeros. --set
// overrides and dead-branch pruning build on this (B7).

#include "check_i.h"
#include <math.h>
#include <errno.h>
// CVal kind tags: 0 none, 1 int, 2 float, 3 bool, 4 string

// width helpers ------------------------------------------------------------

static uint64_t wrap_to(IntW w, uint64_t v, bool *sat);

static int64_t sext(IntW w, uint64_t v) {
  switch (w) {
    case IW_I8: return (int64_t)(int8_t)v;
    case IW_I16: return (int64_t)(int16_t)v;
    case IW_I32: return (int64_t)(int32_t)v;
    default: return (int64_t)v;
  }
}

static bool is_signed_w(IntW w) {
  return w <= IW_I64; // I8..I64 signed; U8..USIZE unsigned
}

static uint64_t wrap_to(IntW w, uint64_t v, bool *sat) {
  *sat = false;
  switch (w) {
    case IW_I8: return v & 0xff;
    case IW_I16: return v & 0xffff;
    case IW_I32: return v & 0xffffffff;
    case IW_I64: return v;
    case IW_U8: return v & 0xff;
    case IW_U16: return v & 0xffff;
    case IW_U32: return v & 0xffffffff;
    case IW_U64: return v;
    case IW_USIZE: return v & 0xffffffff;
  }
  return v;
}

// folding ------------------------------------------------------------------

// state markers for cycle detection
static PMap g_in_progress; // Decl* -> 1

typedef struct FoldCtx {
  Ck *ck;
  bool ok;
  CVal val;
  Ty *ty;
  char why[256];
} FoldCtx;

static bool fold_expr(FoldCtx *fc, Expr *e);
static int width_bits(IntW w);
static uint64_t int_max(IntW w);
static uint64_t uint_max(IntW w);
static uint64_t int_min_mask(IntW w);

static bool fold_bin(FoldCtx *fc, Expr *e, CVal l, CVal r, Ty *lt) {
  Ck *ck = fc->ck;
  OpKind op = e->u.bin.op;
  CVal out = {0};
  if (l.k == 1 && r.k == 1) {
    IntW w = lt->w;
    int64_t sl = sext(w, l.i), sr = sext(w, r.i);
    uint64_t ul = l.i, ur = r.i;
    bool sg = is_signed_w(w);
    switch (op) {
      case OP_ADD: out.k = 1; out.i = wrap_to(w, ul + ur, &(bool){0}); break;
      case OP_SUB: out.k = 1; out.i = wrap_to(w, ul - ur, &(bool){0}); break;
      case OP_MUL: out.k = 1; out.i = wrap_to(w, ul * ur, &(bool){0}); break;
      case OP_DIV:
        if (ur == 0) { snprintf(fc->why, sizeof fc->why, "division by zero in constant"); return false; }
        out.k = 1;
        if (sg) out.i = (sr == -1 && sl == INT64_MIN) ? (uint64_t)INT64_MIN : (uint64_t)(sl / sr);
        else out.i = ul / ur;
        break;
      case OP_MOD:
        if (ur == 0) { snprintf(fc->why, sizeof fc->why, "remainder by zero in constant"); return false; }
        out.k = 1;
        if (sg) out.i = (sr == -1 && sl == INT64_MIN) ? 0 : (uint64_t)(sl % sr);
        else out.i = ul % ur;
        break;
      case OP_AND: out.k = 1; out.i = ul & ur; break;
      case OP_OR: out.k = 1; out.i = ul | ur; break;
      case OP_XOR: out.k = 1; out.i = ul ^ ur; break;
      case OP_SHL: out.k = 1; out.i = wrap_to(w, ul << (ur & (width_bits(w) - 1)), &(bool){0}); break;
      case OP_SHR:
        out.k = 1;
        out.i = sg ? (uint64_t)(sl >> (ur & (width_bits(w) - 1)))
                   : (ul >> (ur & (width_bits(w) - 1)));
        break;
      case OP_LT: out.k = 3; out.b = sg ? sl < sr : ul < ur; break;
      case OP_GT: out.k = 3; out.b = sg ? sl > sr : ul > ur; break;
      case OP_LE: out.k = 3; out.b = sg ? sl <= sr : ul <= ur; break;
      case OP_GE: out.k = 3; out.b = sg ? sl >= sr : ul >= ur; break;
      case OP_EQ: out.k = 3; out.b = ul == ur; break;
      case OP_NE: out.k = 3; out.b = ul != ur; break;
      default: goto not_comptime;
    }
    fc->val = out;
    return true;
  }
  if (l.k == 2 && r.k == 2) {
    switch (op) {
      case OP_ADD: out.k = 2; out.f = l.f + r.f; break;
      case OP_SUB: out.k = 2; out.f = l.f - r.f; break;
      case OP_MUL: out.k = 2; out.f = l.f * r.f; break;
      case OP_DIV: out.k = 2; out.f = l.f / r.f; break;
      case OP_LT: out.k = 3; out.b = l.f < r.f; break;
      case OP_GT: out.k = 3; out.b = l.f > r.f; break;
      case OP_LE: out.k = 3; out.b = l.f <= r.f; break;
      case OP_GE: out.k = 3; out.b = l.f >= r.f; break;
      case OP_EQ: out.k = 3; out.b = l.f == r.f; break;
      case OP_NE: out.k = 3; out.b = l.f != r.f; break;
      default: goto not_comptime;
    }
    fc->val = out;
    return true;
  }
  if (l.k == 3 && r.k == 3) {
    switch (op) {
      case OP_LAND: out.k = 3; out.b = l.b && r.b; break;
      case OP_LOR: out.k = 3; out.b = l.b || r.b; break;
      case OP_EQ: out.k = 3; out.b = l.b == r.b; break;
      case OP_NE: out.k = 3; out.b = l.b != r.b; break;
      default: goto not_comptime;
    }
    fc->val = out;
    return true;
  }
  if (l.k == 4 && r.k == 4 && op == OP_ADD) {
    out.k = 4;
    out.slen = l.slen + r.slen;
    out.s = sym_intern(ck->ar, "", 0); // placeholder; built below
    {
      Buf b;
      buf_init(&b);
      buf_write(&b, l.s, l.slen);
      buf_write(&b, r.s, r.slen);
      out.s = buf_finish(&b, ck->ar);
    }
    fc->val = out;
    return true;
  }
not_comptime:
  snprintf(fc->why, sizeof fc->why, "operator not comptime-foldable here");
  return false;
}

static int width_bits(IntW w) {
  switch (w) {
    case IW_I8: case IW_U8: return 8;
    case IW_I16: case IW_U16: return 16;
    case IW_I32: case IW_U32: case IW_USIZE: return 32;
    default: return 64;
  }
}

static bool fold_expr(FoldCtx *fc, Expr *e) {
  Ck *ck = fc->ck;
  switch (e->k) {
    case X_INT: fc->val = (CVal){.k = 1, .i = e->u.lint.v}; return true;
    case X_FLOAT: fc->val = (CVal){.k = 2, .f = e->u.lfloat.v}; return true;
    case X_BOOL: fc->val = (CVal){.k = 3, .b = e->u.lbool.v}; return true;
    case X_STRING:
      fc->val = (CVal){.k = 4, .s = e->u.lstr.v, .slen = e->u.lstr.len};
      return true;
    case X_UN: {
      FoldCtx sub = {.ck = ck};
      if (!fold_expr(&sub, e->u.un.e)) {
        snprintf(fc->why, sizeof fc->why, "%s", sub.why);
        return false;
      }
      switch (e->u.un.op) {
        case OP_NEG:
          if (sub.val.k == 1) {
            fc->val = sub.val;
            fc->val.i = (uint64_t)(-(int64_t)sub.val.i);
          } else if (sub.val.k == 2) {
            fc->val = sub.val;
            fc->val.f = -sub.val.f;
          } else return false;
          return true;
        case OP_NOT:
          if (sub.val.k != 3) return false;
          fc->val = sub.val;
          fc->val.b = !sub.val.b;
          return true;
        case OP_BNOT:
          if (sub.val.k != 1) return false;
          fc->val = sub.val;
          fc->val.i = ~sub.val.i;
          return true;
        default:
          return false;
      }
    }
    case X_BIN: {
      FoldCtx fl = {.ck = ck}, fr = {.ck = ck};
      if (!fold_expr(&fl, e->u.bin.l)) {
        snprintf(fc->why, sizeof fc->why, "%s", fl.why);
        return false;
      }
      // short-circuit: fold the right side only when needed
      if (fl.val.k == 3 &&
          ((e->u.bin.op == OP_LAND && !fl.val.b) ||
           (e->u.bin.op == OP_LOR && fl.val.b))) {
        fc->val = (CVal){.k = 3, .b = fl.val.b};
        return true;
      }
      if (!fold_expr(&fr, e->u.bin.r)) {
        snprintf(fc->why, sizeof fc->why, "%s", fr.why);
        return false;
      }
      Ty *lt = fl.val.k == 1 ? ty_int(IW_I64)
                  : fl.val.k == 2 ? ty_float(FW_F64) : ty_bool();
      return fold_bin(fc, e, fl.val, fr.val, lt);
    }
    case X_IDENT: {
      // a checked local reference shadows any const — never comptime
      if (e->sem && ((ESem *)e->sem)->k == ES_LOCAL) {
        snprintf(fc->why, sizeof fc->why, "'%s' is a local", e->u.ident.name);
        return false;
      }
      Symbol *sym = ck_lookup_sym(ck, e->u.ident.name);
      if (!sym || sym->k != SY_CONST) {
        snprintf(fc->why, sizeof fc->why, "'%s' is not a const", e->u.ident.name);
        return false;
      }
      Decl *d = sym->decl;
      if (pmap_get(&g_in_progress, d)) {
        ck_err_at(e->span, "const '%s' is cyclic", d->name);
      }
      if (!sym->ty) {
        snprintf(fc->why, sizeof fc->why, "'%s' is not folded yet", d->name);
        return false;
      }
      // the folded value rides the decl's sem
      extern CVal *ck_const_value(Decl * d);
      CVal *cv = ck_const_value(d);
      if (!cv) {
        snprintf(fc->why, sizeof fc->why, "'%s' has no folded value", d->name);
        return false;
      }
      fc->val = *cv;
      return true;
    }
    case X_FIELD: {
      // module-qualified const access
      Expr *base = e->u.field.base;
      if (base->k == X_IDENT) {
        Symbol *bs = ck_lookup_sym(ck, base->u.ident.name);
        if (bs && bs->k == SY_MODULE) {
          Symbol *item = symtab_get(bs->home->sem, e->u.field.name);
          if (!item) {
            for (size_t i = 0; i < bs->home->nbindings && !item; i++) {
              UseBinding *b = &bs->home->bindings[i];
              if (b->decl->is_pub && b->item == e->u.field.name)
                item = symtab_get(b->target->sem, b->item);
            }
          }
          if (item && item->k == SY_CONST && item->ty) {
            extern CVal *ck_const_value(Decl * d);
            CVal *cv = ck_const_value(item->decl);
            if (cv) {
              fc->val = *cv;
              return true;
            }
          }
        }
      }
      snprintf(fc->why, sizeof fc->why, "field access is not comptime");
      return false;
    }
    case X_AS: {
      FoldCtx sub = {.ck = ck};
      if (!fold_expr(&sub, e->u.as_.e)) return false;
      Ty *to = ck_resolve_type(ck, ck->mod, e->u.as_.to, NULL);
      CVal v = sub.val;
      if (to->k == TY_INT) {
        if (v.k == 1) {
          fc->val = (CVal){.k = 1, .i = wrap_to(to->w, v.i, &(bool){0})};
          return true;
        }
        if (v.k == 2) {
          double d = v.f;
          uint64_t iv;
          if (d >= 9223372036854775807.0) iv = is_signed_w(to->w) ? int_max(to->w) : uint_max(to->w);
          else if (d <= -9223372036854775808.0) iv = is_signed_w(to->w) ? int_min_mask(to->w) : 0;
          else if (d != d) iv = 0;
          else iv = (uint64_t)(int64_t)d;
          fc->val = (CVal){.k = 1, .i = wrap_to(to->w, iv, &(bool){0})};
          return true;
        }
      }
      if (to->k == TY_FLOAT) {
        if (v.k == 1) {
          fc->val = (CVal){.k = 2, .f = (double)(int64_t)v.i};
          return true;
        }
        if (v.k == 2) {
          fc->val = (CVal){.k = 2, .f = v.f};
          return true;
        }
      }
      return false;
    }
    case X_IF: {
      FoldCtx c = {.ck = ck};
      if (!fold_expr(&c, e->u.if_.cond)) return false;
      if (c.val.k != 3) return false;
      return fold_expr(fc, c.val.b ? e->u.if_.then : e->u.if_.els);
    }
    default:
      snprintf(fc->why, sizeof fc->why, "not a comptime form");
      return false;
  }
}

static uint64_t int_max(IntW w) {
  switch (w) {
    case IW_I8: return 0x7f;
    case IW_I16: return 0x7fff;
    case IW_I32: return 0x7fffffff;
    default: return 0x7fffffffffffffff;
  }
}
static uint64_t uint_max(IntW w) {
  switch (w) {
    case IW_U8: return 0xff;
    case IW_U16: return 0xffff;
    case IW_U32: case IW_USIZE: return 0xffffffff;
    default: return 0xffffffffffffffff;
  }
}
static uint64_t int_min_mask(IntW w) {
  switch (w) {
    case IW_I8: return 0x80;
    case IW_I16: return 0x8000;
    case IW_I32: return 0x80000000;
    default: return 0x8000000000000000;
  }
}

// the folded value rides the initializer's sem (CVal*)
CVal *ck_const_value(Decl *d) {
  return d->u.const_.init ? d->u.const_.init->sem : NULL;
}

// ------------------------------------------------------------ --set face

// Parses one --set text against a folded const type; a total function
// (refusals report through why, never touch *out).
static bool parse_set_text(Arena *ar, const char *text, Ty *ty, CVal *out,
                           char *why, size_t whylen) {
  if (ty->k == TY_BOOL) {
    if (strcmp(text, "true") == 0 || strcmp(text, "false") == 0) {
      out->k = 3;
      out->b = text[0] == 't';
      return true;
    }
    snprintf(why, whylen, "the bool face takes true or false");
    return false;
  }
  if (ty->k == TY_INT) {
    // [+-]? (0x hex | 0b bin | decimal with _ separators)
    const char *p = text;
    bool neg = false;
    if (*p == '+' || *p == '-') {
      neg = *p == '-';
      p++;
    }
    int base = 10;
    if (p[0] == '0' && (p[1] == 'x' || p[1] == 'X')) { base = 16; p += 2; }
    else if (p[0] == '0' && (p[1] == 'b' || p[1] == 'B')) { base = 2; p += 2; }
    if (!*p) { snprintf(why, whylen, "malformed integer"); return false; }
    uint64_t v = 0;
    for (; *p; p++) {
      if (*p == '_') continue;
      int d;
      if (*p >= '0' && *p <= '9') d = *p - '0';
      else if (*p >= 'a' && *p <= 'f') d = *p - 'a' + 10;
      else if (*p >= 'A' && *p <= 'F') d = *p - 'A' + 10;
      else { snprintf(why, whylen, "malformed integer"); return false; }
      if (d >= base) { snprintf(why, whylen, "malformed integer"); return false; }
      if (v > (UINT64_MAX - (uint64_t)d) / (uint64_t)base) {
        snprintf(why, whylen, "integer overflow");
        return false;
      }
      v = v * (uint64_t)base + (uint64_t)d;
    }
    if (neg && !is_signed_w(ty->w)) {
      snprintf(why, whylen, "%s is unsigned", ty_str(ty));
      return false;
    }
    if (is_signed_w(ty->w)) {
      uint64_t max = int_max(ty->w);
      // -max-1 stores as the wrapped bit pattern
      if (v > max && !(neg && v == max + 1)) {
        snprintf(why, whylen, "out of range for %s", ty_str(ty));
        return false;
      }
      out->k = 1;
      out->i = neg ? (uint64_t)(-(int64_t)v) : v;
      return true;
    }
    if (v > uint_max(ty->w)) {
      snprintf(why, whylen, "out of range for %s", ty_str(ty));
      return false;
    }
    out->k = 1;
    out->i = v;
    return true;
  }
  if (ty->k == TY_FLOAT) {
    char *end = NULL;
    errno = 0;
    double d = strtod(text, &end);
    if (end == text || *end != 0 || !isfinite(d)) {
      snprintf(why, whylen, "malformed or non-finite float");
      return false;
    }
    if (ty->w == FW_F32) {
      float f = (float)d;
      if (!isfinite(f)) {
        snprintf(why, whylen, "out of range for f32");
        return false;
      }
    }
    out->k = 2;
    out->f = d;
    return true;
  }
  if (ty->k == TY_STRING) {
    // the text form of a string is its verbatim content
    out->k = 4;
    out->s = sym_intern(ar, text, strlen(text));
    out->slen = strlen(text);
    return true;
  }
  snprintf(why, whylen, "type %s has no text form", ty_str(ty));
  return false;
}

// Applies a matching --set override to a folded root const; the first
// refusal is recorded on ck (the driver turns it into exit 2).
static void apply_set(Ck *ck, Module *m, Decl *d, Symbol *sym) {
  if (ck->nsets == 0 || m != ck->g->root) return;
  for (size_t i = 0; i < ck->nsets; i++) {
    if (ck->sets[i].name != d->name || ck->sets[i].consumed) continue;
    CVal v;
    char why[128];
    if (ck->set_err[0]) return; // first refusal wins
    if (!parse_set_text(ck->ar, ck->sets[i].text, sym->ty, &v, why,
                        sizeof why)) {
      snprintf(ck->set_err, sizeof ck->set_err,
               "--set %s=%s refused: %s", d->name, ck->sets[i].text, why);
      return;
    }
    CVal *stored = d->u.const_.init->sem;
    *stored = v;
    ck->sets[i].consumed = true;
  }
}

// ------------------------------------------------------------ dead branches

// Folds a checked condition to a comptime-known bool (the pruning
// input; false = unknown, never an error).
bool ck_fold_cond(Ck *ck, Expr *e, bool *out) {
  FoldCtx fc = {.ck = ck};
  g_diag->quiet++;
  jmp_buf saved;
  memcpy(&saved, &g_diag->quiet_jb, sizeof(jmp_buf));
  bool ok = false;
  if (setjmp(g_diag->quiet_jb) == 0) ok = fold_expr(&fc, e);
  g_diag->quiet--;
  memcpy(&g_diag->quiet_jb, &saved, sizeof(jmp_buf));
  if (!ok || fc.val.k != 3) return false;
  *out = fc.val.b;
  return true;
}

// ------------------------------------------------------------ the fixpoint

static void fold_one_const(Ck *ck, Module *m, Decl *d) {
  (void)m;
  Symbol *sym = d->sem;
  if (sym->ty) return; // already folded
  pmap_put(&g_in_progress, d, (void *)1);
  // the annotation (when present) is the consumer
  Ty *want = NULL;
  if (d->u.const_.ty) {
    want = ck_resolve_type(ck, m, d->u.const_.ty, NULL);
    if (want->k == TY_STRUCT || want->k == TY_ENUM || want->k == TY_PTR ||
        want->k == TY_SLICE || want->k == TY_DYN || want->k == TY_FN ||
        want->k == TY_WEAK)
      ck_err_at(d->span,
                "a const annotation must be a builtin type (const values "
                "fold)");
  }
  // check the initializer quietly against the annotation, then fold
  ck->mod = m;
  jmp_buf saved;
  memcpy(&saved, &g_diag->quiet_jb, sizeof(jmp_buf));
  g_diag->quiet++;
  Ty *it = NULL;
  bool checked = false;
  if (setjmp(g_diag->quiet_jb) == 0) {
    it = ck_expr(ck, d->u.const_.init, want);
    checked = true;
  }
  g_diag->quiet--;
  memcpy(&g_diag->quiet_jb, &saved, sizeof(jmp_buf));

  FoldCtx fc = {.ck = ck};
  // fold with the same consumer the checker used
  if (want) {
    // re-fold under the annotation width: literals adopt it
    g_diag->quiet++;
    if (setjmp(g_diag->quiet_jb) == 0) {
      ck_expr(ck, d->u.const_.init, want); // annotations stick
    }
    g_diag->quiet--;
  }
  if (!fold_expr(&fc, d->u.const_.init))
    ck_err_at(d->span, "const '%s' is not comptime-evaluable (%s)", d->name,
              fc.why);
  (void)it;
  (void)checked;
  Ty *ty = want;
  if (!ty) {
    switch (fc.val.k) {
      case 1: ty = ty_int(IW_I32); break;
      case 2: ty = ty_float(FW_F64); break;
      case 3: ty = ty_bool(); break;
      case 4: ty = ty_string(); break;
      default: ty = ty_unit();
    }
  }
  // the value must fit its type (never a silent wrap)
  if (ty->k == TY_INT) {
    bool sat;
    uint64_t wrapped = wrap_to(ty->w, fc.val.i, &sat);
    // unsigned negatives refuse; signed range check via sext round-trip
    if (is_signed_w(ty->w)) {
      if ((int64_t)wrapped != (int64_t)fc.val.i && fc.val.i != wrapped)
        ck_err_at(d->span, "const '%s' does not fit %s", d->name, ty_str(ty));
    } else {
      if (fc.val.i > uint_max(ty->w))
        ck_err_at(d->span, "const '%s' does not fit %s", d->name, ty_str(ty));
    }
  }
  sym->ty = ty;
  CVal *stored = arena_zalloc(ck->ar, sizeof(CVal), 8);
  *stored = fc.val;
  d->u.const_.init->sem = stored;
  pmap_put(&g_in_progress, d, NULL);
  // --set overrides land on root consts after the fold; dependents
  // that already folded re-fold in ck_fold_program's second pass
  apply_set(ck, m, d, sym);
}

static void fold_fixpoint(Ck *ck) {
  for (int round = 0; round < 64; round++) {
    bool progress = false;
    for (size_t i = 0; i < ck->g->nloaded; i++) {
      Module *m = ck->g->loaded[i];
      for (size_t j = 0; j < m->ndecls; j++) {
        Decl *d = m->decls[j];
        if (d->k == D_CONST && !((Symbol *)d->sem)->ty) {
          fold_one_const(ck, m, d);
          progress = true;
        }
      }
    }
    if (!progress) break;
  }
}

void ck_fold_program(Ck *ck) {
  if (g_in_progress.nslots == 0) pmap_init(&g_in_progress, ck->ar);
  fold_fixpoint(ck);
  // an override may have landed after its dependents folded — pin the
  // overridden roots, reset the rest, and re-fold from the overrides
  bool any_set = false;
  for (size_t i = 0; i < ck->nsets; i++)
    if (ck->sets[i].consumed) any_set = true;
  if (any_set) {
    for (size_t i = 0; i < ck->g->nloaded; i++) {
      Module *m = ck->g->loaded[i];
      for (size_t j = 0; j < m->ndecls; j++) {
        Decl *d = m->decls[j];
        if (d->k != D_CONST) continue;
        bool pinned = false;
        if (m == ck->g->root)
          for (size_t k = 0; k < ck->nsets; k++)
            if (ck->sets[k].consumed && ck->sets[k].name == d->name)
              pinned = true;
        if (!pinned) ((Symbol *)d->sem)->ty = NULL;
      }
    }
    fold_fixpoint(ck);
  }
  // a set that matched no root const is a refusal
  for (size_t i = 0; i < ck->nsets; i++)
    if (!ck->sets[i].consumed && !ck->set_err[0])
      snprintf(ck->set_err, sizeof ck->set_err,
               "--set %s refused: unknown name (matches no root const)",
               ck->sets[i].name);
  // anything left is cyclic or unresolvable
  for (size_t i = 0; i < ck->g->nloaded; i++) {
    Module *m = ck->g->loaded[i];
    for (size_t j = 0; j < m->ndecls; j++) {
      Decl *d = m->decls[j];
      if (d->k == D_CONST && !((Symbol *)d->sem)->ty)
        ck_err_at(d->span, "const '%s' cannot be folded (cyclic or "
                           "non-comptime initializer)",
                  d->name);
      // statics fold under the same law
      if (d->k == D_STATIC && !((Symbol *)d->sem)->ty) {
        ck->mod = m;
        FoldCtx fc = {.ck = ck};
        if (!fold_expr(&fc, d->u.static_.init))
          ck_err_at(d->span, "static '%s' initializer is not comptime", d->name);
        Ty *want = ck_resolve_type(ck, m, d->u.static_.ty, NULL);
        ((Symbol *)d->sem)->ty = want;
        CVal *stored = arena_zalloc(ck->ar, sizeof(CVal), 8);
        *stored = fc.val;
        d->u.static_.init->sem = stored;
      }
    }
  }
}
