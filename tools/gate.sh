#!/bin/sh
# gate.sh — the tiered gate (W.R20, registered 2026-11-24): every
# leg time-capped, any red leg fails the run.
#
# TIERS are cumulative (docs/targets.md §2 owns the per-target
# cells; this header owns the mechanism):
#   RHO_GATE_TIER=0 (default) — the everyday gate: build,
#     --selftest, `rho test tests`, the self white-box blocks, the
#     batched self fmt, boot's fmt fixpoint, the CLI goldens, the
#     LSP seats, the editor plugins, the static map guards, the
#     native build/validate halves of the sandbox legs, and the two
#     budget benches. Must stay under ten minutes.
#     fmt behavior + surface preservation rides tier 0 (instrument
#     battery plus the measured suite).
#   1 — pre-commit: adds wasm-validate over every emitted binary,
#     the wasmtime corpus, the sandbox legs' exec oracles, the self
#     re-host/canary/symbol legs, the parities, the fuzz leg, the
#     lldb seat.
#   2 — release: adds the docker cross-matrix, the dylib smokes,
#     the ELF demo smoke (ns), the ring family (15/15b/16 over
#     the parked child).
# A leg above the tier prints "SKIP (tier N) — <desc>" and passes.
#
# AFFORDANCES (never a CI answer — the default full-tier run is
# the contract):
#   RHO_GATE_ONLY="id,id,…"  run exactly those legs (any tier);
#   RHO_GATE_LIST=1          print the plan (id, tier, desc) and
#                            exit — the registry's own mirror.
#
#   legs: 1 pure-source rebuild + selftest (the trust root, spec §7)
#         2 the suites + corpus through the test verb
#         2b the self compiler's white-box blocks (RUNS them; H1.1+)
#         2c self-built modules validate (external validator)
#         2r every boot-built test artifact validates
#         2i..2q the sandbox E2E legs (the shared self module,
#                built once, run through wasmtime; ids keep their
#                historical names — the second 2j/2k/2m became
#                2jc/2kl/2mx when ids went unique)
#         2d self re-hosts its suites under its own runner
#         2f the self determinism canary
#         2g the self symbol policy + --emit-wat
#         2e the self printer over the tree — BATCHED (W.R20b)
#         2kl the LSP seats; 2jc the CLI golden rows
#         2mx the native cross-matrix (the dylib + dlnx smokes)
#         2h the editor plugins (fmt + build byte-identity)
#         3 determinism: the pinned seed canary, byte-compared
#         4 fmt fixpoint over every parseable tree fixture
#         5 wasm-validate over every emitted binary (external leg)
#         6 wasmtime run of the corpus, stdout+exit vs goldens
#         6b/6c std.io / std.fs across both runtimes
#         7 the §11 conformance map, resolution + no empty rows
#         8 dump determinism (tokens + types, twice each)
#         9 the self-test port map; 9c the wide-row seat law;
#         9b the ABI records law on emitted binaries
#         10/11/13 self lexer/parser/checker parity vs boot
#         12 truncation fuzz; 14 the docs structural guard
#         15/15b/16 the ring family over the parked child
#         17 the lldb debug seat; ns the host native smoke;
#         fb fmt behavior + surface preservation (W.R19 D1); b0 the two
#         budget benches (phase-perf §2)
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

# ---- the tier machinery (W.R20d) -------------------------------------------------------
TIER=${RHO_GATE_TIER:-0}
ONLY=${RHO_GATE_ONLY:-}
case "$TIER" in 0|1|2) ;; *) fail "RHO_GATE_TIER must be 0, 1 or 2 (got '$TIER')";; esac

tier_ge() { [ "$TIER" -ge "$1" ]; }

# the registry, in execution order. Tier is the minimum tier at
# which the leg runs AT ALL; legs whose halves belong to different
# tiers (the sandbox legs' exec oracles, the docker twins) gate
# those halves inside their bodies with tier_ge — targets.md §3/§4
# own which half sits where
LEG_IDS="1 2 2b 2c 2r 2i 2j 2k 2l 2m 2n 2o 2p 2q 2s 2d 2f 2g 2e 2kl 2jc 2mx 2h 3 4 5 6 6b 6c 7 8 9 9c 9b 10 11 12 13 14 pc eo tb tw sc 15 15b 16 17 ns fb b0"

# a typo'd RHO_GATE_ONLY would silently select nothing and answer
# GREEN — every selection is validated against the registry first
if [ -n "$ONLY" ]; then
    _oldifs=$IFS
    IFS=,
    for _sel in $ONLY; do
        case " $LEG_IDS " in
          *" $_sel "*) ;;
          *) fail "RHO_GATE_ONLY names unknown leg '$_sel' (RHO_GATE_LIST=1 prints the registry)" ;;
        esac
    done
    IFS=$_oldifs
fi

leg_tier() {
    case "$1" in
    # tier 0 — the everyday set (TODO.md W.R20d's enumeration plus
    # the sub-second static guards 7/9/9c/14 and the sandbox legs'
    # build/validate halves, targets.md §3's native rows). W.R20's
    # tier-assignment cell closed 2026-11-27: 2b moved to tier 1 —
    # the measured tier-0 band (985–1018s, leg 1's rebuild and 2b
    # whole) missed the under-ten-minutes contract 1.64x with 2b
    # owning 74% of the wall (728–758s, over the budget by itself);
    # the batteries fly whole at the pre-commit tier instead
    1|2|2e|4|2jc|2kl|2h|b0|7|9|9c|14|pc|eo|tb|tw|sc|fb|2i|2j|2k|2l|2m|2n|2o|2p|2q|2s) echo 0 ;;
    # tier 1 — pre-commit (2b joined here per the same cell)
    2b|2c|2r|2d|2f|2g|3|5|6|6b|6c|8|9b|10|11|12|13|17) echo 1 ;;
    # tier 2 — release
    2mx|15|15b|16|ns) echo 2 ;;
    *) return 1 ;;
    esac
}

leg_desc() {
    case "$1" in
    1)  echo "rebuild + selftest" ;;
    2)  echo "rho test tests" ;;
    2b) echo "self white-box blocks" ;;
    2c) echo "wasm-validate over self-built modules" ;;
    2r) echo "wasm-validate over every boot-built test artifact" ;;
    2i) echo "split-frame E2E: the self module builds the 34KB-frame fixture (native96)" ;;
    2j) echo "landing + slot far seat E2E: the 17-param monster-frame fixture (native97)" ;;
    2k) echo "env shim-parity E2E: the args/environ family on the native roads (native105)" ;;
    2l) echo "native readdir E2E: read_dir on the mac road (native106)" ;;
    2m) echo "arg-window bundle E2E: the 18-field state as one reference (native108)" ;;
    2n) echo "fuse adjacency E2E: the separated compare materializes (native111)" ;;
    2o) echo "A-class RC elision E2E: the Ref window class (native112)" ;;
    2p) echo "native env seat E2E: environ answers the real process (native113)" ;;
    2q) echo "args seat E2E: argv answers the real process (native114)" ;;
    2s) echo "Drop dispatch seat: the walker dispatch bound's encoding on the mac road (native74)" ;;
    2d) echo "self re-hosts the floor suites under its own runner" ;;
    2f) echo "self determinism canary (byte-identical rebuild)" ;;
    2g) echo "self symbol policy + emit-wat" ;;
    2e) echo "self fmt over the tree (batched fixpoint + re-parse)" ;;
    2kl) echo "lsp e2e (diagnostics/hover/def/completion/fmt/refs/rename/symbols)" ;;
    2jc) echo "CLI golden rows" ;;
    2mx) echo "the native cross-matrix (the dylib + dlnx smokes)" ;;
    2h) echo "editor plugins (fmt + build byte-identity)" ;;
    3)  echo "determinism canary" ;;
    4)  echo "fmt fixpoint" ;;
    5)  echo "wasm-validate over every binary" ;;
    6)  echo "wasmtime run of the corpus" ;;
    6b) echo "std.io cross-runtime" ;;
    6c) echo "std.fs cross-runtime" ;;
    7)  echo "conformance map (resolution + no empty rows)" ;;
    8)  echo "dump determinism (tokens + types)" ;;
    9)  echo "port map (battery + drift)" ;;
    9c) echo "wide-row seat law (no by-value IrOp/Term returns)" ;;
    9b) echo "ABI records on emitted binaries" ;;
    10) echo "self lexer --dump-tokens parity" ;;
    11) echo "self parser --dump-ast parity" ;;
    12) echo "truncation fuzz (boot + self parser)" ;;
    13) echo "self checker --dump-types parity" ;;
    14) echo "docs structure (row D3: sizes, log law, live links)" ;;
    pc) echo "panic catalog coverage (W.R21)" ;;
    eo) echo "the exit-oracle lint (every fixture judged by pins)" ;;
    tb) echo "the tool batteries (c_shadow_lint + modernize_loops + loop_audit + fmt_compare + handtail_census + stdcov)" ;;
    tw) echo "the tool self-tests (cap rows + exit-oracle-lint rows + the prelude embed + the selfcli collision/crlf/debug/warn/dropext quintet)" ;;
    sc) echo "the coverage instruments (spec_cov --expect + the panic_cov self-test)" ;;
    15) echo "native ring CI form (--skip-child: legs 1+3+4 over the parked child)" ;;
    15b) echo "child canary (N1.isl-lane: the parked child vs the interpreter)" ;;
    16) echo "the incremental pair (inc-pair over the parked child)" ;;
    17) echo "the lldb debug seat (N1.d2: breakpoints by name and by line)" ;;
    ns) echo "the ELF demo smoke (the writer's fixture family, both ISAs)" ;;
    fb) echo "fmt behavior + surface preservation: instrument battery + run/fmt comparison (W.R19 D1)" ;;
    b0) echo "the budget benches (n-body + json, phase-perf §2)" ;;
    *) return 1 ;;
    esac
}

leg_selected() {
    # RHO_GATE_ONLY wins over the tier (the iteration affordance);
    # otherwise the leg's tier must be paid for
    if [ -n "$ONLY" ]; then
        case ",$ONLY," in *",$1,"*) return 0 ;; *) return 1 ;; esac
    fi
    [ "$(leg_tier "$1")" -le "$TIER" ]
}

# the skip reason: the tier when the tier is what withheld it, the
# selection otherwise (a leg can sit under the tier and still not
# be named in RHO_GATE_ONLY — the reason must not lie)
skip_reason() {
    if [ -n "$ONLY" ] || [ "$(leg_tier "$1")" -le "$TIER" ]; then
        echo "not selected (RHO_GATE_ONLY)"
    else
        echo "tier $(leg_tier "$1")"
    fi
}

run_body() {
    case "$1" in
    1) leg_1 ;; 2) leg_2 ;; 2b) leg_2b ;; 2c) leg_2c ;; 2r) leg_2r ;;
    2i) leg_2i ;; 2j) leg_2j ;; 2k) leg_2k ;; 2l) leg_2l ;; 2m) leg_2m ;;
    2n) leg_2n ;; 2o) leg_2o ;; 2p) leg_2p ;; 2q) leg_2q ;; 2s) leg_2s ;;
    2d) leg_2d ;; 2f) leg_2f ;; 2g) leg_2g ;; 2e) leg_2e ;;
    2kl) leg_2kl ;; 2jc) leg_2jc ;; 2mx) leg_2mx ;; 2h) leg_2h ;;
    3) leg_3 ;; 4) leg_4 ;; 5) leg_5 ;; 6) leg_6 ;;
    6b) leg_6b ;; 6c) leg_6c ;; 7) leg_7 ;; 8) leg_8 ;;
    9) leg_9 ;; 9c) leg_9c ;; 9b) leg_9b ;;
    10) leg_10 ;; 11) leg_11 ;; 12) leg_12 ;; 13) leg_13 ;; 14) leg_14 ;;
    pc) leg_pc ;;
    eo) leg_eo ;;
    tb) leg_tb ;;
    tw) leg_tw ;;
    sc) leg_sc ;;
    15) leg_15 ;; 15b) leg_15b ;; 16) leg_16 ;; 17) leg_17 ;;
    ns) leg_ns ;; fb) leg_fb ;; b0) leg_b0 ;;
    *) fail "no body for leg $1" ;;
    esac
}

EXECUTED=""
run_leg() {
    _id=$1
    case " $LEG_IDS " in
      *" $_id "*) ;;
      *) fail "unknown leg id '$_id' (RHO_GATE_LIST=1 prints the registry)" ;;
    esac
    _t=$(leg_tier "$_id") || fail "no tier for $_id"
    if leg_selected "$_id"; then
        leg "$_id" "$(leg_desc "$_id")"
        _t0=$(date +%s)
        run_body "$_id"
        EXECUTED="$EXECUTED $_id"
        printf '   [%s %ss]\n' "$_id" "$(( $(date +%s) - _t0 ))"
    else
        printf '== gate %s: SKIP (%s) — %s\n' "$_id" "$(skip_reason "$_id")" "$(leg_desc "$_id")"
    fi
}

# the parallel group (W.R20c): independent legs, each in its own
# subshell with its own log; the report stays sequential (the logs
# cat in order after each wave). Wave width four — the 2b wave law's
# own measured-safe width for concurrent compiler-shaped processes
# on the 12-core dev host
PAR_LOGS=""
run_group() {
    _want=""
    for _id in "$@"; do
        leg_selected "$_id" && _want="$_want $_id"
    done
    [ -n "$_want" ] || {
        for _id in "$@"; do
            printf '== gate %s: SKIP (%s) — %s\n' "$_id" "$(skip_reason "$_id")" "$(leg_desc "$_id")"
        done
        return 0
    }
    command -v wasmtime >/dev/null 2>&1 \
        || fail "wasmtime missing (required dev dep)"
    set -- $_want
    while [ $# -gt 0 ]; do
        _wave=""; _n=0
        for _id in "$@"; do
            [ $_n -eq 4 ] && break
            ( run_leg "$_id" ) > "/tmp/gate-par-$_id.log" 2>&1 &
            _wave="$_wave $_id:$!"
            shift; _n=$((_n + 1))
        done
        for _pair in $_wave; do
            _pid=${_pair##*:}; _wid=${_pair%%:*}
            if wait "$_pid"; then
                EXECUTED="$EXECUTED $_wid"
                cat "/tmp/gate-par-$_wid.log"
            else
                cat "/tmp/gate-par-$_wid.log"
                fail "leg $_wid went red (parallel group)"
            fi
        done
    done
}

# ---- the shared self module (W.R20a) ----------------------------------------------------
# nine sandbox legs built this same module independently — one
# build, copied into every sandbox. The bytes are provably
# identical across the group by construction (one source, one
# compiler, deterministic emission)
MOD=/tmp/gate-selfmod.wasm
build_selfmod() {
    cap 90 ./build/rho build libs/compiler/zz_selfcli.rho -g -o "$MOD" \
        || fail "the shared self module build"
}

# the sandbox scaffold: one mktemp'd tree per leg, the std tree +
# fixture + shared module staged in, the request channel private by
# construction (nothing near build/selfcli.txt is touched)
sandbox_init() { # $1 = log label, $2 = fixture path
    SBX=$1
    SBX_FIX=$2
    FST=$(mktemp -d "/tmp/gate-$SBX.XXXXXX") || fail "$SBX mktemp"
    mkdir -p "$FST/build" "$FST/tests/ir"
    cp -r std "$FST"/ || { rm -rf "$FST"; fail "$SBX std copy"; }
    cp "$SBX_FIX" "$FST/tests/ir/" || { rm -rf "$FST"; fail "$SBX fixture copy"; }
    cp "$MOD" "$FST/mod.wasm" || { rm -rf "$FST"; fail "$SBX module copy"; }
}

# one build through the shared module: the request row names the
# fixture by its staged path, the artifact must land non-empty
sandbox_build() { # $1 = canonical target (spec §7's closed table, W.R20)
    printf 'build\ntests/ir/%s\nTARGET:%s\n' "$(basename "$SBX_FIX")" "$1" \
        > "$FST/build/selfcli.txt"
    ( cd "$FST" && cap 300 wasmtime run --dir . mod.wasm >/dev/null 2>&1 ) \
        || { rm -rf "$FST"; fail "$SBX build: $1"; }
    # the artifact suffix renders the identifier's slash as a hyphen
    case "$1" in
        darwin/arm64) suf="darwin-arm64" ;;
        linux/arm64)  suf="linux-arm64" ;;
        linux/amd64)  suf="linux-amd64" ;;
        *) { rm -rf "$FST"; fail "$SBX build: unknown target $1"; } ;;
    esac
    [ -s "$FST/tests/ir/$(basename "$SBX_FIX" .rho).$suf" ] \
        || { rm -rf "$FST"; fail "$SBX artifact missing: $1"; }
}

# the wasm round (no TARGET row in the request)
sandbox_build_wasm() {
    printf 'build\ntests/ir/%s\n' "$(basename "$SBX_FIX")" > "$FST/build/selfcli.txt"
    ( cd "$FST" && cap 300 wasmtime run --dir . mod.wasm >/dev/null 2>&1 ) \
        || { rm -rf "$FST"; fail "$SBX build: wasm"; }
}

# the ELF twins' docker preflight (the smokes' own law: a missing
# docker or image is a SKIP, never a red)
docker_ready() {
    command -v docker >/dev/null 2>&1 \
        && docker image inspect docker.m.daocloud.io/library/alpine:3.20 >/dev/null 2>&1
}

# ---- 1: pure-source rebuild + selftest -----------------------------------------------
leg_1() {
    # THE RING GUARD (the session-186 law, structural now): the
    # ring's legs 3+4 reuse build/rho and build/rho-self AFTER the
    # child parks — a mid-flight rebuild poisons the mirror compares
    # even when the C sources are clean. Wait for the park, or fly
    # the other legs alone (RHO_GATE_ONLY without 1)
    if [ "${RHO_GATE_ALLOW_RING:-}" != 1 ] \
        && { pgrep -f 'tools/native_ring\.sh' >/dev/null 2>&1 \
             || pgrep -f 'build/rho run .*zz_selfcli\.rho' >/dev/null 2>&1; }; then
        fail "a native ring flight is live — a rebuild mid-flight poisons its later legs (RHO_GATE_ALLOW_RING=1 to override)"
    fi
    # the ship-file litter sweep rides BETWEEN run families only
    # (ships_sweep.sh's own law: the wave's absent record is a loud
    # refusal, so never sweep mid-flight — the gate's start is
    # between-families by construction)
    ./tools/ships_sweep.sh -q
    # THE HUNG-LEFTOVER WATCH (session 198's two finds: seven
    # wasmtime children hung 13-14 days, then two native42.darwin-arm64
    # artifacts SPINNING ~2 cores for 12 days in a dead smoke's tmp —
    # both invisible until someone read ps, the second poisoning the
    # wall baselines). Report only, never kill: the operator decides,
    # the wall numbers carry the honest load note. A test process
    # older than a day is a leftover by definition — no legit leg
    # runs that long
    _old=""
    for _pid in $(pgrep -f 'wasmtime run|native[0-9]+.*(mac-arm64|darwin-arm64)|/tmp/e2[0-9a-z]*/m[0-9]+/' 2>/dev/null); do
        _et=$(ps -o etime= -p "$_pid" 2>/dev/null | tr -d ' ')
        case "$_et" in *-*) _old="$_old $_pid($_et)";; esac
    done
    [ -z "$_old" ] || printf '  WARNING: hung test-process leftovers (older than a day, killing is the operator'"'"'s call):%s\n' "$_old"
    cap 600 make clean >/dev/null || fail "clean"
    cap 600 make >/dev/null || fail "build"
    cap 600 ./build/rho --selftest > /tmp/gate-selftest.log 2>&1 \
        || { tail -3 /tmp/gate-selftest.log; fail "selftest"; }
    grep -q "0 failed" /tmp/gate-selftest.log || fail "selftest summary"
}

# ---- 2: the suites + corpus ----------------------------------------------------------
leg_2() {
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
}

# ---- 2b: the self compiler's white-box blocks (H1.1+) ---------------------------------
# the ported battery lives in the facade; legs 4/5 only COMPILE the
# libs — this leg is the one that RUNS them (eleven files now:
# ten batteries + kernel_battery; selfrun alone is 235s unloaded)
# build/ck is the interpreted battery's own harness dependency:
# the battery's store rows WRITE build/ck (the interpreted io
# seat can, but the interpreted mkdir cannot CREATE a directory
# — refusal-by-value off the native seats), so the gate is the
# harness the battery's comment named ("the harness made it"),
# structurally now: leg 1's make clean keeps build/ck by name (the
# check-cache store law), and without this mkdir the ckcache battery
# dies at its first wipe row — a standing red from C-2b to the
# store-directory law (found session 104, proven by running the
# battery on a clean tree)
leg_2b() {
    mkdir -p build/ck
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
    # manual runs alone). W.runner cut 4: the blocks ride the
    # RHO_TEST_RUNNER knob (wasmtime default; the interp pins —
    # fuel rows, concurrent cases, the shim-import family — route
    # back to the interpreter per case), so the wave's wall is the
    # interp-pinned minority plus the self-compiler compile, not
    # the interpreted self-compiler execution; the wave shape and
    # the caps stay (the honest worst case)
    KBAT="libs/compiler/battery_*.rho libs/compiler/kernel_battery.rho"
    # session 181: THE SELFRUN SOLO LAW — battery_selfrun_floor holds
    # the heaviest interpreted pools of the set (it drives the self
    # compiler's own floor tests) and its wave margin died TWICE at
    # the same block under 4-way parallel load (45/45 green alone,
    # zero FAILs — the session-58 class again, the margin thinner
    # after the tree's module count grew); it flies its own wave
    {
        tot=0; pass=0
        # session 205: battery_native_v6 joins the solo slot — its
        # whole-file wall is 2m11s solo but the 4-way wave's
        # contention (the monster native builds of its wave-mates
        # paging against it) stretched it past the 550s shared cap
        # and the wave read a truncated log as a red; the solo-first
        # order keeps the machine-freshest slots for the two files
        # whose weight demands them
        HEAVY="libs/compiler/battery_selfrun_floor.rho libs/compiler/battery_native_v6.rho"
        REST=""
        for bf in $KBAT; do
            case " $HEAVY " in
              *" $bf "*) continue ;;
            esac
            REST="$REST $bf"
        done
        # the heavy file flies FIRST (the machine is freshest at
        # the leg's start — the weak-block tail's memory spike
        # survived every fresh-machine solo and died under
        # post-wave pressure three times; first-is-the-only-clean-slot)
        set -- $HEAVY $REST
        while [ $# -gt 0 ]; do
            wave=""
            n=0
            # the heavy file flies SOLO with a LONGER LEASH — its
            # weak-block tail holds a memory spike that dies under
            # post-wave pressure (three gate flights, the same block,
            # zero FAILs; every fresh-machine solo green) and crawls
            # past the shared 550s cap besides
            case " $HEAVY " in
              *" $1 "*)
                maxn=1
                hcap=1000
                ;;
              *)
                maxn=4
                hcap=550
                ;;
            esac
            for bf in "$@"; do
                [ $n -eq $maxn ] && break
                case " $HEAVY " in
                  *" $bf "*)
                    [ $maxn -gt 1 ] && break
                    ;;
                esac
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
    # W.ulc cut 3: the E2E family's flight harness joins the wave's
    # lane — the batteries judge the seat bytes and the band's
    # structural words, the fly judges the RUNS: six fixtures
    # (spawn/join/yield E2E, the recycling proof, the stale-join
    # refusal, the join-once law, the live-tasks exhaustion, the
    # death-outside backstop), each
    # flown five times and judged byte-stable on rc + stdout + the
    # named refusal text (the repeat-run invariant). Seconds each.
    # Cut 3's amd64 leg rides the same tail: the artifacts are
    # build-judged always, the runs join when a warm linux/amd64
    # lane exists (cold SKIPs; the exec law is the tier-2 smoke's).
    # THE CAP: 300 was the mac-only number; the amd64 leg doubled
    # the vehicle's in-process builds (12 through boot's interp,
    # the vehicle measured ~7 min of the landing-day fly's ~7.5-min
    # wall, the exec legs 11 s) — the cap rides the measured whole.
    cap 600 sh tools/ulc_e2e_fly.sh 5 \
        || fail "leg 2b: the ulc E2E family (tools/ulc_e2e_fly.sh)"
    echo "ulc E2E family: six fixtures, five byte-stable runs each"
}

# ---- 2c: self-built modules validate (the kernel-template law) --------------------------
leg_2c() {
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
}

# ---- 2r: every test program's BOOT-BUILT module validates (session 154) -----------------
leg_2r() {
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
        echo "  $vn artifacts validate"
    else
        echo "  (wasm-validate absent — skipped)"
    fi
}

# ---- 2i: the split-frame E2E (session 92) ----------------------------------------------
# native96 is the 34KB-frame fixture (4284 slots past the old
# STR/LDR imm12 ceiling; the far seat through x28 is the law that
# lifted it). The interpreted battery cannot carry the row — one
# build of the 8.6k-line fixture runs minutes under rho run — but
# the self MODULE on the wasmtime road does each build in seconds,
# and the module IS the self compiler with the edited isel: the
# lane pins the law at the very seat it changed.
leg_2i() {
    sandbox_init farseat tests/ir/native96.rho
    for tgt in darwin/arm64 linux/amd64 linux/arm64; do
        sandbox_build "$tgt"
    done
    sandbox_build_wasm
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
d = open('$FST/tests/ir/native96.darwin-arm64', 'rb').read()
n = d.count(struct.pack('<I', 0x8b3c63fc))
assert n > 100, 'far seat missing: %d' % n
print('  far-seat adds in the mac artifact:', n)
" || { rm -rf "$FST"; fail "farseat far-seat scan"; }
    rm -rf "$FST"
}

# ---- 2j: the landing + slot far seat E2E (session 136) ----------------------------------
# native97 is the 34KB-frame fixture with spilled args on BOTH
# sides of the window: monster17 takes 17 GPR params (9 past
# x0..x7 — the CALLEE's landing reads) and monster_caller keeps a
# monster crowd live, derives 17 args LAST (the frame's top slots
# — the CALLER's S-compensated slot reads), both past the LDR
# imm12 reach and seated through the x28 register-offset loads.
# The mac leg EXECS the artifact (tier 1): the correctness proof —
# a wrong far read lands wrong args and the oracle line drifts
leg_2j() {
    sandbox_init landseat tests/ir/native97.rho
    for tgt in darwin/arm64 linux/amd64 linux/arm64; do
        sandbox_build "$tgt"
    done
    sandbox_build_wasm
    [ -s "$FST/tests/ir/native97.wasm" ] \
        || { rm -rf "$FST"; fail "landseat wasm artifact missing"; }
    # the far-seat scan is validation (tier 0): the callee's landing
    # reads and the caller's slot reads (ldr x11,[sp,x28], the word
    # pinned against the system assembler — 9 spilled params each
    # side at minimum)
    python3 -c "
import struct
d = open('$FST/tests/ir/native97.darwin-arm64', 'rb').read()
n = d.count(struct.pack('<I', 0xF87C6BEB))
assert n >= 18, 'far seats missing: %d' % n
print('  landing far-seat reads in the mac artifact:', n)
" || { rm -rf "$FST"; fail "landseat far-seat scan"; }
    if tier_ge 1; then
        # the oracle: the wasm road's own output; then EXECS to the
        # oracle line — the correctness proof end to end
        oracle=$( cd "$FST" && cap 60 wasmtime run tests/ir/native97.wasm 2>/dev/null )
        [ "$oracle" = "landing r=1270799" ] \
            || { rm -rf "$FST"; fail "landseat oracle drift: '$oracle'"; }
        chmod +x "$FST/tests/ir/native97.darwin-arm64"
        got=$( cap 30 "$FST/tests/ir/native97.darwin-arm64" 2>/dev/null )
        [ "$got" = "$oracle" ] \
            || { rm -rf "$FST"; fail "landseat exec drift: '$got' != '$oracle'"; }
    else
        echo "  (exec rows SKIP (tier 1): the oracle + the mac exec)"
    fi
    rm -rf "$FST"
}

# ---- 2k: the env shim-parity E2E (session 136) -----------------------------------------
# native105 is the env family's fixture: std.process's args/
# environ answer EMPTY on every seatless road (the interpreter's
# own deterministic shim — the native roads' law now too). The
# wasm road keeps the real externs (host-dependent run, pinned
# nowhere); the mac artifact EXECS deterministically under the
# shim: 'args 0 environ 0' (tier 1)
leg_2k() {
    sandbox_init envshim tests/ir/native105.rho
    for tgt in darwin/arm64 linux/amd64 linux/arm64; do
        sandbox_build "$tgt"
    done
    if tier_ge 1; then
        # THE NATIVE ENV SEAT (2026-11-09) + THE ARGS TWIN (session
        # 140's correction): mac answers the REAL env and the REAL
        # argv — env -i prints the environ half empty (the parity
        # law's own half) while argv keeps the platform convention
        # WHOLE (WASI's own shape, the wasm road's probe): argv[0]
        # is the program's path, so 'args 1 environ 0'
        chmod +x "$FST/tests/ir/native105.darwin-arm64"
        got=$( cap 30 env -i "$FST/tests/ir/native105.darwin-arm64" 2>/dev/null )
        [ "$got" = "args 1 environ 0" ] \
            || { rm -rf "$FST"; fail "envshim exec drift: '$got'"; }
    else
        echo "  (exec rows SKIP (tier 1): the env -i parity exec)"
    fi
    rm -rf "$FST"
}

# ---- 2l: the native readdir seat E2E (session 136) ---------------------------------------
# native106 is the readdir family's fixture: std.fs's read_dir on
# the mac native road through k.open_dir + k.getdents. The listed
# dir is the tree's own std/ (identical beside every runner); TWO
# NEGATIVE rows beside the count (a missing dir and a FILE read as
# a dir): the errno TEXT diverges by host number system (the
# registered divergence), only the branch shape is pinned
leg_2l() {
    sandbox_init readdir tests/ir/native106.rho
    for tgt in darwin/arm64 linux/amd64 linux/arm64; do
        sandbox_build "$tgt"
    done
    want=$( printf 'n=16 io=1 fs=1 proc=1\nneg1=e\nneg2=e' )
    if tier_ge 1; then
        chmod +x "$FST/tests/ir/native106.darwin-arm64"
        got=$( cd "$FST" && cap 30 ./tests/ir/native106.darwin-arm64 2>/dev/null )
        [ "$got" = "$want" ] \
            || { rm -rf "$FST"; fail "readdir exec drift: '$got'"; }
    else
        echo "  (exec rows SKIP (tier 1): the read_dir oracle exec)"
    fi
    # THE ELF TWINS' LIVE SEAT: the same oracle under docker (tier
    # 2). NOTE the osxfs law: the docker-desktop bind mount answers
    # EINVAL to O_DIRECTORY and the seats open O_RDONLY plain
    # (getdents64 itself reports ENOTDIR, so the error surface is
    # unchanged on real linux)
    if tier_ge 2 && docker_ready; then
        chmod +x "$FST/tests/ir/native106.linux-arm64" "$FST/tests/ir/native106.linux-amd64"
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
    elif tier_ge 2; then
        echo "  (docker unavailable — the ELF exec rows SKIP, the smoke's own law)"
    else
        echo "  (the docker twins SKIP (tier 2))"
    fi
    rm -rf "$FST"
}

# ---- 2m: the arg-window bundle E2E (session 136's fourth find) ---------------------------
# native108 is the bundle law's fixture: the 18-field state as
# ONE bundled reference — a single lane, no window — builds on
# every native road and the mac artifact EXECS '125' (tier 1;
# native107 is the LANE-counting refusal twin, pinned refusal-side
# in battery_native_v4)
leg_2m() {
    sandbox_init argwin tests/ir/native108.rho
    for tgt in darwin/arm64 linux/amd64 linux/arm64; do
        sandbox_build "$tgt"
    done
    if tier_ge 1; then
        chmod +x "$FST/tests/ir/native108.darwin-arm64"
        got=$( cap 30 "$FST/tests/ir/native108.darwin-arm64" 2>/dev/null )
        [ "$got" = "125" ] \
            || { rm -rf "$FST"; fail "argwin exec drift: '$got'"; }
    else
        echo "  (exec rows SKIP (tier 1): the bundle oracle exec)"
    fi
    rm -rf "$FST"
}

# ---- 2n: the fuse adjacency E2E (the child walker crash's fix) ---------------------------
# native111 is the fuse-adjacency law's fixture: a compare whose
# brif consumer sits beyond a CALL must materialize its verdict —
# the fused flags die at every intervening instruction. The mac
# artifact EXECS the wasm oracle line: 'eq:1 ne:1' (tier 1)
leg_2n() {
    sandbox_init fuseadj tests/ir/native111.rho
    for tgt in darwin/arm64 linux/amd64 linux/arm64; do
        sandbox_build "$tgt"
    done
    if tier_ge 1; then
        chmod +x "$FST/tests/ir/native111.darwin-arm64"
        got=$( cap 30 "$FST/tests/ir/native111.darwin-arm64" 2>/dev/null )
        [ "$got" = "eq:1 ne:1" ] \
            || { rm -rf "$FST"; fail "fuseadj exec drift: '$got'"; }
    else
        echo "  (exec rows SKIP (tier 1): the fuse oracle exec)"
    fi
    rm -rf "$FST"
}

# ---- 2o: the A-class RC elision E2E (the restored fixture) ------------------------------
# native112 is the A-class row's Ref shape: all four roads build
# through the self compiler (wasmtime), and the mac artifact EXECS
# the wasm road's oracle byte-for-byte (tier 1) — a racing interior
# drop prints zeros (the allocator-exception law's wrong-answer
# oracle)
leg_2o() {
    sandbox_init aclass tests/ir/native112.rho
    for tgt in darwin/arm64 linux/amd64 linux/arm64; do
        sandbox_build "$tgt"
    done
    sandbox_build_wasm
    [ -s "$FST/tests/ir/native112.wasm" ] \
        || { rm -rf "$FST"; fail "aclass wasm artifact missing"; }
    if tier_ge 1; then
        ( cd "$FST" && cap 30 wasmtime run tests/ir/native112.wasm > oracle.txt 2>/dev/null )
        chmod +x "$FST/tests/ir/native112.darwin-arm64"
        cap 30 "$FST/tests/ir/native112.darwin-arm64" > "$FST/got.txt" 2>/dev/null
        cmp -s "$FST/oracle.txt" "$FST/got.txt" \
            || { rm -rf "$FST"; fail "aclass exec drift (mac vs wasm oracle)"; }
    else
        echo "  (exec rows SKIP (tier 1): the wasm oracle + the mac exec)"
    fi
    rm -rf "$FST"
}

# ---- 2p: the native env seat E2E (the RHO_FUEL lever's lane) ----------------------------
# native113 is THE NATIVE ENV SEAT's fixture: std.process.environ
# answers the REAL process environment on the mac road. Two
# deterministic execs (tier 1): 'env -i' prints the shim-parity
# line ('n=0 fuel=none'), and 'env -i RHO_FUEL=…' prints 'n=1
# fuel=…' — the exact lane the runner's case_fuel_of reads. The
# wasm road's RUN is host-dependent and pinned nowhere; the ELF
# roads' docker twins ride tier 2
leg_2p() {
    sandbox_init envseat tests/ir/native113.rho
    for tgt in darwin/arm64 linux/amd64 linux/arm64; do
        sandbox_build "$tgt"
    done
    if tier_ge 1; then
        chmod +x "$FST/tests/ir/native113.darwin-arm64"
        got=$( cap 30 env -i "$FST/tests/ir/native113.darwin-arm64" 2>/dev/null )
        [ "$got" = "n=0 fuel=none" ] \
            || { rm -rf "$FST"; fail "envseat empty-env drift: '$got'"; }
        got2=$( cap 30 env -i RHO_FUEL=68719476736 "$FST/tests/ir/native113.darwin-arm64" 2>/dev/null )
        [ "$got2" = "n=1 fuel=68719476736" ] \
            || { rm -rf "$FST"; fail "envseat fuel drift: '$got2'"; }
        # the edge probe: a 4KiB value beside an empty one — the
        # sizes' byte sum and the get loop's copy cross page-shaped
        # buffers
        LV=$( printf 'x%.0s' $(seq 1 4096) )
        got3=$( cap 30 env -i "LONG=$LV" "EMPTY=" RHO_FUEL=7 "$FST/tests/ir/native113.darwin-arm64" 2>/dev/null )
        [ "$got3" = "n=3 fuel=7" ] \
            || { rm -rf "$FST"; fail "envseat edge drift: '$got3'"; }
    else
        echo "  (exec rows SKIP (tier 1): the env seat's three deterministic execs)"
    fi
    # THE ELF TWINS' LIVE SEAT (the head's own capture — the _start
    # stack block walked into the bss cells): the same env -i pair
    # under docker (tier 2)
    if tier_ge 2 && docker_ready; then
        chmod +x "$FST/tests/ir/native113.linux-arm64" "$FST/tests/ir/native113.linux-amd64"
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
    elif tier_ge 2; then
        echo "  (docker unavailable — the ELF env rows SKIP, 2l's own law)"
    else
        echo "  (the docker twins SKIP (tier 2))"
    fi
    rm -rf "$FST"
}

# ---- 2q: the args seat E2E (the argv twin riding the env capture) ----------------------
# native114 is the args family's fixture: './prog a b c' answers
# 'n=4 last=c' (argv[0] + three args, the last arg the
# path-independent witness); bare './prog' answers 'n=1' (the
# argv[0] row — the program's own name, shape-pinned by suffix).
# The interpreter line is 'n=0 last=none' (the shim); the wasm
# road's RUN is host-dependent and pinned nowhere
leg_2q() {
    sandbox_init argsseat tests/ir/native114.rho
    for tgt in darwin/arm64 linux/amd64 linux/arm64; do
        sandbox_build "$tgt"
    done
    if tier_ge 1; then
        chmod +x "$FST/tests/ir/native114.darwin-arm64"
        got=$( cap 30 "$FST/tests/ir/native114.darwin-arm64" a b c 2>/dev/null )
        [ "$got" = "n=4 last=c" ] \
            || { rm -rf "$FST"; fail "argsseat argv drift: '$got'"; }
        got2=$( cap 30 "$FST/tests/ir/native114.darwin-arm64" 2>/dev/null )
        case "$got2" in
            n=1\ last=*darwin-arm64) ;;
            *) { rm -rf "$FST"; fail "argsseat argv0 drift: '$got2'"; } ;;
        esac
    else
        echo "  (exec rows SKIP (tier 1): the argv oracle execs)"
    fi
    # THE ELF TWINS' LIVE SEAT: './prog a b c' answers the same
    # 'n=4 last=c' under docker (the head's stack-block capture)
    if tier_ge 2 && docker_ready; then
        chmod +x "$FST/tests/ir/native114.linux-arm64" "$FST/tests/ir/native114.linux-amd64"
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
    elif tier_ge 2; then
        echo "  (docker unavailable — the ELF argv rows SKIP, the smoke's own law)"
    else
        echo "  (the docker twins SKIP (tier 2))"
    fi
    rm -rf "$FST"
}

# ---- 2s: the Drop dispatch seat (session 198) --------------------------------------------
# native74 is the managed slice-element walker E2E — the fixture whose
# k.release dispatch bound rode THE SHIFT-FLAG LAW's flight find: the
# bound's `cmp x10, #4096` encoded `#0, lsl #12` for a week (32d28d9b
# → the heal) and every mac-arm64 (the pre-rename spelling) Drop sat dead while every existing
# gate leg stayed green — the class had NO leg. This one watches the
# encoding itself: the healed bound word (subs xzr, x10, #1, lsl #12
# = 0xF140055F) must appear, the dead form (imm12 = 0 under the flag,
# 0xF140015F — unreachable from the healed encoder, which only sets
# bit 22 with a nonzero quotient) must not. A register-seat refactor
# of the bound re-pins the word consciously, like every byte pin.
leg_2s() {
    sandbox_init dropseat tests/ir/native74.rho
    sandbox_build darwin/arm64
    python3 -c "
import struct
d = open('$FST/tests/ir/native74.darwin-arm64', 'rb').read()
fixed = d.count(struct.pack('<I', 0xF140055F))
dead = d.count(struct.pack('<I', 0xF140015F))
assert fixed >= 1, 'healed dispatch bound missing: %d' % fixed
assert dead == 0, 'dead compare-vs-zero-bound present: %d' % dead
print('  dispatch bound words: healed %d, dead 0' % fixed)
" || { rm -rf "$FST"; fail "dropseat encoding scan"; }
    if tier_ge 1; then
        # the walker oracle: the drops in the wasm lane's own order
        # (the smoke's leg-4 pins, exec'd here on the host)
        chmod +x "$FST/tests/ir/native74.darwin-arm64"
        got=$( cap 30 "$FST/tests/ir/native74.darwin-arm64" 2>/dev/null )
        [ "$got" = "d3
d2
d1
d7
ok74
d10
d11" ] || { rm -rf "$FST"; fail "dropseat exec drift: '$(printf '%s' "$got" | tr '\n' ' ')'"; }
        echo "  the walker oracle answers whole (drops in wasm's order, exit 42)"
    else
        echo "  (exec row SKIP (tier 1): the walker oracle execs)"
    fi
    rm -rf "$FST"
}

# ---- 2d: self re-hosts its suites under its own runner (H1.22) --------------------------
# THE BATCH FORM (W.R20 2d's fanout, tools/selfcli_batch.sh): the
# floor's re-host rows ride runner.test_paths in at most four in-process
# chunks — one interpreter per chunk instead of one request per test
# (each request paid the ~1.6s parse-and-link floor, and all of them
# serialized on the shared channel's lock), the capped monster rows fly
# as single-file chunks so the wave's wall is the monster itself. The
# request channel keeps its one honest row: the differential run pair
# at the bottom still goes through the wrapper, so wrapper + lock +
# build/selfcli.txt stay under test (H1.22's own cell).
leg_2d() {
    cap 60 make build/rho-self >/dev/null || fail "rho-self build"
    # the machinery's own battery rides the leg (the fb law: the tool's
    # rows fly before the leg depends on the tool)
    cap 240 sh tools/selfcli_batch_test.sh > /tmp/gate-2d-battery.log 2>&1 \
        || { tail -5 /tmp/gate-2d-battery.log; fail "selfcli batch battery"; }
    . tools/selfcli_batch.sh
    batch_emit_driver || fail "rehost driver emit"
    mkdir -p /tmp/gate-rehost
    if batch_chunk tests/self/floor.txt /tmp/gate-rehost; then
        rehost_want=$(grep -e '^[[:space:]]*[^#[:space:]]' tests/self/floor.txt \
            | sed -e 's/[[:space:]]*$//' | grep -c '_test\.rho$')
        if batch_fly /tmp/gate-rehost; then
            rehost_n=$REHOST_BATCH_SUMMARY
            batch_cleanup_driver
        else
            rehost_rc=$?
            batch_cleanup_driver
            [ "$rehost_rc" -eq 6 ] && tail -5 /tmp/gate-rehost/chunk.*.log
            fail "rehost batch red (rc=$rehost_rc — the wedge locator rides /tmp/gate-rehost)"
        fi
    else
        batch_cleanup_driver
        fail "rehost chunking (the floor's test half)"
    fi
    [ "$rehost_n" = "$rehost_want" ] \
        || fail "rehost count drift ($rehost_n/$rehost_want)"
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
    echo "  re-host: $rehost_n file cases green (batched) + run row identical"
}

# ---- 2f: the self determinism canary (H1.23) --------------------------------------------
leg_2f() {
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
}

# ---- 2g: the symbol policy + --emit-wat through rho-self (H1.23) ------------------------
leg_2g() {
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
    # P8 lever 4 cut d's buy-back: the -g policy through the
    # write+exit TWIN itself (no --emit-wat — the twin road every
    # plain/-g/--export build rides), then --export's whole face:
    # the refusal names the fn and writes nothing, a real export
    # lands in the artifact's export section, and a no-g app
    # artifact resolves a MODULE fn through the cut b snapshot's
    # bare->ir fallback (there the marking walk never ran, so the
    # first match loop sees IR names only — the fallback is the
    # only reader that can answer)
    cap 120 ./build/rho-self build testdata/sym/lib.rho -g \
        > /dev/null 2>&1 || fail "rho-self build lib -g (the twin road)"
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
assert "helper" in names, "-g via the twin lost the pub fn name: %r" % names
assert "hidden" in names, "-g via the twin lost the private fn name: %r" % names
' || fail "the twin-road -g artifact's name section violates the policy"
    rm -f testdata/sym/lib.wasm
    out=$(cap 120 ./build/rho-self build testdata/sym/lib.rho --export=missing 2>&1); rc=$?
    [ "$rc" = 1 ] || fail "--export refusal rc=$rc, want 1 ($out)"
    case "$out" in
      *"--export: 'missing' is not an emitted fn"*) : ;;
      *) fail "the export refusal does not name the fn: $out" ;;
    esac
    [ -f testdata/sym/lib.wasm ] && fail "the refused --export wrote an artifact"
    cap 120 ./build/rho-self build testdata/sym/lib.rho --export=helper \
        > /dev/null 2>&1 || fail "rho-self build lib --export=helper"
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
exps = []
while i < len(d):
    sid=d[i];i+=1
    size,i=uleb(d,i)
    if sid==7:
        j=i
        cnt,j=uleb(d,j)
        for k in range(cnt):
            nl,j=uleb(d,j)
            nm=d[j:j+nl].decode();j+=nl
            _,j=uleb(d,j+1)
            exps.append(nm)
        break
    i+=size
assert "helper" in exps, "--export=helper missing from the export section: %r" % exps
' || fail "the --export face lost its export"
    cap 120 ./build/rho-self build testdata/sym_app.rho --export=helper \
        > /dev/null 2>&1 || fail "rho-self build app --export=helper (the bare->ir fallback)"
    python3 -c '
import sys
d = open("testdata/sym_app.wasm","rb").read()
i = 8
def uleb(d, i):
    r=0;s=0
    while True:
        b=d[i];i+=1;r|=(b&127)<<s
        if not(b&128):break
        s+=7
    return r,i
exps = []
while i < len(d):
    sid=d[i];i+=1
    size,i=uleb(d,i)
    if sid==7:
        j=i
        cnt,j=uleb(d,j)
        for k in range(cnt):
            nl,j=uleb(d,j)
            nm=d[j:j+nl].decode();j+=nl
            _,j=uleb(d,j+1)
            exps.append(nm)
        break
    i+=size
assert "helper" in exps, "the bare->ir fallback lost the module fn export: %r" % exps
' || fail "the --export fallback lost the module fn"
    rm -f testdata/sym_app.wasm
    cap 120 ./build/rho-self build testdata/sym_app.rho > /dev/null 2>&1 \
        || fail "rho-self build app"
    python3 -c '
d = open("testdata/sym_app.wasm","rb").read()
head = b"\x04name\x01"
assert head not in d, "cli artifact carries a name section"
' || fail "the cli artifact carries names"
    rm -f testdata/sym/lib.wasm testdata/sym/lib.wat testdata/sym_app.wasm
    echo "  name sections per policy + the wat dump sections present + the twin-road -g/--export faces"
}

# ---- 2e: the mirror formats its own source (H1.21) --------------------------------------
# THE BATCH FORM (W.R20b): one interpreter process per CHUNK — the
# old leg paid the ~2.1s parse-and-link floor twice per file (~12.5
# min over the tree); the floor now rides the chunk. The fixpoint
# law is unchanged and whole inside driver.fmt_file: parse, print,
# re-parse the output, print again, byte-compare (a second PROCESS
# adds nothing to a deterministic parser). Each file is named on
# its own line before it formats — the progress line is the wedge
# locator. Measured: the whole 178-file tree fits one 2^36 budget;
# chunks of 45 in four lanes land the same verdict in well under a
# minute
leg_2e() {
    cat > libs/compiler/zz_gate_fmt.rho <<'DRV'
use driver;
use std.io;
use std.text;

const manifest: string = "";

fn main() -> i32 {
  let src = match io.read_file(manifest) {
    Result.Ok(s) => s,
    Result.Err(e) => {
      printf("manifest read: {}\n", e);
      return 1;
    },
  };
  let rows = text.lines(src);
  let mut i: usize = 0;
  let mut bad: usize = 0;
  while i < rows.len() {
    let sp = rows.get(i).get();
    let path = src[sp.0..sp.0 + sp.1];
    if len(path) == 0 {
      i = i + 1;
      continue;
    }
    printf("fmt {}\n", path);
    match driver.fmt_file(path) {
      Result.Ok(_) => {},
      Result.Err(e) => {
        printf("FMT FAIL: {}: {}\n", path, e);
        bad = bad + 1;
      },
    }
    i = i + 1;
  }
  printf("batch: {} files, {} failed\n", rows.len() as i32, bad as i32);
  if bad > 0 {
    return 1;
  }
  return 0;
}
DRV
    mkdir -p /tmp/gate-fmt
    : > /tmp/gate-fmt/all.txt
    # F7 (session 51): the two-star backend siblings ride too — the
    # old globs missed backends/{wasm,native}/*.rho entirely (a
    # coverage gap from the split era: new sibling files were never
    # fmt-checked by the gate)
    for f in libs/compiler/lib.rho libs/compiler/*/lib.rho \
             libs/compiler/*/*.rho libs/compiler/*/*/*.rho \
             std/*/lib.rho; do
        [ -f "$f" ] && printf '%s\n' "$f" >> /tmp/gate-fmt/all.txt
    done
    total=$(wc -l < /tmp/gate-fmt/all.txt | tr -d ' ')
    [ "$total" -gt 0 ] \
        || { rm -f libs/compiler/zz_gate_fmt.rho; fail "the 2e manifest is empty"; }
    rm -f /tmp/gate-fmt/chunk.*
    split -l 45 /tmp/gate-fmt/all.txt /tmp/gate-fmt/chunk.
    set -- /tmp/gate-fmt/chunk.*
    while [ $# -gt 0 ]; do
        wave=""
        n=0
        for c in "$@"; do
            [ $n -eq 4 ] && break
            cap 300 ./build/rho run libs/compiler/zz_gate_fmt.rho \
                --set manifest="$c" \
                > "/tmp/gate-fmt/$(basename "$c").log" 2>&1 &
            wave="$wave $!"
            shift
            n=$((n + 1))
        done
        for pid in $wave; do
            wait "$pid" || {
                grep -h 'FMT FAIL' /tmp/gate-fmt/chunk.*.log | head -5
                rm -f libs/compiler/zz_gate_fmt.rho
                fail "self fmt batch chunk went red"
            }
        done
    done
    files=0
    for l in /tmp/gate-fmt/chunk.*.log; do
        tail -1 "$l" | grep -q '^batch: [0-9][0-9]* files, 0 failed$' \
            || { grep 'FMT FAIL' "$l"; rm -f libs/compiler/zz_gate_fmt.rho; fail "self fmt fixpoint"; }
        files=$(( files + $(tail -1 "$l" | sed -n 's/^batch: \([0-9]*\) files.*/\1/p') ))
    done
    rm -f libs/compiler/zz_gate_fmt.rho
    [ "$files" = "$total" ] || fail "self fmt count drift ($files/$total)"
    echo "  self fmt: $files files at the fixpoint (batched, four lanes)"
    # W.R19 A2: the direct boot-vs-self printer comparison joins the
    # gate STRICT (the two-consumer law's cell-by-cell enforcement —
    # registered at D2's landing as "joins when A2 lands"). It rides
    # AFTER the fixpoint half: the census reuses the same gitignored
    # scratch driver name, so the two halves run serially by
    # construction (the tool header's own never-beside law).
    FMT_COMPARE_STRICT=1 cap 560 sh tools/fmt_compare.sh \
        || fail "printer comparison (STRICT): a divergence class is live"
    echo "  fmt compare: the printers agree on the whole set (STRICT)"
}

# ---- 2kl: the LSP seats (F6) -----------------------------------------------------------
leg_2kl() {
    mkdir -p /tmp/gate-lsp
    cap 120 python3 tools/lsp_e2e.py ./build/rho /tmp/gate-lsp \
        || fail "the LSP session drifted (tools/lsp_e2e.py)"
}

# ---- 2jc: the CLI contract's golden rows (F5) ------------------------------------------
leg_2jc() {
    cap 120 ./tools/cli_golden.sh \
        || fail "the CLI surface drifted (deliberate? regenerate tests/cli-golden.txt with tools/cli_golden.sh --regen in the same commit)"
}

# ---- 2mx: D2e cut 3's CROSS-MATRIX leg — the two native smokes, standalone ------
# The day's cross-target proof (the host builds every road the
# smokes seat: mac on the host, both ELF roads under docker; the
# dlnx body is standalone-safe — its own helper fallback).
# Docker-less hosts ride the SKIP rows (the smokes' own law)
leg_2mx() {
    mkdir -p /tmp/rho-gate-dylib /tmp/rho-gate-dlnx
    cap 560 sh tools/native_smoke_dylib.sh /tmp/rho-gate-dylib \
        || fail "the dylib smoke (the mac C lane: the artifact, the consumers C + Rust, the generated bindings)"
    cap 560 sh tools/native_smoke_dlnx.sh /tmp/rho-gate-dlnx \
        || fail "the dlnx smoke (both ELF roads under docker: the loader lanes, the variadic tail, the callback seat, the real-library row)"
}

# ---- 2h: the editor plugins ------------------------------------------------
leg_2h() {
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
}

# ---- 3: determinism canary -----------------------------------------------------------
leg_3() {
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
}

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
leg_4() {
    cap 400 sh -c '
bad=0
# THE LANES (W.R20b, leg 4s share): the serial leg paid the ~1.6s
# process floor per file over ~400 files (~10 min of wall); four
# lanes fly the same two loops together. The verdict is unchanged —
# every file still walks boot fmt alone; only the wall moves. The
# red file rides its lane output (the wedge locator law).
: > /tmp/gate-fmt-tierA.txt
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
         tests/robust/*_test.rho tools/*.rho examples/*/*.rho; do
    echo "$f" >> /tmp/gate-fmt-tierA.txt
done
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
: > /tmp/gate-fmt-tierB.txt
for f in libs/compiler/*.rho libs/compiler/*/*.rho libs/compiler/*/*/*.rho \
         libs/compiler/battery_*.rho libs/compiler/kernel_battery.rho \
         libs/compiler/zz_*.rho std/*/lib.rho tools/*.rho examples/*/*.rho; do
    # zz_gate_fmt.rho / zz_gate_rehost.rho are the legs'"'"' scratches
    # (gitignored, regenerated — tier A walks them, tier B skips
    # them: a half-written scratch must never read as drift)
    [ "$f" = libs/compiler/zz_gate_fmt.rho ] && continue
    [ "$f" = libs/compiler/zz_gate_rehost.rho ] && continue
    echo "$f" >> /tmp/gate-fmt-tierB.txt
done
fmt_lanes() {
    _mode=$1; _list=$2
    rm -f /tmp/gate-fmt-lane.$_mode.*
    awk -v p=/tmp/gate-fmt-lane.$_mode. \
        "{ print > (p (1 + (NR - 1) % 4)) }" "$_list"
    _pids=""
    for _l in 1 2 3 4; do
        [ -s /tmp/gate-fmt-lane.$_mode.$_l ] || continue
        # W.R20/I6: the batch verb — ONE process per lane, the
        # per-file verdict unchanged (fmt_core carries both modes;
        # --check IS the old tier-B cmp: the file must sit at its
        # fixpoint byte-for-byte). Failures name their paths on the
        # lane output; the lane rc is the verb rc.
        {
        case $_mode in
        a) ./build/rho --fmtbatch /tmp/gate-fmt-lane.$_mode.$_l ;;
        b) ./build/rho --fmtbatch --check /tmp/gate-fmt-lane.$_mode.$_l ;;
        esac
        } > /tmp/gate-fmt-lane.$_mode.$_l.out 2>&1 &
        _pids="$_pids $!"
    done
    _rc=0
    for _pid in $_pids; do wait "$_pid" || _rc=1; done
    cat /tmp/gate-fmt-lane.$_mode.[1234].out 2>/dev/null
    # THE FALSE-GREEN CATCH (the exit-0-tail-mask law, leg 4s own
    # shape): a lane that never flew — a naming drift between the
    # splitter and the walker, the class this leg nearly shipped —
    # must answer RED, not a fast green. The count read here is the
    # whole-walk line the verb itself prints (fmtbatch: walked N),
    # demanded from every lane that had files.
    _walked=0
    for _l in 1 2 3 4; do
        _w=$(sed -n "s/^fmtbatch: walked //p" /tmp/gate-fmt-lane.$_mode.$_l.out 2>/dev/null)
        if [ -s /tmp/gate-fmt-lane.$_mode.$_l ] && [ -z "$_w" ]; then
            echo "  lane $_l never flew"; _rc=1; continue
        fi
        _walked=$((_walked + ${_w:-0}))
    done
    _want=$(wc -l < "$_list" | tr -d " ")
    [ "$_walked" = "$_want" ] \
        || { echo "  lane walk drift ($_walked/$_want)"; _rc=1; }
    rm -f /tmp/gate-fmt-lane.$_mode.*
    [ $_rc = 0 ] || bad=1
}
# the battery rides BEFORE the walk (the fb law): a red row here
# is the leg red, never a silent walker change
sh tools/fmtbatch_test.sh || { echo "fmtbatch battery red"; bad=1; }
fmt_lanes a /tmp/gate-fmt-tierA.txt
fmt_lanes b /tmp/gate-fmt-tierB.txt
exit $bad' || fail "fmt fixpoint"
}

# ---- 5 + 6: the external legs --------------------------------------------------------
leg_5() {
    mkdir -p /tmp/gate-bin
    count=0
    if command -v wasm-validate >/dev/null 2>&1; then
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
                    --target=wasm32/wasi-threads -o "$b" >/dev/null 2>&1 \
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
}

leg_6() {
    if command -v wasmtime >/dev/null 2>&1; then
        cap 600 python3 tools/wasmtime_leg.py /tmp/gate-bin \
            || fail "wasmtime divergence (see above)"
    else
        echo "GATE FAIL: wasmtime missing (required dev dep)"
        exit 1
    fi
}

# ---- 6b: std.io across both runtimes --------------------------------------------------
leg_6b() {
    cap 120 sh tools/io_crossrt.sh || fail "std.io cross-runtime divergence"
}

# ---- 6c: std.fs across both runtimes (0.2.2 kernel wave) ------------------------------
leg_6c() {
    cap 120 sh tools/fs_crossrt.sh || fail "std.fs cross-runtime divergence"
}

# ---- 7: the conformance map ----------------------------------------------------------
leg_7() {
    cap 60 sh tools/conformance_test.sh || fail "leg 7: conformance_test"
    cap 60 python3 tools/conformance.py > /tmp/gate-map.log \
        || { tail -4 /tmp/gate-map.log; fail "empty conformance rows"; }
    grep -q "no empty rows" /tmp/gate-map.log || fail "map summary"
    grep -q "no dead refs" /tmp/gate-map.log || fail "map resolution"
}

# ---- 8: dump determinism (H0.1) ------------------------------------------------------
leg_8() {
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
}

# ---- 9: the port map (H0.3) ----------------------------------------------------------
leg_9() {
    cap 60 sh tools/portmap_test.sh || fail "leg 9: portmap_test"
    cap 60 python3 tools/portmap.py --check || fail "port map drift"
}

# ---- 9c: the wide-row seat law, statically (session 82, ring80's class) ----------------
leg_9c() {
    cap 60 ./tools/seatlaw.sh || fail "the seat law (tools/seatlaw.sh)"
}

# ---- 9b: the wasm-side ABI conformance leg (W.0.2.3g) ----------------------------------
leg_9b() {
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
}

# ---- 10: --dump-tokens byte-parity, boot vs self (H1.2) ------------------------------
leg_10() {
    cap 600 ./tools/tokparity.sh > /tmp/gate-tokparity.log 2>&1 \
        || { tail -4 /tmp/gate-tokparity.log; fail "tokparity"; }
    tail -1 /tmp/gate-tokparity.log
}

# ---- 11: self parser --dump-ast byte-parity, boot vs self (H1.3) ----------------------
leg_11() {
    cap 600 ./tools/astparity.sh > /tmp/gate-astparity.log 2>&1 \
        || { tail -4 /tmp/gate-astparity.log; fail "astparity"; }
    tail -1 /tmp/gate-astparity.log
}

# ---- 12: truncation-fuzz robustness (defect 23's sweep, permanent) -------------------
leg_12() {
    cap 300 ./tools/fuzzleg.sh > /tmp/gate-fuzz.log 2>&1 \
        || { tail -4 /tmp/gate-fuzz.log; fail "fuzzleg"; }
    tail -1 /tmp/gate-fuzz.log
}

# ---- 13: self checker --dump-types byte-parity (H1.7) --------------------------------
leg_13() {
    cap 600 ./tools/typarity.sh > /tmp/gate-typarity.log 2>&1 \
        || { tail -4 /tmp/gate-typarity.log; fail "typarity"; }
    tail -1 /tmp/gate-typarity.log
}

# ---- 14: the docs structural guard (row D3 — the split's invariants) -----------------
# pure shell, <1s: the map's links resolve both ways, no file over
# the size law, exactly one live log file whose first entry is
# dated, no duplicated section headings, every open row indexed in
# TODO.md is defined in a phase file
leg_14() {
    cap 60 python3 tools/link_lint.py || fail "leg 14: link_lint"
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
}

leg_pc() {
    cap 60 python3 tools/panic_cov.py
}

# ---- eo: the exit-oracle lint (session 192) ---------------------------------------
# every runner-judged fixture must carry a judged pin (the // out:
# family, an explicit // exit:, // expect:, a test block, or the
# concurrent family) — the unpinned default-exit-0 shape is the
# cancelling-return class A1's contract names, silent on failure
# and blind to balanced wrong answers. Milliseconds, tier 0.
leg_eo() {
    cap 60 python3 tools/exit_oracle_lint.py
}

# ---- tb: the tool batteries (session 194) ------------------------------------------
# the tools' own batteries, milliseconds each — the A10 shadow lint's
# four controls, and the modernization wave's consent pair (the
# converter's two guards + the audit's string-aware brace counter,
# each carrying its red-before defect row)
leg_tb() {
    cap 60 sh tools/c_shadow_lint_test.sh || fail "leg tb: c_shadow_lint_test"
    cap 60 sh tools/modernize_loops_test.sh || fail "leg tb: modernize_loops_test"
    cap 60 sh tools/loop_audit_test.sh || fail "leg tb: loop_audit_test"
    cap 60 sh tools/fmt_compare_test.sh || fail "leg tb: fmt_compare_test"
    cap 60 sh tools/handtail_census_test.sh || fail "leg tb: handtail_census_test"
    cap 60 sh tools/opfreq_test.sh || fail "leg tb: opfreq_test"
    cap 60 sh tools/stdcov_test.sh || fail "leg tb: stdcov_test"
}

# ---- tw: the tool self-tests (the ungated five, wired) ---------------------------------
# five tool batteries rode no gate leg at all (the silent-rot
# class: green today, red in a month, nobody watching):
# cap.sh's wrapper rows, the exit-oracle lint's mutation rows,
# and the selfcli request channel's laws — the runner switch
# (W.runner: the RHO_SELFCLI_REQ channel + RHO_SELF_RUNNER roads),
# the lock's collision proof (the interp fallback's shared file),
# the CRLF request strip, the DEBUG:1 vocabulary, and the W.D7b
# advisory channel's self-road judge (the chained-rebuild warn). Seconds each.
# The selfcli batteries share the one build/selfcli.txt channel on
# their interp rows (the lock's whole point), so they fly strictly
# serially here, and AFTER leg 2d — the other writer of the same
# channel
leg_tw() {
    cap 60 sh tools/cap_test.sh || fail "leg tw: cap_test"
    cap 60 sh tools/exit_oracle_lint_test.sh || fail "leg tw: exit_oracle_lint_test"
    cap 60 sh tools/embed_prelude_test.sh || fail "leg tw: embed_prelude_test"
    cap 90 sh tools/selfcli_runner_test.sh || fail "leg tw: selfcli_runner_test"
    cap 90 sh tools/selfcli_collision_test.sh || fail "leg tw: selfcli_collision_test"
    cap 60 sh tools/selfcli_crlf_test.sh || fail "leg tw: selfcli_crlf_test"
    cap 60 sh tools/selfcli_debug_test.sh || fail "leg tw: selfcli_debug_test"
    cap 60 sh tools/selfcli_warn_test.sh || fail "leg tw: selfcli_warn_test"
    cap 90 sh tools/selfcli_dropext_test.sh || fail "leg tw: selfcli_dropext_test"
    cap 90 sh tools/testrunner_knob_test.sh || fail "leg tw: testrunner_knob_test"
}

# ---- sc: the coverage instruments (the two greens nobody flew) -----------------------
# the two instruments that sat green outside the gate — the
# silent-rot class again: spec_cov's label-vs-heading matrix
# against its registered residual (spec-section drift trips both
# ways), and panic_cov's own 20-row battery. The parent verdict
# itself already seats at leg pc, so it is not re-flown here.
# Seconds each. Tier 0.
leg_sc() {
    cap 60 python3 tools/spec_cov.py --expect tools/spec_cov_expected.txt \
        || fail "leg sc: spec_cov"
    cap 60 sh tools/panic_cov_test.sh || fail "leg sc: panic_cov_test"
}

# ---- 15: the native ring, CI form (N1.x's time-capped step) ---------------------------
# legs 1+3+4 over the PARKED child (--skip-child, minutes): the
# full child rebuild is the release cut's own flight with the cap
# raised. make clean preserves build/ring (the cache law), so the
# park survives this gate's leg 1. No parked child yet (or off the
# mac seat, or no wasmtime): the leg SKIPS loudly — the release cut
# parks one.
leg_15() {
    if [ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] \
        && command -v wasmtime >/dev/null 2>&1 && [ -x ./build/rho-self ]; then
        if [ -s build/ring/zz_selfcli.darwin-arm64 ]; then
            cap 1200 ./tools/native_ring.sh --skip-child \
                || fail "native ring --skip-child (the parked child diverged from this tree? re-park it)"
        else
            echo "  (leg 15 SKIPPED: no parked native child — the release cut parks one)"
        fi
    fi
}

# ---- 15b: the child canary (N1.isl-lane's instrument, green since CUT 2) -------------
leg_15b() {
    if [ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] ; then
        if [ -s build/ring/zz_selfcli.darwin-arm64 ]; then
            cap 1200 ./tools/childcanary.sh \
                || fail "child canary (the child miscompiles what the interpreter gets right — N1.isl-lane regressed)"
        else
            echo "  (leg 15b SKIPPED: no parked native child — the release cut parks one)"
        fi
    fi
}

# ---- 17: the lldb debug seat (N1.d2 CUT 4 — the mac lane) -----------------------------
leg_17() {
    if [ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] ; then
        cap 120 ./tools/dbg_lldb.sh \
            || fail "dbg_lldb (the debugger seat lost a pin — by-name/by-line/frame)"
    fi
}

# ---- 16: the incremental pair (I-3's standing gate row) -------------------------------
# inc-pair over the PARKED child: the byte law (cold == mint ==
# hit) on two fixtures, the warm + record hit lines, the
# single-fn-edit column, the three cross-module interface
# columns (layout content / const value / callee signature) and
# the add-fn regression column — the store's whole E2E
# discipline, minutes. Same seat law as leg 15 (the parked child
# alone; a fresh checkout skips loudly).
leg_16() {
    if [ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] ; then
        if [ -s build/ring/zz_selfcli.darwin-arm64 ]; then
            cap 1200 ./tools/inc-pair.sh \
                || fail "inc-pair (the store served a wrong byte or lost its hits — see the column above)"
        else
            echo "  (leg 16 SKIPPED: no parked native child — the release cut parks one)"
        fi
    fi
}

# ---- ns: the ELF demo smoke (tier 2's release row) -------------------------------------
# the ELF64 writer's fixture family through the self tree, exec'd
# mostly under docker (~60 fixtures x both ISAs). Measured
# 2026-11-24 under a resident ring flight: the smoke walks past
# the 900s cap at its LAST fixture with zero FAILs — it is
# release-verification class (it was never an everyday gate leg
# historically), so it rides tier 2 with the doubled cap; tier
# 1's host-execute row is carried by the sandbox legs' exec
# oracles (verified green at tier 1 the same day)
leg_ns() {
    cap 1800 ./tools/native_smoke.sh \
        || fail "the ELF demo smoke (tools/native_smoke.sh)"
}

# ---- fb: fmt behavior preservation (W.R19's D1 instrument) ----------------------------
# run(f) vs run(fmt(f)) over the runnable suites — stdout + exit,
# self-relative (the fixture's own run is the oracle). GREEN at
# registration (307/307, 2026-11-24); the A1 landing repairs the
# range_closed fixture's exit-masked oracle in the same commit it
# fixes the printer, and this leg keeps it dead after
leg_fb() {
    # The instrument must prove its own positive and negative rows
    # before its verdict can guard the tree.
    cap 180 ./tools/fmt_behavior_test.sh \
        || fail "fmt behavior instrument self-test (W.R19 D1)"
    # STRICT (W.R19 D1): a divergence or a lost `// fmt-preserves:`
    # marker fails the leg. The census (no STRICT) is the measuring
    # form, never the gate's. The full gate always owns its file set;
    # FMT_BEHAVIOR_FILES is a direct-tool targeted override only.
    cap 420 sh -c 'unset FMT_BEHAVIOR_FILES; FMT_BEHAVIOR_STRICT=1 exec ./tools/fmt_behavior.sh' \
        || fail "fmt changed a fixture's behavior or surface (W.R19 D1: see the DIVERGE / PRESERVE lines)"
}

# ---- b0: the budget benches (phase-perf §2) -------------------------------------------
# n-body + json, the rho column only, median of 7 under one
# clock; the budgets live beside the stored baseline, never
# inline (phase-perf §2's law). The full four-column line is
# bench_line.sh (the release cut's instrument)
leg_b0() {
    cap 300 ./tools/bench_gate.sh \
        || fail "the budget benches (tools/bench_gate.sh — a regression moved a tier-0 cell; re-measure and refresh the baseline in the same commit as the causing change)"
}

# ---- the runner -----------------------------------------------------------------------

# the report aggregate (W.R20): RUN vs SKIP counted straight from
# the registry, the skips split by the same reason skip_reason
# prints, so the line always agrees with the per-leg SKIP lines.
# Pure registry arithmetic — no runtime counting — so the parallel
# group's subshells cannot lose a count
PLAN_RUN=0
PLAN_TOTAL=0
PLAN_TIER_SKIPS=""   # the skipped legs' own tiers, space-separated
PLAN_SEL_SKIPS=0
count_plan() {
    PLAN_RUN=0
    PLAN_TOTAL=0
    PLAN_TIER_SKIPS=""
    PLAN_SEL_SKIPS=0
    for id in $LEG_IDS; do
        PLAN_TOTAL=$((PLAN_TOTAL + 1))
        if leg_selected "$id"; then
            PLAN_RUN=$((PLAN_RUN + 1))
        elif [ -n "$ONLY" ]; then
            PLAN_SEL_SKIPS=$((PLAN_SEL_SKIPS + 1))
        else
            PLAN_TIER_SKIPS="$PLAN_TIER_SKIPS $(leg_tier "$id")"
        fi
    done
}

# "legs: 24/45 green, 21 skipped (tier 1: 4, tier 2: 17, not selected: 0)"
# — all three buckets always printed, so the shape never shifts
plan_line() {
    count_plan
    _t1=0; _t2=0
    for _lt in $PLAN_TIER_SKIPS; do
        [ "$_lt" = 1 ] && _t1=$((_t1 + 1))
        [ "$_lt" = 2 ] && _t2=$((_t2 + 1))
    done
    printf 'legs: %s/%s green, %s skipped (tier 1: %s, tier 2: %s, not selected: %s)\n' \
        "$PLAN_RUN" "$PLAN_TOTAL" "$((PLAN_TOTAL - PLAN_RUN))" \
        "$_t1" "$_t2" "$PLAN_SEL_SKIPS"
}

if [ "${RHO_GATE_LIST:-}" = 1 ]; then
    printf 'gate plan (tier %s):\n' "$TIER"
    for id in $LEG_IDS; do
        t=$(leg_tier "$id")
        mark=RUN
        leg_selected "$id" || mark="SKIP"
        printf '  %-4s %-4s %s\n' "$id" "$mark" "$(leg_desc "$id")"
    done
    plan_line
    exit 0
fi

GATE_START=$(date +%s)

run_leg 1
run_leg 2
run_leg 2b
run_leg 2c
run_leg 2r

# the sandbox group: the shared module built once, the legs in
# waves of four (W.R20a + W.R20c)
if [ -n "$ONLY" ]; then
    _grp_want=""
    for _id in 2i 2j 2k 2l 2m 2n 2o 2p 2q 2s; do
        leg_selected "$_id" && _grp_want="$_grp_want $_id"
    done
    [ -z "$_grp_want" ] || { build_selfmod; run_group 2i 2j 2k 2l 2m 2n 2o 2p 2q 2s; }
else
    build_selfmod
    run_group 2i 2j 2k 2l 2m 2n 2o 2p 2q 2s
fi

run_leg 2d
run_leg 2f
run_leg 2g
run_leg 2e
run_leg 2kl
run_leg 2jc
run_leg 2mx
run_leg 2h
run_leg 3
run_leg 4
run_leg 5
run_leg 6
run_leg 6b
run_leg 6c
run_leg 7
run_leg 8
run_leg 9
run_leg 9c
run_leg 9b
run_leg 10
run_leg 11
run_leg 12
run_leg 13
run_leg 14
run_leg pc
run_leg eo
run_leg tb
run_leg tw
run_leg sc
run_leg 15
run_leg 15b
run_leg 16
run_leg 17
run_leg ns
run_leg fb
run_leg b0

# THE UNFLOWED-LEG CATCH (the false-green law, the gate's own
# shape): the plan line counts from the REGISTRY, so a registered
# leg nothing invoked answers green by absence — pc flew nowhere
# while its rows said RUN. Every unskipped leg must appear in the
# executed ledger or the gate is red, whatever the counters say.
_unflowed=""
for _id in $LEG_IDS; do
    if leg_selected "$_id" && [ "$(leg_tier "$_id")" -le "$TIER" ]; then
        case " $EXECUTED " in
            *" $_id "*) ;;
            *) _unflowed="$_unflowed $_id" ;;
        esac
    fi
done
[ -z "$_unflowed" ] || fail "leg(s)${_unflowed} counted green but never flew (the flight sequence lost them — wire the call site)"
echo
echo "GATE GREEN (tier $TIER): every leg at or under the tier green, the rest SKIPped"
plan_line
echo "gate wall: $(( $(date +%s) - GATE_START ))s (tier $TIER)"
