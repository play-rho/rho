/**
 * The Rollup wrapper the README documents, run for real: a `rollup.build`
 * over the fixture app through examples/rollup-wrapper.mjs, the bundle
 * executed in Node, the same values the esbuild path pins asserted from the
 * module's own exports. This is the pin behind the README's "a Rollup
 * plugin wraps this one" claim — the wrapper file is not allowed to drift
 * from a build that works.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { rollup } from "rollup";
import { rhoRollupPlugin } from "../examples/rollup-wrapper.mjs";
import { SCRATCH_ROOT } from "../../../packages/cli/test/scratch-root.mjs";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
const FIXTURE = join(PACKAGE, "test", "fixture");

describe("@play-rho/esbuild-plugin, the Rollup wrapper", () => {
  it("a rollup build compiles the fixture and the bundle runs in Node", async () => {
    const out = mkdtempSync(join(SCRATCH_ROOT, "rho-rollup-"));
    try {
      const outfile = join(out, "app.js");
      const bundle = await rollup({
        input: join(FIXTURE, "app.mjs"),
        plugins: [rhoRollupPlugin()],
      });
      await bundle.write({ format: "esm", file: outfile });
      await bundle.close();

      const run = spawnSync(process.execPath, [outfile], { encoding: "utf8" });
      assert.equal(run.status, 0, `the bundle failed:\n${run.stderr || run.stdout}`);
      assert.ok(run.stdout.startsWith("rho ready\n"), run.stdout);
      const mod = await import(pathToFileURL(outfile).href);
      assert.deepEqual(mod.results, {
        doubled: 42,
        hello: "rho:esbuild",
        summed: 55n,
        status: 24,
        viaDefault: 2.5,
        leaks: 0,
      });
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a broken .rho file is a rollup build error carrying the compiler's diagnostic", async () => {
    const out = mkdtempSync(join(SCRATCH_ROOT, "rho-rollup-broken-"));
    try {
      const outfile = join(out, "app.js");
      await assert.rejects(
        async () => {
          const bundle = await rollup({
            input: join(PACKAGE, "test", "fixture-broken", "app.mjs"),
            plugins: [rhoRollupPlugin()],
          });
          await bundle.write({ format: "esm", file: outfile });
        },
        (err) => {
          assert.match(String(err.message ?? err), /bad\.rho does not compile:/);
          assert.match(String(err.message ?? err), /undefined variable 'nope'/);
          return true;
        },
      );
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the README's wrapper block is the shipped wrapper file", () => {
    const readme = readFileSync(join(PACKAGE, "README.md"), "utf8");
    const block = [...readme.matchAll(/```js\n([\s\S]*?)\n```/g)].map((m) => m[1]).find((code) => code.includes("rhoRollupPlugin"));
    assert.ok(block, "the README no longer shows the Rollup wrapper — rewrite the check");
    const shipped = readFileSync(join(PACKAGE, "examples", "rollup-wrapper.mjs"), "utf8");
    assert.equal(`${block}\n`, shipped, "the README's wrapper block and examples/rollup-wrapper.mjs drifted apart");
  });
});
