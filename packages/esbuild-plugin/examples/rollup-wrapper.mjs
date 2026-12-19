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
