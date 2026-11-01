#!/bin/sh
# inc-vintage.sh — THE VINTAGE LAW FLIGHT (b-5 cut 2's proof):
# two children minted from two tree vintages, ONE store. The law
# (the b-4 cross-vintage find, made structural by the mint-time
# bake): a child's INC_VTAG is the digest of the sources it was
# minted from, so a later-vintage child over an earlier child's
# store finds EVERY row a plain miss — no silent re-emission of
# the earlier child's minted forms, no cross-vintage belt
# refusals — and the within-child laws (cold == cached, byte
# law) stand unchanged for both vintages.
#
# Columns (fixture scale — the law is in the KEYS, tree scale is
# a perf claim, not a correctness one):
#   A1/A2/A3  child A (the tree as committed): cold / mint / hit,
#             byte law x3, the hit lines present;
#   B1        child B (a comment byte appended to lex/lib.rho —
#             same semantics, a different vintage) over A's store:
#             NO cache line may appear (plain miss whole) and its
#             artifact must equal A's cold bytes (identical codegen,
#             different keyspace — the flight's payoff assertion);
#   B2        child B again: its own rows now hit, bytes stable;
#   CB        child B cold over a wiped store: byte-equal B1 (the
#             cached roads byte-equal the cold road).
# The flight owns the working tree whole (sweep at start, stores
# wiped at both ends); the parked child is re-minted as child A.
# Usage: tools/inc-vintage.sh
set -e
cd "$(dirname "$0")/.."
./tools/ships_sweep.sh -q
command -v wasmtime > /dev/null 2>&1 || { echo "inc-vintage: wasmtime absent (the mint lane needs it)" >&2; exit 1; }
[ -x build/rho ] || make > /tmp/inc-vintage-make.log 2>&1 || { echo "inc-vintage: make failed" >&2; exit 1; }

R=$(pwd)
FX=tests/eq/hash_law_test.rho
ART=tests/eq/hash_law_test.mac-arm64
TMP=$(mktemp -d /tmp/inc-vintage.XXXXXX)
# the fixture artifact is a TRACKED file — the flight restores its
# original bytes on every exit path (the child's rebuild may move
# bytes; the landing's own rows carry that, never a dirty tree)
cp "$ART" "$TMP/art.orig" 2>/dev/null || fail "no $ART to stage"
trap 'cp "$TMP/art.orig" "$ART" 2>/dev/null || true' EXIT INT TERM
fail() { echo "inc-vintage: FAIL: $1 (stderr kept at $TMP)" >&2; exit 1; }
req() { printf '%s\n' "$@" > build/selfcli.txt; }
run_child() { "$1" > /dev/null 2> "$TMP/err"; RC=$?; cat "$TMP/err" >&2; return "$RC"; }
no_cache_lines() { # every store-ride line must be a MISS — absent,
  # or the gate's own zero-count form "(0 of" (inc-pair's own
  # convention: the ck gate PRINTS its miss count; a hit is a line
  # with a nonzero count)
  for m in warm-from-cache lower-from-cache rewrite-from-cache isel-from-cache ck-from-cache; do
    while IFS= read -r line; do
      case "$line" in
        *"(0 of"*) ;;
        *"$m"*) return 1;;
      esac
    done < "$TMP/err"
  done
  return 0
}

echo "== child A: mint from the committed tree (bootstrap bakes the tag)"
rm -f build/ring/zz_selfcli.mac-arm64
./tools/bootstrap.sh > "$TMP/bootstrap.log" 2>&1 || { tail -5 "$TMP/bootstrap.log" >&2; fail "bootstrap (child A mint)"; }
A=build/ring/zz_selfcli.mac-arm64
[ -s "$A" ] || fail "no child A minted"
TA=$(./tools/inc-vtag.sh)
echo "   child A parked, tree tag $TA"

echo "== A columns (cold / mint / hit)"
rm -rf build/inc build/ck
req build "$FX" TARGET:native-mac-arm64 PARK:4 INC:0
run_child "$A" || fail "A cold build"
cp "$ART" "$TMP/a1.bin"
req build "$FX" TARGET:native-mac-arm64 PARK:4
run_child "$A" || fail "A mint build"
cp "$ART" "$TMP/a2.bin"
[ -s build/inc/warm ] || fail "A mint wrote no warm stream"
req build "$FX" TARGET:native-mac-arm64 PARK:4
run_child "$A" || fail "A hit build"
cp "$ART" "$TMP/a3.bin"
grep -q "warm-from-cache" "$TMP/err" || fail "A hit build never hit the warm store"
grep -q "lower-from-cache" "$TMP/err" || fail "A hit build never hit the records"
cmp -s "$TMP/a1.bin" "$TMP/a2.bin" && cmp -s "$TMP/a2.bin" "$TMP/a3.bin" || fail "A bytes moved (cold/mint/hit)"
echo "   A: bytes identical x3, the hit lines present"

echo "== child B: a comment byte in lex/lib.rho, minted from a copy"
WB=$(mktemp -d /tmp/inc-vintage-b.XXXXXX)
mkdir -p "$WB/build"
cp -R libs "$WB/libs"; cp -R std "$WB/std"
find "$WB" \( -name '*.mac-arm64' -o -name '*.wasm' \) -delete
printf '\n// inc-vintage: the B-vintage byte\n' >> "$WB/libs/compiler/lex/lib.rho"
./tools/inc-vtag.sh --plain "$WB" -w > "$TMP/bake-b.log" || fail "the B bake"
TB=$(./tools/inc-vtag.sh --plain "$WB")
[ "$TA" != "$TB" ] || fail "the comment byte never moved the tag (a broken bake)"
echo "   child B tag $TB != tree tag $TA"
( cd "$WB" \
  && "$R/build/rho" build libs/compiler/zz_selfcli.rho -g -o mod.wasm \
  && printf 'build\nlibs/compiler/zz_selfcli.rho\nTARGET:native-mac-arm64\n' > build/selfcli.txt \
  && wasmtime run --dir . mod.wasm ) > "$TMP/mint-b.log" 2>&1 || { tail -5 "$TMP/mint-b.log" >&2; fail "child B mint"; }
[ -s "$WB/libs/compiler/zz_selfcli.mac-arm64" ] || fail "no child B artifact"
B="$TMP/child-b"
cp "$WB/libs/compiler/zz_selfcli.mac-arm64" "$B"
chmod +x "$B"
codesign -f -s - "$B" 2>/dev/null || true

echo "== B1: child B over A's store — the plain-miss column"
req build "$FX" TARGET:native-mac-arm64 PARK:4
run_child "$B" || fail "B1 build over the foreign store"
cp "$ART" "$TMP/b1.bin"
no_cache_lines || { grep -- 'from-cache' "$TMP/err" || true; fail "B1 rode a foreign-vintage cache line (the vintage law is broken)"; }
echo "   B1: no cache line, a whole plain miss"
cmp -s "$TMP/a1.bin" "$TMP/b1.bin" || fail "B1 bytes differ from A's cold (same semantics, different keyspace — the payoff assertion)"

echo "== B2: child B again — its own rows now hit"
req build "$FX" TARGET:native-mac-arm64 PARK:4
run_child "$B" || fail "B2 build"
cp "$ART" "$TMP/b2.bin"
grep -q "warm-from-cache" "$TMP/err" || fail "B2 never hit its own warm store"
cmp -s "$TMP/b1.bin" "$TMP/b2.bin" || fail "B2 bytes moved"
echo "   B2: own-vintage hits, bytes stable"

echo "== CB: child B cold over a wiped store"
rm -rf build/inc build/ck
req build "$FX" TARGET:native-mac-arm64 PARK:4 INC:0
run_child "$B" || fail "CB cold build"
cp "$ART" "$TMP/cb.bin"
cmp -s "$TMP/b1.bin" "$TMP/cb.bin" || fail "child B cached bytes differ from its cold road"

rm -rf "$WB"
rm -rf build/inc build/ck
if cmp -s "$TMP/art.orig" "$TMP/a1.bin"; then
  echo "   (the re-minted child's fixture bytes equal the tracked artifact)"
else
  echo "   NOTE: the re-minted child moved the fixture artifact's bytes (the landing's canary rows re-pin)"
fi
cp "$TMP/art.orig" "$ART"
trap - EXIT INT TERM
rm -rf "$TMP"
echo "inc-vintage: GREEN — the vintage law holds (foreign rows plain-miss whole, identical codegen, own-vintage hits, cold == cached)"
