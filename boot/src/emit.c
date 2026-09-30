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

#include "emit_i.h"
#include "diag.h"

WModule *emit_program_with_entry(ModGraph *g, Node *entry);

// the -g switch (spec §7): keep every fn name in the name section
bool g_emit_debug_names = false;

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
    if (t->kind != TY_APP || !t->u.app.name.id) return false;
    TypeSym *ts = ck_lookup_type_emit(g_ck, em->cur_mod, t->u.app.name);
    return ts && ts->decl->kind == ND_STRUCT;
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

#define POOL_BASE K_POOL_BASE   // 8192: after the kernel state block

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
    e(em, OP_CALL, 0);   // fd_write import index 0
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
static u32 break_depth(Em *em, Sym label) {
    for (usize i = em->nframes; i > 0; i--) {
        Frame *f = &em->frames[i - 1];
        if (f->kind != 1) continue;
        if (label.id == 0 || sym_eq(f->label, label))
            return em->nframes - (u32)i + 1;
    }
    return 0;   // no target: the checker already refused
}

static u32 continue_depth(Em *em, Sym label) {
    return break_depth(em, label) - 1;   // the loop frame itself
}

// the frame a break/continue targets (for scope unwinding)
static Frame *target_frame(Em *em, Sym label) {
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
static u32 row_byte_offset(ValType *lanes, u32 n, u32 k) {
    u32 bo = 0;
    for (u32 i = 0; i < k && i < n; i++)
        bo += (u32)emit_lane_bytes(lanes[i]);
    return bo;
}

static WOp row_load_op(ValType lane) {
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
        // slot widens both the field's size and its alignment)
        u32 ln = 0;
        ValType *fl = NULL;
        if (ft && ft->kind == TY_APP && ft->u.app.name.id
            && enum_decl_of(em, ft)) {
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
        if (ty_is_rc(em, ft) || ty_is_buf(ft) || ft->kind == TY_WEAK
            || (ft->kind == TY_APP && enum_decl_of(em, ft)
                && enum_has_managed(em, ft)))
            L->walker = 1;   // needs a walker (id assigned later)
    }
    L->size = (off + 7) & ~(u32)7;
    map_put(em->layouts, lkey, L);
    em->cur_mod = saved;
    return L;
}

static u32 field_index(Node *decl, Field *f) {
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
    // track too — release is kind-aware at cleanup time
    if (!rc && !ty_is_buf(loc->ty)
        && !(loc->ty && loc->ty->kind == TY_APP)
        && !(loc->ty && loc->ty->kind == TY_WEAK)) return;
    if (!rc && loc->ty && loc->ty->kind == TY_APP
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
static void emit_while(Em *em, Node *n) {
    ebtv(em, OP_BLOCK);
    frame_open(em, 0, SYM_NONE);
    ebtv(em, OP_LOOP);
    frame_open(em, 1, n->u.loop_.label);
    emit_expr(em, n->u.loop_.cond);
    e(em, OP_I32_EQZ, 0);
    e(em, OP_BR_IF, 1);
    emit_block_res(em, n->u.loop_.body, EM_NO_RES, NULL);
    e(em, OP_BR, 0);
    e(em, OP_END, 0);
    frame_close(em);
    e(em, OP_END, 0);
    frame_close(em);
}

// loop: block $exit { loop $top { body; br $top } } (break targets the
// block, continue the loop)
static void emit_loop(Em *em, Node *n) {
    ebtv(em, OP_BLOCK);
    frame_open(em, 0, SYM_NONE);
    ebtv(em, OP_LOOP);
    frame_open(em, 1, n->u.loop_.label);
    emit_block_res(em, n->u.loop_.body, EM_NO_RES, NULL);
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
static WOp bin_wop(BinOp op, ValType lane, bool uns) {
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
static u32 ty_int_bits(Ty *t) {
    if (!t) return 0;
    switch (t->kind) {
    case TY_I8: case TY_U8: return 8;
    case TY_I16: case TY_U16: return 16;
    default: return 0;
    }
}

static bool ty_is_unsigned(Ty *t) {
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
static void emit_divmod_uns(Em *em, Node *n, BinOp op, ValType lane) {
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
static void emit_divmod(Em *em, Node *n, BinOp op, ValType lane) {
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
    e(em, i64 ? OP_I64_CONST : OP_I32_CONST, (u64)(uintptr_t)(i64)-1 & (i64 ? ~0ULL : 0xFFFFFFFFULL));
    e(em, i64 ? OP_I64_EQ : OP_I32_EQ, 0);
    ebtv(em, OP_IF);
    if (op == OP_DIV) {
        e(em, OP_LOCAL_GET, s_lhs);
        e(em, i64 ? OP_I64_CONST : OP_I32_CONST, (u64)(uintptr_t)(i64)-1 & (i64 ? ~0ULL : 0xFFFFFFFFULL));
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

// printf/eprintf desugar: literal fmt, {} counted at compile time,
// every piece written in order (one fd_write per piece this wave;
// the kernel accumulation tail merges them later).
static void emit_printf(Em *em, Node *call, bool err) {
    Node *fmt = call->u.call.args[0];
    if (fmt->kind != ND_STRING) {
        diag_err(call->span, "the format string must be a string literal");
        em->bad = true;
        return;
    }
    usize nargs = ALEN(call->u.call.args) - 1;
    // compile-time {} counting: mismatch is a compile error (spec §5)
    u32 holes = 0;
    for (usize i = 0; i + 1 < fmt->u.lit.slen; i++)
        if (fmt->u.lit.sval[i] == '{' && fmt->u.lit.sval[i + 1] == '}') holes++;
    if (holes != nargs) {
        diag_err(call->span, "the format string has %u '{}' placeholder(s) "
                 "but %zu argument(s) follow", holes, nargs);
        em->bad = true;
        return;
    }
    int fd = err ? 2 : 1;
    u32 iov = err ? 1824 : 1808;   // scratch iovec; nwritten at 1820

    // walk segments and args in order
    const char *s = fmt->u.lit.sval;
    usize slen = fmt->u.lit.slen, seg = 0, ai = 1;
    while (seg < slen) {
        if (seg + 1 < slen && s[seg] == '{' && s[seg + 1] == '}') {
            Node *arg = call->u.call.args[ai++];
            Sem *as = sem_of(arg);
            Ty *at = as ? as->ty : NULL;
            switch (at ? at->kind : TY_ERR) {
            case TY_BOOL:
                emit_expr(em, arg);
                ebtv(em, OP_IF);
                e(em, OP_I32_CONST, POOL_BASE + pool_add(em, "true", 4));
                e(em, OP_I32_CONST, 4);
                emit_fd_write_pair(em, fd, iov, 1820);
                e(em, OP_ELSE, 0);
                e(em, OP_I32_CONST, POOL_BASE + pool_add(em, "false", 5));
                e(em, OP_I32_CONST, 5);
                emit_fd_write_pair(em, fd, iov, 1820);
                e(em, OP_END, 0);
                break;
            case TY_I8: case TY_I16: case TY_I32:
                e(em, OP_I32_CONST, (u64)fd);
                emit_expr(em, arg);
                e(em, OP_I64_EXTEND_I32_S, 0);
                e(em, OP_CALL, k_ids.print_i64);
                break;
            case TY_I64:
                e(em, OP_I32_CONST, (u64)fd);
                emit_expr(em, arg);
                e(em, OP_CALL, k_ids.print_i64);
                break;
            case TY_U8: case TY_U16: case TY_U32: case TY_USIZE:
                e(em, OP_I32_CONST, (u64)fd);
                emit_expr(em, arg);
                e(em, OP_I64_EXTEND_I32_U, 0);
                e(em, OP_CALL, k_ids.print_u64);
                break;
            case TY_U64:
                e(em, OP_I32_CONST, (u64)fd);
                emit_expr(em, arg);
                e(em, OP_CALL, k_ids.print_u64);
                break;
            case TY_STRING: {
                emit_expr(em, arg);
                u32 lp = new_slot(em, ty_new(TY_I32));
                u32 ll = new_slot(em, ty_new(TY_I32));
                e(em, OP_LOCAL_SET, ll);
                e(em, OP_LOCAL_SET, lp);
                e(em, OP_LOCAL_GET, lp);
                e(em, OP_LOCAL_GET, ll);
                emit_fd_write_pair(em, fd, iov, 1820);
                e(em, OP_LOCAL_GET, lp);
                e(em, OP_CALL, k_ids.srelease);
                break;
            }
            case TY_F64:
                e(em, OP_I32_CONST, (u64)fd);
                emit_expr(em, arg);
                e(em, OP_CALL, k_ids.print_f64);
                break;
            case TY_F32:
                e(em, OP_I32_CONST, (u64)fd);
                emit_expr(em, arg);
                e(em, OP_F64_PROMOTE_F32, 0);
                e(em, OP_CALL, k_ids.print_f64);
                break;
            case TY_APP: {
                // a visible impl Show routes through its to_str (§16)
                Sem *as2 = sem_of(arg);
                Ty *at = as2 ? as2->ty : NULL;
                Node *ts = at ? ck_impl_method(g_ck, "Show", at,
                                               em->cur_mod, "to_str")
                              : NULL;
                if (!ts) {
                    diag_err(arg->span, "a '{}' argument must be printable "
                             "(a text kind or a type with a Show impl)");
                    em->bad = true;
                    break;
                }
                void *idx = map_get(em->fn_idx, ptr_key(ts));
                if (!idx) {
                    diag_err(arg->span, "emit: callee '%s' was not "
                             "emitted", fn_display_name(ts));
                    em->bad = true;
                    break;
                }
                emit_expr(em, arg);   // the receiver's +1
                e(em, OP_CALL, (u32)(uintptr_t)idx);
                u32 sp2 = new_slot(em, ty_new(TY_I32));
                u32 sl2 = new_slot(em, ty_new(TY_I32));
                e(em, OP_LOCAL_SET, sl2);
                e(em, OP_LOCAL_SET, sp2);
                e(em, OP_LOCAL_GET, sp2);
                e(em, OP_LOCAL_GET, sl2);
                emit_fd_write_pair(em, fd, iov, 1820);
                e(em, OP_LOCAL_GET, sp2);
                e(em, OP_CALL, k_ids.srelease);
                break;
            }
            default:
                diag_err(arg->span, "a '{}' argument must be printable "
                         "(a text kind or a type with a Show impl)");
                em->bad = true;
                break;
            }
            seg += 2;
            continue;
        }
        // a literal run up to the next '{}' (or the end)
        usize start = seg;
        while (seg < slen
               && !(seg + 1 < slen && s[seg] == '{' && s[seg + 1] == '}'))
            seg++;
        e(em, OP_I32_CONST, POOL_BASE + pool_add(em, s + start, seg - start));
        e(em, OP_I32_CONST, seg - start);
        emit_fd_write_pair(em, fd, iov, 1820);
    }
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

static void emit_call(Em *em, Node *n) {
    Sem *s = sem_of(n);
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
static bool emit_static_global(Em *em, Node *d, Module *home) {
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
        if (v.kind == 1) g.finit = v.f;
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

void emit_expr(Em *em, Node *n) {
    Sem *s = sem_of(n);
    Ty *t = s ? s->ty : NULL;
    ValType lane = lane_of(t);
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
        if (t && ty_is_rc(em, t)) e(em, OP_CALL, k_ids.retain);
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
        emit_block_res(em, n->u.if_.then_blk, EM_NO_RES, NULL);
        if (n->u.if_.else_blk) {
            e(em, OP_ELSE, 0);
            if (n->u.if_.else_blk->kind == ND_IF) emit_expr(em, n->u.if_.else_blk);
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
        // alloc (zero-fresh: rc 0), stamp the walker id at +8
        e(em, OP_I32_CONST, L->size);
        e(em, OP_CALL, k_ids.alloc);
        u32 p = new_slot(em, ty_new(TY_I32));
        e(em, OP_LOCAL_SET, p);
        e(em, OP_LOCAL_GET, p); e(em, OP_I32_CONST, 8); e(em, OP_I32_ADD, 0);
        e(em, OP_I32_CONST, L->walker);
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
            e(em, OP_LOCAL_GET, p), e(em, OP_CALL, k_ids.release);
        if (t && ty_is_rc(em, t))
            e(em, OP_CALL, k_ids.retain);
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
        emit_slice_lit(em, n);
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

// ---- statements ------------------------------------------------------------------------

void emit_store_local(Em *em, u32 base, Ty *ty) {
    // the stack holds slot values in order [v0, v1, ...] — set pops
    // the TOP first, so store the LAST slot first
    int n = slots_of_ty(em, ty);
    for (int k = n - 1; k >= 0; k--) e(em, OP_LOCAL_SET, base + k);
}

// compound assigns read the lhs first: paths and fields ride the
// ordinary expression reader (receiver borrows included)
static void emit_lhs_load(Em *em, Node *lhs) {
    emit_expr(em, lhs);
}

static void emit_assign_target(Em *em, Node *lhs) {
    // load address/pair parts and store back — scalars: plain set;
    // pairs: set both slots in reverse (len pushed last)
    Sem *s = sem_of(lhs);
    if (lhs->kind == ND_PATH) {
        if (s && s->konst && s->konst->kind == ND_STATIC) {
            // S = v: the lanes park, the old string releases, the
            // globals set (scalars: the value converts to the lane)
            Node *d = s->konst;
            void *hit = map_get(em->static_globals, ptr_key(d));
            if (!hit) {
                diag_err(lhs->span, "emit: static '%s' has no storage",
                         sym_str(d->u.konst.name));
                em->bad = true;
                return;
            }
            u32 base = (u32)(uintptr_t)hit - 1;
            Ty *t = s->konst->u.konst.ty;
            if (t && t->kind == TY_STRING) {
                u32 p2 = new_slot(em, ty_new(TY_I32));
                u32 l2 = new_slot(em, ty_new(TY_I32));
                e(em, OP_LOCAL_SET, l2);
                e(em, OP_LOCAL_SET, p2);
                e(em, OP_GLOBAL_GET, base);
                e(em, OP_CALL, k_ids.srelease);   // pool guard inside
                e(em, OP_LOCAL_GET, p2);
                e(em, OP_GLOBAL_SET, base);
                e(em, OP_LOCAL_GET, l2);
                e(em, OP_GLOBAL_SET, base + 1);
            } else {
                ValType lane = lane_of(t);
                if (lane == VT_I64) {
                    e(em, OP_LOCAL_SET, new_slot(em, ty_new(TY_I64)));
                    e(em, OP_LOCAL_GET, em->nlocals_alloc - 1);
                    e(em, OP_GLOBAL_SET, base);
                } else {
                    e(em, OP_LOCAL_SET, new_slot(em, ty_new(TY_I32)));
                    e(em, OP_LOCAL_GET, em->nlocals_alloc - 1);
                    e(em, OP_GLOBAL_SET, base);
                }
            }
            return;
        }
        if (!s || !s->loc) return;
        u32 base = slot_of(em, s->loc);
        Ty *ty = s->loc->ty;
        // the old binding's +1 dies (before the new value parks; a
        // self-assign's rhs already hold its own +1, so this is safe)
        emit_value_release(em, ty, base);
        int nsl = slots_of_ty(em, ty);
        for (int k = nsl - 1; k >= 0; k--) e(em, OP_LOCAL_SET, base + k);
        return;
    }
    if (lhs->kind == ND_INDEX) {
        // s[i] = v rides the bounds-checked element store
        emit_index_store_target(em, lhs);
        return;
    }
    if (lhs->kind == ND_FIELD) {
        // p.f = v: the value is on the stack (+1 owned if rc).
        // retain-new-then-release-old per the overwrite law; the
        // field stores through the receiver's reference.
        Sem *fs = sem_of(lhs);
        Ty *ft = fs ? fs->ty : NULL;
        Sem *rs = sem_of(lhs->u.field.recv);
        Node *decl = NULL;
        if (rs && rs->ty && rs->ty->kind == TY_APP) {
            TypeSym *ts = ck_lookup_type(g_ck, em->cur_mod,
                                         rs->ty->u.app.name);
            decl = ts ? ts->decl : NULL;
        }
        if (!decl || decl->kind != ND_STRUCT || !fs->field) {
            diag_err(lhs->span, "emit: field store without resolution");
            em->bad = true;
            return;
        }
        Layout *L = layout_of(em, decl, fs->home, rs ? rs->ty : NULL);
        u32 fi = field_index(decl, (Field *)fs->field);
        u32 off = L->offs[fi];   // layouts already include the header
        // park the value
        u32 v = new_slots_for(em, ft ? ft : ty_new(TY_I32));
        emit_store_local(em, v, ft ? ft : ty_new(TY_I32));
        // receiver reference
        emit_expr(em, lhs->u.field.recv);
        u32 p = new_slot(em, ty_new(TY_I32));
        e(em, OP_LOCAL_SET, p);
        // managed overwrite: release the old, store the new (the +1
        // ownership moves into the field); fn-typed fields keep the
        // box at the pair's second slot
        if (ft && (ty_is_rc(em, ft) || ty_is_buf(ft))) {
            e(em, OP_LOCAL_GET, p);
            e(em, OP_I32_CONST,
              off + (ft->kind == TY_FN && !ty_is_buf(ft) ? 4 : 0));
            e(em, OP_I32_ADD, 0); e(em, OP_I32_LOAD, 0);
            e(em, OP_CALL, ty_is_buf(ft) ? k_ids.srelease
                                         : k_ids.release);
        }
        if (ft && slots_of_ty(em, ft) > 1) {
            emit_row_store(em, p, off, v, ft);
        } else if (ft && ft->kind == TY_F64) {
            // the bit pattern, never a raw f64 through i64.store
            e(em, OP_LOCAL_GET, p); e(em, OP_I32_CONST, off);
            e(em, OP_I32_ADD, 0); e(em, OP_LOCAL_GET, v);
            e(em, OP_I64_REINTERPRET_F64, 0);
            e(em, OP_I64_STORE, 0);
        } else if (ft && (ft->kind == TY_I64 || ft->kind == TY_U64)) {
            e(em, OP_LOCAL_GET, p); e(em, OP_I32_CONST, off);
            e(em, OP_I32_ADD, 0); e(em, OP_LOCAL_GET, v);
            e(em, OP_I64_STORE, 0);
        } else if (ft && ft->kind == TY_F32) {
            e(em, OP_LOCAL_GET, p); e(em, OP_I32_CONST, off);
            e(em, OP_I32_ADD, 0); e(em, OP_LOCAL_GET, v);
            e(em, OP_F32_STORE, 0);
        } else {
            e(em, OP_LOCAL_GET, p); e(em, OP_I32_CONST, off);
            e(em, OP_I32_ADD, 0); e(em, OP_LOCAL_GET, v);
            e(em, OP_I32_STORE, 0);
        }
        // the receiver's +1 was a temporary borrow
        if (rs && rs->ty && ty_is_rc(em, rs->ty)) {
            e(em, OP_LOCAL_GET, p);
            e(em, OP_CALL, k_ids.release);
        }
        return;
    }
    diag_err(lhs->span, "emit: assignment form lands with a later wave");
    em->bad = true;
}

// A self tail call may reuse the frame only when the frame's scope
// exit leaves nothing observable behind. A live `defer` must run in
// unwind order — after the callee returns (syntax §5: defer runs on
// scope exit). Frame reuse would fire it before the callee, so any
// pending defer disables TCO for that return (the call then runs on
// its own frame, defers unwind correctly, and deep recursion meets
// the spec'd stack-overflow panic).
static bool frame_has_pending_defer(Em *em) {
    for (usize i = 0; i < em->nscopes; i++)
        if (ALEN(em->scopes[i].defers)) return true;
    return false;
}

void emit_stmt(Em *em, Node *n) {
    switch (n->kind) {
    case ND_LET: {
        Sem *s = sem_of(n);
        emit_expr(em, n->u.let_.init);   // +1 owned if rc
        // bind the checker's Local to a fresh slot and store
        Local *loc = s ? s->loc : NULL;
        if (!loc) {
            diag_err(n->span, "emit: let without a bound local");
            em->bad = true;
            return;
        }
        u32 base = slot_of(em, loc);
        emit_store_local(em, base, loc->ty);
        scope_track(em, loc, base, ty_is_rc(em, loc->ty));
        return;
    }
    case ND_ASSIGN: {
        // the append fast paths: `s += e` and the single-tail
        // `s = s + e` (spec §8) write in place through k.append
        {
            Sem *ls = sem_of(n->u.assign.lhs);
            Ty *lty = ls ? ls->ty : NULL;
            bool shape_compound = !n->u.assign.plain
                                  && n->u.assign.op == OP_ADD
                                  && ty_is_buf(lty);
            bool shape_plain = n->u.assign.plain
                               && n->u.assign.rhs->kind == ND_BINARY
                               && n->u.assign.rhs->u.binary.op == OP_ADD
                               && ty_is_buf(lty);
            if (shape_compound || shape_plain) {
                Local *loc = ls && ls->local ? ls->loc : NULL;
                Node *tail = shape_compound
                             ? n->u.assign.rhs
                             : NULL;
                if (shape_plain) {
                    Node *l2 = n->u.assign.rhs->u.binary.l;
                    Sem *l2s = l2->kind == ND_PATH ? sem_of(l2) : NULL;
                    if (l2s && l2s->local && l2s->loc == loc
                        && ty_is_buf(sem_of(l2)->ty))
                        tail = n->u.assign.rhs->u.binary.r;
                }
                if (loc && tail) {
                    emit_append_stmt(em, loc, tail);
                    return;
                }
            }
        }
        if (n->u.assign.plain) {
            emit_expr(em, n->u.assign.rhs);
        } else {
            // compound: lhs = lhs <op> rhs (checker typed both sides)
            Sem *ls = sem_of(n->u.assign.lhs);
            Ty *lty = ls ? ls->ty : NULL;
            ValType lane = lane_of(lty);
            emit_lhs_load(em, n->u.assign.lhs);
            emit_expr(em, n->u.assign.rhs);
            if (ty_is_pair(lty)) {   // buf compound non-ADD: refuse
                diag_err(n->span, "this compound assignment does not "
                         "apply to buffers");
                em->bad = true;
                return;
            }
            bool int_lane = lane == VT_I32 || lane == VT_I64;
            bool uns = ty_is_unsigned(lty);
            if (int_lane && (n->u.assign.op == OP_DIV
                             || n->u.assign.op == OP_MOD)) {
                if (uns) emit_divmod_uns(em, n, n->u.assign.op, lane);
                else emit_divmod(em, n, n->u.assign.op, lane);
            } else {
                if (int_lane && (n->u.assign.op == OP_SHL
                                 || n->u.assign.op == OP_SHR)
                    && ty_int_bits(lty)) {
                    e(em, OP_I32_CONST, ty_int_bits(lty) - 1);
                    e(em, OP_I32_AND, 0);
                }
                e(em, bin_wop(n->u.assign.op, lane, uns), 0);
                if (int_lane) emit_narrow_wrap(em, lty);
            }
        }
        emit_assign_target(em, n->u.assign.lhs);
        return;
    }
    case ND_RETURN: {
        // self tail call (TCO): park the args, unwind, rebind the
        // params, branch to the fn's loop head — the call consumes
        // no stack (spec: the loop idiom is O(1) frames). Only when
        // no `defer` is live: frame reuse would reorder it.
        if (n->u.expr1 && n->u.expr1->kind == ND_CALL
            && sem_of(n->u.expr1) && sem_of(n->u.expr1)->fn
            && sem_of(n->u.expr1)->fn == em->cur_fn
            && !frame_has_pending_defer(em)) {
            Node *call = n->u.expr1;
            usize na = ALEN(call->u.call.args);
            u32 *ab = NULL;
            for (usize i = 0; i < na; i++) {
                Ty *at = sem_of(call->u.call.args[i])
                         ? sem_of(call->u.call.args[i])->ty : NULL;
                emit_expr(em, call->u.call.args[i]);   // +1 moved in
                u32 b = new_slots_for(em, at);
                emit_store_local(em, b, at);
                u32 bb = b;
                APUSH(ab, bb);
            }
            emit_cleanup(em, 0);   // releases the old params
            // rebind: param slot regions in order
            u32 pslot = 0;
            for (usize i = 0; i < ALEN(em->cur_fn->u.fn.params); i++) {
                Ty *pt = em->cur_fn->u.fn.params[i].ty;
                if (em->cur_fn->u.fn.params[i].variadic
                    && i + 1 == ALEN(em->cur_fn->u.fn.params)) {
                    pslot += 2;
                    continue;
                }
                u32 ln;
                (void)lanes_of_ty(em, pt, &ln);
                if (i < na) {
                    for (u32 k = 0; k < ln; k++) {
                        e(em, OP_LOCAL_GET, ab[i] + k);
                        e(em, OP_LOCAL_SET, pslot + k);
                    }
                }
                pslot += ln;
            }
            e(em, OP_BR, em->nframes - 1);   // the TCO loop (frame 0)
            return;
        }
        if (n->u.expr1) emit_expr(em, n->u.expr1);   // +1 if rc, moved out
        // unwind every scope: defers LIFO + rc releases, innermost
        // first (the return value rides the value stack untouched)
        emit_cleanup(em, 0);
        e(em, OP_RETURN, 0);
        return;
    }
    case ND_EXPR_STMT:
        emit_expr(em, n->u.expr1);
        // value discarded: drop per value width; managed release
        emit_discard_value(em, sem_of(n->u.expr1)
                                  ? sem_of(n->u.expr1)->ty : NULL);
        return;
    case ND_IF: {
        // comptime pruning rides the checker's liveness mark
        Sem *s = sem_of(n);
        if (s && s->comptime_live == 1) {
            emit_block_res(em, n->u.if_.then_blk, EM_NO_RES, NULL);
            return;
        }
        if (s && s->comptime_live == -1) {
            if (n->u.if_.else_blk) {
                if (n->u.if_.else_blk->kind == ND_IF) emit_stmt(em, n->u.if_.else_blk);
                else emit_block_res(em, n->u.if_.else_blk, EM_NO_RES, NULL);
            }
            return;
        }
        emit_expr(em, n->u.if_.cond);
        ebtv(em, OP_IF);   // statement position: void blocks
        frame_open(em, 2, SYM_NONE);
        emit_block_res(em, n->u.if_.then_blk, EM_NO_RES, NULL);
        if (n->u.if_.else_blk) {
            e(em, OP_ELSE, 0);
            if (n->u.if_.else_blk->kind == ND_IF) emit_stmt(em, n->u.if_.else_blk);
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
    case ND_BREAK: {
        Frame *tf = target_frame(em, n->u.label);
        if (tf) emit_cleanup(em, tf->scope_base);
        u32 d = break_depth(em, n->u.label);
        if (d) e(em, OP_BR, d);
        return;
    }
    case ND_CONTINUE: {
        Frame *tf = target_frame(em, n->u.label);
        if (tf) emit_cleanup(em, tf->scope_base);
        u32 d = continue_depth(em, n->u.label);
        if (d) e(em, OP_BR, d);
        return;
    }
    case ND_BLOCK:
        emit_block_res(em, n, EM_NO_RES, NULL);
        return;
    case ND_MATCH:
        emit_match(em, n, false);
        return;
    case ND_DEFER:
        // runs at scope exit, LIFO (emit_cleanup)
        scope_defer(em, n);
        return;
    default:
        diag_err(n->span, "emit: statement form lands with a later wave");
        em->bad = true;
        return;
    }
}

void emit_block_res(Em *em, Node *b, u32 res, Ty *res_ty) {
    usize mark = em->nscopes;
    scope_push(em);
    for (usize i = 0; i < ALEN(b->u.block.stmts); i++)
        emit_stmt(em, b->u.block.stmts[i]);
    if (b->u.block.tail) {
        emit_expr(em, b->u.block.tail);
        if (res != EM_NO_RES) emit_store_local(em, res, res_ty);
    }
    // tail values sit below the cleanup traffic — net stack zero
    emit_cleanup(em, mark);
    em->nscopes = mark;
}

// ---- functions -----------------------------------------------------------------------------

// walker ids for a struct decl: the decl itself when non-generic
// (or generic with no recorded instances — never allocated, but a
// bare decl layout keeps map lookups total), plus one per recorded
// instance of a generic decl
static void assign_walkers(Em *em, Node *d, Module *home) {
    if (d->u.struct_.gparams && ALEN(d->u.struct_.gparams)) {
        InstList *il = g_ck ? ck_struct_insts_of(g_ck, d) : NULL;
        if (il)
            for (usize i = 0; i < ALEN(il->items); i++) {
                Ty *inst = ty_app(d->u.struct_.name, il->items[i].args);
                Layout *L = layout_of(em, d, home, inst);
                if (L->walker) {
                    L->walker = (u32)ALEN(em->walkers) + 1;
                    APUSH(em->walkers, L);
                }
            }
        return;
    }
    Layout *L = layout_of(em, d, home, NULL);
    if (L->walker) {
        L->walker = (u32)ALEN(em->walkers) + 1;
        APUSH(em->walkers, L);
    }
}

static u32 emit_fn(Em *em, Node *fn) {
    WType t;
    memset(&t, 0, sizeof t);
    ValType *ps = NULL, *rs = NULL;
    for (usize i = 0; i < ALEN(fn->u.fn.params); i++) {
        Ty *pt = fn->u.fn.params[i].ty;
        if (fn->u.fn.params[i].variadic
            && i + 1 == ALEN(fn->u.fn.params))
            pt = ty_slice(pt);   // the rest rides as a (ptr, len) pair
        u32 ln;
        ValType *ls = lanes_of_ty(em, pt, &ln);
        for (u32 k = 0; k < ln; k++) APUSH(ps, ls[k]);
    }
    Ty *ret = fn->u.fn.ret;
    if (ret && ret->kind != TY_UNIT) {
        u32 ln;
        ValType *ls = lanes_of_ty(em, ret, &ln);
        for (u32 k = 0; k < ln; k++) APUSH(rs, ls[k]);
    }
    t.params = ps;
    t.results = rs;
    APUSH(em->m->types, t);

    WFunc wf;
    memset(&wf, 0, sizeof wf);
    wf.typeidx = ALEN(em->m->types) - 1;
    wf.name = fn_display_name(fn);
    // pub top-level user fns (not the prelude's): the lib symbol
    // surface — the name section keeps exactly these (spec §7)
    wf.pub_name = fn->pub && !fn->u.fn.owner.id
                  && em->cur_mod && g_ck
                  && em->cur_mod != g_ck->prelude;
    // the pre-pass reserved user-fn indexes (forward calls resolve
    // before bodies emit); everything else — closures, walkers —
    // takes the next array position
    void *reserved = map_get(em->fn_idx, ptr_key(fn));
    wf.idx = reserved
        ? (u32)(uintptr_t)reserved
        : (u32)ALEN(em->m->imports) + (u32)ALEN(em->m->funcs);
    wf.code = NULL;
    wf.locals = NULL;

    // fresh emission state; params pre-bind to their slots
    em->code = NULL;
    em->locals = NULL;
    em->nlocals_alloc = 0;
    em->nframes = 0;
    em->nscopes = 0;
    if (em->slots) map_put(em->slots, "#next", NULL);
    em->slots = map_new();
    // register BEFORE the body: recursive calls resolve to this same
    // index while the body is in flight
    APUSH(em->m->funcs, wf);
    map_put(em->fn_idx, ptr_key(fn), (void *)(uintptr_t)wf.idx);
    // the parameter scope: callee-owned copies (arg reads moved
    // their +1 in), released at every exit
    scope_push(em);
    extern Local **ck_param_locals_of(Node *fn);
    Local **pl = ck_param_locals_of(fn);
    u32 pslot = 0;
    for (usize i = 0; i < ALEN(fn->u.fn.params); i++) {
        Ty *pt = fn->u.fn.params[i].ty;
        if (fn->u.fn.params[i].variadic
            && i + 1 == ALEN(fn->u.fn.params))
            pt = ty_slice(pt);
        if (pl && ALEN(pl) > i && pl[i]) {
            map_put(em->slots, ptr_key(pl[i]),
                    (void *)(uintptr_t)(pslot + 1));
            scope_track(em, pl[i], pslot,
                        ty_is_rc(em, pt) || ty_is_buf(pt));
        }
        pslot += slots_of_ty(em, pt);
    }
    em->nlocals_alloc = pslot;

    // the TCO loop: a self tail call in return position rebinds the
    // params and branches here (a bare fall-through exits normally)
    Node *saved_fn = em->cur_fn;
    em->cur_fn = fn;
    ebtv(em, OP_LOOP);
    frame_open(em, 1, SYM_NONE);
    emit_block_res(em, fn->u.fn.body, EM_NO_RES, NULL);
    // The body's normal completion (block-tail law, §17): a value fn
    // returns its tail expression; a unit fn discards a non-unit tail
    // and falls off; a body that always returns or diverges leaves
    // nothing here. (An earlier cut assumed value fns never fell
    // through — false once blocks gained tail values, so the tail
    // value sat on the void loop's stack as invalid wasm.)
    Node *tail = fn->u.fn.body->kind == ND_BLOCK
                 ? fn->u.fn.body->u.block.tail : NULL;
    bool value_fn = fn->u.fn.ret && fn->u.fn.ret->kind != TY_UNIT;
    bool tail_yields = tail && !sem_of(tail)->diverges;
    // fallthrough exit: param releases (body scopes already cleaned)
    emit_cleanup(em, 0);
    if (value_fn && tail_yields)
        e(em, OP_RETURN, 0);              // the tail IS the result
    else if (!value_fn && tail_yields)
        emit_discard_value(em, sem_of(tail)->ty);
    em->nscopes = 0;
    frame_close(em);
    e(em, OP_END, 0);
    em->cur_fn = saved_fn;
    // the fall-through past the TCO loop: unit fns just end; a value
    // fn that reached here returned above, so this is unreachable
    if (value_fn)
        e(em, OP_UNREACHABLE, 0);
    e(em, OP_END, 0);
    em->m->funcs[wf.idx - ALEN(em->m->imports)].code = em->code;
    em->m->funcs[wf.idx - ALEN(em->m->imports)].locals = em->locals;
    return wf.idx;
}

// ---- the program ------------------------------------------------------------------------------

WModule *emit_program(ModGraph *g) {
    return emit_program_with_entry(g, NULL);
}

// `entry` (the test verb, B8.2): a checked unit fn — the test
// wrapper — that becomes _start's callee instead of main. main (if
// present) still emits (a test may call it); nothing else differs.
WModule *emit_program_with_entry(ModGraph *g, Node *entry) {
    Em em;
    memset(&em, 0, sizeof em);
    em.g = g;
    em.m = wmod_new();
    em.fn_idx = map_new();
    em.anchors = map_new();
    em.layouts = map_new();
    em.elayouts = map_new();
    em.closure_idx = map_new();
    em.closure_walker = map_new();
    em.closure_fnidx = map_new();
    em.pool_by_key = map_new();
    em.static_globals = map_new();

    // statics (B7.6): module state as mutable globals with
    // comptime-folded initializers (module privacy held at check)
    {
        Module *pre = g_ck ? g_ck->prelude : NULL;
        if (pre)
            for (usize di = 0; di < ALEN(pre->pf->decls); di++) {
                Node *d = pre->pf->decls[di];
                if (d->kind != ND_STATIC) continue;
                if (!emit_static_global(&em, d, pre)) return NULL;
            }
        for (usize mi = 0; mi < ALEN(g->modules); mi++)
            for (usize di = 0; di < ALEN(g->modules[mi]->pf->decls); di++) {
                Node *d = g->modules[mi]->pf->decls[di];
                if (d->kind != ND_STATIC) continue;
                if (!emit_static_global(&em, d, g->modules[mi]))
                    return NULL;
            }
    }

    // walker pre-pass: every struct in prelude-then-BFS module order
    // with rc fields gets the next walker id (0 = none). Generic
    // structs walk per REGISTERED INSTANCE — instances size and
    // release differently (layout_of keys them apart).
    Module *pre = g_ck ? g_ck->prelude : NULL;
    if (pre) {
        em.cur_mod = pre;
        for (usize di = 0; di < ALEN(pre->pf->decls); di++) {
            Node *d = pre->pf->decls[di];
            if (d->kind != ND_STRUCT) continue;
            assign_walkers(&em, d, pre);
        }
    }
    for (usize mi = 0; mi < ALEN(g->modules); mi++) {
        Module *mod = g->modules[mi];
        em.cur_mod = mod;
        for (usize di = 0; di < ALEN(mod->pf->decls); di++) {
            Node *d = mod->pf->decls[di];
            if (d->kind != ND_STRUCT) continue;
            assign_walkers(&em, d, mod);
        }
    }
    em.cur_mod = NULL;

    // closure pre-scan (B7.4): collect closures in emission order,
    // then assign walker ids (after the struct walkers) and table
    // slots (after the walker region)
    {
        em.closures = NULL;
        {
            Node *nil = NULL;
            for (usize i = 0; i < 512; i++) APUSH(em.closures, nil);
        }
        em.nclosures = 0;
        if (pre) {
            for (usize di = 0; di < ALEN(pre->pf->decls); di++) {
                Node *d = pre->pf->decls[di];
                if (d->kind != ND_FN) continue;
                if (ALEN(d->u.fn.gparams)) continue;
                if (d->u.fn.owner.id) continue;
                usize np = ALEN(d->u.fn.params);
                if (np > 0 && d->u.fn.params[np - 1].variadic
                    && sym_eq(d->u.fn.name, intern("printf"))) continue;
                if (np > 0 && d->u.fn.params[np - 1].variadic
                    && sym_eq(d->u.fn.name, intern("eprintf"))) continue;
                if (np > 0 && d->u.fn.params[np - 1].variadic
                    && sym_eq(d->u.fn.name, intern("format"))) continue;
                if (sym_eq(d->u.fn.name, intern("io_read"))
                    || sym_eq(d->u.fn.name, intern("io_write"))
                    || sym_eq(d->u.fn.name, intern("io_open"))
                    || sym_eq(d->u.fn.name, intern("io_close"))
                    || sym_eq(d->u.fn.name, intern("str_ptr"))
                    || sym_eq(d->u.fn.name, intern("slice_ptr"))
                    || sym_eq(d->u.fn.name, intern("str_from_bytes"))) continue;
                emit_closure_scan_into(&em, d);
            }
        }
        for (usize mi = 0; mi < ALEN(g->modules); mi++) {
            Module *mod = g->modules[mi];
            for (usize di = 0; di < ALEN(mod->pf->decls); di++) {
                Node *d = mod->pf->decls[di];
                if (d->kind != ND_FN) continue;
                if (ALEN(d->u.fn.gparams)) continue;
                if (d->u.fn.owner.id) continue;
                if (sym_eq(d->u.fn.name, intern("main"))) continue;
                emit_closure_scan_into(&em, d);
            }
        }
        for (usize mi = 0; mi < ALEN(g->modules); mi++) {
            Module *mod = g->modules[mi];
            for (usize di = 0; di < ALEN(mod->pf->decls); di++) {
                Node *d = mod->pf->decls[di];
                if (d->kind == ND_IMPL) {
                    for (usize k = 0; k < ALEN(d->u.impl_.methods); k++) {
                        Node *m = d->u.impl_.methods[k];
                        if (ALEN(m->u.fn.gparams)) continue;
                        emit_closure_scan_into(&em, m);
                    }
                    continue;
                }
                if (d->kind != ND_FN || !d->u.fn.owner.id) continue;
                if (ALEN(d->u.fn.gparams)) continue;
                emit_closure_scan_into(&em, d);
            }
        }
        if (pre) {
            for (usize di = 0; di < ALEN(pre->pf->decls); di++) {
                Node *d = pre->pf->decls[di];
                if (d->kind != ND_FN || !d->u.fn.owner.id) continue;
                if (ALEN(d->u.fn.gparams)) continue;
                emit_closure_scan_into(&em, d);
            }
        }
        Node *main_fn2 = NULL;
        for (usize mi = 0; mi < ALEN(g->modules); mi++) {
            Module *mod = g->modules[mi];
            for (usize di = 0; di < ALEN(mod->pf->decls); di++) {
                Node *d = mod->pf->decls[di];
                if (d->kind == ND_FN && !d->u.fn.owner.id
                    && sym_eq(d->u.fn.name, intern("main")))
                    main_fn2 = d;
            }
        }
        if (main_fn2) emit_closure_scan_into(&em, main_fn2);
        if (entry) emit_closure_scan_into(&em, entry);
        // monomorphized generic fns (B7.5): their closures join the
        // same region, in instantiation order
        {
            Node **iclones;
            Module **ictxs;
            Module **ihomes;
            usize ninst = ck_inst_list(&iclones, &ictxs, &ihomes);
            for (usize i = 0; i < ninst; i++) {
                em.cur_mod = ictxs[i];
                g_ck->alt_home = ihomes[i];
                emit_closure_scan_into(&em, iclones[i]);
                g_ck->alt_home = NULL;
            }
        }
        emit_closure_prescan(&em);
    }

    // comparison steps (B7.5): the step set in deterministic order.
    // Table ids are assigned NOW — the base is fully determined by
    // the walker segment (dummy + walkers + slicebuf + closure
    // walkers) plus the closure bodies — because == sites resolve
    // their step ids while user fns emit, long before the segments
    // are appended.
    emit_cmp_prescan(&em);
    {
        u32 tbl = 0;
        // nclosure_walkers counts the slicebuf walker too (it is
        // nstruct-relative); the slice family follows it, so the
        // segment is dummy + walkers + closure walkers + slice
        // family + closure bodies
        if (ALEN(em.walkers) || em.nclosure_walkers || em.nclosures
            || em.nslice_walkers)
            tbl = 1 + (u32)ALEN(em.walkers)
                  + (u32)em.nclosure_walkers
                  + (u32)em.nslice_walkers + (u32)em.nclosures;
        emit_cmp_assign_ids(&em, tbl);
    }

    em.nkernel = kernel_install(em.m,
                                (u32)ALEN(em.walkers)
                                + (u32)em.nclosure_walkers);

    // fn-index pre-pass (B8.3): reserve every non-generic fn's
    // index in emission order BEFORE any body emits, so forward
    // calls between free fns and calls into monomorphized
    // instances resolve regardless of source order (the one-pass
    // form only worked when callers emitted after callees —
    // helpers after publics, generic calls outside main, all
    // failed "callee was not emitted"). The loops below MUST
    // mirror the body-emission order exactly.
    {
        // kernel fns are already in the array — reservations start
        // after them
        u32 next = (u32)ALEN(em.m->imports) + (u32)ALEN(em.m->funcs);
        #define RESERVE(f) do { \
            if (!map_get(em.fn_idx, ptr_key(f))) \
                map_put(em.fn_idx, ptr_key(f), \
                        (void *)(uintptr_t)next); \
            next++; \
        } while (0)
        if (pre) {
            for (usize di = 0; di < ALEN(pre->pf->decls); di++) {
                Node *d = pre->pf->decls[di];
                if (d->kind != ND_FN) continue;
                if (ALEN(d->u.fn.gparams)) continue;
                if (d->u.fn.owner.id) continue;
                usize np = ALEN(d->u.fn.params);
                if (np > 0 && d->u.fn.params[np - 1].variadic
                    && (sym_eq(d->u.fn.name, intern("printf"))
                        || sym_eq(d->u.fn.name, intern("eprintf"))
                        || sym_eq(d->u.fn.name, intern("format"))))
                    continue;
                // the syscall anchors desugar and never emit —
                // reserving them would skew every later index
                if (sym_eq(d->u.fn.name, intern("io_read"))
                    || sym_eq(d->u.fn.name, intern("io_write"))
                    || sym_eq(d->u.fn.name, intern("io_open"))
                    || sym_eq(d->u.fn.name, intern("io_close"))
                    || sym_eq(d->u.fn.name, intern("str_ptr"))
                    || sym_eq(d->u.fn.name, intern("slice_ptr"))
                    || sym_eq(d->u.fn.name, intern("str_from_bytes")))
                    continue;
                RESERVE(d);
            }
        }
        for (usize mi = 0; mi < ALEN(g->modules); mi++) {
            Module *mod = g->modules[mi];
            for (usize di = 0; di < ALEN(mod->pf->decls); di++) {
                Node *d = mod->pf->decls[di];
                if (d->kind == ND_IMPL) {
                    for (usize k = 0; k < ALEN(d->u.impl_.methods); k++) {
                        Node *m = d->u.impl_.methods[k];
                        if (ALEN(m->u.fn.gparams)) continue;
                        RESERVE(m);
                    }
                    continue;
                }
                if (d->kind != ND_FN || !d->u.fn.owner.id) continue;
                if (ALEN(d->u.fn.gparams)) continue;
                RESERVE(d);
            }
        }
        for (usize mi = 0; mi < ALEN(g->modules); mi++) {
            Module *mod = g->modules[mi];
            for (usize di = 0; di < ALEN(mod->pf->decls); di++) {
                Node *d = mod->pf->decls[di];
                if (d->kind != ND_FN) continue;
                if (ALEN(d->u.fn.gparams)) continue;
                if (d->u.fn.owner.id) continue;
                if (sym_eq(d->u.fn.name, intern("main"))) continue;
                RESERVE(d);
            }
        }
        if (pre) {
            for (usize di = 0; di < ALEN(pre->pf->decls); di++) {
                Node *d = pre->pf->decls[di];
                if (d->kind == ND_IMPL) {
                    for (usize k = 0; k < ALEN(d->u.impl_.methods); k++) {
                        Node *m = d->u.impl_.methods[k];
                        if (ALEN(m->u.fn.gparams)) continue;
                        RESERVE(m);
                    }
                    continue;
                }
                if (d->kind != ND_FN || !d->u.fn.owner.id) continue;
                if (ALEN(d->u.fn.gparams)) continue;
                RESERVE(d);
            }
        }
        {
            Node **iclones;
            Module **ictxs;
            Module **ihomes;
            usize ninst = ck_inst_list(&iclones, &ictxs, &ihomes);
            for (usize i = 0; i < ninst; i++) RESERVE(iclones[i]);
        }
        // the tail: main, then the test entry when under the verb
        {
            Node *tail_main = NULL;
            for (usize di = 0; di < ALEN(g->root->pf->decls); di++) {
                Node *d = g->root->pf->decls[di];
                if (d->kind == ND_FN && sym_eq(d->u.fn.name, intern("main"))
                    && !d->u.fn.owner.id)
                    tail_main = d;
            }
            if (tail_main) RESERVE(tail_main);
            if (entry) RESERVE(entry);
        }
        #undef RESERVE
    }

    // the prelude module first (its fns precede user code; the
    // printf-family anchors desugar at call sites and never emit)
    if (pre) {
        em.cur_mod = pre;
        for (usize di = 0; di < ALEN(pre->pf->decls); di++) {
            Node *d = pre->pf->decls[di];
            if (d->kind != ND_FN) continue;
            if (ALEN(d->u.fn.gparams)) continue;   // generic: B7.5
            if (d->u.fn.owner.id) continue;        // methods: below
            usize np = ALEN(d->u.fn.params);
            if (np > 0 && d->u.fn.params[np - 1].variadic
                && (sym_eq(d->u.fn.name, intern("printf"))
                    || sym_eq(d->u.fn.name, intern("eprintf"))
                    || sym_eq(d->u.fn.name, intern("format")))) {
                map_put(em.anchors, ptr_key(d), (void *)(uintptr_t)1);
                continue;
            }
            if (sym_eq(d->u.fn.name, intern("io_read"))
                    || sym_eq(d->u.fn.name, intern("io_write"))
                    || sym_eq(d->u.fn.name, intern("io_open"))
                    || sym_eq(d->u.fn.name, intern("io_close"))
                    || sym_eq(d->u.fn.name, intern("str_ptr"))
                    || sym_eq(d->u.fn.name, intern("slice_ptr"))
                    || sym_eq(d->u.fn.name, intern("str_from_bytes"))) {
                map_put(em.anchors, ptr_key(d), (void *)(uintptr_t)1);
                continue;
            }
            emit_fn(&em, d);
        }
    }

    // methods and impl methods FIRST — free fns dispatch to them
    // (operator impls above all); modules BFS, decls source
    for (usize mi = 0; mi < ALEN(g->modules); mi++) {
        Module *mod = g->modules[mi];
        em.cur_mod = mod;
        for (usize di = 0; di < ALEN(mod->pf->decls); di++) {
            Node *d = mod->pf->decls[di];
            if (d->kind == ND_IMPL) {
                // impl methods are ordinary methods of the target
                for (usize k = 0; k < ALEN(d->u.impl_.methods); k++) {
                    Node *m = d->u.impl_.methods[k];
                    if (ALEN(m->u.fn.gparams)) continue;
                    emit_fn(&em, m);
                }
                continue;
            }
            if (d->kind != ND_FN || !d->u.fn.owner.id) continue;
            if (ALEN(d->u.fn.gparams)) continue;   // generic: B7.5
            emit_fn(&em, d);
        }
    }
    // user free fns in deterministic order: modules BFS, decls source
    for (usize mi = 0; mi < ALEN(g->modules); mi++) {
        Module *mod = g->modules[mi];
        em.cur_mod = mod;
        for (usize di = 0; di < ALEN(mod->pf->decls); di++) {
            Node *d = mod->pf->decls[di];
            if (d->kind != ND_FN) continue;
            if (d->kind == ND_FN && ALEN(d->u.fn.gparams)) continue;
            if (d->u.fn.owner.id) continue;
            if (sym_eq(d->u.fn.name, intern("main"))) continue;
            emit_fn(&em, d);
        }
    }
    // the prelude's methods (impl blocks), if any
    if (pre) {
        em.cur_mod = pre;
        for (usize di = 0; di < ALEN(pre->pf->decls); di++) {
            Node *d = pre->pf->decls[di];
            if (d->kind == ND_IMPL) {
                for (usize k = 0; k < ALEN(d->u.impl_.methods); k++) {
                    Node *m = d->u.impl_.methods[k];
                    if (ALEN(m->u.fn.gparams)) continue;
                    emit_fn(&em, m);
                }
                continue;
            }
            if (d->kind != ND_FN || !d->u.fn.owner.id) continue;
            if (ALEN(d->u.fn.gparams)) continue;
            emit_fn(&em, d);
        }
    }

    // monomorphized generic fns (B7.5 part 2): first-use
    // instantiations recorded by the checker, in creation order.
    // The emit context mirrors the re-check: types resolve at the
    // instantiation site, declarations at the generic's home
    {
        Node **iclones;
        Module **ictxs;
        Module **ihomes;
        usize ninst = ck_inst_list(&iclones, &ictxs, &ihomes);
        for (usize i = 0; i < ninst; i++) {
            em.cur_mod = ictxs[i];
            g_ck->alt_home = ihomes[i];
            emit_fn(&em, iclones[i]);
            g_ck->alt_home = NULL;
        }
    }

    // main + _start
    Node *main_fn = NULL;
    for (usize di = 0; di < ALEN(g->root->pf->decls); di++) {
        Node *d = g->root->pf->decls[di];
        if (d->kind == ND_FN && sym_eq(d->u.fn.name, intern("main"))
            && !d->u.fn.owner.id)
            main_fn = d;
    }
    u32 main_idx = UINT32_MAX;
    if (entry) {
        if (main_fn) {
            em.cur_mod = g->root;
            emit_fn(&em, main_fn);
        }
        em.cur_mod = g->root;
        main_idx = emit_fn(&em, entry);
        main_fn = entry;   // _start's shape: unit callee, exit 0
    } else if (main_fn) {
        em.cur_mod = g->root;
        main_idx = emit_fn(&em, main_fn);
    }
    // the artifact shape (the symbol policy, spec §7): an entry
    // without main (and not under the test verb) is a lib artifact
    em.m->lib_artifact = !main_fn && !entry;
    em.m->debug_names = g_emit_debug_names;

    // _start: call main; proc_exit(main() or 0)
    {
        WType t;
        memset(&t, 0, sizeof t);
        APUSH(em.m->types, t);
        WFunc wf;
        memset(&wf, 0, sizeof wf);
        wf.typeidx = ALEN(em.m->types) - 1;
        wf.name = "_start";
        wf.idx = (u32)ALEN(em.m->imports) + (u32)ALEN(em.m->funcs);
        em.code = NULL;
        em.locals = NULL;
        em.nlocals_alloc = 0;
        em.nframes = 0;
        em.nscopes = 0;
        em.cur_mod = g->root;
        em.slots = map_new();
        if (main_idx != UINT32_MAX) {
            bool exits = main_fn->u.fn.ret
                         && main_fn->u.fn.ret->kind != TY_UNIT;
            if (exits && lane_of(main_fn->u.fn.ret) != VT_I32) {
                diag_err(main_fn->span, "emit: main returns a non-i32");
                em.bad = true;
            }
            e(&em, OP_CALL, main_idx);
            if (!exits) e(&em, OP_I32_CONST, 0);   // unit main: exit 0
        } else {
            e(&em, OP_I32_CONST, 0);
        }
        e(&em, OP_CALL, 1);   // proc_exit import index 1
        e(&em, OP_UNREACHABLE, 0);
        e(&em, OP_END, 0);
        wf.code = em.code;
        wf.locals = em.locals;
        APUSH(em.m->funcs, wf);
        WExport ex = { .kind = EXP_FUNC, .name = "_start", .idx = wf.idx };
        APUSH(em.m->exports, ex);
    }

    // drop walkers: one fn per walker id; the table lists a dummy at
    // slot 0 (id 0 = no managed fields, never called) then the
    // walkers in id order — k.release dispatches through table 0.
    // Closure walkers (B7.4) append after the struct walkers, and
    // the segment always carries the dummy so id alignment holds.
    if (ALEN(em.walkers) || em.nclosure_walkers || em.nclosures) {
        WElem el;
        memset(&el, 0, sizeof el);
        u32 dummy0 = 0;
        APUSH(el.func_idxs, dummy0);   // patched to a real fn below
        for (usize i = 0; i < ALEN(em.walkers); i++) {
            Layout *L = em.walkers[i];
            WType wt;
            memset(&wt, 0, sizeof wt);
            ValType *wp = NULL;
            ValType w0 = VT_I32;
            APUSH(wp, w0);
            wt.params = wp;
            APUSH(em.m->types, wt);
            WFunc wf;
            memset(&wf, 0, sizeof wf);
            wf.typeidx = ALEN(em.m->types) - 1;
            wf.name = arena_sprintf(g_ar, "k.walk.%s",
                                    sym_str(L->decl->u.struct_.name));
            wf.idx = (u32)ALEN(em.m->imports) + (u32)ALEN(em.m->funcs);
            em.code = NULL;
            em.locals = NULL;
            em.nlocals_alloc = 1;   // param 0: the block pointer
            em.nframes = 0;
            em.slots = map_new();
            APUSH(em.m->funcs, wf);
            // body: release each managed field — rc refs and bufs
            // directly; enum fields park their lane row then row-
            // release the live variant's payloads. The layout's
            // field list is the INSTANCE's (substituted).
            for (usize fi = 0; fi < ALEN(L->decl->u.struct_.fields); fi++) {
                Ty *ft = L->ftys ? L->ftys[fi]
                                : L->decl->u.struct_.fields[fi].ty;
                if (ft && ft->kind == TY_APP
                    && enum_decl_of(&em, ft)) {
                    if (!enum_has_managed(&em, ft)) continue;
                    u32 ln = 0;
                    ValType *fl = lanes_of_ty(&em, ft, &ln);
                    u32 b = em.nlocals_alloc;
                    for (u32 k = 0; k < ln; k++)
                        APUSH(em.locals, fl[k]);
                    em.nlocals_alloc += ln;
                    u32 bo = 0;
                    for (u32 k = 0; k < ln; k++) {
                        e(&em, OP_LOCAL_GET, 0);
                        e(&em, OP_I32_CONST, L->offs[fi] + bo);
                        e(&em, OP_I32_ADD, 0);
                        if (fl[k] == VT_I64) e(&em, OP_I64_LOAD, 0);
                        else if (fl[k] == VT_F64) e(&em, OP_F64_LOAD, 0);
                        else if (fl[k] == VT_F32) e(&em, OP_F32_LOAD, 0);
                        else e(&em, OP_I32_LOAD, 0);
                        e(&em, OP_LOCAL_SET, b + k);
                        bo += (u32)emit_lane_bytes(fl[k]);
                    }
                    emit_enum_row_release(&em, ft, b);
                    continue;
                }
                if (ft->kind == TY_WEAK) {
                    e(&em, OP_LOCAL_GET, 0);
                    e(&em, OP_I32_CONST, L->offs[fi]);
                    e(&em, OP_I32_ADD, 0);
                    e(&em, OP_I32_LOAD, 0);
                    e(&em, OP_CALL, k_ids.wrelease);
                    continue;
                }
                if (!ty_is_rc(&em, ft) && !ty_is_buf(ft)) continue;
                e(&em, OP_LOCAL_GET, 0);
                e(&em, OP_I32_CONST, L->offs[fi]);
                e(&em, OP_I32_ADD, 0);
                e(&em, OP_I32_LOAD, 0);
                e(&em, OP_CALL, ty_is_buf(ft) ? k_ids.srelease
                                              : k_ids.release);
            }
            e(&em, OP_END, 0);
            em.m->funcs[wf.idx - ALEN(em.m->imports)].code = em.code;
            em.m->funcs[wf.idx - ALEN(em.m->imports)].locals = em.locals;
            u32 widx = wf.idx;
            APUSH(el.func_idxs, widx);
        }

        // the []string rest-buffer walker (variadics) rides the
        // table right after the struct walkers
        emit_slicebuf_walker(&em);
        {
            u32 fi = (u32)ALEN(em.m->imports) + (u32)ALEN(em.m->funcs) - 1;
            APUSH(el.func_idxs, fi);
        }

        // the managed-element slice walker family (B7.5), in the
        // same first-use order the ids were assigned
        if (g_ck && g_ck->slice_elem_list)
            for (usize i = 0; i < ALEN(g_ck->slice_elem_list); i++) {
                emit_slice_elem_walker(&em,
                                       g_ck->slice_elem_list[i]);
                u32 fi = (u32)ALEN(em.m->imports)
                         + (u32)ALEN(em.m->funcs) - 1;
                APUSH(el.func_idxs, fi);
            }

        // closures (B7.4): bodies in pre-scan order; managed-capture
        // walker fns join this same segment (ids continue); closure
        // table slots form the second segment after the walkers
        emit_all_closures(&em);
        for (usize i = 0; i < em.nclosures; i++) {
            if (!map_get(em.closure_walker, ptr_key(em.closures[i])))
                continue;
            emit_closure_walker(&em, em.closures[i]);
            u32 fi = (u32)ALEN(em.m->imports)
                     + (u32)ALEN(em.m->funcs) - 1;
            APUSH(el.func_idxs, fi);
        }
        el.func_idxs[0] = (u32)ALEN(em.m->imports);   // dummy: any fn (kernel's)
        APUSH(em.m->elems, el);
        if (em.nclosures) {
            WElem cf;
            memset(&cf, 0, sizeof cf);
            for (usize i = 0; i < em.nclosures; i++) {
                void *hit = map_get(em.closure_fnidx,
                                    ptr_key(em.closures[i]));
                u32 fi = hit ? (u32)(uintptr_t)hit - 1 : 0;
                APUSH(cf.func_idxs, fi);
            }
            APUSH(em.m->elems, cf);
        }
    } else if (em.nclosures) {
        emit_all_closures(&em);
    }

    // comparison steps (B7.5): two more element segments after the
    // walkers/closures — [eq steps][hash steps], ids continuing the
    // table space
    if (em.n_cmp_steps) {
        // the steps emit contiguously: eq fns then hash fns
        u32 eq0 = (u32)ALEN(em.m->imports) + (u32)ALEN(em.m->funcs);
        emit_cmp_steps(&em);
        {
            WElem es;
            memset(&es, 0, sizeof es);
            for (usize i = 0; i < ALEN(em.cmp_decls); i++) {
                u32 fi = eq0 + (u32)i;
                APUSH(es.func_idxs, fi);
            }
            APUSH(em.m->elems, es);
        }
        {
            WElem hs;
            memset(&hs, 0, sizeof hs);
            u32 h0 = eq0 + (u32)ALEN(em.cmp_decls);
            for (usize i = 0; i < ALEN(em.cmp_decls); i++) {
                u32 fi = h0 + (u32)i;
                APUSH(hs.func_idxs, fi);
            }
            APUSH(em.m->elems, hs);
        }
    }

    // the string pool rides the data segments (kernel state first)
    for (usize i = 0; i < ALEN(em.pool_segs); i++) {
        WData d = em.pool_segs[i];
        APUSH(em.m->data, d);
    }
    if (em.bad) return NULL;
    return em.m;
}
