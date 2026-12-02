#!/bin/sh
# conformance_test.sh — the rows for tools/conformance.py (the §11
# conformance map). Every row rides the house anti-wedge convention
# (invoke through cap.sh at the leg; the rows themselves are
# subprocess-seconds each).
#
#   1  real tree green: map resolution + no empty rows
#   2  real tree: two runs byte-identical (determinism)
#   3  mini tree --map-only green: file, bare dir, brace set,
#      backticked anchor, stem family all resolve; prose ignored
#   4  dead fixture ref trips and names the token
#   5  dead brace member trips and names the member
#   6  prose never enters the check (no false dead)
#   7  missing spec/spec.md is a loud parse error (rc 2)
#
# Output: one ok/FAIL line per row, then N/M passed; nonzero exit
# on any FAIL.

cd "$(dirname "$0")/.." || exit 71
pass=0; tot=0

row() { tot=$((tot+1)); if [ "$1" = 0 ]; then pass=$((pass+1)); echo "ok $tot - $2";
else echo "FAIL $tot - $2"; fi }

# ---- the mini tree: two fixtures, one dir, one §11 table ----
mini_tree() {
    rm -rf "$1"
    mkdir -p "$1/tests/lang" "$1/tests/diag" "$1/spec"
    printf '// spec: spec §1\n// exit: 0\nfn main() -> i32 {\n  return 0;\n}\n' > "$1/tests/lang/a_test.rho"
    printf '// spec: spec §2\n// exit: 101\n// err: panic: boom\nfn main() -> i32 {\n  return 1;\n}\n' > "$1/tests/lang/a2_test.rho"
    printf '// spec: spec §3\n// exit: 101\n// err: error: nope\nfn main() -> i32 {\n  return 1;\n}\n' > "$1/tests/diag/d_test.rho"
    {
        printf '# t\n\n## 11. Conformance map\n\n| rule | suite area |\n| ---- | ---------- |\n'
        printf '| S1 the literals law | lang/a_test, diag |\n'
        printf '| S2 the brace law | lang/{a_test,a2_test} |\n'
        printf '| S3 the anchor law | `diag/d_test.rho` |\n'
        printf '| S4 the family law | lang/a |\n'
        printf '| S5 the prose law | gate (canary), the verb itself |\n'
        printf '\n## 12. next\n\nbody\n'
    } > "$1/spec/spec.md"
}

mc() { python3 tools/conformance.py --root "$1" --map-only 2>&1; }

# ---- 1: the real tree is green ------------------------------------------------
python3 tools/conformance.py > /tmp/conf_t1.log 2>&1; rc=$?
grep -q '^  no dead refs$' /tmp/conf_t1.log \
    && grep -q '^no empty rows$' /tmp/conf_t1.log && [ "$rc" -eq 0 ]
row $? "real tree green: resolution + no empty rows (rc $rc)"

# ---- 2: determinism, two real-tree runs byte-identical -------------------------
python3 tools/conformance.py > /tmp/conf_t2a.log 2>&1
python3 tools/conformance.py > /tmp/conf_t2b.log 2>&1
cmp -s /tmp/conf_t2a.log /tmp/conf_t2b.log
row $? "two runs byte-identical"

# ---- 3: mini tree green ---------------------------------------------------------
T=/tmp/conf_mini
mini_tree "$T"
mc "$T" > /tmp/conf_t3.log 2>&1; rc=$?
grep -q '^  no dead refs$' /tmp/conf_t3.log && [ "$rc" -eq 0 ]
row $? "mini tree green: file/dir/brace/anchor/stem resolve, prose ignored (rc $rc)"

# ---- 4: dead fixture ref trips ----------------------------------------------------
mini_tree "$T"
python3 - "$T" <<'EOF'
import sys
from pathlib import Path
p = Path(sys.argv[1]) / "spec/spec.md"
p.write_text(p.read_text().replace("lang/a_test, diag",
                                   "lang/gone_test, diag"))
EOF
mc "$T" > /tmp/conf_t4.log 2>&1; rc=$?
grep -q '^DEAD REFS: 1$' /tmp/conf_t4.log \
    && grep -q 'lang/gone_test (row: S1 the literals law)' /tmp/conf_t4.log \
    && [ "$rc" -eq 1 ]
row $? "dead fixture ref trips and names token + row (rc $rc)"

# ---- 5: dead brace member trips ------------------------------------------------
mini_tree "$T"
python3 - "$T" <<'EOF'
import sys
from pathlib import Path
p = Path(sys.argv[1]) / "spec/spec.md"
p.write_text(p.read_text().replace("lang/{a_test,a2_test}",
                                   "lang/{a_test,ghost_test}"))
EOF
mc "$T" > /tmp/conf_t5.log 2>&1; rc=$?
grep -q '^DEAD REFS: 1$' /tmp/conf_t5.log \
    && grep -q 'lang/ghost_test (row: S2 the brace law)' /tmp/conf_t5.log \
    && [ "$rc" -eq 1 ]
row $? "dead brace member trips and names the member (rc $rc)"

# ---- 6: prose never enters the check --------------------------------------------
mini_tree "$T"
python3 - "$T" <<'EOF'
import sys
from pathlib import Path
p = Path(sys.argv[1]) / "spec/spec.md"
p.write_text(p.read_text().replace(
    "gate (canary), the verb itself",
    "gate (canary), the verb itself, kernel audit test, boot fmttest"))
EOF
mc "$T" > /tmp/conf_t6.log 2>&1; rc=$?
grep -q '^  no dead refs$' /tmp/conf_t6.log && [ "$rc" -eq 0 ]
row $? "prose tokens never false-dead (rc $rc)"

# ---- 7: missing spec is a loud parse error ---------------------------------------
mini_tree "$T"
rm "$T/spec/spec.md"
mc "$T" > /tmp/conf_t7.log 2>&1; rc=$?
grep -q '^parse error: no spec/spec.md' /tmp/conf_t7.log && [ "$rc" -eq 2 ]
row $? "missing spec/spec.md parses loud (rc $rc)"

echo "$pass/$tot passed"
[ "$pass" -eq "$tot" ]
