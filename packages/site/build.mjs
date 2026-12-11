#!/usr/bin/env node
/**
 * Build the website into `dist/`.
 *
 *   dist/index.html               the landing page
 *   dist/playground/index.html    the playground
 *   dist/assets/site.css          one stylesheet for both pages
 *   dist/assets/landing.js        page script of the landing page
 *   dist/assets/playground.js     page script of the playground
 *   dist/assets/run-worker.js      runs a compiled program off the page thread
 *   dist/assets/compiler.js       the compiler, loaded on demand by both pages
 *
 * Every URL in the output is relative, so the site works from any directory:
 * a local preview, GitHub Pages' `/rho/` sub-path, or a domain root.
 *
 * Code shown on the landing page is highlighted at build time with the
 * compiler's own lexer and comes from `examples/` through the same plugin
 * the page scripts use, so the page can only show programs that exist.
 */

import { build } from "esbuild";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import * as compiler from "@play-rho/compiler";
import { highlightToHtml } from "@play-rho/playground";
import { listExamples } from "../../tools/examples.mjs";
import { rhoExamplesPlugin } from "../../tools/esbuild-examples.mjs";

const SITE = fileURLToPath(new URL("./", import.meta.url));
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const SRC = join(SITE, "src");
const DIST = join(SITE, "dist");

const examples = new Map(
  [...listExamples(join(REPO, "examples")), ...listExamples(join(REPO, "examples", "bench"))].map(
    (example) => [example.file, example],
  ),
);

/** Highlighted program of the example named in a `data-example` attribute. */
function codeOf(file) {
  const example = examples.get(file);
  if (example === undefined) {
    throw new Error(`the website refers to '${file}', which is not a program in examples/`);
  }
  return highlightToHtml(compiler, example.program);
}

/** Every relative `src`/`href` in a built page must resolve to a file. */
function checkReferences(html, pageDir) {
  for (const [, url] of html.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
    if (/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(url)) continue;
    if (!existsSync(join(pageDir, url.split(/[?#]/)[0]))) {
      throw new Error(`the page refers to '${url}', which the build did not produce`);
    }
  }
}

const options = {
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  legalComments: "none",
  plugins: [rhoExamplesPlugin()],
};

rmSync(DIST, { recursive: true, force: true });
mkdirSync(join(DIST, "assets"), { recursive: true });

await build({
  ...options,
  entryPoints: [join(SRC, "assets", "compiler.ts")],
  outfile: join(DIST, "assets", "compiler.js"),
});
await build({
  ...options,
  entryPoints: [
    join(SRC, "assets", "landing.ts"),
    join(SRC, "assets", "playground.ts"),
    join(SRC, "assets", "run-worker.ts"),
  ],
  outdir: join(DIST, "assets"),
});

// Each code card of the landing page is `<... data-example="file">...<!-- @code -->`.
let landing = readFileSync(join(SRC, "index.html"), "utf8");
landing = landing.replace(
  /data-example="([^"]+)">([\s\S]*?)<!-- @code -->/g,
  (_match, file, between) => {
    if (between.includes("data-example=")) {
      throw new Error(`the code card for '${file}' has no <!-- @code --> marker`);
    }
    return `data-example="${file}">${between}${codeOf(file)}`;
  },
);
if (landing.includes("<!-- @code -->")) {
  throw new Error("a <!-- @code --> marker sits outside a code card");
}
for (const [, file] of landing.matchAll(/\bdata-benchmark="([^"]+)"/g)) {
  if (!examples.has(file)) {
    throw new Error(`the benchmark table refers to '${file}', which is not a program in examples/bench/`);
  }
}

cpSync(join(SRC, "assets", "site.css"), join(DIST, "assets", "site.css"));
mkdirSync(join(DIST, "playground"), { recursive: true });
cpSync(join(SRC, "playground", "index.html"), join(DIST, "playground", "index.html"));
writeFileSync(join(DIST, "index.html"), landing);
// GitHub Pages must serve every file as is; no Jekyll processing.
writeFileSync(join(DIST, ".nojekyll"), "");

checkReferences(landing, DIST);
checkReferences(readFileSync(join(DIST, "playground", "index.html"), "utf8"), join(DIST, "playground"));

const describe = (file) => {
  const bytes = readFileSync(file);
  const kb = (n) => `${(n / 1024).toFixed(1).padStart(6)} KB`;
  return `${kb(bytes.length)}  (${kb(gzipSync(bytes).length)} gzip)`;
};
console.log("site built:");
for (const name of [
  "index.html",
  "playground/index.html",
  "assets/site.css",
  "assets/landing.js",
  "assets/playground.js",
  "assets/run-worker.js",
  "assets/compiler.js",
]) {
  console.log(`  ${name.padEnd(24)} ${describe(join(DIST, name))}`);
}
