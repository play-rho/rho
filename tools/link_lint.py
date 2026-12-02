#!/usr/bin/env python3
"""link_lint.py — every relative markdown link in the live docs
resolves.

The D3 guard checks the TODO map's links; this instrument
generalizes the same law to the whole live documentation set —
README.md, TODO.md, docs/ (minus status-log/, whose entries are
point-in-time records), and spec/ — judging every inline
`[text](target)` link whose target is a filesystem path (external
http(s)/mailto targets and bare `#anchor` self-references never
enter; an anchor after a path is checked as the path). A target
resolving to nothing is a dead link: the doc rotted under a move
the link's own commit never swept. Exit 1 on any dead link; exit
2 on a missing scan root. Deterministic by construction.

--root DIR re-points the scan (the battery's miniature trees ride
it).
"""

import argparse
import re
import sys
from pathlib import Path

LINK = re.compile(r"\[[^\]]*\]\(([^)\s]+)\)")

SCAN_GLOBS = [
    "README.md",
    "TODO.md",
    "docs/**/*.md",
    "spec/*.md",
]

SKIP_PARTS = ("status-log",)


def live_files(root):
    """The live documentation set, status-log archives exempt."""
    files = []
    for pat in SCAN_GLOBS:
        files.extend(root.glob(pat))
    return sorted({f for f in files
                   if not any(part in f.parts for part in SKIP_PARTS)})


def check(root):
    out, bad = [], 0
    files = live_files(root)
    if not files:
        out.append("parse error: no live docs found under the scan globs")
        return out, 2
    dead = []
    seen = 0
    for f in files:
        for m in LINK.finditer(f.read_text(errors="replace")):
            t = m.group(1)
            if t.startswith(("http://", "https://", "mailto:", "#")):
                continue
            path = t.split("#", 1)[0]
            if not path:
                continue  # a bare anchor rode in with the split
            seen += 1
            if not (f.parent / path).exists():
                dead.append(f"{f}: {t}")
    out.append(f"link lint: {len(files)} live files,"
               f" {seen} relative links checked")
    if dead:
        bad = 1
        out.append(f"dead (a relative link resolves to no file):"
                   f" {len(dead)}")
        out.extend(f"  {d}" for d in sorted(dead))
    else:
        out.append("dead (a relative link resolves to no file): none")
    out.append("verdict: ok" if not bad else "verdict: FAIL")
    return out, bad


def main():
    ap = argparse.ArgumentParser(description="the live-docs link lint")
    ap.add_argument("--root", default=str(Path(__file__).resolve().parent.parent),
                    help="the tree to scan (default: this checkout)")
    args = ap.parse_args()
    root = Path(args.root)
    if not (root / "docs").is_dir():
        print(f"parse error: {root} does not look like the tree"
              " (docs/ missing)", file=sys.stderr)
        return 2
    out, rc = check(root)
    print("\n".join(out))
    return rc


if __name__ == "__main__":
    sys.exit(main())
