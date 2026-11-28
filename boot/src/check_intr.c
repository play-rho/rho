// check_intr.c — the intrinsics table's checker seats (W.R11,
// type-system §19.1/§19.2), split from check_call.c at the
// file-size law's 2000-line cap (a pure move: the table, its
// arity/typing walk, and the parse-shape decoder, byte for
// byte — the call checker keeps ck_call's dispatch seat).

#include "check_i.h"

// W.R11: the intrinsic table. Signatures are fixed; the ids ride
// the Sem to the emitter. `reinterpret` takes its target from the
// consumer's want (annotation) — inference alone cannot pick it.
static const char *intr_seg(Sym s) { return sym_str(s); }

// the ns/name of an intrinsics call, whichever parse shape it took
static Node *intr_arg(Node *e, usize i) {
    return e->kind == ND_CALL ? e->u.call.args[i] : e->u.method.args[i];
}

static bool ck_intr_parts(Node *e, const char **ns, const char **nm) {
    if (e->kind == ND_METHOD
        && e->u.method.recv->kind == ND_FIELD
        && e->u.method.recv->u.field.recv->kind == ND_PATH
        && ALEN(e->u.method.recv->u.field.recv->u.path.segs) == 1
        && sym_eq(e->u.method.recv->u.field.recv->u.path.segs[0],
                  intern("intrinsics"))) {
        *ns = intr_seg(e->u.method.recv->u.field.name);
        *nm = intr_seg(e->u.method.name);
        return true;
    }
    if (e->kind == ND_METHOD && e->u.method.recv->kind == ND_PATH
        && ALEN(e->u.method.recv->u.path.segs) == 2
        && sym_eq(e->u.method.recv->u.path.segs[0], intern("intrinsics"))) {
        *ns = intr_seg(e->u.method.recv->u.path.segs[1]);
        *nm = intr_seg(e->u.method.name);
        return true;
    }
    if (e->kind == ND_CALL && e->u.call.callee->kind == ND_PATH
        && ALEN(e->u.call.callee->u.path.segs) == 3
        && sym_eq(e->u.call.callee->u.path.segs[0], intern("intrinsics"))) {
        *ns = intr_seg(e->u.call.callee->u.path.segs[1]);
        *nm = intr_seg(e->u.call.callee->u.path.segs[2]);
        return true;
    }
    return false;
}

bool ck_is_intrinsic_call(Node *e) {
    const char *ns, *nm;
    return ck_intr_parts(e, &ns, &nm);
}

Ty *ck_intrinsic(Ck *c, Node *e, Ty *want) {
    Sem *s = sem_of(e);
    const char *ns = NULL, *nm = NULL;
    ck_intr_parts(e, &ns, &nm);
    usize na = e->kind == ND_CALL ? ALEN(e->u.call.args)
                                  : ALEN(e->u.method.args);
    if (!c->in_unsafe) {
        diag_err(e->span, "intrinsics are the unsafe window: wrap the "
                 "call in unsafe { ... }");
        for (usize i = 0; i < na; i++) ck_expr(c, intr_arg(e, i), NULL);
        return sem_set(e, ty_err())->ty;
    }
    int id = INTR_NONE;
    bool core = strcmp(ns, "core") == 0;
    bool wasm = strcmp(ns, "wasm") == 0;
    if (core && strcmp(nm, "alloc") == 0) id = INTR_ALLOC;
    else if (core && strcmp(nm, "free") == 0) id = INTR_FREE;
    else if (core && strcmp(nm, "realloc") == 0) id = INTR_REALLOC;
    else if (core && strcmp(nm, "memcpy") == 0) id = INTR_MEMCPY;
    else if (core && strcmp(nm, "memmove") == 0) id = INTR_MEMMOVE;
    else if (core && strcmp(nm, "memset") == 0) id = INTR_MEMSET;
    else if (core && strcmp(nm, "size_of") == 0) id = INTR_SIZE_OF;
    else if (core && strcmp(nm, "align_of") == 0) id = INTR_ALIGN_OF;
    else if (core && strcmp(nm, "load") == 0) id = INTR_LOAD;
    else if (core && strcmp(nm, "store") == 0) id = INTR_STORE;
    else if (core && strcmp(nm, "ptr_add") == 0) id = INTR_PTR_ADD;
    else if (core && strcmp(nm, "reinterpret") == 0) id = INTR_REINTERPRET;
    else if (wasm && strcmp(nm, "memory_size") == 0) id = INTR_MEM_SIZE;
    else if (wasm && strcmp(nm, "memory_grow") == 0) id = INTR_MEM_GROW;
    else if (strcmp(ns, "v128") == 0) {
        // W.0.2.3j (§19.1): the SIMD minimal set — four lane
        // widths; the id table is append-only
        if (strcmp(nm, "splat_i32x4") == 0) id = INTR_V128_SPLAT_I32X4;
        else if (strcmp(nm, "splat_i64x2") == 0) id = INTR_V128_SPLAT_I64X2;
        else if (strcmp(nm, "splat_f32x4") == 0) id = INTR_V128_SPLAT_F32X4;
        else if (strcmp(nm, "splat_f64x2") == 0) id = INTR_V128_SPLAT_F64X2;
        else if (strcmp(nm, "extract_i32x4") == 0) id = INTR_V128_EXTRACT_I32X4;
        else if (strcmp(nm, "extract_i64x2") == 0) id = INTR_V128_EXTRACT_I64X2;
        else if (strcmp(nm, "extract_f32x4") == 0) id = INTR_V128_EXTRACT_F32X4;
        else if (strcmp(nm, "extract_f64x2") == 0) id = INTR_V128_EXTRACT_F64X2;
        else if (strcmp(nm, "replace_i32x4") == 0) id = INTR_V128_REPLACE_I32X4;
        else if (strcmp(nm, "replace_i64x2") == 0) id = INTR_V128_REPLACE_I64X2;
        else if (strcmp(nm, "replace_f32x4") == 0) id = INTR_V128_REPLACE_F32X4;
        else if (strcmp(nm, "replace_f64x2") == 0) id = INTR_V128_REPLACE_F64X2;
        else if (strcmp(nm, "add_i32x4") == 0) id = INTR_V128_ADD_I32X4;
        else if (strcmp(nm, "add_i64x2") == 0) id = INTR_V128_ADD_I64X2;
        else if (strcmp(nm, "add_f32x4") == 0) id = INTR_V128_ADD_F32X4;
        else if (strcmp(nm, "add_f64x2") == 0) id = INTR_V128_ADD_F64X2;
        else if (strcmp(nm, "sub_i32x4") == 0) id = INTR_V128_SUB_I32X4;
        else if (strcmp(nm, "sub_i64x2") == 0) id = INTR_V128_SUB_I64X2;
        else if (strcmp(nm, "sub_f32x4") == 0) id = INTR_V128_SUB_F32X4;
        else if (strcmp(nm, "sub_f64x2") == 0) id = INTR_V128_SUB_F64X2;
        else if (strcmp(nm, "mul_i32x4") == 0) id = INTR_V128_MUL_I32X4;
        else if (strcmp(nm, "mul_i64x2") == 0) id = INTR_V128_MUL_I64X2;
        else if (strcmp(nm, "mul_f32x4") == 0) id = INTR_V128_MUL_F32X4;
        else if (strcmp(nm, "mul_f64x2") == 0) id = INTR_V128_MUL_F64X2;
        else if (strcmp(nm, "bitand") == 0) id = INTR_V128_BITAND;
        else if (strcmp(nm, "bitor") == 0) id = INTR_V128_BITOR;
        else if (strcmp(nm, "bitxor") == 0) id = INTR_V128_BITXOR;
        else if (strcmp(nm, "load") == 0) id = INTR_V128_LOAD;
        else if (strcmp(nm, "store") == 0) id = INTR_V128_STORE;
    }
    else if (strcmp(ns, "native") == 0
             && (strcmp(nm, "isa") == 0 || strcmp(nm, "os") == 0
                 || strcmp(nm, "page_size") == 0
                 || strcmp(nm, "data_ptr") == 0
                 || strcmp(nm, "fn_sym") == 0)) {
        // 9c-2 (type-system §19.2, D6): intrinsics.native.* names
        // NATIVE facts — compile-time constants of the target the
        // native backends fold. Boot is the wasm-only toolchain:
        // the whole table refuses by name on this road (the
        // split's own law, the memory_grow twin's mirror; self
        // mirrors the text, road 0). A name outside the closed
        // set is an unknown intrinsic on every road alike (the
        // generic bail below renders it)
        diag_err(e->span, "intrinsics.native.%s names native facts "
                 "(type-system §19.2: the wasm roads never gain a "
                 "machine fact — the native backends are the "
                 "compiler's own lane)", nm);
        for (usize i = 0; i < na; i++) ck_expr(c, intr_arg(e, i), NULL);
        return sem_set(e, ty_err())->ty;
    }
    else if (wasm && strcmp(nm, "table_size") == 0) {
        // rides a later cut: table.size is a prefixed opcode (0xFC
        // 0x10) the writers do not carry, and the table is kernel-
        // internal today — recorded in the TODO tail
        diag_err(e->span, "intrinsics.wasm.table_size rides a later "
                 "0.2.x cut (the table is kernel-internal today)");
        for (usize i = 0; i < na; i++) ck_expr(c, intr_arg(e, i), NULL);
        return sem_set(e, ty_err())->ty;
    }
    else {
        diag_err(e->span, "unknown intrinsic 'intrinsics.%s.%s'", ns, nm);
        for (usize i = 0; i < na; i++) ck_expr(c, intr_arg(e, i), NULL);
        return sem_set(e, ty_err())->ty;
    }
    // arity + argument typing per entry; the operand types ride the
    // arg sems for the emitter (load/store pick the lane there)
    Ty *a0 = NULL, *a1 = NULL;
    switch (id) {
    case INTR_ALLOC:
        if (na != 1) { diag_err(e->span, "intrinsics.core.alloc takes 1 arg"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        if (!ty_is_int(a0) && !ty_is_err(a0)) { diag_err(e->span, "intrinsics.core.alloc wants an integer size"); goto bad; }
        s->intrinsic = id;
        return sem_set(e, ty_ptr(ty_new(TY_U8)))->ty;
    case INTR_FREE:
        if (na != 1) { diag_err(e->span, "intrinsics.core.free takes 1 arg"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        if (a0->kind != TY_PTR && !ty_is_err(a0)) { diag_err(e->span, "intrinsics.core.free wants a ptr"); goto bad; }
        s->intrinsic = id;
        return sem_set(e, ty_unit())->ty;
    case INTR_REALLOC:
        if (na != 3) { diag_err(e->span, "intrinsics.core.realloc takes 3 args"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        ck_expr(c, intr_arg(e, 1), NULL);
        ck_expr(c, intr_arg(e, 2), NULL);
        if (a0->kind != TY_PTR && !ty_is_err(a0)) { diag_err(e->span, "intrinsics.core.realloc wants a ptr first"); goto bad; }
        s->intrinsic = id;
        return sem_set(e, ty_ptr(ty_new(TY_U8)))->ty;
    case INTR_MEMCPY:
    case INTR_MEMMOVE:
        if (na != 3) { diag_err(e->span, "intrinsics.core.%s takes 3 args", nm); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        a1 = ck_expr(c, intr_arg(e, 1), NULL);
        ck_expr(c, intr_arg(e, 2), NULL);
        if ((a0->kind != TY_PTR && !ty_is_err(a0))
            || (a1->kind != TY_PTR && !ty_is_err(a1))) {
            diag_err(e->span, "intrinsics.core.%s wants ptr, ptr, len", nm);
            goto bad;
        }
        s->intrinsic = id;
        return sem_set(e, ty_unit())->ty;
    case INTR_MEMSET:
        if (na != 3) { diag_err(e->span, "intrinsics.core.memset takes 3 args"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        ck_expr(c, intr_arg(e, 1), NULL);
        ck_expr(c, intr_arg(e, 2), NULL);
        if (a0->kind != TY_PTR && !ty_is_err(a0)) { diag_err(e->span, "intrinsics.core.memset wants a ptr first"); goto bad; }
        s->intrinsic = id;
        return sem_set(e, ty_unit())->ty;
    case INTR_SIZE_OF:
    case INTR_ALIGN_OF:
        if (na != 1) { diag_err(e->span, "intrinsics.core.%s takes 1 arg", nm); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        if (ty_is_err(a0)) goto bad;
        s->intrinsic = id;
        return sem_set(e, ty_new(TY_I32))->ty;
    case INTR_LOAD:
        if (na != 1) { diag_err(e->span, "intrinsics.core.load takes 1 arg"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        if (a0->kind != TY_PTR && !ty_is_err(a0)) { diag_err(e->span, "intrinsics.core.load wants a ptr"); goto bad; }
        if (a0->kind == TY_PTR && !ty_is_scalar(a0->u.elem)) {
            diag_err(e->span, "intrinsics.core.load takes a SCALAR element "
                     "ptr, got ptr[%s]", ty_fmt(a0->u.elem));
            goto bad;
        }
        s->intrinsic = id;
        return sem_set(e, a0->kind == TY_PTR ? a0->u.elem : ty_err())->ty;
    case INTR_STORE:
        if (na != 2) { diag_err(e->span, "intrinsics.core.store takes 2 args"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        a1 = ck_expr(c, intr_arg(e, 1),
                     a0->kind == TY_PTR ? a0->u.elem : NULL);
        if (a0->kind != TY_PTR && !ty_is_err(a0)) { diag_err(e->span, "intrinsics.core.store wants a ptr first"); goto bad; }
        if (a0->kind == TY_PTR && !ty_is_scalar(a0->u.elem)) {
            diag_err(e->span, "intrinsics.core.store takes a SCALAR element "
                     "ptr, got ptr[%s]", ty_fmt(a0->u.elem));
            goto bad;
        }
        s->intrinsic = id;
        return sem_set(e, ty_unit())->ty;
    case INTR_PTR_ADD: {
        if (na != 2) { diag_err(e->span, "intrinsics.core.ptr_add takes 2 args"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        ck_expr(c, intr_arg(e, 1), NULL);
        if (a0->kind != TY_PTR && !ty_is_err(a0)) { diag_err(e->span, "intrinsics.core.ptr_add wants a ptr first"); goto bad; }
        s->intrinsic = id;
        return sem_set(e, a0)->ty;
    }
    case INTR_REINTERPRET: {
        if (na != 1) { diag_err(e->span, "intrinsics.core.reinterpret takes 1 arg"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        if (a0->kind != TY_PTR && !ty_is_err(a0)) { diag_err(e->span, "intrinsics.core.reinterpret wants a ptr"); goto bad; }
        if (!want || want->kind != TY_PTR) {
            diag_err(e->span, "intrinsics.core.reinterpret needs the "
                     "consumer's element type (annotate the binding)");
            goto bad;
        }
        s->intrinsic = id;
        return sem_set(e, want)->ty;
    }
    case INTR_MEM_SIZE:
        if (na != 0) { diag_err(e->span, "intrinsics.wasm.%s takes no args", nm); goto bad; }
        s->intrinsic = id;
        return sem_set(e, ty_new(TY_I32))->ty;
    case INTR_MEM_GROW:
        if (na != 1) { diag_err(e->span, "intrinsics.wasm.memory_grow takes 1 arg"); goto bad; }
        ck_expr(c, intr_arg(e, 0), NULL);
        s->intrinsic = id;
        return sem_set(e, ty_new(TY_I32))->ty;
    case INTR_V128_SPLAT_I32X4: case INTR_V128_SPLAT_I64X2:
    case INTR_V128_SPLAT_F32X4: case INTR_V128_SPLAT_F64X2: {
        // §19.1: every lane holds the operand
        if (na != 1) { diag_err(e->span, "intrinsics.v128.%s takes 1 arg", nm); goto bad; }
        Ty *elem_want = id == INTR_V128_SPLAT_I32X4 ? ty_new(TY_I32)
                 : id == INTR_V128_SPLAT_I64X2 ? ty_new(TY_I64)
                 : id == INTR_V128_SPLAT_F32X4 ? ty_new(TY_F32)
                 : ty_new(TY_F64);
        Ty *at = ck_expr(c, intr_arg(e, 0), elem_want);
        if (!ty_eq(at, elem_want) && !ty_is_err(at)) {
            diag_err(e->span, "intrinsics.v128.%s wants '%s', got '%s'",
                     nm, ty_fmt(elem_want), ty_fmt(at));
            goto bad;
        }
        s->intrinsic = id;
        return sem_set(e, ty_new(TY_V128))->ty;
    }
    case INTR_V128_EXTRACT_I32X4: case INTR_V128_EXTRACT_I64X2:
    case INTR_V128_EXTRACT_F32X4: case INTR_V128_EXTRACT_F64X2:
    case INTR_V128_REPLACE_I32X4: case INTR_V128_REPLACE_I64X2:
    case INTR_V128_REPLACE_F32X4: case INTR_V128_REPLACE_F64X2: {
        // §19.1: (v128, lane-lit) -> lane / (v128, lane-lit, lane) -> v128
        bool repl = id >= INTR_V128_REPLACE_I32X4
                    && id <= INTR_V128_REPLACE_F64X2;
        usize want_n = repl ? 3 : 2;
        if (na != want_n) {
            diag_err(e->span, "intrinsics.v128.%s takes %zu arg(s)",
                     nm, want_n);
            goto bad;
        }
        Ty *vt = ck_expr(c, intr_arg(e, 0), NULL);
        if (vt->kind != TY_V128 && !ty_is_err(vt)) {
            diag_err(e->span, "intrinsics.v128.%s wants a v128 first",
                     nm);
            goto bad;
        }
        // the lane index is a comptime literal in range
        Node *ln = intr_arg(e, 1);
        u32 lanes = (id == INTR_V128_EXTRACT_I64X2
                     || id == INTR_V128_EXTRACT_F64X2
                     || id == INTR_V128_REPLACE_I64X2
                     || id == INTR_V128_REPLACE_F64X2) ? 2 : 4;
        if (ln->kind != ND_INT || ln->u.lit.ival >= lanes) {
            diag_err(e->span, "intrinsics.v128.%s: the lane index is "
                     "a literal 0..%u", nm, lanes - 1);
            goto bad;
        }
        if (repl) {
            Ty *elem_want = id == INTR_V128_REPLACE_I32X4 ? ty_new(TY_I32)
                     : id == INTR_V128_REPLACE_I64X2 ? ty_new(TY_I64)
                     : id == INTR_V128_REPLACE_F32X4 ? ty_new(TY_F32)
                     : ty_new(TY_F64);
            Ty *at = ck_expr(c, intr_arg(e, 2), elem_want);
            if (!ty_eq(at, elem_want) && !ty_is_err(at)) {
                diag_err(e->span, "intrinsics.v128.%s wants '%s', got "
                         "'%s'", nm, ty_fmt(elem_want), ty_fmt(at));
                goto bad;
            }
            s->intrinsic = id;
            return sem_set(e, ty_new(TY_V128))->ty;
        }
        s->intrinsic = id;
        Ty *out = id == INTR_V128_EXTRACT_I32X4 ? ty_new(TY_I32)
                : id == INTR_V128_EXTRACT_I64X2 ? ty_new(TY_I64)
                : id == INTR_V128_EXTRACT_F32X4 ? ty_new(TY_F32)
                : ty_new(TY_F64);
        return sem_set(e, out)->ty;
    }
    case INTR_V128_ADD_I32X4: case INTR_V128_ADD_I64X2:
    case INTR_V128_ADD_F32X4: case INTR_V128_ADD_F64X2:
    case INTR_V128_SUB_I32X4: case INTR_V128_SUB_I64X2:
    case INTR_V128_SUB_F32X4: case INTR_V128_SUB_F64X2:
    case INTR_V128_MUL_I32X4: case INTR_V128_MUL_I64X2:
    case INTR_V128_MUL_F32X4: case INTR_V128_MUL_F64X2:
    case INTR_V128_BITAND: case INTR_V128_BITOR: case INTR_V128_BITXOR: {
        // §19.1: lane-wise (or shape-free bitwise), both v128
        if (na != 2) { diag_err(e->span, "intrinsics.v128.%s takes 2 args", nm); goto bad; }
        Ty *v0 = ck_expr(c, intr_arg(e, 0), NULL);
        Ty *v1 = ck_expr(c, intr_arg(e, 1), NULL);
        if ((v0->kind != TY_V128 && !ty_is_err(v0))
            || (v1->kind != TY_V128 && !ty_is_err(v1))) {
            diag_err(e->span, "intrinsics.v128.%s wants (v128, v128)",
                     nm);
            goto bad;
        }
        s->intrinsic = id;
        return sem_set(e, ty_new(TY_V128))->ty;
    }
    case INTR_V128_LOAD:
        if (na != 1) { diag_err(e->span, "intrinsics.v128.load takes 1 arg"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        if (a0->kind != TY_PTR && !ty_is_err(a0)) {
            diag_err(e->span, "intrinsics.v128.load wants a ptr (16 "
                     "in-bounds bytes are read)");
            goto bad;
        }
        s->intrinsic = id;
        return sem_set(e, ty_new(TY_V128))->ty;
    case INTR_V128_STORE:
        if (na != 2) { diag_err(e->span, "intrinsics.v128.store takes 2 args"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        Ty *v = ck_expr(c, intr_arg(e, 1), NULL);
        if (a0->kind != TY_PTR && !ty_is_err(a0)) {
            diag_err(e->span, "intrinsics.v128.store wants a ptr first");
            goto bad;
        }
        if (v->kind != TY_V128 && !ty_is_err(v)) {
            diag_err(e->span, "intrinsics.v128.store wants a v128 "
                     "second (16 bytes are written)");
            goto bad;
        }
        s->intrinsic = id;
        return sem_set(e, ty_unit())->ty;
    }
bad:
    return sem_set(e, ty_err())->ty;
}
