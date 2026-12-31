# The zero of T — the design for `sum[T: Zero + Add]`

The langops lane's filed follow-up, designed and verified: the width-named sums
(`sum`/`sumI64`/`sumF64`, `packages/std/src/iter/mod.rho:241`, `:252`, `:263`)
collapse to one generic `sum[T: Zero + Add]` once the zero-of-T question has an
answer. The question was real when it was filed — the keeper comment
(`packages/std/src/iter/mod.rho:91-95`) says a generic `sum[T: Add]` needs a
zero of T to start the fold from, and a type parameter carries no default value.
This note's claim is that the language already ships both halves of the answer,
and the whole landing is a std-side change with **no compiler work**. Every
load-bearing claim below was verified by compiling and running probes through
the real pipeline (the probes' sources and results are in the appendix).

The spec itself names the destination: an operator-trait bound "holds for a
primitive exactly where the operator it carries is defined by the builtin
operand rules — ... so a generic algorithm bounded by the traits runs on
numbers as-is (`sum[T: Add]`, `maximum[T: Cmp]`)"
(`spec/reference/generics.md:86`). `maximum[T: Cmp]` landed as
`max`/`min` (`packages/std/src/iter/extremes.rho:53`, `:72`). `sum[T: Add]`
is the one sentence of that record still waiting for its zero.

---

## 1. The candidate shapes, decided

### (a) A compiler-provided `Zero` trait in `primOperatorTraitSupport` — REJECTED

The template is real: `primOperatorTraitSupport`
(`packages/compiler/src/checker/trait-decls.ts:115-159`) is the table the
bound-satisfaction law's builtin half reads, and its `Add` row
(`trait-decls.ts:117-122`) answers exactly the set a sum could fold over —
`PRIM_NUMERIC` (the ten scalar widths, `trait-decls.ts:107-108`) plus `string`.
Putting a `Zero` row there would make bound satisfaction mechanical: "the trait
holds where the operator works" extended to "the zero holds where the operator
works". It is still the wrong shape, for three reasons:

1. **The member shape is different, not mirrored.** Every operator trait's
   method is a receiver method (`fn add(self, other: Rhs) -> Self` — the
   synthesis in `makeOperatorTraitDecl`, `trait-decls.ts:182` onward, the
   record at `:80-97`). A zero is an identity of the type itself: `fn zero() ->
   Self`, no receiver — a receiverless member. The operator machinery's
   compiler half (`prim-traits` method-spelling materialization, the machine-op
   lowering law, `spec/reference/generics.md:88-91`) answers `x.add(y)`; it has
   no shape to synthesize `T.zero()`. A compiler-provided Zero needs a new
   synthetic declaration path, a new materializer beside the `ensure*Default`
   family (`Show`/`Eq`/`Cmp`/`Clone`/`ToJson`/`FromJson`,
   `packages/compiler/src/checker/items.ts:1136-1154`), and a new entry in the
   dyn-law — compiler surface with no new capability behind it.
2. **It cannot serve user types.** The table reads only for `type.kind ===
   "prim"` (`packages/compiler/src/checker/items.ts:897-902`). A user's numeric
   type — a complex, a fixed-point, a checked wrapper — would need its own
   story, exactly the gap the width-named sums have today. The receiverless
   trait serves them by the ordinary impl law (verified: appendix probe 3).
3. **The zero is not an operator law; it is vocabulary.** The operator traits
   hold where the machine op is defined because the trait IS the operator. A
   zero is a value the type's author names — for the primitives std names it,
   for user types the user does. That is a trait impl, and the impl registry
   (`traitImpls`, set at `packages/compiler/src/checker/impls.ts:1602-1608`)
   already reads across every module of the program.

### (b) A std-declared receiverless `Zero` trait with primitive impls — PICKED

The receiverless-member machinery already exists, spelled and proven:

- The reference chapter (`spec/reference/generics.md:795-824`): a trait member
  may spell no receiver (`trait Numeric { fn zero() -> Self; }` is the
  chapter's own example shape), the member is called through the type parameter
  the bound hangs on (`T.zero()`), resolves at compile time to the impl's
  member for the bound concrete type, and monomorphizes to a direct call with
  no receiver argument.
- The syntax precedent: `tests/syntax/receiverless-members.rho:9-11` declares
  literally `trait Made { fn zero() -> Self; }`, and `:63-67` calls `T.zero()`
  inside `fn factory[T: Made + Reader](x: i32)` — a multi-trait bound, the
  exact bound shape the generic sum needs.
- The checker: `tryCheckReceiverlessMemberCall`
  (`packages/compiler/src/checker/calls.ts:529`) routes a `T.member()` head
  through the bound; `boundMemberProvider`
  (`packages/compiler/src/checker/calls.ts:660-670`) walks the parameter's
  traits and their supertrait closure; `checkReceiverlessMemberThroughParam`
  (`calls.ts:742`) resolves to the registered member — the per-type mangle
  `${tName}__${member}` (`packages/compiler/src/checker/impls.ts:1281`),
  registered per impl into `receiverlessMembers`
  (`impls.ts:1331-1336`, the registry at
  `packages/compiler/src/checker/core.ts:909`) — and records the generic-call
  surface so it lowers as one direct call (`calls.ts:511-517`).
- The primitive-impl law: an operator trait impl targeting a primitive refuses
  ("primitives keep their built-in operators", `E0231`,
  `packages/compiler/src/checker/impls.ts:1012-1015`, `:1067`), and the same
  comment names the door this design walks through: **"Non-operator trait
  impls on primitives keep their existing behavior."** A `Zero` impl on `i32`
  registers like any impl; `hasTraitImpl`'s prim branch intercepts only
  `OPERATOR_TRAIT_NAMES` (`items.ts:897-902`), so a non-operator trait falls
  through to the registry read (`items.ts:900`) and finds it.
- Bound satisfaction at the call: `checkBoundsSatisfied`
  (`packages/compiler/src/checker/items.ts:1113-1170`) checks every bound
  trait — `Zero` through the registry, `Add` through the operator table — and
  both bounds of `T: Zero + Add` verify independently. Multi-trait bounds are
  the declared shape (`spec/reference/types.md:305`, `T: Draw + Hashable`).

**The law argument.** The zero question is a vocabulary question — "what is 0
for an arbitrary T bounded on Add" — and vocabulary belongs to the type's
author. For the primitives the language owns, std is the author and writes one
impl per width. The coverage law then stays mechanical without touching the
compiler: **`Zero` holds exactly where `Add` holds** — std's impl set is
written from `primOperatorTraitSupport`'s `Add` row, and the gate (section 6)
pins the two tables together, so they cannot drift. This is the same shape the
landed `max[T: Cmp]` migration argued: the bound's coverage is the operator
table's own coverage, read once, pinned once
(`packages/std/src/iter/extremes.rho:8-13`).

The probes (appendix) compile and run the whole shape through the real
pipeline today: trait + primitive impls in one module, the generic sum in the
same or a foreign module, user structs joining through their own `Add`+`Zero`
impls, refusals firing `E0231` per bound.

### (c) Refuse and keep width-named sums — REJECTED

The honest do-nothing was defensible while the answer cost a compiler lane.
It no longer is: candidate (b) is std-source-only, so the cost the refusal
avoided does not exist. The width names carry a real cost the unit header has
been documenting since the filing: ten widths carry `Add`
(`trait-decls.ts:107-108`) and three get sums; every other element type folds
by hand through `fold(xs, 0.0, fn(acc, v) => acc + v)`
(`mod.rho:94-95`, the escape hatch the doc comment teaches). And user types
with `Add` impls have no sum at any spelling.

---

## 2. The pick, spelled

In `packages/std/src/iter/mod.rho`, beside its consumers (the unit already
houses the `Iterator` trait at `mod.rho:183`):

```rho
/// The additive identity of the type: the value `zero()` answers is the one
/// the fold law needs — `total = zero(); for v in xs { total += v; }` answers
/// the same value the width walk always answered. The impl set is written
/// from the Add row of the operator-trait table (checker trait-decls.ts, the
/// PRIM_NUMERIC list plus string), so Zero holds exactly where Add holds;
/// the pins (tests/language/sum-zero.test.rho) hold the two coverages
/// together — a width that starts carrying Add without a Zero impl (or the
/// reverse) reds there.
pub trait Zero {
  fn zero() -> Self;
}

impl Zero for i32   { fn zero() -> i32   { 0 }     }
impl Zero for i64   { fn zero() -> i64   { 0i64 }  }
impl Zero for i8    { fn zero() -> i8    { 0i8 }   }
impl Zero for i16   { fn zero() -> i16   { 0i16 }  }
impl Zero for u16   { fn zero() -> u16   { 0u16 }  }
impl Zero for u32   { fn zero() -> u32   { 0u32 }  }
impl Zero for u64   { fn zero() -> u64   { 0u64 }  }
impl Zero for byte  { fn zero() -> byte  { 0byte } }
impl Zero for f32   { fn zero() -> f32   { 0.0f32 } }
impl Zero for f64   { fn zero() -> f64   { 0.0 }   }
impl Zero for string { fn zero() -> string { "" }   }

pub fn sum[T: Zero + Add](xs: Array[T]) -> T {
  let mut total = T.zero();
  for v in xs {
    total += v;
  }
  total
}
```

Why two bounds and not one combined trait: the body needs both facts — `Zero`
for the init, `Add` for the step — and a combined `AddZero` trait would
re-introduce the drift the coverage law exists to prevent (a type could carry
the combined bound without the operator table's `Add`, and the step would stop
being the machine op). Two bounds is the spec's declared multi-trait shape
(`spec/reference/types.md:305`), each bound checks independently at the
instantiation (`items.ts:1155-1165`), and the refusal names whichever one the
argument misses (verified, appendix probe 2).

Why the trait lives in std/iter and not a new numeric unit: its only consumer
today is the sum family that lives here; `import "std/iter"` is already the
sums' door; and std has no general numeric-vocabulary unit to host it
(`std/math` is the functions unit; `std/checked`'s header
(`packages/std/src/checked.rho:19-25`) records why its family stays
width-named and out of this design entirely — see the coverage table). If a
second consumer ever lands, the trait moves as part of that lane; the name is
not iter-specific in any law.

---

## 3. Coverage table — who gets a zero under the pick

The coverage law: **Zero's impl set = `primOperatorTraitSupport`'s `Add` row,
written as impls, pinned to stay equal** (`trait-decls.ts:117-122`,
`PRIM_NUMERIC` at `:107-108`).

| Type | `Add` holds? | `Zero` impl | `sum` answers | Note |
|---|---|---|---|---|
| `i32` | yes | `0` | the walk it always answered | today's `sum` (`mod.rho:241`) |
| `i64` | yes | `0i64` | the walk it always answered | today's `sumI64` (`mod.rho:252`) |
| `f64` | yes | `0.0` | the walk it always answered | today's `sumF64` (`mod.rho:263`) |
| `f32` | yes | `0.0f32` | NEW — first f32 sum | no width twin ever existed |
| `i8`, `i16`, `u16`, `u32`, `u64`, `byte` | yes | `0<width>` | NEW — first sums at these widths | the release-wrap integer law rides the `+=`, exactly as `sumI64`'s doc records it (`mod.rho:250-251`) |
| `string` | yes (`+` is the concatenation, `trait-decls.ts:118-122`) | `""` | NEW — left-to-right concat, empty answers `""` | decided below |
| `bool` | no | none | refuses | `E0231` on `Add` (verified) |
| `char` | no (`Cmp` only, `trait-decls.ts:152-153`) | none | refuses | `E0231` on both bounds (verified); ordering-carrying folds are `maxBy`/`minBy`'s job |
| `unit`, `v128`, the lane shapes | no | none | refuses | `PRIM_NUMERIC` excludes them; the v128 record is its own (the mask law, `impls.ts:1019-1041`) |
| `f16`, `bf16` | no (storage-only scalars) | none | refuses | outside `PRIM_NUMERIC`; the `Eq` row's note (`trait-decls.ts:134-151`) names the class |
| a user type with `impl Add` + `impl Zero` | yes (user impl) | user impl | the generic walk | verified (appendix probe 3); impossible under candidate (a) |
| a user type with `Add` only | yes | none | refuses on `Zero`, naming the missing trait and the `: Zero` fix | the hint voice exists (`calls.ts:761-768`) |
| the checked/saturating families (`std/checked`) | OUT OF SCOPE, stated | — | — | they are free functions over the primitives, not types — there is no T to carry a Zero; their overflow law (None-on-overflow / saturation) is deliberately not `Add`'s release-wrap law, and their header records the width-named keepers' honesty for exactly this reason (`packages/std/src/checked.rho:19-25`). If a wrapping-sum TYPE ever lands, it joins through its own `Add`+`Zero` impls like any user type |

### The string decision, defended

**String is in; its zero is `""`.** Three arguments, strongest last:

1. The coverage law says Zero holds exactly where Add holds, and `Add` holds
   on string — the `+` there is the concatenation
   (`trait-decls.ts:118-122`, the spec record at
   `spec/reference/generics.md:84-85`). Carving string out of Zero makes the
   coverage a hand-maintained subset of the Add row: the gate could no longer
   pin the two tables together, and the diagnostic would have to explain an
   arbitrary exception ("Zero holds where Add holds, except...") — a law with
   a hole.
2. `""` is the mathematically right answer, not a convention: string's `Add`
   is concatenation and concatenation's two-sided identity is the empty string
   (`s + "" == s == "" + s`). `sum` over `Array[string]` is "the concatenation
   of all elements", and its empty answer is `""` — the same law every other
   row of the table follows.
3. It gives a real capability the width twins never had, at zero new cost:
   `sum(["ab", "cd"])` answering `"abcd"` is today spelled
   `fold(xs, "", fn(acc, v) => acc + v)` by hand.

The honest caveat, stated beside the impl: string `+=` rebinds to a freshly
allocated concatenation, so `sum` over strings is quadratic in the total
length, and **`join(sep)` stays the linear tool** for the hot path (the view
terminal's `join` member, `lazy.rho:72`; the doc comment on the string impl
says this in one line). The quadratic walk is correct and pinned; nobody
should reach for it over `join("")` in a hot loop, and the doc says which one
is which.

---

## 4. Exactness — the generic is bit-identical to the width twins

The law the landing must keep: the generic answers **bit-for-bit** what the
concrete walks answered. The argument is the same shape
`extremes.rho` filed for `max[T: Cmp]` ("the generic answers bit-for-bit what
the concrete walks answered, because the bound's body keeps the machine
comparison ops", `extremes.rho:12-14`) — and for sums the argument is tighter,
because the generic body IS the concrete body with `T.zero()` spelled where
the literal sat:

- The zero-init + fold order law: `sum`'s body is `let mut total = T.zero();
  for v in xs { total += v; }` — the identical statement sequence
  `sumF64` has today (`mod.rho:263-270`), left-to-right, plain `+`, "the
  rounding is the language's own float law (not pairwise summation)"
  (`mod.rho:259-262`). Monomorphization instantiates per concrete T, so the
  `T = f64` instance lowers the same zero literal and the same ordered f64
  adds. Identical operation sequence, deterministic hardware adds:
  bit-identical — including NaN payload propagation (deterministic per
  operation sequence), `+Inf`/`-Inf` saturation of the accumulator, and `-0.0`
  handling. No reassociation happens at any optimization stage for float adds
  in program order; the pins prove the values, not the argument.
- Empty: `sum` over the empty array answers `T.zero()` — `0`, `0i64`, `0.0`
  exactly as pinned today (`mod.rho:239` "Empty in, 0 out";
  `mod.rho:262` "Empty in, 0.0 out"; the pin at
  `tests/language/numeric-extremes.test.rho:87`). Under the generic the same
  law holds per instantiation and extends to every new width and to string
  (`""`).
- Integers: the `+=` keeps the machine op — the i64 wrap law rides it exactly
  as `sumI64` records ("the additions wrap like i64 arithmetic wraps,
  silently, per the language's integer law", `mod.rho:250-251`; pinned at
  `tests/language/numeric-extremes.test.rho:89-90` with the
  `i64::MAX + 1 -> i64::MIN` pair).
- The debug overflow checks see the same source shapes they see today —
  nothing new for the trap machinery.

The pinned values (all at `tests/language/numeric-extremes.test.rho:84-90`):
`sumF64` over `[1.5, NaN, 2.5]` is NaN (`s != s` holds), over
`[1.5, +Inf, 2.5]` is `+Inf`, over the empty answers `0.0`, over
`[0.5, 0.25, 3.5]` answers exactly `4.25`; `sumI64` over `[i64::MAX, 1]`
answers `i64::MIN`. The migration re-spells the calls (`iter.sum(withNan)`,
`iter.sum(wrapPair)`) and keeps every expected value byte-for-byte — the file
is the exactness gate's first half.

---

## 5. The migration — what moves, what deletes, what stays

This section mirrors the landed extremes migration's proof shape
(`extremes.rho:7-19`: one generic pair, the twins retired, the shared laws
stated once, the pins holding the two spellings together).

### `packages/std/src/iter/mod.rho`

- **Deletes**: `sumI64` (`:252-258`) and `sumF64` (`:263-270`), outright —
  the same retirement `maxI64`/`minI64`/`maxF64`/`minF64` took
  (`mod.rho:87-89`, `extremes.rho:9-10`). No deprecation shims: the repo is
  0.1.x and the extremes lane set the precedent that a width twin whose
  generic exists is retired, not wrapped.
- **Changes**: `sum` (`:241-248`) becomes the generic; the trait and the
  eleven impls land above it; the unit header's keeper paragraph
  (`:91-95`) rewrites to the landed form — the sums' story is now the
  extremes' story, with the coverage law and the string caveat named.
- **Stays**: `fold` (`:234-236`) unchanged — the explicit-init walk remains
  the tool for folds whose init is not the additive identity (products, string
  building with separators, accumulators of a different type A).
- The doc comments on the sums (`:238-240`) rewrite to name the bounds, the
  coverage law, and the empty law per instantiation.
- **The one boundary law an implementer will meet** (verified while writing
  this note): a generic `pub fn` refuses on a program's EXPORT face —
  `error[E0300]: exported function 'sum' must not be generic — each call site
  compiles its own specialized copy, and an export has none (a library build
  that ships the generic item lists its instantiations under
  [lib.instantiate])` — the export/extern boundary family
  (`packages/compiler/src/diagnostics.ts:36`). It does not apply here: std's
  units are imported modules, never the export face ("an imported
  module's surface is that module's own (a program build never
  re-exports it)",
  `packages/compiler/src/checker/impls.ts:1544-1546`), which is exactly how
  today's `pub fn fold[T, A]` (`mod.rho:234`) ships, and how the probe's
  library unit carried `pub fn sum[T: Zero + Add]` (appendix probe 3). The
  same declaration in a single-file program's root refuses — an implementer
  smoke-testing through `rho run file.rho` should drop the `pub` or run
  through a two-unit project, and the law is E0300's, not this design's.

### `packages/std/src/iter/lazy.rho` — the view terminals KEEP their width names

The mission asked whether the lazy view's wide-sum terminals move. They do
not, and the keeper law sharpens from "the zero story hasn't landed" (the
current comment, `lazy.rho:61-66`) to three permanent reasons:

1. **A terminal has no argument to infer from.** A generic terminal
   `fn sum[T: Zero + Add](self) -> T` binds its own parameter from the call's
   arguments alone — the generic-method inference law is structural and
   argument-driven, and a parameter nothing binds refuses at the call naming
   the valve (`spec/reference/generics.md:355-356`, E0226). A terminal's only
   argument is `self`, whose type carries the element type, not the sum's
   width. Every wide call would need the explicit list — `.sum[i64]()` —
   which is a worse surface than three names.
2. **The associated-type route bounds the whole impl.** The alternative —
   `fn sum(self) -> Self.Item` with the impl bounding its parameter
   (`impl[T, U: Zero + Add] View for ...`, the bounded-impl law at
   `spec/reference/generics.md:239-248`) — would make the view struct's whole
   trait impl refuse for any map output without `Zero`, killing `collect`,
   `forEach`, `count` and `first` for exactly the chains that never sum.
   Splitting into a bounded and an unbounded impl of one trait refuses as an
   overlap (`spec/reference/generics.md:251-252`, E0208). And the trait decl
   cannot carry the bound on the associated type itself — the bound-constraint
   form exists at use sites only (`T: Iter[Item = i32]`,
   `spec/reference/generics.md:782-786`); there is no `type Item: Zero + Add;`
   declaration form.
3. **The i32 terminal is the common case and stays a plain call.** Today's
   `.sum()` (pinned at `tests/std-docs/collections.test.rho:346` and
   `packages/std/tests/iter_api.rho:325-327`) keeps its shape.

What changes in `lazy.rho` is the comment: the keeper law now points at the
landed eager generic ("the eager `iter.sum` went generic; the view terminals
keep their width names because a terminal's width has no argument to infer
from, and the impl-bounding route would bound members that never sum") —
`lazy.rho:61-66` and the terminal doc comments (`:259-263`, `:284-287`,
`:307-310`) update to name the inference law instead of the pending zero
story. The terminal bodies stay byte-identical.

### The pins

- `packages/std/tests/iter_api.rho` — the api driver:
  - `:171-172` (`sum`, `sum-empty`) keep, now riding the generic.
  - `:175` (`sum64`) and `:177` (`sumf`) re-spell from `iter.sumI64(wide)` /
    `iter.sumF64(fs)` to `iter.sum(...)` — same arrays, same expected strings.
  - NEW rows: one per newly covered width (`f32`, `i8`, `i16`, `u16`, `u32`,
    `u64`, `byte`), a string row (`abcdef`), and an empty-per-width row —
    the coverage table's executable form.
  - `:325-327`, `:395-400`, `:422`, `:424`, `:448-449` (the view terminals and
    the lazy/eager agreement pins) keep untouched — the agreement pins are the
    proof the generic and the terminals cannot drift on the values they share.
- `tests/language/numeric-extremes.test.rho:84-90` — re-spell
  `iter.sumF64(...)` / `iter.sumI64(...)` to `iter.sum(...)`; every expected
  value stays exactly as pinned (section 4). The header comment (`:8-10`)
  updates with the same re-spelling.
- `tools/packages.test.mjs:247` — the package driver's line
  `iter.sumI64(prices.values()) + iter.sum(xs) as i64` re-spells to
  `iter.sum(prices.values()) + iter.sum(xs) as i64`; the asserted value is
  unchanged.
- NEW: `tests/language/sum-zero.test.rho` — the gate file (section 7).
- Unchanged, verified non-callers: `tests/std-docs/collections.test.rho:282`,
  `:346` (i32 sums through the generic, same answers);
  `tests/syntax/closures-light.rho:10` (i32); the boundary corpora's
  `sumF64` fixtures (`tools/boundary-fuzz.test.mjs:164`, `:295`,
  `tools/security-corpus-chrome.mjs:414`, `:606`) are each corpus's own
  exported-face functions, not std's — they do not move.

---

## 6. Diagnostics — what refuses, in which voice

No new diagnostic codes. Every refusal reuses `E0231`'s existing voices
(the traits & impls family, `packages/compiler/src/diagnostics.ts:885` and
the family map at `:36`):

- **A bound miss at the call** — `checkBoundsSatisfied`'s voice
  (`items.ts:1157-1163`), one diagnostic per missed bound. Verified outputs:
  - `error[E0231]: 'bool' does not implement 'Zero' (bound of parameter 'T' in 'sum')`
  - `error[E0231]: 'bool' does not implement 'Add' (bound of parameter 'T' in 'sum') — the trait holds on a primitive only where its operator is defined: 'bool' carries none of 'Add'`
    (the operator-trait note is `primitiveBoundNote`,
    `items.ts:1232-1243`; `Zero` is not an operator trait, so its miss keeps
    the plain wording — the trait's own doc comment carries the coverage law
    for the human reading the message).
- **A receiverless-style misuse** — the machinery's own refusals already
  speak: a `zero` method hung on an inherent impl refuses ("a receiverless
  member belongs to a trait impl", verified output in appendix probe 3's
  first run); a call through the parameter naming a receiver member refuses
  (`calls.ts:777-782`); a member no bound provides refuses with the
  add-the-bound hint (`calls.ts:754-771`, the hint built at `:761-768`); `i32.zero()` at a concrete head
  refuses with the bound spelling named (`calls.ts:561-580` and the spec,
  `spec/reference/generics.md:811-814`).
- **Registry impact**: none beyond the ordinary registrations. The trait joins
  `traits`; the eleven impls join `traitImpls` (`impls.ts:1602-1608`) and
  their members join `receiverlessMembers` under the per-type mangles
  (`impls.ts:1281`, `:1331-1336`) — materialized per call site, so a program
  that never sums pays nothing at compile or run time. The one mangle-level
  law worth stating in the trait's doc comment: the member mangle is
  per-type-per-name (`i32__zero`), so `zero` is one member per type — the
  same uniqueness the impl law already enforces (`impls.ts:1283-1292`).

---

## 7. The gate — the pins that prove the landing

New file `tests/language/sum-zero.test.rho` (a std/test `Suite`, exit status
the verdict, in the shape `numeric-extremes.test.rho` uses):

1. **Bit-exact vs the retired twins' pinned values** — the numeric-extremes
   ladder re-stated through the generic: NaN payload propagation
   (`sum(withNan) != sum(withNan)`), `+Inf` accumulation, the exact
   `4.25` accumulation, the i64 wrap pair, the empty answers per width
   (`0`, `0i64`, `0.0`, `""`), the single-element identity
   (`sum([x]) == x` — the zero-init never disturbs a one-element fold), and
   the `-0.0` ladder (`sum([-0.0, 0.0])` answers `0.0` — the fold order's
   observable signature). Also on the lazy side where the terminals share
   elements: the existing agreement pins keep passing unchanged.
2. **Coverage cross-pin** — the executable form of the coverage law: the new
   `iter_api.rho` rows prove the covered widths sum; the file also compiles
   negative cases as compile-fail expectations held the way the suite's
   refusal pins hold them (the `bool`/`char` arrays refuse naming `Zero` and
   `Add`) — each refusal asserted once, at one call site, in its own compiled
   unit, so the suite's exit status stays the verdict.
3. **The string caveat pinned, not just documented** — `sum(["ab", "cd", ""])
   == "abcd"` and `sum` over an empty string array answers `""`.
4. **The user-type closure** — a local struct with `impl Add` + `impl Zero`
   sums through the generic (appendix probe 3's shape), so the gate proves
   the law that no width-named surface could ever carry.
5. **The existing gates re-run green**: the fast suite (the std driver legs
   read the re-spelled `iter_api.rho`), `tools/examples.test.mjs` untouched
   (no example sums a non-i32 array today — verified by the grep in the
   appendix), and the docs legs (`tests/std-docs`) unchanged-and-green.

**Effort: S.** std-source-only: one trait + eleven one-line impls, one
signature change, two deletions, comment rewrites in two files, pin
re-spells in three files, one new gate file. No compiler change, no new
diagnostic, no spec change (the receiverless chapter
(`spec/reference/generics.md:795-824`) and the operator-trait record
(`:76-93`) already say everything this design needs; the only spec-adjacent
line worth adding is one sentence in the iter sums' doc comments naming the
coverage law). The risk is not mechanism (the probes ran the whole shape
through the real pipeline) but review surface: the breaking deletions touch
every caller in the repo, and the caller census above is complete — three
files re-spell, three files keep, the corpora stay.

---

## Appendix — the probes this note ran (all through the real pipeline)

Run form (from the main checkout, which shares this tree's compiler):
`python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 --timeout 600 -- node packages/cli/dist/cli.js run <probe>`, 2026-12-31.

1. **Trait + primitive impls + generic sum, one file** — `trait Zero { fn
   zero() -> Self; }` with impls for `i32, i64, f32, f64, byte, string`;
   `fn sum[T: Zero + Add](xs: Array[T]) -> T` with `T.zero()` and `total += v`.
   `sum([1,2,3,4,5])` = `15`, `sum([1i64,2i64,3i64])` = `6`,
   `sum([0.5,0.25,3.5])` = `4.25`, `sum(["ab","cd","ef"])` = `abcdef`,
   `sum` over an empty `Array[f64]` = `0.0`. Exit 0.
2. **Refusals** — `sum([true, false])` and `sum(['a','b'])` each refuse with
   the two `E0231` lines quoted in section 6 (one per bound, the operator
   note on the `Add` miss). Exit non-zero, compile-time.
3. **Cross-module + user types** — a vendor library unit declares the trait
   and the generic (`pub fn sum[T: Zero + Add]` — pub and generic in a
   dependency module compiles, see the E0300 paragraph in section 5); the
   root module declares `struct P`, `impl Add for P`
   (a user operator impl), `impl Zero for P`, and calls the library's
   `sum` over `Array[P]`: answers `6`, exit 0. The first attempt (an inherent
   `fn zero()` on the struct, no trait) refused with the inherent-impl
   receiverless voice quoted in section 6 — the refusal fires before any
   trait impl exists, exactly as the law says.
4. **The note's code block verbatim, all eleven widths** — the trait plus the
   eleven impls exactly as section 2 spells them, `sum` called once per
   width: i32/i64/i8/i16/u16/u32/u64/byte answer `3` over `[1, 2]`, f32/f64
   answer `0.75` over `[0.5, 0.25]`, string answers `ab`, an empty
   `Array[i8]` answers `0`, an empty `Array[string]` answers `""`. Exit 0.
   (The same file with `pub fn sum` in the single-file root refused E0300 —
   the export-face law, section 5.)
