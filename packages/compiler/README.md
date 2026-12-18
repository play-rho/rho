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

## Use

```js
import { compileProject, instantiateRho, VERSION } from "@play-rho/compiler";

const project = compileProject('fn main() -> i32 { 2 + 3 }\n', {
  path: "main.rho",
});
if (!project.result.ok) {
  for (const diagnostic of project.result.diagnostics) console.error(diagnostic);
} else {
  const instance = await instantiateRho(project.result.wasm);
  console.log(instance.exports.main()); // 5
}
```

Multi-file programs: `compileProject` follows `import "file.rho";` through the
`resolve` option (give it a function that reads a path relative to the
importing file). Imports are used qualified (`vector::Item`), cycles are
errors, and only the root module may define `main`. An `import "std/json";`
routes into the `std` dependency the host registers — the CLI bundles one
([`@play-rho/std`](https://www.npmjs.com/package/@play-rho/std) is the
npm-installed alternative); with no `std` dependency registered, a std import
resolves — or fails — like any other relative import.

The full public surface — `compile`, `check`, `compileProject`,
`checkProject`, `formatResult`, `emitWasm`, `instantiateRho`, diagnostics with
spans, and the individual pipeline stages — is exported from the package root;
`VERSION` is the single source of truth for the release version.

## License

[MIT](./LICENSE)
