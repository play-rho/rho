#!/bin/sh
# selfcli_crlf_test.sh — the CRLF request law's standing proof.
# build/selfcli.txt is the argv channel (the language has no
# argv), and a writer on another tool's far side may end its
# lines \r\n; zz_selfcli's split_lines strips the trailing \r per
# line, so the verb, the path, and every FLAGS:/TARGET:/SET:
# line arrive byte-identical to the LF form. The law sat
# untested — every in-tree writer uses plain \n — so a one-byte
# edit that dead-conditions the strip (comparing against 10,
# a byte a \n-split piece can never carry) left the whole suite
# green; this tool is the pin (the stray edit, session 104).
#   row 1  the LF baseline: a tiny fixture built through the
#          interpreted self road (the wrapper's own channel)
#   row 2  the CRLF twin: the SAME request, every line \r\n —
#          the build must succeed and the artifact must be
#          BYTE-IDENTICAL to row 1's (the strip is load-bearing)
# Exit 0 = green. Runtime ~30s (two interpreted builds).
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
. "$ROOT/tools/selfcli_lock.sh"
export RHO_FUEL=${RHO_FUEL:-68719476736}

T=$(mktemp -d)
cleanup() {
  [ -d "$SELFCLI_LOCK" ] && selfcli_release
  rm -rf "$T"
}
trap cleanup EXIT INT TERM
say() { printf 'selfcli-crlf: %s\n' "$*"; }
die() { printf 'selfcli-crlf: FAIL: %s\n' "$*" >&2; exit 1; }

# one interpreted build per call, time-capped (the standing
# protocol: no unbounded waits); the request body rides stdin,
# written under the selfcli lock (the one-writer law — the
# reader opens the file ~10s in, after the interpreter boots)
CAP=${RHO_SELFCLI_CRLF_CAP:-50}
build_req() {
  selfcli_acquire
  cat > build/selfcli.txt
  ./build/rho run libs/compiler/zz_selfcli.rho > "$T/out" 2> "$T/err" & P=$!
  ( sleep "$CAP" && kill -9 "$P" 2>/dev/null ) & W=$!
  wait "$P"; RC=$?
  kill "$W" 2>/dev/null
  wait "$W" 2>/dev/null
  selfcli_release
  return "$RC"
}

printf 'fn main() -> i32 {\n  return 7;\n}\n' > "$T/a.rho"

say "row 1: the LF baseline (the wrapper's own channel shape)"
printf 'build\n%s\n' "$T/a.rho" | build_req \
  || die "row 1: the LF build failed: $(tail -1 "$T/err")"
[ -s "$T/a.wasm" ] || die "row 1: a.wasm missing"
cp "$T/a.wasm" "$T/lf.wasm"

say "row 2: the CRLF twin (every line \r\n)"
printf 'build\r\n%s\r\n' "$T/a.rho" | build_req \
  || die "row 2: the CRLF build refused (the \r strip is broken): $(tail -1 "$T/err")"
[ -s "$T/a.wasm" ] || die "row 2: a.wasm missing (the request misparsed)"
cmp -s "$T/lf.wasm" "$T/a.wasm" \
  || die "row 2: the CRLF artifact moved against the LF baseline"
wasmtime run "$T/a.wasm" >/dev/null 2>&1
[ "$?" = 7 ] || die "row 2: the CRLF artifact exits $?, want 7"

say "PASS (2/2)"
