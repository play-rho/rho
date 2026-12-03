#!/bin/sh
# cap.sh — run a command under a hard wall-clock cap (default 60s,
# never more: the anti-infinite-loop law for every dev command and
# test run). On expiry the command's whole PROCESS GROUP is
# terminated (TERM, then KILL 1s later), so a wedged runner cannot
# leak children. Exit status: the command's own rc, or 124 on
# timeout (the timeout names the command on stderr).
#
# The command is seated as its own process-group leader via perl's
# setpgrp before exec — the same perl the gate's cap() already
# depends on — so the group kill reaches grandchildren even though
# macOS ships no setsid(1).
#
# Usage: cap.sh [-t secs] cmd [args...]   (1 <= secs <= $MAX, 60
# unless RHO_CAP_MAX raises it)
#
# RHO_CAP_MAX — the explicit milestone knob (W.runner's flight
# lesson, 2026-12-04): the ring legs' big caps rode bare
# alarm+exec wrappers whose expiry killed only the sh wrapper and
# ORPHANED the leg's wasmtime runner (the exact class the G6
# record names from the 2026-11-23 interpreted flight). The
# milestone scripts raise this knob (1..14400) so their legs can
# run long UNDER the group-kill law; unset it stays 60 and the
# anti-infinite-loop dev law holds. A bad knob value refuses
# (exit 64) — a typo must never silently widen the law.
# Tested by tools/cap_test.sh.

MAX=60
case "${RHO_CAP_MAX-}" in
    '') ;;
    *[!0-9]*) echo "cap.sh: bad RHO_CAP_MAX: $RHO_CAP_MAX" >&2; exit 64 ;;
    *) [ "$RHO_CAP_MAX" -ge 1 ] && [ "$RHO_CAP_MAX" -le 14400 ] || {
           echo "cap.sh: RHO_CAP_MAX must be 1..14400 (got $RHO_CAP_MAX)" >&2; exit 64; }
       MAX=$RHO_CAP_MAX ;;
esac
t=$MAX
if [ "${1-}" = "-t" ]; then
    t=${2-}
    shift 2
fi
case "$t" in
    ''|*[!0-9]*) echo "cap.sh: bad cap: $t" >&2; exit 64 ;;
esac
[ "$t" -ge 1 ] && [ "$t" -le "$MAX" ] || {
    echo "cap.sh: cap must be 1..$MAX seconds (got $t)" >&2; exit 64; }
[ "$#" -gt 0 ] || { echo "usage: cap.sh [-t secs] cmd [args...]" >&2; exit 64; }

mk=$(mktemp) || exit 71

perl -e 'setpgrp(0,0) or die "setpgrp: $!\n"; exec @ARGV' "$@" &
pid=$!

# watchdog: on expiry mark the timeout, then take down the group
# (TERM, 1s grace, KILL); the marker file disambiguates a
# watchdog TERM from a command that died by its own signal.
# Stream-silent by design: the watchdog and its sleeps hold NO fd
# on the command's stdout/stderr — otherwise a killed watchdog's
# orphaned sleep keeps a downstream pipe open for up to t seconds
# after cap.sh itself has exited (the row-1 lesson: the test
# script's pipeline stalled 10s past every quick command)
(
    sleep "$t"
    echo t > "$mk"
    kill -TERM -- "-$pid" 2>/dev/null
    sleep 1
    kill -KILL -- "-$pid" 2>/dev/null
) >/dev/null 2>&1 &
wd=$!

wait "$pid" 2>/dev/null
rc=$?
kill -TERM "$wd" 2>/dev/null
wait "$wd" 2>/dev/null

if [ -s "$mk" ]; then
    rm -f "$mk"
    echo "cap.sh: TIMEOUT after ${t}s: $*" >&2
    exit 124
fi
rm -f "$mk"
exit "$rc"
