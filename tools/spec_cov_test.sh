#!/bin/sh
# spec_cov_test.sh — the rows for tools/spec_cov.py (the
# label-vs-heading matrix). Every row rides cap.sh (the house
# anti-wedge wrapper), so the whole file bounds at well under a
# minute.
#
#   1 the real tree: matrix prints, exit 0
#   2 the real tree: --expect matches the registered residual (--docs)
#   2b docs drift: a docsdangling row deleted trips the + side
#   3 drift + side: an uncovered row deleted from a temp expectation
#   4 drift - side: a phantom row added to a temp expectation
#   5 dangling drift: a dangling row deleted
#   6 malformed expectation line: exit 2, loud
#   7 the mini tree: parser rows (file-first, §§ range, §N-M
#     paragraph form, subhead, the §file-after typo order, bare §,
#     roadmap label, dangling) pinned on one exact output
#   8 the mini tree: --expect round-trip, then a dangling deletion
#
# Output: one ok/FAIL line per row, then N/M passed; nonzero exit
# on any FAIL.

cd "$(dirname "$0")/.." || exit 71
pass=0; tot=0

row() { tot=$((tot+1)); if [ "$1" = 0 ]; then pass=$((pass+1)); echo "ok $tot - $2";
else echo "FAIL $tot - $2"; fi }

# ---- 1: the real tree prints the matrix ---------------------------------------------
out=$(tools/cap.sh -t 30 python3 tools/spec_cov.py 2>&1); rc=$?
[ "$rc" -eq 0 ] && printf '%s\n' "$out" | grep -q "^matrix: spec section vs file-prefixed fixture labels$"
row $? "real tree matrix prints (rc $rc)"

# ---- 2: the registered expectation matches, --docs included -------------------------
tools/cap.sh -t 30 python3 tools/spec_cov.py --docs --expect tools/spec_cov_expected.txt \
    >/tmp/spec_cov_t2.log 2>&1
rc=$?
[ "$rc" -eq 0 ] && grep -q "residual matches the registered expectation" /tmp/spec_cov_t2.log
row $? "registered expectation matches, --docs included (rc $rc)"

# ---- 2b: docs drift — a docsdangling row deleted trips + side -----------------------
sed "/^docsdangling: spec §20 /d" tools/spec_cov_expected.txt > /tmp/spec_cov_t2b.txt
tools/cap.sh -t 30 python3 tools/spec_cov.py --docs --expect /tmp/spec_cov_t2b.txt \
    >/tmp/spec_cov_t2b.log 2>&1
rc=$?
[ "$rc" -eq 1 ] && grep -q "^  + docsdangling: spec §20 — docs/production-plan.md$" /tmp/spec_cov_t2b.log
row $? "docsdangling drift trips (rc $rc)"

# ---- 3: drift, + side (an uncovered row deleted) ------------------------------------
sed "/^uncovered: type-system §18 /d" tools/spec_cov_expected.txt > /tmp/spec_cov_t3.txt
tools/cap.sh -t 30 python3 tools/spec_cov.py --expect /tmp/spec_cov_t3.txt \
    >/tmp/spec_cov_t3.log 2>&1
rc=$?
[ "$rc" -eq 1 ] && grep -q "^  + uncovered: type-system §18$" /tmp/spec_cov_t3.log
row $? "uncovered drift + side (rc $rc)"

# ---- 4: drift, - side (a phantom row added) -----------------------------------------
{ cat tools/spec_cov_expected.txt; echo "uncovered: spec §99"; } > /tmp/spec_cov_t4.txt
tools/cap.sh -t 30 python3 tools/spec_cov.py --expect /tmp/spec_cov_t4.txt \
    >/tmp/spec_cov_t4.log 2>&1
rc=$?
[ "$rc" -eq 1 ] && grep -q "^  - uncovered: spec §99$" /tmp/spec_cov_t4.log
row $? "uncovered drift - side (rc $rc)"

# ---- 5: dangling drift ---------------------------------------------------------------
# the real tree's dangling class retired WHOLE at the 2026-11-25
# label sweep (session 192 — every citation now lands on a heading),
# so the deletion-drift mechanism rides a synthetic row: a registered
# dangling token nothing cites answers the minus side, rc 1
cp tools/spec_cov_expected.txt /tmp/spec_cov_t5.txt
printf 'dangling: type-system §99\n' >> /tmp/spec_cov_t5.txt
tools/cap.sh -t 30 python3 tools/spec_cov.py --expect /tmp/spec_cov_t5.txt \
    >/tmp/spec_cov_t5.log 2>&1
rc=$?
[ "$rc" -eq 1 ] && grep -q "^  - dangling: type-system §99$" /tmp/spec_cov_t5.log
row $? "dangling drift (rc $rc)"

# ---- 6: malformed expectation line --------------------------------------------------
echo "notaKind: junk" > /tmp/spec_cov_t6.txt
tools/cap.sh -t 30 python3 tools/spec_cov.py --expect /tmp/spec_cov_t6.txt \
    >/tmp/spec_cov_t6.log 2>&1
rc=$?
[ "$rc" -eq 2 ] && grep -q "MALFORMED EXPECTATION LINE: notaKind: junk" /tmp/spec_cov_t6.log
row $? "malformed expectation refused (rc $rc)"

# ---- 7: the mini tree pins the parser ------------------------------------------------
T=$(mktemp -d /tmp/spec_cov_test.XXXXXX) || exit 71
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/spec" "$T/tests"
{
    echo "## 1. One"
    echo "## 2. Two"
    echo "### 2.1 Sub"
} > "$T/spec/spec.md"
{
    echo "## 5. Five"
    echo "## 7. Seven"
} > "$T/spec/type-system.md"
printf '// spec: spec %s — covers one\n// exit: 0\nfn main() -> i32 { 0 }\n' '§1' \
    > "$T/tests/a_test.rho"
printf '// spec: spec %s1–2 (a range over two)\nfn main() -> i32 { 0 }\n' '§§' \
    > "$T/tests/b_test.rho"
printf '// spec: type-system %s5-3 — paragraph form credits the parent\nfn main() -> i32 { 0 }\n' '§' \
    > "$T/tests/c_test.rho"
printf '// spec: spec %s2.1 — a subhead direct\nfn main() -> i32 { 0 }\n' '§' \
    > "$T/tests/d_test.rho"
printf '// spec: %stype-system 5 — the typo order credits too\nfn main() -> i32 { 0 }\n' '§' \
    > "$T/tests/e_test.rho"
printf '// spec: %s9 — bare, no file token\nfn main() -> i32 { 0 }\n' '§' \
    > "$T/tests/f_test.rho"
printf '// spec: docs/roadmap/x.md F1 — points elsewhere\nfn main() -> i32 { 0 }\n' \
    > "$T/tests/g_test.rho"
printf '// spec: spec %s42 — does not exist\nfn main() -> i32 { 0 }\n' '§' \
    > "$T/tests/h_test.rho"
tools/cap.sh -t 30 python3 tools/spec_cov.py --root "$T" >/tmp/spec_cov_t7.log 2>&1
rc=$?
ok=0
grep -qx "  spec §1 One — 2" /tmp/spec_cov_t7.log || ok=1
grep -qx "  spec §2 Two — 1" /tmp/spec_cov_t7.log || ok=1
grep -qx "  spec §2.1 Sub — 1" /tmp/spec_cov_t7.log || ok=1
grep -qx "  type-system §5 Five — 2" /tmp/spec_cov_t7.log || ok=1
grep -q "^labels: 1 bare-§ (no file token, not credited), 1 roadmap/design-doc labels, 0 citing no spec section$" \
    /tmp/spec_cov_t7.log || ok=1
grep -qx "  spec §42" /tmp/spec_cov_t7.log || ok=1
grep -q "^uncovered top-level sections" /tmp/spec_cov_t7.log || ok=1
grep -qx "  type-system §7 Seven" /tmp/spec_cov_t7.log || ok=1
[ "$rc" -eq 0 ] || ok=1
row $ok "mini tree parser rows (rc $rc)"

# ---- 8: the mini tree round-trips --expect -------------------------------------------
{
    echo "uncovered: type-system §7"
    echo "dangling: spec §42"
} > "$T/expect.txt"
tools/cap.sh -t 30 python3 tools/spec_cov.py --root "$T" --expect "$T/expect.txt" \
    >/tmp/spec_cov_t8.log 2>&1
rc=$?
[ "$rc" -eq 0 ] && grep -q "residual matches the registered expectation" /tmp/spec_cov_t8.log
row $? "mini tree expectation round-trip (rc $rc)"
echo "uncovered: type-system §7" > "$T/expect2.txt"
tools/cap.sh -t 30 python3 tools/spec_cov.py --root "$T" --expect "$T/expect2.txt" \
    >/tmp/spec_cov_t8b.log 2>&1
rc=$?
[ "$rc" -eq 1 ] && grep -q "^  + dangling: spec §42$" /tmp/spec_cov_t8b.log
row $? "mini tree dangling deletion trips (rc $rc)"

echo "$pass/$tot passed"
[ "$pass" -eq "$tot" ] || exit 1
