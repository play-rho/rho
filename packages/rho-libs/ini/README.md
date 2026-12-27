# @rho-libs/ini

The INI config grammar for rho: sections, keys, values and comments with the
strict positioned errors.

## Install

In a rho project, add the package by name: `rho add` records the route the
imports spell in the manifest's `[dependencies]` and installs the package
through the project's package manager — the manual fallback is the same
entry beside `npm install @rho-libs/ini`:

```sh
rho add @rho-libs/ini
```

```toml
[dependencies]
ini = { package = "@rho-libs/ini", version = "^0.1.0" }
```

`import "ini/ini";` then resolves under `node_modules/@rho-libs/ini/` — npm
installs, the compiler never fetches.

## Use

```rho
import "ini/ini";

fn main() -> Result[i32, string] {
  let doc = "[server]\nport = 8080\n".intoBytes();
  let p = ini.parse(doc).mapErr(fn(e) => e.msg)?;
  let port = string.fromBytes(ini.valueBytes(doc, p, 0, 0)).unwrapOr("?");
  println("port = ${port}");
  Ok(0)
}
```

The run prints `port = 8080` — the parse answers a plan, and the values read
out of the document by section and key index. A quoted value unescapes the
standard escapes, so a Windows path survives as literal data.

## Module

`ini/ini` carries the whole surface: the parser, the value accessors and the
positioned errors (`line:col` on every refusal). The generated API reference
is on the [package page](https://play-rho.github.io/rho/libs/ini/).

## Compatibility

The package's version is the rho toolchain's version: a project pins the
library and the toolchain
([`@play-rho/cli`](https://www.npmjs.com/package/@play-rho/cli)) to the same
release. The sources compile to standard WebAssembly and run on any engine —
Node and the browsers included.

## License

MIT — see [LICENSE](./LICENSE).
