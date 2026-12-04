// emit_enum.c — the enum layer (B7.2): layouts, variant constructors,
// pattern tests, match lowering, '?' propagation, enum == and as i32.
//
// Value model: an enum value is a uniform slot row [tag: i32, payload
// slots...] shaped by the widest variant; every variant zero-fills the
// slots it does not use. Slot lanes unify across variants — an 8-byte
// payload anywhere at slot k widens that slot (i64 preferred over f64,
// i32 over f32); the losing kind bit-parks through reinterpret, which
// is exact in both directions. Eq per slot follows the payload kinds:
// integer slots compare as integers, f32/f64 slots by IEEE; a slot
// that mixes float and integer payloads has no single law and refuses
// (full per-variant dispatch rides B7.5).
//
// Generic enums (the prelude's Option/Result) instantiate through the
// type arguments carried on the USE site's type; the substitution is
// the checker's own (ck_subst_ty over the decl's gparams).

#include "emit_i.h"
#include "emit.h"   // W.0.2.3h h4: g_emit_threads (the profile guard)
#include "diag.h"

// W.0.2.5a: the string-literal pattern folds into the pool (the
// per-file law emit_str.c/emit.c already ride)
#define POOL_BASE (em->pool_base)

typedef struct ELayout {
    Node *decl;         // the enum declaration
    u32 nslots;         // 1 + max payload slot count
    ValType *lanes;     // nslots lanes (slot 0 is the i32 tag)
    u8 *slot_kind;      // per slot: 0 int, 1 f32, 2 f64, 3 mixed
    Ty ***vtys;         // per variant: substituted payload field tys
    Ty ***vrows;        // per variant: per payload-ROW slot, the ty
                        // that produced it (B7.5 comparisons: pair
                        // payloads span two adjacent i32 lanes)
    u32 *rowlens;       // per variant: payload lane count
    ValType **rows;     // per variant: the variant's own payload lanes
} ELayout;

// lane unify order: i64 > f64 > i32 > f32 (wider wins; equal widths
// prefer the integer kind so float bits park, never the converse)
static int lane_rank(ValType v) {
    switch (v) {
    case VT_V128: return 4;   // W.0.2.3j: never unified in practice
                             // (v128 payload lanes are refused)
    case VT_I64: return 3;
    case VT_F64: return 2;
    case VT_I32: return 1;
    case VT_F32: return 0;
    }
    return 1;
}

static int lane_bytes(ValType v) {
    return v == VT_I64 || v == VT_F64 ? 8 : 4;
}

Node *enum_decl_of(Em *em, Ty *t) {
    if (!t || t->kind != TY_APP || !t->u.app.name.id) return NULL;
    TypeSym *ts = ck_lookup_type_emit(g_ck, em->cur_mod, t->u.app.name);
    return ts && ts->decl->kind == ND_ENUM ? ts->decl : NULL;
}

bool ty_is_enum_inst(Em *em, Ty *t) {
    return enum_decl_of(em, t) != NULL;
}

// substitute the decl's generic parameters by the instance's args
static Ty *emit_subst(Em *em, Ty *t, Node *decl, Ty *inst) {
    (void)em;
    GParam *gps = decl->u.enum_.gparams;
    if (!gps || !inst || !inst->u.app.args) return t;
    if (ALEN(inst->u.app.args) != ALEN(gps)) return t;
    Subst *subs = NULL;
    for (usize i = 0; i < ALEN(gps); i++) {
        Subst s = { gps[i].name, inst->u.app.args[i] };
        APUSH(subs, s);
    }
    Ty *r = ck_subst_ty(g_ck, t, subs);
    return r;
}

// The lanes a payload ty occupies: scalars one lane, pairs two i32s,
// nested enums their full uniform row (tag included).
ValType *payload_lanes(Em *em, Ty *t, u32 *n);

static ELayout *elayout_of(Em *em, Ty *inst, Module *home) {
    Node *decl = enum_decl_of(em, inst);
    if (!decl) return NULL;
    // key by instance + decl: same-named enums in different modules
    // must never share a layout
    const char *key = arena_sprintf(g_ar, "%s@%p", ty_fmt(inst),
                                    (void *)decl);
    void *hit = map_get(em->elayouts, key);
    if (hit) return hit;
    // the in-progress guard: a direct self-payload (the checker's
    // recursion law refuses it, but check order must never be able
    // to segfault the emitter)
    if (map_get(em->elayouts_inflight, key)) {
        diag_err(decl->span, "enum '%s' embeds itself without "
                 "indirection", sym_str(decl->u.enum_.name));
        em->bad = true;
        return NULL;
    }
    map_put(em->elayouts_inflight, (char *)key, (void *)1);
    ELayout *E = arena_alloc(g_ar, sizeof *E, 8);
    memset(E, 0, sizeof *E);
    E->decl = decl;
    Module *saved = em->cur_mod;
    if (home) em->cur_mod = home;

    usize nv = ALEN(decl->u.enum_.variants);
    // per-variant lane rows first (payload only), then unify per slot
    ValType **rows = NULL;   // per variant
    Ty ***vrows = NULL;      // per variant, per row slot: source ty
    u32 *rowlens = NULL;
    Ty ***vtys = NULL;
    for (usize i = 0; i < nv; i++) {
        VariantDef *v = &decl->u.enum_.variants[i];
        ValType *row = NULL;
        Ty **vrow = NULL;
        Ty **tys = NULL;
        usize nf = v->form == 1 ? ALEN(v->tuple_tys)
                  : v->form == 2 ? ALEN(v->fields) : 0;
        for (usize k = 0; k < nf; k++) {
            Ty *ft = v->form == 1 ? v->tuple_tys[k] : v->fields[k].ty;
            Ty *st = emit_subst(em, ft, decl, inst);
            if (st->kind == TY_WEAK || st->kind == TY_FN) {
                diag_err(decl->span,
                         "enum '%s': weak and fn payloads ride the "
                         "weak-views wave (B7.5 part 3)",
                         sym_str(decl->u.enum_.name));
                em->bad = true;
            }
            u32 ln;
            ValType *ls = payload_lanes(em, st, &ln);
            for (u32 j = 0; j < ln; j++) {
                APUSH(row, ls[j]);
                APUSH(vrow, st);
            }
            APUSH(tys, st);
        }
        u32 rowlen = (u32)ALEN(row);
        APUSH(rows, row);
        APUSH(vrows, vrow);
        APUSH(rowlens, rowlen);
        APUSH(vtys, tys);
    }
    u32 maxs = 0;
    for (usize i = 0; i < nv; i++)
        if (rowlens[i] > maxs) maxs = rowlens[i];
    E->nslots = 1 + maxs;
    E->lanes = NULL;
    E->slot_kind = NULL;
    for (u32 k = 0; k < E->nslots; k++) {
        ValType lane = VT_I32;
        u8 kind = 255;   // unset
        for (usize i = 0; i < nv; i++) {
            if (k == 0 || k > rowlens[i]) {
                if (k == 0) continue;   // the tag lane
                // this variant leaves the slot zero: i32 lane, int kind
                if (kind == 255) { lane = VT_I32; kind = 0; }
                else if (kind != 0) kind = 3;
                continue;
            }
            ValType cl = rows[i][k - 1];
            if (lane_rank(cl) > lane_rank(lane)) lane = cl;
            u8 ck2 = cl == VT_F32 ? 1 : cl == VT_F64 ? 2 : 0;
            if (kind == 255) kind = ck2;
            else if (kind != ck2) kind = 3;
        }
        if (kind == 255) kind = 0;
        APUSH(E->lanes, lane);
        APUSH(E->slot_kind, kind);
    }
    E->vtys = vtys;
    E->vrows = vrows;
    E->rowlens = rowlens;
    E->rows = rows;
    map_put(em->elayouts, key, E);
    em->cur_mod = saved;
    return E;
}

ValType *payload_lanes(Em *em, Ty *t, u32 *n) {
    ValType *ls = NULL;
    if (!t) {   // an un-annotated param (a self receiver): one i32
        ValType a = VT_I32;
        APUSH(ls, a);
        *n = 1;
        return ls;
    }
    if (t->kind == TY_UNIT) {   // B3 (§17): unit rides no lanes
        *n = 0;
        return NULL;
    }
    if (ty_is_pair(t)) {
        ValType a = VT_I32, b = VT_I32;
        APUSH(ls, a);
        APUSH(ls, b);
    } else if (t->kind == TY_FN) {
        // a fn value: [fnidx, capture box]
        ValType a = VT_I32, b = VT_I32;
        APUSH(ls, a);
        APUSH(ls, b);
    } else if (t->kind == TY_TUPLE) {
        // W.0.2.3b: the tag-less row — each element's own lanes,
        // concatenated in element order (no cross-element widening:
        // there is no variant unification to do). weak and fn
        // elements refuse, the enum-payload law (B7.5 part 3)
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++) {
            Ty *et = t->u.tuple.elems[i];
            if (et && (et->kind == TY_WEAK || et->kind == TY_FN)) {
                diag_err(SPAN_NONE, "tuple '%s': weak and fn "
                         "elements ride the weak-views wave",
                         ty_fmt(t));
                em->bad = true;
            }
        }
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++) {
            u32 ln;
            ValType *els = payload_lanes(em, t->u.tuple.elems[i], &ln);
            for (u32 j = 0; j < ln; j++) APUSH(ls, els[j]);
        }
    } else if (t->kind == TY_ARRAY) {
        // W.0.2.3c: the fixed-arity row — the element's lanes
        // repeated N times, no cross-element widening. The CAP
        // enforces here (the emitter is the one that can size an
        // enum element): total lanes <= 128, total bytes <= 512
        Ty *el = t->u.array.elem;
        if (el && (el->kind == TY_WEAK || el->kind == TY_FN)) {
            diag_err(SPAN_NONE, "array '%s': weak and fn elements "
                     "ride the weak-views wave", ty_fmt(t));
            em->bad = true;
        }
        u32 ln;
        ValType *els = payload_lanes(em, el, &ln);
        u32 bytes = 0;
        for (u32 j = 0; j < ln; j++) bytes += (u32)emit_lane_bytes(els[j]);
        u32 total = ln * t->u.array.n;
        if (total > 128 || bytes * t->u.array.n > 512) {
            diag_err(SPAN_NONE, "array '%s' exceeds the inline cap "
                     "(N x element width <= 512 bytes and lanes "
                     "<= 128); a heap buffer (make, slices) is the "
                     "large path", ty_fmt(t));
            em->bad = true;
        }
        for (u32 i = 0; i < t->u.array.n; i++)
            for (u32 j = 0; j < ln; j++) APUSH(ls, els[j]);
    } else if (t->kind == TY_APP && t->u.app.name.id) {
        ELayout *E = elayout_of(em, t, NULL);
        if (!E) { ValType a = VT_I32; APUSH(ls, a); }
        else {
            for (u32 k = 0; k < E->nslots; k++) APUSH(ls, E->lanes[k]);
        }
    } else if (t && (t->kind == TY_SHARED || t->kind == TY_ATOMIC)) {
        // W.0.2.3h §27-6/7: the wasm32/wasi profile carries no
        // atomics — a module using them would fail validation.
        // The refusal is the named diagnostic here, never a raw
        // validation failure; the surface rides the wasi-threads
        // profile (or a --set have_threads dead branch prunes it).
        // h4: under the threads profile BOTH cells seat (Atomic's
        // scalar slot; Shared's wrapper — a one-field rc cell, an
        // i32 ref lane each)
        if (!g_emit_threads) {
            diag_err(SPAN_NONE, "the %s profile carries no "
                     "atomics: '%s' needs the wasi-threads profile "
                     "(type-system §27)",
                     g_emit_threads ? "wasm32/wasi-threads" : "wasm32/wasi",
                     ty_fmt(t));
            em->bad = true;
        }
        ValType a = VT_I32;
        APUSH(ls, a);
    } else {
        ValType a = lane_of(t);
        APUSH(ls, a);
    }
    *n = (u32)ALEN(ls);
    return ls;
}

// ---- shared slot services --------------------------------------------------------

// ELayout accessors for the comparison layer (emit_eq.c): the lane
// rows and payload tys the tag-dispatched comparisons walk.
ValType *enum_lanes(Em *em, Ty *inst, u32 *n) {
    ELayout *E = elayout_of(em, inst, NULL);
    if (!E) { *n = 0; return NULL; }
    *n = E->nslots;
    return E->lanes;
}

ValType *enum_row_lanes(Em *em, Ty *inst, usize vi, u32 *n) {
    ELayout *E = elayout_of(em, inst, NULL);
    if (!E || !E->rows || vi >= ALEN(E->rows)) { *n = 0; return NULL; }
    *n = E->rowlens[vi];
    return E->rows[vi];
}

Ty **enum_row_tys(Em *em, Ty *inst, usize vi) {
    ELayout *E = elayout_of(em, inst, NULL);
    if (!E || vi >= ALEN(E->vtys)) return NULL;
    return E->vtys[vi];
}

u32 enum_variant_count(Em *em, Ty *inst) {
    Node *decl = enum_decl_of(em, inst);
    return decl ? (u32)ALEN(decl->u.enum_.variants) : 0;
}

// ---- the S1.3 conversion (CUT 1): the tag-dispatched ref walk -------------------
//
// Under the conversion an enum value's payload lanes own their +1s
// (the constructor absorbs them): every COPY of the row retains its
// managed payload lanes, every DEATH releases them — tag-dispatched,
// because only the live variant's lanes are real (the others are
// the ctor's zeros; releasing a zero rides the kernel's pool guard,
// but skipping the dead variants is the walk's own law). Managed
// payload kinds: struct refs (k.retain/k.release, the Shared twin
// through k_keep_of/k_drop_of), buffers (sretain/srelease on the
// pair's ptr lane), nested enums (the recursed walk — the nested
// row parks tag-first at the field's lane offset). Weak and fn
// payloads refuse at the layout (B7.5 part 3), so the walk never
// meets them. Programs whose enums carry no managed payload emit
// NOTHING at any conversion seat (the guard every site applies —
// the byte law for the Option[i32] world).

// does any variant of this instance carry a managed payload lane?
bool enum_has_managed(Em *em, Ty *inst) {
    Node *decl = enum_decl_of(em, inst);
    if (!decl) return false;
    usize nv = ALEN(decl->u.enum_.variants);
    for (usize i = 0; i < nv; i++) {
        VariantDef *v = &decl->u.enum_.variants[i];
        usize nf = v->form == 1 ? ALEN(v->tuple_tys)
                  : v->form == 2 ? ALEN(v->fields) : 0;
        for (usize k = 0; k < nf; k++) {
            Ty *ft = v->form == 1 ? v->tuple_tys[k] : v->fields[k].ty;
            Ty *st = emit_subst(em, ft, decl, inst);
            if (!st) continue;
            if (ty_is_rc(em, st) || ty_is_buf(st)) return true;
            if (st->kind == TY_APP && enum_decl_of(em, st)
                && enum_has_managed(em, st)) return true;
        }
    }
    return false;
}

// the conversion seat test: an enum whose copies retain and whose
// deaths release (one lookup per site, the byte-law guard)
bool ty_is_managed_enum(Em *em, Ty *t) {
    return t && t->kind == TY_APP && enum_decl_of(em, t)
           && enum_has_managed(em, t);
}

// one managed payload field's retain/release. In the SLOTS flavor
// the field's lanes park at [base, base+ln): the managed value is
// always the first lane (a struct ref's i32, a buffer's ptr). The
// lane may sit in a WIDENED slot (a payload slot the variant
// unification widened to i64/f64 — Json's Num widens slot 1 over
// Str's ptr), so the read rides the lane-conv bridge to i32 (the
// literal-lane bridge law — raw local.get would push a wide value
// under an i32-typed kernel call and desync the stack). A retain
// PRESERVES its argument — the +1 counts for the copy that just
// left, so the reloaded value drops; a release consumes.
static void enum_ref_walk_ctx(Em *em, Ty *inst, u32 base,
                              ValType *row_lanes, bool retain, bool fold);

// one managed payload field's retain/release. fold (the P8 lever 1
// death-tail fold's flag): on the release side of a slot-borne walk
// the rc and buffer lanes emit the inline fast bodies (the loaded
// lane parks in the fold's own temps); retain=true and the
// Shared/atomic twin always keep their whole calls.
static void enum_ref_field(Em *em, Ty *ft, u32 base, ValType lane,
                           ValType *lanes_from_base, bool retain,
                           bool fold) {
    if (ty_is_rc(em, ft)) {
        emit_slot_load_conv(em, base, lane, VT_I32);
        if (!retain && fold && k_drop_of(ft) == k_ids.release)
            emit_release_fast(em);
        else {
            e(em, OP_CALL, retain ? k_keep_of(ft) : k_drop_of(ft));
            if (retain) e(em, OP_DROP, 0);
        }
        return;
    }
    if (ty_is_buf(ft)) {
        emit_slot_load_conv(em, base, lane, VT_I32);
        if (!retain && fold) emit_srelease_fast(em);
        else {
            e(em, OP_CALL, retain ? k_ids.sretain : k_ids.srelease);
            if (retain) e(em, OP_DROP, 0);
        }
        return;
    }
    if (ft->kind == TY_APP && enum_decl_of(em, ft))
        enum_ref_walk_ctx(em, ft, base, lanes_from_base, retain, fold);
}

// the walk proper; row_lanes is the ENCLOSING row's lane types at
// [base..] when the row parks inside another value's slots (the
// enclosing slots may be wider than this row's own lanes — the
// unification widens by slot position); NULL = the row's own
// slots (a top-level park, a tuple element, an array cell — the
// no-widening shapes)
static void enum_ref_walk_ctx(Em *em, Ty *inst, u32 base,
                              ValType *row_lanes, bool retain, bool fold) {
    ELayout *E = elayout_of(em, inst, NULL);
    if (!E || E->nslots <= 1) return;
    if (!row_lanes) row_lanes = E->lanes;
    Node *decl = E->decl;
    usize nv = ALEN(decl->u.enum_.variants);
    for (usize vi = 0; vi < nv; vi++) {
        VariantDef *v = &decl->u.enum_.variants[vi];
        usize nf = v->form == 1 ? ALEN(v->tuple_tys)
                  : v->form == 2 ? ALEN(v->fields) : 0;
        // the variant's managed fields with their lane offsets in
        // the uniform row (slot 0 is the tag — always i32, never
        // unified)
        u32 lane_off = 0;
        bool any = false;
        for (usize k = 0; k < nf; k++) {
            Ty *ft = E->vtys[vi][k];
            u32 ln;
            (void)payload_lanes(em, ft, &ln);
            if (ft && (ty_is_rc(em, ft) || ty_is_buf(ft)
                       || (ft->kind == TY_APP && enum_decl_of(em, ft)
                           && enum_has_managed(em, ft)))) {
                if (!any) {
                    emit_slot_load_conv(em, base, row_lanes[0], VT_I32);
                    e(em, OP_I32_CONST, (u64)vi);
                    e(em, OP_I32_EQ, 0);
                    ebtv(em, OP_IF);
                    frame_open(em, 0, SYM_NONE);
                    any = true;
                }
                enum_ref_field(em, ft, base + 1 + lane_off,
                               row_lanes[1 + lane_off],
                               &row_lanes[1 + lane_off], retain, fold);
            }
            lane_off += ln;
        }
        if (any) {
            e(em, OP_END, 0);
            frame_close(em);
        }
    }
}

// the walk's death-tail-fold entry (P8 lever 1, stage 2): fold=true
// from the slot-death seats (emit_value_release's arms) — the walk's
// release lanes emit the inline fast bodies. The standing signature
// keeps fold=false: every other seat (the stack-boxed discard, the
// eq/as-tag parked rows, the retain sides) keeps its whole calls.
void emit_enum_ref_walk_f(Em *em, Ty *inst, u32 base, bool retain,
                          bool fold) {
    enum_ref_walk_ctx(em, inst, base, NULL, retain, fold);
}

void emit_enum_ref_walk(Em *em, Ty *inst, u32 base, bool retain) {
    enum_ref_walk_ctx(em, inst, base, NULL, retain, false);
}

// the memory flavor: the row's address on the stack (consumed).
// The walk parks the address once; the tag loads from it; each
// managed field's value loads at its row byte offset (managed
// lanes are always i32 — refs, ptrs, and the nested row's tag).
void emit_enum_ref_walk_mem(Em *em, Ty *inst, bool retain) {

    ELayout *E = elayout_of(em, inst, NULL);
    if (!E || E->nslots <= 1 || !enum_has_managed(em, inst)) {
        e(em, OP_DROP, 0);   // the caller pushed the address
        return;
    }
    u32 a = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, a);
    Node *decl = E->decl;
    usize nv = ALEN(decl->u.enum_.variants);
    for (usize vi = 0; vi < nv; vi++) {
        VariantDef *v = &decl->u.enum_.variants[vi];
        usize nf = v->form == 1 ? ALEN(v->tuple_tys)
                  : v->form == 2 ? ALEN(v->fields) : 0;
        u32 lane_off = 0;
        bool any = false;
        for (usize k = 0; k < nf; k++) {
            Ty *ft = E->vtys[vi][k];
            u32 ln;
            ValType *fl = payload_lanes(em, ft, &ln);
            if (ft && (ty_is_rc(em, ft) || ty_is_buf(ft))) {
                if (!any) {
                    e(em, OP_LOCAL_GET, a);
                    e(em, OP_I32_LOAD, 0);
                    e(em, OP_I32_CONST, (u64)vi);
                    e(em, OP_I32_EQ, 0);
                    ebtv(em, OP_IF);
                    frame_open(em, 0, SYM_NONE);
                    any = true;
                }
                e(em, OP_LOCAL_GET, a);
                e(em, OP_I32_CONST,
                  row_byte_offset(E->lanes, E->nslots, 1 + lane_off));
                e(em, OP_I32_ADD, 0);
                e(em, OP_I32_LOAD, 0);
                e(em, OP_CALL, retain
                   ? (ty_is_rc(em, ft) ? k_keep_of(ft) : k_ids.sretain)
                   : (ty_is_rc(em, ft) ? k_drop_of(ft) : k_ids.srelease));
                if (retain) e(em, OP_DROP, 0);
            } else if (ft && ft->kind == TY_APP
                       && enum_decl_of(em, ft)
                       && enum_has_managed(em, ft)) {
                if (!any) {
                    e(em, OP_LOCAL_GET, a);
                    e(em, OP_I32_LOAD, 0);
                    e(em, OP_I32_CONST, (u64)vi);
                    e(em, OP_I32_EQ, 0);
                    ebtv(em, OP_IF);
                    frame_open(em, 0, SYM_NONE);
                    any = true;
                }
                e(em, OP_LOCAL_GET, a);
                e(em, OP_I32_CONST,
                  row_byte_offset(E->lanes, E->nslots, 1 + lane_off));
                e(em, OP_I32_ADD, 0);
                emit_enum_ref_walk_mem(em, ft, retain);
            }
            lane_off += ln;
            (void)fl;
        }
        if (any) {
            e(em, OP_END, 0);
            frame_close(em);
        }
    }
}


u32 enum_row_nfields(Em *em, Ty *inst, usize vi) {
    Node *decl = enum_decl_of(em, inst);
    if (!decl || vi >= ALEN(decl->u.enum_.variants)) return 0;
    VariantDef *v = &decl->u.enum_.variants[vi];
    return v->form == 1 ? (u32)ALEN(v->tuple_tys)
         : v->form == 2 ? (u32)ALEN(v->fields) : 0;
}

int slots_of_ty(Em *em, Ty *t) {
    u32 n;
    // THE UNIT-LANE LAW (the session-154 validate find): unit rides
    // NO lane in the signature (B3 §17, payload_lanes' own first
    // branch), so it rides none in a slot walk either. The old
    // fallthrough answered 1, and every store of a `()` value then
    // popped a lane the value never pushed — the stack imbalance
    // wasm-validate names ("values remaining on stack at end of
    // block") on any HashSet[i32] / Map[K, ()]. The param walk was
    // the first instance of the same 1-shift
    if (t && t->kind == TY_UNIT) return 0;
    if (ty_is_pair(t)) return 2;
    if (t && t->kind == TY_FN) return 2;   // [fnidx, box]
    if (t && t->kind == TY_APP && t->u.app.name.id
        && enum_decl_of(em, t)) {
        payload_lanes(em, t, &n);
        return (int)n;
    }
    if (t && t->kind == TY_TUPLE) {
        // W.0.2.3b: the tag-less row — the concatenation of the
        // element lanes
        payload_lanes(em, t, &n);
        return (int)n;
    }
    if (t && t->kind == TY_ARRAY) {
        // W.0.2.3c: the fixed-arity row
        payload_lanes(em, t, &n);
        return (int)n;
    }
    return 1;
}

ValType *lanes_of_ty(Em *em, Ty *t, u32 *n) {
    return payload_lanes(em, t, n);
}

u32 new_slots_for(Em *em, Ty *t) {
    u32 n;
    ValType *ls = payload_lanes(em, t, &n);
    u32 base = em->nlocals_alloc;
    for (u32 i = 0; i < n; i++) APUSH(em->locals, ls[i]);
    em->nlocals_alloc += n;
    return base;
}

// ---- lane conversions -------------------------------------------------------------

// Convert the value on the stack from lane `from` to lane `to`. The
// pairing is always bit-exact: integer↔integer by extend/wrap (the
// low bits round-trip), float↔integer and f64↔i64 by reinterpret.
void emit_lane_conv(Em *em, ValType from, ValType to) {
    if (from == to) return;
    switch (from) {
    case VT_V128: return;   // W.0.2.3j: the register lane converts
                            // to nothing (placement laws refuse the
                            // mixed shapes it could meet)
    case VT_I32:
        switch (to) {
        case VT_I64: e(em, OP_I64_EXTEND_I32_S, 0); return;
        case VT_F64: e(em, OP_I64_EXTEND_I32_S, 0);
                     e(em, OP_F64_REINTERPRET_I64, 0); return;
        case VT_F32: e(em, OP_F32_REINTERPRET_I32, 0); return;
        default: return;
        }
    case VT_I64:
        switch (to) {
        case VT_I32: e(em, OP_I32_WRAP_I64, 0); return;
        case VT_F64: e(em, OP_F64_REINTERPRET_I64, 0); return;
        case VT_F32: e(em, OP_I32_WRAP_I64, 0);
                     e(em, OP_F32_REINTERPRET_I32, 0); return;
        default: return;
        }
    case VT_F32:
        switch (to) {
        case VT_I32: e(em, OP_I32_REINTERPRET_F32, 0); return;
        case VT_I64: e(em, OP_I32_REINTERPRET_F32, 0);
                     e(em, OP_I64_EXTEND_I32_S, 0); return;
        default: return;
        }
    case VT_F64:
        switch (to) {
        case VT_I64: e(em, OP_I64_REINTERPRET_F64, 0); return;
        case VT_I32: e(em, OP_I64_REINTERPRET_F64, 0);
                     e(em, OP_I32_WRAP_I64, 0); return;
        default: return;
        }
    }
}

static void emit_lane_zero(Em *em, ValType lane) {
    switch (lane) {
    case VT_I64: e(em, OP_I64_CONST, 0); return;
    case VT_F64: ef(em, OP_F64_CONST, 0.0); return;
    case VT_F32: ef(em, OP_F32_CONST, 0.0); return;
    default: e(em, OP_I32_CONST, 0); return;
    }
}

// local.get slot, converted to `want`
void emit_slot_load_conv(Em *em, u32 slot, ValType have,
                         ValType want) {
    e(em, OP_LOCAL_GET, slot);
    emit_lane_conv(em, have, want);
}

// ---- variant tag lookup -----------------------------------------------------------

static u32 variant_index(Node *decl, VariantDef *v) {
    for (usize i = 0; i < ALEN(decl->u.enum_.variants); i++)
        if (&decl->u.enum_.variants[i] == v) return (u32)i;
    return 0;
}

// ---- constructors -----------------------------------------------------------------

void emit_variant_ctor(Em *em, Node *n, Sem *vs) {
    Node *decl = vs->enum_decl;
    VariantDef *v = vs->variant;
    Ty *inst = vs->ty;
    ELayout *E = elayout_of(em, inst, vs->home);
    if (!E) {
        diag_err(n->span, "emit: unresolved enum instance");
        em->bad = true;
        return;
    }
    Node **args = n->kind == ND_CALL ? n->u.call.args : n->u.method.args;
    Sym *names = n->kind == ND_CALL ? n->u.call.arg_names
                                    : n->u.method.arg_names;
    usize nargs = ALEN(args);
    // park each argument in lane-typed temps (args may be named, i.e.
    // out of declaration order)
    u32 *tbases = NULL;
    for (usize i = 0; i < nargs; i++) {
        Sem *as = sem_of(args[i]);
        Ty *at = as ? as->ty : NULL;
        emit_expr(em, args[i]);   // +1 if rc (none this wave)
        u32 base = new_slots_for(em, at ? at : ty_new(TY_I32));
        u32 ln;
        (void)payload_lanes(em, at ? at : ty_new(TY_I32), &ln);
        for (u32 k = ln; k > 0; k--) e(em, OP_LOCAL_SET, base + k - 1);
        APUSH(tbases, base);
    }
    // the row: tag, then payload fields in declaration order, then
    // the zeroed tail (the uniform shape)
    e(em, OP_I32_CONST, variant_index(decl, v));
    u32 vi = variant_index(decl, v);
    Ty **tys = E->vtys[vi];
    usize nf = v->form == 1 ? ALEN(v->tuple_tys)
              : v->form == 2 ? ALEN(v->fields) : 0;
    u32 used = 0;
    for (usize k = 0; k < nf; k++) {
        // the argument for declaration field k
        usize ai = k;
        if (v->form == 2) {
            Sym want = v->fields[k].name;
            ai = nargs;   // missing: zero-fill below (checker refused)
            if (names)
                for (usize j = 0; j < nargs; j++)
                    if (names[j].id && sym_eq(names[j], want)) ai = j;
        }
        Ty *ft = tys[k];
        u32 ln;
        ValType *fl = payload_lanes(em, ft, &ln);
        if (ai < nargs) {
            for (u32 j = 0; j < ln; j++)
                emit_slot_load_conv(em, tbases[ai] + j, fl[j],
                                    E->lanes[1 + used + j]);
        } else {
            for (u32 j = 0; j < ln; j++)
                emit_lane_zero(em, E->lanes[1 + used + j]);
        }
        used += ln;
    }
    for (u32 k = 1 + used; k < E->nslots; k++)
        emit_lane_zero(em, E->lanes[k]);
}

void emit_unit_variant(Em *em, Sem *vs) {
    ELayout *E = elayout_of(em, vs->ty, vs->home);
    if (!E) {
        diag_err(vs->enum_decl->span, "emit: unresolved enum instance");
        em->bad = true;
        return;
    }
    e(em, OP_I32_CONST, variant_index(vs->enum_decl, vs->variant));
    for (u32 k = 1; k < E->nslots; k++) emit_lane_zero(em, E->lanes[k]);
}

// ---- pattern tests ------------------------------------------------------------------
//
// One pattern test against the value parked in slots sb (type st, an
// instance ty) whose slot lanes are `row` — the ENCLOSING row's
// lanes, which may be wider than st's own (an f64 payload parked in
// an i64 slot of a mixed enum). Mismatches branch `arm_depth` labels
// out — the depth from here to the enclosing arm block's end (the
// next arm).

static void emit_pat_test(Em *em, Node *pat, u32 sb, ValType *row,
                          Ty *st, u32 arm_depth) {
    Sem *ps = sem_of(pat);
    switch (pat->kind) {
    case ND_PAT_WILD:
        return;
    case ND_PAT_BIND: {
        Local *loc = ps ? ps->loc : NULL;
        if (!loc) return;
        u32 sn, bn;
        (void)payload_lanes(em, st, &sn);
        ValType *bl = payload_lanes(em, loc->ty, &bn);
        u32 base = slot_of(em, loc);
        for (u32 k = 0; k < sn && k < bn; k++) {
            emit_slot_load_conv(em, sb + k, row[k], bl[k]);
            e(em, OP_LOCAL_SET, base + k);
        }
        return;
    }
    case ND_PAT_LIT: {
        Node *lit = pat->u.expr1;
        ValType lane = row[0];
        e(em, OP_LOCAL_GET, sb);
        // THE LITERAL LANE BRIDGE (session 76's superdiff find):
        // the compare rides the SLOT's unified lane (a bool or
        // int payload under an f64/f32-won mixed lane reinterprets
        // its bits wide; an f64 payload under an i64-won lane parks
        // its bits) — the literal must arrive at that same lane or
        // the module is ill-typed (wasmtime refuses; boot's own
        // lenient interpreter happened to compare the bits and
        // passed). The literal emits in its OWN lane (the pattern's
        // static type), then the one conv bridges bit-exactly.
        ValType own = ps && ps->ty ? lane_of(ps->ty) : lane;
        if (own == VT_V128) own = lane;
        switch (lit->kind) {
        case ND_INT:
            if (own == VT_I64) e(em, OP_I64_CONST, lit->u.lit.ival);
            else e(em, OP_I32_CONST, (u64)(u32)(i32)lit->u.lit.ival);
            emit_lane_conv(em, own, lane);
            break;
        case ND_BOOL:
            e(em, OP_I32_CONST, lit->u.lit.bval ? 1 : 0);
            emit_lane_conv(em, VT_I32, lane);
            break;
        case ND_FLOAT:
            // the f32 lane stores the f32-rounded value; the explicit
            // (double) marks ef's widening parameter as deliberate
            if (own == VT_F32) ef(em, OP_F32_CONST,
                                  (double)(float)lit->u.lit.fval);
            else ef(em, OP_F64_CONST, lit->u.lit.fval);
            emit_lane_conv(em, own, lane);
            break;
        case ND_STRING: {
            // W.0.2.5a: byte equality through k.strequal — the
            // scrutinee parks [ptr, len] (ty_is_pair's row); the
            // literal folds into the pool (the concat folder's own
            // law — pool bytes are static, no retain). The ptr lane
            // is already on the stack (the pre-switch push every
            // arm's first operand rides)
            e(em, OP_LOCAL_GET, sb + 1);
            e(em, OP_I32_CONST, POOL_BASE
               + pool_add(em, lit->u.lit.sval, lit->u.lit.slen));
            e(em, OP_I32_CONST, (u64)lit->u.lit.slen);
            e(em, OP_CALL, k_ids.strequal);
            e(em, OP_I32_EQZ, 0);
            e(em, OP_BR_IF, arm_depth);
            return;
        }
        default:
            diag_err(pat->span, "emit: this literal pattern kind "
                     "has no seat");
            em->bad = true;
            return;
        }
        e(em, lane == VT_F32 ? OP_F32_EQ
             : lane == VT_F64 ? OP_F64_EQ
             : lane == VT_I64 ? OP_I64_EQ : OP_I32_EQ, 0);
        e(em, OP_I32_EQZ, 0);
        e(em, OP_BR_IF, arm_depth);
        return;
    }
    case ND_PAT_VARIANT: {
        Node *decl = ps ? ps->enum_decl : NULL;
        VariantDef *v = ps ? ps->variant : NULL;
        if (!decl || !v) {
            diag_err(pat->span, "emit: variant pattern unresolved");
            em->bad = true;
            return;
        }
        ELayout *E = elayout_of(em, st, ps ? ps->home : NULL);
        if (!E) {
            diag_err(pat->span, "emit: variant pattern on a bad instance");
            em->bad = true;
            return;
        }
        // the tag rides the slot's UNIFIED lane (an i64/f64 payload
        // in a sibling variant may own this slot — the ctor widened
        // the tag into it); the test converts back to i32, the
        // ctor's emit_slot_load_conv inverted (bit-exact both ways)
        emit_slot_load_conv(em, sb, row[0], VT_I32);
        e(em, OP_I32_CONST, variant_index(decl, v));
        e(em, OP_I32_EQ, 0);
        e(em, OP_I32_EQZ, 0);
        e(em, OP_BR_IF, arm_depth);
        u32 vi = variant_index(decl, v);
        Ty **tys = E->vtys[vi];
        // sub-patterns: tuple-form positional, struct-form by name
        u32 off = 1;
        usize nf = v->form == 1 ? ALEN(v->tuple_tys)
                  : v->form == 2 ? ALEN(v->fields) : 0;
        for (usize k = 0; k < nf; k++) {
            Ty *ft = tys[k];
            Node *sub = NULL;
            if (v->form == 1) {
                sub = k < ALEN(pat->u.pat_var.pats)
                      ? pat->u.pat_var.pats[k] : NULL;
            } else {
                for (usize j = 0; j < ALEN(pat->u.pat_var.pats); j++) {
                    Node *b = pat->u.pat_var.pats[j];
                    if (b->u.name.id && sym_eq(b->u.name, v->fields[k].name))
                        sub = b;
                }
            }
            u32 ln;
            payload_lanes(em, ft, &ln);
            if (sub) emit_pat_test(em, sub, sb + off, E->lanes + off,
                                   ft, arm_depth);
            off += ln;
        }
        return;
    }
    case ND_PAT_OR: {
        // p1 | p2 | …: the first matching alternative wins. Shape:
        //   block $ok {                     // end = pattern matched
        //     block $try2 { alt1 fail→br 0; alt1 match→br 1 }
        //     block $try3 { alt2 fail→br 0; alt2 match→br 1 }
        //     …last alt fail→br arm_depth+1 (out of $ok → next arm)
        //   }
        // Alternatives bind identical name sets (the checker's law),
        // so whichever alternative matched left the same slots bound.
        usize na = ALEN(pat->u.elems);
        if (na == 0) return;
        ebtv(em, OP_BLOCK);              // $ok
        frame_open(em, 0, SYM_NONE);
        for (usize k = 0; k + 1 < na; k++) {
            ebtv(em, OP_BLOCK);          // $try_{k+1}
            frame_open(em, 0, SYM_NONE);
            // this alternative's failure lands at $try's end — the
            // next alternative's block (depth 0, not the arm exit)
            emit_pat_test(em, pat->u.elems[k], sb, row, st, 0);
            e(em, OP_BR, 1);             // matched: to $ok's end
            e(em, OP_END, 0);
            frame_close(em);
        }
        emit_pat_test(em, pat->u.elems[na - 1], sb, row, st, arm_depth + 1);
        e(em, OP_END, 0);                // $ok
        frame_close(em);
        return;
    }
    case ND_PAT_STRUCT: {
        // W.0.2.5b: fields test at their byte offsets in the
        // referenced object — the scrutinee's ref parks at sb (one
        // lane); each named field's row loads into fresh slots and
        // the sub-pattern recurses on them (the field-access emit's
        // own load shape). Unnamed fields carry no test (the
        // checker's law: they read as `_`)
        if (!st || st->kind != TY_APP) {
            diag_err(pat->span, "emit: a struct pattern on a "
                     "non-struct scrutinee");
            em->bad = true;
            return;
        }
        TypeSym *ts = ck_lookup_type_emit(g_ck, em->cur_mod,
                                          st->u.app.name);
        Node *decl = ts ? ts->decl : NULL;
        if (!decl || decl->kind != ND_STRUCT) {
            diag_err(pat->span, "emit: a struct pattern on a "
                     "non-struct scrutinee");
            em->bad = true;
            return;
        }
        // the struct's home module rides the layout (field types
        // resolve there — the variant arm's own ps->home law)
        Layout *L = layout_of(em, decl, ts->home, st);
        if (!L) return;
        usize nf = ALEN(decl->u.struct_.fields);
        for (usize k = 0; k < nf; k++) {
            Field *f = &decl->u.struct_.fields[k];
            Node *sub = NULL;
            for (usize j = 0; j < ALEN(pat->u.pat_struct.fnames); j++)
                if (pat->u.pat_struct.fnames[j].id
                    && sym_eq(pat->u.pat_struct.fnames[j], f->name))
                    sub = pat->u.pat_struct.fpats[j];
            if (!sub) continue;
            Ty *ft = L->ftys[k];   // the instance's substitution
            u32 ln;
            ValType *fl = lanes_of_ty(em, ft, &ln);
            u32 b = new_slots_for(em, ft);
            u32 off = L->offs[k];
            for (u32 lane_i = ln; lane_i > 0; lane_i--) {
                e(em, OP_LOCAL_GET, sb);
                e(em, OP_I32_CONST,
                  off + row_byte_offset(fl, ln, lane_i - 1));
                e(em, OP_I32_ADD, 0);
                e(em, row_load_op(fl[lane_i - 1]), 0);
                e(em, OP_LOCAL_SET, b + lane_i - 1);
            }
            emit_pat_test(em, sub, b, fl, ft, arm_depth);
        }
        return;
    }
    case ND_PAT_TUPLE: {
        // W.0.2.3b: elementwise — sub-patterns test at their lane
        // offsets in the parked row (binders copy lanes, the
        // match-bind borrow law)
        if (!st || st->kind != TY_TUPLE) {
            em->bad = true;
            return;
        }
        u32 off = 0;
        for (usize k = 0; k < ALEN(pat->u.elems)
                         && k < ALEN(st->u.tuple.elems); k++) {
            Ty *ft = st->u.tuple.elems[k];
            u32 ln;
            (void)payload_lanes(em, ft, &ln);
            emit_pat_test(em, pat->u.elems[k], sb + off, row + off,
                          ft, arm_depth);
            off += ln;
        }
        return;
    }
    default:
        diag_err(pat->span, "emit: pattern form rides a later wave");
        em->bad = true;
        return;
    }
}

// ---- match --------------------------------------------------------------------------

void emit_match(Em *em, Node *n, bool want_value) {
    Sem *ms = sem_of(n);
    Ty *rt = ms ? ms->ty : NULL;
    bool has_value = want_value && rt
                     && rt->kind != TY_UNIT && rt->kind != TY_ERR;
    Node *scrut = n->u.match_.scrutinee;
    Sem *ss = sem_of(scrut);
    Ty *st = ss ? ss->ty : NULL;
    u32 sn;
    ValType *srow = payload_lanes(em, st, &sn);
    emit_expr(em, scrut);
    u32 sb = new_slots_for(em, st);
    for (u32 k = sn; k > 0; k--) e(em, OP_LOCAL_SET, sb + k - 1);
    // THE OWNERSHIP LAW (the peeked-Option row's answer): the
    // weak.get() kernel RETAINS on Some — the scrutinee's Option
    // row genuinely owns its +1, and the generic managed-enum
    // park below owns its death (the walk at the match's tail and
    // the divergence paths' cleanup walk, exactly like every
    // managed-payload enum scrutinee). The old peek_keep seat —
    // the one-balanced-consumer patchwork the wildcard/let/return
    // forms over-released against — RETIRES whole
    bool peek_keep = false;   // the seat retired; the park is uniform

    // the S1.3 conversion: a managed-payload enum scrutinee park
    // owns its +1s (the read retained them); the parked row dies
    // on EVERY match exit — the peek-keep ent law one kind wider
    // (the divergence paths release through the cleanup walk, the
    // fallthrough at the tail below, which pops the ent). A
    // weak.get() scrutinee is the exception: the peek's keep IS
    // the Some payload's +1 (the get absorbed it at the ctor), so
    // the walk must not fire — the peek-keep release at the tail
    // owns that death (032_weak_test's double-release regression)
    bool enum_park = ty_is_managed_enum(em, st) && !peek_keep;
    if (enum_park) {
        ScopeEnt sek = { .loc = NULL, .slot = sb, .ty = st };
        APUSH(em->scopes[em->nscopes - 1].ents, sek);
    }
    // the inline-aggregate conversion: a managed tuple/array
    // scrutinee park owns its elements' +1s (the read retained
    // them) — the same ent law (every exit releases through the
    // cleanup walk; the tail below releases and pops)
    bool agg_park = ty_agg_managed(em, st);
    if (agg_park) {
        ScopeEnt sak = { .loc = NULL, .slot = sb, .ty = st };
        APUSH(em->scopes[em->nscopes - 1].ents, sak);
    }

    // multi-slot results ride a result temp: wasm blocks declare at
    // most one inline result, so arms park into res and the match
    // loads it after the block (single-lane values keep the stack)
    bool multi = has_value && slots_of_ty(em, rt) > 1;
    u32 res = EM_NO_RES;
    if (multi) res = new_slots_for(em, rt);

    if (has_value && !multi) ebt(em, OP_BLOCK, lane_of(rt));
    else ebtv(em, OP_BLOCK);
    frame_open(em, 0, SYM_NONE);
    usize arm_scope = em->nscopes;
    for (usize i = 0; i < ALEN(n->u.match_.arms); i++) {
        Node *arm = n->u.match_.arms[i];
        ebtv(em, OP_BLOCK);              // $arm_i (fail = depth 0)
        frame_open(em, 0, SYM_NONE);
        scope_push(em);
        if (arm->u.arm.pat)
            emit_pat_test(em, arm->u.arm.pat, sb, srow, st, 0);
        if (arm->u.arm.guard) {
            emit_expr(em, arm->u.arm.guard);
            e(em, OP_I32_EQZ, 0);
            e(em, OP_BR_IF, 0);          // guard failed: next arm
        }
        if (arm->u.arm.body) {
            if (arm->u.arm.body->kind == ND_BLOCK) {
                if (multi) emit_block_res(em, arm->u.arm.body, res, rt);
                // a single-lane match value rides the block result;
                // a VOID match's block arm discards its tail here
                else if (has_value) {
                    emit_block_res(em, arm->u.arm.body, EM_NO_RES, NULL);
                    // THE NEVER-BLOCK ARM (session 100's registered
                    // defect, reproduced 2026-10-30): a value arm
                    // whose block has NO tail never produces the
                    // block result — the checker passed it because
                    // the block only returns, and the arm's branch
                    // failed validation ("expected [i32] but got
                    // []" — the outer block declares the match's
                    // result lane). Diverge explicitly: unreachable
                    // makes the arm's stack polymorphic, the dead
                    // cleanup/br after it validate, and the return
                    // already exited at runtime
                    if (!arm->u.arm.body->u.block.tail)
                        e(em, OP_UNREACHABLE, 0);
                }
                else emit_block_void(em, arm->u.arm.body);
            } else if (multi) {
                emit_expr(em, arm->u.arm.body);
                emit_store_local(em, res, rt);
            } else if (has_value) {
                emit_expr(em, arm->u.arm.body);
            } else {
                // statement match: arm values are discarded (unit is
                // always discardable; other kinds drop per width)
                emit_expr(em, arm->u.arm.body);
                emit_discard_value(em, sem_of(arm->u.arm.body)
                                          ? sem_of(arm->u.arm.body)->ty
                                          : NULL);
            }
        }
        emit_cleanup(em, arm_scope + 1);
        em->nscopes = arm_scope + 1;
        e(em, OP_BR, 1);                 // arm took: to $done
        e(em, OP_END, 0);
        frame_close(em);
        em->nscopes = arm_scope;
    }
    e(em, OP_UNREACHABLE, 0);            // exhaustiveness (the checker)
    e(em, OP_END, 0);
    frame_close(em);
    // THE ALL-DIVERGING MATCH IN A VALUE SEAT (session 100's
    // registered defect, the other half): ck_match types every-
    // arm-diverges matches as err and flags diverges — the void
    // emission above is correct (no arm ever produces the value),
    // but the CONSUMER still expects one (the let's local.set)
    // and validation starved. Diverge for the consumer too: the
    // unreachable makes the consumer's stack polymorphic, and at
    // runtime every arm already returned
    if (want_value && ms && ms->diverges)
        e(em, OP_UNREACHABLE, 0);
    // the scrutinee's +1 dies here — for the kinds that READ with a
    // +1 (buffers retain between the pair's pushes; struct refs
    // retain on read; the S1.3 conversion's managed-payload enums
    // and the inline-aggregate conversion's managed tuples/arrays
    // through their walks — never a weak.get() peek:
    // the keep ent below owns that payload's death)
    // P8 lever 1 stage 3: this seat JOINS the death-tail fold — the
    // scrutinee park IS a slot death (sb is the match's own park,
    // the same class emit_cleanup folds; the divergence paths'
    // releases already fold through that walk since stage 2). The
    // stage-2 refusal is retired: the predicate carries (the
    // released value's own slot IS the operand), the keep half is
    // untouched, and the Shared/atomic/weak arms keep their whole
    // calls inside the fold entry
    if (st && (ty_is_buf(st) || ty_is_rc(em, st) || enum_park
               || agg_park))
        emit_value_release_f(em, st, sb, true);
    // the enum park's ent pops with its tail release (the peek-keep
    // pop law: the divergence paths already released through the
    // cleanup walk — each path exactly once)
    if (enum_park || agg_park) {
        Scope *ksc = &em->scopes[em->nscopes - 1];
        if (ALEN(ksc->ents) > 0) arr_pop_(ksc->ents);
    }
    // the weak.get() scrutinee's peek keep dies with the match on
    // the fallthrough too — and the ent planted at the retain seat
    // pops HERE, so the divergence paths (which already released
    // it through the cleanup walk) and this one each fire exactly
    // once
    if (multi) {
        u32 rn;
        (void)payload_lanes(em, rt, &rn);
        for (u32 k = 0; k < rn; k++) e(em, OP_LOCAL_GET, res + k);
    }
}

// ---- '?' ----------------------------------------------------------------------------

void emit_q(Em *em, Node *n) {
    Sem *qs = sem_of(n);
    Sem *es = sem_of(n->u.expr1);
    Ty *t = es ? es->ty : NULL;
    Node *decl = enum_decl_of(em, t);
    if (!decl) {
        diag_err(n->span, "emit: '?' needs an enum operand");
        em->bad = true;
        return;
    }
    // the failure variant by channel: None for Option, Err for Result
    char channel = qs ? qs->q_propagates : 'N';
    const char *fail_name = channel == 'E' ? "Err" : "None";
    VariantDef *fv = NULL;
    for (usize i = 0; i < ALEN(decl->u.enum_.variants); i++)
        if (sym_eq(decl->u.enum_.variants[i].name, intern(fail_name)))
            fv = &decl->u.enum_.variants[i];
    if (!fv) {
        diag_err(n->span, "emit: '?' channel variant '%s' not found",
                 fail_name);
        em->bad = true;
        return;
    }
    ELayout *E = elayout_of(em, t, es ? es->home : NULL);
    if (!E) {
        em->bad = true;
        return;
    }
    // the success payload's own lanes (converted out of the row)
    Ty *pt = t->u.app.args ? t->u.app.args[0] : NULL;
    u32 pn = 0;
    ValType *pl = NULL;
    if (pt) pl = payload_lanes(em, pt, &pn);
    u32 ns = E->nslots;
    emit_expr(em, n->u.expr1);
    u32 qb = new_slots_for(em, t);
    for (u32 k = ns; k > 0; k--) e(em, OP_LOCAL_SET, qb + k - 1);
    u32 fail_tag = variant_index(decl, fv);
    e(em, OP_LOCAL_GET, qb);
    e(em, OP_I32_CONST, fail_tag);
    e(em, OP_I32_EQ, 0);
    ebtv(em, OP_IF);
    frame_open(em, 2, SYM_NONE);
    // propagate: the failure value returns through the same channel,
    // CONVERTED into the fn's own row lanes — the inner and outer
    // instances can lay the payload at different widths (a u8
    // inner slot against a u64 outer slot), and slot counts can
    // differ (the failure variant carries no payload of its own:
    // missing outer slots push zero)
    Ty *rt = em->cur_fn && em->cur_fn->u.fn.ret
             ? em->cur_fn->u.fn.ret : NULL;
    ELayout *RE = rt && rt->kind == TY_APP
                  ? elayout_of(em, rt, NULL) : NULL;
    u32 rn = RE ? RE->nslots : ns;
    if (qs && qs->q_from) {
        // B1 (§12): the failure CONVERTS — the inner error payload
        // rides its own lanes into the From member's call (the
        // call IS the conversion, no lane adaptation), and the
        // returned F rides the outer failure row out
        void *fidx = map_get(em->fn_idx, ptr_key(qs->q_from));
        if (!fidx) {
            diag_err(n->span, "emit: the From member '%s' was not "
                     "emitted", fn_display_name(qs->q_from));
            em->bad = true;
            return;
        }
        Ty *etty = ALEN(t->u.app.args) == 2 ? t->u.app.args[1] : NULL;
        u32 en = 0;
        if (etty) payload_lanes(em, etty, &en);
        for (u32 k = 0; k < en; k++) e(em, OP_LOCAL_GET, qb + 1 + k);
        e(em, OP_CALL, (u64)(uintptr_t)fidx);
        Ty *ft = rt && ALEN(rt->u.app.args) == 2
                 ? rt->u.app.args[1] : NULL;
        u32 fb = new_slots_for(em, ft);
        emit_store_local(em, fb, ft);
        e(em, OP_I32_CONST, fail_tag);
        if (ft) {
            u32 fnl = 0;
            ValType *fl = payload_lanes(em, ft, &fnl);
            (void)fl;
            for (u32 k = 0; k < fnl; k++) e(em, OP_LOCAL_GET, fb + k);
        }
        emit_cleanup(em, 0);
        e(em, OP_RETURN, 0);
        e(em, OP_END, 0);
        frame_close(em);
        for (u32 k = 0; k < pn && 1 + k < ns; k++)
            emit_slot_load_conv(em, qb + 1 + k, E->lanes[1 + k], pl[k]);
        return;
    }
    e(em, OP_I32_CONST, fail_tag);
    for (u32 k = 1; k < rn; k++) {
        if (k < ns && RE)
            emit_slot_load_conv(em, qb + k, E->lanes[k], RE->lanes[k]);
        else if (k < ns)
            e(em, OP_LOCAL_GET, qb + k);
        else
            emit_lane_zero(em, RE ? RE->lanes[k] : VT_I32);
    }
    emit_cleanup(em, 0);
    e(em, OP_RETURN, 0);
    e(em, OP_END, 0);
    frame_close(em);
    // success: the payload slots flow out in the payload's own lanes
    for (u32 k = 0; k < pn && 1 + k < ns; k++)
        emit_slot_load_conv(em, qb + 1 + k, E->lanes[1 + k], pl[k]);
}

// ---- enum == / != ---------------------------------------------------------------------

// The == law (type-system §10): tag first, then the LIVE variant's
// payload slots compared each as if by ==, in that variant's own
// lanes — never the unified row (a mixed slot would compare raw
// lanes, leaking addresses for parked string pairs). The span
// compare lives in emit_eq.c over these accessors.
// an eq operand's row owns its payload +1s unless the operand is a
// peek: w.get() rows own nothing (the 032 masked-death law — the
// get's Some is a PEEK under the wrc pin; the match scrutinee's
// keep is the one owner). Every other enum-valued expression owns
// its counts (the CUT-1 law).
static bool enum_eq_operand_owns(Node *n) {
    // THE OWNERSHIP LAW (the peeked-Option row's answer): the
    // weak.get() kernel RETAINS on Some now — the peek row owns
    // its +1 like every other enum-valued expression, and the
    // compare's operand walk releases it (the tag-only consumer's
    // leak closed with the law)
    (void)n;
    return true;
}

void emit_enum_eq(Em *em, Node *n, bool ne) {
    Ty *et = sem_of(n->u.binary.l) ? sem_of(n->u.binary.l)->ty : NULL;
    Sem *hs = sem_of(n->u.binary.l);
    ELayout *E = elayout_of(em, et, hs ? hs->home : NULL);
    if (!E) {
        em->bad = true;
        return;
    }
    u32 ns = E->nslots;
    emit_expr(em, n->u.binary.l);
    u32 lb = new_slots_for(em, et);
    for (u32 k = ns; k > 0; k--) e(em, OP_LOCAL_SET, lb + k - 1);
    emit_expr(em, n->u.binary.r);
    u32 rb = new_slots_for(em, et);
    for (u32 k = ns; k > 0; k--) e(em, OP_LOCAL_SET, rb + k - 1);
    emit_enum_span_eq(em, et, lb, rb, E->lanes);
    if (ne) e(em, OP_I32_EQZ, 0);
    // the parked rows own their payload +1s (every enum-valued
    // expression owns its counts — the CUT-1 law): the compare is
    // a borrow off both rows, so the rows' own +1s die HERE, after
    // the result is on the stack (the walk is stack-neutral — each
    // release call consumes its own operand above the result) —
    // EXCEPT peek rows, which own nothing (the 032 law above)
    if (ty_is_managed_enum(em, et)) {
        if (enum_eq_operand_owns(n->u.binary.l))
            emit_enum_ref_walk(em, et, lb, false);
        if (enum_eq_operand_owns(n->u.binary.r))
            emit_enum_ref_walk(em, et, rb, false);
    }
}

// ---- enum as i32 ------------------------------------------------------------------------

bool emit_enum_as_tag(Em *em, Node *n) {
    Sem *asem = sem_of(n);
    if (!asem || !asem->enum_decl) return false;
    Sem *es = sem_of(n->u.as_.expr);
    Ty *et = es ? es->ty : NULL;
    u32 ns = (u32)slots_of_ty(em, et);
    emit_expr(em, n->u.as_.expr);
    u32 b = new_slots_for(em, et);
    for (u32 k = ns; k > 0; k--) e(em, OP_LOCAL_SET, b + k - 1);
    e(em, OP_LOCAL_GET, b);              // the tag slot (payload stays parked)
    // the parked row owns its payload +1s (the operand-park law the
    // eq seat joined): the tag read is a borrow, the row's own
    // counts die HERE, above the pushed tag. Peek rows (w.get())
    // own nothing — the 032 law
    if (ty_is_managed_enum(em, et) && enum_eq_operand_owns(n->u.as_.expr))
        emit_enum_ref_walk(em, et, b, false);
    return true;
}

// lane byte width (struct-field sizing in emit.c)
int emit_lane_bytes(ValType v) { return lane_bytes(v); }

// ---- tuples (W.0.2.3b): the tag-less row ------------------------------------------------
//
// A tuple value is the enum payload row without the tag: each
// element's own lanes, concatenated in element order. Literals park
// the elements then push the row; projections park the row then push
// the element's lanes (retaining for managed elements — an ordinary
// read out of a borrowed row, the struct-field-read law). Eq rides
// emit_eq.c's span walker (elementwise, no tag dispatch); hash folds
// the same values (emit_eq.c's span hasher).

// the lane offset of element k (elements may span lanes themselves);
// *eln gets the element's own lane count
static u32 tuple_elem_lane_off(Em *em, Ty *t, u32 k, u32 *eln) {
    u32 off = 0;
    for (u32 i = 0; i < k; i++) {
        u32 ln;
        (void)payload_lanes(em, t->u.tuple.elems[i], &ln);
        off += ln;
    }
    (void)payload_lanes(em, t->u.tuple.elems[k], eln);
    return off;
}

void emit_tuple_lit(Em *em, Node *n) {
    Ty *t = sem_of(n) ? sem_of(n)->ty : NULL;
    // B3 (§17): the EMPTY tuple is the unit literal — unit rides
    // no lanes, the ctor's payload seat takes nothing
    if (!ALEN(n->u.elems)) return;
    if (!t || t->kind != TY_TUPLE) {
        em->bad = true;
        return;
    }
    u32 ns;
    (void)payload_lanes(em, t, &ns);
    u32 base = new_slots_for(em, t);
    u32 off = 0;
    for (usize i = 0; i < ALEN(n->u.elems); i++) {
        Sem *es = sem_of(n->u.elems[i]);
        Ty *et = es ? es->ty : NULL;
        u32 ln = 1;
        if (et) (void)payload_lanes(em, et, &ln);
        emit_expr(em, n->u.elems[i]);
        for (u32 k = ln; k > 0; k--) e(em, OP_LOCAL_SET, base + off + k - 1);
        off += ln;
    }
    for (u32 k = 0; k < ns; k++) e(em, OP_LOCAL_GET, base + k);
}

void emit_tuple_ix(Em *em, Node *n) {
    Sem *rs = sem_of(n->u.tup_ix.recv);
    Ty *tt = rs ? rs->ty : NULL;
    if (!tt || tt->kind != TY_TUPLE
        || n->u.tup_ix.idx >= ALEN(tt->u.tuple.elems)) {
        em->bad = true;
        return;
    }
    Ty *et = tt->u.tuple.elems[n->u.tup_ix.idx];
    (void)et;
    u32 eln;
    u32 off = tuple_elem_lane_off(em, tt, n->u.tup_ix.idx, &eln);
    emit_expr(em, n->u.tup_ix.recv);
    u32 ns;
    (void)payload_lanes(em, tt, &ns);
    u32 base = new_slots_for(em, tt);
    for (u32 k = ns; k > 0; k--) e(em, OP_LOCAL_SET, base + k - 1);
    // the inline-aggregate conversion — the projection is a
    // SELECT: the RECEIVER's read owned the whole row's +1s (every
    // aggregate-valued expression owns its counts — path, field,
    // index, literal, call), so the projected element's +1s pass
    // to the consumer bare and every OTHER managed element's +1
    // dies here (the row's own counts, released at the selection)
    for (u32 k = 0; k < eln; k++) e(em, OP_LOCAL_GET, base + off + k);
    if (ty_agg_managed(em, tt)) {
        u32 off2 = 0;
        for (usize i = 0; i < ALEN(tt->u.tuple.elems); i++) {
            Ty *eit = tt->u.tuple.elems[i];
            u32 ln2 = (u32)slots_of_ty(em, eit);
            if (i != (usize)n->u.tup_ix.idx
                && agg_elem_managed(em, eit))
                agg_lane_walk(em, eit, base + off2, false);
            off2 += ln2;
        }
    }
}

void emit_tuple_eq(Em *em, Node *n, bool ne) {
    Ty *t = sem_of(n->u.binary.l)
            ? sem_of(n->u.binary.l)->ty : NULL;
    if (!t || t->kind != TY_TUPLE) {
        em->bad = true;
        return;
    }
    u32 ns;
    ValType *lanes = payload_lanes(em, t, &ns);
    emit_expr(em, n->u.binary.l);
    u32 lb = new_slots_for(em, t);
    for (u32 k = ns; k > 0; k--) e(em, OP_LOCAL_SET, lb + k - 1);
    emit_expr(em, n->u.binary.r);
    u32 rb = new_slots_for(em, t);
    for (u32 k = ns; k > 0; k--) e(em, OP_LOCAL_SET, rb + k - 1);
    emit_tuple_span_eq(em, t, lb, rb, lanes);
    if (ne) e(em, OP_I32_EQZ, 0);
    // the inline-aggregate conversion: both operand rows own their
    // managed elements' +1s (the reads retained) — the compare is
    // a borrow, the rows' own counts die HERE (the operand-park
    // law the enum eq joined; no peek producers make tuples, so no
    // gate)
    if (ty_agg_managed(em, t)) {
        emit_agg_ref_walk(em, t, lb, false);
        emit_agg_ref_walk(em, t, rb, false);
    }
}

// ---- W.0.2.3c: the array emitters -----------------------------------------------------

// an array literal (the list form; typed by context in the checker)
void emit_array_lit(Em *em, Node *n) {
    Ty *t = sem_of(n) ? sem_of(n)->ty : NULL;
    if (!t || t->kind != TY_ARRAY) {
        em->bad = true;
        return;
    }
    u32 ns;
    (void)payload_lanes(em, t, &ns);
    u32 base = new_slots_for(em, t);
    u32 off = 0;
    for (usize i = 0; i < ALEN(n->u.elems); i++) {
        Sem *es = sem_of(n->u.elems[i]);
        Ty *et = es ? es->ty : NULL;
        u32 ln = 1;
        if (et) (void)payload_lanes(em, et, &ln);
        emit_expr(em, n->u.elems[i]);
        for (u32 k = ln; k > 0; k--) e(em, OP_LOCAL_SET, base + off + k - 1);
        off += ln;
    }
    for (u32 k = 0; k < ns; k++) e(em, OP_LOCAL_GET, base + k);
}

// [v; N] — the fill evaluates ONCE, its lanes copied per position
void emit_array_rep(Em *em, Node *n) {
    Ty *t = sem_of(n) ? sem_of(n)->ty : NULL;
    if (!t || t->kind != TY_ARRAY) {
        em->bad = true;
        return;
    }
    Sem *vs = sem_of(n->u.arep.val);
    Ty *et = vs ? vs->ty : NULL;
    u32 ln = 1;
    if (et) (void)payload_lanes(em, et, &ln);
    emit_expr(em, n->u.arep.val);
    u32 v = new_slots_for(em, et ? et : ty_new(TY_I32));
    emit_store_local(em, v, et ? et : ty_new(TY_I32));
    u32 ns;
    (void)payload_lanes(em, t, &ns);
    u32 base = new_slots_for(em, t);
    for (u32 i = 0; i < n->u.arep.n; i++)
        for (u32 j = 0; j < ln; j++) {
            e(em, OP_LOCAL_GET, v + j);
            e(em, OP_LOCAL_SET, base + i * ln + j);
        }
    // the inline-aggregate conversion: one fill +1 cannot serve N
    // cells (the rc road's own law, the make-fill twin) — every
    // cell past the first retains its own copy
    if (agg_elem_managed(em, et)) {
        for (u32 i = 1; i < n->u.arep.n; i++)
            agg_lane_walk(em, et, base + i * ln, true);
    }
    for (u32 k = 0; k < ns; k++) e(em, OP_LOCAL_GET, base + k);
}

// a[k] — the comptime index reads the element's lanes out of the
// parked row (an ordinary expression read: managed elements retain,
// the projection law)
void emit_array_ix(Em *em, Node *n) {
    Sem *rs = sem_of(n->u.index.recv);
    Ty *at = rs ? rs->ty : NULL;
    if (!at || at->kind != TY_ARRAY || n->u.index.idx->kind != ND_INT) {
        em->bad = true;
        return;
    }
    u32 k = (u32)n->u.index.idx->u.lit.ival;
    Ty *et = at->u.array.elem;
    u32 eln;
    (void)payload_lanes(em, et, &eln);
    // locals park by SLOT INDEX (base+i), never byte width — the
    // row's positions sit at k * eln
    u32 off = k * eln;
    emit_expr(em, n->u.index.recv);
    u32 ns;
    (void)payload_lanes(em, at, &ns);
    u32 base = new_slots_for(em, at);
    for (u32 q = ns; q > 0; q--) e(em, OP_LOCAL_SET, base + q - 1);
    // the inline-aggregate conversion — the projection is a
    // SELECT (emit_tuple_ix's own law): the receiver's read owned
    // the whole row's +1s, the projected cell's pass to the
    // consumer bare, every OTHER managed cell's +1 dies here
    for (u32 q = 0; q < eln; q++) e(em, OP_LOCAL_GET, base + off + q);
    if (agg_elem_managed(em, et)) {
        for (u32 c = 0; c < at->u.array.n; c++)
            if (c != k)
                agg_lane_walk(em, et, base + c * eln, false);
    }
}

// a[k] = v — the local binding's own slots take the element's lanes
// (the S1.3 conversion: a managed-payload enum element's old row
// releases before the new lanes move in)
void emit_array_ix_store(Em *em, Node *lhs, Node *rhs) {
    Sem *rs = sem_of(lhs->u.index.recv);
    Ty *at = rs ? rs->ty : NULL;
    if (!at || at->kind != TY_ARRAY || lhs->u.index.idx->kind != ND_INT
        || lhs->u.index.recv->kind != ND_PATH
        || ALEN(lhs->u.index.recv->u.path.segs) != 1) {
        diag_err(lhs->span, "emit: array element store on a non-local "
                 "receiver");
        em->bad = true;
        return;
    }
    u32 k = (u32)lhs->u.index.idx->u.lit.ival;
    Ty *et = at->u.array.elem;
    u32 eln;
    (void)payload_lanes(em, et, &eln);
    u32 off = k * eln;   // slot index, never byte width
    Local *loc = rs->loc;
    if (!loc) {
        diag_err(lhs->span, "emit: array element store without a local");
        em->bad = true;
        return;
    }
    u32 base = slot_of(em, loc);
    emit_expr(em, rhs);
    u32 v = new_slots_for(em, et);
    emit_store_local(em, v, et);
    if (ty_is_managed_enum(em, et))
        emit_enum_ref_walk(em, et, base + off, false);
    // the inline-aggregate conversion: a tuple/array element's old
    // row owns its managed elements' +1s — they die before the new
    // lanes move in
    if (ty_agg_managed(em, et))
        emit_agg_ref_walk(em, et, base + off, false);
    for (u32 j = 0; j < eln; j++) {
        e(em, OP_LOCAL_GET, v + j);
        e(em, OP_LOCAL_SET, base + off + j);
    }
}


