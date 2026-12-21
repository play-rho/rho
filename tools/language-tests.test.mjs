import { describe, it } from "node:test";
import { repoDependencyTable } from "./package-catalog.mjs";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname as posixDirname } from "node:path";
import { compileProject, format, instantiateRho, rhoClockGroupFor } from "../packages/compiler/dist/src/index.js";

const TESTS_DIR = fileURLToPath(new URL("../tests/language/", import.meta.url));
const STD_DIR = fileURLToPath(new URL("../std/", import.meta.url));

/**
 * `tests/language/*.test.rho` — ordinary rho programs whose `std/test` checks
 * pin language laws through the real pipeline (compile, run, leak check),
 * beside the example pins the `tests/examples/` leg carries. This leg is
 * their fast-suite wiring — the same files `rho test tests/language` runs —
 * compiled here with the builtin `std` dependency and held to three laws:
 * every check passes (a suite's `main` answers `test.exitCode`, 0 only
 * when every check passed), the run leaks nothing, and the source is in
 * canonical format. Expectations live in the code, never in a comment.
 */

function listTestFiles(dir) {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".test.rho"))
    .sort();
}

/**
 * The disk resolver the CLI compiles with: an import path as written,
 * resolved against the importing file's directory; null when unread.
 */
function resolveImport(path, importingFile) {
  try {
    return readFileSync(resolve(posixDirname(importingFile), path), "utf8");
  } catch {
    return null;
  }
}

async function runSuite(file) {
  const source = readFileSync(join(TESTS_DIR, file), "utf8");
  // The scope dir must spell the importing file's directory exactly as its
  // display path does — no trailing slash, or the `std` route never matches.
  const suiteDir = TESTS_DIR.replace(/[/\\]+$/, "");
  const compiled = compileProject(source, {
    path: join(TESTS_DIR, file),
    resolve: resolveImport,
    scopes: [{ dir: suiteDir, dependencies: repoDependencyTable() }],
    dependencyUnits: ["test"],
  });
  assert.equal(
    compiled.result.ok,
    true,
    `compile failed:\n${compiled.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  // The host plays the CLI here: the built-in rho_clock group binds when a
  // suite declares the clock externs, stdin reads end of input, and stdout
  // goes nowhere — the suites print their own lines.
  const clock = rhoClockGroupFor(compiled.result.wasm);
  const opts = clock === undefined ? undefined : { imports: clock };
  const instance = await instantiateRho(compiled.result.wasm.slice(), () => {}, () => null, opts);
  const result = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  return { source, result, live };
}

describe("language test suites (tests/language/*.test.rho)", () => {
  const files = listTestFiles(TESTS_DIR);

  it("has the law suites to run", () => {
    assert.ok(files.length >= 2, `expected the language-law suites, found ${files.length}`);
  });

  for (const file of files) {
    it(`${file}: every check passes, leaks nothing, is formatter-clean`, async () => {
      const { source, result, live } = await runSuite(file);
      assert.equal(result, 0, `${file}: test.exitCode must be 0 — a check failed`);
      assert.equal(live, 0, "__rho_live_objects() must be 0 after main() returns");
      assert.equal(
        format(source),
        source,
        `${file}: test suites must be in canonical format`,
      );
    });
  }
});
