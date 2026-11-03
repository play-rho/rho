#!/bin/sh
# RC re-measure corpus collector (S1.3 CUT 4 item 3)
# Drives the instrumented self compiler (wasmtime-hosted, dump flags
# baked ON) over the corpus, one build/selfcli.txt request per fixture,
# capturing the RCD/RCS stderr per fixture. Worktree-only.
set -u
cd /tmp/rcrm
BANK=/tmp/rcrm/build/rcrm-bank
mkdir -p "$BANK/dump"
FIX=$(ls tests/ir/*.rho tests/lang/weak_*.rho tests/lang/tuple_agg_release_test.rho tests/lang/tuple_agg_witness_test.rho tests/lang/tuple_field_walker_test.rho tests/lang/tuple_slice_cell_test.rho tests/lang/enum_slice_cell_test.rho tests/lang/walker_word_zero_test.rho tests/lang/strong_cycle_leak_test.rho)
for f in $FIX; do
  key=$(echo "$f" | sed 's|/|_|g; s|\.rho$||')
  printf 'build\n%s\nTARGET:native-mac-arm64\n' "$f" > build/selfcli.txt
  wasmtime run --dir . /tmp/rcrm/mod.wasm > /dev/null 2> "$BANK/dump/$key.err"
  rc=$?
  art="${f%.rho}.mac-arm64"
  if [ $rc -eq 0 ] && [ -f "$art" ]; then
    echo "OK   $f"
  else
    echo "FAIL $f rc=$rc"
  fi
  rm -f "$art"
done
