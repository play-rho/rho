/**
 * The dependency story's doc consistency: the two project modes rho
 * touches — a rho project (rho.toml is the dependency authority, `rho add`
 * changes it) and a plain JS/TS consumer (npm only, no rho manifest) — are
 * stated without contradiction in every user-facing document. The checks
 * pin the positive law per file (the story named, `rho add` spelled) and
 * the negative law across the tracked Markdown: no document teaches the
 * old two-step flow — `npm install <rho package>` followed by a hand-edit
 * of the manifest's `[dependencies]` — as the way a rho project adds a
 * dependency, with `rho add` absent from the teaching.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** The tracked Markdown files the story's users actually read. */
const USER_DOCS = [
  "README.md",
  "docs/ecosystem.md",
  "packages/std/README.md",
  "packages/register/README.md",
];

const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

describe("the dependency story's doc consistency", () => {
  it("the root README splits the two stories and names rho add for the rho project", () => {
    const readme = read("README.md");
    // The rho-project story: rho add as the one command, the manifest as
    // the authority, the package manager as the installer.
    assert.match(readme, /rho add @play-rho\/std/, "the rho-project install story names rho add");
    assert.match(readme, /rho\.toml/, "the README names the manifest the dependency authority lives in");
    // The JS-consumer story: npm only, no rho manifest, no rho tooling.
    assert.match(readme, /no `rho\.toml`/, "the consumer story states the manifest absence");
    // The old flow's absence: no bare npm-install-then-declare teaching.
    assert.doesNotMatch(
      readme,
      /npm install @play-rho\/std[\s\S]{0,400}?\[dependencies\]/,
      "the README does not teach npm install followed by a hand-written [dependencies] entry",
    );
  });

  it("the ecosystem document names rho add as the std dependency's path", () => {
    const text = read("docs/ecosystem.md");
    assert.match(text, /rho add @play-rho\/std/, "the std route's cure names the add");
    assert.match(text, /installed by `rho add @play-rho\/std`/, "the std dependency is recorded and installed by rho add");
    assert.match(text, /the manual fallback/, "the hand entry and install stand as the fallback, not the flow");
  });

  it("the std package README teaches rho add and keeps the hand entry as the fallback", () => {
    const text = read("packages/std/README.md");
    assert.match(text, /```sh\r?\nrho add @play-rho\/std/, "the install section's command is rho add");
    assert.match(text, /The entry the command writes \(the manual fallback/, "the entry is the command's write, the fallback named");
    // The consumer reading this README for the JS story sees no copyable
    // author-side table: the [dependencies] entry rides the rho-project
    // story, never a plain npm instruction.
    assert.doesNotMatch(
      text,
      /npm install @play-rho\/std`?\s*(?:\n|$)/,
      "no bare npm install of the std stands as the documented flow",
    );
  });

  it("the register README names the rho add cure for an undeclared std import", () => {
    const text = read("packages/register/README.md");
    assert.match(text, /`rho add @play-rho\/std`/, "the cure names the add");
    assert.match(text, /fallback/, "the hand entry and install are the fallback");
  });

  it("no user-facing document teaches the two-step flow without rho add", () => {
    // The old instruction's shape: an npm install of a rho package with a
    // `[dependencies]` table entry taught in the same document, `rho add`
    // nowhere in it. A file that spells both the install and the table
    // must name the command — that is the one flow, the hand steps are
    // only ever its fallback.
    for (const rel of USER_DOCS) {
      const text = read(rel);
      const teachesNpmInstall = /npm install @play-rho\/(std|cli)|npm install @rho-libs\//.test(text);
      const teachesRhoAdd = /rho add/.test(text);
      if (teachesNpmInstall && !teachesRhoAdd) {
        assert.fail(
          `${rel} teaches an npm install of a rho package but never names 'rho add' — the two-step flow is not the documented one`,
        );
      }
    }
  });

  it("the CLI's own help carries the same law: add/remove/deps pages exist and name the authority", () => {
    const help = read("packages/cli/src/help.ts");
    for (const name of ["add", "remove", "deps"]) {
      assert.ok(help.includes(`name: "${name}"`), `the ${name} command has a help page`);
    }
    assert.match(
      help,
      /rho\.toml is the one authority for rho imports/,
      "the add page states the authority law",
    );
    assert.match(
      help,
      /never the alias, never devDependencies/,
      "the add page states the npm table's law",
    );
  });
});
