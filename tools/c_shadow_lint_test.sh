#!/bin/sh
# c_shadow_lint_test.sh — the typedef-shadow lint's own tests (the
# A10 class instrument). Four controls:
#   1. clean source (typedef + cast, NO shadow)  -> rc 0
#   2. the A10 shape (shadow + `(name)` use)     -> rc 1, cast line flagged
#   3. a comment that LOOKS like the A10 shape   -> no finding (the
#      check_reprc.c:86 trap that broke the first draft)
#   4. the LIVE tree: emit.c's 450/455 are the only cast findings —
#      the registration's own positive control (this stays true
#      until the libs/ window's heal renames the locals, at which
#      point this control flips to "clean" alongside it)
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
LINT="python3 tools/c_shadow_lint.py"
WORK=$(mktemp -d /tmp/shadowlint.XXXXXX) || exit 1
trap 'rm -rf "$WORK"' EXIT
bad=0

cat > "$WORK/clean.c" <<'EOF'
typedef unsigned long u64;
static u64 scale(u64 v) {
  return (u64)(v * 2);
}
EOF
cat > "$WORK/bug.c" <<'EOF'
typedef int64_t i64;
static void guard(int wide, i64 v) {
  bool i64 = wide != 0;
  if ((i64)-1 == v) { return; }
}
EOF
cat > "$WORK/comment.c" <<'EOF'
typedef unsigned long u64;
// the typedef rides it) return false; if (x) { }
static u64 f(u64 v) {
  return v;
}
EOF

# 1. clean
out=$($LINT "$WORK/clean.c" 2>&1); rc=$?
[ $rc -eq 0 ] || { echo "FAIL clean.c rc=$rc: $out"; bad=1; }
case "$out" in *clean*) ;; *) echo "FAIL clean.c not clean: $out"; bad=1 ;; esac

# 2. the A10 shape
out=$($LINT "$WORK/bug.c" 2>&1); rc=$?
[ $rc -eq 1 ] || { echo "FAIL bug.c rc=$rc (want 1): $out"; bad=1; }
case "$out" in
  *"bug.c:4"*"parses as an expression"*) ;;
  *) echo "FAIL bug.c cast line not flagged: $out"; bad=1 ;;
esac

# 3. the comment trap
out=$($LINT "$WORK/comment.c" 2>&1); rc=$?
[ $rc -eq 0 ] || { echo "FAIL comment.c rc=$rc: $out"; bad=1; }

# 4. the live tree: exactly the two known cast sites, no others
out=$($LINT 2>&1); rc=$?
casts=$(printf '%s\n' "$out" | grep -c "parses as an expression")
[ "$casts" = 2 ] || { echo "FAIL tree cast findings=$casts (want 2 — emit.c:450,455): $out"; bad=1; }
printf '%s\n' "$out" | grep -q "boot/src/emit.c:450" || { echo "FAIL emit.c:450 missing"; bad=1; }
printf '%s\n' "$out" | grep -q "boot/src/emit.c:455" || { echo "FAIL emit.c:455 missing"; bad=1; }
others=$(printf '%s\n' "$out" | grep "parses as an expression" | grep -cv "boot/src/emit.c:45[05]")
[ "$others" = 0 ] || { echo "FAIL unexpected cast findings beyond emit.c: $out"; bad=1; }

if [ $bad -eq 0 ]; then
  echo "c_shadow_lint_test: 4/4 passed"
  exit 0
fi
echo "c_shadow_lint_test: RED"
exit 1
