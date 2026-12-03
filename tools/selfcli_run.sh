# tools/selfcli_run.sh — the self-compiler runner law (W.runner
# cuts 1+2). RUN directly, never sourced. One body owns every
# invocation of the self compiler's entry (libs/compiler/
# zz_selfcli.rho):
#
#   build/rho-self <verb> <args...>          (the internal channel)
#   sh tools/selfcli_run.sh build <src> --target=<t> ...   (boot's
#     native lane, boot/src/driver.c delegate_native — the ONE
#     translation lives here, never copied into C)
#
# RHO_SELF_RUNNER picks the road, default wasmtime:
#   wasmtime — the cached build/selfcli.wasm under wasmtime, an
#     independent per-invocation request file named by the
#     RHO_SELFCLI_REQ env row (zz_selfcli's request_path read) —
#     concurrent callers share no state and take no lock. The WASI
#     road preopens / (io_open rides fd 3, the first preopen, and
#     wasmtime resolves guest-relative paths from /), so every path
#     the caller names — relative or absolute — is normalized to
#     its /-relative form first: "/a/b.rho" rides as "a/b.rho", a
#     caller-relative "x.rho" rides as "$CWD/x.rho"; zz_selfcli
#     derives the artifact from that same normalized path, so the
#     write lands at the true host place either way.
#   native — the parked native child build/ring/zz_selfcli.darwin-
#     arm64 (tools/bootstrap.sh mints it), the child's real
#     environment carrying RHO_SELFCLI_REQ (the mac-arm64 env
#     seat). Paths stay host-native: the child's io_open resolves
#     them against its own cwd, exactly like the interpreter.
#   interp — the fallback: the ONE shared file build/selfcli.txt
#     under tools/selfcli_lock.sh's lock, boot's interpreter over
#     it (RHO_FUEL defaults to the delegate's 2^36; the
#     deterministic environ shim answers empty, so the shared file
#     is the only channel there). This branch preserves the
#     historical semantics byte-for-byte: caller cwd, shared file.
#
# Unknown runner values refuse by name (exit 2); a missing wasmtime
# refuses by name too (RHO_SELF_RUNNER=interp is the explicit
# fallback, never a silent one).
#
# The face flags answer before the channel wakes (F5's law).
set -u
: "${ROOT:=$(cd "$(dirname "$0")/.." 2>/dev/null && pwd)}"

fail() { echo "rho-self: $*" >&2; exit 2; }

case "${1:-}" in
  --help|-h)
    echo "usage: rho-self <file.rho> [flags] (the self-hosted channel; rho build --target is the user seat)"
    exit 0 ;;
  --version|-V)
    echo "rho-self 0.4.0-dev (the internal channel)"
    exit 0 ;;
esac

[ -n "${1:-}" ] || fail "a verb is required (run|test|build|fmt|ckdigest|dump-ir)"

CWD=$(pwd)
RUNNER=${RHO_SELF_RUNNER:-wasmtime}

# translate the CLI flags into the request rows (the ONE
# translation: rho-self's argv and boot's native lane share it).
# $1 = the path mode: raw (host-native paths, the native and interp
# roads) or slash (/-preopen-relative, the wasmtime road); the rest
# is the argv — the verb rides first, flag rows translate, every
# other row is a path.
emit_rows() {
  _mode=$1
  shift
  printf '%s\n' "$1"
  [ $# -gt 0 ] && shift
  for p in "$@"; do
    case "$p" in
      -g) printf 'FLAGS:g\n' ;;
      --emit-wat|-w) printf 'FLAGS:w\n' ;;
      --set=*) printf 'SET:%s\n' "${p#--set=}" ;;
      --export=*) printf 'EXPORT:%s\n' "${p#--export=}" ;;
      --target=*) printf 'TARGET:%s\n' "${p#--target=}" ;;
      --dylib=*) printf 'DYLIB:%s\n' "${p#--dylib=}" ;;
      --system-dylib=*) printf 'SYSTEMDYN:%s\n' "${p#--system-dylib=}" ;;
      --static=*) printf 'STATIC:%s\n' "${p#--static=}" ;;
      --debug) printf 'DEBUG:1\n' ;;
      --no-warn) printf 'FLAGS:q\n' ;;
      *)
        if [ "$_mode" = slash ]; then
          case "$p" in
            /*) p=${p#/} ;;
            *) p=${CWD#/}/$p ;;
          esac
        fi
        printf '%s\n' "$p"
        ;;
    esac
  done
}

case "$RUNNER" in
  wasmtime)
    command -v wasmtime >/dev/null 2>&1 \
        || fail "RHO_SELF_RUNNER=wasmtime needs wasmtime on PATH (RHO_SELF_RUNNER=interp falls back to boot's interpreter)"
    # the cached module: rebuilt only when a source moved (the
    # find -newer staleness law; the mint writes a per-pid temp
    # and renames, so two concurrent first callers cannot corrupt
    # the cache — last rename wins, both modules are identical
    # bytes by the determinism law)
    if ! { [ -f "$ROOT/build/selfcli.wasm" ] \
        && [ -z "$(find "$ROOT/libs/compiler" "$ROOT/std" -name '*.rho' \
                   -newer "$ROOT/build/selfcli.wasm" -print 2>/dev/null | head -1)" ]; }; then
      mkdir -p "$ROOT/build"
      rm -f "$ROOT/build/selfcli.$$.tmp"
      ( cd "$ROOT" && RHO_FUEL=${RHO_FUEL:-68719476736} \
        perl -e 'alarm 600; exec @ARGV' \
        "$ROOT/build/rho" build libs/compiler/zz_selfcli.rho \
        -o "$ROOT/build/selfcli.$$.tmp" ) \
        || { rm -f "$ROOT/build/selfcli.$$.tmp"; fail "cannot mint build/selfcli.wasm (boot's own build of the self compiler)"; }
      mv -f "$ROOT/build/selfcli.$$.tmp" "$ROOT/build/selfcli.wasm"
    fi
    REQ_ABS="$ROOT/build/selfcli.$$.txt"
    emit_rows slash "$@" > "$REQ_ABS"
    trap 'rm -f "$REQ_ABS" "$ROOT/build/selfcli.$$.tmp"' EXIT INT TERM
    wasmtime run --dir / --env "RHO_SELFCLI_REQ=${REQ_ABS#/}" \
        "$ROOT/build/selfcli.wasm"
    rc=$?
    trap - EXIT INT TERM
    rm -f "$REQ_ABS"
    exit $rc
    ;;
  native)
    [ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] \
        || fail "RHO_SELF_RUNNER=native needs the parked mac-arm64 child and a darwin/arm64 host"
    CHILD="$ROOT/build/ring/zz_selfcli.darwin-arm64"
    [ -x "$CHILD" ] \
        || fail "the native child is not parked at build/ring/zz_selfcli.darwin-arm64 (mint it: sh tools/bootstrap.sh, or fly RHO_SELF_RUNNER=wasmtime once)"
    REQ_ABS="$ROOT/build/selfcli.$$.txt"
    # the child's io_open resolves host paths against its own cwd
    # (the caller's), so the paths ride as given — no normalization
    emit_rows raw "$@" > "$REQ_ABS"
    trap 'rm -f "$REQ_ABS"' EXIT INT TERM
    RHO_SELFCLI_REQ="$REQ_ABS" "$CHILD"
    rc=$?
    trap - EXIT INT TERM
    rm -f "$REQ_ABS"
    exit $rc
    ;;
  interp)
    # the historical road, byte-for-byte: the ONE shared request
    # file under the mkdir lock, boot's interpreter over it, caller
    # cwd unchanged (the interpreter reads build/selfcli.txt
    # relative to it — callers at the repo root, the tools' law)
    . "$ROOT/tools/selfcli_lock.sh"
    selfcli_acquire
    emit_rows raw "$@" > "$ROOT/build/selfcli.txt"
    RHO_FUEL=${RHO_FUEL:-68719476736} \
        "$ROOT/build/rho" run "$ROOT/libs/compiler/zz_selfcli.rho"
    rc=$?
    selfcli_release
    exit $rc
    ;;
  *)
    fail "unknown RHO_SELF_RUNNER '$RUNNER' (wasmtime|native|interp)"
    ;;
esac
