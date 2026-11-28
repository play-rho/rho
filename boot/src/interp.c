// interp.c — the in-process wasm interpreter (B6.1): binary loader,
// validator, flat-frame executor with wasi host calls.
//
// Law: never host-C recursion per frame — the call stack is an array
// of frames in a flat arena; execution is one loop. The call-depth
// cap's trip is the defined `panic: stack overflow`. Instruction
// fuel caps total work (time-capped tests).

#if !defined(__APPLE__)
#define _DEFAULT_SOURCE
#endif
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <inttypes.h>
#include <sys/stat.h>
#include <dirent.h>
#include <poll.h>
#include <string.h>
#include <stdlib.h>
#include "wasm.h"
#include "diag.h"

#include <math.h>
#include "interp_i.h"
#include "kernel.h"   // G1: k_ids — the RC probe's callee ids

// ---- the executor -------------------------------------------------------------------

#define MAX_DEPTH 2048
#define MEM_PAGES_MAX (64 * 1024)  // the wasm32 ceiling (4 GiB)


static double f64_of(u64 v);
static float f32_of(u64 v);
static void push_f64(Exe *x, double d);
static void push_f32(Exe *x, float f);

__attribute__((always_inline)) static inline void push(Exe *x, u64 v) {
    if (x->vs.top == x->vs.cap) {
        // grow in place when top of arena, else reallocate
        usize ncap = x->vs.cap ? x->vs.cap * 2 : 1024;
        x->vs.vals = arena_grow(g_ar, x->vs.vals, x->vs.cap * 8, ncap * 8, 16);
        x->vs.cap = ncap;
    }
    x->vs.vals[x->vs.top++] = v;
}

void trap(Exe *x, const char *why);

static u64 pop(Exe *x) {
    if (x->vs.top == 0) {
        trap(x, "stack underflow");
        return 0;
    }
    return x->vs.vals[--x->vs.top];
}

// the load/store bounds checks park the faulting address here just
// before trapping (diagnostics; one interpreter per process)
static u64 g_oob_addr;
static bool g_oob_hit;

// RHO_TRACE_HOST, read once for both host-call sites (call_import
// sits on EVERY host call — the getenv-was-hot lesson again)
int g_trace_host = -1;

void trap(Exe *x, const char *why) {
    if (!x->trapped) {
        x->trapped = true;
        static int trap_debug = -1;
        if (trap_debug < 0) trap_debug = getenv("RHO_TRAP_DEBUG") ? 1 : 0;
        if (trap_debug && x->nframes > 0) {
            Frame *f = &x->frames[x->nframes - 1];
            diag_err(SPAN_NONE,
                     "wasm trap: %s [fn #%u pc %zu depth %u mem %zu pages]",
                     why, f->func, f->pc, x->nframes, x->mem_pages);
            // diagnostics only: the faulting address when the trap is
            // an OOB access, then the call path that reached it,
            // topmost frame first (fn # -> WFunc.name, in-process
            // modules carry every display name from emit)
            if (g_oob_hit)
                fprintf(stderr, "[oob addr 0x%llx mem end 0x%llx]\n",
                        (unsigned long long)g_oob_addr,
                        (unsigned long long)x->mem_pages * 65536ULL);
            usize nimp = ALEN(x->m->imports);
            u32 show = x->nframes < 24 ? x->nframes : 24;
            for (u32 i = 0; i < show; i++) {
                Frame *fr = &x->frames[x->nframes - 1 - i];
                const char *nm = fr->func >= nimp
                    ? x->m->funcs[fr->func - nimp].name : NULL;
                fprintf(stderr, "  bt[%u] fn #%u pc %zu %s\n",
                        i, fr->func, fr->pc, nm ? nm : "?");
            }
        } else {
            diag_err(SPAN_NONE, "wasm trap: %s", why);
        }
    }
}

// the load/store bounds checks park the faulting address here just
// before trapping (diagnostics; one interpreter per process)
static void trap_oob(Exe *x, u64 a) {
    g_oob_addr = a;
    g_oob_hit = true;
    trap(x, "out of bounds memory access");
}

// capture mode (the test runner): fds 1 and 2 append into growable
// buffers instead of the process streams, so a test's stdout and
// its panic line are compared, never leaked
bool cap_on = false;
static char *cap_buf[2];
static usize cap_len[2], cap_cap[2];

void cap_append(u64 fd, const u8 *p, usize len) {
    if (fd != 1 && fd != 2) return;
    usize i = (usize)fd - 1;
    if (cap_len[i] + len + 1 > cap_cap[i]) {
        cap_cap[i] = (cap_len[i] + len + 1) * 2 + 64;
        cap_buf[i] = realloc(cap_buf[i], cap_cap[i]);
    }
    memcpy(cap_buf[i] + cap_len[i], p, len);
    cap_len[i] += len;
    cap_buf[i][cap_len[i]] = 0;
}

// the defined panic line (spec §3): exactly `panic: <message>` on
// fd 2 — capture-aware so the test runner's goldens see it too
static void panic_line(const char *msg) {
    char line[128];
    int n = snprintf(line, sizeof line, "panic: %s\n", msg);
    if (n < 0) return;
    if (cap_on) cap_append(2, (const u8 *)line, (usize)n);
    else fwrite(line, 1, (usize)n, stderr);
}

static int trace_on = -1;

// the shared branch dispatch: unwind to the label's stack height,
// carry the arity-wide result row, jump. br_table dispatches
// through it WITHOUT touching the decoded instruction cache —
// re-entering the site with a different index must re-select the
// target (the old in-place BR swap froze the first choice)
static bool do_br(Exe *x, u32 depth) {
    Frame *f = &x->frames[x->nframes - 1];
    if (depth >= f->nlabels) return false;   // out of the fn body: return
    usize li = f->nlabels - 1 - depth;
    u32 arity = f->labels[li].arity;
    // the branch's carried values may be an aggregate row of
    // any width (an enum's uniform slot row) — keep is sized
    // to the arity, never capped
    u64 *keep = arity > 8
                ? arena_alloc(g_ar, sizeof(u64) * arity, 8)
                : NULL;
    u64 inline_keep[8];
    if (!keep) keep = inline_keep;
    for (u32 k = 0; k < arity; k++)
        keep[k] = x->vs.vals[x->vs.top - arity + k];
    x->vs.top = f->base + f->labels[li].height;
    for (u32 k = 0; k < arity; k++) push(x, keep[k]);
    f->pc = f->labels[li].pc;
    f->nlabels = li;   // the target re-opens itself (loop instr)
    return true;
}

// ---- W.0.2.3j: the SIMD family ---------------------------------------------------------
//
// A v128 value is an index into Exe's pool (two u64s = 16 bytes,
// little-endian lanes: i32x4 lanes 0..3 live in lo,lo,hi,hi; i64x2
// lane 0 is lo; f32/f64 lanes are their bits).

static void push_v128(Exe *x, u64 lo, u64 hi) {
    if (x->vpool_n == x->vpool_cap) {
        usize ncap = x->vpool_cap ? x->vpool_cap * 2 : 256;
        x->vpool = arena_grow(g_ar, x->vpool, x->vpool_cap * 16,
                              ncap * 16, 16);
        x->vpool_cap = ncap;
    }
    x->vpool[x->vpool_n * 2] = lo;
    x->vpool[x->vpool_n * 2 + 1] = hi;
    push(x, (u64)x->vpool_n);
    x->vpool_n++;
}

static void v128_at(Exe *x, u64 idx, u64 *lo, u64 *hi) {
    *lo = x->vpool[idx * 2];
    *hi = x->vpool[idx * 2 + 1];
}

static u32 lane32(u64 lo, u64 hi, int l) {
    return l < 2 ? (u32)(lo >> (32 * l)) : (u32)(hi >> (32 * (l - 2)));
}

static u64 mk2lane64(u32 a, u32 b) {
    return (u64)a | ((u64)b << 32);
}

static bool step_simd(Exe *x, u64 sub, u32 lane) {
    u64 a, b, alo, ahi, blo, bhi;
    u32 l32[4];
    switch (sub) {
    case 0x11:   // i32x4.splat
        a = pop(x) & 0xFFFFFFFFu;
        push_v128(x, mk2lane64((u32)a, (u32)a), mk2lane64((u32)a, (u32)a));
        return true;
    case 0x12:   // i64x2.splat
        a = pop(x);
        push_v128(x, a, a);
        return true;
    case 0x13: { // f32x4.splat (bits)
        u32 f = (u32)pop(x);
        u64 p = mk2lane64(f, f);
        push_v128(x, p, p);
        return true;
    }
    case 0x14:   // f64x2.splat (bits)
        a = pop(x);
        push_v128(x, a, a);
        return true;
    case 0x1B:   // i32x4.extract_lane
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        push(x, lane32(alo, ahi, (int)lane));
        return true;
    case 0x1D:   // i64x2.extract_lane
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        push(x, lane == 0 ? alo : ahi);
        return true;
    case 0x1F: { // f32x4.extract_lane (bits)
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        push(x, lane32(alo, ahi, (int)lane));
        return true;
    }
    case 0x21:   // f64x2.extract_lane (bits)
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        push(x, lane == 0 ? alo : ahi);
        return true;
    case 0x1C: { // i32x4.replace_lane
        u32 v = (u32)pop(x);
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        l32[0] = lane32(alo, ahi, 0);
        l32[1] = lane32(alo, ahi, 1);
        l32[2] = lane32(alo, ahi, 2);
        l32[3] = lane32(alo, ahi, 3);
        l32[lane] = v;
        push_v128(x, mk2lane64(l32[0], l32[1]), mk2lane64(l32[2], l32[3]));
        return true;
    }
    case 0x1E: { // i64x2.replace_lane
        u64 v = pop(x);
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        if (lane == 0) alo = v; else ahi = v;
        push_v128(x, alo, ahi);
        return true;
    }
    case 0x20: { // f32x4.replace_lane (bits)
        u32 v = (u32)pop(x);
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        l32[0] = lane32(alo, ahi, 0);
        l32[1] = lane32(alo, ahi, 1);
        l32[2] = lane32(alo, ahi, 2);
        l32[3] = lane32(alo, ahi, 3);
        l32[lane] = v;
        push_v128(x, mk2lane64(l32[0], l32[1]), mk2lane64(l32[2], l32[3]));
        return true;
    }
    case 0x22: { // f64x2.replace_lane (bits)
        u64 v = pop(x);
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        if (lane == 0) alo = v; else ahi = v;
        push_v128(x, alo, ahi);
        return true;
    }
    case 0xAE: case 0xB1: case 0xB5:   // i32x4 add/sub/mul
    case 0xCE: case 0xD1: case 0xD5: { // i64x2 add/sub/mul
        bool w64 = sub == 0xCE || sub == 0xD1 || sub == 0xD5;
        b = pop(x);
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        v128_at(x, b, &blo, &bhi);
        if (w64) {
            u64 r0, r1;
            if (sub == 0xCE) { r0 = alo + blo; r1 = ahi + bhi; }
            else if (sub == 0xD1) { r0 = alo - blo; r1 = ahi - bhi; }
            else { r0 = alo * blo; r1 = ahi * bhi; }
            push_v128(x, r0, r1);
        } else {
            u32 p0 = lane32(alo, ahi, 0), p1 = lane32(alo, ahi, 1);
            u32 p2 = lane32(alo, ahi, 2), p3 = lane32(alo, ahi, 3);
            u32 q0 = lane32(blo, bhi, 0), q1 = lane32(blo, bhi, 1);
            u32 q2 = lane32(blo, bhi, 2), q3 = lane32(blo, bhi, 3);
            u32 r0, r1, r2, r3;
            if (sub == 0xAE) {
                r0 = p0 + q0; r1 = p1 + q1; r2 = p2 + q2; r3 = p3 + q3;
            } else if (sub == 0xB1) {
                r0 = p0 - q0; r1 = p1 - q1; r2 = p2 - q2; r3 = p3 - q3;
            } else {
                r0 = p0 * q0; r1 = p1 * q1; r2 = p2 * q2; r3 = p3 * q3;
            }
            push_v128(x, mk2lane64(r0, r1), mk2lane64(r2, r3));
        }
        return true;
    }
    case 0xE4: case 0xE5: case 0xE6: { // f32x4 add/sub/mul
        b = pop(x);
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        v128_at(x, b, &blo, &bhi);
        for (int k = 0; k < 4; k++) {
            u32 p = lane32(alo, ahi, k), q = lane32(blo, bhi, k);
            float fp, fq;
            memcpy(&fp, &p, 4);
            memcpy(&fq, &q, 4);
            float fr = sub == 0xE4 ? fp + fq : sub == 0xE5 ? fp - fq
                                                       : fp * fq;
            memcpy(&l32[k], &fr, 4);
        }
        push_v128(x, mk2lane64(l32[0], l32[1]), mk2lane64(l32[2], l32[3]));
        return true;
    }
    case 0xF0: case 0xF1: case 0xF2: { // f64x2 add/sub/mul
        b = pop(x);
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        v128_at(x, b, &blo, &bhi);
        u64 outs[2];
        u64 al[2] = { alo, ahi }, bl[2] = { blo, bhi };
        for (int k = 0; k < 2; k++) {
            double p, q;
            memcpy(&p, &al[k], 8);
            memcpy(&q, &bl[k], 8);
            double r = sub == 0xF0 ? p + q : sub == 0xF1 ? p - q : p * q;
            memcpy(&outs[k], &r, 8);
        }
        push_v128(x, outs[0], outs[1]);
        return true;
    }
    case 0x4E: case 0x50: case 0x51: { // v128 and/or/xor
        b = pop(x);
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        v128_at(x, b, &blo, &bhi);
        if (sub == 0x4E) push_v128(x, alo & blo, ahi & bhi);
        else if (sub == 0x50) push_v128(x, alo | blo, ahi | bhi);
        else push_v128(x, alo ^ blo, ahi ^ bhi);
        return true;
    }
    default:
        trap(x, "wasm: unhandled SIMD subopcode");
        return false;
    }
}

// PERF I5's op-frequency instrument (the superinstruction row's
// named prerequisite): RHO_OP_PROFILE=1 makes every interpreted
// run dump its opcode histogram to stderr at the run's end. Off by
// default — one predictable increment per dispatch when on, the
// trace_on law's read-once shape for the env. The table resets per
// wasm_run (each run answers its own histogram, so concurrent
// batteries never blend), the rows ride opcode order (the WOp enum
// IS the name map, deterministic by construction), nonzero only.
static long op_prof_on = -1;
static u64 op_prof[(int)OP_DATA_INIT_ALL + 1];

// PERF I5's pair census (the superinstruction row's second
// instrument): RHO_OP_PAIRS=1 counts CONSECUTIVE instruction pairs
// at the fetch — (what executed, what sits at pc next). The single
// histogram smears the wall across ops with no dominant row; the
// fusion candidate is the frequent ADJACENT pair, so the census is
// what picks the fused arms. The peek reads code[pc], which the
// END-terminated flat list makes always valid (worst case the END
// row itself — a pair whose right side is OP_END never matters and
// never dereferences past the array). Same laws as the histogram:
// off by default, one predictable increment per fetch when on,
// reset per wasm_run, nonzero rows only, the python side sorts.
static long op_pairs_on = -1;
static u64 op_pairs[(int)OP_DATA_INIT_ALL + 1][(int)OP_DATA_INIT_ALL + 1];

// PERF P3's call-frequency instrument (the ownership-traffic row's
// per-callee seat): RHO_CALL_PROFILE=1 counts every
// CALL/CALL_INDIRECT by CALLEE function index (imports keep their
// own low indices; the dump's rows correlate with the WAT's fn
// order, imports first). Same laws as the histogram: off by
// default, one predictable increment per call when on, reset per
// wasm_run, nonzero rows only, deterministic by construction.
static int call_prof_on = -1;
static u64 *call_prof = NULL;
static u32 call_prof_n = 0;

// the fusion's negative control: RHO_NO_FUSE=1 walks the unfused
// arms only — the steps read-out becomes the fuel-parity law's own
// A/B instrument (fused steps == unfused steps on the same program,
// the opfreq battery's row; the knob is a test seat, never a
// performance surface — the fused engine IS the engine)
static long fuse_off = -1;
static long steps_out = -1;

// PERF I5's fused pairs (the census's top adjacent pairs, both
// workloads agreeing): the producer's arm peeks code[pc] (the
// END-terminated flat list makes the peek always in-bounds for
// a non-END producer) and, when it holds the measured partner,
// runs the partner's own body VERBATIM — its trace line, its
// fuel burn (the fuel parity law: two ops, two burns), its
// profile row (the histogram stays comparable) — on ONE
// dispatch cycle. Branching into the partner stays correct by
// construction: a jump target executes the partner label
// standalone, the fusion only shortens the fall-through path.
#define FUSED_STEP(OPK) do { \
    f->pc++; \
    if (--x->fuel == 0) { \
        trap(x, "instruction budget exhausted"); \
        return false; \
    } \
    if (op_prof_on > 0) op_prof[(OPK)]++; \
} while (0)
#define FUSED_HEAD_LINE(OPK, NXP) do { \
    if (trace_on > 0) \
        fprintf(stderr, "[w] fn=%u pc=%zu op=%d imm=%" PRIu64 " top=%zu labels=%u\n", \
                f->func, f->pc - 1, (int)(OPK), (u64)(NXP)->imm, \
                x->vs.top, f->nlabels); \
} while (0)
#define FUSED_HEAD_LINE_T(OPK, NXP, TOPV) do { \
    if (trace_on > 0) \
        fprintf(stderr, "[w] fn=%u pc=%zu op=%d imm=%" PRIu64 " top=%zu labels=%u\n", \
                f->func, f->pc - 1, (int)(OPK), (u64)(NXP)->imm, \
                (TOPV), f->nlabels); \
} while (0)

// the cmp->if arm (the census's next tier: json's i32_lt_u->if
// 2.5%, nbody's i32_ge_u->if 5.0%): the comparison's boolean
// never materializes -- the IF's label machinery runs on the
// computed condition, one dispatch cycle for the pair. The
// trace's top field reads the value the unfused pair would
// print (the boolean's own push, +1); the height reads the
// post-pop top both ways.
#define CMP_FUSE_IF(COND_EXPR) do { \
    b = pop(x); a = pop(x); \
    u64 cond_ = (COND_EXPR) ? 1 : 0; \
    WInstr *nx = &f->code[f->pc]; \
    if (!fuse_off && nx->op == OP_IF) { \
        FUSED_STEP(OP_IF); \
        FUSED_HEAD_LINE_T(OP_IF, nx, x->vs.top + 1); \
        u32 arity_ = nx->bt_void ? 0 : 1; \
        if (f->nlabels >= 160) { \
            trap(x, "control nesting exceeds the frame label cap " \
                    "(160; the select-chain desugar at the array " \
                    "law's 128-lane cap fits, deeper nests refuse)"); \
            return false; \
        } \
        f->labels[f->nlabels].pc = nx->t1; \
        f->labels[f->nlabels].height = x->vs.top - f->base; \
        f->labels[f->nlabels].is_loop = false; \
        f->labels[f->nlabels].arity = arity_; \
        f->nlabels++; \
        if (!cond_) f->pc = nx->t2; \
        goto next_instr; \
    } \
    push(x, cond_); \
    goto next_instr; \
} while (0)

static bool step(Exe *x) {
    static void *const dispatch[] = {
    [OP_UNREACHABLE] = &&L_OP_UNREACHABLE,
    [OP_NOP] = &&L_OP_NOP,
    [OP_BLOCK] = &&L_OP_BLOCK,
    [OP_LOOP] = &&L_OP_LOOP,
    [OP_IF] = &&L_OP_IF,
    [OP_ELSE] = &&L_OP_ELSE,
    [OP_END] = &&L_OP_END,
    [OP_BR] = &&L_OP_BR,
    [OP_BR_IF] = &&L_OP_BR_IF,
    [OP_BR_TABLE] = &&L_OP_BR_TABLE,
    [OP_RETURN] = &&L_OP_RETURN,
    [OP_CALL] = &&L_OP_CALL,
    [OP_CALL_INDIRECT] = &&L_OP_CALL_INDIRECT,
    [OP_DROP] = &&L_OP_DROP,
    [OP_SELECT] = &&L_OP_SELECT,
    [OP_LOCAL_GET] = &&L_OP_LOCAL_GET,
    [OP_LOCAL_SET] = &&L_OP_LOCAL_SET,
    [OP_LOCAL_TEE] = &&L_OP_LOCAL_TEE,
    [OP_GLOBAL_GET] = &&L_OP_GLOBAL_GET,
    [OP_GLOBAL_SET] = &&L_OP_GLOBAL_SET,
    [OP_I32_CONST] = &&L_OP_I32_CONST,
    [OP_I64_CONST] = &&L_OP_I64_CONST,
    [OP_F32_CONST] = &&L_OP_F32_CONST,
    [OP_F64_CONST] = &&L_OP_F64_CONST,
    [OP_I32_LOAD8_U] = &&L_OP_I32_LOAD8_U,
    [OP_I32_LOAD8_S] = &&L_BAD,
    [OP_I32_LOAD16_S] = &&L_OP_I32_LOAD16_S,
    [OP_I32_LOAD16_U] = &&L_OP_I32_LOAD16_U,
    [OP_I32_LOAD] = &&L_OP_I32_LOAD,
    [OP_I64_LOAD] = &&L_OP_I64_LOAD,
    [OP_F32_LOAD] = &&L_OP_F32_LOAD,
    [OP_F64_LOAD] = &&L_OP_F64_LOAD,
    [OP_I32_STORE8] = &&L_OP_I32_STORE8,
    [OP_I32_STORE16] = &&L_OP_I32_STORE16,
    [OP_I32_STORE] = &&L_OP_I32_STORE,
    [OP_I64_STORE] = &&L_OP_I64_STORE,
    [OP_F32_STORE] = &&L_OP_F32_STORE,
    [OP_F64_STORE] = &&L_OP_F64_STORE,
    [OP_MEMORY_SIZE] = &&L_OP_MEMORY_SIZE,
    [OP_MEMORY_GROW] = &&L_OP_MEMORY_GROW,
    // E2 (the spawn-state law): the passive-segment pair — the
    // in-process runner hosts the concurrent corpus (the folding
    // interpreter), so _start's init prologue executes here too
    [OP_MEMORY_INIT] = &&L_OP_MEMORY_INIT,
    [OP_DATA_DROP] = &&L_OP_DATA_DROP,
    [OP_I32_EQZ] = &&L_OP_I32_EQZ,
    [OP_I32_EQ] = &&L_OP_I32_EQ,
    [OP_I32_NE] = &&L_OP_I32_NE,
    [OP_I32_LT_S] = &&L_OP_I32_LT_S,
    [OP_I32_LT_U] = &&L_OP_I32_LT_U,
    [OP_I32_GT_S] = &&L_OP_I32_GT_S,
    [OP_I32_GT_U] = &&L_OP_I32_GT_U,
    [OP_I32_LE_S] = &&L_OP_I32_LE_S,
    [OP_I32_LE_U] = &&L_OP_I32_LE_U,
    [OP_I32_GE_S] = &&L_OP_I32_GE_S,
    [OP_I32_GE_U] = &&L_OP_I32_GE_U,
    [OP_I32_DIV_U] = &&L_OP_I32_DIV_U,
    [OP_I32_REM_U] = &&L_OP_I32_REM_U,
    [OP_I64_EQZ] = &&L_OP_I64_EQZ,
    [OP_I64_EQ] = &&L_OP_I64_EQ,
    [OP_I64_NE] = &&L_OP_I64_NE,
    [OP_I64_LT_S] = &&L_OP_I64_LT_S,
    [OP_I64_LT_U] = &&L_OP_I64_LT_U,
    [OP_I64_GT_S] = &&L_OP_I64_GT_S,
    [OP_I64_GT_U] = &&L_OP_I64_GT_U,
    [OP_I64_LE_S] = &&L_OP_I64_LE_S,
    [OP_I64_LE_U] = &&L_OP_I64_LE_U,
    [OP_I64_GE_S] = &&L_OP_I64_GE_S,
    [OP_I64_GE_U] = &&L_OP_I64_GE_U,
    [OP_I64_DIV_U] = &&L_OP_I64_DIV_U,
    [OP_I64_REM_U] = &&L_OP_I64_REM_U,
    [OP_F32_EQ] = &&L_OP_F32_EQ,
    [OP_F32_NE] = &&L_OP_F32_NE,
    [OP_F32_LT] = &&L_OP_F32_LT,
    [OP_F32_GT] = &&L_OP_F32_GT,
    [OP_F32_LE] = &&L_OP_F32_LE,
    [OP_F32_GE] = &&L_OP_F32_GE,
    [OP_F64_EQ] = &&L_OP_F64_EQ,
    [OP_F64_NE] = &&L_OP_F64_NE,
    [OP_F64_LT] = &&L_OP_F64_LT,
    [OP_F64_GT] = &&L_OP_F64_GT,
    [OP_F64_LE] = &&L_OP_F64_LE,
    [OP_F64_GE] = &&L_OP_F64_GE,
    [OP_I32_ADD] = &&L_OP_I32_ADD,
    [OP_I32_SUB] = &&L_OP_I32_SUB,
    [OP_I32_MUL] = &&L_OP_I32_MUL,
    [OP_I32_DIV_S] = &&L_OP_I32_DIV_S,
    [OP_I32_REM_S] = &&L_OP_I32_REM_S,
    [OP_I32_AND] = &&L_OP_I32_AND,
    [OP_I32_OR] = &&L_OP_I32_OR,
    [OP_I32_XOR] = &&L_OP_I32_XOR,
    [OP_I32_SHL] = &&L_OP_I32_SHL,
    [OP_I32_SHR_S] = &&L_OP_I32_SHR_S,
    [OP_I32_SHR_U] = &&L_OP_I32_SHR_U,
    [OP_I64_ADD] = &&L_OP_I64_ADD,
    [OP_I64_SUB] = &&L_OP_I64_SUB,
    [OP_I64_MUL] = &&L_OP_I64_MUL,
    [OP_I64_DIV_S] = &&L_OP_I64_DIV_S,
    [OP_I64_REM_S] = &&L_OP_I64_REM_S,
    [OP_I64_AND] = &&L_OP_I64_AND,
    [OP_I64_OR] = &&L_OP_I64_OR,
    [OP_I64_XOR] = &&L_OP_I64_XOR,
    [OP_I64_SHL] = &&L_OP_I64_SHL,
    [OP_I64_SHR_S] = &&L_OP_I64_SHR_S,
    [OP_I64_SHR_U] = &&L_OP_I64_SHR_U,
    [OP_F32_ADD] = &&L_OP_F32_ADD,
    [OP_F32_SUB] = &&L_OP_F32_SUB,
    [OP_F32_MUL] = &&L_OP_F32_MUL,
    [OP_F32_DIV] = &&L_OP_F32_DIV,
    [OP_F64_ADD] = &&L_OP_F64_ADD,
    [OP_F64_SUB] = &&L_OP_F64_SUB,
    [OP_F64_MUL] = &&L_OP_F64_MUL,
    [OP_F64_DIV] = &&L_OP_F64_DIV,
    [OP_F64_SQRT] = &&L_OP_F64_SQRT,
    [OP_F32_CONVERT_S_I32] = &&L_OP_F32_CONVERT_S_I32,
    [OP_F64_CONVERT_S_I32] = &&L_OP_F64_CONVERT_S_I32,
    [OP_F64_CONVERT_S_I64] = &&L_OP_F64_CONVERT_S_I64,
    [OP_F32_CONVERT_U_I32] = &&L_OP_F32_CONVERT_U_I32,
    [OP_F64_CONVERT_U_I32] = &&L_OP_F64_CONVERT_U_I32,
    [OP_F64_CONVERT_U_I64] = &&L_OP_F64_CONVERT_U_I64,
    [OP_I32_TRUNC_SAT_F32] = &&L_OP_I32_TRUNC_SAT_F32,
    [OP_I32_TRUNC_SAT_F64] = &&L_OP_I32_TRUNC_SAT_F64,
    [OP_I64_TRUNC_SAT_F32] = &&L_OP_I64_TRUNC_SAT_F32,
    [OP_I64_TRUNC_SAT_F64] = &&L_OP_I64_TRUNC_SAT_F64,
    [OP_F32_DEMOTE_F64] = &&L_OP_F32_DEMOTE_F64,
    [OP_F64_PROMOTE_F32] = &&L_OP_F64_PROMOTE_F32,
    [OP_I32_WRAP_I64] = &&L_OP_I32_WRAP_I64,
    [OP_I64_EXTEND_I32_S] = &&L_OP_I64_EXTEND_I32_S,
    [OP_I64_EXTEND_I32_U] = &&L_OP_I64_EXTEND_I32_U,
    [OP_I32_REINTERPRET_F32] = &&L_OP_I32_REINTERPRET_F32,
    [OP_I64_REINTERPRET_F64] = &&L_OP_I64_REINTERPRET_F64,
    [OP_F32_REINTERPRET_I32] = &&L_OP_F32_REINTERPRET_I32,
    [OP_F64_REINTERPRET_I64] = &&L_OP_F64_REINTERPRET_I64,
    [OP_SIMD] = &&L_OP_SIMD,
    [OP_SIMD_V128_LOAD] = &&L_OP_SIMD_V128_LOAD,
    [OP_SIMD_V128_STORE] = &&L_OP_SIMD_V128_STORE,
    [OP_F32_CONVERT_S_I64] = &&L_OP_F32_CONVERT_S_I64,
    [OP_F32_CONVERT_U_I64] = &&L_OP_F32_CONVERT_U_I64,
    [OP_ATOMIC] = &&L_OP_ATOMIC,
    };
next_instr: ;
    Frame *f = &x->frames[x->nframes - 1];
    WInstr *in = &f->code[f->pc++];
    if (trace_on < 0) trace_on = getenv("RHO_TRACE_WASM") ? 1 : 0;
    if (trace_on && x->vs.top < 900)
        fprintf(stderr, "[w] fn=%u pc=%zu op=%d imm=%" PRIu64 " top=%zu labels=%u\n",
                f->func, f->pc - 1, (int)in->op,
                (u64)in->imm, x->vs.top, f->nlabels);
    if (--x->fuel == 0) {
        trap(x, "instruction budget exhausted");
        return false;
    }
    u64 a, b;
    if (op_prof_on > 0) op_prof[in->op]++;
    // the peek must not fire on END: fetching END already advanced
    // pc past the terminator, and END-terminated means code[pc] is
    // one past the array there — the pair's right side after an END
    // is never a dynamic adjacency anyway
    if (op_pairs_on > 0 && in->op != OP_END)
        op_pairs[in->op][f->code[f->pc].op]++;
    goto *dispatch[in->op];
    L_OP_UNREACHABLE:
        trap(x, "unreachable executed");
        return false;
    L_OP_NOP:
        goto next_instr;
    L_OP_BLOCK: L_OP_LOOP: {
        u32 arity = in->bt_void ? 0 : 1;
        if (f->nlabels >= 160) {
            trap(x, "control nesting exceeds the frame label cap "
                    "(160; the select-chain desugar at the array "
                    "law's 128-lane cap fits, deeper nests refuse)");
            return false;
        }
        f->labels[f->nlabels].pc = in->t1;   // branch target (loop: itself)
        f->labels[f->nlabels].height = x->vs.top - f->base;
        f->labels[f->nlabels].is_loop = in->op == OP_LOOP;
        f->labels[f->nlabels].arity = arity;
        f->nlabels++;
        goto next_instr;
    }
    L_OP_IF: {
        u64 cond = pop(x);
        u32 arity = in->bt_void ? 0 : 1;
        // both arms share the after-END branch target; the false arm
        // jumps to t2 (else body or after END) and opens the label too
        // (the block site's own cap guard — F4b's find: this second
        // push site had none and the select chain at arity 128
        // smashed the frame past labels[])
        if (f->nlabels >= 160) {
            trap(x, "control nesting exceeds the frame label cap "
                    "(160; the select-chain desugar at the array "
                    "law's 128-lane cap fits, deeper nests refuse)");
            return false;
        }
        f->labels[f->nlabels].pc = in->t1;
        f->labels[f->nlabels].height = x->vs.top - f->base;
        f->labels[f->nlabels].is_loop = false;
        f->labels[f->nlabels].arity = arity;
        f->nlabels++;
        if (!cond) f->pc = in->t2;
        // the taken arm's first local rides the same dispatch (the
        // census's json lane: if->local_get 4.2%); the false arm
        // jumped, its first op dispatches normally. The label's
        // height was recorded BEFORE this push — exactly where the
        // unfused then-arm's own first op would have pushed
        goto next_instr;
    }
    L_OP_ELSE:
        // the then-arm completed: leave the block (past END)
        if (f->nlabels) f->nlabels--;
        f->pc = in->t1;
        goto next_instr;
    L_OP_END:
        // the function body is an implicit block: the END that finds
        // no open label completes the function
        if (f->nlabels == 0) return false;
        f->nlabels--;
        goto next_instr;
    L_OP_BR: L_OP_BR_IF: {
        if (in->op == OP_BR_IF) {
            u64 cond = pop(x);
            if (!cond) goto next_instr;
        }
        if (in->t1 == UINT32_MAX) return false;   // branch = return
        return do_br(x, (u32)in->imm);
    }
    L_OP_RETURN:
        return false;
    L_OP_CALL: {
        u32 target = (u32)in->imm;
        // G1's RC probe: the kernel's retain/release seats counted
        // per run (one compare on the cold-idle path; the print
        // rides the exit when RHO_RC_COUNT is set)
        if (target == k_ids.release) x->rc_releases++;
        else if (target == k_ids.retain) x->rc_retains++;
        if (call_prof_on && target < call_prof_n) call_prof[target]++;
        u32 nimp = x->nimp;   // cached at Exe init (was ALEN per call)
        if (target < nimp) {
            WType *t = &x->m->types[x->m->imports[target].typeidx];
            usize np = ALEN(t->params);
            // sized for the widest import signature (preview1
            // path_open carries nine lanes)
            u64 args[16];
            for (usize k = 0; k < np && k < 16; k++)
                args[np - 1 - k] = pop(x);
            u64 result = 0;
            bool has_result = false;
            if (!call_import(x, target, np, args, &result, &has_result))
                return false;
            if (x->exited) return false;
            if (has_result) push(x, result);
            goto next_instr;
        }
        WFunc *fn = &x->m->funcs[target - nimp];
        WType *t = &x->m->types[fn->typeidx];
        usize np = ALEN(t->params);
        if (x->nframes >= MAX_DEPTH) {
            x->trapped = true;
            x->exited = true;
            x->exit_code = 101;   // panic: stack overflow
            panic_line("stack overflow");
            return false;
        }
        Frame *nf = &x->frames[x->nframes];
        // no whole-Frame memset (~1.6KB incl. labels[64]): every
        // field but nlabels is explicitly assigned below, and the
        // labels law makes zeroing labels[] redundant — a slot is
        // written in full before nlabels++ makes it visible, and
        // do_br reads only slots < nlabels (the dispatch head reads
        // code[pc], so pc must be assigned — the direct path always
        // did)
        nf->nlabels = 0;
        nf->func = target;
        nf->code = fn->code;
        nf->pc = 0;
        nf->nlocals = np + ALEN(fn->locals);
        nf->lpool_mark = x->ltop;
        nf->locals = (u64 *)(x->lpool + x->ltop);
        x->ltop += (nf->nlocals + 1) * 8;
        if (x->ltop > x->lcap) { trap(x, "locals pool exhausted"); return false; }
        // defect 107: wasm locals start at ZERO — the lpool is
        // recycled stack, and a stale non-param local (an emitter
        // walker's un-initialized loop counter) reads garbage that
        // skips the whole loop (the emitted code was always right;
        // wasmtime agreed)
        for (usize k = np; k < nf->nlocals; k++) nf->locals[k] = 0;
        for (usize k = 0; k < np; k++)
            nf->locals[k] = x->vs.vals[x->vs.top - np + k];
        x->vs.top -= np;
        nf->base = x->vs.top;
        x->nframes++;
        goto next_instr;
    }
    L_OP_CALL_INDIRECT: {
        u64 ti = pop(x);
        if (ti >= x->nftable) {
            trap(x, "undefined table element");
            return false;
        }
        u32 target = x->ftable[ti];
        if (call_prof_on && target < call_prof_n) call_prof[target]++;
        u32 nimp2 = x->nimp;   // cached at Exe init (was ALEN per call)
        if (target < nimp2 || target - nimp2 >= ALEN(x->m->funcs)) {
            trap(x, "table element is not a module function");
            return false;
        }
        WFunc *fn = &x->m->funcs[target - nimp2];
        WType *t = &x->m->types[fn->typeidx];
        usize np = ALEN(t->params);
        if (x->nframes >= MAX_DEPTH) {
            x->trapped = true;
            x->exited = true;
            x->exit_code = 101;
            panic_line("stack overflow");
            return false;
        }
        Frame *nf = &x->frames[x->nframes];
        // same no-memset law as the direct path; NOTE nf->pc is NOT
        // among the assignments below — the old memset was its only
        // zeroing, and the dispatch head (f->code[f->pc++]) reads pc
        // before anything writes it, so the zero must be explicit here
        nf->nlabels = 0;
        nf->pc = 0;
        nf->func = target;
        nf->code = fn->code;
        nf->nlocals = np + ALEN(fn->locals);
        nf->lpool_mark = x->ltop;
        nf->locals = (u64 *)(x->lpool + x->ltop);
        x->ltop += (nf->nlocals + 1) * 8;
        if (x->ltop > x->lcap) { trap(x, "locals pool exhausted"); return false; }
        // defect 107: same zero-law on the indirect path (the
        // kernel's walker dispatch lands here)
        for (usize k = np; k < nf->nlocals; k++) nf->locals[k] = 0;
        for (usize k = 0; k < np; k++)
            nf->locals[k] = x->vs.vals[x->vs.top - np + k];
        x->vs.top -= np;
        nf->base = x->vs.top;
        x->nframes++;
        goto next_instr;
    }
    L_OP_DROP:
        pop(x);
        goto next_instr;
    L_OP_SELECT: {
        u64 cond = pop(x);
        u64 b2 = pop(x);
        u64 a2 = pop(x);
        push(x, cond ? a2 : b2);
        goto next_instr;
    }
    L_OP_LOCAL_GET: {
        u64 v = f->locals[in->imm];
        if (trace_on > 0)
            fprintf(stderr, "[lget] fn=%u idx=%" PRIu64 " =%" PRIu64 "\n", f->func,
                    (u64)in->imm, v);
        {
            // CUT 4 NOTE: the local_get->f64_mul arm flew here and
            // was RETIRED the same session — its peek sat on EVERY
            // local_get (json's #1 op, 29% of dispatches) while the
            // fusion only pays on the f64 lane, and the measured
            // json wall answered ~+2% with it (five-run A/B: cut 3
            // median 3602 trimmed vs 3674 with the arm). The pair
            // share names where the win lives, but the peek's cost
            // sits on every non-firing site — the arm must own its
            // peek on the lane that benefits, which is why the
            // f64_load->local_get arm below survives: its peek
            // rides the f64 loads, the same lane the fusion pays
        }
        {
            // CUT 5 NOTE: the 2026-11-27 re-census's top remaining
            // pairs — local_tee->local_set (json 5.7% / nbody 10.7%),
            // local_set->local_set (6.7% / 8.9%), local_set->const
            // (11.4% / 3.4%), i64_const->i32-binop (6.2% / 14.6%) —
            // flew all four arms and RETIRED the same session: the
            // peek lanes pass the first test (they were already
            // landed producers), but the measured walls say no. Five
            // interleaved rounds against the unfused build: the full
            // set answers json median 3568 vs 3545 (+0.6%), the
            // const-family alone 3551 vs 3531 (+0.6%), the
            // local-family alone 3526 vs 3518 (+0.2%) — every variant
            // leaning the wrong way; nbody unresolved under the
            // evening's load (WindowServer spikes to 2x). The arms DO
            // eliminate dispatch work — a probe fixture whose loop is
            // 26% target pairs answers fused 262ms vs RHO_NO_FUSE
            // 281ms (-7.1%) — but that win is pure dispatch
            // scaffolding on bodies too cheap to matter; the real
            // benches' walls are op bodies, and there the peek's tax
            // on local_set (~28% of json's dispatches) and i64_const
            // cancels the saved fetches. Third clause of the law: a
            // probe fixture's win is necessary, never sufficient —
            // the arm must move the evidence benches, and a synthetic
            // scaffolding-density win does not transfer. The census's
            // remaining top rows are control-flow-shaped (div->else,
            // br_if->br, call->br); whoever re-proposes starts from
            // this measurement, not the pair shares
        }
        push(x, v);
        WInstr *nx = &f->code[f->pc];
        if (!fuse_off && nx->op == OP_LOCAL_GET) {
            u64 v2 = f->locals[nx->imm];
            FUSED_STEP(OP_LOCAL_GET);
            FUSED_HEAD_LINE(OP_LOCAL_GET, nx);
            if (trace_on > 0)
                fprintf(stderr, "[lget] fn=%u idx=%" PRIu64 " =%" PRIu64 "\n",
                        f->func, (u64)nx->imm, v2);
            push(x, v2);
            goto next_instr;
        }
        if (!fuse_off && nx->op == OP_I32_CONST) {
            u64 c = nx->imm;
            FUSED_STEP(OP_I32_CONST);
            FUSED_HEAD_LINE(OP_I32_CONST, nx);
            push(x, c);
            goto next_instr;
        }
        goto next_instr;
    }
    L_OP_LOCAL_SET: {
        u64 v = pop(x);
        f->locals[in->imm] = v;
        if (trace_on > 0)
            fprintf(stderr, "[lset] fn=%u idx=%" PRIu64 " =%" PRIu64 "\n", f->func,
                    (u64)in->imm, v);
        WInstr *nx = &f->code[f->pc];
        if (!fuse_off && nx->op == OP_LOCAL_GET) {
            u64 v2 = f->locals[nx->imm];
            FUSED_STEP(OP_LOCAL_GET);
            FUSED_HEAD_LINE(OP_LOCAL_GET, nx);
            if (trace_on > 0)
                fprintf(stderr, "[lget] fn=%u idx=%" PRIu64 " =%" PRIu64 "\n",
                        f->func, (u64)nx->imm, v2);
            push(x, v2);
            goto next_instr;
        }
        goto next_instr;
    }
    L_OP_LOCAL_TEE:
        f->locals[in->imm] = x->vs.vals[x->vs.top - 1];
        goto next_instr;
    L_OP_GLOBAL_GET:
        push(x, x->globals[in->imm]);
        goto next_instr;
    L_OP_GLOBAL_SET:
        x->globals[in->imm] = pop(x);
        goto next_instr;
    L_OP_I32_CONST: {
        // the const's own push stays: the fused arm pops in the
        // add/sub's own order (b = the const, a = the operand under
        // it), so the wrap semantics are the label's own, and the
        // trace's top field reads exactly the unfused moment
        push(x, in->imm);
        WInstr *nx = &f->code[f->pc];
        if (!fuse_off && (nx->op == OP_I32_ADD || nx->op == OP_I32_SUB)) {
            FUSED_STEP(nx->op);
            FUSED_HEAD_LINE(nx->op, nx);
            u64 operand = pop(x);
            u64 first = pop(x);
            u32 r = nx->op == OP_I32_ADD
                        ? (u32)(first + operand)
                        : (u32)(first - operand);
            push(x, r);
            goto next_instr;
        }
        goto next_instr;
    }
    L_OP_I64_CONST: push(x, in->imm); goto next_instr;
    L_OP_F32_CONST: {
        float fl = (float)in->fimm;
        u32 bits;
        memcpy(&bits, &fl, 4);
        push(x, bits);
        goto next_instr;
    }
    L_OP_F64_CONST: {
        u64 bits;
        memcpy(&bits, &in->fimm, 8);
        push(x, bits);
        goto next_instr;
    }
    L_OP_SIMD_V128_LOAD: {
        u64 addr = pop(x);
        if (addr + 16 > x->mem_pages * 65536ULL) { trap_oob(x, addr); return false; }
        u64 lo = 0, hi = 0;
        for (int k = 0; k < 8; k++) lo |= (u64)x->mem[addr + k] << (8 * k);
        for (int k = 0; k < 8; k++) hi |= (u64)x->mem[addr + 8 + k] << (8 * k);
        push_v128(x, lo, hi);
        goto next_instr;
    }
    L_OP_SIMD_V128_STORE: {
        u64 vi = pop(x);
        u64 addr = pop(x);
        if (addr + 16 > x->mem_pages * 65536ULL) { trap_oob(x, addr); return false; }
        u64 lo = x->vpool[vi * 2], hi = x->vpool[vi * 2 + 1];
        for (int k = 0; k < 8; k++) x->mem[addr + k] = (u8)(lo >> (8 * k));
        for (int k = 0; k < 8; k++) x->mem[addr + 8 + k] = (u8)(hi >> (8 * k));
        goto next_instr;
    }
    L_OP_SIMD:
        { if (step_simd(x, in->imm, in->t1)) goto next_instr; return false; }
    L_OP_I32_LOAD8_U: {
        a = pop(x);
        if (a >= x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        push(x, x->mem[a]);
        goto next_instr;
    }
    L_OP_I32_LOAD16_S: {
        a = pop(x);
        if (a + 2 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        u16 v;
        memcpy(&v, x->mem + a, 2);
        push(x, (u64)(i64)(i16)v);
        goto next_instr;
    }
    L_OP_I32_LOAD16_U: {
        a = pop(x);
        if (a + 2 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        u16 v;
        memcpy(&v, x->mem + a, 2);
        push(x, v);
        goto next_instr;
    }
    L_OP_I32_LOAD: {
        a = pop(x);
        if (a + 4 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        u32 v = 0;
        for (int k = 0; k < 4; k++) v |= (u32)x->mem[a + k] << (8 * k);
        push(x, v);
        goto next_instr;
    }
    L_OP_I64_LOAD: {
        a = pop(x);
        if (a + 8 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        u64 v = 0;
        for (int k = 0; k < 8; k++) v |= (u64)x->mem[a + k] << (8 * k);
        push(x, v);
        goto next_instr;
    }
    L_OP_F32_LOAD: {
        a = pop(x);
        if (a + 4 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        u32 v = 0;
        for (int k = 0; k < 4; k++) v |= (u32)x->mem[a + k] << (8 * k);
        push(x, v);
        goto next_instr;
    }
    L_OP_F64_LOAD: {
        a = pop(x);
        if (a + 8 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        u64 v = 0;
        for (int k = 0; k < 8; k++) v |= (u64)x->mem[a + k] << (8 * k);
        push(x, v);
        {
            // the census's nbody lane (f64_load->local_get 2.3%):
            // the loaded bits stay, the next local rides the same
            // dispatch — the fuse fires only after a whole load
            WInstr *nx = &f->code[f->pc];
            if (!fuse_off && nx->op == OP_LOCAL_GET) {
                u64 v2 = f->locals[nx->imm];
                FUSED_STEP(OP_LOCAL_GET);
                FUSED_HEAD_LINE(OP_LOCAL_GET, nx);
                if (trace_on > 0)
                    fprintf(stderr,
                            "[lget] fn=%u idx=%" PRIu64 " =%" PRIu64 "\n",
                            f->func, (u64)nx->imm, v2);
                push(x, v2);
                goto next_instr;
            }
        }
        goto next_instr;
    }
    L_OP_I32_STORE8: {
        u64 v = pop(x) & 0xFF;
        a = pop(x);
        if (a >= x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        x->mem[a] = (u8)v;
        goto next_instr;
    }
    L_OP_I32_STORE16: {
        u64 v = pop(x) & 0xFFFF;
        a = pop(x);
        if (a + 2 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        memcpy(x->mem + a, &v, 2);
        goto next_instr;
    }
    L_OP_I32_STORE: {
        u64 v = pop(x) & 0xFFFFFFFF;
        a = pop(x);
        if (a + 4 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        memcpy(x->mem + a, &v, 4);
        // CUT 5 NOTE: the store->local_get arm flew here and was
        // RETIRED the same session — the pair passes the boundary
        // law's first clause (it fires on ~99% of i32 stores, the
        // peek sits on a ~3%-of-dispatches op) but fails the
        // measured test: the pair's SHARE caps the win (3.2% of
        // pairs ≈ under 1% of the wall), and the five-run json
        // batch with the arm answered inside the noise band
        // (~3620-3766 vs cut 4's 3607 median). An arm whose true
        // win is unmeasurable buys complexity for nothing — the
        // same standard that retired if->local_get and
        // local_get->f64_mul, now with its second clause: pass the
        // boundary test AND measure above the band, or retire
        goto next_instr;
    }
    L_OP_F32_STORE: {
        u64 v = pop(x);
        a = pop(x);
        if (a + 4 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        memcpy(x->mem + a, &v, 4);
        goto next_instr;
    }
    L_OP_I64_STORE: L_OP_F64_STORE: {
        u64 v = pop(x);
        a = pop(x);
        if (a + 8 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        memcpy(x->mem + a, &v, 8);
        goto next_instr;
    }
    L_OP_ATOMIC: {
        // W.0.2.3h h4: the atomic family, single-threaded fold.
        // loads/stores/rmw are their plain twins (no other thread
        // exists, so sequential consistency is trivial); notify
        // wakes NOTHING (0 — no waiters can exist); wait compares
        // the cell against the expected value and answers 1
        // (not-equal) or 2 (timed-out) — a matching wait would
        // deadlock forever, and the deterministic fold is the
        // immediate timeout: no wall clock, no sleeping (the
        // clock/random shims' own law — the answer IS the contract)
        u64 sub = in->imm;
        a = in->t1 == 0xFFFFFFFFu ? 0 : in->t1;   // memarg offset
        switch (sub) {
        case 0x00: {   // memory.atomic.notify: addr, count
            pop(x);   // count (no waiters exist single-threaded)
            a += pop(x);
            if (a >= x->mem_pages * 65536ULL) {
                trap_oob(x, a); return false;
            }
            push(x, 0);
            goto next_instr;
        }
        case 0x01: {   // wait32: addr, expected(i32), timeout(i64)
            u64 timeout = pop(x);
            (void)timeout;
            u32 expected = (u32)pop(x);
            a += pop(x);
            if (a + 4 > x->mem_pages * 65536ULL) {
                trap_oob(x, a); return false;
            }
            u32 v = 0;
            for (int k = 0; k < 4; k++)
                v |= (u32)x->mem[a + k] << (8 * k);
            push(x, v != expected ? 1 : 2);
            goto next_instr;
        }
        case 0x02: {   // wait64: addr, expected(i64), timeout(i64)
            u64 timeout = pop(x);
            (void)timeout;
            u64 expected = pop(x);
            a += pop(x);
            if (a + 8 > x->mem_pages * 65536ULL) {
                trap_oob(x, a); return false;
            }
            u64 v = 0;
            for (int k = 0; k < 8; k++)
                v |= (u64)x->mem[a + k] << (8 * k);
            push(x, v != expected ? 1 : 2);
            goto next_instr;
        }
        case 0x10: case 0x11: {   // atomic loads
            a += pop(x);
            usize w = sub == 0x11 ? 8 : 4;
            if (a + w > x->mem_pages * 65536ULL) {
                trap_oob(x, a); return false;
            }
            u64 v = 0;
            for (usize k = 0; k < w; k++)
                v |= (u64)x->mem[a + k] << (8 * k);
            push(x, v);
            goto next_instr;
        }
        case 0x17: case 0x18: {   // atomic stores
            u64 v = pop(x);
            a += pop(x);
            usize w = sub == 0x18 ? 8 : 4;
            if (a + w > x->mem_pages * 65536ULL) {
                trap_oob(x, a); return false;
            }
            memcpy(x->mem + a, &v, w);
            goto next_instr;
        }
        case 0x1E: case 0x1F:     // rmw.add
        case 0x25: case 0x26: {   // rmw.sub
            u64 v = pop(x);
            a += pop(x);
            usize w = (sub == 0x1F || sub == 0x26) ? 8 : 4;
            if (a + w > x->mem_pages * 65536ULL) {
                trap_oob(x, a); return false;
            }
            u64 old = 0;
            for (usize k = 0; k < w; k++)
                old |= (u64)x->mem[a + k] << (8 * k);
            u64 nv = (sub == 0x1E || sub == 0x1F) ? old + v : old - v;
            memcpy(x->mem + a, &nv, w);
            push(x, old);
            goto next_instr;
        }
        case 0x48: case 0x49: {   // rmw.cmpxchg: addr, expected, repl
            u64 repl = pop(x);
            u64 expected = pop(x);
            a += pop(x);
            usize w = sub == 0x49 ? 8 : 4;
            if (w == 4) {
                repl &= 0xFFFFFFFF;
                expected &= 0xFFFFFFFF;
            }
            if (a + w > x->mem_pages * 65536ULL) {
                trap_oob(x, a); return false;
            }
            u64 old = 0;
            for (usize k = 0; k < w; k++)
                old |= (u64)x->mem[a + k] << (8 * k);
            if (old == expected) memcpy(x->mem + a, &repl, w);
            push(x, old);
            goto next_instr;
        }
        default:
            trap(x, "unimplemented atomic subopcode");
            return false;
        }
    }
    L_OP_MEMORY_SIZE:
        push(x, (unsigned)x->mem_pages);
        goto next_instr;
    L_OP_MEMORY_GROW: {
        u64 delta = pop(x);
        if (x->mem_pages + delta > MEM_PAGES_MAX) {
            push(x, (u64)(i64)-1);
            goto next_instr;
        }
        u32 old = x->mem_pages;
        u8 *nm2 = realloc(x->mem, (x->mem_pages + delta) * 65536);
        if (!nm2 && delta) {
            push(x, (u64)(i64)-1);
            goto next_instr;
        }
        if (delta) {
            memset(nm2 + x->mem_pages * 65536, 0, delta * 65536);
            x->mem = nm2;
            x->mem_pages += (u32)delta;
        }
        push(x, old);
        goto next_instr;
    }
    L_OP_MEMORY_INIT: {
        // E2 (the spawn-state law): memory.init — copy len bytes
        // from the passive segment (imm, src offset on the stack)
        // to dst, both bounds-checked (a violation is the defined
        // trap, per the bulk-memory spec)
        u64 len = pop(x);
        u64 src = pop(x);
        u64 dst = pop(x);
        if (in->imm >= (u64)ALEN(x->m->data)) {
            trap(x, "memory.init: no such segment");
            return false;
        }
        WData *d = &x->m->data[in->imm];
        if (src + len > d->len || dst + len > x->mem_pages * 65536ULL) {
            trap(x, "memory.init: out of bounds");
            return false;
        }
        memcpy(x->mem + dst, d->bytes + src, len);
        goto next_instr;
    }
    L_OP_DATA_DROP:
        // E2: data.drop — the dropped segment's bytes become
        // inaccessible; the interpreter never re-reads them, the
        // no-op keeps the count honest
        goto next_instr;
    // 32-bit integer ops (wrap the u64 lanes)
    #define I32_BIN(op_expr) do { \
        b = pop(x); a = pop(x); \
        push(x, (u32)(op_expr)); \
        goto next_instr; \
    } while (0)
    L_OP_I32_ADD: {
        b = pop(x); a = pop(x);
        u32 r = (u32)(a + b);
        WInstr *nx = &f->code[f->pc];
        if (!fuse_off && nx->op == OP_LOCAL_SET) {
            // the add->set arm (the census's fifth pair: nbody
            // 3.4%, json 1.6%): the sum never rides the stack --
            // one dispatch for the pair, the trace's top field
            // reading the unfused moment (+1, the phantom push)
            FUSED_STEP(OP_LOCAL_SET);
            FUSED_HEAD_LINE_T(OP_LOCAL_SET, nx, x->vs.top + 1);
            if (trace_on > 0)
                fprintf(stderr, "[lset] fn=%u idx=%" PRIu64 " =%" PRIu64 "\n",
                        f->func, (u64)nx->imm, (u64)r);
            f->locals[nx->imm] = r;
            goto next_instr;
        }
        push(x, r);
        goto next_instr;
    }
    L_OP_I32_SUB: I32_BIN(a - b);
    L_OP_I32_MUL: I32_BIN(a * b);
    L_OP_I32_DIV_S: {
        b = pop(x); a = pop(x);
        i32 va = (i32)(u32)a, vb2 = (i32)(u32)b;
        if (vb2 == 0) { trap(x, "integer divide by zero"); return false; }
        if (va == INT32_MIN && vb2 == -1) { push(x, (u32)INT32_MIN); goto next_instr; }
        push(x, (u32)(va / vb2));
        goto next_instr;
    }
    L_OP_I32_REM_S: {
        b = pop(x); a = pop(x);
        i32 va = (i32)(u32)a, vb2 = (i32)(u32)b;
        if (vb2 == 0) { trap(x, "integer divide by zero"); return false; }
        if (va == INT32_MIN && vb2 == -1) { push(x, 0); goto next_instr; }
        push(x, (u32)(va % vb2));
        goto next_instr;
    }
    L_OP_I32_DIV_U: {
        b = pop(x); a = pop(x);
        if (!b) { trap(x, "integer divide by zero"); return false; }
        push(x, (u32)a / (u32)b);
        goto next_instr;
    }
    L_OP_I32_REM_U: {
        b = pop(x); a = pop(x);
        if (!b) { trap(x, "integer divide by zero"); return false; }
        push(x, (u32)a % (u32)b);
        goto next_instr;
    }
    L_OP_I32_AND: I32_BIN(a & b);
    L_OP_I32_OR: I32_BIN(a | b);
    L_OP_I32_XOR: I32_BIN(a ^ b);
    L_OP_I32_SHL: I32_BIN(a << (b & 31));
    L_OP_I32_SHR_S: {
        b = pop(x); a = pop(x);
        push(x, (u32)((i32)(u32)a >> (b & 31)));
        goto next_instr;
    }
    L_OP_I32_SHR_U: {
        b = pop(x); a = pop(x);
        push(x, (u32)a >> (b & 31));
        goto next_instr;
    }
    L_OP_I32_EQZ: push(x, (u32)(u32)pop(x) == 0 ? 1 : 0); goto next_instr;
    L_OP_I32_EQ: CMP_FUSE_IF((u32)a == (u32)b);
    L_OP_I32_NE: CMP_FUSE_IF((u32)a != (u32)b);
    L_OP_I32_LT_S: CMP_FUSE_IF((i32)(u32)a < (i32)(u32)b);
    L_OP_I32_LT_U: CMP_FUSE_IF((u32)a < (u32)b);
    L_OP_I32_GT_U: CMP_FUSE_IF((u32)a > (u32)b);
    L_OP_I32_LE_U: CMP_FUSE_IF((u32)a <= (u32)b);
    L_OP_I32_GE_U: CMP_FUSE_IF((u32)a >= (u32)b);
    L_OP_I32_GT_S: CMP_FUSE_IF((i32)(u32)a > (i32)(u32)b);
    L_OP_I32_LE_S: CMP_FUSE_IF((i32)(u32)a <= (i32)(u32)b);
    L_OP_I32_GE_S: CMP_FUSE_IF((i32)(u32)a >= (i32)(u32)b);
    // 64-bit
    L_OP_I64_ADD: { b = pop(x); a = pop(x); push(x, a + b); goto next_instr; }
    L_OP_I64_SUB: { b = pop(x); a = pop(x); push(x, a - b); goto next_instr; }
    L_OP_I64_MUL: { b = pop(x); a = pop(x); push(x, a * b); goto next_instr; }
    L_OP_I64_DIV_S: {
        b = pop(x); a = pop(x);
        if (b == 0) { trap(x, "integer divide by zero"); return false; }
        if ((i64)a == INT64_MIN && (i64)b == -1) { push(x, a); goto next_instr; }
        push(x, (u64)((i64)a / (i64)b));
        goto next_instr;
    }
    L_OP_I64_REM_S: {
        b = pop(x); a = pop(x);
        if (b == 0) { trap(x, "integer divide by zero"); return false; }
        if ((i64)a == INT64_MIN && (i64)b == -1) { push(x, 0); goto next_instr; }
        push(x, (u64)((i64)a % (i64)b));
        goto next_instr;
    }
    L_OP_I64_DIV_U: {
        b = pop(x); a = pop(x);
        if (!b) { trap(x, "integer divide by zero"); return false; }
        push(x, a / b);
        goto next_instr;
    }
    L_OP_I64_REM_U: {
        b = pop(x); a = pop(x);
        if (!b) { trap(x, "integer divide by zero"); return false; }
        push(x, a % b);
        goto next_instr;
    }
    L_OP_I64_AND: { b = pop(x); a = pop(x); push(x, a & b); goto next_instr; }    L_OP_I64_OR: { b = pop(x); a = pop(x); push(x, a | b); goto next_instr; }
    L_OP_I64_XOR: { b = pop(x); a = pop(x); push(x, a ^ b); goto next_instr; }
    L_OP_I64_SHL: { b = pop(x); a = pop(x); push(x, a << (b & 63)); goto next_instr; }
    L_OP_I64_SHR_S: { b = pop(x); a = pop(x); push(x, (u64)((i64)a >> (b & 63))); goto next_instr; }
    L_OP_I64_SHR_U: { b = pop(x); a = pop(x); push(x, a >> (b & 63)); goto next_instr; }
    L_OP_I64_EQZ: push(x, pop(x) == 0 ? 1 : 0); goto next_instr;
    L_OP_I64_EQ: CMP_FUSE_IF(a == b);
    L_OP_I64_NE: CMP_FUSE_IF(a != b);
    L_OP_I64_LT_S: CMP_FUSE_IF((i64)a < (i64)b);
    L_OP_I64_GT_S: CMP_FUSE_IF((i64)a > (i64)b);
    L_OP_I64_LE_S: CMP_FUSE_IF((i64)a <= (i64)b);
    L_OP_I64_GE_S: CMP_FUSE_IF((i64)a >= (i64)b);
    L_OP_I64_LT_U: CMP_FUSE_IF(a < b);
    L_OP_I64_GT_U: CMP_FUSE_IF(a > b);
    L_OP_I64_LE_U: CMP_FUSE_IF(a <= b);
    L_OP_I64_GE_U: CMP_FUSE_IF(a >= b);
    // floats (bit patterns in the lanes; convert on entry)
    #define F64_OF(v) f64_of(v)
    L_OP_F64_ADD: { b = pop(x); a = pop(x); push_f64(x, f64_of(a) + f64_of(b)); goto next_instr; }
    L_OP_F64_SUB: { b = pop(x); a = pop(x); push_f64(x, f64_of(a) - f64_of(b)); goto next_instr; }
    L_OP_F64_MUL: { b = pop(x); a = pop(x); push_f64(x, f64_of(a) * f64_of(b)); goto next_instr; }
    L_OP_F64_DIV: { b = pop(x); a = pop(x); push_f64(x, f64_of(a) / f64_of(b)); goto next_instr; }
    // libm's sqrt: the IEEE-754 correctly rounded root (negative ->
    // NaN, -0.0 and +inf pass through), which is what the wasm
    // instruction computes on every engine
    L_OP_F64_SQRT: { a = pop(x); push_f64(x, sqrt(f64_of(a))); goto next_instr; }
    L_OP_F64_EQ: { b = pop(x); a = pop(x); push(x, f64_of(a) == f64_of(b) ? 1 : 0); goto next_instr; }
    L_OP_F64_NE: { b = pop(x); a = pop(x); push(x, f64_of(a) != f64_of(b) ? 1 : 0); goto next_instr; }
    L_OP_F64_LT: { b = pop(x); a = pop(x); push(x, f64_of(a) < f64_of(b) ? 1 : 0); goto next_instr; }
    L_OP_F64_GT: { b = pop(x); a = pop(x); push(x, f64_of(a) > f64_of(b) ? 1 : 0); goto next_instr; }
    L_OP_F64_LE: { b = pop(x); a = pop(x); push(x, f64_of(a) <= f64_of(b) ? 1 : 0); goto next_instr; }
    L_OP_F64_GE: { b = pop(x); a = pop(x); push(x, f64_of(a) >= f64_of(b) ? 1 : 0); goto next_instr; }
    // conversions
    L_OP_I32_WRAP_I64: push(x, pop(x) & 0xFFFFFFFF); goto next_instr;
    L_OP_I64_EXTEND_I32_S: push(x, (u64)(i64)(i32)(u32)pop(x)); goto next_instr;
    L_OP_I64_EXTEND_I32_U: push(x, (u64)(u32)pop(x)); goto next_instr;
    L_OP_I32_REINTERPRET_F32: {
        float fval = f32_of(pop(x));
        u32 bits;
        memcpy(&bits, &fval, 4);
        push(x, bits);
        goto next_instr;
    }
    L_OP_I64_REINTERPRET_F64: {
        double d = f64_of(pop(x));
        u64 bits;
        memcpy(&bits, &d, 8);
        push(x, bits);
        goto next_instr;
    }
    L_OP_F32_REINTERPRET_I32: {
        u32 bits = (u32)pop(x);
        float fval;
        memcpy(&fval, &bits, 4);
        push_f32(x, fval);
        goto next_instr;
    }
    L_OP_F64_REINTERPRET_I64: {
        u64 bits = pop(x);
        double d;
        memcpy(&d, &bits, 8);
        push_f64(x, d);
        goto next_instr;
    }
    L_OP_F64_CONVERT_S_I32: push_f64(x, (double)(i32)(u32)pop(x)); goto next_instr;
    L_OP_F64_CONVERT_S_I64: push_f64(x, (double)(i64)pop(x)); goto next_instr;
    L_OP_F32_CONVERT_S_I32: { float fr = (float)(i32)(u32)pop(x); push_f32(x, fr); goto next_instr; }
    L_OP_F32_CONVERT_U_I32: { float fr = (float)(u32)pop(x); push_f32(x, fr); goto next_instr; }
    L_OP_F32_CONVERT_S_I64: { float fr = (float)(i64)pop(x); push_f32(x, fr); goto next_instr; }
    L_OP_F32_CONVERT_U_I64: { float fr = (float)pop(x); push_f32(x, fr); goto next_instr; }
    L_OP_F64_CONVERT_U_I32: push_f64(x, (double)(u32)pop(x)); goto next_instr;
    L_OP_F64_CONVERT_U_I64: push_f64(x, (double)pop(x)); goto next_instr;
    L_OP_F32_DEMOTE_F64: { float fr = (float)f64_of(pop(x)); push_f32(x, fr); goto next_instr; }
    L_OP_F64_PROMOTE_F32: push_f64(x, (double)f32_of(pop(x))); goto next_instr;
    L_OP_I32_TRUNC_SAT_F32: L_OP_I32_TRUNC_SAT_F64: {
        double d = in->op == OP_I32_TRUNC_SAT_F32 ? (double)f32_of(pop(x))
                                                  : f64_of(pop(x));
        if (isnan(d)) push(x, 0);
        else if (d >= 2147483647.0) push(x, (u32)INT32_MAX);
        else if (d <= -2147483648.0) push(x, (u32)INT32_MIN);
        else push(x, (u32)(i32)trunc(d));
        goto next_instr;
    }
    L_OP_I64_TRUNC_SAT_F32: L_OP_I64_TRUNC_SAT_F64: {
        double d = in->op == OP_I64_TRUNC_SAT_F32 ? (double)f32_of(pop(x))
                                                  : f64_of(pop(x));
        if (isnan(d)) push(x, 0);
        else if (d >= 9223372036854775807.0) push(x, (u64)INT64_MAX);
        else if (d <= -9223372036854775808.0) push(x, (u64)INT64_MIN);
        else push(x, (u64)(i64)trunc(d));
        goto next_instr;
    }
    L_OP_F32_EQ: L_OP_F32_NE: L_OP_F32_LT: L_OP_F32_GT:
    L_OP_F32_LE: L_OP_F32_GE:
    L_OP_F32_ADD: L_OP_F32_SUB: L_OP_F32_MUL: L_OP_F32_DIV: {
        // route f32 pairs through f64 lanes (round via float each op)
        b = pop(x); a = pop(x);
        float fa = f32_of(a), fb2 = f32_of(b);
        switch (in->op) {
        case OP_F32_ADD: push_f32(x, fa + fb2); goto next_instr;
        case OP_F32_SUB: push_f32(x, fa - fb2); goto next_instr;
        case OP_F32_MUL: push_f32(x, fa * fb2); goto next_instr;
        case OP_F32_DIV: push_f32(x, fa / fb2); goto next_instr;
        case OP_F32_EQ: push(x, fa == fb2 ? 1 : 0); goto next_instr;
        case OP_F32_NE: push(x, fa != fb2 ? 1 : 0); goto next_instr;
        case OP_F32_LT: push(x, fa < fb2 ? 1 : 0); goto next_instr;
        case OP_F32_GT: push(x, fa > fb2 ? 1 : 0); goto next_instr;
        case OP_F32_LE: push(x, fa <= fb2 ? 1 : 0); goto next_instr;
        default: push(x, fa >= fb2 ? 1 : 0); goto next_instr;
        }
    }
    L_OP_BR_TABLE: {
        u64 v = pop(x);
        u64 count = in->imm;
        u64 which = v < count ? v : count;
        // dispatch through the shared branch law; a target depth out
        // of the label stack is a return, which do_br reports itself
        return do_br(x, in->targets[which]);
    }
    L_BAD:
        trap(x, "unimplemented opcode");
        return false;
}

static double f64_of(u64 v) {
    double d;
    memcpy(&d, &v, 8);
    return d;
}

static float f32_of(u64 v) {
    u32 u = (u32)v;
    float f;
    memcpy(&f, &u, 4);
    return f;
}

static void push_f64(Exe *x, double d) {
    u64 bits;
    memcpy(&bits, &d, 8);
    push(x, bits);
}

static void push_f32(Exe *x, float f) {
    u32 bits;
    memcpy(&bits, &f, 4);
    push(x, bits);
}

// run an export with fds 1/2 captured (the test runner's
// isolation: nothing leaks to the process streams; the goldens and
// the panic line compare the buffers). exit -1 normalizes to 0.
bool wasm_run_capture(WModule *m, const char *export_name, u64 fuel,
                      char **out1, usize *len1,
                      char **out2, usize *len2, int *exit_code,
                      u32 *heap_bump) {
    cap_on = true;
    cap_len[0] = cap_len[1] = 0;
    if (cap_buf[0]) cap_buf[0][0] = 0;
    if (cap_buf[1]) cap_buf[1][0] = 0;
    WRun run;
    bool ok = wasm_run(m, export_name, NULL, 0, fuel, &run);
    cap_on = false;
    static char empty[] = "";
    if (out1) {
        *out1 = strdup(cap_buf[0] ? cap_buf[0] : empty);
        if (len1) *len1 = cap_len[0];
    }
    if (out2) {
        *out2 = strdup(cap_buf[1] ? cap_buf[1] : empty);
        if (len2) *len2 = cap_len[1];
    }
    if (exit_code) *exit_code = run.exit_code < 0 ? 0 : run.exit_code;
    if (heap_bump) *heap_bump = run.heap_bump;
    return ok;
}

bool wasm_run(WModule *m, const char *export_name, const u64 *args,
              usize nargs, u64 fuel, WRun *out) {
    memset(out, 0, sizeof *out);
    out->exit_code = -1;
    u32 nimp = (u32)ALEN(m->imports);
    u32 target = UINT32_MAX;
    for (usize i = 0; i < ALEN(m->exports); i++)
        if (m->exports[i].kind == EXP_FUNC
            && strcmp(m->exports[i].name, export_name) == 0)
            target = m->exports[i].idx;
    if (target == UINT32_MAX) {
        diag_err(SPAN_NONE, "wasm: no export '%s'", export_name);
        return false;
    }
    if (target < nimp || target - nimp >= ALEN(m->funcs)) {
        diag_err(SPAN_NONE, "wasm: export '%s' is not a module function",
                 export_name);
        return false;
    }
    WFunc *fn = &m->funcs[target - nimp];
    WType *t = &m->types[fn->typeidx];
    if (nargs && nargs != ALEN(t->params)) {
        diag_err(SPAN_NONE, "wasm: '%s' takes %zu args, got %zu",
                 export_name, ALEN(t->params), nargs);
        return false;
    }

    // G1's label-seat fix rides here: the Exe grew past 8MB
    // (frames[2048] with labels[160]) — a C-stack local would sit
    // at the main-thread stack's edge. One calloc'd Exe per run
    // (the interpreter already holds GiB-scale pools)
    Exe *x = calloc(1, sizeof *x);
    if (!x) {
        diag_err(SPAN_NONE, "wasm: out of memory for the run state");
        return false;
    }
    x->m = m;
    x->nimp = nimp;
    x->mem_pages = m->mem_min ? m->mem_min : 1;
    x->mem = calloc(x->mem_pages, 65536);
    x->globals = arena_alloc(g_ar, (ALEN(m->globals) + 1) * 8, 16);
    for (usize i = 0; i < ALEN(m->globals); i++)
        x->globals[i] = m->globals[i].ty == VT_F32 || m->globals[i].ty == VT_F64
                       ? 0 : m->globals[i].init;
    // float globals via bit pattern
    for (usize i = 0; i < ALEN(m->globals); i++) {
        if (m->globals[i].ty == VT_F64) {
            u64 bits;
            memcpy(&bits, &m->globals[i].finit, 8);
            x->globals[i] = bits;
        } else if (m->globals[i].ty == VT_F32) {
            float fl = (float)m->globals[i].finit;
            u32 bits;
            memcpy(&bits, &fl, 4);
            x->globals[i] = bits;
        }
    }
    if (ALEN(m->elems) && m->elems[0].func_idxs) {
        x->ftable = m->elems[0].func_idxs;
        x->nftable = ALEN(m->elems[0].func_idxs);
    }
    for (usize i = 0; i < ALEN(m->data); i++) {
        // E2 (the spawn-state law): passive segments apply through
        // memory.init in code (the threads profile's _start
        // prologue) — this engine never hosts that profile, and
        // never applies them here
        if (m->data[i].passive) continue;
        if ((u64)m->data[i].offset + m->data[i].len
            > x->mem_pages * 65536ULL) {
            diag_err(SPAN_NONE, "wasm: data segment out of bounds");
            free(x->mem);
            return false;
        }
        memcpy(x->mem + m->data[i].offset, m->data[i].bytes, m->data[i].len);
    }
    x->fuel = fuel ? fuel : UINT64_MAX;
    // the instrument's read-once + per-run reset (the dump at the
    // run's tail, beside the rc-probe's own env-gated stderr row)
    if (op_prof_on < 0) op_prof_on = getenv("RHO_OP_PROFILE") ? 1 : 0;
    if (fuse_off < 0) fuse_off = getenv("RHO_NO_FUSE") ? 1 : 0;
    if (op_prof_on) memset(op_prof, 0, sizeof op_prof);
    if (op_pairs_on < 0) op_pairs_on = getenv("RHO_OP_PAIRS") ? 1 : 0;
    if (op_pairs_on) memset(op_pairs, 0, sizeof op_pairs);
    if (call_prof_on < 0) call_prof_on = getenv("RHO_CALL_PROFILE") ? 1 : 0;
    if (call_prof_on) {
        u32 n = (u32)(nimp + ALEN(m->funcs));
        if (n != call_prof_n) {
            free(call_prof);
            call_prof = calloc(n, sizeof(u64));
            call_prof_n = n;
        } else {
            memset(call_prof, 0, sizeof(u64) * call_prof_n);
        }
    }
    // 64 MiB of locals pool: the frame depth is hard-capped at
    // MAX_DEPTH (2048), so the pool only ever needs MAX_DEPTH
    // frames' worth of (nlocals + 1) * 8 bytes. The 1 MiB birth
    // constant sized B6-era frames; the self compiler's grown
    // check walk (the N1.x ring's full-graph probe) stacks
    // ~100-local frames ~1600 deep and trapped here — an
    // accommodation in the RHO_FUEL family (capacity follows
    // the tree, the trap contract stays for true runaways).
    x->lcap = 1 << 26;
    x->lpool = malloc(x->lcap);
    x->ltop = 0;

    Frame *f = &x->frames[0];
    memset(f, 0, sizeof *f);
    f->func = target;
    f->code = fn->code;
    f->nlocals = ALEN(t->params) + ALEN(fn->locals);
    f->lpool_mark = 0;
    f->locals = (u64 *)x->lpool;
    x->ltop = (f->nlocals + 1) * 8;
    for (usize k = 0; k < nargs; k++) f->locals[k] = args[k];
    x->nframes = 1;

    while (x->nframes > 0) {
        if (!step(x)) {
            if (x->trapped || x->exited) break;
            // function return: move results down
            Frame *done = &x->frames[x->nframes - 1];
            x->ltop = done->lpool_mark;   // unwind the locals pool
            WType *rt = &m->types[m->funcs[done->func - nimp].typeidx];
            // env knobs on per-call paths are read ONCE per process
            // (the trace_on law): a getenv in this return path was a
            // locked linear scan of the environment on EVERY function
            // return — 33% of a selfrun battery's samples
            static int check_stack = -1;
            if (check_stack < 0)
                check_stack = getenv("RHO_CHECK_STACK") ? 1 : 0;
            if (check_stack)
                fprintf(stderr, "[ret] fn=%u top=%zu base=%zu nr=%zu\n",
                        done->func, x->vs.top, done->base, ALEN(rt->results));
            // a fn's result row may carry any width (an enum's
            // uniform slot row — defect 30: the fixed keep[8]
            // silently dropped lane 9 of IrOp's widened row)
            usize nr = ALEN(rt->results);
            u64 *keep = nr > 8
                        ? arena_alloc(g_ar, sizeof(u64) * nr, 8)
                        : NULL;
            u64 inline_keep[8];
            if (!keep) keep = inline_keep;
            usize nr_kept = nr;
            for (u32 k = 0; k < nr_kept; k++)
                keep[k] = x->vs.vals[x->vs.top - nr + k];
            x->vs.top = done->base;
            x->nframes--;
            if (x->nframes == 0) {
                for (u32 k = 0; k < nr_kept; k++)
                    push(x, keep[k]);
                out->results = arena_alloc(g_ar, sizeof(u32) * 8, 16);
                for (u32 k = 0; k < nr_kept && k < 8; k++)
                    out->results[out->nresults++] = (u32)keep[k];
                break;
            }
            for (u32 k = 0; k < nr_kept; k++)
                push(x, keep[k]);
        }
    }
    static int dump_mem = -1;
    if (dump_mem < 0) dump_mem = getenv("RHO_DUMP_MEM") ? 1 : 0;
    if (dump_mem) {
        fprintf(stderr, "[mem 1280..1308]");
        for (int i = 1280; i < 1308; i++)
            fprintf(stderr, "%c", x->mem[i] >= 32 && x->mem[i] < 127 ? x->mem[i] : '.');
        fprintf(stderr, "| [1792..1800]");
        for (int i = 1792; i < 1800; i++)
            fprintf(stderr, "%02x", x->mem[i]);
        fprintf(stderr, "\n");
    }
    out->steps = fuel ? fuel - x->fuel : 0;
    if (steps_out < 0) steps_out = getenv("RHO_STEPS") ? 1 : 0;
    if (steps_out)
        fprintf(stderr, "steps %llu\n", (unsigned long long)out->steps);
    out->overflow = false;
    // W.weak cut 1 (spec §12's // probe: law): the heap-bump state
    // word, read before the instance's memory dies — the runner's
    // allocation-count witness (the kernel's state data segment
    // seeds it at K_HEAP_BASE, so a run that never allocates still
    // reports the base)
    memcpy(&out->heap_bump, x->mem, 4);
    // G1's RC probe read-out: the kernel retain/release call
    // counts of THIS run, one stderr line, only when asked
    static int rc_count = -1;
    if (rc_count < 0) rc_count = getenv("RHO_RC_COUNT") ? 1 : 0;
    if (rc_count)
        fprintf(stderr, "rc: retain=%llu release=%llu\n",
                (unsigned long long)x->rc_retains,
                (unsigned long long)x->rc_releases);
    // PERF I5's dump: opcode-order rows + the total, deterministic
    if (op_prof_on) {
        u64 total = 0;
        for (u32 op = 0; op <= (u32)OP_DATA_INIT_ALL; op++) {
            if (op_prof[op])
                fprintf(stderr, "op %u %llu\n", op,
                        (unsigned long long)op_prof[op]);
            total += op_prof[op];
        }
        fprintf(stderr, "optotal %llu\n", (unsigned long long)total);
    }
    // the pair census's dump: pair rows (left right count) in
    // (left, right) opcode order, nonzero only — the python side
    // sorts for the report, the C side stays deterministic by
    // construction (the opfreq battery's shape)
    if (op_pairs_on) {
        u64 ptotal = 0;
        for (u32 l = 0; l <= (u32)OP_DATA_INIT_ALL; l++) {
            for (u32 r = 0; r <= (u32)OP_DATA_INIT_ALL; r++) {
                if (op_pairs[l][r]) {
                    fprintf(stderr, "pair %u %u %llu\n", l, r,
                            (unsigned long long)op_pairs[l][r]);
                    ptotal += op_pairs[l][r];
                }
            }
        }
        fprintf(stderr, "pairtotal %llu\n", (unsigned long long)ptotal);
    }
    // the call census's dump: callee-order rows (fn index, count),
    // nonzero only — the WAT's fn order (imports first) is the name
    // map, the python side sorts for the report
    if (call_prof_on) {
        u64 ctotal = 0;
        for (u32 fi = 0; fi < call_prof_n; fi++) {
            if (call_prof[fi]) {
                fprintf(stderr, "call %u %llu\n", fi,
                        (unsigned long long)call_prof[fi]);
                ctotal += call_prof[fi];
            }
        }
        fprintf(stderr, "calltotal %llu\n", (unsigned long long)ctotal);
    }
    bool exited = x->exited;
    int code = x->exit_code;
    bool trapped = x->trapped;
    free(x->mem);
    free(x->lpool);
    free(x);
    if (exited) {
        out->exit_code = code;
        if (code == 101) out->overflow = true;
        return true;   // proc_exit is a defined stop, any code
    }
    if (trapped) return false;
    return true;
}
