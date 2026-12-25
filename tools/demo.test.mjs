/**
 * Integration pins for the demo tree under `demo/`.
 *
 * After the consolidation the directory holds exactly the integrations a
 * real host or runtime harness owns — nothing a std suite, an example or
 * an example project already pins:
 *
 * - `demo/interop/` — running rho from another runtime: a rho library
 *   called from JavaScript and TypeScript (`js-caller`, pinned by
 *   `tools/jscaller.test.mjs`), the host-binding demo with its recorded
 *   scene (`canvas-host`, pinned by `tools/canvas-demo.test.mjs`), and
 *   npm in both directions (`npm-interop`, whose offline third-party leg
 *   this file wires into the suite).
 * - `demo/electron/` — the desktop demo. The full proof is its own leg
 *   (`pnpm test:electron`, which skips cleanly without an Electron
 *   binary); the fast suite pins the half that needs no window: every
 *   built-in program and every new-surface probe compiles through the
 *   real toolchain, runs leak-free, answers its pinned value, and each
 *   probe's stdout matches its captured CLI answer byte for byte.
 *
 * This file also keeps the tree-wide formatter claim: every `.rho`
 * source under `demo/` is in canonical format.
 *
 * The residents that duplicated what the std suites, the examples tree
 * or an example project already pinned left with their duplicates: the
 * std-exercise drivers (every law lives in the std driver suites and
 * the examples tree now), the JSON showcase with its bench pair (the
 * std suite pins the unit; `tools/std-tests-core.test.mjs` carries the
 * number-law fuzz vs Node), and the INI CLI shell (the examples tree's
 * ini showcase shows the same parse-and-write story). The CSV and
 * lexer tools moved to `examples/projects/csvjson` and
 * `examples/projects/rholex`, pinned by `tools/csvjson.test.mjs` and
 * `tools/rholex.test.mjs`.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  formatResult,
  instantiateRho,
} from "../packages/compiler/dist/src/index.js";
import { diskResolver, stdScopes } from "./import-resolver.mjs";
import { ensureStdInstall } from "./std-install.mjs";

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const demoDir = join(rootDir, "demo");
const electronDir = join(demoDir, "electron");
const cliPath = join(rootDir, "packages", "cli", "dist", "cli.js");

// ------------------------------------------------------------- programs --

/**
 * The desktop demo's built-in programs and their pins — the same values
 * and lines the window's own harness pins in code (renderer/app.ts's
 * `DEMOS`); the Electron smoke asserts them through the app's Run path,
 * this leg through the plain toolchain. `value` is main()'s return,
 * `lines` the exact stdout lines (null when the program writes nothing —
 * its stdout pin is the empty stream).
 */
const PROGRAMS = [
  { file: "fibonacci.rho", value: 55, lines: [] },
  {
    file: "word-frequency.rho",
    value: 1,
    lines: ["#1 the × 4", "#2 fox × 2", "#3 quick × 1"],
  },
  { file: "simd-lanes.rho", value: 90, lines: [] },
  {
    file: "picture-ppm.rho",
    value: 203,
    lines: [
      "P6",
      "8 8",
      "255",
      "!!!,!'7!-B!3M!9X!?c!En!K!,',,-7,3B,9M,?X,Ec,Kn,Q!7-,73779B7?M7EX7Kc7Qn7W!B3,B97B?BBEMBKXBQcBWnB]!M9,M?7MEBMKMMQXMWcM]nMc!X?,XE7XKBXQMXWXX]cXcnXi!cE,cK7cQBcWMc]Xccccinco!nK,nQ7nWBn]MncXnicnonnu",
      "wrote 8x8 as a PPM: 203 bytes for the playground's canvas",
    ],
  },
];

async function runProgram(path, stdinBytes = null) {
  const project = compileProject(readFileSync(path, "utf8"), {
    path,
    resolve: diskResolver(),
    scopes: stdScopes(),
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed:\n${project.result.diagnostics.map((d) => d.message).join("\n")}`,
  );
  assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
  const stdout = { text: "" };
  let fed = false;
  const instance = await instantiateRho(
    project.result.wasm.slice(),
    (chunk, fd) => {
      if (fd === 1) stdout.text += chunk;
    },
    () => {
      if (!fed && stdinBytes !== null) {
        fed = true;
        return stdinBytes;
      }
      return null;
    },
  );
  const value = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  return { value, live, stdout: stdout.text };
}

describe("demo programs", () => {
  for (const { file, value, lines } of PROGRAMS) {
    it(`electron programs/${file}: compiles, answers its pin, leaks nothing`, async () => {
      const { value: got, live, stdout } = await runProgram(join(electronDir, "programs", file));
      assert.equal(got, value, "main()'s return value (the app's pinned result)");
      const want = lines.length > 0 ? lines.join("\n") + "\n" : "";
      assert.equal(stdout, want, "stdout lines (pinned in code)");
      assert.equal(live, 0, "__rho_live_objects() must be 0 after main()");
    });
  }

  it("every probe's stdout matches its captured CLI answer byte for byte", async () => {
    const probes = readdirSync(join(electronDir, "probes")).filter((name) =>
      name.endsWith(".rho"),
    );
    assert.ok(probes.length >= 4, `expected the probe set, got ${probes.length}`);
    for (const probe of probes) {
      const golden = readFileSync(
        join(electronDir, "probes", probe + ".stdout"),
        "utf8",
      );
      const { value, live, stdout } = await runProgram(join(electronDir, "probes", probe));
      assert.equal(value, 0, `${probe}: the probe's exit status`);
      assert.equal(stdout, golden, `${probe}: stdout vs the captured CLI answer`);
      assert.equal(live, 0, `${probe}: __rho_live_objects() must be 0 after main()`);
    }
  });

  it("every demo .rho source is formatter-clean", () => {
    // formatResult, not format: a plain `format(x) === x` holds also when
    // the printer REFUSED the file (unplaced comments make it return the
    // input untouched), which is exactly the drift this leg must catch —
    // a source `rho fmt --check demo` warns about. Every .rho file under
    // demo/ (interop, the desktop demo's programs, probes included) is
    // checked, so the tree-wide claim `rho fmt --check demo` makes stays
    // pinned here.
    const files = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (entry.name.endsWith(".rho")) files.push(p);
      }
    };
    walk(demoDir);
    assert.ok(files.length >= 10, `expected the demo tree, got ${files.length} files`);
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      const result = formatResult(source);
      assert.equal(
        result.unplacedComments,
        0,
        `${file}: ${result.unplacedComments} comment(s) the formatter cannot place`,
      );
      assert.equal(
        result.text,
        source,
        `${file} is not formatter-clean (rho fmt would rewrite it)`,
      );
    }
  });
});

// ------------------------------------------------- npm-interop, offline --

describe("npm-interop third-party leg (rho -> npm -> rho)", () => {
  it("the committed-tarball consumer run passes its own pinned suite", () => {
    // demo/interop/npm-interop/third-party/test.mjs runs the real
    // pipeline — npm install of the packed rho-source package from the
    // committed tarball (offline: nothing fetches), `rho fmt --check`,
    // `rho run` through the CLI with every output line pinned in the
    // suite's code, and the missing-install refusal. It is the npm leg
    // a suite can run anywhere; the b32 and words consumers need an
    // npm registry install and stay documented manual proofs (their
    // README carries the commands).
    const npm = spawnSync("npm", ["--version"], { encoding: "utf8" });
    if (npm.error || npm.status !== 0) {
      return; // skipped: no npm on PATH
    }
    ensureStdInstall(["std"]);
    const run = spawnSync(
      process.execPath,
      [join(demoDir, "interop", "npm-interop", "third-party", "test.mjs")],
      { encoding: "utf8", cwd: rootDir, timeout: 300_000 },
    );
    assert.equal(
      run.status,
      0,
      `the third-party leg must pass:\n${run.stdout}\n${run.stderr}`,
    );
    // The suite runs node:test standalone: the verdict is the exit
    // status — 0 only when every in-code check passed — and the run's
    // own report prints under a failing assertion.
  });
});
