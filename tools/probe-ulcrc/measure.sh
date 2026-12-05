#!/bin/sh
# tools/probe-ulcrc/measure.sh — the W.ulc cut-5 RC probe's flight
# harness. Builds the two probe fixtures through the standing
# boot-driven vehicle (libs/compiler/zz_probe_ulcrc_build.rho),
# reassembles the machos (assemble.py), verifies the byte-stable
# answer x3 per fixture, flies three sample windows per fixture,
# and reports the leaf-frame census per kernel family with medians.
#
# THE INSTRUMENT NOTE: this host's OS symbolicator returns
# cross-fixture stale names for these machos (every runner artifact
# of a size class shares one symbolication-cache key, and the
# gate's fly flights poisoned it — the samples' own PCs and tree
# counts are truthful, the names are not), so the harness
# self-symbolizes each leaf line's PCs against the artifact's own
# LC_SYMTAB (census.py's parser). usage:
#   sh tools/probe-ulcrc/measure.sh [ROOT] [RHO]
# ROOT is the tree the probe builds and flies in (default: this
# repo); point it at a clean HEAD worktree while the main
# checkout's ir/lowcallsite.rho carries a concurrent workstream's
# in-flight edits. RHO is the boot binary (default: this repo's
# build/rho — the worktree has no build/).
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
MAIN=$(cd "$HERE/../.." && pwd)
ROOT="${1:-$MAIN}"
RHO="${2:-$MAIN/build/rho}"
OUT="$ROOT/build/probe_ulcrc"

fail() { echo "measure FAIL: $*"; exit 1; }

cd "$ROOT" || fail "no root $ROOT"
mkdir -p "$OUT"

echo "== building (boot-driven vehicle, mac lane) =="
sh tools/cap.sh -t 300 "$RHO" run libs/compiler/zz_probe_ulcrc_build.rho \
  > "$OUT/rcy.bytes.txt" 2> "$OUT/rcy.build.err" \
  || fail "the vehicle refused: $(head -2 "$OUT/rcy.build.err")"
grep -q "^begin rcy_yield" "$OUT/rcy.bytes.txt" || fail "no artifact stream"
python3 -I "$HERE/assemble.py" "$ROOT" || fail "assembly"

echo "== static census (census.py) =="
python3 -I "$HERE/census.py" "$OUT/ulc_rcy_yield" "$OUT/ulc_rcy_death" \
  > "$OUT/census.txt"
cat "$OUT/census.txt"

echo "== byte stability x3 + sample windows =="
for FX in rcy_yield rcy_death; do
  FIRST=""
  for K in 1 2 3; do
    TXT="$OUT/rcy_${FX}_$K.out"
    S="$OUT/rcy_${FX}_$K.sample.txt"
    ./build/probe_ulcrc/ulc_$FX > "$TXT" 2>&1 &
    PID=$!
    sleep 0.3
    # the 2.6s window sits inside the ~3.2s run; 0.5ms interval
    # doubles the sample count; -mayDie reads the artifact's own
    # symtab eagerly
    sample "$PID" 2.6 0.5 -mayDie -file "$S" > /dev/null 2>&1 || true
    wait "$PID" || fail "$FX run $K rc"
    NOW=$(cat "$TXT")
    if [ -z "$FIRST" ]; then
      FIRST="$NOW"
    else
      [ "$NOW" = "$FIRST" ] || fail "$FX run $K diverged: [$NOW] vs [$FIRST]"
    fi
    echo "$FX run $K: $NOW"
  done
done

echo "== leaf census per kernel family (3 windows each) =="
python3 -I - "$HERE" "$OUT" <<'PYEOF'
import sys
sys.path.insert(0, sys.argv[1])
import census as C

OUT = sys.argv[2]

FAMILIES = [
    ("switch", ["k.task_switch", "k.task_yield", "k.task_join",
                "k.task_spawn", "k.task_count"]),
    ("release", ["k.release", "k.srelease", "k.wrelease"]),
    ("retain", ["k.retain", "k.sretain", "k.wretain"]),
    ("free", ["k.free"]),
    ("alloc", ["k.alloc"]),
    ("wrapper", ["k.taskw$"]),
    ("death", ["k.task_death"]),
]


def family(n):
    for f, ks in FAMILIES:
        for k in ks:
            if n == k or n.startswith(k):
                return f
    return "fixture"


def leaves(path, macho):
    b, ta, ts, to, syms, base = C.parse(macho)
    load = None
    for line in open(path):
        if line.startswith("Load Address:"):
            load = int(line.split()[2], 16)
            break
    if load is None:
        raise SystemExit(f"{path}: no Load Address line")
    ingraph = False
    nodes = []  # (indent, count, pcs, isplus)
    for raw in open(path):
        line = raw.rstrip("\n")
        if line.startswith("Call graph:"):
            ingraph = True
            continue
        if not ingraph:
            continue
        if line.startswith("Total number in stack"):
            break
        s = line.strip()
        if not s:
            continue
        isplus = s.startswith("+ ")
        body = s[2:] if isplus else s
        toks = body.split(None, 1)
        if len(toks) < 2 or not toks[0].isdigit():
            continue
        nodes.append((len(line) - len(line.lstrip()), int(toks[0]),
                      first_pcs(toks[1]), isplus))
    # a "+ count ..." line is the previous node's self/leaf branch;
    # a plain line is a leaf iff no later node sits deeper under it
    out = {}
    for i, (ind, cnt, pcs, isplus) in enumerate(nodes):
        if isplus:
            pass  # always a leaf record
        else:
            deeper = False
            for j in range(i + 1, len(nodes)):
                ind2 = nodes[j][0] - 1 if nodes[j][3] else nodes[j][0]
                if ind2 > ind:
                    deeper = True
                    break
                if ind2 <= ind:
                    break
            if deeper:
                continue
        if not pcs:
            continue
        fn = sym_at(syms, base + (pcs[0] - load))
        if fn is None:
            continue
        out[fn] = out.get(fn, 0) + cnt
    return out


def first_pcs(rest):
    j = rest.rfind("[0x")
    if j < 0:
        return []
    tail = rest[j + 1:]
    pcs = []
    for tok in tail.split("0x")[1:]:
        tok = tok.split("]")[0].split(",")[0]
        try:
            pcs.append(int(tok, 16))
        except ValueError:
            break
    return pcs


def sym_at(syms, pc):
    lo, hi = 0, len(syms)
    while lo < hi:
        mid = (lo + hi) // 2
        if syms[mid][0] <= pc:
            lo = mid + 1
        else:
            hi = mid
    if lo == 0:
        return None
    a, n = syms[lo - 1]
    if lo < len(syms) and syms[lo][0] <= pc:
        return None
    return n


def med(xs):
    xs = sorted(xs)
    return xs[len(xs) // 2]


for FX in ["rcy_yield", "rcy_death"]:
    macho = f"{OUT}/ulc_{FX}"
    per = []
    for K in (1, 2, 3):
        lv = leaves(f"{OUT}/rcy_{FX}_{K}.sample.txt", macho)
        fam = {}
        for nm, cnt in lv.items():
            fam[family(nm)] = fam.get(family(nm), 0) + cnt
        tot = sum(fam.values())
        fam["TOTAL"] = tot
        per.append(fam)
        print(f"{FX} run {K}: total {tot} leaf samples")
        for nm, cnt in sorted(lv.items(), key=lambda kv: -kv[1]):
            print(f"    {cnt:6d}  {nm}")
    print(f"{FX} medians (3 windows): " + "  ".join(
        f"{f}={med([p.get(f, 0) for p in per])}"
        for f, _ in FAMILIES) + f"  TOTAL={med([p['TOTAL'] for p in per])}")

# the recycling witness: each window's physical footprint (the
# death leg pays 2000 ctx+stack+slot+carrier alloc/free cycles —
# a flat footprint is the free-side's own proof at the sampler's
# resolution; a per-death leak would climb with the cycles)
for FX in ["rcy_yield", "rcy_death"]:
    rows = []
    for K in (1, 2, 3):
        for line in open(f"{OUT}/rcy_{FX}_{K}.sample.txt"):
            if line.startswith("Physical footprint:"):
                rows.append(line.strip())
                break
    print(f"{FX} footprints: " + " | ".join(rows))
PYEOF
echo "measure: done"
