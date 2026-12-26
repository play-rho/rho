/**
 * The plugin's two contracts over the real corpus — the examples (the
 * showcase) and the std (the standard library), every checked-in `.rho`
 * file, through real prettier.format calls:
 *
 * 1. Fixpoint — fmt∘fmt is fmt: formatting the plugin's output again
 *    changes nothing. The contract `rho fmt` lives by, moved over whole.
 * 2. Parity — the plugin's output is `rho fmt`'s, byte for byte: the same
 *    bytes the compiler's `formatResult` returns (the function `rho fmt`
 *    wraps) and, on a sample taken through the real CLI, the same bytes the
 *    `rho fmt` command leaves on disk — including a messy file it rewrites
 *    in place, so the command's write path is covered too.
 *
 * Both contracts presuppose a formattable corpus, and the first leg pins
 * that: no corpus file sits where the formatter would refuse (a parse error
 * or a comment it would have to move). The refusal path itself is pinned on
 * crafted fixtures in plugin.test.mjs — a corpus file that refused would
 * hide the refusal behind an untouched-file pass.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import prettier from "prettier";
import rhoPlugin from "../dist/index.js";
import { formatResult } from "@play-rho/compiler";

const REPO = fileURLToPath(new URL("../../..", import.meta.url));
const CLI = join(REPO, "packages", "cli", "dist", "cli.js");

/** Every `.rho` file under a repo tree, sorted (examples/, packages/std/src). */
function rhoFiles(tree) {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (entry.endsWith(".rho")) out.push(path);
    }
  };
  walk(join(REPO, tree));
  return out.sort();
}

/** The plugin through the real prettier front end: one format call. */
async function formatThroughPrettier(source) {
  return prettier.format(source, { parser: "rho", plugins: [rhoPlugin] });
}

const CORPUS = [
  { tree: "examples", files: rhoFiles("examples") },
  { tree: "std", files: rhoFiles(join("packages", "std", "src")) },
  // The syntax corpus: every language construct the reference suite pins —
  // the edge shapes the two trees above repeat rarely. Documents that open
  // with their `// title:` comment (every file), raw strings, v128 lane
  // operations, packed structs, pattern-at bindings, let-else, directory
  // modules, deep generic nesting: the fixpoint and parity laws hold over
  // all of them.
  { tree: "syntax", files: rhoFiles(join("tests", "syntax")) },
  // The host-object declarations: the extern class's member kinds (the
  // constructor, a static, the methods, the accessor pair) and the bare
  // extern type. No walked tree spells either, so the package carries its
  // own formattable fixture.
  {
    tree: "extern host surfaces",
    files: [fileURLToPath(new URL("./fixtures/extern-host.rho", import.meta.url))],
  },
];

describe("the formattable corpus", () => {
  for (const { tree, files } of CORPUS) {
    it(`${tree} never sits where the formatter would refuse`, async () => {
      const refusals = [];
      for (const file of files) {
        const result = formatResult(readFileSync(file, "utf8"));
        if (result.diagnostics.length > 0) {
          refusals.push(`${file}: does not parse`);
        } else if (result.unplacedComments > 0) {
          refusals.push(`${file}: ${result.unplacedComments} unplaceable comment(s)`);
        }
      }
      assert.deepEqual(refusals, []);
    });
  }
});

describe("the fixpoint contract: fmt∘fmt is fmt", () => {
  for (const { tree, files } of CORPUS) {
    it(`holds over every ${tree} file through the plugin`, async () => {
      const violations = [];
      for (const file of files) {
        const source = readFileSync(file, "utf8");
        const once = await formatThroughPrettier(source);
        const twice = await formatThroughPrettier(once);
        if (twice !== once) violations.push(file);
      }
      assert.deepEqual(violations, []);
    });
  }
});

describe("the parity contract: the plugin's output is rho fmt's", () => {
  for (const { tree, files } of CORPUS) {
    it(`is byte-for-byte the formatter's canonical text over ${tree}`, async () => {
      const violations = [];
      for (const file of files) {
        const source = readFileSync(file, "utf8");
        const throughPlugin = await formatThroughPrettier(source);
        const canonical = formatResult(source).text;
        if (throughPlugin !== canonical) violations.push(file);
      }
      assert.deepEqual(violations, []);
    });
  }

  it("is byte-for-byte what the `rho fmt` command leaves on disk", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "rho-prettier-parity-"));
    try {
      // A sample of the corpus plus one messy file, each copied into the
      // scratch dir: the canonical copies are already formatted (the command
      // leaves their bytes), the messy one is rewritten in place — so the
      // leg covers both directions of the command's work.
      const messy = "fn main() -> i32 {\n  let total=1;\n    total+0\n}\n";
      const copies = new Map([["messy.rho", messy]]);
      for (const [i, file] of [...rhoFiles("examples").slice(0, 6), ...rhoFiles(join("packages", "std", "src")).slice(0, 6)].entries()) {
        copies.set(`s${i}.rho`, readFileSync(file, "utf8"));
      }
      for (const [name, bytes] of copies) writeFileSync(join(scratch, name), bytes, "utf8");

      const names = [...copies.keys()].sort();
      const run = spawnSync(process.execPath, [CLI, "fmt", ...names], { cwd: scratch, encoding: "utf8" });
      assert.equal(run.status, 0, `rho fmt failed:\n${run.stderr || run.stdout}`);

      // Every file on disk after the run carries the plugin's answer to the
      // file's bytes before the run — the command and the plugin agree.
      for (const name of names) {
        const after = readFileSync(join(scratch, name), "utf8");
        assert.equal(after, await formatThroughPrettier(copies.get(name)), `${name}: the command's bytes are not the plugin's`);
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
