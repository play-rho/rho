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

**The mission line** (the 0.4.0 window's own law): rho 0.4.0 is
**production-usable** — a first-line **wasm** language (plugins,
edge compute, serverless, browser components) whose **native**
binaries serve CLI and systems tools. The window's wasm-line and
native-line acceptance tables
([docs/roadmap/phase-w-0-4-register.md](docs/roadmap/phase-w-0-4-register.md))
are the release gate's last legs.

**The bench line, measured and said out loud (G1)** — same-task
benches (n-body, a json round-trip, a hash walk, a text-parse
walk), rho-built wasm under wasmtime vs rust-wasm vs hand-written
V8 JS, median of 3 on one dev host (2026-11-11; re-run with
`tools/bench_line.sh`; the tinygo column rides the release cut's
toolchain host):

| bench | rho-wasm | rust-wasm | v8 js |
| --- | ---: | ---: | ---: |
| n-body (500k steps) | 0.83s | 0.02s | 0.04s |
| json (20k records round-trip) | 0.40s | 0.01s | 0.02s |
| hash walk (400k puts+probes) | 0.11s | 0.02s | 0.04s |
| text parse (200k lines) | 0.15s | 0.05s | 0.09s |

**The honest sentence**: the time bars are MISSED at this tree —
rho-wasm runs 3x–40x rust-wasm and 1.7x–20x V8 JS on these
benches, so the "first-line wasm language" claim is DEMOTED for
0.4.0 (the register's downgrade clause); it returns when the bars
hold. What the bars never covered still stands: hello-wasm is
14,860 B raw / 3,258 B gzipped (bars: 15 KB / 8 KB), the kernel
floor 2,955 B under the pinned `-O` stage (bar: 3 KB), the RC
cost is measured per bench (the interpreter's `RHO_RC_COUNT`
probe: the json round-trip rides ~110M kernel retain/release
calls — the elision classes' own headroom), and the deterministic
toolchain, the sandbox lanes, and the method never depended on
the bars.

**Hello world** (the full path — build, run, wasm, native — is
[docs/getting-started.md](docs/getting-started.md); the examples
live in [examples/](examples/)):

```rho
fn main() -> i32 {
  printf("hello, world\n");
  return 0;
}
```

**Status: 0.3.0 released; the 0.4.0 window executing.** The
native line shipped (mac arm64 Mach-O ad-hoc codesigned; linux
arm64/amd64 static ELF over raw syscalls; the **native ring** —
the self compiler building itself a native binary that rebuilds
the corpus byte-identically), the debuggability register landed
with it (panic backtrace, DWARF line tables, lldb by name and by
line on the mac lane), and the 0.3.x tail closed the
weak-reference surface (`weak[T]` and the cycle-breakers,
W.weak), the payload-stamp law (W.paystamp), and the
`std.regex` package (Thompson NFA, no backtracking, captures,
find_all/replace_all). The **0.4.0 register** is executing
([docs/roadmap/phase-w-0-4-register.md](docs/roadmap/phase-w-0-4-register.md)):
associated types and `#[repr(C)]` landed whole, the decision
group is closed, and waves A–G carry the front-end window, the
error model, the Map migration, the native close, the user
surface, and the evidence line — see [RELEASE.md](RELEASE.md)
and [docs/production-plan.md](docs/production-plan.md), with the
phased roadmap that binds every implementation decision in
[TODO.md](TODO.md). The language law lives in `spec/`; the
zero-UB receipt is [docs/panics.md](docs/panics.md) and the
two-compiler evidence architecture is [docs/method.md](docs/method.md).

**Deterministic builds, said out loud:** same sources, same
toolchain, byte-identical artifacts — on every platform, every
time. Verify a release yourself: the `dist/` artifacts carry a
`SHA256SUMS` row each —

```sh
cd dist && shasum -a 256 -c SHA256SUMS
```

— and the build-twice procedure reproduces any of them from the
tag: check out the release commit, build the artifact twice
(`rho build libs/compiler/zz_selfcli.rho -g` for the wasm
module; the platform binaries through `make`), and byte-compare
the pair (`cmp`). The gate's determinism canaries keep the
promise continuously; the release cut re-mints `SHA256SUMS`
from the artifacts it ships.

## Layout

| path      | what                                                       |
| --------- | ---------------------------------------------------------- |
| `spec/`   | the language law: syntax, types, modules, formatting, spec |
| `docs/`   | development guide, ecosystem plan                          |
| `boot/`   | the C seed compiler (the trust root)                      |
| `std/`    | standard packages (io, collections, time, rand, fs, process, wasi, encoding, hash, json, utf8, regex, text, wasm, native) |
| `tests/`  | suites (lang/modsys/eq/print/…) + runners                  |
| `tools/`  | the gate, parity/fuzz legs, release + cross-runtime probes |
| `parity/` | differential manifests (boot vs self host surfaces)       |
| `libs/`   | the self-hosted compiler + its driver                      |

## License

MIT — see [LICENSE](LICENSE).
