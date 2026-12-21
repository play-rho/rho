# @rho-libs/binary

The byte-level kit: the pure Bytes Reader/Writer cursors, the wire-format codec (varints, tagged fields, COBS, CRC-32) and the DEFLATE/GZIP inflate.

The package ships rho sources at its root: a project depending on it
with

```toml
[dependencies]
binary = { npm = "@rho-libs/binary" }
```

resolves import "binary/<module>"; under node_modules/@rho-libs/binary/
(npm installs; the compiler never fetches). Every module imports the
toolchain std through the builtin std dependency (import "std/text";),
and the package's version is the toolchain's one version
(spec/versions.md).
