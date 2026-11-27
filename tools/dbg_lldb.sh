#!/bin/sh
# tools/dbg_lldb.sh — N1.d2 CUT 4's seat: the lldb acceptance
# (the mac lane first, the ELF roads behind the linux box). Mints
# the debug-lines fixture through the self-hosted driver's
# sequential mac road (zz_dbgseat: build_native_os_d with the
# knob on — the par road's ships carry no marks, registered
# behind), then pins BOTH breakpoint forms lldb must resolve:
#   by NAME  — the qualified symbol 'tests/ir/dbgseat.rho.work'
#              (the runtime symtab's own name law)
#   by LINE  --file dbgseat.rho --line 11 (the .debug_line rows)
# and the frame shows the SOURCE LINE ('at dbgseat.rho:11').
# Every step time-capped; any missing pin fails LOUD (no skips).
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

fail() { echo "DBG-LLDB FAIL: $*"; exit 1; }
cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }
LLDB=$(xcrun -f lldb 2>/dev/null) || fail "lldb not found (xcrun -f lldb)"
[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] \
    || fail "the lldb seat rides darwin/arm64 (this host is $(uname -s)/$(uname -m))"

mkdir -p build/dbgseat
echo "== dbg_lldb: mint (the self-hosted driver, knob on)"
cap 55 env RHO_FUEL=68719476736 ./build/rho run libs/compiler/zz_dbgseat.rho \
    > /tmp/dbgseat-mint.log 2>&1 \
    || { tail -3 /tmp/dbgseat-mint.log; fail "mint"; }
grep -q "debug lines" /tmp/dbgseat-mint.log || fail "the knob never armed (no 'debug lines' line)"
[ -s build/dbgseat/dbgseat.darwin-arm64 ] || fail "the artifact never landed"
chmod +x build/dbgseat/dbgseat.darwin-arm64
# the artifact still runs clean (the debug payload rides OUTSIDE
# the code: the exit is the fixture's own arithmetic)
cap 10 ./build/dbgseat/dbgseat.darwin-arm64
[ $? -eq 10 ] || fail "the debug artifact's exit moved (want 10)"

echo "== dbg_lldb: breakpoint by NAME (tests/ir/dbgseat.rho.work)"
cap 40 "$LLDB" -b build/dbgseat/dbgseat.darwin-arm64 \
    -o 'breakpoint set --name tests/ir/dbgseat.rho.work' \
    -o run -o 'frame info' -o 'thread backtrace -c 2' \
    -o 'kill' -o 'quit' > /tmp/dbgseat-name.log 2>&1 \
    || { cat /tmp/dbgseat-name.log; fail "the by-name session"; }
grep -q "stop reason = breakpoint 1.1" /tmp/dbgseat-name.log \
    || { cat /tmp/dbgseat-name.log; fail "the by-name breakpoint never hit"; }
grep -q "tests/ir/dbgseat.rho.work" /tmp/dbgseat-name.log \
    || fail "the by-name seat never resolved"

echo "== dbg_lldb: breakpoint by LINE (dbgseat.rho:11)"
cap 40 "$LLDB" -b build/dbgseat/dbgseat.darwin-arm64 \
    -o 'breakpoint set --file dbgseat.rho --line 11' \
    -o run -o 'frame info' -o 'kill' -o 'quit' > /tmp/dbgseat-line.log 2>&1 \
    || { cat /tmp/dbgseat-line.log; fail "the by-line session"; }
grep -q "stop reason = breakpoint 1.1" /tmp/dbgseat-line.log \
    || { cat /tmp/dbgseat-line.log; fail "the by-line breakpoint never hit"; }
grep -q "at dbgseat.rho:11" /tmp/dbgseat-line.log \
    || { cat /tmp/dbgseat-line.log; fail "the frame never showed dbgseat.rho:11"; }

echo "dbg_lldb: PASS (by name and by line, the frame on the source line)"
