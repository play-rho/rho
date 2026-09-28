# rho — the ecosystem workstream

The language law and the roadmap live in [TODO.md](../TODO.md). This
file carries the products that surround the toolchain — the package
manager, the LSP, the editor/site plugins — each with goal,
dependencies, shape, and acceptance law. Nothing here starts before
its dependencies close.

**Version policy.** 0.1.0 tags when boot is complete and freezes
the language surface. 0.1.x is standard-library completion only —
additive; boot takes bug fixes and std's kernel-mechanism surface,
never language law. 0.2.0 is self-hosting: the compiler rewritten in
strictly 0.1.0 rho, compiled by boot to one wasm module, with
`rho-boot` released prebuilt for darwin/aarch64, linux/arm64, and
linux/amd64 (macOS is aarch64-only). boot then retires to the
reference compiler and trust root; language evolution (0.2+) happens
only on the self-hosted compiler, and the differential floor keeps
every 0.1.0 program behaving identically under both. Published
artifacts *of* the toolchain carry their own independent semver; a
package release never retags the compiler, and every artifact pins
the exact compiler generation it was built from.

## 1. rho-pkg

**Goal.** Package management over the module system's own package
law: a package is a directory behind a `lib.rho` facade; `std` stays
reserved.

**Depends on.** Phase H green (0.2.x) — 0.1.x is standard-library
completion only (spec §10). The verbs fetch, pin, and lay out trees
that `rho build` already consumes.

**Shape.** `rho pkg init|add|install|lock|vendor|build` (+ the
`rho-pkg` binary alias): a `rho.toml` manifest, a deterministic
lockfile, vendored path and git dependencies under `vendor/`.
Installed packages are vendored in-tree — the bootstrap chain builds
from vendored sources only; a gate run never touches a network.

**Acceptance law.** Add/install/lock/vendor round-trips on a
multi-package fixture tree; same input → byte-identical lockfile;
refusals (unknown dep, dependency cycle, `std` collision) are named
diagnostics with exit 2.

## 2. LSP

**Goal.** Diagnostics, hover, go-to-definition, completion, format —
one language service, many editors — plus style hints (a `mut` view
never written through is a hint, never an error).

**Depends on.** The frozen grammar (0.1.0) and the 0.2.x window
(0.1.x is stdlib-only, spec §10): an LSP on a moving grammar is
rework as a service.

**Shape.** A server wrapping the compiler's check layer (the same
code the CLI uses, not a second checker), each request time-capped.

**Acceptance law.** Diagnostics byte-identical to `rho check` over
the corpus; a hung or crashed server degrades to no-LSP, never to
wrong answers.

## 3. Editor and site plugins

**Goal.** `prettier-plugin-rho` (canonical formatting without the
CLI) and `vite-plugin-rho` (`.rho` → wasm in dev/build) — thin
clients that embed one compiler generation, never second
implementations.

**Depends on.** The frozen fmt surface (fixpoint-stable) and the
wasm asset pipeline respectively.

**Acceptance law.** Formatting every corpus program through a plugin
is byte-identical to `rho fmt`; compiled wasm is byte-identical to
the CLI's for the same flags; each release pins the embedded
compiler generation.
