#!/bin/sh
# diffself.sh — the H0.2 differential runner: compile + run every
# floor program through boot AND through the self-hosted compiler,
# compare stdout + exit (+ the `// expect:` substrings). The floor
# manifest is tests/self/floor.txt — one .rho path per line, '#'
# comments allowed. `--target` parameterizes from day one (wasm is
# the only backend until Phase N: native targets spawn the built
# binary instead of interpreting).
#
# Usage:  tools/diffself.sh [--target wasm] [floor-file]
#         (default floor: tests/self/floor.txt; default target wasm)
#
# Exit 0 = the floor is green (prints it); exit 1 on any divergence
# or refusal. Every leg time-capped. The self side resolves to the
# `rho-self` binary (PATH or ./build/rho-self) — until H1.15 closes
# the pipeline the self side is EXPECTED to be missing: the runner
# reports "self compiler not built yet" and exits 2 (distinguishable
# from a real divergence) so the gate can skip the leg pre-H1.15
# and grow it in after.

set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

TARGET=wasm
FLOOR=tests/self/floor.txt
while [ $# -gt 0 ]; do
    case "$1" in
    --target) TARGET="$2"; shift 2 ;;
    --target=*) TARGET="${1#--target=}"; shift ;;
    -h|--help)
        echo "usage: tools/diffself.sh [--target wasm] [floor-file]"
        exit 0 ;;
    *) FLOOR="$1"; shift ;;
    esac
done

fail() { echo "DIFFSELF FAIL: $*"; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

[ -f "$FLOOR" ] || fail "floor manifest '$FLOOR' not found"
[ "$TARGET" = "wasm" ] || fail "target '$TARGET' does not exist yet (wasm only until Phase N)"

SELF=$(command -v rho-self 2>/dev/null || true)
[ -n "$SELF" ] || [ -x ./build/rho-self ] && SELF=./build/rho-self
if [ -z "$SELF" ]; then
    echo "diffself: self compiler not built yet (expected until H1.15)"
    exit 2
fi

prog_list() {
    sed -e 's/#.*$//' "$FLOOR" | grep -v '^[[:space:]]*$'
}

# THE PRIVATE SCRATCH: this script once wrote fixed /tmp paths, so
# two gate runs in parallel worktrees clobbered each other's captures
# and reported PHANTOM divergences. One directory per run, removed on
# exit; the paths below are the only writers.
SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/diffself.XXXXXX") || exit 1
trap 'rm -rf "$SCRATCH"' EXIT INT TERM

n=0
div=0
for prog in $(prog_list); do
    n=$((n + 1))
    # the row's own // set: overrides ride both sides (H2.1)
    sets=$(sed -n 's/^\/\/ set:[[:space:]]*\([a-zA-Z_][a-zA-Z_0-9]*\)=\([^[:space:]]*\).*/\1=\2/p' "$prog")
    setargs=""
    ssetargs=""
    for kv in $sets; do
        setargs="$setargs --set ${kv%%=*}=${kv#*=}"
        ssetargs="$ssetargs --set=${kv%%=*}=${kv#*=}"
    done
    b_out=$(cap 30 ./build/rho run "$prog" $setargs 2>"$SCRATCH"/b.err)
    b_rc=$?
    # the self leg runs a rho-implemented interpreter under the SAME
    # outer budget — its per-instruction overhead is ~16x, so the
    # harness raises the cap through RHO_FUEL (boot's default 2^32
    # is a spec-silent test-safety cap; the language law is
    # unchanged). Pure-throughput rows (031/wasm) ride Phase N.
    # stderr is CAPTURED (not discarded): must-fail rows ride the
    # floor since session 59, and their diagnostics must appear on
    # the self road too (superdiff's law, ported to the floor)
    s_out=$(cap 150 env RHO_FUEL=68719476736 "$SELF" run "$prog" $ssetargs 2>"$SCRATCH"/s.err)
    s_rc=$?
    if [ "$b_out" != "$s_out" ] || [ "$b_rc" != "$s_rc" ]; then
        echo "divergence: $prog"
        echo "  boot: rc=$b_rc"
        echo "  self: rc=$s_rc"
        printf '%s\n' "$b_out" > "$SCRATCH"/boot.out
        printf '%s\n' "$s_out" > "$SCRATCH"/self.out
        diff "$SCRATCH"/boot.out "$SCRATCH"/self.out \
            | sed 's/^/  /' | head -8
        div=$((div + 1))
        continue
    fi
    # the expect substrings must ride BOTH roads (session 59's
    # floor law, superdiff's own): a must-fail row's diagnostics
    # print on stderr (rho run prints refusals there) — each expect
    # substring is checked against boot's channels AND the self
    # road's, so a self-side wording drift fails the floor here,
    # not only under superdiff
    exp_n=0
    miss_n=0
    b_all="$b_out$(cat "$SCRATCH"/b.err 2>/dev/null)"
    s_all="$s_out$(cat "$SCRATCH"/s.err 2>/dev/null)"
    while IFS= read -r line; do
        exp=$(printf '%s\n' "$line" | sed -n 's/.*\/\/ expect: //p')
        [ -n "$exp" ] || continue
        exp_n=$((exp_n + 1))
        case "$b_all" in
        *"$exp"*) ;;
        *) echo "expect miss (boot): $prog wants '$exp'"; miss_n=$((miss_n + 1)) ;;
        esac
        case "$s_all" in
        *"$exp"*) ;;
        *) echo "expect miss (self): $prog wants '$exp'"; miss_n=$((miss_n + 1)) ;;
        esac
    done < "$prog"
    [ "$miss_n" -eq 0 ] || div=$((div + 1))
done

[ "$n" -gt 0 ] || fail "the floor manifest is empty"
if [ "$div" -ne 0 ]; then
    fail "$div divergence(s) over $n floor program(s)"
fi
echo "diffself: green floor — $n/$n agree (target: $TARGET)"
