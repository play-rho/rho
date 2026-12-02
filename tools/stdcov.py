#!/usr/bin/env python3
"""stdcov.py — the std pub-API coverage census.

Extracts every pub fn from std/*/lib.rho (free fns and the
`Type.method` forms alike) and asks the exercise corpus — tests/,
libs/, and boot's prelude (the fixtures plus the compiler's own
use) — to name each one. A pub fn the corpus never names is a
coverage hole the census lists; it is the fixture-vs-API direction
of the panic_cov audit, run over the standard library's whole
published surface.

An exclusion registry (EXCLUDES, keyed `pkg:name`) carries the
rows a fixture cannot pin, each with the tree's own reason — an
entry retires (red) when the name becomes exercised, and an
unregistered hole is red by default. Exit 0 only when every pub
fn is either named or excluded; exit 1 names the gaps; exit 2 on
a parse-shaped problem (a missing std/ tree is loud, never green
0/0).

--root DIR re-points the whole scan at a miniature tree (the test
battery's rows ride it).

Deterministic by construction: every list is sorted before print.
"""

import argparse
import re
import sys
from pathlib import Path

SIG = re.compile(r"^\s*pub fn ([A-Za-z_][A-Za-z0-9_.]*)\(", re.M)

# ---- pub fns a fixture cannot pin, keyed `pkg:name`, with the ----
# ---- tree's own reason; an entry retires when it is named ----
EXCLUDES = {
    "time:CivilTime.mi":
        "CivilTime is not constructible outside std.time (its only"
        " constructor civil_time_of is module-private) — the type's"
        " own fixture registers the row as a census finding, not a"
        " fixture (tests/std/time_civil_test.rho); the reader rides"
        " format_rfc3339 internally",
}

CORPUS_GLOBS = [
    "tests/**/*.rho",
    "libs/**/*.rho",
    "boot/prelude/*.rho",
]


def scan(root):
    """(pub_fns, named_count, uncovered, stale_excludes, parse_error)
    over one tree: pub_fns the sorted `pkg:name` set, named_count
    the corpus-named size, uncovered the named-by-nobody set beyond
    the exclusions, stale_excludes the registry entries the corpus
    now names."""
    std = root / "std"
    if not std.is_dir():
        return None, None, None, None, f"no std/ tree under {root}"
    api = {}
    for p in sorted(std.glob("*/lib.rho")):
        for m in SIG.finditer(p.read_text(errors="replace")):
            api[f"{p.parent.name}:{m.group(1)}"] = m.group(1).split(".")[-1]
    if not api:
        return None, None, None, None, "no pub fn found under std/*/lib.rho"
    corpus = []
    for pat in CORPUS_GLOBS:
        corpus.extend(root.glob(pat))
    text = "\n".join(p.read_text(errors="replace") for p in corpus)
    uncovered, named = [], set()
    for key, short in api.items():
        if re.search(re.escape(short) + r"\s*\(", text):
            named.add(key)
        elif key not in EXCLUDES:
            uncovered.append(key)
    stale = sorted(k for k in EXCLUDES if k in named)
    return sorted(api), len(named), sorted(uncovered), stale, None


def check(root):
    out, bad = [], 0
    api, n_named, uncovered, stale, err = scan(root)
    if err is not None:
        out.append(f"parse error: {err}")
        return out, 2
    out.append(f"std coverage: {len(api)} pub fns,"
               f" {n_named} named by the corpus,"
               f" {sum(1 for k in EXCLUDES if k in api)}"
               f" excluded (registered)")
    if uncovered:
        bad = 1
        out.append(f"uncovered (a pub fn no test names): {len(uncovered)}")
        out.extend(f"  {u}" for u in uncovered)
    else:
        out.append("uncovered (a pub fn no test names): none")
    if stale:
        bad = 1
        out.append(f"stale exclusion (the name became exercised):"
                   f" {len(stale)}")
        out.extend(f"  {s}" for s in stale)
    else:
        out.append("stale exclusion (the name became exercised): none")
    out.append("verdict: ok" if not bad else "verdict: FAIL")
    return out, bad


def main():
    ap = argparse.ArgumentParser(description="the std coverage census")
    ap.add_argument("--root", default=str(Path(__file__).resolve().parent.parent),
                    help="the tree to scan (default: this checkout)")
    ap.add_argument("--exclude", action="append", default=[],
                    help="register an excluded pub fn pkg:name (the"
                    " battery's mini tree seeds its own; the real"
                    " tree's EXCLUDES holds its own)")
    args = ap.parse_args()
    for k in args.exclude:
        EXCLUDES[k] = "battery-injected exclusion"
    root = Path(args.root)
    if not (root / "std").is_dir():
        print(f"parse error: {root} does not look like the tree"
              " (std/ missing)", file=sys.stderr)
        return 2
    out, rc = check(root)
    print("\n".join(out))
    return rc


if __name__ == "__main__":
    sys.exit(main())
