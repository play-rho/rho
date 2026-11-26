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
say "opfreq: 4/4 passed (LOCAL_GET $cnt of total $total)"
exit 0
