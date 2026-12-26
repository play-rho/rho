import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { listExamples } from "../../../tools/examples.mjs";
import { SHARED_COPY } from "../src/assets/i18n.ts";
import { LABELS } from "../app/chrome/labels.ts";
import { LANDING_COPY } from "../src/assets/landing-copy.ts";
import { PG_COPY } from "../src/assets/pg-copy.ts";
import { BENCH_COPY } from "../src/assets/bench-copy.ts";
import { INTEROP_COPY } from "../src/assets/interop-copy.ts";
import { GUIDE_COPY } from "../src/assets/guide-copy.ts";
import { GUIDE_SECTIONS } from "../src/assets/guide-blocks.ts";
import { renderGuideSections } from "../src/assets/guide-render.ts";
import { MIGRATION_COPY } from "../src/assets/migration-copy.ts";
import { COOKBOOK_COPY } from "../src/assets/cookbook-copy.ts";
import { FAQ_COPY } from "../src/assets/faq-copy.ts";
import { PERF_COPY } from "../src/assets/perf-copy.ts";
import { CHEATSHEET_COPY } from "../src/assets/cheatsheet-copy.ts";
import { EXAMPLES_COPY } from "../src/assets/examples-copy.ts";
import { STD_COPY } from "../src/assets/std-copy.ts";
import { STD_UNIT_COPY } from "../src/assets/std-unit-copy.ts";
import { LIBS_COPY } from "../src/assets/libs-copy.ts";
import { SPEC_COPY } from "../src/assets/spec-copy.ts";
import { STYLE_COPY } from "../src/assets/style-copy.ts";
import { ABI_COPY } from "../src/assets/abi-copy.ts";
import { CHANGELOG_COPY } from "../src/assets/changelog-copy.ts";
import { API_COPY } from "../src/assets/api-copy.ts";
import { DOCS_COPY } from "../src/assets/docs-copy.ts";
import { START_COPY } from "../src/assets/start-copy.ts";
import { ERRORS_COPY } from "../src/assets/errors-copy.ts";
import { MODULES_COPY } from "../src/assets/modules-copy.ts";
import { PUBLISHING_COPY } from "../src/assets/publishing-copy.ts";
import { CLI_COPY } from "../src/assets/cli-copy.ts";
import { GLOSSARY_COPY } from "../src/assets/glossary-copy.ts";
import { EXAMPLE_TITLES } from "../src/assets/example-titles-data.ts";

/**
 * The site's bilingual promises, held from the sources without a browser
 * or a build:
 *
 * - every copy layer carries exactly the same key set in English and
 *   Chinese, no empty values, and the Chinese text never invents a
 *   `{placeholder}` the English text does not name — a visitor switching
 *   languages must never see a raw key, an empty string, or a fill the
 *   dictionary cannot answer;
 * - the guide page's rendered body is structurally identical in both
 *   languages — the same sections (the anchors the TOC, the pager and the
 *   search index land on), the same quizzes with the same choices, the
 *   same runnable cards, the same lesson form — and every `data-i18n` key
 *   it names resolves in the union the page registers (the shared chrome
 *   layer plus the guide's own), in both languages;
 * - the example titles' bilingual rows cover every showcased example,
 *   with the English row equal to the file's own `// title:` header and a
 *   nonempty Chinese row.
 *
 * Translation quality is nobody's test; the structure and the key
 * coverage are. The generated layers' parity rides the same laws over the
 * build's output and lives in built-output.test.mjs beside the pages it
 * generates.
 */

const LAYERS = [
  ["SHARED_COPY", SHARED_COPY],
  ["LABELS", LABELS],
  ["LANDING_COPY", LANDING_COPY],
  ["PG_COPY", PG_COPY],
  ["BENCH_COPY", BENCH_COPY],
  ["INTEROP_COPY", INTEROP_COPY],
  ["GUIDE_COPY", GUIDE_COPY],
  ["MIGRATION_COPY", MIGRATION_COPY],
  ["COOKBOOK_COPY", COOKBOOK_COPY],
  ["FAQ_COPY", FAQ_COPY],
  ["PERF_COPY", PERF_COPY],
  ["CHEATSHEET_COPY", CHEATSHEET_COPY],
  ["EXAMPLES_COPY", EXAMPLES_COPY],
  ["STD_COPY", STD_COPY],
  ["STD_UNIT_COPY", STD_UNIT_COPY],
  ["LIBS_COPY", LIBS_COPY],
  ["SPEC_COPY", SPEC_COPY],
  ["STYLE_COPY", STYLE_COPY],
  ["ABI_COPY", ABI_COPY],
  ["CHANGELOG_COPY", CHANGELOG_COPY],
  ["API_COPY", API_COPY],
  ["DOCS_COPY", DOCS_COPY],
  // The documentation IA's hand layers — the rewritten destinations the
  // docs hub links — parity like every other layer.
  ["START_COPY", START_COPY],
  ["ERRORS_COPY", ERRORS_COPY],
  ["MODULES_COPY", MODULES_COPY],
  ["PUBLISHING_COPY", PUBLISHING_COPY],
  ["CLI_COPY", CLI_COPY],
  ["GLOSSARY_COPY", GLOSSARY_COPY],
];

/** The `{name}` placeholders one text fills. */
const placeholdersOf = (text) => [...text.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map((m) => m[1]);

/** Every `data-i18n` key one rendered page names, in all three attribute shapes. */
function i18nKeysOf(html) {
  const keys = [];
  for (const [, key] of html.matchAll(/\bdata-i18n(?:-html)?="([^"]+)"/g)) keys.push(key);
  for (const [, binding] of html.matchAll(/\bdata-i18n-attr="([^"]+)"/g)) {
    const key = binding.slice(binding.indexOf(":") + 1);
    if (key !== "") keys.push(key);
  }
  return keys;
}

describe("the copy layers' bilingual parity", () => {
  it("every layer carries exactly the same keys in English and Chinese, none empty", () => {
    for (const [name, copy] of LAYERS) {
      const en = Object.keys(copy.en);
      const zh = Object.keys(copy.zh);
      const onlyEn = en.filter((key) => !(key in copy.zh));
      const onlyZh = zh.filter((key) => !(key in copy.en));
      assert.deepEqual(
        onlyEn,
        [],
        `${name}: keys only the English dictionary carries (a zh visitor sees the raw key): ${onlyEn.join(", ")}`,
      );
      assert.deepEqual(
        onlyZh,
        [],
        `${name}: keys only the Chinese dictionary carries: ${onlyZh.join(", ")}`,
      );
      for (const key of en) {
        assert.ok(copy.en[key]?.trim()?.length > 0, `${name}: '${key}' has an empty English value`);
        assert.ok(copy.zh[key]?.trim()?.length > 0, `${name}: '${key}' has an empty Chinese value`);
      }
    }
  });

  it("the Chinese text never invents a placeholder the English text does not name", () => {
    // The English side is the fill contract: tf is called with the names
    // the English text uses, and `applyLang` rewrites the element with the
    // Chinese text for the same call. A placeholder only zh carries would
    // stay literal for every zh visitor; the reverse (zh dropping one) is
    // a wording decision, not a structure law.
    for (const [name, copy] of LAYERS) {
      for (const key of Object.keys(copy.en)) {
        const enNames = new Set(placeholdersOf(copy.en[key]));
        const invented = placeholdersOf(copy.zh[key] ?? "").filter((p) => !enNames.has(p));
        assert.deepEqual(
          invented,
          [],
          `${name}: '${key}' carries placeholder(s) {${invented.join("}, {")}} the English text never names`,
        );
      }
    }
  });
});

describe("the guide page's bilingual structure", () => {
  const en = renderGuideSections(GUIDE_SECTIONS, GUIDE_COPY.en);
  const zh = renderGuideSections(GUIDE_SECTIONS, GUIDE_COPY.zh);

  const sectionIds = (html) => [...html.matchAll(/<section\b[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);
  const quizIds = (html) => [...html.matchAll(/\bdata-quiz="([^"]+)"/g)].map((m) => m[1]);
  const choices = (html) => [...html.matchAll(/\bdata-choice="(\d+)"/g)].map((m) => m[1]);
  const cardMarkers = (html) => [...html.matchAll(/<pre class="code"(?: data-file="[^"]*")?><code><!-- @rho/g)].length;

  it("both languages render the same sections, quizzes, choices, cards and lesson form", () => {
    // The anchors are the contract: the sidebar TOC, the docs pager and
    // the search index land on section ids, so a language switch must
    // never move, add or drop one.
    assert.deepEqual(
      sectionIds(zh),
      sectionIds(en),
      "the Chinese render's section anchors drifted from the English ones",
    );
    assert.ok(sectionIds(en).length >= 20, "the render lost most of the guide's sections");
    assert.deepEqual(quizIds(zh), quizIds(en), "the quiz anchors drifted between languages");
    assert.deepEqual(choices(zh), choices(en), "a quiz's choices drifted between languages");
    assert.equal(cardMarkers(zh), cardMarkers(en), "the card markers drifted between languages");
    assert.ok(cardMarkers(en) >= 10, "the render lost the guide's runnable cards");
    // The interactive lesson ships the same doors in both languages: the
    // pre-filled stdin form and the hidden terminal line with the sample
    // input.
    for (const [lang, html] of [["en", en], ["zh", zh]]) {
      assert.match(html, /<textarea[^>]*class="stdin-form"/, `the ${lang} render lost the stdin form`);
      assert.match(html, /<div class="stdin-line" hidden>/, `the ${lang} render lost the hidden terminal line`);
      assert.match(html, /data-stdin="/, `the ${lang} render lost the sample stdin`);
    }
  });

  it("every data-i18n key the rendered body names resolves in the page's registered union, in both languages", () => {
    // The guide route registers GUIDE_COPY at module scope and the shared
    // chrome registers SHARED_COPY; the rendered body names keys from both
    // (the card engines' labels ride the shared layer). A key missing
    // from either dictionary in either language renders a raw key or the
    // wrong language's text on the shipped page.
    const union = (lang) => ({ ...SHARED_COPY[lang], ...GUIDE_COPY[lang] });
    for (const [lang, html] of [["en", en], ["zh", zh]]) {
      const dict = union(lang);
      const missing = [...new Set(i18nKeysOf(html))].filter((key) => !(key in dict));
      assert.deepEqual(
        missing,
        [],
        `the guide's ${lang} render names keys its registered layers do not carry: ${missing.join(", ")}`,
      );
    }
  });
});

describe("the example titles' bilingual rows", () => {
  it("every example carries an entry: the English row is the file's own header, the Chinese row nonempty", () => {
    const examples = listExamples(new URL("../../../examples/", import.meta.url).pathname);
    assert.ok(examples.length >= 40, "the showcase lost its examples");
    const files = new Set(examples.map((example) => example.file));
    const mapped = new Set(Object.keys(EXAMPLE_TITLES));
    const unmapped = [...files].filter((file) => !mapped.has(file));
    assert.deepEqual(
      unmapped,
      [],
      `examples without a bilingual title row (a zh visitor falls back to the English header): ${unmapped.join(", ")}`,
    );
    const stale = [...mapped].filter((file) => !files.has(file));
    assert.deepEqual(
      stale,
      [],
      `title rows naming examples the showcase no longer lists: ${stale.join(", ")}`,
    );
    for (const example of examples) {
      const row = EXAMPLE_TITLES[example.file];
      assert.equal(
        row.en,
        example.title,
        `${example.file}: the English title row drifted from the file's // title: header`,
      );
      assert.ok(row.zh?.trim()?.length > 0, `${example.file}: the Chinese title row is empty`);
    }
  });
});
