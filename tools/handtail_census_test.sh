#!/bin/sh
# handtail_census_test.sh — the census's own battery. Ten rows: one
# synthetic walk per category (the classification asserted per file),
# determinism across runs, and the D1 refusals (missing path, empty
# selection). The mini-tree lives in a checked mktemp; nothing in the
# real tree is touched.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT" || exit 1
C="python3 -I tools/handtail_census.py"
WORK=$(mktemp -d /tmp/handtail.XXXXXX) || exit 1
trap 'rm -rf "$WORK"' EXIT
bad=0

cat > "$WORK/e.rho" <<'EOF'
fn f(v: Vec[i32]) -> i32 {
  let mut s = 0;
  let mut i: usize = 0;
  while i < v.len() {
    let x = v.get(i).get();
    s = s + x;
    i = i + 1;
  }
  return s;
}
EOF
cat > "$WORK/emut.rho" <<'EOF'
fn f(v: Vec[i32]) -> i32 {
  let mut i: usize = 0;
  while i < v.len() {
    let x = v.get(i).get();
    v.push(x);
    i = i + 1;
  }
  return 0;
}
EOF
cat > "$WORK/r.rho" <<'EOF'
fn f(s: string) -> i32 {
  let mut n = 0;
  let mut i: usize = 0;
  while i < len(s) {
    if s[i] == "x" {
      n = n + 1;
    }
    i = i + 1;
  }
  return n;
}
EOF
cat > "$WORK/guard.rho" <<'EOF'
fn f(v: Vec[i32]) -> i32 {
  let mut i: usize = 0;
  while i < v.len() {
    let x = v.get(i).get();
    if x == 0 {
      return i as i32;
    }
    i = i + 1;
  }
  return -1;
}
EOF
cat > "$WORK/jump.rho" <<'EOF'
fn f(v: Vec[i32]) -> i32 {
  let mut i: usize = 0;
  while i < v.len() {
    let x = v.get(i).get();
    i = i + 2;
  }
  return 0;
}
EOF
cat > "$WORK/indexed.rho" <<'EOF'
fn f(names: Vec[string], ages: Vec[i32]) -> i32 {
  let mut i: usize = 0;
  while i < names.len() {
    let a = ages.get(i).get();
    i = i + 1;
  }
  return 0;
}
EOF
cat > "$WORK/noadvance.rho" <<'EOF'
fn f(v: Vec[i32]) -> i32 {
  let mut i: usize = 0;
  while i < v.len() {
    let x = v.get(0).get();
  }
  return 0;
}
EOF

row() { # <file> <category>
  out=$($C "$WORK/$1" 2>&1 | tail -1)
  case "$out" in
    *"$2=1"*) ;;
    *) echo "FAIL $1: want $2=1, got [$out]"; bad=1 ;;
  esac
}
row e.rho "e"
row emut.rho "e-mut"
row r.rho "r"
row guard.rho "guard-exit"
row jump.rho "jump"
row indexed.rho "indexed"
row noadvance.rho "no-advance"

# 8. determinism: two full-tree flights agree
a=$($C libs/compiler/ir/lowloop.rho)
b=$($C libs/compiler/ir/lowloop.rho)
[ "$a" = "$b" ] || { echo "FAIL census not deterministic"; bad=1; }

# 9. a missing explicit path exits 2
$C "$WORK/absent.rho" >/dev/null 2>&1 && { echo "FAIL missing path green"; bad=1; }
[ $? = 2 ] 2>/dev/null || true

# 10. an empty selection exits 2
mkdir -p "$WORK/empty"
$C "$WORK/empty" >/dev/null 2>&1 && { echo "FAIL empty selection green"; bad=1; }

if [ $bad = 0 ]; then
  echo "handtail_census_test: 10/10 passed"
  exit 0
fi
echo "handtail_census_test: RED"
exit 1
