# @play-rho/cli

The `rho` command for [rho](https://github.com/play-rho/rho), a small
WebAssembly-first programming language: build, check, run, test, format and
document rho programs, and manage manifest-based rho projects.

## Install

```bash
npm install -g @play-rho/cli
```

Before the packages are on a registry, a checkout consumes them as tarballs:
name the cli tarball and the compiler tarball it depends on in one global
install — npm resolves the `^0.1.0` range against the sibling tarball named
in the same command (packed with `pnpm pack`, which rewrites the
`workspace:^` ranges; see the root README's tarballs section for the whole
eleven-tarball recipe):

```sh
pnpm --filter @play-rho/cli --filter @play-rho/compiler pack --pack-destination /tmp/rho-packs
npm install -g /tmp/rho-packs/play-rho-cli-<version>.tgz \
               /tmp/rho-packs/play-rho-compiler-<version>.tgz
rho version                          # rho <version> — the tarballed toolchain on your PATH
```

## Single files

```bash
rho build program.rho -o program.wasm   # compile to a WebAssembly binary
rho check program.rho                   # type-check without emitting a module
rho run program.rho                     # compile and run main()
rho run program.wasm                    # run a compiled module as it stands, no recompile
rho run program.rho --wasmtime          # run through an external wasmtime
rho run program.rho --extern env=shim.mjs  # supply the externs' host functions
rho test                                # run every *.test.rho under the cwd
rho fmt src/                            # format *.rho files in place
rho doc program.rho                     # emit the pub API reference as markdown
rho watch program.rho --run             # recompile on every save, re-run on each
```

`rho run` executes the compiled module with the WebAssembly engine built into
Node.js and exits with the status `main()` returned, truncated to 0..255. With
[wasmtime](https://wasmtime.dev/) on your `PATH`, `--wasmtime` runs the same
module there as a WASI command instead. `--extern [<namespace>=]<module.mjs>`
gives a program's `extern` declarations their host functions: the ES module is
imported by the path (against the working directory), its default export —
when an object — is the namespace's function table and otherwise its named
exports are, and the functions are raw wasm imports (i32/f32/f64 as JS
numbers, i64 as `BigInt`; a rich `string`/`Bytes` extern crosses as the heap
pointer, so the shim manages the boundary's borrow-and-allocate handshake
itself). The
namespace spelled alone is `env`; `wasi_snapshot_preview1` and `rho` are the
run's own namespaces and refuse the flag; a wanted function no shim exports is
a clean error naming every missing pair; `--extern` repeats per namespace and
is refused together with `--wasmtime`, which cannot link host functions. A
built-in `rho_clock` namespace carries the monotonic/wall clock pair
`std/clock` wraps, so a clock-reading program runs with no flag —
`--extern rho_clock=<module.mjs>` replaces it, and `--wasmtime` refuses a
clock-reading module outright. A `.wasm` argument skips compilation: the
module's bytes run as they stand through the same engine and host checks,
with the `rho.oom` hook bound when the module's own imports declare it; its
`rho_abi` section is checked first, so a module another compiler generation
built is refused with the mismatch message and bytes that carry no section
are refused as not a rho module — while the build flags and `--profile`,
which shape compilation, refuse beside a `.wasm`.
`rho test` runs `*.test.rho` files and judges each by its run's exit
status — 0 passes, anything nonzero fails — with the run's own output
shown under a failing line; a test states its expectations in code
(std/test's `Suite`, whose `exitCode(s)` is `main`'s return), never in
comment headers. `rho fmt --check`
verifies files are formatted and writes nothing. The formatter never drops a
comment: a file whose comment it cannot place is left untouched. Every
command has a manual (`rho build --help` or `rho help build`) spelling its
flags and rules; `rho version` prints the toolchain version.

The compiler also emits more than a bare module: `rho build --dts` writes
TypeScript declarations for the exported `pub fn`s beside the module,
`rho build --web` writes a browser-ready ES-module glue instead (one
validated method per export — the glue
[`@play-rho/vite-plugin`](https://github.com/play-rho/rho/tree/master/packages/vite-plugin)
serves for `.rho` imports), and `rho build --lib` writes the publishable
library package — the standalone shape by default: one wasm carries its own
runtime, and the set is wasm + glue + declarations + `abi.json` + a
`package.json` skeleton. `--shared` builds the dynamic shape instead — the
module imports the `rho.core` surface and the glue acquires the runtime
from `@play-rho/runtime` or takes a core instance (a core provider build's
exports object) in its options, one runtime serving every library the app
ships — and `--both` writes the two shapes side by side; `--names` keeps the
name section a release lib build strips. Both glues are ES modules. A `--web` glue lands in the project that builds
it, so that project's package must say `"type": "module"` (or the glue must
be renamed `.mjs`) — requiring the `.js` glue from a CommonJS package fails
with `Cannot use 'import.meta' outside a module`. The `--lib` skeleton's
own `package.json` already declares `"type": "module"`, so the installed
glue imports as ESM no matter what the consuming app's package.json says.
`rho check` and `rho build` accept `--diagnostics json` for tooling.

`rho doc` writes the module's public API — pub fns with signatures, structs,
enums, traits and impl blocks — as markdown on stdout (or to `--out <file>`),
deterministically in declaration order. A declaration described by contiguous
`///` comment lines directly above it shows those lines as its description;
a blank line or any other comment ends the run, and non-pub items are not
listed. `rho doc --builtins` documents the builtin types, their methods and
the builtin functions from the compiler's own tables. Inside a project with
no file argument, the manifest's entry module is documented.

## Machine-readable output

The commands that report on your code speak for a machine as well as for a
person. `rho test --reporter junit|json` writes the run's results as JUnit
XML or rho's own JSON shape — one `testsuite` per test file, one `testcase`
per suite run, failures carrying the rho source location the runner resolved,
the suite's own stdout in `system-out`, durations the runner timed; the exit
status is still the run's verdict. `rho lint --format sarif|json` writes the
findings as SARIF 2.1.0 — the driver's rules are the diagnostics registry's
rows imported, never duplicated, and one result per finding or refusing error
carries its location, warnings to warnings and errors to errors — or as rho's
own findings shape with the tallies and fixability. `rho fmt --format json`
writes the pass's per-file rows: the files changed (or, under `--check`, the
files that would change), the files already in formatted form, the files the
never-lose-a-comment rule left byte-for-byte alone, and the failures with
their reasons (`--diff` refuses the JSON reporter — one document per
channel). A reporter's document is the whole of stdout: it is written
synchronously, so a document larger than the pipe buffer lands whole, and the
human rendering stays off the channel. An unknown reporter or format name is
a usage refusal whose message names the valid values.

The exit code tells a CI whether the invocation or the program was wrong.
Every command exits 2 for a usage refusal — an unknown flag or command, a bad
flag value, a flag pair that refuses each other, an input or project that
does not resolve, an unknown reporter or format name — and 1 for a compile
failure and every run verdict. The one exception is deliberate: `rho bench`'s
quiet gate keeps its own 2, because a gate refusal is the measurement's
verdict, not the invocation's. Each command's manual (`rho help <command>`)
states its exit statuses in its Exit row.

Every command accepts `--quiet`/`-q` and `--verbose` as global flags. Quiet
drops the progress chatter — the profile-selection line, the passing test
verdicts, the per-file fmt and lint lines; verbose adds the per-step lines
(the compile, check and per-file steps, on stderr, so a command's stdout
stays parseable). Diagnostics and refusals print either way.

## Projects

Inside a directory with a `rho.toml` manifest, `rho build`, `rho run`,
`rho check`, `rho doc` and `rho test` work on the whole project. The
project can also be named from anywhere instead of cd-ed into: a directory
argument (`rho run ../my-project`) or a `rho.toml` path acts on the project
it sits in, and `rho package` takes the same argument.

```toml
[package]
name = "hello"
version = "0.1.0"
# entry defaults to src/main.rho
```

```bash
rho init my-project   # or: rho new my-project — scaffold a hello-world project
cd my-project
rho build             # writes target/my-project/my-project.wasm
rho run               # builds, then runs the built module
rho test              # runs every *.test.rho under the project
rho package           # writes target/package/my-project-0.1.0.zip (wasm + sources + manifest)
```

A `[dependencies]` table in `rho.toml` maps a name to a directory inside the
project (`geom = "vendor/geom"`) or to an npm-installed package
(`words = { npm = "^4.0.0" }` — resolved against the nearest
`node_modules/words`, which `npm install` put there). An import whose first
path segment names a dependency routes into it: `import "geom/vec";`.
There is no registry of rho's own, no git resolution and no lockfile: a path
dependency is vendored into the project, an npm dependency is fetched by
npm, and the toolchain itself never fetches.

### Build options

The optional `[build]` section of `rho.toml` shapes the compiled module's
linear memory and how out of memory is reported:

```toml
[build]
# How a failed memory grow reports: "trap" (the default) fills the trap
# record in the module's memory and traps; "hook" imports rho.oom and
# throws a catchable error instead. Either way the report names the
# refused size, the allocating site where one exists, and the pages the
# run reached against the maximum.
oom = "trap"
# Linear memory in 64 KiB pages: the initial size (1..65536, default 1),
# an optional maximum, or fixed-memory = true to pin the maximum at the
# initial size (memory never grows). Set max-pages deliberately: an unset
# maximum pins nothing, and a program that allocates in a loop runs until
# it exhausts wasm32's whole 4 GiB (65,536-page) space.
initial-pages = 1
# max-pages = 16
# fixed-memory = false
# The module's name, written into the wasm name section for profilers.
# module-name = "hello"
```

`rho build`, `rho run`, `rho test` and `rho package` accept
`--initial-pages N`, `--max-pages N`, `--stack-budget N`, `--fixed-memory`
and `--oom-hook`; each flag overrides its manifest key. An `oom = "hook"`
module needs the in-process engine — `rho run --wasmtime` refuses it,
because wasmtime cannot provide the hook.

### Build profiles

The optional `[profiles.<name>]` tables name whole build shapes and a
command selects one with `--profile <name>` (`rho build`, `rho run`,
`rho test`, `rho package`). A profile carries the same keys as `[build]` —
`oom`, `initial-pages`, `max-pages`, `fixed-memory`, `stack-budget`,
`module-name`, `dts`, `features`, `debug`, `overflow` — where `features = []`
rejects every SIMD call at its site with E0213 (for engines without wasm
SIMD support) and `debug = true` compiles the `debug_assert` checks.
`overflow = "trap"` keeps the `i32`/`i64` `+`/`-`/`*` overflow traps in a
release build (the default `"wrap"` keeps wasm's silent wrap). The
precedence is one chain, each
layer overriding the previous: the compiler defaults, then `[build]`, then
the selected profile (only the keys it spells), then the command's flags.
Without `--profile` the `[build]` section applies as is.

Not every combination is safe to enable together, and the compatibility
matrix rejects the unsafe ones: `fixed-memory` with an explicit
`max-pages` (in one table, or across `[build]` and a profile — a flag
stays an override), `oom = "hook"` under `--wasmtime`, and `features = []`
against a program that calls a SIMD builtin. The CLI's `--help` spells the
full rules, and the [guide's Build profiles
section](https://play-rho.github.io/rho/docs/guide/) shows an example.

## License

[MIT](./LICENSE)
