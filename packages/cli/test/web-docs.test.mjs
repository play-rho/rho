/**
 * Black-box tests of `rho build --web` over the docs record: a documented
 * export's `///` run reaches the glue's generated `.d.ts` as JSDoc, opening
 * the row's comment before the flavor's own annotations; an undocumented
 * export's row stays bare; a module with no doc runs generates the same
 * glue a build that knows no docs does (the record's absence is the empty
 * list's spelling). The law lives in the compiler's dts legs; this file
 * pins the glue flavor's rendering through the real CLI.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SCRATCH_ROOT } from "./scratch-root.mjs";

const CLI = new URL("../dist/cli.js", import.meta.url).pathname;

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-web-docs-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Build `source` with --web into `dir` and return the glue's `.d.ts` text. */
function buildWebDts(dir, source, name = "mod") {
  const rhoFile = join(dir, `${name}.rho`);
  writeFileSync(rhoFile, source);
  const build = rho("build", rhoFile, "-o", join(dir, `${name}.wasm`), "--web");
  assert.equal(build.status, 0, `build failed: ${build.stderr}`);
  return readFileSync(join(dir, `${name}.d.ts`), "utf8");
}

describe("web glue: the docs record renders as JSDoc in the declarations", () => {
  it("a documented export's method opens with the author's run; the flavor's annotations follow", async () => {
    await inScratch(async (dir) => {
      const dts = buildWebDts(
        dir,
        [
          "/// Ramps n bytes: 0..n-1.",
          "///",
          "/// # Params",
          "/// - n: the ramp's length, capped by the allocation ceiling",
          "pub fn ramp(n: i32) -> Bytes {",
          "  let mut b = Bytes.new();",
          "  let mut i = 0;",
          "  while i < n {",
          "    b.push(i as byte);",
          "    i += 1;",
          "  }",
          "  b",
          "}",
          "fn main() -> i32 { 0 }",
          "",
        ].join("\n"),
      );
      assert.ok(
        dts.includes(
          [
            "  /**",
            "   * Ramps n bytes: 0..n-1.",
            "   *",
            "   * # Params",
            "   * - n: the ramp's length, capped by the allocation ceiling",
            "   */",
            "  ramp(n: number): Uint8Array;",
          ].join("\n"),
        ),
        `the documented method carries its JSDoc:\n${dts}`,
      );
    });
  });

  it("an undocumented export's row stays bare, and a doc-less module annotates no export row", async () => {
    await inScratch(async (dir) => {
      const bare = buildWebDts(dir, "pub fn one(x: i32) -> i32 {\n  x\n}\nfn main() -> i32 { 0 }\n");
      assert.ok(bare.includes("\n  one(x: number): number;"), `the bare row:\n${bare}`);
      assert.ok(!bare.includes("/**\n   *"), "no comment opens an export row on a doc-less module");
      // The same source with a doc: only the documented row grows one.
      const withDoc = buildWebDts(dir, "/// Wraps by one.\npub fn one(x: i32) -> i32 {\n  x + 1\n}\nfn main() -> i32 { 0 }\n");
      assert.ok(
        withDoc.includes("  /**\n   * Wraps by one.\n   */\n  one(x: number): number;"),
        `the documented row:\n${withDoc}`,
      );
    });
  });
});
