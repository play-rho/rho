# @rho-libs/crypto

SHA-256 and SHA-512 with their RFC 2104 HMACs and the constant-time equality, pure rho.

The package ships rho sources at its root: a project depending on it
with

```toml
[dependencies]
crypto = { package = "@rho-libs/crypto", version = "^0.1.0" }
```

resolves import "crypto/<module>"; under node_modules/@rho-libs/crypto/
(npm installs; the compiler never fetches). Every module imports the
toolchain std through the builtin std dependency (import "std/text";),
and the package's version is the toolchain's one version
(spec/versions.md).
