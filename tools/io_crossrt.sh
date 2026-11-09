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
use std.io.BufferedReader;
fn main() -> i32 {
  // F2: the buffered read_line over a REAL pipe — two whole
  // lines, a partial tail without its newline, then eof (the
  // leftover law: line 3 answers from the buffer, line 4 the eof)
  let l1 = io.read_line();
  let l2 = io.read_line();
  let l3 = io.read_line();
  let l4 = io.read_line();
  match l1 {
    Option.Some(s) => { printf("l1 [{}]\n", s); },
    Option.None => { printf("l1 none\n"); },
  }
  match l2 {
    Option.Some(s) => { printf("l2 [{}]\n", s); },
    Option.None => { printf("l2 none\n"); },
  }
  match l3 {
    Option.Some(s) => { printf("l3 [{}]\n", s); },
    Option.None => { printf("l3 none\n"); },
  }
  match l4 {
    Option.Some(s) => { printf("l4 none-unexpected\n"); },
    Option.None => { printf("l4 eof\n"); },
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
  // F2: the explicit window over the written file — the line and
  // then the drain (the file has no trailing newline)
  let fd = io_open("cross.txt", false);
  if fd < 0 {
    printf("open failed\n");
    return 1;
  }
  let mut br = BufferedReader.new(fd);
  match br.read_line() {
    Option.Some(s) => { printf("br [{}]\n", s); },
    Option.None => { printf("br none\n"); },
  }
  printf("drain [{}]\n", br.read_to_string());
  io_close(fd);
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

printf 'hello cross\nsecond line\nthird-no-newline' | cap 60 "$ROOT/build/rho" run prog.rho \
    > proc.out 2> proc.err
proc_rc=$?
printf 'hello cross\nsecond line\nthird-no-newline' | cap 60 wasmtime run --dir . prog.wasm \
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
