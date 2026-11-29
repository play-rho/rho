#!/bin/sh
# native_diff.sh — Phase N's differential native leg (N1.0's own
# definition: "same corpus -> same stdout + exit, binary spawned
# instead of interpreted"): the IN-SURFACE corpus (tests/ir/
# native*.rho), wasm side (boot build + wasmtime) vs native side
# (rho-self --target=native-* + docker exec), stdout AND exit
# compared. H3 activated the stdout column (the string pool +
# nprint_str + the per-call-site fmt walk); native2 — the slice-8
# string REFUSAL fixture — builds and runs natively now (42 both
# lanes), and the honest gate moved to the fmt/width family
# (native17..23: wasm runs them, the native build refuses BY NAME).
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
  cap 60 wasmtime run "$TMP/$base.wasm" >"$TMP/$base.wout" 2>/dev/null; wrc=$?
  # the native lane: the CLI seam, both arches (the fixture's
  # module siblings ride along — a `use` resolves beside the file)
  for arch in amd64 arm64; do
    cp "$f" "$TMP/$base.linux-$arch.rho"
    if [ -f "tests/ir/${base}lib.rho" ]; then
      cp "tests/ir/${base}lib.rho" "$TMP/${base}lib.rho"
    fi
    cap 120 ./build/rho-self build "$TMP/$base.linux-$arch.rho" --target=linux/$arch \
        >"$TMP/$base.linux-$arch.log" 2>&1 \
        || { echo "FAIL native build: $f $arch: $(tail -1 "$TMP/$base.linux-$arch.log")"; failn=$((failn+1)); continue; }
    [ -s "$TMP/$base.linux-$arch.linux-$arch" ] || { echo "FAIL no artifact: $f $arch"; failn=$((failn+1)); continue; }
    cp "$TMP/$base.linux-$arch.linux-$arch" "$TMP/demo"
    case "$arch" in amd64) plat=linux/amd64 ;; arm64) plat=linux/arm64 ;; esac
    out=$(cap 55 docker run --rm --platform "$plat" -v "$TMP:/smoke" "$ALPINE" \
          sh -c 'chmod +x /smoke/demo && /smoke/demo; echo rc=$?' 2>&1)
    nrc=$(printf '%s\n' "$out" | sed -n 's/^rc=//p')
    # H3's stdout column: the program's bytes above the rc line
    nout=$(printf '%s\n' "$out" | sed '$d')
    woutstr=$(cat "$TMP/$base.wout")
    if [ "$nrc" = "$wrc" ] && [ "$nout" = "$woutstr" ]; then
      pass=$((pass + 1))
      say_ok=1
    else
      echo "FAIL diff: $f $arch wasm=$wrc/'$woutstr' native='${nrc:-none}'/'$nout'"
      failn=$((failn + 1))
    fi
  done
done
# native2 (H3 UNREFUSED it): the slice-8 string program — once
# the seam's honest refusal, now a full differential row: len over
# the pooled pair, the release through the pool-guarded kernel,
# rc 42 on BOTH lanes
cap 60 ./build/rho build tests/ir/native2.rho -o "$TMP/n2.wasm" >/dev/null 2>&1
cap 60 wasmtime run "$TMP/n2.wasm" >/dev/null 2>&1; n2rc=$?
if [ "$n2rc" = 42 ]; then
  pass=$((pass + 1))
else
  echo "FAIL: native2's wasm lane must exit 42 (rc=$n2rc)"
  failn=$((failn + 1))
fi
for arch in amd64 arm64; do
  cp tests/ir/native2.rho "$TMP/n2.linux-$arch.rho"
  if cap 120 ./build/rho-self build "$TMP/n2.linux-$arch.rho" --target=linux/$arch \
      >"$TMP/n2.linux-$arch.log" 2>&1 && [ -s "$TMP/n2.linux-$arch.linux-$arch" ]; then
    cp "$TMP/n2.linux-$arch.linux-$arch" "$TMP/demo"
    case "$arch" in amd64) plat=linux/amd64 ;; arm64) plat=linux/arm64 ;; esac
    nrc=$(cap 55 docker run --rm --platform "$plat" -v "$TMP:/smoke" "$ALPINE" \
          sh -c 'chmod +x /smoke/demo && /smoke/demo; echo $?' 2>&1 | tail -1)
    if [ "$nrc" = 42 ]; then
      pass=$((pass + 1))
    else
      echo "FAIL: native2 $arch must exit 42 (got '${nrc:-none}')"
      failn=$((failn + 1))
    fi
  else
    echo "FAIL native build: native2 $arch: $(tail -1 "$TMP/n2.linux-$arch.log")"
    failn=$((failn + 1))
  fi
done
# native15/16 (H3): the stdout rows — printf per call site over
# the pool; stdout, stderr, and the exit all compared across the
# lanes (native16's eprintf rides the stderr capture; the streams
# ride docker's OWN stdout in two runs — guest-created files over
# the bind flake under container churn, the marker channel never
# has). W.TV2: the probes batch into ONE container per arch (a
# driver script runs every binary's OUT and ERR passes with @@
# delimiters); the per-fixture records, comparisons and FAIL
# messages are byte-identical to the per-container form, ~50
# cold docker starts saved
PROBES="native15 native16 native17 native18 native19 native20 native21 native22 native23 native24 native25 native26 native27 native28 native29 native30 native31 native32 native33 native34 native35 native36 native38 native40 native41 native43"
for probe in $PROBES; do
  cap 60 ./build/rho build tests/ir/$probe.rho -o "$TMP/$probe.wasm" >/dev/null 2>&1
  for arch in amd64 arm64; do
    cp tests/ir/$probe.rho "$TMP/$probe.linux-$arch.rho"
    cap 120 ./build/rho-self build "$TMP/$probe.linux-$arch.rho" --target=linux/$arch \
        >"$TMP/$probe.linux-$arch.log" 2>&1 \
        || { echo "FAIL native build: $probe $arch: $(tail -1 "$TMP/$probe.linux-$arch.log")"; failn=$((failn + 1)); continue; }
    cp "$TMP/$probe.linux-$arch.linux-$arch" "$TMP/p_$probe.linux-$arch.bin"
  done
done
for arch in amd64 arm64; do
  case "$arch" in amd64) plat=linux/amd64 ;; arm64) plat=linux/arm64 ;; esac
  # the batched driver: each binary runs twice (the OUT pass with
  # stderr discarded + the rc line; the ERR pass with stdout
  # discarded), delimited per probe
  {
    echo 'cd /smoke'
    for probe in $PROBES; do
      [ -s "$TMP/p_$probe.linux-$arch.bin" ] || continue
      echo "chmod +x p_$probe.linux-$arch.bin"
      echo "echo \"@@ $probe OUT\""
      echo "./p_$probe.linux-$arch.bin 2>/dev/null; echo rc=\$?"
      echo "echo \"@@ $probe ERR\""
      echo "./p_$probe.linux-$arch.bin 2>&1 >/dev/null"
      echo "echo \"@@ $probe END\""
    done
  } > "$TMP/batch_$arch.sh"
  cap 110 docker run --rm --platform "$plat" -v "$TMP:/smoke" "$ALPINE" \
      sh /smoke/batch_$arch.sh > "$TMP/batch_$arch.out" 2>/dev/null
  # slice the records back out (the driver's own echo delimiters;
  # a missing record leaves the comparison empty and the row fails)
  awk -v dir="$TMP" -v arch="$arch" '
    /^@@ / { name = $2; mode = $3; next }
    mode == "OUT" || mode == "ERR" {
      file = sprintf("%s/%s.%s.%s", dir, name, arch, tolower(mode))
      print > file
    }
  ' "$TMP/batch_$arch.out" || true
done
for probe in $PROBES; do
  woutv=$(cap 60 wasmtime run "$TMP/$probe.wasm" 2>"$TMP/$probe.werr"); wrc=$?
  werrv=$(cat "$TMP/$probe.werr")
  for arch in amd64 arm64; do
    [ -s "$TMP/p_$probe.linux-$arch.bin" ] || continue
    [ -f "$TMP/$probe.linux-$arch.out" ] || { echo "FAIL: $probe $arch diverged (no batched record)"; failn=$((failn + 1)); continue; }
    outraw=$(cat "$TMP/$probe.linux-$arch.out")
    nrc=$(printf '%s\n' "$outraw" | sed -n 's/^rc=//p')
    noutv=$(printf '%s\n' "$outraw" | sed '$d')
    nerrv=$(cat "$TMP/$probe.linux-$arch.err" 2>/dev/null)
    if [ "$nrc" = "$wrc" ] && [ "$noutv" = "$woutv" ] && [ "$nerrv" = "$werrv" ]; then
      pass=$((pass + 1))
    else
      echo "FAIL: $probe $arch diverged (rc $nrc vs $wrc; out '$noutv' vs '$woutv'; err '$nerrv' vs '$werrv')"
      failn=$((failn + 1))
    fi
  done
done
# the fmt/width honest gates: the wasm lane RUNS them; the
# native build REFUSES with the named text (H3 cut 5 unrefused
# native26, 6a the text directives, 6b the int directives, 6c the
# base family, 7b the format verb's plain holes, 7c-1 the
# decimal int holes, 7c-2 the base family, 7c-3 the string
# directives, 7c-4 the bool holes, F3 the f64 hole (native17 is
# the float suite now, riding the differential list above), R6
# the aggregate tail (native34/40 ride the differential list) —
# the remaining named gates: Show elements inside aggregates
# (native45) and the int<->float cast boundary (native46 float->
# int — the N1.0 close-out catch, it used to die in a class
# confusion instead of refusing; native47 int->float, always
# clean) — the wasm lanes run, the native builds refuse by name
for probe in native45 native46 native47; do
  cap 60 ./build/rho build tests/ir/$probe.rho -o "$TMP/$probe.wasm" >/dev/null 2>&1
  cap 60 wasmtime run "$TMP/$probe.wasm" >/dev/null 2>&1
  if [ $? -lt 126 ]; then
    pass=$((pass + 1))
  else
    echo "FAIL: $probe's wasm lane must run"
    failn=$((failn + 1))
  fi
  cp tests/ir/$probe.rho "$TMP/$probe.g.rho"
  if cap 120 ./build/rho-self build "$TMP/$probe.g.rho" --target=linux/amd64 \
      >"$TMP/$probe.g.log" 2>&1; then
    echo "FAIL: $probe must refuse on the native side"
    failn=$((failn + 1))
  else
    pass=$((pass + 1))
  fi
done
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
  cp tests/ir/native9.rho "$TMP/n9.linux-$arch.rho"
  if cap 120 ./build/rho-self build "$TMP/n9.linux-$arch.rho" --target=linux/$arch >"$TMP/n9.linux-$arch.log" 2>&1; then
    cp "$TMP/n9.linux-$arch.linux-$arch" "$TMP/demo"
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
    echo "FAIL native build: native9 $arch: $(tail -1 "$TMP/n9.linux-$arch.log")"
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
  cp tests/ir/native10.rho "$TMP/n10.linux-$arch.rho"
  if cap 120 ./build/rho-self build "$TMP/n10.linux-$arch.rho" --target=linux/$arch \
      >"$TMP/n10.linux-$arch.log" 2>&1 && [ -s "$TMP/n10.linux-$arch.linux-$arch" ]; then
    cp "$TMP/n10.linux-$arch.linux-$arch" "$TMP/demo"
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
    echo "FAIL native build: native10 $arch: $(tail -1 "$TMP/n10.linux-$arch.log")"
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
  cp tests/ir/native11.rho "$TMP/n11.linux-$arch.rho"
  if cap 120 ./build/rho-self build "$TMP/n11.linux-$arch.rho" --target=linux/$arch \
      >"$TMP/n11.linux-$arch.log" 2>&1 && [ -s "$TMP/n11.linux-$arch.linux-$arch" ]; then
    cp "$TMP/n11.linux-$arch.linux-$arch" "$TMP/demo"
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
    echo "FAIL native build: native11 $arch: $(tail -1 "$TMP/n11.linux-$arch.log")"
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
  cp tests/ir/native12.rho "$TMP/n12.linux-$arch.rho"
  if cap 120 ./build/rho-self build "$TMP/n12.linux-$arch.rho" --target=linux/$arch \
      >"$TMP/n12.linux-$arch.log" 2>&1 && [ -s "$TMP/n12.linux-$arch.linux-$arch" ]; then
    cp "$TMP/n12.linux-$arch.linux-$arch" "$TMP/demo"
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
    echo "FAIL native build: native12 $arch: $(tail -1 "$TMP/n12.linux-$arch.log")"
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
  cp tests/ir/native14.rho "$TMP/n14.linux-$arch.rho"
  if cap 120 ./build/rho-self build "$TMP/n14.linux-$arch.rho" --target=linux/$arch \
      >"$TMP/n14.linux-$arch.log" 2>&1 && [ -s "$TMP/n14.linux-$arch.linux-$arch" ]; then
    cp "$TMP/n14.linux-$arch.linux-$arch" "$TMP/demo"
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
    echo "FAIL native build: native14 $arch: $(tail -1 "$TMP/n14.linux-$arch.log")"
    failn=$((failn + 1))
  fi
done
echo "native_diff: $pass pass, $failn fail"
[ "$failn" = 0 ] || exit 1
