#!/usr/bin/env python3
"""panic_cov.py — the panic catalog becomes a checked fact (W.R21).

Both catalogs say COMPLETE (docs/panics.md's header, spec/spec.md
§3's title); this tool makes that claim a checked fact on every run.
It extracts every reachable panic message from the tree, diffs it
against BOTH catalogs, diffs the two catalogs against each other,
and verifies every current row is named by the docs page's own
"where every row is pinned" table (the page calls a row without an
anchor a defect in itself).

Scan sets:
  (a) compiler-inserted — `emit_panic(..., "...")` in boot/src/*.c;
  (b) library-reachable — `panic("...")` in boot/prelude/prelude.rho
      and std/*/lib.rho;
  (c) host — the runtime's own stops, which are not emit_panic
      calls; each is an explicit HOST_ANCHORS entry verified by a
      literal string search over boot/src so a renamed or removed
      host message cannot keep its row green silently.

Every message is a string literal today, so a syntactic extraction
is exact. A message slot with NO string literal (a dynamically
built message) is a NONLITERAL call site and must be registered in
NONLITERAL_ALLOW by file:line with a reason — it cannot escape
silently. Stale allowlist entries fail: a site that became literal,
or a pending row that became code-backed, trips the run until the
entry is retired.

Exclusions are explicit prefix rules (boot's own engine trap text —
`wasm: ...`, `memory.init: ...` — is a toolchain defect, not a user
behavior); every excluded message is reported, never dropped in
silence.

The three registered checks per run:
  (1) code-only  — a reachable message with no catalog row;
  (2) doc-only   — a catalog row nothing reaches (DOC_ONLY_ALLOW
      holds the registered pending rows, message-keyed);
  (3) unanchored — a current docs row the anchor table does not name
      (a row is anchored when some anchor row's FIRST CELL carries
      the message as a literal backticked token).

Plus the catalogs-against-each-other diff: the two COMPLETE tables
must name the same row set.

Deterministic by construction: every list is sorted before print.
Exit 0 only when every check is green; 1 on any gap; 2 on a parse
error (a missing file or section is loud, never a green 0/0).
--root DIR re-points the whole scan at a miniature tree (the test
battery's rows ride it).
"""

import argparse
import re
import sys
from pathlib import Path

# ---- host stops: not emit_panic calls, verified by literal search ----
HOST_ANCHORS = {
    "stack overflow": "the interpreter's own depth cap (boot/src/interp.c)",
    "out of memory": "the kernel allocator's growth-failure stop (boot/src/kernel.c)",
    "eq cycle": "the comparison walker's cycle check (boot/src/kernel.c)",
    "hash cycle": "the hashing walker's cycle check (boot/src/kernel.c)",
}

# ---- dynamically built message slots, by file:line, with a reason ----
NONLITERAL_ALLOW = {
    "boot/prelude/prelude.rho:159":
        "Option.expect(msg) — the caller's message is the payload",
    "boot/prelude/prelude.rho:221":
        "Result.expect(msg) — the caller's message is the payload",
}

# ---- catalog rows nothing reaches yet, message-keyed, with a reason ----
DOC_ONLY_ALLOW = {
    "index out of range":
        "pending W.R19 C1 (the conversion seam); retires `make count"
        " negative` at its landing",
}

# ---- boot's own engine trap text: a toolchain defect, not a row ----
EXCLUDE_PREFIXES = {
    "wasm: ": "boot's own engine trap text (toolchain defect)",
    "memory.init: ": "boot's own engine trap text (toolchain defect)",
}

# the C side matches ONLY emit_panic (boot's own internal `panic()`
# is the toolchain's abort, a defect class, never a user row); the
# rho side matches ONLY bare `panic(` (no emit_ prefix, no method)
C_CALL_RE = re.compile(r"\bemit_panic\s*\(")
RHO_CALL_RE = re.compile(r"(?<![\w_])panic\s*\(")
LITERAL_RE = re.compile(r'"((?:[^"\\]|\\.)*)"')
CATALOG_ROW_RE = re.compile(r"^\|\s*`([^`]+)`\s*\|")
LINE_COMMENT_RE = re.compile(r"//.*")
BLOCK_COMMENT_RE = re.compile(r"/\*.*?\*/", re.S)


def strip_comments(text, c_block):
    """Drop comments so a commented-out call cannot enter the scan."""
    if c_block:
        text = BLOCK_COMMENT_RE.sub(" ", text)
    return "\n".join(LINE_COMMENT_RE.sub("", ln) for ln in text.split("\n"))


def literal_args(text, open_paren_end):
    """String literals across one call's balanced args, plus the
    character right after the closing paren — a `{` marks the
    function's own DEFINITION, not a call site."""
    depth = 1
    i = open_paren_end
    while i < len(text) and depth > 0:
        ch = text[i]
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        i += 1
    while i < len(text) and text[i] in " \t\n":
        i += 1
    after = text[i] if i < len(text) else ""
    return LITERAL_RE.findall(text[open_paren_end:i]), after


def scan_calls(root, pattern, c_side):
    """Yield (file, line, [literals], nonliteral) for every call site."""
    call_re = C_CALL_RE if c_side else RHO_CALL_RE
    sites = []
    for path in sorted(root.glob(pattern)):
        rel = str(path.relative_to(root))
        text = strip_comments(path.read_text(errors="replace"), c_side)
        for m in call_re.finditer(text):
            lits, after = literal_args(text, m.end())
            if after == "{":
                continue  # the callee's definition, never a call site
            line = text.count("\n", 0, m.start()) + 1
            sites.append((rel, line, lits, not lits))
    return sites


def scan_tree(root):
    """The whole extraction: code messages, nonliteral sites, exclusions."""
    msgs, nonliteral, excluded = set(), [], []
    for pattern, c_side in (("boot/src/*.c", True),
                            ("boot/prelude/prelude.rho", False),
                            ("std/*/lib.rho", False)):
        for rel, line, lits, empty in scan_calls(root, pattern, c_side):
            if empty:
                nonliteral.append(f"{rel}:{line}")
                continue
            for lit in lits:
                msg = lit.replace('\\"', '"').replace("\\\\", "\\")
                cut = next((p for p in EXCLUDE_PREFIXES if msg.startswith(p)),
                           None)
                if cut is not None:
                    excluded.append(f"{msg} ({EXCLUDE_PREFIXES[cut]})")
                else:
                    msgs.add(msg)
    return msgs, nonliteral, excluded


def parse_catalog(root, rel, start_re):
    """The backticked first cells of one catalog's table rows."""
    path = root / rel
    if not path.exists():
        return None
    lines = path.read_text(errors="replace").split("\n")
    rows, inside = [], False
    for ln in lines:
        if not inside and re.search(start_re, ln):
            inside = True
            continue
        if inside and ln.startswith("## "):
            break
        if inside:
            m = CATALOG_ROW_RE.match(ln)
            if m:
                rows.append(m.group(1))
    return rows if inside else None


def parse_anchored(root):
    """Backticked tokens in each anchor row's FIRST CELL."""
    path = root / "docs/panics.md"
    lines = path.read_text(errors="replace").split("\n")
    anchored, inside = set(), False
    for ln in lines:
        if not inside and ln.startswith("## Where every row is pinned"):
            inside = True
            continue
        if inside and ln.startswith("## "):
            break
        if inside and ln.startswith("|"):
            first_cell = ln.split("|")[1]
            anchored.update(re.findall(r"`([^`]+)`", first_cell))
    return anchored


def check(root):
    """Run the whole audit; return (report_lines, exit_code)."""
    out = []
    bad = 0
    code, nonliteral, excluded = scan_tree(root)
    docs = parse_catalog(root, "docs/panics.md", r"^## The catalog")
    spec = parse_catalog(root, "spec/spec.md", r"^## 3\. Panic catalog")
    for label, rows in (("docs/panics.md", docs), ("spec/spec.md", spec)):
        if rows is None:
            out.append(f"parse error: no catalog table found in {label}")
            return out, 2
    anchored = parse_anchored(root)

    union = set(docs) | set(spec)
    host_missing = sorted(m for m in HOST_ANCHORS
                          if not any(m in p.read_text(errors="replace")
                                     for p in root.glob("boot/src/*.c")))
    full = code | set(HOST_ANCHORS)

    out.append(f"panic coverage: {len(full)} reachable messages"
               f" ({len(code)} code + {len(HOST_ANCHORS)} host),"
               f" {len(docs)}+{len(spec)} catalog rows,"
               f" {len(anchored & union)} anchored")
    out.append(f"excluded (toolchain traps): {len(excluded)}")
    for e in sorted(excluded):
        out.append(f"  excluded: {e}")

    def gap(label, items):
        nonlocal bad
        items = sorted(items)
        if items:
            bad = 1
            out.append(f"{label}: {len(items)}")
            out.extend(f"  {i}" for i in items)
        else:
            out.append(f"{label}: none")

    gap("code-only (a reachable message with no catalog row)",
        full - union)
    doc_only = union - full
    stale_doc = sorted(m for m in doc_only if m not in DOC_ONLY_ALLOW)
    gap("doc-only (a catalog row nothing reaches)", stale_doc)
    retired_doc = sorted(m for m in DOC_ONLY_ALLOW if m in full)
    gap("stale doc-only allowlist (the row became code-backed)", retired_doc)
    stale_nl = sorted(s for s in NONLITERAL_ALLOW if s not in nonliteral)
    gap("stale nonliteral allowlist (the site moved or went literal)",
        stale_nl)
    fresh_nl = sorted(s for s in nonliteral if s not in NONLITERAL_ALLOW)
    gap("nonliteral message slot (register it with a reason)", fresh_nl)
    if set(docs) != set(spec):
        bad = 1
        out.append(f"catalog drift (the two COMPLETE tables disagree):"
                   f" docs-only {sorted(set(docs) - set(spec))},"
                   f" spec-only {sorted(set(spec) - set(docs))}")
    else:
        out.append("catalog drift: none (both tables name the same rows)")
    gap("unanchored (a row the anchor table does not name)",
        set(docs) - anchored)
    gap("host anchor lost (a host stop's literal left boot/src)",
        host_missing)

    out.append("verdict: ok" if not bad else "verdict: FAIL")
    return out, bad


def main():
    ap = argparse.ArgumentParser(description="the panic catalog checker")
    ap.add_argument("--root", default=str(Path(__file__).resolve().parent.parent),
                    help="the tree to scan (default: this checkout)")
    args = ap.parse_args()
    root = Path(args.root)
    if not (root / "docs/panics.md").exists():
        print(f"parse error: {root} does not look like the tree"
              " (docs/panics.md missing)", file=sys.stderr)
        return 2
    out, rc = check(root)
    print("\n".join(out))
    return rc


if __name__ == "__main__":
    sys.exit(main())
