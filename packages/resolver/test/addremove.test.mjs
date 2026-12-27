/**
 * The `rho add` / `rho remove` text-edit layer, as unit tests over its own
 * API: the add-spec grammar's splits and refusals (scoped names, trailing
 * `@`, degenerate arguments), the route defaulting, the rendered row's two
 * shapes, and the manifest edit's line-level law — one row inserted at the
 * table's end or one row removed, the rest of the file byte-identical,
 * comments and ordering and CRLF separators surviving untouched, and every
 * refusal naming its cure.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ManifestError,
  defaultRouteForPackage,
  insertDependencyEntry,
  parseAddSpec,
  removeDependencyEntry,
  renderDependencyEntry,
} from "../dist/index.js";

describe("the rho add spec grammar", () => {
  it("splits a trailing @range off the package, scoped or not, at the last @", () => {
    assert.deepEqual(parseAddSpec("words"), { name: "words" });
    assert.deepEqual(parseAddSpec("words@^1.0.0"), { name: "words", explicitRange: "^1.0.0" });
    assert.deepEqual(parseAddSpec("@rho-libs/ndarray"), { name: "@rho-libs/ndarray" });
    // The scope's own `@` is not the split: the LAST `@` starting a non-empty tail is.
    assert.deepEqual(parseAddSpec("@rho-libs/ndarray@^0.3.0"), {
      name: "@rho-libs/ndarray",
      explicitRange: "^0.3.0",
    });
    assert.deepEqual(parseAddSpec("words@1.2.3-beta.1"), { name: "words", explicitRange: "1.2.3-beta.1" });
  });

  it("refuses the degenerate arguments by name, with the accepted shapes", () => {
    const refusal = (spec) => (fn) => (err) => err instanceof ManifestError && fn(err.message);
    assert.throws(() => parseAddSpec(""), refusal("")((m) => /'rho add <package>\[@<range>\]'/.test(m)));
    assert.throws(() => parseAddSpec("words@"), refusal("words@")((m) => /'words@' spells no range after the '@'/.test(m)));
    assert.throws(() => parseAddSpec("@rho-libs/ndarray@"), refusal("x")((m) => /spells no range after the '@'/.test(m)));
    assert.throws(() => parseAddSpec("-lead"), refusal("-lead")((m) => /'-lead' is not a package name/.test(m)));
    // The name check guards the range-bearing split too.
    assert.throws(() => parseAddSpec("-lead@^1.0.0"), refusal("x")((m) => /'-lead@\^1\.0\.0' is not a package name/.test(m)));
    assert.throws(() => parseAddSpec("@scope"), refusal("@scope")((m) => /'@scope' is not a package name/.test(m)));
    // The range itself is not name-validated: the split at the last `@` is the law.
    assert.deepEqual(parseAddSpec("a@b"), { name: "a", explicitRange: "b" });
    assert.throws(() => parseAddSpec("two words"), refusal("x")((m) => /'two words' is not a package name/.test(m)));
    assert.throws(() => parseAddSpec("@rho libs/x"), refusal("x")((m) => /is not a package name/.test(m)));
  });

  it("defaults a route to the package's unscoped basename", () => {
    assert.equal(defaultRouteForPackage("words"), "words");
    assert.equal(defaultRouteForPackage("@rho-libs/ndarray"), "ndarray");
    assert.equal(defaultRouteForPackage("@a/b-c"), "b-c");
  });

  it("renders the short table when the route IS the package, the spelled-out form when aliased", () => {
    assert.equal(renderDependencyEntry("words", "words", "^4.0.0"), 'words = { version = "^4.0.0" }');
    assert.equal(
      renderDependencyEntry("nd", "@rho-libs/ndarray", "^0.3.0"),
      'nd = { package = "@rho-libs/ndarray", version = "^0.3.0" }',
    );
  });
});

describe("insertDependencyEntry", () => {
  it("appends the section at a manifest's end when no [dependencies] table exists", () => {
    const before = ['[package]', 'name = "app"', 'version = "0.1.0"', ""].join("\n");
    const edit = insertDependencyEntry(before, "words", "words", "^4.0.0");
    assert.equal(edit.ok, true);
    assert.equal(
      edit.text,
      ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'words = { version = "^4.0.0" }', ""].join("\n"),
    );
  });

  it("joins the section onto a file that ends mid-content without a separating blank line", () => {
    const before = ['[package]', 'name = "app"'].join("\n"); // no trailing newline
    const edit = insertDependencyEntry(before, "words", "words", "^4.0.0");
    assert.equal(edit.ok, true);
    assert.equal(
      edit.text,
      ['[package]', 'name = "app"', "[dependencies]", 'words = { version = "^4.0.0" }', ""].join("\n"),
    );
  });

  it("inserts the row at the table's end, ahead of the next table header", () => {
    const before = [
      '[package]',
      'name = "app"',
      "",
      "[dependencies]",
      'a = { version = "^1.0.0" }',
      "",
      "[publish]",
      'registry = "npm"',
      "",
    ].join("\n");
    const edit = insertDependencyEntry(before, "words", "words", "^4.0.0");
    assert.equal(edit.ok, true);
    assert.equal(
      edit.text,
      [
        '[package]',
        'name = "app"',
        "",
        "[dependencies]",
        'a = { version = "^1.0.0" }',
        'words = { version = "^4.0.0" }',
        "",
        "[publish]",
        'registry = "npm"',
        "",
      ].join("\n"),
    );
  });

  it("keeps a trailing comment and blank lines of the table below the inserted row", () => {
    const before = [
      "[dependencies]",
      'a = { version = "^1.0.0" }',
      "# the author's own note",
      "",
    ].join("\n");
    const edit = insertDependencyEntry(before, "words", "words", "^4.0.0");
    assert.equal(edit.ok, true);
    assert.equal(
      edit.text,
      [
        "[dependencies]",
        'a = { version = "^1.0.0" }',
        "# the author's own note",
        'words = { version = "^4.0.0" }',
        "",
      ].join("\n"),
    );
  });

  it("refuses a route the table already declares, naming the removal and --as cures", () => {
    const before = ['[dependencies]', 'words = { version = "^4.0.0" }', ""].join("\n");
    const edit = insertDependencyEntry(before, "words", "words", "^5.0.0");
    assert.equal(edit.ok, false);
    assert.match(edit.error, /dependency route 'words' is already declared in rho\.toml's \[dependencies\]/);
    assert.match(edit.error, /'rho remove words' removes it/);
    assert.match(edit.error, /--as <other-route>/);
  });

  it("counts a quoted key as the same route", () => {
    const before = ["[dependencies]", '"words" = { version = "^4.0.0" }', ""].join("\n");
    const edit = insertDependencyEntry(before, "words", "words", "^5.0.0");
    assert.equal(edit.ok, false);
    assert.match(edit.error, /dependency route 'words' is already declared/);
  });

  it("refuses a scoped npm identity as a route", () => {
    const edit = insertDependencyEntry("", "@rho-libs/ndarray", "@rho-libs/ndarray", "^0.3.0");
    assert.equal(edit.ok, false);
    assert.match(edit.error, /invalid route '@rho-libs\/ndarray'/);
    assert.match(edit.error, /not a scoped npm identity/);
  });

  it("preserves CRLF separators, joining the new row the way the file spells them", () => {
    const before = ['[package]', 'name = "app"', "", "[dependencies]", 'a = { version = "^1.0.0" }', ""].join("\r\n");
    const edit = insertDependencyEntry(before, "words", "words", "^4.0.0");
    assert.equal(edit.ok, true);
    assert.equal(
      edit.text,
      ['[package]', 'name = "app"', "", "[dependencies]", 'a = { version = "^1.0.0" }', 'words = { version = "^4.0.0" }', ""].join("\r\n"),
    );
  });
});

describe("removeDependencyEntry", () => {
  it("removes the named row and leaves the rest byte-identical, the table staying behind", () => {
    const before = [
      '[package]',
      'name = "app"',
      "",
      "# grouping comment",
      "[dependencies]",
      'a = { version = "^1.0.0" }',
      'words = { version = "^4.0.0" }',
      "",
    ].join("\n");
    const edit = removeDependencyEntry(before, "words");
    assert.equal(edit.ok, true);
    assert.equal(
      edit.text,
      ['[package]', 'name = "app"', "", "# grouping comment", "[dependencies]", 'a = { version = "^1.0.0" }', ""].join("\n"),
    );
  });

  it("removes a table's last row and leaves the empty table, a legal TOML shape", () => {
    const before = ["[dependencies]", 'words = { version = "^4.0.0" }', ""].join("\n");
    const edit = removeDependencyEntry(before, "words");
    assert.equal(edit.ok, true);
    assert.equal(edit.text, ["[dependencies]", ""].join("\n"));
  });

  it("refuses when the manifest has no [dependencies] table", () => {
    const edit = removeDependencyEntry(['[package]', 'name = "app"'].join("\n"), "words");
    assert.equal(edit.ok, false);
    assert.match(edit.error, /no \[dependencies\] table in rho\.toml/);
    assert.match(edit.error, /'words' is not a declared dependency/);
  });

  it("refuses a route the table does not declare, naming the package manager as the remover", () => {
    const edit = removeDependencyEntry(["[dependencies]", 'a = { version = "^1.0.0" }'].join("\n"), "words");
    assert.equal(edit.ok, false);
    assert.match(edit.error, /'words' is not declared in rho\.toml's \[dependencies\] — nothing to remove/);
    assert.match(edit.error, /the package manager is what removes it/);
  });

  it("only removes inside [dependencies]: the same key in another table stays", () => {
    const before = ["[dependencies]", 'a = { version = "^1.0.0" }', "", "[extras]", 'words = "kept"', ""].join("\n");
    const edit = removeDependencyEntry(before, "words");
    assert.equal(edit.ok, false, "a row in another table is not a declared dependency route");
    assert.equal(before, ["[dependencies]", 'a = { version = "^1.0.0" }', "", "[extras]", 'words = "kept"', ""].join("\n"));
  });

  it("joins a CRLF manifest back with its own separator after the row goes", () => {
    const before = ['[dependencies]', 'a = { version = "^1.0.0" }', 'words = { version = "^4.0.0" }', 'z = { version = "^9.0.0" }'].join("\r\n");
    const edit = removeDependencyEntry(before, "words");
    assert.equal(edit.ok, true);
    assert.equal(edit.text, ['[dependencies]', 'a = { version = "^1.0.0" }', 'z = { version = "^9.0.0" }'].join("\r\n"));
  });
});

describe("the add/remove round trip", () => {
  it("remove leaves the table the insert created; a re-add lands at the table's end again", () => {
    const scaffold = ['[package]', 'name = "app"', 'version = "0.1.0"', ""].join("\n");
    const added = insertDependencyEntry(scaffold, "words", "words", "^4.0.0");
    assert.equal(added.ok, true);
    const removed = removeDependencyEntry(added.text, "words");
    assert.equal(removed.ok, true);
    assert.equal(removed.text, ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", ""].join("\n"));
    const again = insertDependencyEntry(removed.text, "nd", "@rho-libs/ndarray", "^0.3.0");
    assert.equal(again.ok, true);
    assert.match(again.text, /nd = \{ package = "@rho-libs\/ndarray", version = "\^0\.3\.0" \}/);
  });
});
