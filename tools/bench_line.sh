#!/bin/sh
# bench_line.sh — G1's measured table: the four benches (n-body,
# json, hash-walk, text-parse) × three columns (rho-wasm under
# wasmtime, rust-wasm under wasmtime, hand-written V8 JS under
# node), the hello size pin, and the kernel floor. NOT a gate leg
# (numbers drift by host) — the release cut re-runs this and
# checks the bars. The tinygo column rides the release cut's
# toolchain host (absent here; the row's own note).
#
# Timing = the median of 3 runs (wall). RC counts ride the
# interpreter's RHO_RC_COUNT probe (retained here as the RC-cost
# column's seat).
set -u
cd "$(dirname "$0")/.."
RHO=./build/rho
export RHO_FUEL=68719476736

say() { printf '%s\n' "$*"; }

median3() {
    # $1..: the command; prints the median wall seconds of 3 runs
    _t() { /usr/bin/time -p "$@" 2>&1 >/dev/null | awk '/^real/{print $2}'; }
    a=$(_t "$@"); b=$(_t "$@"); c=$(_t "$@")
    printf '%s\n%s\n%s\n' "$a" "$b" "$c" | sort -g | sed -n '2p'
}

say "# the bench line (G1) — $(date +%Y-%m-%d), this host"
say ""
say "| bench | rho-wasm | rust-wasm | v8 js | rho/rust |"
say "| --- | ---: | ---: | ---: | ---: |"
for b in nbody json hashwalk textparse; do
    $RHO build bench/rho/$b.rho -o /tmp/bl-$b.wasm >/dev/null 2>&1
    r=$(median3 wasmtime /tmp/bl-$b.wasm)
    [ -f /tmp/bl-$b.rwasm ] || rustc --target wasm32-wasip1 -O \
        -o /tmp/bl-$b.rwasm bench/rust/$b.rs 2>/dev/null
    u=$(median3 wasmtime /tmp/bl-$b.rwasm)
    j=$(median3 node bench/js/$b.js)
    ratio=$(awk -v a="$r" -v b="$u" 'BEGIN{if (b+0==0) print "-"; else printf "%.1fx", a/b}')
    say "| $b | ${r}s | ${u}s | ${j}s | $ratio |"
done
say ""
say "hello: raw $(stat -f%z /tmp/bl-hello.wasm 2>/dev/null || echo '-')"
$RHO build /tmp/bl-hello.rho -o /tmp/bl-hello.wasm >/dev/null 2>&1
$RHO build /tmp/bl-hello.rho -o /tmp/bl-hello-o.wasm -O >/dev/null 2>&1
$RHO build /tmp/bl-floor.rho -o /tmp/bl-floor.wasm >/dev/null 2>&1
$RHO build /tmp/bl-floor.rho -o /tmp/bl-floor-o.wasm -O >/dev/null 2>&1
gz() { gzip -c "$1" | wc -c | tr -d ' '; }
say "hello raw: $(stat -f%z /tmp/bl-hello.wasm) B, gz $(gz /tmp/bl-hello.wasm) B; with -O: $(stat -f%z /tmp/bl-hello-o.wasm) B, gz $(gz /tmp/bl-hello-o.wasm) B"
say "kernel floor: $(stat -f%z /tmp/bl-floor.wasm) B raw; $(stat -f%z /tmp/bl-floor-o.wasm) B with -O"
say ""
say "rc (the interpreter's probe, RHO_RC_COUNT):"
for b in hashwalk json; do
    line=$(RHO_RC_COUNT=1 $RHO run bench/rho/$b.rho 2>&1 | grep '^rc:')
    say "  $b: $line"
done
