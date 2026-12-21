# @rho-libs/decimal

The money fixed-point: a five-limb decimal value with the total saturating overflow law, exact arithmetic, quantize modes and a strict positioned parse.

The package ships rho sources at its root: a project depending on it
with

```toml
[dependencies]
decimal = { npm = "@rho-libs/decimal" }
```

resolves import "decimal/<module>"; under node_modules/@rho-libs/decimal/
(npm installs; the compiler never fetches). Every module imports the
toolchain std through the builtin std dependency (import "std/text";),
and the package's version is the toolchain's one version
(spec/versions.md).
