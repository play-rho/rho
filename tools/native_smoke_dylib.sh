#!/bin/sh
# tools/native_smoke_dylib.sh — the D2 C-lane/dylib legs of the
# native smoke (D2b cuts 1-3 + D2c cuts 1-4), split out of
# native_smoke.sh at the 2,000-line law's demand (session 164's
# gate catch: the smoke had grown to 2,075). The parent calls
# this INSIDE its darwin/arm64 gate with the shared TMP dir; the
# rows are verbatim (the split is a pure move — same legs, same
# names, same order). Legs: the extern "C" lane (getpid/abs
# through the dyld stub), the C-compiled helper dylib, the dylib
# artifact + its refusals, the generated header, the runtime
# init at load, and externs INSIDE the dylib.
set -u
cd "$(dirname "$0")/.."
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }
say()  { printf '%s\n' "$*"; }
fail() { say "native_smoke_dylib: FAIL: $*"; exit 1; }
TMP=$1
[ -d "$TMP" ] || { echo "native_smoke_dylib: no TMP dir" >&2; exit 2; }
    # D2b cut 1: the C lane — extern "C" imports (libSystem's
    # getpid/abs) through the dyld stub/GOT/bind machinery; the
    # image stays ad-hoc signed (an unsigned or mis-bound image
    # dies SIGKILL/SIGTRAP — the exit + stdout pair is the proof)
    cp tests/ir/native115.rho "$TMP/mac115.rho"
    cap 120 ./build/rho-self build "$TMP/mac115.rho" --target=darwin/arm64 \
        >"$TMP/mac115.log" 2>&1 \
        || fail "rho-self native-mac C-lane build: $(tail -1 "$TMP/mac115.log")"
    [ -s "$TMP/mac115.darwin-arm64" ] || fail "no C-lane artifact"
    chmod +x "$TMP/mac115.darwin-arm64"
    cout=$(cap 20 "$TMP/mac115.darwin-arm64" 2>/dev/null)
    crc=$(cap 20 "$TMP/mac115.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$crc" = 0 ] || fail "mac115 exec: expected rc=0, got '$crc'"
    printf '%s\n' "$cout" | grep -q '^pid ok$' \
        || fail "mac115 stdout: ($cout)"
    say "leg 4 ok: extern \"C\" calls libSystem on the mac host (getpid/abs through the dyld stub)"
    # D2b cut 3: the C-compiled helper dylib — the smoke compiles
    # the fixture's own C source, the build binds its export trie
    # (a second LC_LOAD_DYLIB, per-symbol ordinals), and the run
    # proves the cross-library call
    clang -arch arm64 -dynamiclib -o "$TMP/librho_helper.dylib" \
        tests/ir/native116_helper.c \
        || fail "the helper dylib compile"
    cp tests/ir/native116.rho "$TMP/mac116.rho"
    cap 120 ./build/rho-self build "$TMP/mac116.rho" --target=darwin/arm64 \
        --dylib="$TMP/librho_helper.dylib" >"$TMP/mac116.log" 2>&1 \
        || fail "rho-self native-mac C-helper build: $(tail -1 "$TMP/mac116.log")"
    [ -s "$TMP/mac116.darwin-arm64" ] || fail "no C-helper artifact"
    chmod +x "$TMP/mac116.darwin-arm64"
    hout=$(cap 20 "$TMP/mac116.darwin-arm64" 2>/dev/null)
    hrc=$(cap 20 "$TMP/mac116.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$hrc" = 0 ] || fail "mac116 exec: expected rc=0, got '$hrc'"
    printf '%s\n' "$hout" | grep -q '^helper ok$' \
        || fail "mac116 stdout: ($hout)"
    say "leg 4 ok: the C-compiled helper dylib binds (add/scale through the export trie)"
    # D2c cut 1: the DYLIB ARTIFACT — rho fns compiled into a
    # .dylib as C symbols (the export trie, LC_ID_DYLIB, the
    # partitioned table); a clang-compiled consumer dlopens the
    # artifact and calls both exports across the C ABI
    cp tests/ir/native117.rho "$TMP/mac117.rho"
    cap 120 ./build/rho-self build "$TMP/mac117.rho" --target=darwin/arm64-dylib \
        --export=rho_add --export=rho_scale >"$TMP/mac117.log" 2>&1 \
        || fail "rho-self darwin/arm64-dylib build: $(tail -1 "$TMP/mac117.log")"
    [ -s "$TMP/mac117.dylib" ] || fail "no dylib artifact"
    clang -arch arm64 -o "$TMP/mac117_consumer" tests/ir/native117_consumer.c \
        || fail "the dylib consumer compile"
    cout7=$(cap 20 "$TMP/mac117_consumer" "$TMP/mac117.dylib" 2>/dev/null)
    crc7=$(cap 20 "$TMP/mac117_consumer" "$TMP/mac117.dylib" >/dev/null 2>&1; echo $?)
    [ "$crc7" = 0 ] || fail "mac117 consumer: expected rc=0, got '$crc7'"
    printf '%s\n' "$cout7" | grep -q '^dylib ok$' \
        || fail "mac117 consumer stdout: ($cout7)"
    say "leg 4 ok: the rho-compiled dylib dlopens and answers (add/scale through the export trie)"
    # D2f cut 2: THE RUST CONSUMER — the same dylib through Rust's
    # ordinary C interop (#[link] extern "C" + rustc -L/-l, LINK-
    # TIME binding against the export trie — LD's own acceptance,
    # stricter than dyld's: the function-starts blob must sit
    # INSIDE the __LINKEDIT segment, the row's own find). Skipped
    # with a named say when rustc is absent (the row's consumer is
    # one-of-Rust-or-Go; Rust is the seated one)
    if command -v rustc >/dev/null 2>&1; then
        cp "$TMP/mac117.dylib" "$TMP/libmac117.dylib"
        cap 60 rustc --edition 2021 -L "$TMP" -l dylib=mac117 \
            -o "$TMP/rust117_consumer" tests/ir/native117_consumer.rs \
            || fail "the rust consumer compile"
        rout=$(cap 20 env DYLD_LIBRARY_PATH="$TMP" "$TMP/rust117_consumer" 2>/dev/null)
        rrc=$(cap 20 env DYLD_LIBRARY_PATH="$TMP" "$TMP/rust117_consumer" >/dev/null 2>&1; echo $?)
        [ "$rrc" = 0 ] || fail "rust117 consumer: expected rc=0, got '$rrc'"
        printf '%s\n' "$rout" | grep -q '^rust consumer ok$' \
            || fail "rust117 consumer stdout: ($rout)"
        # D2e cut 2: the GENERATED binding consumed as-is — the
        # artifact's own <stem>.rs beside the consumer source
        # (include! resolves relative to the file; the copy rides
        # $TMP), compiled, run
        cp tests/ir/native117_binding_consumer.rs "$TMP/bc.rs"
        cap 60 sh -c "cd '$TMP' && rustc --edition 2021 -L '$TMP' -l dylib=mac117 -o rust_binding_consumer bc.rs" \
            || fail "the generated-binding consumer compile"
        bout=$(cap 20 env DYLD_LIBRARY_PATH="$TMP" "$TMP/rust_binding_consumer" 2>/dev/null)
        brc=$(cap 20 env DYLD_LIBRARY_PATH="$TMP" "$TMP/rust_binding_consumer" >/dev/null 2>&1; echo $?)
        [ "$brc" = 0 ] || fail "the generated-binding consumer: expected rc=0, got '$brc'"
        printf '%s\n' "$bout" | grep -q '^generated binding ok$' \
            || fail "the generated-binding consumer stdout: ($bout)"
        say "leg 4b ok: the rho-compiled dylib LINKS through Rust's ordinary C path (#[link] extern \"C\" — LD's own acceptance) AND the generated <stem>.rs binding answers (include!'d, compiled, run)"
    else
        say "leg 4b SKIP: rustc absent — the Rust consumer row rides the toolchain's presence"
    fi
    # the artifact's refusals, by name: no --export rows (a user
    # error, rc 2) and an unknown export. CUT 4 RETIRED the third
    # boundary (the extern-carrying module): imports ride beside
    # the exports now — the mac119 leg below is that row's
    # positive witness
    drc=$(cap 60 ./build/rho-self build "$TMP/mac117.rho" --target=darwin/arm64-dylib >/dev/null 2>&1; echo $?)
    [ "$drc" = 2 ] || fail "mac117 no-export: expected rc=2, got '$drc'"
    dmsg=$(cap 60 ./build/rho-self build "$TMP/mac117.rho" --target=darwin/arm64-dylib 2>&1)
    printf '%s\n' "$dmsg" | grep -q "needs --export" \
        || fail "mac117 no-export refusal name: ($dmsg)"
    erc=$(cap 60 ./build/rho-self build "$TMP/mac117.rho" --target=darwin/arm64-dylib --export=missing >/dev/null 2>&1; echo $?)
    [ "$erc" = 1 ] || fail "mac117 unknown export: expected rc=1, got '$erc'"
    emsg=$(cap 60 ./build/rho-self build "$TMP/mac117.rho" --target=darwin/arm64-dylib --export=missing 2>&1)
    printf '%s\n' "$emsg" | grep -q "names no module fn" \
        || fail "mac117 unknown-export refusal name: ($emsg)"
    say "leg 4 ok: the dylib artifact refuses by name (no rows, unknown export)"
    # D2c cut 2: the RUNTIME INIT seat — exports that USE the
    # runtime (the allocator, the walker tables, the literal pool),
    # not leaf arithmetic: dyld runs the module head from
    # __TEXT,__init_offsets at load (the window mmap, the base cell
    # store, the pool copy) and every export's thunk reloads x27
    # from the cell per call; a clang-compiled consumer asserts
    # the exact values (the Vec sum 10000, the fmt row 8, the
    # literal row 12)
    cp tests/ir/native118.rho "$TMP/mac118.rho"
    cap 120 ./build/rho-self build "$TMP/mac118.rho" --target=darwin/arm64-dylib \
        --export=rho_heap_sum --export=rho_fmt_len --export=rho_lit_len \
        >"$TMP/mac118.log" 2>&1 \
        || fail "rho-self darwin/arm64-dylib runtime build: $(tail -1 "$TMP/mac118.log")"
    [ -s "$TMP/mac118.dylib" ] || fail "no runtime dylib artifact"
    # D2c cut 3: the GENERATED HEADER rides beside the artifact —
    # the consumer compiles against it (-include), the compiler
    # type-checking every call against the library's own contract
    [ -s "$TMP/mac118.h" ] || fail "no generated header artifact"
    grep -q 'int64_t rho_heap_sum(int64_t);' "$TMP/mac118.h" \
        || fail "mac118 header prototypes: $(cat "$TMP/mac118.h")"
    grep -q 'int64_t rho_lit_len(void);' "$TMP/mac118.h" \
        || fail "mac118 header's void form: $(cat "$TMP/mac118.h")"
    clang -arch arm64 -include "$TMP/mac118.h" -o "$TMP/mac118_consumer" tests/ir/native118_consumer.c \
        || fail "the runtime dylib consumer compile"
    rout=$(cap 20 "$TMP/mac118_consumer" "$TMP/mac118.dylib" 2>/dev/null)
    rrc=$(cap 20 "$TMP/mac118_consumer" "$TMP/mac118.dylib" >/dev/null 2>&1; echo $?)
    [ "$rrc" = 0 ] || fail "mac118 consumer: expected rc=0, got '$rrc'"
    printf '%s\n' "$rout" | grep -q '^runtime ok$' \
        || fail "mac118 consumer stdout: ($rout)"
    codesign --verify "$TMP/mac118.dylib" 2>/dev/null \
        || fail "mac118 dylib codesign"
    # cut 3's own refusal, by name: an export whose parameter
    # leaves the scalar C seat (a managed handle) refuses whole —
    # no artifact, no orphan header
    printf 'pub fn rho_bad(s: string) -> i64 {\n  return len(s) as i64;\n}\nfn main() -> i32 { return 0; }\n' > "$TMP/mac118bad.rho"
    brc=$(cap 60 ./build/rho-self build "$TMP/mac118bad.rho" --target=darwin/arm64-dylib --export=rho_bad >/dev/null 2>&1; echo $?)
    [ "$brc" = 1 ] || fail "mac118 non-scalar export: expected rc=1, got '$brc'"
    bmsg=$(cap 60 ./build/rho-self build "$TMP/mac118bad.rho" --target=darwin/arm64-dylib --export=rho_bad 2>&1)
    printf '%s\n' "$bmsg" | grep -q "leaves the scalar C seat" \
        || fail "mac118 non-scalar refusal name: ($bmsg)"
    [ -e "$TMP/mac118bad.h" ] && fail "mac118 non-scalar left an orphan header"
    # the return side of the same family (the managed-return
    # export refuses by name too — both c_ty arms pinned)
    printf 'pub fn rho_badret(x: i64) -> string {\n  return "ok";\n}\nfn main() -> i32 { return 0; }\n' > "$TMP/mac118bad2.rho"
    r2rc=$(cap 60 ./build/rho-self build "$TMP/mac118bad2.rho" --target=darwin/arm64-dylib --export=rho_badret >/dev/null 2>&1; echo $?)
    [ "$r2rc" = 1 ] || fail "mac118 managed-return export: expected rc=1, got '$r2rc'"
    r2msg=$(cap 60 ./build/rho-self build "$TMP/mac118bad2.rho" --target=darwin/arm64-dylib --export=rho_badret 2>&1)
    printf '%s\n' "$r2msg" | grep -q "managed or row return" \
        || fail "mac118 managed-return refusal name: ($r2msg)"
    say "leg 4 ok: the dylib's generated header seats (the consumer compiles against it; the non-scalar export refuses whole)"
    # the initializer's own seat: __init_offsets names the head (the
    # u32 = text_off, __TEXT-relative — the probe-pinned host format)
    ioff=$(otool -l "$TMP/mac118.dylib" | grep -A9 "__init_offsets" | awk '$1=="offset"{print $2; exit}')
    ival=$(od -An -tu4 -j "$ioff" -N 4 "$TMP/mac118.dylib" | tr -d ' ')
    toff=$(otool -l "$TMP/mac118.dylib" | grep -A4 "sectname __text" | awk '$1=="offset"{print $2; exit}')
    [ "$ival" = "$toff" ] || fail "mac118 init_offsets: u32 $ival != text off $toff"
    say "leg 4 ok: the dylib's runtime init runs at load (the window, the cell, the pool; sum/fmt/literal green)"
    # D2c cut 4: EXTERNS INSIDE THE DYLIB — a library that both
    # imports (extern "C" over libSystem + a --dylib row's helper)
    # and exports: the bind stream and the export trie chain in
    # ONE LC_DYLD_INFO_ONLY, the GOT slots and the runtime-base
    # cell share __DATA's page, dlopen pulls the helper dylib in
    # transitively, and the generated header seats the consumer
    clang -arch arm64 -dynamiclib -o "$TMP/librho_helper119.dylib" \
        tests/ir/native116_helper.c \
        || fail "the cut-4 helper dylib compile"
    cp tests/ir/native119.rho "$TMP/mac119.rho"
    cap 120 ./build/rho-self build "$TMP/mac119.rho" --target=darwin/arm64-dylib \
        --dylib="$TMP/librho_helper119.dylib" --export=rho_sum_via \
        >"$TMP/mac119.log" 2>&1 \
        || fail "rho-self cut-4 dylib build: $(tail -1 "$TMP/mac119.log")"
    [ -s "$TMP/mac119.dylib" ] || fail "no cut-4 dylib artifact"
    [ -s "$TMP/mac119.h" ] || fail "no cut-4 generated header"
    clang -arch arm64 -include "$TMP/mac119.h" -o "$TMP/mac119_consumer" tests/ir/native119_consumer.c \
        || fail "the cut-4 consumer compile"
    eout=$(cap 20 "$TMP/mac119_consumer" "$TMP/mac119.dylib" 2>/dev/null)
    erc=$(cap 20 "$TMP/mac119_consumer" "$TMP/mac119.dylib" >/dev/null 2>&1; echo $?)
    [ "$erc" = 0 ] || fail "mac119 consumer: expected rc=0, got '$erc'"
    printf '%s\n' "$eout" | grep -q '^extern-in-dylib ok$' \
        || fail "mac119 consumer stdout: ($eout)"
    codesign --verify "$TMP/mac119.dylib" 2>/dev/null \
        || fail "mac119 dylib codesign"
    otool -L "$TMP/mac119.dylib" | grep -q "librho_helper119.dylib" \
        || fail "mac119 helper load row missing"
    say "leg 4 ok: externs inside the dylib (bind + export trie in one command, the helper pulled in transitively)"

    # session 164's audit witness — THE POOL-TAIL BAND: the fourth
    # wind's "code0 is ALWAYS 4-aligned (no fixture constructible)"
    # analysis was WRONG; a 5-byte pool string lands code0 at ≡1
    # (mod 4) and the band guard PADS. Byte-inspected here + the
    # consumer proves the export answers across the pad
    cp tests/ir/native120.rho "$TMP/mac120.rho"
    cap 120 ./build/rho-self build "$TMP/mac120.rho" --target=darwin/arm64-dylib \
        --export=rho_len5 >"$TMP/mac120.log" 2>&1 \
        || fail "rho-self pool-tail dylib build: $(tail -1 "$TMP/mac120.log")"
    [ -s "$TMP/mac120.dylib" ] || fail "no pool-tail dylib artifact"
    python3 - "$TMP/mac120.dylib" <<'PYEOF' || fail "mac120 band alignment inspection"
import struct, sys
data = open(sys.argv[1], 'rb').read()
i = data.find(b'abcde')
assert i >= 0, 'pool string missing'
pat = struct.pack('<I', 2847888371)  # the band's first stp x19,x20,[sp,#-16]! (the full callee-saved park)
j = data.find(pat, i + 5)
assert j >= 0, 'thunk band stp missing'
assert j % 4 == 0, 'band base not 4-aligned'
# the guard's own law (the pad count rides the pool tail's own
# offset — the load-command size shifts it with the install
# name's length): fewer than 4 zero pad bytes, nothing else
assert 0 <= j - (i + 5) < 4, 'pad count out of the guard band'
assert data[i+5:j] == b'\x00' * (j - (i + 5)), 'pad bytes not zero'
PYEOF
    clang -arch arm64 -o "$TMP/mac120_consumer" tests/ir/native120_consumer.c \
        || fail "the pool-tail consumer compile"
    pout=$(cap 20 "$TMP/mac120_consumer" "$TMP/mac120.dylib" 2>/dev/null)
    prc=$(cap 20 "$TMP/mac120_consumer" "$TMP/mac120.dylib" >/dev/null 2>&1; echo $?)
    [ "$prc" = 0 ] || fail "mac120 consumer: expected rc=0, got '$prc'"
    printf '%s\n' "$pout" | grep -q '^pooltail ok$' \
        || fail "mac120 consumer stdout: ($pout)"
    say "leg 4 ok: the pool-tail band pads (code0 at mod-4 == 1, 3 zero bytes, the export answers)"
    # D2b cut 4: the STATIC-LINK READER's live witness — the REAL
    # host archive: clang builds the two objects, ar archives them
    # (the __.SYMDEF SORTED table, #1/<n> long names, the
    # Mach-O objects whole), and the probe walks the container.
    # The battery pins the law on synthetic bytes (no toolchain
    # dependency); this leg pins the FORMAT truth live — the
    # reader the static lane's next cuts build on
    cap 30 clang -arch arm64 -c tests/ir/native129_stat1.c -o "$TMP/stat1.o" \
        || fail "the static witness compile 1"
    cap 30 clang -arch arm64 -c tests/ir/native129_stat2.c -o "$TMP/stat2.o" \
        || fail "the static witness compile 2"
    rm -f build/static_probe.a
    cap 30 ar rcs build/static_probe.a "$TMP/stat1.o" "$TMP/stat2.o" \
        || fail "the static witness archive"
    cap 55 ./build/rho run libs/compiler/zz_static_probe.rho >"$TMP/static.out" 2>&1 \
        || fail "the static probe did not run: $(tail -1 "$TMP/static.out")"
    grep -q '^archive members=3 symdef=0$' "$TMP/static.out" \
        || fail "static probe container row: $(cat "$TMP/static.out")"
    grep -q '^member \[stat1.o\] hdr=.* size=' "$TMP/static.out" \
        || fail "static probe member rows"
    grep -q '^  sym \[_rho_stat_add\] type=15$' "$TMP/static.out" \
        || fail "static probe symbol rows: $(cat "$TMP/static.out")"
    grep -q '^  sym \[_rho_stat_helper\] type=15$' "$TMP/static.out" \
        || fail "static probe helper symbol row"
    grep -q '^symdef \[_rho_stat_add\] -> 1' "$TMP/static.out" \
        || fail "static probe ranlib rows"
    grep -q '^symdef \[_rho_stat_helper\] -> 8' "$TMP/static.out" \
        || fail "static probe ranlib member-2 row"
    grep -q '^static probe done$' "$TMP/static.out" \
        || fail "static probe tail row"
    say "leg 4 ok: the static-link reader walks a real clang/ar archive (members, objects, the ranlib table)"

    # D2b cut 9b: THE STATIC LINK E2E — the smoke compiles the C
    # fixture, ar archives it, rho builds the program against the
    # archive (the two-run merge: selection, placement at the
    # writer's band seats, the prebound GOT + the PIE rebase
    # stream), and the RUN answers through the archive's own code
    # (stat_twice's intra-archive branch rides the relocation
    # engine; getpid stays dyld-bound; ASLR on — the direct exec,
    # no lldb slide-zero luck)
    cap 30 clang -arch arm64 -c tests/ir/native130_stat.c -o "$TMP/stat130.o" \
        || fail "the static-link witness compile"
    cap 30 clang -arch arm64 -c tests/ir/native130_ptr.c -o "$TMP/ptr130.o" \
        || fail "the pointer-container witness compile"
    rm -f "$TMP/libstat130.a" "$TMP/libptr130.a"
    cap 30 ar rcs "$TMP/libstat130.a" "$TMP/stat130.o" \
        || fail "the static-link witness archive"
    cap 30 ar rcs "$TMP/libptr130.a" "$TMP/ptr130.o" \
        || fail "the pointer-container witness archive"
    cp tests/ir/native130.rho "$TMP/n130.rho"
    cap 120 ./build/rho-self build "$TMP/n130.rho" --target=darwin/arm64 \
        --static="$TMP/libstat130.a" --static="$TMP/libptr130.a" >"$TMP/n130.log" 2>&1 \
        || fail "the static-link build: $(tail -1 "$TMP/n130.log")"
    [ -s "$TMP/n130.darwin-arm64" ] || fail "no static-link artifact"
    chmod +x "$TMP/n130.darwin-arm64"
    nout=$(cap 20 "$TMP/n130.darwin-arm64" 2>/dev/null)
    nrc=$(cap 20 "$TMP/n130.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$nrc" = 0 ] || fail "the static-link exec: expected rc=0, got '$nrc'"
    printf '%s\n' "$nout" | grep -q '^static ok$' \
        || fail "the static-link stdout: ($nout)"
    # the refusal rows: cut 11 seats MULTIPLE containers (the
    # order law above); a --static row that is not an archive
    # refuses whole, and a --static build without extern "C"
    # rows refuses whole
    printf 'not an archive\n' > "$TMP/notar.a"
    cap 120 ./build/rho-self build "$TMP/n130.rho" --target=darwin/arm64 \
        --static="$TMP/libstat130.a" --static="$TMP/notar.a" \
        >"$TMP/n130b.log" 2>&1 \
        && fail "a non-archive --static row should refuse"
    grep -q "not an ar archive" "$TMP/n130b.log" \
        || fail "the non-archive refusal: $(tail -1 "$TMP/n130b.log")"
    cp tests/ir/native115.rho "$TMP/n115s.rho" 2>/dev/null || true
    printf 'fn main() -> i32 { return 0; }\n' > "$TMP/plain.rho"
    cap 120 ./build/rho-self build "$TMP/plain.rho" --target=darwin/arm64 \
        --static="$TMP/libstat130.a" >"$TMP/plain.log" 2>&1 \
        && fail "an extern-free --static build should refuse"
    grep -q 'a --static build needs extern' "$TMP/plain.log" \
        || fail "the extern-free refusal: $(tail -1 "$TMP/plain.log")"
    say "leg 4 ok: the static link answers E2E (two containers, archive code + dyld binds + the PIE rebase, ASLR live)"

    # D2d cut 1: THE PANIC BOUNDARY — a panic inside a dylib
    # export is the trap seats' DEFINED DEATH: the host process
    # dies with the panic text and its backtrace (the runtime's
    # own print law — no handler installs from a library), the
    # rows before the panic answered, and nothing crosses the
    # boundary back (the consumer's UNREACHABLE row never runs)
    cp tests/ir/native131.rho "$TMP/mac131.rho"
    cap 120 ./build/rho-self build "$TMP/mac131.rho" --target=darwin/arm64-dylib \
        --export=rho_ok --export=rho_boom >"$TMP/mac131.log" 2>&1 \
        || fail "rho-self panic-boundary dylib build: $(tail -1 "$TMP/mac131.log")"
    [ -s "$TMP/mac131.dylib" ] || fail "no panic-boundary dylib artifact"
    clang -arch arm64 -include "$TMP/mac131.h" -o "$TMP/mac131_consumer" tests/ir/native131_consumer.c \
        || fail "the panic-boundary consumer compile"
    pout=$(cap 20 "$TMP/mac131_consumer" "$TMP/mac131.dylib" 2>"$TMP/p131.err")
    prc=$(cap 20 "$TMP/mac131_consumer" "$TMP/mac131.dylib" >/dev/null 2>&1; echo $?)
    printf '%s\n' "$pout" | grep -q '^consumer ok$' \
        || fail "the panic-boundary ok row: ($pout)"
    # the DEFINED DEATH: the panic exit (101), the panic text +
    # the backtrace on stderr, and the boundary never crossed
    [ "$prc" = 101 ] || fail "the panic-boundary death: expected rc=101, got '$prc'"
    grep -q '^panic: unwrap on empty' "$TMP/p131.err" \
        || fail "the panic text: $(cat "$TMP/p131.err")"
    grep -q '^backtrace:' "$TMP/p131.err" \
        || fail "the panic backtrace: $(cat "$TMP/p131.err")"
    grep -q 'rho_boom' "$TMP/p131.err" \
        || fail "the backtrace names the export: $(cat "$TMP/p131.err")"
    # D2d cut 2: THE BOUNDED RESOLVER — the export's own thunk is
    # NAMED (its symtab row), and a foreign frame above the image
    # can never borrow the last row's name: every printed offset
    # stays small (7 hex digits = 16MiB past a fn's start — no
    # module fn is that big; the pre-cut trace carried a
    # rt.btw+0x96170690 phantom from dyld's frames)
    grep -q 'rho_boom.thunk+' "$TMP/p131.err" \
        || fail "the backtrace names the export's thunk: $(cat "$TMP/p131.err")"
    grep -Eq '\+0x[0-9a-f]{7,}' "$TMP/p131.err" \
        && fail "the resolver lent the last row's name to a foreign frame: $(cat "$TMP/p131.err")"
    grep -q 'UNREACHABLE' "$TMP/p131.err" \
        && fail "the boundary crossed back (the UNREACHABLE row ran)"
    rm -f "$TMP/p131.err"
    say "leg 5 ok: the panic boundary (the defined death across the ABI — the text, the backtrace, the export named, nothing crossed back)"

    # D2e cut 3 (the locking half): THE .pc-LOCKING ARC — a consumer
    # PACKAGE whose rho.toml [native] row consumes the artifact's own
    # generated .pc (the soname row derives the --dylib), `rho pkg
    # build` threads it through boot's delegation (the boot CLI's own
    # --dylib channel), the exec calls the exports, and rho.lock's
    # [[native]] row pins the library's bytes (the hermetic law: a
    # changed library refuses the next build by name)
    REPO=$(pwd)
    [ -s "$TMP/mac117.pc" ] || fail "no .pc beside the artifact (cut 1's law)"
    grep -q '^soname=mac117.dylib$' "$TMP/mac117.pc" \
        || fail "the .pc soname row: $(cat "$TMP/mac117.pc")"
    mkdir -p "$TMP/pkgapp"
    cat > "$TMP/pkgapp/rho.toml" <<EOF
name = "consumer"
version = "0.1.0"

[native]
demo = { pc = "../mac117.pc" }
EOF
    cat > "$TMP/pkgapp/main.rho" <<'EOF'
// expect: the native FFI lane
extern "C" "rho_add" : fn(i64, i64) -> i64;
extern "C" "rho_scale" : fn(i64, i64) -> i64;
fn main() -> i32 {
  let s = rho_add(2, 3);
  let t = rho_scale(s, 7);
  if s == 5 && t == 35 {
    printf("pkg lock ok\n");
    return 0;
  }
  return 1;
}
EOF
    # the wasm-target refusal: [native] rows ride the native lane only
    wrc=$(cap 60 sh -c "cd '$TMP/pkgapp' && RHO_ROOT='$REPO' '$REPO/build/rho' pkg build main.rho" 2>&1)
    printf '%s\n' "$wrc" | grep -q "rides --target=native-\*" \
        || fail "the wasm-target refusal: ($wrc)"
    # the lock: the [[native]] row pins the artifact's identity
    cap 60 sh -c "cd '$TMP/pkgapp' && RHO_ROOT='$REPO' '$REPO/build/rho' pkg lock" \
        || fail "pkg lock"
    grep -q '\[\[native\]\]' "$TMP/pkgapp/rho.lock" \
        || fail "the lockfile's native row"
    grep -q 'soname = "mac117.dylib"' "$TMP/pkgapp/rho.lock" \
        || fail "the locked soname"
    grep -q 'digest = "sha256:' "$TMP/pkgapp/rho.lock" \
        || fail "the locked digest"
    # the build: the manifest row derives the --dylib, boot delegates,
    # the exec links the artifact and answers
    cap 120 sh -c "cd '$TMP/pkgapp' && RHO_ROOT='$REPO' '$REPO/build/rho' pkg build '$TMP/pkgapp/main.rho' --target=darwin/arm64 -o app" \
        >"$TMP/pkgapp/pb.log" 2>&1 \
        || fail "pkg build through the delegation: $(tail -2 "$TMP/pkgapp/pb.log")"
    [ -s "$TMP/pkgapp/app" ] || fail "no pkg build artifact"
    chmod +x "$TMP/pkgapp/app"
    pout=$(cap 20 "$TMP/pkgapp/app" 2>/dev/null)
    prc=$(cap 20 "$TMP/pkgapp/app" >/dev/null 2>&1; echo $?)
    [ "$prc" = 0 ] || fail "the pkg consumer: expected rc=0, got '$prc'"
    printf '%s\n' "$pout" | grep -q '^pkg lock ok$' \
        || fail "the pkg consumer stdout: ($pout)"
    # the hermetic law: the library's bytes changed since the lock —
    # the next build refuses by name (no rebuild, exit 2)
    cp "$TMP/mac117.dylib" "$TMP/mac117.dylib.save"
    printf 'X' >> "$TMP/mac117.dylib"
    hrc=$(cap 60 sh -c "cd '$TMP/pkgapp' && RHO_ROOT='$REPO' '$REPO/build/rho' pkg build '$TMP/pkgapp/main.rho' --target=darwin/arm64 -o app2" >"$TMP/pkgapp/ph.log" 2>&1; echo $?)
    [ "$hrc" = 2 ] || fail "the hermetic refusal: expected rc=2, got '$hrc'"
    grep -q "digest mismatch" "$TMP/pkgapp/ph.log" \
        || fail "the hermetic refusal name: $(cat "$TMP/pkgapp/ph.log")"
    mv "$TMP/mac117.dylib.save" "$TMP/mac117.dylib"
    say "leg 6 ok: the .pc-locking arc (the [native] row derives the --dylib through pkg build, the exec answers, rho.lock pins the bytes and the changed library refuses by name)"

    # THE DYLIB-CALLBACK ROW (the export-side callback): fn_sym on
    # the dylib road mints the fn's CALLBACK THUNK — the driver's
    # IR scan collects every SymAddr mint and the band builder
    # seats a thunk per fn (the park + the base-cell reload + the
    # bl), re-pointing the mint's far-pair at it. The comparator's
    # body TOUCHES the window (a Vec allocation per comparison) so
    # a mint that skipped the thunk dies in C's entry; libc qsort
    # calls back through the minted address and the C consumer
    # asserts the exact sorted bytes
    cp tests/ir/native152.rho "$TMP/n152.rho"
    cap 120 ./build/rho-self build "$TMP/n152.rho" --target=darwin/arm64-dylib \
        --export=rho_sort >"$TMP/n152.log" 2>&1 \
        || fail "rho-self dylib-callback build: $(tail -1 "$TMP/n152.log")"
    [ -s "$TMP/n152.dylib" ] || fail "no dylib-callback artifact"
    grep -q 'int32_t rho_sort(void \*, uint32_t);' "$TMP/n152.h" \
        || fail "the export's ptr-param prototype: $(cat "$TMP/n152.h")"
    cat > "$TMP/n152_consumer.c" <<'CEOF'
#include <stdio.h>
#include <dlfcn.h>
int main(int argc, char **argv) {
    void *h = dlopen(argv[1], RTLD_NOW);
    if (!h) { printf("dlopen: %s\n", dlerror()); return 1; }
    int (*sortfn)(void *, unsigned long) = dlsym(h, "rho_sort");
    if (!sortfn) { printf("no rho_sort\n"); return 1; }
    int xs[5] = {42, 7, 99, 1, 20};
    sortfn(xs, 5);
    printf("sorted:");
    for (int i = 0; i < 5; i++) printf(" %d", xs[i]);
    printf("\n");
    return (xs[0]==1 && xs[1]==7 && xs[2]==20 && xs[3]==42 && xs[4]==99) ? 0 : 1;
}
CEOF
    clang -arch arm64 -o "$TMP/n152_consumer" "$TMP/n152_consumer.c" \
        || fail "the callback consumer compile"
    cout8=$(cap 20 "$TMP/n152_consumer" "$TMP/n152.dylib" 2>/dev/null)
    crc8=$(cap 20 "$TMP/n152_consumer" "$TMP/n152.dylib" >/dev/null 2>&1; echo $?)
    [ "$crc8" = 0 ] || fail "the dylib-callback consumer: expected rc=0, got '$crc8'"
    printf '%s\n' "$cout8" | grep -q '^sorted: 1 7 20 42 99$' \
        || fail "the dylib-callback stdout: ($cout8)"
    say "leg 7 ok: the dylib-callback row (fn_sym mints the callback thunk — qsort through the rho comparator, the window alive under C's entry)"

    # THE MAC SYSTEM-DYLIB ROW (the by-name fallback, libSystem
    # generalized to a named cache-only library): modern macOS
    # seats libz in the dyld shared cache alone — the on-disk
    # file is a dangling symlink, so the trie-reading --dylib row
    # cannot apply; the --system-dylib row binds every unowned
    # extern at the named library's ordinal with NO file read.
    # The vertical proof rides the standing libz fixture: the
    # 300-byte pattern compressed and decompressed back, rc=0
    cp tests/ir/native150.rho "$TMP/n150m.rho"
    cap 120 ./build/rho-self build "$TMP/n150m.rho" --target=darwin/arm64 \
        --system-dylib=/usr/lib/libz.1.dylib >"$TMP/n150m.log" 2>&1 \
        || fail "rho-self system-dylib build: $(tail -1 "$TMP/n150m.log")"
    [ -s "$TMP/n150m.darwin-arm64" ] || fail "no system-dylib artifact"
    chmod +x "$TMP/n150m.darwin-arm64"
    zrc=$(cap 30 "$TMP/n150m.darwin-arm64" >/dev/null 2>&1; echo $?)
    [ "$zrc" = 0 ] || fail "the system-libz roundtrip: expected rc=0, got '$zrc'"
    # the row refuses the non-mac lanes by name (the ELF roads
    # bind against export tables — the boot CLI's own law)
    xrc=$(cap 30 sh -c "./build/rho build $TMP/n150m.rho --target=linux/amd64 --system-dylib=/usr/lib/libz.1.dylib" 2>&1)
    printf '%s\n' "$xrc" | grep -q "rides the mac native lane" \
        || fail "the amd64 refusal: ($xrc)"
    say "leg 8 ok: the mac system-dylib row (libz from the shared cache through the by-name fallback — compress2/uncompress roundtrip rc=0; the non-mac lanes refuse by name)"

    # THE SANITIZER ROW (the design doc's item 6, the D2f tail):
    # the SAME two consumers — the plain export lane (mac117) and
    # the callback lane (n152) — re-compiled under the host
    # toolchain's own instruments (ASan + UBSan, the latter
    # unrecoverable so a row is a failure, not a print) and run
    # against the SAME artifacts. The cross-check the instruments
    # buy: the consumer's stack array carries ASan redzones, so a
    # rho-side write past the bounds the ABI was handed (the
    # comparator's qsort discipline, the export's ptr param)
    # trips the shadow; UBSan answers for the C side's own
    # arithmetic and casts. Leak attribution across an
    # uninstrumented dylib is not this row's law — detect_leaks=0
    # keeps it deterministic; a clang without the sanitizer
    # runtime refuses AT THE LINK, loudly — never a silent skip
    export ASAN_OPTIONS=detect_leaks=0
    clang -arch arm64 -fsanitize=address,undefined -fno-sanitize-recover=undefined \
        -o "$TMP/mac117_consumer_san" tests/ir/native117_consumer.c \
        || fail "the sanitizer consumer compile (plain lane)"
    scout7=$(cap 20 "$TMP/mac117_consumer_san" "$TMP/mac117.dylib" 2>/dev/null)
    scrc7=$(cap 20 "$TMP/mac117_consumer_san" "$TMP/mac117.dylib" >/dev/null 2>&1; echo $?)
    [ "$scrc7" = 0 ] || fail "the sanitizer consumer (plain lane): expected rc=0, got '$scrc7'"
    printf '%s\n' "$scout7" | grep -q '^dylib ok$' \
        || fail "the sanitizer consumer stdout (plain lane): ($scout7)"
    clang -arch arm64 -fsanitize=address,undefined -fno-sanitize-recover=undefined \
        -o "$TMP/n152_consumer_san" "$TMP/n152_consumer.c" \
        || fail "the sanitizer consumer compile (callback lane)"
    scout8=$(cap 20 "$TMP/n152_consumer_san" "$TMP/n152.dylib" 2>/dev/null)
    scrc8=$(cap 20 "$TMP/n152_consumer_san" "$TMP/n152.dylib" >/dev/null 2>&1; echo $?)
    [ "$scrc8" = 0 ] || fail "the sanitizer consumer (callback lane): expected rc=0, got '$scrc8'"
    printf '%s\n' "$scout8" | grep -q '^sorted: 1 7 20 42 99$' \
        || fail "the sanitizer consumer stdout (callback lane): ($scout8)"
    unset ASAN_OPTIONS
    say "leg 9 ok: the sanitizer row (both consumers under ASan+UBSan against the same artifacts — the C layout and the callback's write discipline cross-checked, the redzones clean)"
