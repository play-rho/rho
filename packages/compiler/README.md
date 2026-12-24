# @play-rho/compiler

The compiler for [rho](https://github.com/play-rho/rho), a small
WebAssembly-first programming language. Pure TypeScript with zero Node-only
dependencies, so it runs in Node.js and in the browser (the
[rho playground](https://play-rho.github.io/rho/playground/) bundles it
directly).

The pipeline: lexer → error-recovering parser → type checker → IR →
deterministic reference-counting pass (verified by a balance checker) →
WebAssembly emitter targeting a standard linear-memory module. Input and
output go over WASI preview1 (`fd_write`, `fd_read`).

## Install

```bash
npm install @play-rho/compiler
```

The package is ESM-only: every entry of its `exports` map carries an `import`
condition and no `require` or `default`, so `require("@play-rho/compiler")`
is refused with `ERR_PACKAGE_PATH_NOT_EXPORTED`. Import it from an ES module —
a `.mjs` file, or any file in a package whose `package.json` sets
`"type": "module"`.

Before the packages are on a registry, a checkout consumes them as tarballs.
Pack the public packages with pnpm — `pnpm pack` rewrites the inter-package
`workspace:^` ranges to plain `^0.1.0`, where `npm pack` leaves the protocol
in place and a consumer's npm refuses the tarball with
`EUNSUPPORTEDPROTOCOL` — then install **all the tarballs in one npm
command**: npm resolves the inter-package `^0.1.0` ranges against the sibling
tarballs named together in that command, while a lone tarball install sends
npm to the registry for its `@play-rho/*` dependencies, which are not there
yet. From the checkout root:

```sh
pnpm --filter @play-rho/compiler --filter @play-rho/runtime --filter @play-rho/resolver \
    --filter @play-rho/cli --filter @play-rho/vite-plugin \
    --filter @play-rho/register --filter @play-rho/esbuild-plugin \
    --filter @play-rho/lsp --filter @play-rho/playground --filter @play-rho/std \
    pack --pack-destination /tmp/rho-packs
mkdir -p /tmp/rho-consumer && cd /tmp/rho-consumer && npm init -y >/dev/null
npm install /tmp/rho-packs/play-rho-compiler-<version>.tgz \
            /tmp/rho-packs/play-rho-runtime-<version>.tgz \
            /tmp/rho-packs/play-rho-resolver-<version>.tgz \
            /tmp/rho-packs/play-rho-cli-<version>.tgz \
            /tmp/rho-packs/play-rho-vite-plugin-<version>.tgz \
            /tmp/rho-packs/play-rho-register-<version>.tgz \
            /tmp/rho-packs/play-rho-esbuild-plugin-<version>.tgz \
            /tmp/rho-packs/play-rho-lsp-<version>.tgz \
            /tmp/rho-packs/play-rho-playground-<version>.tgz \
            /tmp/rho-packs/play-rho-std-<version>.tgz
```

Every workspace package declares the compiler's version, so the ten
tarballs share one `<version>` (`node packages/cli/dist/cli.js version`
prints it from a built checkout). The third-party dependencies — vite and
esbuild for the bundler plugins, the CodeMirror packages for the playground
— come from the registry as usual; the `@play-rho/*` ranges are what resolve
against the tarballs.

## Use

### Run a program in one call

```js
import { run } from "@play-rho/compiler";

const ran = await run('fn main() -> i32 { println("hi"); 2 + 3 }');
console.log(ran.exit); // 5 — the process status, what `rho run` would exit with
// ran.stdout === "hi\n" — what the program wrote to stdout
```

`run` is the batteries-included path: it compiles, instantiates the module
with the full host — the WASI shims, the built-in `rho_clock` clock, the
`rho.oom` hook when the build options ask for one — calls `main()`, and
reports what the program did, exactly the way `rho run` does. `exit` is the
process status (`main()`'s return truncated to the low byte), `stdout` and
`stderr` carry what the program wrote, `value` is the untruncated return, and
`instance` hands back the live module for callers that go on to call its
exports. A failure is a result, never a throw: compile errors come back as
`diagnostics`, and a failed run as a one-line `error` with its `line:col` —
a missing `main`, an out-of-bounds access, a division fault, a `Result`
main's Err, an extern host function that answered `null`. `stdin` serves
`readLine()` input (a string or bytes), and everything `compile` accepts — a
multi-file project through `resolve`, the build gates through `build` — rides
the same call.

Extern declarations have two forms. `typedImports` is the one an application
wants: the functions receive natural JavaScript values and never see a
linear-memory address.

```js
const ran = await run(source, {
  typedImports: {
    env: {
      now_ms: () => Date.now(), // scalars pass through — i64 as bigint
      greet: (name) => `hi, ${name}!`, // a `string` parameter arrives decoded
      // a rich result may be a plain string or Uint8Array; null reports
      // allocation failure and the call traps, named in `ran.error`
    },
  },
});
```

`bool` crosses as a JS boolean both ways, a `Bytes`/`Array[byte]` parameter
arrives as a copy the host may retain, and every signature is read from the
module's own `rho_abi` section — a function the module does not declare is
ignored, and one it declares but the table does not cover surfaces as the
named missing-import error. The `imports` option is the raw escape hatch
(same keying, but a rich parameter arrives as the heap pointer and a rich
result must be allocated and filled by hand — see the boundary contract in
the repository README); where both name the same function, the raw form wins.

### Compile a library and call its exports

```js
import { compile, instantiateRho } from "@play-rho/compiler";

const compiled = compile("pub fn add(a: i32, b: i32) -> i32 { a + b }");
if (!compiled.ok) {
  for (const diagnostic of compiled.diagnostics) console.error(diagnostic);
} else {
  const instance = await instantiateRho(compiled.wasm);
  console.log(instance.exports.add(2, 3)); // 5
}
```

The two-step path is the embedder's escape hatch: `compile` (or
`compileProject` for multi-file programs) returns the wasm bytes, and
`instantiateRho` binds the WASI shims and hands back the raw instance — for a
host that wants to manage the module itself (the default clock `run` binds
rides `rhoClockGroupFor`). It takes the same `imports` and `typedImports`
options `run` does. No `@play-rho/cli` needed and no wasm file named
anywhere: source in, callable exports out.

Multi-file programs: `compileProject` follows `import "file";` through the
`resolve` option (give it a function that reads a path relative to the
importing file). Imports are used qualified (`vector.Item`), cycles are
errors, and only the root module may define `main`. An `import "std/json";`
routes into the `std` dependency the host registers — the CLI bundles one
([`@play-rho/std`](https://www.npmjs.com/package/@play-rho/std) is the
npm-installed alternative); with no `std` dependency registered, a std import
resolves — or fails — like any other relative import.

The full public surface — `run`, `compile`, `check`, `compileProject`,
`checkProject`, `formatResult`, `emitWasm`, `instantiateRho`,
`typedExternImports`, diagnostics with spans, and the individual pipeline
stages — is exported from the package root; `VERSION` is the single source of
truth for the release version.

## License

[MIT](./LICENSE)
