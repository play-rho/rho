#!/bin/sh
# tools/selfcli_debug_test.sh — the DEBUG:1 vocabulary's own law
# (N1.d2 CUT 3's knob): the three refusal lanes fire BY NAME (the
# wasm lane, the non-build verb, the DEBUG:2 typo) and the knob's
# build lane arms (the 'debug lines' marker) over the sequential
# native road. Rides the selfcli lock (one writer of the request
# file at a time).
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
fail() { echo "SELFCLI-DEBUG FAIL: $*"; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }
. "$ROOT/tools/selfcli_lock.sh"

F=tests/ir/native1.rho

selfcli_acquire
check() { # <want-substring> <args...>
    want="$1"; shift
    { printf "%s\n" "$1"; shift
      for p in "$@"; do case "$p" in
        --target=*) printf "TARGET:%s\n" "${p#--target=}";;
        --debug) printf "DEBUG:1\n";;
        DEBUG:2) printf "DEBUG:2\n";;
        *) printf "%s\n" "$p";;
      esac; done; } > "$ROOT/build/selfcli.txt"
    cap 55 env RHO_FUEL=68719476736 "$ROOT/build/rho" run "$ROOT/libs/compiler/zz_selfcli.rho" > /tmp/scdb.log 2>&1
    rc=$?
    if ! grep -q "$want" /tmp/scdb.log; then
        cat /tmp/scdb.log; selfcli_release; fail "want '$want' (rc=$rc)"
    fi
}

check "DEBUG rides the sequential native lanes only" build "$F" --target=wasm --debug
check "DEBUG rides the build verb only" run "$F" --debug
check "DEBUG takes 1" build "$F" --target=linux/arm64 DEBUG:2
check "native: debug lines" build "$F" --target=linux/arm64 --debug
[ -f "${F%.rho}.linux-arm64" ] || { selfcli_release; fail "the artifact never landed"; }
selfcli_release
echo "selfcli-debug: PASS (the three refusals by name, the lane armed)"
