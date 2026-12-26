# @rho-libs/csv

RFC 4180 CSV: parse over plain, quoted, escaped and multi-line fields, records held to the first record's field count, strict positioned errors and both writers.

The package ships rho sources at its root: a project depending on it
with

```toml
[dependencies]
csv = { package = "@rho-libs/csv", version = "^0.1.0" }
```

resolves import "csv/<module>"; under node_modules/@rho-libs/csv/
(npm installs; the compiler never fetches). Every module imports the
toolchain std through the builtin std dependency (import "std/text";),
and the package's version is the toolchain's one version
(spec/versions.md).
