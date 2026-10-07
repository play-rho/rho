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

# the x86_64 musl cross on this host never finished installing
# (musl-cross-make died mid-install — empty bin/); the amd64
# artifact builds INSIDE alpine (its native musl gcc) under qemu,
# one make for the whole tree
if command -v docker >/dev/null 2>&1; then
    echo "== artifact: rho-boot-$VER-linux-amd64 (docker alpine musl)"
    cap 3000 docker run --rm --platform linux/amd64 \
        -v "$ROOT":/w -w /w docker.m.daocloud.io/library/alpine:3.20 sh -c \
        'sed -i "s|dl-cdn.alpinelinux.org|mirrors.tuna.tsinghua.edu.cn|g" /etc/apk/repositories && apk add --no-cache build-base >/dev/null 2>&1 \
         && make clean >/dev/null \
         && make CC=cc \
            CFLAGS="-std=c11 -O2 -Wall -Wextra -Werror -static" \
            build/rho' \
        || fail "dockerized amd64 build"
    cp build/rho "$DIST/rho-boot-$VER-linux-amd64" || fail "amd64 copy"
    cap 600 make clean >/dev/null || fail "clean after amd64"
    cap 600 make >/dev/null || fail "native rebuild"
else
    echo "WARNING: docker absent — SKIPPING rho-boot-$VER-linux-amd64 (the release is incomplete)"
fi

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
        # linux binaries cannot execute here; docker carries the
        # hello smoke + FULL suites + the canary byte-compare on
        # each linux platform (arm64 native, amd64 under qemu —
        # both capped; the staging carries std/ + tests/ so the
        # suites resolve their use graphs; --selftest is a
        # dev-tree surface — perl/python3/wasmtime legs — and is
        # NOT part of the shipped-binary verification)
        if command -v docker >/dev/null 2>&1; then
            arch=amd64
            cap2=1800
            case "$bin" in *arm64*) arch=arm64; cap2=3600 ;; esac
            sc=$(mktemp -d) || fail "mktemp"
            cp "$bin" "$sc/rho-boot" || fail "stage $bin"
            cp -R tests std "$sc/" || fail "stage tests+std"
            echo "== docker linux/$arch: hello smoke + suites + canary ($bin)"
            cap "$cap2" docker run --rm --platform "linux/$arch" \
                -v "$sc":/w docker.m.daocloud.io/library/alpine:3.20 sh -c \
                'cd /w && ./rho-boot run tests/corpus/001_hello_test.rho || exit 1
                 ./rho-boot test tests >/tmp/s.log 2>&1 || { tail -3 /tmp/s.log; exit 1; }
                 last=$(tail -1 /tmp/s.log)
                 n=$(printf "%s\n" "$last" | sed -n "s/^\([0-9][0-9]*\)\/\([0-9][0-9]*\) passed$/\1/p")
                 m=$(printf "%s\n" "$last" | sed -n "s/^\([0-9][0-9]*\)\/\([0-9][0-9]*\) passed$/\2/p")
                 [ -n "$n" ] && [ "$n" = "$m" ] && [ "$n" -gt 0 ] || { echo "suites red: $last"; exit 1; }
                 echo "suites: $n/$m passed"
                 ./rho-boot build tests/canary/seed.rho -o mine.wasm \
                 && cmp mine.wasm tests/canary/seed.wasm \
                 && echo "linux/'"$arch"': suites + canary OK"' \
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
