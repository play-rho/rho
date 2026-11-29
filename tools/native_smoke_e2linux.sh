# native_smoke_e2linux.sh — E2's linux docker legs (the 2026-11-19
# file-size cut's second extraction: the parent rode past the
# 2,000-line source cap again when cut 6b's rows landed; the E2
# block — the futex tail + the lock-form rmw family, both ELF
# roads — moved out VERBATIM along its own seam). SOURCED from
# native_smoke.sh's leg 4 right after the E1 block: every helper
# (cap/say/fail), $TMP, $ROOT, and the leg counter belong to the
# parent — this file is a body, not a program.
    # E2's linux window, cut 6a — THE LINUX FUTEX TAIL: the §27-2
    # pair over the real futex(2) on the arm64 ELF road (the
    # amd64 road keeps the atomic-family refusal until the lock
    # forms, cut 6b — the refusal row pinned); the mac road's own
    # ulock seats carry the darwin twin
    if command -v docker >/dev/null 2>&1 \
       && docker image inspect docker.m.daocloud.io/library/alpine:3.20 >/dev/null 2>&1; then
        cp tests/ir/native137.rho "$TMP/e2f.rho"
        cap 120 ./build/rho-self build "$TMP/e2f.rho" --target=linux/arm64 \
            >"$TMP/e2f.log" 2>&1 \
            || fail "rho-self linux/arm64 e2f build: $(tail -1 "$TMP/e2f.log")"
        [ -s "$TMP/e2f.linux-arm64" ] || fail "no e2f artifact"
        chmod +x "$TMP/e2f.linux-arm64"
        eout=$(cap 55 docker run --rm --platform linux/arm64 \
               -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
               sh -c '/smoke/e2f.linux-arm64 < /dev/null 2>&1'; true)
        erc=$(cap 55 docker run --rm --platform linux/arm64 \
              -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
              sh -c '/smoke/e2f.linux-arm64 </dev/null >/dev/null 2>&1; echo $?')
        [ "$erc" = 0 ] || fail "e2f exec (arm64): expected rc=0, got '$erc'"
        printf '%s\n' "$eout" | grep -q '^e2 futex linux ok$' \
            || fail "e2f stdout (arm64): ($eout)"
        # cut 6b: THE LOCK FORMS — the amd64 atomic lane seats
        # (MOV/XCHG/LOCK XADD/LOCK CMPXCHG), so the futex E2E
        # runs on the amd64 road too, and native121's rmw family
        # (both widths) joins with the lock-form decode
        cap 120 ./build/rho-self build "$TMP/e2f.rho" --target=linux/amd64 \
            >"$TMP/e2f-amd64.log" 2>&1 \
            || fail "rho-self linux/amd64 e2f build: $(tail -1 "$TMP/e2f-amd64.log")"
        [ -s "$TMP/e2f.linux-amd64" ] || fail "no e2f amd64 artifact"
        chmod +x "$TMP/e2f.linux-amd64"
        eout2=$(cap 55 docker run --rm --platform linux/amd64 \
                -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                sh -c '/smoke/e2f.linux-amd64 < /dev/null 2>&1'; true)
        erc2=$(cap 55 docker run --rm --platform linux/amd64 \
               -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
               sh -c '/smoke/e2f.linux-amd64 </dev/null >/dev/null 2>&1; echo $?')
        [ "$erc2" = 0 ] || fail "e2f exec (amd64): expected rc=0, got '$erc2'"
        printf '%s\n' "$eout2" | grep -q '^e2 futex linux ok$' \
            || fail "e2f stdout (amd64): ($eout2)"
        cp tests/ir/native121.rho "$TMP/e2a.rho"
        cap 120 ./build/rho-self build "$TMP/e2a.rho" --target=linux/amd64 \
            >"$TMP/e2a-amd64.log" 2>&1 \
            || fail "rho-self linux/amd64 e2a build: $(tail -1 "$TMP/e2a-amd64.log")"
        [ -s "$TMP/e2a.linux-amd64" ] || fail "no e2a artifact"
        chmod +x "$TMP/e2a.linux-amd64"
        aout2=$(cap 55 docker run --rm --platform linux/amd64 \
                -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                sh -c '/smoke/e2a.linux-amd64 < /dev/null 2>&1'; true)
        arc2=$(cap 55 docker run --rm --platform linux/amd64 \
               -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
               sh -c '/smoke/e2a.linux-amd64 </dev/null >/dev/null 2>&1; echo $?')
        [ "$arc2" = 0 ] || fail "e2a exec (amd64): expected rc=0, got '$arc2'"
        for want in "load 7" "add 7 10" "sub 10 0" "store 42" "cas1 1 100" \
                    "cas0 0 100" "wload -5" "wadd -5 0" "wcas 1 9" \
                    "xload 10000000000" "xadd 10000000000 10000000001" \
                    "xcas 1 5" "xsub 0 3" "end 0 9"; do
            printf '%s\n' "$aout2" | grep -q "^$want$" \
                || fail "e2a stdout row '$want' (amd64): ($aout2)"
        done
        # the lock-form decode: XADD and CMPXCHG carry the F0
        # prefix in the artifact (the host objdump reads the ELF).
        # THE PREFIX-LAYOUT LAW: objdump prints the F0 either
        # inline ("lock xadd") or on its own line before the insn
        # (the host's LLVM 21 form — the session-174 smoke catch:
        # the bytes were green, the layout tripped the one-line
        # grep); both shapes answer here
        objdump -d "$TMP/e2a.linux-amd64" 2>/dev/null | grep -q "lock.*xadd" \
            || objdump -d "$TMP/e2a.linux-amd64" 2>/dev/null \
               | grep -A1 -E "f0[[:space:]]+lock" | grep -q "xadd" \
            || fail "the lock xadd form missing from the artifact"
        objdump -d "$TMP/e2a.linux-amd64" 2>/dev/null | grep -q "lock.*cmpxchg" \
            || objdump -d "$TMP/e2a.linux-amd64" 2>/dev/null \
               | grep -A1 -E "f0[[:space:]]+lock" | grep -q "cmpxchg" \
            || fail "the lock cmpxchg form missing from the artifact"
        say "leg 4 ok: E2's linux futex tail answers on BOTH ELF roads (the arm64 + amd64 rows), and the lock-form rmw family execs on amd64 (both widths, the F0 decodes)"
    else
        say "leg 4: (docker away — E2's linux futex rows SKIP)"
    fi
        # cut 7: THE CLONE TAILS — thread_spawn/join through the
        # real clone(2) on BOTH ELF roads (the raw-order/sentinel/
        # cleartid-bucket laws); the join-fenced counter at both
        # widths of use (100 fetch_adds + the second spawn's 5)
        cp tests/ir/native138.rho "$TMP/thr.rho"
        for e2isa in amd64 arm64; do
            cap 120 ./build/rho-self build "$TMP/thr.rho" --target=linux/$e2isa \
                >"$TMP/thr-$e2isa.log" 2>&1 \
                || fail "rho-self native-$e2isa thr build: $(tail -1 "$TMP/thr-$e2isa.log")"
            [ -s "$TMP/thr.linux-$e2isa" ] || fail "no thr artifact ($e2isa)"
            chmod +x "$TMP/thr.linux-$e2isa"
            tout=$(cap 55 docker run --rm --platform linux/$e2isa \
                   -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                   sh -c '/smoke/thr.linux-'$e2isa' < /dev/null 2>&1'; true)
            trc=$(cap 55 docker run --rm --platform linux/$e2isa \
                  -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                  sh -c '/smoke/thr.linux-'$e2isa' </dev/null >/dev/null 2>&1; echo $?')
            [ "$trc" = 0 ] || fail "thr exec ($e2isa): expected rc=0, got '$trc'"
            printf '%s\n' "$tout" | grep -q '^e2 threads linux ok$' \
                || fail "thr stdout ($e2isa): ($tout)"
        done
        say "leg 4 ok: E2's clone tails answer on BOTH ELF roads (the join-fenced counter, the second spawn's slot)"
        # cut 8: STD.SYNC'S LINUX E2E — the Mutex/RwLock wrappers'
        # futex backing rides the clone seats whole (the flag
        # handoff parks the child on the futex; the join-fenced
        # end states 42/42)
        cp tests/ir/native126.rho "$TMP/n126.rho"
        for e2isa in amd64 arm64; do
            cap 120 ./build/rho-self build "$TMP/n126.rho" --target=linux/$e2isa \
                >"$TMP/n126-$e2isa.log" 2>&1 \
                || fail "rho-self native-$e2isa n126 build: $(tail -1 "$TMP/n126-$e2isa.log")"
            [ -s "$TMP/n126.linux-$e2isa" ] || fail "no n126 artifact ($e2isa)"
            chmod +x "$TMP/n126.linux-$e2isa"
            nout=$(cap 55 docker run --rm --platform linux/$e2isa \
                   -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                   sh -c '/smoke/n126.linux-'$e2isa' < /dev/null 2>&1'; true)
            nrc=$(cap 55 docker run --rm --platform linux/$e2isa \
                  -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                  sh -c '/smoke/n126.linux-'$e2isa' </dev/null >/dev/null 2>&1; echo $?')
            [ "$nrc" = 0 ] || fail "n126 exec ($e2isa): expected rc=0, got '$nrc'"
            printf '%s\n' "$nout" | grep -q '^mutex 42 rwlock 42$' \
                || fail "n126 stdout ($e2isa): ($nout)"
        done
        say "leg 4 ok: std.sync's wrappers answer on BOTH ELF roads (the flag handoff parks on the futex, the join-fenced 42/42)"
        # cut 9: THE ATOMIC BUMP — the allocator seat; the
        # contended twin (two real workers, per-round
        # allocations, the deterministic 400) on both roads
        cp tests/ir/native139.rho "$TMP/ctr.rho"
        for e2isa in amd64 arm64; do
            cap 120 ./build/rho-self build "$TMP/ctr.rho" --target=linux/$e2isa \
                >"$TMP/ctr-$e2isa.log" 2>&1 \
                || fail "rho-self native-$e2isa ctr build: $(tail -1 "$TMP/ctr-$e2isa.log")"
            chmod +x "$TMP/ctr.linux-$e2isa"
            cout2=$(cap 55 docker run --rm --platform linux/$e2isa \
                    -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                    sh -c '/smoke/ctr.linux-'$e2isa' < /dev/null 2>&1'; true)
            crc2=$(cap 55 docker run --rm --platform linux/$e2isa \
                   -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                   sh -c '/smoke/ctr.linux-'$e2isa' </dev/null >/dev/null 2>&1; echo $?')
            [ "$crc2" = 0 ] || fail "ctr exec ($e2isa): expected rc=0, got '$crc2'"
            printf '%s\n' "$cout2" | grep -q '^e2 contention ok$' \
                || fail "ctr stdout ($e2isa): ($cout2)"
        done
        say "leg 4 ok: the atomic bump answers under contention (two workers, per-round allocations, the deterministic 400, both roads)"
