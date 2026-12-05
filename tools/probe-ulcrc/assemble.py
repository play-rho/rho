#!/usr/bin/env python3
# tools/probe-ulcrc/assemble.py — the RC probe's artifact assembly:
# reads the decimal-line byte stream the build vehicle
# (libs/compiler/zz_probe_ulcrc_build.rho) prints and reassembles
# the two machos. The exact reassembly shape tools/ulc_e2e_fly.sh
# uses, reduced to the probe's two-fixture family and seated under
# build/probe_ulcrc/ (the fly's build/ulc_fx_* names stay
# untouched). The probe may run against a clean HEAD worktree
# while the main checkout's ir/lowcallsite.rho carries a
# concurrent workstream's in-flight edits — pass that root as
# argv[1] (default: the repo this script sits in).
# Run: python3 -I tools/probe-ulcrc/assemble.py [ROOT]
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.dirname(HERE))
OUT = os.path.join(ROOT, "build", "probe_ulcrc")
STREAM = os.path.join(OUT, "rcy.bytes.txt")

names = ["rcy_yield", "rcy_death"]
lines = open(STREAM).read().split()
pos = 0
for nm in names:
    while lines[pos] != "begin":
        pos += 1
    if lines[pos + 1] != nm:
        raise SystemExit(f"stream order broke: {lines[pos+1]} != {nm}")
    n = int(lines[pos + 2])
    bs = bytes(int(x) for x in lines[pos + 3:pos + 3 + n])
    assert len(bs) == n, f"short stream {nm}"
    p = os.path.join(OUT, f"ulc_{nm}")
    open(p, "wb").write(bs)
    os.chmod(p, 0o755)
    pos = pos + 3 + n
    print(f"{p}: {n} bytes")
print("assembled: " + ", ".join(names))
