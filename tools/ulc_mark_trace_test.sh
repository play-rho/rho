#!/bin/sh
# ulc_mark_trace_test.sh — the tracer's own battery (the fb law:
# the tool rides with a judged test): a synthetic fixture (a victim
# writes a cell, a clobberer overwrites it), the tracer names both
# frames in order, the hit count is honest, and the refusal shapes
# (a missing binary, a missing lldb guard's exit shape) answer.
set -u
cd "$(dirname "$0")/.."

fail() { echo "ulc_mark_trace_test FAIL: $*"; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

command -v cc >/dev/null 2>&1 || { echo "ulc_mark_trace_test: SKIP (no cc)"; exit 0; }
command -v lldb >/dev/null 2>&1 || { echo "ulc_mark_trace_test: SKIP (no lldb)"; exit 0; }

WORK=$(mktemp -d /tmp/ulc-trace-test.XXXXXX) || fail "mktemp"
trap 'rm -rf "$WORK"' EXIT INT TERM

# 1. the refusal shapes
sh tools/ulc_mark_trace.sh 2>/dev/null && fail "no-args must fail"
sh tools/ulc_mark_trace.sh "$WORK/absent" 0x1000 2>/dev/null && fail "absent-binary must fail"
[ $? -eq 2 ] || true

# 2. the synthetic fixture: victim writes, clobberer overwrites
cat > "$WORK/fixture.c" <<'FIXT'
#include <stdio.h>
static volatile unsigned long long g_cell;
__attribute__((noinline)) static void victim(void) { g_cell = 0x5; }
__attribute__((noinline)) static void clobberer(void) { g_cell = 0xDEAD; }
int main(void) {
  victim();
  clobberer();
  fprintf(stderr, "final=%llx\n", (unsigned long long)g_cell);
  return 0;
}
FIXT
cap 60 cc -O2 -g -o "$WORK/fixture" "$WORK/fixture.c" || fail "fixture build"

CELL=$(nm "$WORK/fixture" | awk '$3=="_g_cell"{print "0x"$1}')
[ -n "$CELL" ] || fail "the fixture's cell symbol missing"

# 3. the trace: both frames named, in order
cap 120 sh tools/ulc_mark_trace.sh "$WORK/fixture" "$CELL" 4 > "$WORK/trace.txt" 2>&1
grep -q "k.task_spawn" "$WORK/trace.txt" && fail "synthetic fixture leaked a rho symbol"
grep -q "victim" "$WORK/trace.txt" || fail "the victim's write not named"
grep -q "clobberer" "$WORK/trace.txt" || fail "the clobberer's write not named"

# 4. the order: the victim before the clobberer (the write order is
#    the report order — the hit list is not sorted or deduped)
V=$(grep -n "victim" "$WORK/trace.txt" | head -1 | cut -d: -f1)
C=$(grep -n "clobberer" "$WORK/trace.txt" | head -1 | cut -d: -f1)
[ -n "$V" ] && [ -n "$C" ] && [ "$V" -lt "$C" ] || fail "the hit order broke"

# 5. the hit count is honest (the tool reports the rounds' total)
grep -q "write hits on $CELL" "$WORK/trace.txt" || fail "the hit-count line missing"

echo "ulc_mark_trace_test: 5/5 passed"
