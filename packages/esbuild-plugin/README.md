# @play-rho/esbuild-plugin

Import `.rho` files directly in an [esbuild](https://esbuild.github.io)
build. Each module is compiled with
[@play-rho/compiler](https://github.com/play-rho/rho) at build time and the
import resolves to generated ES-module glue that instantiates the module
once (top-level await) and exports one function per `pub fn` plus `main`,
`liveObjects` and `setWrite`, with the whole module object as the default
export:

```js
import lib, { twice, main } from "./app.rho";

twice(21); // the wasm export — arguments validated on the JS side
main(); // runs the program body, returns its status
```

## Install

```sh
npm install -D @play-rho/esbuild-plugin
```

Before the packages are on a registry, a checkout consumes them as tarballs:
this plugin depends on `@play-rho/cli` and `@play-rho/compiler`, so the
tarballs install together in one npm command — npm resolves the
inter-package `^0.1.0` ranges against the sibling tarballs named in it, and
this plugin's own `esbuild` peer comes from the app that hosts it. The full
recipe (packing with pnpm, all public packages) lives in the root README's
[The tarballs until the registry](../../README.md).

## Quick start

```js
// build.mjs
import esbuild from "esbuild";
import { rhoEsbuildPlugin } from "@play-rho/esbuild-plugin";

await esbuild.build({
  entryPoints: ["app.mjs"],
  bundle: true,
  format: "esm",
  outfile: "out/app.js",
  plugins: [rhoEsbuildPlugin()],
});
```

The wasm rides the served source as base64 and the write shim branches on
`process.versions.node`, so the same bundle runs in Node and in a browser —
`platform` and the deploy target are the app's own choices. Build targets
below es2022 refuse the glue's top-level await.

Options (all optional):

- `externs` — module specifier of the externs host module. Its default
  export is the object the glue passes as `imports`, keyed by the wasm
  import section's module names. A relative specifier resolves against the
  importing `.rho` file. A module that declares externs without this
  configuration is a build error naming the pair.
- `std` — the std dependency. `true` (the default) registers the builtin:
  `import "std/json";` resolves the same way it does under `rho run` — an
  npm-installed `@play-rho/std` wins over the std `@play-rho/cli` bundles
  (the glue generator lives there), and an explicit `[dependencies] std = …`
  manifest entry wins over both. `false` removes the builtin AND refuses
  `import "std/…"` with an error naming the setting — std is a dependency,
  not a root (there is no `stdRoot` to point at; a vendored std is a path
  dependency in `rho.toml`).
- `config` — the `rho.toml` every compile runs with (a path, or `null` to
  remove the manifest walk); the default walks up from each source.
- `mode` — `"dev"` / `"release"` / `"auto"`: the mode the build compiles
  under. esbuild keys on `NODE_ENV` ("production" → release, "development"
  → dev; unset — a build tool — release, and the decision line says so);
  the mode maps the manifest's `[profiles.<mode>]` over `[build]`, every
  automatic decision logs one INFO line, and a release build with debug on
  warns (`strict: true` or `RHO_STRICT=1` refuses instead).
- `debug` — the debug build over every manifest layer (`true` / `"full"` /
  `false`); a debug build's glue renders the trap record and the shadow
  call stack under a runtime error, and a dev build prints the leak report
  to the console on page unload.
- `dts` — write the generated `.d.ts` beside each source (default `true`).
- `link` — overrides the manifest's `[link]` table.
- `simd` — compile with the compiler's SIMD builtin surface available (the
  default). `false` rejects every SIMD call at its site with `E0300` — the
  build for engines without wasm SIMD wants it off. Unlike
  `@play-rho/vite-plugin` there is no browserslist reading here: the app
  (or a wrapper plugin) owns its target decision.

## Projects

A `rho.toml` above the imported source shapes the build exactly as it
shapes `rho build`: the `[build]` emit options, the `[web]` per-export glue
configuration, and the `[dependencies]` graph. Without a manifest the file
compiles as a single-file program with no dependencies: an import of a
package — the standard library included — needs the `rho.toml` that
declares it, and an undeclared `std/…` import refuses naming the rho.toml
entry and the install step. A `.rho` compile error is an esbuild build
failure carrying the compiler's own diagnostics — file, line:col, source
snippet.

## Wrapping it for Rollup

Rollup resolves relative `.rho` specifiers itself (they are ordinary file
paths), so a Rollup plugin wraps this one in a few lines: capture the
esbuild plugin's own load handler and serve its result. The block below is
the shipped wrapper, run against a real `rollup()` build by this package's
own suite — copy it into your app as `rollup-wrapper.mjs` and use it from
`rollup.config.mjs`:

```js
/**
 * A Rollup plugin wrapping @play-rho/esbuild-plugin — copy this file into
 * your app (next to rollup.config.mjs) and import it from there:
 *
 *   // rollup.config.mjs
 *   import { rhoRollupPlugin } from "./rollup-wrapper.mjs";
 *   export default {
 *     input: "app.mjs",
 *     output: { format: "esm", file: "out/app.js" },
 *     plugins: [rhoRollupPlugin()],
 *   };
 *
 * HOW IT WORKS. Rollup resolves relative `.rho` specifiers itself (they are
 * ordinary file paths), so the wrapper needs only the load half of the
 * pipeline. `rhoEsbuildPlugin().setup(...)` runs against a capture object
 * whose `onLoad` receives the very handler the esbuild build would call —
 * the same resolve law, the same compile, the same generated glue the
 * esbuild and vite paths serve. One pipeline, two build systems.
 *
 * Node-only (the compile runs in the build); the generated module is
 * browser-safe. Externs and the std root pass straight through to
 * `rhoEsbuildPlugin`'s options (`rhoRollupPlugin({ externs: "./rho-env.mjs" })`).
 */

import { rhoEsbuildPlugin } from "@play-rho/esbuild-plugin";

export function rhoRollupPlugin(pluginOptions = {}) {
  /** The esbuild onLoad handler, captured from the plugin's setup. */
  let onLoadHandler;
  rhoEsbuildPlugin(pluginOptions).setup({
    onResolve() {},
    onLoad(_options, handler) {
      onLoadHandler = handler;
    },
  });

  return {
    name: "@play-rho/rho",
    /**
     * The esbuild handler answers esbuild's result shape: `contents` plus,
     * on a refusal, an `errors` array whose texts carry the compiler's own
     * diagnostics (file, line:col, snippet). The refusal surfaces as a
     * Rollup build error with that message — never a plugin crash.
     */
    async load(id) {
      if (!id.endsWith(".rho")) return null;
      const result = await onLoadHandler({ path: id, resolveDir: "." }, {});
      if (result.errors !== undefined && result.errors.length > 0) {
        throw new Error(result.errors.map((error) => error.text).join("\n"));
      }
      return { code: result.contents, map: null };
    },
  };
}
```

## Notes

- Importing a module instantiates it once; nothing runs at build time or at
  import time. `main()` runs the program body — its `fd_write` output lands
  on `process.stdout`/`stderr` in Node and the `console` in the browser, and
  `setWrite` points it anywhere (register before the first `main()` call).
- The generated module is browser-safe: the bytes ride the bundle as base64,
  which costs size — a deploy that cares should prefer the vite plugin's
  build-asset emission.
- The `.d.ts` story stays with the vite plugin; a type-checked esbuild app
  writes a small ambient declaration of its own.

## License

MIT
