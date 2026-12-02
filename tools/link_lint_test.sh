#!/bin/sh
# link_lint_test.sh — the rows for tools/link_lint.py (every
# relative markdown link in the live docs resolves). The tool takes
# --root; the miniature rows ride a three-file tree, the real rows
# fly the checkout.
#
#   1  real tree green
#   2  real tree: two runs byte-identical (determinism)
#   3  mini green: a path link, a path#anchor link, an external
#      link, and a bare anchor are each handled by their own law
#   4  dead link trips and names file + target
#   5  status-log archives stay exempt
#   6  missing docs/ tree is a loud parse error (rc 2)
#
# Output: one ok/FAIL line per row, then N/M passed; nonzero exit
# on any FAIL.

cd "$(dirname "$0")/.." || exit 71
pass=0; tot=0

row() { tot=$((tot+1)); if [ "$1" = 0 ]; then pass=$((pass+1)); echo "ok $tot - $2";
else echo "FAIL $tot - $2"; fi }

# ---- the mini tree: docs + spec + README, one of each link shape ----
mini_tree() {
    rm -rf "$1"
    mkdir -p "$1/docs/status-log" "$1/docs/roadmap" "$1/spec"
    printf '# r\n\n[roadmap](docs/roadmap/g.md)\n' > "$1/README.md"
    printf '# g\n\n[spec](../../spec/s.md) [ext](https://example.com/x) [self](#g)\n' > "$1/docs/roadmap/g.md"
    printf '# s\n' > "$1/spec/s.md"
    printf '# archived\n\n[gone](../roadmap/never-there.md)\n' > "$1/docs/status-log/old.md"
}

ll() { python3 tools/link_lint.py --root "$1" 2>&1; }

# ---- 1: the real tree is green ------------------------------------------------
python3 tools/link_lint.py > /tmp/lint_t1.log 2>&1; rc=$?
grep -q '^verdict: ok$' /tmp/lint_t1.log \
    && grep -q 'relative links checked' /tmp/lint_t1.log && [ "$rc" -eq 0 ]
row $? "real tree green (rc $rc)"

# ---- 2: determinism --------------------------------------------------------------
python3 tools/link_lint.py > /tmp/lint_t2a.log 2>&1
python3 tools/link_lint.py > /tmp/lint_t2b.log 2>&1
cmp -s /tmp/lint_t2a.log /tmp/lint_t2b.log
row $? "two runs byte-identical"

# ---- 3: mini green: every link shape judged by its own law -------------------------
T=/tmp/lint_mini
mini_tree "$T"
ll "$T" > /tmp/lint_t3.log 2>&1; rc=$?
grep -q '^  no dead refs\|^dead (a relative link resolves to no file): none$' /tmp/lint_t3.log \
    && grep -q '^verdict: ok$' /tmp/lint_t3.log && [ "$rc" -eq 0 ]
row $? "mini green: path, path#anchor, external, bare anchor, archive-exempt (rc $rc)"

# ---- 4: dead link trips ---------------------------------------------------------------
mini_tree "$T"
printf 'late\n' >> "$T/README.md"
printf '[broken](docs/roadmap/gone.md)\n' >> "$T/README.md"
ll "$T" > /tmp/lint_t4.log 2>&1; rc=$?
grep -q '^dead (a relative link resolves to no file): 1$' /tmp/lint_t4.log \
    && grep -q 'README.md: docs/roadmap/gone.md' /tmp/lint_t4.log && [ "$rc" -eq 1 ]
row $? "dead link trips and names file + target (rc $rc)"

# ---- 5: status-log archives stay exempt ------------------------------------------------
# (the archive's gone link never entered: 3 checked = README's two
# + g.md's spec link; a scanned archive would answer 4)
grep -q ' 3 relative links checked' /tmp/lint_t4.log
row $? "status-log archives exempt from the scan"

# ---- 6: missing docs/ tree is loud ------------------------------------------------------
rm -rf /tmp/lint_empty && mkdir -p /tmp/lint_empty
ll /tmp/lint_empty > /tmp/lint_t6.log 2>&1; rc=$?
grep -q 'does not look like the tree' /tmp/lint_t6.log && [ "$rc" -eq 2 ]
row $? "missing docs/ tree parses loud (rc $rc)"

echo "$pass/$tot passed"
[ "$pass" -eq "$tot" ]
