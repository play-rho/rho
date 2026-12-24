# @play-rho/vite-plugin

Import `.rho` files directly in a [vite](https://vite.dev) app. Each module is
compiled with [@play-rho/compiler](https://github.com/play-rho/rho) at build
time, the wasm binary is emitted as a build asset, and the import resolves to
generated ES-module glue that instantiates the module once (top-level await)
and exports one function per `pub fn` plus `main`, `liveObjects` and
`setWrite`:

```ts
import { twice, main } from "./app.rho";

twice(21); // the wasm export — arguments validated on the JS side
main(); // runs the program body, returns its status
```

A `.d.ts` is generated beside each `.rho` source, so the import type-checks
under `strict` with no editor plugin. Gitignore `*.rho.d.ts`.

## Install

```sh
npm install -D @play-rho/vite-plugin
```

Before the packages are on a registry, a checkout consumes them as tarballs:
this plugin depends on `@play-rho/cli` and `@play-rho/compiler`, so the
tarballs install together in one npm command — npm resolves the inter-package
`^0.1.0` ranges against the sibling tarballs named in it, and this plugin's
own `vite` peer comes from the app that hosts it. The full recipe (packing
with pnpm, all the public packages) lives in the root README's
[Packages section](../../README.md).

```js
// vite.config.mjs
import { defineConfig } from "vite";
import { rhoPlugin } from "@play-rho/vite-plugin";

export default defineConfig({
  plugins: [rhoPlugin()],
});
```

Options (all optional):

- `externs` — module specifier of the externs host module. Its default export
  is the object the glue passes as `imports`, keyed by the wasm import
  section's module names. Type it with the generated, module-named interface:
  `import type { AppRhoImports } from "./app.rho"` and `satisfies
  AppRhoImports` — the prefix is the `.rho` file's own name, so two rho
  files' import types never collide. A module that declares externs without
  this configuration is a build error naming the pair.
- `dts` — write the generated `.d.ts` beside each source (default `true`).
  Files are written only when their text changes.
- `std` — the std dependency: `true` (the default) registers the builtin, so
  `import "std/json";` works exactly as it does under `rho run` — the
  npm-installed `@play-rho/std` above the project wins over the std
  `@play-rho/cli` bundles, and an explicit `[dependencies] std = …` entry in
  the manifest wins over both. `false` removes the builtin AND refuses
  `import "std/…"` with an error naming the setting: std is a dependency,
  not a root (there is no `stdRoot` to point at — the option was removed;
  a vendored std is a path dependency in `rho.toml`).
- `config` — the `rho.toml` every `.rho` compile in this build runs with: a
  path pins one manifest, `null` removes the manifest walk (every file
  compiles standalone), and the default is the walk up from each source —
  exactly as the CLI's walk runs at the file. The manifest supplies
  `[build]`, `[profiles.*]`, `[dependencies]` and `[web]` (the per-export
  view/char configuration the glue applies).
- `mode` — the mode the build compiles under, overriding the detection:
  `"dev"` or `"release"` (`"auto"`, the default, detects). vite keys on
  `NODE_ENV` first ("production" → release, "development" → dev), then
  `config.command` ("build" → release, serve → dev); a `config.mode` naming
  a `[profiles.<mode>]` table (staging) selects that profile instead of the
  dev/release mapping. The mode maps the manifest's `[profiles.dev]` /
  `[profiles.release]` table over `[build]`; every automatic decision logs
  one INFO line naming its mode, its signal and its profile.
- `debug` — the debug build for every `.rho` compile (`true`: the overflow
  traps and the shadow call stack; `"full"`: the instrumented debugger
  build, which a debugger requests — never a mode — and which warns here;
  `false`: explicit off). When spelled it beats the manifest and every
  profile layer. Undefined, the manifest's resolved shape stands. A release
  build with debug (or alloc-log, or coverage) on prints a WARNING naming
  the cost and the fix — `strict: true` (or `RHO_STRICT=1`) fails the build
  instead. What debug carries in the browser: a debug build's glue renders
  the trap record and the shadow call stack under a runtime error
  (`integer overflow at src/app.rho:5:9` under the `at fn (…) ← …` trace), a
  dev build prints the leak report to the console on page unload, and
  `debug = "full"` stays a debugger's request (the DAP adapter), never a
  mode's.
- `link` — overrides the manifest's `[link]` table (the separate-wasm
  linking the manifest table grows).
- `strict` — escalates the warning law to errors for CI.
- `features` — the wasm feature tiers the build declares (the spelling
  `features`, the generalization of the deprecated `simd`).
- `simd` — compile with the compiler's SIMD builtin surface available. An
  explicit `true`/`false` always wins. The default is AUTO: with no option,
  the plugin reads the project's browserslist (a `.browserslistrc` file or
  the package.json `browserslist` field, found walking up from the vite
  root) and maps it onto the gate — a module carrying wasm SIMD instructions
  does not even load in an engine older than Chrome/Edge 91, Opera 77,
  Firefox 89, Safari/iOS 16.4, Samsung Internet 16, Node 16.4 or Deno 1.9,
  so a target that can predate wasm SIMD (or a usage query the plugin
  cannot prove either way) compiles the `.rho` imports with `simd = false`,
  an INFO log naming the deciding query; every SIMD call site then fails
  with `E0213`. A query outside the plugin's common subset (`defaults`,
  `not dead`, `dead`, versioned targets, `last N versions`, usage,
  `since <year>`, `<browser> ESR`) is a build error naming it, never a
  silent guess. A project with no browserslist anywhere up the tree keeps
  the compiler's default (SIMD on), silently. The mapping itself is
  exported — `browserslistForRoot` and `browserslistSimdDecision` — so a
  tool can ask the same question the build asks.

## The boundary

The glue is the `rho build --web` glue generated by `@play-rho/cli`: the same
WASI shims (built for exactly the declared import subset), the same rich-extern
wrappers, and the same per-call validation — a wrong call raises `TypeError`
naming the parameter, never a trap. Scalars cross as numbers/`bigint`/`boolean`
(an `i64` parameter takes a `bigint` or a safe integer `number`, converted
with `BigInt(v)`; an `i64` result answers `bigint`; a `char` as its code
point number), a `string` as a JS string over UTF-8,
`Bytes` and `Array[byte]` as `Uint8Array` copies. See the
[interop page](https://play-rho.github.io/rho/docs/interop/) for the whole mapping.

Multi-file projects work like the CLI's: `import "lib";` resolves against
the importing file's directory, the modules are flattened and checked together,
and every imported file joins the watch graph. First-class std imports work
too — `import "std/json";` compiles exactly as it does under `rho run`, into
the builtin `std` dependency (see `std` above) — and each imported module
also gets its own `.d.ts`, compiled standalone with the same builtin (the
project's wasm exports only the root's `pub fn`s).

## Threads: the `workers` option

`rhoPlugin({ workers: 2 })` mirrors `rho run --workers N`'s law at the
bundler. A threads build (the module's manifest declares
`[build] features = ["threads"]`) imports one shared memory under
`rho.memory`; with `workers` spelled, the plugin refuses a module built
without the feature or without the designated `workerMain(workerId: i32)`
entry (each refusal naming its cure, the CLI's texts), the generated glue
binds the shared memory itself (a memory the host hands in
`options.imports` wins, and the instance's memory is exposed as
`module.memory`), the runtime package's pool spawns at the module's import
— before any export runs — over the same bytes and the same memory, and
`main()` awaits the pool's `ready` first (a worker's bootstrap is the
main thread's own task — the Blob URL's script fetch — and a main that
spins on worker-produced flags never yields it: running main before the
workers are up livelocks the run), then joins the pool after a successful
run (status 0) and terminates it on a failed or thrown one, so the
declared type is `main(): Promise<...>`. A worker body's law is std/atomic's:
allocation-free, no printing, no reading — pure arithmetic over the
shared region's raw words. The pool is a client-environment shape: an SSR
build loads the module without one (a Node host runs the CLI's
`--workers` pool), and the PAGE needs cross-origin isolation — COOP/COEP
response headers are what let a page hold the `SharedArrayBuffer` the
pool shares; hosts that cannot send them (GitHub Pages) cannot run the
pool.

## Installed packages

A library built with `rho build --lib` is consumed by bare specifier, with no
compile step: the plugin recognizes an installed rho package by the `rho`
field its `package.json` carries (`{ "abi": "1.9", "module": "./geomlib.wasm", … }`,
the artifact set's own marker), reads that prebuilt wasm, and serves it
through the same glue — so the import keeps its package shape and the
TypeScript types come from the package's shipped `.d.ts` (the `exports.types`
condition). The served shape is the flavor the package ships, stated per
flavor:

- A **standalone** package (the lib build's default: a static module) ships
  its entry as the module object — instantiated once at import, the object
  at the default export, one direct named export per exported member, and
  the named `load<Name>`/`compile<Name>` beside them. The plugin's served
  module answers exactly that surface — the same thing a plain Node import
  of the package answers — in dev and build alike:

  ```ts
  import geomlib, { scale, loadGeomlib } from "geomlib";

  geomlib.dot(scale({ x: 3, y: 4 }, 2), { x: 5, y: 12 }); // plain values cross exactly as in Node
  const fresh = await loadGeomlib(); // a fresh validated instance, the named loader's call
  ```

- A **dynamic-core** package (its module imports the shared `rho.core`
  surface) ships a callable loader, and the plugin serves the callable
  loader: a fresh validated instance per call, with the dynamic wiring (the
  version refusal and the shared-memory law) inside, reading the numbers
  from the package's shipped `abi.json`. A core passed through the options
  stays the override:

  ```ts
  import loadGeomlib from "geomlib";
  import loadCore from "./core.mjs"; // a core provider build's exports

  const geom = await loadGeomlib({ core: await loadCore() }); // one shared heap
  const strlib = await loadStrlib({ core: await loadCore() }); // a second load, a second heap
  geom.dot({ x: 3, y: 4 }, { x: 5, y: 12 });
  ```

In a `vite build` each package's `.wasm` rides as its own build asset beside
the chunk; in dev the bytes serve from the plugin's asset middleware. A
package whose module declares externs needs the same `externs` option a
`.rho` import needs.

A dynamic-core package built with `rho build --lib --shared` carries
`"shared": true` in its marker: its loader's `core` option is optional — a
load that omits it acquires the default core through `@play-rho/runtime`'s
`createCore` (the runtime the package declares as a dependency). The plugin
reads that marker and serves the same auto-core loader in dev and in build;
a package without the marker keeps the required-core loader. (Dev answers a
bare specifier with the package's shipped entry itself — the dependency
optimizer in the client, SSR externalization in Node — so both flavors
already answer their shipped shapes there; the plugin's served shape is,
per flavor, exactly what dev answers.)

## Notes

- Importing a module instantiates it once; nothing runs at import time.
  `main()` runs the program body — its `fd_write` output lands on
  `process.stdout`/`stderr` in Node and the `console` in the browser, and
  `setWrite` points it anywhere (register before the first `main()` call).
  A module without `main` is a pure library; the generated module then exports
  only its `pub fn`s.
- Program output and externs aside, a `.rho` import has no host surface. For
  stdin, per-call imports, view mode, or fresh instances per call, use the
  `rho build --web` glue's `load()` or `instantiateRho` from
  `@play-rho/compiler` — the site's interop page shows the plain-Node flow.
- The generated module uses top-level await: build targets below es2022
  (vite's `build.target`) refuse it.
- `import src from "./app.rho?raw"` serves the source text, with no plugin
  support needed — vite core handles `?raw` for any file.
- Node needs `process.getBuiltinModule` (Node 22.3+) for the build output's
  bytes loader; the repo's engines floor is 24.

## License

MIT
