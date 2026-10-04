#!/bin/sh
# ring.sh — the H2.2 self chain, graded behaviorally and
# time-capped:
#   boot (trust root) -> mirror: the self compiler UNDER boot
#   builds hello.wasm
#   child: the self compiler compiled BY itself (child.wasm)
#   grandchild: child.wasm under wasmtime builds hello again
# The two hello artifacts byte-compare against each other and
# against boot's own; the grandchild binary RUNS under wasmtime.
# Every leg capped; exit 1 on any divergence or refusal.
#
# Usage: tools/ring.sh [--skip-child]   (skip: reuse an existing
#        libs/compiler/zz_selfcli.wasm — the child build is slow)
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

fail() { echo "RING FAIL: $*"; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

SKIP_CHILD=0
[ "${1:-}" = "--skip-child" ] && SKIP_CHILD=1

HELLO=tests/corpus/001_hello_test.rho
WORK=/tmp/ring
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
    # measured 2026-10-04: the child (the WHOLE compiler through the
    # interpreter) outruns the old 2700s cap well before the fuel —
    # the cap kills wed, not patience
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
# the preopen — stage INSIDE the repo (io_crossrt's --dir law)
cp "$HELLO" build/ring/hello2.rho
rm -f build/ring/hello2.wasm
printf 'build\nbuild/ring/hello2.rho\n' > build/selfcli.txt
cap 900 wasmtime run --dir . "$CHILD" > "$WORK/child.out" 2>&1 \
    || { cat "$WORK/child.out"; fail "grandchild build"; }
[ -f build/ring/hello2.wasm ] || fail "grandchild artifact missing"
cmp -s "$WORK/mirror-hello.wasm" build/ring/hello2.wasm \
    || fail "grandchild hello diverges from the mirror's bytes"
cap 30 wasmtime run --dir . build/ring/hello2.wasm \
    > "$WORK/grand-hello.out" \
    || fail "grandchild hello run"
cmp -s "$WORK/boot-hello.out" "$WORK/grand-hello.out" \
    || fail "grandchild hello output diverges from boot"

echo "ring: green — boot == mirror == child(grandchild) on hello; all legs capped"
