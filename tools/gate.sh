#!/bin/sh
# gate.sh — boot's full gate (B9.3): every leg time-capped, any
# red leg fails the gate. Boot is done when this is green and the
# conformance map has no empty rows (spec §11).
#
#   legs: 1 pure-source rebuild + selftest (the trust root, spec §7)
#         2 the suites + corpus through the test verb (145/145)
#         2b the self compiler's white-box blocks (RUNS them; H1.1+)
#         3 determinism: the pinned seed canary, byte-compared
#         4 fmt fixpoint over every parseable tree fixture
#         5 wasm-validate over every emitted binary (external leg)
#         6 wasmtime run of the corpus, stdout+exit vs goldens
#         6b std.io cross-runtime: rho run vs wasmtime --dir .
#         7 the §11 conformance map, no empty rows
#         8 dump determinism (tokens + types, twice each)
#         9 the self-test port map (count drift refusal)
#        10 self lexer --dump-tokens byte-parity vs boot (H1.2)
#        11 self parser --dump-ast byte-parity vs boot (H1.3)
#        12 truncation fuzz: corpus truncations stay defined through
#           boot run AND the self parser (defect 23's sweep)
#        13 self checker --dump-types byte-parity vs boot (H1.7)
set -u

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

fail() { echo "GATE FAIL: $*"; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }
leg() { printf '== gate %s: %s\n' "$1" "$2"; }

# session 60: THE FUEL LAW, RAISED TO THE TOP — the export lived
# at leg 2e (fmt), but leg 2b's batteries grew past boot's default
# 2^32 interpreter budget too (battery_native's 114th row, the
# pair-cell surface's build pin — native74's 113 rode the razor's
# edge); every interpreted leg rides the widened budget (the
# smoke's own accommodation law, native_smoke.sh's RHO_FUEL)
export RHO_FUEL=68719476736

# ---- 1: pure-source rebuild + selftest -----------------------------------------------
leg 1 "rebuild + selftest"
# the ship-file litter sweep rides BETWEEN run families only
# (ships_sweep.sh's own law: the wave's absent record is a loud
# refusal, so never sweep mid-flight — the gate's start is
# between-families by construction)
./tools/ships_sweep.sh -q
cap 600 make clean >/dev/null || fail "clean"
cap 600 make >/dev/null || fail "build"
cap 600 ./build/rho --selftest > /tmp/gate-selftest.log 2>&1 \
    || { tail -3 /tmp/gate-selftest.log; fail "selftest"; }
grep -q "0 failed" /tmp/gate-selftest.log || fail "selftest summary"

# ---- 2: the suites + corpus ----------------------------------------------------------
leg 2 "rho test tests"
cap 600 ./build/rho test tests > /tmp/gate-tests.log 2>&1 \
    || { tail -3 /tmp/gate-tests.log; fail "rho test tests"; }
# the count is discovered from the report's own last line (the
# production-plan §9 edit: a hardcoded total forced a gate edit
# per added suite file) — N/M with N == M > 0
last=$(tail -1 /tmp/gate-tests.log)
n=$(printf '%s\n' "$last" | sed -n 's/^\([0-9][0-9]*\)\/\([0-9][0-9]*\) passed$/\1/p')
m=$(printf '%s\n' "$last" | sed -n 's/^\([0-9][0-9]*\)\/\([0-9][0-9]*\) passed$/\2/p')
[ -n "$n" ] && [ "$n" = "$m" ] && [ "$n" -gt 0 ] \
    || fail "expected all suites green, got: $last"

# ---- 2b: the self compiler's white-box blocks (H1.1+) ---------------------------------
# the ported battery lives in the facade; legs 4/5 only COMPILE the
# libs — this leg is the one that RUNS them (eleven files now:
# ten batteries + kernel_battery; selfrun alone is 235s unloaded)
# build/ck is the interpreted battery's own harness dependency:
# the battery's store rows WRITE build/ck (the interpreted io
# seat can, but the interpreted mkdir cannot CREATE a directory
# — refusal-by-value off the native seats), so the gate is the
# harness the battery's comment named ("the harness made it"),
# structurally now: leg 1's make clean takes build/ck (it keeps
# build/inc by name), and without this mkdir the ckcache battery
# dies at its first wipe row — a standing red from C-2b to the
# store-directory law (found session 104, proven by running the
# battery on a clean tree)
mkdir -p build/ck
leg "2b" "self white-box blocks"
# the battery files are INDEPENDENT processes (no shared
# state; the selfcli.txt collision is a rho-self-only law).
# They run in WAVES OF FOUR, each capped, each reporting into
# its own log: a full parallel fan (11 files on the 12-core
# dev host) trips memory pressure — each interpreted battery
# holds GiB-scale pools — and the 550s cap truncates the slow
# files mid-run (measured live, session 58: battery_front died
# at 38/46 with zero FAILs). kernel_battery.rho joins the set
# explicitly — the `battery_*` glob never matched it (the same
# session's find: the kernel white-box pins rode sessions'
# manual runs alone)
KBAT="libs/compiler/battery_*.rho libs/compiler/kernel_battery.rho"
# session 181: THE SELFRUN SOLO LAW — battery_selfrun_floor holds
# the heaviest interpreted pools of the set (it drives the self
# compiler's own floor tests) and its wave margin died TWICE at
# the same block under 4-way parallel load (45/45 green alone,
# zero FAILs — the session-58 class again, the margin thinner
# after the tree's module count grew); it flies its own wave
{
    tot=0; pass=0
    HEAVY="libs/compiler/battery_selfrun_floor.rho"
    REST=""
    for bf in $KBAT; do
        [ "$bf" = "$HEAVY" ] && continue
        REST="$REST $bf"
    done
    # the heavy file flies FIRST (the machine is freshest at the
    # leg's start — the weak-block tail's memory spike survived
    # every fresh-machine solo and died under post-wave pressure
    # three times; first-is-the-only-clean-slot)
    set -- $HEAVY $REST
    while [ $# -gt 0 ]; do
        wave=""
        n=0
        # the heavy file flies SOLO with a LONGER LEASH — its
        # weak-block tail holds a memory spike that dies under
        # post-wave pressure (three gate flights, the same block,
        # zero FAILs; every fresh-machine solo green) and crawls
        # past the shared 550s cap besides
        if [ "$1" = "$HEAVY" ]; then
            maxn=1
            hcap=1000
        else
            maxn=4
            hcap=550
        fi
        for bf in "$@"; do
            [ $n -eq $maxn ] && break
            [ "$bf" = "$HEAVY" ] && [ $maxn -gt 1 ] && break
            cap $hcap ./build/rho test "$bf" \
                > "/tmp/gate-2b-$(basename "$bf").log" 2>&1 &
            wave="$wave $!"
            shift
            n=$((n + 1))
        done
        for pid in $wave; do
            wait "$pid" || { for f in $KBAT; do
                [ -s "/tmp/gate-2b-$(basename "$f").log" ] \
                    && tail -3 "/tmp/gate-2b-$(basename "$f").log"
              done; fail "rho test libs/compiler (a wave file went red)"; }
        done
    done
    for bf in $KBAT; do
        last=$(tail -1 "/tmp/gate-2b-$(basename "$bf").log")
        n=$(printf '%s\n' "$last" | sed -n 's/^\([0-9][0-9]*\)\/\([0-9][0-9]*\) passed$/\1/p')
        m=$(printf '%s\n' "$last" | sed -n 's/^\([0-9][0-9]*\)\/\([0-9][0-9]*\) passed$/\2/p')
        [ -n "$n" ] && [ "$n" = "$m" ] || { tail -3 "/tmp/gate-2b-$(basename "$bf").log"; fail "battery $bf: $last"; }
        tot=$((tot + m)); pass=$((pass + n))
    done
    [ "$pass" = "$tot" ] && [ "$pass" -gt 0 ] || fail "2b count drift"
    echo "self blocks: $pass/$tot passed (waves of four)"
}

# ---- 2c: self-built modules validate (the kernel-template law) --------------------------
# the self kernel's hand-written templates had four standing
# wasm-validate quirks (bn_shl's void-if, bn_mul10's i64 cond, the
# print_f64/sprint_f64 shift operands) — fixed with H1.20 slice 5;
# this leg pins every self-built module against the external
# validator (the self interpreter is lenient by design). W.0.2.3j
# added the v128 row: the lane_k defect (v128 locals seated i32)
# sailed through the lenient interpreter and only the external
# validator caught it
leg "2c" "wasm-validate over self-built modules"
cat > libs/compiler/zz_gate.rho <<'DRV'
use driver;
use std.io;
const path: string = "";
fn main() -> i32 {
  match driver.build_wasm(path) {
    Result.Err(e) => { printf("build err: {}\n", e); return 1; },
    Result.Ok(b) => {
      match io.write_file("/tmp/gate-self.wasm", str_from_bytes(b, len(b) as i32)) {
        Result.Ok(_) => { return 0; },
        Result.Err(e2) => { printf("io err: {}\n", e2); return 1; },
      }
    },
  }
  return 0;
}
DRV
for gm in tests/ir/eqengine.rho tests/lang/v128_test.rho; do
    cap 120 ./build/rho run libs/compiler/zz_gate.rho --set path="$gm" \
        > /tmp/gate-selfdump.log 2>&1 \
        || { cat /tmp/gate-selfdump.log; rm -f libs/compiler/zz_gate.rho; fail "self module dump: $gm"; }
    if command -v wasm-validate >/dev/null 2>&1; then
        wasm-validate /tmp/gate-self.wasm || { rm -f libs/compiler/zz_gate.rho; fail "self-built module does not validate: $gm"; }
    else
        echo "  (wasm-validate absent — skipped)"
    fi
done
rm -f libs/compiler/zz_gate.rho

# ---- 2r: every test program's BOOT-BUILT module validates (session 154) -----------------
# The suite runs test modules through boot's own interpreter, which is
# lenient by design (it executes what it decodes). Three fixtures were
# shipping INVALID modules that the interpreter ran green and wasmtime
# refused outright: a `()` value rode one lane in a slot walk, so its
# store popped a lane the value never pushed ("values remaining on
# stack at end of block"). The self road emits these fine — the defect
# was boot's alone, and nothing on the boot road ever validated an
# artifact. Every tests/*/*.rho build is validated here: ~5 s for the
# whole tree, and it is the only leg that looks at what a USER builds.
leg "2r" "wasm-validate over every boot-built test artifact"
if command -v wasm-validate >/dev/null 2>&1; then
    vbad=""
    vn=0
    for vt in $(ls tests/*/*.rho); do
        vn=$((vn + 1))
        cap 60 ./build/rho build "$vt" -o /tmp/gate-v.wasm >/dev/null 2>&1 || continue
        wasm-validate /tmp/gate-v.wasm >/dev/null 2>&1 \
            || vbad="$vbad $vt"
    done
    if [ -n "$vbad" ]; then
        for vt in $vbad; do echo "  INVALID module: $vt"; done
        fail "boot emitted an invalid module ($vn artifacts scanned)"
    fi
    say "  $vn artifacts validate"
else
    echo "  (wasm-validate absent — skipped)"
fi

# ---- 2i: the split-frame E2E (session 92) ----------------------------------------------
# native96 is the 34KB-frame fixture (4284 slots past the old
# STR/LDR imm12 ceiling; the far seat through x28 is the law that
# lifted it). The interpreted battery cannot carry the row — one
# build of the 8.6k-line fixture runs minutes under rho run — but
# the self MODULE on the wasmtime road does each build in seconds,
# and the module IS the self compiler with the edited isel: the
# lane pins the law at the very seat it changed. The sandbox form
# (own cwd copy + own request file) sidesteps the selfcli lock by
# construction — nothing near build/selfcli.txt is touched
leg "2i" "split-frame E2E: the self module builds the 34KB-frame fixture (native96)"
FST=$(mktemp -d /tmp/gate-farseat.XXXXXX) || fail "mktemp farseat"
mkdir -p "$FST/build" "$FST/tests/ir"
cp -r std "$FST"/ || { rm -rf "$FST"; fail "farseat std copy"; }
cp tests/ir/native96.rho "$FST/tests/ir/" || { rm -rf "$FST"; fail "farseat fixture copy"; }
cap 90 ./build/rho build libs/compiler/zz_selfcli.rho -g -o "$FST/mod.wasm" \
    || { rm -rf "$FST"; fail "farseat module build"; }
for tgt in native-mac-arm64 native-amd64 native-arm64; do
    printf 'build\ntests/ir/native96.rho\nTARGET:%s\n' "$tgt" > "$FST/build/selfcli.txt"
    ( cd "$FST" && cap 300 wasmtime run --dir . mod.wasm >/dev/null 2>&1 ) \
        || { rm -rf "$FST"; fail "farseat build: $tgt"; }
    [ -s "$FST/tests/ir/native96.${tgt#native-}" ] \
        || { rm -rf "$FST"; fail "farseat artifact missing: $tgt"; }
done
printf 'build\ntests/ir/native96.rho\n' > "$FST/build/selfcli.txt"
( cd "$FST" && cap 300 wasmtime run --dir . mod.wasm >/dev/null 2>&1 ) \
    || { rm -rf "$FST"; fail "farseat build: wasm"; }
[ -s "$FST/tests/ir/native96.wasm" ] \
    || { rm -rf "$FST"; fail "farseat wasm artifact missing"; }
if command -v wasm-validate >/dev/null 2>&1; then
    wasm-validate "$FST/tests/ir/native96.wasm" \
        || { rm -rf "$FST"; fail "farseat wasm artifact does not validate"; }
fi
# the mac artifact carries the far seat in mass: every far access
# materializes x28 = sp+off, and the ADD word (8b3c63fc, the
# extended form whose shifted twin silently read XZR) is the
# class mark (the arc's own exec flight measured 3310)
python3 -c "
import struct
d = open('$FST/tests/ir/native96.mac-arm64', 'rb').read()
n = d.count(struct.pack('<I', 0x8b3c63fc))
assert n > 100, 'far seat missing: %d' % n
print('  far-seat adds in the mac artifact:', n)
" || { rm -rf "$FST"; fail "farseat far-seat scan"; }
rm -rf "$FST"

# ---- 2j: the landing + slot far seat E2E (session 136) ----------------------------------
# native97 is the 34KB-frame fixture with spilled args on BOTH
# sides of the window: monster17 takes 17 GPR params (9 past
# x0..x7 — the CALLEE's landing reads) and monster_caller keeps a
# monster crowd live, derives 17 args LAST (the frame's top slots
# — the CALLER's S-compensated slot reads), both past the LDR
# imm12 reach and seated through the x28 register-offset loads
# (found by the child re-flight's onion, one refusal per side;
# RED = the old isel's two 'past the imm12 reach' refusals). The
# mac leg EXECS the artifact: the correctness proof — a wrong far
# read lands wrong args and the oracle line drifts (the wasm
# road's own output, byte-compared)
leg "2j" "landing + slot far seat E2E: the 17-param monster-frame fixture (native97)"
FST=$(mktemp -d /tmp/gate-landseat.XXXXXX) || fail "mktemp landseat"
mkdir -p "$FST/build" "$FST/tests/ir"
cp -r std "$FST"/ || { rm -rf "$FST"; fail "landseat std copy"; }
cp tests/ir/native97.rho "$FST/tests/ir/" || { rm -rf "$FST"; fail "landseat fixture copy"; }
cap 90 ./build/rho build libs/compiler/zz_selfcli.rho -g -o "$FST/mod.wasm" \
    || { rm -rf "$FST"; fail "landseat module build"; }
for tgt in native-mac-arm64 native-amd64 native-arm64; do
    printf 'build\ntests/ir/native97.rho\nTARGET:%s\n' "$tgt" > "$FST/build/selfcli.txt"
    ( cd "$FST" && cap 300 wasmtime run --dir . mod.wasm >/dev/null 2>&1 ) \
        || { rm -rf "$FST"; fail "landseat build: $tgt"; }
    [ -s "$FST/tests/ir/native97.${tgt#native-}" ] \
        || { rm -rf "$FST"; fail "landseat artifact missing: $tgt"; }
done
printf 'build\ntests/ir/native97.rho\n' > "$FST/build/selfcli.txt"
( cd "$FST" && cap 300 wasmtime run --dir . mod.wasm >/dev/null 2>&1 ) \
    || { rm -rf "$FST"; fail "landseat build: wasm"; }
[ -s "$FST/tests/ir/native97.wasm" ] \
    || { rm -rf "$FST"; fail "landseat wasm artifact missing"; }
# the oracle: the wasm road's own output
oracle=$( cd "$FST" && cap 60 wasmtime run tests/ir/native97.wasm 2>/dev/null )
[ "$oracle" = "landing r=1270799" ] \
    || { rm -rf "$FST"; fail "landseat oracle drift: '$oracle'"; }
# the mac artifact carries both far seats in mass: the callee's
# landing reads and the caller's slot reads (ldr x11,[sp,x28],
# the word pinned against the system assembler — 9 spilled params
# each side at minimum), then EXECS to the oracle line — the
# correctness proof end to end
python3 -c "
import struct
d = open('$FST/tests/ir/native97.mac-arm64', 'rb').read()
n = d.count(struct.pack('<I', 0xF87C6BEB))
assert n >= 18, 'far seats missing: %d' % n
print('  landing far-seat reads in the mac artifact:', n)
" || { rm -rf "$FST"; fail "landseat far-seat scan"; }
chmod +x "$FST/tests/ir/native97.mac-arm64"
got=$( cap 30 "$FST/tests/ir/native97.mac-arm64" 2>/dev/null )
[ "$got" = "$oracle" ] \
    || { rm -rf "$FST"; fail "landseat exec drift: '$got' != '$oracle'"; }
rm -rf "$FST"

# ---- 2k: the env shim-parity E2E (session 136) -----------------------------------------
# native105 is the env family's fixture: std.process's args/
# environ answer EMPTY on every seatless road (the interpreter's
# own deterministic shim — the native roads' law now too; the
# extern bodies never lower native-side. RED = the old isel's
# 'call to ext:…environ_sizes_get… is outside the module'). The
# wasm road keeps the real externs (host-dependent run, pinned
# nowhere); the mac artifact EXECS deterministically under the
# shim: 'args 0 environ 0'
leg "2k" "env shim-parity E2E: the args/environ family on the native roads (native105)"
FST=$(mktemp -d /tmp/gate-envshim.XXXXXX) || fail "mktemp envshim"
mkdir -p "$FST/build" "$FST/tests/ir"
cp -r std "$FST"/ || { rm -rf "$FST"; fail "envshim std copy"; }
cp tests/ir/native105.rho "$FST/tests/ir/" || { rm -rf "$FST"; fail "envshim fixture copy"; }
cap 90 ./build/rho build libs/compiler/zz_selfcli.rho -g -o "$FST/mod.wasm" \
    || { rm -rf "$FST"; fail "envshim module build"; }
for tgt in native-mac-arm64 native-amd64 native-arm64; do
    printf 'build\ntests/ir/native105.rho\nTARGET:%s\n' "$tgt" > "$FST/build/selfcli.txt"
    ( cd "$FST" && cap 300 wasmtime run --dir . mod.wasm >/dev/null 2>&1 ) \
        || { rm -rf "$FST"; fail "envshim build: $tgt"; }
    [ -s "$FST/tests/ir/native105.${tgt#native-}" ] \
        || { rm -rf "$FST"; fail "envshim artifact missing: $tgt"; }
done
chmod +x "$FST/tests/ir/native105.mac-arm64"
# THE NATIVE ENV SEAT (2026-11-09) + THE ARGS TWIN (session 140's
# correction): mac answers the REAL env and the REAL argv — env -i
# prints the environ half empty (the parity law's own half: the
# real seat's empty ENV answer == the shim's line) while argv
# keeps the platform convention WHOLE (WASI's own shape, the
# wasm road's probe, native114's n=4/n=1 rows): argv[0] is the
# program's path, so 'args 1 environ 0'
got=$( cap 30 env -i "$FST/tests/ir/native105.mac-arm64" 2>/dev/null )
[ "$got" = "args 1 environ 0" ] \
    || { rm -rf "$FST"; fail "envshim exec drift: '$got'"; }
rm -rf "$FST"

# ---- 2p: the native env seat E2E (the RHO_FUEL lever's lane) ----------------------------
# native113 is THE NATIVE ENV SEAT's fixture: the entry stub
# captures envp at LC_MAIN (x19 across the mmap, stored into the
# guard-band cell [x27+0x7EFFFF8]) and the k.env_sizes/k.env_get
# leaves walk it — std.process.environ answers the REAL process
# environment on the mac road. Two deterministic execs: 'env -i'
# prints the shim-parity line ('n=0 fuel=none'), and
# 'env -i RHO_FUEL=68719476736' prints 'n=1 fuel=68719476736' —
# the exact lane the runner's case_fuel_of reads (the operator's
# fuel lever, live on the native child road). The wasm road's
# RUN is host-dependent and pinned nowhere; the ELF roads keep
# the empty shim (build-only here)
leg "2p" "native env seat E2E: environ answers the real process (native113)"
FST=$(mktemp -d /tmp/gate-envseat.XXXXXX) || fail "mktemp envseat"
mkdir -p "$FST/build" "$FST/tests/ir"
cp -r std "$FST"/ || { rm -rf "$FST"; fail "envseat std copy"; }
cp tests/ir/native113.rho "$FST/tests/ir/" || { rm -rf "$FST"; fail "envseat fixture copy"; }
cap 90 ./build/rho build libs/compiler/zz_selfcli.rho -g -o "$FST/mod.wasm" \
    || { rm -rf "$FST"; fail "envseat module build"; }
for tgt in native-mac-arm64 native-amd64 native-arm64; do
    printf 'build\ntests/ir/native113.rho\nTARGET:%s\n' "$tgt" > "$FST/build/selfcli.txt"
    ( cd "$FST" && cap 300 wasmtime run --dir . mod.wasm >/dev/null 2>&1 ) \
        || { rm -rf "$FST"; fail "envseat build: $tgt"; }
    [ -s "$FST/tests/ir/native113.${tgt#native-}" ] \
        || { rm -rf "$FST"; fail "envseat artifact missing: $tgt"; }
done
chmod +x "$FST/tests/ir/native113.mac-arm64"
got=$( cap 30 env -i "$FST/tests/ir/native113.mac-arm64" 2>/dev/null )
[ "$got" = "n=0 fuel=none" ] \
    || { rm -rf "$FST"; fail "envseat empty-env drift: '$got'"; }
got2=$( cap 30 env -i RHO_FUEL=68719476736 "$FST/tests/ir/native113.mac-arm64" 2>/dev/null )
[ "$got2" = "n=1 fuel=68719476736" ] \
    || { rm -rf "$FST"; fail "envseat fuel drift: '$got2'"; }
# the edge probe: a 4KiB value beside an empty one — the sizes'
# byte sum and the get loop's copy cross page-shaped buffers
LV=$( printf 'x%.0s' $(seq 1 4096) )
got3=$( cap 30 env -i "LONG=$LV" "EMPTY=" RHO_FUEL=7 "$FST/tests/ir/native113.mac-arm64" 2>/dev/null )
[ "$got3" = "n=3 fuel=7" ] \
    || { rm -rf "$FST"; fail "envseat edge drift: '$got3'"; }
# THE ELF TWINS' LIVE SEAT (the head's own capture — the _start
# stack block walked into the bss cells): the same env -i pair
# under docker; a missing docker or image is a SKIP (2l's own law)
if command -v docker >/dev/null 2>&1 \
   && docker image inspect docker.m.daocloud.io/library/alpine:3.20 >/dev/null 2>&1; then
    chmod +x "$FST/tests/ir/native113.arm64" "$FST/tests/ir/native113.amd64"
    for pair in linux/arm64:arm64 linux/amd64:amd64; do
        plat=${pair%%:*}
        isa=${pair##*:}
        got4=$( cap 55 docker run --rm --platform "$plat" -v "$FST:/probe" \
                docker.m.daocloud.io/library/alpine:3.20 \
                sh -c "env -i /probe/tests/ir/native113.$isa" 2>/dev/null )
        [ "$got4" = "n=0 fuel=none" ] \
            || { rm -rf "$FST"; fail "envseat ELF empty drift ($isa): '$got4'"; }
        got5=$( cap 55 docker run --rm --platform "$plat" -v "$FST:/probe" \
                docker.m.daocloud.io/library/alpine:3.20 \
                sh -c "env -i RHO_FUEL=68719476736 /probe/tests/ir/native113.$isa" 2>/dev/null )
        [ "$got5" = "n=1 fuel=68719476736" ] \
            || { rm -rf "$FST"; fail "envseat ELF fuel drift ($isa): '$got5'"; }
    done
    echo "  the ELF twins answer the env oracles under docker (the fuel lever linux-wide)"
else
    echo "  (docker unavailable — the ELF env rows SKIP, 2l's own law)"
fi
rm -rf "$FST"

# ---- 2q: the args seat E2E (the argv twin riding the env capture) ----------------------
# native114 is the args family's fixture: the same stub capture
# parks argv at [x27+0x7EFFFF0] (x20 across the mmap — x18 is
# darwin-reserved), and k.arg_sizes/k.arg_get walk the same
# NULL-terminated array shape. './prog a b c' answers 'n=4
# last=c' (argv[0] + three args, the last arg the
# path-independent witness); bare './prog' answers 'n=1' (the
# argv[0] row — the program's own name, shape-pinned by suffix).
# The interpreter line is 'n=0 last=none' (the shim); the wasm
# road's RUN is host-dependent and pinned nowhere
leg "2q" "args seat E2E: argv answers the real process (native114)"
FST=$(mktemp -d /tmp/gate-argsseat.XXXXXX) || fail "mktemp argsseat"
mkdir -p "$FST/build" "$FST/tests/ir"
cp -r std "$FST"/ || { rm -rf "$FST"; fail "argsseat std copy"; }
cp tests/ir/native114.rho "$FST/tests/ir/" || { rm -rf "$FST"; fail "argsseat fixture copy"; }
cap 90 ./build/rho build libs/compiler/zz_selfcli.rho -g -o "$FST/mod.wasm" \
    || { rm -rf "$FST"; fail "argsseat module build"; }
for tgt in native-mac-arm64 native-amd64 native-arm64; do
    printf 'build\ntests/ir/native114.rho\nTARGET:%s\n' "$tgt" > "$FST/build/selfcli.txt"
    ( cd "$FST" && cap 300 wasmtime run --dir . mod.wasm >/dev/null 2>&1 ) \
        || { rm -rf "$FST"; fail "argsseat build: $tgt"; }
    [ -s "$FST/tests/ir/native114.${tgt#native-}" ] \
        || { rm -rf "$FST"; fail "argsseat artifact missing: $tgt"; }
done
chmod +x "$FST/tests/ir/native114.mac-arm64"
got=$( cap 30 "$FST/tests/ir/native114.mac-arm64" a b c 2>/dev/null )
[ "$got" = "n=4 last=c" ] \
    || { rm -rf "$FST"; fail "argsseat argv drift: '$got'"; }
got2=$( cap 30 "$FST/tests/ir/native114.mac-arm64" 2>/dev/null )
case "$got2" in
    n=1\ last=*mac-arm64) ;;
    *) { rm -rf "$FST"; fail "argsseat argv0 drift: '$got2'"; } ;;
esac
# THE ELF TWINS' LIVE SEAT: './prog a b c' answers the same
# 'n=4 last=c' under docker (the head's stack-block capture)
if command -v docker >/dev/null 2>&1 \
   && docker image inspect docker.m.daocloud.io/library/alpine:3.20 >/dev/null 2>&1; then
    chmod +x "$FST/tests/ir/native114.arm64" "$FST/tests/ir/native114.amd64"
    for pair in linux/arm64:arm64 linux/amd64:amd64; do
        plat=${pair%%:*}
        isa=${pair##*:}
        got3=$( cap 55 docker run --rm --platform "$plat" -v "$FST:/probe" \
                docker.m.daocloud.io/library/alpine:3.20 \
                sh -c "/probe/tests/ir/native114.$isa a b c" 2>/dev/null )
        [ "$got3" = "n=4 last=c" ] \
            || { rm -rf "$FST"; fail "argsseat ELF drift ($isa): '$got3'"; }
    done
    echo "  the ELF twins answer the argv oracle under docker"
else
    echo "  (docker unavailable — the ELF argv rows SKIP, 2l's own law)"
fi
rm -rf "$FST"

# ---- 2l: the native readdir seat E2E (session 136) ---------------------------------------
# native106 is the readdir family's fixture: std.fs's read_dir
# on the mac native road through k.open_dir + k.getdents
# (getdents64 + THE DIRENT TRANSFORM — the fixture's parse is
# std.fs's ONE parse, byte-identical on every road; RED = the
# old isel's 'call to ext:…fd_readdir… is outside the module').
# The listed dir is the tree's own std/ (identical beside every
# runner); TWO NEGATIVE rows beside the count (a missing dir and
# a FILE read as a dir): the first ELF flight's own lesson — a
# broken seat swallows errors into an EMPTY OK, so the strongest
# cross-road negative is the Err branch itself being reached;
# the errno TEXT diverges by host number system (the registered
# divergence), only the branch shape is pinned. The oracle is
# three lines: 'n=15 io=1 fs=1 proc=1' / 'neg1=e' / 'neg2=e'
# (RE-PINNED to n=16 2026-11-14: std.text landed AFTER the leg's
# last pin — the count tracks std/'s own subdirectory total, and
# every new std package re-pins this oracle; the third re-pin's
# own law, 3e06712's precedent)
leg "2l" "native readdir E2E: read_dir on the mac road (native106)"
FST=$(mktemp -d /tmp/gate-readdir.XXXXXX) || fail "mktemp readdir"
mkdir -p "$FST/build" "$FST/tests/ir"
cp -r std "$FST"/ || { rm -rf "$FST"; fail "readdir std copy"; }
cp tests/ir/native106.rho "$FST/tests/ir/" || { rm -rf "$FST"; fail "readdir fixture copy"; }
cap 90 ./build/rho build libs/compiler/zz_selfcli.rho -g -o "$FST/mod.wasm" \
    || { rm -rf "$FST"; fail "readdir module build"; }
for tgt in native-mac-arm64 native-amd64 native-arm64; do
    printf 'build\ntests/ir/native106.rho\nTARGET:%s\n' "$tgt" > "$FST/build/selfcli.txt"
    ( cd "$FST" && cap 300 wasmtime run --dir . mod.wasm >/dev/null 2>&1 ) \
        || { rm -rf "$FST"; fail "readdir build: $tgt"; }
    [ -s "$FST/tests/ir/native106.${tgt#native-}" ] \
        || { rm -rf "$FST"; fail "readdir artifact missing: $tgt"; }
done
chmod +x "$FST/tests/ir/native106.mac-arm64"
got=$( cd "$FST" && cap 30 ./tests/ir/native106.mac-arm64 2>/dev/null )
want=$( printf 'n=16 io=1 fs=1 proc=1\nneg1=e\nneg2=e' )
[ "$got" = "$want" ] \
    || { rm -rf "$FST"; fail "readdir exec drift: '$got'"; }
# THE ELF TWINS' LIVE SEAT (the registered port landed): both
# linux roads exec the SAME oracle line under docker (alpine; a
# missing docker or image is a SKIP — the smoke's own law, the
# ELF legs degrade like the ring's). NOTE the osxfs law: the
# docker-desktop bind mount answers EINVAL to O_DIRECTORY and
# the seats open O_RDONLY plain (getdents64 itself reports
# ENOTDIR, so the error surface is unchanged on real linux)
if command -v docker >/dev/null 2>&1 \
   && docker image inspect docker.m.daocloud.io/library/alpine:3.20 >/dev/null 2>&1; then
    chmod +x "$FST/tests/ir/native106.arm64" "$FST/tests/ir/native106.amd64"
    for pair in linux/arm64:arm64 linux/amd64:amd64; do
        plat=${pair%%:*}
        isa=${pair##*:}
        got2=$( cap 55 docker run --rm --platform "$plat" \
                -v "$FST:/probe" docker.m.daocloud.io/library/alpine:3.20 \
                sh -c "cd /probe && ./tests/ir/native106.$isa" 2>/dev/null )
        [ "$got2" = "$want" ] \
            || { rm -rf "$FST"; fail "readdir ELF exec drift ($isa): '$got2'"; }
    done
    echo "  the ELF twins exec the oracle line under docker (arm64 + amd64)"
else
    echo "  (docker unavailable — the ELF exec rows SKIP, the smoke's own law)"
fi
rm -rf "$FST"

# ---- 2m: the arg-window bundle E2E (session 136's fourth find) ---------------------------
# native108 is the bundle law's fixture: the 18-field state as
# ONE bundled reference — a single lane, no window — builds on
# every native road and the mac artifact EXECS '125' (native107
# is the LANE-counting refusal twin — 18 params, 21 lanes —
# pinned refusal-side in battery_native_v4; the wasm road runs
# both fine and rides the suite's own discovery)
leg "2m" "arg-window bundle E2E: the 18-field state as one reference (native108)"
FST=$(mktemp -d /tmp/gate-argwin.XXXXXX) || fail "mktemp argwin"
mkdir -p "$FST/build" "$FST/tests/ir"
cp -r std "$FST"/ || { rm -rf "$FST"; fail "argwin std copy"; }
cp tests/ir/native108.rho "$FST/tests/ir/" || { rm -rf "$FST"; fail "argwin fixture copy"; }
cap 90 ./build/rho build libs/compiler/zz_selfcli.rho -g -o "$FST/mod.wasm" \
    || { rm -rf "$FST"; fail "argwin module build"; }
for tgt in native-mac-arm64 native-amd64 native-arm64; do
    printf 'build\ntests/ir/native108.rho\nTARGET:%s\n' "$tgt" > "$FST/build/selfcli.txt"
    ( cd "$FST" && cap 300 wasmtime run --dir . mod.wasm >/dev/null 2>&1 ) \
        || { rm -rf "$FST"; fail "argwin build: $tgt"; }
    [ -s "$FST/tests/ir/native108.${tgt#native-}" ] \
        || { rm -rf "$FST"; fail "argwin artifact missing: $tgt"; }
done
chmod +x "$FST/tests/ir/native108.mac-arm64"
got=$( cap 30 "$FST/tests/ir/native108.mac-arm64" 2>/dev/null )
[ "$got" = "125" ] \
    || { rm -rf "$FST"; fail "argwin exec drift: '$got'"; }
rm -rf "$FST"

# ---- 2n: the fuse adjacency E2E (the child walker crash's fix) ---------------------------
# native111 is the fuse-adjacency law's fixture: a compare whose
# brif consumer sits beyond a CALL must materialize its verdict —
# the fused flags die at every intervening instruction. The old
# one-sided fuse skipped the CSET and the branch read a
# never-written register (the pre-fix child's walker sreleased an
# integer payload — the death-walk segfault that parked the
# child; the pre-fix artifact printed BOTH branches inverted).
# The mac artifact EXECS the wasm oracle line: 'eq:1 ne:1'
leg "2n" "fuse adjacency E2E: the separated compare materializes (native111)"
FST=$(mktemp -d /tmp/gate-fuseadj.XXXXXX) || fail "mktemp fuseadj"
mkdir -p "$FST/build" "$FST/tests/ir"
cp -r std "$FST"/ || { rm -rf "$FST"; fail "fuseadj std copy"; }
cp tests/ir/native111.rho "$FST/tests/ir/" || { rm -rf "$FST"; fail "fuseadj fixture copy"; }
cap 90 ./build/rho build libs/compiler/zz_selfcli.rho -g -o "$FST/mod.wasm" \
    || { rm -rf "$FST"; fail "fuseadj module build"; }
for tgt in native-mac-arm64 native-amd64 native-arm64; do
    printf 'build\ntests/ir/native111.rho\nTARGET:%s\n' "$tgt" > "$FST/build/selfcli.txt"
    ( cd "$FST" && cap 300 wasmtime run --dir . mod.wasm >/dev/null 2>&1 ) \
        || { rm -rf "$FST"; fail "fuseadj build: $tgt"; }
    [ -s "$FST/tests/ir/native111.${tgt#native-}" ] \
        || { rm -rf "$FST"; fail "fuseadj artifact missing: $tgt"; }
done
chmod +x "$FST/tests/ir/native111.mac-arm64"
got=$( cap 30 "$FST/tests/ir/native111.mac-arm64" 2>/dev/null )
[ "$got" = "eq:1 ne:1" ] \
    || { rm -rf "$FST"; fail "fuseadj exec drift: '$got'"; }
rm -rf "$FST"

# ---- 2o: the A-class RC elision E2E (the restored fixture) ------------------------------
# native112 is the A-class row's Ref shape, restored to its own
# file (2026-11-09): native97's monster-frame rewrite silently
# took the row's witness while outgrowing the battery's 45s
# per-case cap. The battery rows ride the interpreted roads;
# THIS leg is the standing E2E the arc's own flights proved —
# all four roads build through the self compiler (wasmtime),
# and the mac artifact EXECS the wasm road's oracle
# byte-for-byte (a racing interior drop prints zeros — the
# allocator-exception law's wrong-answer oracle)
leg "2o" "A-class RC elision E2E: the Ref window class (native112)"
FST=$(mktemp -d /tmp/gate-aclass.XXXXXX) || fail "mktemp aclass"
mkdir -p "$FST/build" "$FST/tests/ir"
cp -r std "$FST"/ || { rm -rf "$FST"; fail "aclass std copy"; }
cp tests/ir/native112.rho "$FST/tests/ir/" || { rm -rf "$FST"; fail "aclass fixture copy"; }
cap 90 ./build/rho build libs/compiler/zz_selfcli.rho -g -o "$FST/mod.wasm" \
    || { rm -rf "$FST"; fail "aclass module build"; }
for tgt in native-mac-arm64 native-amd64 native-arm64; do
    printf 'build\ntests/ir/native112.rho\nTARGET:%s\n' "$tgt" > "$FST/build/selfcli.txt"
    ( cd "$FST" && cap 300 wasmtime run --dir . mod.wasm >/dev/null 2>&1 ) \
        || { rm -rf "$FST"; fail "aclass build: $tgt"; }
    [ -s "$FST/tests/ir/native112.${tgt#native-}" ] \
        || { rm -rf "$FST"; fail "aclass artifact missing: $tgt"; }
done
printf 'build\ntests/ir/native112.rho\n' > "$FST/build/selfcli.txt"
( cd "$FST" && cap 300 wasmtime run --dir . mod.wasm >/dev/null 2>&1 ) \
    || { rm -rf "$FST"; fail "aclass build: wasm"; }
[ -s "$FST/tests/ir/native112.wasm" ] \
    || { rm -rf "$FST"; fail "aclass wasm artifact missing"; }
( cd "$FST" && cap 30 wasmtime run tests/ir/native112.wasm > oracle.txt 2>/dev/null )
chmod +x "$FST/tests/ir/native112.mac-arm64"
cap 30 "$FST/tests/ir/native112.mac-arm64" > "$FST/got.txt" 2>/dev/null
cmp -s "$FST/oracle.txt" "$FST/got.txt" \
    || { rm -rf "$FST"; fail "aclass exec drift (mac vs wasm oracle)"; }
rm -rf "$FST"

# ---- 2d: self re-hosts its suites under its own runner (H1.22) --------------------------
# the floor manifest's *_test.rho rows as FILE cases through
# rho-self (the self runner compiles + runs each under its own
# laws: goldens, exits, must-fail substrings) — one interpreter
# budget per row (boot's fork-per-case law; a row's nested
# compile+run never shares another's budget); plus one run-verb
# row differentially against boot. 013_float_text rejoined the
# re-host in H2.1 (the f32 promote fix removed the denormal
# printer loops that blew one outer budget)
leg "2d" "self re-hosts the floor suites under its own runner"
cap 60 make build/rho-self >/dev/null || fail "rho-self build"
rehost_n=0
for t in $(sed -e 's/#.*$//' tests/self/floor.txt \
                | grep -v '^[[:space:]]*$' | grep '_test\.rho$'); do
    # the buffered-io row is the floor's known-slow one: the
    # doubly-interpreted road walks F2's 50K-line probe loops at
    # ~119s wall (measured at F2's landing tree AND at A8's — the
    # row itself is green; the blanket 90 cap starved it, a latent
    # leg red since F2 joined the row to the manifest, the full
    # gate not having flown between). Every other row keeps the
    # tight cap. The dyn death container (D1's session-154 row)
    # is the same family: 1000 rounds of 8-pair containers through
    # the doubly-interpreted road walk ~250s wall (measured
    # standalone green; the 90 cap killed it at the first full
    # gate flight — rc=142, the io_buffered law's own shape)
    t_cap=90
    case "$t" in
        *io_buffered_test.rho) t_cap=240;;
        *dyn_container_death_test.rho) t_cap=480;;
    esac
    out=$(cap "$t_cap" ./build/rho-self test "$t" 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ]; then
        printf '%s\n' "$out" | tail -3
        fail "rho-self re-host: $t (rc=$rc)"
    fi
    printf '  %s\n' "$(printf '%s\n' "$out" | tail -1)"
    rehost_n=$((rehost_n + 1))
done
[ "$rehost_n" -gt 0 ] || fail "the re-host floor is empty"
# one run-verb row, differentially: self vs boot (stdout + exit)
runrow=$(sed -e 's/#.*$//' tests/self/floor.txt \
              | grep -v '^[[:space:]]*$' | grep -v '_test\.rho$' | head -1)
[ -n "$runrow" ] || fail "no run row in the floor manifest"
b_out=$(cap 60 ./build/rho run "$runrow" 2>/dev/null); b_rc=$?
s_out=$(cap 120 ./build/rho-self run "$runrow" 2>/dev/null); s_rc=$?
if [ "$b_out" != "$s_out" ] || [ "$b_rc" != "$s_rc" ]; then
    echo "  divergence: $runrow (boot rc=$b_rc, self rc=$s_rc)"
    fail "rho-self run divergence"
fi
echo "  re-host: $rehost_n file cases green + run row identical"

# ---- 2f: the self determinism canary (H1.23) --------------------------------------------
# the self compiler's output is a pure function of its sources:
# two rebuilds byte-compare, the pinned artifact and digest hold,
# and the module still wasm-validates
leg "2f" "self determinism canary (byte-identical rebuild)"
cap 90 ./build/rho run libs/compiler/zz_canary.rho \
    --set path=tests/canary/seed.rho --set out=/tmp/gate-scd-a.wasm \
    > /dev/null 2>&1 || fail "self canary build a"
cap 90 ./build/rho run libs/compiler/zz_canary.rho \
    --set path=tests/canary/seed.rho --set out=/tmp/gate-scd-b.wasm \
    > /dev/null 2>&1 || fail "self canary build b"
cmp -s /tmp/gate-scd-a.wasm /tmp/gate-scd-b.wasm \
    || fail "self rebuild drift (same sources, different bytes)"
cmp -s /tmp/gate-scd-a.wasm tests/canary/seed.self.wasm \
    || fail "self canary byte drift (deliberate emission change? \
refresh tests/canary/seed.self.wasm + seed.self.sha256 in the same commit)"
sha=$(shasum -a 256 tests/canary/seed.self.wasm | cut -d' ' -f1)
want=$(cut -d' ' -f1 tests/canary/seed.self.sha256)
[ "$sha" = "$want" ] || fail "self canary digest drift"
if command -v wasm-validate >/dev/null 2>&1; then
    wasm-validate /tmp/gate-scd-a.wasm || fail "self canary does not validate"
fi
echo "  rebuild byte-identical + digest pinned"

# ---- 2g: the symbol policy + --emit-wat through rho-self (H1.23) ------------------------
# the lib fixture carries only its pub fn in the name section;
# the cli artifact carries none; -g names everything; --emit-wat
# writes the debug dump beside the artifact (boot's wasm_wat law)
leg "2g" "self symbol policy + emit-wat"
# the policy assertion rides the no-g lib artifact (pub names
# only); -g is the debug-names shape (every name) and carries the
# wat dump
cap 120 ./build/rho-self build testdata/sym/lib.rho \
    > /dev/null 2>&1 || fail "rho-self build lib"
python3 -c '
import sys
d = open("testdata/sym/lib.wasm","rb").read()
i = 8
def uleb(d, i):
    r=0;s=0
    while True:
        b=d[i];i+=1;r|=(b&127)<<s
        if not(b&128):break
        s+=7
    return r,i
names = []
while i < len(d):
    sid=d[i];i+=1
    size,i=uleb(d,i)
    if sid==0:
        sec=d[i:i+size];j=0
        nl,j=uleb(sec,j);j+=nl;j+=1
        _,j=uleb(sec,j)
        cnt,j=uleb(sec,j)
        for k in range(cnt):
            idx,j=uleb(sec,j);l2,j=uleb(sec,j)
            names.append(sec[j:j+l2].decode());j+=l2
        break
    i+=size
assert "helper" in names, "pub fn missing from the name section: %r" % names
assert "hidden" not in names, "private fn leaked (no-g lib): %r" % names
assert not any(n.startswith("k.") for n in names), "kernel fn named in a no-g lib: %r" % names[:5]
' || fail "the lib artifact's name section violates the policy"
cap 120 ./build/rho-self build testdata/sym/lib.rho -g --emit-wat \
    > /dev/null 2>&1 || fail "rho-self build lib -g --emit-wat"
grep -q '(module $module' testdata/sym/lib.wat \
    || fail "the wat dump misses its module head"
grep -q '(type $t0' testdata/sym/lib.wat \
    || fail "the wat dump misses its types"
grep -q '(export' testdata/sym/lib.wat \
    || fail "the wat dump misses its exports"
python3 -c '
d = open("testdata/sym/lib.wasm","rb").read()
assert b"\x04name\x01" in d, "-g lost its name section"
' || fail "the -g artifact carries no names"
cap 120 ./build/rho-self build testdata/sym_app.rho > /dev/null 2>&1 \
    || fail "rho-self build app"
python3 -c '
d = open("testdata/sym_app.wasm","rb").read()
head = b"\x04name\x01"
assert head not in d, "cli artifact carries a name section"
' || fail "the cli artifact carries names"
rm -f testdata/sym/lib.wasm testdata/sym/lib.wat testdata/sym_app.wasm
echo "  name sections per policy + the wat dump sections present"

# ---- 2e: the mirror formats its own source (H1.21) --------------------------------------
# every compiler/std source file through the SELF printer: the
# output must re-parse (the second process parses round 1's output)
# and sit at the fixpoint (equal bytes). One process per round —
# the whole tree never fits one instruction budget.
leg "2e" "self fmt over the tree (fixpoint + re-parse)"
# session 52: the fmt round-trip on the 17k native/lib.rho crossed
# boot's default 2^32 interpreter fuel (the file grew past the
# razor-thin margin) — the accommodation now rides the top-of-file
# RHO_FUEL raise (session 60 moved it there for leg 2b's batteries)
cat > libs/compiler/zz_gate_fmt.rho <<'DRV'
use driver;
const path: string = "";
const out: string = "";
fn main() -> i32 {
  match driver.fmt_file_out(path, out) {
    Result.Err(e) => { printf("FMT FAIL: {}\n", e); return 1; },
    Result.Ok(n) => { printf("ok {}\n", n); return 0; },
  }
}
DRV
fmtbad=0
mkdir -p /tmp/gate-fmt
# F7 (session 51): the two-star backend siblings ride too — the
# old globs missed backends/{wasm,native}/*.rho entirely (a
# coverage gap from the split era: new sibling files were never
# fmt-checked by the gate)
for f in libs/compiler/lib.rho libs/compiler/*/lib.rho \
         libs/compiler/*/*.rho libs/compiler/*/*/*.rho \
         std/*/lib.rho; do
    [ -f "$f" ] || continue
    cap 150 ./build/rho run libs/compiler/zz_gate_fmt.rho \
        --set path="$f" --set out=/tmp/gate-fmt/r1.rho \
        > /dev/null 2>&1 || { echo "  self fmt round 1 FAIL: $f"; fmtbad=1; continue; }
    cap 150 ./build/rho run libs/compiler/zz_gate_fmt.rho \
        --set path=/tmp/gate-fmt/r1.rho --set out=/tmp/gate-fmt/r2.rho \
        > /dev/null 2>&1 || { echo "  self fmt re-parse FAIL: $f"; fmtbad=1; continue; }
    cmp -s /tmp/gate-fmt/r1.rho /tmp/gate-fmt/r2.rho \
        || { echo "  self fmt fixpoint FAIL: $f"; fmtbad=1; }
done
rm -f libs/compiler/zz_gate_fmt.rho
[ "$fmtbad" = 0 ] || fail "self fmt fixpoint"


# ---- 2k: the LSP seats (F6) -----------------------------------------------------------
leg "2k" "lsp e2e (diagnostics/hover/def/completion/fmt/refs/rename/symbols)"
mkdir -p /tmp/gate-lsp
cap 120 python3 tools/lsp_e2e.py ./build/rho /tmp/gate-lsp \
    || fail "the LSP session drifted (tools/lsp_e2e.py)"

# ---- 2j: the CLI contract's golden rows (F5) ------------------------------------------
leg "2j" "CLI golden rows"
cap 120 ./tools/cli_golden.sh \
    || fail "the CLI surface drifted (deliberate? regenerate tests/cli-golden.txt with tools/cli_golden.sh --regen in the same commit)"

# ---- 2m: D2e cut 3's CROSS-MATRIX leg — the two native smokes, standalone ------
# The day's cross-target proof (the host builds every road the
# smokes seat: mac on the host, both ELF roads under docker;
# the dlnx body is standalone-safe — its own helper fallback).
# Docker-less hosts ride the SKIP rows (the smokes' own law)
leg "2m" "the native cross-matrix (the dylib + dlnx smokes)"
mkdir -p /tmp/rho-gate-dylib /tmp/rho-gate-dlnx
cap 560 sh tools/native_smoke_dylib.sh /tmp/rho-gate-dylib     || fail "the dylib smoke (the mac C lane: the artifact, the consumers C + Rust, the generated bindings)"
cap 560 sh tools/native_smoke_dlnx.sh /tmp/rho-gate-dlnx     || fail "the dlnx smoke (both ELF roads under docker: the loader lanes, the variadic tail, the callback seat, the real-library row)"

# ---- 3: determinism canary -----------------------------------------------------------
leg "2h" "editor plugins (fmt + build byte-identity)"
cap 120 make packages/prettier-plugin-rho/rho.wasm >/dev/null 2>&1 \
    || fail "the embedded compiler wasm"
if command -v node >/dev/null 2>&1; then
    cap 300 node packages/prettier-plugin-rho/test.js "$ROOT" >/dev/null 2>&1 \
        || fail "prettier-plugin-rho byte identity"
    cap 300 node packages/vite-plugin-rho/test.js "$ROOT" >/dev/null 2>&1 \
        || fail "vite-plugin-rho byte identity"
else
    fail "node is required (the plugins are the gate's own surface)"
fi

leg 3 "determinism canary"
mkdir -p /tmp/gate-det
cap 120 ./build/rho build tests/canary/seed.rho -o /tmp/gate-det/a.wasm \
    || fail "canary build a"
cap 120 ./build/rho build tests/canary/seed.rho -o /tmp/gate-det/b.wasm \
    || fail "canary build b"
cmp -s /tmp/gate-det/a.wasm /tmp/gate-det/b.wasm || fail "rebuild drift"
cmp -s /tmp/gate-det/a.wasm tests/canary/seed.wasm \
    || fail "canary byte drift (deliberate emission change? refresh \
tests/canary/seed.wasm + seed.sha256 in the same commit)"
sha=$(shasum -a 256 tests/canary/seed.wasm | cut -d' ' -f1)
want=$(cut -d' ' -f1 tests/canary/seed.sha256)
[ "$sha" = "$want" ] || fail "canary digest drift"

# ---- 4: fmt fixpoint -----------------------------------------------------------------
# session 64: the sweep grows the two blind spots the drift audit
# found — libs/compiler's two-level sources (parse/pexpr.rho,
# check/pat.rho sat outside every glob) and the top-level
# battery/kernel/zz files. tests/diag stays OUT by design: error
# fixtures may be unparseable (fmt refuses) and reformatting would
# move the line numbers their // expect: pins ride on.
#
# TWO TIERS (session 65, making the session-64 claim true): the
# fmt-succeeds check alone catches unparseable files and format
# non-fixpoints, NOT byte drift — a file landing unformatted
# still passed it. Tier B byte-compares fmt output to the file
# for the class the drift audit healed: libs/compiler's two-level
# sources and the top-level battery/kernel/zz files (46 files,
# all at fixpoint since the heal). The REST of the tree stays
# tier A deliberately: boot's fmt and the self fmt disagree on
# inline if arms (session 61's recorded law — the standing law is
# the SELF fmt's idempotence, leg 2e, not boot byte-fixpoint),
# tests/lang+corpus compact one-liners are parser coverage, and
# healing them away would delete that coverage.
leg 4 "fmt fixpoint"
cap 300 sh -c '
bad=0
for f in tests/corpus/*_test.rho tests/lang/*_test.rho \
         tests/modsys/*_test.rho tests/eq/*_test.rho \
         tests/print/*_test.rho tests/params/*_test.rho \
         tests/std/*_test.rho \
         std/*/lib.rho libs/compiler/lib.rho \
         libs/compiler/*/lib.rho libs/compiler/*/*.rho \
         libs/compiler/*/*/*.rho \
         libs/compiler/battery_*.rho libs/compiler/kernel_battery.rho \
         libs/compiler/zz_*.rho \
         tests/ir/*.rho \
         tests/strops/*_test.rho tests/multiline/*_test.rho \
         tests/robust/*_test.rho; do
    ./build/rho fmt "$f" -o /dev/null >/dev/null 2>&1 || bad=1
done
[ "$bad" = 0 ] || exit 1
# tier B: the drift-audit class must sit AT the boot-fmt fixpoint
# byte-for-byte — the accidental-landing drift cannot return.
# The N1.d1 integration found the old glob blind spot: the
# backends (native/ and wasm/ sit TWO levels down) escaped both
# tiers — parasm.rho drifted undetected for days; the glob now
# covers the whole compiler tree by class. Session 127 found the
# SAME class one level up: the TOP-LEVEL compiler files
# (libs/compiler/*.rho — ckcache, nbat_builders) matched no glob
# but battery_*/kernel_battery/zz_* and drifted the same way;
# the first glob below now covers them
# covers the whole compiler tree by class
for f in libs/compiler/*.rho libs/compiler/*/*.rho libs/compiler/*/*/*.rho \
         libs/compiler/battery_*.rho libs/compiler/kernel_battery.rho \
         libs/compiler/zz_*.rho; do
    # zz_gate_fmt.rho is the tier A scratch (gitignored, regenerated)
    [ "$f" = libs/compiler/zz_gate_fmt.rho ] && continue
    ./build/rho fmt "$f" -o /tmp/gate-fmt-tierb.rho >/dev/null 2>&1 \
        || { echo "  tier B fmt FAIL: $f"; bad=1; continue; }
    cmp -s /tmp/gate-fmt-tierb.rho "$f" \
        || { echo "  tier B DRIFT: $f"; bad=1; }
done
exit $bad' || fail "fmt fixpoint"

# ---- 5 + 6: the external legs --------------------------------------------------------
mkdir -p /tmp/gate-bin
count=0
if command -v wasm-validate >/dev/null 2>&1; then
    leg 5 "wasm-validate over every binary"
    for f in tests/corpus/*_test.rho tests/lang/*_test.rho \
             tests/modsys/*_test.rho tests/eq/*_test.rho \
             tests/print/*_test.rho tests/params/*_test.rho \
             tests/std/*_test.rho \
             std/*/lib.rho libs/compiler/lib.rho \
             tests/strops/*_test.rho tests/multiline/*_test.rho \
             tests/robust/*_test.rho tests/canary/seed.rho; do
        # 9c-3 (type-system §19.2): std/native is the native roads'
        # own module — its body opens intrinsics.native inside
        # the unsafe window, and a wasm build refuses the table BY
        # NAME (transitively through the module, the split's law;
        # pinned by the battery's transitive row). There is no
        # wasm binary to validate, so the leg passes it by — the
        # module's own seats are the battery's both-arch builds
        # and the smoke's exec rows
        [ "$f" = "std/native/lib.rho" ] && continue
        # a refusal fixture (// expect:) refuses by design — there
        # is no binary to validate. The general law (typarity.sh's
        # own): an expect-marked row can sit beside its module
        # tree (module paths are directory-relative — the
        # payload-stamp refusals ride the shadow tree in modsys)
        grep -q "^// expect:" "$f" 2>/dev/null && continue
        b=/tmp/gate-bin/$(echo "$f" | tr / _).wasm
        # W.0.2.3h h4: the CONCURRENT corpus rides the threads
        # target (D19 — atomics refuse the plain profile at
        # build); those binaries validate under --enable-threads
        # (the shared memory + the 0xFE family). Routed by the
        # FILE'S OWN `// concurrent: true` marker — the same law
        # wasmtime_leg reads; the old name list (atomic_slot +
        # shared_cell alone) missed every later concurrent row
        # (the three sync tests tripped the gate at their plain
        # build's named refusal)
        if grep -q "^// concurrent: true" "$f" 2>/dev/null; then
            cap 60 ./build/rho build "$f" \
                --target=wasm32-wasi-threads -o "$b" >/dev/null 2>&1 \
                || fail "build $f"
            count=$((count + 1))
            cap 60 wasm-validate --enable-threads "$b" 2>/dev/null \
                || fail "wasm-validate --enable-threads $f"
            continue
        fi
        cap 60 ./build/rho build "$f" -o "$b" >/dev/null 2>&1 \
            || fail "build $f"
        count=$((count + 1))
        cap 60 wasm-validate "$b" 2>/dev/null \
            || fail "wasm-validate $f"
    done
    echo "   $count binaries validate"
else
    echo "GATE FAIL: wasm-validate missing (required dev dep)"
    exit 1
fi

if command -v wasmtime >/dev/null 2>&1; then
    leg 6 "wasmtime run of the corpus"
    cap 600 python3 tools/wasmtime_leg.py /tmp/gate-bin \
        || fail "wasmtime divergence (see above)"
else
    echo "GATE FAIL: wasmtime missing (required dev dep)"
    exit 1
fi

# ---- 6b: std.io across both runtimes --------------------------------------------------
leg "6b" "std.io cross-runtime"
cap 120 sh tools/io_crossrt.sh || fail "std.io cross-runtime divergence"

# ---- 6c: std.fs across both runtimes (0.2.2 kernel wave) ------------------------------
leg "6c" "std.fs cross-runtime"
cap 120 sh tools/fs_crossrt.sh || fail "std.fs cross-runtime divergence"

# ---- 7: the conformance map ----------------------------------------------------------
leg 7 "conformance map"
cap 60 python3 tools/conformance.py > /tmp/gate-map.log \
    || { tail -4 /tmp/gate-map.log; fail "empty conformance rows"; }
grep -q "no empty rows" /tmp/gate-map.log || fail "map summary"

# ---- 8: dump determinism (H0.1) ------------------------------------------------------
leg 8 "dump determinism (tokens + types)"
cap 300 sh -c '
bad=0
for f in tests/corpus/*_test.rho tests/lang/*_test.rho \
         tests/modsys/*_test.rho tests/eq/*_test.rho \
         tests/print/*_test.rho tests/params/*_test.rho \
         tests/std/*_test.rho; do
    # a refusal fixture refuses at check (no typed tree to dump);
    # the token dump would pass but the types dump cannot — the
    # expect-exclusion law, the same shape leg 5 carries
    grep -q "^// expect:" "$f" 2>/dev/null && continue
    ./build/rho check "$f" --dump-tokens > /tmp/gate-d1.tok 2>/dev/null \
        || { echo "tokens refuse: $f"; bad=1; continue; }
    ./build/rho check "$f" --dump-tokens > /tmp/gate-d2.tok 2>/dev/null
    cmp -s /tmp/gate-d1.tok /tmp/gate-d2.tok \
        || { echo "tokens drift: $f"; bad=1; }
    ./build/rho check "$f" --dump-types > /tmp/gate-d1.ty 2>/dev/null \
        || { echo "types refuse: $f"; bad=1; continue; }
    ./build/rho check "$f" --dump-types > /tmp/gate-d2.ty 2>/dev/null
    cmp -s /tmp/gate-d1.ty /tmp/gate-d2.ty \
        || { echo "types drift: $f"; bad=1; }
done
exit $bad' || fail "dump determinism"

# ---- 9: the port map (H0.3) ----------------------------------------------------------
leg 9 "port map"
cap 60 python3 tools/portmap.py --check || fail "port map drift"

# ---- 9c: the wide-row seat law, statically (session 82, ring80's
# class): no production fn may RETURN IrOp/Term by value (bare or
# Result[/Option[/tuple-wrapped — the 10/9/8-lane rows exceed the
# native ret seats; the wasm road cannot see the law, so without
# this leg the first witness is a native ring flight hours in)
leg "9c" "wide-row seat law (no by-value IrOp/Term returns)"
cap 60 ./tools/seatlaw.sh || fail "the seat law (tools/seatlaw.sh)"

# ---- 9b: the wasm-side ABI conformance leg (W.0.2.3g, plan §3.7's
# wasm cut): the vtable-record law asserted on an EMITTED binary —
# records at 8192, drop seats hold their walker ids, the pool
# shifted past. The C leg (clang + the static asserts) waits for
# the native runtime (0.3.0)
leg "9b" "ABI records on emitted binaries"
cap 60 sh -c '
for f in tests/lang/drop_generic_test.rho tests/lang/clone_test.rho \
         tests/canary/seed.rho; do
    ./build/rho build "$f" -o /tmp/gate-abi.wasm >/dev/null 2>&1 \
        || { echo "build $f failed"; exit 1; }
    python3 tools/abicheck.py /tmp/gate-abi.wasm >/dev/null \
        || { echo "abicheck $f failed"; exit 1; }
done
echo "  records law holds on walker-heavy binaries"' \
    || fail "the ABI records law"

# ---- 10: --dump-tokens byte-parity, boot vs self (H1.2) ------------------------------
leg 10 "self lexer --dump-tokens parity"
cap 600 ./tools/tokparity.sh > /tmp/gate-tokparity.log 2>&1 \
    || { tail -4 /tmp/gate-tokparity.log; fail "tokparity"; }
tail -1 /tmp/gate-tokparity.log

# ---- 11: self parser --dump-ast byte-parity, boot vs self (H1.3) ----------------------
leg 11 "self parser --dump-ast parity"
cap 600 ./tools/astparity.sh > /tmp/gate-astparity.log 2>&1 \
    || { tail -4 /tmp/gate-astparity.log; fail "astparity"; }
tail -1 /tmp/gate-astparity.log

# ---- 12: truncation-fuzz robustness (defect 23's sweep, permanent) -------------------
leg 12 "truncation fuzz (boot + self parser)"
cap 300 ./tools/fuzzleg.sh > /tmp/gate-fuzz.log 2>&1 \
    || { tail -4 /tmp/gate-fuzz.log; fail "fuzzleg"; }
tail -1 /tmp/gate-fuzz.log

# ---- 13: self checker --dump-types byte-parity (H1.7) --------------------------------
leg 13 "self checker --dump-types parity"
cap 600 ./tools/typarity.sh > /tmp/gate-typarity.log 2>&1 \
    || { tail -4 /tmp/gate-typarity.log; fail "typarity"; }
tail -1 /tmp/gate-typarity.log

# ---- 14: the docs structural guard (row D3 — the split's invariants) -----------------
# pure shell, <1s: the map's links resolve both ways, no file over
# the size law, exactly one live log file whose first entry is
# dated, no duplicated section headings, every open row indexed in
# TODO.md is defined in a phase file
leg 14 "docs structure (row D3)"
cap 60 sh -c '
bad=0
# 1) the size law: docs/ and spec/ hard-capped at 2000 lines;
#    roadmap/log files soft-capped at 1400 (the ~1000 soft cut plus
#    the era tolerance)
for f in $(find docs spec -name "*.md" 2>/dev/null); do
    n=$(wc -l < "$f" | tr -d " ")
    [ "$n" -le 2000 ] || { echo "OVERSIZE(hard): $f $n"; bad=1; }
    case "$f" in
      docs/roadmap/*|docs/status-log*) [ "$n" -le 1400 ] || { echo "OVERSIZE(soft): $f $n"; bad=1; } ;;
    esac
done
# 1b) the SOURCE size law (the TODO.md working protocol): no source
#     file over 2,000 lines — the cap that the A8 review found
#     unguarded (four files had sailed past; the gate watched
#     docs/spec alone). The generated prelude seat and the two
#     deliberate stress fixtures are the named exclusions
for f in $(find boot libs std tools -name "*.rho" -o -name "*.c" -o -name "*.h" -o -name "*.sh" -o -name "*.py" 2>/dev/null); do
    case "$f" in
      boot/src/prelude_src.c) continue ;;
    esac
    n=$(wc -l < "$f" | tr -d " ")
    [ "$n" -le 2000 ] || { echo "OVERSIZE(source): $f $n"; bad=1; }
done
for f in $(find tests -name "*.rho" 2>/dev/null); do
    case "$f" in
      tests/ir/native96.rho|tests/ir/native97.rho) continue ;;
    esac
    n=$(wc -l < "$f" | tr -d " ")
    [ "$n" -le 2000 ] || { echo "OVERSIZE(source): $f $n"; bad=1; }
done
# 2) TODO.md links resolve
for lk in $(grep -o "](docs/[a-zA-Z0-9./_-]*" TODO.md | sed "s/](//"); do
    [ -f "$lk" ] || { echo "DEAD LINK in TODO.md: $lk"; bad=1; }
done
# 3) every phase file backlinks TODO.md
for pf in docs/roadmap/*.md; do
    grep -q "TODO.md" "$pf" || { echo "NO BACKLINK: $pf"; bad=1; }
done
# 4) exactly one live log file, its first entry dated
# (the filename class includes letters and dots — e.g.
# 2026-10-13--10-14-n1.1-mach-o.md; a digits-dashes-only class
# silently missed the live marker once the live-log name grew
# letters — the session-53 structure-debt sweep found it.
# NOTE: keep apostrophes OUT of comments inside this block —
# the whole leg is one single-quoted sh -c script, and a
# stray one splices it mid-comment, unmooring the checks
# below from their cap and their fail tail; that defect sat
# unseen from session 53 to session 58, found because sh -n
# refused the file)
live=$(grep -o "status-log/[0-9a-zA-Z.-]*\.md.*— \*\*live\*\*" docs/status-log.md | head -1 | grep -o "status-log/[0-9a-zA-Z.-]*\.md" | head -1)
[ -n "$live" ] || { echo "NO LIVE LOG MARKED"; bad=1; }
[ -f "docs/$live" ] || { echo "LIVE LOG MISSING: $live"; bad=1; }
first=$(grep -m1 "^### " "docs/$live" 2>/dev/null)
echo "$first" | grep -q "202[0-9]-" || { echo "LIVE LOG FIRST ENTRY UNDATED: $live"; bad=1; }
# 5) no duplicated section headings within one file
for f in docs/roadmap/*.md docs/status-log.md docs/status-log/*.md; do
    dups=$(grep "^## " "$f" | sort | uniq -d)
    [ -z "$dups" ] || { echo "DUP HEADING in $f: $dups"; bad=1; }
done
# 6) every open row id in TODO.md is defined in a phase file (the
#    D rows are TODO.md-local by design — the map says so)
for id in $(grep "^- \[ \] \*\*" TODO.md | sed "s/^- \[ \] \*\*\([A-Za-z0-9.]*\).*/\1/"); do
    grep -rq "\*\*$id" docs/roadmap/ TODO.md || { echo "OPEN ROW NOT DEFINED: $id"; bad=1; }
done
[ "$bad" = 0 ] || exit 1
echo "  the map resolves, sizes lawful, one dated live log, open rows defined"' \
    || fail "the docs structural guard"

# ---- 15: the native ring, CI form (N1.x's time-capped step) ---------------------------
# legs 1+3+4 over the PARKED child (--skip-child, minutes): the
# full child rebuild is the release cut's own flight with the cap
# raised (RHO_RING2_CAP; ring78 measured the interpreted child
# past 3h — lowering 1h57m, isel 24m, the emit/write tail ≥1h46m
# unfinished — so a default-cap run dies inside emit/write: the
# cap kills wedges, not patience). make clean preserves
# build/ring (the cache law), so the park survives this gate's
# leg 1. No parked child yet (or off the mac seat, or no
# wasmtime): the leg SKIPS loudly — the release cut parks one.
if [ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] \
    && command -v wasmtime >/dev/null 2>&1 \
    && [ -x ./build/rho-self ]; then
    if [ -s build/ring/zz_selfcli.mac-arm64 ]; then
        leg 15 "native ring CI form (--skip-child: legs 1+3+4 over the parked child)"
        cap 1200 ./tools/native_ring.sh --skip-child \
            || fail "native ring --skip-child (the parked child diverged from this tree? re-park it)"
    else
        echo "  (leg 15 SKIPPED: no parked native child — the release cut parks one)"
    fi
fi

# ---- 15b: the child canary (N1.isl-lane's instrument, green since CUT 2) -------------
# the parked child vs the interpreted self over the trigger
# family (the const-shift pair + CUT 2's own enum-row shape),
# artifacts byte-compared — the ring's byte laws cannot see a
# deterministic self-consistent miscompile (child == child
# rebuild holds through the defect); the interpreted road is the
# correctness reference. Wired in the same commit that landed
# CUT 2 (the red-pin law: a red instrument never joins the gate).
if [ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] ; then
    if [ -s build/ring/zz_selfcli.mac-arm64 ]; then
        leg "15b" "child canary (N1.isl-lane: the parked child vs the interpreter)"
        cap 1200 ./tools/childcanary.sh \
            || fail "child canary (the child miscompiles what the interpreter gets right — N1.isl-lane regressed)"
    else
        echo "  (leg 15b SKIPPED: no parked native child — the release cut parks one)"
    fi
fi

# ---- 17: the lldb debug seat (N1.d2 CUT 4 — the mac lane) -----------------------------
# the debugger integration's own acceptance: breakpoints by fn
# name AND by source line on a self-built child, the frame on
# the source line. darwin/arm64 only (lldb rides the host), the
# ELF roads behind the linux box
if [ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] ; then
    leg 17 "the lldb debug seat (N1.d2: breakpoints by name and by line)"
    cap 120 ./tools/dbg_lldb.sh \
        || fail "dbg_lldb (the debugger seat lost a pin — by-name/by-line/frame)"
fi

# ---- 16: the incremental pair (I-3's standing gate row) -------------------------------
# inc-pair over the PARKED child: the byte law (cold == mint ==
# hit) on two fixtures, the warm + record hit lines, the
# single-fn-edit column, the three cross-module interface
# columns (layout content / const value / callee signature) and
# the add-fn regression column — the store's whole E2E
# discipline, minutes. Same seat law as leg 15 (the parked child
# alone; a fresh checkout skips loudly).
if [ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] ; then
    if [ -s build/ring/zz_selfcli.mac-arm64 ]; then
        leg 16 "the incremental pair (inc-pair over the parked child)"
        cap 1200 ./tools/inc-pair.sh             || fail "inc-pair (the store served a wrong byte or lost its hits — see the column above)"
    else
        echo "  (leg 16 SKIPPED: no parked native child — the release cut parks one)"
    fi
fi

echo
echo "GATE GREEN: selftest + suites + self white-box + canary + fmt + \
$count validated binaries + wasmtime corpus + full map + dump determinism + port map + self lexer parity + self parser parity + truncation fuzz + self checker types parity + docs structure + the native ring CI form + the incremental pair + the lldb debug seat"
