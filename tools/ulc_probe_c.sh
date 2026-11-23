#!/bin/sh
# ulc_probe_c.sh — the W.ulc profile's HOST-SIDE cost probe (the
# profile law, docs/design/ulc.md): the cost classes every
# scheduler decision rides, measured on the host itself, fresh
# code, no runtime dependence on the toolchain under measurement:
#   ctx      — one cooperative stack switch, parking the COMPLETE
#              AAPCS64 callee-saved set (x19-x28, fp, lr, d8-d15,
#              sp — the same set the D2d callback row lawed for
#              the dylib thunk), two contexts ping-ponging on
#              mmap'd stacks; the number printed is HALF the
#              measured round-trip (one switch)
#   pthread  — pthread_create + pthread_join of a trivial thread
#              (the OS-thread birth/death the landed §27 seats
#              answer; the 64-slot table's entry/exit tail)
#   ulock    — __ulock_wait on an ALREADY-CHANGED word (the
#              mismatch floor: syscall entry + compare + return,
#              the cheapest possible futex-class op on darwin)
#   wake102 / wake101 — cross-thread wake DELIVERY: a waiter
#              parks in ulock_wait(UL_COMPARE_AND_WAIT) under a
#              3s bound; a waker thread sleeps 100ms, stores,
#              then wakes with op 0x102 (the shipped
#              rt_arm64_mac_sync k.futex_wake word —
#              UL_UNFAIR_LOCK's queue, the profile's defect
#              find: the waiter is NOT woken, the full bound
#              fires) vs 0x101 (UL_COMPARE_AND_WAIT|ULF_WAKE_ALL
#              — the matching queue; the wake delivers). The
#              ms printed minus the waker's 100ms sleep is the
#              delivered-wake latency; ~3000ms = the bound = a
#              lost wake. THE PIN for the seat's one-immediate
#              fix (258 -> 257) when the tree unfreezes.
#   call     — a plain noinline call (the floor everything is
#              quoted against)
# arm64-mac only (the host lane; the other lanes measure at
# their own rows' landings — the doc's law). Every leg capped.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)

fail() { echo "ULC PROBE FAIL: $*"; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

[ "$(uname -s)" = Darwin ] || { echo "ulc_probe_c: SKIP (not darwin)"; exit 0; }
[ "$(uname -m)" = arm64 ] || { echo "ulc_probe_c: SKIP (not arm64)"; exit 0; }
command -v cc >/dev/null 2>&1 || { echo "ulc_probe_c: SKIP (no cc)"; exit 0; }

WORK=$ROOT/build/ulc-probe
mkdir -p "$WORK"

cat > "$WORK/probe.c" <<'EOF'
// the W.ulc host cost probe — one C file, four numbers.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <pthread.h>
#include <time.h>
// darwin's __ulock family has no public header; the two ABI
// constants are stable (the fair-lock headers' own values)
#define ULC_PROBE_UL_COMPARE_AND_WAIT 0x00000001u
#define ULC_PROBE_ULF_NO_ERRNO        0x80000000u

// ---- the context: the complete AAPCS64 callee-saved park ---------------
// g[0..9]  = x19..x28, g[10] = fp(x29), g[11] = lr(x30), then d8..d15, sp.
typedef struct {
    uint64_t g[12];
    uint64_t d[8];
    uint64_t sp;
} ulc_ctx;

// ctx_switch(from, to): park FROM's callee-saved set + sp, load
// TO's, and jump to TO's lr. A normal callee from the C ABI's
// view (every callee-saved register is preserved across the
// pair of switches that return through the original call site).
// NOINLINE is load-bearing: the switch rides the CALL site's
// x30 as the resume address, so an inlined switch parks the
// caller-of-caller's link register instead and corrupts the
// sequence (the first draft wedged exactly here).
__attribute__((noinline))
static void ctx_switch(ulc_ctx *from, ulc_ctx *to) {
    __asm__ volatile(
        "stp x19, x20, [%0,  0]\n"
        "stp x21, x22, [%0, 16]\n"
        "stp x23, x24, [%0, 32]\n"
        "stp x25, x26, [%0, 48]\n"
        "stp x27, x28, [%0, 64]\n"
        "stp x29, x30, [%0, 80]\n"
        "stp d8,  d9,  [%0, 96]\n"
        "stp d10, d11, [%0, 112]\n"
        "stp d12, d13, [%0, 128]\n"
        "stp d14, d15, [%0, 144]\n"
        "mov x9, sp\n"
        "str x9, [%0, 160]\n"
        "ldr x9, [%1, 160]\n"
        "mov sp, x9\n"
        "ldp d14, d15, [%1, 144]\n"
        "ldp d12, d13, [%1, 128]\n"
        "ldp d10, d11, [%1, 112]\n"
        "ldp d8,  d9,  [%1, 96]\n"
        "ldp x29, x30, [%1, 80]\n"
        "ldp x27, x28, [%1, 64]\n"
        "ldp x25, x26, [%1, 48]\n"
        "ldp x23, x24, [%1, 32]\n"
        "ldp x21, x22, [%1, 16]\n"
        "ldp x19, x20, [%1,  0]\n"
        "ret\n"
        :: "r"(from), "r"(to) : "x9", "memory");
}

static uint64_t now_ns(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC_RAW, &ts);
    return (uint64_t)ts.tv_sec * 1000000000ull + (uint64_t)ts.tv_nsec;
}

// ---- the legs -----------------------------------------------------------
static ulc_ctx main_ctx, task_ctx;
static long switch_round_trips;

static void task_body(void) {
    for (long i = 0; i < switch_round_trips; i++) {
        ctx_switch(&task_ctx, &main_ctx);
    }
}

static double leg_ctx(void) {
    enum { STACK = 256 * 1024, N = 2000000 };
    void *stack = mmap(NULL, STACK, PROT_READ | PROT_WRITE,
                       MAP_PRIVATE | MAP_ANON, -1, 0);
    if (stack == MAP_FAILED) { fprintf(stderr, "mmap failed\n"); exit(1); }
    uint64_t top = (uint64_t)stack + STACK;
    top &= ~(uint64_t)15;                 // AAPCS64: sp 16-aligned
    task_ctx.g[10] = 0;                   // fp
    task_ctx.g[11] = (uint64_t)task_body; // lr — the first switch's target
    task_ctx.sp = top;
    switch_round_trips = N;
    uint64_t t0 = now_ns();
    for (long i = 0; i < N; i++) {
        ctx_switch(&main_ctx, &task_ctx); // there and back = 2 switches
    }
    uint64_t t1 = now_ns();
    munmap(stack, STACK);
    return (double)(t1 - t0) / (double)N / 2.0;
}

static void *trivial(void *arg) { (void)arg; return NULL; }

static double leg_pthread(void) {
    enum { N = 20000 };
    pthread_t t;
    uint64_t t0 = now_ns();
    for (int i = 0; i < N; i++) {
        if (pthread_create(&t, NULL, trivial, NULL) != 0) {
            fprintf(stderr, "pthread_create failed\n"); exit(1);
        }
        pthread_join(t, NULL);
    }
    uint64_t t1 = now_ns();
    return (double)(t1 - t0) / (double)N;
}

extern int __ulock_wait(uint32_t op, void *addr,
                        uint64_t expected, uint32_t timeout_us);

static double leg_ulock(void) {
    enum { N = 200000 };
    uint64_t word = 1;                    // already != expected: the floor
    uint64_t t0 = now_ns();
    for (int i = 0; i < N; i++) {
        (void)__ulock_wait(ULC_PROBE_UL_COMPARE_AND_WAIT | ULC_PROBE_ULF_NO_ERRNO,
                           &word, 0, 0);
    }
    uint64_t t1 = now_ns();
    return (double)(t1 - t0) / (double)N;
}

// ---- the wake-delivery legs (the seat's own raw-svc shape) -------------
// syscall 515/516 with the arm64 class bits — exactly the words
// k.futex_wait/k.futex_wake emit. Plain op words (the seat
// carries no NO_ERRNO bit).
static long svc_ulock_wait(uint64_t op, void *addr, uint64_t val, uint32_t us) {
    register uint64_t x0 __asm__("x0") = op;
    register uint64_t x1 __asm__("x1") = (uint64_t)addr;
    register uint64_t x2 __asm__("x2") = val;
    register uint64_t x3 __asm__("x3") = us;
    register uint64_t x16 __asm__("x16") = 0x02000000ull + 515;
    __asm__ volatile("svc #0" : "+r"(x0)
                     : "r"(x1), "r"(x2), "r"(x3), "r"(x16) : "memory", "cc");
    return (long)x0;
}

static long svc_ulock_wake(uint64_t op, void *addr, uint64_t val) {
    register uint64_t x0 __asm__("x0") = op;
    register uint64_t x1 __asm__("x1") = (uint64_t)addr;
    register uint64_t x2 __asm__("x2") = val;
    register uint64_t x16 __asm__("x16") = 0x02000000ull + 516;
    __asm__ volatile("svc #0" : "+r"(x0)
                     : "r"(x1), "r"(x2), "r"(x16) : "memory", "cc");
    return (long)x0;
}

static uint64_t wake_word;
static uint64_t wake_op;

static void *waker_thread(void *arg) {
    (void)arg;
    struct timespec d = {0, 100 * 1000 * 1000}; // let the waiter park
    nanosleep(&d, NULL);
    __sync_synchronize();
    wake_word = 1;
    __sync_synchronize();
    (void)svc_ulock_wake(wake_op, &wake_word, 1);
    return NULL;
}

static double leg_wake(uint64_t op) {
    enum { BOUND_US = 3000000 };
    wake_op = op;
    wake_word = 0;
    pthread_t t;
    if (pthread_create(&t, NULL, waker_thread, NULL) != 0) {
        fprintf(stderr, "pthread_create failed\n"); exit(1);
    }
    uint64_t t0 = now_ns();
    (void)svc_ulock_wait(1, &wake_word, 0, BOUND_US); // the seat's op word
    uint64_t t1 = now_ns();
    pthread_join(t, NULL);
    return (double)(t1 - t0) / 1e6;
}

__attribute__((noinline)) static int sink(int x) { return x + 1; }

static double leg_call(void) {
    enum { N = 10000000 };
    volatile int acc = 0;
    uint64_t t0 = now_ns();
    for (int i = 0; i < N; i++) {
        acc = sink(acc);
    }
    uint64_t t1 = now_ns();
    (void)acc;
    return (double)(t1 - t0) / (double)N;
}

int main(void) {
    printf("call_ns     %.1f\n", leg_call());
    printf("ctx_ns      %.1f\n", leg_ctx());
    printf("ulock_ns    %.0f\n", leg_ulock());
    printf("pthread_ns  %.0f\n", leg_pthread());
    printf("wake102_ms  %.1f\n", leg_wake(0x102));
    printf("wake101_ms  %.1f\n", leg_wake(0x101));
    return 0;
}
EOF

cap 30 cc -O2 -Wall -Wextra -o "$WORK/probe" "$WORK/probe.c" \
    || fail "probe compile"
cap 30 "$WORK/probe" || fail "probe run"
