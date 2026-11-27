# Formatting (`rho fmt`)

`rho fmt` prints the **canonical rendering of the authored program**:
one layout for each construct, with the surface distinctions in §8
preserved. This document defines how a block breaks, how a literal
is rewritten, and what shape each syntactic form takes in output.
`syntax.md` fixes the grammar; this fixes how the grammar is printed.

## 1. Scope — and the two printers

There are two printers and they must implement one canonical form:

- `boot/src/fmt.c` — the seed compiler's
- `libs/compiler/fmt/lib.rho` — the self-hosted mirror

They are not kept in sync by convention, but the current gate does
not compare them directly either: **gate leg 2e** (`tools/gate.sh`)
runs the self printer over the whole tree twice and checks the
fixpoint and re-parse, while **leg 4's tier B** byte-compares
`boot`'s output to the file for the compiler class only. The
divergence this indirect coverage permits (an impl's `where`
clause, a `..=` on a `for` head) is recorded in `TODO.md` W.R19,
which adds the missing comparison.

Every rule below has two implementations, and a change to either
is a change to the law. Until the direct comparison lands, a rule
that reaches only one printer can diverge without a dedicated
cross-printer failure.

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

> **Status.** Normative, **landed (W.R14, closed by W.R15)** on
> both printers; the tree is conformant with no carve-out — the
> closure literal's inline survival was the last one, retired by
> W.R15 (§7.1). The pre-R14 60-column fold is withdrawn, not
> extended. Gate leg 2e (self fmt over the tree) and leg 4 (fmt
> fixpoint) are the arbiters; §7 records the migrations.

A brace is not an opportunity to save a line — the reverse holds.

**3.1 Blocks always break.** The `{` that opens a block body and
the `}` that closes it each occupy a line of their own. This holds
for control bodies (`if` / `else` / `else if` / `while` / `loop` /
`for` / `match`), for match-arm bodies, for bare block
expressions, and for closure bodies — a closure body **is** a
block (`syntax.md` §6.4), and the body prints at the carrying
statement's depth (W.R15; no exception survives).

**3.2 No width decides a fold.** There is no column budget, and
there is never to be one. A width budget makes a single character
of editing reflow a line, and a reflow hunk reads as a semantic
diff — the diff stops being trustworthy, which costs more than the
line it saved.

**3.3 A block that binds always breaks.** Any block whose body
contains a `let` expands, even with one statement — a control
body, an arm body, a bare block expression, or a closure body. A
binding is a name the reader must see standing on its own line,
and a `let` hidden inside a one-line body is the one statement
whose loss the eye has to catch.

**3.4 `} else` shares the line.** An `else` (or `else if`) opens
on the line that closes the `}` of the preceding body.

**3.5 Braceless arm bodies stay inline.** `Ok(v) => f(v),` — a
pattern and a bare expression body may share a line. It is the one
arm shape that folds, and it folds because there is no brace to
break after. An aggregate literal (struct or enum) also keeps its
compact form — §3.1 governs blocks, and a literal is not one.
Since W.R15 closed the closure carve-out, literals are the only
compact forms left, and every one of them is a literal.

**3.6 An empty arm body is `{}`** — never `{  }`.

**3.7 Indentation.** 2 spaces per nesting level. A block's tail
expression sits on its own line and carries no `;`.

## 4. Literal canonicalization

fmt canonicalizes a literal only where its spelling carries
NOTHING, and preserves every distinction that does carry something.
The distinction is the whole law: gratuitous variation in a literal's
text is noise (two spellings of one meaning is a fact about the
program that means nothing), while a base, a digit grouping, or a type
is something the author said. This is not cosmetic tidiness — the
source form is preserved nowhere else, so the law below is the only
record of what a literal's text means. Floats (§4.2) and strings
(§4.3) leave nothing meaningful after canonicalization, so they DO
collapse to one spelling; integers (§4.1) keep two meaningful
dimensions and do not.

**4.1 Integers.** Three dimensions ride verbatim, three are
canonicalized. RIDES: the **base** (`0x1F` prints `0x1F`, not `31` —
in a systems language the base is how the author said "this is a bit
pattern / a mask / an address", and `flags & 0x0F` must not become
`flags & 15` in review); the **`_` digit groupings** (`1_000_000`
prints `1_000_000` — grouping is the author's own reading aid); and
the **width suffix**, which is the literal's *type*, not its spelling
(`syntax.md` §2.2), so `0xFFu8` prints `0xFFu8` and never `255`.
CANONICALIZED: the prefix is lowercase (`0X`, `0B` → `0x`, `0b`) and
hex digits are uppercase (`0xdeadbeef` → `0xDEADBEEF`) — neither
distinction means anything, so both are pure variation and one
spelling each is the whole law. No suffix is ever unified into
another, and none can be: each of the nine width names is exactly one
type, with no alias to normalize toward. The near-miss is the warning
— `255u32` and `255usize` are the SAME WIDTH on wasm32 and DIFFERENT
types, so a printer that "tidied" one into the other would silently
retype the program. (Settled 2026-10-10; the earlier reading of this
row collapsed the base and the separators to decimal, on the section's
own round-trip-to-runtime argument — which carries for floats, where
many spellings share one value, and does NOT reach a base or a
grouping. `TODO.md` W.FMT-BASE carries the reasoning.)

**4.2 Floats — the spelling rides verbatim** (W.0.2.4b, settled
2026-10-11). A float literal prints as its own source slice:
digits, `_` groupings, exponent letter (`e`/`E`), exponent sign —
all preserved. `1.5e3` prints `1.5e3`, `1.5E-3` prints `1.5E-3`,
`0.1` prints `0.1`. The earlier law re-rendered the literal by
VALUE in the 17-digit canonical text — the same text the runtime
prints — which deleted the author's spelling exactly where many
spellings share one value; §4.1's own reasoning (the base, the
grouping, the suffix ride because they are how the author said
it) reaches the exponent form for the same cause. The canonical
17-digit text (§5's runtime law: half-even off the exact binary
value, fixed notation for decimal exponents in `[-4, 21)`,
scientific otherwise, integral values keep `.0`) remains exactly
what `print` and the fold produce — a program's OUTPUT is
unchanged; only the source's own rendering stops re-canonicalizing.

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

**5.1b Tuples (W.0.2.3b).** A tuple literal prints on one line,
elements separated by `, `, no trailing comma — except the 1-tuple,
which **keeps** its trailing comma (it is the 1-tuple's only
distinguishing syntax; dropping it changes the program back to a
parenthesized expression): `(a, b + 1)` and `(a,)`. The same law
holds in patterns (`(k, _)`, `(a,)`) and — for the type printers —
in types (`(i32, i64)`, `(i32,)`): one form everywhere, both
printers byte-identical (the gate's parity legs hold it).

**5.1c Arrays (W.0.2.3c).** An array literal prints on one line
under the slice-literal law — elements separated by `, `, no
trailing comma: `[a, b, c]`; the repeat form keeps its semicolon
shape `[v; N]` (the semicolon is the form's only distinguishing
syntax). Types print `[T; N]` with `; ` between the element type
and the arity. One form everywhere, both printers byte-identical
(the gate's parity legs hold it).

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

**5.4 Labels.** `'outer: while …`, `'outer: loop …`, and
`'outer: for …` print the sigil label on the control keyword's
line. `break 'outer value` and `continue 'outer` preserve the same
spelling in statement and arm positions.

## 6. Parenthesization

A struct or enum literal inside an operator, or in a condition
slot, is wrapped in parentheses — otherwise its braces would be
read as the condition's block:

```rho
if (P { x: 1 }) == (P { x: 1 }) {
  return 1;
}
```

## 7. Conformance

### 7.1 The closure carve-out (W.R15 — closed 2026-10-06)

The closure literal was the one construct §3 did not govern, and
it was where the R14 printers came out inconsistent. Three shapes
existed for one construct:

1. **compact** — `fn() -> T { return tag + tag + tag; }`, 29 sites;
2. **half-inline** — new under R14: the header opens `{` on the
   `let` line, a control-flow **expression** inside breaks per
   §3.1, and the tail lands back on one line
   (`tests/ir/closures.rho:37`);
3. **broken, mis-indented** — the broken path prints at a fixed
   depth 1 and emits the closing brace with no indent, so the body
   lands at its statement's column and `};` at column 0, and the
   deeper the closure sits the worse it gets
   (`tests/ir/closures.rho:61`).

§3.3 did not hold in shape 1 either: a closure body could still
hide a `let` (`tests/ir/closures.rho:73`).

Why the gate held green through all three: both printers carry the
same fixed depth, so leg 2e's byte-compare **agrees**; indentation
is not semantic, so leg 4's fixpoint holds; `braces_always_break`
never exercised a closure; and the battery golden was captured from
stdout, so it **pinned** the mis-indent. On a layout law an
output-derived golden cannot catch a systematic layout error by
construction — recorded here so W.R15 wrote its closure goldens
from the law instead.

W.R15 retired the carve-out by **deleting** the inline branch:
`block_inline_ok` / `ctrl_inline_ok` / `f_block_inline` lost their
last caller, closure bodies then broke like every other block,
§3.1 has no exception left, §3.5's paragraph above became true as
written, and shapes 2 and 3 disappeared with the branch. The
goldens were hand-written first and watched red on both printers
(`boot/src/fmttest.c` `closure_bodies_break`, at depth 1 AND
depth 2 — the depth-2 row was the mis-indent proof; the self
battery's canonical-shape, statement-shape, and verb-fixpoint rows
re-pinned from the law, with the negative assertions: no one-line
closure body, no binding inline, no column-0 closing). Scale: 31
closure literals across 7 tracked files re-flowed, net ≈ +90
lines; both canaries stayed byte-identical (a printer change
touches no codegen — the re-fmt'd canary source still builds to
the pinned bytes).

### 7.2 What landed in W.R14

§3 landed in W.R14: both printers break every control body, arm
body, and bare block expression; no width is consulted anywhere.
The migration re-flowed the counted sites — **1,120** single-line
control statements, **143** single-line `match` statements,
**2,847** single-line arm bodies, and the **65** `let`-bearing
brace groups among the further **2,469** — and re-pinned the
formatter's own rows (`boot/src/fmttest.c` — the W.R2 fold row
became `braces_always_break`,
`libs/compiler/battery_selfrun.rho`'s canonical-shape and
if-expression rows). New `// spec: formatting §3` anchors ride the
existing conformance map rows.

Landing §3 exposed a latent fixpoint break that predated R14 (a
comment stamped on the last line of a multi-line source statement
trailed the joined one-line output, then moved on the re-parse —
`libs/compiler/battery_native.rho` had never been fmt-clean since
it landed, outside gate leg 4's file set). The statement-position
trailing drain is gone: such a comment now leads the **next**
statement, which is stable and matches the canonical law the
comment battery already pinned (a statement's comment leads, a
field's comment may trail).

The rest of this document — §1, §2, §4, §5's shape choices and §6
— is the law as implemented, pinned by `boot/src/fmttest.c` and the
self battery's fmt rows.

## 8. Surface forms — the printer prints what the author wrote

**Status**: lawed 2026-11-24. Landed 2026-11-27 (W.R19 B1, session
199): the three statement forms (`if let`, `while let`, `let else`)
print authored in both printers — the desugared match/loop stays
the checker's and emitter's input only, and both printers hold the
fixpoint over the authored text (direct goldens in `fmttest.c` and
`battery_selfrun_floor.rho`, the marker-bearing fixture in
`tests/lang/let_sugar_test.rho`). The same landing healed the
let-head grammar's own gap: a qualified variant head
(`let Option.Some(v) = … else`) parses — the match arms' grammar
always accepted it and the let-head refused it, so the authored
form could not even be written. The closed match-range row landed in the
same session (a later cut): `lo..=hi =>` prints authored from the
arm's own range seats — the `__rng<N>` binder and the desugar's
guard are machinery, a pure range arm prints no `if`, and an
authored `if` rides beside the range. The `T?` row landed with
B2's postfix arc (the minted Option app and the `'(' type ')'`
primary carry the sugar seats; the printers render the authored
forms; the retired prefix refuses by name).

A form that the parser desugars is still a form the author chose,
and the canonical text preserves it:

| authored | canonical output | never printed as |
| --- | --- | --- |
| `T?` | `T?` | `Option[T]` |
| `Option[T]` | `Option[T]` | `T?` |
| `if let P = e { … } else { … }` | the same | `match e { … }` |
| `while let P = e { … }` | the same | `loop { match … }` |
| `let P = e else { … };` | the same | `match e { … }` |
| `a..=b` (slice, `for` head) | `a..=b` | `a..b + 1usize` |
| `lo..=hi =>` (match arm) | `lo..=hi =>` | `__rng<N> if lo <= N && N <= hi` |

The whole desugared form remains the *checker's* and *emitter's*
input; only the AST's surface seat is new. Two consequences follow
and are law:

- **No synthetic name reaches the text.** `__rng<N>` is parse-time
  machinery; canonical output never contains an identifier the
  source did not.
- **A form's presence is stable under unrelated edits.** Canonical
  text does not move when code elsewhere in the file changes
  length, which is what a span-derived name would do.

What the printer may still normalize is the *layout* of a form
(§3) and the *spelling* of a literal (§4) — never its identity.

## 9. The two-consumer law

A language change is `landed` only when all three requirements
exist:

1. both compilers implement the semantics and, for every surface
   form, both printers preserve and re-parse it;
2. a behavior-preservation assertion — `run(f)` and `run(fmt(f))`
   agree on stdout and exit code;
3. a gate row that fails when the applicable semantic or printer
   half is missing.

A change short of that is recorded as `lands (printers pending)`
with its row id, never as `lands whole`.
