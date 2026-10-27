#!/bin/sh
# inc-vtag.sh — THE INC_VTAG RECIPE, as a tool (the tag's law: recompute at
# every compiler landing; prose recipes drift, tools do not). Prints the
# constant for par.rho. The set is the TRACKED rho sources under libs/compiler
# and std (git ls-files, LC_ALL=C sorted) — untracked scratch never moves the
# tag; a file becomes compiler source exactly when it is committed.
exec python3 - <<'PY'
import subprocess
FNV_OFF=0xcbf29ce484222325; FNV_PR=0x100000001b3
out=subprocess.run(['git','ls-files','libs/compiler','std'],capture_output=True,text=True).stdout
paths=sorted(l for l in out.split('\n') if l.endswith('.rho'))
h=FNV_OFF
for p in paths:
    data=open(p,'rb').read()
    for x in (p.encode(), data):
        for b in x: h=((h^b)*FNV_PR)&0xFFFFFFFFFFFFFFFF
print(h, f'({len(paths)} files)')
PY
