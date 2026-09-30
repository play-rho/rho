#!/usr/bin/env python3
"""gen_corpus.py — regenerate the corpus goldens with the seed.

For every tests/corpus/**/*_test.rho (B9.1): run the seed (`rho
run`, `// set:` lines forwarded as --set) and stamp the golden
headers `// exit:` / `// out:` / `// err:` back into the file.
Goldens are always REGENERATED, never hand-written (the testing
law, docs/development.md); rerunning is idempotent. A stdout that
does not end in a newline (or is nonempty without one) refuses —
the golden law is line-based.

Usage:  python3 tools/gen_corpus.py [files...]   (default: all)
"""

import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CORPUS = os.path.join(ROOT, "tests", "corpus")
RHO = os.path.join(ROOT, "build", "rho")

STAMPS = ("// out:", "// exit:", "// err:")


def gen(path):
    with open(path) as f:
        lines = f.read().splitlines()

    sets = []
    kept = []
    for ln in lines:
        if ln.startswith("// set:"):
            sets.append(ln[len("// set:"):].strip())
            kept.append(ln)   # set: lines live in the file
        elif ln.startswith(STAMPS):
            continue   # old stamps drop; regenerated below
        else:
            kept.append(ln)

    cmd = [RHO, "run", path]
    for s in sets:
        cmd += ["--set", s]
    p = subprocess.run(cmd, capture_output=True, text=True,
                       timeout=60, cwd=ROOT)
    out, err, code = p.stdout, p.stderr, p.returncode

    if out and not out.endswith("\n"):
        sys.exit(f"{path}: stdout does not end in a newline — "
                 "the golden law is line-based")

    stamp = [f"// exit: {code}"]
    stamp += [f"// out: {ln}" for ln in out.splitlines()]
    stamp += [f"// err: {ln}" for ln in err.splitlines()]

    # insert the stamp after the leading comment block (the file's
    # own `// spec:` / `// set:` commentary stays on top)
    i = 0
    while i < len(kept) and (kept[i].startswith("//") or not kept[i]):
        i += 1
    new = kept[:i] + stamp + kept[i:]
    with open(path, "w") as f:
        f.write("\n".join(new) + "\n")
    return code


def main():
    files = sys.argv[1:]
    if not files:
        files = sorted(
            os.path.join(dp, f)
            for dp, _, fs in os.walk(CORPUS)
            for f in fs
            if f.endswith("_test.rho")
        )
    if not os.path.exists(RHO):
        sys.exit("build/rho not found — run make first")
    for p in files:
        code = gen(p)
        print(f"{os.path.relpath(p, ROOT)}: exit {code}")


if __name__ == "__main__":
    main()
