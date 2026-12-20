/**
 * The copy lookup's edge laws, driven in Node without a page: which language
 * a visit starts in (the saved choice, then the browser language, then
 * English), what a visitor's hostile or broken storage does, the unknown-key
 * and missing-translation fallbacks of `t`, the `{name}` placeholder rules
 * of `tf`, and the example-title fallback that keeps a malformed map entry
 * from hiding an example. The browser leg owns the rendered switch; these
 * are the pure decisions underneath it.
 *
 * example-titles.ts imports its siblings the TypeScript way (`./i18n.js`),
 * so a resolve hook maps the sibling spellings onto the .ts sources for
 * this file only — the same direct-from-TypeScript read the other fast
 * site tests use.
 */

import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".js") && context.parentURL?.includes("/src/assets/")) {
      const sibling = (ext) => fileURLToPath(new URL(specifier.replace(/\.js$/, ext), context.parentURL));
      // A TypeScript-style relative import (`./i18n.js`) resolves to the
      // sibling .ts source when only that exists — the way tsc reads them.
      if (!existsSync(sibling(".js")) && existsSync(sibling(".ts"))) {
        return nextResolve(specifier.replace(/\.js$/, ".ts"), context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const { LANG_STORAGE_KEY, initialLang, registerCopy, t, tf, registerPageTitle, registeredPageTitle } =
  await import("../src/assets/i18n.ts");
const { exampleTitle, EXAMPLE_TITLES } = await import("../src/assets/example-titles.ts");
// The playground page's copy layer: a pure data module (its only import is
// a type), read directly the way the other layers are.
import { PG_COPY } from "../src/assets/pg-copy.ts";

/** A storage stub that remembers exactly one saved language value. */
const storageWith = (value) => ({ getItem: (key) => (key === LANG_STORAGE_KEY ? value : null) });

/** The real `navigator` property descriptor of this process, for restoring. */
const realNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");

/** Swap the browser language law's input for one case. */
function withNavigator(language, body) {
  Object.defineProperty(globalThis, "navigator", {
    value: language === undefined ? undefined : { language },
    configurable: true,
  });
  try {
    body();
  } finally {
    if (realNavigator) Object.defineProperty(globalThis, "navigator", realNavigator);
    else Object.defineProperty(globalThis, "navigator", { value: undefined, configurable: true });
  }
}

describe("initialLang", () => {
  afterEach(() => {
    assert.equal(
      Object.getOwnPropertyDescriptor(globalThis, "navigator")?.value?.language,
      realNavigator?.value?.language,
      "the navigator override is undone afterwards",
    );
  });

  it("a saved choice wins over the browser language, whatever it names", () => {
    withNavigator("zh-CN", () => {
      assert.equal(initialLang(storageWith("en")), "en");
      assert.equal(initialLang(storageWith("zh")), "zh");
    });
  });

  it("a saved value that is not a language code is ignored", () => {
    withNavigator("en-US", () => {
      assert.equal(initialLang(storageWith("fr")), "en");
      assert.equal(initialLang(storageWith("")), "en");
      assert.equal(initialLang(storageWith(null)), "en");
      assert.equal(initialLang(storageWith("EN")), "en", "the saved code is case-sensitive on purpose");
    });
  });

  it("no saved choice: a zh-prefixed browser language starts Chinese", () => {
    withNavigator("zh-CN", () => assert.equal(initialLang(storageWith(null)), "zh"));
    withNavigator("zh", () => assert.equal(initialLang(storageWith(null)), "zh"));
  });

  it("no saved choice: any other browser language starts English", () => {
    withNavigator("en-US", () => assert.equal(initialLang(storageWith(null)), "en"));
    withNavigator("fr-FR", () => assert.equal(initialLang(storageWith(null)), "en"));
    withNavigator(undefined, () => assert.equal(initialLang(storageWith(null)), "en", "no navigator at all starts English"));
  });

  it("a storage that refuses reads falls through to the browser language", () => {
    const denying = {
      getItem() {
        throw new Error("storage denied");
      },
    };
    withNavigator("zh-CN", () => assert.equal(initialLang(denying), "zh"));
    withNavigator("en-US", () => assert.equal(initialLang(denying), "en"));
  });

  it("no storage at all falls through to the browser language", () => {
    withNavigator("zh", () => assert.equal(initialLang(undefined), "zh"));
    withNavigator("en-US", () => assert.equal(initialLang(undefined), "en"));
  });
});

describe("t and tf: the copy lookup", () => {
  it("an unknown key answers as the key itself, in either language", () => {
    assert.equal(t("no.such.key", "en"), "no.such.key");
    assert.equal(t("no.such.key", "zh"), "no.such.key");
  });

  it("a known key answers in the asked language", () => {
    assert.equal(t("card.copy", "en"), "Copy");
    assert.equal(t("card.copy", "zh"), "复制");
  });

  it("a later registered layer shadows an earlier one's key, and registration is idempotent", () => {
    const layer = {
      en: { "testonly.greeting": "first" },
      zh: { "testonly.greeting": "第一版" },
    };
    registerCopy(layer);
    assert.equal(t("testonly.greeting", "en"), "first");
    assert.equal(t("testonly.greeting", "zh"), "第一版");
    // A later layer takes the key over, both languages at once.
    registerCopy({
      en: { "testonly.greeting": "second" },
      zh: { "testonly.greeting": "第二版" },
    });
    assert.equal(t("testonly.greeting", "en"), "second");
    assert.equal(t("testonly.greeting", "zh"), "第二版");
    // Registering the same object twice does not shadow it with itself.
    registerCopy(layer);
    assert.equal(t("testonly.greeting", "en"), "second", "the re-registration stays behind the later layer");
  });

  it("the English fallback net is the shared layer's, not a custom layer's", () => {
    // A key only a page layer carries in English (its zh side forgotten)
    // answers as the raw key in Chinese — the net catches the shared
    // dictionary's keys; the site's own layer-parity tests make the
    // situation unreachable for real copy.
    registerCopy({ en: { "testonly.enly": "english only" }, zh: {} });
    assert.equal(t("testonly.enly", "en"), "english only");
    assert.equal(t("testonly.enly", "zh"), "testonly.enly");
  });

  it("tf fills {name} placeholders, numerics included, and leaves unknown names alone", () => {
    assert.equal(tf("common.objectsAlive", { count: 7 }, "en"), "7 objects alive");
    assert.equal(tf("common.objectsAlive", { count: 0 }, "en"), "0 objects alive");
    assert.equal(tf("common.objectsAlive", { count: 3 }, "zh"), "3 个对象存活");
    assert.equal(
      tf("common.objectsAlive", { other: 1 }, "en"),
      "{count} objects alive",
      "a placeholder whose name was not given stays for the next fill",
    );
    assert.equal(tf("common.objectsAlive", undefined, "en"), "{count} objects alive");
  });
});

describe("registerPageTitle", () => {
  it("registers the page's title key and starts unset", () => {
    assert.equal(registeredPageTitle(), undefined, "a fresh process registers no title");
    registerPageTitle("changelog.title");
    assert.equal(registeredPageTitle(), "changelog.title");
  });
});

describe("exampleTitle", () => {
  it("a mapped example answers its localized title", () => {
    const entry = EXAMPLE_TITLES["01-fibonacci.rho"];
    assert.ok(entry, "the map carries the gallery's first example");
    assert.equal(exampleTitle("01-fibonacci.rho", "header title", "en"), entry.en);
    assert.equal(exampleTitle("01-fibonacci.rho", "header title", "zh"), entry.zh);
  });

  it("an example the map does not know falls back to the file's own header, verbatim", () => {
    assert.equal(exampleTitle("no-such-file.rho", "The Header"), "The Header");
    assert.equal(exampleTitle("no-such-file.rho", ""), "", "even an empty header is honest about it");
  });

  it("the default language is the module's current one, English in a fresh process", () => {
    const entry = EXAMPLE_TITLES["01-fibonacci.rho"];
    assert.equal(exampleTitle("01-fibonacci.rho", "header title"), entry.en);
  });
});

describe("the playground's capability-marking copy", () => {
  // The std picker's badge and tooltip (the capability marking, todo 34's
  // last bullet) are copy like any other string: the generated index (the
  // capability page's own inference) supplies the capability names, and the
  // wording lives in pg-copy.ts so the language switch rewrites it. The
  // whole layer's key parity is prepare's build lint; these pins hold the
  // marking's own strings — both languages, placeholders intact, and the
  // exact forms a gated unit's row renders.
  registerCopy(PG_COPY);

  it("both languages carry the two keys, with the placeholders intact", () => {
    for (const lang of ["en", "zh"]) {
      for (const key of ["pg.std.needs", "pg.std.needs.title"]) {
        assert.ok(PG_COPY[lang][key]?.trim(), `PG_COPY.${lang} lacks '${key}'`);
      }
    }
    for (const lang of ["en", "zh"]) {
      assert.match(PG_COPY[lang]["pg.std.needs"], /\{caps\}/);
      assert.match(PG_COPY[lang]["pg.std.needs.title"], /\{caps\}/);
      assert.match(PG_COPY[lang]["pg.std.needs.title"], /\{unit\}/);
    }
  });

  it("tf renders the badge and the tooltip a gated unit's row carries", () => {
    assert.equal(tf("pg.std.needs", { caps: "crypto" }, "en"), "needs crypto");
    assert.equal(tf("pg.std.needs", { caps: "crypto" }, "zh"), "需要 crypto");
    assert.equal(
      tf("pg.std.needs.title", { unit: "securerandom", caps: "crypto" }, "en"),
      "std/securerandom needs crypto to run here",
    );
    assert.equal(
      tf("pg.std.needs.title", { unit: "securerandom", caps: "crypto" }, "zh"),
      "std/securerandom 需要 crypto 才能在此运行",
    );
  });
});
