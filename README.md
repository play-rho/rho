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
**wasm32/wasi** (the only 0.1.0 backend) and runs it in its own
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
edge compute, serverless, browser components) whose **native** line
serves CLI and systems tools AND libraries with a stable C ABI. The
product bet is not "Rust with different spelling": it is a small but
complete, low-ceremony language that is easy to build, embed, and
reason about. [The product charter](docs/product-charter.md) records
the user-facing comparison and supported product shapes.

The window's wasm-line and native-line acceptance tables
([docs/roadmap/phase-w-0-4-register.md](docs/roadmap/phase-w-0-4-register.md))
are the release gate's last legs. **0.4.0 is the final planned
source-breaking language window**; later growth follows the
[compatible-evolution contract](docs/evolution.md), with release
blockers distinguished from capabilities that can safely arrive later.

**The bench line, measured and said out loud (G1)** — same-task
benches (n-body, a json round-trip, a hash walk, a text-parse
walk), rho-built wasm under wasmtime vs rust-wasm vs hand-written
V8 JS, median of 7 on one dev host, one clock for every column
(2026-12-01, the post-P5-cut-2 re-take — the fill's word lane
landed between the 2026-11-30 table and this one; two consecutive
takes agreed within noise at the host's settled load — the same
convention the 2026-11-11 table rode; re-run with
`tools/bench_line.sh`; the tinygo column rides the release cut's
toolchain host). One build convention holds both wasm columns —
an optimized rho timed against an unoptimized rust is not a
measurement: rho carries the pinned `-O` stage (wasm-opt 125,
`-O3 --enable-multivalue --enable-nontrapping-float-to-int`), the
rust twin gets `rustc --target wasm32-wasip1 -O` and then the same
binaryen flags by hand (rustc's wasm backend carries no binaryen),
and the V8 column is node's own JIT:

| bench | rho-wasm | rust-wasm | v8 js | rho/rust |
| --- | ---: | ---: | ---: | ---: |
| n-body (500k steps) | 27.8ms | 24.0ms | 40.4ms | 1.2x |
| json (20k records round-trip) | 33.7ms | 28.1ms | 25.9ms | 1.2x |
| hash walk (400k puts+probes) | 29.1ms | 20.2ms | 44.5ms | 1.4x |
| text parse (200k lines) | 51.4ms | 46.9ms | 86.5ms | 1.1x |

The script also prints every column's checksum — the same-task
guard, so a twin that stops doing the work shows up as a mismatch
and not as a flattering ratio. All four rows agree: n-body prints
147,502,321.568196 in all three columns (the row drifted until
the `f64_sqrt` builtin landed — its 24-iteration Newton-Raphson
was not the IEEE-exact native root, so the sums differed in the
last digits), the hash walk prints 79,999,800,000/400,000 and the
text parse 20,099,800,000/200,000, and one difference remains and
it is honest: rho's json document is longer, because its f64 text
renders an integral value as `3.0` (895,711 bytes against the
twins' 815,711; the sums agree, 959,289).

**The honest sentence**: the ≤1.5x-rust bars now HOLD on all four
benches at this tree (the 2026-12-01 re-take) — n-body 1.2x (meets),
json 1.2x (meets — it was 2.1x at the 2026-11-28 re-take; the
ownership elisions, the string-RC kernel fold, the len-local pair
and the parser's dispatch heads riding their locals in place moved
it), the hash walk 1.4x (meets — it was 1.6x; the release fast-path
fold P3 cut 4 moved its 2M+ per-op `k.release` calls inline, and the
`Option`-cell ceiling whose measured −16.8% shape stays walled
behind the uninit-form decision remains the row's next prize,
phase-perf's P6 row owns it), and text parse 1.1x (meets; ahead of
V8 — the fill's word lane moved its build half, P5 cut 2's −5.7%
compiled and −12% interpreted). The ≥1.5x-over-V8 bars still miss on
three of four (V8 wins json outright; n-body and the hash walk sit
just under the bar), so the "first-line wasm language" claim stays
DEMOTED for 0.4.0 on the V8 leg (the register's downgrade clause);
it returns when those hold. What the bars never covered still stands:
hello-wasm is 14,694 B raw / 3,197 B gzipped without the `-O`
stage (1,737 B / 1,006 B with it; bars: 15 KB / 8 KB — held), the
kernel floor is 938 B under the pinned `-O` stage (bar: 3 KB —
held with 3.2x margin; it was 3,071 B before P7's export prune),
the RC cost is measured per bench (the interpreter's
`RHO_RC_COUNT` probe: the hash walk now rides 1,200,074 direct
retains for its 800k operations — the string-RC ops ride the
folded kernels' inline bumps the probe no longer counts), and the
deterministic toolchain, the sandbox lanes, and the method never
depended on the bars.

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
| `std/`    | standard packages (io, collections, time, rand, fs, process, wasi, encoding, hash, json, utf8, regex, text, wasm, native, sync) |
| `tests/`  | suites (lang/modsys/eq/print/…) + runners                  |
| `tools/`  | the gate, parity/fuzz legs, release + cross-runtime probes |
| `parity/` | differential manifests (boot vs self host surfaces)       |
| `libs/`   | the self-hosted compiler + its driver                      |

## License

MIT — see [LICENSE](LICENSE).
