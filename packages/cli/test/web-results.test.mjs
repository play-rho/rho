/**
 * Black-box tests of the `[web.results]` per-export Result mode: a named
 * export's `Result` answers the value union
 * `{ ok: true, value } | { ok: false, error }` on the JavaScript boundary
 * instead of throwing the `RhoError` on the Err tag. An expected failure (a
 * business Err in a hot loop) reads as a value; the boundary's own TypeError
 * (a caller mistake, thrown before the module runs) stays on the throw
 * channel — the two distinguishable by `instanceof` without parsing a
 * message. The Err arm rides the same `RhoError` carrier either way
 * (`error.payload` is the converted Err value), so the arm's shape does not
 * depend on the mode; an export without the table's key keeps the default
 * throw law. The configuration is strict: a key naming an export whose
 * result is not a Result, an unknown export, or a mode other than "value"
 * refuses the build by name.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { rhoTsPrefix } from "@play-rho/compiler";
import { SCRATCH_ROOT } from "./scratch-root.mjs";

const CLI = new URL("../dist/cli.js", import.meta.url).pathname;

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run the CLI from a working directory (project mode finds rho.toml from there). */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-web-results-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Build a project (rho.toml + src/main.rho) with --web in `dir`; project
 * mode is where the manifest's per-export `[web.results]` table lives.
 */
function buildWebProject(dir, toml, source) {
  writeFileSync(join(dir, "rho.toml"), toml);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "main.rho"), source);
  const build = rhoIn(dir, "build", "-o", "out.wasm", "--web");
  return build;
}

/** Load a project build's glue and module (out.js / out.wasm beside rho.toml). */
async function loadProjectGlue(dir, loadOptions) {
  const glue = await import(pathToFileURL(join(dir, "out.js")));
  return {
    mod: glue,
    app: await glue[`load${rhoTsPrefix("out")}`](readFileSync(join(dir, "out.wasm")), loadOptions),
    dts: readFileSync(join(dir, "out.d.ts"), "utf8"),
  };
}

const RESULTS_TOML = [
  "[package]",
  'name = "results"',
  'version = "0.1.0"',
  "",
  "[web.results]",
  'checkedDiv = "value"',
  "",
].join("\n");

const RESULTS_SOURCE = [
  "pub enum MathErr { Overflow, Negative(string) }",
  "pub fn checkedDiv(a: i32, b: i32) -> Result[i32, MathErr] {",
  "  if b == 0 {",
  '    Err(MathErr.Negative("division by zero"))',
  "  } else if a == -1 && b == -1 {",
  "    Err(MathErr.Overflow)",
  "  } else {",
  "    Ok(a / b)",
  "  }",
  "}",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

describe("web results: the [web.results] value mode", () => {
  it("a value-mode export answers both arms: the Ok value and the Err carrier", async () => {
    await inScratch(async (dir) => {
      const build = buildWebProject(dir, RESULTS_TOML, RESULTS_SOURCE);
      assert.equal(build.status, 0, build.stderr);
      const { mod, app } = await loadProjectGlue(dir, {});
      const ok = app.checkedDiv(84, 2);
      assert.deepEqual(ok, { ok: true, value: 42 }, JSON.stringify(ok));
      const miss = app.checkedDiv(1, 0);
      assert.equal(miss.ok, false, "the business failure answers, not throws");
      assert.ok(miss.error instanceof mod.OutRhoError, "the Err arm rides the RhoError carrier");
      assert.equal(miss.error.name, "RhoError");
      assert.deepEqual(miss.error.payload, { tag: "Negative", f0: "division by zero" });
      const overflow = app.checkedDiv(-1, -1);
      assert.equal(overflow.ok, false);
      assert.equal(overflow.error.payload, "Overflow", "a payload-less variant carries its name");
      assert.equal(app.liveObjects(), 0, "both arms released the result object");
    });
  });

  it("a caller mistake still throws TypeError: the channels distinguish without parsing a message", async () => {
    await inScratch(async (dir) => {
      const build = buildWebProject(dir, RESULTS_TOML, RESULTS_SOURCE);
      assert.equal(build.status, 0, build.stderr);
      const { app } = await loadProjectGlue(dir, {});
      // The business failure is a VALUE on the union's shape; the caller
      // mistake is a THROW of TypeError — instanceof tells them apart, no
      // message parsing anywhere.
      const miss = app.checkedDiv(1, 0);
      assert.notEqual(miss instanceof TypeError, true);
      assert.throws(() => app.checkedDiv("one", 2), TypeError);
      assert.throws(() => app.checkedDiv(1), TypeError);
    });
  });

  it("an export without the key keeps the throw law", async () => {
    await inScratch(async (dir) => {
      // `other` names nothing in this module: the strict configuration
      // refuses by name before any glue is written.
      const toml = RESULTS_TOML.replace('checkedDiv = "value"', 'other = "value"');
      const build = buildWebProject(dir, toml, RESULTS_SOURCE);
      assert.equal(build.status, 1, build.stderr);
      assert.match(build.stderr, /web\.results\.other/, build.stderr);
      assert.match(build.stderr, /no exported function 'other'/, build.stderr);
    });
    await inScratch(async (dir) => {
      // A key naming an export with no Err arm refuses too: there is no
      // Err for the value mode to answer.
      const source = [
        "pub fn add(a: i32, b: i32) -> i32 { a + b }",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n");
      const badToml = [
        "[package]",
        'name = "results"',
        'version = "0.1.0"',
        "",
        "[web.results]",
        'add = "value"',
        "",
      ].join("\n");
      const build = buildWebProject(dir, badToml, source);
      assert.equal(build.status, 1, build.stderr);
      assert.match(build.stderr, /web\.results\.add/, build.stderr);
      assert.match(build.stderr, /not a Result/, build.stderr);
    });
    await inScratch(async (dir) => {
      // The default law holds on an export the table does not name: the
      // Err throws the RhoError, exactly the shape the mode replaces.
      const source = [
        "pub fn maybe(x: i32) -> Result[i32, string] {",
        '  if x < 0 { Err("negative") } else { Ok(x) }',
        "}",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n");
      const plainToml = ["[package]", 'name = "results"', 'version = "0.1.0"', ""].join("\n");
      const build = buildWebProject(dir, plainToml, source);
      assert.equal(build.status, 0, build.stderr);
      const { mod, app } = await loadProjectGlue(dir, {});
      assert.equal(app.maybe(3), 3, "the Ok arm keeps the bare value");
      assert.throws(() => app.maybe(-1), (e) => e instanceof mod.OutRhoError && e.payload === "negative");
    });
  });

  it("the declarations carry the union, both arms spelled", async () => {
    await inScratch(async (dir) => {
      const build = buildWebProject(dir, RESULTS_TOML, RESULTS_SOURCE);
      assert.equal(build.status, 0, build.stderr);
      const { dts } = await loadProjectGlue(dir, {});
      assert.match(
        dts,
        /checkedDiv\(a: number, b: number\): \{ ok: true, value: number \} \| \{ ok: false, error: OutRhoError<OutMathErr> \};/,
        JSON.stringify(dts),
      );
      assert.match(dts, /\[web\.results\] "value" mode/, "the doc names the mode's law");
    });
  });

  it("a mode other than value refuses at the manifest", async () => {
    await inScratch(async (dir) => {
      const badToml = [
        "[package]",
        'name = "results"',
        'version = "0.1.0"',
        "",
        "[web.results]",
        'checkedDiv = "union"',
        "",
      ].join("\n");
      const build = buildWebProject(dir, badToml, RESULTS_SOURCE);
      assert.equal(build.status, 1);
      assert.match(build.stderr, /use "value"/, build.stderr);
    });
  });
});

// The mode composes with the `throws` extern groups: a rho export that
// forwards a throwing extern's Result answers the SAME union, and the
// caught exception's facts ride the Err payload — the JS caller reads the
// host TypeError's constructor name from `error.payload.name` while its own
// caller mistakes throw, the two channels apart without parsing a message.
const THROWS_TOML = [
  "[package]",
  'name = "results"',
  'version = "0.1.0"',
  "",
  "[web.results]",
  'tryParse = "value"',
  "",
].join("\n");

const THROWS_SOURCE = [
  'extern "dom" throws fn hostParse(s: string) -> i32;',
  "pub fn tryParse(s: string) -> Result[i32, JsError] {",
  '  let n = hostParse(s)?;',
  "  Ok(n)",
  "}",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

describe("web results: the value mode over a throws extern", () => {
  it("the caught host TypeError rides the Err payload; a caller mistake still throws", async () => {
    await inScratch(async (dir) => {
      const build = buildWebProject(dir, THROWS_TOML, THROWS_SOURCE);
      assert.equal(build.status, 0, build.stderr);
      const { mod, app } = await loadProjectGlue(dir, {
        imports: {
          dom: {
            hostParse: (s) => {
              if (s === "boom") throw new TypeError("bad input: " + s);
              return s.length;
            },
          },
        },
      });
      const ok = app.tryParse("hi");
      assert.deepEqual(ok, { ok: true, value: 2 }, JSON.stringify(ok));
      const miss = app.tryParse("boom");
      assert.equal(miss.ok, false);
      assert.ok(miss.error instanceof mod.OutRhoError);
      assert.equal(miss.error.payload.name, "TypeError", "the host exception's constructor name");
      assert.equal(miss.error.payload.message, "bad input: boom");
      assert.throws(() => app.tryParse(42), TypeError, "the caller mistake stays a throw");
      assert.equal(app.liveObjects(), 0, "the caught Err's tree released cleanly");
    });
  });
});
