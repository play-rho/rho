# @rho-libs/crypto

SHA-256 and SHA-512 with their RFC 2104 HMACs and the constant-time
equality, pure rho.

## Install

In a rho project, add the package by name: `rho add` records the route the
imports spell in the manifest's `[dependencies]` and installs the package
through the project's package manager — the manual fallback is the same
entry beside `npm install @rho-libs/crypto`:

```sh
rho add @rho-libs/crypto
```

```toml
[dependencies]
crypto = { package = "@rho-libs/crypto", version = "^0.1.0" }
```

`import "crypto/crypto";` then resolves under
`node_modules/@rho-libs/crypto/` — npm installs, the compiler never fetches.

## Use

```rho
import "crypto/crypto";
import "std/hex";

fn main() {
  println(hex.encode(crypto.sha256Str("abc"), false));
}
```

The run prints `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`
— the FIPS 180-4 test vector for `"abc"`, computed in rho with no host help.

## Module

`crypto/crypto` carries the whole surface: the SHA-256 and SHA-512 digests
over strings and `Bytes`, their HMACs, and the constant-time equality. The
generated API reference is on the
[package page](https://play-rho.github.io/rho/libs/crypto/).

## Compatibility

The package's version is the rho toolchain's version: a project pins the
library and the toolchain
([`@play-rho/cli`](https://www.npmjs.com/package/@play-rho/cli)) to the same
release. The sources compile to standard WebAssembly and run on any engine —
Node and the browsers included.

## License

MIT — see [LICENSE](./LICENSE).
