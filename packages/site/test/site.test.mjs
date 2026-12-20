import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as compiler from "@play-rho/compiler";
import { listExamples } from "../../../tools/examples.mjs";
// The lab's kernel registry: the live bench's sizes come from it, so the
// tests hold the generated data to the same source prepare.mjs reads.
import { KERNELS as LAB_KERNELS, applySmallSizes } from "../../../lab/common.mjs";
import { findBrowser, launchBrowser } from "./browser.mjs";
import { startStaticServer } from "../serve.mjs";
// The copy layers, imported straight from their TypeScript sources (Node
// strips the types): each page's bundle registers the shared layer plus its
// own, and the tests check exactly that union.
import { SHARED_COPY } from "../src/assets/i18n.ts";
import { LABELS } from "../app/chrome/labels.ts";
import { STD_UNITS } from "../src/assets/std-units.ts";
import { LANDING_COPY } from "../src/assets/landing-copy.ts";
import { BENCH_COPY } from "../src/assets/bench-copy.ts";
import { PG_COPY } from "../src/assets/pg-copy.ts";
import { INTEROP_COPY } from "../src/assets/interop-copy.ts";
import { GUIDE_COPY } from "../src/assets/guide-copy.ts";
import { MIGRATION_COPY } from "../src/assets/migration-copy.ts";
import { COOKBOOK_COPY } from "../src/assets/cookbook-copy.ts";
import { FAQ_COPY } from "../src/assets/faq-copy.ts";
import { CHEATSHEET_COPY } from "../src/assets/cheatsheet-copy.ts";
import { EXAMPLES_COPY } from "../src/assets/examples-copy.ts";
import { STD_COPY } from "../src/assets/std-copy.ts";
import { STD_UNIT_COPY } from "../src/assets/std-unit-copy.ts";
import { SPEC_COPY } from "../src/assets/spec-copy.ts";
import { STYLE_COPY } from "../src/assets/style-copy.ts";
import { CHANGELOG_COPY } from "../src/assets/changelog-copy.ts";
import { API_COPY } from "../src/assets/api-copy.ts";
// The unit pages' per-unit layer is generated (prepare.mjs writes it next
// to the pages' bodies); the tests read it like any hand-written layer.
import { STD_UNIT_PAGES_COPY } from "../app/data/generated/std-unit-copy.ts";
// The playground's embedded std sources: the bytes a ?std= link's arrival
// resolves std imports through (std-embed.ts serves this module lazily).
import { STD_SOURCES } from "../app/data/generated/std-sources.ts";
import { EXAMPLE_TITLES } from "../src/assets/example-titles-data.ts";
// The /bench record's build-time validators: the same functions the build
// runs over the committed lab/results/baseline.json, fired here against
// constructed records so every refusal arm is exercised, not just the
// committed file's happy path.
import { assertBenchCopyAgreement, benchCopyLookup, validateBenchBaseline } from "../bench-validate.mjs";

const SITE = fileURLToPath(new URL("../", import.meta.url));
const DIST = join(SITE, "dist");
const EXAMPLES = join(SITE, "..", "..", "examples");

const playgroundExamples = listExamples(EXAMPLES);
const examples = new Map(
  [...playgroundExamples, ...listExamples(join(SITE, "..", "..", "lab", "kernels", "bench"))].map((example) => [
    example.file,
    example,
  ]),
);

/** Escape one literal for interpolation into a RegExp. */
const escapedForRegex = (text) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The embedded std sources (app/data/generated/std-sources.ts): the bytes
// std-embed.ts serves and the Node-side sweeps (the deep-link compile sweep,
// the reference runs the landing and playground tests compare the browser
// against) resolve std imports through.
const STD_LAYER = new Map();
for (const [stem, source] of Object.entries(STD_SOURCES)) {
  for (const key of [`std/${stem}.rho`, `../std/${stem}.rho`, `${stem}.rho`]) {
    if (!STD_LAYER.has(key)) STD_LAYER.set(key, source);
  }
}
const DEPENDENCY_UNITS = new Map([
  ["std", Object.keys(STD_SOURCES).filter((stem) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(stem))],
]);

/** Every built page and the copy layers its route renders with. */
const PAGES = [
  { path: "index.html", layers: [SHARED_COPY, LANDING_COPY] },
  { path: "playground/index.html", layers: [SHARED_COPY, PG_COPY] },
  { path: "docs/guide/index.html", layers: [SHARED_COPY, GUIDE_COPY] },
  { path: "docs/migration/index.html", layers: [SHARED_COPY, MIGRATION_COPY] },
  { path: "docs/cookbook/index.html", layers: [SHARED_COPY, COOKBOOK_COPY] },
  { path: "docs/faq/index.html", layers: [SHARED_COPY, FAQ_COPY] },
  { path: "docs/cheatsheet/index.html", layers: [SHARED_COPY, CHEATSHEET_COPY] },
  { path: "docs/spec/index.html", layers: [SHARED_COPY, SPEC_COPY] },
  { path: "docs/spec/style/index.html", layers: [SHARED_COPY, STYLE_COPY] },
  { path: "docs/interop/index.html", layers: [SHARED_COPY, INTEROP_COPY] },
  { path: "docs/examples/index.html", layers: [SHARED_COPY, EXAMPLES_COPY] },
  { path: "std/index.html", layers: [SHARED_COPY, STD_COPY] },
  // The std units' generated reference pages: one per unit, each carrying
  // the shared chrome, the units' shared frame copy and the generated
  // per-unit layer (title, meta, tagline).
  ...STD_UNITS.map((unit) => ({
    path: `std/${unit}/index.html`,
    layers: [SHARED_COPY, STD_UNIT_COPY, STD_UNIT_PAGES_COPY],
  })),
  { path: "api/index.html", layers: [SHARED_COPY, API_COPY] },
  { path: "bench/index.html", layers: [SHARED_COPY, BENCH_COPY] },
  { path: "changelog/index.html", layers: [SHARED_COPY, CHANGELOG_COPY] },
];
const pagePaths = PAGES.map((page) => page.path);

/** The text of a highlighted code block, with its tags and entities removed. */
function plainCode(html) {
  return html
    .replace(/<\/?span[^>]*>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

/**
 * The newest release section's first bullet of a CHANGELOG markdown file,
 * marker characters stripped and regex-escaped, as a prefix pattern. The
 * changelog bullets track the EN/zh order positionally, so the page's
 * leading entry changes with every changelog edit: the tests pin the
 * CURRENT lead through this derivation instead of a hand-copied sentinel
 * (which went stale on master when the stdpdf lead displaced the
 * docs-verb one). The renderer folds the markdown subset into elements
 * (`x` -> <code>, **x** -> <strong>), so the marker characters are
 * stripped here before the textContent prefix match.
 */
function changelogLeadHead(file) {
  const lines = readFileSync(join(SITE, "..", "..", file), "utf8").split("\n");
  const newestAt = lines.findIndex((line) => line.startsWith("## "));
  const leadLine = lines.slice(newestAt).find((line) => line.startsWith("- "));
  assert.ok(leadLine !== undefined, `${file}'s newest section carries no bullet`);
  const lead = leadLine
    .slice(2)
    .replaceAll("`", "")
    .replaceAll("**", "")
    .trim();
  const head = lead.slice(0, 16);
  assert.ok(head.length > 0, `${file}'s lead bullet has no plain lead text`);
  return head.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

describe("built website", () => {
  it("has every page and only references that resolve, all of them relative", () => {
    assert.ok(existsSync(join(DIST, ".nojekyll")), "GitHub Pages must not run Jekyll over the site");
    for (const page of pagePaths) {
      const html = readFileSync(join(DIST, page), "utf8");
      const references = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
      assert.ok(references.length > 0, `${page} references nothing`);
      for (const url of references) {
        if (url.startsWith("data:") || url.startsWith("#") || /^https?:\/\//i.test(url)) continue;
        assert.ok(
          !url.startsWith("/") && !/^[a-z][a-z0-9+.-]*:/i.test(url),
          `${page}: '${url}' must be relative so the site works under any path`,
        );
        assert.ok(existsSync(join(DIST, page, "..", url.split(/[?#]/)[0])), `${page}: '${url}' is missing`);
      }
    }
  });

  it("shows the example programs verbatim, and only programs that exist", () => {
    const html = readFileSync(join(DIST, "index.html"), "utf8");
    const cards = [...html.matchAll(/data-example="([^"]+)"[^>]*>[\s\S]*?<pre class="code"><code>([\s\S]*?)<\/code><\/pre>/g)];
    assert.equal(cards.length, 5, "the hero card and the four tour stops");
    for (const [, file, code] of cards) {
      assert.ok(examples.has(file), `the page shows '${file}', which is not in examples/`);
      assert.equal(plainCode(code), examples.get(file).program);
    }
    for (const [, file] of html.matchAll(/\bdata-benchmark="([^"]+)"/g)) {
      assert.ok(examples.has(file), `the benchmark table lists '${file}', which is not in lab/kernels/bench/`);
    }
  });

  it("every unit's page carries the module doc intro, the doc sections and the doc code blocks", () => {
    // The docverb convention: a unit's top-of-file `///` run is the module's
    // description, `# Named` lines inside any run are sections, and a fenced
    // rho block is a code example. Every shipped unit follows the
    // convention, so the law now runs over all of them: the intro section
    // ahead of Functions, sub-headings for the sections, and the
    // highlighted code figures with their copy buttons.
    const units = readdirSync(join(SITE, "..", "..", "std"))
      .filter((f) => f.endsWith(".rho"))
      .sort()
      .map((f) => f.replace(/\.rho$/, ""));
    for (const unit of units) {
      const html = readFileSync(join(DIST, "std", unit, "index.html"), "utf8");
      assert.ok(html.includes('id="module"'), `std/${unit}'s page has no module intro section`);
      assert.ok(
        html.includes('data-i18n="std-unit.module"'),
        `std/${unit}'s intro section lacks its bilingual chrome label`,
      );
      assert.ok(html.includes('class="api-doc-sec"'), `std/${unit}'s page renders no doc section headings`);
      assert.ok(html.includes("figure class=\"api-doc-code\""), `std/${unit}'s page renders no doc code blocks`);
      assert.ok(html.includes("api-doc-copy"), `std/${unit}'s doc code blocks have no copy affordance`);
    }
    // The intro is the unit's module doc: math's first line is its tagline.
    const math = readFileSync(join(DIST, "std", "math", "index.html"), "utf8");
    assert.ok(
      math.includes("floating-point functions, written in rho with NO wasm intrinsics"),
      "std/math's intro does not carry the module doc's first line",
    );
    // A fmt example block shows the example code plus the doc prose naming
    // what it prints (the run itself is pinned in code by tests/std-docs;
    // the fence carries no machine-parsed expectation comment).
    const fmt = readFileSync(join(DIST, "std", "fmt", "index.html"), "utf8");
    assert.ok(
      fmt.includes("Prints <code>-00007</code>, <code>FF</code>, then <code>-ff</code>."),
      "std/fmt's example block lost its prose output line",
    );
    // No doc code block on the page opens with a machine-parsed header
    // comment: what a fence computes is pinned in code (tests/std-docs),
    // never as an expectation the page would echo.
    const plainLine = (htmlLine) => htmlLine.replace(/<[^>]+>/g, "");
    for (const [, fig] of fmt.matchAll(/<figure class="api-doc-code"[^>]*>([\s\S]*?)<\/figure>/g)) {
      const first = fig.split("\n").map(plainLine).find((line) => line.trim() !== "");
      assert.ok(
        first === undefined || !/^\s*\/\/\s*[A-Za-z][\w-]*:\s/.test(first),
        "std/fmt's page renders a doc code block that opens with a machine-parsed header comment",
      );
    }
    // The api reference page renders the doc sections inside its table
    // cells — as styled spans, never heading tags (the outline stays the
    // table's).
    const api = readFileSync(join(DIST, "api/index.html"), "utf8");
    assert.ok(api.includes('class="api-doc-sec"'), "the api page renders no doc sections");
    assert.ok(!/<h[1-6] class="api-doc-sec"/.test(api), "the api page's table cells must not emit heading tags");

    // Doc cross-references: a code span naming a real unit.item renders
    // as an anchor to that item's page anchor (resolved at build time over
    // the same table tools/doc-links.test.mjs holds honest); a span that
    // is not a reference shape — `Json.Int`, an enum-constructor mention
    // — stays a plain code span.
    const omap = readFileSync(join(DIST, "std", "omap", "index.html"), "utf8");
    assert.ok(
      omap.includes('<a class="api-doc-link" href="../sort/#fn-lowerBound"><code>sort.lowerBound</code></a>'),
      "std/omap's module doc does not link sort.lowerBound",
    );
    assert.ok(
      omap.includes('href="#fn-omapPairs"'),
      "std/omap's bare same-item mentions do not link the page's own anchors",
    );
    const json = readFileSync(join(DIST, "std", "json", "index.html"), "utf8");
    assert.ok(
      json.includes("<code>Json.Int</code>") && !json.includes("<code>Json.Int</code></a>"),
      "`Json.Int` must render as a plain code span, not a link",
    );
    const csv = readFileSync(join(DIST, "std", "csv", "index.html"), "utf8");
    assert.ok(
      csv.includes('<a class="api-doc-link" href="../bytesio/#fn-bomSkip"><code>bytesio.bomSkip</code></a>'),
      "std/csv's module doc does not link bytesio.bomSkip",
    );
    assert.ok(
      api.includes('href="../std/wav/#fn-write"'),
      "the api page's doc cells do not resolve cross-references to the unit pages",
    );

    // The per-item field sections: a `# Params` / `# Returns` / `# Errors` /
    // `# Panics` body that parses as a field list renders as a definition
    // list on the item entry (the doc-examples law pins the examples; this
    // pins the contract rows).
    for (const [unit, fields] of [
      ["omap", 1],
      ["bitset", 1],
      ["csv", 1],
      ["ini", 1],
    ]) {
      const html = readFileSync(join(DIST, "std", unit, "index.html"), "utf8");
      assert.ok(html.includes('<dl class="api-fields">'), `std/${unit}'s item entries render no field lists`);
      const count = html.split('<dl class="api-fields">').length - 1;
      assert.ok(count >= fields, `std/${unit}'s field lists dropped to ${count}`);
    }
    assert.ok(
      omap.includes('<dt><code>sample</code></dt>'),
      "omapNew's Params entry lost its named field row",
    );
  });

  it("every runnable code card links the playground, and every link round-trips its card's source", () => {
    // The SITECODE law: a rho code card's bar carries a build-time
    // "Run in playground" link whose `?code=` query decodes back to exactly
    // the source the card shows — no second copy of any program, the link
    // IS the card. Multi-file cards (the guide's project card, the interop
    // vite-project trio) carry the other panes in `file=` params, so the
    // playground opens the whole project. The href is computed at build
    // time and ships in the prerendered HTML; the relative-URL law over
    // every href is the first test in this file.
    const pageRef = (path) => ({ path, html: readFileSync(join(DIST, path), "utf8") });
    const pagesWithCards = [
      "index.html",
      "docs/guide/index.html",
      "docs/migration/index.html",
      "docs/cookbook/index.html",
      "docs/faq/index.html",
      "docs/spec/index.html",
      "std/index.html",
      "docs/examples/index.html",
      "docs/interop/index.html",
    ].map(pageRef);

    // The text of one pane's markup, the way the build read it when it
    // computed the href (spans stripped, the decoration's entities decoded).
    const paneText = (paneHtml) =>
      decodeEntities(paneHtml.replace(/<\/?span[^>]*>/g, ""));
    const decodeEntities = (text) =>
      text
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&#39;", "'")
        .replaceAll("&amp;", "&");

    /** A card figure's panes, as `{ name, code }` (name undefined on a
        single-file card), in document order. */
    const panesOf = (figure) =>
      [...figure.matchAll(/<pre class="code"(?: data-file="([^"]*)")?><code>([\s\S]*?)<\/code><\/pre>/g)].map(
        (match) => ({ name: match[1], text: paneText(match[2]) }),
      );

    // Per-page link counts, so a page losing its affordances fails loudly.
    // guide's 43 = its 42 single-file cards + the project card; interop's 3
    // are the vite-project trio (the figures have no Run button — the link
    // is their run affordance); the extern-carrying src/app.rho card and
    // every non-rho figure (TypeScript, glue, terminal demos) carry none.
    const counts = {
      "index.html": 5,
      // One linked card per guide stop's example card: every example card
      // links the playground, inline cards and project cards alike. Raise
      // when the guide teaches a new card.
      "docs/guide/index.html": 43,
      // One linked card per ported rho card: the three origins' ports plus
      // the after-the-port suite card. The source-language cards
      // (TypeScript, Rust, AssemblyScript) carry no Run button and no link.
      // Raise when the migration guides port another program.
      "docs/migration/index.html": 4,
      // One linked card per recipe card: eight inline programs, two example
      // files. Raise when the cookbook teaches a new recipe.
      "docs/cookbook/index.html": 10,
      // One linked card per trap. Raise when the FAQ answers a new trap.
      "docs/faq/index.html": 8,
      // The spec page's formatter card (rho fmt — before and after) links
      // too: its `data-open-after` marker opens the AFTER program, the
      // deterministic form the tool produces; the card shows both halves,
      // the link carries the runnable one.
      "docs/spec/index.html": 6,
      "std/index.html": 4,
      // One linked card per gallery example. Every plain rho program links
      // (including examples that carry their own extern declarations); the
      // errgo project showcase (examples/projects/errgo) is a directory
      // showcase and carries no card. The count is cards, not the highest
      // example number. Raise when an example joins the gallery.
      "docs/examples/index.html": 84,
      "docs/interop/index.html": 3,
    };

    for (const { path, html } of pagesWithCards) {
      const figures = [...html.matchAll(/<figure class="code-card[^"]*"[\s\S]*?<\/figure>/g)].map((m) => m[0]);
      const linked = figures.filter((figure) => figure.includes("btn-card-pg"));
      assert.equal(linked.length, counts[path], `${path}: the playground-linked card count drifted`);

      for (const figure of linked) {
        const href = /class="btn btn-small btn-card-pg" href="([^"]+)"/.exec(figure)?.[1];
        assert.ok(href !== undefined, `${path}: a linked card carries no href`);
        // The base is the page's relative depth to /playground/, and the
        // query opens with the root file's code param.
        const base = path === "index.html" ? "playground/?code=" : path.startsWith("docs/") ? "../../playground/?code=" : "../playground/?code=";
        assert.ok(href.startsWith(base), `${path}: '${href.slice(0, 60)}…' does not open the playground relatively`);
        const query = new URLSearchParams(href.slice(href.indexOf("?")));
        const code = query.get("code");
        assert.ok(code !== null && code !== "", `${path}: a link without a code param`);

        const panes = panesOf(figure);
        const root = panes.find((pane) => pane.name === "main.rho") ?? panes[0];
        // A `data-open-after` card (the spec page's formatter card) shows a
        // tool's before and after in one block; the link opens the program
        // that follows the marker line — the same slice rule the build
        // applied when it computed the href.
        const afterMarker = /data-open-after="([^"]*)"/.exec(figure)?.[1];
        const shownSource = afterMarker === undefined
          ? root.text
          : (() => {
              const lines = root.text.split("\n");
              const marker = decodeEntities(afterMarker);
              const at = lines.findIndex((line) => line.startsWith(marker));
              assert.ok(at !== -1, `${path}: a data-open-after marker matches no shown line`);
              return lines.slice(at + 1).join("\n").replace(/^\n+/, "");
            })();
        // A multi-file card's other panes ride the file params, in order.
        // The one exception is the interop trio below: single-file figures
        // whose every link opens the whole three-file project (root =
        // app.rho regardless of which of the three cards the visitor
        // clicked), so each card carries two file params over its one pane
        // and the code param names app.rho, not the card's own file.
        const files = query.getAll("file");
        const others = panes.filter((pane) => pane !== root);
        const isTrio = others.length === 0 && files.length > 0;
        if (!isTrio) {
          assert.equal(code, shownSource, `${path}: a link's ?code= is not the card's own source`);
          assert.equal(files.length, others.length, `${path}: a multi-file link lost a pane`);
          for (const [index, entry] of files.entries()) {
            const separator = entry.indexOf("=");
            const name = entry.slice(0, separator);
            const source = entry.slice(separator + 1);
            assert.equal(name, others[index].name, `${path}: a file param's name drifted`);
            assert.equal(source, others[index].text, `${path}: a file param's source is not the pane's own`);
          }
        } else {
          assert.ok(
            /<span class="name">src\//.test(figure),
            `${path}: a single-file card carries file params outside the vite trio`,
          );
        }
      }
    }

    // The one honest exclusion, pinned from both sides: the interop page's
    // extern-carrying rho card shows a Run-shaped demo but takes NO
    // playground link — the site's run worker binds no `env` externs, so
    // the playground could not run that program.
    const interop = pagesWithCards.find((page) => page.path === "docs/interop/index.html");
    const externCard = interop.html.match(/<figure class="code-card" data-inline data-externs[\s\S]*?<\/figure>/)?.[0];
    assert.ok(externCard !== undefined, "the interop page lost its extern-carrying card");
    assert.ok(!externCard.includes("btn-card-pg"), "the extern card must not link the playground");
    assert.ok(!externCard.includes("btn-run"), "the extern card carries no Run button either");

    // The vite-project trio: every card's link opens the WHOLE three-file
    // project — the same sources the vite probe compiled at build time —
    // so any of the three figures gives a visitor the runnable build.
    const demo = (file) => readFileSync(join(SITE, "test", "fixtures", "interop-demo", file), "utf8");
    const trioLinks = [...interop.html.matchAll(/btn-card-pg" href="([^"]+)"/g)].map((m) => m[1]);
    const trioQuery = new URLSearchParams(trioLinks[0].split("?")[1]);
    assert.equal(decodeURIComponent(trioQuery.get("code")), demo("app.rho"), "the trio's root file is app.rho");
    const trioFiles = trioQuery.getAll("file");
    assert.equal(trioFiles.length, 2, "the trio's link carries both helper files");
    assert.equal(
      trioFiles.map((entry) => entry.slice(0, entry.indexOf("="))).join(" "),
      "geometry.rho util.rho",
    );
    assert.equal(
      trioFiles.map((entry) => decodeURIComponent(entry.slice(entry.indexOf("=") + 1))).join("\n\x00\n"),
      [demo("geometry.rho"), demo("util.rho")].join("\n\x00\n"),
      "the trio's helper sources are the interop-demo files",
    );
    for (const href of trioLinks) assert.equal(href, trioLinks[0], "all three trio cards link the same project");

    // Bilingual parity reaches the affordances: the spec page's zh region
    // (its lazily imported chunk) carries the same links with the zh label
    // shipped, the way the fragment's Run buttons do. (The canonical chunk
    // only: the /spec alias ships its own rewritten zh chunk alongside, so
    // the prefix match must name it out.)
    const assets = join(DIST, "assets");
    const zhChunkFile = readdirSync(assets)
      .filter((name) => name.startsWith("spec-zh") && name.endsWith(".js") && !name.includes("alias"))
      .at(0);
    assert.ok(zhChunkFile !== undefined, "no spec-zh chunk");
    const specZh = readFileSync(join(assets, zhChunkFile), "utf8");
    const zhLinks = [...specZh.matchAll(/btn-card-pg" href="([^"]+)"/g)].map((m) => m[1]);
    const specHtml = pagesWithCards.find((page) => page.path === "docs/spec/index.html").html;
    const enLinks = [...specHtml.matchAll(/btn-card-pg" href="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(zhLinks.length, counts["docs/spec/index.html"], "the zh region lost a card link");
    assert.ok(specZh.includes(">在演练场运行</a>"), "the zh region's links do not ship the zh label");
    assert.deepEqual(zhLinks, enLinks, "the zh region's link hrefs drifted from the English page's");
  });

  it("every rho snippet surface on every page links the playground — the fences, the source panels, the bench kernels", () => {
    // The SITECODE contract, site-wide: a figure of rho code is either
    // linked (it carries `btn-card-pg`) or marked static (`data-static`
    // names the reason — a TypeScript declaration, a tool's output, a
    // diagram, a manifest, a host-language program; plus the one
    // extern-bound rho card the interop test pins below). The generated
    // surfaces join the same contract: the doc-comment fences
    // (figure.api-doc-code, full programs that open via `?code=`), the std
    // units' source panels (a `?std=<unit>` link — the playground embeds
    // every unit's source, so the anchor stays ~20 bytes instead of
    // doubling each unit chunk) and the bench page's kernel cards (the
    // exact sources the tables time).
    const decodeEntities = (text) =>
      text
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&#39;", "'")
        .replaceAll("&amp;", "&");
    const paneText = (paneHtml) => decodeEntities(paneHtml.replace(/<\/?span[^>]*>/g, ""));
    // The payload a figure's link carries: the root pane's own text — the
    // pane named main.rho on a multi-pane card, the first pane otherwise
    // (the same read the build applied when it computed the href).
    const shownOf = (figure) => {
      const panes = [...figure.matchAll(/<pre class="code"(?: data-file="([^"]*)")?><code>([\s\S]*?)<\/code><\/pre>/g)].map(
        (m) => ({ name: m[1], text: paneText(m[2]) }),
      );
      const root = panes.find((pane) => pane.name === "main.rho") ?? panes[0];
      return root?.text ?? "";
    };

    // Walk every built page.
    const pages = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (entry.name === "index.html") pages.push(p);
      }
    };
    walk(DIST);

    for (const file of pages) {
      const html = readFileSync(file, "utf8");
      const rel = file.slice(DIST.length + 1);
      const figures = [
        ...html.matchAll(/<figure class="(code-card|api-doc-code)[^"]*"[^>]*>[\s\S]*?<\/figure>/g),
      ].map((m) => m[0]);
      for (const figure of figures) {
        const linked = figure.includes("btn-card-pg");
        const static_ = figure.includes("data-static");
        assert.ok(
          linked || static_,
          `${rel}: a rho figure carries neither a playground link nor a data-static reason:\n${figure.slice(0, 200)}`,
        );
        if (!linked) continue;
        const href = /class="btn btn-small btn-card-pg" href="([^"]+)"/.exec(figure)?.[1];
        assert.ok(href !== undefined, `${rel}: an anchor without an href`);
        assert.ok(!href.startsWith("/") && !href.startsWith("http"), `${rel}: '${href.slice(0, 50)}…' is not relative`);
        const query = new URLSearchParams(href.slice(href.indexOf("?")));
        const code = query.get("code");
        assert.ok(code !== null && code !== "", `${rel}: a link without a code param`);
        // The interop trio's cards each link the WHOLE three-file project
        // (the payload is app.rho regardless of which card was clicked, the
        // other panes riding the file params) — the dedicated SITECODE test
        // above pins that shape; here the single-file law holds everywhere
        // else.
        const isProjectLink = query.getAll("file").length > 0;
        if (!isProjectLink) {
          // A `data-open-after` figure opens the program that follows the
          // marker line (the spec page's formatter card: before and after in
          // one block, the after half is the program).
          const afterMarker = /data-open-after="([^"]*)"/.exec(figure)?.[1];
          const expected = afterMarker === undefined
            ? shownOf(figure)
            : (() => {
                const lines = shownOf(figure).split("\n");
                const at = lines.findIndex((line) => line.startsWith(decodeEntities(afterMarker)));
                assert.ok(at !== -1, `${rel}: a data-open-after marker matches no shown line`);
                return lines.slice(at + 1).join("\n").replace(/^\n+/, "");
              })();
          assert.equal(code, expected, `${rel}: a link's ?code= is not the figure's own source`);
        }
      }

      // The std unit pages: the source panel's bar links the unit by name.
      const unitMatch = /^std\/([a-z0-9]+)\/index\.html$/.exec(rel);
      if (unitMatch !== null) {
        const bar = /std-src-bar">\s*<a[^>]*href="([^"]+)"/.exec(html);
        assert.ok(bar !== undefined, `${rel}: the source panel lost its playground bar`);
        assert.equal(bar[1], `../../playground/?std=${unitMatch[1]}`, `${rel}: the source bar's ?std= href drifted`);
      }
    }

    // The api page's doc fences round-trip with the depth-1 base (the loop
    // above checked payloads; here the base and the count). The pin tracks
    // the generated api page's doc-fence count — one figure per documented
    // example fence in the std reference (each fenced by
    // tools/doc-examples.test.mjs); 168 measured on the current reference.
    // The count first went DOWN from 131 — the lint landing (rho lint as a
    // first-class command) moved 43 units' examples into their header runs,
    // whose module-intro fences render on the unit pages, not the api
    // page's per-item tables (115 at 50 units) — then back UP past the
    // original: the decimal and linalg landings carried 34 per-item doc
    // fences (149 at 52 units), canvas plus fill40b's log, lru and xml
    // joined with eight more (157 at 56 units), and the image-kernels and
    // webaudio landings carried eleven more (image 10 per-item fences
    // 3 -> 13, webaudio 1; the two units' module-intro fences render on
    // the unit pages). Raise or lower the pin when std doc examples move.
    const api = readFileSync(join(DIST, "api/index.html"), "utf8");
    const apiFigures = [...api.matchAll(/<figure class="api-doc-code"[\s\S]*?<\/figure>/g)].map((m) => m[0]);
    assert.equal(apiFigures.length, 168, "the api page's doc-fence count drifted");
    for (const figure of apiFigures) {
      const href = /btn-card-pg" href="([^"]+)"/.exec(figure)?.[1];
      assert.ok(href?.startsWith("../playground/?code="), `api: '${href?.slice(0, 50)}…' does not open the playground`);
    }

    // The bench page's kernel cards: the card SET is bench.json's kernel
    // set (one scalar card per kernel, plus the SIMD card for the kernels
    // that carry a variant), and each link's payload is the lab's own
    // kernel file, byte for byte — the same source the tables time and the
    // live section compiles.
    const benchLive = JSON.parse(
      readFileSync(join(SITE, "app", "data", "generated", "bench.json"), "utf8"),
    ).live;
    const expectedCards = benchLive.kernels.flatMap((kernel) =>
      kernel.simd ? [`${kernel.name}.rho`, `${kernel.name}-simd.rho`] : [`${kernel.name}.rho`],
    );
    const bench = readFileSync(join(DIST, "bench/index.html"), "utf8");
    const kernelCards = [...bench.matchAll(/<figure class="code-card">[\s\S]*?<\/figure>/g)].map((m) => m[0]);
    assert.deepEqual(
      kernelCards.map((figure) => /class="name">lab\/kernels\/([^<]+)<\/span>/.exec(figure)?.[1]),
      expectedCards,
      "the bench page's kernel-source cards drifted from bench.json's kernel set",
    );
    for (const figure of kernelCards) {
      const name = /class="name">lab\/kernels\/([^<]+)<\/span>/.exec(figure)?.[1];
      assert.ok(name !== undefined, "a kernel card lost its lab-file caption");
      const href = /btn-card-pg" href="([^"]+)"/.exec(figure)?.[1];
      assert.ok(href?.startsWith("../playground/?code="), `bench: '${href?.slice(0, 50)}…' does not open the playground`);
      const query = new URLSearchParams(href.split("?")[1]);
      assert.equal(
        query.get("code"),
        readFileSync(join(SITE, "..", "..", "lab", "kernels", name), "utf8"),
        `bench: the ${name} card's link is not the lab's own source`,
      );
    }

    // The unit pages' doc fences (fmt, json, math carry doc examples today)
    // round-trip with the depth-2 base — the same law the api page's run on.
    for (const unit of ["fmt", "json", "math"]) {
      const html = readFileSync(join(DIST, `std/${unit}/index.html`), "utf8");
      const fences = [...html.matchAll(/<figure class="api-doc-code"[\s\S]*?<\/figure>/g)].map((m) => m[0]);
      assert.ok(fences.length > 0, `std/${unit}: its doc fences disappeared`);
      for (const figure of fences) {
        const href = /btn-card-pg" href="([^"]+)"/.exec(figure)?.[1];
        assert.ok(
          href?.startsWith("../../playground/?code="),
          `std/${unit}: '${href?.slice(0, 50)}…' does not open the playground from a unit page's depth`,
        );
      }
    }
  });

  it("every playground deep link compiles: the program a visitor's click lands on", () => {
    // The compile law over the round-trip laws above: SITECODE pins that a
    // link carries its card's own source; this sweep pins that the carried
    // source COMPILES, through the very call the playground's run makes on
    // arrival — `compileProject` over the files the query spells (root on
    // `code`, each further pane on `file=`), std imports resolving through
    // the embedded units' layer, exactly src/assets/playground.ts's
    // `?code=`/`?std=` branches and the ?std= arrival root it synthesizes.
    // The round-trip checks alone cannot see a program the compiler
    // refuses: the doc harness compiles a unit's doc fences with the
    // unit's own import prepended, so a fence that relies on that
    // implicit import round-trips byte-perfect and still lands its
    // visitor on a compiler error (the std/pdf fence this sweep caught).
    // CLI-shaped compiles in-process, no browser: the browser leg already
    // compiles the guide and gallery cards live; this walk covers every
    // OTHER population — the api page's doc fences, the std unit pages'
    // fences and source bars, the spec/interop cards, the bench kernels —
    // headlessly, once per unique payload.
    const decodeEntities = (text) =>
      text
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&#39;", "'")
        .replaceAll("&amp;", "&");
    const hrefsOn = (file) =>
      [...readFileSync(file, "utf8").matchAll(/btn-card-pg" href="([^"]+)"/g)].map((m) =>
        decodeEntities(m[1]),
      );

    // Every built page, then the built chunks (the zh regions ship the
    // same links inside their lazily imported route chunks; a chunk is
    // only allowed to repeat a page's link, never to carry its own).
    const pages = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (entry.name === "index.html") pages.push(p);
      }
    };
    walk(DIST);
    const whereOf = new Map(); // href -> the first page carrying it
    for (const file of pages) {
      for (const href of hrefsOn(file)) whereOf.set(href, file.slice(DIST.length + 1));
    }
    const assetsDir = join(DIST, "assets");
    let chunkAnchors = 0;
    for (const name of readdirSync(assetsDir)) {
      if (!name.endsWith(".js")) continue;
      for (const href of hrefsOn(join(assetsDir, name))) {
        chunkAnchors += 1;
        assert.ok(
          whereOf.has(href),
          `assets/${name}: a chunk carries a playground link no page carries: '${href.slice(0, 80)}…'`,
        );
      }
    }

    // The embedded std sources (app/data/generated/std-sources.ts): the
    // bytes std-embed.ts serves and the run resolves std imports through.
    const stdLayer = STD_LAYER;
    const dependencyUnits = DEPENDENCY_UNITS;

    // The files map one arrival builds. A `?std=` link lands on the
    // bootstrap's synthesized root — a main.rho that imports the unit —
    // with the unit as the second tab; a `?code=` link lands on the root
    // plus the file params, skipping the ones the bootstrap refuses.
    const filesOf = (href) => {
      const query = new URLSearchParams(href.slice(href.indexOf("?")));
      const files = new Map();
      const unit = query.get("std");
      if (unit !== null) {
        assert.ok(STD_SOURCES[unit] !== undefined, `a ?std= link names no shipped unit: '${unit}'`);
        files.set("main.rho", `import "std/${unit}.rho";\n\nfn main() -> i32 {\n  0\n}\n`);
        files.set(`std/${unit}.rho`, STD_SOURCES[unit]);
        return { files, std: true };
      }
      const code = query.get("code");
      assert.ok(code !== null && code !== "", `'${whereOf.get(href)}': a link without a code param`);
      files.set("main.rho", code);
      for (const entry of query.getAll("file")) {
        const separator = entry.indexOf("=");
        const name = separator <= 0 ? "" : entry.slice(0, separator);
        const source = separator <= 0 ? "" : entry.slice(separator + 1);
        if (name !== "" && source !== "" && name !== "main.rho") files.set(name, source);
      }
      return { files, std: false };
    };

    // Compile every unique payload. ~15 s for the set — the cost of
    // running every card's program through the real pipeline once; keep
    // the totals pinned so the sweep cannot quietly degrade into
    // asserting nothing.
    let stdPayloads = 0;
    let multiFilePayloads = 0;
    let index = 0;
    for (const [href, where] of whereOf) {
      index += 1;
      const { files, std } = filesOf(href);
      if (std) stdPayloads += 1;
      if (files.size > 1) multiFilePayloads += 1;
      const compiled = compiler.compileProject(files.get("main.rho"), {
        path: "main.rho",
        resolve: (path) => files.get(path) ?? stdLayer.get(path) ?? null,
        dependencyUnits,
      });
      assert.equal(
        compiled.result.ok,
        true,
        `${where}: deep link ${index}/${whereOf.size} does not compile on arrival` +
          ` (${compiled.result.diagnostics.filter((d) => d.severity === "error").length} errors, first: ` +
          `${compiled.result.diagnostics.find((d) => d.severity === "error")?.code ?? ""} ` +
          `${compiled.result.diagnostics.find((d) => d.severity === "error")?.message ?? "?"})\n` +
          `  href: ${href.slice(0, 120)}…`,
      );
    }
    // 373 card programs (the landing, the guide's and spec's cards, the
    // gallery, the api fences, the bench kernels, the std fences) + one
    // arrival per shipped std unit. Raise with the populations they count.
    // The totals catch up with the content landings: 52 units shipped when
    // the pin was last recorded (the five arrivals
    // codec/crypto/io/securerandom/unicode, then decimal and linalg, whose
    // ?std= arrivals are the multi-file moves), then canvas and fill40b's
    // log, lru and xml, then webaudio35's audio graph — 57 ?std= arrivals
    // now, each its own multi-file project — and the docs50 landing's
    // migration/cheatsheet cards joined the unique set (537 -> 567). The
    // image-kernels and webaudio landings carried the set past that: 592
    // unique payloads measured against the built tree (27 added, 2
    // retired) — the image unit's ten new per-item fences on the api page
    // plus its ten new unit-page renders (one stale fence's program
    // rewritten), webaudio's bar and two fences, the cookbook's ninth
    // recipe card, and the narrow-types landing re-spelling one std/bits
    // doc example off the retired unsigned method family. Every payload
    // still compiles on arrival.
    assert.equal(stdPayloads, 57, "one ?std= arrival per shipped std unit");
    assert.equal(whereOf.size, 592, "the unique-payload sweep saw the whole link set");
    assert.equal(multiFilePayloads, 59, "the multi-file arrivals (the project cards + the ?std= projects)");

    // The spec page's formatter demo is a real program on both halves now:
    // the "after" its link opens is the formatter's exact reprint of the
    // "before" — the demo's own caption claim, pinned.
    const spec = readFileSync(join(DIST, "docs/spec/index.html"), "utf8");
    const formatterCard = [...spec.matchAll(/<figure class="code-card[^"]*"[\s\S]*?<\/figure>/g)]
      .map((m) => m[0])
      .find((figure) => figure.includes("data-open-after"));
    assert.ok(formatterCard !== undefined, "the spec page lost its formatter demo card");
    const marker = decodeEntities(/data-open-after="([^"]*)"/.exec(formatterCard)[1]);
    const pane = decodeEntities(
      /<pre class="code"><code>([\s\S]*?)<\/code><\/pre>/.exec(formatterCard)[1].replace(/<\/?span[^>]*>/g, ""),
    );
    const lines = pane.split("\n");
    const markerAt = lines.findIndex((line) => line.startsWith(marker));
    assert.ok(markerAt !== -1, "the formatter demo's marker matches no shown line");
    const beforeProgram = lines.slice(1, markerAt).join("\n");
    const afterProgram = lines.slice(markerAt + 1).join("\n");
    assert.equal(
      compiler.format(`${beforeProgram}\n`),
      `${afterProgram}\n`,
      "the formatter demo's after half is not rho fmt's reprint of its before half",
    );
  });

  it("carries no work-log or status-diary sections", () => {
    for (const page of pagePaths) {
      const html = readFileSync(join(DIST, page), "utf8");
      // The policy this test expresses: a page may not read like a diary of
      // what got finished recently or of what does not exist yet. The
      // changelog page is the one page whose body is, by definition, the
      // repository's release notes: CHANGELOG.md entries legitimately quote
      // older site sections ("Honest status") and past-status wording in
      // their historical prose; every other page stays under the ban in full.
      // The spec page's "7 · Roadmap" section is NOT a violation: it is the
      // port of spec/overview.md's own "## 6. Roadmap" — a two-bullet version
      // plan (0.1 closed its gaps, 0.2 self-hosts) — and the port is pinned
      // in the markdown-sources test below, like the safety section's. The
      // word itself is therefore not banned; the diary shapes are.
      const banned =
        page === "changelog/index.html"
          ? []
          : [
              "Honest status",
              "Works today",
              "Does not exist yet",
              "not on npm",
              "not on the Marketplace",
            ];
      for (const phrase of banned) {
        assert.ok(!html.includes(phrase), `${page} must not contain '${phrase}'`);
      }
    }
  });

  it("renders every data-i18n key from the page's copy layers, in both languages", () => {
    // Parity and non-emptiness inside each layer, and no shadowing across
    // layers (a colliding key would silently replace its predecessor).
    for (const layer of [SHARED_COPY, LANDING_COPY, PG_COPY, INTEROP_COPY, GUIDE_COPY, COOKBOOK_COPY, FAQ_COPY, EXAMPLES_COPY, STD_COPY, SPEC_COPY, STYLE_COPY, CHANGELOG_COPY, API_COPY, BENCH_COPY]) {
      assert.deepEqual(
        Object.keys(layer.zh).sort(),
        Object.keys(layer.en).sort(),
        "a copy layer's languages carry different keys",
      );
      for (const lang of ["en", "zh"]) {
        for (const [key, value] of Object.entries(layer[lang])) {
          assert.ok(value.trim().length > 0, `${lang} '${key}' is empty`);
        }
      }
    }
    const owners = new Map();
    for (const layer of [SHARED_COPY, LANDING_COPY, PG_COPY, INTEROP_COPY, GUIDE_COPY, COOKBOOK_COPY, FAQ_COPY, EXAMPLES_COPY, STD_COPY, SPEC_COPY, STYLE_COPY, CHANGELOG_COPY, API_COPY, BENCH_COPY]) {
      for (const key of Object.keys(layer.en)) {
        assert.ok(!owners.has(key), `key '${key}' is declared by two layers`);
        owners.set(key, layer);
      }
    }
    for (const { path, layers } of PAGES) {
      const html = readFileSync(join(DIST, path), "utf8");
      const merged = Object.assign({}, ...layers.map((layer) => layer.en));
      for (const [, attribute] of html.matchAll(/data-i18n(?:-html|-attr)?="([^"]+)"/g)) {
        const keys = attribute.includes(":")
          ? attribute.split(";").map((pair) => pair.slice(pair.indexOf(":") + 1))
          : [attribute];
        for (const key of keys) {
          assert.ok(key in merged, `${path}: key '${key}' is missing from the page's copy`);
        }
      }
    }
  });

  it("ships every translatable element's English fallback equal to its dictionary value", () => {
    // The HTML is the no-JS and pre-JS state of every page: what ships as the
    // element's text (data-i18n / data-i18n-html) or attribute (the pairs of
    // data-i18n-attr) must BE the copy layer's English value — never a
    // placeholder, a stale paraphrase, or an empty shell. Whitespace is the
    // one allowed difference (source lines wrap; dictionary strings do not),
    // and so is HTML escaping: both sides go through the same unescape, since
    // a literal `<` in the copy is spelled `&lt;` in the dictionary (the
    // runtime injects the values as markup) and the serializer re-escapes
    // them on the way out. Unescaping only one side would fail the copy that
    // legitimately carries an angle bracket.
    const normalize = (text) => text.replace(/\s+/g, " ").trim();
    const unescape = (text) =>
      text
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        // React (which prerenders the pages) escapes an apostrophe in an
        // attribute as &#x27;; the old hand-written pages used &#39;.
        .replaceAll("&#39;", "'")
        .replaceAll("&#x27;", "'")
        // A no-break space in the HTML is the dictionary's plain space,
        // wherever the shipped copy keeps a label from wrapping.
        .replaceAll("&nbsp;", " ")
        .replaceAll("&amp;", "&");
    for (const { path, layers } of PAGES) {
      const html = readFileSync(join(DIST, path), "utf8");
      const merged = Object.assign({}, ...layers.map((layer) => layer.en));
      // Text elements: data-i18n (textContent) and data-i18n-html (innerHTML).
      // A nested element of the same tag would defeat the non-greedy close;
      // the pages don't have one, and the guard refuses to guess.
      for (const [, tag, head, key, inner] of html.matchAll(
        /<([a-z0-9]+)((?:"[^"]*"|[^>"])*\bdata-i18n(?:-html)?="([^"]+)"(?:"[^"]*"|[^>"])*)>([\s\S]*?)<\/\1>/g,
      )) {
        if (inner.includes(`<${tag}`)) {
          throw new Error(`${path}: the guard cannot read a nested <${tag}> under a data-i18n key`);
        }
        assert.ok(key in merged, `${path}: key '${key}' is missing from the page's copy`);
        assert.equal(
          unescape(normalize(inner)),
          unescape(normalize(merged[key])),
          `${path}: the shipped fallback for '${key}' drifted from the dictionary's English`,
        );
      }
      // Attribute pairs: "attr:key;attr2:key2", compared per attribute.
      for (const [, tag, list] of html.matchAll(
        /(<[a-z0-9]+\s(?:"[^"]*"|[^>"])*\bdata-i18n-attr="([^"]+)"(?:"[^"]*"|[^>"])*)(?:\/?)>/g,
      )) {
        const attributeValues = new Map(
          [...tag.matchAll(/\s([a-zA-Z][\w:-]*)="([^"]*)"/g)].map((m) => [m[1], m[2]]),
        );
        for (const pair of list.split(";")) {
          const separator = pair.indexOf(":");
          if (separator <= 0) continue;
          const attribute = pair.slice(0, separator).trim();
          const key = pair.slice(separator + 1).trim();
          assert.ok(key in merged, `${path}: key '${key}' is missing from the page's copy`);
          const shipped = attributeValues.get(attribute);
          assert.ok(shipped !== undefined, `${path}: '${attribute}' is not on the element carrying '${key}'`);
          assert.equal(
            unescape(normalize(shipped)),
            unescape(normalize(merged[key])),
            `${path}: the shipped ${attribute} for '${key}' drifted from the dictionary's English`,
          );
        }
      }
    }
  });

  it("the playground carries no help block, and its copy stays caption-free", () => {
    // The page's caption law: a button named Run needs no sentence about
    // Run, and a panel that visibly updates needs no sentence saying so.
    // The bottom help/legend block itself is GONE (the chords moved into the
    // editor's context menu items and the controls' tooltips, where they
    // name themselves at the point of use) — so no `pg.hint` key may come
    // back, and the shipped page must ship no `.pg-hint` element. The
    // banned idle captions stay banned in both languages.
    assert.ok(!("pg.hint" in PG_COPY.en), "pg.hint regrew in the en copy");
    assert.ok(!("pg.hint" in PG_COPY.zh), "pg.hint regrew in the zh copy");
    const banned = [
      ["en", "Diagnostics update as you type"],
      ["zh", "诊断信息随输入即时更新"],
      ["en", "Press Run to compile and execute"],
      ["zh", "按下 Run 编译并执行"],
      ["en", "Run to measure the compiled module"],
      ["zh", "运行后显示编译产物的大小"],
      ["en", "This program exports no functions"],
      ["zh", "这个程序没有导出函数"],
    ];
    for (const [lang, phrase] of banned) {
      for (const [key, value] of Object.entries(PG_COPY[lang])) {
        assert.ok(!String(value).includes(phrase), `${lang} '${key}' regrew the removed caption: ${phrase}`);
      }
    }
    const built = readFileSync(join(DIST, "playground", "index.html"), "utf8");
    assert.ok(
      !built.includes("pg-hint") && !built.includes("pg.hint"),
      "the shipped playground page regrew the help block",
    );
    assert.ok(
      !built.includes("Diagnostics update as you type"),
      "the shipped playground page regrew the removed caption",
    );
    for (const file of readdirSync(join(DIST, "assets"))) {
      if (!file.endsWith(".js")) continue;
      const chunk = readFileSync(join(DIST, "assets", file), "utf8");
      assert.ok(
        !chunk.includes("诊断信息随输入即时更新"),
        `${file} regrew the removed zh caption`,
      );
    }
  });


  it("links the in-site pages, never the markdown sources", () => {
    for (const page of pagePaths) {
      const html = readFileSync(join(DIST, page), "utf8");
      for (const banned of ["blob/master/README.md", "blob/master/CHANGELOG.md", "blob/master/spec/overview.md"]) {
        assert.ok(!html.includes(banned), `${page} must not link '${banned}'`);
      }
      for (const [, url] of html.matchAll(/href="([^"]+)"/g)) {
        if (url.includes("github.com")) continue; // the repository root itself stays
        assert.ok(!/\.md(\?|#|$)/.test(url), `${page} links a markdown source: '${url}'`);
      }
    }
    // The two pages the markdown links replaced exist and are linked.
    const home = readFileSync(join(DIST, "index.html"), "utf8");
    assert.ok(home.includes('href="./docs/spec/"'), "the landing links the spec page");
    assert.ok(home.includes('href="./changelog/"'), "the landing links the changelog page");
    assert.ok(!home.includes("git clone"), "the landing never teaches a checkout install");
    assert.ok(home.includes("npm install -g @play-rho/cli"), "the landing teaches the npm flow");
    assert.ok(home.includes("rho init hello"), "the landing teaches rho init");
    // The spec page's safety contract is the page's own (the README is the
    // landing page since the docs redesign; the contract lives here): pin
    // sentinel sentences so the section cannot drift silently.
    const spec = readFileSync(join(DIST, "docs/spec/index.html"), "utf8");
    for (const sentinel of [
      "Reference counting is verified, not trusted",
      "Reference cycles leak",
      "Builds are reproducible",
    ]) {
      assert.ok(spec.includes(sentinel), `the spec safety section lost its sentinel: '${sentinel}'`);
    }
    assert.ok(spec.includes('id="safety"'), "the spec safety section anchor exists");
    // The spec page's version-plan section is the overview.md's own Roadmap
    // (the source document carries it; the page ports it) — pinned from both
    // sides so a drift in either fails loudly.
    const overview = readFileSync(join(SITE, "../../spec/overview.md"), "utf8");
    assert.ok(overview.includes("## 6. Roadmap"), "the overview's roadmap section is the source of truth");
    for (const sentinel of ["7 · Roadmap", "compile rho with rho"]) {
      assert.ok(spec.includes(sentinel), `the spec roadmap port drifted from the overview: '${sentinel}'`);
    }
    // Every overview section has its page port. Each name appears in both
    // files — the markdown heading and the page's section — so an overview
    // section dropped from the page, or a page section the overview never
    // had (the page-only Safety section aside, which carries its own
    // provenance note), fails here.
    for (const [mdHeading, pageSentinel] of [
      ["### SIMD vectors: `V128`", "SIMD vectors: <code>V128</code>"],
      ["### Collection literals and constructor sugar", "Collection literals and constructor sugar"],
      ["### Function overloads", "Function overloads"],
      ["### Documentation", "Documentation"],
      ["### The formatter (`rho fmt`)", "The formatter (<code>rho fmt</code>)"],
      ["## 7. Modules and WASI", "8 · Modules and WASI"],
    ]) {
      assert.ok(overview.includes(mdHeading), `spec/overview.md lost the section '${mdHeading}'`);
      assert.ok(spec.includes(pageSentinel), `the spec page lost the overview port '${pageSentinel}'`);
    }
    assert.ok(
      spec.includes("This section is the page's own"),
      "the page-only safety section carries its provenance note",
    );
    // The spec page links the style guide page (its own companion route),
    // and the style page renders the repository's spec/style.md — pinned
    // from both sides like the overview port above.
    assert.ok(spec.includes('href="./style/"'), "the spec page links the style guide page");
    const style = readFileSync(join(DIST, "docs/spec/style/index.html"), "utf8");
    const styleGuide = readFileSync(join(SITE, "../../spec/style.md"), "utf8");
    assert.ok(styleGuide.includes("## Naming"), "spec/style.md's naming section is the source of truth");
    // The errors-convention landing reworded style.md's second Errors bullet:
    // "Error members name the failure" became "Variant members name the
    // failure, not the place it was found" — the sentinel follows the source.
    for (const sentinel of ["Acronyms do not shout", "Variant members name the failure", "one argument per line when a call breaks"]) {
      assert.ok(style.includes(sentinel), `the style page drifted from spec/style.md: '${sentinel}'`);
    }
    const interop = readFileSync(join(DIST, "docs/interop/index.html"), "utf8");
    assert.ok(interop.includes('href="../spec/#safety"'), "the interop contract points at the in-site safety section");
  });

  it("the markdown sources and their Chinese translations stay in step", () => {
    // spec/zh/overview.md, spec/zh/roadmap.md, spec/zh/style.md and
    // CHANGELOG.zh.md are the parallel translations of the repository's
    // normative sources. The pins keep drift visible: heading counts and a
    // pinned heading hash for the overview and the roadmap, slug lists for
    // the style guide, and release / section / bullet counts for the
    // changelog. A red test here means the English source moved without its
    // translation gaining the matching change — sync the translation, then
    // re-pin the hash if the English headings moved.

    // spec/overview.md <-> spec/zh/overview.md.
    const headingsOf = (md) => md.split("\n").filter((line) => /^#{2,3} /.test(line));
    const enOverview = readFileSync(join(SITE, "../../spec/overview.md"), "utf8");
    const zhOverview = readFileSync(join(SITE, "../../spec/zh/overview.md"), "utf8");
    const enHeadings = headingsOf(enOverview);
    const zhHeadings = headingsOf(zhOverview);
    assert.equal(
      zhHeadings.length,
      enHeadings.length,
      `spec/zh/overview.md carries ${zhHeadings.length} section headings against the English ` +
        `document's ${enHeadings.length} — a section was added or removed without its translation`,
    );
    const headingHash = createHash("sha256").update(enHeadings.join("\n")).digest("hex").slice(0, 16);
    assert.equal(
      headingHash,
      // 8fe730f3280343c1 is the 54-heading pin. The inline-enums landing
      // adds "Inline enums: the two-layout law" and the zh twin mirrors it
      // 1:1 (parity 54=54). The pin keeps catching up here: the previous
      // 53-heading value (1e0df2a16eb37c7c, itself the mutability-law
      // landing catch-up) had gone stale because this leg rides the
      // Chrome suite, so the fast loop never saw it. When the English
      // headings change, this fails with the full list below — update
      // spec/zh/overview.md to match, then re-pin the hash.
      "8fe730f3280343c1",
      `spec/overview.md's headings changed — sync spec/zh/overview.md against:\n${enHeadings.join("\n")}`,
    );

    // spec/roadmap.md <-> spec/zh/roadmap.md: the same mechanism as the
    // overview above. The zh twin mirrors the chapter section for section
    // (8 numbered sections, 11 stage subsections) with translated heading
    // text, so only the count crosses (19 = 19) and the hash pins the
    // English heading list.
    const enRoadmap = readFileSync(join(SITE, "../../spec/roadmap.md"), "utf8");
    const zhRoadmap = readFileSync(join(SITE, "../../spec/zh/roadmap.md"), "utf8");
    const enRoadmapHeadings = headingsOf(enRoadmap);
    const zhRoadmapHeadings = headingsOf(zhRoadmap);
    assert.equal(
      zhRoadmapHeadings.length,
      enRoadmapHeadings.length,
      `spec/zh/roadmap.md carries ${zhRoadmapHeadings.length} section headings against the English ` +
        `document's ${enRoadmapHeadings.length} — a section or stage was added or removed without its translation`,
    );
    const roadmapHash = createHash("sha256").update(enRoadmapHeadings.join("\n")).digest("hex").slice(0, 16);
    assert.equal(
      roadmapHash,
      // 5df5db439e3a145a is the 19-heading pin at the translation's
      // landing (8 numbered sections + 11 stage subsections). When the
      // English headings change, this fails with the full list — mirror
      // the change into spec/zh/roadmap.md, then re-pin the hash.
      "5df5db439e3a145a",
      `spec/roadmap.md's headings changed — sync spec/zh/roadmap.md against:\n${enRoadmapHeadings.join("\n")}`,
    );

    // spec/style.md <-> spec/zh/style.md: the Chinese file's explicit
    // {#slug} anchors must equal the English slugs, in order, and every
    // Chinese heading carries one (a bare Chinese heading would slug to
    // nothing and collide).
    const slugOf = (text) =>
      text.toLowerCase().replaceAll(/[^a-z0-9\s-]/g, "").trim().replace(/\s+/g, "-");
    const enStyle = readFileSync(join(SITE, "../../spec/style.md"), "utf8");
    const zhStyle = readFileSync(join(SITE, "../../spec/zh/style.md"), "utf8");
    const enSlugs = [...enStyle.matchAll(/^## (.+)$/gm)].map(([, name]) => slugOf(name));
    const zhSections = [...zhStyle.matchAll(/^## (.+?)(?:\s*\{#([a-z0-9-]+)\})?\s*$/gm)];
    for (const [, name, anchor] of zhSections) {
      assert.ok(anchor !== undefined, `spec/zh/style.md's heading lacks an explicit {#slug}: ${name}`);
    }
    assert.deepEqual(
      zhSections.map(([, , anchor]) => anchor),
      enSlugs,
      "spec/zh/style.md's {#slug} anchors drifted from spec/style.md's section slugs",
    );

    // CHANGELOG.md <-> CHANGELOG.zh.md: same releases in the same order,
    // and the same top-level bullet count per release section — the build
    // renders the Chinese file over the English structure, so a count
    // mismatch would silently misalign every following bullet.
    const structureOf = (md) => {
      const out = [];
      let release = "(head)";
      for (const line of md.split("\n")) {
        const r = /^## \[(.+?)\]/.exec(line);
        if (r !== null) {
          release = r[1];
          continue;
        }
        if (/^### /.test(line)) {
          out.push([release, 0]);
          continue;
        }
        if (/^- /.test(line) && out.length > 0) out[out.length - 1][1] += 1;
      }
      return out;
    };
    const enStructure = structureOf(readFileSync(join(SITE, "../../CHANGELOG.md"), "utf8"));
    const zhStructure = structureOf(readFileSync(join(SITE, "../../CHANGELOG.zh.md"), "utf8"));
    assert.equal(
      zhStructure.length,
      enStructure.length,
      "CHANGELOG.zh.md's section count drifted from CHANGELOG.md's",
    );
    for (const [index, [enRelease, enCount]] of enStructure.entries()) {
      const [zhRelease, zhCount] = zhStructure[index];
      assert.equal(zhRelease, enRelease, `CHANGELOG.zh.md's release order drifted at section ${index}`);
      assert.equal(
        zhCount,
        enCount,
        `CHANGELOG.zh.md's ${enRelease} section ${index} carries ${zhCount} top-level bullets ` +
          `against the English ${enCount} — sync the translation before it misaligns the merge`,
      );
    }
  });

  it("the localized example titles and the std taglines stay in step with their sources", () => {
    // SITEI18N drift pins — the markdown-translation pattern applied to the
    // two copy surfaces that localize generated content:
    // - Every example the gallery (and the playground's dropdown) shows —
    //   playgroundExamples, examples/ proper — must carry an EXAMPLE_TITLES
    //   entry whose `en` equals the file's own `// title:` header and whose
    //   `zh` is nonempty. A new example, or an English retitle, fails here
    //   until the map moves with it and carries its Chinese — the fallback
    //   (`exampleTitle` returns the header verbatim) exists so a malformed
    //   entry can never hide an example, never so a title can ship
    //   untranslated. The bench
    //   examples stay out: the landing's benchmark table names them by
    //   file, and no surface localizes their titles.
    // - Every unit's `std.unit.<name>` English tagline must equal the
    //   tagline prepare.mjs parses out of std/<name>.rho's header (the
    //   parse below mirrors stdUnitsHtml's). The generated /std HTML ships
    //   that parsed text, and the docs engine replaces it with the
    //   dictionary's value at hydration — a drift would flash the header's
    //   English and then settle into a stale paraphrase, on every unit
    //   section at once. The layer parity and non-emptiness tests above
    //   keep the Chinese side of each key honest.
    for (const example of playgroundExamples) {
      const entry = EXAMPLE_TITLES[example.file];
      assert.ok(entry !== undefined, `example '${example.file}' has no bilingual title entry`);
      assert.equal(
        entry.en,
        example.title,
        `example '${example.file}'s English title drifted from its // title: header`,
      );
      assert.ok(
        entry.zh.trim().length > 0,
        `example '${example.file}' has no Chinese title to switch to`,
      );
    }
    // The same parse prepare.mjs's unitTaglineOf runs: the tagline is the
    // first tagline-shaped line in the file's top region — the classic
    // `// <unit> — ...` header line, or the docverb module doc run's
    // `/// <unit> — ...` first line (a `// version:` line carries no
    // em-dash and never matches).
    const taglineOf = (unit) => {
      const lines = readFileSync(join(SITE, "..", "..", "std", `${unit}.rho`), "utf8").split("\n");
      let at = -1;
      let opener = "//";
      for (let i = 0; i < Math.min(lines.length, 8); i++) {
        const candidate = /^\/\/\/? (.+?) — (.+)$/.exec(lines[i] ?? "");
        if (candidate !== null) {
          at = i;
          opener = lines[i].startsWith("///") ? "///" : "//";
          break;
        }
      }
      if (at === -1) return undefined;
      const header = /^\/\/\/? (.+?) — (.+)$/.exec(lines[at]);
      if (header === null || header[1] !== unit) return undefined;
      const prefix = `${opener} `;
      let tagline = header[2];
      for (
        let j = at + 1;
        j < at + 3 && j < lines.length && lines[j].startsWith(prefix) && !/[.!?]["']?$/.test(tagline);
        j++
      ) {
        tagline += ` ${lines[j].slice(prefix.length).trim()}`;
      }
      if (!/[.!?]["']?$/.test(tagline)) {
        const cut = tagline.search(/[.!?]["']?\s/);
        if (cut > 0) tagline = tagline.slice(0, cut + 1);
      }
      return tagline;
    };
    for (const unit of STD_UNITS) {
      const parsed = taglineOf(unit);
      assert.ok(parsed !== undefined, `std/${unit}.rho lost its '// <unit> — …' (or '/// <unit> — …') tagline header`);
      assert.equal(
        STD_COPY.en[`std.unit.${unit}`],
        parsed,
        `std.unit.${unit}'s English tagline drifted from std/${unit}.rho's header — ` +
          "sync the copy layer (and its Chinese) before the page flashes the old wording",
      );
    }
  });

  it("the bilingual body pages ship their language regions and zh chunks", () => {
    // The three body-swap pages: the prerendered English page carries the
    // [data-lang-region] wrapper (and no English-only note any more), and
    // each zh body rides its own chunk with a sentinel line of real
    // content — the swap engine in docs-cards can only show what shipped.
    const spec = readFileSync(join(DIST, "docs/spec/index.html"), "utf8");
    assert.ok(spec.includes('data-lang-region="spec"'), "the spec page's language region is missing");
    assert.ok(
      !spec.includes('data-i18n="spec.note"'),
      "the spec page still carries the English-only note",
    );
    const style = readFileSync(join(DIST, "docs/spec/style/index.html"), "utf8");
    assert.ok(style.includes('data-lang-region="style"'), "the style page's language region is missing");
    assert.ok(
      !style.includes('data-i18n="style.note"'),
      "the style page still carries the English-only note",
    );
    const changelog = readFileSync(join(DIST, "changelog/index.html"), "utf8");
    assert.ok(
      changelog.includes('data-lang-region="changelog"'),
      "the changelog page's language region is missing",
    );

    const assets = join(DIST, "assets");
    const chunkText = (prefix) => {
      // The /spec alias ships its own rewritten chunks beside the
      // canonical ones (spec-alias-*, spec-zh-alias-*); a prefix match
      // must name the canonical file out.
      const file = readdirSync(assets)
        .filter((name) => name.startsWith(prefix) && name.endsWith(".js") && !name.includes("alias"))
        .at(0);
      assert.ok(file !== undefined, `no zh chunk for '${prefix}'`);
      return readFileSync(join(assets, file), "utf8");
    };
    const specZh = chunkText("spec-zh");
    assert.ok(specZh.includes("设计原则"), "the spec zh body lost its sections");
    assert.ok(specZh.includes('data-expect="7"'), "the spec zh body lost its runnable cards");
    const styleZh = chunkText("spec-style-zh");
    assert.ok(styleZh.includes("缩写词不吼叫"), "the style zh body lost its sections");
    const changelogZh = chunkText("changelog-zh");
    assert.ok(changelogZh.includes("新增"), "the changelog zh body lost its section headers");
    assert.ok(
      changelogZh.includes("语言的第一个向量能力"),
      "the changelog zh body lost its translated bullets",
    );
  });

  it("the chrome's own labels are bilingual: every key in EN and zh, none empty", () => {
    // The React chrome reads these directly (no data-i18n attribute carries
    // them), so the copy-layer parity test above never sees this dictionary.
    assert.deepEqual(
      Object.keys(LABELS.zh).sort(),
      Object.keys(LABELS.en).sort(),
      "the chrome labels' languages carry different keys",
    );
    for (const lang of ["en", "zh"]) {
      for (const [key, value] of Object.entries(LABELS[lang])) {
        assert.ok(value.trim().length > 0, `chrome label ${lang} '${key}' is empty`);
      }
    }
    // Every name a component asks for must exist in BOTH dictionaries
    // (chromeLabel falls back to the name itself, which would ship English
    // into the zh UI silently — the tests refuse that).
    for (const name of [
      "search",
      "themeToLight",
      "themeToDark",
      "menu",
      "query",
      "noResults",
      "emptyQuery",
      "hint",
      "results",
      "indexError",
    ]) {
      for (const lang of ["en", "zh"]) {
        assert.ok(name in LABELS[lang], `chrome label '${name}' is missing (${lang})`);
      }
    }
  });

  it("the std units list, the build manifest and the shipped copies agree", () => {
    // std-units.ts carries the runtime's own copy of the build's manifest
    // (the close-match suggestions and the quick fixes' std tier read it);
    // the sides must name the same units or discovery drifts. The shipped
    // copies feed the docs pages' card runs; the playground's own std
    // imports resolve against the embedded sources (app/data/generated/
    // std-sources.ts, pinned by the presence of the std-sources chunk in
    // the size budget below) — the same units by the same list.
    const manifest = JSON.parse(readFileSync(join(SITE, "app/data/generated/std-units.json"), "utf8")).units;
    assert.deepEqual([...STD_UNITS], manifest, "std-units.ts's list drifted from the build manifest");
    const embedded = readFileSync(join(SITE, "app/data/generated/std-sources.ts"), "utf8");
    for (const unit of STD_UNITS) {
      assert.ok(existsSync(join(SITE, "../../std", `${unit}.rho`)), `repo std/${unit}.rho is missing`);
      assert.ok(
        existsSync(join(DIST, "assets/std", `${unit}.rho`)),
        `the build did not ship assets/std/${unit}.rho`,
      );
      assert.ok(
        embedded.includes(`"${unit}":`),
        "the embedded std sources must carry every unit the manifest lists",
      );
    }
  });

  it("search covers the page titles, the std units and every example", () => {
    const entries = JSON.parse(readFileSync(join(DIST, "search-index.json"), "utf8"));
    const byUrl = new Map(entries.map((entry) => [entry.u, entry]));
    // One title entry per page, in the pages' canonical order (the docs
    // section's pages under docs/, the /spec alias excluded — the index
    // lists canonical pages only, so a query never returns the same
    // section twice).
    for (const [route, label] of [
      ["/", "Home"],
      ["playground/", "Playground"],
      ["docs/", "Docs"],
      ["docs/guide/", "Guide"],
      ["docs/migration/", "Migrating"],
      ["docs/cookbook/", "Cookbook"],
      ["docs/faq/", "FAQ"],
      ["docs/cheatsheet/", "Cheat sheet"],
      ["docs/spec/", "Spec"],
      ["docs/spec/style/", "Style"],
      ["docs/interop/", "Interop"],
      ["docs/examples/", "Examples"],
      ["std/", "Std"],
      ["api/", "API"],
      ["bench/", "Bench"],
      ["changelog/", "Changelog"],
    ]) {
      const entry = byUrl.get(route);
      assert.ok(entry !== undefined, `no search entry for the ${label} page`);
      assert.equal(entry.p, label, `the ${route} entry carries the wrong page label`);
    }
    assert.equal(byUrl.get("spec/"), undefined, "the /spec alias must stay out of the search index");
    // One page per std unit: the unit's own generated reference page, its
    // title carrying the unit's name, its label the std reference's.
    for (const unit of STD_UNITS) {
      const entry = byUrl.get(`std/${unit}/`);
      assert.ok(entry !== undefined, `no search entry for the std/${unit} unit page`);
      assert.ok(entry.t.includes(unit), `the std/${unit} entry's title lost the unit's name`);
      assert.equal(entry.p, "Std", `the std/${unit} entry carries the wrong page label`);
      // One entry per documented item: every pub fn's anchor is searchable.
      const source = readFileSync(join(SITE, "..", "..", "std", `${unit}.rho`), "utf8");
      for (const [, name] of source.matchAll(/^pub fn ([A-Za-z_][A-Za-z0-9_]*)(?=[[(])/gm)) {
        const fnEntry = byUrl.get(`std/${unit}/#fn-${name}`);
        assert.ok(fnEntry !== undefined, `no search entry for std/${unit}'s fn ${name}`);
        assert.equal(fnEntry.t, name, `std/${unit}'s fn ${name} entry drifted from its name`);
        assert.equal(fnEntry.p, "Std", `std/${unit}'s fn ${name} entry carries the wrong page label`);
      }
    }
    // One impl-block entry, spelled the way the source spells the heading
    // (bitset is the unit that carries impl blocks).
    const bitsetImpls = entries.filter((entry) => entry.u.startsWith("std/bitset/#impl-"));
    assert.ok(bitsetImpls.length > 0, "std/bitset's impl blocks are not searchable");
    assert.match(bitsetImpls[0].t, /^impl /, "the impl entry's title is not the impl heading");
    // An item entry leads with the item's signature: a query naming a
    // parameter or a return type matches the entry, and the exact-title
    // rule (the client ranks exact matches first) has exactly one entry to
    // land on for `fixed` — fmt's own fn, not a page mentioning the word.
    const fixed = byUrl.get("std/fmt/#fn-fixed");
    assert.ok(fixed !== undefined, "no search entry for fmt.fixed");
    assert.match(fixed.x, /^pub fn fixed\b/, "fmt.fixed's entry does not lead with its signature");
    const exactFixed = entries.filter((entry) => entry.t.toLowerCase() === "fixed");
    assert.deepEqual(
      exactFixed.map((entry) => entry.u),
      ["std/fmt/#fn-fixed"],
      "the exact-title matches for 'fixed' moved",
    );
    // One entry per example in the gallery: the title lands on the example.
    const gallery = readFileSync(join(DIST, "docs/examples/index.html"), "utf8");
    const titles = [...gallery.matchAll(/<h3[^>]*data-example-title="([^"]+)"[^>]*>([\s\S]*?)<\/h3>/g)];
    assert.ok(titles.length >= 40, "the gallery lost its examples");
    for (const [, file, heading] of titles) {
      const anchor = `docs/examples/#ex-${file.replace(/\.rho$/, "")}`;
      const entry = byUrl.get(anchor);
      assert.ok(entry !== undefined, `no search entry for the example ${file}`);
      assert.equal(entry.t.trim(), plainCode(heading).trim(), `the ${file} entry's title drifted`);
    }
    // The playground example 01-fibonacci is also in the dropdown payload:
    // pin one known title so the mapping cannot silently reindex.
    assert.equal(byUrl.get("docs/examples/#ex-01-fibonacci")?.t, "Fibonacci");
  });

  it("every page ships a unique title and a description", () => {
    const seen = new Map();
    for (const page of pagePaths) {
      const html = readFileSync(join(DIST, page), "utf8");
      const title = /<title>([\s\S]*?)<\/title>/.exec(html)?.[1];
      assert.ok(title !== undefined && title.trim() !== "", `${page} has no title`);
      assert.ok(!seen.has(title), `${page} reuses the title of ${seen.get(title)}`);
      seen.set(title, page);
      assert.match(
        html,
        /<meta name="description" content="[^"]{20,}"/,
        `${page} has no description meta`,
      );
    }
  });

  it("external links carry referrer safety", () => {
    for (const page of [...pagePaths, "404.html"]) {
      const html = readFileSync(join(DIST, page), "utf8");
      for (const [, attrs] of html.matchAll(/<a\b([^>]*)>/g)) {
        if (!/href="https?:\/\//.test(attrs)) continue;
        assert.match(attrs, /rel="[^"]*noopener/, `${page}: an external anchor lacks noopener: ${attrs.slice(0, 80)}`);
        assert.match(attrs, /rel="[^"]*noreferrer/, `${page}: an external anchor lacks noreferrer`);
      }
    }
  });

  it("no page teaches a checkout install or claims an npm publication", () => {
    // The install copy is the as-if-published flow (@play-rho/* packages,
    // npm install), everywhere; publishing is the owner's act, so no page
    // may claim it — and no page may send a visitor to a git clone.
    for (const page of pagePaths) {
      const html = readFileSync(join(DIST, page), "utf8");
      assert.ok(!html.includes("git clone"), `${page} teaches a git clone`);
      for (const claim of ["published on npm", "available on npm", "now on npm", "is live on npm"]) {
        assert.ok(!html.includes(claim), `${page} claims an npm publication ('${claim}')`);
      }
    }
    assert.ok(
      readFileSync(join(DIST, "changelog/index.html"), "utf8").includes("prepared for npm"),
      "the changelog states the packages' as-if-published status",
    );
    assert.ok(
      readFileSync(join(DIST, "index.html"), "utf8").includes("npm install -g @play-rho/cli"),
      "the landing teaches the npm flow",
    );
  });

  it("the 404 page ships bilingual and self-contained", () => {
    const html = readFileSync(join(DIST, "404.html"), "utf8");
    assert.match(html, /<h1>Page not found<\/h1>/, "the English heading is missing");
    assert.match(html, /<h1>[^<]*页面不存在/, "the Chinese heading is missing");
    assert.match(html, /data-lang/, "the saved-language boot is missing");
    assert.match(html, /data-theme/, "the saved-theme boot is missing");
    assert.match(html, /assets\/site\.css/, "the upward root probe is missing");
    // The one absolute URL is the repository link; nothing else may assume
    // a deployment path (GitHub Pages serves this page at any depth).
    for (const [, url] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (/^https?:\/\//.test(url)) {
        assert.ok(url.startsWith("https://github.com/play-rho/rho"), `unexpected absolute link: ${url}`);
        continue;
      }
      assert.ok(!url.startsWith("/"), `404.html must not use an absolute path: ${url}`);
    }
    assert.match(html, /rel="noopener noreferrer"/, "the repository link lacks referrer safety");
    // The static server serves it, with the status, for a missing path —
    // exactly what GitHub Pages does with a custom 404 page.
    return (async () => {
      const { startStaticServer } = await import("../serve.mjs");
      const server = await startStaticServer(DIST);
      try {
        const response = await fetch(`${server.origin}/no/such/deep/page/`);
        assert.equal(response.status, 404);
        const body = await response.text();
        assert.match(body, /<h1>Page not found<\/h1>/);
        assert.match(body, /页面不存在/);
      } finally {
        await server.close();
      }
    })();
  });

  it("the interop page's plugin section is a real vite-plugin build of a multi-file project", () => {
    // prepare.mjs runs the three-file project in test/fixtures/interop-demo/ (app.rho
    // imports geometry.rho imports util.rho) through @play-rho/vite-plugin
    // with a real vite build, imports the emitted chunk in Node, and fills
    // the page's markers with that run's real artifacts. The page can only
    // show what the tool actually produced.
    const interop = readFileSync(join(DIST, "docs/interop/index.html"), "utf8");
    const interopPlain = plainCode(interop);
    for (const source of ["pub fn scaled(n: i32) -> i32", 'import "geometry.rho";', "pub fn triangle(base: i32, height: i32) -> i32"]) {
      assert.ok(interopPlain.includes(source), `the plugin section misses the project's own source line: ${source}`);
    }
    // The generated declarations file, verbatim from the plugin.
    assert.ok(
      interop.includes("export declare const scaled: (n: number) =&gt; number;"),
      "the plugin section does not carry the generated app.rho.d.ts",
    );
    assert.ok(
      interop.includes("// Generated by @play-rho/vite-plugin"),
      "the generated declarations miss the plugin's own header",
    );
    // The wasm byte count the plugin emitted, rendered in the build log.
    const wasmMatch = /wrote app\.wasm \((\d[\d,]*|[\d.]+ (KB|B)) bytes\)/.exec(interop);
    assert.ok(wasmMatch !== null, `the build log does not state the emitted wasm: ${interop.slice(0, 0)}`);
    // The run's real numbers: scaled(3) → 6, main() → 12, empty heap.
    assert.ok(interop.includes("scaled(3) → 6"), "the run does not show scaled(3) → 6");
    assert.ok(interop.includes("main() → 12"), "the run does not show main() → 12");
    assert.ok(interop.includes("0 objects alive after main() returns"), "the run does not show the empty heap");
  });

  it("the pages share one navigation: the same groups, the same members, the same order", () => {
    // NAV2, re-pinned once for the rewrite plan's destinations: the nav
    // is one chrome-level structure (topbar.tsx's NAV_ITEMS) — two
    // disclosure groups (Docs: the hub section's nine pages; Lib: the
    // reference's three) and three direct links (Playground, Changelog,
    // Repo), identical on every page. The pins below read the prerendered
    // markup, so a per-page divergence cannot come back. The playground is
    // a full-app page with no nav.
    const GROUPS = [
      [
        "docs",
        [
          "nav.guide",
          "nav.migration",
          "nav.cookbook",
          "nav.faq",
          "nav.cheatsheet",
          "nav.spec",
          "nav.style",
          "nav.interop",
          "nav.examples",
        ],
      ],
      ["lib", ["nav.std", "nav.api", "nav.bench"]],
    ];
    const LINKS = ["nav.playground", "nav.changelog", "nav.github"];
    const GROUP_OF = Object.fromEntries(GROUPS.flatMap(([id, members]) => members.map((key) => [key, id])));
    const CURRENT = {
      "docs/": undefined, // the hub is a section root: no page mark
      "docs/guide/": "nav.guide",
      "docs/migration/": "nav.migration",
      "docs/cookbook/": "nav.cookbook",
      "docs/faq/": "nav.faq",
      "docs/cheatsheet/": "nav.cheatsheet",
      "docs/spec/": "nav.spec",
      "docs/spec/style/": "nav.style", // the style guide is the docs hub's own page now
      "docs/interop/": "nav.interop",
      "docs/examples/": "nav.examples",
      "std/": "nav.std",
      ...Object.fromEntries(STD_UNITS.map((unit) => [`std/${unit}/`, "nav.std"])), // a unit's page marks Std, as the spec/style route marks Style
      "api/": "nav.api",
      "bench/": "nav.bench",
      "changelog/": "nav.changelog",
    };
    for (const { path } of PAGES) {
      const html = readFileSync(join(DIST, path), "utf8");
      const topbar = /<header class="topbar">([\s\S]*?)<\/header>/.exec(html);
      assert.ok(topbar !== null, `${path} has no topbar`);
      if (path.startsWith("playground")) continue; // full-app page: brand and tools, no nav
      const nav = /<nav id="site-nav"([\s\S]*?)<\/nav>/.exec(topbar[1]);
      assert.ok(nav !== null, `${path} has no site nav`);
      const ids = [...nav[1].matchAll(/data-nav-group="([a-z]+)"/g)].map((m) => m[1]);
      assert.deepEqual(ids, GROUPS.map(([id]) => id), `${path}: the nav's groups diverged`);
      // The flat order of nav-labelled controls is the destinations' order:
      // Docs, Playground, Lib, Changelog, Repo.
      const flat = [...nav[1].matchAll(/data-i18n="(nav\.[a-z.]+)"/g)].map((m) => m[1]);
      assert.deepEqual(
        flat,
        [
          "nav.group.docs",
          "nav.guide",
          "nav.migration",
          "nav.cookbook",
          "nav.faq",
          "nav.cheatsheet",
          "nav.spec",
          "nav.style",
          "nav.interop",
          "nav.examples",
          "nav.playground",
          "nav.group.lib",
          "nav.std",
          "nav.api",
          "nav.bench",
          "nav.changelog",
          "nav.github",
        ],
        `${path}: the destinations' order diverged`,
      );
      for (const [id, members] of GROUPS) {
        const panel = new RegExp(`<div class="nav-panel" id="nav-panel-${id}">([\\s\\S]*?)</div>`).exec(nav[1]);
        assert.ok(panel !== null, `${path}: the ${id} group has no panel`);
        const keys = [...panel[1].matchAll(/data-i18n="(nav\.[a-z.]+)"/g)].map((m) => m[1]);
        assert.deepEqual(keys, members, `${path}: the ${id} group's members diverged`);
        const button = new RegExp(
          `<button type="button" class="nav-group-btn" aria-expanded="false" aria-controls="nav-panel-${id}"`,
        ).exec(nav[1]);
        assert.ok(button !== null, `${path}: the ${id} group's button is not a closed disclosure`);
      }
      for (const key of LINKS) {
        const link = new RegExp(`<a class="nav-link[^"]*" href="[^"]*"[^>]*data-i18n="${key}"`).exec(nav[1]);
        assert.ok(link !== null, `${path}: the ${key} direct link is missing from the nav`);
      }
      const currentKey = path === "index.html" ? undefined : CURRENT[path.replace(/index\.html$/, "")];
      const marked = [...nav[1].matchAll(/aria-current="page"\s+data-i18n="(nav\.[a-z.]+)"/g)].map((m) => m[1]);
      assert.deepEqual(marked, currentKey === undefined ? [] : [currentKey], `${path}: the current-page mark drifted`);
      const currentGroup = /<div class="nav-group current" data-nav-group="([a-z]+)"/.exec(nav[1])?.[1];
      assert.equal(
        currentGroup ?? undefined,
        currentKey === undefined ? undefined : GROUP_OF[currentKey],
        `${path}: the marked group is not the current page's`,
      );
    }
  });

  it("the docs hub is a real destination: the section's nine pages as cards, bilingual", () => {
    // The docs hub is the section's root: /docs/ is a short landing with
    // one card per docs page (the std index's card grid), so it is never a
    // bare redirect target. The cards ride the shared nav
    // keys (the hub, the nav and the breadcrumbs spell the pages
    // identically), and the pitches are the hub's own copy layer.
    const hub = readFileSync(join(DIST, "docs/index.html"), "utf8");
    const cards = [...hub.matchAll(/<a class="std-unit-card" href="([^"]+)">([\s\S]*?)<\/a>/g)];
    assert.deepEqual(
      cards.map(([, href]) => href),
      [
        "guide/",
        "migration/",
        "cookbook/",
        "faq/",
        "cheatsheet/",
        "spec/",
        "spec/style/",
        "interop/",
        "examples/",
      ],
      "the hub's cards are the nine docs pages in the section's reading order",
    );
    for (const [, href, card] of cards) {
      assert.ok(
        /data-i18n="docs\.card\.[a-z]+"/.test(card),
        `the card for '${href}' carries no hub pitch key`,
      );
      assert.ok(
        existsSync(join(DIST, "docs", href, "index.html")),
        `the hub card for '${href}' names no built page`,
      );
    }
    // The section root carries no breadcrumb of its own (there is nothing
    // above it but the landing, which the nav serves).
    assert.ok(!hub.includes('class="breadcrumb"'), "the hub grew a breadcrumb");
    // The bilingual body parity: the hub copy layer's keys all render
    // (covered with every page by the copy tests) — here the pitch keys
    // pin the card grid's completeness against DOCS_COPY itself.
    for (const key of [
      "docs.card.guide",
      "docs.card.migration",
      "docs.card.cookbook",
      "docs.card.faq",
      "docs.card.cheatsheet",
      "docs.card.spec",
      "docs.card.style",
      "docs.card.interop",
      "docs.card.examples",
    ]) {
      assert.ok(hub.includes(`data-i18n="${key}"`), `the hub does not render '${key}'`);
    }
  });

  it("the docs pages carry the section's chrome: breadcrumb, sidebar TOC, prev/next pager", () => {
    // The hub structure the plan names for every docs destination: a
    // breadcrumb whose trail ends in aria-current="location", a sticky
    // sidebar TOC (the entries riding the sections' own data-i18n keys),
    // and the prev/next pager in the section's reading order. The spec
    // page keeps its hand-authored outline instead of a generated TOC.
    const ORDER = [
      ["docs/guide/index.html", "docs/guide/", "../", "nav.guide", undefined, ["nav.migration", "../migration/"]],
      [
        "docs/migration/index.html",
        "docs/migration/",
        "../",
        "nav.migration",
        ["nav.guide", "../guide/"],
        ["nav.cookbook", "../cookbook/"],
      ],
      [
        "docs/cookbook/index.html",
        "docs/cookbook/",
        "../",
        "nav.cookbook",
        ["nav.migration", "../migration/"],
        ["nav.faq", "../faq/"],
      ],
      [
        "docs/faq/index.html",
        "docs/faq/",
        "../",
        "nav.faq",
        ["nav.cookbook", "../cookbook/"],
        ["nav.cheatsheet", "../cheatsheet/"],
      ],
      [
        "docs/cheatsheet/index.html",
        "docs/cheatsheet/",
        "../",
        "nav.cheatsheet",
        ["nav.faq", "../faq/"],
        ["nav.spec", "../spec/"],
      ],
      ["docs/spec/index.html", "docs/spec/", "../", "nav.spec", ["nav.cheatsheet", "../cheatsheet/"], ["nav.style", "style/"]],
      [
        "docs/spec/style/index.html",
        "docs/spec/style/",
        "../../",
        "nav.style",
        ["nav.spec", "../"],
        ["nav.interop", "../../interop/"],
      ],
      [
        "docs/interop/index.html",
        "docs/interop/",
        "../",
        "nav.interop",
        ["nav.style", "../spec/style/"],
        ["nav.examples", "../examples/"],
      ],
      ["docs/examples/index.html", "docs/examples/", "../", "nav.examples", ["nav.interop", "../interop/"], undefined],
    ];
    for (const [path, route, hubHref, key, prev, next] of ORDER) {
      const html = readFileSync(join(DIST, path), "utf8");
      const breadcrumb = /<nav class="breadcrumb"[^>]*>([\s\S]*?)<\/nav>/.exec(html);
      assert.ok(breadcrumb !== null, `${path}: no breadcrumb`);
      const crumbs = [...breadcrumb[1].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1]);
      assert.deepEqual(
        /data-i18n="([^"]+)"/.exec(crumbs[0])?.[1],
        "nav.group.docs",
        `${path}: the breadcrumb's first crumb is not Docs`,
      );
      assert.equal(
        /href="([^"]+)"/.exec(crumbs[0])?.[1],
        hubHref,
        `${path}: the Docs crumb does not reach the hub at the page's depth`,
      );
      const current = crumbs[crumbs.length - 1];
      assert.ok(
        current.includes('aria-current="location"') && current.includes(`data-i18n="${key}"`),
        `${path}: the breadcrumb's last crumb is not the current page with aria-current="location"`,
      );
      // The pager: prev and next in the section's reading order; the ends
      // of the section carry an empty placeholder cell.
      const pager = /<nav class="docs-pager"[^>]*>([\s\S]*?)<\/nav>/.exec(html);
      assert.ok(pager !== null, `${path}: no pager`);
      const cells = [...pager[1].matchAll(/<(a|span) class="pager-cell([^"]*)"/g)].map((m) => [m[1], m[2]]);
      assert.equal(cells.length, 2, `${path}: the pager is not two cells`);
      const cellOf = (direction) =>
        new RegExp(
          `<a class="pager-cell" href="([^"]+)"[^>]*><span class="pager-dir" data-i18n="docs\\.pager\\.${direction}"[\\s\\S]*?<span class="pager-name" data-i18n="(nav\\.[a-z.]+)">`,
        ).exec(pager[1]);
      const prevCell = cellOf("prev");
      const nextCell = cellOf("next");
      assert.equal(prevCell?.[2] ?? undefined, prev?.[0] ?? undefined, `${path}: the prev cell drifted`);
      assert.equal(nextCell?.[2] ?? undefined, next?.[0] ?? undefined, `${path}: the next cell drifted`);
      if (prev !== undefined) {
        assert.equal(prevCell?.[1], prev[1], `${path}: the prev cell does not open ${prev[1]} at the page's depth`);
      } else {
        assert.ok(prevCell === null, `${path}: the section's start grew a prev cell`);
        assert.ok(pager[1].includes("is-empty"), `${path}: the section's start lost its empty pager cell`);
      }
      if (next !== undefined) {
        assert.equal(nextCell?.[1], next[1], `${path}: the next cell does not open ${next[1]} at the page's depth`);
      } else {
        assert.ok(nextCell === null, `${path}: the section's end grew a next cell`);
        assert.ok(pager[1].includes("is-empty"), `${path}: the section's end lost its empty pager cell`);
      }
      // The sidebar TOC (the spec page ships its hand-authored outline).
      if (path !== "docs/spec/index.html") {
        const toc = /<nav class="docs-toc"[^>]*>([\s\S]*?)<\/nav>/.exec(html);
        assert.ok(toc !== null, `${path}: no sidebar TOC`);
        const links = [...toc[1].matchAll(/<a href="#([^"]+)"/g)].map((m) => m[1]);
        assert.ok(links.length >= 5, `${path}: the TOC lists ${links.length} sections`);
        for (const id of links) {
          assert.ok(html.includes(`id="${id}"`), `${path}: the TOC links '#${id}', which the page does not render`);
        }
        // The entries ride the sections' keys (the guide, examples and
        // interop pages) or the rendered headings' text (the style page's
        // region swap covers both languages there).
        if (path !== "docs/spec/style/index.html") {
          assert.ok(
            /data-i18n="([a-z0-9.-]+)"/.test(toc[1]),
            `${path}: the TOC entries carry no translatable keys`,
          );
        }
      }
    }
  });

  it("the /spec alias serves the overview at its own depth and points at the canonical", () => {
    // The plan's URL map: alias, not redirect — /spec/ prerenders from the
    // same fragment as /docs/spec/, with its relative prefixes rewritten
    // for the one-directory-higher depth, and a canonical link naming the
    // canonical path. It is not a row in PAGES (one page, one search
    // entry); its own pins live here.
    const alias = readFileSync(join(DIST, "spec/index.html"), "utf8");
    const canonical = readFileSync(join(DIST, "docs/spec/index.html"), "utf8");
    assert.match(alias, /<link rel="canonical" href="\.\.\/docs\/spec\/"\s*\/>/, "the alias lacks the canonical link");
    // The affordances sit at the alias's depth: the cards open the
    // playground one directory up (the canonical page's cards need two).
    const aliasLinks = [...alias.matchAll(/btn-card-pg" href="([^"]+)"/g)].map((m) => m[1]);
    const canonicalLinks = [...canonical.matchAll(/btn-card-pg" href="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(aliasLinks.length > 0, "the alias page lost its card links");
    assert.equal(aliasLinks.length, canonicalLinks.length, "the alias lost a card link");
    for (const href of aliasLinks) {
      assert.ok(href.startsWith("../playground/?code="), `alias card link at the wrong depth: '${href.slice(0, 40)}…'`);
    }
    for (const href of canonicalLinks) {
      assert.ok(
        href.startsWith("../../playground/?code="),
        `canonical card link at the wrong depth: '${href.slice(0, 40)}…'`,
      );
    }
    // The section chrome rides the alias too, at the alias's depth.
    assert.ok(alias.includes('<a href="../docs/" data-i18n="nav.group.docs">'), "the alias's Docs crumb is at the wrong depth");
    assert.ok(alias.includes('href="../docs/guide/"'), "the alias's pager does not reach the guide");
    assert.ok(alias.includes('href="../docs/spec/style/"'), "the alias's pager does not reach the style guide");
    // The overview's outline survives on both.
    assert.ok(alias.includes('class="spec-outline"') && canonical.includes('class="spec-outline"'), "the overview's outline is missing");
  });

  it("the moved routes redirect: static meta-refresh pages from the build's REDIRECTS table", () => {
    // Static hosting serves no server config, so a moved route's old
    // address ships a page: canonical + meta refresh 0 + a visible link,
    // generated by postprocess from one REDIRECTS table, every URL
    // relative from the old route's depth (the plan's redirect
    // convention).
    const REDIRECTS = [
      ["guide/index.html", "../docs/guide/", "docs/guide/"],
      ["spec/style/index.html", "../../docs/spec/style/", "docs/spec/style/"],
      ["interop/index.html", "../docs/interop/", "docs/interop/"],
      ["examples/index.html", "../docs/examples/", "docs/examples/"],
    ];
    for (const [path, href, route] of REDIRECTS) {
      const html = readFileSync(join(DIST, path), "utf8");
      assert.ok(html.includes("data-redirect"), `${path}: no data-redirect mark`);
      assert.ok(
        html.includes(`<link rel="canonical" href="${href}" />`),
        `${path}: the canonical does not name ${route} at the old route's depth`,
      );
      assert.ok(
        html.includes(`<meta http-equiv="refresh" content="0; url=${href}" />`),
        `${path}: no meta refresh to ${route}`,
      );
      assert.ok(html.includes(`href="${href}" rel="nofollow"`), `${path}: no visible moved link`);
      // The redirect's target is the page the build produced.
      assert.ok(existsSync(join(DIST, route, "index.html")), `${path}: ${route} is not built`);
    }
  });

  it("every run output strip announces its results: aria-live=polite", () => {
    // Run results arrive asynchronously, so the output strips must
    // live-announce them. The build guarantees the aria-live attribute on
    // every .run-output it ships, wherever the markup was authored
    // (fragments today, generated pages tomorrow).
    const walk = (dir) => {
      const found = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name);
        if (entry.isDirectory()) found.push(...walk(p));
        else if (entry.name === "index.html") found.push(p);
      }
      return found;
    };
    let strips = 0;
    let live = 0;
    for (const file of walk(DIST)) {
      const html = readFileSync(file, "utf8");
      const outputs = [...html.matchAll(/<div class="run-output"([^>]*)>/g)].map((m) => m[1]);
      strips += outputs.length;
      for (const attrs of outputs) {
        assert.ok(
          attrs.includes('aria-live="polite"'),
          `${file.slice(DIST.length + 1)}: a run-output strip does not announce itself`,
        );
        live += 1;
      }
    }
    assert.ok(strips >= 30, `expected the docs pages' run-output strips, found ${strips}`);
    assert.equal(strips, live, "a run-output strip escaped the count");
  });

  it("the skip-to-content link is the first thing on every page", () => {
    // The debt register's other a11y item: a skip link ahead of the
    // topbar, so a keyboard visitor does not walk the nav first. The
    // chrome renders it on every page (the tab-order re-pin lives in the
    // browser walk below); here the static pins hold the position and the
    // target honest.
    for (const { path } of PAGES) {
      const html = readFileSync(join(DIST, path), "utf8");
      const skipAt = html.indexOf('<a class="skip-link" id="skip-link" href="#main"');
      const topbarAt = html.indexOf('<header class="topbar"');
      assert.ok(skipAt !== -1, `${path}: no skip link`);
      assert.ok(topbarAt !== -1 && skipAt < topbarAt, `${path}: the skip link is not ahead of the topbar`);
      assert.ok(html.includes('<main id="main"'), `${path}: the skip link's target <main> is missing`);
      assert.ok(html.includes('data-i18n="chrome.skip"'), `${path}: the skip link does not carry its bilingual key`);
    }
  });

  it("the generated reference pages carry their trail: Lib / Std / unit", () => {
    // The plan's breadcrumb example, on the generated pages: the Lib
    // section root has no page of its own (a plain-text crumb), Std links
    // the index, and the current page — the unit, the api page, the bench
    // page — carries aria-current="location".
    const unitPage = readFileSync(join(DIST, "std/regex/index.html"), "utf8");
    const trail = /<nav class="breadcrumb"[^>]*>([\s\S]*?)<\/nav>/.exec(unitPage);
    assert.ok(trail !== null, "std/regex: no breadcrumb");
    const crumbs = [...trail[1].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1]);
    assert.equal(crumbs.length, 3, "std/regex: the trail is not Lib / Std / unit");
    assert.ok(crumbs[0].includes('data-i18n="nav.group.lib"') && !crumbs[0].includes("href"), "the Lib crumb must be plain text");
    assert.ok(crumbs[1].includes('data-i18n="nav.std"') && crumbs[1].includes('href="../"'), "the Std crumb must link the index at the unit's depth");
    assert.ok(crumbs[2].includes('aria-current="location"') && crumbs[2].includes(">regex<"), "the unit crumb is not the current page");
    for (const [path, key] of [
      ["std/index.html", "nav.std"],
      ["api/index.html", "nav.api"],
      ["bench/index.html", "nav.bench"],
    ]) {
      const html = readFileSync(join(DIST, path), "utf8");
      const crumb = /<nav class="breadcrumb"[^>]*>([\s\S]*?)<\/nav>/.exec(html);
      assert.ok(crumb !== null, `${path}: no breadcrumb`);
      const items = [...crumb[1].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1]);
      assert.equal(items.length, 2, `${path}: the trail is not Lib / page`);
      assert.ok(items[0].includes('data-i18n="nav.group.lib"'), `${path}: the first crumb is not Lib`);
      assert.ok(items[1].includes(`data-i18n="${key}"`) && items[1].includes('aria-current="location"'), `${path}: the current crumb drifted`);
    }
  });

  it("the playground's status bar ships, with its bilingual copy", () => {
    // The IDE's one answer row: the page's transient notes (compiler
    // ready, a refused format) and the problems summary on the left, the
    // quiet "where am I" strip (line:col, indent width, compiler version,
    // last run's time — out of the a11y tree; the editor conveys the
    // caret) and the compiled module's size on the right. The engine
    // renders the strip, so the static pin holds the element's place and
    // the copy layer holds the words.
    const page = readFileSync(join(DIST, "playground/index.html"), "utf8");
    const statusAt = page.indexOf('id="status"');
    const infoAt = page.indexOf('id="editor-status"');
    const barAt = page.indexOf('class="pg-statusbar"');
    assert.ok(barAt !== -1, "the playground has no status bar");
    assert.ok(statusAt !== -1 && statusAt > barAt, "the page's status does not live in the status bar");
    assert.ok(infoAt !== -1 && infoAt > statusAt, "the status strip is not after the compile status");
    assert.ok(page.includes('class="pg-info" id="editor-status" aria-hidden="true"'), "the strip is not the quiet aria-hidden line");
    assert.ok(page.includes('data-role="status-wasm"'), "the module's size readout is not in the status bar");
    // The run's outputs are the Output panel view; the run's inputs are the
    // Input view — neither lives in the status bar.
    const outputAt = page.indexOf('id="output"');
    const panelAt = page.indexOf('id="pg-lower"');
    assert.ok(panelAt !== -1 && outputAt > panelAt, "the Output view is not inside the bottom panel");
    for (const key of ["pg.info.caret", "pg.info.tab", "pg.info.version", "pg.info.lastrun"]) {
      assert.ok(PG_COPY.en[key]?.trim(), `PG_COPY.en lacks '${key}'`);
      assert.ok(PG_COPY.zh[key]?.trim(), `PG_COPY.zh lacks '${key}'`);
    }
  });

  it("the topbar's version tag is the workspace version, generated at build", () => {
    // The anti-stale pin (the benchflow pattern): the tag the chrome renders
    // is generated by prepare.mjs from the workspace root package.json into
    // app/data/generated/site-version.ts (the topbar shows the tag's
    // major.minor form). A hand-copied string cannot come back, and a
    // version bump the build has not seen fails here twice.
    const pkg = JSON.parse(readFileSync(join(SITE, "..", "..", "package.json"), "utf8"));
    const generated = readFileSync(join(SITE, "app", "data", "generated", "site-version.ts"), "utf8");
    assert.ok(
      generated.includes(`export const SITE_VERSION = ${JSON.stringify(pkg.version)}`),
      "the generated site-version module drifted from the workspace root package.json",
    );
    const tag = pkg.version.split(".").slice(0, 2).join(".");
    for (const { path } of PAGES) {
      if (path.startsWith("playground")) continue; // the playground topbar carries no tag
      const html = readFileSync(join(DIST, path), "utf8");
      assert.equal(
        /<span class="tag">([^<]*)<\/span>/.exec(html)?.[1],
        tag,
        `${path}: the version tag is not ${tag} (package.json ${pkg.version})`,
      );
    }
  });

  it("the landing stays short: six sections, and the tooling lives on the guide", () => {
    // The landing stays short on purpose — hero, tour, numbers, install —
    // and the deep sections belong to the pages that own them. This pin
    // keeps the page from regrowing section by section. The deliberate
    // additions: the showcase section, whose six formulas are build-time
    // data from showcase/mathpaper (the anti-stale pin below), and the
    // design section, whose four PNGs are build-time data from
    // showcase/imgkit — both galleries rendered at build time, not
    // hand-grown prose.
    const home = readFileSync(join(DIST, "index.html"), "utf8");
    const main = /<main[^>]*>([\s\S]*)<\/main>/.exec(home)[1];
    const sections = [...main.matchAll(/<section class="[^"]*"(?: id="([a-z]+)")?>/g)].map((m) => m[1]);
    assert.deepEqual(
      sections,
      [undefined, "tour", "showcase", "design", "numbers", "install"], // the hero carries no id
      "the landing regrew a section: hero, tour, showcase, design, numbers and install are the whole page",
    );
    // The language-ideas grid's signpost survives on the tour's head.
    assert.ok(
      home.includes('data-i18n="tour.spec"'),
      "the landing lost the language-overview signpost",
    );
    // The tooling section the landing shed lives on the guide, with the
    // guide's own depth on its std link.
    const guide = readFileSync(join(DIST, "docs/guide/index.html"), "utf8");
    assert.ok(guide.includes('<section class="guide-stop" id="tooling">'), "the guide lost the relocated tooling section");
    assert.ok(guide.includes('href="../../std/"'), "the guide's tooling std link must use the guide's docs depth");
    assert.ok(!guide.includes('href="./std/"'), "the guide's tooling kept the landing's std link depth");
  });

  it("the api page exists, is in every doc nav, and is generated from the real sources", () => {
    const html = readFileSync(join(DIST, "api/index.html"), "utf8");
    // Every doc page's nav carries the api page right after std inside the
    // reference group (pinned member-for-member by the shared-navigation
    // test above); this test re-states the adjacency on the flat key list.
    for (const { path } of PAGES) {
      if (path.startsWith("playground")) continue;
      const page = readFileSync(join(DIST, path), "utf8");
      const topbar = /<header class="topbar">([\s\S]*?)<\/header>/.exec(page);
      assert.ok(topbar !== null, `${path} has no topbar`);
      const keys = [...topbar[1].matchAll(/data-i18n="(nav\.[a-z.]+)"/g)].map((m) => m[1]);
      assert.ok(keys.includes("nav.api"), `${path} does not link the api page`);
      const stdAt = keys.indexOf("nav.std");
      const apiAt = keys.indexOf("nav.api");
      assert.ok(stdAt !== -1 && apiAt === stdAt + 1, `${path}: the api entry must follow std`);
    }
    // One section per std unit plus the builtins section, and a toc chip each.
    // codec/crypto/io/securerandom/unicode joined after the pin's last
    // recording (this leg rides the Chrome suite, so the fast loop never
    // saw them land); decimal and linalg joined on master since; canvas and
    // fill40b's log, lru and xml made the shipped list 56; webaudio (the
    // 57th unit, the AudioWorklet landing) makes it 57.
    const units = [
      "arrays", "audio", "base64", "bigint", "bench", "bits", "bitset", "bytesio", "canvas", "checked", "clock", "case", "codec", "color", "csv", "crypto",
      "decimal", "deque", "design", "dsp", "fmt", "font", "geom", "hash", "hex", "hyphen", "image", "inflate", "ini", "io", "iter", "json", "linalg", "log", "lru", "math", "nn", "omap",
      "parse", "pdf", "pqueue", "props", "random", "regex", "securerandom", "simd", "sort", "svg", "tex", "test", "text", "time", "unicode", "video", "wav", "webaudio", "xml",
    ];
    assert.equal(
      [...html.matchAll(/<section class="std-unit" id="u-([a-z0-9]+)">/g)].map((m) => m[1]).sort().join(","),
      [...units, "builtins"].sort().join(","),
      "the api page must carry exactly one section per std unit plus builtins",
    );
    // No misses: every pub fn the real sources declare appears with its
    // signature on the page — the generated page can only contain what the
    // units actually export.
    let fnCount = 0;
    for (const unit of units) {
      const source = readFileSync(join(SITE, "..", "..", "std", `${unit}.rho`), "utf8");
      for (const [, name] of source.matchAll(/^pub fn ([A-Za-z_][A-Za-z0-9_]*)(?=\()/gm)) {
        fnCount += 1;
        assert.ok(
          html.includes(`pub fn ${name}(`),
          `the api page misses std/${unit}.rho's pub fn ${name}`,
        );
      }
    }
    assert.ok(fnCount > 200, `implausibly few pub fns walked (${fnCount})`);
    // The builtin surface: the functions and method signatures come from the
    // compiler's tables.
    assert.ok(html.includes('id="u-builtins"'), "the api page has no builtins section");
    assert.ok(html.includes("fn print(value) -&gt; unit"), "the builtins section misses print");
    assert.ok(html.includes("fn sqrt() -&gt; f64"), "the builtins section misses f64 sqrt");
    // The reference tables name their columns: every std-table carries a
    // real header row, and the units' headings step h1 -> h2 (no skipped
    // level; a type's method groups sit at h3 under their unit).
    const tables = [...html.matchAll(/<table class="std-table">([\s\S]*?)<\/table>/g)].map((m) => m[1]);
    assert.ok(tables.length >= 40, `implausibly few reference tables (${tables.length})`);
    for (const table of tables) {
      assert.match(table, /<thead><tr><th data-i18n="api\.th\.signature">/, "a reference table has no header row");
    }
    const levels = [...html.matchAll(/<h([1-6])[ >]/g)].map((m) => Number(m[1]));
    assert.equal(levels[0], 1, "the api page starts at h1");
    for (let at = 1; at < levels.length; at += 1) {
      assert.ok(
        levels[at] <= levels[at - 1] + 1,
        `the api page skips a heading level at offset ${at} (${levels[at - 1]} -> ${levels[at]})`,
      );
    }
    // Pinned doc comments render as the item's description.
    assert.ok(
      html.includes("two digits per byte, most significant nibble first"),
      "the api page does not render std/hex encode's doc comment",
    );
    assert.ok(
      html.includes("Stability law: on ties the left half's element goes"),
      "the api page does not render std/sort sortBy's doc comment",
    );
  });

  it("the std unit pages exist, are generated from the real sources, and carry no GitHub links", () => {
    // Every unit of std/ prerenders to its own page, generated by rho doc's
    // generator at build time: one anchored entry per pub fn the source
    // declares (with its signature, syntax-colored like the code cards, so
    // the checks read tag-stripped text), the doc comments rendered with
    // their backtick code spans as real <code> elements, the unit's
    // declared version, and the unit's complete source in the collapsible
    // panel. The generated body never links out of the site — a unit's
    // source is read here, not on GitHub.
    const versions = new Map();
    for (const unit of STD_UNITS) {
      const html = readFileSync(join(DIST, "std", unit, "index.html"), "utf8");
      assert.match(
        html,
        new RegExp(`<title>std/${unit} — the rho standard library</title>`),
        `std/${unit}'s page has its own title`,
      );
      const source = readFileSync(join(SITE, "..", "..", "std", `${unit}.rho`), "utf8");
      const version = /^\/\/ version: (\d+\.\d+\.\d+)$/m.exec(source)?.[1];
      assert.ok(version !== undefined, `std/${unit}.rho carries no version line`);
      versions.set(unit, version);
      // The version the source declares is the version the page shows.
      assert.ok(
        html.includes(`<b>v${version}</b>`),
        `std/${unit}'s page does not surface its declared version v${version}`,
      );
      const text = html.replace(/<[^>]+>/g, "");
      let fnCount = 0;
      for (const [, name] of source.matchAll(/^pub fn ([A-Za-z_][A-Za-z0-9_]*)(?=[[(])/gm)) {
        fnCount += 1;
        assert.ok(
          html.includes(`id="fn-${name}"`),
          `std/${unit}'s page misses pub fn ${name}'s anchored entry`,
        );
        assert.ok(
          text.includes(`pub fn ${name}(`) || text.includes(`pub fn ${name}[`),
          `std/${unit}'s page misses pub fn ${name}'s signature`,
        );
        // The toc's second level links every documented item.
        assert.ok(
          html.includes(`href="#fn-${name}"`),
          `std/${unit}'s toc misses pub fn ${name}'s deep link`,
        );
      }
      assert.ok(html.includes('<details class="std-src">'), `std/${unit}'s page has no source panel`);
      assert.ok(
        html.includes(`<summary>std/${unit}.rho · `),
        `std/${unit}'s source panel does not name the unit's file`,
      );
      // Every unit page links its manifest-order neighbors: the middle
      // units both, the first only its next, the last only its prev.
      const at = STD_UNITS.indexOf(unit);
      const prev = at > 0 ? STD_UNITS[at - 1] : undefined;
      const next = at < STD_UNITS.length - 1 ? STD_UNITS[at + 1] : undefined;
      assert.ok(
        (prev === undefined || html.includes(`href="../${prev}/"`)) &&
          (next === undefined || html.includes(`href="../${next}/"`)),
        `std/${unit}'s page misses its sibling links (${prev ?? "none"}, ${next ?? "none"})`,
      );
      // The generated body (inside <main>) stays on the site; the only
      // external links a page may carry are the chrome's project links.
      const main = /<main[^>]*>([\s\S]*?)<\/main>/.exec(html)[1];
      assert.ok(!main.includes("github.com"), `std/${unit}'s generated body links GitHub`);
      assert.ok(!main.includes('href="http'), `std/${unit}'s generated body links off the site`);
      assert.ok(fnCount > 0 || html.includes("std-unit.nofns"), `std/${unit} documents no surface`);
      // The doc renderer's law: a doc-comment paragraph never shows a raw
      // backtick — paired spans became <code> elements.
      for (const [, doc] of main.matchAll(/<p class="api-doc">([\s\S]*?)<\/p>/g)) {
        assert.ok(!doc.includes("`"), `std/${unit} shows a raw backtick in a doc paragraph: ${doc.slice(0, 80)}`);
      }
      // Every documented item carries its deep-link affordance.
      if (fnCount > 0) {
        assert.ok(main.includes('class="api-anchor"'), `std/${unit}'s items lost their link affordances`);
      }
    }
    // The index links every unit's page, shows each unit's version on its
    // card, groups the cards into labeled sections, and nothing on it
    // links GitHub either.
    const indexHtml = readFileSync(join(DIST, "std", "index.html"), "utf8");
    const index = /<main[^>]*>([\s\S]*?)<\/main>/.exec(indexHtml)[1];
    for (const unit of STD_UNITS) {
      assert.ok(index.includes(`href="${unit}/"`), `the std index misses the ${unit} card's link`);
      assert.ok(
        index.includes(`v${versions.get(unit)}`),
        `the std index's ${unit} card misses its version`,
      );
    }
    const groupCount = [...index.matchAll(/class="std-group-label"/g)].length;
    const labelCount = [...index.matchAll(/data-i18n="std\.group\./g)].length;
    assert.ok(groupCount === labelCount && groupCount >= 7, `the std index lost its unit groups (${groupCount})`);
    assert.ok(!index.includes("github.com"), "the std index links GitHub");
  });

  it("the landing lab table and the bench page render bench.json cell for cell", () => {
    // The anti-stale pin. Both pages' numbers are generated at build time
    // from app/data/generated/bench.json (prepare.mjs renders it from
    // lab/results/baseline.json — the file the workspace-root `pnpm bench`
    // run writes, validated against the lab's kernel registry), so the
    // built markup must match the data cell for cell: a hand-edited number
    // cannot survive, and a stale or missing results file fails the build.
    const bench = JSON.parse(
      readFileSync(join(SITE, "app", "data", "generated", "bench.json"), "utf8"),
    );
    const kernels = bench.kernels;
    const names = Object.keys(kernels);
    assert.ok(names.length >= 4, "bench.json records the kernels");
    assert.match(bench.date, /^\d{4}-\d{2}-\d{2}$/, "bench.json carries the measured-at date");
    assert.ok(
      typeof bench.method === "string" && bench.method.length > 40,
      "bench.json carries the recorded method",
    );

    // The landing rounds to one decimal (the same convention the lab's own
    // table prints); the bench page prints the recorded numbers verbatim.
    const ms = (value) => (Math.round(Number(value.toFixed(2)) * 10) / 10).toFixed(1);
    const home = readFileSync(join(DIST, "index.html"), "utf8");
    const homeRows = [...home.matchAll(/<tr data-lab="([a-z0-9]+)">([\s\S]*?)<\/tr>/g)];
    assert.deepEqual(
      homeRows.map((row) => row[1]),
      names,
      "the landing lists exactly bench.json's kernels, in order",
    );
    for (const [, name, row] of homeRows) {
      const cells = [...row.matchAll(/<td class="num">([^<]*)<\/td>/g)].map((m) => m[1]);
      const kernel = kernels[name];
      assert.deepEqual(
        cells,
        [ms(kernel.rho_ms), ms(kernel.rust_ms), ms(kernel.js_ms), String(kernel.ratio_rust)],
        `${name}: the landing's lab cells drifted from bench.json`,
      );
    }

    const page = readFileSync(join(DIST, "bench/index.html"), "utf8");
    const pageRows = [...page.matchAll(/<tr data-bench-kernel="([a-z0-9]+)">([\s\S]*?)<\/tr>/g)];
    assert.deepEqual(
      pageRows.map((row) => row[1]),
      names,
      "the bench page lists exactly bench.json's kernels, in order",
    );
    for (const [, name, row] of pageRows) {
      const cells = [...row.matchAll(/<td class="num">([^<]*)<\/td>/g)].map((m) => m[1]);
      const kernel = kernels[name];
      const na = (value) => (value === null ? "n/a" : String(value));
      assert.deepEqual(
        cells,
        [
          String(kernel.rho_ms),
          String(kernel.rust_ms),
          String(kernel.js_ms),
          na(kernel.wasmtime_ms),
          String(kernel.ratio_rust),
          String(kernel.ratio_js),
          kernel.bytes.toLocaleString("en-US"),
        ],
        `${name}: the bench page's kernel cells drifted from bench.json`,
      );
    }

    for (const [, name, row] of [...page.matchAll(/<tr data-bench-startup="([a-z0-9]+)">([\s\S]*?)<\/tr>/g)]) {
      const cells = [...row.matchAll(/<td class="num">([^<]*)<\/td>/g)].map((m) => m[1]);
      const kernel = kernels[name];
      assert.deepEqual(
        cells,
        [
          String(kernel.startup.compile_ms),
          String(kernel.startup.instantiate_ms),
          String(kernel.startup.first_call_ms),
          String(kernel.memory_growth_pages),
        ],
        `${name}: the bench page's startup cells drifted from bench.json`,
      );
    }

    // Every rendered number carries its measurement: the same measured-at
    // date on both pages, straight from the data.
    const homeDate = /<span class="lab-date">([^<]*)<\/span>/.exec(home)?.[1];
    const pageDate = /<span class="lab-date">([^<]*)<\/span>/.exec(page)?.[1];
    assert.equal(homeDate, bench.date, "the landing's measured-at date drifted");
    assert.equal(pageDate, bench.date, "the bench page's measured-at date drifted");

    // The machine section's honesty block, all from the same data: the dl
    // renders bench.json's machine record field for field (the load rows
    // render only when the recording run sampled them), the method and the
    // load-note paragraphs are the record's own words, and the churn
    // verdict and the dated-copy pointer follow the record, not copy.
    const machineSection = /<section class="lab-block" id="machine">([\s\S]*?)<\/section>/.exec(page)?.[1] ?? "";
    const machineDl = [...machineSection.matchAll(/<div><dt>([^<]+)<\/dt><dd>([^<]*)<\/dd><\/div>/g)];
    const escape = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    const machineFields = [
      ["Node", bench.machine.node],
      ["V8", bench.machine.v8],
      ["CPU", bench.machine.cpu],
      ["OS", bench.machine.os],
      ["rustc", bench.machine.rustc],
      ["cargo", bench.machine.cargo],
      ["wasmtime", bench.machine.wasmtime],
      ["Load 1m", bench.machine.load_1m],
      ["Load 15m", bench.machine.load_15m],
    ].filter(([, value]) => typeof value === "string" && value !== "");
    assert.deepEqual(
      machineDl.map(([, name, value]) => [name, value]),
      machineFields,
      "the machine dl drifted from bench.json's machine record",
    );
    assert.ok(machineSection.includes(escape(bench.method)), "the method paragraph is not the record's method");
    assert.ok(machineSection.includes(escape(bench.loadNote)), "the load-note paragraph is not the record's load note");
    const dated = /<a class="lab-dated" href="([^"]+)"[^>]*><code>([^<]+)<\/code><\/a>/.exec(machineSection);
    assert.ok(dated, "the dated-copy pointer is missing");
    assert.equal(dated[1], bench.datedCopy.url, "the dated-copy URL drifted from bench.json");
    assert.equal(dated[2], bench.datedCopy.file, "the dated-copy file name drifted from bench.json");
    // The churn verdict follows the record: the ok sentence when every
    // column's guard passed, otherwise the failing columns named (the list
    // is data — kernel:kind identifiers — and must equal bench.json's).
    if (bench.churn.ok) {
      assert.match(machineSection, /data-i18n="lab\.churn\.ok"/, "the churn verdict must be the record's");
      assert.ok(!machineSection.includes("lab-churn-failed"), "no failed-churn list may ship when every guard passed");
    } else {
      assert.match(machineSection, /data-i18n="lab\.churn\.failedLead"/, "a failed guard must be said");
      const failedList = /<span class="lab-churn-failed">([^<]*)<\/span>/.exec(machineSection)?.[1] ?? "";
      assert.deepEqual(failedList.split(", "), bench.churn.failed, "the failed-churn list drifted from bench.json");
    }
  });

  it("the landing math showcase embeds exactly what the typesetter renders", async () => {
    // The anti-stale pin for the showcase section: re-run the mathpaper
    // site driver here, through the same real pipeline prepare.mjs used,
    // and demand the built cards match byte for byte — the page cannot
    // ship a formula the repository's typesetter does not draw.
    const driver = join(SITE, "..", "..", "showcase", "mathpaper", "tests", "site_formulas.rho");
    const project = compiler.compileProject(readFileSync(driver, "utf8"), {
      path: driver,
      scopes: [
        {
          dir: join(SITE, "..", "..", "showcase", "mathpaper", "tests"),
          dependencies: [
            { name: "std", root: join(SITE, "..", "..", "std") },
            { name: "mp", root: join(SITE, "..", "..", "showcase", "mathpaper") },
          ],
        },
      ],
      resolve: (p, importingFile) => {
        const target = p.startsWith("/") ? p : join(importingFile, "..", p);
        try {
          return readFileSync(target, "utf8");
        } catch {
          return null;
        }
      },
    });
    assert.equal(project.result.ok, true, "the mathpaper site driver compiles");
    const out = { text: "" };
    const instance = await compiler.instantiateRho(project.result.wasm.slice(), (chunk) => {
      out.text += chunk;
    });
    assert.equal(instance.exports.main(), 0, "the mathpaper site driver passes");
    assert.equal(instance.exports.__rho_live_objects(), 0, "the mathpaper site driver is leak-free");
    const lines = out.text.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    const sources = [];
    const svgs = [];
    for (let i = 0; i + 1 < lines.length; i += 2) {
      assert.ok(lines[i].startsWith("@@"), `line ${i + 1} is a @@ marker`);
      assert.ok(lines[i + 1].startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), `line ${i + 2} is a standalone svg`);
      sources.push(lines[i].slice(2));
      svgs.push(lines[i + 1]);
    }
    assert.equal(sources.length, 6, "the driver renders six formulas");

    const home = readFileSync(join(DIST, "index.html"), "utf8");
    const cards = [
      ...home.matchAll(
        /<figure class="math-card">\s*<div class="math-card-svg">([\s\S]*?)<\/div>\s*<figcaption><code>([\s\S]*?)<\/code><\/figcaption>\s*<\/figure>/g,
      ),
    ];
    assert.equal(cards.length, 6, "the landing carries the six showcase cards");
    assert.deepEqual(
      cards.map((card) => card[1]),
      svgs,
      "every embedded snippet is byte-identical to a fresh render",
    );
    assert.deepEqual(
      cards.map((card) => card[2].replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&")),
      sources,
      "every caption names its formula",
    );
    // The generated data ships as markup, not as a leftover marker, and
    // the snippets are honest paths (the typesetter never emits <text>).
    assert.ok(!home.includes("<!-- @math"), "no unexpanded @math marker may survive the build");
    for (const svg of svgs) {
      assert.ok(!svg.includes("<text"), "the typesetter must never emit <text>");
      assert.ok(svg.includes("<path"), "the formulas are stroke paths");
    }
    // The section's copy is bilingual: every key the markup references
    // exists in both layers.
    for (const key of ["math.eyebrow", "math.title", "math.lede", "math.note"]) {
      for (const lang of ["en", "zh"]) {
        assert.ok(
          typeof LANDING_COPY[lang][key] === "string" && LANDING_COPY[lang][key].length > 0,
          `the landing copy carries ${key} in ${lang}`,
        );
      }
    }
  });

  it("the bench page's engine record renders the exercised engines and the feature surface", () => {
    // The published engine matrix (spec/roadmap.md, stage 7), in its honest
    // form: the engines the committed measurement actually ran on (versions
    // verbatim from the machine record), and the wasm feature surface rho's
    // output requires — with the unmeasured legs reported as unmeasured,
    // never assumed.
    const bench = JSON.parse(
      readFileSync(join(SITE, "app", "data", "generated", "bench.json"), "utf8"),
    );
    const page = readFileSync(join(DIST, "bench/index.html"), "utf8");
    // Scope to the engines section: the machine record above it lists some of
    // the same engines (Node, V8) and would double-count them.
    const enginesSection = /<section class="lab-block" id="engines">([\s\S]*?)<\/section>/.exec(page)?.[1] ?? "";
    const exercised = [...enginesSection.matchAll(/<dt>(Node|V8|wasmtime)<\/dt>\s*<dd>([^<]+)<\/dd>/g)].map(
      ([, engine, version]) => ({ engine, version }),
    );
    assert.deepEqual(
      exercised,
      bench.engines.exercised,
      "the engine dl drifted from bench.json's exercised record",
    );
    assert.deepEqual(
      bench.engines.exercised.map((e) => e.engine),
      ["Node", "V8", "wasmtime"],
      "the exercised-engines record lists exactly the wasm engines the measurement ran on",
    );
    // The feature surface: the required rows, the one optional (gated) row,
    // and the not-used row — statuses keyed for the language switch, names
    // verbatim.
    const rows = [...page.matchAll(/<tr data-bench-engine="([a-z]+)">([\s\S]*?)<\/tr>/g)];
    assert.deepEqual(
      rows.map(([, status]) => status),
      ["required", "required", "required", "optional", "unused"],
      "the feature-surface rows drifted",
    );
    for (const [, status, row] of rows) {
      assert.match(
        row,
        new RegExp(`data-i18n="lab\\.engines\\.out\\.${status}"`),
        `the '${status}' cell carries its copy key`,
      );
    }
    // The honesty line: the unmeasured legs are said so, on the page.
    assert.match(page, /Firefox, Safari and JSC legs are\s+unmeasured/, "the unmeasured-legs note must ship");
  });

  it("ships the compiler once, as its own lazily loaded script", async () => {
    const compiler = await import(pathToFileURL(join(DIST, "assets", "compiler.js")).href);
    assert.equal(typeof compiler.compile, "function");
    assert.equal(compiler.compile("fn main() -> i32 {\n  1 + 1\n}\n").ok, true);
    const { VERSION } = await import("@play-rho/compiler");
    assert.equal(compiler.VERSION, VERSION);

    // The React port's chunks. The compiler is its own esbuild bundle and
    // stays out of every page script, exactly as before; everything else is
    // vite's per-route chunks: one shared runtime (React, react-dom, the
    // router and the site chrome) loaded by every page, and one chunk per
    // route carrying that page's engine and its build-time data (the
    // prerendered body rides the HTML itself, so the route chunks carry
    // code and the pages' own payload, not the prose).
    const assets = join(DIST, "assets");
    const gzipKb = (prefix) => {
      // The shortest suffix wins: chunk names are `<route>-<hash>.js`, so
      // the route's own chunk has the least after the prefix and the
      // neighbors that share its head (spec-copy, spec-zh-alias,
      // playground-examples, api-doc-code, …) sort themselves out. Ask for
      // an alias chunk by its fuller prefix ("spec-alias").
      const candidates = readdirSync(assets).filter((name) => name.startsWith(prefix) && name.endsWith(".js"));
      const file = candidates.sort(
        (a, b) => a.slice(prefix.length).length - b.slice(prefix.length).length,
      )[0];
      assert.ok(file !== undefined, `no chunk for '${prefix}'`);
      return gzipSync(readFileSync(join(assets, file))).length / 1024;
    };

    // -- The shared runtime, loaded by every page. --
    // Byte ceilings are tripwires, not goals: bundle size is not a quality
    // axis worth engineering time — performance and language practicality
    // are — so every ceiling below sits above its measured value with
    // headroom. A trip here means an accident (a wrong dependency riding a
    // chunk), not a reason to shave bytes; re-measure and raise the pin.
    // React 19 + react-dom + react-router's client runtime: the hydration
    // boot (RR's client) plus react-dom.
    assert.ok(gzipKb("entry.client") < 148, "entry.client grew past its budget");
    // react-router's dom-export components (the router, Links/Scripts/Meta,
    // the hydration glue): the rest of the shared runtime.
    assert.ok(gzipKb("components") < 88, "components grew past its budget");
    // The site chrome: the search dialog (labels, index fetch, ranking) and
    // the root route with its i18n provider.
    assert.ok(gzipKb("search") < 10, "search grew past its budget");
    assert.ok(gzipKb("root") < 4, "root grew past its budget");
    // The build-time route manifest chunk (postprocessed: chunk-relative
    // URLs plus a runtime fixer for the preload hints).
    assert.ok(gzipKb("manifest") < 4, "manifest grew past its budget");

    // -- The pages' engine chunks. --
    // The landing: the card engine and the benchmarks table, no example
    // payload (every card's program is read back from its own DOM; the
    // three bench programs ride the page data). The design section's four
    // PNGs embed as base64 build-time data in the route's generated body,
    // and the body rides the chunk the same way the math formulas do —
    // the budget tracks the honest cost of the affordance, not a byte goal.
    assert.ok(gzipKb("landing") < 88, "landing grew past its budget");
    // The docs engine (cards + std fetcher + titles), shared by six pages.
    assert.ok(gzipKb("docs-cards") < 6, "docs-cards grew past its budget");
    // The cards' copy button (card-tools.ts), shared by the docs pages, the
    // landing and interop — rollup gives it its own shared chunk (the
    // playground links themselves ride the HTML, no chunk).
    assert.ok(gzipKb("card-tools") < 2, "card-tools grew past its budget");
    // The std-unit mapping: the import-spelling manifest (one entry per
    // unit), the docs pages' card fetch step and the playground's
    // embedded-sources planner. Raise when the unit manifest or the
    // planner machinery grows.
    assert.ok(gzipKb("std-units") < 10, "std-units grew past its budget");
    // @play-rho/playground's core (compile + run + boundary helpers),
    // shared by the landing, docs cards and interop page.
    assert.ok(gzipKb("core") < 12, "core grew past its budget");
    // The interop page's boundary scalars parsing (playground/core's own
    // split chunk).
    assert.ok(gzipKb("scalars") < 3, "scalars grew past its budget");
    // The worker bootstrap module (viaWorker + the time limit).
    assert.ok(gzipKb("runner") < 2, "runner grew past its budget");

    // -- The route chunks: one per page, engine + copy + page data. --
    // Each page carries only itself and reads its cards' programs from the
    // prerendered DOM; the build-time playground links ride the page body,
    // so each ceiling covers the page's copy dictionary, engine and the
    // percent-encoded `?code=` hrefs its cards cost (the honest cost of
    // the affordance, not a byte goal). Raise when a page's copy, cards
    // or sections grow.
    // The guide: its copy dictionary (the landing's tooling section rides
    // here) and every guide card's body, source and playground link. The
    // ceiling doubled to 76 per the tripwire law (36.79 measured then);
    // 78.24 measured now — the cookbook's ninth recipe joined (the #audio
    // guide-stop's inline card and its EN+zh copy entries ride the chunk).
    assert.ok(gzipKb("guide") < 82, "guide grew past its budget");
    // The examples gallery: every example's source, title and playground
    // link — the gallery's examples are the biggest programs on the site,
    // and their percent-encoded hrefs are the chunk's honest payload.
    assert.ok(gzipKb("examples") < 152, "examples grew past its budget");
    // The spec overview: its section copy (SIMD, collection literals,
    // function overloads, doc, formatter, Modules×WASI, the host clock,
    // the import-surface law) and the build-time links of its five cards.
    assert.ok(gzipKb("spec") < 72, "spec grew past its budget");
    assert.ok(gzipKb("spec-style") < 10, "spec-style grew past its budget");
    // The docs hub: five cards and their copy, no engine work. The /spec
    // alias ships its own payload chunks beside the canonical ones (each
    // alias page's body at its own depth; the URL map keeps /spec
    // prerendered as an alias of /docs/spec). The guide's sidebar TOC,
    // breadcrumb and pager ride the guide chunk above.
    assert.ok(gzipKb("docs") < 4, "docs hub grew past its budget");
    // The alias pages' overview body (the data-layout trio, the slices
    // field-path law, the format-specs knob table, the Show-trait and
    // Result-main laws, the builtin slice `==` and the escapes list, the
    // diagnostics-registry blocks, the mutability and drop-hook sections,
    // the lint rows, the widening-law section the widening landing added
    // to the type-system reference) on both faces (spec-alias measures
    // 54.24, spec-zh-alias 55.72 — the spec fragment grew from the
    // previous 50.78/51.91 recording across the widening landing's
    // type-system sections and their zh twins).
    assert.ok(gzipKb("spec-alias") < 56, "spec-alias grew past its budget");
    assert.ok(gzipKb("spec-zh-alias") < 58, "spec-zh-alias grew past its budget");
    // The /std index: the page's copy and the unit cards' frame — the unit
    // bodies live on their own pages below. The generated reference's
    // growth lands on the unit chunks, not here; raise when the index copy
    // grows.
    assert.ok(gzipKb("std") < 56, "std grew past its budget");
    // The std units' shared copy layer (STD_UNIT_PAGES_COPY, generated):
    // every /std/<unit> page registers it beside STD_UNIT_COPY. codec,
    // crypto, io, securerandom and unicode joined since the < 8 recording,
    // then decimal and linalg (8.60 at 52 units), then canvas and
    // fill40b's log, lru and xml (measures 9.50 at 56 units).
    assert.ok(gzipKb("std-unit-copy") < 10, "std-unit-copy grew past its budget");
    // The std units' generated reference pages: one route chunk per unit,
    // each carrying that unit's generated body — rho doc's API data (the
    // signatures and `///` doc comments, law docs included) plus the
    // unit's complete highlighted source. They are lazy chunks (one
    // fetched per unit page visit); the total is what the whole reference
    // costs to publish, and each unit's ceiling is what one visit pays for
    // it. Both are tripwire ceilings, not goals: raise them when the
    // library's docs or sources grow.
    const unitChunks = new Map();
    let unitChunkTotal = 0;
    for (const name of readdirSync(assets)) {
      const match = /^unit-([a-z0-9]+)-[A-Za-z0-9_-]+\.js$/.exec(name);
      if (match === null) continue;
      const kb = gzipSync(readFileSync(join(assets, name))).length / 1024;
      unitChunks.set(match[1], kb);
      unitChunkTotal += kb;
    }
    assert.equal(unitChunks.size, STD_UNITS.length, "every std unit carries its own route chunk");
    for (const unit of STD_UNITS) {
      assert.ok(unitChunks.has(unit), `no route chunk for the std/${unit} unit`);
    }
    // The 56-unit reference total with every unit's documented members
    // (measures 920.88). Five units joined since the 45-unit recording
    // (codec, crypto, io, securerandom, unicode), then decimal and linalg,
    // and the lint landing moved 43 units' examples into their header runs
    // — the header fences render on the unit pages, so the unit chunks
    // gained what the api page's per-item tables dropped (874.60 at 52
    // units); canvas plus fill40b's log, lru and xml bring four more unit
    // chunks (canvas 8.37, log 12.58, lru 9.10, xml 11.99).
    assert.ok(
      unitChunkTotal < 960,
      `the std unit chunks grew past their budget (${unitChunkTotal.toFixed(2)})`,
    );
    for (const [unit, ceiling] of [
      // Per-unit ceilings for the reference's heaviest payloads (tripwires,
      // not goals — a unit's chunk is its generated body plus its full
      // highlighted source; raise when the unit's docs or source grow).
      // geom: the drawing surface's source with its coverage/stroking docs.
      ["geom", 34],
      // nn: the training half's source and docs.
      ["nn", 29],
      // text: the string library's source, its law paragraphs and
      // boilerplate fns; the lint landing moved its examples into the
      // header run, growing the rendered body (measures 45.97).
      ["text", 48],
      // unicode: the property/escape tables and the header-run examples of
      // the lint landing (measures 41.01).
      ["unicode", 44],
      // linalg: the vector/matrix/quaternion surface's source, its header
      // laws and the WebGL upload-order docs (measures 40.46).
      ["linalg", 44],
      // inflate: the decompressor's source and docs.
      ["inflate", 22],
      // json: the parser/writer surface with its law docs, serializeText
      // and obj included; the ToJson/FromJson landing added the
      // synthesized-machinery docs (measures 35.48).
      ["json", 38],
      // regex: the pattern engine's source and docs; the inline-enums
      // landing moved its cells onto Slot/Cell, growing the highlighted
      // source the chunk carries (measures 23.01).
      ["regex", 24],
      // math: the integer-scalar family with its clamp/abs/round law docs
      // (measures 27.38).
      ["math", 29],
    ]) {
      assert.ok(
        unitChunks.get(unit) < ceiling,
        `std/${unit}'s chunk grew past its budget (${unitChunks.get(unit)?.toFixed(2)})`,
      );
    }
    // The api page's route chunk: the generated reference body — every
    // unit's signatures, `///` doc runs and the doc-fence playground links
    // (each with its percent-encoded `?code=` href in the body this chunk
    // carries) — the payload the page renders, every documented member
    // included; decimal and linalg's reference tables and fences joined
    // since the < 142 recording (measured 154.56), then prim3's
    // builtin-primitive registry docs (the Weak.new/upgrade, f64/f32
    // .fromBits and string.fromBytes twins' doc runs) and canvas plus
    // fill40b's log/lru/xml fences joined (measures 160.09). Raise when the
    // documented surface grows.
    assert.ok(gzipKb("api") < 168, "api grew past its budget");
    // The benchmarks page: its route chunk carries the page's copy
    // dictionary plus the bench.json payload (the generated body HTML, the
    // kernel numbers, the machine record and the recorded method text) and
    // the live bench's markup, methodology prose, bilingual copy, engine,
    // and bench.json's `live` block — the lab's rho kernel sources embedded
    // byte for byte, both sizes, plus the SIMD variant: the data the
    // in-browser compile and the checksum gate run on. The compiler still
    // loads separately, and the timings worker is its own lazy file. The
    // budget tracks the payload, not a byte goal; raise when the bench
    // payload grows.
    assert.ok(gzipKb("bench") < 48, "bench grew past its budget");
    // The changelog is the one chunk that grows by definition: every
    // release-note bullet (bilingual) rides it. The compiler.js budget
    // below is the one that stays pinned; this one tracks the release
    // notes and re-tightens when Unreleased consolidates into the next
    // version's section.
    assert.ok(gzipKb("changelog") < 182, "changelog grew past its budget");
    // The interop page: its engine, copy, and the `?code=` hrefs of its
    // cards (the vite-project trio's whole three-file build opens through
    // them) riding the page body in the route chunk.
    assert.ok(gzipKb("interop") < 36, "interop grew past its budget");
    // The bilingual bodies (the spec, spec/style and changelog language
    // swap): each zh body rides its own lazily imported chunk — fetched on
    // the first switch, never bundled into the English page chunks above —
    // and the dynamic import pulls in vite's tiny preload helper. Each zh
    // chunk tracks its English counterpart the same way the changelog zh
    // chunk tracks the release notes.
    assert.ok(gzipKb("preload-helper") < 2, "preload-helper grew past its budget");
    // The zh spec overview: the mirror of the English sections plus the
    // same build-time playground links (bilingual parity covers the
    // affordances).
    assert.ok(gzipKb("spec-zh") < 76, "spec-zh grew past its budget");
    // The style page's zh body (the zh mirror of spec/zh/style.md).
    assert.ok(gzipKb("spec-style-zh") < 10, "spec-style-zh grew past its budget");
    // The zh release notes: the positional mirror of CHANGELOG.zh.md.
    assert.ok(gzipKb("changelog-zh") < 188, "changelog-zh grew past its budget");
    // The playground: CodeMirror 6, the language services shared with the
    // LSP, the completion popup, hover, squiggles, rename, quick fixes, the
    // multi-file tab strip, the exports panel, the module readout, the
    // media view (the PPM/PGM parser, the WAV walk, the canvas/audio
    // renderers) and the stdin strip's file affordances — the honest cost
    // of the editor; the example payload rides its own chunk below. Raise
    // when a playground affordance grows.
    assert.ok(gzipKb("playground") < 328, "playground grew past its budget");
    // The playground's example payload: every examples/*.rho as data for
    // the Explorer's examples tree (the one consumer of the whole set),
    // plus the shipped example projects (examples/projects/*/rho.toml,
    // loaded through the real manifest walk) with every module's source —
    // the multi-file programs the tree opens and the Tests tab runs. Raise
    // when an example joins the gallery or a project ships; the margin
    // stays a few percent over the measurement, not byte golfing.
    assert.ok(gzipKb("playground-examples") < 72, "playground-examples grew past its budget");
    // The playground's embedded std sources: every std unit's source as one
    // generated module (app/data/generated/std-sources.ts), imported
    // dynamically by the engine and so riding its own chunk — fetched once,
    // on the first std import a program declares, never on a std-free
    // visit, and kept strictly out of compiler.js (the sources are data the
    // compiler parses in the browser, not compiler code). It grows with the
    // library: codec, crypto, io, securerandom and unicode joined since the
    // < 380 recording, then decimal and linalg, and the lint landing moved
    // 43 units' examples into their header runs (465.69 at 52 units);
    // canvas plus fill40b's log, lru and xml bring the embedded sources to
    // 56 units (measures 488.95); webaudio joins as the 57th unit and the
    // image-kernels landing (ten new kernels) plus the narrow-types
    // migration (eleven units re-spelled off the retired unsigned method
    // family) push the source to 500.75 measured.
    assert.ok(gzipKb("std-sources") < 520, "std-sources grew past its budget");

    // -- The workers and the compiler. --
    // The run worker: one compiled module per message (main and export
    // calls), terminated at the page's time limit; the SIMD feature detect
    // rides the host shim it imports (the validate probe, the named
    // RhoSimdUnsupported error, the validate-before-instantiate gate), the
    // clock landing added the rho_clock extern group the site's run paths
    // merge (measured 5.35), the canvas landing added the rho_canvas group
    // beside it (measures 7.18), and the webaudio landing added the
    // rho_webaudio group — the three host groups the run paths now merge
    // (measures 9.00).
    assert.ok(gzipKb("run-worker") < 10, "run-worker grew past its budget");
    // The interop worker: one boundary call per message.
    assert.ok(gzipKb("interop-worker") < 5, "interop-worker grew past its budget");
    // The live-bench worker (the /bench page's in-browser comparison): the
    // timed protocol plus the JavaScript twins it runs; the wasm arrives
    // compiled (the page compiles through the shared compiler.js) and the
    // worker's compiler import tree-shakes down to the host shim it
    // instantiates with.
    assert.ok(gzipKb("live-worker") < 7, "live-worker grew past its budget");
    // The compiler: one lazily loaded esbuild bundle. Its budget history
    // lives in the compiler package's own suite; here it only asserts the
    // site still ships it whole and separate — exports narrowed to the
    // names the pages actually read (the language services' `check`
    // included), so nothing dead loads by URL.
    assert.ok(gzipKb("compiler") < 266, "compiler.js grew past its budget");
    // The search index: one entry per page and per id'd section, one entry
    // per documented std item (title, root-relative URL with anchor, page
    // label, a prose snippet — code blocks excluded), read back from the
    // prerendered pages at build time, every documented std item included
    // (measured 74.61 before the cookbook and the FAQ joined the docs
    // section; their page entries and 14 recipe/trap sections measured
    // 82.37; decimal and linalg's documented items joined at 90.17; the
    // migration guides and the cheat sheet joined after, with their 8
    // sections, at 90.4; prim3's builtin-primitive registry docs — the
    // Weak.new/upgrade and fromBits/fromBytes twins' doc runs on the api
    // and unit pages — bring the index to 95.80). Raise when pages,
    // sections or documented items grow.
    const searchIndex = gzipSync(readFileSync(join(DIST, "search-index.json"))).length / 1024;
    assert.ok(searchIndex < 102, `search-index.json grew past its budget (${searchIndex.toFixed(2)})`);
    // The stylesheet: one file for every page — the design system's token
    // layer (the type and spacing scales, the semantic aliases, the light
    // palette as --lw-* primitives), the chrome (grouped nav, search
    // dialog, theme), every page's engine styles (cards, the playground's
    // editor and input strips, the live bench's variant fieldset and
    // status cells, the media view and the stdin strip), wrapping at phone
    // width. Raise when a pass adds styles.
    const css = gzipSync(readFileSync(join(DIST, "assets", "site.css"))).length / 1024;
  assert.ok(css < 36, `site.css grew past its budget (${css.toFixed(2)})`);
  });
});

describe("the live bench: rho vs JavaScript, in your browser", () => {
  const REPO = join(SITE, "..", "..");
  const LAB = join(REPO, "lab");

  /** The live block prepare.mjs generated into bench.json. */
  const bench = JSON.parse(readFileSync(join(SITE, "app", "data", "generated", "bench.json"), "utf8"));
  const live = bench.live;
  const baseline = JSON.parse(readFileSync(join(LAB, "results", "baseline.json"), "utf8"));

  /** The signed-i64 reading of a rho run's `checksum <integer>` stdout. */
  const rhoChecksum = async (source) => {
    const compiled = compiler.compile(source);
    assert.equal(compiled.ok, true, `the live bench's rho source must compile: ${source.slice(0, 60)}…`);
    let printed = "";
    const instance = await compiler.instantiateRho(compiled.wasm.slice(), (text) => {
      printed += text;
    });
    instance.exports.main();
    const match = /^checksum (-?\d+)\n?$/.exec(printed);
    assert.ok(match !== null, `the kernel printed no checksum line: ${JSON.stringify(printed.slice(0, 80))}`);
    assert.equal(instance.exports.__rho_live_objects(), 0, "the kernel run must be leak-free");
    return match[1];
  };

  it("bench.json's live block carries the lab's kernels, sources and pins, verbatim", () => {
    assert.ok(Array.isArray(live?.kernels) && live.kernels.length >= 4, "the live block lists the kernels");
    assert.deepEqual(
      live.kernels.map((kernel) => kernel.name),
      LAB_KERNELS.map((kernel) => kernel.name),
      "the live block lists exactly the lab registry's kernels, in order",
    );
    const registry = new Map(LAB_KERNELS.map((kernel) => [kernel.name, kernel]));
    for (const kernel of live.kernels) {
      const recorded = baseline.kernels[kernel.name];
      const entry = registry.get(kernel.name);
      assert.equal(
        kernel.sources.default,
        readFileSync(join(LAB, "kernels", `${kernel.name}.rho`), "utf8"),
        `${kernel.name}: the embedded default source is not the lab's kernel file, byte for byte`,
      );
      assert.equal(
        kernel.sources.small,
        applySmallSizes(kernel.sources.default, entry),
        `${kernel.name}: the small source must be the lab's own size rewrite of the default one`,
      );
      assert.equal(kernel.checksumDefault, recorded.checksums.default, `${kernel.name}: default checksum pin drifted`);
      assert.equal(kernel.checksumSmall, recorded.checksums.small, `${kernel.name}: small checksum pin drifted`);
      assert.equal(kernel.ratioJsLab, recorded.ratio_js, `${kernel.name}: the lab ratio reference drifted`);
      assert.deepEqual(kernel.default, entry.defaults, `${kernel.name}: the timed sizes must be the lab registry's DEFAULT set`);
      assert.deepEqual(kernel.small, entry.small, `${kernel.name}: the gate sizes must be the lab registry's SMALL set`);
      assert.deepEqual(kernel.sizeKeys, entry.sizeKeys, `${kernel.name}: the argument order must be the registry's`);
    }
    // The SIMD variant: fir carries it, the others say no — the page's copy
    // layer carries the per-kernel honesty sentence, naming each kernel and
    // the reason its variant does not exist.
    const byName = new Map(live.kernels.map((kernel) => [kernel.name, kernel]));
    assert.equal(byName.get("fir").simd, true, "fir must carry the SIMD variant");
    for (const lang of ["en", "zh"]) {
      const nosimd = BENCH_COPY[lang]["live.nosimd"];
      assert.ok(typeof nosimd === "string" && nosimd !== "", `the ${lang} copy explains the missing SIMD variants`);
      for (const name of ["mandel", "luma", "fnv"]) {
        assert.equal(byName.get(name).simd, false, `${name} carries no SIMD variant and must say so`);
        assert.ok(nosimd.includes(`<code>${name}</code>`), `the ${lang} no-SIMD note names ${name}`);
      }
    }
    assert.equal(
      byName.get("fir").simdSources.default,
      readFileSync(join(LAB, "kernels", "fir-simd.rho"), "utf8"),
      "fir's embedded SIMD source is not the lab's fir-simd.rho, byte for byte",
    );
    assert.equal(
      byName.get("fir").simdSources.small,
      applySmallSizes(byName.get("fir").simdSources.default, registry.get("fir")),
      "fir's SIMD small source must be the lab's own size rewrite",
    );
  });

  it("the JavaScript twins reproduce the lab's small checksums, scalar and SIMD", async () => {
    const { TWINS, checksumString } = await import(pathToFileURL(join(SITE, "src", "assets", "bench-kernels.ts")).href);
    for (const kernel of live.kernels) {
      const twins = TWINS[kernel.name];
      assert.ok(twins !== undefined, `no JavaScript twin for '${kernel.name}'`);
      const args = kernel.sizeKeys.map((key) => kernel.small[key]);
      const got = checksumString(twins.scalar(args));
      assert.equal(got, kernel.checksumSmall, `${kernel.name}: the scalar twin's small checksum drifted from the lab's`);
      if (kernel.simd) {
        assert.ok(twins.simd !== undefined, "fir must carry a SIMD twin");
        const gotSimd = checksumString(twins.simd(args));
        assert.equal(gotSimd, kernel.checksumSmall, "fir's SIMD twin must match the scalar checksum bit for bit");
      }
    }
  });

  it("the embedded rho sources reproduce the lab's checksums through the real compiler", async () => {
    for (const kernel of live.kernels) {
      assert.equal(await rhoChecksum(kernel.sources.small), kernel.checksumSmall, `${kernel.name}: scalar small`);
      if (kernel.simd) {
        assert.equal(
          await rhoChecksum(kernel.simdSources.small),
          kernel.checksumSmall,
          `${kernel.name}: the SIMD variant's checksum must equal the scalar's, bit for bit`,
        );
      }
    }
  });

  it("the worker protocol gates before timing and reports medians, through the browser's own code path", async () => {
    const { runLiveBench } = await import(pathToFileURL(join(SITE, "src", "assets", "live-worker.ts")).href);
    const { TWINS } = await import(pathToFileURL(join(SITE, "src", "assets", "bench-kernels.ts")).href);
    assert.ok(TWINS !== undefined, "the twins table must load under Node's type stripping");

    const compile = (source) => {
      const compiled = compiler.compile(source);
      assert.equal(compiled.ok, true, `the live bench source must compile: ${compiled.diagnostics.map((d) => d.message).join("; ")}`);
      return compiled.wasm;
    };
    const kernels = live.kernels.map((kernel) => ({
      name: kernel.name,
      sizeKeys: kernel.sizeKeys,
      small: kernel.small,
      timed: kernel.small, // the small set for a seconds-long test run
      checksumSmall: kernel.checksumSmall,
      checksumTimed: kernel.checksumSmall,
      wasm: compile(kernel.sources.small),
      wasmSmall: compile(kernel.sources.small),
      ...(kernel.simd ? { simd: { wasm: compile(kernel.simdSources.small), wasmSmall: compile(kernel.simdSources.small) } } : {}),
    }));

    const messages = [];
    await runLiveBench(
      { id: 0, kernels, variants: "both", warmups: 1, timedRuns: 4, minRuns: 2, budgetMs: 1200 },
      (message) => messages.push(message),
    );

    const results = messages.filter((message) => message.type === "result");
    const expectedKeys = live.kernels.flatMap((kernel) => [
      `${kernel.name}/scalar`,
      ...(kernel.simd ? [`${kernel.name}/simd`] : []),
    ]);
    assert.deepEqual(
      results.map((message) => `${message.result.name}/${message.result.variant}`),
      expectedKeys,
      "one result row per requested kernel/variant, in request order",
    );
    for (const message of results) {
      const { name, variant, rho, js, ratio } = message.result;
      assert.equal(rho.ok, true, `${name}/${variant}: rho must pass the gate and time (rho: ${rho.error ?? "ok"})`);
      assert.equal(js.ok, true, `${name}/${variant}: the twin must pass the gate and time (js: ${js.error ?? "ok"})`);
      assert.ok(rho.timing.runs >= 2 && rho.timing.runs <= 4, `${name}/${variant}: the run count respects the knobs`);
      assert.ok(rho.timing.p25Ms <= rho.timing.medianMs && rho.timing.medianMs <= rho.timing.p75Ms, `${name}/${variant}: the quartiles bracket the median`);
      assert.ok(ratio > 0 && Number.isFinite(ratio), `${name}/${variant}: the ratio is a positive finite number`);
      assert.ok(Math.abs(ratio - rho.timing.medianMs / js.timing.medianMs) < 1e-9, `${name}/${variant}: the ratio is rho ÷ JS by median`);
    }
    // Progress walks each pair gate → timed rho → timed js before its result.
    for (const message of results) {
      const { name, variant } = message.result;
      const at = (phase) =>
        messages.findIndex(
          (entry) => entry.type === "progress" && entry.name === name && entry.variant === variant && entry.phase === phase,
        );
      const gateAt = at("gate");
      const rhoAt = at("timed-rho");
      const jsAt = at("timed-js");
      const resultAt = messages.indexOf(message);
      assert.ok(gateAt !== -1 && rhoAt > gateAt && jsAt > rhoAt && resultAt > jsAt, `${name}/${variant}: progress precedes its result in phase order`);
    }
    assert.equal(messages[messages.length - 1].type, "done", "the run ends with done");
  });

  it("the worker protocol refuses to time a kernel whose gate checksum diverges", async () => {
    const { runLiveBench } = await import(pathToFileURL(join(SITE, "src", "assets", "live-worker.ts")).href);
    const compiled = compiler.compile(live.kernels[0].sources.small);
    assert.equal(compiled.ok, true, "the mandel source compiles");
    const messages = [];
    await runLiveBench(
      {
        id: 0,
        kernels: [
          {
            name: live.kernels[0].name,
            sizeKeys: live.kernels[0].sizeKeys,
            small: live.kernels[0].small,
            timed: live.kernels[0].small,
            checksumSmall: "1", // a corrupt pin: nothing may be timed past it
            checksumTimed: "1",
            wasm: compiled.wasm,
            wasmSmall: compiled.wasm,
          },
        ],
        variants: "scalar",
        warmups: 0,
        timedRuns: 4,
        minRuns: 2,
        budgetMs: 1000,
      },
      (message) => messages.push(message),
    );
    const result = messages.find((message) => message.type === "result").result;
    assert.equal(result.rho.ok, false, "rho must fail the gate on a corrupt pin");
    assert.equal(result.js.ok, false, "the twin must fail the gate on a corrupt pin");
    assert.equal(result.rho.stage, "gate", "the failure stage is the gate");
    assert.match(result.rho.error, /printed (\d+), the lab recorded 1/, "the error names both checksums");
    assert.equal(result.ratio, undefined, "a gated-out row carries no ratio");
    assert.ok(!messages.some((message) => message.type === "progress" && message.phase !== "gate"), "no timing progress past a failed gate");
  });

  it("the live bench section prerenders honestly: rows, lab references and the method", () => {
    const page = readFileSync(join(DIST, "bench", "index.html"), "utf8");
    // The live section contains no nested <section>, so the first close ends it.
    const liveSection = /<section class="lab-block live-block" id="live">[\s\S]*?<\/section>/.exec(page);
    assert.ok(liveSection !== null, "the live section ships in the page body");
    const rows = [...page.matchAll(/<tr data-live-kernel="([a-z0-9]+)" data-live-variant="(scalar|simd)"[^>]*>([\s\S]*?)<\/tr>/g)];
    assert.equal(rows.length, 5, "four scalar rows plus fir's SIMD row");
    assert.deepEqual(
      rows.map((row) => `${row[1]}/${row[2]}`),
      ["mandel/scalar", "fir/scalar", "fir/simd", "luma/scalar", "fnv/scalar"],
      "the idle rows are prerendered in registry order, SIMD under fir",
    );
    for (const [, name, variant, body] of rows) {
      const kernel = live.kernels.find((entry) => entry.name === name);
      const labCell = /<td class="num" data-field="lab">([0-9.]+)×<\/td>/.exec(body);
      assert.ok(labCell !== null, `${name}/${variant}: the lab reference cell prerenders`);
      assert.equal(
        Number(labCell[1]),
        kernel.ratioJsLab,
        `${name}/${variant}: the lab reference equals the recorded ratio`,
      );
      assert.ok(/data-field="rho">—<\/td>/.test(body), `${name}/${variant}: the live cells idle at an em dash`);
    }
    for (const key of ["live.method.title", "live.prose.title", "live.nosimd", "live.legend", "live.simd.unsupported"]) {
      assert.ok(
        page.includes(`data-i18n${key === "live.nosimd" || key === "live.legend" ? "-html" : ""}="${key}"`),
        `the page carries the ${key} copy`,
      );
    }
    // The variant radios: three states, the SIMD-including one default.
    assert.ok(/name="bench-live-variant" value="both" checked/.test(page), "the default mode runs both variants");
    assert.ok(/id="bench-live-cancel"[^>]*hidden/.test(page), "the Cancel button ships hidden until a run starts");
  });
});

describe("website in a real browser", () => {
  const executable = findBrowser();
  const skip = executable === undefined ? "no Chrome or Chromium found (set RHO_BROWSER)" : false;
  let browser;
  let server;

  before(async () => {
    if (executable === undefined) return;
    browser = await launchBrowser(executable);
    server = await startStaticServer(DIST);
  });

  after(async () => {
    await browser?.close();
    await server?.close();
  });

  /** The documented result a card badge shows: `→ N` from the card's `data-expect`. */
  const badgeExpect = (badge) => badge.replace(/^→ /, "");

  it("guide page: every card compiles and runs in the browser and returns its documented result", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/docs/guide/?selftest=1` });
    try {
      const report = await page.selftest(120000);
      // Every card the guide page teaches runs in the browser: example
      // cards compile their own file, project cards compile a directory as
      // one project (main.rho + geometry.rho, like the CLI compiles a
      // directory), and test cards run std/test.rho's Suite through
      // data-needs. Raise the count when the guide teaches a new card.
      assert.equal(report.cards.length, 43, "every guide card runs");
      for (const card of report.cards) {
        assert.equal(card.state, "done", `${card.name}: ${card.output}`);
        const want = badgeExpect(card.expect);
        assert.ok(
          card.output.includes(`main() → ${want}`),
          `${card.name}: expected main() → ${want}, got ${card.output}`,
        );
      }
      // The language switch translates the page's prose end to end — head,
      // section headings and body paragraphs — while the programs and the
      // cards' file names stay. Switching back restores the English.
      await page.click(".lang-btn[data-lang-choice='zh']");
      await page.waitFor("document.documentElement.lang === 'zh-CN'");
      assert.equal(
        await page.evaluate("document.querySelector('#variables h2').textContent"),
        "变量与类型",
        "the first section's heading does not read Chinese",
      );
      assert.match(
        await page.evaluate("document.querySelector('#variables h2 + p').textContent"),
        /绑定一个名字就不再变/,
        "the first section's body does not read Chinese",
      );
      assert.match(
        await page.evaluate("document.querySelector('.page-head .lede').textContent"),
        /小节把语言逐层拆开/,
        "the guide lede does not read Chinese",
      );
      assert.equal(
        await page.evaluate("document.querySelector('#variables .name').textContent"),
        "variables.rho",
        "the card's file name must stay",
      );
      await page.click(".lang-btn[data-lang-choice='en']");
      await page.waitFor("document.documentElement.lang === 'en'");
      assert.equal(
        await page.evaluate("document.querySelector('#variables h2').textContent"),
        "Variables and types",
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("examples page: every example runs and returns the value its badge documents", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/docs/examples/?selftest=1` });
    try {
      const report = await page.selftest(120000);
      assert.equal(report.cards.length, playgroundExamples.length, "every example is on the page");
      for (const card of report.cards) {
        assert.equal(card.state, "done", `${card.name}: ${card.output}`);
        assert.ok(
          examples.has(card.name),
          `the gallery shows '${card.name}', which is not in examples/`,
        );
        assert.notEqual(badgeExpect(card.expect), "", `${card.name}: the card documents no result`);
      }
      // The run's value node must equal the value the page documents: each
      // card states its result in the `data-expect` attribute (the badge the
      // build rendered from it), and the browser run of the example must
      // return exactly that.
      const runs = await page.evaluate(
        "[...document.querySelectorAll('[data-example]')].map((card) => [card.dataset.example, card.dataset.expect ?? null, card.querySelector('.run-output .value')?.textContent ?? null])",
      );
      assert.equal(runs.length, report.cards.length, "every gallery card's strip rendered");
      for (const [file, expect, value] of runs) {
        assert.ok(expect !== null && expect !== "", `${file}: the card states no data-expect`);
        assert.equal(
          value,
          `main() → ${expect}`,
          `${file}: the run returned '${value}', the card documents '${expect}'`,
        );
      }
      // The gallery headings carry the example titles, localized by the switch.
      const titles = await page.evaluate(
        "[...document.querySelectorAll('[data-example-title]')].map((node) => [node.dataset.exampleTitle, node.textContent])",
      );
      assert.equal(titles.length, playgroundExamples.length);
      assert.ok(titles.some(([, text]) => text === "Fibonacci"), "the English titles are shown");
      // Every card sits inside a themed group section's grid: a card that
      // escapes its section (it has happened) renders as a stray block
      // between groups and loses its grid place.
      const stray = await page.evaluate(
        "[...document.querySelectorAll('.example-entry')].filter((entry) => entry.closest('section.examples-group') === null || entry.closest('.examples-grid') === null).map((entry) => entry.querySelector('[data-example]')?.dataset.example)",
      );
      assert.deepEqual(stray, [], "every example card lives in a group section's grid");
      await page.click(".lang-btn[data-lang-choice='zh']");
      await page.waitFor("document.documentElement.lang === 'zh-CN'");
      const zhTitles = await page.evaluate(
        "[...document.querySelectorAll('[data-example-title]')].map((node) => [node.dataset.exampleTitle, node.textContent])",
      );
      assert.ok(
        zhTitles.some(([file, text]) => file === "01-fibonacci.rho" && text === "斐波那契"),
        "the Chinese titles replace the English ones",
      );
      // Every title the switch lands on must differ from the file's English
      // header title — a missing (English-fallback) entry reads exactly as
      // the pre-switch heading, the leak this guard exists for.
      for (const [file, text] of zhTitles) {
        assert.notEqual(
          text,
          examples.get(file).title,
          `the zh view keeps the English title for '${file}' — add its entry to example-titles.ts`,
        );
      }
      // The prose swaps with the titles: group heading and lede.
      assert.match(
        await page.evaluate("document.querySelector('section.examples-group h2').textContent"),
        /第一步/,
      );
      assert.match(
        await page.evaluate("document.querySelector('section.examples-group h2 + p').textContent"),
        /最短导览/,
      );
      await page.click(".lang-btn[data-lang-choice='en']");
      await page.waitFor("document.documentElement.lang === 'en'");
      assert.equal(
        await page.evaluate("document.querySelector('section.examples-group h2').textContent"),
        "First steps",
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("std page: the four flagship cards compile against the real units and return their results", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/std/?selftest=1` });
    try {
      const report = await page.selftest(120000);
      assert.equal(report.cards.length, 4, "one runnable card per flagship unit");
      for (const card of report.cards) {
        assert.equal(card.state, "done", `${card.name}: ${card.output}`);
        const want = badgeExpect(card.expect);
        assert.ok(
          card.output.includes(`main() → ${want}`),
          `${card.name}: expected main() → ${want}, got ${card.output}`,
        );
      }
      // The units: one card per unit, each card a relative link to the
      // unit's own generated page, and the language switch swaps the unit
      // taglines on the cards.
      const cards = await page.evaluate(
        "[...document.querySelectorAll('.std-units-index .std-unit-card')].map((a) => [a.getAttribute('href'), a.querySelector('.std-unit-card-name')?.textContent])",
      );
      assert.equal(cards.length, 57, "one card per std unit");
      const jsonCard = cards.find(([, name]) => name === "json");
      assert.equal(jsonCard?.[0], "json/", "a unit card links the unit's own page relatively");
      await page.click(".lang-btn[data-lang-choice='zh']");
      await page.waitFor("document.documentElement.lang === 'zh-CN'");
      const zhTagline = await page.evaluate(
        "document.querySelector('[data-std-unit=\"json\"]').textContent",
      );
      assert.match(zhTagline, /JSON 解析器/, "the Chinese tagline replaces the generated English one");
      // Every unit's tagline lands in Chinese — one stale or English
      // fallback would leave a card untranslated mid-page.
      const zhTaglines = await page.evaluate(
        "[...document.querySelectorAll('[data-std-unit]')].map((node) => node.textContent)",
      );
      assert.equal(zhTaglines.length, 57, "every unit card shows a tagline");
      for (const tagline of zhTaglines) {
        assert.match(tagline, /\p{Script=Han}/u, `a unit tagline stayed English: ${tagline}`);
      }
      // The page's own prose swaps too (the lede names no unit count — the
      // cards are the count, and a new unit must not stale the prose).
      assert.match(
        await page.evaluate("document.querySelector('.page-head .lede').textContent"),
        /生产级 rho 单元/,
        "the std page lede does not read Chinese",
      );
      await page.click(".lang-btn[data-lang-choice='en']");
      await page.waitFor("document.documentElement.lang === 'en'");
      assert.equal(
        await page.evaluate("document.querySelector('[data-std-unit=\"json\"]').textContent"),
        STD_COPY.en["std.unit.json"],
        "switching back restores the English tagline",
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("std unit page: json's generated reference is complete, the source opens, and the switch translates the chrome", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/std/json/` });
    try {
      await page.waitFor("document.documentElement.dataset.i18nReady === 'true'");
      // The page is the unit's own: its title, its tagline, one anchored
      // entry per pub fn the source declares.
      assert.match(await page.evaluate("document.title"), /^std\/json — /);
      const fnCount = [...readFileSync(join(SITE, "..", "..", "std", "json.rho"), "utf8").matchAll(/^pub fn ([A-Za-z_][A-Za-z0-9_]*)(?=[[(])/gm)].length;
      const pageFnIds = await page.evaluate(
        "[...document.querySelectorAll('.api-item[id^=\"fn-\"]')].map((item) => item.id)",
      );
      assert.equal(pageFnIds.length, fnCount, "one anchored entry per pub fn of the source");
      assert.ok(
        pageFnIds.includes("fn-parse") && pageFnIds.includes("fn-serialize"),
        "the unit's headline functions carry their entries",
      );
      assert.match(
        await page.evaluate("document.querySelector('#fn-parse .api-sign').textContent"),
        /pub fn parse\(/,
        "the parse entry carries the generated signature",
      );
      assert.ok(
        (await page.evaluate("document.querySelector('#fn-parse .api-doc')?.textContent")) !== null,
        "the parse entry carries its doc comment",
      );
      // The sticky TOC anchors at the sections the page carries (json has
      // the module doc intro, then functions and types, no impls; the
      // source panel is always there), and its second level links every
      // documented item on the page, in the order the sections render them.
      const tocHrefs = await page.evaluate(
        "[...document.querySelectorAll('.std-unit-toc .toc-group > a')].map((a) => a.getAttribute('href'))",
      );
      assert.deepEqual(tocHrefs, ["#module", "#functions", "#types", "#source"]);
      const tocItemHrefs = await page.evaluate(
        "[...document.querySelectorAll('.std-unit-toc .toc-items a')].map((a) => a.getAttribute('href'))",
      );
      const itemIds = await page.evaluate(
        "[...document.querySelectorAll('.api-item')].map((item) => `#${item.id}`)",
      );
      assert.deepEqual(
        tocItemHrefs,
        itemIds,
        "the toc's second level must link every documented item, in order",
      );
      for (const id of ["functions", "types", "source"]) {
        assert.notEqual(
          await page.evaluate(`document.getElementById(${JSON.stringify(id)})`),
          null,
          `the ${id} section is on the page`,
        );
      }
      // The source panel is collapsed until opened, then shows the unit's
      // real source — the exact text the reference was generated from.
      assert.equal(await page.evaluate("document.querySelector('.std-src').open"), false);
      await page.evaluate("document.querySelector('.std-src').setAttribute('open', '')");
      // The opened panel is the unit's own source, byte for byte: the
      // version line and the module doc run the file actually carries (the
      // version moves when the unit's API moves; the panel follows it).
      const jsonSource = readFileSync(join(SITE, "..", "..", "std", "json.rho"), "utf8");
      assert.equal(
        await page.evaluate("document.querySelector('.std-src-code code').textContent.slice(0, 160)"),
        jsonSource.slice(0, 160),
        "the opened source panel shows the unit's own source",
      );
      // The switch translates the page's frame and labels; the generated
      // API text stays English, as the api page's note promises.
      await page.click(".lang-btn[data-lang-choice='zh']");
      await page.waitFor("document.documentElement.lang === 'zh-CN'");
      assert.match(
        await page.evaluate("document.querySelector('.page-head .lede').textContent"),
        /JSON 解析器/,
        "the tagline does not read Chinese",
      );
      assert.match(
        await page.evaluate("document.querySelector('.std-unit-meta').textContent"),
        /个 pub 函数/,
        "the counts line does not read Chinese",
      );
      assert.equal(
        await page.evaluate("document.querySelector('#functions h2').textContent"),
        "函数",
        "the functions heading does not read Chinese",
      );
      assert.match(
        await page.evaluate("document.querySelector('#functions .api-sign').textContent"),
        /pub fn /,
        "the signatures must stay English",
      );
      // The back link reaches the index relatively, and the sibling row
      // carries the manifest-order neighbors (json's prev is iter since the
      // iter unit joined between ini and json; next is linalg since the
      // linalg unit joined between json and math).
      assert.equal(
        await page.evaluate(
          "document.querySelector('.actions a[data-i18n=\"std-unit.back\"]').getAttribute('href')",
        ),
        "../",
        "the back link must reach /std/ relatively",
      );
      assert.deepEqual(
        await page.evaluate(
          "[...document.querySelectorAll('.actions a')].filter((a) => a.getAttribute('href') !== '../' && !a.getAttribute('href').startsWith('#')).map((a) => a.getAttribute('href'))",
        ),
        ["../iter/", "../linalg/"],
        "the sibling links must be json's manifest-order neighbors",
      );
      await page.click(".lang-btn[data-lang-choice='en']");
      await page.waitFor("document.documentElement.lang === 'en'");
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("api page: the switch translates the prose around the tables, and the tables stay English", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/api/` });
    try {
      await page.waitFor("document.documentElement.dataset.i18nReady === 'true'");
      // The generated body: one section per unit plus builtins (the static
      // suite pins the exact set); the translatable prose sits around the
      // tables. 57 units ship now (webaudio35's audio graph joined the
      // canvas-plus-fill40b set the 56-recording pinned).
      assert.equal(
        await page.evaluate("document.querySelectorAll('section.std-unit').length"),
        58,
        "the api page carries one section per unit plus builtins",
      );
      await page.click(".lang-btn[data-lang-choice='zh']");
      await page.waitFor("document.documentElement.lang === 'zh-CN'");
      assert.match(
        await page.evaluate("document.querySelector('.page-head .lede').textContent"),
        /完整 API 参考/,
        "the api lede does not read Chinese",
      );
      assert.equal(
        await page.evaluate(
          "document.querySelector('.page-head .lede').textContent.includes('<code>')",
        ),
        false,
        "the swapped-in lede rendered its markup as literal text",
      );
      assert.match(
        await page.evaluate("document.querySelector('.page-note').textContent"),
        /英文文档注释/,
        "the English-doc-comments note does not read Chinese",
      );
      assert.equal(
        await page.evaluate("document.querySelector('#u-builtins .std-path').textContent"),
        "编译器的内建表格",
      );
      assert.match(
        await page.evaluate("document.querySelector('#u-builtins > .std-desc').textContent"),
        /同一批表格/,
        "the builtins section's lede does not read Chinese",
      );
      // The per-type method headings read "string 的方法" and friends.
      const methodHeads = await page.evaluate(
        "[...document.querySelectorAll('h3.api-methods')].map((h) => h.textContent)",
      );
      assert.ok(methodHeads.length >= 5, `the builtins sections list their type methods (${methodHeads.length})`);
      for (const head of methodHeads) {
        assert.match(head, /的方法/, `a methods heading stayed English: ${head}`);
      }
      // The symbol tables themselves stay English — the note above says so.
      const builtinsTable = await page.evaluate(
        "document.querySelector('#u-builtins .std-table').textContent",
      );
      assert.match(builtinsTable, /fn print\(value\) -> unit/, "the builtins table must stay English");
      const sourceLinks = await page.evaluate(
        "[...document.querySelectorAll('a.std-source')].map((a) => [a.getAttribute('href'), a.textContent])",
      );
      // 57 unit sections, each with its own unit-page link (canvas plus
      // fill40b's log, lru and xml, then webaudio35's audio graph, joined
      // after the 52-recording); builtins ships none.
      assert.equal(sourceLinks.length, 57, "one unit-page link per unit section (builtins ships none)");
      assert.ok(
        sourceLinks.every(([href]) => /^\.\.\/std\/[a-z0-9]+\/$/.test(href)),
        "each unit section links its own generated page relatively",
      );
      assert.ok(
        sourceLinks.every(([, text]) => text === "单元页 ↗"),
        "the generated unit-page links read Chinese",
      );
      await page.click(".lang-btn[data-lang-choice='en']");
      await page.waitFor("document.documentElement.lang === 'en'");
      assert.equal(
        await page.evaluate("document.querySelector('#u-builtins .std-path').textContent"),
        "the compiler's builtin tables",
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("spec page: the overview's cards compile and run, and every outline link lands", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/docs/spec/?selftest=1` });
    try {
      const report = await page.selftest(120000);
      // Five runnable cards since the overview sync: the two originals plus
      // one probe per new section that benefits — simd-f32x4,
      // collection-literals, fn-overloads. The doc and formatter sections
      // carry static cards (shell output, before/after), not runnable ones.
      assert.equal(
        report.cards.length,
        5,
        "the operator-trait, dyn-dispatch, simd-f32x4, collection-literals and fn-overloads cards",
      );
      for (const card of report.cards) {
        assert.equal(card.state, "done", `${card.name}: ${card.output}`);
        const want = badgeExpect(card.expect);
        assert.ok(
          card.output.includes(`main() → ${want}`),
          `${card.name}: expected main() → ${want}, got ${card.output}`,
        );
      }
      // The outline lists the sections and every link lands on its section.
      const outline = await page.evaluate(
        "[...document.querySelectorAll('.spec-outline a')].map((a) => a.getAttribute('href'))",
      );
      // 37 links after the overview sync (26 before): the SIMD and literal
      // sections join 2, function overloads joins 3, documentation joins 4,
      // the formatter joins 5, and Modules and WASI joins with five of its
      // own subsections.
      assert.ok(outline.length >= 30, `the outline lists the sections (got ${outline.length})`);
      for (const href of outline) {
        const id = href.slice(1);
        assert.ok(
          await page.evaluate(`document.getElementById(${JSON.stringify(id)}) !== null`),
          `the outline links '#${id}', which the page does not have`,
        );
      }
      // Every code card carries the copy affordance — the deliberately
      // static ones (the manifest, the pipeline diagram, the formatter's
      // before/after) included; they just have no Run button.
      assert.equal(
        await page.evaluate(
          "[...document.querySelectorAll('figure.code-card')].filter((c) => !c.querySelector('.btn-copy')).length",
        ),
        0,
        "every code card carries a copy button",
      );
      // The language switch translates the chrome and swaps the body
      // region to its Chinese variant — same anchors, translated headings,
      // its own runnable cards. Switching back restores the English body.
      await page.click(".lang-btn[data-lang-choice='zh']");
      await page.waitFor("document.documentElement.lang === 'zh-CN'");
      assert.match(
        await page.evaluate("document.querySelector('.page-head .lede').textContent"),
        /完整总览/,
      );
      // The zh body rides its lazily imported chunk — under a loaded machine
      // the click's own swap may land a tick late; wait for the region the
      // same way the changelog test does before reading its headings.
      await page.waitFor("document.querySelector('#principles h2')?.textContent === '1 · 设计原则'", 30000);
      assert.equal(
        await page.evaluate("document.querySelector('#principles h2').textContent"),
        "1 · 设计原则",
      );
      assert.equal(
        await page.evaluate("document.querySelector('.spec-outline a').textContent"),
        "1 · 设计原则",
      );
      await page.click(".lang-btn[data-lang-choice='en']");
      await page.waitFor("document.documentElement.lang === 'en'");
      assert.equal(
        await page.evaluate("document.querySelector('#principles h2').textContent"),
        "1 · Design principles",
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("spec page: the outline sticks beside the body, and stacks above it at phone width", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/spec/` });
    try {
      await page.waitFor("document.readyState === 'complete'");
      await page.evaluate("window.scrollTo(0, 1400)");
      await page.waitFor("window.scrollY > 1000");
      const stuck = await page.evaluate(
        "(() => { const r = document.querySelector('.spec-outline').getBoundingClientRect(); return r.top >= 80 && r.top < window.innerHeight && r.bottom > 0; })()",
      );
      assert.equal(stuck, true, "the outline must stay beside the body under the topbar");
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }

    const phone = await browser.open({ url: `${server.origin}/spec/`, width: 390, height: 844 });
    try {
      await phone.waitFor("document.readyState === 'complete'");
      const stacked = await phone.evaluate(
        "(() => { const o = document.querySelector('.spec-outline').getBoundingClientRect(); const b = document.querySelector('.spec-body').getBoundingClientRect(); return o.bottom <= b.top + 1; })()",
      );
      assert.equal(stacked, true, "at phone width the outline must stack above the body");
      assert.deepEqual(phone.problems, []);
    } finally {
      await phone.close();
    }
  });

  it("changelog page: one section per release, the TOC links them, and the switch translates the chrome", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/changelog/` });
    try {
      await page.waitFor("document.documentElement.dataset.i18nReady === 'true'");
      const releases = await page.evaluate(
        "[...document.querySelectorAll('.release')].map((r) => [r.id, r.querySelector('.release-version').textContent, (r.querySelector('.release-date') ?? {textContent: ''}).textContent])",
      );
      assert.equal(releases.length, 2, "Unreleased plus the published releases");
      assert.deepEqual(
        releases,
        [
          ["unreleased", "Unreleased", ""],
          ["v0.1.0-2026-12-11", "0.1.0", "2026-12-11"],
        ],
        "the releases render with their versions and dates",
      );
      const toc = await page.evaluate(
        "[...document.querySelectorAll('.changelog-toc a')].map((a) => [a.getAttribute('href'), a.textContent])",
      );
      assert.deepEqual(
        toc.map(([href]) => href),
        releases.map(([id]) => `#${id}`),
      );
      assert.equal(toc[1][1], "0.1.0 · 2026-12-11", "the TOC chips name the version and date");
      // Kind headers and entries rendered from the markdown source. The
      // Unreleased head leads with its own `### Changed` section now (the
      // lint and json landings put their changed-entries above the added
      // ones), so the list opens on Changed before Added, and the
      // std/test free-function deprecation opened a second Unreleased
      // Deprecated section (test 1.1.0's wrappers, per spec/versions.md's
      // deprecation law) after the first Fixed.
      const kinds = await page.evaluate(
        "[...document.querySelectorAll('.release-kind')].map((h) => h.textContent)",
      );
      assert.deepEqual(kinds, [
        "Changed",
        "Added",
        "Changed",
        "Deprecated",
        "Fixed",
        "Deprecated",
        "Added",
        "Changed",
        "Fixed",
        "Known limitations",
      ]);
      const entries = await page.evaluate("document.querySelectorAll('.release li').length");
      assert.ok(entries >= 80, `the release entries rendered (got ${entries})`);
      // A nested entry from the markdown renders as a nested list.
      assert.ok(
        await page.evaluate("document.querySelectorAll('.release ul ul li').length > 0"),
        "nested markdown bullets render nested",
      );
      // The language switch translates the chrome and swaps the release
      // body to its Chinese variant: translated section headers and
      // bullets over the same release anchors, and back. The SIMD entry
      // is the sampled bullet (the Unreleased head's bullets move as
      // entries join, so the pin reads ANY entry, not the first one).
      await page.click(".lang-btn[data-lang-choice='zh']");
      await page.waitFor("document.documentElement.lang === 'zh-CN'");
      assert.match(
        await page.evaluate("document.querySelector('.page-head .lede').textContent"),
        /CHANGELOG\.md 渲染/,
      );
      // The chrome's labels swap synchronously; the release body rides its
      // lazily imported zh chunk — wait for the swap to land before reading it.
      await page.waitFor(
        "document.querySelector('[id=\"v0.1.0-2026-12-11\"] .release-kind')?.textContent === '新增'",
        30000,
      );
      assert.equal(
        await page.evaluate("document.querySelector('[id=\"v0.1.0-2026-12-11\"] .release-kind').textContent"),
        "新增",
      );
      // The zh bullets track the EN order positionally (mergeChangelogZh
      // maps sections by index), so the page's leading entries change with
      // every changelog edit — pin the CURRENT lead (derived from the source
      // markdown, see changelogLeadHead), not a fixed entry, and check the
      // entries that matter anywhere in the region's text.
      assert.match(
        await page.evaluate("document.querySelector('.release li').textContent"),
        new RegExp(changelogLeadHead("CHANGELOG.zh.md")),
        "the Unreleased lead entry renders in Chinese (derived from CHANGELOG.zh.md)",
      );
      const zhRegion = await page.evaluate("document.querySelector('.release').textContent");
      assert.match(zhRegion, /每个 std 单元都会说文档系统了/, "the doc-system entry renders in Chinese");
      assert.match(zhRegion, /数据布局三件套完成设计/, "the data-layout trio design entry renders in Chinese");
      assert.match(zhRegion, /W0206：直接引用环/, "the cycle-lint entry renders in Chinese");
      // The mut-self pin reads the RENDERED region text: markdown backticks
      // become <code>, so textContent carries `mut self` without the ticks.
      assert.match(zhRegion, /可变方法（mut self）完成设计/, "the mut-self design entry renders in Chinese");
      assert.match(zhRegion, /发布门系统落地/, "the release-gates entry renders in Chinese");
      assert.match(zhRegion, /列设置之舞消失/, "the fmt-spec idiom entry renders in Chinese");
      assert.match(zhRegion, /边界上的 i64 是 bigint/, "the i64-boundary entry renders in Chinese");
      assert.match(zhRegion, /向量几何与诚实的 SVG 路径填充/, "the geom+svg entry renders in Chinese");
      assert.match(zhRegion, /if let PATTERN = EXPR/, "the sugar rows render in Chinese");
      assert.match(zhRegion, /std\/video 写出 y4m/, "the y4m-writer entry renders in Chinese");
      assert.match(zhRegion, /std\/case/, "the std/case entry renders in Chinese");
      assert.match(zhRegion, /演练场的媒体视图/, "the media-view entry renders in Chinese");
      assert.match(zhRegion, /语言的第一个向量能力/, "the SIMD entry renders in Chinese");
      await page.click(".lang-btn[data-lang-choice='en']");
      await page.waitFor("document.documentElement.lang === 'en'");
      // The way back re-swaps the region synchronously from the prerendered
      // English body — but under a loaded machine the click's own region
      // update may land a tick late; the same wait covers it.
      await page.waitFor(
        "document.querySelector('[id=\"v0.1.0-2026-12-11\"] .release-kind')?.textContent === 'Added'",
        30000,
      );
      assert.equal(
        await page.evaluate("document.querySelector('[id=\"v0.1.0-2026-12-11\"] .release-kind').textContent"),
        "Added",
      );
      assert.match(
        await page.evaluate("document.querySelector('.release li').textContent"),
        new RegExp(changelogLeadHead("CHANGELOG.md")),
        "the English body is restored (lead derived from CHANGELOG.md)",
      );
      const enRegion = await page.evaluate("document.querySelector('.release').textContent");
      // The entries the lead pins displaced keep their coverage as region checks.
      assert.match(enRegion, /every std unit speaks the doc system/, "the doc-system entry is present");
      assert.match(enRegion, /Mutual tail-recursion elimination/, "the tailrec2 entry is present");
      assert.match(enRegion, /spec: the data-layout trio is designed/, "the datalayout-design entry is restored");
      assert.match(enRegion, /mutating methods/, "the mut-self landing entry is present");
      assert.match(enRegion, /std\/geom \+ std\/svg: vector geometry/, "the geom+svg entry is restored");
      assert.match(enRegion, /W0206, the direct/, "the cycle-lint entry is restored");
      // Same rendered-text spelling as the zh pin above: the ticks render
      // into <code> and do not reach textContent.
      assert.match(enRegion, /mutating methods \(mut self\) are designed/, "the mut-self design entry is restored");
      assert.match(enRegion, /The release-gates system lands/, "the release-gates entry is restored");
      assert.match(enRegion, /column dance is gone/, "the fmt-spec idiom entry is restored");
      assert.match(enRegion, /decided by\s+measurement and pinned/, "the i64-boundary entry is restored");
      assert.match(enRegion, /if let PATTERN = EXPR/, "the sugar rows are restored");
      assert.match(enRegion, /std\/video writes y4m/, "the y4m-writer entry is restored");
      assert.match(enRegion, /std\/case/, "the std/case entry is restored");
      assert.match(enRegion, /The playground's media view/, "the media-view entry is restored");
      assert.match(enRegion, /vector capability/, "the SIMD entry is restored");
      assert.match(enRegion, /54-bits\.rho/, "the nine-coverage entry is restored");
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("every page carries readable copy in both color schemes", { skip }, async () => {
    // The computed contrast of the body-copy elements against their effective
    // background, in light and dark: a theme change may not strand text.
    const PROBES = {
      "/": [".hero .lede", ".tour-stop h3 + p", ".get-started p"],
      "/docs/guide/": [".page-head .lede", ".guide-stop p"],
      "/docs/": [".page-head .lede", ".std-unit-card-desc"],
      "/spec/": [".page-head .lede", ".spec-body p", ".spec-status", ".spec-outline a"],
      "/docs/spec/style/": [".page-head .lede", ".spec-section li"],
      "/changelog/": [".page-head .lede", ".release li", ".release-intro"],
      "/docs/examples/": [".page-head .lede", ".examples-group p"],
      "/std/": [".page-head .lede", ".std-unit-card .std-unit-card-desc"],
      "/std/json/": [".page-head .lede", ".api-doc", ".api-sign code", ".std-unit-toc a"],
      "/api/": [".page-head .lede", ".std-desc"],
      "/bench/": [".page-head .lede", ".lab-table td.num"],
      "/docs/interop/": [".page-head .lede", ".demo-note"],
      // The playground's bottom help block is gone; the stdin textarea's
      // ink is the page's standing body-copy probe.
      "/playground/": ["#stdin"],
    };
    const probeScript = (selectors) => `(() => {
      const lum = (c) => {
        const [r, g, b] = c.match(/[\\d.]+/g).slice(0, 3).map(Number).map((v) => {
          v /= 255;
          return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const bgOf = (node) => {
        for (let cur = node; cur; cur = cur.parentElement) {
          const c = getComputedStyle(cur).backgroundColor;
          if (c && c !== "rgba(0, 0, 0, 0)" && c !== "transparent") return c;
        }
        return "rgb(255, 255, 255)";
      };
      const ratio = (node) => {
        const fg = lum(getComputedStyle(node).color);
        const bg = lum(bgOf(node));
        return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
      };
      return ${JSON.stringify(selectors)}.map((sel) => {
        const node = document.querySelector(sel);
        return node === null ? [sel, null] : [sel, Math.round(ratio(node) * 100) / 100];
      });
    })()`;
    for (const scheme of ["light", "dark"]) {
      for (const [path, selectors] of Object.entries(PROBES)) {
        const page = await browser.open({ url: `${server.origin}${path}`, colorScheme: scheme });
        try {
          await page.waitFor("document.readyState === 'complete'");
          const pairs = await page.evaluate(probeScript(selectors));
          for (const [sel, ratio] of pairs) {
            assert.notEqual(ratio, null, `${path} (${scheme}): no element for '${sel}'`);
            assert.ok(
              ratio >= 4.5,
              `${path} (${scheme}): '${sel}' contrast ${ratio} is below 4.5`,
            );
          }
          assert.deepEqual(page.problems, []);
        } finally {
          await page.close();
        }
      }
    }
  });

  it("the theme toggle cycles the scheme, persists, and starts from the OS preference", { skip }, async () => {
    // One shared browser context: the second page's pre-paint pin reads the
    // first page's saved choice, so the two pages must share storage.
    const sharedContext = await browser.newContext();
    const page = await browser.open({
      url: `${server.origin}/docs/guide/`,
      colorScheme: "dark",
      browserContextId: sharedContext,
    });
    try {
      await page.waitFor("document.readyState === 'complete'");
      // Dark is the default; with no explicit choice the page follows the OS,
      // and the button reflects the scheme on display.
      assert.equal(
        await page.evaluate("document.documentElement.dataset.theme ?? ''"),
        "",
        "without a saved choice the page follows the OS (dark here, so no pin)",
      );
      assert.equal(
        await page.evaluate("getComputedStyle(document.body).color"),
        "rgb(233, 238, 245)",
        "dark is showing (--text dark)",
      );
      assert.equal(
        await page.evaluate("document.querySelector('#theme-toggle').getAttribute('aria-pressed')"),
        "true",
      );
      assert.equal(
        await page.evaluate("document.querySelector('#theme-toggle').getAttribute('aria-label')"),
        "Switch to the light theme",
      );

      // One click pins light: the tokens swap, the choice persists, the
      // button flips its pressed state and its label.
      await page.click("#theme-toggle");
      await page.waitFor("document.documentElement.dataset.theme === 'light'");
      assert.equal(
        await page.evaluate("getComputedStyle(document.body).color"),
        "rgb(23, 34, 46)",
        "light is showing (--text light)",
      );
      assert.equal(
        await page.evaluate("document.querySelector('#theme-toggle').getAttribute('aria-pressed')"),
        "false",
      );
      assert.equal(
        await page.evaluate("document.querySelector('#theme-toggle').getAttribute('aria-label')"),
        "Switch to the dark theme",
      );
      assert.equal(await page.evaluate("localStorage.getItem('rho.theme')"), "light");

      // Another page starts from the saved choice, pinned before paint by
      // the inline head script — even against the OS preference.
      const second = await browser.open({
        url: `${server.origin}/spec/`,
        colorScheme: "dark",
        browserContextId: sharedContext,
      });
      try {
        assert.equal(await second.evaluate("document.documentElement.dataset.theme"), "light");
        assert.equal(await second.evaluate("getComputedStyle(document.body).color"), "rgb(23, 34, 46)");
      } finally {
        await second.close();
      }

      // Clicking again pins dark, and the explicit dark survives a reload
      // against the OS's light preference.
      await page.click("#theme-toggle");
      await page.waitFor("document.documentElement.dataset.theme === 'dark'");
      assert.equal(await page.evaluate("localStorage.getItem('rho.theme')"), "dark");
      const reloaded = await browser.open({
        url: `${server.origin}/docs/guide/`,
        colorScheme: "light",
        browserContextId: sharedContext,
      });
      try {
        assert.equal(await reloaded.evaluate("document.documentElement.dataset.theme"), "dark");
        assert.equal(await reloaded.evaluate("getComputedStyle(document.body).color"), "rgb(233, 238, 245)");
      } finally {
        await reloaded.close();
      }
      assert.deepEqual(page.problems, []);
    } finally {
      // The pages of this suite share one browser profile: lift the pin so
      // every other page follows the OS preference again.
      await page.evaluate("try { localStorage.removeItem('rho.theme'); } catch {}").catch(() => undefined);
      await page.close();
    }
  });

  it("at phone width the nav folds into a drawer of collapsible groups", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/docs/guide/`, width: 390, height: 844 });
    try {
      await page.waitFor("document.readyState === 'complete'");
      // Closed by default: the disclosure reports so, and no nav link takes
      // space or is reachable.
      assert.equal(
        await page.evaluate("document.querySelector('#nav-toggle').getAttribute('aria-expanded')"),
        "false",
      );
      assert.equal(
        await page.evaluate("document.querySelector('#site-nav a').getBoundingClientRect().width"),
        0,
        "a closed drawer's links take no space",
      );
      // Open it: the two groups are the drawer's collapsible rows (the
      // plan's destinations: Docs, then the direct links, then Lib), and
      // the current page's group (Docs, on /docs/guide/) pre-expands so
      // its links show.
      await page.click("#nav-toggle");
      await page.waitFor("document.querySelector('#nav-toggle').getAttribute('aria-expanded') === 'true'");
      const groups = await page.evaluate(
        "[...document.querySelectorAll('.nav-group')].map((g) => [g.dataset.navGroup, g.querySelector('.nav-group-btn').getAttribute('aria-expanded'), g.getBoundingClientRect().height > 0])",
      );
      assert.deepEqual(
        groups,
        [
          ["docs", "true", true],
          ["lib", "false", true],
        ],
        "the drawer's groups must be collapsible rows with the current one open",
      );
      // Expanding the rest puts every link the wide nav carries in reach —
      // the same links, seven destinations plus their panels.
      for (const id of ["lib"]) {
        await page.click(`.nav-group[data-nav-group='${id}'] > .nav-group-btn`);
        await page.waitFor(
          `document.querySelector(".nav-group[data-nav-group='${id}'] > .nav-group-btn").getAttribute('aria-expanded') === 'true'`,
        );
      }
      const links = await page.evaluate(
        "[...document.querySelectorAll('#site-nav a')].map((a) => [a.textContent.trim(), a.getBoundingClientRect().height > 0])",
      );
      // The full nav: Docs' nine-page panel (the migration guides and the
      // cheat sheet joined the section with docs50), Lib's three, and the
      // three direct links — one row each.
      assert.equal(links.length, 15, "the drawer carries the full nav");
      assert.ok(
        links.every(([, visible]) => visible),
        `every nav link is a visible row: ${JSON.stringify(links)}`,
      );
      assert.equal(
        await page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth"),
        0,
        "the open drawer must not overflow the viewport",
      );
      // Escape closes it and hands focus back to the button.
      await page.evaluate(
        "(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()",
      );
      await page.waitFor("document.querySelector('#nav-toggle').getAttribute('aria-expanded') === 'false'");
      assert.equal(
        await page.evaluate("document.activeElement === document.querySelector('#nav-toggle')"),
        true,
        "escape returns focus to the menu button",
      );
      // Choosing a link closes the drawer (navigation is prevented here).
      await page.click("#nav-toggle");
      await page.waitFor("document.querySelector('#nav-toggle').getAttribute('aria-expanded') === 'true'");
      await page.evaluate(
        "(() => { const a = document.querySelector('#site-nav a'); a.addEventListener('click', (event) => event.preventDefault(), { once: true }); a.click(); return true; })()",
      );
      await page.waitFor("document.querySelector('#nav-toggle').getAttribute('aria-expanded') === 'false'");
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("the site search opens, ranks sections, and lands on the page and anchor", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/docs/guide/` });
    // Every dialog-open trigger retries: even after the hydration mark, a
    // keystroke or click can race the listener attach or drop in a starved
    // frame when the workspace suite runs in parallel — so each trigger
    // re-fires until the dialog answers. A dialog that never opens still
    // fails: the helper gives up after the attempts and the step's own
    // assertions run against whatever the page shows.
    const openSearch = async (trigger) => {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await trigger();
        try {
          await page.waitFor("document.querySelector('.search-dialog')?.open === true", 10000);
          return;
        } catch {
          // Re-fire on the next attempt.
        }
      }
      await page.waitFor("document.querySelector('.search-dialog')?.open === true", 30000);
    };
    const cmdK = () =>
      page.evaluate(
        "(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true })); return true; })()",
      );
    try {
      // The Cmd+K listener attaches when the React chrome hydrates, so wait
      // for the i18n provider's ready mark (the last chrome effect) rather
      // than the load event alone.
      await page.waitFor("document.documentElement.dataset.i18nReady === 'true'");
      // Cmd+K opens the dialog and puts the caret in the field.
      await openSearch(cmdK);
      assert.equal(
        await page.evaluate("document.activeElement === document.querySelector('.search-input')"),
        true,
        "the query field takes focus",
      );
      // A query names the right section first, with its page labeled.
      await page.type(".search-input", "tuples");
      await page.waitFor("document.querySelectorAll('.search-result').length > 0");
      const top = await page.evaluate(
        "(() => { const row = document.querySelector('.search-result.is-active'); return [row.querySelector('.search-title').textContent, row.querySelector('.search-page').textContent, row.dataset.url]; })()",
      );
      assert.equal(top[0], "Tuples", `the Tuples section leads: ${JSON.stringify(top)}`);
      assert.equal(top[1], "Guide");
      assert.equal(top[2], "docs/guide/#tuples");
      // ArrowDown moves the selection (the query also matches the capstone
      // section's prose) and ArrowUp brings it back; Enter navigates to the
      // selected row's anchor.
      await page.evaluate(
        "(() => { document.querySelector('.search-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); return true; })()",
      );
      assert.equal(
        await page.evaluate(
          "[...document.querySelectorAll('.search-result')].findIndex((row) => row.classList.contains('is-active'))",
        ),
        1,
        "arrow-down moves the selection",
      );
      await page.evaluate(
        "(() => { document.querySelector('.search-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })); return true; })()",
      );
      assert.equal(
        await page.evaluate(
          "[...document.querySelectorAll('.search-result')].findIndex((row) => row.classList.contains('is-active'))",
        ),
        0,
        "arrow-up moves the selection back",
      );
      await page.evaluate(
        "(() => { document.querySelector('.search-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor("location.pathname.endsWith('/docs/guide/') && location.hash === '#tuples'");
      assert.equal(await page.evaluate("document.querySelector('.search-dialog')?.open ?? false"), false, "the dialog closed behind the navigation");

      // From the same dialog, a query answered by another page lands there:
      // the std test convention lives on the guide's Tests card and the api
      // page's test unit, so search for a std-only name and take the api hit.
      await openSearch(cmdK);
      await page.type(".search-input", "pqueue");
      await page.waitFor(
        "[...document.querySelectorAll('.search-result')].some((row) => row.dataset.url === 'api/#u-pqueue')",
        30000,
      );
      await page.evaluate(
        "(() => { const row = [...document.querySelectorAll('.search-result')].find((node) => node.dataset.url === 'api/#u-pqueue'); row.click(); return true; })()",
      );
      await page.waitFor("location.pathname.endsWith('/api/') && location.hash === '#u-pqueue'");
      // A fresh page load: wait for its chrome to hydrate before driving it.
      await page.waitFor("document.documentElement.dataset.i18nReady === 'true'");
      // A std unit's name finds the unit's own generated reference page.
      await openSearch(cmdK);
      await page.type(".search-input", "bitset");
      await page.waitFor(
        "[...document.querySelectorAll('.search-result')].some((row) => row.dataset.url === 'std/bitset/')",
        30000,
      );
      await page.evaluate(
        "(() => { const row = [...document.querySelectorAll('.search-result')].find((node) => node.dataset.url === 'std/bitset/'); row.click(); return true; })()",
      );
      await page.waitFor("location.pathname.endsWith('/std/bitset/') && location.hash === ''");
      await page.waitFor("document.documentElement.dataset.i18nReady === 'true'");

      // An example's title lands on the example itself.
      await openSearch(cmdK);
      await page.type(".search-input", "fibonacci");
      await page.waitFor(
        "[...document.querySelectorAll('.search-result')].some((row) => row.dataset.url === 'docs/examples/#ex-01-fibonacci')",
        30000,
      );
      await page.evaluate(
        "(() => { const row = [...document.querySelectorAll('.search-result')].find((node) => node.dataset.url === 'docs/examples/#ex-01-fibonacci'); row.click(); return true; })()",
      );
      await page.waitFor("location.pathname.endsWith('/docs/examples/') && location.hash === '#ex-01-fibonacci'");
      await page.waitFor("document.documentElement.dataset.i18nReady === 'true'");

      // Escape closes the dialog without navigating.
      await openSearch(cmdK);
      await page.evaluate(
        "(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()",
      );
      await page.waitFor("document.querySelector('.search-dialog')?.open === false");
      // The topbar's search button opens the same dialog.
      await openSearch(() => page.click("#search-open"));
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("interop page: the demo compiles, rows come from rho_abi, calls answer in JavaScript terms", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/docs/interop/` });
    try {
      await page.waitFor("document.documentElement.dataset.i18nReady === 'true'");
      await page.click("#demo-run");
      // One row per pub fn the module's rho_abi section records, plumbing excluded.
      await page.waitFor("document.querySelectorAll('#demo-exports .export-row').length === 4");
      const signatures = await page.evaluate(
        "[...document.querySelectorAll('#demo-exports .export-sig')].map((node) => node.textContent)",
      );
      assert.deepEqual(signatures, [
        "add(i32, i32) -> i32",
        "fib(i64) -> i64",
        "shout(string) -> string",
        "checksum(Bytes) -> i32",
      ]);

      // A wrong integer refuses the call before anything crosses, in the
      // generated glue's own words.
      const rowInput = (row, index) =>
        `document.querySelectorAll('#demo-exports .export-row')[${row}].querySelectorAll('.export-args input')[${index}]`;
      await page.evaluate(`${rowInput(0, 0)}.value = '2 ** 31'; true`);
      await page.evaluate("document.querySelectorAll('#demo-exports .export-row button.export-run')[0].click()");
      await page.waitFor("document.querySelector('#demo-exports .export-result.is-error') !== null");
      assert.match(
        await page.evaluate("document.querySelector('#demo-exports .export-result.is-error').textContent"),
        /arg0: not an integer/,
      );

      // Valid scalars answer in JavaScript terms, expression included.
      await page.evaluate(`${rowInput(0, 0)}.value = '6'; ${rowInput(0, 1)}.value = '7'; true`);
      await page.evaluate("document.querySelectorAll('#demo-exports .export-row button.export-run')[0].click()");
      await page.waitFor("document.querySelector('#demo-exports .export-value') !== null");
      assert.match(
        await page.evaluate("document.querySelector('#demo-exports .export-expr').textContent"),
        /lib\.add\(6, 7\)/,
      );
      assert.equal(
        await page.evaluate("document.querySelector('#demo-exports .export-value').textContent"),
        " → 13",
      );

      // i64 answers as a bigint; strings cross both ways; Bytes ride UTF-8.
      await page.evaluate(`${rowInput(1, 0)}.value = '30'; true`);
      await page.evaluate("document.querySelectorAll('#demo-exports .export-row button.export-run')[1].click()");
      await page.waitFor("document.querySelectorAll('#demo-exports .export-value').length === 2");
      assert.match(
        await page.evaluate("[...document.querySelectorAll('#demo-exports .export-expr')][1].textContent"),
        /lib\.fib\(30n\)/,
      );
      assert.equal(
        await page.evaluate("[...document.querySelectorAll('#demo-exports .export-value')][1].textContent"),
        " → 832040n",
      );
      await page.evaluate(`${rowInput(2, 0)}.value = 'interop'; true`);
      await page.evaluate("document.querySelectorAll('#demo-exports .export-row button.export-run')[2].click()");
      await page.waitFor("document.querySelectorAll('#demo-exports .export-value').length === 3");
      assert.equal(
        await page.evaluate("[...document.querySelectorAll('#demo-exports .export-value')][2].textContent"),
        ' → "Hello, interop!"',
      );
      await page.evaluate(`${rowInput(3, 0)}.value = 'rho'; true`);
      await page.evaluate("document.querySelectorAll('#demo-exports .export-row button.export-run')[3].click()");
      await page.waitFor("document.querySelectorAll('#demo-exports .export-value').length === 4");
      assert.equal(
        await page.evaluate("[...document.querySelectorAll('#demo-exports .export-value')][3].textContent"),
        " → 329",
      );

      // The language switch relabels the demo chrome, swaps the page prose,
      // and translates the code cards' annotated captions — the boundary
      // table's cells and the generated code stay.
      await page.click(".lang-btn[data-lang-choice='zh']");
      await page.waitFor("document.documentElement.lang === 'zh-CN'");
      assert.match(await page.evaluate("document.querySelector('#demo-run').textContent"), /编译/);
      assert.match(
        await page.evaluate("document.querySelector('.page-head .lede').textContent"),
        /都成为一个带类型的 JavaScript 函数/,
        "the interop lede does not read Chinese",
      );
      assert.match(
        await page.evaluate("document.querySelector('.page-head .lede').innerHTML"),
        /<code>/,
        "the swapped-in lede must keep its inline code markup",
      );
      assert.equal(
        await page.evaluate(
          "document.querySelector('[data-i18n=\"interop.card.glue.excerpt\"]').textContent",
        ),
        "library.js — 节选",
        "the excerpt card's caption does not read Chinese",
      );
      assert.equal(
        await page.evaluate(
          "document.querySelector('[data-i18n=\"boundary.unit.result\"]').textContent",
        ),
        "（结果）",
      );
      assert.equal(
        await page.evaluate(
          "document.querySelector('[data-i18n-html=\"native.cli.caption\"]').textContent.includes('<code>')",
        ),
        false,
        "a markup-bearing caption rendered its tags as literal text",
      );
      await page.click(".lang-btn[data-lang-choice='en']");
      await page.waitFor("document.documentElement.lang === 'en'");
      assert.equal(
        await page.evaluate(
          "document.querySelector('[data-i18n=\"interop.card.glue.excerpt\"]').textContent",
        ),
        "library.js — excerpt",
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("interop page: an edited module recompiles, and a trapping export carries its location", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/docs/interop/` });
    try {
      await page.waitFor("document.documentElement.dataset.i18nReady === 'true'");
      // The visitor edits the module: a compile error surfaces with its line.
      await page.evaluate(
        `(() => {
          const area = document.querySelector('#demo-source');
          area.value = 'pub fn broken( {\\n  0\\n}\\n\\nfn main() -> i32 {\\n  0\\n}\\n';
          return true;
        })()`,
      );
      await page.click("#demo-run");
      await page.waitFor("document.querySelector('#demo-status').textContent.includes('error')");
      assert.match(
        await page.evaluate("document.querySelector('#demo-status').textContent"),
        /1:1[4-5]\s*error:|1:\d+\s*error:/,
      );
      assert.equal(
        await page.evaluate("document.querySelectorAll('#demo-exports .export-row').length"),
        0,
        "a module that does not compile offers no rows",
      );

      // A trapping export reads like a trapping program: same words, same place.
      await page.evaluate(
        `(() => {
          document.querySelector('#demo-source').value = [
            'pub fn divide(a: i32, b: i32) -> i32 {',
            '  a / b',
            '}',
            '',
            'fn main() -> i32 {',
            '  0',
            '}',
            '',
          ].join('\\n');
          return true;
        })()`,
      );
      await page.click("#demo-run");
      await page.waitFor("document.querySelectorAll('#demo-exports .export-row').length === 1");
      await page.evaluate(
        "(() => { const inputs = document.querySelectorAll('#demo-exports .export-row')[0].querySelectorAll('.export-args input'); inputs[0].value = '7'; inputs[1].value = '0'; return true; })()",
      );
      await page.evaluate(
        "(() => { document.querySelectorAll('#demo-exports .export-row button.export-run')[0].click(); return true; })()",
      );
      await page.waitFor("document.querySelector('#demo-exports .export-result.is-error') !== null");
      assert.match(
        await page.evaluate("document.querySelector('#demo-exports .export-result.is-error').textContent"),
        /integer division fault \(divisor 0\) at 2:3/,
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("landing page: every code card and benchmark runs and returns its program's real value", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/?selftest=1` });
    try {
      const report = await page.selftest();
      assert.equal(report.cards.length, 5, "the hero card and the four tour stops");
      // The run strips, read from the DOM the selftest left behind: the
      // `.value` node carries main's return and the `.detail` node the run's
      // cost line (module size · compile time · run time), side by side.
      // The value must equal what the same program yields in Node through
      // the real pipeline — the examples' suites pin the math; the page has
      // to agree with it.
      const strips = await page.evaluate(
        "[...document.querySelectorAll('[data-example], [data-inline]')].map((card) => [card.dataset.example ?? card.dataset.name ?? '', card.querySelector('.run-output')?.dataset.state ?? '', card.querySelector('.run-output .value')?.textContent ?? null, card.querySelector('.run-output .detail')?.textContent ?? null])",
      );
      assert.equal(strips.length, report.cards.length, "every landing card's strip rendered");
      for (const [index, [name, state, value, detail]] of strips.entries()) {
        const card = report.cards[index];
        assert.equal(name, card.file, "the strips line up with the selftest's cards");
        assert.equal(state, "done", `${name}: ${card.output}`);
        const reference = await compiler.run(examples.get(name).program, {
          path: name,
          resolve: (path) => STD_LAYER.get(path) ?? null,
          dependencyUnits: DEPENDENCY_UNITS,
        });
        assert.equal(reference.ok, true, `${name}: the reference run failed: ${reference.error ?? ""}`);
        assert.equal(value, `main() → ${reference.value ?? ""}`, `${name}: the strip shows '${value}'`);
        assert.match(
          detail,
          /^\d+(?:\.\d+)? (?:KB|B) wasm · compiled in \d+\.\d{2} ms · ran in \d+\.\d{2} ms$/,
          `${name}: the strip's cost line: ${detail}`,
        );
      }
      assert.equal(report.benchmarks.length, 3);
      for (const row of report.benchmarks) {
        const reference = await compiler.run(examples.get(row.file).program, {
          path: row.file,
          resolve: (path) => STD_LAYER.get(path) ?? null,
          dependencyUnits: DEPENDENCY_UNITS,
        });
        assert.equal(reference.ok, true, `${row.file}: the reference run failed: ${reference.error ?? ""}`);
        assert.equal(
          row.value,
          String(reference.value ?? ""),
          `${row.file} returned '${row.value}', the program yields '${reference.value}'`,
        );
        assert.equal(row.alive, "0", `${row.file} left heap objects behind`);
        assert.match(row.compile, /^\d+\.\d\d ms$/);
        assert.match(row.bytes, /^\d+(\.\d+)? (KB|B)$/);
        assert.match(row.run, /^\d+\.\d\d ms$/);
      }
      assert.match(report.note, /Measured just now/);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("bench page: the live bench runs in the browser at the small sizes and reports every row", { skip }, async () => {
    // The `?selftest` run drives the exact protocol a visitor's Run click
    // drives — gate, then timed phases, in the worker — at the lab's SMALL
    // sizes so a headless browser finishes in seconds.
    const page = await browser.open({ url: `${server.origin}/bench/?selftest=1` });
    try {
      await page.waitFor("document.documentElement.dataset.i18nReady === 'true'");
      const report = await page.selftest(90000);
      assert.equal(report.outcome, "done", `the selftest run finished: ${report.outcome}`);
      assert.equal(report.caps.simd, true, "headless Chrome runs wasm SIMD, so the capability line says so");
      assert.equal(report.caps.bulk, true, "bulk memory is part of rho's required surface and is detected");
      const expected = ["mandel/scalar", "fir/scalar", "fir/simd", "luma/scalar", "fnv/scalar"];
      assert.deepEqual(
        report.rows.map((row) => `${row.name}/${row.variant}`),
        expected,
        "the report covers every kernel, plus fir's SIMD pair",
      );
      for (const row of report.rows) {
        assert.equal(row.ok, true, `${row.name}/${row.variant} passed the gate and timed: ${row.error ?? ""}`);
        assert.equal(row.runs, 3, `${row.name}/${row.variant}: the selftest knobs ran three times`);
        assert.ok(row.rhoMedianMs > 0 && row.jsMedianMs > 0, `${row.name}/${row.variant}: both medians are real times`);
        assert.ok(
          Number.isFinite(row.ratio) && row.ratio > 0 && row.ratio < 100,
          `${row.name}/${row.variant}: the ratio is a sane positive number (${row.ratio})`,
        );
      }
      // The fir SIMD row's checksum was gated against the same lab pin as the
      // scalar's, so a passing row is bit-identical work, timed twice.
      assert.equal(report.rows[2].name, "fir");
      assert.equal(report.rows[2].variant, "simd");
      // The visible table carries the numbers: the measurement cells are no
      // longer em dashes, and the statuses read done.
      const cells = await page.evaluate(
        "[...document.querySelectorAll('tr[data-live-kernel]')].map((row) => [row.dataset.liveKernel, row.dataset.liveVariant, row.style.display, row.querySelector('td[data-field=\"ratio\"]').textContent, row.querySelector('td[data-field=\"status\"]').textContent])",
      );
      for (const [name, variant, display, ratio, status] of cells) {
        assert.notEqual(display, "none", `${name}/${variant}: the row is visible`);
        assert.match(ratio, /^[0-9.]+×$/, `${name}/${variant}: the ratio cell shows a number`);
        assert.equal(status, "Measured", `${name}/${variant}: the status cell reads done`);
      }
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("bench page: the generated tables carry the measurement, and the switch translates the headers", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/bench/` });
    try {
      await page.waitFor("document.documentElement.dataset.i18nReady === 'true'");
      // One row per recorded kernel, seven number columns each, under the
      // measured-at date the data carries.
      const rows = await page.evaluate(
        "[...document.querySelectorAll('tr[data-bench-kernel]')].map((row) => [row.dataset.benchKernel, row.querySelectorAll('td.num').length])",
      );
      assert.ok(rows.length >= 4, `the kernel table lists the kernels: ${JSON.stringify(rows)}`);
      assert.ok(
        rows.every(([, cells]) => cells === 7),
        `each row carries the seven number columns: ${JSON.stringify(rows)}`,
      );
      assert.match(
        await page.evaluate("document.querySelector('.lab-date').textContent"),
        /^\d{4}-\d{2}-\d{2}$/,
        "the measured-at date renders",
      );
      // The machine record renders as recorded.
      assert.ok(
        (await page.evaluate("document.querySelector('.bench-machine').textContent")).includes("M4"),
        "the machine record renders",
      );
      // The language switch translates the headers; the numbers and the row
      // set stay exactly as generated.
      await page.click(".lang-btn[data-lang-choice='zh']");
      await page.waitFor("document.documentElement.lang === 'zh-CN'");
      assert.equal(
        await page.evaluate("document.querySelector('th[data-i18n=\"lab.th.kernel\"]').textContent"),
        "内核",
        "the zh header replaces the English one",
      );
      assert.equal(
        await page.evaluate("document.querySelectorAll('tr[data-bench-kernel]').length"),
        rows.length,
        "the rows survive the switch",
      );
      await page.click(".lang-btn[data-lang-choice='en']");
      await page.waitFor("document.documentElement.lang === 'en'");
      // One measurement, two views: the landing's short table shows the same
      // measured-at date and the same kernel set.
      const landing = await browser.open({ url: `${server.origin}/` });
      try {
        await landing.waitFor("document.documentElement.dataset.i18nReady === 'true'");
        assert.equal(
          await landing.evaluate("document.querySelector('.lab-date').textContent"),
          await page.evaluate("document.querySelector('.lab-date').textContent"),
          "the landing and the bench page show the same measured-at date",
        );
        assert.equal(
          await landing.evaluate("document.querySelectorAll('tr[data-lab]').length"),
          rows.length,
          "the landing's short table lists the same kernels",
        );
      } finally {
        await landing.close();
      }
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: examples run; type errors, traps and endless loops are reported", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/?selftest=1` });
    try {
      const report = await page.selftest();
      assert.equal(report.examples.length, playgroundExamples.length, "every playground example is run");
      for (const run of report.examples) {
        // The media example's stdout IS the picture: the panel shows the
        // canvas figure plus the trailing summary line, never the raw
        // raster, so the plain startsWith expectation does not apply.
        const mediaExample = run.file === "46-picture-ppm.rho";
        if (mediaExample) {
          assert.equal(run.media, "image", `${run.file}: the picture must render as media`);
          assert.match(run.output, /PPM 8×8/, `${run.file}: ${run.output}`);
          assert.ok(
            run.output.includes("wrote 8x8 as a PPM: 203 bytes"),
            `${run.file}: the trailing summary must still show: ${run.output}`,
          );
          assert.ok(run.output.includes("main() → 203"), `${run.file}: ${run.output}`);
          assert.ok(!run.output.includes("!!!,"), `${run.file}: the raw raster must not show: ${run.output}`);
          assert.match(run.diagnostics, /No diagnostics/);
          continue;
        }
        // The stderr-writing example gets its own exact assertion below;
        // every other example's panel must be exactly what the program
        // yields in Node through the real pipeline — the printed bytes
        // (stdout in print order), then the value line, then the run's own
        // cost line (module size · compile time · run time · live objects).
        const stderrExample = run.file === "24-stderr.rho";
        if (stderrExample) {
          assert.match(
            run.output,
            /^pass 1 ok\npass 2 ok\npass 3 ok\ntotal 6\nmain\(\) → 3\n/,
            `${run.file}: ${run.output}`,
          );
        } else {
          const reference = await compiler.run(examples.get(run.file).program, {
            path: run.file,
            resolve: (path) => STD_LAYER.get(path) ?? null,
            dependencyUnits: DEPENDENCY_UNITS,
          });
          assert.equal(reference.ok, true, `${run.file}: the reference run failed: ${reference.error ?? ""}`);
          assert.equal(reference.stderr, "", `${run.file}: the reference run wrote stderr: ${reference.stderr}`);
          assert.match(
            run.output,
            new RegExp(
              `^${escapedForRegex(reference.stdout)}main\\(\\) → ${escapedForRegex(String(reference.value))}\n` +
                `\\d+(?:\\.\\d+)? (?:KB|B) wasm · compiled in \\d+\\.\\d{2} ms · ran in \\d+\\.\\d{2} ms · \\d+ objects alive$`,
            ),
            `${run.file}: ${run.output}`,
          );
        }
        assert.match(run.diagnostics, /No diagnostics/);
      }
      assert.match(report.typed.output, /does not compile/);
      assert.match(report.typed.diagnostics, /2:\d+\s*error:.*expected 'i32', found 'string'/);
      assert.match(report.trap.output, /Runtime error: integer division fault \(divisor 0\) at 2:3/);
      // The editor's language services: the error is underlined in the
      // editor, typing alone opens the completion popup (the auto-trigger),
      // Ctrl+Space opens it at the caret, Escape closes it, and hover answers
      // with the signature of the symbol under the position.
      assert.equal(report.language.squiggleSeen, true, "the squiggle must render in the editor");
      assert.ok(report.language.squiggles >= 1, `expected squiggle underlines, got ${report.language.squiggles}`);
      assert.equal(report.language.autoComplete.open, true, "typing must open the completion popup");
      assert.ok(report.language.autoComplete.count > 0, "the auto-triggered popup must list completions");
      assert.equal(report.language.completion.open, true, "Ctrl+Space must open the completion popup");
      assert.ok(report.language.completion.count > 0, "the popup must list completions");
      assert.equal(report.language.escapeClosed, true, "Escape must close the popup");
      assert.match(report.language.hover, /fn main\(\) -> i32/);
      assert.equal(report.language.hoverRendered, true, "resting the mouse must render the hover tooltip");
      assert.match(report.language.hoverText, /fn main\(\) -> i32/);
      assert.equal(report.language.localInScope, true, "the local of the position must be completed");
      assert.match(report.timeout.output, /Stopped: the program did not finish/);
      // A std import the visitor typed themselves: the unit resolves against
      // the embedded sources — it never joins the tab strip (the project's
      // file list stays the visitor's) — and the program compiles and runs
      // through the project path.
      assert.deepEqual(report.std.tabs, ["main.rho"], `no std unit is a tab: ${report.std.tabs}`);
      // The closure: std/hex pulls std/text in through its own sibling
      // import, and the tracker names both.
      assert.deepEqual(report.std.units, ["hex", "text"], `the reached units are tracked: ${report.std.units}`);
      assert.ok(report.std.output.startsWith("main() → 3"), `the std import run: ${report.std.output}`);
      assert.match(report.std.diagnostics, /No diagnostics/);
      // The extern-carrying unit through the same door: std/clock's externs
      // bind the host clock in the run worker, and the reading is real.
      assert.match(report.clock.output, /main\(\) → 1/, `the clock run: ${report.clock.output}`);
      assert.match(report.clock.diagnostics, /No diagnostics/);
      assert.equal(report.highlighted, true, "the lexer's keyword coloring must be present in the editor");
      assert.equal(report.shared, true, "the share link must carry the program in the editor");
      assert.match(report.status, /compiler ready/);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: the page is an IDE — title bar, collapsible sidebar sections, tabbed editor, panel tabs, status bar", { skip }, async () => {
    // The IDE shell's law, asserted in the live DOM: a TITLE BAR carries
    // the program's name and the page's actions (Run, Format, Share,
    // Download); the SIDEBAR is a stack of COLLAPSIBLE sections — EXPLORER
    // (the project's files, the examples: single files and whole projects,
    // and the std library, each a collapsible group), OUTLINE, and TOOLS
    // (share link, download, the wrap setting) — every header carrying a
    // chevron and an aria-expanded state; the WORKBENCH reads tab strip,
    // editor, separator, panel from top to bottom; the PANEL carries one
    // tab per tool (Output, Problems, Input, Exports, Module, Tests), each
    // view present; the STATUS BAR carries the page's notes and the quiet
    // strip. The Load-file control stays inside the input view it feeds,
    // the help block stays gone, and the page carries exactly ONE Run
    // button (the suites' buttons say "Run suite"/"Run all", the exports'
    // say "Call" — none wears Run's name).
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      const shape = await page.evaluate(`(() => {
        const ids = ["pg-app", "run", "pg-sidebar", "pg-sec-explorer", "file-tabs", "editor", "pg-split", "pg-lower", "panel-tabs", "output", "diagnostics", "stdin-box", "stdin-load", "stdin", "status"];
        const nodes = ids.map((id) => document.getElementById(id));
        if (nodes.some((node) => node === null)) return null;
        return {
          order: nodes.slice(1).map((node, at) =>
            Boolean(nodes[at].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)),
          nameInTitlebar: document.getElementById("file-name").closest(".pg-titlebar") !== null,
          runInTitlebar: document.getElementById("run").closest(".pg-titlebar") !== null,
          formatInTitlebar: document.getElementById("format-tb") !== null,
          shareInTitlebar: document.getElementById("share-tb") !== null,
          downloadInTitlebar: document.getElementById("download").closest(".pg-titlebar") !== null,
          sections: [...document.querySelectorAll(".pg-sidebar > .pg-sec")].map((sec) => ({
            sec: sec.dataset.sec,
            ariaExpanded: sec.querySelector(".pg-sec-toggle")?.getAttribute("aria-expanded"),
            chevron: sec.querySelector(".pg-sec-toggle .pg-chev") !== null,
            open: sec.classList.contains("is-open"),
          })),
          groups: [...document.querySelectorAll(".pg-sidebar .pg-xgroup")].map((group) => ({
            group: group.dataset.group,
            ariaExpanded: group.querySelector(".pg-xgroup-toggle")?.getAttribute("aria-expanded"),
            chevron: group.querySelector(".pg-xgroup-toggle .pg-chev") !== null,
            open: group.classList.contains("is-open"),
          })),
          explorerTree: document.getElementById("file-tree") !== null,
          galleryList: document.getElementById("example-list") !== null,
          stdList: document.getElementById("std-list") !== null && document.getElementById("std-filter") !== null,
          outlineInSidebar: document.getElementById("outline").closest(".pg-sidebar") !== null,
          shareInSidebar: document.getElementById("share-link").closest(".pg-sidebar") !== null,
          downloadInSidebar: document.getElementById("download-side").closest(".pg-sidebar") !== null,
          wrapSetting: document.getElementById("wrap-toggle") !== null,
          panelTabs: [...document.querySelectorAll("#panel-tabs [data-tab]")].map((node) => node.dataset.tab),
          panelViews: [...document.querySelectorAll(".pg-panel-views > [data-view]")].map((node) => node.dataset.view),
          testsView: document.getElementById("tests") !== null && document.getElementById("tests-run-all") !== null,
          problemsBadge: document.querySelector("[data-badge='problems']") !== null,
          wasmReadout: document.querySelector("[data-role='status-wasm']") !== null,
          problemsButton: document.getElementById("problems-toggle") !== null,
          loadBesideInput: document.getElementById("stdin-load").closest("#stdin-box") !== null,
          topbarClean: document.querySelector(".topbar #run, .topbar #example, .topbar #stdin") === null,
          hintGone: document.querySelector(".pg-hint") === null,
          oneRunButton: [...document.querySelectorAll("button")]
            .filter((button) => button.textContent.trim() === "Run").length,
          oldButtonsGone: document.getElementById("format") === null && document.getElementById("rename") === null,
        };
      })()`);
      assert.notEqual(shape, null, "the IDE's structural nodes must all exist");
      assert.deepEqual(shape.order, Array(14).fill(true));
      assert.equal(shape.nameInTitlebar, true, "the program's name must sit in the title bar");
      assert.equal(shape.runInTitlebar, true, "Run must sit in the title bar");
      assert.equal(shape.formatInTitlebar, true, "Format must be reachable from the title bar");
      assert.equal(shape.shareInTitlebar, true, "Share must be reachable from the title bar");
      assert.equal(shape.downloadInTitlebar, true, "Download must sit in the title bar");
      assert.deepEqual(
        shape.sections.map((sec) => sec.sec),
        ["explorer", "outline", "tools"],
        "the sidebar must stack exactly the three collapsible sections",
      );
      for (const sec of shape.sections) {
        assert.equal(sec.chevron, true, `the ${sec.sec} section header must carry a chevron`);
        assert.equal(sec.ariaExpanded, "true", `the ${sec.sec} section must start expanded`);
        assert.equal(sec.open, true, `the ${sec.sec} section must start open`);
      }
      assert.deepEqual(
        shape.groups.map((group) => group.group),
        ["project", "examples", "std"],
        "the Explorer must carry exactly the three collapsible groups",
      );
      for (const group of shape.groups) {
        assert.equal(group.chevron, true, `the ${group.group} group header must carry a chevron`);
        assert.equal(group.ariaExpanded, "true", `the ${group.group} group must start expanded`);
      }
      assert.equal(shape.explorerTree, true, "the Explorer's project group must carry the file tree");
      assert.equal(shape.galleryList, true, "the Examples group must carry the gallery tree");
      assert.equal(shape.stdList, true, "the Std group must carry the unit list and its filter");
      assert.equal(shape.outlineInSidebar, true, "the Outline must be a sidebar section");
      assert.equal(shape.shareInSidebar, true, "the share link must live in the Tools section");
      assert.equal(shape.downloadInSidebar, true, "the Tools section must carry the .wasm download");
      assert.equal(shape.wrapSetting, true, "the Tools section must carry the wrap setting");
      assert.deepEqual(
        shape.panelTabs,
        ["output", "problems", "input", "exports", "module", "tests", "debug"],
        "the panel must carry exactly the seven tool tabs",
      );
      assert.deepEqual(shape.panelViews, shape.panelTabs, "every panel tab must have a view");
      assert.equal(shape.testsView, true, "the Tests tab must carry the suite list and its Run-all control");
      assert.equal(shape.problemsBadge, true, "the Problems tab must wear the count badge");
      assert.equal(shape.wasmReadout, true, "the status bar must carry the module's size readout");
      assert.equal(shape.problemsButton, true, "the status bar must carry the problems shortcut");
      assert.equal(shape.loadBesideInput, true, "the Load-file control must stay with the input view");
      assert.equal(shape.topbarClean, true, "the topbar must not carry the page's controls");
      assert.equal(shape.hintGone, true, "the bottom help block must stay gone");
      assert.equal(shape.oneRunButton, 1, "the page must carry exactly one Run button");
      assert.equal(shape.oldButtonsGone, true, "the Format/Rename buttons must stay out of the title bar");
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: the editor is the protagonist — the regions trade height, the editor keeps the majority", { skip }, async () => {
    // The IDE law in numbers, not words: at a desktop window the code pane
    // owns the majority of the viewport (55%+), the sidebar sits beside the
    // workbench (not above it), both separators really trade pixels (drag
    // and arrow keys), a run may fill the panel but must not shrink the
    // editor back, the editor keeps a 240px floor however the panel is
    // dragged, and a collapsed region is GONE (the editor takes its
    // height). The numbers here are regression pins: if the editor loses
    // height to the chrome again, this test says so.
    const page = await browser.open({ url: `${server.origin}/playground/`, width: 1440, height: 900 });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      const geo = await page.evaluate(`(() => {
        const box = (sel) => document.querySelector(sel).getBoundingClientRect();
        const editor = box("#editor");
        const sidebar = box(".pg-sidebar");
        const workbench = box(".pg-workbench");
        const panel = box(".pg-panel");
        const app = document.querySelector(".pg-app");
        const explorer = box(".pg-sec[data-sec='explorer']");
        const tools = box(".pg-sec[data-sec='tools']");
        return {
          viewport: { w: window.innerWidth, h: window.innerHeight },
          editor: editor.height,
          editorTop: editor.top,
          sidebarRight: sidebar.right,
          workbenchLeft: workbench.left,
          sectionsVisible: explorer.width > 0 && explorer.height > 0 && tools.bottom <= app.getBoundingClientRect().bottom + 1,
          panelOpen: !app.classList.contains("is-panel-collapsed"),
          panelH: panel.height,
          frameH: box(".pg-frame").height,
          pageScroll: document.documentElement.scrollHeight - document.documentElement.clientHeight,
          sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          statusbarH: box(".pg-statusbar").height,
          titlebarH: box(".pg-titlebar").height,
          badgeHidden: document.querySelector("[data-badge='problems']").hidden,
          problemsHidden: document.getElementById("problems-toggle").hidden,
          wasmShown: !document.querySelector("[data-role='status-wasm']").hidden,
        };
      })()`);
      assert.ok(geo.editor >= 400, `the editor must be tall at 1440x900, got ${geo.editor}px`);
      assert.ok(
        geo.editor >= geo.viewport.h * 0.55,
        `the editor must own at least 55% of the viewport, got ${geo.editor}/${geo.viewport.h}`,
      );
      assert.ok(
        geo.sidebarRight <= geo.workbenchLeft + 1,
        `the sidebar must sit beside the workbench, not above it (${geo.sidebarRight} vs ${geo.workbenchLeft})`,
      );
      assert.equal(geo.sectionsVisible, true, "the stacked sections must all be visible at desktop width");
      assert.equal(geo.panelOpen, true, "the first run must open the bottom panel");
      assert.equal(geo.pageScroll, 0, "the framed page must not scroll at 1440x900");
      assert.equal(geo.sideways, 0, "the page must not overflow sideways");
      assert.ok(geo.titlebarH <= 60 && geo.statusbarH <= 60, "the chrome rows must stay slim");
      assert.equal(geo.badgeHidden, true, "a clean run must not wear the problems badge");
      assert.equal(geo.problemsHidden, true, "a clean run must hide the problems shortcut");
      assert.equal(geo.wasmShown, true, "a run must name the module's size in the status bar");

      // A run fills the panel; the editor keeps its height.
      const before = geo.editor;
      await page.evaluate("document.getElementById('run').click()");
      await page.waitFor("document.querySelector('#output .detail') !== null");
      await new Promise((resolve) => setTimeout(resolve, 800));
      const after = await page.evaluate("document.querySelector('#editor').getBoundingClientRect().height");
      assert.ok(after >= before - 2, `a run must not shrink the editor, ${before} -> ${after}`);

      // The panel's separator trades pixels: a drag grows the panel (up to
      // its cap), an ArrowDown press gives the editor its room back, and
      // however far the panel is dragged the editor keeps its floor.
      const dragged = await page.evaluate(`(() => {
        const bar = document.getElementById('pg-split');
        const panel = document.querySelector('.pg-panel');
        const before = panel.getBoundingClientRect().height;
        bar.dispatchEvent(new PointerEvent('pointerdown', { clientY: 400, bubbles: true, pointerId: 1 }));
        bar.dispatchEvent(new PointerEvent('pointermove', { clientY: 200, bubbles: true, pointerId: 1 }));
        bar.dispatchEvent(new PointerEvent('pointerup', { clientY: 200, bubbles: true, pointerId: 1 }));
        const afterDrag = panel.getBoundingClientRect().height;
        const editorAtMax = document.querySelector('#editor').getBoundingClientRect().height;
        bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        const afterKey = panel.getBoundingClientRect().height;
        return { before, afterDrag, afterKey, editorAtMax };
      })()`);
      assert.ok(
        dragged.afterDrag > dragged.before + 50,
        `dragging the separator up must grow the panel, ${dragged.before} -> ${dragged.afterDrag}`,
      );
      assert.ok(
        dragged.afterKey < dragged.afterDrag,
        `ArrowDown on the separator must shrink the panel, ${dragged.afterDrag} -> ${dragged.afterKey}`,
      );
      assert.ok(
        dragged.editorAtMax >= 240,
        `the editor must keep its floor however the panel is dragged, got ${dragged.editorAtMax}px`,
      );

      // The sidebar's separator trades pixels the same way, horizontally.
      const side = await page.evaluate(`(() => {
        const bar = document.getElementById('pg-side-split');
        const sidebar = document.querySelector('.pg-sidebar');
        const before = sidebar.getBoundingClientRect().width;
        bar.dispatchEvent(new PointerEvent('pointerdown', { clientX: 300, bubbles: true, pointerId: 1 }));
        bar.dispatchEvent(new PointerEvent('pointermove', { clientX: 420, bubbles: true, pointerId: 1 }));
        bar.dispatchEvent(new PointerEvent('pointerup', { clientX: 420, bubbles: true, pointerId: 1 }));
        const afterDrag = sidebar.getBoundingClientRect().width;
        bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        const afterKey = sidebar.getBoundingClientRect().width;
        return { before, afterDrag, afterKey };
      })()`);
      assert.ok(
        side.afterDrag > side.before + 50,
        `dragging the sidebar's edge must widen it, ${side.before} -> ${side.afterDrag}`,
      );
      assert.ok(
        side.afterKey < side.afterDrag,
        `ArrowLeft on the separator must narrow the sidebar, ${side.afterDrag} -> ${side.afterKey}`,
      );

      // A collapsed region is gone: the toggles take the sidebar and the
      // panel off the page entirely, and the editor takes their height.
      const collapse = await page.evaluate(`(() => {
        const app = document.querySelector('.pg-app');
        const editorBefore = document.querySelector('#editor').getBoundingClientRect().height;
        document.getElementById('tb-sidebar').click();
        const sidebarGone = getComputedStyle(document.querySelector('.pg-sidebar')).display === 'none';
        const editorWider = document.querySelector('#editor').getBoundingClientRect().width;
        document.getElementById('tb-sidebar').click();
        const sidebarBack = getComputedStyle(document.querySelector('.pg-sidebar')).display !== 'none';
        document.getElementById('tb-panel').click();
        const panelGone = app.classList.contains('is-panel-collapsed') &&
          getComputedStyle(document.querySelector('.pg-panel')).display === 'none';
        const editorTaller = document.querySelector('#editor').getBoundingClientRect().height;
        document.getElementById('tb-panel').click();
        const panelBack = !app.classList.contains('is-panel-collapsed');
        return { editorBefore, sidebarGone, editorWider, sidebarBack, panelGone, editorTaller, panelBack };
      })()`);
      assert.equal(collapse.sidebarGone, true, "the sidebar toggle must take the sidebar off the page");
      assert.equal(collapse.sidebarBack, true, "the sidebar toggle must bring it back");
      assert.ok(
        collapse.editorWider >= 1159,
        `a collapsed sidebar must hand its width to the editor, got ${collapse.editorWider}px`,
      );
      assert.equal(collapse.panelGone, true, "the panel toggle must take the panel off the page");
      assert.equal(collapse.panelBack, true, "the panel toggle must bring it back");
      assert.ok(
        collapse.editorTaller > collapse.editorBefore,
        `a collapsed panel must hand its height to the editor, ${collapse.editorBefore} -> ${collapse.editorTaller}`,
      );

      // A collapsed SECTION is gone the same way: the header's chevron
      // takes the body off the page (display:none, so its rows leave the
      // tab order too), aria-expanded follows, a second click restores,
      // and the choice persists in the shell's storage — a reload lands
      // in the shape the visitor left.
      const sections = await page.evaluate(`(() => {
        const section = document.querySelector('.pg-sec[data-sec="tools"]');
        const toggle = section.querySelector('.pg-sec-toggle');
        const body = section.querySelector('.pg-sec-body');
        const before = { open: section.classList.contains('is-open'), aria: toggle.getAttribute('aria-expanded'), bodyH: body.getBoundingClientRect().height };
        toggle.click();
        const closed = { open: section.classList.contains('is-open'), aria: toggle.getAttribute('aria-expanded'), bodyH: body.getBoundingClientRect().height, display: getComputedStyle(body).display };
        const stored = window.localStorage.getItem('rho.playground.shell') ?? '';
        toggle.click();
        const restored = { open: section.classList.contains('is-open'), aria: toggle.getAttribute('aria-expanded'), bodyH: body.getBoundingClientRect().height };
        return { before, closed, restored, storedHasTools: stored.includes('"tools":false') };
      })()`);
      assert.equal(sections.before.open, true, "the Tools section must start open");
      assert.equal(sections.before.aria, "true", "the open section's aria-expanded is true");
      assert.equal(sections.closed.open, false, "the chevron must close the section");
      assert.equal(sections.closed.aria, "false", "the closed section's aria-expanded is false");
      assert.equal(sections.closed.display, "none", "a closed section's body must leave the layout");
      assert.equal(sections.closed.bodyH, 0, "a closed section's body must hold no height");
      assert.equal(sections.storedHasTools, true, "the closed choice must persist in the shell's storage");
      assert.equal(sections.restored.open, true, "a second click must reopen the section");
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }

    // The same majority law at a laptop's window: 55% of 1280x720 too.
    const laptop = await browser.open({ url: `${server.origin}/playground/`, width: 1280, height: 720 });
    try {
      await laptop.waitFor("document.querySelector('#output .value') !== null");
      const share = await laptop.evaluate(
        "document.querySelector('#editor').getBoundingClientRect().height / window.innerHeight",
      );
      assert.ok(share >= 0.55, `the editor must own 55% of a 1280x720 viewport, got ${(share * 100).toFixed(1)}%`);
      assert.deepEqual(laptop.problems, []);
    } finally {
      await laptop.close();
    }

    // Stacked widths: the editor keeps its dominant window (62% of the
    // viewport, clamped into 320..440), the separators stand down, the
    // sidebar is an off-canvas drawer the title bar's toggle opens over a
    // dimmed backdrop, and nothing overflows sideways.
    for (const [width, height] of [[390, 844], [900, 600]]) {
      const stacked = await browser.open({ url: `${server.origin}/playground/`, width, height });
      try {
        await stacked.waitFor("document.querySelector('#output .value') !== null");
        const got = await stacked.evaluate(`(() => {
          const editor = document.querySelector('#editor').getBoundingClientRect();
          const sidebar = document.querySelector('.pg-sidebar').getBoundingClientRect();
          return {
            editor: editor.height,
            splitXHidden: getComputedStyle(document.getElementById('pg-side-split')).display === 'none',
            splitYHidden: getComputedStyle(document.getElementById('pg-split')).display === 'none',
            drawerOff: sidebar.left < 0,
            sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        })()`);
        const floor = Math.min(440, Math.max(320, Math.round(height * 0.62)));
        assert.ok(
          got.editor >= floor - 2 && got.editor <= floor + 2,
          `the editor must hold its ${floor}px stacked window at ${width}x${height}, got ${got.editor}px`,
        );
        assert.equal(got.splitXHidden, true, `the sidebar's separator must hide at ${width}x${height}`);
        assert.equal(got.splitYHidden, true, `the panel's separator must hide at ${width}x${height}`);
        assert.equal(got.drawerOff, true, `the sidebar must start off-canvas at ${width}x${height}`);
        assert.equal(got.sideways, 0, `the page must not overflow sideways at ${width}x${height}`);
        // The drawer opens over the backdrop (a 160ms transform — the walk
        // waits it out) and Escape closes it.
        await stacked.evaluate("document.getElementById('tb-sidebar').click()");
        await stacked.waitFor("document.querySelector('.pg-sidebar').getBoundingClientRect().left >= 0");
        assert.equal(
          await stacked.evaluate("!document.getElementById('pg-backdrop').hidden"),
          true,
          `the drawer must dim the page at ${width}x${height}`,
        );
        await stacked.evaluate(
          "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))",
        );
        await stacked.waitFor("document.querySelector('.pg-sidebar').getBoundingClientRect().left < 0");
        assert.equal(
          await stacked.evaluate("document.getElementById('pg-backdrop').hidden"),
          true,
          `Escape must close the drawer at ${width}x${height}`,
        );
      } finally {
        await stacked.close();
      }
    }

    // Under load the two laws bite: a program with many declarations must
    // show a real outline in its sidebar view (tall, scrolling in place —
    // not the old two-row sliver), and a run whose output overflows must
    // spend the panel's cap before anything hides behind an internal
    // scroll, with the editor keeping its floor.
    const manyFns = Array.from(
      { length: 34 },
      (_, i) => `fn helper_${i + 1}(n: i32) -> i32 {\n  n + ${i + 1}\n}`,
    ).join("\n\n");
    const bigSource = `fn pad(n: i32) -> i32 {\n  n\n}\n\n${manyFns}\n\nfn main() -> i32 {\n  helper_1(1)\n}\n`;
    const bigPage = await browser.open({
      url: `${server.origin}/playground/?code=${encodeURIComponent(bigSource)}`,
      width: 1440,
      height: 900,
    });
    try {
      await bigPage.waitFor("document.querySelector('#output .value') !== null");
      const outline = await bigPage.evaluate(`(async () => {
        window.rhoPlayground.ui.setView('outline');
        await new Promise((resolve) => setTimeout(resolve, 120));
        const section = document.querySelector('.pg-sec[data-sec="outline"]');
        const body = document.getElementById('outline');
        const box = section.querySelector('.pg-sec-body').getBoundingClientRect();
        return {
          h: box.height,
          sh: body.scrollHeight,
          ch: body.clientHeight,
          open: section.classList.contains('is-open'),
          aria: section.querySelector('.pg-sec-toggle').getAttribute('aria-expanded'),
        };
      })()`);
      assert.equal(outline.open, true, "the outline section must be open when the shell reveals it");
      assert.equal(outline.aria, "true", "the outline header's aria-expanded must follow");
      assert.ok(
        outline.h >= 140,
        `the outline section must hold real height beside a long program, got ${outline.h}px`,
      );
      assert.ok(
        outline.sh > outline.ch,
        `the outline must scroll in place when the declarations outrun it, ${outline.ch}/${outline.sh}`,
      );
      const chatty =
        "fn main() -> i32 {\n  let mut i = 0;\n  while i < 40 {\n    println(\"line ${i}\");\n    i += 1;\n  }\n  0\n}\n";
      await bigPage.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(chatty)})`);
      await bigPage.click("#run");
      await bigPage.waitFor("document.querySelectorAll('#output .printed').length > 0");
      await new Promise((resolve) => setTimeout(resolve, 600));
      const grown = await bigPage.evaluate(`(() => {
        const panel = document.querySelector('.pg-panel').getBoundingClientRect();
        const editor = document.querySelector('#editor').getBoundingClientRect();
        const frame = document.querySelector('.pg-frame').getBoundingClientRect();
        const needed = document.querySelector('#output').scrollHeight + 32;
        const cap = Math.round(frame.height * 0.42);
        return { panelH: panel.height, editorH: editor.height, needed, cap };
      })()`);
      assert.ok(
        grown.panelH >= Math.min(grown.needed, grown.cap) - 2,
        `the panel must spend its cap before hiding output behind a scroll, height ${grown.panelH} vs content ${grown.needed} (cap ${grown.cap})`,
      );
      assert.ok(
        grown.panelH <= grown.cap + 2,
        `the grown panel must still respect its cap, got ${grown.panelH}/${grown.cap}`,
      );
      assert.ok(
        grown.editorH >= 240,
        `the editor must keep its floor when the panel grows, got ${grown.editorH}px`,
      );
      assert.deepEqual(bigPage.problems, []);
    } finally {
      await bigPage.close();
    }
  });

  it("playground: the editor's keyboard laws — Tab indents, Escape releases, the save chord formats", { skip }, async () => {
    // The tab-trap law: inside the editor Tab indents (a code editor must
    // not lose the keystroke), so Escape is the way a keyboard visitor
    // leaves — it releases the focus rather than doing nothing. And the
    // save chord belongs to the editor: Ctrl/Cmd+S claims the browser's
    // save dialog (the key must at least never reach it) and runs the
    // Format action, whose hover button and context-menu item name the
    // chord at the point of use.
    const page = await browser.open({ url: `${server.origin}/playground/`, width: 1440, height: 900 });
    try {
      await page.waitFor("document.querySelector('#output .detail') !== null");
      const report = await page.evaluate(`(() => {
        const content = document.querySelector('.cm-content');
        const pg = window.rhoPlayground;
        const press = (init) => {
          const ev = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
          content.dispatchEvent(ev);
          return ev.defaultPrevented;
        };
        const out = {};
        // Tab indents: the caret sits on a line, the press moves the text.
        const source = pg.editor.getText();
        pg.editor.setCaret(source.indexOf('fn main'));
        content.focus();
        press({ key: 'Tab', code: 'Tab' });
        out.tabIndents = pg.editor.getText() !== source;
        pg.editor.setText(source);
        // Escape releases: with the caret collapsed nothing inside the
        // editor wants the key, so it must hand the focus back.
        content.focus();
        press({ key: 'Escape', keyCode: 27 });
        out.escapeReleases = document.activeElement !== content;
        // The save chord is claimed before the language service answers:
        // a browser save dialog must be unreachable from the editor.
        const messy = 'fn   main( )   ->   i32 {\\n\\n\\n  1+2\\n}\\n';
        pg.editor.setText(messy);
        content.focus();
        out.saveClaimed = press({ key: 's', code: 'KeyS', ctrlKey: true });
        // The run chord still runs from inside the editor.
        out.runClaimed = press({ key: 'Enter', code: 'Enter', ctrlKey: true });
        // The hover toolbar's buttons name their chords in the tooltips.
        const runButton = document.querySelector('.pg-hover-run');
        const formatButton = document.querySelector('.pg-hover-format');
        out.titles = { run: runButton?.getAttribute('title'), format: formatButton?.getAttribute('title') };
        out.messy = messy;
        return out;
      })()`);
      assert.equal(report.tabIndents, true, "Tab must indent inside the editor, not leave it");
      assert.equal(report.escapeReleases, true, "Escape must release the editor's tab trap");
      assert.equal(report.saveClaimed, true, "Ctrl/Cmd+S must be claimed inside the editor");
      assert.equal(report.runClaimed, true, "Ctrl/Cmd+Enter must run from inside the editor");
      assert.match(report.titles.run ?? "", /Ctrl\+Enter/, "the Run hover button must name its chord");
      assert.match(report.titles.format ?? "", /Ctrl\+S/, "the Format hover button must name the save chord");
      // The claimed save chord actually formatted: the messy spacing is
      // gone once the language service answers.
      await page.waitFor("window.rhoPlayground.editor.getText() !== 'fn   main( )   ->   i32 {\\n\\n\\n  1+2\\n}\\n'");
      const formatted = await page.evaluate("window.rhoPlayground.editor.getText()");
      assert.ok(
        formatted.startsWith("fn main() -> i32"),
        `Ctrl/Cmd+S must run Format, got ${JSON.stringify(formatted.slice(0, 40))}`,
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: the problem walk — F8 lands the caret with a pulse, a row's click pulses, Escape closes the panel", { skip }, async () => {
    // The problems walk's law: F8 steps the Problems tab's list (Shift
    // walks it back), every stop puts the caret on the diagnostic's span
    // and pulses the range (a one-beat wash that fades and goes), the
    // status line names the step; a row's click is the same jump. Escape
    // with the focus inside the bottom panel closes it — the desktop
    // editor's law — while the focus outside leaves it alone. The Tools
    // section names the chords (the keyboard block), so none hides.
    const page = await browser.open({ url: `${server.origin}/playground/`, width: 1440, height: 900 });
    try {
      await page.waitFor("document.querySelector('#output .detail') !== null");
      const program = 'fn main() -> i32 {\n  let x: i32 = "a";\n  let y: i32 = "b";\n  x + y\n}\n';
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      await page.click("#run");
      await page.waitFor("document.querySelectorAll('.cm-lintRange-error').length >= 2");
      await page.evaluate("window.rhoPlayground.ui.openPanel('problems')");
      await page.waitFor("document.querySelectorAll('#diagnostics li button').length >= 2");
      const caretLine = () =>
        page.evaluate(
          "window.rhoPlayground.editor.getText().slice(0, window.rhoPlayground.editor.selection().start).split('\\n').length",
        );
      // F8 from the body: the walk starts at the first problem, pulses it.
      await page.pressKey("F8", { code: "F8", windowsVirtualKeyCode: 119 });
      await page.waitFor("document.querySelector('.rho-pulse') !== null");
      assert.equal(await caretLine(), 2, "F8's first stop lands the caret on the first problem's line");
      assert.match(
        await page.evaluate("document.getElementById('status').textContent"),
        /Problem 1 of 2/,
        "the status line names the walk's step",
      );
      // The pulse is a beat, not a state: it fades and goes.
      await page.waitFor("document.querySelector('.rho-pulse') === null", 5000);
      // Next stop, and Shift walks back.
      await page.pressKey("F8", { code: "F8", windowsVirtualKeyCode: 119 });
      await page.waitFor("document.querySelector('.rho-pulse') !== null");
      assert.equal(await caretLine(), 3, "F8's second stop lands on the second problem's line");
      await page.pressKey("F8", { code: "F8", windowsVirtualKeyCode: 119, modifiers: 8 });
      await page.waitFor("document.querySelector('.rho-pulse') !== null");
      assert.equal(await caretLine(), 2, "Shift+F8 walks back to the first problem");
      await page.waitFor("document.querySelector('.rho-pulse') === null", 5000);
      // A row's click is the same jump, pulse included.
      await page.click("#diagnostics li button");
      await page.waitFor("document.querySelector('.rho-pulse') !== null");
      await page.waitFor("document.querySelector('.rho-pulse') === null", 5000);
      // Escape closes the panel only when the focus sits inside it.
      await page.evaluate("document.querySelector('#panel-tabs [data-tab=\\'problems\\']').focus()");
      await page.pressKey("Escape", { code: "Escape", windowsVirtualKeyCode: 27 });
      await page.waitFor("window.rhoPlayground.ui.panelOpen() === false");
      await page.evaluate("window.rhoPlayground.ui.openPanel('output')");
      await page.evaluate("document.querySelector('#tb-panel').focus()");
      await page.pressKey("Escape", { code: "Escape", windowsVirtualKeyCode: 27 });
      assert.equal(await page.evaluate("window.rhoPlayground.ui.panelOpen()"), true, "Escape outside the panel leaves it open");
      // The keyboard block names the walk's chord where the settings live.
      const keys = await page.evaluate(
        `[...document.querySelectorAll('.pg-key-row')].map((row) => row.textContent.trim())`,
      );
      assert.ok(
        keys.some((row) => /F8/.test(row) && /problem/i.test(row)),
        "the Tools keyboard block must name the F8 walk",
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: a docs card's ?code= link loads the program, and a project link opens its tabs", { skip }, async () => {
    // The docs cards' door (SITECODE): the build-time links land on the
    // playground with the card's program in the query — `code` the root
    // file, `file=` each further pane — and the playground must adopt it
    // exactly: the editor holds the source, a multi-file card opens as the
    // project it shows, and the loaded program runs.
    const main = "import \"geometry.rho\";\n\nfn main() -> i32 {\n  geometry.triangle(6, 4)\n}\n";
    const geometry = "pub fn triangle(base: i32, height: i32) -> i32 {\n  base * height / 2\n}\n";
    const query = `?code=${encodeURIComponent(main)}&file=${encodeURIComponent(`geometry.rho=${geometry}`)}`;
    const page = await browser.open({ url: `${server.origin}/playground/${query}` });
    try {
      await page.waitFor("window.rhoPlayground?.editor !== undefined", 60000);
      assert.equal(
        await page.evaluate("window.rhoPlayground.editor.getText()"),
        main,
        "the editor must hold the linked root file",
      );
      assert.deepEqual(
        await page.evaluate("window.rhoPlayground.project.files()"),
        ["main.rho", "geometry.rho"],
        "the linked project's panes must open as tabs",
      );
      await page.waitFor("document.querySelector('#output .value') !== null", 30000);
      assert.match(
        await page.evaluate("document.querySelector('#output .value').textContent"),
        /main\(\) → 12/,
        "the loaded project must run",
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }

    // A single-file link (the shape every gallery card carries) loads the
    // same way and runs; the editor holds the query's bytes verbatim.
    const single = 'fn main() -> i32 {\n  println("from a docs card");\n  5\n}\n';
    const singlePage = await browser.open({
      url: `${server.origin}/playground/?code=${encodeURIComponent(single)}`,
    });
    try {
      await singlePage.waitFor("window.rhoPlayground?.editor !== undefined", 60000);
      assert.equal(await singlePage.evaluate("window.rhoPlayground.editor.getText()"), single);
      await singlePage.waitFor("document.querySelector('#output .value') !== null", 30000);
      assert.match(
        await singlePage.evaluate("document.querySelector('#output .value').textContent"),
        /main\(\) → 5/,
      );
      assert.deepEqual(
        await singlePage.evaluate("window.rhoPlayground.project.files()"),
        ["main.rho"],
        "a single-file link stays a single file",
      );
      assert.deepEqual(singlePage.problems, []);
    } finally {
      await singlePage.close();
    }
  });

  it("playground: every page kind's snippet link lands its code — one click-through per surface", { skip }, async () => {
    // The SITECODE click-through, one representative snippet per page kind:
    // the anchor hrefs are prerendered (the markup test above holds their
    // payloads to the shown sources), so this walk proves the last hop —
    // that a real navigation to each link makes the playground adopt the
    // code. The kinds: the landing, the guide, the spec (its formatter
    // card's after-slice), the examples gallery, the std index, a std
    // unit's doc fence, a std unit's source panel (?std=), the api
    // reference's doc fence and the bench page's kernel card.
    const decodeEntities = (text) =>
      text
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&#39;", "'")
        .replaceAll("&amp;", "&");
    const pageHtml = (path) => readFileSync(join(DIST, path), "utf8");
    const shownOf = (figure) =>
      decodeEntities(
        (figure.match(/<pre class="code[^"]*"><code>([\s\S]*?)<\/code><\/pre>/)?.[1] ?? "").replace(
          /<\/?span[^>]*>/g,
          "",
        ),
      );
    const firstLinkedFigure = (html, selector) =>
      [...html.matchAll(/<figure class="(?:code-card|api-doc-code)[^"]*"[^>]*>[\s\S]*?<\/figure>/g)]
        .map((m) => m[0])
        .find((figure) => figure.includes("btn-card-pg") && (selector === undefined || selector(figure)));
    const firstLink = (html, selector) => {
      const figure = firstLinkedFigure(html, selector);
      return figure === undefined ? undefined : /btn-card-pg" href="([^"]+)"/.exec(figure)?.[1];
    };
    const afterSliceOf = (shown, marker) => {
      const lines = shown.split("\n");
      const at = lines.findIndex((line) => line.startsWith(marker));
      assert.ok(at !== -1, "the formatter card's marker matches no shown line");
      return lines.slice(at + 1).join("\n").replace(/^\n+/, "");
    };
    // The page kinds: [label, page path, figure filter, ready condition,
    // expected editor text]. `editorExpected === undefined` reads the
    // clicked figure's own shown source (the payload the markup test
    // already proved the href carries); the two generated-surface kinds
    // pin their text explicitly (the source panel's editor shows the
    // unit's tab, and its adoption is async — the ready condition waits
    // for the unit tab before reading).
    const unitSource = readFileSync(join(SITE, "..", "..", "std", "arrays.rho"), "utf8");
    const fmtFigure = pageHtml("docs/spec/index.html").match(/<figure class="code-card" data-open-after[\s\S]*?<\/figure>/)[0];
    const kinds = [
      ["landing", "index.html", undefined, undefined, undefined],
      ["guide", "docs/guide/index.html", undefined, undefined, undefined],
      [
        "spec formatter card (after-slice)",
        "docs/spec/index.html",
        (f) => f.includes("data-open-after"),
        undefined,
        afterSliceOf(shownOf(fmtFigure), "// after `rho fmt`"),
      ],
      ["examples", "docs/examples/index.html", undefined, undefined, undefined],
      ["std index", "std/index.html", undefined, undefined, undefined],
      ["std unit doc fence", "std/fmt/index.html", (f) => f.includes("api-doc-code"), undefined, undefined],
      [
        "std unit source panel (?std=)",
        "std/arrays/index.html",
        undefined,
        "window.rhoPlayground.project.files().length === 2",
        unitSource,
      ],
      ["api doc fence", "api/index.html", undefined, undefined, undefined],
      ["bench kernel", "bench/index.html", undefined, undefined, undefined],
    ];
    for (const [label, path, selector, ready, editorExpected] of kinds) {
      // The source panel's link sits in its bar (not a figure), so the href
      // comes from there; every other kind reads its figure's anchor.
      const href =
        path === "std/arrays/index.html"
          ? /std-src-bar">\s*<a[^>]*href="([^"]+)"/.exec(pageHtml(path))?.[1]
          : firstLink(pageHtml(path), selector);
      assert.ok(href !== undefined, `${label}: no snippet link to click through`);
      // The href is relative to the page's own directory.
      const url = new URL(href, `${server.origin}/${path.replace(/index\.html$/, "")}`);
      const page = await browser.open({ url: url.href });
      try {
        await page.waitFor("window.rhoPlayground?.editor !== undefined", 60000);
        if (ready !== undefined) await page.waitFor(ready, 30000);
        const text = await page.evaluate("window.rhoPlayground.editor.getText()");
        const expectedText =
          editorExpected ??
          shownOf(
            firstLinkedFigure(pageHtml(path), selector) ??
              (() => {
                throw new Error(`${label}: the clicked figure vanished`);
              })(),
          );
        assert.equal(text, expectedText, `${label}: the editor does not hold the linked source`);
        assert.deepEqual(page.problems, [], `${label}: the click-through threw page errors`);
      } finally {
        await page.close();
      }
    }
  });

  it("playground: what a program prints reaches the page", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      await page.evaluate(
        "window.rhoPlayground.editor.setText('fn main() -> i32 {\\n  println(\"hello from rho\");\\n  println(3.5);\\n  0\\n}\\n')",
      );
      await page.click("#run");
      await page.waitFor("document.querySelector('#output .printed') !== null");
      assert.match(
        await page.evaluate("document.querySelector('#output .printed').textContent"),
        /hello from rho\n3\.5\n/,
      );
      assert.match(
        await page.evaluate("document.querySelector('#output .value').textContent"),
        /main\(\) → 0/,
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: the debugger parks at a gutter breakpoint, shows the locals, steps, and continues", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("window.rhoPlayground?.debug !== undefined", 60000);
      // The debuggee parks a worker in Atomics.wait, which needs the
      // cross-origin isolation the server headers carry on this route.
      await page.waitFor("window.crossOriginIsolated === true", 30000);
      await page.waitFor("window.rhoPlayground.debug.available() === true", 30000);
      // The first example's plain run (the page's auto-run) settles before
      // the debugged run replaces the Output tab's content.
      await page.waitFor("document.querySelector('#output .value') !== null", 60000);
      // A callee the inliner keeps (the body budget rules a long accumulator
      // chain a call): stepping in needs a callee frame to enter.
      const program =
        "fn main() -> i32 {\n  let mut total = 0;\n  let mut i = 0;\n  while i < 3 {\n    total += bump(total, i);\n    i += 1;\n  }\n  total\n}\n\nfn bump(t: i32, k: i32) -> i32 {\n  let mut acc = t;\n" +
        "  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc\n}\n";
      await page.evaluate(`window.rhoPlayground.debug.toggle(true)`);
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      // A gutter breakpoint on the loop's call line (the gutter click's own
      // toggle path); the marker renders.
      const bpLine = program.split("\n").findIndex((l) => l.includes("total += bump(total, i);")) + 1;
      const bumpBodyLine = program.split("\n").findIndex((l) => l.includes("let mut acc = t;")) + 1;
      await page.evaluate(`window.rhoPlayground.debug.breakpoint(${bpLine})`);
      await page.waitFor("document.querySelectorAll('.cm-debug-dot').length === 1");
      const bpState = await page.evaluate("window.rhoPlayground.debug.state().breakpoints['main.rho']");
      assert.deepEqual(bpState, [bpLine]);

      // Run: the instrumented compile parks the debuggee at the breakpoint.
      await page.evaluate("window.rhoPlayground.debug.run()");
      await page.waitFor("window.rhoPlayground.debug.phase() === 'stopped'", 60000);
      await page.waitFor("window.rhoPlayground.debug.state().locals.length > 0", 30000);
      const stop = await page.evaluate("window.rhoPlayground.debug.state().stop");
      assert.equal(stop.line, bpLine, `the stop must sit on the breakpoint line, got ${JSON.stringify(stop)}`);
      assert.equal(stop.functionName, "main");
      assert.equal(stop.file, "main.rho");
      // The stopped line wears the wash in the editor.
      await page.waitFor("document.querySelector('.rho-debug-stop-line') !== null");
      // The locals read the parked frame's shadow block BEFORE the stopped
      // statement runs: i = 0, total = 0.
      const locals = await page.evaluate("window.rhoPlayground.debug.state().locals");
      const byName = Object.fromEntries(locals.map((l) => [l.name, l.display]));
      assert.equal(byName["i"], "0");
      assert.equal(byName["total"], "0");

      // Step in: the call enters bump's body, and the shadow call stack
      // carries the caller's frame (innermost first, mapped to its file).
      await page.evaluate("window.rhoPlayground.debug.resume('stepIn')");
      await page.waitFor("window.rhoPlayground.debug.phase() === 'stopped'", 30000);
      await page.waitFor("window.rhoPlayground.debug.state().locals.length > 0", 30000);
      const steppedStop = await page.evaluate("window.rhoPlayground.debug.state().stop");
      assert.equal(steppedStop.functionName, "bump", `the step must enter bump, got ${JSON.stringify(steppedStop)}`);
      assert.ok(steppedStop.line >= bumpBodyLine, `the step must land in bump's body, got ${JSON.stringify(steppedStop)}`);
      const stack = await page.evaluate("window.rhoPlayground.debug.state().stack");
      assert.ok(stack.length >= 1, "the in-flight call carries the shadow frame");
      assert.equal(stack[0].name, "main");
      const steppedLocals = await page.evaluate("window.rhoPlayground.debug.state().locals");
      const steppedByName = Object.fromEntries(steppedLocals.map((l) => [l.name, l.display]));
      assert.equal(steppedByName["t"], "0");
      assert.equal(steppedByName["k"], "0");

      // Continue: the run goes to the breakpoint's next hit, where a
      // variable's value has moved under the park.
      await page.evaluate("window.rhoPlayground.debug.resume('run')");
      await page.waitFor("window.rhoPlayground.debug.phase() === 'stopped'", 30000);
      await page.waitFor("window.rhoPlayground.debug.state().locals.length > 0", 30000);
      const secondStop = await page.evaluate("window.rhoPlayground.debug.state().stop");
      assert.equal(secondStop.line, bpLine, `the second hit must sit on the breakpoint line, got ${JSON.stringify(secondStop)}`);
      const secondLocals = await page.evaluate("window.rhoPlayground.debug.state().locals");
      const secondByName = Object.fromEntries(secondLocals.map((l) => [l.name, l.display]));
      assert.equal(secondByName["i"], "1", `i must have advanced to 1, got ${JSON.stringify(secondByName)}`);
      assert.equal(secondByName["total"], "0");

      // The loop's remaining iterations hit the same breakpoint once more
      // before the run can finish.
      await page.evaluate("window.rhoPlayground.debug.resume('run')");
      await page.waitFor("window.rhoPlayground.debug.phase() === 'stopped'", 30000);
      // The time-limit law: a park suspends the run budget, so the stop
      // outlives the plain run's 5-second limit (a plain run would have
      // been stopped by now), and resuming spends only the remainder.
      await new Promise((resolve) => setTimeout(resolve, 5600));
      assert.equal(
        await page.evaluate("window.rhoPlayground.debug.phase()"),
        "stopped",
        "a parked run must survive past the plain run's time limit",
      );
      await page.evaluate("window.rhoPlayground.debug.resume('run')");

      // Continue: the loop runs to the end and the Output tab answers.
      await page.evaluate("window.rhoPlayground.debug.resume('run')");
      await page.waitFor("window.rhoPlayground.debug.phase() === 'exited'", 30000);
      await page.waitFor("document.querySelector('#output .value') !== null");
      assert.match(
        await page.evaluate("document.querySelector('#output .value').textContent"),
        // total = 2*total + 14*i per iteration (bump returns t + 14*k): 0,
        // then 0, then 14, then 2*14 + 28 = 56.
        /main\(\) → 56/,
      );
      // The debugged run's cost line reports the RUNNING time (parks
      // excluded) and the heap balanced.
      assert.match(
        await page.evaluate("document.querySelector('#output .detail').textContent"),
        /ran in \d+\.\d{2} ms · 0 objects alive/,
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: the program input (stdin) textarea reaches readLine()", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      await page.evaluate(
        "window.rhoPlayground.editor.setText('fn main() -> i32 {\\n  let line = readLine();\\n  print(line);\\n  print(\"\\\\n\");\\n  line.len()\\n}\\n')",
      );
      await page.type("#stdin", "typed input\nand a second line\n");
      await page.click("#run");
      await page.waitFor("document.querySelector('#output .printed') !== null");
      // The first call serves the textarea's first line; the rest stays unread.
      assert.match(
        await page.evaluate("document.querySelector('#output .printed').textContent"),
        /typed input\n/,
      );
      assert.match(
        await page.evaluate("document.querySelector('#output .value').textContent"),
        /main\(\) → 11/,
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: a program that prints a PPM renders it on a canvas, and a broken header keeps the text view", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      // Two pixels through the byte-to-character cast: (255,0,0) then
      // (200,80,255) — the high bytes prove the UTF-8 round trip carries
      // them one to one, and the readback proves the canvas holds them.
      const ppmProgram = [
        "fn main() -> i32 {",
        '  print("P6\\n2 1\\n255\\n");',
        "  print(255 as byte as char);",
        "  print(0 as byte as char);",
        "  print(0 as byte as char);",
        "  print(200 as byte as char);",
        "  print(80 as byte as char);",
        "  print(255 as byte as char);",
        "  0",
        "}",
        "",
      ].join("\n");
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(ppmProgram)})`);
      await page.click("#run");
      await page.waitFor("document.querySelector('#output .pg-media-canvas') !== null");
      assert.equal(
        await page.evaluate("document.querySelector('#output .pg-media')?.getAttribute('data-kind')"),
        "image",
      );
      assert.match(
        await page.evaluate("document.querySelector('#output .pg-media-note').textContent"),
        /PPM 2×1/,
      );
      const pixels = await page.evaluate(
        "(() => { const d = document.querySelector('#output .pg-media-canvas').getContext('2d').getImageData(0, 0, 2, 1).data; return Array.from(d); })()",
      );
      assert.deepEqual(pixels, [255, 0, 0, 255, 200, 80, 255, 255]);
      // The value and detail lines still follow the media view.
      assert.match(
        await page.evaluate("document.querySelector('#output .value').textContent"),
        /main\(\) → 0/,
      );

      // A header that breaks after the magic falls back to the plain text
      // view, with no error noise anywhere.
      const brokenProgram = [
        "fn main() -> i32 {",
        '  print("P6\\nwide tall\\n255\\nnot really a raster");',
        "  0",
        "}",
        "",
      ].join("\n");
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(brokenProgram)})`);
      await page.click("#run");
      await page.waitFor("document.querySelector('#output .printed') !== null");
      assert.equal(await page.evaluate("document.querySelector('#output .pg-media') !== null"), false);
      assert.match(
        await page.evaluate("document.querySelector('#output .printed').textContent"),
        /not really a raster/,
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: a program that outputs a WAV gets an audio player", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      // The real path a visitor would write: std/wav builds the file, the
      // byte-to-character cast puts it on stdout, and the view mounts a
      // player over the recovered bytes.
      const wavProgram = [
        'import "std/wav";',
        "",
        "fn main() -> i32 {",
        "  let mut samples: Array[i32] = Array.new();",
        "  let mut i = 0;",
        "  while i < 90 {",
        "    let mut s = 9000;",
        "    if i / 15 % 2 == 1 {",
        "      s = 0 - 9000;",
        "    }",
        "    samples.push(s);",
        "    i += 1;",
        "  }",
        "  let data = wav.write(8000, 1, 16, samples);",
        "  let mut k = 0;",
        "  while k < data.len() {",
        "    print(data[k] as byte as char);",
        "    k += 1;",
        "  }",
        "  0",
        "}",
        "",
      ].join("\n");
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(wavProgram)})`);
      await page.click("#run");
      await page.waitFor("document.querySelector('#output .pg-media-audio') !== null");
      assert.equal(
        await page.evaluate("document.querySelector('#output .pg-media')?.getAttribute('data-kind')"),
        "audio",
      );
      assert.match(
        await page.evaluate("document.querySelector('#output .pg-media-note').textContent"),
        /WAV · 8000 Hz · 1 ch · 16-bit/,
      );
      assert.match(
        await page.evaluate("document.querySelector('#output .pg-media-audio').src"),
        /^blob:/,
      );
      assert.match(
        await page.evaluate("document.querySelector('#output .value').textContent"),
        /main\(\) → 0/,
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  // The media-in loop: a visitor's own file loads beside the program input,
  // rides stdin as base64 text (the transport's Node-side laws live in
  // media-in.test.mjs), and the shipped examples turn it into media.
  const mediaFixtures = join(SITE, "test", "fixtures", "media-in");

  it("playground: Load file feeds a picture through stdin and the example grays it onto the canvas", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      // The gallery opens the picture example the way a row click does.
      await page.evaluate("window.rhoPlayground.examples.open('50-image-from-stdin.rho')");
      await page.waitFor(
        "document.querySelector('#output .printed')?.textContent.includes('no file loaded') === true",
      );
      // The visitor's side: the file rides in through the same door the
      // picker and a drop use (the fixture as base64 here only because a
      // test page has no OS dialog to click).
      const fixture = readFileSync(join(mediaFixtures, "tiny.png")).toString("base64");
      await page.evaluate(
        `window.rhoPlayground.input.setFile("tiny.png", Uint8Array.from(atob(${JSON.stringify(fixture)}), (c) => c.charCodeAt(0)))`,
      );
      // File mode: the hint names the file with its size and kind; the
      // textarea stands down.
      assert.deepEqual(await page.evaluate("window.rhoPlayground.input.state()"), {
        mode: "file",
        name: "tiny.png",
        size: 582,
        kind: "png",
      });
      assert.equal(await page.evaluate("document.querySelector('#stdin').disabled"), true);
      assert.match(
        await page.evaluate("document.querySelector('#stdin-mode').textContent"),
        /file mode — tiny\.png · 582 B · PNG/,
      );
      await page.click("#run");
      await page.waitFor("document.querySelector('#output .pg-media-canvas') !== null");
      assert.equal(
        await page.evaluate("document.querySelector('#output .pg-media')?.getAttribute('data-kind')"),
        "image",
      );
      // The canvas carries the grayed fixture: 16x16, and pixel (0, 0) is
      // the BT.601 luma of the fixture's (0, 0, 255) — 29 in every channel.
      const picture = await page.evaluate(
        "(() => { const c = document.querySelector('#output .pg-media-canvas'); return [c.width, c.height, Array.from(c.getContext('2d').getImageData(0, 0, 1, 1).data)]; })()",
      );
      assert.deepEqual(picture, [16, 16, [29, 29, 29, 255]]);
      // The summary line follows the picture as trailing text.
      assert.match(
        await page.evaluate("document.querySelector('#output .printed').textContent"),
        /gray 16x16 as PPM \(781 bytes\)/,
      );
      // Clear hands stdin back to the textarea.
      await page.click("#stdin-clear");
      assert.deepEqual(await page.evaluate("window.rhoPlayground.input.state()"), { mode: "text" });
      assert.equal(await page.evaluate("document.querySelector('#stdin').disabled"), false);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: Load file feeds a WAV through stdin and the example mounts a player over it", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      await page.evaluate("window.rhoPlayground.examples.open('51-audio-from-stdin.rho')");
      await page.waitFor("document.querySelector('#output .printed') !== null");
      const fixture = readFileSync(join(mediaFixtures, "tiny.wav")).toString("base64");
      await page.evaluate(
        `window.rhoPlayground.input.setFile("tiny.wav", Uint8Array.from(atob(${JSON.stringify(fixture)}), (c) => c.charCodeAt(0)))`,
      );
      await page.click("#run");
      await page.waitFor("document.querySelector('#output .pg-media-audio') !== null");
      assert.equal(
        await page.evaluate("document.querySelector('#output .pg-media')?.getAttribute('data-kind')"),
        "audio",
      );
      assert.match(
        await page.evaluate("document.querySelector('#output .pg-media-note').textContent"),
        /WAV · 8000 Hz · 1 ch · 16-bit/,
      );
      // The Blob the player loads IS the example's output: RIFF at the front.
      const head = await page.evaluate(
        "fetch(document.querySelector('#output .pg-media-audio').src).then((r) => r.arrayBuffer()).then((b) => String.fromCharCode(...new Uint8Array(b).slice(0, 4)))",
      );
      assert.equal(head, "RIFF");
      assert.match(
        await page.evaluate("document.querySelector('#output .printed').textContent"),
        /half-volume WAV: 8000 Hz, 1 ch, 2044 bytes/,
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: stdin bytes 0x80..0xFF ride the real worker's fd_read intact, and the size cap refuses honestly", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      // Count every stdin byte readLine hands over. 128 characters of
      // U+0080..U+00FF encode to 256 raw bytes (none of them 0x0A or
      // 0x0D), so a total of 256 proves the worker's postMessage clone and
      // the host's fd_read carried the high bytes one to one — a UTF-8
      // validation pass anywhere would have rewritten the count.
      await page.evaluate(
        "window.rhoPlayground.editor.setText('fn main() -> i32 {\\n  let mut total = 0;\\n  while true {\\n    let line = readLine();\\n    if line == \"\" {\\n      break;\\n    }\\n    total += line.len();\\n  }\\n  println(\"${total}\");\\n  total\\n}\\n')",
      );
      const text = Array.from({ length: 128 }, (_, i) => String.fromCharCode(0x80 + i)).join("");
      await page.evaluate(
        `document.querySelector('#stdin').value = ${JSON.stringify(text)}`,
      );
      await page.click("#run");
      // The wait targets the run's own answer: the stale value element from
      // the page-load example is already on the page here.
      await page.waitFor(
        "document.querySelector('#output .value')?.textContent.includes('main() → 256') === true",
      );
      assert.match(
        await page.evaluate("document.querySelector('#output .value').textContent"),
        /main\(\) → 256/,
      );
      // The cap refuses before any run: over 2 MiB stays unloaded, the
      // strip stays in text mode, and the status line says why.
      const refusal = await page.evaluate(
        "window.rhoPlayground.input.setFile('big.bin', new Uint8Array(2 * 1024 * 1024 + 1))",
      );
      assert.match(refusal, /2048\.0 KB is over the 2048\.0 KB/);
      assert.deepEqual(await page.evaluate("window.rhoPlayground.input.state()"), { mode: "text" });
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: the exports panel calls pub fns, rejects bad input, and locates export traps", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      const program = [
        "pub fn add(a: i32, b: i32) -> i32 {",
        "  a + b",
        "}",
        "",
        "pub fn divide(a: i32, b: i32) -> i32 {",
        "  a / b",
        "}",
        "",
        "pub fn xor(a: bool, b: bool) -> bool {",
        "  a != b",
        "}",
        "",
        "fn main() -> i32 {",
        "  0",
        "}",
        "",
      ].join("\n");
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      await page.click("#run");
      // One row per pub fn, with the exact signature the rho_abi section records.
      await page.waitFor("document.querySelectorAll('#exports .export-row').length === 3");
      const signatures = await page.evaluate(
        "[...document.querySelectorAll('#exports .export-sig')].map((node) => node.textContent)",
      );
      assert.deepEqual(signatures, [
        "add(i32, i32) -> i32",
        "divide(i32, i32) -> i32",
        "xor(bool, bool) -> bool",
      ]);

      // A bad integer refuses the call with the argument's own message.
      const rowInput = (row, index) =>
        `document.querySelectorAll('#exports .export-row')[${row}].querySelectorAll('.export-args input')[${index}]`;
      await page.evaluate(`${rowInput(0, 0)}.value = '12x'; true`);
      await page.evaluate("document.querySelectorAll('#exports .export-row button.export-run')[0].click()");
      await page.waitFor("document.querySelector('#exports .export-result.is-error') !== null");
      assert.match(
        await page.evaluate("document.querySelector('#exports .export-result.is-error').textContent"),
        /arg0: not an integer/,
      );

      // Valid arguments call the export and answer in JavaScript terms.
      await page.evaluate(`${rowInput(0, 0)}.value = '6'; ${rowInput(0, 1)}.value = '7'; true`);
      await page.evaluate("document.querySelectorAll('#exports .export-row button.export-run')[0].click()");
      await page.waitFor("document.querySelector('#exports .export-value') !== null");
      assert.equal(
        await page.evaluate("document.querySelector('#exports .export-value').textContent"),
        "→ 13",
      );

      // A bool parameter rides the row's checkbox: the call reads the checked
      // state, not the input's text value (which is HTML's default "on" —
      // the wiring the exports panel's checkbox fix restored). One checkbox
      // set: xor(true, false) answers true.
      await page.evaluate(`${rowInput(2, 0)}.checked = true; true`);
      await page.evaluate("document.querySelectorAll('#exports .export-row button.export-run')[2].click()");
      await page.waitFor(
        "document.querySelectorAll('#exports .export-row')[2].querySelector('.export-value') !== null",
      );
      assert.equal(
        await page.evaluate(
          "document.querySelectorAll('#exports .export-row')[2].querySelector('.export-value').textContent",
        ),
        "→ true",
      );

      // Both checkboxes set: xor(true, true) answers false — both states read.
      await page.evaluate(
        `${rowInput(2, 0)}.checked = true; ${rowInput(2, 1)}.checked = true; true`,
      );
      await page.evaluate("document.querySelectorAll('#exports .export-row button.export-run')[2].click()");
      await page.waitFor(
        "(() => { const node = document.querySelectorAll('#exports .export-row')[2].querySelector('.export-value'); return node !== null && node.textContent === '→ false'; })()",
      );
      assert.equal(
        await page.evaluate(
          "document.querySelectorAll('#exports .export-row')[2].querySelector('.export-value').textContent",
        ),
        "→ false",
      );

      // A trap in an export reads like a trap in the program: same words, same place.
      await page.evaluate(`${rowInput(1, 0)}.value = '7'; ${rowInput(1, 1)}.value = '0'; true`);
      await page.evaluate("document.querySelectorAll('#exports .export-row button.export-run')[1].click()");
      await page.waitFor(
        "[...document.querySelectorAll('#exports .export-result.is-error')].some((node) => node.textContent.includes('fault'))",
      );
      const trap = await page.evaluate(
        "[...document.querySelectorAll('#exports .export-result.is-error')].map((node) => node.textContent).find((text) => text.includes('fault'))",
      );
      assert.match(trap ?? "", /integer division fault \(divisor 0\) at 6:3/);

      // The module panel answers with the wasm's size, by section.
      await page.waitFor("document.querySelector('#module .module-total') !== null");
      const moduleRows = await page.evaluate(
        "[...document.querySelectorAll('#module .module-label')].map((node) => node.textContent)",
      );
      for (const label of ["header", "type", "func", "memory", "export", "code", 'custom "rho_abi"']) {
        assert.ok(moduleRows.includes(label), `the size breakdown must name ${label}`);
      }
      assert.match(
        await page.evaluate("document.querySelector('#module .module-total').textContent"),
        /in \d+ sections|共 \d+ 个段/,
      );
      // And the download button comes alive with the compiled module.
      assert.equal(await page.evaluate("document.querySelector('#download').disabled"), false);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: a second tab joins the project, its import resolves, and the program runs", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      await page.waitFor("document.querySelector('#status').textContent.includes('compiler ready')");
      const vecSource = "pub fn triple(n: i32) -> i32 {\n  n * 3\n}\n";
      const mainSource = 'import "vec.rho";\n\nfn main() -> i32 {\n  vec.triple(14)\n}\n';
      const state = await page.evaluate(
        `(() => {
          const project = window.rhoPlayground.project;
          project.addFile("vec.rho");
          project.write("vec.rho", ${JSON.stringify(vecSource)});
          window.rhoPlayground.editor.setText(${JSON.stringify(mainSource)});
          return { files: project.files(), main: project.main(), active: project.active() };
        })()`,
      );
      assert.deepEqual(state.files, ["main.rho", "vec.rho"]);
      assert.equal(state.main, "main.rho");

      // Two tabs render; the root file carries the main badge, main is active.
      const tabs = await page.evaluate(
        "[...document.querySelectorAll('.pg-tab')].map((tab) => ({ name: tab.querySelector('.pg-tab-switch').textContent, isMain: tab.querySelector('.pg-tab-main').classList.contains('is-main'), isActive: tab.classList.contains('is-active') }))",
      );
      assert.deepEqual(tabs, [
        { name: "main.rho", isMain: true, isActive: true },
        { name: "vec.rho", isMain: false, isActive: false },
      ]);

      // Run compiles BOTH files: the import across tabs resolves and main
      // returns, quietly.
      await page.click("#run");
      await page.waitFor("document.querySelector('#output .value').textContent.includes('42')");
      assert.match(
        await page.evaluate("document.querySelector('#output .value').textContent"),
        /main\(\) → 42/,
      );
      assert.match(
        await page.evaluate("document.querySelector('#diagnostics').textContent"),
        /No diagnostics/,
      );

      // A problem inside the imported file shows at its own lines on its own
      // tab, and on main's import line when main is the tab being read —
      // named after the module's file, like the language server's view.
      const brokenVec = 'pub fn triple(n: i32) -> i32 {\n  let bad: i32 = "three";\n  n * 3\n}\n';
      await page.evaluate(`window.rhoPlayground.project.write('vec.rho', ${JSON.stringify(brokenVec)})`);
      await page.evaluate("window.rhoPlayground.project.switchTo('vec.rho')");
      await page.waitFor("document.querySelectorAll('#diagnostics button').length === 1");
      assert.match(
        await page.evaluate("document.querySelector('#diagnostics button').textContent"),
        /2:\d+\s*error:.*expected 'i32', found 'string'/,
      );
      await page.evaluate("window.rhoPlayground.project.switchTo('main.rho')");
      await page.waitFor(
        "document.querySelector('#diagnostics').textContent.includes('vec.rho:')",
      );
      // The entry leads with its muted family code chip (E0200: the general
      // types & bindings voice) before the where span.
      assert.match(
        await page.evaluate("document.querySelector('#diagnostics button').textContent"),
        /^E02001:1\s*error:\s*vec\.rho: .*expected 'i32', found 'string'/,
      );

      // Fixing the tab makes the whole project compile again: the debounced
      // check clears the view first, then Run re-compiles.
      await page.evaluate(`window.rhoPlayground.project.write('vec.rho', ${JSON.stringify(vecSource)})`);
      await page.waitFor(
        "document.querySelector('#diagnostics').textContent.includes('No diagnostics')",
      );
      await page.click("#run");
      await page.waitFor("document.querySelector('#output .value').textContent.includes('42')");
      assert.match(
        await page.evaluate("document.querySelector('#diagnostics').textContent"),
        /No diagnostics/,
      );

      // The + control names a file inline; a bad name is refused with its
      // reason, a good name creates the tab.
      await page.click(".pg-tab-add");
      await page.waitFor("document.querySelector('.pg-tab-new') !== null");
      await page.type(".pg-tab-new", "9bad.rho");
      await page.evaluate(
        "(() => { document.querySelector('.pg-tab-new').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor(
        "document.querySelector('#status').textContent.includes('stem is the module name')",
      );
      await page.click(".pg-tab-add");
      await page.waitFor("document.querySelector('.pg-tab-new') !== null");
      await page.type(".pg-tab-new", "util.rho");
      await page.evaluate(
        "(() => { document.querySelector('.pg-tab-new').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor("document.querySelectorAll('.pg-tab-switch').length === 3");

      // The main badge moves the root: vec.rho becomes the program's root,
      // and main.rho takes the badge back.
      await page.evaluate(
        "(() => { [...document.querySelectorAll('.pg-tab')].find((tab) => tab.querySelector('.pg-tab-switch').textContent === 'vec.rho').querySelector('.pg-tab-main').click(); return true; })()",
      );
      assert.equal(await page.evaluate("window.rhoPlayground.project.main()"), "vec.rho");
      await page.evaluate(
        "(() => { [...document.querySelectorAll('.pg-tab')].find((tab) => tab.querySelector('.pg-tab-switch').textContent === 'main.rho').querySelector('.pg-tab-main').click(); return true; })()",
      );
      assert.equal(await page.evaluate("window.rhoPlayground.project.main()"), "main.rho");

      // A tab's × removes the file (never the root).
      await page.evaluate(
        "(() => { [...document.querySelectorAll('.pg-tab-close')].at(-1).click(); return true; })()",
      );
      await page.waitFor("document.querySelectorAll('.pg-tab-switch').length === 2");
      assert.deepEqual(await page.evaluate("window.rhoPlayground.project.files()"), [
        "main.rho",
        "vec.rho",
      ]);

      // Switching tabs swaps the editor's text; each tab keeps its own.
      await page.evaluate("window.rhoPlayground.project.switchTo('vec.rho')");
      assert.equal(
        await page.evaluate("window.rhoPlayground.editor.getText()"),
        vecSource,
      );
      await page.evaluate("window.rhoPlayground.project.switchTo('main.rho')");
      assert.equal(
        await page.evaluate("window.rhoPlayground.editor.getText()"),
        mainSource,
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: the Explorer tree mirrors the project, and a std row opens the unit as its own project", { skip }, async () => {
    // The sidebar's two new flows: the Explorer is the tab strip's twin
    // (one row per file, remove on the non-root rows, the + inline input),
    // and the std view's rows open a unit the way the ?std= door does — a
    // main that imports it, the unit's tab showing, the program run.
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      await page.waitFor("document.querySelector('#status').textContent.includes('compiler ready')");
      // The tree mirrors the single file to start.
      assert.deepEqual(await page.evaluate("window.rhoPlayground.ui.tree()"), ["main.rho"]);
      assert.equal(
        await page.evaluate("window.rhoPlayground.ui.section('explorer')"),
        true,
        "the Explorer section starts open",
      );

      // Add a file through the tree's own inline input; the tree and the
      // tab strip agree; removing from the tree removes the tab.
      await page.evaluate("document.getElementById('explorer-add').click()");
      await page.waitFor("document.querySelector('.pg-file-new') !== null");
      await page.type(".pg-file-new", "util.rho");
      await page.evaluate(
        "(() => { document.querySelector('.pg-file-new').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor("window.rhoPlayground.project.files().length === 2");
      assert.deepEqual(await page.evaluate("window.rhoPlayground.ui.tree()"), ["main.rho", "util.rho"]);
      assert.equal(
        await page.evaluate("window.rhoPlayground.project.active()"),
        "util.rho",
        "the tree's new file must open",
      );
      await page.evaluate(
        "(() => { [...document.querySelectorAll('.pg-file-close')].at(-1).click(); return true; })()",
      );
      await page.waitFor("window.rhoPlayground.project.files().length === 1");
      assert.deepEqual(await page.evaluate("window.rhoPlayground.ui.tree()"), ["main.rho"]);

      // A std row opens the unit as its own project: two files, the unit's
      // tab showing, and the run compiles through the embedded sources.
      await page.evaluate("window.rhoPlayground.ui.setView('std')");
      await page.waitFor("document.querySelector('.pg-xgroup[data-group=\"std\"]').classList.contains('is-open')");
      // The filter narrows the list; the row click opens the unit.
      await page.evaluate("(() => { const f = document.getElementById('std-filter'); f.value = 'hex'; f.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
      const stems = await page.evaluate(
        "[...document.querySelectorAll('.pg-std-row .pg-std-stem')].map((node) => node.textContent)",
      );
      assert.ok(stems.includes("hex"), `the filter must leave the hex row, got ${stems.join(", ")}`);
      assert.ok(!stems.includes("json"), "the filter must drop the units that do not match");
      await page.evaluate(
        "(() => { [...document.querySelectorAll('.pg-std-row')].find((row) => row.textContent === 'hex').click(); return true; })()",
      );
      await page.waitFor("window.rhoPlayground.project.files().length === 2", 30000);
      assert.equal(
        await page.evaluate("window.rhoPlayground.project.active()"),
        "std/hex.rho",
        "the unit's tab must be the one showing",
      );
      assert.match(
        await page.evaluate("document.querySelector('#file-name').textContent"),
        /std\/hex\.rho/,
        "the title bar names the unit's tab",
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: an example project loads whole from the Explorer's tree, and the Tests tab runs its suite", { skip }, async () => {
    // The Explorer's Examples group lists the shipped projects under
    // `projects/`; a project's row loads the whole multi-file project (the
    // entry is the root, the entry leads the tabs, the title bar names the
    // project), and the Tests tab lists the project's own *.test.rho
    // suites: running one compiles it as the project's root in the same
    // worker under the same limit and reads the pass/fail law off the exit
    // value. A broken expectation fails the row with the suite's printed
    // line; a suite that does not compile is an error row with the
    // compiler's lines — never a silent nothing.
    const page = await browser.open({ url: `${server.origin}/playground/`, width: 1440, height: 900 });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      await page.waitFor("document.querySelector('#status').textContent.includes('compiler ready')");
      // The Examples group carries the projects: heads under `projects/`,
      // their files nested beneath.
      const tree = await page.evaluate(
        `(() => ({
          heads: [...document.querySelectorAll('#example-list .pg-proj-head')].map((n) => n.dataset.project),
          files: document.querySelectorAll('#example-list .pg-proj-row:not(.pg-proj-head)').length,
          labels: [...document.querySelectorAll('#example-list .pg-group-label')].map((n) => n.textContent),
        }))()`,
      );
      assert.ok(tree.heads.includes("odds"), `the projects must be listed, got ${tree.heads.join(", ")}`);
      assert.ok(tree.files >= 4, `the projects' files must be listed, got ${tree.files}`);
      assert.deepEqual(tree.labels, ["examples/", "projects/"], "the tree carries the two world labels");

      // The odds project's head row loads the whole project.
      await page.evaluate(
        "(() => { [...document.querySelectorAll('#example-list .pg-proj-head')].find((n) => n.dataset.project === 'odds').click(); return true; })()",
      );
      await page.waitFor("window.rhoPlayground.project.files().length === 3", 30000);
      assert.deepEqual(
        await page.evaluate("window.rhoPlayground.project.files()"),
        ["main.rho", "comb.rho", "main.test.rho"],
        "the entry must lead the tabs, the suite file riding last",
      );
      assert.equal(await page.evaluate("window.rhoPlayground.project.main()"), "main.rho");
      assert.equal(
        await page.evaluate("document.querySelector('#file-name').textContent"),
        "odds",
        "the title bar names the loaded project",
      );
      // The project tree groups the dependency-shaped files; here the
      // project is flat, so three rows under Project.
      assert.deepEqual(
        await page.evaluate("window.rhoPlayground.ui.tree()"),
        ["main.rho", "comb.rho", "main.test.rho"],
      );
      await page.waitFor("document.querySelector('#output .value') !== null", 30000);

      // The Tests tab lists the suite; running it passes (exit 0).
      await page.evaluate("window.rhoPlayground.ui.openPanel('tests')");
      await page.waitFor(
        "document.querySelector('.pg-panel-view[data-view=\"tests\"]').classList.contains('is-active')",
      );
      assert.deepEqual(
        await page.evaluate("window.rhoPlayground.tests.entries()"),
        [{ name: "main.test.rho", state: "idle" }],
        "the suite must be listed, not run yet",
      );
      await page.evaluate("window.rhoPlayground.tests.run('main.test.rho')");
      await page.waitFor(
        "document.querySelector('.pg-test-row').dataset.state === 'pass'",
        60000,
      );
      assert.match(
        await page.evaluate("document.querySelector('.pg-test-state').textContent"),
        /passed/,
      );
      assert.match(
        await page.evaluate("document.querySelector('.pg-test-detail')?.textContent ?? ''"),
        /exit 0/,
        "the row names the exit value the law is read from",
      );

      // A broken expectation fails the row, with the suite's own printed
      // failure line under it.
      await page.evaluate(
        `window.rhoPlayground.project.write('main.test.rho', ${JSON.stringify(
          'import "comb.rho";\nimport "std/test";\n\nfn main() -> i32 {\n  let s = test.suiteNew();\n  let s = test.eqStr(s, "the odds", "wrong", comb.text(49, 6));\n  println(test.report(s));\n  test.exitCode(s)\n}\n',
        )})`,
      );
      await page.evaluate("window.rhoPlayground.tests.run('main.test.rho')");
      await page.waitFor(
        "document.querySelector('.pg-test-row').dataset.state === 'fail'",
        60000,
      );
      assert.match(
        await page.evaluate("document.querySelector('.pg-test-report')?.textContent ?? ''"),
        /the odds: want \"wrong\", got \"13983816\"/,
        "the suite's printed failure line must show under the row",
      );

      // A suite that does not compile: an error row carrying the
      // compiler's line.
      await page.evaluate(
        `window.rhoPlayground.project.write('main.test.rho', ${JSON.stringify(
          'import "comb.rho";\n\nfn main() -> i32 {\n  let bad: string = 3;\n  0\n}\n',
        )})`,
      );
      await page.evaluate("window.rhoPlayground.tests.run('main.test.rho')");
      await page.waitFor(
        "document.querySelector('.pg-test-row').dataset.state === 'error'",
        60000,
      );
      assert.match(
        await page.evaluate("document.querySelector('.pg-test-report')?.textContent ?? ''"),
        /expected 'string', found 'i32'/,
      );
      // The program's own Output tab and the compiled module were never
      // the suite's: a suite run leaves them standing.
      assert.match(
        await page.evaluate("document.querySelector('#output .value').textContent"),
        /13983816/,
        "the program's own run (C(49,6)) must survive the suite runs",
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: a typed std import runs against the embedded sources, and a bogus one fails with a readable line", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      // The visitor types the import themselves (no example, no data-needs):
      // Run's prepare step resolves it against the embedded sources, the
      // program compiles and runs through the project path, and the tab
      // strip stays the visitor's own file list.
      const source = 'import "std/hex";\n\nfn main() -> i32 {\n  hex.digitVal(51)\n}\n';
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(source)})`);
      await page.click("#run");
      await page.waitFor("document.querySelector('#output .value').textContent.includes('main() → 3')");
      const tabs = await page.evaluate(
        "[...document.querySelectorAll('.pg-tab-switch')].map((node) => node.textContent)",
      );
      assert.equal(tabs[0], "main.rho", "main.rho stays the first tab");
      assert.deepEqual(tabs, ["main.rho"], `no unit joins the strip: ${tabs.join(", ")}`);
      assert.deepEqual(
        await page.evaluate("window.rhoPlayground.std.units()"),
        ["hex", "text"],
        "the closure is tracked (hex pulls std/text through its own import)",
      );
      await page.waitFor(
        "document.querySelector('#diagnostics').textContent.includes('No diagnostics')",
      );

      // A bogus std module name: the prepare leaves one readable error line
      // over the import — never a crash or a silent hang — and the output
      // panel points at the diagnostics. The sources ride the page, so the
      // refusal costs no network noise at all.
      const bogus = 'import "std/no-such-unit";\n\nfn main() -> i32 {\n  0\n}\n';
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(bogus)})`);
      await page.click("#run");
      await page.waitFor(
        "document.querySelector('#diagnostics').textContent.includes('no std unit is named')",
      );
      assert.match(
        await page.evaluate("document.querySelector('#diagnostics').textContent"),
        /1:1\s*error:\s*no std unit is named 'std\/no-such-unit'/,
      );
      assert.match(
        await page.evaluate("document.querySelector('#output').textContent"),
        /does not compile/,
      );
      assert.deepEqual(page.problems, [], "a bogus unit costs no 404 noise: the sources are local");
    } finally {
      await page.close();
    }
  });

  it("playground: typing shows diagnostics, a diagnostic selects its source, a share link restores the program", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      const source = 'fn main() -> i32 {\n  let x: i32 = "text";\n  x\n}\n';
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(source)})`);
      await page.waitFor("document.querySelectorAll('#diagnostics button').length === 1");
      assert.match(
        await page.evaluate("document.querySelector('#diagnostics button').textContent"),
        /2:\d+\s*error:.*expected 'i32', found 'string'/,
      );
      // The error renders in the editor itself, as a squiggle over the
      // source, and the lint gutter marks the line — a glance finds the
      // worst line without scanning (the rewrite plan's editor deltas:
      // gutter markers, wired with the squiggles).
      await page.waitFor("document.querySelectorAll('.cm-lintRange-error').length === 1");
      await page.waitFor("document.querySelectorAll('.cm-lint-marker-error').length === 1");
      await page.click("#diagnostics button");
      assert.deepEqual(
        await page.evaluate(
          "(() => { const s = window.rhoPlayground.editor.selection(); return [s.start, s.end]; })()",
        ),
        [34, 40],
        "selecting the diagnostic should select the offending literal",
      );
      assert.equal(
        await page.evaluate("document.querySelector('#file-name').textContent"),
        "edited program",
      );

      const link = await page.evaluate("document.querySelector('#share-link').value");
      assert.match(link, /#c=[A-Za-z0-9_-]+$/);

      const restored = await browser.open({ url: link });
      try {
        await restored.waitFor("document.querySelector('#output').textContent.includes('does not compile')");
        assert.equal(
          await restored.evaluate("window.rhoPlayground.editor.getText()"),
          source,
        );
        assert.match(
          await restored.evaluate("document.querySelector('#output').textContent"),
          /does not compile/,
        );
      } finally {
        await restored.close();
      }
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: Enter indents by the brackets, a typed closing bracket lines up, and a trait completes as dyn Trait", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      const text = () => page.evaluate("window.rhoPlayground.editor.getText()");
      // The caret as a 1-based line and column, from the editor's own selection.
      const caretLineCol = () =>
        page.evaluate(
          '(() => { const ed = window.rhoPlayground.editor; const before = ed.getText().slice(0, ed.selection().start); const lines = before.split("\\n"); return { line: lines.length, col: lines[lines.length - 1].length + 1 }; })()',
        );
      // Enter through the editor's own key handling.
      const enter = () =>
        page.evaluate(
          "(() => { const el = document.querySelector('.cm-content'); el.focus(); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })); return true; })()",
        );
      const type = (typed) =>
        page.evaluate(`window.rhoPlayground.editor.type(${JSON.stringify(typed)})`);

      // Enter between a just-opened pair leaves the closing bracket a line of
      // its own, and the caret lands on the indented new line: column 3 —
      // the editor-level indent service, not the formatter.
      await page.evaluate(
        "window.rhoPlayground.editor.setText('fn main() -> i32 {}'); window.rhoPlayground.editor.setCaret(18); window.rhoPlayground.editor.focus(); true",
      );
      await enter();
      assert.equal(await text(), "fn main() -> i32 {\n  \n}");
      assert.deepEqual(await caretLineCol(), { line: 2, col: 3 }, "the caret sits at the indent column Enter left");
      await type("if ready {");
      await enter();
      // One unit deeper: the nested block's line indents to column 5.
      assert.deepEqual(await caretLineCol(), { line: 3, col: 5 }, "the nested block's caret is one unit deeper");
      await type("run();");
      await enter();
      assert.deepEqual(await caretLineCol(), { line: 4, col: 5 }, "the sibling statement stays at the block's column");
      // Typed on the deeper line Enter left, the bracket pulls its line back.
      await type("}");
      assert.equal(
        await text(),
        "fn main() -> i32 {\n  if ready {\n    run();\n  }\n}",
      );
      await enter();
      await type("0");
      assert.equal(
        await text(),
        "fn main() -> i32 {\n  if ready {\n    run();\n  }\n  0\n}",
      );

      // Where a type is written, a trait is offered as `dyn Trait` and picked
      // item spells both words.
      const program = [
        "struct Order {",
        "  id: i32,",
        "}",
        "trait Payable {",
        "  fn total(self) -> i32;",
        "}",
        "impl Payable for Order {",
        "  fn total(self) -> i32 {",
        "    self.id",
        "  }",
        "}",
        "fn charge(p: ) -> i32 {",
        "  p.total()",
        "}",
        "fn main() -> i32 {",
        "  charge(Order { id: 7 })",
        "}",
        "",
      ].join("\n");
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      await page.evaluate(
        "(() => { const editor = window.rhoPlayground.editor; editor.setCaret(editor.getText().indexOf('p: )') + 3); editor.focus(); return true; })()",
      );
      await type("Pay");
      await page.waitFor("document.querySelectorAll('.cm-tooltip-autocomplete li').length > 0");
      const offered = await page.evaluate(
        "[...document.querySelectorAll('.cm-tooltip-autocomplete li')].map((li) => li.textContent.replace(/\\s+/g, ' ').trim())",
      );
      assert.equal(offered.length, 1, `only the dyn item should match: ${offered.join(" | ")}`);
      assert.ok(offered[0].startsWith("dyn Payable"), `the item spells both words: ${offered[0]}`);
      // The popup ignores Enter for a moment after it opens (so a quickly
      // typed Enter does not pick by accident); a visitor's pause.
      await new Promise((resolve) => setTimeout(resolve, 200));
      await enter();
      assert.match(await text(), /fn charge\(p: dyn Payable\) -> i32/);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: a brace-bearing keyword completes as a whole form, and a trait impl's missing methods complete first", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      const text = () => page.evaluate("window.rhoPlayground.editor.getText()");
      const enter = () =>
        page.evaluate(
          "(() => { const el = document.querySelector('.cm-content'); el.focus(); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })); return true; })()",
        );
      const type = (typed) =>
        page.evaluate(`window.rhoPlayground.editor.type(${JSON.stringify(typed)})`);
      const popupLabels = () =>
        page.evaluate(
          "[...document.querySelectorAll('.cm-tooltip-autocomplete .cm-completionLabel')].map((node) => node.textContent)",
        );

      // Completing `fn` inserts the whole form — parameter list, body on its
      // own line, closing brace — with the cursor on the name, not a bare
      // keyword.
      await page.evaluate("window.rhoPlayground.editor.setText(''); window.rhoPlayground.editor.focus(); true");
      await type("fn");
      await page.waitFor("document.querySelectorAll('.cm-tooltip-autocomplete li').length > 0");
      await new Promise((resolve) => setTimeout(resolve, 200));
      await enter();
      assert.equal(await text(), "fn () {\n  \n}", "the fn template: empty name field, body line, closing brace");

      // Inside `impl Trait for T { }`, the trait's not-yet-implemented
      // methods lead the list and expand into whole stubs with the trait's
      // own signature.
      const program = [
        "trait Payable {",
        "  fn total(self) -> i32;",
        "  fn name(self) -> string;",
        "}",
        "",
        "struct Order {",
        "  id: i32,",
        "}",
        "",
        "impl Payable for Order {",
        "  fn total(self) -> i32 {",
        "    self.id",
        "  }",
        "}",
        "",
      ].join("\n");
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      await page.evaluate(
        "(() => { const editor = window.rhoPlayground.editor; editor.setCaret(editor.getText().indexOf('impl Payable for Order {') + 'impl Payable for Order {'.length); editor.focus(); return true; })()",
      );
      // Typing filters the popup the way a visitor's keystrokes do: at the
      // impl body's top level, `na` means the trait's missing method.
      await type("na");
      await page.waitFor("document.querySelectorAll('.cm-tooltip-autocomplete li').length > 0");
      const offered = await popupLabels();
      assert.equal(offered[0], "name", `the missing method leads the list: ${offered.join(", ")}`);
      assert.ok(!offered.includes("total"), "the implemented trait method is not re-offered as a stub");
      await new Promise((resolve) => setTimeout(resolve, 200));
      await enter();
      assert.match(
        await text(),
        /impl Payable for Order \{\n  fn name\(self\) -> string \{\n    \n  \}\n/,
        "the stub lands on its own line in the impl body, at the body's indent",
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: Map. completes the constructor sugar and the program runs", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      const text = () => page.evaluate("window.rhoPlayground.editor.getText()");
      const enter = () =>
        page.evaluate(
          "(() => { const el = document.querySelector('.cm-content'); el.focus(); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })); return true; })()",
        );
      const type = (typed) =>
        page.evaluate(`window.rhoPlayground.editor.type(${JSON.stringify(typed)})`);

      // A hole in the initializer: `= ;` with the caret before the semicolon.
      // Typing `Map.` there re-queries the popup after the dot, and the
      // constructor sugar is what it offers — the new spelling, discoverable
      // exactly where a visitor reaches for it. The binding is `mut`: the
      // mutability law requires it for the `set` the program runs after the
      // completion.
      const program = [
        "fn main() -> i32 {",
        "  let mut m: Map[string, i32] = ;",
        '  m.set("k", 1);',
        "  m.len()",
        "}",
        "",
      ].join("\n");
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      await page.evaluate(
        "(() => { const editor = window.rhoPlayground.editor; editor.setCaret(editor.getText().indexOf('= ;') + 2); editor.focus(); return true; })()",
      );
      await type("Map.");
      await page.waitFor("document.querySelectorAll('.cm-tooltip-autocomplete li').length > 0");
      const offered = await page.evaluate(
        "[...document.querySelectorAll('.cm-tooltip-autocomplete .cm-completionLabel')].map((node) => node.textContent)",
      );
      assert.ok(offered.includes("new()"), `the sugar is offered after Map.: ${offered.join(" | ")}`);
      // The popup ignores Enter briefly after opening (the visitor's pause).
      await new Promise((resolve) => setTimeout(resolve, 200));
      await enter();
      assert.match(await text(), /= Map\.new\(\);/, "the picked snippet completes the call");

      await page.click("#run");
      await page.waitFor("document.querySelector('#output .value').textContent.trim() === 'main() → 1'");
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: a diagnostic carries its quick fixes, and applying one leaves the program compiling", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      // The typed call a non-generic fn cannot take: the one mechanical fix
      // the E0220 refusal carries (the bracket group deletes and the call
      // compiles).
      const program = [
        "fn fib(n: i32) -> i32 {",
        "  n",
        "}",
        "",
        "fn main() -> i32 {",
        "  fib[i32](5)",
        "}",
        "",
      ].join("\n");
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      await page.waitFor("document.querySelectorAll('.cm-lintRange-error').length >= 1");
      await page.waitFor("document.querySelector('#diagnostics .rho-fixes-toggle') !== null");
      assert.match(
        await page.evaluate("document.querySelector('#diagnostics .rho-fixes-toggle').textContent"),
        /quick fix/,
      );
      await page.click("#diagnostics .rho-fixes-toggle");
      await page.waitFor("document.querySelector('#diagnostics .rho-fix-apply') !== null");
      // Several fixes may share the diagnostic's line; the strip names each.
      await page.evaluate(
        "(() => { const fix = [...document.querySelectorAll('#diagnostics .rho-fix-apply')].find((button) => button.textContent.includes('Remove explicit type arguments')); if (fix === undefined) throw new Error('no turbofish fix offered'); fix.click(); return true; })()",
      );
      assert.match(await page.evaluate("window.rhoPlayground.editor.getText()"), /fib\(5\)/);
      await page.click("#run");
      await page.waitFor("document.querySelector('#output .value').textContent.trim() === 'main() → 5'");
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: a missing import gets the fix from a sibling tab, import and qualified use included", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      const vec = "pub fn triple(n: i32) -> i32 {\n  n * 3\n}\n";
      await page.evaluate(`window.rhoPlayground.project.addFile('vec.rho')`);
      await page.evaluate(`window.rhoPlayground.project.write('vec.rho', ${JSON.stringify(vec)})`);
      await page.evaluate("window.rhoPlayground.project.switchTo('main.rho')");
      const program = "fn main() -> i32 {\n  let n = triple(3);\n  n\n}\n";
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      await page.waitFor("document.querySelectorAll('.cm-lintRange-error').length >= 1");
      await page.waitFor("document.querySelector('#diagnostics .rho-fixes-toggle') !== null");
      await page.click("#diagnostics .rho-fixes-toggle");
      await page.waitFor("document.querySelector('#diagnostics .rho-fix-apply') !== null");
      assert.match(
        await page.evaluate("document.querySelector('#diagnostics .rho-fix-apply').textContent"),
        /Import "vec\.rho"/,
      );
      await page.click("#diagnostics .rho-fix-apply");
      assert.match(
        await page.evaluate("window.rhoPlayground.editor.getText()"),
        /import "vec\.rho";\n[\s\S]*vec.triple\(3\)/,
        "the import line and the use spelled through its module",
      );
      await page.click("#run");
      await page.waitFor("document.querySelector('#output .value').textContent.trim() === 'main() → 9'");
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: a typed std unit completes its module surface after `json.`", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      const popupLabels = () =>
        page.evaluate(
          "[...document.querySelectorAll('.cm-tooltip-autocomplete .cm-completionLabel')].map((node) => node.textContent)",
        );
      const type = (typed) =>
        page.evaluate(`window.rhoPlayground.editor.type(${JSON.stringify(typed)})`);

      // The std import the visitor typed resolves against the embedded
      // sources (the reached units join the language services' std surface,
      // never the tab strip), and `json.` — typed at the caret, so the
      // popup opens the way a visitor's keystrokes open it — offers exactly
      // the unit's exports, not the general keyword list.
      await page.evaluate(
        'window.rhoPlayground.editor.setText("import \\"std/json\\";\\n\\nfn main() -> i32 {\\n  \\n}\\n")',
      );
      await page.waitFor("window.rhoPlayground.std.units().includes('json')");
      await page.evaluate(
        "(() => { const ed = window.rhoPlayground.editor; ed.setCaret(ed.getText().indexOf('  \\n}') + 2); ed.focus(); return true; })()",
      );
      await type("json.");
      await page.waitFor("document.querySelectorAll('.cm-tooltip-autocomplete li').length > 0");
      const offered = await popupLabels();
      assert.ok(offered.includes("parse"), `the unit's fns complete: ${offered.join(" | ")}`);
      assert.ok(offered.includes("serialize"), "the serializer completes");
      assert.ok(offered.includes("Json"), "the unit's types complete");
      assert.ok(!offered.includes("let") && !offered.includes("fn"), "no keywords in a module surface");
      assert.deepEqual(
        [...new Set(offered)],
        offered,
        "one completion root per export — no duplicates",
      );
    } finally {
      await page.close();
    }
  });

  it("playground: an unresolved module import gets the std fix and the program runs against the real unit", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      const text = () => page.evaluate("window.rhoPlayground.editor.getText()");
      // A module import that resolves nowhere (no std/ route, no tab) gets
      // the std-tier fix from the shipped unit list; applying it leaves a
      // program that compiles and runs against the real unit.
      await page.evaluate(
        'window.rhoPlayground.editor.setText("import \\"hex\\";\\n\\nfn main() -> i32 {\\n  hex.digitVal(51)\\n}\\n")',
      );
      await page.waitFor(
        "document.querySelector('#diagnostics').textContent.includes('cannot resolve import')",
      );
      await page.waitFor("document.querySelector('#diagnostics .rho-fixes-toggle') !== null");
      await page.click("#diagnostics .rho-fixes-toggle");
      await page.waitFor("document.querySelector('#diagnostics .rho-fix-apply') !== null");
      assert.match(
        await page.evaluate("document.querySelector('#diagnostics .rho-fix-apply').textContent"),
        /Import "std\/hex"/,
        "the std-tier fix, exactly spelled",
      );
      await page.click("#diagnostics .rho-fix-apply");
      assert.match(
        await text(),
        /^import "std\/hex";\n/,
        "the exact std spelling, no extension, at the top",
      );
      await page.click("#run");
      await page.waitFor("document.querySelector('#output .value').textContent.trim() === 'main() → 3'");
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: an unknown module use gets the std fix with no import at all", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      const text = () => page.evaluate("window.rhoPlayground.editor.getText()");
      // The checker's "unknown enum 'json'" is the missing module: the strip
      // answers where the caret is, no import line required.
      await page.evaluate(
        'window.rhoPlayground.editor.setText("fn main() -> i32 {\\n  let v = json.depth(json.Json.Null);\\n  v\\n}\\n")',
      );
      await page.waitFor(
        "document.querySelector('#diagnostics').textContent.includes('unknown enum')",
      );
      await page.waitFor("document.querySelector('#diagnostics .rho-fixes-toggle') !== null");
      await page.click("#diagnostics .rho-fixes-toggle");
      await page.waitFor("document.querySelector('#diagnostics .rho-fix-apply') !== null");
      assert.match(
        await page.evaluate("document.querySelector('#diagnostics .rho-fix-apply').textContent"),
        /Import "std\/json"/,
      );
      await page.click("#diagnostics .rho-fix-apply");
      assert.match(await text(), /^import "std\/json";\n[\s\S]*json.depth\(json.Json.Null\)/);
      await page.click("#run");
      await page.waitFor("document.querySelector('#output .value').textContent.trim() === 'main() → 1'");
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: a trait impl's fix strip leads with the implement-the-missing-methods action under the Fix count", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      const program = [
        "trait Payable {",
        "  fn total(self) -> i32;",
        "}",
        "struct Order { id: i32 }",
        "impl Payable for Order {",
        "}",
        "",
        "fn main() -> i32 {",
        "  0",
        "}",
        "",
      ].join("\n");
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      // The impl's own error row carries the strip; the pinned-first action
      // is the strip's first button, under the count toggle.
      await page.waitFor("document.querySelector('#diagnostics .rho-fixes-toggle') !== null");
      await page.click("#diagnostics .rho-fixes-toggle");
      await page.waitFor("document.querySelector('#diagnostics .rho-fix-apply') !== null");
      const buttons = await page.evaluate(
        "[...document.querySelectorAll('#diagnostics .rho-fix-apply')].map((button) => button.textContent)",
      );
      assert.ok(
        buttons[0].startsWith("Implement the 1 missing Payable method"),
        `the impl action leads the strip: ${buttons.join(" | ")}`,
      );
      // Applying it inserts the stub and the program compiles clean.
      await page.evaluate(
        "(() => { [...document.querySelectorAll('#diagnostics .rho-fix-apply')][0].click(); return true; })()",
      );
      assert.match(
        await page.evaluate("window.rhoPlayground.editor.getText()"),
        /impl Payable for Order \{\n  fn total\(self\) -> i32 \{\n    0\n  \}\n\}/,
        "the stub lands in the impl body",
      );
      await page.click("#run");
      await page.waitFor("document.querySelector('#output .value').textContent.trim() === 'main() → 0'");
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: the outline lists the program's declarations, follows clicks and highlights the caret's symbol", { skip }, async () => {
    // Every declaration kind the outline knows: a struct with fields, a trait
    // with a signature, a trait impl and an inherent-looking sibling, and main.
    const program = [
      "struct Point {",
      "  x: i32,",
      "  y: i32,",
      "}",
      "",
      "trait Draw {",
      "  fn area(self) -> i32;",
      "}",
      "",
      "impl Draw for Point {",
      "  fn area(self) -> i32 {",
      "    0",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  0",
      "}",
    ].join("\n");
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      await page.waitFor("document.querySelectorAll('#outline .outline-item').length === 8");
      assert.deepEqual(
        await page.evaluate(
          "[...document.querySelectorAll('#outline .outline-name')].map((node) => node.textContent)",
        ),
        ["Point", "x", "y", "Draw", "area", "Draw for Point", "area", "main"],
      );
      assert.deepEqual(
        await page.evaluate(
          "[...document.querySelectorAll('#outline .outline-item')].map((node) => node.querySelector('.completion-kind').textContent)",
        ),
        ["str", "fld", "fld", "trt", "mth", "imp", "mth", "fn"],
      );

      // Clicking a symbol selects its name in the editor, so the caret lands
      // on the declaration's line.
      const nameStart = program.indexOf("area", program.indexOf("impl Draw for Point"));
      const nameEnd = nameStart + "area".length;
      await page.evaluate(
        "(() => { [...document.querySelectorAll('#outline .outline-item')][6].click(); return true; })()",
      );
      assert.deepEqual(
        await page.evaluate(
          "(() => { const s = window.rhoPlayground.editor.selection(); return [s.start, s.end, document.activeElement === document.querySelector('.cm-content')]; })()",
        ),
        [nameStart, nameEnd, true],
      );
      assert.equal(
        program.slice(0, nameStart).split("\n").length,
        11,
        "the clicked symbol's caret must sit on the impl method's line",
      );

      // The symbol under the caret is highlighted, and the highlight follows
      // the caret when it moves into main's body.
      await page.waitFor(
        "[...document.querySelectorAll('#outline .outline-item')].findIndex((node) => node.classList.contains('is-current')) === 6",
      );
      const moveTo = program.indexOf("  0\n}");
      assert.ok(moveTo > 0, "the fixture must have a main body line to move the caret to");
      await page.evaluate(`window.rhoPlayground.editor.setCaret(${moveTo})`);
      await page.waitFor(
        "[...document.querySelectorAll('#outline .outline-item')].findIndex((node) => node.classList.contains('is-current')) === 7",
      );
      assert.equal(
        await page.evaluate("document.querySelectorAll('#outline .outline-item.is-current').length"),
        1,
        "exactly one outline entry is highlighted at a time",
      );

      // An empty program leaves a quiet placeholder, not an error.
      await page.evaluate("window.rhoPlayground.editor.setText('')");
      await page.waitFor("document.querySelector('#outline .outline-empty') !== null");
      assert.equal(await page.evaluate("document.querySelectorAll('#outline .outline-item').length"), 0);
      assert.match(
        await page.evaluate("document.querySelector('#outline').textContent"),
        /No declarations\./,
      );
    } finally {
      await page.close();
    }

    // Phone width: the outline lives in the sidebar's drawer now — the
    // toggle opens it, the outline view fills the drawer's height and
    // scrolls in place, and nothing sticks out sideways.
    const phone = await browser.open({ url: `${server.origin}/playground/`, width: 390, height: 844 });
    try {
      await phone.waitFor("document.querySelector('#output .value') !== null");
      await phone.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      await phone.waitFor("document.querySelectorAll('#outline .outline-item').length === 8");
      await phone.evaluate("window.rhoPlayground.ui.setView('outline')");
      await phone.evaluate("document.getElementById('tb-sidebar').click()");
      await phone.waitFor("document.querySelector('.pg-sidebar').getBoundingClientRect().left >= 0");
      await phone.waitFor(
        '(() => { const section = document.querySelector(".pg-sec[data-sec=outline]"); return section !== null && section.classList.contains("is-open") && section.offsetHeight > 0; })()',
      );
      assert.equal(
        await phone.evaluate(
          "(() => { const node = document.querySelector('#outline'); const style = getComputedStyle(node); return node.offsetHeight > 0 && node.offsetHeight <= window.innerHeight && style.overflowY === 'auto'; })()",
        ),
        true,
        "the outline must scroll inside the drawer's height",
      );
      assert.equal(
        await phone.evaluate(
          "document.documentElement.scrollWidth - document.documentElement.clientWidth",
        ),
        0,
        "the playground must not overflow horizontally at 390px",
      );
    } finally {
      await phone.close();
    }
  });

  it("playground: Format lives in the editor's context menu and hover toolbar, and Alt+Shift+F keeps working", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      // Format and Rename come alive with the compiler; the old action-bar
      // buttons are gone, so the readiness probe is the status line itself.
      await page.waitFor("document.querySelector('#status').textContent.includes('compiler ready')");
      // Right-click on the editor opens the context menu at the pointer,
      // with the two editor actions and their chords.
      const rightClickAt = (pos) => `(() => {
        const coords = window.rhoPlayground.editor.coordsAt(${pos});
        document.querySelector('.cm-content').dispatchEvent(new MouseEvent('contextmenu', {
          clientX: coords.left + 2, clientY: (coords.top + coords.bottom) / 2,
          bubbles: true, cancelable: true,
        }));
        return true;
      })()`;
      await page.evaluate(rightClickAt(10));
      await page.waitFor("document.querySelector('.pg-menu')?.hidden === false");
      const menuItems = await page.evaluate(
        "[...document.querySelectorAll('.pg-menu-item')].map((item) => ({ label: item.querySelector('.pg-menu-label').textContent, chord: item.querySelector('.pg-menu-kbd').textContent, disabled: item.disabled }))",
      );
      assert.deepEqual(
        menuItems,
        [
          { label: "Format", chord: "Alt+Shift+F", disabled: false },
          { label: "Rename", chord: "F2", disabled: false },
        ],
        "the context menu must carry Format and Rename with their chords",
      );
      const menuRect = await page.evaluate(
        "(() => { const r = document.querySelector('.pg-menu').getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width }; })()",
      );
      assert.ok(menuRect.left >= 0 && menuRect.top >= 0, "the menu must sit inside the viewport");

      const messy = "fn main() -> i32 {\n  let total=1;\n    total+0\n}\n";
      const formatted = "fn main() -> i32 {\n  let total = 1;\n  total + 0\n}\n";
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(messy)})`);
      // The caret sits in the middle of the messy text; formatting keeps it,
      // approximately, by clamping into the new text.
      await page.evaluate("window.rhoPlayground.editor.setCaret(20)");
      // The context menu's Format item formats in place (and closes the menu).
      await page.evaluate(rightClickAt(10));
      await page.waitFor("document.querySelector('.pg-menu')?.hidden === false");
      await page.evaluate("document.querySelectorAll('.pg-menu-item')[0].click()");
      await page.waitFor(
        `window.rhoPlayground.editor.getText() === ${JSON.stringify(formatted)}`,
      );
      await page.waitFor("document.querySelector('.pg-menu')?.hidden === true");
      const caret = await page.evaluate(
        "(() => { const s = window.rhoPlayground.editor.selection(); return [s.start, s.end]; })()",
      );
      assert.ok(caret[0] <= formatted.length && caret[1] <= formatted.length, "the caret must be clamped into the new text");
      // The usual input path ran: the share link carries the formatted text.
      await page.waitFor(
        `(() => { const url = new URL(document.querySelector('#share-link').value); return url.hash.length > 1; })()`,
      );
      assert.match(
        await page.evaluate("document.querySelector('#file-name').textContent"),
        /edited program/,
      );

      // The hover toolbar carries the same actions: its Format button works,
      // and both buttons answer in the page's language.
      const hoverButtons = await page.evaluate(
        "[...document.querySelectorAll('.pg-editor-hover .pg-hover-btn')].map((button) => button.getAttribute('aria-label'))",
      );
      assert.deepEqual(
        hoverButtons,
        ["Format the program (Alt+Shift+F or Ctrl+S)", "Run the program (Ctrl+Enter)"],
        "the hover toolbar must carry Format and Run",
      );
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(messy)})`);
      await page.evaluate("document.querySelector('.pg-hover-format').click()");
      await page.waitFor(
        `window.rhoPlayground.editor.getText() === ${JSON.stringify(formatted)}`,
      );

      // Alt+Shift+F does the same without any pointer.
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(messy)})`);
      await page.evaluate(
        "(() => { document.querySelector('.cm-content').dispatchEvent(new KeyboardEvent('keydown', { key: 'F', code: 'KeyF', altKey: true, shiftKey: true, bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor(
        `window.rhoPlayground.editor.getText() === ${JSON.stringify(formatted)}`,
      );

      // A program the formatter must refuse (a comment it would have to
      // move) stays untouched, with a note in the status line.
      const unplaceable = "fn main() -> i32 {\n  let x /* mid */ = 1;\n  x\n}\n";
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(unplaceable)})`);
      await page.evaluate(rightClickAt(10));
      await page.waitFor("document.querySelector('.pg-menu')?.hidden === false");
      await page.evaluate("document.querySelectorAll('.pg-menu-item')[0].click()");
      await page.waitFor(
        "document.querySelector('#status').textContent.includes('Left unchanged')",
      );
      assert.equal(
        await page.evaluate("window.rhoPlayground.editor.getText()"),
        unplaceable,
      );
      // An already-formatted program says so instead of churns.
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(formatted)})`);
      await page.evaluate("document.querySelector('.pg-hover-format').click()");
      await page.waitFor(
        "document.querySelector('#status').textContent.includes('Already formatted')",
      );
      assert.equal(
        await page.evaluate("window.rhoPlayground.editor.getText()"),
        formatted,
      );
      // Escape closes the context menu without acting.
      await page.evaluate(rightClickAt(10));
      await page.waitFor("document.querySelector('.pg-menu')?.hidden === false");
      await page.evaluate(
        "(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()",
      );
      await page.waitFor("document.querySelector('.pg-menu')?.hidden === true");
      assert.equal(
        await page.evaluate("window.rhoPlayground.editor.getText()"),
        formatted,
        "Escape must close the menu without reformatting",
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: F2 (and the context menu) open the rename box, validate the name inline, and apply to every occurrence", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      await page.waitFor("document.querySelector('#status').textContent.includes('compiler ready')");

      const program = "fn main() -> i32 {\n  let total = 1;\n  total + 0\n}\n";
      const renamed = "fn main() -> i32 {\n  let sum = 1;\n  sum + 0\n}\n";
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      // The caret goes to the second use of `total`; F2 (and the button) open
      // the rename box prefilled with the symbol under it.
      await page.evaluate(
        `(() => { const text = window.rhoPlayground.editor.getText(); const caret = text.indexOf('total', text.indexOf('total') + 1); window.rhoPlayground.editor.setCaret(caret); return true; })()`,
      );
      await page.evaluate(
        "(() => { document.querySelector('.cm-content').dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor("document.querySelector('.rename')?.hidden === false");
      assert.equal(
        await page.evaluate("document.querySelector('.rename-input').value"),
        "total",
        "the box opens with the current name",
      );

      // An invalid name gets a short inline error, and Enter changes nothing.
      await page.type(".rename-input", "9bad");
      await page.waitFor("!document.querySelector('.rename-error').hidden");
      assert.match(
        await page.evaluate("document.querySelector('.rename-error').textContent"),
        /not a valid identifier/,
      );
      await page.evaluate(
        "(() => { document.querySelector('.rename-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor("document.querySelector('.rename')?.hidden === false");
      assert.equal(
        await page.evaluate("window.rhoPlayground.editor.getText()"),
        program,
        "an invalid name must not be applied",
      );

      // A keyword is refused with its own reason.
      await page.type(".rename-input", "let");
      await page.waitFor(
        "document.querySelector('.rename-error').textContent.includes('reserved keyword')",
      );

      // A legal name clears the error; Enter applies to both occurrences.
      await page.type(".rename-input", "sum");
      await page.waitFor("document.querySelector('.rename-error').hidden");
      await page.evaluate(
        "(() => { document.querySelector('.rename-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor(
        `window.rhoPlayground.editor.getText() === ${JSON.stringify(renamed)}`,
      );
      // The caret lands at the end of the renamed occurrence under it.
      assert.deepEqual(
        await page.evaluate(
          "(() => { const s = window.rhoPlayground.editor.selection(); return [s.start, s.end]; })()",
        ),
        [41, 41],
        "the caret ends the renamed occurrence the visitor started from",
      );
      // The renamed program type-checks: the diagnostics panel stays quiet.
      await page.waitFor(
        "document.querySelector('#diagnostics').textContent.includes('No diagnostics')",
      );
      assert.equal(
        await page.evaluate("document.querySelectorAll('.cm-lintRange-error').length"),
        0,
        "the renamed program must be squiggle-free",
      );

      // Escape cancels without touching the text. The caret ends the renamed
      // occurrence after a rename, so it goes back onto a name first.
      await page.evaluate(
        `(() => { const text = window.rhoPlayground.editor.getText(); const caret = text.indexOf('sum', text.indexOf('sum') + 1); window.rhoPlayground.editor.setCaret(caret); document.querySelector('.cm-content').dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true })); return true; })()`,
      );
      await page.waitFor("document.querySelector('.rename')?.hidden === false");
      assert.equal(
        await page.evaluate("document.querySelector('.rename-input').value"),
        "sum",
        "the box reopens with the symbol under the caret",
      );
      await page.evaluate(
        "(() => { document.querySelector('.rename-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor("document.querySelector('.rename')?.hidden === true");
      assert.equal(
        await page.evaluate("window.rhoPlayground.editor.getText()"),
        renamed,
      );

      // The context menu's Rename item opens the same box for the symbol
      // under the RIGHT-CLICKED position (the dedicated action-bar button
      // is gone — rename lives in the keyboard shortcut and this menu only).
      await page.evaluate(
        "(() => { const text = window.rhoPlayground.editor.getText(); const at = text.indexOf('sum'); const coords = window.rhoPlayground.editor.coordsAt(at + 1); document.querySelector('.cm-content').dispatchEvent(new MouseEvent('contextmenu', { clientX: coords.left + 2, clientY: (coords.top + coords.bottom) / 2, bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor("document.querySelector('.pg-menu')?.hidden === false");
      await page.evaluate("document.querySelectorAll('.pg-menu-item')[1].click()");
      await page.waitFor("document.querySelector('.rename')?.hidden === false");
      assert.equal(
        await page.evaluate("document.querySelector('.rename-input').value"),
        "sum",
        "the context menu renames the symbol under the right-clicked position",
      );
      await page.evaluate(
        "(() => { document.querySelector('.rename-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor("document.querySelector('.rename')?.hidden === true");

      // A position rename does not cover answers with a transient note.
      await page.evaluate(
        "(() => { window.rhoPlayground.editor.setCaret(0); document.querySelector('.cm-content').dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor("!document.querySelector('.editor-note').hidden");
      assert.match(
        await page.evaluate("document.querySelector('.editor-note').textContent"),
        /Nothing to rename/,
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: the caret's symbol is highlighted in the editor and the highlight clears off-symbol", { skip }, async () => {
    const program = "fn main() -> i32 {\n  let total = 1;\n  total + 0\n}\n";
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      await page.waitFor("document.querySelector('#status').textContent.includes('compiler ready')");

      // Put the caret on an identifier: both occurrences of `total` get the
      // soft background, rendered as CodeMirror mark decorations.
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      await page.evaluate(
        `(() => { const at = window.rhoPlayground.editor.getText().indexOf('total'); window.rhoPlayground.editor.setCaret(at); return true; })()`,
      );
      await page.waitFor("document.querySelectorAll('.rho-occ').length === 2");
      assert.deepEqual(
        await page.evaluate(
          "[...document.querySelectorAll('.rho-occ')].map((node) => node.textContent)",
        ),
        ["total", "total"],
        "every occurrence of the caret's symbol is highlighted",
      );

      // A caret on the `fn` keyword highlights nothing: the layer empties.
      await page.evaluate("window.rhoPlayground.editor.setCaret(0)");
      await page.waitFor("document.querySelectorAll('.rho-occ').length === 0");

      // Moving onto whitespace keeps it quiet — no noise off-symbol.
      await page.evaluate(
        `(() => { const at = window.rhoPlayground.editor.getText().indexOf('  total + 0') + 1; window.rhoPlayground.editor.setCaret(at); return true; })()`,
      );
      await page.waitFor(
        "document.activeElement === document.querySelector('.cm-content') && document.querySelectorAll('.rho-occ').length === 0",
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("language: the toggle switches the landing copy both ways, persists, and carries over", { skip }, async () => {
    // One shared browser context for the whole test: the carry-over leg
    // needs the playground to read the landing page's saved language, so
    // both pages must share storage.
    const sharedContext = await browser.newContext();
    const page = await browser.open({
      url: `${server.origin}/`,
      browserContextId: sharedContext,
    });
    try {
      // The switch is live only once the page module has applied the copy.
      await page.waitFor("document.documentElement.dataset.i18nReady === 'true'");

      // Start from a known state, whichever language the browser sniffs.
      await page.click(".lang-btn[data-lang-choice='en']");
      await page.waitFor("document.documentElement.lang === 'en'");
      assert.match(await page.evaluate("document.title"), /statically typed language/);

      // Switch to Chinese: the heading, the title and <html lang> follow.
      await page.click(".lang-btn[data-lang-choice='zh']");
      await page.waitFor("document.documentElement.lang === 'zh-CN'");
      assert.match(
        await page.evaluate("document.querySelector('.hero h1').textContent"),
        /内存确定/,
      );
      assert.match(await page.evaluate("document.title"), /WebAssembly/);
      assert.equal(await page.evaluate("localStorage.getItem('rho.lang')"), "zh");
      assert.equal(
        await page.evaluate(
          "document.querySelector('.lang-btn[data-lang-choice=\\'zh\\']').getAttribute('aria-pressed')",
        ),
        "true",
      );
      assert.equal(
        await page.evaluate(
          "document.querySelector('.lang-btn[data-lang-choice=\\'en\\']').getAttribute('aria-pressed')",
        ),
        "false",
      );

      // And back to English.
      await page.click(".lang-btn[data-lang-choice='en']");
      await page.waitFor("document.documentElement.lang === 'en'");
      assert.match(
        await page.evaluate("document.querySelector('.hero h1').textContent"),
        /Deterministic/,
      );

      // Save Chinese again, then open the playground: it starts in the saved
      // language, from the inline head script that runs before anything
      // paints. Both pages share one browser context on purpose — this is
      // the one test that exercises cross-page persistence; every other
      // test runs in its own context so saved language never leaks.
      await page.click(".lang-btn[data-lang-choice='zh']");
      await page.waitFor("document.documentElement.lang === 'zh-CN'");
      const playground = await browser.open({
        url: `${server.origin}/playground/`,
        browserContextId: sharedContext,
      });
      try {
        await playground.waitFor("document.documentElement.lang === 'zh-CN'");
        await playground.waitFor(
          "document.querySelector('[data-i18n=\"pg.exp.examples\"]').textContent.includes('示例')",
        );
        // The switch works both ways there too.
        await playground.click(".lang-btn[data-lang-choice='en']");
        await playground.waitFor("document.documentElement.lang === 'en'");
        assert.match(
          await playground.evaluate(
            "document.querySelector('[data-i18n=\"pg.exp.examples\"]').textContent",
          ),
          /Examples/,
        );
      } finally {
        await playground.close();
      }
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("pages look right at phone width: nothing sticks out sideways", { skip }, async () => {
    // Every route, at the phone's own depth: /docs/spec/style/ is three
    // levels deep, the /spec alias serves the overview one level deep, and
    // the 404 page (served for a mistyped address) must hold too.
    for (const path of ["/", "/playground/", "/docs/", "/docs/guide/", "/docs/spec/", "/docs/spec/style/", "/docs/interop/", "/docs/examples/", "/spec/", "/std/", "/api/", "/bench/", "/changelog/", "/no-such-page/"]) {
      const page = await browser.open({ url: `${server.origin}${path}`, width: 390, height: 844 });
      try {
        await page.waitFor("document.readyState === 'complete'");
        const overflow = await page.evaluate(
          "document.documentElement.scrollWidth - document.documentElement.clientWidth",
        );
        assert.equal(overflow, 0, `${path} overflows horizontally by ${overflow}px at 390px`);
      } finally {
        await page.close();
      }
    }
  });

  it("the keyboard walks the chrome: every Tab stop shows a visible focus", { skip }, async () => {
    // Real Tab presses (through the browser's input pipeline): focus moves,
    // so the :focus-visible styles apply exactly as for a keyboard visitor.
    // Every stop must be an interactive element with a non-invisible outline
    // — the site's one focus contract, on both themes' surfaces.
    const probe = `(() => {
      const el = document.activeElement;
      if (el === null || el === document.body) return null;
      const style = getComputedStyle(el);
      return {
        tag: el.tagName.toLowerCase(),
        id: el.id,
        // The CodeMirror editor is a contenteditable region — a real stop
        // of the playground's walk since the controls moved below the code.
        interactive: el.isContentEditable === true
          || ["a", "button", "select", "input", "textarea"].includes(el.tagName.toLowerCase()),
        outline: style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0,
      };
    })()`;
    for (const [path, stops, mustSee] of [
      // The guide's tab order: the skip-to-content link first, then the
      // brand, the five nav items (the Docs and Lib group buttons plus the three
      // direct links; the pages' own links ride their groups' panels —
      // the group walk below opens one), then the chrome tools. The
      // playground's first segment: the skip link, the brand and the
      // chrome tools (search, theme, the two language buttons), then the
      // page's own controls in reading order — the title bar's sidebar
      // toggle and the actions Run, Format, Share, Download, then the
      // sidebar's first collapsible header (the Explorer's chevron). Run
      // is the walk's landmark: the page's one Run button is
      // keyboard-first. The editor itself sits later in the order (its
      // hover toolbar's buttons are visibility:hidden while the editor is
      // not hovered or focused, so they take no stop), so the second
      // segment below walks the Input view's strip in the bottom panel.
      ["/docs/guide/", 9, ["#skip-link", "#search-open", "#theme-toggle"]],
      ["/playground/", 13, ["#skip-link", "#search-open"]],
    ]) {
      const page = await browser.open({ url: `${server.origin}${path}` });
      try {
        await page.waitFor("document.readyState === 'complete'");
        // A disabled control is no Tab stop at all: the playground disables
        // Run (and Download) while the mount's first example compiles and
        // runs. Walk the page only once that first compile has completed —
        // the Download button unlocks on the first successful compile.
        await page.waitFor(
          "document.querySelector('#run') === null || !document.getElementById('download').disabled",
          60000,
        );
        const seen = [];
        for (let at = 0; at < stops; at += 1) {
          await page.pressKey("Tab", { code: "Tab", windowsVirtualKeyCode: 9 });
          const stop = await page.evaluate(probe);
          assert.ok(stop !== null, `${path}: Tab stop ${at + 1} left no focused element`);
          assert.ok(stop.interactive, `${path}: Tab stop ${at + 1} is not interactive: ${JSON.stringify(stop)}`);
          assert.ok(
            stop.outline,
            `${path}: Tab stop ${at + 1} (${stop.id || stop.tag}) shows no visible focus outline`,
          );
          seen.push(`#${stop.id || stop.tag}`);
        }
        // The walk opens on the skip link and the tools are reached: the
        // skip link's stop is pinned (it is the debt item's whole point),
        // and its position FIRST is what makes it usable.
        assert.equal(seen[0], "#skip-link", `${path}: the first Tab stop is not the skip link`);
        for (const wanted of mustSee) {
          assert.ok(seen.includes(wanted), `${path}: the keyboard never reached ${wanted} (${seen.join(", ")})`);
        }
        if (path === "/playground/") {
          // The title bar is the actions row: after the chrome tools the
          // walk lands on the sidebar toggle, then Run — the page's whole
          // action surface, keyboard-first. (The chrome's own stop count is
          // the topbar's business; the walk pins the pair, not its index.)
          const at = seen.indexOf("#tb-sidebar");
          assert.ok(
            at !== -1 && seen[at + 1] === "#run",
            `the walk must cross the sidebar toggle then Run in order (${seen.join(", ")})`,
          );
        }
        // Shift+Tab walks back to the start — the order is a cycle, not a list.
        await page.pressKey("Tab", { code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 });
        const back = await page.evaluate("document.activeElement !== document.body");
        assert.ok(back, `${path}: Shift+Tab lost the focus entirely`);
        if (path === "/playground/") {
          // The second segment: the Input view's strip in the bottom panel.
          // The panel opens on Input; from Load file the walk lands on the
          // textarea (the strip's other controls are hidden or disabled in
          // text mode — a loaded file would disable the textarea itself,
          // the file owning the input). The script focus keeps the keyboard
          // modality, so :focus-visible applies exactly as on a real walk.
          await page.evaluate("window.rhoPlayground.ui.openPanel('input')");
          await page.waitFor("document.querySelector('#stdin-box')?.offsetParent !== null");
          await page.evaluate("document.querySelector('#stdin-load').focus()");
          await page.pressKey("Tab", { code: "Tab", windowsVirtualKeyCode: 9 });
          const stop = await page.evaluate(probe);
          assert.ok(stop !== null, `${path}: the strip's walk lost the focus`);
          assert.ok(stop.interactive, `${path}: the strip's next stop is not interactive: ${JSON.stringify(stop)}`);
          assert.ok(
            stop.outline,
            `${path}: the strip's stop (${stop.id || stop.tag}) shows no visible focus outline`,
          );
          assert.equal(stop.id, "stdin", `the walk must land on the textarea, got ${stop.id}`);
        }
        if (path === "/docs/guide/") {
          // The grouped nav is keyboard-openable: Enter on a group button
          // opens its disclosure panel, Tab walks into the panel's links in
          // order (the current page's link first among them on its own
          // group), and Escape closes and hands the focus back to the
          // button.
          const btn = `.nav-group[data-nav-group='docs'] > .nav-group-btn`;
          await page.evaluate(`document.querySelector(${JSON.stringify(btn)}).focus()`);
          // The text field on the keyDown is what lets the renderer's default
          // action (the button-activation click) through the synthetic event.
          await page.pressKey("Enter", { code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
          await page.waitFor(
            `document.querySelector(${JSON.stringify(btn)}).getAttribute('aria-expanded') === 'true'`,
          );
          await page.pressKey("Tab", { code: "Tab", windowsVirtualKeyCode: 9 });
          assert.equal(
            await page.evaluate(
              "document.activeElement === document.querySelector(\".nav-group[data-nav-group='docs'] .nav-panel a[aria-current='page']\")",
            ),
            true,
            "tab from the open group button walks onto the panel's current-page link",
          );
          await page.pressKey("Tab", { code: "Tab", windowsVirtualKeyCode: 9 });
          assert.equal(
            await page.evaluate(
              // The panel's order follows the section's reading order; the
              // migration guide joined right after the guide with docs50,
              // so it is the link the second Tab from the button lands on.
              "document.activeElement === document.querySelector(\".nav-group[data-nav-group='docs'] .nav-panel a[data-i18n='nav.migration']\")",
            ),
            true,
            "tab walks the panel's links in their order",
          );
          await page.evaluate(
            "(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()",
          );
          await page.waitFor(
            `document.querySelector(${JSON.stringify(btn)}).getAttribute('aria-expanded') === 'false'`,
          );
          assert.equal(
            await page.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(btn)})`),
            true,
            "escape returns the focus to the group button",
          );
        }
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    }
  });

  it("a mistyped address serves the bilingual 404, themed, with a working way home", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/no/such/deep/page/` });
    try {
      await page.waitFor("document.readyState === 'complete'");
      // The browser flags the document's own 404 status as a failed load;
      // everything below the document must still be silent.
      const stray = page.problems.filter((problem) => !/404|such/.test(problem));
      assert.deepEqual(stray, [], `problems beyond the 404 status itself: ${JSON.stringify(stray)}`);
      assert.equal(await page.evaluate("document.querySelector('h1')?.textContent"), "Page not found");
      // The upward probe found the site root: the in-site buttons resolved
      // to it, at three levels of mistyped depth.
      await page.waitFor("document.body.classList.contains('has-root')");
      assert.equal(
        await page.evaluate("document.getElementById('home-link').href"),
        `${server.origin}/`,
        "the way home must resolve to the site root",
      );
      assert.equal(
        await page.evaluate("document.getElementById('playground-link').href"),
        `${server.origin}/playground/`,
      );
      // Both languages ship, and the saved choice shows — the same law as
      // every built page. The saved-choice leg needs the two pages sharing
      // one browser context (storage persistence is the behavior under
      // test); every other page in the suite runs isolated.
      assert.ok(
        (await page.evaluate("document.body.textContent")).includes("页面不存在"),
        "the Chinese copy is missing from the 404 page",
      );
      const sharedContext = await browser.newContext();
      const page2 = await browser.open({
        url: `${server.origin}/also/missing/`,
        browserContextId: sharedContext,
      });
      try {
        await page2.waitFor("document.readyState === 'complete'");
        await page2.evaluate("localStorage.setItem('rho.lang', 'zh')");
        // Seed the theme too: the assertion below reads the pre-paint pin,
        // which only exists when a saved choice is in storage (isolation
        // means no sibling test's leftover choice is visible here).
        await page2.evaluate("localStorage.setItem('rho.theme', 'light')");
      } finally {
        await page2.close();
      }
      const zhPage = await browser.open({
        url: `${server.origin}/also/missing/`,
        browserContextId: sharedContext,
      });
      try {
        await zhPage.waitFor("document.readyState === 'complete'");
        // The zh block's own heading, visible; the EN block's stays in the
        // DOM but hidden by the language choice — so the first <h1> in the
        // document is not the answer, the visible one is.
        assert.equal(
          await zhPage.evaluate("document.querySelector('.lang-zh h1')?.textContent"),
          "页面不存在",
        );
        assert.notEqual(
          await zhPage.evaluate("document.querySelector('.lang-zh h1')?.offsetParent"),
          null,
          "the zh heading must be the visible one",
        );
        assert.equal(await zhPage.evaluate("document.documentElement.lang"), "zh-CN");
      } finally {
        await zhPage.close();
      }
      // The saved theme applies before paint, dark or light. The shared
      // context already carries the seeded theme pin.
      const light = await browser.open({
        url: `${server.origin}/still/missing/`,
        browserContextId: sharedContext,
      });
      try {
        await light.waitFor("document.readyState === 'complete'");
        assert.equal(await light.evaluate("document.documentElement.dataset.theme"), "light");
        assert.equal(await light.evaluate("getComputedStyle(document.body).color"), "rgb(23, 34, 46)");
      } finally {
        await light.close();
      }
      await page.evaluate("try { localStorage.removeItem('rho.theme'); localStorage.removeItem('rho.lang'); } catch {}");
    } finally {
      await page.close();
    }
  });

  it("playground: a typed std import just runs — no picker, no tab — and a misspelled one names its close units", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      // There is no picker anywhere: std is always importable, so the tab
      // strip carries nothing but the visitor's own files.
      assert.equal(
        await page.evaluate("document.querySelector('.pg-std-pick') !== null"),
        false,
        "the std picker must be gone",
      );
      // Typing the import is the whole story: the unit resolves against the
      // embedded sources, the program compiles and runs through the project
      // path, and no file joins the tab strip.
      await page.evaluate(
        `window.rhoPlayground.editor.setText(${JSON.stringify(
          'import "std/json";\n\nfn main() -> i32 {\n  json.depth(json.Json.Null)\n}\n',
        )})`,
      );
      await page.click("#run");
      await page.waitFor(
        "document.querySelector('#output .value').textContent.trim() === 'main() → 1'",
        30000,
      );
      assert.deepEqual(
        await page.evaluate("window.rhoPlayground.project.files()"),
        ["main.rho"],
        "no std unit is a tab",
      );
      assert.deepEqual(
        await page.evaluate("window.rhoPlayground.std.units()"),
        ["json", "bytesio", "text"],
        "the reached units are tracked — the units' own sibling imports close too",
      );

      // A unit whose own imports reach siblings resolves transitively, and
      // the run answers through the whole chain.
      await page.evaluate(
        `window.rhoPlayground.editor.setText(${JSON.stringify(
          'import "std/bitset";\n\nfn main() -> i32 {\n  let s = bitset.set(bitset.set(bitset.new(), 3), 9);\n  bitset.count(s)\n}\n',
        )})`,
      );
      await page.click("#run");
      await page.waitFor(
        "document.querySelector('#output .value').textContent.trim() === 'main() → 2'",
        30000,
      );
      assert.deepEqual(
        await page.evaluate("window.rhoPlayground.project.files()"),
        ["main.rho"],
        "still no tabs, whatever the units' own imports reach",
      );

      // The misspelling hint: a bogus std import's error line names the
      // close spellings, so the fix is one read away — and no fetch failed,
      // because the sources ride the page.
      const misspelled = 'import "std/jsn";\n\nfn main() -> i32 {\n  0\n}\n';
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(misspelled)})`);
      await page.click("#run");
      await page.waitFor(
        "document.querySelector('#diagnostics').textContent.includes('close std units: std/json')",
        30000,
      );
      assert.deepEqual(page.problems, [], "a bogus unit costs no network noise: no 404s, nothing");
    } finally {
      await page.close();
    }
  });

  it("a literal /…/index.html address hydrates like its directory form, and the URL normalizes", { skip }, async () => {
    // Static hosts serve every prerendered page at its literal
    // `<route>/index.html` address too, and the route table has no
    // ".html" match: the router hydrated its boundary where the document
    // carried a page, React #418'd on the mismatch, and wiped the whole
    // prerendered tree — the visitor got an empty shell. The boot script
    // rewrites the pathname to the directory form before the router
    // boots; the playground and a generated unit page must both come up
    // whole, at the canonical address, with nothing in the console.
    const playground = await browser.open({ url: `${server.origin}/playground/index.html` });
    try {
      await playground.waitFor("document.documentElement.dataset.i18nReady === 'true'");
      // The editor mounts asynchronously after hydration (the same wait
      // the visual-check run uses).
      await playground.waitFor("window.rhoPlayground?.editor !== undefined", 60000);
      assert.equal(
        await playground.evaluate("document.querySelector('main') !== null"),
        true,
        "the playground's main (editor included) must survive hydration",
      );
      assert.equal(
        await playground.evaluate("location.pathname"),
        "/playground/",
        "the literal address must normalize to the directory form",
      );
      assert.deepEqual(playground.problems, [], "the literal address must hydrate silently");
    } finally {
      await playground.close();
    }
    const math = await browser.open({ url: `${server.origin}/std/math/index.html` });
    try {
      await math.waitFor("document.documentElement.dataset.i18nReady === 'true'");
      assert.equal(
        await math.evaluate("document.querySelector('main') !== null"),
        true,
        "the unit page's main must survive hydration",
      );
      assert.equal(
        await math.evaluate("document.querySelector('#functions h2')?.textContent"),
        "Functions",
        "the unit's own content must hydrate, not the router's boundary",
      );
      assert.equal(
        await math.evaluate("location.pathname"),
        "/std/math/",
        "the unit page's literal address must normalize too",
      );
      assert.deepEqual(math.problems, [], "the unit page's literal address must hydrate silently");
    } finally {
      await math.close();
    }
  });
});

describe("the bench record's build-time validators", () => {
  /**
   * A minimal VALID record over the real lab registry: every field the
   * pages render present and usable, so each test below mutates exactly
   * one thing and the refusal it gets is the named arm. `wasmtime_ms`
   * stays null (the CLI is optional on a measuring machine), which also
   * keeps the global churn-guard table to the three in-process kinds.
   */
  function validBaseline() {
    const kernels = {};
    const guards = {};
    for (const kernel of LAB_KERNELS) {
      kernels[kernel.name] = {
        rho_ms: 1.5,
        rust_ms: 1.0,
        js_ms: 2.0,
        ratio_rust: 1.5,
        ratio_js: 0.75,
        bytes: 4096,
        wasmtime_ms: null,
        memory_growth_pages: 2,
        startup: { compile_ms: 3, instantiate_ms: 1, first_call_ms: 0.5 },
        checksums: { default: "12345", small: "678" },
        churn_guard: { min: 1.4, reMin: 1.6, max: 1.5, ok: true },
      };
      for (const kind of ["rho", "rust", "js"]) {
        guards[`${kernel.name}:${kind}`] = { min: 1.4, reMin: 1.6, max: 1.5, ok: true };
      }
    }
    return {
      date: "2026-12-19",
      machine: { os: "test", cpu: "test", node: "test", rustc: "test", cargo: "test" },
      method: "min of 9 runs, interleaved, with a churn re-check between halves — the lab's house method",
      load_note: "one quiet session; the machine idled below the lab's load ceiling throughout",
      kernels,
      churn_guard: guards,
    };
  }

  it("accepts a complete record over the real registry, untouched", () => {
    const baseline = validBaseline();
    assert.equal(validateBenchBaseline(baseline, LAB_KERNELS), baseline);
  });

  it("refuses a kernel whose rho_ms is missing, naming the kernel and the field", () => {
    const baseline = validBaseline();
    delete baseline.kernels[LAB_KERNELS[0].name].rho_ms;
    assert.throws(
      () => validateBenchBaseline(baseline, LAB_KERNELS),
      (err) =>
        err.message.includes(`missing a usable 'rho_ms' for '${LAB_KERNELS[0].name}'`) &&
        err.message.includes("lab/results/baseline.json"),
    );
    // A non-finite time is as unusable as a missing one.
    const nan = validBaseline();
    nan.kernels[LAB_KERNELS[0].name].rho_ms = Number.NaN;
    assert.throws(
      () => validateBenchBaseline(nan, LAB_KERNELS),
      /missing a usable 'rho_ms'/,
    );
  });

  it("refuses a kernel missing from the registry comparison in both directions", () => {
    // A kernel the registry knows and the file lacks...
    const missing = validBaseline();
    delete missing.kernels[LAB_KERNELS[LAB_KERNELS.length - 1].name];
    assert.throws(
      () => validateBenchBaseline(missing, LAB_KERNELS),
      /out of step with the lab's kernel registry \(file records: .*; registry: .*\)/,
    );
    // ...and one the file carries that the registry does not know.
    const extra = validBaseline();
    extra.kernels.phantom = structuredClone(extra.kernels[LAB_KERNELS[0].name]);
    assert.throws(
      () => validateBenchBaseline(extra, LAB_KERNELS),
      /out of step with the lab's kernel registry/,
    );
  });

  it("refuses a per-kernel churn guard that is missing or not usable", () => {
    const baseline = validBaseline();
    delete baseline.kernels[LAB_KERNELS[0].name].churn_guard;
    assert.throws(
      () => validateBenchBaseline(baseline, LAB_KERNELS),
      new RegExp(`missing a usable 'churn_guard' for '${LAB_KERNELS[0].name}'`),
    );
  });

  it("refuses a global churn guard missing for one kernel:kind column", () => {
    const baseline = validBaseline();
    delete baseline.churn_guard[`${LAB_KERNELS[1].name}:rust`];
    assert.throws(
      () => validateBenchBaseline(baseline, LAB_KERNELS),
      new RegExp(`missing a usable churn guard for '${LAB_KERNELS[1].name}:rust'`),
    );
    // A failed guard is DATA (the page renders the failed verdict), not a
    // refusal: the record stays valid.
    const failing = validBaseline();
    failing.churn_guard[`${LAB_KERNELS[1].name}:rho`].ok = false;
    assert.equal(validateBenchBaseline(failing, LAB_KERNELS), failing);
  });

  it("refuses an empty or stub load note — the caveat is the record's", () => {
    const empty = validBaseline();
    empty.load_note = "";
    assert.throws(() => validateBenchBaseline(empty, LAB_KERNELS), /missing its load note/);
    const stub = validBaseline();
    stub.load_note = "short";
    assert.throws(() => validateBenchBaseline(stub, LAB_KERNELS), /missing its load note/);
    const absent = validBaseline();
    delete absent.load_note;
    assert.throws(() => validateBenchBaseline(absent, LAB_KERNELS), /missing its load note/);
  });

  it("refuses a body fragment whose prerendered English drifted from the copy layer", () => {
    const copy = benchCopyLookup(SHARED_COPY.en);
    const key = "lab.methodNote";
    assert.equal(typeof copy[key], "string", "the fixture needs a real copy key");
    // The drift, constructed: a stale sentence the route never registered.
    const drifted = `<div><p data-i18n="${key}">Best of 5, hand-typed long ago.</p></div>`;
    assert.throws(
      () => assertBenchCopyAgreement(drifted, copy),
      (err) =>
        err.message.includes(`'${key}' drifted from the copy layer`) &&
        err.message.includes("fragment:") &&
        err.message.includes("copy:"),
    );
    // The honest fragment — whitespace differences are the one allowed
    // drift (the source wraps, the dictionary does not).
    const wrapped = `<div><p data-i18n="${key}">\n      ${copy[key].replace(" ", "\n      ")}\n    </p></div>`;
    assert.doesNotThrow(() => assertBenchCopyAgreement(wrapped, copy));
    // A key the copy layer lacks is its own refusal.
    assert.throws(
      () => assertBenchCopyAgreement('<p data-i18n="no.such.key">x</p>', copy),
      /references copy key 'no\.such\.key', which the page's copy lacks/,
    );
  });
});
