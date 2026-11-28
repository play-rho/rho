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
    the REAL engine — built with --target=wasm32/wasi-threads and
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
               "--target=wasm32/wasi-threads", src, "-o", binp]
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
    bad += spawn_leg()
    return bad


def spawn_leg():
    """W.0.2.3h h4 slice 8b: the `// concurrent: wasi` rows (the
    spawn surface) through BOTH roads — boot's --target flag and
    the selfcli channel — validated and run under wasmtime -S
    threads. The pinned law is the E2E's own: the module builds,
    validates --enable-threads, and runs CLEAN (rc 0, no trap,
    joins return — the done bits propagate); the closure body
    riding the host quirk (wasmtime 40's experimental -S threads
    never invokes it — recorded in the roadmap) keeps the final
    pins unassertable here, exactly as boot's session probe."""
    tdir = os.path.join(ROOT, "tests", "threads")
    bad = 0
    total = 0
    for f in sorted(os.listdir(tdir)):
        if not f.endswith("_test.rho"):
            continue
        src = os.path.join(tdir, f)
        with open(src) as fh:
            head = fh.read(4096)
        if "// concurrent: wasi" not in head.split("fn ")[0]:
            continue
        # the must-fail rows (ulc.find-b's over-limit pin, the
        # first of the class): a `// exit:` or `// err:` header
        # INVERTS the verdict law — the run must exit with the
        # pinned code and carry the pinned substring on stderr,
        # the corpus panic fixtures' own convention
        want_exit, want_err = 0, None
        with open(src) as fh:
            for ln in fh:
                if ln.startswith("// exit: "):
                    want_exit = int(ln[len("// exit:"):].strip())
                elif ln.startswith("// err: "):
                    want_err = ln[len("// err:"):].strip()
                if ln.startswith("fn "):
                    break
        for road, out in (("boot", os.path.join(BIN, "spawn_" + f + ".wasm")),
                          ("self", src[:-4] + ".wasm")):
            if road == "boot":
                cmd = [os.path.join(ROOT, "build", "rho"), "build",
                       "--target=wasm32/wasi-threads", src, "-o", out]
            else:
                cmd = [os.path.join(ROOT, "build", "rho-self"), "build",
                       src, "--target=wasm32/wasi-threads"]
            try:
                r = subprocess.run(cmd, capture_output=True, text=True,
                                   timeout=120, cwd=ROOT)
            except subprocess.TimeoutExpired:
                print(f"SPAWN BUILD TIMEOUT {road} {f}")
                bad += 1
                continue
            if r.returncode != 0:
                print(f"SPAWN BUILD {road} {f}: {r.stderr.strip()[:120]}")
                bad += 1
                continue
            v = subprocess.run(["wasm-validate", "--enable-threads", out],
                               capture_output=True, text=True, timeout=60)
            if v.returncode != 0:
                print(f"SPAWN VALIDATE {road} {f}: {v.stderr.strip()[:120]}")
                bad += 1
                continue
            try:
                p = subprocess.run(
                    ["wasmtime", "run", "-S", "threads",
                     "-W", "threads", "-W", "shared-memory", out],
                    capture_output=True, text=True, timeout=60, cwd=ROOT)
            except subprocess.TimeoutExpired:
                print(f"SPAWN TIMEOUT {road} {f}")
                bad += 1
                continue
            total += 1
            if want_exit or want_err:
                got_err = p.stderr.strip()
                ok = p.returncode == want_exit and (
                    want_err is None or want_err in got_err)
                if not ok:
                    print(f"SPAWN MUSTFAIL {road} {f}: rc={p.returncode} "
                          f"want {want_exit}, err want '{want_err}', "
                          f"got '{got_err[:120]}'")
                    bad += 1
            elif p.returncode != 0 or "panic:" in p.stderr:
                print(f"SPAWN RUN {road} {f}: rc={p.returncode} "
                      f"{p.stderr.strip()[:160]}")
                bad += 1
    if total:
        print(f"wasmtime spawn leg: {total - bad}/{total} judged")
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
