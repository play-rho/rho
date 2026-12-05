#!/bin/sh
# selfcli_dropext_test.sh — W.dropext's self-road judge (2026-12-05).
# The stem derivation cuts at the basename's last dot only — the
# three drop_ext twins (zz_selfcli, driver lib, driver write_exit)
# used to scan the WHOLE path, so a dotted directory + an
# extensionless basename silently lost the artifact one directory
# up (/tmp-ish/a.b/plain built <parent>/a.wasm). boot's C seat
# carried the same strrchr class; cli_golden judges boot's road —
# THIS judges the self road's twins E2E through build/rho-self (the
# in-tree fixture stages nothing, so the in-process derivation is
# the seat under test):
#   row 1  a dotted dir + an extensionless source builds beside the
#          source (plain.wasm); the parent stays empty
#   row 2  a dotted dir + a dotted basename keeps landing beside the
#          source (the heal must not overreach)
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
T=$ROOT/build/selfcli-dropext.$$
C=$(mktemp -d)
cleanup() { rm -rf "$T" "$C"; }
trap cleanup EXIT INT TERM

say() { printf 'selfcli-dropext: %s\n' "$*"; }
die() { printf 'selfcli-dropext: FAIL: %s\n' "$*" >&2; exit 1; }
cap() { RHO_CAP_MAX=90 "$ROOT/tools/cap.sh" -t 85 "$@"; }

mkdir -p "$T/a.b"
printf 'fn main() -> i32 {\n  printf("hi\\n");\n  return 0;\n}\n' > "$T/a.b/plain"
printf 'fn main() -> i32 {\n  printf("hi\\n");\n  return 0;\n}\n' > "$T/a.b/prog.rho"

# ---- row 1: the dotted dir + extensionless source builds beside ----
cap ./build/rho-self build "build/selfcli-dropext.$$/a.b/plain" > /dev/null 2> "$C/plain.err"
rc=$?
[ "$rc" = 0 ] || die "row 1: rc=$rc, want 0 ($(cat "$C/plain.err"))"
[ -s "$T/a.b/plain.wasm" ] || die "row 1: the artifact never landed beside the source"
[ ! -e "$T/a.wasm" ] || die "row 1: the artifact leaked one directory up ($T/a.wasm)"
say "row 1 ok: plain.wasm beside the source; the parent stays empty"

# ---- row 2: the dotted basename keeps landing beside ----
cap ./build/rho-self build "build/selfcli-dropext.$$/a.b/prog.rho" > /dev/null 2> "$C/prog.err"
rc=$?
[ "$rc" = 0 ] || die "row 2: rc=$rc, want 0 ($(cat "$C/prog.err"))"
[ -s "$T/a.b/prog.wasm" ] || die "row 2: prog.wasm never landed beside the source"
say "row 2 ok: the dotted basename keeps landing beside the source"
say "dropext self-road battery 2/2"
