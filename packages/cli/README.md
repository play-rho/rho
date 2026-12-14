# @play-rho/cli

The `rho` command for [rho](https://github.com/play-rho/rho), a small
WebAssembly-first programming language: build, check, run, test, format and
document rho programs, and manage manifest-based rho projects.

## Install

```bash
npm install -g @play-rho/cli
```

## Single files

```bash
rho build program.rho -o program.wasm   # compile to a WebAssembly binary
rho check program.rho                   # type-check without emitting a module
rho run program.rho                     # compile and run main()
rho run program.rho --wasmtime          # run through an external wasmtime
rho run program.rho --extern env=shim.mjs  # supply the externs' host functions
rho test                                # run every *.test.rho under the cwd
rho fmt src/                            # format *.rho files in place
rho doc program.rho                     # emit the pub API reference as markdown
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
pointer, so the shim implements the boundary's borrow/alloc law itself). The
namespace spelled alone is `env`; `wasi_snapshot_preview1` and `rho` are the
run's own namespaces and refuse the flag; a wanted function no shim exports is
a clean error naming every missing pair; `--extern` repeats per namespace and
is refused together with `--wasmtime`, which cannot link host functions.
`rho test` runs `*.test.rho` files and
checks their `// expect:` and `// expect-print:` headers; `rho fmt --check`
verifies files are formatted and writes nothing. The formatter never drops a
comment: a file whose comment it cannot place is left untouched.

`rho doc` writes the module's public API — pub fns with signatures, structs,
enums, traits and impl blocks — as markdown on stdout (or to `--out <file>`),
deterministically in declaration order. A declaration described by contiguous
`///` comment lines directly above it shows those lines as its description;
a blank line or any other comment ends the run, and non-pub items are not
listed. `rho doc --builtins` documents the builtin types, their methods and
the builtin functions from the compiler's own tables. Inside a project with
no file argument, the manifest's entry module is documented.

## Projects

Inside a directory with a `rho.toml` manifest, `rho build`, `rho run` and
`rho test` work on the whole project:

```toml
[package]
name = "hello"
version = "0.1.0"
# entry defaults to src/main.rho
```

```bash
rho init my-project   # or: rho new my-project — scaffold a hello-world project
cd my-project
rho build             # writes target/hello/hello.wasm
rho run               # builds, then runs the built module
rho test              # runs every *.test.rho under the project
rho package           # writes target/package/hello-0.1.0.zip (wasm + sources + manifest)
```

### Build options

The optional `[build]` section of `rho.toml` shapes the compiled module's
linear memory and how out of memory is reported:

```toml
[build]
# How a failed memory grow reports: "trap" (the default) fills the trap
# record in the module's memory and traps; "hook" imports rho.oom and
# throws a catchable error instead.
oom = "trap"
# Linear memory in 64 KiB pages: the initial size (1..65536, default 1),
# an optional maximum, or fixed-memory = true to pin the maximum at the
# initial size (memory never grows).
initial-pages = 1
# max-pages = 16
# fixed-memory = false
# The module's name, written into the wasm name section for profilers.
# module-name = "hello"
```

`rho build`, `rho run`, `rho test` and `rho package` accept
`--initial-pages N`, `--max-pages N`, `--fixed-memory` and `--oom-hook`;
each flag overrides its manifest key. An `oom = "hook"` module needs the
in-process engine — `rho run --wasmtime` refuses it, because wasmtime cannot
provide the hook.

## License

[MIT](./LICENSE)
