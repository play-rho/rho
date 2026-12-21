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

WebAssembly first. rho compiles to standard WebAssembly (linear memory, WASI
preview1 for I/O: `fd_write` for output, `fd_read` for input). The IR and the
memory model stay portable ([the charter](spec/charter.md)).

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

fn main() -> i32 {
  fib(10)
}
```

`fib(10)` answers `55`.

Errors are values. `?` leaves the enclosing function early with the `Err`, so
the happy path stays flat, and string templates interpolate with
compile-time checked format specs — `"${x:.2}"` pins a float to two decimals
(the [guide's strings stop](https://play-rho.github.io/rho/docs/guide/) walks
every spec knob in one page):

```rho
// Errors are values: failure is Result[T, E], and `?` hands
// the error straight back to the caller.
fn divide(a: i32, b: i32) -> Result[i32, string] {
  if b == 0 {
    return Result.Err("division by zero");
  }
  Result.Ok(a / b)
}

fn report(a: i32, b: i32) -> Result[string, string] {
  let q = divide(a, b)?;
  Result.Ok("${a} / ${b} = ${q}")
}

fn main() -> i32 {
  match report(84, 2) {
    Result.Ok(line) => println(line),
    Result.Err(msg) => println("refused: ${msg}"),
  }
  println("pi is about ${3.14159:.2}");
  0
}
```

The run prints `84 / 2 = 42` and `pi is about 3.14`, and `main` answers `0`.

The surface around these two programs: control flow is expression-shaped —
`for` walks ranges (`for n in 1..5`), arrays, strings and map entries
(`for (key, value) in map`), and `if let` / `while let` unwrap one pattern.
Trait bounds dispatch statically, `dyn Trait` boxes a value behind a vtable,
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

`rho run` exits with the status `main()` returned, truncated to 0..255 like
any POSIX process — unless the run leaked: a program whose objects are still
alive when `main` returns fails with exit 1 and a report naming each leaked
type and its allocation site (`rho test` fails such a file the same way; the
report's fix note names the `Weak[T]` spelling that breaks a cycle, and
`[build] allow-leaks = true` opts a build out). With
[wasmtime](https://wasmtime.dev/) on your `PATH`,
`rho run <file> --wasmtime` runs the same module there as a WASI command, and
a compiled module runs as it stands — `rho run app.wasm`, including the file
the playground's Download button hands you. `rho build`, `rho check`, `rho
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

The runnable demos are indexed by kind, with one-line proofs and exact
commands, in [demo/README.md](demo/README.md).

### From a checkout

To run the CLI from the sources — or to work on rho itself — you need
Node.js 24 and pnpm 10:

```bash
git clone https://github.com/play-rho/rho.git
cd rho
pnpm install
pnpm build

node packages/cli/dist/cli.js run examples/01-fibonacci.rho
# 55
node packages/cli/dist/cli.js check examples/03-result.rho
# examples/03-result.rho: ok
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
pnpm --filter @play-rho/compiler --filter @play-rho/cli --filter @play-rho/vite-plugin \
    --filter @play-rho/register --filter @play-rho/esbuild-plugin --filter @play-rho/webpack-plugin \
    --filter @play-rho/lsp --filter @play-rho/playground --filter @play-rho/std \
    --filter @play-rho/prettier-plugin-rho \
    pack --pack-destination /tmp/rho-packs
mkdir -p /tmp/rho-consumer && cd /tmp/rho-consumer && npm init -y >/dev/null
npm install /tmp/rho-packs/play-rho-compiler-<version>.tgz \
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

Every workspace package declares the compiler's `VERSION`, so the ten
tarballs share one `<version>` (`rho version` prints it). What each package
is: `compiler`, `cli` (the `rho` command), `std`, `lsp` (the language
server), `playground`, the three bundler plugins (`vite-plugin`,
`esbuild-plugin`, `webpack-plugin` — import `.rho` files directly at build
time), the prettier plugin (`prettier-plugin-rho` — `.rho` formatting
through prettier, answering the same canonical bytes `rho fmt` writes) and
`register` (`node --import @play-rho/register app.mjs` runs `.rho`
files from Node) are the ten the recipe packs; `packages/vscode` (the `rho`
extension, not on the Marketplace yet) and `packages/site` (the website) are
workspace-only. The third-party dependencies — vite, esbuild, webpack, the
CodeMirror packages — come from the registry as usual.

## Written in rho

`std/` is the standard library the toolchain ships — verified rho units
covering JSON, CSV and INI, regular expressions, DEFLATE/PNG images, 2D
geometry, TrueType fonts, TeX typesetting, PDF writing, audio and DSP, neural
networks, property-based testing and more; the
[site's std reference](https://play-rho.github.io/rho/std/) documents every
unit from its `rho doc` output, and `packages/std` is the npm-packageable
copy that pins a project's std version. An unused unit contributes nothing:
dead-code elimination runs per function from the program's roots.

`demo/tools/` carries the verified command-line tools written in rho — a JSON
tool, a CSV-to-JSON converter, an INI parser and a tokenizer for rho itself —
and `showcase/` holds the sized programs: logsum (a service-log summarizer),
mathpaper (a math paper typesetter) and imgkit (an image toolkit), each a
`rho.toml` project with its own test suite. [demo/README.md](demo/README.md)
indexes the demos; the [examples gallery](https://play-rho.github.io/rho/docs/examples/)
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
demo/              The runnable demos, by kind (demo/README.md indexes them)
std/               The standard library: units the toolchain ships as the builtin `std` dependency
packages/          compiler, cli, std, lsp, playground, vite/esbuild/webpack plugins, the prettier plugin, register, vscode, site
lab/               The performance lab: kernels, benchmark runners, committed results
tools/             Shared build helpers and the tests for examples/, demo/ and this file
spec/              The language overview, the charter, the roadmap, the style guide
docs/              Status, release gates, the error index, the engine matrix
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

1. **0.1: close the gaps.** Output, strings, generic types, closures, `for`
   loops, trait bounds, multi-file programs and the missing operators and
   patterns are in, each with its tests — the 0.1 pattern work is complete.
2. **Self-hosting is a long-term option, not the 0.2 goal.** The "compile rho
   with rho" plan is retired: a self-hosted compiler is a wasm program with
   its own start-up, size and iteration costs, traded against the property
   the toolchain is built on — the whole toolchain runs anywhere JavaScript
   runs. It is re-evaluated against the browser-compiler property once the
   WebAssembly story meets the release gates ([the charter](spec/charter.md)).

The stage-by-stage plan is [spec/roadmap.md](spec/roadmap.md).

## History

rho is a from-scratch restart. The two earlier lines of the project, which
aimed at self-hosting and native backends first, are kept on the branches
`backup/first-pass` and `backup/second-pass`.

## License

[MIT](LICENSE)
