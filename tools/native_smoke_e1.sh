# native_smoke_e1.sh — the E1 linux-seats legs (the 2026-11-19
# file-size cut: native_smoke.sh rode past the 2,000-line source
# cap; the E1 block — the mac refusals + the five docker E2E cuts —
# moved out VERBATIM along its own seam). SOURCED from
# native_smoke.sh's leg 4 at the PANIC BACKTRACE row's next line:
# every helper (cap/say/fail), $TMP, $ROOT, and the leg counter
# belong to the parent — this file is a body, not a program.
    # E1's linux seats: THE CLOCK + THE OS SEED answer through
    # the real syscalls on both ELF roads (k.clock_get /
    # k.rand_get — the anchors' extern calls intercepted at the
    # native lower); cut 2 joins THE STAT FAMILY (k.fd_stat /
    # k.fd_size / k.path_stat — fstat/newfstatat into a stack
    # scratch, the WASI-cell mapping in the leaf; stdin rides
    # /dev/null so the chardev row is deterministic); the mac
    # road refuses the class by name (the raw-svc wall, E1's
    # register). Docker IS the linux box
    cp tests/ir/native132.rho "$TMP/e1l.rho"
    mrc=$(cap 120 ./build/rho-self build "$TMP/e1l.rho" --target=native-mac-arm64 >/dev/null 2>&1; echo $?)
    [ "$mrc" != 0 ] || fail "e1l mac build: expected the named refusal, got rc=0"
    mmsg=$(cap 120 ./build/rho-self build "$TMP/e1l.rho" --target=native-mac-arm64 2>&1)
    printf '%s\n' "$mmsg" | grep -q "ride the linux roads alone" \
        || fail "e1l mac refusal name: ($mmsg)"
    if command -v docker >/dev/null 2>&1 \
       && docker image inspect docker.m.daocloud.io/library/alpine:3.20 >/dev/null 2>&1; then
        for e1isa in amd64 arm64; do
            cap 120 ./build/rho-self build "$TMP/e1l.rho" --target=native-$e1isa \
                >"$TMP/e1l-$e1isa.log" 2>&1 \
                || fail "rho-self native-$e1isa e1l build: $(tail -1 "$TMP/e1l-$e1isa.log")"
            [ -s "$TMP/e1l.$e1isa" ] || fail "no e1l artifact ($e1isa)"
            chmod +x "$TMP/e1l.$e1isa"
            eout=$(cap 55 docker run --rm --platform linux/$e1isa \
                   -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                   /smoke/e1l.$e1isa 2>&1; true)
            erc=$(cap 55 docker run --rm --platform linux/$e1isa \
                  -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                  sh -c '/smoke/e1l.'$e1isa' >/dev/null 2>&1; echo $?')
            [ "$erc" = 0 ] || fail "e1l exec ($e1isa): expected rc=0, got '$erc'"
            printf '%s\n' "$eout" | grep -q '^e1 linux ok$' \
                || fail "e1l stdout ($e1isa): ($eout)"
        done
        say "leg 4 ok: E1's linux seats answer (the clock's sanity window + the os seed, both ELF roads)"
        # cut 2: the stat family's exec rows — the chardev kind on
        # stdin, the bad-fd errno refusal, /dev/null's size, the
        # path rows (dir/reg/exists) on both ELF roads
        cp tests/ir/native133.rho "$TMP/e1s.rho"
        for e1isa in amd64 arm64; do
            cap 120 ./build/rho-self build "$TMP/e1s.rho" --target=native-$e1isa \
                >"$TMP/e1s-$e1isa.log" 2>&1 \
                || fail "rho-self native-$e1isa e1s build: $(tail -1 "$TMP/e1s-$e1isa.log")"
            [ -s "$TMP/e1s.$e1isa" ] || fail "no e1s artifact ($e1isa)"
            chmod +x "$TMP/e1s.$e1isa"
            eout=$(cap 55 docker run --rm --platform linux/$e1isa \
                   -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                   sh -c '/smoke/e1s.'$e1isa' < /dev/null 2>&1'; true)
            erc=$(cap 55 docker run --rm --platform linux/$e1isa \
                  -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                  sh -c '/smoke/e1s.'$e1isa' </dev/null >/dev/null 2>&1; echo $?')
            [ "$erc" = 0 ] || fail "e1s exec ($e1isa): expected rc=0, got '$erc'"
            printf '%s\n' "$eout" | grep -q '^e1 stat ok$' \
                || fail "e1s stdout ($e1isa): ($eout)"
        done
        say "leg 4 ok: E1's stat family answers (fd kinds/size, the errno row, the path family, both ELF roads)"
        # cut 3: the write family + the seek pair — the rename/
        # remove matrix, the RMDIR FLAGS LAW's refusal row, the
        # seek pair on /dev/null, the bad-fd -1 rows
        cp tests/ir/native134.rho "$TMP/e1w.rho"
        for e1isa in amd64 arm64; do
            cap 120 ./build/rho-self build "$TMP/e1w.rho" --target=native-$e1isa \
                >"$TMP/e1w-$e1isa.log" 2>&1 \
                || fail "rho-self native-$e1isa e1w build: $(tail -1 "$TMP/e1w-$e1isa.log")"
            [ -s "$TMP/e1w.$e1isa" ] || fail "no e1w artifact ($e1isa)"
            chmod +x "$TMP/e1w.$e1isa"
            eout=$(cap 55 docker run --rm --platform linux/$e1isa \
                   -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                   sh -c '/smoke/e1w.'$e1isa' < /dev/null 2>&1'; true)
            erc=$(cap 55 docker run --rm --platform linux/$e1isa \
                  -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                  sh -c '/smoke/e1w.'$e1isa' </dev/null >/dev/null 2>&1; echo $?')
            [ "$erc" = 0 ] || fail "e1w exec ($e1isa): expected rc=0, got '$erc'"
            printf '%s\n' "$eout" | grep -q '^e1 write ok$' \
                || fail "e1w stdout ($e1isa): ($eout)"
        done
        say "leg 4 ok: E1's write family + seek pair answer (the rename/remove matrix, the seek rows, both ELF roads)"
        # cut 4: the open family — append_file WHOLE through the
        # real openat (THE FLAG MAP; the END-law two-append
        # readback "abcde", the open-refusal row, the R9 SOURCE
        # LAW's seat — both ELF roads)
        cp tests/ir/native135.rho "$TMP/e1o.rho"
        for e1isa in amd64 arm64; do
            cap 120 ./build/rho-self build "$TMP/e1o.rho" --target=native-$e1isa \
                >"$TMP/e1o-$e1isa.log" 2>&1 \
                || fail "rho-self native-$e1isa e1o build: $(tail -1 "$TMP/e1o-$e1isa.log")"
            [ -s "$TMP/e1o.$e1isa" ] || fail "no e1o artifact ($e1isa)"
            chmod +x "$TMP/e1o.$e1isa"
            eout=$(cap 55 docker run --rm --platform linux/$e1isa \
                   -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                   sh -c '/smoke/e1o.'$e1isa' < /dev/null 2>&1'; true)
            erc=$(cap 55 docker run --rm --platform linux/$e1isa \
                  -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                  sh -c '/smoke/e1o.'$e1isa' </dev/null >/dev/null 2>&1; echo $?')
            [ "$erc" = 0 ] || fail "e1o exec ($e1isa): expected rc=0, got '$erc'"
            printf '%s\n' "$eout" | grep -q '^e1 open ok$' \
                || fail "e1o stdout ($e1isa): ($eout)"
        done
        say "leg 4 ok: E1's open family answers (append_file whole, the END-law readback, both ELF roads)"
        # cut 5: the poll window — poll_read through the real
        # ppoll (the NONBLOCKING law: /dev/null ready, bad fd -1)
        cp tests/ir/native136.rho "$TMP/e1p.rho"
        for e1isa in amd64 arm64; do
            cap 120 ./build/rho-self build "$TMP/e1p.rho" --target=native-$e1isa \
                >"$TMP/e1p-$e1isa.log" 2>&1 \
                || fail "rho-self native-$e1isa e1p build: $(tail -1 "$TMP/e1p-$e1isa.log")"
            [ -s "$TMP/e1p.$e1isa" ] || fail "no e1p artifact ($e1isa)"
            chmod +x "$TMP/e1p.$e1isa"
            eout=$(cap 55 docker run --rm --platform linux/$e1isa \
                   -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                   sh -c '/smoke/e1p.'$e1isa' < /dev/null 2>&1'; true)
            erc=$(cap 55 docker run --rm --platform linux/$e1isa \
                  -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                  sh -c '/smoke/e1p.'$e1isa' </dev/null >/dev/null 2>&1; echo $?')
            [ "$erc" = 0 ] || fail "e1p exec ($e1isa): expected rc=0, got '$erc'"
            printf '%s\n' "$eout" | grep -q '^e1 poll ok$' \
                || fail "e1p stdout ($e1isa): ($eout)"
        done
        say "leg 4 ok: E1's poll window answers (the /dev/null ready row, the bad-fd row, both ELF roads)"
    else
        say "leg 4: (docker away — E1's linux rows SKIP)"
    fi
