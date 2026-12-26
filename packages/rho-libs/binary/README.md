# @rho-libs/binary

The byte-level kit: the pure Bytes Reader/Writer cursors, the wire-format codec (varints, tagged fields, COBS, CRC-32), the session kit (the pending-request table that matches replies out of order and times them out by name, and the stream reassembler that rebuilds a framed stream from arbitrary chunks and resynchronizes past damage) and the DEFLATE/GZIP inflate.

The package ships rho sources at its root: a project depending on it
with

```toml
[dependencies]
binary = { package = "@rho-libs/binary", version = "^0.1.0" }
```

resolves import "binary/<module>"; under node_modules/@rho-libs/binary/
(npm installs; the compiler never fetches). Every module imports the
toolchain std through the builtin std dependency (import "std/text";),
and the package's version is the toolchain's one version
(spec/versions.md).
