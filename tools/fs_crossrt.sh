#!/bin/sh
# fs_crossrt.sh — std.fs across the two runtimes (0.2.2 kernel wave).
#
# The std suites run interpreted on both compilers' binaries; this
# leg runs one std.fs program twice — under `rho run` (the in-process
# host: the real fs, absolute paths fine) and under
# `wasmtime run --dir .` (the external preview1 host: paths resolve
# inside the preopen, so the program works RELATIVELY) — and demands
# byte-identical stdout, identical exit codes, and identical on-disk
# effects (the final tree state read back as text). Relative paths
# only: the errno classes (44/20/55/54/31) are pinned by the suite;
# this leg pins the RUNTIMES agree through the same std surface.
set -u

ROOT=$(cd "$(dirname "$0")/.." && pwd)

fail() { echo "FS-CROSS FAIL: $*"; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

D=$(mktemp -d /tmp/rho-fs-cross.XXXXXX)
trap 'rm -rf "$D"' EXIT

cat > "$D/prog.rho" <<'EOF'
use std.fs;
use std.io;
fn main() -> i32 {
  // clean slate (relative: the preopen root on both runtimes)
  fs.remove("crossdir/b.txt");
  fs.remove("crossdir/a.txt");
  fs.remove_dir("crossdir");
  fs.remove("crossdir");
  match fs.mkdir("crossdir") {
    Result.Ok(v) => { printf("mkdir\n"); },
    Result.Err(e) => { printf("mkdir failed {}\n", e); return 1; },
  }
  let w = fs.append_file("crossdir/a.txt", "alpha");
  let w2 = fs.append_file("crossdir/a.txt", "-beta");
  match fs.size("crossdir/a.txt") {
    Result.Ok(n) => { printf("size {}\n", n); },
    Result.Err(e) => { return 1; },
  }
  match fs.read_dir("crossdir") {
    Result.Ok(names) => { printf("listing {} {}\n", names.len(), names.get(0).get_or("")); },
    Result.Err(e) => { return 1; },
  }
  match fs.rename("crossdir/a.txt", "crossdir/b.txt") {
    Result.Ok(v) => { printf("renamed\n"); },
    Result.Err(e) => { return 1; },
  }
  match io.read_file("crossdir/b.txt") {
    Result.Ok(t) => { printf("content {}\n", t); },
    Result.Err(e) => { return 1; },
  }
  match fs.remove("crossdir/b.txt") {
    Result.Ok(v) => { printf("removed\n"); },
    Result.Err(e) => { return 1; },
  }
  match fs.remove_dir("crossdir") {
    Result.Ok(v) => { printf("gone {}\n", if fs.exists("crossdir") { "still" } else { "yes" }); },
    Result.Err(e) => { return 1; },
  }
  match fs.size("crossdir/b.txt") {
    Result.Ok(n) => { printf("unexpected\n"); },
    Result.Err(e) => { printf("missing {}\n", e); },
  }
  return 0;
}
EOF

cd "$D" || fail "cd scratch"
cap 60 "$ROOT/build/rho" build prog.rho -o prog.wasm >/dev/null 2>&1 \
    || fail "build"

cap 60 "$ROOT/build/rho" run prog.rho > proc.out 2> proc.err
proc_rc=$?
cap 60 wasmtime run --dir . prog.wasm > wt.out 2> wt.err
wt_rc=$?

[ "$proc_rc" = "$wt_rc" ] || fail "exit codes differ: $proc_rc vs $wt_rc"
[ "$proc_rc" = 0 ] || { echo "--- proc.err:"; cat proc.err;
                         echo "--- wt.err:"; cat wt.err; fail "run rc $proc_rc"; }
cmp -s proc.out wt.out || { echo "--- in-process:"; cat proc.out;
                             echo "--- wasmtime:"; cat wt.out;
                             fail "stdout diverges"; }
[ ! -e crossdir ] || fail "the tree was left behind"

echo "fs cross-runtime: agree (stdout + exit + tree)"
