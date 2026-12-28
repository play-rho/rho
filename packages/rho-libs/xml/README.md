# @rho-libs/xml

The lenient XML/HTML tokenizer for rho: eight token kinds positioned by
character index, references riding raw, the recoveries the hostile driver
pins.

## Install

In a rho project, add the package by name: `rho add` records the route the
imports spell in the manifest's `[dependencies]` and installs the package
through the project's package manager — the manual fallback is the same
entry beside `npm install @rho-libs/xml`:

```sh
rho add @rho-libs/xml
```

```toml
[dependencies]
xml = { package = "@rho-libs/xml", version = "^0.1.0" }
```

`import "xml/xml";` then resolves under `node_modules/@rho-libs/xml/` — npm
installs, the compiler never fetches.

## Use

```rho
import "xml/xml";

fn main() {
  let mut t = xml.overStr("<p>hi</p>");
  while let Some(tok) = t.next() {
    match tok {
      xml.Tok.Open(p, name, attrs, selfClosed) => println("${p} open ${name}"),
      xml.Tok.Close(p, name) => println("${p} close ${name}"),
      xml.Tok.Text(p, s) => println("${p} text ${s}"),
      _ => println("other"),
    }
  }
}
```

The run prints `0 open p`, `3 text hi`, `5 close p`, `other` — one pass, one
token at a time, each with its start position in the source string.

The tokenizer also adopts std/iter's `Iterator`, so `for tok in t { ... }`
drives the same stream: one full pass sees every token including the `Eof`,
and a second pass sees nothing.

## Module

`xml/xml` carries the whole surface: the tokenizer, the eight token kinds
and the recoveries a malformed document still walks through. The generated
API reference is on the
[package page](https://play-rho.github.io/rho/libs/xml/).

## Compatibility

The package's version is the rho toolchain's version: a project pins the
library and the toolchain
([`@play-rho/cli`](https://www.npmjs.com/package/@play-rho/cli)) to the same
release. The sources compile to standard WebAssembly and run on any engine —
Node and the browsers included.

## License

MIT — see [LICENSE](./LICENSE).
