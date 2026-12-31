/**
 * Black-box tests of `rho lint`: the W00xx set as a first-class command.
 * Each run starts the built CLI as a new process, exactly the way a user
 * does, in a scratch directory. The laws under test
 * among them):
 *
 * - the manual index loop (W0012) is a hint, the rule table's one
 *   non-gating disposition: `rho lint` reports it and exits 0, `--fix`
 *   never rewrites it, and the original still runs;
 * - `rho lint` reports warnings, exits 1, and names each code's anchor;
 * - a file carrying any warning without a mechanical fix (W0011 among
 *   them: an example must compile, so no skeleton inserts) is left
 *   untouched byte-for-byte and the run still exits 1;
 * - the fixed file's bytes never lose a comment;
 * - `--list` prints the lint registry with every row's declared
 *   disposition, read from the compiler's rule table;
 * - a clean tree exits 0, a compile-refused file counts as failed;
 * - there is no suppression list, allowlist file or ignore directive:
 *   every finding reports and no user-authored configuration can silence
 *   it;
 * - a plain `rho check` over the same tree stays exactly as it was — the
 *   lint voice never leaks into the checker's.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI from `cwd`, resolved when the process exits. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-lint-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The manual-index-loop program the report-only tests keep untouched. */
const LOOP_SOURCE = [
  "fn main() -> i32 {",
  "  let xs: Array[i32] = [3, 1, 4, 1, 5];",
  "  let mut total = 0;",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    total += xs[i];",
  "    i += 1;",
  "  }",
  "  total",
  "}",
].join("\n");

describe("rho lint never rewrites the manual index loop", () => {
  it("the plain shape is a hint: it reports, exits 0, and --fix leaves every byte", async () => {
    await inScratch((dir) => {
      const file = join(dir, "loops.rho");
      writeFileSync(file, LOOP_SOURCE, "utf8");
      const before = rhoIn(dir, "lint", "loops.rho");
      assert.equal(before.status, 0, `a hint never fails the run:\n${before.stdout}\n${before.stderr}`);
      assert.match(before.stderr, /hint\[W0012\]/, "the hint reports at the declared severity");
      assert.ok(!before.stderr.includes("warning[W0012]"), before.stderr);
      assert.equal(before.stdout, "", "a single named file keeps the quiet shape");

      const fixed = rhoIn(dir, "lint", "--fix", "loops.rho");
      assert.equal(fixed.status, 0, `a hint never blocks --fix:\n${fixed.stdout}\n${fixed.stderr}`);
      assert.match(fixed.stderr, /hint\[W0012\]/, "the hint still reports beside a fix run");
      assert.equal(readFileSync(file, "utf8"), LOOP_SOURCE, "W0012 leaves every byte untouched");

      // The original while loop still compiles and answers 3+1+4+1+5.
      const run = rhoIn(dir, "run", "loops.rho");
      assert.equal(run.status, 14, `the original program must run:\n${run.stderr}`);
      assert.equal(run.stdout, "14\n");
    });
  });

  it("a loop whose body grows the sequence through a callee is not a finding at all", async () => {
    // Passing an array passes a reference to the same table. grow extends
    // xs, so the while answers 21; a for range would cache the initial len
    // of 2 and answer 3. The call is behavior beyond a plain local walk,
    // so the conservative lint stays silent, --fix touches nothing, and the
    // author's loop keeps its meaning.
    const growing = [
      "fn grow(mut xs: Array[i32]) {",
      "  if xs.len() < 4 {",
      "    xs.push(9);",
      "  }",
      "}",
      "fn main() -> i32 {",
      "  let xs: Array[i32] = [1, 2];",
      "  let mut total = 0;",
      "  let mut i = 0;",
      "  while i < xs.len() {",
      "    total += xs[i];",
      "    grow(xs);",
      "    i += 1;",
      "  }",
      "  total",
      "}",
    ].join("\n");
    await inScratch((dir) => {
      const file = join(dir, "grow.rho");
      writeFileSync(file, growing, "utf8");
      const fixed = rhoIn(dir, "lint", "--fix", "grow.rho");
      assert.equal(fixed.status, 0, `a deliberate growing walk is not a lint finding:\n${fixed.stdout}\n${fixed.stderr}`);
      assert.doesNotMatch(fixed.stdout + fixed.stderr, /W0012|warning|finding/);
      assert.equal(fixed.stdout, "", "a clean single-file run stays quiet");
      assert.equal(readFileSync(file, "utf8"), growing, "the aliased-mutation loop is never rewritten");
      const run = rhoIn(dir, "run", "grow.rho");
      assert.equal(run.status, 21, `the original grow loop must still answer 21:\n${run.stderr}`);
    });
  });

  it("a comment in the loop body survives an --fix pass that changes nothing", async () => {
    const commented = LOOP_SOURCE.replace("    total += xs[i];", "    // add the element\n    total += xs[i];");
    await inScratch((dir) => {
      const file = join(dir, "commented.rho");
      writeFileSync(file, commented, "utf8");
      const fixed = rhoIn(dir, "lint", "--fix", "commented.rho");
      assert.equal(fixed.status, 0, fixed.stderr);
      assert.equal(readFileSync(file, "utf8"), commented, "the comment and every other byte survive");
    });
  });
});

describe("rho lint's hints and gates come from the declared dispositions", () => {
  it("a deliberate hint leaves the batch run at exit 0 with the hint counted", async () => {
    await inScratch((dir) => {
      const file = join(dir, "kept.rho");
      writeFileSync(file, LOOP_SOURCE, "utf8");
      const run = rhoIn(dir, "lint");
      assert.equal(run.status, 0, `a hint never fails the run:\n${run.stdout}\n${run.stderr}`);
      assert.match(run.stderr, /hint\[W0012\]/);
      assert.match(run.stdout, /1 hint in 1 file, clean \(1 file\)/);
      const fixed = rhoIn(dir, "lint", "--fix");
      assert.equal(fixed.status, 0, fixed.stderr);
      assert.equal(readFileSync(file, "utf8"), LOOP_SOURCE, "a hint is not an automatic rewrite");
    });
  });

  it("no ignore directive exists: any comment spelling reports the hint as before", async () => {
    const shapes = [
      LOOP_SOURCE.replace("  let mut i = 0;", "  // rho-lint-ignore W0012: this cursor mirrors the C kernel's layout\n  let mut i = 0;"),
      LOOP_SOURCE.replace("  let mut i = 0;", "  let mut i = 0; // rho-lint-ignore W0012: trailing form\n  let mut i = 0;"),
      LOOP_SOURCE.replace("  let mut i = 0;", "  // rho-lint-ignore W0013: the wrong rule\n  let mut i = 0;"),
      LOOP_SOURCE.replace("  let mut i = 0;", "  // rho-lint-ignore-all: no wildcard form exists\n  let mut i = 0;"),
    ];
    for (const [i, source] of shapes.entries()) {
      await inScratch((dir) => {
        writeFileSync(join(dir, "kept.rho"), source, "utf8");
        const run = rhoIn(dir, "lint");
        assert.equal(run.status, 0, `case ${i}: a hint reports and still never fails:\n${run.stdout}\n${run.stderr}`);
        assert.match(run.stderr, /hint\[W0012\]/, `case ${i}: the comment suppresses nothing:\n${run.stderr}`);
        assert.match(run.stdout, /1 hint in 1 file/);
      });
    }
  });

  it("a warning still gates beside a hint: the exit is 1 and both report", async () => {
    await inScratch((dir) => {
      // The undocumented pub fn carries the gating warning (W0010); the
      // manual loop under it carries the hint (W0012).
      writeFileSync(
        join(dir, "mixed.rho"),
        `pub fn area(w: i32, h: i32) -> i32 { w * h }\n${LOOP_SOURCE}`,
        "utf8",
      );
      const run = rhoIn(dir, "lint");
      assert.equal(run.status, 1, `the warning gates:\n${run.stdout}\n${run.stderr}`);
      assert.match(run.stderr, /warning\[W0010\]/);
      assert.match(run.stderr, /hint\[W0012\]/);
      assert.match(run.stdout, /1 finding in 1 file, 1 hint in 1 file/);
      assert.ok(!run.stdout.includes("clean"), run.stdout);
    });
  });
});

describe("rho lint --fix keeps a fixed file really compiling", () => {
  // The law: `--fix` must recheck the POST-fix text. The original bug —
  // the recheck compiled the PRE-fix in-memory source for the program
  // shapes (a fn main file is its own root), so a rewrite's errors never
  // surfaced. The pins here run the exact shape end-to-end — a
  // program-shaped file of parenthesized-cast findings, the shape whose
  // fixes must keep the closing paren and whose recheck must compile the
  // fixed text.
  const PROGRAM_CASTS = [
    "// fixture: parenthesized widening casts in a fn main file.",
    "fn take(v: i64) -> i64 {",
    "  v",
    "}",
    "",
    "fn main() -> i32 {",
    "  let x = 7;",
    "  let a = take((x) as i64);",
    "  let b = take(((x)) as i64);",
    "  // the grouped operand's comment stays kept text",
    "  let c = take((x /* the seed */) as i64);",
    "  (a + b + c) as i32",
    "}",
    "",
  ].join("\n");

  it("a fn main file's paren casts fix in place, parens kept, and the file compiles", async () => {
    await inScratch((dir) => {
      const file = join(dir, "casts.rho");
      writeFileSync(file, PROGRAM_CASTS, "utf8");
      const before = rhoIn(dir, "lint", "casts.rho");
      assert.equal(before.status, 1, `lint must report findings:\n${before.stderr}`);
      assert.match(before.stderr, /W0004/);

      const fixed = rhoIn(dir, "lint", "--fix", "casts.rho");
      assert.equal(fixed.status, 0, `--fix must clear the file:\n${fixed.stderr}`);
      assert.match(fixed.stdout, /fixed casts\.rho/);

      const text = readFileSync(file, "utf8");
      assert.ok(text.includes("take((x))"), text);
      assert.ok(text.includes("take(((x)))"), text);
      assert.ok(text.includes("take((x /* the seed */))"), text);
      assert.ok(text.includes("// the grouped operand's comment stays kept text"), text);

      // The reported fix is TRUE: the bytes on disk compile, and the program
      // answers what it answered before — main returns 7 + 7 + 7 = 21, and
      // the run's exit status is that return.
      const check = rhoIn(dir, "check", "casts.rho");
      assert.equal(check.status, 0, `the fixed file must compile:\n${check.stderr}`);
      const run = rhoIn(dir, "run", "casts.rho");
      assert.equal(run.status, 21, `the fixed program must run:\n${run.stderr}`);
      assert.equal(run.stdout, "21\n");
    });
  });

  it("a module file's paren casts fix in place the same way", async () => {
    await inScratch((dir) => {
      const file = join(dir, "unit.rho");
      writeFileSync(
        file,
        [
          "// fixture: the module shape — a synthetic root imports this file,",
          "// so the recheck reads the rewritten bytes back through the import.",
          "/// Adds nothing.",
          "pub fn take(v: i64) -> i64 {",
          "  v",
          "}",
          "",
          "/// Probes the take path.",
          "pub fn probe() -> i64 {",
          "  let x = 7;",
          "  take((x) as i64)",
          "}",
          "",
        ].join("\n"),
        "utf8",
      );
      const fixed = rhoIn(dir, "lint", "--fix", "unit.rho");
      assert.equal(fixed.status, 0, `--fix must clear the file:\n${fixed.stderr}`);
      assert.match(fixed.stdout, /fixed unit\.rho/);
      const text = readFileSync(file, "utf8");
      // The fix kept the operand's paren; the formatter's canonical form
      // spells the redundant grouping away in tail position (`(x)` is `x`).
      assert.ok(text.includes("take(x)"), text);
      assert.ok(!text.includes("as i64)"), text);
      const check = rhoIn(dir, "check", "unit.rho");
      assert.equal(check.status, 0, `the fixed file must compile:\n${check.stderr}`);
    });
  });

  it("a relint of the paren-fixed file is clean, and a re-fix writes nothing", async () => {
    await inScratch((dir) => {
      const file = join(dir, "casts.rho");
      writeFileSync(file, PROGRAM_CASTS, "utf8");
      assert.equal(rhoIn(dir, "lint", "--fix", "casts.rho").status, 0);
      const after = readFileSync(file, "utf8");
      const again = rhoIn(dir, "lint", "--fix", "casts.rho");
      assert.equal(again.status, 0);
      assert.equal(readFileSync(file, "utf8"), after, "a clean file is never rewritten");
      assert.equal(again.stdout.trim(), "");
    });
  });

  it("a fixed file comes out in the formatter's canonical form", async () => {
    // A mechanical deletion can shorten a line into a join the canonical
    // layout spells differently; the fixer writes the formatted file, so the
    // trees the repo pins formatter-clean do not come out of --fix needing
    // `rho fmt` to re-flow them.
    await inScratch((dir) => {
      const file = join(dir, "long.rho");
      writeFileSync(
        file,
        [
          "// fixture: the fix shortens a wrapped call into one canonical line.",
          "fn sat(v: i32) -> i32 {",
          "  if v > 255 { 255 } else { v }",
          "}",
          "",
          "fn main() -> i32 {",
          "  let src: Array[i32] = [10, 20, 30];",
          "  let dst: Array[i32] = [1, 2, 3];",
          "  let sa = src[2];",
          "  let out = sat(",
          "    dst[0] as i32 + (src[0] as i32 * sa + 127) / 255 + (src[1] as i32 * sa + 127) / 255,",
          "  );",
          "  out",
          "}",
          "",
        ].join("\n"),
        "utf8",
      );
      const fixed = rhoIn(dir, "lint", "--fix", "long.rho");
      assert.equal(fixed.status, 0, `--fix must clear the file:\n${fixed.stderr}`);
      const text = readFileSync(file, "utf8");
      assert.ok(
        text.includes("let out = sat(dst[0] + (src[0] * sa + 127) / 255 + (src[1] * sa + 127) / 255);"),
        text,
      );
      const fmt = rhoIn(dir, "fmt", "--check", "long.rho");
      assert.equal(fmt.status, 0, `the fixed file must be formatter-clean:\n${fmt.stdout}\n${fmt.stderr}`);
    });
  });
});

describe("rho lint leaves the unfixable untouched", () => {
  it("a profiled unit missing its module example stays byte-identical and exits 1", async () => {
    await inScratch((dir) => {
      const unitDir = join(dir, "std");
      mkdirSync(unitDir, { recursive: true });
      const file = join(unitDir, "probe.rho");
      writeFileSync(
        file,
        "/// A unit with no example block.\npub fn id(x: i32) -> i32 { x }\nfn main() -> i32 { 0 }\n",
        "utf8",
      );
      const fixed = rhoIn(dir, "lint", "--fix", "--std-profile", "std");
      assert.equal(fixed.status, 1, `W0011 has no mechanical fix:\n${fixed.stdout}`);
      assert.match(fixed.stderr, /W0011/);
      assert.match(fixed.stderr, /left unchanged/);
      assert.equal(
        readFileSync(file, "utf8"),
        "/// A unit with no example block.\npub fn id(x: i32) -> i32 { x }\nfn main() -> i32 { 0 }\n",
        "an unfixable warning leaves the file untouched",
      );
    });
  });

  it("a mixed file (fixable W0010 beside unfixable W0011) is never half-edited", async () => {
    await inScratch((dir) => {
      const unitDir = join(dir, "std");
      mkdirSync(unitDir, { recursive: true });
      const file = join(unitDir, "mixed.rho");
      writeFileSync(
        file,
        "pub fn id(x: i32) -> i32 { x }\nfn main() -> i32 { 0 }\n",
        "utf8",
      );
      const fixed = rhoIn(dir, "lint", "--fix", "--std-profile", "std");
      assert.equal(fixed.status, 1);
      assert.match(fixed.stderr, /left unchanged/);
      assert.equal(
        readFileSync(file, "utf8"),
        "pub fn id(x: i32) -> i32 { x }\nfn main() -> i32 { 0 }\n",
        "the fixer never half-edits a file",
      );
    });
  });
});

describe("rho lint reports and exits", () => {
  it("a clean tree exits 0 with the batch summary", async () => {
    await inScratch((dir) => {
      writeFileSync(join(dir, "fine.rho"), "/// Adds one.\npub fn inc(x: i32) -> i32 { x + 1 }\nfn main() -> i32 { 0 }\n", "utf8");
      const run = rhoIn(dir, "lint");
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stdout, /clean \(1 file\)/);
    });
  });

  it("findings print with their code notes and the exit status is 1", async () => {
    await inScratch((dir) => {
      writeFileSync(join(dir, "bare.rho"), "pub fn area(w: i32, h: i32) -> i32 { w * h }\nfn main() -> i32 { 0 }\n", "utf8");
      const run = rhoIn(dir, "lint");
      assert.equal(run.status, 1);
      assert.match(run.stderr, /warning\[W0010\]/);
      assert.match(run.stderr, /docs\/errors\.md#W0010/);
      assert.match(run.stdout, /1 finding in 1 file/);
    });
  });

  it("a file the compiler refuses counts as failed and still exits 1", async () => {
    await inScratch((dir) => {
      writeFileSync(join(dir, "broken.rho"), "fn main() -> i32 { noSuchFn() }", "utf8");
      const run = rhoIn(dir, "lint");
      assert.equal(run.status, 1);
      assert.match(run.stdout, /1 failed/);
      assert.match(run.stderr, /error\[/);
    });
  });

  it("--list prints the lint registry and every row's declared disposition", () => {
    const run = rhoIn(process.cwd(), "lint", "--list");
    assert.equal(run.status, 0);
    for (const code of ["W0001", "W0002", "W0014", "W0015", "W0016", "W0017", "W0003", "W0010", "W0011", "W0012"]) {
      assert.ok(run.stdout.includes(code), `the registry lists ${code}`);
    }
    assert.ok(run.stdout.includes("missing-doc"));
    assert.ok(run.stdout.includes("manual-index-loop"));
    // W0012's declared disposition: the one hint, non-gating, with an
    // editor-only conversion under the range-loop proof.
    const w0210 = run.stdout
      .slice(run.stdout.indexOf("W0012 manual-index-loop"))
      .slice(0, run.stdout.indexOf("W0013") - run.stdout.indexOf("W0012 manual-index-loop"));
    assert.match(w0210, /severity hint/);
    assert.match(w0210, /a standing hint never fails rho lint \(exit 0\)/);
    assert.match(w0210, /source acknowledgement: none; no suppression file exists/);
    assert.match(w0210, /Convert the walk into the range loop/);
    assert.match(w0210, /the editor offers it as a quick fix only; 'rho lint --fix' never applies it/);
    assert.match(w0210, /proof: range-loop/);
    // A gating row names its gate and its carried surface.
    const w0208 = run.stdout.slice(run.stdout.indexOf("W0010 missing-doc"));
    assert.match(w0208, /a standing finding fails rho lint \(exit 1\)/);
    assert.match(w0208, /'rho lint --fix' applies it and the editor offers the same edits/);
    // The language-server rows never gate and never ride this command.
    const w0212 = run.stdout.slice(run.stdout.indexOf("W0014 camelcase-law"));
    assert.match(w0212, /reported by the language server's lint voice; rho lint never computes it/);
  });

  it("rho doc prints the per-unit example coverage metric on stderr", async () => {
    await inScratch((dir) => {
      const unitDir = join(dir, "std");
      mkdirSync(unitDir, { recursive: true });
      // One documented fn with an example, one without, and one pub fn
      // documented without a block: 1/2 of the example-carrying surface.
      writeFileSync(
        join(unitDir, "metric.rho"),
        [
          "/// A metric unit.",
          "///",
          "/// # Example",
          "///",
          "/// ```rho",
          '/// import "std/metric";',
          "/// fn main() -> i32 { 0 }",
          "/// ```",
          "",
          "/// Returns x.",
          "///",
          "/// # Example",
          "///",
          "/// ```rho",
          "/// fn main() -> i32 {",
          '///   let _ = metric.id(1);',
          "///   0",
          "/// }",
          "/// ```",
          "pub fn id(x: i32) -> i32 { x }",
          "",
          "/// Doubles x, undocumented by example.",
          "pub fn twice(x: i32) -> i32 { x * 2 }",
          "",
          "fn main() -> i32 { 0 }",
          "",
        ].join("\n"),
        "utf8",
      );
      const run = rhoIn(dir, "doc", "std/metric.rho");
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stderr, /doc: 1\/2 pub fns with an example \(50%\)/);
      // The markdown on stdout carries no metric line: the report never
      // leaks into the payload.
      assert.ok(!run.stdout.includes("pub fns with an example"), run.stdout);
    });
  });

  it("the plain checker stays exactly as it was over a lint-finding file", async () => {
    await inScratch((dir) => {
      writeFileSync(join(dir, "bare.rho"), "pub fn area(w: i32, h: i32) -> i32 { w * h }\nfn main() -> i32 { 0 }\n", "utf8");
      const checkRun = rhoIn(dir, "check", "bare.rho");
      assert.equal(checkRun.status, 0, `rho check must pass:\n${checkRun.stderr}`);
      assert.equal(checkRun.stderr, "", "the lint voice never leaks into rho check");
    });
  });
});
