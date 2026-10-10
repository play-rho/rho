#!/bin/sh
# native_diff.sh — Phase N's differential native leg (N1.0's own
# definition: "same corpus -> same stdout + exit, binary spawned
# instead of interpreted"): the IN-SURFACE corpus (tests/ir/
# native*.rho), wasm side (boot build + wasmtime) vs native side
# (rho-self --target=native-* + docker exec), exit codes compared.
# The stdout column activates when the native print runtime lands;
# today's corpus is exit-only. native2 (the string program) pins
# the honest gate: wasm runs it, the native build REFUSES by name
# (the isel surface law).
#
# Missing wasmtime/docker/rho-self = SKIP (the smoke law); a
# divergent exit is a FAIL.
#
# Usage: tools/native_diff.sh   (from the repo root)
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
fail() { echo "NATIVE_DIFF FAIL: $*"; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

command -v wasmtime >/dev/null 2>&1 || { echo "native_diff: SKIP (no wasmtime)"; exit 0; }
command -v docker >/dev/null 2>&1 || { echo "native_diff: SKIP (no docker)"; exit 0; }
cap 30 docker info >/dev/null 2>&1 || { echo "native_diff: SKIP (docker daemon down)"; exit 0; }
[ -x ./build/rho-self ] || { echo "native_diff: SKIP (build/rho-self not built)"; exit 0; }

ALPINE=docker.m.daocloud.io/library/alpine:3.20
TMP=$(mktemp -d /tmp/native_diff.XXXXXX)
trap 'rm -rf "$TMP"' EXIT

pass=0; failn=0
# 8i + the disp32 slice: the spill corpus rides BOTH arches —
# native7b (nine lives) and native7 (sixteen lives, its slots
# past 15 on amd64 through the mod=10 disp32 tail)
for f in tests/ir/native1.rho tests/ir/native3.rho tests/ir/native4.rho tests/ir/native5.rho tests/ir/native6.rho tests/ir/native7.rho tests/ir/native7b.rho tests/ir/native8.rho; do
  base=$(basename "$f" .rho)
  # the wasm lane: boot builds, wasmtime runs (the exit law)
  cap 60 ./build/rho build "$f" -o "$TMP/$base.wasm" >/dev/null 2>&1 \
      || { echo "FAIL wasm build: $f"; failn=$((failn+1)); continue; }
  cap 60 wasmtime run "$TMP/$base.wasm" >/dev/null 2>&1; wrc=$?
  # the native lane: the CLI seam, both arches (the fixture's
  # module siblings ride along — a `use` resolves beside the file)
  for arch in amd64 arm64; do
    cp "$f" "$TMP/$base.$arch.rho"
    if [ -f "tests/ir/${base}lib.rho" ]; then
      cp "tests/ir/${base}lib.rho" "$TMP/${base}lib.rho"
    fi
    cap 120 ./build/rho-self build "$TMP/$base.$arch.rho" --target=native-$arch \
        >"$TMP/$base.$arch.log" 2>&1 \
        || { echo "FAIL native build: $f $arch: $(tail -1 "$TMP/$base.$arch.log")"; failn=$((failn+1)); continue; }
    [ -s "$TMP/$base.$arch.$arch" ] || { echo "FAIL no artifact: $f $arch"; failn=$((failn+1)); continue; }
    cp "$TMP/$base.$arch.$arch" "$TMP/demo"
    case "$arch" in amd64) plat=linux/amd64 ;; arm64) plat=linux/arm64 ;; esac
    out=$(cap 55 docker run --rm --platform "$plat" -v "$TMP:/smoke" "$ALPINE" \
          sh -c 'chmod +x /smoke/demo && /smoke/demo; echo rc=$?' 2>&1)
    nrc=$(printf '%s\n' "$out" | sed -n 's/^rc=//p')
    if [ "$nrc" = "$wrc" ]; then
      pass=$((pass + 1))
      say_ok=1
    else
      echo "FAIL diff: $f $arch wasm=$wrc native='${nrc:-none}'"
      failn=$((failn + 1))
    fi
  done
done
# native2: the string program — the wasm lane runs it (an exit
# code < 126 IS the program's own exit; the native build refuses
# BY NAME — the slice's honest gate while the op surface grows)
cap 60 ./build/rho build tests/ir/native2.rho -o "$TMP/n2.wasm" >/dev/null 2>&1
cap 60 wasmtime run "$TMP/n2.wasm" >/dev/null 2>&1; n2rc=$?
if [ "$n2rc" -lt 126 ]; then
  pass=$((pass + 1))
else
  echo "FAIL: native2's wasm lane must run (rc=$n2rc)"
  failn=$((failn + 1))
fi
cp tests/ir/native2.rho "$TMP/n2.rho"
if cap 120 ./build/rho-self build "$TMP/n2.rho" --target=native-amd64 >"$TMP/n2.log" 2>&1; then
  echo "FAIL: native2 must refuse on the native side"
  failn=$((failn + 1))
else
  if grep -q "not in" "$TMP/n2.log"; then
    pass=$((pass + 1))
  else
    echo "FAIL: native2's refusal does not name the surface: $(tail -1 "$TMP/n2.log")"
    failn=$((failn + 1))
  fi
fi
# native9: the panic law — BOTH the exit code (101) and the
# stderr line must match across lanes ("panic: division by
# zero\n", the wasm lane's exact bytes)
cap 60 ./build/rho build tests/ir/native9.rho -o "$TMP/n9.wasm" >/dev/null 2>&1
werr=$(cap 60 wasmtime run "$TMP/n9.wasm" 2>&1 >/dev/null); wrc=$?
if [ "$wrc" = 101 ] && printf '%s\n' "$werr" | grep -q '^panic: division by zero$'; then
  pass=$((pass + 1))
else
  echo "FAIL: native9's wasm lane must panic (rc=$wrc err=$werr)"
  failn=$((failn + 1))
fi
for arch in amd64 arm64; do
  cp tests/ir/native9.rho "$TMP/n9.$arch.rho"
  if cap 120 ./build/rho-self build "$TMP/n9.$arch.rho" --target=native-$arch >"$TMP/n9.$arch.log" 2>&1; then
    cp "$TMP/n9.$arch.$arch" "$TMP/demo"
    case "$arch" in amd64) plat=linux/amd64 ;; arm64) plat=linux/arm64 ;; esac
    out=$(cap 55 docker run --rm --platform "$plat" -v "$TMP:/smoke" "$ALPINE" \
          sh -c 'chmod +x /smoke/demo && /smoke/demo; echo rc=$?' 2>&1)
    nrc=$(printf '%s\n' "$out" | sed -n 's/^rc=//p')
    if [ "$nrc" = 101 ] && printf '%s\n' "$out" | grep -q '^panic: division by zero$'; then
      pass=$((pass + 1))
    else
      echo "FAIL: native9 $arch must panic identically (rc='${nrc:-none}' out=$out)"
      failn=$((failn + 1))
    fi
  else
    echo "FAIL native build: native9 $arch: $(tail -1 "$TMP/n9.$arch.log")"
    failn=$((failn + 1))
  fi
done
# native10 (9b cut 5): the RUNTIME-zero divisor — the loop-
# carried binding hides the zero from the const envelope, so the
# isel's own inline check fires; rc + stderr byte-compared across
# all three lanes
cap 60 ./build/rho build tests/ir/native10.rho -o "$TMP/n10.wasm" >/dev/null 2>&1
werr=$(cap 60 wasmtime run "$TMP/n10.wasm" 2>&1 >/dev/null); wrc=$?
if [ "$wrc" = 101 ] && printf '%s\n' "$werr" | grep -q '^panic: division by zero$'; then
  pass=$((pass + 1))
else
  echo "FAIL: native10's wasm lane must panic (rc=$wrc err=$werr)"
  failn=$((failn + 1))
fi
for arch in amd64 arm64; do
  cp tests/ir/native10.rho "$TMP/n10.$arch.rho"
  if cap 120 ./build/rho-self build "$TMP/n10.$arch.rho" --target=native-$arch \
      >"$TMP/n10.$arch.log" 2>&1 && [ -s "$TMP/n10.$arch.$arch" ]; then
    cp "$TMP/n10.$arch.$arch" "$TMP/demo"
    case "$arch" in amd64) plat=linux/amd64 ;; arm64) plat=linux/arm64 ;; esac
    out=$(cap 55 docker run --rm --platform "$plat" -v "$TMP:/smoke" "$ALPINE" \
          sh -c 'chmod +x /smoke/demo && /smoke/demo; echo rc=$?' 2>&1)
    nrc=$(printf '%s\n' "$out" | sed -n 's/^rc=//p')
    if [ "$nrc" = 101 ] && printf '%s\n' "$out" | grep -q '^panic: division by zero$'; then
      pass=$((pass + 1))
    else
      echo "FAIL: native10 $arch must panic identically (rc='${nrc:-none}' out=$out)"
      failn=$((failn + 1))
    fi
  else
    echo "FAIL native build: native10 $arch: $(tail -1 "$TMP/n10.$arch.log")"
    failn=$((failn + 1))
  fi
done
# native11 (9b cut 6): the integer cast surface — the rc is the
# law (84 on all three roads; the sign/zero/truncate branches
# inside make the encodings observable)
cap 60 ./build/rho build tests/ir/native11.rho -o "$TMP/n11.wasm" >/dev/null 2>&1
wrc=$(cap 60 wasmtime run "$TMP/n11.wasm" >/dev/null 2>&1; echo $?)
if [ "$wrc" = 84 ]; then
  pass=$((pass + 1))
else
  echo "FAIL: native11's wasm lane must exit 84 (rc=$wrc)"
  failn=$((failn + 1))
fi
for arch in amd64 arm64; do
  cp tests/ir/native11.rho "$TMP/n11.$arch.rho"
  if cap 120 ./build/rho-self build "$TMP/n11.$arch.rho" --target=native-$arch \
      >"$TMP/n11.$arch.log" 2>&1 && [ -s "$TMP/n11.$arch.$arch" ]; then
    cp "$TMP/n11.$arch.$arch" "$TMP/demo"
    case "$arch" in amd64) plat=linux/amd64 ;; arm64) plat=linux/arm64 ;; esac
    nrc=$(cap 55 docker run --rm --platform "$plat" -v "$TMP:/smoke" "$ALPINE" \
          sh -c '/smoke/demo; echo $?' 2>&1 | tail -1)
    if [ "$nrc" = 84 ]; then
      pass=$((pass + 1))
    else
      echo "FAIL: native11 $arch must exit 84 (got '${nrc:-none}')"
      failn=$((failn + 1))
    fi
  else
    echo "FAIL native build: native11 $arch: $(tail -1 "$TMP/n11.$arch.log")"
    failn=$((failn + 1))
  fi
done
# native12 (H1b): the counted-block kernel — make + a sum loop
# over the slice, the retained arg through the fn call; rc 42 on
# all three roads (native13's store/load round-trip rides the
# smoke only — its wasm twin is the same shape)
cap 60 ./build/rho build tests/ir/native12.rho -o "$TMP/n12.wasm" >/dev/null 2>&1
wrc=$(cap 60 wasmtime run "$TMP/n12.wasm" >/dev/null 2>&1; echo $?)
if [ "$wrc" = 42 ]; then
  pass=$((pass + 1))
else
  echo "FAIL: native12's wasm lane must exit 42 (rc=$wrc)"
  failn=$((failn + 1))
fi
for arch in amd64 arm64; do
  cp tests/ir/native12.rho "$TMP/n12.$arch.rho"
  if cap 120 ./build/rho-self build "$TMP/n12.$arch.rho" --target=native-$arch \
      >"$TMP/n12.$arch.log" 2>&1 && [ -s "$TMP/n12.$arch.$arch" ]; then
    cp "$TMP/n12.$arch.$arch" "$TMP/demo"
    case "$arch" in amd64) plat=linux/amd64 ;; arm64) plat=linux/arm64 ;; esac
    nrc=$(cap 55 docker run --rm --platform "$plat" -v "$TMP:/smoke" $ALPINE \
          sh -c 'chmod +x /smoke/demo && /smoke/demo; echo $?' 2>&1 | tail -1)
    if [ "$nrc" = 42 ]; then
      pass=$((pass + 1))
    else
      echo "FAIL: native12 $arch must exit 42 (got '${nrc:-none}')"
      failn=$((failn + 1))
    fi
  else
    echo "FAIL native build: native12 $arch: $(tail -1 "$TMP/n12.$arch.log")"
    failn=$((failn + 1))
  fi
done
# native14 (H2a): the walker discipline — structs carrying
# structs with a Drop hook dispatched through the bss walker
# table; rc 43 on all three roads
cap 60 ./build/rho build tests/ir/native14.rho -o "$TMP/n14.wasm" >/dev/null 2>&1
wrc=$(cap 60 wasmtime run "$TMP/n14.wasm" >/dev/null 2>&1; echo $?)
if [ "$wrc" = 43 ]; then
  pass=$((pass + 1))
else
  echo "FAIL: native14's wasm lane must exit 43 (rc=$wrc)"
  failn=$((failn + 1))
fi
for arch in amd64 arm64; do
  cp tests/ir/native14.rho "$TMP/n14.$arch.rho"
  if cap 120 ./build/rho-self build "$TMP/n14.$arch.rho" --target=native-$arch \
      >"$TMP/n14.$arch.log" 2>&1 && [ -s "$TMP/n14.$arch.$arch" ]; then
    cp "$TMP/n14.$arch.$arch" "$TMP/demo"
    case "$arch" in amd64) plat=linux/amd64 ;; arm64) plat=linux/arm64 ;; esac
    nrc=$(cap 55 docker run --rm --platform "$plat" -v "$TMP:/smoke" $ALPINE \
          sh -c 'chmod +x /smoke/demo && /smoke/demo; echo $?' 2>&1 | tail -1)
    if [ "$nrc" = 43 ]; then
      pass=$((pass + 1))
    else
      echo "FAIL: native14 $arch must exit 43 (got '${nrc:-none}')"
      failn=$((failn + 1))
    fi
  else
    echo "FAIL native build: native14 $arch: $(tail -1 "$TMP/n14.$arch.log")"
    failn=$((failn + 1))
  fi
done
echo "native_diff: $pass pass, $failn fail"
[ "$failn" = 0 ] || exit 1
