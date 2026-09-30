#!/usr/bin/env python3
"""conformance.py — generate the §11 conformance map from anchors.

Scans every tests/**/*_test.rho for `// spec: <doc> §<n>` anchors
and prints rule → suite-area coverage. Exit 1 when a suite area in
spec/spec.md §11's table has no anchored case (the gate's no-empty-
rows law); exit 0 with the green map.
"""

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


def main():
    hits = {}
    for dp, _, fs in os.walk(TESTS):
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
