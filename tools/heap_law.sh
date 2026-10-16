#!/bin/sh
# heap_law.sh — THE UNSIGNED HEAP LAW's positive proof (session
# 57): a program whose TOTAL heap crosses 2^31 must run clean on
# both roads (interp + wasmtime) — before the law, the signed
# grow math flipped `need` negative past 2^31, skipped the grow,
# and the handed-out block wrote one-past-the-end (an OOB trap at
# exactly `linear memory of size`, not the defined panic; the
# child-scale self build died there on both roads).
#
# The probe holds 34 x 64 MiB = 2.1 GiB in live blocks (crossing
# the flip point with margin); the blocks stay UNTOUCHED after
# their header writes, so committed-but-unread pages stay lazy
# and the run is cheap on RSS where the host allows it. Too heavy
# for a suite row on the interpreted lane (the fuel budget), and
# RAM-gated here: SKIP below 6 GiB of host memory.
#
# Usage: tools/heap_law.sh   (no arguments; time-capped per leg)
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

fail() { echo "HEAP LAW FAIL: $*"; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

[ -x ./build/rho ] || { echo "heap_law: SKIP (build/rho not built)"; exit 0; }
command -v wasmtime >/dev/null 2>&1 \
    || { echo "heap_law: SKIP (no wasmtime)"; exit 0; }

ram=$(sysctl -n hw.memsize 2>/dev/null || echo 0)
[ "$ram" -ge 6442450944 ] \
    || { echo "heap_law: SKIP (host RAM ${ram}B below the 6 GiB gate)"; exit 0; }

PROBE=build/mirror/heaplaw_probe.rho
mkdir -p build/mirror
cat > "$PROBE" <<'EOF'
use std.collections.ByteBuf;
use std.collections.Vec;
fn main() -> i32 {
  let mut held = Vec[ByteBuf] { buf: [], n: 0 };
  let mut i: i64 = 0;
  while i < 34 {
    held.push(ByteBuf.with_capacity(67108864));
    printf("held {} x 64MiB\n", i + 1);
    i = i + 1;
  }
  printf("past 2^31 ok\n");
  return 0;
}
EOF

# leg 1: the wasm road under the strict engine
cap 120 ./build/rho build "$PROBE" -o build/mirror/heaplaw_probe.wasm \
    || fail "probe build"
cap 120 wasmtime run build/mirror/heaplaw_probe.wasm > build/mirror/heaplaw-wasm.out \
    || fail "the wasm road refused past 2^31"
grep -q "past 2^31 ok" build/mirror/heaplaw-wasm.out \
    || fail "the wasm road did not reach the crossing"

# leg 2: the interpreted road (the fuel budget of a 2.1 GiB
# workload needs the raised budget — the ring's own law)
cap 300 env RHO_FUEL=68719476736 ./build/rho run "$PROBE" \
    > build/mirror/heaplaw-interp.out \
    || fail "the interp road refused past 2^31"
grep -q "past 2^31 ok" build/mirror/heaplaw-interp.out \
    || fail "the interp road did not reach the crossing"

echo "heap_law: green — a 2.1 GiB total heap runs clean on both roads (the unsigned law)"
