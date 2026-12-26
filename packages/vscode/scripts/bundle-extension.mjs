/**
 * Bundle the extension's host side into one `dist/extension.js` (the
 * manifest's `main`): `src/extension.ts` plus every runtime module it
 * imports — the package's own sources and `vscode-languageclient` — into a
 * single readable CommonJS file. Only `vscode` stays external: the editor
 * provides it to the extension host at runtime.
 *
 * This is the VSIX's self-containment law. The extension publishes with
 * `vsce package --no-dependencies` (no node_modules in the payload), so a
 * bare `require("vscode-languageclient")` would crash the extension on
 * activation — the module the manifest used to declare as a runtime
 * dependency must ride inside the bundle instead. `test/vsix.test.mjs`
 * packs a real VSIX and holds the bundle to that law, and the opt-in
 * install/activation smoke (`pnpm --filter rho smoke:vsix`) activates the
 * installed VSIX in a clean-profile editor, which fails exactly this way if
 * the bundle ever loses it.
 *
 * Not a size lever: the bundle is emitted unminified, readable like the
 * rest of the toolchain's artifacts; the languageclient MIT header rides
 * along (esbuild keeps its legal comments).
 */

import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

await build({
  entryPoints: [join(here, "..", "src", "extension.ts")],
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "es2022",
  // The editor supplies the module; everything else rides in the file.
  external: ["vscode"],
  minify: false,
  legalComments: "inline",
  outfile: join(here, "..", "dist", "extension.js"),
  logLevel: "warning",
});
