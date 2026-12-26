/**
 * The byte-identity gate: the compiled corpus's wasm bytes hold the fixture
 * (`tools/byteidentity-fixture.json`) exactly. See `tools/byteidentity.mjs`
 * for the corpus and the regeneration path.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { computeHashes, corpusEntries, compileVecZip } from "./byteidentity.mjs";

const FIXTURE_PATH = fileURLToPath(new URL("./byteidentity-fixture.json", import.meta.url));

describe("byte-identity fixture", () => {
  it("the corpus hashes hold the fixture, at every opt level and switch variant", () => {
    const fixture = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
    const actual = computeHashes();
    const expected = fixture.hashes;
    const moved = Object.keys(actual).filter((name) => actual[name] !== expected[name]);
    assert.deepEqual(
      moved,
      [],
      `the compiled bytes moved past the fixture:\n${moved
        .map((name) => `  ${name}\n    expected ${expected[name]}\n    actual   ${actual[name]}`)
        .join("\n")}\nIf the change is deliberate, regenerate with: node tools/byteidentity.mjs --write`,
    );
  });

  it("the fixture carries no stale entries and the corpus carries no unrecorded ones", () => {
    const fixture = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
    const names = corpusEntries().map((entry) => entry.name);
    const expected = Object.keys(fixture.hashes);
    assert.deepEqual(
      expected.filter((name) => !names.includes(name)),
      [],
      "the fixture carries entries the corpus no longer compiles — regenerate",
    );
    assert.deepEqual(
      names.filter((name) => !expected.includes(name)),
      [],
      "the corpus grew entries the fixture never recorded — regenerate with: node tools/byteidentity.mjs --write",
    );
  });

  it("the vectorizer's on-request report moves no byte", () => {
    // The report is diagnostic-only; the compiled bytes must be identical
    // with and without it (the vec report's own law, pinned on the fixture's
    // vectorizer-active shape — the loop that vectorizes at speed).
    const plain = compileVecZip({ opt: "speed" });
    const reported = compileVecZip({ opt: "speed", vectorizeReport: true });
    assert.deepEqual(
      Array.from(reported),
      Array.from(plain),
      "the vectorize report must leave the bytes untouched",
    );
  });
});
