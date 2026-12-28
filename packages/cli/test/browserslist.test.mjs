/**
 * The browserslist auto-config's two halves, pinned at the unit level:
 *
 * - the config discovery (`findBrowserslistConfig`): the walk up the tree,
 *   the package.json `browserslist` field preferred over a `.browserslistrc`
 *   file in the same directory, the inert unparseable package.json, and the
 *   null answer a project without a config gets; plus the split law the
 *   readers share (comments run to end of line, commas and newlines are OR
 *   separators, blanks drop).
 *
 * - the query grammar's votes (`browserslistSimdDecision`): every shape the
 *   parser answers — `since`, `last N versions` (all and per family), ESR,
 *   unreleased, the bounded complements, usage percentages, family specs
 *   (`> >= < <=`, ranges, `all`, single versions, aliases) — with the
 *   conservative law visible: provably-capable queries vote yes, everything
 *   the module cannot prove votes mixed with the reason named, and an
 *   unknown query throws naming the remedy. exports.test.mjs pins the
 *   exported surface's shape (the subpath, one true vote, one false vote,
 *   the throw, the reserved tiers); these pins walk the grammar itself.
 *
 * The consumers are the vite and webpack plugins' feature gates and `rho
 * build --web`'s defaults: a query this module misreads would silently
 * change what the compiled module requires of its hosts.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { browserslistFeatureDecision, browserslistSimdDecision, findBrowserslistConfig } = await import(
  "../dist/browserslist.js",
);

/** A scratch project tree, removed after `body`. */
function inProject(layout, body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-blist-"));
  try {
    for (const [name, content] of Object.entries(layout)) {
      const path = join(dir, name);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, content);
    }
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("findBrowserslistConfig", () => {
  it("reads the package.json browserslist field, string or array, and names it the source", () =>
    inProject(
      { "package.json": JSON.stringify({ name: "app", browserslist: "chrome 91, not dead" }) },
      (dir) => {
        const found = findBrowserslistConfig(dir);
        assert.ok(found !== null);
        assert.deepEqual(found.queries, ["chrome 91", "not dead"]);
        assert.equal(found.source, join(dir, "package.json"));
      },
    ));

  it("the array field spelling splits the same way", () =>
    inProject(
      { "package.json": JSON.stringify({ browserslist: ["chrome 91", "safari 16.4"] }) },
      (dir) => {
        assert.deepEqual(findBrowserslistConfig(dir)?.queries, ["chrome 91", "safari 16.4"]);
      },
    ));

  it("the package.json field beats a .browserslistrc in the same directory", () =>
    inProject(
      {
        "package.json": JSON.stringify({ browserslist: "chrome 91" }),
        ".browserslistrc": "firefox 89\n",
      },
      (dir) => {
        const found = findBrowserslistConfig(dir);
        assert.ok(found !== null);
        assert.deepEqual(found.queries, ["chrome 91"]);
        assert.ok(found.source.endsWith("package.json"));
      },
    ));

  it("a .browserslistrc answers when the package.json carries no field", () =>
    inProject(
      { "package.json": JSON.stringify({ name: "app" }), ".browserslistrc": "# deployment\nlast 2 versions,\nnot dead" },
      (dir) => {
        const found = findBrowserslistConfig(dir);
        assert.ok(found !== null);
        assert.deepEqual(found.queries, ["last 2 versions", "not dead"], "comments strip, commas and newlines split");
        assert.ok(found.source.endsWith(".browserslistrc"));
      },
    ));

  it("the walk climbs: a subdirectory inherits the parent's config", () =>
    inProject(
      { "package.json": JSON.stringify({ browserslist: "chrome 91" }) },
      (dir) => {
        const sub = join(dir, "src", "deep");
        mkdirSync(sub, { recursive: true });
        const found = findBrowserslistConfig(sub);
        assert.ok(found !== null);
        assert.equal(found.source, join(dir, "package.json"), "the answer names the file it came from");
      },
    ));

  it("an unparseable package.json is inert: the walk goes on to the .browserslistrc", () =>
    inProject(
      { "package.json": "{ not json", ".browserslistrc": "chrome 91" },
      (dir) => {
        const found = findBrowserslistConfig(dir);
        assert.ok(found !== null);
        assert.ok(found.source.endsWith(".browserslistrc"));
      },
    ));

  it("a project with no config anywhere answers null", () =>
    inProject({}, (dir) => {
      assert.equal(findBrowserslistConfig(dir), null);
      const sub = join(dir, "a", "b");
      mkdirSync(sub, { recursive: true });
      assert.equal(findBrowserslistConfig(sub), null);
    }));
});

describe("browserslistSimdDecision: the query grammar's votes", () => {
  it("since 2024 is provably past every cutoff; 2023 reaches the Safari gap", () => {
    assert.deepEqual(browserslistSimdDecision(["since 2024"]), { simd: true, reason: "" });
    const early = browserslistSimdDecision(["since 2023"]);
    assert.equal(early.simd, false);
    assert.match(early.reason, /since 2023.*Safari/);
  });

  it("last N versions: eight and under prove capable, nine and over cannot", () => {
    assert.deepEqual(browserslistSimdDecision(["last 8 versions"]), { simd: true, reason: "" });
    const nine = browserslistSimdDecision(["last 9 versions"]);
    assert.equal(nine.simd, false);
    assert.match(nine.reason, /last 9 versions/);
  });

  it("last N <family> versions ride the family's own reach: capable inside, mixed past it", () => {
    assert.deepEqual(browserslistSimdDecision(["last 40 chrome versions"]), { simd: true, reason: "" });
    assert.deepEqual(browserslistSimdDecision(["last 8 safari versions"]), { simd: true, reason: "" });
    const past = browserslistSimdDecision(["last 9 safari versions"]);
    assert.equal(past.simd, false);
    assert.match(past.reason, /Safari 16\.4 or earlier/);
    const unknown = browserslistSimdDecision(["last 2 unheardof versions"]);
    assert.equal(unknown.simd, false);
    assert.match(unknown.reason, /cannot prove its SIMD support/);
  });

  it("an ESR line is maintained current: capable", () => {
    assert.deepEqual(browserslistSimdDecision(["firefox esr"]), { simd: true, reason: "" });
  });

  it("bare unreleased versions are future engines: capable; the last-N head lexes as a family", () => {
    assert.deepEqual(browserslistSimdDecision(["unreleased versions"]), { simd: true, reason: "" });
    // `last 3 unreleased versions` reaches the `last N <family> versions`
    // arm first, and 'unreleased' names no family in the table: the
    // conservative mixed vote naming it stands (the unreachable-with-head
    // shape in the source's own regex is dead intent, pinned as it acts).
    const headed = browserslistSimdDecision(["last 3 unreleased versions"]);
    assert.equal(headed.simd, false);
    assert.match(headed.reason, /cannot prove its SIMD support/);
  });

  it("dead engines and unbounded complements vote mixed with the reason named", () => {
    assert.equal(browserslistSimdDecision(["dead"]).simd, false);
    const notChrome = browserslistSimdDecision(["not chrome"]);
    assert.equal(notChrome.simd, false);
    assert.match(notChrome.reason, /unbounded complement/);
    const usage = browserslistSimdDecision(["> 0.5%"]);
    assert.equal(usage.simd, false);
    assert.match(usage.reason, /no usage data/);
  });

  it("family compare specs: the lower bound answers, < and <= can never prove", () => {
    assert.deepEqual(browserslistSimdDecision(["chrome >= 91"]), { simd: true, reason: "" });
    assert.deepEqual(browserslistSimdDecision(["chrome > 91"]), { simd: true, reason: "" });
    assert.equal(browserslistSimdDecision(["chrome >= 90"]).simd, false);
    assert.equal(browserslistSimdDecision(["chrome <= 200"]).simd, false);
    assert.equal(browserslistSimdDecision(["safari < 17"]).simd, false);
  });

  it("ranges answer on their lower bound; all and unknown families cannot prove", () => {
    assert.deepEqual(browserslistSimdDecision(["chrome 91-120"]), { simd: true, reason: "" });
    const lowRange = browserslistSimdDecision(["chrome 89-120"]);
    assert.equal(lowRange.simd, false);
    assert.match(lowRange.reason, /before Chrome 91/);
    const all = browserslistSimdDecision(["safari all"]);
    assert.equal(all.simd, false);
    assert.match(all.reason, /before Safari 16\.4/);
    const unknown = browserslistSimdDecision(["mybrowser 100"]);
    assert.equal(unknown.simd, false);
    assert.match(unknown.reason, /cannot prove its SIMD support/);
  });

  it("single versions compare against the family cutoff, aliases normalize", () => {
    assert.deepEqual(browserslistSimdDecision(["safari 16.4"]), { simd: true, reason: "" });
    assert.equal(browserslistSimdDecision(["safari 16.3"]).simd, false);
    assert.deepEqual(browserslistSimdDecision(["ios 16.4"]), { simd: true, reason: "" }, "the ios alias maps to ios_saf");
    assert.deepEqual(browserslistSimdDecision(["chromeandroid 91"]), { simd: true, reason: "" });
  });

  it("the first mixed vote's reason is the one the decision carries", () => {
    const decision = browserslistSimdDecision(["chrome 91", "dead", "> 5%"]);
    assert.equal(decision.simd, false);
    assert.match(decision.reason, /dead/);
    assert.ok(!decision.reason.includes("usage"), "the second mixed query does not overwrite the first");
  });
});

describe("browserslistFeatureDecision", () => {
  it("a reserved tier never auto-enables from a browserslist, whatever the queries prove", () => {
    const decisions = browserslistFeatureDecision(["chrome 91", "not dead"], ["simd", "threads"]);
    assert.deepEqual(decisions, [
      { feature: "simd", enabled: true, reason: "" },
      {
        feature: "threads",
        enabled: false,
        reason:
          "the 'threads' tier is reserved and this plugin carries no availability data to prove it from a browserslist — configure it explicitly with rhoPlugin({ features: ... })",
      },
    ]);
  });

  it("a mixed config turns simd off there too", () => {
    const decisions = browserslistFeatureDecision(["since 2023"], ["simd"]);
    assert.equal(decisions[0].enabled, false);
    assert.match(decisions[0].reason, /Safari/);
  });
});
