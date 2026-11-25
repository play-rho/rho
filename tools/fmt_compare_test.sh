#!/bin/sh
# fmt_compare_test.sh — the D2 instrument's own tests (the direct
# printer comparison, W.R19 A2's acceptance instrument). Eight
# controls, all through FMT_COMPARE_FILES (the override the battery
# affordance exists for — the full census is the gate's own flight,
# minutes; these rows are seconds):
#   1. a census over agreeing files answers N/N identical, rc 0
#   2. the census names the standing divergence EXACTLY:
#      std/collections/lib.rho's impl-`where` sites (A2's waiting
#      room, byte for byte as registered) — the row flips to 0
#      differ in the commit that lands A2, c_shadow_lint
#      control-4's shape
#   3. FMT_COMPARE_STRICT=1 turns that divergence into a failure
#      (the shape the gate leg takes once the printers agree)
#   4. FMT_COMPARE_STRICT=1 over agreeing files is green
#   5. a missing explicit path FAILS (the D1 hardening law: a
#      nonexistent selection must never answer a green 0/0)
#   6. an empty (whitespace-only) selection FAILS
#   7. the scratch driver is cleaned up on exit (the 2e law:
#      generated, never committed)
#   8. a workdir file rides the manifest beside a real tree file
#      (the override is not bound to the compiler tree)
#  SERIAL LAW: the scratch driver is a fixed name (the 2e leg's own
#  gitignored seat) — two concurrent instances would clobber each
#  other's driver, so the battery runs the tool strictly serially
#  and the tool's header carries the never-beside-leg-2e law.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
FC="sh tools/fmt_compare.sh"
WORK=$(mktemp -d /tmp/fmtcmptest.XXXXXX) || exit 1
trap 'rm -rf "$WORK"' EXIT
bad=0

cat > "$WORK/tiny.rho" <<'EOF'
fn add(a: i64, b: i64) -> i64 {
  return a + b;
}

fn main() -> i32 {
  let _ = add(2, 3);
  return 0;
}
EOF

# 1. census green over agreeing files
out=$(FMT_COMPARE_FILES="libs/compiler/modsys/lib.rho
$WORK/tiny.rho" $FC); rc=$?
[ $rc -eq 0 ] || { echo "FAIL 1 rc=$rc: $out"; bad=1; }
case "$out" in *"2/2 identical, 0 differ"*) ;; *) echo "FAIL 1 census: $out"; bad=1 ;; esac

# 2. the standing divergence named exactly
out=$(FMT_COMPARE_FILES="std/collections/lib.rho" $FC 2>&1); rc=$?
[ $rc -eq 0 ] || { echo "FAIL 2 rc=$rc: $out"; bad=1; }
case "$out" in *"0/1 identical, 1 differ"*) ;; *) echo "FAIL 2 census: $out"; bad=1 ;; esac
printf '%s\n' "$out" | grep -q "std/collections/lib.rho" \
  || { echo "FAIL 2 divergence not named: $out"; bad=1; }

# 3. STRICT red on the divergence
out=$(FMT_COMPARE_STRICT=1 FMT_COMPARE_FILES="std/collections/lib.rho" $FC 2>&1); rc=$?
[ $rc -ne 0 ] || { echo "FAIL 3 strict rc=0 on a divergence: $out"; bad=1; }
case "$out" in *"render differently between the printers"*) ;; *) echo "FAIL 3 no die message: $out"; bad=1 ;; esac

# 4. STRICT green over agreeing files
out=$(FMT_COMPARE_STRICT=1 FMT_COMPARE_FILES="$WORK/tiny.rho" $FC); rc=$?
[ $rc -eq 0 ] || { echo "FAIL 4 strict rc=$rc: $out"; bad=1; }

# 5. missing explicit path
out=$(FMT_COMPARE_FILES="$WORK/nothere.rho" $FC 2>&1); rc=$?
[ $rc -ne 0 ] || { echo "FAIL 5 missing path rc=0: $out"; bad=1; }
case "$out" in *"explicit path missing"*) ;; *) echo "FAIL 5 no refusal: $out"; bad=1 ;; esac

# 6. empty selection
out=$(FMT_COMPARE_FILES="   " $FC 2>&1); rc=$?
[ $rc -ne 0 ] || { echo "FAIL 6 empty selection rc=0: $out"; bad=1; }

# 7. the scratch driver cleaned up
[ -e libs/compiler/zz_gate_fmt.rho ] && { echo "FAIL 7 scratch driver left behind"; bad=1; }

# 8. the workdir file rode the manifest (row 1 asserted 2/2 — this
# row re-checks the boot rendering of the workdir file exists and
# equals the self rendering, the manifest order's byte law)
out=$(FMT_COMPARE_FILES="$WORK/tiny.rho" $FC)
case "$out" in *"1/1 identical"*) ;; *) echo "FAIL 8 workdir file: $out"; bad=1 ;; esac

if [ $bad -eq 0 ]; then
  echo "fmt_compare_test: 8/8 passed"
  exit 0
fi
echo "fmt_compare_test: RED"
exit 1
