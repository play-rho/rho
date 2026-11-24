#!/bin/sh
# selfcli_batch_test.sh — the rows for tools/selfcli_batch.sh (W.R20
# 2d's fanout: the re-host batch channel). Chunking is pure text and
# answers in milliseconds; the fly rows each ride one interpreted
# driver flight over a mini floor and cap-wrapped, so the whole file
# bounds at well under a minute on a warm build.
#
#   1  chunk: monster rows fly alone, the rest splits, nothing lost
#   2  chunk: comments, blanks and run rows never chunk
#   3  chunk: fewer rows than slots — one chunk per row
#   4  chunk: an all-monster manifest leaves no rest chunk
#   5  chunk: a comment-only manifest refuses, no chunks
#   6  chunk: a missing manifest refuses
#   7  cap: a chunk's cap sums its members' rows
#   8  fly: a green mini floor — rc 0, counts whole
#   9  fly: a failing case goes red and its file is named in the log
#  10  fly: a row pointing at a missing file refuses (collection law)
#  11  fly: no driver materialized refuses cleanly
#  12  cleanup: idempotent, silent on an absent driver
#
# Output: one ok/FAIL line per row, then N/M passed; nonzero exit
# on any FAIL.

cd "$(dirname "$0")/.." || exit 71
pass=0; tot=0

row() { tot=$((tot+1)); if [ "$1" = 0 ]; then pass=$((pass+1)); echo "ok $tot - $2";
else echo "FAIL $tot - $2"; fi }

. tools/selfcli_batch.sh

T=$(mktemp -d /tmp/selfcli-batch-test.XXXXXX) || exit 71
trap 'rm -rf "$T"; batch_cleanup_driver' EXIT

# two mini file cases (the runner's protocol: a *_test.rho program
# whose main runs; `// out:` pins stdout, `// exit:` pins the code)
mini_green() { # $1 = path, $2 = the pinned value
    printf '// exit: 0\n// out: ok=%s\nfn main() -> i32 {\n  printf("ok=%s\\n");\n  return 0;\n}\n' "$2" "$2" > "$1"
}

mini_rows() { # $1 = dir, $2 = count — green mini rows named rN_test.rho
    i=1
    while [ "$i" -le "$2" ]; do
        mini_green "$1/r${i}_test.rho" 1
        i=$((i+1))
    done
}

# ---- 1: the monsters fly alone, the rest splits, no row lost ----
{
    man="$T/man1.txt"
    {
        echo "# a comment line"
        echo "tests/std/io_buffered_test.rho"
        echo ""
        echo "tests/lang/dyn_container_death_test.rho"
        echo "a_test.rho"
        echo "b_test.rho"
        echo "c_test.rho"
        echo "d_test.rho"
    } > "$man"
    batch_chunk "$man" "$T/c1" && \
    [ "$(cat "$T/c1/chunk.m1.txt")" = "tests/std/io_buffered_test.rho" ] && \
    [ "$(cat "$T/c1/chunk.m2.txt")" = "tests/lang/dyn_container_death_test.rho" ] && \
    [ "$(batch_row_count "$T/c1/chunk.1.txt")" = "2" ] && \
    [ "$(batch_row_count "$T/c1/chunk.2.txt")" = "2" ] && \
    [ "$(cat "$T/c1"/chunk.*.txt | grep -c '_test\.rho$')" = "6" ]
    row $? "monster rows fly alone, the rest splits, nothing lost"
}

# ---- 2: run rows and comments never chunk ----
{
    man="$T/man2.txt"
    {
        echo "# the floor's header"
        echo "tests/ir/structs.rho"
        echo "x_test.rho"
    } > "$man"
    batch_chunk "$man" "$T/c2" && \
    [ "$(batch_row_count "$T/c2/chunk.1.txt")" = "1" ] && \
    grep -q 'x_test\.rho' "$T/c2/chunk.1.txt" && \
    ! grep -q 'structs\.rho' "$T/c2/chunk.1.txt"
    row $? "run rows and comments never chunk"
}

# ---- 3: fewer rows than slots — one chunk per row ----
{
    man="$T/man3.txt"
    printf 'a_test.rho\nb_test.rho\nc_test.rho\n' > "$man"
    batch_chunk "$man" "$T/c3" && \
    [ "$(ls "$T/c3"/chunk.*.txt | wc -l | tr -d ' ')" = "3" ] && \
    [ "$(batch_row_count "$T/c3/chunk.1.txt")" = "1" ] && \
    [ "$(batch_row_count "$T/c3/chunk.3.txt")" = "1" ] && \
    [ ! -f "$T/c3/chunk.4.txt" ]
    row $? "fewer rows than slots — one chunk per row"
}

# ---- 4: an all-monster manifest leaves no rest chunk ----
{
    man="$T/man4.txt"
    printf 'tests/std/io_buffered_test.rho\ntests/lang/dyn_container_death_test.rho\n' > "$man"
    batch_chunk "$man" "$T/c4" && \
    [ "$(ls "$T/c4"/chunk.*.txt | wc -l | tr -d ' ')" = "2" ] && \
    [ ! -f "$T/c4/chunk.1.txt" ]
    row $? "an all-monster manifest leaves no rest chunk"
}

# ---- 5: a comment-only manifest refuses, no chunks ----
{
    man="$T/man5.txt"
    printf '# only comments\n\n' > "$man"
    if batch_chunk "$man" "$T/c5" 2>/dev/null; then row 1 "comment-only manifest chunked"; else
    [ -z "$(ls "$T/c5"/chunk.*.txt 2>/dev/null)" ]; row $? "a comment-only manifest refuses, no chunks"; fi
}

# ---- 6: a missing manifest refuses ----
{
    if batch_chunk "$T/absent.txt" "$T/c6" 2>/dev/null; then row 1 "missing manifest chunked"; else
    row 0 "a missing manifest refuses"; fi
}

# ---- 7: a chunk's cap sums its members' rows ----
{
    printf 'tests/std/io_buffered_test.rho\n' > "$T/k1.txt"
    printf 'tests/lang/dyn_container_death_test.rho\n' > "$T/k2.txt"
    printf 'a_test.rho\nb_test.rho\nc_test.rho\n' > "$T/k3.txt"
    [ "$(batch_cap_for "$T/k1.txt")" = "240" ] && \
    [ "$(batch_cap_for "$T/k2.txt")" = "480" ] && \
    [ "$(batch_cap_for "$T/k3.txt")" = "270" ]
    row $? "a chunk's cap sums its members' rows"
}

# ---- 8: a green mini floor flies whole ----
{
    mkdir -p "$T/mini8"
    mini_rows "$T/mini8" 3
    printf '%s\n' "$T/mini8/r1_test.rho" "$T/mini8/r2_test.rho" "$T/mini8/r3_test.rho" > "$T/man8.txt"
    batch_emit_driver && batch_chunk "$T/man8.txt" "$T/f8" && \
    if batch_fly "$T/f8"; then
        [ "$REHOST_BATCH_SUMMARY" = "3" ] && \
        tail -1 "$T/f8/chunk.1.txt.log" | grep -q '^rehost batch: rc=0$'
    else false; fi
    _rc=$?
    batch_cleanup_driver
    row $? "a green mini floor flies whole"
}

# ---- 9: a failing case goes red and names its file ----
{
    mkdir -p "$T/mini9"
    mini_green "$T/mini9/good_test.rho" 1
    # a must-fail fixture: the `// expect:` marker never appears, so
    # the case fails while the program itself exits clean
    printf '// exit: 0\n// expect: this-marker-never-prints\nfn main() -> i32 {\n  printf("ok=1\\n");\n  return 0;\n}\n' > "$T/mini9/bad_test.rho"
    printf '%s\n' "$T/mini9/good_test.rho" "$T/mini9/bad_test.rho" > "$T/man9.txt"
    batch_emit_driver && batch_chunk "$T/man9.txt" "$T/f9" && \
    if batch_fly "$T/f9" 2>/dev/null; then false; else true; fi && \
    grep -q 'bad_test\.rho' "$T/f9"/chunk.*.log
    _rc=$?
    batch_cleanup_driver
    row $? "a failing case goes red and names its file"
}

# ---- 10: a row pointing at a missing file refuses ----
{
    printf '%s\n' "$T/mini9/good_test.rho" "$T/absent_test.rho" > "$T/man10.txt"
    batch_emit_driver && batch_chunk "$T/man10.txt" "$T/f10" && \
    if batch_fly "$T/f10" 2>/dev/null; then false; else true; fi
    _rc=$?
    batch_cleanup_driver
    row $? "a row pointing at a missing file refuses"
}

# ---- 11: no driver materialized refuses cleanly ----
{
    mkdir -p "$T/f11"
    printf 'a_test.rho\n' > "$T/f11/chunk.1.txt"
    if batch_fly "$T/f11" 2>/dev/null; then row 1 "driverless fly passed"; else
    row 0 "no driver materialized refuses cleanly"; fi
}

# ---- 12: cleanup is idempotent ----
{
    batch_cleanup_driver && batch_cleanup_driver && [ ! -f "$REHOST_DRIVER" ]
    row $? "cleanup is idempotent"
}

echo "$pass/$tot passed"
[ "$pass" = "$tot" ]
