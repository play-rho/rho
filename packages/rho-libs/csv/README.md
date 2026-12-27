# @rho-libs/csv

RFC 4180 CSV for rho: parse over plain, quoted, escaped and multi-line
fields, records held to the first record's field count, strict positioned
errors and both writers.

## Install

In a rho project, add the package by name: `rho add` records the route the
imports spell in the manifest's `[dependencies]` and installs the package
through the project's package manager — the manual fallback is the same
entry beside `npm install @rho-libs/csv`:

```sh
rho add @rho-libs/csv
```

```toml
[dependencies]
csv = { package = "@rho-libs/csv", version = "^0.1.0" }
```

`import "csv/csv";` then resolves under `node_modules/@rho-libs/csv/` — npm
installs, the compiler never fetches.

## Use

```rho
import "csv/csv";

fn main() -> Result[i32, string] {
  let doc = "name,lang\nAda,rho\n".intoBytes();
  let p = csv.parse(doc).mapErr(fn(e) => e.msg)?;
  let name = csv.fieldBytes(doc, p, 1, 0);
  println("${p.recordCount()} records, first name: ${string.fromBytes(name).unwrapOr("?")}");
  Ok(0)
}
```

The run prints `2 records, first name: Ada` — the parse is one call, and the
fields answer by record and column index against the document you parsed.

## Module

`csv/csv` carries the whole surface: the parser, the field and record
accessors, the positioned errors and the writers. The generated API
reference is on the
[package page](https://play-rho.github.io/rho/libs/csv/).

## Compatibility

The package's version is the rho toolchain's version: a project pins the
library and the toolchain
([`@play-rho/cli`](https://www.npmjs.com/package/@play-rho/cli)) to the same
release. The sources compile to standard WebAssembly and run on any engine —
Node and the browsers included.

## License

MIT — see [LICENSE](./LICENSE).
