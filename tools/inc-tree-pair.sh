#!/bin/sh
# inc-tree-pair.sh — the incremental store's TREE-SCALE pair
# discipline, as a tool (the sessions' hand-flown TIMING ROW,
# made reproducible — the same law as tools/inc-pair.sh at
# fixture scale, over the compiler's own tree). Four columns on
# one native child, the byte law across all four artifacts:
#   (1) cold  — PARK:4 INC:0, the warm-lower road, store wiped;
#   (2) mint  — the first default build over the empty store:
#               the real warm wave runs, the streams MINT;
#   (3) hit   — the second default build: every cache rides
#               (warm + records + rewrite sidecars + isel
#               fragments), the EDIT-CYCLE number;
#   (4) noscar — records + warm still hit, the TAIL caches
#               erased (rw_* + asm_*): the live rewrite + isel
#               road, isolating the tail caches' saving.
# Every artifact must be byte-identical (the byte law x4); the
# hit column must ride every cache WHOLE (count == total); the
# noscar column must keep the record hits (the tail miss never
# regresses the store's own gate). Wall seconds per column print
# as the TIMING ROW; the store's composition counts after mint.
# Usage: tools/inc-tree-pair.sh [child]   (default: build/ring/zz_selfcli.mac-arm64)
# Column cap (default 900s) via INCTREE_CAP; the whole run is
# ~4x a self build — start it in the background.
set -e
cd "$(dirname "$0")/.."
# the dead ship files ride home before this family owns the
# tree (ships_sweep.sh's law: between families, never mid-flight)
./tools/ships_sweep.sh -q
CHILD="${1:-build/ring/zz_selfcli.mac-arm64}"
if [ ! -x "$CHILD" ]; then
  echo "inc-tree-pair: no native child at $CHILD (mint one: the wasmtime lane)" >&2
  exit 1
fi
SRC=libs/compiler/zz_selfcli.rho
ART=libs/compiler/zz_selfcli.mac-arm64
CAP="${INCTREE_CAP:-900}"
req() { printf '%s\n' "$@" > build/selfcli.txt; }
# a capped foreground run: the watchdog kills the child past the
# cap (a wedge dies, patience doesn't — the ring's own law); the
# tmp dir SURVIVES a failure so the store can be autopsied
fail() { echo "inc-tree-pair: FAIL: $1" >&2; exit 1; }
with_cap() {
  SECS="$1"; shift
  "$@" > /dev/null 2> "$TMP/err" & CPID=$!
  ( sleep "$SECS" && kill -9 "$CPID" 2> /dev/null ) & WPID=$!
  set +e
  wait "$CPID"; RC=$?
  set -e
  kill "$WPID" 2> /dev/null || true
  wait "$WPID" 2> /dev/null || true
  cat "$TMP/err" >&2
  return "$RC"
}
col() { # NAME  extra-setup...
  NAME="$1"; shift
  T0=$(date +%s)
  with_cap "$CAP" "$CHILD" || fail "the $NAME column build"
  T1=$(date +%s)
  cp "$ART" "$TMP/$NAME.bin"
  cp "$TMP/err" "$TMP/$NAME.err"
  eval "${NAME}_SECS=\$((T1 - T0))"
  echo "   $NAME: $((T1 - T0))s"
}
TMP=$(mktemp -d /tmp/inc-tree-pair.XXXXXX)
trap 'rm -rf "$TMP"' EXIT INT TERM
mkdir -p build/inc

echo "== cold (INC:0, the warm-lower road)"
rm -rf build/inc && mkdir -p build/inc
# build/ck is harness-owned (build/inc's own law): the INC:0 road
# skips the check gate whole — it never reads NOR mints the store,
# so whatever store sits there from an earlier run stays untouched
# and the cold bytes must not depend on it (that independence is
# this column's own assertion; the mint column below resets the
# store for its own measurement)
mkdir -p build/ck
req build "$SRC" TARGET:native-mac-arm64 PARK:4 INC:0
col cold

echo "== mint (the empty store mints)"
rm -rf build/ck && mkdir -p build/ck
req build "$SRC" TARGET:native-mac-arm64 PARK:4
col mint
[ -s build/inc/warm ] || fail "no build/inc/warm minted"
[ -s build/inc/manifest ] || fail "no build/inc/manifest minted"
NREC=$(ls build/inc | grep -c '^rec_')
NRW=$(ls build/inc | grep -c '^rw_')
NASM=$(ls build/inc | grep -c '^asm_')
echo "   store: $NREC rec + $NRW rw + $NASM asm + warm + manifest"

echo "== hit (every cache rides)"
req build "$SRC" TARGET:native-mac-arm64 PARK:4
col hit
grep -q "warm-from-cache" "$TMP/hit.err" || fail "the hit column never rode the warm store"
grep -q "ck-from-cache" "$TMP/hit.err" || fail "the hit column never rode the check records (C-2b)"
LOWHIT=$(sed -n 's/.*lower-from-cache (\([0-9]*\) of \([0-9]*\) items).*/\1\/\2/p' "$TMP/hit.err" | tail -1)
RWHIT=$(sed -n 's/.*rewrite-from-cache (\([0-9]*\) of \([0-9]*\) items).*/\1\/\2/p' "$TMP/hit.err" | tail -1)
ISHIT=$(sed -n 's/.*isel-from-cache (\([0-9]*\) of \([0-9]*\) fns).*/\1\/\2/p' "$TMP/hit.err" | tail -1)
[ "${LOWHIT#*/}" = "${LOWHIT%/*}" ] || fail "the hit column did not ride the records whole ($LOWHIT)"
[ "${RWHIT#*/}" = "${RWHIT%/*}" ] || fail "the hit column did not ride the sidecars whole ($RWHIT)"
[ "${ISHIT#*/}" = "${ISHIT%/*}" ] || fail "the hit column did not ride the isel fragments whole ($ISHIT)"
echo "   riding: lower $LOWHIT, rewrite $RWHIT, isel $ISHIT"

echo "== noscar (the tail caches erased, records stay)"
rm -f build/inc/rw_* build/inc/asm_*
req build "$SRC" TARGET:native-mac-arm64 PARK:4
col noscar
grep -q "ck-from-cache" "$TMP/noscar.err" || fail "the noscar column lost the check records (C-2b)"
grep -q "lower-from-cache" "$TMP/noscar.err" || fail "the noscar column lost the record hits"

cmp -s "$TMP/cold.bin" "$TMP/mint.bin" || fail "mint bytes moved (cold vs mint)"
cmp -s "$TMP/mint.bin" "$TMP/hit.bin" || fail "hit bytes moved (mint vs hit)"
cmp -s "$TMP/hit.bin" "$TMP/noscar.bin" || fail "noscar bytes moved (hit vs noscar)"
echo "   bytes identical x4"
SPEED=$(awk "BEGIN{ if ($cold_SECS > 0) printf \"%.1f\", $cold_SECS / ($hit_SECS == 0 ? 1 : $hit_SECS); else print \"n/a\" }")
echo "inc-tree-pair: GREEN — TIMING ROW: cold ${cold_SECS}s / mint ${mint_SECS}s / hit ${hit_SECS}s / noscar ${noscar_SECS}s (the hit road ${SPEED}x over cold; store $NREC rec + $NRW rw + $NASM asm)"
