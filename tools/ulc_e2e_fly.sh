#!/bin/sh
# tools/ulc_e2e_fly.sh — the W.ulc cut-3 E2E family's flight harness
# (the gate wiring rides at landing — the batteries' own lane or the
# tool band; registered, not wired — the concurrent fold workstream
# owns tools/gate.sh today): compiles all five
# fixture programs through boot's in-process native mac lane (the
# decimal-line vehicle libs/compiler/zz_ulc_e2e_build.rho),
# reassembles the machos, and flies each N times, judging the
# byte-stable answer per fixture — rc, stdout, and the named refusal
# text on stderr (the repeat-run invariant). usage:
#   ulc_e2e_fly.sh [runs]     # default 5
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
RUNS="${1:-5}"

fail() { echo "ulc_e2e_fly FAIL: $*"; exit 1; }

./build/rho run libs/compiler/zz_ulc_e2e_build.rho > build/ulc_fx.bytes.txt 2> build/ulc_fx.build.err
RC=$?
if [ $RC -ne 0 ]; then fail "the build vehicle refused (rc $RC): $(head -2 build/ulc_fx.build.err)"; fi
grep -q "^begin e2e " build/ulc_fx.bytes.txt || { head -3 build/ulc_fx.bytes.txt; fail "no artifact stream"; }

python3 -I - <<'PYEOF'
names = ["e2e", "recycle", "stale_join", "join_once", "full", "death_outside"]
lines = open("build/ulc_fx.bytes.txt").read().split()
pos = 0
for nm in names:
    tag = "begin " + nm
    while lines[pos] != "begin":
        pos += 1
    if lines[pos + 1] != nm:
        raise SystemExit(f"stream order broke: {lines[pos+1]} != {nm}")
    n = int(lines[pos + 2])
    bs = bytes(int(x) for x in lines[pos + 3:pos + 3 + n])
    assert len(bs) == n, f"short stream {nm}"
    open(f"build/ulc_fx_{nm}", "wb").write(bs)
    pos = pos + 3 + n
print("artifacts: " + ", ".join(names))
PYEOF
[ $? -eq 0 ] || fail "the artifact assembly failed"
chmod +x build/ulc_fx_*

# per-fixture expectations: rc | stdout-contains | stderr-contains
expect() {
  FX="$1"; RC_WANT="$2"; OUT_WANT="$3"; ERR_WANT="$4"
  FIRST=""
  K=1
  while [ "$K" -le "$RUNS" ]; do
    OUT=$(./build/ulc_fx_$FX 2> build/ulc_fx.run.err)
    RC=$?
    ERR=$(cat build/ulc_fx.run.err)
    NOW="$RC|$OUT|$ERR"
    if [ -z "$FIRST" ]; then
      FIRST="$NOW"
      case "$RC" in
        "$RC_WANT") ;;
        *) fail "$FX run 1 rc=$RC want $RC_WANT out=[$OUT] err=[$ERR]" ;;
      esac
      case "$OUT" in
        *"$OUT_WANT"*) ;;
        *) fail "$FX stdout missing [$OUT_WANT]: [$OUT]" ;;
      esac
      case "$ERR" in
        *"$ERR_WANT"*) ;;
        *) fail "$FX stderr missing [$ERR_WANT]: [$ERR]" ;;
      esac
    else
      if [ "$NOW" != "$FIRST" ]; then
        fail "$FX run $K diverged: [$NOW] (first=[$FIRST])"
      fi
    fi
    K=$((K + 1))
  done
  echo "$FX: $RUNS/$RUNS identical (rc=$RC_WANT)"
}

expect e2e         0   "ulc ok 66"                                ""
expect recycle     0   "ulc recycle ok slot 1 gen 1 then 3"       ""
expect stale_join  101 "ulc stale proof slot 1 gen 1 then 3"      "task: stale join (the handle's generation is gone)"
expect join_once   101 "ulc join-once first 77"                   "task: stale join (the handle's generation is gone)"
expect full        101 "ulc full armed slot 64 gen 1 live 64"     "task: the live task table is full (64)"
expect death_outside 101 ""                                         "task: death outside a task"
echo "ulc_e2e_fly: all fixtures green, $RUNS runs each"
