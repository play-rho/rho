# std/iter lazy view — design, measurement, attribution

A lazy view (`iter.lazy`, the `Lazy[T, U]` struct) joined
`std/iter` 1.4 as an additive surface — the eager combinators stay, documented
and tested. This note records the design's shape laws, the measured
eager-vs-lazy-vs-loop numbers, and the exact attribution of what remains
between the view and the hand-rolled loop. Written against the finding that
real rho code hand-rolls loops because every eager combinator
allocates an intermediate array.

## The design (what the language expressed)

A view is a fixed-shape struct holding the whole pipeline — data, two stage
closures, two presence flags, a take bound — and terminals run one fused loop
over it:

```
pub struct Lazy[T, U] {
  data: Array[T],        // the root; the view holds it alive, never mutates it
  keep: (T) -> bool,     // the filter stage over the RAW element
  hasKeep: bool,         // a fresh view's slot holds a dormant accept-all
  f: (T) -> U,           // the map stage, raw -> current
  hasMap: bool,          // a fresh view's slot holds a dormant identity
  limit: i32,            // take's survivor bound; negative until a take
}
```

- `iter.lazy(xs)` builds the empty pipeline (dormant accept-all / identity in
  the slots, `hasKeep`/`hasMap` false, `limit` -1).
- `.filter(p)` / `.map(g)` / `.take(n)` compose by WRAPPING: the first filter
  or map installs the caller's fn directly (the flags say the dormant slot is
  replaced, so a depth-1 pipeline never executes a wrapper); a SECOND stage of
  the same kind composes a closure (`old(x) && p(x)`, `g(oldF(x))`) — one
  struct per wrap, one closure only when composing, never an array of
  elements. Both wrap branches are fn values of the same type, which is why
  the flag branch is expressible where the terminal's pass-through branch is
  not (below).
- Terminals (`.count()`, `.sum()`, `.sumI64()`, `.sumF64()`, `.collect()`,
  `.forEach(f)`, `.first()`, `.join(sep)`) each spell one fused walk —
  bounds-checked index, keep test, map call, survivor-bound check, fields
  hoisted to locals. Zero heap traffic per element (the answers ride
  registers/scalars); `collect` allocates its answer array because the caller
  asked for one.
- the cross-type projection was the free function `iter.lazyMap[T, U, V]`
  because the fluent form was refused (see the boundaries); the fluent
  `.map[V]` has since landed and `lazyMap` is retired — the wrap still
  allocates its closure and the composed stage's dormant identity call
  rides along, which is the shape this note's numbers measured.

Stage laws: `.filter` ALWAYS tests the raw element (the `T` of `Lazy[T, U]`),
even after a map; `.map` composes in written order; `.take` bounds the first n
elements that PASS the filters. The view obeys the eager unit's order and
vacuous laws, and the driver pins every lazy answer beside an eager twin.

## What the language could NOT express (the compiler-roadmap feed)

Four walls as they stood when the view landed, each with the exact
diagnostic — walls 1, 2 and 4 have since come down (the generic-methods item:
methods with type parameters of their own, partial impls, generic fns as
values; spec/reference/generics.md), and this section records what the
measurement had to route around:

1. **Generic methods are refused.** `methods of a generic impl cannot declare
   their own type parameters` — so `impl Lazy[T, U] { pub fn map[V](self, g:
   (U) -> V) -> Lazy[T, V] }` cannot be written, and the cross-type projection
   had to become the free function `iter.lazyMap[T, U, V]`. The fluent chain
   breaks exactly at the one stage that changes the element type.
   HAS SINCE LANDED: the fluent `fn map[V]` is legal and is what std/iter
   spells now — `iter.lazyMap` is retired, the cross-type chain composes
   again (the composed stage's dormant identity call of wall 3 rides along;
   std/iter/lazy.rho's block comment owns that cost).
2. **Partial impl instantiation is refused.** `impl blocks for generic type
   'Lazy' must be parameterized by its type parameters; write 'impl Lazy[T,
   U]'` — so there is no `impl Lazy[T, i32] { fn sum() }` to pin the sums'
   element type. The landed shape puts `sum`/`sumI64`/`sumF64` inside the
   generic impl and leans on spec/overview.md's "checked when first needed":
   each body's arithmetic monomorphizes per element type, and calling `.sum()`
   on a non-i32 view refuses AT THE CALL SITE (`operator '+' requires numeric
   operands, found 'i32' and 'string'`), naming the operation. Honest, but the
   error's shape is accidental — a pinned-impl form would make it deliberate.
   HAS SINCE LANDED: `impl Lazy[T, i32]` beside the all-parameter impl is
   legal and the most-specific law picks it on `i32` instances — the pinned
   form this section asked for is exactly the landed one.
3. **The terminal's pass-through branch is inexpressible.** Inside a generic
   terminal, `y = if hasMap { f(x) } else { x }` mixes `U` and `T` — refused
   (`operator ... requires ...`, the branch-merge type law). The invariant
   "hasMap false implies U == T" is invisible to the checker, so the root
   cannot store "no map"; it must store a dormant identity closure that every
   terminal then calls-or-skips only via the flag... and the skip cannot
   produce the pass-through VALUE. Consequence: `f` is always called (the
   dormant identity when no map was ever installed) — one indirect call per
   element that a dependent-type-free checker cannot see is the identity. The
   wraps CAN branch on the flags (both branches are fn values of the same
   type), which is what keeps depth-1 pipelines at the hand-rolled call floor.
4. **Generic fns are not values.** A generic identity (`fn id[T](x: T) -> T`)
   cannot be passed as `f: id[T]` — the type-argument list is a call-position
   form — so the dormant slot needs a locally-written closure rather than one
   shared spelling.
   HAS SINCE LANDED: `id[T]` spelled with its type arguments is a fn value,
   and an expected fn type infers the instantiation where it binds every
   parameter (`spec/reference/generics.md`, the generic-fns-as-values
   section).

And the one that shapes the measured numbers, not the API:

5. **Fn values held in struct fields are indirect calls.** The loop's
   predicate and transform are direct named-fn calls, which the compiler
   inlines into the loop body (the isolation below measures them away
   entirely); the view's stages are first-class fn values read from struct
   fields, which are indirect calls. Constprop cannot carry a heap closure
   through the wrap calls, and devirtualization does not look through struct
   fields. Compiler lever, precisely: field-respecting devirtualization (or
   closure-constant propagation) would collapse the view's fused loop toward
   the direct-call loop. Nothing in the std design can do this from inside.
   The lever's SAME-FRAME half has since landed:
   `src/devirt.ts` (right after the inliner) rewrites a `callIndirect` whose
   callee is provably a same-frame `allocClosure` object into a direct call
   of the hoisted body (loop-stability fixpoint, +12 written-once soundness
   law, CHANGELOG under Changed). It fires on the eager spelling's inlined
   loops (its two per-element indirect calls become direct calls the engine
   inlines; eager wall -40% on the interleaved A/B, eager/loop 2.85 ->
   1.78, record `lab/results/devirt-trio.json`) and on every
   create-and-call shape a call boundary had hidden; it does NOT touch this
   note's measured gap — the view's fused loop reads its stages from struct
   FIELDS of a parameter inside the terminal, so the callee's identity is
   interprocedural and stays indirect (lazy/loop 2.25 -> 2.14, the residue
   being load noise, module bytes identical).
   HAS SINCE LANDED — the interprocedural half (item 98,
   `src/devirt-inter.ts`, after the same-frame pass): per-call-site
   SPECIALIZATION rather than hidden parameters — the pass proves each
   direct call site's argument identities caller-side (the inliner has
   flattened the view's construction into the caller by then, so the same
   fact machinery sees `keep` and `f` as specific closure objects and the
   flag/bound words as constants), clones the terminal per proven argument
   set, seeds the clone's parameters, and runs this pass's same-frame
   machinery over the clone; the composed stage closure clones the same way
   on its capture facts, so the fused loop's two per-element
   `call_indirect`s become direct calls and the second inline round (the
   pipeline's new pass-adjacent round, riding the borrowed-env site law)
   splices the stage bodies into the loop outright. The census is the
   firing proof (`lab/results/interdevirt-trio.json`): the lazy module's
   `call_indirect` count 6 -> 4 — the two survivors are the dead
   table-referenced composition bodies, not the fused loop — with
   checksums equal and live == 0 across all six A/B variants, and the
   eager and hand-rolled spellings byte-identical across the switch.
   Walls: the committed run rode load 355 at calibration 8.3-12.8x with a
   30% noise floor between IDENTICAL binaries, so its ratios are direction
   only and the record is marked walls-re-take-owed; the on-side readings
   (lazy/loop 0.98, eager/loop 1.56, vs off 1.73/2.20) point the way the
   splice plausibly lands in a quiet window. The take-bound and
   dormant-flag branches fold their field loads but keep their branch
   structure: constant propagation's loop regions start fresh by design
   and the bounds elision's counting law refuses compound conditions, so
   the specialized loop still pays the take-bound test the hand-rolled
   loop never spells.

## Measurement

Method (the house recipe, `lab/notes/wall-measurement-recipe.md`): three
self-contained programs under `lab/iterlazy/` — `eager.rho`
(`iter.sum(iter.map(iter.filter(xs, isEven), double))`), `lazy.rho`
(`iter.lazy(xs).filter(isEven).map(double).sum()`), `loop.rho` (the
hand-rolled `while`) — each filling 100k i32 from the shared LCG (`state =
state * 1664525 + 1013904223 mod 1000`) and answering the checksum of the
doubled evens (2503024; asserted equal across the spellings before anything
records, `live == 0` asserted per program). 3 untimed warm-ups, then 8
interleaved timed passes (each pass runs all three programs once), wall =
best pass, timed unit = instantiate + main (`lab/bench-run.mjs`'s shape).
Runner: `node lab/iterlazy/run.mjs`; committed record:
`lab/results/iter-lazy-trio.json`.

Machine honesty: the committed run never saw the quiet window (< 1.5 load);
it rode a load average of 7.17 (earlier runs of the same trio at
loads 19-36 answered the same ratios within noise — see the spread below), so
every wall number carries the loud-machine caveat the recipe prescribes; the
byte, page and live columns are exact and load-independent. The
interleaved-pass shape keeps the RATIOS the fairest thing available; re-run
`node lab/iterlazy/run.mjs` in a quiet window before quoting any of this as
current.

### The trio (the committed run, load 7.17)

| Spelling | Best wall (ms) | Module (B) | Peak pages | Live | Checksum |
|---|---:|---:|---:|---:|---:|
| eager (`map∘filter∘sum`) | 1.62 | 4653 | 24 | 0 | 2503024 |
| lazy (`lazy∘filter∘map∘sum`) | 1.24 | 5902 | 24 | 0 | 2503024 |
| loop (hand-rolled) | 0.54 | 3768 | 24 | 0 | 2503024 |

Ratios: lazy/loop 2.29, eager/loop 3.00, lazy/eager 0.76. Reproducibility:
six full runs of the trio across load 3.6-36 gave lazy/loop 2.2-2.9 and
lazy/loop never below 2.2 while lazy beat eager's wall in five of the six
runs — the ordering (loop < lazy < eager) was stable in every run. Peak pages
are the fill array's own footprint — the lazy pipeline adds ZERO pipeline
pages, the eager spelling's two intermediate arrays also hide inside the same
page step at this size (the memory audit's staircase law: ~1.6 MB of live fill
array dominates; the pipeline's transient 400 KB intermediates never cross a
step). Module bytes: the lazy program pays +1249 B over eager (+2134 over
loop) for the eleven methods' monomorphized copies.

### The isolation (what the ~2.3x is made of)

Same machine, same load band, same LCG fill; best of 8 interleaved passes:

| Program | Best wall (ms) | What it isolates |
|---|---:|---|
| fill only | 0.49 | the shared input generation |
| fill + fused loop, DIRECT named-fn calls | 0.51 | the loop body: the direct calls inline away entirely |
| fill + fused loop, fn-VALUE params | 1.04 | the two indirect calls per element: +0.53 ms over the direct-call twin |
| the lazy view (the trio's `lazy`) | 1.22 | iso-fused + the view's flags/limit/field loads: +0.18 ms |

Read: the hand-rolled loop is fast because its `isEven`/`double` are direct
named-fn calls that the compiler inlines into the body — the loop body
essentially vanishes next to the fill (0.51 vs 0.49). The lazy view's stages
are fn values by design (first-class fns are the std's whole vocabulary), and
the compiler indirect-calls those: +0.53 ms per 100k elements, which is
the bulk of the lazy-to-loop gap. The view's own machinery — presence flags,
the survivor-bound check, six field loads hoisted to locals — costs ~0.18 ms
on top of the pure fn-value twin, i.e. the view adds ~17% over what the same
calls cost without it. Both structural targets are met:
zero per-element allocations (same peak pages as the loop), and the call
count at the loop's own floor (one predicate + one transform per element —
the flags make the wraps install caller fns directly, so no wrapper ever
runs). The remaining wall gap is a COMPILER lever (design note 5 above), not
reachable from std.

## Files

- `std/iter.rho` — the `Lazy[T, U]` struct, `lazy`, `lazyMap`, the eleven
  methods; the unit header's EAGER OR LAZY and THE VIEW'S OWN LAW sections.
- `std/tests/iter_api.rho` — the lazy section, every answer beside an eager
  twin (`tools/std-tests-core.test.mjs` and claimcheck's `std-law/iter-unit-surface` pin
  the lines).
- `lab/iterlazy/{eager,lazy,loop}.rho` — the trio; `lab/iterlazy/run.mjs` —
  the runner (writes `lab/results/iter-lazy-trio.json`).
- `lab/results/iter-lazy-trio.json` — the committed record.
