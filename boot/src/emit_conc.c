// emit_conc.c — the emitter's concurrency + intrinsics family
// (carved out of emit.c at the file-size law's approach, session
// 133): the W.R11 intrinsics table (the size/align consults, the
// simd/atomic primitives, thread_spawn/thread_join), the Atomic
// slot's method family (emit_atomic), and the Shared cell's
// (emit_shared) — one architectural seam (W.0.2.3h's concurrent
// surface + the intrinsics it shares the size consults with), a
// pure move: every byte of emitter logic unchanged, the fns the
// remaining emit.c calls now declared in emit_i.h
// (emit_intrinsic, emit_atomic, emit_shared).
#if !defined(__APPLE__)
#define _DEFAULT_SOURCE
#endif


#include "emit.h"
#include "emit_i.h"

#include "diag.h"

// ---- W.R11: the intrinsics table --------------------------------------------------------
//
// Fixed instruction sequences; the SELF side mirrors them byte for
// byte (the differential floor judges). size_of/align_of still
// evaluate their operand (side effects are real) and drop it.

static u32 ty_align_bytes(Ty *t) {
    switch (t->kind) {
    case TY_U8: case TY_BOOL: return 1;
    case TY_I8: return 1;
    case TY_I16: case TY_U16: return 2;
    case TY_I64: case TY_U64: case TY_F64: return 8;
    default: return 4;   // i32-class, pairs, ptr
    }
}

static u32 ty_size_bytes(Em *em, Ty *t);

static u32 struct_size_bytes(Em *em, Ty *t) {
    // the annotation stamp first — a wrong decl here is a wrong
    // SIZE (the order-pick hazard law)
    Node *d = t->u.app.decl;
    if (!d) {
        TypeSym *ts = ck_lookup_type_emit(g_ck, em->cur_mod, t->u.app.name);
        d = ts ? ts->decl : NULL;
    }
    if (!d || d->kind != ND_STRUCT) return 8;
    Layout *L = layout_of(em, d, NULL, t);
    return L ? L->size : 8;
}

static u32 ty_size_bytes(Em *em, Ty *t) {
    if (!t) return 4;
    switch (t->kind) {
    case TY_U8: case TY_BOOL: case TY_I8: return 1;
    case TY_I16: case TY_U16: return 2;
    case TY_I64: case TY_U64: case TY_F64: return 8;
    case TY_STRING: case TY_SLICE: return 8;   // the (ptr, len) pair
    case TY_PTR: return 4;
    case TY_APP: return struct_size_bytes(em, t);
    default: return 4;
    }
}

static Node *emit_intr_arg(Node *n, usize i) {
    return n->kind == ND_CALL ? n->u.call.args[i] : n->u.method.args[i];
}

// W.0.2.3j: push one SIMD instruction — the subopcode in imm, the
// lane immediate in t1 (0xFFFFFFFF = none; extract/replace carry it)
static void simd(Em *em, u64 subop, u32 lane) {
    WInstr in;
    memset(&in, 0, sizeof in);
    in.op = OP_SIMD;
    in.imm = subop;
    in.t1 = lane;
    APUSH(em->code, in);
}

// W.0.2.3h h4: push one atomic instruction — the 0xFE subopcode
// in imm, the memarg offset in t1 (the simd twin's own shape)
void atomic(Em *em, u64 subop, u32 off) {
    WInstr in;
    memset(&in, 0, sizeof in);
    in.op = OP_ATOMIC;
    in.imm = subop;
    in.t1 = off;
    APUSH(em->code, in);
}

// W.0.2.3h h4 (§27-6): the join mask's completion mark —
// i64.atomic.rmw.or (0x34, pinned against wat2wasm); the old
// value drops
void emit_atomic_rmw_or64(Em *em) {
    atomic(em, 0x34, 0);
    e(em, OP_DROP, 0);
}

// W.0.2.3h h4 (§27-6): the spawn anchor's threads tail. The
// handshake is FIXED and allocator-free: claim one of the 64
// [fnidx, box] slots atomically (the rmw's OLD value is the
// slot), park the closure pair — the value's +1s MOVE, no
// counting, no heap — and pass the SLOT INDEX to the wasi import
// (never a pointer). The module's wasi_thread_start export loads
// the pair, calls the closure, releases the box (the moved +1)
// and ORs the tid's done bit into the join mask
void emit_thread_spawn(Em *em, Node *n) {
    if (!g_emit_threads || !em->thr_spawn_import) {
        // the honesty backstop (§3's named panic): an ungated
        // spawn on a refusing host; the comptime-if over
        // have_threads is the zero-size path
        emit_panic(em, "thread: spawn refused by host");
        e(em, OP_I32_CONST, (u64)(u32)(i32)-1);
        return;
    }
    emit_expr(em, n->u.call.args[0]);   // the closure (fi, box)
    u32 v = new_slot(em, ty_new(TY_I32));
    u32 b = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, b);
    e(em, OP_LOCAL_SET, v);
    // slot = atomic.rmw.add(K_THR_CLAIM, 1) — the OLD value
    e(em, OP_I32_CONST, K_THR_CLAIM);
    e(em, OP_I32_CONST, 1);
    atomic(em, 0x1E, 0);
    u32 sl = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, sl);
    // the table is finite: the 65th spawn is the defined panic
    e(em, OP_LOCAL_GET, sl);
    e(em, OP_I32_CONST, K_THR_SLOTS);
    e(em, OP_I32_GE_U, 0);
    ebtv(em, OP_IF);
    emit_panic(em, "thread: the spawn slot table is full");
    e(em, OP_END, 0);
    // park [fnidx, box] at K_THR_BASE + slot*8 — ATOMIC stores
    // (release): the child's entry loads acquire-pair with them;
    // plain stores on shared memory are no synchronization (the
    // first cut trapped "type mismatch" reading the zero-filled
    // slot and calling the table's dummy)
    e(em, OP_I32_CONST, K_THR_BASE);
    e(em, OP_LOCAL_GET, sl);
    e(em, OP_I32_CONST, 3);
    e(em, OP_I32_SHL, 0);
    e(em, OP_I32_ADD, 0);
    e(em, OP_LOCAL_GET, v);
    atomic(em, 0x17, 0);
    e(em, OP_I32_CONST, K_THR_BASE);
    e(em, OP_LOCAL_GET, sl);
    e(em, OP_I32_CONST, 3);
    e(em, OP_I32_SHL, 0);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I32_CONST, 4);
    e(em, OP_I32_ADD, 0);
    e(em, OP_LOCAL_GET, b);
    atomic(em, 0x17, 0);
    // tid = wasi thread-spawn(slot)
    e(em, OP_LOCAL_GET, sl);
    e(em, OP_CALL, em->thr_spawn_import - 1);
}

// thread_join(tid): the done-bit wait — the mask's current value
// loads atomically; the futex wait64 blocks until it CHANGES
// (any bit; the loop re-tests). The interpreter never reaches
// here (the spawn panicked first); under wasmtime this is the
// real blocking join
void emit_thread_join(Em *em, Node *n) {
    if (!g_emit_threads || !em->thr_spawn_import) {
        emit_panic(em, "thread: spawn refused by host");
        return;
    }
    emit_expr(em, n->u.call.args[0]);
    u32 t = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, t);
    ebtv(em, OP_BLOCK);
    frame_open(em, 0, SYM_NONE);
    ebtv(em, OP_LOOP);
    frame_open(em, 1, SYM_NONE);
    // if (atomic.load64(K_THR_DONE) >> (t & 63)) & 1: return —
    // the bit ITSELF branches (wrap to i32; nonzero = done).
    // The pre-fix shape ran i64.eqz + br_if 1 — it exited when
    // the bit was CLEAR: thread_join returned IMMEDIATELY for an
    // unfinished child (a no-op join; found by the futex seat's
    // flights — the parked-main shapes masked it, the
    // straight-line ones never waited)
    e(em, OP_I32_CONST, K_THR_DONE);
    atomic(em, 0x11, 0);
    e(em, OP_LOCAL_GET, t);
    e(em, OP_I32_CONST, 63);
    e(em, OP_I32_AND, 0);
    e(em, OP_I64_EXTEND_I32_U, 0);
    e(em, OP_I64_SHR_U, 0);
    e(em, OP_I64_CONST, 1);
    e(em, OP_I64_AND, 0);
    e(em, OP_I32_WRAP_I64, 0);
    e(em, OP_BR_IF, 1);
    // wait64(K_THR_DONE, expected, BOUNDED): the operand row is
    // [addr(i32), expected(i64), timeout(i64)] — the expected
    // loads through its OWN address push (the wait's addr stays).
    // The timeout is 50ms, NOT forever: the loop re-tests the
    // mask on every wake AND on every timeout, so liveness never
    // depends on the engine's wake fidelity (the first true
    // park+wake flights found a wake-lost interleave on this
    // host's engine — the done-bit's value change alone must
    // unpark a conformant waiter, and usually does, but the
    // bounded spin guarantees the join returns regardless; the
    // child's done-notify usually avoids the wait whole)
    e(em, OP_I32_CONST, K_THR_DONE);
    e(em, OP_I32_CONST, K_THR_DONE);
    atomic(em, 0x11, 0);
    e(em, OP_I64_CONST, 50000000);
    atomic(em, 0x02, 0);
    e(em, OP_DROP, 0);
    e(em, OP_BR, 0);
    e(em, OP_END, 0);
    frame_close(em);
    e(em, OP_END, 0);
    frame_close(em);
}

void emit_intrinsic(Em *em, Node *n, int id) {
    Node **args = n->kind == ND_CALL ? n->u.call.args : n->u.method.args;
    usize na = ALEN(args);
    (void)na;
    Ty *a0 = na > 0 ? sem_of(emit_intr_arg(n, 0))->ty : NULL;
    Ty *el = a0 && a0->kind == TY_PTR ? a0->u.elem : NULL;
    switch (id) {
    case INTR_ALLOC:
        emit_expr(em, emit_intr_arg(n, 0));
        e(em, OP_CALL, k_ids.alloc);
        e(em, OP_I32_CONST, 16);
        e(em, OP_I32_ADD, 0);
        return;
    case INTR_FREE:
        emit_expr(em, emit_intr_arg(n, 0));
        e(em, OP_I32_CONST, 16);
        e(em, OP_I32_SUB, 0);
        e(em, OP_CALL, k_ids.release);
        return;
    case INTR_REALLOC:
        emit_expr(em, emit_intr_arg(n, 0));
        e(em, OP_I32_CONST, 16);
        e(em, OP_I32_SUB, 0);
        emit_expr(em, emit_intr_arg(n, 1));
        emit_expr(em, emit_intr_arg(n, 2));
        e(em, OP_CALL, k_ids.realloc);
        e(em, OP_I32_CONST, 16);
        e(em, OP_I32_ADD, 0);
        return;
    case INTR_MEMCPY:
    case INTR_MEMMOVE:
        emit_expr(em, emit_intr_arg(n, 0));
        emit_expr(em, emit_intr_arg(n, 1));
        emit_expr(em, emit_intr_arg(n, 2));
        e(em, OP_CALL, id == INTR_MEMCPY ? k_ids.memcpy : k_ids.memmove);
        return;
    case INTR_MEMSET:
        emit_expr(em, emit_intr_arg(n, 0));
        emit_expr(em, emit_intr_arg(n, 1));
        emit_expr(em, emit_intr_arg(n, 2));
        e(em, OP_CALL, k_ids.memset);
        return;
    case INTR_SIZE_OF:
        emit_expr(em, emit_intr_arg(n, 0));
        e(em, OP_DROP, 0);
        e(em, OP_I32_CONST, ty_size_bytes(em, a0));
        return;
    case INTR_ALIGN_OF:
        emit_expr(em, emit_intr_arg(n, 0));
        e(em, OP_DROP, 0);
        e(em, OP_I32_CONST, ty_align_bytes(a0));
        return;
    case INTR_LOAD:
        emit_expr(em, emit_intr_arg(n, 0));
        switch (el ? el->kind : TY_I32) {
        case TY_U8: case TY_BOOL: e(em, OP_I32_LOAD8_U, 0); return;
        case TY_I8: e(em, OP_I32_LOAD8_S, 0); return;
        case TY_U16: e(em, OP_I32_LOAD16_U, 0); return;
        case TY_I16: e(em, OP_I32_LOAD16_S, 0); return;
        case TY_I64: case TY_U64: e(em, OP_I64_LOAD, 0); return;
        case TY_F32: e(em, OP_F32_LOAD, 0); return;
        case TY_F64: e(em, OP_F64_LOAD, 0); return;
        default: e(em, OP_I32_LOAD, 0); return;
        }
    case INTR_STORE: {
        emit_expr(em, emit_intr_arg(n, 0));
        emit_expr(em, emit_intr_arg(n, 1));
        switch (el ? el->kind : TY_I32) {
        case TY_U8: case TY_BOOL: case TY_I8: e(em, OP_I32_STORE8, 0); return;
        case TY_U16: case TY_I16: e(em, OP_I32_STORE16, 0); return;
        case TY_I64: case TY_U64: e(em, OP_I64_STORE, 0); return;
        case TY_F32: e(em, OP_F32_STORE, 0); return;
        case TY_F64: e(em, OP_F64_STORE, 0); return;
        default: e(em, OP_I32_STORE, 0); return;
        }
    }
    case INTR_PTR_ADD:
        emit_expr(em, emit_intr_arg(n, 0));
        emit_expr(em, emit_intr_arg(n, 1));
        e(em, OP_I32_ADD, 0);
        return;
    case INTR_REINTERPRET:
        emit_expr(em, emit_intr_arg(n, 0));
        return;
    case INTR_MEM_SIZE:
        e(em, OP_MEMORY_SIZE, 0);
        return;
    case INTR_MEM_GROW:
        emit_expr(em, emit_intr_arg(n, 0));
        e(em, OP_MEMORY_GROW, 0);
        return;
    case INTR_V128_SPLAT_I32X4: case INTR_V128_SPLAT_I64X2:
    case INTR_V128_SPLAT_F32X4: case INTR_V128_SPLAT_F64X2:
        emit_expr(em, emit_intr_arg(n, 0));
        simd(em, id == INTR_V128_SPLAT_I32X4 ? 0x11
           : id == INTR_V128_SPLAT_I64X2 ? 0x12
           : id == INTR_V128_SPLAT_F32X4 ? 0x13 : 0x14, 0xFFFFFFFFu);
        return;
    case INTR_V128_EXTRACT_I32X4: case INTR_V128_EXTRACT_I64X2:
    case INTR_V128_EXTRACT_F32X4: case INTR_V128_EXTRACT_F64X2: {
        emit_expr(em, emit_intr_arg(n, 0));
        u32 lane = (u32)emit_intr_arg(n, 1)->u.lit.ival;
        simd(em, id == INTR_V128_EXTRACT_I32X4 ? 0x1B
           : id == INTR_V128_EXTRACT_I64X2 ? 0x1D
           : id == INTR_V128_EXTRACT_F32X4 ? 0x1F : 0x21, lane);
        return;
    }
    case INTR_V128_REPLACE_I32X4: case INTR_V128_REPLACE_I64X2:
    case INTR_V128_REPLACE_F32X4: case INTR_V128_REPLACE_F64X2: {
        emit_expr(em, emit_intr_arg(n, 0));
        emit_expr(em, emit_intr_arg(n, 2));
        u32 lane = (u32)emit_intr_arg(n, 1)->u.lit.ival;
        simd(em, id == INTR_V128_REPLACE_I32X4 ? 0x1C
           : id == INTR_V128_REPLACE_I64X2 ? 0x1E
           : id == INTR_V128_REPLACE_F32X4 ? 0x20 : 0x22, lane);
        return;
    }
    case INTR_V128_ADD_I32X4: case INTR_V128_ADD_I64X2:
    case INTR_V128_ADD_F32X4: case INTR_V128_ADD_F64X2:
    case INTR_V128_SUB_I32X4: case INTR_V128_SUB_I64X2:
    case INTR_V128_SUB_F32X4: case INTR_V128_SUB_F64X2:
    case INTR_V128_MUL_I32X4: case INTR_V128_MUL_I64X2:
    case INTR_V128_MUL_F32X4: case INTR_V128_MUL_F64X2: {
        emit_expr(em, emit_intr_arg(n, 0));
        emit_expr(em, emit_intr_arg(n, 1));
        u64 sub = 0;
        int op = (id - INTR_V128_ADD_I32X4) / 4;   // 0 add, 1 sub, 2 mul
        int shp = (id - INTR_V128_ADD_I32X4) % 4;  // i32x4 i64x2 f32x4 f64x2
        static const u64 tbl[3][4] = {
            { 0xAE, 0xCE, 0xE4, 0xF0 },   // add
            { 0xB1, 0xD1, 0xE5, 0xF1 },   // sub
            { 0xB5, 0xD5, 0xE6, 0xF2 },   // mul
        };
        sub = tbl[op][shp];
        simd(em, sub, 0xFFFFFFFFu);
        return;
    }
    case INTR_V128_BITAND: case INTR_V128_BITOR: case INTR_V128_BITXOR:
        emit_expr(em, emit_intr_arg(n, 0));
        emit_expr(em, emit_intr_arg(n, 1));
        simd(em, id == INTR_V128_BITAND ? 0x4E
           : id == INTR_V128_BITOR ? 0x50 : 0x51, 0xFFFFFFFFu);
        return;
    case INTR_V128_LOAD: {
        WInstr in;
        memset(&in, 0, sizeof in);
        in.op = OP_SIMD_V128_LOAD;
        emit_expr(em, emit_intr_arg(n, 0));
        APUSH(em->code, in);
        return;
    }
    case INTR_V128_STORE: {
        WInstr in;
        memset(&in, 0, sizeof in);
        in.op = OP_SIMD_V128_STORE;
        emit_expr(em, emit_intr_arg(n, 0));
        emit_expr(em, emit_intr_arg(n, 1));
        APUSH(em->code, in);
        return;
    }
    default:
        diag_err(n->span, "emit: unhandled intrinsic %d", id);
        return;
    }
}


// W.0.2.3h h4 (§27-2): the Atomic slot's emission. The cell is a
// one-field rc block — 16 header bytes (the fixed ABI; walker 0,
// the default: a raw scalar releases nothing), the scalar at
// +K_HDR_BYTES. new() is single-threaded construction (a plain
// store — the cell cannot be visible to another thread before
// publication); the five methods ride the 0xFE family at the
// payload offset. The D19 guard: no atomic op emits on a
// non-threads target — a named build-time refusal, never a probe.
// E2 (docs/design/sync.md): the futex pair — forward (defined
// below emit_atomic; the op-9/10 routing sits after the receiver)
static void emit_atomic_futex(Em *em, Node *n, Sem *s, Ty *el, u32 p);

void emit_atomic(Em *em, Node *n, Sem *s, Ty *t) {
    if (!g_emit_threads) {
        diag_err(n->span,
                 "atomics ride the threads target (--target="
                 "wasm32-wasi-threads; test files mark "
                 "`// concurrent: true`)");
        em->bad = true;
        return;
    }
    int op = s->atomic_op;
    Ty *el = NULL;
    if (op == 1) {
        // Atomic.new(v): the element rides the result type
        el = t && t->kind == TY_ATOMIC ? t->u.elem : NULL;
    } else {
        // the methods: the receiver's Atomic element
        Ty *rt = sem_of(n->u.method.recv)->ty;
        el = rt && rt->kind == TY_ATOMIC ? rt->u.elem : NULL;
    }
    if (!el) {
        diag_err(n->span, "emit: an atomic op without its element");
        em->bad = true;
        return;
    }
    bool wide = el->kind == TY_I64 || el->kind == TY_U64;
    if (op == 1) {
        // the cell: alloc, stamp walker 0's record, plain-store
        // the initial value at the payload offset (fresh block:
        // no thread can observe it before publication)
        e(em, OP_I32_CONST, K_HDR_BYTES + (wide ? 8 : 4));
        e(em, OP_CALL, k_ids.alloc);
        u32 p = new_slot(em, ty_new(TY_I32));
        e(em, OP_LOCAL_SET, p);
        e(em, OP_LOCAL_GET, p); e(em, OP_I32_CONST, 8); e(em, OP_I32_ADD, 0);
        e(em, OP_I32_CONST, K_VT_BASE);   // walker 0: the default
        e(em, OP_I32_STORE, 0);
        e(em, OP_LOCAL_GET, p);
        e(em, OP_I32_CONST, K_HDR_BYTES);
        e(em, OP_I32_ADD, 0);
        Node *a0 = n->kind == ND_CALL ? n->u.call.args[0]
                                      : n->u.method.args[0];
        emit_expr(em, a0);
        if (wide) e(em, OP_I64_STORE, 0);
        else e(em, OP_I32_STORE, 0);
        e(em, OP_LOCAL_GET, p);
        if (ty_is_rc(em, t)) e(em, OP_CALL, k_ids.retain);
        return;
    }
    // the receiver: the cell's reference (an i32 lane)
    emit_expr(em, n->u.method.recv);
    u32 p = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, p);
    if (op == 9 || op == 10) {
        // the futex pair routes before the load/store arms (its
        // operand shapes differ — wait's i64 timeout, notify's
        // count — the helper owns both releases)
        emit_atomic_futex(em, n, s, el, p);
        return;
    }
    // the receiver read's +1 is consumed HERE (the intrinsic path
    // has no callee to own it — the counting law's method-call
    // convention; the defect's first visible form was a Shared
    // cell that never died, the Atomic corpus had leaked silently
    // — walker 0 makes its counts unobservable)
    if (op == 2) {   // load
        e(em, OP_LOCAL_GET, p);
        atomic(em, wide ? 0x11 : 0x10, K_HDR_BYTES);
        e(em, OP_LOCAL_GET, p);
        e(em, OP_CALL, k_ids.release);
        return;
    }
    if (op == 3) {   // store(v): unit — nothing yields
        emit_expr(em, n->u.method.args[0]);
        u32 v = new_slot(em, el);
        emit_store_local(em, v, el);
        e(em, OP_LOCAL_GET, p);
        e(em, OP_LOCAL_GET, v);
        atomic(em, wide ? 0x18 : 0x17, K_HDR_BYTES);
        e(em, OP_LOCAL_GET, p);
        e(em, OP_CALL, k_ids.release);
        return;
    }
    if (op == 4 || op == 5) {   // fetch_add / fetch_sub
        emit_expr(em, n->u.method.args[0]);
        u32 v = new_slot(em, el);
        emit_store_local(em, v, el);
        e(em, OP_LOCAL_GET, p);
        e(em, OP_LOCAL_GET, v);
        if (op == 4) atomic(em, wide ? 0x1F : 0x1E, K_HDR_BYTES);
        else atomic(em, wide ? 0x26 : 0x25, K_HDR_BYTES);
        e(em, OP_LOCAL_GET, p);
        e(em, OP_CALL, k_ids.release);
        return;
    }
    // cas(expect, want): the old value lands; equal-to-expect is
    // the bool (cmpxchg already wrote `want` on the match)
    emit_expr(em, n->u.method.args[0]);
    u32 ex = new_slot(em, el);
    emit_store_local(em, ex, el);
    emit_expr(em, n->u.method.args[1]);
    u32 wv = new_slot(em, el);
    emit_store_local(em, wv, el);
    e(em, OP_LOCAL_GET, p);
    e(em, OP_LOCAL_GET, ex);
    e(em, OP_LOCAL_GET, wv);
    atomic(em, wide ? 0x49 : 0x48, K_HDR_BYTES);
    e(em, OP_LOCAL_GET, ex);
    // the old-vs-expect compare rides the element's own width
    e(em, wide ? OP_I64_EQ : OP_I32_EQ, 0);
    e(em, OP_LOCAL_GET, p);
    e(em, OP_CALL, k_ids.release);
    return;
}

// E2 (docs/design/sync.md): the futex pair — a.wait(expect) and
// a.notify_all() on the lock-word class. wait: memory.atomic.
// wait32 (subop 0x01 — the misc family seats 0x00 notify / 0x01
// wait32 / 0x02 wait64, pinned against wat2wasm) BOUNDED — the
// join protocol's own 50ms law, so liveness never rides the
// engine's wake fidelity; the wasm status (0 woken, 1
// value-differed, 2 timed-out) folds to bool by ne 1 — false is
// the entry mismatch ALONE, a timeout returns as a wake and the
// caller's loop re-checks (the join's own shape).
// notify: memory.atomic.notify (subop 0x00) with count -1 (every
// waiter); the woken count drops. Both release the receiver's
// read +1 (the intrinsic law above).
static void emit_atomic_futex(Em *em, Node *n, Sem *s, Ty *el, u32 p) {
    if (s->atomic_op == 9) {   // wait(expect) -> bool
        emit_expr(em, n->u.method.args[0]);
        u32 ex = new_slot(em, el);
        emit_store_local(em, ex, el);
        e(em, OP_LOCAL_GET, p);
        e(em, OP_LOCAL_GET, ex);
        e(em, OP_I64_CONST, 50000000);  // timeout: the join's own 50ms
        atomic(em, 0x01, K_HDR_BYTES);
        e(em, OP_I32_CONST, 1);
        e(em, OP_I32_NE, 0);            // false only on the entry mismatch
        e(em, OP_LOCAL_GET, p);
        e(em, OP_CALL, k_ids.release);
        return;
    }
    // notify_all(): unit
    e(em, OP_LOCAL_GET, p);
    e(em, OP_I32_CONST, (u64)-1);       // count: all waiters
    atomic(em, 0x00, K_HDR_BYTES);
    e(em, OP_DROP, 0);                  // the woken count drops
    e(em, OP_LOCAL_GET, p);
    e(em, OP_CALL, k_ids.release);
    return;
}

// W.0.2.3h h4 (§27-1): the Shared wrapper's emission. The cell is a
// one-field rc block — 16 header bytes (the fixed ABI), the wrapped
// struct reference at +K_HDR_BYTES; the cell's walker is THE one
// shared_walker fn (the shape is T-independent: a plain release of
// the wrapped reference at +16 — the wrapped object is ordinary,
// its counting stays plain, spec §1.4's amendment). Shared.from
// MOVES the operand's +1 into the cell (no retain on wrap); the
// consumer's retain of the cell itself is the atomic atain (the
// shared counting law). get() borrows the wrapped reference out
// under the shared count — one plain retain on the ordinary object.
void emit_shared(Em *em, Node *n, Sem *s, Ty *t) {
    if (!g_emit_threads) {
        diag_err(n->span,
                 "the Shared wrapper rides the threads target "
                 "(--target=wasm32-wasi-threads; test files mark "
                 "`// concurrent: true`)");
        em->bad = true;
        return;
    }
    if (s->atomic_op == 7) {
        // Shared.from(v): the element rides the result type
        Ty *el = t && t->kind == TY_SHARED ? t->u.elem : NULL;
        if (!el) {
            diag_err(n->span, "emit: a Shared.from without its element");
            em->bad = true;
            return;
        }
        if (!em->shared_walker) {
            diag_err(n->span,
                     "emit: the Shared cell's walker was not reserved");
            em->bad = true;
            return;
        }
        // the cell: alloc, stamp the shared walker's record, store
        // the operand's reference at the payload offset — its +1
        // MOVES in (the wrap retains nothing; the checker proved a
        // struct reference)
        e(em, OP_I32_CONST, K_HDR_BYTES + 4);
        e(em, OP_CALL, k_ids.alloc);
        u32 p = new_slot(em, ty_new(TY_I32));
        e(em, OP_LOCAL_SET, p);
        e(em, OP_LOCAL_GET, p); e(em, OP_I32_CONST, 8); e(em, OP_I32_ADD, 0);
        e(em, OP_I32_CONST, K_VT_BASE + K_VT_REC * em->shared_walker);
        e(em, OP_I32_STORE, 0);
        e(em, OP_LOCAL_GET, p);
        e(em, OP_I32_CONST, K_HDR_BYTES);
        e(em, OP_I32_ADD, 0);
        Node *a0 = n->kind == ND_CALL ? n->u.call.args[0]
                                      : n->u.method.args[0];
        emit_expr(em, a0);
        e(em, OP_I32_STORE, 0);
        e(em, OP_LOCAL_GET, p);
        // the consumer's +1: the ATOMIC retain (§1.4's amendment —
        // the counting insertion is mechanical, only atomic here)
        e(em, OP_CALL, k_keep_of(t));
        return;
    }
    // s.get(): the receiver's cell reference; the payload load, then
    // one PLAIN retain on the wrapped struct (the borrow's +1 — an
    // ordinary object, its counting stays ordinary; the caller's
    // hold on the cell is what makes the borrow safe). The receiver
    // read's +1 is consumed here (the intrinsic law — no callee
    // exists to own it); it rides the ATOMIC drop, and the borrow's
    // own +1 already protects the wrapped object past any death the
    // drop may trigger
    emit_expr(em, n->u.method.recv);
    u32 p = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, p);
    e(em, OP_LOCAL_GET, p);
    e(em, OP_I32_CONST, K_HDR_BYTES);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I32_LOAD, 0);
    e(em, OP_CALL, k_ids.retain);
    e(em, OP_LOCAL_GET, p);
    e(em, OP_CALL, k_drop_of(sem_of(n->u.method.recv)->ty));
}

