#!/bin/sh
# modernize_loops_test.sh — the modernization converter's own tests.
# Twelve controls over the two conversion modes' guards, each named
# for the defect class it pins:
#   1. -e canonical element walk converts (count=1, the index gone)
#   2. -e comment/blank gap lines ride through unchanged
#   3. -e a body that references the index is REJECTED (parallel/jump
#      walks keep their index)
#   4. -e a body that pushes into the collection is REJECTED (the
#      while form re-reads .len() live; the for walks a snapshot)
#   5. -e a body that CLEARs the collection is REJECTED — the old
#      five-name mutator list missed clear/retain/append/reserve
#      (measured 2026-11-25: the clear shape converted and walked
#      elements the while form had already discarded)
#   6. -e a walk with NO tail increment is REJECTED (the swallow
#      class that hung the wave's first real battery)
#   7. -r a read-only body converts — the old guard searched for ANY
#      index reference and rejected every real range walk (the reads
#      it existed to allow); the heal accepts reads, rejects writes
#   8. -r a double-increment body is REJECTED — the old strip-trick
#      erased the mid-body increment too and converted a step-2 walk
#      to step-1 with the reassignment left inside the for body
#      (measured 2026-11-25)
#   9. -r a jump assignment (i = j + 1) is REJECTED
#  10. idempotence: the second run converts 0 and the bytes stand
#  11. no mode argument refuses with the usage text
#  12. the LIVE tree: a copy of the registration specimen converts
#     >=1 site and loop_audit stays clean on the converted copy
#     (the count flips when the modernization wave lands — the row
#     retires alongside it, c_shadow_lint_test's control-4 shape)
#  13. -r the SURVIVOR class is REJECTED (the index read after the
#     loop — the 2026-11-27 tier-0 flight's static_fixtures find)
#  14. -e the same class is REJECTED (the index vanishes entirely)
#  15. the survivor guard is not overbroad (a clean walk converts)
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
ML="python3 tools/modernize_loops.py"
LA="python3 tools/loop_audit.py"
WORK=$(mktemp -d /tmp/modloop.XXXXXX) || exit 1
trap 'rm -rf "$WORK"' EXIT
bad=0

# --- fixtures ------------------------------------------------------------
cat > "$WORK/e_canon.rho" <<'EOF'
fn total(v: Vec[i64]) -> i64 {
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
cat > "$WORK/e_gap.rho" <<'EOF'
fn total(v: Vec[i64]) -> i64 {
  let mut n: i64 = 0;
  let mut i: usize = 0;
  // the walk skips the header cell
  // (a second comment line)

  while i < v.len() {
    let x = v.get(i).get();
    n = n + x;
    i = i + 1;
  }
  return n;
}
EOF
cat > "$WORK/e_selfidx.rho" <<'EOF'
fn total(v: Vec[i64], w: Vec[i64]) -> i64 {
  let mut n: i64 = 0;
  let mut i: usize = 0;
  while i < v.len() {
    let x = v.get(i).get();
    n = n + w.get(i).get();
    i = i + 1;
  }
  return n;
}
EOF
cat > "$WORK/e_push.rho" <<'EOF'
fn total(v: Vec[i64]) -> i64 {
  let mut n: i64 = 0;
  let mut i: usize = 0;
  while i < v.len() {
    let x = v.get(i).get();
    n = n + x;
    v.push(n);
    i = i + 1;
  }
  return n;
}
EOF
cat > "$WORK/e_clear.rho" <<'EOF'
fn total(v: Vec[i64]) -> i64 {
  let mut n: i64 = 0;
  let mut i: usize = 0;
  while i < v.len() {
    let x = v.get(i).get();
    n = n + x;
    if n > 100 {
      v.clear();
    }
    i = i + 1;
  }
  return n;
}
EOF
cat > "$WORK/e_noinc.rho" <<'EOF'
fn total(v: Vec[i64]) -> i64 {
  let mut n: i64 = 0;
  let mut i: usize = 0;
  while i < v.len() {
    let x = v.get(i).get();
    n = n + x;
    advance(mut i);
  }
  return n;
}
EOF
cat > "$WORK/r_read.rho" <<'EOF'
fn count(s: string) -> i64 {
  let mut n: i64 = 0;
  let mut i: usize = 0;
  while i < len(s) {
    let c = s.get(i).get();
    if c == 97 {
      n = n + 1;
    }
    i = i + 1;
  }
  return n;
}
EOF
cat > "$WORK/r_dbl.rho" <<'EOF'
fn skip(s: string) -> i64 {
  let mut i: usize = 0;
  while i < len(s) {
    i = i + 1;
    i = i + 1;
  }
  return i;
}
EOF
cat > "$WORK/r_jump.rho" <<'EOF'
fn find(s: string, at: usize) -> i64 {
  let mut i: usize = 0;
  while i < len(s) {
    if i == at {
      i = i + 2;
    } else {
      i = i + 1;
    }
  }
  return i;
}
EOF

# --- 1. -e canonical converts -------------------------------------------
out=$($ML -e "$WORK/e_canon.rho"); rc=$?
case "$out" in *"converted 1"*) ;; *) echo "FAIL 1 count: $out"; bad=1 ;; esac
grep -q "for x in v.items()" "$WORK/e_canon.rho" || { echo "FAIL 1 for-form missing"; bad=1; }
grep -q "let mut i: usize = 0" "$WORK/e_canon.rho" && { echo "FAIL 1 index decl survived"; bad=1; }
grep -q "i = i + 1;" "$WORK/e_canon.rho" && { echo "FAIL 1 tail increment survived"; bad=1; }

# --- 2. -e gap rides through --------------------------------------------
out=$($ML -e "$WORK/e_gap.rho")
case "$out" in *"converted 1"*) ;; *) echo "FAIL 2 count: $out"; bad=1 ;; esac
grep -q "// the walk skips the header cell" "$WORK/e_gap.rho" || { echo "FAIL 2 comment lost"; bad=1; }
grep -q "for x in v.items()" "$WORK/e_gap.rho" || { echo "FAIL 2 for-form missing"; bad=1; }

# --- 3. -e body references the index ------------------------------------
$ML -e "$WORK/e_selfidx.rho" > /dev/null
grep -q "for x in" "$WORK/e_selfidx.rho" && { echo "FAIL 3 index-referencing walk converted"; bad=1; }
grep -q "while i < v.len()" "$WORK/e_selfidx.rho" || { echo "FAIL 3 walk altered"; bad=1; }

# --- 4. -e push mutation -------------------------------------------------
$ML -e "$WORK/e_push.rho" > /dev/null
grep -q "for x in" "$WORK/e_push.rho" && { echo "FAIL 4 mutating walk converted"; bad=1; }

# --- 5. -e clear mutation (the healed list) ------------------------------
$ML -e "$WORK/e_clear.rho" > /dev/null
grep -q "for x in" "$WORK/e_clear.rho" && { echo "FAIL 5 clear walk converted"; bad=1; }

# --- 6. -e no tail increment --------------------------------------------
$ML -e "$WORK/e_noinc.rho" > /dev/null
grep -q "for x in" "$WORK/e_noinc.rho" && { echo "FAIL 6 increment-less walk converted"; bad=1; }

# --- 7. -r read-only body converts (the healed guard) --------------------
out=$($ML -r "$WORK/r_read.rho")
case "$out" in *"converted 1"*) ;; *) echo "FAIL 7 count: $out"; bad=1 ;; esac
grep -q "for i in 0..len(s)" "$WORK/r_read.rho" || { echo "FAIL 7 for-form missing"; bad=1; }
grep -q "s.get(i).get()" "$WORK/r_read.rho" || { echo "FAIL 7 body read lost"; bad=1; }
grep -q "i = i + 1;" "$WORK/r_read.rho" && { echo "FAIL 7 tail increment survived"; bad=1; }

# --- 8. -r double increment rejected (the healed guard) ------------------
$ML -r "$WORK/r_dbl.rho" > /dev/null
grep -q "for i in" "$WORK/r_dbl.rho" && { echo "FAIL 8 step-2 walk converted"; bad=1; }
grep -q "while i < len(s)" "$WORK/r_dbl.rho" || { echo "FAIL 8 walk altered"; bad=1; }

# --- 9. -r jump assignment rejected --------------------------------------
$ML -r "$WORK/r_jump.rho" > /dev/null
grep -q "for i in" "$WORK/r_jump.rho" && { echo "FAIL 9 jump walk converted"; bad=1; }

# --- 10. idempotence ------------------------------------------------------
cp "$WORK/r_read.rho" "$WORK/r_read_once.rho"
$ML -r "$WORK/r_read_once.rho" > /dev/null
out2=$($ML -r "$WORK/r_read_once.rho")
case "$out2" in *"converted 0"*) ;; *) echo "FAIL 10 second run: $out2"; bad=1 ;; esac
cmp -s "$WORK/r_read.rho" "$WORK/r_read_once.rho" || { echo "FAIL 10 bytes drifted"; bad=1; }

# --- 11. usage refusal ----------------------------------------------------
out=$($ML 2>&1); rc=$?
[ $rc -ne 0 ] || { echo "FAIL 11 rc=0 without a mode"; bad=1; }
case "$out" in *modernize_loops*) ;; *) echo "FAIL 11 no usage text: $out"; bad=1 ;; esac

# --- 12. the live tree: grip on a copy ------------------------------------
# (link.rho carries 10 canonical -e shapes today, 9 of which consent —
# the rest of its pattern matches reference the index and keep it; the
# row flips when the modernization wave lands, control-4's shape)
cp libs/compiler/backends/native/link.rho "$WORK/live_copy.rho"
# the wave's clear-shape class is EXHAUSTED tree-wide (the 2026-11-30
# while→for batch emptied it: a -e dry sweep over every libs/compiler
# file answers 0), so the live grip grafts one canonical walk into the
# live copy — real tree text stays the substrate, and the count is
# demanded at EXACTLY 1: a second conversion would be a live shape the
# batch's exhaustion census missed, and the row names it
cat >> "$WORK/live_copy.rho" <<'EOF'

fn zz_grip_walk(rows: Vec[string]) -> i64 {
  let mut n: i64 = 0;
  let mut i: usize = 0;
  while i < rows.len() {
    let r = rows.get(i).get();
    n = n + len(r) as i64;
    i += 1;
  }
  return n;
}
EOF
out=$($ML -e "$WORK/live_copy.rho")
n=$(printf '%s\n' "$out" | sed 's/.*converted //')
case "$n" in 1) ;; *) echo "FAIL 12 live grip: $out (want exactly 1)"; bad=1 ;; esac
$LA "$WORK/live_copy.rho" > /dev/null || { echo "FAIL 12 loop_audit red on converted copy"; bad=1; }

# --- 13. -r the SURVIVOR class is REJECTED (the 2026-11-27 tier-0
# flight find: static_fixtures' pad-to-width while kept reading the
# index's final value after the loop; the for binder is scoped to
# the body, so the dangling read refuses — loudly, but only when
# some battery flies the file. The converter now refuses at the
# source: the hand form keeps the value alive.)
cat > "$WORK/r_survivor.rho" <<'EOF'
fn pad(f: Vec[u8], s: string) -> Vec[u8] {
  let mut si: usize = 0;
  while si < len(s) {
    f.push(s[si]);
    si = si + 1;
  }
  while si < 10 {
    f.push(32);
    si = si + 1;
  }
  return f;
}
EOF
cp "$WORK/r_survivor.rho" "$WORK/r_survivor_before.rho"
$ML -r "$WORK/r_survivor.rho" > /dev/null
cmp -s "$WORK/r_survivor.rho" "$WORK/r_survivor_before.rho" \
  || { echo "FAIL 13 survivor converted (the dangling-read class)"; bad=1; }

# --- 14. -e the same class is REJECTED (the index vanishes in the
# element form, so any post-loop mention breaks the same way)
cat > "$WORK/e_survivor.rho" <<'EOF'
fn total(v: Vec[i64]) -> i64 {
  let mut n: i64 = 0;
  let mut i: usize = 0;
  while i < v.len() {
    let x = v.get(i).get();
    n = n + x;
    i = i + 1;
  }
  printf("walked {}\n", i);
  return n;
}
EOF
cp "$WORK/e_survivor.rho" "$WORK/e_survivor_before.rho"
$ML -e "$WORK/e_survivor.rho" > /dev/null
cmp -s "$WORK/e_survivor.rho" "$WORK/e_survivor_before.rho" \
  || { echo "FAIL 14 -e survivor converted"; bad=1; }

# --- 15. the guard is not overbroad: a clean walk on the SAME
# shapes (binder absent after the loop) still converts
cat > "$WORK/r_clean_after.rho" <<'EOF'
fn pad(f: Vec[u8], s: string) -> Vec[u8] {
  let mut si: usize = 0;
  while si < len(s) {
    f.push(s[si]);
    si = si + 1;
  }
  f.push(32);
  return f;
}
EOF
$ML -r "$WORK/r_clean_after.rho" > /dev/null
grep -q "for si in 0..len(s)" "$WORK/r_clean_after.rho" \
  || { echo "FAIL 15 clean walk refused by the survivor guard"; bad=1; }

if [ $bad -eq 0 ]; then
  echo "modernize_loops_test: 15/15 passed"
  exit 0
fi
echo "modernize_loops_test: RED"
exit 1
