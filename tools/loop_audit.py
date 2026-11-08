#!/usr/bin/env python3
"""loop_audit.py — the modernization wave's guard.

Every 'while VAR < ...' walk must advance VAR inside its own
body (the wave's own lesson, caught live by battery_ckcache: a
pattern rewrite swallowed three increments and hung two loops —
the interpreter's fuel hid nothing, the battery's wall did).

Usage: loop_audit.py FILE...   (exit 1 names the offenders)
"""
import re
import sys


def audit(path):
    lines = open(path).read().split("\n")
    bad = []
    for idx, l in enumerate(lines):
        m = re.match(r"(\s*)while (\w+) < ", l)
        if not m:
            continue
        iv = m.group(2)
        depth = 0
        for j in range(idx, len(lines)):
            depth += lines[j].count("{") - lines[j].count("}")
            if j > idx and depth == 0:
                body = "\n".join(lines[idx + 1 : j])
                # any assignment TO the index var advances it
                # (the +1 form, but also binary-search moves like
                # lo = mid / hi = mid - 1)
                if not re.search(
                    re.escape(iv) + r" (= [^=]|\+=)", body
                ):
                    bad.append((path, idx + 1, l.strip()[:60]))
                break
    return bad


def main():
    offenders = []
    for path in sys.argv[1:]:
        offenders += audit(path)
    for p, ln, text in offenders:
        print("LOOP AUDIT: %s:%d never advances: %s" % (p, ln, text))
    sys.exit(1 if offenders else 0)


if __name__ == "__main__":
    main()
