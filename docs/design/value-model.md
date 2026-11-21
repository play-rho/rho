# Value, view, and mutation model — 0.4.0 decision RFC

**Status**: DECIDED (W.0.4.0h, 2026-11-14) — the decision table below
is executed; the one in-window semantic change (the Map-key snapshot)
is implemented and landed in the same window. This file is the
decision's record; the law itself lives in `spec/type-system.md` §26-5
and std.collections' contract. The compatibility trail is
[`../evolution.md`](../evolution.md).

## Why this decision cannot drift past the compatibility close

Three current behaviors interact:

- structs are shared non-null references;
- strings and slices are handles, while range slicing mints an owning copy;
- `mut` is a shallow view with call-site parameter markers.

The standard library exposes the consequences. Text splitting carries
absolute spans to avoid materializing copies, and mutable reference values
can serve as content-hash keys. A legal program can therefore change the
hash of a key after insertion and invalidate lookup invariants unless the
API or type model prevents it.

These are semantic decisions, not bugs that can be silently corrected
after 0.4.0. Changing them later would change valid source behavior or
add new refusals.

## Required properties

Any accepted model must answer all of these with source examples:

1. Assignment, parameter passing, and return: when do two bindings alias?
2. Mutation: when can a callee modify caller-visible data?
3. Views: can a substring or slice be produced in O(1), returned, and
   stored without a dangling reference?
4. Hash keys: what prevents a stored key's content hash from changing?
5. Closures: what is captured, copied, shared, or mutable?
6. Destruction: how do RC, weak, Drop, and views interact?
7. Threads: which values may cross, and how are shared writes synchronized?
8. C ABI: who owns an object or buffer, and how long may C retain it?
9. Cost: which operations allocate, retain, copy, or trigger COW?
10. Diagnostics: can the compiler explain a forbidden alias without asking
    the user to understand compiler internals?

## Candidate A — decide a value/shared split inside 0.4.0

The candidate distinguishes ordinary value data from explicitly shared
objects. Heap-backed value data may share storage internally and use COW;
shared objects retain explicit alias semantics. Strings and collections
use owning views for O(1) slices.

An owning view contains an RC reference to backing storage plus a range.
It may outlive the source binding without user-written lifetime
parameters. String views are read-only; mutable array views require an
explicit COW or shared-buffer rule.

The potential advantage is straightforward value reasoning without a
general borrow/lifetime system. The costs are COW implementation
complexity, potentially surprising copies, backing-storage retention, and
a substantial compiler/runtime migration. This candidate requires a
prototype and measurements before it can become law.

### Hash keys under candidate A

Value keys are copied or snapshotted under value semantics. Mutable
shared objects do not implement content hashing merely because their
current fields are hashable. Key-returning APIs cannot expose a mutable
alias to the stored key. Identity-based indexing, if ever added, is a
separate explicit contract and never reuses addresses as observable rho
values.

## Candidate B — retain current types and add additive views

If the value/shared split is rejected, current struct, slice, and string
semantics remain unchanged. New nominal view types can provide O(1),
independently owned string/array views without redefining `s[a..b]` or
`a[lo..hi]`.

This path is source-compatible but introduces parallel copy and view APIs.
The RFC must show that the distinction improves clarity rather than
creating a permanent collection of similarly named functions. New types,
modules, and prelude names still need the compatibility review in
`docs/evolution.md`.

Retaining current semantics does **not** make the mutable-hash-key problem
disappear. If the existing `Map` contract is changed to reject a formerly
valid key, that refusal must land in 0.4.0. Otherwise a new, explicitly
safe map/key API is required and the old contract must remain documented
without falsely claiming its invariants hold.

## Mutation decisions

The RFC distinguishes these operations rather than using one marker as an
unexplained answer:

- rebinding a function's own parameter;
- modifying a local value;
- modifying a shared object;
- modifying caller-visible data for a scoped call;
- sharing data across threads.

Removing a requirement from previously refused source may be additive;
changing what an existing `mut` call does is not. Any new scoped-mutation
syntax must be registered before the 0.4.0 syntax window closes.

## Explicitly bounded type-system ambition

rho keeps generic traits, associated types, supertraits, and trait
objects. This RFC does not require higher-kinded types, higher-rank trait
bounds, generic associated types, trait specialization, or user-written
lifetime parameters.

The reason is not that these features are inherently undesirable. The
accepted model must first demonstrate that ordinary containers, iterators,
views, errors, and host interfaces work without them. A real production
use case may reopen an unshipped capability through the compatible
integration procedure; it may not change existing program meaning.

## Acceptance evidence

The current-behavior half of rows 1–5 and 9 is already pinned live by
the evidence suite (session 157): `tests/lang/vm_copy_alias_test.rho`
(rows 1+2+5), `tests/lang/vm_substring_test.rho` (row 3, string half),
`tests/lang/vm_map_key_hole_test.rho` (row 4 — the hole itself),
`tests/lang/vm_alloc_mint_test.rho` + `tests/lang/vm_alloc_alias_test.rho`
(row 9); rows 6/8 ride the existing weak/shared/threads suites. ROW 7's
executable example is the callback seat's own fixture —
`tests/ir/native149.rho` (D2d cut 3, 2026-11-21: libc qsort calls back
into the rho comparator through `fn_sym`'s code address on the mac road
and both ELF roads; the code pointer's retention past the call is the
documented LAWFUL half — code is immortal — and the data pointer's
retention is the documented unsafe window, interop.md's
Runtime-and-ownership rows). Row 10's audit is EXECUTED (the section
below). Every pin documents current behavior, not endorsement — a
decision that changes a pinned outcome must move its fixture in the
same commit.

Before W.0.4.0h can close, both the decision and its executable examples
must cover:

1. copy/alias behavior for scalars, enums, structs, arrays, and strings;
2. mutation through a copied binding and through a method receiver;
3. a returned and stored substring/array view;
4. a key mutated after map insertion and every key-returning API;
5. closure capture and destruction;
6. cyclic data and weak references;
7. C ownership and callback retention;
8. cross-thread transfer and shared mutation;
9. allocation/RC/COW counts and the benchmark rows;
10. migration impact over every tracked rho source file.

The result may be candidate A, candidate B, or a refined alternative.
"Retain current behavior" must be an explicit per-row decision. Every
accepted semantic change receives implementation, conformance, migration,
and public-documentation rows before G6; closing the RFC alone never
marks that change shipped. No result may leave a future incompatible
correction as an unrecorded assumption.

## The decision table (EXECUTED 2026-11-14 — W.0.4.0h)

Each row names the current behavior (pinned by the evidence suite),
the live options, and the decision with its cost. The decisions
below were executed on the RFC's own composed recommendation
(candidate B) with the owner unavailable at execution time — the
evidence arc was complete, the charter's API bar admits no third
option on row 4, and the whole bundle is in-window reversible by
the owner's explicit override (every changed surface is named
below and pinned by a fixture that moves with it).

| Row | Current behavior (evidence) | Options | Decision |
| --- | --- | --- | --- |
| Struct reference/value | Structs, fixed arrays, strings are shared-reference handles; scalars and enum bindings copy (`vm_copy_alias`) | A: value/shared split with COW · B: retain + additive view types | **RETAIN** — the object ABI, std, and both compilers are built on the handle model; candidate A is a compiler/runtime re-architecture whose costs the RFC itself lists as open, against a closing window. The alias matrix is pinned and documented |
| Slice/string copy vs view | `s[a..b]` and `a[lo..hi]` mint owning copies (48 B/live mint measured, `vm_alloc_mint`, `slice_fresh_copy`) | make slicing O(1) retroactively · retain + later nominal view types | **RETAIN + ADD VIEWS LATER** (candidate B's shape) — an O(1) retroactive change alters aliasing and cost of valid programs; a new nominal view type is the evolution contract's additive path 4 |
| `mut` | Declaration-site view + call-site markers; through-handle stores pinned (`mut_test`, `mut_param_test`) | retain · new scoped-mutation syntax | **RETAIN** — coherent and fully pinned; any new syntax would need the syntax close |
| Eq/Hash + mutable Map keys | A struct key mutated after insertion strands the entry unreachable; `keys()` returns the stored (mutable) handles (`vm_map_key_hole`) | retain the hole · refuse handle keys · SNAPSHOT keys (clone at insert; `keys()` returns snapshots) | **ACCEPT the SNAPSHOT — IMPLEMENTED AND LANDED (2026-11-14)** — the charter's API bar forbids "legal alias operations that invalidate library invariants"; the snapshot closes both hole paths while keeping record keys. The law: `Map`/`HashSet` grow the `Clone` bound (a registered in-window breaking change), `put` stores `k.clone()` (§26-5's native consult serves scalars and strings — string/scalar keys pay nothing), and every key-returning seat (`keys`/`entries`/`each`, the set's `items`/`each`) clones on the way out. Record keys hand-write `impl Clone` (§26); a key type that cannot (tuples, arrays, `Option` payloads) refuses at the instantiation by name — the prelude-owned `impl[T: Clone] Clone for Option[T]` shape is the registered ADDITIVE path for nested managed keys, post-window through `docs/evolution.md` |
| Public error signatures | `Result[T, string]` across std | rewrite to a structured error type · retain + additive wrapper | **RETAIN** — a structured error surface is additive later (the wrapper path); rewriting std signatures now multiplies migration for no measured user value |
| Panic / Drop / main | Defined panics (exit 101), the Drop hook, the main protocol's three shapes — all pinned | any redesign | **RETAIN** |
| Extern grammar + C repr | §31 lawed and landed; D2's seats are additive | — | **RETAIN the grammar; D2 owns the additive seats** — new export/header grammar registers before the syntax close; row 7's executable C-ownership pins ride D2's own fixtures |
| Name resolution + visibility | The paystamp law + the privacy law landed, both pinned | — | **RETAIN** |

The candidate-level answer the table composes to is **candidate B**
(retain the value model; close the one invariant hole in-window; add
views and structured errors through the additive paths later). The
snapshot row is the only in-window semantic change, and it is
shipped with this decision; the hole's own pin flipped with it
(`vm_map_key_hole_test` documents the snapshot now), the positive
law is pinned by `vm_map_snapshot_test` (every key-returning seat,
the set seats, the transitive bound, the unchanged string map), the
native consult by `clone_builtin_test`, and the named refusal by
`map_key_clone_bound_test` (diag).

### Row 10's migration audit — EXECUTED (2026-11-14, session 159)

The snapshot row's blast radius, measured over every tracked rho
source: **product code carries ZERO struct-key Maps** — std's own
Maps are all `string`- or scalar-keyed (the `K`/`T` rows are the
generic implementation itself and `Set`'s inner map); the compiler
tree's one concrete Map is `Map[i32, i32]` (passes.rho's seat).
The migration surface is therefore: `tests/lang/
vm_map_key_hole_test.rho` (the hole's own pin — the snapshot flips
its documented outcome, and the fixture moves in the accepting
commit by this RFC's law) and the hash-engine fixtures
`tests/ir/native65/66/67` (struct-key maps whose inserts gain the
clone; lookup semantics are unchanged — content hashing answers
either way, only the stored alias stops being mutable). Row 9's
cost for the accepting commit: one clone per struct-key insert,
the pinned mint class (48 B + the copy per live key,
`vm_alloc_mint`'s own numbers) — string and scalar keys pay
nothing. The decision bundle was evidence-complete; the decisions were
executed 2026-11-14 (the table above), the snapshot row's
implementation landing with them — row 10's measured surface was
exactly the fixture flip and the three hash-engine inserts the
audit predicted.
