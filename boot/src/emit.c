// emit.c — the emitter (B6.3): the scalar core to wasm.
//
// Disciplines:
//   - the sem table carries every resolution; the AST is never
//     re-resolved (Local* -> slot map; Node* fn -> wasm index)
//   - one wasm local per scalar; pairs (string, slice) get ptr+len
//   - unary minus is multiply by -1 (two's-complement total, MIN safe)
//   - /0 and %0 are guarded panics; MIN/-1 is defined (mul -1 / 0)
//     through a result local — trapping div never executes
//   - labels: an emit-time frame stack mirrors the loader's resolver
//     (loop/block/if frames counted the same way), so break/continue
//     depths are exact
//   - printf/eprintf desugar to fd_write over pooled literals
#if !defined(__APPLE__)
#define _DEFAULT_SOURCE
#endif


#include "emit_i.h"
#include <stdio.h>

#include "diag.h"

WModule *emit_program_with_entry(ModGraph *g, Node *entry);

// the -g switch (spec §7): keep every fn name in the name section
bool g_emit_debug_names = false;
bool g_emit_threads = false;

int emit_lane_bytes(ValType v);   // emit_enum.c

// ---- emit helpers ------------------------------------------------------------------

void e(Em *em, WOp op, u64 imm) {
    WInstr in;
    memset(&in, 0, sizeof in);
    in.op = op;
    in.imm = imm;
    APUSH(em->code, in);
}

void ebt(Em *em, WOp op, ValType bt) {
    WInstr in;
    memset(&in, 0, sizeof in);
    in.op = op;
    in.bt = bt;
    APUSH(em->code, in);
}

void ebtv(Em *em, WOp op) {   // void-block control instruction
    WInstr in;
    memset(&in, 0, sizeof in);
    in.op = op;
    in.bt_void = true;
    APUSH(em->code, in);
}

void ef(Em *em, WOp op, double v) {
    WInstr in;
    memset(&in, 0, sizeof in);
    in.op = op;
    in.fimm = v;
    APUSH(em->code, in);
}

const char *ptr_key(void *p) {
    char tmp[32];
    snprintf(tmp, sizeof tmp, "p%llx", (unsigned long long)(uintptr_t)p);
    static Map *keys;
    if (!keys) keys = map_new();
    char *k = map_get(keys, tmp);
    if (!k) {
        k = arena_strdup(g_ar, tmp);
        map_put(keys, tmp, k);
    }
    return k;
}

ValType lane_of(Ty *t) {
    if (!t) return VT_I32;
    switch (t->kind) {
    case TY_I64: case TY_U64: return VT_I64;
    case TY_F32: return VT_F32;
    case TY_F64: return VT_F64;
    case TY_V128: return VT_V128;   // W.0.2.3j: the register lane
    default: return VT_I32;   // ints, bool, pairs, enum rows ride i32
    }
}

bool ty_is_pair(Ty *t) {
    return t && (t->kind == TY_STRING || t->kind == TY_SLICE);
}

// an rc value this wave: a struct reference (strings/slices are
// borrowed until B7.3 mints counted blocks). TY_APP resolves by
// name in the module being emitted — the checker's own resolution
// context for these very expressions.
bool ty_is_rc(Em *em, Ty *t) {
    if (!t) return false;
    if (t->kind == TY_FN) return true;   // fn values are managed
    // D1 §32.1 (the container cut): a dyn value IS its vtable pair
    // — an ordinary managed ref (width 1). Every rc consult now
    // counts it: binding reads own +1, container loads/stores/walks
    // keep the per-cell discipline, k.release dispatches the pair
    // walker through the header's vt record (§1.6)
    if (t->kind == TY_DYN) return true;
    // W.0.2.3h h4: the Atomic slot is an rc-managed cell (one raw
    // scalar field; the default walker releases nothing)
    if (t->kind == TY_ATOMIC) return true;
    // W.0.2.3h h4 (§27-1): the Shared wrapper is an rc-managed cell
    // (one reference field; the shared_walker releases it) — and
    // its counting rides the ATOMIC twins, so every site that picks
    // a counting callee on ty_is_rc must pick through k_keep_of/
    // k_drop_of (spec §1.4's shared amendment)
    if (t->kind == TY_SHARED) return true;
    if (t->kind != TY_APP || !t->u.app.name.id) return false;
    // the annotation stamp first (the order-pick hazard law); the
    // graph fallback may answer through a same-named decl pair
    if (t->u.app.decl) return t->u.app.decl->kind == ND_STRUCT;
    TypeSym *ts = ck_lookup_type_emit(g_ck, em->cur_mod, t->u.app.name);
    return ts && ts->decl->kind == ND_STRUCT;
}

// W.0.2.3h h4 (§27-1): the counting callee for a managed value — a
// Shared[T] cell rides the atomic twins (k.atain/k.atrelease: every
// retain/release the counting law inserts on it is an atomic RMW,
// spec §1.4's shared amendment); every other managed kind the plain
// pair. The buffer/weak forms stay kind-picked at their sites (a
// Shared value is never a buffer or a weak view). When the twins
// are absent (the plain profile installs none — D19), the plain
// pair answers instead: a Shared VALUE cannot flow there (every
// constructor refuses), but a DECLARED field's walker body must
// still validate — the h2 decl-only rows' law (a call to index 0
// with the wrong signature is an invalid module however dead)
u32 k_keep_of(Ty *t) {
    if (t && t->kind == TY_SHARED && k_ids.atain)
        return k_ids.atain;
    return k_ids.retain;
}

u32 k_drop_of(Ty *t) {
    if (t && t->kind == TY_SHARED && k_ids.atrelease)
        return k_ids.atrelease;
    return k_ids.release;
}

static void emit_fd_write_pair(Em *em, int fd, u32 iov, u32 nwr) {
    u32 l_len = new_slot(em, ty_new(TY_I32));
    u32 l_ptr = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, l_len);
    e(em, OP_LOCAL_SET, l_ptr);
    e(em, OP_I32_CONST, iov);
    e(em, OP_LOCAL_GET, l_ptr);
    e(em, OP_I32_STORE, 0);
    e(em, OP_I32_CONST, iov + 4);
    e(em, OP_LOCAL_GET, l_len);
    e(em, OP_I32_STORE, 0);
    e(em, OP_I32_CONST, fd);
    e(em, OP_I32_CONST, iov);
    e(em, OP_I32_CONST, 1);
    e(em, OP_I32_CONST, nwr);
    e(em, OP_CALL, k_ids.fd_write);   // the live import index
    e(em, OP_DROP, 0);
}

// ---- panic --------------------------------------------------------------------------

void emit_panic(Em *em, const char *msg) {
    u32 off = pool_add(em, msg, strlen(msg));
    e(em, OP_I32_CONST, POOL_BASE + off);
    e(em, OP_I32_CONST, strlen(msg));
    e(em, OP_CALL, k_ids.panic);
    e(em, OP_UNREACHABLE, 0);
}

// ---- frames ---------------------------------------------------------------------------

void frame_open(Em *em, u8 kind, Sym label) {
    if (em->nframes >= 64) return;
    em->frames[em->nframes].kind = kind;
    em->frames[em->nframes].label = label;
    em->frames[em->nframes].depth = em->nframes;
    em->frames[em->nframes].scope_base = em->nscopes;
    em->nframes++;
}

void frame_close(Em *em) {
    if (em->nframes) em->nframes--;
}

// break: find the target loop (label or innermost); depth = frames
// open above it + 1 (the loop frame itself)
u32 break_depth(Em *em, Sym label) {
    for (usize i = em->nframes; i > 0; i--) {
        Frame *f = &em->frames[i - 1];
        if (f->kind != 1) continue;
        if (label.id == 0 || sym_eq(f->label, label))
            return em->nframes - (u32)i + 1;
    }
    return 0;   // no target: the checker already refused
}

u32 continue_depth(Em *em, Sym label) {
    return break_depth(em, label) - 1;   // the loop frame itself
}

// the frame a break/continue targets (for scope unwinding)
Frame *target_frame(Em *em, Sym label) {
    for (usize i = em->nframes; i > 0; i--) {
        Frame *f = &em->frames[i - 1];
        if (f->kind != 1) continue;
        if (label.id == 0 || sym_eq(f->label, label)) return f;
    }
    return NULL;
}

// ---- structs: layout, walkers, scopes (B7.1) --------------------------------------------
//
// Ownership law (spec 1.4 made mechanical): every rc-typed
// expression evaluation yields a value with one retain owned by the
// expression; every consumer (let slot, call argument, field store,
// return transfer, statement discard) either moves that ownership or
// releases it. Scope exits release their slots in reverse order,
// defers run LIFO, return/break/continue unwind the scopes they
// cross. Strings/slices are borrowed this wave (no counted blocks
// exist until B7.3's concat); rc values are struct references.

Layout *layout_of(Em *em, Node *decl, Module *home, Ty *inst);

void scope_push(Em *em) {
    // Reuse the slot at this depth when it exists: em->nscopes resets
    // per fn while the array never shrinks, and a previous fn's
    // leftover ents/defers must never leak into this fn's cleanup.
    if (em->nscopes < ALEN(em->scopes)) {
        em->scopes[em->nscopes].ents = NULL;
        em->scopes[em->nscopes].defers = NULL;
        em->nscopes++;
        return;
    }
    Scope sc;
    memset(&sc, 0, sizeof sc);
    APUSH(em->scopes, sc);
    em->nscopes++;
}

void scope_track(Em *em, Local *loc, u32 slot, bool rc) {
    // rc callers (struct refs) track; buffer and enum-row locals
    // track too — release is kind-aware at cleanup time; the
    // inline-aggregate conversion: a managed tuple/array tracks
    // the same way (scope ends, param deaths, overwrites — the
    // value_release aggregate arm)
    bool agg = loc->ty && ty_agg_managed(em, loc->ty);
    if (!rc && !agg && !ty_is_buf(loc->ty)
        && !(loc->ty && loc->ty->kind == TY_APP)
        && !(loc->ty && loc->ty->kind == TY_WEAK)) return;
    if (!rc && !agg && loc->ty && loc->ty->kind == TY_APP
        && !enum_decl_of(em, loc->ty)) return;   // plain struct refs
    ScopeEnt se = { .loc = loc, .slot = slot, .ty = loc->ty };
    APUSH(em->scopes[em->nscopes - 1].ents, se);
}

void scope_defer(Em *em, Node *d) {
    APUSH(em->scopes[em->nscopes - 1].defers, d);
}

// release one tracked slot
// unwind: defers LIFO + slot releases, innermost first, down to (and
// including) scope index `down_to`. The scope stack is restored —
// return/break paths are one EMIT-time walk among several (the
// fall-through path still needs the same scopes emitted later); the
// caller that truly finishes a scope resets em->nscopes itself.
void emit_cleanup(Em *em, usize down_to) {
    usize saved = em->nscopes;
    while (em->nscopes > down_to) {
        Scope *sc = &em->scopes[em->nscopes - 1];
        for (usize i = 0; i < ALEN(sc->defers); i++) {
            Node *d = sc->defers[ALEN(sc->defers) - 1 - i];
            // `defer` carries either a raw expression (a call) or
            // an assignment: replay the assign as a statement, the
            // expression as a discarded value (the ND_EXPR_STMT law)
            Node *x = d->u.expr1;
            if (x->kind == ND_ASSIGN) emit_stmt(em, x);
            else {
                emit_expr(em, x);
                emit_discard_value(em, sem_of(x)
                                          ? sem_of(x)->ty : NULL);
            }
        }
        for (usize i = 0; i < ALEN(sc->ents); i++) {
            ScopeEnt *se = &sc->ents[ALEN(sc->ents) - 1 - i];
            emit_value_release(em, se->ty, se->slot);
        }
        em->nscopes--;
    }
    em->nscopes = saved;
}

// ---- expressions ------------------------------------------------------------------------

static void emit_if_value(Em *em, Node *n);

// while: block $exit { loop $top { cond; eqz; br_if $exit; body; br $top } }
void emit_while(Em *em, Node *n) {
    ebtv(em, OP_BLOCK);
    frame_open(em, 0, SYM_NONE);
    ebtv(em, OP_LOOP);
    frame_open(em, 1, n->u.loop_.label);
    emit_expr(em, n->u.loop_.cond);
    e(em, OP_I32_EQZ, 0);
    e(em, OP_BR_IF, 1);
    emit_block_void(em, n->u.loop_.body);
    e(em, OP_BR, 0);
    e(em, OP_END, 0);
    frame_close(em);
    e(em, OP_END, 0);
    frame_close(em);
}

// loop: block $exit { loop $top { body; br $top } } (break targets the
// block, continue the loop)
void emit_loop(Em *em, Node *n) {
    ebtv(em, OP_BLOCK);
    frame_open(em, 0, SYM_NONE);
    ebtv(em, OP_LOOP);
    frame_open(em, 1, n->u.loop_.label);
    emit_block_void(em, n->u.loop_.body);
    e(em, OP_BR, 0);
    e(em, OP_END, 0);
    frame_close(em);
    e(em, OP_END, 0);
    frame_close(em);
}

static bool bin_is_cmp(BinOp op) {
    return op == OP_LT || op == OP_LE || op == OP_GT || op == OP_GE
           || op == OP_EQ || op == OP_NE;
}

// The operand type's signedness picks the operator family: unsigned
// ints compare, divide and shift right logically (spec §4 — no
// conversions means both operands carry the same type).
WOp bin_wop(BinOp op, ValType lane, bool uns) {
    bool f32 = lane == VT_F32, f64 = lane == VT_F64;
    bool wide = lane == VT_I64;
    switch (op) {
    case OP_ADD: return f32 ? OP_F32_ADD : f64 ? OP_F64_ADD : wide ? OP_I64_ADD : OP_I32_ADD;
    case OP_SUB: return f32 ? OP_F32_SUB : f64 ? OP_F64_SUB : wide ? OP_I64_SUB : OP_I32_SUB;
    case OP_MUL: return f32 ? OP_F32_MUL : f64 ? OP_F64_MUL : wide ? OP_I64_MUL : OP_I32_MUL;
    case OP_DIV: return f32 ? OP_F32_DIV : f64 ? OP_F64_DIV : wide ? OP_I64_DIV_S : OP_I32_DIV_S;
    case OP_MOD: return wide ? OP_I64_REM_S : OP_I32_REM_S;
    case OP_BITAND: return wide ? OP_I64_AND : OP_I32_AND;
    case OP_BITOR: return wide ? OP_I64_OR : OP_I32_OR;
    case OP_BITXOR: return wide ? OP_I64_XOR : OP_I32_XOR;
    case OP_SHL: return wide ? OP_I64_SHL : OP_I32_SHL;
    case OP_SHR: return wide ? (uns ? OP_I64_SHR_U : OP_I64_SHR_S)
                            : (uns ? OP_I32_SHR_U : OP_I32_SHR_S);
    case OP_LT: return f32 ? OP_F32_LT : f64 ? OP_F64_LT
                    : wide ? (uns ? OP_I64_LT_U : OP_I64_LT_S)
                          : (uns ? OP_I32_LT_U : OP_I32_LT_S);
    case OP_LE: return f32 ? OP_F32_LE : f64 ? OP_F64_LE
                    : wide ? (uns ? OP_I64_LE_U : OP_I64_LE_S)
                          : (uns ? OP_I32_LE_U : OP_I32_LE_S);
    case OP_GT: return f32 ? OP_F32_GT : f64 ? OP_F64_GT
                    : wide ? (uns ? OP_I64_GT_U : OP_I64_GT_S)
                          : (uns ? OP_I32_GT_U : OP_I32_GT_S);
    case OP_GE: return f32 ? OP_F32_GE : f64 ? OP_F64_GE
                    : wide ? (uns ? OP_I64_GE_U : OP_I64_GE_S)
                          : (uns ? OP_I32_GE_U : OP_I32_GE_S);
    case OP_EQ: return f32 ? OP_F32_EQ : f64 ? OP_F64_EQ : wide ? OP_I64_EQ : OP_I32_EQ;
    case OP_NE: return f32 ? OP_F32_NE : f64 ? OP_F64_NE : wide ? OP_I64_NE : OP_I32_NE;
    default: return OP_NOP;
    }
}

// the operand type's integer width in bits (0 = not a narrow int)
u32 ty_int_bits(Ty *t) {
    if (!t) return 0;
    switch (t->kind) {
    case TY_I8: case TY_U8: return 8;
    case TY_I16: case TY_U16: return 16;
    default: return 0;
    }
}

bool ty_is_unsigned(Ty *t) {
    if (!t) return false;
    switch (t->kind) {
    case TY_U8: case TY_U16: case TY_U32: case TY_U64: case TY_USIZE:
        return true;
    default:
        return false;
    }
}

// Narrow lanes hold width-truncated values: wrap the 32-bit lane back
// into range after any widening op (idempotent for in-range values).
// Signed kinds sign-extend into the lane; unsigned kinds zero-extend.
void emit_narrow_wrap(Em *em, Ty *t) {
    u32 bits = ty_int_bits(t);
    if (!bits) return;
    if (ty_is_unsigned(t)) {
        e(em, OP_I32_CONST, (1u << bits) - 1);
        e(em, OP_I32_AND, 0);
    } else {
        e(em, OP_I32_CONST, 32 - bits);
        e(em, OP_I32_SHL, 0);
        e(em, OP_I32_CONST, 32 - bits);
        e(em, OP_I32_SHR_S, 0);
    }
}

// unsigned integer div/mod: /0 %0 panic; no MIN/-1 case exists
void emit_divmod_uns(Em *em, Node *n, BinOp op, ValType lane) {
    (void)n;
    bool wide = lane == VT_I64;
    u32 s_lhs = new_slot(em, wide ? ty_new(TY_I64) : ty_new(TY_I32));
    u32 s_rhs = new_slot(em, wide ? ty_new(TY_I64) : ty_new(TY_I32));
    e(em, OP_LOCAL_SET, s_rhs);
    e(em, OP_LOCAL_SET, s_lhs);
    // rhs == 0 -> the panic
    e(em, OP_LOCAL_GET, s_rhs);
    e(em, wide ? OP_I64_EQZ : OP_I32_EQZ, 0);
    ebtv(em, OP_IF);
    // A11's message unification: the unsigned remainder guard says
    // the same "division by zero" the signed seats, the fold, and
    // the self roads say — the split ternary (the tree's one site)
    // retires (W.R21's parity cell closes with it)
    emit_panic(em, "division by zero");
    e(em, OP_END, 0);
    e(em, OP_LOCAL_GET, s_lhs);
    e(em, OP_LOCAL_GET, s_rhs);
    e(em, wide ? (op == OP_DIV ? OP_I64_DIV_U : OP_I64_REM_U)
              : (op == OP_DIV ? OP_I32_DIV_U : OP_I32_REM_U), 0);
}

// integer div/mod with the panic catalog: /0 %0 panic, MIN/-1 defined
void emit_divmod(Em *em, Node *n, BinOp op, ValType lane) {
    bool wide = lane == VT_I64;
    // operands on the stack -> scratch locals
    u32 s_lhs = new_slot(em, wide ? ty_new(TY_I64) : ty_new(TY_I32));
    u32 s_rhs = new_slot(em, wide ? ty_new(TY_I64) : ty_new(TY_I32));
    u32 s_res = new_slot(em, wide ? ty_new(TY_I64) : ty_new(TY_I32));
    e(em, OP_LOCAL_SET, s_rhs);
    e(em, OP_LOCAL_SET, s_lhs);
    // rhs == 0 -> panic (void if, no else)
    e(em, OP_LOCAL_GET, s_rhs);
    e(em, wide ? OP_I64_EQZ : OP_I32_EQZ, 0);
    ebtv(em, OP_IF);
    emit_panic(em, "division by zero");
    e(em, OP_END, 0);
    // rhs == -1 -> mul -1 (div) / 0 (mod) — both branches set the
    // result local; the if itself is void
    e(em, OP_LOCAL_GET, s_rhs);
    e(em, wide ? OP_I64_CONST : OP_I32_CONST, (u64)(uintptr_t)((i64)-1) & (wide ? ~0ULL : 0xFFFFFFFFULL));
    e(em, wide ? OP_I64_EQ : OP_I32_EQ, 0);
    ebtv(em, OP_IF);
    if (op == OP_DIV) {
        e(em, OP_LOCAL_GET, s_lhs);
        e(em, wide ? OP_I64_CONST : OP_I32_CONST, (u64)(uintptr_t)((i64)-1) & (wide ? ~0ULL : 0xFFFFFFFFULL));
        e(em, wide ? OP_I64_MUL : OP_I32_MUL, 0);
        e(em, OP_LOCAL_SET, s_res);
    } else {
        e(em, wide ? OP_I64_CONST : OP_I32_CONST, 0);
        e(em, OP_LOCAL_SET, s_res);
    }
    e(em, OP_ELSE, 0);
    e(em, OP_LOCAL_GET, s_lhs);
    e(em, OP_LOCAL_GET, s_rhs);
    e(em, bin_wop(op, lane, false), 0);
    e(em, OP_LOCAL_SET, s_res);
    e(em, OP_END, 0);
    e(em, OP_LOCAL_GET, s_res);
    // the MIN/-1 mul leaves 2^w in the lane: wrap narrow types back
    emit_narrow_wrap(em, sem_of(n) ? sem_of(n)->ty : NULL);
}

// printf/eprintf desugar (F1.5): the shared format walk over a
// fresh string builder, then ONE fd_write of the whole line (the
// accumulation tail the B6.3 comment promised), then the builder
// retires. Bare '{}' renders exactly as before; directives ride
// the F1.5 tails.
static void emit_printf(Em *em, Node *call, bool err) {
    Node **args = call->kind == ND_CALL ? call->u.call.args
                                        : call->u.method.args;
    usize nargs = call->kind == ND_CALL ? ALEN(call->u.call.args)
                                        : ALEN(call->u.method.args);
    int fd = err ? 2 : 1;
    // sb = buf_alloc(0, 64)
    e(em, OP_I32_CONST, 0);
    e(em, OP_I32_CONST, 64);
    e(em, OP_CALL, k_ids.buf_alloc);
    u32 sb = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, sb);
    emit_fmt_walk(em, args, nargs, sb);
    // the pair (sb, len@sb-8), one write
    e(em, OP_LOCAL_GET, sb);
    e(em, OP_LOCAL_GET, sb);
    e(em, OP_I32_CONST, 8);
    e(em, OP_I32_SUB, 0);
    e(em, OP_I32_LOAD, 0);
    emit_fd_write_pair(em, fd, 1808, 1820);
    // the builder's +1 dies with the call
    e(em, OP_LOCAL_GET, sb);
    e(em, OP_CALL, k_ids.srelease);
}

// an operator-trait method call over a binary node: the receiver
// (operand l, or r when swapped) consumes its +1 as argument 0, the
// other operand is argument 1 — both callee-owned
static void emit_impl_method_call2(Em *em, Node *n, Node *fn, bool swap) {
    void *idx = map_get(em->fn_idx, ptr_key(fn));
    if (!idx) {
        // D2b: a module-"C" extern on the wasm road (boot's only
        // backend) — the named refusal at the call seat, before
        // the generic callee error (the import walk's twin)
        if (fn->kind == ND_EXTERN && fn->u.konst.ext_mod
            && strcmp(fn->u.konst.ext_mod, "C") == 0) {
            diag_err(n->span, "extern \"C\" is the native FFI lane "
                     "(D2b) — the wasm road's two-segment extern names "
                     "a wasm module");
            em->bad = true;
            return;
        }
        diag_err(n->span, "emit: callee '%s' was not emitted",
                 fn_display_name(fn));
        em->bad = true;
        return;
    }
    Node *recv = swap ? n->u.binary.r : n->u.binary.l;
    Node *arg = swap ? n->u.binary.l : n->u.binary.r;
    emit_expr(em, recv);
    emit_expr(em, arg);
    e(em, OP_CALL, (u32)(uintptr_t)idx);
}

// D1 §32.1's container cut: an argument flowing into a dyn-typed
// param (an instantiated generic — a bare dyn param refuses at
// the declaration seats) materializes the vtable pair at the
// call, the same shape as the let-site coercion. The check's
// ck_dyn_coerce registered the (trait, target) row and proved the
// impl visible; a dyn ARG (already a pair) rides the plain +1
// read and never enters here
static void emit_arg_for_param(Em *em, Node *arg, Ty *pt) {
    Ty *at = sem_of(arg) ? sem_of(arg)->ty : NULL;
    if (pt && pt->kind == TY_DYN && at && at->kind == TY_APP) {
        TypeSym *ts = ck_lookup_type_emit(g_ck, em->cur_mod,
                                          pt->u.dyn_.trait_);
        Node *tr = ts && ts->decl->kind == ND_TRAIT ? ts->decl : NULL;
        if (tr) {
            emit_dyn_pair_materialize(em, arg, arg, tr, at);
            return;
        }
    }
    emit_expr(em, arg);
}

static void emit_call(Em *em, Node *n) {
    Sem *s = sem_of(n);
    if (s && s->intrinsic) {
        emit_intrinsic(em, n, s->intrinsic);
        return;
    }
    if (s && s->fn_value_call) {
        emit_fn_value_call(em, n);
        return;
    }
    if (s && s->builtin_f64_sqrt) {
        // f64_sqrt(x): the operand lane, then the unary op
        emit_expr(em, n->u.call.args[0]);
        e(em, OP_F64_SQRT, 0);
        return;
    }
    if (s && s->builtin_len) {
        // len(e): the pair's len lane; the operand's +1 releases —
        // unless the read's copy pair and this death net zero (the
        // I4 seat's FR_NO_KEEP for a field read; P3 cut 3's in-place
        // lane read for a BARE LOCAL — the census's Map.put/get
        // len(state) guard paid both calls per operation for a lane
        // that touches no count). Any other shape OWNS its +1 — the
        // park and the release stay load-bearing there.
        Node *recv = n->kind == ND_CALL
                     ? n->u.call.args[0] : n->u.method.args[0];
        Sem *rs = sem_of(recv);
        u32 len_cap_off, len_cap_idx;
        if (recv->kind == ND_PATH
            && ALEN(recv->u.path.segs) == 1
            && rs && rs->local && rs->loc && rs->ty
            && ty_is_buf(rs->loc->ty)
            // a plain local only — a CAPTURED binding loads from its
            // box, never a frame slot (diffself's closures row caught
            // the first draft reading slot junk inside a closure)
            && !emit_capture_info(em, rs->loc, &len_cap_off,
                                  &len_cap_idx)) {
            e(em, OP_LOCAL_GET, slot_of(em, rs->loc) + 1);
            return;
        }
        u32 b = new_slots_for(em, sem_of(recv)->ty);
        int fr = emit_field_read(em, recv, true);
        if (fr == FR_NOT_FIELD) emit_expr(em, recv);
        emit_store_local(em, b, sem_of(recv)->ty);
        e(em, OP_LOCAL_GET, b + 1);
        if (fr != FR_NO_KEEP)
            emit_value_release(em, sem_of(recv)->ty, b);
        return;
    }
    if (s && s->builtin_as_slice) {
        // a.as_slice(): the array's dynamic view — a heap slice
        // COPY of the row (buf_alloc + per-cell retain for managed
        // elements, the make-with-fill law; scalars ride lanes)
        emit_as_slice(em, n);
        return;
    }
    if (s && s->builtin_weak_get) {
        // w.get(): the read's wrc +1 dies after the probe
        u32 p2 = new_slot(em, ty_new(TY_I32));
        emit_expr(em, n->u.method.recv);
        e(em, OP_LOCAL_SET, p2);
        e(em, OP_LOCAL_GET, p2);
        e(em, OP_CALL, k_ids.weak_get);
        e(em, OP_LOCAL_GET, p2);
        e(em, OP_CALL, k_ids.wrelease);
        return;
    }
    if (s && s->builtin_hash) {
        // the default hash: fold by receiver kind (§15 byte law)
        emit_builtin_hash(em, n);
        return;
    }
    if (s && s->builtin_clone) {
        // W.0.4.0h row 4: the builtin copy — the receiver's own
        // r-value read IS the copy (scalars ride the value, strings
        // retain +1; the expression-yield law owns the discipline)
        emit_expr(em, n->u.method.recv);
        return;
    }
    if (s && s->variant) {   // variant ctor: tag + payload, not a call
        emit_variant_ctor(em, n, s);
        return;
    }
    Node *fn = s ? s->fn : NULL;
    if (!fn) {
        // D1 §32: a dyn-dispatch call (the receiver typed dyn at
        // the check) refuses at the emit cut by name — the vtable
        // pair materializes there
        Ty *rdt = n->kind == ND_METHOD && sem_of(n->u.method.recv)
                  ? sem_of(n->u.method.recv)->ty : NULL;
        if (rdt && rdt->kind == TY_DYN) {
            emit_dyn_dispatch(em, n, rdt);
            return;
        }
        diag_err(n->span, "emit: call without resolution");
        em->bad = true;
        return;
    }
    // the printf family desugars (prelude anchors, never emitted);
    // format builds a string value instead of writing
    if (map_get(em->anchors, ptr_key(fn))) {
        if (sym_eq(fn->u.fn.name, intern("format"))) {
            emit_format(em, n);
            return;
        }
        // the std.io syscall anchors (S1.1): straight kernel tails
        if (sym_eq(fn->u.fn.name, intern("io_read"))
            || sym_eq(fn->u.fn.name, intern("io_write"))) {
            bool wr = sym_eq(fn->u.fn.name, intern("io_write"));
            emit_expr(em, n->u.call.args[0]);
            emit_expr(em, n->u.call.args[1]);
            emit_expr(em, n->u.call.args[2]);
            e(em, OP_CALL, wr ? k_ids.io_write : k_ids.io_read);
            return;
        }
        if (sym_eq(fn->u.fn.name, intern("io_open"))) {
            emit_expr(em, n->u.call.args[0]);
            u32 pp = new_slot(em, ty_new(TY_I32));
            u32 pl = new_slot(em, ty_new(TY_I32));
            e(em, OP_LOCAL_SET, pl);
            e(em, OP_LOCAL_SET, pp);
            e(em, OP_LOCAL_GET, pp);
            e(em, OP_LOCAL_GET, pl);
            emit_expr(em, n->u.call.args[1]);
            e(em, OP_CALL, k_ids.io_open);
            return;
        }
        if (sym_eq(fn->u.fn.name, intern("io_close"))) {
            emit_expr(em, n->u.call.args[0]);
            e(em, OP_CALL, k_ids.io_close);
            return;
        }
        if (sym_eq(fn->u.fn.name, intern("str_ptr"))
            || sym_eq(fn->u.fn.name, intern("slice_ptr"))) {
            // the raw data-pointer view of a counted block
            emit_expr(em, n->u.call.args[0]);
            u32 pp = new_slot(em, ty_new(TY_I32));
            u32 pl = new_slot(em, ty_new(TY_I32));
            e(em, OP_LOCAL_SET, pl);
            e(em, OP_LOCAL_SET, pp);
            e(em, OP_LOCAL_GET, pp);
            return;
        }
        if (sym_eq(fn->u.fn.name, intern("str_from_bytes"))) {
            // the O(n) []u8 -> string conversion: a fresh counted
            // copy of the first n bytes (slice_copy), len = n
            emit_expr(em, n->u.call.args[0]);
            u32 bp = new_slot(em, ty_new(TY_I32));
            u32 bl = new_slot(em, ty_new(TY_I32));
            e(em, OP_LOCAL_SET, bl);
            e(em, OP_LOCAL_SET, bp);
            e(em, OP_LOCAL_GET, bp);
            e(em, OP_I32_CONST, 0);
            emit_expr(em, n->u.call.args[1]);
            e(em, OP_CALL, k_ids.slice_copy);
            emit_expr(em, n->u.call.args[1]);
            return;
        }
        // W.0.2.3h h4 (§27-6): the spawn anchor family
        if (sym_eq(fn->u.fn.name, intern("thread_spawn"))) {
            emit_thread_spawn(em, n);
            return;
        }
        if (sym_eq(fn->u.fn.name, intern("thread_join"))) {
            emit_thread_join(em, n);
            return;
        }
        bool epr = sym_eq(fn->u.fn.name, intern("eprintf"));
        emit_printf(em, n, epr);
        return;
    }
    void *idx = map_get(em->fn_idx, ptr_key(fn));
    if (!idx) {
        // D2b: a module-"C" extern on the wasm road — the named
        // refusal at the free-call seat (the import walk's twin)
        if (fn->kind == ND_EXTERN && fn->u.konst.ext_mod
            && strcmp(fn->u.konst.ext_mod, "C") == 0) {
            diag_err(n->span, "extern \"C\" is the native FFI lane "
                     "(D2b) — the wasm road's two-segment extern names "
                     "a wasm module");
            em->bad = true;
            return;
        }
        diag_err(n->span, "emit: callee '%s' was not emitted",
                 fn_display_name(fn));
        em->bad = true;
        return;
    }
    // W.R10: a two-segment extern call — args in declaration order,
    // then the import's index (no receiver, no variadics, no
    // ownership: host scalars only)
    if (fn->kind == ND_EXTERN) {
        for (usize i = 0; i < ALEN(n->u.call.args); i++)
            emit_expr(em, n->u.call.args[i]);
        e(em, OP_CALL, (u64)(uintptr_t)idx - 1);
        return;
    }
    usize np = ALEN(fn->u.fn.params);
    bool variadic = np > 0 && fn->u.fn.params[np - 1].variadic;
    if (n->kind == ND_METHOD) {
        // methods take the receiver as argument 0; associated fns
        // (no self param) take the plain args
        bool has_self = np > 0
                        && sym_eq(fn->u.fn.params[0].name, intern("self"));
        if (has_self) emit_expr(em, n->u.method.recv);   // +1 arg move
        for (usize i = 0; i < ALEN(n->u.method.args); i++) {
            // the dyn param's argument materializes its pair here
            // (the container push lane rides this seat)
            Ty *pt = has_self && i + 1 < np
                     ? fn->u.fn.params[i + 1].ty
                     : (i < np ? fn->u.fn.params[i].ty : NULL);
            emit_arg_for_param(em, n->u.method.args[i], pt);
        }
        e(em, OP_CALL, (u64)(uintptr_t)idx);
        return;
    }
    if (variadic) {
        // pack the extras into the rest slice; zero extras still
        // pass the pair — (0, 0), the pool guard no-ops its counts
        for (usize i = 0; i + 1 < np && i < ALEN(n->u.call.args); i++)
            emit_expr(em, n->u.call.args[i]);
        if (ALEN(n->u.call.args) + 1 > np)
            emit_pack_variadic(em, n, np - 1,
                               fn->u.fn.params[np - 1].ty);
        else {
            e(em, OP_I32_CONST, 0);
            e(em, OP_I32_CONST, 0);
        }
        e(em, OP_CALL, (u64)(uintptr_t)idx);
        return;
    }
    for (usize i = 0; i < ALEN(n->u.call.args); i++)
        emit_arg_for_param(em, n->u.call.args[i],
                           i < np ? fn->u.fn.params[i].ty : NULL);
    e(em, OP_CALL, (u64)(uintptr_t)idx);
}

// A multi-slot if value: both arms park into a result temp inside a
// void if (else-if chains recurse); the value loads after the end.
// Arms unify to one type (the checker), so every park uses the row's
// own lane shape.
static void emit_if_into(Em *em, Node *n, u32 res) {
    Ty *t = sem_of(n)->ty;
    emit_expr(em, n->u.if_.cond);
    ebtv(em, OP_IF);
    frame_open(em, 2, SYM_NONE);
    emit_block_res(em, n->u.if_.then_blk, res, t);
    e(em, OP_ELSE, 0);
    if (n->u.if_.else_blk->kind == ND_IF)
        emit_if_into(em, n->u.if_.else_blk, res);
    else
        emit_block_res(em, n->u.if_.else_blk, res, t);
    e(em, OP_END, 0);
    frame_close(em);
}

static void emit_if_value(Em *em, Node *n) {
    Ty *t = sem_of(n)->ty;
    u32 res = new_slots_for(em, t);
    emit_if_into(em, n, res);
    u32 rn;
    (void)lanes_of_ty(em, t, &rn);
    for (u32 k = 0; k < rn; k++) e(em, OP_LOCAL_GET, res + k);
}


// ---- statics (B7.6) -------------------------------------------------------------------
//
// `static mut` is module state: one mutable wasm global per scalar
// lane (a string is a ptr/len pair of globals), initialized from the
// comptime-folded value. Consts fold inline at their reads instead —
// no storage.

// fold a static's initializer into globals; the base index recorded
// on the decl. Returns false with a diagnostic when the initializer
// is not comptime-evaluable (the checker's fixpoint should have
// flagged it already).
bool emit_static_global(Em *em, Node *d, Module *home) {
    CkCv v;
    Ty *t = d->u.konst.ty;
    if (!ck_const_value(d, &v)) {
        diag_err(d->span, "static '%s' needs a comptime-evaluable "
                 "initializer", sym_str(d->u.konst.name));
        return false;
    }
    Module *saved = em->cur_mod;
    em->cur_mod = home;
    if (t && t->kind == TY_STRING) {
        u32 off = pool_add(em, v.s, v.slen);
        for (int k = 0; k < 2; k++) {
            WGlobal g;
            memset(&g, 0, sizeof g);
            g.ty = VT_I32;
            g.mut = true;
            g.init = k == 0 ? (u64)(POOL_BASE + off) : (u64)v.slen;
            APUSH(em->m->globals, g);
        }
        // +1: index 0 must not read as absent
        map_put(em->static_globals, ptr_key(d),
                (void *)(uintptr_t)(ALEN(em->m->globals) - 1));
    } else {
        WGlobal g;
        memset(&g, 0, sizeof g);
        ValType lane = lane_of(t);
        g.ty = lane;
        g.mut = true;
        // the value rides its own CkCv arm: a bool's bit lives in
        // v.b (v.i was never set — defect 40's always-false init)
        if (v.kind == 1) g.finit = v.f;
        else if (v.kind == 2) g.init = v.b ? 1 : 0;
        else g.init = v.i;
        APUSH(em->m->globals, g);
        map_put(em->static_globals, ptr_key(d),
                (void *)(uintptr_t)ALEN(em->m->globals));
    }
    em->cur_mod = saved;
    return true;
}

// a const folds inline; a static reads its global(s)
void emit_static_read(Em *em, Node *n, Sem *s) {
    Node *d = s->konst;
    if (d->kind == ND_CONST) {
        CkCv v;
        if (!ck_const_value(d, &v)) {
            diag_err(n->span, "emit: const '%s' did not fold",
                     sym_str(d->u.konst.name));
            em->bad = true;
            return;
        }
        Ty *t = d->u.konst.ty;
        if (v.kind == 3) {
            u32 off = pool_add(em, v.s, v.slen);
            e(em, OP_I32_CONST, POOL_BASE + off);
            e(em, OP_I32_CONST, v.slen);
            return;
        }
        if (v.kind == 1) {
            // f32 const: the (float) truncation is semantic, kept
            if (t && t->kind == TY_F32)
                ef(em, OP_F32_CONST, (double)(float)v.f);
            else ef(em, OP_F64_CONST, v.f);
            return;
        }
        // ints/bools: the lane picks the const width
        if (lane_of(t) == VT_I64)
            e(em, OP_I64_CONST, v.kind == 2 ? (u64)(v.b ? 1 : 0) : v.i);
        else
            e(em, OP_I32_CONST, v.kind == 2 ? (u32)(v.b ? 1 : 0)
                                          : (u32)v.i);
        return;
    }
    // a static: global.get per lane
    void *hit = map_get(em->static_globals, ptr_key(d));
    if (!hit) {
        diag_err(n->span, "emit: static '%s' has no storage",
                 sym_str(d->u.konst.name));
        em->bad = true;
        return;
    }
    u32 base = (u32)(uintptr_t)hit - 1;
    Ty *t = d->u.konst.ty;
    if (t && t->kind == TY_STRING) {
        // a managed read is a +1: every consumer of the expression
        // releases (a slice's tail, an assignment's move), so the
        // pair must arrive owned. The bare global pair once read
        // UNRETAINED — a static sliced in a loop released the
        // static's own string out from under the global (a pool
        // literal survived by the pool guard; a stored heap
        // string dangled into the next round). sretain is the
        // pool-guarded form.
        e(em, OP_GLOBAL_GET, base);
        e(em, OP_CALL, k_ids.sretain);
        e(em, OP_GLOBAL_GET, base + 1);
        return;
    }
    e(em, OP_GLOBAL_GET, base);
}


void emit_expr(Em *em, Node *n) {
    Sem *s = sem_of(n);
    Ty *t = s ? s->ty : NULL;
    // D1 §32.1's container cut retired the deep-dyn refusal: a
    // dyn under a container former is the pair riding as an
    // ordinary ref (row width 1, the rc discipline above), and a
    // bare dyn expression materializes at its coercion seats (the
    // let, the call arg) — nothing between them refuses
    ValType lane = lane_of(t);
    // W.0.2.3h h4 (§27-2): the Atomic slot's intrinsic surface —
    // the checker's atomic_op id drives a direct emission (the
    // cast family's own shape: no callee exists to call).
    // h4's Shared tail (§27-1) rides ids 7-8; E2's futex pair
    // rides 9/10 inside emit_atomic (the Atomic slot's family)
    if (s && s->atomic_op) {
        if (s->atomic_op >= 7 && s->atomic_op <= 8)
            emit_shared(em, n, s, t);
        else emit_atomic(em, n, s, t);
        return;
    }
    switch (n->kind) {
    case ND_INT:
        if (lane == VT_I64) e(em, OP_I64_CONST, n->u.lit.ival);
        else e(em, OP_I32_CONST, (u64)(u32)(i32)n->u.lit.ival);
        return;
    case ND_FLOAT:
        // f32 lane: the (float) truncation is semantic, kept
        if (lane == VT_F32)
            ef(em, OP_F32_CONST, (double)(float)n->u.lit.fval);
        else ef(em, OP_F64_CONST, n->u.lit.fval);
        return;
    case ND_BOOL:
        e(em, OP_I32_CONST, n->u.lit.bval ? 1 : 0);
        return;
    case ND_STRING: {
        u32 off = pool_add(em, n->u.lit.sval, n->u.lit.slen);
        e(em, OP_I32_CONST, POOL_BASE + off);
        e(em, OP_I32_CONST, n->u.lit.slen);
        return;
    }
    case ND_PATH: {
        if (s && s->variant && s->enum_decl) {
            // a unit variant value: its tag + the zeroed row
            emit_unit_variant(em, s);
            return;
        }
        if (s && s->konst) {
            emit_static_read(em, n, s);
            return;
        }
        // a named fn in VALUE position (defect 18): the trampoline's
        // table slot with the capture-free box 0
        if (s && s->fn && !s->local && s->ty && s->ty->kind == TY_FN) {
            if (!emit_fn_is_valueable(em, s->fn)) {
                diag_err(n->span, "emit: '%s' cannot be taken as a value "
                         "(anchors desugar at call sites; generics and "
                         "variadics land with H1.20)",
                         fn_display_name(s->fn));
                em->bad = true;
                return;
            }
            u32 fslot = emit_fnref_slot(em, s->fn);
            if (!fslot) {
                diag_err(n->span, "emit: fn value without a slot "
                         "(pre-scan miss: '%s')", fn_display_name(s->fn));
                em->bad = true;
                return;
            }
            e(em, OP_I32_CONST, fslot);
            e(em, OP_I32_CONST, 0);
            return;
        }
        if (!s || !s->local || !s->loc) {
            diag_err(n->span, "emit: unresolvable name");
            em->bad = true;
            return;
        }
        {
            // inside a closure, captured bindings load from the box
            u32 cap_off, cap_idx;
            if (emit_capture_info(em, s->loc, &cap_off, &cap_idx)) {
                emit_capture_read(em, s->loc, cap_off);
                return;
            }
        }
        u32 base = slot_of(em, s->loc);
        if (ty_is_buf(s->loc->ty)) {
            // a buffer binding: retain runs between ptr and len
            e(em, OP_LOCAL_GET, base);
            e(em, OP_CALL, k_ids.sretain);
            e(em, OP_LOCAL_GET, base + 1);
            return;
        }
        // a weak binding: one lane, and wretain replaces the push
        // (it preserves its argument — the copy owns a wrc +1)
        if (t && t->kind == TY_WEAK) {
            e(em, OP_LOCAL_GET, base);
            e(em, OP_CALL, k_ids.wretain);
            return;
        }
        {
            // THE ZERO-LANE READ (the session-154 validate find): a
            // unit binding rides no lane, so reading it pushes
            // NOTHING — the old unconditional get left an i32 on
            // the stack wherever a `()` value was read (the
            // `Vec[()]`/`Map[K,()]` family's imbalance)
            int nsl0 = slots_of_ty(em, s->loc->ty);
            if (nsl0 == 0) return;
        }
        e(em, OP_LOCAL_GET, base);
        int nsl = slots_of_ty(em, s->loc->ty);
        for (int k = 1; k < nsl; k++) e(em, OP_LOCAL_GET, base + k);
        // reading an rc binding copies: the expression owns +1
        // (a Shared binding's +1 rides the atomic twin — §27-1)
        if (t && ty_is_rc(em, t)) e(em, OP_CALL, k_keep_of(t));
        // the S1.3 conversion: an enum binding read owns its
        // payload +1s — the tag-dispatched retain over the source
        // slots counts for the lanes just pushed
        if (ty_is_managed_enum(em, t))
            emit_enum_ref_walk(em, t, base, true);
        // the inline-aggregate conversion: a tuple/array binding
        // read owns its managed elements' +1s (the law-6 revisit —
        // the tag-less walk over the source slots)
        if (ty_agg_managed(em, t))
            emit_agg_ref_walk(em, t, base, true);
        return;
    }
    case ND_BINARY: {
        BinOp op = n->u.binary.op;
        if (op == OP_AND || op == OP_OR) {
            // AND: lhs ? rhs : false    OR: lhs ? true : rhs
            emit_expr(em, n->u.binary.l);
            ebt(em, OP_IF, VT_I32);
            if (op == OP_AND) emit_expr(em, n->u.binary.r);
            else e(em, OP_I32_CONST, 1);
            e(em, OP_ELSE, 0);
            if (op == OP_AND) e(em, OP_I32_CONST, 0);
            else emit_expr(em, n->u.binary.r);
            e(em, OP_END, 0);
            return;
        }
        // a visible impl Eq replaces the default entirely (§15):
        // a == b is a.eq(b); != is its negation
        if ((op == OP_EQ || op == OP_NE) && s->fn) {
            emit_impl_method_call2(em, n, s->fn, false);
            if (op == OP_NE) e(em, OP_I32_EQZ, 0);
            return;
        }
        // enum == / !=: slotwise through the payload lanes (emit_enum)
        if (op == OP_EQ || op == OP_NE) {
            Sem *ls2 = sem_of(n->u.binary.l);
            Ty *et = ls2 ? ls2->ty : NULL;
            if (et && ty_is_enum_inst(em, et)) {
                emit_enum_eq(em, n, op == OP_NE);
                return;
            }
            if (et && et->kind == TY_TUPLE) {
                // W.0.2.3b: slotwise elementwise through the row lanes
                emit_tuple_eq(em, n, op == OP_NE);
                return;
            }
            if (et && et->kind == TY_ARRAY) {
                // W.0.2.3c: positionwise through the row lanes
                emit_array_eq(em, n, op == OP_NE);
                return;
            }
        }
        Ty *lt = sem_of(n->u.binary.l) ? sem_of(n->u.binary.l)->ty : NULL;
        // a visible impl Ord carries <: a<b is a.lt(b), a>b is
        // b.lt(a), a<=b is !(b.lt(a)), a>=b is !(a.lt(b)) (§15)
        if ((op == OP_LT || op == OP_LE || op == OP_GT || op == OP_GE)
            && s->fn && lt && lt->kind == TY_APP) {
            bool swap = op == OP_GT || op == OP_LE;
            emit_impl_method_call2(em, n, s->fn, swap);
            if (op == OP_LE || op == OP_GE) e(em, OP_I32_EQZ, 0);
            return;
        }
        // buffers: + concatenates (a fresh counted block)
        if (op == OP_ADD && ty_is_buf(lt)) {
            emit_concat(em, n);
            return;
        }
        // buffers: content equality through k.strequal
        if ((op == OP_EQ || op == OP_NE) && ty_is_buf(lt)) {
            emit_pair_eq(em, n, op == OP_NE);
            return;
        }
        // struct references: slotwise — inline when scalar-only,
        // the iterative engine otherwise (B7.5)
        if ((op == OP_EQ || op == OP_NE) && lt && ty_is_rc(em, lt)) {
            emit_struct_eq(em, n, op == OP_NE);
            return;
        }
        emit_expr(em, n->u.binary.l);
        emit_expr(em, n->u.binary.r);
        // comparisons produce bool (i32) — the OPERAND lane picks
        // the instruction; arithmetic lanes equal the result's
        ValType lane2 = bin_is_cmp(op) ? lane_of(lt) : lane;
        bool int_lane = lane2 == VT_I32 || lane2 == VT_I64;
        bool uns = ty_is_unsigned(lt);
        if (int_lane && (op == OP_DIV || op == OP_MOD)) {
            if (uns) {
                emit_divmod_uns(em, n, op, lane2);
                return;
            }
            emit_divmod(em, n, op, lane2);
            return;
        }
        if (int_lane && (op == OP_SHL || op == OP_SHR)
            && ty_int_bits(lt)) {
            // the shift count masks by the LEFT operand's width
            e(em, OP_I32_CONST, ty_int_bits(lt) - 1);
            e(em, OP_I32_AND, 0);
        }
        e(em, bin_wop(op, lane2, uns), 0);
        emit_narrow_wrap(em, int_lane ? t : NULL);
        return;
    }
    case ND_UNARY: {
        Ty *ot = sem_of(n->u.unary.opnd)
                 ? sem_of(n->u.unary.opnd)->ty : NULL;
        emit_expr(em, n->u.unary.opnd);
        switch (n->u.unary.op) {
        case UN_NEG:
            // multiply by -1: two's-complement total (MIN safe; the
            // narrow wrap folds MIN*-1 back into range)
            if (lane == VT_F32) ef(em, OP_F32_CONST, -1.0);
            else if (lane == VT_F64) ef(em, OP_F64_CONST, -1.0);
            else if (lane == VT_I64) e(em, OP_I64_CONST, (u64)(i64)-1);
            else e(em, OP_I32_CONST, (u64)(u32)(i32)-1);
            if (lane == VT_F32) e(em, OP_F32_MUL, 0);
            else if (lane == VT_F64) e(em, OP_F64_MUL, 0);
            else if (lane == VT_I64) e(em, OP_I64_MUL, 0);
            else e(em, OP_I32_MUL, 0);
            emit_narrow_wrap(em, ot);
            return;
        case UN_NOT: e(em, OP_I32_EQZ, 0); return;
        case UN_BITNOT:
            e(em, lane == VT_I64 ? OP_I64_CONST : OP_I32_CONST,
              lane == VT_I64 ? (u64)(i64)-1 : (u64)(u32)(i32)-1);
            e(em, lane == VT_I64 ? OP_I64_XOR : OP_I32_XOR, 0);
            // signed lanes stay sign-extended through ^-1; unsigned
            // narrow lanes need the zero mask back
            if (ty_is_unsigned(ot)) emit_narrow_wrap(em, ot);
            return;
        }
        return;
    }
    case ND_CALL:
    case ND_METHOD:
        emit_call(em, n);
        return;
    case ND_IF: {
        // comptime pruning rides the checker's liveness mark (the
        // value form folds to its live branch's value — the dead
        // branch and the condition were never checked, so emitting
        // them walks Sem-less nodes; defect 88)
        Sem *cs = sem_of(n);
        if (cs && (cs->comptime_live == 1 || cs->comptime_live == -1)) {
            Node *live_blk = cs->comptime_live == 1 ? n->u.if_.then_blk
                                                    : n->u.if_.else_blk;
            if (!live_blk) return;   // no else: the value is unit
            if (live_blk->kind == ND_IF) { emit_expr(em, live_blk); return; }
            bool unit2 = !t || t->kind == TY_UNIT || t->kind == TY_ERR;
            if (unit2) emit_block_void(em, live_blk);
            else emit_block_res(em, live_blk, EM_NO_RES, NULL);
            return;
        }
        bool unit = !t || t->kind == TY_UNIT || t->kind == TY_ERR;
        // multi-slot values (pairs, enum rows) route through a result
        // temp: wasm blocks carry at most one inline result lane
        if (!unit && slots_of_ty(em, t) > 1) {
            emit_if_value(em, n);
            return;
        }
        emit_expr(em, n->u.if_.cond);
        if (unit) ebtv(em, OP_IF);
        else ebt(em, OP_IF, lane_of(t));
        frame_open(em, 2, SYM_NONE);   // a label level: break counts it
        if (unit) emit_block_void(em, n->u.if_.then_blk);
        else emit_block_res(em, n->u.if_.then_blk, EM_NO_RES, NULL);
        if (n->u.if_.else_blk) {
            e(em, OP_ELSE, 0);
            if (n->u.if_.else_blk->kind == ND_IF) emit_expr(em, n->u.if_.else_blk);
            else if (unit) emit_block_void(em, n->u.if_.else_blk);
            else emit_block_res(em, n->u.if_.else_blk, EM_NO_RES, NULL);
        }
        e(em, OP_END, 0);
        frame_close(em);
        return;
    }
    case ND_WHILE:
        emit_while(em, n);
        return;
    case ND_LOOP: {
        // B3: a value-loop parks its breaks into result slots and
        // loads them as the expression's value; a unit loop keeps
        // the statement form
        Sem *ls = sem_of(n);
        Ty *lt = ls ? ls->ty : NULL;
        if (!lt || lt->kind == TY_UNIT || lt->kind == TY_ERR) {
            emit_loop(em, n);
            return;
        }
        u32 rs = new_slots_for(em, lt);
        ebtv(em, OP_BLOCK);
        frame_open(em, 0, SYM_NONE);
        ebtv(em, OP_LOOP);
        frame_open(em, 1, n->u.loop_.label);
        em->frames[em->nframes - 1].res_slot = rs;
        em->frames[em->nframes - 1].res_ty = lt;
        emit_block_void(em, n->u.loop_.body);
        e(em, OP_BR, 0);
        e(em, OP_END, 0);
        frame_close(em);
        e(em, OP_END, 0);
        frame_close(em);
        for (int k = 0; k < slots_of_ty(em, lt); k++)
            e(em, OP_LOCAL_GET, rs + k);
        return;
    }
    case ND_BLOCK:
        emit_block_res(em, n, EM_NO_RES, NULL);
        return;
    case ND_STRUCT_LIT: {
        Sem *ls = sem_of(n);
        Node *decl = ls ? ls->item : NULL;
        if (!decl || decl->kind != ND_STRUCT) {
            diag_err(n->span, "emit: struct literal without resolution");
            em->bad = true;
            return;
        }
        Layout *L = layout_of(em, decl, ls->home, ls->ty);
        if (!L) return;
        // W.R19 B4: the record update's base — evaluated exactly
        // once into its own slot; every unlisted field copies from
        // it (managed fields retained: a field READ yields +1, the
        // ordinary field-read law), the listed ones replace. The
        // enum-row lane refused at check (the copy's retain walks
        // by tag)
        u32 base_slot = 0;
        bool has_base = n->u.agg.base != NULL;
        // the base's two representations: an ALL-SCALAR aggregate
        // let-local parks its fields in frame temps (the W.R3 law)
        // and the copies read the temps directly; anything else is a
        // heap ref and the copies load by offset
        FrameSlot *bfs = NULL;
        if (has_base && n->u.agg.base->kind == ND_PATH
            && ALEN(n->u.agg.base->u.path.segs) == 1)
            bfs = fs_active(em, n->u.agg.base->u.path.segs[0]);
        bool base_slotted = bfs != NULL;
        if (has_base && !base_slotted) {
            emit_expr(em, n->u.agg.base);
            base_slot = new_slot(em, ty_new(TY_I32));
            e(em, OP_LOCAL_SET, base_slot);
        }
        // alloc (zero-fresh: rc 0), stamp the vtable record's
        // offset at +8 (§1.6: record L->walker; its drop seat
        // holds the walker's table index)
        e(em, OP_I32_CONST, L->size);
        e(em, OP_CALL, k_ids.alloc);
        u32 p = new_slot(em, ty_new(TY_I32));
        e(em, OP_LOCAL_SET, p);
        e(em, OP_LOCAL_GET, p); e(em, OP_I32_CONST, 8); e(em, OP_I32_ADD, 0);
        e(em, OP_I32_CONST, K_VT_BASE + K_VT_REC * L->walker);
        e(em, OP_I32_STORE, 0);
        e(em, OP_LOCAL_GET, p);   // the reference flows to the fields
        // the base's unlisted fields copy FIRST (the listed ones
        // replace afterwards — the law's "explicit initializers
        // then replace the corresponding copied fields")
        if (has_base && base_slotted) {
            // the slotted copy: the field's temp IS the value (the
            // let parked it +1); the scalars store lane-correct
            for (usize k = 0; k < ALEN(decl->u.struct_.fields); k++) {
                Field *f = &decl->u.struct_.fields[k];
                bool listed = false;
                for (usize i = 0; i < ALEN(n->u.agg.fnames); i++)
                    if (sym_eq(n->u.agg.fnames[i], f->name)) listed = true;
                if (listed) continue;
                u32 fi = field_index(decl, f);
                Ty *hty = L->ftys ? L->ftys[fi] : f->ty;
                if (hty->kind == TY_F64) {
                    // an f64 temp parks the bit pattern one slot
                    // wide: reinterpret at the store (the literal's
                    // own f64 lane law)
                    e(em, OP_LOCAL_GET, p);
                    e(em, OP_I32_CONST, L->offs[fi]);
                    e(em, OP_I32_ADD, 0);
                    e(em, OP_LOCAL_GET, bfs->temps[fi]);
                    e(em, OP_I64_REINTERPRET_F64, 0);
                    e(em, OP_I64_STORE, 0);
                    continue;
                }
                e(em, OP_LOCAL_GET, p);
                e(em, OP_I32_CONST, L->offs[fi]);
                e(em, OP_I32_ADD, 0);
                e(em, OP_LOCAL_GET, bfs->temps[fi]);
                if (hty->kind == TY_I64 || hty->kind == TY_U64) {
                    e(em, OP_I64_STORE, 0);
                } else if (hty->kind == TY_F32) {
                    e(em, OP_F32_STORE, 0);
                } else {
                    e(em, OP_I32_STORE, 0);
                }
            }
        }
        if (has_base && !base_slotted) {
            for (usize k = 0; k < ALEN(decl->u.struct_.fields); k++) {
                Field *f = &decl->u.struct_.fields[k];
                bool listed = false;
                for (usize i = 0; i < ALEN(n->u.agg.fnames); i++)
                    if (sym_eq(n->u.agg.fnames[i], f->name)) listed = true;
                if (listed) continue;
                u32 fi = field_index(decl, f);
                u32 off = L->offs[fi];
                Ty *hty = L->ftys ? L->ftys[fi] : f->ty;
                bool managed = ty_is_rc(em, hty);
                // the load reads the BASE; the stores write the new
                e(em, OP_LOCAL_GET, base_slot);
                e(em, OP_I32_CONST, off);
                e(em, OP_I32_ADD, 0);
                if (slots_of_ty(em, hty) > 1) {
                    // the two-lane row: the pointer lane retains (a
                    // field read yields +1 — the kernel's retain
                    // consumes the loaded ptr and yields the
                    // retained one), the length lane copies
                    e(em, OP_I32_LOAD, 0);
                    if (managed) e(em, OP_CALL, k_ids.retain);
                    u32 r0 = new_slot(em, ty_new(TY_I32));
                    e(em, OP_LOCAL_SET, r0);
                    e(em, OP_LOCAL_GET, p);
                    e(em, OP_I32_CONST, off);
                    e(em, OP_I32_ADD, 0);
                    e(em, OP_LOCAL_GET, r0);
                    e(em, OP_I32_STORE, 0);
                    e(em, OP_LOCAL_GET, base_slot);
                    e(em, OP_I32_CONST, off + 4);
                    e(em, OP_I32_ADD, 0);
                    e(em, OP_I32_LOAD, 0);
                    u32 r1 = new_slot(em, ty_new(TY_I32));
                    e(em, OP_LOCAL_SET, r1);
                    e(em, OP_LOCAL_GET, p);
                    e(em, OP_I32_CONST, off + 4);
                    e(em, OP_I32_ADD, 0);
                    e(em, OP_LOCAL_GET, r1);
                    e(em, OP_I32_STORE, 0);
                } else if (hty->kind == TY_I64 || hty->kind == TY_U64) {
                    e(em, OP_I64_LOAD, 0);
                    u32 v = new_slot(em, ty_new(TY_I64));
                    e(em, OP_LOCAL_SET, v);
                    e(em, OP_LOCAL_GET, p);
                    e(em, OP_I32_CONST, off);
                    e(em, OP_I32_ADD, 0);
                    e(em, OP_LOCAL_GET, v);
                    e(em, OP_I64_STORE, 0);
                } else if (hty->kind == TY_F64) {
                    e(em, OP_F64_LOAD, 0);
                    u32 v = new_slot(em, ty_new(TY_F64));
                    e(em, OP_LOCAL_SET, v);
                    e(em, OP_LOCAL_GET, p);
                    e(em, OP_I32_CONST, off);
                    e(em, OP_I32_ADD, 0);
                    e(em, OP_LOCAL_GET, v);
                    e(em, OP_I64_REINTERPRET_F64, 0);
                    e(em, OP_I64_STORE, 0);
                } else if (hty->kind == TY_F32) {
                    e(em, OP_F32_LOAD, 0);
                    u32 v = new_slot(em, ty_new(TY_F32));
                    e(em, OP_LOCAL_SET, v);
                    e(em, OP_LOCAL_GET, p);
                    e(em, OP_I32_CONST, off);
                    e(em, OP_I32_ADD, 0);
                    e(em, OP_LOCAL_GET, v);
                    e(em, OP_F32_STORE, 0);
                } else {
                    e(em, OP_I32_LOAD, 0);
                    if (managed) e(em, OP_CALL, k_ids.retain);
                    u32 v = new_slot(em, ty_new(TY_I32));
                    e(em, OP_LOCAL_SET, v);
                    e(em, OP_LOCAL_GET, p);
                    e(em, OP_I32_CONST, off);
                    e(em, OP_I32_ADD, 0);
                    e(em, OP_LOCAL_GET, v);
                    e(em, OP_I32_STORE, 0);
                }
            }
        }
        // fields: eval (+1 owned), store, keep ptr on top
        for (usize i = 0; i < ALEN(n->u.agg.fvals); i++) {
            Field *hit = NULL;
            for (usize k = 0; k < ALEN(decl->u.struct_.fields); k++)
                if (sym_eq(decl->u.struct_.fields[k].name, n->u.agg.fnames[i]))
                    hit = &decl->u.struct_.fields[k];
            if (!hit) continue;
            u32 fi = field_index(decl, hit);
            u32 off = L->offs[fi];   // layouts already include the header
            Ty *hty = L->ftys ? L->ftys[fi] : hit->ty;
            u32 sp = new_slot(em, ty_new(TY_I32));   // sp: the struct ptr,
            e(em, OP_LOCAL_SET, sp);                 // re-parked per field
            emit_expr(em, n->u.agg.fvals[i]);   // +1 if rc
            u32 v = new_slots_for(em, hty);
            emit_store_local(em, v, hty);
            // addr, then the value, width-correct store
            if (slots_of_ty(em, hty) > 1) {
                emit_row_store(em, sp, off, v, hty);
            } else if (hty->kind == TY_F64) {
                // an f64 lane parks in an 8-byte slot: store the
                // BIT PATTERN (i64.reinterpret_f64) — a raw f64
                // through i64.store is invalid wasm (the lenient
                // interpreter hid this until the validate leg)
                e(em, OP_LOCAL_GET, sp);
                e(em, OP_I32_CONST, off);
                e(em, OP_I32_ADD, 0);
                e(em, OP_LOCAL_GET, v);
                e(em, OP_I64_REINTERPRET_F64, 0);
                e(em, OP_I64_STORE, 0);
            } else if (hty->kind == TY_I64 || hty->kind == TY_U64) {
                e(em, OP_LOCAL_GET, sp);
                e(em, OP_I32_CONST, off);
                e(em, OP_I32_ADD, 0);
                e(em, OP_LOCAL_GET, v);
                e(em, OP_I64_STORE, 0);
            } else if (hty->kind == TY_F32) {
                e(em, OP_LOCAL_GET, sp);
                e(em, OP_I32_CONST, off);
                e(em, OP_I32_ADD, 0);
                e(em, OP_LOCAL_GET, v);
                e(em, OP_F32_STORE, 0);
            } else {
                e(em, OP_LOCAL_GET, sp);
                e(em, OP_I32_CONST, off);
                e(em, OP_I32_ADD, 0);
                e(em, OP_LOCAL_GET, v);
                e(em, OP_I32_STORE, 0);
            }
            e(em, OP_LOCAL_GET, sp);   // the reference again for the next field
        }
        // zero-safe omitted fields read zero (the kernel zero-fills)
        if (t && ty_is_rc(em, t))
            e(em, OP_CALL, k_ids.retain);   // expressions yield +1
        return;
    }
    case ND_FIELD:
        emit_field_read(em, n, false);
        return;
    case ND_MATCH:
        emit_match(em, n, true);
        return;
    case ND_WEAK_FROM: {
        // the view owns a wrc +1; the operand's rc +1 returns
        u32 p2 = new_slot(em, ty_new(TY_I32));
        emit_expr(em, n->u.expr1);
        e(em, OP_LOCAL_SET, p2);
        e(em, OP_LOCAL_GET, p2);
        e(em, OP_CALL, k_ids.wretain);   // preserves the view ptr
        e(em, OP_LOCAL_GET, p2);
        e(em, OP_CALL, k_ids.release);   // the operand's rc +1 back
        return;
    }
    case ND_WEAK_NONE: {
        // W.weak cut 2a: the null view — the 0 handle in the same
        // slot shape (retain/release on 0 are the pool-guard's own
        // no-ops; w.get() answers None through the existing
        // sentinel law)
        u32 p2 = new_slot(em, ty_new(TY_I32));
        e(em, OP_I32_CONST, 0);
        e(em, OP_LOCAL_SET, p2);
        e(em, OP_LOCAL_GET, p2);
        return;
    }
    case ND_Q:
        emit_q(em, n);
        return;
    case ND_INDEX:
        emit_index(em, n);
        return;
    case ND_SLICE:
        emit_slice(em, n);
        return;
    case ND_MAKE:
        emit_make(em, n);
        return;
    case ND_SLICE_LIT:
        // W.0.2.3c: an array-typed list literal parks lanes, no heap
        if (sem_of(n) && sem_of(n)->ty
            && sem_of(n)->ty->kind == TY_ARRAY) {
            emit_array_lit(em, n);
            return;
        }
        emit_slice_lit(em, n);
        return;
    case ND_ARRAY_REP:
        emit_array_rep(em, n);
        return;
    case ND_TUPLE:
        emit_tuple_lit(em, n);
        return;
    case ND_TUP_IX:
        emit_tuple_ix(em, n);
        return;
    case ND_CLOSURE:
        emit_closure_value(em, n);
        return;
    case ND_PANIC: {
        // the divergence expression: message (string pair) then the
        // kernel panic (one stderr line, exit 101) — never returns
        emit_expr(em, n->u.expr1);
        e(em, OP_CALL, k_ids.panic);
        e(em, OP_UNREACHABLE, 0);
        return;
    }
    case ND_AS: {
        if (emit_enum_as_tag(em, n)) return;   // enum as i32: the tag
        emit_expr(em, n->u.as_.expr);
        Ty *from = sem_of(n->u.as_.expr) ? sem_of(n->u.as_.expr)->ty : NULL;
        Ty *to = n->u.as_.to;
        ValType fl = lane_of(from), tl = lane_of(to);
        bool to_float = tl == VT_F32 || tl == VT_F64;
        // int -> int first: land on the target lane, then wrap into
        // the target width (truncating two's complement, spec §3)
        if (fl == VT_I64 && tl == VT_I32) e(em, OP_I32_WRAP_I64, 0);
        else if (fl == VT_I32 && tl == VT_I64)
            e(em, ty_is_unsigned(from) ? OP_I64_EXTEND_I32_U
                                       : OP_I64_EXTEND_I32_S, 0);
        else if (fl == tl && !to_float) {
            // same lane: bits pass, then narrow-wrap below
        } else {
            // the float crossings
            if (fl == VT_I32 && tl == VT_F32)
                e(em, ty_is_unsigned(from) ? OP_F32_CONVERT_U_I32
                                           : OP_F32_CONVERT_S_I32, 0);
            else if (fl == VT_I64 && tl == VT_F32)
                e(em, ty_is_unsigned(from) ? OP_F32_CONVERT_U_I64
                                           : OP_F32_CONVERT_S_I64, 0);
            else if (fl == VT_I32 && tl == VT_F64)
                e(em, ty_is_unsigned(from) ? OP_F64_CONVERT_U_I32
                                           : OP_F64_CONVERT_S_I32, 0);
            else if (fl == VT_I64 && tl == VT_F64)
                e(em, ty_is_unsigned(from) ? OP_F64_CONVERT_U_I64
                                           : OP_F64_CONVERT_S_I64, 0);
            else if (fl == VT_F32 && tl == VT_I32) e(em, OP_I32_TRUNC_SAT_F32, 0);
            else if (fl == VT_F64 && tl == VT_I32) e(em, OP_I32_TRUNC_SAT_F64, 0);
            else if (fl == VT_F32 && tl == VT_F64) e(em, OP_F64_PROMOTE_F32, 0);
            else if (fl == VT_F64 && tl == VT_F32) e(em, OP_F32_DEMOTE_F64, 0);
            else if (fl == VT_F32 && tl == VT_I64) e(em, OP_I64_TRUNC_SAT_F32, 0);
            else if (fl == VT_F64 && tl == VT_I64) e(em, OP_I64_TRUNC_SAT_F64, 0);
            return;   // float targets carry no width wrap
        }
        emit_narrow_wrap(em, to);
        return;
    }
    default:
        diag_err(n->span, "emit: expression form lands with a later wave");
        em->bad = true;
        return;
    }
}

// PERF I4 — the field-read/temp-death elision seat (row I4 on P3's
// evidence: hashwalk's put path rode ~84% rc kernel traffic, and
// the dominant class was this one). Two net-zero pairs ride every
// struct-field read; each is provable with NO user code between
// its halves (assignment is a statement, so a binding cannot move
// or die mid-expression, and the kernels keep/release without
// calling back):
//
// (1) THE RECEIVER-BORROW PAIR: a plain single-segment local
//     receiver's read keeps (+1) only so this load can address it,
//     and the load's tail releases (-1). The pair nets zero — the
//     read emits local.get alone and the tail's release skips
//     (the index lane's borrow_pair twin, emit_str.c).
//
// (2) THE READ-TEMP PAIR (want_no_keep): when the consuming seat —
//     len()'s operand law, or the bare statement discard — takes
//     the value, consumes it, and unconditionally releases the
//     parked copy with no user code in between, that death is the
//     field copy's own +1 coming back: keep and death net zero and
//     both skip. The value's lanes still land on the stack; the
//     FR_NO_KEEP answer tells the caller its own death must skip.
//
// A missed escape here would be a premature free, so the predicate
// stays LOCAL — one expression, the pair's halves emitted by this
// one function — never statistical. Frame-slot receivers, unit
// variants, consts/statics, weak/fn fields and the managed
// enum/aggregate walks keep their ordinary pairs (FR_KEPT).
//
// Returns FR_NOT_FIELD (nothing emitted — the caller falls back to
// emit_expr + its own death), FR_NO_KEEP (emitted, NO +1 on the
// stack — the caller's death skips), FR_KEPT (emitted, +1 owned —
// the caller's death stays).
int emit_field_read(Em *em, Node *n, bool want_no_keep) {
    if (!n || n->kind != ND_FIELD) return FR_NOT_FIELD;
    Sem *fs = sem_of(n);
    Ty *t = fs ? fs->ty : NULL;
    // W.R3: a field read off a frame-slotted binding is a
    // local.get of its temp (the checker marked every use)
    if (n->u.field.recv && n->u.field.recv->kind == ND_PATH
        && ALEN(n->u.field.recv->u.path.segs) == 1
        && fs && fs->field) {
        FrameSlot *fse = fs_active(em, n->u.field.recv->u.path.segs[0]);
        if (fse) {
            u32 fi = field_index(fse->decl, (Field *)fs->field);
            if (fi < fse->nfields) {
                e(em, OP_LOCAL_GET, fse->temps[fi]);
                return FR_KEPT;
            }
        }
    }
    if (fs && fs->variant && fs->enum_decl) {
        // Enum.Unit through the dotted shape — a unit variant value
        emit_unit_variant(em, fs);
        return FR_KEPT;
    }
    if (fs && fs->konst) {
        // a module binding's const through the field shape:
        // `use m;` then m.const — reads like any const (folds
        // at its read)
        emit_static_read(em, n, fs);
        return FR_KEPT;
    }
    if (!fs || !fs->field || !fs->ty) {
        diag_err(n->span, "emit: field access without resolution");
        em->bad = true;
        return FR_KEPT;
    }
    // THE READ-TEMP PAIR (pair 2): honored for the two counted
    // classes only — the buffer pair's sretain and the rc ref's
    // keep. Weak views, fn boxes and the enum/aggregate walks
    // answer to different death laws and refuse the ask.
    bool no_keep = want_no_keep
                   && t && t->kind != TY_WEAK && t->kind != TY_FN
                   && !ty_is_managed_enum(em, t) && !ty_agg_managed(em, t)
                   && (ty_is_buf(t) || ty_is_rc(em, t));
    // the receiver is a reference; the field loads inline
    Sem *rs = sem_of(n->u.field.recv);
    // THE RECEIVER-BORROW ELISION (pair 1): the read's keep and
    // the tail's release net zero
    bool borrow_recv = false;
    if (n->u.field.recv->kind == ND_PATH
        && ALEN(n->u.field.recv->u.path.segs) == 1
        && rs && rs->local && rs->loc && rs->ty
        && ty_is_rc(em, rs->ty)) {
        u32 cap_off, cap_idx;
        if (!emit_capture_info(em, rs->loc, &cap_off, &cap_idx))
            borrow_recv = true;
    }
    if (borrow_recv) {
        // the plain local read's lanes, minus the keep — the read's
        // +1 existed only for this load (pair 1 above)
        u32 base = slot_of(em, rs->loc);
        int nsl = slots_of_ty(em, rs->loc->ty);
        for (int k = 0; k < nsl; k++) e(em, OP_LOCAL_GET, base + k);
    } else {
        emit_expr(em, n->u.field.recv);
    }
    // THE RESOLUTION LAW (2026-11-06): the checker's own stamps
    // answer FIRST — the annotation-stamped t->u.app.decl, then
    // the field's home module's own view — and only the
    // order-picking graph fallback last (a same-named decl pair
    // made it flip with module order and crash on the sentinel)
    Node *decl = NULL;
    if (rs && rs->ty && rs->ty->kind == TY_APP) {
        decl = rs->ty->u.app.decl;
        if (!decl && fs && fs->home)
            decl = ck_lookup_type(g_ck, fs->home, rs->ty->u.app.name)
                       ? ck_lookup_type(g_ck, fs->home,
                                        rs->ty->u.app.name)->decl
                       : NULL;
        if (!decl) {
            TypeSym *ts =
                ck_lookup_type_emit(g_ck, em->cur_mod, rs->ty->u.app.name);
            decl = ts ? ts->decl : NULL;
        }
    }
    if (!decl || decl->kind != ND_STRUCT) {
        if (!decl && rs && rs->ty && rs->ty->kind == TY_APP)
            diag_err(n->span, "emit: the receiver's type '%s' does not "
                     "resolve to one decl at emit — import it by name in "
                     "this module", sym_str(rs->ty->u.app.name));
        else
            diag_err(n->span, "emit: field on a non-struct");
        em->bad = true;
        return FR_KEPT;
    }
    Layout *L = layout_of(em, decl, fs->home, rs ? rs->ty : NULL);
    if (!L) return FR_KEPT;
    u32 fi = field_index(decl, (Field *)fs->field);
    if (fi == UINT32_MAX) {
        // the checker's Field* can belong to a different-but-equal
        // decl node than this re-derived one (module-identity
        // divergence); field names are unique within a struct, so
        // resolve by NAME — never index the layout with the
        // not-found sentinel (field_index answers UINT32_MAX, and
        // L->offs[UINT32_MAX] was a wild 16GiB-off read that only
        // surfaced at -O2 on module-order changes)
        for (usize i = 0; i < ALEN(decl->u.struct_.fields); i++)
            if (sym_eq(decl->u.struct_.fields[i].name,
                       ((Field *)fs->field)->name)) {
                fi = (u32)i;
                break;
            }
    }
    if (fi == UINT32_MAX) {
        diag_err(n->span, "emit: field '%s' not in the derived layout",
                 sym_str(((Field *)fs->field)->name));
        em->bad = true;
        return FR_KEPT;
    }
    u32 off = L->offs[fi];   // layouts already include the header
    u32 p = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, p);
    if (slots_of_ty(em, fs->ty) > 1) {
        // a multi-slot row (pair or enum): load slots parked, then
        // pushed in order
        u32 ln;
        ValType *fl = lanes_of_ty(em, fs->ty, &ln);
        u32 b = new_slots_for(em, fs->ty);
        for (u32 k = ln; k > 0; k--) {
            u32 bo = row_byte_offset(fl, ln, k - 1);
            e(em, OP_LOCAL_GET, p);
            e(em, OP_I32_CONST, off + bo);
            e(em, OP_I32_ADD, 0);
            e(em, row_load_op(fl[k - 1]), 0);
            e(em, OP_LOCAL_SET, b + k - 1);
        }
        if (ty_is_buf(fs->ty) && ln == 2) {
            // a buffer field: retain between the pair's pushes —
            // skipped under the read-temp elision (pair 2). The
            // keep PRESERVES its argument (it returns the ptr), so
            // the stack lands [ptr, len] both ways
            e(em, OP_LOCAL_GET, b);
            if (!no_keep) e(em, OP_CALL, k_ids.sretain);
            e(em, OP_LOCAL_GET, b + 1);
        } else {
            for (u32 k = 0; k < ln; k++) e(em, OP_LOCAL_GET, b + k);
            // the S1.3 conversion: an enum field read owns its
            // payload +1s (the walk over the parked row)
            if (ty_is_managed_enum(em, fs->ty))
                emit_enum_ref_walk(em, fs->ty, b, true);
            // the inline-aggregate conversion: a tuple/array
            // field read owns its managed elements' +1s
            if (ty_agg_managed(em, fs->ty))
                emit_agg_ref_walk(em, fs->ty, b, true);
        }
    } else {
        e(em, OP_LOCAL_GET, p); e(em, OP_I32_CONST, off); e(em, OP_I32_ADD, 0);
        switch (fs->ty->kind) {
        case TY_I64: case TY_U64: e(em, OP_I64_LOAD, 0); break;
        case TY_F64: e(em, OP_F64_LOAD, 0); break;
        case TY_F32: e(em, OP_F32_LOAD, 0); break;
        default: e(em, OP_I32_LOAD, 0); break;
        }
    }
    // the receiver's +1 was a temporary borrow for this load —
    // already skipped at the read under pair 1's elision
    if (rs && rs->ty && ty_is_rc(em, rs->ty) && !borrow_recv)
        e(em, OP_LOCAL_GET, p), e(em, OP_CALL, k_drop_of(rs->ty));
    // the field's +1 (a Shared-typed field rides the atomic
    // twin — §27-1) — skipped under pair 2's elision
    if (t && ty_is_rc(em, t) && !no_keep)
        e(em, OP_CALL, k_keep_of(t));
    // a weak field's read wretains (§1.4's pure-local law, the
    // element read's own twin — the binding's death wreleases,
    // so the read must own its +1)
    if (t && t->kind == TY_WEAK)
        e(em, OP_CALL, k_ids.wretain);
    return no_keep ? FR_NO_KEEP : FR_KEPT;
}

// ---- PERF P3 cut 1: the net-zero borrow-pair elision -------------------
// `let x = self.f;` with every use in the borrow set and the field never
// reassigned here: the read's +1 and the scope-death -1 net zero and both
// skip (std's hoisted probe handles are the shape). Conservative: the walk
// descends a WHITELIST of shapes — anything else (a match arm, a closure,
// a spawn, a slice op) refuses the mark for the whole fn; the use allowlist
// IS the emitter's borrow set (the index receiver, len's operand); a field
// assignment anywhere refuses (the pair is load-bearing in a fn that swaps
// the field — rehash keeps its pairs).

static bool borrow_walk(Node *n, Sym x, Sym f, bool x_ok, Node *self_let,
                        bool *x_rebind, bool *field_assign) {
    if (!n) return true;
    if (n == self_let) return true;   // the binding itself is not a use
    switch (n->kind) {
    case ND_PATH:
        if (ALEN(n->u.path.segs) == 1 && sym_eq(n->u.path.segs[0], x))
            return x_ok;
        return true;
    case ND_INT: case ND_FLOAT: case ND_BOOL: case ND_STRING:
        return true;
    case ND_BLOCK: {
        for (usize i = 0; i < ALEN(n->u.block.stmts); i++)
            if (!borrow_walk(n->u.block.stmts[i], x, f, false, self_let, x_rebind,
                             field_assign))
                return false;
        return borrow_walk(n->u.block.tail, x, f, false, self_let, x_rebind,
                           field_assign);
    }
    case ND_LET:
        if (n->u.let_.name.id && sym_eq(n->u.let_.name, x)) {
            *x_rebind = true;
            return false;
        }
        if (!borrow_walk(n->u.let_.init, x, f, false, self_let, x_rebind,
                         field_assign))
            return false;
        return borrow_walk(n->u.let_.else_blk, x, f, false, self_let, x_rebind,
                           field_assign);
    case ND_ASSIGN: {
        Node *lhs = n->u.assign.lhs;
        if (lhs && lhs->kind == ND_PATH && ALEN(lhs->u.path.segs) == 1
            && sym_eq(lhs->u.path.segs[0], x)) {
            *x_rebind = true;
            return false;
        }
        if (lhs && lhs->kind == ND_FIELD && lhs->u.field.name.id
            && sym_eq(lhs->u.field.name, f))
            *field_assign = true;
        // the lhs's own shape: an index store's receiver is a safe
        // seat (borrow_pair/park_pair), anything else disarms x
        bool lhs_ok = lhs && lhs->kind == ND_INDEX;
        if (lhs && !borrow_walk(lhs, x, f, lhs_ok, self_let,
                           x_rebind, field_assign))
            return false;
        return borrow_walk(n->u.assign.rhs, x, f, false, self_let, x_rebind,
                           field_assign);
    }
    case ND_EXPR_STMT:
    case ND_RETURN:
    case ND_UNSAFE:
        return borrow_walk(n->u.expr1, x, f, false, self_let, x_rebind,
                           field_assign);
    case ND_IF:
        if (!borrow_walk(n->u.if_.cond, x, f, false, self_let, x_rebind,
                         field_assign))
            return false;
        if (!borrow_walk(n->u.if_.then_blk, x, f, false, self_let, x_rebind,
                         field_assign))
            return false;
        return borrow_walk(n->u.if_.else_blk, x, f, false, self_let, x_rebind,
                           field_assign);
    case ND_WHILE:
    case ND_LOOP:
        if (n->u.loop_.cond
            && !borrow_walk(n->u.loop_.cond, x, f, false, self_let, x_rebind,
                            field_assign))
            return false;
        return borrow_walk(n->u.loop_.body, x, f, false, self_let, x_rebind,
                           field_assign);
    case ND_INDEX:
        // the receiver: a borrow/park seat on both the read and the
        // store paths; the index expression disarms x
        if (!borrow_walk(n->u.index.recv, x, f, true, self_let, x_rebind,
                         field_assign))
            return false;
        return borrow_walk(n->u.index.idx, x, f, false, self_let, x_rebind,
                           field_assign);
    case ND_CALL: {
        Node *callee = n->u.call.callee;
        if (callee && callee->kind == ND_PATH
            && ALEN(callee->u.path.segs) == 1
            && sym_eq(callee->u.path.segs[0], intern("len"))
            && ALEN(n->u.call.args) == 1)
            return borrow_walk(n->u.call.args[0], x, f, true, self_let, x_rebind,
                               field_assign);
        if (!borrow_walk(callee, x, f, false, self_let, x_rebind, field_assign))
            return false;
        for (usize i = 0; i < ALEN(n->u.call.args); i++)
            if (!borrow_walk(n->u.call.args[i], x, f, false, self_let, x_rebind,
                             field_assign))
                return false;
        return true;
    }
    case ND_METHOD:
        // x.len() rides the same builtin seat (the method form's
        // receiver is the operand); every other method disarms x
        if (sym_eq(n->u.method.name, intern("len"))
            && ALEN(n->u.method.args) == 0)
            return borrow_walk(n->u.method.recv, x, f, true, self_let, x_rebind,
                               field_assign);
        if (!borrow_walk(n->u.method.recv, x, f, false, self_let, x_rebind,
                         field_assign))
            return false;
        for (usize i = 0; i < ALEN(n->u.method.args); i++)
            if (!borrow_walk(n->u.method.args[i], x, f, false, self_let, x_rebind,
                             field_assign))
                return false;
        return true;
    case ND_BINARY:
        if (!borrow_walk(n->u.binary.l, x, f, false, self_let, x_rebind,
                         field_assign))
            return false;
        return borrow_walk(n->u.binary.r, x, f, false, self_let, x_rebind,
                           field_assign);
    case ND_VARIANT:
        // Option.Some(v) / Option.None — the ctor's args are OWNING
        // slots (x as a bare arg refuses through the disarmed walk);
        // the names are syms
        for (usize i = 0; i < ALEN(n->u.agg.fvals); i++)
            if (!borrow_walk(n->u.agg.fvals[i], x, f, false, self_let,
                             x_rebind, field_assign))
                return false;
        return true;
    case ND_UNARY:
        return borrow_walk(n->u.unary.opnd, x, f, false, self_let, x_rebind,
                           field_assign);
    case ND_AS:
        // a cast reads its operand and produces a scalar — the
        // operand walks disarmed (a bare handle cast refuses)
        return borrow_walk(n->u.as_.expr, x, f, false, self_let,
                           x_rebind, field_assign);
    case ND_FIELD:
        // x.f on a handle: excluded from cut 1's allowlist (the
        // emitter's field path has its own pair discipline; cut 1
        // keeps to the two proven borrow seats)
        if (!borrow_walk(n->u.field.recv, x, f, false, self_let, x_rebind,
                         field_assign))
            return false;
        return true;
    default:
        // match arms, closures, spawns, slices, struct literals,
        // tuples, the ?/as/panic family: any of these refuses the
        // mark for this fn (cut 1 stays to the proven shapes; a
        // wider walk rides a later cut with its own proofs)
        return false;
    }
}

// the let seat's predicate: the init is a direct field read of a
// one-segment local path, the field's type is a buffer pair, the
// binding is single-assignment with every use in the borrow set, and
// the fn never assigns the field nor holds a non-whitelisted construct
bool borrow_pair_elidable(Em *em, Node *let) {
    Node *init = let->u.let_.init;
    if (!init || init->kind != ND_FIELD) return false;
    if (!em->cur_fn || em->cur_fn->kind != ND_FN) return false;
    Node *body = em->cur_fn->u.fn.body;
    if (!body || body->kind != ND_BLOCK) return false;
    Node *recv = init->u.field.recv;
    if (!recv || recv->kind != ND_PATH || ALEN(recv->u.path.segs) != 1)
        return false;
    Sem *is = sem_of(init);
    Ty *it = is ? is->ty : NULL;
    if (!it || !ty_is_buf(it)) return false;
    if (!init->u.field.name.id) return false;
    Sem *ls = sem_of(let);
    Local *loc = ls ? ls->loc : NULL;
    if (!loc || !ty_is_buf(loc->ty)) return false;
    Sym x = let->u.let_.name;
    Sym f = init->u.field.name;
    bool x_rebind = false, field_assign = false;
    bool ok = borrow_walk(body, x, f, false, let, &x_rebind,
                          &field_assign);
    return ok && !x_rebind && !field_assign;
}

// W.R3: the innermost active frame-slot binding for a name
FrameSlot *fs_active(Em *em, Sym name) {
    for (usize i = em->nfs; i > 0; i--)
        if (sym_eq(em->fs[i - 1].name, name)) return &em->fs[i - 1];
    return NULL;
}
