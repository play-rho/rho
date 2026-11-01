#!/bin/sh
# ships_sweep.sh — the brood ship-file litter sweep (the b-3
# flight's registered law): the fork waves and the two probe
# broods ship per-ordinal files into build/ keyed by (seat, pid,
# ordinal) — parw1_* (the wave records), parpr_* (the lower
# probe), parip_* (the isel probe). The pid key means NO later
# run ever reads them; they are dead the moment their parent's
# merge completes, and nothing removes them (the registered
# proper seat LANDED as std.process.unlink — session 113, the
# k.unlink syscall seat on all three native roads; this harness
# sweep stays the interim rider until a rho-side sweep rides a
# child that owns the tree).
#
# THE ONE LAW: the sweep rides BETWEEN run families, NEVER
# mid-flight. The probe broods treat an absent ship as a plain
# miss (sound, just slower), but the WAVE's absent record is a
# LOUD refusal — sweeping while a child run is live can kill its
# merge. Call this at the top of a script that is about to OWN
# the working tree (the family owner's own start is
# between-families by construction); never call it in parallel
# with any build.
#
# Usage: tools/ships_sweep.sh [-q]   (prints the count swept)
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
mkdir -p build
# find, not a glob: the litter can exceed ARG_MAX (164k files at
# the first sweep) and a glob rm fails SILENTLY here
N=$(ls build/ 2>/dev/null | grep -c '^parw1_\|^parpr_\|^parip_')
find build -maxdepth 1 \( -name 'parw1_*' -o -name 'parpr_*' -o -name 'parip_*' \) -delete 2>/dev/null
if [ "${1:-}" = "-q" ]; then
  exit 0
fi
echo "ships_sweep: removed $N dead ship files (parw1_/parpr_/parip_)"
