/**
 * Black-box tests of `rho build --web` over the extern boundary's new cells:
 * the OPTIONAL externs (`extern "ns" optional fn …;`) and the composite and
 * typed-array parameters a host function receives. An optional extern
 * contributes no wasm import — the module instantiates on a host that binds
 * none of its group, the glue writes the pairs `options.imports` covers into
 * the module's exported `rho_optional` table (through the runtime's bridge,
 * since a JS function is not itself a funcref), and a call to a slot nothing
 * bound traps naming the extern. A rich parameter arrives DECODED: a struct
 * a plain object, an enum the tagged object, an Option its inner or null, a
 * typed scalar array the exact class as a VIEW over module memory (the
 * borrow law — the convenience layer's typedExternImports is the copy half;
 * this is the view half of view-or-copy). The declarations spell an optional
 * extern's property optional and the composite shapes through their records.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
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
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-web-externs-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Build `source` with --web (+ --dts) into `dir`, then import the glue. */
async function buildAndLoad(dir, source, loadOptions) {
  const rhoFile = join(dir, "mod.rho");
  writeFileSync(rhoFile, source);
  const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"), "--web", "--dts");
  assert.equal(build.status, 0, `build failed: ${build.stderr}`);
  const glue = await import(pathToFileURL(join(dir, "mod.js")));
  const wasm = readFileSync(join(dir, "mod.wasm"));
  const dts = readFileSync(join(dir, "mod.d.ts"), "utf8");
  return { app: await glue.loadMod(wasm, loadOptions), dts, mod: glue };
}

const OPTIONAL_SOURCE = [
  'extern "env" optional fn bonus(x: i32) -> i32;',
  // The web glue's surface carries the declared pub fns (main is the
  // process entry, not a callable), so the probe reads through `run`.
  "pub fn run() -> i32 {",
  '  if externBound("env", "bonus") { bonus(7) } else { 41 }',
  "}",
  "",
].join("\n");

describe("web glue: optional externs", () => {
  it("a host that binds none of the group instantiates and takes the externBound fallback", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, OPTIONAL_SOURCE, {});
      assert.equal(app.run(), 41, "externBound answered false; the rho fallback ran");
    });
  });

  it("the loader binds a provided pair into the rho_optional table", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, OPTIONAL_SOURCE, {
        imports: { env: { bonus: (x) => x * 6 } },
      });
      assert.equal(app.run(), 42, "the bound slot answered the real host function");
    });
  });

  it("the declarations mark the optional extern's property optional", async () => {
    await inScratch(async (dir) => {
      const { dts } = await buildAndLoad(dir, OPTIONAL_SOURCE, {});
      assert.match(dts, /"bonus"\?\(x: number\): number;/, JSON.stringify(dts));
      assert.match(dts, /OPTIONAL extern/i, "the header names the optional law");
    });
  });
});

const COMPOSITE_SOURCE = [
  "pub struct Point { x: i32, y: i32, label: string }",
  "pub enum Shape { Unit, Boxed(Point) }",
  'extern "env" fn probe(p: Point, s: Shape, o: Option[Point], xs: Array[i32]) -> i32;',
  "pub fn run() -> i32 {",
  "  let none: Option[Point] = None;",
  "  probe(",
  '    Point { x: 3, y: 4, label: "hi" },',
  '    Shape.Boxed(Point { x: 5, y: 6, label: "in" }),',
  "    none,",
  "    [10, 20, 30],",
  "  )",
  "}",
  "",
].join("\n");

describe("web glue: composite and typed-array extern parameters", () => {
  it("a host function receives the decoded struct, enum, Option and an Int32Array view", async () => {
    await inScratch(async (dir) => {
      const seen = {};
      const { app } = await buildAndLoad(dir, COMPOSITE_SOURCE, {
        imports: {
          env: {
            probe: (p, s, o, xs) => {
              seen.point = p;
              seen.shape = s;
              seen.opt = o;
              seen.isArray = xs instanceof Int32Array;
              // The view reads module memory live: the values are the
              // module's own slots, not a copy — and the view's buffer is
              // the module's linear memory (pages of 64 KiB), not a fresh
              // JS-owned copy.
              seen.elems = [xs[0], xs[1], xs[2]];
              seen.pageBacked = xs.buffer.byteLength >= 65536;
              return 1;
            },
          },
        },
      });
      assert.equal(app.run(), 1);
      assert.deepEqual(seen.point, { x: 3, y: 4, label: "hi" });
      assert.deepEqual(seen.shape, { tag: "Boxed", f0: { x: 5, y: 6, label: "in" } });
      assert.equal(seen.opt, null, "None reads as null");
      assert.equal(seen.isArray, true, "the typed array crosses as the exact class");
      assert.equal(seen.pageBacked, true, "the view is over module memory, not a copy");
      assert.deepEqual(seen.elems, [10, 20, 30]);
      assert.equal(app.liveObjects(), 0, "the borrow released cleanly");
    });
  });

  it("a Some Option decodes to the inner value", async () => {
    await inScratch(async (dir) => {
      const source = COMPOSITE_SOURCE.replace(
        "    none,",
        "    Some(Point { x: 7, y: 8, label: \"opt\" }),",
      );
      let opt;
      const { app } = await buildAndLoad(dir, source, {
        imports: { env: { probe: (_p, _s, o, _xs) => { opt = o; return 2; } } },
      });
      assert.equal(app.run(), 2);
      assert.deepEqual(opt, { x: 7, y: 8, label: "opt" });
      assert.equal(app.liveObjects(), 0);
    });
  });

  it("the declarations spell the composite shapes and the typed-array union", async () => {
    await inScratch(async (dir) => {
      const { dts } = await buildAndLoad(dir, COMPOSITE_SOURCE, {
        imports: { env: { probe: () => 0 } },
      });
      assert.match(dts, /export interface ModPoint \{/, "the struct declares once, named");
      assert.match(dts, /label: string/);
      assert.match(dts, /"probe"\(p: ModPoint, s: ModShape, o: ModPoint \| null, xs: number\[\] \| Int32Array\): number;/, JSON.stringify(dts));
    });
  });
});
