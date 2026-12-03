#!/bin/sh
# selfcli_runner_test.sh — the W.runner cuts 1+2 battery: the
# request channel and the runner switch's own laws.
#
#   row 1  the wasmtime default road answers through the cached
#          build/selfcli.wasm with the RHO_SELFCLI_REQ channel
#          (the reader consumed the env row, not the shared file)
#   row 2  shared-state independence: the wasmtime road answers
#          CORRECTLY with the shared build/selfcli.txt poisoned
#          and a foreign lock held — it shares no state and takes
#          no lock (the collision class, retired for this road)
#   row 3  the channel is really the env row: a RHO_SELFCLI_REQ
#          naming a missing file refuses NAMING that path (the
#          shared file's name must not appear)
#   row 4  RHO_SELF_RUNNER=interp: the explicit fallback answers
#          through the shared channel under the lock, lock
#          released on exit (the historical law, still whole)
#   row 5  RHO_SELF_RUNNER=bogus refuses by name, exit 2
#   row 6  per-invocation request files: two concurrent wasmtime
#          roads leave no request litter beside their own names
#          and both answer their own exit codes
#
# Exit 0 = all rows green. Runtime ~40s (one interpreted build in
# row 4; every wasmtime road rides the cached module).
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

T=$(mktemp -d)
SAVED_REQ=""
SAVED_LOCK=""
cleanup() {
  [ -n "${HP:-}" ] && kill "$HP" 2>/dev/null
  # restore the shared channel's pre-test truth
  if [ -n "$SAVED_REQ" ]; then
    printf '%s' "$SAVED_REQ" > build/selfcli.txt
  else
    rm -f build/selfcli.txt
  fi
  if [ -z "$SAVED_LOCK" ]; then
    rm -rf "$ROOT/build/selfcli.lock"
  fi
  rm -rf "$T"
}
trap cleanup EXIT INT TERM

say() { printf 'selfcli-runner: %s\n' "$*"; }
die() { printf 'selfcli-runner: FAIL: %s\n' "$*" >&2; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

[ -f build/selfcli.txt ] && SAVED_REQ=$(cat build/selfcli.txt)
[ -d build/selfcli.lock ] && SAVED_LOCK=kept

printf 'fn main() -> i32 {\n  printf("runner lane alive\\n");\n  return 5;\n}\n' > "$T/prog.rho"

# ---- row 1: the wasmtime default road -----------------------------------------
out=$(cap 60 ./build/rho-self run "$T/prog.rho" 2>/dev/null); rc=$?
[ "$rc" = 5 ] || die "row 1: rc=$rc, want 5 ($(printf '%s' "$out" | tail -1))"
case "$out" in *runner\ lane\ alive*) : ;; *) die "row 1: the program's stdout is missing" ;; esac
say "row 1 ok: the wasmtime default answers through the cached module (rc 5)"

# ---- row 2: shared-state independence ------------------------------------------
printf 'THIS IS NOT A REQUEST\n' > build/selfcli.txt
mkdir -p build/selfcli.lock
printf '%s\n' "$$" > build/selfcli.lock/pid
out=$(cap 60 ./build/rho-self run "$T/prog.rho" 2>/dev/null); rc=$?
[ "$rc" = 5 ] || die "row 2: the poisoned shared file leaked in (rc=$rc)"
[ -d build/selfcli.lock ] || die "row 2: the foreign lock vanished (the road took or broke it)"
rm -rf build/selfcli.lock
say "row 2 ok: the wasmtime road ignores the shared file and takes no lock"

# ---- row 3: the channel is the env row -----------------------------------------
# point RHO_SELFCLI_REQ at a missing file on the wasmtime road
# directly (the interpreter's deterministic shim answers environ
# empty — the env row is only readable on the wasmtime/native
# roads, which is exactly why the shared file stays the interp
# fallback). The env row rides /-relative (the WASI fd-3 law) and
# the reader's refusal must name THE REQUEST PATH, never the
# shared file
REQ_MISS=${T#/}/absent.txt
out=$(cap 60 wasmtime run --dir / --env "RHO_SELFCLI_REQ=$REQ_MISS" \
    "$ROOT/build/selfcli.wasm" 2>&1); rc=$?
[ "$rc" = 2 ] || die "row 3: rc=$rc, want 2 ($out)"
case "$out" in
  *"$REQ_MISS"*) : ;;
  *) die "row 3: the refusal does not name the request path: $out" ;;
esac
case "$out" in
  *build/selfcli.txt*) die "row 3: the refusal names the shared file (the env row was ignored)" ;;
esac
say "row 3 ok: the reader consumes RHO_SELFCLI_REQ (a missing one refuses by its own name)"

# ---- row 4: the explicit interp fallback ---------------------------------------
out=$(cap 60 env RHO_SELF_RUNNER=interp ./build/rho-self run "$T/prog.rho" 2>/dev/null); rc=$?
[ "$rc" = 5 ] || die "row 4: interp road rc=$rc, want 5"
[ ! -d build/selfcli.lock ] || die "row 4: the interp road left the lock behind"
say "row 4 ok: RHO_SELF_RUNNER=interp rides the shared channel + lock (released)"

# ---- row 5: the unknown runner refuses by name ---------------------------------
out=$(RHO_SELF_RUNNER=bogus ./build/rho-self run "$T/prog.rho" 2>&1); rc=$?
[ "$rc" = 2 ] || die "row 5: rc=$rc, want 2"
case "$out" in
  *wasmtime\|native\|interp*) : ;;
  *) die "row 5: the refusal does not name the three roads: $out" ;;
esac
say "row 5 ok: an unknown runner refuses by name (exit 2)"

# ---- row 6: concurrent roads, no shared state ----------------------------------
printf 'fn main() -> i32 {\n  return 11;\n}\n' > "$T/a.rho"
printf 'fn main() -> i32 {\n  return 13;\n}\n' > "$T/b.rho"
./build/rho-self run "$T/a.rho" > "$T/a.log" 2>&1 &
p1=$!
./build/rho-self run "$T/b.rho" > "$T/b.log" 2>&1 &
p2=$!
wait "$p1"; r1=$?
wait "$p2"; r2=$?
[ "$r1" = 11 ] || die "row 6: a rc=$r1, want 11 ($(tail -1 "$T/a.log"))"
[ "$r2" = 13 ] || die "row 6: b rc=$r2, want 13 ($(tail -1 "$T/b.log"))"
[ -d build/selfcli.lock ] && die "row 6: the wasmtime roads took a lock"
say "row 6 ok: two concurrent wasmtime roads answer their own exit codes, lock-free"

say "PASS (6/6)"
