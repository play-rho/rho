#!/usr/bin/env python3
"""modernize_loops.py — the modernization wave's converter.

Converts the handwritten index walk to its for-in form under the
wave's own guards (the standing rule: a pattern rewrite PROPOSES,
the per-loop audit CONSENTS, tools/loop_audit.py runs before any
battery does — the wave's first batch hung a real battery when a
regex swallowed tail increments).

Two shapes:
  -e  the element walk: 'let mut i: usize = 0; while i <
      v.len() { let x = v.get(i).get(); ...; i = i + 1; }'
      becomes 'for x in v.items() { ... }' — REJECTED when the
      body references i at all (parallel-index walks, jump walks,
      continue+count walks keep their indexes) or mutates v.
  -r  the string range walk: 'while i < len(s) {...; i = i+1;}'
      becomes 'for i in 0..len(s) {...}' — the index stays (the
      body addresses s[i]); REJECTED when the body assigns i.
      CAUTION: any use of i's FINAL value after the loop (== len)
      must be spelled len(...) by hand — the loop variable is
      scoped to the body.

Comment/blank lines between the declaration and the walk ride
through unchanged. Files that need fmt after: run rho fmt.

Usage: modernize_loops.py -e|-r FILE...
"""
import re
import sys

GAP = r"(?P<gap>(?:[ ]*//[^\n]*\n|[ ]*\n)*)"
EL_PAT = re.compile(
    r"(?P<ind>[ ]*)let mut (?P<iv>\w+): usize = 0;\n"
    + GAP
    + r"(?P=ind)while (?P=iv) < (?P<coll>[\w.]+)\.len\(\) \{\n"
    r"(?P=ind)  let (?P<el>\w+) = (?P=coll)\.get\((?P=iv)\)\.get\(\);\n"
    r"(?P<body>(?:.*?\n)*?)(?P=ind)  (?P=iv) = (?P=iv) \+ 1;\n"
    r"(?P=ind)\}"
)
RANGE_PAT = re.compile(
    r"(?P<ind>[ ]*)let mut (?P<iv>\w+): usize = 0;\n"
    + GAP
    + r"(?P=ind)while (?P=iv) < len\((?P<coll>[\w.]+)\) \{\n"
    r"(?P<body>(?:.*?\n)*?)(?P=ind)  (?P=iv) = (?P=iv) \+ 1;\n"
    r"(?P=ind)\}"
)


def convert(path, mode):
    s = open(path).read()
    n = 0

    def el_conv(m):
        nonlocal n
        ind, coll, el, body, iv = (
            m.group("ind"),
            m.group("coll"),
            m.group("el"),
            m.group("body"),
            m.group("iv"),
        )
        if re.search(re.escape(coll) + r"\.(push|set|insert|remove|pop)\(", body):
            return m.group(0)
        if re.search(r"\b" + re.escape(iv) + r"\b", body):
            return m.group(0)
        n += 1
        return (
            m.group("gap")
            + ind
            + "for "
            + el
            + " in "
            + coll
            + ".items() {\n"
            + body
            + ind
            + "}"
        )

    def range_conv(m):
        nonlocal n
        ind, body, iv = m.group("ind"), m.group("body"), m.group("iv")
        if re.search(r"\b" + re.escape(iv) + r"\b", body.replace(
                iv + " = " + iv + " + 1;", "")):
            # an assignment to i inside the body (jump/step walks)
            return m.group(0)
        n += 1
        return (
            m.group("gap")
            + ind
            + "for "
            + iv
            + " in 0..len("
            + m.group("coll")
            + ") {\n"
            + body
            + ind
            + "}"
        )

    if mode == "-e":
        s2 = EL_PAT.sub(el_conv, s)
    else:
        s2 = RANGE_PAT.sub(range_conv, s)
    if s2 != s:
        open(path, "w").write(s2)
    print("%s: converted %d" % (path, n))


def main():
    if len(sys.argv) < 3 or sys.argv[1] not in ("-e", "-r"):
        sys.exit(__doc__)
    for path in sys.argv[2:]:
        convert(path, sys.argv[1])


if __name__ == "__main__":
    main()
