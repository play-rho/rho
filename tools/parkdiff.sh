#!/bin/sh
# parkdiff.sh — the fork-road differential, made a standing tool
# (session 109; the instrument session 108 flew by hand for CUT
# 4's registration): park-0 vs park-4 at ONE staging path, both
# roads over COLD stores, the artifacts byte-compared. The laws
# the tool rides: the artifact embeds the source path in its
# symbol names, so both roads build the SAME staged path inside
# one scratch root (CUT 2's landing find); the scratch root is
# staged from git-archive so the pair always measures a named
# tree-ish, never a dirty working tree; both stores are wiped
# between the roads (the cold column — a warm row would make the
# arms' inc conditions differ by construction).
#
# SESSION 109'S VERDICT (the tool's first flights, three arms):
# the +16,384-byte unnamed-region growth registered as CUT 4 did
# NOT reproduce — scratch HEAD, scratch HEAD+probe, and in-repo
# real stores all came back BYTE-IDENTICAL across the park law,
# with the fork real (four wave workers by pid evidence). The
# registration is corrected on the phase-N row; this pair is the
# watch that re-arms at every landing that touches the merge.
#
# Usage: tools/parkdiff.sh [tree-ish] [fixture]
#   tree-ish — what git-archive stages (default HEAD)
#   fixture  — "self" (default): the self tree at tree scale,
#              ~10 min end to end; "smoke": a generated tiny
#              fixture staged into the scratch root, the fast
#              mechanics proof (~5 min — road A still mints the
#              child); any other .rho path
#              RELATIVE to the staged root: used as-is (it must
#              build standalone — the batteries do not)
# Exit: 0 GREEN (byte-identical) / 1 RED (the roads diverge) /
# 2 harness failure. Missing wasmtime/build/rho = SKIP (0).
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
fail() { echo "parkdiff: $*" >&2
  # the named log's tail rides the refusal (the trap would
  # otherwise delete the only evidence)
  for lg in "${W:-/nonexistent}"/*.log; do
    [ -f "$lg" ] || continue
    echo "--- $(basename "$lg") tail:" >&2
    tail -4 "$lg" >&2
  done
  exit 2; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

command -v wasmtime >/dev/null 2>&1 || { echo "parkdiff: SKIP (no wasmtime)"; exit 0; }
[ -x ./build/rho ] || { echo "parkdiff: SKIP (build/rho not built)"; exit 0; }

TREE=${1:-HEAD}
FIXRAW=${2:-self}
W=$(mktemp -d /tmp/rho-parkdiff.XXXXXX) || fail "no scratch root"
trap 'rm -rf "$W"' EXIT
mkdir -p "$W/build" || fail "no build dir"
# the staging law: the pair measures the named tree, and a path
# that exists only in the working tree refuses loudly here
git archive "$TREE" libs std >"$W/stage.tar" 2>/dev/null || fail "git archive $TREE"
tar -x -C "$W" -f "$W/stage.tar" || fail "untar"
rm -f "$W/stage.tar"
[ -f "$W/libs/compiler/zz_selfcli.rho" ] || fail "$TREE has no self tree"
FIX=libs/compiler/zz_selfcli.rho
if [ "$FIXRAW" != "self" ]; then
  if [ "$FIXRAW" = "smoke" ]; then
    # the childcanary loop shape (the proven standalone form): a
    # u64 shift exercises the pool and code seats; generated
    # INTO the scratch root so both roads build the one path
    FIX=build/smoke.rho
    cat >"$W/$FIX" <<'SMOKE'
fn main() -> i32 {
  let mut p: u64 = 1152921504606846975;
  printf("{}\n", p >> 32);
  return 0;
}
SMOKE
  else
    FIX="$FIXRAW"
    [ -f "$W/$FIX" ] || fail "$TREE has no $FIX"
  fi
fi
echo "parkdiff: staged $TREE ($FIX), scratch $W"

# ROAD A — park-0: the wasmtime lane (the sequential lower; the
# registration's own "wasmtime-lane child" anchor). mod.wasm is
# ALWAYS the staged self compiler — the FIX rides the request
# line only (a fixture mod.wasm would run the fixture, not build
# it: the tool's own first-flight catch). Request A1 mints the
# CHILD (the self tree's own artifact — road B's engine in every
# mode); a FIXTURE pair adds request A2 for the compared bytes.
# Every road step runs INSIDE the scratch root (the engine's
# module resolution and the build/selfcli.txt read both ride the
# cwd — bootstrap.sh's own subshell law), and every COMPARED
# build runs over just-wiped stores (the cold column — a warm
# row would make the arms' inc conditions differ by construction)
if ! ( cd "$W" && cap 300 "$ROOT/build/rho" build libs/compiler/zz_selfcli.rho -g -o "$W/mod.wasm" ) >"$W/a-build.log" 2>&1; then
  fail "wasm build refused"
fi
printf 'build\nlibs/compiler/zz_selfcli.rho\nTARGET:darwin/arm64\n' >"$W/build/selfcli.txt"
if ! ( cd "$W" && cap 900 wasmtime run --dir . mod.wasm ) >"$W/a-run.log" 2>&1; then
  fail "wasmtime road refused (self mint)"
fi
CHILD_SRC="$W/libs/compiler/zz_selfcli.rho"
CHILD_ART="${CHILD_SRC%.rho}.darwin-arm64"
[ -s "$CHILD_ART" ] || fail "road A wrote no compiler artifact"
ART="$W/${FIX%.rho}.darwin-arm64"
if [ "$FIX" = "libs/compiler/zz_selfcli.rho" ]; then
  cp "$ART" "$W/a.darwin-arm64" || fail "park A"
else
  rm -rf "$W/build/ck" "$W/build/inc"
  printf 'build\n%s\nTARGET:darwin/arm64\n' "$FIX" >"$W/build/selfcli.txt"
  if ! ( cd "$W" && cap 900 wasmtime run --dir . mod.wasm ) >"$W/a2-run.log" 2>&1; then
    fail "wasmtime road refused (fixture)"
  fi
  [ -s "$ART" ] || fail "road A wrote no fixture artifact"
  cp "$ART" "$W/a.darwin-arm64" || fail "park A"
fi
# ROAD B — park-4 through road A's own compiler artifact, over
# wiped stores (the cold column, both arms); the child IS the
# mint of the same tree, so the pair holds everything but the
# park law constant
cp "$CHILD_ART" "$W/child.darwin-arm64" || fail "park child"
chmod +x "$W/child.darwin-arm64"
codesign -f -s - "$W/child.darwin-arm64" >/dev/null 2>&1 || true
rm -rf "$W/build/ck" "$W/build/inc"
printf 'build\n%s\nTARGET:darwin/arm64\nPARK:4\n' "$FIX" >"$W/build/selfcli.txt"
if ! ( cd "$W" && cap 900 "$W/child.darwin-arm64" ) >"$W/b-run.log" 2>&1; then
  fail "fork road refused"
fi
[ -s "$ART" ] || fail "road B wrote no artifact"

sa=$(stat -f%z "$W/a.darwin-arm64"); sb=$(stat -f%z "$ART")
echo "parkdiff: park-0 $sa bytes / park-4 $sb bytes"
if cmp -s "$W/a.darwin-arm64" "$ART"; then
  echo "parkdiff: GREEN — the roads agree ($TREE)"
  exit 0
fi
echo "parkdiff: RED — the roads diverge (the fork road's signature; see the phase-N row):"
cmp "$W/a.darwin-arm64" "$ART" 2>&1 | head -2
# the gap-drift attribution: which inter-symbol regions grew
# (every fn size named equal is the registration's own claim —
# the drift names the unnamed bytes between the named fns)
if command -v python3 >/dev/null 2>&1; then
  python3 - "$W/a.darwin-arm64" "$ART" <<'PYEOF'
import subprocess, sys
def load(p):
    rows = {}
    order = []
    for ln in subprocess.run(["nm","-n",p],capture_output=True,text=True).stdout.splitlines():
        parts = ln.split()
        if len(parts) >= 3:
            try: v = int(parts[0],16)
            except ValueError: continue
            rows.setdefault(parts[2], v); order.append(parts[2])
    return rows, order
ra,oa = load(sys.argv[1]); rb,ob = load(sys.argv[2])
print(f"  syms A={len(ra)} B={len(rb)} same_set={set(ra)==set(rb)} same_order={oa==ob}")
def gaps(o,r):
    return {o[i]: r[o[i+1]]-r[o[i]] for i in range(len(o)-1)}
ga = gaps(oa,ra); gb = gaps(ob,rb)
d = sorted(((gb[n]-ga[n], n) for n in ga if n in gb and ga[n]!=gb[n]), reverse=True)
print(f"  gap-drift rows: {len(d)}, total {sum(x for x,_ in d)}")
for x,n in d[:15]: print(f"  {x:+8d} after {n}")
PYEOF
fi
exit 1
