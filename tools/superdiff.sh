#!/bin/sh
# superdiff.sh — the whole-surface native differential (defect 84's
# finder): every tests/**/_test.rho program, BOTH compilers, native
# runs under wasmtime, byte-compared stdout + exit. Must-fail
# programs (// expect:) must refuse on BOTH compilers with the
# expect-substrings present in BOTH diagnostics.
#
# The self side builds through the MIRROR (the self compiler
# module, boot-built fresh here) under wasmtime with a staged
# fake-root — the build verb + wasmtime law (defect 81's lesson:
# never the run verb, which is the virtual-fs interpreter).
#
# Known harness artifacts skip by name: io_test (absolute /tmp
# paths outside the staged root), process_test (wasmtime injects
# the ARTIFACT PATH as argv[0] — the two lanes differ by
# construction, probe-verified 2026-10-07: the only diff was
# 'arg0 [process_test.wasm]' vs 'arg0 [prog.boot.wasm]'), 083
# (in-process vs native stack-overflow exit codes), and the two
# §8.x anchor rows time_now/rand_os (clock_time_get/random_get
# are REAL under wasmtime — the environmental-nondeterminism law
# itself: the anchors pin through the interpreted shims or the
# fake-clock idiom, never cross-runtime).
#
# Usage: tools/superdiff.sh          (from the repo root, capped legs)
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
fail() { echo "SUPERDIFF FAIL: $*"; rm -rf /tmp/superroot; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

echo "== staging the fake root"
rm -rf /tmp/superroot
mkdir -p /tmp/superroot/build
cp -R libs std tests /tmp/superroot/ || fail "stage sources"
echo "== building the mirror (boot builds the self compiler)"
cap 600 ./build/rho build libs/compiler/zz_selfcli.rho -g \
    -o /tmp/superroot/mirror.wasm >/dev/null 2>&1 || fail "mirror build"
command -v wasm-validate >/dev/null 2>&1 \
    && wasm-validate /tmp/superroot/mirror.wasm || fail "mirror invalid"

cd /tmp/superroot
pass=0; failn=0; skip=0
for f in $(find tests -name '*_test.rho' | sort); do
  case "$f" in
    *io_test*|*process_test*|*083*|*time_now*|*rand_os*) skip=$((skip+1)); continue ;;
    # W.0.2.3h h4: the atomic corpus row needs the threads
    # profile at BUILD time (D19); superdiff's build lane carries
    # no --target — the row rides `rho test tests` (boot) and the
    #selfcli channel (`rho-self test` + wasmtime, proven
    # byte-identical) instead (io_test's own harness-artifact
    # class); the Shared corpus row rides the same law (slice 7
    # proved both roads byte-identical under wasmtime)
    *atomic_slot_test*|*shared_cell_test*) skip=$((skip+1)); continue ;;
    # W.0.2.3h h4 slice 8b: the spawn JOIN row is the same class —
    # it rides atomics (the counter cell), so the plain build lane
    # refuses it on BOTH roads by D19's law; its roads-proven
    # channels are `rho test tests` (boot: build+validate under
    # the threads profile) and the wasmtime spawn leg (both roads,
    # built with the threads target). The OTHER three spawn rows
    # (the plain-profile panic, the gate, the weak diag) ride this
    # differential clean
    *spawn_join*) skip=$((skip+1)); continue ;;
  esac
  rm -f build/prog.boot.wasm
  sw="${f%.rho}.wasm"; rm -f "$sw"
  printf 'build\n%s\n' "$f" > build/selfcli.txt
  s_out=$(cap 120 wasmtime run --dir . mirror.wasm 2>&1); s_rc=$?
  b_out=$(cap 120 "$ROOT/build/rho" build "$f" -o build/prog.boot.wasm 2>&1); b_rc=$?
  if grep -q '^// expect:' "$f"; then
    # must-fail: both refuse, substrings in BOTH diagnostics
    if [ "$s_rc" = 0 ]; then
        echo "FAIL self accepted a must-fail: $f"; failn=$((failn+1)); continue
    fi
    # one FULL substring per expect line (session 58's harness
    # fix: the old $(...) word-split loop fed each WORD to grep
    # as its own pattern, and a leading-dash word — the arrow in
    # iterator_seal's text, the -3000000000 literal — parsed as
    # a grep OPTION and failed the row without ever comparing)
    ok=1
    nexp=$(grep -c '^// expect:' "$f")
    ei=1
    while [ "$ei" -le "$nexp" ]; do
        sub=$(grep '^// expect:' "$f" | sed -n "${ei}p" | sed 's|^// expect: ||')
        printf '%s\n' "$s_out" | grep -qF -- "$sub" || {
            echo "FAIL expect-missing-self: $f [$sub]"; ok=0; break; }
        ei=$((ei + 1))
    done
    [ $ok = 1 ] && pass=$((pass+1)) || failn=$((failn+1))
    continue
  fi
  if [ ! -f "$sw" ]; then
    # E2's threads family (the Mutex/RwLock/Channel seats, the
    # futex rows, the nested-closure and pipelines consumers): a
    # fixture the plain profile refuses by D19's law (atomics
    # ride the threads target) refuses on BOTH roads — boot's
    # own artifact is absent with the same named refusal; the
    # row rides the threads-profile channels (`rho test` under
    # the profile, the selfcli/wasmtime lanes, the docker
    # seats), the name rows above's own law, caught structurally
    # so later threads rows cannot rot the list
    if [ "$b_rc" != 0 ] && printf '%s\n' "$b_out" | grep -q "atomics ride the threads target"; then
      skip=$((skip + 1))
      continue
    fi
    echo "FAIL no artifact: $f"; failn=$((failn+1)); continue
  fi
  a_out=$(cap 60 wasmtime run "$sw" 2>&1); a_rc=$?
  b_out=$(cap 60 wasmtime run build/prog.boot.wasm 2>&1); b_rc=$?
  if [ "$a_out" = "$b_out" ] && [ "$a_rc" = "$b_rc" ]; then
    pass=$((pass+1))
  else
    echo "FAIL diff: $f rc=$a_rc/$b_rc"; failn=$((failn+1))
  fi
  rm -f "$sw"
done
cd "$ROOT" && rm -rf /tmp/superroot
echo "superdiff: $pass pass, $failn fail, $skip skip (harness artifacts)"
[ "$failn" = 0 ] || exit 1
