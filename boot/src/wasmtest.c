// wasmtest.c — the wasm layer battery (B6.1): writer → loader →
// interpreter round-trips over hand-written modules.

#include "selftest.h"
#include "wasm.h"
#include "diag.h"
#include <string.h>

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

// the locals pool must cover MAX_DEPTH frames' worth of live
// locals: a legal-depth recursion (1600 frames under the 2048
// cap) with 600-local frames — 1600 x 601 x 8 B, ~7.7 MiB —
// runs to completion. The 1 MiB birth constant sized B6-era
// frames; the self compiler's grown check walk (the N1.x ring's
// full-graph probe) stacks ~100-local frames ~1600 deep and
// trapped "locals pool exhausted" mid-check — an accommodation
// in the RHO_FUEL family (capacity follows the tree, the trap
// contract stays for true runaways).
static void locals_pool_capacity(void) {
    diag_reset();
    WModule *m = wmod_new();
    WType t;
    memset(&t, 0, sizeof t);
    vpush(&t.params, VT_I64);
    vpush(&t.results, VT_I64);
    APUSH(m->types, t);
    WFunc f;
    memset(&f, 0, sizeof f);
    f.typeidx = 0;
    f.name = "dive";
    f.idx = 0;
    for (int i = 0; i < 600; i++) vpush(&f.locals, VT_I64);
    // (func $dive (param i64) (result i64)
    //    local.get 0; i64.const 0; i64.le_s
    //    if (result i64) i64.const 42
    //    else local.get 0; i64.const 1; i64.sub; call 0
    //    end)
    // a raw wasm call stacks a frame every time (rho-level tail
    // calls never reach this shape — the emitter turns them into
    // loops), so the depth is real
    WInstr seq[] = {
        instr(OP_LOCAL_GET, 0),
        instr(OP_I64_CONST, 0),
        instr(OP_I64_LE_S, 0),
        instr(OP_IF, VT_I64),
        instr(OP_I64_CONST, 42),
        instr(OP_ELSE, 0),
        instr(OP_LOCAL_GET, 0),
        instr(OP_I64_CONST, 1),
        instr(OP_I64_SUB, 0),
        instr(OP_CALL, 0),
        instr(OP_END, 0),
        instr(OP_END, 0),
    };
    for (usize i = 0; i < sizeof seq / sizeof seq[0]; i++) {
        WInstr w = seq[i];
        APUSH(f.code, w);
    }
    APUSH(m->funcs, f);
    WExport e = { .kind = EXP_FUNC, .name = "dive", .idx = 0 };
    APUSH(m->exports, e);
    WBuf *bin = wasm_write(m);
    WModule *loaded = wasm_load(bin->buf, bin->len);
    T_CHECK(loaded != NULL);
    if (!loaded) return;
    WRun run;
    u64 args1[1] = { 1600 };
    T_CHECK(wasm_run(loaded, "dive", args1, 1, 1 << 24, &run));
    if (run.nresults >= 1)
        t_eq_i64((i64)run.results[0], 42);
    else
        t_eq_i64((i64)run.nresults, 1);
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

// The bytes of the opcodes the emitter/kernel actually use, pinned
// against the wasm spec. The writer and the loader agree by
// construction — only an external validator (or this table) catches a
// pair that agrees on the WRONG byte. (History: f64.convert_i64_s and
// three sat-trunc codes were exactly such a pair.)
static void opcode_pins(void) {
    struct { WOp op; u8 prefix, code; } pins[] = {
        { OP_I32_ADD, 0x00, 0x6A }, { OP_I32_SUB, 0x00, 0x6B },
        { OP_I32_MUL, 0x00, 0x6C }, { OP_I32_DIV_S, 0x00, 0x6D },
        { OP_I32_DIV_S, 0x00, 0x6D }, { OP_I32_DIV_U, 0x00, 0x6E },
        { OP_I32_REM_S, 0x00, 0x6F }, { OP_I32_REM_U, 0x00, 0x70 },
        { OP_I64_ADD, 0x00, 0x7C }, { OP_I64_DIV_S, 0x00, 0x7F },
        { OP_I64_DIV_U, 0x00, 0x80 }, { OP_I64_REM_U, 0x00, 0x82 },
        { OP_I64_SHL, 0x00, 0x86 },
        { OP_F64_ADD, 0x00, 0xA0 }, { OP_F64_MUL, 0x00, 0xA2 },
        { OP_F64_SQRT, 0x00, 0x9F },
        { OP_I32_EQ, 0x00, 0x46 }, { OP_I32_EQZ, 0x00, 0x45 },
        { OP_I64_EQ, 0x00, 0x51 },
        { OP_I32_LT_S, 0x00, 0x48 }, { OP_I32_LT_U, 0x00, 0x49 },
        { OP_I32_GT_U, 0x00, 0x4B }, { OP_I32_LE_U, 0x00, 0x4D },
        { OP_I32_GE_U, 0x00, 0x4F },
        { OP_I64_LT_U, 0x00, 0x54 }, { OP_I64_GT_U, 0x00, 0x56 },
        { OP_I64_LE_U, 0x00, 0x58 }, { OP_I64_GE_U, 0x00, 0x5A },
        { OP_I64_GE_S, 0x00, 0x59 },
        { OP_F64_LT, 0x00, 0x63 },
        { OP_I32_WRAP_I64, 0x00, 0xA7 },
        { OP_I64_EXTEND_I32_S, 0x00, 0xAC },
        { OP_I64_EXTEND_I32_U, 0x00, 0xAD },
        { OP_F32_CONVERT_S_I32, 0x00, 0xB2 },
        { OP_F32_CONVERT_U_I32, 0x00, 0xB3 },
        { OP_F32_CONVERT_S_I64, 0x00, 0xB4 },
        { OP_F32_CONVERT_U_I64, 0x00, 0xB5 },
        { OP_F64_CONVERT_U_I32, 0x00, 0xB8 },
        { OP_F64_CONVERT_U_I64, 0x00, 0xBA },
        { OP_F32_DEMOTE_F64, 0x00, 0xB6 },
        { OP_F64_CONVERT_S_I32, 0x00, 0xB7 },
        { OP_F64_CONVERT_S_I64, 0x00, 0xB9 },
        { OP_F64_PROMOTE_F32, 0x00, 0xBB },
        { OP_I32_REINTERPRET_F32, 0x00, 0xBC },
        { OP_I64_REINTERPRET_F64, 0x00, 0xBD },
        { OP_F32_REINTERPRET_I32, 0x00, 0xBE },
        { OP_F64_REINTERPRET_I64, 0x00, 0xBF },
        { OP_I32_TRUNC_SAT_F32, 0xFC, 0x00 },
        { OP_I32_TRUNC_SAT_F64, 0xFC, 0x02 },
        { OP_I64_TRUNC_SAT_F32, 0xFC, 0x04 },
        { OP_I64_TRUNC_SAT_F64, 0xFC, 0x06 },
        { OP_I32_LOAD16_S, 0x00, 0x2E },
        { OP_I32_LOAD16_U, 0x00, 0x2F },
        { OP_I32_STORE16, 0x00, 0x3B },
        { OP_MEMORY_GROW, 0x00, 0x40 },
        { OP_CALL_INDIRECT, 0x00, 0x11 },
    };
    for (usize i = 0; i < sizeof pins / sizeof pins[0]; i++) {
        u8 prefix = 0xFF, code = 0xFF;
        T_CHECK(wasm_op_bytes(pins[i].op, &prefix, &code));
        t_eq_i64(prefix, pins[i].prefix);
        t_eq_i64(code, pins[i].code);
    }
}

// W.R10: --import-memory — the memory rides the import section
// (kind 0x02); no memory section exists; the loader (acting as
// host) instantiates it and data segments still apply
// W.0.2.3h h4 slice 1: the atomic family's byte pins — every
// seated subopcode serialized by the writer and byte-matched
// against literals pinned with `wat2wasm --enable-threads`
// (2026-10-18; the pin-first law: the FIRST draft table from
// memory had rmw.sub=0x1F and cmpxchg=0x28 — both wrong, the
// tool's own bytes are 0x25/0x48). The expectated sequences are
// operand pushes + FE <sub> <align> <offset>; the align is the
// natural one by lane (i32 2, i64 3).
static void atomic_opcode_pins(void) {
    struct { u64 sub; const char *body; usize bodylen; u32 offset; } pins[] = {
        // local.get 0; <load>; drop  →  20 00 FE sub al 00 1A
        { 0x10, "\x20\x00", 2, 0 },   // i32.atomic.load
        { 0x11, "\x20\x00", 2, 0 },   // i64.atomic.load
        // local.get 0; local.get 1; <store>  →  20 00 20 01 FE ..
        { 0x17, "\x20\x00\x20\x01", 4, 0 },   // i32.atomic.store
        { 0x18, "\x20\x00\x20\x01", 4, 0 },   // i64.atomic.store
        { 0x1E, "\x20\x00\x20\x01", 4, 0 },   // i32.atomic.rmw.add
        { 0x1F, "\x20\x00\x20\x01", 4, 0 },   // i64.atomic.rmw.add
        { 0x25, "\x20\x00\x20\x01", 4, 0 },   // i32.atomic.rmw.sub
        { 0x26, "\x20\x00\x20\x01", 4, 0 },   // i64.atomic.rmw.sub
        // cmpxchg takes three operands
        { 0x48, "\x20\x00\x20\x01\x20\x02", 6, 0 },
        { 0x49, "\x20\x00\x20\x01\x20\x02", 6, 0 },
        // notify: addr, count
        { 0x00, "\x20\x00\x20\x01", 4, 0 },
        // wait: addr, expected, timeout
        { 0x01, "\x20\x00\x20\x01\x20\x02", 6, 0 },
        { 0x02, "\x20\x00\x20\x01\x20\x02", 6, 0 },
    };
    for (usize p = 0; p < sizeof pins / sizeof pins[0]; p++) {
        diag_reset();
        WModule *m = wmod_new();
        WType t;
        memset(&t, 0, sizeof t);
        // enough i32 params for every operand shape
        for (int k = 0; k < 3; k++) vpush(&t.params, VT_I32);
        APUSH(m->types, t);
        WFunc f;
        memset(&f, 0, sizeof f);
        f.typeidx = 0;
        f.name = "t";
        f.idx = 0;
        for (usize k = 0; k < pins[p].bodylen / 2; k++) {
            WInstr lg = instr(OP_LOCAL_GET, k);
            APUSH(f.code, lg);
        }
        WInstr at = instr(OP_ATOMIC, pins[p].sub);
        at.t1 = pins[p].offset;
        APUSH(f.code, at);
        // value-producing ops drop their result (stores produce
        // none — the drop is uniform only for producers)
        if (pins[p].sub != 0x17 && pins[p].sub != 0x18) {
            WInstr dr = instr(OP_DROP, 0);
            APUSH(f.code, dr);
        }
        WInstr en = instr(OP_END, 0);
        APUSH(f.code, en);
        APUSH(m->funcs, f);
        WExport e = { .kind = EXP_FUNC, .name = "t", .idx = 0 };
        APUSH(m->exports, e);
        WBuf *bin = wasm_write(m);
        T_CHECK(bin != NULL);
        if (!bin) continue;
        // the expected window: pushes + FE sub align offset
        u8 want[16];
        usize w = 0;
        for (usize k = 0; k < pins[p].bodylen; k++) want[w++] = (u8)pins[p].body[k];
        want[w++] = 0xFE;
        want[w++] = (u8)pins[p].sub;
        want[w++] = atomic_natural_align(pins[p].sub);
        want[w++] = (u8)pins[p].offset;
        T_CHECK(bin->len >= w);
        bool found = false;
        for (usize k = 0; k + w <= bin->len; k++) {
            if (memcmp(bin->buf + k, want, w) == 0) { found = true; break; }
        }
        t_ok(found, "subopcode %02llx bytes not found",
             (unsigned long long)pins[p].sub);
    }
    // the offset immediate rides t1: FE 10 02 08
    diag_reset();
    WModule *m = wmod_new();
    WType t;
    memset(&t, 0, sizeof t);
    vpush(&t.params, VT_I32);
    APUSH(m->types, t);
    WFunc f;
    memset(&f, 0, sizeof f);
    f.typeidx = 0;
    f.name = "t";
    f.idx = 0;
    WInstr g0 = instr(OP_LOCAL_GET, 0);
    WInstr at2 = instr(OP_ATOMIC, 0x10);
    at2.t1 = 8;
    WInstr dr2 = instr(OP_DROP, 0);
    WInstr en2 = instr(OP_END, 0);
    APUSH(f.code, g0);
    APUSH(f.code, at2);
    APUSH(f.code, dr2);
    APUSH(f.code, en2);
    APUSH(m->funcs, f);
    WExport e = { .kind = EXP_FUNC, .name = "t", .idx = 0 };
    APUSH(m->exports, e);
    WBuf *bin = wasm_write(m);
    T_CHECK(bin != NULL);
    if (bin) {
        u8 want[] = { 0x20, 0x00, 0xFE, 0x10, 0x02, 0x08 };
        bool found = false;
        for (usize k = 0; k + sizeof want <= bin->len; k++)
            if (memcmp(bin->buf + k, want, sizeof want) == 0) {
                found = true; break;
            }
        t_ok(found, "the offset immediate did not serialize");
    }
}

// the single-threaded execution fold: loads/stores/rmw are their
// plain twins; notify wakes nothing; wait answers 1 (not-equal)
// or 2 (timed-out — the deterministic deadlock fold). The chain
// accumulates every old-value answer into one i32.
static void atomic_exec_fold(void) {
    diag_reset();
    WModule *m = wmod_new();
    m->mem_min = 1;
    WType t;
    memset(&t, 0, sizeof t);
    vpush(&t.results, VT_I32);
    APUSH(m->types, t);
    WFunc f;
    memset(&f, 0, sizeof f);
    f.typeidx = 0;
    f.name = "t";
    f.idx = 0;
    vpush(&f.locals, VT_I32);   // local 0: the accumulator
    WInstr c[64];
    usize n = 0;
    #define EMIT(x) c[n++] = (x)
    EMIT(instr(OP_I32_CONST, 40)); EMIT(instr(OP_I32_CONST, 10));
    EMIT(instr(OP_ATOMIC, 0x17));                       // store 10
    EMIT(instr(OP_I32_CONST, 40)); EMIT(instr(OP_I32_CONST, 5));
    EMIT(instr(OP_ATOMIC, 0x1E));                       // old 10
    EMIT(instr(OP_LOCAL_SET, 0));                       // acc = 10
    EMIT(instr(OP_I32_CONST, 40)); EMIT(instr(OP_I32_CONST, 3));
    EMIT(instr(OP_ATOMIC, 0x25));                       // old 12 (15-3)
    EMIT(instr(OP_LOCAL_GET, 0)); EMIT(instr(OP_I32_ADD, 0));
    EMIT(instr(OP_LOCAL_SET, 0));                       // acc = 22
    EMIT(instr(OP_I32_CONST, 40)); EMIT(instr(OP_I32_CONST, 99));
    EMIT(instr(OP_I32_CONST, 7));
    EMIT(instr(OP_ATOMIC, 0x48));                       // old 12, mismatch
    EMIT(instr(OP_LOCAL_GET, 0)); EMIT(instr(OP_I32_ADD, 0));
    EMIT(instr(OP_LOCAL_SET, 0));                       // acc = 34
    EMIT(instr(OP_I32_CONST, 40)); EMIT(instr(OP_I32_CONST, 12));
    EMIT(instr(OP_I32_CONST, 7));
    EMIT(instr(OP_ATOMIC, 0x48));                       // old 12, match
    EMIT(instr(OP_LOCAL_GET, 0)); EMIT(instr(OP_I32_ADD, 0));
    EMIT(instr(OP_LOCAL_SET, 0));                       // acc = 46
    EMIT(instr(OP_I32_CONST, 40)); EMIT(instr(OP_I32_CONST, 12));
    EMIT(instr(OP_I64_CONST, (u64)(i64)-1));
    EMIT(instr(OP_ATOMIC, 0x01));                       // wait32 ≠ → 1
    EMIT(instr(OP_LOCAL_GET, 0)); EMIT(instr(OP_I32_ADD, 0));
    EMIT(instr(OP_LOCAL_SET, 0));                       // acc = 47
    EMIT(instr(OP_I32_CONST, 40)); EMIT(instr(OP_I32_CONST, 7));
    EMIT(instr(OP_I64_CONST, (u64)(i64)-1));
    EMIT(instr(OP_ATOMIC, 0x01));                       // wait32 = → 2
    EMIT(instr(OP_LOCAL_GET, 0)); EMIT(instr(OP_I32_ADD, 0));
    EMIT(instr(OP_LOCAL_SET, 0));                       // acc = 49
    EMIT(instr(OP_I32_CONST, 40)); EMIT(instr(OP_I32_CONST, 1));
    EMIT(instr(OP_ATOMIC, 0x00));                       // notify → 0
    EMIT(instr(OP_LOCAL_GET, 0)); EMIT(instr(OP_I32_ADD, 0));
    EMIT(instr(OP_LOCAL_SET, 0));                       // acc = 49
    EMIT(instr(OP_I32_CONST, 8)); EMIT(instr(OP_I64_CONST, 100));
    EMIT(instr(OP_ATOMIC, 0x18));                       // store64 100
    EMIT(instr(OP_I32_CONST, 8)); EMIT(instr(OP_I64_CONST, 50));
    EMIT(instr(OP_ATOMIC, 0x1F));                       // old64 100
    EMIT(instr(OP_I32_WRAP_I64, 0));
    EMIT(instr(OP_LOCAL_GET, 0)); EMIT(instr(OP_I32_ADD, 0));
    EMIT(instr(OP_END, 0));
    // the fold's own arithmetic (computed, not hand-chained — the
    // first pin said 149 from mis-adding rmw old values):
    // store 10; add->old 10; sub->old 15; xchg99->old 12;
    // xchg12->old 12 (match, mem 7); wait32(12)->1; wait32(7)->2;
    // notify->0; store64 100; add64->old 100. 10+15+12+12+1+2+100
    for (usize k = 0; k < n; k++) APUSH(f.code, c[k]);
    APUSH(m->funcs, f);
    WExport e = { .kind = EXP_FUNC, .name = "t", .idx = 0 };
    APUSH(m->exports, e);
    WBuf *bin = wasm_write(m);
    T_CHECK(bin != NULL);
    if (!bin) return;
    WModule *ld = wasm_load(bin->buf, bin->len);
    T_CHECK(ld != NULL);
    if (!ld) return;
    WRun run;
    T_CHECK(wasm_run(ld, "t", NULL, 0, 1 << 20, &run));
    if (run.nresults >= 1)
        t_eq_i64((i64)(i32)(u32)run.results[0], 152);
    else
        t_eq_i64((i64)run.nresults, 1);
    #undef EMIT
}

// the loader refuses unseated subopcodes and over-aligned memargs
// (the threads proposal's validation law); the memory flags law
// round-trips 0x01/0x03 and the writer refuses shared-without-max
static void atomic_loader_refusals(void) {
    // a valid atomic module, then two byte-patched twins
    diag_reset();
    WModule *m = wmod_new();
    WType t;
    memset(&t, 0, sizeof t);
    vpush(&t.params, VT_I32);
    APUSH(m->types, t);
    WFunc f;
    memset(&f, 0, sizeof f);
    f.typeidx = 0;
    f.name = "t";
    f.idx = 0;
    WInstr g1 = instr(OP_LOCAL_GET, 0);
    WInstr at3 = instr(OP_ATOMIC, 0x10);
    WInstr dr3 = instr(OP_DROP, 0);
    WInstr en3 = instr(OP_END, 0);
    APUSH(f.code, g1);
    APUSH(f.code, at3);
    APUSH(f.code, dr3);
    APUSH(f.code, en3);
    APUSH(m->funcs, f);
    WExport e = { .kind = EXP_FUNC, .name = "t", .idx = 0 };
    APUSH(m->exports, e);
    WBuf *bin = wasm_write(m);
    T_CHECK(bin != NULL);
    if (bin) {
        u8 needle[] = { 0xFE, 0x10, 0x02, 0x00 };
        u8 *at = NULL;
        for (usize k = 0; k + 4 <= bin->len; k++)
            if (memcmp(bin->buf + k, needle, 4) == 0) { at = bin->buf + k; break; }
        T_CHECK(at != NULL);
        if (at) {
            u8 *copy = malloc(bin->len);
            // an unseated subopcode (0x77) refuses
            memcpy(copy, bin->buf, bin->len);
            copy[at - bin->buf + 1] = 0x77;
            diag_reset();
            t_ok(wasm_load(copy, bin->len) == NULL,
                 "an unseated subopcode must refuse");
            // an alignment above natural (3 for an i32 lane) refuses
            memcpy(copy, bin->buf, bin->len);
            copy[at - bin->buf + 2] = 0x03;
            diag_reset();
            t_ok(wasm_load(copy, bin->len) == NULL,
                 "an over-aligned atomic must refuse");
            free(copy);
        }
    }
    // the memory flags law: 0x01 min+max, 0x03 shared (the writer
    // pins: 05 04 01 03 01 04 for `(memory 1 4 shared)`)
    diag_reset();
    WModule *s = wmod_new();
    s->mem_min = 1;
    s->mem_max = 4;
    s->mem_shared = true;
    WBuf *sb = wasm_write(s);
    T_CHECK(sb != NULL);
    if (sb) {
        u8 shm[] = { 0x05, 0x04, 0x01, 0x03, 0x01, 0x04 };
        bool found = false;
        for (usize k = 0; k + 6 <= sb->len; k++)
            if (memcmp(sb->buf + k, shm, 6) == 0) { found = true; break; }
        t_ok(found, "the shared memory section bytes");
        WModule *sld = wasm_load(sb->buf, sb->len);
        T_CHECK(sld != NULL);
        if (sld) {
            t_eq_i64(sld->mem_shared ? 1 : 0, 1);
            t_eq_i64(sld->mem_max, 4);
        }
    }
    // shared without max: the writer refuses loudly
    diag_reset();
    WModule *bad = wmod_new();
    bad->mem_min = 1;
    bad->mem_shared = true;
    T_CHECK(wasm_write(bad) == NULL);
    t_ok(diag_errors() > 0, "shared-without-max must diagnose");
}

static void imported_memory(void) {
    diag_reset();
    WModule *m = wmod_new();
    m->mem_min = 2;
    m->import_memory = true;
    m->import_module = "hostmem";
    WType t_void;
    memset(&t_void, 0, sizeof t_void);
    APUSH(m->types, t_void);
    WFunc f;
    memset(&f, 0, sizeof f);
    f.typeidx = 0;
    f.name = "_start";
    f.idx = 0;
    // exit with the byte the data segment planted at 42
    WInstr seq[] = {
        instr(OP_I32_CONST, 42), instr(OP_I32_LOAD8_U, 0),
        instr(OP_CALL, 0), instr(OP_END, 0),
    };
    // need proc_exit as the call target: one import, then _start
    WType t_exit;
    memset(&t_exit, 0, sizeof t_exit);
    vpush(&t_exit.params, VT_I32);
    APUSH(m->types, t_exit);
    WImport w_ex = { .module = "wasi_snapshot_preview1",
                     .name = "proc_exit", .typeidx = 1 };
    APUSH(m->imports, w_ex);
    f.idx = 1;
    for (usize i = 0; i < sizeof seq / sizeof seq[0]; i++) {
        WInstr w = seq[i];
        APUSH(f.code, w);
    }
    APUSH(m->funcs, f);
    WExport e = { .kind = EXP_FUNC, .name = "_start", .idx = 1 };
    APUSH(m->exports, e);
    WExport em = { .kind = EXP_MEM, .name = "memory", .idx = 0 };
    APUSH(m->exports, em);
    const char *msg = "A";
    WData d = { .bytes = (u8 *)msg, .len = 1, .offset = 42 };
    APUSH(m->data, d);

    WBuf *bin = wasm_write(m);
    T_CHECK(bin != NULL);
    if (!bin) return;
    // no memory section (id 5) in the bytes; the import section
    // carries hostmem/"memory"
    bool saw_mem_section = false, saw_hostmem = false;
    usize pos = 8;
    while (pos + 1 < bin->len) {
        u8 id = bin->buf[pos++];
        u64 size = 0; usize shift = 0;
        while (pos < bin->len) {
            u8 byte = bin->buf[pos++];
            size |= (u64)(byte & 0x7f) << shift;
            shift += 7;
            if (!(byte & 0x80)) break;
        }
        if (id == 5) saw_mem_section = true;
        if (id == 2) {
            for (usize k = pos; k + 7 <= pos + size; k++) {
                if (memcmp(bin->buf + k, "hostmem", 7) == 0)
                    saw_hostmem = true;
            }
        }
        pos += size;
    }
    t_ok(!saw_mem_section, "no memory section under --import-memory");
    t_ok(saw_hostmem, "the import section names hostmem");
    // the loader is the host: memory instantiates, data applies,
    // _start exits with the planted byte
    WModule *loaded = wasm_load(bin->buf, bin->len);
    T_CHECK(loaded != NULL);
    if (!loaded) return;
    WRun run;
    T_CHECK(wasm_run(loaded, "_start", NULL, 0, 1 << 20, &run));
    t_eq_i64((i64)run.exit_code, 65);
}

static Test tests[] = {
    { "roundtrip_add", roundtrip_add },
    { "loop_factorial", loop_factorial },
    { "wasi_hello", wasi_hello },
    { "depth_cap", depth_cap },
    { "locals_pool_capacity", locals_pool_capacity },
    { "malformed_refused", malformed_refused },
    { "indirect_call", indirect_call },
    { "opcode_pins", opcode_pins },
    { "atomic_opcode_pins (h4)", atomic_opcode_pins },
    { "atomic_exec_fold (h4)", atomic_exec_fold },
    { "atomic_loader_refusals (h4)", atomic_loader_refusals },
    { "imported_memory", imported_memory },
    { 0, 0 },
};

Suite wasm_suite(void) {
    Suite s = { "wasm", tests };
    return s;
}
