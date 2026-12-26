/**
 * Drift guard between the two readers of the rho.toml `[dependencies]` table:
 * the CLI's full manifest loader (packages/cli, the authority that reports
 * errors) and the language server's strict line scanner
 * (packages/lsp/src/manifest.ts, which must never accept what the CLI
 * rejects, and must resolve everything the CLI accepts).
 *
 * For every fixture the test asserts, over the effective dependency tables:
 * - when the CLI accepts the manifest, the LSP scanner yields the same
 *   names and paths in the same order (or, for a syntax it cannot scan,
 *   nothing at all — flagged loudly here);
 * - when the CLI rejects the manifest, the LSP scanner never yields the
 *   rejected dependency.
 *
 * One deliberate asymmetry, pinned here so it stays a decision: junk OUTSIDE
 * the `[dependencies]` table (a bad `[package]` value, say) fails the build
 * but does not blind the scanner — the table's meaning is independent of the
 * rest of the manifest. Junk INSIDE the table blinds it: the CLI reports the
 * error precisely, and the editor resolves nothing rather than guessing.
 *
 * There is no registry, no git resolution and no lockfile on either side:
 * a string dependency is a path, an `{ npm = ... }` table is an installed
 * npm package, and installing is npm's job on both sides.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDependencyScopes, loadManifest, ManifestError } from "../packages/cli/dist/manifest.js";
import {
  dependenciesFromToml,
  dependencyScopesFor,
} from "../packages/lsp/dist/src/manifest.js";

const HEADER = ['[package]', 'name = "app"', 'version = "0.1.0"', ""].join("\n");

/** Run the fixture through the CLI loader, returning its dependency table or the error. */
function cliRead(text) {
  const dir = mkdtempSync(join(tmpdir(), "rho-drift-"));
  try {
    const manifestPath = join(dir, "rho.toml");
    writeFileSync(manifestPath, text);
    try {
      const manifest = loadManifest(manifestPath);
      return {
        ok: true,
        deps: manifest.dependencies.map((d) => [
          d.name,
          d.kind === "npm"
            ? d.spelling === "package"
              ? { package: d.packageName, version: d.range }
              : { npm: d.range }
            : d.path,
        ]),
      };
    } catch (err) {
      if (err instanceof ManifestError) return { ok: false, error: err.message };
      throw err;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The LSP scanner's table as name/path pairs in order, or null when it bailed. */
function lspPairs(text) {
  const table = dependenciesFromToml(text);
  return table === null ? null : Object.entries(table);
}

/** Fixtures both readers must accept, with the expected table. */
const AGREED = [
  ["a plain table", `${HEADER}[dependencies]\ngeom = "vendor/geom"\n`, [["geom", "vendor/geom"]]],
  [
    "two entries in order",
    `${HEADER}[dependencies]\ngeom = "vendor/geom"\nutil = "libs/util"\n`,
    [
      ["geom", "vendor/geom"],
      ["util", "libs/util"],
    ],
  ],
  [
    "comments and blank lines",
    `${HEADER}[dependencies]\n# the geometry\n\ngeom = "vendor/geom"  # vendored\n`,
    [["geom", "vendor/geom"]],
  ],
  ["a ./ spelling", `${HEADER}[dependencies]\ngeom = "./vendor/geom"\n`, [["geom", "./vendor/geom"]]],
  ["a literal string", `${HEADER}[dependencies]\ngeom = 'vendor/geom'\n`, [["geom", "vendor/geom"]]],
  [
    "basic escapes in the path",
    `${HEADER}[dependencies]\ngeom = "vendor/geo\\tm"\n`,
    [["geom", "vendor/geo\tm"]],
  ],
  [
    "header with trailing comment",
    `${HEADER}[dependencies] # vendored paths\ngeom = "vendor/geom"\n`,
    [["geom", "vendor/geom"]],
  ],
  ["an empty table", `${HEADER}[dependencies]\n`, []],
  [
    "table followed by another table",
    `${HEADER}[dependencies]\ngeom = "vendor/geom"\n\n[build]\noom = "hook"\n`,
    [["geom", "vendor/geom"]],
  ],
  [
    "the npm spelling",
    `${HEADER}[dependencies]\nwords = { npm = "^4.0.0" }\n`,
    [["words", { npm: "^4.0.0" }]],
  ],
  [
    "path and npm entries in order",
    `${HEADER}[dependencies]\ngeom = "vendor/geom"\nwords = { npm = "^4.0.0" }\n`,
    [
      ["geom", "vendor/geom"],
      ["words", { npm: "^4.0.0" }],
    ],
  ],
  [
    "the npm spelling with spaces and a comment",
    `${HEADER}[dependencies]\nwords = {  npm = '^4.0.0' }  # pinned\n`,
    [["words", { npm: "^4.0.0" }]],
  ],
];

/** Fixtures the CLI rejects; the LSP must resolve nothing for the bad entry. */
const REJECTED_DEPS = [
  ["an absolute path", `${HEADER}[dependencies]\ngeom = "/tmp/geom"\n`, "geom"],
  ["a .. climb", `${HEADER}[dependencies]\ngeom = "../outside"\n`, "geom"],
  ["a path: prefix", `${HEADER}[dependencies]\ngeom = "path:vendor/geom"\n`, "geom"],
  ["a file: prefix", `${HEADER}[dependencies]\ngeom = "file:vendor/geom"\n`, "geom"],
  ["an empty path", `${HEADER}[dependencies]\ngeom = ""\n`, "geom"],
  ["an unusable name", `${HEADER}[dependencies]\n_geom = "vendor/geom"\n`, "_geom"],
  ["an inline table without the npm key", `${HEADER}[dependencies]\ngeom = { path = "vendor/geom" }\n`, "geom"],
  ["an empty npm range", `${HEADER}[dependencies]\ngeom = { npm = "" }\n`, "geom"],
];

/** Fixtures that break TOML or the scanner's subset: the scanner bails to null. */
const BAILS = [
  ["an unknown escape", `${HEADER}[dependencies]\ngeom = "vendor/\\xgeom"\n`],
  ["a non-string value", `${HEADER}[dependencies]\ngeom = 3\n`],
  ["a boolean value", `${HEADER}[dependencies]\ngeom = true\n`],
  ["a table value (dotted sub-table)", `${HEADER}[dependencies.geom]\npath = "vendor/geom"\n`],
  ["a non-string value in an inline table", `${HEADER}[dependencies]\ngeom = { npm = 3 }\n`],
  ["an empty inline table", `${HEADER}[dependencies]\ngeom = {}\n`],
  ["text after a header", `${HEADER}[dependencies] junk\ngeom = "vendor/geom"\n`],
  ["a key set twice", `${HEADER}[dependencies]\ngeom = "a"\ngeom = "b"\n`],
  ["an unterminated string", `${HEADER}[dependencies]\ngeom = "vendor/geom\n`],
  ["a junk line inside the table", `${HEADER}[dependencies]\ngeom "vendor/geom"\n`],
  ["an array-of-tables header", `${HEADER}[[dependencies]]\ngeom = "vendor/geom"\n`],
];

describe("dependencies table: CLI loader and LSP scanner agree", () => {
  for (const [name, text, expected] of AGREED) {
    it(`accept together: ${name}`, () => {
      const cli = cliRead(text);
      assert.equal(cli.ok, true, `CLI rejected a fixture meant to parse: ${cli.error ?? ""}`);
      assert.deepEqual(cli.deps, expected);
      const lsp = lspPairs(text);
      assert.ok(lsp !== null, `LSP scanner bailed on valid TOML: ${JSON.stringify(text)}`);
      assert.deepEqual(lsp, expected);
    });
  }

  for (const [name, text, dep] of REJECTED_DEPS) {
    it(`reject together: ${name}`, () => {
      const cli = cliRead(text);
      assert.equal(cli.ok, false, "CLI should have rejected this fixture");
      assert.match(cli.error ?? "", new RegExp(dep.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      // The effective LSP table — after the shape laws — must not carry the
      // rejected dependency: the walk resolves nothing for it.
      const dir = mkdtempSync(join(tmpdir(), "rho-drift-reject-"));
      try {
        mkdirSync(join(dir, "src"), { recursive: true });
        writeFileSync(join(dir, "rho.toml"), text);
        writeFileSync(join(dir, "src", "main.rho"), "fn main() -> i32 { 0 }\n");
        const scopes = dependencyScopesFor(join(dir, "src", "main.rho"));
        assert.ok(scopes !== null, "scanner should keep the walkable project");
        assert.ok(
          !scopes.some((scope) => scope.dependencies.some((d) => d.name === dep)),
          `LSP yielded the rejected dependency '${dep}'`,
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  for (const [name, text] of BAILS) {
    it(`the CLI refuses and the scanner bails: ${name}`, () => {
      const cli = cliRead(text);
      assert.equal(cli.ok, false, "fixture should be a CLI error");
      assert.equal(
        dependenciesFromToml(text),
        null,
        `scanner accepted syntax the CLI rejects: ${name}`,
      );
    });
  }

  it("tolerates invalid TOML outside the table (the CLI reports it)", () => {
    const text = `${HEADER}name = 5\n\n[dependencies]\ngeom = "vendor/geom"\n`;
    const cli = cliRead(text);
    assert.equal(cli.ok, false, "the broken [package] value should fail the build");
    assert.deepEqual(lspPairs(text), [["geom", "vendor/geom"]]);
  });

  it("a dotted key spelling: the CLI refuses (no dotted keys) and the scanner yields an empty walkable table", () => {
    // `dependencies.geom = …` outside a header is not in the CLI's TOML
    // subset, so the build fails. The line scanner — which only reads lines
    // under a `[dependencies]` header — never sees the pair: the project
    // stays walkable with no dependencies, which is the safe side (nothing
    // resolves, nothing is guessed).
    const text = `${HEADER}dependencies.geom = "vendor/geom"\n`;
    const cli = cliRead(text);
    assert.equal(cli.ok, false, "the CLI subset has no dotted keys");
    assert.match(cli.error ?? "", /expected '=' after key 'dependencies'/);
    assert.deepEqual(lspPairs(text), []);
  });

  // The grammar's gray edge, pinned as the decision it is: a one-key
  // `{ version = "..." }` table is the shared grammar's REFUSAL (a range
  // needs the npm spelling or a package name), and the scanner — which
  // must never accept what the CLI rejects — scans the pair but drops the
  // entry as junk: nothing resolves, nothing is guessed.
  for (const [name, text, dep] of [
    [
      "a single-key route table: the CLI resolves it, the scanner drops the entry",
      `${HEADER}[dependencies]\nwords = { version = "^4.0.0" }\n`,
      "words",
    ],
  ]) {
    it(`the route/package grammar: ${name}`, () => {
      const cli = cliRead(text);
      assert.equal(cli.ok, true, `CLI rejected a fixture meant to parse: ${cli.error ?? ""}`);
      const lsp = lspPairs(text);
      assert.ok(lsp !== null, "the scanner should keep scanning a one-pair table");
      assert.ok(
        lsp.some(([key, value]) => key === dep && value !== null && typeof value === "object" && "junk" in value),
        `the scanner should carry the route/package entry '${dep}' as the junk marker it drops`,
      );
    });
  }

  it("a multi-key inline table: the CLI refuses it and the scanner drops the entry as junk", () => {
    const text = `${HEADER}[dependencies]\ngeom = { npm = "1.0", path = "x" }\n`;
    const cli = cliRead(text);
    assert.equal(cli.ok, false, "the CLI refuses a table mixing the spellings");
    assert.match(cli.error ?? "", /accepts only the 'npm' key/);
    const lsp = lspPairs(text);
    assert.ok(lsp !== null, "the scanner keeps scanning the table");
    assert.ok(
      lsp.some(([key, value]) => key === "geom" && typeof value === "object" && "junk" in value),
      "the scanner drops the refused entry as junk, never as a resolution",
    );
  });

  it("the walks agree on a transitive project: same scopes, same dependency names, same roots", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-drift-walk-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      mkdirSync(join(dir, "vendor", "a", "vendor", "b"), { recursive: true });
      writeFileSync(join(dir, "rho.toml"), `${HEADER}[dependencies]\na = "vendor/a"\n`);
      writeFileSync(join(dir, "vendor/a/rho.toml"), `${HEADER}[dependencies]\nb = "vendor/b"\n`);
      writeFileSync(join(dir, "vendor/a/vendor/b/rho.toml"), HEADER);

      // The LSP walk, from a file inside the project: root, then a, then b —
      // every scope's dir the project's source root (the default `src`), every
      // dependency root its target's source root, the source-root law both
      // readers carry.
      const scopes = dependencyScopesFor(join(dir, "src", "main.rho"));
      assert.ok(scopes !== null);
      assert.deepEqual(
        scopes.map((scope) => [scope.dir, scope.dependencies.map((d) => [d.name, d.root])]),
        [
          [join(dir, "src"), [["a", join(dir, "vendor", "a", "src")]]],
          [join(dir, "vendor", "a", "src"), [["b", join(dir, "vendor", "a", "vendor", "b", "src")]]],
          [join(dir, "vendor", "a", "vendor", "b", "src"), []],
        ],
      );

      // The CLI's walk answers the same graph: the same scope dirs, the same
      // dependency names and roots, in the same order.
      const manifest = loadManifest(join(dir, "rho.toml"));
      const cliScopes = loadDependencyScopes(manifest).map((scope) => [
        scope.dir,
        scope.dependencies.map((d) => [d.name, d.root]),
      ]);
      assert.deepEqual(
        scopes.map((scope) => [scope.dir, scope.dependencies.map((d) => [d.name, d.root])]),
        cliScopes,
        "the editor's walk is the build's walk, scope for scope",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
