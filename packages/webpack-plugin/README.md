# @play-rho/webpack-plugin

Import `.rho` files directly in a [webpack](https://webpack.js.org) build. A
loader + plugin pair: the plugin wires one `module.rules` entry and carries
the project-level options; the loader compiles each `.rho` with
[@play-rho/compiler](https://github.com/play-rho/rho) at build time and the
import resolves to generated ES-module glue that instantiates the module
once (top-level await) and exports one function per `pub fn` plus `main`,
`liveObjects` and `setWrite`, with the whole module object as the default
export. A `.d.ts` is written beside each source, so the import type-checks:

```js
import lib, { twice, main } from "./app.rho";

twice(21); // the wasm export — arguments validated on the JS side
main(); // runs the program body, returns its status
```

## Install

```sh
npm install -D @play-rho/webpack-plugin
```

Before the packages are on a registry, a checkout consumes them as tarballs:
this plugin depends on `@play-rho/cli` and `@play-rho/compiler`, so the
tarballs install together in one npm command, and this plugin's own
`webpack` peer comes from the app that hosts it. The full recipe (packing
with pnpm, all public packages) lives in the root README's
[Packages section](../../README.md).

## Quick start

The glue is an ES module with top-level await: build with ESM output.

```js
// webpack.config.mjs
import { rhoWebpackPlugin } from "@play-rho/webpack-plugin";

export default {
  entry: "./src/app.mjs",
  output: {
    path: "./dist",
    filename: "app.mjs",
    module: true,
    library: { type: "module" },
  },
  experiments: { outputModule: true, topLevelAwait: true },
  plugins: [rhoWebpackPlugin()],
};
```

No `module.rules` line — the plugin adds the `.rho` loader rule itself,
ahead of anything the app configured (`enforce: "pre"`). The wasm rides the
served source as base64 and the write shim branches on
`process.versions.node`, so the same bundle runs in Node and in a browser.

Options (all optional; unknown keys are refused by name):

- `externs` — module specifier of the externs host module. Its default
  export is the object the glue passes as `imports`, keyed by the wasm
  import section's module names. A relative specifier resolves against the
  importing `.rho` file. A module that declares externs without this
  configuration is a build error naming the pair.
- `dts` — write the generated `.d.ts` beside each `.rho` source (the
  default). The file only appears when its text changes, so watch-mode
  rebuilds stay quiet; gitignore `*.rho.d.ts` in the app. The imported
  units get their own declarations too, each compiled standalone.
- `std` — the std dependency. `true` (the default) registers the builtin:
  `import "std/json";` resolves the same way it does under `rho run` — an
  npm-installed `@play-rho/std` wins over the std `@play-rho/cli` bundles
  (the glue generator lives there), and an explicit `[dependencies] std = …`
  manifest entry wins over both. `false` removes the builtin AND refuses
  `import "std/…"` with an error naming the setting — std is a dependency,
  not a root (there is no `stdRoot` to point at; a vendored std is a path
  dependency in `rho.toml`).
- `config` — the path of the `rho.toml` every `.rho` compile in this
  build runs with, instead of the CLI's walk-up from each source (a
  relative path resolves against the working directory; `null` removes the
  walk entirely). The pinned manifest supplies the mode-resolved `[build]`
  emit options, the `[dependencies]` scope graph and the `[web]` glue
  configuration. A webpack build whose sources sit outside the project
  directory (a storybook, a test rig) spells it once here. (The old
  `manifest` spelling is refused, renamed.)
- `mode` — `"dev"` / `"release"` / `"auto"` (the default): the mode the
  build compiles under, overriding the detection. Detected:
  `compiler.options.mode` decides — `"production"` → release,
  `"development"` → dev, `"none"` or unset → release (webpack's own
  production default); a raw mode string naming a `[profiles.<mode>]`
  table selects that profile. The mode maps the manifest's
  `[profiles.dev]` / `[profiles.release]` over `[build]`, every automatic
  decision logs one INFO line naming its mode, its signal and its profile,
  and features never vary by mode.
- `debug` — the debug build for every `.rho` compile (`true`: the overflow
  traps and the shadow call stack; `"full"`: the instrumented debugger
  build, which a debugger requests — never a mode — and which warns here;
  `false`: explicit off). When spelled it beats the manifest and every
  `[profiles.<mode>]` layer. What debug carries: a debug build's glue
  renders the trap record and the shadow call stack under a runtime error.
- `link` — overrides the manifest's `[link]` table; a `[link]` section
  today has nothing to override.
- `strict` — a release build with debug (or alloc-log, or coverage) on
  fails the build instead of printing the WARNING; `RHO_STRICT=1` spells
  the same demand in the environment.
- `features` — the wasm feature tiers the build declares. Omitting
  `"simd"` rejects every SIMD call at its site with `E0213` — the build for
  engines without wasm SIMD wants it off. When spelled, the list overrides
  the project's browserslist AND the manifest's `[build] features` (a CLI
  flag's precedence).
- `simd` — DEPRECATED, the SIMD tier's old spelling for `features`;
  `simd: false` is `features: []`, `simd: true` is `features: ["simd"]`.

## Projects

A `rho.toml` above the imported source shapes the build exactly as it
shapes `rho build`: the mode-resolved `[build]` emit options (the
mode-mapped `[profiles.<mode>]` table layered over it), the `[web]`
per-export glue configuration, and the `[dependencies]` graph. Without a
manifest the file compiles as a single-file program with no dependencies:
an import of a package — the standard library included — needs the
`rho.toml` that declares it, and an undeclared `std/…` import refuses
naming the rho.toml entry and the install step. A `.rho` compile error is a
webpack module build failure carrying the compiler's own diagnostics —
file, line:col, source snippet — never a raw crash.

## Browser targets

When the app has NOT spelled `features`, the plugin reads the project's
browserslist config (a `.browserslistrc` file or a package.json
`browserslist` field, found by walking up from the webpack context) and
maps it onto the gates: a query that can select engines without wasm SIMD
(Chrome/Edge before 91, Firefox before 89, Safari/iOS before 16.4, Node
before 16.4, Deno before 1.9 — and the usage queries, which carry no data
to prove either way) compiles the `.rho` imports with `simd = false`, an
INFO log naming the deciding query. A query outside the plugin's common
subset is a build error naming it, never a silent guess. With no
browserslist and no `features` anywhere, no gate is handed down at all —
the manifest's own `[build] features` (or the compiler's default, SIMD on)
stands, silently. The mapping itself is exported — `browserslistForRoot`
and `browserslistSimdDecision` — so a tool can ask the same question the
build asks.

## Notes

- Importing a module instantiates it once; nothing runs at build time or at
  import time. `main()` runs the program body — its `fd_write` output lands
  on `process.stdout`/`stderr` in Node and the `console` in the browser, and
  `setWrite` points it anywhere (register before the first `main()` call).
- The generated module is browser-safe: the bytes ride the bundle as
  base64, which costs size — a deploy that cares should prefer the vite
  plugin's build-asset emission.
- Files the rho import statement pulls in (`import "lib";`) join
  webpack's watch graph, so watch mode rebuilds on them.

## License

MIT
