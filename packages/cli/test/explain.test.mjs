/**
 * Black-box tests of the `rho --explain <CODE>` arm: one diagnostic code's
 * manual page, read off the compiler's registry. The happy render carries
 * every section the registry row holds — the header, the phase and family,
 * the cause, the fix, the example message, the example's notes, the
 * reproducer's source lines and the errors-page anchor — and the refusals
 * pin the usage law: a missing code, the help spellings, an extra argument,
 * and an unknown code whose near-miss suggests the allocated spelling while
 * a far one suggests nothing (a suggestion names the cure, never a guess),
 * both naming the allocated set. Each run starts the built CLI as a new
 * process.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
  });
  if (proc.error) throw proc.error;
  return {
    status: proc.status,
    stdout: proc.stdout ?? "",
    stderr: proc.stderr ?? "",
  };
}

describe("rho --explain, one diagnostic code's manual page", () => {
  it("renders E0208's registry row: every section, the notes, the reproducer, the anchor", () => {
    const run = rho("--explain", "E0208");
    assert.equal(run.status, 0, `exit 0, stderr: ${run.stderr}`);
    const lines = run.stdout.split("\n");
    assert.equal(
      lines[0],
      "E0208 — type-error",
      "the header names the code and the short name",
    );
    assert.equal(
      lines[1],
      "type checker · family: types & bindings (fallback)",
      "the phase and family line",
    );
    const at = (needle) => lines.findIndex((l) => l === needle);
    assert.notEqual(at("Cause:"), -1, "the cause section");
    assert.notEqual(at("Fix:"), -1, "the fix section");
    assert.notEqual(at("Example message:"), -1, "the example section");
    assert.ok(
      lines.includes("  initializing 'x': expected 'i32', found 'string'"),
      "the row's example message prints verbatim, indented",
    );
    const notes = at("Example notes:");
    assert.notEqual(notes, -1, "the row's example notes section");
    assert.deepEqual(
      lines.slice(notes + 1, notes + 3),
      [
        "  note: expected 'i32' because of this annotation",
        "  note: this is where 'v' should have been bound",
      ],
      "each note prints under the note: mark",
    );
    const repro = at("Reproducer:");
    assert.notEqual(repro, -1, "the row's reproducer section");
    assert.equal(
      lines[repro + 1],
      '  fn main() -> i32 { let x: i32 = "s"; 0 }',
      "the reproducer's source prints verbatim, indented",
    );
    assert.ok(
      lines.includes("More: docs/errors.md#E0208"),
      "the errors-page anchor closes the page",
    );
    const lower = rho("--explain", "e0208");
    assert.equal(lower.status, 0, "the code reads case-blind");
    assert.equal(
      lower.stdout.split("\n")[0],
      "E0208 — type-error",
      "the page renders the allocated spelling",
    );
  });

  it("renders a multi-line reproducer as the source's own lines (E0201)", () => {
    const run = rho("--explain", "E0201");
    assert.equal(run.status, 0, `exit 0, stderr: ${run.stderr}`);
    const lines = run.stdout.split("\n");
    assert.equal(lines[0], "E0201 — unresolved-import");
    const repro = lines.indexOf("Reproducer:");
    assert.notEqual(repro, -1);
    assert.deepEqual(
      lines.slice(repro + 1, repro + 3),
      ['  import "std/jso";', "  fn main() -> i32 { 0 }"],
      "the reproducer's two source lines, in order, indented as one block",
    );
  });

  it("renders a warning code's page with the same sections (W0005)", () => {
    const run = rho("--explain", "W0005");
    assert.equal(run.status, 0, `exit 0, stderr: ${run.stderr}`);
    const lines = run.stdout.split("\n");
    assert.equal(
      lines[0],
      "W0005 — unknown-build-define",
      "the warning's own header: the code and the short name",
    );
    assert.equal(
      lines[1],
      "type checker · family: unknown build-time overrides",
      "the phase and family line",
    );
    const at = (needle) => lines.findIndex((l) => l === needle);
    assert.notEqual(at("Cause:"), -1, "the cause section");
    assert.notEqual(at("Fix:"), -1, "the fix section");
    assert.notEqual(at("Example message:"), -1, "the example section");
    assert.ok(
      lines.includes(
        "  build-time override names 'GIT_HASH', which no constant in this program declares — the value compiles nowhere (W0005); check the spelling (another module's constant is its qualified name) or drop the override",
      ),
      "the row's example message prints verbatim, indented",
    );
    const repro = at("Reproducer:");
    assert.notEqual(repro, -1, "the row's reproducer section");
    assert.deepEqual(
      lines.slice(repro + 1, repro + 3),
      ["  const RELEASE: i32 = 0;", "  fn main() -> i32 { RELEASE }"],
      "the reproducer's two source lines, in order, indented as one block",
    );
    assert.ok(
      lines.includes("More: docs/errors.md#W0005"),
      "the errors-page anchor closes the page — a warning carries the same More line an error does",
    );
  });

  it("refuses the bare spelling with the cure, at the usage exit", () => {
    const run = rho("--explain");
    assert.equal(run.status, 2, "the usage exit");
    assert.equal(
      run.stderr.trim(),
      "error: 'rho --explain' needs a diagnostic code — try 'rho --explain E0208'",
      "the refusal names the arm and a worked example",
    );
    assert.equal(run.stdout, "", "nothing prints to stdout on a usage refusal");
  });

  it("the help spellings print the topic paragraph and exit 0", () => {
    for (const spelling of ["-h", "--help"]) {
      const run = rho("--explain", spelling);
      assert.equal(run.status, 0, `exit 0 for '${spelling}'`);
      assert.match(
        run.stdout,
        /^rho --explain <CODE>: prints one diagnostic code's registry entry/,
        "the topic paragraph opens the page",
      );
      assert.ok(
        run.stdout.includes("can never drift apart"),
        "the paragraph carries the drift law's close",
      );
    }
  });

  it("refuses an extra argument: the arm takes one code", () => {
    const run = rho("--explain", "E0208", "extra");
    assert.equal(run.status, 2, "the usage exit");
    assert.equal(
      run.stderr.trim(),
      "error: unexpected argument 'extra' for 'rho --explain' — it takes one code",
    );
  });

  it("an unknown code suggests the near-miss spelling, and a far one suggests nothing; both name the allocated set", () => {
    const near = rho("--explain", "E028");
    assert.equal(near.status, 2, "the usage exit");
    assert.equal(
      near.stderr.split("\n")[0],
      "error: unknown diagnostic code 'E028' — did you mean 'E0208'?",
      "the one-edit typo names the allocated spelling",
    );
    const far = rho("--explain", "E99999");
    assert.equal(far.status, 2, "the usage exit");
    assert.equal(
      far.stderr.split("\n")[0],
      "error: unknown diagnostic code 'E99999'",
      "nothing within the suggestion distance guesses",
    );
    assert.match(
      near.stderr,
      /^allocated codes: E0001, /m,
      "the allocated set leads with the table's first code",
    );
    assert.ok(
      near.stderr.includes("E9000"),
      "the set carries the emit block's codes too",
    );
    assert.equal(
      far.stderr,
      near.stderr.replace(" 'E028' — did you mean 'E0208'?", " 'E99999'"),
      "both refusals print the same allocated set",
    );
  });
});
