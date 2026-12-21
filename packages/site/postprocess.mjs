#!/usr/bin/env node
/**
 * Finish the site after the React Router build: turn the router's output
 * into the static tree GitHub Pages publishes, and hold it honest.
 *
 *   1. Move `dist/client/*` up to `dist/` (the router build nests the
 *      client output; the server bundle it also emits was only for
 *      prerendering and does not ship).
 *   2. Rewrite asset references to each page's own relative depth. Vite's
 *      `base: "./"` emits `./assets/…`, which is document-relative — right
 *      for the landing page, wrong one directory deep. Every quoted
 *      `"./assets/…"` in a prerendered page becomes `../assets/…` (or
 *      `../../assets/…` under `spec/style/`); the manifest chunk's URLs
 *      become chunk-relative so any module the client imports later
 *      resolves next to the chunk that names it.
 *   3. Bundle `assets/compiler.js` with esbuild — the one entry that stays
 *      outside the router build, loaded on demand by every page.
 *   4. Copy the std units the prepare step listed to `assets/std/`.
 *   5. Write `search-index.json` from the final prerendered HTML — the
 *      index can only contain what the pages actually ship.
 *   6. Check every relative `src`/`href` in every page resolves to a file
 *      the build produced, and write `.nojekyll` (GitHub Pages must serve
 *      every file as is).
 *   7. Report the gzip sizes the site tests budget.
 */

import { build } from "esbuild";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SITE = fileURLToPath(new URL("./", import.meta.url));
const DIST = join(SITE, "dist");
const CLIENT = join(DIST, "client");
const SERVER = join(DIST, "server");
const GENERATED = join(SITE, "app", "data", "generated");

/* The std units, as the prepare step listed them: one generated reference
   page per unit sits between the std index and the api page. The library
   packages ride the same generated manifest's sibling module (the
   fetcher's own table). */
const STD_UNITS = JSON.parse(readFileSync(join(GENERATED, "std-units.json"), "utf8")).units;
const LIB_PKG = new Map(
  JSON.parse(readFileSync(join(GENERATED, "std-lib-modules.ts"), "utf8").match(/= (.*);/s)[1]),
);

/* 1. Flatten the router's client output into dist/. */
if (!existsSync(join(CLIENT, "index.html"))) {
  throw new Error("the React Router build produced no dist/client/index.html");
}
for (const entry of readdirSync(CLIENT)) {
  cpSync(join(CLIENT, entry), join(DIST, entry), { recursive: true });
}
rmSync(CLIENT, { recursive: true, force: true });
rmSync(SERVER, { recursive: true, force: true });
rmSync(join(DIST, "__spa-fallback.html"), { force: true });

/* 2. Per-page-depth asset URLs. */
// The pages process in the site's own order, not readdir's: the search
// index ranks by entry order, and the pages' canonical order is the one
// the nav teaches (landing, playground, the docs hub and its ten pages,
// the /spec alias, std, the std units' generated pages, api, bench,
// changelog).
const PAGE_ORDER = [
  "index.html",
  "playground/index.html",
  "docs/index.html",
  "docs/guide/index.html",
  "docs/migration/index.html",
  "docs/cookbook/index.html",
  "docs/faq/index.html",
  "docs/cheatsheet/index.html",
  "docs/spec/index.html",
  "docs/spec/style/index.html",
  "docs/spec/abi/index.html",
  "docs/interop/index.html",
  "docs/examples/index.html",
  "spec/index.html", // the /docs/spec alias (the plan's URL map); not in the search index
  "std/index.html",
  ...STD_UNITS.map((unit) => `std/${unit}/index.html`),
  "api/index.html",
  "bench/index.html",
  "changelog/index.html",
];
const pages = PAGE_ORDER.map((page) => join(DIST, page)).filter((page) => existsSync(page));
for (const page of pages) {
  const depth = page.slice(DIST.length + 1).split("/").length - 1;
  let html = readFileSync(page, "utf8");
  if (depth > 0) {
    // Only quoted occurrences: script srcs, preload hrefs and the inline
    // import statements the prerender wrote, all carrying the same prefix.
    html = html.replaceAll('"./assets/', `"${"../".repeat(depth)}assets/`);
  }
  writeFileSync(page, html);
}

/* 2b. The redirect layer (the rewrite plan's REDIRECTS convention). One
   static page per moved route: `dist/<from>/index.html` carrying a
   canonical link, a `meta refresh 0`, and a visible moved link — the only
   redirect static hosting can serve. Relative URLs resolve from the old
   route's depth, keeping the relative-path law; the `data-redirect` mark
   tells the reference check these pages carry no assets. The table is the
   one place a future URL move touches (add a row; the plan's
   anchor-mapping column stays empty while section ids are kept stable). */
const REDIRECTS = [
  { from: "guide/", to: "docs/guide/" },
  { from: "spec/style/", to: "docs/spec/style/" },
  { from: "interop/", to: "docs/interop/" },
  { from: "examples/", to: "docs/examples/" },
];
for (const { from, to } of REDIRECTS) {
  if (PAGE_ORDER.includes(`${from}index.html`)) {
    throw new Error(`redirect row ${from} -> ${to}: '${from}' is still a prerendered page`);
  }
  if (!PAGE_ORDER.includes(`${to}index.html`)) {
    throw new Error(`redirect row ${from} -> ${to}: '${to}' is not a built page`);
  }
  const fromDepth = from.split("/").filter((segment) => segment !== "").length;
  const prefix = "../".repeat(fromDepth);
  const href = `${prefix}${to}`;
  const page = join(DIST, from, "index.html");
  mkdirSync(join(DIST, from), { recursive: true });
  writeFileSync(
    page,
    `<!doctype html>
<html lang="en" data-redirect>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>rho — this page has moved</title>
    <link rel="canonical" href="${href}" />
    <meta http-equiv="refresh" content="0; url=${href}" />
    <style>body{font-family:system-ui,sans-serif;margin:4rem auto;max-width:36rem;padding:0 1.5rem;line-height:1.6}code{font-family:ui-monospace,monospace}</style>
  </head>
  <body>
    <p>This page has moved. 本页面已移动到 <a href="${href}" rel="nofollow"><code>${to}</code></a>.</p>
    <p><a href="${href}">${to}</a> should open automatically; if it does not, follow the link.</p>
  </body>
</html>
`,
  );
}
const redirectPages = REDIRECTS.map(({ from }) => join(DIST, from, "index.html"));

/* 2c. aria-live on every run output (the rewrite plan's a11y debt): the
   run results arrive asynchronously, so screen readers need the strip to
   announce them. One pass over every built page — the law holds for the
   markup the fragments author and for anything a future generated page
   renders, wherever authored. */
for (const page of [...pages, ...redirectPages]) {
  let html = readFileSync(page, "utf8");
  html = html.replace(/class="run-output"/g, `class="run-output" aria-live="polite"`);
  writeFileSync(page, html);
}

/* The manifest chunk's own URLs become chunk-relative, then absolute at
   runtime: the client resolves route-module URLs against the chunk that
   imports them (dynamic import resolves against the importing module), but
   react-router also renders modulepreload hints from the same values, and
   an href resolves against the document. A tiny fixer appended to the
   chunk walks the manifest and absolutizes every "./…" value against the
   chunk's own URL — which is wherever the site is deployed, `/rho/`
   included — so both the imports and the hints land on the same files. */
for (const entry of readdirSync(join(DIST, "assets"))) {
  if (!entry.startsWith("manifest-") || !entry.endsWith(".js")) continue;
  const file = join(DIST, "assets", entry);
  const fixed = `${readFileSync(file, "utf8").replaceAll('"./assets/', '"./')}
;(function () {
  var base = new URL(".", import.meta.url).href;
  var fix = function (value) {
    return typeof value === "string" && value.startsWith("./") ? new URL(value, base).href : value;
  };
  var walk = function (node) {
    if (typeof node === "string") return fix(node);
    if (Array.isArray(node)) { for (var i = 0; i < node.length; i++) node[i] = walk(node[i]); return node; }
    if (node && typeof node === "object") {
      for (var key in node) node[key] = walk(node[key]);
    }
    return node;
  };
  walk(window.__reactRouterManifest);
})();`;
  writeFileSync(file, fixed);
}

/* 3. The one stylesheet every page shares, and the compiler bundle —
      outside the router build exactly as before. */
cpSync(join(SITE, "src", "assets", "site.css"), join(DIST, "assets", "site.css"));

await build({
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  legalComments: "none",
  entryPoints: [join(SITE, "src", "assets", "compiler.ts")],
  outfile: join(DIST, "assets", "compiler.js"),
});

/* 4. The library sources the prepare step listed: the std units (every unit
   the builtin package carries) at assets/std/<unit>.rho, and every
   @rho-libs package's modules at assets/std/<pkg>/<module>.rho — one
   assets root, the library root the docs pages' card fetcher resolves
   against (a card's `data-needs` spells `std/<unit>` or
   `<pkg>/<module>`; both fetch under assets/std/). */
if (STD_UNITS.length > 0) {
  const STD = join(SITE, "..", "..", "std");
  // A unit ships as ONE flat asset file carrying its composite — a file
  // module's own text, a directory module's files joined entry first the way
  // the compiler joins them (the fetch law keys assets by the unit name,
  // whatever shape the repo tree holds the module in).
  const compositeOf = (root, name) => {
    const file = join(root, `${name}.rho`);
    if (existsSync(file)) return readFileSync(file, "utf8");
    const entry = join(root, name, "mod.rho");
    if (!existsSync(entry)) return undefined;
    const parts = [readFileSync(entry, "utf8")];
    const walk = (base, prefix) => {
      for (const item of readdirSync(base, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (item.isFile() && item.name.endsWith(".rho") && !item.name.endsWith(".test.rho")) {
          if (item.name === "mod.rho" && prefix === "") continue;
          parts.push(readFileSync(join(base, item.name), "utf8"));
        } else if (item.isDirectory() && existsSync(join(base, item.name, "mod.rho"))) {
          walk(join(base, item.name), `${prefix}${item.name}/`);
        }
      }
    };
    walk(join(root, name), "");
    return parts.join("\n");
  };
  mkdirSync(join(DIST, "assets", "std"), { recursive: true });
  for (const unit of STD_UNITS) {
    const text = compositeOf(STD, unit);
    if (text === undefined) throw new Error(`assets/std: no module answers for '${unit}' under ${STD}`);
    writeFileSync(join(DIST, "assets", "std", `${unit}.rho`), text);
  }
  const LIBS = join(SITE, "..", "..", "packages", "rho-libs");
  for (const [pkg, mods] of LIB_PKG) {
    for (const mod of mods) {
      const text = compositeOf(join(LIBS, pkg), mod);
      if (text === undefined) continue;
      mkdirSync(join(DIST, "assets", "std", pkg), { recursive: true });
      writeFileSync(join(DIST, "assets", "std", pkg, `${mod}.rho`), text);
    }
  }
}

/* 4b. The 404 page: the self-contained bilingual one GitHub Pages serves
   for every address the tree does not have (it computes the site root at
   runtime by probing upward, so it needs no build step — only the copy
   into dist/). */
cpSync(join(SITE, "src", "404.html"), join(DIST, "404.html"));

/* 4c. Referrer safety on the external anchors: every http(s) link ships
   `rel="noopener noreferrer"`, wherever it is authored (the chrome's
   GitHub links, the std page's unit links, the changelog's spec links).
   The pages are already built, so this is one pass over each HTML file —
   idempotent, and it leaves anchors that already carry a rel alone. */
for (const page of [...pages, join(DIST, "404.html")]) {
  let html = readFileSync(page, "utf8");
  html = html.replace(/<a\b([^>]*)>/g, (anchor, attrs) => {
    if (!/href="https?:\/\//.test(attrs) || /\brel="/.test(attrs)) return anchor;
    return `<a${attrs} rel="noopener noreferrer">`;
  });
  writeFileSync(page, html);
}

/* 5. The search index, read back from the final pages. */
{
  const stripTags = (html) =>
    html
      .replace(/<script[\s\S]*?<\/script>/g, " ") // the router's hydration data is not prose
      .replace(/<pre[\s\S]*?<\/pre>/g, " ") // code rides the page, not the snippet
      .replace(/<[^>]+>/g, " ")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&")
      .replace(/\s+/g, " ")
      .trim();
  const PAGE_LABELS = new Map([
    ["", "Home"],
    ["playground", "Playground"],
    ["docs", "Docs"],
    ["docs/guide", "Guide"],
    ["docs/migration", "Migrating"],
    ["docs/cookbook", "Cookbook"],
    ["docs/faq", "FAQ"],
    ["docs/cheatsheet", "Cheat sheet"],
    ["docs/spec", "Spec"],
    ["docs/spec/style", "Style"],
    ["docs/spec/abi", "ABI"],
    ["docs/interop", "Interop"],
    ["docs/examples", "Examples"],
    ["std", "Std"],
    ...STD_UNITS.map((unit) => [`std/${unit}`, "Std"]),
    ["api", "API"],
    ["bench", "Bench"],
    ["changelog", "Changelog"],
  ]);
  // The alias ships for already-published links and carries the canonical
  // pointer; the index lists canonical pages only, so a query never
  // returns the same section twice.
  const SEARCH_SKIPPED = new Set(["spec"]);
  const entries = [];
  for (const page of pages) {
    const html = readFileSync(page, "utf8");
    const route = page
      .slice(DIST.length + 1, -"/index.html".length)
      .replaceAll("\\", "/");
    if (SEARCH_SKIPPED.has(route)) continue;
    const label = PAGE_LABELS.get(route) ?? route;
    const url = `${route}/`;
    const title = stripTags(/<title>([\s\S]*?)<\/title>/.exec(html)[1]).replace(/^rho — /, "");
    const description = /<meta name="description" content="([^"]+)"/.exec(html)?.[1] ?? title;
    entries.push({ t: title, u: url, p: label, x: stripTags(description).slice(0, 240) });
    // One entry per id'd section: the heading is the title, the snippet the
    // section's own prose. A nested section starts a new entry at its own
    // heading, so a parent's body is measured only up to its first child.
    const starts = [...html.matchAll(/<section\b[^>]*\bid="([^"]+)"[^>]*>/g)];
    const mainEnd = html.indexOf("</main>");
    for (const [at, match] of starts.entries()) {
      const start = match.index;
      const end = starts[at + 1]?.index ?? mainEnd;
      const body = html.slice(start, end);
      const heading = /<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/.exec(body);
      if (heading === null) continue;
      const headingText = stripTags(heading[1]);
      const text = stripTags(body.slice(heading.index + heading[0].length));
      entries.push({
        t: headingText,
        u: `${url}#${match[1]}`,
        p: label,
        x: text.slice(0, 240),
      });
    }
    // One entry per example in the gallery (the anchored example headings
    // prepare.mjs wrote): a search for an example's title lands on the
    // example itself, with its first prose line as the snippet.
    const heads = [...html.matchAll(/<h3[^>]*\bid="(ex-[^"]+)"[^>]*data-example-title="([^"]*)"[^>]*>([\s\S]*?)<\/h3>/g)];
    for (const [at, match] of heads.entries()) {
      const end = heads[at + 1]?.index ?? mainEnd;
      entries.push({
        t: stripTags(match[3]),
        u: `${url}#${match[1]}`,
        p: label,
        x: stripTags(html.slice(match.index + match[0].length, end))
          .replace(/^[^a-z]+/i, " ")
          .slice(0, 240),
      });
    }
    // One entry per documented item on a std unit's reference page (the
    // anchored articles prepare.mjs generates per pub fn, type and impl
    // block): a search for `parseF64` lands on parseF64 itself. The entry
    // carries the item's name (the title), its signature and its doc run's
    // summary (the snippet — the signature first, so a query naming a
    // parameter or return type matches too; the client ranks exact title
    // matches first). The item snippets cap at 200 characters (the other
    // entries at 240): the signature costs ~40 per entry across ~690
    // entries, and the tighter cap pays for it — the whole index measures
    // under its pre-signature size, inside the untouched budget pin.
    if (route.startsWith("std/") && route !== "std") {
      for (const match of html.matchAll(
        /<article class="api-item" id="((?:fn|type|impl|submod)-[^"]+)">([\s\S]*?)<\/article>/g,
      )) {
        const [, id, body] = match;
        const sign = /<pre class="api-sign"><code>([\s\S]*?)<\/code><\/pre>/.exec(body)?.[1] ?? id;
        const doc = [...body.matchAll(/<p class="api-doc">([\s\S]*?)<\/p>/g)]
          .map((m) => m[1])
          .join(" ");
        const title = id.startsWith("impl-")
          ? stripTags(sign) // an impl block's heading: `impl Eq for Bitset`
          : id.slice(id.indexOf("-") + 1);
        const signText = stripTags(sign).replace(/ ,/g, ",").replace(/ \)/g, ")");
        const docText = stripTags(doc);
        entries.push({
          t: title,
          u: `${url}#${id}`,
          p: label,
          x:
            docText !== ""
              ? `${signText} — ${docText}`.slice(0, 200)
              : signText.slice(0, 200),
        });
      }
    }
  }
  writeFileSync(join(DIST, "search-index.json"), `${JSON.stringify(entries)}\n`);
}

/* 6. Every relative src/href must resolve; no absolute paths anywhere.
   The redirect pages join the walk: they carry no assets (the
   `data-redirect` mark the emitter sets), but their canonical, refresh
   and visible links must resolve like everyone else's. The same walk
   holds the section anchors honest: a same-page href="#…" must name an id
   the page ships (the plan's #anchors stability check — a section id that
   dies while links or the search index still name it fails the build). */
for (const page of [...pages, ...redirectPages]) {
  const html = readFileSync(page, "utf8");
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
  for (const [, url] of html.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
    if (/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(url)) continue;
    if (url.startsWith("/")) {
      throw new Error(`${page}: '${url}' must be relative so the site works under any path`);
    }
    if (!existsSync(join(dirname(page), url.split(/[?#]/)[0]))) {
      throw new Error(`${page} refers to '${url}', which the build did not produce`);
    }
  }
  if (!html.includes("data-redirect")) {
    for (const [, anchor] of html.matchAll(/\bhref="#([^"]+)"/g)) {
      if (!ids.has(anchor)) {
        throw new Error(`${page} links '#${anchor}', which the page does not render`);
      }
    }
  }
}
writeFileSync(join(DIST, ".nojekyll"), "");

/* 7. The size report the budgets in test/site.test.mjs track. */
const describe = (file) => {
  const bytes = readFileSync(file);
  const kb = (n) => `${(n / 1024).toFixed(1).padStart(6)} KB`;
  return `${kb(bytes.length)}  (${kb(gzipSync(bytes).length)} gzip)`;
};
console.log("site built:");
console.log(
  `  ${"pages".padEnd(26)} ${pages.length} prerendered + ${redirectPages.length} redirect pages + search-index.json`,
);
for (const name of readdirSync(join(DIST, "assets")).sort()) {
  if (name.endsWith(".js") || name.endsWith(".css")) {
    console.log(`  assets/${name.padEnd(19)} ${describe(join(DIST, "assets", name))}`);
  }
}
const searchIndex = readFileSync(join(DIST, "search-index.json"));
console.log(
  `  ${"search-index.json".padEnd(26)} ${(searchIndex.length / 1024).toFixed(1).padStart(6)} KB  (${(gzipSync(searchIndex).length / 1024).toFixed(1)} KB gzip)`,
);
