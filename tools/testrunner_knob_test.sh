#!/bin/sh
# testrunner_knob_test.sh — the W.runner cut 4 battery: boot's
# test-runner knob (RHO_TEST_RUNNER, wasmtime the default) and its
# interp-pin laws.
#
#   row 1  the wasmtime default answers a plain fixture
#   row 2  RHO_TEST_RUNNER=interp answers the same fixture (the
#          explicit fallback rides the historical engine)
#   row 3  an unknown runner refuses by name at the head (exit 2,
#          no case runs)
#   row 4  the host-guard class rides interp under the default:
#          the stack-overflow fixture pins the interpreter's own
#          recursion law (its first wasmtime flight answered the
#          ENGINE's trap, exit 134 — the scan is the fix, the red
#          recorded in the landing)
#   row 5  the deterministic-shim class rides interp under the
#          default: process_test pins the empty argv/environ
#          answers (wasmtime answers the real host — the import
#          scan is the fix, the red recorded in the landing)
#
# Exit 0 = all rows green. Seconds each; the fixtures are tiny.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

say() { printf 'testrunner-knob: %s\n' "$*"; }
die() { printf 'testrunner-knob: FAIL: %s\n' "$*" >&2; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

TD=$(mktemp -d /tmp/trk-XXXXXX)
PROG=$TD/prog_test.rho
cleanup() { rm -rf "$TD"; }
trap cleanup EXIT INT TERM
printf '// out: knob lane\n// exit: 4\nfn main() -> i32 {\n  printf("knob lane\\n");\n  return 4;\n}\n' > "$PROG"

# ---- row 1: the wasmtime default -----------------------------------------------
out=$(cap 60 ./build/rho test "$PROG" 2>&1); rc=$?
[ "$rc" = 0 ] || die "row 1: rc=$rc ($out)"
case "$out" in *"1/1 passed"*) : ;; *) die "row 1: no green count: $out" ;; esac
say "row 1 ok: the wasmtime default answers"

# ---- row 2: the explicit interp fallback ----------------------------------------
out=$(cap 60 env RHO_TEST_RUNNER=interp ./build/rho test "$PROG" 2>&1); rc=$?
[ "$rc" = 0 ] || die "row 2: rc=$rc ($out)"
case "$out" in *"1/1 passed"*) : ;; *) die "row 2: no green count: $out" ;; esac
say "row 2 ok: RHO_TEST_RUNNER=interp answers"

# ---- row 3: the unknown runner refuses by name ----------------------------------
out=$(RHO_TEST_RUNNER=bogus ./build/rho test "$PROG" 2>&1); rc=$?
[ "$rc" = 2 ] || die "row 3: rc=$rc, want 2 ($out)"
case "$out" in
  *wasmtime\|interp*) : ;;
  *) die "row 3: the refusal does not name the lanes: $out" ;;
esac
case "$out" in
  *"ok   "*) die "row 3: cases ran before the refusal" ;;
esac
say "row 3 ok: an unknown runner refuses at the head (exit 2, nothing ran)"

# ---- row 4: the host-guard class (interp under the default) ----------------------
out=$(cap 60 ./build/rho test tests/corpus/083_stack_overflow_test.rho 2>&1); rc=$?
[ "$rc" = 0 ] || die "row 4: rc=$rc ($out)"
say "row 4 ok: the stack-overflow fixture rides interp under the default (its guard is the interpreter's own law)"

# ---- row 5: the deterministic-shim class (interp under the default) --------------
out=$(cap 60 ./build/rho test tests/std/process_test.rho 2>&1); rc=$?
[ "$rc" = 0 ] || die "row 5: rc=$rc ($out)"
say "row 5 ok: process_test rides interp under the default (its goldens pin the shim's answers)"

say "PASS (5/5)"
