#!/bin/sh
# release.sh — build the 0.2.0 release artifacts (TODO H2.3):
#   rho-boot-<ver>-darwin-aarch64     (native clang)
#   rho-boot-<ver>-linux-arm64        (aarch64-linux-musl cross)
#   rho-boot-<ver>-linux-amd64        (x86_64-linux-musl cross)
#   rho-<ver>.wasm                    (the self-hosted compiler, one
#                                      module, built by boot — spec §10)
#   SHA256SUMS                        (over every artifact)
#
# Laws: every leg time-capped; the wasm artifact wasm-validates and
# rebuilds byte-identically (the determinism canary law); missing
# cross toolchains SKIP their leg with a loud warning (the release is
# only cut whole — check the log).
#
# Usage: tools/release.sh <version>   (e.g. tools/release.sh 0.2.0)

set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

VER="${1:?usage: tools/release.sh <version>}"
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }
fail() { echo "RELEASE FAIL: $*"; exit 1; }

DIST=dist
rm -rf "$DIST"
mkdir -p "$DIST"

echo "== release $VER: fresh boot build"
cap 600 make clean >/dev/null || fail "make clean"
cap 600 make >/dev/null || fail "make"

echo "== artifact: rho-boot-$VER-darwin-aarch64 (native)"
cp build/rho "$DIST/rho-boot-$VER-darwin-aarch64" || fail "native copy"

cross() {   # <cc> <out>
    # ~/cross/bin (the messense toolchains, direct download) first
    if [ -x "$HOME/cross/bin/$1" ]; then
        set -- "$HOME/cross/bin/$1" "$2"
    fi
    if command -v "$1" >/dev/null 2>&1; then
        echo "== artifact: $2 (cross $1)"
        cap 600 make clean >/dev/null || fail "clean for cross"
        cap 600 make CC="$1" \
            CFLAGS="-std=c11 -O2 -Wall -Wextra -Werror -static" \
            build/rho >/dev/null 2>&1 \
            || fail "cross build $1"
        cp build/rho "$DIST/$2" || fail "cross copy"
        cap 600 make clean >/dev/null || fail "clean after cross"
        cap 600 make >/dev/null || fail "native rebuild"
    else
        echo "WARNING: $1 not found — SKIPPING $2 (the release is incomplete)"
    fi
}

cross aarch64-linux-musl-cc "rho-boot-$VER-linux-arm64"
cross x86_64-linux-musl-cc "rho-boot-$VER-linux-amd64"

echo "== artifact: rho-$VER.wasm (the self-hosted compiler, boot-built)"
cap 600 ./build/rho build libs/compiler/zz_selfcli.rho -g \
    -o "$DIST/rho-$VER.wasm" || fail "compiler wasm build"
command -v wasm-validate >/dev/null 2>&1 \
    && cap 120 wasm-validate "$DIST/rho-$VER.wasm" \
    || fail "compiler wasm does not validate"
# determinism: rebuild byte-identical
cap 600 ./build/rho build libs/compiler/zz_selfcli.rho -g \
    -o "$DIST/rho-$VER.rebuild.wasm" || fail "compiler wasm rebuild"
cmp -s "$DIST/rho-$VER.wasm" "$DIST/rho-$VER.rebuild.wasm" \
    || fail "compiler wasm rebuild diverges (determinism law)"
rm "$DIST/rho-$VER.rebuild.wasm"

echo "== the canary law: every rho-boot build agrees on seed.wasm"
for bin in "$DIST"/rho-boot-*; do
    [ -x "$bin" ] || continue
    case "$bin" in
    *linux*)
        # linux binaries cannot execute here; docker carries the full
        # selftest + the canary byte-compare on each linux platform
        # (arm64 native, amd64 under qemu — both capped)
        if command -v docker >/dev/null 2>&1; then
            arch=amd64
            case "$bin" in *arm64*) arch=arm64 ;; esac
            sc=$(mktemp -d) || fail "mktemp"
            cp "$bin" "$sc/rho-boot" || fail "stage $bin"
            cp tests/canary/seed.rho tests/canary/seed.wasm "$sc/" || fail "stage canary"
            echo "== docker linux/$arch: full selftest + canary ($bin)"
            cap 1800 docker run --rm --platform "linux/$arch" \
                -v "$sc":/w alpine:3.20 sh -c \
                'cd /w && ./rho-boot --selftest >/dev/null \
                 && ./rho-boot build seed.rho -o mine.wasm \
                 && cmp mine.wasm seed.wasm \
                 && echo "linux/'"$arch"': selftest + canary OK"' \
                || { rm -rf "$sc"; fail "linux/$arch verification failed"; }
            rm -rf "$sc"
        else
            echo "WARNING: docker absent — $bin canary UNVERIFIED (the release is incomplete)"
        fi
        continue ;;
    esac
    cap 120 "$bin" build tests/canary/seed.rho -o /tmp/rel-seed.wasm \
        || fail "$bin cannot build the canary"
    cmp -s /tmp/rel-seed.wasm tests/canary/seed.wasm \
        || fail "$bin: canary bytes diverge from the committed pin"
done

echo "== SHA256SUMS"
( cd "$DIST" && shasum -a 256 * > SHA256SUMS ) || fail "shasum"
cat "$DIST/SHA256SUMS"

echo "release $VER staged under dist/ — verify, then tag v$VER"
