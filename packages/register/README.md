# @play-rho/register

Run `.rho` files from Node, with no build step:

```sh
node --import @play-rho/register app.mjs
```

```js
// app.mjs
import lib, { double, main } from "./math.rho";

double(21); // the wasm export — arguments validated on the JS side
main(); // runs the program body, returns its status
```

Every `.rho` import resolves through Node's synchronous module hooks
(`module.registerHooks`, registered before any application code by the
`--import`): the file compiles with
[@play-rho/compiler](https://github.com/play-rho/rho) at import time, the
wasm instantiates once (top-level await) through the glue `rho build --web`
generates, and the import answers one function per `pub fn` plus `main`,
`liveObjects` and `setWrite`, with the whole module object as the default
export. The same file imports side by side with the
[vite plugin](https://github.com/play-rho/rho/tree/master/packages/vite-plugin)'s
build output — one boundary, two hosts.

## Install

```sh
npm install @play-rho/register
```

Before the packages are on a registry, a checkout consumes them as tarballs:
this package depends on `@play-rho/cli` and `@play-rho/compiler`, so the
tarballs install together in one npm command — npm resolves the inter-package
`^0.1.0` ranges against the sibling tarballs named in it. The full recipe
(packing with pnpm, all public packages) lives in the root README's
[Packages section](../../README.md).

## Projects and std imports

A `rho.toml` above the imported file shapes the compile exactly as it shapes
`rho run`: the mode-resolved `[build]` emit options, the `[web]` per-export
glue configuration, and the `[dependencies]` graph (path and npm entries
alike — an npm dependency must be installed; nothing fetches). The host's
mode decides debug: `NODE_ENV` keys it — `"production"` → release,
`"development"` → dev, unset (a run path) → dev — and the mode maps the
manifest's `[profiles.dev]` / `[profiles.release]` over `[build]`, so a
project's dev profile applies under `node --import @play-rho/register` the
way it does under `rho run`. A release build with debug (or alloc-log, or
coverage) on prints a WARNING naming the cost and the fix;
`rhoRegister({ strict: true })` or `RHO_STRICT=1` refuses the load instead.
Every automatic decision logs one INFO line naming its mode, its signal and
its profile, once, on the first `.rho` load. Without a manifest the file
compiles as a single-file program with the builtin `std` dependency every
host registers — `import "std/json";` works exactly as it does under
`rho run`. The builtin's root follows the std resolution order: an
npm-installed `@play-rho/std` above the file wins over the std
`@play-rho/cli` bundles.

Options (`rhoRegister({...})`, all optional; unknown keys are refused by
name): `externs` (the externs host module specifier), `config` (a pinned
`rho.toml` path, or `null` for no manifest walk), `mode` (`"dev"` /
`"release"` / `"auto"`), `debug` (`true` / `"full"` / `false` — an explicit
debug request beats every manifest layer; `"full"` warns: it is a
debugger's request, never a mode's), `std` (`false` removes the builtin
AND refuses `import "std/…"` naming the setting), `features` (the wasm
feature tiers, over the manifest's `[build] features`) and `strict` (the
warning law's errors).

## Refusals

A file that does not compile refuses the import with the compiler's own
diagnostics — file, line:col, source snippet, the same print `rho build`
gives — as the error's message, with the code `RHO_COMPILE_ERROR` and no
stack frames of a raw engine crash. A broken `rho.toml` above the file, and
a program whose `extern` declarations have no configured host module, refuse
the same way.

## Externs

Host functions for `extern` declarations come from one module configured
once, from a wrapper around the register call:

```js
// rho-register.mjs
import { rhoRegister } from "@play-rho/register";

rhoRegister({ externs: "./rho-env.mjs" });
```

```sh
node --import ./rho-register.mjs app.mjs
```

The externs module's default export is the object the glue passes as
`imports`, keyed by the wasm import section's module names; a relative
specifier resolves against each `.rho` file that needs it (the import rides
the generated module, whose URL is the `.rho`'s own), a bare specifier
resolves through node_modules. Use one registration per process — the bare
`--import @play-rho/register` and a wrapper both add hooks to Node's chain.

## Notes

- The `.d.ts` story stays with the vite plugin, which writes declarations
  beside each source; a Node-only project type-checks its `.rho` imports
  through a small ambient declaration of its own.
- Importing a module instantiates it once; nothing runs at import time.
  `setWrite` points the program's output anywhere (register before the first
  `main()` call); by default it lands on `process.stdout`/`stderr`.
- A missing `.rho` file stays Node's own `ERR_MODULE_NOT_FOUND`.
- Node needs `module.registerHooks` (Node 22.15+) and top-level await; the
  repo's engines floor is 24.

## License

MIT
