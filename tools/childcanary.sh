#!/bin/sh
# childcanary.sh — N1.isl-lane's CUT-1 instrument (session 105):
# the parked child vs the interpreted self compiler over the
# const-shift trigger fixtures, byte-compared. The registered
# defect (phase N's N1.isl-lane row): the child's own fold
# truncates const operands of const-shift folds to the
# sign-extended low 32 bits, so the two roads emit DIFFERENT
# bytes for the same fixture — the ring cannot see this (child
# vs child is self-consistent by determinism), this tool can.
#
# RED TODAY (the defect's live signature — per the red-pin law
# a red instrument cannot join the gate): exit 1 with the diff.
# GREEN the day CUT 2 lands the isel fix; wire it into the gate
# in the same commit that turns it green.
#
# Usage: tools/childcanary.sh [fixture.rho] (default: the trigger)
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
# both roads write build/selfcli.txt — the shared-request lock
# law (sessions 38/49/51, structural) rides every write -> read
# window, this tool is a direct writer exactly like the ring
. "$ROOT/tools/selfcli_lock.sh"
CHILD=build/ring/zz_selfcli.mac-arm64
FIX="${1:-/tmp/childcanary_fixture.rho}"
if [ "$#" -eq 0 ]; then
  # the default trigger is regenerated every run: a stale /tmp
  # fixture left by an earlier session would silently change
  # what the canary measures
  cat > "$FIX" <<'DRV'
fn main() -> i32 {
  let mut p: u64 = 1152921504606846975;
  let mut i = 0;
  while i < 1 {
    p = p >> 32;
    i = i + 1;
  }
  printf("{}\n", p);
  return 0;
}
DRV
fi
if [ ! -x "$CHILD" ]; then
  echo "childcanary: no parked child at $CHILD" >&2
  exit 2
fi
mkdir -p build
gfail() { selfcli_release; echo "childcanary: $*" >&2; exit 2; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }
# the interpreted self road (minutes at this size; the audit
# path's fuel law) — its artifact is the correctness reference.
# One hold across both roads: the child reads the same request
# file, and nothing between the builds may interleave a writer
selfcli_acquire
cp "$FIX" build/childcanary_interp.rho
printf 'build\nbuild/childcanary_interp.rho\nTARGET:native-mac-arm64\n' > build/selfcli.txt
if ! cap 600 env RHO_FUEL=$((1<<46)) ./build/rho run libs/compiler/zz_selfcli.rho > /tmp/childcanary-interp.log 2>&1; then
  echo "childcanary: the interpreted reference build failed:" >&2
  tail -3 /tmp/childcanary-interp.log >&2
  gfail "interpreted road"
fi
[ -s build/childcanary_interp.mac-arm64 ] || gfail "no interpreted artifact"
# the child road
cp "$FIX" build/childcanary_child.rho
printf 'build\nbuild/childcanary_child.rho\nTARGET:native-mac-arm64\n' > build/selfcli.txt
if ! cap 300 "$CHILD" > /tmp/childcanary-child.log 2>&1; then
  echo "childcanary: the child build failed:" >&2
  tail -3 /tmp/childcanary-child.log >&2
  gfail "child road"
fi
[ -s build/childcanary_child.mac-arm64 ] || gfail "no child artifact"
selfcli_release
if cmp -s build/childcanary_interp.mac-arm64 build/childcanary_child.mac-arm64; then
  echo "childcanary: GREEN — the child and the interpreter agree on the const-shift fixture"
  exit 0
fi
echo "childcanary: RED — the roads diverge (N1.isl-lane's signature; see phase N's row):"
cmp build/childcanary_interp.mac-arm64 build/childcanary_child.mac-arm64 2>&1 | head -2
chmod +x build/childcanary_child.mac-arm64 2>/dev/null || true
echo "  child exec:    $(./build/childcanary_child.mac-arm64 2>&1 | head -1)"
echo "  expected:      268435455"
exit 1
