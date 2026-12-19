/**
 * @play-rho/esbuild-plugin — import .rho files directly in an esbuild build.
 *
 * Every `.rho` import is compiled with @play-rho/compiler during the build
 * (multi-file projects included: `import "lib.rho";` resolves through the
 * filesystem exactly as the CLI resolves it) and the import resolves to
 * generated ES-module glue that instantiates the module once at import time
 * (top-level await) and exports one function per `pub fn` plus `main`,
 * `liveObjects` and `setWrite`, with the whole module object as the default
 * export. The wasm rides the served source as base64; the write shim
 * branches on `process.versions.node`, so the same output runs in Node and
 * in a browser bundle.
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
 * `rho build`: the `[build]` emit options, the `[web]` per-export glue
 * configuration, and the `[dependencies]` graph (`import "std/json";` works
 * with no manifest at all — the builtin `std` dependency every host
 * registers).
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

import { readFileSync } from "node:fs";
import path from "node:path";

import { compileProject } from "@play-rho/compiler";
import {
  RhoEmbedError,
  displayPathOf,
  embedGlueModule,
  rhoDiskResolver,
  rhoDiagnosticsMessage,
  rhoModuleSurface,
  rhoProjectOptionsForFile,
} from "@play-rho/cli/embed";
import { ManifestError } from "@play-rho/cli/manifest";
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
   * The directory the builtin `std` dependency resolves `import "std/…";`
   * into, in three spellings: undefined (the default) follows the std
   * resolution order at the source file — an npm-installed `@play-rho/std`
   * wins over the std the CLI package bundles (this plugin's dependency —
   * the glue generator lives there too); a path pins your own std root; and
   * `null` turns the builtin off, so a std import only resolves when the
   * project's manifest wires its own dependency.
   */
  stdRoot?: string | null;
  /**
   * Compile the `.rho` imports with the compiler's SIMD builtin surface
   * available (the V128 arithmetic methods, the splats and the window
   * loads/stores over Array/Bytes). `false` rejects every SIMD call at its
   * site with a pointed E0213 diagnostic — the build for engines without
   * wasm SIMD (a module carrying v128 instructions does not even load in
   * one) wants it off. Unlike the vite plugin there is no browserslist
   * reading here: absent, the compiler's default (on) applies.
   */
  simd?: boolean;
}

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
  return {
    name: "@play-rho/esbuild-plugin",
    setup(build) {
      const externs = options.externs;
      const loaderOptions = {
        ...(options.stdRoot !== undefined ? { stdRoot: options.stdRoot } : {}),
        ...(options.simd !== undefined ? { simd: options.simd } : {}),
      };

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

      build.onLoad({ filter: /\.rho$/ }, (args) => {
        const file = args.path;
        try {
          const source = readFileSync(file, "utf8");
          const moduleName = path.basename(file, ".rho");
          const { projectOptions, web } = rhoProjectOptionsForFile(file, loaderOptions);
          const project = compileProject(source, {
            path: file,
            resolve: rhoDiskResolver(),
            ...projectOptions,
          });
          if (!project.result.ok || project.result.wasm === undefined) {
            return { errors: [{ text: rhoDiagnosticsMessage(file, project.result.diagnostics, project.modules) }] };
          }
          const { declaredImports, hasMain, methods } = rhoModuleSurface(
            project.result.wasm,
            displayPathOf(file),
            externs !== undefined,
          );
          const js = embedGlueModule(project.result.wasm, declaredImports, {
            moduleName,
            hasMain,
            methods,
            ...(web.views !== undefined ? { views: web.views } : {}),
            ...(web.chars !== undefined ? { chars: web.chars } : {}),
            ...(externs !== undefined ? { externsSpecifier: externs } : {}),
            header:
              `// Generated by @play-rho/esbuild-plugin from ${displayPathOf(file)} — do not edit.\n` +
              `// Importing this module instantiates the compiled module once\n` +
              `// (top-level await) and binds its pub fns${hasMain ? ", main" : ""}, liveObjects and setWrite;\n` +
              `// the default export is the module object.`,
          });
          return { contents: js, loader: "js" };
        } catch (err) {
          // A manifest problem above the file, a compile refusal, an
          // externs refusal or a rho_abi-less module: a clean build failure
          // carrying the message, esbuild's own error shape — never a thrown
          // exception the CLI reports as a plugin crash.
          if (err instanceof ManifestError || err instanceof RhoCompileError || err instanceof RhoEmbedError) {
            return { errors: [{ text: err.message }] };
          }
          throw err;
        }
      });
    },
  };
}
