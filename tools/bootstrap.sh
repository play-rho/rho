#!/bin/sh
# bootstrap.sh — the self-hosted toolchain ladder. Session 95's law:
# the 3h interpreted mint is an AUDIT path, never the bootstrap path.
# Levels run fastest-first; the first that fires wins and names its lane.
set -u
R=$(cd "$(dirname "$0")/.." && pwd)
cd "$R"
mkdir -p build build/ring
# the dead ship files ride home between run families (the
# sweep's own law — never mid-flight; the bootstrap start owns
# the tree by construction)
"$R"/tools/ships_sweep.sh -q 2>/dev/null || true

[ -x build/rho ] || { make > /tmp/bootstrap-make.log 2>&1 || { echo "bootstrap: make failed"; exit 1; }; }

echo "== level 1: the parked child (the cache law's own) =="
if [ -s build/ring/zz_selfcli.darwin-arm64 ]; then
  echo "bootstrap: parked child present ($(stat -f%z build/ring/zz_selfcli.darwin-arm64) bytes) — nothing to mint"
  exit 0
fi

echo "== level 2: the wasmtime first-mint (measured 4:16 whole-tree, session 95) =="
if command -v wasmtime > /dev/null 2>&1; then
  W=$(mktemp -d /tmp/rho-bootstrap.XXXXXX) || exit 1
  mkdir -p "$W/build"
  cp -R libs "$W/libs"; cp -R std "$W/std"
  find "$W" \( -name '*.darwin-arm64' -o -name '*.wasm' \) -delete
  # b-5 CUT 2 — THE VINTAGE BAKE: the child's vtag derives from
  # the digest of the sources this mint ACTUALLY COMPILES (the
  # copy's own bytes, vtag.rho excluded from its own fold). A
  # faithfully re-keyed tree bakes the same tag (idempotent); a
  # STALE tree — a compiler edit that landed without the one-shot
  # re-key — bakes the TRUE digest instead, silently healing the
  # stale-soup class at the mint: the child then plain-misses
  # every foreign-vintage store row by key, never re-emits an
  # earlier child's minted forms (the b-4 cross-vintage find's
  # law, made structural)
  "$R"/tools/inc-vtag.sh --plain "$W" -w
  if ( cd "$W" \
      && "$R/build/rho" build libs/compiler/zz_selfcli.rho -g -o mod.wasm \
      && printf 'build\nlibs/compiler/zz_selfcli.rho\nTARGET:darwin/arm64\n' > build/selfcli.txt \
      && wasmtime run --dir . mod.wasm ) \
      && [ -s "$W/libs/compiler/zz_selfcli.darwin-arm64" ]; then
    # the artifact is self-signed already (macho_static's ad-hoc seat);
    # the re-sign is defensive only
    cp "$W/libs/compiler/zz_selfcli.darwin-arm64" build/ring/zz_selfcli.darwin-arm64
    chmod +x build/ring/zz_selfcli.darwin-arm64
    codesign -f -s - build/ring/zz_selfcli.darwin-arm64 2>/dev/null || true
    rm -rf "$W"
    echo "bootstrap: wasmtime first-mint parked to build/ring"
    exit 0
  fi
  echo "bootstrap: wasmtime mint failed — falling through (see $W)"
fi

echo "== level 3: the interpreted mint (AUDIT ONLY — ~3h; from-zero, zero-tools) =="
printf 'build\nlibs/compiler/zz_selfcli.rho\nTARGET:darwin/arm64\n' > build/selfcli.txt
# measured burn (session 95): the full interpreted self-build exhausted 2^42
# ~5h in, inside the isel tail — the audit path rides 2^46 (64x the burn
# observed before death; bump again if an audit ever traps here)
exec env RHO_FUEL=$((1<<46)) ./build/rho run libs/compiler/zz_selfcli.rho
