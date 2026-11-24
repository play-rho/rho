# tools/selfcli_batch.sh — the re-host batch channel (W.R20 2d's fanout).
#
# The floor's re-host rows used to fly one rho-self REQUEST per test:
# every row paid the ~1.6s parse-and-link floor and all rows serialized
# on the shared request channel's lock (build/selfcli.txt is one file).
# The batch form rides runner.test_paths IN-PROCESS over a chunk
# manifest — one interpreter per chunk, chunks fly in waves of four
# (the measured-safe width for concurrent compiler-shaped processes on
# the 12-core host), and the request channel is untouched: the driver
# is its own entry and the manifest is its only input, so nothing near
# build/selfcli.txt is written or locked.
#
# The chunking is cost-aware: a row whose per-row cap exceeds the
# default flies as a single-file chunk, so a wave's wall is the
# monster itself and not the monster times the lane count. A chunk's
# cap is the SUM of its members' per-row caps — the honest worst case
# keeps every row's old budget whole under the batch form.
#
# Sourced, not run. Callers: gate.sh's leg_2d (the repo's own floor)
# and tools/selfcli_batch_test.sh (mini floors). The driver materializes
# at libs/compiler/zz_gate_rehost.rho — entry-adjacent, so `use runner`
# resolves — and batch_cleanup_driver removes it; call it on EVERY exit
# path (the zz_gate_fmt law: the driver is written by the gate and is
# never committed, and an unused file in libs/compiler is invisible to
# a running self-compile, which walks the entry's use-graph, not the
# directory).
#
# Caller contract: repo-root CWD, ./build/rho present, no wasmtime.

# the bounded-run seat (gate.sh owns the same helper; sourcing order
# must not matter)
[ "$(type -t cap 2>/dev/null)" = "function" ] || \
    cap() { perl -e 'alarm shift; exec @ARGV' "$@"; }

REHOST_DRIVER=libs/compiler/zz_gate_rehost.rho
REHOST_DEFAULT_ROW_CAP=90

# the per-row cap law (the old leg's exact numbers): the doubly-
# interpreted road walks the io_buffered probe loops at ~119s wall and
# the dyn death container's 1000 rounds at ~250s wall — both measured
# green standalone and both starved by the blanket 90s cap when they
# first joined the manifest
batch_row_cap() {
    case "$1" in
        *io_buffered_test.rho) echo 240 ;;
        *dyn_container_death_test.rho) echo 480 ;;
        *) echo "$REHOST_DEFAULT_ROW_CAP" ;;
    esac
}

batch_cleanup_driver() {
    rm -f "$REHOST_DRIVER"
}

# the driver: read the chunk manifest (SET:manifest=<path>), feed the
# rows to runner.test_paths — the verb's own door (boot's drv_test law:
# the report prints, any failure exits 1, an empty manifest refuses by
# name before the walk) — and echo an honest summary line the leg can
# pin. The \r strip follows zz_selfcli's own request parsing (the
# manifest may come from a CRLF tool).
batch_emit_driver() {
    cat > "$REHOST_DRIVER" <<'DRV'
// zz_gate_rehost — the gate's re-host batch driver (W.R20 2d's fanout).
// Written and removed by tools/selfcli_batch.sh around the leg; never
// committed. ONE interpreter per chunk: the floor's rows ride
// runner.test_paths in-process instead of one rho-self request per
// test, and the request channel (build/selfcli.txt) is untouched.
use runner;
use std.io;
use std.text;

const manifest: string = "";

fn main() -> i32 {
  let src = match io.read_file(manifest) {
    Result.Ok(s) => s,
    Result.Err(e) => {
      eprintf("rehost batch: cannot read {}: {}\n", manifest, e);
      return 2;
    },
  };
  let rows = text.lines(src);
  let mut paths = make([]string, rows.len(), "");
  let mut n: usize = 0;
  let mut i: usize = 0;
  while i < rows.len() {
    let sp = rows.get(i).get();
    let mut path = src[sp.0..sp.0 + sp.1];
    if len(path) > 0 && path[len(path) - 1] == 13 {
      path = path[0..(len(path) as i32 - 1) as usize];
    }
    if len(path) > 0 {
      paths[n] = path;
      n = n + 1;
    }
    i = i + 1;
  }
  if n == 0 {
    eprintf("rehost batch: the manifest is empty\n");
    return 2;
  }
  printf("rehost batch: {} files\n", n as i32);
  let rc = runner.test_paths(paths[0..n], "");
  printf("rehost batch: rc={}\n", rc);
  return rc;
}
DRV
    [ -s "$REHOST_DRIVER" ]
}

# batch_chunk <manifest> <outdir> — split a floor manifest's test rows
# into chunk.<n>.txt files under <outdir>: a capped row (batch_row_cap
# above the default) becomes a single-file chunk; the rest split round-
# robin across the remaining slots of the 4-wide wave (one slot if the
# monsters consumed them all). Comments and blank lines never chunk.
# The manifest's run rows (a floor.txt's non-test half) are not the
# batch's business — the leg flies the differential run pair itself,
# through the wrapper, so the request channel keeps its one honest row.
batch_chunk() {
    _manifest=$1
    _outdir=$2
    [ -f "$_manifest" ] || return 2
    mkdir -p "$_outdir" || return 2
    rm -f "$_outdir"/chunk.*.txt
    # the rows, comments and blanks stripped (the floor manifest's own
    # shape); run rows filtered — the batch carries only _test.rho files
    _rows=$(grep -e '^[[:space:]]*[^#[:space:]]' "$_manifest" 2>/dev/null \
        | sed -e 's/[[:space:]]*$//' | grep '_test\.rho$' || true)
    [ -n "$_rows" ] || return 3
    _nslots=4
    _rest=""
    _nm=0
    while IFS= read -r _row; do
        [ -n "$_row" ] || continue
        if [ "$(batch_row_cap "$_row")" -gt "$REHOST_DEFAULT_ROW_CAP" ]; then
            _nm=$((_nm + 1))
            printf '%s\n' "$_row" > "$_outdir/chunk.m$_nm.txt"
        else
            _rest="$_rest$_row"$'\n'
        fi
    done <<EOF2
$_rows
EOF2
    # the rest across what is left of the wave (at least one slot)
    _slot=$((_nslots - _nm)); [ "$_slot" -lt 1 ] && _slot=1
    printf '%s' "$_rest" | awk -v slots="$_slot" -v dir="$_outdir" '
        NF { print > (dir "/chunk." (1 + (NR - 1) % slots) ".txt") }'
    return 0
}

# batch_cap_for <chunkfile> — the sum of the members' per-row caps.
batch_cap_for() {
    _total=0
    while IFS= read -r _row; do
        [ -n "$_row" ] || continue
        _total=$((_total + $(batch_row_cap "$_row")))
    done < "$1"
    echo "$_total"
}

# batch_row_count <chunkfile> — non-empty rows.
batch_row_count() {
    grep -c -e '^[[:space:]]*[^[:space:]]' "$1" 2>/dev/null || echo 0
}

# batch_fly <outdir> — fly the chunks in waves of four through the
# driver, verify each chunk's own summary line, demand the file counts
# back whole. Returns non-zero on any red chunk; the logs stay behind
# in <outdir> as the wedge locator (the runner's per-file report lines
# name the failing file).
batch_fly() {
    _outdir=$1
    _chunks=$(ls "$_outdir"/chunk.*.txt 2>/dev/null) || return 4
    [ -n "$_chunks" ] || return 4
    [ -f "$REHOST_DRIVER" ] || return 5
    rm -f "$_outdir"/chunk.*.log
    set -- $_chunks
    while [ $# -gt 0 ]; do
        _wave=""
        _n=0
        for _c in "$@"; do
            [ $_n -eq 4 ] && break
            _cap=$(batch_cap_for "$_c")
            cap "$_cap" ./build/rho run "$REHOST_DRIVER" \
                --set manifest="$_c" \
                > "$_outdir/$(basename "$_c").log" 2>&1 &
            _wave="$_wave $!"
            shift
            _n=$((_n + 1))
        done
        for _pid in $_wave; do
            wait "$_pid" || return 6
        done
    done
    # every chunk answers with its own two lines and the counts add up
    _sum=0
    for _c in $_chunks; do
        _log="$_outdir/$(basename "$_c").log"
        tail -1 "$_log" | grep -q '^rehost batch: rc=0$' || return 7
        _k=$(sed -n 's/^rehost batch: \([0-9][0-9]*\) files$/\1/p' "$_log" | head -1)
        [ -n "$_k" ] || return 8
        _want=$(batch_row_count "$_c")
        [ "$_k" = "$_want" ] || return 9
        _sum=$((_sum + _k))
        printf '  rehost batch %s: %s files green\n' "$(basename "$_c")" "$_k"
    done
    REHOST_BATCH_SUMMARY=$_sum
    return 0
}
