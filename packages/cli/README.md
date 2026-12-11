# @play-rho/cli

The `rho` command for [rho](https://github.com/play-rho/rho), a small
WebAssembly-first programming language: build, check, run, test and format rho
programs, and manage manifest-based rho projects.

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
rho test                                # run every *.test.rho under the cwd
rho fmt src/                            # format *.rho files in place
```

`rho run` executes the compiled module with the WebAssembly engine built into
Node.js and exits with the status `main()` returned, truncated to 0..255. With
[wasmtime](https://wasmtime.dev/) on your `PATH`, `--wasmtime` runs the same
module there as a WASI command instead. `rho test` runs `*.test.rho` files and
checks their `// expect:` and `// expect-print:` headers; `rho fmt --check`
verifies files are formatted and writes nothing. The formatter never drops a
comment: a file whose comment it cannot place is left untouched.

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

## License

[MIT](./LICENSE)
