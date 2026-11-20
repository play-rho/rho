#!/bin/sh
# selffmt.sh — THE SAFE SELF-FMT FIXPOINT for tree files (the
# session-174 gotcha's repayment: a manual 'fmt > out && cp out
# file' loop clobbered elf.rho mid-flight when the fmt run itself
# failed — the cp must never see a failed fmt's stale or absent
# out-file). The source is untouched unless BOTH rounds succeed
# AND round two is byte-identical to round one (the fixpoint
# proof); -n checks without writing.
#
#   tools/selffmt.sh [-n] <file.rho>...
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
[ -x ./build/rho ] || { echo "selffmt: no ./build/rho (make first)" >&2; exit 2; }

drv=libs/compiler/zz_selffmt_drv.rho
cleanup() { rm -f "$drv"; }
trap cleanup EXIT
cat > "$drv" <<'EOF'
use driver;
const path: string = "";
const out: string = "";
fn main() -> i32 {
  match driver.fmt_file_out(path, out) {
    Result.Err(e) => { printf("FMT FAIL: {}\n", e); return 1; },
    Result.Ok(n) => { return 0; },
  }
}
EOF

write=1
[ "$1" = "-n" ] && { write=0; shift; }
[ $# -ge 1 ] || { echo "usage: tools/selffmt.sh [-n] <file.rho>..." >&2; exit 2; }
bad=0
for f in "$@"; do
    [ -f "$f" ] || { echo "selffmt: no such file: $f" >&2; bad=1; continue; }
    r1=$(mktemp /tmp/selffmt.XXXXXX)
    r2=$(mktemp /tmp/selffmt.XXXXXX)
    # round one: a FAILED fmt answers nonzero and the out-file is
    # never consulted (the guard the manual recipe lacked)
    if ! ./build/rho run "$drv" --set path="$f" --set out="$r1" >/dev/null 2>&1; then
        echo "selffmt: FMT FAIL (source untouched): $f"
        bad=1
        rm -f "$r1" "$r2"
        continue
    fi
    if ! ./build/rho run "$drv" --set path="$r1" --set out="$r2" >/dev/null 2>&1; then
        echo "selffmt: re-parse FAIL (source untouched): $f"
        bad=1
        rm -f "$r1" "$r2"
        continue
    fi
    if ! cmp -s "$r1" "$r2"; then
        echo "selffmt: not a fixpoint (source untouched): $f"
        bad=1
        rm -f "$r1" "$r2"
        continue
    fi
    if [ "$write" = 1 ] && ! cmp -s "$f" "$r1"; then
        cp "$r1" "$f"
        echo "selffmt: formatted $f"
    fi
    rm -f "$r1" "$r2"
done
[ "$bad" = 0 ] || exit 1
exit 0
