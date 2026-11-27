#!/bin/sh
# cli_golden.sh — F5's gate leg: the CLI contract's golden rows.
# Every face answers --help/--version; fmt's --check refuses an
# unformatted file by name; run's `--` pins argv; unknown targets
# and misplaced flags refuse with exit 2. Output is byte-compared
# against tests/cli-golden.txt (regenerate with --regen after a
# DELIBERATE surface change, in the same commit).
#
# Not here by design: -O's happy path (host-dependent wasm-opt),
# the native delegation's E2E (native_smoke owns it), the LSP face.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
GOLDEN=tests/cli-golden.txt
OUT=/tmp/cli-golden.out
mode="${1:-check}"
: > "$OUT"

row() {
    printf '== %s\n' "$*" >> "$OUT"
    "$@" >> "$OUT" 2>&1
    printf '[exit %d]\n' "$?" >> "$OUT"
}

# the face flags
row ./build/rho --help
row ./build/rho --version
row ./build/rho -V extra
row ./build/rho pkg --version
row ./build/rho pkg --help
# fmt's seats: a formatted file passes --check, an unformatted one
# refuses by name; -w rewrites in place
printf 'fn main() -> i32 {\n  return 0;\n}\n' > /tmp/cli-fmt-ok.rho
printf 'fn main() -> i32 {\n  return 0; }\n' > /tmp/cli-fmt-bad.rho
row ./build/rho fmt --check /tmp/cli-fmt-ok.rho
row ./build/rho fmt --check /tmp/cli-fmt-bad.rho
row ./build/rho fmt -w /tmp/cli-fmt-bad.rho
row ./build/rho fmt --check /tmp/cli-fmt-bad.rho
# run's pinned argv (native114's own shape: n= last=)
row ./build/rho run tests/ir/native114.rho -- alpha beta
# the refusals: unknown target (a retired spelling probes the
# closed table's refusal), -O off the build verb, -- off run
row ./build/rho build tests/canary/seed.rho --target=native-riscv
row ./build/rho run tests/canary/seed.rho -O
row ./build/rho check tests/canary/seed.rho -- x
# -O's version-pin refusal: a shadowed wasm-opt (a fake version on
# PATH) refuses BY NAME — deterministic everywhere (the fake ships
# with the leg itself)
mkdir -p /tmp/cli-fake-wasmopt
printf '#!/bin/sh\necho "wasm-opt version 999"\n' > /tmp/cli-fake-wasmopt/wasm-opt
chmod +x /tmp/cli-fake-wasmopt/wasm-opt
row env PATH=/tmp/cli-fake-wasmopt:/usr/bin:/bin ./build/rho build tests/canary/seed.rho -o /tmp/cli-o.wasm -O
# the run `--` edge: a bare separator with NO args (argv = the
# program name alone)
row ./build/rho run tests/ir/native114.rho --

if [ "$mode" = "--regen" ]; then
    cp "$OUT" "$GOLDEN"
    echo "cli_golden: regenerated $GOLDEN"
    exit 0
fi
if cmp -s "$OUT" "$GOLDEN"; then
    echo "cli_golden: $(grep -c '^\[exit' "$GOLDEN") rows byte-identical"
    exit 0
fi
echo "cli_golden: DRIFT — the CLI surface changed; if deliberate, regenerate with --regen in the same commit" >&2
diff "$GOLDEN" "$OUT" | head -10 >&2
exit 1
