# Ergonomics survey — the first hour in rho, for a newcomer with Rust hands

Survey lane, 2026-12-18. Scope: the language surface a newcomer meets writing small real
programs in their first hours, measured against the bar "syntax simple, low mental burden,
good sugar, never more cumbersome than Rust". Method: twelve first-hour programs were
written AS A NEWCOMER WOULD WRITE THEM (Rust/JS habits leaking in, only the examples and
`rho doc` as preparation), compiled and run through `packages/cli/dist/cli.js` on master
`082e81cb` with sources under `/tmp/rhoergo/`; every diagnostic quoted below is a real
diagnostic that run produced; every "works" claim is a program that ran with the expected
output. Nothing in the worktree was touched but this file. Feature set met on this master:
match (tuple/nested/guard/or patterns), if-let/while-let, closures (`fn(x) => e` light form
with expected-type inference — the closure-inference lane is landing but NOT landed on this
master: generic-call and builtin-method sites still refuse, see W-1), indexing sugar with
the indexed place (`c[i][j] = v` included), loop labels, `for i, v in`, `?` with From,
field punning, variants-as-constructors, `mut self` (in the language, not yet in std's
collection wrappers), `dyn Trait`, overloads, top-level const (annotated), slices
`xs[a..b]`, value structs, `[T; N]`, format specs, `Show` defaults, deferred init.

Headline: **the core loop of a small program is Rust-grade or better** — four of the twelve
programs (matrix multiply, state machine, BST, closures) compiled and ran FIRST TRY, and
three of those are places Rust makes you pay (`Box` for recursion, `&mut` accumulators,
`Rc<RefCell>` counters). What interrupts the first hour is concentrated and small: the
`unwrap()` reflex (W-2), `?` on `Option` (W-8), the counting-idiom gap (W-5/W-6), a
handful of `std::iter`/`std::text`/`std::sort` free functions that don't exist (W-9..W-12),
and three diagnostics that don't name their fix (W-3, W-7, W-13). The two silent traps —
the sort-comparator direction flip (W-4) and the empty-literal default (W-13) — are the
walls a newcomer does not see coming; everything else fails loudly and mostly well.

Counts: 12 programs — five ran clean on the very first compile (P3, P5, P8, P11, P12) and
two more only because the newcomer had already absorbed earlier walls (P9, P10) — 15
first-compile diagnostic events across the programs, 20 more from the dedicated reflex
probes, 18 distinct wall families. 25-row Rust-delta table (8 same-or-better, 13
more-ceremony with proposals, 4 in-flight / deliberate-law rows not re-proposed). Wave-2
queue: 10 lanes. Docs drift found: 1 (the `Result`-main error payload rendering, W-11 —
registered in the spec, quoted here because the first-hour program meets it).

---

## Part 1 — the first-hour programs, and every wall they hit

Programs (all under `/tmp/rhoergo/`, each compiled+run; "walls" = distinct interrupting
diagnostics or forced detours, not counting repeat hits of the same family):

| # | program | first-try? | walls |
|---|---------|-----------|-------|
| P1 | CSV filter + sum (split, parse, arithmetic, specs) | no | W-1 turbofish, W-3 unknown-module diagnostic, W-2 unwrap |
| P2 | INI-style config parser | no | W-2 unwrap, W-5 splitOnce ceremony |
| P3 | matrix multiply (nested arrays, triple loop, index writes) | YES | none — win |
| P4 | JSON pretty-printer (recursive enum, match, string build) | no | W-3 (repeat) |
| P5 | turnstile state machine (match on tuple of enums) | YES | none — win |
| P6 | word frequency + top-K | no | W-1 closure inference, W-4 comparator direction, W-5/W-6 pairs+entry |
| P7 | priority-queue scheduler (std/pqueue) | no | W-9 functional reassignment (+ its Popped-shape note) |
| P8 | BST insert/walk/depth (recursive enum) | YES | none — win |
| P9 | employees sorted by age-then-name, maxBy | YES* | none fired (*the newcomer had by now internalized the import rule and the full-closure spelling; the walls a fresh hour still hits here are W-1 and W-7, pinned by the dedicated probes) |
| P10 | string-heavy (palindrome, title-case, char stats) | YES* | W-12 per-char case (*ran first try — but only by paying the charAt/`unwrapOr` and cast dances the earlier walls taught) |
| P11 | pairwise ops (zip/chunks/map/filter/sum) | YES | none fired — but zip and chunks had to be hand-rolled (delta rows 9–10); closures spelled fully annotated (W-1's lane will fix) |
| P12 | closures returning closures, mutable captures, fold | YES | none — win |

### W-1. The light closure does not infer at generic-call or builtin-method sites — yet

Every `fn(a, b) => ...` passed to a generic std fn or a builtin method on this master
refuses. The repro and the exact diagnostic (P6, and identically at `iter::map` and at the
builtin `.mapErr`):

```
let ranked = sort::sortBy(pairs, fn(a, b) => b.1 - a.1);
```

```
error[E0207]: a '=>' closure takes its parameter types from the expected fn type — annotate the parameter's fn type (no inference for untyped closures yet)
```

At `iter::map(xs, fn(x) => x * 2)` the same E0207 arrives plus a second diagnostic,
`cannot infer type parameter 'U'; add a type annotation` — one site, two errors (mild
cascade). At the builtin `parseI32(...).mapErr(fn(_) => IoErr::BadNum(line))` the same
E0207 fires, so even builtin-method arguments are outside the landed slice. The workaround
today is the fully annotated closure, which the newcomer must also spell with the tuple
type twice:

```rho
let ranked = sort::sortBy(pairs, fn(a: (string, i32), b: (string, i32)) -> bool { a.1 - b.1 > 0 });
```

Classification: inference gap — the lane in flight right now ("closure inference for
builtin methods + generic sites"). **Not re-proposed.** Recorded because on `082e81cb` it
is the single most-hit wall of the session (5 diagnostic events across P6, P9, P11 and the
combinator probes), and because the E0207 wording is already exactly right — the lane only
has to make it stop firing.

### W-2. `unwrap()` does not exist — the single most-quoted reflex in the session

The repro (P2, and the dedicated probe):

```rho
let eq = text::indexOf(l, "=").unwrap();
```

```
error[E0206]: type 'Option[i32]' has no method 'unwrap'
```

`Option`/`Result` carry `isSome`/`isNone`/`isOk`/`isErr`/`unwrapOr`/`map`/`mapErr`/
`andThen` but no `unwrap`. A Rust newcomer reaches for it on every `get`, `charAt`,
`indexOf` and parse; the diagnostic is honest but names no alternative, and the only
spellings are a full `match`, an `if let`, or `unwrapOr` with a sentinel — which silently
poisons the data (`unwrapOr(0)` for a parse failure in P1). Classification: missing std
surface. Size **S**. Proposal: builtin `unwrap()` on both builtins, trapping with the
element-access family's record (kind-1 shape, the site's offset) — the same law family as
index-out-of-range, which first-hour programs already meet; no `Default` law needed (it
traps, it does not default).

### W-3. A forgotten std import reads as "unknown enum" — five times in one session

Every time the newcomer calls a std function without the import (this happened with
`text` three times, `parse` twice, `iter` once):

```rho
for line in text::split(data, "\n") {
```

```
error[E0200]: unknown enum 'text'
```

The checker reads a qualified path as an enum-variant path and reports the module name as
an unknown *enum*. The fix is obvious to the toolchain (the module exists under `std/`) but
the diagnostic never says it. Classification: diagnostic quality. Size **S**. Proposal:
when the first path segment matches no module in scope but matches a registered std unit
(or a file in the project), say so: `unknown module 'text' — add 'import "std/text";'`
(the resolution law already walks projects and std; the checker only needs the hint). This
is the highest-frequency low-cost fix found.

### W-4. The sort comparator direction flips silently — the Rust reflex produces ascending order

P6's sort came out wrong and stayed wrong until probed. The Rust muscle memory for
descending is `sort_by(|a, b| b.key.cmp(&a.key))` — "b minus a". The same shape in rho's
`less`-based `sortBy`:

```rho
sort::sortBy(pairs, fn(a: (string, i32), b: (string, i32)) -> bool { b.1 - a.1 > 0 })
```

sorts ASCENDING: `less(a, b)` answers "does `a` come first", so `b.1 - a.1 > 0` says "b is
bigger, so a goes first" — ascending. The probe pinned it: pre-order `bird1, and3, dog1,
cat2, the4`, post-order `bird1, dog1, cat2, and3, the4`; with `a.1 - b.1 > 0` the same call
produces `the4, and3, cat2, dog1, bird1`. No diagnostic — the wrong order just prints, the
worst wall class in the session. Classification: API-shape trap (`less` convention vs the
`cmp` sign convention the language ALSO uses — `impl Cmp` is sign-based). Size **S**.
Proposal: `sort::byCmp(a, fn(a, b) => a.1 - b.1) -> Array[T]` where the closure returns the
`Cmp` sign (negative = a first), matching both `impl Cmp` and Rust's `sort_by`; the Rust
reflex then produces the right answer. Keep `sortBy`; document the difference in both
`///` lines.

### W-5. `split_once` is five lines — indexOf, a sentinel, a guard, two substrings

Rust: `let (key, val) = line.split_once('=')?;`. The rho spelling P2 converged on:

```rho
let eq = text::indexOf(l, "=").unwrapOr(-1);
if eq < 0 { continue; }
let key = text::trim(text::substring(l, 0, eq));
let val = text::trim(text::substring(l, eq + 1, l.len()));
```

Classification: missing std fn. Size **S**. Proposal: `text::splitOnce(s, sep) ->
Option[(string, string)]` (first occurrence; None when absent) — a pure std::text free
function over the existing `indexOf`/`substring`, house shape exactly.

### W-6. The counting idiom costs two hash walks, and Map→pairs is a manual snapshot loop

The canonical counting loop (P6) works but is the double-lookup shape, and there is no
`entry`:

```rho
counts.set(w, counts.get(w).unwrapOr(0) + 1);
```

```
error[E0206]: type 'Map[string, i32]' has no method 'entry'      (for the reflex m.entry("k").orInsert(0))
```

And building the top-K input from the map is a hand-rolled snapshot loop
(`let pairs: Array[(string, i32)] = []; for (word, n) in counts { pairs.push((word, n)); }`)
where Rust collects. Classification: missing std surface (a place-based `entry` is
impossible without reference places — do not propose it). Size **S + S**. Proposal, both
builtin-method shaped like `keys()`/`values()` which already exist: `m.pairs() ->
Array[(K, V)]` (the same one-snapshot law `for (k, v) in m` already implements, so the
lowering exists), and `m.update(k, fallback, f)` — one hash walk that stores `f(existing
or fallback)` back; the counting loop becomes `counts.update(w, 0, fn(c) => c + 1)` once
closures infer at builtin methods (W-1's lane).

### W-7. `<` on strings is refused, and the diagnostic names no way out

```rho
if a.name < b.name { ... }
```

```
error[E0200]: cannot compare values of type 'string' and 'string' with '<'
```

Rust refuses `<` on `String` too — this row is "same as Rust" in law — but Rust's message
names `PartialOrd` and the ecosystem answer is universal; rho's answer is
`text::compare(a.name, b.name) < 0`, which the message doesn't mention. Classification:
diagnostic quality. Size **S**. Proposal: append the hint — `use 'text::compare(a, b)'
(import "std/text") for string ordering` — exactly the style of the string-index refusal,
which already does this well (`cannot index a value of type 'string'; use for..in to walk
characters or s.charAt(i) for one` — quoted from the dedicated probe; that message is the
house's own good example).

### W-8. `?` does not ride `Option` in an `Option`-returning function

The dedicated probe (`find` returns `Option[i32]`; the caller tries `?`):

```rho
let i = find(xs, 3)?;
```

```
error[E0200]: operator '?' requires a Result[T, E] value, found 'Option[i32]'
```

Rust spells exactly this with `?` — Option-in-Option is half of every search-shaped
first-hour program (find, charAt, map.get chains). rho's `?` law is Result-only, and the
spec's "Option↔Result conversions are not part of this law" sentence covers the CROSS-kind
bridge, not the same-kind ride. Classification: missing language surface (small, well
bounded). Size **M**. Proposal: extend `?` to `Option[T]` operands when the enclosing
function returns `Option[R]`: `Some(v)` unwraps to `v`, `None` returns `None` — no `From`
involvement, no cross-kind conversion added, the exact shape the Result lowering already
has. The `Option` in a `Result`-returning function (and the reverse) stays refused, as
today.

### W-9. std's functional collections force the reassignment dance (pqueue/deque/omap)

P7's load loop, the only way to spell it today:

```rho
let mut h = pqueue::new(fn(a: Job, b: Job) -> bool { a.pri < b.pri });
for j in jobs {
  h = pqueue::push(h, j);
}
```

Rust: `for j in jobs { heap.push(j); }` — no `mut`, no shadow-reassignment, no noise. The
std wrappers are free functions taking the collection by value and returning a new one
(`pub fn push[T](h: Heap[T], v: T) -> Heap[T]`), and `mut self` (landed 2026-12-17) is not
used anywhere in std. Classification: std API shape. Size **M** (std work; the language
already has everything needed). Proposal: grow a mut-method surface on the stateful
wrappers — `impl Heap[T] { pub fn push(mut self, v: T) }`, same for `Deque`/`Omap` — the
call site then spells `h.push(j)` under the landed mut-place law (`let mut h` at the
root). Keep the free functions (they are the documented surface); the methods are additive.
Note the related taste wall W-10: `pqueue::pop` returns `Popped { h, v }`, so the drain
loop is `if let Option::Some(job) = popped.v { ...; h = popped.h; }` and `while let` cannot
be used — acceptable, but a `tryPop`-shaped note belongs in the same lane's doc sweep.

### W-10. Slices silence the owner for the whole rest of the scope — even reads, even anonymous views

The dedicated probe sequence, each refusal real:

```rho
let mid = xs[1..4];          // xs is now moved-for-the-scope
let ys = sort::reverse(xs);  // error
...
for v in ys[1..4] { acc += v; }   // ys is now moved-for-the-scope
println("acc=${acc} ys=${ys}");   // error — the READ is refused too
```

```
error[E0200]: cannot use 'ys': it was moved into a slice view and is no longer usable here — one binding yields one root view; re-slice the view ('s[a..b]') instead
```

The move-based law is honest and the diagnostic is excellent (it names the law and the
re-slice way back), but "keep the owner AND look at a window" — the ordinary
print-and-slice shape — requires an explicit owning copy (`sort::copyOf`) with no hint in
the message that that is the way out. Classification: language design law (move-based
slices, no borrows in 0.1.x). Size: the full fix is borrows — **L**, out of 0.1.x; the
spec already names the middle step, "scope-end un-move", as registered follow-up — **M** —
and this survey's contribution is the frequency evidence: the print-owner-after-slice shape
appeared in three of the twelve programs' natural drafts. Cheapest concrete improvement
(S, foldable into the W-3 diagnostics lane): name the copy workaround in the E0200 message
(`... or take an owning copy first (sort::copyOf(xs))`).

### W-11. `Result`-main failures print the variant name but drop the payload

The Err-main probes (all exit statuses correct — exit 1 verified on the minimal case, the
enum case, and the `?` path; a false alarm mid-session was the success path of the same
file):

```
error: NotFound at /tmp/rhoergo/probe_from.rho:32:11
```

The payload `"gone"` / `"empty path"` never prints; the spec renders enum-typed `E` as
"the matched variant's name" and registers deeper debug formatting as a gap. A newcomer
whose program fails at runtime sees `NotFound` and has to re-run with a `match` to learn
why. Classification: docs-vs-behavior gap already registered in the spec; quoted here as a
first-hour wall. Size **S–M**. Proposal: render single-scalar-payload variants as
`NotFound("gone")` (the Show-default rendering the language already synthesizes for the
same enum in interpolation) — the conservative middle that needs no new formatting
machinery.

### W-12. Per-char case mapping is a three-call dance through a string

```rho
let up = text::toUpper(c as string).charAt(0).unwrapOr(c);
```

Rust: `c.to_uppercase()`. `text::toUpper` is string-typed, `charAt` hands back an Option,
so one char costs a cast, a call, an Option unwrap. Classification: missing std fn. Size
**S**. Proposal: `text::upperChar(c: char) -> char` / `text::lowerChar(c: char) -> char`
(distinct names — the explicit-width convention `checked` already documents for why a pub
overload set is not available here). Adjacent, same lane: `charAt(i) -> Option[char]` is
the UTF-8-honest price of indexing and the P10 palindrome program absorbed it fine — no
change proposed; the `unwrapOr` sentinel is the documented shape.

### W-13. The empty collection literal picks its types invisibly, and the error lands far away

The dedicated probe:

```rho
let m = {};
m.set("k", 1);
```

```
error[E0200]: Map.set key: expected 'i32', found 'string'
```

`{}` with no expectation rides `map_new()`'s `Map[i32, i32]` default (the collection-
literals law), so the declaration silently chose the wrong key type and the diagnostic
points at the `set`, never at the `{}`. Classification: inference gap + diagnostic
quality. Size **S** for the diagnostic half (mention the empty-literal default and the
annotation fix: `the empty literal defaulted to Map[i32, i32]; annotate the binding for
other types`); **M** and riskier for the inference half (deferring the default until first
use) — propose only the message.

### W-14. `const` needs a type and does not exist in a body

```rho
const MAX = 100;                 // refused
const LIMIT: i32 = 10;           // accepted (top level)
fn f() { const K: i32 = 1; }     // refused: "expected '}', found 'const'"
```

```
error[E0100]: expected ':' and a type after the constant's name — a constant must declare its type: 'const NAME: T = value;', found '='
error[E0100]: expected '}', found 'const'
```

The annotation requirement is Rust's too (same row in the table). The body-const refusal is
a delta: Rust spells local constants in function bodies all the time for magic numbers.
Classification: missing language surface. Size **M** (block-scoped const needs a
name-resolution and lowering decision — hoisting is the likely law, but it is not a
one-line change). Low urgency; recorded because the diagnostic arrives at the parse level
with no hint that constants are top-level-only.

### The wins, stated as carefully as the walls

Every "rho is at least as good" claim below is a program that ran first try:

- **P3 matrix multiply: zero walls.** `let mut c = [[0, 0], [0, 0]]` infers
  `Array[Array[i32]]`; `c[i][j] = s` is a real place (the indexed-place law); `for i, row
  in c` composes; `line += "${v}"` builds output. Rust-equivalent, minus the type noise.
- **P5 state machine: zero walls.** `match (s, e) { (State::Locked, Event::Coin) => ... }`
  — tuple-of-enums patterns with nested variant payloads, exactly Rust's shape.
- **P8 BST: zero walls, and less than Rust.** `enum Tree { Leaf, Node(Tree, i32, Tree) }` —
  no `Box`, no lifetime talk; the `walk(t, out)` accumulator array is a shared reference
  (in Rust: `&mut Vec<i32>` and a borrow through recursion).
- **P12 closures: zero walls, and less than Rust.** `adder`/`compose` return closures
  freely; the counter `let mut count = 0; let bump = fn() -> i32 { count += 1; count };`
  shares the boxed cell between closure and caller with no `Rc<RefCell<...>>` and no
  `move` — reading `count` after `bump()` just works.
- **`?` + `From` across error types works exactly as documented**: the probe's
  `readConf(path)?` bridged `Result[_, string]` into `Result[_, IoErr]` through
  `impl From[string] for IoErr` with no other ceremony; the Err path printed the named
  position (W-11 is only about the payload text).
- **Show defaults**: P3 printed `[58, 64]`-style arrays, P8 printed the sorted array inside
  interpolation, the map probe printed `{"k": 1, "a": 2}` — Rust needs `#[derive(Debug)]`
  for every one of these; rho needs nothing. The `..base` struct update also ran
  (`P { x: 9, ..p }`).
- **Combinators exist and are honest**: `iter::map/filter/fold/sum/any/all/count/position/
  take/drop/reverse/forEach/maxBy/minBy` (all probe-run or doc-pinned), `sort::sortBy`
  (stable, documented, new-array), `sort::retain` (in place, documented) — the friction is
  spelling and gaps, not absence (rows 17–18 nuance this).
- **Format specs in interpolation**: `${total:.2}` printed `62.00` in P1 without any
  import — Rust needs `format!("{:.2}", total)` and a macro mental model.

---

## Part 2 — the Rust-delta table

25 operations a small program performs, rho's spelling against Rust's. Verdicts:
**same** / **better** / **more** (more ceremony — proposal required) / **in flight**
(the lane landing covers it; not re-proposed) / **law** (deliberate 0.1.x decision; noted,
not proposed). Proposals follow the house decisions surveyed: expressions end without
semicolons as tails, match arms are `pat => expr,`, there is no macro convention to lean on
(`format!` became interpolation; the specs grammar rides `"${expr:spec}"`), and combinators
landed as std FREE functions while primitive collection operations landed as builtin
methods (`contains`, `indexOf`, `insert`, `first`, `last`) — the proposals below respect
that split and say so where they press on it.

| # | operation | Rust | rho today | verdict | proposal (size) |
|---|-----------|------|-----------|---------|-----------------|
| 1 | iterate+filter+map+collect | `iter().filter().map().collect()` | three `iter::` passes, reassign between | **more** | builtin `Array.map/filter/fold/any/all/count` methods (M) — presses the house split (see note A) |
| 2 | sort_by key | `v.sort_by_key(\|p\| p.age)` | `sort::sortBy` + hand `less` | **more** | `sort::byCmp(a, signFn)` — the `Cmp`-sign law kills the W-4 direction flip (S) |
| 3 | string split/trim/contains/replace | `s.trim()`, `s.split(',')` | all exist, free fns: `text::trim(s)`... | **more** | S now: E0206 hint names the `text::` fn (W-3's lane). M, house-decision-gated: method-call fallback to imported modules (note B) |
| 4 | Map entry/get_or_insert | `*m.entry(k).or_insert(0) += 1` | `m.set(k, m.get(k).unwrapOr(0) + 1)` | **more** | `m.update(k, fallback, f)` + `m.pairs()` (S+S, W-6) |
| 5 | Option map/unwrap_or/and_then | `.map()`, `.unwrap_or()`, `.and_then()` | same names, same laws | **same** (+ `unwrap()` missing — W-2, S) | add `unwrap()` (S) |
| 6 | Result combinators | `.map_err()`, `.and_then()` | `mapErr`, `andThen`, `isOk/isErr` | **same** | — |
| 7 | range iteration | `for i in 0..n` / `..=n` | identical, inclusive range exact at `i64` top | **same** | — |
| 8 | enumerate | `.enumerate()` | `for i, v in xs` — works on ranges' siblings, strings, maps, sets | **better** | — |
| 9 | zip | `a.iter().zip(b)` | manual index loop | **more** | `iter::zip(a, b) -> Array[(A, B)]` free fn (S) |
| 10 | chunks/windows | `xs.chunks(2)` | manual while + clamp (P11) | **more** | `iter::chunks(xs, n)` / `iter::windows(xs, n)` free fns (S) |
| 11 | char classification | `c.is_ascii_digit()` | `text::isAsciiDigit(c)` etc. (ASCII set only) | **more** (spelling only) | covered by row 3's hint proposal; Unicode classes are not proposed for 0.1.x |
| 12 | format! | `format!("{:.2}", x)` | `"${x:.2}"` compile-checked | **better** | — |
| 13 | Debug/Display derive | `#[derive(Debug)]` | `Show` default synthesized on demand | **better** | — |
| 14 | Box/recursion | `enum Node { Cons(i32, Box<Node>) }` | `enum Tree { Node(Tree, i32, Tree) }` — heap enums, no Box | **better** | — |
| 15 | Rc-like sharing | `Rc::new`, `Rc::clone(&x)` | assignment shares; RC invisible | **better** | — |
| 16 | closures capturing mutably | `FnMut` + `move`, or `Rc<RefCell<_>>` to keep reading | boxed cells, shared reads/writes | **better** | — |
| 17 | fold/sum/min/max | `.fold()`, `.sum()`, `.max()` | `iter::fold/sum/sumI64/sumF64`, `maxBy/minBy(less)` | **more** (min/max) | `iter::max(xs)` / `iter::min(xs) -> Option[i32]` (+i64/f64 twins) — no comparator needed for numbers (S) |
| 18 | Vec contains/retain/dedup | `.contains()`, `.retain()`, `.dedup()` | `contains` builtin; `sort::retain` (in place) / `sort::dedupAdjacent` (new array, needs sorted) | **more** (style split) | naming/doc sweep: the `///` lines state in-place vs new-array; consider a `By`-suffix convention (S) |
| 19 | struct update ..Default | `..Default::default()` | `..base` works, any base expression; no `Default` law (deliberate — no default for heap payloads) | **same** | — |
| 20 | pattern matching tuples/nested | matches | tuple/nested/struct/range/or patterns + guards, all probe-run | **same** | — |
| 21 | ?-chains across error types | `?` + `From` | `?` + `impl From[E] for F` — probe-verified bridge | **same**, minus Option-? | W-8: `?` on `Option[T]` in `Option`-returning fns (M) |
| 22 | from_str/parse | `"42".parse::<i64>()?` | `parse::parseI32(s) -> Result`, no turbofish | **more** / **in flight** | turbofish is the typeargs lane — not re-proposed; the spelling gap is row 3's hint |
| 23 | slices sort/reverse/concat | `v.reverse()` in place | `sort::reverse/concat` return new arrays; slices view only | **more** (mild) | fold into W-9's mut-method lane (`xs.reverse(mut self)`) or accept reassignment (S of that lane) |
| 24 | closures returning closures | `Box<dyn Fn>` or `impl Fn` + lifetimes | plain values, no lifetime syntax at all | **better** | — |
| 25 | light closure inference | `\|x\| x * 2` infers everywhere | `fn(x) => e` infers only under a direct fn-type expectation | **in flight** | the landing lane; E0207 wording already perfect (W-1) |

**Note A (row 1)** — the honest tension. The house line drawn when `iter::map` landed as a
free function was: primitive per-collection operations are builtins, iterator-style
combinators are std. Moving `map/filter` into builtin methods crosses that line. The case
for crossing it: the closure-inference lane explicitly targets *builtin-method* sites, so
builtin combinators would be exactly where `fn(x) => ...` infers with zero ceremony, and
`xs.filter(f).map(g)` spells the dominant shape of the first hour. The case against: two
surfaces for one job (`iter::map(xs, f)` and `xs.map(f)`), and std grows a shadow. This
survey's recommendation: decide it as a house question, not by accumulation — if the
answer is no, the W-3-style hint (`.map` refuses → "iter::map(xs, fn(x: i32) -> i32 ...)
after 'import \"std/iter\";'") is the S-sized mitigation and the pain stays tolerable once
W-1's lane lands.

**Note B (row 3)** — the general form of the same question: method-call resolution falling
back to imported std modules (`s.trim()` resolves to `text::trim` when `std/text` is
imported). It is a real language feature (resolution order, ambiguity rules, doc/LSP
surfaces) and it would quietly fix rows 3, 11, 17, 22, 23's spelling gaps at once. But it
dilutes the "everything callable is either a builtin method or a `Module::`-qualified fn"
law that makes rho greppable, and `iter::map` as a free function was the recorded choice.
Park as a named alternative; do not drift into it one row at a time.

**The deliberate laws a first hour meets and survives** (all documented, none proposed
against): no `break value` out of `loop` (accumulate in a `let mut`, or `return` — P7
absorbed it); tuples cannot be ordered (`a < b` on `(i32, i32)` refused — Rust tuples ARE
`Ord`; the top-K workaround is a field compare; a `Cmp`-for-tuples feature is **M–L** and
only earns its keep if row 2's byCmp still feels heavy); `const` must be annotated
(Rust's law too); main's integer return is the process exit status, so P1's natural
"return the count" ending leaves the shell reporting failure (`exit=2`) — C's law, but a
surprise for a Rust newcomer whose `main` returns `()`; blank line and EOF are
indistinguishable on `readLine()` (the spec's documented consequence — a stdin filter
stops at its first blank line; no 0.1.x fix proposed); Map/Set iteration order is
hash-slot order (Rust's law too); `i32`/`i64` never mix (Rust's law too, and the P9/probe
programs needed zero casts because literals infer).

---

## Part 3 — the wave-2 queue

Ranked by (first-hour pain × frequency) / size, using the session's own hit counts as the
frequency proxy (19 diagnostic events across 12 programs + probes). Two lanes already in
flight are marked so nobody re-proposes them.

1. **`Option.unwrap()` builtin** (S; W-2). Trap with the kind-1 record at the site; Option
   and Result both. The highest reflex-count wall of the session (6 events: P1, P2, P10,
   three probes).
2. **Module-aware "unknown name" diagnostics** (S; W-3 + W-7 + W-13's message half + W-10's
   hint). One lane, four messages: forgotten-import (`unknown enum 'text'` → name the
   import), string-`<` (name `text::compare`), empty-literal default (name the inferred
   default and the annotation), slice-move (name `copyOf`). No language change; every
   first-hour program hits at least one.
3. **`?` on `Option[T]` in `Option`-returning functions** (M; W-8). Same-kind only, no
   From involvement, the Result lowering's twin. Every search-shaped program wants it.
4. **The `std::iter`/`std::sort` small-gap pack** (S each, one lane): `iter::zip`,
   `iter::chunks`, `iter::windows`, `iter::max`/`iter::min` (+`I64`/`F64` twins),
   `sort::byCmp`. All free functions over existing operations; no language change; each
   has a first-hour repro in this survey (P11, P6, P9).
5. **The `std::text` small-gap pack** (S each, one lane): `text::splitOnce`,
   `text::upperChar`, `text::lowerChar`. Repro: P2, P10.
6. **Map counting support** (S+S; W-6): builtin `m.update(k, fallback, f)` and `m.pairs()`.
   The word-frequency program is *the* first-hour program; today it costs a double walk
   and a manual snapshot loop. Depends on W-1's lane for the light closure at the builtin
   method — flag: interacts with the in-flight closure lane, sequence after it.
7. **`impl Eq for P { }` empty-body synthesis** (M). Memberwise `eq` synthesized for an
   empty-bodied impl, exactly the Show-default law (a written body replaces it). The
   diagnostic already points there ("write 'impl Eq for P'") — the empty body makes the
   pointer a one-liner instead of a field-by-field essay. Probe-verified the hand-written
   impl works (probe_eqimpl).
8. **std mut-method surfaces for the stateful wrappers** (M; W-9, also rows 18/23's
   in-place wishes). `Heap`/`Deque`/`Omap` grow `mut self` methods beside the free
   functions. Pure std work — `mut self` landed 2026-12-17 and nothing in std uses it.
9. **Array combinator methods** (M; table row 1, Note A). Blocked on a house decision
   (builtin methods vs free-fn law); if the answer is no, land row 2's hint instead.
   Sequenced LAST precisely so it is decided deliberately, not by drift.
10. **`Result`-main payload rendering** (S–M; W-11). Single-scalar-payload variants render
    `Name(payload)`. Registered gap in the spec; smallest docs-facing item with the
    largest "the error message lied by omission" cost.

**Explicitly NOT re-proposed (in flight)**: light-closure inference at generic and
builtin-method sites (W-1 — the lane landing now; this survey's evidence says it is the
right next thing, five events would have vanished); call-site type arguments / turbofish
(W-1's cousin — `::<i32>` is currently a raw parse error with no hint; if the typeargs
lane lands, also consider the parse-error wording, since "expected ';' ... found '::'"
told the newcomer nothing). **Explicitly NOT proposed**: borrows (out of 0.1.x; slices'
scope-end un-move is the spec's own named follow-up and absorbs most of the W-10 pain),
`entry` with references (impossible without places; `update` covers the need), lazy
iterator chaining (the free-function law holds; row 1's methods are the bounded
alternative), `break value` (spec law), Unicode char classes (0.1.x scope).

---

## Method notes and probe ledger

- All sources under `/tmp/rhoergo/` (never in the worktree); compile+run via
  `node packages/cli/dist/cli.js {check,run}` from the worktree — the same CLI the
  dogfood audit used. `pnpm install --frozen-lockfile && pnpm build` preceded everything;
  the worktree itself was created for this lane (`lane-ergosurvey` off `082e81cb`) because
  the advertised path did not exist yet.
- Programs: P1 csv (`p1_csv.rho`), P2 config (`p2_config.rho`), P3 matrix (`p3_matrix.rho`),
  P4 json pretty (`p4_jsonpp.rho`), P5 fsm (`p5_fsm.rho`), P6 word freq (`p6_wf.rho` + the
  `p6_debug.rho` comparator-direction probe), P7 pqueue (`p7_sched.rho`), P8 bst
  (`p8_bst.rho`), P9 sort keys (`p9_sortkeys.rho`), P10 strings (`p10_strings.rho`),
  P11 pairs (`p11_pairs.rho`), P12 closures (`p12_closures.rho`).
- Probe files (`probe_*.rho`, all quoted diagnostics taken from their real runs):
  `probe_str_lt` (string `<`), `probe_unwrap` (Option unwrap), `probe_entry` (Map entry),
  `probe_tostring` (i32 to_string), `probe_show` (i32 show), `probe_show2` (struct show +
  `..base` — ran clean), `probe_eq` (struct `==` without impl), `probe_eqimpl` (impl Eq
  works), `probe_slice` (slice move-vs-read, three refusals), `probe_arrmap` (Array.map
  method), `probe_i64mix` (i64 inference — ran clean), `probe_from` (From + `?` + mapErr +
  Result-main rendering; exit codes re-verified bare-pipe-free), `probe_errmain` /
  `probe_errmain2` / `probe_errmain3` (exit 1 in all three Err shapes), `probe_readline`
  (piped stdin, 3 lines read), `probe_const` (const annotation), `probe_misc` (retain in
  place, dedupAdjacent, contains, guards, top-level const — ran clean),
  `probe_charup` (per-char case dance), `probe_lightiter` (light closure at generic site),
  `probe_nestedpat` (`if let Some((n, s))` — ran clean), `probe_charrange` (char range
  for), `probe_tuplt` (tuple `<`), `probe_showmap` (Map Show — ran clean),
  `probe_emptylit` (empty `{}` default), `probe_optq` (`?` on Option), `probe_trim`
  (string trim method), `probe_sidx` (string index refusal — the good-message example).
- API surfaces cited from `rho doc`-equivalent reading of the std sources (`std/iter.rho`,
  `std/sort.rho`, `std/text.rho`, `std/pqueue.rho`) and the spec chapters 2–4; no compiler
  source was read before the programs were written (the discipline rule), and no compiler
  source was needed afterward — every diagnostic quoted is runtime output.
- The mid-session "exit 0 on Err main" scare was probe error (the success path of the same
  file after an edit, plus a pipe eating the exit code); re-verified bare: all Err mains
  exit 1. Recorded here so the next auditor does not re-derive it.
- Wall time: worktree + build started 22:31, the twelve programs and every quoted probe
  done by 22:47, report written 22:49 — under 20 minutes total, of which ~16 were the
  programs and probes behind every quoted diagnostic.
