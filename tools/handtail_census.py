#!/usr/bin/env python3
"""handtail_census.py — the modernization wave's hand-tail census.

The wave's mechanical baseline (fc6bd1e) converted 132 of the 1,351
census walks; the rest are the shapes the consent pair correctly
refuses. This tool is the work list: every `while VAR < ...` walk in
the named files (default: libs/ + std/) classified into the
converter's own categories, so the hand tail is countable, per-file,
and stable across sessions. The census is the WORK LIST, not the
gate — the converter's own refusal plus the per-loop audit stay the
consent mechanism; this tool only measures.

Categories (a walk lands in exactly one primary class, first match
wins in the order below):
  no-advance — the walk never assigns the index (loop_audit's own
               offender class, counted here for completeness)
  jump       — an advance that is not the plain `idx = idx + 1` tail
               (step forms, binary-search moves)
  guard-exit — a `return` or `break` before the last advance
  indexed    — the index addresses a collection other than its own
               walk's subject (parallel-index walks)
  e-mut      — shape-e but the body mutates the walked collection
               (the -e guard's own mutator list: push/set/insert/
               remove/pop/clear/retain/append/reserve) — refused,
               counted apart so the e bucket stays the honest
               mechanical upper bound
  e          — the -e element walk's shape: every index read is the
               walk collection's own `X.get(idx)` and every such read
               names the same collection
  r          — the rest: the index reads freely (string ranges,
               arithmetic on the index) and advances +1 (the -r
               consent class)

Reuse: the brace/string/comment-aware body scan IS loop_audit.scan,
composed by import — the wave's one scanner law (a second brace
counter is how the false-negative class was born).

Usage: handtail_census.py [FILE|DIR]...   (default libs/ std/)
Prints the table; a missing explicit path or an empty selection
exits 2 (the D1 law).
"""
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from loop_audit import scan

WALK = re.compile(r"^(\s*)while (\w+) < (\S+)").match


def body_of(lines, idx):
    """The walk's body: the brace-aware extent loop_audit uses."""
    depth = 0
    in_str = False
    for j in range(idx, len(lines)):
        d, in_str = scan(lines[j], in_str)
        depth += d
        if j > idx and depth == 0:
            return "\n".join(lines[idx + 1 : j])
    return None  # unterminated: the audit's own domain, not ours


def classify(var, subj, body):
    """One walk's primary category, first match wins."""
    if body is None:
        return "unterminated"
    assigns = re.findall(
        r"(?<![\w.])" + re.escape(var) + r"\s*(=[^=]|\+=)", body
    )
    if not assigns:
        return "no-advance"
    tails = re.findall(
        r"(?<![\w.])" + re.escape(var) + r"\s*=\s*" + re.escape(var)
        + r"\s*\+\s*1\b",
        body,
    )
    if len(tails) != len(assigns):
        return "jump"
    # any refused control flow: exit guards and the continue+count
    # walks the -e docstring names (they keep their indexes)
    if re.search(r"\b(return|break|continue)\b", body):
        return "guard-exit"
    reads = re.findall(
        r"([\w.\[\]]+)\.(?:get|at)\s*\(\s*" + re.escape(var) + r"\s*\)",
        body,
    )
    others = {r for r in reads if r != subj}
    if others:
        return "indexed"
    if reads:
        if re.search(
            re.escape(subj)
            + r"\.(push|set|insert|remove|pop|clear|retain|append|reserve)\b",
            body,
        ):
            return "e-mut"
        return "e"
    return "r"


def census(path):
    """(total, per-category Counter) for one file."""
    import collections

    counts = collections.Counter()
    lines = open(path, errors="replace").read().split("\n")
    for k, l in enumerate(lines):
        m = WALK(l)
        if not m:
            continue
        var = m.group(2)
        subj = m.group(3)
        # the walk's subject is the COLLECTION: strip the .len() tail
        # the while-line carries (`bodies.len()` walks read `bodies`)
        if subj.endswith(".len()"):
            subj = subj[: -len(".len()")]
        counts[classify(var, subj, body_of(lines, k))] += 1
    return counts


def walk_roots(roots):
    for r in roots:
        if os.path.isfile(r):
            yield r
        elif os.path.isdir(r):
            for dp, _, fs in os.walk(r):
                for f in sorted(fs):
                    if f.endswith(".rho"):
                        yield os.path.join(dp, f)


def main():
    roots = sys.argv[1:] or ["libs", "std"]
    missing = [r for r in roots if not os.path.exists(r)]
    if missing:
        print("handtail census: missing paths: %s" % ", ".join(missing))
        sys.exit(2)
    files = list(walk_roots(roots))
    if not files:
        print("handtail census: empty selection (no .rho files)")
        sys.exit(2)
    import collections

    total = collections.Counter()
    per_file = []
    for f in files:
        c = census(f)
        if sum(c.values()):
            per_file.append((f, c))
            total.update(c)
    n = sum(total.values())
    cats = ["e", "e-mut", "r", "guard-exit", "jump", "indexed",
            "no-advance", "unterminated"]
    print("handtail census: %d walks in %d files" % (n, len(per_file)))
    for c in cats:
        if total.get(c):
            print("  %-11s %d" % (c + ":", total[c]))
    for f, c in per_file:
        row = " ".join("%s=%d" % (k, v) for k, v in sorted(c.items()))
        print("  %s  %s" % (f, row))


if __name__ == "__main__":
    main()
