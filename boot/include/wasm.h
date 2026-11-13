// wasm.h — the wasm layer (B6.1): module model, binary writer, WAT
// debug serializer, and the in-process interpreter's face.
//
// Law: one serializer, deterministic section order, LEB128 canonical
// forms; the interpreter consumes the BINARY (fidelity to what any
// engine would run), validates, and executes with a FLAT frame arena
// — never host-C recursion per frame (the first pass's segfault,
// recorded in the roadmap) — with a call-depth cap whose trip is the
// defined `panic: stack overflow` (exit 101).

#ifndef WASM_H
#define WASM_H

#include "rho.h"

typedef enum { VT_I32, VT_I64, VT_F32, VT_F64, VT_V128 } ValType;

typedef struct WType {
    ValType *params;
    ValType *results;
} WType;

typedef enum {
    OP_UNREACHABLE, OP_NOP, OP_BLOCK, OP_LOOP, OP_IF, OP_ELSE, OP_END,
    OP_BR, OP_BR_IF, OP_BR_TABLE, OP_RETURN, OP_CALL, OP_CALL_INDIRECT,
    OP_DROP, OP_SELECT,
    OP_LOCAL_GET, OP_LOCAL_SET, OP_LOCAL_TEE, OP_GLOBAL_GET, OP_GLOBAL_SET,
    OP_I32_CONST, OP_I64_CONST, OP_F32_CONST, OP_F64_CONST,
    OP_I32_LOAD8_U, OP_I32_LOAD8_S, OP_I32_LOAD16_S, OP_I32_LOAD16_U, OP_I32_LOAD,
    OP_I64_LOAD, OP_F32_LOAD, OP_F64_LOAD,
    OP_I32_STORE8, OP_I32_STORE16, OP_I32_STORE, OP_I64_STORE, OP_F32_STORE,
    OP_F64_STORE,
    OP_MEMORY_SIZE, OP_MEMORY_GROW,
    OP_I32_EQZ, OP_I32_EQ, OP_I32_NE, OP_I32_LT_S, OP_I32_LT_U,
    OP_I32_GT_S, OP_I32_GT_U, OP_I32_LE_S, OP_I32_LE_U,
    OP_I32_GE_S, OP_I32_GE_U,
    OP_I32_DIV_U, OP_I32_REM_U,
    OP_I64_EQZ, OP_I64_EQ, OP_I64_NE, OP_I64_LT_S, OP_I64_LT_U,
    OP_I64_GT_S, OP_I64_GT_U, OP_I64_LE_S, OP_I64_LE_U,
    OP_I64_GE_S, OP_I64_GE_U,
    OP_I64_DIV_U, OP_I64_REM_U,
    OP_F32_EQ, OP_F32_NE, OP_F32_LT, OP_F32_GT, OP_F32_LE, OP_F32_GE,
    OP_F64_EQ, OP_F64_NE, OP_F64_LT, OP_F64_GT, OP_F64_LE, OP_F64_GE,
    OP_I32_ADD, OP_I32_SUB, OP_I32_MUL, OP_I32_DIV_S, OP_I32_REM_S,
    OP_I32_AND, OP_I32_OR, OP_I32_XOR, OP_I32_SHL, OP_I32_SHR_S,
    OP_I32_SHR_U,
    OP_I64_ADD, OP_I64_SUB, OP_I64_MUL, OP_I64_DIV_S, OP_I64_REM_S,
    OP_I64_AND, OP_I64_OR, OP_I64_XOR, OP_I64_SHL, OP_I64_SHR_S,
    OP_I64_SHR_U,
    OP_F32_ADD, OP_F32_SUB, OP_F32_MUL, OP_F32_DIV,
    OP_F64_ADD, OP_F64_SUB, OP_F64_MUL, OP_F64_DIV,
    OP_F32_CONVERT_S_I32, OP_F64_CONVERT_S_I32, OP_F64_CONVERT_S_I64,
    OP_F32_CONVERT_U_I32, OP_F64_CONVERT_U_I32, OP_F64_CONVERT_U_I64,
    OP_I32_TRUNC_SAT_F32, OP_I32_TRUNC_SAT_F64,
    OP_I64_TRUNC_SAT_F32, OP_I64_TRUNC_SAT_F64,
    OP_F32_DEMOTE_F64, OP_F64_PROMOTE_F32,
    OP_I32_WRAP_I64, OP_I64_EXTEND_I32_S, OP_I64_EXTEND_I32_U,
    OP_I32_REINTERPRET_F32, OP_I64_REINTERPRET_F64,
    OP_F32_REINTERPRET_I32, OP_F64_REINTERPRET_I64,
    // W.0.2.3j: the SIMD family — 0xFD-prefixed; imm carries the
    // subopcode, t1 the lane immediate (extract/replace)
    OP_SIMD, OP_SIMD_V128_LOAD, OP_SIMD_V128_STORE,
    // appended after the family tail: the f32<-i64 converts (the
    // spec's 0xB4/0xB5), late additions kept at the enum's end so
    // stale objects stay link-compatible through incremental builds
    OP_F32_CONVERT_S_I64, OP_F32_CONVERT_U_I64,
    // W.0.2.3h h4 (the wasi-threads profile): the 0xFE-prefixed
    // atomic family, one WOp carrying the LEB subopcode (imm) and
    // the memarg offset (t1) — the SIMD family's own shape. The
    // seated subops (pinned against wat2wasm --enable-threads):
    //   0x00 memory.atomic.notify   0x01 wait32   0x02 wait64
    //   0x10 i32.atomic.load        0x11 i64.atomic.load
    //   0x17 i32.atomic.store       0x18 i64.atomic.store
    //   0x1E i32.rmw.add            0x1F i64.rmw.add
    //   0x25 i32.rmw.sub            0x26 i64.rmw.sub
    //   0x48 i32.rmw.cmpxchg        0x49 i64.rmw.cmpxchg
    OP_ATOMIC,
    // the f64 unary band's first member: sqrt (0x9F, beside adds
    // 0xA0..0xA3 in the spec but appended here like every late
    // addition — the enum's tail is the append-only seat). The
    // value semantics are IEEE-754's: correctly rounded, NaN for
    // negative operands, -0.0 and +inf preserved.
    OP_F64_SQRT,
    // E2 (the spawn-state law): the bulk-memory pair the threads
    // profile's passive segments ride — 0xFC 0x08 memory.init /
    // 0xFC 0x09 data.drop, the data segment index in imm.
    // OP_DATA_INIT_ALL is the EMIT-SIDE MARKER _start carries on
    // the threads profile: the writer expands it into the
    // per-segment init/drop sequence against the FINAL segment
    // table (the literal pool grows in a late pass — any count
    // snapshotted at emit time would miss segments); it never
    // reaches a binary
    OP_MEMORY_INIT, OP_DATA_DROP, OP_DATA_INIT_ALL,
} WOp;

typedef struct WInstr {
    WOp op;
    u64 imm;          // indices, blocktype bits, const payloads (i32/i64)
    double fimm;      // float consts
    u32 t1, t2;       // resolved targets (loader): BR/BLOCK t1, IF t2
    // br_table targets
    u32 *targets;     // imm = count, targets[count] = default
    ValType bt;       // block type for BLOCK/LOOP/IF (VT_I32 = -1 void? use flag)
    bool bt_void;
    struct WInstr *body;   // unused — flat lists with END markers
} WInstr;

typedef struct WGlobal {
    ValType ty;
    bool mut;
    u64 init;
    double finit;
} WGlobal;

typedef struct WFunc {
    u32 typeidx;
    ValType *locals;      // additional locals beyond params
    WInstr *code;         // flat instruction list, END-terminated
    const char *name;     // debug/export name (arena)
    bool pub_name;        // the symbol policy: a pub top-level fn
    u32 idx;              // func index
} WFunc;

typedef enum { EXP_FUNC, EXP_MEM, EXP_GLOBAL } ExpKind;

typedef struct WExport {
    ExpKind kind;
    const char *name;
    u32 idx;
} WExport;

typedef struct WData {
    u8 *bytes;
    usize len;
    u32 offset;           // active at offset in memory 0
    // E2 (the spawn-state law): the threads profile serializes
    // every segment PASSIVE — a wasi-threads host re-instantiates
    // the module per child over the SHARED memory, and an active
    // segment re-applies at each instantiation, resetting the
    // kernel state words (bump/end/classes/heads) under the
    // parent's live heap — the allocator then hands the post-join
    // allocations addresses INSIDE live blocks (the "unaligned
    // atomic" trap family). Passive segments ride memory.init
    // once, from _start's own prologue (the child's instance
    // never runs _start). The interpreter skips passive segments
    // at instantiation (it never hosts the threads profile; the
    // loader keeps them for validation parity)
    bool passive;
} WData;

typedef struct WElem {
    u32 *func_idxs;       // table entries, in order
} WElem;

typedef struct WImport {
    const char *module, *name;   // "wasi_snapshot_preview1", "fd_write"...
    u32 typeidx;
} WImport;

typedef struct WModule {
    WType *types;
    WImport *imports;
    WFunc *funcs;
    WGlobal *globals;
    WExport *exports;
    WData *data;
    WElem *elems;         // element segments (table of func idxs)
    u32 mem_min;          // pages (64 KiB each)
    // W.0.2.3h h4: the threads profile's memory law — a shared
    // memory (flags 0x03) REQUIRES a max; 0 = absent keeps the
    // historical min-only section (flags 0x00)
    u32 mem_max;
    bool mem_shared;
    const char *name;     // module name for WAT
    // W.R10: --import-memory — the one memory rides the import
    // section (kind 0x02) under import_module (default "env")
    // instead of a defined memory section; --import-module names it
    bool import_memory;
    const char *import_module;
    // The symbol policy (spec §7): cli/app artifacts carry no name
    // section (minified); lib artifacts (main-less entries) keep
    // pub top-level fn names; -g keeps every name.
    bool lib_artifact, debug_names;
} WModule;

WModule *wmod_new(void);

// ---- writer ----------------------------------------------------------------------

typedef struct { u8 *buf; usize len, cap; } WBuf;

void wbuf_u8(WBuf *b, u8 v);
void wbuf_leb(WBuf *b, u64 v);
void wbuf_leb_s(WBuf *b, i64 v);
void wbuf_bytes(WBuf *b, const void *p, usize n);
void wbuf_str(WBuf *b, const char *s);

// Serialize (deterministic order: type, func, memory, global, export,
// code, data). Returns the buffer (arena'd).
WBuf *wasm_write(WModule *m);

// The spec bytes of one opcode (test hook; prefix 0 = single byte).
bool wasm_op_bytes(WOp op, u8 *prefix, u8 *code);

// W.0.2.3h h4: the atomic family's helpers — natural alignment
// (log2 bytes) of one seated subopcode, and the seated set itself
// (the loader and the interpreter refuse anything else loudly).
u8 atomic_natural_align(u64 sub);
bool wasm_atomic_seated(u64 sub);

// The WAT text form (debug dump; --emit-wat).
const char *wasm_wat(WModule *m);

// ---- interpreter -------------------------------------------------------------------

typedef struct {
    u64 *results;        // bit patterns per result (up to 8)
    usize nresults;
    int exit_code;       // proc_exit hit: -1 when not
    bool overflow;       // the call-depth cap tripped
    u64 steps;           // executed instructions (time-cap fuel)
    // W.weak cut 1 — the heap-bump probe: the final value of the
    // kernel state word at K_OFF_BUMP (linear memory 0), read
    // before the instance's memory is freed. Test-protocol seat
    // only (spec §12's // probe: header); 0 when the run never
    // started. Deterministic per program: the allocator hands
    // addresses in order and the free lists pop LIFO.
    u32 heap_bump;
} WRun;

// Load (parse+validate) a binary module. NULL + diagnostic on failure.
WModule *wasm_load(const u8 *bytes, usize len);

// Execute an exported function. Returns false on a runtime trap
// (named diagnostic recorded). `fuel` caps total instructions.
bool wasm_run(WModule *m, const char *export_name, const u64 *args,
              usize nargs, u64 fuel, WRun *out);
// The test runner's isolation: fds 1/2 append to returned buffers
// (caller frees) instead of the process streams; exit -1 -> 0.
// `heap_bump` (nullable) receives the final K_OFF_BUMP state word —
// the §12 // probe: seat; NULL ignores it.
bool wasm_run_capture(WModule *m, const char *export_name, u64 fuel,
                      char **out1, usize *len1,
                      char **out2, usize *len2, int *exit_code,
                      u32 *heap_bump);

#endif // WASM_H
