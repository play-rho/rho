#!/bin/sh
# io_crossrt.sh — std.io across the two runtimes (S1.1).
#
# The suite legs run the in-process interpreter only; this leg runs
# the same std.io program twice — once under `rho run` (the
# in-process host) and once under `wasmtime run --dir .` (the
# external preview1 host) — with identical piped stdin, and demands
# byte-identical stdout, identical exit codes, and identical file
# content on disk. It is the only leg that exercises read_line
# (stdin is a pipe here, never a terminal).
set -u

ROOT=$(cd "$(dirname "$0")/.." && pwd)

fail() { echo "IO-CROSS FAIL: $*"; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

D=$(mktemp -d /tmp/rho-io-cross.XXXXXX)
trap 'rm -rf "$D"' EXIT

cat > "$D/prog.rho" <<'EOF'
use std.io;
fn main() -> i32 {
  let line = io.read_line();
  match line {
    Option.Some(s) => { printf("line [{}]\n", s); },
    Option.None => { printf("no line\n"); },
  }
  let text = "round trip";
  let w = io.write_file("cross.txt", text);
  match w {
    Result.Ok(v) => { printf("wrote {}\n", len(text) as i32 + 1); },
    Result.Err(e) => { printf("write failed\n"); return 1; },
  }
  let r = io.read_file("cross.txt");
  match r {
    Result.Ok(got) => { printf("[{}]\n", got); },
    Result.Err(e) => { printf("read failed\n"); return 1; },
  }
  let miss = io.read_file("definitely-absent.txt");
  match miss {
    Result.Ok(got) => { printf("unexpected\n"); },
    Result.Err(e) => { printf("missing\n"); },
  }
  return 0;
}
EOF

cd "$D" || fail "cd scratch"
cap 60 "$ROOT/build/rho" build prog.rho -o prog.wasm >/dev/null 2>&1 \
    || fail "build"

printf 'hello cross\n' | cap 60 "$ROOT/build/rho" run prog.rho \
    > proc.out 2> proc.err
proc_rc=$?
printf 'hello cross\n' | cap 60 wasmtime run --dir . prog.wasm \
    > wt.out 2> wt.err
wt_rc=$?

[ "$proc_rc" = "$wt_rc" ] || fail "exit codes differ: $proc_rc vs $wt_rc"
[ "$proc_rc" = 0 ] || { echo "--- proc.err:"; cat proc.err;
                         echo "--- wt.err:"; cat wt.err; fail "run rc $proc_rc"; }
cmp -s proc.out wt.out || { echo "--- in-process:"; cat proc.out;
                             echo "--- wasmtime:"; cat wt.out;
                             fail "stdout diverges"; }
[ "$(cat cross.txt)" = "round trip" ] || fail "file content wrong"

echo "io cross-runtime: agree (stdout + exit + file)"
