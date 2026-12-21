/**
 * The diagnostic registry's CLI surface: `rho --explain <CODE>` prints a
 * code's registry entry (name, cause, fix, example, reproducer, and the
 * generated errors page's anchor), and `rho check` closes its pretty report
 * with one note per distinct code naming the same anchor — so every code a
 * user sees leads to its explanation, in the terminal or on the page.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DIAGNOSTIC_CODES,
  ERRORS_PAGE,
  errorsAnchor,
  registryEntry,
} from "@play-rho/compiler";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-explain-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("rho --explain", () => {
  it("E0200 prints the registry entry: name, cause, fix, example, reproducer and the page anchor", () => {
    const entry = registryEntry("E0200");
    const r = rho("--explain", "E0200");
    assert.equal(r.status, 0);
    assert.ok(r.stdout.includes("E0200 — type-error"), r.stdout);
    assert.ok(r.stdout.includes(entry.summary));
    assert.ok(r.stdout.includes("Cause:") && r.stdout.includes(entry.cause));
    assert.ok(r.stdout.includes("Fix:") && r.stdout.includes(entry.fix));
    assert.ok(r.stdout.includes(entry.example));
    // The reproducer prints as rho source, one line of the registry's snippet.
    assert.ok(r.stdout.includes(entry.repro.source.trim()));
    assert.ok(r.stdout.includes(errorsAnchor("E0200")));
    assert.ok(r.stdout.includes(ERRORS_PAGE));
  });

  it("every allocated code explains: exit 0, the entry's name and anchor on stdout", () => {
    for (const row of DIAGNOSTIC_CODES) {
      const r = rho("--explain", row.code);
      assert.equal(r.status, 0, `rho --explain ${row.code} must exit 0`);
      assert.ok(r.stdout.includes(`${row.code} — ${row.name}`), r.stdout);
      assert.ok(r.stdout.includes(errorsAnchor(row.code)), r.stdout);
    }
  });

  it("a lowercase code is accepted: the code is case-insensitive on input", () => {
    const r = rho("--explain", "w0201");
    assert.equal(r.status, 0);
    assert.ok(r.stdout.startsWith("W0201 — naming-style"), r.stdout);
  });

  it("an unallocated code refuses, naming the code, a close match and the reserved blocks", () => {
    const r = rho("--explain", "E9999");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /error: unknown diagnostic code 'E9999'/);
    assert.match(r.stderr, /allocated codes: /);
    assert.match(r.stderr, /reserved blocks: E03xx, E04xx/);
    // A near miss suggests the real code.
    const near = rho("--explain", "E020");
    assert.equal(near.status, 1);
    assert.match(near.stderr, /did you mean 'E0200'\?/);
  });

  it("a missing code argument refuses; --explain --help prints the manual paragraph", () => {
    const bare = rho("--explain");
    assert.equal(bare.status, 1);
    assert.match(bare.stderr, /needs a diagnostic code/);
    const help = rho("--explain", "--help");
    assert.equal(help.status, 0);
    assert.match(help.stdout, /rho --explain <CODE>/);
    // One code only.
    const extra = rho("--explain", "E0200", "E0201");
    assert.equal(extra.status, 1);
    assert.match(extra.stderr, /unexpected argument/);
  });
});

describe("rho check's code notes", () => {
  it("a failing check closes with one note per distinct code naming the page anchor", () =>
    inScratch((dir) => {
      const file = join(dir, "broken.rho");
      writeFileSync(
        file,
        'fn main() -> i32 {\n  let x: i32 = "s";\n  let nope = zzz;\n  0\n}\n',
      );
      const r = rho("check", file);
      assert.equal(r.status, 1);
      // One code-link note per distinct code, each pointing at the errors
      // page. A diagnostic's own secondary labels print as `note:` lines too
      // (the annotation this mismatch came from), so the count keys on the
      // code-link voice, which always names its code first.
      assert.match(r.stderr, new RegExp(`note: E0200 type-error — ${ERRORS_PAGE}#E0200`));
      assert.match(r.stderr, /rho --explain E0200/);
      const notes = r.stderr.split("\n").filter((l) => /^note: [EW]\d{4} /.test(l));
      assert.equal(notes.length, 1, `one distinct code, one note:\n${notes.join("\n")}`);
      // The mismatch's own note rides the pretty diagnostic: the checker
      // knows the mismatch's second place and labels it.
      assert.match(r.stderr, /note: expected 'i32' because of this annotation/);
      // The note sits on stderr with the diagnostics; stdout stays empty.
      assert.equal(r.stdout, "");
    }));

  it("a passing check prints no notes; --diagnostics json keeps stdout pure", () =>
    inScratch((dir) => {
      const clean = join(dir, "clean.rho");
      writeFileSync(clean, "fn main() -> i32 {\n  0\n}\n");
      assert.equal(rho("check", clean).stderr, "");
      assert.match(rho("check", clean).stdout, /clean\.rho: ok/);

      const warn = join(dir, "warn.rho");
      writeFileSync(warn, "fn main() -> i32 {\n  let text_sub = 1;\n  text_sub\n}\n");
      const w = rho("check", warn);
      assert.equal(w.status, 0, `a warning passes: ${w.stderr}`);
      assert.match(w.stderr, new RegExp(`note: W0201 naming-style — ${ERRORS_PAGE}#W0201`));

      const broken = join(dir, "broken.rho");
      writeFileSync(broken, 'fn main() -> i32 {\n  let x: i32 = "s";\n  0\n}\n');
      const j = rho("check", "--diagnostics", "json", broken);
      assert.equal(j.status, 1);
      const parsed = JSON.parse(j.stdout);
      assert.equal(parsed[0].code, "E0200");
      // Json mode keeps stdout pure and drops the CODE-LINK notes from
      // stderr (the pretty diagnostics themselves still print there, as
      // always — the diagnostic's own secondary labels with them).
      assert.equal(
        j.stderr.split("\n").some((l) => /^note: [EW]\d{4} /.test(l)),
        false,
        `no code-link notes in json mode: ${j.stderr}`,
      );
      assert.match(j.stderr, /note: expected 'i32' because of this annotation/);
    }));
});
