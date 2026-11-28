#!/bin/sh
# fmtbatch_test.sh — positive and negative pins for boot's
# `rho --fmtbatch` face (W.R20/I6, the gate's leg-4 seat): the
# walked count demanded whole, the --check drift audit, the mode
# difference (a drifting file is mode-A green and --check red),
# the failure naming, and the usage/empty/missing refusals. Every
# fixture lives in a private temporary directory.
set -u
cd "$(dirname "$0")/.."

[ -x ./build/rho ] || { echo "fmtbatch_test: needs ./build/rho" >&2; exit 1; }

T=$(mktemp -d /tmp/fmtbatch-test.XXXXXX) || exit 1
cleanup() { rm -rf "$T"; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

passed=0
failed=0

pass() {
    passed=$((passed + 1))
    printf 'ok %s - %s\n' "$1" "$2"
}

fail() {
    failed=$((failed + 1))
    printf 'not ok %s - %s\n' "$1" "$2" >&2
}

# expect <name> <want_rc> <needle> [argv...] — anything after the
# needle rides the verb's argv verbatim (the --check flag included)
expect() {
    name=$1
    want_rc=$2
    needle=$3
    shift 3
    out=$(./build/rho --fmtbatch "$@" 2>&1)
    rc=$?
    if [ "$rc" -ne "$want_rc" ] || ! printf '%s\n' "$out" | grep -qF -- "$needle"; then
        fail "$name" "wanted rc=$want_rc and output containing '$needle'; got rc=$rc"
        printf '%s\n' "$out" >&2
        return
    fi
    pass "$name" "rc=$rc, expected output"
}

# the fixtures: one formatted file, one drifting file (a tab the
# formatter replaces), one parse-refusing file
printf 'fn main() -> i32 {\n  return 0;\n}\n' > "$T/good.rho"
printf 'fn main() -> i32 {\n\treturn 0;\n}\n' > "$T/drift.rho"
printf 'fn main( -> i32 {\n' > "$T/bad.rho"

printf '%s\n' "$T/good.rho" > "$T/good.txt"
printf '%s\n\n%s\n' "$T/good.rho" "$T/good.rho" > "$T/blank.txt"
printf '%s\n' "$T/drift.rho" > "$T/drift.txt"
printf '%s\n' "$T/bad.rho" > "$T/bad.txt"
: > "$T/empty.txt"
# the CRLF pin: a list written with \r\n endings walks whole
printf '%s\r\n' "$T/good.rho" > "$T/crlf.txt"

# the green walk names its count whole; the count equals the real
# paths, blank lines are not walks
out=$(./build/rho --fmtbatch "$T/good.txt" 2>&1)
rc=$?
if [ "$rc" -eq 0 ] && [ "$(printf '%s\n' "$out" | grep -c 'fmtbatch: walked 1')" -eq 1 ]; then
    pass "green-walk-count" "rc=0, walked 1"
else
    fail "green-walk-count" "wanted rc=0 and exactly 'fmtbatch: walked 1'; got rc=$rc: $out"
fi
out=$(./build/rho --fmtbatch "$T/blank.txt" 2>&1)
if [ "$?" -eq 0 ] && printf '%s\n' "$out" | grep -qF 'fmtbatch: walked 2'; then
    pass "blank-lines-skipped" "walked 2 of 3 list lines"
else
    fail "blank-lines-skipped" "wanted walked 2"
fi
if ./build/rho --fmtbatch "$T/crlf.txt" >/dev/null 2>&1; then
    pass "crlf-list-tolerated" "rc=0"
else
    fail "crlf-list-tolerated" "wanted rc=0"
fi

# the mode difference: a drifting file formats (mode A green),
# and --check names it (the drift audit red)
if ./build/rho --fmtbatch "$T/drift.txt" >/dev/null 2>&1; then
    pass "drift-mode-a-green" "rc=0"
else
    fail "drift-mode-a-green" "wanted rc=0 (mode A formats, no drift audit)"
fi
expect "drift-check-red" 1 "is not formatted" --check "$T/drift.txt"
expect "drift-failure-named" 1 "fmtbatch: failed: $T/drift.rho" --check "$T/drift.txt"

# a parse-refusing file fails the walk and names its path
expect "parse-fail-named" 1 "fmtbatch: failed: $T/bad.rho" "$T/bad.txt"

# usage and list refusals
out=$(./build/rho --fmtbatch 2>&1)
[ "$?" -eq 2 ] && printf '%s\n' "$out" | grep -qF 'needs a list path' \
    && pass "no-list-refused" "rc=2" \
    || fail "no-list-refused" "wanted rc=2 + 'needs a list path'"
out=$(./build/rho --fmtbatch "$T/good.txt" "$T/good.txt" 2>&1)
[ "$?" -eq 2 ] && printf '%s\n' "$out" | grep -qF 'takes one list path' \
    && pass "two-lists-refused" "rc=2" \
    || fail "two-lists-refused" "wanted rc=2"
expect "missing-list-refused" 2 "cannot read list" "$T/nope.txt"
expect "empty-list-refused" 2 "is empty" "$T/empty.txt"

# a list naming a vanished file fails the walk and names it
printf '%s\n' "$T/vanished.rho" > "$T/vanish.txt"
expect "vanished-file-named" 1 "fmtbatch: failed: $T/vanished.rho" "$T/vanish.txt"

printf 'fmtbatch_test: %d passed, %d failed\n' "$passed" "$failed" >&2
[ "$failed" -eq 0 ]
