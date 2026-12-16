/**
 * The published surface of @play-rho/cli: the declared subpath exports
 * resolve — exercised here through the package's own exports map, by
 * self-reference — and what they carry holds the laws a host embedding the
 * CLI's generators depends on: the manifest loader's error shape, and the
 * glue declarations' import-side spelling (the compiler's `"glue-import"`
 * flavor: a rich result carries `| null`, the allocation-failure report).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateGlue, generateGlueDeclarations } from "@play-rho/cli/glue";
import { entryPath, loadDependencyScopes, loadManifest, ManifestError } from "@play-rho/cli/manifest";
import { compile, walkDeclarableMethods } from "@play-rho/compiler";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));

/** Compile `source`, failing loudly on anything but clean wasm bytes. */
function compileOk(source) {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`);
  assert.ok(result.wasm, "expected wasm bytes");
  return result.wasm;
}

describe("cli: the exports map", () => {
  it("declares exactly the doc, glue and manifest subpaths, and every target exists", () => {
    const pkg = JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8"));
    // The CLI itself is a bin, not a library entry: importing the package
    // root would run the command, so `.` stays undeclared on purpose.
    assert.deepEqual(Object.keys(pkg.exports).sort(), ["./doc", "./glue", "./manifest", "./std"]);
    for (const [subpath, conditions] of Object.entries(pkg.exports)) {
      assert.deepEqual(Object.keys(conditions), ["types", "import"], `${subpath}: types then import`);
      for (const [condition, target] of Object.entries(conditions)) {
        assert.ok(
          existsSync(join(PACKAGE, target)),
          `${subpath} (${condition}): target '${target}' must exist after a build`,
        );
        assert.match(target, /^\.\/dist\//, `${subpath} (${condition}): target lives in dist`);
      }
    }
  });

  it("the manifest subpath loads a project: entry, scopes and the error shape", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-exports-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "rho.toml"), ['[package]', 'name = "app"', 'version = "0.1.0"', ""].join("\n"));
      writeFileSync(join(dir, "src", "main.rho"), "fn main() -> i32 {\n  0\n}\n");
      const manifest = loadManifest(join(dir, "rho.toml"));
      assert.equal(entryPath(manifest), join(dir, "src", "main.rho"));
      const scopes = loadDependencyScopes(manifest);
      assert.equal(scopes.length, 1, "no dependencies, one scope: the project itself");
      assert.deepEqual(scopes[0].dependencies, []);
      assert.throws(() => loadManifest(join(dir, "absent.toml")), ManifestError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("cli: generateGlueDeclarations", () => {
  it("spells the import side with the glue-import flavor: a rich result carries | null", () => {
    // Externs reachable through the exported fn, so the import table is
    // populated; a library module (no main) keeps the program entry off.
    const wasm = compileOk(
      [
        'extern "env" fn fetch() -> string;',
        'extern "env" fn shout(s: string) -> i32;',
        "pub fn twice(n: i32) -> i32 {",
        "  let s = fetch();",
        "  shout(s);",
        "  n * 2",
        "}",
        "",
      ].join("\n"),
    );
    const skipped = [];
    const walked = walkDeclarableMethods(wasm, skipped);
    assert.deepEqual(skipped, []);
    // Unnamed: the legacy bare spellings (the un-namespaced shape an
    // embedding host opted out of the prefix law for).
    const dts = generateGlueDeclarations(walked);
    assert.equal(dts.exports, 1, "one module method: twice");
    // The import side: a rich result spells the failure union (the wrapper
    // crosses null as 0 and the call traps); a rich parameter borrows
    // (never null), and a scalar result spells plain.
    assert.ok(dts.text.includes("export interface RhoImports {"), "the import interface exists");
    assert.ok(dts.text.includes('    "fetch"(): string | null;'), "rich result: the allocation-failure union");
    assert.ok(dts.text.includes('    "shout"(arg0: string): number;'), "rich param borrows, scalar result plain");
    // The glue shape around it.
    assert.ok(dts.text.includes("export interface RhoModule {"), "the module interface exists");
    assert.ok(dts.text.includes("  twice(arg0: number): number;"), "the pub fn is a method");
    assert.ok(!dts.text.includes("main("), "the glue flavor keeps the program entry off the surface");
    assert.ok(
      dts.text.includes("export declare function load(source: BufferSource, options?: LoadOptions): Promise<RhoModule>;"),
      "the load declaration ends the file",
    );
    // Named: every surface name carries the module's prefix — the shape two
    // glues import side by side with (glue-names.test.mjs drives the
    // two-module collision check end to end).
    const named = generateGlueDeclarations(walked, { moduleName: "app" });
    assert.ok(named.text.includes("export interface AppRhoImports {"), "the import interface is prefixed");
    assert.ok(named.text.includes("export interface AppRhoModule {"), "the module interface is prefixed");
    assert.ok(
      named.text.includes("export declare function loadApp(source: BufferSource, options?: AppLoadOptions): Promise<AppRhoModule>;"),
      "the load entry is prefixed",
    );
  });

  it("generateGlue rides the same walk and returns declarations beside the JS", () => {
    const wasm = compileOk("pub fn one(x: i32) -> i32 {\n  x\n}\n");
    const glue = generateGlue(wasm, [], { moduleName: "one" });
    assert.ok(glue, "a readable rho_abi section generates the glue");
    assert.ok(glue.js.includes("export async function loadOne("), "the JS carries the module-named glue entry");
    assert.ok(glue.dts.includes("one(arg0: number): number;"), "the declarations name the export");
    assert.ok(
      glue.dts.includes("export declare function loadOne(source: BufferSource, options?: OneLoadOptions): Promise<OneRhoModule>;"),
      "the declarations carry the prefixed surface",
    );
    assert.equal(glue.exports, 1);
    assert.deepEqual(glue.skipped, []);
  });
});
