# rho

[![CI](https://github.com/play-rho/rho/actions/workflows/ci.yml/badge.svg)](https://github.com/play-rho/rho/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-0a7f73.svg)](LICENSE)
[![Website](https://img.shields.io/badge/website-play--rho.github.io%2Frho-0a7f73.svg)](https://play-rho.github.io/rho/)

A small, statically typed language that compiles to plain WebAssembly, with
reference-counted memory: no garbage collector, no pauses, and modules from a
few hundred bytes up — the emitted runtime is only what the program uses.

**[Try it in your browser](https://play-rho.github.io/rho/playground/)** ·
**[The docs](https://play-rho.github.io/rho/docs/)** — guide, cookbook, FAQ,
spec, style and interop under one roof · [Language overview](spec/overview.md) ·
[Charter](spec/charter.md) · [Changelog](CHANGELOG.md)

> rho is early work: the language and the tools still change often.
> [Status](#status) pins exactly what works today and what does not.

## Why rho

- **Deterministic memory.** Objects are reference-counted and freed the moment
  their last owner goes away. No collector runs by default and no pause
  interrupts the program, and `Weak[T]` observes a value without keeping it
  alive.
- **No null, no exceptions.** Absence is `Option[T]`, failure is `Result[T, E]`,
  and `?` hands an error straight back to the caller.
- **Data types, matched exhaustively.** `struct` and `enum` — with one or
  several payloads per variant, generic if you like — taken apart by a `match`
  that must cover every value, with or-patterns, guards, struct patterns,
  range patterns and float arms.
- **Strict numbers.** `i32`, `i64`, `f32`, `f64`, `byte`, `bool`, `char` and
  `string`. Nothing converts on its own; `as` converts what you ask for.
- **Code is a value.** Closures capture by value — a captured `let mut`
  variable becomes a shared cell — function types sit in parameters, fields and
  collection elements, and your own generic types and functions are checked
  once per instantiation.
- **One compiler, every tool.** The command line, the language server, the
  formatter and the playground call the same package, written in TypeScript
  with no runtime dependencies.

## The target

rho is a general-purpose, statically typed, WebAssembly-first language built
around deterministic behavior and performance. The first stage makes
JavaScript/TypeScript libraries excellent on the web and painless on Node —
write a library in rho, publish it to npm, and call it from JS/TS without
knowing rho exists. wasmtime, CLI programs and other component/WASI hosts use
the same compiler through their own artifacts; file, image and data-format
libraries grow incrementally.

rho compiles to standard WebAssembly (linear memory, WASI preview1 for I/O:
`fd_write` for output, `fd_read` for input). The IR and the memory model stay
portable, and native backends remain an open future direction — possibly in
rho, possibly as a separate `rho-native` project — with no commitment today
([the charter](spec/charter.md)).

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

Errors are values. `?` leaves the enclosing function early with the `Err`, so
the happy path stays flat, and string templates interpolate with
compile-time checked format specs — `"${x:.2}"` pins a float to two decimals
(the [guide's strings stop](https://play-rho.github.io/rho/docs/guide/) walks
every spec knob in one page):

```rho
// Errors are values: failure is Result[T, E], and `?` hands
// the error straight back to the caller. The constructors spell
// bare — Some/None/Ok/Err resolve by the expected type.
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

The run prints `84 / 2 = 42` and `pi is about 3.14`, and `main` answers `0`.

The error type is the program's own choice, in two tiers. A reusable
library's public API answers a nameable, matchable error type — a `pub`
enum or struct the caller matches, like `std/fs`'s `IoError` — while an
application, a script or an example may return `Result[T, string]`, reuse
the library's error type as its own, or mint a small project enum, and
`From` bridges are written only where two distinct error types actually
meet. The JSON example below carries a plain `string` error: one bridge
where `std/json`'s positioned `JErr` meets it, then `?` at every crossing:

```rho
// The JSON example: plain application errors. One bridge — where the
// library's JErr meets the program's string error — and every
// crossing after it is a plain `?`.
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
      Some(v) => { total += v; },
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
error enum and no bridge (the
[guide's errors stop](https://play-rho.github.io/rho/docs/guide/) runs the
file-reading command and matches the library's error at the call).

The surface around these two programs: control flow is expression-shaped —
`for` walks ranges (`for n in 1..5`), arrays, strings and map entries
(`for (key, value) in map`), `if let` / `while let` unwrap one pattern, and
`let ... else` binds one and leaves on a miss. Trait bounds dispatch
statically, `dyn Trait` boxes a value behind a vtable,
and the operator traits let `+` and `==` work on your own types. Value
structs, fixed arrays `[T; N]`, slices (`Slice[T]`), `mut self` methods,
`Show` printers and top-level `const` round out the types. Printing goes out
over WASI `fd_write`, a program can span files (`import "std/json";` names a
standard-library unit, used qualified like any module), and `rho init`
scaffolds a whole project. The [language overview](spec/overview.md) tours
the language and maps the rule-by-rule reference (`spec/reference/`); the
[docs hub](https://play-rho.github.io/rho/docs/) teaches it with runnable
cards.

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
`extern "ns" class` declares a host object rho calls into. The heap law
holds across the boundary: the glue exposes the module's exit-time leak
counter as `liveObjects()`, and a crossing that leaves nothing behind
reads `0`.

Closures out. The host stores the callable and fires it on its own turns —
an event listener is the shape. The run prints `the host fired 42`: the
host fired the callable twice between the registering call and the read
back, the closure's captured `hits` stayed alive across the turns, and the
mutation came home.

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
generated class: construction hands JavaScript a live pointer the class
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
the same method call refuses — `Decoder.scale: use after dispose is
refused — the instance was released; construct a new Decoder` — and the
declarations carry the class whole, `[Symbol.dispose]()` included, so a
TypeScript `using` block releases the instance the way the language's own
scope exit does.

A long call answers a Promise. `#[export(worker)]` marks an export whose
call runs on a worker instance of the same module — its own memory and
heap, its own trap record — the result crossing by value and a trap
rejecting with the error the main instance would have thrown. The run
prints `crunch(1000) = 499500`; the declarations spell the same row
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
package's `.d.ts` and writes the extern declarations as ordinary rho, in
the formatter's own shape, for the project to edit and commit:

```sh
rho externs from ./window.d.ts --ns dom
# wrote src/externs/window.rho (8 members, namespace "dom")
# skipped Window.fetch — the result — the generic type 'Promise<string>' is outside the boundary set (only Array[T] crosses)
```

```rho
// Extern declarations for window — generated by `rho externs from`;
// ordinary rho: edit and commit. Each class is one host object; the
// members map the .d.ts's surface onto the boundary value table's kinds.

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

The types map onto the boundary's value table — numbers to `f64`, a
callback to an `fn` value, `T | null` to `Option[T]`, a class reference to
an opaque handle — and a member the mapping cannot carry is skipped and
named, never guessed at. A `throws` extern group goes further: the
generated wrapper catches the host's exception into the call's own
`Result[T, JsError]`, so a `TypeError` and its message read back in rho as
`Err` fields. The [interop page](https://play-rho.github.io/rho/interop/)
walks both directions with full hosts, and [spec/abi.md](spec/abi.md) is the
boundary's contract.

## Status

The complete, tested list of what works is [docs/status.md](docs/status.md) —
one line per claimcheck probe, generated from the registry
`tools/claimcheck.mjs` runs, so every line is a claim the real pipeline
(compile, run, leak check) verifies. `tools/syntax-index.test.mjs` holds the
language's syntax surface to the same law: one compiling, running index file
per construct under `tests/syntax/`, each checked against the spec. Not on
the VS Code Marketplace yet.

## Get started

The packages are not on a registry yet — build the `rho` command from this
repository (Node.js 24 or later is the only requirement):

```sh
pnpm install && pnpm build
alias rho='node /path/to/this/repo/packages/cli/dist/cli.js'
```

`rho init` scaffolds a project — `rho.toml`, `src/main.rho`, a
`src/main.test.rho`, a README and a `.gitignore` for `/target` — and `rho run`
inside it compiles the project and runs the built module:

```sh
rho init hello
cd hello
rho run
# hello, world
```

`rho init --lib sample` scaffolds a library project the same way — the public
module, its std/test suite and the npm dev scripts, with `rho build --lib`
writing the publishable artifact set; the authoring guide is
[docs/libraries.md](docs/libraries.md).

`rho run` exits with the status `main()` returned, truncated to 0..255 like
any POSIX process — unless the run leaked: a program whose objects are still
alive when `main` returns fails with exit 1 and a report naming each leaked
type and its allocation site (`rho test` fails such a file the same way; the
report's fix note names the `Weak[T]` spelling that breaks a cycle, and
`[build] allow-leaks = true` opts a build out). With
[wasmtime](https://wasmtime.dev/) on your `PATH`,
`rho run <file> --wasmtime` runs the same module there as a WASI command, and
a compiled module runs as it stands — `rho run app.wasm`, including the file
the playground's Download button hands you. One rho source builds into every
artifact path — the npm library, the component and the WASI command, each on
its own host; the host matrix and the exact commands live in
[docs/hosts.md](docs/hosts.md). `rho build`, `rho check`, `rho
fmt`, `rho test`, `rho bench`, `rho doc` and `rho package` follow the same
shape, all project-aware when a `rho.toml` is present. `rho bench` measures
`*.bench.rho` files — each one's `main` speaks std/bench's summarize line
per kernel, the runner guards the machine's quiet before reporting (the
wall-measurement recipe in `lab/notes/`), and `rho bench --baseline` holds
today's numbers against a results record as the per-commit regression gate.

Or skip the terminal: the
[playground](https://play-rho.github.io/rho/playground/) runs the same
compiler in your browser, with the language server's analysis behind the
editor — completion from the receiver's real type, hover, rename, an outline
panel and formatting.

### Run it on your desktop

The same compiler runs as a native desktop program:
[demo/electron](demo/electron/README.md) is a minimal Electron app with an
editor, live stdout/stderr panes and four built-in programs:

```sh
cd demo/electron
pnpm install && pnpm build
npx electron .          # the window
npx electron . --smoke  # the pinned headless proof: runs every built-in, exits 0
```

The host-harness integrations — running rho from JavaScript, a
TypeScript host, npm and the Electron runtime — are indexed with one
purpose, one run command and one pin apiece, in
[demo/README.md](demo/README.md).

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

## Tools

`rho help` is the manual. Bare `rho --help` lists every command with one line
— `build`, `check`, `run`, `watch`, `test`, `fmt`, `lint`, `doc`, `init` /
`new`, `package` — and `rho help <command>` (or `rho <command> --help`)
prints that command's page: its usage line, its flags as an options list, at
least one worked example, and the command's exit status. The pages never
enumerate what another surface owns — `rho lint --list` prints the lint
registry, and `rho --explain E0200` explains any diagnostic code, whose
generated index lives at [docs/errors.md](docs/errors.md).

A diagnostic can carry more than its message. Where the checker knows a root
cause's second place it attaches a NOTE — the written annotation a type
mismatch came from, the pattern whose dropped bindings a use reads through —
and the report prints it under the main diagnostic in the rustc shape, its
own labeled snippet:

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

A typo'd name carries a structured suggestion (`help: did you mean 'count'?`),
and a refusal whose cure is one sentence away carries a `help:` footer. The
language server maps the notes to related information and the quick fixes
match on the diagnostic's structured data, never on the message text.

## Packages

The npm story splits the project in two, on purpose: **`@play-rho/compiler`
is the toolchain** (browser-safe, zero Node-only APIs in its main entry —
everything a program needs to compile) and **`@play-rho/std` is the library**
(the `.rho` units as npm-packageable sources — everything a program needs to
import). Beside the compiler sits **`@play-rho/core`**, the toolchain's
runtime package: the allocator, reference counting, container layouts and
primitives the compiler emits into every module, documented as an interface
by its generated surface record. Kept separate, each consumer depends on
exactly what it uses.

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
tarballs share one `<version>` (`rho version` prints it). What each package
is: `compiler`, `cli` (the `rho` command), `std`, `lsp` (the language
server), `playground`, the three bundler plugins (`vite-plugin`,
`esbuild-plugin`, `webpack-plugin` — import `.rho` files directly at build
time), the prettier plugin (`prettier-plugin-rho` — `.rho` formatting
through prettier, answering the same canonical bytes `rho fmt` writes),
`register` (`node --import @play-rho/register app.mjs` runs `.rho`
files from Node) and `resolver` (the shared manifest reader the CLI
resolves projects through) are the eleven the recipe packs; `packages/vscode` (the `rho`
extension, not on the Marketplace yet) and `packages/site` (the website) are
workspace-only. The third-party dependencies — vite, esbuild, webpack, the
CodeMirror packages — come from the registry as usual.

Beside the toolchain sit the **`@rho-libs/*` extension libraries** — the
packages a program installs on purpose: `collections` (deque, pqueue,
bitset, lru), `binary` (the byte-cursor Reader/Writer, the wire-format
codec, DEFLATE), `crypto`, `decimal`, `csv`, `ini`, `xml`, `graphics`
(images, 2D geometry, 3D linear algebra, color, TrueType fonts, SVG, the
design compositor, hyphenation, TeX typesetting, PDF writing, meshes),
`audio` (clips, DSP, WAV, video, streaming blocks), `web` (canvas,
WebAudio, serial, WebGL, WebGPU, WebCodecs — the host-bound surfaces riding
the JavaScript boundary above) and `nn`. The law is one directory per
package under `packages/rho-libs/`: a single-module package takes its
module's name (`@rho-libs/csv` ships `csv.rho`), a multi-module one ships
its modules and its `rho.toml` manifest at the package root. Every package
releases at the toolchain's version and names exactly its catalog's
dependencies — graphics pulls std and binary, every other package std
alone — so installing one package brings what its imports need and nothing
else.

A consumer declares the dependency and imports under the unscoped name —
the scope is the npm identity, the prefix is the import path (npm installs;
the compiler never fetches):

```toml
[dependencies]
"@rho-libs/graphics" = { npm = "^0.1.0" }
```

`import "graphics/color";` then resolves under
`node_modules/@rho-libs/graphics`; the
[site's libs reference](https://play-rho.github.io/rho/libs/) documents every
module from its `rho doc` output.

## Written in rho

`std/` is the standard library — verified rho units covering JSON and TOML,
regular expressions, text and Unicode, the number and byte kits (bigint,
math, hex, base64), the system services (`fs`, `net`, `process`, `clock`,
`env`), property-based testing, benchmarking and more. It is an ordinary
npm package like any other: `@play-rho/std` (`packages/std`) ships the
units as plain `.rho` sources, a program declares the dependency in its
`rho.toml` (`std = { package = "@play-rho/std", version = "^0.1.0" }`) and
installs it with npm, and nothing injects it — an undeclared `std/…` import
is refused with the declaration-and-install cure, so a custom std is one
manifest entry away. The
[site's std reference](https://play-rho.github.io/rho/std/) documents every
unit from its `rho doc` output. The extension libraries — CSV and
INI, XML, DEFLATE and the byte-level kit, crypto, fixed-point decimals,
PNG images and 2D geometry, TrueType fonts, TeX typesetting, PDF writing,
audio and DSP, neural networks, the web bindings — are the `@rho-libs/*`
packages ([Packages](#packages)), installed only when a program imports
them. An unused unit contributes nothing: dead-code elimination runs per
function from the program's roots.

The multi-file showcases are `rho.toml` projects too: `examples/projects/`
holds the std-library applications (among them `csvjson`, the CSV-to-JSON
converter, and `rholex`, a tokenizer for rho itself), and `showcase/` holds
the sized programs: logsum (a service-log summarizer), mathpaper (a math
paper typesetter) and imgkit (an image toolkit), each with its own test
suite. [demo/README.md](demo/README.md) indexes the host-harness
integrations; the [examples gallery](https://play-rho.github.io/rho/docs/examples/)
lists the showcased programs, every one compiled and run by the test suite.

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

The release gates — the runnable checklist a release must clear, each gate
naming its verifying command — live in
[docs/release-gates.md](docs/release-gates.md); `node tools/release-gate.mjs`
runs them in order (`--fast` skips the slow ones, `--list` prints them).

A few rules the repository keeps:

- **`examples/*.rho` are the only place showcased programs are written.** What
  an example computes is pinned by the real suites under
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

The first milestone is a usable JavaScript/TypeScript library toolchain:
write a library in rho, publish it to npm, and call it from JS/TS without
knowing rho exists — with the browser as the primary experience, Node working
with the same package, and wasmtime/component artifacts from the same source.
File formats and more host APIs are added incrementally as separate library
items. There is no fixed 1.0 scope yet, and native backends are an open
direction rather than a forbidden one ([the charter](spec/charter.md)).

The working list is [todo.md](todo.md); the stage-by-stage landed state is
[spec/roadmap.md](spec/roadmap.md).

## History

rho is a from-scratch restart. The two earlier lines of the project, which
aimed at self-hosting and native backends first, are kept on the branches
`backup/first-pass` and `backup/second-pass`.

## License

[MIT](LICENSE)
