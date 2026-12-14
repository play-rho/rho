import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { listExamples } from "../../../tools/examples.mjs";
import { findBrowser, launchBrowser } from "./browser.mjs";
import { startStaticServer } from "../serve.mjs";
// The copy layers, imported straight from their TypeScript sources (Node
// strips the types): each page's bundle registers the shared layer plus its
// own, and the tests check exactly that union.
import { SHARED_COPY } from "../src/assets/i18n.ts";
import { LANDING_COPY } from "../src/assets/landing-copy.ts";
import { PG_COPY } from "../src/assets/pg-copy.ts";
import { INTEROP_COPY } from "../src/assets/interop-copy.ts";
import { GUIDE_COPY } from "../src/assets/guide-copy.ts";
import { EXAMPLES_COPY } from "../src/assets/examples-copy.ts";
import { STD_COPY } from "../src/assets/std-copy.ts";
import { SPEC_COPY } from "../src/assets/spec-copy.ts";
import { CHANGELOG_COPY } from "../src/assets/changelog-copy.ts";
import { API_COPY } from "../src/assets/api-copy.ts";

const SITE = fileURLToPath(new URL("../", import.meta.url));
const DIST = join(SITE, "dist");
const EXAMPLES = join(SITE, "..", "..", "examples");

const playgroundExamples = listExamples(EXAMPLES);
const examples = new Map(
  [...playgroundExamples, ...listExamples(join(EXAMPLES, "bench"))].map((example) => [
    example.file,
    example,
  ]),
);

/** Every built page and the copy layers its script registers. */
const PAGES = [
  { path: "index.html", layers: [SHARED_COPY, LANDING_COPY] },
  { path: "playground/index.html", layers: [SHARED_COPY, PG_COPY] },
  { path: "guide/index.html", layers: [SHARED_COPY, GUIDE_COPY] },
  { path: "spec/index.html", layers: [SHARED_COPY, SPEC_COPY] },
  { path: "interop/index.html", layers: [SHARED_COPY, INTEROP_COPY] },
  { path: "examples/index.html", layers: [SHARED_COPY, EXAMPLES_COPY] },
  { path: "std/index.html", layers: [SHARED_COPY, STD_COPY] },
  { path: "api/index.html", layers: [SHARED_COPY, API_COPY] },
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
      assert.ok(examples.has(file), `the benchmark table lists '${file}', which is not in examples/bench/`);
    }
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
    for (const layer of [SHARED_COPY, LANDING_COPY, PG_COPY, INTEROP_COPY, GUIDE_COPY, EXAMPLES_COPY, STD_COPY, SPEC_COPY, CHANGELOG_COPY, API_COPY]) {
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
    for (const layer of [SHARED_COPY, LANDING_COPY, PG_COPY, INTEROP_COPY, GUIDE_COPY, EXAMPLES_COPY, STD_COPY, SPEC_COPY, CHANGELOG_COPY, API_COPY]) {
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
    // one allowed difference (source lines wrap; dictionary strings do not).
    const normalize = (text) => text.replace(/\s+/g, " ").trim();
    const unescape = (text) =>
      text
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&#39;", "'")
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
          normalize(merged[key]),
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
            normalize(merged[key]),
            `${path}: the shipped ${attribute} for '${key}' drifted from the dictionary's English`,
          );
        }
      }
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
    assert.ok(home.includes('href="./spec/"'), "the landing links the spec page");
    assert.ok(home.includes('href="./changelog/"'), "the landing links the changelog page");
    assert.ok(!home.includes("git clone"), "the landing never teaches a checkout install");
    assert.ok(home.includes("npm install -g @play-rho/cli"), "the landing teaches the npm flow");
    assert.ok(home.includes("rho init hello"), "the landing teaches rho init");
    // The README's safety contract is ported onto the spec page, not
    // deep-linked: pin sentinel sentences from both sides so a drift in
    // either the README section or the port fails loudly.
    const readme = readFileSync(join(SITE, "../../README.md"), "utf8");
    assert.ok(readme.includes("## Safety, stated precisely"), "the README safety section is the source of truth");
    const spec = readFileSync(join(DIST, "spec/index.html"), "utf8");
    for (const sentinel of [
      "Reference counting is verified, not trusted",
      "Reference cycles leak",
      "Builds are reproducible",
    ]) {
      assert.ok(spec.includes(sentinel), `the spec safety section drifted from the README: '${sentinel}'`);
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
    const interop = readFileSync(join(DIST, "interop/index.html"), "utf8");
    assert.ok(interop.includes('href="../spec/#safety"'), "the interop contract points at the in-site safety section");
  });

  it("the pages share one navigation: the same doc links, in the same order", () => {
    // The shared order every doc page must carry (the landing may prepend its
    // own in-page anchors; the playground is a full-app page with the same
    // vocabulary but its own emphasis).
    const sharedOrder = [
      "nav.guide",
      "nav.spec",
      "nav.interop",
      "nav.examples",
      "nav.std",
      "nav.api",
      "nav.changelog",
      "nav.playground",
      "nav.github",
    ];
    const ours = new Set(["guide", "spec", "examples", "std", "api", "changelog", "interop"]);
    for (const { path } of PAGES) {
      const html = readFileSync(join(DIST, path), "utf8");
      const topbar = /<header class="topbar">([\s\S]*?)<\/header>/.exec(html);
      assert.ok(topbar !== null, `${path} has no topbar`);
      const keys = [...topbar[1].matchAll(/data-i18n="(nav\.[a-z.]+)"/g)].map((m) => m[1]);
      const filtered = keys.filter((key) => sharedOrder.includes(key));
      if (ours.has(path.split("/")[0])) {
        assert.deepEqual(
          filtered,
          sharedOrder,
          `${path} top navigation diverges from the shared order`,
        );
      } else {
        for (const key of filtered) {
          assert.ok(sharedOrder.includes(key), `${path} carries a stray nav key '${key}'`);
        }
      }
      const current = [...topbar[1].matchAll(/aria-current="page"/g)].length;
      assert.ok(current <= 1, `${path} marks ${current} nav entries as current`);
    }
  });

  it("the api page exists, is in every doc nav, and is generated from the real sources", () => {
    const html = readFileSync(join(DIST, "api/index.html"), "utf8");
    // Every doc page (the playground is a full-app page with no doc nav)
    // links the api page right after std.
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
    const units = [
      "base64", "bigint", "bits", "bitset", "bytesio", "checked", "csv", "deque",
      "fmt", "hash", "hex", "image", "inflate", "ini", "json", "math", "omap", "parse",
      "pqueue", "props", "random", "sort", "test", "text", "time", "wav",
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

  it("ships the compiler once, as its own lazily loaded script", async () => {
    const compiler = await import(pathToFileURL(join(DIST, "assets", "compiler.js")).href);
    assert.equal(typeof compiler.compile, "function");
    assert.equal(compiler.compile("fn main() -> i32 {\n  1 + 1\n}\n").ok, true);
    const { VERSION } = await import("@play-rho/compiler");
    assert.equal(compiler.VERSION, VERSION);

    // Page scripts must not carry the compiler: the landing page stays small
    // until the visitor runs something. The showcased programs ride along as
    // data (the tour cards' sources and the playground dropdown), so these
    // budgets track the example set, not the compiler.
    const gzipKb = (file) => gzipSync(readFileSync(join(DIST, "assets", file))).length / 1024;
    // 21 -> 22: the playground's exports panel and module size readout add
    // their bilingual copy to the dictionary both pages bundle. The export-
    // call machinery itself stays out of this bundle (export-runner.ts keeps
    // it beside the panel that uses it). Later the copy split into per-page
    // layers (landing-copy.ts, pg-copy.ts): the landing bundle stopped
    // carrying the playground's strings and the example-title map, so it
    // measured ~20.4 KB even after the interop teaser and the docs links —
    // the pinned 22 stays as the ceiling, not the norm.
    // 22 -> 23: the example payload grew by three programs (indexing sugar,
    // loop labels, for-with-index) — the budgets track the example set, not
    // the compiler.
    // 23 -> 24: the example payload grew by three programs again (collection
    // literals, deferred init, constructor sugar). Measured 23.53 KB; the
    // overloads teaching in 02-structs-and-traits measured 23.60 on the
    // merged base and 23.85 with it, still under the pin.
    // 24 (measured 13.8): the landing now carries only the sources its own
    // cards name (examples:landing) instead of the whole example set —
    // the payloads track each page's example set from here on.
    assert.ok(gzipKb("landing.js") < 24, "landing.js grew past its budget");
    // 160: the playground carries CodeMirror 6 (state, view, commands,
    // language, autocomplete, lint — the editor is the product on this page),
    // the language services shared with the LSP (the pure analysis of
    // @play-rho/lsp/analysis, compiler-free by design), the completion popup,
    // hover tooltip, squiggle and occurrence decorations, the F2 rename box,
    // the bilingual copy and the showcased programs as data. The landing page
    // and the worker import @play-rho/playground/core instead and stay free
    // of the editor.
    // The exports panel (abi rows, per-scalar inputs, run buttons), the wasm
    // section reader behind the module size readout and the download helper
    // joined it: 155 -> 158.
    // 160 -> 162: the multi-file project — a tab strip of files over one
    // editor (add-file input, main badge, per-tab close), Run and the
    // keystroke check going through the compiler's project API so imports
    // resolve across the tabs the way the CLI resolves a project, per-tab
    // diagnostics with an imported module's problem surfaced on the root's
    // import line, and the bilingual copy for the strip.
    // 162 -> 163: the quick-fix strip under each diagnostic (the LSP's
    // mechanical fixes — turbofish removal, close-name rename, import with
    // the use qualified through its module, the implement-the-missing-trait-
    // methods action — as buttons that apply to the editor) and the
    // whole-form completion snippets (fn/impl/for/… templates with tab
    // stops, the trait-method stubs, the struct-literal sugar), whose
    // context-aware ranking lives in the shared analysis this bundle carries.
    // 162.1 -> 163.31: the shared analysis now re-exports the builtin surface
    // from the compiler's builtins-doc module (rho doc and the API page read
    // the same tables), so the pure-data tables ride the playground bundle
    // too — the one-table-for-everything law's honest cost. The overloads
    // teaching in 02-structs-and-traits adds ~0.24 (163.55), and the editor
    // side of the collection syntax adds ~1.4 more: the constructor-sugar
    // table with its per-arity items and hover, the map/set literal
    // templates, and the deferred-initialization hover's assignment scan —
    // 163 -> 166 is a ceiling, not the norm (zlib shifts a fraction of a
    // KB across builds).
    // 166 (measured 165.7): the first std-library examples joined the
    // payload (base64+hash, fmt+math, wav+bytesio), and the records slimmed
    // to {file, program} — the title rides only for an example the titles
    // map does not translate, and the whole file text stays in the test
    // suite. The dropdown is the one consumer of the whole set.
    // 166 -> 171 (measured 169.7): the language-server gaps joined the
    // editor — signature help (the compact analysis core plus the caret
    // tooltip on `(`/`,`; the method-call layer stays server-side), the
    // auto-import completions over the project's other tabs (the qualified
    // spelling plus the import line as an additional edit), and the
    // cross-tab rename (`renameProject` with per-file edits through the
    // lang-ui hooks). Go-to-definition and the clickable import paths were
    // trimmed from the page first and still did not fit: the must-land
    // editor features cost ~4 KB gzip against a 0.3 KB headroom, so the
    // ceiling moves the minimum measurable step, as 163 -> 166 did.
    // 171 -> 172 (measured 171.29 over the 169.78 before): the shared
    // analysis now reaches the identifier uses inside interpolation `${...}`
    // parts — a whole interpolated string lexes as one token, so highlight,
    // rename, references, definition and hover recover them from the part's
    // AST (the occurrence walk, the caret identification and the context and
    // scope descents), fixing renames that used to leave the old name inside
    // the string.
    // 172 -> 176 (measured 175.65 over the 171.58 before): four std-library
    // examples joined the payload — the print queue (pqueue+deque+text),
    // seeded darts (random+fmt), the club leaderboard (sort+omap+fmt) and
    // the weather table (csv+json+parse) — the dropdown is the one consumer
    // of the whole set, and the budgets track the example set.
    // 176 -> 177: two joins — the image pipeline (std/image: PNG
    // encode/decode, resize, gray) as the fifth std-library example in the
    // dropdown payload, and the editor-side completion work: the analysis'
    // context tier now reaches CodeMirror as a boost (the Array-above-locals
    // fix), method completions insert the whole call shape with tab stops,
    // and the fixes strip names its count. Measured 176.12 with the latter
    // alone; the example program rides on top.
    assert.ok(gzipKb("playground.js") < 177, "playground.js grew past its budget");
    // 1.7 -> 1.9: the worker answers export calls too — callRhoExport shares
    // nearly its whole path with executeProgram (instantiate, trap decode).
    assert.ok(gzipKb("run-worker.js") < 2, "run-worker.js grew past its budget");
    // 82: the compiler carries the union of the width-monomorphized
    // collection runtime (word/wide slot variants, plus the rho_map_pairs
    // snapshot variants for `for (k, v) in m`) and the speed runtime
    // (n-ary concat with scalar fast-path pieces, immortal literals,
    // word-at-a-time hash), the demand-driven runtime-inclusion machinery
    // (body scanner + inclusion graph) — which more than pays for itself by
    // halving the emitted modules — the dyn Trait object machinery (parse/
    // check of `dyn` types, vtable emission and dispatch thunks) and the
    // tuple/operator-trait machinery (76 -> 81: dyn Trait, then tuples,
    // operator traits and for-over-Map landed in the compiler). 81 -> 82:
    // the checker's pointed diagnostic for a trait's name written where a
    // type is expected, with the `Self` test that keeps it from suggesting a
    // `dyn` the language does not have (the bundle had 127 bytes of room).
    // 82 -> 84: element access is emitted in place at each call site instead
    // of going through runtime helper bodies (todo §4), with a per-call-site
    // plan that also drives the demand-driven inclusion set, plus the
    // single-consumer local.set/local.get fold; emitted modules shrink in
    // exchange (fir 3793 -> 3477 bytes, luma 3476 -> 3221, mandel 751 -> 539).
    // 84 -> 86, landing 20 -> 21: bounds-checked element access — the
    // compare-and-trap at every array/bytes/pop access, the trap-record
    // writer and the source-name region, the unchecked builtins' plumbing,
    // and the conservativeness-exclusion pass that elides checks for
    // provably-in-bounds loops. The compiler pays ~2 KB so every module is
    // memory-safe at its own access sites.
    // 86 -> 88: a host can call the module — `pub fn` exports with checked
    // signatures, the build-time EmitOptions (OOM trap record or hook,
    // initial/maximum/fixed memory), the standard `name` section and rho's
    // `rho_abi` section, and the unconditional `rho.oom` import retired (a
    // default-built module now loads with an empty import object).
    // 88 -> 90: floats become first-class — the thirteen single-instruction
    // surface methods (sqrt/abs/floor/ceil/trunc/nearest/min/max/copysign
    // over f64 and f32), the bit reinterpretation pair (toBits/from_bits),
    // and division/modulo by a constant reduced to multiply-high + shift at
    // compile time. Kernel modules shrink in exchange; the compiler pays for
    // the checking, the Granlund-Montgomery magic search and the reinterpre-
    // tation plumbing.
    // 90 -> 92: the user-function inliner — singleton-SCC eligibility, body
    // and growth budgets, per-call-site regions (blockScope/leaveBlock) whose
    // scope frames make inlined callees die at exactly the lifetime the
    // standalone call had (rc-insert's new "scope" frame kind), early-return
    // carriers, and the pass's wiring between tail recursion and the bounds
    // analysis. Multi-site callers trade bytes for frames; single-site
    // callers and their dead helpers shrink.
    // 92 -> 93: every runtime failure carries a rho location — kind 3
    // (checked division and remainder: divisor 0 and the MIN / -1 overflow
    // trap with the operands and the site's offset), kind 4 (the call-depth
    // check, depthLimit option, g_frame_depth plumbing with export-entry
    // resets), kind 5 (assert/debug_assert/unreachable with literal messages
    // stored in the record's message pointer/length words), the 6-parameter
    // trap writer, the CLI's kind messages, and the `_start` name-section
    // entry.
    // 93 -> 94: host functions declared in rho — the `extern "module" fn`
    // surface (parse, checker registration with boundary-scalar signature
    // checks shared with the exports, import stubs in IR, and emission of one
    // import per REACHABLE extern — an uncalled extern contributes nothing, so
    // tree-shaking keeps the import section honest). The host side pays too:
    // instantiateRho accepts the extern import object.
    // 94 -> 96: the remaining RC traffic reductions — borrowed `rho_str_len`
    // (the `_b` twin plus its receiver-set entry), the two-operand borrow for
    // `rho_str_eq` (the BORROW_ARGS rewrite scan, the `borrowArgs` IR flag and
    // its verifier rule), and the gated last-use move into a consuming call
    // (mention accounting, the `cond` frame kind, the weak-observability
    // gate). Emitted modules shrink in exchange (a string build loop drops
    // from 3 user RC sites to 0).
    // 96 -> 97: the bounds walk's explicit-stack form (the pipeline's last
    // recursive traversal; the measured arm ceiling moves ~6,500 -> ~830,000)
    // and static-data auto-fit for the initial memory (a >64 KiB literal pool
    // instantiates at the default build; an explicit too-small initial-pages
    // gets the required page count in its diagnostic).
    // 97 -> 99: the interval-based bounds-check elimination below the
    // counting-loop proof — symbolic linear forms over write-once locals,
    // induction recognition (including condition-computed bounds like
    // `k < n - 1`), the build-law receiver lengths, and the on-demand
    // knowledge scans. Kernels elide their affine hot sites (`cs.get(k2)`,
    // `xs.get(idx - k2)`, luma's offset gets) that the bare-counter proof
    // never touched.
    // 99 -> 101: the rich boundary — `rho_abi` section v2 (one kind byte
    // per value), the boundary value classifier in the checker, the
    // `rho_abi_alloc`/`rho_abi_free` helpers (alloc emits per-kind object
    // shapes), and the declarations walker's rich mapping. Strings, Bytes
    // and Array[byte] cross the boundary; `rho build --web` turns the
    // section into typed ES-module glue.
    // 101 -> 102: the loop-invariant access hoist (hoist.ts) — the
    // by-exhaustiveness loop scan, the header-read splicing and the site
    // annotations that cut two dependent loads per element access out of
    // every provably-unchanged loop (fir 1.5-1.7x, luma 1.15-1.19x A/B).
    // 102 -> 105: the string <-> bytes boundary — the one UTF-8 decoder
    // behind `string::from_bytes`/`from_bytes_lossy` (WHATWG maximal-subsequence
    // replacement), `into_bytes`, and the checked-arithmetic wave that rode the
    // same lane. Measured 103.46 KB at that wave's commit; the from_bytes fix
    // itself is size-neutral.
    // 105 -> 106: Array[byte] is byte-packed (one byte per element, the same
    // layout Bytes has): new `1`-suffixed runtime helpers, a disposal-walk
    // branch, the packed boundary allocator and the store-through-byte-cast
    // elision. Measured 105.12 KB at that change's commit; the kernels'
    // memory growth drops 4x with it (luma 1368 -> 344 pages).
    // 106 -> 109: the indexing sugar a[i] / a[i] = v (with the compound
    // forms and the turbofish hint), labeled break/continue lowered with
    // flag locals and region guards, and for-with-index — three language
    // features with their parser, checker, formatter and diagnostics.
    // Measured 105.1 KB before and 108.5 KB after that commit (an esbuild
    // metafile scan found no duplication; the weight is the lowering).
    // 109 -> 111: the rich extern boundary — the rho_abi section gains the
    // import table (version 4: reader and writer), extern call sites carry
    // the borrowArgs mark and the zero-check for rich results (trap kind 6),
    // and the raw d.ts spells the RhoImports interface. Measured 109.55 KB
    // at that change's commit (the import-table encoder/decoder and the
    // call-site check are the weight; the glue-side wrappers are CLI-only
    // and not in this bundle).
    // 111 -> 115: the strength-reduction and bulk-fill passes (strength.ts,
    // bulkfill.ts and their emitter helpers). Measured 114.2 KB with both
    // on; every configuration exceeds 111 (strength-only 112.7, bulkfill-
    // only 111.7), so no partial landing ships under the old ceiling. The
    // trade, measured in lab/results/lane-sr.json: luma runs 8% faster
    // against Rust (2.88 -> 2.68x) and its memory growth falls 344 -> 129
    // pages, fir 2.49 -> 2.44x, mandel/fnv parity held with bit-exact
    // goldens. The weight is the two recognizers plus four fill_new helper
    // bodies.
    // 121 -> 123: the perf lane's three levers, measured 122.4 KB gzip with
    // all of them landed (baseline 119.82). The weight is the LCG recurrence
    // rewrite (lcgunroll.ts, ~1.7 KB: the recognizer plus the grouped-loop
    // builder — the perf-attribution lab's first-ranked lever, luma -34%
    // measured at source level with bit-exact goldens), the zip min-law
    // bounds rule (~0.8 KB after factoring the condition whitelist and the
    // step-write scan the two recognizers share), and the for-loop counter
    // spellings in the two init laws plus two soundness guards strength.ts
    // was missing (~0.1 KB; the guards fix a register-lockstep hole a
    // continue path could desynchronize and an inner-claimed hoist word the
    // outer loop could read too early). Claimcheck pins each recognizer
    // structurally (opt/zip-fires, opt/forin-recognized, opt/for-range-
    // recognized, opt/lcg-fires) and lcgunroll.test.ts pins the rewrite
    // exactness against an i32-ring model.
    // 118 -> 121: function overloads — the overload sets and their pointed
    // rejections (generic mix, extern mix, method not overloadable, identical
    // signatures, the pub/ABI boundary), the per-arity then exact-type call
    // resolution with per-candidate literal re-inference and its type
    // fix-ups, the `$`-mangled member names, and the pub-overload message
    // `rho doc` shares with the checker. Measured 119.82 KB gzip with the
    // whole feature (baseline 118.00); the weight is the acceptance
    // classifier and the diagnostics, not emission — compiled modules only
    // ever carry the member bodies their call sites resolve to.
    // 116 -> 119: the collection literals and their companions — the
    // Array/Map/Set literal kinds end to end (parser scan + kinds, checker
    // inference, the `*_new` + insert lowerings, printer), the deferred
    // initialization definite-assignment flow machinery (the branch-join
    // state and its pointed diagnostics), the `Type.new()` constructor
    // sugar on the builtin names, and the `Bytes.new(n)` runtime body.
    // Measured 118.01 KB gzip with the whole set (baseline 115.48); the
    // weight is the checker's flow join and the literal kinds' five-surface
    // plumbing, the runtime helper is one small body.
    // 115 -> 116: the Bytes element write — `b[i] = v` and the compound
    // forms over Bytes land end to end (checker kind, lowering with the
    // compound borrow law, two runtime bodies at fixed ordinals 45/46, and
    // the elision/borrow/hoist/strength table wiring). Measured 115.10 KB
    // with the feature; the inline-only variant measured 115.06, so the
    // cost is the acceptance logic itself, not the helpers. The Bytes
    // unchecked spellings (`b.setUnchecked`, accepting a runtime body that
    // already existed) added 0.04: 115.14 measured.
    // 123 -> 126: the PERF-5 lane's three codegen levers, measured 125.47 KB
    // gzip with all of them landed (baseline 122.58 at 66c5d40a, itself up
    // from the 122.4 the previous entry recorded). The weight is the
    // counting-loop 2x unroll (unroll.ts, ~2.1 KB: the flat-body recognizer,
    // the fresh-local clone, and the grouped-bound builder — the tap loop's
    // condition amortizes over two taps, 36 -> 20.5 ops/tap on fir's inner
    // loop with the golden checksum bit-exact), the temp-local coalescing
    // pass (coalesce.ts, ~1.3 KB: the dominated-read rename plus the
    // while-condition and chain folds it feeds into the emitter's cleanup
    // plan), and the push fast-path expander (~0.5 KB in emit.ts: the
    // capacity check + store + length bump inline, the grow path stays in
    // the callee). The four passes' shared walk helpers moved to irwalk.ts
    // so the bundle ships one copy. Claimcheck pins the new shape
    // structurally (opt/tap-unroll-fires: the firing side must duplicate the
    // body, +147 bytes measured) and the strength/bounds suite pins the
    // per-copy registers and renames the unroll creates.
    // 126 -> 127: the formatter's print-width wrapping (100 columns) —
    // `fmtW` measures each statement value's flat header line and breaks
    // call argument lists, collection and struct literals, top-level binary
    // chains and the try operator across lines when it runs past the width.
    // The 126 floor was already spent before this lane: PERF-5's codegen
    // levers above landed at 125.47 and the tree has since drifted —
    // measured 125.92 at this writing — leaving 0.08 KB of headroom. The
    // formatter core alone (statement-value measuring, the call/collection/
    // chain break points) costs 0.50 — six times that — and the whole
    // feature lands at 126.63 (+0.71): the bulk is that width-aware
    // wrapper, the rest is the huge-literal guard that keeps an
    // unbreakable line (a giant encoded payload, a long import path) as it
    // is, the wrapped parameter lists of `fn` declarations, and the
    // if/while/match header and try-operator breaks. Staying under 126
    // would have meant shipping without the guard, so the ceiling follows
    // the file's usual per-feature step. The floor check is the
    // pre-existing `formatResult` re-parse, so no new runtime helper ships.
    assert.ok(gzipKb("compiler.js") < 127, "compiler.js grew past its budget");
    // The docs pages' shared script: the card engine (compile + run worker +
    // i18n machinery) plus, as data, every example program (the gallery shows
    // them all and the guide embeds a selection) and the docs pages' bilingual
    // copy layers. Measured 26.5 KB gzip; the example payload is the bulk, and
    // it is the same data the playground's dropdown has always carried. The
    // three reference pages share one asset on purpose, like site.css.
    // Later measured 27.45 KB: the example payload grew by three programs
    // (indexing sugar, loop labels, for-with-index). 27.45 -> 27.99: the guide
    // teaches the new spellings — a collections paragraph for the index sugar
    // (bounds-checked identity to .get/.set, arrays-only writes, no mut
    // needed) and a control-flow paragraph for loop labels and for-with-index
    // — plus the embedded 28-loop-labels.rho card, which costs nothing here
    // (every example already rides as data). 28 -> 29: 26-bounds-and-unchecked
    // now teaches the proven condition-length and descending-walk shapes and
    // moves the hatch demo to the honest case (an unrelated-length read),
    // which outgrew the 9 bytes of margin the guide change had left.
    // 29 -> 31: the docs bundle now serves five pages — the spec and
    // changelog pages joined guide/examples/std, and their bilingual copy
    // layers (spec-copy.ts, changelog-copy.ts: head, lede and the
    // English-body note, both languages) ride the same bundle. The pages'
    // bodies are static HTML (the spec ported from spec/overview.md, the
    // changelog rendered from CHANGELOG.md by the build), so no example
    // payload grew — the delta is the two copy dictionaries.
    // The api page joined the bundle the same way: its copy layer
    // (api-copy.ts, seven keys both languages) measured 29.69 -> 30.16 KB
    // gzip — the page's reference body is static HTML generated at build
    // time by rho doc, so only the chrome rides the script. The gallery's
    // three collection-syntax examples (30-32: literals, deferred init,
    // constructor sugar) ride as data like every example before them —
    // measured 31.33 KB with all of it in — and the overloads teaching in
    // 02-structs-and-traits (the receipt set) adds ~0.23 more (31.56
    // measured); 31 -> 32 covers the pair. The bodies stay static HTML,
    // the example data is the whole delta.
    // 32 (measured 20.6): the docs pages stopped carrying the examples as
    // data at all — every card's program is embedded in the card's own DOM
    // by the build, and the script reads it back from there. A std-library
    // card's units ride as data-needs assets the build copies beside the
    // pages instead.
    // 20.6 -> 22.7: the guide gained four sections (enums, tuples, multi-
    // file programs with the first data-project card, tests with the std
    // test convention) — the delta is their bilingual copy plus the
    // project-card compile path; the new cards' sources are static HTML,
    // and the test card's std/test.rho rides as a data-needs asset, so the
    // example payload did not grow. The 32 ceiling stands.
    assert.ok(gzipKb("docs.js") < 32, "docs.js grew past its budget");
    // The shared chrome: theme toggle, mobile nav disclosure, and the site
    // search dialog (its index is a separate fetch). It is standalone by
    // design — every page loads it, it imports nothing from the page
    // bundles. Measured 2.3 KB gzip; 4 covers the dialog's remaining work.
    assert.ok(gzipKb("chrome.js") < 4, "chrome.js grew past its budget");
    // The search index: one entry per page and per id'd section (title,
    // root-relative URL with anchor, page label, a prose snippet — code
    // blocks excluded). It is the pages' own text read back at build time,
    // so it scales with the docs, not with anything else. Measured 11.0 KB
    // gzip over 111 entries; 14 covers a few more sections per page.
    const searchIndex = gzipSync(readFileSync(join(DIST, "search-index.json"))).length / 1024;
    assert.ok(searchIndex < 14, `search-index.json grew past its budget (${searchIndex.toFixed(2)})`);
    // The interop page's script: i18n machinery, the demo's compile step and
    // its boundary table rows (validation word-for-word with the generated
    // glue), and the worker round trip. Measured 9.6 KB gzip; 9.6 -> 10.5:
    // the vite section's bilingual copy joined the page's dictionary (the
    // section's code is static HTML and generated files — no script weight).
    // 10.5 -> 11.6: the native-consumption section's bilingual copy (the
    // "same module, run natively" card — five keys, both languages; the
    // section's commands and code are static HTML, no script weight).
    assert.ok(gzipKb("interop.js") < 12, "interop.js grew past its budget");
    // The interop worker: one boundary call per message — instantiate fresh,
    // cross the parameters per their rho_abi kind, read and release the
    // result, decode a trap. Its instantiateRho and trap decode are the same
    // shape run-worker carries. Measured 2.0 KB gzip.
    assert.ok(gzipKb("interop-worker.js") < 2.5, "interop-worker.js grew past its budget");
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

  const expected = (file) => examples.get(file).expect;

  /** The documented result a card badge shows: `→ N` from the `// expect:` header. */
  const badgeExpect = (badge) => badge.replace(/^→ /, "");

  it("guide page: every card compiles and runs in the browser and returns its documented result", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/guide/?selftest=1` });
    try {
      const report = await page.selftest(120000);
      // 25 -> 26: the flow section embeds 28-loop-labels.rho, the runnable
      // label demo its new body3 paragraph teaches (the card costs no bundle
      // weight: every example already rides in docs.js as data).
      // 26 -> 30: four sections joined — enums (an inline card: payloads,
      // match, Option/Result and ?), tuples (22-tuples-and-operators.rho),
      // several-files-one-program (the first data-project card: main.rho +
      // geometry.rho compile as one project, like the CLI compiles a
      // directory), and tests (a *.test.rho card running std/test.rho's
      // Suite through data-needs).
      assert.equal(report.cards.length, 30, "every guide card runs");
      for (const card of report.cards) {
        assert.equal(card.state, "done", `${card.name}: ${card.output}`);
        const want = badgeExpect(card.expect);
        assert.ok(
          card.output.includes(`main() → ${want}`),
          `${card.name}: expected main() → ${want}, got ${card.output}`,
        );
      }
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("examples page: every example runs and matches its // expect: result", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/examples/?selftest=1` });
    try {
      const report = await page.selftest(120000);
      assert.equal(report.cards.length, playgroundExamples.length, "every example is on the page");
      for (const card of report.cards) {
        assert.equal(card.state, "done", `${card.name}: ${card.output}`);
        assert.ok(
          examples.has(card.name),
          `the gallery shows '${card.name}', which is not in examples/`,
        );
        const want = badgeExpect(card.expect);
        assert.equal(want, expected(card.name), `${card.name}: badge disagrees with the example header`);
        assert.ok(
          card.output.includes(`main() → ${want}`),
          `${card.name}: expected main() → ${want}, got ${card.output}`,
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
        "[...document.querySelectorAll('[data-example-title]')].map((node) => node.textContent)",
      );
      assert.ok(zhTitles.includes("斐波那契"), "the Chinese titles replace the English ones");
      await page.click(".lang-btn[data-lang-choice='en']");
      await page.waitFor("document.documentElement.lang === 'en'");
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
      // The reference: one section per unit, TOC links included, and the
      // language switch swaps the unit taglines.
      const units = await page.evaluate(
        "[...document.querySelectorAll('section.std-unit')].map((section) => section.id)",
      );
      assert.equal(units.length, 26, "one section per std unit");
      const toc = await page.evaluate(
        "[...document.querySelectorAll('.std-toc a')].map((a) => a.getAttribute('href'))",
      );
      assert.deepEqual(toc, units.map((id) => `#${id}`));
      await page.click(".lang-btn[data-lang-choice='zh']");
      await page.waitFor("document.documentElement.lang === 'zh-CN'");
      const zhTagline = await page.evaluate(
        "document.querySelector('[data-std-unit=\"json\"]').textContent",
      );
      assert.match(zhTagline, /JSON 解析器/, "the Chinese tagline replaces the generated English one");
      await page.click(".lang-btn[data-lang-choice='en']");
      await page.waitFor("document.documentElement.lang === 'en'");
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("spec page: the overview's cards compile and run, and every outline link lands", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/spec/?selftest=1` });
    try {
      const report = await page.selftest(120000);
      assert.equal(report.cards.length, 2, "the operator-trait and the dyn-dispatch cards");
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
      assert.ok(outline.length >= 17, `the outline lists the sections (got ${outline.length})`);
      for (const href of outline) {
        const id = href.slice(1);
        assert.ok(
          await page.evaluate(`document.getElementById(${JSON.stringify(id)}) !== null`),
          `the outline links '#${id}', which the page does not have`,
        );
      }
      // The language switch translates the chrome; the body keeps its English.
      await page.click(".lang-btn[data-lang-choice='zh']");
      await page.waitFor("document.documentElement.lang === 'zh-CN'");
      assert.match(
        await page.evaluate("document.querySelector('.page-head .lede').textContent"),
        /完整总览/,
      );
      assert.equal(
        await page.evaluate("document.querySelector('#principles h2').textContent"),
        "1 · Design principles",
      );
      await page.click(".lang-btn[data-lang-choice='en']");
      await page.waitFor("document.documentElement.lang === 'en'");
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
      assert.equal(releases.length, 2, "Unreleased plus the published release");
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
      // Kind headers and entries rendered from the markdown source.
      const kinds = await page.evaluate(
        "[...document.querySelectorAll('.release-kind')].map((h) => h.textContent)",
      );
      assert.deepEqual(kinds, [
        "Added",
        "Changed",
        "Added",
        "Changed",
        "Fixed",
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
      // The language switch translates the chrome around the English entries.
      await page.click(".lang-btn[data-lang-choice='zh']");
      await page.waitFor("document.documentElement.lang === 'zh-CN'");
      assert.match(
        await page.evaluate("document.querySelector('.page-head .lede').textContent"),
        /CHANGELOG\.md 渲染/,
      );
      await page.click(".lang-btn[data-lang-choice='en']");
      await page.waitFor("document.documentElement.lang === 'en'");
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("every page carries readable copy in both color schemes", { skip }, async () => {
    // The computed contrast of the body-copy elements against their effective
    // background, in light and dark: a theme change may not strand text.
    const PROBES = {
      "/": [".hero .lede", ".feature p", ".get-started p"],
      "/guide/": [".page-head .lede", ".guide-stop p"],
      "/spec/": [".page-head .lede", ".spec-body p", ".spec-status", ".spec-outline a"],
      "/changelog/": [".page-head .lede", ".release li", ".release-intro"],
      "/examples/": [".page-head .lede", ".examples-group p"],
      "/std/": [".page-head .lede", ".std-unit .std-desc"],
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
    const page = await browser.open({ url: `${server.origin}/guide/`, colorScheme: "dark" });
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
      const second = await browser.open({ url: `${server.origin}/spec/`, colorScheme: "dark" });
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
      const reloaded = await browser.open({ url: `${server.origin}/guide/`, colorScheme: "light" });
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

  it("at phone width the nav folds into a drawer the menu button opens", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/guide/`, width: 390, height: 844 });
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
      // Open it: every link the wide nav carries — the optional ones
      // included — becomes a visible row, in the same order.
      await page.click("#nav-toggle");
      await page.waitFor("document.querySelector('#nav-toggle').getAttribute('aria-expanded') === 'true'");
      const links = await page.evaluate(
        "[...document.querySelectorAll('#site-nav a')].map((a) => [a.textContent.trim(), a.getBoundingClientRect().height > 0])",
      );
      assert.equal(links.length, 9, "the drawer carries the full nav");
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
    const page = await browser.open({ url: `${server.origin}/guide/` });
    try {
      await page.waitFor("document.readyState === 'complete'");
      // Cmd+K opens the dialog and puts the caret in the field.
      await page.evaluate(
        "(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor("document.querySelector('.search-dialog')?.open === true");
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
      assert.equal(top[2], "guide/#tuples");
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
      await page.waitFor("location.pathname.endsWith('/guide/') && location.hash === '#tuples'");
      assert.equal(await page.evaluate("document.querySelector('.search-dialog')?.open ?? false"), false, "the dialog closed behind the navigation");

      // From the same dialog, a query answered by another page lands there:
      // the std test convention lives on the guide's Tests card and the api
      // page's test unit, so search for a std-only name and take the api hit.
      await page.evaluate(
        "(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor("document.querySelector('.search-dialog')?.open === true");
      await page.type(".search-input", "pqueue");
      await page.waitFor(
        "[...document.querySelectorAll('.search-result')].some((row) => row.dataset.url === 'api/#u-pqueue')",
      );
      await page.evaluate(
        "(() => { const row = [...document.querySelectorAll('.search-result')].find((node) => node.dataset.url === 'api/#u-pqueue'); row.click(); return true; })()",
      );
      await page.waitFor("location.pathname.endsWith('/api/') && location.hash === '#u-pqueue'");
      // Escape closes the dialog without navigating.
      await page.evaluate(
        "(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor("document.querySelector('.search-dialog')?.open === true");
      await page.evaluate(
        "(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()",
      );
      await page.waitFor("document.querySelector('.search-dialog')?.open === false");
      // The topbar's search button opens the same dialog.
      await page.click("#search-open");
      await page.waitFor("document.querySelector('.search-dialog')?.open === true");
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("interop page: the demo compiles, rows come from rho_abi, calls answer in JavaScript terms", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/interop/` });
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

      // The language switch relabels the demo chrome.
      await page.click(".lang-btn[data-lang-choice='zh']");
      await page.waitFor("document.documentElement.lang === 'zh-CN'");
      assert.match(await page.evaluate("document.querySelector('#demo-run').textContent"), /编译/);
      await page.click(".lang-btn[data-lang-choice='en']");
      await page.waitFor("document.documentElement.lang === 'en'");
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("interop page: an edited module recompiles, and a trapping export carries its location", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/interop/` });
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

  it("landing page: every code card and benchmark runs and returns the documented value", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/?selftest=1` });
    try {
      const report = await page.selftest();
      assert.equal(report.cards.length, 6, "the hero card, four tour stops, and the interop teaser");
      for (const card of report.cards) {
        assert.equal(card.state, "done", `${card.file}: ${card.output}`);
        // Example cards document their result in the example header; the
        // teaser module's main returns 0.
        const want = examples.has(card.file) ? expected(card.file) : "0";
        assert.ok(card.output.startsWith(`main() → ${want}`), `${card.file}: ${card.output}`);
      }
      assert.equal(report.benchmarks.length, 3);
      for (const row of report.benchmarks) {
        assert.equal(row.value, expected(row.file), `${row.file} returned '${row.value}'`);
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

  it("playground: examples run; type errors, traps and endless loops are reported", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/?selftest=1` });
    try {
      const report = await page.selftest();
      assert.equal(report.examples.length, playgroundExamples.length, "every playground example is run");
      for (const run of report.examples) {
        // An example with a `// expect-print:` header prints before it
        // returns. The output panel carries stdout AND stderr in print order,
        // so the stdout-only expectation must be an inclusion check; the
        // stderr-writing example gets its own exact assertions below.
        const printed = examples.get(run.file).expectPrint;
        const wanted = printed
          ? `${printed.join("\n")}\nmain() → ${expected(run.file)}`
          : `main() → ${expected(run.file)}`;
        const stderrExample = run.file === "24-stderr.rho";
        if (stderrExample) {
          assert.match(
            run.output,
            /^pass 1 ok\npass 2 ok\npass 3 ok\ntotal 6\nmain\(\) → 3\n/,
            `${run.file}: ${run.output}`,
          );
        } else {
          assert.ok(run.output.startsWith(wanted), `${run.file}: ${run.output}`);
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
      assert.equal(report.highlighted, true, "the lexer's keyword coloring must be present in the editor");
      assert.equal(report.shared, true, "the share link must carry the program in the editor");
      assert.match(report.status, /compiler ready/);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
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

  it("playground: the program input (stdin) textarea reaches read_line()", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      await page.evaluate(
        "window.rhoPlayground.editor.setText('fn main() -> i32 {\\n  let line = read_line();\\n  print(line);\\n  print(\"\\\\n\");\\n  str_len(line)\\n}\\n')",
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
        "fn main() -> i32 {",
        "  0",
        "}",
        "",
      ].join("\n");
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      await page.click("#run");
      // One row per pub fn, with the exact signature the rho_abi section records.
      await page.waitFor("document.querySelectorAll('#exports .export-row').length === 2");
      const signatures = await page.evaluate(
        "[...document.querySelectorAll('#exports .export-sig')].map((node) => node.textContent)",
      );
      assert.deepEqual(signatures, ["add(i32, i32) -> i32", "divide(i32, i32) -> i32"]);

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
      await page.waitFor("!document.querySelector('#rename').disabled");
      const vecSource = "pub fn triple(n: i32) -> i32 {\n  n * 3\n}\n";
      const mainSource = 'import "vec.rho";\n\nfn main() -> i32 {\n  vec::triple(14)\n}\n';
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
      // The error renders in the editor itself, as a squiggle over the source.
      await page.waitFor("document.querySelectorAll('.cm-lintRange-error').length === 1");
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
      // Enter through the editor's own key handling.
      const enter = () =>
        page.evaluate(
          "(() => { const el = document.querySelector('.cm-content'); el.focus(); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })); return true; })()",
        );
      const type = (typed) =>
        page.evaluate(`window.rhoPlayground.editor.type(${JSON.stringify(typed)})`);

      // Enter between a just-opened pair leaves the closing bracket a line of its own.
      await page.evaluate(
        "window.rhoPlayground.editor.setText('fn main() -> i32 {}'); window.rhoPlayground.editor.setCaret(18); window.rhoPlayground.editor.focus(); true",
      );
      await enter();
      assert.equal(await text(), "fn main() -> i32 {\n  \n}");
      await type("if ready {");
      await enter();
      await type("run();");
      await enter();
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
      // exactly where a visitor reaches for it.
      const program = [
        "fn main() -> i32 {",
        "  let m: Map[string, i32] = ;",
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
      // The turbofish: the one mechanical fix the checker's hint carries.
      const program = [
        "fn id[T](x: T) -> T {",
        "  x",
        "}",
        "",
        "fn main() -> i32 {",
        "  id[i32](5)",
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
      assert.match(await page.evaluate("window.rhoPlayground.editor.getText()"), /id\(5\)/);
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
        /import "vec\.rho";\n[\s\S]*vec::triple\(3\)/,
        "the import line and the use spelled through its module",
      );
      await page.click("#run");
      await page.waitFor("document.querySelector('#output .value').textContent.trim() === 'main() → 9'");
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

    // Phone width: the outline stacks under the editor and scrolls within its
    // capped height, and nothing sticks out sideways.
    const phone = await browser.open({ url: `${server.origin}/playground/`, width: 390, height: 844 });
    try {
      await phone.waitFor("document.querySelector('#output .value') !== null");
      await phone.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      await phone.waitFor("document.querySelectorAll('#outline .outline-item').length === 8");
      assert.equal(
        await phone.evaluate(
          "(() => { const node = document.querySelector('#outline'); const style = getComputedStyle(node); return node.offsetHeight > 0 && node.offsetHeight <= 200 && style.overflowY === 'auto'; })()",
        ),
        true,
        "the outline must be visible and scroll inside its capped height",
      );
      assert.equal(
        await phone.evaluate(
          "(() => { const editor = document.querySelector('#editor').getBoundingClientRect(); const outline = document.querySelector('#outline').getBoundingClientRect(); return outline.top >= editor.bottom - 1; })()",
        ),
        true,
        "the outline must stack below the editor at phone width",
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

  it("playground: the Format button and Alt+Shift+F reformat the editor and keep it working", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      // The format and rename buttons come alive with the compiler.
      await page.waitFor("!document.querySelector('#format').disabled");
      await page.waitFor("!document.querySelector('#rename').disabled");

      const messy = "fn main() -> i32 {\n  let total=1;\n    total+0\n}\n";
      const formatted = "fn main() -> i32 {\n  let total = 1;\n  total + 0\n}\n";
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(messy)})`);
      // The caret sits in the middle of the messy text; formatting keeps it,
      // approximately, by clamping into the new text.
      await page.evaluate("window.rhoPlayground.editor.setCaret(20)");
      await page.click("#format");
      await page.waitFor(
        `window.rhoPlayground.editor.getText() === ${JSON.stringify(formatted)}`,
      );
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

      // Alt+Shift+F does the same without the button.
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
      await page.click("#format");
      await page.waitFor(
        "document.querySelector('#status').textContent.includes('Left unchanged')",
      );
      assert.equal(
        await page.evaluate("window.rhoPlayground.editor.getText()"),
        unplaceable,
      );
      // An already-formatted program says so instead of churns.
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(formatted)})`);
      await page.click("#format");
      await page.waitFor(
        "document.querySelector('#status').textContent.includes('Already formatted')",
      );
      assert.equal(
        await page.evaluate("window.rhoPlayground.editor.getText()"),
        formatted,
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: F2 opens the rename box, validates the name inline, and applies to every occurrence", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      await page.waitFor("!document.querySelector('#rename').disabled");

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

      // The Rename button opens the same box from the caret.
      await page.click("#rename");
      await page.waitFor("document.querySelector('.rename')?.hidden === false");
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
      await page.waitFor("!document.querySelector('#rename').disabled");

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
    const page = await browser.open({ url: `${server.origin}/` });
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
      // language, from the inline head script that runs before anything paints.
      await page.click(".lang-btn[data-lang-choice='zh']");
      await page.waitFor("document.documentElement.lang === 'zh-CN'");
      const playground = await browser.open({ url: `${server.origin}/playground/` });
      try {
        await playground.waitFor("document.documentElement.lang === 'zh-CN'");
        await playground.waitFor("document.querySelector('.pg-hint').textContent.includes('重命名')");
        // The switch works both ways there too.
        await playground.click(".lang-btn[data-lang-choice='en']");
        await playground.waitFor("document.documentElement.lang === 'en'");
        assert.match(
          await playground.evaluate("document.querySelector('.pg-hint').textContent"),
          /renames the symbol at the caret/,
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
    for (const path of ["/", "/playground/", "/guide/", "/spec/", "/interop/", "/examples/", "/std/", "/changelog/"]) {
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
});
