#!/usr/bin/env python3
"""conformance.py — generate the §11 conformance map from anchors.

Scans every tests/**/*_test.rho for `// spec: <doc> §<n>` anchors
and prints rule → suite-area coverage. Exit 1 when a suite area in
spec/spec.md §11's table has no anchored case (the gate's no-empty-
rows law); exit 0 with the green map.

The second check reads §11's table itself: every fixture-shaped
reference the map names — a suite-area token, a brace-expanded
member, a backticked anchor — must RESOLVE under tests/ (an exact
`.rho`, a bare stem's `.rho`/`_test.rho`/prefix family, a `*` glob,
or a directory), the same law panic_cov's anchor-resolution check
uses. A reference resolving to nothing is a dead ref and exits 1:
a row whose fixture was renamed or deleted stops being evidence
the day the rename lands, and the map must say so, not echo. Prose
("gate (canary)", "the verb itself") carries no tests/ path and
never enters the check.

--root re-points the whole scan at a miniature tree (the battery's
rows ride it); --map-only judges the resolution check alone (a
miniature tree carries none of the real suite areas the anchor
walk demands).
"""

import argparse
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TESTS = os.path.join(ROOT, "tests")

# suite areas named by spec §11's table (dir under tests/, or a
# corpus anchor): every row must hold at least one anchored case
AREAS = [
    "lang/literals", "diag", "multiline", "lang/escapes", "modsys",
    "lang/shadow", "lang/labels", "lang/compound",
    "lang/precedence", "lang/match", "lang/bare_variants", "lang/const", "lang/as",
    "lang/overload", "lang/generics", "lang/option", "eq", "corpus",
    "lang/qmark", "lang/mut", "print", "lang/expr",
    "lang/panic", "lang/rc", "lang/arith", "strops", "params",
    "print", "robust",
]

ANCHOR = re.compile(r"^// spec: (.*?)\s*(?:§+\s*([\w.]+))?\s*$",
                    re.MULTILINE)
BRACE = re.compile(r"(\S*)\{([^}]*)\}")
TOKEN_SPLIT = re.compile(r"[\s,+]+")
TRAIL = ".,;:()'`\"——"


def load_lines(path):
    with open(path) as fh:
        return fh.read().split("\n")


def map_rows(lines):
    """§11's table as (rule, area_cell) pairs; header and separator
    rows never pass the cell shape."""
    rows, inside = [], False
    for ln in lines:
        if not inside and ln.startswith("## 11."):
            inside = True
            continue
        if inside and ln.startswith("## "):
            break
        if inside and ln.startswith("|"):
            cells = ln.split("|")
            if len(cells) < 4:
                continue
            rule = cells[1].strip()
            area = cells[2].strip()
            if not area or rule == "rule" or set(rule) <= {"-", " "}:
                continue
            rows.append((rule, area))
    return rows


def resolve_ref(tests, tok):
    """The files one map reference resolves to under tests/ — an
    exact `.rho` name, a bare stem (its `.rho`, its `_test.rho`,
    then its whole prefix family), a `*` glob, or a directory.
    [] is a dead reference; that is the check's point."""
    p = os.path.join(tests, tok)
    if os.path.isdir(p):
        return ["<dir>"]
    if tok.endswith("*"):
        d, base = os.path.split(p)
        if not os.path.isdir(d):
            return []
        return sorted(f for f in os.listdir(d)
                      if f.startswith(base[:-1]))
    for cand in (tok, tok + "_test"):
        q = os.path.join(tests, cand + ".rho")
        if os.path.isfile(q):
            return [q]
    d = os.path.dirname(p)
    if not os.path.isdir(d):
        return []
    base = os.path.basename(p)
    return sorted(f for f in os.listdir(d)
                  if f.startswith(base) and f.endswith(".rho"))


def check_map(root, lines):
    """(references_checked, dead) — every fixture-shaped token the
    §11 table names (head before the slash, or the bare token, in
    tests/'s subdirectory set) must resolve."""
    tests = os.path.join(root, "tests")
    test_dirs = ({d for d in os.listdir(tests)
                  if os.path.isdir(os.path.join(tests, d))}
                 if os.path.isdir(tests) else set())
    dead = []
    seen = 0
    for rule, area in map_rows(lines):
        # a brace set shares its head (`lang/{a,b}` = lang/a lang/b)
        cell = BRACE.sub(lambda m: " " + " ".join(
            f"{m.group(1)}{x}" for x in m.group(2).split(",")), area)
        cell = cell.replace("`", " ")
        for raw in TOKEN_SPLIT.split(cell):
            tok = raw.strip(TRAIL)
            if not tok:
                continue
            head = tok.split("/", 1)[0]
            if head not in test_dirs:
                continue
            seen += 1
            if not resolve_ref(tests, tok):
                dead.append(f"{tok} (row: {rule[:48]})")
    return seen, sorted(set(dead))


def anchor_walk(tests):
    hits = {}
    for dp, _, fs in os.walk(tests):
        for f in fs:
            if not f.endswith("_test.rho"):
                continue
            path = os.path.join(dp, f)
            rel = os.path.relpath(path, ROOT)
            area = os.path.dirname(rel)[len("tests/"):]
            if area.startswith("canary"):
                continue
            if area == "lang":
                # lang's areas live in file stems: lang/labels is
                # lang/labels_test.rho (spec §11's suite areas)
                area = "lang/" + f[:-len("_test.rho")]
            with open(path) as fh:
                for m in ANCHOR.finditer(fh.read()):
                    rule = m.group(1).strip()
                    key = (area, rule,
                           ("§" + m.group(2)) if m.group(2) else "")
                    hits.setdefault(key, []).append(
                        os.path.basename(path))
    return hits


def main():
    ap = argparse.ArgumentParser(description="the §11 conformance map")
    ap.add_argument("--root", default=ROOT,
                    help="the tree to scan (default: this checkout)")
    ap.add_argument("--map-only", action="store_true",
                    help="judge the map-resolution check alone (the"
                    " battery's miniature trees carry none of the real"
                    " suite areas the anchor walk demands)")
    args = ap.parse_args()
    root = args.root
    tests = os.path.join(root, "tests")

    spec_path = os.path.join(root, "spec", "spec.md")
    if not os.path.isfile(spec_path):
        print(f"parse error: no spec/spec.md under {root}")
        return 2
    seen, dead = check_map(root, load_lines(spec_path))
    print("map resolution (every fixture the map names resolves)")
    print(f"  {seen} references checked")
    if dead:
        print(f"DEAD REFS: {len(dead)}")
        for d in dead:
            print(f"  {d}")
        return 1
    print("  no dead refs")
    if args.map_only:
        return 0

    hits = anchor_walk(tests)
    by_area = {}
    for (area, rule, sec), files in sorted(hits.items()):
        by_area.setdefault(area, []).append((rule, sec, files))

    empty = [a for a in AREAS if a not in by_area]
    print("conformance map (from // spec: anchors)")
    for a in AREAS:
        rows = by_area.get(a, [])
        mark = "OK  " if rows else "EMPTY"
        print(f"  {mark} {a:18s} {len(rows)} rule(s)")
        for rule, sec, files in rows:
            one = files[0]
            more = f" (+{len(files) - 1})" if len(files) > 1 else ""
            print(f"         - {rule} {sec} -> {one}{more}")
    if empty:
        print(f"\nEMPTY ROWS: {', '.join(empty)}")
        return 1
    print("\nno empty rows")
    return 0


if __name__ == "__main__":
    sys.exit(main())
