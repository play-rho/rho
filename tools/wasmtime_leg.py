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


def finals(path):
    """The `// final:` tail pins of a concurrent file (W.0.2.3h h3,
    spec §12): the repeat-run invariants replace the byte pins."""
    out = []
    with open(path) as f:
        for ln in f:
            if ln.startswith("// final:"):
                body = ln[len("// final:"):].rstrip("\n")
                if body.startswith(" "):
                    body = body[1:]
                out.append(body)
    return out


def threads_leg():
    """W.0.2.3h h4: the concurrent corpus (§12-marked files) under
    the REAL engine — built with --target=wasm32-wasi-threads and
    run under wasmtime -W threads -W shared-memory. The whole
    stdout must END with the file's final pins in order (the h3
    tail law); every concurrent file in tests/lang rides here, so
    the atomic/shared emission can never drift from the external
    oracle even though the in-process runner only folds."""
    lang = os.path.join(ROOT, "tests", "lang")
    bad = 0
    total = 0
    for f in sorted(os.listdir(lang)):
        if not f.endswith("_test.rho"):
            continue
        src = os.path.join(lang, f)
        with open(src) as fh:
            head = fh.read(4096)
        if "// concurrent: true" not in head.split("fn ")[0]:
            continue
        pins = finals(src)
        if not pins:
            continue
        binp = os.path.join(BIN, "threads_" + f + ".wasm")
        cmd = [os.path.join(ROOT, "build", "rho"), "build",
               "--target=wasm32-wasi-threads", src, "-o", binp]
        r = subprocess.run(cmd, capture_output=True, text=True,
                           timeout=60, cwd=ROOT)
        if r.returncode != 0:
            print(f"THREADS BUILD {f}: {r.stderr.strip()[:120]}")
            bad += 1
            continue
        try:
            p = subprocess.run(
                ["wasmtime", "run", "-W", "threads",
                 "-W", "shared-memory", binp],
                capture_output=True, text=True, timeout=60, cwd=ROOT)
        except subprocess.TimeoutExpired:
            print(f"THREADS TIMEOUT: {f}")
            bad += 1
            continue
        total += 1
        got = p.stdout.splitlines()
        if p.returncode != 0:
            print(f"THREADS EXIT {f}: got {p.returncode}")
            bad += 1
            continue
        if got[-len(pins):] != pins if pins else False:
            print(f"THREADS TAIL {f}:\n  got  {got}\n  want {pins}")
            bad += 1
    if total:
        print(f"wasmtime threads leg: {total - bad}/{total} agree")
    return bad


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
    bad += threads_leg()
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
