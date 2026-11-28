#!/bin/sh
# loop_audit_test.sh — the modernization wave's consent guard's own
# tests. Seven controls:
#   1. a clean advancing walk passes (rc 0)
#   2. a never-advancing walk is flagged (rc 1, the line named)
#   3. THE FALSE-PASS TRAP: a body whose string literal carries an
#      unbalanced '{' broke the naive brace count — the depth scan
#      swallowed the loop's close, ran into the following code, and
#      an assignment to the index AFTER the loop passed the guard
#      (measured 2026-11-25, rc 0 on the old counter; the heal skips
#      string literals and // comments while counting)
#   4. an honest brace-in-string body with a real advance INSIDE
#      still passes (no regression for the normal shape)
#   5. the binary-search move form (lo = mid) counts as an advance
#   6. the LIVE tree stays clean (rc 0) — the registration baseline
#   7. the no-args run REFUSES (rc 2, the usage line on stderr) —
#      auditing nothing must not pass silently
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
LA="python3 tools/loop_audit.py"
WORK=$(mktemp -d /tmp/loopaudit.XXXXXX) || exit 1
trap 'rm -rf "$WORK"' EXIT
bad=0

cat > "$WORK/clean.rho" <<'EOF'
fn f(v: Vec[i64]) -> i64 {
  let mut n: i64 = 0;
  let mut i: usize = 0;
  while i < v.len() {
    let x = v.get(i).get();
    n = n + x;
    i = i + 1;
  }
  return n;
}
EOF
cat > "$WORK/stuck.rho" <<'EOF'
fn f(v: Vec[i64]) -> i64 {
  let mut i: usize = 0;
  while i < v.len() {
    let x = v.get(i).get();
    bump(mut i);
  }
  return 0;
}
EOF
cat > "$WORK/falsepass.rho" <<'EOF'
fn f(v: Vec[i64]) -> i64 {
  let mut i: usize = 0;
  while i < 10 {
    let open: string = "{";
    print_str(open);
  }
  i = i + 1;
  return 0;
}
EOF
cat > "$WORK/braceok.rho" <<'EOF'
fn f(v: Vec[i64]) -> i64 {
  let mut i: usize = 0;
  while i < v.len() {
    let x = v.get(i).get();
    wrap(x, "{");
    i = i + 1;
  }
  return 0;
}
EOF
cat > "$WORK/bsearch.rho" <<'EOF'
fn find(v: Vec[i64], want: i64) -> i64 {
  let mut lo: usize = 0;
  while lo < v.len() {
    let x = v.get(lo).get();
    if x < want {
      lo = lo + 1;
    } else {
      return lo;
    }
  }
  return -1;
}
EOF

# 1. clean
out=$($LA "$WORK/clean.rho"); rc=$?
[ $rc -eq 0 ] || { echo "FAIL 1 clean rc=$rc: $out"; bad=1; }

# 2. never advances
out=$($LA "$WORK/stuck.rho"); rc=$?
[ $rc -eq 1 ] || { echo "FAIL 2 stuck rc=$rc (want 1): $out"; bad=1; }
case "$out" in
  *"stuck.rho:3"*"never advances"*) ;;
  *) echo "FAIL 2 offender not named: $out"; bad=1 ;;
esac

# 3. the false-pass trap (the healed counter)
out=$($LA "$WORK/falsepass.rho"); rc=$?
[ $rc -eq 1 ] || { echo "FAIL 3 false-pass rc=$rc (want 1): $out"; bad=1; }
case "$out" in *"falsepass.rho:3"*) ;; *) echo "FAIL 3 line not named: $out"; bad=1 ;; esac

# 4. honest brace-in-string with an inside advance
out=$($LA "$WORK/braceok.rho"); rc=$?
[ $rc -eq 0 ] || { echo "FAIL 4 brace-ok rc=$rc: $out"; bad=1; }

# 5. the binary-search move form
out=$($LA "$WORK/bsearch.rho"); rc=$?
[ $rc -eq 0 ] || { echo "FAIL 5 bsearch rc=$rc: $out"; bad=1; }

# 6. the live tree
out=$($LA $(find libs std -name "*.rho" -not -name "zz_*") 2>/dev/null); rc=$?
[ $rc -eq 0 ] || { echo "FAIL 6 live tree rc=$rc: $out"; bad=1; }

# 7. no args refuses (rc 2, usage on stderr)
out=$($LA 2>&1); rc=$?
[ $rc -eq 2 ] || { echo "FAIL 7 no-args rc=$rc (want 2): $out"; bad=1; }
case "$out" in
  *"Usage: loop_audit.py FILE..."*) ;;
  *) echo "FAIL 7 usage line not printed: $out"; bad=1 ;;
esac

if [ $bad -eq 0 ]; then
  echo "loop_audit_test: 7/7 passed"
  exit 0
fi
echo "loop_audit_test: RED"
exit 1
