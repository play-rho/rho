/**
 * Black-box tests of `rho lint`: the W02xx set as a first-class command.
 * Each run starts the built CLI as a new process, exactly the way a user
 * does, in a scratch directory. The laws under test
 * among them):
 *
 * - `rho lint --fix` never rewrites a manual index loop (W0210): the shape
 *   alone cannot prove a `for` range keeps the same semantics, so the file
 *   stays byte-identical, the run exits 1, and the original still runs;
 * - `rho lint` reports findings, exits 1, and names each code's anchor;
 * - a file carrying any finding without a mechanical fix (W0209 among
 *   them: an example must compile, so no skeleton inserts) is left
 *   untouched byte-for-byte and the run still exits 1;
 * - the fixed file's bytes never lose a comment;
 * - `--list` prints the lint registry from the compiler's table;
 * - a clean tree exits 0, a compile-refused file counts as failed;
 * - a deliberate keep — a `lint-keeps.toml` beside the linted tree naming
 *   one finding with its reason — suppresses exactly that finding and the
 *   run exits 0; an entry whose finding moved is stale and the run fails
 *   naming it; a malformed keep file is a positioned error; and --fix with
 *   a kept fixless finding still applies the fixable sibling;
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

describe("rho lint --fix never rewrites the manual index loop", () => {
  it("the plain shape stays byte-identical, exits 1, and the original still runs", async () => {
    await inScratch((dir) => {
      const file = join(dir, "loops.rho");
      writeFileSync(file, LOOP_SOURCE, "utf8");
      const before = rhoIn(dir, "lint", "loops.rho");
      assert.equal(before.status, 1, `lint must report findings:\n${before.stderr}`);
      assert.match(before.stderr, /W0210/);

      const fixed = rhoIn(dir, "lint", "--fix", "loops.rho");
      assert.equal(fixed.status, 1, `W0210 has no mechanical fix:\n${fixed.stdout}\n${fixed.stderr}`);
      assert.match(fixed.stderr, /W0210/);
      assert.match(fixed.stderr, /left unchanged, 1 finding with no mechanical fix/);
      assert.equal(readFileSync(file, "utf8"), LOOP_SOURCE, "W0210 leaves every byte untouched");

      // The original while loop still compiles and answers 3+1+4+1+5.
      const run = rhoIn(dir, "run", "loops.rho");
      assert.equal(run.status, 14, `the original program must run:\n${run.stderr}`);
      assert.equal(run.stdout, "14\n");
    });
  });

  it("a loop whose body grows the sequence through a callee is also left untouched", async () => {
    // Passing an array passes a reference to the same table. grow extends
    // xs, so the while answers 21; a for range would cache the initial len
    // of 2 and answer 3. This is the regression the automatic rewrite had.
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
      assert.equal(fixed.status, 1, `W0210 has no mechanical fix:\n${fixed.stdout}\n${fixed.stderr}`);
      assert.match(fixed.stderr, /W0210/);
      assert.match(fixed.stderr, /left unchanged, 1 finding with no mechanical fix/);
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
      assert.equal(fixed.status, 1, fixed.stderr);
      assert.equal(readFileSync(file, "utf8"), commented, "the comment and every other byte survive");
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
      assert.match(before.stderr, /W0203/);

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
      assert.equal(fixed.status, 1, `W0209 has no mechanical fix:\n${fixed.stdout}`);
      assert.match(fixed.stderr, /W0209/);
      assert.match(fixed.stderr, /left unchanged/);
      assert.equal(
        readFileSync(file, "utf8"),
        "/// A unit with no example block.\npub fn id(x: i32) -> i32 { x }\nfn main() -> i32 { 0 }\n",
        "an unfixable warning leaves the file untouched",
      );
    });
  });

  it("a mixed file (fixable W0208 beside unfixable W0209) is never half-edited", async () => {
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
      assert.match(run.stderr, /warning\[W0208\]/);
      assert.match(run.stderr, /docs\/errors\.md#W0208/);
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

  it("--list prints the lint registry and exits 0", () => {
    const run = rhoIn(process.cwd(), "lint", "--list");
    assert.equal(run.status, 0);
    for (const code of ["W0200", "W0201", "W0212", "W0212", "W0213", "W0214", "W0215", "W0202", "W0208", "W0209", "W0210"]) {
      assert.ok(run.stdout.includes(code), `the registry lists ${code}`);
    }
    assert.ok(run.stdout.includes("missing-doc"));
    assert.ok(run.stdout.includes("manual-index-loop"));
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

/** The manual-unwrap-or program the keep tests suppress. */
const UNWRAP_SOURCE = [
  "fn take(v: i32) -> Option[i32] {",
  "  if v > 0 { Some(v) } else { None }",
  "}",
  "",
  "fn main() -> i32 {",
  "  let v = match take(3) {",
  "    Some(x) => x,",
    "    None => 0,",
  "  };",
  "  v",
  "}",
].join("\n");

describe("rho lint honors a tree's deliberate keeps (lint-keeps.toml)", () => {
  it("a keep suppresses exactly its finding and the run exits 0", async () => {
    await inScratch((dir) => {
      writeFileSync(join(dir, "use.rho"), UNWRAP_SOURCE, "utf8");
      writeFileSync(
        join(dir, "lint-keeps.toml"),
        [
          "# The teaching example keeps the match form.",
          "[keep.teaching-match]",
          'code = "W0211"',
          'path = "use.rho"',
          "line = 6",
          'reason = "the doc example shows the match form beside the method form"',
          "",
        ].join("\n"),
        "utf8",
      );
      const run = rhoIn(dir, "lint");
      assert.equal(run.status, 0, `the keep must silence the finding:\n${run.stdout}\n${run.stderr}`);
      assert.ok(!run.stderr.includes("warning[W0211]"), `the finding must not print:\n${run.stderr}`);
      assert.match(run.stdout, /1 keep honored .*lint-keeps\.toml/, run.stdout);
    });
  });

  it("an entry whose finding moved is stale: the finding prints and the run exits 1 naming it", async () => {
    await inScratch((dir) => {
      writeFileSync(join(dir, "use.rho"), UNWRAP_SOURCE, "utf8");
      writeFileSync(
        join(dir, "lint-keeps.toml"),
        ["[keep.teaching-match]", 'code = "W0211"', 'path = "use.rho"', "line = 99", 'reason = "drifted"', ""].join("\n"),
        "utf8",
      );
      const run = rhoIn(dir, "lint");
      assert.equal(run.status, 1, `a stale keep must fail the run:\n${run.stdout}\n${run.stderr}`);
      assert.match(run.stderr, /warning\[W0211\]/, "the unkept finding still prints");
      assert.match(run.stderr, /stale keep .*W0211 use\.rho:99/, run.stderr);
    });
  });

  it("a malformed keep file is a positioned error and the run exits 1", async () => {
    await inScratch((dir) => {
      writeFileSync(join(dir, "use.rho"), UNWRAP_SOURCE, "utf8");
      writeFileSync(
        join(dir, "lint-keeps.toml"),
        ["[keep.broken]", 'code = "W0211"', 'path = "use.rho"', ""].join("\n"),
        "utf8",
      );
      const run = rhoIn(dir, "lint");
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stderr, /lint-keeps\.toml: .*'line' must be a positive integer/, run.stderr);
    });
  });

  it("a keep whose path climbs out of the keep file's directory is refused", async () => {
    await inScratch((dir) => {
      writeFileSync(join(dir, "use.rho"), UNWRAP_SOURCE, "utf8");
      writeFileSync(
        join(dir, "lint-keeps.toml"),
        ["[keep.escape]", 'code = "W0211"', 'path = "../use.rho"', "line = 6", ""].join("\n"),
        "utf8",
      );
      const run = rhoIn(dir, "lint");
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stderr, /must name a file inside the keep file's directory/, run.stderr);
    });
  });

  it("--fix with a kept fixless finding still applies the fixable sibling", async () => {
    await inScratch((dir) => {
      // One match the keep holds (a comment sits inside the rewritten
      // region, so no mechanical fix exists), one plain match --fix takes.
      writeFileSync(
        join(dir, "use.rho"),
        [
          "fn take(v: i32) -> Option[i32] {",
          "  if v > 0 { Some(v) } else { None }",
          "}",
          "",
          "fn main() -> i32 {",
          "  let v = match take(3) {",
          "    Some(x) => x, /* the teaching form */",
          "    None => 0,",
          "  };",
          "  let w = match take(1) {",
          "    Some(x) => x,",
          "    None => 2,",
          "  };",
          "  v + w",
          "}",
        ].join("\n"),
        "utf8",
      );
      writeFileSync(
        join(dir, "lint-keeps.toml"),
        ["[keep.teaching]", 'code = "W0211"', 'path = "use.rho"', "line = 6", 'reason = "doc example"', ""].join("\n"),
        "utf8",
      );
      const run = rhoIn(dir, "lint", "--fix");
      assert.equal(run.status, 0, `the fixable sibling must be applied:\n${run.stdout}\n${run.stderr}`);
      const fixed = readFileSync(join(dir, "use.rho"), "utf8");
      assert.ok(fixed.includes("take(1).unwrapOr(2);"), "the plain match was rewritten");
      assert.ok(fixed.includes("/* the teaching form */"), "the kept match is untouched byte-for-byte");
      assert.ok(fixed.includes("match take(3) {"), "the kept match keeps its shape");
      assert.match(run.stdout, /1 keep honored/, run.stdout);
    });
  });
});
