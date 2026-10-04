# rho v0.2.0 — the self-hosting release

rho is a small, hand-forged systems language whose core promise is
**zero undefined behavior**: every violation is a defined panic, every
corner is specified. One binary toolchain, reference-counted memory,
deterministic compilation (same input → byte-identical output).

v0.2.0 is the self-hosting milestone (spec §10): the compiler is
rewritten in rho itself — strictly 0.1.0 rho, the frozen language
surface — and compiled by the boot compiler (C11) into **one wasm
module**. The toolchain proves itself by the ring: boot builds the
self compiler; the self compiler builds itself (the child); the child
builds hello world; every hello is byte-identical across the chain.

## Artifacts

| file | what it is |
| --- | --- |
| `rho-boot-0.2.0-darwin-aarch64` | the boot compiler for Apple Silicon macOS |
| `rho-boot-0.2.0-linux-arm64` | the boot compiler for 64-bit ARM Linux (static, musl) |
| `rho-boot-0.2.0-linux-amd64` | the boot compiler for x86-64 Linux (static, musl) |
| `rho-0.2.0.wasm` | the self-hosted compiler as one wasm32-wasi module (built by boot; `-g` names) |
| `SHA256SUMS` | SHA-256 over every artifact |

`rho-boot` implements the verbs `build / check / fmt / run / test`, the
package manager `pkg init / add / install / lock / vendor / build`
(packages are directories behind `lib.rho` facades; a deterministic
lockfile; vendored trees the module loader consumes directly), and
`rho lsp` (stdio JSON-RPC: diagnostics byte-identical with `rho check`,
hover, go-to-definition, completion, format). It emits wasm32-wasi, runs
programs in its own in-process interpreter, and never depends on
anything outside libc.

## Verify

```sh
shasum -a 256 -c SHA256SUMS
wasm-validate rho-0.2.0.wasm

# the determinism law, live: rebuild the canary, byte-compare
./rho-boot-0.2.0-darwin-aarch64 build seed.rho -o mine.wasm   # seed.rho = tests/canary/seed.rho
cmp mine.wasm seed.wasm   # byte-identical to the committed pin
```

Every `rho-boot` binary produces the same bytes for the same input on
every platform — the release gate runs each binary's full selftest and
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
wasmtime run --dir . rho-0.2.0.wasm        # reads build/selfcli.txt
```

The self compiler has no argv surface (strictly-0.1.0 rho); the shim
`rho-self` in the repo writes its request file. In-process, boot's
own interpreter runs it directly.

## Compatibility

The 0.1.0 language surface is frozen (grammar, type system, prelude,
panic catalog). Every 0.1.0 program compiles and behaves identically
under boot and under the self-hosted compiler — the differential floor
(`tools/diffself.sh`, 130+ programs) holds both to the same bytes on
stdout and the same exit codes, defined panics included.

## License

MIT.
