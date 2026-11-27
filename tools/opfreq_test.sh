#!/bin/sh
# opfreq_test.sh — PERF I5's op-frequency instrument (the env-gated
# dispatch counter in boot's step): RHO_OP_PROFILE=1 makes every
# interpreted run dump its opcode histogram to stderr at the run's
# end, deterministic per program; the default run prints nothing.
#   row 1  the default run is silent (no RHO_OP_PROFILE) and answers
#   row 2  the profiled run's stderr parses as op rows + a total
#   row 3  two profiled runs are byte-identical (determinism)
#   row 4  the histogram is SANE: the loop fixture's LOCAL_GET row
#          exceeds the trip count and the total equals the row sum
#   row 5  RHO_OP_PAIRS=1 (the pair census): the default run stays
#          silent, the profiled stderr parses as pair rows + a total
#   row 6  the pair table is deterministic (two runs identical)
#   row 7  the census ALGEBRA: a pair's count never exceeds its
#          left op's single-histogram count (both instruments on)
#   row 8  the TRAPPING run's histogram still lands whole (the
#          dump rides the trap road; exit 101 + parseable rows)
#   row 9  the pair census on the trapping run parses whole
#   row 10 the TRACE faithfulness law: the fused arms log their
#          partners verbatim ([lget] count == the profile's row)
#   row 11 the fuel-parity law MEASURED: RHO_NO_FUSE=1 (the
#          negative control) and the fused engine answer the same
#          steps count (RHO_STEPS read-out)
# Exit 0 = all rows green.
set -u
cd "$(dirname "$0")/.."
T=$(mktemp -d /tmp/opfreq.XXXXXX)
trap 'rm -rf "$T"' EXIT
say() { printf 'opfreq: %s\n' "$*"; }
die() { printf 'opfreq: FAIL: %s\n' "$*"; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

printf 'fn main() -> i32 {\n  let mut s: i32 = 0;\n  let mut i: i32 = 0;\n  while i < 10 {\n    s = s + i;\n    i = i + 1;\n  }\n  printf("s={}\\n", s);\n  return 0;\n}\n' > "$T/loop.rho"
cap 60 ./build/rho build "$T/loop.rho" -o "$T/loop.wasm" >/dev/null 2>&1 \
    || die "the fixture did not build"
[ -s "$T/loop.wasm" ] || die "no fixture artifact"

# row 1: silence by default (the instrument is off unless asked).
# the run verb takes the SOURCE — boot compiles it and its own
# engine executes the module in-process, which is the seat the
# instrument counts
cap 30 env -u RHO_OP_PROFILE ./build/rho run "$T/loop.rho" > "$T/out1" 2> "$T/err1" \
    || die "the default run refused"
grep -q '^s=45$' "$T/out1" || die "the default run answers wrong: $(cat "$T/out1")"
[ -s "$T/err1" ] && die "the default run printed to stderr: $(cat "$T/err1")"

# row 2: the profiled run's shape — op rows in opcode order + the total
cap 30 env RHO_OP_PROFILE=1 ./build/rho run "$T/loop.rho" > "$T/out2" 2> "$T/err2" \
    || die "the profiled run refused"
grep -q '^optotal [0-9][0-9]*$' "$T/err2" || die "no optotal row: $(tail -2 "$T/err2")"
grep -cv -e '^op [0-9][0-9]* [0-9][0-9]*$' -e '^optotal [0-9][0-9]*$' "$T/err2" | grep -q '^0$' \
    || die "stray stderr rows: $(head -3 "$T/err2")"

# row 3: determinism — two profiled runs byte-identical
cap 30 env RHO_OP_PROFILE=1 ./build/rho run "$T/loop.rho" > "$T/out3" 2> "$T/err3" \
    || die "the second profiled run refused"
cmp -s "$T/err2" "$T/err3" || die "the histogram is not deterministic"

# row 4: sane counts — the loop fixture's LOCAL_GET row exceeds the
# trip count (the enum index read from wasm.h's own order), and the
# total equals the sum of the rows
lg=$(awk '/typedef enum/,/} WOp/' boot/include/wasm.h \
     | grep -o "OP_[A-Z0-9_]*" | grep -n "OP_LOCAL_GET" | cut -d: -f1)
[ -n "$lg" ] && [ "$lg" -gt 0 ] || die "the opcode index walk failed"
lg=$((lg - 1))
hits=$(grep -c "^op $lg " "$T/err2") || die "no LOCAL_GET row ($lg)"
[ "$hits" = 1 ] || die "the LOCAL_GET row is not unique"
cnt=$(grep "^op $lg " "$T/err2" | awk '{print $3}')
[ "$cnt" -ge 20 ] || die "LOCAL_GET counted $cnt (< the trip floor 20)"
total=$(grep '^optotal ' "$T/err2" | awk '{print $2}')
rows=$(awk '/^op /{s += $3} END{print s}' "$T/err2")
[ "$total" = "$rows" ] || die "the total $total != the row sum $rows"

# row 5: the pair census's shape — RHO_OP_PAIRS=1's stderr parses
# as pair rows + a pairtotal, nothing else (and the default run
# stays silent for it too: one env, one instrument)
cap 30 env -u RHO_OP_PAIRS ./build/rho run "$T/loop.rho" > /dev/null 2> "$T/err5a" \
    || die "the un-paired run refused"
[ -s "$T/err5a" ] && die "the default run printed pairs: $(head -2 "$T/err5a")"
cap 30 env RHO_OP_PAIRS=1 ./build/rho run "$T/loop.rho" > /dev/null 2> "$T/err5" \
    || die "the pair-profiled run refused"
grep -q '^pairtotal [0-9][0-9]*$' "$T/err5" || die "no pairtotal row: $(tail -2 "$T/err5")"
grep -cv -e '^pair [0-9][0-9]* [0-9][0-9]* [0-9][0-9]*$' -e '^pairtotal [0-9][0-9]*$' "$T/err5" \
    | grep -q '^0$' || die "stray pair rows: $(head -3 "$T/err5")"

# row 6: the pair census is deterministic (two runs byte-identical)
cap 30 env RHO_OP_PAIRS=1 ./build/rho run "$T/loop.rho" > /dev/null 2> "$T/err6" \
    || die "the second pair-profiled run refused"
cmp -s "$T/err5" "$T/err6" || die "the pair table is not deterministic"

# row 7: the census ALGEBRA — every pair row's count cannot exceed
# its LEFT op's single-histogram count (a pair fires only when the
# left op fetched), and both instruments together stay consistent:
# the pairtotal cannot exceed the optotal minus the END rows (every
# pair needs a fetch whose next is real or END; the algebra here is
# the cheap half: per-left-op domination)
cap 30 env RHO_OP_PROFILE=1 RHO_OP_PAIRS=1 ./build/rho run "$T/loop.rho" \
    > /dev/null 2> "$T/err7" || die "the both-instruments run refused"
python3 - "$T/err7" <<'PY7' || die "the pair algebra broke"
import sys
ops, pairs = {}, {}
for line in open(sys.argv[1]):
    p = line.split()
    if p[0] == 'op':
        ops[int(p[1])] = int(p[2])
    elif p[0] == 'pair':
        pairs[(int(p[1]), int(p[2]))] = int(p[3])
for (l, r), c in pairs.items():
    if c > ops.get(l, 0):
        print(f"pair {l}->{r} count {c} > left op {l} count {ops.get(l, 0)}")
        sys.exit(1)
PY7
# row 8: the TRAPPING run's histogram still lands whole (the dump
# rides the run tail on the trap road too): a division-by-zero
# fixture exits 101, its stderr carries the defined panic line then
# op rows + a total, nothing else — the instrument's negative-path
# shape (the panic line rides stderr FIRST, the dump at the tail)
printf 'fn main() -> i32 {\n  let mut i: i32 = 0;\n  let mut s: i32 = 3;\n  while i < 5 {\n    s = s / i;\n    i = i + 1;\n  }\n  printf("{}\\n", s);\n  return 0;\n}\n' > "$T/trap.rho"
cap 60 ./build/rho build "$T/trap.rho" -o "$T/trap.wasm" >/dev/null 2>&1 \
    || die "the trap fixture did not build"
cap 30 env RHO_OP_PROFILE=1 ./build/rho run "$T/trap.rho" > "$T/out8" 2> "$T/err8" \
    && die "the trap run exited 0"
[ -s "$T/out8" ] && die "the trap run printed to stdout: $(head -1 "$T/out8")"
grep -q '^panic: division by zero$' "$T/err8" || die "the trap run's panic line is wrong: $(head -1 "$T/err8")"
sed -n '/^panic:/d;p' "$T/err8" > "$T/err8.rows"
grep -q '^optotal [0-9][0-9]*$' "$T/err8.rows" || die "the trap run dumped no total"
grep -cv -e '^op [0-9][0-9]* [0-9][0-9]*$' -e '^optotal [0-9][0-9]*$' "$T/err8.rows" \
    | grep -q '^0$' || die "the trap histogram carries stray rows"
t8=$(grep '^optotal ' "$T/err8.rows" | awk '{print $2}')
r8=$(awk '/^op /{s += $3} END{print s}' "$T/err8.rows")
[ "$t8" = "$r8" ] || die "the trap total $t8 != the row sum $r8"

# row 9: the pair census on the same trapping run parses whole —
# the panic line, then pair rows + a pairtotal
cap 30 env RHO_OP_PAIRS=1 ./build/rho run "$T/trap.rho" > /dev/null 2> "$T/err9" \
    && die "the pair-profiled trap run exited 0"
grep -q '^panic: division by zero$' "$T/err9" || die "the trap pair run lost the panic line"
sed -n '/^panic:/d;p' "$T/err9" > "$T/err9.rows"
grep -q '^pairtotal [0-9][0-9]*$' "$T/err9.rows" || die "the trap pair dump has no total"
grep -cv -e '^pair [0-9][0-9]* [0-9][0-9]* [0-9][0-9]*$' -e '^pairtotal [0-9][0-9]*$' "$T/err9.rows" \
    | grep -q '^0$' || die "the trap pair table carries stray rows"

# row 10: the TRACE faithfulness law — with RHO_TRACE_WASM=1 the
# fused arms log their partners verbatim, so the trace's [lget]
# line count equals the profile's LOCAL_GET row on the same fixture
# (the fusion must not make the trace lie)
lgidx=$(awk '/typedef enum/,/} WOp/' boot/include/wasm.h \
     | grep -o "OP_[A-Z0-9_]*" | grep -n "OP_LOCAL_GET" | cut -d: -f1)
lgidx=$((lgidx - 1))
cap 30 env RHO_TRACE_WASM=1 ./build/rho run "$T/loop.rho" > /dev/null 2> "$T/err10" \
    || die "the traced run refused"
trace_gets=$(grep -c '^\[lget\]' "$T/err10")
prof_gets=$(grep "^op $lgidx " "$T/err2" | awk '{print $3}')
[ "$trace_gets" = "$prof_gets" ] \
    || die "the trace's [lget] count $trace_gets != the profile's LOCAL_GET $prof_gets (the fusion made the trace lie)"

# row 11: the fuel-parity law MEASURED — RHO_NO_FUSE=1 (the
# fusion's negative control) and the fused engine answer the SAME
# steps count on the same fixture: two ops per fused pair burn two
# steps, so the fuel budget's semantics are fusion-invariant
A=$(cap 30 env RHO_NO_FUSE=1 RHO_STEPS=1 ./build/rho run "$T/loop.rho" 2>&1 >/dev/null | grep '^steps ' | awk '{print $2}')
B=$(cap 30 env RHO_STEPS=1 ./build/rho run "$T/loop.rho" 2>&1 >/dev/null | grep '^steps ' | awk '{print $2}')
[ -n "$A" ] && [ -n "$B" ] || die "the steps rows are missing (A='$A' B='$B')"
[ "$A" = "$B" ] || die "fuel parity broke: unfused $A != fused $B"

say "opfreq: 11/11 passed (LOCAL_GET $cnt of total $total, steps $A fused == unfused)"
exit 0
