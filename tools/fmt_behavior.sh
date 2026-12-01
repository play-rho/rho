#!/bin/sh
# fmt_behavior.sh — W.R19's D1 instrument: fmt must preserve
# BEHAVIOR and SURFACE, not just the fixpoint.
#
# Two checks per runnable fixture f:
#
#   1. BEHAVIOR — run(f) vs run(fmt(f)): stdout AND exit code,
#      byte-exact. The comparison is SELF-RELATIVE (the file's own
#      run is the oracle; the `// out:` goldens are leg 6's law,
#      not this one), so the harness needs no expectation files and
#      admits any runnable fixture — including ones whose goldens
#      predate a semantic fix.
#
#   2. SURFACE — a fixture may declare, on its own line at column 0,
#
#          // fmt-preserves: <literal text>
#
#      one marker per line, any number. The formatted copy must
#      still contain that literal OUTSIDE every marker line,
#      including marker lines indented by fmt. This is the text-level
#      twin of check 1: behavior catches a rewrite whose semantics
#      show, and the marker catches a rewrite whose oracle cannot see
#      it — the A1 class, where a closed range is printed half-open
#      and a self-cancelling fixture stays green.
#
#      The check is literal, not syntax-aware: ordinary comments and
#      other occurrences can satisfy it. Each payload must therefore
#      be code-shaped and site-unique (for example, a full for-head,
#      never a bare `..=` when prose nearby also contains `..=`).
#
# The formatted copy is written BESIDE the original (same
# directory) under a unique .fmtbeh.rho suffix: module resolution is
# importer-dir relative, so a same-dir sibling is the only copy
# that resolves exactly what the original resolves. The suffix
# matches no suite glob (*_test.rho). Each run owns its scratch
# directory and exact copies, so concurrent runs cannot clobber one
# another and every exit path cleans up after itself.
#
# WIRED as tier-0 leg `fb` in STRICT mode (W.R19 D1): any
# divergence or lost marker fails the leg. Run it by hand without
# FMT_BEHAVIOR_STRICT to get the census (exit 0 with the rows
# listed) — that is how the next landing's red pin is measured.
#
# FMT_BEHAVIOR_FILES="a.rho b.rho" replaces the suite glob with an
# explicit list (the targeted-run affordance, RHO_GATE_ONLY's
# shape); the default set is the runnable classes. A missing explicit
# path or an empty/no-runnable selection is an error, never a green
# no-op. The full gate clears this tool-only override.
set -u
cd "$(dirname "$0")/.."

RHO=./build/rho
export RHO_FUEL=68719476736

die() { echo "fmt_behavior: $*" >&2; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

[ -x "$RHO" ] || die "needs $RHO (run make first)"

WORK=$(mktemp -d /tmp/fmt-beh.XXXXXX) || die "mktemp failed"
RUN_ID=${WORK##*/}
cp_name=
cleanup() {
    [ -z "$cp_name" ] || rm -f "$cp_name"
    rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# the runnable classes: corpus/lang/print/eq/params/std + modsys
# (the suites whose fixtures are programs, not refusal rows).
# modsys joined 2026-12-02 — the A-landing (A8's duplicate-import
# migration, 2026-11-28) was the census's own named precondition,
# and the joined census answers 21/21 preserved with its 4 fmt-
# refusing refusal rows skipped honestly; the subdirectory shadow
# trees ride their top-level entries (only *_test.rho globs here).
explicit=0
if [ -n "${FMT_BEHAVIOR_FILES:-}" ]; then
    explicit=1
    # shellcheck disable=SC2086  # the list is space-separated by design
    set -- $FMT_BEHAVIOR_FILES
else
    set -- tests/corpus/*_test.rho tests/lang/*_test.rho \
           tests/print/*_test.rho tests/eq/*_test.rho \
           tests/params/*_test.rho tests/std/*_test.rho \
           tests/modsys/*_test.rho
fi

total=0
kept=0
div=0
skipped=0
bad=0
lost=0

for f in "$@"; do
    if [ ! -f "$f" ]; then
        [ "$explicit" -eq 0 ] || die "selected fixture not found: $f"
        continue
    fi
    # a refusal fixture refuses at check on BOTH roads — nothing
    # to preserve; the expect-exclusion law (leg 5's own shape)
    if grep -q "^// expect:" "$f" 2>/dev/null; then
        skipped=$((skipped + 1))
        continue
    fi
    total=$((total + 1))
    cp_name="$(dirname "$f")/$(basename "$f" .rho).$RUN_ID.fmtbeh.rho"
    if ! cap 60 "$RHO" fmt "$f" -o "$cp_name" >/dev/null 2>&1; then
        echo "FMT REFUSE: $f"
        bad=$((bad + 1))
        rm -f "$cp_name" || die "cannot remove formatted copy $cp_name"
        cp_name=
        continue
    fi
    # SURFACE: every declared marker must survive outside the
    # marker lines (the comment itself rides the copy verbatim)
    if grep -q '^// fmt-preserves:' "$f" 2>/dev/null; then
        grep '^// fmt-preserves:' "$f" | sed 's|^// fmt-preserves: ||' > "$WORK/preserve.txt"
        grep -v '^[[:space:]]*// fmt-preserves:' "$cp_name" > "$WORK/preserve-body.txt"
        while IFS= read -r want; do
            [ -n "$want" ] || continue
            if ! grep -qF -- "$want" "$WORK/preserve-body.txt"; then
                echo "PRESERVE: $f lost '$want'"
                lost=$((lost + 1))
            fi
        done < "$WORK/preserve.txt"
    fi
    a_out=$(cap 60 "$RHO" run "$f" 2>/dev/null); a_rc=$?
    b_out=$(cap 60 "$RHO" run "$cp_name" 2>/dev/null); b_rc=$?
    rm -f "$cp_name" || die "cannot remove formatted copy $cp_name"
    cp_name=
    if [ "$a_out" = "$b_out" ] && [ "$a_rc" = "$b_rc" ]; then
        kept=$((kept + 1))
    else
        div=$((div + 1))
        echo "DIVERGE: $f (rc $a_rc -> $b_rc)"
    fi
done

echo "fmt-behavior: $kept/$total preserved, $div diverged, $lost surface marker(s) lost, $skipped refusal-skipped"
[ "$total" -gt 0 ] || die "no runnable fixtures selected"
[ "$bad" = 0 ] || die "$bad fixtures refused to format"
# the census mode exits 0 with the rows listed above (the next
# landing's evidence); FMT_BEHAVIOR_STRICT=1 makes any divergence
# or lost marker a failure — the shape tier-0 leg fb runs in
if [ "${FMT_BEHAVIOR_STRICT:-0}" = 1 ]; then
    [ "$div" -eq 0 ] || die "$div fixtures changed behavior across fmt"
    [ "$lost" -eq 0 ] || die "$lost surface marker(s) lost across fmt"
fi
exit 0
