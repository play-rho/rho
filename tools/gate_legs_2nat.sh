# gate_legs_2nat.sh — the gate's native-fixture legs 2l..2t, carved
# from tools/gate.sh verbatim (the write_exit.rho precedent in shell
# form: leg 2r's addition pushed gate.sh past the 2,000-line law, so
# the leg family moved one-way into this sourced library — gate.sh
# sources it after the shared helpers are defined; the functions and
# their bodies are the moved span, unchanged). Each leg owns its
# sandbox build/exec rows and rides gate.sh's own cap/tier/fail laws.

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

# ---- 2t: the death-tail seat's E2E (the mac seat heal's fixture) -------------------------
# native159 walks low_srelease_fast's folded death with PLAIN counted
# buffers — no env family in sight: the helper's scope death (the
# rc==1 release arm), the shared pair's death (the store-back arm),
# and the literal's death (the guard's SKIP arm). THE MAC LANE ONLY
# for the live seat: the lane-0 deref plane is the mac road's own
# (the ELF heap is absolute, the offset plane exists only under the
# darwin window), so the mac artifact EXECS the interpreter's
# deterministic line byte-for-byte (tier 1) — at the pristine base
# every one of these deaths faulted PAGEZERO (the ldrsw through the
# raw 0x211de8-class offset) with the guard reading walker 1's high
# word at [x27+12]; sel_lane0_base_arm64's mirror + the ceiling
# answer (0x7F000000) own the road from here
leg_2t() {
    sandbox_init dtseat tests/ir/native159.rho
    for tgt in darwin/arm64 linux/amd64 linux/arm64; do
        sandbox_build "$tgt"
    done
    sandbox_build_wasm
    [ -s "$FST/tests/ir/native159.wasm" ] \
        || { rm -rf "$FST"; fail "dtseat wasm artifact missing"; }
    if tier_ge 1; then
        ( cd "$FST" && cap 30 wasmtime run tests/ir/native159.wasm > oracle.txt 2>/dev/null )
        chmod +x "$FST/tests/ir/native159.darwin-arm64"
        cap 30 "$FST/tests/ir/native159.darwin-arm64" > "$FST/got.txt" 2>/dev/null
        cmp -s "$FST/oracle.txt" "$FST/got.txt" \
            || { rm -rf "$FST"; fail "dtseat exec drift (mac vs wasm oracle)"; }
        grep -q "acc=133 alive=9" "$FST/got.txt" \
            || { rm -rf "$FST"; fail "dtseat oracle line missing"; }
        # the ELF roads build-judge (their heap is absolute — the
        # offset plane is not theirs; the execs ride the docker smoke)
    else
        echo "  (exec rows SKIP (tier 1): the death-tail oracle + the mac exec)"
    fi
    rm -rf "$FST"
}
