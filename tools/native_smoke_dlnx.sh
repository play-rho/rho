# native_smoke_dlnx.sh — D2-LNX's linux docker legs (the pending
# linux box, cut 1: the first imports — extern "C" through musl's
# loader). SOURCED from native_smoke.sh's leg 4 right after the
# E2 linux block: every helper (cap/say/fail), $TMP, $ROOT, and
# the leg counter belong to the parent — this file is a body, not
# a program. The later D2-LNX cuts (the dlsym seat, the dylib
# artifact, the static link) join here at their own seams.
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
            cap 120 ./build/rho-self build "$TMP/n140.rho" --target=native-$road \
                >"$TMP/n140-$road.log" 2>&1 \
                || fail "rho-self native-$road D2-LNX build: $(tail -1 "$TMP/n140-$road.log")"
            [ -s "$TMP/n140.$road" ] || fail "no D2-LNX artifact ($road)"
            chmod +x "$TMP/n140.$road"
            nout=$(cap 55 docker run --rm --platform linux/$road \
                   -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                   sh -c '/smoke/n140.'"$road"' < /dev/null 2>&1'; true)
            nrc=$(cap 55 docker run --rm --platform linux/$road \
                  -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                  sh -c '/smoke/n140.'"$road"' </dev/null >/dev/null 2>&1; echo $?')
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
            cap 120 ./build/rho-self build "$TMP/n141.rho" --target=native-$road \
                >"$TMP/n141-$road.log" 2>&1 \
                || fail "rho-self native-$road D2-LNX dlsym build: $(tail -1 "$TMP/n141-$road.log")"
            [ -s "$TMP/n141.$road" ] || fail "no dlsym artifact ($road)"
            chmod +x "$TMP/n141.$road"
            dout=$(cap 55 docker run --rm --platform linux/$road \
                   -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                   sh -c '/smoke/n141.'"$road"' < /dev/null 2>&1'; true)
            drc=$(cap 55 docker run --rm --platform linux/$road \
                  -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                  sh -c '/smoke/n141.'"$road"' </dev/null >/dev/null 2>&1; echo $?')
            [ "$drc" = 0 ] || fail "n141 exec ($road): expected rc=0, got '$drc'"
            printf '%s\n' "$dout" | grep -q '^dlsym ok$' \
                || fail "n141 stdout ($road): ($dout)"
        done
        say "leg 4 ok: D2-LNX cut 1 — extern \"C\" calls libc through musl's loader (both ELF roads, PLT + JUMP_SLOT + BIND_NOW)"
        say "leg 4 ok: D2-LNX cut 2 — the loader's own dlopen/dlsym/dlclose cross as imports (both ELF roads)"
    else
        say "leg 4 SKIP: docker/alpine absent — the D2-LNX legs ride the interpreter's cache"
    fi
