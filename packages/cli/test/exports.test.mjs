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
import { generateModuleDeclarations } from "@play-rho/cli/embed";
import { browserslistFeatureDecision, browserslistSimdDecision } from "@play-rho/cli/browserslist";
import { generateGlue, generateGlueDeclarations } from "@play-rho/cli/glue";
import { rhoHostContextForFile } from "@play-rho/cli/embed";
import { entryPath, loadDependencyScopes, loadManifest, ManifestError } from "@play-rho/cli/manifest";
import { compile, readRhoAbi, walkDeclarableMethods } from "@play-rho/compiler";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));


/** Compile `source`, failing loudly on anything but clean wasm bytes. */
function compileOk(source) {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`);
  assert.ok(result.wasm, "expected wasm bytes");
  return result.wasm;
}

/**
 * Return `wasm` without the named custom section. Custom sections carry no
 * index in the section order, so dropping one keeps the module valid; the
 * framing walk here mirrors the reader's own (id, size, payload) steps.
 */
function stripCustomSection(wasm, name) {
  const enc = new TextEncoder();
  const want = enc.encode(name);
  const readU32 = (b, p) => {
    let r = 0, s = 0;
    for (;;) {
      const x = b[p++];
      r |= (x & 0x7f) << s;
      if ((x & 0x80) === 0) break;
      s += 7;
    }
    return [r >>> 0, p];
  };
  const nameOf = (b, p) => {
    const [len, after] = readU32(b, p);
    return [b.subarray(after, after + len), after + len];
  };
  const out = [wasm.subarray(0, 8)];
  let p = 8;
  while (p < wasm.length) {
    const id = wasm[p];
    const [size, afterSize] = readU32(wasm, p + 1);
    const end = afterSize + size;
    if (id === 0) {
      const [sectionName, payloadStart] = nameOf(wasm, afterSize);
      const plain = Buffer.from(sectionName).toString("utf8");
      if (plain === name) {
        p = end;
        continue;
      }
    }
    out.push(wasm.subarray(p, end));
    p = end;
  }
  return Uint8Array.from(out.flatMap((chunk) => Array.from(chunk)));
}

describe("cli: the exports map", () => {
  it("declares exactly the browserslist, cache, doc, embed, glue, help, hostmode, manifest and profiles subpaths, and every target exists", () => {
    const pkg = JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8"));
    // The CLI itself is a bin, not a library entry: importing the package
    // root would run the command, so `.` stays undeclared on purpose.
    // `./embed` is the shared loader surface (@play-rho/register, the
    // esbuild plugin and the webpack loader ride it): the project context
    // at a .rho file, the diagnostics as one refusal message, the glue
    // embedding, and the declarations written beside a source. `./browserslist`
    // is the feature-gate mapping the vite and webpack plugins apply.
    // `./hostmode` is the mode law itself: the per-host detection
    // and the one precedence chain the plugins and the CLI resolve through.
    // `./help` is the command manual the site's prepare step renders from
    // (packages/site/prepare.mjs imports @play-rho/cli/help).
    assert.deepEqual(Object.keys(pkg.exports).sort(), [
      "./browserslist",
      "./cache",
      "./doc",
      "./embed",
      "./glue",
      "./help",
      "./hostmode",
      "./manifest",
      "./profiles",
    ]);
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
  it("declares the #[export]-annotated types' shapes even when no signature mentions them", () => {
    // ABI v7's type table: an annotated struct the module's exports never
    // name still declares its interface — JavaScript constructs it through
    // the same records a signature composite uses. A type both annotated and
    // signature-reached declares once (interned through the same table).
    const wasm = compileOk(
      [
        "#[export]",
        "pub struct Config {",
        "  name: string,",
        "  n: i32,",
        "}",
        "#[export]",
        "pub fn touch() -> i32 { 0 }",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"),
    );
    const walked = walkDeclarableMethods(wasm, []);
    assert.equal(walked.types.length, 1, "the type table rides the walked surface");
    assert.equal(walked.types[0].name, "Config");
    const dts = generateGlueDeclarations(walked, { moduleName: "app" });
    assert.ok(dts.text.includes("export interface AppConfig {"), `the annotated type declares: ${dts.text}`);
    assert.ok(dts.text.includes("name: string;"), "the field's JS row spells");
    assert.ok(dts.text.includes("n: number;"), "the scalar field's row spells");
  });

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
    const dts = generateGlueDeclarations(walked, { moduleName: "app" });
    assert.equal(dts.exports, 1, "one module method: twice");
    // The import side: a rich result spells the failure union (the wrapper
    // crosses null as 0 and the call traps); a rich parameter borrows
    // (never null), and a scalar result spells plain. Every surface name
    // carries the module's prefix — the shape two glues import side by side
    // with (glue-names.test.mjs drives the two-module collision check end
    // to end).
    assert.ok(dts.text.includes("export interface AppRhoImports {"), "the import interface exists, prefixed");
    assert.ok(dts.text.includes('    "fetch"(): string | null;'), "rich result: the allocation-failure union");
    assert.ok(dts.text.includes('    "shout"(s: string): number;'), "rich param borrows, scalar result plain");
    // The glue shape around it.
    assert.ok(dts.text.includes("export interface AppRhoModule {"), "the module interface exists, prefixed");
    assert.ok(dts.text.includes("  twice(n: number): number;"), "the pub fn is a method");
    assert.ok(!dts.text.includes("main("), "the glue flavor keeps the program entry off the surface");
    assert.ok(
      dts.text.includes("export declare function loadApp(source: BufferSource | WebAssembly.Module, options?: AppLoadOptions): Promise<AppRhoModule>;"),
      "the load declaration ends the file",
    );
    // A second module's name prefixes the same shape differently — no bare
    // spelling beside the prefixed ones.
    const other = generateGlueDeclarations(walked, { moduleName: "lib" });
    assert.ok(other.text.includes("export interface LibRhoImports {"), "the prefix follows the module's name");
    assert.ok(!other.text.includes("export interface RhoImports {"), "no bare spelling");
  });

  /**
   * Cov4's dead-code list named the CLI's three no-rho_abi branches ("the
   * module carries no rho_abi section (or one this compiler cannot read)")
   * as listed, not removed. The branches are unreachable for their only
   * callers by construction: writeWebGlue, writeBuildDeclarations and
   * writeLibPackage all consume the wasm the CLI just compiled, and the
   * emitter writes the rho_abi custom section unconditionally — pinned here
   * as the "every compiled module carries a readable section" law, over the
   * emptiest modules the compiler can produce. The branches' condition (a
   * generateGlue/generateDeclarations `undefined`) is still the documented
   * LIBRARY contract for a host reading foreign bytes, so that contract is
   * pinned on both generators: a minimal header-only wasm, and a rho module
   * with its rho_abi section stripped.
   */
  it("every compiled module carries a readable rho_abi section — even with nothing on the boundary (the CLI's no-abi branches cannot fire on their own output)", () => {
    for (const source of [
      "fn main() -> i32 {\n  0\n}\n",
      "fn helper(x: i32) -> i32 {\n  x\n}\n", // no main, no pub: nothing exportable
      'extern "env" fn ping() -> i32;\nfn main() -> i32 {\n  ping()\n}\n',
    ]) {
      const wasm = compileOk(source);
      const abi = readRhoAbi(wasm);
      assert.ok(abi !== undefined, `the section exists for: ${source.split("\n")[0]}`);
      assert.ok(Array.isArray(abi.exports), "the section decodes");
    }
  });

  it("generateGlue returns undefined for a module without a readable rho_abi section (the library contract behind the CLI's no-abi notes)", () => {
    // A header-only wasm: no sections at all.
    const bare = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    assert.equal(generateGlue(bare, [], { moduleName: "bare" }), undefined);
    // A rho module with its rho_abi custom section stripped: the same
    // contract, one readable-module-shaped input.
    const wasm = compileOk("pub fn one(x: i32) -> i32 {\n  x\n}\n");
    assert.ok(generateGlue(wasm, [], { moduleName: "one" }) !== undefined, "with the section, the glue generates");
    const stripped = stripCustomSection(wasm, "rho_abi");
    assert.equal(readRhoAbi(stripped), undefined, "the section is gone");
    assert.equal(generateGlue(stripped, [], { moduleName: "one" }), undefined);
  });

  it("generateGlue rides the same walk and returns declarations beside the JS", () => {
    const wasm = compileOk("pub fn one(x: i32) -> i32 {\n  x\n}\n");
    const glue = generateGlue(wasm, [], { moduleName: "one" });
    assert.ok(glue, "a readable rho_abi section generates the glue");
    assert.ok(glue.js.includes("export async function loadOne("), "the JS carries the module-named glue entry");
    assert.ok(glue.dts.includes("one(x: number): number;"), "the declarations name the export");
    assert.ok(
      glue.dts.includes("export declare function loadOne(source: BufferSource | WebAssembly.Module, options?: OneLoadOptions): Promise<OneRhoModule>;"),
      "the declarations carry the prefixed surface",
    );
    assert.equal(glue.exports, 1);
    assert.deepEqual(glue.skipped, []);
  });

  it("a variadic export's glue spells the JS rest parameter beside the fixed prefix", () => {
    // #[export] of a variadic pub fn: the boundary records the gathered
    // array (ABI v10's list), and the generated wrapper gathers the tail
    // into a JS rest parameter, validating each element; the declarations
    // spell `...rest` with the elements' row. The raw flavor keeps the
    // gathered-array row (the compiler's variadics test pins that side).
    const wasm = compileOk(
      "#[export]\npub fn total(a: i32, rest: i32...) -> i32 {\n" +
      "  let mut acc = a;\n  for v in rest {\n    acc += v;\n  }\n  acc\n}\n" +
      "fn main() -> i32 { 0 }\n",
    );
    const glue = generateGlue(wasm, [], { moduleName: "demo" });
    assert.ok(glue, "the glue generates");
    assert.ok(glue.js.includes("const total = (arg0, ...arg1) =>"), "the wrapper spells the JS rest");
    assert.ok(glue.dts.includes("total(a: number, ...rest: readonly number[] | Int32Array): number;"), "the declarations spell the rest (the plain arm readonly — the wrapper packs it)");
    const decls = generateGlueDeclarations(walkDeclarableMethods(wasm, []), { moduleName: "demo" });
    assert.ok(decls.text.includes("total(a: number, ...rest: readonly number[] | Int32Array): number;"), "the declarations-only flavor spells the rest");
  });

  it("the glue's oom hook throws the runtime's RhoOOM over the hook's two facts; a debug carry also renders the location", () => {
    // The rho.oom hook import receives (bytes, site) — the same two facts
    // the trap-mode record carries — and the glue throws the runtime's
    // RhoOOM over them (the class itself, its fields and its message are
    // the @play-rho/runtime package's own surface, pinned there). A host
    // that compiled the source resolves `site` the way it resolves a
    // record's offset.
    const wasm = compileOk("pub fn one(x: i32) -> i32 {\n  x\n}\n");
    const release = generateGlue(wasm, [], { moduleName: "one" });
    assert.ok(release, "the glue generates");
    assert.ok(
      release.js.includes('from "@play-rho/runtime"') && release.js.includes("RhoOOM"),
      "the glue imports the error class from the runtime package",
    );
    assert.ok(
      release.js.includes("throw new RhoOOM(bytes, site);"),
      "the hook throws the class over the two facts",
    );
    assert.ok(!release.js.includes("__LOC(site)"), "a release glue renders no location");
    // A debug carry embeds the source table, and the constructor's `at`
    // argument carries the ALREADY-RENDERED location the way __TRAP
    // renders a record's.
    const debug = generateGlue(wasm, [], { moduleName: "one", debug: { modules: [{ name: "main.rho", base: 0, lines: [0] }] } });
    assert.ok(debug, "the debug glue generates");
    assert.ok(
      debug.js.includes("throw new RhoOOM(bytes, site, site > 0 ? __LOC(site) : undefined);"),
      "a debug glue renders the located carry",
    );
    assert.ok(debug.js.includes("__LOC(site)"), "a debug glue renders the located message");
  });

  it("the browserslist subpath answers the SIMD question and carries the remedy through", () => {
    // The decision table's edges: a provably capable target keeps the tier,
    // one that can reach below the cutoffs turns it off.
    assert.deepEqual(browserslistSimdDecision(["chrome 91", "not dead"]), { simd: true, reason: "" });
    const off = browserslistSimdDecision(["safari < 16"]);
    assert.equal(off.simd, false);
    assert.match(off.reason, /includes versions before Safari 16\.4/);
    // The refused-query error names the integration's own option spelling.
    assert.throws(
      () => browserslistSimdDecision(["chrome 91 and last 2 versions"], { remedy: "rhoWebpackPlugin({ features: ... })" }),
      (err) => err.message.includes("configure rhoWebpackPlugin({ features: ... }) to decide the feature gates yourself"),
    );
    // A reserved tier is never auto-enabled; the reason names the remedy spelled.
    const reserved = browserslistFeatureDecision(["defaults"], ["threads"], { remedy: "rhoWebpackPlugin({ features: ... })" });
    assert.equal(reserved[0].enabled, false);
    assert.match(reserved[0].reason, /rhoWebpackPlugin\(\{ features: \.\.\. \}\)/);
  });

  it("generateModuleDeclarations writes the integration's name into the header", () => {
    const wasm = compileOk("pub fn one(x: i32) -> i32 {\n  x\n}\n");
    const dts = generateModuleDeclarations(wasm, { moduleName: "one" });
    assert.ok(dts !== undefined, "a readable rho_abi section generates declarations");
    assert.match(dts, /^\/\/ Generated by @play-rho\/cli from the module's rho_abi section/);
    assert.match(dts, /export declare const one: \(x: number\) => number;/);
    const named = generateModuleDeclarations(wasm, { moduleName: "one", generator: "@play-rho/webpack-plugin" });
    assert.match(named, /^\/\/ Generated by @play-rho\/webpack-plugin from the module's rho_abi section/);
    // The generator name is the only delta: the declared surface is identical.
    assert.equal(named?.replace("@play-rho/webpack-plugin", "@play-rho/cli"), dts);
  });

  it("rhoHostContextForFile: the features override decides the gate over the manifest's", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-embed-features-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(
        join(dir, "rho.toml"),
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[build]", 'features = ["simd"]', ""].join("\n"),
      );
      writeFileSync(join(dir, "src", "main.rho"), "fn main() -> i32 {\n  0\n}\n");
      const file = join(dir, "src", "main.rho");
      // A quiet release decision (no profiles, nothing to warn about): the
      // context itself stays silent, the manifest's list stands.
      const decision = { host: "test", modeDecision: { mode: "release", signal: "test" } };
      // Without an override the manifest's list stands.
      const plain = rhoHostContextForFile(file, decision);
      assert.deepEqual(plain.projectOptions.build?.features, ["simd"]);
      assert.deepEqual(plain.lines, [], "nothing resolved, nothing logged");
      // The integration's own list rides last, like a CLI flag.
      const override = rhoHostContextForFile(file, { ...decision, features: [] });
      assert.deepEqual(override.projectOptions.build?.features, []);
      // The removed simd spelling is refused with the cure named — a JS
      // host passing the old boolean must not have it silently ignored.
      assert.throws(
        () => rhoHostContextForFile(file, { ...decision, simd: false }),
        /removed: it was the deprecated spelling of 'features'/,
      );
      // With no manifest and no opinion, no gate rides at all (a second
      // scratch dir: the walk from `dir` finds the manifest written above).
      const bareDir = mkdtempSync(join(tmpdir(), "rho-embed-bare-"));
      try {
        writeFileSync(join(bareDir, "bare.rho"), "fn main() -> i32 {\n  0\n}\n");
        const bare = rhoHostContextForFile(join(bareDir, "bare.rho"), decision);
        assert.equal(bare.projectOptions.build, undefined);
        // The same file with an opinion spelled: the gate rides without a manifest.
        const gatedBare = rhoHostContextForFile(join(bareDir, "bare.rho"), { ...decision, features: ["simd"] });
        assert.deepEqual(gatedBare.projectOptions.build?.features, ["simd"]);
      } finally {
        rmSync(bareDir, { recursive: true, force: true, maxRetries: 5 });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("rhoHostContextForFile: the manifest's overflow opt-in rides the shared build options", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-embed-overflow-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(
        join(dir, "rho.toml"),
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[build]", 'overflow = "trap"', ""].join("\n"),
      );
      writeFileSync(join(dir, "src", "main.rho"), "fn main() -> i32 {\n  0\n}\n");
      const file = join(dir, "src", "main.rho");
      const decision = { host: "test", modeDecision: { mode: "release", signal: "test" } };
      // The manifest's key rides every host's shared mapping, whatever the
      // mode: the option is a build shape, never a mode-varying gate.
      const release = rhoHostContextForFile(file, decision);
      assert.equal(release.projectOptions.build?.overflow, "trap");
      const dev = rhoHostContextForFile(file, {
        host: "test",
        modeDecision: { mode: "dev", signal: "test" },
      });
      assert.equal(dev.projectOptions.build?.overflow, "trap");
      // A profile layer overrides [build] key by key, the debug chain's law.
      writeFileSync(join(dir, "rho.toml"), [
        "[package]",
        'name = "app"',
        'version = "0.1.0"',
        "",
        "[build]",
        'overflow = "trap"',
        "",
        "[profiles.release]",
        'overflow = "wrap"',
        "",
      ].join("\n"));
      const overridden = rhoHostContextForFile(file, decision);
      assert.equal(overridden.projectOptions.build?.overflow, "wrap");
      // Without the key the compiler default stands (no key in the options).
      writeFileSync(join(dir, "rho.toml"), ['[package]', 'name = "app"', 'version = "0.1.0"', ""].join("\n"));
      const plain = rhoHostContextForFile(file, decision);
      assert.equal(plain.projectOptions.build?.overflow, undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("rhoHostContextForFile: a pinned manifest shapes the scopes without the walk", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-embed-manifest-"));
    try {
      mkdirSync(join(dir, "proj", "src"), { recursive: true });
      mkdirSync(join(dir, "proj", "vendor", "geom"), { recursive: true });
      writeFileSync(
        join(dir, "proj", "rho.toml"),
        ['[package]', 'name = "proj"', 'version = "0.1.0"', "", "[dependencies]", 'geom = "vendor/geom"', ""].join("\n"),
      );
      // The vendored route is a rho source package: its rho.toml opts it
      // into rho source consumption (the manifest-less shape refuses).
      writeFileSync(join(dir, "proj", "vendor", "geom", "rho.toml"), '[package]\nname = "geom"\nversion = "0.1.0"\nsource = "."\n');
      writeFileSync(join(dir, "proj", "vendor", "geom", "len.rho"), "pub fn len(x: i32) -> i32 { x }\n");
      // A file OUTSIDE the project directory: the walk-up law finds no
      // manifest for it, but the pinned manifest answers.
      writeFileSync(join(dir, "app.rho"), 'import "geom/len" as len;\n\nfn main() -> i32 {\n  0\n}\n');
      const decision = { host: "test", modeDecision: { mode: "release", signal: "test" } };
      const unpinned = rhoHostContextForFile(join(dir, "app.rho"), decision);
      assert.equal(unpinned.manifestPath, null, "the walk found no manifest");
      assert.deepEqual(unpinned.projectOptions.scopes.map((s) => s.dir), [dir], "one root scope over the file's directory");
      const pinned = rhoHostContextForFile(join(dir, "app.rho"), { ...decision, config: join(dir, "proj", "rho.toml") });
      assert.equal(pinned.manifestPath, join(dir, "proj", "rho.toml"));
      assert.equal(pinned.projectOptions.scopes.length, 2, "the project root plus the geom dependency");
      assert.deepEqual(pinned.projectOptions.build?.oom, "trap");
      // A relative spelling resolves against the working directory.
      const wasCwd = process.cwd();
      process.chdir(dir);
      try {
        const relative = rhoHostContextForFile(join(dir, "app.rho"), { ...decision, config: "proj/rho.toml" });
        assert.equal(relative.projectOptions.scopes.length, 2, "resolved against the working directory");
      } finally {
        process.chdir(wasCwd);
      }
      // A manifest spelled but missing is the manifest loader's own error.
      assert.throws(
        () => rhoHostContextForFile(join(dir, "app.rho"), { ...decision, config: "proj/nope.toml" }),
        /failed to read/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
