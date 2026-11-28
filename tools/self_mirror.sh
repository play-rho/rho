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
# Usage: tools/self_mirror.sh <file.rho> [--native] [--run] [--in-place] [--big]
#           [--target=linux/arm64|linux/amd64]
#   --native:   build native darwin-arm64 (driver.build_native_mac)
#               instead of wasm32/wasi; --run then execs the
#               BINARY on the host, not wasmtime
#   --target=:  build a NATIVE ELF target instead —
#               linux/arm64 / linux/amd64 through
#               driver.build_native (the linux roads' seats; the
#               artifact is <stem>.linux-arm64 / <stem>.linux-amd64 — run it
#               under the docker seats, not on the mac host)
#   --in-place: no staging — build the source WHERE IT LIVES
#               (module resolution searches the importer's dir
#               then the root dir; a staged copy of a file with
#               relative imports would not resolve)
#   --run:      also run the built artifact (wasm under wasmtime,
#               native on the host)
#   --big:      the big-target wasmtime flags (the lazy-JIT law,
#               session 57): wasmtime compiles each fn on FIRST
#               CALL, so a child-scale build JITs the whole
#               compiler and cranelift's working set alone passes
#               2 GiB at the default opt-level; opt-level=0 + the
#               single-pass regalloc cut that hard, and the check
#               walk's ~1600-frame recursion needs the raised
#               wasm stack. NECESSARY, NOT SUFFICIENT: the rt
#               heap's high-water still refuses past ~2 GiB (the
#               signed i32 grow law) — the mirror child waits on
#               the registered allocator cut
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

fail() { echo "SELF MIRROR FAIL: $*"; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

SRC=
NATIVE=0
RUN=0
INPLACE=0
BIG=0
ELFTGT=
for a in "$@"; do
    case "$a" in
        --native) NATIVE=1 ;;
        --run) RUN=1 ;;
        --in-place) INPLACE=1 ;;
        --big) BIG=1 ;;
        --target=linux/arm64) ELFTGT=arm64 ;;
        --target=linux/amd64) ELFTGT=amd64 ;;
        -*) echo "usage: tools/self_mirror.sh <file.rho> [--native] [--run] [--in-place] [--big] [--target=linux/arm64|linux/amd64]"; exit 2 ;;
        *) [ -z "$SRC" ] && SRC=$a || { echo "usage: ..."; exit 2; } ;;
    esac
done
[ -n "$SRC" ] || { echo "usage: tools/self_mirror.sh <file.rho> [--native] [--run] [--in-place] [--target=...]"; exit 2; }
[ -f "$SRC" ] || fail "no such source: $SRC"
command -v wasmtime >/dev/null 2>&1 || fail "wasmtime missing"
[ -x ./build/rho ] || fail "build/rho not built"

# stage inside the tree (the wasm io sandbox resolves through the
# preopen — absolute /tmp paths are the host roads' law only);
# --in-place keeps the original path (and drops the copy)
WORK=build/mirror
mkdir -p "$WORK"
if [ "$INPLACE" = 1 ]; then
    STAGE=$SRC
else
    STAGE="$WORK/$(basename "$SRC" .rho).rho"
    [ "$SRC" = "$STAGE" ] || cp "$SRC" "$STAGE"
fi

if [ -n "$ELFTGT" ]; then
    OUT="${STAGE%.rho}.$ELFTGT"
    BUILD_CALL="driver.build_native(path, \"$ELFTGT\")"
elif [ "$NATIVE" = 1 ]; then
    OUT="${STAGE%.rho}.darwin-arm64"
    BUILD_CALL='driver.build_native_mac(path)'
else
    OUT="${STAGE%.rho}.wasm"
    BUILD_CALL='driver.build_wasm(path)'
fi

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
const out: string = "$OUT";
fn main() -> i32 {
  match $BUILD_CALL {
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

# a stale artifact from an earlier run must not mask a silent
# driver failure — remove it BEFORE the run, check AFTER
rm -f "$OUT"
cap 120 ./build/rho build "$DRV" -o "$WORK/mirror-driver.wasm" \
    || fail "boot could not compile the mirror driver"
if [ "$NATIVE" = 0 ]; then
    cap 60 wasm-validate "$WORK/mirror-driver.wasm" \
        || fail "the mirror driver does not validate (a boot emit defect?)"
fi
# the pole: wasmtime runs the self compiler building the source —
# small files take seconds, a self-child build can take tens of
# minutes (the cap kills wedges, not patience); --big rides the
# lazy-JIT law's flag set (see the usage comment)
BIGFLAGS=""
[ "$BIG" = 1 ] && BIGFLAGS="-O opt-level=0 -O regalloc-algorithm=single-pass -W max-wasm-stack=1073741824"
cap 3600 wasmtime run $BIGFLAGS --dir . "$WORK/mirror-driver.wasm" \
    || fail "the self compiler refused or trapped building $SRC"
[ -f "$OUT" ] && [ -s "$OUT" ] || fail "no artifact produced"
echo "self-mirror ok: $OUT"

if [ "$RUN" = 1 ]; then
    if [ "$NATIVE" = 1 ]; then
        chmod +x "$OUT"
        cap 60 "$OUT" || fail "artifact run (native)"
    else
        cap 60 wasmtime run "$OUT" || fail "artifact run (wasm)"
    fi
fi
