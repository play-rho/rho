#!/bin/sh
# bench_line.sh — G1's measured table: the four benches (n-body,
# json, hash-walk, text-parse) × three columns (rho-wasm under
# wasmtime, rust-wasm under wasmtime, hand-written V8 JS under
# node), the hello size pin, and the kernel floor. NOT a gate leg
# (numbers drift by host) — the release cut re-runs this and
# checks the bars. The tinygo column rides the release cut's
# toolchain host (absent here; the row's own note).
#
# THE BUILD CONVENTION (one axis for both wasm columns — an
# optimized rho against an unoptimized rust is not a measurement):
#   * rho — `build … -O`, the repo's PINNED wasm-opt stage (F5):
#     binaryen version 125, `-O3 --enable-multivalue
#     --enable-nontrapping-float-to-int`; a missing or shadowed
#     tool refuses by name, so a silent unoptimized rho column is
#     impossible.
#   * rust — `rustc --target wasm32-wasip1 -O`, then the SAME
#     binaryen flags BY HAND: rustc's wasm backend carries no
#     binaryen, so `-O` alone leaves the rust column unoptimized
#     wasm and the ratio would flatter rho.
#   * v8 js — node's own JIT; no wasm optimizer stage applies.
# Every artifact is rebuilt on each run (rustc is ~1s per twin): a
# stale /tmp binary from an older source is how the json row once
# compared parsed work against scanned bytes.
#
# Timing = the median of 3 runs (wall). RC counts ride the
# interpreter's RHO_RC_COUNT probe (retained here as the RC-cost
# column's seat).
set -u
cd "$(dirname "$0")/.."
RHO=./build/rho
export RHO_FUEL=68719476736

say() { printf '%s\n' "$*"; }

die() { say "bench_line: $*" >&2; exit 1; }

# THE PREFLIGHT: a missing tool must refuse by name, never leave a
# row reading "-" (or, worse, a stale artifact timed as fresh).
for t in wasmtime wasm-opt rustc node gzip; do
    command -v "$t" >/dev/null 2>&1 || die "needs $t on PATH"
done
[ -x /usr/bin/time ] || die "needs /usr/bin/time for the median"
[ -x "$RHO" ] || die "needs $RHO (run make first)"

# the F5 pinned stage, verbatim (driver.c's PINNED list) — the
# rust column rides the SAME binaryen, so the pin is checked here
# too rather than trusted
WASM_OPT_FLAGS="-O3 --enable-multivalue --enable-nontrapping-float-to-int"
PINNED="wasm-opt version 125"
ver=$(wasm-opt --version 2>/dev/null) || die "wasm-opt answers nothing (the pinned stage: $PINNED)"
case "$ver" in
    "$PINNED"*) ;;
    *) die "the stage pins '$PINNED'; this host answers '$ver'" ;;
esac

bytes() { wc -c < "$1" | tr -d ' '; }

# THE CLOCK LAW: the rows are 20-200 ms now, and /usr/bin/time -p
# answers in 10 ms ticks — a 20 ms row read as "0.02" against a
# 19 ms twin printed a 2.0x that was pure rounding. One python
# child does the whole median (7 runs, perf_counter), so every
# column is measured with the same clock at 0.01 ms resolution and
# the printed digits are the ones compared.
median7() {
    # $1..: the command; prints the median wall MILLISECONDS of 7 runs
    python3 - "$@" <<'PY2'
import subprocess, sys, time, statistics
cmd = sys.argv[1:]
ts = []
for _ in range(7):
    t0 = time.perf_counter()
    subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    ts.append((time.perf_counter() - t0) * 1000.0)
print(f"{statistics.median(ts):.1f}")
PY2
}

# THE SIZE FIXTURES — written here, not assumed: an absent fixture
# used to make the kernel-floor row print "-" (and the hello row
# read a leftover binary from an older session). The floor is the
# pinned pure-arithmetic program the recorded 2,955 B was measured
# with (one integer loop, one exit value; no std, no strings, no
# allocation) — the bar stays comparable only if the fixture does.
#
# Everything the run reads or writes lands in the directory below,
# built fresh: on disk a leftover binary is indistinguishable from
# a fresh one.
WORK=/tmp/bl-work
rm -rf "$WORK"
mkdir -p "$WORK"
cat > "$WORK/hello.rho" <<'RHO'
fn main() -> i32 {
  printf("hello, world\n");
  return 0;
}
RHO
cat > "$WORK/floor.rho" <<'RHO'
fn main() -> i32 {
  let mut s: i64 = 0;
  let mut i: i64 = 0;
  while i < 1000000 {
    s = s + i * 3;
    i = i + 1;
  }
  return (s % 2) as i32;
}
RHO

say "# the bench line (G1) — $(date +%Y-%m-%d), this host"
say ""
say "| bench | rho-wasm | rust-wasm | v8 js | rho/rust |"
say "| --- | ---: | ---: | ---: | ---: |"
for b in nbody json hashwalk textparse; do
    $RHO build bench/rho/$b.rho -o "$WORK/$b.wasm" -O >/dev/null \
        || die "rho build failed: $b"
    r=$(median7 wasmtime "$WORK/$b.wasm")
    rustc --target wasm32-wasip1 -O -o "$WORK/$b.raw.wasm" bench/rust/$b.rs \
        || die "rustc failed: $b"
    wasm-opt "$WORK/$b.raw.wasm" $WASM_OPT_FLAGS -o "$WORK/$b.rwasm" \
        || die "wasm-opt failed: $b"
    u=$(median7 wasmtime "$WORK/$b.rwasm")
    j=$(median7 node bench/js/$b.js)
    ratio=$(awk -v a="$r" -v b="$u" 'BEGIN{if (b+0==0) print "-"; else printf "%.1fx", a/b}')
    say "| $b | ${r}ms | ${u}ms | ${j}ms | $ratio |"
done
say ""
# THE SAME-TASK CHECK (the harness's own guard): every column
# prints a checksum over the work it did. Two twins drifting apart
# — the defect this line was born with, a "json twin" that scanned
# bytes where rho parsed a document — shows up here, not in the
# ratio. json's second field is the document length, which the two
# encoders legitimately differ on (rho renders an integral f64 as
# "3.0"). The n-body used to drift here — its 24-iteration
# Newton-Raphson sqrt was not the IEEE-exact native one — until the
# f64_sqrt builtin landed; all four rows now agree.
say "same-task checksums (rho / rust / js):"
for b in nbody json hashwalk textparse; do
    say "  $b: $(wasmtime "$WORK/$b.wasm") / $(wasmtime "$WORK/$b.rwasm") / $(node bench/js/$b.js)"
done
say ""
# the gz pin reads STDIN on purpose: gzip -c FILE embeds the file's
# name and mtime in the header, so the same program would weigh 14
# bytes more or less depending on what the artifact is called
gz() { gzip -c < "$1" | wc -c | tr -d ' '; }
$RHO build "$WORK/hello.rho" -o "$WORK/hello.wasm" >/dev/null \
    || die "rho build failed: hello"
$RHO build "$WORK/hello.rho" -o "$WORK/hello-o.wasm" -O >/dev/null \
    || die "rho build failed: hello -O"
$RHO build "$WORK/floor.rho" -o "$WORK/floor.wasm" >/dev/null \
    || die "rho build failed: kernel floor"
$RHO build "$WORK/floor.rho" -o "$WORK/floor-o.wasm" -O >/dev/null \
    || die "rho build failed: kernel floor -O"
say "hello: $(bytes "$WORK/hello.wasm") B raw, $(gz "$WORK/hello.wasm") B gz; with -O: $(bytes "$WORK/hello-o.wasm") B raw, $(gz "$WORK/hello-o.wasm") B gz"
say "kernel floor: $(bytes "$WORK/floor.wasm") B raw; $(bytes "$WORK/floor-o.wasm") B with -O"
say ""
say "rc (the interpreter's probe, RHO_RC_COUNT):"
for b in hashwalk json; do
    line=$(RHO_RC_COUNT=1 $RHO run bench/rho/$b.rho 2>&1 | grep '^rc:')
    say "  $b: $line"
done
