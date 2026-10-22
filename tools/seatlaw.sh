#!/bin/sh
# seatlaw.sh — the wide-row seat law, checked statically (session
# 82, ring80's class): the native ABI seats row values at call
# boundaries in registers (8 gpr + 8 float per class on arm64,
# 5 gpr on amd64; the arg window spills 12 slots, ret seats do
# NOT spill). IrOp's wide variants (Store 10 lanes, SlotSet 9)
# and Term's BrIf (8 lanes) exceed ret seats, so NO production
# function may RETURN them by value — bare or wrapped
# (Result[IrOp,..] / Option[IrOp] / a tuple mentioning them is
# the same wide row plus a tag); they cross calls through heap
# boxes (OpRef/TermRef, model.rho). The wasm road cannot catch a
# violation (it has no seat law); without this leg the first
# witness is a native ring flight hours in (ring80 died exactly
# there; subst_term -> Term would have died the same death on
# amd64's 5-gpr ret law).
#
# Scope: libs/compiler + std sources; the zz_native_demo and
# battery_* fixtures are EXCLUDED (test bodies that build IrOps
# by hand and never feed a native self-build of the compiler;
# zz_selfcli/zz_canary stay IN scope — they are the flight's
# payload).
#
# Limits (stated, not hidden): this greps SIGNATURES, it does
# not compute lane counts. A future enum that grows a >5-lane
# variant and is returned by value would pass this leg — the
# full law needs the compiler to expose per-signature lane
# counts (a post-0.3.0 dump mode). Until then the two enums
# that HAVE broken flights are pinned by name.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

HITS=$(mktemp /tmp/seatlaw.XXXXXX)
for f in $(find libs/compiler std -name '*.rho' \
           ! -name 'zz_native_demo.rho' ! -name 'battery_*.rho'); do
    # return position only — by-value ARGS are legal (the 12-slot
    # arg window spills what the register seats refuse)
    grep -nE -- '-> *(Result\[|Option\[)?(IrOp|Term)(\[|[),{[:space:]]|$)|-> *\([^)]*(IrOp|Term)[^)]*\)' \
        "$f" 2>/dev/null | grep -vE ':[0-9]+: *//' >> "$HITS" || true
done
if [ -s "$HITS" ]; then
    echo "SEAT LAW FAIL: by-value IrOp/Term return lanes (heap-box them: OpRef/TermRef):"
    cat "$HITS"
    rm -f "$HITS"
    exit 1
fi
rm -f "$HITS"
echo "seatlaw: no by-value IrOp/Term returns in libs/compiler + std"
