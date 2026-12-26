# @rho-libs/ini

The INI config grammar: sections, keys, values and comments with the strict positioned errors.

The package ships rho sources at its root: a project depending on it
with

```toml
[dependencies]
ini = { package = "@rho-libs/ini", version = "^0.1.0" }
```

resolves import "ini/<module>"; under node_modules/@rho-libs/ini/
(npm installs; the compiler never fetches). Every module imports the
toolchain std through the builtin std dependency (import "std/text";),
and the package's version is the toolchain's one version
(spec/versions.md).
