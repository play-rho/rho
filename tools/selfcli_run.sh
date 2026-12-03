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
#     road has ONE preopen (io_open rides fd 3, the first preopen),
#     so the road runs from the tree root with `--dir .`: the
#     module loader resolves the reserved std/ against the process
#     cwd — the interpreter's own law — and every request path is
#     normalized ROOT-relative first (an absolute path under $ROOT
#     strips the prefix; a caller-relative path is anchored at the
#     caller's cwd, then stripped when the result is under $ROOT;
#     DYLIB:/STATIC: rows normalize the same way — SYSTEMDYN: is a
#     library NAME, never a path, and rides raw). A path outside
#     the tree refuses by name: stage it under the tree (the gate
#     sandbox law) or take the interp/native roads, whose io opens
#     host paths directly.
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

# -o refuses at the face (the face answers before the channel
# wakes): the request channel has no -o row on any road — the self
# artifact derives beside the source (<stem>.wasm, the symbol
# policy), and the user seat's -o is boot's driver's own (its
# delegate renames FROM the derived artifact). Feeding `-o PATH` to
# the channel would mint two garbage path rows; the flag refuses by
# name, every road identically (the refusal sits before the runner
# switch on purpose — parity by construction).
for p in "$@"; do
  [ "$p" = "-o" ] \
      && fail "-o is not a self-road flag — the artifact derives beside the source (<stem>.wasm); rho build owns -o"
done

# translate the CLI flags into the request rows (the native and
# interp roads: host-native paths, the caller's argv rides as
# given). The rest is the argv — the verb rides first, flag rows
# translate, every other row is a path. (The wasmtime road has its
# own translator below: ROOT-relative normalization + staging.)
emit_rows() {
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
      *) printf '%s\n' "$p" ;;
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
        perl -e 'alarm 900; exec @ARGV' \
        "$ROOT/build/rho" build libs/compiler/zz_selfcli.rho \
        -o "$ROOT/build/selfcli.$$.tmp" ) \
        || { rm -f "$ROOT/build/selfcli.$$.tmp"; fail "cannot mint build/selfcli.wasm (boot's own build of the self compiler)"; }
      mv -f "$ROOT/build/selfcli.$$.tmp" "$ROOT/build/selfcli.wasm"
    fi
    # THE A7 SEAT (build a source that lives outside the tree):
    # the one preopen is the tree root, so an out-of-tree source is
    # STAGED — its containing directory copies (whole: sibling
    # modules and the package shape ride along, and every
    # directory-tree law — pkg_dir containment, field privacy,
    # orphan homes — sees the same relative shape) under
    # build/selfcli-stage.$$ — the run compiles the copy (content
    # digests are byte-keyed, the vintage law: a faithful copy
    # bakes the same tag), and the ARTIFACTS move back beside the
    # original source after. In-tree paths stage nothing.
    # norm_or_stage sets _NP (never prints: the staging side
    # effects must land in THIS shell, not a command substitution)
    STAGE="$ROOT/build/selfcli-stage.$$"
    STAGED_SOURCES=""
    norm_or_stage() {
      _p=$1
      case "$_p" in
        /*) : ;;
        *) _p=$CWD/$_p ;;
      esac
      case "$_p" in
        "$ROOT") _NP="." ;;
        "$ROOT"/*) _NP=${_p#"$ROOT"/} ;;
        *)
          [ -e "$_p" ] || { echo "rho-self: cannot read '$_p'" >&2; return 1; }
          _sdir=$(dirname "$_p")
          _sbase=$(basename "$_sdir")
          mkdir -p "$STAGE"
          rm -rf "$STAGE/$_sbase"
          cp -R "$_sdir" "$STAGE/$_sbase" \
              || { echo "rho-self: cannot stage '$_p' (the wasmtime road's one preopen is $ROOT)" >&2; return 1; }
          STAGED_SOURCES="$STAGED_SOURCES $_p"
          _NP="build/selfcli-stage.$$/${_sbase}/$(basename "$_p")"
          ;;
      esac
      return 0
    }
    REQ_REL="build/selfcli.$$.txt"
    REQ_ABS="$ROOT/$REQ_REL"
    : > "$REQ_ABS"
    emit_rows_wasm() {
      printf '%s\n' "$1" >> "$REQ_ABS"
      [ $# -gt 0 ] && shift
      for p in "$@"; do
        case "$p" in
          -g) printf 'FLAGS:g\n' >> "$REQ_ABS" ;;
          --emit-wat|-w) printf 'FLAGS:w\n' >> "$REQ_ABS" ;;
          --set=*) printf 'SET:%s\n' "${p#--set=}" >> "$REQ_ABS" ;;
          --export=*) printf 'EXPORT:%s\n' "${p#--export=}" >> "$REQ_ABS" ;;
          --target=*) printf 'TARGET:%s\n' "${p#--target=}" >> "$REQ_ABS" ;;
          --system-dylib=*) printf 'SYSTEMDYN:%s\n' "${p#--system-dylib=}" >> "$REQ_ABS" ;;
          --debug) printf 'DEBUG:1\n' >> "$REQ_ABS" ;;
          --no-warn) printf 'FLAGS:q\n' >> "$REQ_ABS" ;;
          --dylib=*)
            norm_or_stage "${p#--dylib=}" \
              || { rm -f "$REQ_ABS"; rm -rf "$STAGE"; exit 2; }
            printf 'DYLIB:%s\n' "$_NP" >> "$REQ_ABS"
            ;;
          --static=*)
            norm_or_stage "${p#--static=}" \
              || { rm -f "$REQ_ABS"; rm -rf "$STAGE"; exit 2; }
            printf 'STATIC:%s\n' "$_NP" >> "$REQ_ABS"
            ;;
          *)
            norm_or_stage "$p" \
              || { rm -f "$REQ_ABS"; rm -rf "$STAGE"; exit 2; }
            printf '%s\n' "$_NP" >> "$REQ_ABS"
            ;;
        esac
      done
    }
    emit_rows_wasm "$@"
    trap 'rm -f "$REQ_ABS" "$ROOT/build/selfcli.$$.tmp"; rm -rf "$STAGE"' EXIT INT TERM
    # guest cwd = the tree root (the `--dir .` preopen, fd 3): the
    # reserved std/ resolves against it and every normalized path
    # in the request is ROOT-relative
    ( cd "$ROOT" && wasmtime run --dir . \
        --env "RHO_SELFCLI_REQ=$REQ_REL" build/selfcli.wasm )
    rc=$?
    # the staged copies' artifacts move back beside their originals
    # (the A7 law: the artifact lands beside the source; driver.c
    # renames to -o from THERE, so the move-back must precede it)
    for _orig in $STAGED_SOURCES; do
      _dir=$(dirname "$_orig"); _base=$(basename "$_dir"); _stem=$(basename "$_orig"); _stem=${_stem%.rho}
      for _art in "$STAGE/$_base/$_stem".*; do
        [ -f "$_art" ] || continue
        case "$_art" in
          *.rho) continue ;;
        esac
        mv -f "$_art" "$_dir/" || echo "rho-self: cannot move the staged artifact '$_art' back beside '$_orig'" >&2
      done
    done
    trap - EXIT INT TERM
    rm -f "$REQ_ABS"
    rm -rf "$STAGE"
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
    emit_rows "$@" > "$REQ_ABS"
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
    emit_rows "$@" > "$ROOT/build/selfcli.txt"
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
