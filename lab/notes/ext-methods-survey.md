# Extension methods — the capability survey (2026-12-26)

The `ext` block landed 2026-12-23 with the generic-methods work. A repo-wide
grep finds zero uses in `std` and the published libraries, and the ndarray
package's core-spine refactor — which split the array type's
element-independent half into a sibling module — concluded it could not ride
`ext` and spelled free generic functions instead. This note records what the
mechanism can and cannot express today, measured with compile-and-run probes
(small three-module programs through the real pipeline), so the next design
that reaches for it starts from the measured boundary instead of re-deriving
it.

## The boundary, measured

Every row below is a small program that compiled (or refused) exactly as
stated; the probes live in the compiler suite's multi-file leg where a row
pins a law the spec now teaches.

**What works.**

- Same module. An `ext` block beside the type's own impl compiles and
  dispatches; its methods may call the type's inherent methods and each other.
  Note, though, that two ordinary `impl` blocks for one type in one module are
  already legal — a same-module ext block is organizationally redundant.
- The importer's side. A program that imports a library type may write an
  `ext` block over it, and the added methods dispatch at the importer's call
  sites. This is the one shape nothing else on the surface spells: an inherent
  impl refuses outside the type's module, by name.
- Generic headers. `ext[T] pkg.Pair[T]` over a qualified generic target
  works; methods may declare type parameters of their own (inferred at the
  call); `mut self` receivers mutate through the ordinary mut-call place law;
  an ext method bound to a value (`let f = p.method;`) captures its receiver
  like any bound method.
- Resolution order. The type's own methods win (an ext cannot shadow one —
  the block refuses instead); an ext method outranks the imported-unit sugar
  (`s.g()` resolves the ext method even where an imported module also spells
  a free `g(s)` taking the receiver; the free fn stays reachable qualified).
- The owner may call back. The type's own module can call an ext method
  declared in a sibling module that imports it — the dispatch finds the
  method through the type, without an import in the owner.

**What does not work — the two laws that decide every library design.**

- The edge is one-way. The ext module must import the type's module to spell
  the target; the type's module can never import the ext module back (circular
  imports refuse, naming the chain). So a package cannot have it both ways:
  the moment the owner needs the sibling's free functions by name, the
  combination is a cycle and refuses outright.
- The block exists only where its module loads. An ext block in a module
  nobody imports contributes nothing — the methods do not exist, and calls
  naming them refuse with the plain no-method error, including calls inside
  the type's own module. A package that split its type across modules with
  `ext` would only work for users who import the spine module; import just
  the type's module and the package's own methods stop compiling. No package
  can ship that contract.

## The ndarray conclusion, restated

The refactor's conclusion holds, and the probes sharpen why: it is not the
import cycle alone (the owner can call ext methods without importing the
ext module), it is self-containment. A library's modules must work when a
user imports any one of them; an ext-based spine breaks that, whichever way
the imports spell. Free generic functions over shapes and flat arrays —
what landed — are the form that survives, and `std`'s own cross-type
combinators (the lazy view's free zip/flatten) made the same choice before.

## What a usable package-spine design would need

If the owner-callable cross-module shape is ever wanted for real, one of
these has to hold:

- A package-level load law — the package's modules load together, so a
  sibling's ext block is always present for the owner's calls. This is a
  packaging change, not a checker tweak, and it widens every compile to the
  package's whole source.
- Or an owner-visible ext surface — the checker consults ext blocks of
  modules in the same package without an import edge, keeping the graph
  acyclic while the owner's calls resolve. This reintroduces the
  cross-module reading the impl-ownership law was written to avoid (the
  reader of one module would no longer resolve every method call from the
  type's own source).
- Or nothing: the honest reading of the probes is that the current surface
  already answers the need that has a customer — a program making an
  imported library type fluent for itself. The package-internal shape has
  never had a use the free functions did not serve better.

## Where this leaves the mechanism

Alive and honest: the spec's extension-methods section now states the
boundary (the one-way edge, the load law, the program-wide dispatch, the
receivers, the resolution order), and the compiler suite pins the three
behaviors a reader would otherwise have to probe for. Nothing in the
shipped packages adopted `ext` — every candidate site reduced either to a
second impl block (no win) or to the self-containment trap (real loss) —
and that absence is the design's answer until a program-shaped user shows
up, not a gap awaiting adoption.
