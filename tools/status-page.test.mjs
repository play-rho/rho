import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { P } from "./claim-registry.mjs";
import { renderStatusPage } from "./status-page.mjs";

const STATUS_PAGE = fileURLToPath(new URL("../docs/status.md", import.meta.url));
const README = fileURLToPath(new URL("../README.md", import.meta.url));

/**
 * docs/status.md is the generated claim list: one line per claimcheck probe,
 * grouped by the probe name's family prefix. The README is the product front
 * door and carries no Status ledger — no `## Status` section, no works-today
 * bullet list; it links the status page, and the generated page is where the
 * claims live, so the prose cannot out-run the registry.
 */

describe("status page (docs/status.md from the claimcheck registry)", () => {
  it("has the claim registry to render", () => {
    assert.ok(P.length >= 100, `expected the claimcheck probes, found ${P.length}`);
  });

  it("is byte-identical to the generated page — rerun `node tools/status-page.mjs` after changing the registry", () => {
    assert.equal(readFileSync(STATUS_PAGE, "utf8"), renderStatusPage());
  });

  it("lists exactly the registry's probes, one bullet each, nothing else", () => {
    // The page groups by family, so the bullet order is family-major; the
    // law is the multiset: every probe exactly once, no probe invented.
    const bullets = [...readFileSync(STATUS_PAGE, "utf8").matchAll(/^- `([^`]+)`$/gm)].map((m) => m[1]);
    const names = P.map(([name]) => name);
    assert.deepEqual([...bullets].sort(), [...names].sort());
  });

  it("the README carries no Status ledger and still points at the generated claims", () => {
    const markdown = readFileSync(README, "utf8");
    assert.ok(!markdown.includes("## Status"), "the README regrew a `## Status` ledger — the claim list is docs/status.md's generated job");
    assert.ok(!/^## works today/im.test(markdown), "the README carries a works-today claim list — that is the registry's job, not the front door's");
    assert.match(markdown, /docs\/status/, "the README no longer points at the status page — the generated claims lost their front-door link");
  });

  it("keeps the stale type-argument claim out of the docs the index proves wrong", () => {
    // tests/syntax/generics-call-type-args.rho compiles and runs call-site
    // type arguments (`id[i32](5)`); the old README wording said they are
    // never written at call sites. No doc may carry the stale law.
    for (const file of [README, STATUS_PAGE]) {
      const text = readFileSync(file, "utf8");
      assert.ok(
        !text.includes("never written at call sites"),
        `${file}: claims type arguments are never written at call sites, but the syntax index pins the call-site spelling — update the wording`,
      );
    }
  });
});
