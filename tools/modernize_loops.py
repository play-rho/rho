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
      body addresses s[i]); REJECTED when the body ASSIGNS i (a
      jump/step walk — reads pass, they are the mode's whole
      point) and when i survives the loop (any mention up to the
      next fn boundary — the 2026-11-27 tier-0 flight find: the
      static_fixtures pad-to-width while kept reading si's final
      value, the checker refuses the dangling read but only when
      some battery flies the file, so the converter refuses at
      the source; the docstring's old CAUTION spell-len-by-hand
      note retires with the guard).

Comment/blank lines between the declaration and the walk ride
through unchanged. Files that need fmt after: run rho fmt.

Usage: modernize_loops.py -e|-r FILE...
"""
import re
import sys

GAP = r"(?P<gap>(?:[ ]*//[^\n]*\n|[ ]*\n)*)"
# the tail increment rides in both spellings since the 2026-11-29
# compound-assign sweep moved the tree onto the += forms — the
# long form stays for the unconverted remainder
INC = r"(?:(?P=iv) = (?P=iv) \+ 1;|(?P=iv) \+= 1;)"
EL_PAT = re.compile(
    r"(?P<ind>[ ]*)let mut (?P<iv>\w+): usize = 0;\n"
    + GAP
    + r"(?P=ind)while (?P=iv) < (?P<coll>[\w.]+)\.len\(\) \{\n"
    r"(?P=ind)  let (?P<el>\w+) = (?P=coll)\.get\((?P=iv)\)\.get\(\);\n"
    r"(?P<body>(?:.*?\n)*?)(?P=ind)  " + INC + r"\n"
    r"(?P=ind)\}"
)
RANGE_PAT = re.compile(
    r"(?P<ind>[ ]*)let mut (?P<iv>\w+): usize = 0;\n"
    + GAP
    + r"(?P=ind)while (?P=iv) < len\((?P<coll>[\w.]+)\) \{\n"
    r"(?P<body>(?:.*?\n)*?)(?P=ind)  " + INC + r"\n"
    r"(?P=ind)\}"
)


def convert(path, mode):
    s = open(path).read()
    n = 0

    def binder_survives(m, iv):
        # THE SURVIVOR GUARD (the 2026-11-27 tier-0 flight find,
        # static_fixtures.rho:421): any use of the index AFTER the
        # loop — the pad-to-width while that kept reading si's final
        # value — breaks under the for-in form, whose binder is
        # scoped to the body (the checker refuses the dangling read,
        # but only when some battery flies the file; the wave's
        # evidence ran the suite and the graph check, neither of
        # which imports a battery fixture). The converter now refuses
        # the class at the source: scan to the next fn boundary, a
        # binder mention outside a comment keeps the hand form.
        tail = s[m.end():]
        stop = re.search(r"^(pub )?fn ", tail, re.M)
        if stop:
            tail = tail[: stop.start()]
        body_lines = [
            ln for ln in tail.split("\n") if not ln.strip().startswith("//")
        ]
        return re.search(r"\b" + re.escape(iv) + r"\b", "\n".join(body_lines))

    def el_conv(m):
        nonlocal n
        ind, coll, el, body, iv = (
            m.group("ind"),
            m.group("coll"),
            m.group("el"),
            m.group("body"),
            m.group("iv"),
        )
        # any mutation of the collection must reject: the while form
        # re-reads .len() (and .get()) live each iteration, the for-in
        # form walks the snapshot items() returned — push/pop/set/
        # insert/remove/clear/retain/append diverge (reserve is
        # capacity-only but rides the conservative list). The old
        # five-name list let clear/retain/append/reserve through.
        if re.search(
            re.escape(coll)
            + r"\.(push|pop|set|insert|remove|clear|retain|append|reserve)\(",
            body,
        ):
            return m.group(0)
        if re.search(r"\b" + re.escape(iv) + r"\b", body):
            return m.group(0)
        if binder_survives(m, iv):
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
        # reject only an ASSIGNMENT to the index (jump/step walks);
        # reads pass — the body addressing coll[i] is the mode's
        # whole point. The loop's own tail increment never rides in
        # body (the lazy capture stops before it), so any match here
        # is a real jump. The old guard stripped the exact tail
        # string and then searched for ANY iv reference: it rejected
        # every real range walk (the read it meant to allow) and,
        # on a pure double-increment body, the strip erased the
        # mid-body copy too — converting a step-2 walk to step-1
        # with the reassignment left inside the for body.
        if re.search(re.escape(iv) + r" (= [^=]|\+=)", body):
            return m.group(0)
        if binder_survives(m, iv):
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
