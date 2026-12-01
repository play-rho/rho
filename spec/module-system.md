# rho module system — the law

## 1. One file, one module

Every `.rho` file is a module named by its file stem. Declarations
inside a module see each other in any order.

## 2. Lookup

A dotted `use a.b.c;` resolves against **two bases, in order**:

1. the directory of the file containing the `use` (the user's base);
2. the directory of the entry file (the entry's base).

A segment resolves to a file `a.rho` or a directory `a/` under a
base; the next segment descends the same way. The first base that
matches wins; the user's base shadows the entry's.

The first segment `std` is reserved: it resolves against the
in-repo `std/` directory (§7), never against the two bases.

**Module or item.** The final segment resolves as a module (file or
directory) first; only when no module matches may it bind a
**public item** of the module it lands in — the binding is the item
itself, used unqualified, under its own name or the `as` name. A
final segment matching both a module and an item is an ambiguity
error naming both. An import binding that collides with a local
declaration — or two import bindings of one name — is a compile
error naming both. **A duplicate is a collision**: two `use` lines
that bind one name refuse even when their target and alias are
identical. A repeated import is a mistake to delete, never a
silent no-op (lawed 2026-11-24; LANDED 2026-11-28, session 200, row W.R19
A8 — the 42 tracked files that carried such a line were cleaned in
the same landing). Item bindings never cross a package boundary: a
package's items are reachable from outside only qualified through
its facade (§4). `use geom.{a, b as c};` expands to one plain `use`
per item, each resolved by these rules.

## 3. Exactly one real body

A module name must have exactly one real body. If both `lib.rho` and
`x.rho` could serve — concretely, a directory `foo/` containing
`lib.rho` while the same lookup scope offers `foo.rho`, or a
package facade colliding with an identically-named file module —
the `use` is an **ambiguity error** naming both paths.

## 4. Packages

A **package** is a directory behind a `lib.rho` facade.

- `use geom;` where `geom/` contains `lib.rho` imports the facade:
  the public items of `lib.rho` (its own `pub` items plus its
  `pub use` re-exports) are bound under the name `geom`.
- Interior files of a package are **package-private**: importable
  by the facade and by sibling files inside the package, never from
  outside.
- Subpackages (`geom/units/` with its own `lib.rho`) are closed
  from the outside: `use geom.units;` is legal, `use
  geom.units.inner;` is not.
- A plain file module inside a package directory is imported by its
  dotted path from within the package (`use web.strs;`).
- Plain item-level imports stop at the facade: from outside, a
  package's items are reachable only qualified through the facade
  binding. The facade is the package's whole public surface.

## 5. Visibility

Two tiers: **pub** (visible to importers, re-exportable) and
**private** (visible inside the module). Functions, structs, enums,
traits, consts, and impls may be `pub`. Statics are always module
private (global state never crosses modules). `main` is reserved in
the root module: `fn main` must exist in the entry file; a `main`
anywhere else is an error.

**main's return protocol** (W.0.4.0c, lawed 0.4.0; B3 lands the
implementation): `fn main` returns `()` — the process exits 0 —
or `i32` — the process exit code — or `Result[(), E]` with
`E: Error` (B1's trait): an `Err` result prints `error: ` followed
by the error's `{:?}` text to stderr and exits 1. Every other
return type refuses at check, both compilers, one text — the
u8-returning shape compiles today, riding the i32 lane, and
exits its raw value (the probe's own witness: `-> u8` exits 7);
that hole closes with this law. Before 0.4.0 the entry's return
semantics were never lawed (the emitter's "main returns a
non-i32" backstop guard retires with the law).

**Fields are package-private by default; `pub` is the opt-out** —
`field := 'pub'? ident ':' type` (`syntax.md` §struct). A bare field
is touchable (read, write, literal naming, pattern binding) only
inside the declaring package's directory tree; a `pub` field is
visible wherever the struct is. `type-system.md` §29 names the law
and its four refusal lanes. Before 0.3.0 the modifier seat did not
exist and every field was public and frozen — the sizing fact behind
`TODO.md` N1.0 slice 11b (`Vec.n: i32` → `usize` reached every
importer; the "make the field private first" migration that note
called unavailable became the law itself with 0.3.0).

## 6. `pub use` — the four forms

Legal only in a facade (`lib.rho`):

| form                     | effect                                        |
| ------------------------ | --------------------------------------------- |
| `pub use sub;`           | bind submodule/package `sub` under the facade |
| `pub use sub.name;`      | bind one public item `name` from `sub`        |
| `pub use sub.name as n;` | bind one item, renamed                        |
| `pub use sub.*;`         | flatten: bind every public item of `sub`      |

Plain `use` bindings are private: an importer does not see what a
module imported. Only `pub use` in a facade publishes outward — the
re-export monopoly.

## 7. `std` — the reserved directory

`std` is the reserved in-repo directory of standard packages.
`use std.io;` resolves by the single rule: first segment `std` → the
reserved directory; the remaining segments resolve inside it as
§2–§4 (packages with facades, or file modules one level deep).
Nothing outside `std/` may be named `std`. The bootstrap chain
vendors in-tree packages only — a gate run never touches a network.

## 8. Method placement, orphan rules, and coherence

Ordinary methods may be defined in any module. A trait impl is
legal only when its trait **or** its target type is declared in the
impl's own package (**the orphan law**); a foreign trait on a
foreign type refuses by name. The orphan law governs placement,
not visibility: a legal impl must still be visible to callers that
use it.

One fully substituted `(trait, type)` pair has exactly **one** impl
in the whole program. A second hand-written or derived impl is an
error at its own declaration, not an ambiguity deferred until a
call site sees both (lawed 2026-11-24; LANDED WHOLE 2026-11-29,
session 203, row W.R19 B7). Operator traits and the other sealed traits keep their
stricter home-module rules (`type-system.md` §15, §24–§26, §28.2);
those rules further restrict the placement allowed here.

## 9. Root-file constants

Root-file `const`s (the entry module's) are implicitly `pub` and
visible in every module without `use` — prelude status (`spec.md`
§6 for the build-parameter law). Shadowing a root const (by a
module-level const or a local) is an error. Beyond root consts,
modules see only what they `use` — and that reach holds in const
initializers too: a comptime initializer
may read another module's consts through its bindings; cycles and
unresolvable initializers are the comptime law's compile error
(`type-system.md` §2).
