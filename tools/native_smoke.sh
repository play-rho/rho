#!/bin/sh
# tools/native_smoke.sh — Phase N slice-2 end-to-end proof: the ELF64
# writer's demo executables (exit(42)) actually run. Legs:
#   1. build both images through the self-hosted ELF writer (byte
#      lines through zz_native_demo.rho, assembled by awk);
#   2. exec each under docker alpine linux (amd64 via qemu, arm64
#      native on this host) and require exit code 42.
# Docker must have the alpine image cached (the daocloud mirror law);
# a missing docker is a SKIP (shell legs degrade like the ring), a
# wrong exit code is a FAIL.
set -u
cd "$(dirname "$0")/.."
ROOT=$(pwd)

# the self-compiled probes ride the interpreter's outer budget:
# the mac lane's widening pass pushed native55's build past boot's
# default 2^32 (the first run of cut 6's fnv row trapped "instruction
# budget exhausted"); the self-heavy legs (diffself/typarity/ring)
# already raise the cap through RHO_FUEL — the same law here.
# Session 83's re-flight: the 11a-r2/session-81 stack (the frame
# chain, the return-lane compares) pushed native81's 600-row build
# past 2^36 (pre-existing at af496d9, proved on a worktree; no
# full smoke had run since session 78) — the budget rides 2^38,
# the same accommodation law (2^37 fits native81 whole, the head-
# room is for the corpus's growth)
export RHO_FUEL=274877906944

cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }
say()  { printf '%s\n' "$*"; }
fail() { say "native_smoke: FAIL: $*"; exit 1; }

TMP=$(mktemp -d /tmp/native_smoke.XXXXXX)
trap 'rm -rf "$TMP"' EXIT

# ---- leg 1: the writer ------------------------------------------------------
cap 55 ./build/rho run libs/compiler/zz_native_demo.rho > "$TMP/bytes.txt" 2>"$TMP/err.txt" \
    || fail "the demo driver did not run: $(tail -1 "$TMP/err.txt")"

for isa in amd64 arm64; do
  awk -v sec="=$isa" '
    $0 == sec { in_sec = 1; next }
    /^=/ { in_sec = 0; next }
    in_sec { printf "%c", $1 }
  ' "$TMP/bytes.txt" > "$TMP/demo_$isa"
  [ -s "$TMP/demo_$isa" ] || fail "no bytes for $isa"
  size=$(wc -c < "$TMP/demo_$isa" | tr -d ' ')
  [ "$size" = 132 ] || fail "$isa image is $size bytes, not 132"
done
# the ISel/rt image list — ONE list, shared by the extraction
# and the exec legs (the 9b-cut-1 defect class: the two lists
# drifted, extracted images nobody exec'd; cut 3 caught it AGAIN
# before landing — the exec list had not grown the print legs)
SECS="amd64isel amd64iselbr arm64isel arm64iselbr \
amd64iselswap arm64iselswap \
h1apair-amd64 h1apair-arm64 \
wtprobe-amd64 wtprobe-arm64 \
amd64call amd64call2 arm64call arm64call2 \
amd64write arm64write \
amd64cswap arm64cswap \
amd64fadd amd64flt amd64fnan \
arm64fadd arm64flt arm64fnan \
rhosrc-amd64 rhosrc-arm64 \
rhoflt-amd64 rhoflt-arm64 \
rholoop-amd64 rholoop-arm64 \
rhodiv-amd64 rhodiv-arm64 \
rhospill-amd64 rhospill-arm64 \
rhospillw-amd64 \
amd64rt arm64rt \
amd64alloc arm64alloc \
amd64print arm64print \
amd64sprint arm64sprint \
amd64bn arm64bn \
amd64f64 arm64f64 \
amd64f64fix arm64f64fix"

for sec in $SECS; do
  awk -v sec="=$sec" '
    $0 == sec { in_sec = 1; next }
    /^=/ { in_sec = 0; next }
    in_sec { printf "%c", $1 }
  ' "$TMP/bytes.txt" > "$TMP/demo_$sec"
  [ -s "$TMP/demo_$sec" ] || fail "no bytes for $sec"
done
say "leg 1 ok: both demo images (132 bytes) + both ISel images written"

# ---- leg 2: exec under linux -------------------------------------------------
# leg 1b: the arm64-mac demo — the Mach-O writer's proof (row N1.1a).
# Unlike the ELF legs this execs DIRECTLY on the darwin host (the
# kernel requires the in-language ad-hoc signature; no docker, no
# emulator) — skipped with a note elsewhere
if [ "$(uname -s)" = "Darwin" ] && [ "$(uname -m)" = "arm64" ]; then
  awk -v sec="=macexit" '
    $0 == sec { in_sec = 1; next }
    /^=/ { in_sec = 0; next }
    in_sec { printf "%c", $1 }
  ' "$TMP/bytes.txt" > "$TMP/demo_mac"
  [ -s "$TMP/demo_mac" ] || fail "no bytes for the mac demo"
  size=$(wc -c < "$TMP/demo_mac" | tr -d ' ')
  # 32768 → 49152 (2026-11-04): the mac rt table grew past one
  # 16 KiB step — W.weak's k.weak_* rows plus N1.d1's runtime
  # symtab riding the module tail; the exec proof below is the
  # real gate, the size pin is the structure sanity (still page-
  # aligned, still the whole image in one segment)
  [ "$size" = 49152 ] || fail "the mac image is $size bytes, not 49152"
  chmod +x "$TMP/demo_mac"
  mrc=$(cap 20 "$TMP/demo_mac"; echo $?)
  [ "$mrc" = 42 ] || fail "mac demo exec: expected rc=42, got '$mrc'"
  # session 62: the signature must satisfy codesign itself — the
  # kernel's exec gate always accepted the image, but codesign
  # --verify reads the page hashes and the requirements blob with
  # its own conventions (the raw last page, the 12-byte empty set)
  if command -v codesign >/dev/null 2>&1; then
    codesign --verify "$TMP/demo_mac" 2>/dev/null \
      || fail "mac demo signature: codesign --verify refuses the image"
  fi
  say "leg 1b ok: the Mach-O demo exits 42 directly on this darwin/arm64 host (codesign --verify clean)"
else
  say "native_smoke: SKIP leg 1b (not darwin/arm64; the Mach-O demo needs the mac host)"
fi

have_docker=1
command -v docker >/dev/null 2>&1 || have_docker=0
if [ "$have_docker" = 1 ] && ! cap 30 docker info >/dev/null 2>&1; then
  have_docker=0
fi
if [ "$have_docker" = 0 ]; then
  say "native_smoke: SKIP leg 2 (no docker daemon; the ISel images' execution proof rides the next run with docker up)"
  exit 0
fi

ALPINE=docker.m.daocloud.io/library/alpine:3.20
for isa in amd64 arm64; do
  case "$isa" in
    amd64) platform=linux/amd64 ;;
    arm64) platform=linux/arm64 ;;
  esac
  cp "$TMP/demo_$isa" "$TMP/demo"
  out=$(cap 55 docker run --rm --platform "$platform" \
        -v "$TMP:/smoke" "$ALPINE" \
        sh -c 'chmod +x /smoke/demo && /smoke/demo; echo rc=$?' 2>&1)
  rc=$(printf '%s\n' "$out" | sed -n 's/^rc=//p')
  [ "$rc" = "42" ] || fail "$isa exec: expected rc=42, got '${rc:-none}' ($out)"
  say "leg 2 ok: $isa exit(42) under $platform"
done
# the ISel demos — the SAME $SECS list (one law, no drift)
for sec in $SECS; do
  want=43
  [ "$sec" = "amd64iselbr" ] && want=7
  [ "$sec" = "arm64iselbr" ] && want=7
  [ "$sec" = "amd64iselswap" ] && want=255
  [ "$sec" = "arm64iselswap" ] && want=255
  [ "$sec" = "h1apair-amd64" ] && want=77
  [ "$sec" = "h1apair-arm64" ] && want=77
  # H2a: the walker-table fill lands and reads back inside the
  # text segment's bounds (exit 43 iff the slot holds a fn addr)
  [ "$sec" = "wtprobe-amd64" ] && want=43
  [ "$sec" = "wtprobe-arm64" ] && want=43
  [ "$sec" = "amd64call" ] && want=42
  [ "$sec" = "amd64call2" ] && want=14
  [ "$sec" = "arm64call" ] && want=42
  [ "$sec" = "arm64call2" ] && want=14
  [ "$sec" = "amd64write" ] && want=42
  [ "$sec" = "arm64write" ] && want=42
  [ "$sec" = "amd64cswap" ] && want=255
  [ "$sec" = "arm64cswap" ] && want=255
  [ "$sec" = "amd64fadd" ] && want=42
  [ "$sec" = "amd64flt" ] && want=42
  [ "$sec" = "amd64fnan" ] && want=42
  [ "$sec" = "arm64fadd" ] && want=42
  [ "$sec" = "arm64flt" ] && want=42
  [ "$sec" = "arm64fnan" ] && want=42
  [ "$sec" = "rhosrc-amd64" ] && want=42
  [ "$sec" = "rhosrc-arm64" ] && want=42
  [ "$sec" = "rhoflt-amd64" ] && want=42
  [ "$sec" = "rhoflt-arm64" ] && want=42
  [ "$sec" = "rholoop-amd64" ] && want=55
  [ "$sec" = "rholoop-arm64" ] && want=55
  [ "$sec" = "rhodiv-amd64" ] && want=42
  [ "$sec" = "rhodiv-arm64" ] && want=42
  [ "$sec" = "rhospill-amd64" ] && want=42
  [ "$sec" = "rhospill-arm64" ] && want=42
  [ "$sec" = "rhospillw-amd64" ] && want=42
  [ "$sec" = "amd64rt" ] && want=42
  [ "$sec" = "arm64rt" ] && want=42
  [ "$sec" = "amd64alloc" ] && want=42
  [ "$sec" = "arm64alloc" ] && want=42
  [ "$sec" = "amd64print" ] && want=42
  [ "$sec" = "arm64print" ] && want=42
  [ "$sec" = "amd64sprint" ] && want=0
  [ "$sec" = "arm64sprint" ] && want=0
  [ "$sec" = "amd64bn" ] && want=7
  [ "$sec" = "arm64bn" ] && want=7
  [ "$sec" = "amd64f64" ] && want=0
  [ "$sec" = "arm64f64" ] && want=0
  [ "$sec" = "amd64f64fix" ] && want=0
  [ "$sec" = "arm64f64fix" ] && want=0
  plat=linux/amd64
  [ "$sec" = "arm64isel" ] && plat=linux/arm64
  [ "$sec" = "arm64iselbr" ] && plat=linux/arm64
  [ "$sec" = "arm64iselswap" ] && plat=linux/arm64
  # the H1a pair + the H2a probe (the platform table grew with
  # them — h1apair-arm64 rode the default amd64 platform by the
  # host's binfmt luck until H2a's landing caught it)
  [ "$sec" = "h1apair-arm64" ] && plat=linux/arm64
  [ "$sec" = "wtprobe-arm64" ] && plat=linux/arm64
  [ "$sec" = "arm64call" ] && plat=linux/arm64
  [ "$sec" = "arm64call2" ] && plat=linux/arm64
  [ "$sec" = "arm64write" ] && plat=linux/arm64
  [ "$sec" = "arm64cswap" ] && plat=linux/arm64
  [ "$sec" = "arm64fadd" ] && plat=linux/arm64
  [ "$sec" = "arm64flt" ] && plat=linux/arm64
  [ "$sec" = "arm64fnan" ] && plat=linux/arm64
  [ "$sec" = "rhosrc-arm64" ] && plat=linux/arm64
  [ "$sec" = "rhoflt-arm64" ] && plat=linux/arm64
  [ "$sec" = "rholoop-arm64" ] && plat=linux/arm64
  [ "$sec" = "rhodiv-arm64" ] && plat=linux/arm64
  [ "$sec" = "rhospill-arm64" ] && plat=linux/arm64
  [ "$sec" = "arm64rt" ] && plat=linux/arm64
  [ "$sec" = "arm64alloc" ] && plat=linux/arm64
  [ "$sec" = "arm64print" ] && plat=linux/arm64
  [ "$sec" = "arm64sprint" ] && plat=linux/arm64
  [ "$sec" = "arm64bn" ] && plat=linux/arm64
  [ "$sec" = "arm64f64" ] && plat=linux/arm64
  [ "$sec" = "arm64f64fix" ] && plat=linux/arm64
  cp "$TMP/demo_$sec" "$TMP/demo"
  out=$(cap 55 docker run --rm --platform "$plat" \
        -v "$TMP:/smoke" "$ALPINE" \
        sh -c 'chmod +x /smoke/demo && /smoke/demo; echo rc=$?' 2>&1)
  rc=$(printf '%s\n' "$out" | sed -n 's/^rc=//p')
  [ "$rc" = "$want" ] || fail "$sec exec: expected rc=$want, got '${rc:-none}' ($out)"
  # the write demos print "Hi" before exiting (slice 6b: the
  # first stdout-producing native images)
  case "$sec" in
    amd64write|arm64write)
      printf '%s\n' "$out" | head -1 | grep -q '^Hi$' \
        || fail "$sec stdout: expected Hi, got ($out)"
      ;;
    # H3 cut 7a: the render-into-buffer cores — nsprint_i64(-42),
    # nsprint_u64(MAX64), nsprint_bits(255 hex), byte-identical
    # on both ISAs
    amd64sprint|arm64sprint)
      printf '%s\n' "$out" | head -1 | grep -q '^-42$' \
        || fail "$sec stdout: the signed row is wrong ($out)"
      printf '%s\n' "$out" | sed -n 2p | grep -q '^18446744073709551615$' \
        || fail "$sec stdout: the u64 MAX row is wrong ($out)"
      printf '%s\n' "$out" | sed -n 3p | grep -q '^ff$' \
        || fail "$sec stdout: the base row is wrong ($out)"
      ;;
    # F1: the bn kernels' walk — all 15 lines exact (tops, cmp's
    # verdicts, shl's 68-bit carry chain, sub's borrow proof,
    # mul10's extension, is_zero, set64's stale clear), both ISAs
    amd64bn|arm64bn)
      want_body="1
0
-1
1
1
0
3
1
0
0
1
1
1
-1
1"
      body=$(printf '%s\n' "$out" | sed '/^rc=/d')
      [ "$body" = "$want_body" ] \
        || fail "$sec stdout: the bn walk is wrong ($out)"
      ;;
    # 9b: the runtime lib's memcpy/memset exec — line 1 the
    # copied "ABC", line 2 the memset 'Z's (the newline survives
    # the 3-byte memset)
    amd64rt|arm64rt)
      printf '%s\n' "$out" | sed -n '1p' | grep -q '^ABC$' \
        || fail "$sec stdout: expected line1 ABC, got ($out)"
      printf '%s\n' "$out" | sed -n '2p' | grep -q '^ZZZ$' \
        || fail "$sec stdout: expected line2 ZZZ, got ($out)"
      ;;
    # 9b cut 2: the bump allocator's first exec — the three-block
    # differential: alloc(16)'Q'*8 / alloc(12)'Z'*12 (the
    # unaligned size) / alloc(8)'W'*8, planted newlines, three
    # writes (the RW bss window at 0x600000 proves writable +
    # persistent; an align or lazy-init regression shows in the
    # bytes — see the demo's rt9c comment)
    amd64alloc|arm64alloc)
      printf '%s\n' "$out" | sed -n '1p' | grep -q '^QQQQQQQQ$' \
        || fail "$sec stdout: expected line1 QQQQQQQQ, got ($out)"
      printf '%s\n' "$out" | sed -n '2p' | grep -q '^ZZZZZZZZZZZZ$' \
        || fail "$sec stdout: expected line2 ZZZZZZZZZZZZ, got ($out)"
      printf '%s\n' "$out" | sed -n '3p' | grep -q '^WWWWWWWW$' \
        || fail "$sec stdout: expected line3 WWWWWWWW, got ($out)"
      ;;
    # 9b cut 3: nprint_i64's five shapes — 0 (the single-digit
    # do-while), 42, -12345 (the sign), MAX64, MIN64 (the
    # NEG-wrap magnitude law) — one line each
    amd64print|arm64print)
      printf '%s\n' "$out" | sed -n '1p' | grep -q '^0$' \
        || fail "$sec stdout: expected line1 0, got ($out)"
      printf '%s\n' "$out" | sed -n '2p' | grep -q '^42$' \
        || fail "$sec stdout: expected line2 42, got ($out)"
      printf '%s\n' "$out" | sed -n '3p' | grep -q '^-12345$' \
        || fail "$sec stdout: expected line3 -12345, got ($out)"
      printf '%s\n' "$out" | sed -n '4p' | grep -q '^9223372036854775807$' \
        || fail "$sec stdout: expected line4 9223372036854775807, got ($out)"
      printf '%s\n' "$out" | sed -n '5p' | grep -q '^-9223372036854775808$' \
        || fail "$sec stdout: expected line5 -9223372036854775808, got ($out)"
      ;;
    # F2: the float text — the wasm lane's sprint_f64 goldens, all
    # 24 lines exact on BOTH ISAs (byte-identical across the roads;
    # rows 9-12 ride the INTEGRAL FAST PATH: a multi-digit row, the
    # 2^53 ceiling, the largest fast value (2^53-1)<<3, and 2^56 —
    # the first value the fast path refuses by bound)
    amd64f64|arm64f64)
      f64_want="0.0
-0.0
1.0
-1.5
0.10000000000000001
0.29999999999999999
3.1415926535897931
123456789012345680000.0
40000.0
9007199254740992.0
72057594037927928.0
72057594037927936.0
0.0001
1.0000000000000001e-5
1e21
4.9406564584124654e-324
2.2250738585072014e-308
1.7976931348623157e308
0.65610000000000002
0.33333333333333331
0.65610000000000002
inf
-inf
nan"
      printf '%s\n' "$out" | sed -n '1,24p' > "$TMP/f64_got"
      printf '%s\n' "$f64_want" > "$TMP/f64_want"
      cmp -s "$TMP/f64_got" "$TMP/f64_want" \
        || fail "$sec stdout: the f64 golden walk differs ($(diff "$TMP/f64_got" "$TMP/f64_want" | head -3))"
      ;;
    # F3: the fixed-precision float text — the wasm lane's
    # sprint_f64_fix goldens, all 35 lines exact on BOTH ISAs
    # (the domain ends ride inside: the 309-digit max-f64 rows,
    # prec=99, the half-even ties, the 9-carry chain)
    amd64f64fix|arm64f64fix)
      f64fix_want="0.00
-0.000
1
-1.5
0.1000
0.29999999999999999
0.10000000000000000555
0.000100
0.00001000
123456789012345683968
10000000000000000000000.00
0.00
0.65610
nan
inf
-0.0
nan
179769313486231570814527423731704356798070567525844996598917476803157260780028538760589558632766878171540458953514382464234321326889464182768467546703537516986049910576551282076245490090389328944075868508455133942304583236903222948165808559332123348274797826204144723168738177180919299881250404026184124858368
179769313486231570814527423731704356798070567525844996598917476803157260780028538760589558632766878171540458953514382464234321326889464182768467546703537516986049910576551282076245490090389328944075868508455133942304583236903222948165808559332123348274797826204144723168738177180919299881250404026184124858368.0000
0.500000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000
10000000000000000000000.0000000000000000000000000000000000000000
0.2
0.8
0.12
0
2
2
0.3
1.00
10.000
10
8
1.0
0.000000000100000000000000003643
0.00"
      printf '%s\n' "$out" | sed -n '1,35p' > "$TMP/f64fix_got"
      printf '%s\n' "$f64fix_want" > "$TMP/f64fix_want"
      cmp -s "$TMP/f64fix_got" "$TMP/f64fix_want" \
        || fail "$sec stdout: the f64 fix golden walk differs ($(diff "$TMP/f64fix_got" "$TMP/f64fix_want" | head -3 | cut -c1-70))"
      ;;
  esac
  say "leg 2 ok: $sec exit($want) under $plat"
done

# ---- leg 3: the CLI seam — rho-self build --target=native-* (8f) -------------
# the request protocol's TARGET: line routes the build verb to
# driver.build_native; the artifact is <stem>.<arch>. Skips (with
# a note) when rho-self is not built; the exec needs docker (this
# leg sits after the leg-2 daemon check)
if [ -x ./build/rho-self ]; then
  for arch in amd64 arm64; do
    cp tests/ir/native5.rho "$TMP/cli_$arch.rho"
    cap 120 ./build/rho-self build "$TMP/cli_$arch.rho" --target=native-$arch \
        >"$TMP/cli_${arch}.log" 2>&1 \
        || fail "rho-self native build $arch: $(tail -1 "$TMP/cli_${arch}.log")"
    [ -s "$TMP/cli_$arch.$arch" ] || fail "no $arch artifact through the CLI"
    case "$arch" in amd64) platform=linux/amd64 ;; arm64) platform=linux/arm64 ;; esac
    cp "$TMP/cli_$arch.$arch" "$TMP/demo"
    out=$(cap 55 docker run --rm --platform "$platform" \
          -v "$TMP:/smoke" "$ALPINE" \
          sh -c 'chmod +x /smoke/demo && /smoke/demo; echo rc=$?' 2>&1)
    rc=$(printf '%s\n' "$out" | sed -n 's/^rc=//p')
    [ "$rc" = 42 ] || fail "cli $arch exec: expected rc=42, got '${rc:-none}' ($out)"
    say "leg 3 ok: rho-self --target=native-$arch builds + execs exit 42"
  done
  # the refusal names the target
  cp tests/ir/native1.rho "$TMP/cliref.rho"
  if cap 60 ./build/rho-self build "$TMP/cliref.rho" --target=native-riscv \
        >"$TMP/cliref.log" 2>&1; then
    fail "an unknown target must refuse"
  fi
  grep -q "unknown target 'native-riscv'" "$TMP/cliref.log" \
      || fail "the refusal does not name the target"
  say "leg 3 ok: unknown targets refuse by name"
  # the panic law through the CLI seam: native9's constant-zero
  # divisor lowers to Term.Trap — the wasm lane's exact stderr
  # line + exit 101 on both arches; native10 (9b cut 5) rides the
  # same law through a RUNTIME zero — the isel's own inline check
  # native11 (9b cut 6): the integer cast surface — rc 84 on all
  # three roads
  # H1b: the counted-block kernel — native12 (make + a sum loop
  # over the slice, rc retains/releases through the fn arg) and
  # native13 (the store/load round-trip) exec 42/40 on both arches
  # H2a: the walker discipline — native14 (structs carrying
  # structs, a Drop hook through the bss walker table) execs 43
  # H3: strings + print — native2 (the slice-8 string refusal,
  # unrefused) execs 42; native15 (printf per call site over the
  # pool) execs 42 with its full stdout asserted; native16 (the
  # stderr lane + the empty-string edge) execs 43 with both
  # streams asserted
  for probe in native2 native9 native10 native11 native12 native13 native14 native15 native16 native17 native18 native19 native21 native23 native24 native26 native27 native28 native29 native30 native20 native31 native32 native33 native34 native35 native40 native41 native42 native43 native54 native55 native56 native57 native58 native59 native60 native61 native62 native63 native64 native65 native66 native68 native69 native70 native71 native72 native73 native74 native75 native76 native77 native78 native79 native80 native82 native83 native84 native85 native86 native87 native88 native90 native92; do
   for arch in amd64 arm64; do
    cp tests/ir/$probe.rho "$TMP/cli9_$arch.rho"
    cap 120 ./build/rho-self build "$TMP/cli9_$arch.rho" --target=native-$arch \
        >"$TMP/cli9_$arch.log" 2>&1 \
        || fail "rho-self probe build $arch: $(tail -1 "$TMP/cli9_$arch.log")"
    [ -s "$TMP/cli9_$arch.$arch" ] || fail "no probe $arch artifact"
    case "$arch" in amd64) platform=linux/amd64 ;; arm64) platform=linux/arm64 ;; esac
    cp "$TMP/cli9_$arch.$arch" "$TMP/demo"
    out=$(cap 55 docker run --rm --platform "$platform" \
          -v "$TMP:/smoke" "$ALPINE" \
          sh -c 'chmod +x /smoke/demo && /smoke/demo; echo rc=$?' 2>&1)
    rc=$(printf '%s\n' "$out" | sed -n 's/^rc=//p')
    if [ "$probe" = native2 ]; then
      [ "$rc" = 42 ] || fail "cli2 $arch: expected rc=42, got '${rc:-none}' ($out)"
      say "leg 3 ok: native2 $arch exits 42 (the string program, unrefused by H3)"
    elif [ "$probe" = native15 ]; then
      [ "$rc" = 42 ] || fail "cli15 $arch: expected rc=42, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^str: Hello, native world!$' \
        || fail "cli15 $arch: the stdout is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^ok$' \
        || fail "cli15 $arch: the checksum line is missing ($out)"
      say "leg 3 ok: native15 $arch prints + exits 42 (the string pool)"
    elif [ "$probe" = native19 ]; then
      [ "$rc" = 42 ] || fail "cli19 $arch: expected rc=42, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^18446744073709551615$' \
        || fail "cli19 $arch: MAX64 did not print ($out)"
      say "leg 3 ok: native19 $arch prints the unsigned domain + exits 42 (nprint_u64)"
    elif [ "$probe" = native21 ]; then
      [ "$rc" = 0 ] || fail "cli21 $arch: expected rc=0, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^n=3 m=-7$' \
        || fail "cli21 $arch: the stderr ints are wrong ($out)"
      printf '%s\n' "$out" | grep -q '^u=18446744073709551615$' \
        || fail "cli21 $arch: the stderr u64 MAX did not print ($out)"
      say "leg 3 ok: native21 $arch prints stderr ints + MAX64 (the fd-2 twins)"
    elif [ "$probe" = native17 ]; then
      [ "$rc" = 0 ] || fail "cli17 $arch: expected rc=0, got '${rc:-none}' ($out)"
      # the float suite's key rows (the full 23-line stdout rides
      # native_diff's byte-exact differential leg; these pin the
      # pad/zfill/specials/99-cap laws at the CLI seam)
      sout=$(cap 55 docker run --rm --platform "$platform" \
          -v "$TMP:/smoke" "$ALPINE" \
          sh -c 'chmod +x /smoke/demo && /smoke/demo' 2>/dev/null)
      printf '%s\n' "$sout" | grep -q '^0.00 1 -1.5$' \
        || fail "cli17 $arch: the fix row is wrong ($sout)"
      printf '%s\n' "$sout" | grep -q '^\[-0003.14\]$' \
        || fail "cli17 $arch: the zfill row is wrong ($sout)"
      printf '%s\n' "$sout" | grep -q '^\[  3.14  \]$' \
        || fail "cli17 $arch: the center row is wrong ($sout)"
      printf '%s\n' "$sout" | grep -q '^nan inf -inf$' \
        || fail "cli17 $arch: the specials row is wrong ($sout)"
      # the prec-99 row: "0." + 99 zeros (101 bytes) — awk asserts the length
      printf '%s\n' "$sout" | awk 'NR==14 && length($0)==101 {found=1} END { exit found?0:1 }' \
        || fail "cli17 $arch: the prec-99 row is wrong ($sout)"
      printf '%s\n' "$sout" | grep -q '^2.5-0.123$' \
        || fail "cli17 $arch: the format-verb row is wrong ($sout)"
      say "leg 3 ok: native17 $arch prints floats through both fmt lanes (nflt_print + nb_appflt, the F3 unrefusal)"
    elif [ "$probe" = native18 ]; then
      [ "$rc" = 0 ] || fail "cli18 $arch: expected rc=0, got '${rc:-none}' ($out)"
      # native18 writes BOTH streams (the eprintf row) — the
      # merged $out interleaves fds nondeterministically (the
      # native16 law), so the stdout rows assert over a
      # stdout-only second run
      sout=$(cap 55 docker run --rm --platform "$platform" \
          -v "$TMP:/smoke" "$ALPINE" \
          sh -c 'chmod +x /smoke/demo && /smoke/demo' 2>/dev/null)
      printf '%s\n' "$sout" | grep -q '^\[       x\]$' \
        || fail "cli18 $arch: the right-align row is wrong ($sout)"
      printf '%s\n' "$sout" | grep -q '^\[  hi   \]$' \
        || fail "cli18 $arch: the center row is wrong ($sout)"
      printf '%s\n' "$sout" | grep -q '^\[hello\]$' \
        || fail "cli18 $arch: the width-below-len row must not pad ($sout)"
      printf '%s\n' "$sout" | grep -q '^\[  true   \]$' \
        || fail "cli18 $arch: the bool center row is wrong ($sout)"
      say "leg 3 ok: native18 $arch pads text holes (width/align through npad)"
    elif [ "$probe" = native26 ]; then
      [ "$rc" = 0 ] || fail "cli26 $arch: expected rc=0, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^10$' \
        || fail "cli26 $arch: the loop-carried len is wrong ($out)"
      say "leg 3 ok: native26 $arch builds the string in a loop + prints its len (the pair edge)"
    elif [ "$probe" = native27 ]; then
      [ "$rc" = 7 ] || fail "cli27 $arch: expected rc=7, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^6 6$' \
        || fail "cli27 $arch: the two-builder lens are wrong ($out)"
      say "leg 3 ok: native27 $arch carries two builders across the loop (the park + pair edge)"
    elif [ "$probe" = native28 ]; then
      [ "$rc" = 0 ] || fail "cli28 $arch: expected rc=0, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^\[-0000042\]$' \
        || fail "cli28 $arch: the signed zfill row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^\[-009223372036854775808\]$' \
        || fail "cli28 $arch: the MIN64 zfill row is wrong (the neg-wrap law) ($out)"
      printf '%s\n' "$out" | grep -q '^\[  -42   \]$' \
        || fail "cli28 $arch: the signed center row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^\[0018446744073709551615\]$' \
        || fail "cli28 $arch: the u64 MAX zfill row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^\[  42   \]$' \
        || fail "cli28 $arch: the center-align row is wrong ($out)"
      say "leg 3 ok: native28 $arch pads ints (width/align through ndigits, '0' through the zfill cores)"
    elif [ "$probe" = native29 ]; then
      [ "$rc" = 0 ] || fail "cli29 $arch: expected rc=0, got '${rc:-none}' ($out)"
      # the eprintf "beef" row rides stderr — the merged capture
      # interleaves fds nondeterministically (the native16 law),
      # so the stdout rows assert over a stdout-only second run
      sout=$(cap 55 docker run --rm --platform "$platform" \
          -v "$TMP:/smoke" "$ALPINE" \
          sh -c 'chmod +x /smoke/demo && /smoke/demo' 2>/dev/null)
      printf '%s\n' "$sout" | grep -q '^ff$' \
        || fail "cli29 $arch: the hex row is wrong ($sout)"
      printf '%s\n' "$sout" | grep -q '^FF$' \
        || fail "cli29 $arch: the upper-hex row is wrong ($sout)"
      printf '%s\n' "$sout" | grep -q '^377$' \
        || fail "cli29 $arch: the octal row is wrong ($sout)"
      printf '%s\n' "$sout" | grep -q '^11111111$' \
        || fail "cli29 $arch: the binary row is wrong ($sout)"
      # the mask law: an i8 -1 renders its declared width's
      # pattern (ff), not the sign-extended i64
      printf '%s\n' "$sout" | grep -q '^ff$' \
        || fail "cli29 $arch: the i8 mask row is wrong ($sout)"
      printf '%s\n' "$sout" | grep -q '^FFFFFFFF$' \
        || fail "cli29 $arch: the i16 upper mask row is wrong ($sout)"
      printf '%s\n' "$sout" | grep -q '^ffffffffffffffff$' \
        || fail "cli29 $arch: the i64 -1 hex row is wrong ($sout)"
      printf '%s\n' "$sout" | grep -q '^\[  ff  \]$' \
        || fail "cli29 $arch: the center-align hex row is wrong ($sout)"
      printf '%s\n' "$sout" | grep -q '^\[00ff\]$' \
        || fail "cli29 $arch: the zero-fill hex row is wrong ($sout)"
      say "leg 3 ok: native29 $arch renders the base family (x/X/o/b through nprint_bits, the mask + zfill laws)"
    elif [ "$probe" = native20 ]; then
      [ "$rc" = 0 ] || fail "cli20 $arch: expected rc=0, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^a-b$' \
        || fail "cli20 $arch: the two-string-hole row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^x{}y$' \
        || fail "cli20 $arch: the brace-fold row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^abcdefghijklmnopqrstuvwxyz0123456789$' \
        || fail "cli20 $arch: the grow row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^<a-b>$' \
        || fail "cli20 $arch: the nested-format row is wrong ($out)"
      say "leg 3 ok: native20 $arch builds strings through the format verb (buf_alloc + append, the header-len law)"
    elif [ "$probe" = native32 ]; then
      [ "$rc" = 0 ] || fail "cli32 $arch: expected rc=0, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^0 -42 7$' \
        || fail "cli32 $arch: the three-plain-hole row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^\[  42\]$' \
        || fail "cli32 $arch: the width row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^\[42   \]$' \
        || fail "cli32 $arch: the left row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^\[  42   \]$' \
        || fail "cli32 $arch: the center row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^\[-0000042\]$' \
        || fail "cli32 $arch: the zfill row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^\[18446744073709551615\]$' \
        || fail "cli32 $arch: the u64 row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^\[12345\]-id$' \
        || fail "cli32 $arch: the mixed row is wrong ($out)"
      say "leg 3 ok: native32 $arch builds int holes through the composite append cores (the scratch law)"
    elif [ "$probe" = native41 ]; then
      [ "$rc" = 0 ] || fail "cli41 $arch: expected rc=0, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^0 105 34$' \
        || fail "cli41 $arch: the tag row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^num 42$' \
        || fail "cli41 $arch: the mixed-lane num row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^w 1.50$' \
        || fail "cli41 $arch: the mixed-lane f64 row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^bad oops$' \
        || fail "cli41 $arch: the string-payload row is wrong ($out)"
      say "leg 3 ok: native41 $arch runs the row suite (R1: enum rows as values, the lane-park conv)"
    elif [ "$probe" = native42 ]; then
      [ "$rc" = 0 ] || fail "cli42 $arch: expected rc=0, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^absent: open failed$' \
        || fail "cli42 $arch: the absent-file row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^round-trip: \[hi$' \
        || fail "cli42 $arch: the read round-trip row is wrong ($out)"
      say "leg 3 ok: native42 $arch runs the io suite (R3: the cross-module std.io; R5: read_file's happy path through the ByteBuf accumulator)"
    elif [ "$probe" = native43 ]; then
      [ "$rc" = 0 ] || fail "cli43 $arch: expected rc=0, got '${rc:-none}' ($out)"
      say "leg 3 ok: native43 $arch returns the minimal row seat without clobbering the frame (R5: the LR-slot pin — pre-fix arm64 exit 135)"
    elif [ "$probe" = native54 ]; then
      [ "$rc" = 42 ] || fail "cli54 $arch: expected rc=42, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^abc-def/true false/\[   42\]\[42   \]\[ 42  \]\[-0042\]$' \
        || fail "cli54 $arch: the format-verb row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^\[18446744073709551615\]$' \
        || fail "cli54 $arch: the u64 width row is wrong ($out)"
      say "leg 3 ok: native54 $arch builds the format verb through the composite cores (the builder family, equality on the result)"
    elif [ "$probe" = native55 ]; then
      [ "$rc" = 42 ] || fail "cli55 $arch: expected rc=42, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^maps 7 3 2 2 2 1$' \
        || fail "cli55 $arch: the maps row is wrong ($out)"
      say "leg 3 ok: native55 $arch runs the FNV hash family over every key kind (the kernel_eq twin, ±0.0 one key)"
    elif [ "$probe" = native56 ]; then
      [ "$rc" = 42 ] || fail "cli56 $arch: expected rc=42, got '${rc:-none}' ($out)"
      # f3668fe's integral fast path prints -0.0 (the corpus's
      # 013 row's own pin); the pre-fast-path '-0' was this grep's
      # stale shape, red since the fast path landed (the D2b
      # sessions flew leg 4 alone)
      printf '%s\n' "$out" | grep -q '^negz=-0\.0$' \
        || fail "cli56 $arch: the -0 row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^neg=-5 not=-6 sum=-2147483650 negd=-1.5$' \
        || fail "cli56 $arch: the tail row is wrong ($out)"
      say "leg 3 ok: native56 $arch runs Neg/Not + the I32 sign law (the chained neg, the slice-loaded negative)"
    elif [ "$probe" = native57 ]; then
      [ "$rc" = 42 ] || fail "cli57 $arch: expected rc=42, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^v=11 ' \
        || fail "cli57 $arch: the map row is wrong ($out)"
      say "leg 3 ok: native57 $arch runs the minimal fnv pin (one i64-key Map + the direct fold)"
    elif [ "$probe" = native58 ]; then
      [ "$rc" = 42 ] || fail "cli58 $arch: expected rc=42, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^sums 33 4 200 4$' \
        || fail "cli58 $arch: the sums row is wrong ($out)"
      say "leg 3 ok: native58 $arch runs the ref-width law (the packed 4-byte ref fields, multi-ref structs)"
    elif [ "$probe" = native59 ]; then
      [ "$rc" = 42 ] || fail "cli59 $arch: expected rc=42, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^drop sum=116$' \
        || fail "cli59 $arch: the drop-sum row is wrong ($out)"
      say "leg 3 ok: native59 $arch runs the callee-saved exclusion (the pressure drop hook, spills not seats)"
    elif [ "$probe" = native34 ]; then
      [ "$rc" = 0 ] || fail "cli34 $arch: expected rc=0, got '${rc:-none}' ($out)"
      # the aggregate suite's key rows (the full stdout rides
      # native_diff's byte-exact differential leg; the eprintf
      # row rides stderr — the merged capture interleaves, the
      # native16 law), so the anchored rows assert over a
      # stdout-only second run (cli18's own settle, applied here
      # after the interleaving split a padded row mid-line)
      sout=$(cap 55 docker run --rm --platform "$platform" \
          -v "$TMP:/smoke" "$ALPINE" \
          sh -c 'chmod +x /smoke/demo && /smoke/demo' 2>/dev/null)
      printf '%s\n' "$sout" | grep -q '^(1, two, 3.5, true)$' \
        || fail "cli34 $arch: the mixed-element tuple row is wrong ($sout)"
      printf '%s\n' "$sout" | grep -q '^\[(1, 2), (3, 4)\]$' \
        || fail "cli34 $arch: the tuple-array row is wrong ($sout)"
      printf '%s\n' "$sout" | grep -q '^(x, (1.5, false), \[9\])$' \
        || fail "cli34 $arch: the nested aggregate row is wrong ($sout)"
      printf '%s\n' "$sout" | grep -q '^(7,)$' \
        || fail "cli34 $arch: the 1-tuple close row is wrong ($sout)"
      printf '%s\n' "$sout" | grep -q '^\[  (1, 2)  \]$' \
        || fail "cli34 $arch: the center-align row is wrong ($sout)"
      printf '%s\n' "$sout" | grep -q '^(1, 2)-\[10, 20, 30\]!$' \
        || fail "cli34 $arch: the format-verb row is wrong ($sout)"
      say "leg 3 ok: native34 $arch runs the aggregate suite (the row arc's fmt cut: tuples/arrays through both lanes)"
    elif [ "$probe" = native40 ]; then
      [ "$rc" = 0 ] || fail "cli40 $arch: expected rc=0, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^(1, two, 3.5)$' \
        || fail "cli40 $arch: the format-verb aggregate row is wrong ($out)"
      say "leg 3 ok: native40 $arch builds the format verb's aggregate hole (the sub-builder walk, unrefused)"
    elif [ "$probe" = native35 ]; then
      [ "$rc" = 0 ] || fail "cli35 $arch: expected rc=0, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^ff FF 377 11111111$' \
        || fail "cli35 $arch: the four-base row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^ffffffff$' \
        || fail "cli35 $arch: the i32 mask row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^000000ff$' \
        || fail "cli35 $arch: the base zfill row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^\[   ff   \]$' \
        || fail "cli35 $arch: the base center row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^101$' \
        || fail "cli35 $arch: the u32 binary row is wrong ($out)"
      say "leg 3 ok: native35 $arch renders the base family through nb_appb (the letter-offset walk, the shared tail)"
    elif [ "$probe" = native33 ]; then
      [ "$rc" = 0 ] || fail "cli33 $arch: expected rc=0, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^\[hi    \]$' \
        || fail "cli33 $arch: the default-left row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^\[    hi\]$' \
        || fail "cli33 $arch: the right row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^\[  hi   \]$' \
        || fail "cli33 $arch: the center row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^\[hello\]$' \
        || fail "cli33 $arch: the clamp row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^\[     \]$' \
        || fail "cli33 $arch: the empty-string row is wrong ($out)"
      say "leg 3 ok: native33 $arch pads string holes through nb_pads (the count rides IR, the fill rides rt)"
    elif [ "$probe" = native31 ]; then
      [ "$rc" = 0 ] || fail "cli31 $arch: expected rc=0, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^true false$' \
        || fail "cli31 $arch: the two-bool row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^\[false\]$' \
        || fail "cli31 $arch: the false row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^true-false-end$' \
        || fail "cli31 $arch: the mixed row is wrong ($out)"
      say "leg 3 ok: native31 $arch renders bool holes through nb_appbool (the branch in asm — the 7b fault closed)"
    elif [ "$probe" = native30 ]; then
      [ "$rc" = 0 ] || fail "cli30 $arch: expected rc=0, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^7$' \
        || fail "cli30 $arch: the true-arm literal is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^-3$' \
        || fail "cli30 $arch: the negative literal is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^sum ok$' \
        || fail "cli30 $arch: the folded args through the further join are wrong ($out)"
      say "leg 3 ok: native30 $arch carries folded Const Br args (the native_fixup materialization)"
    elif [ "$probe" = native23 ]; then
      [ "$rc" = 0 ] || fail "cli23 $arch: expected rc=0, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^65$' \
        || fail "cli23 $arch: the byte value did not print ($out)"
      say "leg 3 ok: native23 $arch prints the byte load (the sub-32 width arms)"
    elif [ "$probe" = native24 ]; then
      [ "$rc" = 44 ] || fail "cli24 $arch: expected rc=44, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^sum 1160$' \
        || fail "cli24 $arch: the byte sum is wrong ($out)"
      say "leg 3 ok: native24 $arch sums string bytes + exits 44 (the byte lane)"
    elif [ "$probe" = native16 ]; then
      [ "$rc" = 43 ] || fail "cli16 $arch: expected rc=43, got '${rc:-none}' ($out)"
      # the two streams ride docker's OWN stdout in two runs
      # (the merged capture interleaves the fds nondeterministi-
      # cally — the native_diff law; the first observed flake:
      # the stderr warning landing mid-chunk inside a stdout
      # print's three-write walk)
      sout=$(cap 55 docker run --rm --platform "$platform" \
          -v "$TMP:/smoke" "$ALPINE" \
          sh -c 'chmod +x /smoke/demo && /smoke/demo 2>/dev/null' 2>/dev/null)
      serr=$(cap 55 docker run --rm --platform "$platform" \
          -v "$TMP:/smoke" "$ALPINE" \
          sh -c 'chmod +x /smoke/demo && /smoke/demo 2>&1 >/dev/null' 2>/dev/null)
      printf '%s\n' "$sout" | grep -q '^\[alpha\] \[\]$' \
        || fail "cli16 $arch: the empty-string line is wrong ($sout)"
      printf '%s\n' "$serr" | grep -q '^warning: the native stderr lane$' \
        || fail "cli16 $arch: the stderr lane is missing ($serr)"
      printf '%s\n' "$serr" | grep -q '^done$' \
        || fail "cli16 $arch: the closing stderr line is missing ($serr)"
      say "leg 3 ok: native16 $arch asserts both streams + exits 43 (stderr + the empty literal)"
    elif [ "$probe" = native11 ]; then
      [ "$rc" = 84 ] || fail "cli11 $arch: expected rc=84, got '${rc:-none}' ($out)"
      say "leg 3 ok: native11 $arch exits 84 (the cast surface)"
    elif [ "$probe" = native12 ]; then
      [ "$rc" = 42 ] || fail "cli12 $arch: expected rc=42, got '${rc:-none}' ($out)"
      say "leg 3 ok: native12 $arch exits 42 (the counted-block kernel)"
    elif [ "$probe" = native13 ]; then
      [ "$rc" = 40 ] || fail "cli13 $arch: expected rc=40, got '${rc:-none}' ($out)"
      say "leg 3 ok: native13 $arch exits 40 (the alloc/store/load round-trip)"
    elif [ "$probe" = native14 ]; then
      [ "$rc" = 43 ] || fail "cli14 $arch: expected rc=43, got '${rc:-none}' ($out)"
      say "leg 3 ok: native14 $arch exits 43 (the walker-of-walkers drop)"
    elif [ "$probe" = native60 ]; then
      [ "$rc" = 42 ] || fail "cli60 $arch: expected rc=42, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^eq ok$' \
        || fail "cli60 $arch: the eq-ok row is missing ($out)"
      say "leg 3 ok: native60 $arch runs the eq engine on both seats (scalars, strings, nested refs, enums, the memo + worklist growth)"
    elif [ "$probe" = native61 ]; then
      [ "$rc" = 101 ] || fail "cli61 $arch: expected rc=101, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^panic: eq cycle$' \
        || fail "cli61 $arch: the cycle panic line is missing ($out)"
      say "leg 3 ok: native61 $arch panics on the eq cycle (the grey re-probe, the wasm lane's line + exit)"
    elif [ "$probe" = native62 ]; then
      [ "$rc" = 42 ] || fail "cli62 $arch: expected rc=42, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^wide ok$' \
        || fail "cli62 $arch: the wide-ok row is missing ($out)"
      say "leg 3 ok: native62 $arch runs the unaligned-wide law (enum payload lanes at tag+4, materialized on every seat)"
    elif [ "$probe" = native63 ]; then
      [ "$rc" = 42 ] || fail "cli63 $arch: expected rc=42, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^f32 seat ok$' \
        || fail "cli63 $arch: the f32-seat row is missing ($out)"
      say "leg 3 ok: native63 $arch runs the f32 memory seat (the S-width fields, the narrowing stores)"
    elif [ "$probe" = native64 ]; then
      [ "$rc" = 42 ] || fail "cli64 $arch: expected rc=42, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^boundary ok$' \
        || fail "cli64 $arch: the boundary-ok row is missing ($out)"
      say "leg 3 ok: native64 $arch runs the eq boundary laws (the strict bound, the inclusive count, the re-base store)"
    elif [ "$probe" = native65 ]; then
      [ "$rc" = 42 ] || fail "cli65 $arch: expected rc=42, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^hash ok$' \
        || fail "cli65 $arch: the hash-ok row is missing ($out)"
      say "leg 3 ok: native65 $arch runs the hash engine (struct keys over every slot kind, the memo doubling, the DAG cache)"
    elif [ "$probe" = native66 ]; then
      [ "$rc" = 101 ] || fail "cli66 $arch: expected rc=101, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^panic: hash cycle$' \
        || fail "cli66 $arch: the cycle panic line is missing ($out)"
      say "leg 3 ok: native66 $arch panics on the hash cycle (the grey re-probe, the wasm lane's line + exit)"
    elif [ "$probe" = native68 ]; then
      [ "$rc" = 42 ] || fail "cli68 $arch: expected rc=42, got '${rc:-none}' ($out)"
      say "leg 3 ok: native68 $arch runs the static cells (every lane through the gload/gstore family, exit 42)"
    elif [ "$probe" = native69 ]; then
      [ "$rc" = 42 ] || fail "cli69 $arch: expected rc=42, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^label=eightchr brand=eightchr-x$' \
        || fail "cli69 $arch: the pair-cell row is missing ($out)"
      say "leg 3 ok: native69 $arch runs the string statics (the pair cell's read/store lanes, the param-store shape, exit 42)"
    elif [ "$probe" = native70 ]; then
      [ "$rc" = 42 ] || fail "cli70 $arch: expected rc=42, got '${rc:-none}' ($out)"
      say "leg 3 ok: native70 $arch runs the static edge lanes (u64's width, u8 bytes, the loop's cell hits)"
    elif [ "$probe" = native72 ]; then
      [ "$rc" = 42 ] || fail "cli72 $arch: expected rc=42, got '${rc:-none}' ($out)"
      say "leg 3 ok: native72 $arch runs the boundary pool law (the empty string of a zero-byte pool, exit 42)"
    elif [ "$probe" = native73 ]; then
      [ "$rc" = 42 ] || fail "cli73 $arch: expected rc=42, got '${rc:-none}' ($out)"
      say "leg 3 ok: native73 $arch runs the weak family (views, the weak param, the copy, the masked death, exit 42)"
    elif [ "$probe" = native74 ]; then
      [ "$rc" = 42 ] || fail "cli74 $arch: expected rc=42, got '${rc:-none}' ($out)"
      # the drop ORDER is the walker's semantics: the cells
      # release in order (the wasm lane's own reference bytes)
      printf 'd3\nd2\nd1\nd7\nok74\nd10\nd11\n' > "$TMP/n74.$arch.exp"
      printf '%s\n' "$out" | grep -v '^rc=' > "$TMP/n74.$arch.out"
      cmp -s "$TMP/n74.$arch.exp" "$TMP/n74.$arch.out" \
        || fail "cli74 $arch: the walker's drop order diverges from the wasm lane's ($(cat "$TMP/n74.$arch.out" | tr '\n' ' '))"
      say "leg 3 ok: native74 $arch runs the managed slice-element walkers (the lit walk, the fn-edge, fill+range retain, the empty stamp — drops in wasm's order, exit 42)"
    elif [ "$probe" = native75 ]; then
      [ "$rc" = 42 ] || fail "cli75 $arch: expected rc=42, got '${rc:-none}' ($out)"
      # THE PAIR-CELL ELEMENT SURFACE: the whole stdout is
      # byte-pinned against boot's reference (the two-full-reads
      # signature, the retained-pointer law over chained reads,
      # the fill's fresh row, the variadic pack, the nested
      # [][]i32 class)
      printf 'abc|de\nabc\nabc\nde\nxy xy xy\nxy xy\none TWO three\n[head] (tail)\n1 3 4 5\n2 1 3\nok75\n' > "$TMP/n75.$arch.exp"
      printf '%s\n' "$out" | grep -v '^rc=' > "$TMP/n75.$arch.out"
      cmp -s "$TMP/n75.$arch.exp" "$TMP/n75.$arch.out" \
        || fail "cli75 $arch: the pair-cell surface's stdout diverges from boot's reference ($(cat "$TMP/n75.$arch.out" | tr '\n' ' '))"
      say "leg 3 ok: native75 $arch runs the pair-cell element surface ([]string + [][]i32: reads, fills, clones, stores, packs — boot's bytes, exit 42)"
    elif [ "$probe" = native76 ]; then
      [ "$rc" = 42 ] || fail "cli76 $arch: expected rc=42, got '${rc:-none}' ($out)"
      # THE FLOAT<->INT CAST FAMILY: the whole stdout is
      # byte-pinned against boot's reference (the signed-saturation
      # law — trunc_sat S form regardless of the target's sign;
      # arm64 rides FCVTZS alone, amd64 the cvtt+fixup)
      printf '1 -1\n2147483647 2147483647 2147483647 -2147483648\n0 0\n9223372036854775807 -9223372036854775808\n2147483647 9223372036854775807\n2 2147483647 -2147483648 9223372036854775807\npre\n5\n65\n9\n-7.0 4000000000.0 18446744073709552000.0\n2.0\nok76\n' > "$TMP/n76.$arch.exp"
      printf '%s\n' "$out" | grep -v '^rc=' > "$TMP/n76.$arch.out"
      cmp -s "$TMP/n76.$arch.exp" "$TMP/n76.$arch.out" \
        || fail "cli76 $arch: the cast family's stdout diverges from boot's reference ($(cat "$TMP/n76.$arch.out" | tr '\n' ' '))"
      say "leg 3 ok: native76 $arch runs the float<->int cast family (trunc_sat S + int converts, all edges — boot's bytes, exit 42)"
    elif [ "$probe" = native77 ]; then
      [ "$rc" = 42 ] || fail "cli77 $arch: expected rc=42, got '${rc:-none}' ($out)"
      # THE INT->F32 NATIVE SEAT: the whole stdout byte-pinned
      # against boot's reference (cvtsi2ss + the halving fixup
      # with addss on amd64; the SCVTF/UCVTF S-forms on arm64;
      # the float->int edge tail — -0.0, f32 NaN, denormal)
      printf -- '-7.0 4000000000.0 -9.0 7.0\n9007199254740992.0 16777216.0 16777215.0\n-9223372036854775800.0 18446744073709552000.0\n3.5 0.0\npre\n12345678848.0\n45.0\n0 0 0\n-7.0 -7.0\nok77\n' > "$TMP/n77.$arch.exp"
      printf '%s\n' "$out" | grep -v '^rc=' > "$TMP/n77.$arch.out"
      cmp -s "$TMP/n77.$arch.exp" "$TMP/n77.$arch.out" \
        || fail "cli77 $arch: the int->f32 seat's stdout diverges from boot's reference ($(cat "$TMP/n77.$arch.out" | tr '\n' ' '))"
      say "leg 3 ok: native77 $arch runs the int->f32 seat (all four converts + the edges — boot's bytes, exit 42)"
    elif [ "$probe" = native78 ]; then
      [ "$rc" = 42 ] || fail "cli78 $arch: expected rc=42, got '${rc:-none}' ($out)"
      # THE FLOAT-SLOT EQ E2E: numeric slot equality on both
      # float widths (+0.0 == -0.0), NaN != NaN even against the
      # same-valued struct, the enum lane's f64 payload — the
      # seats agree with the wasm road's law
      printf '%s\n' "$out" | grep -q '^eqf ok$' \
        || fail "cli78 $arch: the float-eq row is missing ($out)"
      say "leg 3 ok: native78 $arch runs the float-slot eq family (numeric slots, NaN, the f64 payload — exit 42)"
    elif [ "$probe" = native79 ]; then
      [ "$rc" = 42 ] || fail "cli79 $arch: expected rc=42, got '${rc:-none}' ($out)"
      # THE ENUM-TAG AS E2E: `e as i32` (the tag slot read) — the
      # ring leg-2 unblocker; every variant through fn boundaries,
      # the payload rows parked, the walk loop, the match seat
      printf '%s\n' "$out" | grep -q '^etag ok$' \
        || fail "cli79 $arch: the enum-tag row is missing ($out)"
      say "leg 3 ok: native79 $arch runs the enum-tag as family (tag-only + payload rows, the match seat — exit 42)"
    elif [ "$probe" = native80 ]; then
      [ "$rc" = 42 ] || fail "cli80 $arch: expected rc=42, got '${rc:-none}' ($out)"
      # THE SUB-32 TRUNCATION E2E: `x as u8/i8/u16/i16` — the
      # ring leg-2's 10-19 blocker; every width's wrap boundary
      # through fn boundaries (the byte-writer files' own shape),
      # the signed widen, the i64 source lane
      printf '%s\n' "$out" | grep -q '^44 -1 4464 25536$' \
        || fail "cli80 $arch: the wrap-boundary row is wrong ($out)"
      say "leg 3 ok: native80 $arch runs the sub-32 truncation family (u8/i8/u16/i16 wrap + widen — exit 42)"
    elif [ "$probe" = native82 ]; then
      [ "$rc" = 42 ] || fail "cli82 $arch: expected rc=42, got '${rc:-none}' ($out)"
      # THE SCALAR-TOP MATCH E2E: bool/int/float/u32 tops +
      # or-alternatives — the lower compares the scrutinee's own
      # register (the ring leg-2's 10-20 blocker; the old
      # slot_get-over-a-scalar refused on the native row surface)
      printf '%s\n' "$out" | grep -q '^scalar-top ok$' \
        || fail "cli82 $arch: the scalar-top row is wrong ($out)"
      say "leg 3 ok: native82 $arch runs the scalar-top match family (bool/int/float/or rows, value-checked — exit 42)"
    elif [ "$probe" = native83 ]; then
      [ "$rc" = 42 ] || fail "cli83 $arch: expected rc=42, got '${rc:-none}' ($out)"
      # THE ROW-CONTEXT LITERAL PATTERN E2E (session 72's staged
      # probe, unstaged by the lane-0 form law): bool/float/int
      # payload literals at every lane width — the NEGATIVE
      # sub-32/int payloads were the named defect (the parked
      # slot's upper word lost the sign on both isels; positive
      # values passed always, so no prior E2E had caught it)
      printf '%s\n' "$out" | grep -q '^row-lit ok$' \
        || fail "cli83 $arch: the row-lit row is wrong ($out)"
      say "leg 3 ok: native83 $arch runs the row-context literal family (bool/float/int payload literals, negative sub-32 rows — value-checked, exit 42)"
    elif [ "$probe" = native86 ]; then
      [ "$rc" = 42 ] || fail "cli86 $arch: expected rc=42, got '${rc:-none}' ($out)"
      # THE LANE-0 FORM LAW E2E (N1.x's settlement): negative i32
      # arithmetic, the wrap boundaries, the shift-count mask,
      # big/negative i64 products, the i64->i32 cast wrap, the
      # enum payload parks, the unsigned compare — all through
      # runtime-opaque operands
      printf '%s\n' "$out" | grep -q '^form-law ok$' \
        || fail "cli86 $arch: the form-law row is wrong ($out)"
      say "leg 3 ok: native86 $arch runs the lane-0 form law family (negatives, wraps, casts, payload parks — value-checked, exit 42)"
    elif [ "$probe" = native87 ]; then
      [ "$rc" = 42 ] || fail "cli87 $arch: expected rc=42, got '${rc:-none}' ($out)"
      # THE LITERAL-FIELD STORE E2E (session 76's ByteBuf
      # segfault find, amd64-only): a struct ctor's field store
      # over a spilled base with a literal value clobbered the
      # base's r10 seat with the value's movabs bridge —
      # with_capacity's n: usize = 0 wrote through NULL+0x18
      # before any output (the staged-local shape always ran
      # clean; the arm64 twin's x10/x17 law never had the class)
      printf '%s\n' "$out" | grep -q '^litstore ok$' \
        || fail "cli87 $arch: the litstore row is wrong ($out)"
      say "leg 3 ok: native87 $arch runs the literal-field store family (inline makes + literal fields, both orders, the f64 twin — value-checked, exit 42)"
    elif [ "$probe" = native88 ]; then
      [ "$rc" = 42 ] || fail "cli88 $arch: expected rc=42, got '${rc:-none}' ($out)"
      # THE NATIVE FACTS E2E (9c-2, D6): the target's own triple —
      # the EXPECTATION is the seat (the values are compile-time
      # constants the driver folds; a wrong fold prints wrong
      # values here)
      case "$arch" in
        amd64) want='^isa=0 os=0 page=4096$' ;;
        arm64) want='^isa=1 os=0 page=4096$' ;;
      esac
      printf '%s\n' "$out" | grep -q "$want" \
        || fail "cli88 $arch: the facts row is wrong (wanted $want, got $out)"
      say "leg 3 ok: native88 $arch prints the target's own facts triple (isa/os/page_size — the driver's fold, value-checked, exit 42)"
    elif [ "$probe" = native90 ]; then
      [ "$rc" = 42 ] || fail "cli90 $arch: expected rc=42, got '${rc:-none}' ($out)"
      # THE STD.NATIVE E2E (9c-3): the safe wrapper consumed as a
      # MODULE — the same per-seat triple as native88 through the
      # facade (the wrapper adds the seat, not indirection)
      case "$arch" in
        amd64) want='^isa=0 os=0 page=4096$' ;;
        arm64) want='^isa=1 os=0 page=4096$' ;;
      esac
      printf '%s\n' "$out" | grep -q "$want" \
        || fail "cli90 $arch: the std.native row is wrong (wanted $want, got $out)"
      say "leg 3 ok: native90 $arch prints the seat's triple through the std.native module (isa/os/page_size — value-checked, exit 42)"
    elif [ "$probe" = native84 ]; then
      [ "$rc" = 42 ] || fail "cli84 $arch: expected rc=42, got '${rc:-none}' ($out)"
      # THE STRING-LITERAL PATTERN E2E (W.0.2.5a on the native
      # roads): byte equality through k.strequal's seat — the
      # tops, the or-alternatives, the empty string, the computed
      # scrutinee, and the row contexts (tuple element, payload)
      printf '%s\n' "$out" | grep -q '^strpat ok$' \
        || fail "cli84 $arch: the strpat row is wrong ($out)"
      say "leg 3 ok: native84 $arch runs the string-literal pattern family (byte equality, row contexts, value-checked — exit 42)"
    elif [ "$probe" = native85 ]; then
      [ "$rc" = 42 ] || fail "cli85 $arch: expected rc=42, got '${rc:-none}' ($out)"
      # THE STRUCT-PATTERN E2E (W.0.2.5b on the native roads):
      # fields test at their byte offsets in the referenced
      # object (the borrow law — loads only, no retains), the
      # string-field literal composing k.strequal inside the arm
      printf '%s\n' "$out" | grep -q '^structpat ok$' \
        || fail "cli85 $arch: the structpat row is wrong ($out)"
      say "leg 3 ok: native85 $arch runs the struct-pattern family (byte-offset field tests, nested + generic + string/f64 fields, value-checked — exit 42)"
    elif [ "$probe" = native71 ]; then
      [ "$rc" = 42 ] || fail "cli71 $arch: expected rc=42, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^shared-ZQ71$' \
        || fail "cli71 $arch: the shared-string row is missing ($out)"
      printf '%s\n' "$out" | grep -q '^printonly-AA71$' \
        || fail "cli71 $arch: the print-only row is missing ($out)"
      say "leg 3 ok: native71 $arch runs the one-pool fixture (the shared print/literal string, exit 42)"
    elif [ "$probe" = native92 ]; then
      # ring81's find: the no-break loop's dead exit tail (the
      # Unreachable term's first exec seat — vfs_file_ancestor's
      # own shape; the trap bytes ride the tail nobody enters)
      [ "$rc" = 42 ] || fail "cli92 $arch: expected rc=42, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^a=98 b=35 c=84 d=-7$' \
        || fail "cli92 $arch: the no-break loop's values are wrong ($out)"
      say "leg 3 ok: native92 $arch runs the no-break loop family (returns from the body, the dead tail traps — exit 42)"
    else
      [ "$rc" = 101 ] || fail "cli9 $arch: expected rc=101, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^panic: division by zero$' \
        || fail "cli9 $arch: the panic line is missing ($out)"
      say "leg 3 ok: $probe $arch panics identically (rc=101 + the line)"
    fi
   done
  done
  # THE SLOT-REUSE COLORING E2E (the ring leg-2's root fix under
  # execution): native81 is the one probe too heavy for the
  # shared loop's 120s cap — a 600-row format chain builds in
  # ~362s interpreted (the call-park args hoist cut it from
  # budget-exhaustion; the remaining O(calls*vregs) live-across
  # scan is the N1.x named debt), so it rides its own leg with an
  # honest cap. 600 sequential string rows, each parked at its
  # compare and reused by the next — a premature reuse corrupts a
  # reload and trips the value checks (exit N / missing row)
  for arch in amd64 arm64; do
    cp tests/ir/native81.rho "$TMP/park81_$arch.rho"
    cap 500 ./build/rho-self build "$TMP/park81_$arch.rho" --target=native-$arch \
        >"$TMP/park81_$arch.log" 2>&1 \
        || fail "rho-self park81 build $arch: $(tail -1 "$TMP/park81_$arch.log")"
    [ -s "$TMP/park81_$arch.$arch" ] || fail "no park81 $arch artifact"
    case "$arch" in amd64) platform=linux/amd64 ;; arm64) platform=linux/arm64 ;; esac
    cp "$TMP/park81_$arch.$arch" "$TMP/demo"
    out=$(cap 55 docker run --rm --platform "$platform" \
          -v "$TMP:/smoke" "$ALPINE" \
          sh -c 'chmod +x /smoke/demo && /smoke/demo; echo rc=$?' 2>&1)
    rc=$(printf '%s\n' "$out" | sed -n 's/^rc=//p')
    [ "$rc" = 42 ] || fail "park81 $arch: expected rc=42, got '${rc:-none}' ($out)"
    printf '%s\n' "$out" | grep -q '^park81 ok$' \
        || fail "park81 $arch: the park row is wrong ($out)"
    say "leg 3 ok: native81 $arch runs the slot-reuse park chain (600 reused seats, value-checked — exit 42)"
  done
  # N1.1h cut 2: native65/66 ride the shared probe loop above
  # (both arches exec — the eq cut-2 guard pattern)
  # N1.1i cut 2: native69 (the string statics E2E) rides the
  # shared probe loop above — the pair cell's refusal gate retired
  # the nested-enum refusal: the flattened-phase law's named gate
  cp tests/ir/native67.rho "$TMP/cli_n67.rho"
  n67=$(cap 120 ./build/rho-self build "$TMP/cli_n67.rho" --target=native-amd64 2>&1)
  n67rc=$?
  if [ "$n67rc" = 0 ]; then
    fail "native67 amd64: expected the nested-enum refusal, got a build"
  fi
  printf '%s\n' "$n67" | grep -q "a nested enum payload inside a hash plan" \
      || fail "native67 amd64: the refusal name is wrong ($n67)"
  say "leg 3 ok: native67 refuses the nested enum payload by name (the flattened-phase gate)"
else
  say "native_smoke: SKIP leg 3 (build/rho-self not built; make build/rho-self)"
fi
# ---- leg 4: the darwin lane — rho -> native-mac-arm64, exec'd on the host (N1.1b)
if [ -x ./build/rho-self ]; then
  if [ "$(uname -s)" = "Darwin" ] && [ "$(uname -m)" = "arm64" ]; then
    cp tests/ir/native48.rho "$TMP/mac48.rho"
    cap 120 ./build/rho-self build "$TMP/mac48.rho" --target=native-mac-arm64 \
        >"$TMP/mac48.log" 2>&1 \
        || fail "rho-self native-mac build: $(tail -1 "$TMP/mac48.log")"
    [ -s "$TMP/mac48.mac-arm64" ] || fail "no mac-arm64 artifact through the CLI"
    chmod +x "$TMP/mac48.mac-arm64"
    mrc=$(cap 20 "$TMP/mac48.mac-arm64"; echo $?)
    [ "$mrc" = 42 ] || fail "mac48 exec: expected rc=42, got '$mrc'"
    say "leg 4 ok: the first rho program compiled for native-mac-arm64 execs on this host (exit 42)"
    # D2b cut 1: the C lane — extern "C" imports (libSystem's
    # getpid/abs) through the dyld stub/GOT/bind machinery; the
    # image stays ad-hoc signed (an unsigned or mis-bound image
    # dies SIGKILL/SIGTRAP — the exit + stdout pair is the proof)
    cp tests/ir/native115.rho "$TMP/mac115.rho"
    cap 120 ./build/rho-self build "$TMP/mac115.rho" --target=native-mac-arm64 \
        >"$TMP/mac115.log" 2>&1 \
        || fail "rho-self native-mac C-lane build: $(tail -1 "$TMP/mac115.log")"
    [ -s "$TMP/mac115.mac-arm64" ] || fail "no C-lane artifact"
    chmod +x "$TMP/mac115.mac-arm64"
    cout=$(cap 20 "$TMP/mac115.mac-arm64" 2>/dev/null)
    crc=$(cap 20 "$TMP/mac115.mac-arm64" >/dev/null 2>&1; echo $?)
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
    cap 120 ./build/rho-self build "$TMP/mac116.rho" --target=native-mac-arm64 \
        --dylib="$TMP/librho_helper.dylib" >"$TMP/mac116.log" 2>&1 \
        || fail "rho-self native-mac C-helper build: $(tail -1 "$TMP/mac116.log")"
    [ -s "$TMP/mac116.mac-arm64" ] || fail "no C-helper artifact"
    chmod +x "$TMP/mac116.mac-arm64"
    hout=$(cap 20 "$TMP/mac116.mac-arm64" 2>/dev/null)
    hrc=$(cap 20 "$TMP/mac116.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$hrc" = 0 ] || fail "mac116 exec: expected rc=0, got '$hrc'"
    printf '%s\n' "$hout" | grep -q '^helper ok$' \
        || fail "mac116 stdout: ($hout)"
    say "leg 4 ok: the C-compiled helper dylib binds (add/scale through the export trie)"
    # D2c cut 1: the DYLIB ARTIFACT — rho fns compiled into a
    # .dylib as C symbols (the export trie, LC_ID_DYLIB, the
    # partitioned table); a clang-compiled consumer dlopens the
    # artifact and calls both exports across the C ABI
    cp tests/ir/native117.rho "$TMP/mac117.rho"
    cap 120 ./build/rho-self build "$TMP/mac117.rho" --target=native-mac-dylib \
        --export=rho_add --export=rho_scale >"$TMP/mac117.log" 2>&1 \
        || fail "rho-self native-mac-dylib build: $(tail -1 "$TMP/mac117.log")"
    [ -s "$TMP/mac117.dylib" ] || fail "no dylib artifact"
    clang -arch arm64 -o "$TMP/mac117_consumer" tests/ir/native117_consumer.c \
        || fail "the dylib consumer compile"
    cout7=$(cap 20 "$TMP/mac117_consumer" "$TMP/mac117.dylib" 2>/dev/null)
    crc7=$(cap 20 "$TMP/mac117_consumer" "$TMP/mac117.dylib" >/dev/null 2>&1; echo $?)
    [ "$crc7" = 0 ] || fail "mac117 consumer: expected rc=0, got '$crc7'"
    printf '%s\n' "$cout7" | grep -q '^dylib ok$' \
        || fail "mac117 consumer stdout: ($cout7)"
    say "leg 4 ok: the rho-compiled dylib dlopens and answers (add/scale through the export trie)"
    # the artifact's refusals, by name: no --export rows (a user
    # error, rc 2) and an unknown export. CUT 4 RETIRED the third
    # boundary (the extern-carrying module): imports ride beside
    # the exports now — the mac119 leg below is that row's
    # positive witness
    drc=$(cap 60 ./build/rho-self build "$TMP/mac117.rho" --target=native-mac-dylib >/dev/null 2>&1; echo $?)
    [ "$drc" = 2 ] || fail "mac117 no-export: expected rc=2, got '$drc'"
    dmsg=$(cap 60 ./build/rho-self build "$TMP/mac117.rho" --target=native-mac-dylib 2>&1)
    printf '%s\n' "$dmsg" | grep -q "needs --export" \
        || fail "mac117 no-export refusal name: ($dmsg)"
    erc=$(cap 60 ./build/rho-self build "$TMP/mac117.rho" --target=native-mac-dylib --export=missing >/dev/null 2>&1; echo $?)
    [ "$erc" = 1 ] || fail "mac117 unknown export: expected rc=1, got '$erc'"
    emsg=$(cap 60 ./build/rho-self build "$TMP/mac117.rho" --target=native-mac-dylib --export=missing 2>&1)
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
    cap 120 ./build/rho-self build "$TMP/mac118.rho" --target=native-mac-dylib \
        --export=rho_heap_sum --export=rho_fmt_len --export=rho_lit_len \
        >"$TMP/mac118.log" 2>&1 \
        || fail "rho-self native-mac-dylib runtime build: $(tail -1 "$TMP/mac118.log")"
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
    brc=$(cap 60 ./build/rho-self build "$TMP/mac118bad.rho" --target=native-mac-dylib --export=rho_bad >/dev/null 2>&1; echo $?)
    [ "$brc" = 1 ] || fail "mac118 non-scalar export: expected rc=1, got '$brc'"
    bmsg=$(cap 60 ./build/rho-self build "$TMP/mac118bad.rho" --target=native-mac-dylib --export=rho_bad 2>&1)
    printf '%s\n' "$bmsg" | grep -q "leaves the scalar C seat" \
        || fail "mac118 non-scalar refusal name: ($bmsg)"
    [ -e "$TMP/mac118bad.h" ] && fail "mac118 non-scalar left an orphan header"
    # the return side of the same family (the managed-return
    # export refuses by name too — both c_ty arms pinned)
    printf 'pub fn rho_badret(x: i64) -> string {\n  return "ok";\n}\nfn main() -> i32 { return 0; }\n' > "$TMP/mac118bad2.rho"
    r2rc=$(cap 60 ./build/rho-self build "$TMP/mac118bad2.rho" --target=native-mac-dylib --export=rho_badret >/dev/null 2>&1; echo $?)
    [ "$r2rc" = 1 ] || fail "mac118 managed-return export: expected rc=1, got '$r2rc'"
    r2msg=$(cap 60 ./build/rho-self build "$TMP/mac118bad2.rho" --target=native-mac-dylib --export=rho_badret 2>&1)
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
    cap 120 ./build/rho-self build "$TMP/mac119.rho" --target=native-mac-dylib \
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
    # N1.1c: the printer lane — whole-string printf/eprintf over the
    # PC-relative pool (the ADR in mac.print makes the pointer)
    cp tests/ir/native49.rho "$TMP/mac49.rho"
    cap 120 ./build/rho-self build "$TMP/mac49.rho" --target=native-mac-arm64 \
        >"$TMP/mac49.log" 2>&1 \
        || fail "rho-self native-mac printer build: $(tail -1 "$TMP/mac49.log")"
    [ -s "$TMP/mac49.mac-arm64" ] || fail "no printer artifact"
    chmod +x "$TMP/mac49.mac-arm64"
    pout=$(cap 20 "$TMP/mac49.mac-arm64" 2>/dev/null)
    prc=$(cap 20 "$TMP/mac49.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$prc" = 7 ] || fail "mac49 exec: expected rc=7, got '$prc'"
    printf '%s\n' "$pout" | grep -q '^Hello from rho on arm64-mac!$' \
        || fail "mac49 stdout: ($pout)"
    printf '%s\n' "$pout" | grep -q '^second line$' \
        || fail "mac49 stdout second row: ($pout)"
    say "leg 4 ok: printf/eprintf run on the mac host (the PC-relative pool)"
    # N1.1d: the counted-block kernel — make([]u8)+fill+index+drop
    # through the 4GiB-aligned window (the I32-lane law's lane-0
    # widening rides the isel), exec'd on the host
    cp tests/ir/native51.rho "$TMP/mac51.rho"
    cap 120 ./build/rho-self build "$TMP/mac51.rho" --target=native-mac-arm64 \
        >"$TMP/mac51.log" 2>&1 \
        || fail "rho-self native-mac kernel build: $(tail -1 "$TMP/mac51.log")"
    [ -s "$TMP/mac51.mac-arm64" ] || fail "no kernel artifact"
    chmod +x "$TMP/mac51.mac-arm64"
    krc=$(cap 20 "$TMP/mac51.mac-arm64"; echo $?)
    [ "$krc" = 42 ] || fail "mac51 exec: expected rc=42, got '$krc'"
    say "leg 4 ok: the counted-block kernel execs on the mac host (the aligned window, exit 42)"
    # N1.1e: the concat family + the pool-in-window law — greet's
    # concat over a literal prints through nprint_str, exec'd green
    cp tests/ir/native52.rho "$TMP/mac52.rho"
    cap 120 ./build/rho-self build "$TMP/mac52.rho" --target=native-mac-arm64 \
        >"$TMP/mac52.log" 2>&1 \
        || fail "rho-self native-mac concat build: $(tail -1 "$TMP/mac52.log")"
    chmod +x "$TMP/mac52.mac-arm64"
    cout=$(cap 20 "$TMP/mac52.mac-arm64" 2>/dev/null)
    crc=$(cap 20 "$TMP/mac52.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$crc" = 42 ] || fail "mac52 exec: expected rc=42, got '$crc'"
    printf '%s\n' "$cout" | grep -q '^abc!$' \
        || fail "mac52 stdout: ($cout)"
    say "leg 4 ok: the concat family + the pool-in-window law exec on the mac host (abc!, exit 42)"
    # N1.1e: the simple fmt surface — the original N1.1b refusal
    # pin now RUNS (strings, lens, bools, escapes, ints — rc 42)
    cp tests/ir/native15.rho "$TMP/mac15.rho"
    cap 120 ./build/rho-self build "$TMP/mac15.rho" --target=native-mac-arm64 \
        >"$TMP/mac15.log" 2>&1 \
        || fail "rho-self native-mac fmt build: $(tail -1 "$TMP/mac15.log")"
    chmod +x "$TMP/mac15.mac-arm64"
    fout=$(cap 20 "$TMP/mac15.mac-arm64" 2>/dev/null)
    frc=$(cap 20 "$TMP/mac15.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$frc" = 42 ] || fail "mac15 exec: expected rc=42, got '$frc'"
    printf '%s\n' "$fout" | grep -q '^str: Hello, native world!$' \
        || fail "mac15 stdout str row: ($fout)"
    printf '%s\n' "$fout" | grep -q '^int: 0 -42 20$' \
        || fail "mac15 stdout int row: ($fout)"
    say "leg 4 ok: the simple fmt surface runs on the mac host (string/int/bool holes, exit 42)"
    # the holed printf pin (native50) un-refused too — runs green
    cp tests/ir/native50.rho "$TMP/mac50b.rho"
    cap 120 ./build/rho-self build "$TMP/mac50b.rho" --target=native-mac-arm64 \
        >"$TMP/mac50b.log" 2>&1 \
        || fail "rho-self native-mac holed build: $(tail -1 "$TMP/mac50b.log")"
    chmod +x "$TMP/mac50b.mac-arm64"
    hout=$(cap 20 "$TMP/mac50b.mac-arm64" 2>/dev/null)
    hrc=$(cap 20 "$TMP/mac50b.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$hrc" = 0 ] || fail "mac50b exec: expected rc=0, got '$hrc'"
    printf '%s\n' "$hout" | grep -q '^n=42$' \
        || fail "mac50b stdout: ($hout)"
    say "leg 4 ok: the holed printf runs (the last printer wall fell, exit 0)"
    # N1.d1 (PANIC BACKTRACE): the unified print form — a deep
    # call chain with panic() at the bottom prints the header +
    # the fp-chain walk resolved through the runtime symtab
    # (name+offset per frame), exits 101 (spec §7), and the text
    # is byte-identical across runs (the determinism law)
    cp tests/ir/panicbt.rho "$TMP/pbt.rho"
    cap 120 ./build/rho-self build "$TMP/pbt.rho" --target=native-mac-arm64 \
        >"$TMP/pbt.log" 2>&1 \
        || fail "rho-self native-mac panicbt build: $(tail -1 "$TMP/pbt.log")"
    [ -s "$TMP/pbt.mac-arm64" ] || fail "no panicbt artifact"
    chmod +x "$TMP/pbt.mac-arm64"
    pbout1=$(cap 20 "$TMP/pbt.mac-arm64" 2>&1; true)
    pbrc1=$(cap 20 "$TMP/pbt.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$pbrc1" = 101 ] || fail "panicbt exec: expected rc=101, got '$pbrc1'"
    printf '%s\n' "$pbout1" | head -1 | grep -q '^panic: boom at the bottom$' \
        || fail "panicbt header: ($pbout1)"
    printf '%s\n' "$pbout1" | sed -n 2p | grep -q '^backtrace:$' \
        || fail "panicbt backtrace header: ($pbout1)"
    frames=$(printf '%s\n' "$pbout1" | grep -c '+0x')
    [ "$frames" -ge 8 ] || fail "panicbt resolved frames: expected >=8, got '$frames'"
    printf '%s\n' "$pbout1" | grep -q 'rho\.l11+' \
        || fail "panicbt innermost frame (l11): ($pbout1)"

    # THE ELF TWINS' LIVE SEAT — docker IS the linux box (the
    # "pending linux box" register closes for the backtrace row):
    # both ELF roads exec the SAME oracle (rc 101, the panic
    # header, the backtrace walk, >=8 resolved frames, l11
    # innermost) under alpine; docker missing = SKIP (the law)
    if command -v docker >/dev/null 2>&1 \
       && docker image inspect docker.m.daocloud.io/library/alpine:3.20 >/dev/null 2>&1; then
        for elfisa in amd64 arm64; do
            cap 120 ./build/rho-self build "$TMP/pbt.rho" --target=native-$elfisa \
                >"$TMP/pbt-$elfisa.log" 2>&1 \
                || fail "rho-self native-$elfisa panicbt build: $(tail -1 "$TMP/pbt-$elfisa.log")"
            [ -s "$TMP/pbt.$elfisa" ] || fail "no panicbt artifact ($elfisa)"
            chmod +x "$TMP/pbt.$elfisa"
            eout=$(cap 55 docker run --rm --platform linux/$elfisa \
                   -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                   /smoke/pbt.$elfisa 2>&1; true)
            erc=$(cap 55 docker run --rm --platform linux/$elfisa \
                  -v "$TMP:/smoke" docker.m.daocloud.io/library/alpine:3.20 \
                  sh -c '/smoke/pbt.'$elfisa' >/dev/null 2>&1; echo $?')
            [ "$erc" = "101" ] || fail "panicbt ELF exec ($elfisa): expected rc=101, got '$erc'"
            printf '%s\n' "$eout" | head -1 | grep -q '^panic: boom at the bottom$' \
                || fail "panicbt ELF header ($elfisa): ($eout)"
            printf '%s\n' "$eout" | sed -n 2p | grep -q '^backtrace:$' \
                || fail "panicbt ELF backtrace header ($elfisa): ($eout)"
            eframes=$(printf '%s\n' "$eout" | grep -c '+0x')
            [ "$eframes" -ge 8 ] || fail "panicbt ELF frames ($elfisa): expected >=8, got '$eframes'"
            printf '%s\n' "$eout" | grep -q 'rho\.l11+' \
                || fail "panicbt ELF innermost ($elfisa): ($eout)"
        done
        say "leg 4 ok: the panic backtrace execs on BOTH ELF roads under docker (rc 101, the walk, l11 innermost)"
    else
        say "leg 4: (docker away — the ELF backtrace rows SKIP)"
    fi
    # N1.d2's DWARF TWIN — the gdb seat under docker (the 139h
    # register's follow-up, settled by the subprogram law): the
    # debug-lines fixture minted on the ELF road with the knob
    # carries the three .debug_* sections with a subprogram DIE
    # per fn (gdb links a CU's line rows only through the CU's
    # child DIEs — a children-less CU names the file but gdb
    # never seats its rows), and gdb breaks BY NAME with the
    # backtrace frames carrying SOURCE LINES. Docker or the gdb
    # image missing = SKIP (the law). THE BY-LINE SPEC ROW: gdb
    # 14 refuses file:line specs against the relative-path CU
    # (lldb matches by basename — the mac lane's dbg_lldb seat
    # pins that form); registered as the twin's own tail — a
    # comp_dir seat would break the payload's byte determinism
    if command -v docker >/dev/null 2>&1 \
       && docker image inspect alpine-gdb:x >/dev/null 2>&1; then
        cap 120 ./build/rho-self build tests/ir/dbgseat.rho \
            --target=native-arm64 --debug >"$TMP/dbgw.log" 2>&1 \
            || fail "rho-self native-arm64 dbg build: $(tail -1 "$TMP/dbgw.log")"
        [ -s tests/ir/dbgseat.arm64 ] || fail "no dbg artifact"
        gdbout=$(cap 55 docker run --rm \
            -v "$ROOT/tests/ir:/w/tests/ir:ro" \
            -v "$ROOT/tests/ir/dbgseat.arm64:/w/dbgseat.arm64" \
            -w /w alpine-gdb:x /bin/sh -c \
            "chmod +x ./dbgseat.arm64 && gdb -batch \
             -ex 'file -readnow ./dbgseat.arm64' \
             -ex 'break tests/ir/dbgseat.rho.work' -ex run -ex bt \
             ./dbgseat.arm64 2>&1")
        printf '%s\n' "$gdbout" | grep -q 'Breakpoint 1 at' \
            || fail "gdb never seated the by-name breakpoint: ($gdbout)"
        printf '%s\n' "$gdbout" | grep -q 'Breakpoint 1\.\{0,1\}[0-9]*, .*in tests/ir/dbgseat.rho.work' \
            || fail "gdb never hit the breakpoint: ($gdbout)"
        printf '%s\n' "$gdbout" | grep -q 'main .*at tests/ir/dbgseat.rho:1[01]' \
            || fail "gdb frames never carried the source line: ($gdbout)"
        # the amd64 twin's seat (the Rosetta container's ptrace quirk
        # refuses inferior runs — 139h's own note): the breakpoint
        # SEATS and an address resolves to its line, no run needed
        cap 120 ./build/rho-self build tests/ir/dbgseat.rho \
            --target=native-amd64 --debug >"$TMP/dbgw64.log" 2>&1 \
            || fail "rho-self native-amd64 dbg build: $(tail -1 "$TMP/dbgw64.log")"
        gdbout2=$(cap 55 docker run --rm --platform linux/amd64 \
            -v "$ROOT/tests/ir/dbgseat.amd64:/w/dbgseat.amd64:ro" \
            -w /w alpine-gdb-amd64:x /bin/sh -c \
            "gdb -batch -ex 'file -readnow ./dbgseat.amd64' \
             -ex 'break tests/ir/dbgseat.rho.work' \
             -ex 'info functions work' \
             ./dbgseat.amd64 2>&1")
        printf '%s\n' "$gdbout2" | grep -q 'Breakpoint 1 at' \
            || fail "gdb amd64 never seated the by-name breakpoint: ($gdbout2)"
        printf '%s\n' "$gdbout2" | grep -q 'static void tests/ir/dbgseat.rho.work' \
            || fail "gdb amd64 never read the subprogram DIE: ($gdbout2)"
        say "leg 4 ok: the DWARF twin under gdb (arm64 by-name + source-lined frames; amd64 seats)"
    else
        say "leg 4: (docker/gdb away — the DWARF twin rows SKIP)"
    fi
    printf '%s\n' "$pbout1" | grep -q 'rho\.main+' \
        || fail "panicbt outermost frame (main): ($pbout1)"
    pbout2=$(cap 20 "$TMP/pbt.mac-arm64" 2>&1; true)
    [ "$pbout1" = "$pbout2" ] || fail "panicbt text not deterministic"
    say "leg 4 ok: PANIC BACKTRACE — $frames resolved frames, exit 101, byte-identical text"
    # N1.1f: string EQUALITY un-refused — k.strequal's mac seat
    # (the dual-test normalizer) execs green: every compare branch
    # rides in native53 (equal content, len mismatch, same-len
    # prefix mismatch, the empty pair)
    cp tests/ir/native53.rho "$TMP/mac53.rho"
    cap 120 ./build/rho-self build "$TMP/mac53.rho" --target=native-mac-arm64 \
        >"$TMP/mac53.log" 2>&1 \
        || fail "rho-self native-mac equality build: $(tail -1 "$TMP/mac53.log")"
    chmod +x "$TMP/mac53.mac-arm64"
    erc=$(cap 20 "$TMP/mac53.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$erc" = 42 ] || fail "mac53 exec: expected rc=42, got '$erc'"
    say "leg 4 ok: string equality execs on the mac host (k.strequal, exit 42)"
    # N1.1f cut 2: the pad/directive family — npad/ndigits/zfill/
    # bits through the shared cores (the syscall seat mac, the
    # pooled runs normalized); every row byte-matches the wasm
    # lane (the leg-3 goldens, exec'd natively)
    cp tests/ir/native28.rho "$TMP/mac28.rho"
    cap 120 ./build/rho-self build "$TMP/mac28.rho" --target=native-mac-arm64 \
        >"$TMP/mac28.log" 2>&1 \
        || fail "rho-self native-mac directive build: $(tail -1 "$TMP/mac28.log")"
    chmod +x "$TMP/mac28.mac-arm64"
    p28=$(cap 20 "$TMP/mac28.mac-arm64" 2>/dev/null)
    p28rc=$(cap 20 "$TMP/mac28.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$p28rc" = 0 ] || fail "mac28 exec: expected rc=0, got '$p28rc'"
    printf '%s\n' "$p28" | grep -q '^\[-0000042\]$' \
        || fail "mac28 zfill row: ($p28)"
    printf '%s\n' "$p28" | grep -q '^\[-009223372036854775808\]$' \
        || fail "mac28 MIN64 zfill row: ($p28)"
    printf '%s\n' "$p28" | grep -q '^\[  -42   \]$' \
        || fail "mac28 center row: ($p28)"
    say "leg 4 ok: the pad/directive family execs on the mac host (width/align/zfill, native28)"
    cp tests/ir/native29.rho "$TMP/mac29.rho"
    cap 120 ./build/rho-self build "$TMP/mac29.rho" --target=native-mac-arm64 \
        >"$TMP/mac29.log" 2>&1 \
        || fail "rho-self native-mac base build: $(tail -1 "$TMP/mac29.log")"
    chmod +x "$TMP/mac29.mac-arm64"
    p29=$(cap 20 "$TMP/mac29.mac-arm64" 2>/dev/null)
    p29rc=$(cap 20 "$TMP/mac29.mac-arm64" >/dev/null 2>&1; echo $?)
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
    cap 120 ./build/rho-self build "$TMP/mac54.rho" --target=native-mac-arm64 \
        >"$TMP/mac54.log" 2>&1 \
        || fail "rho-self native-mac format-verb build: $(tail -1 "$TMP/mac54.log")"
    chmod +x "$TMP/mac54.mac-arm64"
    fvo=$(cap 20 "$TMP/mac54.mac-arm64" 2>/dev/null)
    fvrc=$(cap 20 "$TMP/mac54.mac-arm64" >/dev/null 2>&1; echo $?)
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
    cap 120 ./build/rho-self build "$TMP/mac17.rho" --target=native-mac-arm64 \
        >"$TMP/mac17.log" 2>&1 \
        || fail "rho-self native-mac float build: $(tail -1 "$TMP/mac17.log")"
    chmod +x "$TMP/mac17.mac-arm64"
    f17=$(cap 20 "$TMP/mac17.mac-arm64" 2>/dev/null)
    f17rc=$(cap 20 "$TMP/mac17.mac-arm64" >/dev/null 2>&1; echo $?)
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
    cap 120 ./build/rho-self build "$TMP/mac42.rho" --target=native-mac-arm64 \
        >"$TMP/mac42.log" 2>&1 \
        || fail "rho-self native-mac io build: $(tail -1 "$TMP/mac42.log")"
    chmod +x "$TMP/mac42.mac-arm64"
    o42=$(cd "$TMP" && cap 20 ./mac42.mac-arm64 2>/dev/null)
    o42rc=$(cd "$TMP" && cap 20 ./mac42.mac-arm64 >/dev/null 2>&1; echo $?)
    [ "$o42rc" = 0 ] || fail "mac42 exec: expected rc=0, got '$o42rc'"
    printf '%s\n' "$o42" | grep -q '^absent: open failed$' \
        || fail "mac42 absent row: ($o42)"
    printf '%s\n' "$o42" | grep -q '^round-trip: \[hi$' \
        || fail "mac42 round-trip row: ($o42)"
    say "leg 4 ok: the io family execs on the mac host (write/rewrite/absent/round-trip, exit 0) — every named darwin wall down"
    # N1.1f cut 6: the FNV hash family — the scalar seats direct,
    # the str twin through the dual-test ptr normalizer
    cp tests/ir/native55.rho "$TMP/mac55.rho"
    cap 120 ./build/rho-self build "$TMP/mac55.rho" --target=native-mac-arm64 \
        >"$TMP/mac55.log" 2>&1 \
        || fail "rho-self native-mac fnv build: $(tail -1 "$TMP/mac55.log")"
    chmod +x "$TMP/mac55.mac-arm64"
    o55=$(cap 20 "$TMP/mac55.mac-arm64" 2>/dev/null)
    o55rc=$(cap 20 "$TMP/mac55.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$o55rc" = 42 ] || fail "mac55 exec: expected rc=42, got '$o55rc'"
    printf '%s\n' "$o55" | grep -q '^maps 7 3 2 2 2 1$' \
        || fail "mac55 maps row: ($o55)"
    say "leg 4 ok: the FNV hash family execs on the mac host (every key kind, ±0.0 one key, exit 42)"
    # N1.1f cut 6: Neg/Not + the I32 sign law (the chained neg,
    # the slice-loaded negative, the float negate)
    cp tests/ir/native56.rho "$TMP/mac56.rho"
    cap 120 ./build/rho-self build "$TMP/mac56.rho" --target=native-mac-arm64 \
        >"$TMP/mac56.log" 2>&1 \
        || fail "rho-self native-mac neg build: $(tail -1 "$TMP/mac56.log")"
    chmod +x "$TMP/mac56.mac-arm64"
    o56=$(cap 20 "$TMP/mac56.mac-arm64" 2>/dev/null)
    o56rc=$(cap 20 "$TMP/mac56.mac-arm64" >/dev/null 2>&1; echo $?)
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
    cap 120 ./build/rho-self build "$TMP/mac57.rho" --target=native-mac-arm64 \
        >"$TMP/mac57.log" 2>&1 \
        || fail "rho-self native-mac fnv-min build: $(tail -1 "$TMP/mac57.log")"
    chmod +x "$TMP/mac57.mac-arm64"
    o57rc=$(cap 20 "$TMP/mac57.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$o57rc" = 42 ] || fail "mac57 exec: expected rc=42, got '$o57rc'"
    say "leg 4 ok: the minimal fnv pin execs on the mac host (one i64-key Map, exit 42)"
    # session 51: THE REF-WIDTH LAW — multi-ref structs over the
    # 4-byte packed lanes; on mac the lanes hold window OFFSETS,
    # the load-site dual test + the retain/release boundary
    # normalizers rebuild the pointers
    cp tests/ir/native58.rho "$TMP/mac58.rho"
    cap 120 ./build/rho-self build "$TMP/mac58.rho" --target=native-mac-arm64 \
        >"$TMP/mac58.log" 2>&1 \
        || fail "rho-self native-mac refwidth build: $(tail -1 "$TMP/mac58.log")"
    chmod +x "$TMP/mac58.mac-arm64"
    o58=$(cap 20 "$TMP/mac58.mac-arm64" 2>/dev/null)
    o58rc=$(cap 20 "$TMP/mac58.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$o58rc" = 42 ] || fail "mac58 exec: expected rc=42, got '$o58rc'"
    printf '%s\n' "$o58" | grep -q '^sums 33 4 200 4$' \
        || fail "mac58 sums row: ($o58)"
    say "leg 4 ok: the ref-width law execs on the mac host (packed ref fields + the window reconstruction, exit 42)"
    # session 51: the callee-saved exclusion — a GPR-pressure drop
    # hook spills to its frame, never seating rbx/r12..r15 (where
    # the rt fns park state across their calls)
    cp tests/ir/native59.rho "$TMP/mac59.rho"
    cap 120 ./build/rho-self build "$TMP/mac59.rho" --target=native-mac-arm64 \
        >"$TMP/mac59.log" 2>&1 \
        || fail "rho-self native-mac pressure build: $(tail -1 "$TMP/mac59.log")"
    chmod +x "$TMP/mac59.mac-arm64"
    o59rc=$(cap 20 "$TMP/mac59.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$o59rc" = 42 ] || fail "mac59 exec: expected rc=42, got '$o59rc'"
    say "leg 4 ok: the callee-saved exclusion execs on the mac host (the pressure drop hook, exit 42)"
    # session 52: THE UNALIGNED-WIDE LAW — enum payload lanes at
    # tag+4 (the f64/i64/string-payload seats) through the x11
    # LEA + zero-offset forms; also carries the stamp-seat and
    # both-spilled store laws (the full main is the pressure row)
    cp tests/ir/native62.rho "$TMP/mac62.rho"
    cap 120 ./build/rho-self build "$TMP/mac62.rho" --target=native-mac-arm64 \
        >"$TMP/mac62.log" 2>&1 \
        || fail "rho-self native-mac wide build: $(tail -1 "$TMP/mac62.log")"
    chmod +x "$TMP/mac62.mac-arm64"
    o62=$(cap 20 "$TMP/mac62.mac-arm64" 2>/dev/null)
    o62rc=$(cap 20 "$TMP/mac62.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$o62rc" = 42 ] || fail "mac62 exec: expected rc=42, got '$o62rc'"
    printf '%s\n' "$o62" | grep -q '^wide ok$' \
        || fail "mac62 wide-ok row: ($o62)"
    say "leg 4 ok: the unaligned-wide law execs on the mac host (payload lanes at tag+4, exit 42)"
    # session 52: THE F32 MEMORY SEAT — f32 fields through the
    # S-width forms with the narrowing stores
    cp tests/ir/native63.rho "$TMP/mac63.rho"
    cap 120 ./build/rho-self build "$TMP/mac63.rho" --target=native-mac-arm64 \
        >"$TMP/mac63.log" 2>&1 \
        || fail "rho-self native-mac f32seat build: $(tail -1 "$TMP/mac63.log")"
    chmod +x "$TMP/mac63.mac-arm64"
    o63rc=$(cap 20 "$TMP/mac63.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$o63rc" = 42 ] || fail "mac63 exec: expected rc=42, got '$o63rc'"
    say "leg 4 ok: the f32 memory seat execs on the mac host (S-width fields + narrowing stores, exit 42)"
    # N1.1g cut 2: the eq engine's darwin seat — the state and
    # the step table through the x27 window, the trap through
    # the x16 syscall convention
    cp tests/ir/native60.rho "$TMP/mac60.rho"
    cap 120 ./build/rho-self build "$TMP/mac60.rho" --target=native-mac-arm64 \
        >"$TMP/mac60.log" 2>&1 \
        || fail "rho-self native-mac eq build: $(tail -1 "$TMP/mac60.log")"
    chmod +x "$TMP/mac60.mac-arm64"
    o60=$(cap 20 "$TMP/mac60.mac-arm64" 2>/dev/null)
    o60rc=$(cap 20 "$TMP/mac60.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$o60rc" = 42 ] || fail "mac60 exec: expected rc=42, got '$o60rc'"
    printf '%s\n' "$o60" | grep -q '^eq ok$' \
        || fail "mac60 eq-ok row: ($o60)"
    say "leg 4 ok: the eq engine execs on the mac host (the window-routed state, exit 42)"
    cp tests/ir/native61.rho "$TMP/mac61.rho"
    cap 120 ./build/rho-self build "$TMP/mac61.rho" --target=native-mac-arm64 \
        >"$TMP/mac61.log" 2>&1 \
        || fail "rho-self native-mac eqcycle build: $(tail -1 "$TMP/mac61.log")"
    chmod +x "$TMP/mac61.mac-arm64"
    o61=$(cap 20 "$TMP/mac61.mac-arm64" 2>&1)
    o61rc=$(cap 20 "$TMP/mac61.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$o61rc" = 101 ] || fail "mac61 exec: expected rc=101, got '$o61rc'"
    printf '%s\n' "$o61" | grep -q '^panic: eq cycle$' \
        || fail "mac61 cycle line: ($o61)"
    say "leg 4 ok: the eq cycle panics on the mac host (rc 101 + the wasm lane's line)"
    # session 53: the eq boundary laws (the strict bound, the
    # inclusive copy count, the re-base store — the amd64 audit's
    # own row, proven on the mac seat too)
    cp tests/ir/native64.rho "$TMP/mac64.rho"
    cap 120 ./build/rho-self build "$TMP/mac64.rho" --target=native-mac-arm64 \
        >"$TMP/mac64.log" 2>&1 \
        || fail "rho-self native-mac eqboundary build: $(tail -1 "$TMP/mac64.log")"
    chmod +x "$TMP/mac64.mac-arm64"
    o64=$(cap 20 "$TMP/mac64.mac-arm64" 2>/dev/null)
    o64rc=$(cap 20 "$TMP/mac64.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$o64rc" = 42 ] || fail "mac64 exec: expected rc=42, got '$o64rc'"
    printf '%s\n' "$o64" | grep -q '^boundary ok$' \
        || fail "mac64 boundary-ok row: ($o64)"
    say "leg 4 ok: the eq boundary laws exec on the mac host (exit 42)"
    # N1.1h cut 2: the hash engine on the mac host (the acc
    # helpers own the x27 state seat — the MAC BSS LAW)
    cp tests/ir/native65.rho "$TMP/mac65.rho"
    cap 120 ./build/rho-self build "$TMP/mac65.rho" --target=native-mac-arm64 \
        >"$TMP/mac65.log" 2>&1 \
        || fail "rho-self native-mac hash build: $(tail -1 "$TMP/mac65.log")"
    chmod +x "$TMP/mac65.mac-arm64"
    o65=$(cap 20 "$TMP/mac65.mac-arm64" 2>/dev/null)
    o65rc=$(cap 20 "$TMP/mac65.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$o65rc" = 42 ] || fail "mac65 exec: expected rc=42, got '$o65rc'"
    printf '%s\n' "$o65" | grep -q '^hash ok$' \
        || fail "mac65 hash-ok row: ($o65)"
    say "leg 4 ok: the hash engine execs on the mac host (struct keys, exit 42)"
    cp tests/ir/native66.rho "$TMP/mac66.rho"
    cap 120 ./build/rho-self build "$TMP/mac66.rho" --target=native-mac-arm64 \
        >"$TMP/mac66.log" 2>&1 \
        || fail "rho-self native-mac hashcycle build: $(tail -1 "$TMP/mac66.log")"
    chmod +x "$TMP/mac66.mac-arm64"
    o66=$(cap 20 "$TMP/mac66.mac-arm64" 2>&1)
    o66rc=$(cap 20 "$TMP/mac66.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$o66rc" = 101 ] || fail "mac66 exec: expected rc=101, got '$o66rc'"
    printf '%s\n' "$o66" | grep -q '^panic: hash cycle$' \
        || fail "mac66 cycle line: ($o66)"
    say "leg 4 ok: the hash cycle panics on the mac host (rc 101 + the wasm lane's line)"
    # N1.1i cut 1: the static cells on the mac host (the x27 seat)
    cp tests/ir/native68.rho "$TMP/mac68.rho"
    cap 120 ./build/rho-self build "$TMP/mac68.rho" --target=native-mac-arm64 \
        >"$TMP/mac68.log" 2>&1 \
        || fail "rho-self native-mac statics build: $(tail -1 "$TMP/mac68.log")"
    chmod +x "$TMP/mac68.mac-arm64"
    o68=$(cap 20 "$TMP/mac68.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$o68" = 42 ] || fail "mac68 exec: expected rc=42, got '$o68'"
    say "leg 4 ok: the static cells exec on the mac host (every lane, exit 42)"
    # N1.1i cut 2: the string statics (the pair cell) + the boundary
    # pool law on the mac host — the prints-first seat
    cp tests/ir/native69.rho "$TMP/mac69.rho"
    cap 120 ./build/rho-self build "$TMP/mac69.rho" --target=native-mac-arm64 \
        >"$TMP/mac69.log" 2>&1 \
        || fail "rho-self native-mac string-statics build: $(tail -1 "$TMP/mac69.log")"
    chmod +x "$TMP/mac69.mac-arm64"
    o69=$(cap 20 "$TMP/mac69.mac-arm64" 2>/dev/null)
    o69rc=$(cap 20 "$TMP/mac69.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$o69rc" = 42 ] || fail "mac69 exec: expected rc=42, got '$o69rc'"
    printf '%s\n' "$o69" | grep -q '^label=eightchr brand=eightchr-x$' \
        || fail "mac69 row: ($o69)"
    say "leg 4 ok: the string statics exec on the mac host (the pair cell's lanes, exit 42)"
    cp tests/ir/native72.rho "$TMP/mac72.rho"
    cap 120 ./build/rho-self build "$TMP/mac72.rho" --target=native-mac-arm64 \
        >"$TMP/mac72.log" 2>&1 \
        || fail "rho-self native-mac boundary build: $(tail -1 "$TMP/mac72.log")"
    chmod +x "$TMP/mac72.mac-arm64"
    o72=$(cap 20 "$TMP/mac72.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$o72" = 42 ] || fail "mac72 exec: expected rc=42, got '$o72'"
    say "leg 4 ok: the boundary pool law execs on the mac host (the empty string of a zero-byte pool, exit 42)"
    # the weak family on the mac host (the mac table rides the
    # seat-free linux arms — this row is that law's exec pin)
    cp tests/ir/native73.rho "$TMP/mac73.rho"
    cap 120 ./build/rho-self build "$TMP/mac73.rho" --target=native-mac-arm64 \
        >"$TMP/mac73.log" 2>&1 \
        || fail "rho-self native-mac weak build: $(tail -1 "$TMP/mac73.log")"
    chmod +x "$TMP/mac73.mac-arm64"
    o73=$(cap 20 "$TMP/mac73.mac-arm64" >/dev/null 2>&1; echo $?)
    [ "$o73" = 42 ] || fail "mac73 exec: expected rc=42, got '$o73'"
    say "leg 4 ok: the weak family execs on the mac host (views, the masked death, exit 42)"
    # session 59: the managed slice-element walkers on the mac
    # host (the bss table's slice band; the drops in the wasm
    # lane's own order — the full-output compare)
    cp tests/ir/native74.rho "$TMP/mac74.rho"
    cap 120 ./build/rho-self build "$TMP/mac74.rho" --target=native-mac-arm64 \
        >"$TMP/mac74.log" 2>&1 \
        || fail "rho-self native-mac walker build: $(tail -1 "$TMP/mac74.log")"
    chmod +x "$TMP/mac74.mac-arm64"
    o74=$(cap 20 "$TMP/mac74.mac-arm64" 2>/dev/null)
    o74rc=$(cap 20 "$TMP/mac74.mac-arm64" >/dev/null 2>&1; echo $?)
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
    cap 120 ./build/rho-self build "$TMP/mac75.rho" --target=native-mac-arm64 \
        >"$TMP/mac75.log" 2>&1 \
        || fail "rho-self native-mac pair-cell build: $(tail -1 "$TMP/mac75.log")"
    cp "$TMP/mac75.mac-arm64" "$TMP/mac75.run"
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
    cap 120 ./build/rho-self build "$TMP/mac76.rho" --target=native-mac-arm64 \
        >"$TMP/mac76.log" 2>&1 \
        || fail "rho-self native-mac cast build: $(tail -1 "$TMP/mac76.log")"
    cp "$TMP/mac76.mac-arm64" "$TMP/mac76.run"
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
    cap 120 ./build/rho-self build "$TMP/mac77.rho" --target=native-mac-arm64 \
        >"$TMP/mac77.log" 2>&1 \
        || fail "rho-self native-mac int->f32 build: $(tail -1 "$TMP/mac77.log")"
    cp "$TMP/mac77.mac-arm64" "$TMP/mac77.run"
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
    cap 120 ./build/rho-self build "$TMP/mac78.rho" --target=native-mac-arm64 \
        >"$TMP/mac78.log" 2>&1 \
        || fail "rho-self native-mac float-eq build: $(tail -1 "$TMP/mac78.log")"
    cp "$TMP/mac78.mac-arm64" "$TMP/mac78.run"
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
    cap 120 ./build/rho-self build "$TMP/mac79.rho" --target=native-mac-arm64 \
        >"$TMP/mac79.log" 2>&1 \
        || fail "rho-self native-mac enum-tag build: $(tail -1 "$TMP/mac79.log")"
    cp "$TMP/mac79.mac-arm64" "$TMP/mac79.run"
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
    cap 120 ./build/rho-self build "$TMP/mac80.rho" --target=native-mac-arm64 \
        >"$TMP/mac80.log" 2>&1 \
        || fail "rho-self native-mac sub32 build: $(tail -1 "$TMP/mac80.log")"
    cp "$TMP/mac80.mac-arm64" "$TMP/mac80.run"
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
    cap 500 ./build/rho-self build "$TMP/mac81.rho" --target=native-mac-arm64 \
        >"$TMP/mac81.log" 2>&1 \
        || fail "rho-self native-mac park81 build: $(tail -1 "$TMP/mac81.log")"
    cp "$TMP/mac81.mac-arm64" "$TMP/mac81.run"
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
    cap 120 ./build/rho-self build "$TMP/mac82.rho" --target=native-mac-arm64 \
        >"$TMP/mac82.log" 2>&1 \
        || fail "rho-self native-mac scalar-top build: $(tail -1 "$TMP/mac82.log")"
    cp "$TMP/mac82.mac-arm64" "$TMP/mac82.run"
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
    cap 120 ./build/rho-self build "$TMP/mac84.rho" --target=native-mac-arm64 \
        > "$TMP/mac84.log" 2>&1 \
        || fail "rho-self native-mac strpat build: $(tail -1 "$TMP/mac84.log")"
    cp "$TMP/mac84.mac-arm64" "$TMP/mac84.run"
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
    cap 120 ./build/rho-self build "$TMP/mac85.rho" --target=native-mac-arm64 \
        > "$TMP/mac85.log" 2>&1 \
        || fail "rho-self native-mac structpat build: $(tail -1 "$TMP/mac85.log")"
    cp "$TMP/mac85.mac-arm64" "$TMP/mac85.run"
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
    cap 120 ./build/rho-self build "$TMP/mac83.rho" --target=native-mac-arm64 \
        > "$TMP/mac83.log" 2>&1 \
        || fail "rho-self native-mac rowlit build: $(tail -1 "$TMP/mac83.log")"
    cp "$TMP/mac83.mac-arm64" "$TMP/mac83.run"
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
    cap 120 ./build/rho-self build "$TMP/mac86.rho" --target=native-mac-arm64 \
        > "$TMP/mac86.log" 2>&1 \
        || fail "rho-self native-mac formlaw build: $(tail -1 "$TMP/mac86.log")"
    cp "$TMP/mac86.mac-arm64" "$TMP/mac86.run"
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
    cap 120 ./build/rho-self build "$TMP/mac87.rho" --target=native-mac-arm64 \
        > "$TMP/mac87.log" 2>&1 \
        || fail "rho-self native-mac litstore build: $(tail -1 "$TMP/mac87.log")"
    cp "$TMP/mac87.mac-arm64" "$TMP/mac87.run"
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
    cap 120 ./build/rho-self build "$TMP/mac88.rho" --target=native-mac-arm64 \
        > "$TMP/mac88.log" 2>&1 \
        || fail "rho-self native-mac facts build: $(tail -1 "$TMP/mac88.log")"
    cp "$TMP/mac88.mac-arm64" "$TMP/mac88.run"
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
    cap 120 ./build/rho-self build "$TMP/mac90.rho" --target=native-mac-arm64 \
        > "$TMP/mac90.log" 2>&1 \
        || fail "rho-self native-mac std.native build: $(tail -1 "$TMP/mac90.log")"
    cp "$TMP/mac90.mac-arm64" "$TMP/mac90.run"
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
    cap 120 ./build/rho-self build "$TMP/mac92.rho" --target=native-mac-arm64 \
        > "$TMP/mac92.log" 2>&1 \
        || fail "rho-self native-mac no-break build: $(tail -1 "$TMP/mac92.log")"
    cp "$TMP/mac92.mac-arm64" "$TMP/mac92.run"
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
    cap 120 ./build/rho-self build "$TMP/natarg.rho" --target=native-mac-arm64 \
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
    cap 120 ./build/rho-self build tests/modsys/vendor_base_test.rho --target=native-mac-arm64 \
        > "$TMP/vbt.log" 2>&1 \
        || fail "the vendor base build: $(tail -1 "$TMP/vbt.log")"
    chmod +x tests/modsys/vendor_base_test.mac-arm64
    vout=$(cap 20 ./tests/modsys/vendor_base_test.mac-arm64 2>/dev/null)
    vrc=$(cap 20 ./tests/modsys/vendor_base_test.mac-arm64 >/dev/null 2>&1; echo $?)
    rm -f tests/modsys/vendor_base_test.mac-arm64
    [ "$vrc" = 0 ] || fail "the vendor binary: expected rc=0, got '$vrc'"
    printf 'twice=42\nsix=6\n' > "$TMP/vbt.exp"
    printf '%s\n' "$vout" > "$TMP/vbt.out"
    cmp -s "$TMP/vbt.exp" "$TMP/vbt.out" \
        || fail "the vendor row: ($(cat "$TMP/vbt.out" | tr '\n' ' '))"
    rm -rf "$TMP/nov"
    mkdir -p "$TMP/nov/vendor/geomx" "$TMP/nov/src"
    cp tests/modsys/vendor/geomx/lib.rho "$TMP/nov/vendor/geomx/lib.rho"
    printf 'use nosuch;\nfn main() -> i32 { return 0; }\n' > "$TMP/nov/src/main.rho"
    cap 120 ./build/rho-self build "$TMP/nov/src/main.rho" --target=native-mac-arm64 \
        > "$TMP/nov/main.log" 2>&1
    norc=$?
    [ "$norc" != 0 ] || fail "a bad use through the vendor built (vendor never masks it)"
    grep -q "unresolved use 'nosuch'" "$TMP/nov/main.log" \
        || fail "the bad-use refusal does not name the law: $(tail -1 "$TMP/nov/main.log")"
    mkdir -p "$TMP/nov/vendor/std"
    printf 'pub fn evil() -> i32 { return 1; }\n' > "$TMP/nov/vendor/std/lib.rho"
    printf 'use std.io;\nfn main() -> i32 { return 0; }\n' > "$TMP/nov/src/stduse.rho"
    cap 120 ./build/rho-self build "$TMP/nov/src/stduse.rho" --target=native-mac-arm64 \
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
    cap 120 ./build/rho-self build "$TMP/nov/src/prec.rho" --target=native-mac-arm64 \
        > "$TMP/nov/prec.log" 2>&1 \
        || fail "the precedence build: $(tail -1 "$TMP/nov/prec.log")"
    chmod +x "$TMP/nov/src/prec.mac-arm64"
    pout=$(cap 20 "$TMP/nov/src/prec.mac-arm64" 2>/dev/null)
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
    cap 120 ./build/rho-self build "$TMP/pkgnat/src/main.rho" --target=native-mac-arm64 \
        > "$TMP/pkgnat.log" 2>&1 \
        || fail "rho-self native pkg build: $(tail -1 "$TMP/pkgnat.log")"
    cp "$TMP/pkgnat/src/main.mac-arm64" "$TMP/pkgnat.run"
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
    cap 120 ./build/rho-self build "$TMP/pkgnat/src/stduse.rho" --target=native-mac-arm64 \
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
  else
    say "native_smoke: SKIP leg 4 (not darwin/arm64; the mac lane needs the mac host)"
  fi
fi
say "native_smoke: PASS"
