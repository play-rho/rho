// constfold.c — comptime (B5.1): the const/static folding fixpoint,
// --set overrides with the widened type face, dead-branch pruning.
//
// Law (spec §6, type-system §2): initializers fold over literals,
// other consts (cross-module through use bindings), builtin
// operators (with runtime integer semantics: wrap, MIN/-1; /0 and %0
// are compile errors in comptime position — the panic catalog owns
// them at runtime, not here), and `as` casts. Cycles and non-
// comptime forms are named errors, never silent zeros. --set
// overrides annotated root consts (the build-parameter face: bool,
// all integer widths, f32/f64, string; range-checked; refusal =
// exit 2). Only the live branch of a comptime-known if is checked;
// unreachable modules are pruned from the graph after the fold.
#if !defined(__APPLE__)
#define _DEFAULT_SOURCE
#endif


#include "check_i.h"

#include <math.h>
#include <errno.h>

typedef enum { CV_NONE, CV_INT, CV_FLOAT, CV_BOOL, CV_STR } CvKind;

typedef struct CVal {
    CvKind kind;
    u64 i;
    double f;
    bool b;
    const char *s;
    usize slen;
    const Ty *vt;   // the value's annotated birth type (a const's
                    // declaration); NULL = the i32 literal default
} CVal;

static Map *cvals;   // decl decimal key -> CVal*

static const char *cv_key(Node *d) {
    char tmp[32];
    snprintf(tmp, sizeof tmp, "c%llx", (unsigned long long)(uintptr_t)d);
    static Map *keys;
    if (!keys) keys = map_new();
    char *k = map_get(keys, tmp);
    if (!k) {
        k = arena_strdup(g_ar, tmp);
        map_put(keys, tmp, k);
    }
    return k;
}

CVal *ck_const_val(Node *d) {
    return map_get(cvals, cv_key(d));
}

void ck_set_const_val(Node *d, CVal v) {
    // the stored value carries its birth width: the declaration's
    // annotation (defect 87 — a comptime-if condition folds with a
    // NULL ambient ctx; without the vt an i64/u64 const compared
    // at the i32 default and 1730000000000000000 > 0 folded false)
    if (!v.vt && d->kind == ND_CONST && d->u.konst.ty)
        v.vt = d->u.konst.ty;
    CVal *p = arena_alloc(g_ar, sizeof *p, 16);
    *p = v;
    map_put(cvals, cv_key(d), p);
}

// ---- integer wrap helpers ------------------------------------------------------------

// The signed reading of a width-truncated raw value (CV_INT stores
// zero-extended width bits), and the type's width in bits.
static i64 cv_sext(u64 v, const Ty *t) {
    switch (t ? t->kind : TY_I32) {
    case TY_I8: return (i64)(i8)(u8)v;
    case TY_I16: return (i64)(i16)(u16)v;
    case TY_I32: return (i64)(i32)(u32)v;
    default: return (i64)v;
    }
}

static bool cv_unsigned(const Ty *t) {
    switch (t ? t->kind : TY_I32) {
    case TY_U8: case TY_U16: case TY_U32: case TY_U64: case TY_USIZE:
        return true;
    default:
        return false;
    }
}

static u32 cv_bits(const Ty *t) {
    switch (t ? t->kind : TY_I32) {
    case TY_I8: case TY_U8: return 8;
    case TY_I16: case TY_U16: return 16;
    case TY_I32: case TY_U32: return 32;
    default: return 64;
    }
}

static u64 wrap_int(u64 v, const Ty *t) {
    switch (t ? t->kind : TY_I32) {
    // signed widths store their SIGN-EXTENDED reading (the lane
    // convention: the emitter reads v.i raw, and a zero-extended
    // negative narrow const once printed 255 for i8 -1 — defect
    // 91; the fold's own paths re-truncate from the low bits, so
    // they read either stored form the same)
    case TY_I8: return (u64)(i64)(i8)v;
    case TY_I16: return (u64)(i64)(i16)v;
    case TY_I32: return (u64)(i64)(i32)(u32)v;
    case TY_I64: return v;
    case TY_U8: return v & 0xFF;
    case TY_U16: return v & 0xFFFF;
    case TY_U32: return v & 0xFFFFFFFF;
    case TY_U64: return v;
    case TY_USIZE: return v & 0xFFFFFFFF;
    default: return v;
    }
}

// The effective integer context of a fold: the WIDEST of the
// ambient ctx and the operands' annotated birth types wins (a
// width tie prefers an operand's own type — the ambient ctx of a
// comptime-if condition is NULL/i32). NULL when nothing is
// annotated: the callers' cv_* helpers read that as the i32
// literal default, which is the L4 law for bare literals. A
// non-integer ambient (Bool — the comptime_bool entry, or a
// bool-annotated const decl) passes through untouched: the cv_*
// switches treat it as the 64-bit no-wrap default, which is the
// pre-existing reading and the correct one for `const P: bool =
// NEG == -1;` (wrapping -1 at an i32 default zero-extends it
// into a positive reading and the compare flips).
static const Ty *fold_eff_ty(const Ty *ctx, const Ty *a, const Ty *b) {
    const Ty *cands[3] = { a, b, ctx };
    const Ty *best = NULL;
    u32 bw = 0;
    for (usize i = 0; i < 3; i++) {
        const Ty *t = cands[i];
        if (!t) continue;
        u32 w = cv_bits(t);
        if (w > bw) { best = t; bw = w; }
    }
    return best;
}

// ---- the fold -----------------------------------------------------------------------------

static bool fold_expr(Ck *c, Node *e, CVal *out, Ty *ty_ctx) {
    // the literal cases below write only their own fields — vt
    // must read as NULL for them, never as the caller's stale
    // stack (a leftover Ty* once rode l.vt into fold_eff_ty and
    // (-51) >= 24 folded true through cv_sext's no-truncation
    // default — fuzz seed 153's trap, resurrected)
    memset(out, 0, sizeof *out);
    switch (e->kind) {
    case ND_INT:
        out->kind = CV_INT;
        out->i = e->u.lit.ival;
        // CUT 11c: a suffixed literal carries its birth type — the
        // fold's width law (fold_eff_ty) must see `1usize + 2usize`
        // as usize, not the bare-literal i32 default
        out->vt = ty_of_int_suffix(e->u.lit.isuff);
        return true;
    case ND_FLOAT:
        out->kind = CV_FLOAT;
        out->f = e->u.lit.fval;
        return true;
    case ND_BOOL:
        out->kind = CV_BOOL;
        out->b = e->u.lit.bval;
        return true;
    case ND_STRING:
        out->kind = CV_STR;
        out->s = e->u.lit.sval;
        out->slen = e->u.lit.slen;
        return true;
    case ND_PATH: {
        // constants through any binding the path resolves to
        Sem *r = ck_resolve_path(c, c->cur_mod, e->u.path.segs);
        if (r && r->item && r->item->kind == ND_CONST) {
            CVal *v = ck_const_val(r->item);
            if (!v) return false;   // not folded yet (fixpoint retries)
            *out = *v;
            return true;
        }
        return false;
    }
    case ND_UNARY: {
        CVal v;
        if (!fold_expr(c, e->u.unary.opnd, &v, ty_ctx)) return false;
        switch (e->u.unary.op) {
        case UN_NEG:
            if (v.kind == CV_INT) {
                out->kind = CV_INT;
                { const Ty *ne = fold_eff_ty(ty_ctx, v.vt, NULL);
                  out->i = wrap_int(0 - v.i, ne);   // two's complement wrap
                  out->vt = ne && ty_is_int((Ty *)ne) ? ne : NULL; }
                return true;
            }
            if (v.kind == CV_FLOAT) {
                out->kind = CV_FLOAT;
                out->f = -v.f;
                return true;
            }
            return false;
        case UN_NOT:
            if (v.kind == CV_BOOL) {
                out->kind = CV_BOOL;
                out->b = !v.b;
                return true;
            }
            return false;
        case UN_BITNOT:
            if (v.kind == CV_INT) {
                out->kind = CV_INT;
                { const Ty *ne = fold_eff_ty(ty_ctx, v.vt, NULL);
                  out->i = wrap_int(~v.i, ne);
                  out->vt = ne && ty_is_int((Ty *)ne) ? ne : NULL; }
                return true;
            }
            return false;
        }
        return false;
    }
    case ND_BINARY: {
        CVal l, r;
        if (!fold_expr(c, e->u.binary.l, &l, ty_ctx)) return false;
        if (!fold_expr(c, e->u.binary.r, &r, ty_ctx)) return false;
        if (l.kind == CV_STR && r.kind == CV_STR
            && e->u.binary.op == OP_ADD) {
            // literal + folds (the pool fold is emit-side; the fold
            // here serves const initializers)
            usize nl = l.slen + r.slen;
            char *j = arena_alloc(g_ar, nl ? nl : 1, 8);
            memcpy(j, l.s, l.slen);
            memcpy(j + l.slen, r.s, r.slen);
            out->kind = CV_STR;
            out->s = j;
            out->slen = nl;
            return true;
        }
        if (l.kind == CV_STR && r.kind == CV_STR
            && e->u.binary.op == OP_EQ) {
            out->kind = CV_BOOL;
            out->b = l.slen == r.slen && memcmp(l.s, r.s, l.slen) == 0;
            return true;
        }
        if (l.kind == CV_BOOL && r.kind == CV_BOOL) {
            out->kind = CV_BOOL;
            switch (e->u.binary.op) {
            case OP_AND: out->b = l.b && r.b; return true;
            case OP_OR: out->b = l.b || r.b; return true;
            case OP_EQ: out->b = l.b == r.b; return true;
            case OP_NE: out->b = l.b != r.b; return true;
            default: return false;
            }
        }
        if (l.kind == CV_FLOAT || r.kind == CV_FLOAT) {
            if (l.kind != CV_FLOAT || r.kind != CV_FLOAT) return false;
            double a = l.f, b = r.f;
            switch (e->u.binary.op) {
            case OP_ADD: out->f = a + b; break;
            case OP_SUB: out->f = a - b; break;
            case OP_MUL: out->f = a * b; break;
            case OP_DIV: out->f = a / b; break;
            case OP_LT: out->kind = CV_BOOL; out->b = a < b; return true;
            case OP_LE: out->kind = CV_BOOL; out->b = a <= b; return true;
            case OP_GT: out->kind = CV_BOOL; out->b = a > b; return true;
            case OP_GE: out->kind = CV_BOOL; out->b = a >= b; return true;
            case OP_EQ: out->kind = CV_BOOL; out->b = a == b; return true;
            case OP_NE: out->kind = CV_BOOL; out->b = a != b; return true;
            default: return false;
            }
            out->kind = CV_FLOAT;
            return true;
        }
        if (l.kind != CV_INT || r.kind != CV_INT) return false;
        u64 a = l.i, b = r.i;
        const Ty *eff = fold_eff_ty(ty_ctx, l.vt, r.vt);
        bool uns = cv_unsigned(eff);
        u32 bits = cv_bits(eff);
        u64 count_mask = bits - 1;   // shifts mask by the LEFT width
        switch (e->u.binary.op) {
        case OP_ADD: out->i = wrap_int(a + b, eff); break;
        case OP_SUB: out->i = wrap_int(a - b, eff); break;
        case OP_MUL: out->i = wrap_int(a * b, eff); break;
        case OP_DIV:
        case OP_MOD: {
            u64 bz = uns ? (b == 0) : (wrap_int(b, eff) == 0);
            if (bz) {
                diag_err(e->span, "division by zero is not comptime");
                c->ok = false;
                return false;
            }
            if (uns) {
                // unsigned: plain width division, no MIN/-1 case
                u64 wa = wrap_int(a, eff), wb = wrap_int(b, eff);
                out->i = wrap_int(e->u.binary.op == OP_DIV ? wa / wb
                                                           : wa % wb,
                                  eff);
            } else if (e->u.binary.op == OP_DIV) {
                i64 sa = cv_sext(a, eff), sb = cv_sext(b, eff);
                // MIN / -1 = MIN (spec §4)
                u64 q = (sa == (i64)1 << 63 && sb == -1)
                        ? (u64)(i64)((u64)1 << 63) : (u64)(sa / sb);
                out->i = wrap_int(q, eff);
            } else {
                i64 sa = cv_sext(a, eff), sb = cv_sext(b, eff);
                u64 r2 = (sa == (i64)((u64)1 << 63) && sb == -1)
                         ? 0 : (u64)(sa % sb);
                out->i = wrap_int(r2, eff);
            }
            break;
        }
        case OP_SHL: out->i = wrap_int(a << (b & count_mask), eff); break;
        case OP_SHR:
            if (uns) {
                out->i = wrap_int(wrap_int(a, eff) >> (b & count_mask),
                                  eff);
            } else {
                // arithmetic: sign-extend first, wrap back
                i64 sa = cv_sext(a, eff);
                out->i = wrap_int((u64)(sa >> (b & count_mask)), eff);
            }
            break;
        case OP_BITAND: out->i = a & b; break;
        case OP_BITOR: out->i = a | b; break;
        case OP_BITXOR: out->i = a ^ b; break;
        case OP_LT: case OP_LE: case OP_GT: case OP_GE:
        case OP_EQ: case OP_NE: {
            // ordering follows the type's signedness: signed types
            // compare their sign-extended readings, unsigned types
            // their width-truncated bit patterns (fuzz seed 153:
            // (-51) >= 24 once folded true as a u64 compare)
            if (getenv("RHO_CF_DBG"))
                fprintf(stderr, "CF cmp: a=%llx b=%llx uns=%d\n",
                        (unsigned long long)a, (unsigned long long)b,
                        (int)uns);
            u64 wa, wb;
            if (uns) {
                wa = wrap_int(a, eff);
                wb = wrap_int(b, eff);
            } else {
                wa = (u64)cv_sext(a, eff);
                wb = (u64)cv_sext(b, eff);
            }
            out->kind = CV_BOOL;
            if (uns) {
                switch (e->u.binary.op) {
                case OP_LT: out->b = wa < wb; break;
                case OP_LE: out->b = wa <= wb; break;
                case OP_GT: out->b = wa > wb; break;
                case OP_GE: out->b = wa >= wb; break;
                case OP_EQ: out->b = wa == wb; break;
                case OP_NE: out->b = wa != wb; break;
                default: break;
                }
            } else {
                i64 sa = (i64)wa, sb = (i64)wb;
                switch (e->u.binary.op) {
                case OP_LT: out->b = sa < sb; break;
                case OP_LE: out->b = sa <= sb; break;
                case OP_GT: out->b = sa > sb; break;
                case OP_GE: out->b = sa >= sb; break;
                case OP_EQ: out->b = sa == sb; break;
                case OP_NE: out->b = sa != sb; break;
                default: break;
                }
            }
            return true;
        }
        default:
            return false;
        }
        out->kind = CV_INT;
        // arithmetic rides the effective width up (vt stays an
        // integer type: a Bool ambient means no-wrap, not a type)
        out->vt = eff && ty_is_int((Ty *)eff) ? eff : NULL;
        return true;
    }
    case ND_AS: {
        CVal v;
        if (!fold_expr(c, e->u.as_.expr, &v, NULL)) return false;
        Ty *to = e->u.as_.to;
        if (v.kind == CV_INT && to) {
            out->kind = CV_INT;
            if (ty_is_float(to)) {
                // int → float exact
                out->kind = CV_FLOAT;
                i64 sv = (i64)cv_sext(v.i, v.vt);
                out->f = to->kind == TY_F32 ? (double)(float)sv : (double)sv;
                return true;
            }
            out->vt = to;
            out->i = wrap_int(v.i, to);
            return true;
        }
        if (v.kind == CV_FLOAT && to) {
            if (ty_is_float(to)) {
                out->kind = CV_FLOAT;
                out->f = to->kind == TY_F32 ? (double)(float)v.f : v.f;
                return true;
            }
            out->kind = CV_INT;
            double t = trunc(v.f);
            if (isnan(v.f)) { out->i = 0; return true; }
            if (t >= 9223372036854775807.0) { out->i = UINT64_MAX; return true; }
            if (t <= -9223372036854775808.0) { out->i = (u64)(i64)INT64_MIN; return true; }
            out->vt = to;
            out->i = wrap_int((u64)(i64)t, to);
            return true;
        }
        return false;
    }
    default:
        return false;
    }
}

// ---- the fixpoint --------------------------------------------------------------------------

void ck_fold_all(Ck *c) {
    if (!cvals) cvals = map_new();
    bool progress = true;
    while (progress) {
        progress = false;
        for (usize m = 0; m < ALEN(c->g->modules); m++) {
            Module *mod = c->g->modules[m];
            if (!mod->pf) continue;
            for (usize d = 0; d < ALEN(mod->pf->decls); d++) {
                Node *n = mod->pf->decls[d];
                if (n->kind != ND_CONST && n->kind != ND_STATIC) continue;
                if (map_get(cvals, cv_key(n))) continue;
                CkFn cf;
                memset(&cf, 0, sizeof cf);
                CkFn *saved = c->cur;
                Module *saved_mod = c->cur_mod;
                c->cur = &cf;
                c->cur_mod = mod;
                CVal v;
                if (fold_expr(c, n->u.konst.init, &v, n->u.konst.ty)) {
                    ck_set_const_val(n, v);
                    progress = true;
                }
                c->cur = saved;
                c->cur_mod = saved_mod;
            }
        }
    }
    // leftovers are cycles or non-comptime forms
    for (usize m = 0; m < ALEN(c->g->modules); m++) {
        Module *mod = c->g->modules[m];
        if (!mod->pf) continue;
        for (usize d = 0; d < ALEN(mod->pf->decls); d++) {
            Node *n = mod->pf->decls[d];
            if (n->kind != ND_CONST && n->kind != ND_STATIC) continue;
            if (map_get(cvals, cv_key(n))) continue;
            if (n->u.konst.init
                && n->u.konst.init->kind == ND_TUPLE) {
                // W.0.2.3b: the named refusal — the fold substitutes
                // Const nodes only; never a silent non-fold
                diag_err(n->span, "the initializer of '%s' is a tuple "
                         "literal — a tuple literal is not a comptime "
                         "value", sym_str(n->u.konst.name));
                c->ok = false;
                continue;
            }
            if (n->u.konst.init
                && n->u.konst.init->kind == ND_ARRAY_REP) {
                // W.0.2.3c: the array twin of the tuple refusal (the
                // repeat form is unambiguously an array; a comma
                // list has no type here and keeps the generic text)
                diag_err(n->span, "the initializer of '%s' is an array "
                         "literal — an array literal is not a comptime "
                         "value", sym_str(n->u.konst.name));
                c->ok = false;
                continue;
            }
            diag_err(n->span, "the initializer of '%s' is not comptime "
                     "(a cycle or a non-constant form)",
                     sym_str(n->u.konst.name));
            c->ok = false;
        }
    }
}

// ---- --set -----------------------------------------------------------------------------

bool ck_apply_set(Ck *c, const char *name, const char *value, Node **out) {
    if (!cvals) cvals = map_new();   // --set runs before the fold
    *out = NULL;
    ModSyms *rs = ck_syms_of(c, c->g->root);
    Node *k = rs ? map_get(rs->consts, name) : NULL;
    if (!k && c->pre) {
        // W.0.2.3h h4 (§27-5): the CAPABILITY consts live in the
        // prelude — have_threads is overridable like any root
        // const (the target profile seats its default)
        ModSyms *ps = ck_syms_of(c, c->prelude);
        k = ps ? map_get(ps->consts, name) : NULL;
    }
    if (!k && strchr(name, '.')) {
        // W.R19 C2: `--set mod.sub.NAME=value` — any module's
        // top-level const, compile-time only (the set rides the
        // same decl-keyed value map the fold reads). The segments
        // before the leaf walk the scope's module bindings; the
        // leaf resolves a const of the bound module
        Module *cur = c->cur_mod ? c->cur_mod : c->g->root;
        char buf[256];
        usize n = strlen(name);
        if (n < sizeof buf) {
            memcpy(buf, name, n + 1);
            char *seg = buf;
            bool walk_ok = true;
            for (;;) {
                char *dot = strchr(seg, '.');
                if (!dot) break;
                *dot = 0;
                Binding *b = cur ? map_get(cur->imports, seg) : NULL;
                if (!b || b->kind != BIND_MODULE || !b->m) {
                    walk_ok = false;
                    break;
                }
                cur = b->m;
                seg = dot + 1;
            }
            if (walk_ok) {
                ModSyms *cms = ck_syms_of(c, cur);
                k = cms ? map_get(cms->consts, seg) : NULL;
            }
        }
    }
    if (!k) {
        diag_usage("--set: '%s' is not a root const", name);
        return false;
    }
    if (!k->u.konst.ty) {
        diag_usage("--set: '%s' has no annotation — build parameters "
                   "declare their type", name);
        return false;
    }
    Ty *t = k->u.konst.ty;
    CVal v;
    memset(&v, 0, sizeof v);
    if (t->kind == TY_BOOL) {
        if (strcmp(value, "true") == 0 || strcmp(value, "false") == 0) {
            v.kind = CV_BOOL;
            v.b = strcmp(value, "true") == 0;
        } else {
            diag_usage("--set %s: 'true' or 'false', got '%s'", name, value);
            return false;
        }
    } else if (ty_is_int(t)) {
        char *end = NULL;
        errno = 0;
        unsigned long long parsed;
        bool neg = false;
        if (cv_unsigned(t)) {
            // unsigned annotations read their full 64-bit range
            // (strtoll clamps and refuses everything >= 2^63)
            parsed = strtoull(value, &end, 0);
            if (end && *end == '\0' && errno == 0
                && memchr(value, '-', strlen(value))) {
                diag_usage("--set %s: an unsigned integer, got '%s'",
                           name, value);
                return false;
            }
        } else {
            long long s = strtoll(value, &end, 0);
            neg = s < 0;
            parsed = (unsigned long long)s;
        }
        if (!end || *end != '\0' || errno != 0) {
            diag_usage("--set %s: an integer, got '%s'", name, value);
            return false;
        }
        // range check against the annotation
        Ty probe = *t;
        if (!ck_int_fits(&probe, (u64)parsed, neg)) {
            diag_usage("--set %s: %s out of range for '%s'", name, value,
                       ty_fmt(t));
            return false;
        }
        v.kind = CV_INT;
        v.i = wrap_int((u64)parsed, t);
    } else if (ty_is_float(t)) {
        char *end = NULL;
        double d = strtod(value, &end);
        if (!end || *end != '\0' || !isfinite(d)) {
            diag_usage("--set %s: a finite float, got '%s'", name, value);
            return false;
        }
        v.kind = CV_FLOAT;
        v.f = t->kind == TY_F32 ? (double)(float)d : d;
    } else if (t->kind == TY_STRING) {
        v.kind = CV_STR;
        v.s = value;
        v.slen = strlen(value);
    } else {
        diag_usage("--set: '%s' has no text form ('%s')", name, ty_fmt(t));
        return false;
    }
    ck_set_const_val(k, v);
    *out = k;
    return true;
}

// Does this expression fold to a comptime-known boolean?
bool ck_comptime_bool(Ck *c, Node *e, bool *val) {
    CVal v;
    if (!fold_expr(c, e, &v, NULL)) return false;
    if (v.kind != CV_BOOL) return false;
    *val = v.b;
    return true;
}


// the public shape of a folded value (the emitter's statics/consts)
bool ck_const_value(Node *decl, CkCv *out) {
    CVal *v = ck_const_val(decl);
    if (!v || !out) return false;
    memset(out, 0, sizeof *out);
    switch (v->kind) {
    case CV_INT: out->kind = 0; out->i = v->i; return true;
    case CV_FLOAT: out->kind = 1; out->f = v->f; return true;
    case CV_BOOL: out->kind = 2; out->b = v->b; return true;
    case CV_STR: out->kind = 3; out->s = v->s; out->slen = v->slen;
        return true;
    default: return false;
    }
}

// The folded value's kind for type inference (1..4 as above).
void *ck_const_val_public(Node *d) {
    CVal *v = map_get(cvals, cv_key(d));
    return v ? (void *)v : NULL;
}

// CUT 11c: the folded value's birth type for inference — an
// unannotated const whose init carries a width (a suffixed literal
// or arithmetic over them) infers that width, not the i32 default
const Ty *ck_const_val_ty_public(Node *d) {
    CVal *v = map_get(cvals, cv_key(d));
    return v && v->kind == CV_INT && ty_is_int((Ty *)v->vt) ? v->vt
                                                           : NULL;
}
