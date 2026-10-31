#!/bin/sh
# childcanary.sh — N1.isl-lane's CUT-1 instrument (session 105;
# the two-fixture family + the matrix probe, session 106): the
# parked child vs the interpreted self compiler over the
# const-shift trigger fixtures, artifacts byte-compared. The
# registered defect (phase N's N1.isl-lane row): the child's own
# backend reads a u64 vreg's lane/type at lane 0 on the
# const->binop direct flow, so a big u64 initializer materializes
# as sign_extend_32(low32(v)) (the loop shape) or the whole fold
# collapses with an i32 dst_ty (the straight-line shape) — the
# two roads emit DIFFERENT bytes for the same fixture, and the
# ring cannot see this (child vs child is self-consistent by
# determinism; the interpreted road is the correctness reference).
#
# RED TODAY (the defect's live signature — per the red-pin law
# a red instrument cannot join the gate): exit 1 with the diff.
# GREEN the day CUT 2 lands the lane-seat fix; wire it into the
# gate in the same commit that turns it green.
#
# Usage: tools/childcanary.sh [fixture.rho]
#   (default: BOTH triggers of the family — the loop shape and
#   the collapse shape; a passed fixture probes that one alone)
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
# both roads write build/selfcli.txt — the shared-request lock
# law (sessions 38/49/51, structural) rides every write -> read
# window, this tool is a direct writer exactly like the ring
. "$ROOT/tools/selfcli_lock.sh"
CHILD=build/ring/zz_selfcli.mac-arm64
# the triggers are regenerated every run: a stale /tmp fixture
# left by an earlier session would silently change what the
# canary measures
F1=/tmp/childcanary_fix_loop.rho
F2=/tmp/childcanary_fix_collapse.rho
cat > "$F1" <<'DRV'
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
cat > "$F2" <<'DRV'
fn main() -> i32 {
  let mut p: u64 = 1152921504606846975;
  let mut q: u64 = 32;
  p = p >> q;
  printf("{}\n", p);
  return 0;
}
DRV
if [ "$#" -gt 0 ]; then
  F1="$1"
  SET2=""
else
  SET2="yes"
fi
if [ ! -x "$CHILD" ]; then
  echo "childcanary: no parked child at $CHILD" >&2
  exit 2
fi
mkdir -p build
gfail() { selfcli_release; echo "childcanary: $*" >&2; exit 2; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }
# one fixture down both roads, artifacts byte-compared; the
# interpreted self road (minutes at this size; the audit path's
# fuel law) is the correctness reference. One lock hold across
# every build: the child reads the same request file, and
# nothing between the builds may interleave a writer
probe() {
  fx="$1"
  nm="$2"
  cp "$fx" build/childcanary_interp.rho
  printf 'build\nbuild/childcanary_interp.rho\nTARGET:native-mac-arm64\n' > build/selfcli.txt
  if ! cap 600 env RHO_FUEL=$((1<<46)) ./build/rho run libs/compiler/zz_selfcli.rho > /tmp/childcanary-interp.log 2>&1; then
    echo "childcanary: the interpreted reference build failed:" >&2
    tail -3 /tmp/childcanary-interp.log >&2
    gfail "interpreted road ($nm)"
  fi
  [ -s build/childcanary_interp.mac-arm64 ] || gfail "no interpreted artifact ($nm)"
  cp "$fx" build/childcanary_child.rho
  printf 'build\nbuild/childcanary_child.rho\nTARGET:native-mac-arm64\n' > build/selfcli.txt
  if ! cap 300 "$CHILD" > /tmp/childcanary-child.log 2>&1; then
    echo "childcanary: the child build failed:" >&2
    tail -3 /tmp/childcanary-child.log >&2
    gfail "child road ($nm)"
  fi
  [ -s build/childcanary_child.mac-arm64 ] || gfail "no child artifact ($nm)"
  if cmp -s build/childcanary_interp.mac-arm64 build/childcanary_child.mac-arm64; then
    echo "childcanary: GREEN ($nm) — the roads agree"
    return 0
  fi
  echo "childcanary: RED ($nm) — the roads diverge (N1.isl-lane's signature; see phase N's row):"
  cmp build/childcanary_interp.mac-arm64 build/childcanary_child.mac-arm64 2>&1 | head -2
  chmod +x build/childcanary_child.mac-arm64 2>/dev/null || true
  echo "  child exec:    $(./build/childcanary_child.mac-arm64 2>&1 | head -1)"
  echo "  expected:      $(nm_exp)"
  return 1
}
nm_exp() {
  case "$CUR" in
    loop) echo "268435455" ;;
    collapse) echo "268435455" ;;
    *) echo "(the fixture's own golden)" ;;
  esac
}
CUR=loop
if [ "$#" -gt 0 ]; then
  CUR=arg
fi
selfcli_acquire
if [ "$#" -gt 0 ]; then
  probe "$F1" arg; r1=$?
else
  probe "$F1" loop; r1=$?
fi
r2=0
if [ -n "$SET2" ]; then
  CUR=collapse
  probe "$F2" collapse; r2=$?
fi
selfcli_release
if [ "$r1" = 0 ] && [ "$r2" = 0 ]; then
  echo "childcanary: GREEN — the child and the interpreter agree on the const-shift family"
  exit 0
fi
exit 1
