#!/bin/sh
# inc-tree-edit.sh — THE EDIT-CYCLE TIMING ROW at tree scale (C-4's
# own seat, check-cache.md §6): the dev loop itself, measured — one
# fn-body edit in the ROOT module over a warm store, every cache
# riding, the byte law against a cold build of the SAME edited tree.
#   warm  — a default build over the standing store (the flight
#           starts from a full hit; a stale store self-heals here);
#   edit  — zz_selfcli.rho's split_lines body edit (one token,
#           iface-neutral, the ROOT module only — no consumer
#           exists), restored by the EXIT trap whatever happens;
#   cycle — the timed default build over the edited tree: the
#           root's ck record misses (its src digest moved) and
#           re-mints, every other module hits and REBINDS; the
#           root's lower/isel records miss, everything else rides
#           whole; ck-from-cache must read (N-1 of N);
#   cold  — INC:0 with BOTH stores wiped over the EDITED tree;
#           the artifact must be byte-identical to the cycle's
#           (the byte law over the edit itself).
# Wall seconds print as THE EDIT-CYCLE TIMING ROW (the ledger
# check-cache.md §4 carries; the acceptance bar is the dev seat's).
# Usage: tools/inc-tree-edit.sh [child]  (default: build/ring/zz_selfcli.darwin-arm64)
set -e
cd "$(dirname "$0")/.."
# the dead ship files ride home before this family owns the
# tree (ships_sweep.sh's law: between families, never mid-flight)
./tools/ships_sweep.sh -q
CHILD="${1:-build/ring/zz_selfcli.darwin-arm64}"
if [ ! -x "$CHILD" ]; then
  echo "inc-tree-edit: no native child at $CHILD (mint one: tools/bootstrap.sh)" >&2
  exit 1
fi
SRC=libs/compiler/zz_selfcli.rho
NEEDLE='piece[len(piece) - 1] == 13 {'
SWAP='piece[len(piece) - 1] == 13 as u8 {'
CAP="${INCTREE_CAP:-900}"
req() { printf '%s\n' "$@" > build/selfcli.txt; }
fail() { echo "inc-tree-edit: FAIL: $1" >&2; exit 1; }
with_cap() {
  SECS="$1"; shift
  "$@" > /dev/null 2> "$TMP/err" & CPID=$!
  ( sleep "$SECS" && kill -9 "$CPID" 2> /dev/null ) & WPID=$!
  set +e
  wait "$CPID"; RC=$?
  set -e
  kill "$WPID" 2>/dev/null || true
  wait "$WPID" 2>/dev/null || true
  cat "$TMP/err" >&2
  return "$RC"
}
col() { # NAME — T0 must already hold the column's start
  NAME="$1"
  T1=$(date +%s)
  cp libs/compiler/zz_selfcli.darwin-arm64 "$TMP/$NAME.bin" 2>/dev/null || true
  cp "$TMP/err" "$TMP/$NAME.err"
  echo "   $NAME: $((T1 - T0))s"
}
TMP=$(mktemp -d /tmp/inc-tree-edit.XXXXXX)
ORIG="$TMP/zz_selfcli.orig.rho"
cp "$SRC" "$ORIG"
restore() { cp "$ORIG" "$SRC"; rm -rf "$TMP"; }
trap restore EXIT INT TERM
mkdir -p build/inc build/ck

echo "== warm (the standing store, full hit or self-healed)"
req build "$SRC" TARGET:darwin/arm64 PARK:4
T0=$(date +%s)
with_cap "$CAP" "$CHILD" || fail "the warm column build"
col warm
grep -q "ck-from-cache" "$TMP/warm.err" || fail "the warm column never rode the check records"

echo "== edit (the root's split_lines body, one token)"
python3 - "$SRC" "$NEEDLE" "$SWAP" <<'PY'
import sys
p, needle, swap = sys.argv[1:4]
s = open(p).read()
if s.count(needle) != 1:
    print(f"inc-tree-edit: the needle appears {s.count(needle)} times (want 1)", file=sys.stderr)
    sys.exit(1)
open(p, "w").write(s.replace(needle, swap))
PY

echo "== cycle (the edit itself, every cache riding)"
T0=$(date +%s)
with_cap "$CAP" "$CHILD" || fail "the cycle column build"
col cycle
grep -q "ck-from-cache" "$TMP/cycle.err" || fail "the cycle column never rode the check records"
CKHIT=$(sed -n 's/.*ck-from-cache (\([0-9]*\) of \([0-9]*\) modules).*/\1\/\2/p' "$TMP/cycle.err" | tail -1)
[ -n "$CKHIT" ] || fail "the cycle column printed no ck meter"
[ "${CKHIT#*/}" -gt "${CKHIT%/*}" ] || fail "the edit missed nothing ($CKHIT) — the needle never moved the root's key"
[ "$((${CKHIT#*/} - ${CKHIT%/*}))" = "1" ] || fail "the edit missed more than the root ($CKHIT)"

echo "== cold (INC:0, both stores wiped, over the EDITED tree)"
rm -rf build/inc build/ck && mkdir -p build/inc build/ck
req build "$SRC" TARGET:darwin/arm64 PARK:4 INC:0
T0=$(date +%s)
with_cap "$CAP" "$CHILD" || fail "the cold column build"
col cold

cmp -s "$TMP/cycle.bin" "$TMP/cold.bin" || fail "cycle bytes moved (the edit's own byte law)"
echo "inc-tree-edit: GREEN — EDIT-CYCLE TIMING ROW: warm/cycle/cold above; ck $CKHIT, bytes identical over the edit"
