#!/bin/sh
# fmt_behavior.sh — W.R19's D1 instrument: fmt must preserve
# BEHAVIOR, not just the fixpoint. For every runnable fixture f:
#   run(f)  vs  run(fmt(f))  — stdout AND exit code, byte-exact.
# The comparison is SELF-RELATIVE (the file's own run is the
# oracle; the `// out:` goldens are leg 6's law, not this one), so
# the harness needs no expectation files and admits any runnable
# fixture — including ones whose goldens predate a semantic fix.
#
# The formatted copy is written BESIDE the original (same
# directory) under a .fmtbeh.rho suffix: module resolution is
# importer-dir relative, so a same-dir sibling is the only copy
# that resolves exactly what the original resolves. The suffix
# matches no suite glob (*_test.rho), and every path out cleans
# up after itself.
#
# NOT a gate leg yet (W.R19's own order: A2, A1 land first — the
# census this tool takes is their acceptance evidence; the leg
# joins the gate when the tree answers green, the red-pin law).
set -u
cd "$(dirname "$0")/.."

RHO=./build/rho
export RHO_FUEL=68719476736

die() { echo "fmt_behavior: $*" >&2; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

[ -x "$RHO" ] || die "needs $RHO (run make first)"

WORK=/tmp/fmt-beh
mkdir -p "$WORK"
cleanup() { rm -f tests/*/*.fmtbeh.rho; }
trap cleanup EXIT INT TERM

# the runnable classes: corpus/lang/print/eq/params (the suites
# whose fixtures are programs, not refusal rows); modsys rides its
# own shadow trees and joins when the A-landing's census says so
total=0
kept=0
div=0
skipped=0
bad=0

for f in tests/corpus/*_test.rho tests/lang/*_test.rho \
         tests/print/*_test.rho tests/eq/*_test.rho \
         tests/params/*_test.rho tests/std/*_test.rho; do
    [ -f "$f" ] || continue
    # a refusal fixture refuses at check on BOTH roads — nothing
    # to preserve; the expect-exclusion law (leg 5's own shape)
    if grep -q "^// expect:" "$f" 2>/dev/null; then
        skipped=$((skipped + 1))
        continue
    fi
    total=$((total + 1))
    cp_name=$(dirname "$f")/$(basename "$f" .rho).fmtbeh.rho
    if ! cap 60 "$RHO" fmt "$f" -o "$cp_name" >/dev/null 2>&1; then
        echo "FMT REFUSE: $f"
        bad=$((bad + 1))
        continue
    fi
    a_out=$(cap 60 "$RHO" run "$f" 2>/dev/null); a_rc=$?
    b_out=$(cap 60 "$RHO" run "$cp_name" 2>/dev/null); b_rc=$?
    rm -f "$cp_name"
    if [ "$a_out" = "$b_out" ] && [ "$a_rc" = "$b_rc" ]; then
        kept=$((kept + 1))
    else
        div=$((div + 1))
        echo "DIVERGE: $f (rc $a_rc -> $b_rc)"
    fi
done

echo "fmt-behavior: $kept/$total preserved, $div diverged, $skipped refusal-skipped"
[ "$bad" = 0 ] || die "$bad fixtures refused to format"
# the census mode exits 0 with the divergences listed above (the
# A-landing's evidence); FMT_BEHAVIOR_STRICT=1 makes any divergence
# a failure — the shape the gate leg will take when green
if [ "${FMT_BEHAVIOR_STRICT:-0}" = 1 ] && [ "$div" -gt 0 ]; then
    die "$div fixtures changed behavior across fmt"
fi
exit 0
