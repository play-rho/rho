#!/bin/sh
# stdcov_test.sh — the rows for tools/stdcov.py (the std pub-API
# coverage census). The tool takes --root; the miniature rows ride
# a two-fn std package, the real rows fly the checkout.
#
#   1  real tree green: every pub fn named or excluded
#   2  real tree: two runs byte-identical (determinism)
#   3  mini tree green: named + excluded rows both lawful
#   4  uncovered trips and names the pub fn
#   5  stale exclusion trips (the corpus began naming it)
#   6  missing std/ tree is a loud parse error (rc 2)
#
# Output: one ok/FAIL line per row, then N/M passed; nonzero exit
# on any FAIL.

cd "$(dirname "$0")/.." || exit 71
pass=0; tot=0

row() { tot=$((tot+1)); if [ "$1" = 0 ]; then pass=$((pass+1)); echo "ok $tot - $2";
else echo "FAIL $tot - $2"; fi }

# ---- the mini tree: one package, two pub fns, one named ----
mini_tree() {
    rm -rf "$1"
    mkdir -p "$1/std/x" "$1/tests/lang"
    printf 'pub fn alpha() -> i32 {\n  return 1;\n}\n\npub fn beta() -> i32 {\n  return 2;\n}\n' > "$1/std/x/lib.rho"
    printf '// exit: 0\n// out: 1\nfn main() -> i32 {\n  printf("{}\\n", alpha());\n  return 0;\n}\n' > "$1/tests/lang/a_test.rho"
}

sc() { if [ -n "${2-}" ]; then set -- --root "$1" --exclude "$2"; else set -- --root "$1"; fi
    python3 tools/stdcov.py "$@" 2>&1; }

# ---- 1: the real tree is green ------------------------------------------------
python3 tools/stdcov.py > /tmp/sco_t1.log 2>&1; rc=$?
grep -q '^verdict: ok$' /tmp/sco_t1.log \
    && grep -q '^uncovered (a pub fn no test names): none$' /tmp/sco_t1.log \
    && [ "$rc" -eq 0 ]
row $? "real tree green (rc $rc)"

# ---- 2: determinism --------------------------------------------------------------
python3 tools/stdcov.py > /tmp/sco_t2a.log 2>&1
python3 tools/stdcov.py > /tmp/sco_t2b.log 2>&1
cmp -s /tmp/sco_t2a.log /tmp/sco_t2b.log
row $? "two runs byte-identical"

# ---- 3: mini tree green ------------------------------------------------------------
T=/tmp/sco_mini
mini_tree "$T"
sc "$T" 'x:beta' > /tmp/sco_t3.log 2>&1; rc=$?
grep -q '^verdict: ok$' /tmp/sco_t3.log \
    && grep -q ' 1 excluded (registered)' /tmp/sco_t3.log && [ "$rc" -eq 0 ]
row $? "mini tree green: named + excluded lawful (rc $rc)"

# ---- 4: uncovered trips --------------------------------------------------------------
mini_tree "$T"
sc "$T" > /tmp/sco_t4.log 2>&1; rc=$?
grep -q '^uncovered (a pub fn no test names): 1$' /tmp/sco_t4.log \
    && grep -q '  x:beta' /tmp/sco_t4.log && [ "$rc" -eq 1 ]
row $? "uncovered trips and names the pub fn (rc $rc)"

# ---- 5: stale exclusion trips -----------------------------------------------------------
mini_tree "$T"
printf '// exit: 0\nfn main() -> i32 {\n  return beta();\n}\n' > "$T/tests/lang/b_test.rho"
sc "$T" 'x:beta' > /tmp/sco_t5.log 2>&1; rc=$?
grep -q '^stale exclusion (the name became exercised): 1$' /tmp/sco_t5.log \
    && [ "$rc" -eq 1 ]
row $? "stale exclusion trips when the corpus names it (rc $rc)"

# ---- 6: missing std/ tree is loud ----------------------------------------------------------
rm -rf /tmp/sco_empty && mkdir -p /tmp/sco_empty
sc /tmp/sco_empty > /tmp/sco_t6.log 2>&1; rc=$?
grep -q 'does not look like the tree' /tmp/sco_t6.log && [ "$rc" -eq 2 ]
row $? "missing std/ tree parses loud (rc $rc)"

echo "$pass/$tot passed"
[ "$pass" -eq "$tot" ]
