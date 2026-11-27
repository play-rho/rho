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
# CUT 2 LANDED (this session): the seat was payload_lane's outright
# refusal of generic-instance payloads — elayout_of's unify dropped
# the contribution and every instance-payload enum row (Option[
# Option[T]], every Vec[T].get ret) unified its payload slots at
# lane 0, so the native slot parks moved wide payload words through
# the 32-bit lane. GREEN since the fix; WIRED INTO THE GATE (the
# same commit) — the child is re-minted from the fixed tree and
# byte-agrees with the interpreted reference over the family.
#
# Usage: tools/childcanary.sh [fixture.rho]
#   (default: the three triggers of the family — the loop shape,
#   the collapse shape, and CUT 2's own enum-row shape; a passed
#   fixture probes that one alone)
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
# both roads write build/selfcli.txt — the shared-request lock
# law (sessions 38/49/51, structural) rides every write -> read
# window, this tool is a direct writer exactly like the ring
. "$ROOT/tools/selfcli_lock.sh"
CHILD=build/ring/zz_selfcli.darwin-arm64
# the triggers are regenerated every run: a stale /tmp fixture
# left by an earlier session would silently change what the
# canary measures
F1=/tmp/childcanary_fix_loop.rho
F2=/tmp/childcanary_fix_collapse.rho
F3=/tmp/childcanary_fix_enumrow.rho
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
# CUT 2's own shape (the root cause's direct repro): the enum
# inline row whose payload slot is shared by a u32 field and an
# i64 payload — the ctor-arg literal folds into the consuming op
# and the rebuilt row rides the instance-payload lanes the unify
# must take from the INSTANCE's own row (the defect unified them
# at lane 0 and the native parks truncated: -1)
cat > "$F3" <<'DRV'
enum V {
  R(u32),
  B(i64),
}
fn take(v: V) -> i64 {
  match v {
    V.B(x) => x,
    V.R(_) => 0 as i64,
  }
}
fn main() -> i32 {
  let v = V.B(1152921504606846975);
  printf("{}\n", take(v));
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
  # BOTH roads build the SAME staged path: the artifact embeds
  # the source path in its symbol names, so different staging
  # names can never byte-compare (found at CUT 2's landing — the
  # roads agreed on every value and still differed at the path
  # strings). The interpreted artifact is lifted aside before
  # the child's build overwrites the same stem.
  cp "$fx" build/childcanary_probe.rho
  printf 'build\nbuild/childcanary_probe.rho\nTARGET:darwin/arm64\n' > build/selfcli.txt
  if ! cap 600 env RHO_FUEL=$((1<<46)) ./build/rho run libs/compiler/zz_selfcli.rho > /tmp/childcanary-interp.log 2>&1; then
    echo "childcanary: the interpreted reference build failed:" >&2
    tail -3 /tmp/childcanary-interp.log >&2
    gfail "interpreted road ($nm)"
  fi
  [ -s build/childcanary_probe.darwin-arm64 ] || gfail "no interpreted artifact ($nm)"
  cp build/childcanary_probe.darwin-arm64 /tmp/childcanary-interp.darwin-arm64
  printf 'build\nbuild/childcanary_probe.rho\nTARGET:darwin/arm64\n' > build/selfcli.txt
  if ! cap 300 "$CHILD" > /tmp/childcanary-child.log 2>&1; then
    echo "childcanary: the child build failed:" >&2
    tail -3 /tmp/childcanary-child.log >&2
    gfail "child road ($nm)"
  fi
  [ -s build/childcanary_probe.darwin-arm64 ] || gfail "no child artifact ($nm)"
  if cmp -s /tmp/childcanary-interp.darwin-arm64 build/childcanary_probe.darwin-arm64; then
    echo "childcanary: GREEN ($nm) — the roads agree"
    return 0
  fi
  echo "childcanary: RED ($nm) — the roads diverge (N1.isl-lane's signature; see phase N's row):"
  cmp /tmp/childcanary-interp.darwin-arm64 build/childcanary_probe.darwin-arm64 2>&1 | head -2
  chmod +x build/childcanary_probe.darwin-arm64 2>/dev/null || true
  echo "  child exec:    $(./build/childcanary_probe.darwin-arm64 2>&1 | head -1)"
  echo "  expected:      $(nm_exp)"
  return 1
}
nm_exp() {
  case "$CUR" in
    loop) echo "268435455" ;;
    collapse) echo "268435455" ;;
    enumrow) echo "1152921504606846975" ;;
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
r3=0
if [ -n "$SET2" ]; then
  CUR=enumrow
  probe "$F3" enumrow; r3=$?
fi
selfcli_release
if [ "$r1" = 0 ] && [ "$r2" = 0 ] && [ "$r3" = 0 ]; then
  echo "childcanary: GREEN — the child and the interpreter agree on the const-shift + enum-row family"
  exit 0
fi
exit 1
