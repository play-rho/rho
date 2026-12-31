# The checked-arithmetic trait family — design note

Lane: checkdesign (0.1.x). Deliverable for the langops follow-up: generic
checked code needs bounds that mean "wrapping add" or "saturating add"
WITHOUT conflating with the built-ins' trap/panic semantics. This note
surveys `packages/std/src/checked.rho` as it stands, picks the design, and
sizes the migration. Every law it claims about the compiler was verified
through the real pipeline (compile + run via
`packages/compiler/dist/src/index.js`, under the memory-bounded runner);
the probes are quoted inline as evidence.

## 1. The survey: what checked.rho carries today

The unit is 369 lines, 17 pub items, three families. Its own header
(`packages/std/src/checked.rho` lines 1-92) states the three laws this
note builds on:

- **Build duality**: the raw `+`/`-`/`*` wrap silently in a release build
  and trap with a located record in a debug build (`debug = true`); raw
  `/` traps on `MIN / -1` and faults on a zero divisor in BOTH builds; raw
  `%` is defined at `MIN % -1` (the wasm `rem_s` answer). `spec/reference/modules.md`'s
  overflow-check section spells the build law and names the explicit forms
  as "exact in both builds ... the home of deliberate overflow handling".
- **The generic law**: the Option-returning family is one generic name per
  operation (`checked.add[T]` and friends), the builtin `checked_add`
  method family being their per-width seam.
- **The width-named keepers**: the wrapping and saturating families keep
  width suffixes, because (quote) "no operator trait answers here: the
  operator traits carry the machine ops (release-wrap, trap under debug),
  never the wrap or saturate law" (checked.rho lines 24-28).

### 1.1 The families, enumerated

**Option-returning family — already generic (5 pub fns, lines 106-158).**
`add[T]`, `sub[T]`, `mul[T]`, `div[T]`, `rem[T]`, each a one-line
delegation to the builtin `checked_add`/`checked_sub`/`checked_mul`/`checked_div`/`checked_rem`
methods (`spec/reference/builtins.md` documents the methods at the i32 and
i64 sections). Semantics: `None` exactly when the exact result leaves the
arguments' width; `div` also `None` for a zero divisor and `MIN / -1`;
`rem` `None` only for a zero divisor. None of this arithmetic can itself
overflow, so the forms are trap-free in both builds.

**Wrapping family — per-width (6 pub fns + 3 private helpers, lines 160-254).**

| Name | Width | Body | Line |
|---|---|---|---|
| `wrappingAdd` | i32 | widened: `(a as i64 + b as i64) as i32` | 219 |
| `wrappingSub` | i32 | widened: `(a as i64 - b as i64) as i32` | 224 |
| `wrappingMul` | i32 | widened: `(a as i64 * b as i64) as i32` | 229 |
| `wrappingAdd64` | i64 | lane assembly `wrapAdd64` (32-bit lanes, provably in range) | 239 |
| `wrappingSub64` | i64 | `wrapAdd64(a, -b)` (two's-complement ring identity) | 247 |
| `wrappingMul64` | i64 | lane assembly `wrapMul64` (16-bit lanes) | 252 |

Helpers: `low32` (line 172), `wrapAdd64` (line 180), `wrapMul64` (line
193, ~24 body lines). All six forms are total, never an `Option`, never a
trap: the i32 forms widen into i64 (cannot overflow), the i64 forms
reassemble from lanes whose every addition is provably inside i64, and the
shifts/masks that do the assembly wrap by their own documented contract.

**Saturating family — per-width (6 pub fns, lines 283-369).**

| Name | Width | Edge rule | Line |
|---|---|---|---|
| `saturatingAdd` | i32 | edge follows the summands' shared sign | 283 |
| `saturatingSub` | i32 | `MAX` when `a > 0`, else `MIN` | 298 |
| `saturatingMul` | i32 | edge follows the product's sign | 313 |
| `saturatingAdd64` | i64 | same rule, i64 constants | 328 |
| `saturatingSub64` | i64 | same rule, i64 constants | 343 |
| `saturatingMul64` | i64 | same rule, i64 constants | 358 |

Every body is the same 10-line shape: `match add(a, b) { Some(v) => v,
None => <edge selection> }` — three distinct shapes, each written twice
(i32 and i64) with only the constants and the `i64` suffixes differing.
Trap-free because the Option family it rides is.

**Where traps land today, in one sentence per op**: raw `+ - *` = release
wrap / debug trap; raw `/` = debug trap on overflow AND both-build trap on
`MIN / -1` and zero divisors; raw `%` = never an overflow trap (`MIN % -1`
is 0, `rem_s`); the checked unit's own 17 forms = never trap in either
build; byte arithmetic = silent wrap modulo 256, deliberately outside the
unit ("the demanding-code forms for the wide integers", header line 72).

### 1.2 The duplicate volume, measured

- **The width-suffix twins in the pub ABI**: 6 names — `wrappingAdd64`,
  `wrappingSub64`, `wrappingMul64`, `saturatingAdd64`, `saturatingSub64`,
  `saturatingMul64` — exist only because a free function is one signature
  per name (the export law: "an export is one name in the module ABI",
  checked.rho lines 16-18). Their bodies are not duplicates of the i32
  forms (the widths are honest); the NAMES are the duplication the export
  law forces.
- **The saturating structure duplication**: 3 shapes written twice = 3
  duplicated bodies (~30 body lines) and 12 edge-literal occurrences where
  4 suffice (each of the 6 bodies spells `MAX` and `MIN` for its width;
  the 6 i64/i32 pairs spell the same four constants pairwise). The
  edge-selection law (sum's sign / `a > 0` / product's sign) is spelled
  six times instead of three.
- **The free-vs-method seam**: the wrapping and saturating families exist
  ONLY as free spellings today — the builtin method vocabulary on i32/i64
  carries `checked_add` through `checked_rem` and nothing else
  (`spec/reference/builtins.md`; there is no `wrapping_add`/`saturating_add`
  builtin method on any integer width). A caller who wants the
  operator-shaped call site the header describes ("the free spellings an
  operator-shaped call site wants", line 33) has no method spelling, and a
  generic algorithm has no bound to name.
- **Call-site volume that spells the duplication**: 31 wrap/saturate
  spellings outside the module — 22 in the pins driver
  `packages/std/tests/checked_api.rho`, 4 in `tests/examples/numbers-bits.test.rho`,
  3 in `tests/std-docs/numeric.test.rho`, 2 in `examples/checked-arith.rho`
  (the remaining greps are doc comments). Every one names the module
  prefix `checked.` because a free function has no receiver.

The honest summary: the unit's code duplication is modest (~30 body lines
duplicated in saturation, ~40 body lines and 8 of 12 edge literals
removable by one shared helper per operation), but the SURFACE duplication
is real — 12 pub free functions where 6 trait names would carry the same
law, and zero method/bound vocabulary where generic code needs one. The
capability gap (no bound meaning "wrap"), not the line count, is what the
langops filing is about.

## 2. The design: user-land traits inside std — picked, with the law argument

### 2.1 The two candidate routes

**Route A — user-land traits.** std/checked declares six ordinary `pub
trait`s and implements each for `i32` and `i64`:

```rho
pub trait WrappingAdd {
  fn wrappingAdd(self, other: Self) -> Self;
}
impl WrappingAdd for i32 {
  fn wrappingAdd(self, other: i32) -> i32 { (self as i64 + other as i64) as i32 }
}
impl WrappingAdd for i64 {
  fn wrappingAdd(self, other: i64) -> i64 { wrapAdd64(self, other) }
}
// WrappingSub, WrappingMul, SaturatingAdd, SaturatingSub, SaturatingMul likewise
```

Generic code bounds on them: `fn sumWrap[T: WrappingAdd](xs: Array[T]) -> T`.

**Route B — compiler-provided satisfaction.** Mirror
`primOperatorTraitSupport` (`packages/compiler/src/checker/trait-decls.ts`
lines 115-157): add the checked traits to `OPERATOR_TRAIT_SPECS` (or a
sibling table), make `hasTraitImpl` answer them for primitives, and have
the compiler synthesize the wrap/saturate bodies the way
`ensurePrimOperatorImpl` (`packages/compiler/src/checker/prim-traits.ts`
lines 49-99) synthesizes `i32__add`.

### 2.2 The law argument: Route A needs NO compiler change — verified

The mission's premise was that the operator-trait refusal law might block
std from implementing anything for `i32`. It does not. The refusal is
scoped to the thirteen compiler-predeclared operator traits:

- `spec/reference/generics.md`, the operator-overloading section: "An
  operator-trait impl targeting a primitive is still rejected, so nothing
  can shadow the built-ins" — the subject is the operator trait set.
- The enforcement site, `packages/compiler/src/checker/impls.ts` (the
  trait-impl registration, around line 1012): the refusal fires on
  `OPERATOR_TRAIT_NAMES.has(traitDecl.name) && targetType.kind !== "struct"
  && targetType.kind !== "enum"`, and the comment above it states the
  existing behavior in one line: "**Non-operator trait impls on primitives
  keep their existing behavior.**"
- The bound-satisfaction site, `packages/compiler/src/checker/items.ts`
  `hasTraitImpl`: the primitive fast path answers only `OPERATOR_TRAIT_NAMES.has(trait)`
  via `primOperatorTraitSupport`; every user trait falls through to the
  ordinary registry read `this.traitImpls.get(trait)?.has(typeName(type))`.

**Probe evidence (real pipeline, all commands under
`tools/memwatch.py run --process-mib 2048 --tree-mib 4096 --timeout 600`)**:

1. `trait WrappingAdd { fn wrappingAdd(self, other: Self) -> Self; }` +
   `impl WrappingAdd for i32` + a call `2147483647.wrappingAdd(1)` —
   **compiles clean**. The impl registers in the methods table, the
   trait-impl registry, the function order and the instance queue exactly
   like a user-struct impl (the same registration set
   `ensurePrimOperatorImpl` documents for its synthesized impls).
2. `fn twice[T: WrappingAdd](a: T) -> T { a.wrappingAdd(a) }` called with
   `i32` — **compiles and runs**; the bound holds through the registered
   impl, dispatch is monomorphized static dispatch.
3. `impl Add for i32` — **refused**: `E0230 cannot impl 'Add' for 'i32':
   primitives keep their built-in operators`. The operator-trait refusal
   law is intact and untouched by Route A.
4. The i64 and `byte` impls — **compile clean**; the per-width surface is
   not special-cased anywhere.

Route B, by contrast, buys nothing Route A doesn't already deliver, and
costs real compiler surface:

- The prim-traits size law ("writing the bound emits no code") would break
  for a checked trait: a `WrappingAdd` bound MUST emit the widened or
  lane-assembled arithmetic — satisfaction cannot be a table read, so the
  compiler would have to materialize real bodies, i.e. the same std bodies
  moved inside the compiler.
- Every `OPERATOR_TRAIT_NAMES` consumer assumes a trait entry has an
  operator spelling (`primOperatorMethodNote` says "spell 'a OP b'",
  the impl refusal names the operator, `BINARY_OPERATOR_TRAITS` maps
  operators to traits). A compiler-provided trait with NO operator needs
  special cases at each site, plus a decision about the Rhs machinery and
  the `dyn` law it keeps refusing.
- The semantics would live in the wrong home: the wrap/saturate bodies are
  std's pinned, documented law (the lane assemblies, the edge rules, the
  `rem_s` corners). The compiler owning them would put the pins behind a
  compiler release instead of a std source change.

**Pick: Route A, unmodified.** No selective carve-out is needed, because
the refusal law already carves the space correctly: operator traits are
compiler-owned and refuse prim impls; user traits may target primitives
(and only the trait's own module — the orphan rule — may register them,
see section 3). This is also precedent-consistent: std already declares
pub traits in `packages/std/src/io.rho`, `packages/std/src/iter/lazy.rho`
and `packages/std/src/json/mod.rho`.

**Spec chapter amendment: none.** The mission asked for the exact chapter
if an amendment were needed: it would be `spec/reference/generics.md`'s
operator-trait section, and the note's answer is that the section's
refusal sentence is already scoped to the thirteen operator traits, so the
design compiles unamended. The documentation home for the new surface is
the unit's own header (the "WIDTH-NAMED KEEPERS" paragraph is rewritten —
see section 4), and `docs/capabilities.md`'s `checked` row needs no change
(the unit stays pure and capability-free).

## 3. The exactness argument: why the conflation is impossible

The exactness boundary the operator-trait law protects: a checked/trapping
bound must NOT be satisfied by wrapping built-ins. Under Route A the
satisfaction table names the trait explicitly, and the builtin machine ops
never enter it. Each leg verified by probe:

1. **Satisfaction is registry-keyed by the trait's name.** For a user
   trait, `hasTraitImpl` reads `traitImpls.get("WrappingAdd")` — a table
   only an `impl WrappingAdd for ...` block populates. The builtin `+` on
   `i32` answers `primOperatorTraitSupport`, whose default branch is
   `false` for every non-operator trait. Probe: the same `combo[T:
   WrappingAdd]` body called with `i32` WITHOUT the impl refuses —
   `E0230 'i32' does not implement 'WrappingAdd' (bound of parameter 'T'
   in 'combo')` — and with `f64` likewise. The trapping/wrapping builtin
   never satisfies the checked bound.
2. **The reverse direction is the operator-trait refusal law.** `impl Add
   for i32` refuses (`E0230 ... primitives keep their built-in operators`),
   so nobody can register the machine ops under ANY trait name — the
   wrap/trap semantics of `+` are unnameable, and therefore unconfusable,
   by construction. A user trait named `WrappingAdd` cannot collide with
   a compiler trait either: `trait Add` refuses as a duplicate definition,
   and every other name is a fresh user namespace.
3. **The two vocabularies are disjoint at the call site.** Inside a
   generic body, the method spelling `a.wrappingAdd(b)` resolves only
   through a bound or the receiver's registered impls; the operator
   spelling `a + b` resolves through the operator traits (user impls) or
   the builtin operand rules per instantiation. A struct with only `impl
   WrappingAdd for Wrap2` and no `Add` impl refuses `a + b` in a bounded
   generic body — `E0230 operator '+' is not defined for 'Wrap2'; write
   'impl Add for Wrap2'` (probe). The bound does not leak the operator.
4. **Coherence caps the meaning at one per pair.** A second `impl
   WrappingAdd for i32` refuses — `E0207 two impls of trait 'WrappingAdd'
   for 'i32' overlap — coherence: one trait has one impl per type`
   (probe). Nobody can add a second meaning to the bound after std's.
5. **The orphan rule makes std the impl authority.** For a primitive
   target, `moduleOfName` answers the root module
   (`packages/compiler/src/checker/records.ts` line 1453), so the orphan
   check accepts only the trait's own module and the root module; a named
   third module refuses — `E0235 the impl of trait 'traits.WrappingAdd'
   for 'i32' must be written in the trait's module ('traits') or the
   type's ('the root module')` (probe, named module `consumer`). std/checked
   owns the trait, so std/checked registers the only impl a program can
   also get through coherence (leg 4); a user's root module cannot add a
   second one.
6. **No dyn route.** `dyn WrappingAdd` refuses — `E0230 'dyn WrappingAdd'
   has no trait-object form: a method takes a 'Self' parameter ... bound a
   type parameter with '[T: WrappingAdd]' instead` (probe) — the same
   static-only form the operator traits keep. Exactness has no dynamic
   back door.

**The honest boundary (stated, not hidden).** The bound guarantees (a)
satisfaction only through the registered impl and (b) the method spelling
means the wrap/saturate law. It does NOT police every expression of a
bounded body: `a + b` inside a `[T: WrappingAdd]` body called with `i32`
still compiles, because the operator spelling on a primitive
instantiation re-checks per instantiation against the builtin operand
rules (the pre-existing generic-body law — probe: compiles; the same body
with a struct instantiation refuses per leg 3). That is the raw
operators' own law (`spec/reference/modules.md`: release wrap / debug
trap), unchanged by this design, exactly as it is unchanged for `[T: Add]`
bodies today ("The bound's body keeps the machine ops"). The design's
deliverable is that the WRAP vocabulary now exists and is exclusive; it is
not a sandbox over the whole body. The pins in section 6 assert the
satisfaction direction, which is the boundary the mission names.

**One load-law note.** Trait impls register from modules the program
includes, the same law ext blocks spell: a program bounded by
`WrappingAdd` must have `import "std/checked";` (directly or through its
own unit) in the compile, or the bound misses with the plain E0230
wording. That is the dependency a generic library states in its docs, not
a new mechanism.

## 4. The migration

### 4.1 checked.rho after

One unit, same home, new shape — 17 pub items become 11 (5 Option fns + 6
traits):

```rho
// The Option family: unchanged, byte for byte.
pub fn add[T](a: T, b: T) -> Option[T] { a.checked_add(b) }
// ... sub, mul, div, rem ...

// The wrapping family: one trait per operation, one impl per width.
pub trait WrappingAdd { fn wrappingAdd(self, other: Self) -> Self; }
pub trait WrappingSub { fn wrappingSub(self, other: Self) -> Self; }
pub trait WrappingMul { fn wrappingMul(self, other: Self) -> Self; }

impl WrappingAdd for i32 { fn wrappingAdd(self, other: i32) -> i32 { (self as i64 + other as i64) as i32 } }
impl WrappingSub for i32 { fn wrappingSub(self, other: i32) -> i32 { (self as i64 - other as i64) as i32 } }
impl WrappingMul for i32 { fn wrappingMul(self, other: i32) -> i32 { (self as i64 * other as i64) as i32 } }
impl WrappingAdd for i64 { fn wrappingAdd(self, other: i64) -> i64 { wrapAdd64(self, other) } }
impl WrappingSub for i64 { fn wrappingSub(self, other: i64) -> i64 { wrapAdd64(self, -other) } }
impl WrappingMul for i64 { fn wrappingMul(self, other: i64) -> i64 { wrapMul64(self, other) } }

// The saturating family: one trait per operation; the edge selection
// spelled once per operation in a generic helper, the widths passing
// their edges as values (associated consts typed `Self` refuse today —
// E0207, probe — so the constants ride the impl's delegation line).
pub trait SaturatingAdd { fn saturatingAdd(self, other: Self) -> Self; }
pub trait SaturatingSub { fn saturatingSub(self, other: Self) -> Self; }
pub trait SaturatingMul { fn saturatingMul(self, other: Self) -> Self; }

impl SaturatingAdd for i32 { fn saturatingAdd(self, other: i32) -> i32 { satAddOf(self, other, 2147483647, -2147483647 - 1) } }
impl SaturatingAdd for i64 { fn saturatingAdd(self, other: i64) -> i64 { satAddOf(self, other, 9223372036854775807i64, -9223372036854775807i64 - 1) } }
// ... Sub, Mul likewise ...

// The shared clamping bodies: the edge-selection law, once per operation.
fn satAddOf[T](a: T, b: T, hi: T, lo: T) -> T {
  match a.checked_add(b) {
    Some(v) => v,
    None => { if a > 0 { hi } else { lo } },
  }
}
fn satSubOf[T](a: T, b: T, hi: T, lo: T) -> T { /* the a > 0 edge rule */ }
fn satMulOf[T](a: T, b: T, hi: T, lo: T) -> T { /* the product-sign edge rule */ }
```

The helpers `low32`, `wrapAdd64`, `wrapMul64` stay exactly as they are
(the impl bodies call them; they are the provably-in-range machinery the
header documents). The trap-free-in-both-builds law carries over verbatim:
the impl bodies are the same widened one-liners and lane assemblies, and
the saturation helpers ride the builtin `checked_*` methods, which are
unchecked by construction. Nothing in the bodies can overflow, so a debug
build traps nowhere they run.

The header's "THE WIDTH-NAMED KEEPERS" paragraph is rewritten to state the
new law: the wrap/saturate families are the checked trait family, the
operator traits deliberately do not carry them, and the width is the
receiver's own — the `64` suffix retires because the receiver pronounces
the width.

### 4.2 What deletes, with numbers

- **6 pub ABI names**: the three `*64` wrapping twins and the three `*64`
  saturating twins. The i64 form answers the same trait method on an i64
  receiver; the suffix has nothing left to say. `rho doc`'s checked page
  and the module's export surface shrink accordingly (the traits are
  source-package law — traits, like generics, do not cross a binary
  interface).
- **6 free-function spellings re-homed** (the unsuffixed wrap/saturate
  names): the free fns delete and the method spelling `a.wrappingAdd(b)`
  appears — the "two homes" the header describes (receiver spellings in
  the language, free spellings in the unit) resolve to one home, because
  the trait impl registers the method on the widths.
- **~40 body lines and 8 of 12 edge literals** in the saturation family:
  6 clamping bodies (~60 body lines) become 3 shared generic bodies (~15
  lines) plus 6 one-line delegations (~21 lines). The edge-selection law
  is spelled 3 times instead of 6.
- **The Option family and the wrap helpers delete nothing** — they are
  already in their final shape.

Net source delta in the unit is roughly neutral (code moves from free fns
into impls); the surface delta is the deliverable: 12 free names become 6
bound names plus 6 method names, and generic code gains the vocabulary it
cannot spell today.

### 4.3 The caller migration (31 spellings, 4 files)

| File | Uses | Migration |
|---|---|---|
| `packages/std/tests/checked_api.rho` | 22 | `checked.wrappingAdd(max, 1)` → `max.wrappingAdd(1)`; `checked.wrappingAdd64(iMax, 1i64)` → `iMax.wrappingAdd(1i64)`; the saturating spellings likewise |
| `tests/examples/numbers-bits.test.rho` | 4 | same shape |
| `tests/std-docs/numeric.test.rho` | 3 | same shape |
| `examples/checked-arith.rho` | 2 | `checked.wrappingMul(p, 13)` → `p.wrappingMul(13)`, `checked.saturatingMul(p, 13)` → `p.saturatingMul(13)` |

A receiver-shaped literal needs a receiver the checker can type — the
pins driver already binds `max`, `min`, `iMax`, `iMin` (lines 18-21), so
the re-spelling is mechanical. `examples/checked-arith.rho`'s prose stays
truthful (the example narrates the same values through method spellings).

### 4.4 The pinned-value law

The pinned values live in TWO places and both must survive bit-identically:

1. **The stdout pins**: `tools/std-tests-fmt-parse.test.mjs`, the
   `std/checked` block, asserts the driver's six printed lines with
   `assert.deepEqual` — the wrap columns (`wrap=-2147483648,2147483647,-2,true,true,true,true`,
   `wrap-mid=5,-2147483648,true,true`), the saturate columns (`sat=true,...`,
   `sat-mid=3,-3,-12,3,-3,-12`, `sat-low=-2147483648,2147483647,9223372036854775807`)
   and the Option family's `i32=1111111111,1111 i64=11111111`. The law:
   after migration the driver SOURCE re-spells to method calls, and the
   EXPECTED LINES DO NOT CHANGE AT ALL — the wrap/saturate edge values
   (`MIN + -1`, `MAX + 1`, `MIN * -1`, `MIN - 1`, the i64 twins) answer
   bit-identically because the impl bodies are the same arithmetic the
   free fns ran. A changed expected line is a red flag, not a re-record:
   the migration has no value-level freedom.
2. **The example pin**: `tools/examples.test.mjs` compiles and runs
   `examples/checked-arith.rho` clean and leak-free and checks formatted
   form; `tests/examples/numbers-bits.test.rho`'s in-code `std/test`
   checks hold the same values through the new spellings.

**A new pin for the exactness law itself** (the design's own gate, section
6): today nothing in the tree asserts that a checked bound MISSES without
the impl, or that the operator-trait refusal survives beside it. The
migration lands those assertions with the change, so a future widening of
the operator-trait refusal to user traits (the one compiler change that
would break this design) reds immediately.

## 5. Diagnostics and registry impact

**No new diagnostic codes; no registry rows change.** The design runs on
the existing families, each already named in `spec/internals/diagnostics.md`:

- `E0230` (traits, impls & methods): the bound miss keeps its plain
  wording for user traits on primitives — `'i32' does not implement
  'WrappingAdd' (bound of parameter 'T' in 'combo')`. The primitive note
  (`primitiveBoundNote`, `packages/compiler/src/checker/items.ts` line
  1232, called from the bound-miss error at line 1159) deliberately
  returns `""` for non-operator traits, so no
  misleading "the trait rides its operator" sentence can appear for
  `WrappingAdd`; the plain wording is the correct voice for a bound whose
  answer is "import the unit / the impl is std's". The `dyn` refusal for
  the Self-parameter traits is the same family's existing record.
- `E0207` (coherence): the one-impl-per-type cap on prim targets, and the
  duplicate-definition cap on `trait Add`-style collisions.
- `E0235` (impl ownership): the orphan rule's prim case — the trait's
  module or the root module, named third modules refuse — is the wording
  the probe captured, already the family's documented shape.

The one wording worth a look during landing (optional, cosmetic, no code
change required): the E0235 message says "the type's ('the root module')"
for a prim target, which is accurate but easy to misread as advice to impl
in the consumer's root. Leaving it alone is fine — the refusal is correct
and the design's docs name the trait's module as the impl home.

**Other surfaces**: `rho doc` renders six trait pages beside the five
Option fns (verified in this lane: a unit declaring a pub trait and a prim
impl renders a `## Traits` page with the method's doc and an
`## Implementations` page naming `impl WrappingAdd for i32`); the `rho_abi`
section and the generated `.d.ts` carry only exported functions, so the
export list shrinks by six names and gains nothing (traits are
source-level); `rho fmt` sees ordinary trait/impl items; the LSP gains
completions for `wrappingAdd`/`saturatingAdd` on i32/i64 receivers for
free (the impl registers in the methods table). The unit count
(`tools/roadmap.test.mjs`) is unchanged — no new unit; the traits live in
`std/checked` itself.

## 6. The gate pins

The suite legs that hold the design honest, in landing order:

1. **`tools/std-tests-fmt-parse.test.mjs` — the pinned-value law** (the
   load-bearing gate). The `std/checked` block's six `assert.deepEqual`
   lines stay byte-identical while the driver re-spells to method calls.
   Gate law: expectations unchanged; a diff means the migration broke
   bit-exactness and the lane does not land.
2. **`tools/examples.test.mjs`** — `examples/checked-arith.rho` compiles,
   runs clean and leak-free, in formatted form, through the new spellings.
3. **`tests/examples/numbers-bits.test.rho`** via the examples-tests leg —
   the in-code `std/test` checks hold the same pinned values through the
   trait methods.
4. **`tests/std-docs/numeric.test.rho`** via the std-tests spawn legs —
   the three re-spelled uses.
5. **New: the exactness claims, one probe each** (the `tools/claimcheck.mjs`
   shape — compile-refusal probes plus one run, `RED=0` gate):
   - bound-miss: `combo[T: WrappingAdd]` called with `i32` WITHOUT the
     std impl refuses, diagnostic names the trait (compile-refusal probe);
   - operator-trait refusal intact: `impl Add for i32` refuses with the
     "primitives keep their built-in operators" voice (compile-refusal
     probe);
   - bound satisfaction + bit-exact dispatch: the wrap accumulator
     `sumWrap[T: WrappingAdd]` over `[2147483647, 5, 5]` prints
     `-2147483639` (run probe — measured in this lane: the generic
     bound-driven accumulator answers the two's-complement wrap exactly);
   - coherence: a second `impl WrappingAdd for i32` refuses E0207
     (compile-refusal probe);
   - the `dyn` refusal for a Self-parameter checked trait
     (compile-refusal probe).
   These ride claimcheck's tally (the unfiltered run's `RED=0`), so a
   future compiler change that widens the prim-impl refusal to user
   traits — or lets the builtin `+` satisfy a user trait — reds the same
   gate as every other language claim.
6. **`packages/std/test/lint.test.mjs`** — the whole-library lint gate
   (`rho lint --std-profile packages/std/src`, plus the drivers walk):
   every pub item documented, every style family at zero, no suppression
   file — the rewritten unit, its six new pub traits and the re-spelled
   callers must lint clean as-is.

The fast suite's identity legs need nothing: no compiler source changes,
so no compiler-side pins move. The soak leg is untouched (no match
lowering, no temp pool, no bounds-pass change).

## 7. Effort: M

**M — one focused lane, no compiler lane, no spec lane.**

- std-side rewrite: `packages/std/src/checked.rho` (~250 of its 369 lines
  rewritten; the Option family and the three helpers untouched) — the
  bulk of the work, plus the header's law paragraph.
- caller migration: 4 files, 31 spellings, mechanical receiver re-spells.
- pins: the six expected stdout lines do NOT change (that is the gate's
  point); the driver source re-spells. New: five claimcheck probes (~60
  lines of probe table).
- docs: the checked.rho header rewrite; `docs/capabilities.md`'s `checked`
  row unchanged (pure unit, no capability change); optionally one sentence
  in `spec/reference/generics.md`'s operator-trait bullet recording WHY
  the checked semantics live in user traits (the operator traits carry the
  machine ops) — documentation, not law, and the design lands without it.
- risks: all measured in this lane and small. The generic-body operator
  leak (section 3's honest boundary) is today's law for every bound, not
  a regression. The root-module orphan escape for prim targets is today's
  law, capped by coherence. The load law (import the unit to get the
  impls) matches ext blocks and needs one doc sentence in the header.

The refusal-law question the mission posed, answered in one line: **the
operator-trait refusal does NOT need amending** — it is already scoped to
the thirteen compiler traits (`packages/compiler/src/checker/impls.ts`:
"Non-operator trait impls on primitives keep their existing behavior"),
std can implement user traits for `i32`/`i64` today, verified through the
real pipeline, and the design ships with zero compiler changes.

## Appendix: the probe record

All probes run under `RHO_MEMWATCH_REGISTRY=$PWD/.memwatch-registry` and
`python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096
--timeout 600 -- node <probe>`; peak footprint 60.5 MiB, all exit 0.

| Probe | Source shape | Answer |
|---|---|---|
| prim impl | `impl WrappingAdd for i32` + `2147483647.wrappingAdd(1)` | compiles clean |
| bound dispatch | `twice[T: WrappingAdd](2147483647)` | compiles, dispatches through the impl |
| operator refusal | `impl Add for i32` | E0230 "primitives keep their built-in operators" |
| i64/byte impls | `impl SaturatingAdd for i64` and `for byte` | compile clean |
| bound miss | bound without impl, called with `i32` / `f64` | E0230 names the trait and the parameter |
| struct under checked bound | `a + b` on `[T: WrappingAdd]`, struct without `Add` | E0230 "operator '+' is not defined for 'Wrap2'" |
| prim under checked bound | `a + b` on `[T: WrappingAdd]`, `T = i32` | compiles (per-instantiation machine op — the honest boundary) |
| wrap accumulator run | `sumWrap[T: WrappingAdd]([2147483647, 5, 5])` | prints `-2147483639` (bit-exact two's-complement wrap) |
| dyn refusal | `x as dyn WrappingAdd` | E0230, the bound spelling named |
| coherence | second `impl WrappingAdd for i32` | E0207 overlap |
| orphan, named module | impl in third module `consumer` | E0235, trait's module or the root module |
| orphan, root module | impl in the root file | passes (today's law; coherence still caps one impl) |
| assoc const `Self` | `const MAX: Self;` in a trait | E0207 today — the design passes edges as values, not associated consts |
