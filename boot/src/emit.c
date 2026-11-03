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

static int slots_of(Ty *t) {
    return ty_is_pair(t) ? 2 : 1;
}

u32 new_slot(Em *em, Ty *t) {
    u32 base = em->nlocals_alloc;
    for (int i = 0; i < slots_of(t); i++) {
        ValType v = i == 0 ? lane_of(t) : VT_I32;
        APUSH(em->locals, v);
    }
    em->nlocals_alloc += slots_of(t);
    return base;
}

u32 slot_of(Em *em, Local *loc) {
    // values store slot+1: slot 0 must not read as absent
    void *cur = map_get(em->slots, ptr_key(loc));
    if (cur) return (u32)(uintptr_t)cur - 1;
    u32 base = new_slots_for(em, loc->ty);
    map_put(em->slots, ptr_key(loc), (void *)(uintptr_t)(base + 1));
    return base;
}

// ---- the string pool ------------------------------------------------------------------

#define POOL_BASE (em->pool_base)   // W.0.2.3g: past the vtable records

// Key by a full-content FNV-1a hash (hex) + length: two pooled strings
// sharing a 40-byte prefix must never collide into one entry.
u32 pool_add(Em *em, const char *bytes, usize len) {
    u64 h = 1469598103934665603ULL;
    for (usize i = 0; i < len; i++) {
        h ^= (u8)bytes[i];
        h *= 1099511628211ULL;
    }
    char key[64];
    snprintf(key, sizeof key, "%016llx:%zu", (unsigned long long)h, len);
    void *hit = map_get(em->pool_by_key, key);
    if (hit) return (u32)(uintptr_t)hit;
    u32 off = (u32)em->pool_top;
    em->pool_top += len + 1;
    map_put(em->pool_by_key, key, (void *)(uintptr_t)off);
    WData d;
    memset(&d, 0, sizeof d);
    d.bytes = (u8 *)bytes;
    d.len = len;
    d.offset = POOL_BASE + off;
    APUSH(em->pool_segs, d);
    return off;
}

// One fd_write of a (ptr, len) piece — the pair is on the value
// stack. iov/nwr are scratch addresses; fd is 1 or 2.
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

static u32 ty_field_align(Ty *t) {
    switch (t->kind) {
    case TY_I64: case TY_U64: case TY_F64: case TY_STRING: case TY_SLICE:
        return 8;
    default:
        return 4;
    }
}

// ---- multi-slot rows: a pair or an enum value in memory/locals -----------------------

// byte offset of slot k within a row laid out in lane order
u32 row_byte_offset(ValType *lanes, u32 n, u32 k) {
    u32 bo = 0;
    for (u32 i = 0; i < k && i < n; i++)
        bo += (u32)emit_lane_bytes(lanes[i]);
    return bo;
}

WOp row_load_op(ValType lane) {
    switch (lane) {
    case VT_I64: return OP_I64_LOAD;
    case VT_F64: return OP_F64_LOAD;
    case VT_F32: return OP_F32_LOAD;
    default: return OP_I32_LOAD;
    }
}

static WOp row_store_op(ValType lane) {
    switch (lane) {
    case VT_I64: return OP_I64_STORE;
    case VT_F64: return OP_F64_STORE;
    case VT_F32: return OP_F32_STORE;
    default: return OP_I32_STORE;
    }
}

// store the row parked in locals v..v+n-1 into obj ptr p at byte off
void emit_row_store(Em *em, u32 p, u32 off, u32 v, Ty *ft) {
    u32 ln;
    ValType *fl = lanes_of_ty(em, ft, &ln);
    for (u32 k = 0; k < ln; k++) {
        e(em, OP_LOCAL_GET, p);
        e(em, OP_I32_CONST, off + row_byte_offset(fl, ln, k));
        e(em, OP_I32_ADD, 0);
        e(em, OP_LOCAL_GET, v + k);
        e(em, row_store_op(fl[k]), 0);
    }
}

Layout *layout_of(Em *em, Node *decl, Module *home, Ty *inst) {
    // a NULL decl here is an unresolved type reaching emit (a
    // checker gap — e.g. a fn-typed struct field whose signature
    // carries generic payloads): refuse loudly, never deref
    if (!decl) {
        diag_err(SPAN_NONE, "emit: layout of an unresolved type");
        em->bad = true;
        return NULL;
    }
    // generic instances key by instance + decl: same-named instances
    // with different args size and walk differently
    const char *lkey;
    if (inst && decl->u.struct_.gparams
               && ALEN(inst->u.app.args) == ALEN(decl->u.struct_.gparams))
        lkey = arena_sprintf(g_ar, "%s@%p", ty_fmt(inst), (void *)decl);
    else
        lkey = ptr_key(decl);
    void *hit = map_get(em->layouts, lkey);
    if (hit) return hit;
    Layout *L = arena_alloc(g_ar, sizeof *L, 8);
    memset(L, 0, sizeof *L);
    L->decl = decl;
    L->inst = inst;
    Module *saved = em->cur_mod;
    em->cur_mod = home;   // field types resolve in the struct's home
    // the instance's substitution over the declaration's variables
    Subst *fsubs = NULL;
    if (inst && decl->u.struct_.gparams
               && ALEN(inst->u.app.args) == ALEN(decl->u.struct_.gparams)) {
        for (usize g = 0; g < ALEN(decl->u.struct_.gparams); g++) {
            Subst sb = { decl->u.struct_.gparams[g].name,
                         inst->u.app.args[g] };
            APUSH(fsubs, sb);
        }
    }
    u32 off = K_HDR_BYTES;
    usize nf = ALEN(decl->u.struct_.fields);
    for (usize i = 0; i < nf; i++) {
        Ty *ft = decl->u.struct_.fields[i].ty;
        if (ft && fsubs) ft = ck_subst_ty(g_ck, ft, fsubs);
        {
            Ty *t = ft;
            APUSH(L->ftys, t);
        }
        // enum-typed fields size by their uniform slot row (an 8-byte
        // slot widens both the field's size and its alignment); a
        // tuple field is the same row without the tag (W.0.2.3b)
        u32 ln = 0;
        ValType *fl = NULL;
        if (ft && ((ft->kind == TY_APP && ft->u.app.name.id
                    && enum_decl_of(em, ft))
                   || ft->kind == TY_TUPLE
                   || ft->kind == TY_ARRAY)) {
            fl = lanes_of_ty(em, ft, &ln);
        }
        u32 a = ty_field_align(ft), sz = a;
        if (fl) {
            a = 4;
            sz = 0;
            for (u32 k = 0; k < ln; k++) {
                u32 w = (u32)emit_lane_bytes(fl[k]);
                if (w > a) a = w;
                sz += w;
            }
        }
        off = (off + a - 1) & ~(a - 1);
        u32 o = off;
        APUSH(L->offs, o);
        off += sz;
        // a managed field needs the walker: rc refs, buffers, weak
        // views — and the S1.3 conversion's enum fields (the
        // tag-dispatched payload walk joins the death walker; a
        // no-payload enum field still borrows, emitting nothing)
        if (ty_is_rc(em, ft) || ty_is_buf(ft) || ft->kind == TY_WEAK
            || ty_is_managed_enum(em, ft) || ty_agg_managed(em, ft))
            L->walker = 1;   // needs a walker (id assigned later)
    }
    // §24: a Drop impl seats the walker even when no field needs
    // one (the hook is the only work); a generic impl rides the
    // instance (d2 — the check side pre-recorded the clone when
    // the instance was recorded; the bare template decl keeps no
    // hook of its own)
    if (g_ck && (!decl->u.struct_.gparams || inst))
        L->drop_fn = ck_drop_method_of(g_ck, decl, home, inst);
    if (L->drop_fn) L->walker = 1;
    L->size = (off + 7) & ~(u32)7;
    map_put(em->layouts, lkey, L);
    em->cur_mod = saved;
    return L;
}

u32 field_index(Node *decl, Field *f) {
    for (usize i = 0; i < ALEN(decl->u.struct_.fields); i++)
        if (&decl->u.struct_.fields[i] == f) return (u32)i;
    return UINT32_MAX;
}

// ---- scopes -----------------------------------------------------------------------------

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
    bool i64 = lane == VT_I64;
    switch (op) {
    case OP_ADD: return f32 ? OP_F32_ADD : f64 ? OP_F64_ADD : i64 ? OP_I64_ADD : OP_I32_ADD;
    case OP_SUB: return f32 ? OP_F32_SUB : f64 ? OP_F64_SUB : i64 ? OP_I64_SUB : OP_I32_SUB;
    case OP_MUL: return f32 ? OP_F32_MUL : f64 ? OP_F64_MUL : i64 ? OP_I64_MUL : OP_I32_MUL;
    case OP_DIV: return f32 ? OP_F32_DIV : f64 ? OP_F64_DIV : i64 ? OP_I64_DIV_S : OP_I32_DIV_S;
    case OP_MOD: return i64 ? OP_I64_REM_S : OP_I32_REM_S;
    case OP_BITAND: return i64 ? OP_I64_AND : OP_I32_AND;
    case OP_BITOR: return i64 ? OP_I64_OR : OP_I32_OR;
    case OP_BITXOR: return i64 ? OP_I64_XOR : OP_I32_XOR;
    case OP_SHL: return i64 ? OP_I64_SHL : OP_I32_SHL;
    case OP_SHR: return i64 ? (uns ? OP_I64_SHR_U : OP_I64_SHR_S)
                            : (uns ? OP_I32_SHR_U : OP_I32_SHR_S);
    case OP_LT: return f32 ? OP_F32_LT : f64 ? OP_F64_LT
                    : i64 ? (uns ? OP_I64_LT_U : OP_I64_LT_S)
                          : (uns ? OP_I32_LT_U : OP_I32_LT_S);
    case OP_LE: return f32 ? OP_F32_LE : f64 ? OP_F64_LE
                    : i64 ? (uns ? OP_I64_LE_U : OP_I64_LE_S)
                          : (uns ? OP_I32_LE_U : OP_I32_LE_S);
    case OP_GT: return f32 ? OP_F32_GT : f64 ? OP_F64_GT
                    : i64 ? (uns ? OP_I64_GT_U : OP_I64_GT_S)
                          : (uns ? OP_I32_GT_U : OP_I32_GT_S);
    case OP_GE: return f32 ? OP_F32_GE : f64 ? OP_F64_GE
                    : i64 ? (uns ? OP_I64_GE_U : OP_I64_GE_S)
                          : (uns ? OP_I32_GE_U : OP_I32_GE_S);
    case OP_EQ: return f32 ? OP_F32_EQ : f64 ? OP_F64_EQ : i64 ? OP_I64_EQ : OP_I32_EQ;
    case OP_NE: return f32 ? OP_F32_NE : f64 ? OP_F64_NE : i64 ? OP_I64_NE : OP_I32_NE;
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
    bool i64 = lane == VT_I64;
    u32 s_lhs = new_slot(em, i64 ? ty_new(TY_I64) : ty_new(TY_I32));
    u32 s_rhs = new_slot(em, i64 ? ty_new(TY_I64) : ty_new(TY_I32));
    e(em, OP_LOCAL_SET, s_rhs);
    e(em, OP_LOCAL_SET, s_lhs);
    // rhs == 0 -> the panic
    e(em, OP_LOCAL_GET, s_rhs);
    e(em, i64 ? OP_I64_EQZ : OP_I32_EQZ, 0);
    ebtv(em, OP_IF);
    emit_panic(em, op == OP_DIV ? "division by zero"
                                : "remainder by zero");
    e(em, OP_END, 0);
    e(em, OP_LOCAL_GET, s_lhs);
    e(em, OP_LOCAL_GET, s_rhs);
    e(em, i64 ? (op == OP_DIV ? OP_I64_DIV_U : OP_I64_REM_U)
              : (op == OP_DIV ? OP_I32_DIV_U : OP_I32_REM_U), 0);
}

// integer div/mod with the panic catalog: /0 %0 panic, MIN/-1 defined
void emit_divmod(Em *em, Node *n, BinOp op, ValType lane) {
    bool i64 = lane == VT_I64;
    // operands on the stack -> scratch locals
    u32 s_lhs = new_slot(em, i64 ? ty_new(TY_I64) : ty_new(TY_I32));
    u32 s_rhs = new_slot(em, i64 ? ty_new(TY_I64) : ty_new(TY_I32));
    u32 s_res = new_slot(em, i64 ? ty_new(TY_I64) : ty_new(TY_I32));
    e(em, OP_LOCAL_SET, s_rhs);
    e(em, OP_LOCAL_SET, s_lhs);
    // rhs == 0 -> panic (void if, no else)
    e(em, OP_LOCAL_GET, s_rhs);
    e(em, i64 ? OP_I64_EQZ : OP_I32_EQZ, 0);
    ebtv(em, OP_IF);
    emit_panic(em, "division by zero");
    e(em, OP_END, 0);
    // rhs == -1 -> mul -1 (div) / 0 (mod) — both branches set the
    // result local; the if itself is void
    e(em, OP_LOCAL_GET, s_rhs);
    e(em, i64 ? OP_I64_CONST : OP_I32_CONST, (u64)(uintptr_t)((i64)-1) & (i64 ? ~0ULL : 0xFFFFFFFFULL));
    e(em, i64 ? OP_I64_EQ : OP_I32_EQ, 0);
    ebtv(em, OP_IF);
    if (op == OP_DIV) {
        e(em, OP_LOCAL_GET, s_lhs);
        e(em, i64 ? OP_I64_CONST : OP_I32_CONST, (u64)(uintptr_t)((i64)-1) & (i64 ? ~0ULL : 0xFFFFFFFFULL));
        e(em, i64 ? OP_I64_MUL : OP_I32_MUL, 0);
        e(em, OP_LOCAL_SET, s_res);
    } else {
        e(em, i64 ? OP_I64_CONST : OP_I32_CONST, 0);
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
    TypeSym *ts = ck_lookup_type_emit(g_ck, em->cur_mod, t->u.app.name);
    if (!ts || ts->decl->kind != ND_STRUCT) return 8;
    Layout *L = layout_of(em, ts->decl, NULL, t);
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
static void emit_thread_spawn(Em *em, Node *n) {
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
static void emit_thread_join(Em *em, Node *n) {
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
    // if (atomic.load64(K_THR_DONE) >> (t & 63)) & 1: return
    e(em, OP_I32_CONST, K_THR_DONE);
    atomic(em, 0x11, 0);
    e(em, OP_LOCAL_GET, t);
    e(em, OP_I32_CONST, 63);
    e(em, OP_I32_AND, 0);
    e(em, OP_I64_EXTEND_I32_U, 0);
    e(em, OP_I64_SHR_U, 0);
    e(em, OP_I64_CONST, 1);
    e(em, OP_I64_AND, 0);
    e(em, OP_I64_EQZ, 0);
    e(em, OP_BR_IF, 1);
    // wait64(K_THR_DONE, expected, -1): the operand row is
    // [addr(i32), expected(i64), timeout(i64)] — the expected
    // loads through its OWN address push (the wait's addr stays)
    e(em, OP_I32_CONST, K_THR_DONE);
    e(em, OP_I32_CONST, K_THR_DONE);
    atomic(em, 0x11, 0);
    e(em, OP_I64_CONST, (u64)(i64)-1);
    atomic(em, 0x02, 0);
    e(em, OP_DROP, 0);
    e(em, OP_BR, 0);
    e(em, OP_END, 0);
    frame_close(em);
    e(em, OP_END, 0);
    frame_close(em);
}

static void emit_intrinsic(Em *em, Node *n, int id) {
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
    if (s && s->builtin_len) {
        // len(e): the pair's len lane; the operand's +1 releases
        Node *recv = n->kind == ND_CALL
                     ? n->u.call.args[0] : n->u.method.args[0];
        u32 b = new_slots_for(em, sem_of(recv)->ty);
        emit_expr(em, recv);
        emit_store_local(em, b, sem_of(recv)->ty);
        e(em, OP_LOCAL_GET, b + 1);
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
    if (s && s->variant) {   // variant ctor: tag + payload, not a call
        emit_variant_ctor(em, n, s);
        return;
    }
    Node *fn = s ? s->fn : NULL;
    if (!fn) {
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
        for (usize i = 0; i < ALEN(n->u.method.args); i++)
            emit_expr(em, n->u.method.args[i]);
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
        emit_expr(em, n->u.call.args[i]);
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
            if (t && t->kind == TY_F32) ef(em, OP_F32_CONST, (float)v.f);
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
        e(em, OP_GLOBAL_GET, base);
        e(em, OP_GLOBAL_GET, base + 1);
        return;
    }
    e(em, OP_GLOBAL_GET, base);
}


// W.0.2.3h h4 (§27-2): the Atomic slot's emission. The cell is a
// one-field rc block — 16 header bytes (the fixed ABI; walker 0,
// the default: a raw scalar releases nothing), the scalar at
// +K_HDR_BYTES. new() is single-threaded construction (a plain
// store — the cell cannot be visible to another thread before
// publication); the five methods ride the 0xFE family at the
// payload offset. The D19 guard: no atomic op emits on a
// non-threads target — a named build-time refusal, never a probe.
static void emit_atomic(Em *em, Node *n, Sem *s, Ty *t) {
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
static void emit_shared(Em *em, Node *n, Sem *s, Ty *t) {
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

void emit_expr(Em *em, Node *n) {
    Sem *s = sem_of(n);
    Ty *t = s ? s->ty : NULL;
    ValType lane = lane_of(t);
    // W.0.2.3h h4 (§27-2): the Atomic slot's intrinsic surface —
    // the checker's atomic_op id drives a direct emission (the
    // cast family's own shape: no callee exists to call).
    // h4's Shared tail (§27-1) rides ids 7-8 — the same law
    if (s && s->atomic_op) {
        if (s->atomic_op >= 7) emit_shared(em, n, s, t);
        else emit_atomic(em, n, s, t);
        return;
    }
    switch (n->kind) {
    case ND_INT:
        if (lane == VT_I64) e(em, OP_I64_CONST, n->u.lit.ival);
        else e(em, OP_I32_CONST, (u64)(u32)(i32)n->u.lit.ival);
        return;
    case ND_FLOAT:
        if (lane == VT_F32) ef(em, OP_F32_CONST, (float)n->u.lit.fval);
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
            if (lane == VT_F32) ef(em, OP_F32_CONST, -1.0f);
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
    case ND_LOOP:
        emit_loop(em, n);
        return;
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
            u32 p = new_slot(em, ty_new(TY_I32));
            e(em, OP_LOCAL_SET, p);
            emit_expr(em, n->u.agg.fvals[i]);   // +1 if rc
            u32 v = new_slots_for(em, hty);
            emit_store_local(em, v, hty);
            // addr, then the value, width-correct store
            if (slots_of_ty(em, hty) > 1) {
                emit_row_store(em, p, off, v, hty);
            } else if (hty->kind == TY_F64) {
                // an f64 lane parks in an 8-byte slot: store the
                // BIT PATTERN (i64.reinterpret_f64) — a raw f64
                // through i64.store is invalid wasm (the lenient
                // interpreter hid this until the validate leg)
                e(em, OP_LOCAL_GET, p);
                e(em, OP_I32_CONST, off);
                e(em, OP_I32_ADD, 0);
                e(em, OP_LOCAL_GET, v);
                e(em, OP_I64_REINTERPRET_F64, 0);
                e(em, OP_I64_STORE, 0);
            } else if (hty->kind == TY_I64 || hty->kind == TY_U64) {
                e(em, OP_LOCAL_GET, p);
                e(em, OP_I32_CONST, off);
                e(em, OP_I32_ADD, 0);
                e(em, OP_LOCAL_GET, v);
                e(em, OP_I64_STORE, 0);
            } else if (hty->kind == TY_F32) {
                e(em, OP_LOCAL_GET, p);
                e(em, OP_I32_CONST, off);
                e(em, OP_I32_ADD, 0);
                e(em, OP_LOCAL_GET, v);
                e(em, OP_F32_STORE, 0);
            } else {
                e(em, OP_LOCAL_GET, p);
                e(em, OP_I32_CONST, off);
                e(em, OP_I32_ADD, 0);
                e(em, OP_LOCAL_GET, v);
                e(em, OP_I32_STORE, 0);
            }
            e(em, OP_LOCAL_GET, p);   // the reference again for the next field
        }
        // zero-safe omitted fields read zero (the kernel zero-fills)
        if (t && ty_is_rc(em, t))
            e(em, OP_CALL, k_ids.retain);   // expressions yield +1
        return;
    }
    case ND_FIELD: {
        Sem *fs = sem_of(n);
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
                    return;
                }
            }
        }
        if (fs && fs->variant && fs->enum_decl) {
            // Enum.Unit through the dotted shape — a unit variant value
            emit_unit_variant(em, fs);
            return;
        }
        if (fs && fs->konst) {
            // a module binding's const through the field shape:
            // `use m;` then m.const — reads like any const (folds
            // at its read)
            emit_static_read(em, n, fs);
            return;
        }
        if (!fs || !fs->field || !fs->ty) {
            diag_err(n->span, "emit: field access without resolution");
            em->bad = true;
            return;
        }
        // the receiver is a reference; the field loads inline
        emit_expr(em, n->u.field.recv);
        Sem *rs = sem_of(n->u.field.recv);
        Node *decl = NULL;
        if (rs && rs->ty && rs->ty->kind == TY_APP) {
            TypeSym *ts = ck_lookup_type_emit(g_ck, em->cur_mod, rs->ty->u.app.name);
            decl = ts ? ts->decl : NULL;
        }
        if (!decl || decl->kind != ND_STRUCT) {
            diag_err(n->span, "emit: field on a non-struct");
            em->bad = true;
            return;
        }
        Layout *L = layout_of(em, decl, fs->home, rs ? rs->ty : NULL);
        if (!L) return;
        u32 fi = field_index(decl, (Field *)fs->field);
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
                // a buffer field: retain between the pair's pushes
                e(em, OP_LOCAL_GET, b);
                e(em, OP_CALL, k_ids.sretain);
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
        // the receiver's +1 was a temporary borrow for this load
        if (rs && rs->ty && ty_is_rc(em, rs->ty))
            e(em, OP_LOCAL_GET, p), e(em, OP_CALL, k_drop_of(rs->ty));
        // the field's +1 (a Shared-typed field rides the atomic
        // twin — §27-1)
        if (t && ty_is_rc(em, t))
            e(em, OP_CALL, k_keep_of(t));
        // a weak field's read wretains (§1.4's pure-local law, the
        // element read's own twin — the binding's death wreleases,
        // so the read must own its +1)
        if (t && t->kind == TY_WEAK)
            e(em, OP_CALL, k_ids.wretain);
        return;
    }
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

// W.R3: the innermost active frame-slot binding for a name
FrameSlot *fs_active(Em *em, Sym name) {
    for (usize i = em->nfs; i > 0; i--)
        if (sym_eq(em->fs[i - 1].name, name)) return &em->fs[i - 1];
    return NULL;
}
