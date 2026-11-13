# Compatible evolution — the integration contract

**Status**: registered 2026-11-13 under W.0.4.0g. This document governs
how new work joins rho without redefining programs users already wrote.
The version law remains in [`../spec/spec.md`](../spec/spec.md) §10.

## The closing invariant

**0.4.0 is the final planned source-breaking language window.** Before
that tag, a change to an existing valid program must be explicitly
registered in the 0.4.0 decision group and carry its migration evidence.
After the tag, language and standard-library growth must preserve the
source and observable behavior of valid programs.

There is no routine 0.5, 1.0, or later "breaking cleanup" escape hatch.
If a desired change is incompatible after 0.4.0, it does not land as an
ordinary rho update. The defect carve-out below is the only exception.

Compatibility does not mean identical product bytes across different
compiler versions. The determinism promise is narrower: the same sources,
declared external inputs, and pinned toolchain produce identical bytes.
An optimization may change artifact bytes without changing behavior.

## The compatibility surface

| Surface | Stable requirement after 0.4.0 |
| --- | --- |
| Source | A previously valid program remains valid with the same types and evaluation semantics |
| Standard library | Existing functions keep their signatures, result channels, ownership, and failure behavior |
| CLI | Existing invocations and defaults keep their meaning; new flags must not change a flag-free build |
| Native C ABI | Published layouts, symbols, calling conventions, callbacks, and ownership contracts remain stable |
| Wasm boundary | Existing WASI/import/export interfaces keep working; component bindings are additive |
| Packages | Existing dependency graphs resolve compatibly under the declared version policy |
| Diagnostics | Text may improve; a documented stable error code, once assigned, keeps its meaning |
| Reproducibility | Pinned inputs and toolchain remain byte-reproducible; cross-version byte identity is not promised |

Internal caches, IR dumps, and compiler-private formats are not stable
unless explicitly published. Public rho object layouts exposed through C
are part of the C ABI and cannot be reclassified as private afterward.

## Additive is a hypothesis, not a proof

The following changes still require a compatibility review:

- a new keyword or contextual keyword;
- a new method on an existing type;
- a new overload, trait impl, default trait member, or re-export;
- a new prelude name;
- a new default build parameter or target capability;
- a new lint that refuses rather than advises;
- a new linker input or host import on an existing target.

They can alter name resolution, method selection, trait satisfaction,
cache keys, or previously valid builds. New modules and new free
functions are usually safer, but still need collision and resolution
analysis. The review must include at least one program valid before the
change and one program that uses the new capability.

## The decision deadline

Some improvements cannot be made compatibly after 0.4.0. They must be
accepted, rejected, or explicitly retained as-is before the release cut:

| Decision | Why it has a deadline |
| --- | --- |
| Struct reference/value semantics | Changing assignment or parameter behavior changes valid programs |
| Slice/string copy and view semantics | Changing `s[a..b]` or `a[lo..hi]` changes allocation, aliasing, and output |
| `mut` receiver/parameter behavior | Permission and store behavior are observable |
| Eq/Hash and mutable Map keys | Adding a new refusal to a valid key type is breaking; leaving it preserves the invariant hole |
| Public error signatures | Replacing `Result[T, string]` or `Result[bool, string]` changes callers |
| Panic, Drop, and main behavior | Process/component outcome and cleanup are observable |
| Extern grammar and C representation | Existing declarations and published layouts cannot be repurposed |
| Name-resolution and visibility rules | A new resolution winner changes existing source meaning |

The design deadline does not authorize an unreviewed rewrite. The value
model RFC in [`design/value-model.md`](design/value-model.md) must decide
each row, including an explicit "retain current behavior" decision where
that is the better answer. Once 0.4.0 ships, later work uses new additive
surface rather than redefining the retained behavior.

## Compatible integration paths

1. **New target or host binding**: add it without changing an existing
   target's imports, ABI, defaults, or output.
2. **New module**: put a genuinely new capability in a new namespace;
   audit package resolution and re-exports.
3. **New wrapper API**: preserve the old entry point and add a structured
   alternative only when the old behavior is coherent enough to keep.
   Do not use this path to preserve a known design defect through 0.4.
4. **New type**: represent a new ownership/view/domain concept without
   changing an existing type's meaning. Any new grammar must be registered
   before the syntax window closes.
5. **Optimization**: preserve observable behavior and validate allocation,
   panic, and resource-limit edges as well as ordinary output.
6. **Tooling**: add flags, diagnostics, and host generators with defaults
   that leave existing invocations unchanged.

## The defect carve-out is narrow

A correction may change an outcome only when the old outcome was never a
legal result: a miscompiled module, an impossible value, memory unsafe
behavior in the safe subset, or a silently wrong answer contradicted by
the existing specification. The correction must name the impossible old
result and pin the defined new one on both compilers.

Performance, aesthetics, API consistency, and "the old design was a
mistake" are not defects under this carve-out. They belong to the 0.4.0
decision window or to additive surface.

## Docs-first integration procedure

Every proposal follows one path, with no spec/implementation leapfrogging:

1. **Problem and user story**: name the production task and the code smell
   or missing capability, with a concrete source example.
2. **Compatibility classification**: identify every existing valid program,
   API, ABI, CLI invocation, and package-resolution rule touched.
3. **RFC placement**: unresolved semantics live under `docs/design/`, not in
   the normative spec. The RFC states options, trade-offs, and a decision
   deadline.
4. **Roadmap registration**: the owning phase file carries the slices and
   acceptance; `TODO.md` links the row. Release blockers are named as such.
5. **Syntax and conformance registration**: grammar work updates
   `spec/syntax.md` §9 and the conformance map before implementation.
6. **Specification**: only an accepted design becomes law. Existing valid
   behavior is never silently edited to match an implementation.
7. **Implementation evidence**: both compilers, parity, formatter, runtime,
   ABI, and migration rows required by the owning phase land together.
8. **Public documentation and release**: README, guides, API docs, and the
   release notes describe only behavior that actually shipped.

## Release-blocker discipline

The 0.4.0 no-partial-landing rule does not mean that every unfinished row
can move to 0.5. A row marked release-blocking must land whole, or the
release must be delayed or its public mission narrowed. Native C ABI,
core value/view decisions, public error behavior, and compatibility
registration are release-blocking.

Deferrable rows must state why every workload advertised by the release
still has a complete path. "Small" is not an acceptable reason to defer a
capability on which the advertised workloads depend.
