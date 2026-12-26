/**
 * The byte-identity gate: the compiled corpus's wasm bytes hold the fixture
 * (`tools/byteidentity-fixture.json`) exactly. See `tools/byteidentity.mjs`
 * for the corpus and the regeneration path.
 *
 * The law leg at the bottom holds the checkout-independence claim the
 * harness header makes: with `modulePath` fixed, the compiled bytes may not
 * depend on the `path` option's spelling or length — the bytes carry the
 * module's display identity (`modulePath`), never a checkout path the
 * driver did not choose for the artifact — so a fixture generated in one
 * checkout verifies in any other, whatever its root spells.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { computeHashes, corpusEntries, compileVecZip, compileExampleAt, hashWasm } from "./byteidentity.mjs";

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

  it("the display-path law: the same modulePath compiles to identical bytes whatever the `path` spelling", () => {
    // The bytes carry the module's display identity, not the checkout
    // layout. `examples/result.rho` is the shape that bakes a path into the
    // lowering's bytes — its Result-main Err epilogue prints an
    // ` at <file>:<line>:<col>` suffix — so a longer `path` spelling once
    // produced a longer, differently hashed module even with `modulePath`
    // fixed. Hold three spellings of different lengths to one hash: the two
    // synthetic roots below and the harness's real repo path (the spelling
    // every fixture regeneration compiles through), the last being exactly
    // the checkout-independence claim — generated at one root, verified at
    // any other.
    const repoRoot = fileURLToPath(new URL("../", import.meta.url));
    const spellings = [
      "/x/examples/result.rho",
      "/xxx/examples/result.rho",
      join(repoRoot, "examples", "result.rho"),
    ];
    const bySpelling = spellings.map((path) => compileExampleAt("result", path, {}));
    const hashes = bySpelling.map((bytes) => hashWasm(bytes));
    assert.equal(
      hashes[1],
      hashes[0],
      "the `path` spelling's length moved the bytes past the module's display identity",
    );
    assert.equal(
      hashes[2],
      hashes[0],
      "the real checkout path moved the bytes past the module's display identity",
    );
    // And the identity itself is what the bytes spell: the baked suffix
    // names the modulePath, and no synthetic spelling leaks in.
    const latin = Buffer.from(bySpelling[0]).toString("latin1");
    assert.match(latin, /at corpus\/result\.rho:\d+:\d+/, "the baked site suffix must spell the modulePath");
    assert.equal(latin.includes("/x/examples"), false, "the display path leaked into the bytes");
    assert.equal(latin.includes("/xxx/examples"), false, "the display path leaked into the bytes");
  });
});
