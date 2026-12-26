# rho

[![CI](https://github.com/play-rho/rho/actions/workflows/ci.yml/badge.svg)](https://github.com/play-rho/rho/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-0a7f73.svg)](LICENSE)
[![Website](https://img.shields.io/badge/website-play--rho.github.io%2Frho-0a7f73.svg)](https://play-rho.github.io/rho/)

rho is a small, statically typed language for writing libraries that ship as
ordinary npm packages. It compiles to plain WebAssembly with
reference-counted memory: no garbage collector, no pauses, and a runtime
that contains only what the program uses.

A consumer installs your package with npm, imports a normal ES module, and
never needs to know rho exists. rho works in browsers, Node.js, and WASI
hosts such as wasmtime.

**[Try rho in your browser](https://play-rho.github.io/rho/playground/)** ·
**[Read the documentation](https://play-rho.github.io/rho/docs/)** ·
[Changelog](CHANGELOG.md)

> rho is pre-1.0: the language and tools still evolve between releases.

## Install

Node.js 24 or newer is required.

> 0.1.0 is being prepared for its first npm release. The commands below are
> the install path for the published release; until it is published, build
> the CLI from source as described in [CONTRIBUTING.md](CONTRIBUTING.md).

```sh
npm install -g @play-rho/cli
rho --version
```

Add a rho library to your project the same way you add any other npm
package:

```sh
npm install @play-rho/std
npm install @rho-libs/ndarray
```

The [getting-started guide](https://play-rho.github.io/rho/docs/start/)
walks through installing a library, publishing it, and calling it from
TypeScript. To build rho itself from source, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Quick start

Create `temps.rho` in any directory. A single file is a complete program:

```rho
// temps.rho — one file, a whole program. Save it, run it, edit it.

fn average(readings: Array[i32]) -> Result[f64, string] {
  if readings.len() == 0 {
    return Err("the feed is empty");
  }
  let mut total = 0;
  for c in readings {
    total += c;
  }
  Ok(total as f64 / readings.len() as f64)
}

fn main() {
  let feed = [4, 21, 12];
  match average(feed) {
    Ok(t) => println("${feed.len()} readings, average ${t:.1} C"),
    Err(msg) => println("refused: ${msg}"),
  }
}
```

Run it:

```sh
rho run temps.rho
# 3 readings, average 12.3 C
```

Absence is `Option[T]`; failure is `Result[T, E]`. `"${expr}"` interpolates
values with compile-time checked format specs. A run that leaves heap
objects alive at exit fails with a report naming each leak.

For a project rather than a single file, `rho init hello` creates a manifest,
a source file and a test suite. `rho run` in that directory prints
`hello, world`.

## A taste of the language

```rho
// `if` is an expression: the branch taken
// is the value of the whole `if`.
fn fib(n: i32) -> i32 {
  if n <= 1 {
    n
  } else {
    fib(n - 1) + fib(n - 2)
  }
}

fn main() {
  println("fib(10) = ${fib(10)}");
}
```

The run prints `fib(10) = 55` and exits 0 — the program's observable is its
output, not an exit code.

Errors are values: `Some`/`None`/`Ok`/`Err` resolve by the expected type,
and `?` hands an error straight back to the caller so the happy path stays
flat. String templates interpolate with compile-time checked format specs —
`"${x:.2}"` pins a float to two decimals:

```rho
fn divide(a: i32, b: i32) -> Result[i32, string] {
  if b == 0 {
    return Err("division by zero");
  }
  Ok(a / b)
}

fn main() {
  match divide(84, 2) {
    Ok(q) => println("84 / 2 = ${q}"),
    Err(msg) => println("refused: ${msg}"),
  }
  println("pi is about ${3.14159:.2}");
}
```

The run prints `84 / 2 = 42` and `pi is about 3.14`.

`print` and `println` write through WASI's `fd_write`, so the same binary
prints under Node and every WASI host; the standard library rides along as
ordinary rho sources your imports resolve — `import "std/json";` pulls the
JSON module in one line.

Control flow is expression-shaped: `for n in 1..5` walks a range, `for x in xs`
walks arrays, strings and slices, and `for (key, value) in map` walks the
pairs; `if let` and `while let` unwrap one pattern; `let ... else`
binds one and leaves on a miss. `struct` and `enum` support payloads,
generics and exhaustive `match`; traits dispatch statically or through
`dyn Trait`, and methods take `mut self` when they mutate the receiver;
operator traits make `+` and `==` work on your own types.
Fixed arrays `[T; N]`, `Slice[T]` views over borrowed data, closures,
`Show` printers and top-level
`const` round out the surface. The [language overview](spec/overview.md)
covers the rules, and the
[guide](https://play-rho.github.io/rho/docs/guide/) teaches them one
runnable step at a time.

## Write a library, call it from TypeScript

`rho init --lib` scaffolds a library project — the public module, its test
suite and the npm scripts. Test it, build it, and pack it for a local
install:

```sh
rho init --lib sample
cd sample
npm test         # runs rho test: the suite passes before you write a line
npm run build    # rho build --lib: the artifact set lands in dist/
npm run pack     # build, then npm pack: dist/sample-0.1.0.tgz
```

The scaffold's public module is the smallest honest surface, and every `pub
fn` on it is one export:

```rho
/// Double an integer — the boundary carries it out as a JS number.
pub fn twice(x: i32) -> i32 {
  x * 2
}

/// Greet one name; the boundary carries the string out as a JS string.
pub fn greet(name: string) -> string {
  "hello, ${name}!"
}
```

`npm run build` writes the publishable set into `dist/`: the static
`sample.wasm`, the ES-module glue `sample.js` (one validated method per
export), the declarations `sample.d.ts`, the ABI record `sample.abi.json`
and the generated `package.json` — the manifest the consumer's npm reads:

```json
{
  "name": "sample",
  "version": "0.1.0",
  "description": "rho library sample",
  "type": "module",
  "exports": {
    ".": {
      "types": "./sample.d.ts",
      "default": "./sample.js"
    },
    "./package.json": "./package.json"
  },
  "types": "./sample.d.ts",
  "files": [
    "sample.wasm",
    "sample.js",
    "sample.d.ts",
    "sample.abi.json"
  ],
  "engines": {
    "node": ">=20.16.0"
  },
  "sideEffects": false,
  "license": "UNLICENSED"
}
```

The tarball is a complete npm package; consumers do not receive rho sources.
In a fresh directory, install it and call the library — plain ES module,
plain types, `tsc --strict` green with no extra configuration:

```sh
mkdir ../consumer && cd ../consumer
npm init -y
npm install ../sample/dist/sample-0.1.0.tgz
```

```ts
import sample, { loadSample, type SampleRhoModule } from "sample";

const n: number = sample.twice(21); // 42
const s: string = sample.greet("TS"); // hello, TS!
const lib: SampleRhoModule = await loadSample(); // a fresh instance
console.log(lib.liveObjects()); // 0 — the call left nothing behind
```

JavaScript reads the same package without the declarations:

```js
import sample, { twice, greet } from "sample";

console.log(sample.twice(21)); // 42
console.log(greet("JS")); // hello, JS!
console.log(sample.liveObjects()); // 0
```

A mis-typed call is refused by `tsc` before any wasm runs; a wrong value is
refused by the glue at the call, naming the parameter. Publish with
`npm publish dist/sample-<version>.tgz` after a version bump — the manifest's
`[package] version` is the npm version. The
[publishing guide](https://play-rho.github.io/rho/docs/publishing/) covers
the library shapes, versioning and consumer spellings.

The boundary works in both directions, and every crossing is validated by
name before anything moves: an `extern` parameter hands the host a rho
closure as a real callable, `#[export(handle)]` gives a struct's instances a
generated JavaScript class that holds the live object, `#[export(worker)]`
runs a long call on a worker and answers a Promise, and `rho externs from`
reads a package's `.d.ts` and writes the extern declarations as ordinary
rho, in the formatter's own shape. The glue exposes the module's exit-time
leak counter as `liveObjects()`; a crossing that leaves nothing behind reads
`0`. The [interop page](https://play-rho.github.io/rho/docs/interop/) walks
both directions with full hosts, and [spec/abi.md](spec/abi.md) is the
boundary's contract.

## Why rho

- **Deterministic memory.** Objects are reference-counted and freed the
  moment their last owner goes away. No collector runs by default and no
  pause interrupts the program; `Weak[T]` observes a value without keeping
  it alive.
- **No null, no exceptions.** Absence is `Option[T]`, failure is
  `Result[T, E]`, and `?` hands an error straight back to the caller.
- **Strict numbers.** `i32`, `i64`, `f32`, `f64`, `byte`, `bool`, `char` and
  `string`. Nothing converts on its own; `as` converts what you ask for.
- **Code is a value.** Closures capture by value — a captured `let mut`
  variable becomes a shared cell — function types sit in parameters, fields
  and collection elements, and your own generic types and functions are
  checked once per instantiation.
- **One compiler, every tool.** The command line, language server,
  formatter and browser playground share the same compiler, written in
  TypeScript with no runtime dependencies.

## Documentation

- **[Getting started](https://play-rho.github.io/rho/docs/start/)** — install
  rho, create a library, build it, and call it from TypeScript.
- **[Language guide](https://play-rho.github.io/rho/docs/guide/)** — the
  language, one runnable step at a time.
- **[Modules and packages](https://play-rho.github.io/rho/docs/modules/)** —
  `rho.toml`, imports, dependencies and npm packaging.
- **[JavaScript/TypeScript interop](https://play-rho.github.io/rho/docs/interop/)**
  — the typed boundary in both directions.
- **[Publishing and hosts](https://play-rho.github.io/rho/docs/publishing/)** —
  artifacts, npm, browsers, Node and WASI.
- **[CLI reference](https://play-rho.github.io/rho/docs/cli/)** — commands,
  flags and exit statuses.
- **[Errors](https://play-rho.github.io/rho/docs/errors/)** — reading a
  diagnostic and looking up a code.
- **[FAQ and troubleshooting](https://play-rho.github.io/rho/docs/faq/)** —
  common traps and their fixes.
- **[Cookbook](https://play-rho.github.io/rho/docs/cookbook/)**, the
  [cheat sheet](https://play-rho.github.io/rho/docs/cheatsheet/) and the
  [examples gallery](https://play-rho.github.io/rho/docs/examples/).
- **[Standard library](https://play-rho.github.io/rho/std/)** and
  **[extension libraries](https://play-rho.github.io/rho/libs/)** — generated
  API reference for every published package.
- **[Status](https://play-rho.github.io/rho/docs/status/)**, the
  [changelog](CHANGELOG.md) and [release gates](docs/release-gates.md) — what
  is verified in this tree and what a release requires.

## Contributing

Start with [CONTRIBUTING.md](CONTRIBUTING.md): repository layout, build and
test commands, and the rules for examples, docs and tests. The working list
is [todo.md](todo.md); the long-term direction is in
[spec/roadmap.md](spec/roadmap.md) and [spec/charter.md](spec/charter.md).

## License

[MIT](LICENSE)
