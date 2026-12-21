// The build step after tsc: bundle the page entry (the compiler's group
// builders plus the embedders) into dist/page.js as an IIFE the harness's
// loader page parks on window.rhoReal. Browser target, no minification —
// the legs' failures must read like the source.
import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(new URL(import.meta.url)));

await build({
  entryPoints: [join(here, "src", "entry.ts")],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  outfile: join(here, "dist", "page.js"),
  minify: false,
  legalComments: "none",
  logLevel: "silent",
});
