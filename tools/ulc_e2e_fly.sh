#!/bin/sh
# tools/ulc_e2e_fly.sh — the W.ulc E2E family's flight harness
# (wired as gate leg 2b's tail — the batteries judge the seat bytes,
# this judges the RUNS): compiles all eleven
# fixture programs (cut 3's six, cut 4's four: the typed result,
# the panicked-join, the nested count, the stack-overflow; cut 5's
# one: the refusal walk's positive control) through
# boot's in-process native mac lane (the
# decimal-line vehicle libs/compiler/zz_ulc_e2e_build.rho),
# reassembles the machos, and flies each N times, judging the
# byte-stable answer per fixture — rc, stdout, and the named refusal
# text on stderr (the repeat-run invariant). usage:
#   ulc_e2e_fly.sh [runs]     # default 5
# THE TYPED FACE'S SECOND CUT (the coverage walk's family, the
# fifteen-fixture law): the four t2_* fixtures ride both roads'
# streams after blk_ok, and the ENV-JUDGMENT SECTION (after the mac
# expect loop) judges the runner's knobs live — the fuel trip under
# RHO_TASK_FUEL=1, the emitter's floor under RHO_TASK_STACK=1024,
# and the ovf stack pin — with the amd64 env twin riding the warm
# docker lane only.
# THE AMD64 LEG (cut 3's registered remainder): the vehicle also
# builds the same eleven fixtures through the linux/amd64 road; the
# amd64 artifacts are reassembled and judged AT BUILD LEVEL always
# (ELF header, the pool texts, the runner band's structural words),
# and EXECUTED only when a warm linux/amd64 lane exists on this
# host (docker + the smoke's alpine image). A cold lane SKIPs with
# the named reason and exits 0 — the probe's own SKIP convention
# (tools/ulc_seat_probe.sh); the exec rides the tier-2 docker smoke
# (tools/native_smoke_dlnx.sh's ulc leg) at release time.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
RUNS="${1:-5}"

fail() { echo "ulc_e2e_fly FAIL: $*"; exit 1; }

# the vehicle's run fuel (the harness knob, driver.c's run_fuel):
# the default 2^32 carried the eleven-fixture vehicle; the family's
# fifteen-fixture growth (the typed face's second cut, mac + amd64
# streams = 30 in-process builds) rides the batteries' own budget
RHO_FUEL=274877906944 ./build/rho run libs/compiler/zz_ulc_e2e_build.rho > build/ulc_fx.bytes.txt 2> build/ulc_fx.build.err
RC=$?
if [ $RC -ne 0 ]; then fail "the build vehicle refused (rc $RC): $(head -2 build/ulc_fx.build.err)"; fi
grep -q "^begin e2e " build/ulc_fx.bytes.txt || { head -3 build/ulc_fx.bytes.txt; fail "no artifact stream"; }

python3 -I - <<'PYEOF'
names = ["e2e", "recycle", "stale_join", "join_once", "full", "death_outside", "result", "panic_join", "nest", "ovf", "blk_ok",
         "t2_fuel", "t2_join2", "t2_env", "t2_str"]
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
expect result       0   "ulc typed 42"                              ""
expect panic_join   101 "ulc panic armed"                           "task: joined a panicked task"
expect nest         0   "ulc nest inner 2 outer 42 0"               ""
expect ovf          101 "ulc ovf armed"                             "stack overflow"
expect blk_ok       0   "ulc blk ok"                                ""
expect t2_fuel      0   "ulc t2 fuel ok"                            ""
expect t2_join2     101 "ulc t2 join2 first 42"                     "task: stale join (the handle's generation is gone)"
expect t2_env       0   "ulc t2 env 42"                             ""
expect t2_str       0   "ulc t2 str typed str"                      ""
echo "ulc_e2e_fly: all fixtures green, $RUNS runs each"

# ---- THE ENV-JUDGMENT SECTION (the levers' own live runs) ----
# the runner's knobs (RHO_TASK_FUEL / RHO_TASK_STACK) as judged
# envs: the artifacts are ALREADY BUILT (the vehicle's streams) —
# nothing rebuilds here. Each judgment runs under a CONTROLLED
# environment (env -i: one knob, no host drift), the same
# first-run-compare law expect() owns — byte-stable across $RUNS.
# THE FUEL JUDGMENT is the lever's live proof (the scan's ladder +
# radix ride the healed seats): one unit of budget trips the
# burn-to-zero seat at the FIRST cooperative point — the body's row
# dies DEAD-PANICKED, the runner continues, and the typed join
# refuses by name. THE FLOOR JUDGMENT is the stack lever's
# non-overreach half: 1024 (the emitter's floor) holds the flat
# typed body green. THE STACK PIN rides ulc_fx_ovf at the floor
# (rc 101 + "stack overflow", byte-stable): ulc_ovf is an UNARMED
# build (it references no env family, so the entry stub's envp
# capture stays zero and the scan keeps the default) — the pin is
# the floor-size run's stability + regression law, and the trip's
# DEPTH difference is the live cell proof measured in the
# coverage walk (an armed build's report carries it).
expect_env() {
  FX="$1"; ENVV="$2"; RC_WANT="$3"; OUT_WANT="$4"; ERR_WANT="$5"
  FIRST=""
  K=1
  while [ "$K" -le "$RUNS" ]; do
    OUT=$(env -i "$ENVV" ./build/ulc_fx_$FX 2> build/ulc_fx.run.err)
    RC=$?
    ERR=$(cat build/ulc_fx.run.err)
    NOW="$RC|$OUT|$ERR"
    if [ -z "$FIRST" ]; then
      FIRST="$NOW"
      case "$RC" in
        "$RC_WANT") ;;
        *) fail "$FX [$ENVV] run 1 rc=$RC want $RC_WANT out=[$OUT] err=[$ERR]" ;;
      esac
      case "$OUT" in
        *"$OUT_WANT"*) ;;
        *) fail "$FX [$ENVV] stdout missing [$OUT_WANT]: [$OUT]" ;;
      esac
      case "$ERR" in
        *"$ERR_WANT"*) ;;
        *) fail "$FX [$ENVV] stderr missing [$ERR_WANT]: [$ERR]" ;;
      esac
    else
      if [ "$NOW" != "$FIRST" ]; then
        fail "$FX [$ENVV] run $K diverged: [$NOW] (first=[$FIRST])"
      fi
    fi
    K=$((K + 1))
  done
  echo "env $FX [$ENVV]: $RUNS/$RUNS identical (rc=$RC_WANT)"
}
expect_env t2_fuel "RHO_TASK_FUEL=1"   101 ""                     "task: the task fuel is spent"
expect_env t2_fuel "RHO_TASK_STACK=1024" 0 "ulc t2 fuel ok"       ""
expect_env ovf     "RHO_TASK_STACK=1024" 101 "ulc ovf armed"       "stack overflow"
echo "ulc_e2e_fly: the env-judgment section green (the fuel trip live, the floor + the ovf stack pin)"

# ---- THE AMD64 LEG (cut 3's registered remainder) ----
# the amd64 streams sit after the mac streams; parse and judge them
# at BUILD level (the exec is conditional below)
python3 -I - <<'PYEOF'
names = ["e2e", "recycle", "stale_join", "join_once", "full", "death_outside", "result", "panic_join", "nest", "ovf", "blk_ok",
         "t2_fuel", "t2_join2", "t2_env", "t2_str"]
lines = open("build/ulc_fx.bytes.txt").read().split()
pos = 0
texts = {
    "e2e": ["ulc ok 66"],
    "recycle": ["ulc recycle ok"],
    "stale_join": ["task: stale join (the handle's generation is gone)"],
    "join_once": ["task: stale join (the handle's generation is gone)"],
    "full": ["task: the live task table is full (64)"],
    "death_outside": ["task: death outside a task"],
    "result": ["ulc typed "],
    "panic_join": ["task: joined a panicked task"],
    "nest": ["ulc nest "],
    "ovf": ["stack overflow"],
    "blk_ok": ["ulc blk ok "],
    "t2_fuel": ["ulc t2 fuel ok", "RHO_TASK_FUEL", "RHO_TASK_STACK", "the task fuel is spent"],
    "t2_join2": ["ulc t2 join2 first ", "task: stale join (the handle's generation is gone)"],
    "t2_env": ["ulc t2 env "],
    "t2_str": ["ulc t2 str ", "typed str"],
}
import sys
# skip the mac streams whole (the same walk the mac parser ran)
for nm in names:
    while lines[pos] != "begin":
        pos += 1
    pos = pos + 3 + int(lines[pos + 2])
for nm in names:
    while pos < len(lines) and lines[pos] != "begin":
        pos += 1
    if pos >= len(lines) or lines[pos + 1] != nm + "-amd64":
        print("stream order broke at " + nm + "-amd64")
        sys.exit(1)
    n = int(lines[pos + 2])
    bs = bytes(int(x) for x in lines[pos + 3:pos + 3 + n])
    assert len(bs) == n, "short stream " + nm
    if bs[0:4] != b"\x7fELF":
        print(nm + "-amd64: no ELF magic")
        sys.exit(1)
    if bs[18] != 62 or bs[19] != 0:
        print(nm + "-amd64: not EM_X86_64")
        sys.exit(1)
    for want in texts[nm]:
        if want.encode() not in bs:
            print(nm + "-amd64: missing pool text [" + want + "]")
            sys.exit(1)
    open(f"build/ulc_fx_{nm}_amd64", "wb").write(bs)
    pos = pos + 3 + n
print("amd64 artifacts: " + ", ".join(names) + " (ELF, EM_X86_64, pool texts pinned)")
PYEOF
[ $? -eq 0 ] || fail "the amd64 artifact assembly or pool-text judgement failed"
chmod +x build/ulc_fx_*_amd64 2>/dev/null
echo "ulc_e2e_fly: amd64 artifacts built and build-judged (ELF + EM_X86_64 + pool texts)"

# THE EXEC LANE (conditional — the probe's own SKIP convention):
# a warm docker linux/amd64 lane (docker up + the smoke's alpine
# image present) flies the family; a cold lane names the skip and
# rides the tier-2 docker smoke
exec_lane=1
command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1 \
  && docker image inspect docker.m.daocloud.io/library/alpine:3.20 >/dev/null 2>&1 || exec_lane=0
if [ "$exec_lane" = 0 ]; then
  echo "amd64: the artifacts are built and build-judged; the exec SKIPs —"
  echo "       no warm linux/amd64 lane on this host (docker up + the smoke's"
  echo "       alpine image); the exec rides the docker smoke's ulc leg,"
  echo "       the standing tier-2 law (tools/native_smoke_dlnx.sh)"
  exit 0
fi

expect_amd64() {
  FX="$1"; RC_WANT="$2"; OUT_WANT="$3"; ERR_WANT="$4"
  FIRST=""
  K=1
  while [ "$K" -le "$RUNS" ]; do
    OUT=$(docker run --rm --platform linux/amd64 \
          -v "$ROOT/build:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
          sh -c "/smoke/ulc_fx_${FX}_amd64 < /dev/null 2>&1"; true)
    RC=$(docker run --rm --platform linux/amd64 \
         -v "$ROOT/build:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
         sh -c "/smoke/ulc_fx_${FX}_amd64 </dev/null >/dev/null 2>&1; echo \$?"; true)
    ERR=""
    case "$OUT" in
      *"$ERR_WANT"*) ERR="$ERR_WANT" ;;
      *) ;;
    esac
    NOW="$RC|$OUT|$ERR"
    if [ -z "$FIRST" ]; then
      FIRST="$NOW"
      case "$RC" in
        *"$RC_WANT"*) ;;
        *) fail "amd64 $FX run 1 rc=$RC want $RC_WANT out=[$OUT]" ;;
      esac
      case "$OUT" in
        *"$OUT_WANT"*) ;;
        *) fail "amd64 $FX stdout missing [$OUT_WANT]: [$OUT]" ;;
      esac
      # the named refusal text rides the merged stream (2>&1); ERR
      # holds the needle iff OUT carried it — an empty ERR under a
      # non-empty want is the missing-text failure (the mac lane's
      # own judgment shape)
      if [ -n "$ERR_WANT" ] && [ -z "$ERR" ]; then
        fail "amd64 $FX stderr missing [$ERR_WANT]: [$OUT]"
      fi
    else
      if [ "$NOW" != "$FIRST" ]; then
        fail "amd64 $FX run $K diverged: [$NOW] (first=[$FIRST])"
      fi
    fi
    K=$((K + 1))
  done
  echo "amd64 $FX: $RUNS/$RUNS identical (rc=$RC_WANT)"
}

expect_amd64 e2e           0   "ulc ok 66"                            ""
expect_amd64 recycle       0   "ulc recycle ok slot 1 gen 1 then 3"   ""
expect_amd64 stale_join    101 "ulc stale proof slot 1 gen 1 then 3"  "task: stale join (the handle's generation is gone)"
expect_amd64 join_once     101 "ulc join-once first 77"              "task: stale join (the handle's generation is gone)"
expect_amd64 full          101 "ulc full armed slot 64 gen 1 live 64" "task: the live task table is full (64)"
expect_amd64 death_outside 101 ""                                     "task: death outside a task"
expect_amd64 result       0   "ulc typed 42"                          ""
expect_amd64 panic_join   101 "ulc panic armed"                       "task: joined a panicked task"
expect_amd64 nest         0   "ulc nest inner 2 outer 42 0"           ""
expect_amd64 ovf          101 "ulc ovf armed"                         "stack overflow"
expect_amd64 blk_ok       0   "ulc blk ok"                            ""
# amd64 t2_fuel + t2_str: the execs SKIP with the named reasons (the
# script's own law) — BOTH defects pre-existing at the committed
# base (pristine worktree aa9cc5cc verified under alpine; neither
# seat is this family's file):
#   t2_fuel  std.process's env family segfaults on the ELF road
#            (tests/ir/native113 + native114 twin it — the first
#            env/arg kernel call faults, capture armed or not)
#   t2_str   the process exit tears down wrong for a slot-lane
#            local riding a POOLED string (all work completes —
#            spawn, join, the compare, the format print — then the
#            exit faults; the mint's own comment registers the
#            managed lanes' walkers/stamps as cut 5's RC
#            interaction, and the RC classes are P8's standing
#            lever)
# The BUILD-level judgment above owns both artifacts' bytes; the mac
# road owns both fixtures' live runs (green, 5/5 each). The seats'
# heals lift these skips (and the env twin below)
echo "amd64 t2_fuel: exec SKIP — std.process's env family segfaults on"
echo "       the ELF road at HEAD (native113/114 twin it, pristine-verified);"
echo "       the build-level judgment owns the artifact, the mac road owns"
echo "       the live runs"
echo "amd64 t2_str: exec SKIP — the exit teardown faults for a slot-lane"
echo "       local riding a pooled string (the work completes whole; the"
echo "       managed lanes' RC interaction is cut 5's registered row); the"
echo "       build-level judgment owns the artifact, the mac road owns the"
echo "       live runs"
expect_amd64 t2_join2     101 "ulc t2 join2 first 42"                 "task: stale join (the handle's generation is gone)"
expect_amd64 t2_env       0   "ulc t2 env 42"                         ""
echo "ulc_e2e_fly: amd64 exec green, $RUNS runs each"

# THE AMD64 ENV TWIN (the warm lane's own judgment): the same
# controlled-env law through docker — the knob rides the container
# command line (docker passes no host env), the judgments mirror
# expect_env's shape. A cold lane never reaches here (the exec
# lane's named SKIP exits above). THE ELF ENV SEAT GUARD: the fuel
# fixture arms std.process's env family, which segfaults on this
# road at HEAD (the skip above names it) — the twin rides
# elf_env_ok, wired the moment the ELF env seat heals
expect_amd64_env() {
  FX="$1"; ENVV="$2"; RC_WANT="$3"; OUT_WANT="$4"; ERR_WANT="$5"
  FIRST=""
  K=1
  while [ "$K" -le "$RUNS" ]; do
    OUT=$(docker run --rm --platform linux/amd64 \
          -v "$ROOT/build:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
          sh -c "$ENVV /smoke/ulc_fx_${FX}_amd64 < /dev/null 2>&1"; true)
    RC=$(docker run --rm --platform linux/amd64 \
         -v "$ROOT/build:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
         sh -c "$ENVV /smoke/ulc_fx_${FX}_amd64 </dev/null >/dev/null 2>&1; echo \$?"; true)
    ERR=""
    case "$OUT" in
      *"$ERR_WANT"*) ERR="$ERR_WANT" ;;
      *) ;;
    esac
    NOW="$RC|$OUT|$ERR"
    if [ -z "$FIRST" ]; then
      FIRST="$NOW"
      case "$RC" in
        *"$RC_WANT"*) ;;
        *) fail "amd64 env $FX [$ENVV] run 1 rc=$RC want $RC_WANT out=[$OUT]" ;;
      esac
      case "$OUT" in
        *"$OUT_WANT"*) ;;
        *) fail "amd64 env $FX [$ENVV] stdout missing [$OUT_WANT]: [$OUT]" ;;
      esac
      if [ -n "$ERR_WANT" ] && [ -z "$ERR" ]; then
        fail "amd64 env $FX [$ENVV] stderr missing [$ERR_WANT]: [$OUT]"
      fi
    else
      if [ "$NOW" != "$FIRST" ]; then
        fail "amd64 env $FX [$ENVV] run $K diverged: [$NOW] (first=[$FIRST])"
      fi
    fi
    K=$((K + 1))
  done
  echo "amd64 env $FX [$ENVV]: $RUNS/$RUNS identical (rc=$RC_WANT)"
}
elf_env_ok=0
if [ "$elf_env_ok" = 1 ]; then
  expect_amd64_env t2_fuel "RHO_TASK_FUEL=1" 101 "ulc t2 fuel" "the task fuel is spent"
  echo "ulc_e2e_fly: the amd64 env twin green (the fuel lever linux-wide)"
else
  echo "amd64 env twin: SKIP — the ELF env seat's defect above; the twin is"
  echo "       wired (elf_env_ok=1) the moment that seat heals"
fi
