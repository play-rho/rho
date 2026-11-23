#!/bin/sh
# bench_gate.sh — the tier-0 budget row (phase-perf §2): n-body +
# json, the rho column only, the median of 7 under ONE clock. The
# budgets live in tools/bench_gate_baseline.txt beside this script,
# never inline (phase-perf §2's own law); the full four-column line
# (rust + v8 twins, the size pins) is tools/bench_line.sh — the
# release cut's instrument, NOT the everyday gate's.
#
# THE CLOCK: the rows sit at tens-to-hundreds of milliseconds, and
# /usr/bin/time -p ticks at 10ms — a 20ms row read as "0.02"
# against a 19ms twin is pure rounding. One python child times all
# 7 runs with perf_counter at 0.01ms resolution and prints the
# median, so the compared digits are the measured ones.
set -u
cd "$(dirname "$0")/.."

RHO=./build/rho
BASE=tools/bench_gate_baseline.txt

die() { echo "bench_gate: $*" >&2; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

[ -x "$RHO" ] || die "needs $RHO (run make first)"
command -v wasmtime >/dev/null 2>&1 || die "needs wasmtime on PATH"
[ -f "$BASE" ] || die "no baseline file ($BASE) — record one before flying the gate"

median7() {
    # $@: the command; prints the median wall MILLISECONDS of 7 runs
    python3 - "$@" <<'PY2'
import subprocess, sys, time, statistics
cmd = sys.argv[1:]
ts = []
for _ in range(7):
    t0 = time.perf_counter()
    subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    ts.append((time.perf_counter() - t0) * 1000.0)
print(f"{statistics.median(ts):.1f}")
PY2
}

WORK=$(mktemp -d /tmp/bench-gate.XXXXXX) || die "mktemp"
trap 'rm -rf "$WORK"' EXIT INT TERM

for b in nbody json; do
    cap 120 "$RHO" build "bench/rho/$b.rho" -o "$WORK/$b.wasm" -O >/dev/null 2>&1 \
        || die "rho build failed: $b"
    # a bench that does not RUN must not time as a fast one: the
    # smoke run is the median's own gate (a silent wasmtime failure
    # would otherwise mediate seven near-zero walls)
    cap 30 wasmtime "$WORK/$b.wasm" >/dev/null 2>&1 \
        || die "the bench does not run: $b"
    ms=$(median7 wasmtime "$WORK/$b.wasm")
    [ -n "$ms" ] || die "the median came back empty: $b"
    budget=$(awk -v b="$b" '$1 == b { print $2; exit }' "$BASE")
    [ -n "$budget" ] || die "no budget row for $b in $BASE"
    printf '  %s: %sms (budget %sms)\n' "$b" "$ms" "$budget"
    awk -v m="$ms" -v B="$budget" -v b="$b" 'BEGIN {
        if (m + 0 > B + 0) {
            printf "BENCH OVER BUDGET: %s %sms > %sms\n", b, m, B
            exit 1
        }
    }' || die "$b regressed past its tier-0 budget"
done
echo "  the tier-0 bench pair sits under its budgets"
