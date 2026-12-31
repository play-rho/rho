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

// The `throws` extern groups (`extern "ns" throws fn ...;`): the boundary's
// catch law. A host exception does not end the rho call — the generated
// wrapper catches it and answers the extern's own `Result[T, JsError]`
// (the checker wrapped the declared return; `JsError { name, message }`
// carries the exception's constructor name and message text). A group
// without the mark keeps the default law: the exception propagates.

const THROWS_SOURCE = [
  'extern "dom" throws fn parse(s: string) -> i32;',
  'extern "dom" fn raw(s: string) -> i32;',
  "pub fn run(x: i32) -> string {",
  "  let r = parse(\"boom\");",
  "  match r {",
  "    Ok(v) => \"ok\",",
  "    Err(e) => e.name + \"|\" + e.message,",
  "  }",
  "}",
  "pub fn rawCall(x: i32) -> i32 { raw(\"x\") }",
  "",
].join("\n");

describe("web glue: throws externs (the boundary catch law)", () => {
  it("a throwing host is caught into the Result with its name and message", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, THROWS_SOURCE, {
        imports: {
          dom: {
            parse: (s) => {
              throw new TypeError("bad input: " + s);
            },
            raw: () => 1,
          },
        },
      });
      // The Err arm carries BOTH facts readable in rho: the constructor
      // name ("TypeError") and the message text — a host TypeError and any
      // other failure are distinguishable without parsing anything else.
      assert.equal(app.run(1), "TypeError|bad input: boom");
      assert.equal(app.liveObjects(), 0, "the caught Err's tree released cleanly");
    });
  });

  it("the Ok arm crosses wrapped: the host's plain answer reaches rho", async () => {
    await inScratch(async (dir) => {
      const source = [
        'extern "dom" throws fn parse(s: string) -> i32;',
        "pub fn run(x: i32) -> i32 {",
        "  match parse(\"hi\") {",
        "    Ok(v) => v,",
        "    Err(_) => -1,",
        "  }",
        "}",
        "",
      ].join("\n");
      writeFileSync(join(dir, "mod.rho"), source);
      const build = rho("build", join(dir, "mod.rho"), "-o", join(dir, "mod.wasm"), "--web", "--dts");
      assert.equal(build.status, 0, build.stderr);
      const glue = await import(pathToFileURL(join(dir, "mod.js")));
      const app = await glue.loadMod(readFileSync(join(dir, "mod.wasm")), {
        imports: { dom: { parse: (s) => s.length } },
      });
      assert.equal(app.run(1), 2, "the Ok arm carried the host's answer");
      assert.equal(app.liveObjects(), 0);
    });
  });

  it("a group without the mark keeps the default law: the exception propagates", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, THROWS_SOURCE, {
        imports: {
          dom: {
            parse: () => 0,
            raw: () => {
              throw new RangeError("raw exploded");
            },
          },
        },
      });
      assert.throws(() => app.rawCall(1), /raw exploded/, "the unmarked extern's throw is not caught");
    });
  });

  it("the declarations spell the Ok arm, the JsError shape and the catch law", async () => {
    await inScratch(async (dir) => {
      const { dts } = await buildAndLoad(dir, THROWS_SOURCE, {
        imports: { dom: { parse: () => 0, raw: () => 0 } },
      });
      // The imports interface spells the plain Ok arm (the host answers the
      // value; the boundary catches) and the JsError interface declares.
      assert.match(dts, /"parse"\(s: string\): number;/, JSON.stringify(dts));
      assert.match(dts, /export interface ModJsError \{/, "the caught exception's shape declares");
      assert.match(dts, /name: string;/);
      assert.match(dts, /message: string;/);
      assert.match(dts, /THROWS extern/i, "the header names the catch law");
    });
  });

  it("the double wrap refuses by name through the CLI (E0309)", async () => {
    await inScratch(async (dir) => {
      const source = 'extern "dom" throws fn parse(s: string) -> Result[i32, string];\nfn main() -> i32 { 0 }\n';
      writeFileSync(join(dir, "mod.rho"), source);
      const build = rho("build", join(dir, "mod.rho"), "-o", join(dir, "mod.wasm"));
      assert.equal(build.status, 1);
      assert.match(build.stderr, /E0309/, JSON.stringify(build.stderr));
      assert.match(build.stderr, /wrapped twice/);
    });
  });
});
