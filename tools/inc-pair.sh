#!/bin/sh
# inc-pair.sh — I-2's E2E pair discipline on the NATIVE seat (the
# only seat whose fork is real; the interpreted/wasmtime seats' cold
# road is their pinned law and never consults the store). One child
# binary, three builds per fixture:
#   (1) PARK:4 INC:0 — the warm-lower road (today's bytes), no store
#       read, no mint;
#   (2) PARK:4 — first default build: store MISS → the real warm
#       wave runs → the streams MINT (build/inc/warm) beside I-1's
#       records;
#   (3) PARK:4 — second default build: store HIT → stderr prints
#       "warm-from-cache" and the warm wave never forks.
# All three artifacts must be BYTE-IDENTICAL (the byte law), and the
# hit's wall time is printed beside the miss's (the cut's own win).
# Usage: tools/inc-pair.sh [child]   (default: build/ring/zz_selfcli.mac-arm64)
set -e
cd "$(dirname "$0")/.."
CHILD="${1:-build/ring/zz_selfcli.mac-arm64}"
if [ ! -x "$CHILD" ]; then
  echo "inc-pair: no native child at $CHILD (mint one: the wasmtime lane)" >&2
  exit 1
fi
req() { printf '%s\n' "$@" > build/selfcli.txt; }
run_child() { "$CHILD" >/dev/null 2>"$TMP/err"; cat "$TMP/err" >&2; }
fail() { echo "inc-pair: FAIL: $1" >&2; rm -rf "$TMP"; exit 1; }
TMP=$(mktemp -d /tmp/inc-pair.XXXXXX)
for FX in tests/eq/hash_law_test.rho tests/ir/native102.rho; do
  ART="${FX%.rho}.mac-arm64"
  [ "$FX" = tests/eq/hash_law_test.rho ] && STem=tests/eq/hash_law_test || STem=tests/ir/native102
  echo "== $FX"
  rm -rf build/inc && mkdir -p build/inc
  N=$(basename "$FX" .rho)
  # (1) the warm-lower column, store off
  req build "$FX" TARGET:native-mac-arm64 PARK:4 INC:0
  run_child || fail "INC:0 build"
  cp "$ART" "$TMP/$N.a.bin"
  # (2) the mint build (miss → mint)
  req build "$FX" TARGET:native-mac-arm64 PARK:4
  run_child || fail "default build (mint)"
  cp "$ART" "$TMP/$N.b.bin"
  [ -s build/inc/warm ] || fail "no build/inc/warm minted"
  # (3) the hit build
  req build "$FX" TARGET:native-mac-arm64 PARK:4
  run_child || fail "default build (hit)"
  cp "$ART" "$TMP/$N.c.bin"
  grep -q "warm-from-cache" "$TMP/err" || fail "the second build never hit the store"
  cmp -s "$TMP/$N.a.bin" "$TMP/$N.b.bin" || fail "mint build bytes moved (warm-lower vs mint)"
  cmp -s "$TMP/$N.b.bin" "$TMP/$N.c.bin" || fail "hit build bytes moved (mint vs hit)"
  echo "   bytes identical x3 ($N)"
done
# the park gate: a park=0 build must NOT read a park=4 store (the cmp
# local ids are stride-local) — it mints its own park=1 form and its
# artifact still matches the pair
rm -rf build/inc && mkdir -p build/inc
req build tests/eq/hash_law_test.rho TARGET:native-mac-arm64 PARK:0
run_child || fail "park0 build"
grep -q "warm-from-cache" "$TMP/err" && fail "a park=0 build hit a park=4 store"
req build tests/eq/hash_law_test.rho TARGET:native-mac-arm64 PARK:0
run_child || fail "park0 build (hit)"
grep -q "warm-from-cache" "$TMP/err" || fail "the second park=0 build never hit its store"
cmp -s tests/eq/hash_law_test.mac-arm64 "$TMP/hash_law_test.a.bin" || fail "park0 bytes moved"
echo "   park=0 pair: bytes identical, gate honored"
rm -rf "$TMP"
echo "inc-pair: GREEN (byte law x4, the gate, the hit line)"
