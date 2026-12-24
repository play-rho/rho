/**
 * Freeze the standalone library glue's runtime machinery: bundle
 * `src/lib-runtime-entry.ts` (every name the glue generator may import from
 * `@play-rho/runtime`) into `dist/lib-runtime.js` — one IIFE answering the
 * names on a single `__rhoLibRuntime` object. `rho build --lib`'s
 * standalone shape embeds this text into each generated `<name>.js`, so the
 * published package carries its typed runtime machinery locally instead of
 * importing the bare specifier: no undeclared import, no registry
 * dependency. Not a size lever: the bundle is emitted unminified, readable
 * like the rest of the toolchain's artifacts.
 */

import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

await build({
  entryPoints: [join(here, "..", "src", "lib-runtime-entry.ts")],
  bundle: true,
  format: "iife",
  globalName: "__rhoLibRuntime",
  platform: "neutral",
  target: "es2022",
  minify: false,
  legalComments: "none",
  outfile: join(here, "..", "dist", "lib-runtime.js"),
  logLevel: "warning",
});
