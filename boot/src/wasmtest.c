// wasmtest.c — the wasm layer battery (B6.1): writer → loader →
// interpreter round-trips over hand-written modules.

#include "selftest.h"
#include "wasm.h"
#include "diag.h"

static void vpush(ValType **a, ValType v) { APUSH(*a, v); }

static WInstr instr(WOp op, u64 imm) {
    WInstr in;
    memset(&in, 0, sizeof in);
    in.op = op;
    in.imm = imm;
    return in;
}

// (func $add (param i32 i32) (result i32) local.get 0 local.get 1 i32.add)
static void roundtrip_add(void) {
    diag_reset();
    WModule *m = wmod_new();
    WType t;
    memset(&t, 0, sizeof t);
    vpush(&t.params, VT_I32);
    vpush(&t.params, VT_I32);
    vpush(&t.results, VT_I32);
    APUSH(m->types, t);
    WFunc f;
    memset(&f, 0, sizeof f);
    f.typeidx = 0;
    f.name = "add";
    f.idx = 0;
    WInstr i1 = instr(OP_LOCAL_GET, 0);
    WInstr i2 = instr(OP_LOCAL_GET, 1);
    WInstr i3 = instr(OP_I32_ADD, 0);
    WInstr i4 = instr(OP_END, 0);
    APUSH(f.code, i1); APUSH(f.code, i2); APUSH(f.code, i3); APUSH(f.code, i4);
    APUSH(m->funcs, f);
    WExport e = { .kind = EXP_FUNC, .name = "add", .idx = 0 };
    APUSH(m->exports, e);

    WBuf *bin = wasm_write(m);
    T_CHECK(bin->len > 8);
    // determinism: a second serialization is byte-identical
    WBuf *bin2 = wasm_write(m);
    T_CHECK(bin->len == bin2->len && memcmp(bin->buf, bin2->buf, bin->len) == 0);

    WModule *loaded = wasm_load(bin->buf, bin->len);
    T_CHECK(loaded != NULL);
    if (!loaded) return;
    WRun run;
    u64 args[2] = { 3, 4 };
    T_CHECK(wasm_run(loaded, "add", args, 2, 1 << 20, &run));
    if (run.nresults >= 1)
        t_eq_i64((i64)(i32)(u32)run.results[0], 7);
    else
        t_eq_i64((i64)run.nresults, 1);
}

// (func $fact (param i32) (result i32) — iterative with a loop
static void loop_factorial(void) {
    diag_reset();
    WModule *m = wmod_new();
    WType t;
    memset(&t, 0, sizeof t);
    vpush(&t.params, VT_I32);
    vpush(&t.results, VT_I32);
    APUSH(m->types, t);
    WFunc f;
    memset(&f, 0, sizeof f);
    f.typeidx = 0;
    f.name = "fact";
    f.idx = 0;
    vpush(&f.locals, VT_I32);
    // acc = 1; loop { block { if n==0 break; acc*=n; n-=1; continue } }; acc
    WInstr seq[32];
    usize n = 0;
    seq[n++] = instr(OP_I32_CONST, 1);
    seq[n++] = instr(OP_LOCAL_SET, 1);
    seq[n++] = instr(OP_LOOP, 0);   seq[n-1].bt_void = true;
    seq[n++] = instr(OP_BLOCK, 0);  seq[n-1].bt_void = true;
    seq[n++] = instr(OP_LOCAL_GET, 0);
    seq[n++] = instr(OP_I32_EQZ, 0);
    seq[n++] = instr(OP_BR_IF, 0);          // break block when n == 0
    seq[n++] = instr(OP_LOCAL_GET, 1);
    seq[n++] = instr(OP_LOCAL_GET, 0);
    seq[n++] = instr(OP_I32_MUL, 0);
    seq[n++] = instr(OP_LOCAL_SET, 1);
    seq[n++] = instr(OP_LOCAL_GET, 0);
    seq[n++] = instr(OP_I32_CONST, 1);
    seq[n++] = instr(OP_I32_SUB, 0);
    seq[n++] = instr(OP_LOCAL_SET, 0);
    seq[n++] = instr(OP_BR, 1);             // continue loop
    seq[n++] = instr(OP_END, 0);            // block
    seq[n++] = instr(OP_END, 0);            // loop
    seq[n++] = instr(OP_LOCAL_GET, 1);
    seq[n++] = instr(OP_END, 0);
    for (usize i = 0; i < n; i++) {
        WInstr w = seq[i];
        APUSH(f.code, w);
    }
    APUSH(m->funcs, f);
    WExport e = { .kind = EXP_FUNC, .name = "fact", .idx = 0 };
    APUSH(m->exports, e);

    WBuf *bin = wasm_write(m);
    WModule *loaded = wasm_load(bin->buf, bin->len);
    T_CHECK(loaded != NULL);
    if (!loaded) return;
    if (getenv("RHO_DUMP_WAT")) printf("%s", wasm_wat(loaded));
    WRun run;
    u64 args[1] = { 5 };
    T_CHECK(wasm_run(loaded, "fact", args, 1, 1 << 20, &run));
    if (run.nresults >= 1)
        t_eq_i64((i64)(i32)(u32)run.results[0], 120);
    else
        t_eq_i64((i64)run.nresults, 1);
}

// wasi: write "hello\n" via fd_write, then proc_exit(0)
static void wasi_hello(void) {
    diag_reset();
    WModule *m = wmod_new();
    m->mem_min = 1;
    WType t_void;
    memset(&t_void, 0, sizeof t_void);
    APUSH(m->types, t_void);   // type 0: () -> ()
    WType t_fd;
    memset(&t_fd, 0, sizeof t_fd);
    vpush(&t_fd.params, VT_I32);
    vpush(&t_fd.params, VT_I32);
    vpush(&t_fd.params, VT_I32);
    vpush(&t_fd.params, VT_I32);
    vpush(&t_fd.results, VT_I32);
    APUSH(m->types, t_fd);     // type 1: fd_write
    WType t_exit;
    memset(&t_exit, 0, sizeof t_exit);
    vpush(&t_exit.params, VT_I32);
    APUSH(m->types, t_exit);   // type 2: proc_exit () -> ()

    WImport w_fd = { .module = "wasi_snapshot_preview1",
                     .name = "fd_write", .typeidx = 1 };
    APUSH(m->imports, w_fd);
    WImport w_ex = { .module = "wasi_snapshot_preview1",
                     .name = "proc_exit", .typeidx = 2 };
    APUSH(m->imports, w_ex);

    WFunc f;
    memset(&f, 0, sizeof f);
    f.typeidx = 0;
    f.name = "_start";
    f.idx = 2;
    // memory layout: 100: iov ptr, 104: iov len, 200: "hello\n", 300: nwritten
    WInstr seq[] = {
        instr(OP_I32_CONST, 100), instr(OP_I32_CONST, 200), instr(OP_I32_STORE, 0),
        instr(OP_I32_CONST, 104), instr(OP_I32_CONST, 6), instr(OP_I32_STORE, 0),
        instr(OP_I32_CONST, 100), instr(OP_I32_CONST, 1),
        instr(OP_I32_CONST, 300), instr(OP_CALL, 0), instr(OP_DROP, 0),
        instr(OP_I32_CONST, 0), instr(OP_CALL, 1),
        instr(OP_END, 0),
    };
    for (usize i = 0; i < sizeof seq / sizeof seq[0]; i++) {
        WInstr w = seq[i];
        APUSH(f.code, w);
    }
    APUSH(m->funcs, f);
    WExport e = { .kind = EXP_FUNC, .name = "_start", .idx = 2 };
    APUSH(m->exports, e);
    WExport em = { .kind = EXP_MEM, .name = "memory", .idx = 0 };
    APUSH(m->exports, em);
    const char *msg = "hello\n";
    WData d = { .bytes = (u8 *)msg, .len = 6, .offset = 200 };
    APUSH(m->data, d);

    WBuf *bin = wasm_write(m);
    WModule *loaded = wasm_load(bin->buf, bin->len);
    T_CHECK(loaded != NULL);
    if (!loaded) return;
    WRun run;
    T_CHECK(wasm_run(loaded, "_start", NULL, 0, 1 << 20, &run));
    t_eq_i64((i64)run.exit_code, 0);
}

// the call-depth cap trips as the defined stack overflow
static void depth_cap(void) {
    diag_reset();
    WModule *m = wmod_new();
    WType t;
    memset(&t, 0, sizeof t);
    vpush(&t.params, VT_I32);
    vpush(&t.results, VT_I32);
    APUSH(m->types, t);
    WImport imp = { .module = "wasi_snapshot_preview1",
                    .name = "proc_exit", .typeidx = 0 };
    (void)imp;
    WFunc f;
    memset(&f, 0, sizeof f);
    f.typeidx = 0;
    f.name = "spin";
    f.idx = 0;
    // (func $spin (param i32) (result i32) local.get 0 call 0)
    WInstr seq[] = {
        instr(OP_LOCAL_GET, 0),
        instr(OP_CALL, 0),
        instr(OP_END, 0),
    };
    for (usize i = 0; i < sizeof seq / sizeof seq[0]; i++) {
        WInstr w = seq[i];
        APUSH(f.code, w);
    }
    APUSH(m->funcs, f);
    WExport e = { .kind = EXP_FUNC, .name = "spin", .idx = 0 };
    APUSH(m->exports, e);
    WBuf *bin = wasm_write(m);
    WModule *loaded = wasm_load(bin->buf, bin->len);
    T_CHECK(loaded != NULL);
    if (!loaded) return;
    WRun run;
    u64 args[1] = { 0 };
    T_CHECK(wasm_run(loaded, "spin", args, 1, 1 << 24, &run));
    t_eq_i64((i64)run.exit_code, 101);
}

static void malformed_refused(void) {
    diag_reset();
    static char cap[512];
    diag_set_sink(cap, sizeof cap);
    T_CHECK(wasm_load((const u8 *)"not wasm", 8) == NULL);
    T_CHECK(strstr(cap, "bad magic") != NULL);
    diag_reset();
    diag_set_sink(cap, sizeof cap);
    // a section claiming 200 bytes but ending now: malformed
    u8 truncated[] = { 0, 'a', 's', 'm', 1, 0, 0, 0, 1, 200 };
    T_CHECK(wasm_load(truncated, sizeof truncated) == NULL);
    T_CHECK(strstr(cap, "malformed") != NULL);
    // a valid empty module (magic + version alone) loads
    diag_reset();
    diag_set_sink(cap, sizeof cap);
    u8 empty[8] = { 0, 'a', 's', 'm', 1, 0, 0, 0 };
    T_CHECK(wasm_load(empty, 8) != NULL);
    diag_reset();
}

// call_indirect through a table: a driver dispatches to dbl/tpl
static void indirect_call(void) {
    diag_reset();
    WModule *m = wmod_new();
    WType t;
    memset(&t, 0, sizeof t);
    vpush(&t.params, VT_I32);
    vpush(&t.results, VT_I32);
    APUSH(m->types, t);   // type 0: (i32) -> i32
    WType t2;
    memset(&t2, 0, sizeof t2);
    vpush(&t2.params, VT_I32);
    vpush(&t2.params, VT_I32);
    vpush(&t2.results, VT_I32);
    APUSH(m->types, t2);  // type 1: (i32, i32) -> i32  (driver)

    WFunc dbl;
    memset(&dbl, 0, sizeof dbl);
    dbl.typeidx = 0; dbl.name = "dbl"; dbl.idx = 0;
    {
        WInstr xs[4] = { instr(OP_LOCAL_GET, 0), instr(OP_LOCAL_GET, 0),
                         instr(OP_I32_ADD, 0), instr(OP_END, 0) };
        for (usize k = 0; k < 4; k++) { WInstr w = xs[k]; APUSH(dbl.code, w); }
    }
    APUSH(m->funcs, dbl);   // func 0

    WFunc tpl;
    memset(&tpl, 0, sizeof tpl);
    tpl.typeidx = 0; tpl.name = "tpl"; tpl.idx = 1;
    {
        WInstr xs[4] = { instr(OP_LOCAL_GET, 0), instr(OP_I32_CONST, 3),
                         instr(OP_I32_MUL, 0), instr(OP_END, 0) };
        for (usize k = 0; k < 4; k++) { WInstr w = xs[k]; APUSH(tpl.code, w); }
    }
    APUSH(m->funcs, tpl);   // func 1

    // driver(value, which): value; which; call_indirect type 0
    WFunc drv;
    memset(&drv, 0, sizeof drv);
    drv.typeidx = 1; drv.name = "dispatch"; drv.idx = 2;
    {
        WInstr xs[4] = { instr(OP_LOCAL_GET, 0), instr(OP_LOCAL_GET, 1),
                         instr(OP_CALL_INDIRECT, 0), instr(OP_END, 0) };
        for (usize k = 0; k < 4; k++) { WInstr w = xs[k]; APUSH(drv.code, w); }
    }
    APUSH(m->funcs, drv);   // func 2

    WElem e;
    memset(&e, 0, sizeof e);
    {
        u32 f1 = 0, f2 = 1;
        APUSH(e.func_idxs, f1);
        APUSH(e.func_idxs, f2);
    }
    APUSH(m->elems, e);

    WExport ex = { .kind = EXP_FUNC, .name = "dispatch", .idx = 2 };
    APUSH(m->exports, ex);

    WBuf *bin = wasm_write(m);
    WModule *ld = wasm_load(bin->buf, bin->len);
    T_CHECK(ld != NULL);
    if (!ld) return;
    WRun run;
    u64 a1[2] = { 21, 0 };
    T_CHECK(wasm_run(ld, "dispatch", a1, 2, 1 << 20, &run));
    if (run.nresults)
        t_eq_i64((i64)(i32)(u32)run.results[0], 42);   // double
    u64 a2[2] = { 14, 1 };
    T_CHECK(wasm_run(ld, "dispatch", a2, 2, 1 << 20, &run));
    if (run.nresults)
        t_eq_i64((i64)(i32)(u32)run.results[0], 42);   // triple
}

static Test tests[] = {
    { "roundtrip_add", roundtrip_add },
    { "loop_factorial", loop_factorial },
    { "wasi_hello", wasi_hello },
    { "depth_cap", depth_cap },
    { "malformed_refused", malformed_refused },
    { "indirect_call", indirect_call },
    { 0, 0 },
};

Suite wasm_suite(void) {
    Suite s = { "wasm", tests };
    return s;
}
