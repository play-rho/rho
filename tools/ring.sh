#!/bin/sh
# ring.sh — the H2.2 self chain, graded behaviorally and
# time-capped:
#   boot (trust root) -> mirror: the self compiler builds
#   hello.wasm
#   child: the self compiler compiled BY itself (child.wasm)
#   grandchild: child.wasm under wasmtime builds hello again
# The two hello artifacts byte-compare against each other and
# against boot's own; the grandchild binary RUNS under wasmtime.
# Under the W.runner fast road every rho-self leg rides wasmtime
# through the runner law (tools/selfcli_run.sh) — the whole ring
# answers in minutes where the interpreted era budgeted hours;
# RHO_SELF_RUNNER=interp restores the audited interpreted road
# (the RHO_FUEL rows ride there). The grandchild keeps its shared
# request channel + lock write — it exercises the child's
# fallback read.
# Every leg capped; exit 1 on any divergence or refusal.
#
# Usage: tools/ring.sh [--skip-child]   (skip: reuse an existing
#        libs/compiler/zz_selfcli.wasm — the child build is slow)
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

# the grandchild writes the REAL tree's build/selfcli.txt — the
# same channel the rho-self wrapper owns, so it rides the same
# lock (tools/selfcli_lock.sh)
. "$ROOT/tools/selfcli_lock.sh"

fail() { echo "RING FAIL: $*"; exit 1; }
# the legs ride tools/cap.sh's group-kill law (W.runner's flight
# lesson: a bare alarm+exec kills only this script and ORPHANS the
# leg's wasmtime runner — cap.sh's setpgrp watchdog takes the whole
# leg's process group). RHO_CAP_MAX admits the milestone caps.
cap() { t=$1; shift; RHO_CAP_MAX=14400 "$ROOT/tools/cap.sh" -t "$t" "$@"; }

SKIP_CHILD=0
[ "${1:-}" = "--skip-child" ] && SKIP_CHILD=1

HELLO=tests/corpus/001_hello_test.rho
# in-tree staging (the WASI road's one-preopen law: the wasmtime
# rho-self resolves request paths inside the tree; the grandchild's
# io_crossrt law already staged here)
WORK=build/ring
mkdir -p "$WORK"

# ---- boot's own hello (the reference artifact) -----------------------------------------
cap 30 ./build/rho build "$HELLO" -o "$WORK/boot-hello.wasm" \
    || fail "boot hello build"
cap 30 wasmtime run "$WORK/boot-hello.wasm" > "$WORK/boot-hello.out" \
    || fail "boot hello run"

# ---- the mirror: self UNDER boot builds hello ------------------------------------------
rm -f "$WORK/mirror-hello.wasm"
cp "$HELLO" "$WORK/hello-src.rho"
# rho-self writes <stem>.wasm next to the source: stage a copy so
# the artifact lands in $WORK
cap 150 env RHO_FUEL=68719476736 ./build/rho-self build "$WORK/hello-src.rho" \
    || fail "mirror hello build"
mv "$WORK/hello-src.wasm" "$WORK/mirror-hello.wasm" 2>/dev/null \
    || fail "mirror artifact missing"
cap 30 wasmtime run "$WORK/mirror-hello.wasm" > "$WORK/mirror-hello.out" \
    || fail "mirror hello run"
cmp -s "$WORK/boot-hello.out" "$WORK/mirror-hello.out" \
    || fail "mirror hello output diverges from boot"

# ---- the child: the self compiler compiled by itself -----------------------------------
CHILD=libs/compiler/zz_selfcli.wasm
if [ "$SKIP_CHILD" = 0 ]; then
    rm -f "$CHILD"
    # the W.runner fast road answers in minutes (the interpreted
    # era: measured 2026-10-04, the child — the WHOLE compiler
    # through the interpreter — outran the old 2700s cap well
    # before the fuel); the cap kills wedges, not patience, on
    # both roads
    cap 7200 env RHO_FUEL=17592186044416 ./build/rho-self build \
        libs/compiler/zz_selfcli.rho -g \
        || fail "child build (the self compiler compiling itself)"
fi
[ -f "$CHILD" ] || fail "child artifact missing"
command -v wasm-validate >/dev/null 2>&1 \
    && wasm-validate "$CHILD" || fail "child does not validate"

# ---- the grandchild: child under wasmtime builds hello ---------------------------------
# the child reads its request from build/selfcli.txt (the
# language has no argv) and resolves every source path through
# the preopen — stage INSIDE the repo (io_crossrt's --dir law);
# build/ may be FRESH (a gate leg-1 make clean wipes it) — the
# staging dir is ours to create
mkdir -p build/ring
cp "$HELLO" build/ring/hello2.rho
rm -f build/ring/hello2.wasm
# fail inside the locked window releases first
gfail() { selfcli_release; fail "$*"; }
selfcli_acquire
printf 'build\nbuild/ring/hello2.rho\n' > build/selfcli.txt
cap 900 wasmtime run --dir . "$CHILD" > "$WORK/child.out" 2>&1 \
    || { cat "$WORK/child.out"; gfail "grandchild build"; }
[ -f build/ring/hello2.wasm ] || gfail "grandchild artifact missing"
cmp -s "$WORK/mirror-hello.wasm" build/ring/hello2.wasm \
    || gfail "grandchild hello diverges from the mirror's bytes"
cap 30 wasmtime run --dir . build/ring/hello2.wasm \
    > "$WORK/grand-hello.out" \
    || gfail "grandchild hello run"
cmp -s "$WORK/boot-hello.out" "$WORK/grand-hello.out" \
    || gfail "grandchild hello output diverges from boot"
selfcli_release

# ---- the defect-80 row: the eq-memo abort lane, native both sides ---------------------
# A 500k nested-struct abort loop: the pre-fix kernel leaks one
# grey memo entry per aborted run — the fill drift is superlinear
# (>120s at 500k under wasmtime; 50k = 1.08s, 100k = 4.11s) and
# unbounded; the fixed kernel is linear (~10s). The 30s cap
# separates them. (A flat-shape row would NOT catch it: 50k flat
# passes pre-fix natively — the drift fits growable memory; only
# the interpreter's 2-page virtual heap OOMed there.)
EQAB=tests/self/ring_eqabort.rho
cap 30 ./build/rho build "$EQAB" -o "$WORK/eqab-boot.wasm" \
    || fail "eqabort boot build"
cap 30 wasmtime run "$WORK/eqab-boot.wasm" > "$WORK/eqab-boot.out" \
    || fail "eqabort boot run (regression: the abort-walk leak is back?)"
rm -f "$WORK/eqab-src.rho" "$WORK/eqab-src.wasm"
cp "$EQAB" "$WORK/eqab-src.rho"
cap 200 env RHO_FUEL=68719476736 ./build/rho-self build "$WORK/eqab-src.rho" \
    || fail "eqabort self build"
cap 30 wasmtime run "$WORK/eqab-src.wasm" > "$WORK/eqab-self.out" \
    || fail "eqabort self run (regression: the abort-walk leak is back?)"
cmp -s "$WORK/eqab-boot.out" "$WORK/eqab-self.out" \
    || fail "eqabort output diverges (boot vs self)"

# ---- the defect-82 row: closure lanes, native both sides ------------------------------
# The fold-pass CallFn bug (i64 closure traps, f64 closure emits
# type-invalid wasm) is INVISIBLE to the interpreted re-host (the
# self interpreter does not type-check call_indirect) — only a
# native run catches it. Tiny program, both compilers.
CLANES=tests/lang/closure_lanes_test.rho
cap 30 ./build/rho build "$CLANES" -o "$WORK/cla-boot.wasm" \
    || fail "closure-lanes boot build"
cap 30 wasmtime run "$WORK/cla-boot.wasm" > "$WORK/cla-boot.out" \
    || fail "closure-lanes boot run"
rm -f "$WORK/cla-src.rho" "$WORK/cla-src.wasm"
cp "$CLANES" "$WORK/cla-src.rho"
cap 150 env RHO_FUEL=68719476736 ./build/rho-self build "$WORK/cla-src.rho" \
    || fail "closure-lanes self build"
cap 30 wasmtime run "$WORK/cla-src.wasm" > "$WORK/cla-self.out" \
    || fail "closure-lanes self run (regression: the CallFn lane bug is back?)"
cmp -s "$WORK/cla-boot.out" "$WORK/cla-self.out" \
    || fail "closure-lanes output diverges (boot vs self)"

echo "ring: green — boot == mirror == child(grandchild) on hello; the eq-memo abort lane linear both compilers; closure lanes native both compilers; all legs capped"
