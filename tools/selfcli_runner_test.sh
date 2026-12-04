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
#   row 3b the A7 seat: an out-of-tree source builds through the
#          staging law (the containing dir copies under the tree,
#          the artifacts move back beside the original)
#   row 3c a nonexistent source refuses by name (the read failure
#          names the path)
#   row 4  RHO_SELF_RUNNER=interp: the explicit fallback answers
#          through the shared channel under the lock, lock
#          released on exit (the historical law, still whole)
#   row 5  RHO_SELF_RUNNER=bogus refuses by name, exit 2
#   row 6  per-invocation request files: two concurrent wasmtime
#          roads leave no request litter beside their own names
#          and both answer their own exit codes
#   row 9  -o refuses at the face (the channel has no -o row; the
#          artifact derives beside the source), nothing written
#   row 10 the same refusal under the interp road (parity by
#          construction — the refusal sits before the runner switch)
#   row 11 the wasm write-fail arm of the driver's write+exit tail
#          (P8 lever 4 cut d): an in-tree source in an unwritable
#          directory answers exit 1 and the rho-self: stderr prefix
#          (the wrapper's write-fail text, mirrored at
#          build_out_write_exit), and no artifact exists
#   row 12 the native road's own arm: --target=linux/arm64 in the
#          same unwritable directory answers exit 1 and the rho-self:
#          prefix from native_write_exit (the ELF writer returns
#          bytes; the driver's write is the only writer), no artifact
#   row 13 the threads profile rides the OLD return path (the
#          routing guard at zz_selfcli's build arm): a
#          `// concurrent: true` fixture builds through
#          --target=wasm32/wasi-threads, rc 0, the artifact's memory
#          is SHARED — the validator refuses it without
#          --enable-threads and accepts it with (leg 5's own
#          distinction; wasm-objdump -x names `shared` when present)
#   row 13b the plain-build control: the same road, no target — the
#          artifact validates plain (a shared memory cannot)
#
# Exit 0 = all rows green. Runtime ~50s (one interpreted build in
# row 4; every wasmtime road rides the cached module; row 3b pays
# one staged compile).
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

T=$(mktemp -d)
WFDIR="$ROOT/build/selfcli-wfail.$$"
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
  chmod 755 "$WFDIR" 2>/dev/null
  rm -rf "$T" "$WFDIR"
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
# fallback). The env row rides ROOT-relative (the road's one
# preopen, guest cwd = the tree root) and the reader's refusal must
# name THE REQUEST PATH, never the shared file
REQ_MISS=build/selfcli-runner-absent-probe.txt
out=$(cd "$ROOT" && cap 60 wasmtime run --dir . --env "RHO_SELFCLI_REQ=$REQ_MISS" \
    build/selfcli.wasm 2>&1); rc=$?
[ "$rc" = 2 ] || die "row 3: rc=$rc, want 2 ($out)"
case "$out" in
  *"$REQ_MISS"*) : ;;
  *) die "row 3: the refusal does not name the request path: $out" ;;
esac
case "$out" in
  *build/selfcli.txt*) die "row 3: the refusal names the shared file (the env row was ignored)" ;;
esac
say "row 3 ok: the reader consumes RHO_SELFCLI_REQ (a missing one refuses by its own name)"

# ---- row 3b: the A7 seat — an out-of-tree source builds via staging -------------
# the wasmtime road's one preopen is the tree root (the reserved
# std/ law), so an out-of-tree source is STAGED: the containing
# directory copies under build/selfcli-stage.$$ and the artifacts
# move back beside the ORIGINAL source (A7: the artifact lands
# beside the source, from a plain project directory)
rm -f "$T/prog.wasm"
out=$(cap 120 ./build/rho-self build "$T/prog.rho" 2>&1); rc=$?
[ "$rc" = 0 ] || die "row 3b: the staged out-of-tree build failed (rc=$rc): $out"
[ -s "$T/prog.wasm" ] || die "row 3b: the artifact never landed beside the original source"
wasmtime run "$T/prog.wasm" >/dev/null 2>&1
[ "$?" = 5 ] || die "row 3b: the staged artifact exits $?, want 5"
say "row 3b ok: an out-of-tree source builds through staging (artifact beside the original)"

# ---- row 3c: a nonexistent path refuses by name ---------------------------------
out=$(cap 60 ./build/rho-self build "$T/absent_prog.rho" 2>&1); rc=$?
[ "$rc" = 2 ] || die "row 3c: rc=$rc, want 2 ($out)"
case "$out" in
  *"cannot read"*) : ;;
  *) die "row 3c: the refusal does not name the read failure: $out" ;;
esac
say "row 3c ok: a nonexistent source refuses by name"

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

# ---- row 9: -o refuses at the face (the derived-artifact law) ----
rm -f "$T/row9_out.wasm"
out=$(./build/rho-self build "$T/prog.rho" -o "$T/row9_out.wasm" 2>&1); rc=$?
[ "$rc" = 2 ] || die "row 9: rc=$rc, want 2 ($out)"
case "$out" in
  *"-o is not a self-road flag"*) : ;;
  *) die "row 9: the refusal does not name the flag: $out" ;;
esac
[ -f "$T/row9_out.wasm" ] && die "row 9: the refused -o wrote an artifact"
say "row 9 ok: -o refuses by name on the wasmtime road, nothing written"

# ---- row 10: the same refusal under the interp road (parity) ----
rm -f "$T/row10_out.wasm"
out=$(env RHO_SELF_RUNNER=interp ./build/rho-self build "$T/prog.rho" -o "$T/row10_out.wasm" 2>&1); rc=$?
[ "$rc" = 2 ] || die "row 10: rc=$rc, want 2 ($out)"
[ -f "$T/row10_out.wasm" ] && die "row 10: the refused -o wrote an artifact"
case "$out" in
  *"-o is not a self-road flag"*) : ;;
  *) die "row 10: the interp road's refusal does not name the flag: $out" ;;
esac
say "row 10 ok: the interp road refuses -o identically (parity by construction)"

# ---- row 11: the wasm write-fail arm of the write+exit twin ----
# P8 lever 4 cut d's exit site (driver/lib.rho build_out_write_exit):
# the driver writes <stem>.wasm itself and mirrors the wrapper's
# write-fail arm on failure — eprintf("rho-self: {}", e); exit(1).
# The fixture sits IN-TREE (no staging: the artifact must land in the
# unwritable directory itself) in a directory with the write bit
# stripped. The captures live outside the fixture dir (the staging
# move-back glob is "<stem>.*"; here nothing stages at all, but the
# capture never rides beside a fixture on principle)
mkdir -p "$WFDIR"
printf 'fn main() -> i32 {\n  printf("wfail\\n");\n  return 0;\n}\n' > "$WFDIR/prog.rho"
chmod 555 "$WFDIR"
out=$(cap 60 ./build/rho-self build "$WFDIR/prog.rho" 2> "$T/row11.err"); rc=$?
chmod 755 "$WFDIR"
[ "$rc" = 1 ] || die "row 11: rc=$rc, want 1 — the write-fail arm must exit 1 ($(cat "$T/row11.err"))"
case "$(cat "$T/row11.err")" in
  *"rho-self: open failed"*) : ;;
  *) die "row 11: the write-fail arm's rho-self: prefixed text is missing: $(cat "$T/row11.err")" ;;
esac
[ -f "$WFDIR/prog.wasm" ] && die "row 11: the failed build left an artifact behind"
say "row 11 ok: the wasm write-fail arm answers exit 1 with the rho-self: prefix, nothing written"

# ---- row 12: the native road's own write-fail arm ----------------
# native_write_exit (driver/write_exit.rho) derives
# <stem>.linux-<arch> itself and mirrors the same arm — the exec
# road's only writer (build_native_os_dl_write_exit returns bytes).
# No native exec needed: the refusal is the face under test
chmod 555 "$WFDIR"
out=$(cap 90 ./build/rho-self build "$WFDIR/prog.rho" --target=linux/arm64 2> "$T/row12.err"); rc=$?
chmod 755 "$WFDIR"
[ "$rc" = 1 ] || die "row 12: rc=$rc, want 1 ($(cat "$T/row12.err"))"
case "$(cat "$T/row12.err")" in
  *"rho-self: open failed"*) : ;;
  *) die "row 12: native_write_exit's rho-self: prefixed text is missing: $(cat "$T/row12.err")" ;;
esac
[ -f "$WFDIR/prog.linux-arm64" ] && die "row 12: the failed native build left an artifact behind"
say "row 12 ok: the native write-fail arm answers exit 1 with the rho-self: prefix, nothing written"

# ---- row 13: the threads profile rides the OLD return path -------
# zz_selfcli's routing guard (target != "wasm32/wasi-threads" &&
# !has_flag(flags, 119)) keeps the threads profile off the write+exit
# twin: the post-pass marks the memory SHARED before the bytes are
# taken. The fixture carries an Atomic (the plain profile refuses
# atomics at lower — a routing flip answers rc 1 with the named
# refusal, and a skipped post-pass answers an unshared artifact)
printf '// concurrent: true\nfn main() -> i32 {\n  let c = Atomic.new(7);\n  c.store(9);\n  printf("n {}\\n", c.load());\n  return 0;\n}\n' > "$T/conc.rho"
rm -f "$T/conc.wasm"
out=$(cap 60 ./build/rho-self build "$T/conc.rho" --target=wasm32/wasi-threads 2> "$T/row13.err"); rc=$?
[ "$rc" = 0 ] || die "row 13: rc=$rc, want 0 ($(cat "$T/row13.err"))"
[ -s "$T/conc.wasm" ] || die "row 13: the threads artifact never landed beside the source"
if command -v wasm-validate >/dev/null 2>&1; then
    wasm-validate "$T/conc.wasm" >/dev/null 2> "$T/row13.val"
    [ "$?" != 0 ] || die "row 13: the threads artifact validates WITHOUT the threads feature — the memory is not shared"
    case "$(cat "$T/row13.val")" in
      *"memory may not be shared"*) : ;;
      *) die "row 13: the plain validator's refusal is not the shared-memory law: $(cat "$T/row13.val")" ;;
    esac
    cap 60 wasm-validate --enable-threads "$T/conc.wasm" >/dev/null 2>&1 \
        || die "row 13: the threads artifact does not validate under --enable-threads"
fi
if command -v wasm-objdump >/dev/null 2>&1; then
    wasm-objdump -x "$T/conc.wasm" 2>/dev/null | grep -q "shared" \
        || die "row 13: wasm-objdump sees no shared memory in the threads artifact"
fi
say "row 13 ok: the threads profile answers rc 0 through the old path, memory shared"

# ---- row 13b: the plain-build control -----------------------------
# the same road, no target — the write+exit twin's artifact must
# validate PLAIN (a shared memory cannot): the post-pass never leaks
# into the plain profile
printf 'fn main() -> i32 {\n  return 3;\n}\n' > "$T/plainc.rho"
rm -f "$T/plainc.wasm"
out=$(cap 60 ./build/rho-self build "$T/plainc.rho" 2> "$T/row13b.err"); rc=$?
[ "$rc" = 0 ] || die "row 13b: rc=$rc, want 0 ($(cat "$T/row13b.err"))"
[ -s "$T/plainc.wasm" ] || die "row 13b: the plain artifact never landed beside the source"
if command -v wasm-validate >/dev/null 2>&1; then
    cap 60 wasm-validate "$T/plainc.wasm" >/dev/null 2>&1 \
        || die "row 13b: the plain artifact does not validate plain (shared memory leaked into the plain profile)"
fi
say "row 13b ok: the plain control validates plain — the plain profile stays unshared"

say "PASS (14/14)"
