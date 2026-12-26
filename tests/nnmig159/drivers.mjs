/**
 * The nnmig159 lane's CLI acceptance leg: the three nn api drivers
 * (packages/std/tests/nn_api.rho, nn_scale_api.rho, nn_train.rho — the
 * sources tools/std-tests-nn.test.mjs pins against exact lines and
 * tools/capabilities.test.mjs runs under both builds) run through the
 * BUILT CLI under the default build and the features=[] spell
 * ([profiles.nosimd]), plus the lane's bit-law probe under both builds.
 *
 * The tree commits no driver text of its own: the runner copies the
 * drivers in fresh at every run (tests/nnmig159/run is gitignored), so
 * nothing can drift from the std tree the pins live in. A driver passes
 * `rho test` when its run exits 0 — leak-checked by the CLI's own law —
 * and the probe passes when every bitwise comparison in it held. Usage:
 *
 *   pnpm build && node tests/nnmig159/drivers.mjs
 */

import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(HERE, "..", "..");
const CLI = join(REPO, "packages", "cli", "dist", "cli.js");
const STD_TESTS = join(REPO, "packages", "std", "tests");

const DRIVERS = ["nn_api.rho", "nn_scale_api.rho", "nn_train.rho"];
const PROFILES = [undefined, "nosimd"];

function cli(args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 600000,
  });
  if (proc.status !== 0) {
    throw new Error(
      `rho ${args.join(" ")} exited ${proc.status}:\n${(proc.stdout ?? "") + (proc.stderr ?? "")}`,
    );
  }
  return proc.stdout;
}

const runDir = join(HERE, "run");
rmSync(runDir, { recursive: true, force: true });
mkdirSync(runDir, { recursive: true });
for (const driver of DRIVERS) {
  copyFileSync(join(STD_TESTS, driver), join(runDir, driver.replace(/\.rho$/, ".test.rho")));
}

let ok = true;
for (const profile of PROFILES) {
  const name = profile === undefined ? "default build" : `features=[] (${profile})`;
  const out = cli(profile === undefined ? ["test", "tests/nnmig159/run"] : ["test", "tests/nnmig159/run", "--profile", profile]);
  const passed = (out.match(/✔/g) ?? []).length;
  const failed = (out.match(/✘/g) ?? []).length;
  console.log(`drivers ${name}: ${passed} passed, ${failed} failed`);
  if (failed > 0 || passed !== DRIVERS.length) ok = false;
}

for (const profile of PROFILES) {
  const name = profile === undefined ? "default build" : `features=[] (${profile})`;
  const args = ["test", "tests/nnmig159/probes"];
  if (profile !== undefined) args.push("--profile", profile);
  const out = cli(args);
  const failed = (out.match(/✘/g) ?? []).length;
  console.log(`bit-law probe ${name}: ${failed} failed`);
  if (failed > 0) ok = false;
}

if (!ok) process.exit(1);
console.log("nnmig159 CLI leg: green under both builds");
