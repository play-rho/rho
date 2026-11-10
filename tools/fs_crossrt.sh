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

# ---- the big-directory truncation leg --------------------------------
# Two directories sized so a 4K batch boundary lands MID-ENTRY under
# both hosts: short names (30-byte entries — the partial cut lands
# inside the 24-byte header's tail, the name-check guard's class)
# and long names (64-byte entries — the partial cut lands inside
# d_next itself, the header-check guard's class). The interp host
# brim-fills like the real preview1 hosts (interp_host's own law),
# wasmtime truncates natively — the RUNTIMES must agree through
# the one std parse, and the count + checksum rows are
# order-independent (host readdir order is never pinned)
cat > "$D/bigdir.rho" <<'EOF'
use std.fs;
fn sum_bytes(s: string) -> i64 {
  let n = len(s);
  let mut i: usize = 0;
  let mut sum: i64 = 0;
  while i < n {
    sum = sum + (s[i] as i64);
    i = i + 1;
  }
  return sum;
}
fn to_text(n: i32) -> string {
  if n == 0 {
    return "0";
  }
  let mut digits = "";
  let mut v = n;
  while v > 0 {
    digits = digit_of(v % 10) + digits;
    v = v / 10;
  }
  return digits;
}
fn digit_of(d: i32) -> string {
  if d == 0 {
    return "0";
  }
  if d == 1 {
    return "1";
  }
  if d == 2 {
    return "2";
  }
  if d == 3 {
    return "3";
  }
  if d == 4 {
    return "4";
  }
  if d == 5 {
    return "5";
  }
  if d == 6 {
    return "6";
  }
  if d == 7 {
    return "7";
  }
  if d == 8 {
    return "8";
  }
  return "9";
}
fn pad4(n: i32) -> string {
  if n < 10 {
    return "000" + to_text(n);
  }
  if n < 100 {
    return "00" + to_text(n);
  }
  if n < 1000 {
    return "0" + to_text(n);
  }
  return to_text(n);
}
fn exercise(dir: string, n: i32, prefix: string) -> i32 {
  let mut k = 0;
  while k < n {
    fs.remove(dir + "/" + prefix + pad4(k));
    k = k + 1;
  }
  fs.remove_dir(dir);
  fs.remove(dir);
  match fs.mkdir(dir) {
    Result.Ok(v) => {},
    Result.Err(e) => { return 1; },
  }
  let mut w = 0;
  while w < n {
    let r = fs.append_file(dir + "/" + prefix + pad4(w), "x");
    w = w + 1;
  }
  match fs.read_dir(dir) {
    Result.Ok(names) => {
      let mut i: usize = 0;
      let mut chk: i64 = 0;
      while i < names.len() {
        chk = chk + sum_bytes(names.get(i).get_or(""));
        i = i + 1;
      }
      printf("{} {} {}\n", dir, names.len(), chk);
    },
    Result.Err(e) => {
      printf("readdir failed {} {}\n", dir, e);
      return 1;
    },
  }
  let mut c = 0;
  while c < n {
    fs.remove(dir + "/" + prefix + pad4(c));
    c = c + 1;
  }
  match fs.remove_dir(dir) {
    Result.Ok(v) => { return 0; },
    Result.Err(e) => { return 1; },
  }
}
fn main() -> i32 {
  // 160 six-char names: 30-byte entries, 136 whole per 4K batch,
  // the 137th cut at byte 24 — header fits, name does not
  if exercise("crossbig-a", 160, "aa-") != 0 {
    return 1;
  }
  // 140 forty-char names: 64-byte entries, 64 whole per 4K batch,
  // the 65th cut at byte 8 — mid-header, the entry never starts
  if exercise("crossbig-b", 140, "longname-padding-padding-padding-") != 0 {
    return 1;
  }
  return 0;
}
EOF

cap 60 "$ROOT/build/rho" build bigdir.rho -o bigdir.wasm >/dev/null 2>&1 \
    || fail "bigdir build"
cap 60 "$ROOT/build/rho" run bigdir.rho > bigproc.out 2> bigproc.err
bigproc_rc=$?
cap 60 wasmtime run --dir . bigdir.wasm > bigwt.out 2> bigwt.err
bigwt_rc=$?
[ "$bigproc_rc" = "$bigwt_rc" ] || fail "bigdir exit codes differ: $bigproc_rc vs $bigwt_rc"
[ "$bigproc_rc" = 0 ] || { echo "--- bigproc.err:"; cat bigproc.err;
                            echo "--- bigwt.err:"; cat bigwt.err;
                            fail "bigdir run rc $bigproc_rc"; }
cmp -s bigproc.out bigwt.out || { echo "--- in-process:"; cat bigproc.out;
                                  echo "--- wasmtime:"; cat bigwt.out;
                                  fail "bigdir stdout diverges"; }
# the listings must be COMPLETE: every file created is named (the
# count is inside the runtime-agreed output, so agreeing is
# believing — 160 and 140 exactly)
grep -q "crossbig-a 160 " bigproc.out || fail "bigdir A count"
grep -q "crossbig-b 140 " bigproc.out || fail "bigdir B count"
[ ! -e crossbig-a ] && [ ! -e crossbig-b ] || fail "bigdir trees left behind"

echo "fs cross-runtime: big directories agree through the truncated batches"

# ---- the host-shape probe: the brim fill pinned at the raw surface ----
# A 28-byte window over a directory whose dirent stream cannot end
# at the boundary: a brim-filling host (wasmtime on darwin — the
# class the read_dir guard was minted against, and the interp
# emulation since) answers rc=0 with bufused=28 — the window FULL,
# the tail entry truncated. A clean-break host answers a
# whole-entry prefix alone. The probe pins the SHAPE both runtimes
# share; the partial bytes' CONTENT stays out of contract (a real
# preview1 stream includes . and .. where the interp emulation
# skips them host-side — std filters by name, and the bigdir leg
# above pins the streams agree THROUGH std)
cat > "$D/shape.rho" <<'EOF'
extern "wasi_snapshot_preview1" "path_open" : fn(i32, i32, i32, i32, i32, i64, i64, i32, i32) -> i32;
extern "wasi_snapshot_preview1" "fd_readdir" : fn(i32, i32, i32, i64, i32) -> i32;
use std.fs;
fn aptr8(b: []u8) -> i32 {
  return slice_ptr(b) + 7 & -8;
}
fn rd_u32(b: []u8, p: i32, at: i32) -> u32 {
  return b[(p + at - slice_ptr(b)) as usize] as u32 | b[(p + at + 1 - slice_ptr(b)) as usize] as u32 << 8;
}
fn main() -> i32 {
  fs.remove("probedir/abcdef");
  fs.remove_dir("probedir");
  fs.remove("probedir");
  match fs.mkdir("probedir") {
    Result.Ok(v) => {},
    Result.Err(e) => { return 1; },
  }
  let w = fs.append_file("probedir/abcdef", "x");
  let path = "probedir";
  let mut pb = make([]u8, len(path) as i32 + 1, 0);
  for i in 0..len(path) {
    pb[i] = path[i] as u8;
  }
  let fout = make([]u8, 12, 0);
  let orc = path_open(3, 0, slice_ptr(pb), len(path) as i32, 2, 38, 0, 0, aptr8(fout));
  if orc != 0 {
    printf("open failed {}\n", orc);
    return 1;
  }
  let dfd = rd_u32(fout, aptr8(fout), 0) as i32;
  let mut buf = make([]u8, 28 + 8, 0);
  let bp = aptr8(buf);
  let used = make([]u8, 12, 0);
  let rc = fd_readdir(dfd, bp, 28, 0, aptr8(used));
  io_close(dfd);
  fs.remove("probedir/abcdef");
  fs.remove_dir("probedir");
  if rc != 0 {
    printf("readdir rc {}\n", rc);
    return 1;
  }
  let n = rd_u32(used, aptr8(used), 0) as i32;
  printf("bufused {}\n", n);
  return 0;
}
EOF

cap 60 "$ROOT/build/rho" build shape.rho -o shape.wasm >/dev/null 2>&1 \
    || fail "shape build"
cap 60 "$ROOT/build/rho" run shape.rho > shapeproc.out 2> shapeproc.err
shapeproc_rc=$?
cap 60 wasmtime run --dir . shape.wasm > shapewt.out 2> shapewt.err
shape_wt_rc=$?
[ "$shapeproc_rc" = "$shape_wt_rc" ] || fail "shape exit codes differ: $shapeproc_rc vs $shape_wt_rc"
[ "$shapeproc_rc" = 0 ] || { echo "--- shapeproc.err:"; cat shapeproc.err;
                              echo "--- shapewt.err:"; cat shapewt.err;
                              fail "shape run rc $shapeproc_rc"; }
cmp -s shapeproc.out shapewt.out || { echo "--- in-process:"; cat shapeproc.out;
                                      echo "--- wasmtime:"; cat shapewt.out;
                                      fail "shape stdout diverges"; }
# THE BRIM-FILL LAW itself: both hosts answer the 28-byte window
# with the window full (a clean-break host answers a whole-entry
# prefix alone: 0 for the interp stream, 25 for wasmtime's '.')
grep -q "^bufused 28$" shapeproc.out || fail "shape: interp host is not brim-filling"

echo "fs cross-runtime: the brim-fill host shape agrees (28-byte window, 28 bytes used)"
