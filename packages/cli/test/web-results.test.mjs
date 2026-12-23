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
import { readRhoAbi, rhoTsPrefix } from "@play-rho/compiler";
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

// ---------------------------------------------------------------------------
// The export Result's hostile-module doors — the security review's probes
// (item 88). The wrappers above drive modules the real compiler built, whose
// Result tag word is always exactly Ok (0) or Err (1); a module that LIES —
// the same-version foreign pair accepted risk 2 names — meets two doors in
// the wrapper before any payload moves: the span law (the pointer the module
// handed back must hold the whole object the shape's size names) and the tag
// law (the +8 word's high half carries exactly 0 or 1, any other word
// refused naming the export, an Error and never the RhoError carrier — the
// refusal reports the module, it is not a business failure). The probe loads
// hand-built bytes through the glue the real module generated: the bytes
// carry the version prologue the pair law reads and an export of the same
// signature, and its body returns a CONSTANT pointer into a data segment —
// the review's hand-built-module method (tools/reliability.test.mjs's
// builder shape, tools/boundary-fuzz.test.mjs's hostile-module laws).
// ---------------------------------------------------------------------------

/** LEB128 unsigned, for section sizes and vector lengths. */
function hostileLebu(n) {
  const out = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
}

/** LEB128 signed, for i32.const operands. */
function hostileLebs(n) {
  const out = [];
  for (;;) {
    const b = n & 0x7f;
    n >>= 7;
    const done = (n === 0 && (b & 0x40) === 0) || (n === -1 && (b & 0x40) !== 0);
    out.push(done ? b : b | 0x80);
    if (done) break;
  }
  return out;
}

const HOSTILE_OBJ_AT = 100;

/**
 * A hand-built module exporting `memory` (1 page) and `checkedDiv` of type
 * (i32, i32) -> i32 whose body returns the CONSTANT `resultPtr` — the probe
 * reads whatever the data segment holds through the glue's Result wrapper.
 * `tagWord` is the full word the object carries at +8 (the tag rides its
 * high half); the data segment places it at HOSTILE_OBJ_AT + 8. The
 * `rho_abi` custom section carries the version prologue the pair law reads.
 */
function buildHostileResultModule(tagWord, resultPtr) {
  const section = (id, contents) => [id, ...hostileLebu(contents.length), ...contents];
  const vec = (items) => [...hostileLebu(items.length), ...items.flat()];
  const name = (s) => [...hostileLebu(s.length), ...[...s].map((c) => c.charCodeAt(0))];
  const types = vec([
    [0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f], // (i32, i32) -> i32 — checkedDiv
    [0x60, 0x01, 0x7f, 0x00], // (i32) -> () — the rho_abi_free stub
  ]);
  const funcs = vec([[0x00], [0x01]]);
  const memories = vec([[0x00, 0x01]]); // one memory, min 1 page, no maximum
  const exports = vec([
    [...name("memory"), 0x02, 0x00],
    [...name("checkedDiv"), 0x00, 0x00],
    [...name("rho_abi_free"), 0x00, 0x01],
  ]);
  // checkedDiv: i32.const resultPtr; end.
  const body = [0x00, 0x41, ...hostileLebs(resultPtr), 0x0b];
  // rho_abi_free: a no-op — the honest-shaped control's Ok arm releases
  // through it; the lying-tag and span refusals fire before any release.
  const freeBody = [0x00, 0x0b];
  const code = vec([
    [...hostileLebu(body.length), ...body],
    [...hostileLebu(freeBody.length), ...freeBody],
  ]);
  const word = [tagWord & 0xff, (tagWord >>> 8) & 0xff, (tagWord >>> 16) & 0xff, (tagWord >>> 24) & 0xff];
  const dataSec = vec([[0x00, 0x41, ...hostileLebs(HOSTILE_OBJ_AT), 0x0b,
    ...hostileLebu(12), 0, 0, 0, 0, 0, 0, 0, 0, ...word]]);
  const parts = [
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, types),
    ...section(3, funcs),
    ...section(5, memories),
    ...section(7, exports),
    ...section(10, code),
    ...section(11, dataSec),
  ];
  // The rho_abi prologue the pair law reads (abi 1.0 / core 1.0 — the major
  // is the gate, the same minimal payload the iovec hostile probes carry).
  const prologue = [1, 0, 0, 0, 1, 0, 0, 0];
  const identity = [0x81, 4, 0, 0, 0, 0, 0]; // kind byte, fixed u32 length 2, two empty names
  parts.push(...section(0, [...name("rho_abi"), ...prologue, ...identity]));
  return new Uint8Array(parts);
}

describe("web results: the export Result's hostile-module doors (the security review's probes)", () => {
  /** Build `source` with --web into `dir`; returns the wasm bytes and glue module. */
  async function buildGlue(dir, source) {
    const rhoFile = join(dir, "mod.rho");
    writeFileSync(rhoFile, source);
    const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"), "--web");
    assert.equal(build.status, 0, build.stderr);
    return {
      wasm: readFileSync(join(dir, "mod.wasm")),
      glue: await import(pathToFileURL(join(dir, "mod.js"))),
      abi: readRhoAbi(readFileSync(join(dir, "mod.wasm"))),
    };
  }

  it("the tag law refuses a lying Result tag naming the export, and it is not the RhoError carrier", async () => {
    await inScratch(async (dir) => {
      const { glue, abi } = await buildGlue(dir, [
        "pub fn checkedDiv(a: i32, b: i32) -> Result[i32, string] {",
        '  if b == 0 { Err("division by zero") } else { Ok(a / b) }',
        "}",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"));
      const ModRhoError = glue.ModRhoError;
      // The control: a tag word of 0 IS the Ok arm — the honest-shaped
      // object crosses, the door only refuses lies.
      const ok = await glue.loadMod(buildHostileResultModule(0, HOSTILE_OBJ_AT));
      assert.equal(ok.checkedDiv(1, 0), 0, "a tag-0 object answers the Ok arm's slot");
      // The lies: tags 2, 7 and the full-high-half 0xffff — every word that
      // is not 0 or 1 refuses, an Error naming the export, never the
      // carrier a business Err rides.
      for (const tag of [2, 7, 0xffff]) {
        const m = await glue.loadMod(buildHostileResultModule(tag << 16, HOSTILE_OBJ_AT));
        let outcome;
        let threw = false;
        try {
          m.checkedDiv(1, 0);
        } catch (e) {
          threw = true;
          outcome = e;
        }
        assert.ok(threw, `tag ${tag}: the lying module must be refused`);
        assert.ok(!(outcome instanceof ModRhoError), `tag ${tag}: the refusal is not the business carrier`);
        assert.equal(
          outcome.constructor.name,
          "Error",
          `tag ${tag}: the refusal reports the module`,
        );
        assert.equal(
          outcome.message,
          `rho Result: variant tag ${tag} is outside the declared set (0 Ok, 1 Err) — refused at export 'checkedDiv'`,
          `tag ${tag}: message`,
        );
      }
      assert.equal(abi.exports.find((e) => e.name === "checkedDiv").result.kind, "result");
    });
  });

  it("the span law refuses a Result pointer past the memory before the tag reads", async () => {
    await inScratch(async (dir) => {
      const { glue, abi } = await buildGlue(dir, [
        "pub fn checkedDiv(a: i32, b: i32) -> Result[i32, string] {",
        '  if b == 0 { Err("division by zero") } else { Ok(a / b) }',
        "}",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"));
      const shapeSize = abi.exports.find((e) => e.name === "checkedDiv").result.size;
      assert.ok(shapeSize > 0, "the section records the shape's size");
      const m = await glue.loadMod(buildHostileResultModule(0, 65530));
      let outcome;
      let threw = false;
      try {
        m.checkedDiv(1, 0);
      } catch (e) {
        threw = true;
        outcome = e;
      }
      assert.ok(threw, "the pointer past the memory must refuse");
      assert.equal(
        outcome.constructor.name,
        "Error",
        "the span refusal reports the module",
      );
      assert.equal(
        outcome.message,
        `rho boundary read refused: checkedDiv: the returned Result object at 65530 names the span [65530, ${65530 + shapeSize}) past the linear memory's 65536 bytes`,
        JSON.stringify(outcome.message),
      );
    });
  });

  it("the value mode's door refuses the same lies the same way", async () => {
    await inScratch(async (dir) => {
      const build = buildWebProject(dir, RESULTS_TOML, RESULTS_SOURCE);
      assert.equal(build.status, 0, build.stderr);
      const glue = await import(pathToFileURL(join(dir, "out.js")));
      // The control: the honest-shaped object answers the value union.
      const okApp = await glue.loadOut(buildHostileResultModule(0, HOSTILE_OBJ_AT));
      assert.deepEqual(okApp.checkedDiv(1, 0), { ok: true, value: 0 }, "a tag-0 object answers the Ok arm");
      // The lie: the same refusal the default mode answers, still not the
      // carrier.
      const m = await glue.loadOut(buildHostileResultModule(2 << 16, HOSTILE_OBJ_AT));
      let outcome;
      let threw = false;
      try {
        m.checkedDiv(1, 0);
      } catch (e) {
        threw = true;
        outcome = e;
      }
      assert.ok(threw, "the lying module must be refused under the value mode too");
      assert.ok(!(outcome instanceof glue.OutRhoError), "the refusal is not the business carrier");
      assert.equal(
        outcome.message,
        "rho Result: variant tag 2 is outside the declared set (0 Ok, 1 Err) — refused at export 'checkedDiv'",
        JSON.stringify(outcome.message),
      );
    });
  });
});
