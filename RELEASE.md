# rho v0.3.0 — the native backends

rho is a small, hand-forged systems language whose core promise is
**zero undefined behavior**: every violation is a defined panic, every
corner is specified. One binary toolchain, reference-counted memory,
deterministic compilation (same input → byte-identical output).

v0.3.0 ships the native line (plan §2.4): beside the wasm road, the
toolchain now compiles whole programs to **native arm64 and amd64** —
macOS (Mach-O64, ad-hoc codesigned, runs directly on the host) and
Linux (static ELF over raw syscalls, no libc) — with the project's own
assemblers and register allocator, and the language's own std-library
surface (`std.native`) consumed through rho-pkg. The release's own
evidence is the **native ring**: the self compiler compiling ITSELF to
a native binary, then that binary rebuilding the corpus
byte-identically to the interpreted mirror.

## The breaking window (read this first)

Three laws tighten with 0.3.0 (the single breaking window of the 0.2.x
line, plan §2.2/D35):

- **The index tightening** — an index, a slice bound, and a `make`
  count are `usize` exactly: `xs[i]` with `i: i32` now refuses
  (`index needs usize, got 'i32'`) instead of adapting. The escape is
  `xs[i as usize]`.
- **The bare range default** — when BOTH bounds of a range are bare
  literals the range defaults to `usize`: `for i in 1..10 { xs[i] }`
  needs no suffix. The escape stays `1..10i32`; a negated bare bound
  refuses by name. An open `let mut s = 0` accumulator freezes to
  `usize` at the `+=`, through nested blocks (the W.0.2.4a frame-chain
  law).
- **The field privacy law** (W.0.3.0a, `type-system.md` §29) — struct
  fields are package-private by default: reading, writing, naming in
  a struct literal, or binding in a struct pattern outside the
  declaring package's directory tree now refuses by name. The escape
  is the constructor surface (`Vec[string].default()` and the
  builder/getter family; std adopts it wholesale in the same cut) or
  marking the field `pub`.

Everything else since v0.2.2 is additive: every 0.1.0/0.2.x program
outside the three laws above still compiles to the same bytes.

## What landed since v0.2.2

**Language + type system (the 0.2.3 ladder, both compilers)**

- Method-level type parameters; **tuples** (tag-less inline rows,
  `payload-slot cap` enforced); **array types `[N]T`** (fixed-arity
  inline rows, ≤512 bytes / ≤128 lanes); string literal and struct
  patterns (parse + check; emit rides the 0.4.0 register).
- The traits/resources wave: `Drop` (RAII with the deferred-release
  walker law), `Default`, `Clone`, marker traits, `derive`.
- **The fixed ABI (§3)** — the rho_obj header first-field layout, the
  vtable-record table at a pinned base, walker ids assigned at gen
  time (the record law is asserted on emitted binaries, not promised
  in docs).
- **Threads + capability gating (§4)**: `Shared[T]` / `Atomic[T]`,
  weak thread affinity, `// concurrent: true`, capability consts and
  the named host refusal; the Atomic emission verified on both the
  wasm and native roads.
- `become` + the Iterator protocol with for-in; `intrinsics.v128`
  (the SIMD minimal set); `intrinsics.native` (plan D6).
- W.0.2.4's **inference & preservation ladder**: open-`let` freezing
  at the operator/index/assignment seats, the prior-mention scan
  (conservative and order-insensitive, pinned in spec §2.2), the
  nested-demand frame chain cut at capture boundaries.

**The native line (N1.0 + N1.x)**

- Shared regalloc/ABI/asm infrastructure, the arm64 + amd64
  integer/float ISels, row (multi-lane) values at call boundaries —
  register seats per class with the stack arg window — and the
  walker width law for managed memory on native.
- Object formats: **Mach-O64** with ad-hoc codesign (macOS arm64),
  **static ELF** over raw syscalls (linux amd64 + arm64); the
  project's own two assemblers; string statics, the counted-block
  kernel, the concat/format/float/io/fnv/eq/hash kernel families —
  each pinned by byte-identical stdout against the wasm road on all
  seats (mac host, docker amd64, docker arm64).
- The sub-32 integer discipline (narrow wraps at every Bin/Neg/Not
  seat, spec §4's shift-count mask by the LEFT operand's width), the
  literal lane bridge, the slot-reuse coloring register allocator.
- **`std.native`** components consumed through rho-pkg (the vendored
  dependency resolves and builds on the native roads).
- The **differential native leg**: the same program built by boot
  (wasm), by the self compiler (wasm), and natively on both ISAs —
  byte-identical stdout and exit codes across all roads.

**The parity audit (session 81)** — both compilers swept lane by
lane: the store/return/condition/fn-value/extern call lanes gained
the missing want-compare checks in BOTH twins (a typed value at
another width used to compile and silently wrap on the self road);
the refusal texts are byte-identical across the compilers on every
probed lane; the const-assign hole and the fn-value call lane's
missing argument checks closed in both at once.

**The wide-row seat law (session 82)** — the native ABI seats row
values in registers at call boundaries (8 gpr + 8 float per class on
arm64, 5 gpr on amd64); wide IR enums (IrOp, Term) never cross a
call by value — they ride heap boxes, and the gate checks the law
statically (leg 9c) because the wasm road cannot see it.

## Artifacts

| file | what it is |
| --- | --- |
| `rho-boot-0.3.0-darwin-aarch64` | the boot compiler for Apple Silicon macOS |
| `rho-boot-0.3.0-linux-arm64` | the boot compiler for 64-bit ARM Linux (static, musl) |
| `rho-boot-0.3.0-linux-amd64` | the boot compiler for x86-64 Linux (static, musl) |
| `rho-0.3.0.wasm` | the self-hosted compiler as one wasm32-wasi module (built by boot; `-g` names; rebuilds byte-identically) |
| `rho-self-0.3.0-mac-arm64` | the self compiler compiled BY ITSELF natively (the ring's parked child) |
| `SHA256SUMS` | SHA-256 over every artifact |

`rho-boot` implements the verbs `build / check / fmt / run / test`
(wasm32-wasi emission), the package manager `pkg init / add /
install / lock / vendor / build`, and `rho lsp`. The self-hosted
compiler adds the native targets
(`native-mac-arm64` / `native-arm64` / `native-amd64`) through its
request channel (the `rho-self` wrapper). Both run programs in the
in-process interpreter with deterministic syscall shims; boot never
depends on anything outside libc.

## Verify

```sh
shasum -a 256 -c SHA256SUMS
wasm-validate rho-0.3.0.wasm

# the determinism law, live: rebuild the canary, byte-compare
./rho-boot-0.3.0-darwin-aarch64 build seed.rho -o mine.wasm   # seed.rho = tests/canary/seed.rho
cmp mine.wasm seed.wasm          # byte-identical to the committed pin
```

The native road lives in the self-hosted compiler (boot, the C seed,
emits wasm only). From a repo checkout the wrapper drives it:

```sh
make && ./build/rho-self build hello.rho --target=native-mac-arm64
./hello.mac-arm64                # stdout + exit byte-identical to the wasm road
```

The shipped `rho-self-0.3.0-mac-arm64` is that compiler itself,
compiled by itself: it reads the same request file
(`build/selfcli.txt`) directly.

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

## Running the wasm compiler

The module is a wasm32-wasi command with `_start`:

```sh
wasmtime run --dir . rho-0.3.0.wasm        # reads build/selfcli.txt
```

The self compiler has no argv surface (strictly-0.1.0 rho); the shim
`rho-self` in the repo writes its request file. In-process, boot's
own interpreter runs it directly.

## Compatibility

The 0.1.0 language surface is frozen (grammar, type system, prelude,
panic catalog); the 0.2.x line is additive only except the single
breaking window named above. Next on the line: 0.4.0 — the breaking
register (associated types, `#[repr(C)]` by-value aggregates,
`dyn`/trait objects, then `std.regex`/`std.net`/`std.term`), and the
compiler's own file-size refactor registered post-0.3.0.

## License

MIT.
