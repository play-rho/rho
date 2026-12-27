# @rho-libs/binary

The byte-level kit for rho: the pure `Bytes` Reader/Writer cursors, the
wire-format codec (varints, tagged fields, COBS, CRC-32), the session kit
(the pending-request table that matches replies out of order and times them
out by name, and the stream reassembler that rebuilds a framed stream from
arbitrary chunks and resynchronizes past damage) and the DEFLATE/GZIP
inflate.

## Install

In a rho project, add the package by name: `rho add` records the route the
imports spell in the manifest's `[dependencies]` and installs the package
through the project's package manager — the manual fallback is the same
entry beside `npm install @rho-libs/binary`:

```sh
rho add @rho-libs/binary
```

```toml
[dependencies]
binary = { package = "@rho-libs/binary", version = "^0.1.0" }
```

`import "binary/<module>";` then resolves under
`node_modules/@rho-libs/binary/` — npm installs, the compiler never fetches.

## Use

```rho
import "binary/codec";
import "binary/io";

fn main() {
  let mut e = codec.encoder();
  let _ = e.varint(1, 1337);
  let mut r = io.overBytes(e.intoBytes());
  let mut d = codec.decoder(r);
  if let Ok(v) = d.uvarintField(1) {
    println("field 1 = ${v}");
  }
  if let Ok(None) = d.tag() {
    println("end of fields");
  }
}
```

The run prints `field 1 = 1337`, then `end of fields` — the varint went in
tagged and comes back by its field number, with no index arithmetic
anywhere.

## Modules

- `binary/io` — the byte-cursor objects: a `Reader` over a `Bytes`, a
  `Writer` that grows.
- `binary/codec` — the wire-format kit: LEB128 varints, tagged fields, COBS
  framing and CRC-32.
- `binary/protocol` — the session kit: the pending-request table and the
  stream reassembler.
- `binary/inflate` — the DEFLATE/GZIP inflater.

The generated API reference for every module is on the
[package page](https://play-rho.github.io/rho/libs/binary/).

## Compatibility

The package's version is the rho toolchain's version: a project pins the
library and the toolchain
([`@play-rho/cli`](https://www.npmjs.com/package/@play-rho/cli)) to the same
release. The sources compile to standard WebAssembly and run on any engine —
Node and the browsers included.

## License

MIT — see [LICENSE](./LICENSE).
