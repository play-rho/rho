#!/bin/sh
# tools/native_smoke_macseats.sh — the mac exec seats of the smoke
# (N1.1f cuts 2-6 through N1.1g/h/i: the printer, eq, hash, static,
# weak, walker and cast families exec'd on the host, plus the pkg
# E2E), split out of native_smoke.sh at the 2,000-line law's demand
# (the e2 split's own precedent: a pure move — same legs, same
# names, same order). The parent calls this INSIDE its darwin/arm64
# gate with the shared TMP dir; the fixtures and decodes are
# verbatim.
set -u
cd "$(dirname "$0")/.."
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }
say()  { printf '%s\n' "$*"; }
fail() { say "native_smoke_macseats: FAIL: $*"; exit 1; }
TMP=$1
[ -d "$TMP" ] || { echo "native_smoke_macseats: no TMP dir" >&2; exit 2; }

    # N1.1f: string EQUALITY un-refused — k.strequal's mac seat
    # (the dual-test normalizer) execs green: every compare branch
    # rides in native53 (equal content, len mismatch, same-len
    # prefix mismatch, the empty pair)
    cp tests/ir/native53.rho "$TMP/mac53.rho"
    cap 120 ./build/rho-self build "$TMP/mac53.rho" --target=darwin/arm64 \
        >"$TMP/mac53.log" 2>&1 \
        || fail "rho-self native-mac equality build: $(tail -1 "$TMP/mac53.log")"
    chmod +x "$TMP/mac53.darwin-arm64"
    erc=$(cap 20 "$TMP/mac53.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$erc" = 42 ] || fail "mac53 exec: expected rc=42, got '$erc'"
    say "leg 4 ok: string equality execs on the mac host (k.strequal, exit 42)"
    # N1.1f cut 2: the pad/directive family — npad/ndigits/zfill/
    # bits through the shared cores (the syscall seat mac, the
    # pooled runs normalized); every row byte-matches the wasm
    # lane (the leg-3 goldens, exec'd natively)
    cp tests/ir/native28.rho "$TMP/mac28.rho"
    cap 120 ./build/rho-self build "$TMP/mac28.rho" --target=darwin/arm64 \
        >"$TMP/mac28.log" 2>&1 \
        || fail "rho-self native-mac directive build: $(tail -1 "$TMP/mac28.log")"
    chmod +x "$TMP/mac28.darwin-arm64"
    p28=$(cap 20 "$TMP/mac28.darwin-arm64" 2>/dev/null)
    p28rc=$(cap 20 "$TMP/mac28.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$p28rc" = 0 ] || fail "mac28 exec: expected rc=0, got '$p28rc'"
    printf '%s\n' "$p28" | grep -q '^\[-0000042\]$' \
        || fail "mac28 zfill row: ($p28)"
    printf '%s\n' "$p28" | grep -q '^\[-009223372036854775808\]$' \
        || fail "mac28 MIN64 zfill row: ($p28)"
    printf '%s\n' "$p28" | grep -q '^\[  -42   \]$' \
        || fail "mac28 center row: ($p28)"
    say "leg 4 ok: the pad/directive family execs on the mac host (width/align/zfill, native28)"
    cp tests/ir/native29.rho "$TMP/mac29.rho"
    cap 120 ./build/rho-self build "$TMP/mac29.rho" --target=darwin/arm64 \
        >"$TMP/mac29.log" 2>&1 \
        || fail "rho-self native-mac base build: $(tail -1 "$TMP/mac29.log")"
    chmod +x "$TMP/mac29.darwin-arm64"
    p29=$(cap 20 "$TMP/mac29.darwin-arm64" 2>/dev/null)
    p29rc=$(cap 20 "$TMP/mac29.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$p29rc" = 0 ] || fail "mac29 exec: expected rc=0, got '$p29rc'"
    printf '%s\n' "$p29" | grep -q '^ff$' \
        || fail "mac29 hex row: ($p29)"
    printf '%s\n' "$p29" | grep -q '^11111111$' \
        || fail "mac29 binary row: ($p29)"
    printf '%s\n' "$p29" | grep -q '^\[00ff\]$' \
        || fail "mac29 zfill hex row: ($p29)"
    say "leg 4 ok: the base family execs on the mac host (x/X/o/b + the mask law, native29)"
    # N1.1f cut 3: the format VERB — the builder family over the
    # row-preserving widening (buf_alloc's Buf2 dst + the nb_*
    # composites + the [np-8] len reloads on full pointers)
    cp tests/ir/native54.rho "$TMP/mac54.rho"
    cap 120 ./build/rho-self build "$TMP/mac54.rho" --target=darwin/arm64 \
        >"$TMP/mac54.log" 2>&1 \
        || fail "rho-self native-mac format-verb build: $(tail -1 "$TMP/mac54.log")"
    chmod +x "$TMP/mac54.darwin-arm64"
    fvo=$(cap 20 "$TMP/mac54.darwin-arm64" 2>/dev/null)
    fvrc=$(cap 20 "$TMP/mac54.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$fvrc" = 42 ] || fail "mac54 exec: expected rc=42, got '$fvrc'"
    printf '%s\n' "$fvo" | grep -q '^abc-def/true false/\[   42\]\[42   \]\[ 42  \]\[-0042\]$' \
        || fail "mac54 format-verb row: ($fvo)"
    printf '%s\n' "$fvo" | grep -q '^\[18446744073709551615\]$' \
        || fail "mac54 u64 width row: ($fvo)"
    say "leg 4 ok: the format verb execs on the mac host (the builder family + equality, exit 42)"
    # N1.1f cut 4: the float family — the bn kernels + both sprint
    # cores + both hole lanes seat directly (no syscalls, no
    # absolute refs); the leg-3 goldens pin the laws on the host
    cp tests/ir/native17.rho "$TMP/mac17.rho"
    cap 120 ./build/rho-self build "$TMP/mac17.rho" --target=darwin/arm64 \
        >"$TMP/mac17.log" 2>&1 \
        || fail "rho-self native-mac float build: $(tail -1 "$TMP/mac17.log")"
    chmod +x "$TMP/mac17.darwin-arm64"
    f17=$(cap 20 "$TMP/mac17.darwin-arm64" 2>/dev/null)
    f17rc=$(cap 20 "$TMP/mac17.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$f17rc" = 0 ] || fail "mac17 exec: expected rc=0, got '$f17rc'"
    printf '%s\n' "$f17" | grep -q '^0.00 1 -1.5$' \
        || fail "mac17 fix row: ($f17)"
    printf '%s\n' "$f17" | grep -q '^\[-0003.14\]$' \
        || fail "mac17 zfill row: ($f17)"
    printf '%s\n' "$f17" | grep -q '^\[  3.14  \]$' \
        || fail "mac17 center row: ($f17)"
    printf '%s\n' "$f17" | grep -q '^nan inf -inf$' \
        || fail "mac17 specials row: ($f17)"
    printf '%s\n' "$f17" | awk 'NR==14 && length($0)==101 {found=1} END { exit found?0:1 }' \
        || fail "mac17 prec-99 row: ($f17)"
    printf '%s\n' "$f17" | grep -q '^2.5-0.123$' \
        || fail "mac17 format-verb float row: ($f17)"
    say "leg 4 ok: the float family execs on the mac host (both fmt lanes, the specials, exit 0)"
    # N1.1f cut 5: the io family — the darwin error law (negate
    # the positive errno under C) + the buf-ptr normalizer; exec'd
    # INSIDE $TMP (the suite writes rho_io_suite.txt)
    cp tests/ir/native42.rho "$TMP/mac42.rho"
    cap 120 ./build/rho-self build "$TMP/mac42.rho" --target=darwin/arm64 \
        >"$TMP/mac42.log" 2>&1 \
        || fail "rho-self native-mac io build: $(tail -1 "$TMP/mac42.log")"
    chmod +x "$TMP/mac42.darwin-arm64"
    o42=$(cd "$TMP" && cap 20 ./mac42.darwin-arm64 2>/dev/null)
    o42rc=$(cd "$TMP" && cap 20 ./mac42.darwin-arm64 >/dev/null 2>&1; echo $?)
    [ "$o42rc" = 0 ] || fail "mac42 exec: expected rc=0, got '$o42rc'"
    printf '%s\n' "$o42" | grep -q '^absent: open failed$' \
        || fail "mac42 absent row: ($o42)"
    printf '%s\n' "$o42" | grep -q '^round-trip: \[hi$' \
        || fail "mac42 round-trip row: ($o42)"
    say "leg 4 ok: the io family execs on the mac host (write/rewrite/absent/round-trip, exit 0) — every named darwin wall down"
    # N1.1f cut 6: the FNV hash family — the scalar seats direct,
    # the str twin through the dual-test ptr normalizer
    cp tests/ir/native55.rho "$TMP/mac55.rho"
    cap 120 ./build/rho-self build "$TMP/mac55.rho" --target=darwin/arm64 \
        >"$TMP/mac55.log" 2>&1 \
        || fail "rho-self native-mac fnv build: $(tail -1 "$TMP/mac55.log")"
    chmod +x "$TMP/mac55.darwin-arm64"
    o55=$(cap 20 "$TMP/mac55.darwin-arm64" 2>/dev/null)
    o55rc=$(cap 20 "$TMP/mac55.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$o55rc" = 42 ] || fail "mac55 exec: expected rc=42, got '$o55rc'"
    printf '%s\n' "$o55" | grep -q '^maps 7 3 2 2 2 1$' \
        || fail "mac55 maps row: ($o55)"
    say "leg 4 ok: the FNV hash family execs on the mac host (every key kind, ±0.0 one key, exit 42)"
    # N1.1f cut 6: Neg/Not + the I32 sign law (the chained neg,
    # the slice-loaded negative, the float negate)
    cp tests/ir/native56.rho "$TMP/mac56.rho"
    cap 120 ./build/rho-self build "$TMP/mac56.rho" --target=darwin/arm64 \
        >"$TMP/mac56.log" 2>&1 \
        || fail "rho-self native-mac neg build: $(tail -1 "$TMP/mac56.log")"
    chmod +x "$TMP/mac56.darwin-arm64"
    o56=$(cap 20 "$TMP/mac56.darwin-arm64" 2>/dev/null)
    o56rc=$(cap 20 "$TMP/mac56.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$o56rc" = 42 ] || fail "mac56 exec: expected rc=42, got '$o56rc'"
    # f3668fe's integral fast path prints -0.0 (the corpus 013
    # row's own pin; the cli56 row's mac twin)
    printf '%s\n' "$o56" | grep -q '^negz=-0\.0$' \
        || fail "mac56 -0 row: ($o56)"
    printf '%s\n' "$o56" | grep -q '^neg=-5 not=-6 sum=-2147483650 negd=-1.5$' \
        || fail "mac56 tail row: ($o56)"
    say "leg 4 ok: Neg/Not + the I32 sign law exec on the mac host (exit 42)"
    # N1.1f cut 6: the minimal fnv pin (the battery's own file)
    cp tests/ir/native57.rho "$TMP/mac57.rho"
    cap 120 ./build/rho-self build "$TMP/mac57.rho" --target=darwin/arm64 \
        >"$TMP/mac57.log" 2>&1 \
        || fail "rho-self native-mac fnv-min build: $(tail -1 "$TMP/mac57.log")"
    chmod +x "$TMP/mac57.darwin-arm64"
    o57rc=$(cap 20 "$TMP/mac57.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$o57rc" = 42 ] || fail "mac57 exec: expected rc=42, got '$o57rc'"
    say "leg 4 ok: the minimal fnv pin execs on the mac host (one i64-key Map, exit 42)"
    # session 51: THE REF-WIDTH LAW — multi-ref structs over the
    # 4-byte packed lanes; on mac the lanes hold window OFFSETS,
    # the load-site dual test + the retain/release boundary
    # normalizers rebuild the pointers
    cp tests/ir/native58.rho "$TMP/mac58.rho"
    cap 120 ./build/rho-self build "$TMP/mac58.rho" --target=darwin/arm64 \
        >"$TMP/mac58.log" 2>&1 \
        || fail "rho-self native-mac refwidth build: $(tail -1 "$TMP/mac58.log")"
    chmod +x "$TMP/mac58.darwin-arm64"
    o58=$(cap 20 "$TMP/mac58.darwin-arm64" 2>/dev/null)
    o58rc=$(cap 20 "$TMP/mac58.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$o58rc" = 42 ] || fail "mac58 exec: expected rc=42, got '$o58rc'"
    printf '%s\n' "$o58" | grep -q '^sums 33 4 200 4$' \
        || fail "mac58 sums row: ($o58)"
    say "leg 4 ok: the ref-width law execs on the mac host (packed ref fields + the window reconstruction, exit 42)"
    # session 51: the callee-saved exclusion — a GPR-pressure drop
    # hook spills to its frame, never seating rbx/r12..r15 (where
    # the rt fns park state across their calls)
    cp tests/ir/native59.rho "$TMP/mac59.rho"
    cap 120 ./build/rho-self build "$TMP/mac59.rho" --target=darwin/arm64 \
        >"$TMP/mac59.log" 2>&1 \
        || fail "rho-self native-mac pressure build: $(tail -1 "$TMP/mac59.log")"
    chmod +x "$TMP/mac59.darwin-arm64"
    o59rc=$(cap 20 "$TMP/mac59.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$o59rc" = 42 ] || fail "mac59 exec: expected rc=42, got '$o59rc'"
    say "leg 4 ok: the callee-saved exclusion execs on the mac host (the pressure drop hook, exit 42)"
    # session 52: THE UNALIGNED-WIDE LAW — enum payload lanes at
    # tag+4 (the f64/i64/string-payload seats) through the x11
    # LEA + zero-offset forms; also carries the stamp-seat and
    # both-spilled store laws (the full main is the pressure row)
    cp tests/ir/native62.rho "$TMP/mac62.rho"
    cap 120 ./build/rho-self build "$TMP/mac62.rho" --target=darwin/arm64 \
        >"$TMP/mac62.log" 2>&1 \
        || fail "rho-self native-mac wide build: $(tail -1 "$TMP/mac62.log")"
    chmod +x "$TMP/mac62.darwin-arm64"
    o62=$(cap 20 "$TMP/mac62.darwin-arm64" 2>/dev/null)
    o62rc=$(cap 20 "$TMP/mac62.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$o62rc" = 42 ] || fail "mac62 exec: expected rc=42, got '$o62rc'"
    printf '%s\n' "$o62" | grep -q '^wide ok$' \
        || fail "mac62 wide-ok row: ($o62)"
    say "leg 4 ok: the unaligned-wide law execs on the mac host (payload lanes at tag+4, exit 42)"
    # session 52: THE F32 MEMORY SEAT — f32 fields through the
    # S-width forms with the narrowing stores
    cp tests/ir/native63.rho "$TMP/mac63.rho"
    cap 120 ./build/rho-self build "$TMP/mac63.rho" --target=darwin/arm64 \
        >"$TMP/mac63.log" 2>&1 \
        || fail "rho-self native-mac f32seat build: $(tail -1 "$TMP/mac63.log")"
    chmod +x "$TMP/mac63.darwin-arm64"
    o63rc=$(cap 20 "$TMP/mac63.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$o63rc" = 42 ] || fail "mac63 exec: expected rc=42, got '$o63rc'"
    say "leg 4 ok: the f32 memory seat execs on the mac host (S-width fields + narrowing stores, exit 42)"
    # N1.1g cut 2: the eq engine's darwin seat — the state and
    # the step table through the x27 window, the trap through
    # the x16 syscall convention
    cp tests/ir/native60.rho "$TMP/mac60.rho"
    cap 120 ./build/rho-self build "$TMP/mac60.rho" --target=darwin/arm64 \
        >"$TMP/mac60.log" 2>&1 \
        || fail "rho-self native-mac eq build: $(tail -1 "$TMP/mac60.log")"
    chmod +x "$TMP/mac60.darwin-arm64"
    o60=$(cap 20 "$TMP/mac60.darwin-arm64" 2>/dev/null)
    o60rc=$(cap 20 "$TMP/mac60.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$o60rc" = 42 ] || fail "mac60 exec: expected rc=42, got '$o60rc'"
    printf '%s\n' "$o60" | grep -q '^eq ok$' \
        || fail "mac60 eq-ok row: ($o60)"
    say "leg 4 ok: the eq engine execs on the mac host (the window-routed state, exit 42)"
    cp tests/ir/native61.rho "$TMP/mac61.rho"
    cap 120 ./build/rho-self build "$TMP/mac61.rho" --target=darwin/arm64 \
        >"$TMP/mac61.log" 2>&1 \
        || fail "rho-self native-mac eqcycle build: $(tail -1 "$TMP/mac61.log")"
    chmod +x "$TMP/mac61.darwin-arm64"
    o61=$(cap 20 "$TMP/mac61.darwin-arm64" 2>&1)
    o61rc=$(cap 20 "$TMP/mac61.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$o61rc" = 101 ] || fail "mac61 exec: expected rc=101, got '$o61rc'"
    printf '%s\n' "$o61" | grep -q '^panic: eq cycle$' \
        || fail "mac61 cycle line: ($o61)"
    say "leg 4 ok: the eq cycle panics on the mac host (rc 101 + the wasm lane's line)"
    # session 53: the eq boundary laws (the strict bound, the
    # inclusive copy count, the re-base store — the amd64 audit's
    # own row, proven on the mac seat too)
    cp tests/ir/native64.rho "$TMP/mac64.rho"
    cap 120 ./build/rho-self build "$TMP/mac64.rho" --target=darwin/arm64 \
        >"$TMP/mac64.log" 2>&1 \
        || fail "rho-self native-mac eqboundary build: $(tail -1 "$TMP/mac64.log")"
    chmod +x "$TMP/mac64.darwin-arm64"
    o64=$(cap 20 "$TMP/mac64.darwin-arm64" 2>/dev/null)
    o64rc=$(cap 20 "$TMP/mac64.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$o64rc" = 42 ] || fail "mac64 exec: expected rc=42, got '$o64rc'"
    printf '%s\n' "$o64" | grep -q '^boundary ok$' \
        || fail "mac64 boundary-ok row: ($o64)"
    say "leg 4 ok: the eq boundary laws exec on the mac host (exit 42)"
    # N1.1h cut 2: the hash engine on the mac host (the acc
    # helpers own the x27 state seat — the MAC BSS LAW)
    cp tests/ir/native65.rho "$TMP/mac65.rho"
    cap 120 ./build/rho-self build "$TMP/mac65.rho" --target=darwin/arm64 \
        >"$TMP/mac65.log" 2>&1 \
        || fail "rho-self native-mac hash build: $(tail -1 "$TMP/mac65.log")"
    chmod +x "$TMP/mac65.darwin-arm64"
    o65=$(cap 20 "$TMP/mac65.darwin-arm64" 2>/dev/null)
    o65rc=$(cap 20 "$TMP/mac65.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$o65rc" = 42 ] || fail "mac65 exec: expected rc=42, got '$o65rc'"
    printf '%s\n' "$o65" | grep -q '^hash ok$' \
        || fail "mac65 hash-ok row: ($o65)"
    say "leg 4 ok: the hash engine execs on the mac host (struct keys, exit 42)"
    cp tests/ir/native66.rho "$TMP/mac66.rho"
    cap 120 ./build/rho-self build "$TMP/mac66.rho" --target=darwin/arm64 \
        >"$TMP/mac66.log" 2>&1 \
        || fail "rho-self native-mac hashcycle build: $(tail -1 "$TMP/mac66.log")"
    chmod +x "$TMP/mac66.darwin-arm64"
    o66=$(cap 20 "$TMP/mac66.darwin-arm64" 2>&1)
    o66rc=$(cap 20 "$TMP/mac66.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$o66rc" = 101 ] || fail "mac66 exec: expected rc=101, got '$o66rc'"
    printf '%s\n' "$o66" | grep -q '^panic: hash cycle$' \
        || fail "mac66 cycle line: ($o66)"
    say "leg 4 ok: the hash cycle panics on the mac host (rc 101 + the wasm lane's line)"
    # N1.1i cut 1: the static cells on the mac host (the x27 seat)
    cp tests/ir/native68.rho "$TMP/mac68.rho"
    cap 120 ./build/rho-self build "$TMP/mac68.rho" --target=darwin/arm64 \
        >"$TMP/mac68.log" 2>&1 \
        || fail "rho-self native-mac statics build: $(tail -1 "$TMP/mac68.log")"
    chmod +x "$TMP/mac68.darwin-arm64"
    o68=$(cap 20 "$TMP/mac68.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$o68" = 42 ] || fail "mac68 exec: expected rc=42, got '$o68'"
    say "leg 4 ok: the static cells exec on the mac host (every lane, exit 42)"
    # N1.1i cut 2: the string statics (the pair cell) + the boundary
    # pool law on the mac host — the prints-first seat
    cp tests/ir/native69.rho "$TMP/mac69.rho"
    cap 120 ./build/rho-self build "$TMP/mac69.rho" --target=darwin/arm64 \
        >"$TMP/mac69.log" 2>&1 \
        || fail "rho-self native-mac string-statics build: $(tail -1 "$TMP/mac69.log")"
    chmod +x "$TMP/mac69.darwin-arm64"
    o69=$(cap 20 "$TMP/mac69.darwin-arm64" 2>/dev/null)
    o69rc=$(cap 20 "$TMP/mac69.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$o69rc" = 42 ] || fail "mac69 exec: expected rc=42, got '$o69rc'"
    printf '%s\n' "$o69" | grep -q '^label=eightchr brand=eightchr-x$' \
        || fail "mac69 row: ($o69)"
    say "leg 4 ok: the string statics exec on the mac host (the pair cell's lanes, exit 42)"
    cp tests/ir/native72.rho "$TMP/mac72.rho"
    cap 120 ./build/rho-self build "$TMP/mac72.rho" --target=darwin/arm64 \
        >"$TMP/mac72.log" 2>&1 \
        || fail "rho-self native-mac boundary build: $(tail -1 "$TMP/mac72.log")"
    chmod +x "$TMP/mac72.darwin-arm64"
    o72=$(cap 20 "$TMP/mac72.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$o72" = 42 ] || fail "mac72 exec: expected rc=42, got '$o72'"
    say "leg 4 ok: the boundary pool law execs on the mac host (the empty string of a zero-byte pool, exit 42)"
    # the weak family on the mac host (the mac table rides the
    # seat-free linux arms — this row is that law's exec pin)
    cp tests/ir/native73.rho "$TMP/mac73.rho"
    cap 120 ./build/rho-self build "$TMP/mac73.rho" --target=darwin/arm64 \
        >"$TMP/mac73.log" 2>&1 \
        || fail "rho-self native-mac weak build: $(tail -1 "$TMP/mac73.log")"
    chmod +x "$TMP/mac73.darwin-arm64"
    o73=$(cap 20 "$TMP/mac73.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$o73" = 42 ] || fail "mac73 exec: expected rc=42, got '$o73'"
    say "leg 4 ok: the weak family execs on the mac host (views, the masked death, exit 42)"
    # session 59: the managed slice-element walkers on the mac
    # host (the bss table's slice band; the drops in the wasm
    # lane's own order — the full-output compare)
    cp tests/ir/native74.rho "$TMP/mac74.rho"
    cap 120 ./build/rho-self build "$TMP/mac74.rho" --target=darwin/arm64 \
        >"$TMP/mac74.log" 2>&1 \
        || fail "rho-self native-mac walker build: $(tail -1 "$TMP/mac74.log")"
    chmod +x "$TMP/mac74.darwin-arm64"
    o74=$(cap 20 "$TMP/mac74.darwin-arm64" 2>/dev/null)
    o74rc=$(cap 20 "$TMP/mac74.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$o74rc" = 42 ] || fail "mac74 exec: expected rc=42, got '$o74rc'"
    printf 'd3\nd2\nd1\nd7\nok74\nd10\nd11\n' > "$TMP/mac74.exp"
    printf '%s\n' "$o74" > "$TMP/mac74.out"
    cmp -s "$TMP/mac74.exp" "$TMP/mac74.out" \
        || fail "mac74 walker order: ($(cat "$TMP/mac74.out" | tr '\n' ' '))"
    say "leg 4 ok: the managed slice-element walkers exec on the mac host (drops in the wasm lane's order, exit 42)"
    # session 60: THE PAIR-CELL ELEMENT SURFACE on the mac host —
    # the retained-pointer law's own seat (a mac cell lane holds
    # the window OFFSET; only the rt's dual test rebuilds it, so
    # the read parks the sretain result — a raw lane as a load
    # base fault-loops the chained [][]i32 read); the full stdout
    # is byte-pinned against boot's reference. NOTE the mac
    # exec-cache law: the artifact is COPIED to a fresh name
    # before exec — overwriting a path whose old image is hung
    # poisons the kernel's cached state for that inode (dyld
    # hangs on the NEXT exec of the same path)
    cp tests/ir/native75.rho "$TMP/mac75.rho"
    cap 120 ./build/rho-self build "$TMP/mac75.rho" --target=darwin/arm64 \
        >"$TMP/mac75.log" 2>&1 \
        || fail "rho-self native-mac pair-cell build: $(tail -1 "$TMP/mac75.log")"
    cp "$TMP/mac75.darwin-arm64" "$TMP/mac75.run"
    chmod +x "$TMP/mac75.run"
    o75=$(cap 20 "$TMP/mac75.run" 2>/dev/null)
    o75rc=$(cap 20 "$TMP/mac75.run" >/dev/null 2>&1; echo $?)
    [ "$o75rc" = 42 ] || fail "mac75 exec: expected rc=42, got '$o75rc'"
    printf 'abc|de\nabc\nabc\nde\nxy xy xy\nxy xy\none TWO three\n[head] (tail)\n1 3 4 5\n2 1 3\nok75\n' > "$TMP/mac75.exp"
    printf '%s\n' "$o75" > "$TMP/mac75.out"
    cmp -s "$TMP/mac75.exp" "$TMP/mac75.out" \
        || fail "mac75 pair-cell surface: ($(cat "$TMP/mac75.out" | tr '\n' ' '))"
    say "leg 4 ok: the pair-cell element surface execs on the mac host ([]string + [][]i32, boot's bytes, exit 42)"
    # session 60's second cut: THE FLOAT<->INT CAST FAMILY on the
    # mac host — and the ride-along: the float formatter's own
    # rt dep chain (k.append -> nmemcpy -> k.buf_alloc -> k.alloc
    # -> nalloc) now seeds under wants_nflt (a pure float-print
    # program trips no k.* user call; the mac build died on the
    # dangling fn_k.append label — a latent mac-lane defect this
    # E2E caught). Fresh-name copy per the mac exec-cache law
    cp tests/ir/native76.rho "$TMP/mac76.rho"
    cap 120 ./build/rho-self build "$TMP/mac76.rho" --target=darwin/arm64 \
        >"$TMP/mac76.log" 2>&1 \
        || fail "rho-self native-mac cast build: $(tail -1 "$TMP/mac76.log")"
    cp "$TMP/mac76.darwin-arm64" "$TMP/mac76.run"
    chmod +x "$TMP/mac76.run"
    o76=$(cap 20 "$TMP/mac76.run" 2>/dev/null)
    o76rc=$(cap 20 "$TMP/mac76.run" >/dev/null 2>&1; echo $?)
    [ "$o76rc" = 42 ] || fail "mac76 exec: expected rc=42, got '$o76rc'"
    printf '1 -1\n2147483647 2147483647 2147483647 -2147483648\n0 0\n9223372036854775807 -9223372036854775808\n2147483647 9223372036854775807\n2 2147483647 -2147483648 9223372036854775807\npre\n5\n65\n9\n-7.0 4000000000.0 18446744073709552000.0\n2.0\nok76\n' > "$TMP/mac76.exp"
    printf '%s\n' "$o76" > "$TMP/mac76.out"
    cmp -s "$TMP/mac76.exp" "$TMP/mac76.out" \
        || fail "mac76 cast family: ($(cat "$TMP/mac76.out" | tr '\n' ' '))"
    say "leg 4 ok: the float<->int cast family execs on the mac host (trunc_sat edges + int converts, boot's bytes, exit 42)"
    cp tests/ir/native77.rho "$TMP/mac77.rho"
    cap 120 ./build/rho-self build "$TMP/mac77.rho" --target=darwin/arm64 \
        >"$TMP/mac77.log" 2>&1 \
        || fail "rho-self native-mac int->f32 build: $(tail -1 "$TMP/mac77.log")"
    cp "$TMP/mac77.darwin-arm64" "$TMP/mac77.run"
    chmod +x "$TMP/mac77.run"
    o77=$(cap 20 "$TMP/mac77.run" 2>/dev/null)
    o77rc=$(cap 20 "$TMP/mac77.run" >/dev/null 2>&1; echo $?)
    [ "$o77rc" = 42 ] || fail "mac77 exec: expected rc=42, got '$o77rc'"
    printf -- '-7.0 4000000000.0 -9.0 7.0\n9007199254740992.0 16777216.0 16777215.0\n-9223372036854775800.0 18446744073709552000.0\n3.5 0.0\npre\n12345678848.0\n45.0\n0 0 0\n-7.0 -7.0\nok77\n' > "$TMP/mac77.exp"
    printf '%s\n' "$o77" > "$TMP/mac77.out"
    cmp -s "$TMP/mac77.exp" "$TMP/mac77.out" \
        || fail "mac77 int->f32 seat: ($(cat "$TMP/mac77.out" | tr '\n' ' '))"
    say "leg 4 ok: the int->f32 seat execs on the mac host (all four converts + the edge tail, boot's bytes, exit 42)"
    cp tests/ir/native78.rho "$TMP/mac78.rho"
    cap 120 ./build/rho-self build "$TMP/mac78.rho" --target=darwin/arm64 \
        >"$TMP/mac78.log" 2>&1 \
        || fail "rho-self native-mac float-eq build: $(tail -1 "$TMP/mac78.log")"
    cp "$TMP/mac78.darwin-arm64" "$TMP/mac78.run"
    chmod +x "$TMP/mac78.run"
    o78=$(cap 20 "$TMP/mac78.run" 2>/dev/null)
    o78rc=$(cap 20 "$TMP/mac78.run" >/dev/null 2>&1; echo $?)
    [ "$o78rc" = 42 ] || fail "mac78 exec: expected rc=42, got '$o78rc'"
    printf 'eqf ok\n' > "$TMP/mac78.exp"
    printf '%s\n' "$o78" > "$TMP/mac78.out"
    cmp -s "$TMP/mac78.exp" "$TMP/mac78.out" \
        || fail "mac78 float-eq: ($(cat "$TMP/mac78.out" | tr '\n' ' '))"
    say "leg 4 ok: the float-slot eq family execs on the mac host (numeric slots, NaN, the f64 payload — exit 42)"
    cp tests/ir/native79.rho "$TMP/mac79.rho"
    cap 120 ./build/rho-self build "$TMP/mac79.rho" --target=darwin/arm64 \
        >"$TMP/mac79.log" 2>&1 \
        || fail "rho-self native-mac enum-tag build: $(tail -1 "$TMP/mac79.log")"
    cp "$TMP/mac79.darwin-arm64" "$TMP/mac79.run"
    chmod +x "$TMP/mac79.run"
    o79=$(cap 20 "$TMP/mac79.run" 2>/dev/null)
    o79rc=$(cap 20 "$TMP/mac79.run" >/dev/null 2>&1; echo $?)
    [ "$o79rc" = 42 ] || fail "mac79 exec: expected rc=42, got '$o79rc'"
    printf 'etag ok\n' > "$TMP/mac79.exp"
    printf '%s\n' "$o79" > "$TMP/mac79.out"
    cmp -s "$TMP/mac79.exp" "$TMP/mac79.out" \
        || fail "mac79 enum-tag: ($(cat "$TMP/mac79.out" | tr '\n' ' '))"
    say "leg 4 ok: the enum-tag as family execs on the mac host (the ring leg-2 unblocker — exit 42)"
    cp tests/ir/native80.rho "$TMP/mac80.rho"
    cap 120 ./build/rho-self build "$TMP/mac80.rho" --target=darwin/arm64 \
        >"$TMP/mac80.log" 2>&1 \
        || fail "rho-self native-mac sub32 build: $(tail -1 "$TMP/mac80.log")"
    cp "$TMP/mac80.darwin-arm64" "$TMP/mac80.run"
    chmod +x "$TMP/mac80.run"
    o80=$(cap 20 "$TMP/mac80.run" 2>/dev/null)
    o80rc=$(cap 20 "$TMP/mac80.run" >/dev/null 2>&1; echo $?)
    [ "$o80rc" = 42 ] || fail "mac80 exec: expected rc=42, got '$o80rc'"
    printf '44 -1 4464 25536\n' > "$TMP/mac80.exp"
    printf '%s\n' "$o80" > "$TMP/mac80.out"
    cmp -s "$TMP/mac80.exp" "$TMP/mac80.out" \
        || fail "mac80 sub32: ($(cat "$TMP/mac80.out" | tr '\n' ' '))"
    say "leg 4 ok: the sub-32 truncation family execs on the mac host (u8/i8/u16/i16 wrap + widen, boot's bytes — exit 42)"
    cp tests/ir/native81.rho "$TMP/mac81.rho"
    cap 500 ./build/rho-self build "$TMP/mac81.rho" --target=darwin/arm64 \
        >"$TMP/mac81.log" 2>&1 \
        || fail "rho-self native-mac park81 build: $(tail -1 "$TMP/mac81.log")"
    cp "$TMP/mac81.darwin-arm64" "$TMP/mac81.run"
    chmod +x "$TMP/mac81.run"
    o81=$(cap 20 "$TMP/mac81.run" 2>/dev/null)
    o81rc=$(cap 20 "$TMP/mac81.run" >/dev/null 2>&1; echo $?)
    [ "$o81rc" = 42 ] || fail "mac81 exec: expected rc=42, got '$o81rc'"
    printf 'park81 ok\n' > "$TMP/mac81.exp"
    printf '%s\n' "$o81" > "$TMP/mac81.out"
    cmp -s "$TMP/mac81.exp" "$TMP/mac81.out" \
        || fail "mac81 park: ($(cat "$TMP/mac81.out" | tr '\n' ' '))"
    say "leg 4 ok: the slot-reuse park chain execs on the mac host (600 reused seats, value-checked — exit 42)"
    cp tests/ir/native82.rho "$TMP/mac82.rho"
    cap 120 ./build/rho-self build "$TMP/mac82.rho" --target=darwin/arm64 \
        >"$TMP/mac82.log" 2>&1 \
        || fail "rho-self native-mac scalar-top build: $(tail -1 "$TMP/mac82.log")"
    cp "$TMP/mac82.darwin-arm64" "$TMP/mac82.run"
    chmod +x "$TMP/mac82.run"
    o82=$(cap 20 "$TMP/mac82.run" 2>/dev/null)
    o82rc=$(cap 20 "$TMP/mac82.run" >/dev/null 2>&1; echo $?)
    [ "$o82rc" = 42 ] || fail "mac82 exec: expected rc=42, got '$o82rc'"
    printf 'scalar-top ok\n' > "$TMP/mac82.exp"
    printf '%s\n' "$o82" > "$TMP/mac82.out"
    cmp -s "$TMP/mac82.exp" "$TMP/mac82.out" \
        || fail "mac82 scalar-top: ($(cat "$TMP/mac82.out" | tr '\n' ' '))"
    say "leg 4 ok: the scalar-top match family execs on the mac host (bool/int/float/or rows, value-checked — exit 42)"
    cp tests/ir/native84.rho "$TMP/mac84.rho"
    cap 120 ./build/rho-self build "$TMP/mac84.rho" --target=darwin/arm64 \
        > "$TMP/mac84.log" 2>&1 \
        || fail "rho-self native-mac strpat build: $(tail -1 "$TMP/mac84.log")"
    cp "$TMP/mac84.darwin-arm64" "$TMP/mac84.run"
    chmod +x "$TMP/mac84.run"
    o84=$(cap 20 "$TMP/mac84.run" 2>/dev/null)
    o84rc=$(cap 20 "$TMP/mac84.run" >/dev/null 2>&1; echo $?)
    [ "$o84rc" = 42 ] || fail "mac84 exec: expected rc=42, got '$o84rc'"
    printf 'strpat ok\n' > "$TMP/mac84.exp"
    printf '%s\n' "$o84" > "$TMP/mac84.out"
    cmp -s "$TMP/mac84.exp" "$TMP/mac84.out" \
        || fail "mac84 strpat: ($(cat "$TMP/mac84.out" | tr '\n' ' '))"
    say "leg 4 ok: the string-literal pattern family execs on the mac host (byte equality, row contexts, value-checked — exit 42)"
    cp tests/ir/native85.rho "$TMP/mac85.rho"
    cap 120 ./build/rho-self build "$TMP/mac85.rho" --target=darwin/arm64 \
        > "$TMP/mac85.log" 2>&1 \
        || fail "rho-self native-mac structpat build: $(tail -1 "$TMP/mac85.log")"
    cp "$TMP/mac85.darwin-arm64" "$TMP/mac85.run"
    chmod +x "$TMP/mac85.run"
    o85=$(cap 20 "$TMP/mac85.run" 2>/dev/null)
    o85rc=$(cap 20 "$TMP/mac85.run" >/dev/null 2>&1; echo $?)
    [ "$o85rc" = 42 ] || fail "mac85 exec: expected rc=42, got '$o85rc'"
    printf 'structpat ok\n' > "$TMP/mac85.exp"
    printf '%s\n' "$o85" > "$TMP/mac85.out"
    cmp -s "$TMP/mac85.exp" "$TMP/mac85.out" \
        || fail "mac85 structpat: ($(cat "$TMP/mac85.out" | tr '\n' ' '))"
    say "leg 4 ok: the struct-pattern family execs on the mac host (byte-offset field tests, nested + generic + string/f64 fields, value-checked — exit 42)"
    cp tests/ir/native83.rho "$TMP/mac83.rho"
    cap 120 ./build/rho-self build "$TMP/mac83.rho" --target=darwin/arm64 \
        > "$TMP/mac83.log" 2>&1 \
        || fail "rho-self native-mac rowlit build: $(tail -1 "$TMP/mac83.log")"
    cp "$TMP/mac83.darwin-arm64" "$TMP/mac83.run"
    chmod +x "$TMP/mac83.run"
    o83=$(cap 20 "$TMP/mac83.run" 2>/dev/null)
    o83rc=$(cap 20 "$TMP/mac83.run" >/dev/null 2>&1; echo $?)
    [ "$o83rc" = 42 ] || fail "mac83 exec: expected rc=42, got '$o83rc'"
    printf 'row-lit ok\n' > "$TMP/mac83.exp"
    printf '%s\n' "$o83" > "$TMP/mac83.out"
    cmp -s "$TMP/mac83.exp" "$TMP/mac83.out" \
        || fail "mac83 rowlit: ($(cat "$TMP/mac83.out" | tr '\n' ' '))"
    say "leg 4 ok: the row-context literal family execs on the mac host (bool/float/int payload literals, negative sub-32 rows — value-checked, exit 42)"
    cp tests/ir/native86.rho "$TMP/mac86.rho"
    cap 120 ./build/rho-self build "$TMP/mac86.rho" --target=darwin/arm64 \
        > "$TMP/mac86.log" 2>&1 \
        || fail "rho-self native-mac formlaw build: $(tail -1 "$TMP/mac86.log")"
    cp "$TMP/mac86.darwin-arm64" "$TMP/mac86.run"
    chmod +x "$TMP/mac86.run"
    o86=$(cap 20 "$TMP/mac86.run" 2>/dev/null)
    o86rc=$(cap 20 "$TMP/mac86.run" >/dev/null 2>&1; echo $?)
    [ "$o86rc" = 42 ] || fail "mac86 exec: expected rc=42, got '$o86rc'"
    printf 'form-law ok\n' > "$TMP/mac86.exp"
    printf '%s\n' "$o86" > "$TMP/mac86.out"
    cmp -s "$TMP/mac86.exp" "$TMP/mac86.out" \
        || fail "mac86 formlaw: ($(cat "$TMP/mac86.out" | tr '\n' ' '))"
    say "leg 4 ok: the lane-0 form law family execs on the mac host (negatives, wraps, casts, payload parks — value-checked, exit 42)"
    cp tests/ir/native87.rho "$TMP/mac87.rho"
    cap 120 ./build/rho-self build "$TMP/mac87.rho" --target=darwin/arm64 \
        > "$TMP/mac87.log" 2>&1 \
        || fail "rho-self native-mac litstore build: $(tail -1 "$TMP/mac87.log")"
    cp "$TMP/mac87.darwin-arm64" "$TMP/mac87.run"
    chmod +x "$TMP/mac87.run"
    o87=$(cap 20 "$TMP/mac87.run" 2>/dev/null)
    o87rc=$(cap 20 "$TMP/mac87.run" >/dev/null 2>&1; echo $?)
    [ "$o87rc" = 42 ] || fail "mac87 exec: expected rc=42, got '$o87rc'"
    printf 'litstore ok\n' > "$TMP/mac87.exp"
    printf '%s\n' "$o87" > "$TMP/mac87.out"
    cmp -s "$TMP/mac87.exp" "$TMP/mac87.out" \
        || fail "mac87 litstore: ($(cat "$TMP/mac87.out" | tr '\n' ' '))"
    say "leg 4 ok: the literal-field store family execs on the mac host (inline makes + literal fields — value-checked, exit 42)"
    cp tests/ir/native88.rho "$TMP/mac88.rho"
    cap 120 ./build/rho-self build "$TMP/mac88.rho" --target=darwin/arm64 \
        > "$TMP/mac88.log" 2>&1 \
        || fail "rho-self native-mac facts build: $(tail -1 "$TMP/mac88.log")"
    cp "$TMP/mac88.darwin-arm64" "$TMP/mac88.run"
    chmod +x "$TMP/mac88.run"
    o88=$(cap 20 "$TMP/mac88.run" 2>/dev/null)
    o88rc=$(cap 20 "$TMP/mac88.run" >/dev/null 2>&1; echo $?)
    [ "$o88rc" = 42 ] || fail "mac88 exec: expected rc=42, got '$o88rc'"
    printf 'isa=1 os=1 page=16384\n' > "$TMP/mac88.exp"
    printf '%s\n' "$o88" > "$TMP/mac88.out"
    cmp -s "$TMP/mac88.exp" "$TMP/mac88.out" \
        || fail "mac88 facts: ($(cat "$TMP/mac88.out" | tr '\n' ' '))"
    say "leg 4 ok: the native facts triple execs on the mac host (isa=1 os=1 page=16384 — the driver's fold, exit 42)"
    # the std base resolves from the CWD (the smoke runs at the
    # repo root), so the $TMP copy sees std/native like every
    # other leg
    cp tests/ir/native90.rho "$TMP/mac90.rho"
    cap 120 ./build/rho-self build "$TMP/mac90.rho" --target=darwin/arm64 \
        > "$TMP/mac90.log" 2>&1 \
        || fail "rho-self native-mac std.native build: $(tail -1 "$TMP/mac90.log")"
    cp "$TMP/mac90.darwin-arm64" "$TMP/mac90.run"
    chmod +x "$TMP/mac90.run"
    o90=$(cap 20 "$TMP/mac90.run" 2>/dev/null)
    o90rc=$(cap 20 "$TMP/mac90.run" >/dev/null 2>&1; echo $?)
    [ "$o90rc" = 42 ] || fail "mac90 exec: expected rc=42, got '$o90rc'"
    printf 'isa=1 os=1 page=16384\n' > "$TMP/mac90.exp"
    printf '%s\n' "$o90" > "$TMP/mac90.out"
    cmp -s "$TMP/mac90.exp" "$TMP/mac90.out" \
        || fail "mac90 std.native: ($(cat "$TMP/mac90.out" | tr '\n' ' '))"
    say "leg 4 ok: std.native's module facade execs on the mac host (isa=1 os=1 page=16384 — exit 42)"
    # ring81's find, the mac seat: the no-break loop's dead exit
    # tail (the Unreachable term — vfs_file_ancestor's shape; the
    # wasm roads always seated the class, the native isels gained
    # the arm with the trap bytes)
    cp tests/ir/native92.rho "$TMP/mac92.rho"
    cap 120 ./build/rho-self build "$TMP/mac92.rho" --target=darwin/arm64 \
        > "$TMP/mac92.log" 2>&1 \
        || fail "rho-self native-mac no-break build: $(tail -1 "$TMP/mac92.log")"
    cp "$TMP/mac92.darwin-arm64" "$TMP/mac92.run"
    chmod +x "$TMP/mac92.run"
    o92=$(cap 20 "$TMP/mac92.run" 2>/dev/null)
    o92rc=$(cap 20 "$TMP/mac92.run" >/dev/null 2>&1; echo $?)
    [ "$o92rc" = 42 ] || fail "mac92 exec: expected rc=42, got '$o92rc'"
    printf 'a=98 b=35 c=84 d=-7\n' > "$TMP/mac92.exp"
    printf '%s\n' "$o92" > "$TMP/mac92.out"
    cmp -s "$TMP/mac92.exp" "$TMP/mac92.out" \
        || fail "mac92 no-break loop: ($(cat "$TMP/mac92.out" | tr '\n' ' '))"
    say "leg 4 ok: the no-break loop's dead tail execs on the mac host (returns fire, values check — exit 42)"
    # the facts' arity law (the road's own): no args, ever — a
    # probe on the mac seat (the wasm road refuses the table
    # before arity; only a native road reaches this arm)
    printf 'fn main() -> i32 {\n  unsafe {\n    let v = intrinsics.native.isa(1);\n  }\n  return 0;\n}\n' \
        > "$TMP/natarg.rho"
    cap 120 ./build/rho-self build "$TMP/natarg.rho" --target=darwin/arm64 \
        > "$TMP/natarg.log" 2>&1
    narc=$?
    [ "$narc" != 0 ] || fail "the facts arity built (isa takes no args)"
    grep -q "intrinsics.native.isa takes no args" "$TMP/natarg.log" \
        || fail "the facts arity refusal does not name the law: $(tail -1 "$TMP/natarg.log")"
    say "leg 4 ok: the facts' arity refusal names its law (isa takes no args)"
    # 9c-1: THE SELF VENDOR BASE — the rho-pkg layout resolves on
    # the native lane (boot has carried vendor/ since Phase P; the
    # self modsys grows it here). The fixture rides the repo's own
    # tree (tests/modsys/vendor/geomx — the suite's wasm seat);
    # this leg is the native exec seat, plus the two refusal pins
    # on a dynamically built tree: vendor never masks a bad use,
    # and the vendored-std collision names the reserved law
    cap 120 ./build/rho-self build tests/modsys/vendor_base_test.rho --target=darwin/arm64 \
        > "$TMP/vbt.log" 2>&1 \
        || fail "the vendor base build: $(tail -1 "$TMP/vbt.log")"
    chmod +x tests/modsys/vendor_base_test.darwin-arm64
    vout=$(cap 20 ./tests/modsys/vendor_base_test.darwin-arm64 2>/dev/null)
    vrc=$(cap 20 ./tests/modsys/vendor_base_test.darwin-arm64 >/dev/null 2>&1; echo $?)
    rm -f tests/modsys/vendor_base_test.darwin-arm64
    [ "$vrc" = 0 ] || fail "the vendor binary: expected rc=0, got '$vrc'"
    printf 'twice=42\nsix=6\n' > "$TMP/vbt.exp"
    printf '%s\n' "$vout" > "$TMP/vbt.out"
    cmp -s "$TMP/vbt.exp" "$TMP/vbt.out" \
        || fail "the vendor row: ($(cat "$TMP/vbt.out" | tr '\n' ' '))"
    rm -rf "$TMP/nov"
    mkdir -p "$TMP/nov/vendor/geomx" "$TMP/nov/src"
    cp tests/modsys/vendor/geomx/lib.rho "$TMP/nov/vendor/geomx/lib.rho"
    printf 'use nosuch;\nfn main() -> i32 { return 0; }\n' > "$TMP/nov/src/main.rho"
    cap 120 ./build/rho-self build "$TMP/nov/src/main.rho" --target=darwin/arm64 \
        > "$TMP/nov/main.log" 2>&1
    norc=$?
    [ "$norc" != 0 ] || fail "a bad use through the vendor built (vendor never masks it)"
    grep -q "unresolved use 'nosuch'" "$TMP/nov/main.log" \
        || fail "the bad-use refusal does not name the law: $(tail -1 "$TMP/nov/main.log")"
    mkdir -p "$TMP/nov/vendor/std"
    printf 'pub fn evil() -> i32 { return 1; }\n' > "$TMP/nov/vendor/std/lib.rho"
    printf 'use std.io;\nfn main() -> i32 { return 0; }\n' > "$TMP/nov/src/stduse.rho"
    cap 120 ./build/rho-self build "$TMP/nov/src/stduse.rho" --target=darwin/arm64 \
        > "$TMP/nov/stduse.log" 2>&1
    ssrc=$?
    [ "$ssrc" != 0 ] || fail "the vendored-std collision built (it must refuse)"
    grep -q "nothing outside the reserved std/ may be named 'std'" "$TMP/nov/stduse.log" \
        || fail "the vendored-std refusal does not name the law: $(tail -1 "$TMP/nov/stduse.log")"
    # the PRECEDENCE pin: [m.dir, root.dir] before the vendor
    # base — the same name in both places binds the ROOT one (a
    # vendor never masks the tree's own module)
    printf 'pub fn twice(v: i64) -> i64 {\n  return v * 3;\n}\n' > "$TMP/nov/src/geomx.rho"
    printf 'use geomx;\nfn main() -> i32 {\n  printf("three={}", geomx.twice(7));\n  return 0;\n}\n' > "$TMP/nov/src/prec.rho"
    cap 120 ./build/rho-self build "$TMP/nov/src/prec.rho" --target=darwin/arm64 \
        > "$TMP/nov/prec.log" 2>&1 \
        || fail "the precedence build: $(tail -1 "$TMP/nov/prec.log")"
    chmod +x "$TMP/nov/src/prec.darwin-arm64"
    pout=$(cap 20 "$TMP/nov/src/prec.darwin-arm64" 2>/dev/null)
    printf '%s\n' "$pout" | grep -q '^three=21$' \
        || fail "the precedence row is wrong (vendor masked the root module: $pout)"
    # the precedence pin's BOOT twin: the SAME tree through boot's
    # own road (rho run, the Phase P resolution that carried
    # vendor/ first) — the root module wins on both roads
    bpout=$(cap 55 ./build/rho run "$TMP/nov/src/prec.rho" 2>/dev/null)
    printf '%s\n' "$bpout" | grep -q '^three=21$' \
        || fail "the boot precedence row is wrong (vendor masked the root module under boot: $bpout)"
    say "leg 4 ok: the self vendor base — the vendored dep builds + execs natively (twice=42 six=6); the bad-use, vendored-std, and precedence laws named (precedence both roads)"
    # 9c-1/9c-3: THE PKG E2E — a fixture package under the pkg
    # discipline (rho.toml + lock, a vendored dep) whose program
    # consumes BOTH the vendored module and std.native, built
    # natively by the self compiler (the vendor base is the new
    # seat: boot has carried it since Phase P; the self modsys
    # grows it in this cut). The fixture builds through the VERBS
    # (rho.toml is the writer's exact grammar — hand-written
    # manifests refuse)
    rm -rf "$TMP/pkgnat"
    mkdir -p "$TMP/pkgnat/vendor/geom" "$TMP/pkgnat/src"
    printf '// geom — the vendored dependency (a second module)\npub fn twice(v: i64) -> i64 {\n  return v * 2;\n}\n' \
        > "$TMP/pkgnat/vendor/geom/lib.rho"
    printf 'use geom;\nuse std.native;\nfn main() -> i32 {\n  printf("twice={} seat={} page={}\\n", geom.twice(21), native.isa() * 10 + native.os(), native.page_size());\n  return 42;\n}\n' \
        > "$TMP/pkgnat/src/main.rho"
    # the smoke's cwd is the repo root (the top cd); save the
    # absolute rho for the fixture subshell
    RHOABS="$PWD/build/rho"
    ( cd "$TMP/pkgnat" && cap 30 "$RHOABS" pkg init consumer \
        && cap 30 "$RHOABS" pkg add vendor/geom geom \
        && cap 30 "$RHOABS" pkg lock ) >"$TMP/pkgnat.verbs" 2>&1 \
        || fail "the pkg verbs: $(cat "$TMP/pkgnat.verbs")"
    [ -f "$TMP/pkgnat/rho.toml" ] && [ -f "$TMP/pkgnat/rho.lock" ] \
        || fail "the pkg verbs left no manifest/lock"
    cap 120 ./build/rho-self build "$TMP/pkgnat/src/main.rho" --target=darwin/arm64 \
        > "$TMP/pkgnat.log" 2>&1 \
        || fail "rho-self native pkg build: $(tail -1 "$TMP/pkgnat.log")"
    cp "$TMP/pkgnat/src/main.darwin-arm64" "$TMP/pkgnat.run"
    chmod +x "$TMP/pkgnat.run"
    opkg=$(cap 20 "$TMP/pkgnat.run" 2>/dev/null)
    opkgrc=$(cap 20 "$TMP/pkgnat.run" >/dev/null 2>&1; echo $?)
    [ "$opkgrc" = 42 ] || fail "the pkg binary: expected rc=42, got '$opkgrc'"
    printf 'twice=42 seat=11 page=16384\n' > "$TMP/pkgnat.exp"
    printf '%s\n' "$opkg" > "$TMP/pkgnat.out"
    cmp -s "$TMP/pkgnat.exp" "$TMP/pkgnat.out" \
        || fail "the pkg row: ($(cat "$TMP/pkgnat.out" | tr '\n' ' '))"
    # the refusal pins ride the same fixture: the vendored-std
    # collision and the wasm-road refusal of std.native (the
    # target split holds transitively through the wrapper)
    mkdir -p "$TMP/pkgnat/vendor/std"
    printf 'pub fn evil() -> i32 { return 1; }\n' > "$TMP/pkgnat/vendor/std/lib.rho"
    printf 'use std.io;\nfn main() -> i32 { return 0; }\n' > "$TMP/pkgnat/src/stduse.rho"
    cap 120 ./build/rho-self build "$TMP/pkgnat/src/stduse.rho" --target=darwin/arm64 \
        > "$TMP/stduse.log" 2>&1
    ssrc=$?
    [ "$ssrc" != 0 ] || fail "the vendored-std collision built (it must refuse)"
    grep -q "nothing outside the reserved std/ may be named 'std'" "$TMP/stduse.log" \
        || fail "the vendored-std refusal does not name the law: $(tail -1 "$TMP/stduse.log")"
    rm -rf "$TMP/pkgnat/vendor/std"
    cap 120 ./build/rho-self build "$TMP/pkgnat/src/main.rho" > "$TMP/natwasm.log" 2>&1
    nwrc=$?
    [ "$nwrc" != 0 ] || fail "the wasm build of std.native succeeded (the split must refuse)"
    grep -q "names native facts" "$TMP/natwasm.log" \
        || fail "the wasm refusal does not name the split: $(tail -1 "$TMP/natwasm.log")"
    say "leg 4 ok: the pkg E2E — a vendored dep + std.native built natively under the lock (twice=42 seat=11 page=16384); the vendored-std and target-split refusals name their laws"
