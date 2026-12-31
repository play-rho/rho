/**
 * The diagnostic registry's CLI surface: `rho --explain <CODE>` prints a
 * code's registry entry (name, cause, fix, example, the example's notes when
 * the code's diagnostics carry secondary labels, the reproducer, and the
 * generated errors page's anchor), and `rho check` closes its pretty report
 * with one note per distinct code naming the same anchor — so every code a
 * user sees leads to its explanation, in the terminal or on the page. The
 * pretty report itself prints each diagnostic's own notes and help footer
 * in the rustc shape, under the main snippet.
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
  it("E0208 prints the registry entry: name, cause, fix, example, notes, reproducer and the page anchor", () => {
    const entry = registryEntry("E0208");
    const r = rho("--explain", "E0208");
    assert.equal(r.status, 0);
    assert.ok(r.stdout.includes("E0208 — type-error"), r.stdout);
    assert.ok(r.stdout.includes(entry.summary));
    assert.ok(r.stdout.includes("Cause:") && r.stdout.includes(entry.cause));
    assert.ok(r.stdout.includes("Fix:") && r.stdout.includes(entry.fix));
    assert.ok(r.stdout.includes(entry.example));
    // The notes' examples ride the explanation too: the code's diagnostics
    // carry secondary labels where the checker knows the cause's second
    // place, and the entry lists each one under the example message.
    assert.ok(entry.exampleNotes !== undefined && entry.exampleNotes.length > 0);
    assert.ok(r.stdout.includes("Example notes:"), r.stdout);
    for (const note of entry.exampleNotes) {
      assert.ok(r.stdout.includes(`note: ${note}`), r.stdout);
    }
    // The reproducer prints as rho source, one line of the registry's snippet.
    assert.ok(r.stdout.includes(entry.repro.source.trim()));
    assert.ok(r.stdout.includes(errorsAnchor("E0208")));
    assert.ok(r.stdout.includes(ERRORS_PAGE));
  });

  it("every allocated code explains: exit 0, the entry's name and anchor on stdout", () => {
    for (const row of DIAGNOSTIC_CODES) {
      const r = rho("--explain", row.code);
      assert.equal(r.status, 0, `rho --explain ${row.code} must exit 0`);
      assert.ok(r.stdout.includes(`${row.code} — ${row.name}`), r.stdout);
      assert.ok(r.stdout.includes(errorsAnchor(row.code)), r.stdout);
      // A row with example notes lists every one; a row without lists none.
      if (row.exampleNotes !== undefined) {
        assert.ok(r.stdout.includes("Example notes:"), r.stdout);
        for (const note of row.exampleNotes) {
          assert.ok(r.stdout.includes(`note: ${note}`), r.stdout);
        }
      } else {
        assert.ok(!r.stdout.includes("Example notes:"), r.stdout);
      }
    }
  });

  it("a lowercase code is accepted: the code is case-insensitive on input", () => {
    const r = rho("--explain", "w0002");
    assert.equal(r.status, 0);
    assert.ok(r.stdout.startsWith("W0002 — naming-style"), r.stdout);
  });

  it("an unallocated code refuses, naming the code, a close match and the reserved blocks", () => {
    const r = rho("--explain", "E9999");
    assert.equal(r.status, 2);
    assert.match(r.stderr, /error: unknown diagnostic code 'E9999'/);
    assert.match(r.stderr, /allocated codes: /);
    // The E04 reserved block is gone (the renumber deleted it): the note
    // names no reserved blocks.
    assert.ok(!/reserved blocks/.test(r.stderr), r.stderr);
    // A near miss suggests the real code.
    const near = rho("--explain", "E020");
    assert.equal(near.status, 2);
    assert.match(near.stderr, /did you mean 'E0200'\?/);
  });

  it("a missing code argument refuses; --explain --help prints the manual paragraph", () => {
    const bare = rho("--explain");
    assert.equal(bare.status, 2);
    assert.match(bare.stderr, /needs a diagnostic code/);
    const help = rho("--explain", "--help");
    assert.equal(help.status, 0);
    assert.match(help.stdout, /rho --explain <CODE>/);
    // One code only.
    const extra = rho("--explain", "E0208", "E0300");
    assert.equal(extra.status, 2);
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
      assert.match(r.stderr, new RegExp(`note: E0208 type-error — ${ERRORS_PAGE}#E0208`));
      assert.match(r.stderr, /rho --explain E0208/);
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
      assert.match(w.stderr, new RegExp(`note: W0002 naming-style — ${ERRORS_PAGE}#W0002`));

      const broken = join(dir, "broken.rho");
      writeFileSync(broken, 'fn main() -> i32 {\n  let x: i32 = "s";\n  0\n}\n');
      const j = rho("check", "--diagnostics", "json", broken);
      assert.equal(j.status, 1);
      const parsed = JSON.parse(j.stdout);
      assert.equal(parsed[0].code, "E0208");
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

  it("a diagnostic's help footer prints under the pretty report in the rustc shape", () =>
    inScratch((dir) => {
      // The parser's reserved-word refusal carries the cure as `help` (the
      // trait default body the old fixture named is the language since the
      // trait-system landing): the CLI prints it as a `help:` line under
      // the diagnostic's snippet, never restating the file:line:col header
      // a problem matcher keys on.
      const file = join(dir, "reserved.rho");
      writeFileSync(file, "fn main() -> i32 {\n  let derive = 1;\n  derive\n}\n");
      const r = rho("check", file);
      assert.equal(r.status, 1);
      // 'async' is wired into the language, so it is not a pin;
      // 'derive' still refuses with the reserved-word shape.
      assert.match(
        r.stderr,
        /error\[E0100\]: 'derive' is a reserved word — reserved for a future '#\[derive\]' pin/,
      );
      assert.match(r.stderr, /help: rename the binding/);
      // The footer line never restates the file:line:col header, so a
      // problem matcher keyed on that shape cannot misread it as a second
      // diagnostic (the same law the compiler's renderer pins).
      for (const line of r.stderr.split("\n")) {
        if (line.startsWith("help:")) {
          assert.ok(!/^\S+:\d+:\d+:/.test(line), `a help line restated a location: ${line}`);
        }
      }
    }));

  it("a diagnostic on a machine-generated line clips the quoted line, names the cut; the json form carries the full span", () =>
    inScratch((dir) => {
      // One ~88 KB source line with the error deep inside it: the snippet
      // used to echo the line whole (~80 KB of stderr off one diagnostic).
      // The display clips a window around the span with a marker naming
      // the cut; the JSON form's line and column stay the true deep pair.
      const file = join(dir, "huge-line.rho");
      const line = `  let s = "${"a".repeat(44000)}" + tail_name + "${"b".repeat(44000)}";`;
      writeFileSync(file, `fn main() -> i32 {\n${line}\n  return 0;\n}\n`);
      const col = line.indexOf("tail_name") + 1;
      const r = rho("check", file);
      assert.equal(r.status, 1);
      assert.match(r.stderr, new RegExp(`:2:${col}: error\\[E0208\\]`), "the header names the true deep column");
      assert.match(r.stderr, / \… \(\+\d+ chars\)$/m, "the clip names the omitted count");
      assert.ok(r.stderr.length < 4096, `the whole report is bounded, got ${r.stderr.length} chars`);

      const j = rho("check", "--diagnostics", "json", file);
      assert.equal(j.status, 1);
      const parsed = JSON.parse(j.stdout);
      assert.equal(parsed[0].code, "E0208");
      assert.equal(parsed[0].line, 2);
      assert.equal(parsed[0].col, col, "the json form carries the full span");
      // The pretty leg of json mode clips the same way.
      assert.match(j.stderr, / \… \(\+\d+ chars\)$/m);
    }));
});
