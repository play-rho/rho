// emit_str.c — the string/slice layer (B7.3): counted buffer values,
// len, indexing, slicing, make (both forms), slice literals, content
// equality, concatenation, and the counting-law integration for
// buffer-typed values (the pure-local retain/release law of B7.1
// extended from struct references to buffers).
//
// Value model: a string/slice value is the pair (data_ptr, len).
// Literals point into the pool (immortal, header-less); heap buffers
// carry the block header at data-24 (rc@-24, wrc@-20, walker@-16,
// size@-12, len@-8, cap@-4). Every buffer-typed expression yields
// +1: literals ride the kernel's pool guard (no-op), heap blocks
// through k.sretain.

#include "emit_i.h"
#include "fmtdir.h"
#include "diag.h"

#define POOL_BASE (em->pool_base)   // W.0.2.3g: past the vtable records

bool ty_is_buf(Ty *t) {
    return t && (t->kind == TY_STRING || t->kind == TY_SLICE);
}

// ---- the counting law for buffer values ---------------------------------------------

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
    if (ty_is_buf(t)) {
        e(em, OP_LOCAL_GET, slot);
        e(em, OP_CALL, k_ids.srelease);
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
        e(em, OP_CALL, k_ids.release);
        return;
    }
    if (ty_is_rc(em, t)) {
        // a Shared cell's +1 dies by the atomic drop (§27-1)
        e(em, OP_LOCAL_GET, slot);
        e(em, OP_CALL, k_drop_of(t));
        return;
    }
    if (t && t->kind == TY_WEAK) {
        e(em, OP_LOCAL_GET, slot);
        e(em, OP_CALL, k_ids.wrelease);
        return;
    }
    if (ty_is_managed_enum(em, t))
        emit_enum_ref_walk(em, t, slot, false);
    else if (ty_agg_managed(em, t))
        emit_agg_ref_walk(em, t, slot, false);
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
// row parked at base
void agg_lane_walk(Em *em, Ty *et, u32 at, bool retain) {
    if (ty_is_buf(et)) {
        e(em, OP_LOCAL_GET, at);
        e(em, OP_CALL, retain ? k_ids.sretain : k_ids.srelease);
        if (retain) e(em, OP_DROP, 0);
        return;
    }
    if (ty_is_rc(em, et)) {
        e(em, OP_LOCAL_GET, at);
        e(em, OP_CALL, retain ? k_keep_of(et) : k_drop_of(et));
        if (retain) e(em, OP_DROP, 0);
        return;
    }
    if (ty_is_managed_enum(em, et)) {
        emit_enum_ref_walk(em, et, at, retain);
        return;
    }
    if (ty_agg_managed(em, et))
        emit_agg_ref_walk(em, et, at, retain);
}

// the tuple/array walk over a row parked at slots — elements at
// their lane offsets, arrays unrolled per cell (N is comptime)
void emit_agg_ref_walk(Em *em, Ty *t, u32 base, bool retain) {
    if (!t) return;
    if (t->kind == TY_TUPLE) {
        u32 off = 0;
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++) {
            Ty *et = t->u.tuple.elems[i];
            if (agg_elem_managed(em, et))
                agg_lane_walk(em, et, base + off, retain);
            off += (u32)slots_of_ty(em, et);
        }
        return;
    }
    if (t->kind == TY_ARRAY) {
        Ty *et = t->u.array.elem;
        if (!agg_elem_managed(em, et)) return;
        u32 ln = (u32)slots_of_ty(em, et);
        for (u32 c = 0; c < t->u.array.n; c++)
            agg_lane_walk(em, et, base + c * ln, retain);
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

// ---- element access ------------------------------------------------------------------

static u32 elem_size(Ty *t);

// the byte width of a slice cell: scalars by kind, a struct ref one
// i32 lane (4), an enum or a tuple its lane row (W.0.2.3b)
u32 elem_width(Em *em, Ty *t) {
    if (!t) return 4;
    if (t->kind == TY_APP) {
        if (enum_decl_of(em, t)) {
            u32 ln;
            ValType *ls = lanes_of_ty(em, t, &ln);
            u32 w = 0;
            for (u32 k = 0; k < ln; k++)
                w += (u32)emit_lane_bytes(ls[k]);
            return w;
        }
        return 4;   // a struct reference
    }
    // W.0.2.3h h4 (§27): the Atomic slot and the Shared wrapper
    // are rc CELLS — one i32 reference lane each, like a struct
    // reference (the elem_size fallthrough would size them 8)
    if (t->kind == TY_ATOMIC || t->kind == TY_SHARED) return 4;
    // a weak element is the same one-i32-lane cell (the view
    // handle). The elem_size fallthrough sized it 8 — internally
    // consistent for reads/writes but WRONG against self's 4 (the
    // roads' weak-element layouts disagreed; no row pinned it
    // because every fixture indexed element 0, where the strides
    // coincide) and against the element STORE's old-view release,
    // which reads at the true stride 4 (the set-hole fix's own
    // hardcode — over 8-wide cells it released padding bytes, a
    // no-op on zeroed padding, so the replaced view's wrc leaked
    // on at index >= 1)
    if (t->kind == TY_WEAK) return 4;
    // D1 §32.1 (the container cut): a dyn element is the vtable
    // PAIR riding as one reference cell — the same one-i32-lane
    // law as the weak view above (the elem_size fallthrough sized
    // it 8, so a container store wrote past its cell while every
    // read walked the true stride 4 — a two-element container
    // corrupted its second pair)
    if (t->kind == TY_DYN) return 4;
    if (t->kind == TY_TUPLE) {
        u32 ln;
        ValType *ls = lanes_of_ty(em, t, &ln);
        u32 w = 0;
        for (u32 k = 0; k < ln; k++)
            w += (u32)emit_lane_bytes(ls[k]);
        return w;
    }
    if (t->kind == TY_ARRAY) {
        // W.0.2.3c: N cells of the element's width
        return t->u.array.n * elem_width(em, t->u.array.elem);
    }
    return elem_size(t);
}

static u32 elem_size(Ty *t) {
    switch (t->kind) {
    case TY_I8: case TY_U8: return 1;
    case TY_I16: case TY_U16: return 2;
    case TY_I32: case TY_U32: case TY_F32: return 4;
    default: return 8;   // i64/u64/f64
    }
}

// evaluate a pair-typed recv and park [ptr, len]; returns the base
static u32 park_pair(Em *em, Node *recv) {
    emit_expr(em, recv);
    u32 b = new_slots_for(em, sem_of(recv)->ty);
    e(em, OP_LOCAL_SET, b + 1);
    e(em, OP_LOCAL_SET, b);
    return b;
}

// THE BORROWED PAIR (the slice-index RC elision): a plain
// local/param binding of buffer type needs no copy. A slice or
// string's (ptr, len) is a VALUE living in the binding's two slots —
// no expression inside an index can reassign the binding (assignment
// is a statement), and a callee only ever receives its own copy of
// the pair — so those slots cannot move or die while the element is
// addressed. park_pair's sretain and the tail's srelease ARE the
// copy's own +1/-1; borrowing drops both, which is one pair of
// kernel calls per element access (measured: ~1.2ns a pair, and the
// n-body inner loop executes ~272 of them per outer step).
// NO_SLOT when the receiver is anything else — a temporary, a field,
// a call result, a closure's box — where the pair is not ours to
// leave unmanaged.
#define NO_SLOT 0xFFFFFFFFu
static u32 borrow_pair(Em *em, Node *recv) {
    if (!recv || recv->kind != ND_PATH || ALEN(recv->u.path.segs) != 1)
        return NO_SLOT;
    Sem *s = sem_of(recv);
    if (!s || !s->local || !s->loc || !s->ty || !ty_is_buf(s->ty))
        return NO_SLOT;
    {
        u32 cap_off, cap_idx;
        if (emit_capture_info(em, s->loc, &cap_off, &cap_idx))
            return NO_SLOT;   // a closure's box holds the pair
    }
    return slot_of(em, s->loc);
}

// idx < len or the bounds panic
static void emit_bounds_check(Em *em, u32 len_slot, u32 idx_slot) {
    e(em, OP_LOCAL_GET, idx_slot);
    e(em, OP_LOCAL_GET, len_slot);
    e(em, OP_I32_GE_U, 0);
    ebtv(em, OP_IF);
    emit_panic(em, "index out of bounds");
    e(em, OP_END, 0);
}

// the i64-lane twin (W.R16): an i64/u64 index checks in its own
// lane — 2^32+k must trap, not silently wrap to k — then lands
// on the i32 address lane
static void emit_bounds_check64(Em *em, u32 len_slot, u32 idx64_slot) {
    e(em, OP_LOCAL_GET, idx64_slot);
    e(em, OP_LOCAL_GET, len_slot);
    e(em, OP_I64_EXTEND_I32_U, 0);
    e(em, OP_I64_GE_U, 0);
    ebtv(em, OP_IF);
    emit_panic(em, "index out of bounds");
    e(em, OP_END, 0);
}

// emit an index expression and land it on the i32 address lane
// (W.R16: every integer width indexes — the i64 lane checks
// before its wrap, a float lane saturates onto the lane; the
// string receiver's historical float acceptance rides until the
// 0.3.0 tightening). check=false rides the W.R5 proof.
static u32 emit_idx_slot(Em *em, Node *idx, u32 len_slot, bool check) {
    Sem *is = sem_of(idx);
    ValType lt = is && is->ty ? lane_of(is->ty) : VT_I32;
    emit_expr(em, idx);
    if (lt == VT_I64) {
        u32 w = new_slot(em, ty_new(TY_I64));
        e(em, OP_LOCAL_SET, w);
        if (check) emit_bounds_check64(em, len_slot, w);
        e(em, OP_LOCAL_GET, w);
        e(em, OP_I32_WRAP_I64, 0);
    } else {
        if (lt == VT_F64) e(em, OP_I32_TRUNC_SAT_F64, 0);
        else if (lt == VT_F32) e(em, OP_I32_TRUNC_SAT_F32, 0);
    }
    u32 i = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, i);
    if (lt != VT_I64 && check) emit_bounds_check(em, len_slot, i);
    return i;
}

// a lane-width load at (base + idx*scale); scale is 1/2/4/8
static void emit_elem_addr(Em *em, u32 base, u32 idx, u32 scale) {    e(em, OP_LOCAL_GET, base);
    e(em, OP_LOCAL_GET, idx);
    if (scale == 8) {
        e(em, OP_I32_CONST, 3);
        e(em, OP_I32_SHL, 0);
    } else if (scale == 4) {
        e(em, OP_I32_CONST, 2);
        e(em, OP_I32_SHL, 0);
    } else if (scale == 2) {
        e(em, OP_I32_CONST, 1);
        e(em, OP_I32_SHL, 0);
    } else if (scale != 1) {
        // wider rows (enum lanes beyond a power of two) multiply
        e(em, OP_I32_CONST, scale);
        e(em, OP_I32_MUL, 0);
    }
    e(em, OP_I32_ADD, 0);
}

static WOp elem_load(Ty *el) {
    switch (el->kind) {
    case TY_I64: case TY_U64: return OP_I64_LOAD;
    case TY_F64: return OP_F64_LOAD;
    case TY_F32: return OP_F32_LOAD;
    case TY_U8: return OP_I32_LOAD8_U;
    case TY_I16: return OP_I32_LOAD16_S;
    case TY_U16: return OP_I32_LOAD16_U;
    default: return OP_I32_LOAD;
    }
}

static WOp elem_store(Ty *el) {
    switch (el->kind) {
    case TY_I64: case TY_U64: return OP_I64_STORE;
    case TY_F64: return OP_F64_STORE;
    case TY_F32: return OP_F32_STORE;
    case TY_U8: return OP_I32_STORE8;
    case TY_I16: case TY_U16: return OP_I32_STORE16;
    default: return OP_I32_STORE;
    }
}

// s[i] — string bytes are u8; slice elements load per lane
void emit_index(Em *em, Node *n) {
    Sem *ss = sem_of(n->u.index.recv);
    Ty *st = ss ? ss->ty : NULL;
    if (st && st->kind == TY_ARRAY) {
        // W.0.2.3c: the comptime index — a lane read off the parked
        // row (no pair, no bounds check; the checker proved k)
        emit_array_ix(em, n);
        return;
    }
    u32 b = borrow_pair(em, n->u.index.recv);
    bool borrowed = b != NO_SLOT;
    if (!borrowed) b = park_pair(em, n->u.index.recv);
    u32 i = emit_idx_slot(em, n->u.index.idx, b + 1, !n->no_bcheck);
    Ty *el = st->kind == TY_STRING ? NULL : st->u.elem;
    if (!el) {
        e(em, OP_LOCAL_GET, b);
        e(em, OP_LOCAL_GET, i);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD8_U, 0);   // a u8 lane value
    } else if (ty_is_buf(el)) {
        // a buffer element: the (ptr, len) pair with the ptr's +1
        e(em, OP_LOCAL_GET, b);
        e(em, OP_LOCAL_GET, i);
        e(em, OP_I32_CONST, 3);
        e(em, OP_I32_SHL, 0);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD, 0);
        e(em, OP_CALL, k_ids.sretain);
        e(em, OP_LOCAL_GET, b);
        e(em, OP_LOCAL_GET, i);
        e(em, OP_I32_CONST, 3);
        e(em, OP_I32_SHL, 0);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_CONST, 4);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD, 0);
    } else if ((el->kind == TY_APP && enum_decl_of(em, el))
               || el->kind == TY_TUPLE || el->kind == TY_ARRAY) {
        // an enum or tuple element (W.0.2.3b): the row loads with
        // the lanes converted. The row's memory order IS the
        // value's lane order (tag first, payload lanes after — the
        // ctor and the element store both write it that way; a
        // tuple is the same row without the tag); fill the temps
        // forward.
        u32 ln;
        ValType *ls = lanes_of_ty(em, el, &ln);
        u32 r = new_slots_for(em, el);
        u32 stride = 0;
        for (u32 k = 0; k < ln; k++)
            stride += (u32)emit_lane_bytes(ls[k]);
        u32 bo = 0;
        for (u32 k = 0; k < ln; k++) {
            e(em, OP_LOCAL_GET, b);
            e(em, OP_LOCAL_GET, i);
            e(em, OP_I32_CONST, stride);
            e(em, OP_I32_MUL, 0);
            e(em, OP_I32_ADD, 0);
            if (bo) {
                e(em, OP_I32_CONST, bo);
                e(em, OP_I32_ADD, 0);
            }
            if (ls[k] == VT_I64) e(em, OP_I64_LOAD, 0);
            else if (ls[k] == VT_F64) e(em, OP_F64_LOAD, 0);
            else if (ls[k] == VT_F32) e(em, OP_F32_LOAD, 0);
            else e(em, OP_I32_LOAD, 0);
            e(em, OP_LOCAL_SET, r + k);
            bo += (u32)emit_lane_bytes(ls[k]);
        }
        for (u32 k = 0; k < ln; k++)
            e(em, OP_LOCAL_GET, r + k);
        // the S1.3 conversion: an enum element read owns its
        // payload +1s (the rc element's keep, one tag dispatch up)
        if (ty_is_managed_enum(em, el))
            emit_enum_ref_walk(em, el, r, true);
        // the inline-aggregate conversion: a tuple/array element
        // read owns its managed elements' +1s
        if (ty_agg_managed(em, el))
            emit_agg_ref_walk(em, el, r, true);
    } else if (el->kind == TY_FN) {
        // a fn element: the [slot, box] pair cell (8 bytes), the
        // box's +1 riding the load (capture-free values carry 0)
        e(em, OP_LOCAL_GET, b);
        e(em, OP_LOCAL_GET, i);
        e(em, OP_I32_CONST, 3);
        e(em, OP_I32_SHL, 0);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD, 0);
        e(em, OP_LOCAL_GET, b);
        e(em, OP_LOCAL_GET, i);
        e(em, OP_I32_CONST, 3);
        e(em, OP_I32_SHL, 0);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_CONST, 4);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD, 0);
        e(em, OP_CALL, k_ids.retain);
    } else if (ty_is_rc(em, el)) {
        // a managed element: the +1 retain rides the load
        e(em, OP_LOCAL_GET, b);
        e(em, OP_LOCAL_GET, i);
        e(em, OP_I32_CONST, 2);
        e(em, OP_I32_SHL, 0);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD, 0);
        e(em, OP_CALL, k_keep_of(el));
    } else if (el->kind == TY_WEAK) {
        // a weak element: the read's wrc +1 rides the load (§1.4's
        // pure-local law — the local-read lane's own discipline;
        // every consumer already releases: bind deaths, the discard
        // lane, the scrutinee tail. Without it every read-bound
        // view under-counted wrc — runtime-proven through the
        // reclaim gate: a scrutinee read unpinned the stored view,
        // the freed block recycled under the next printf and the
        // later read answered wrong-alive)
        emit_elem_addr(em, b, i, elem_width(em, el));
        e(em, OP_I32_LOAD, 0);
        e(em, OP_CALL, k_ids.wretain);
    } else {
        emit_elem_addr(em, b, i, elem_width(em, el));
        e(em, elem_load(el), 0);
        emit_narrow_wrap(em, el);
    }
    if (!borrowed) emit_value_release(em, st, b);
}


// the managed-element family walker id for an element kind (0 none)
u32 slice_walker_of(Em *em, Ty *el) {
    // W.0.2.3h h4 (§27): the Shared/Atomic cells register like a
    // struct reference — one i32 lane released per element at the
    // block's death (the registration twin lives in
    // ck_record_slice_elem)
    if (!el) return 0;
    // the inline-aggregate conversion: a MANAGED tuple/array kind
    // walks its cells through the family's agg walker — the
    // EMIT-side classification is the authority (a non-managed
    // aggregate still borrows: no walker, no stamp; the checker's
    // probe may over-register such a kind, the prescan/emission
    // filter skips it before an id exists)
    if (el->kind == TY_TUPLE || el->kind == TY_ARRAY) {
        if (!ty_agg_managed(em, el)) return 0;
    } else if (el->kind != TY_APP && el->kind != TY_SHARED
        && el->kind != TY_ATOMIC && el->kind != TY_DYN) return 0;
    void *hit = em->slice_walker_ids
                ? map_get(em->slice_walker_ids, ty_fmt(el)) : NULL;
    // the S1.3 experiment: a managed-payload enum kind walks its
    // cells tag-dispatched (the emit-side classification is the
    // stamp's authority; []Enum blocks with all-scalar payloads
    // free directly as always)
    if (el->kind == TY_APP && enum_decl_of(em, el))
        return ty_is_managed_enum(em, el) ? (hit ? (u32)(uintptr_t)hit : 0) : 0;
    return hit ? (u32)(uintptr_t)hit : 0;
}

// stamp the block's vtable record (vt@data-24+8, §1.6) for a
// managed element kind; the fresh block rides the family's
// per-element walk through the record's drop seat
void emit_stamp_slice_walker(Em *em, u32 d, Ty *el) {
    u32 w = slice_walker_of(em, el);
    if (!w) return;
    e(em, OP_LOCAL_GET, d);
    e(em, OP_I32_CONST, 24);
    e(em, OP_I32_SUB, 0);
    e(em, OP_I32_CONST, 8);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I32_CONST, K_VT_BASE + K_VT_REC * w);
    e(em, OP_I32_STORE, 0);
}

// s[a..b] — a fresh OWNING copy (spec §5): a byte-range copy through
// the kernel; managed elements ride B7.5's per-element retain walk
// element strides: a shift when the width is a power of two, a
// multiply otherwise (12-byte enum rows are legal elements)
static void emit_elem_scale(Em *em, u32 sz) {
    if (sz <= 1) return;
    if ((sz & (sz - 1)) == 0) {
        u32 sh = 0;
        while ((1u << sh) < sz) sh++;
        e(em, OP_I32_CONST, sh);
        e(em, OP_I32_SHL, 0);
    } else {
        e(em, OP_I32_CONST, sz);
        e(em, OP_I32_MUL, 0);
    }
}

// land a stack value of lane lt onto the i64 lane, zero-extended
// (every i32-lane bound compares unsigned, matching the i32 path;
// floats saturate first — the historical acceptance until 0.3.0)
static void emit_lane_to_i64(Em *em, ValType lt) {
    if (lt == VT_I64) return;
    if (lt == VT_F64) e(em, OP_I32_TRUNC_SAT_F64, 0);
    else if (lt == VT_F32) e(em, OP_I32_TRUNC_SAT_F32, 0);
    e(em, OP_I64_EXTEND_I32_U, 0);
}

void emit_slice(Em *em, Node *n) {
    Sem *ss = sem_of(n->u.range.recv);
    Ty *st = ss ? ss->ty : NULL;
    u32 b = park_pair(em, n->u.range.recv);
    u32 sz = st->kind == TY_STRING ? 1 : elem_width(em, st->u.elem);
    u32 lo = new_slot(em, ty_new(TY_I32));
    u32 hi = new_slot(em, ty_new(TY_I32));
    // W.R16: a bound rides any lane today (the tightening is
    // 0.3.0's) — an i64-lane bound checks in its own lane (both
    // bounds park on i64, i32 lanes zext), a float saturates
    Sem *ls = n->u.range.lo ? sem_of(n->u.range.lo) : NULL;
    Sem *hs = n->u.range.hi ? sem_of(n->u.range.hi) : NULL;
    bool wide = (ls && ls->ty && lane_of(ls->ty) == VT_I64)
                || (hs && hs->ty && lane_of(hs->ty) == VT_I64);
    if (wide) {
        u32 lo_w = new_slot(em, ty_new(TY_I64));
        u32 hi_w = new_slot(em, ty_new(TY_I64));
        if (n->u.range.lo) {
            emit_expr(em, n->u.range.lo);
            emit_lane_to_i64(em, ls && ls->ty ? lane_of(ls->ty) : VT_I32);
            e(em, OP_LOCAL_SET, lo_w);
        } else {
            e(em, OP_I64_CONST, 0);
            e(em, OP_LOCAL_SET, lo_w);
        }
        if (n->u.range.hi) {
            emit_expr(em, n->u.range.hi);
            emit_lane_to_i64(em, hs && hs->ty ? lane_of(hs->ty) : VT_I32);
            e(em, OP_LOCAL_SET, hi_w);
        } else {
            e(em, OP_LOCAL_GET, b + 1);
            e(em, OP_I64_EXTEND_I32_U, 0);
            e(em, OP_LOCAL_SET, hi_w);
        }
        // 0 <= lo <= hi <= len, else the panic (two void ifs, i64)
        e(em, OP_LOCAL_GET, hi_w);
        e(em, OP_LOCAL_GET, lo_w);
        e(em, OP_I64_LT_U, 0);
        ebtv(em, OP_IF);
        emit_panic(em, "slice out of bounds");
        e(em, OP_END, 0);
        e(em, OP_LOCAL_GET, hi_w);
        e(em, OP_LOCAL_GET, b + 1);
        e(em, OP_I64_EXTEND_I32_U, 0);
        e(em, OP_I64_GT_U, 0);
        ebtv(em, OP_IF);
        emit_panic(em, "slice out of bounds");
        e(em, OP_END, 0);
        e(em, OP_LOCAL_GET, lo_w);
        e(em, OP_I32_WRAP_I64, 0);
        e(em, OP_LOCAL_SET, lo);
        e(em, OP_LOCAL_GET, hi_w);
        e(em, OP_I32_WRAP_I64, 0);
        e(em, OP_LOCAL_SET, hi);
    } else {
    if (n->u.range.lo) {
        emit_expr(em, n->u.range.lo);
        if (ls && ls->ty) {
            if (lane_of(ls->ty) == VT_F64) e(em, OP_I32_TRUNC_SAT_F64, 0);
            else if (lane_of(ls->ty) == VT_F32) e(em, OP_I32_TRUNC_SAT_F32, 0);
        }
        e(em, OP_LOCAL_SET, lo);
    } else {
        e(em, OP_I32_CONST, 0);
        e(em, OP_LOCAL_SET, lo);
    }
    if (n->u.range.hi) {
        emit_expr(em, n->u.range.hi);
        if (hs && hs->ty) {
            if (lane_of(hs->ty) == VT_F64) e(em, OP_I32_TRUNC_SAT_F64, 0);
            else if (lane_of(hs->ty) == VT_F32) e(em, OP_I32_TRUNC_SAT_F32, 0);
        }
        e(em, OP_LOCAL_SET, hi);
    } else {
        e(em, OP_LOCAL_GET, b + 1);
        e(em, OP_LOCAL_SET, hi);
    }
    // 0 <= lo <= hi <= len, else the panic (two void ifs)
    e(em, OP_LOCAL_GET, hi);
    e(em, OP_LOCAL_GET, lo);
    e(em, OP_I32_LT_U, 0);
    ebtv(em, OP_IF);
    emit_panic(em, "slice out of bounds");
    e(em, OP_END, 0);
    e(em, OP_LOCAL_GET, hi);
    e(em, OP_LOCAL_GET, b + 1);
    e(em, OP_I32_GT_U, 0);
    ebtv(em, OP_IF);
    emit_panic(em, "slice out of bounds");
    e(em, OP_END, 0);
    }
    // slice_copy(src, lo*sz, hi*sz) -> data; the pair's len = hi-lo
    e(em, OP_LOCAL_GET, b);
    e(em, OP_LOCAL_GET, lo);
    if (sz > 1) emit_elem_scale(em, sz);
    e(em, OP_LOCAL_GET, hi);
    if (sz > 1) emit_elem_scale(em, sz);
    e(em, OP_CALL, k_ids.slice_copy);
    {
        // managed elements: each copied cell owns its own +1 —
        // retain per element into the fresh block, and stamp the
        // family walker. Enum rows are borrows (0.1.0): no retain,
        // no walker — the fresh cells just share the payload. The
        // inline-aggregate conversion joins: a managed tuple/array
        // cell's +1s ride the memory walk at the row stride
        Ty *el2 = st && st->kind == TY_SLICE ? st->u.elem : NULL;
        bool agg2 = el2 && ty_agg_managed(em, el2);
        // the S1.3 enum root: a managed-payload enum kind joins the
        // copy seat — the fresh block stamps and every copied cell
        // retains tag-dispatched (the copy-aliasing hole the json
        // flight corrupted through: an unstamped, unretained copy
        // left the source's walker releasing payloads the copy
        // still referenced)
        bool enum2 = el2 && el2->kind == TY_APP && enum_decl_of(em, el2)
                     && ty_is_managed_enum(em, el2);
        if (el2 && (ty_is_rc(em, el2) || agg2 || enum2)) {
            u32 d2 = new_slot(em, ty_new(TY_I32));
            e(em, OP_LOCAL_SET, d2);
            emit_stamp_slice_walker(em, d2, el2);
            u32 k2 = new_slot(em, ty_new(TY_I32));
            e(em, OP_I32_CONST, 0);
            e(em, OP_LOCAL_SET, k2);
            ebtv(em, OP_BLOCK);
            frame_open(em, 0, SYM_NONE);
            ebtv(em, OP_LOOP);
            frame_open(em, 1, SYM_NONE);
            e(em, OP_LOCAL_GET, k2);
            e(em, OP_LOCAL_GET, hi);
            e(em, OP_LOCAL_GET, lo);
            e(em, OP_I32_SUB, 0);
            e(em, OP_I32_GE_U, 0);
            e(em, OP_BR_IF, 1);
            {
                e(em, OP_LOCAL_GET, d2);
                e(em, OP_LOCAL_GET, k2);
                if (agg2) {
                    // the cell address at the row stride; the walk
                    // loads the row's managed lanes and retains
                    emit_elem_scale(em, sz);
                    e(em, OP_I32_ADD, 0);
                    emit_agg_ref_walk_mem(em, el2, 0, true);
                } else if (enum2) {
                    // the enum cell address; the tag-dispatched
                    // walk retains the live variant's payload lanes
                    emit_elem_scale(em, sz);
                    e(em, OP_I32_ADD, 0);
                    emit_enum_ref_walk_mem(em, el2, true);
                } else {
                    e(em, OP_I32_CONST, 2);
                    e(em, OP_I32_SHL, 0);
                    e(em, OP_I32_ADD, 0);
                    e(em, OP_I32_LOAD, 0);
                    // a []Shared element's copy keeps atomically (§27-1)
                    e(em, OP_CALL, k_keep_of(el2));
                    e(em, OP_DROP, 0);
                }
            }
            e(em, OP_LOCAL_GET, k2);
            e(em, OP_I32_CONST, 1);
            e(em, OP_I32_ADD, 0);
            e(em, OP_LOCAL_SET, k2);
            e(em, OP_BR, 0);
            e(em, OP_END, 0);
            frame_close(em);
            e(em, OP_END, 0);
            frame_close(em);
            e(em, OP_LOCAL_GET, d2);
        }
    }
    e(em, OP_LOCAL_GET, hi);
    e(em, OP_LOCAL_GET, lo);
    e(em, OP_I32_SUB, 0);
    emit_value_release(em, st, b);
}

// make([]T, n) zeroed / make([]T, n, fill) shared. The zeroed form
// requires a zero-safe element (the checker); the fill form shares
// the value into every slot (managed fills ride B7.5's walkers).
void emit_make(Em *em, Node *n) {
    Ty *el = n->u.make.elem;
    emit_expr(em, n->u.make.count);
    u32 cnt = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, cnt);
    // §20 + §7 (N1.0 slice 11b): the i32 lane checks its sign — a
    // negative count is the defined panic; the usize lane cannot
    // name one, and a comptime-known negative still panics here
    // (the 1/0 law: never a compile refusal)
    Ty *mct = sem_of(n->u.make.count) ? sem_of(n->u.make.count)->ty : NULL;
    if (mct && mct->kind == TY_I32) {
        e(em, OP_LOCAL_GET, cnt);
        e(em, OP_I32_CONST, 0);
        e(em, OP_I32_LT_S, 0);
        ebtv(em, OP_IF);
        emit_panic(em, "make count negative");
        e(em, OP_END, 0);
    }
    // buf_alloc takes BYTES: the count scales by the element width
    // (k.buf_alloc(len, cap) stamps a byte block; passing the raw
    // count under-allocates 4x/8x for wide elements and the fill
    // loop scribbles past the block)
    u32 sz = elem_width(em, el);
    u32 bytes = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_GET, cnt);
    e(em, OP_I32_CONST, sz);
    e(em, OP_I32_MUL, 0);
    e(em, OP_LOCAL_SET, bytes);
    if (!n->u.make.fill) {
        e(em, OP_LOCAL_GET, bytes);
        e(em, OP_LOCAL_GET, bytes);
        e(em, OP_CALL, k_ids.buf_alloc);
        e(em, OP_LOCAL_GET, cnt);
        return;
    }
    e(em, OP_LOCAL_GET, bytes);
    e(em, OP_LOCAL_GET, bytes);
    e(em, OP_CALL, k_ids.buf_alloc);
    u32 d = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, d);
    emit_stamp_slice_walker(em, d, el);
    emit_expr(em, n->u.make.fill);
    u32 v = new_slots_for(em, el);
    emit_store_local(em, v, el);
    u32 ln;
    ValType *ls = lanes_of_ty(em, el, &ln);
    // loop i in 0..cnt: store v at d + i*sz
    u32 i = new_slot(em, ty_new(TY_I32));
    e(em, OP_I32_CONST, 0);
    e(em, OP_LOCAL_SET, i);
    ebtv(em, OP_BLOCK);   // $done
    frame_open(em, 0, SYM_NONE);
    ebtv(em, OP_LOOP);
    frame_open(em, 1, SYM_NONE);
    e(em, OP_LOCAL_GET, i);
    e(em, OP_LOCAL_GET, cnt);
    e(em, OP_I32_GE_U, 0);
    e(em, OP_BR_IF, 1);
    // the cell: multi-slot elements (string/slice pairs, fn pairs,
    // enum rows) store lane by lane at the computed address;
    // scalars take one elem_store
    if (ln > 1) {
        u32 bo = 0;
        for (u32 j = 0; j < ln; j++) {
            emit_elem_addr(em, d, i, sz);
            if (bo) {
                e(em, OP_I32_CONST, bo);
                e(em, OP_I32_ADD, 0);
            }
            e(em, OP_LOCAL_GET, v + j);
            switch (ls[j]) {
            case VT_I64: e(em, OP_I64_STORE, 0); break;
            case VT_F64: e(em, OP_F64_STORE, 0); break;
            case VT_F32: e(em, OP_F32_STORE, 0); break;
            default: e(em, OP_I32_STORE, 0); break;
            }
            bo += (u32)emit_lane_bytes(ls[j]);
        }
    } else if (ln == 1) {
        emit_elem_addr(em, d, i, sz);
        e(em, OP_LOCAL_GET, v);
        e(em, elem_store(el), 0);
    }
    // ln == 0 (a `[]()` fill) writes NO cell: the address + store
    // would push an address nothing consumes (the session-154
    // validate find, the make twin of the element-store guards)
    // the fill's +1 covers cell 0; every further cell owns its own
    // (a shared value, per-cell release at death) — kind-aware:
    // struct refs retain the base, buffers sretain the data ptr,
    // fn values retain the box (slot 1), weak wretains. The S1.3
    // conversion: managed-payload enum rows take the tag-dispatched
    // retain per further cell (one fill +1 cannot serve N cells —
    // the copies-alias hole the conversion exists to close)
    if (ty_is_rc(em, el) || ty_is_buf(el) || el->kind == TY_WEAK
        || ty_is_managed_enum(em, el) || ty_agg_managed(em, el)) {
        e(em, OP_LOCAL_GET, i);
        e(em, OP_I32_CONST, 0);
        e(em, OP_I32_GT_U, 0);
        ebtv(em, OP_IF);
        if (el->kind == TY_WEAK) {
            e(em, OP_LOCAL_GET, v);
            e(em, OP_CALL, k_ids.wretain);
            e(em, OP_DROP, 0);
        } else if (ty_is_buf(el)) {
            e(em, OP_LOCAL_GET, v);
            e(em, OP_CALL, k_ids.sretain);
            e(em, OP_DROP, 0);
        } else if (el->kind == TY_FN) {
            e(em, OP_LOCAL_GET, v + 1);
            e(em, OP_CALL, k_ids.retain);
            e(em, OP_DROP, 0);
        } else if (ty_is_managed_enum(em, el)) {
            emit_enum_ref_walk(em, el, v, true);
        } else if (ty_agg_managed(em, el)) {
            // the inline-aggregate conversion: the fill row's walk
            // retains every managed element (the parked fill row)
            emit_agg_ref_walk(em, el, v, true);
        } else {
            e(em, OP_LOCAL_GET, v);
            // a []Shared cell's element rides the atomic keep (§27-1)
            e(em, OP_CALL, k_keep_of(el));
            e(em, OP_DROP, 0);
        }
        e(em, OP_END, 0);
    }
    e(em, OP_LOCAL_GET, i);
    e(em, OP_I32_CONST, 1);
    e(em, OP_I32_ADD, 0);
    e(em, OP_LOCAL_SET, i);
    e(em, OP_BR, 0);
    e(em, OP_END, 0);
    frame_close(em);
    e(em, OP_END, 0);
    frame_close(em);
    e(em, OP_LOCAL_GET, d);
    e(em, OP_LOCAL_GET, cnt);
}

// [a, b, c] — a fresh counted block (managed element literals ride
// B7.5: each slot needs its own +1)
void emit_slice_lit(Em *em, Node *n) {
    Sem *ss = sem_of(n);
    Ty *res = ss ? ss->ty : NULL;
    Ty *el = res ? res->u.elem : NULL;
    u32 cnt = (u32)ALEN(n->u.elems);
    u32 sz = el ? elem_width(em, el) : 4;
    // THE NULL EMPTY SLICE (self's memory-wall law, carried home —
    // the 48-byte Vec buffer divergence's seat): a zero-length
    // literal owns no block. The (0, 0) pair rides two const lanes
    // and every boundary's zero guard owns the null ptr —
    // sretain/srelease test the pooltop bound first (a pool ptr
    // no-ops), a length-0 walk loops zero times, a length-0 span
    // never reads its base. No buf_alloc, no walker stamp: no
    // block exists to carry one, and the walker TABLE stays
    // prescan-driven (a program with no empty literal builds the
    // exact bytes it always did). Every Vec.default()/Map.default()
    // field stops paying a counted block per construction.
    if (cnt == 0) {
        e(em, OP_I32_CONST, 0);
        e(em, OP_I32_CONST, 0);
        return;
    }
    // byte-sized allocation (buf_alloc takes bytes, not elements)
    u32 nbytes = cnt * sz;
    e(em, OP_I32_CONST, nbytes);
    e(em, OP_I32_CONST, nbytes);
    e(em, OP_CALL, k_ids.buf_alloc);
    u32 d = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, d);
    emit_stamp_slice_walker(em, d, el);
    for (u32 k = 0; k < cnt; k++) {
        emit_expr(em, n->u.elems[k]);   // +1 moves into the cell
        u32 v = new_slots_for(em, el);
        emit_store_local(em, v, el);
        if (slots_of_ty(em, el) > 1) {
            emit_row_store(em, d, k * sz, v, el);
        } else {
            e(em, OP_LOCAL_GET, d);
            e(em, OP_I32_CONST, k * sz);
            e(em, OP_I32_ADD, 0);
            e(em, OP_LOCAL_GET, v);
            e(em, elem_store(el), 0);
        }
    }
    e(em, OP_LOCAL_GET, d);
    e(em, OP_I32_CONST, cnt);
}

// a.as_slice() — the array's dynamic view (W.0.2.3c): a heap
// slice COPY of the parked row. The row is a borrow, so EVERY
// managed cell retains (unlike make-with-fill, whose cell 0 rides
// the fill's own +1); enum-row elements are borrows (0.1.0) — no
// retains, the make law
void emit_as_slice(Em *em, Node *n) {
    Sem *rs = sem_of(n->u.method.recv);
    Ty *at = rs ? rs->ty : NULL;
    if (!at || at->kind != TY_ARRAY) {
        em->bad = true;
        return;
    }
    Ty *el = at->u.array.elem;
    u32 cnt = at->u.array.n;
    u32 sz = elem_width(em, el);
    u32 nbytes = cnt * sz;
    e(em, OP_I32_CONST, nbytes);
    e(em, OP_I32_CONST, nbytes);
    e(em, OP_CALL, k_ids.buf_alloc);
    u32 d = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, d);
    emit_stamp_slice_walker(em, d, el);
    emit_expr(em, n->u.method.recv);
    u32 ns;
    (void)lanes_of_ty(em, at, &ns);
    u32 base = new_slots_for(em, at);
    for (u32 k = ns; k > 0; k--) e(em, OP_LOCAL_SET, base + k - 1);
    u32 ln;
    ValType *els = lanes_of_ty(em, el, &ln);
    for (u32 i = 0; i < cnt; i++) {
        for (u32 j = 0; j < ln; j++) e(em, OP_LOCAL_GET, base + i * ln + j);
        u32 v = new_slots_for(em, el);
        emit_store_local(em, v, el);
        if (ln > 1) {
            u32 bo = 0;
            for (u32 j = 0; j < ln; j++) {
                e(em, OP_LOCAL_GET, d);
                e(em, OP_I32_CONST, i * sz + bo);
                e(em, OP_I32_ADD, 0);
                e(em, OP_LOCAL_GET, v + j);
                switch (els[j]) {
                case VT_I64: e(em, OP_I64_STORE, 0); break;
                case VT_F64: e(em, OP_F64_STORE, 0); break;
                case VT_F32: e(em, OP_F32_STORE, 0); break;
                default: e(em, OP_I32_STORE, 0); break;
                }
                bo += (u32)emit_lane_bytes(els[j]);
            }
        } else {
            e(em, OP_LOCAL_GET, d);
            e(em, OP_I32_CONST, i * sz);
            e(em, OP_I32_ADD, 0);
            e(em, OP_LOCAL_GET, v);
            e(em, elem_store(el), 0);
        }
        if (el->kind == TY_WEAK) {
            e(em, OP_LOCAL_GET, v);
            e(em, OP_CALL, k_ids.wretain);
            e(em, OP_DROP, 0);
        } else if (ty_is_buf(el)) {
            e(em, OP_LOCAL_GET, v);
            e(em, OP_CALL, k_ids.sretain);
            e(em, OP_DROP, 0);
        } else if (el->kind == TY_FN) {
            e(em, OP_LOCAL_GET, v + 1);
            e(em, OP_CALL, k_ids.retain);
            e(em, OP_DROP, 0);
        } else if (ty_is_rc(em, el)) {
            e(em, OP_LOCAL_GET, v);
            // a []Shared cell's element rides the atomic keep (§27-1)
            e(em, OP_CALL, k_keep_of(el));
            e(em, OP_DROP, 0);
        }
    }
    e(em, OP_LOCAL_GET, d);
    e(em, OP_I32_CONST, cnt);
}

// ---- equality and concatenation --------------------------------------------------------

// content ==/!= over (data,len) pairs — k.strequal
void emit_pair_eq(Em *em, Node *n, bool ne) {
    emit_expr(em, n->u.binary.l);
    emit_expr(em, n->u.binary.r);
    e(em, OP_CALL, k_ids.strequal);
    if (ne) e(em, OP_I32_EQZ, 0);
}

// Collect a left-spine + chain's leaf pieces (a + b + c flattens to
// [a, b, c]); non-ADD leaves ride as pieces themselves.
static void collect_cat_pieces(Node *n, Node **out, u32 *cnt) {
    if (n->kind == ND_BINARY && n->u.binary.op == OP_ADD
        && ty_is_buf(sem_of(n->u.binary.l)->ty)) {
        collect_cat_pieces(n->u.binary.l, out, cnt);
        out[(*cnt)++] = n->u.binary.r;
    } else {
        out[(*cnt)++] = n;
    }
}

// s + t (+ u + ...): the left spine flattens at emission — one
// allocation with half-again headroom, then one fill per piece; an
// all-literal chain folds into the pool at compile time. Every
// piece's +1 releases after its bytes land in the block.
void emit_concat(Em *em, Node *n) {
    Node *pieces[64];
    u32 np = 0;
    collect_cat_pieces(n, pieces, &np);
    if (np > 64) np = 64;   // chains beyond 64 split at the parser's tree anyway
    // all-literal chains fold into the pool
    bool all_lit = np > 1;
    usize total_lit = 0;
    for (u32 i = 0; i < np && all_lit; i++) {
        if (pieces[i]->kind != ND_STRING) all_lit = false;
        else total_lit += pieces[i]->u.lit.slen;
    }
    if (all_lit) {
        char *joined = arena_alloc(g_ar, total_lit ? total_lit : 1, 8);
        usize off = 0;
        for (u32 i = 0; i < np; i++) {
            memcpy(joined + off, pieces[i]->u.lit.sval,
                   pieces[i]->u.lit.slen);
            off += pieces[i]->u.lit.slen;
        }
        e(em, OP_I32_CONST, POOL_BASE + pool_add(em, joined, total_lit));
        e(em, OP_I32_CONST, (u64)total_lit);
        return;
    }
    if (np == 2) {   // the pairwise shape through k.strcat2
        emit_expr(em, n->u.binary.l);
        u32 lp = new_slots_for(em, sem_of(n->u.binary.l)->ty);
        emit_store_local(em, lp, sem_of(n->u.binary.l)->ty);
        emit_expr(em, n->u.binary.r);
        u32 rp = new_slots_for(em, sem_of(n->u.binary.r)->ty);
        emit_store_local(em, rp, sem_of(n->u.binary.r)->ty);
        e(em, OP_LOCAL_GET, lp);
        e(em, OP_LOCAL_GET, lp + 1);
        e(em, OP_LOCAL_GET, rp);
        e(em, OP_LOCAL_GET, rp + 1);
        e(em, OP_CALL, k_ids.strcat2);
        // the result parks in its OWN slot: strcat2 borrows both
        // pieces (each park still owns its +1), so releasing lp
        // after clobbering it with the result would free the result
        // and leak the lhs read — the counted-value law (B7.3)
        u32 resp = new_slot(em, ty_new(TY_I32));
        e(em, OP_LOCAL_SET, resp);
        e(em, OP_LOCAL_GET, rp);
        e(em, OP_CALL, k_ids.srelease);
        e(em, OP_LOCAL_GET, lp);
        e(em, OP_CALL, k_ids.srelease);
        e(em, OP_LOCAL_GET, resp);
        e(em, OP_LOCAL_GET, resp);
        e(em, OP_I32_CONST, 8);
        e(em, OP_I32_SUB, 0);
        e(em, OP_I32_LOAD, 0);
        return;
    }
    // N pieces: park every pair, total the lens, one block, fill each
    u32 *pb = NULL;   // pair bases
    for (u32 i = 0; i < np; i++) {
        emit_expr(em, pieces[i]);
        u32 b = new_slots_for(em, sem_of(pieces[i])->ty);
        emit_store_local(em, b, sem_of(pieces[i])->ty);
        APUSH(pb, b);
    }
    // total = sum of lens
    for (u32 i = 0; i < np; i++) {
        e(em, OP_LOCAL_GET, pb[i] + 1);
        if (i) e(em, OP_I32_ADD, 0);
    }
    // cap = total + total/2 + 1 (parked in fresh temps), then
    // buf_alloc(total, cap) — never reuse a piece's slots
    u32 tot = new_slot(em, ty_new(TY_I32));
    u32 cap = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, tot);
    e(em, OP_LOCAL_GET, tot);
    e(em, OP_I32_CONST, 2);
    e(em, OP_I32_DIV_S, 0);
    e(em, OP_LOCAL_GET, tot);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I32_CONST, 1);
    e(em, OP_I32_ADD, 0);
    e(em, OP_LOCAL_SET, cap);
    e(em, OP_LOCAL_GET, tot);
    e(em, OP_LOCAL_GET, cap);
    e(em, OP_CALL, k_ids.buf_alloc);
    u32 d = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, d);
    // fill each piece at a running offset; the offsets ride the
    // piece bases' slots (off_0 = 0)
    u32 run = new_slot(em, ty_new(TY_I32));
    e(em, OP_I32_CONST, 0);
    e(em, OP_LOCAL_SET, run);
    for (u32 i = 0; i < np; i++) {
        e(em, OP_LOCAL_GET, d);
        e(em, OP_LOCAL_GET, run);
        e(em, OP_LOCAL_GET, pb[i]);
        e(em, OP_LOCAL_GET, pb[i] + 1);
        e(em, OP_CALL, k_ids.buf_fill);
        e(em, OP_LOCAL_GET, run);
        e(em, OP_LOCAL_GET, pb[i] + 1);
        e(em, OP_I32_ADD, 0);
        e(em, OP_LOCAL_SET, run);
    }
    // every piece's +1 releases; the result pair = (d, total)
    for (u32 i = 0; i < np; i++) {
        e(em, OP_LOCAL_GET, pb[i]);
        e(em, OP_CALL, k_ids.srelease);
    }
    e(em, OP_LOCAL_GET, d);
    e(em, OP_LOCAL_GET, tot);
}

// The amortized append (spec §8, TODO B7.3): `s += e` and the
// single-tail `s = s + e`. k.append writes in place when the block is
// heap-resident, rc==1 (the counting law proves the binding's +1 the
// only reference), and the tail fits the slack; a fresh headroom
// block otherwise (the caller retires the old block only when the
// returned pointer differs). The tail's +1 releases after the copy.
void emit_append_stmt(Em *em, Local *loc, Node *tail) {
    u32 sp = slot_of(em, loc);   // the binding's [ptr, len] slots
    emit_expr(em, tail);
    u32 tp = new_slots_for(em, sem_of(tail)->ty);
    emit_store_local(em, tp, sem_of(tail)->ty);
    e(em, OP_LOCAL_GET, sp);
    e(em, OP_LOCAL_GET, sp + 1);
    e(em, OP_LOCAL_GET, tp);
    e(em, OP_LOCAL_GET, tp + 1);
    e(em, OP_CALL, k_ids.append);
    u32 np = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, np);
    // retire the replaced block (a differing pointer)
    e(em, OP_LOCAL_GET, np);
    e(em, OP_LOCAL_GET, sp);
    e(em, OP_I32_NE, 0);
    ebtv(em, OP_IF);
    frame_open(em, 2, SYM_NONE);
    e(em, OP_LOCAL_GET, sp);
    e(em, OP_CALL, k_ids.srelease);
    e(em, OP_END, 0);
    frame_close(em);
    // the new pair parks into the binding's slots
    e(em, OP_LOCAL_GET, np);
    e(em, OP_I32_CONST, 8);
    e(em, OP_I32_SUB, 0);
    e(em, OP_I32_LOAD, 0);
    e(em, OP_LOCAL_SET, sp + 1);
    e(em, OP_LOCAL_GET, np);
    e(em, OP_LOCAL_SET, sp);
    // the tail's +1 releases (the bytes were copied)
    e(em, OP_LOCAL_GET, tp);
    e(em, OP_CALL, k_ids.srelease);
}

// s[i] = v: bounds-checked element store (scalar elements this wave;
// managed elements ride B7.5's retain-per-slot law)
void emit_index_store(Em *em, Node *lhs, Node *rhs) {
    Sem *ss = sem_of(lhs->u.index.recv);
    Ty *st = ss ? ss->ty : NULL;
    if (st && st->kind == TY_ARRAY) {
        // W.0.2.3c: the binding's own slots take the lanes
        emit_array_ix_store(em, lhs, rhs);
        return;
    }
    Ty *el = st && st->kind == TY_SLICE ? st->u.elem : NULL;
    if (!el) {
        diag_err(lhs->span, "emit: string elements do not store");
        em->bad = true;
        return;
    }
    bool st_enum = (el->kind == TY_APP && enum_decl_of(em, el))
                || el->kind == TY_TUPLE    // W.0.2.3b: the row element
                || el->kind == TY_ARRAY;    // W.0.2.3c: the array cell
    u32 b = borrow_pair(em, lhs->u.index.recv);
    bool borrowed = b != NO_SLOT;
    if (!borrowed) b = park_pair(em, lhs->u.index.recv);
    u32 i = emit_idx_slot(em, lhs->u.index.idx, b + 1, true);
    emit_expr(em, rhs);
    u32 v = new_slots_for(em, el);
    emit_store_local(em, v, el);
    // THE ZERO-LANE ELEMENT (the session-154 validate find): a
    // `[]()` cell has no bytes to write, so the store below would
    // push an address and no value — wasm-validate's "values
    // remaining on stack". The element address, the width and the
    // store have nothing to do; the borrow still unpairs
    u32 eln0;
    (void)lanes_of_ty(em, el, &eln0);
    if (eln0 == 0) {
        if (!borrowed) emit_value_release(em, st, b);
        return;
    }
    if (st_enum) {
        // the row overwrite (the S1.3 conversion): the old cell's
        // payload +1s die through the tag-dispatched walk (loaded
        // from memory BEFORE the new row stores over it), the new
        // row's lanes move their owned +1s in
        u32 sz = elem_width(em, el);
        if (ty_is_managed_enum(em, el)) {
            emit_elem_addr(em, b, i, sz);
            emit_enum_ref_walk_mem(em, el, false);
        }
        // the inline-aggregate conversion: a tuple/array cell's
        // old row owns its managed elements' +1s — the
        // memory-flavor walk before the new lanes move in
        if (ty_agg_managed(em, el)) {
            emit_elem_addr(em, b, i, sz);
            emit_agg_ref_walk_mem(em, el, 0, false);
        }
        u32 ln;
        ValType *ls = lanes_of_ty(em, el, &ln);
        u32 bo = 0;
        for (u32 j = 0; j < ln; j++) {
            emit_elem_addr(em, b, i, sz);
            if (bo) {
                e(em, OP_I32_CONST, bo);
                e(em, OP_I32_ADD, 0);
            }
            e(em, OP_LOCAL_GET, v + j);
            switch (ls[j]) {
            case VT_I64: e(em, OP_I64_STORE, 0); break;
            case VT_F64: e(em, OP_F64_STORE, 0); break;
            case VT_F32: e(em, OP_F32_STORE, 0); break;
            default: e(em, OP_I32_STORE, 0); break;
            }
            bo += (u32)emit_lane_bytes(ls[j]);
        }
        if (!borrowed) emit_value_release(em, st, b);
        return;
    }
    if (ty_is_rc(em, el)) {
        // the overwrite law: the cell's old +1 dies, the new +1
        // moves in (a []Shared element's old +1 dies atomically)
        emit_elem_addr(em, b, i, 4);
        e(em, OP_I32_LOAD, 0);
        e(em, OP_CALL, k_drop_of(el));
    }
    emit_elem_addr(em, b, i, elem_width(em, el));
    e(em, OP_LOCAL_GET, v);
    e(em, elem_store(el), 0);
    if (!borrowed) emit_value_release(em, st, b);
}

// the plain-assign flow: the value already sits on the stack
void emit_index_store_target(Em *em, Node *lhs) {
    Sem *ss = sem_of(lhs->u.index.recv);
    Ty *st = ss ? ss->ty : NULL;
    if (st && st->kind == TY_ARRAY) {
        // W.0.2.3c: the plain-assign flow — the value parks first,
        // then the binding's slots take its lanes (the S1.3
        // conversion: a managed-payload enum element's old row
        // releases before the new lanes move in)
        Ty *ael = st->u.array.elem;
        u32 v = new_slots_for(em, ael);
        emit_store_local(em, v, ael);
        if (lhs->u.index.idx->kind != ND_INT
            || lhs->u.index.recv->kind != ND_PATH
            || ALEN(lhs->u.index.recv->u.path.segs) != 1
            || !ss->loc) {
            diag_err(lhs->span, "emit: array element store on a "
                     "non-local receiver");
            em->bad = true;
            return;
        }
        u32 k = (u32)lhs->u.index.idx->u.lit.ival;
        u32 eln;
        (void)lanes_of_ty(em, ael, &eln);
        u32 off = k * eln;   // slot index, never byte width
        u32 base = slot_of(em, ss->loc);
        if (ty_is_managed_enum(em, ael))
            emit_enum_ref_walk(em, ael, base + off, false);
        for (u32 j = 0; j < eln; j++) {
            e(em, OP_LOCAL_GET, v + j);
            e(em, OP_LOCAL_SET, base + off + j);
        }
        return;
    }
    Ty *el = st && st->kind == TY_SLICE ? st->u.elem : NULL;
    if (!el) {
        diag_err(lhs->span, "emit: string elements do not store");
        em->bad = true;
        return;
    }
    bool st_enum = (el->kind == TY_APP && enum_decl_of(em, el))
                || el->kind == TY_TUPLE    // W.0.2.3b: the row element
                || el->kind == TY_ARRAY;    // W.0.2.3c: the array cell
    u32 v = new_slots_for(em, el);
    emit_store_local(em, v, el);
    // THE ZERO-LANE ELEMENT (the session-154 validate find, the
    // plain-assign twin of the value-flow guard): a `[]()` cell
    // has no bytes, so the address + store below would push an
    // address with no value to consume it
    u32 eln_t;
    (void)lanes_of_ty(em, el, &eln_t);
    if (eln_t == 0) {
        return;
    }
    u32 b = borrow_pair(em, lhs->u.index.recv);
    bool borrowed = b != NO_SLOT;
    if (!borrowed) b = park_pair(em, lhs->u.index.recv);
    // W.R5 cut 6: a checker-proved constant window stores without
    // the check (the load path's own law)
    u32 i = emit_idx_slot(em, lhs->u.index.idx, b + 1, !lhs->no_bcheck);
    if (st_enum) {
        // the row overwrite (the S1.3 conversion): the old cell's
        // payload +1s die through the tag-dispatched walk (from
        // memory, before the new row's lanes store over it), the
        // new row's owned +1s move in
        u32 sz = elem_width(em, el);
        if (ty_is_managed_enum(em, el)) {
            emit_elem_addr(em, b, i, sz);
            emit_enum_ref_walk_mem(em, el, false);
        }
        // the inline-aggregate conversion: a tuple/array cell's
        // old row owns its managed elements' +1s — the
        // memory-flavor walk before the new lanes move in
        if (ty_agg_managed(em, el)) {
            emit_elem_addr(em, b, i, sz);
            emit_agg_ref_walk_mem(em, el, 0, false);
        }
        u32 ln;
        ValType *ls = lanes_of_ty(em, el, &ln);
        u32 bo = 0;
        for (u32 j = 0; j < ln; j++) {
            emit_elem_addr(em, b, i, sz);
            if (bo) {
                e(em, OP_I32_CONST, bo);
                e(em, OP_I32_ADD, 0);
            }
            e(em, OP_LOCAL_GET, v + j);
            switch (ls[j]) {
            case VT_I64: e(em, OP_I64_STORE, 0); break;
            case VT_F64: e(em, OP_F64_STORE, 0); break;
            case VT_F32: e(em, OP_F32_STORE, 0); break;
            default: e(em, OP_I32_STORE, 0); break;
            }
            bo += (u32)emit_lane_bytes(ls[j]);
        }
        if (!borrowed) emit_value_release(em, st, b);
        return;
    }
    if (ty_is_rc(em, el)) {
        emit_elem_addr(em, b, i, 4);
        e(em, OP_I32_LOAD, 0);
        // a []Shared element's old +1 dies atomically (§27-1)
        e(em, OP_CALL, k_drop_of(el));
    }
    if (el->kind == TY_WEAK) {
        // W.weak's third find, second half: a weak element's old
        // VIEW dies through wrelease (§1.4 — the field store's own
        // law, seated here for the element store; the skipped arm
        // parked the replaced view's wrc forever: the block ling-
        // ered wrc-pinned past its last rc, the reclaim gate's
        // own condition)
        emit_elem_addr(em, b, i, 4);
        e(em, OP_I32_LOAD, 0);
        e(em, OP_CALL, k_ids.wrelease);
    }
    if (slots_of_ty(em, el) > 1) {
        // a pair element (string/slice/fn): retire the old pair's +1
        // FIRST (it may be a shared fill value), then every lane
        // stores — a ptr-only store would leave the len lane at the
        // fill's value
        if (ty_is_buf(el)) {
            emit_elem_addr(em, b, i, elem_width(em, el));
            e(em, OP_I32_LOAD, 0);
            e(em, OP_CALL, k_ids.srelease);
        }
        u32 ln;
        ValType *ls = lanes_of_ty(em, el, &ln);
        u32 bo = 0;
        for (u32 j = 0; j < ln; j++) {
            emit_elem_addr(em, b, i, elem_width(em, el));
            if (bo) {
                e(em, OP_I32_CONST, bo);
                e(em, OP_I32_ADD, 0);
            }
            e(em, OP_LOCAL_GET, v + j);
            switch (ls[j]) {
            case VT_I64: e(em, OP_I64_STORE, 0); break;
            case VT_F64: e(em, OP_F64_STORE, 0); break;
            case VT_F32: e(em, OP_F32_STORE, 0); break;
            default: e(em, OP_I32_STORE, 0); break;
            }
            bo += (u32)emit_lane_bytes(ls[j]);
        }
        if (!borrowed) emit_value_release(em, st, b);
        return;
    }
    emit_elem_addr(em, b, i, elem_width(em, el));
    e(em, OP_LOCAL_GET, v);
    e(em, elem_store(el), 0);
    if (!borrowed) emit_value_release(em, st, b);
}

// ---- the format walk (F1.5) ---------------------------------------------------------
//
// printf/eprintf/format share one scan law (fmtdir.c): literal
// runs pool through sb_cat, every placeholder renders its value's
// text then applies the directive — space pads via k.sb_fill
// (runtime amounts, kernel-clamped), the zero flag via k.sb_zfill
// (sign first), bases via k.sprint_bits, float precision via
// k.sprint_f64_fix. Bare '{}' keeps the exact pre-F1.5 rendering.

// one sb_fill(sb, ' ', n) with n = f(width, L); negative amounts
// clamp inside the kernel
typedef enum { PAD_AFTER, PAD_BEFORE, PAD_CENTER_L, PAD_CENTER_R } PadSide;

static void emit_sb_fill(Em *em, u32 sb, PadSide side, u32 width, u32 L) {
    e(em, OP_LOCAL_GET, sb);
    e(em, OP_I32_CONST, ' ');
    switch (side) {
    case PAD_BEFORE:
    case PAD_AFTER:
        e(em, OP_I32_CONST, width);
        e(em, OP_LOCAL_GET, L);
        e(em, OP_I32_SUB, 0);
        break;
    case PAD_CENTER_L:
        e(em, OP_I32_CONST, width);
        e(em, OP_LOCAL_GET, L);
        e(em, OP_I32_SUB, 0);
        e(em, OP_I32_CONST, 1);
        e(em, OP_I32_SHR_S, 0);   // floor: negatives stay negative
        break;
    case PAD_CENTER_R: {
        u32 t = new_slot(em, ty_new(TY_I32));
        e(em, OP_I32_CONST, width);
        e(em, OP_LOCAL_GET, L);
        e(em, OP_I32_SUB, 0);
        e(em, OP_LOCAL_SET, t);
        e(em, OP_LOCAL_GET, t);
        e(em, OP_LOCAL_GET, t);
        e(em, OP_I32_CONST, 1);
        e(em, OP_I32_SHR_S, 0);
        e(em, OP_I32_SUB, 0);
        break;
    }
    }
    e(em, OP_CALL, k_ids.sb_fill);
    e(em, OP_LOCAL_SET, sb);
}

// the bool case: both branch lengths are compile-time — each arm
// carries its own constant pads around the pooled text (only the
// space alignment reaches here; '0'/base/precision are the
// checker's refusals)
static void emit_bool_hole(Em *em, Node *arg, const FmtDir *d, u32 sb) {
    char align = d->align ? d->align : '<';
    for (int t = 0; t < 2; t++) {   // 0 = true, 1 = false
        const char *txt = t ? "false" : "true";
        u32 tl = t ? 5 : 4;
        if (t == 0) {
            emit_expr(em, arg);
            ebtv(em, OP_IF);
            frame_open(em, 2, SYM_NONE);
        } else {
            e(em, OP_ELSE, 0);
        }
        u32 pad = d->width > tl ? d->width - tl : 0;
        u32 pl = pad / 2, pr = pad - pl;
        if (pad && (align == '>' || (align == '^' && pl))) {
            e(em, OP_LOCAL_GET, sb);
            e(em, OP_I32_CONST, ' ');
            e(em, OP_I32_CONST, align == '^' ? (u64)pl : (u64)pad);
            e(em, OP_CALL, k_ids.sb_fill);
            e(em, OP_LOCAL_SET, sb);
        }
        e(em, OP_LOCAL_GET, sb);
        e(em, OP_I32_CONST, POOL_BASE + pool_add(em, txt, tl));
        e(em, OP_I32_CONST, tl);
        e(em, OP_CALL, k_ids.sb_cat);
        e(em, OP_LOCAL_SET, sb);
        if (pad && (align == '<' || (align == '^' && pr))) {
            e(em, OP_LOCAL_GET, sb);
            e(em, OP_I32_CONST, ' ');
            e(em, OP_I32_CONST, align == '^' ? (u64)pr : (u64)pad);
            e(em, OP_CALL, k_ids.sb_fill);
            e(em, OP_LOCAL_SET, sb);
        }
        if (t == 1) {
            e(em, OP_END, 0);
            frame_close(em);
        }
    }
}

// one placeholder: render the value's text, then pad/cat per the
// directive (the checker guarantees the type agreements)
static void emit_fmt_hole(Em *em, Node *arg, const FmtDir *d, u32 sb);

// W.0.2.3b: render a value PARKED at slots a0+j0.. into the builder
// `sub` — the tuple rendering's per-element walk (scalars sprint,
// strings cat bare, Show impls call to_str on a retained receiver,
// nested tuples recurse; the parked lanes are a borrow, so the only
// +1s are the ones the renders themselves create and release)
static void emit_show_parked(Em *em, Ty *st, u32 a0, ValType *lanes,
                             u32 j0, u32 sub, bool dbg) {
    if (!st) { em->bad = true; return; }
    if (st->kind == TY_STRING) {
        e(em, OP_LOCAL_GET, sub);
        e(em, OP_LOCAL_GET, a0 + j0);
        emit_lane_conv(em, lanes[j0], VT_I32);
        e(em, OP_LOCAL_GET, a0 + j0 + 1);
        emit_lane_conv(em, lanes[j0 + 1], VT_I32);
        e(em, OP_CALL, k_ids.sb_cat);
        e(em, OP_LOCAL_SET, sub);
        return;
    }
    if (st->kind == TY_BOOL) {
        e(em, OP_LOCAL_GET, a0 + j0);
        ebtv(em, OP_IF);
        frame_open(em, 2, SYM_NONE);
        e(em, OP_LOCAL_GET, sub);
        e(em, OP_I32_CONST, POOL_BASE + pool_add(em, "true", 4));
        e(em, OP_I32_CONST, 4);
        e(em, OP_CALL, k_ids.sb_cat);
        e(em, OP_LOCAL_SET, sub);
        e(em, OP_ELSE, 0);
        e(em, OP_LOCAL_GET, sub);
        e(em, OP_I32_CONST, POOL_BASE + pool_add(em, "false", 5));
        e(em, OP_I32_CONST, 5);
        e(em, OP_CALL, k_ids.sb_cat);
        e(em, OP_LOCAL_SET, sub);
        e(em, OP_END, 0);
        frame_close(em);
        return;
    }
    if (st->kind == TY_ARRAY) {
        // W.0.2.3c: the slice-literal rendering law — '[e0, e1, …]'
        static const char aopen_[2] = "[";
        static const char asep_[3] = ", ";
        static const char aclose_[2] = "]";
        e(em, OP_LOCAL_GET, sub);
        e(em, OP_I32_CONST, POOL_BASE + pool_add(em, aopen_, 1));
        e(em, OP_I32_CONST, 1);
        e(em, OP_CALL, k_ids.sb_cat);
        e(em, OP_LOCAL_SET, sub);
        u32 aln;
        (void)lanes_of_ty(em, st->u.array.elem, &aln);
        for (u32 i = 0; i < st->u.array.n; i++) {
            if (i) {
                e(em, OP_LOCAL_GET, sub);
                e(em, OP_I32_CONST, POOL_BASE + pool_add(em, asep_, 2));
                e(em, OP_I32_CONST, 2);
                e(em, OP_CALL, k_ids.sb_cat);
                e(em, OP_LOCAL_SET, sub);
            }
            emit_show_parked(em, st->u.array.elem, a0, lanes,
                             j0 + i * aln, sub, dbg);
        }
        e(em, OP_LOCAL_GET, sub);
        e(em, OP_I32_CONST, POOL_BASE + pool_add(em, aclose_, 1));
        e(em, OP_I32_CONST, 1);
        e(em, OP_CALL, k_ids.sb_cat);
        e(em, OP_LOCAL_SET, sub);
        return;
    }
    if (st->kind == TY_TUPLE) {
        static const char open_[2] = "(";
        static const char sep_[3] = ", ";
        static const char close_[2] = ")";
        e(em, OP_LOCAL_GET, sub);
        e(em, OP_I32_CONST, POOL_BASE + pool_add(em, open_, 1));
        e(em, OP_I32_CONST, 1);
        e(em, OP_CALL, k_ids.sb_cat);
        e(em, OP_LOCAL_SET, sub);
        u32 j = 0;
        for (usize i = 0; i < ALEN(st->u.tuple.elems); i++) {
            Ty *et = st->u.tuple.elems[i];
            u32 ln;
            (void)lanes_of_ty(em, et, &ln);
            if (i) {
                e(em, OP_LOCAL_GET, sub);
                e(em, OP_I32_CONST, POOL_BASE + pool_add(em, sep_, 2));
                e(em, OP_I32_CONST, 2);
                e(em, OP_CALL, k_ids.sb_cat);
                e(em, OP_LOCAL_SET, sub);
            }
            emit_show_parked(em, et, a0, lanes, j0 + j, sub, dbg);
            j += ln;
        }
        // the 1-tuple closes with ',)' — the trailing comma is the
        // only distinguishing syntax (formatting §5.1b)
        if (ALEN(st->u.tuple.elems) == 1) {
            e(em, OP_LOCAL_GET, sub);
            e(em, OP_I32_CONST, POOL_BASE + pool_add(em, ",", 1));
            e(em, OP_I32_CONST, 1);
            e(em, OP_CALL, k_ids.sb_cat);
            e(em, OP_LOCAL_SET, sub);
        }
        e(em, OP_LOCAL_GET, sub);
        e(em, OP_I32_CONST, POOL_BASE + pool_add(em, close_, 1));
        e(em, OP_I32_CONST, 1);
        e(em, OP_CALL, k_ids.sb_cat);
        e(em, OP_LOCAL_SET, sub);
        return;
    }
    if (st->kind == TY_APP) {
        // an impl's printing method over the parked value: struct-ref
        // receivers retain for the call (the row is a borrow), enum
        // receivers push their row; the result pair releases after.
        // The lane picks the trait (§16/§16.1): {} consults Show's
        // to_str, {:?} Debug's debug — Option/Result ride the
        // prelude's own slotwise impls here
        Node *ts = ck_impl_method(g_ck, dbg ? "Debug" : "Show", st,
                                  em->cur_mod, dbg ? "debug" : "to_str");
        if (!ts) {
            em->bad = true;
            return;
        }
        void *idx = map_get(em->fn_idx, ptr_key(ts));
        if (!idx) {
            em->bad = true;
            return;
        }
        u32 ln;
        (void)lanes_of_ty(em, st, &ln);
        for (u32 k = 0; k < ln; k++)
            e(em, OP_LOCAL_GET, a0 + j0 + k);
        if (ty_is_rc(em, st)) e(em, OP_CALL, k_keep_of(st));
        e(em, OP_CALL, (u32)(uintptr_t)idx);
        u32 P = new_slot(em, ty_new(TY_I32));
        u32 L = new_slot(em, ty_new(TY_I32));
        e(em, OP_LOCAL_SET, L);
        e(em, OP_LOCAL_SET, P);
        e(em, OP_LOCAL_GET, sub);
        e(em, OP_LOCAL_GET, P);
        e(em, OP_LOCAL_GET, L);
        e(em, OP_CALL, k_ids.sb_cat);
        e(em, OP_LOCAL_SET, sub);
        e(em, OP_LOCAL_GET, P);
        e(em, OP_CALL, k_ids.srelease);
        return;
    }
    // scalars: the sprint family into (P, L), then cat
    {
        u32 P = new_slot(em, ty_new(TY_I32));
        u32 L = new_slot(em, ty_new(TY_I32));
        bool sig = st->kind == TY_I8 || st->kind == TY_I16
                   || st->kind == TY_I32 || st->kind == TY_I64;
        e(em, OP_I32_CONST, 0);
        e(em, OP_LOCAL_GET, a0 + j0);
        emit_lane_conv(em, lanes[j0], lane_of(st));
        if (st->kind == TY_F64) {
            e(em, OP_CALL, k_ids.sprint_f64);
        } else if (st->kind == TY_F32) {
            e(em, OP_F64_PROMOTE_F32, 0);
            e(em, OP_CALL, k_ids.sprint_f64);
        } else if (st->kind == TY_I64 || st->kind == TY_U64) {
            e(em, OP_CALL, sig ? k_ids.sprint_i64 : k_ids.sprint_u64);
        } else {
            if (sig) e(em, OP_I64_EXTEND_I32_S, 0);
            else e(em, OP_I64_EXTEND_I32_U, 0);
            e(em, OP_CALL, sig ? k_ids.sprint_i64 : k_ids.sprint_u64);
        }
        e(em, OP_LOCAL_SET, L);
        e(em, OP_LOCAL_SET, P);
        e(em, OP_LOCAL_GET, sub);
        e(em, OP_LOCAL_GET, P);
        e(em, OP_LOCAL_GET, L);
        e(em, OP_CALL, k_ids.sb_cat);
        e(em, OP_LOCAL_SET, sub);
    }
}

static void emit_fmt_hole(Em *em, Node *arg, const FmtDir *d, u32 sb) {
    Sem *as = sem_of(arg);
    Ty *at = as ? as->ty : NULL;
    int kind = at ? (int)at->kind : TY_ERR;
    bool intg = kind == TY_I8 || kind == TY_I16 || kind == TY_I32
                || kind == TY_I64 || kind == TY_U8 || kind == TY_U16
                || kind == TY_U32 || kind == TY_U64 || kind == TY_USIZE;
    bool num = intg || kind == TY_F32 || kind == TY_F64;
    char align = d->align ? d->align : (num ? '>' : '<');

    if (kind == TY_BOOL) {
        emit_bool_hole(em, arg, d, sb);
        return;
    }

    // render the value's text into (P, L)
    u32 P = new_slot(em, ty_new(TY_I32));
    u32 L = new_slot(em, ty_new(TY_I32));
    bool pair_owned = false;   // string/Show: the pair holds a +1
    if (intg && d->base) {
        static const struct { char ch; u32 base; bool upper; } bases[] = {
            { 'x', 16, false }, { 'X', 16, true },
            { 'o', 8, false },  { 'b', 2, false },
        };
        u32 bsel = 0;
        for (u32 i = 0; i < 4; i++)
            if (bases[i].ch == d->base_ch) bsel = i;
        u32 bits = (kind == TY_I8 || kind == TY_U8) ? 8
                 : (kind == TY_I16 || kind == TY_U16) ? 16
                 : (kind == TY_I64 || kind == TY_U64) ? 64 : 32;
        emit_expr(em, arg);
        if (kind != TY_I64 && kind != TY_U64)
            e(em, OP_I64_EXTEND_I32_U, 0);   // the kernel mask normalizes
        e(em, OP_I32_CONST, bits);
        e(em, OP_I32_CONST, bases[bsel].base);
        e(em, OP_I32_CONST, bases[bsel].upper ? 1 : 0);
        e(em, OP_CALL, k_ids.sprint_bits);
        e(em, OP_LOCAL_SET, L);
        e(em, OP_LOCAL_SET, P);
    } else if (intg) {
        bool sig = kind == TY_I8 || kind == TY_I16 || kind == TY_I32
                   || kind == TY_I64;
        e(em, OP_I32_CONST, 0);   // the sprint family's unused fd lane
        emit_expr(em, arg);
        if (kind == TY_I64 || kind == TY_U64) {
            /* already i64 */
        } else if (sig) {
            e(em, OP_I64_EXTEND_I32_S, 0);
        } else {
            e(em, OP_I64_EXTEND_I32_U, 0);
        }
        e(em, OP_CALL, sig ? k_ids.sprint_i64 : k_ids.sprint_u64);
        e(em, OP_LOCAL_SET, L);
        e(em, OP_LOCAL_SET, P);
    } else if (kind == TY_F64 || kind == TY_F32) {
        if (d->has_prec) {
            emit_expr(em, arg);
            if (kind == TY_F32) e(em, OP_F64_PROMOTE_F32, 0);
            e(em, OP_I32_CONST, d->prec);
            e(em, OP_CALL, k_ids.sprint_f64_fix);
        } else {
            e(em, OP_I32_CONST, 0);   // the fd lane precedes the value
            emit_expr(em, arg);
            if (kind == TY_F32) e(em, OP_F64_PROMOTE_F32, 0);
            e(em, OP_CALL, k_ids.sprint_f64);
        }
        e(em, OP_LOCAL_SET, L);
        e(em, OP_LOCAL_SET, P);
    } else if (kind == TY_STRING) {
        emit_expr(em, arg);
        e(em, OP_LOCAL_SET, L);
        e(em, OP_LOCAL_SET, P);
        pair_owned = true;
    } else if (kind == TY_TUPLE) {
        // W.0.2.3b: the builtin '{}' rendering — a nested builder
        // collects '(' elem (', ' elem)* ')', then the generic tail
        // pads/cats it as one text and releases the block
        u32 ns;
        ValType *ls = lanes_of_ty(em, at, &ns);
        emit_expr(em, arg);
        u32 b = new_slots_for(em, at);
        for (u32 k = ns; k > 0; k--) e(em, OP_LOCAL_SET, b + k - 1);
        e(em, OP_I32_CONST, 0);
        e(em, OP_I32_CONST, 16);
        e(em, OP_CALL, k_ids.buf_alloc);
        u32 sub = new_slot(em, ty_new(TY_I32));
        e(em, OP_LOCAL_SET, sub);
        emit_show_parked(em, at, b, ls, 0, sub, d->debug);
        e(em, OP_LOCAL_GET, sub);
        e(em, OP_LOCAL_GET, sub);
        e(em, OP_I32_CONST, 8);
        e(em, OP_I32_SUB, 0);
        e(em, OP_I32_LOAD, 0);
        e(em, OP_LOCAL_SET, L);
        e(em, OP_LOCAL_SET, P);
        pair_owned = true;
    } else if (kind == TY_ARRAY) {
        // W.0.2.3c: the slice-literal rendering law — a nested
        // builder collects '[e0, e1, …]' (§5.1c)
        u32 ns;
        ValType *ls = lanes_of_ty(em, at, &ns);
        emit_expr(em, arg);
        u32 b = new_slots_for(em, at);
        for (u32 k = ns; k > 0; k--) e(em, OP_LOCAL_SET, b + k - 1);
        e(em, OP_I32_CONST, 0);
        e(em, OP_I32_CONST, 16);
        e(em, OP_CALL, k_ids.buf_alloc);
        u32 sub = new_slot(em, ty_new(TY_I32));
        e(em, OP_LOCAL_SET, sub);
        emit_show_parked(em, at, b, ls, 0, sub, d->debug);
        e(em, OP_LOCAL_GET, sub);
        e(em, OP_LOCAL_GET, sub);
        e(em, OP_I32_CONST, 8);
        e(em, OP_I32_SUB, 0);
        e(em, OP_I32_LOAD, 0);
        e(em, OP_LOCAL_SET, L);
        e(em, OP_LOCAL_SET, P);
        pair_owned = true;
    } else if (kind == TY_APP) {
        // a visible impl routes through its printing method: Show's
        // to_str for {}, Debug's debug for {:?} (§16/§16.1)
        Node *ts = ck_impl_method(g_ck, d->debug ? "Debug" : "Show",
                                  at, em->cur_mod,
                                  d->debug ? "debug" : "to_str");
        if (!ts) {
            diag_err(arg->span, d->debug
                     ? "a '{:?}' argument must be debug-printable "
                       "(a text kind or a type with a Debug impl)"
                     : "a '{}' argument must be printable "
                       "(a text kind or a type with a Show impl)");
            em->bad = true;
            return;
        }
        void *idx = map_get(em->fn_idx, ptr_key(ts));
        if (!idx) {
            diag_err(arg->span, "emit: callee '%s' was not emitted",
                     fn_display_name(ts));
            em->bad = true;
            return;
        }
        emit_expr(em, arg);   // the receiver's +1
        e(em, OP_CALL, (u32)(uintptr_t)idx);
        e(em, OP_LOCAL_SET, L);
        e(em, OP_LOCAL_SET, P);
        pair_owned = true;
    } else {
        diag_err(arg->span, "a '{}' argument must be printable");
        em->bad = true;
        return;
    }

    if (d->zero) {
        // numbers only (checker's law): '-' first, then zeros, text
        e(em, OP_LOCAL_GET, sb);
        e(em, OP_LOCAL_GET, P);
        e(em, OP_LOCAL_GET, L);
        e(em, OP_I32_CONST, d->width);
        e(em, OP_CALL, k_ids.sb_zfill);
        e(em, OP_LOCAL_SET, sb);
    } else {
        if (d->width && align == '>')
            emit_sb_fill(em, sb, PAD_BEFORE, d->width, L);
        else if (d->width && align == '^')
            emit_sb_fill(em, sb, PAD_CENTER_L, d->width, L);
        e(em, OP_LOCAL_GET, sb);
        e(em, OP_LOCAL_GET, P);
        e(em, OP_LOCAL_GET, L);
        e(em, OP_CALL, k_ids.sb_cat);
        e(em, OP_LOCAL_SET, sb);
        if (d->width && align == '<')
            emit_sb_fill(em, sb, PAD_AFTER, d->width, L);
        else if (d->width && align == '^')
            emit_sb_fill(em, sb, PAD_CENTER_R, d->width, L);
    }
    if (pair_owned) {
        e(em, OP_LOCAL_GET, P);
        e(em, OP_CALL, k_ids.srelease);   // the arg's +1
    }
}

// the shared walk: scan the literal (checker-validated), emit the
// events in order — literal runs (escapes fold to one-byte runs)
// and one hole per placeholder
void emit_fmt_walk(Em *em, Node **args, usize nargs, u32 sb) {
    (void)nargs;
    Node *fmt = args[0];
    if (fmt->kind != ND_STRING) {
        diag_err(fmt->span, "emit: the format string must be a literal");
        em->bad = true;
        return;
    }
    FmtEv *evs = NULL;
    u32 nev = 0;
    const char *err = NULL;
    u32 errpos = 0;
    if (!fmt_scan(fmt->u.lit.sval, fmt->u.lit.slen, &evs, &nev,
                  &err, &errpos)) {
        diag_err(fmt->span, "emit: format string byte %u: %s", errpos, err);
        em->bad = true;
        return;
    }
    usize ai = 1;
    for (u32 k = 0; k < nev; k++) {
        if (!evs[k].is_hole) {
            if (!evs[k].len) continue;
            e(em, OP_LOCAL_GET, sb);
            e(em, OP_I32_CONST,
              POOL_BASE + pool_add(em, fmt->u.lit.sval + evs[k].pos,
                                   evs[k].len));
            e(em, OP_I32_CONST, evs[k].len);
            e(em, OP_CALL, k_ids.sb_cat);
            e(em, OP_LOCAL_SET, sb);
            continue;
        }
        if (ai >= nargs) {
            diag_err(fmt->span, "emit: placeholder/argument mismatch");
            em->bad = true;
            return;
        }
        emit_fmt_hole(em, args[ai++], &evs[k].dir, sb);
    }
}

// format(fmt, args...) -> string: the walk over a fresh builder;
// the value is (sb, len@sb-8) — one +1 held by the block
void emit_format(Em *em, Node *call) {
    Node **args = call->kind == ND_CALL ? call->u.call.args
                                        : call->u.method.args;
    usize nargs = call->kind == ND_CALL ? ALEN(call->u.call.args)
                                        : ALEN(call->u.method.args);
    // sb = buf_alloc(0, 64): a builder block with slack to start
    e(em, OP_I32_CONST, 0);
    e(em, OP_I32_CONST, 64);
    e(em, OP_CALL, k_ids.buf_alloc);
    u32 sb = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, sb);
    emit_fmt_walk(em, args, nargs, sb);
    // the value: (sb, len@sb-8)
    e(em, OP_LOCAL_GET, sb);
    e(em, OP_LOCAL_GET, sb);
    e(em, OP_I32_CONST, 8);
    e(em, OP_I32_SUB, 0);
    e(em, OP_I32_LOAD, 0);
}
