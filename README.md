# rho

[![CI](https://github.com/play-rho/rho/actions/workflows/ci.yml/badge.svg)](https://github.com/play-rho/rho/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-0a7f73.svg)](LICENSE)
[![Website](https://img.shields.io/badge/website-play--rho.github.io%2Frho-0a7f73.svg)](https://play-rho.github.io/rho/)

A small, statically typed language that compiles to plain WebAssembly, with
reference-counted memory: no garbage collector, no pauses, and modules from a
few hundred bytes up — the emitted runtime is only what the program uses.

The first-stage job: **write a library in rho, publish it to npm, and call it
from JavaScript or TypeScript** — the consumer installs a normal package,
imports a normal ES module, and never needs to know rho exists. The browser
is the primary experience, Node works with the same package, and wasmtime and
other WASI hosts run the same source through its own artifacts
([the charter](spec/charter.md)).

**[Try it in your browser](https://play-rho.github.io/rho/playground/)** ·
**[The docs](https://play-rho.github.io/rho/docs/)** — getting started, the
language guide, errors, modules, interop, publishing, the CLI reference and
the FAQ · [Language overview](spec/overview.md) · [Changelog](CHANGELOG.md)

> rho is early work: the language and the tools still change often.
> [Status](#status) lists exactly what works today and what does not.

## Quick start

The packages are not on a registry yet, so the `rho` command builds from this
repository (Node.js 24 and pnpm 10 are the only requirements). One `npm link`
puts the command on your PATH — your shell and your npm scripts see the same
`rho`:

```sh
pnpm install && pnpm build
cd packages/cli && npm link && cd ../..
```

Save `temps.rho` — one file is a whole program:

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

```sh
rho run temps.rho
# 3 readings, average 12.3 C
```

The run prints `3 readings, average 12.3 C` and exits 0. Edit and run again:
absence is `Option[T]`, failure is `Result[T, E]`, `"${expr}"` interpolates
with compile-time checked format specs, and a run that leaves heap objects
alive at the end fails with a report naming each one. A project —
`rho init hello` — wraps the same code with a manifest, a test scaffold and
the build pipeline; `rho run` inside it prints `hello, world`.

Without the link, call the built CLI from the repository root:

```sh
node packages/cli/dist/cli.js run examples/fibonacci.rho
# fib(10) = 55
node packages/cli/dist/cli.js check examples/result.rho
# examples/result.rho: ok
```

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

Errors are values: the constructors spell bare — `Some`/`None`/`Ok`/`Err`
resolve by the expected type — and `?` hands an error straight back to the
caller so the happy path stays flat. String templates interpolate with
compile-time checked format specs — `"${x:.2}"` pins a float to two decimals:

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

The rest of the surface: control flow is expression-shaped — `for` walks
ranges (`for n in 1..5`), arrays, strings and map entries (`for (key, value)
in map`), `if let` / `while let` unwrap one pattern, and `let ... else` binds
one and leaves on a miss. `struct` and `enum` — with payloads, generics and
exhaustive `match` — take programs apart; trait bounds dispatch statically,
`dyn Trait` boxes a value behind a vtable, and the operator traits let `+`
and `==` work on your own types. Fixed arrays `[T; N]`, slices (`Slice[T]`),
`mut self` methods, closures that capture by value, `Show` printers and
top-level `const` round out the types, and your own generic types and
functions are checked once per instantiation. Printing goes out over WASI
`fd_write`, `Weak[T]` observes a value without keeping it alive, and a
program spans files — `import "std/json";` names a standard-library unit,
used qualified like any module. The
[language overview](spec/overview.md) tours all of it, and the
[guide](https://play-rho.github.io/rho/docs/guide/) teaches it one runnable
step at a time.

## Write a library, call it from TypeScript

`rho init --lib` scaffolds a library project — the public module, its test
suite and the npm dev scripts. Test it, build it, pack it:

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

The tarball is the whole package — a consumer needs nothing but it, and npm
never sees the rho sources. In a fresh directory, install it and call the
library — plain ES module, plain types, `tsc --strict` green with no extra
configuration:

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
refused by the glue at the call, naming the parameter. Publishing is `npm
publish dist/sample-<version>.tgz` after a version bump — the manifest's
`[package] version` is the npm version. The whole author story — the two
library shapes, versioning, the consumer spellings — is the
[publishing guide](https://play-rho.github.io/rho/docs/publishing/).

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
  pause interrupts the program, and `Weak[T]` observes a value without
  keeping it alive.
- **No null, no exceptions.** Absence is `Option[T]`, failure is
  `Result[T, E]`, and `?` hands an error straight back to the caller.
- **Strict numbers.** `i32`, `i64`, `f32`, `f64`, `byte`, `bool`, `char` and
  `string`. Nothing converts on its own; `as` converts what you ask for.
- **Code is a value.** Closures capture by value — a captured `let mut`
  variable becomes a shared cell — function types sit in parameters, fields
  and collection elements, and your own generic types and functions are
  checked once per instantiation.
- **One compiler, every tool.** The command line, the language server, the
  formatter and the playground call the same package, written in TypeScript
  with no runtime dependencies.

## What ships today

**The command line.** `rho help` is the manual: bare `rho --help` lists every
command with one line — `build`, `check`, `run`, `watch`, `test`, `fmt`,
`lint`, `doc`, `init` / `new`, `package`, `pack`, `sync`, `externs` — and
`rho help <command>` prints that command's page: its usage line, its flags,
at least one worked example, and its exit statuses. `rho --explain E0205`
explains any diagnostic; the generated code index lives at
[docs/errors.md](docs/errors.md). `rho run` exits with the status `main()`
returned, truncated to 0..255 like any POSIX process — unless the run
leaked: a program whose objects are still alive when `main` returns fails
with exit 1 and a report naming each leaked type and its allocation site
(`rho test` fails such a file the same way, and
`[build] allow-leaks = true` opts a build out).

**The editor.** The language server (`@play-rho/lsp`) — completion from the
receiver's real type, hover, rename, diagnostics with related information
and quick fixes — rides the [VS Code extension](packages/vscode/README.md)
(not on the Marketplace yet) and the
[playground](https://play-rho.github.io/rho/playground/), which runs the
same compiler in your browser with the analysis behind the editor: an
outline panel and formatting included.

**The npm catalog.** `@play-rho/compiler` is the compiler (browser-safe,
zero Node-only APIs in its main entry) and `@play-rho/std` is the standard
library — verified rho units covering JSON and TOML, regular expressions,
text and Unicode, the number and byte kits, the system services (`fs`,
`net`, `process`, `clock`, `env`), property-based testing, benchmarking and
more. It is an ordinary npm package: a program declares the dependency in
its `rho.toml` (`std = { package = "@play-rho/std", version = "^0.1.0" }`)
and installs it with npm, and nothing injects it — an undeclared `std/…`
import is refused with the declaration named, so a custom std is one
manifest entry away. Beside them ship the `rho` command (`@play-rho/cli`),
the language server, the playground, the three bundler plugins
(`vite-plugin`, `esbuild-plugin`, `webpack-plugin` — import `.rho` files
directly at build time), the prettier plugin (`.rho` formatting through
prettier, answering the same canonical bytes `rho fmt` writes), `register`
(`node --import @play-rho/register app.mjs` runs `.rho` files from Node),
the resolver and the shared runtime. **`@rho-libs/*`** are the extension
libraries a program installs on purpose — `collections`, `binary`,
`crypto`, `decimal`, `csv`, `ini`, `xml`, `graphics`, `audio`, `web`, `nn`,
`kernels`, `ndarray` — each naming exactly its catalog's dependencies, so installing
one package brings what its imports need and nothing else. The site
documents every unit from its `rho doc` output
([std](https://play-rho.github.io/rho/std/),
[libs](https://play-rho.github.io/rho/libs/)).

**The engines.** One source builds for all of them: the browser, where the
generated glue instantiates the module with no server involved; Node, where
the same npm package loads as it stands; and
[wasmtime](https://wasmtime.dev/) and the other WASI hosts — `rho run
<file> --wasmtime` runs the module there as a WASI command, and a built
module runs as it stands (`rho run app.wasm`). One source builds into every
artifact path — the npm library, the component and the WASI command; the
host matrix and the exact commands live in [docs/hosts.md](docs/hosts.md),
the tested engine matrix in
[docs/engine-matrix.md](docs/engine-matrix.md).

**The desktop.** [demo/electron](demo/electron/README.md) is a minimal
Electron app with an editor, live stdout/stderr panes and four built-in
programs. The host-harness integrations — running rho from JavaScript, a
TypeScript host, npm and the Electron runtime — are indexed in
[demo/README.md](demo/README.md).

### The tarballs until the registry

The packages are not on a registry yet. A checkout consumes them as
tarballs: `pnpm pack` rewrites the inter-package `workspace:^` ranges to
plain `^0.1.0` (where `npm pack` leaves the protocol in place and a
consumer's npm refuses the tarball), and **all the tarballs install in one
npm command**, so the `^0.1.0` ranges resolve against the sibling tarballs
named together in that command:

```sh
pnpm --filter @play-rho/compiler --filter @play-rho/resolver --filter @play-rho/cli --filter @play-rho/vite-plugin \
    --filter @play-rho/register --filter @play-rho/esbuild-plugin --filter @play-rho/webpack-plugin \
    --filter @play-rho/lsp --filter @play-rho/playground --filter @play-rho/std \
    --filter @play-rho/prettier-plugin-rho \
    pack --pack-destination /tmp/rho-packs
mkdir -p /tmp/rho-consumer && cd /tmp/rho-consumer && npm init -y >/dev/null
npm install /tmp/rho-packs/play-rho-compiler-<version>.tgz \
            /tmp/rho-packs/play-rho-resolver-<version>.tgz \
            /tmp/rho-packs/play-rho-cli-<version>.tgz \
            /tmp/rho-packs/play-rho-vite-plugin-<version>.tgz \
            /tmp/rho-packs/play-rho-register-<version>.tgz \
            /tmp/rho-packs/play-rho-esbuild-plugin-<version>.tgz \
            /tmp/rho-packs/play-rho-webpack-plugin-<version>.tgz \
            /tmp/rho-packs/play-rho-lsp-<version>.tgz \
            /tmp/rho-packs/play-rho-playground-<version>.tgz \
            /tmp/rho-packs/play-rho-std-<version>.tgz \
            /tmp/rho-packs/play-rho-prettier-plugin-rho-<version>.tgz
```

Every workspace package declares the compiler's `VERSION`, so the eleven
tarballs share one `<version>` (`rho version` prints it). The third-party
dependencies — vite, esbuild, webpack, the CodeMirror packages — come from
the registry as usual.

## Status

The complete, tested list of what works is [docs/status.md](docs/status.md) —
one line per claimcheck probe, generated from the registry
`tools/claimcheck.mjs` runs, so every line is a claim the real pipeline
(compile, run, leak check) verifies. `tools/syntax-index.test.mjs` holds the
language's syntax surface to the same standard: one compiling, running index
file per construct under `tests/syntax/`, each checked against the spec.

## The docs

The site carries one reading path, in this order — every page links the next:

1. **[Getting started](https://play-rho.github.io/rho/docs/start/)** — from an
   empty directory to a tested, built, JavaScript-consumed library.
2. **[The language guide](https://play-rho.github.io/rho/docs/guide/)** — the
   language, one runnable step at a time.
3. **[Errors](https://play-rho.github.io/rho/docs/errors/)** — reading a
   diagnostic, `Result` and `Option` in practice, `rho --explain` and the
   code index.
4. **[Modules and packages](https://play-rho.github.io/rho/docs/modules/)** —
   `rho.toml`, imports, dependencies and the npm projection.
5. **[JavaScript/TypeScript interop](https://play-rho.github.io/rho/docs/interop/)**
   — the typed boundary, both directions, with a live demo.
6. **[Publishing and hosts](https://play-rho.github.io/rho/docs/publishing/)** —
   the artifact set, npm, and the hosts a module runs on.
7. **[CLI reference](https://play-rho.github.io/rho/docs/cli/)** — every
   command, its flags and its exit statuses.
8. **[Performance](https://play-rho.github.io/rho/docs/perf/)** — what the
   kernels measure against, and the levers the compiler pulls.
9. **[FAQ and troubleshooting](https://play-rho.github.io/rho/docs/faq/)** —
   the traps written down, each answered with a runnable card.

Beside them: the [migration guides](https://play-rho.github.io/rho/docs/migration/)
(from TypeScript, Rust or AssemblyScript), the
[cookbook](https://play-rho.github.io/rho/docs/cookbook/)'s task-shaped
recipes, the one-page [cheat sheet](https://play-rho.github.io/rho/docs/cheatsheet/),
the [glossary](https://play-rho.github.io/rho/docs/glossary/) of rho's own
words, the [examples gallery](https://play-rho.github.io/rho/docs/examples/),
and the reference shelves — the [standard library](https://play-rho.github.io/rho/std/),
the [extension libraries](https://play-rho.github.io/rho/libs/), the
[generated API reference](https://play-rho.github.io/rho/api/) and the
[spec](https://play-rho.github.io/rho/docs/spec/).

Every fenced `rho` program in this file is compiled — and run, when it has a
`main` — by the test suite, straight from this file; the results live in the
prose, never in machine-read comments.

## The repository

```text
examples/          Showcased rho programs; multi-file ones live in examples/projects/
demo/              The host-harness integrations (demo/README.md indexes them)
packages/          compiler, cli, std (the standard library, an ordinary rho package), lsp, playground, vite/esbuild/webpack plugins, the prettier plugin, register, the @rho-libs libraries, vscode, site
lab/               The performance lab: kernels, benchmark runners, committed results
tools/             Shared build helpers and the tests for examples/, demo/ and this file
spec/              The language overview, the charter, the roadmap, the style guide
docs/              Status, release gates, the error index, the engine matrix, the host matrix
```

Work on rho itself:

```bash
pnpm build        # compile every package and build the website into packages/site/dist
pnpm test         # the fast suite: unit tests, end-to-end WebAssembly runs, CLI, LSP, site
pnpm typecheck
pnpm test:all     # adds the headless-Chrome legs and the compile-scaling soak
node lab/bench-run.mjs   # the benchmark runner over lab/kernels/bench/
```

The release checklist a release must clear lives in
[docs/release-gates.md](docs/release-gates.md); `node tools/release-gate.mjs`
runs it in order (`--fast` skips the slow ones, `--list` prints them). To
look at the website locally: `pnpm --filter @play-rho/site build`, then
`pnpm --filter @play-rho/site preview` for `http://127.0.0.1:4173/`.

A few rules the repository keeps:

- **`examples/*.rho` are the only place showcased programs are written.** What
  an example computes is held by the real suites under
  `tests/examples/*.test.rho`; a multi-file example is a project under
  `examples/projects/`.
- **Every fenced `rho` block in this README is compiled** — and run, when it
  has a `main` — by `tools/readme.test.mjs`; a block's stated results live in
  the surrounding prose, not in machine-read comments.
- **The website only uses relative URLs**, so it works from GitHub Pages'
  `/rho/` sub-path as well as from a local preview. Page scripts load the
  compiler lazily from `assets/compiler.js`.

## Roadmap

The first goal is a usable JavaScript/TypeScript library toolchain: write a
library in rho, publish it to npm, and call it from JS/TS without knowing
rho exists — with the browser as the primary experience, Node working with
the same package, and wasmtime/component artifacts from the same source.
File formats and more host APIs are added incrementally as separate library
packages. There is no fixed 1.0 scope yet, and native backends are an open
direction rather than a forbidden one ([the charter](spec/charter.md)).

The working list is [todo.md](todo.md); the release record is
[spec/roadmap.md](spec/roadmap.md) and the [changelog](CHANGELOG.md).

## History

rho is a from-scratch restart. The two earlier lines of the project, which
aimed at self-hosting and native backends first, are kept on the branches
`backup/first-pass` and `backup/second-pass`.

## License

[MIT](LICENSE)
