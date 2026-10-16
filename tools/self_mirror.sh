#!/bin/sh
# self_mirror.sh — the FAST self-compiler road: build one .rho
# file through the SELF compiler without the selfcli channel or
# boot's interpreter. boot compiles a one-off driver (the self
# compiler + a baked path) to wasm; wasmtime runs it; the
# requested source builds INSIDE the repo tree (the preopen law)
# and the artifact lands next to it, exactly as rho-self would.
#
# Why this road exists (session 56): the interpreted road
# (rho-self) serializes on the selfcli lock and rides boot's
# interpreter fuel/pool budgets; the mirror runs anywhere, in
# ~seconds for small files, and a STRICT engine checks every
# emitted byte of the compiler itself along the way (the
# frozen-literal width defect was visible ONLY here).
#
# Usage: tools/self_mirror.sh <file.rho> [--run]
#   --run: also run the built artifact under wasmtime
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

fail() { echo "SELF MIRROR FAIL: $*"; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

[ $# -ge 1 ] || { echo "usage: tools/self_mirror.sh <file.rho> [--run]"; exit 2; }
SRC=$1
RUN=0
[ "${2:-}" = "--run" ] && RUN=1
[ -f "$SRC" ] || fail "no such source: $SRC"
command -v wasmtime >/dev/null 2>&1 || fail "wasmtime missing"
[ -x ./build/rho ] || fail "build/rho not built"

# stage inside the tree (the wasm io sandbox resolves through the
# preopen — absolute /tmp paths are the host roads' law only)
WORK=build/mirror
mkdir -p "$WORK"
STAGE="$WORK/$(basename "$SRC" .rho).rho"
cp "$SRC" "$STAGE"

# the driver: the whole self compiler + the baked stage path.
# zz_-prefixed, unreferenced by any module graph, removed on
# every exit path (the no-leftovers law)
DRV=libs/compiler/zz_mirror.rho
cleanup() { rm -f "$DRV"; }
trap cleanup EXIT INT TERM
cat > "$DRV" <<EOF
use driver;
use std.io;
const path: string = "$STAGE";
const out: string = "${STAGE%.rho}.wasm";
fn main() -> i32 {
  match driver.build_wasm(path) {
    Result.Err(e) => { printf("build err: {}\n", e); return 1; },
    Result.Ok(b) => {
      match io.write_file(out, str_from_bytes(b, len(b) as i32)) {
        Result.Ok(_) => { return 0; },
        Result.Err(e2) => { printf("io err: {}\n", e2); return 1; },
      }
    },
  }
}
EOF

cap 120 ./build/rho build "$DRV" -o "$WORK/mirror-driver.wasm" \
    || fail "boot could not compile the mirror driver"
cap 60 wasm-validate "$WORK/mirror-driver.wasm" \
    || fail "the mirror driver does not validate (a boot emit defect?)"
# a stale artifact from an earlier run must not mask a silent
# driver failure — remove it BEFORE the run, check AFTER
rm -f "${STAGE%.rho}.wasm"
cap 600 wasmtime run --dir . "$WORK/mirror-driver.wasm" \
    || fail "the self compiler refused or trapped building $SRC"
[ -f "${STAGE%.rho}.wasm" ] || fail "no artifact produced"
echo "self-mirror ok: ${STAGE%.rho}.wasm"

if [ "$RUN" = 1 ]; then
    cap 60 wasmtime run "${STAGE%.rho}.wasm" || fail "artifact run"
fi
