# rho v0.2.2 — the production line

rho is a small, hand-forged systems language whose core promise is
**zero undefined behavior**: every violation is a defined panic, every
corner is specified. One binary toolchain, reference-counted memory,
deterministic compilation (same input → byte-identical output).

v0.2.2 ships the two waves of the 0.2.x production line
(docs/production-plan.md): **0.2.1 — the production floor** and
**0.2.2 — index unification + standard-library productivity**. Both
are additive on the frozen 0.1.0 surface: every 0.1.0 program still
compiles to the same bytes.

## What landed since v0.2.0

**Language + toolchain (0.2.1)**

- `for i in a..b` / `for x in slice` with labels (desugars to the
  handwritten index loop — leg 2f proves byte-identity), statements
  in match arms, nested block comments.
- `?` across channels + `Option.ok_or` / `ok_or_else`.
- Host FFI: the two-segment `extern` route (real wasm imports),
  `--export`, `--import-memory` / `--import-module`, `--no-entry`,
  `--initial-memory`.
- `unsafe { … }` + `ptr[T]` + the closed intrinsic table
  (`intrinsics.core`: alloc/free/realloc/memcpy/memmove/memset/
  size_of/align_of/load/store/ptr_add/reinterpret;
  `intrinsics.wasm`: memory_size/memory_grow).
- Advisory warnings (`--no-warn` mutes) with the string-`+=` and
  constructor-named-binding lints.
- The formatter's layout law: braces always break, no width budget,
  no exceptions (closures included).
- Optimizations with byte-stable canaries: escape analysis /
  frame-slot allocation (non-escaping aggregates never allocate),
  bounds-check elimination on checker-proven accesses, on-demand
  emission extended to user-type walkers, static dispatch pinned
  (no non-kernel `call_indirect`).

**Libraries (0.2.1 + 0.2.2)**

- `std.time` (clock anchor + fake-clock pinning + the pure-integer
  Hinnant calendar + RFC3339 UTC format/parse) and `std.rand`
  (SplitMix64, explicit seed, byte-pinned distributions).
- The index/`len` unification law: `len` returns `usize`, counters
  and lengths write themselves without casts (the ~1000 `as i32`
  sites in std are gone); index-demands-`usize` rides the 0.3.0
  breaking window by design.
- `std.collections`: `Vec` / `Map` with private fields and the full
  constructor/entry API (`new`, `with_capacity`, `pop`, `insert`,
  `remove_at`, entry + `reserve`), stable `sort`, `binary_search`,
  `bytes_starts_with` / `bytes_contains`, integer/float `parse` /
  `to_text`, zero-allocation `fold` / `map` / `filter` pipelines.
- `std.io`: `ByteBuf` accumulators; `read_file` / `read_line`
  rewritten O(n) on them.
- `std.encoding` (hex + RFC 4648 base64), `std.hash` (fnv1a64 +
  a line-faithful SHA-256 port, streaming and one-shot),
  `std.json`, `std.utf8`, `std.wasm` (the module writer surface).
- **The kernel wave**: `std.fs` (metadata/exists, mkdir/rename/
  remove family, `read_dir` across 4K cookie pages, append, seek /
  tell, the >4K path refusal), `std.process` (args/environ/getenv/
  exit/stdio handles), `std.wasi` (fd_stat/fd_size/poll_read).
  Syscalls ride the extern route — one owner per import name — and
  every Err text agrees across the in-process interpreter and
  wasmtime (errno folds through WASI's own table).

**Verification growth**

The suites reached 210 files; the property suites (props/props2/
props_fs, ~1500 deterministic LCG rounds per run) run identically
under both compilers' own binaries and caught four real defects at
landing (a Vec UAF, JSON decimal misrounding, a stale-nwritten cell
on failed writes, rename(a,a) deleting its node). Defects through
#102 are closed; the differential floor (`tools/diffself.sh`) holds
boot and the self-hosted compiler to identical stdout/exit on every
floor program.

## Artifacts

| file | what it is |
| --- | --- |
| `rho-boot-0.2.2-darwin-aarch64` | the boot compiler for Apple Silicon macOS |
| `rho-boot-0.2.2-linux-arm64` | the boot compiler for 64-bit ARM Linux (static, musl) |
| `rho-boot-0.2.2-linux-amd64` | the boot compiler for x86-64 Linux (static, musl) |
| `rho-0.2.2.wasm` | the self-hosted compiler as one wasm32-wasi module (built by boot; `-g` names) |
| `SHA256SUMS` | SHA-256 over every artifact |

`rho-boot` implements the verbs `build / check / fmt / run / test`, the
package manager `pkg init / add / install / lock / vendor / build`
(packages are directories behind `lib.rho` facades; a deterministic
lockfile; vendored trees the module loader consumes directly), and
`rho lsp` (stdio JSON-RPC: diagnostics byte-identical with `rho check`,
hover, go-to-definition, completion, format). It emits wasm32-wasi, runs
programs in its own in-process interpreter (with the deterministic
syscall shims: empty args/environ, the fake clock, the pinned PRNG
entropy), and never depends on anything outside libc.

## Verify

```sh
shasum -a 256 -c SHA256SUMS
wasm-validate rho-0.2.2.wasm

# the determinism law, live: rebuild the canary, byte-compare
./rho-boot-0.2.2-darwin-aarch64 build seed.rho -o mine.wasm   # seed.rho = tests/canary/seed.rho
cmp mine.wasm seed.wasm   # byte-identical to the committed pin
```

Every `rho-boot` binary produces the same bytes for the same input on
every platform — the release gate runs each binary's full suites and
byte-compares the canary across all three builds (the linux legs run
under docker: arm64 native, amd64 under qemu), and the self compiler's
own artifact rebuilds byte-identically (`tools/release.sh` enforces
all of it before staging).

## The ring (why you can trust the wasm)

```
boot (C, the trust root)
  └─ builds the self compiler → rho.wasm          (the mirror)
       └─ compiles ITSELF → the child             (wasm-validates)
            └─ builds hello under wasmtime → the grandchild
                 └─ output byte-identical to boot's hello
```

`tools/ring.sh` runs the whole chain time-capped; it is the H2.2 exit
gate and a release precondition.

## Running the wasm compiler

The module is a wasm32-wasi command with `_start`:

```sh
wasmtime run --dir . rho-0.2.2.wasm        # reads build/selfcli.txt
```

The self compiler has no argv surface (strictly-0.1.0 rho); the shim
`rho-self` in the repo writes its request file. In-process, boot's
own interpreter runs it directly.

## Compatibility

The 0.1.0 language surface is frozen (grammar, type system, prelude,
panic catalog). The 0.2.x line is additive only
(docs/production-plan.md §0); every wave lands on both compilers in
the same commit with byte-stable canaries. Next on the line: 0.2.3
(the fixed ABI, threads + capability gating, traits/Drop/Default/
derive + `Clone`, method-level type parameters, `become` + Iterator),
then the 0.3.0 native backends and the 0.4.0 breaking register.

## License

MIT.
