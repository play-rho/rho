#!/usr/bin/env python3
"""spec_cov.py — the label-vs-heading coverage matrix (session 187's
refusal-matrix pass, mechanized).

The audit derived by hand what this tool derives on every run: the
matrix of spec sections (the numbered `##`/`###` headings under
spec/) against the fixtures' `// spec:` labels (the label block is
the `// spec:` line plus its `//`-comment continuation lines). A
section is COVERED when some label cites it file-prefixed — the
form `type-system §19.1` (or the rarer `§type-system 90` order).
Bare `§N` citations carry no file and are counted, never credited;
labels that point at roadmap or design docs instead of spec/ are
counted in their own bucket; citations of sections that do not
exist are DANGLING and listed, not dropped.

With --expect FILE the uncovered top-level sections are diffed
against the registered residual (one `file §N` per line, `#`
comments and blank lines ignored): any drift — a newly uncovered
section, or one registered but since covered — exits 1 with the
diff, the shape the gate-leg wiring (registered for the
post-release window) will consume. With --docs the LIVE docs
set (docs/ minus status-log/, whose entries are point-in-time
records) is scanned for the same file-prefixed citations, and
its dangling set joins the expectation as `docsdangling:`
lines.

Deterministic by construction: every list is sorted before print.
"""

import argparse
import re
import sys
from pathlib import Path

SPEC_FILES = {  # spec/ base name -> the label's file token
    "spec.md": "spec",
    "syntax.md": "syntax",
    "type-system.md": "type-system",
    "module-system.md": "module-system",
    "formatting.md": "formatting",
}
FILE_TOKENS = sorted(SPEC_FILES.values(), key=len, reverse=True)

# a numbered heading row: `## 19. The unsafe window`, `### 16.1 Debug`
HEADING_RE = re.compile(r"^(#{2,3})\s+([0-9]+(?:\.[0-9]+)?)[.)]?\s")
# the label block opener and its continuation grammar
LABEL_RE = re.compile(r"^//\s*spec:\s*(.*)$")
CONT_RE = re.compile(r"^//\s?(.*)$")
DIRECTIVE_RE = re.compile(r"^//\s*[a-z][a-z0-9_-]*\s*:")
# file-prefixed citations, both orders (`type-system §19.1`,
# `§type-system 90`); §§ marks a range (`§§9–15`)
CITE_FILE_FIRST = re.compile(
    r"\b(" + "|".join(FILE_TOKENS) + r")\s+(§§?|§)\s*"
    r"([0-9]+(?:\.[0-9]+)?)(?:\s*[–—-]\s*([0-9]+(?:\.[0-9]+)?))?"
)
CITE_FILE_AFTER = re.compile(
    r"§\s*\b(" + "|".join(FILE_TOKENS) + r")\s+([0-9]+(?:\.[0-9]+)?)"
)
BARE_CITE = re.compile(r"§+\s*([0-9]+(?:\.[0-9]+)?)")
OTHER_DOC = re.compile(r"docs/(roadmap|design|status-log)/")


def parse_headings(spec_dir):
    """{(file_token, "N"|"N.M"): title} for every numbered heading."""
    rows = {}
    for base, token in sorted(SPEC_FILES.items()):
        path = spec_dir / base
        if not path.is_file():
            continue
        for line in path.read_text(encoding="utf-8").splitlines():
            m = HEADING_RE.match(line)
            if m:
                rows[(token, m.group(2))] = line[m.end(2):].strip(" .")
    return rows


def label_blocks(tests_dir):
    """Every `// spec:` label block: (path, joined text)."""
    for path in sorted(tests_dir.rglob("*.rho")):
        try:
            lines = path.read_text(encoding="utf-8").splitlines()
        except UnicodeDecodeError:
            continue
        i = 0
        while i < len(lines):
            m = LABEL_RE.match(lines[i])
            if not m:
                i += 1
                continue
            parts = [m.group(1)]
            j = i + 1
            while j < len(lines):
                c = CONT_RE.match(lines[j])
                if not c or DIRECTIVE_RE.match(lines[j]):
                    break
                parts.append(c.group(1))
                j += 1
            yield path, " ".join(parts)
            i = j


def scan_docs(headings, docs_dir):
    """File-prefixed spec citations in the LIVE docs set —
    docs/*.md and docs/*/*.md, EXCLUDING docs/status-log/
    (log entries are point-in-time records written in the same
    commit as their work; their citations were true when
    written and the verbatim law keeps them so). Returns the
    dangling citations as (citation, file) pairs."""
    out = []
    paths = [p for p in sorted(docs_dir.rglob("*.md"))
             if "status-log" not in p.parts]
    for p in paths:
        t = p.read_text(encoding="utf-8", errors="replace")
        for m in CITE_FILE_FIRST.finditer(t):
            token, marks, start, end = (m.group(1), m.group(2),
                                        m.group(3), m.group(4))
            rng = end if (marks == "§§" and end) else None
            for num in expand_range(start, rng):
                if (token, section_key(num)) not in headings:
                    out.append((f"{token} §{num}", str(p)))
        for m in CITE_FILE_AFTER.finditer(t):
            token, num = m.group(1), m.group(2)
            if (token, section_key(num)) not in headings:
                out.append((f"{token} §{num}", str(p)))
    return sorted(set(out))


def section_key(num):
    """`26-6`-style paragraph citations credit the parent row."""
    return num.split(".")[0] if "." not in num else num


def scan(labels, headings):
    credited = {}     # (token, section) -> [fixture relpaths]
    dangling = []     # citations of sections that do not exist
    ambiguous = 0     # bare §N citations (no file token)
    other_doc = 0     # labels pointing at roadmap/design docs
    unlabeled = 0     # label blocks citing no spec section at all
    for path, text in labels:
        rel = str(path)
        hit = False
        for m in CITE_FILE_FIRST.finditer(text):
            token, marks, start, end = m.group(1), m.group(2), m.group(3), m.group(4)
            rng = end if (marks == "§§" and end) else None
            for num in expand_range(start, rng):
                key = (token, section_key(num))
                if key in headings:
                    credited.setdefault(key, []).append(rel)
                    hit = True
                else:
                    dangling.append(f"{rel}: {token} §{num}")
                    hit = True
        for m in CITE_FILE_AFTER.finditer(text):
            token, num = m.group(1), m.group(2)
            key = (token, section_key(num))
            if key in headings:
                credited.setdefault(key, []).append(rel)
                hit = True
            else:
                dangling.append(f"{rel}: {token} §{num}")
                hit = True
        if not hit:
            if OTHER_DOC.search(text):
                other_doc += 1
            elif BARE_CITE.search(text):
                ambiguous += 1
            else:
                unlabeled += 1
    return credited, sorted(set(dangling)), ambiguous, other_doc, unlabeled


def expand_range(start, end):
    """`9`..`15` from a §§ range; decimals collapse to the endpoints."""
    if not end:
        return [start]
    a = [int(p) for p in start.split(".")]
    b = [int(p) for p in end.split(".")]
    if len(a) == 1 and len(b) == 1:
        lo, hi = sorted((a[0], b[0]))
        return [str(n) for n in range(lo, hi + 1)]
    return [start, end]


def top_level_uncovered(credited, headings):
    """The residual the expectation registers: every uncovered
    top-level (##) section, plus an uncovered subhead ONLY when its
    parent section is covered (a subhole the parent's row would
    otherwise mask — an uncovered parent's row already carries the
    signal for the whole §N family). A covered subhead marks its
    parent covered."""
    uncovered = []
    for (token, sec), title in sorted(headings.items()):
        if "." in sec:
            parent = sec.split(".")[0]
            parent_covered = (token, parent) in credited or any(
                (t, s) in credited
                for (t, s) in headings
                if t == token and s.startswith(parent + ".")
            )
            if parent_covered and (token, sec) not in credited:
                uncovered.append((token, sec, title))
            continue
        covered = (token, sec) in credited or any(
            (t, s) in credited
            for (t, s) in headings
            if t == token and s.startswith(sec + ".")
        )
        if not covered:
            uncovered.append((token, sec, title))
    return uncovered


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--root", default=".", help="repo root (spec/, tests/)")
    ap.add_argument("--docs", action="store_true",
                    help="also scan the LIVE docs set (docs/ minus "
                         "status-log/) for dangling file-prefixed spec "
                         "citations")
    ap.add_argument("--expect", metavar="FILE",
                    help="diff the uncovered set AND the dangling citation "
                         "set against this registered residual; exit 1 on "
                         "drift")
    args = ap.parse_args()
    root = Path(args.root)
    headings = parse_headings(root / "spec")
    credited, dangling, ambiguous, other_doc, unlabeled = scan(
        label_blocks(root / "tests"), headings)

    def sort_key(item):
        token, sec = item
        return (token, [int(p) for p in sec.split(".")])

    print("matrix: spec section vs file-prefixed fixture labels")
    for key in sorted(credited, key=sort_key):
        fixtures = sorted(set(credited[key]))
        title = headings.get(key, "")
        print(f"  {key[0]} §{key[1]} {title} — {len(fixtures)}")
        for f in fixtures:
            print(f"      {f}")
    print(f"labels: {ambiguous} bare-§ (no file token, not credited), "
          f"{other_doc} roadmap/design-doc labels, "
          f"{unlabeled} citing no spec section")
    dangling_set = sorted({d.split(": ", 1)[1] for d in dangling})
    if dangling_set:
        print("dangling (cited section does not exist):")
        for d in dangling_set:
            print(f"  {d}")
    uncovered = top_level_uncovered(credited, headings)
    print("uncovered top-level sections (no file-prefixed label):")
    for token, sec, title in uncovered:
        print(f"  {token} §{sec} {title}")

    docs_dangling = []
    if args.docs:
        docs_dangling = scan_docs(headings, root / "docs")
        if docs_dangling:
            print("dangling docs citations (live set, spec section "
                  "does not exist):")
            for cite, path in docs_dangling:
                print(f"  {cite} — {path}")
        else:
            print("docs citations: every file-prefixed spec reference "
                  "resolves (live set)")

    if args.expect:
        reg = {"uncovered": set(), "dangling": set(),
               "docsdangling": set()}
        for line in Path(args.expect).read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line.startswith("#") or not line:
                continue
            kind, sep, rest = line.partition(": ")
            rest = rest.split("#", 1)[0].strip()  # trailing annotations
            if kind not in reg or not sep or not rest:
                print(f"MALFORMED EXPECTATION LINE: {line}")
                return 2
            reg[kind].add(rest)
        act = {"uncovered": {f"{t} §{s}" for t, s, _ in uncovered},
               "dangling": set(dangling_set),
               "docsdangling": {f"{c} — {p}" for c, p in docs_dangling}}
        # the docsdangling class is unobservable without the docs
        # scan: without --docs the live set is empty by construction,
        # so comparing it would read every registered row as "gone".
        # The class's diff belongs to the --docs run alone.
        kinds = ("uncovered", "dangling", "docsdangling") \
            if args.docs else ("uncovered", "dangling")
        drift = [f"{side} {kind}: {d}"
                 for kind in kinds
                 for side, keys in (("+", act[kind] - reg[kind]),
                                    ("-", reg[kind] - act[kind]))
                 for d in sorted(keys)]
        if drift:
            print("RESIDUAL DRIFT vs registered expectation "
                  "(+ unregistered, - registered but gone):")
            for d in drift:
                print(f"  {d}")
            return 1
        print("residual matches the registered expectation")
    return 0


if __name__ == "__main__":
    sys.exit(main())
