# rho

[![CI](https://github.com/play-rho/rho/actions/workflows/ci.yml/badge.svg)](https://github.com/play-rho/rho/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-0a7f73.svg)](LICENSE)
[![Website](https://img.shields.io/badge/website-play--rho.github.io%2Frho-0a7f73.svg)](https://play-rho.github.io/rho/)

A small, statically typed language that compiles to plain WebAssembly, with
reference-counted memory: no garbage collector, no pauses, and modules from a
few hundred bytes up — the emitted runtime is only what the program uses.

The first-stage job: **write a library in rho, publish it to npm, and call it
from JavaScript or TypeScript** — the consumer installs a normal package,
imports a normal ES module, and never needs to know rho exists. The browser is
the primary experience, Node works with the same package, and wasmtime and
other WASI hosts run the same source through its own artifacts
([the charter](spec/charter.md)).

**[Try it in your browser](https://play-rho.github.io/rho/playground/)** ·
**[The docs](https://play-rho.github.io/rho/docs/)** — getting started, the
language guide, errors, modules, interop, publishing, the CLI reference and
the FAQ · [Language overview](spec/overview.md) · [Changelog](CHANGELOG.md)

> rho is early work: the language and the tools still change often.
> [Status](#status) lists exactly what works today and what does not.

## Write a library, call it from TypeScript

The packages are not on a registry yet, so the `rho` command builds from this
repository (Node.js 24 and pnpm 10 are the only requirements):

```sh
pnpm install && pnpm build
alias rho='node /path/to/this/repo/packages/cli/dist/cli.js'
```

`rho init --lib` scaffolds a library project — the public module, its test
suite and the npm dev scripts. Test it, build it, pack it:

```sh
rho init --lib sample
cd sample
npm test         # runs rho test: the suite passes before you write a line
npm run build    # rho build --lib: the artifact set lands in dist/
npm run pack     # build, then npm pack: dist/sample-0.1.0.tgz
```

`npm run build` writes the publishable set into `dist/`: the static
`sample.wasm`, the ES-module glue `sample.js` (one validated method per
export), the declarations `sample.d.ts`, the ABI record `sample.abi.json` and
the publish manifest `package.json`. The tarball is the whole package — a
consumer needs nothing but it, and npm never sees the rho sources.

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

In a fresh directory, install the tarball and call it — plain ES module,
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
refused by the glue at the call, naming the parameter. Publishing is `npm
publish dist/sample-<version>.tgz` after a version bump — the manifest's
`[package] version` is the npm version. The whole author story — the two
library shapes, versioning, the consumer spellings — is the
[publishing guide](https://play-rho.github.io/rho/docs/publishing/); a program
`rho init hello` (no `--lib`) scaffolds the everyday hello-world instead, and
`rho run` inside it prints `hello, world`.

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

Errors are values: absence is `Option[T]`, failure is `Result[T, E]`, and `?`
hands an error straight back to the caller so the happy path stays flat.
String templates interpolate with compile-time checked format specs —
`"${x:.2}"` pins a float to two decimals:

```rho
// Failure is Result[T, E]; the constructors spell bare —
// Some/None/Ok/Err resolve by the expected type.
fn divide(a: i32, b: i32) -> Result[i32, string] {
  if b == 0 {
    return Err("division by zero");
  }
  Ok(a / b)
}

fn report(a: i32, b: i32) -> Result[string, string] {
  let q = divide(a, b)?;
  Ok("${a} / ${b} = ${q}")
}

fn main() {
  match report(84, 2) {
    Ok(line) => println(line),
    Err(msg) => println("refused: ${msg}"),
  }
  println("pi is about ${3.14159:.2}");
}
```

The run prints `84 / 2 = 42` and `pi is about 3.14`.

The error type is the program's own choice, in two tiers. A reusable
library's public API answers a nameable, matchable error type — a `pub` enum
or struct the caller matches, like `std/fs`'s `IoError` — while an
application, a script or an example may return `Result[T, string]`, reuse the
library's error type as its own, or mint a small project enum. `From` bridges
are written only where two distinct error types actually meet. The JSON
program below carries a plain `string` error: one bridge where `std/json`'s
positioned `JErr` meets it, then `?` at every crossing:

```rho
// Plain application errors: one bridge where the library's
// JErr meets this program's string error, then a plain `?`
// at every crossing after it.
import "std/json";

impl From[json.JErr] for string {
  fn from(e: json.JErr) -> string {
    e.errMsg()
  }
}

fn sumLots(text: string) -> Result[i64, string] {
  let doc = json.parse(text.intoBytes())?;
  let lots = doc.getOr("lots", json.Json.Null);
  let mut total = 0i64;
  let mut i = 0;
  while i < lots.arrLen() {
    let n = lots.at(i).unwrapOr(json.Json.Null);
    match n.asInt() {
      Some(v) => {
        total += v;
      },
      None => return Err("element ${i} is not an integer"),
    }
    i += 1;
  }
  Ok(total)
}

fn main() -> i32 {
  match sumLots("{\"lots\": [2, 7, 4]}") {
    Ok(total) => println("sum ${total}"),
    Err(msg) => println("bad json: ${msg}"),
  }
  match sumLots("{\"lots\": [2, ]}") {
    Ok(total) => println("sum ${total}"),
    Err(msg) => println("bad json: ${msg}"),
  }
  0
}
```

The run prints `sum 13` and `bad json: unexpected character`, and `main`
answers `0`. Reading a file is the same shape with even less: a function
carrying `fs`'s own `IoError` answers `fs.readText(path)?` — one `?`, no
error enum and no bridge.

The rest of the surface: control flow is expression-shaped — `for` walks
ranges (`for n in 1..5`), arrays, strings and map entries (`for (key, value)
in map`), `if let` / `while let` unwrap one pattern, and `let ... else` binds
one and leaves on a miss. `struct` and `enum` — with payloads, generics and
exhaustive `match` — take programs apart; trait bounds dispatch statically,
`dyn Trait` boxes a value behind a vtable, and the operator traits let `+`
and `==` work on your own types. Fixed arrays `[T; N]`, slices (`Slice[T]`),
unboxed `value struct`s, `mut self` methods, closures that capture by value,
`Show` printers and top-level `const` round out the types. Printing goes out
over WASI
`fd_write`, and a program can span files (`import "std/json";` names a
standard-library unit, used qualified like any module). The
[language overview](spec/overview.md) tours all of it, and the
[guide](https://play-rho.github.io/rho/docs/guide/) teaches it one runnable
step at a time.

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
8. **[FAQ and troubleshooting](https://play-rho.github.io/rho/docs/faq/)** —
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

## The JavaScript boundary

A rho module meets JavaScript in both directions, and every crossing is
validated by name before anything moves. `rho build mod.rho --web` writes
the module beside a generated glue — `mod.js` and its declarations
`mod.d.ts` — whose exports are real methods a host calls. Outbound, an
`extern` parameter typed as an `fn` hands the host a rho closure as a real
callable; inbound, `#[export(handle)]` gives a struct's instances a
generated JavaScript class that holds the live object, and
`extern "ns" class` declares a host object rho calls into. The glue exposes
the module's exit-time leak counter as `liveObjects()`, and a crossing that
leaves nothing behind reads `0`.

Closures out. The host stores the callable and fires it on its own turns —
an event listener is the shape. The run prints `the host fired 42`: the host
fired the callable twice between the registering call and the read back, the
closure's captured `hits` stayed alive across the turns, and the mutation
came home.

```rho
extern "env" fn addEventListener(target: string, cb: (i32) -> string);

pub fn listen() -> i32 {
  let mut hits = 0;
  addEventListener("click", fn(code: i32) -> string {
    hits = hits + code;
    "handled"
  });
  hits
}

fn main() {
  let fired = listen();
  println("the host fired ${fired}");
}
```

The host side of the same build:

```js
import { loadMod } from "./mod.js";

const stored = [];
const app = await loadMod({
  imports: { env: { addEventListener: (target, cb) => stored.push(cb) } },
});
app.listen();
stored[0](4);        // answers "handled" on the host's own turn
stored[0].release(); // drops the registration
app.liveObjects();   // 0 again: the callable and its capture are reclaimed
```

The declarations spell the parameter as the callable it is —
`"addEventListener"(target: string, cb: (p0: number) => string): void;`.

Handles in. A `#[export(handle)]` struct crosses as an instance of a
generated class: construction hands JavaScript a live object the class
holds, the type's `pub` methods are the members, and `dispose()` /
`[Symbol.dispose]()` release once — a use after dispose refuses by name:

```rho
#[export(handle)]
pub struct Decoder {
  width: i32,
  greeting: string,
}

impl Decoder {
  pub fn scale(self, k: i32) -> i32 {
    self.width * k
  }

  pub fn greet(self) -> string {
    self.greeting
  }
}
```

```js
import { loadMod } from "./mod.js";

const app = await loadMod();
const d = app.Decoder.new({ width: 21, greeting: "hi" });
console.log(d.scale(2)); // 42
console.log(d.greet());  // hi
d.dispose();             // `using d = …` in TypeScript rides [Symbol.dispose]
console.log(app.liveObjects()); // 0 again
```

`d.scale(2)` answers `42` and `d.greet()` answers `hi`; after `d.dispose()`
the same method call refuses by name, and the declarations carry the class
whole — `[Symbol.dispose]()` included, so a TypeScript `using` block
releases the instance the way the language's own scope exit does.

A long call answers a Promise. `#[export(worker)]` marks an export whose
call runs on a worker instance of the same module — its own memory and heap,
its own trap record — the result crossing by value and a trap rejecting with
the error the main instance would have thrown. The run prints
`crunch(1000) = 499500`; the declarations spell the same row
`crunch(n: number): Promise<number>;`, and a wrong argument (`crunch(1.5)`)
refuses with the parameter's name before the worker even spawns:

```rho
#[export(worker)]
pub fn crunch(n: i32) -> i32 {
  let mut acc = 0;
  let mut i = 0;
  while i < n {
    acc += i;
    i += 1;
  }
  acc
}

fn main() {
  let total = crunch(1000);
  println("crunch(1000) = ${total}");
}
```

Host objects are declared, not hand-written. `rho externs from` reads a
package's `.d.ts` and writes the extern declarations as ordinary rho, in the
formatter's own shape, for the project to edit and commit:

```sh
rho externs from ./window.d.ts --ns dom
# wrote src/externs/window.rho (8 members, namespace "dom")
# skipped Window.fetch — the result — the generic type 'Promise<string>' is outside the boundary set (only Array[T] crosses)
```

```rho
// Extern declarations for window — generated by `rho externs from`;
// ordinary rho: edit and commit. Each class is one host object.

extern "dom" class Window {
  new(title: string);
  fn open(self, title: string, w: f64, h: f64) -> Pane;
  fn resize(self, w: f64, h: f64) -> bool;
  fn onEvent(self, cb: (f64) -> string);
  get title() -> string;
  set title(value: string);
  static fn defaultTitle() -> string;
}

extern "dom" class Pane {
  fn measure(self, text: string) -> f64;
}
```

The types map onto the boundary's value table — numbers to `f64`, a callback
to an `fn` value, `T | null` to `Option[T]`, a class reference to an opaque
handle — and a member the mapping cannot carry is skipped and named, never
guessed at. A `throws` extern group catches the host's exception into the
call's own `Result[T, JsError]`, so a `TypeError` and its message read back
in rho as `Err` fields. The
[interop page](https://play-rho.github.io/rho/docs/interop/) walks both
directions with full hosts, and [spec/abi.md](spec/abi.md) is the boundary's
contract.

## Status

The complete, tested list of what works is [docs/status.md](docs/status.md) —
one line per claimcheck probe, generated from the registry
`tools/claimcheck.mjs` runs, so every line is a claim the real pipeline
(compile, run, leak check) verifies. `tools/syntax-index.test.mjs` holds the
language's syntax surface to the same standard: one compiling, running index
file per construct under `tests/syntax/`, each checked against the spec. Not
on the VS Code Marketplace yet.

## Packages

The npm story splits the toolchain in two: **`@play-rho/compiler` is the
compiler** (browser-safe, zero Node-only APIs in its main entry) and
**`@play-rho/std` is the standard library** (the `.rho` units as
npm-packageable sources). Beside them ship the `rho` command
(`@play-rho/cli`), the language server (`@play-rho/lsp`), the playground,
the three bundler plugins (`vite-plugin`, `esbuild-plugin`,
`webpack-plugin` — import `.rho` files directly at build time), the prettier
plugin (`prettier-plugin-rho` — `.rho` formatting through prettier, answering
the same canonical bytes `rho fmt` writes), `register`
(`node --import @play-rho/register app.mjs` runs `.rho` files from Node) and
`resolver` (the shared manifest reader). **`@rho-libs/*`** are the extension
libraries a program installs on purpose — `collections`, `binary`, `crypto`,
`decimal`, `csv`, `ini`, `xml`, `graphics`, `audio`, `web`, `nn` — each
naming exactly its catalog's dependencies, so installing one package brings
what its imports need and nothing else.

The packages are not on a registry yet. A checkout consumes them as tarballs:
`pnpm pack` rewrites the inter-package `workspace:^` ranges to plain
`^0.1.0` (where `npm pack` leaves the protocol in place and a consumer's npm
refuses the tarball), and **all the tarballs install in one npm command**, so
the `^0.1.0` ranges resolve against the sibling tarballs named together in
that command:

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

## Written in rho

`std/` is the standard library — verified rho units covering JSON and TOML,
regular expressions, text and Unicode, the number and byte kits (bigint,
math, hex, base64), the system services (`fs`, `net`, `process`, `clock`,
`env`), property-based testing, benchmarking and more. It is an ordinary npm
package like any other: a program declares the dependency in its `rho.toml`
(`std = { package = "@play-rho/std", version = "^0.1.0" }`) and installs it
with npm, and nothing injects it — an undeclared `std/…` import is refused
with the declaration named, so a custom std is one manifest entry away. The
site documents every unit from its `rho doc` output
([std](https://play-rho.github.io/rho/std/),
[libs](https://play-rho.github.io/rho/libs/)). The multi-file showcases are
`rho.toml` projects too: `examples/projects/` holds the std-library
applications, and `showcase/` holds the sized programs — logsum, mathpaper
and imgkit — each with its own test suite.

## The command line

`rho help` is the manual. Bare `rho --help` lists every command with one
line — `build`, `check`, `run`, `watch`, `test`, `fmt`, `lint`, `doc`,
`init` / `new`, `package`, `pack`, `sync`, `externs` — and `rho help
<command>` prints that command's page: its usage line, its flags, at least
one worked example, and its exit statuses. `rho --explain E0200` explains any
diagnostic code; the generated code index lives at
[docs/errors.md](docs/errors.md). A diagnostic can carry more than its
message — where the checker knows a root cause's second place it attaches a
NOTE with its own labeled snippet, a typo'd name carries a structured
suggestion, and the language server maps both to related information and
quick fixes:

```text
main.rho:1:33: error[E0200]: initializing 'x': expected 'i32', found 'string'
  |
1 | fn main() -> i32 { let x: i32 = "s"; 0 }
  |                                 ^^^

note: expected 'i32' because of this annotation
  |
1 | fn main() -> i32 { let x: i32 = "s"; 0 }
  |                           ^^^
```

`rho run` exits with the status `main()` returned, truncated to 0..255 like
any POSIX process — unless the run leaked: a program whose objects are still
alive when `main` returns fails with exit 1 and a report naming each leaked
type and its allocation site (`rho test` fails such a file the same way, and
`[build] allow-leaks = true` opts a build out). With
[wasmtime](https://wasmtime.dev/) on your `PATH`, `rho run <file>
--wasmtime` runs the same module there as a WASI command, and a compiled
module runs as it stands — `rho run app.wasm`. One source builds into every
artifact path — the npm library, the component and the WASI command; the
host matrix and the exact commands live in
[docs/hosts.md](docs/hosts.md).

Or skip the terminal: the
[playground](https://play-rho.github.io/rho/playground/) runs the same
compiler in your browser, with the language server's analysis behind the
editor — completion from the receiver's real type, hover, rename, an outline
panel and formatting.

### From a checkout

To run the CLI from the sources — or to work on rho itself — you need
Node.js 24 and pnpm 10:

```bash
git clone https://github.com/play-rho/rho.git
cd rho
pnpm install
pnpm build

node packages/cli/dist/cli.js run examples/fibonacci.rho
# fib(10) = 55
node packages/cli/dist/cli.js check examples/result.rho
# examples/result.rho: ok
```

### Run it on your desktop

The same compiler runs as a native desktop program:
[demo/electron](demo/electron/README.md) is a minimal Electron app with an
editor, live stdout/stderr panes and four built-in programs. The
host-harness integrations — running rho from JavaScript, a TypeScript host,
npm and the Electron runtime — are indexed in
[demo/README.md](demo/README.md).

## Benchmarks

```bash
pnpm build
node lab/bench-run.mjs
```

For each kernel in `lab/kernels/bench/` the runner reports the compile time,
the module size, the time to instantiate and run it in Node.js, the value
`main()` returned and the number of heap objects still alive afterwards,
which is always 0. With wasmtime on your `PATH` it also times each module
there. The performance lab behind the site's
[/bench page](https://play-rho.github.io/rho/bench/) is separate: `pnpm bench`
rewrites `lab/results/baseline.json`, the committed record the page renders.

## Repository layout

```text
examples/          Showcased rho programs; multi-file ones live in examples/projects/
demo/              The host-harness integrations (demo/README.md indexes them)
packages/          compiler, cli, std (the standard library, an ordinary rho package), lsp, playground, vite/esbuild/webpack plugins, the prettier plugin, register, the @rho-libs libraries, vscode, site
lab/               The performance lab: kernels, benchmark runners, committed results
tools/             Shared build helpers and the tests for examples/, demo/ and this file
spec/              The language overview, the charter, the roadmap, the style guide
docs/              Status, release gates, the error index, the engine matrix, the host matrix
```

## Development

```bash
pnpm build        # compile every package and build the website into packages/site/dist
pnpm test         # the fast suite: unit tests, end-to-end WebAssembly runs, CLI, LSP, site
pnpm typecheck
```

The release checklist a release must clear lives in
[docs/release-gates.md](docs/release-gates.md); `node tools/release-gate.mjs`
runs it in order (`--fast` skips the slow ones, `--list` prints them).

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

To look at the website locally:

```bash
pnpm --filter @play-rho/site build
pnpm --filter @play-rho/site preview   # http://127.0.0.1:4173/
node packages/site/test/browser.mjs --out /tmp/rho-site   # screenshots for review
```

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
