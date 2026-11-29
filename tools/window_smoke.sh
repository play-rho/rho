# window_smoke.sh — the arg-window family's execution legs (the
# 2000-line law's own split, session 193): native154/155/156/157's
# ELF probes (docker, both arches) and the mac host twins ride
# here; native_smoke.sh sources this fragment and calls the two
# functions at the tail. Sourced INSIDE the smoke: say/fail/TMP/
# ALPINE/cap are the runner's own.
window_elf_legs() {
  for probe in native154 native155 native156 native157; do
   for arch in amd64 arm64; do
    cp tests/ir/$probe.rho "$TMP/cli9_$arch.rho"
    cap 120 ./build/rho-self build "$TMP/cli9_$arch.rho" --target=linux/$arch \
        >"$TMP/cli9_$arch.log" 2>&1 \
        || fail "rho-self probe build $arch: $(tail -1 "$TMP/cli9_$arch.log")"
    [ -s "$TMP/cli9_$arch.linux-$arch" ] || fail "no probe $arch artifact"
    case "$arch" in amd64) platform=linux/amd64 ;; arm64) platform=linux/arm64 ;; esac
    cp "$TMP/cli9_$arch.linux-$arch" "$TMP/demo"
    out=$(cap 55 docker run --rm --platform "$platform" \
          -v "$TMP:/smoke" "$ALPINE" \
          sh -c 'chmod +x /smoke/demo && /smoke/demo; echo rc=$?' 2>&1)
    rc=$(printf '%s\n' "$out" | sed -n 's/^rc=//p')
if [ "$probe" = native154 ]; then
      # session 193's deep-window execution pin (the count law's
      # raised cap's positive gate): a 24-int fn spills 16/18
      # slots past the seats, so the callee-side reads land past
      # amd64's disp8 reach and into arm64's window imm12 — the
      # four answer pins prove every spilled seat's value arrives
      [ "$rc" = 0 ] || fail "cli154 $arch: expected rc=0, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^300$' \
        || fail "cli154 $arch: the identity sum is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^348$' \
        || fail "cli154 $arch: the nested-feed row is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^37$' \
        || fail "cli154 $arch: the window-end span is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^677$' \
        || fail "cli154 $arch: the live-across row is wrong ($out)"
      say "leg 3 ok: native154 $arch runs the deep window (24 args, 16/18 spilled, the four pins answer — exit 0)"
    fi
if [ "$probe" = native155 ]; then
      # session 193's far-seat pin: 4200 locals put the frame past
      # the STR/LDR imm12 reach, 24 params spill 16 — the window
      # reads ride x28 register-offset whole; the two sums answer
      [ "$rc" = 0 ] || fail "cli155 $arch: expected rc=0, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^18300$' \
        || fail "cli155 $arch: the far-seat sum a is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^18600$' \
        || fail "cli155 $arch: the far-seat sum b is wrong ($out)"
      say "leg 3 ok: native155 $arch runs the far seat (33.6KB frame, 16 spilled, both sums answer — exit 0)"
    fi
if [ "$probe" = native156 ]; then
      # the far seat's LR-park arm (155's twin with a call
      # inside): the X30 park rides a past-imm12 offset beside
      # the window reads; the inner return + live-across answer
      [ "$rc" = 0 ] || fail "cli156 $arch: expected rc=0, got '${rc:-none}' ($out)"
      printf '%s\n' "$out" | grep -q '^18300$' \
        || fail "cli156 $arch: the LR-park sum a is wrong ($out)"
      printf '%s\n' "$out" | grep -q '^18600$' \
        || fail "cli156 $arch: the LR-park sum b is wrong ($out)"
      say "leg 3 ok: native156 $arch runs the monster-frame LR park (call inside, both sums answer — exit 0)"
    fi
if [ "$probe" = native157 ]; then
      # L14's red witness turned regression: the depth ladder's
      # five triangular sums — the amd64 road answers whole only
      # once the window stores grow the two-form law (seat 16's
      # disp 128 was the first truncated store); the arm64 road
      # answers whole today
      [ "$rc" = 0 ] || fail "cli157 $arch: expected rc=0, got '${rc:-none}' ($out)"
      for want in 'f6=21' 'f12=78' 'f20=210' 'f22=253' 'f24=300'; do
        printf '%s\n' "$out" | grep -q "^${want}$" \
          || fail "cli157 $arch: the ladder row $want is wrong ($out)"
      done
      say "leg 3 ok: native157 $arch runs the depth ladder whole (f6..f24, the two-form law holds — exit 0)"
    fi
   done
  done
}
window_mac_legs() {
    # session 193's deep-window execution pin, the mac twin: the
    # 24-int fn spills 16 past arm64's 8 seats, the four pins
    # answer byte-exact on the host (the boot-built proof flew
    # the day the cap grew; this leg pins the SELF-built road
    # post-park)
    cp tests/ir/native154.rho "$TMP/mac154.rho"
    cap 120 ./build/rho-self build "$TMP/mac154.rho" --target=darwin/arm64 \
        > "$TMP/mac154.log" 2>&1 \
        || fail "rho-self native-mac deep-window build: $(tail -1 "$TMP/mac154.log")"
    cp "$TMP/mac154.darwin-arm64" "$TMP/mac154.run"
    chmod +x "$TMP/mac154.run"
    o154=$(cap 20 "$TMP/mac154.run" 2>/dev/null)
    o154rc=$(cap 20 "$TMP/mac154.run" >/dev/null 2>&1; echo $?)
    [ "$o154rc" = 0 ] || fail "mac154 exec: expected rc=0, got '$o154rc'"
    printf '300\n348\n37\n677\n' > "$TMP/mac154.exp"
    printf '%s\n' "$o154" > "$TMP/mac154.out"
    cmp -s "$TMP/mac154.exp" "$TMP/mac154.out" \
        || fail "mac154 deep window: ($(cat "$TMP/mac154.out" | tr '\n' ' '))"
    say "leg 4 ok: the deep window's four pins exec on the mac host (24 args, 16 spilled — exit 0)"
    # native155, the mac twin: the far-seat frame (4200 locals,
    # 33.6KB) with 16 spilled window params — the pins answer
    # byte-exact on the host (the scratch-driver proof flew the
    # day the fixture landed; this leg pins the rho-self road
    # post-park)
    cp tests/ir/native155.rho "$TMP/mac155.rho"
    cap 120 ./build/rho-self build "$TMP/mac155.rho" --target=darwin/arm64 \
        > "$TMP/mac155.log" 2>&1 \
        || fail "rho-self native-mac far-seat build: $(tail -1 "$TMP/mac155.log")"
    cp "$TMP/mac155.darwin-arm64" "$TMP/mac155.run"
    chmod +x "$TMP/mac155.run"
    o155=$(cap 20 "$TMP/mac155.run" 2>/dev/null)
    o155rc=$(cap 20 "$TMP/mac155.run" >/dev/null 2>&1; echo $?)
    [ "$o155rc" = 0 ] || fail "mac155 exec: expected rc=0, got '$o155rc'"
    printf '18300\n18600\n' > "$TMP/mac155.exp"
    printf '%s\n' "$o155" > "$TMP/mac155.out"
    cmp -s "$TMP/mac155.exp" "$TMP/mac155.out" \
        || fail "mac155 far seat: ($(cat "$TMP/mac155.out" | tr '\n' ' '))"
    say "leg 4 ok: the far seat's pins exec on the mac host (33.6KB frame — exit 0)"
    # native156, the mac twin: the LR-park arm (a call inside the
    # monster frame — X30 parks past the imm12 reach beside the
    # window reads)
    cp tests/ir/native156.rho "$TMP/mac156.rho"
    cap 120 ./build/rho-self build "$TMP/mac156.rho" --target=darwin/arm64 \
        > "$TMP/mac156.log" 2>&1 \
        || fail "rho-self native-mac LR-park build: $(tail -1 "$TMP/mac156.log")"
    cp "$TMP/mac156.darwin-arm64" "$TMP/mac156.run"
    chmod +x "$TMP/mac156.run"
    o156=$(cap 20 "$TMP/mac156.run" 2>/dev/null)
    o156rc=$(cap 20 "$TMP/mac156.run" >/dev/null 2>&1; echo $?)
    [ "$o156rc" = 0 ] || fail "mac156 exec: expected rc=0, got '$o156rc'"
    printf '18300\n18600\n' > "$TMP/mac156.exp"
    printf '%s\n' "$o156" > "$TMP/mac156.out"
    cmp -s "$TMP/mac156.exp" "$TMP/mac156.out" \
        || fail "mac156 LR park: ($(cat "$TMP/mac156.out" | tr '\n' ' '))"
    say "leg 4 ok: the LR park's pins exec on the mac host (call inside the monster frame — exit 0)"
}
