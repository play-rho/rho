/**
 * The demo's build: three esbuild bundles, mirroring how the site assembles
 * its assets (one compiler bundle outside the page bundle, page code beside
 * it). Run from this directory:
 *
 *   pnpm build        # or: node build.mjs
 *
 *   vendor/compiler.js          the compiler, bundled from the workspace's
 *                               built package (no Node-only APIs in it), one
 *                               lazily-imported file shared by the renderer
 *                               and the run worker
 *   renderer/app.js             the window's UI (imports the compiler file)
 *   renderer/run-worker.js      the run worker (imports the compiler file)
 *
 * The renderer's sources live IN renderer/ and their bundles are written
 * beside them, so the import specifier `../vendor/compiler.js` is the same
 * string for TypeScript (which reads vendor/compiler.d.ts), esbuild (which
 * leaves it external — one compiler file, shared) and the running page
 * (which resolves it against the served bundle). index.html and app.css are
 * tracked sources there, not build outputs.
 *
 * The workspace compiler is consumed from its built `dist` — the demo never
 * links the workspace into its own dependency graph (see pnpm-workspace.yaml),
 * so `pnpm install` here downloads only electron and esbuild. Building the
 * demo therefore requires the workspace to be built first: `pnpm build` at the
 * repository root, the same prerequisite `rho run` has for its CLI.
 */

import { build } from "esbuild";
import { accessSync, constants } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const COMPILER_DIST = join(HERE, "..", "..", "packages", "compiler", "dist", "src", "index.js");

try {
  accessSync(COMPILER_DIST, constants.R_OK);
} catch {
  console.error(
    "build.mjs: the workspace compiler is not built yet.\n" +
      "Run `pnpm build` at the repository root first, then `pnpm build` here.",
  );
  process.exit(1);
}

// The two page-side bundles import the compiler bundle by its relative path
// and esbuild must leave that import alone: one compiler file is loaded once
// and shared by the renderer and the worker, exactly like the site's
// assets/compiler.js. The specifier here must match the import statement's.
const EXTERNAL_COMPILER = "../vendor/compiler.js";

const common = {
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: false,
  legalComments: "none",
  sourcemap: "inline",
};

await build({
  ...common,
  entryPoints: [join(HERE, "src", "compiler-entry.ts")],
  outfile: join(HERE, "vendor", "compiler.js"),
});

await build({
  ...common,
  entryPoints: [join(HERE, "renderer", "app.ts")],
  outfile: join(HERE, "renderer", "app.js"),
  external: [EXTERNAL_COMPILER],
});

await build({
  ...common,
  entryPoints: [join(HERE, "renderer", "run-worker.ts")],
  outfile: join(HERE, "renderer", "run-worker.js"),
  external: [EXTERNAL_COMPILER],
});

console.log("build.mjs: vendor/compiler.js, renderer/app.js, renderer/run-worker.js written");
