#!/usr/bin/env python3
"""wasmtime_leg.py — the corpus under wasmtime vs the goldens.

The in-process interpreter is lenient by design; wasmtime is the
external oracle (a required dev dependency). For every corpus
*_test.rho: run its binary under wasmtime, compare stdout + exit
code with the `// out:` / `// exit:` headers. Panic lines ride
fd 2 (not pinned here — the in-process leg owns those goldens).
Exit 1 on divergence, printing the offending case.
"""

import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CORPUS = os.path.join(ROOT, "tests", "corpus")
BIN = sys.argv[1] if len(sys.argv) > 1 else "/tmp/gate-bin"


def goldens(path):
    out, code, sets = [], 0, []
    with open(path) as f:
        for ln in f:
            if ln.startswith("// out:"):
                body = ln[len("// out:"):].rstrip("\n")
                if body.startswith(" "):
                    body = body[1:]
                out.append(body)
            elif ln.startswith("// exit: "):
                code = int(ln[len("// exit:"):].strip())
            elif ln.startswith("// set: "):
                sets.append(ln[len("// set:"):].strip())
    return out, code, sets


def main():
    bad = 0
    total = 0
    # stack overflow is detected by the executing RHO runtime's own
    # call-depth cap (spec §3); an external runtime traps its own
    # way, so the wasmtime leg exempts it
    EXEMPT = {"083_stack_overflow_test.rho"}
    for f in sorted(os.listdir(CORPUS)):
        if not f.endswith("_test.rho") or f in EXEMPT:
            continue
        src = os.path.join(CORPUS, f)
        want_out, want_code, sets = goldens(src)
        binp = os.path.join(BIN, os.path.relpath(src, ROOT).replace("/", "_") + ".wasm")
        # the // set: headers shape the program itself: rebuild the
        # binary with them before running
        cmd = [os.path.join(ROOT, "build", "rho"), "build", src,
               "-o", binp]
        for s in sets:
            cmd += ["--set", s]
        r = subprocess.run(cmd, capture_output=True, text=True,
                           timeout=60, cwd=ROOT)
        if r.returncode != 0:
            print(f"BUILD {f}: {r.stderr.strip()[:120]}")
            bad += 1
            continue
        try:
            p = subprocess.run(["wasmtime", "run", binp],
                               capture_output=True, text=True,
                               timeout=60, cwd=ROOT)
        except subprocess.TimeoutExpired:
            print(f"TIMEOUT: {f}")
            bad += 1
            continue
        total += 1
        got_out = p.stdout.splitlines()
        got_code = p.returncode
        if got_code != want_code:
            print(f"EXIT {f}: got {got_code}, want {want_code}")
            bad += 1
            continue
        if got_out != want_out:
            print(f"STDOUT {f}:\n  got  {got_out}\n  want {want_out}")
            bad += 1
    print(f"wasmtime leg: {total - bad}/{total} agree")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
