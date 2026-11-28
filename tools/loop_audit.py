#!/usr/bin/env python3
"""loop_audit.py — the modernization wave's guard.

Every 'while VAR < ...' walk must advance VAR inside its own
body (the wave's own lesson, caught live by battery_ckcache: a
pattern rewrite swallowed three increments and hung two loops —
the interpreter's fuel hid nothing, the battery's wall did).

The body scan counts braces OUTSIDE string literals and skips
// comments: rho's fmt/format strings carry literal braces, and
the naive per-line count let an unbalanced string brace swallow
the loop's close — the scan then ran into following code, where
an assignment to the index (even one AFTER the loop) passed the
guard as a false negative (measured 2026-11-25; the battery's
false-pass row pins it).

Usage: loop_audit.py FILE...   (exit 1 names the offenders,
exit 2 without FILE args — no-args must not pass silently)
"""
import re
import sys


def scan(line, in_str):
    """One line's unquoted brace balance and the string state out.

    String literals never span lines in the tree (newlines ride as
    \\n escapes), but the state still carries across the call so a
    hypothetical spanning line cannot desynchronize the depth.
    """
    delta = 0
    i = 0
    n = len(line)
    while i < n:
        c = line[i]
        if in_str:
            if c == "\\":
                i += 1  # the escaped char cannot close the string
            elif c == '"':
                in_str = False
        elif c == '"':
            in_str = True
        elif c == "/" and i + 1 < n and line[i + 1] == "/":
            break  # a comment: the rest of the line is text
        elif c == "{":
            delta += 1
        elif c == "}":
            delta -= 1
        i += 1
    return delta, in_str


def audit(path):
    lines = open(path).read().split("\n")
    bad = []
    for idx, l in enumerate(lines):
        m = re.match(r"(\s*)while (\w+) < ", l)
        if not m:
            continue
        iv = m.group(2)
        depth = 0
        in_str = False
        for j in range(idx, len(lines)):
            d, in_str = scan(lines[j], in_str)
            depth += d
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
    if len(sys.argv) < 2:
        print("Usage: loop_audit.py FILE...   (exit 1 names the offenders)",
              file=sys.stderr)
        sys.exit(2)
    offenders = []
    for path in sys.argv[1:]:
        offenders += audit(path)
    for p, ln, text in offenders:
        print("LOOP AUDIT: %s:%d never advances: %s" % (p, ln, text))
    sys.exit(1 if offenders else 0)


if __name__ == "__main__":
    main()
