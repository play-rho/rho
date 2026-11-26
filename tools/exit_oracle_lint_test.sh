#!/bin/sh
# exit_oracle_lint_test.sh — the rows for tools/exit_oracle_lint.py
# (the exit-oracle class becomes a checked fact). The rows are
# pure-lint mutations (milliseconds); the leg's alarm cap wraps the
# whole file.
#
#   1  the real tree: exit 0, the clean verdict (0 exempts — the
#      range_closed entry retired at A1's landing)
#   2  the real tree: two runs byte-identical (determinism)
#   3  mini tree green: out-pinned and exit-pinned files answer clean
#   4  the unpinned default-exit oracle trips, named
#   5  a nothing-at-all file trips too
#   6  the explicit // exit: pin IS a judged oracle (not flagged)
#   7  the concurrent family is judged without stdout pins (not flagged)
#   8  an exempt file with no pins rides its entry (a test-only entry
#      appended to the mini lint's table — the real table is empty)
#   9  a stale exempt: the file gained pins, the entry must retire
#  10  a non-_test.rho file without pins is never scanned
#
# Output: one ok/FAIL line per row, then N/M passed; nonzero exit
# on any FAIL.

cd "$(dirname "$0")/.." || exit 71
pass=0; tot=0

row() { tot=$((tot+1)); if [ "$1" = 0 ]; then pass=$((pass+1)); echo "ok $tot - $2";
else echo "FAIL $tot - $2"; fi }

T=$(mktemp -d /tmp/exit-oracle-lint-test.XXXXXX) || exit 71
trap 'rm -rf "$T"' EXIT

# ---- 1+2: the real tree ----
python3 tools/exit_oracle_lint.py > "$T/real1.out" 2>&1
r1=$?
python3 tools/exit_oracle_lint.py > "$T/real2.out" 2>&1
if [ "$r1" = 0 ] && grep -q '^exit-oracle: clean (0 exempt' "$T/real1.out"; then
  row 0 "the real tree: exit 0, the clean verdict"
else
  row 1 "the real tree: exit 0, the clean verdict"
fi
cmp -s "$T/real1.out" "$T/real2.out"
row $? "the real tree: two runs byte-identical"

# ---- the mini tree scaffolding: one out-pinned row + one exit-pinned row ----
mini() {
    rm -rf "$T/mt"
    mkdir -p "$T/mt/tests/lang"
    printf '// exit: 0\n// out: x=1\nfn main() -> i32 {\n  printf("x=1\\n");\n  return 0;\n}\n' > "$T/mt/tests/lang/good_test.rho"
    printf '// exit: 20\nfn main() -> i32 {\n  return 20;\n}\n' > "$T/mt/tests/lang/exitpin_test.rho"
}

# the mini lint: the tool with a TEST-ONLY entry appended to its
# EXEMPTS table (the real table is empty since A1's retirement — the
# exempt rows inject their own entry so the mechanism stays tested
# without a live exempt riding the real tree)
mini_lint() { # $1 = the mini tree; prints the lint's stdout, exits as it does
    python3 - "$1" <<'EOF'
import sys, subprocess, pathlib
mt = pathlib.Path(sys.argv[1])
src = pathlib.Path("tools/exit_oracle_lint.py").read_text()
swapped = src.replace(
    "EXEMPTS = {",
    'EXEMPTS = {\n    "tests/lang/waiting_test.rho": (\n        "test-only entry: the exempt rows ride this",\n    ),',
    1,
)
tool = mt / "lint.py"
tool.write_text(swapped)
r = subprocess.run([sys.executable, str(tool), "--root", str(mt)], capture_output=True, text=True)
print(r.stdout, end="")
sys.exit(r.returncode)
EOF
}

# ---- 3: mini tree green ----
{
    mini
    python3 tools/exit_oracle_lint.py --root "$T/mt" > "$T/o3" 2>&1
    grep -q '^exit-oracle: clean (0 exempt' "$T/o3"
    row $? "mini tree green: out-pinned and exit-pinned files answer clean"
}

# ---- 4: the unpinned default-exit oracle trips ----
{
    mini
    printf '// the cancelling-return shape\nfn main() -> i32 {\n  return 2 + 2 - 4;\n}\n' > "$T/mt/tests/lang/oracle_test.rho"
    if python3 tools/exit_oracle_lint.py --root "$T/mt" > "$T/o4" 2>&1; then
      row 1 "unpinned oracle passed the lint"
    else
      grep -q 'exit-oracle: tests/lang/oracle_test.rho asserts' "$T/o4"
      row $? "the unpinned default-exit oracle trips, named"
    fi
}

# ---- 5: a nothing-at-all file trips ----
{
    mini
    printf 'fn main() -> i32 {\n  return 0;\n}\n' > "$T/mt/tests/lang/silent_test.rho"
    if python3 tools/exit_oracle_lint.py --root "$T/mt" > "$T/o5" 2>&1; then
      row 1 "silent file passed the lint"
    else
      grep -q 'tests/lang/silent_test.rho' "$T/o5"
      row $? "a nothing-at-all file trips too"
    fi
}

# ---- 6: the explicit exit pin is a judged oracle ----
{
    mini
    printf '// the cancelling-return shape\nfn main() -> i32 {\n  return 2 + 2 - 4;\n}\n' > "$T/mt/tests/lang/oracle_test.rho"
    if python3 tools/exit_oracle_lint.py --root "$T/mt" > "$T/o6" 2>&1; then
      row 1 "exit-pin row flagged"
    else
      grep -q 'oracle_test.rho' "$T/o6" && ! grep -q 'exitpin_test.rho' "$T/o6"
      row $? "the explicit // exit: pin IS a judged oracle"
    fi
}

# ---- 7: the concurrent family is judged without stdout pins ----
{
    mini
    printf '// concurrent: wasi\n// final: n 1\nfn main() -> i32 {\n  return 0;\n}\n' > "$T/mt/tests/lang/conc_test.rho"
    python3 tools/exit_oracle_lint.py --root "$T/mt" > "$T/o7" 2>&1
    grep -q '^exit-oracle: clean (0 exempt' "$T/o7"
    row $? "the concurrent family is judged without stdout pins"
}

# ---- 8: an exempt file with no pins rides its entry ----
{
    mini
    printf '// the contracted repair\nfn main() -> i32 {\n  return 0;\n}\n' > "$T/mt/tests/lang/waiting_test.rho"
    if mini_lint "$T/mt" > "$T/o8" 2>&1; then
      grep -q '^exit-oracle: clean (1 exempt' "$T/o8"
      row $? "an exempt file with no pins rides its entry"
    else
      row 1 "an exempt file with no pins rode its entry"
    fi
}

# ---- 9: a stale exempt retires loudly ----
{
    mini
    printf '// exit: 0\n// out: v=3\nfn main() -> i32 {\n  printf("v=3\\n");\n  return 0;\n}\n' > "$T/mt/tests/lang/waiting_test.rho"
    if mini_lint "$T/mt" > "$T/o9" 2>&1; then
      row 1 "stale exempt answered clean"
    else
      grep -q 'exempt tests/lang/waiting_test.rho now carries pins' "$T/o9"
      row $? "a stale exempt: the file gained pins, the entry must retire"
    fi
}

# ---- 10: non-_test.rho files are never scanned ----
{
    mini
    printf 'fn helper() -> i32 {\n  return 1;\n}\n' > "$T/mt/tests/lang/notarow.rho"
    python3 tools/exit_oracle_lint.py --root "$T/mt" > "$T/o10" 2>&1
    grep -q '^exit-oracle: clean (0 exempt' "$T/o10"
    row $? "a non-_test.rho file without pins is never scanned"
}

echo "$pass/$tot passed"
[ "$pass" = "$tot" ]
