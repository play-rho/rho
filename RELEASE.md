# rho v0.4.0 — the closing window

rho is a small, hand-forged systems language whose core promise is
**zero undefined behavior**: every violation is a defined panic, every
corner is specified. One binary toolchain, reference-counted memory,
deterministic compilation (same input → byte-identical output).

v0.4.0 is the register's **closing window** — the final planned
source-breaking release (W.0.4.0g's compatibility contract owns
everything after it). Two things ride the window: the **breaking
register** executed whole (the decisions W.0.4.0a–h), and **the
native C lane** (W.ffi-native, D2 whole) — rho programs call C, C
programs call rho, across every native target, with generated
headers, Rust bindings, link metadata, and a real-library vertical
proof (zlib itself, both ELF roads and the mac host).

## The breaking window (read this first)

The window's accepted changes, each landed with its migration in the
same commit (no compat layers — the register's own law):

- **The Map[K, V] reorder** (C1) — `Map[K, V]` everywhere: spec §30's
  own examples were the law; the pre-0.4 std shape (`Map[V, K]`) is
  zeroed. The tree greps to ONE Map shape.
- **The main protocol** (W.0.4.0c/B3) — `fn main()` returns `()`,
  `i32`, or `Result[(), E: Error]`; the u8 hole refuses by name with
  its diag row. The protocol wrapper exits 0/1 through the Result
  channel on every road.
- **The Iterator old-form zeroing** (C2) — §30's iterator surface is
  the one shape; the pre-0.4 method names are zeroed.
- **The symbol-space register** (W.0.4.0d) — `spec/syntax.md` §9 owns
  every token sequence: owned, reserved-0.5, or never. The syntax
  closes once, here.

Everything else in 0.4.0 is additive: every 0.3.x program outside the
laws above still compiles to the same bytes.

## The native C lane (D2 whole — the release's headline)

`extern "C"` both ways, on every native target:

- **Imports** — the mac C lane (libSystem through the dyld stub/GOT/
  bind machinery) and both ELF roads (musl's loader binding, DT_NEEDED
  by SONAME); `--dylib` rows bind the FIRST library whose export table
  (trie or GNU hash) names the symbol, libSystem/libc the implicit
  fallback; the mac **`--system-dylib=`** row generalizes that
  fallback to a named cache-only system library (no file read — the
  dyld shared cache's own law).
- **The C variadic tail** — the extern "C" annotation's trailing
  `...`; the extras cross as C scalars under the platform's own
  classification (the PCS unified classes on arm64-linux, AL on
  amd64, Darwin's stacked band on mac).
- **Exports** — `--target=native-mac-dylib` / `native-linux-dylib`
  artifacts: rho fns as C symbols through per-export thunks (the
  park + the base-cell reload + the lazy-init lane), the export trie
  and the SysV export hash, load-time binding on every road.
- **Static linking** — `--static` merges clang/ar archives into the
  image: the ar container, the ranlib table, Mach-O AND ELF object
  formats through one relocation engine (branch26/page21/pageoff12/
  unsigned), the prebound GOT, the PIE rebase law with ld's own
  do-opcode.
- **Callbacks** — `intrinsics.native.fn_sym(f)` hands C the fn's code
  address: the exec roads ride the callee-saved base law (x19–x28
  carry the runtime window through any C chain); the dylib road
  mints the fn's CALLBACK THUNK (the driver's IR scan + the band
  builder's own seat). libc's qsort through a rho comparator is the
  standing E2E on all three roads.
- **Generated artifacts** — every dylib build writes the C header
  (`<stem>.h`, the scalar type map), the link metadata (`<stem>.pc`:
  the soname, the sorted exports, the version), and the Rust binding
  (`<stem>.rs`: the `#[link]` extern block, include!'d and compiled
  in the smoke). `rho pkg` consumes them: the manifest's `[native]`
  rows (`dylib = ` the file, or `pc = ` the metadata whose soname row
  derives it), the lockfile's `[[native]]` rows (soname + the content
  sha256), and the hermetic law — a locked library whose bytes moved
  refuses the next build by name.
- **The vertical proofs** — zlib itself: alpine's own libz through
  the GNU-hash dep reader on both ELF roads (a 300-byte pattern
  compressed and decompressed back under docker), and the mac host
  through the by-name system row; Rust consumers link the rho dylib
  through `#[link]` and through the generated binding.

## The front-end window (A + B + D1)

`where` clauses with per-parameter bounds and supertraits; `if let` /
`while let` / `let .. else`; for-head patterns; struct-literal init
shorthand; the closed range `a..=b` (expression and pattern); type
aliases; short closures `|x| e`; `trait Debug` and `{:?}`. The error
model: `trait From[T]` + `trait Error: Debug` + the `?` ring (one
visible conversion, never twice), the Option/Result method group.
`dyn Trait` and the named-argument seat (`dyn Iterator[Item = i32]`).

## The native close + the user surface (E + F)

Native threads with `Mutex[T]` / `RwLock[T]` / `Channel[T]` (the
scoped-closure law: no manual lock/unlock pairs) and the futex pair
on Atomic; the linux seats whole (fs metadata/rename/remove/seek/
tell, read_dir, time.now, the os seed, poll); the native91 pin
recast green. `std.text` (split/rsplit/lines family), buffered io,
the collections completion, for-over-containers, the CLI contract
(`rho --help/--version` on every face), the LSP references/rename
seats. `std.regex` (O(n·m) single-pass, captures, find_all/
replace_all) rides the register's std wave.

## Artifacts

| file | what it is |
| --- | --- |
| `rho-boot-0.4.0-darwin-aarch64` | the boot compiler for Apple Silicon macOS |
| `rho-boot-0.4.0-linux-arm64` | the boot compiler for 64-bit ARM Linux (static, musl) |
| `rho-boot-0.4.0-linux-amd64` | the boot compiler for x86-64 Linux (static, musl) |
| `rho-0.4.0.wasm` | the self-hosted compiler as one wasm32-wasi module (built by boot; `-g` names; rebuilds byte-identically) |
| `rho-self-0.4.0-mac-arm64` | the self compiler compiled BY ITSELF natively (the ring's parked child) |
| `SHA256SUMS` | SHA-256 over every artifact |

`rho-boot` implements the verbs `build / check / fmt / run / test`
(wasm32-wasi emission; the native targets delegate through the
self compiler's channel), the package manager `pkg init / add /
install / lock / vendor / build` (the `[native]` rows + the
hermetic lockfile), and `rho lsp`. The self-hosted compiler owns
the native targets (`native-mac-arm64` / `native-arm64` /
`native-amd64` / the dylib artifact roads) through its request
channel (the `rho-self` wrapper); boot's own `--dylib` and
`--system-dylib` rows thread the same channel.

## Verify

```sh
shasum -a 256 -c SHA256SUMS
wasm-validate rho-0.4.0.wasm

# the determinism law, live: rebuild the canary, byte-compare
./rho-boot-0.4.0-darwin-aarch64 build seed.rho -o mine.wasm   # seed.rho = tests/canary/seed.rho
cmp mine.wasm seed.wasm          # byte-identical to the committed pin
```

The native road lives in the self-hosted compiler. From a repo
checkout the wrapper drives it:

```sh
make && ./build/rho-self build hello.rho --target=native-mac-arm64
./hello.mac-arm64                # stdout + exit byte-identical to the wasm road

# the C lane, live: a dylib with a generated header, a C consumer
./build/rho-self build lib.rho --target=native-mac-dylib --export=rho_add
clang -include lib.h consumer.c -o consumer && ./consumer ./lib.dylib
```

Every `rho-boot` binary produces the same bytes for the same input on
every platform — the release gate runs each binary's full suites and
byte-compares the canary across all three builds (the linux legs run
under docker: arm64 native, amd64 under qemu), and the self
compiler's own artifact rebuilds byte-identically (`tools/release.sh`
enforces all of it before staging).

## The rings (why you can trust the compilers)

```
wasm ring:  boot (C, the trust root)
              └─ interprets the self compiler → builds hello     (the mirror)
                   └─ compiles ITSELF → the child               (wasm-validates)
                        └─ rebuilds hello under wasmtime         (the grandchild)
                             └─ bytes + output identical to boot's

native ring: the self compiler, interpreted, builds hello NATIVELY (leg 1)
              └─ compiles ITSELF to a native binary — the child  (leg 2)
                   └─ the child rebuilds hello: bytes identical
                     to the interpreted mirror's, on either host  (leg 3)
                   └─ the child builds hello natively too;
                     that binary runs with boot's output         (leg 4)
```

`tools/ring.sh` and `tools/native_ring.sh` run the chains
time-capped; both are release preconditions (the native ring's
release form reuses the parked child — minutes, not hours).

## Compatibility

The 0.1.0 language surface is frozen; **0.4.0 is the final planned
source-breaking window** — subsequent work follows
[`docs/evolution.md`](docs/evolution.md)'s compatible-evolution
contract (additive rows, docs-first integration, the narrow defect
carve-out). Next on the line: user-level concurrency (W.ulc,
profile-first) and the windows port (W.0.5 — PE/COFF, the Win64
ABI, DLL-import tails).

## License

MIT.
