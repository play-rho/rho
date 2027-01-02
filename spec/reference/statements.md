# Statements, expressions and patterns

The executable surface: declarations and their definite-assignment law, the
`for` family and loop labels, destructuring, `loop`, the operators and their
precedence, casts, `match` and the pattern grammar, `if let`/`while let`,
closures and function values, and the string and printing laws. Every `###`
heading here is covered by one runnable index program under `tests/syntax/`
(compiled, run and leak-checked by `tools/syntax-index.test.mjs`). The
section's rules name their diagnostic families inline — E0215 (deferred
init), E0216 (match and patterns), E0225 (calls), E0230 (closures and
captures), E0005 (string escapes), E0100/E0208 (format specs); the registry
— one row per code, the single source of truth — is
`spec/internals/diagnostics.md`.

- Declarations: `let`, `let mut`, and assignment with `=`, `+=`, `-=`, `*=`, `/=`, `%=`,
  `&=`, `|=`, `^=`, `<<=` and `>>=`. In statement position the postfix grammar stops at
  a block-like statement: after an `if`, a `match`, a block or a closure statement, a
  leading `(` or `[` begins a fresh statement — never a call or index glued onto the
  statement's value (a call or index that means the block's value is spelled through a
  binding); in expression position nothing changes (`let v = (if c { a } else { b })[0];`
  still indexes the if's value).
- Deferred initialization: `let x: T;` declares a binding without a value — the type
  annotation is required (there is nothing to infer from), and only a simple named
  binding defers (a destructuring pattern is rejected with the one-binding rule named).
  The first plain assignment `x = v;` initializes it: exactly one on a non-`mut`
  binding (a second is the ordinary immutable-assignment error), any number on a
  `let mut` one. Every read before that assignment is a compile error on ALL paths —
  the standard conservative definite-assignment rules: an assignment in one `if` branch
  leaves the binding unassigned at the join unless BOTH branches assign it (a branch
  that always returns, breaks or continues contributes nothing to the join), an
  assignment inside a `while`, `loop` or `for` body is never
  definite at the loop's exit, and a compound assignment (`x += 1`) is a read, not an
  initialization. Capturing the binding in a closure before its assignment is the same
  use error. A null slot therefore never flows into a reference-counted path; the
  scope-exit release handles the never-assigned case soundly (an unassigned slot holds
  null, and dropping null is a no-op).
- Redeclaring a name in the same scope shadows the earlier binding from that point on,
  and the new binding's initializer is still evaluated in the old scope: `let x = 1;
  let x = x + 1;` binds `2`, and a closure written in the initializer captures the
  shadowed binding.
- Control flow: `if`, `else if`, `else`; `if let` and `while let` over patterns
  (below); `let ... else`, the early-exit binding (below); `while`, `loop` (below),
  `break`, `continue`; `return`; and `for` — with
  optional loop labels naming a `while`, a `while let`, a `loop` or a `for` so
  `break` and `continue` can target an outer loop (below):
  - `for x in a..b` iterates the exclusive range, `for x in a..=b` the inclusive one.
    Range bounds here are integer-typed (`i32`, `i64`, `byte`) — the `char`
    ranges of §match exist only in patterns. Both bounds are evaluated exactly once
    before the loop runs, and an inclusive range
    is exact at the top of `i64` — `for i in 9_223_372_036_854_775_805i64..=9_223_372_036_854_775_807i64`
    runs three times instead of wrapping forever.
  - `for x in array` iterates an `Array[T]`.
  - `for x in set` iterates a `Set[T]` live: the loop walks the table's own slots —
    no snapshot array — and binds each live element once. The table may not be
    mutated while a loop iterates it: every `add` of a new element and every removal
    of a present one bumps the table's modification counter, and the loop's
    per-iteration check traps with the kind-11 record ("map changed during
    iteration", the fail-fast rule Java's iterators follow) naming the loop, not
    guessing at a half-updated table. A no-op `add` (the element is already held),
    a removal of an absent element and every read change nothing and never trip
    the walk; the visit order is the hash table's slot order and therefore
    unspecified.
  - `for c in string` iterates the string's Unicode scalar values, decoded IN PLACE:
    one cursor rides the byte offsets and each iteration decodes one scalar under the
    same law `chars()` applies — a byte that cannot join a well-formed UTF-8 sequence
    yields one U+FFFD and consumes exactly one byte. Nothing is materialized: a
    string loop allocates nothing, however long the string.
  - `for b in bytes` iterates `Bytes`, yielding a `byte` per element. The element count
    is read once at loop entry, like for arrays; the loop variable is a fresh `byte`.
  - `for (k, v) in map` iterates a `Map[K, V]` live: the loop walks the table's own
    slots and binds `k` and `v` straight from the entry — no snapshot array, no fresh
    pair objects, so the flat form allocates nothing. The modification rule above
    applies: any `set` (an overwrite included), an `add` of a new element or a
    removal of a present key on the same table trips the loop's check and traps
    (kind 11); `keys()`/`values()` remain snapshots, so a loop over them can mutate
    the map like any array loop. The visit order is the hash table's slot order and
    therefore unspecified — the same order `keys()` and `values()` have.
    Without destructuring, `for kv in map` binds the whole pair — a heap tuple, so
    each iteration allocates exactly the one pair the binding owns — and `kv.0` /
    `kv.1` read the key and value. The pattern may nest and use `_`:
    `for (k, (a, _)) in m` (the nested form binds the pair per iteration too).
  - `for i, v in items` binds the element's position alongside the element: `i` is a
    fresh immutable `i32`, counting iterations from 0 — the yielded-element ordinal for
    a `Map` or a `Set` (slot indexes skip dead slots; positions do not), character
    positions for a `string`, byte positions
    for `Bytes` (a `continue` moves to the next position with the index). The index form
    works over collection iterables only; on a range it is
    an error, because the range's counter already is the loop variable. The index and
    the element may be `_`, and the index composes with pair destructuring:
    `for i, (k, v) in m`, or `for _, (k, v) in m` when only the pair is wanted.
  - `for a, b in xs, ys` is the zip form: two sequences iterated position-wise, to
    the shorter side. The comma after the first sequence is what separates it from
    the index form above — with two sequences the header's two names are the two
    element bindings, one per sequence (no index is bound). Both collection
    expressions evaluate once, in order, at loop entry, and each side keeps its own
    single-sequence law: an `Array` or `Bytes` side reads its entry length, a `Map`
    or `Set` side walks the live table with the fail-fast modification rule above
    (a dead slot skips that side alone, so the pair the body sees is always both
    sides' next yielded element), a string side decodes in place. Ranges and fixed
    arrays do not zip — a range's counter is its own loop variable and a fixed
    array's `for` unrolls element-wise — and a third sequence is refused: walk it
    in a nested loop or through std/iter. The one `mut`
    (`for mut a, b in xs, ys`) relaxes both element bindings.
  - For over an iterator: `for v in it` accepts any value whose type implements the
    iterator trait — std/iter's `Iterator`, one associated `type Item` and one
    requirement `fn next(mut self) -> Option[Item]`, the member set a type adopting
    the trait declares in its impl — and pulls one value at a time: the loop lowers
    to the `while let` form, the loop's scope owning the iterator as a `mut` binding
    (every call advances it — a reference-struct iterator writes its cursor through
    the reference, a value-struct iterator's `mut self` writes the loop's binding
    back), the first pull running before the condition so the loop tests the answer's
    tag, and one pull per path back to the loop head — a `continue` pulls the next
    value exactly like a natural fall-through, so the iterator advances once per
    iteration whichever way the body flows. The yielded value is bound fresh per
    iteration (the loop variable owns the round's value alone), `for mut` relaxes the
    element binding as on every form, and `break`, `continue` and loop labels keep
    their law. An iterator yielding a value type and one yielding a reference type
    (a string, a struct) both drive; an iterator yielding a view is refused by the
    ordinary slice and scope laws, never relaxed for `for` — the trait's own
    requirement signatures refuse slice returns at the impl (the E0222 family), and
    a view rooted inside the iterator's fields refuses at the return site that would
    let it outlive its owner. A generic body bounded by `T: Iterator` drives any
    implementing type through the bound, the loop variable reading the bound's
    `Item` projection per instantiation. The builtin sequences keep their
    specialized lowering — no builtin type implements the iterator trait — and the
    zip form is not extended to iterators: a zip side whose type implements the
    trait refuses with the zip voice (an iterator pulls values with no index), and
    the index bind (`for i, v in it`) refuses the same way the streaming dynamic
    does — an iterator binds the element alone (E0216). A value iterator's struct
    literal cannot sit in the iterable position (the parser reads the `{` as the
    loop body's own): bind it (`let c = Counter { n: 0 }; for v in c`) or build it
    in a call. The trait carries an associated member, so it has no `dyn` form —
    dispatch stays compile-time. A type adopting the trait declares `next` in the
    impl beside any inherent method of the same name: the inherent method neither
    satisfies the trait nor collides with it, and the trait impl's member is the one
    the trait reads — `for` and a written call through the bound dispatch it, and
    the name `next` on the type resolves to it.
  - *Decision record — the iterator-yields-view refusal stands (assessed, not
    landed).* The adoption re-audit named the shape the row iter wants — `type
    Item = Slice[i32]` with `next` answering `Option[Slice[i32]]`, so `for row
    in m.rows()` binds a view per iteration — and the refusal stands (E0222,
    the enum-payload carrier at `next`'s signature; a slice-typed `next`
    return refuses at the trait-method carrier beside it). The assessment:
    the view's borrow discipline is scope-based over root-owner BINDINGS — at
    every view creation the checker derives the owner binding (or parameter)
    whose scope protects the view and freezes it against mutation and move —
    and `Option[Slice[i32]]` is an ordinary value, so once `next`'s signature
    answered it the value could be bound, returned, stored or handed on with
    no owner binding in sight: nothing owns the backing storage, and what
    escapes is unanswerable. Containing the value inside the loop (the loop's
    own iterator binding does outlive every iteration) needs new machinery —
    a scoped-result law tying a heap-carried view to the receiver's binding
    scope, with the manual `next()` call answered (its result escapes the
    loop's discipline the moment the signature is legal) — not a special case
    the checker can derive today. The owning window iterator (the Item a
    fresh `Array[T]` per pull) is sound but is the owning snapshot, not the
    row view: one allocation and copy per row, the exact cost the audited
    ceremony (root-slice + re-slice over the caller's own storage) exists to
    avoid — a different surface, not this refusal's cure. The record that
    moves the law must answer both questions the audit names: who owns the
    backing storage across the yield, and what escapes into ordinary
    (non-`for`) code.
  - The loop variable is a fresh immutable binding per iteration. The
    header may relax it: `for mut x in xs` (and `for mut (k, v) in m`)
    declares the element bindings mutable, so the body may write through
    them under the one mutability law
(the types section) — `for mut r in rows {
    r.set(0, v); }`. The optional index binding (`for i, v in items`)
    stays an immutable counter either way.
- Loop labels: a plain identifier and a colon before `while`, `loop` or `for`
  (`outer: while ...`, `outer: loop { ... }`, `outer: for x in ...`) names the loop,
  and `break outer;` / `continue outer;` then target it instead of the innermost one —
  `continue` restarts the labeled loop, `break` leaves it, both from any depth of loops
  nested inside. Labels have no sigil (no lifetime quotes); an identifier before `:`
  not followed by `while`, `loop` or `for` is a syntax error naming the rule; a label must
  resolve to a loop currently enclosing the `break`/`continue` (the diagnostic shows
  the `label: while ...` spelling); and a label must be unique among the loops
  enclosing it — two sibling loops may share a name, a same-named loop nested inside
  another is rejected. Labels never reach across a closure boundary: a closure body
  starts with an empty label stack. A lone identifier between `break` and the
  semicolon is a label when an enclosing loop carries it (`break outer;`), and
  otherwise the value the break hands out (`break found;`) — a labeled break never
  carries a value.
- Destructuring: `let (a, b) = t;` binds the elements of a tuple value positionally.
  Patterns nest (`let (a, (b, c)) = t;`), every element is a name or `_`, the arity must
  match the tuple's exactly, and the initializer is evaluated once before any name is
  bound. An optional annotation types the whole tuple (`let (a, b): (i64, f64) = (1, 2);`)
  and its element types guide literal inference. The bindings' mutability is the
  statement's own: plain `let` binds immutable names, and `let mut (a, b) = ...` binds
  writable ones — the tuple itself stays an immutable value, so writing an element is a
  rebinding of that name (the same law `let mut x` carries), and `a += 1` works the same
  way. A mutable destructured binding is local-only: a closure capture of one refuses
  (no single cell can carry the mutation — bind the value to a plain `let mut` first).
- Deferred actions: `defer f(x);` and `defer target = value;` (below) register an
  action the enclosing block replays at every exit, last-registered first — cleanup
  scoped to the block, not the type (a type-scoped cleanup is `impl Drop`, the drop
  hook over in §modules).
- Expressions: calls, field access, method calls, `if` and block expressions, and `match`.

### `loop`

`loop { BODY }` is the loop with no condition, and — unlike `while` — an expression
like `if` and `match`: it reads in initializer, argument and tail positions, and
statement position is the ordinary expression statement (the value is discarded). It
runs `BODY` from one pass to the next, and the only ways out are `break`, `return`, a
trap — or nothing, which is the point. It takes a label exactly like `while` and
`for` (`outer: loop { ... }`), and `break`/`continue` resolve through the same label
machinery. A labeled break never carries a value: `break outer;` exits contributing
unit, so a value hands out of the innermost `loop` only.

The **break value** is the loop expression's own law: every `break EXPR;` targeting
the loop hands `EXPR` out, every bare `break;` contributes unit, and all exits must
agree — the loop's value is the join of its break exits, unified against the first
contribution (two different exit types are one error naming the law).
`let found = loop { ... break x; ... };` is the shape. A break with a value inside a
`while` or a `for` is refused — only a `loop` hands a value out.

When no break targets the loop, its value is never observed: the expression answers
the expected type (unit where there is none), the same never-observed law the other
diverging forms use. This is also what makes **divergence typing** exact: the
checker PROVES a loop diverges when no `break` targets it — every `break` in the
body belongs to an inner loop — and treats it like a `return` for everything
downstream: the statements after it in the same block are unreachable, and a
function or closure whose body ends in such a loop owes no tail return, exactly as
if it ended in a `return`. No `never` type is materialized; the enclosing block
types as its expected type through the same rule the other diverging forms use.
Closures are excluded from the scan, because a closure's `break` targets the
closure's own loops, never an enclosing one.

The lowering is the ordinary `while` shape with a constant-true condition — the
break value rides a loop-result local (the break site stores, the loop's join reads
after the `while`), so no new IR, runtime function or RC shape exists — and the
formatter prints `loop`, its label and its break values back.

### Deferred actions: `defer`

`defer <statement>;` registers a **deferred action** for the enclosing block. The
checker admits two statement forms — a call (`defer log.close();`, `defer
buffer.flush();`) and an assignment (`defer count = saved;`, `defer cell.value =
0;`, any target shape and any assignment operator). Every other spelling refuses:
a `let`, a loop, a `return`, `break` or `continue`, and a bare non-call expression
have either no action the exits could replay or an action the language already
scopes another way.

The **arguments evaluate at the `defer`** (Go's law): the action's operands — a
call's receiver and arguments, an assignment's value and its target's base object
and index — compute when the `defer` statement runs, and every exit replays the
action over exactly those captured values. A later reassignment of a captured
binding changes the binding, never the captured value; the binding itself stays
fully usable after the `defer` (reads retain, nothing moves — `defer close(f);`
can sit before further uses of `f`). A value struct's member place is the frame's
own scalars, so a deferred write through one resolves the place at the exit and
writes the binding — the captured-copy law is the heap's, where the reference is
the value.

The actions **run last-registered first** on EVERY exit of the block, riding the
same exit walks the frame's release walk (and so `impl Drop`) uses:

- the block's natural end;
- every `break` and `continue` the block surrounds — a loop body's `defer`
  registers per iteration, so each `continue` and each `break` ends the current
  iteration and replays exactly that iteration's captures;
- every `return` — the return value computes first, then the actions of every
  block the return leaves run, innermost block's actions first, each block
  last-registered first, and only then does the frame return;
- a `?` that leaves the function — the error value builds first, the same walk
  runs, then the frame returns the `Err`.

A registration covers only the exits that follow it: a `break` written before a
second `defer` does not run that second action. A `break` or a labeled jump out of
nested loops replays every left block's actions, innermost first. A **trap runs no
deferred actions**: under the default panic mode a trap stops the call with no
cleanup walk at all — the same law `impl Drop` already states — and the leak
report still counts what the interrupted frame held. Closures carry their own
blocks: a `defer` inside a closure body scopes to that body alone.

Three refusals keep the captured state honest. A unit-typed operand is refused —
a unit has nothing the frame can hold, so the exits would re-run the operand's
computation instead of replaying a capture (hoist the call into a `let` first).
A call whose trailing parameters come from defaults is refused — the defaults
would evaluate at the exits, not at the `defer`; write them out. And a later
binding in the same block may not shadow the name a deferred statement
resolves when it fires — the variable target of a deferred assignment (the
write lands at the exits, where the shadow would swallow it) or the plain
name a deferred call calls through (the exits would hand it a different
function than the one the `defer` checked).

The formatter prints `defer` and its statement back exactly as the grammar
carries them.

### Operators and precedence

Loosest binds lowest; each row binds tighter than the one above it:

| Level | Operators |
| --- | --- |
| 0 | `..`, `..=` (the range seam — see Ranges) |
| 1 | `\|\|` |
| 2 | `&&` |
| 3 | `==`, `!=` |
| 4 | `<`, `<=`, `>`, `>=` |
| 5 | `\|` |
| 6 | `^` |
| 7 | `&` |
| 8 | `<<`, `>>` |
| 9 | `+`, `-` |
| 10 | `*`, `/`, `%` |

Prefix `!` and unary `-` sit above all of them. The range seam (level 0) is the one
operator looser than `||`: assignment is looser still, so `r = 0..3` assigns the range
value. The seam's own laws are the Ranges section's.

Prefix `!` and unary `-` sit above all of them. Postfix chains — calls, field access,
method calls, indexing and slicing — bind tighter than every operator and prefix form,
and so do the postfix casts `expr as Type` and `expr as? Type`, including over unary
minus: `-1e21 as i32` is `-(1e21 as i32)`, not `(-1e21) as i32`; `y / a.m(x)` is
`y / (a.m(x))`, and a method call on a computed receiver takes parentheses — `(y / a).m(x)`
(the table never re-groups a postfix chain). `&&` and `||` short-circuit. Integer division and
remainder truncate toward zero (`-7 / 2` is `-3`, `-7 % 2` is `-1`); a division or modulo
by zero traps at run time.

- `==` and `!=` compare two values of the same comparable type: the numeric types
  (one width after the widening — a `byte` count meets an `i32` index as `i32`),
  `byte`, `char`, `bool` and `string`; a user struct or enum — every composite
  whose members themselves carry the law does, through the structural impl the
  compiler synthesizes on demand exactly as it synthesizes a Show printer
  (`Option` and `Result` included, the inline and value layouts with them; a
  member with no `Eq` — a map, a set, a function value, `Weak`, `V128`, `unit` —
  refuses the owner's `==` naming the member, and a user `impl Eq` written
  anywhere in the module replaces the walk outright, the generics
  section's operator traits); tuples whose every element type supports it — element-wise,
  recursing through nested tuples, with string elements compared by content, and
  an element carrying an `Eq` impl (user or synthesized) dispatching to it; and
  the builtin structural collections under the same element law — `Array[T]`,
  `[T; N]`, `Bytes` and `Slice[T]` (below). `unit`, function values and the remaining
  aggregates (maps and sets) cannot be compared.
  Array equality is element-wise after a length gate (unequal lengths answer false
  without touching an element), recursing through nested arrays and tuples;
  `[T; N]` compares member-wise (no loop: the length is part of the type); `Bytes`
  compares bytewise; a `Slice[T]` compares the two windows under the types
  section's slice law (a length gate, then the element walk through each view's own
  bounds check). An element type that itself supports no form of `==` refuses at
  compile time with the tuple wording's own message; a struct/enum element inside
  an `Array[T]` still refuses even when the element carries an `impl Eq` — the
  collection walk compares elements inline, and user-impl dispatch is not wired
  into it (the tuple law's boundary, mirrored for the collections).
- `<` and friends need two numeric values of one width (the widening above makes
  `byte < i32` and `i32 < i64` well-formed), two `char`s, two `Bytes`
  buffers, or two values of a user struct/enum (or a tuple) whose members
  themselves can order — through an `impl Cmp` or the synthesized structural
  walk, lexicographic in declaration order, enums by tag then payload; the
  user-type operator compares the impl method's i32 result against zero, and a
  member that cannot order (`Array[T]`, a string — strings order with
  `text.compare`, a `bool`) refuses the owner's `<` naming the member. A type
  may carry `Eq` without `Cmp` (a struct with an array field compares and does
  not order); never the reverse. On `Bytes` the comparison
  is the builtin lexicographic byte order: the first differing byte decides by its
  unsigned value, and a prefix tie orders the shorter buffer first — the standard
  byte-string order, the content law `==` spells bytewise. `Array[T]`, `[T; N]`
  and `Slice[T]` cannot be ordered; spell out the element comparison you
  need.
- `+` concatenates two strings as well as adding numbers; `"a" + 1` is an error that
  points at interpolation instead.
- `&`, `|`, `^`, `<<`, `>>` work on `i32`, `i64` and `byte`. `>>` is arithmetic on
  `i32`/`i64` (sign-extending) and logical on `byte` (zero-filling). The bitwise three
  (`&`, `|`, `^`) take one type on both sides — the widening does not apply to them,
  and the mismatch error says to cast. A shift widens its LEFT operand when the count
  is wider than it (`byte << i32` is an `i32` shift, `i32 << i64` an `i64` shift);
  the count itself never widens, so it may be any integer type regardless of the left
  operand, and an integer literal count keeps its own `i32` even next to an `i64`
  left operand.

### Ranges

One spelling, `..` (end exclusive) and `..=` (end inclusive), names one value:
`0..5`, `0..=5`, and the open forms `..5`, `0..`, `..` and `..=5` whose missing
endpoint is encoded in the value. `Range` is a compiler-provided value struct of
four `i32` words — `start`, `end`, `step` and `flags` — resolvable without an
import, `sizeOf(Range) == 16`, no allocation, riding every value placement a
`value struct` rides; a user `struct Range` refuses as the duplicate it is. The
flags word carries the unset-endpoint bits (bit 0 says the start is set, bit 1
the end); an unset endpoint's word reads as 0 and is ignored until a law below
gives it a reading. `r.step(n)` answers the same range with step `n`; `r.rev()`
the reversed walk; `r.len()` the visit count.

- **Precedence.** The seam binds looser than every operator in the table above
  and tighter than assignment: each endpoint parses at the loosest operator
  level, so `0..n - 1` is `0..(n - 1)` and `a == b..c == d` parses as
  `(a == b)..(c == d)` — a type error at the check, never a different grouping.
- **Unset endpoints.** In a bracket over a sized collection, an unset endpoint
  resolves to `0` (start) or the collection's length (end) before any walk —
  `xs[..2]`, `xs[1..]` and `xs[..]` are the closed spellings' sugar. Outside a
  sized context a range with an unset endpoint has no iteration and no length:
  the literal spellings (`for x in a..`, `(a..).len()`) refuse at compile time
  naming the law, and a computed range whose flag says an endpoint is unset
  raises the invariant trap at the iteration or the `len()` call.
- **Step zero.** A step of zero is refused: a literal `step(0)` at compile time
  naming the law, a computed zero by the invariant trap at the walk. The same
  two voices refuse a step of `i32`'s minimum, whose negation would overflow the
  reversed walk.
- **Negative step.** A range with step `s < 0` visits exactly the indices its
  positive twin `step(-s)` visits, in descending order: the first index is the
  positive walk's last, each next one `|s|` smaller, down to the positive walk's
  first. `r.rev()` is `r.step(-1)` on a step-1 range and the reversal of
  whatever step the range carries otherwise; applying `rev()` twice answers the
  original walk.
- **Endpoint overflow.** An endpoint beyond the indexed dimension is the index
  law's trap in a bracket, naming the endpoint and the length. The iterator
  computes the next value only when the range's comparison says the walk
  continues, so no in-range iteration ever computes past the end or overflows:
  `for i in 0..=2147483647` iterates to the last value and stops.
- **Inclusive with a step.** An inclusive range with step `s` visits
  `start + k·s` for every `k` with `start + k·s <= end`; the end itself is
  visited exactly when `s` divides `end - start` (`(0..=6).step(2)` visits
  0, 2, 4, 6; `(0..=5).step(2)` visits 0, 2, 4).
- **`len()`.** `len()` answers the visit count: for a set exclusive span
  `max(0, ceil((end - start) / step))`, for an inclusive span
  `max(0, floor((end - start) / step) + 1)`, and a reversed or negatively
  stepped range answers its positive twin's count. An unset endpoint takes the
  unset-endpoint law above.
- **Slice position.** `xs[a..b]` keeps the borrowing-slice meaning and gains
  the open ends as the sugar for `0` and the collection's length; `..=` is
  refused there — a slice's end is exclusive. A stepped or inclusive range as a
  slice of a builtin array, fixed array, buffer or slice refuses, naming the
  collection method or the dense-array bracket that serves; on a type with
  `impl Index`, a bracket component that is a range value resolves through the
  overloads and answers what the overload declares (for the dense array, a
  view — stepped, reversed and inclusive included). A comma list of such
  components (`g[a..b, c..d]`) is the list the overload's `Array[Range]`
  parameter declares: the components are the array value's elements, the
  same argument the method spelling's literal reaches the overload through;
  a bracket list on a builtin keeps the one-index law.
- **`for`.** `for x in r` accepts a range value as its iterable — the value
  walks through the same iterator shape any collection impl serves, allocating
  nothing — and a range pattern keeps its meaning. A computed range with an
  unset endpoint takes the unset-endpoint law.

### Casts: `expr as Type`

Allowed pairs, with what they do:

| From \ To | `i32` | `i64` | `f32` | `f64` | `byte` | `char` | `string` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `i32` | identity | sign-extend | convert | convert | low 8 bits | rejected | rejected |
| `i64` | low 32 bits | identity | convert | convert | low 8 bits | rejected | rejected |
| `f32` | truncate, saturate | truncate, saturate | identity | promote | truncate, clamp 0..255 | rejected | rejected |
| `f64` | truncate, saturate | truncate, saturate | demote | identity | truncate, clamp 0..255 | rejected | rejected |
| `byte` | zero-extend | zero-extend | rejected | rejected | identity | Latin-1 code point | rejected |
| `char` | scalar value | rejected | rejected | rejected | low 8 bits | identity | UTF-8 of the scalar |

The one heap-answer cast is `char -> string`: `'x' as string` is a fresh
one-character string holding the scalar's UTF-8 encoding — the same bytes the
`print`/interpolation char formatter produces (`"xé😀"` from three casts), built
by the very helper that formatter calls. It is the string-ification the
interpolation `"${c}"` spelled, without the wrapper; every other string cast
stays rejected.

"Truncate, saturate" means the float is cut toward zero and clamped at the target's
bounds instead of wrapping: `3.9 as i32` is `3`, `1.5e20 as i32` is `2147483647`, and
NaN becomes `0`. Float-to-byte saturates first and then clamps, so `300.9 as byte` is
`255`, never a wrapped `44`. Where the float cells saturate, the `low 8 bits` cells
truncate silently: the high bits drop with no diagnostic — `256 as byte` is `0`, and the
astral char keeps only the scalar's low 8 bits, so `'𝄞' as byte` (U+1D11E) is `30`,
neither the code point nor the UTF-8 encoding's first byte. A cast that must not
wrap this way range-checks before it casts. Every other pair — including anything that is not a numeric
type, `byte` or `char` on either side, and function types — is rejected by the checker,
with the conversion impls named as the escape hatch (below).

Every pair the table does not own joins through the project's own conversions, both
spellings of one law:

- `s as T` converts through `impl From[S] for T { fn from(s: S) -> T { ... } }` — the
  same impl the `?` operator consults to lift one error type into another, so one
  conversion serves both surfaces. The target joins as a user struct or enum, or a
  scalar prim, `string` or `Bytes` whose conversion the project provides (the decode
  shape: `impl From[Bytes] for string` wraps the lossy decoder, and `bytes as string`
  becomes legal). A pair the table owns refuses at the impl — `impl From[i64] for i32`
  cannot exist, because the built-in law wins where both apply and `x as i32` already
  converts, truncating or saturating by the table.
- `s as? T` is the fallible spelling: it converts through `impl TryFrom[S] for T { fn
  tryFrom(s: S) -> Result[T, E] { ... } }` and answers the impl's own `Result[T, E]` —
  the parse and strict-decode shapes (`impl TryFrom[string] for i32` wrapping the
  parser, `"42" as? i32` answering `Result`). The one conversion no impl provides is
  the dynamic surface's own: `d as? T` off a `dynamic` value converts a boundary leaf
  (the scalars, string, Bytes) through the synthesized `dynamic.as.<T>` door, answering
  `Result[T, JsError]` — the Err arm carrying the host mismatch's two facts (the
  boundary's constructor name and message phrase); any other target, and the infallible
  spelling everywhere, refuses with the surface voice. `as?` never borrows the table: a
  scalar pair refuses naming the infallible spelling, because the table is total —
  nothing about it can fail. `as?` binds exactly like `as` (postfix, tighter than every
  operator), and a `?` after it rides the Result the conversion answers:
  `(s as? i32)?` — or without the parentheses, the postfix chain reading left to
  right.

### `match`

- Patterns: wildcard `_`, bindings, literals (integer, float, char, string, bool), enum
  variants (payloads may nest any pattern), struct patterns `Point { x, y: py }` (fields
  bind by name, in any order; a pattern may carry one `..` rest, in any position, which
  absorbs the unlisted fields without binding them — `Point { x, .. }` and the bare
  `Point { .. }` are both allowed, while `.. name` is rejected because a rest cannot
  bind; a pattern without `..` must list every field exactly once), tuple patterns
  `(a, b)` (at least two elements, matched element-wise; any pattern nests, so
  `(0, (x, _))` is fine and a one-element parenthesized pattern is just that pattern),
  range patterns
  `a..b` and `a..=b` (only over `i32`, `i64`, `byte` and `char`), at-bindings
  `pat @ sub` and slice patterns `[a, b, ..rest]` (both detailed below), and
  or-patterns
  `p1 | p2` (alternatives tried left to right; every alternative must bind the same
  name set with the same types, and the body runs once against the alternative that
  matched). An arm may carry a guard, `pat if cond => body`: `cond` is a bool
  expression over the arm's bindings, evaluated only after the pattern matches; when
  it is false the arm falls through to the next one. The guard resolves names like
  any other expression of the enclosing module — the module's own top-level items
  answer their plain names inside a guard exactly as they do in an `if` condition or
  an arm body (modules.md's scope law), while the arm's own bindings shadow a
  same-named module item for the guard just as they do for the body.
- At-bindings: `pat @ sub` binds the whole matched value to `pat` while `sub` tests
  it — `Opt.Some(v @ 1..=9)` binds `v` only when the payload sits inside `1..=9`
  (outside it the arm falls through exactly as if the range were the whole pattern),
  and `w @ [a, ..rest]` binds the whole collection beside the pieces its slice
  sub-pattern names. The sub-pattern is any pattern — a literal (`s @ "hi"`), a
  range, a nested variant (`inner @ Inner.V(v @ 1..=5)`), a slice pattern — and the
  sub-pattern's own bindings join the arm beside the at-binding's name; at the top
  level `whole @ Opt.Some(v)` binds the scrutinee itself beside the variant test.
  Coverage is the sub-pattern's alone — a binding never constrains — so an at-binding
  counts toward exhaustiveness exactly when its sub-pattern does, and an irrefutable
  one (`x @ (a, b)`) is rejected in `if let`/`while let` with the same "bind with
  'let' instead" rule. Or-patterns share the at-binding's name across alternatives
  like any binding: `Opt.Some(x @ 1) | Opt.Some(x @ 3)` binds `x` once and runs the
  body once against the alternative that matched.
- Slice patterns: `[a, b]`, `[a, b, ..rest]` and the bare `[..]` match `Array[T]`,
  `Slice[T]` and fixed arrays, each element position a pattern of the element type
  (at-bindings included, so `[x @ 1, y]` checks the head while binding both). The
  `..rest` absorbs the remaining elements and binds them as a `Slice[T]` view —
  re-based over the scrutinee's own window for a `Slice[T]` scrutinee — and the bare
  `..` absorbs without binding. Over the dynamic shapes the length is a run-time
  question: exactly the prefix's length without a rest, at least it with one — an
  arm whose length question fails falls through to the next arm, so a wrong-length
  slice pattern never traps, and `[]`, `[a]`, `[a, b]` answer one length each.
  Coverage stays conservative: no slice pattern proves coverage over
  `Array[T]`/`Slice[T]`, so a set of exact-length arms still needs a catch-all. Over
  a fixed array the length is static: an exact-length pattern reads member-wise with
  no run-time check and covers like a struct pattern's field column — exhaustive on
  its own, and irrefutable, so `if let`/`while let` reject it — a wrong element
  count is a compile error, and a bound rest is refused (`..` over a fixed array can
  only absorb, never view).
- The scrutinee evaluates exactly once, before any arm runs: the arms test the value
  it produced and never re-run the expression (a side-effecting scrutinee call is the
  count the `evalorder/match-scrutinee-once` probe pins).
- Diverging arm bodies: an arm whose body is a bare `return` needs no braces —
  `0 => return -1,` is the arm the explicit `_ => { return -1; }` block arm spells.
  An arm that provably diverges (`return`, `break` or `continue` — in the shorthand
  or the block spelling, or inside an `if`/`match` whose every branch does)
  contributes no value type to the match: the arm's value is never observed, so an
  early-exit arm rides beside value-carrying arms without forcing them (the same
  never-observed law an always-returning `if` branch follows in an `if`/`else`).
  Exhaustiveness, coverage and the unreachable-arm rules are unchanged.
- Bare `None` yields to its siblings: an arm value written bare `None` — and the same
  shape in an `if` branch beside one that names `Some` — takes the payload type the
  sibling arms or branches fix, so `Some(v) => Some(v), None => None` is one
  `Option[R]` match, not a fight with a default. The `Option[i32]` default applies
  only where nothing constrains the payload: a standalone `let` with no annotation,
  or arms that are all bare. An argument expectation constrains it the way any
  literal re-infers under its parameter.
- Exhaustiveness: the arms must cover every value, or the checker reports an error.
  Wildcards and bindings cover everything; a struct pattern covers its type when every
  field it names covers — a `..` rest imposes no constraint on the unlisted fields, so
  it never prevents coverage; an or-pattern covers when its alternatives cover jointly (over
  an enum, the union of the variants its alternatives fully cover); variant arms are
  counted conservatively per top-level variant — nested literals and ranges only
  partially cover a variant, so after `Node.Pair(Some(a), Some(b))` a plain
  `Node.Pair(_, _)` (or a catch-all) is still required. Guards, range patterns and
  float literals never count toward exhaustiveness: a guarded arm may fall through, a
  range covers a slice of values, and a float match always needs a catch-all (NaN
  matches no literal pattern). When guards are the only thing keeping a match
  incomplete, the diagnostic says "guarded arms do not count toward exhaustiveness".
  An arm no value can reach warns "unreachable match arm"; guarded arms are never
  reported unreachable and never make later arms unreachable.
- On `i32`, `i64`, `byte`, `char`, `string`, `bool` and the float types: arms compare
  literals (float literals only against float scrutinees), and a catch-all `_` is
  required except for `bool`, where matching both `true` and `false` is enough.

### `if let` and `while let`

- `if let PATTERN = EXPR { ... } else { ... }` is the two-arm `match` spelled flat:
  a match runs the then-branch with the pattern's bindings in scope, a non-match
  takes the else. The pattern grammar, the binding rules and the lowering are the
  match's own — every pattern shape (variants, tuples, structs, literals, ranges,
  or-patterns) works, and the construct is an expression over the branch values
  with the same branch-type law a plain `if` has. The `else` may be a block, an
  `else if`, or another `else if let`, so the familiar flat chain spells over
  heterogeneous tests.
- The pattern must be **refutable**: a pattern the coverage analysis proves
  matches every value of the scrutinee's type — a wildcard or binding, a struct
  pattern with all fields total, `true | false`, an or-pattern whose alternatives
  jointly cover an enum — is rejected with the honest spelling named (`bind with
  'let' instead`; the same single-arm coverage machinery the match
  exhaustiveness rule runs decides). Without an `else` the construct is unit,
  under the same branch-value laws a plain `if` without `else` has.
- The pattern's bindings live in the then-branch only; the else never sees them.
  The matched expression runs before any binding exists, so a binding it names
  cannot shadow into the pattern.
- `while let PATTERN = EXPR { ... }` re-evaluates the expression at the top of
  every pass: a match runs the body with fresh bindings, a non-match ends the
  loop — the non-match is the loop's normal exit, no `break` required. The same
  refutability law holds (an irrefutable pattern could never end the loop, and
  `while true` is the honest spelling), labels apply exactly as on a plain
  `while` (`outer: while let ...`, `break outer;` / `continue outer;` from any
  depth), and the definite-assignment rules are the loop's own (assignments
  inside the body are never definite at the exit).
- Both forms lower through the ordinary match machinery — no new runtime shape —
  and the formatter prints them back (`rho fmt`), so `rho fmt` output re-parses
  to the same tree.

### `let ... else`

- `let PATTERN = EXPR else { BLOCK };` is the early-exit binding: unwrap one
  refutable pattern and leave on a miss, without paying the whole match ladder.
  The expression evaluates ONCE; a match declares the pattern's bindings into
  the enclosing block — from the statement's end to the block's end, exactly
  like an ordinary `let`'s — and a miss runs the `else` block with the
  bindings absent from scope. Beside `if let` and `while let` it is the third
  flat spelling of the same dispatch; `?` keeps its own `Result`/`Option`
  law and the match stays the tool for exhaustive or value-producing arms.
- The pattern must be **refutable** — the same single-arm coverage law `if
  let` runs: a pattern that matches every value of the scrutinee's type is
  rejected (`bind with 'let' instead`), and so are the plain-binding and
  destructuring spellings, which can never fail.
- The `else` block must **always leave**: it ends in a `return`, a `break` or
  `continue`, an `unreachable` trap, or another provably never-returning
  shape (a break-less `loop`, an arm pair that both leave). Normal completion
  is a compile error — the statements after the `let ... else` run only on
  the match path, so a fall-out block would run on with no bindings bound.
  A call to a user fn that happens to always return is not the proof — the
  analysis is local, and the writer spells the exit.
- Otherwise the statement is an ordinary `let`: `let mut` makes every name the
  pattern binds writable (the destructuring-let rule — the mut rides the
  statement), a mutable capture boxes or refuses like any `let mut`'s would,
  move checking and the drop order are the binding laws', and the lowering
  rides the match machinery with the bindings hoisted one slot per name — so
  the RC balances hold on both paths, including from inside loops. In an
  async fn an `await` anywhere in the statement (the matched expression or
  the else block) is refused, like every other form the first state-machine
  cut does not split; and the compile-time evaluator does not carry the form.

### Closures and function values

- A closure is `fn(x: i32) -> i32 { ... }` — an anonymous function expression, with the
  return type always written, `-> unit` included.
- The light form `fn(a, b) => expr` spells bare parameter names and a single
  expression body, and takes every type from the expected fn type at the site: an
  argument in a fn-typed parameter's position, an annotated `let`, a return
  position. The parameter types and the return type are the expectation's — the
  body checks against the expected return, arity must match exactly, and the
  form lowers to exactly the closure the fully annotated spelling names (same
  captures, same call convention, so the two spellings are interchangeable).
  The expectation reaches the form wherever the checker can name the fn type:
  at a generic call site the declared fn parameter's scheme is the expectation
  with the call's bindings substituted (`iter.map([1, 2, 3], fn(x) => x * 2)`
  reads `(T) -> U` as `(i32) -> ?` — the array pins T, and the closure's body
  is what binds U), and the builtin enum methods hand the parameter type
  straight over (`parseI32(s).mapErr(fn(e) => "bad")` infers `e: ParseErr`,
  with the closure's return completing the answer's `Result[i32, string]`).
  Where no fn type is known, the bare parameters infer from the body itself:
  every use of a parameter must agree on one type, and the shapes that can
  pin one are three. A binary or comparison operand beside an operand whose
  type the body already names (`x * 2` pins `i32` — the literal's own
  default; the other operand may be any expression the checker can type
  context-free, a typed capture included). The parameter as a method-call
  receiver: the concrete builtin surfaces that carry the method race in the
  builtins reference's own table order (`string`, `Bytes`, `i32`, `i64`,
  `f32`, `f64`), every method the body calls on the parameter must exist on
  the survivor, and the FIRST surface that carries them all takes it —
  `s.len()` pins `string` because the string row stands ahead of the Bytes
  row. The generic rows (`Array[T]`, `Map[K, V]`, `Set[T]`, `Option[T]`, ...)
  sit out the race — their type arguments cannot be named from the closure
  alone, so a collection receiver keeps the pointed wall and the typed form
  spells the intent. The tail expression's own type is the closure's return
  (a zero-parameter light closure infers wholely from it). A disagreement —
  two uses naming two different types — is one error naming both uses (each
  use's site rides the diagnostic as a secondary label); a parameter nothing
  pins keeps the pointed wall — "closure parameter 'x' has nothing to pin
  its type … write the typed form 'fn(x: T) -> R { … }'" — and the closure's
  body never checks, so the refusal is the closure's one diagnostic and a
  call on the refused binding stays silent (no cascade). The expected-type
  path is unchanged: an expectation pins the parameters as before, and a fn
  parameter's type that mentions a type parameter no argument of the call
  binds still refuses with the pointed wall. Written parameter annotations
  are refused too (the typed form is the one spelling the form takes for
  annotations), and the formatter prints the light form canonically. Hover
  in the language server spells the inference result on the closure's `fn`
  keyword — the only place the parameter types are written down at all.
- Function types `(A, B) -> R` and `() -> R` appear wherever a type appears: parameter
  and return annotations, struct fields, enum payloads, `Array`/`Map`/`Set` element
  types.
- Variants are functions: a single-payload enum variant spelled where the fn type
  `(P) -> Enum` is expected IS the constructor — `E2.A` fills a `(i32) -> E2`
  parameter exactly as `E2.A(v)` would build the value, compiling to the same
  zero-capture closure shape a bare fn name compiles to (a hoisted body that
  allocates the variant around its one argument; the built-in generics ride the
  same law, so `Result.Err` names `(E) -> Result[T, E]` under an expectation that
  pins the type arguments). Zero-payload variants keep their ordinary value
  spelling; a multi-payload variant in value position refuses with the pointed
  call-it-like-a-function diagnostic, as does any expectation that does not match
  the payload exactly (arity, payload type, or return enum).
- Captures are by value, taken when the closure is built: value types are copied,
  `string`/`Array`/`Map`/`Set`/closures take a second owning reference to the same
  value (both bindings stay usable; for the mutable collections the two names alias
  one table, so a `push`/`set` through either is visible to both), and
  `struct`/`enum` values are moved — using the original afterwards is a compile error.
- Writes to a captured variable are rejected: captures are immutable copies. A `let`
  cannot be written through a capture, and inside the closure an assignment to a
  captured name is an error.
- Mutable captures: a `let mut` variable captured by any closure is boxed into a heap
  cell at its declaration. The enclosing function and every capturing closure read and
  write the variable through that cell, so they all observe each other's writes, and
  assignment through the capture is allowed. The cell lives as long as any party holds
  a reference to it; a declaration inside a loop body allocates a fresh cell per
  iteration, so each iteration's closures see only their own cell.
- A method value (`h.op` without calling it) is a function value `(args) -> R` over a
  by-value copy of the receiver, taken at the moment the method value is created: a
  method value is a closure over a copy of the receiver (`self` is an immutable
  binding, so a method never mutates its receiver — the one exception is a mut
  method, whose method-value form is refused outright: a closure over a copy would
  lose the mutation, see the types
section's `mut self` law). Heap receivers (`string`,
  `struct`, `enum`, ...) move into the method value — using the original binding
  afterwards is the usual moved-value compile error; value receivers are copied and
  stay usable. Built-in collection methods (`push`, `get`, ...) are not first-class
  and must be called.
- Closures escape freely; reference counting keeps the captures — and the mutable
  cells — alive as long as any closure does, and everything is released when the last
  reference drops.

### Strings

- Immutable UTF-8. `+` concatenates strings; `==`/`!=` compare them; `.len()` (and
  `str_len`) counts bytes, not scalar values. `+=` appends a string to a
  `let mut`/field string in place (the amortized buffer append), and a bare
  `char` appends directly — `s += c` writes the scalar's UTF-8 bytes through the
  same helper the interpolation's char piece uses; `+` stays string-only, and
  `s + c` is rejected with the two spellings that work named (`s += c`, or
  interpolate `"${c}"`).
- `chars()` returns the string's characters as a snapshot `Array[char]`; `charAt(i)`
  takes a character index — the positions `chars()` yields, not a byte offset — and
  returns `Option[char]`, `None` when out of range; `charsCount()` counts characters
  where `len()` counts bytes. All three decode UTF-8 with one law: a byte that cannot
  join a well-formed sequence yields one U+FFFD and consumes exactly one byte, mirroring
  the encoding law that turns an invalid code point into U+FFFD.
- The byte surface reads the string's own UTF-8 without an `intoBytes()` round trip:
  `byteAt(i)` answers the single byte at byte offset `i` (a `byte`; negative or past
  `len()` traps with the located out-of-range record, the element-access law);
  `byteLen()` is `len()` under the byte spelling — the bound every byte-surface read
  checks against; `sliceBytes(a, b)` copies the byte window `[a, b)` verbatim into a
  fresh string, validated at creation with the slice law (`0 <= a <= b <= byteLen()`,
  the located record naming the lower bound — the window is not checked against the
  character grid: it is the byte-level API, and the decode law makes any byte string
  readable, a stray fragment decoding as U+FFFD); `charIndexAt(b)` answers the character
  index of the character containing byte offset `b` — bounds-checked inclusive
  (`b == byteLen()` answers `charsCount()`, anything past traps), an offset inside a
  multi-byte scalar names the scalar it landed in (the floor), and an ASCII string
  answers the offset itself.
- Character access is constant time. Every string carries a side index — scalar index
  to byte offset — that `charAt` and `charIndexAt` consult: an ASCII string never
  builds one (the character index is the byte index), a non-ASCII literal's is built
  when the module does (pool bytes patched at build time), and a heap non-ASCII string
  builds it at most once, on its first indexed read; a concatenation answers an unbuilt
  slot, because the appended bytes change every offset after the seam. The index moves
  with the string (a retain shares it — a string is immutable, so the index is its
  bytes' pure function) and costs 4 bytes per scalar, built once; indexing a 10k-scalar
  string 10k times reads in linear time, where the walk-from-zero shape was quadratic
  (the A/B record under `lab/results/` states the ns/call against the ASCII number).
- String templates: interpolation `"${expr}"` embeds a value — every primitive but `unit` and
  `V128`, plus every type carrying `Show` — in the string. Braces inside the body
  are depth-counted, so block, `if`, `match` and struct-literal bodies interpolate
  whole (`${ {5} }`, `${ P { x: 9 }.x }`), and a qualified path (`${hex.digitVal(10)}`)
  and a struct literal's field colons never read as a format spec. Integer, `byte`
  and `char` pieces are formatted directly into the result buffer — the bytes are
  exactly what the `print` formatters produce — while float and `bool` pieces go
  through their string formatters as before.
- Format specs: `"${expr:spec}"` — the string template's knob half — carries a compact grammar after the expression —
  the same one colon that ends the body of every program, read as a spec only
  when it starts a valid one:

  | spec | applies to | meaning (std/fmt.Spec's law) |
  |------|------------|-------------------------------|
  | `.N` | `f64`, `f32` | exact fixed form, `N` fraction digits (at most 27), ties away from zero on the binary value — `3.14159:.2` is `3.14`, `0.125:.2` is `0.13`, `2.675:.2` is `2.67`, `9.999:.2` is `10.00` (the decimal reading of the same digit is `std/fmt.roundHalfAway`, which rounds half away from zero on the shortest decimal and answers `2.68` there) |
  | `.N` | `string` | keep the first `N` characters, never splitting a code point (`"héllo":.2` is `hé`) |
  | `N` / `${w}` | any | minimum width in characters — a literal digit run is bounded at 1024, a dynamic `${expr}` (any `i32` expression, evaluated at run time) is not; numbers right-align (pad left), strings/`bool`/`char` left-align (pad right) |
  | `<` `>` `^` | any | force left, right, center alignment — center splits the pad `need/2` left and the rest right |
  | `0`  | numbers | zero-fill to the width after the sign (`42:08` is `00000042`, `-42:08` is `-0000042`; behind a prefix, `255:0#8x` is `0x0000ff`) |
  | `+`  | numbers | prefix `+` exactly when the body prints no `-` (`-0.001:+.2` is `+0.00` — the snap dropped the minus) |
  | `,`  | numbers | grouping commas every three digits, after the sign and any radix prefix (`1234567:,d` is `1,234,567`, `-1234567:,` is `-1,234,567`, `200byte:,b` is `11,001,000`) |
  | `#`  | integers with a radix type | spell the radix prefix — `0x`/`0X`/`0o`/`0b` (`255:#x` is `0xff`, `255:#X` is `0XFF`) |
  | `x` `X` `o` `b` `d` | integers, `byte` | radix: lower/upper hex, octal, binary, explicit decimal — signed like the digit law (`-255:x` is `-ff`) |
  | `e` `E` | `f64`, `f32` | scientific form — with a precision, exactly that many digits after the point; without one, the shortest round-trip digits: `d[.ddd]e[-]exp`, no `+` and no zero padding — `12345.678:.2e` is `1.23e4`, `1e21:e` is `1e21`, `:E` upper-cases the letter (`9.95:.1e` is `9.9e0`, the binary truth) |

  Knobs read left to right — the alignment letter, `+`, `0`, `,`, `#`, width, `.prec`,
  type — in Rust's order; a misplaced flag, an unknown letter (`:z`), an empty spec (`:`
  with nothing after it) or a `.` with no digits are compile-time errors (E0100) that
  name the problem, and a spec that does not apply to the expression's type is too
  (E0208: a radix on `f64`, a `+` or `.` on `bool`/`char`, `,` on a `bool`, `#` without
  a radix type, a dynamic width or precision whose expression is not `i32`). The literal
  numeric knobs are bounded — a width digit run past 1024
  or a precision run past 27 (std/fmt's fixed-form domain) is refused at its digits with
  the same E0100 voice, naming the bound. Nothing is ever silently clamped or narrowed:
  the spec text is known verbatim at compile time, so a knob that would pad a megabyte
  or quietly lose its digits is a spec that does not say what it spells, and interpolation
  itself stays infallible at runtime. The float path is std/fmt.fixed's twin including the
  snap: a negative whose magnitude rounds to zero prints without the minus (`-0.001:.2` is
  `0.00`), and `+` then puts one back (`+0.00`). A spec cannot print a value whose type
  has neither a builtin form nor a `Show` impl — the checker refuses it and names the trait.

- String literals understand `\n`, `\t`, `\r`, `\\`, `\"`, `\'`, `\0`, `\$` and `\xNN` with
  two hex digits; character literals understand the same escapes. `\u` spells a Unicode
  scalar value in two shapes — `\uXXXX` with four hex digits, or `\u{...}` with one to six
  (a surrogate half is rejected). `\xNN` is ASCII only (00–7F, Rust's rule): a byte
  spelling never silently means a code point, so `"\xFF"` is a compile error (E0005)
  whose fix names both spellings — write `"\u00FF"` for the `ÿ` scalar, or the bytes
  literal `b"\xFF"` below for the raw byte. Character literals keep `\xNN` as the scalar
  with that code point (a single `char` has no bytes/text ambiguity to conflate).
  The formatter prints a literal holding a C0 control as an escape spelling — `\t`, `\r`,
  `\n` and `\0` keep their short forms, every other C0 control takes `\u{...}` — so a
  formatted file stays text, never a raw control byte.
- **Raw triple-quoted strings** spell verbatim text in a `"""…"""` literal: no escape is
  decoded (a backslash keeps its letter — `\n` inside is two characters), a line
  terminator inside is kept, and `${...}` carries no interpolation, so WAT, JSON, WGSL,
  regex and SQL embed without escaping. One exception to verbatim exists because the
  delimiter itself is three quotes: a `"""` inside is written `\"""` — a backslash directly
  before the quote that would open the closing delimiter stands for that quote alone, its
  backslash dropped — which also lets a raw string end next to a quote (`"""abc\""""` is
  `abc"`). Everywhere else the backslash is an ordinary character (JSON's `\"` rides
  through untouched), and a backslash directly before the closing delimiter is that same
  guard, so the single-line form cannot end next to a backslash — the multi-line form
  carries one at the end of a content line, where the newline breaks the adjacency.
  A literal with no newline in its content is the single-line form: the exact characters
  between the delimiters. A literal that spans lines starts on the line after the opening
  quotes — that first line must be blank (whitespace alone) and is not part of the value —
  and closes with `"""` on its own line: the whitespace that closing line carries is the
  indentation whitespace, stripped from the start of every content line, required as a
  prefix of every line that holds content, and matched against blank lines either way (a
  blank line keeps whatever whitespace it carries beyond the indentation whitespace, and
  becomes empty when it carries only part of it). The newline before the closing line is
  not part of the value; an extra blank line spells a trailing newline. A line that breaks
  these laws is E0011 (raw-string-layout), and an unterminated raw string is E0006. The
  formatter prints a raw literal as written — its lines, indentation and guard are the
  value's own spelling, so `rho fmt` moves nothing inside the token.
- **Bytes literals** `b"\xFF\x00"` spell raw content, never text: `b` must sit directly
  against the quote (`b"x"` — a spaced `b "x"` is the identifier `b` beside a string), and
  the literal builds a fresh `Bytes` whose buffer is exactly the content bytes. The escape
  set is the byte-flavored subset — `\xNN` with any byte value 00–FF (the spell that
  justifies the literal), `\\`, `\"`, `\n`, `\t`, `\r` and `\0` — while `\u` and `${...}`
  interpolation have no meaning here: bytes are not text, so a bytes literal carries no
  interpolations and no Unicode escapes, and an unknown escape is refused (E0005). The
  literal IS a `Bytes`: `b"\xFF".get(0)` is `255`, `len()`, indexing, `==`, iteration and
  `Bytes` keys all answer it like any other `Bytes` value — and every mention is a fresh
  object, since a `Bytes` is mutable and reference-counted, unlike an immortal string
  literal. `b""` is the empty `Bytes`.
- A leading UTF-8 BOM is skipped, so a BOM'd file compiles (a BOM elsewhere is the
  usual unexpected-character error, and `rho fmt` rewrites a BOM'd file without one).
  Lexer and parser messages echo control characters as `\u{XXXX}` escapes rather than
  raw bytes.

### Printing

- `print`, `println`, `eprint` and `eprintln` take one value — every primitive but
  `unit` and `V128`, plus every type carrying `Show` — and write it over WASI
  `fd_write`: stdout for the first two, stderr for the last two,
  `println`/`eprintln` appending a newline. Integers, `byte` and `char` values write
  through dedicated helpers that stage the digits in a small scratch area and issue
  one `fd_write` per call, newline included — no intermediate heap string; floats,
  booleans and strings go through their string form.
- Floats print their shortest round-trip decimal in a Rust-Debug-like layout: the
  digits are Dragon4's — the shortest that read back — and the layout is fixed while
  the decimal exponent of the leading digit sits in -4..15, scientific `d[.ddd]e[-]exp`
  (no `+`, no zero padding) outside it: `1e-4` prints as `0.0001`, `1e-5` as `1e-5`,
  `1e15` as `1000000000000000.0`, `1e16` as `1e16`, `1e21` as `1e21`. An integral value
  in the fixed layout carries a trailing `.0` (`2.0`, `-0.0`, `3.5` keeps its fraction),
  so a float's text never reads as an integer's, and signed zero keeps its sign. `f32`
  values keep `f32` precision. Booleans print `true`/`false`, chars print as themselves,
  bytes print as decimal 0..255.
- Everything else prints — and interpolates — through the **Show trait**, the
  language's one printing contract: `trait Show { fn show(self) -> string; }`,
  provided by the compiler like the operator traits, so an `impl Show for P` needs
  no trait declaration of its own, and a user impl always replaces the default. The
  defaults render in source shape: a struct as `P { x: 1, y: 2 }` (declaration field
  order), a tuple as `(3, "wasm")`, an enum variant as `Fork(Tip, 20, Tip)`
  (payloadless variants bare), `Some(3)`/`None` and `Ok(1)`/`Err(e)`, arrays as
  `[1, 2, 3]`, and `Bytes` as `0x`-prefixed lowercase hex (`0x` for the empty
  buffer).
- Two rendering laws keep a printed composite unambiguous. A string printed
  **directly** (`println(s)`, `"${s}"`) prints raw — the law above, unchanged —
  while a string **nested** inside a struct, tuple or container prints quoted with
  the lexer's escapes (`["a", "b"]`, control bytes as `\xNN`), so the two spellings
  cannot collide; and a `Map`/`Set` prints in its **loop order** — the hash-table
  slot order `keys()` iterates — stated rather than sorted.
- A default printer is the compiler's work on demand: it is synthesized the first
  time the program needs it (a print or interpolation site, a `T: Show` bound, a
  `dyn Show` cast, a `.show()` call), one function per printed type, and a type
  never needed costs nothing — a module that prints no user-typed value grows by
  nothing. A type whose members cannot render at all (`weak`, `V128`, `unit`, a
  function value, a foreign trait object) has no default: the site is refused with
  a diagnostic naming `Show` (`fn show(self) -> string`). A runtime cycle prints
  until the stack-budget trap — the leak check remains the cycle detector. `dyn Show`
  falls out of the object-safety rule (the signature names `Self` only in the
  receiver), and the trait joins `rho doc --builtins` and the editor surfaces. A
  `T: Show` bound admits every primitive the formatters answer (every scalar but
  `unit` and the v128 shapes): the scalar print path is the impl, so the bound holds
  without materializing a printer — a generic `fn log[T: Show](x: T)` runs on numbers
  as-is, and the instantiated body's `${x}` takes the same fast path a literal `42`
  prints through.
- The `rho run` command wires `fd_write` up on both the Node.js and the `--wasmtime`
  paths, and the playground shows printed output above the return value.
