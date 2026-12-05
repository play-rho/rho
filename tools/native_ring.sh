#!/bin/sh
# native_ring.sh — the N1.x self -> native ring, time-capped (the
# wasm ring's native twin; tools/ring.sh is the reference shape):
#   leg 1 (the mirror-native): the self compiler builds hello
#     natively (the darwin-arm64 seat) and the binary RUNS on the
#     host — stdout + exit byte-compared against boot's own wasm
#     hello under wasmtime
#   leg 2 (the native child): the self compiler compiled BY
#     ITSELF into a native mac binary — under the W.runner fast
#     road this rides wasmtime; the honest whole-tree walls
#     (session 215's probes, TODO.md's W.runner row): ~2 min at
#     the 2026-10-25 tree, ~25-35 min at the 0.4.0 tree (177
#     modules — the compile is RC/kernel bound and the wall grew
#     with the tree; the registered performance levers own it
#     from here). THE 2026-12-05 FIND (phase-perf's P8 row): the
#     whole-tree native-target flight OOM'D at the wasm32 4.29-GiB
#     ceiling at 2463 fns — the chunked-grow kernel law landed the
#     same window (the huge-single-grow class is dead; the pool
#     ceiling is architectural), and the memory cut that brings the
#     native-target working set under the ceiling owns the road
#     from here. RHO_SELF_RUNNER=interp restores the audited
#     interpreted road (RHO_RING2_FUEL rides there); --skip-child
#     reuses an existing artifact
#   leg 3 (the native grandchild): the native child, fed the
#     shared request channel (build/selfcli.txt under the lock —
#     DELIBERATE: this leg exercises the child's fallback read),
#     rebuilds hello to WASM — the artifact must be byte-identical
#     to the mirror's (determinism across the seat: the same input
#     gives the same bytes whatever host compiled the compiler)
#     and the rebuilt wasm RUNS with boot's output
#   leg 4 (native-on-native): the child builds hello NATIVELY too;
#     that binary runs on the host with the same stdout + exit
# Every leg capped; exit 1 on any divergence or refusal.
#
# Usage: tools/native_ring.sh [--skip-child]
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

# the request channel is shared global state — every writer rides
# the lock (tools/selfcli_lock.sh); the wrapper acquires it per
# invocation, the grandchild legs acquire around their writes
. "$ROOT/tools/selfcli_lock.sh"

fail() { echo "NATIVE RING FAIL: $*"; exit 1; }
# the legs ride tools/cap.sh's group-kill law (the orphan-class
# lesson the G6 record names; see ring.sh's cap for the law text)
cap() { t=$1; shift; RHO_CAP_MAX=14400 "$ROOT/tools/cap.sh" -t "$t" "$@"; }

# the mac seat only (the smoke's leg-4 law: the mac lane needs
# the mac host); the docker linux seats ride a later cut
[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] \
    || { echo "native_ring: SKIP (not darwin/arm64)"; exit 0; }
[ -x ./build/rho-self ] || { echo "native_ring: SKIP (build/rho-self not built)"; exit 0; }
command -v wasmtime >/dev/null 2>&1 \
    || { echo "native_ring: SKIP (no wasmtime)"; exit 0; }

SKIP_CHILD=0
[ "${1:-}" = "--skip-child" ] && SKIP_CHILD=1

HELLO=tests/corpus/001_hello_test.rho
WORK=build/ring
mkdir -p "$WORK"

# ---- boot's own hello (the reference artifact + output) --------------------------------
cap 30 ./build/rho build "$HELLO" -o "$WORK/boot-hello.wasm" \
    || fail "boot hello build"
cap 30 wasmtime run "$WORK/boot-hello.wasm" > "$WORK/boot-hello.out" \
    || fail "boot hello run"

# ---- leg 1: the mirror-native — self UNDER boot builds hello natively ------------------
rm -f "$WORK/hello-src.rho" "$WORK/hello-src.darwin-arm64"
cp "$HELLO" "$WORK/hello-src.rho"
cap 150 env RHO_FUEL=68719476736 ./build/rho-self build "$WORK/hello-src.rho" \
    --target=darwin/arm64 \
    || fail "mirror-native hello build"
[ -s "$WORK/hello-src.darwin-arm64" ] || fail "mirror-native artifact missing"
chmod +x "$WORK/hello-src.darwin-arm64"
cap 20 "$WORK/hello-src.darwin-arm64" > "$WORK/mirror-hello.out"; mrc=$?
cmp -s "$WORK/boot-hello.out" "$WORK/mirror-hello.out" \
    || fail "mirror-native hello output diverges from boot"
[ "$mrc" = 0 ] || fail "mirror-native hello exit $mrc (boot's is 0)"
echo "native_ring leg 1 ok: self (interpreted) -> native hello; stdout + exit == boot"

# ---- leg 2: the native child — the self compiler compiled BY ITSELF --------------------
# built IN PLACE at libs/compiler/zz_selfcli.rho (module resolution
# searches the importer's dir then the root dir — a staged copy
# would not find the compiler's own modules), then the artifact
# parks in build/ (ignored) for --skip-child reuse
CHILD="$WORK/zz_selfcli.darwin-arm64"
if [ "$SKIP_CHILD" = 0 ]; then
    rm -f "$CHILD" libs/compiler/zz_selfcli.darwin-arm64
    # the whole-compiler native codegen — the W.runner fast road
    # rides wasmtime through the runner law (the honest whole-tree
    # walls: ~2 min at the 10-25 tree, ~25-35 min at the 0.4.0
    # tree — session 215's probes, TODO.md's W.runner row);
    # RHO_SELF_RUNNER=interp
    # restores the audited interpreted road, whose own law was:
    # the cap kills wedges, not patience (ring78 measured lowering
    # 1h57m + isel 24m + the emit/write tail ≥1h46m unfinished),
    # and the 0.4.0 relaunch learned the FUEL ceiling binds first —
    # the 46800s release flight died at 2^44 instructions 27
    # minutes PAST its cap (the alarm kills the sh wrapper, the
    # interpreter runs on as the orphan), mid-lower at the last
    # module (isel_emit_arm64, 1815 fns in). RHO_RING2_FUEL rides
    # the interpreted road only (2^46 = 4x headroom over the
    # measured death); the g/w flags ride the wasm lane only, the
    # native path ignores them
    RING2_CAP="${RHO_RING2_CAP:-10800}"
    RING2_FUEL="${RHO_RING2_FUEL:-17592186044416}"
    cap "$RING2_CAP" env RHO_FUEL="$RING2_FUEL" ./build/rho-self build \
        libs/compiler/zz_selfcli.rho --target=darwin/arm64 \
        || fail "native child build (the self compiler compiling itself natively)"
    [ -s libs/compiler/zz_selfcli.darwin-arm64 ] || fail "native child artifact missing"
    mv libs/compiler/zz_selfcli.darwin-arm64 "$CHILD"
fi
[ -s "$CHILD" ] || fail "child artifact missing ($CHILD; --skip-child needs a prior run)"
chmod +x "$CHILD"
echo "native_ring leg 2 ok: the native child exists ($CHILD)"

# ---- leg 3: the native grandchild — the child rebuilds hello to wasm -------------------
# the child reads its request from build/selfcli.txt (the
# language has no argv) and resolves paths from its cwd — the
# repo root, staging inside build/ring (ring.sh's own law)
cp "$HELLO" "$WORK/hello3.rho"
rm -f "$WORK/hello3.wasm"
gfail() { selfcli_release; fail "$*"; }
selfcli_acquire
printf 'build\nbuild/ring/hello3.rho\n' > build/selfcli.txt
cap 900 "$CHILD" > "$WORK/child.out" 2>&1 \
    || { cat "$WORK/child.out"; gfail "native grandchild build"; }
[ -f "$WORK/hello3.wasm" ] || gfail "grandchild artifact missing"
selfcli_release
# determinism across the seat: rebuild the wasm mirror through
# the interpreted self with the SAME request shape (no flags) —
# the bytes must agree
rm -f "$WORK/hello4.rho" "$WORK/hello4.wasm"
cp "$HELLO" "$WORK/hello4.rho"
cap 150 env RHO_FUEL=68719476736 ./build/rho-self build "$WORK/hello4.rho" \
    || fail "wasm mirror rebuild"
cmp -s "$WORK/hello4.wasm" "$WORK/hello3.wasm" \
    || fail "grandchild wasm diverges from the mirror's bytes (the native seat broke determinism)"
cap 30 wasmtime run "$WORK/hello3.wasm" > "$WORK/grand-hello.out" \
    || fail "grandchild hello run"
cmp -s "$WORK/boot-hello.out" "$WORK/grand-hello.out" \
    || fail "grandchild hello output diverges from boot"
echo "native_ring leg 3 ok: the native child rebuilt hello — bytes == the mirror, output == boot"

# ---- leg 4: native-on-native — the child builds hello natively -------------------------
rm -f "$WORK/hello5.rho" "$WORK/hello5.darwin-arm64"
cp "$HELLO" "$WORK/hello5.rho"
selfcli_acquire
printf 'build\nbuild/ring/hello5.rho\nTARGET:darwin/arm64\n' > build/selfcli.txt
cap 900 "$CHILD" > "$WORK/child2.out" 2>&1 \
    || { cat "$WORK/child2.out"; gfail "native-on-native build"; }
[ -s "$WORK/hello5.darwin-arm64" ] || gfail "native-on-native artifact missing"
selfcli_release
chmod +x "$WORK/hello5.darwin-arm64"
cap 20 "$WORK/hello5.darwin-arm64" > "$WORK/n2n-hello.out"; nrc=$?
cmp -s "$WORK/boot-hello.out" "$WORK/n2n-hello.out" \
    || fail "native-on-native hello output diverges from boot"
[ "$nrc" = 0 ] || fail "native-on-native hello exit $nrc"
echo "native_ring leg 4 ok: native-on-native — the child's own native build runs; output + exit == boot"

echo "native_ring: green — self -> native child -> grandchild (wasm bytes == mirror; native-on-native runs); all legs capped"
