/**
 * Unit tests of the narrow `[package]` scanner (`@play-rho/resolver`'s
 * pkgtable exports): the one-string field read (`packageTableField`) and its
 * one lexical door (`scanBasicString`, the basic-string reader the LSP's
 * manifest reader delegates to). The scanner answers the caller's default —
 * null — wherever the manifest is absent, unreadable, or the field's value
 * is not a quoted string: the full loader reports broken manifests where the
 * build runs, the scan only answers what it can read.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageTableField, scanBasicString } from "../dist/index.js";

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-pkgtable-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A package root whose rho.toml carries `text`. */
function pkgWith(dir, name, text) {
  const root = join(dir, name);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "rho.toml"), text);
  return root;
}

describe("the narrow [package] scanner", () => {
  it("reads a field's quoted string through the comments and the quoted header, and stays inside its table", async () => {
    await inScratch((dir) => {
      const root = pkgWith(
        dir,
        "app",
        [
          "# the identity comment",
          '["package"]',
          'name = "app"',
          'source = "vendor/src"   # the sources live under vendor/',
          "[dependencies]",
          'source = "leak"',
          "",
        ].join("\n"),
      );
      assert.equal(
        packageTableField(root, "source"),
        "vendor/src",
        "the [package] field, the trailing comment dropped",
      );
      assert.equal(
        packageTableField(root, "name"),
        "app",
        "any field of the table reads the same way",
      );
      const crlf = pkgWith(dir, "crlf", '[package]\r\nsource = "src"\r\n');
      assert.equal(
        packageTableField(crlf, "source"),
        "src",
        "a CRLF manifest reads the same",
      );
    });
  });

  it("answers null wherever the value is not a cleanly quoted string: the type, the spelling, the junk", async () => {
    await inScratch((dir) => {
      assert.equal(
        packageTableField(
          pkgWith(dir, "num", "[package]\nsource = 3\n"),
          "source",
        ),
        null,
        "an integer is not a quoted string",
      );
      assert.equal(
        packageTableField(
          pkgWith(dir, "lit", "[package]\nsource = 'src'\n"),
          "source",
        ),
        null,
        "the literal spelling is not the basic string the scan reads",
      );
      assert.equal(
        packageTableField(
          pkgWith(dir, "junk", '[package]\nsource = "src" junk\n'),
          "source",
        ),
        null,
        "trailing junk after the string refuses the read",
      );
      assert.equal(
        packageTableField(pkgWith(dir, "nohdr", 'source = "x"\n'), "source"),
        null,
        "a field above any header sits in no table",
      );
    });
  });

  it("answers null wherever the manifest or the header is broken, leaving the loader the verdict", async () => {
    await inScratch((dir) => {
      assert.equal(
        packageTableField(join(dir, "absent"), "source"),
        null,
        "an absent manifest answers the default",
      );
      mkdirSync(join(dir, "broken", "rho.toml"), { recursive: true });
      assert.equal(
        packageTableField(join(dir, "broken"), "source"),
        null,
        "an unreadable manifest answers the default",
      );
      assert.equal(
        packageTableField(
          pkgWith(dir, "lit", "['package']\nsource = 'src'\n"),
          "source",
        ),
        null,
        "the literal-quoted header the parser refuses stays unwrapped, so the field under it answers null",
      );
    });
  });
});

describe("the narrow scanner's basic-string door", () => {
  it("decodes every escape the grammar knows and carries the unscanned tail", () => {
    assert.deepEqual(
      scanBasicString('"a\\nb\\t\\\\\\"q\\"z"'),
      { value: 'a\nb\t\\"q"z', tail: "" },
      "the escape set: newline, tab, backslash, quote",
    );
    assert.deepEqual(
      scanBasicString('"\\u0041"'),
      { value: "A", tail: "" },
      "the \\uXXXX escape decodes its code unit",
    );
    assert.deepEqual(
      scanBasicString('"\\ud83d\\ude00"'),
      { value: "\u{1F600}", tail: "" },
      "a surrogate pair spells one astral character",
    );
    assert.deepEqual(
      scanBasicString('"hi" tail'),
      { value: "hi", tail: "tail" },
      "the tail carries what follows the string, trimmed",
    );
    assert.deepEqual(
      scanBasicString('""'),
      { value: "", tail: "" },
      "the empty string reads",
    );
  });

  it("answers null on every broken spelling, never a guessed read", () => {
    assert.equal(scanBasicString("nope"), null, "not a quoted string");
    assert.equal(scanBasicString(""), null, "nothing at all");
    assert.equal(scanBasicString('"open'), null, "unterminated");
    assert.equal(
      scanBasicString('"open\\'),
      null,
      "the string ends on a dangling escape",
    );
    assert.equal(scanBasicString('"\\q"'), null, "an unknown escape");
    assert.equal(scanBasicString('"\\u004"'), null, "a short \\u escape");
    assert.equal(scanBasicString('"\\uZZZZ"'), null, "a non-hex \\u escape");
  });
});
