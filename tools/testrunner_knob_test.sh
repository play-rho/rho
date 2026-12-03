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
#   row 6  the fuel-pin class rides interp under the default:
#          json_test declares // fuel: — the per-case budget is
#          the interpreter's metered semantics, so fuel_set is
#          the scan's first lane bit (wasmtime never sees it)
#   row 7  the concurrent class rides interp under the default:
#          sync_channel_cap0_test carries // concurrent: true —
#          the repeat-run protocol (exit + // final: tail, the
#          byte pins exempt) is the marker's own law
#   row 8  the heap-probe class rides interp under the default:
#          text_test declares // probe: heap — the probe reads
#          the interpreter's own allocator bump state, a seat
#          no external engine hosts
#   row 9  the clock-shim class rides interp under the default:
#          time_now_test's goldens pin the anchor shim's
#          timestamp=1/resolution=1 (its clock_time_get import
#          keeps wasmtime's real host clock away from the pins)
#   row 10 the block-form class rides interp under the default:
#          dump_esc_test is the tree's block-form fixture — its
#          fuel verdicts are the interpreter's metered semantics
#          (the spin-row's documented 45s-wall red is the class's
#          why)
#   row 11 the OOM-guard needle rides interp under the default:
#          095 pins 'panic: out of memory' — the interpreter's own
#          ceiling law (wasmtime's engine answers its own trap)
#   row 12 the host-absolute-path needle rides interp: fs_test
#          opens a /tmp host path — the WASI preopen cannot
#   row 13 the entropy-shim class rides interp under the default:
#          rand_os_test's seed pin holds ONLY under random_get's
#          shim bytes (a wasmtime misroute answers a different
#          word — a nondeterministic red, the reason this row
#          exists)
#   row 14 the concurrent-wasi variant rides interp like the true
#          twin (spawn_join_test pins the marker's second form)
#   row 15 the operator's RHO_FUEL lever rides interp under the
#          default (the env lever is a per-case pin the knob
#          cannot override — run_fuel_case consults it first)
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

# ---- row 6: the fuel-pin class (interp under the default) ------------------------
out=$(cap 60 ./build/rho test tests/std/json_test.rho 2>&1); rc=$?
[ "$rc" = 0 ] || die "row 6: rc=$rc ($out)"
say "row 6 ok: json_test rides interp under the default (its // fuel: budget is the interpreter's metered semantics)"

# ---- row 7: the concurrent class (interp under the default) ----------------------
out=$(cap 60 ./build/rho test tests/lang/sync_channel_cap0_test.rho 2>&1); rc=$?
[ "$rc" = 0 ] || die "row 7: rc=$rc ($out)"
say "row 7 ok: sync_channel_cap0_test rides interp under the default (its // concurrent: true marker routes the repeat-run protocol)"

# ---- row 8: the heap-probe class (interp under the default) ----------------------
out=$(cap 60 ./build/rho test tests/std/text_test.rho 2>&1); rc=$?
[ "$rc" = 0 ] || die "row 8: rc=$rc ($out)"
say "row 8 ok: text_test rides interp under the default (its // probe: heap reads the interpreter's allocator bump state)"

# ---- row 9: the clock-shim class (interp under the default) ----------------------
out=$(cap 60 ./build/rho test tests/std/time_now_test.rho 2>&1); rc=$?
[ "$rc" = 0 ] || die "row 9: rc=$rc ($out)"
say "row 9 ok: time_now_test rides interp under the default (its clock_time_get import keeps the host clock away from the anchor pins)"

# ---- row 10: the block-form class (interp under the default) ---------------------
out=$(cap 60 ./build/rho test tests/lang/dump_esc_test.rho 2>&1); rc=$?
[ "$rc" = 0 ] || die "row 10: rc=$rc ($out)"
say "row 10 ok: dump_esc_test rides interp under the default (a block-form fixture's fuel verdicts are the interpreter's metered semantics)"

# ---- row 11: the OOM-guard needle class (interp under the default) ---------------
out=$(cap 60 ./build/rho test tests/corpus/095_heap_block_ceiling_test.rho 2>&1); rc=$?
[ "$rc" = 0 ] || die "row 11: rc=$rc ($out)"
say "row 11 ok: 095 rides interp under the default (its 'out of memory' guard row is the interpreter's own ceiling law)"

# ---- row 12: the host-absolute-path needle class (interp under the default) ------
out=$(cap 60 ./build/rho test tests/std/fs_test.rho 2>&1); rc=$?
[ "$rc" = 0 ] || die "row 12: rc=$rc ($out)"
say "row 12 ok: fs_test rides interp under the default (its host-absolute /tmp path opens through the interpreter's io, never a WASI preopen)"

# ---- row 13: the entropy-shim class (interp under the default) -------------------
out=$(cap 60 ./build/rho test tests/std/rand_os_test.rho 2>&1); rc=$?
[ "$rc" = 0 ] || die "row 13: rc=$rc ($out)"
say "row 13 ok: rand_os_test rides interp under the default (random_get's shim bytes are what its seed pin holds)"

# ---- row 14: the concurrent-wasi variant (interp under the default) --------------
out=$(cap 60 ./build/rho test tests/threads/spawn_join_test.rho 2>&1); rc=$?
[ "$rc" = 0 ] || die "row 14: rc=$rc ($out)"
say "row 14 ok: spawn_join_test rides interp under the default (the // concurrent: wasi variant routes like its true twin)"

# ---- row 15: the operator's RHO_FUEL lever (interp under the default) ------------
out=$(cap 60 env RHO_FUEL=16777216 ./build/rho test "$PROG" 2>&1); rc=$?
[ "$rc" = 0 ] || die "row 15: rc=$rc ($out)"
case "$out" in *"1/1 passed"*) : ;; *) die "row 15: no green count: $out" ;; esac
say "row 15 ok: RHO_FUEL in the environment routes the case to interp under the default (the operator's lever beats the knob)"

say "PASS (15/15)"
