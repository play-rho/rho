#!/usr/bin/env python3
"""watcensus.py — the kernel-call census over a .wat (the W.weak
counting-law witness class, made a tool).

Session 113's two ad-hoc greps mis-mapped wasm function indices
twice; the two traps are structural and this tool owns them:
  (1) the IMPORT functions come first in the index space — a bare
      `call N` resolves through imports THEN the defined funcs;
  (2) the fn names carry the `fN_` prefix (the deterministic
      naming) — matches are suffix-based (`Vec.set` matches
      `f114_./std/collections/lib.rho.Vec.set$weak_Inner_`).

Session 114's read-arm census found the THIRD trap: fns with
early returns carry DUAL-PATH tail emission (the return-path
unwind AND the fall-through cleanup — exactly one executes at
runtime), so static per-fn RELEASE counts may lawfully exceed
retains by the duplicated tail sites. Balance witnesses are
written single-path (no weak params, deaths in-body), or read
the counts knowing the tail duplicates.

Usage:
  watcensus.py FILE.wat [fn-substring]   # per-fn kernel-call counts
  watcensus.py FILE.wat --total          # module-level totals

Output: for each function whose body calls a k.* kernel, the
counts by kernel short name (retain/release/wretain/wrelease/
weak_get/...), sorted by call site order of first use. The exit
code is 0 unless the file fails to parse at the top level.
"""
import re
import sys

KERNEL_RE = re.compile(r"_k\.([A-Za-z0-9_]+)")


def parse(path):
    s = open(path, encoding="utf-8", errors="replace").read()
    n_imports = len(re.findall(r"\(import [^\n]*\(func ", s))
    funcs = re.split(r"\n  \(func ", s)[1:]
    names = []
    bodies = []
    for f in funcs:
        head = f.split("\n", 1)[0]
        m = re.match(r"(\$?\S*)", head)
        names.append(m.group(1).strip("$()") if m else "?")
        bodies.append(f)
    all_names = ["<import %d>" % i for i in range(n_imports)] + names
    return all_names, names, bodies


def short(name):
    m = KERNEL_RE.search(name)
    return "k." + m.group(1) if m else name


def census(body, all_names):
    counts = {}
    order = []
    for m in re.finditer(r"call (\d+)", body):
        j = int(m.group(1))
        if j >= len(all_names):
            continue
        k = short(all_names[j])
        if not k.startswith("k."):
            continue
        if k not in counts:
            counts[k] = 0
            order.append(k)
        counts[k] += 1
    return counts, order


def main():
    if len(sys.argv) < 2:
        print(__doc__, file=sys.stderr)
        return 2
    path = sys.argv[1]
    want = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] != "--total" else None
    total = "--total" in sys.argv[2:]
    try:
        all_names, names, bodies = parse(path)
    except OSError as e:
        print(f"watcensus: cannot read {path}: {e}", file=sys.stderr)
        return 2
    if total:
        agg = {}
        for b in bodies:
            c, _ = census(b, all_names)
            for k, v in c.items():
                agg[k] = agg.get(k, 0) + v
        for k in sorted(agg):
            print(f"{k} {agg[k]}")
        return 0
    for n, b in zip(names, bodies):
        if want and want not in n:
            continue
        c, order = census(b, all_names)
        if not c:
            continue
        row = " ".join(f"{k}={c[k]}" for k in order)
        print(f"{n}: {row}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
