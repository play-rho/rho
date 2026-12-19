import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { P } from "./claim-registry.mjs";
import { renderStatusPage } from "./status-page.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const STATUS_PAGE = fileURLToPath(new URL("../docs/status.md", import.meta.url));
const README = fileURLToPath(new URL("../README.md", import.meta.url));

const PROBE_NAMES = new Set(P.map(([name]) => name));

/**
 * docs/status.md is the README's Status claim list, generated: one line per
 * claimcheck probe, grouped by the probe name's family prefix. The README
 * section carries a short summary and links the page; whatever bullets remain
 * in its Status section must each name a probe, so a "works today" claim a
 * probe does not carry is red — the page and the prose cannot out-run the
 * registry.
 */

/** The README's `## Status` section: everything to the next `## ` heading. */
function readmeStatusSection() {
  const markdown = readFileSync(README, "utf8");
  const start = markdown.indexOf("## Status\n");
  assert.ok(start !== -1, "README carries a `## Status` section");
  const rest = markdown.slice(start + "## Status\n".length);
  const end = rest.search(/^## /m);
  return end === -1 ? rest : rest.slice(0, end);
}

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

  it("links the generated page from the README's Status section", () => {
    assert.match(readmeStatusSection(), /\[docs\/status\.md\]\(docs\/status\.md\)/);
  });

  it('carries no works-today bullet that names no probe ("Works today" lists are the registry\'s job)', () => {
    const section = readmeStatusSection();
    const lines = section.split("\n");
    let inWorksToday = false;
    const offenders = [];
    for (const line of lines) {
      const heading = /^#+ (.*)$/.exec(line);
      if (heading) {
        inWorksToday = /^works today/i.test(heading[1]);
        continue;
      }
      if (inWorksToday && /^- /.test(line) && !/- `[^`]*\/[^`]*`/.test(line)) {
        offenders.push(line);
      }
    }
    assert.deepEqual(
      offenders,
      [],
      "every bullet under a 'Works today' heading must name at least one claimcheck probe (a `family/name` spelling) — a claim without a probe is red; move the list to docs/status.md by adding a probe",
    );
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
