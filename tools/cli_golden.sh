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
# The two runnability rows (build's default -o, pkg build) exec the
# artifact through wasmtime — a required dev dep (gate.sh checks for
# it), and deterministic for fixed bytes.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
GOLDEN=tests/cli-golden.txt
OUT=/tmp/cli-golden.out
mode="${1:-check}"
: > "$OUT"
# the pkg verbs answer to their CWD (the root is "."), so the pkg
# rows cd into the /tmp fixture and resolve the binary through PATH
# — checkout-independent rows: the golden bytes never name the tree
PATH="$ROOT/build:$PATH"
export PATH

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
# the refusals nobody had pinned: the bare face ("missing verb"),
# the missing input file per verb (run refuses at 2 through the
# module loader; test walks on to 'no tests matched' at 1), and
# the malformed --set (no '=' in the value)
rm -f /tmp/cli-missing.rho
row ./build/rho
row ./build/rho run /tmp/cli-missing.rho
row ./build/rho test /tmp/cli-missing.rho
row ./build/rho run tests/ir/native114.rho --set garbage
# build's default -o: without it the artifact lands beside the
# source as <stem>.wasm (the help line names it) — silent, exit 0,
# and the artifact must exist and run
rm -rf /tmp/cli-build-default && mkdir -p /tmp/cli-build-default
cp tests/canary/seed.rho /tmp/cli-build-default/prog.rho
row ./build/rho build /tmp/cli-build-default/prog.rho
row ls /tmp/cli-build-default/prog.wasm
row wasmtime run /tmp/cli-build-default/prog.wasm
# W.dropext: the stem cuts at the basename's last dot only — a
# dotted directory must not steal the artifact one level up (the
# extensionless basename is the live trigger: /tmp/a.b/plain used
# to build /tmp/cli-dropext/a.wasm; the dotted basename keeps
# landing beside the source — the heal must not overreach)
rm -rf /tmp/cli-dropext && mkdir -p /tmp/cli-dropext/a.b
cp tests/canary/seed.rho /tmp/cli-dropext/a.b/prog.rho
cp tests/canary/seed.rho /tmp/cli-dropext/a.b/plain
row ./build/rho build /tmp/cli-dropext/a.b/prog.rho
row ls /tmp/cli-dropext/a.b/prog.wasm
row ./build/rho build /tmp/cli-dropext/a.b/plain
row ls /tmp/cli-dropext/a.b/plain.wasm
row sh -c 'test ! -e /tmp/cli-dropext/a.wasm && echo beside'
# pkg's own seats: the bare sub-verb and install's two refusals
# (no manifest — the fixture parent carries no rho.toml, only its
# app/ and dep/ do; extra arguments)
rm -rf /tmp/cli-pkg && mkdir -p /tmp/cli-pkg/app/src /tmp/cli-pkg/dep
row ./build/rho pkg
row sh -c 'cd /tmp/cli-pkg && rho pkg install'
row ./build/rho pkg install extra
# pkg install/vendor's first E2E: a path dep round-trips through
# vendor/ (path deps are local copies — the gate's no-network law
# holds), the lock is byte-identical across a vendor rebuild, and
# `pkg build` emits a runnable artifact (ecosystem.md §1's
# acceptance law)
printf 'name = "dep"\nversion = "0.1.0"\n' > /tmp/cli-pkg/dep/rho.toml
printf 'pub fn triple(x: i32) -> i32 {\n  return x * 3;\n}\n' > /tmp/cli-pkg/dep/lib.rho
printf 'use dep;\nfn main() -> i32 {\n  printf("triple={}\\n", dep.triple(14));\n  return 0;\n}\n' > /tmp/cli-pkg/app/src/main.rho
row sh -c 'cd /tmp/cli-pkg/app && rho pkg init app'
row sh -c 'cd /tmp/cli-pkg/app && rho pkg add ../dep dep'
row cat /tmp/cli-pkg/app/rho.toml
row sh -c 'cd /tmp/cli-pkg/app && rho pkg install'
row sh -c 'cd /tmp/cli-pkg/app && rho pkg lock'
row cat /tmp/cli-pkg/app/rho.lock
row sh -c 'cd /tmp/cli-pkg/app && rho pkg vendor'
row sh -c 'cd /tmp/cli-pkg/app && rho pkg lock'
row cat /tmp/cli-pkg/app/rho.lock
row sh -c 'cd /tmp/cli-pkg/app && rho pkg build src/main.rho -o out.wasm'
row wasmtime run /tmp/cli-pkg/app/out.wasm
# the unknown-dep refusal: a path with no lib.rho facade, named by
# the manifest's own spelling
row sh -c 'cd /tmp/cli-pkg/app && rho pkg add ../nowhere dep2'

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
