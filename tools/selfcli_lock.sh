# tools/selfcli_lock.sh — mutual exclusion for build/selfcli.txt
# (the collision law of sessions 38/49/51, made structural).
#
# The language has no argv: the rho-self wrapper and any direct
# writer (ring.sh's grandchild) communicate the request through
# the ONE file build/selfcli.txt, and the reader (zz_selfcli.rho)
# only opens it ~10s in — after the whole self compiler has been
# interpreted — so two concurrent writers corrupt each other
# almost deterministically (both read the LAST write).
#
# Protocol: hold build/selfcli.lock (an atomic mkdir) across the
# entire write -> read -> build -> release window.
#   - stale healing: the owner pid rides inside the lock; a dead
#     owner (killed hard, no trap ran) is taken over silently
#   - bounded waiting: RHO_SELFCLI_WAIT seconds (default 600),
#     then a LOUD refusal (exit 75) instead of silent corruption
#
# Sourced, not run. Callers set ROOT (the repo root) or it is
# derived from $0's layout (build/rho-self and tools/* both sit
# one level below the root).
: "${ROOT:=$(cd "$(dirname "$0")/.." 2>/dev/null && pwd)}"
SELFCLI_LOCK="$ROOT/build/selfcli.lock"

selfcli_acquire() {
  mkdir -p "$ROOT/build" 2>/dev/null
  _waited=0
  _cap=${RHO_SELFCLI_WAIT:-600}
  until mkdir "$SELFCLI_LOCK" 2>/dev/null; do
    _owner=$(cat "$SELFCLI_LOCK/pid" 2>/dev/null)
    if [ -n "$_owner" ] && ! selfcli_alive "$_owner"; then
      # stale holder: its process is gone, the lock directory
      # stayed (SIGKILL runs no cleanup) — take it over
      rm -rf "$SELFCLI_LOCK"
      continue
    fi
    if [ "$_waited" -eq 0 ]; then
      echo "rho-self: waiting for the selfcli lock (held by pid ${_owner:-unknown})" >&2
    fi
    if [ "$_waited" -ge "$_cap" ]; then
      echo "rho-self: the selfcli lock stayed held for ${_cap}s (pid ${_owner:-unknown}); refusing to share build/selfcli.txt — raise RHO_SELFCLI_WAIT or remove the holder" >&2
      exit 75
    fi
    _waited=$((_waited + 1))
    sleep 1
  done
  printf '%s\n' "$$" > "$SELFCLI_LOCK/pid"
}

# THE LIVENESS PROBE (the 2026-12-01 ring-flight find, session
# 210): `kill -0` FAILS with EPERM for any pid the caller may not
# signal — a sandboxed caller reads EVERY out-of-sandbox pid as
# dead and the stale-heal below STEALS a live holder's lock (the
# ring's leg-2 lock was stolen mid-flight by a sandboxed gate leg's
# shim exactly this way; the request file was clobbered and a
# second compiler instance ran beside the flight). `ps -p` reads
# the process table, not the signal right, so it answers the same
# for live and dead pids from any context.
selfcli_alive() {
  ps -p "$1" >/dev/null 2>&1
}

selfcli_release() {
  # only the owner releases (a timed-out caller never gets here)
  if [ "$(cat "$SELFCLI_LOCK/pid" 2>/dev/null)" = "$$" ]; then
    rm -rf "$SELFCLI_LOCK"
  fi
}
