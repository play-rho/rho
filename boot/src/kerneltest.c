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
    kernel_install(m, 0);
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
    kernel_install(m, 0);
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

// THE TOMBSTONE LAW (the mac lane's port, the ladder's own
// seal): a forged head entry — the seal word at [p+8] wrong —
// dies at k.alloc's validation. The scenario: p dies legally
// (pushed, sealed), a foreign write corrupts the seal, and the
// next alloc of the class must REFUSE the entry (the bump
// answers, never the forged block) while the head heals (the
// link's range guard empties it — a third alloc also refuses)
static void tombstone_forged_entry(void) {
    diag_reset();
    WModule *m = wmod_new();
    kernel_install(m, 0);
    // scenario: p = alloc(16); retain; release (pushed, sealed);
    // mem[p+8] = 1 (the foreign word); q = alloc(16); r = alloc(16);
    //   bit0: q != p (the forged entry refused — the bump answers)
    //   bit1: r != p (the head healed empty — no second handout)
    //   bit2: mem[q] == 0 (the fresh block counts clean)  -> want 7
    {
        Seq q = {0};
        s(&q, OP_I32_CONST, 16); s(&q, OP_CALL, k_ids.alloc);
        s(&q, OP_LOCAL_SET, 1);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_CALL, k_ids.retain);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_CALL, k_ids.release);
        // the foreign word over the seal
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_CONST, 8); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_CONST, 1); s(&q, OP_I32_STORE, 0);
        s(&q, OP_I32_CONST, 16); s(&q, OP_CALL, k_ids.alloc);
        s(&q, OP_LOCAL_SET, 2);
        s(&q, OP_I32_CONST, 16); s(&q, OP_CALL, k_ids.alloc);
        s(&q, OP_LOCAL_SET, 3);
        s(&q, OP_LOCAL_GET, 2); s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_NE, 0);
        s(&q, OP_LOCAL_GET, 3); s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_NE, 0);
        s(&q, OP_I32_CONST, 2); s(&q, OP_I32_MUL, 0);
        s(&q, OP_I32_ADD, 0);
        s(&q, OP_LOCAL_GET, 2); s(&q, OP_I32_LOAD, 0); s(&q, OP_I32_EQZ, 0);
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

// §24-5's runtime face: while a drop body runs, rc sits at the
// negative sentinel and weak_get must read the block as DEAD —
// aliveness is rc > 0, not rc == 0 (the language surface cannot
// build a weak-to-self field, so the kernel law pins here)
static void weak_sentinel(void) {
    diag_reset();
    WModule *m = wmod_new();
    kernel_install(m, 0);
    // scenario: p = alloc(16); mem[p] = 1 (alive); (t1,_) = weak_get(p)
    //           mem[p] = -2 (the drop sentinel); (t2,_) = weak_get(p)
    //           mem[p] = 0 (dead); (t3,_) = weak_get(p)
    // return t1*4 + t2*2 + t3   -> want 4 (alive, dead, dead)
    {
        Seq q = {0};
        s(&q, OP_I32_CONST, 16); s(&q, OP_CALL, k_ids.alloc);
        s(&q, OP_LOCAL_SET, 1);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_CONST, 1);
        s(&q, OP_I32_STORE, 0);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_CALL, k_ids.weak_get);
        s(&q, OP_DROP, 0); s(&q, OP_LOCAL_SET, 2);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_CONST, (u64)(u32)(i32)-2);
        s(&q, OP_I32_STORE, 0);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_CALL, k_ids.weak_get);
        s(&q, OP_DROP, 0); s(&q, OP_LOCAL_SET, 3);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_CONST, 0);
        s(&q, OP_I32_STORE, 0);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_CALL, k_ids.weak_get);
        s(&q, OP_DROP, 0); s(&q, OP_LOCAL_SET, 4);
        s(&q, OP_LOCAL_GET, 2); s(&q, OP_I32_CONST, 4);
        s(&q, OP_I32_MUL, 0);
        s(&q, OP_LOCAL_GET, 3); s(&q, OP_I32_CONST, 2);
        s(&q, OP_I32_MUL, 0);
        s(&q, OP_I32_ADD, 0);
        s(&q, OP_LOCAL_GET, 4); s(&q, OP_I32_ADD, 0);
        add_test_fn(m, "scenario", &q, 0, 4);
    }
    WBuf *bin = wasm_write(m);
    WModule *ld = wasm_load(bin->buf, bin->len);
    T_CHECK(ld != NULL);
    if (!ld) return;
    t_eq_i64((i64)(i32)(u32)run_one(ld, "scenario", NULL, 0), 4);
}

static void weak_pinning(void) {
    diag_reset();
    WModule *m = wmod_new();
    kernel_install(m, 0);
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
    kernel_install(m, 0);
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

// Direct bignum probes: cmp, mul10, shl over the scratch bignums.
static u32 add_test_fn_pt(WModule *m, const char *name, Seq *q, u32 nparams,
                          u32 nlocals, ValType p0);

static void bn_probes(void) {
    diag_reset();
    WModule *m = wmod_new();
    kernel_install(m, 0);
    // t_cmp(a, b): set64(R,a); set64(S,b); return bn_cmp(R,S)
    {
        Seq q = {0};
        s(&q, OP_I32_CONST, 4096); s(&q, OP_LOCAL_GET, 0);
        s(&q, OP_CALL, k_ids.bn_set64);
        s(&q, OP_I32_CONST, 4480); s(&q, OP_LOCAL_GET, 1);
        s(&q, OP_CALL, k_ids.bn_set64);
        s(&q, OP_I32_CONST, 4096); s(&q, OP_I32_CONST, 4480);
        s(&q, OP_CALL, k_ids.bn_cmp);
        add_test_fn_pt(m, "t_cmp", &q, 2, 0, VT_I64);
    }
    // t_mul10(v, times): set64(R,v); mul10 xN; return limb0+limb1<<32
    {
        Seq q = {0};
        s(&q, OP_I32_CONST, 4096); s(&q, OP_LOCAL_GET, 0);
        s(&q, OP_CALL, k_ids.bn_set64);
        s(&q, OP_LOCAL_GET, 1);
        s(&q, OP_IF, 0);
        s(&q, OP_I32_CONST, 4096); s(&q, OP_CALL, k_ids.bn_mul10);
        s(&q, OP_END, 0);
        s(&q, OP_I32_CONST, 4096); s(&q, OP_I32_LOAD, 0);
        s(&q, OP_I32_CONST, 4096); s(&q, OP_I32_CONST, 4); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_LOAD, 0);
        s(&q, OP_I64_EXTEND_I32_U, 0);
        s(&q, OP_I64_CONST, 32); s(&q, OP_I64_SHL, 0);
        s(&q, OP_I64_EXTEND_I32_U, 0);
        s(&q, OP_I64_OR, 0);
        add_test_fn_pt(m, "t_mul10", &q, 2, 0, VT_I64);
    }
    // t_after(v): print_f64(0,v); return S limb0 (post-mortem probe)
    {
        Seq q = {0};
        s(&q, OP_I32_CONST, 0); s(&q, OP_LOCAL_GET, 0);
        s(&q, OP_CALL, k_ids.print_f64);
        s(&q, OP_I32_CONST, 4480); s(&q, OP_I32_LOAD, 0);
        add_test_fn_pt(m, "t_after", &q, 1, 0, VT_F64);
    }
    // t_after_r(v): same but R limb0
    {
        Seq q = {0};
        s(&q, OP_I32_CONST, 0); s(&q, OP_LOCAL_GET, 0);
        s(&q, OP_CALL, k_ids.print_f64);
        s(&q, OP_I32_CONST, 4096); s(&q, OP_I32_LOAD, 0);
        add_test_fn_pt(m, "t_after_r", &q, 1, 0, VT_F64);
    }
    // t_shl(v, bits): set64(R,v); shl(R,bits); return limb1
    {
        Seq q = {0};
        s(&q, OP_I32_CONST, 4096); s(&q, OP_LOCAL_GET, 0);
        s(&q, OP_CALL, k_ids.bn_set64);
        s(&q, OP_I32_CONST, 4096); s(&q, OP_LOCAL_GET, 1);
        s(&q, OP_CALL, k_ids.bn_shl);
        s(&q, OP_I32_CONST, 4100); s(&q, OP_I32_LOAD, 0);
        add_test_fn_pt(m, "t_shl", &q, 2, 0, VT_I64);
    }
    WBuf *bin = wasm_write(m);
    WModule *ld = wasm_load(bin->buf, bin->len);
    T_CHECK(ld != NULL);
    if (!ld) return;
    u64 c1[2] = { 342, 8 };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "t_cmp", c1, 2), 1);   // 342 > 8
    u64 c2[2] = { 10, 4 };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "t_cmp", c2, 2), 1);   // 10 > 4
    u64 c3[2] = { 2, 4 };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "t_cmp", c3, 2), -1);  // 2 < 4
    u64 c4[2] = { 7, 7 };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "t_cmp", c4, 2), 0);
    u64 m1[2] = { 8, 0 };
    t_eq_i64((i64)run_one(ld, "t_mul10", m1, 2), 8);
    u64 m2[2] = { 8, 1 };
    t_eq_i64((i64)run_one(ld, "t_mul10", m2, 2), 80);
    u64 m3[2] = { 429496729, 2 };
    t_eq_i64((i64)run_one(ld, "t_mul10", m3, 2), 4294967290ULL);
    u64 s1[2] = { 48, 0 };   // no shift: high limb stays 0
    t_eq_i64((i64)(i32)(u32)run_one(ld, "t_shl", s1, 2), 0);
    // 123456789.5 — a fractional tail, so the EXACT lane still walks
    // it: S ends at 4e9, R remainder in [0, 4e9)
    double dv = 123456789.5;
    u64 av[1];
    memcpy(&av[0], &dv, 8);
    t_eq_i64((i64)(u32)run_one(ld, "t_after", av, 1), 4000000000LL);
    // 40000.0 rides THE INTEGRAL FAST PATH: a fresh instance starts
    // with S = 0 and the bypass never writes it — the walk's own zero
    // is the white-box signature (the 0.5 probe beside it proves the
    // exact lane is still reachable)
    double ev = 40000.0;
    u64 bv[1];
    memcpy(&bv[0], &ev, 8);
    t_eq_i64((i64)(u32)run_one(ld, "t_after", bv, 1), 0);
    double fv = 0.5;
    u64 cv[1];
    memcpy(&cv[0], &fv, 8);
    t_eq_i64((i64)(u32)run_one(ld, "t_after", cv, 1), 4);
    u64 s2[2] = { 1, 40 };
    t_eq_i64((i64)(i32)(u32)run_one(ld, "t_shl", s2, 2), 256); // limb1 = 1<<8
}

// f_text: print_f64(0, v) — read the text at 1280 back byte-wise.
static void float_printer(void) {
    diag_reset();
    WModule *m = wmod_new();
    kernel_install(m, 0);
    u32 t_b = 0;
    {
        Seq q = {0};
        s(&q, OP_I32_CONST, 0); s(&q, OP_LOCAL_GET, 0);
        s(&q, OP_CALL, k_ids.print_f64);
        s(&q, OP_I32_CONST, 1280); s(&q, OP_LOCAL_GET, 1);
        s(&q, OP_I32_ADD, 0); s(&q, OP_I32_LOAD8_U, 0);
        WType t;
        memset(&t, 0, sizeof t);
        ValType pf = VT_F64, pi = VT_I32, r0 = VT_I32;
        APUSH(t.params, pf);
        APUSH(t.params, pi);
        APUSH(t.results, r0);
        APUSH(m->types, t);
        WFunc f;
        memset(&f, 0, sizeof f);
        f.typeidx = ALEN(m->types) - 1;
        f.name = "t_b";
        f.idx = (u32)ALEN(m->imports) + (u32)ALEN(m->funcs);
        for (usize i = 0; i < q.n; i++) APUSH(f.code, q.code[i]);
        WInstr end2 = ki(OP_END, 0);
        APUSH(f.code, end2);
        APUSH(m->funcs, f);
        t_b = f.idx;
    }
    WExport e2 = { .kind = EXP_FUNC, .name = "t_b", .idx = t_b };
    APUSH(m->exports, e2);
    WBuf *bin = wasm_write(m);
    WModule *ld = wasm_load(bin->buf, bin->len);
    T_CHECK(ld != NULL);
    if (!ld) return;
    struct { double v; const char *want; } exp[] = {
        { 2.5, "2.5" }, { 0.5, "0.5" }, { 1.0, "1.0" },
        { 42.75, "42.75" }, { 100.0, "100.0" },
        { 0.1, "0.10000000000000001" }, { 0.0, "0.0" }, { -0.0, "-0.0" },
        { 1.0 / 3.0, "0.33333333333333331" },
        { 123456789.0, "123456789.0" },
        { -1.5, "-1.5" }, { 2.0, "2.0" }, { -1.0, "-1.0" },
        { 99999.5, "99999.5" },
        { 123456789012345680.0, "123456789012345680.0" },
    };
    for (usize i = 0; i < sizeof exp / sizeof exp[0]; i++) {
        static char got[32];
        usize n = strlen(exp[i].want);
        if (n > 30) n = 30;
        u64 a[1] = { 0 };
        double d = exp[i].v;
        memcpy(&a[0], &d, 8);
        for (usize b = 0; b < n; b++) {
            u64 ab[2] = { a[0], b };
            got[b] = (char)(u8)(u32)run_one(ld, "t_b", ab, 2);
        }
        got[n] = 0;
        got[n + 1] = 0;
        // compare through the NUL (length pin) in two steps
        t_eq_str(got, exp[i].want);
    }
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
    kernel_install(m, 0);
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
    kernel_install(m, 0);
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
        // strcat2 into local 1 (a counted block; data at base+24)
        s(&q, OP_I32_CONST, 4096); s(&q, OP_I32_CONST, 3);
        s(&q, OP_I32_CONST, 4104); s(&q, OP_I32_CONST, 1);
        s(&q, OP_CALL, k_ids.strcat2); s(&q, OP_LOCAL_SET, 1);
        // len@data-8 == 4 -> bit 2
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_CONST, 8); s(&q, OP_I32_SUB, 0);
        s(&q, OP_I32_LOAD, 0);
        s(&q, OP_I32_CONST, 4); s(&q, OP_I32_EQ, 0);
        s(&q, OP_I32_CONST, 4); s(&q, OP_I32_MUL, 0); s(&q, OP_I32_ADD, 0);
        // byte at data+3 == 'o' -> bit 3
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_CONST, 3); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_LOAD8_U, 0);
        s(&q, OP_I32_CONST, 'o'); s(&q, OP_I32_EQ, 0);
        s(&q, OP_I32_CONST, 8); s(&q, OP_I32_MUL, 0); s(&q, OP_I32_ADD, 0);
        // rc@data-24 == 1 (the expression's +1) -> bit 4
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_CONST, 24); s(&q, OP_I32_SUB, 0);
        s(&q, OP_I32_LOAD, 0);
        s(&q, OP_I32_CONST, 1); s(&q, OP_I32_EQ, 0);
        s(&q, OP_I32_CONST, 16); s(&q, OP_I32_MUL, 0); s(&q, OP_I32_ADD, 0);
        // append "foo"+"fo" in place is impossible for the cat block?
        // the cat block has headroom and rc==1: append must return
        // the SAME data pointer with len 6 -> bit 5
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_CONST, 4);
        s(&q, OP_I32_CONST, 4096); s(&q, OP_I32_CONST, 2);
        s(&q, OP_CALL, k_ids.append); s(&q, OP_LOCAL_SET, 2);
        s(&q, OP_LOCAL_GET, 2); s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_EQ, 0);
        s(&q, OP_LOCAL_GET, 2); s(&q, OP_I32_CONST, 8); s(&q, OP_I32_SUB, 0);
        s(&q, OP_I32_LOAD, 0); s(&q, OP_I32_CONST, 6); s(&q, OP_I32_EQ, 0);
        s(&q, OP_I32_AND, 0);
        s(&q, OP_I32_CONST, 32); s(&q, OP_I32_MUL, 0); s(&q, OP_I32_ADD, 0);
        // slice_copy "foo"[1..3] = "oo": len 2, first byte 'o' -> bit 6
        s(&q, OP_I32_CONST, 4096); s(&q, OP_I32_CONST, 1); s(&q, OP_I32_CONST, 3);
        s(&q, OP_CALL, k_ids.slice_copy); s(&q, OP_LOCAL_SET, 3);
        s(&q, OP_LOCAL_GET, 3); s(&q, OP_I32_CONST, 8); s(&q, OP_I32_SUB, 0);
        s(&q, OP_I32_LOAD, 0); s(&q, OP_I32_CONST, 2); s(&q, OP_I32_EQ, 0);
        s(&q, OP_LOCAL_GET, 3); s(&q, OP_I32_LOAD8_U, 0);
        s(&q, OP_I32_CONST, 'o'); s(&q, OP_I32_EQ, 0);
        s(&q, OP_I32_AND, 0);
        s(&q, OP_I32_CONST, 64); s(&q, OP_I32_MUL, 0); s(&q, OP_I32_ADD, 0);
        // srelease on the blocks (rc 1 -> 0; free-listed) -> bit 7
        s(&q, OP_LOCAL_GET, 3); s(&q, OP_CALL, k_ids.srelease);
        s(&q, OP_LOCAL_GET, 2); s(&q, OP_CALL, k_ids.srelease);
        // srelease on a pool pointer is a no-op (no trap) -> bit 7
        s(&q, OP_I32_CONST, 4096); s(&q, OP_CALL, k_ids.srelease);
        s(&q, OP_I32_CONST, 128); s(&q, OP_I32_ADD, 0);
        add_test_fn(m, "scenario", &q, 0, 4);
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
    t_eq_i64((i64)(i32)(u32)run_one(ld, "scenario", NULL, 0), 255);
}

// Every kernel function's code must end with the function END —
// a builder that dropped it (KMAX truncation included) produces a
// body wasm-validate refuses.
extern usize k_dropped;   // kernel.c: KMAX overflow counter

// B7.5: the eq/hash engines — a synthetic step fn (compare one i32
// at +16) drives k.eq through table 0; deep pairs, DAG sharing, and
// the cycle panic all live here.
static void eq_engine(void) {
    diag_reset();
    WModule *m = wmod_new();
    kernel_install(m, 0);
    // the step: (a, b) -> (); if mem[a+16] != mem[b+16] -> k.eq_fail
    u32 step_fn;
    {
        WType t;
        memset(&t, 0, sizeof t);
        ValType *ps = NULL;
        ValType v = VT_I32;
        APUSH(ps, v); APUSH(ps, v);
        t.params = ps;
        APUSH(m->types, t);
        WFunc f;
        memset(&f, 0, sizeof f);
        f.typeidx = ALEN(m->types) - 1;
        f.name = "test.step";
        f.idx = (u32)ALEN(m->imports) + (u32)ALEN(m->funcs);
        Seq q = {0};
        s(&q, OP_LOCAL_GET, 0); s(&q, OP_I32_CONST, 16); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_LOAD, 0);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_CONST, 16); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_LOAD, 0);
        s(&q, OP_I32_NE, 0);
        s(&q, OP_IF, 0x40);
        s(&q, OP_CALL, k_ids.eq_fail);
        s(&q, OP_END, 0);
        for (usize i = 0; i < q.n; i++) APUSH(f.code, q.code[i]);
        WInstr end = ki(OP_END, 0);
        APUSH(f.code, end);
        APUSH(m->funcs, f);
        step_fn = f.idx;
    }
    // register at table slot 1 (slot 0 is the never-called dummy;
    // step id 0 is the engine's black-marking sentinel)
    {
        WElem el;
        memset(&el, 0, sizeof el);
        u32 dummy = 0;
        APUSH(el.func_idxs, dummy);
        APUSH(el.func_idxs, step_fn);
        APUSH(m->elems, el);
    }
    // a chain of N blocks (v equal, child at +20) driven through the
// engine: crosses the memo-table growth threshold (fill 64 of 128)
    u32 chain_fn;
    {
        WType t;
        memset(&t, 0, sizeof t);
        ValType *ps = NULL;
        ValType v = VT_I32;
        APUSH(ps, v); APUSH(ps, v);
        t.params = ps;
        APUSH(m->types, t);
        WFunc f;
        memset(&f, 0, sizeof f);
        f.typeidx = ALEN(m->types) - 1;
        f.name = "test.chain";
        f.idx = (u32)ALEN(m->imports) + (u32)ALEN(m->funcs);
        Seq q = {0};
        s(&q, OP_LOCAL_GET, 0); s(&q, OP_I32_CONST, 16); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_LOAD, 0);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_CONST, 16); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_LOAD, 0);
        s(&q, OP_I32_NE, 0);
        s(&q, OP_IF, 0x40);
        s(&q, OP_CALL, k_ids.eq_fail);
        s(&q, OP_END, 0);
        s(&q, OP_LOCAL_GET, 0); s(&q, OP_I32_CONST, 20); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_LOAD, 0);
        s(&q, OP_IF, 0x40);
        s(&q, OP_I32_CONST, 2);
        s(&q, OP_LOCAL_GET, 0); s(&q, OP_I32_CONST, 20); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_LOAD, 0);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_CONST, 20); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_LOAD, 0);
        s(&q, OP_CALL, k_ids.eq_push);
        s(&q, OP_END, 0);
        for (usize i = 0; i < q.n; i++) APUSH(f.code, q.code[i]);
        WInstr end = ki(OP_END, 0);
        APUSH(f.code, end);
        APUSH(m->funcs, f);
        chain_fn = f.idx;
    }
    {
        WElem el;
        memset(&el, 0, sizeof el);
        APUSH(el.func_idxs, chain_fn);
        APUSH(m->elems, el);
    }
    // 100 blocks: block[i].v = 5, child = block[i+1]; last child 0
    {
        Seq q = {0};
        // local 1 = array of ptrs is impossible; store the chain
        // head-first: allocate backwards, linking as we go, with the
        // previous head parked in local 4
        s(&q, OP_I32_CONST, 0); s(&q, OP_LOCAL_SET, 4);
        // build: for i in 0..100: p = alloc(32); mem[p+16]=5;
        //   mem[p+20]=prev; prev = p
        s(&q, OP_I32_CONST, 0); s(&q, OP_LOCAL_SET, 5);
        s(&q, OP_BLOCK, 0); s(&q, OP_LOOP, 0x40);
        s(&q, OP_LOCAL_GET, 5); s(&q, OP_I32_CONST, 100);
        s(&q, OP_I32_GE_S, 0); s(&q, OP_BR_IF, 1);
        s(&q, OP_I32_CONST, 32); s(&q, OP_CALL, k_ids.alloc);
        s(&q, OP_LOCAL_SET, 6);
        s(&q, OP_LOCAL_GET, 6); s(&q, OP_I32_CONST, 16); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_CONST, 5); s(&q, OP_I32_STORE, 0);
        s(&q, OP_LOCAL_GET, 6); s(&q, OP_I32_CONST, 20); s(&q, OP_I32_ADD, 0);
        s(&q, OP_LOCAL_GET, 4); s(&q, OP_I32_STORE, 0);
        s(&q, OP_LOCAL_GET, 6); s(&q, OP_LOCAL_SET, 4);
        s(&q, OP_LOCAL_GET, 5); s(&q, OP_I32_CONST, 1); s(&q, OP_I32_ADD, 0);
        s(&q, OP_LOCAL_SET, 5);
        s(&q, OP_BR, 0);
        s(&q, OP_END, 0); s(&q, OP_END, 0);
        // self-eq over the whole chain
        s(&q, OP_I32_CONST, 2);
        s(&q, OP_LOCAL_GET, 4); s(&q, OP_LOCAL_GET, 4);
        s(&q, OP_CALL, k_ids.eq);
        add_test_fn(m, "chain", &q, 0, 8);
    }
    // scenario: two blocks with equal data compare 1; unequal 0
    {
        Seq q = {0};
        s(&q, OP_I32_CONST, 16); s(&q, OP_CALL, k_ids.alloc);
        s(&q, OP_LOCAL_SET, 1);
        s(&q, OP_I32_CONST, 16); s(&q, OP_CALL, k_ids.alloc);
        s(&q, OP_LOCAL_SET, 2);
        // mem[1+16] = 7; mem[2+16] = 7
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_CONST, 16); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_CONST, 7); s(&q, OP_I32_STORE, 0);
        s(&q, OP_LOCAL_GET, 2); s(&q, OP_I32_CONST, 16); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_CONST, 7); s(&q, OP_I32_STORE, 0);
        // r = k.eq(1, p, q)
        s(&q, OP_I32_CONST, 1);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_LOCAL_GET, 2);
        s(&q, OP_CALL, k_ids.eq);
        s(&q, OP_LOCAL_SET, 3);
        // mem[2+16] = 9; r2 = k.eq(0, p, q) -> 0
        s(&q, OP_LOCAL_GET, 2); s(&q, OP_I32_CONST, 16); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_CONST, 9); s(&q, OP_I32_STORE, 0);
        s(&q, OP_I32_CONST, 1);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_LOCAL_GET, 2);
        s(&q, OP_CALL, k_ids.eq);
        // return r + 2*(1-r2)... simply: r + 2 + r2? r=1, r2=0 -> 3
        s(&q, OP_LOCAL_GET, 3); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_CONST, 2); s(&q, OP_I32_ADD, 0);
        add_test_fn(m, "scenario", &q, 0, 4);
    }
    WBuf *bin = wasm_write(m);
    WModule *ld = wasm_load(bin->buf, bin->len);
    T_CHECK(ld != NULL);
    if (!ld) return;
    t_eq_i64((i64)(i32)(u32)run_one(ld, "scenario", NULL, 0), 3);
    t_eq_i64((i64)(i32)(u32)run_one(ld, "chain", NULL, 0), 1);
}

// B7.5: the hash engine — a synthetic step folding one i32 at +16
// (phase 255 = count) drives k.hash
static void hash_engine(void) {
    diag_reset();
    WModule *m = wmod_new();
    kernel_install(m, 0);
    u32 step_fn;
    {
        WType t;
        memset(&t, 0, sizeof t);
        ValType *ps = NULL, *rs = NULL;
        ValType v = VT_I32;
        APUSH(ps, v); APUSH(ps, v);
        t.params = ps;
        APUSH(rs, v);
        t.results = rs;
        APUSH(m->types, t);
        WFunc f;
        memset(&f, 0, sizeof f);
        f.typeidx = ALEN(m->types) - 1;
        f.name = "test.hstep";
        f.idx = (u32)ALEN(m->imports) + (u32)ALEN(m->funcs);
        Seq q = {0};
        // phase 255: one slot
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_CONST, 255);
        s(&q, OP_I32_EQ, 0); s(&q, OP_IF, 0x40);
        s(&q, OP_I32_CONST, 1); s(&q, OP_RETURN, 0);
        s(&q, OP_END, 0);
        // phase 0: fold mem[base+16] into the top frame acc
        s(&q, OP_I32_CONST, K_HASH_SP); s(&q, OP_I32_LOAD, 0);
        s(&q, OP_LOCAL_SET, 2);
        s(&q, OP_LOCAL_GET, 2); s(&q, OP_I32_CONST, 24); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I64_LOAD, 0);
        s(&q, OP_LOCAL_GET, 0); s(&q, OP_I32_CONST, 16); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_LOAD, 0);
        s(&q, OP_CALL, k_ids.fnv_i32);
        s(&q, OP_LOCAL_SET, 3);
        s(&q, OP_LOCAL_GET, 2); s(&q, OP_I32_CONST, 24); s(&q, OP_I32_ADD, 0);
        s(&q, OP_LOCAL_GET, 3); s(&q, OP_I64_STORE, 0);
        s(&q, OP_I32_CONST, 0);
        for (usize i = 0; i < q.n; i++) APUSH(f.code, q.code[i]);
        WInstr end = ki(OP_END, 0);
        APUSH(f.code, end);
        APUSH(m->funcs, f);
        step_fn = f.idx;
    }
    {
        WElem el;
        memset(&el, 0, sizeof el);
        u32 dummy = 0;
        APUSH(el.func_idxs, dummy);
        APUSH(el.func_idxs, step_fn);
        APUSH(m->elems, el);
    }
    // the scenario parks the u64 hash at a scratch cell (test fns
    // return i32); two probes assert the full value
    {
        Seq q = {0};
        s(&q, OP_I32_CONST, 16); s(&q, OP_CALL, k_ids.alloc);
        s(&q, OP_LOCAL_SET, 1);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_CONST, 16); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_CONST, 7); s(&q, OP_I32_STORE, 0);
        // the store wants [addr, value]: the address rides below
        s(&q, OP_I32_CONST, 3000);
        s(&q, OP_I32_CONST, 1);
        s(&q, OP_LOCAL_GET, 1);
        s(&q, OP_CALL, k_ids.hash);
        s(&q, OP_I64_STORE, 0);
        s(&q, OP_I32_CONST, 3000); s(&q, OP_I32_LOAD, 0);
        add_test_fn(m, "scenario", &q, 0, 4);
    }
    {
        // memory resets per run: the hi probe recomputes the hash
        Seq q = {0};
        s(&q, OP_I32_CONST, 16); s(&q, OP_CALL, k_ids.alloc);
        s(&q, OP_LOCAL_SET, 1);
        s(&q, OP_LOCAL_GET, 1); s(&q, OP_I32_CONST, 16); s(&q, OP_I32_ADD, 0);
        s(&q, OP_I32_CONST, 7); s(&q, OP_I32_STORE, 0);
        s(&q, OP_I32_CONST, 3000);
        s(&q, OP_I32_CONST, 1);
        s(&q, OP_LOCAL_GET, 1);
        s(&q, OP_CALL, k_ids.hash);
        s(&q, OP_I64_STORE, 0);
        s(&q, OP_I32_CONST, 3004); s(&q, OP_I32_LOAD, 0);
        add_test_fn(m, "hi", &q, 0, 2);
    }
    WBuf *bin = wasm_write(m);
    WModule *ld = wasm_load(bin->buf, bin->len);
    T_CHECK(ld != NULL);
    if (!ld) return;
    // FNV-1a(offset, 07 00 00 00)
    u64 acc = 0xcbf29ce484222325ULL;
    for (int i = 0; i < 4; i++) {
        acc = (acc ^ (u64)(((u64)7 >> (8 * i)) & 0xFF))
              * 0x100000001b3ULL;
    }
    u32 lo = (u32)run_one(ld, "scenario", NULL, 0);
    u32 hi = (u32)run_one(ld, "hi", NULL, 0);
    t_eq_i64((i64)(((u64)hi << 32) | lo), (i64)acc);
}

static void bodies_end_cleanly(void) {
    diag_reset();
    WModule *m = wmod_new();
    kernel_install(m, 0);
    t_eq_i64((i64)k_dropped, 0);
    usize bad = 0;
    for (usize i = 0; i < ALEN(m->funcs); i++) {
        WFunc *f = &m->funcs[i];
        if (!ALEN(f->code) || f->code[ALEN(f->code) - 1].op != OP_END) {
            bad++;
            t_eq_str(f->name ? f->name : "?", "ends with OP_END");
        }
        usize opens = 0, ends = 0;
        for (usize j = 0; j < ALEN(f->code); j++) {
            WOp o = f->code[j].op;
            if (o == OP_BLOCK || o == OP_LOOP || o == OP_IF) opens++;
            if (o == OP_END) ends++;
        }
        if (opens + 1 != ends) {
            bad++;
            t_eq_str(f->name ? f->name : "?", "balanced ends");
        }
    }
    t_eq_i64((i64)bad, 0);
    // bisect: a module of the first k kernel fns must load
    for (usize k = 1; k <= ALEN(m->funcs); k++) {
        WModule *part = wmod_new();
        for (usize i = 0; i < ALEN(m->types); i++) APUSH(part->types, m->types[i]);
        for (usize i = 0; i < 2; i++) APUSH(part->imports, m->imports[i]);
        for (usize i = 0; i < k; i++) {
            WFunc f = m->funcs[i];
            f.idx = (u32)i;
            APUSH(part->funcs, f);
        }
        part->mem_min = m->mem_min;
        WBuf *bin = wasm_write(part);
        WModule *ld = wasm_load(bin->buf, bin->len);
        if (!ld) {
            t_eq_str(m->funcs[k - 1].name, "loads");
            return;
        }
    }
}

// W.R4: the f64 text family installs only when floats flowed —
// a float-free module's kernel carries none of it
static void f64_family_on_demand(void) {
    WModule *m = wmod_new();
    kernel_install_f(m, 0, false, false);
    bool saw = false;
    for (usize i = 0; i < ALEN(m->funcs); i++)
        if (m->funcs[i].name
            && (strstr(m->funcs[i].name, "f64") != NULL
                || strstr(m->funcs[i].name, "bn_") != NULL
                || strstr(m->funcs[i].name, "sprint_bits") != NULL
                || strstr(m->funcs[i].name, "fnv_f") != NULL))
            saw = true;
    t_ok(!saw, "the float family is absent without floats");
    u32 n_off = (u32)ALEN(m->funcs);
    WModule *m2 = wmod_new();
    u32 n_on = kernel_install_f(m2, 0, true, false);
    t_ok(n_on - n_off == 14, "14 family fns ride the flag (%u vs %u)",
         n_on, n_off);
}

// W.0.2.3h h4 (§27-1): the Shared counting twins seat under the
// threads profile only — the plain kernel carries no atomic fn
// (an uncalled one would still fail -W no-threads validation)
static void shared_twins_on_threads(void) {
    WModule *m = wmod_new();
    kernel_install_f(m, 0, false, false);
    bool saw = false;
    for (usize i = 0; i < ALEN(m->funcs); i++)
        if (m->funcs[i].name
            && (strstr(m->funcs[i].name, "atain") != NULL
                || strstr(m->funcs[i].name, "atrelease") != NULL))
            saw = true;
    t_ok(!saw, "the Shared twins are absent on the plain profile");
    t_ok(k_ids.atain == 0 && k_ids.atrelease == 0,
         "their ids stay 0 (no emission can reach them)");
    WModule *m2 = wmod_new();
    kernel_install_f(m2, 0, false, true);
    u32 a = 0, r = 0;
    for (usize i = 0; i < ALEN(m2->funcs); i++) {
        if (!m2->funcs[i].name) continue;
        if (strcmp(m2->funcs[i].name, "k.atain") == 0) a++;
        if (strcmp(m2->funcs[i].name, "k.atrelease") == 0) r++;
    }
    t_ok(a == 1 && r == 1,
         "the threads profile installs k.atain/k.atrelease once");
    t_ok(k_ids.atain != 0 && k_ids.atrelease != 0,
         "their ids are live under threads");
    // the plain kernel's fn count is unchanged (the canary's own
    // law: same input, same bytes — the twins add nothing)
    t_ok(ALEN(m2->funcs) == ALEN(m->funcs) + 2,
         "the twins are exactly two fns");
}

// The kernel audit (S1.1): the exact installed surface. The kernel
// grows ONLY when a mechanism grows — this pins the fn set; a new
// tail without a mechanism fails here (update this list in the
// same commit as the mechanism, with the spec reference).
static void kernel_exact_set(void) {
    WModule *m = wmod_new();
    u32 n = kernel_install(m, 0);
    t_eq_i64((i64)n, (i64)ALEN(m->funcs));
    static const char *const want[] = {
        "k.class_of",
        "k.panic",
        "k.alloc",
        "k.retain",
        "k.release",
        "k.release_dead",
        "k.wretain",
        "k.weak_get",
        "k.wrelease",
        "k.print_i64",
        "k.print_u64",
        "k.bn_set64",
        "k.bn_shl",
        "k.bn_mul10",
        "k.bn_cmp",
        "k.bn_sub",
        "k.bn_is_zero",
        "k.fmt_f64_digits",
        "k.strequal",
        "k.buf_alloc",
        "k.buf_fill",
        "k.strcat2",
        "k.append",
        "k.append_ch",
        "k.slice_copy",
        "k.sretain",
        "k.srelease",
        "k.sb_cat",
        "k.print_f64",
        "k.sprint_i64",
        "k.sprint_u64",
        "k.fmt_digits_sprint",
        "k.sprint_f64",
        "k.sprint_bits",
        "k.sprint_f64_fix",
        "k.sb_fill",
        "k.sb_zfill",
        "k.io_read",
        "k.io_open",
        "k.io_close",
        "k.io_write",
        // W.R11: the unsafe memory mechanism (§9's audited growth)
        "k.memcpy",
        "k.memmove",
        "k.memset",
        "k.realloc",
        "k.eq_scratch",
        "k.eq_memo_find",
        "k.eq_memo_grow",
        "k.eq_memo_grey",
        "k.eq_fail",
        "k.fnv_i64",
        "k.eq_push",
        "k.hash_scratch",
        "k.hash_memo_find",
        "k.hash_memo_grow",
        "k.hash_memo_grey",
        "k.fnv_bool",
        "k.fnv_i32",
        "k.fnv_f32",
        "k.fnv_f64",
        "k.fnv_str",
        "k.h_push",
        "k.eq",
        "k.hash",
    };
    usize nw = sizeof want / sizeof want[0];
    if ((usize)ALEN(m->funcs) != nw) {
        t_ok(false, "kernel surface drifted: %zu fns, audit lists %zu "
             "(a mechanism grew — update the audit list in the same "
             "commit)", ALEN(m->funcs), nw);
        return;
    }
    for (usize i = 0; i < nw; i++) {
        bool hit = false;
        for (usize k = 0; k < ALEN(m->funcs); k++)
            if (m->funcs[k].name && strcmp(m->funcs[k].name, want[i]) == 0)
                hit = true;
        if (!hit)
            t_ok(false, "kernel fn '%s' missing from the install",
                 want[i]);
    }
    // imports: the five wasi tails
    t_eq_i64((i64)ALEN(m->imports), 5);
    t_ok(strcmp(m->imports[0].name, "fd_write") == 0
         && strcmp(m->imports[1].name, "proc_exit") == 0
         && strcmp(m->imports[2].name, "fd_read") == 0
         && strcmp(m->imports[3].name, "path_open") == 0
         && strcmp(m->imports[4].name, "fd_close") == 0,
         "the wasi import set changed (mechanism?)");
}

static Test tests[] = {
    { "f64_family_on_demand (W.R4)", f64_family_on_demand },
    { "shared_twins_on_threads (h4)", shared_twins_on_threads },
    { "alloc_basics", alloc_basics },
    { "eq_engine", eq_engine },
    { "hash_engine", hash_engine },
    { "bodies_end_cleanly", bodies_end_cleanly },
    { "kernel_exact_set", kernel_exact_set },
    { "retain_release_reuse", retain_release_reuse },
    { "weak_pinning", weak_pinning },
    { "tombstone_forged_entry", tombstone_forged_entry },
    { "weak_sentinel", weak_sentinel },
    { "panic_exit", panic_exit },
    { "decimal_printer", decimal_printer },
    { "float_printer", float_printer },
    { "bn_probes", bn_probes },
    { "string_prims", string_prims },
    { 0, 0 },
};

Suite kernel_suite(void) {
    Suite s = { "kernel", tests };
    return s;
}
