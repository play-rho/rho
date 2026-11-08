#!/bin/sh
# inc-pair.sh — the incremental store's E2E pair discipline on the
# NATIVE seat (the only seat whose fork is real; the
# interpreted/wasmtime seats' cold road is their pinned law and
# never consults the store). One child binary, five builds per
# fixture, plus four cross-module interface columns (I-3 cut 2a's
# content-addressing law + cut 2b's per-item narrowing):
#   (1) PARK:4 INC:0 — the warm-lower road (today's bytes), no store
#       read, no mint;
#   (2) PARK:4 — first default build: store MISS → the real warm
#       wave runs → the streams MINT (build/inc/warm) beside I-1's
#       records;
#   (3) PARK:4 — second default build: store HIT → stderr prints
#       "warm-from-cache" AND "lower-from-cache" (I-3: the record
#       gate decodes every item's fragment; the wave forks for
#       nothing);
#   (4) the single-fn-edit harness — a body literal tweaked in a
#       COPY of the fixture (the canary's shape): the default build
#       re-warms (the graph digest moved) but hits every record
#       except the edited item's, and its artifact must equal the
#       cold INC:0 rebuild of the same edited tree.
# All artifacts of one tree must be BYTE-IDENTICAL (the byte law).
# Usage: tools/inc-pair.sh [child]   (default: build/ring/zz_selfcli.mac-arm64)
set -e
cd "$(dirname "$0")/.."
# the dead ship files ride home before this family owns the
# tree (ships_sweep.sh's law: between families, never mid-flight)
./tools/ships_sweep.sh -q
CHILD="${1:-build/ring/zz_selfcli.mac-arm64}"
if [ ! -x "$CHILD" ]; then
  echo "inc-pair: no native child at $CHILD (mint one: the wasmtime lane)" >&2
  exit 1
fi
req() { printf '%s\n' "$@" > build/selfcli.txt; }
run_child() { "$CHILD" >/dev/null 2>"$TMP/err"; RC=$?; cat "$TMP/err" >&2; return "$RC"; }
# the tmp dir SURVIVES a failure on purpose: the edit columns'
# EXIT traps restore their fixtures AFTER this exit — deleting the
# restore sources first would leave the tree edited (the walkshift
# column's own find, session 99)
fail() { echo "inc-pair: FAIL: $1" >&2; exit 1; }
TMP=$(mktemp -d /tmp/inc-pair.XXXXXX)
for FX in tests/eq/hash_law_test.rho tests/ir/native102.rho; do
  ART="${FX%.rho}.mac-arm64"
  [ "$FX" = tests/eq/hash_law_test.rho ] && STem=tests/eq/hash_law_test || STem=tests/ir/native102
  echo "== $FX"
  rm -rf build/inc && mkdir -p build/inc
  N=$(basename "$FX" .rho)
  # (1) the warm-lower column, store off
  req build "$FX" TARGET:native-mac-arm64 PARK:4 INC:0
  run_child || fail "INC:0 build"
  cp "$ART" "$TMP/$N.a.bin"
  # (2) the mint build (miss → mint)
  req build "$FX" TARGET:native-mac-arm64 PARK:4
  run_child || fail "default build (mint)"
  cp "$ART" "$TMP/$N.b.bin"
  [ -s build/inc/warm ] || fail "no build/inc/warm minted"
  [ -s build/inc/manifest ] || fail "no build/inc/manifest minted"
  # (3) the hit build (warm + records)
  req build "$FX" TARGET:native-mac-arm64 PARK:4
  run_child || fail "default build (hit)"
  cp "$ART" "$TMP/$N.c.bin"
  grep -q "warm-from-cache" "$TMP/err" || fail "the second build never hit the warm store"
  grep -q "lower-from-cache" "$TMP/err" || fail "the second build never hit the records (I-3)"
  grep -q "rewrite-from-cache" "$TMP/err" || fail "the second build never rode the rewrite sidecars (I-4 cut 1)"
  grep -q "isel-from-cache" "$TMP/err" || fail "the second build never rode the isel fragments (I-4 cut 2)"
  cmp -s "$TMP/$N.a.bin" "$TMP/$N.b.bin" || fail "mint build bytes moved (warm-lower vs mint)"
  cmp -s "$TMP/$N.b.bin" "$TMP/$N.c.bin" || fail "hit build bytes moved (mint vs hit)"
  echo "   bytes identical x3 ($N)"
  # (4) the single-fn-edit harness (hash_law only — the canary's
  # shape): the edit rides IN PLACE at the fixture's own path (the
  # record key embeds the module path — a copy at another path is
  # a different graph whole), a trap restores the fixture on every
  # exit path. The default build re-warms (the graph digest moved)
  # but must hit every record except the edited item's, and its
  # artifact must equal the cold INC:0 rebuild of the same edited
  # tree and differ from the unedited one.
  if [ "$FX" = tests/eq/hash_law_test.rho ]; then
    cp "$FX" "$TMP/orig.rho"
    trap 'cp "$TMP/orig.rho" "$FX"' EXIT INT TERM
    sed -i '' -e 's/a: 1,/a: 2,/' "$FX"
    cmp -s "$FX" "$TMP/orig.rho" && fail "the edit harness never edited the fixture"
    req build "$FX" TARGET:native-mac-arm64 PARK:4
    run_child || fail "edited default build"
    cp "$ART" "$TMP/$N.e.bin"
    grep -q "lower-from-cache" "$TMP/err" || fail "the edited build never hit a record (I-3 edit column)"
    grep -q "rewrite-from-cache" "$TMP/err" || fail "the edited build never rode a sidecar (I-4 edit column — only the edited item may re-rewrite)"
    req build "$FX" TARGET:native-mac-arm64 PARK:4 INC:0
    run_child || fail "edited cold rebuild"
    cp "$ART" "$TMP/$N.f.bin"
    cp "$TMP/orig.rho" "$FX"
    trap - EXIT INT TERM
    cmp -s "$TMP/$N.e.bin" "$TMP/$N.f.bin" || fail "edited incremental bytes moved (vs cold)"
    cmp -s "$TMP/$N.e.bin" "$TMP/$N.a.bin" && fail "the edit never moved the artifact (a broken harness)"
    echo "   edit column: incremental == cold on the edited tree ($N)"
  fi
done
# ---- the fresh-root column (THE STORE-DIRECTORY LAW) -----------------------
# THE MINT OWNS ITS ROOTS: both store roots wiped WHOLE and no
# mkdir compensates — the child must mint anyway (the compiler's
# own mkdir at the two store gates: replay_rows/mint_store for
# build/ck, inc_store_root for build/inc), then hit every cache
# whole on the second build. Before the law the child minted
# into missing roots and BOTH stores stayed dead silently (the
# all-soft writes failing; the harnesses' mkdir -p was the only
# thing keeping the caches alive — and make clean took build/ck
# every gate run, so the ck cache NEVER rode after a clean)
rm -rf build/inc build/ck
req build tests/eq/hash_law_test.rho TARGET:native-mac-arm64 PARK:4
run_child || fail "fresh-root mint build"
[ -s build/inc/warm ] || fail "the fresh-root mint wrote no warm stream"
[ -s build/inc/manifest ] || fail "the fresh-root mint wrote no manifest"
ls build/inc/rec_* >/dev/null 2>&1 || fail "the fresh-root mint wrote no records"
[ -s build/ck/manifest ] || fail "the fresh-root mint wrote no ck store (the directory law)"
cmp -s tests/eq/hash_law_test.mac-arm64 "$TMP/hash_law_test.a.bin" \
  || fail "fresh-root mint bytes moved (vs the warm-lower column)"
req build tests/eq/hash_law_test.rho TARGET:native-mac-arm64 PARK:4
run_child || fail "fresh-root hit build"
grep -q "warm-from-cache" "$TMP/err" || fail "the fresh-root second build never hit the warm store"
grep -q "lower-from-cache" "$TMP/err" || fail "the fresh-root second build never hit the records"
grep -q "rewrite-from-cache" "$TMP/err" || fail "the fresh-root second build never rode the sidecars"
grep -q "isel-from-cache" "$TMP/err" || fail "the fresh-root second build never rode the isel fragments"
grep -q "ck-from-cache" "$TMP/err" || fail "the fresh-root second build never rode the ck store"
echo "   fresh-root column: the child minted its own roots (inc + ck) and hit every cache whole"
# ---- the cross-module interface columns (I-3 cut 2a) -----------------------
# THE CONTENT-ADDRESSING + INTERFACE DIGEST LAWS' own rows: an
# edit in a USED module that no fn's own extent (the sdig) and no
# registry key set can see. Three proven stale-hit classes, one
# column each — the find's artifact CRASHED at the release walk
# (the field-order edit, SIGSEGV rc 139), printed the OLD folded
# value (the const edit, 6 for 7), and called through the OLD ABI
# lanes (the callee signature edit). Every column: cold/mint/hit
# byte-identical first, the edit IN PLACE at the module's own path
# (record keys embed module paths; a trap restores on every exit
# path), then the edited incremental MUST equal the cold rebuild
# of the edited tree, differ from the unedited artifact, and exec
# clean printing the edited tree's output (the hit count is
# policy — a sound future narrowing may hit again; the bytes are
# the law).
xmod_edit() {
  case "$1" in
    shape)
      python3 - <<'PY'
p = 'tests/inc/shape.rho'
s = open(p).read()
s2 = s.replace('  pub a: i32,\n  pub b: string,\n', '  pub b: string,\n  pub a: i32,\n')
assert s2 != s, 'the struct fields moved before the harness ran'
open(p, 'w').write(s2)
PY
      ;;
    const) sed -i '' -e 's/pub const K: i32 = 5;/pub const K: i32 = 6;/' tests/inc/cval/lib.rho ;;
    sig) sed -i '' -e 's/pub fn twice(v: i64) -> i64/pub fn twice(v: i32) -> i32/' tests/inc/callee.rho ;;
    addfn) printf '%s
' 'pub fn thrice(v: i64) -> i64 {' '  return v * 3;' '}' >> tests/inc/callee.rho ;;
    ginst) sed -i '' -e 's/let v = idf(21);/let v = idf(21 as i64);/' tests/inc/callee.rho ;;
  esac
}
xcol() {
  CN="$1"; ENT="$2"; MODF="$3"; WANT="$4"; PART="$5"
  rm -rf build/inc && mkdir -p build/inc
  ART2="${ENT%.rho}.mac-arm64"
  echo "== $ENT"
  req build "$ENT" TARGET:native-mac-arm64 PARK:4 INC:0
  run_child || fail "$CN cold build"
  cp "$ART2" "$TMP/$CN.a.bin"
  req build "$ENT" TARGET:native-mac-arm64 PARK:4
  run_child || fail "$CN mint build"
  cp "$ART2" "$TMP/$CN.b.bin"
  req build "$ENT" TARGET:native-mac-arm64 PARK:4
  run_child || fail "$CN hit build"
  cp "$ART2" "$TMP/$CN.c.bin"
  grep -q "lower-from-cache" "$TMP/err" || fail "the $CN build never hit a record"
  cmp -s "$TMP/$CN.a.bin" "$TMP/$CN.b.bin" || fail "$CN mint bytes moved"
  cmp -s "$TMP/$CN.a.bin" "$TMP/$CN.c.bin" || fail "$CN hit bytes moved"
  echo "   bytes identical x3 ($CN)"
  cp "$MODF" "$TMP/$CN-orig.rho"
  trap "cp '$TMP/$CN-orig.rho' '$MODF'" EXIT INT TERM
  xmod_edit "$CN" || fail "the $CN edit never fired"
  cmp -s "$MODF" "$TMP/$CN-orig.rho" && fail "the $CN edit never edited the module"
  req build "$ENT" TARGET:native-mac-arm64 PARK:4
  run_child || fail "the edited $CN build"
  cp "$ART2" "$TMP/$CN.e.bin"
  # keep THIS build's stderr — the cold rebuild below overwrites $TMP/err
  cp "$TMP/err" "$TMP/$CN.e.err"
  req build "$ENT" TARGET:native-mac-arm64 PARK:4 INC:0
  run_child || fail "the edited $CN cold rebuild"
  cp "$ART2" "$TMP/$CN.f.bin"
  cp "$TMP/$CN-orig.rho" "$MODF"
  trap - EXIT INT TERM
  cmp -s "$TMP/$CN.e.bin" "$TMP/$CN.f.bin" || fail "edited $CN incremental bytes moved (vs cold) — the stale-fragment hole"
  if [ "$PART" = partial ]; then
    # THE NARROWING (I-3 cut 2b): only the items TOUCHING the
    # moved surface re-lower — the rest hit through the rebase
    grep -q "lower-from-cache" "$TMP/$CN.e.err" || fail "the edited $CN build hit nothing (the narrowing regressed to a whole-store miss)"
    grep -q "lower-from-cache (0 of" "$TMP/$CN.e.err" && fail "the edited $CN build hit zero records (the narrowing regressed to a whole-store miss)"
  fi
  if [ "$PART" = dead ]; then
    # the added fn is UNREACHED — the pruner drops it, the bytes
    # stand: the add-fn edit class MUST keep the store's hits
    # (cut 2a's whole-global interface fold regressed this to a
    # full miss; cut 2b's coarse set closes it)
    grep -q "lower-from-cache" "$TMP/$CN.e.err" || fail "an added fn missed the whole store (the add-fn regression is back)"
    cmp -s "$TMP/$CN.e.bin" "$TMP/$CN.a.bin" || fail "an unreached fn moved the artifact"
  else
    cmp -s "$TMP/$CN.e.bin" "$TMP/$CN.a.bin" && fail "the $CN edit never moved the artifact (a broken harness)"
  fi
  chmod +x "$TMP/$CN.e.bin"
  "$TMP/$CN.e.bin" > "$TMP/$CN.e.out" || fail "the edited $CN artifact failed to exec (the crash guard)"
  printf '%s\n' "$WANT" | cmp -s - "$TMP/$CN.e.out" || fail "the edited $CN artifact printed the wrong bytes"
  echo "   $CN edit column: incremental == cold on the edited tree, exec clean"
}
xcol shape tests/inc/shape_edit_test.rho tests/inc/shape.rho "seed 42" partial
xcol const tests/inc/const_edit_test.rho tests/inc/cval/lib.rho "7" ""
xcol sig tests/inc/sig_edit_test.rho tests/inc/callee.rho "42" partial
xcol addfn tests/inc/sig_edit_test.rho tests/inc/callee.rho "42" dead
# the ginst-narrowing column (class three): the edit lands in the
# ENTRY fixture itself (a typed binding re-instantiates callee.idf
# at i32 — a new layout entry, every walker id past it shifts);
# the module restored is the entry's own
xcol ginst tests/inc/sig_edit_test.rho tests/inc/callee.rho "42" partial
# the walker-shift column (I-4 cut 4's own law): an edit that
# inserts a REACHED struct (a new walker registering EARLY) shifts
# every walker id past it — the riders' sidecars and asm fragments
# carry POSITION ids, and the id rows must re-seat them (the red
# probe: 23 of 25 items rode the caches and the artifact's bytes
# DIFFERED from the cold rebuild — the hole was real). Two files
# edit (the module + the entry's reach of the new fn), one trap
# restores both; the riders must KEEP their hits (the extent +
# consult laws) and the bytes must stand.
{
  CN2=walkshift
  rm -rf build/inc && mkdir -p build/inc
  echo "== walkshift (shape.rho gains a reached struct before S)"
  req build tests/inc/shape_edit_test.rho TARGET:native-mac-arm64 PARK:4 INC:0
  run_child || fail "$CN2 cold build"
  cp tests/inc/shape_edit_test.mac-arm64 "$TMP/$CN2.a.bin"
  req build tests/inc/shape_edit_test.rho TARGET:native-mac-arm64 PARK:4
  run_child || fail "$CN2 mint build"
  req build tests/inc/shape_edit_test.rho TARGET:native-mac-arm64 PARK:4
  run_child || fail "$CN2 hit build"
  cp tests/inc/shape_edit_test.mac-arm64 "$TMP/$CN2.c.bin"
  grep -q "rewrite-from-cache" "$TMP/err" || fail "$CN2 never rode the sidecars before the edit"
  cmp -s "$TMP/$CN2.a.bin" "$TMP/$CN2.c.bin" || fail "$CN2 pre-edit bytes moved"
  cp tests/inc/shape.rho "$TMP/$CN2-shape.rho"
  cp tests/inc/shape_edit_test.rho "$TMP/$CN2-entry.rho"
  trap 'cp "$TMP/$CN2-shape.rho" tests/inc/shape.rho; cp "$TMP/$CN2-entry.rho" tests/inc/shape_edit_test.rho' EXIT INT TERM
  python3 - <<'PY'
ins = 'pub struct T {\n  pub x: string,\n}\npub fn mk_t() -> T {\n  return T { x: "z" };\n}\n'
# read BEFORE opening for write: open(p,'w') truncates first, and a
# same-statement read of the same path sees an empty file (this
# exact bug wrote a 5-byte module and cost an hour of hunting)
p = 'tests/inc/shape.rho'
prev = open(p).read()
open(p, 'w').write(ins + prev)
t = 'tests/inc/shape_edit_test.rho'
s = open(t).read()
s2 = s.replace('fn main() -> i32 {\n', 'fn main() -> i32 {\n  let tz = shape.mk_t();\n')
assert s2 != s, 'the walkshift harness never edited the entry'
open(t, 'w').write(s2)
PY
  req build tests/inc/shape_edit_test.rho TARGET:native-mac-arm64 PARK:4
  run_child || fail "the edited $CN2 build"
  cp tests/inc/shape_edit_test.mac-arm64 "$TMP/$CN2.e.bin"
  cp "$TMP/err" "$TMP/$CN2.e.err"
  req build tests/inc/shape_edit_test.rho TARGET:native-mac-arm64 PARK:4 INC:0
  run_child || fail "the edited $CN2 cold rebuild"
  cp tests/inc/shape_edit_test.mac-arm64 "$TMP/$CN2.f.bin"
  cp "$TMP/$CN2-shape.rho" tests/inc/shape.rho
  cp "$TMP/$CN2-entry.rho" tests/inc/shape_edit_test.rho
  trap - EXIT INT TERM
  cmp -s "$TMP/$CN2.e.bin" "$TMP/$CN2.f.bin" || fail "edited $CN2 incremental bytes moved (vs cold) — the stale-position-id hole is back"
  grep -q "lower-from-cache" "$TMP/$CN2.e.err" || fail "the edited $CN2 build hit nothing (the narrowing regressed)"
  grep -q "lower-from-cache (0 of" "$TMP/$CN2.e.err" && fail "the edited $CN2 build hit zero records"
  cmp -s "$TMP/$CN2.e.bin" "$TMP/$CN2.a.bin" && fail "the $CN2 edit never moved the artifact (a broken harness)"
  chmod +x "$TMP/$CN2.e.bin"
  "$TMP/$CN2.e.bin" > "$TMP/$CN2.e.out" || fail "the edited $CN2 artifact failed to exec (the walker-shift crash guard)"
  printf '%s\n' "seed 42" | cmp -s - "$TMP/$CN2.e.out" || fail "the edited $CN2 artifact printed the wrong bytes"
  echo "   $CN2 edit column: ids re-seated, riders kept their hits, incremental == cold, exec clean"
}
# the park gate: a park=0 build must NOT read a park=4 store (the cmp
# local ids are stride-local) — it mints its own park=1 form and its
# artifact still matches the pair
rm -rf build/inc && mkdir -p build/inc
req build tests/eq/hash_law_test.rho TARGET:native-mac-arm64 PARK:0
run_child || fail "park0 build"
grep -q "warm-from-cache" "$TMP/err" && fail "a park=0 build hit a park=4 store"
req build tests/eq/hash_law_test.rho TARGET:native-mac-arm64 PARK:0
run_child || fail "park0 build (hit)"
grep -q "warm-from-cache" "$TMP/err" || fail "the second park=0 build never hit its store"
cmp -s tests/eq/hash_law_test.mac-arm64 "$TMP/hash_law_test.a.bin" || fail "park0 bytes moved"
echo "   park=0 pair: bytes identical, gate honored"
# THE PER-RECORD UNLINK LAW's standing guard (W.rm's registered
# arm, landed 2026-11-09): every PARK:4 build above forked real
# par waves (the child's fork is the seat), and each handoff
# record the parent consumed must be RETIRED through the remove
# seat — surviving build/parw* files are the pre-fix accumulation
# class (the full11 sandbox carried stale parw0 records as live
# evidence). Error records (a failed decode) stay by design; the
# green columns here decode everything
lit=$( find build -maxdepth 1 -name 'parw*' 2>/dev/null | head -3 )
[ -z "$lit" ] || fail "par wave litter survived the discipline (the per-record unlink law regressed): $lit"
rm -rf "$TMP"
echo "inc-pair: GREEN (byte law x18, the park gate, the warm + record hit lines, the rewrite-sidecar ride + its id rows, the edit harness, the four interface columns incl. the partial-hit narrows + the add-fn regression, the walker-shift column, no wave litter)"
