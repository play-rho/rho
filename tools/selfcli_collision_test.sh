#!/bin/sh
# selfcli_collision_test.sh — the selfcli lock's proof (the
# sessions-38/49/51 collision law, made structural):
#   row 1  isolation: two concurrent rho-self builds of two
#          different programs must BOTH succeed with their OWN
#          artifacts. Pre-lock this is almost deterministic
#          corruption: the request is read ~10s in (the self
#          compiler is interpreted first), so both readers see
#          the LAST write and one artifact never appears.
#          Post-fix they serialize; both artifacts exec their
#          own exit code.
#   row 2  stale heal: a lock owned by a provably dead pid is
#          taken over without waiting.
#   row 3  loud timeout: a LIVE holder plus RHO_SELFCLI_WAIT=2
#          refuses (exit 75, named message) instead of sharing
#          the file; the holder's lock is left intact.
#   row 4  the liveness probe: selfcli_alive answers live for a
#          live pid and dead for a dead one — the probe is ps-based
#          (the 2026-12-01 find: kill -0 fails EPERM under a
#          sandboxed caller for every out-of-sandbox pid, and the
#          stale-heal then STEALS a live holder's lock; the probe
#          must not trust the signal right)
# Exit 0 = all rows green. Runtime ~60s (four interpreted builds:
# the lock's laws guard the interp fallback — the wasmtime default
# shares no state and pins its own no-lock half in
# selfcli_runner_test.sh).
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
. "$ROOT/tools/selfcli_lock.sh"

T=$(mktemp -d)
cleanup() {
  [ -n "${HP:-}" ] && kill "$HP" 2>/dev/null
  rm -rf "$T" "$SELFCLI_LOCK"
}
trap cleanup EXIT INT TERM
say() { printf 'selfcli-collision: %s\n' "$*"; }
die() { printf 'selfcli-collision: FAIL: %s\n' "$*"; exit 1; }

# ---- row 4: the liveness probe (runs first: no builds) --------------------------
sleep 30 & LP=$!
selfcli_alive "$LP" || die "row 4: the probe reads a LIVE pid as dead"
kill "$LP" 2>/dev/null; wait "$LP" 2>/dev/null
sleep 0.1 & DP=$!
wait "$DP" 2>/dev/null
selfcli_alive "$DP" && die "row 4: the probe reads a DEAD pid as live"
say "row 4 ok: the liveness probe answers ps-truth (live stays live, dead reads dead)"

# ---- row 1: concurrent isolation -----------------------------------------------
# W.runner: the DEFAULT road (wasmtime) shares no state at all —
# per-invocation request files, no lock — so the isolation is
# structural there and row 6 of selfcli_runner_test.sh pins the
# no-lock half. THIS row pins the same isolation on the interp
# fallback, where the lock is still the only protection (the
# serialization law, sessions-38/49/51)
printf 'fn main() -> i32 {\n  return 7;\n}\n' > "$T/a.rho"
printf 'fn main() -> i32 {\n  return 9;\n}\n' > "$T/b.rho"
RHO_SELF_RUNNER=interp ./build/rho-self build "$T/a.rho" > "$T/a.log" 2>&1 &
p1=$!
RHO_SELF_RUNNER=interp ./build/rho-self build "$T/b.rho" > "$T/b.log" 2>&1 &
p2=$!
wait "$p1"; r1=$?
wait "$p2"; r2=$?
[ "$r1" = 0 ] || die "row 1: concurrent build a rc=$r1: $(tail -1 "$T/a.log")"
[ "$r2" = 0 ] || die "row 1: concurrent build b rc=$r2: $(tail -1 "$T/b.log")"
[ -f "$T/a.wasm" ] || die "row 1: a.wasm missing (the request was swapped)"
[ -f "$T/b.wasm" ] || die "row 1: b.wasm missing (the request was swapped)"
wasmtime run "$T/a.wasm" >/dev/null 2>&1; [ "$?" = 7 ] || die "row 1: a exits $?, want 7"
wasmtime run "$T/b.wasm" >/dev/null 2>&1; [ "$?" = 9 ] || die "row 1: b exits $?, want 9"
[ ! -d "$SELFCLI_LOCK" ] || die "row 1: the lock did not release"
say "row 1 ok: two concurrent interp builds serialized under the lock (own artifacts, own exits)"

# ---- row 2: stale-lock healing -------------------------------------------------
rm -rf "$SELFCLI_LOCK"
sleep 0.1 & DEAD=$!
wait "$DEAD" 2>/dev/null
mkdir "$SELFCLI_LOCK"
printf '%s\n' "$DEAD" > "$SELFCLI_LOCK/pid"
RHO_SELF_RUNNER=interp ./build/rho-self build "$T/a.rho" > "$T/c.log" 2>&1 \
  || die "row 2: stale lock blocked a run: $(tail -1 "$T/c.log")"
[ ! -d "$SELFCLI_LOCK" ] || die "row 2: healed lock not released"
say "row 2 ok: a dead owner's lock heals and the interp run proceeds"

# ---- row 3: the loud timeout ----------------------------------------------------
rm -rf "$SELFCLI_LOCK"
sleep 60 & HP=$!
mkdir "$SELFCLI_LOCK"
printf '%s\n' "$HP" > "$SELFCLI_LOCK/pid"
out=$(RHO_SELF_RUNNER=interp RHO_SELFCLI_WAIT=2 ./build/rho-self build "$T/a.rho" 2>&1); rc=$?
[ "$rc" = 75 ] || die "row 3: expected exit 75, got $rc ($out)"
case "$out" in
  *selfcli*lock*) : ;;
  *) die "row 3: the refusal does not name the lock: $out" ;;
esac
[ -d "$SELFCLI_LOCK" ] || die "row 3: the timed-out caller released a lock it never held"
say "row 3 ok: a live holder makes the interp waiter fail loud (75), the lock intact"

say "PASS (4/4)"
