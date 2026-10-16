#!/bin/sh
# class_ladder.sh — THE CLASS LADDER's reuse proof (session 57):
# the free lists climb to 2 MiB (35 classes; before the cut the
# table stopped at 2048 — every block past 2 KiB was over-class,
# its death leaked, every growth-rung bumped fresh). The probe
# churns 4096 x 1 MiB = 4 GiB through ONE class with a two-block
# live set: under the ladder every round recycles the prior
# round's death (the bump peaks ~base + one class block); under
# the old 15-class table the same probe climbed to the 4 GiB
# wasm32 ceiling and refused with the defined OOM panic — proved
# red on a scratch 15-class boot build before the cut landed.
#
# wasm road only, like corpus 095's note: the interpreted road
# has no wasm32 ceiling (a C host heap) so the OOM differential
# cannot fire there; its ladder semantics ride corpus 096.
#
# Usage: tools/class_ladder.sh   (no arguments; time-capped)
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

fail() { echo "CLASS LADDER FAIL: $*"; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

[ -x ./build/rho ] || { echo "class_ladder: SKIP (build/rho not built)"; exit 0; }
command -v wasmtime >/dev/null 2>&1 \
    || { echo "class_ladder: SKIP (no wasmtime)"; exit 0; }

PROBE=build/mirror/ladder_probe.rho
mkdir -p build/mirror
cat > "$PROBE" <<'EOF'
// 4 GiB of churn through class 33 (1 MiB payload, 1.5 MiB
// block): each round's death is the next round's block
fn churn(cap: usize, seed: u8) -> i32 {
  let c = make([]u8, cap, seed);
  if c[0] != seed || c[cap / 2] != seed || c[cap - 1] != seed {
    return 1;
  }
  return 0;
}
fn main() -> i32 {
  let mut i: i32 = 0;
  while i < 4096 {
    if churn(1048576, (i % 251) as u8) != 0 {
      printf("corrupt at {}\n", i);
      return 1;
    }
    if i % 1024 == 0 {
      printf("round {}\n", i);
    }
    i = i + 1;
  }
  printf("4 GiB churn recycled\n");
  return 0;
}
EOF

cap 120 ./build/rho build "$PROBE" -o build/mirror/ladder_probe.wasm \
    || fail "probe build"
cap 300 wasmtime run build/mirror/ladder_probe.wasm \
    > build/mirror/ladder.out || fail "the wasm road refused the churn"
grep -q "4 GiB churn recycled" build/mirror/ladder.out \
    || fail "the probe did not complete its rounds"

echo "class_ladder: green — 4 GiB of one-class churn runs on a flat heap (the ladder recycles)"
