# rho

A small, hand-forged systems language. One binary toolchain,
reference-counted memory, **zero undefined behavior**, deterministic
compilation.

The core promise: every violation is a defined panic, every corner of
the language is specified. Struct types are **non-null references** —
there is no `new`, no pointer type former, no dereference. Equality
is **Eq everywhere** (slotwise defaults, home-module impls replace
them); addresses are never observable and there is no built-in
identity comparison — object identity, when needed, is a unique-id
field with an Eq impl. `mut` is a declaration-site view on handle bindings.
`boot` — the seed compiler written in C — compiles rho to
**wasm32-wasi** (the only 0.1.0 backend) and runs it in its own
in-process interpreter. When boot is done the language surface
freezes at 0.1.0; 0.1.x grows only the standard library; 0.2.0
self-hosts — the compiler rewritten in rho and compiled by boot to
one wasm module — and releases `rho-boot` prebuilt for
darwin/aarch64, linux/arm64, and linux/amd64. Later, the package
manager `rho-pkg` lands, then the LSP and editor/site plugins, and
then — as the **0.3.0** release — the native backends join as
std-library components (the breaking register follows as 0.4.0).

**Status: 0.2.2 released.** The self-hosting ring is closed (the
compiler rewritten in rho, compiled by boot; mirror → child →
grandchild byte-identical) and `rho-boot` ships prebuilt for
darwin/aarch64, linux/arm64, and linux/amd64. The 0.2.x production
line's first two waves are in — the production floor (`for`-in,
`?`, host FFI via the extern route, `unsafe` + intrinsics, escape
analysis, the fmt layout law) and the library/kernel wave (the
`usize` index **law** — `type-system.md` §20, with the index
tightening itself scheduled for 0.3.0 — plus the full
`std.collections`/`encoding`/`hash` surface and
`std.fs`/`process`/`wasi` over WASI syscalls) — see
[RELEASE.md](RELEASE.md) and
[docs/production-plan.md](docs/production-plan.md)
(additive only) — with the phased roadmap that binds every
implementation decision in [TODO.md](TODO.md). The language law
lives in `spec/`.

## Layout

| path      | what                                                       |
| --------- | ---------------------------------------------------------- |
| `spec/`   | the language law: syntax, types, modules, formatting, spec |
| `docs/`   | development guide, ecosystem plan                          |
| `boot/`   | the C seed compiler (the trust root)                      |
| `std/`    | standard packages (io, collections, time, rand, fs, process, wasi, encoding, hash, json, utf8, wasm) |
| `tests/`  | suites (lang/modsys/eq/print/…) + runners                  |
| `tools/`  | the gate, parity/fuzz legs, release + cross-runtime probes |
| `parity/` | differential manifests (boot vs self host surfaces)       |
| `libs/`   | the self-hosted compiler + its driver                      |

## License

MIT — see [LICENSE](LICENSE).
