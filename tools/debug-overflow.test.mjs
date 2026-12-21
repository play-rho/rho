import { describe, it } from "node:test";
import { repoDependencyTable } from "./package-catalog.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname as posixDirname, join, resolve } from "node:path";
import { run } from "../packages/compiler/dist/src/index.js";

const TESTS_DIR = fileURLToPath(new URL("../tests/language/", import.meta.url));
const STD_DIR = fileURLToPath(new URL("../std/", import.meta.url)).replace(/[/\\]+$/, "");

/**
 * The debug-build overflow law end to end, through `run()` — the same entry
 * `rho run` drives: with `debug = true` (the manifest flag that already
 * keeps `debug_assert`) every source-level `+`, `-` and `*` on i32/i64
 * traps on overflow with a located record — `integer overflow at
 * <file>:<line>:<col>`, the division fault's shape — while the release
 * build of the SAME program wraps silently to the pinned values. The
 * release-only half of the law (the exact wrapped values at every
 * boundary) is the std/test suite the language-tests leg runs
 * (tests/language/int-wrap.test.rho).
 *
 * Expectations live in the code, never in comments; the compared string is
 * the run's own one-line failure report, the words `rho run` prints.
 */

const WRAP_PROGRAM = readFileSync(join(TESTS_DIR, "int-wrap.test.rho"), "utf8");
const WRAP_PROGRAM_PATH = join(TESTS_DIR, "int-wrap.test.rho");

describe("debug builds trap on integer overflow (release wraps)", () => {
  const resolveImport = (path, importingFile) => {
    try {
      return readFileSync(resolve(posixDirname(importingFile), path), "utf8");
    } catch {
      return null;
    }
  };

  it("2147483647 + 1 wraps in release and traps at its site in debug", async () => {
    const source = `fn main() -> i32 {
  let big = 2147483647;
  big + 1
}`;
    const release = await run(source, { path: "wrap.rho" });
    assert.equal(release.ok, true);
    assert.equal(release.value, -2147483648, "the release wrap is the wasm contract");
    const debug = await run(source, { path: "wrap.rho", build: { debug: true } });
    assert.equal(debug.ok, false);
    assert.equal(debug.error, "integer overflow at wrap.rho:3:3");
  });

  it("an i64 mul overflow traps with the wide operands' site in debug", async () => {
    const source = `fn main() -> i64 {
  let a: i64 = -9223372036854775807i64 - 1;
  let b: i64 = 0i64 - 1i64;
  a * b
}`;
    const release = await run(source, { path: "wrap64.rho" });
    assert.equal(release.ok, true);
    assert.equal(release.value, -9223372036854775807n - 1n, "MIN * -1 wraps to MIN in release");
    const debug = await run(source, { path: "wrap64.rho", build: { debug: true } });
    assert.equal(debug.ok, false);
    assert.equal(debug.error, "integer overflow at wrap64.rho:4:3");
  });

  it("the wrap suite: release passes by value; the debug build traps at its first wrap-computing check", async () => {
    // The release build is the language-tests leg's own run (the suite's
    // checks hold the wrapped values). The debug build of the SAME suite
    // stops at the first check that COMPUTES a wrap — the law applies to
    // the suite's own arithmetic too: a wrap-pinning suite is a release
    // artifact, and the debug build names the exact check and operator.
    const runOpts = {
      path: WRAP_PROGRAM_PATH,
      resolve: resolveImport,
      scopes: [{ dir: TESTS_DIR.replace(/[/\\]+$/, ""), dependencies: repoDependencyTable() }],
    };
    const release = await run(WRAP_PROGRAM, runOpts);
    assert.equal(release.ok, true, `release: ${release.error ?? release.stdout}`);
    const debug = await run(WRAP_PROGRAM, { ...runOpts, build: { debug: true } });
    assert.equal(debug.ok, false);
    const firstWrapLine = WRAP_PROGRAM.split("\n").findIndex((line) => line.includes("max + 1")) + 1;
    // The column is the wrapped binary expression's own start in the
    // reformatted fixture: the trap names `…, max + 1);` from its first
    // character.
    const wrapCol = WRAP_PROGRAM.split("\n")[firstWrapLine - 1].indexOf("max + 1") + 1;
    assert.equal(debug.error, `integer overflow at ${WRAP_PROGRAM_PATH}:${firstWrapLine}:${wrapCol}`);
  });
});
