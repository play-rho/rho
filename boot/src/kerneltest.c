// kerneltest.c — the kernel battery (B6.2): the reclaiming
// allocator, rc/weak counting, zero-on-reuse, panic, the decimal
// printer — exercised through hand-built test functions that run on
// the interpreter next to the installed kernel.

#include "selftest.h"
#include "kernel.h"
#include "diag.h"

static WInstr ki(WOp op, u64 imm) {
    WInstr in;
    memset(&in, 0, sizeof in);
    in.op = op;
    in.imm = imm;
    return in;
}

typedef struct {
    WInstr code[256];
    usize n;
} Seq;

static void s(Seq *q, WOp op, u64 imm) {
    q->code[q->n++] = ki(op, imm);
}

// append a test function with the given body; returns its index
static u32 add_test_fn(WModule *m, const char *name, Seq *q, u32 nparams, u32 nlocals) {
    WType t;
    memset(&t, 0, sizeof t);
    ValType *ps = NULL, *rs = NULL;
    for (u32 i = 0; i < nparams; i++) {
        ValType v = VT_I32;
        APUSH(ps, v);
    }
    ValType vr = VT_I32;
    APUSH(rs, vr);
    t.params = ps;
    t.results = rs;
    APUSH(m->types, t);
    WFunc f;
    memset(&f, 0, sizeof f);
    f.typeidx = ALEN(m->types) - 1;
    f.name = name;
    f.idx = (u32)ALEN(m->imports) + (u32)ALEN(m->funcs);
    for (u32 i = 0; i < nlocals; i++) {
        ValType v = VT_I32;
        APUSH(f.locals, v);
    }
    for (usize i = 0; i < q->n; i++) {
        WInstr w = q->code[i];
        APUSH(f.code, w);
    }
    WInstr end = ki(OP_END, 0);
    APUSH(f.code, end);
    APUSH(m->funcs, f);
    WExport e = { .kind = EXP_FUNC, .name = name, .idx = f.idx };
    APUSH(m->exports, e);
    return f.idx;
}

// run one exported kernel test; asserts success and returns the result
static u64 run_one(WModule *ld, const char *name, const u64 *args, usize n) {
    WRun run;
    T_CHECK(wasm_run(ld, name, args, n, 1 << 22, &run));
    if (run.nresults)
        return run.results[0];
    return 0xdead;
}

static void alloc_basics(void) {
    diag_reset();
    WModule *m = wmod_new();
    kernel_install(m);
    // scenario: p = alloc; q = alloc; rc == 0 (zero-fresh); return mask
    //   bit0: p != q, bit1: rc(p) == 0, bit2: p >= 65536 and aligned
    {
        Seq q = {0};
        s(&q, OP_I32_CONST, 16); s(&q, OP_CALL, k_ids.alloc);
        s(&q, OP_LOCAL_SET, 1);
        s(&q, OP_I32_CONST, 16); s(&q, OP_CALL, k_ids.alloc);
        s(&q, OP_LOCAL_SET, 2);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_LOCAL_GET, 2); s(&q, OP_I32_NE, 0);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_LOAD, 0); s(&q, OP_I32_EQZ, 0);
        s(&q, OP_I32_CONST, 2); s(&q, OP_I32_MUL, 0); s(&q, OP_I32_ADD, 0);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_CONST, 65536);
        s(&q, OP_I32_GE_S, 0);
        s(&q, OP_I32_CONST, 4); s(&q, OP_I32_MUL, 0);
        s(&q, OP_I32_ADD, 0);
        add_test_fn(m, "scenario", &q, 0, 4);
    }
    WBuf *bin = wasm_write(m);
    WModule *ld = wasm_load(bin->buf, bin->len);
    T_CHECK(ld != NULL);
    if (!ld) return;
    t_eq_i64((i64)(i32)(u32)run_one(ld, "scenario", NULL, 0), 7);
}

static void retain_release_reuse(void) {
    diag_reset();
    WModule *m = wmod_new();
    kernel_install(m);
    // scenario: p = alloc(16); p.data = 77; release(p); q = alloc(16);
    // return (q == p) + 2*(q.data == 0)   -> want 3
    {
        Seq q = {0};
        s(&q, OP_I32_CONST, 16); s(&q, OP_CALL, k_ids.alloc);
        s(&q, OP_LOCAL_SET, 1);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_CONST, 16); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_CONST, 77); s(&q, OP_I32_STORE, 0);
        // the counting law: born rc=0, the owner retains, then releases
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_CALL, k_ids.retain);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_CALL, k_ids.release);
        s(&q, OP_I32_CONST, 16); s(&q, OP_CALL, k_ids.alloc);
        s(&q, OP_LOCAL_SET, 2);
        s(&q, OP_LOCAL_GET, 2); s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_EQ, 0);
        s(&q, OP_LOCAL_GET, 2); s(&q, OP_I32_CONST, 16); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_LOAD, 0);
        s(&q, OP_I32_EQZ, 0);
        s(&q, OP_I32_CONST, 2); s(&q, OP_I32_MUL, 0);
        s(&q, OP_I32_ADD, 0);
        add_test_fn(m, "scenario", &q, 0, 4);
    }
    WBuf *bin = wasm_write(m);
    WModule *ld = wasm_load(bin->buf, bin->len);
    T_CHECK(ld != NULL);
    if (!ld) return;
    t_eq_i64((i64)(i32)(u32)run_one(ld, "scenario", NULL, 0), 3);
}

static void weak_pinning(void) {
    diag_reset();
    WModule *m = wmod_new();
    kernel_install(m);
    // scenario: p = alloc; wretain(p); release(p); q = alloc  (q != p);
    // wrelease(p); r = alloc  (r == p)  -> return (q!=p) + 2*(r==p)
    {
        Seq q = {0};
        s(&q, OP_I32_CONST, 16); s(&q, OP_CALL, k_ids.alloc);
        s(&q, OP_LOCAL_SET, 1);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_CALL, k_ids.retain);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_CALL, k_ids.wretain);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_CALL, k_ids.release);
        s(&q, OP_I32_CONST, 16); s(&q, OP_CALL, k_ids.alloc);
        s(&q, OP_LOCAL_SET, 2);
        s(&q, OP_LOCAL_GET, 2); s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_NE, 0);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_CALL, k_ids.wrelease);
        s(&q, OP_I32_CONST, 16); s(&q, OP_CALL, k_ids.alloc);
        s(&q, OP_LOCAL_SET, 3);
        s(&q, OP_LOCAL_GET, 3); s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_EQ, 0);
        s(&q, OP_I32_CONST, 2); s(&q, OP_I32_MUL, 0);
        s(&q, OP_I32_ADD, 0);
        add_test_fn(m, "scenario", &q, 0, 4);
    }
    WBuf *bin = wasm_write(m);
    WModule *ld = wasm_load(bin->buf, bin->len);
    T_CHECK(ld != NULL);
    if (!ld) return;
    t_eq_i64((i64)(i32)(u32)run_one(ld, "scenario", NULL, 0), 3);
}

static void panic_exit(void) {
    diag_reset();
    WModule *m = wmod_new();
    kernel_install(m);
    WBuf *bin = wasm_write(m);
    WModule *ld = wasm_load(bin->buf, bin->len);
    T_CHECK(ld != NULL);
    if (!ld) return;
    // panic(msg_ptr, len): the message "boom" rides a data segment
    const char *msg = "boom";
    WData d = { .bytes = (u8 *)msg, .len = 4, .offset = 4096 };
    APUSH(ld->data, d);   // (the loaded copy accepts extra segments)
    WRun run;
    u64 args[2] = { 4096, 4 };
    bool ok = wasm_run(ld, "panic", args, 2, 1 << 22, &run);
    t_ok(ok, "panic run failed");
    t_eq_i64((i64)run.exit_code, 101);
}

// like add_test_fn but the FIRST param is the given lane (i64 tests)
static u32 add_test_fn_pt(WModule *m, const char *name, Seq *q, u32 nparams,
                          u32 nlocals, ValType p0) {
    WType t;
    memset(&t, 0, sizeof t);
    ValType *ps = NULL, *rs = NULL;
    for (u32 i = 0; i < nparams; i++) {
        ValType v = i == 0 ? p0 : VT_I32;
        APUSH(ps, v);
    }
    ValType vr = VT_I32;
    APUSH(rs, vr);
    t.params = ps;
    t.results = rs;
    APUSH(m->types, t);
    WFunc f;
    memset(&f, 0, sizeof f);
    f.typeidx = ALEN(m->types) - 1;
    f.name = name;
    f.idx = (u32)ALEN(m->imports) + (u32)ALEN(m->funcs);
    for (u32 i = 0; i < nlocals; i++) {
        ValType v = VT_I32;
        APUSH(f.locals, v);
    }
    for (usize i = 0; i < q->n; i++) {
        WInstr w = q->code[i];
        APUSH(f.code, w);
    }
    WInstr end = ki(OP_END, 0);
    APUSH(f.code, end);
    APUSH(m->funcs, f);
    WExport e = { .kind = EXP_FUNC, .name = name, .idx = f.idx };
    APUSH(m->exports, e);
    return f.idx;
}

static void decimal_printer(void) {
    diag_reset();
    WModule *m = wmod_new();
    kernel_install(m);
    // t_len(v: i64): print_i64(1, v); return iovec length at 1796
    {
        Seq q = {0};
        s(&q, OP_I32_CONST, 1); s(&q, OP_LOCAL_GET, 0);
        s(&q, OP_CALL, k_ids.print_i64);
        s(&q, OP_I32_CONST, 1796); s(&q, OP_I32_LOAD, 0);
        add_test_fn_pt(m, "t_len", &q, 1, 0, VT_I64);
    }
    // t_dig(v: i64, idx): print_i64(1, v); return byte at ptr + idx
    {
        Seq q = {0};
        s(&q, OP_I32_CONST, 1); s(&q, OP_LOCAL_GET, 0);
        s(&q, OP_CALL, k_ids.print_i64);
        s(&q, OP_I32_CONST, 1792); s(&q, OP_I32_LOAD, 0);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_LOAD8_U, 0);
        add_test_fn_pt(m, "t_dig", &q, 2, 0, VT_I64);
    }
    // u_len(u64bits): print_u64(1, v); return iovec length at 1796
    {
        Seq q = {0};
        s(&q, OP_I32_CONST, 1); s(&q, OP_LOCAL_GET, 0);
        s(&q, OP_CALL, k_ids.print_u64);
        s(&q, OP_I32_CONST, 1796); s(&q, OP_I32_LOAD, 0);
        add_test_fn_pt(m, "u_len", &q, 1, 0, VT_I64);
    }
    // u_dig(v, idx): print_u64(1, v); byte at ptr + idx
    {
        Seq q = {0};
        s(&q, OP_I32_CONST, 1); s(&q, OP_LOCAL_GET, 0);
        s(&q, OP_CALL, k_ids.print_u64);
        s(&q, OP_I32_CONST, 1792); s(&q, OP_I32_LOAD, 0);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_LOAD8_U, 0);
        add_test_fn_pt(m, "u_dig", &q, 2, 0, VT_I64);
    }
    WBuf *bin = wasm_write(m);
    WModule *ld = wasm_load(bin->buf, bin->len);
    T_CHECK(ld != NULL);
    if (!ld) return;
    u64 a1[1] = { 12345 };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "t_len", a1, 1), 5);
    u64 a2[2] = { 12345, 0 };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "t_dig", a2, 2), '1');
    u64 a3[2] = { 12345, 4 };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "t_dig", a3, 2), '5');
    u64 a4[2] = { -42, 0 };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "t_dig", a4, 2), '-');
    u64 a5[2] = { -42, 1 };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "t_dig", a5, 2), '4');
    u64 a6[1] = { 0 };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "t_len", a6, 1), 1);
    u64 a7[2] = { 0, 0 };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "t_dig", a7, 2), '0');
    // MIN: -9223372036854775808 — 20 chars, first '-', digits exact
    u64 a8[1] = { (u64)INT64_MIN };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "t_len", a8, 1), 20);
    u64 a9[2] = { (u64)INT64_MIN, 1 };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "t_dig", a9, 2), '9');
    u64 a10[2] = { (u64)INT64_MIN, 19 };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "t_dig", a10, 2), '8');
    // u64: 18446744073709551615 — 20 chars, unsigned
    u64 b1[1] = { UINT64_MAX };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "u_len", b1, 1), 20);
    u64 b2[2] = { UINT64_MAX, 0 };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "u_dig", b2, 2), '1');
    u64 b3[2] = { UINT64_MAX, 19 };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "u_dig", b3, 2), '5');
    u64 b4[1] = { 4294967296ULL };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "u_len", b4, 1), 10);
}


// ---- string primitives ----------------------------------------------------------------

static void string_prims(void) {
    diag_reset();
    WModule *m = wmod_new();
    kernel_install(m);
    // peek/load helpers + a scenario:
    // data "foo" at 4096, "fo" at 4100, "o" at 4104
    // 1) strequal(4096,3,4096,3) == 1; strequal(4096,3,4100,2) == 0;
    //    strequal(4096,2,4100,2) == 1 (prefix equal, same len)
    // 2) strcat(4096,3,4104,1,&len) -> block; read len == 4 and byte
    //    at block+4+3 == 'o'
    {
        Seq q = {0};
        s(&q, OP_I32_CONST, 4096); s(&q, OP_I32_CONST, 3);
        s(&q, OP_I32_CONST, 4096); s(&q, OP_I32_CONST, 3);
        s(&q, OP_CALL, k_ids.strequal);
        s(&q, OP_I32_CONST, 4096); s(&q, OP_I32_CONST, 3);
        s(&q, OP_I32_CONST, 4100); s(&q, OP_I32_CONST, 2);
        s(&q, OP_CALL, k_ids.strequal);
        s(&q, OP_I32_EQZ, 0);
        s(&q, OP_I32_CONST, 1); s(&q, OP_I32_SHL, 0);
        s(&q, OP_I32_ADD, 0);
        // strcat into local 1; len -> local 2
        s(&q, OP_I32_CONST, 4096); s(&q, OP_I32_CONST, 3);
        s(&q, OP_I32_CONST, 4104); s(&q, OP_I32_CONST, 1);
        s(&q, OP_I32_CONST, 3000);
        s(&q, OP_CALL, k_ids.strcat); s(&q, OP_LOCAL_SET, 1);
        s(&q, OP_I32_CONST, 3000); s(&q, OP_I32_LOAD, 0); s(&q, OP_LOCAL_SET, 2);
        // len == 4 -> bit 2
        s(&q, OP_LOCAL_GET, 2); s(&q, OP_I32_CONST, 4); s(&q, OP_I32_EQ, 0);
        s(&q, OP_I32_CONST, 4); s(&q, OP_I32_MUL, 0); s(&q, OP_I32_ADD, 0);
        // byte at block+4+3 == 'o' -> bit 3
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_CONST, 7); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_LOAD8_U, 0);
        s(&q, OP_I32_CONST, 'o'); s(&q, OP_I32_EQ, 0);
        s(&q, OP_I32_CONST, 8); s(&q, OP_I32_MUL, 0); s(&q, OP_I32_ADD, 0);
        add_test_fn(m, "scenario", &q, 0, 3);
    }
    const char *foo = "foo";
    const char *fo = "fo";
    WData d1 = { .bytes = (u8 *)foo, .len = 3, .offset = 4096 };
    APUSH(m->data, d1);
    WData d2 = { .bytes = (u8 *)fo, .len = 2, .offset = 4100 };
    APUSH(m->data, d2);
    WData d3 = { .bytes = (u8 *)(foo + 2), .len = 1, .offset = 4104 };
    APUSH(m->data, d3);

    WBuf *bin = wasm_write(m);
    WModule *ld = wasm_load(bin->buf, bin->len);
    T_CHECK(ld != NULL);
    if (!ld) return;
    t_eq_i64((i64)(i32)(u32)run_one(ld, "scenario", NULL, 0), 15);
}

static Test tests[] = {
    { "alloc_basics", alloc_basics },
    { "retain_release_reuse", retain_release_reuse },
    { "weak_pinning", weak_pinning },
    { "panic_exit", panic_exit },
    { "decimal_printer", decimal_printer },
    { "string_prims", string_prims },
    { 0, 0 },
};

Suite kernel_suite(void) {
    Suite s = { "kernel", tests };
    return s;
}
