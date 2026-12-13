import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { generateGlue } from "../packages/cli/dist/glue.js";
import { listExamples } from "./examples.mjs";
import { SHARED_COPY } from "../packages/site/src/assets/i18n.ts";
import { LANDING_COPY } from "../packages/site/src/assets/landing-copy.ts";
import { PG_COPY } from "../packages/site/src/assets/pg-copy.ts";
import { INTEROP_COPY } from "../packages/site/src/assets/interop-copy.ts";
import { GUIDE_COPY } from "../packages/site/src/assets/guide-copy.ts";
import { EXAMPLES_COPY } from "../packages/site/src/assets/examples-copy.ts";
import { STD_COPY } from "../packages/site/src/assets/std-copy.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const DIST = join(ROOT, "packages", "site", "dist");
const EXAMPLES = join(ROOT, "examples");
const STD = join(ROOT, "std");

const examples = new Map(
  [...listExamples(EXAMPLES), ...listExamples(join(EXAMPLES, "bench"))].map((example) => [
    example.file,
    example,
  ]),
);

/** The text of a highlighted code block, with its tags and entities removed. */
function plainCode(html) {
  return html
    .replace(/<\/?span[^>]*>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

/** Decode the five entities the pages' static text may use. */
function decodeEntities(text) {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

/** Every code card of a built page, with its attribute head and code text. */
function cardsOf(page) {
  return [...page.matchAll(/<figure class="code-card[^"]*"([^>]*)>([\s\S]*?)<\/figure>/g)].map(
    ([, head, body]) => {
      const code = /<pre class="code"><code>([\s\S]*?)<\/code><\/pre>/.exec(body)?.[1] ?? "";
      return { head, body, code: plainCode(code) };
    },
  );
}

/** Compile one page snippet, run its main, and answer value + leak count. */
async function runSnippet(source, needs) {
  let compiled;
  if (needs.length > 0) {
    const files = new Map([["main.rho", source]]);
    for (const unit of needs) files.set(unit, readFileSync(join(STD, unit), "utf8"));
    const main = source;
    const checked = compile(main, {
      path: "main.rho",
      resolve: (path) => files.get(path) ?? null,
    });
    compiled = checked;
  } else {
    compiled = compile(source);
  }
  assert.equal(
    compiled.ok,
    true,
    `the website shows a snippet that does not compile:\n${compiled.diagnostics
      .map((d) => `${d.severity}: ${d.message}`)
      .join("\n")}\n---\n${source}`,
  );
  const instance = await instantiateRho(compiled.wasm.slice());
  const value = instance.exports.main ? String(instance.exports.main()) : undefined;
  const live = instance.exports.__rho_live_objects
    ? instance.exports.__rho_live_objects()
    : undefined;
  return { value, live };
}

/** The pages and the copy layers each one's bundle registers. */
const PAGES = [
  { path: "index.html", layers: [SHARED_COPY, LANDING_COPY] },
  { path: "playground/index.html", layers: [SHARED_COPY, PG_COPY] },
  { path: "guide/index.html", layers: [SHARED_COPY, GUIDE_COPY] },
  { path: "interop/index.html", layers: [SHARED_COPY, INTEROP_COPY] },
  { path: "examples/index.html", layers: [SHARED_COPY, EXAMPLES_COPY] },
  { path: "std/index.html", layers: [SHARED_COPY, STD_COPY] },
];

describe("site docs: the pages only show code that is real", () => {
  const pages = new Map(
    PAGES.map(({ path }) => [path, readFileSync(join(DIST, path), "utf8")]),
  );

  it("every page exists in the built site", () => {
    for (const { path } of PAGES) {
      assert.ok(existsSync(join(DIST, path)), `${path} was not built`);
    }
  });

  it("example cards show real example files verbatim, with their documented result", () => {
    let checked = 0;
    for (const [path, page] of pages) {
      for (const card of cardsOf(page)) {
        const file = /data-example="([^"]+)"/.exec(card.head)?.[1];
        if (file === undefined) continue;
        const example = examples.get(file);
        assert.ok(example !== undefined, `${path} shows '${file}', which is not in examples/`);
        assert.equal(card.code, example.program, `${path}: '${file}' is not shown verbatim`);
        if (/data-badge/.test(card.body)) {
          const badge = /<span class="card-expect">→ (.+?)<\/span>/.exec(card.body)?.[1];
          assert.equal(badge, example.expect, `${path}: '${file}' badge disagrees with its // expect:`);
        }
        checked += 1;
      }
    }
    assert.ok(checked >= 40, `expected the gallery, guide and landing cards, found ${checked}`);
  });

  for (const [path, page] of pages) {
    for (const [index, card] of cardsOf(page).entries()) {
      if (!/data-inline/.test(card.head)) continue;
      const name = /data-name="([^"]+)"/.exec(card.head)?.[1] ?? `inline card ${index}`;
      const needs = (/data-needs="([^"]+)"/.exec(card.head)?.[1] ?? "").split(/\s+/).filter(Boolean);
      const expect = /data-expect="([^"]+)"/.exec(card.head)?.[1];
      it(`${path}: inline snippet '${name}' compiles, runs cleanly and returns its documented result`, async () => {
        assert.equal(card.code.includes("<span"), false, `${name}: the snippet was never highlighted`);
        const { value, live } = await runSnippet(card.code, needs);
        assert.equal(live, 0, `${name} left heap objects alive`);
        if (expect !== undefined) {
          assert.equal(value, expect, `${name} returns '${value}', the page documents '${expect}'`);
        }
      });
    }
  }

  it("every badge card carries a documented result", () => {
    for (const [path, page] of pages) {
      for (const card of cardsOf(page)) {
        if (!/data-badge/.test(card.head)) continue;
        assert.match(
          card.body,
          /<span class="card-expect">→ .+?<\/span>/,
          `${path}: a badge card documents no result`,
        );
      }
    }
  });

  it("the interop page's generated files are what rho build --web writes for the demo module", async () => {
    const page = pages.get("interop/index.html");
    const textarea = /<textarea id="demo-source"[^>]*>([\s\S]*?)<\/textarea>/.exec(page);
    assert.ok(textarea, "the demo module textarea");
    const source = decodeEntities(textarea[1]).replace(/^\n/, "");
    const compiled = compile(source);
    assert.equal(compiled.ok, true, "the demo module compiles");
    const generated = generateGlue(compiled.wasm, WebAssembly.Module.imports(new WebAssembly.Module(compiled.wasm.slice())), { moduleName: "library" });
    assert.ok(generated !== undefined, "the demo module carries a rho_abi section");

    // The declarations card, verbatim.
    const dtsCard = cardsOf(page).find((card) => card.body.includes("library.d.ts"));
    assert.ok(dtsCard, "the declarations card");
    assert.equal(dtsCard.code, generated.dts, "the shown .d.ts is not the generated file");

    // The glue excerpt: byte-exact excerpt of the real glue, method for method.
    const jsCard = cardsOf(page).find((card) => card.body.includes("library.js — excerpt"));
    assert.ok(jsCard, "the glue excerpt card");
    const shown = jsCard.code;
    for (const method of shown.split("\n\n")) {
      const name = /^  const ([a-zA-Z0-9_]+) = \(/.exec(method)?.[1];
      assert.ok(name, `excerpt member does not open with a generated method: ${method.slice(0, 60)}`);
      assert.ok(
        generated.js.includes(`${method}\n`),
        `the shown method '${name}' is not an excerpt of the generated glue`,
      );
    }

    // The CLI session lines: real byte count, real export count, the CLI's words.
    const out = /<span class="out">([\s\S]*?)<\/span>/.exec(page)?.[1] ?? "";
    const lines = decodeEntities(out).split("\n");
    assert.deepEqual(
      lines,
      [
        `wrote library.wasm (${compiled.wasm.length} bytes)`,
        `wrote library.js (glue, ${generated.exports} export${generated.exports === 1 ? "" : "s"})`,
        "wrote library.d.ts (glue declarations)",
      ],
      "the shown build session is not what the CLI prints for this module",
    );
  });

  it("the interop page's usage example works against the real generated glue", async () => {
    const page = pages.get("interop/index.html");
    const textarea = /<textarea id="demo-source"[^>]*>([\s\S]*?)<\/textarea>/.exec(page);
    const source = decodeEntities(textarea[1]).replace(/^\n/, "");
    const compiled = compile(source);
    assert.equal(compiled.ok, true, "the demo module compiles");
    const generated = generateGlue(compiled.wasm, WebAssembly.Module.imports(new WebAssembly.Module(compiled.wasm.slice())), { moduleName: "library" });

    const dir = mkdtempSync(join(tmpdir(), "rho-site-glue-"));
    try {
      const wasmPath = join(dir, "library.wasm");
      writeFileSync(wasmPath, compiled.wasm);
      writeFileSync(join(dir, "library.js"), generated.js);
      const glue = await import(pathToFileURL(join(dir, "library.js")).href);
      const lib = await glue.load(readFileSync(wasmPath));
      assert.equal(lib.add(6, 7), 13);
      assert.equal(lib.fib(30n), 832040n);
      assert.equal(lib.shout("rho"), "Hello, rho!");
      assert.equal(lib.checksum(new Uint8Array([1, 2, 3])), 6);
      assert.throws(
        () => lib.add(2 ** 31, 0),
        (error) =>
          error instanceof TypeError &&
          error.message ===
            "add: parameter 'arg0' must be an i32 (integer in [-2147483648, 2147483647])",
        "the usage card's refused call must raise exactly that TypeError",
      );
      assert.equal(lib.liveObjects(), 0, "clean calls leave nothing behind");
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }

    // And the usage card shows those very calls, with those very answers.
    const usage = cardsOf(page).find((card) => card.body.includes("app.mjs"));
    assert.ok(usage, "the usage card");
    for (const line of [
      'import { readFile } from "node:fs/promises";',
      "lib.add(6, 7);                        // 13",
      "lib.fib(30n);                         // 832040n — a bigint, exact",
      'lib.shout("rho");                     // "Hello, rho!"',
      "lib.checksum(new Uint8Array([1, 2, 3])); // 6",
    ]) {
      assert.ok(usage.code.includes(line), `the usage card no longer shows: ${line}`);
    }
  });

  it("the landing teaser's declarations are what the build generates for the module beside it", () => {
    const page = pages.get("index.html");
    const card = cardsOf(page).find((c) => c.head.includes('data-name="library.rho"'));
    assert.ok(card, "the teaser module card");
    const compiled = compile(card.code);
    assert.equal(compiled.ok, true, "the teaser module compiles");
    const generated = generateGlue(compiled.wasm, WebAssembly.Module.imports(new WebAssembly.Module(compiled.wasm.slice())), { moduleName: "library" });
    const dtsCard = cardsOf(page).find((c) => c.body.includes("library.d.ts — generated"));
    assert.ok(dtsCard, "the teaser declarations card");
    assert.equal(dtsCard.code, generated.dts, "the shown .d.ts is not generated");
  });

  it("the landing lab table matches the committed lab baseline, date and method included", () => {
    const page = pages.get("index.html");
    const baseline = JSON.parse(readFileSync(join(ROOT, "lab", "results", "baseline.json"), "utf8"));
    const kernels = baseline.kernels;
    assert.ok(kernels && Object.keys(kernels).length >= 4, "the baseline records the kernels");

    // The page rounds each time to one decimal, half away from zero — the
    // same convention the lab's own README prints. Fixed here so a re-measure
    // makes this test (not a human) catch a stale table.
    const ms = (value) => (Math.round(Number(value.toFixed(2)) * 10) / 10).toFixed(1);

    const block = /<div class="lab-block" id="lab">([\s\S]*?)<\/div>\s*<\/div>\s*<\/section>/.exec(page);
    assert.ok(block, "the landing page has the lab block");
    // The block's own markup, whitespace-normalized, so the row law below is
    // about structure, not about the source's indentation.
    const blockHtml = block[1].replace(/\s+/g, " ");
    const rows = [...blockHtml.matchAll(/<tr data-lab="([a-z0-9]+)"> <th scope="row">([^<]*)<\/th> <td class="num">([^<]*)<\/td> <td class="num">([^<]*)<\/td> <td class="num">([^<]*)<\/td> <td class="num">([^<]*)<\/td> <\/tr>/g)];
    assert.deepEqual(
      rows.map((row) => row[1]),
      Object.keys(kernels),
      "the table lists exactly the kernels the baseline records, in order",
    );
    for (const [, name, label, rho, rust, js, ratio] of rows) {
      const kernel = kernels[name];
      assert.ok(kernel, `the baseline has no kernel '${name}'`);
      assert.equal(decodeEntities(rho).trim(), ms(kernel.rho_ms), `${name}: the rho ms column is stale`);
      assert.equal(decodeEntities(rust).trim(), ms(kernel.rust_ms), `${name}: the Rust ms column is stale`);
      assert.equal(decodeEntities(js).trim(), ms(kernel.js_ms), `${name}: the JavaScript ms column is stale`);
      assert.equal(decodeEntities(ratio).trim(), String(kernel.ratio_rust), `${name}: the rho ÷ Rust column is stale`);
      // The row's label names the kernel and carries a parameter sketch that
      // draws its head figure from the baseline's own params text.
      assert.ok(label.startsWith(`${name} ·`), `${name}: the row label does not name the kernel`);
      const head = kernel.params.match(/\d+/)?.[0];
      assert.ok(head !== undefined && label.includes(head), `${name}: the label's parameters ignore the baseline ('${kernel.params}')`);
    }

    // The date and one method line travel with the numbers, and the lab
    // itself is one click away. The note's <code> wrapper around
    // performance.now is markup, not part of the quoted words.
    const note = /<p class="lab-note muted"[^>]*>([\s\S]*?)<\/p>/.exec(block[1])?.[1] ?? "";
    const noteText = decodeEntities(plainCode(note))
      .replace(/<\/?code>/g, "")
      .replace(/\s+/g, " ");
    assert.ok(noteText.includes(baseline.date), `the note must quote the measurement date (${baseline.date})`);
    assert.match(
      noteText,
      /3 warm-up runs, then best of 5 wall-clock \(performance\.now\) per implementation/,
      "the note must quote the baseline's timing method",
    );
    assert.match(
      note,
      /href="https:\/\/github\.com\/play-rho\/rho\/tree\/master\/lab"/,
      "the note must link to the repository's lab/ directory",
    );
  });

  it("the std reference is generated from the units themselves, and the copy matches", () => {
    const page = pages.get("std/index.html");
    const units = readdirSync(STD).filter((name) => name.endsWith(".rho")).map((n) => n.slice(0, -4));
    const sections = [...page.matchAll(/<section class="std-unit" id="u-([a-z0-9]+)">([\s\S]*?)<\/section>/g)];
    assert.equal(sections.length, units.length, "one section per unit");
    for (const [, unit, rawBody] of sections) {
      const body = plainCode(rawBody);
      const shown = [...body.matchAll(/<code>pub fn (.+?)<\/code>/g)].map((m) => m[1]);
      const source = readFileSync(join(STD, `${unit}.rho`), "utf8");
      for (const signature of shown) {
        assert.ok(
          source.includes(`pub fn ${signature} {`),
          `std page shows 'pub fn ${signature}' which std/${unit}.rho does not declare`,
        );
      }
      const declared = [...source.matchAll(/^pub fn (.+?) \{$/gm)].map((m) => m[1]);
      assert.deepEqual(shown, declared, `std/${unit}: the page's function list is not the unit's`);
      // The English tagline in the copy layer is the one generated from the
      // source (docs.js swaps it in), so pin the two together.
      const tagline =
        /<p class="std-desc" data-std-unit="[a-z0-9]+">([\s\S]*?)<\/p>/.exec(body)?.[1] ?? "";
      assert.ok(tagline.length > 0, `std/${unit}: no tagline`);
      assert.equal(
        tagline,
        STD_COPY.en[`std.unit.${unit}`],
        `std/${unit}: the copy layer's English tagline drifted from the generated one`,
      );
    }
    // The TOC links to exactly the sections.
    const toc = [...page.matchAll(/<div class="std-toc" id="std-toc">([\s\S]*?)<\/div>/g)][0]?.[1] ?? "";
    const tocUnits = [...toc.matchAll(/href="#u-([a-z0-9]+)"/g)].map((m) => m[1]);
    assert.deepEqual(tocUnits, [...sections].map(([, unit]) => unit), "the TOC and the sections disagree");

    // The units the runnable cards import were copied beside the assets.
    const needs = new Set(
      [...pages.values()].flatMap((p) =>
        [...p.matchAll(/data-needs="([^"]+)"/g)].flatMap(([, list]) => list.split(/\s+/)),
      ),
    );
    for (const unit of needs) {
      assert.ok(existsSync(join(DIST, "assets", "std", unit)), `dist is missing the std unit '${unit}'`);
    }
  });

  it("every page's data-i18n keys resolve in its own copy layers, in both languages", () => {
    // Same key registered twice would silently shadow; the dictionaries are
    // hand-maintained, so collisions are refused here.
    const seen = new Map();
    for (const layer of [SHARED_COPY, LANDING_COPY, PG_COPY, INTEROP_COPY, GUIDE_COPY, EXAMPLES_COPY, STD_COPY]) {
      for (const lang of ["en", "zh"]) {
        for (const key of Object.keys(layer[lang])) {
          const owner = seen.get(`${lang}:${key}`);
          assert.ok(owner === undefined, `key '${key}' (${lang}) is declared by two layers: ${owner}`);
          seen.set(`${lang}:${key}`, layer.constructor?.name ?? "layer");
        }
      }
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
    for (const { path, layers } of PAGES) {
      const html = pages.get(path);
      const merged = (lang) => Object.assign({}, ...layers.map((layer) => layer[lang]));
      for (const [, attribute] of html.matchAll(/data-i18n(?:-html|-attr)?="([^"]+)"/g)) {
        const keys = attribute.includes(":")
          ? attribute.split(";").map((pair) => pair.slice(pair.indexOf(":") + 1))
          : [attribute];
        for (const key of keys) {
          assert.ok(key in merged("en"), `${path}: key '${key}' is missing from the page's copy`);
          assert.ok(key in merged("zh"), `${path}: key '${key}' is missing in Chinese`);
        }
      }
    }
  });
});
