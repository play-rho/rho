#!/usr/bin/env node
/**
 * Build the website into `dist/`.
 *
 *   dist/index.html               the landing page
 *   dist/playground/index.html    the playground
 *   dist/guide/index.html         the language guide
 *   dist/interop/index.html       the typed JavaScript boundary
 *   dist/examples/index.html      the examples gallery
 *   dist/std/index.html           the standard library reference
 *   dist/assets/site.css          one stylesheet for every page
 *   dist/assets/landing.js        page script of the landing page
 *   dist/assets/playground.js     page script of the playground
 *   dist/assets/docs.js           page script of guide/examples/std
 *   dist/assets/interop.js        page script of the interop page
 *   dist/assets/interop-worker.js boundary calls off the interop page's thread
 *   dist/assets/run-worker.js     runs a compiled program off the page thread
 *   dist/assets/compiler.js       the compiler, loaded on demand by every page
 *   dist/assets/std/<unit>.rho    the std units a runnable card imports
 *
 * Every URL in the output is relative, so the site works from any directory:
 * a local preview, GitHub Pages' `/rho/` sub-path, or a domain root.
 *
 * The rho code shown anywhere comes from the real sources: `examples/`
 * through the same plugin the page scripts use, `std/` parsed from the
 * units themselves, and the interop page's generated glue and declarations
 * compiled and generated at build time from the page's own demo module —
 * the site can only show programs that exist and outputs that are real.
 */

import { build } from "esbuild";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import * as compiler from "@play-rho/compiler";
import { generateGlue } from "@play-rho/cli/dist/glue.js";
import { generateModuleDeclarations } from "@play-rho/vite-plugin";
import { highlightToHtml } from "@play-rho/playground";
import { listExamples } from "../../tools/examples.mjs";
import { rhoExamplesPlugin } from "../../tools/esbuild-examples.mjs";

const SITE = fileURLToPath(new URL("./", import.meta.url));
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const SRC = join(SITE, "src");
const DIST = join(SITE, "dist");
const STD = join(REPO, "std");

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

/** Decode the five entities the pages' inline sources may use. */
function decodeEntities(text) {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

/** The std unit files some card imports, collected from `data-needs` attributes. */
function neededStdUnits(page) {
  return [...page.matchAll(/\bdata-needs="([^"]+)"/g)].flatMap(([, list]) =>
    list.split(/\s+/).filter((unit) => unit !== ""),
  );
}

/**
 * Fill a docs page's static rho:
 * - `data-example` cards: the example's highlighted source in place of the
 *   `<!-- @code -->` marker;
 * - `data-badge` cards: the documented result badge (`→ N`), from the
 *   example's `// expect:` header or the card's own `data-expect`;
 * - `data-inline` cards: their own source, highlighted in place.
 * Every step fails the build when its premise breaks, so a page can never
 * ship a snippet that is not compiled here or in the test suite.
 */
function decorate(html, inlineSources) {
  // Code cards that name an example file. The attribute need not be last in
  // the figure tag; whatever follows rides along.
  html = html.replace(
    /data-example="([^"]+)"([^>]*)>([\s\S]*?)<!-- @code -->/g,
    (_match, file, attrs, between) => {
      if (between.includes("data-example=")) {
        throw new Error(`the code card for '${file}' has no <!-- @code --> marker`);
      }
      return `data-example="${file}"${attrs}>${between}${codeOf(file)}`;
    },
  );
  if (html.includes("<!-- @code -->")) {
    throw new Error("a <!-- @code --> marker sits outside a code card");
  }

  // Fill the documented-result badges, one card at a time.
  html = html.replace(/<figure class="code-card[^"]*"([\s\S]*?)<\/figure>/g, (figure, head) => {
    if (!head.includes("data-badge") && !figure.includes('class="card-expect" data-badge')) {
      return figure;
    }
    const expect = head.match(/data-example="([^"]+)"/)
      ? examples.get(head.match(/data-example="([^"]+)"/)[1])?.expect
      : head.match(/data-expect="([^"]+)"/)?.[1];
    if (expect === undefined) {
      throw new Error(`a badge card documents no result:\n${figure.slice(0, 200)}`);
    }
    return figure.replace(
      '<span class="card-expect" data-badge></span>',
      `<span class="card-expect">→ ${expect}</span>`,
    );
  });
  if (html.includes('class="card-expect" data-badge')) {
    throw new Error("a result badge sits outside a code card");
  }

  // Inline cards: the source sits in an HTML comment so it can carry `<`,
  // `>` and `&` raw. The build remembers each named source (later steps
  // compile them for real), then highlights it in place.
  html = html.replace(
    /<code><!-- @rho\n([\s\S]*?)\n--><\/code>/g,
    (match, source, offset) => {
      const name = /data-name="([^"]+)"/.exec(html.slice(Math.max(0, offset - 800), offset))?.[1];
      if (name !== undefined && inlineSources !== undefined) {
        inlineSources.set(name, source);
      }
      return `<code>${highlightToHtml(compiler, source)}</code>`;
    },
  );
  if (html.includes("<!-- @rho")) {
    throw new Error("an inline rho source marker was not processed");
  }
  return html;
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

/**
 * The module's own import section, enumerated the way the CLI does before
 * generating glue — the glue builds exactly the declared WASI shims.
 */
function declaredImportsOf(wasm) {
  return WebAssembly.Module.imports(new WebAssembly.Module(wasm.slice()));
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
    join(SRC, "assets", "docs.ts"),
    join(SRC, "assets", "interop.ts"),
    join(SRC, "assets", "interop-worker.ts"),
    join(SRC, "assets", "run-worker.ts"),
  ],
  outdir: join(DIST, "assets"),
});

// Each code card is `<... data-example="file">...<!-- @code -->` or carries
// its source in a `<!-- @rho ... -->` comment; both are processed above.
const pages = new Map([
  ["index.html", readFileSync(join(SRC, "index.html"), "utf8")],
  ["playground/index.html", readFileSync(join(SRC, "playground", "index.html"), "utf8")],
  ["guide/index.html", readFileSync(join(SRC, "guide", "index.html"), "utf8")],
  ["interop/index.html", readFileSync(join(SRC, "interop", "index.html"), "utf8")],
  ["examples/index.html", readFileSync(join(SRC, "examples", "index.html"), "utf8")],
  ["std/index.html", readFileSync(join(SRC, "std", "index.html"), "utf8")],
]);

const inlineSources = new Map();
for (const [path, html] of pages) {
  pages.set(path, decorate(html, inlineSources));
}

// The landing page's teaser: the declarations card shows what `rho build
// --web` generates for the very module in the card beside it.
{
  const source = inlineSources.get("library.rho");
  if (source === undefined) throw new Error("the landing page has no 'library.rho' inline card");
  const compiled = compiler.compile(source);
  if (!compiled.ok) {
    throw new Error(
      `the landing teaser module does not compile:\n${compiled.diagnostics
        .map((d) => `${d.severity}: ${d.message}`)
        .join("\n")}`,
    );
  }
  const generated = generateGlue(compiled.wasm, declaredImportsOf(compiled.wasm), { moduleName: "library" });
  if (generated === undefined) throw new Error("the landing teaser module carries no rho_abi section");
  let landing = pages.get("index.html");
  if (!landing.includes("<!-- @teaser-dts -->")) {
    throw new Error("the landing page has no <!-- @teaser-dts --> marker");
  }
  const dts = generated.dts.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  pages.set("index.html", landing.replace("<!-- @teaser-dts -->", dts));
}

// The interop page: compile the demo module the page ships in its editable
// panel, then generate the declaration and glue files beside it exactly the
// way `rho build --web` would — the page shows real tool output or nothing.
{
  const html = pages.get("interop/index.html");
  const textarea = /<textarea id="demo-source"[^>]*>([\s\S]*?)<\/textarea>/.exec(html);
  if (textarea === null) throw new Error("the interop page has no #demo-source textarea");
  const source = decodeEntities(textarea[1]).replace(/^\n/, "");
  const compiled = compiler.compile(source);
  if (!compiled.ok) {
    throw new Error(
      `the interop demo module does not compile:\n${compiled.diagnostics
        .map((d) => `${d.severity}: ${d.message}`)
        .join("\n")}`,
    );
  }
  const generated = generateGlue(compiled.wasm, declaredImportsOf(compiled.wasm), { moduleName: "library" });
  if (generated === undefined) throw new Error("the interop demo module carries no rho_abi section");

  // The full generated declarations file, verbatim.
  if (!html.includes("<!-- @glue-dts -->")) {
    throw new Error("the interop page has no <!-- @glue-dts --> marker");
  }
  const dts = generated.dts
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  pages.set("interop/index.html", html.replace("<!-- @glue-dts -->", dts));

  // Named excerpts of the generated glue: the method bodies for the exports
  // the page names, each exactly as generated.
  const excerptMatch = /<!-- @glue-js:([a-z0-9_,]+) -->/.exec(html);
  if (excerptMatch === null) {
    throw new Error("the interop page has no <!-- @glue-js:... --> marker");
  }
  const wanted = excerptMatch[1].split(",");
  const excerpts = [];
  for (const name of wanted) {
    const begin = `  const ${name} = (`;
    const start = generated.js.indexOf(begin);
    if (start === -1) {
      throw new Error(`the generated glue has no method '${name}' to excerpt`);
    }
    const end = generated.js.indexOf("\n  };\n", start);
    if (end === -1) throw new Error(`the generated glue method '${name}' has no end`);
    excerpts.push(generated.js.slice(start, end + "\n  };".length));
  }
  const js = excerpts
    .join("\n\n")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  pages.set(
    "interop/index.html",
    pages.get("interop/index.html").replace(excerptMatch[0], js),
  );

  // The CLI session, with the real numbers the compile above produced —
  // worded exactly as `rho build` prints them.
  const exportCount = generated.exports;
  const output = [
    `wrote library.wasm (${compiled.wasm.length} bytes)`,
    `wrote library.js (glue, ${exportCount} export${exportCount === 1 ? "" : "s"})`,
    "wrote library.d.ts (glue declarations)",
  ]
    .join("\n")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  if (!pages.get("interop/index.html").includes("<!-- @build-output -->")) {
    throw new Error("the interop page has no <!-- @build-output --> marker");
  }
  pages.set(
    "interop/index.html",
    pages.get("interop/index.html").replace("<!-- @build-output -->", output),
  );
}

// The interop page's vite section: the declarations card shows exactly what
// @play-rho/vite-plugin writes beside the section's own module — compiled
// here, the page shows real tool output or nothing.
{
  const source = inlineSources.get("vite-app.rho");
  if (source === undefined) throw new Error("the interop page has no 'vite-app.rho' inline card");
  const compiled = compiler.compile(source);
  if (!compiled.ok) {
    throw new Error(
      `the vite section's module does not compile:\n${compiled.diagnostics
        .map((d) => `${d.severity}: ${d.message}`)
        .join("\n")}`,
    );
  }
  const generated = generateModuleDeclarations(compiled.wasm, { moduleName: "app" });
  if (generated === undefined) throw new Error("the vite section's module carries no rho_abi section");
  let page = pages.get("interop/index.html");
  if (!page.includes("<!-- @vite-dts -->")) {
    throw new Error("the interop page has no <!-- @vite-dts --> marker");
  }
  const dts = generated.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  pages.set("interop/index.html", page.replace("<!-- @vite-dts -->", dts));
}

// The std reference: one section per unit, generated from the unit sources.
{
  let html = pages.get("std/index.html");
  const unitTaglines = new Map();
  const unitsHtml = stdUnitsHtml(unitTaglines);
  if (!html.includes("<!-- @std-units -->")) {
    throw new Error("the std page has no <!-- @std-units --> marker");
  }
  html = html.replace("<!-- @std-units -->", unitsHtml);
  if (!html.includes("<!-- @std-toc -->")) {
    throw new Error("the std page has no <!-- @std-toc --> marker");
  }
  const toc = [...unitTaglines.keys()]
    .map((unit) => `<a href="#u-${unit}">${unit}</a>`)
    .join("");
  pages.set("std/index.html", html.replace("<!-- @std-toc -->", toc));

  // Copy the units that runnable cards import, so the browser can resolve
  // them; every unit is readable on GitHub through the page's own links.
  const units = [...pages.values()].flatMap((page) => neededStdUnits(page));
  if (units.length > 0) {
    mkdirSync(join(DIST, "assets", "std"), { recursive: true });
    for (const unit of new Set(units)) {
      cpSync(join(STD, unit), join(DIST, "assets", "std", unit));
    }
  }
}

function stdUnitsHtml(unitTaglines) {
  const units = [
    "base64", "bigint", "bits", "bitset", "bytesio", "checked", "csv", "deque",
    "fmt", "hash", "hex", "inflate", "ini", "json", "math", "omap", "parse",
    "pqueue", "props", "random", "sort", "test", "text", "time", "wav",
  ];
  const esc = (text) =>
    text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const sections = [];
  for (const unit of units) {
    const text = readFileSync(join(STD, `${unit}.rho`), "utf8");
    // The unit tagline: the header comment's first line — a `name — summary`
    // sentence, joined with the following comment lines while it runs on,
    // then cut at the last complete sentence so a wrapped law never dangles.
    const lines = text.split("\n");
    const headerLine = /^\/\/ (.+?) — (.+)$/.exec(lines[0]);
    if (headerLine === null || headerLine[1] !== unit) {
      throw new Error(`std/${unit}.rho does not open with a '// ${unit} — ...' tagline`);
    }
    let tagline = headerLine[2];
    for (let j = 1; j < 3 && j < lines.length && lines[j].startsWith("// ") && !/[.!?]["']?$/.test(tagline); j++) {
      tagline += ` ${lines[j].slice(3).trim()}`;
    }
    if (!/[.!?]["']?$/.test(tagline)) {
      const cut = tagline.search(/[.!?]["']?\s/);
      if (cut > 0) tagline = tagline.slice(0, cut + 1);
    }
    unitTaglines.set(unit, tagline);
    // One row per exported function: the whole signature, plus the first
    // line of the doc comment above it (when the function carries one).
    const rows = [];
    for (let i = 0; i < lines.length; i++) {
      const match = /^pub fn (.+?) \{$/.exec(lines[i]);
      if (match === null) continue;
      let doc = "";
      for (let j = i - 1; j >= 0 && /^\/\//.test(lines[j]) && !/^\/\/ -{4,}/.test(lines[j]); j--) {
        doc = `${lines[j].replace(/^\/\/ ?/, "")}\n${doc}`;
      }
      const summary = esc(doc.trim().split("\n")[0] ?? "");
      rows.push(
        `<tr><td><code>${esc(`pub fn ${match[1]}`)}</code></td><td class="std-doc">${
          summary === "" ? "" : summary
        }</td></tr>`,
      );
    }
    sections.push(
      `<section class="std-unit" id="u-${unit}">\n` +
        `  <h3><span class="std-name">${unit}</span><span class="std-path">std/${unit}.rho</span>` +
        `<a class="std-source" href="https://github.com/play-rho/rho/blob/master/std/${unit}.rho">source ↗</a></h3>\n` +
        `  <p class="std-desc" data-std-unit="${unit}">${esc(tagline)}</p>\n` +
        (rows.length > 0
          ? `  <div class="table-scroll"><table class="std-table">\n    ${rows.join("\n    ")}\n  </table></div>\n`
          : `  <p class="std-desc" data-i18n="std.nofns">${esc(
              "This unit exports no functions to a host; its functions serve other units.",
            )}</p>\n`) +
        `</section>`,
    );
  }
  return sections.join("\n");
}

cpSync(join(SRC, "assets", "site.css"), join(DIST, "assets", "site.css"));
for (const dir of ["playground", "guide", "interop", "examples", "std"]) {
  mkdirSync(join(DIST, dir), { recursive: true });
}
for (const [path, html] of pages) {
  writeFileSync(join(DIST, path), html);
}
// GitHub Pages must serve every file as is; no Jekyll processing.
writeFileSync(join(DIST, ".nojekyll"), "");

for (const [path, html] of pages) {
  checkReferences(html, join(DIST, path, ".."));
}

const describe = (file) => {
  const bytes = readFileSync(file);
  const kb = (n) => `${(n / 1024).toFixed(1).padStart(6)} KB`;
  return `${kb(bytes.length)}  (${kb(gzipSync(bytes).length)} gzip)`;
};
console.log("site built:");
for (const name of [
  "index.html",
  "playground/index.html",
  "guide/index.html",
  "interop/index.html",
  "examples/index.html",
  "std/index.html",
  "assets/site.css",
  "assets/landing.js",
  "assets/playground.js",
  "assets/docs.js",
  "assets/interop.js",
  "assets/interop-worker.js",
  "assets/run-worker.js",
  "assets/compiler.js",
]) {
  console.log(`  ${name.padEnd(26)} ${describe(join(DIST, name))}`);
}
