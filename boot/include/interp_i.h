// interp_i.h — the interpreter's internal seam (session 127):
// the executor state (VStack/Frame/Exe) and the cross-TU contract
// between interp.c (the executor: trap/capture/the step loop)
// and interp_host.c (the WASI surface: the host fns + the
// call_import dispatch).
#ifndef RHO_INTERP_I_H
#define RHO_INTERP_I_H
#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include "wasm.h"

#define MAX_DEPTH 2048

typedef struct {
    u64 *vals;      // value stack base (arena)
    usize top, cap;
} VStack;

typedef struct {
    u32 func;
    WInstr *code;
    usize pc;
    u64 *locals;           // params + locals (from the locals pool)
    usize nlocals;
    usize lpool_mark;      // unwind point for the pool
    // block stack: label per entry — target pc + stack heights.
    // F4b's find: the seat was 64 with NO write guard — 65+
    // nested blocks wrote past the array (silent frame corruption;
    // the select chain at arity >= 65 exposed it deterministically,
    // aborting at exactly 128). 160 covers the chain's own cap
    // (the array law's 128 lanes) plus the enclosing body's own
    // blocks; the push site now guards the cap as a clean trap
    struct { usize pc; usize height; bool is_loop; u32 arity; } labels[160];
    u32 nlabels;
    usize base;            // value-stack height at frame entry
} Frame;

typedef struct {
    WModule *m;
    u8 *mem;
    usize mem_pages;
    u64 *globals;
    u32 *ftable;        // function index table (call_indirect)
    usize nftable;
    u32 nimp;           // cached ALEN(m->imports): both call paths
                        // compare against it on EVERY call, and ALEN
                        // is an out-of-line call (arr_len_, other TU)
    // G1's RC probe: kernel retain/release call counts (printed
    // at run end under RHO_RC_COUNT — the elision classes' own
    // measurement seat)
    u64 rc_retains, rc_releases;
    u8 *lpool;          // locals pool (bump; frames unwind their mark)
    usize ltop, lcap;
    VStack vs;
    Frame frames[MAX_DEPTH];
    u32 nframes;
    u64 fuel;
    bool trapped;
    int exit_code;
    bool exited;
    // W.0.2.3j: the v128 pool — a v128 value rides the u64 value
    // stack as an INDEX into this pair array (one slot per value,
    // every arity walk stays width-1)
    u64 *vpool;
    usize vpool_n, vpool_cap;
} Exe;

void trap(Exe *x, const char *why);
void cap_append(uint64_t fd, const uint8_t *p, size_t len);
bool call_import(Exe *x, u32 imp_idx, usize nargs, u64 *args,
                 u64 *result, bool *has_result);
extern bool cap_on;
extern int g_trace_host;
#endif
