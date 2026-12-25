/**
 * The bundler-side pin for a configured `[package].source` root: a project
 * whose rho.toml keeps its sources outside the default `src/` resolves —
 * and runs — identically through the esbuild plugin and the CLI. The
 * identity holds by shared code today (the plugin's compile context rides
 * @play-rho/cli/embed, whose scopes walk reads the same manifest law the
 * CLI's own commands read); this pin keeps it: the importing file sits in a
 * SUBDIRECTORY of the configured root and imports a module at the root by
 * bare name — a candidate only the source-root location answers, so a build
 * that ignored `[package].source` (scope dir at the default `src/`) fails
 * here, never passes silently.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import { rhoEsbuildPlugin } from "../dist/index.js";
import { SCRATCH_ROOT } from "../../../packages/cli/test/scratch-root.mjs";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
const CLI = fileURLToPath(new URL("../../cli/dist/cli.js", import.meta.url));

/** The project the pin builds: sources under `rhosrc/`, not `src/`. */
function writeProject(dir) {
  writeFileSync(
    join(dir, "rho.toml"),
    ["[package]", 'name = "sourceroot-app"', 'version = "0.1.0"', 'source = "rhosrc"', "", ""].join("\n"),
  );
  writeFileSync(
    join(dir, "rhosrc", "lib.rho"),
    ["pub fn double(n: i32) -> i32 { n * 2 }", "pub fn base() -> i32 { 40 }", ""].join("\n"),
  );
  // The discriminator: a bare `import "lib";` from a subdirectory of the
  // source root — the importing file's own directory answers nothing, the
  // configured root answers the module.
  writeFileSync(
    join(dir, "rhosrc", "deep", "tool.rho"),
    ['import "lib";', "", "pub fn answer() -> i32 { lib.base() + lib.double(1) }", ""].join("\n"),
  );
  writeFileSync(
    join(dir, "rhosrc", "main.rho"),
    ['import "deep/tool";', "", "fn main() -> i32 {", "  println(tool.answer());", "  0", "}", ""].join("\n"),
  );
  writeFileSync(join(dir, "app.mjs"), 'import { main } from "./rhosrc/main.rho";\nmain();\n');
}

describe("@play-rho/esbuild-plugin — the [package].source root", () => {
  it("a custom source root resolves like the CLI: the build compiles and the bundle runs", async () => {
    const out = mkdtempSync(join(SCRATCH_ROOT, "rho-esbuild-source-root-"));
    try {
      const dir = join(out, "proj");
      mkdirSync(join(dir, "rhosrc", "deep"), { recursive: true });
      writeProject(dir);

      const outfile = join(out, "app.js");
      await esbuild.build({
        absWorkingDir: dir,
        entryPoints: [join(dir, "app.mjs")],
        bundle: true,
        format: "esm",
        platform: "node",
        outfile,
        logLevel: "silent",
        plugins: [rhoEsbuildPlugin()],
      });
      const bundled = spawnSync(process.execPath, [outfile], { encoding: "utf8" });
      assert.equal(
        bundled.status, 0,
        `the bundle failed (the source root's own imports must resolve):\n${bundled.stderr || bundled.stdout}`,
      );
      assert.equal(bundled.stdout, "42\n", "the source-root import computed the wrong value");

      // The same project through the CLI: the same graph, the same answer —
      // one resolution law across the build tools and the command line.
      const cliRun = spawnSync(process.execPath, [CLI, "run"], { cwd: dir, encoding: "utf8" });
      assert.equal(
        cliRun.status, 0,
        `the CLI failed the same project:\n${cliRun.stderr || cliRun.stdout}`,
      );
      assert.equal(cliRun.stdout, "42\n", "the CLI and the bundler disagree on the source root");
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
