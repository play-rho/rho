#!/bin/sh
# tools/native_smoke_e2.sh — E2's native rows of the smoke (cuts
# 1-4: the atomic lane, the futex tail, the allocator lock, the
# pthread seat), split out of native_smoke.sh at the 2,000-line
# law's demand (session 165; the dylib split's own precedent: a
# pure move — same legs, same names, same order). The parent
# calls this INSIDE its darwin/arm64 gate with the shared TMP
# dir; the fixtures and decodes are verbatim.
set -u
cd "$(dirname "$0")/.."
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }
say()  { printf '%s\n' "$*"; }
fail() { say "native_smoke_e2: FAIL: $*"; exit 1; }
TMP=$1
[ -d "$TMP" ] || { echo "native_smoke_e2: no TMP dir" >&2; exit 2; }

    # E2 native cut 1 — THE ATOMIC LANE: the §27-2 rmw family on
    # the mac road (the LSE forms), single-threaded and
    # deterministic at BOTH widths; the otool decode names all
    # four forms; the futex pair refuses by name (the pthread
    # cut owns its tail); the amd64 lane refuses by name
    cp tests/ir/native121.rho "$TMP/mac121.rho"
    cap 120 ./build/rho-self build "$TMP/mac121.rho" --target=darwin/arm64 \
        >"$TMP/mac121.log" 2>&1 \
        || fail "rho-self atomic build: $(tail -1 "$TMP/mac121.log")"
    [ -s "$TMP/mac121.darwin-arm64" ] || fail "no atomic artifact"
    chmod +x "$TMP/mac121.darwin-arm64"
    aout=$(cap 20 "$TMP/mac121.darwin-arm64" 2>/dev/null)
    arc=$(cap 20 "$TMP/mac121.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$arc" = 0 ] || fail "mac121 exec: expected rc=0, got '$arc'"
    for want in "load 7" "add 7 10" "sub 10 0" "store 42" "cas1 1 100" \
                "cas0 0 100" "wload -5" "wadd -5 0" "wcas 1 9" "end 0 9" \
                "xload 10000000000" "xadd 10000000000 10000000001" \
                "xcas 1 5" "xsub 0 3"; do
        printf '%s\n' "$aout" | grep -q "^$want$" \
            || fail "mac121 stdout row '$want': ($aout)"
    done
    for form in ldar stlr ldaddal casal; do
        otool -tV "$TMP/mac121.darwin-arm64" | grep -q "$form" \
            || fail "the LSE form '$form' missing from the artifact"
    done
    say "leg 4 ok: the atomic rmw family execs on the mac host (the LSE lane, both widths, all four forms decoded)"
    # E2 native cut 2 — THE FUTEX TAIL: the §27-2 wait/notify pair
    # over the darwin ulock (raw svc bodies in the rt band); the
    # mismatch half returns false AT ENTRY (never parks), the bound
    # half true within the 50ms law, the noop notify drops
    cp tests/ir/native122.rho "$TMP/mac122.rho"
    cap 60 ./build/rho-self build "$TMP/mac122.rho" --target=darwin/arm64 \
        >"$TMP/mac122.log" 2>&1 \
        || fail "rho-self futex build: $(tail -1 "$TMP/mac122.log")"
    chmod +x "$TMP/mac122.darwin-arm64"
    frc=$(cap 20 "$TMP/mac122.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$frc" = 0 ] || fail "mac122 exec: the mismatch wait must return false at entry (rc '$frc')"
    cp tests/ir/native123.rho "$TMP/mac123.rho"
    cap 120 ./build/rho-self build "$TMP/mac123.rho" --target=darwin/arm64 \
        >"$TMP/mac123.log" 2>&1 \
        || fail "rho-self futex bound build: $(tail -1 "$TMP/mac123.log")"
    chmod +x "$TMP/mac123.darwin-arm64"
    fout=$(cap 20 "$TMP/mac123.darwin-arm64" 2>/dev/null)
    frc2=$(cap 20 "$TMP/mac123.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$frc2" = 0 ] || fail "mac123 exec: expected rc=0, got '$frc2'"
    printf '%s\n' "$fout" | grep -q '^timeout true$' \
        || fail "mac123 bound row: ($fout)"
    printf '%s\n' "$fout" | grep -q '^notify noop$' \
        || fail "mac123 notify row: ($fout)"
    printf '%s\n' "$fout" | grep -q '^end 3$' \
        || fail "mac123 end row: ($fout)"
    otool -tV "$TMP/mac123.darwin-arm64" | grep -q '#0x203' \
        || fail "the ulock wait svc (x16 0x203) missing from the artifact"
    otool -tV "$TMP/mac123.darwin-arm64" | grep -q '#0x204' \
        || fail "the ulock wake svc (x16 0x204) missing from the artifact"
    say "leg 4 ok: the futex pair rides the darwin ulock (mismatch false at entry, the 50ms bound true, both svcs decoded)"
    if cap 60 ./build/rho-self build "$TMP/mac122.rho" --target=linux/amd64 \
        >"$TMP/mac122a.log" 2>&1; then
        fail "the futex pair must refuse on the amd64 lane"
    fi
    grep -q "the sync family (the futex pair + the pthread seats) rides the mac lane" "$TMP/mac122a.log" \
        || fail "the amd64 futex refusal's name: $(tail -1 "$TMP/mac122a.log")"
    if cap 120 ./build/rho-self build "$TMP/mac121.rho" --target=linux/amd64 \
        >"$TMP/mac121a.log" 2>&1; then
        fail "atomics must refuse on the amd64 lane"
    fi
    grep -q "amd64 lane rides E2's linux window" "$TMP/mac121a.log" \
        || fail "the amd64 refusal's name: $(tail -1 "$TMP/mac121a.log")"
    say "leg 4 ok: the futex pair + the amd64 lane refuse by name (the honest boundaries)"
    # E2 native cut 3 — THE ALLOCATOR LOCK: the window word at
    # [x27+33464] (the class heads' first byte past, the gcells
    # seeded 33472 now) guards k.alloc/k.free whole — the CASAL
    # spin and STLR release decoded in the counted-block kernel's
    # own artifact; the single-threaded behavior unchanged (51's
    # exit 42 above proves it)
    otool -tV "$TMP/mac51.darwin-arm64" | awk '/k\.alloc:/,/ret/' \
        | grep -q casal || fail "the allocator lock's acquire missing from k.alloc"
    otool -tV "$TMP/mac51.darwin-arm64" | awk '/k\.alloc:/,/ret/' \
        | grep -q stlr || fail "the allocator lock's release missing from k.alloc"
    otool -tV "$TMP/mac51.darwin-arm64" | awk '/k\.free:/,/ret/' \
        | grep -q stlr || fail "the allocator lock's release missing from k.free"
    say "leg 4 ok: the allocator lock rides whole (CASAL spin + STLR release, both rt fns decoded)"
    # E2 native cut 4 — THE PTHREAD SEAT: thread_spawn/join over
    # pthread_create/pthread_join (the D2b ffi stubs bind
    # libSystem); the entry stub stores the window base into
    # __DATA's cell (the driver's marker patched by the writer),
    # every spawned thread's trampoline reloads its x27 from it,
    # the closure pair moves its +1s across (the wasm law), and
    # join parks in the kernel until the child rets. The spawn
    # answers the SLOT HANDLE (the window band's 64-slot table
    # holds the full 64-bit pthread_t — darwin's TCB pointer;
    # the i32 surface matches the wasm road's tid shape)
    cp tests/ir/native124.rho "$TMP/mac124.rho"
    cap 120 ./build/rho-self build "$TMP/mac124.rho" --target=darwin/arm64 \
        >"$TMP/mac124.log" 2>&1 \
        || fail "rho-self pthread build: $(tail -1 "$TMP/mac124.log")"
    [ -s "$TMP/mac124.darwin-arm64" ] || fail "no pthread artifact"
    chmod +x "$TMP/mac124.darwin-arm64"
    codesign -v "$TMP/mac124.darwin-arm64" 2>/dev/null \
        || fail "mac124 codesign invalid"
    pout=$(cap 20 "$TMP/mac124.darwin-arm64" 2>/dev/null)
    prc=$(cap 20 "$TMP/mac124.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$prc" = 0 ] || fail "mac124 exec: expected rc=0, got '$prc'"
    printf '%s\n' "$pout" | grep -q '^spawned ok$' \
        || fail "mac124 stdout row: ($pout)"
    # the decode pins: the bind names both pthreads (the stub
    # calls), the claim's LDADDAL, and the trampoline's window
    # reload pair — the three families the cut seats
    otool -tV "$TMP/mac124.darwin-arm64" | grep -q "bl.*pthread_create" \
        || fail "the pthread_create call missing from the artifact"
    otool -tV "$TMP/mac124.darwin-arm64" | grep -q "bl.*pthread_join" \
        || fail "the pthread_join call missing from the artifact"
    otool -tV "$TMP/mac124.darwin-arm64" | grep -q ldaddal \
        || fail "the spawn's slot claim (LDADDAL) missing"
    # the reload's lo12 is the base cell's own seat (n_ext*8 —
    # pthread_create + pthread_join = #0x10 here), so the pattern
    # pins the PAIR, immediate and all
    otool -tV "$TMP/mac124.darwin-arm64" | grep -q "ldr	x27, \[x27" \
        || fail "the trampoline's window reload missing"
    say "leg 4 ok: the pthread seat execs whole (spawn + join park, the counter's end state, both binds + the claim + the reload decoded)"
    # the SECOND witness: the child PRINTS through the reloaded
    # window (the pool/walker/alloc lanes cross-thread), the
    # join fencing the line order; no Atomic rides, so the amd64
    # lane's refusal names the pthread seat itself
    cp tests/ir/native125.rho "$TMP/mac125.rho"
    cap 120 ./build/rho-self build "$TMP/mac125.rho" --target=darwin/arm64 \
        >"$TMP/mac125.log" 2>&1 \
        || fail "rho-self pthread print build: $(tail -1 "$TMP/mac125.log")"
    chmod +x "$TMP/mac125.darwin-arm64"
    cout=$(cap 20 "$TMP/mac125.darwin-arm64" 2>/dev/null)
    crc=$(cap 20 "$TMP/mac125.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$crc" = 0 ] || fail "mac125 exec: expected rc=0, got '$crc'"
    printf '%s\n' "$cout" | grep -q '^from the child$' \
        || fail "mac125 child row: ($cout)"
    printf '%s\n' "$cout" | grep -q '^joined$' \
        || fail "mac125 join row: ($cout)"
    [ "$(printf '%s\n' "$cout" | sed -n 1p)" = "from the child" ] \
        || fail "mac125 order: the child's line must land first (the join fences)"
    say "leg 4 ok: the child prints through the reloaded window (the join fences the order)"
    if cap 120 ./build/rho-self build "$TMP/mac125.rho" --target=linux/amd64 \
        >"$TMP/mac125a.log" 2>&1; then
        fail "the pthread seat must refuse on the amd64 lane"
    fi
    grep -q "the sync family (the futex pair + the pthread seats) rides the mac lane" "$TMP/mac125a.log" \
        || fail "the amd64 pthread refusal's name: $(tail -1 "$TMP/mac125a.log")"
    say "leg 4 ok: the pthread seat refuses on the amd64 lane by name (the honest boundary)"
    # the linux ELF road's own twin: the same named refusal at
    # the arm64 isel's call door (the mac-gated rt push keeps
    # the family out of the ELF road's rt list — the linux rows
    # seat futex(2)/clone when their E2E lands)
    if cap 120 ./build/rho-self build "$TMP/mac125.rho" --target=linux/arm64 \
        >"$TMP/mac125l.log" 2>&1; then
        fail "the pthread seat must refuse on the linux arm64 road"
    fi
    grep -q "the linux rows ride their own futex(2)/clone tails" "$TMP/mac125l.log" \
        || fail "the linux arm64 pthread refusal's name: $(tail -1 "$TMP/mac125l.log")"
    say "leg 4 ok: the sync family refuses on the linux arm64 road by name (the honest boundary)"
    # E2 native cut 5 — std.sync's NATIVE E2E, part 1 (the
    # JOIN-FENCED discipline): Mutex + RwLock + the Atomic flag
    # handoff under the pthread seat — the child PARKS on the
    # §27-2 futex through the trampoline's reloaded window, the
    # parent's store + notify wakes it, the guards' end states
    # deterministic (mutex 42, rwlock 42). The CHANNEL twin
    # rides E2's registered allocator row (the pair-box overlap
    # the channel E2E surfaced — the register's own record)
    cp tests/ir/native126.rho "$TMP/mac126.rho"
    cap 120 ./build/rho-self build "$TMP/mac126.rho" --target=darwin/arm64 \
        >"$TMP/mac126.log" 2>&1 \
        || fail "rho-self std.sync mutex build: $(tail -1 "$TMP/mac126.log")"
    [ -s "$TMP/mac126.darwin-arm64" ] || fail "no std.sync mutex artifact"
    chmod +x "$TMP/mac126.darwin-arm64"
    mout=$(cap 20 "$TMP/mac126.darwin-arm64" 2>/dev/null)
    mrc=$(cap 20 "$TMP/mac126.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$mrc" = 0 ] || fail "mac126 exec: expected rc=0, got '$mrc'"
    printf '%s\n' "$mout" | grep -q '^mutex 42 rwlock 42$' \
        || fail "mac126 stdout row: ($mout)"
    say "leg 4 ok: std.sync's guards exec under the pthread seat (the flag handoff parks the child on the futex, the join-fenced end states)"
    # E2's allocator row heal — THE CHANNEL E2E (native127): the
    # bounded MPMC ring whole under the pthread seat, join-fenced;
    # and THE PAIR-PARK WITNESS (native128): the engineered v-1
    # shape (slot0 = 1, slot3 = 48 in the live ring) — the
    # trampoline parks the spawn's pair box at [sp,#0x18] ACROSS
    # the closure call now (x19 is the generated code's own
    # scratch, never a preservation seat — the first flight's
    # stale-x19 release decremented the ring's first cell)
    cp tests/ir/native127.rho "$TMP/mac127.rho"
    cap 120 ./build/rho-self build "$TMP/mac127.rho" --target=darwin/arm64 \
        >"$TMP/mac127.log" 2>&1 \
        || fail "rho-self channel build: $(tail -1 "$TMP/mac127.log")"
    chmod +x "$TMP/mac127.darwin-arm64"
    cout2=$(cap 25 "$TMP/mac127.darwin-arm64" 2>/dev/null)
    crc2=$(cap 25 "$TMP/mac127.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$crc2" = 0 ] || fail "mac127 exec: expected rc=0, got '$crc2'"
    printf '%s\n' "$cout2" | grep -q '^channel e2e ok$' \
        || fail "mac127 stdout row: ($cout2)"
    cp tests/ir/native128.rho "$TMP/mac128.rho"
    cap 120 ./build/rho-self build "$TMP/mac128.rho" --target=darwin/arm64 \
        >"$TMP/mac128.log" 2>&1 \
        || fail "rho-self pair-park build: $(tail -1 "$TMP/mac128.log")"
    chmod +x "$TMP/mac128.darwin-arm64"
    pout2=$(cap 25 "$TMP/mac128.darwin-arm64" 2>/dev/null)
    prc2=$(cap 25 "$TMP/mac128.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$prc2" = 0 ] || fail "mac128 exec: expected rc=0, got '$prc2'"
    printf '%s\n' "$pout2" | grep -q '^pair park ok$' \
        || fail "mac128 stdout row: ($pout2)"
    # the pair-park decode: the trampoline's frame-slot pair (str
    # x0,[sp,#0x18] before the closure call, the reloads after)
    otool -tV "$TMP/mac128.darwin-arm64" | awk '/thread_base_load:/,/ret/' \
        | grep -q "str	x0, \[sp, #0x18\]" \
        || fail "the pair park's frame store missing from the trampoline"
    otool -tV "$TMP/mac128.darwin-arm64" | awk '/thread_base_load:/,/ret/' \
        | grep -q "ldr	x0, \[sp, #0x18\]" \
        || fail "the pair park's reload missing from the trampoline"
    # the tombstone decode: k.free stamps the seal word and
    # k.alloc's pop validates it (the ladder's provenance law)
    otool -tV "$TMP/mac128.darwin-arm64" | awk '/k\.free:/,/ret/' \
        | grep -q "#0xd00d" \
        || fail "the tombstone stamp missing from k.free"
    otool -tV "$TMP/mac128.darwin-arm64" | awk '/k\.alloc:/,/ret/' \
        | grep -q "#0xd00d" \
        || fail "the tombstone validation missing from k.alloc"
    say "leg 4 ok: the channel E2E + the pair-park witness exec whole (the ring's cells exact, the frame-slot park + the ladder's tombstone decoded)"
