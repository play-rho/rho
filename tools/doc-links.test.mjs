/**
 * The doc link-integrity law: every backtick code span in every shipped
 * std unit's doc comments that is SHAPED like a cross-reference —
 * `std/<unit>`, `<unit>.<item>`, or a bare name that grounds in the
 * enclosing unit's pub surface or a unit name — must RESOLVE to a real
 * pub item or unit, through the same table and resolver the site's
 * reference pages render with (src/assets/doc-links.ts, over `rho doc`'s
 * generated API documents). A dangling `fmt.fixd` or `std/jsn` in a doc
 * comment fails here with the full offender list: broken links are a
 * test failure, never a runtime surprise on a rendered page.
 *
 * The grammar lives in the compiler's doc-text module (docRefOf) — the
 * same one parser every doc consumer shares; this file only walks every
 * doc run (the module header, every pub item's run, every impl and trait
 * method's run) and applies the law. Spans outside the reference shapes
 * (enum-constructor mentions like `Json.Int`, signatures, prose) are
 * ordinary code mentions: no link law applies, and the site renders them
 * as plain code.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateApiDoc } from "../packages/cli/dist/doc.js";
import { STD_ROOT, stdUnits, unitComposite } from "./package-catalog.mjs";
import { docInlineCodeSpans, docRefOf } from "../packages/compiler/dist/src/doc-text.js";
import { buildDocLinkTable, resolveDocRefHref } from "../packages/site/src/assets/doc-links.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const STD = join(ROOT, "packages", "std", "src");
const STD_UNITS = stdUnits();

/** Every unit through the real generator, the API documents the site builds from. */
function stdDocs() {
  const docs = new Map();
  for (const unit of STD_UNITS) {
    const doc = generateApiDoc(unitComposite(STD, unit), { name: unit, path: `std/${unit}.rho` });
    assert.deepEqual(
      doc.diagnostics,
      [],
      `std/${unit}.rho must parse clean for its docs to be walkable`,
    );
    docs.set(unit, doc);
  }
  return docs;
}

/** Every doc run of one API document: the module header, every item's run, every method's run. */
function docRunsOf(doc) {
  return [
    ...(doc.doc !== undefined ? [doc.doc] : []),
    ...doc.functions.flatMap((fn) => (fn.doc !== undefined ? [fn.doc] : [])),
    ...[...doc.structs, ...doc.enums, ...doc.traits].flatMap((item) =>
      item.doc !== undefined ? [item.doc] : [],
    ),
    ...doc.impls.flatMap((impl) => [
      ...(impl.doc !== undefined ? [impl.doc] : []),
      ...impl.methods.flatMap((m) => (m.doc !== undefined ? [m.doc] : [])),
    ]),
  ];
}

/** The unit page the resolver links to, relative to a unit page (the site's spelling). */
const unitBaseFromUnitPage = (unit) => `../${unit}/`;

describe("doc link integrity (every std unit)", () => {
  const docs = stdDocs();
  const table = buildDocLinkTable(docs);

  /** One walk over every span of every doc run, resolving what is reference-shaped. */
  const walk = (fromUnit, doc) => {
    const dangling = [];
    let resolved = 0;
    for (const run of docRunsOf(doc)) {
      for (const span of docInlineCodeSpans(run)) {
        const ref = docRefOf(span);
        if (ref === undefined) continue;
        // The compiler's reserved `core/raw` module has no page and no
        // table entry — no unit ships it, the compiler answers the import
        // itself (prepare.mjs's own walk skips the spelling for the same
        // reason), so a `raw.<member>` span is the intrinsic vocabulary
        // mentioned, not a cross-reference a page must ground.
        if (ref.kind === "qualified" && ref.unit === "raw") continue;
        const href = resolveDocRefHref(ref, table, fromUnit, unitBaseFromUnitPage);
        if (href === undefined && ref.kind !== "bare") {
          // A unit path or a unit.item that grounds nowhere is a broken
          // reference; a bare name that grounds nowhere is prose in
          // backticks, not a reference.
          dangling.push(span);
        } else if (href !== undefined) {
          resolved++;
        }
      }
    }
    return { resolved, dangling };
  };

  it("every reference-shaped doc span resolves to a real pub item or unit", () => {
    const dangling = [];
    for (const unit of STD_UNITS) {
      const { dangling: spans } = walk(unit, docs.get(unit));
      for (const span of spans) dangling.push(`std/${unit}.rho: '${span}'`);
    }
    assert.deepEqual(
      dangling,
      [],
      `doc comments carry cross-references that name no real unit/item:\n${dangling.join("\n")}`,
    );
  });

  it("the law has something to check: resolved references exist across the units", () => {
    let resolved = 0;
    let unitsWithRefs = 0;
    for (const unit of STD_UNITS) {
      const { resolved: count } = walk(unit, docs.get(unit));
      if (count > 0) unitsWithRefs++;
      resolved += count;
    }
    assert.ok(
      resolved >= 30,
      `the doc cross-reference walk resolved only ${resolved} spans across ${unitsWithRefs} units — the law needs its corpus`,
    );
  });

  it("a bare span grounding in the enclosing unit links to the page's own anchor", () => {
    // `repeat` inside std/arrays' own docs resolves to arrays' fn anchor on
    // the same page; `lowerBound` (collections/omap's item — the packages
    // law moved the container units out of the documented surface) written
    // bare inside a std unit is not a reference.
    const repeatHref = resolveDocRefHref(docRefOf("repeat"), table, "arrays", unitBaseFromUnitPage);
    assert.ok(repeatHref === "#fn-repeat" || repeatHref === "#type-repeat", `arrays' bare 'repeat' -> ${repeatHref}`);
    assert.equal(resolveDocRefHref(docRefOf("lowerBound"), table, "arrays", unitBaseFromUnitPage), undefined);
  });

  it("a fabricated dangling reference is caught with its name", () => {
    // The teeth: a doc run whose span names a missing item under a real
    // unit, and one naming a missing unit, must both come back dangling.
    const fake = {
      functions: [],
      structs: [],
      enums: [],
      traits: [],
      impls: [],
      doc: "Uses `fmt.fixd` and `std/jsn` and mentions `Json.Int` as prose.",
    };
    const { dangling } = walk("fmt", fake);
    assert.deepEqual(dangling, ["fmt.fixd", "std/jsn"]);
  });
});
