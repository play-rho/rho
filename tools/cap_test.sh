#!/bin/sh
# cap_test.sh — the rows for tools/cap.sh (the anti-infinite-loop
# wrapper). Every row is itself time-bounded by construction: the
# longest is the timeout row at cap 2 plus grace, a few seconds.
#
#   1 rc passthrough (7 in, 7 out)
#   2 timeout: a 30s sleep under cap 2 dies with rc 124, fast
#   3 group kill: grandchildren die with the runner (no orphans)
#   4 stdout and stderr both pass through
#   5 the cap domain is refused outside 1..60 (0, 61, junk)
#   6 RHO_CAP_MAX admits a raised cap (90 under 120) and it passes through
#   7 a bad RHO_CAP_MAX refuses even for a small cap (junk, 0, 20000)
#   8 a timeout under the raised knob still answers 124 fast
#
# Output: one ok/FAIL line per row, then N/M passed; nonzero exit
# on any FAIL.

cd "$(dirname "$0")" || exit 71
pass=0; tot=0

row() { tot=$((tot+1)); if [ "$1" = 0 ]; then pass=$((pass+1)); echo "ok $tot - $2";
else echo "FAIL $tot - $2"; fi }

# ---- 1: rc passthrough ---------------------------------------------------------------
out=$(./cap.sh -t 10 sh -c 'exit 7' 2>/dev/null); rc=$?
[ "$rc" -eq 7 ]; row $? "rc passthrough (want 7, got $rc)"

# ---- 2: timeout -> 124, fast ---------------------------------------------------------
t0=$(date +%s)
./cap.sh -t 2 sh -c 'sleep 30' >/dev/null 2>&1; rc=$?
t1=$(date +%s); wall=$((t1 - t0))
[ "$rc" -eq 124 ] && [ "$wall" -le 6 ]; row $? "timeout rc 124 within bound (rc $rc, ${wall}s)"

# ---- 3: group kill -------------------------------------------------------------------
./cap.sh -t 2 sh -c 'sleep 9871 & sleep 9871 & sleep 9872 & wait' >/dev/null 2>&1
rc=$?
sleep 1
n=$(pgrep -f 'sleep 987[12]' | wc -l | tr -d ' ')
[ "$rc" -eq 124 ] && [ "$n" -eq 0 ]; row $? "group kill leaves no orphans (rc $rc, $n left)"

# ---- 4: stream passthrough -----------------------------------------------------------
o=$(mktemp); e=$(mktemp)
./cap.sh -t 10 sh -c 'echo out-line; echo err-line >&2' >"$o" 2>"$e"; rc=$?
grep -q 'out-line' "$o" && grep -q 'err-line' "$e" && [ "$rc" -eq 0 ]
row $? "stdout+stderr passthrough (rc $rc)"; rm -f "$o" "$e"

# ---- 5: cap domain -------------------------------------------------------------------
# the DEFAULT domain's own law: the knob cleared per probe (an
# ambient RHO_CAP_MAX from the caller must never widen this row —
# the gate's legs are caller-env deterministic; empty matches
# cap.sh's unset case)
RHO_CAP_MAX= ./cap.sh -t 0 true >/dev/null 2>&1; r1=$?
RHO_CAP_MAX= ./cap.sh -t 61 true >/dev/null 2>&1; r2=$?
RHO_CAP_MAX= ./cap.sh -t junk true >/dev/null 2>&1; r3=$?
[ "$r1" -eq 64 ] && [ "$r2" -eq 64 ] && [ "$r3" -eq 64 ]
row $? "cap domain refused outside 1..60 ($r1/$r2/$r3)"

# ---- 6: the raised knob admits a milestone cap ---------------------------------------
RHO_CAP_MAX=120 ./cap.sh -t 90 sh -c 'exit 5' >/dev/null 2>&1; rc=$?
[ "$rc" -eq 5 ]; row $? "RHO_CAP_MAX admits the raised cap (want 5, got $rc)"

# ---- 7: a bad knob refuses even for a small cap --------------------------------------
RHO_CAP_MAX=junk ./cap.sh -t 10 true >/dev/null 2>&1; k1=$?
RHO_CAP_MAX=0 ./cap.sh -t 10 true >/dev/null 2>&1; k2=$?
RHO_CAP_MAX=20000 ./cap.sh -t 10 true >/dev/null 2>&1; k3=$?
[ "$k1" -eq 64 ] && [ "$k2" -eq 64 ] && [ "$k3" -eq 64 ]
row $? "bad RHO_CAP_MAX refused ($k1/$k2/$k3)"

# ---- 8: the timeout law holds under the raised knob ----------------------------------
t0=$(date +%s)
RHO_CAP_MAX=120 ./cap.sh -t 2 sh -c 'sleep 30' >/dev/null 2>&1; rc=$?
t1=$(date +%s); wall=$((t1 - t0))
[ "$rc" -eq 124 ] && [ "$wall" -le 6 ]; row $? "timeout rc 124 under the knob (rc $rc, ${wall}s)"

echo "$pass/$tot passed"
[ "$pass" -eq "$tot" ]
