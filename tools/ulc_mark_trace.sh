#!/bin/sh
# ulc_mark_trace.sh — the W.ulc cut-3 resume's debug seat: a
# watchpoint tracer for a window cell whose value "vanished" (the
# spawn-mark class: the mark's own write is proven, a later read
# misses it — the writer between them must be NAMED, not guessed).
#
#   ulc_mark_trace.sh <binary> <cell-file-address-hex> [rounds]
#
# The mechanics (session 209's lesson set, automated; the sequence
# is the one proven live on the synthetic fixture):
#   process launch -s                       — the stop-at-entry gives
#                                             lldb the module's slide,
#                                             so the file address
#                                             rebases whole
#   watchpoint set expression -w write ...  — the WRITE watchpoint
#   (continue; bt 1) x rounds               — every hit names its
#                                             frame (the clobberer's
#                                             identity, read from the
#                                             binary's own symbols)
# The address is the FILE address (nm's value); the slide rebasing
# is lldb's, not the caller's arithmetic.
#
# Output: one frame line per write hit, in order, then the
# transcript path for the deep dive.
set -u
BIN="${1:?usage: ulc_mark_trace.sh <binary> <cell-file-addr-hex> [rounds]}"
CELL="${2:?usage: ulc_mark_trace.sh <binary> <cell-file-addr-hex> [rounds]}"
ROUNDS="${3:-8}"

[ -x "$BIN" ] || { echo "ulc_mark_trace: '$BIN' is not executable" >&2; exit 2; }
command -v lldb >/dev/null 2>&1 || { echo "ulc_mark_trace: needs lldb" >&2; exit 2; }

OUT=$(mktemp /tmp/ulc-trace.XXXXXX) || exit 2
trap 'rm -f "$OUT"' EXIT INT TERM

{
  echo "process launch -s"
  echo "watchpoint set expression -w write -- $CELL"
  i=0
  while [ "$i" -lt "$ROUNDS" ]; do
    echo "continue"
    echo "bt 1"
    i=$((i + 1))
  done
  echo "detach"
} > "$OUT.cmds"

lldb -b -s "$OUT.cmds" "$BIN" > "$OUT" 2>&1
RC=$?

# the report: every watchpoint hit's frame, in order
grep -A1 "stop reason = watchpoint" "$OUT" | grep "frame #0:" |
  sed 's/^[[:space:]]*//' | head -"$ROUNDS"
HITS=$(grep -c "stop reason = watchpoint" "$OUT")
echo "ulc_mark_trace: $HITS write hits on $CELL (rounds $ROUNDS)"
TRANSCRIPT="${OUT}.full"
mv "$OUT" "$TRANSCRIPT" 2>/dev/null
echo "transcript: $TRANSCRIPT"
[ "$HITS" -gt 0 ] || RC=1
exit $RC
