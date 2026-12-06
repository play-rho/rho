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
         "t2_fuel", "t2_join2", "t2_env", "t2_str",
         "mb_e2e", "mb_timer", "mb_fuel", "mb_dead", "mb_recv_ok",
         "mb_wheel", "mb_dual", "sleep_main"]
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
# THE CUT-6 SLICE-1 LANES (the yielding seats' five): the mailbox
# E2E (the park-before-send wake pinned by the spawn order), the
# timer's FIFO law (three equal deadlines answer in the arm order
# after main's two immediate answers), the fuel parity (the unset
# run here; the trip seats ride the env section below), the
# deadlock panic (main parks on a mailbox nobody answers), and the
# walk's non-overreach mailbox half (a task body calling
# mailbox_recv builds and runs)
expect mb_e2e       0   "ulc mb e2e ok 60"                          ""
expect mb_timer     0   "ulc timer 9 8 1 2 3"                       ""
expect mb_fuel      0   "ulc mb fuel ok 16"                         ""
expect mb_dead      101 ""                                          "panic: the runner is deadlocked (no ready task, no armed timer)"
expect mb_recv_ok   0   "ulc mb recv ok 7"                          ""
# the wheel GROW (the ninth arm re-grows: cap doubles, the
# count rows copy whole) and the dual-T sizing (the two
# instantiations in one program, each block its own esz) — the
# first-flight fixes' own live rows
expect mb_wheel     0   "ulc wheel 1 2 3 4 5 6 7 8 9 10"            ""
expect mb_dual      0   "ulc mb dual ok 17"                         ""
# THE HEAL'S OWN FIXTURE (the registered residual a's corner): main's
# first anchor is a real sleep_ns, no spawn ever ran — the stand-up
# hoist's live proof on the mac road (rc 139 at pc 0 before the heal)
expect sleep_main   0   "sleep main ok"                             ""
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
# THE CUT-6 FUEL-PARITY LAWS (the mailbox park/wake burn exactly as
# task_yield — one budget unit per op, the named panic every trip):
# 1 trips at main's join yield (the t2 law's own seat), 2 trips at
# THE MAILBOX PARK (the recv entry checks run before any waiter
# registration), 3 parks the receiver first and trips at THE
# MAILBOX WAKE (the resume burn) — all three byte-stable, stdout
# empty, the join refusal tailing the panicked row's trip
expect_env mb_fuel "RHO_TASK_FUEL=1"   101 ""                     "task: the task fuel is spent"
expect_env mb_fuel "RHO_TASK_FUEL=2"   101 ""                     "task: the task fuel is spent"
expect_env mb_fuel "RHO_TASK_FUEL=3"   101 ""                     "task: the task fuel is spent"
# THE STAND-DOWN GATE (the tight-stack row-0 law's own live
# row): under the 1KiB floor every idle seat reads sp-tight, so
# mb_dead's park trips the deadlock through the STAND-DOWN's
# row-0 gate (main parked, nothing safe left to run) — the same
# named verdict the plain dlchk path answers at the default stack
expect_env mb_dead "RHO_TASK_STACK=1024" 101 ""                     "panic: the runner is deadlocked"
echo "ulc_e2e_fly: the env-judgment section green (the fuel trip live, the floor + the ovf stack pin, the mailbox park/wake parity)"

# ---- THE AMD64 LEG (cut 3's registered remainder) ----
# the amd64 streams sit after the mac streams; cut 6's slice 2 grew
# the amd64 section the same seven yielding-seat lanes (the ELF
# twins landed — the anchors lower on every runner road now), so the
# skip walk reads the whole twenty-two-name mac list and the parse
# list carries the twenty-two-fixture amd64 family (the exec is
# conditional below)
python3 -I - <<'PYEOF'
mac_names = ["e2e", "recycle", "stale_join", "join_once", "full", "death_outside", "result", "panic_join", "nest", "ovf", "blk_ok",
             "t2_fuel", "t2_join2", "t2_env", "t2_str",
             "mb_e2e", "mb_timer", "mb_fuel", "mb_dead", "mb_recv_ok",
         "mb_wheel", "mb_dual", "sleep_main"]
names = ["e2e", "recycle", "stale_join", "join_once", "full", "death_outside", "result", "panic_join", "nest", "ovf", "blk_ok",
         "t2_fuel", "t2_join2", "t2_env", "t2_str",
         "mb_e2e", "mb_timer", "mb_fuel", "mb_dead", "mb_recv_ok",
         "mb_wheel", "mb_dual", "sleep_main"]
lines = open("build/ulc_fx.bytes.txt").read().split()
pos = 0
for nm in mac_names:
    while lines[pos] != "begin":
        pos += 1
    pos = pos + 3 + int(lines[pos + 2])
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
    "mb_e2e": ["ulc mb e2e ", "task: the mailbox ring is full", "the task fuel is spent"],
    "mb_timer": ["ulc timer ", "the task fuel is spent"],
    "mb_fuel": ["ulc mb fuel ", "RHO_TASK_FUEL", "the task fuel is spent"],
    "mb_dead": ["the runner is deadlocked"],
    "mb_recv_ok": ["ulc mb recv "],
    "mb_wheel": ["ulc wheel "],
    "mb_dual": ["ulc mb dual "],
    "sleep_main": ["sleep main ok"],
}
import sys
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
# THE HEALED SEATS (cut 5's registered holes, lifted by the ELF
# pooltop law + the env scan's scrap zero laws): t2_fuel was the
# death-tail fold's pooltop guard load faulting on its first folded
# death (tests/ir/native113 + native114 twin it, rc 139 — the ELF
# roads mapped nothing at the kernel-header's cell 12), and t2_str
# was the same fault riding main's scope death of a pooled string
# local at exit (the "RC interaction" reading is retired — the load
# faulted before any walker ran). Both exec live here now,
# byte-stable, the fly's own law
expect_amd64 t2_fuel      0   "ulc t2 fuel ok"                          ""
expect_amd64 t2_str       0   "ulc t2 str typed str"                    ""
expect_amd64 t2_join2     101 "ulc t2 join2 first 42"                 "task: stale join (the handle's generation is gone)"
expect_amd64 t2_env       0   "ulc t2 env 42"                         ""
# THE CUT-6 SLICE-2 LANES (the yielding seats' seven through the
# SysV twins — the same answers the mac lane pins, the same named
# deadlock on the stderr stream)
expect_amd64 mb_e2e       0   "ulc mb e2e ok 60"                        ""
expect_amd64 mb_timer     0   "ulc timer 9 8 1 2 3"                     ""
expect_amd64 mb_fuel      0   "ulc mb fuel ok 16"                       ""
expect_amd64 mb_dead      101 ""                                       "panic: the runner is deadlocked"
expect_amd64 mb_recv_ok   0   "ulc mb recv ok 7"                        ""
expect_amd64 mb_wheel     0   "ulc wheel 1 2 3 4 5 6 7 8 9 10"          ""
expect_amd64 mb_dual      0   "ulc mb dual ok 17"                       ""
# THE HEAL'S OWN FIXTURE (the SysV stand-up twin's live proof)
expect_amd64 sleep_main   0   "sleep main ok"                           ""
echo "ulc_e2e_fly: amd64 exec green, $RUNS runs each"

# THE AMD64 ENV TWIN (the warm lane's own judgment): the same
# controlled-env law through docker — the knob rides the container
# command line (docker passes no host env), the judgments mirror
# expect_env's shape. A cold lane never reaches here (the exec
# lane's named SKIP exits above). THE ELF ENV SEAT HEALED: the
# scan's deafness was caller scraps riding the register high
# halves — the byte compare's two loads park ONE byte each in
# al/r11b while the match cmpq is full 64-bit, and the parse's
# digit load parks one byte in cl while its range cmpq is full
# 64-bit (the mac twin's W-register loads zero-extend in
# hardware) — the scan now zeroes all three once and the twin
# rides whole: the fuel trip, the STACK floor's green hold, the
# ovf stack pin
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
elf_env_ok=1
if [ "$elf_env_ok" = 1 ]; then
  expect_amd64_env t2_fuel "RHO_TASK_FUEL=1"   101 ""                 "the task fuel is spent"
  expect_amd64_env t2_fuel "RHO_TASK_STACK=1024" 0 "ulc t2 fuel ok"   ""
  expect_amd64_env ovf     "RHO_TASK_STACK=1024" 101 "ulc ovf armed" "stack overflow"
  # THE CUT-6 ENV ROWS RE-CHECKED ON AMD64 (the mac env section's
  # yielding-seat twins): the mailbox park/wake parity trips at 1/2/3
  # (the park entry, the wake resume, the join's own yield), and the
  # stand-down's row-0 gate answers the deadlock at the 1KiB floor
  expect_amd64_env mb_fuel "RHO_TASK_FUEL=1"   101 ""                 "the task fuel is spent"
  expect_amd64_env mb_fuel "RHO_TASK_FUEL=2"   101 ""                 "the task fuel is spent"
  expect_amd64_env mb_fuel "RHO_TASK_FUEL=3"   101 ""                 "the task fuel is spent"
  expect_amd64_env mb_dead "RHO_TASK_STACK=1024" 101 ""               "panic: the runner is deadlocked"
  echo "ulc_e2e_fly: the amd64 env twin green (the fuel lever linux-wide, the yielding seats' parity + the stand-down's gate)"
fi

# ---- THE LX LEG (cut 6 slice 2's standing-harness follow-up) ----
# the arm64-ELF streams sit last (begin <name>-lx); the heal
# follow-up wires the whole 23-fixture stream into the standing fly —
# the build bytes were hand-proven on the docker linux/arm64 lane
# before; now the parse block judges them at build level (ELF magic
# + EM_AARCH64 (183) + the pool texts) and the warm-lane exec flies
# them with the same oracles the mac and amd64 rows pin. The skip
# walk reads the mac list then the amd64 list (the parsers walk in
# the streams' own order)
python3 -I - <<'PYEOF'
mac_names = ["e2e", "recycle", "stale_join", "join_once", "full", "death_outside", "result", "panic_join", "nest", "ovf", "blk_ok",
             "t2_fuel", "t2_join2", "t2_env", "t2_str",
             "mb_e2e", "mb_timer", "mb_fuel", "mb_dead", "mb_recv_ok",
         "mb_wheel", "mb_dual", "sleep_main"]
amd_names = ["e2e", "recycle", "stale_join", "join_once", "full", "death_outside", "result", "panic_join", "nest", "ovf", "blk_ok",
             "t2_fuel", "t2_join2", "t2_env", "t2_str",
             "mb_e2e", "mb_timer", "mb_fuel", "mb_dead", "mb_recv_ok",
             "mb_wheel", "mb_dual", "sleep_main"]
lx_names = ["e2e", "recycle", "stale_join", "join_once", "full", "death_outside", "result", "panic_join", "nest", "ovf", "blk_ok",
            "t2_fuel", "t2_join2", "t2_env", "t2_str",
            "mb_e2e", "mb_timer", "mb_fuel", "mb_dead", "mb_recv_ok",
            "mb_wheel", "mb_dual", "sleep_main"]
lines = open("build/ulc_fx.bytes.txt").read().split()
pos = 0
for nm in mac_names:
    while lines[pos] != "begin":
        pos += 1
    pos = pos + 3 + int(lines[pos + 2])
for nm in amd_names:
    while lines[pos] != "begin":
        pos += 1
    pos = pos + 3 + int(lines[pos + 2])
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
    "mb_e2e": ["ulc mb e2e ", "task: the mailbox ring is full", "the task fuel is spent"],
    "mb_timer": ["ulc timer ", "the task fuel is spent"],
    "mb_fuel": ["ulc mb fuel ", "RHO_TASK_FUEL", "the task fuel is spent"],
    "mb_dead": ["the runner is deadlocked"],
    "mb_recv_ok": ["ulc mb recv "],
    "mb_wheel": ["ulc wheel "],
    "mb_dual": ["ulc mb dual "],
    "sleep_main": ["sleep main ok"],
}
import sys
for nm in lx_names:
    while pos < len(lines) and lines[pos] != "begin":
        pos += 1
    if pos >= len(lines) or lines[pos + 1] != nm + "-lx":
        print("stream order broke at " + nm + "-lx")
        sys.exit(1)
    n = int(lines[pos + 2])
    bs = bytes(int(x) for x in lines[pos + 3:pos + 3 + n])
    assert len(bs) == n, "short stream " + nm
    if bs[0:4] != b"\x7fELF":
        print(nm + "-lx: no ELF magic")
        sys.exit(1)
    if bs[18] != 183 or bs[19] != 0:
        print(nm + "-lx: not EM_AARCH64")
        sys.exit(1)
    for want in texts[nm]:
        if want.encode() not in bs:
            print(nm + "-lx: missing pool text [" + want + "]")
            sys.exit(1)
    open(f"build/ulc_fx_{nm}_lx", "wb").write(bs)
    pos = pos + 3 + n
print("lx artifacts: " + ", ".join(lx_names) + " (ELF, EM_AARCH64, pool texts pinned)")
PYEOF
[ $? -eq 0 ] || fail "the lx artifact assembly or pool-text judgement failed"
chmod +x build/ulc_fx_*_lx 2>/dev/null
echo "ulc_e2e_fly: lx artifacts built and build-judged (ELF + EM_AARCH64 + pool texts)"

# THE LX EXEC LANE: the same warm-lane law (docker up + the alpine
# image; the arm64 road rides the same image under --platform
# linux/arm64). A cold lane SKIPs loudly after the build judgment —
# the standing tier-2 law
lx_lane=1
command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1 \
  && docker image inspect docker.m.daocloud.io/library/alpine:3.20 >/dev/null 2>&1 || lx_lane=0
if [ "$lx_lane" = 0 ]; then
  echo "lx: the artifacts are built and build-judged; the exec SKIPs —"
  echo "    no warm docker lane on this host; the exec rides the tier-2"
  echo "    docker smoke's standing law"
  exit 0
fi

expect_lx() {
  FX="$1"; RC_WANT="$2"; OUT_WANT="$3"; ERR_WANT="$4"
  FIRST=""
  K=1
  while [ "$K" -le "$RUNS" ]; do
    OUT=$(docker run --rm --platform linux/arm64 \
          -v "$ROOT/build:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
          sh -c "/smoke/ulc_fx_${FX}_lx < /dev/null 2>&1"; true)
    RC=$(docker run --rm --platform linux/arm64 \
         -v "$ROOT/build:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
         sh -c "/smoke/ulc_fx_${FX}_lx </dev/null >/dev/null 2>&1; echo \$?"; true)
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
        *) fail "lx $FX run 1 rc=$RC want $RC_WANT out=[$OUT]" ;;
      esac
      case "$OUT" in
        *"$OUT_WANT"*) ;;
        *) fail "lx $FX stdout missing [$OUT_WANT]: [$OUT]" ;;
      esac
      # the named refusal text rides the merged stream (2>&1); ERR
      # holds the needle iff OUT carried it — the amd64 judge's own
      # shape
      if [ -n "$ERR_WANT" ] && [ -z "$ERR" ]; then
        fail "lx $FX stderr missing [$ERR_WANT]: [$OUT]"
      fi
    else
      if [ "$NOW" != "$FIRST" ]; then
        fail "lx $FX run $K diverged: [$NOW] (first=[$FIRST])"
      fi
    fi
    K=$((K + 1))
  done
  echo "lx $FX: $RUNS/$RUNS identical (rc=$RC_WANT)"
}

expect_lx e2e           0   "ulc ok 66"                            ""
expect_lx recycle       0   "ulc recycle ok slot 1 gen 1 then 3"   ""
expect_lx stale_join    101 "ulc stale proof slot 1 gen 1 then 3"  "task: stale join (the handle's generation is gone)"
expect_lx join_once     101 "ulc join-once first 77"              "task: stale join (the handle's generation is gone)"
expect_lx full          101 "ulc full armed slot 64 gen 1 live 64" "task: the live task table is full (64)"
expect_lx death_outside 101 ""                                    "task: death outside a task"
expect_lx result        0   "ulc typed 42"                         ""
expect_lx panic_join    101 "ulc panic armed"                     "task: joined a panicked task"
expect_lx nest          0   "ulc nest inner 2 outer 42 0"          ""
expect_lx ovf           101 "ulc ovf armed"                       "stack overflow"
expect_lx blk_ok        0   "ulc blk ok"                           ""
expect_lx t2_fuel       0   "ulc t2 fuel ok"                       ""
expect_lx t2_str        0   "ulc t2 str typed str"                 ""
expect_lx t2_join2      101 "ulc t2 join2 first 42"               "task: stale join (the handle's generation is gone)"
expect_lx t2_env        0   "ulc t2 env 42"                        ""
expect_lx mb_e2e        0   "ulc mb e2e ok 60"                     ""
expect_lx mb_timer      0   "ulc timer 9 8 1 2 3"                  ""
expect_lx mb_fuel       0   "ulc mb fuel ok 16"                    ""
expect_lx mb_dead       101 ""                                    "panic: the runner is deadlocked"
expect_lx mb_recv_ok    0   "ulc mb recv ok 7"                     ""
expect_lx mb_wheel      0   "ulc wheel 1 2 3 4 5 6 7 8 9 10"       ""
expect_lx mb_dual       0   "ulc mb dual ok 17"                    ""
expect_lx sleep_main    0   "sleep main ok"                        ""
echo "ulc_e2e_fly: lx exec green, $RUNS runs each"
