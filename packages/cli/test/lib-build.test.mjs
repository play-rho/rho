/**
 * Black-box tests of `rho build --lib` — the two library shapes and their
 * artifact sets (module + glue + declarations + abi.json + package.json)
 * into one directory.
 *
 * The DEFAULT shape is the standalone package: a static module (no
 * `rho.core` import), a glue that embeds the runtime machinery, initializes
 * the sibling wasm once at import and re-exports every exported
 * function/member directly, the module object as the default export, and a
 * complete package.json. The dynamic shape (`--shared`) keeps the
 * core-instance contract: the module imports the shared `rho.core`
 * surface, the loader's `options.core` stays the override law (a provided
 * core is the instance, a foreign one refused by name), and a load
 * without one creates the default core through the runtime package the
 * skeleton declares.
 *
 * Each run starts the built CLI as a new process, exactly the way a user
 * does, and consumes the artifact set the way a user's app does: an import
 * of the generated glue and real calls across the boundary — the dynamic
 * tests against a core instance built by the compiler's provider mode (the
 * static build of a trivial core-provider program; the spec's conformance
 * legs (b) and (c) ride tools/abi-conformance.test.mjs). The example
 * project `examples/projects/library` builds here too — its vendored
 * library is the documented miniature of the whole story.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compile, readRhoAbi, RHO_ABI_MAJOR, RHO_ABI_MINOR, RHO_CORE_MAJOR, RHO_CORE_MINOR, DYNAMIC_POOL_BASE } from "@play-rho/compiler";
import { SCRATCH_ROOT } from "./scratch-root.mjs";


const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

/** Run the CLI from inside `dir`. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-lib-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * A core instance for the dynamic shape: the static build of a trivial
 * core-provider program, compiled in-process (the provider mode is the
 * compiler API's — the reference core ships with the toolchain),
 * instantiated against the streams shims its surface carries.
 */
async function makeCore() {
  const provider = compile("pub fn anchor() -> i32 {\n  7\n}\n", { build: { coreProvider: true, library: true } });
  assert.equal(provider.ok, true, "the core provider compile failed");
  const wasi = { fd_write: () => {}, fd_read: () => new Uint8Array(0), proc_exit: () => {} };
  const { instance } = await WebAssembly.instantiate(provider.wasm, { wasi_snapshot_preview1: wasi });
  return instance.exports;
}

/** A foreign core: the real functions, another identity — the mismatch test's offered pair. */
function foreignCore(core, major, minor) {
  return { ...core, __rho_core_version: () => (BigInt(major) << 32n) | BigInt(minor) };
}

/** The core provider's wasm bytes, for an app that instantiates its own core. */
function makeCoreWasm() {
  const provider = compile("pub fn anchor() -> i32 {\n  7\n}\n", { build: { coreProvider: true, library: true } });
  assert.equal(provider.ok, true, "the core provider compile failed");
  return Buffer.from(provider.wasm);
}

/** A library project: no `main` in the library source, a dead helper, a dead main,
 * plus pub type/const surface marks that must never become exports. */
function makeLibProject(dir, name = "geomlib") {
  const project = join(dir, name);
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(
    join(project, "rho.toml"),
    `[package]\nname = "${name}"\nversion = "0.1.0"\n`,
  );
  writeFileSync(
    join(project, "src", "main.rho"),
    [
      "pub struct Rect {",
      "  w: i32,",
      "  h: i32,",
      "}",
      "",
      "pub const LABEL: string = \"geom\";",
      "",
      "pub fn twice(x: i32) -> i32 {",
      "  x * 2",
      "}",
      "",
      "pub fn describe(name: string) -> string {",
      "  \"lib:${name}\"",
      "}",
      "",
      "pub fn area(r: Rect) -> i32 {",
      "  r.w * r.h",
      "}",
      "",
      "fn deadHelper() -> i32 {",
      "  12345",
      "}",
      "",
      "fn main() -> i32 {",
      "  deadHelper()",
      "}",
      "",
    ].join("\n"),
  );
  return project;
}

describe("rho build --lib", () => {
  it("writes the four-file artifact set with a wired package.json skeleton", async () => {
    await inScratch(async (dir) => {
      const project = makeLibProject(dir);
      const run = rhoIn(project, "build", "--lib", "--shared", "--out", "dist");
      assert.equal(run.status, 0, `--lib build failed:\n${run.stderr}`);
      for (const file of ["geomlib.wasm", "geomlib.js", "geomlib.d.ts", "geomlib.abi.json", "package.json"]) {
        assert.ok(
          readFileSync(join(project, "dist", file)).length > 0,
          `dist/${file} must exist and be non-empty`,
        );
      }
      const manifest = JSON.parse(readFileSync(join(project, "dist", "package.json"), "utf8"));
      assert.equal(manifest.name, "geomlib");
      assert.equal(manifest.version, "0.0.0", "the skeleton version awaits the author");
      assert.equal(manifest.type, "module");
      assert.deepEqual(manifest.exports, {
        ".": { types: "./geomlib.d.ts", default: "./geomlib.js" },
      });
      assert.equal(manifest.types, "./geomlib.d.ts");
      assert.deepEqual(manifest.files, ["geomlib.wasm", "geomlib.js", "geomlib.d.ts", "geomlib.abi.json"]);
      assert.equal(manifest.sideEffects, false);
      // The shared shape's runtime dependency is DECLARED: the loader's
      // bare "@play-rho/runtime" import resolves in a fresh consumer's
      // install because the skeleton names the package (the caret range is
      // the shared gate's pin — packages/cli/test/lib-shared.test.mjs).
      assert.ok(
        (manifest.dependencies?.["@play-rho/runtime"] ?? "").startsWith("^"),
        "the shared shape declares the runtime dependency",
      );
      // The tooling marker: the module the package ships, the ABI pair it
      // was built against (the build-time gate reads it — a bundler build
      // refuses a package whose pair leaves its runtime's), the core
      // version pair the section records, and the shared flavor's marker.
      const wasm = readFileSync(join(project, "dist", "geomlib.wasm"));
      assert.deepEqual(manifest.rho, {
        abi: `${RHO_ABI_MAJOR}.${RHO_ABI_MINOR}`,
        module: "./geomlib.wasm",
        core: { major: readRhoAbi(wasm).coreVersion.major, minor: readRhoAbi(wasm).coreVersion.minor },
        shared: true,
      });
      // The auto-core leg rides the loader: the import carries createCore,
      // and the load body acquires a default core when the call omits one.
      const loader = readFileSync(join(project, "dist", "geomlib.js"), "utf8");
      assert.match(loader, /import \{[^}]*createCore[^}]*\} from "@play-rho\/runtime";/);
      assert.match(loader, /CORE = await createCore\(\{ write, read \}\);/);
      assert.equal(RHO_ABI_MAJOR, 1, "abi 1.0: the record grammar restarts the numbering (the pre-grammar counter's 1..8 left the tree)");
      assert.equal(RHO_ABI_MINOR, 9, "abiMinor 9: the dynamic kind (code 24, JavaScript values held opaque, riding the extern-handle shell law) rides beside 1.8's async face's records (the async-exports and async-imports ordinals) beside 1.7's docs and worker-exports records (declaration polish) and the extern-handle kind (code 23, the extern \"ns\" type/class declarations' opaque host-object references), 1.6's array-packed kind (edge 22, the packed-element array crossing OUT through), 1.5's handle kind (code 21, the handle face's method exports, the exported-type rows' face bytes and the rho_release door), 1.4's fn value kind (code 20, the closures-out slice), 1.3's link and core records, 1.2's tuple and element-walking collection kinds and 1.1's panic-hook and variadic-exports records");
      assert.equal(RHO_CORE_MAJOR, 1, "core 1.0: the core counter restarts beside it");
    });
  });

  it("roots the module on the pub exports: main and dead code are gone, no WASI imports", async () => {
    await inScratch(async (dir) => {
      const project = makeLibProject(dir);
      const run = rhoIn(project, "build", "--lib", "--shared", "--out", "dist");
      assert.equal(run.status, 0, run.stderr);
      const wasm = readFileSync(join(project, "dist", "geomlib.wasm"));
      const mod = new WebAssembly.Module(wasm);
      const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
      // The library API is exactly the pub fns (plus the module plumbing).
      assert.ok(exportNames.includes("twice"), "the pub export ships");
      assert.ok(exportNames.includes("describe"), "the pub export ships");
      assert.ok(exportNames.includes("area"), "the pub export over the pub struct ships");
      assert.ok(!exportNames.includes("main"), "main is not a library export");
      assert.ok(!exportNames.includes("_start"), "no WASI command wrapper on a library");
      assert.ok(!exportNames.includes("deadHelper"), "unreachable code is tree-shaken");
      // `pub` on a struct or a const marks the module's surface for importers
      // and rho doc, never the host ABI: the root file's Rect and LABEL ride
      // no export slot of their own — Rect reaches the host only inside the
      // `area` export's rho_abi signature.
      assert.ok(!exportNames.includes("Rect"), "a pub struct is not a wasm export");
      assert.ok(!exportNames.includes("LABEL"), "a pub const is not a wasm export");
      // The dynamic shape's import surface (spec/abi.md chapter 6): one
      // `rho.core` key carrying the runtime helpers the inclusion set
      // reached, the four runtime globals, and the shared memory — and
      // NOTHING else (a non-printing, extern-free library names no WASI and
      // no host namespace).
      const imports = WebAssembly.Module.imports(mod);
      const coreFields = imports.filter((i) => i.module === "rho.core").map((i) => i.name);
      assert.deepEqual(
        imports.map((i) => i.module),
        imports.map(() => "rho.core"),
        "every import rides the rho.core key",
      );
      // The inclusion set rides the module's own shape (interpolation
      // compiles the per-arity concat in-library), so the assertions are
      // membership over the guaranteed members, not a deep-equal list.
      for (const fn of ["rho_alloc", "__rho_live_objects", "__rho_trap", "__rho_class_size", "__rho_class_index", "__rho_drop_push", "rho_abi_alloc", "rho_abi_alloc_obj"]) {
        assert.ok(coreFields.includes(fn), `the module imports ${fn} from rho.core`);
      }
      // The boundary free is NOT a rho.core import: `rho_drop` (whose
      // disposal walk dispatches this module's own types) stays embedded,
      // and `rho_abi_free` is its boundary-name export.
      assert.ok(exportNames.includes("rho_abi_free"), "the boundary free exports the embedded disposal walk");
      const memoryImports = imports.filter((i) => i.module === "rho.core" && i.kind === "memory");
      assert.equal(memoryImports.length, 1, "the shared linear memory imports from rho.core");
      for (const g of ["g_heap_ptr", "g_live_objects", "g_trap_offset", "g_stack"]) {
        assert.ok(coreFields.includes(g), `the module imports the runtime global ${g}`);
      }
      const abi = readRhoAbi(wasm);
      assert.deepEqual(abi.abiVersion, { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR }, "the prologue's identity pair");
      // The identity chain: the section carries the core counter's pair,
      // abi.json repeats it, and the memory law names the dynamic base and
      // the heap start the loader patches.
      assert.deepEqual(abi.coreVersion, { major: RHO_CORE_MAJOR, minor: RHO_CORE_MINOR }, "the section records the core counter's own pair");
      const abiJson = JSON.parse(readFileSync(join(project, "dist", "geomlib.abi.json"), "utf8"));
      assert.deepEqual(abiJson.core, { major: abi.coreVersion.major, minor: abi.coreVersion.minor, importKey: "rho.core" }, "abi.json carries the section's core pair and the import key");
      assert.equal(abiJson.link, "dynamic");
      assert.equal(abiJson.memory.staticDataBase, DYNAMIC_POOL_BASE, "the dynamic static-data base");
      assert.ok(abiJson.memory.heapStart > DYNAMIC_POOL_BASE, "the shared heap begins above the relocated pool");
      // The release artifact law: no name section by default, and besides
      // the specification names and the pub-export entry names the export
      // surface carries only $-prefixed link exports — none in this
      // build's shape (no link doors to name).
      const sections = WebAssembly.Module.customSections(mod, "name");
      assert.equal(sections.length, 0, "a dynamic library ships no name section by default");
      // The specification-name set is spec/abi.md chapter 7's class;
      // `__rho_trap_leaked` joined it when the trap law made the leak
      // answer a specification export of every module, and the six
      // statistics getters joined it when the allocator's counters grew a
      // read-side every module exports.
      const specNames = new Set([
        "memory",
        "__rho_live_objects",
        "__rho_trap_leaked",
        "rho_trap",
        "__rho_stats_allocs",
        "__rho_stats_frees",
        "__rho_stats_live_bytes",
        "__rho_stats_high_water",
        "__rho_stats_pages",
        "__rho_stats_hist",
        "rho_abi_alloc",
        "rho_abi_free",
        "rho_abi_alloc_obj",
        "rho_abi_reset",
      ]);
      const residual = exportNames.filter((name) => !specNames.has(name) && !["twice", "describe", "area"].includes(name));
      assert.ok(
        residual.every((name) => name.startsWith("$")),
        `every non-spec, non-entry export is a $ link export (found: ${JSON.stringify(residual)})`,
      );
    });
  });

  it("generates module-prefixed names: two libraries' sets cannot collide", async () => {
    await inScratch(async (dir) => {
      const project = makeLibProject(dir);
      const run = rhoIn(project, "build", "--lib", "--shared", "--out", "dist");
      assert.equal(run.status, 0, run.stderr);
      const dts = readFileSync(join(project, "dist", "geomlib.d.ts"), "utf8");
      assert.match(dts, /export interface GeomlibRhoModule \{/);
      assert.match(dts, /export interface GeomlibLoadOptions \{/);
      assert.match(dts, /export declare function loadGeomlib\(source\?: BufferSource \| WebAssembly.Module \| GeomlibLoadOptions \| null/);
      assert.match(dts, /export default function loadGeomlibFromUrl\(/);
      assert.match(dts, new RegExp(`rho ABI ${RHO_ABI_MAJOR}\\.${RHO_ABI_MINOR}\\.`), "the declarations pin the compiler's ABI version");
      const js = readFileSync(join(project, "dist", "geomlib.js"), "utf8");
      assert.match(js, /export async function loadGeomlib\(/);
      assert.match(js, /export default async function loadGeomlibFromUrl\(/);
      assert.match(js, /new URL\("\.\/geomlib\.wasm", import\.meta\.url\)/, "the loader reads the sibling wasm");
    });
  });

  it("consumes from Node through the package shape: the default loader instantiates against a provided core instance", async () => {
    await inScratch(async (dir) => {
      const project = makeLibProject(dir);
      const run = rhoIn(project, "build", "--lib", "--shared", "--out", "dist");
      assert.equal(run.status, 0, run.stderr);
      const mod = await import(pathToFileURL(join(project, "dist", "geomlib.js")).href);
      assert.equal(typeof mod.default, "function", "the default export is the loader");
      const core = await makeCore();
      const lib = await mod.default({ core });
      assert.equal(lib.twice(21), 42);
      assert.equal(lib.describe("geom"), "lib:geom");
      // The root file's pub struct crosses inside the pub fn export's
      // rho_abi signature: a plain object in, a plain i32 back — built in
      // the SHARED heap through the core instance's allocator.
      assert.equal(lib.area({ w: 5, h: 6 }), 30);
      assert.equal(lib.liveObjects(), 0, "clean calls leave the heap empty");
      // The version law (conformance leg (c), read backwards): a core
      // whose major differs, or whose minor is below the module's
      // requirement, is refused with a TypeError naming both sides; a
      // newer minor is the additive case and loads.
      const { major, minor } = readRhoAbi(readFileSync(join(project, "dist", "geomlib.wasm"))).coreVersion;
      await assert.rejects(
        () => mod.default({ core: foreignCore(core, major + 1, minor) }),
        (err) => {
          assert.ok(err instanceof TypeError, "the refusal is a TypeError");
          assert.match(err.message, /core major mismatch/);
          assert.match(err.message, new RegExp(`major ${major}\\b`), "the module's required major is named");
          assert.match(err.message, new RegExp(`major ${major + 1}\\b`), "the offered core's major is named");
          return true;
        },
      );
      // An older minor: the core counter sits at minor 0 (the grammar
      // restart), so a lower report would underflow the packed pair — the
      // not-met case rides a HIGHER requirement instead: the loader's
      // baked check rises by one and the honest core (minor 0) misses it.
      const loaderPath = join(project, "dist", "geomlib.js");
      const loaderText = readFileSync(loaderPath, "utf8");
      const raisedText = loaderText
        .replace(new RegExp(`__coreMinor < ${minor}`), `__coreMinor < ${minor + 1}`)
        .replace(
          new RegExp(`\\+ ${minor} \\+ ", the core instance provides minor "`),
          `+ ${minor + 1} + ", the core instance provides minor "`,
        );
      assert.notEqual(raisedText, loaderText, "the generated loader bakes the required minor");
      writeFileSync(loaderPath, raisedText);
      const raised = await import(
        pathToFileURL(join(project, "dist", "geomlib.js")).href + `?raised=${Date.now()}`
      );
      await assert.rejects(
        () => raised.default({ core: foreignCore(core, major, minor) }),
        (err) => {
          assert.ok(err instanceof TypeError, "the refusal is a TypeError");
          assert.match(err.message, /core minor not met/);
          assert.match(err.message, new RegExp(`minor ${minor + 1}\\b`), "the module's required minor is named");
          assert.match(err.message, new RegExp(`minor ${minor}\\b`), "the offered core's minor is named");
          return true;
        },
      );
      writeFileSync(loaderPath, loaderText);
      const newer = await mod.default({ core: foreignCore(core, major, minor + 1) });
      assert.equal(newer.twice(21), 42, "a newer minor core serves the module");
      // An object answering no identity export is not a core instance.
      await assert.rejects(
        () => mod.default({ core: { ...core, __rho_core_version: undefined } }),
        (err) => {
          assert.ok(err instanceof TypeError);
          assert.match(err.message, /__rho_core_version/);
          return true;
        },
      );
      // Nothing refused or loaded leaked: the refusals fired before any
      // instantiation, and the loads above ran clean calls.
      assert.equal(lib.liveObjects(), 0);
    });
  });

  it("a second load against one core raises the shared bump heap only — the pointer never rewinds over live allocations", async () => {
    await inScratch(async (dir) => {
      const project = makeLibProject(dir);
      assert.equal(rhoIn(project, "build", "--lib", "--shared", "--out", "dist").status, 0);
      const mod = await import(pathToFileURL(join(project, "dist", "geomlib.js")).href);
      const core = await makeCore();
      // The first load allocates: the string concat moves the shared bump
      // pointer above the module's own window (the loader aimed it there).
      const first = await mod.default({ core });
      assert.equal(first.describe("keep"), "lib:keep");
      const raised = core.g_heap_ptr.value;
      assert.ok(raised >= DYNAMIC_POOL_BASE, `the first load aimed the heap into the dynamic region (got ${raised})`);
      // The second load of the SAME module against the SAME core: the heap
      // aim raises only — the old unconditional write would rewind the bump
      // pointer to the load's baked constant, putting the next allocation
      // of either instance on top of the first one's live bytes.
      const second = await mod.default({ core });
      assert.equal(core.g_heap_ptr.value, raised, "the second load left the shared bump pointer where it stood");
      // Both instances serve calls over the one heap without disturbing
      // each other, and the pointer only ever rises.
      assert.equal(first.describe("a"), "lib:a");
      assert.equal(second.describe("b"), "lib:b");
      const afterCalls = core.g_heap_ptr.value;
      assert.ok(afterCalls >= raised, "the calls never lower the pointer");
      assert.equal(first.liveObjects(), 0);
      assert.equal(second.liveObjects(), 0);
    });
  });

  it("the exported-type class surface: every #[export] type constructs through Type.new and passes by pointer", async () => {
    await inScratch(async (dir) => {
      const project = join(dir, "shapes");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "shapes"\nversion = "0.1.0"\n');
      writeFileSync(
        join(project, "src", "main.rho"),
        [
          "#[export]",
          "pub struct Rect {",
          "  w: i32,",
          "  h: i32,",
          "}",
          "",
          "#[export]",
          "pub enum Fill {",
          "  Solid(string),",
          "  None,",
          "}",
          "",
          "#[export]",
          "pub fn area(r: Rect) -> i32 {",
          "  r.w * r.h",
          "}",
          "",
          "#[export]",
          "pub fn cost(r: Rect, f: Fill) -> i32 {",
          "  match f {",
          "    Fill.Solid(label) => area(r) * (label.len() as i32),",
          "    Fill.None => area(r),",
          "  }",
          "}",
          "",
        ].join("\n"),
      );
      const run = rhoIn(project, "build", "--lib", "--shared", "--out", "dist");
      assert.equal(run.status, 0, run.stderr);
      // The d.ts law: every exported type's class surface on the module
      // object — the struct a constructor plus instance interface, the enum
      // a validated builder namespace — and no rho_* identifiers anywhere.
      const dts = readFileSync(join(project, "dist", "shapes.d.ts"), "utf8");
      assert.match(dts, /Rect: ShapesRectCtor;/, "the module object carries the struct's constructor");
      assert.match(dts, /export interface ShapesRectObj \{/);
      assert.match(dts, /free\(\): void;/);
      assert.match(dts, /new: \(fields: ShapesRect\) => ShapesRectObj;/);
      assert.match(dts, /Fill: ShapesFillCtor;/, "the module object carries the enum's constructor");
      assert.match(dts, /new: \(value: ShapesFill\) => ShapesFill;/);
      assert.match(dts, /Solid: \(f0: string\) => ShapesFill;/, "the enum's variant builder is declared");
      // The wire protocol (the rho_* accessors) never appears; the
      // CoreExports interface's identity members (__rho_core_version,
      // g_heap_ptr) are the loader's documented inputs, not protocol noise.
      assert.ok(
        !/\brho_(alloc|drop|dup|raw_alloc|abi_[a-z_]+|str_[a-z_]+|map_[a-z_]+|set_[a-z_]+|bytes_[a-z_]+|array_[a-z_]+|weak_[a-z_]+|print[a-z_]*|read_line|fmt_[a-z_]+|hash|ht_[a-z_]+|class_[a-z_]+|gc_[a-z_]+)\b/.test(dts),
        "no rho_* wire-protocol identifiers in the declarations",
      );
      // The runtime law: construction lands in the shared heap, an instance
      // passes by pointer (ownership transfers — a call consumes the
      // instance, so every call constructs a fresh one), free() releases a
      // value the host kept — and the enum constructs through the same
      // class law, both spellings.
      const mod = await import(pathToFileURL(join(project, "dist", "shapes.js")).href);
      const m = await mod.default({ core: await makeCore() });
      const r = m.Rect.new({ w: 5, h: 6 });
      assert.equal(r.w, 5);
      assert.equal(r.h, 6);
      assert.equal(m.area(r), 30, "the instance crosses by pointer (ownership transfers)");
      assert.equal(m.cost(m.Rect.new({ w: 5, h: 6 }), m.Fill.Solid("ab")), 60, "the enum constructs through new");
      assert.equal(m.cost(m.Rect.new({ w: 5, h: 6 }), m.Fill.None()), 30, "the payload-less variant builds");
      assert.equal(m.cost({ w: 5, h: 6 }, { tag: "Solid", f0: "abc" }), 90, "the plain tagged shapes pass unchanged");
      const kept = m.Rect.new({ w: 2, h: 3 });
      kept.w = 10;
      assert.equal(m.area({ w: kept.w, h: kept.h }), 30, "the field accessors read the shared memory");
      assert.equal(m.liveObjects(), 1, "the kept instance is the host's until free()");
      kept.free();
      assert.equal(m.liveObjects(), 0, "free() releases the constructed value");
      // A violating construction is refused by name before anything crosses.
      assert.throws(
        () => m.Rect.new({ w: "no", h: 6 }),
        (err) => {
          assert.ok(err instanceof TypeError);
          assert.match(err.message, /Rect\.new/);
          assert.match(err.message, /w/);
          return true;
        },
        "a bad field is refused naming the constructor and the field",
      );
    });
  });

  it("a manifest [web.views] section rides the package path: typed views through the npm loader", async () => {
    await inScratch(async (dir) => {
      // The [web] section is a project setting, so a library project can
      // opt its exports into view mode; the packaged glue is the same glue
      // `rho build --web` writes, views and all.
      const project = join(dir, "kernellib");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(
        join(project, "rho.toml"),
        ['[package]', 'name = "kernellib"', 'version = "0.1.0"', "", "[web.views]", "ramp = true", "", ""].join("\n"),
      );
      writeFileSync(
        join(project, "src", "main.rho"),
        [
          "pub fn ramp(n: i32) -> Array[i32] {",
          "  let mut a: Array[i32] = Array.new();",
          "  let mut i = 0;",
          "  while i < n {",
          "    a.push(i);",
          "    i += 1;",
          "  }",
          "  a",
          "}",
          "",
        ].join("\n"),
      );
      const run = rhoIn(project, "build", "--lib", "--shared", "--out", "dist");
      assert.equal(run.status, 0, run.stderr);
      const dts = readFileSync(join(project, "dist", "kernellib.d.ts"), "utf8");
      assert.match(dts, /ramp\(n: number\): Int32Array;/, "the exact class, view or copy");
      assert.match(dts, /release\(view: Int32Array\): void;/, "the release union spells this module's one view class");
      const mod = await import(pathToFileURL(join(project, "dist", "kernellib.js")).href);
      const lib = await mod.default({ core: await makeCore() });
      const v = lib.ramp(4);
      assert.ok(v instanceof Int32Array);
      assert.deepEqual([...v], [0, 1, 2, 3]);
      assert.equal(lib.liveObjects(), 1, "the view's object stays host-owned");
      lib.release(v);
      assert.equal(lib.liveObjects(), 0, "release(view) is the same law through the package loader");
    });
  });

  it("works from a single file too, named by the file's stem", async () => {
    await inScratch(async (dir) => {
      const source = join(dir, "textlib.rho");
      writeFileSync(source, "pub fn shout(s: string) -> string {\n  s + \"!\"\n}\n");
      const run = rhoIn(dir, "build", "--lib", "textlib.rho", "--out", "out");
      assert.equal(run.status, 0, run.stderr);
      for (const file of ["textlib.wasm", "textlib.js", "textlib.d.ts", "textlib.abi.json", "package.json"]) {
        assert.ok(readFileSync(join(dir, "out", file)).length > 0, `out/${file} must exist`);
      }
      const manifest = JSON.parse(readFileSync(join(dir, "out", "package.json"), "utf8"));
      assert.equal(manifest.name, "textlib", "the file stem names the package");
    });
  });

  it("the release artifact law: --names keeps the name section a --lib build strips", async () => {
    await inScratch(async (dir) => {
      const project = makeLibProject(dir);
      const stripped = rhoIn(project, "build", "--lib", "--out", "dist-plain");
      assert.equal(stripped.status, 0, stripped.stderr);
      const plain = new WebAssembly.Module(readFileSync(join(project, "dist-plain", "geomlib.wasm")));
      assert.equal(
        WebAssembly.Module.customSections(plain, "name").length,
        0,
        "a library package ships no name section by default",
      );
      const kept = rhoIn(project, "build", "--lib", "--out", "dist-names", "--names");
      assert.equal(kept.status, 0, kept.stderr);
      const named = new WebAssembly.Module(readFileSync(join(project, "dist-names", "geomlib.wasm")));
      assert.ok(
        WebAssembly.Module.customSections(named, "name").length > 0,
        "--names keeps the name section for profilers",
      );
    });
  });

  it("defaults the output directory to dist/", async () => {
    await inScratch(async (dir) => {
      const project = makeLibProject(dir);
      const run = rhoIn(project, "build", "--lib");
      assert.equal(run.status, 0, run.stderr);
      assert.ok(readFileSync(join(project, "dist", "geomlib.wasm")).length > 0);
    });
  });

  it("refuses the single-file flags: the artifact set is the shape", async () => {
    await inScratch(async (dir) => {
      const project = makeLibProject(dir);
      const withO = rhoIn(project, "build", "--lib", "-o", "x.wasm");
      assert.equal(withO.status, 2);
      assert.match(withO.stderr, /--lib.*-o.*cannot combine/);
      const withWeb = rhoIn(project, "build", "--lib", "--web");
      assert.equal(withWeb.status, 2);
      assert.match(withWeb.stderr, /--lib.*--web.*cannot combine/);
      const withDts = rhoIn(project, "build", "--lib", "--dts");
      assert.equal(withDts.status, 2);
      assert.match(withDts.stderr, /--lib.*--dts.*cannot combine/);
    });
  });

  it("builds the examples/projects/library vendored library — the documented miniature", async () => {
    await inScratch(async (dir) => {
      // A copy, so the example tree stays clean (dist/ is gitignored, but a
      // test should not write into the source tree at all).
      const vendor = join(ROOT, "examples", "projects", "library", "vendor", "geomlib");
      const copy = join(dir, "geomlib");
      spawnSync("cp", ["-R", vendor, copy], { encoding: "utf8" });
      const run = rhoIn(copy, "build", "--lib", "--shared", "--out", "dist");
      assert.equal(run.status, 0, run.stderr);
      const mod = await import(pathToFileURL(join(copy, "dist", "geomlib.js")).href);
      const lib = await mod.default({ core: await makeCore() });
      assert.equal(lib.area(5, 6), 30);
      assert.equal(lib.describe(5, 6), "rect 5x6 area 30");
      assert.equal(lib.liveObjects(), 0);
    });
  });

  it("a program build is unchanged: main still exports with its _start wrapper", async () => {
    await inScratch(async (dir) => {
      const project = makeLibProject(dir);
      const run = rhoIn(project, "build", "-o", "prog.wasm");
      assert.equal(run.status, 0, run.stderr);
      const mod = new WebAssembly.Module(readFileSync(join(project, "prog.wasm")));
      const names = WebAssembly.Module.exports(mod).map((e) => e.name);
      assert.ok(names.includes("main"));
      assert.ok(names.includes("_start"));
      // The program law is unchanged: main and the pub exports ride together.
      assert.ok(names.includes("twice"), "a program build exports its pub fns beside main");
      assert.ok(!names.includes("deadHelper"), "unreachable code is tree-shaken here too");
    });
  });

  it("two libraries' artifact sets coexist in one strict TypeScript app — the multi-module law, proven", async () => {
    await inScratch(async (dir) => {
      // Library one: a single-file lib (named by the file's stem). Library
      // two: a manifest project (named by the package name). Each carries a
      // pub fn with NAMED parameters, so the ABI v2 names ride the
      // declarations the app calls through.
      writeFileSync(
        join(dir, "gpio.rho"),
        [
          "pub fn setPin(pin: i32, high: bool) -> i32 {",
          "  if high { pin } else { 0 - pin }",
          "}",
          "",
          "pub fn pulse(width: i64) -> i64 {",
          "  width * 2",
          "}",
          "",
          "pub fn scale(ys: Array[i32], k: i32) -> Array[i32] {",
          "  let mut out: Array[i32] = Array.new();",
          "  let mut i = 0;",
          "  while i < ys.len() {",
          "    out.push(ys.get(i) * k);",
          "    i += 1;",
          "  }",
          "  out",
          "}",
          "",
        ].join("\n"),
      );
      const project = join(dir, "sensorpack");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "sensorpack"\nversion = "0.1.0"\n');
      writeFileSync(
        join(project, "src", "main.rho"),
        [
          "pub fn readChannel(ch: i32) -> i32 {",
          "  ch + 1",
          "}",
          "",
          "pub fn smooth(xs: Array[f32]) -> Array[f32] {",
          "  let mut out: Array[f32] = Array.new();",
          "  let mut i = 0;",
          "  while i < xs.len() {",
          "    out.push(xs.get(i) * 0.5);",
          "    i += 1;",
          "  }",
          "  out",
          "}",
          "",
        ].join("\n"),
      );
      const gpioBuild = rhoIn(dir, "build", "--lib", "--shared", "gpio.rho", "--out", "gpio-dist");
      assert.equal(gpioBuild.status, 0, gpioBuild.stderr);
      // `--out` is relative to the command's working directory, so the
      // artifact sets land side by side, exactly two installed packages'
      // shape.
      const packBuild = rhoIn(project, "build", "--lib", "--shared", "--out", "../sensorpack-dist");
      assert.equal(packBuild.status, 0, packBuild.stderr);
      // The naming law visible in the artifacts: each set names ITS module —
      // the stem for the single file, the package name for the project —
      // never a generic shared name two libraries could collide on.
      const gpioDts = readFileSync(join(dir, "gpio-dist", "gpio.d.ts"), "utf8");
      const packDts = readFileSync(join(dir, "sensorpack-dist", "sensorpack.d.ts"), "utf8");
      assert.match(gpioDts, /export interface GpioRhoModule \{/);
      assert.match(gpioDts, /setPin\(pin: number, high: boolean\): number;/, "the ABI v2 source names in the glue d.ts");
      assert.match(gpioDts, /pulse\(width: bigint \| number\): bigint;/);
      assert.match(gpioDts, /scale\(ys: readonly number\[\] \| Int32Array, k: number\): Int32Array;/, "the readonly plain-array arm on a collection parameter (the wrapper only reads a parameter), the exact class on its result");
      assert.match(packDts, /export interface SensorpackRhoModule \{/);
      assert.match(packDts, /readChannel\(ch: number\): number;/);
      assert.match(packDts, /smooth\(xs: readonly number\[\] \| Float32Array\): Float32Array;/);
      // The generated package.json resolves each set's own named files: two
      // such packages installed side by side resolve independently, never to
      // a shared generic artifact.
      for (const [manifestPath, stem] of [
        [join(dir, "gpio-dist", "package.json"), "gpio"],
        [join(dir, "sensorpack-dist", "package.json"), "sensorpack"],
      ]) {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
        assert.deepEqual(manifest.exports, {
          ".": { types: `./${stem}.d.ts`, default: `./${stem}.js` },
        });
        assert.equal(manifest.types, `./${stem}.d.ts`);
        assert.ok(!manifest.exports["."].default.includes("index"), "no generic entry point");
      }

      // The consumer: ONE strict TypeScript source importing BOTH artifact
      // sets, typed by their module-prefixed surfaces, calling through the
      // named parameters, asserting the results.
      writeFileSync(
        join(dir, "app.mts"),
        [
          "// Consumes TWO rho library artifact sets in one strict TS app.",
          'import loadGpio, { type GpioRhoModule, type GpioCoreExports } from "./gpio-dist/gpio.js";',
          'import loadPack, { type SensorpackRhoModule, type SensorpackCoreExports } from "./sensorpack-dist/sensorpack.js";',
          "",
          "const wasi = { wasi_snapshot_preview1: { fd_write() {}, fd_read() { return new Uint8Array(0); }, proc_exit() {} } };",
          "const bytes = await (await import(\"node:fs/promises\")).readFile(\"./core-provider.wasm\");",
          "const coreModule = new WebAssembly.Module(bytes);",
          "const a = new WebAssembly.Instance(coreModule, wasi).exports as GpioCoreExports;",
          "const b = new WebAssembly.Instance(coreModule, wasi).exports as SensorpackCoreExports;",
          "const gpio: GpioRhoModule = await loadGpio({ core: a });",
          "const pack: SensorpackRhoModule = await loadPack({ core: b });",
          "const pin: number = gpio.setPin(5, true);",
          "const echo: bigint = gpio.pulse(21n);",
          "const ch: number = pack.readChannel(41);",
          "// The collection cells, typed: a plain array in, a typed array in,",
          "// and each result is the exact typed-array class the d.ts spells.",
          "const scaled: Int32Array = gpio.scale([1, 2, 3], 10);",
          "const smoothed: Float32Array = pack.smooth(new Float32Array([2.0, 4.0]));",
          "if (pin !== 5 || echo !== 42n || ch !== 42) {",
          '  throw new Error(`cross-module calls wrong: ${pin} ${echo} ${ch}`);',
          "}",
          "if (scaled[2] !== 30 || smoothed[1] !== 2.0) {",
          '  throw new Error(`collection calls wrong: ${scaled[2]} ${smoothed[1]}`);',
          "}",
          "console.log(`setPin=${pin} pulse=${echo} readChannel=${ch} scale=${scaled[2]} smooth=${smoothed[1]} live=${gpio.liveObjects()} ${pack.liveObjects()}`);",
          "",
        ].join("\n"),
      );
      // Each dynamic library loads against its own core instance: ONE
      // provider artifact (the compiler's provider mode, written beside the
      // app), instantiated twice — two shared heaps, no interference.
      
      writeFileSync(join(dir, "core-provider.wasm"), makeCoreWasm());
      const typesRoots = join(ROOT, "node_modules", "@types");
      writeFileSync(
        join(dir, "tsconfig.json"),
        JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              module: "NodeNext",
              moduleResolution: "NodeNext",
              noEmit: true,
              strict: true,
              types: ["node"],
              typeRoots: [typesRoots],
            },
            include: ["app.mts"],
          },
          null,
          2,
        ),
      );
      const tscBin = join(ROOT, "node_modules", ".bin", "tsc");
      if (!existsSync(tscBin)) {
        // typescript is a workspace dev dependency; without it the artifact
        // assertions above still pin the naming law.
        return;
      }
      const checked = spawnSync(tscBin, ["-p", "."], { encoding: "utf8", cwd: dir });
      assert.equal(
        checked.status,
        0,
        `tsc --strict rejected the two-library app:\n${checked.stdout}\n${checked.stderr}`,
      );
      // And the app runs: both modules answer, both heaps stay clean.
      const run = spawnSync(process.execPath, [join(dir, "app.mts")], { encoding: "utf8", cwd: dir });
      assert.equal(run.status, 0, `the two-library app failed:\n${run.stderr}`);
      assert.match(run.stdout, /setPin=5 pulse=42 readChannel=42 scale=30 smooth=2 live=0 0/);
    });
  });

  it("i64 types end-to-end: the parameter takes bigint or a safe integer number, results stay bigint, an Array[i64] crosses as BigInt64Array, and the extern direction hands the host bigints", async () => {
    await inScratch(async (dir) => {
      // One library carrying every i64 surface the boundary maps: a scalar
      // parameter and result, the identity for the exact-extremes round
      // trip, an Array[i64] parameter and result, and an extern whose i64s
      // cross back through the host.
      writeFileSync(
        join(dir, "wide.rho"),
        [
          "pub fn pulse(width: i64) -> i64 {",
          "  width * 2",
          "}",
          "",
          "pub fn echo64(v: i64) -> i64 {",
          "  v",
          "}",
          "",
          "pub fn evens(xs: Array[i64]) -> Array[i64] {",
          "  let mut out: Array[i64] = Array.new();",
          "  let mut i = 0;",
          "  while i < xs.len() {",
          "    let v = xs.get(i);",
          "    if v % 2 == 0 {",
          "      out.push(v);",
          "    }",
          "    i += 1;",
          "  }",
          "  out",
          "}",
          "",
          'extern "host" fn tick(t: i64) -> i64;',
          "",
          "pub fn tickTwice(t: i64) -> i64 {",
          "  tick(tick(t))",
          "}",
          "",
        ].join("\n"),
      );
      const build = rhoIn(dir, "build", "--lib", "--shared", "wide.rho", "--out", "wide-dist");
      assert.equal(build.status, 0, build.stderr);
      // The core instance: one provider, instantiated in the app itself.
      
      writeFileSync(join(dir, "core-provider.wasm"), makeCoreWasm());
      // The declarations spell bigint for every i64 cell — scalar, array
      // element, and the extern both directions — never number.
      const dts = readFileSync(join(dir, "wide-dist", "wide.d.ts"), "utf8");
      // The glue's i64 law in the artifact: the safe-integer union on every
      // parameter (scalar and plain-array element), the exact bigint on every
      // result, and the extern side unchanged (the module is the caller
      // there — the engine hands the host a bigint and takes one back).
      assert.match(dts, /pulse\(width: bigint \| number\): bigint;/);
      assert.match(dts, /echo64\(v: bigint \| number\): bigint;/);
      assert.match(dts, /evens\(xs: readonly \(bigint \| number\)\[\] \| BigInt64Array\): BigInt64Array;/, "the Array[i64] union on the parameter (the plain-array arm readonly — the wrapper only reads a parameter), the exact class on the result");
      assert.match(dts, /"tick"\(t: bigint\): bigint;/, "the extern's i64s spell bigint on the import side too");

      // The positive consumer: ONE strict TypeScript source passing BigInt
      // in, reading bigints back, typing the extern host object from the
      // generated interface.
      writeFileSync(
        join(dir, "app.mts"),
        [
          "// Consumes one rho library: i64 parameters take bigint or a safe",
          "// integer number; every i64 result types as bigint.",
          'import loadWide, { type WideRhoModule, type WideRhoImports, type WideCoreExports } from "./wide-dist/wide.js";',
          "",
          "const wasi = { wasi_snapshot_preview1: { fd_write() {}, fd_read() { return new Uint8Array(0); }, proc_exit() {} } };",
          "const bytes = await (await import(\"node:fs/promises\")).readFile(\"./core-provider.wasm\");",
          "const core = new WebAssembly.Instance(new WebAssembly.Module(bytes), wasi).exports as WideCoreExports;",
          "const imports: WideRhoImports = {",
          "  host: {",
          "    // The extern's i64s are bigints: the host receives one and returns one.",
          "    tick: (t) => t + 1n,",
          "  },",
          "};",
          "// The core instance rides the options beside the host imports: the",
          "// extern namespace is still this module's own import.",
          "const m: WideRhoModule = await loadWide({ core, imports });",
          "",
          "// Scalars: a bigint goes in, a bigint comes back — at the extremes",
          "// too. A plain safe integer number crosses the same way (the glue",
          "// converts with BigInt(v)); the result type is bigint either way.",
          "const doubled: bigint = m.pulse(21n);",
          "const doubledNumber: bigint = m.pulse(21);",
          "const lo: bigint = m.echo64(-(2n ** 63n));",
          "const hi: bigint = m.echo64(2n ** 63n - 1n);",
          "",
          "// Array[i64]: the parameter takes the plain array (bigint or safe",
          "// integer elements) or the exact class; the result is the",
          "// BigInt64Array the d.ts spells.",
          "const picked: BigInt64Array = m.evens(new BigInt64Array([1n, 2n, 3n, 4n]));",
          "const pickedPlain: BigInt64Array = m.evens([10n, 15n, 20n]);",
          "const pickedNumbers: BigInt64Array = m.evens([3, 8, 7]);",
          "",
          "// The extern direction at runtime: the host saw a BigInt, answered a BigInt.",
          "const ticked: bigint = m.tickTwice(40n);",
          "",
          "if (doubled !== 42n || doubledNumber !== 42n || lo !== -(2n ** 63n) || hi !== 2n ** 63n - 1n) {",
          "  throw new Error(`scalar round-trip wrong: ${doubled} ${doubledNumber} ${lo} ${hi}`);",
          "}",
          "if (!(picked instanceof BigInt64Array) || picked[0] !== 2n || picked[1] !== 4n) {",
          '  throw new Error("the Array[i64] result is not the BigInt64Array the d.ts spells");',
          "}",
          "if (pickedPlain[0] !== 10n || pickedPlain[1] !== 20n) {",
          '  throw new Error("the plain bigint[] parameter path is wrong");',
          "}",
          "if (pickedNumbers.length !== 1 || pickedNumbers[0] !== 8n) {",
          '  throw new Error("the plain number[] parameter path is wrong");',
          "}",
          "if (ticked !== 42n) {",
          "  throw new Error(`extern round-trip wrong: ${ticked}`);",
          "}",
          "console.log(`wide ok: pulse=${doubled} num=${doubledNumber} lo=${lo} hi=${hi} evens=${picked[0]},${picked[1]} plain=${pickedPlain[0]} tick=${ticked} live=${m.liveObjects()}`);",
          "",
        ].join("\n"),
      );
      // Each dynamic library loads against its own core instance: ONE
      // provider artifact (the compiler's provider mode, written beside the
      // app), instantiated twice — two shared heaps, no interference.
      
      writeFileSync(join(dir, "core-provider.wasm"), makeCoreWasm());
      const typesRoots = join(ROOT, "node_modules", "@types");
      writeFileSync(
        join(dir, "tsconfig.json"),
        JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              module: "NodeNext",
              moduleResolution: "NodeNext",
              noEmit: true,
              strict: true,
              types: ["node"],
              typeRoots: [typesRoots],
            },
            include: ["app.mts"],
          },
          null,
          2,
        ),
      );
      const tscBin = join(ROOT, "node_modules", ".bin", "tsc");
      if (!existsSync(tscBin)) {
        // typescript is a workspace dev dependency; without it the artifact
        // assertions above still pin the declaration law.
        return;
      }
      const checked = spawnSync(tscBin, ["-p", "."], { encoding: "utf8", cwd: dir });
      assert.equal(
        checked.status,
        0,
        `tsc --strict rejected the bigint app:\n${checked.stdout}\n${checked.stderr}`,
      );
      // And the app runs: every cell round-trips, the heap stays clean.
      const run = spawnSync(process.execPath, [join(dir, "app.mts")], { encoding: "utf8", cwd: dir });
      assert.equal(run.status, 0, `the bigint app failed:\n${run.stderr}`);
      assert.match(run.stdout, /wide ok: pulse=42 num=42 lo=-9223372036854775808 hi=9223372036854775807 evens=2,4 plain=10 tick=42 live=0/);


      // The negative: the type-level union is exactly bigint | number — a
      // numeric string cannot compile (a fractional or unsafe number passes
      // the TYPE check and is the runtime TypeError's business, pinned in
      // web.test.mjs's i64 law test), while the plain safe integer
      // `m.pulse(21)` compiles (it crossed above). The extern direction is
      // untouched: results stay bigint, so a host answering a number is an
      // error the same way it always was.
      writeFileSync(
        join(dir, "bad.mts"),
        [
          "// Every call below must be a tsc error: the i64 parameter union is",
          "// exactly bigint | number, the i64 result row stays bigint, and the",
          "// core instance is required (a dynamic library loads against one).",
          'import loadWide, { type WideRhoImports } from "./wide-dist/wide.js";',
          "",
          "const m = await loadWide();",
          'm.pulse("21");',
          "",
          "const badImports: WideRhoImports = {",
          "  host: { tick: () => 7 },",
          "};",
          "export { badImports };",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "tsconfig.bad.json"),
        JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              module: "NodeNext",
              moduleResolution: "NodeNext",
              noEmit: true,
              strict: true,
              types: ["node"],
              typeRoots: [typesRoots],
            },
            include: ["bad.mts"],
          },
          null,
          2,
        ),
      );
      const rejected = spawnSync(tscBin, ["-p", "tsconfig.bad.json"], { encoding: "utf8", cwd: dir });
      assert.notEqual(rejected.status, 0, "tsc must reject a numeric string on an i64 parameter");
      const tscOut = `${rejected.stdout}\n${rejected.stderr}`;
      // tsc prints the union in its own member order (number | bigint).
      const pulseErrors = [...tscOut.matchAll(/error TS2345: Argument of type '([^']+)' is not assignable to parameter of type '(?:bigint \| number|number \| bigint)'/g)];
      assert.deepEqual(
        pulseErrors.map((m) => m[1]),
        ["string"],
        "the numeric string is refused by the union:\n" + tscOut,
      );
      assert.match(tscOut, /TS2322.*number.*not assignable.*bigint/, "the extern host object is checked the same way");
    });
  });
});

describe("rho build --lib: the standalone default shape", () => {
  /**
   * The default shape's consumption miniatures. `STANDALONE_LIB` carries
   * every argument/return kind the boundary maps — a plain pub struct
   * inside fn signatures, strings, f64, i64 scalars and arrays, and a
   * view-mode export — plus the [package] metadata the package.json spells
   * verbatim. `SHAPE_LIB` carries the exported-type class surface (the
   * module's export marking is one law per module: a module with any
   * #[export] item exports exactly its #[export] surface, so the two laws
   * live in two libraries here, the way two packages would ship).
   */
  const STANDALONE_LIB = [
    "pub struct Vec2 {",
    "  x: f64,",
    "  y: f64,",
    "}",
    "",
    "pub fn dot(a: Vec2, b: Vec2) -> f64 {",
    "  a.x * b.x + a.y * b.y",
    "}",
    "",
    "pub fn scale(v: Vec2, k: f64) -> Vec2 {",
    "  Vec2 { x: v.x * k, y: v.y * k }",
    "}",
    "",
    "pub fn pad(s: string, w: i32) -> string {",
    "  let n = w - s.len() as i32;",
    "  if n <= 0 {",
    "    return s;",
    "  }",
    '  let mut out = "";',
    "  let mut i = 0;",
    "  while i < n {",
    '    out += " ";',
    "    i += 1;",
    "  }",
    "  out + s",
    "}",
    "",
    "pub fn pulse(width: i64) -> i64 {",
    "  width * 2",
    "}",
    "",
    "pub fn evens(xs: Array[i64]) -> Array[i64] {",
    "  let mut out: Array[i64] = Array.new();",
    "  let mut i = 0;",
    "  while i < xs.len() {",
    "    let v = xs.get(i);",
    "    if v % 2 == 0 {",
    "      out.push(v);",
    "    }",
    "    i += 1;",
    "  }",
    "  out",
    "}",
    "",
    "pub fn ramp(n: i32) -> Array[i32] {",
    "  let mut a: Array[i32] = Array.new();",
    "  let mut i = 0;",
    "  while i < n {",
    "    a.push(i);",
    "    i += 1;",
    "  }",
    "  a",
    "}",
    "",
  ].join("\n");

  const SHAPE_LIB = [
    "#[export]",
    "pub struct Rect {",
    "  w: i32,",
    "  h: i32,",
    "}",
    "",
    "#[export]",
    "pub fn area(r: Rect) -> i32 {",
    "  r.w * r.h",
    "}",
    "",
  ].join("\n");

  function makeStandaloneProject(dir, manifestBody) {
    const project = join(dir, "geomlib");
    mkdirSync(join(project, "src"), { recursive: true });
    writeFileSync(join(project, "rho.toml"), manifestBody);
    writeFileSync(join(project, "src", "main.rho"), STANDALONE_LIB);
    return project;
  }

  function makeShapeProject(dir) {
    const project = join(dir, "shapeslib");
    mkdirSync(join(project, "src"), { recursive: true });
    writeFileSync(join(project, "rho.toml"), '[package]\nname = "shapeslib"\nversion = "1.0.0"\n');
    writeFileSync(join(project, "src", "main.rho"), SHAPE_LIB);
    return project;
  }

  it("writes the artifact set with a complete package.json spelled from the [package] table", async () => {
    await inScratch(async (dir) => {
      const project = makeStandaloneProject(
        dir,
        [
          "[package]",
          'name = "geomlib"',
          'version = "2.3.1"',
          'description = "The geometry miniature of the standalone shape"',
          'license = "MIT"',
          "",
          "[web.views]",
          "ramp = true",
          "",
        ].join("\n"),
      );
      const run = rhoIn(project, "build", "--lib", "--out", "dist");
      assert.equal(run.status, 0, run.stderr);
      for (const file of ["geomlib.wasm", "geomlib.js", "geomlib.d.ts", "geomlib.abi.json", "package.json"]) {
        assert.ok(readFileSync(join(project, "dist", file)).length > 0, `dist/${file} must exist and be non-empty`);
      }
      const manifest = JSON.parse(readFileSync(join(project, "dist", "package.json"), "utf8"));
      // Every field is final: the [package] table's words ride verbatim, the
      // structure is the publishable ES-module shape, and nothing awaits a
      // hand edit.
      assert.equal(manifest.name, "geomlib");
      assert.equal(manifest.version, "2.3.1", "the [package] version, not a placeholder");
      assert.equal(manifest.description, "The geometry miniature of the standalone shape");
      assert.equal(manifest.type, "module");
      assert.deepEqual(manifest.exports, {
        ".": { types: "./geomlib.d.ts", default: "./geomlib.js" },
        "./package.json": "./package.json",
      });
      assert.equal(manifest.types, "./geomlib.d.ts");
      assert.deepEqual(manifest.files, ["geomlib.wasm", "geomlib.js", "geomlib.d.ts", "geomlib.abi.json"]);
      assert.ok(manifest.engines.node.length > 0, "the engines floor is spelled");
      assert.equal(manifest.sideEffects, false);
      assert.equal(manifest.license, "MIT", "the [package] license, not an invented grant");
      // No runtime dependency: the glue carries its machinery. And the
      // tooling marker names the wasm and the standalone shape.
      assert.equal(manifest.dependencies, undefined, "no undeclared runtime import rides the manifest");
      assert.deepEqual(manifest.rho, {
        abi: `${RHO_ABI_MAJOR}.${RHO_ABI_MINOR}`,
        module: "./geomlib.wasm",
        shape: "standalone",
      });
    });
  });

  it("defaults the package fields when the [package] table spells none", async () => {
    await inScratch(async (dir) => {
      const project = makeStandaloneProject(dir, '[package]\nname = "geomlib"\nversion = "0.1.0"\n');
      const run = rhoIn(project, "build", "--lib", "--out", "dist");
      assert.equal(run.status, 0, run.stderr);
      const manifest = JSON.parse(readFileSync(join(project, "dist", "package.json"), "utf8"));
      // The generated lines state facts, never instructions: the
      // description names the library, and the license is npm's own
      // spelling for a grant the author has not made.
      assert.equal(manifest.description, "rho library geomlib");
      assert.equal(manifest.license, "UNLICENSED");
    });
  });

  it("builds a static module: no rho.core import, the abi.json records the static link", async () => {
    await inScratch(async (dir) => {
      const project = makeStandaloneProject(
        dir,
        '[package]\nname = "geomlib"\nversion = "0.1.0"\n\n[web.views]\nramp = true\n',
      );
      const run = rhoIn(project, "build", "--lib", "--out", "dist");
      assert.equal(run.status, 0, run.stderr);
      const wasm = readFileSync(join(project, "dist", "geomlib.wasm"));
      const mod = new WebAssembly.Module(wasm);
      // The static shape: no shared-core import — the module carries its own
      // runtime and memory. A non-printing, extern-free library names no
      // WASI import either.
      for (const imp of WebAssembly.Module.imports(mod)) {
        assert.ok(imp.module !== "rho.core", "no rho.core import on the standalone shape");
      }
      const abiJson = JSON.parse(readFileSync(join(project, "dist", "geomlib.abi.json"), "utf8"));
      assert.equal(abiJson.link, "static");
      assert.equal(abiJson.memory, undefined, "the static shape carries no relocation law");
      // The generated glue imports nothing: the runtime machinery is frozen
      // into the file.
      const js = readFileSync(join(project, "dist", "geomlib.js"), "utf8");
      assert.ok(!js.includes('@play-rho/runtime'), "no bare-specifier runtime import in the standalone glue");
      assert.match(js, /const \{ /, "the machinery binds off the frozen bundle");
    });
  });

  it("generates the direct named exports and the module-object default", async () => {
    await inScratch(async (dir) => {
      const project = makeStandaloneProject(
        dir,
        '[package]\nname = "geomlib"\nversion = "0.1.0"\n\n[web.views]\nramp = true\n',
      );
      const run = rhoIn(project, "build", "--lib", "--out", "dist");
      assert.equal(run.status, 0, run.stderr);
      const js = readFileSync(join(project, "dist", "geomlib.js"), "utf8");
      assert.match(js, /const GeomlibPackage = await loadGeomlib\(\);/, "the module initializes once, at import");
      assert.match(js, /export const dot = GeomlibPackage\.dot;/, "one direct named export per exported function/member");
      assert.match(js, /export const liveObjects = GeomlibPackage\.liveObjects;/, "the module-object members ride too");
      assert.match(js, /export default GeomlibPackage;/, "the module object is the default export");
      assert.match(js, /export async function loadGeomlib\(/, "the load entry stays for hosts managing bytes themselves");
      assert.match(js, /export function compileGeomlib\(source\)/, "the compile entry stays");
      const dts = readFileSync(join(project, "dist", "geomlib.d.ts"), "utf8");
      assert.match(dts, /export declare const dot: GeomlibRhoModule\["dot"\];/, "each named export types off the module interface");
      assert.match(dts, /declare const GeomlibPackage: GeomlibRhoModule;/, "the default export is the module object");
      assert.match(dts, /export default GeomlibPackage;/);
      assert.match(dts, /export declare function loadGeomlib\(source\?: BufferSource \| WebAssembly\.Module \| GeomlibLoadOptions \| null/);
      assert.match(dts, /export declare function compileGeomlib\(source: BufferSource\): WebAssembly\.Module;/);
      assert.match(dts, /export interface GeomlibRhoModule \{/);
    });
  });

  it("consumes from Node with no core: the named exports and the default module object answer", async () => {
    await inScratch(async (dir) => {
      const project = makeStandaloneProject(
        dir,
        '[package]\nname = "geomlib"\nversion = "0.1.0"\n\n[web.views]\nramp = true\n',
      );
      const run = rhoIn(project, "build", "--lib", "--out", "dist");
      assert.equal(run.status, 0, run.stderr);
      // The class-surface law rides its own library (the export marking is
      // one law per module): a second standalone package beside the first.
      const shapesRun = rhoIn(makeShapeProject(dir), "build", "--lib", "--out", "dist");
      assert.equal(shapesRun.status, 0, shapesRun.stderr);
      const shapes = await import(pathToFileURL(join(dir, "shapeslib", "dist", "shapeslib.js")).href);
      // The standalone glue imports nothing, so the import works from
      // anywhere — no node_modules walk can matter.
      const mod = await import(pathToFileURL(join(project, "dist", "geomlib.js")).href);
      // The direct named exports answer with the boundary's exact laws: the
      // plain struct shape crosses as an object both directions, the string
      // pads, the i64 scalars stay bigint, the Array[i64] result is the
      // BigInt64Array class, and the exported type constructs through its
      // class and frees clean.
      assert.equal(mod.dot({ x: 2, y: 3 }, { x: 4, y: 5 }), 23);
      const scaled = mod.scale({ x: 3, y: 4 }, 2);
      assert.deepEqual({ x: scaled.x, y: scaled.y }, { x: 6, y: 8 });
      assert.equal(mod.pad("x", 4), "   x");
      assert.equal(mod.pulse(21n), 42n, "the i64 result stays bigint");
      const picked = mod.evens(new BigInt64Array([1n, 2n, 3n, 4n]));
      assert.ok(picked instanceof BigInt64Array, "the Array[i64] result is the exact class");
      assert.deepEqual([...picked], [2n, 4n]);
      // The view law: the view-mode result rides module memory, release()
      // hands it back, and the leak counter sees the whole story.
      const v = mod.ramp(4);
      assert.ok(v instanceof Int32Array);
      assert.deepEqual([...v], [0, 1, 2, 3]);
      assert.equal(mod.liveObjects(), 1, "the view's object stays host-owned");
      mod.release(v);
      assert.equal(mod.liveObjects(), 0);
      // The exported type's class, through the second package's named
      // surface: construction, the pointer crossing (a call CONSUMES the
      // instance), free() for a value the host kept.
      const r = shapes.Rect.new({ w: 5, h: 6 });
      assert.equal(shapes.liveObjects(), 1, "a constructed instance is the host's");
      assert.equal(shapes.area(r), 30, "the class instance crosses by pointer");
      assert.equal(shapes.liveObjects(), 0, "the call consumed the instance");
      const kept = shapes.Rect.new({ w: 2, h: 3 });
      assert.equal(shapes.liveObjects(), 1, "a kept instance stays live");
      kept.free();
      assert.equal(shapes.liveObjects(), 0, "free() releases it");
      // The default module object carries the same validated methods, plus
      // the members the named surface does not spell (the raw memory).
      assert.equal(mod.default.dot({ x: 1, y: 1 }, { x: 1, y: 1 }), 2);
      assert.equal(mod.default.liveObjects(), 0);
      assert.ok(mod.default.memory instanceof WebAssembly.Memory);
      assert.equal(mod.memory, undefined, "the raw memory has no named export — the declarations give it no row");
      assert.equal(mod.buildId, "", "the build identity is a named value export");
      assert.equal(typeof mod.loadGeomlib, "function", "load<Name> stays a named export");
      assert.equal(typeof mod.compileGeomlib, "function", "compile<Name> stays a named export");
      assert.equal(typeof mod.default.trapState, "function");
      assert.deepEqual(mod.default.trapState(), { kind: 0, leaked: 0 });
    });
  });
});
