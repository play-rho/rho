/**
 * The contributed editor snippets, verified against the real compiler.
 *
 * Every snippet must expand, with its placeholder defaults left in place,
 * into a program that (a) type-checks with zero diagnostics and (b) is
 * already in the formatter's canonical form — inserting a snippet must
 * never produce code `rho fmt` would rewrite. Snippets that reference
 * declarations (`impl Trait for Type`) get a minimal prelude; the suite
 * snippet is checked the way a user's project resolves it: its import
 * spells the toolchain's builtin dependency `std/test`, and the compile
 * routes it through that dependency over the repository's real
 * `std/test.rho` — a relative spelling like `../std/test.rho` resolves only
 * inside this repository's checkout and must never come out of a snippet.
 *
 * The harness itself is pinned by negative cases: an empty body must fail
 * the type check and mangled spacing must fail the formatted-form check,
 * so the test cannot silently pass on broken snippets.
 *
 * Run `pnpm build` first: @play-rho/compiler is loaded from its build output.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { check, checkProject, formatResult } from "@play-rho/compiler";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const snippetsPath = join(ROOT, "snippets", "rho.json");
const snippets = JSON.parse(readFileSync(snippetsPath, "utf8"));
const stdTestSource = readFileSync(join(ROOT, "..", "..", "std", "test.rho"), "utf8");

/**
 * Expand a snippet body the way an editor leaving every placeholder at its
 * default would: `${n:default}` keeps `default` (a fill overrides it), bare
 * `$n` tabstops vanish, and the tabs are indent units (two spaces here).
 */
function expand(body, fill = {}) {
  let text = body.join("\n").replace(/\$\{\d+:([^}]*)\}/g, (all, placeholder) => {
    const replaced = fill[placeholder];
    return replaced === undefined ? placeholder : replaced;
  });
  text = text.replace(/\$\d+/g, "");
  return text.replaceAll("\t", "  ");
}

/** Where each snippet expansion is checked: a prelude prepended and a wrapper. */
const CONTEXTS = {
  "impl trait for type": {
    prelude: "trait Trait {\n  fn method(self) -> i32;\n}\n\nstruct Type {\n  field: i32,\n}\n\n",
  },
  "inherent impl": {
    prelude: "struct Type {\n  field: i32,\n}\n\n",
  },
  match: {
    wrap: (body) => `fn probe(value: i32) -> i32 {\n${body.replace(/^/gm, "  ")}\n}`,
  },
  "for loop": {
    wrap: (body) => `fn main() -> i32 {\n${body.replace(/^/gm, "  ")}\n  0\n}`,
  },
  "loop until break": {
    wrap: (body) => `fn main() -> i32 {\n  let mut n = 3;\n${body.replace(/^/gm, "  ")}\n  0\n}`,
  },
};

/**
 * The suite snippet's import does not resolve in a single-file check; it is
 * checked as a project whose builtin `std` dependency routes `std/test` to
 * the repository's real std/test.rho — the dependency route every user's
 * project resolves the unit by. The resolver answers the rooted candidates
 * the dependency law probes (the root joined with the path under `std`),
 * read as-is.
 */
const PROJECT_CHECKED = new Set(["test suite"]);
const STD_ROOT = "/toolchain/std";
const stdUnits = { "test.rho": stdTestSource };
const resolveStdTest = (path) => {
  if (!path.startsWith(`${STD_ROOT}/`)) return null;
  return stdUnits[path.slice(STD_ROOT.length + 1)] ?? null;
};
const suiteProject = {
  path: "/workspace/scratch/suite.test.rho",
  resolve: resolveStdTest,
  scopes: [{ dir: "/workspace/scratch", dependencies: [{ name: "std", root: STD_ROOT, builtin: true }] }],
  dependencyUnits: new Map([["std", ["test"]]]),
};

describe("editor snippets against the real compiler", () => {
  it("are wired into the manifest and the published package", () => {
    const contribution = manifest.contributes.snippets.find((entry) => entry.path.endsWith("snippets/rho.json"));
    assert.ok(contribution, "the manifest must contribute snippets/rho.json");
    assert.equal(contribution.language, "rho");
    assert.ok(
      manifest.files.includes("snippets"),
      "packaged files must ship the snippets directory",
    );
    assert.ok(Object.keys(snippets).length >= 10, "the snippet set should stay useful");
  });

  it("prefix each snippet uniquely, so typing one is unambiguous", () => {
    const owner = new Map();
    for (const [name, snippet] of Object.entries(snippets)) {
      const first = owner.get(snippet.prefix);
      assert.ok(
        first === undefined,
        `'${snippet.prefix}' is the prefix of both '${first}' and '${name}' — the editor would offer an ambiguous pair`,
      );
      owner.set(snippet.prefix, name);
    }
  });

  for (const [name, snippet] of Object.entries(snippets)) {
    it(`expands '${name}' (prefix ${snippet.prefix}) into compiling, formatted rho`, () => {
      assert.ok(snippet.prefix, `${name}: a snippet needs a prefix`);
      assert.ok(snippet.description, `${name}: a snippet needs a description`);
      assert.ok(Array.isArray(snippet.body) && snippet.body.length > 0, `${name}: a snippet needs a body`);
      for (const line of snippet.body) {
        assert.ok(
          !/^ /.test(line),
          `${name}: bodies indent with tab units, not spaces (editor settings decide)`,
        );
      }

      const context = CONTEXTS[name] ?? {};
      const expanded = expand(snippet.body, snippet.fill);
      const program = `${context.prelude ?? ""}${context.wrap ? context.wrap(expanded) : expanded}`;

      if (PROJECT_CHECKED.has(name)) {
        const project = checkProject(program, suiteProject);
        assert.deepEqual(
          project.diagnostics.map((d) => d.message),
          [],
          `${name}: the expansion must type-check`,
        );
      } else {
        assert.deepEqual(
          check(program).diagnostics.map((d) => d.message),
          [],
          `${name}: the expansion must type-check`,
        );
      }

      // Formatted form: exactly the formatter's own output (with its final
      // newline), so an inserted snippet never needs an immediate rho fmt.
      const formatted = formatResult(`${program}\n`);
      assert.equal(
        formatted.text,
        `${program}\n`,
        `${name}: the expansion must already be in formatter-canonical form`,
      );
      assert.equal(formatted.unplacedComments, 0);
    });
  }

  it("the test snippets spell today's toolchain: the builtin std unit and the // title: convention", () => {
    // The suite snippet imports the unit the way every user's project must:
    // `import "std/test";` — the toolchain's builtin dependency. A relative
    // spelling (`../std/test.rho`) resolves only inside this repository's
    // checkout and leaves every real project with an unresolved import.
    const suite = expand(snippets["test suite"].body);
    assert.match(
      suite,
      /^\/\/ title: .+\n\nimport "std\/test";\n/,
      "the suite snippet opens with the // title: header and spells the builtin unit",
    );
    // The same convention on the assert-based entry: `rho test` names the
    // run by the // title: comment, so the snippet carries one.
    const testMain = expand(snippets["test main"].body);
    assert.match(testMain, /^\/\/ title: .+\n/, "the test-main snippet carries the // title: header");
    // Both expansions are checked end to end above (type-check and
    // formatter-canonical form); this one re-checks the suite's compile
    // through the exact user-side route, so a stale spelling cannot sneak
    // back in while still type-checking against the checkout's own relative
    // path.
    const project = checkProject(suite, suiteProject);
    assert.deepEqual(
      project.diagnostics.map((d) => d.message),
      [],
      "the suite expansion resolves std/test the way a user's project does",
    );
  });

  it("the check is real: an empty body fails the type check", () => {
    // The fn snippet's body placeholder deleted: `fn name(x: i32) -> i32`
    // with nothing to return must produce diagnostics, or this suite's
    // compile assertions would mean nothing.
    const broken = expand(["fn ${1:name}(${2:x}: ${3:i32}) -> ${4:i32} {", "\t${5:}", "}"]);
    assert.equal(broken, "fn name(x: i32) -> i32 {\n  \n}");
    assert.ok(check(broken).diagnostics.length > 0, "an empty i32 body must not type-check");
  });

  it("the check is real: mangled spacing fails the formatted-form check", () => {
    const mangled = "fn name( x : i32 ) -> i32 { 0 }";
    assert.notEqual(formatResult(`${mangled}\n`).text, `${mangled}\n`);
  });
});
