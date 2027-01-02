/**
 * @play-rho/esbuild-plugin — import .rho files directly in an esbuild build.
 *
 * Every `.rho` import is compiled with @play-rho/compiler during the build
 * (multi-file projects included: `import "lib";` resolves through the
 * filesystem exactly as the CLI resolves it) and the import resolves to
 * generated ES-module glue that instantiates the module once at import time
 * (top-level await) and exports one function per `pub fn` plus `main`,
 * `liveObjects` and `setWrite`, with the whole module object as the default
 * export. The wasm rides the served source as base64; the write shim
 * branches on `process.versions.node`, so the same output runs in Node and
 * in a browser bundle. A `.d.ts` is written beside each `.rho` source (the
 * `dts` option, default on — the same declarations the vite and webpack
 * integrations write), so the import type-checks with no editor plugin;
 * gitignore `*.rho.d.ts` in the app.
 *
 *   import esbuild from "esbuild";
 *   import { rhoEsbuildPlugin } from "@play-rho/esbuild-plugin";
 *
 *   await esbuild.build({
 *     entryPoints: ["app.mjs"],
 *     bundle: true,
 *     format: "esm",
 *     platform: "node",
 *     outfile: "out/app.js",
 *     plugins: [rhoEsbuildPlugin()],
 *   });
 *
 *   // app.mjs
 *   import { double, main } from "./math.rho";
 *   double(21);
 *   main();
 *
 * The compile pipeline and the embedding are @play-rho/cli's shared loader
 * surface (`@play-rho/cli/embed`) — the same machinery @play-rho/register
 * rides, and the generated module is the `rho build --web` glue: the same
 * WASI shims, the same rich-extern wrappers, and the same per-call
 * validation — a wrong call raises TypeError naming the parameter, never a
 * trap. A `.rho` compile error is an esbuild build failure carrying the
 * compiler's own diagnostics, formatted with file, line:col and a source
 * snippet.
 *
 * A `rho.toml` above the source shapes the build exactly as it shapes
 * `rho build`: the mode-resolved `[build]` emit options (the mode-mapped
 * `[profiles.<mode>]` table layered over it), the `[web]` per-export glue
 * configuration, and the `[dependencies]` graph (a package import — the
 * standard library included — routes through the table the manifest
 * declares; the toolchain injects nothing, and a host compiling
 * registers). The host's mode decides debug: esbuild keys on
 * NODE_ENV ("production" → release, "development" → dev, unset — this is a
 * build tool — release, the signal says so); an explicit
 * `rhoEsbuildPlugin({ debug })` beats every manifest layer. A release build
 * with debug (or alloc-log, or coverage) on warns — naming the cost and the
 * fix — and `strict: true` (or `RHO_STRICT=1`) makes the warning an error; a
 * dev build with debug = false logs an INFO line. Every automatic decision
 * logs its mode, its signal and its profile (once per build, on the first
 * compile). What debug carries: a debug build's glue renders the trap record
 * and the shadow call stack under a runtime error, and a dev build prints
 * the leak report to the console on page unload.
 *
 * Host functions for `extern` declarations come from one module configured
 * once: `rhoEsbuildPlugin({ externs: "./rho-env.mjs" })` — its default
 * export is the externs object keyed by the wasm import section's module
 * names. A relative specifier resolves against the importing .rho file, the
 * way the generated import is written. A module that declares externs
 * without the configuration is a build error naming the pair.
 *
 * A Rollup plugin wraps this one in a few lines — see the README.
 *
 * This module is Node-only by design: it runs inside the build. The module
 * it generates is browser-safe.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { compileProject, FunctionReuseCache } from "@play-rho/compiler";
import { parseWasmSourceMap } from "@play-rho/runtime";
import type { Diagnostic, ProjectModuleInfo } from "@play-rho/compiler";
import {
  displayPathOf,
  lineStartsOf,
  manifestTextOf,
  rhoDiskResolver,
  rhoDiagnosticsMessage,
  rhoFirstDiagnosticLocation,
  rhoHostContextForFile,
  rhoModuleSurface,
  resolverWithStdCure,
  RhoEmbedError,
  writeModuleDeclarations,
  writeStandaloneDeclarations,
  embedGlueModule,
} from "@play-rho/cli/embed";
import { rhoCachedProjectCompile, rhoSourcesUnderRoot } from "@play-rho/cli/cache";
import type { HostLogLine } from "@play-rho/cli/hostmode";
import { formatHostLine, nodeEnvMode } from "@play-rho/cli/hostmode";
import { ManifestError } from "@play-rho/cli/manifest";
import { ProfileError } from "@play-rho/cli/profiles";
import type { Plugin } from "esbuild";

/** Options of `rhoEsbuildPlugin` — all optional. */
export interface RhoEsbuildPluginOptions {
  /**
   * Module specifier of the externs host module: its default export is the
   * object the generated modules pass as the glue's `imports` — one group
   * per wasm import module name (`{ env: { scale: (n) => n * 2 } }`).
   * Relative specifiers resolve against the importing .rho file; bare
   * specifiers and aliases pass through to esbuild's resolver.
   */
  externs?: string;
  /**
   * Write the generated `.d.ts` beside each `.rho` source (default true),
   * the same declarations the vite and webpack integrations write. The file
   * only appears when its text changes, so watch-mode rebuilds stay quiet.
   */
  dts?: boolean;
  /**
   * The `rho.toml` every `.rho` compile in this build runs with: a path
   * (relative to the working directory, absolute passes through) pins one
   * manifest; `null` removes the manifest walk — every file compiles
   * standalone. Default: the walk up from each source, exactly as the CLI's
   * walk runs at the file. A manifest spelled here must exist.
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
   * `[profiles.<mode>]` layer — the precedence, explicit option
   * first. Undefined: the manifest's resolved shape stands.
   */
  debug?: boolean | "full";
  /**
   * The wasm feature tiers the build declares, spelled exactly. The list is
   * handed to the compiler as `build.features`: omitting `"simd"` rejects
   * every SIMD call at its site with a pointed E0318 diagnostic. Unknown
   * names are a build error naming the known set (`WASM_FEATURES`). Unlike
   * the vite plugin there is no browserslist reading here: absent, the
   * manifest's `[build] features` (or the compiler's default) applies —
   * features never vary by mode.
   */
  features?: string[];
  /**
   * Overrides the manifest's `[link]` table (the separate-wasm linking the
   * table spells). Validated here, carried for the linking the manifest
   * table grows; a `[link]` section has nothing for it to override.
   */
  link?: { separate?: string[] };
  /**
   * The source map (`build.sourcemap`, default on): every `.rho` compile
   * carries its Source Map v3 in the wasm debugging dialect, the module's
   * `sourceMappingURL` section names the side file (`<module>.wasm.map`)
   * the build writes beside the bundle's output, and the release glue
   * embeds the compiled offset table so a trap's `RhoError.stack` names the
   * `.rho` lines. `sourcemap: false` compiles exactly the plain shape.
   */
  sourcemap?: boolean;
  /**
   * Build-time constant overrides, applied to every `.rho` compile in this
   * build — the same seam the vite plugin's `define` and the CLI's `--set`
   * spell, layered OVER the manifest's `[build.define]` per key. Each value
   * is the raw text the compiler parses against the constant's declared
   * type at compile time (E0211 on a mismatch, W0005 for a name nothing
   * declares); the defines are identity inputs, so two builds of one
   * source with the same table are byte-identical.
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
const KNOWN_KEYS = ["externs", "dts", "config", "mode", "debug", "features", "link", "define", "strict", "sourcemap"];

/**
 * A `.rho` failed to compile, or the build configuration refused it;
 * `message` carries file + line:col and the compiler's own words. The same
 * error family the vite plugin raises.
 */
export class RhoCompileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RhoCompileError";
  }
}

/**
 * The esbuild plugin: compile `.rho` imports with @play-rho/compiler and
 * serve generated glue for each. See the module doc comment for the whole
 * story.
 */
export function rhoEsbuildPlugin(options: RhoEsbuildPluginOptions = {}): Plugin {
  // The incremental-lowering caches, one per entry file, held across the
  // watch rebuilds: a rebuild re-lowers only the functions whose lowering
  // inputs moved and replays the rest, verified (see the compiler's
  // incremental.ts). A fresh process starts cold.
  const reuseCaches = new Map<string, FunctionReuseCache>();
  if (typeof options !== "object" || options === null) {
    throw new Error(`rhoEsbuildPlugin options must be an object, found ${typeof options}`);
  }
  // Unknown keys are refused by name; the removed spellings are refused
  // with their cure named: the `stdRoot` spelling.
  for (const key of Object.keys(options)) {
    if (key === "stdRoot") {
      throw new Error(
        "unknown rhoEsbuildPlugin option 'stdRoot' — removed: std is a dependency declared in rho.toml " +
          "(`std = { package = \"@play-rho/std\", version = \"^0.1.0\" }`, or a path dependency); declare it there",
      );
    }
    if (!KNOWN_KEYS.includes(key)) {
      throw new Error(`unknown rhoEsbuildPlugin option '${key}' — known keys: ${KNOWN_KEYS.join(", ")}`);
    }
  }
  if (options.mode !== undefined && options.mode !== "auto" && options.mode !== "dev" && options.mode !== "release") {
    throw new Error(
      `rhoEsbuildPlugin option 'mode' must be "dev", "release" or "auto", found ${JSON.stringify(options.mode)}`,
    );
  }
  if (
    options.debug !== undefined &&
    options.debug !== true &&
    options.debug !== false &&
    options.debug !== "full"
  ) {
    throw new Error(
      `rhoEsbuildPlugin option 'debug' must be true, false or "full", found ${JSON.stringify(options.debug)}`,
    );
  }
  if (options.define !== undefined) {
    if (typeof options.define !== "object" || options.define === null || Array.isArray(options.define)) {
      throw new Error(`rhoEsbuildPlugin option 'define' must be an object of NAME: value-string pairs, found ${typeof options.define}`);
    }
    for (const [name, value] of Object.entries(options.define)) {
      if (typeof value !== "string") {
        throw new Error(
          `rhoEsbuildPlugin option 'define' values must be strings — the raw text the compiler parses against the constant's declared type ('${name}' carries ${typeof value})`,
        );
      }
    }
  }

  return {
    name: "@play-rho/esbuild-plugin",
    setup(build) {
      const externs = options.externs;
      // The MODE, decided once per build (the detection law): an
      // explicit option first, then NODE_ENV — esbuild is a build tool, so
      // with NODE_ENV saying nothing the release shape is the default and
      // the signal names that fallback.
      const detected = nodeEnvMode(process.env.NODE_ENV, {
        mode: "release",
        signal: "NODE_ENV unset (build default)",
      });
      const modeDecision =
        options.mode !== undefined && options.mode !== "auto"
          ? { mode: options.mode, signal: `rhoEsbuildPlugin({ mode: "${options.mode}" })` }
          : detected;
      // The decision lines print once per build, on the first compile (the
      // setup hook has no root to resolve a manifest at); the warning law's
      // lines ride the same resolution, and strict fails the file that
      // trips it.
      let logged = false;
      const logOnce = (lines: HostLogLine[], fail: (text: string) => void): void => {
        if (logged) {
          return;
        }
        logged = true;
        for (const line of lines) {
          if (line.level === "error") fail(line.text);
          else console.error(formatHostLine(line));
        }
      };

      // Declarations before type-checking: every `.rho` under the working
      // directory gets its `.d.ts` at build start, from its own cached
      // compile — a fresh checkout type-checks before the first build
      // touches a .rho import. A file that does not compile standalone
      // (an only-in-project unit) or whose context refuses stays
      // declaration-less, exactly as when it is imported; nothing here
      // fails the build.
      // The source maps the build's .rho compiles produced, keyed by the
      // side file name the module's sourceMappingURL section spells: the
      // onEnd pass writes each beside the bundle's output (the outfile's
      // directory, or the outdir), so a host that loads the module from a
      // file or URL finds the map the section names. A memory build (no
      // outfile or outdir) writes nothing — the map still rides the module.
      const emittedMaps = new Map<string, string>();
      build.onStart?.(() => {
        if (options.dts === false) return;
        const root = build.initialOptions?.absWorkingDir ?? process.cwd();
        for (const file of rhoSourcesUnderRoot(root)) {
          writeStandaloneDeclarations(file, {
            host: "esbuild",
            mode: modeDecision.mode,
            ...(options.config !== undefined ? { config: options.config } : {}),
            ...(options.features !== undefined ? { features: options.features } : {}),
            ...(options.define !== undefined ? { define: options.define } : {}),
            generator: "@play-rho/esbuild-plugin",
          });
        }
      });

      // Every .rho specifier resolves to its absolute path under the "file"
      // namespace (bare specifiers are refused — .rho imports are file
      // paths, the same law rho's own import statement keeps). The compile
      // itself happens in onLoad.
      build.onResolve({ filter: /\.rho$/ }, (args) => {
        if (args.path.startsWith(".") || path.isAbsolute(args.path)) {
          return { path: path.resolve(args.resolveDir, args.path) };
        }
        return {
          errors: [
            {
              text:
                `'${args.path}' is a bare specifier — a .rho import is a file path relative to the importing module ` +
                `(rho's manifest [dependencies] table is the only way a 'name/…' import resolves)`,
            },
          ],
        };
      });

      // Optional because the Rollup wrapper's shim (examples/rollup-wrapper.
      // mjs) carries only the hooks the compile path needs — the side file
      // write is an esbuild-shape affordance, and a shim without the hook
      // just skips it (the map rides the module either way).
      build.onEnd?.(() => {
        if (emittedMaps.size === 0) return;
        const outdir = build.initialOptions?.outdir ?? (build.initialOptions?.outfile !== undefined ? path.dirname(build.initialOptions.outfile) : undefined);
        if (outdir === undefined) return;
        for (const [name, map] of emittedMaps) {
          try {
            mkdirSync(outdir, { recursive: true });
            writeFileSync(path.join(outdir, name), map, "utf8");
          } catch {
            // An unwritable output directory is not a build failure — the
            // map rides the module and the cache either way.
          }
        }
      });

      build.onLoad({ filter: /\.rho$/ }, (args) => {
        const file = args.path;
        try {
          const source = readFileSync(file, "utf8");
          const moduleName = path.basename(file, ".rho");
          const context = rhoHostContextForFile(file, {
            host: "esbuild",
            modeDecision,
            ...(options.config !== undefined ? { config: options.config } : {}),
            ...(options.debug !== undefined ? { debug: options.debug } : {}),
            alwaysLogDecision: true,
            ...(options.features !== undefined ? { features: options.features } : {}),
            ...(options.strict !== undefined ? { strict: options.strict } : {}),
            ...(options.define !== undefined ? { define: options.define } : {}),
          });
          logOnce(context.lines, (text) => {
            throw new RhoCompileError(text);
          });
          // The failed compile's diagnostics, captured for the refusal the
          // cache outcome's ok:false carries.
          let failure: { diagnostics: Diagnostic[]; modules: ProjectModuleInfo[] } | undefined;
          // The shared compile cache: a warm session answers this import
          // from `.rho-cache/` (the identity inputs — source, manifest,
          // mode, resolved build — unchanged, every recorded
          // input re-hashed), a miss compiles and records.
          // The source map (the item's DevTools layer): every compile
          // carries one unless the option opted out — the build options gain
          // the spelling and the section's stable `<module>.wasm.map` URL,
          // and the map text rides the cache outcome both ways. The esbuild
          // embedding inlines the wasm as base64 (no URL to resolve the
          // section against), so the side file the onEnd pass writes is the
          // artifact the URL names for a host that loads the module from
          // disk or serves it.
          const buildOptions =
            options.sourcemap === false
              ? context.projectOptions.build
              : {
                  ...context.projectOptions.build,
                  sourcemap: "external" as const,
                  sourcemapUrl: `${moduleName}.wasm.map`,
                };
          const outcome = rhoCachedProjectCompile({
            file,
            source,
            manifestPath: context.manifestPath,
            manifestText: manifestTextOf(context.manifestPath),
            mode: modeDecision.mode,
            build: buildOptions,
            compile: () => {
              const disk = rhoDiskResolver();
              const project = compileProject(source, {
                path: file,
                // One incremental-lowering cache per entry file (see
                // reuseCaches). A cache whose entry file is gone — renamed,
                // deleted, or its watch session ended — records lowering
                // state no build will reach again: it drops here, one
                // existence check per held cache.
                reuse: (() => {
                  for (const held of reuseCaches.keys()) {
                    if (held !== file && !existsSync(held)) reuseCaches.delete(held);
                  }
                  let cache = reuseCaches.get(file);
                  if (cache === undefined) {
                    cache = new FunctionReuseCache();
                    reuseCaches.set(file, cache);
                  }
                  return cache;
                })(),
                // An undeclared std import names the declaration and
                // install steps, before the compiler can report a bare
                // unresolved import; a declared std route resolves under
                // its dependency root like any other.
                resolve: resolverWithStdCure(context.projectOptions.scopes, disk, context.manifestPath),
                ...context.projectOptions,
                // The host's resolved emit options ride the compile — the
                // sourcemap spelling the cache keyed (`build.sourcemap`
                // external, the stable `<module>.wasm.map` URL) is the
                // compile's own request, not an identity input alone: a
                // build that keys a map must compile one (the vite plugin's
                // own spread, the same law).
                ...(buildOptions !== undefined ? { build: buildOptions } : {}),
                // The `"paths"` map spelling's base: the package root (the
                // manifest's directory), the same law the CLI's build
                // applies, so the emitted `<module>.wasm.map` names
                // package-relative sources.
                ...(buildOptions?.sourcemapSources === "paths" && context.manifestPath !== null
                  ? { sourcemapSourcesRoot: path.dirname(context.manifestPath) }
                  : {}),
              });
              if (!project.result.ok || project.result.wasm === undefined) {
                failure = { diagnostics: project.result.diagnostics, modules: project.modules };
              }
              return {
                ok: project.result.ok && project.result.wasm !== undefined,
                wasm: project.result.wasm,
                modules: project.modules,
                ...(project.result.sourceMap !== undefined ? { sourceMap: project.result.sourceMap } : {}),
              };
            },
          });
          if (!outcome.ok) {
            // The refusal keeps the formatted text and gains the
            // structured location: the offending .rho file, the 1-based
            // line, the 0-based column and the line's own text — the
            // editor's problem list points at the rho source.
            const text = rhoDiagnosticsMessage(file, failure!.diagnostics, failure!.modules);
            const location = rhoFirstDiagnosticLocation(failure!.diagnostics, failure!.modules);
            return {
              errors: [
                {
                  text,
                  ...(location === undefined
                    ? {}
                    : {
                        location: {
                          file: location.file,
                          line: location.line,
                          column: location.column,
                          length: location.length,
                          lineText: location.lineText,
                        },
                      }),
                },
              ],
            };
          }
          const wasm = outcome.wasm;
          const { declaredImports, hasMain, methods } = rhoModuleSurface(
            wasm,
            displayPathOf(file),
            externs !== undefined,
          );
          // What debug carries: a debug build's glue renders the
          // trap record and the shadow call stack under a runtime error; a
          // dev build prints the leak report to the console on page unload.
          // The source table rides the cache outcome's unit list — the hit
          // path re-reads the recorded files, so a served module carries
          // the same table a fresh compile would.
          const debug = context.debugCarry
            ? {
                modules: outcome.units.map((unit) => ({
                  name: unit.path,
                  base: unit.base,
                  lines: lineStartsOf(unit.source),
                })),
                ...(modeDecision.mode === "dev" ? { leakReport: true } : {}),
              }
            : undefined;
          if (outcome.sourceMap !== undefined) {
            emittedMaps.set(`${moduleName}.wasm.map`, outcome.sourceMap);
          }
          const parsedMap = outcome.sourceMap !== undefined ? parseWasmSourceMap(outcome.sourceMap) : undefined;
          const glueTable =
            parsedMap !== undefined && debug === undefined
              ? {
                  sources: parsedMap.sources,
                  frames: parsedMap.frames.map(
                    (row) => {
                      const [offset, source, line, column] = Array.isArray(row)
                        ? row
                        : [row.offset, row.source, row.line, row.column];
                      return [offset, source, line, column] as [number, number, number, number];
                    },
                  ),
                }
              : undefined;
          const js = embedGlueModule(wasm, declaredImports, {
            moduleName,
            hasMain,
            methods,
            ...(context.web.views !== undefined ? { views: context.web.views } : {}),
            ...(context.web.chars !== undefined ? { chars: context.web.chars } : {}),
            ...(externs !== undefined ? { externsSpecifier: externs } : {}),
            ...(debug !== undefined ? { debug } : {}),
            ...(glueTable !== undefined ? { sourceMap: glueTable } : {}),
            header:
              `// Generated by @play-rho/esbuild-plugin from ${displayPathOf(file)} — do not edit.\n` +
              `// Importing this module instantiates the compiled module once\n` +
              `// (top-level await) and binds its pub fns${hasMain ? ", main" : ""}, liveObjects and setWrite;\n` +
              `// the default export is the module object.`,
          });
          if (options.dts !== false) {
            writeModuleDeclarations(file, wasm, "@play-rho/esbuild-plugin");
          }
          // The watch graph: every unit the compile pulled in (imported
          // units are read by the rho resolver, not through esbuild's own
          // resolution, so they are not on the module graph) plus the
          // governing rho.toml — `rho add`/`rho remove` and a hand route
          // or [build] edit recompile the module under esbuild's watch,
          // the same law the CLI's watch and the vite dev server keep.
          const watched = [
            ...outcome.units.map((unit) => unit.path).filter((unitPath) => path.isAbsolute(unitPath) && existsSync(unitPath)),
            ...(context.manifestPath !== null && existsSync(context.manifestPath) ? [context.manifestPath] : []),
          ];
          return { contents: js, loader: "js", ...(watched.length > 0 ? { watchFiles: watched } : {}) };
        } catch (err) {
          // A manifest problem above the file, a compile refusal, an
          // externs refusal or a rho_abi-less module: a clean build failure
          // carrying the message, esbuild's own error shape — never a thrown
          // exception the CLI reports as a plugin crash.
          if (
            err instanceof ManifestError ||
            err instanceof ProfileError ||
            err instanceof RhoCompileError ||
            err instanceof RhoEmbedError
          ) {
            return { errors: [{ text: err.message }] };
          }
          throw err;
        }
      });
    },
  };
}
