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
every 0.1.0 program behaving identically under both. **0.2.x is the
production line** (additive only; its one carved-out breaking change
— the index tightening — is scheduled with 0.3.0). **0.3.0 is the
native backends**, 0.4.0 the breaking register (`spec.md §10` holds
the full ladder). Published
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
The manifest's `[native]` rows (D2e cut 3) declare native library
dependencies — `{ dylib = "path" }` (the file itself, referenced in
place) or `{ pc = "path.pc" }` (rho's generated metadata; the
soname row derives the library beside it) — never vendored, never
fetched; `rho pkg lock` pins them as `[[native]]` rows (soname +
sha256 over the content bytes) and `rho pkg build --target=native-*`
derives the build's `--dylib` rows from them, refusing by name when
a locked library's bytes moved (the hermetic-reconstruction law).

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

**The F6 seats (0.4.0)**: `references` and `rename` ride the
lexer's ident table — every IDENT token that spells the name,
exact, comments and strings never false-hit. The 0.4.0 scope is
SAME-DOCUMENT: `rename` demands a same-document declaration (the
edits are the doc's own); a name whose declaration lives outside
— an import, a prelude seat — REFUSES BY NAME with the
cross-package law (a rename never edits another package).
`documentSymbol` answers the document's own top-level seats
(function, struct, enum, constant) with LSP kinds. Cross-file
references ride the green-check binding walk when a consumer
asks; the honest same-document seat ships first.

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

## 4. Native backends (0.3.0)

**Goal.** A real rho program compiled to a real machine binary —
linux/amd64, linux/arm64 (static ELF, raw syscalls) and
arm64-darwin (Mach-O with ad-hoc codesign) — through the same
deterministic pipeline as the wasm target, with a differential leg
grading native output against the wasm/interp output for the same
program.

**Depends on.** The self-hosted compiler (green — the native
emitters are self-side only, which is why boot never grows a second
backend); rho-pkg (§1) for the `std.native…` components; and the
0.2.x counting law, because the native runtime's syscall floor is
where retain/release traffic becomes visible in a profile.

**Shape.** `libs/compiler/backends/native` holds the target
descriptors with calling conventions as data, the deterministic
linear-scan register allocator, the byte-level assembler with rel32
fixups, the integer instruction selectors for amd64 and arm64, and
the static ELF64 writer. What remains before any program can be
compiled at all is **Call** — the wasm kernel functions are not
native functions, so the native runtime needs its own tiny library
(exit + write first) — then floats, then the object formats'
remaining half (Mach-O, whose ad-hoc signature is a SHA-256 over
the linkedit), the `--target` driver wiring, and the differential
leg.

**Acceptance law.** The same corpus program compiled natively
produces the **same stdout and the same exit code** as under the wasm
target or boot's interpreter; the native build is as deterministic
as the wasm one (same input → byte-identical binary, target named in
the canary); every refusal the wasm path can produce is a refusal on
the native path (no narrower panic catalog); and boot never produces
a native binary. The ring gains a final step — self build → native
hello → ring child rebuilds the corpus — as a time-capped CI stage.
