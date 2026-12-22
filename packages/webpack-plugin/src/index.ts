/**
 * @play-rho/webpack-plugin — import .rho files directly in a webpack build.
 *
 * The plugin wires one `module.rules` entry (a `.rho` loader) into the
 * compiler, and every `.rho` import is compiled with @play-rho/compiler
 * during the build (multi-file projects included: `import "lib";`
 * resolves through the filesystem exactly as the CLI resolves it) and the
 * import resolves to generated ES-module glue that instantiates the module
 * once at import time (top-level await) and exports one function per
 * `pub fn` plus `main`, `liveObjects` and `setWrite`, with the whole module
 * object as the default export. The wasm rides the served source as
 * base64; the write shim branches on `process.versions.node`, so the same
 * output runs in Node and in a browser bundle. A `.d.ts` is written beside
 * each `.rho` source (the `dts` option, default on) — the same declarations
 * the vite plugin writes — so the import type-checks with no editor
 * plugin; gitignore `*.rho.d.ts` in the app.
 *
 *   import { rhoWebpackPlugin } from "@play-rho/webpack-plugin";
 *   // webpack.config.mjs
 *   export default {
 *     entry: "./src/app.mjs",
 *     output: { module: true },                  // the glue's top-level await
 *     experiments: { outputModule: true, topLevelAwait: true },
 *     plugins: [rhoWebpackPlugin()],
 *   };
 *
 *   // src/app.mjs
 *   import { double, main } from "./math.rho";
 *   double(21);
 *   main();
 *
 * The compile pipeline and the embedding are @play-rho/cli's shared loader
 * surface (`@play-rho/cli/embed`) — the same machinery @play-rho/register
 * and the esbuild plugin ride, and the generated module is the
 * `rho build --web` glue: the same WASI shims, the same rich-extern
 * wrappers, and the same per-call validation — a wrong call raises
 * TypeError naming the parameter, never a trap. A `.rho` compile error is
 * a webpack module build failure carrying the compiler's own diagnostics,
 * formatted with file, line:col and a source snippet — never a raw crash.
 *
 * A `rho.toml` above the source shapes the build exactly as it shapes
 * `rho build`: the mode-resolved `[build]` emit options (the mode-mapped
 * `[profiles.<mode>]` table layered over it), the `[web]` per-export glue
 * configuration, and the `[dependencies]` graph (`import "std/json";` works
 * with no manifest at all — the builtin `std` dependency every host
 * registers). The `config` option pins one `rho.toml` for every `.rho` in
 * the build instead of the per-file walk — a webpack build whose sources
 * sit outside the project directory (a storybook, a test rig) spells it
 * once here (the old `manifest` spelling is refused, renamed).
 *
 * The host's mode decides debug (item 53): webpack keys on
 * `compiler.options.mode` ("production" → release, "development" → dev,
 * "none" or unset — webpack's own production default — release); an
 * explicit `rhoWebpackPlugin({ debug })` beats every manifest layer, and a
 * raw mode string naming a `[profiles.<mode>]` table selects it. A release
 * build with debug (or alloc-log, or coverage) on warns — naming the cost
 * and the fix — and `strict: true` (or `RHO_STRICT=1`) makes the warning an
 * error; a dev build with debug = false logs an INFO line. Every automatic
 * decision logs its mode, its signal and its profile, once per build, on
 * the compilation's logger. What debug carries: a debug build's glue
 * renders the trap record and the shadow call stack under a runtime error.
 *
 * Host functions for `extern` declarations come from one module configured
 * once: `rhoWebpackPlugin({ externs: "./rho-env.mjs" })` — its default
 * export is the externs object keyed by the wasm import section's module
 * names. The import rides the generated module, so a relative specifier
 * resolves against the importing .rho file, the way the generated import is
 * written. A module that declares externs without the configuration is a
 * build error naming the pair.
 *
 * The browser targets: when the app has NOT configured the compile
 * features explicitly, the plugin reads the project's browserslist config
 * (a `.browserslistrc` file or a package.json `browserslist` field, found
 * by walking up from the webpack context — the same mapping
 * `@play-rho/cli/browserslist` exports and the vite plugin applies) and
 * turns the SIMD tier off when the queries can select engines without wasm
 * SIMD, with an INFO log naming the deciding query. `features` (or the
 * deprecated `simd` spelling) overrides the browserslist and the
 * manifest's `[build]` table alike; with neither spelled, the manifest's
 * own list — or the compiler's default — stands. Features never vary by
 * mode.
 *
 * This module is Node-only by design: it runs inside the build. The module
 * it generates is browser-safe.
 */

import { isWasmFeatureName, WASM_FEATURES } from "@play-rho/compiler";
import {
  browserslistFeatureDecision,
  browserslistForRoot,
  browserslistSimdDecision,
} from "@play-rho/cli/browserslist";
import { rhoSourcesUnderRoot } from "@play-rho/cli/cache";
import { writeStandaloneDeclarations } from "@play-rho/cli/embed";
import { findManifest, loadManifest, ManifestError } from "@play-rho/cli/manifest";
import { ProfileError } from "@play-rho/cli/profiles";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { Compiler } from "webpack";

import { resolveHostBuild, webpackMode } from "@play-rho/cli/hostmode";

import { emittedMaps, standaloneOptions } from "./loader.js";
import type { RhoLoaderOptions } from "./loader.js";

// The browserslist mapping is part of the plugin's public surface (it lives
// in @play-rho/cli/browserslist, shared with the vite plugin): an app (or
// its lint) can ask the same question the build asks instead of
// re-implementing the subset parser.
export {
  browserslistForRoot,
  browserslistSimdDecision,
  browserslistFeatureDecision,
} from "@play-rho/cli/browserslist";
export type { BrowserslistSource, SimdDecision, FeatureDecision } from "@play-rho/cli/browserslist";
export { RhoCompileError } from "./loader.js";

/** Options of `rhoWebpackPlugin` — all optional. */
export interface RhoWebpackPluginOptions {
  /**
   * Module specifier of the externs host module: its default export is
   * the object the generated modules pass as the glue's `imports` — one
   * group per wasm import module name (`{ env: { scale: (n) => n * 2 } }`).
   * The import rides the generated module, so a relative specifier
   * resolves against the importing .rho file; bare specifiers and aliases
   * pass through to webpack's resolver.
   */
  externs?: string;
  /**
   * Write the generated `.d.ts` beside each `.rho` source (default true).
   * The file only appears when its text changes, so watch-mode rebuilds
   * stay quiet.
   */
  dts?: boolean;
  /**
   * The source map (`build.sourcemap`, default on): every `.rho` compile
   * carries its Source Map v3 in the wasm debugging dialect, the module's
   * `sourceMappingURL` section names the side file (`<module>.wasm.map`)
   * the build emits into the output, and the release glue embeds the
   * compiled offset table so a trap's `RhoError.stack` names the `.rho`
   * lines. `sourcemap: false` compiles exactly the plain shape.
   */
  sourcemap?: boolean;
  /**
   * The `rho.toml` every `.rho` compile in this build runs with, instead of
   * the CLI's walk-up from each source: a relative path resolves against
   * the working directory, absolute paths pass through. The pinned manifest
   * supplies the mode-resolved `[build]` emit options, the `[dependencies]`
   * scope graph and the `[web]` glue configuration; a manifest spelled here
   * must exist. `null` removes the manifest walk — every file compiles
   * standalone. Absent, the walk-up law applies per file. (The old
   * `manifest` spelling is refused, renamed with item 53's option set.)
   */
  config?: string | null;
  /**
   * The mode the build compiles under, overriding the detection: "dev" or
   * "release" ("auto", the default, detects). The mode maps the manifest's
   * `[profiles.dev]` / `[profiles.release]` table over `[build]` and turns
   * the warning law's release/dev lines; see the module doc comment.
   */
  mode?: "dev" | "release" | "auto";
  /**
   * The debug build for every `.rho` compile (true: the overflow traps and
   * the shadow call stack; "full": the instrumented debugger build, which a
   * debugger requests — never a mode — and which warns here; false:
   * explicit off). When spelled it beats the manifest and every
   * `[profiles.<mode>]` layer — item 53's precedence, explicit option
   * first. Undefined: the manifest's resolved shape stands.
   */
  debug?: boolean | "full";
  /**
   * The std dependency: `true` (the default) registers the builtin — the
   * npm-installed `@play-rho/std` above the project wins over the std the
   * CLI package bundles, and an explicit `[dependencies] std = …` manifest
   * entry wins over both. `false` removes the builtin AND refuses `import
   * "std/…"` with an error naming the setting — std is a dependency, not a
   * root (there is no `stdRoot`; the option was removed with item 53's
   * option shrink).
   */
  std?: boolean;
  /**
   * The wasm feature tiers the build declares, spelled exactly — the
   * generalization of the old `simd` option, and the override that beats
   * both the project's browserslist and the manifest's `[build] features`:
   * omitting `"simd"` rejects every SIMD call at its site with a pointed
   * E0213 diagnostic (the baseline build for engines without wasm SIMD —
   * a module carrying v128 instructions does not even load in one);
   * naming a reserved tier records it into every compiled module's
   * `rho_abi` section so hosts probe for it. Unknown names are a build
   * error naming the known set (`WASM_FEATURES`).
   *
   * Three states:
   *
   * - spelled: explicit configuration always wins. A list keeping `"simd"`
   *   over a browserslist that would disable it is an INFO log naming the
   *   query, so the override is visible in the build output.
   * - undefined (the default): AUTO — the plugin reads the project's
   *   browserslist config (walking up from the webpack context) and maps
   *   it onto the gates per feature (`browserslistFeatureDecision`); a
   *   query that can select engines without wasm SIMD turns the SIMD tier
   *   off, with an INFO log naming the deciding query. A reserved tier is
   *   never auto-enabled — no pinned availability data backs it, so only
   *   explicit configuration declares one. A query the plugin cannot
   *   parse is a build error naming it, never a silent guess.
   * - no browserslist config anywhere up the tree: no gate is handed to
   *   the compile at all — the manifest's own `[build] features` (or the
   *   compiler's default, the SIMD tier on) stands, silently. (Unlike the
   *   vite plugin, a webpack build has a manifest channel; an absent
   *   opinion must not clobber it.)
   */
  features?: string[];
  /**
   * DEPRECATED — the SIMD tier's old spelling, kept one release; spell
   * `features` instead (`simd: false` is `features: []`, `simd: true` is
   * `features: ["simd"]`). The deprecated spelling feeds the same gate and
   * logs the same INFO lines, plus one pointing at the new spelling. When
   * both options appear, `features` wins (the alias is ignored).
   */
  simd?: boolean;
  /**
   * Overrides the manifest's `[link]` table (the separate-wasm linking the
   * table spells). Validated here, carried for the linking the manifest
   * table grows; a `[link]` section today has nothing to override.
   */
  link?: { separate?: string[] };
  /**
   * Build-time constant overrides, applied to every `.rho` compile in this
   * build — the same seam the vite and esbuild plugins' `define` and the
   * CLI's `--set` spell, layered OVER the manifest's `[build.define]` per
   * key. Each value is the raw text the compiler parses against the
   * constant's declared type at compile time (E0233 on a mismatch, W0213
   * for a name nothing declares); the defines are identity inputs, so two
   * builds of one source with the same table are byte-identical.
   */
  define?: Record<string, string>;
  /**
   * Escalates the warning law to errors for CI: a release build with debug
   * (or alloc-log, or coverage) on fails the build instead of warning.
   * `RHO_STRICT=1` spells the same demand in the environment.
   */
  strict?: boolean;
}

/** The option keys the plugin accepts, spelled once for the refusal below. */
const KNOWN_KEYS = ["externs", "dts", "config", "mode", "debug", "std", "features", "simd", "link", "define", "strict", "sourcemap"];

/**
 * The webpack plugin: wire the `.rho` loader rule into the compiler with
 * this build's options, decide the mode (item 53: the compiler's mode
 * decides debug) and the feature gates once. See the module doc comment for
 * the whole story.
 */
export function rhoWebpackPlugin(options: RhoWebpackPluginOptions = {}): {
  name: string;
  apply(compiler: Compiler): void;
} {
  if (typeof options !== "object" || options === null) {
    throw new Error(`rhoWebpackPlugin options must be an object, found ${typeof options}`);
  }
  // Unknown keys are refused by name — a misspelled option must not
  // silently fall back to defaults, the same law every rho tool applies.
  // The removed spellings are refused with their cure named: `stdRoot`
  // died with item 53's option shrink (std is the @play-rho/std dependency,
  // or a path dependency in rho.toml); `manifest` renamed to `config`.
  for (const key of Object.keys(options)) {
    if (key === "stdRoot") {
      throw new Error(
        "unknown rhoWebpackPlugin option 'stdRoot' — removed: std is the @play-rho/std dependency (overridden by " +
          "a path dependency in rho.toml); pass rhoWebpackPlugin({ std: false }) to compile without std",
      );
    }
    if (key === "manifest") {
      throw new Error("unknown rhoWebpackPlugin option 'manifest' — renamed to 'config' (the pinned rho.toml path)");
    }
    if (!KNOWN_KEYS.includes(key)) {
      throw new Error(`unknown rhoWebpackPlugin option '${key}' — known keys: ${KNOWN_KEYS.join(", ")}`);
    }
  }
  if (options.mode !== undefined && options.mode !== "auto" && options.mode !== "dev" && options.mode !== "release") {
    throw new Error(
      `rhoWebpackPlugin option 'mode' must be "dev", "release" or "auto", found ${JSON.stringify(options.mode)}`,
    );
  }
  if (
    options.debug !== undefined &&
    options.debug !== true &&
    options.debug !== false &&
    options.debug !== "full"
  ) {
    throw new Error(
      `rhoWebpackPlugin option 'debug' must be true, false or "full", found ${JSON.stringify(options.debug)}`,
    );
  }
  if (options.std !== undefined && typeof options.std !== "boolean") {
    throw new Error(`rhoWebpackPlugin option 'std' must be true or false, found ${JSON.stringify(options.std)}`);
  }
  if (options.define !== undefined) {
    if (typeof options.define !== "object" || options.define === null || Array.isArray(options.define)) {
      throw new Error(`rhoWebpackPlugin option 'define' must be an object of NAME: value-string pairs, found ${typeof options.define}`);
    }
    for (const [name, value] of Object.entries(options.define)) {
      if (typeof value !== "string") {
        throw new Error(
          `rhoWebpackPlugin option 'define' values must be strings — the raw text the compiler parses against the constant's declared type ('${name}' carries ${typeof value})`,
        );
      }
    }
  }
  // The feature gate, validated here: an unknown tier is a configuration
  // error naming the known set, before any compile runs.
  const explicit = options.features ?? (options.simd !== undefined ? (options.simd ? ["simd"] : []) : undefined);
  if (explicit !== undefined) {
    for (const feature of explicit) {
      if (!isWasmFeatureName(feature)) {
        throw new Error(
          `rhoWebpackPlugin: unknown feature '${feature}' — known features: ${WASM_FEATURES.join(", ")}`,
        );
      }
    }
  }

  return {
    name: "@play-rho/webpack-plugin",
    apply(compiler: Compiler): void {
      // The MODE, decided once per build (item 53's detection law): an
      // explicit option first, then compiler.options.mode — "none" or unset
      // lands on release, webpack's own production default, with the signal
      // naming that.
      const detected = webpackMode(compiler.options.mode);
      const modeDecision =
        options.mode !== undefined && options.mode !== "auto"
          ? { mode: options.mode, signal: `rhoWebpackPlugin({ mode: "${options.mode}" })` }
          : detected;
      const rawModeName = compiler.options.mode;

      // The root manifest (the `config` option's pin, or the walk up from
      // the webpack context) answers the decision line and the warning law
      // once; the per-file compiles re-resolve against their own manifest
      // through the same shared machinery.
      let rootManifest;
      try {
        rootManifest =
          options.config === undefined
            ? (() => {
                const found = findManifest(compiler.context);
                return found === null ? undefined : loadManifest(found);
              })()
            : options.config === null
              ? undefined
              : loadManifest(
                  path.isAbsolute(options.config) ? options.config : path.resolve(compiler.context, options.config),
                );
      } catch (err) {
        if (err instanceof ManifestError) throw new Error(err.message);
        throw err;
      }
      const decision = resolveHostBuild({
        host: "webpack",
        manifest: rootManifest,
        mode: modeDecision.mode,
        signal: modeDecision.signal,
        ...(rawModeName !== undefined ? { rawModeName } : {}),
        ...(options.debug !== undefined ? { debug: options.debug } : {}),
        ...(options.strict !== undefined ? { strict: options.strict } : {}),
        alwaysLogDecision: true,
      });
      // A strict error fails the build here, before any compile runs.
      for (const line of decision.lines) {
        if (line.level === "error") throw new Error(`rho: ${line.text}`);
      }

      // The gate decision, made once per build at the webpack context (the
      // root the browserslist walk starts from): explicit configuration
      // wins — with an INFO log when it overrides a browserslist that
      // would disable a tier — otherwise the project's browserslist maps
      // onto the gates, and with no config anywhere up the tree NO gate is
      // handed down (the manifest's own list, or the compiler's default,
      // stands — see the `features` option's doc comment).
      const source = browserslistForRoot(compiler.context);
      const logs: string[] = decision.lines
        .filter((line) => line.level !== "error")
        .map((line) => (line.level === "warning" ? `rho: warning: ${line.text}` : `rho: ${line.text}`));
      let features: string[] | undefined;
      if (explicit !== undefined) {
        features = explicit;
        if (options.features === undefined) {
          // The deprecated `simd` alias, mapped onto the features list and
          // named as such in the log.
          logs.push(
            "rho: rhoWebpackPlugin({ simd }) is deprecated — spell rhoWebpackPlugin({ features }) " +
              `(simd: false is features: [], simd: true is features: ["simd"]); the option stops being accepted in a later release`,
          );
        }
        if (source !== null && explicit.includes("simd")) {
          const decision = browserslistSimdDecision(source.queries);
          if (!decision.simd) {
            logs.push(
              `rho: the explicit feature list overrides the project's browserslist (${source.source}) — ` +
                `it would disable the 'simd' tier: ${decision.reason}`,
            );
          }
        }
      } else if (source !== null) {
        const decisions = browserslistFeatureDecision(source.queries, ["simd"], {
          remedy: "rhoWebpackPlugin({ features: ... })",
        });
        features = decisions.filter((d) => d.enabled).map((d) => d.feature);
        for (const decision of decisions) {
          if (!decision.enabled) {
            logs.push(
              `rho: the project's browserslist (${source.source}) selected engines without the wasm '${decision.feature}' tier — ` +
                `${decision.reason}; compiling .rho imports with it off ` +
                `(a use of the tier is then a build error; rhoWebpackPlugin({ features: [...] }) overrides)`,
            );
          }
        }
      }

      // The loader options are the plugin's own, spelled for the compile:
      // the gate rides only when this build has an opinion about it.
      const loaderOptions: RhoLoaderOptions = {
        ...(options.externs !== undefined ? { externs: options.externs } : {}),
        ...(options.dts !== undefined ? { dts: options.dts } : {}),
        ...(options.config !== undefined ? { config: options.config } : {}),
        modeDecision,
        ...(rawModeName !== undefined ? { rawModeName } : {}),
        ...(options.debug !== undefined ? { debug: options.debug } : {}),
        ...(options.std !== undefined ? { std: options.std } : {}),
        ...(features !== undefined ? { features } : {}),
        ...(options.define !== undefined ? { define: options.define } : {}),
        ...(options.strict !== undefined ? { strict: options.strict } : {}),
        ...(options.sourcemap !== undefined ? { sourcemap: options.sourcemap } : {}),
      };

      // The `.rho` rule, ahead of anything the app configured (enforce:
      // "pre", the vite plugin's own law) — the loader answers every plain
      // `.rho` import; queries and other extensions belong to webpack.
      compiler.options.module.rules.push({
        test: /\.rho$/,
        enforce: "pre",
        use: [{ loader: fileURLToPath(new URL("./loader.js", import.meta.url)), options: loaderOptions }],
      });

      // Declarations before type-checking: every `.rho` under the webpack
      // context gets its `.d.ts` when a build (or a watch session) starts,
      // from its own cached compile — a fresh checkout type-checks before
      // the first build touches a .rho import. A file that does not
      // compile standalone stays declaration-less, exactly as when it is
      // imported; nothing here fails the build.
      const declarationPass = (): void => {
        if (options.dts === false) return;
        for (const file of rhoSourcesUnderRoot(compiler.context)) {
          writeStandaloneDeclarations(file, standaloneOptions(loaderOptions));
        }
      };
      compiler.hooks.run.tapAsync("@play-rho/webpack-plugin", (_compiler, callback) => {
        try {
          declarationPass();
          callback();
        } catch (err) {
          callback(err instanceof Error ? err : new Error(String(err)));
        }
      });
      compiler.hooks.watchRun.tapAsync("@play-rho/webpack-plugin", (_compiler, callback) => {
        try {
          declarationPass();
          callback();
        } catch (err) {
          callback(err instanceof Error ? err : new Error(String(err)));
        }
      });

      // The INFO lines ride the compilation's logger, once per build.
      compiler.hooks.thisCompilation.tap("@play-rho/webpack-plugin", (compilation) => {
        const logger = compilation.getLogger("@play-rho/webpack-plugin");
        for (const line of logs) logger.info(line);
        // The source maps the .rho compiles produced: emitted into the
        // bundle's output under the exact names the modules'
        // sourceMappingURL sections spell. The registry fills while the
        // loaders run; the ADDITIONAL stage is the earliest pass that can
        // add assets, and the registry is cleared so a watch session's next
        // compilation emits its own.
        compilation.hooks.processAssets.tap(
          { name: "@play-rho/webpack-plugin", stage: -100 },
          () => {
            const RawSource = (compiler.webpack as { sources: { RawSource: new (s: string) => unknown } }).sources.RawSource;
            for (const [name, map] of emittedMaps) {
              compilation.emitAsset(name, new RawSource(map) as never);
            }
            emittedMaps.clear();
          },
        );
        // The loader's compile refusals carry the .rho position on the
        // error they hand `this.callback`; webpack wraps that error in its
        // own ModuleBuildError without forwarding `loc`, so the position is
        // copied onto the reported error here — the stats JSON (and every
        // editor problem matcher reading it) then points at the .rho line.
        compilation.hooks.finishModules.tap("@play-rho/webpack-plugin", (modules) => {
          for (const module of modules) {
            const errors: readonly Error[] = (module as { errors?: readonly Error[] }).errors ?? [];
            for (const error of errors) {
              const inner = (error as { error?: { loc?: unknown } }).error;
              if (inner !== undefined && inner !== null && typeof inner === "object") {
                const loc = (inner as { loc?: unknown }).loc;
                if (loc !== undefined && (error as { loc?: unknown }).loc === undefined) {
                  (error as { loc?: unknown }).loc = loc;
                }
              }
            }
          }
        });
      });
    },
  };
}
