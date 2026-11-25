#!/bin/sh
# fmt_compare.sh — W.R19's D2 instrument: the DIRECT printer
# comparison formatting.md §1 says the gate lacks. For every file
# of the compiler/std set (leg 2e's own set): boot's `rho fmt`
# output vs the SELF printer's output, byte for byte.
#
# The census mode (default) prints the agreement count and lists
# the disagreement set — the migration map B1's surface-form
# policy must zero. The standing divergence is law (session 61:
# inline if arms; W.R19 A1: `..=` on for heads; A2: impl `where`)
# — FMT_COMPARE_STRICT=1 turns any disagreement into a failure,
# the shape the gate leg takes once the printers agree.
#
# The SELF side rides the batch form (one interpreter process per
# 45-file chunk — the 2.1s parse-and-link floor rides the chunk,
# W.R20b's own law); the scratch driver writes SELF's rendering of
# manifest line i to <outdir>/i.rho, the shell byte-compares
# against boot's rendering of the same line. The scratch reuses
# the 2e leg's own gitignored name — never run this tool beside a
# gate flight of leg 2e (they would clobber each other's driver).
#
# FMT_COMPARE_FILES overrides the manifest with an explicit list
# (newline- or space-separated) — the batteries' affordance, the
# fmt_behavior override's own shape. A named path that does not
# exist, or an empty selection, FAILS (the D1 hardening law: a
# missing explicit path must never answer a green 0/0). The gate
# leg clears the override when it wires in (A2's STRICT landing).
set -u
cd "$(dirname "$0")/.."

RHO=./build/rho
export RHO_FUEL=68719476736

die() { echo "fmt_compare: $*" >&2; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

[ -x "$RHO" ] || die "needs $RHO (run make first)"

WORK=$(mktemp -d /tmp/fmt-cmp.XXXXXX) || die "mktemp failed"
cleanup() { rm -rf "$WORK"; rm -f libs/compiler/zz_gate_fmt.rho; }
trap cleanup EXIT INT TERM
mkdir -p "$WORK/boot" "$WORK/self"

# the self-side dump driver — the gitignored scratch (the 2e law:
# generated, never committed)
cat > libs/compiler/zz_gate_fmt.rho <<'DRV'
use driver;
use std.io;
use std.text;
use std.utf8.to_text;

const manifest: string = "";
const outdir: string = "";
const base: string = "";

fn main() -> i32 {
  let src = match io.read_file(manifest) {
    Result.Ok(s) => s,
    Result.Err(e) => {
      printf("manifest read: {}\n", e);
      return 1;
    },
  };
  let rows = text.lines(src);
  let b = match text.parse_i32(base) {
    Option.Some(v) => v,
    Option.None => 0,
  };
  let mut i: usize = 0;
  let mut bad: usize = 0;
  while i < rows.len() {
    let sp = rows.get(i).get();
    let path = src[sp.0..sp.0 + sp.1];
    if len(path) > 0 {
      let out = outdir + "/" + to_text(b + i as i32) + ".rho";
      match driver.fmt_file_out(path, out) {
        Result.Ok(_) => {},
        Result.Err(e) => {
          printf("FMT FAIL: {}: {}\n", path, e);
          bad = bad + 1;
        },
      }
    }
    i = i + 1;
  }
  printf("dumped: {} rows, {} failed\n", rows.len() as i32, bad as i32);
  if bad > 0 {
    return 1;
  }
  return 0;
}
DRV

# the manifest — leg 2e's own set, or the explicit override
: > "$WORK/all.txt"
if [ -n "${FMT_COMPARE_FILES:-}" ]; then
    printf '%s\n' "$FMT_COMPARE_FILES" | tr ' ' '\n' | grep -v '^$' > "$WORK/all.txt"
    while IFS= read -r f; do
        [ -f "$f" ] || die "explicit path missing: $f"
    done < "$WORK/all.txt"
    [ -s "$WORK/all.txt" ] || die "the explicit selection is empty"
else
    for f in libs/compiler/lib.rho libs/compiler/*/lib.rho \
             libs/compiler/*/*.rho libs/compiler/*/*/*.rho \
             std/*/lib.rho; do
        [ -f "$f" ] && printf '%s\n' "$f" >> "$WORK/all.txt"
    done
fi
total=$(wc -l < "$WORK/all.txt" | tr -d ' ')
[ "$total" -gt 0 ] || die "the manifest is empty"

# the SELF renderings, chunked at 45, four lanes
rm -f "$WORK"/chunk.*
split -l 45 "$WORK/all.txt" "$WORK/chunk."
set -- "$WORK"/chunk.*
cb=0
while [ $# -gt 0 ]; do
    wave=""
    n=0
    for c in "$@"; do
        [ $n -eq 4 ] && break
        outd="$WORK/self/$(basename "$c")"
        mkdir -p "$outd"
        cap 300 "$RHO" run libs/compiler/zz_gate_fmt.rho \
            --set manifest="$c" --set outdir="$outd" --set base=$((cb * 45)) \
            > "$outd/log" 2>&1 &
        wave="$wave $!"
        shift
        n=$((n + 1))
        cb=$((cb + 1))
    done
    for pid in $wave; do
        wait "$pid" || { cat "$WORK"/self/chunk.*/log; die "a self-render chunk went red"; }
    done
done

# the BOOT renderings + the comparison, in manifest order
i=0
agree=0
differ=0
missing=0
diff_pairs=""
while IFS= read -r f; do
    b="$WORK/boot/$i.rho"
    cap 60 "$RHO" fmt "$f" -o "$b" >/dev/null 2>&1 \
        || { echo "BOOT REFUSE: $f"; missing=$((missing + 1)); i=$((i + 1)); continue; }
    s=$(ls "$WORK"/self/chunk.*/$i.rho 2>/dev/null | head -1)
    if [ -z "$s" ]; then
        echo "SELF MISSING: $f"
        missing=$((missing + 1))
        i=$((i + 1))
        continue
    fi
    if cmp -s "$b" "$s"; then
        agree=$((agree + 1))
    else
        differ=$((differ + 1))
        diff_pairs="$diff_pairs$i $f\n"
    fi
    i=$((i + 1))
done < "$WORK/all.txt"

echo "fmt-compare: $agree/$total identical, $differ differ, $missing refused/missing"
if [ "$differ" -gt 0 ]; then
    echo "the disagreement set (the B1 migration map):"
    printf "$diff_pairs" | awk '{print "  " $2}'
    if [ "${FMT_COMPARE_STRICT:-0}" = 1 ]; then
        die "$differ files render differently between the printers"
    fi
    # the census sample: the first three diffs, ten lines each
    printf "$diff_pairs" | head -3 | while read -r idx f; do
        echo "--- $f"
        s=$(ls "$WORK"/self/chunk.*/$idx.rho 2>/dev/null | head -1)
        diff "$WORK/boot/$idx.rho" "$s" 2>/dev/null | head -10
    done
fi
exit 0
