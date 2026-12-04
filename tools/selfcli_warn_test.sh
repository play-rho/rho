#!/bin/sh
# selfcli_warn_test.sh — the W.D7b advisory channel's judge on the
# SELF road. The chained-rebuild lint (check/exprty.rho's retargeted
# advisory, 2026-12-04) answers only as a build-stderr warn —
# invisible to every suite pin, and boot's selftest rows judge only
# boot's C road — so the self road's advisory channel gets its own
# battery:
#
#   row 1  a chained `x = x + a + b` fixture builds via rho-self
#          build answering rc 0 AND the exact chained-rebuild
#          warning line on stderr (the advisory never touches the
#          exit code — W.D7a's channel law)
#   row 2  a `+=` fixture answers rc 0 with EMPTY stderr (the
#          amortized in-place class must not fire — the retarget's
#          own carve)
#   row 3  the same chained fixture with --no-warn (the wrapper's
#          FLAGS:q translation) answers rc 0 with EMPTY stderr (the
#          mute law at the write+exit tail's warn loop)
#
# Rides the wasmtime default road via tools/selfcli_run.sh (the
# fixtures stage under build/selfcli-stage.$$ — the A7 law — and
# their artifacts move back beside them). Exit 0 = all rows green.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

T=$(mktemp -d)
# the stderr captures live in their OWN scratch dir: the staging
# law's move-back glob is "<stem>.*" beside the source — a capture
# named like the fixture would be clobbered by its own staged copy
C=$(mktemp -d)
cleanup() { rm -rf "$T" "$C"; }
trap cleanup EXIT INT TERM

say() { printf 'selfcli-warn: %s\n' "$*"; }
die() { printf 'selfcli-warn: FAIL: %s\n' "$*" >&2; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

# the exact advisory text (check/exprty.rho's advise rows), printed
# by the driver's warn loop as "<path>: warning: <text>"
WARN_LINE="warning: string rebuilt from itself across 'x = x + …' recopies the whole string every step (quadratic); a compound 'x += …' append rides the in-place lane"

# the check-cache keys builds by content digest (the warm read is
# the default), and a cached replay carries no warns — every fixture
# carries a per-run nonce comment so each row compiles COLD (a
# warm row 3 would pass vacuously, mute or no mute)
NONCE="$(date +%s)-$$"
printf '// warn battery row 1 nonce %s\nfn main() -> i32 {\n  let a = "ab";\n  let b = "cd";\n  let mut s = "s";\n  s = s + a + b;\n  printf("{}\\n", s);\n  return 0;\n}\n' "$NONCE" > "$T/chained.rho"
printf '// warn battery row 2 nonce %s\nfn main() -> i32 {\n  let a = "ab";\n  let mut s = "s";\n  s += a;\n  printf("{}\\n", s);\n  return 0;\n}\n' "$NONCE" > "$T/plus.rho"
printf '// warn battery row 3 nonce %s\nfn main() -> i32 {\n  let a = "ab";\n  let b = "cd";\n  let mut s = "s";\n  s = s + a + b;\n  printf("{}\\n", s);\n  return 0;\n}\n' "$NONCE" > "$T/chainq.rho"

# ---- row 1: the chained rebuild warns, rc untouched --------------------------
rm -f "$T/chained.wasm"
cap 60 ./build/rho-self build "$T/chained.rho" > /dev/null 2> "$C/chained.err"
rc=$?
[ "$rc" = 0 ] || die "row 1: rc=$rc, want 0 — the advisory must never touch the exit code ($(cat "$C/chained.err"))"
[ -s "$T/chained.wasm" ] || die "row 1: the artifact never landed beside the source"
grep -F "$WARN_LINE" "$C/chained.err" > /dev/null \
    || die "row 1: the exact chained-rebuild warning line is missing from build stderr: $(cat "$C/chained.err")"
say "row 1 ok: the chained rebuild answers rc 0 with the exact warning line on stderr"

# ---- row 2: the += amortized class stays silent -------------------------------
rm -f "$T/plus.wasm"
cap 60 ./build/rho-self build "$T/plus.rho" > /dev/null 2> "$C/plus.err"
rc=$?
[ "$rc" = 0 ] || die "row 2: rc=$rc, want 0 ($(cat "$C/plus.err"))"
[ -s "$T/plus.wasm" ] || die "row 2: the artifact never landed beside the source"
[ -s "$C/plus.err" ] \
    && die "row 2: the amortized class fired ($(cat "$C/plus.err"))"
say "row 2 ok: the += append answers rc 0 with empty stderr"

# ---- row 3: --no-warn mutes the advisory at the tail --------------------------
rm -f "$T/chainq.wasm"
cap 60 ./build/rho-self build "$T/chainq.rho" --no-warn > /dev/null 2> "$C/chainq.err"
rc=$?
[ "$rc" = 0 ] || die "row 3: rc=$rc, want 0 ($(cat "$C/chainq.err"))"
[ -s "$T/chainq.wasm" ] || die "row 3: the artifact never landed beside the source"
[ -s "$C/chainq.err" ] \
    && die "row 3: --no-warn did not mute the advisory ($(cat "$C/chainq.err"))"
say "row 3 ok: --no-warn mutes the chained advisory (rc 0, empty stderr)"

say "PASS (3/3)"
