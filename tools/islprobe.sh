#!/bin/sh
# islprobe.sh — N1.isl-lane's trigger-matrix probe (session 106, the CUT-1 family):
# compile ONE fixture through the PARKED CHILD (native road, fast)
# and run it — the interpreted road is not needed per variant (the
# expected value is computed by hand; the child's printed value
# names the corruption directly). Rides the selfcli lock (the
# sessions-38/49/51 law — a direct writer exactly like the ring).
# Usage: tools/islprobe.sh <fixture.rho> ; prints "<expected> vs <child>"
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
. "$ROOT/tools/selfcli_lock.sh"
CHILD=build/ring/zz_selfcli.darwin-arm64
FIX="$1"
EXP="$2"
[ -x "$CHILD" ] || { echo "islprobe: no parked child" >&2; exit 2; }
gfail() { selfcli_release; echo "islprobe: $*" >&2; exit 2; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }
selfcli_acquire
cp "$FIX" build/islprobe.rho
printf 'build\nbuild/islprobe.rho\nTARGET:darwin/arm64\n' > build/selfcli.txt
cap 300 "$CHILD" > /tmp/islprobe-child.log 2>&1 || { tail -3 /tmp/islprobe-child.log >&2; gfail "child build"; }
[ -s build/islprobe.darwin-arm64 ] || gfail "no artifact"
selfcli_release
chmod +x build/islprobe.darwin-arm64
out=$(./build/islprobe.darwin-arm64 2>&1 | head -1)
if [ "$out" = "$EXP" ]; then
  echo "OK    $FIX -> $out"
else
  echo "WRONG $FIX -> $out (expected $EXP)"
fi
