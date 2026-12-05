# native_smoke_dlnx.sh — D2-LNX's linux docker legs (the pending
# linux box, cut 1: the first imports — extern "C" through musl's
# loader). SOURCED from native_smoke.sh's leg 4 right after the
# E2 linux block: every helper (cap/say/fail), $TMP, $ROOT, and
# the leg counter belong to the parent — this file is a body, not
# a program. The later D2-LNX cuts (the dlsym seat, the dylib
# artifact, the static link) join here at their own seams.
# OWNERSHIP NOTE (2026-12-05, the coverage audit's gap 7): the
# native derived-artifact names this smoke pins (n143.linux-arm64,
# n144x.linux-amd64, n142.so + its .h/.pc/.rs twins — the
# native_write_exit derivation from P8 cut d) are judged HERE and
# in the dylib/macseats smokes, i.e. at TIER 2 — the everyday
# tier-0 gate never execs a native artifact, and the tier-0
# batteries judge the write-FAIL arm and the refusal texts alone.
# A derivation regression (a wrong suffix, install_name ignored)
# therefore ships tier-0-green until this leg flies; that is the
# accepted ownership — the smokes are the release gate's legs.
# STANDALONE-SAFE (2026-11-21, the D2f re-flight's find): when
# run directly (not sourced) the body seats its own helpers +
# $TMP + $ROOT — a no-docker host still exits green through the
# SKIP row; sourced from the parent, the fallback block is inert
if [ -z "${TMP:-}" ]; then
    ROOT=$(cd "$(dirname "$0")/.." && pwd)
    TMP=${1:-/tmp/rho-dlnx-smoke}
    mkdir -p "$TMP"
    cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }
    say() { printf '%s\n' "$*"; }
    fail() { say "native_smoke_dlnx: FAIL: $*"; exit 1; }
    cd "$ROOT"
fi
    # D2-LNX cut 1 — THE FIRST IMPORTS: extern "C" on the ELF
    # roads calling libc (getpid/abs/strlen) through the module
    # stub paired with a JUMP_SLOT GOT slot, resolved by musl's
    # loader at load (PT_INTERP + PT_DYNAMIC + the RW dyn PT_LOAD,
    # BIND_NOW, THE SONAME LAW's libc.musl-* name). The E2E is
    # the loader's own answer: both ELF roads exec green under
    # alpine with the strlen round-trip (the pointer mint rides
    # THE LINUX I32 FICTION LAW)
    if command -v docker >/dev/null 2>&1 \
       && docker image inspect docker.m.daocloud.io/library/alpine:3.20 >/dev/null 2>&1; then
        cp tests/ir/native140.rho "$TMP/n140.rho"
        for road in amd64 arm64; do
            cap 120 ./build/rho-self build "$TMP/n140.rho" --target=linux/$road \
                >"$TMP/n140-$road.log" 2>&1 \
                || fail "rho-self native-$road D2-LNX build: $(tail -1 "$TMP/n140-$road.log")"
            [ -s "$TMP/n140.linux-$road" ] || fail "no D2-LNX artifact ($road)"
            chmod +x "$TMP/n140.linux-$road"
            nout=$(cap 55 docker run --rm --platform linux/$road \
                   -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                   sh -c '/smoke/n140.linux-'"$road"' < /dev/null 2>&1'; true)
            nrc=$(cap 55 docker run --rm --platform linux/$road \
                  -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                  sh -c '/smoke/n140.linux-'"$road"' </dev/null >/dev/null 2>&1; echo $?')
            [ "$nrc" = 0 ] || fail "n140 exec ($road): expected rc=0, got '$nrc'"
            printf '%s\n' "$nout" | grep -q '^pid ok$' \
                || fail "n140 stdout ($road): ($nout)"
        done
        # D2-LNX cut 2 — THE DLSYM SEAT: the loader's own exports
        # (dlopen/dlsym/dlclose) cross as imports; the handle rides
        # as the opaque u64, the names as explicit C strings. The
        # library is the interp itself (deduped — the loader's own
        # table answering dlsym)
        cp tests/ir/native141.rho "$TMP/n141.rho"
        for road in amd64 arm64; do
            cap 120 ./build/rho-self build "$TMP/n141.rho" --target=linux/$road \
                >"$TMP/n141-$road.log" 2>&1 \
                || fail "rho-self native-$road D2-LNX dlsym build: $(tail -1 "$TMP/n141-$road.log")"
            [ -s "$TMP/n141.linux-$road" ] || fail "no dlsym artifact ($road)"
            chmod +x "$TMP/n141.linux-$road"
            dout=$(cap 55 docker run --rm --platform linux/$road \
                   -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                   sh -c '/smoke/n141.linux-'"$road"' < /dev/null 2>&1'; true)
            drc=$(cap 55 docker run --rm --platform linux/$road \
                  -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                  sh -c '/smoke/n141.linux-'"$road"' </dev/null >/dev/null 2>&1; echo $?')
            [ "$drc" = 0 ] || fail "n141 exec ($road): expected rc=0, got '$drc'"
            printf '%s\n' "$dout" | grep -q '^dlsym ok$' \
                || fail "n141 stdout ($road): ($dout)"
        done
        say "leg 4 ok: D2-LNX cut 1 — extern \"C\" calls libc through musl's loader (both ELF roads, PLT + JUMP_SLOT + BIND_NOW)"
        say "leg 4 ok: D2-LNX cut 2 — the loader's own dlopen/dlsym/dlclose cross as imports (both ELF roads)"
        # D2-LNX cut 3 — THE .so ARTIFACT (arm64-linux): rho fns
        # exported as C symbols — the ET_DYN writer (the canonical
        # export hash, DT_INIT + THE LINUX DYLIB WINDOW LAW, the
        # cell patches), consumed through the dlopen seat (musl
        # maps it, runs the initializer, the hash answers dlsym)
        cp tests/ir/native142.rho "$TMP/n142.rho"
        cap 120 ./build/rho-self build "$TMP/n142.rho" --target=linux/arm64-dylib \
            --export=rho_add --export=rho_scale >"$TMP/n142.log" 2>&1 \
            || fail "rho-self linux/arm64-dylib build: $(tail -1 "$TMP/n142.log")"
        [ -s "$TMP/n142.so" ] || fail "no .so artifact"
        # D2e cut 1: the LINK METADATA twin rides beside the
        # header — the .pc row (the soname, the sorted exports,
        # the version; the consumer's link row)
        [ -s "$TMP/n142.pc" ] || fail "no .pc metadata beside the .so"
        grep -q '^soname=' "$TMP/n142.pc" || fail "the pc soname row"
        grep -q '^exports=rho_add rho_scale$' "$TMP/n142.pc" \
            || fail "the pc exports row: $(cat "$TMP/n142.pc")"
        # the generated consumer header rides BESIDE the artifact
        # (the mac road's D2c cut 3 law, the ELF twin)
        [ -s "$TMP/n142.h" ] || fail "no generated header beside the .so"
        grep -q 'int32_t rho_add(int32_t, int32_t);' "$TMP/n142.h" \
            || fail "the generated header's rho_add decl"
        # the CLI's usage row: no --export rows refuses (rc 2)
        erc=$(cap 60 ./build/rho-self build "$TMP/n142.rho" --target=linux/arm64-dylib >/dev/null 2>&1; echo $?)
        [ "$erc" = 2 ] || fail "the .so build's no-export refusal: expected rc=2, got '$erc'"
        cp tests/ir/native143.rho "$TMP/n143.rho"
        cap 120 ./build/rho-self build "$TMP/n143.rho" --target=linux/arm64 \
            >"$TMP/n143.log" 2>&1 \
            || fail "rho-self .so consumer build: $(tail -1 "$TMP/n143.log")"
        [ -s "$TMP/n143.linux-arm64" ] || fail "no .so consumer artifact"
        chmod +x "$TMP/n143.linux-arm64"
        sout=$(cap 55 docker run --rm --platform linux/arm64 \
               -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
               sh -c 'cp /smoke/n142.so /tmp/libn142.so && /smoke/n143.linux-arm64 < /dev/null 2>&1'; true)
        src=$(cap 55 docker run --rm --platform linux/arm64 \
              -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
              sh -c 'cp /smoke/n142.so /tmp/libn142.so && /smoke/n143.linux-arm64 </dev/null >/dev/null 2>&1; echo $?')
        [ "$src" = 0 ] || fail "n143 exec (the .so consumer): expected rc=0, got '$src'"
        printf '%s\n' "$sout" | grep -q '^so ok$' \
            || fail "n143 stdout (the .so consumer): ($sout)"
        # D2-LNX cut 3b's LOAD-TIME binding (THE LAZY-INIT SEAT):
        # the consumer DT_NEEDs the soname, musl resolves the
        # JUMP_SLOTs before entry, and the FIRST call through a
        # thunk self-initializes (musl's ctor channel rides the
        # libc entry alone — a raw-syscall exe never sees it; the
        # five-probe ladder pinned the law). The exec carries the
        # window reservation (the 64MiB bss seat) so the .so's
        # initializer probes present and never blasts the RW dyn
        cp tests/ir/native144.rho "$TMP/n144.rho"
        cap 120 ./build/rho-self build "$TMP/n144.rho" --target=linux/arm64 \
            --dylib="$TMP/n142.so" >"$TMP/n144.log" 2>&1 \
            || fail "rho-self load-time consumer build: $(tail -1 "$TMP/n144.log")"
        [ -s "$TMP/n144.linux-arm64" ] || fail "no load-time consumer artifact"
        chmod +x "$TMP/n144.linux-arm64"
        lout=$(cap 55 docker run --rm --platform linux/arm64 \
               -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
               sh -c 'cp /smoke/n142.so /tmp/n142.so && LD_LIBRARY_PATH=/tmp /smoke/n144.linux-arm64 < /dev/null 2>&1'; true)
        lrc=$(cap 55 docker run --rm --platform linux/arm64 \
              -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
              sh -c 'cp /smoke/n142.so /tmp/n142.so && LD_LIBRARY_PATH=/tmp /smoke/n144.linux-arm64 </dev/null >/dev/null 2>&1; echo $?')
        [ "$lrc" = 0 ] || fail "n144 exec (the load-time consumer): expected rc=0, got '$lrc'"
        printf '%s\n' "$lout" | grep -q '^bind ok$' \
            || fail "n144 stdout (the load-time consumer): ($lout)"
        # cut 3b's amd64 tail: the SECOND ISA's load-time binding
        # (the 23-byte lazy band, the ISA RELATIVE row 8) — the
        # same E2E under docker amd64
        cp tests/ir/native142.rho "$TMP/n142x.rho"
        cp tests/ir/native144.rho "$TMP/n144x.rho"
        cap 120 ./build/rho-self build "$TMP/n142x.rho" --target=linux/amd64-dylib \
            --export=rho_add --export=rho_scale >"$TMP/n142x.log" 2>&1 \
            || fail "rho-self linux/amd64-dylib build: $(tail -1 "$TMP/n142x.log")"
        [ -s "$TMP/n142x.so" ] || fail "no amd64 .so artifact"
        cap 120 ./build/rho-self build "$TMP/n144x.rho" --target=linux/amd64 \
            --dylib="$TMP/n142x.so" >"$TMP/n144x.log" 2>&1 \
            || fail "rho-self amd64 load-time consumer build: $(tail -1 "$TMP/n144x.log")"
        [ -s "$TMP/n144x.linux-amd64" ] || fail "no amd64 load-time consumer artifact"
        chmod +x "$TMP/n144x.linux-amd64"
        xout=$(cap 55 docker run --rm --platform linux/amd64 \
               -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
               sh -c 'cp /smoke/n142x.so /tmp/n142x.so && LD_LIBRARY_PATH=/tmp /smoke/n144x.linux-amd64 < /dev/null 2>&1'; true)
        xrc=$(cap 55 docker run --rm --platform linux/amd64 \
              -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
              sh -c 'cp /smoke/n142x.so /tmp/n142x.so && LD_LIBRARY_PATH=/tmp /smoke/n144x.linux-amd64 </dev/null >/dev/null 2>&1; echo $?')
        [ "$xrc" = 0 ] || fail "n144x exec (the amd64 load-time consumer): expected rc=0, got '$xrc'"
        printf '%s\n' "$xout" | grep -q '^bind ok$' \
            || fail "n144x stdout (the amd64 load-time consumer): ($xout)"
        # D2-LNX cut 4c — THE ELF STATIC MERGE: the archive's C
        # fn answers a BUILD-PREBOUND GOT call (exit 62 =
        # obj_twice(10) = 2*10 + obj_seed 42; the fixture .a
        # rides tests/objs)
        cp tests/ir/native147.rho "$TMP/n147.rho"
        cap 120 ./build/rho-self build "$TMP/n147.rho" --target=linux/arm64 \
            --static="$ROOT/tests/objs/obj_armelf.a" >"$TMP/n147.log" 2>&1 \
            || fail "rho-self static-merge build: $(tail -1 "$TMP/n147.log")"
        [ -s "$TMP/n147.linux-arm64" ] || fail "no static-merge artifact"
        chmod +x "$TMP/n147.linux-arm64"
        src=$(cap 55 docker run --rm --platform linux/arm64 \
              -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
              sh -c '/smoke/n147.linux-arm64 </dev/null >/dev/null 2>&1; echo $?')
        [ "$src" = 62 ] || fail "n147 exec (the static merge): expected rc=62, got '$src'"
        # D2-LNX cut 5 — THE C VARIADIC TAIL: libc printf through
        # the `...` annotation on BOTH ELF roads. The extras ride
        # the platform's own variadic classification (the PCS's
        # unified classes on arm64; the SysV seats + THE AL LAW's
        # mov al,imm8 on amd64); the return counts (13 and 20)
        # are the in-program witness, stdout reaches the pipe
        # through fflush(0) — the raw-syscall exit never runs
        # libc's atexit flush (the C _exit twin, a law of the
        # road). The mac road refuses the tail by name (Darwin's
        # PCS stacks it — its own later row)
        cp tests/ir/native148.rho "$TMP/n148.rho"
        for road in amd64 arm64; do
            cap 120 ./build/rho-self build "$TMP/n148.rho" --target=linux/$road \
                >"$TMP/n148-$road.log" 2>&1 \
                || fail "rho-self native-$road variadic build: $(tail -1 "$TMP/n148-$road.log")"
            [ -s "$TMP/n148.linux-$road" ] || fail "no variadic artifact ($road)"
            chmod +x "$TMP/n148.linux-$road"
            nout8=$(cap 55 docker run --rm --platform linux/$road \
                   -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                   sh -c '/smoke/n148.linux-'"$road"' < /dev/null 2>/dev/null'; true)
            nrc8=$(cap 55 docker run --rm --platform linux/$road \
                  -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                  sh -c '/smoke/n148.linux-'"$road"' </dev/null >/dev/null 2>&1; echo $?')
            [ "$nrc8" = 0 ] || fail "n148 exec ($road): expected rc=0, got '$nrc8'"
            printf '%s\n' "$nout8" | grep -q '^ints 41 1 84$' \
                || fail "n148 stdout line 1 ($road): ($nout8)"
            printf '%s\n' "$nout8" | grep -q '^mix 7 2.500000 tail$' \
                || fail "n148 stdout line 2 ($road): ($nout8)"
        done
        # D2d's MAC VARIADIC ROW: the tail no longer refuses —
        # Darwin's PCS STACKS it (every extra an 8-byte [sp] slot
        # in the caller's save area, the empirical clang probe);
        # the mac leg builds on the HOST and runs it directly
        # (codesign ad-hoc, the same expected output as the ELF
        # roads)
        if cap 120 ./build/rho build "$TMP/n148.rho" --target=darwin/arm64 \
            -o "$TMP/n148.mac" >"$TMP/n148-mac.log" 2>&1; then
            chmod +x "$TMP/n148.mac"
            codesign -f -s - "$TMP/n148.mac" >/dev/null 2>&1
            mout=$(cap 20 "$TMP/n148.mac" 2>/dev/null)
            mrc=$(cap 20 "$TMP/n148.mac" >/dev/null 2>&1; echo $?)
            [ "$mrc" = 0 ] || fail "n148 mac exec: expected rc=0, got '$mrc'"
            printf '%s\n' "$mout" | grep -q '^ints 41 1 84$' \
                || fail "n148 mac stdout line 1: ($mout)"
            printf '%s\n' "$mout" | grep -q '^mix 7 2.500000 tail$' \
                || fail "n148 mac stdout line 2: ($mout)"
        else
            fail "the mac variadic build: $(tail -1 "$TMP/n148-mac.log")"
        fi
        # D2d cut 3 — THE CALLBACK SEAT (the exec roads): libc's
        # qsort calls back into the rho comparator through
        # fn_sym's plain-entry address — the CALLEE-SAVED BASE
        # law carries the runtime window through the C chain
        # (x19-x28 on arm64; no base register on amd64). The
        # sorted order rides rc=0 (the C _exit twin: no atexit
        # flush to wait for); the dylib-artifact road's named
        # refusal rides the battery's own row
        cp tests/ir/native149.rho "$TMP/n149.rho"
        for road in amd64 arm64; do
            cap 120 ./build/rho-self build "$TMP/n149.rho" --target=linux/$road \
                >"$TMP/n149-$road.log" 2>&1 \
                || fail "rho-self native-$road callback build: $(tail -1 "$TMP/n149-$road.log")"
            [ -s "$TMP/n149.linux-$road" ] || fail "no callback artifact ($road)"
            chmod +x "$TMP/n149.linux-$road"
            crc=$(cap 55 docker run --rm --platform linux/$road \
                  -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                  sh -c '/smoke/n149.linux-'"$road"' </dev/null >/dev/null 2>&1; echo $?')
            [ "$crc" = 0 ] || fail "n149 exec ($road): qsort's callback sort failed, rc='$crc'"
        done
        # D2f cut 1 — THE REAL-LIBRARY VERTICAL PROOF's first row:
        # zlib itself. alpine's libz (a GNU-hash-only .so — the
        # reader's own new band) rides the --dylib row; compress2
        # + uncompress roundtrip a 300-byte pattern, rc=0
        cp tests/ir/native150.rho "$TMP/n150.rho"
        for road in amd64 arm64; do
            cap 55 docker run --rm --platform linux/$road \
                docker.m.daocloud.io/library/alpine:3.20 \
                cat /lib/libz.so.1.3.2 > "$TMP/libz-$road.so" \
                || fail "libz extract ($road)"
            cap 120 ./build/rho-self build "$TMP/n150.rho" --target=linux/$road \
                --dylib="$TMP/libz-$road.so" >"$TMP/n150-$road.log" 2>&1 \
                || fail "rho-self native-$road zlib build: $(tail -1 "$TMP/n150-$road.log")"
            [ -s "$TMP/n150.linux-$road" ] || fail "no zlib artifact ($road)"
            chmod +x "$TMP/n150.linux-$road"
            zrc=$(cap 55 docker run --rm --platform linux/$road \
                  -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                  sh -c '/smoke/n150.linux-'"$road"' </dev/null >/dev/null 2>&1; echo $?')
            [ "$zrc" = 0 ] || fail "n150 exec ($road): the zlib roundtrip failed, rc='$zrc'"
        done
        # D2f cut 3's OPEN TWIN — THE AMD64 CALLEE-SAVED
        # DISCIPLINE, closed by the same no-sanitizer measurement
        # the arm64 defect fell to: a C consumer (compiled by the
        # container's own gcc) pins the SysV callee-saved file
        # (rbp, rbx, r12-r15 + the xmm8/xmm13 lanes) in ONE
        # self-contained asm block around a call into the
        # rho-built .so — the export's allocator work is the
        # carrier the arm64 twin proved (Vec.default alone was
        # sufficient there) — then reads the file back; any drift
        # fails by register name. The warm-up call outside the
        # window runs the lazy-init lane, so the pinned call
        # rides the steady-state kernel. THE COMPILE LAW:
        # -mno-red-zone — the block CALLS inside asm, and a
        # red-zone-keeping compiler parks live state below rsp
        # where the call's own frame lands (the first flight
        # died at rc=132 exactly there); with the zone off
        # nothing lives below rsp and the call is the ABI's own
        cp tests/ir/native153.rho "$TMP/n153.rho"
        cp tests/ir/native153_consumer.c "$TMP/n153_consumer.c"
        cap 120 ./build/rho-self build "$TMP/n153.rho" \
            --target=linux/amd64-dylib \
            --export=rho_burn >"$TMP/n153.log" 2>&1 \
            || fail "rho-self amd64 register-harness .so build: $(tail -1 "$TMP/n153.log")"
        [ -s "$TMP/n153.so" ] || fail "no register-harness .so artifact"
        gout=$(cap 200 docker run --rm --platform linux/amd64 \
               -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
               sh -c 'sed -i "s|dl-cdn.alpinelinux.org|mirrors.tuna.tsinghua.edu.cn|g" /etc/apk/repositories \
                    && apk add --no-cache build-base >/dev/null 2>&1 \
                    && cc -O2 -mno-red-zone -Wall -Werror -o /tmp/n153c /smoke/n153_consumer.c \
                    && cp /smoke/n153.so /tmp/libn153.so \
                    && { /tmp/n153c /tmp/libn153.so; echo "rc=$?"; }')
        printf '%s\n' "$gout" | grep -q '^regs ok$' \
            || fail "the amd64 register harness: ($gout)"
        printf '%s\n' "$gout" | grep -q '^rc=0$' \
            || fail "the amd64 register harness rc: ($gout)"
        # W.ulc cut 3's amd64 lane — THE RUNNER FAMILY'S EXEC LEG
        # (the fly's conditional section owns the build-level
        # judgement; this smoke owns the RUNS, the standing tier-2
        # law): all six cut-3 fixtures AND the four cut-4 typed
        # fixtures ride the self compiler's
        # linux/amd64 road and exec under docker — rc, the stdout
        # marker, and the named refusal text judged per fixture.
        # THE DETERMINISM LAW: the fixtures repeat-run byte-stable
        # by the profile's own shape (cooperative, single-runner,
        # FIFO), so one judged run per fixture answers here; the
        # fly's 5-run A/B on the mac road owns the repeat-run
        # invariant
        ulc_expect() {
            FX="$1"; RC_WANT="$2"; OUT_WANT="$3"; ERR_WANT="$4"
            cp "libs/compiler/ulc_$FX.rho" "$TMP/ulc_$FX.rho"
            cap 120 ./build/rho-self build "$TMP/ulc_$FX.rho" \
                --target=linux/amd64 >"$TMP/ulc-$FX.log" 2>&1 \
                || fail "rho-self ulc-$FX amd64 build: $(tail -1 "$TMP/ulc-$FX.log")"
            [ -s "$TMP/ulc_$FX.linux-amd64" ] || fail "no ulc-$FX amd64 artifact"
            chmod +x "$TMP/ulc_$FX.linux-amd64"
            uout=$(cap 55 docker run --rm --platform linux/amd64 \
                   -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                   sh -c '/smoke/ulc_'"$FX"'.linux-amd64 < /dev/null 2>&1'; true)
            urc=$(cap 55 docker run --rm --platform linux/amd64 \
                  -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                  sh -c '/smoke/ulc_'"$FX"'.linux-amd64 </dev/null >/dev/null 2>&1; echo $?')
            [ "$urc" = "$RC_WANT" ] || fail "ulc-$FX exec: expected rc=$RC_WANT, got '$urc' ($uout)"
            case "$uout" in
                *"$OUT_WANT"*) ;;
                *) fail "ulc-$FX stdout missing [$OUT_WANT]: ($uout)" ;;
            esac
            if [ -n "$ERR_WANT" ]; then
                uerr=$(cap 55 docker run --rm --platform linux/amd64 \
                       -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                       sh -c '/smoke/ulc_'"$FX"'.linux-amd64 < /dev/null 2>&1 >/dev/null'; true)
                case "$uerr" in
                    *"$ERR_WANT"*) ;;
                    *) fail "ulc-$FX stderr missing [$ERR_WANT]: ($uerr)" ;;
                esac
            fi
        }
        for fx in e2e recycle join_once full death_outside stale_join result panic_join nest ovf; do
            case "$fx" in
                e2e)           ulc_expect "$fx" 0   "ulc ok 66" "" ;;
                recycle)       ulc_expect "$fx" 0   "ulc recycle ok slot 1 gen 1 then 3" "" ;;
                join_once)     ulc_expect "$fx" 101 "ulc join-once first 77" "task: stale join (the handle's generation is gone)" ;;
                full)          ulc_expect "$fx" 101 "ulc full armed slot 64 gen 1 live 64" "task: the live task table is full (64)" ;;
                death_outside) ulc_expect "$fx" 101 "" "task: death outside a task" ;;
                stale_join)    ulc_expect "$fx" 101 "ulc stale proof slot 1 gen 1 then 3" "task: stale join (the handle's generation is gone)" ;;
                result)        ulc_expect "$fx" 0   "ulc typed 42" "" ;;
                panic_join)    ulc_expect "$fx" 101 "ulc panic armed" "task: joined a panicked task" ;;
                nest)          ulc_expect "$fx" 0   "ulc nest inner 2 outer 42 0" "" ;;
                ovf)           ulc_expect "$fx" 101 "ulc ovf armed" "stack overflow" ;;
            esac
        done
        say "leg 4 ok: D2-LNX cut 3 — the rho-built .so loads under musl (dlopen + dlsym through the export hash); cut 3b — the load-time binding (the lazy-init thunks, the calls cross) on BOTH ELF roads; cut 4c — the static merge (the prebound archive call, exit 62); cut 5 — the C variadic tail (printf's extras, the AL law, both ELF roads + the mac host leg — D2d mac row green); D2d cut 3 — the callback seat (qsort into the rho comparator, both ELF roads, rc=0); D2f cut 1 — the real-library row (alpine's own libz, the GNU-hash dep reader, the compress2/uncompress roundtrip rc=0 on both ELF roads); D2f cut 3's open twin CLOSED — the amd64 callee-saved register harness (the .so road's SysV file pinned around the allocator-carrying export, drift-free); W.ulc cut 3's amd64 lane — the runner family execs whole (ten fixtures — cut 3's six plus cut 4's typed result, panicked-join, nested count, stack-overflow — rc + stdout + the named refusal texts judged)"
    else
        say "leg 4 SKIP: docker/alpine absent — the D2-LNX legs ride the interpreter's cache"
    fi
