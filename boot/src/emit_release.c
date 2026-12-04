// emit_release.c — the RC death lane (carved from emit_str.c at
// the source-size law's own seam, P8 lever 1 stage 2's landing): the
// counting-law family whole and VERBATIM — the fast release bodies
// (emit_release_fast, emit_srelease_fast — the P3 cut and the P8
// death-tail fold), the kind-aware value release (emit_value_release
// and its fold entry), the managed enum/aggregate walks (the _f twins
// threading the fold), and the stack-top discard. The index/slice/
// concat lane stays in emit_str.c; the two files share emit_i.h's
// declarations and nothing else. A pure move — the same identifiers,
// the same bodies; no behavior moves.
//
// Value model: a string/slice value is the pair (data_ptr, len).
// Literals point into the pool (immortal, header-less); heap buffers
// carry the block header at data-24 (rc@-24, wrc@-20, walker@-16,
// size@-12, len@-8, cap@-4). Every buffer-typed expression yields
// +1: literals ride the kernel's pool guard (no-op), heap blocks
// through k.sretain.

#include "emit_i.h"

bool ty_is_buf(Ty *t) {
    return t && (t->kind == TY_STRING || t->kind == TY_SLICE);
}

// ---- the counting law for buffer values ---------------------------------------------

// emit_release_fast — the plain release's fast path INLINE at the
// site (the P3-compiled cut, both compilers' wasm lanes): the
// boundary test and the decrement are the site's own instructions
// now, and ONLY the last count calls k.release_dead (the death tail
// stays out of line). The measured shape: json's compiled wall puts
// the release class at ~18% (the probe ladder — no-op 20.5%,
// decrement-only 18%, the forced-inline simulation -12%), and
// binaryen never inlines a body holding a call, so the fold lives
// here. Consumes the pointer from the stack exactly like the
// k.release call it replaces; k.release itself stays whole for the
// kernel-internal callers (srelease's death branch rides it). The
// atomic lane (k_drop_of's twins) keeps its full call — the threads
// profile owns no bench cell.
void emit_release_fast(Em *em) {
    u32 p = new_slot(em, ty_new(TY_I32));
    u32 rc = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, p);
    // pool pointers carry no header: release is a no-op (the
    // literal/pool boundary rides the state word, defect 78)
    e(em, OP_LOCAL_GET, p);
    e(em, OP_I32_CONST, K_OFF_POOLTOP);
    e(em, OP_I32_LOAD, 0);
    e(em, OP_I32_GE_U, 0);
    ebtv(em, OP_IF);
    e(em, OP_LOCAL_GET, p);
    e(em, OP_LOCAL_GET, p);
    e(em, OP_I32_LOAD, 0);
    e(em, OP_I32_CONST, 1);
    e(em, OP_I32_SUB, 0);
    e(em, OP_LOCAL_TEE, rc);
    e(em, OP_I32_STORE, 0);
    e(em, OP_LOCAL_GET, rc);
    e(em, OP_I32_EQZ, 0);
    ebtv(em, OP_IF);
    e(em, OP_LOCAL_GET, p);
    e(em, OP_CALL, k_ids.release_dead);
    ebtv(em, OP_END);
    ebtv(em, OP_END);
}

// emit_srelease_fast — the counted-buffer release's fast path INLINE
// at the site (the P8 lever 1 death-tail fold, stage 2): k.srelease's
// own body, moved to the site — the pool guard, the header shift
// (hdr = p - 24), the inline decrement, and ONLY the last count
// calls k.release_dead with the header (the death walk stays out of
// line; release_dead owns the decrement-free tail, the same scratch
// contract the P3 fold rides). Consumes the data pointer from the
// stack exactly like the k.srelease call it replaces; the count law
// is bit-identical (rc==1 hands the whole death to the tail after
// the store lands 0, rc>1 decrements in place, pool pointers no-op).
// The stack-boxed discard (emit_discard_value) and every memory
// flavor keep their whole calls — this shape fires only where the
// released value sits in a slot.
void emit_srelease_fast(Em *em) {
    u32 p = new_slot(em, ty_new(TY_I32));
    u32 h = new_slot(em, ty_new(TY_I32));
    u32 rc = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, p);
    // pool pointers carry no header: release is a no-op (the
    // literal/pool boundary rides the state word, defect 78)
    e(em, OP_LOCAL_GET, p);
    e(em, OP_I32_CONST, K_OFF_POOLTOP);
    e(em, OP_I32_LOAD, 0);
    e(em, OP_I32_GE_U, 0);
    ebtv(em, OP_IF);
    e(em, OP_LOCAL_GET, p);
    e(em, OP_I32_CONST, 24);
    e(em, OP_I32_SUB, 0);
    e(em, OP_LOCAL_SET, h);
    e(em, OP_LOCAL_GET, h);
    e(em, OP_LOCAL_GET, h);
    e(em, OP_I32_LOAD, 0);
    e(em, OP_I32_CONST, 1);
    e(em, OP_I32_SUB, 0);
    e(em, OP_LOCAL_TEE, rc);
    e(em, OP_I32_STORE, 0);
    e(em, OP_LOCAL_GET, rc);
    e(em, OP_I32_EQZ, 0);
    ebtv(em, OP_IF);
    e(em, OP_LOCAL_GET, h);
    e(em, OP_CALL, k_ids.release_dead);
    ebtv(em, OP_END);
    ebtv(em, OP_END);
}

// release the +1 of a whole value parked at slots — kind-aware.
// The S1.3 conversion (CUT 1): an enum row's managed payload lanes
// die here too — the tag-dispatched walk releases the live
// variant's refs (every copy site retains its lanes, so this seat
// is exactly-once per value; non-managed enums emit nothing, the
// byte law for the Option[i32] world). The inline-aggregate
// conversion (the spec's law-6 revisit): a tuple/array row's
// managed elements die here per element — the tag-less twin of
// the enum walk.
void emit_value_release(Em *em, Ty *t, u32 slot) {
    emit_value_release_f(em, t, slot, false);
}

// the death-tail-fold entry (P8 lever 1, stage 2): fold=true from
// the enumerated slot-death seats only — emit_cleanup (the scope
// deaths, the param deaths, the fn-exit unwind), the binding
// overwrite (the old value's discard), and — stage 3 — the match
// scrutinee park (the tail release of emit_match; the divergence
// paths already folded through emit_cleanup) and the index/slice
// pair tails (emit_index/emit_slice/both index-store walkers' own
// park_pair parks, plus len()'s operand park). There the whole-call
// deaths fold to the inline fast bodies — the buffer arm through
// emit_srelease_fast (k.srelease's own body at the site), the
// plain-handle arm through emit_release_fast — because the released
// value sits in a slot (this fn's `slot` operand IS the seat
// predicate; the RC scratch rides the site's fresh temps) and the
// death executes identically when inlined. The Shared/atomic twin
// keeps its whole call (k_drop_of answers k.atrelease — the atomic
// lane never folds), weak keeps wrelease, the stack-boxed discard
// (emit_discard_value) keeps whole calls through the walks'
// fold=false default, and the standing signature (fold=false) keeps
// the memory-borne walks and every un-enumerated seat whole — the
// cut touches only deaths of slots the seat itself parked.
void emit_value_release_f(Em *em, Ty *t, u32 slot, bool fold) {
    if (ty_is_buf(t)) {
        e(em, OP_LOCAL_GET, slot);
        if (fold) emit_srelease_fast(em);
        else e(em, OP_CALL, k_ids.srelease);
        return;
    }
    // D1 §32.1: a dyn binding owns its pair +1 — ty_is_rc counts
    // the kind now (the container cut), and k.release dispatches
    // the header's vt record (§1.6): the per-(trait, target) pair
    // walker releases both fields (the VT block and the concrete
    // object) through the ordinary rc arm below
    if (t && t->kind == TY_FN) {
        // the box rides the pair's second slot (0 = capture-free)
        e(em, OP_LOCAL_GET, slot + 1);
        emit_release_fast(em);
        return;
    }
    if (ty_is_rc(em, t)) {
        e(em, OP_LOCAL_GET, slot);
        if (fold && k_drop_of(t) == k_ids.release) {
            // a plain handle: the boundary test and the decrement
            // are the site's own instructions, the death tail rides
            // k.release_dead (the P3 fold's shape, extended to the
            // slot-death seats)
            emit_release_fast(em);
            return;
        }
        // a Shared cell's +1 dies by the atomic drop (§27-1) —
        // the atomic lane keeps its whole call
        e(em, OP_CALL, k_drop_of(t));
        return;
    }
    if (t && t->kind == TY_WEAK) {
        e(em, OP_LOCAL_GET, slot);
        e(em, OP_CALL, k_ids.wrelease);
        return;
    }
    if (ty_is_managed_enum(em, t))
        emit_enum_ref_walk_f(em, t, slot, false, fold);
    else if (ty_agg_managed(em, t))
        emit_agg_ref_walk_f(em, t, slot, false, fold);
}

// ---- the inline-aggregate conversion (the spec's law-6 revisit) -------------------------
//
// A tuple/array VALUE owns +1 per managed element (the enum
// conversion's tag-less twin — the one-consistency argument per
// element: a copy aliases the row, so retain-on-copy and
// release-at-death land paired or not at all). The managed
// classification: rc refs (the keep/drop twins — Shared rides the
// atomic pair), buffers (the ptr lane's sretain/srelease),
// managed-payload enums (the tag-dispatched walk), nested
// aggregates recursing. weak[T] and fn elements refuse at the
// checker (the enum-payload law), so they cannot appear here.
// A retain PRESERVES its argument (the reloaded value drops, the
// enum walk's own law); a release consumes.

bool agg_elem_managed(Em *em, Ty *et);

// does this inline aggregate carry any managed element? THE SEAT
// GUARD — non-managed aggregates emit nothing anywhere (the byte
// law, the Option[i32] world's tuple twin)
bool ty_agg_managed(Em *em, Ty *t) {
    if (!t) return false;
    if (t->kind == TY_TUPLE) {
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++)
            if (agg_elem_managed(em, t->u.tuple.elems[i])) return true;
        return false;
    }
    if (t->kind == TY_ARRAY)
        return agg_elem_managed(em, t->u.array.elem);
    return false;
}

bool agg_elem_managed(Em *em, Ty *et) {
    if (!et) return false;
    if (ty_is_rc(em, et) || ty_is_buf(et)) return true;
    if (ty_is_managed_enum(em, et)) return true;
    return ty_agg_managed(em, et);
}

// one managed element's retain/release at its lane offset in a
// row parked at base. fold (the death-tail fold's flag, P8 lever 1
// stage 2): on the release side of a slot-borne walk the buffer and
// plain-handle lanes emit the inline fast bodies; retain=true and
// the Shared/atomic twin always keep their whole calls. The
// stack-boxed discard reaches the walks with fold=false.
static void agg_lane_walk_f(Em *em, Ty *et, u32 at, bool retain,
                            bool fold);
void agg_lane_walk(Em *em, Ty *et, u32 at, bool retain) {
    agg_lane_walk_f(em, et, at, retain, false);
}
static void agg_lane_walk_f(Em *em, Ty *et, u32 at, bool retain,
                            bool fold) {
    if (ty_is_buf(et)) {
        e(em, OP_LOCAL_GET, at);
        if (!retain && fold) emit_srelease_fast(em);
        else {
            e(em, OP_CALL, retain ? k_ids.sretain : k_ids.srelease);
            if (retain) e(em, OP_DROP, 0);
        }
        return;
    }
    if (ty_is_rc(em, et)) {
        e(em, OP_LOCAL_GET, at);
        if (!retain && fold && k_drop_of(et) == k_ids.release)
            emit_release_fast(em);
        else {
            e(em, OP_CALL, retain ? k_keep_of(et) : k_drop_of(et));
            if (retain) e(em, OP_DROP, 0);
        }
        return;
    }
    if (ty_is_managed_enum(em, et)) {
        emit_enum_ref_walk_f(em, et, at, retain, fold);
        return;
    }
    if (ty_agg_managed(em, et))
        emit_agg_ref_walk_f(em, et, at, retain, fold);
}

// the tuple/array walk over a row parked at slots — elements at
// their lane offsets, arrays unrolled per cell (N is comptime)
void emit_agg_ref_walk(Em *em, Ty *t, u32 base, bool retain) {
    emit_agg_ref_walk_f(em, t, base, retain, false);
}
void emit_agg_ref_walk_f(Em *em, Ty *t, u32 base, bool retain,
                         bool fold) {
    if (!t) return;
    if (t->kind == TY_TUPLE) {
        u32 off = 0;
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++) {
            Ty *et = t->u.tuple.elems[i];
            if (agg_elem_managed(em, et))
                agg_lane_walk_f(em, et, base + off, retain, fold);
            off += (u32)slots_of_ty(em, et);
        }
        return;
    }
    if (t->kind == TY_ARRAY) {
        Ty *et = t->u.array.elem;
        if (!agg_elem_managed(em, et)) return;
        u32 ln = (u32)slots_of_ty(em, et);
        for (u32 c = 0; c < t->u.array.n; c++)
            agg_lane_walk_f(em, et, base + c * ln, retain, fold);
    }
}

// the memory flavor: the row's base ADDRESS rides the stack (the
// walk only reads through it); each managed element loads at its
// byte offset — the slice-cell stores' old-row death (the cell
// lives in slice memory, not slots)
static void agg_lane_walk_mem(Em *em, Ty *et, u32 bo, bool retain) {
    if (ty_is_buf(et)) {
        e(em, OP_I32_CONST, bo);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD, 0);
        e(em, OP_CALL, retain ? k_ids.sretain : k_ids.srelease);
        if (retain) e(em, OP_DROP, 0);
        return;
    }
    if (ty_is_rc(em, et)) {
        e(em, OP_I32_CONST, bo);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD, 0);
        e(em, OP_CALL, retain ? k_keep_of(et) : k_drop_of(et));
        if (retain) e(em, OP_DROP, 0);
        return;
    }
    if (ty_is_managed_enum(em, et)) {
        e(em, OP_I32_CONST, bo);
        e(em, OP_I32_ADD, 0);
        emit_enum_ref_walk_mem(em, et, retain);
        return;
    }
    if (ty_agg_managed(em, et))
        emit_agg_ref_walk_mem(em, et, bo, retain);
}

void emit_agg_ref_walk_mem(Em *em, Ty *t, u32 bo, bool retain) {
    if (!t) return;
    // THE BASE-PARK LAW (the enum walk's own, found 2026-11-12):
    // the row's base address rides the stack INTO the walk, and
    // each element's `base+off` consumed it whole — a row with a
    // SECOND managed element (a (string, enum) tuple, the first
    // of its shape) added against an empty stack: invalid wasm
    // (three i32.add refusals), the Vec[(string, Ty)].push trap,
    // and the selfcli's pinned-dyn parse trap behind it. The
    // base parks in a scratch and re-reads per element — the
    // walk's own comment said "the walk only reads through it",
    // and now it does
    if (t->kind == TY_TUPLE) {
        u32 off = bo;
        u32 sb = new_slot(em, ty_new(TY_I32));
        e(em, OP_LOCAL_SET, sb);
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++) {
            Ty *et = t->u.tuple.elems[i];
            u32 ln;
            ValType *ls = lanes_of_ty(em, et, &ln);
            u32 w = 0;
            for (u32 k = 0; k < ln; k++)
                w += (u32)emit_lane_bytes(ls[k]);
            if (agg_elem_managed(em, et)) {
                e(em, OP_LOCAL_GET, sb);
                agg_lane_walk_mem(em, et, off, retain);
            }
            off += w;
        }
        return;
    }
    if (t->kind == TY_ARRAY) {
        Ty *et = t->u.array.elem;
        if (!agg_elem_managed(em, et)) {
            e(em, OP_DROP, 0);   // the riding base dies unconsumed
            return;
        }
        u32 ln;
        ValType *ls = lanes_of_ty(em, et, &ln);
        u32 w = 0;
        for (u32 k = 0; k < ln; k++) w += (u32)emit_lane_bytes(ls[k]);
        u32 sb2 = new_slot(em, ty_new(TY_I32));
        e(em, OP_LOCAL_SET, sb2);
        for (u32 c = 0; c < t->u.array.n; c++) {
            e(em, OP_LOCAL_GET, sb2);
            agg_lane_walk_mem(em, et, bo + c * w, retain);
        }
    }
}

// discard a value sitting on the stack (statement position, arm
// bodies): the shape decides drop vs release ordering
void emit_discard_value(Em *em, Ty *t) {
    if (!t || t->kind == TY_UNIT || t->kind == TY_ERR) return;
    if (ty_is_buf(t)) {
        e(em, OP_DROP, 0);   // top is len: drop it, release the ptr
        e(em, OP_CALL, k_ids.srelease);
        return;
    }
    if (t->kind == TY_FN) {
        e(em, OP_CALL, k_ids.release);   // the box (top)
        e(em, OP_DROP, 0);               // the fnidx
        return;
    }
    if (ty_is_rc(em, t)) {
        // a Shared cell's +1 dies by the atomic drop (§27-1)
        e(em, OP_CALL, k_drop_of(t));
        return;
    }
    if (t->kind == TY_WEAK) {
        e(em, OP_CALL, k_ids.wrelease);
        return;
    }
    // the S1.3 conversion: a discarded managed-payload enum owns
    // its payload +1s — park the row, walk-release it (the slots
    // are the walk's own temps; nothing else touches them)
    if (ty_is_managed_enum(em, t)) {
        u32 n = (u32)slots_of_ty(em, t);
        u32 b = new_slots_for(em, t);
        for (u32 k = n; k > 0; k--) e(em, OP_LOCAL_SET, b + k - 1);
        emit_enum_ref_walk(em, t, b, false);
        return;
    }
    // the inline-aggregate conversion: a discarded tuple/array of
    // managed elements owns their +1s — park, walk-release (the
    // enum arm's own shape)
    if (ty_agg_managed(em, t)) {
        u32 n2 = (u32)slots_of_ty(em, t);
        u32 b2 = new_slots_for(em, t);
        for (u32 k = n2; k > 0; k--) e(em, OP_LOCAL_SET, b2 + k - 1);
        emit_agg_ref_walk(em, t, b2, false);
        return;
    }
    // everything else drops its lanes
    int n = slots_of_ty(em, t);
    for (int k = 0; k < n; k++) e(em, OP_DROP, 0);
}
