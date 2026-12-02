#!/bin/sh
# portmap_test.sh — the rows for tools/portmap.py (the H0.3 port
# map). The tool takes --root; the miniature rows ride a fake boot
# selftest suite, the real rows fly --check over the checkout (the
# checkout is never written).
#
#   1  real tree: --check clean (rc 0)
#   2  real tree: two --check runs agree
#   3  mini tree green: a non-landed suite's map regenerates and
#      checks clean
#   4  count drift trips (a case added without regenerating)
#   5  the landed-suite empty-counterpart law trips
#   6  a missing committed map refuses
#   7  regen writes the committed map
#
# Output: one ok/FAIL line per row, then N/M passed; nonzero exit
# on any FAIL.

cd "$(dirname "$0")/.." || exit 71
pass=0; tot=0

row() { tot=$((tot+1)); if [ "$1" = 0 ]; then pass=$((pass+1)); echo "ok $tot - $2";
else echo "FAIL $tot - $2"; fi }

# ---- the mini tree: one non-landed suite (dump), two cases ----
mini_tree() {
    rm -rf "$1"
    mkdir -p "$1/boot/src" "$1/tests/self"
    cat > "$1/boot/src/dumptest.c" <<'EOF'
#include <stdio.h>
static void alpha_case(void) {
}
static void beta_case(void) {
}
EOF
}

pm() { if [ -n "${2-}" ]; then set -- "$1" "$2"; else set -- "$1"; fi
    python3 tools/portmap.py --root "$@" 2>&1; }

# ---- 1: the real tree is clean -------------------------------------------------
python3 tools/portmap.py --check > /tmp/pmap_t1.log 2>&1; rc=$?
grep -q '^portmap: clean' /tmp/pmap_t1.log && [ "$rc" -eq 0 ]
row $? "real tree --check clean (rc $rc)"

# ---- 2: determinism -------------------------------------------------------------
python3 tools/portmap.py --check > /tmp/pmap_t2a.log 2>&1
python3 tools/portmap.py --check > /tmp/pmap_t2b.log 2>&1
cmp -s /tmp/pmap_t2a.log /tmp/pmap_t2b.log
row $? "two --check runs agree"

# ---- 3: mini tree green -----------------------------------------------------------
T=/tmp/pmap_mini
mini_tree "$T"
pm "$T" > /tmp/pmap_t3g.log 2>&1
pm "$T" --check > /tmp/pmap_t3.log 2>&1; rc=$?
grep -q '^portmap: clean' /tmp/pmap_t3.log && [ "$rc" -eq 0 ]
row $? "mini tree regenerates and checks clean (rc $rc)"

# ---- 4: count drift trips ------------------------------------------------------------
cat >> "$T/boot/src/dumptest.c" <<'EOF'
static void gamma_case(void) {
}
EOF
pm "$T" --check > /tmp/pmap_t4.log 2>&1; rc=$?
grep -q 'count drift' /tmp/pmap_t4.log && [ "$rc" -eq 1 ]
row $? "count drift trips and names the verb (rc $rc)"

# ---- 5: the landed-suite empty-counterpart law trips ---------------------------------
mini_tree "$T"
cat > "$T/boot/src/lextest.c" <<'EOF'
#include <stdio.h>
static void unmarked_case(void) {
}
EOF
pm "$T" > /dev/null 2>&1
pm "$T" --check > /tmp/pmap_t5.log 2>&1; rc=$?
grep -q 'empty counterpart row in landed suite lex' /tmp/pmap_t5.log && [ "$rc" -eq 1 ]
row $? "landed suite with an unmarked case trips (rc $rc)"

# ---- 6: a missing committed map refuses ------------------------------------------------
mini_tree "$T"
pm "$T" --check > /tmp/pmap_t6.log 2>&1; rc=$?
grep -q 'portmap.md missing' /tmp/pmap_t6.log && [ "$rc" -eq 1 ]
row $? "missing committed map refuses (rc $rc)"

# ---- 7: regen writes the committed map --------------------------------------------------
mini_tree "$T"
[ ! -f "$T/tests/self/portmap.md" ]
pm "$T" > /dev/null 2>&1
grep -q '| dump | alpha_case |' "$T/tests/self/portmap.md"
row $? "regen writes the map with the suite's rows"

echo "$pass/$tot passed"
[ "$pass" -eq "$tot" ]
