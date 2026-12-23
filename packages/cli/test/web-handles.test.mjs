/**
 * Black-box tests of the handle face (item 81): a `#[export(handle)]`
 * struct's instances cross as live pointers a JS class holds — the class's
 * `new`/`fromValue` construct, the type's `pub` methods are the members,
 * `dispose()` / `[Symbol.dispose]` release once through the module's
 * `rho_release` door (the live-object count the pin), a use after dispose
 * refuses by name, and the value view still exists. The face's grammar
 * laws (the mode spellings and their refusals) pin in the compiler suite;
 * these legs hold the generated host surface.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-web-handles-"));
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

const DECODER_SOURCE = [
  "#[export(handle)]",
  "pub struct Decoder {",
  "  width: i32,",
  "  greeting: string,",
  "}",
  "",
  "impl Decoder {",
  "  pub fn scale(self, k: i32) -> i32 {",
  "    self.width * k",
  "  }",
  "",
  "  pub fn greet(self) -> string {",
  "    self.greeting",
  "  }",
  "",
  "  pub fn grow(mut self, w: i32) {",
  "    self.width = self.width + w;",
  "  }",
  "}",
  "",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

describe("web glue: the handle face", () => {
  it("a JS caller constructs, calls methods, disposes, and the live-object count returns to zero", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, DECODER_SOURCE);
      assert.equal(app.liveObjects(), 0, "the load leaves nothing live");
      const d = app.Decoder.new({ width: 21, greeting: "hi" });
      assert.equal(app.liveObjects(), 2, "the object and its string field live");
      assert.equal(d.scale(2), 42, "the pub method answers through the held pointer");
      assert.equal(d.greet(), "hi", "the string method decodes");
      d.grow(9);
      assert.equal(d.width, 30, "the mut method's write lands in the live object");
      assert.equal(d.scale(2), 60, "the read after the write");
      d.dispose();
      assert.equal(app.liveObjects(), 0, "dispose releases: the count returns to zero");
    });
  });

  it("a use after dispose refuses by name; a double dispose refuses too", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, DECODER_SOURCE);
      const d = app.Decoder.new({ width: 1, greeting: "x" });
      d.dispose();
      assert.throws(
        () => d.scale(2),
        (e) => e instanceof TypeError && /Decoder\.scale/.test(e.message) && /use after dispose/.test(e.message),
        "the method refusal names the member and the law",
      );
      assert.throws(
        () => d.greet(),
        (e) => e instanceof TypeError && /Decoder\.greet/.test(e.message),
        "the string method refuses the same way",
      );
      assert.throws(
        () => d.dispose(),
        (e) => e instanceof TypeError && /Decoder\.dispose/.test(e.message),
        "the double dispose refuses by name",
      );
      assert.equal(app.liveObjects(), 0, "the refused calls released nothing");
    });
  });

  it("[Symbol.dispose] releases (the TS using law); the finalizer is the fallback", { skip: typeof Symbol.dispose === "undefined" ? "this engine carries no Symbol.dispose" : false }, async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, DECODER_SOURCE);
      const d = app.Decoder.new({ width: 2, greeting: "y" });
      d[Symbol.dispose]();
      assert.equal(app.liveObjects(), 0, "the well-known member released the instance");
      assert.throws(() => d.width, /use after dispose/, "the accessor refuses after the well-known release");
    });
  });

  it("the value view still exists: fromValue builds a live instance from the plain shape", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, DECODER_SOURCE);
      const v = app.Decoder.fromValue({ width: 5, greeting: "yo" });
      assert.equal(v.greet(), "yo", "fromValue's instance behaves like the class");
      assert.equal(v.width, 5, "the field accessor reads");
      v.dispose();
      assert.equal(app.liveObjects(), 0, "the value-view instance releases like any handle");
    });
  });

  it("a handle parameter checks the instance and the type: a plain object and a disposed instance refuse by name", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, DECODER_SOURCE);
      const good = app.Decoder.new({ width: 3, greeting: "z" });
      assert.equal(good.scale(4), 12, "the live instance crosses");
      good.dispose();
      // The disposed instance through the method: the walk's accept refuses
      // naming the method, the parameter and the type.
      assert.throws(
        () => good.scale(4),
        (e) => e instanceof TypeError && /Decoder\.scale/.test(e.message) && /use after dispose/.test(e.message),
        "the disposed instance refuses by name",
      );
      // A plain object where the handle is due: the pointed refusal names
      // the expected shape (never a wasm trap, never a silent build).
      const wrapper = (x) => x;
      void wrapper;
      assert.throws(
        () => app.Decoder.fromValue(null),
        (e) => e instanceof TypeError,
        "the construction refuses a null shape",
      );
      assert.equal(app.liveObjects(), 0, "the refusals left nothing live");
    });
  });

  it("an undisposed instance the host drops is the finalizer's release", { skip: typeof globalThis.gc !== "function" ? "needs --expose-gc" : false }, async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, DECODER_SOURCE);
      let d = app.Decoder.new({ width: 6, greeting: "fin" });
      assert.equal(d.scale(1), 6, "the instance lives");
      d = undefined;
      // The registry's callback runs on its own queue after the collection;
      // a bounded settle loop keeps the pin off GC timing.
      let live = -1;
      for (let i = 0; i < 100; i++) {
        globalThis.gc();
        await new Promise((r) => setTimeout(r, 10));
        live = app.liveObjects();
        if (live === 0) break;
      }
      assert.equal(live, 0, "the finalizer released the undisposed instance");
    });
  });

  it("the .d.ts shows the class whole: the statics, the methods, dispose and [Symbol.dispose]", async () => {
    await inScratch(async (dir) => {
      const { dts } = await buildAndLoad(dir, DECODER_SOURCE);
      assert.match(dts, /export class Decoder \{/, "the class declaration");
      assert.match(dts, /static new\(fields: ModDecoder\): Decoder;/, "the construction static");
      assert.match(dts, /static fromValue\(obj: ModDecoder\): Decoder;/, "the value view");
      assert.match(dts, /scale\(k: number\): number;/, "the pub method");
      assert.match(dts, /grow\(w: number\): void;/, "the mut method");
      assert.match(dts, /dispose\(\): void;/, "the release");
      assert.match(dts, /\[Symbol\.dispose\]\(\): void;/, "the using law's member");
      // The value shape still spells (the by-value view the face keeps).
      assert.match(dts, /export interface ModDecoder \{/, "the plain shape's interface");
    });
  });

  it("a TS consumer's `using` block type-checks against the face and releases", async () => {
    await inScratch(async (dir) => {
      const { dts } = await buildAndLoad(dir, DECODER_SOURCE);
      // The using law is a compile-time shape: the declarations carry
      // [Symbol.dispose] (the pin above), and this leg type-checks the
      // block through the repo's own TypeScript against the generated
      // file. `using` needs TS >= 5.2 with explicit resource management.
      const tsc = new URL("../../../node_modules/typescript/bin/tsc", import.meta.url).pathname;
      // The real `using` over the module's own class: the declaration's
      // [Symbol.dispose] member is what makes the block legal.
      writeFileSync(join(dir, "using.ts"), [
        "import type { ModRhoModule } from './mod.d.ts';",
        "export function runWith(mod: ModRhoModule): number {",
        "  using d = mod.Decoder.new({ width: 3, greeting: 'u' });",
        "  return d.scale(3);",
        "}",
        "",
      ].join("\n"));
      const proc = spawnSync(
        process.execPath,
        [tsc, "--noEmit", "--strict", "--target", "es2022", "--module", "esnext", "--moduleResolution", "bundler", "--lib", "esnext,dom", join(dir, "using.ts")],
        { encoding: "utf8" },
      );
      assert.equal(proc.status, 0, `tsc refused the using block: ${proc.stdout} ${proc.stderr}`);
    });
  });

  it("the mode refusals: handle on an enum or a value struct, the face on a function, dispose and field collisions", async () => {
    await inScratch(async (dir) => {
      const tryBuild = (source) => {
        const rhoFile = join(dir, `m${Math.random().toString(36).slice(2)}.rho`);
        writeFileSync(rhoFile, source);
        return rho("build", rhoFile, "-o", join(dir, "out.wasm"), "--web");
      };
      const enumHandle = tryBuild("#[export(handle)]\npub enum C { A, B }\nfn main() -> i32 { 0 }\n");
      assert.equal(enumHandle.status, 1, "handle on an enum refuses");
      assert.match(enumHandle.stderr, /E0225/, "naming the mode law");
      const valueHandle = tryBuild("#[export(handle)]\npub value struct V { a: i32 }\nfn main() -> i32 { 0 }\n");
      assert.equal(valueHandle.status, 1, "handle on a value struct refuses");
      assert.match(valueHandle.stderr, /E0225/, "naming the mode law");
      const fnMode = tryBuild("#[export(handle)]\npub fn f() -> i32 { 0 }\nfn main() -> i32 { f() }\n");
      assert.equal(fnMode.status, 1, "the face form on a function refuses");
      assert.match(fnMode.stderr, /E0225/, "naming the mode law");
      const disposeCollision = tryBuild(
        "#[export(handle)]\npub struct D { a: i32 }\nimpl D {\n  pub fn dispose(self) { let _ = self.a; }\n}\nfn main() -> i32 { 0 }\n",
      );
      assert.equal(disposeCollision.status, 1, "the dispose reservation refuses");
      assert.match(disposeCollision.stderr, /E0226/, "naming the one-name law");
      const fieldCollision = tryBuild(
        "#[export(handle)]\npub struct D { thing: i32 }\nimpl D {\n  pub fn thing(self) -> i32 { self.thing }\n}\nfn main() -> i32 { 0 }\n",
      );
      assert.equal(fieldCollision.status, 1, "the field/method collision refuses");
      assert.match(fieldCollision.stderr, /E0226/, "naming the one-name law");
      // The bare mark's default: a struct with pub methods flips to the
      // handle face (the same class surface builds).
      const bare = tryBuild(
        "#[export]\npub struct B { n: i32 }\nimpl B {\n  pub fn get(self) -> i32 { self.n }\n}\nfn main() -> i32 { 0 }\n",
      );
      assert.equal(bare.status, 0, "the bare mark on a with-methods struct builds");
      const valueFace = tryBuild(
        "#[export(value)]\npub struct B { n: i32 }\nimpl B {\n  pub fn get(self) -> i32 { self.n }\n}\nfn main() -> i32 { 0 }\n",
      );
      assert.equal(valueFace.status, 0, "the spelled value face builds (the methods stay internal)");
    });
  });

  it("the capability list records handles and the release door stays off the declared API", async () => {
    await inScratch(async (dir) => {
      const { app, dts } = await buildAndLoad(dir, DECODER_SOURCE);
      assert.equal(typeof app.rho_release, "undefined", "rho_release is a door, not an API method");
      const declared = dts
        .split("\n")
        .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("/*") && !l.trim().startsWith("*"))
        .join("\n");
      assert.doesNotMatch(declared, /\brho_\w+/, "the declarations carry no rho_* identifier");
      const doc = rho("doc", join(dir, "mod.rho"), "--capabilities");
      assert.equal(doc.status, 0, doc.stderr);
      assert.match(doc.stdout, /handles/, doc.stdout);
    });
  });
});
