/**
 * The generated reference pages are fresh: `spec/reference/syntax.md`
 * re-renders from the syntax index's inventory and `spec/reference/builtins.md`
 * re-renders from the compiler's builtin tables — byte-identically. The same
 * law `tools/errors-page.test.mjs` holds `docs/errors.md` to; a drift means
 * the generator moved without the regenerate step.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderSyntaxReference, SYNTAX_REFERENCE } from "./gen-syntax-reference.mjs";
import { renderBuiltinsReference, BUILTINS_REFERENCE } from "./gen-builtins-reference.mjs";

describe("generated reference pages", () => {
  it(`${SYNTAX_REFERENCE} is fresh against the syntax inventory`, () => {
    const onDisk = readFileSync(fileURLToPath(new URL(`../${SYNTAX_REFERENCE}`, import.meta.url)), "utf8");
    assert.equal(onDisk, renderSyntaxReference(), `${SYNTAX_REFERENCE} is stale — regenerate: node tools/gen-syntax-reference.mjs`);
  });

  it(`${BUILTINS_REFERENCE} is fresh against the compiler's builtin tables`, () => {
    const onDisk = readFileSync(fileURLToPath(new URL(`../${BUILTINS_REFERENCE}`, import.meta.url)), "utf8");
    assert.equal(onDisk, renderBuiltinsReference(), `${BUILTINS_REFERENCE} is stale — regenerate: node tools/gen-builtins-reference.mjs`);
  });
});
