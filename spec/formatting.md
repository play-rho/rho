# Formatting (`rho fmt`)

`rho fmt` prints the **canonical form**: one spelling per program,
whatever the source wrote. This document is that form's law —
how a block breaks, how a literal is rewritten, and what shape each
syntactic form takes in output. `syntax.md` fixes the grammar; this
fixes how the grammar is printed.

## 1. Scope — and the two printers

There are two printers and they are the same printer:

- `boot/src/fmt.c` — the seed compiler's
- `libs/compiler/fmt/lib.rho` — the self-hosted mirror

They are not "kept in sync by convention". **Gate leg 2e**
(`tools/gate.sh`) runs the self printer over the whole tree and
byte-compares the two printers, so a rule that lands in one and
not the other fails the gate. Every rule below therefore has
exactly two implementations, and a change to either is a change to
the law.

## 2. Invariants

**2.1 Fixpoint.** `fmt(fmt(x))` is `fmt(x)` byte for byte, and
fmt's output re-parses to the same program. The output is a fixed
point; a formatter with no fixed point has no canonical form. (The
self battery's "fixpoint law over canonical text" and "the verb's
fixpoint and re-parse laws" rows hold this.)

**2.2 Comments survive.** Comments are never tokens (`syntax.md`
§1) — they live in a side table keyed by line, and fmt replays
them verbatim: never dropped, never edited, never re-indented. A
comment moves only when the statement it is attached to moves. (The
"the comment law — leading blocks, trailing claims, the tail" row.)

## 3. Layout law

> **Status.** Normative. Both printers land it in **W.R14**; the
> tree is **not yet conformant** — `rho fmt` still folds a
> statement-position `if` / `while` / `loop` / `for` / `match`
> whose body is one simple statement, when the line fits 60
> columns. The pre-R14 fold is superseded, not extended. Gate leg
> 2e (self fmt over the tree) and leg 4 (fmt fixpoint) are the
> arbiters until the mass re-fmt lands; §7 sizes it.

A brace is not an opportunity to save a line — the reverse holds.

**3.1 Blocks always break.** The `{` that opens a block body and
the `}` that closes it each occupy a line of their own. This holds
for control bodies (`if` / `else` / `else if` / `while` / `loop` /
`for` / `match`), for match-arm bodies, and for bare block
expressions.

**3.2 No width decides a fold.** There is no column budget, and
there is never to be one. A width budget makes a single character
of editing reflow a line, and a reflow hunk reads as a semantic
diff — the diff stops being trustworthy, which costs more than the
line it saved.

**3.3 A block that binds always breaks.** Any block whose body
contains a `let` expands, even with one statement — a control
body, an arm body, or a bare block expression. A binding is a name
the reader must see standing on its own line, and a `let` hidden
inside a one-line body is the one statement whose loss the eye has
to catch.

**3.4 `} else` shares the line.** An `else` (or `else if`) opens
on the line that closes the `}` of the preceding body.

**3.5 Braceless arm bodies stay inline.** `Ok(v) => f(v),` — a
pattern and a bare expression body may share a line. It is the one
arm shape that folds, and it folds because there is no brace to
break after. (A closure literal and a struct or enum literal also
keep their compact form; neither is a block — §5.1.)

**3.6 An empty arm body is `{}`** — never `{  }`.

**3.7 Indentation.** 2 spaces per nesting level. A block's tail
expression sits on its own line and carries no `;`.

## 4. Literal canonicalization

fmt rewrites literals into one spelling. This is not cosmetic
tidiness: the source form is preserved nowhere else, so the law
below is the only record of what a literal's text means.

**4.1 Integers.** Decimal digits, always. `0x1F`, `0b1010` and
`1_000` print as `31`, `10` and `1000` — hex case and `_`
separators are not part of the canonical form (`syntax.md` §2.2).

**4.2 Floats.** 17 significant digits, correctly rounded
(half-even) off the exact binary value, trailing zeros trimmed;
fixed notation while the decimal exponent is in `[-4, 21)`,
scientific otherwise — without `+` and without zero padding.
Integral values keep `.0`. The canonical text is therefore *not*
the shortest round-trip spelling: `1e-5` prints as
`1.0000000000000001e-5`, `2.5e-7` as `2.4999999999999999e-7`,
`1e20` as `100000000000000000000.0`. It is the same text the
runtime prints (the "float literals print the exact runtime text"
row, corpus 013), so a program's output and its source agree digit
for digit.

**4.3 Strings.** A triple-quoted string is verbatim: every byte
between the delimiters rides as written. A single-quoted string is
re-escaped from its **decoded** value — `"` → `\"`, `\` → `\\`,
LF → `\n`, TAB → `\t`, CR → `\r`, NUL → `\x00`; every other ASCII
byte rides verbatim; a **valid** UTF-8 sequence rides as its raw
bytes (so `\u{263A}` prints as `☺` and `\xC3\xA9` as `é`); an
**invalid** byte prints as `\xhh`, lowercase hex (`"\xFF"` prints
`"\xff"`). A source file is itself valid UTF-8 (`syntax.md` §1),
so that last path is reachable only through an escape — which is
exactly why the law has to name it: an earlier printer wrote the
raw byte and emitted a file that would not re-read (defect 85).
The rows "a NUL byte in a string escapes hex" and "valid UTF-8
rides verbatim, invalid bytes escape hex" hold §4.3.

## 5. Shapes

**5.1 Declarations break; literals do not.** A struct or enum
declaration prints one field or variant per line with a trailing
comma; a named-payload variant keeps its braces inline:

```rho
struct P {
  x: i32,
  y: i32,
}

enum Shape {
  Unit,
  Circle(f64),
  Rect { w: u32, h: u32 },
}
```

A struct or enum **literal** prints on one line, fields separated
by `, `, with **no** trailing comma — §3.1 governs blocks, and a
literal is not a block:

```rho
return P { x: a, y: a + 1 };
```

**5.2 A match's arms.** One arm per line (a consequence of §3),
and a trailing comma after the last arm whether or not the source
wrote one — that comma is in force today.

**5.3 Arm bodies take one of three shapes.** A braced block obeys
§3. A bare expression rides after `=>`. A statement-led body
(`return` / `defer` / `break` / `continue` — `syntax.md` §7)
prints **without** its `;`: the arm's comma is the terminator, one
delimiter law (W.R7).

```rho
match o {
  Option.Some(v) => return v,
  Option.None => return 0,
}
```

**5.4 Labels.** `outer: while …`, `outer: loop …` and
`outer: for …` print the label on the control keyword's line.

## 6. Parenthesization

A struct or enum literal inside an operator, or in a condition
slot, is wrapped in parentheses — `if P { … } == …` would re-parse
as a label:

```rho
if (P { x: 1 }) == (P { x: 1 }) {
  return 1;
}
```

## 7. Conformance

§3 is the one part of this document whose printers do not yet agree
with the text. Until W.R14 lands, `rho fmt` output is a fixed point
under the pre-R14 fold and the tree is fmt-clean under *that* law.

A sweep of the tree (reproduced by production-plan §14) counts the
sites that must re-flow under §3: **1,120** single-line control
statements, **143** single-line `match` statements, **2,847**
single-line arm bodies, and **2,469** further single-line brace
groups — of which **65** contain a `let` and break under §3.3
alone. The migration is one mass re-fmt plus the re-pinning of the
formatter's own rows (`boot/src/fmttest.c`,
`libs/compiler/battery_front.rho`, `libs/compiler/battery_selfrun.rho`)
— and new `// spec: formatting §3` anchors, which the §11
conformance map (`tools/conformance.py`) picks up like any other
rule.

The rest of this document — §1, §2, §4, §5's shape choices and §6
— is the law as implemented, pinned by `boot/src/fmttest.c` and the
self battery's fmt rows.
