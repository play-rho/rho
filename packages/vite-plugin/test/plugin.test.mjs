/**
 * Tests for @play-rho/vite-plugin — the production path, no mocks:
 *
 * 1. A real `vite build` over the fixture app (index.ts imports app.rho,
 *    app.rho imports lib.rho, rho-env.ts supplies the externs), then the
 *    built output executes in Node and every documented value is asserted
 *    from the module's own exports — both boundary directions included.
 * 2. The generated .d.ts files type-check the app under `tsc --strict`,
 *    and refuse a consumer that imports a missing export or mis-types a
 *    result.
 * 3. A .rho compile error surfaces as a vite build failure carrying the
 *    file, the line:col and the compiler's own words.
 * 4. A module that declares externs without a configured externs module is
 *    a build error naming the pair and the remedy.
 */

import { describe, it } from "node:test";
import { createServer as createHttpServer } from "node:http";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build, createServer } from "vite";
import { rhoPlugin, generateModuleDeclarations } from "../dist/index.js";
import { compileProject } from "@play-rho/compiler";
import { installPackage, STD_PKG_ROOT, STD_UNITS_ROOT } from "../../cli/test/std-fixture.mjs";
import { SCRATCH_ROOT } from "../../../packages/cli/test/scratch-root.mjs";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
const FIXTURE = fileURLToPath(new URL("./fixture", import.meta.url));
const THREADS_FIXTURE = fileURLToPath(new URL("./fixture-threads", import.meta.url));
const STD_FIXTURE = fileURLToPath(new URL("./fixture-std", import.meta.url));
// The fixtures declare the standard library like any consumer: their
// rho.toml names the package, and the install under their node_modules
// links the repo's own checkout (laid out once, before any build).
installPackage(STD_FIXTURE, "@play-rho/std", STD_PKG_ROOT);
installPackage(THREADS_FIXTURE, "@play-rho/std", STD_PKG_ROOT);
const BROKEN = fileURLToPath(new URL("./fixture-broken", import.meta.url));
const TSC = join(PACKAGE, "node_modules", "typescript", "bin", "tsc");

/** Build the fixture app into a fresh temp dir; returns the output dir. */
async function buildFixture(extraPluginOptions) {
  const outDir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-build-"));
  await build({
    root: FIXTURE,
    logLevel: "silent",
    plugins: [rhoPlugin({ externs: "./rho-env.ts", ...extraPluginOptions })],
    build: {
      outDir,
      emptyOutDir: true,
      target: "es2022",
      rollupOptions: {
        input: join(FIXTURE, "index.ts"),
        output: { entryFileNames: "[name].js" },
        // A web app's html entry consumes the app code, so vite lets rollup
        // drop an unused entry's exports; this test consumes them like a
        // host would, so the signature stays.
        preserveEntrySignatures: "strict",
      },
    },
  });
  return outDir;
}

/**
 * Build an app into a fresh temp dir, its entry and plugin options given.
 * The generic shape the fixture-specific builders share.
 */
async function buildApp(root, input, pluginOptions) {
  const outDir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-app-"));
  await build({
    root,
    logLevel: "silent",
    plugins: [rhoPlugin(pluginOptions)],
    build: {
      outDir,
      emptyOutDir: true,
      target: "es2022",
      rollupOptions: {
        input,
        output: { entryFileNames: "[name].js" },
        preserveEntrySignatures: "strict",
      },
    },
  });
  return outDir;
}

/** The module's `sourceMappingURL` custom section, or undefined. */
function sourceMappingURLSection(wasm) {
  const readU32 = () => {
    let r = 0, s = 0;
    for (;;) {
      const b = wasm[i++];
      r |= (b & 0x7f) << s;
      s += 7;
      if (!(b & 0x80)) return r;
    }
  };
  let i = 8; // past the magic and version
  while (i < wasm.length) {
    const id = wasm[i++];
    const size = readU32();
    const end = i + size;
    if (id === 0) {
      const nameLen = readU32();
      const name = new TextDecoder().decode(wasm.subarray(i, i + nameLen));
      if (name === "sourceMappingURL") return new TextDecoder().decode(wasm.subarray(i + nameLen, end));
    }
    i = end;
  }
  return undefined;
}

describe("@play-rho/vite-plugin", () => {
  it("a vite build compiles the fixture, emits the wasm asset, and the output runs in Node", async () => {
    const outDir = await buildFixture();

    // The wasm binaries are build assets beside the chunk: one per .rho
    // file in the project graph's compiled root (app.rho; lib.rho is
    // flattened into it by the project driver).
    const assets = readdirSync(join(outDir, "assets"));
    const wasmAsset = assets.find((name) => name.startsWith("app") && name.endsWith(".wasm"));
    assert.ok(wasmAsset, `no app wasm asset in ${assets.join(", ")}`);
    const wasmBytes = readFileSync(join(outDir, "assets", wasmAsset));
    assert.equal(wasmBytes.readUInt32LE(0), 0x6d736100, "the asset is a wasm binary");

    // The built app runs in Node: the chunk instantiates the asset through
    // the glue's own loader and answers with real values from both
    // boundary directions.
    const mod = await import(pathToFileURL(join(outDir, "index.js")).href);
    assert.deepEqual(mod.results, {
      doubled: 84, // JS -> rho: twice(21); the extern env.scale doubles first
      hello: "<<rho:vite>>", // rho -> JS: env.tag wraps the string lib.rho built
      summed: 55n, // an i64 export crosses exactly, as a bigint: 1 + ... + 10
      status: 24, // main(): the program body ran, prints included
      printed: "rho ready\n", // captured through setWrite
      leaks: 0, // clean calls leave nothing behind
    });
  });

  it("a build emits the source map beside the wasm, and the section names the emitted asset", async () => {
    const outDir = await buildFixture();
    const assets = readdirSync(join(outDir, "assets"));
    const wasmAsset = assets.find((name) => name.startsWith("app") && name.endsWith(".wasm"));
    assert.ok(wasmAsset, `no app wasm asset in ${assets.join(", ")}`);
    // The map carries the section's own stable name — `app.wasm.map` —
    // emitted beside the hashed wasm asset, exactly where the section's
    // relative URL (resolved against the wasm's URL) lands.
    const mapAsset = assets.find((name) => name === "app.wasm.map");
    assert.ok(mapAsset, `no map asset beside ${wasmAsset} in ${assets.join(", ")}`);

    const map = JSON.parse(readFileSync(join(outDir, "assets", mapAsset), "utf8"));
    assert.equal(map.version, 3, "Source Map v3");
    assert.ok(map.sources.some((s) => s.endsWith("app.rho")), `the map names the .rho file: ${map.sources.join(", ")}`);
    assert.ok(
      map.sourcesContent.some((c) => c.includes("pub fn twice")),
      "the map embeds the source text",
    );
    assert.equal((map.mappings ?? "").includes(";"), false, "one mappings line — the wasm dialect");

    // The module's own section points at the emitted asset, so DevTools
    // resolves the URL the module itself carries.
    const wasmBytes = readFileSync(join(outDir, "assets", wasmAsset));
    assert.equal(sourceMappingURLSection(wasmBytes), mapAsset, "the section names the emitted map");

    // The emitted map reads through the runtime's independent decoder —
    // the cross-package contract the browser leg exercises through real
    // DevTools: the real compiler VLQ parses into the frame table, the
    // table is sorted and every row's source index is in range, and the
    // translation rewrites a frame at the first mapping to the source's
    // own first position.
    const { parseWasmSourceMap, translateWasmStack } = await import("@play-rho/runtime");
    const table = parseWasmSourceMap(JSON.stringify(map));
    assert.ok(table.frames.length > 0, `the map decodes to a frame table (${table.frames.length} rows)`);
    let prevOffset = -1;
    for (const row of table.frames) {
      const offset = Array.isArray(row) ? row[0] : row.offset;
      const source = Array.isArray(row) ? row[1] : row.source;
      assert.ok(offset > prevOffset, "the rows are in offset order");
      assert.ok(source >= 0 && source < table.sources.length, "every source index is in range");
      prevOffset = offset;
    }
    const first = table.frames[0];
    const firstOffset = Array.isArray(first) ? first[0] : first.offset;
    const stack = `    at f (wasm://wasm/ab12:wasm-function[1]:0x${firstOffset.toString(16)})`;
    const translated = translateWasmStack(stack, table);
    assert.doesNotMatch(translated, /wasm-function/, "the first mapping's frame rewrites to a .rho location");
  });

  it("the dev server serves the same module: ssrLoadModule answers like the build", async () => {
    const server = await createServer({
      root: FIXTURE,
      logLevel: "silent",
      plugins: [rhoPlugin({ externs: "./rho-env.ts" })],
      server: { middlewareMode: true, hmr: false },
    });
    try {
      const mod = await server.ssrLoadModule("/index.ts");
      assert.deepEqual(mod.results, {
        doubled: 84,
        hello: "<<rho:vite>>",
        summed: 55n,
        status: 24,
        printed: "rho ready\n",
        leaks: 0,
      });
    } finally {
      await server.close();
    }
  });

  it("the generated .d.ts matches the module's real surface, and tsc accepts the app", async () => {
    const outDir = await buildFixture();

    const appDts = readFileSync(join(FIXTURE, "app.rho.d.ts"), "utf8");
    for (const line of [
      "// Generated by @play-rho/vite-plugin from the module's rho_abi section — do not edit.",
      // The lazy runtime's shape: every export answers a
      // promise — the wasm loads on the first wrapper used.
      "export declare const twice: (n: number) => Promise<number>;",
      "export declare const greet: (name: string) => Promise<string>;",
      "export declare const total: (n: bigint | number) => Promise<bigint>;",
      "export declare const main: () => Promise<number>;",
      "export declare const liveObjects: () => Promise<number>;",
      "export declare function setWrite(write: (text: string, fd: number) => void): void;",
      "export interface AppRhoImports {",
      '"scale"(n: number): number;',
      '"tag"(name: string): string | null;',
    ]) {
      assert.ok(appDts.includes(line), `app.rho.d.ts must spell: ${line}`);
    }
    // The imported module gets its own declarations, main-free. The check
    // reads declaration lines, not raw substrings: since the trap law the
    // glue declarations carry the trapState doc comment, whose prose
    // mentions main ("a fresh main run clears it") without declaring it.
    const libDts = readFileSync(join(FIXTURE, "lib.rho.d.ts"), "utf8");
    assert.ok(libDts.includes("export declare const answer: () => Promise<number>;"), "lib.rho.d.ts declares answer");
    assert.ok(
      !libDts.split("\n").some((line) => line.startsWith("export declare") && line.includes("main")),
      "a library module declares no main",
    );
    assert.ok(libDts.includes("export declare const trapState:"), "the glue's trapState declaration ships");

    // The declarations cannot drift from the runtime surface: a module that
    // just re-exports app.rho exports exactly the names the .d.ts declares,
    // and each one is callable.
    const reexportDir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-reexport-"));
    try {
      for (const name of readdirSync(FIXTURE)) {
        if (name.endsWith(".rho") || name.endsWith(".ts") || name.endsWith(".json")) {
          cpSync(join(FIXTURE, name), join(reexportDir, name));
        }
      }
      writeFileSync(join(reexportDir, "index.ts"), `export * from "./app.rho";\n`);
      const reexportOut = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-reexport-out-"));
      await build({
        root: reexportDir,
        logLevel: "silent",
        plugins: [rhoPlugin({ externs: "./rho-env.ts" })],
        build: {
          outDir: reexportOut,
          emptyOutDir: true,
          target: "es2022",
          rollupOptions: {
            input: join(reexportDir, "index.ts"),
            output: { entryFileNames: "[name].js" },
            preserveEntrySignatures: "strict",
          },
        },
      });
      const surface = await import(pathToFileURL(join(reexportOut, "index.js")).href);
      const declared = [...appDts.matchAll(/export declare (?:const|function) (\w+)/g)].map((m) => m[1]);
      assert.ok(declared.length >= 6, `the declarations list the exports: ${declared}`);
      assert.deepEqual(
        Object.keys(surface).sort(),
        [...declared].sort(),
        "the built module's surface is exactly the .d.ts's declared surface",
      );
      for (const name of declared) {
        assert.equal(typeof surface[name], "function", `${name} is declared but not a function in the built module`);
      }
      assert.equal(await surface.twice(2), 8, "the re-exported pub fn answers through the built module");
    } finally {
      rmSync(reexportDir, { recursive: true, force: true, maxRetries: 5 });
    }

    // And TypeScript agrees: the app type-checks under strict.
    const typecheck = spawnSync(process.execPath, [TSC, "-p", FIXTURE], { encoding: "utf8" });
    assert.equal(
      typecheck.status,
      0,
      `tsc rejected the app:\n${typecheck.stdout}\n${typecheck.stderr}`,
    );
  });

  it("a fresh checkout type-checks before the first build touches a .rho import", async () => {
    // The buildStart declaration pass is the acceptance leg: a checkout
    // with NO generated declarations type-checks the moment a dev server
    // (or a build) starts — before anything imports, compiles or serves a
    // .rho file. `rho dts --project` is the same pass for CI.
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-fresh-"));
    try {
      for (const name of readdirSync(FIXTURE)) {
        const file = join(FIXTURE, name);
        if (statSync(file).isFile() && (name.endsWith(".rho") || name.endsWith(".ts") || name.endsWith(".json"))) {
          cpSync(file, join(dir, name));
        }
      }
      assert.ok(existsSync(join(dir, "app.rho.d.ts")), "the fixture carries generated declarations");
      rmSync(join(dir, "app.rho.d.ts"));
      rmSync(join(dir, "lib.rho.d.ts"));
      // The dev server's buildStart runs the declaration pass; nothing
      // loads, imports or serves any module.
      const server = await createServer({
        root: dir,
        logLevel: "silent",
        plugins: [rhoPlugin({ externs: "./rho-env.ts" })],
        server: { middlewareMode: true, hmr: false },
      });
      await server.close();
      const appDts = readFileSync(join(dir, "app.rho.d.ts"), "utf8");
      assert.ok(appDts.includes("export declare const half:"), "the pass wrote the root's declarations");
      assert.ok(existsSync(join(dir, "lib.rho.d.ts")), "the pass wrote the imported unit's declarations");
      // And the editor's answer, before any build: tsc accepts the app.
      const typecheck = spawnSync(process.execPath, [TSC, "-p", dir], { encoding: "utf8" });
      assert.equal(
        typecheck.status,
        0,
        `tsc rejected the fresh checkout:\n${typecheck.stdout}\n${typecheck.stderr}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the define option carries build-time constants into the module, NODE_ENV-keyed values included", async () => {
    // The documented pattern: the app derives its identity values from the
    // bundler's environment (NODE_ENV here) and hands them to the plugin;
    // the compiler checks each against the const's declared type and the
    // module carries the build's values at every use site.
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-define-app-"));
    try {
      const envValue = process.env.NODE_ENV === "production" ? "prod" : "dev";
      writeFileSync(
        join(dir, "app.rho"),
        [
          'const NODE_ENV: string = "unset";',
          "const APP_ID: i32 = 0;",
          "fn main() -> i32 {",
          '  println("env=${NODE_ENV} id=${APP_ID}");',
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "index.ts"),
        [
          'import { main, setWrite } from "./app.rho";',
          "",
          'let printed = "";',
          "setWrite((text) => {",
          "  printed += text;",
          "});",
          "",
          "const status = await main();",
          "",
          "export const results = { printed, status };",
          "",
        ].join("\n"),
      );
      const outDir = await buildApp(dir, join(dir, "index.ts"), {
        define: { NODE_ENV: process.env.NODE_ENV === "production" ? "prod" : "dev", APP_ID: "7" },
      });
      const mod = await import(pathToFileURL(join(outDir, "index.js")).href);
      assert.deepEqual(mod.results, { printed: `env=${envValue} id=7\n`, status: 0 });
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a define value that does not fit the declared type fails the build naming both sides", async () => {
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-define-bad-"));
    try {
      writeFileSync(
        join(dir, "app.rho"),
        "const APP_ID: i32 = 0;\nfn main() -> i32 {\n  0\n}\n",
      );
      writeFileSync(join(dir, "index.ts"), 'import { main } from "./app.rho";\nvoid main;\nexport const done = true;\n');
      await assert.rejects(
        buildApp(dir, join(dir, "index.ts"), { define: { APP_ID: "not-a-number" } }),
        (error) => {
          const message = error instanceof Error ? error.message : String(error);
          assert.match(message, /E0211/);
          assert.match(message, /'APP_ID'/);
          assert.match(message, /'not-a-number'/);
          return true;
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the .d.ts refuses a wrong consumer: missing exports and mis-typed results", () => {
    assert.ok(existsSync(join(FIXTURE, "app.rho.d.ts")), "the declarations are generated beside the source");

    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-tsc-"));
    try {
      for (const name of readdirSync(FIXTURE)) {
        if (name.endsWith(".d.ts") || name.endsWith(".ts") || name.endsWith(".json")) {
          cpSync(join(FIXTURE, name), join(dir, name));
        }
      }
      writeFileSync(
        join(dir, "bad.ts"),
        [
          `import { twice, nope } from "./app.rho";`,
          `const label: string = twice(3);`,
          `void label; void nope;`,
          ``,
        ].join("\n"),
      );
      const typecheck = spawnSync(process.execPath, [TSC, "-p", dir], { encoding: "utf8" });
      assert.notEqual(typecheck.status, 0, "tsc must refuse the wrong consumer");
      const output = `${typecheck.stdout}\n${typecheck.stderr}`;
      assert.match(output, /'nope'.*does not provide|has no exported member/, "the missing export is named");
      assert.match(output, /bad\.ts.*number.*string|number.*not assignable.*string/s, "the mis-typed result is named");
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a .rho compile error fails the build with the file, the line:col and a snippet", async () => {
    await assert.rejects(
      build({ ...{}, root: BROKEN, logLevel: "silent", plugins: [rhoPlugin()], build: { outDir: mkdtempSync(join(SCRATCH_ROOT, "rho-vite-broken-")), emptyOutDir: true, target: "es2022", rollupOptions: { input: join(BROKEN, "app.rho") } } }),
      (error) => {
        const message = error instanceof Error ? error.message : String(error);
        assert.match(message, /app\.rho:3:\d+: error\[E\d+\]: .*expected 'i32', found 'string'/, `message must carry file:line:col and the compiler's words:\n${message}`);
        assert.match(message, /let x: i32 = "three";/, "the message carries the source snippet");
        // The structured location rides the failure too: the .rho file and
        // the 1-based line, so an editor (and the dev overlay) points at
        // the rho source, not at the plugin.
        assert.equal(error.loc.file, join(BROKEN, "app.rho"), `the location names the .rho file:\n${JSON.stringify(error.loc)}`);
        assert.equal(error.loc.line, 3, "the location points at the offending line");
        assert.equal(typeof error.loc.column, "number");
        assert.match(error.frame, /let x: i32 = "three";/, "the frame carries the offending line's text");
        return true;
      },
    );
  });

  it("a module with externs and no configured externs module is a build error naming the pair", async () => {
    await assert.rejects(
      build({ root: FIXTURE, logLevel: "silent", plugins: [rhoPlugin()], build: { outDir: mkdtempSync(join(SCRATCH_ROOT, "rho-vite-noenv-")), emptyOutDir: true, target: "es2022", rollupOptions: { input: join(FIXTURE, "index.ts") } } }),
      (error) => {
        const message = error instanceof Error ? error.message : String(error);
        assert.match(message, /imports "env\.scale" from the host/, `the error names the import pair:\n${message}`);
        assert.match(message, /rhoPlugin\(\{ externs: "\.\/src\/rho-env" \}\)/, "the error names the remedy");
        return true;
      },
    );
  });

  it("the workers option refuses out-of-range pool sizes at plugin construction", async () => {
    for (const bad of [0, 65, 1.5, "2"]) {
      assert.throws(
        () => rhoPlugin({ workers: bad }),
        /workers' expects an integer in 1..64/,
        `case: ${String(bad)}`,
      );
    }
    // The valid range constructs.
    assert.ok(rhoPlugin({ workers: 2 }), "workers: 2 constructs");
  });

  it("workers refuses a module built without the threads feature, naming the tier", async () => {
    // The plain fixture (no threads feature) built with workers spelled:
    // the build fails naming the missing tier.
    await assert.rejects(
      buildApp(FIXTURE, join(FIXTURE, "index.ts"), { externs: "./rho-env.ts", workers: 2 }),
      (error) => {
        const message = error instanceof Error ? error.message : String(error);
        assert.match(message, /built without the threads feature/, `the refusal names the tier:\n${message}`);
        assert.match(message, /workers' needs a module whose/, "naming the option's law");
        return true;
      },
    );
  });

  it("workers refuses a threads module without the workerMain entry, naming it", async () => {
    // The threads fixture's app.rho has the entry; a threads build WITHOUT
    // one (this inline project) refuses at the transform with the CLI's
    // text.
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-noentry-"));
    try {
      writeFileSync(
        join(dir, "rho.toml"),
        '[package]\nname = "t"\nversion = "0.1.0"\n\n[build]\nfeatures = ["threads"]\n\n[dependencies]\nstd = { package = "@play-rho/std", version = "^0.1.0" }\n',
      );
      installPackage(dir, "@play-rho/std", STD_PKG_ROOT);
      writeFileSync(join(dir, "app.rho"), 'import "std/atomic";\nfn main() -> i32 {\n  atomic.regionBase();\n  0\n}\n');
      writeFileSync(join(dir, "index.ts"), 'import { main } from "./app.rho";\nexport const status = main();\n');
      await assert.rejects(
        buildApp(dir, join(dir, "index.ts"), { workers: 2 }),
        (error) => {
          const message = error instanceof Error ? error.message : String(error);
          assert.match(message, /exports no 'workerMain/, `the refusal names the entry:\n${message}`);
          return true;
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a workers build serves the pool shape and declares main async", async () => {
    // The threads fixture built with workers: the served entry carries the
    // pool spawn (the runtime package's, over the module's own memory and
    // the --workers law's lifecycle wrapper on main), and the generated
    // .d.ts declares main's async shape.
    const outDir = await buildApp(THREADS_FIXTURE, join(THREADS_FIXTURE, "index.ts"), { workers: 2 });
    try {
      const entry = join(outDir, "index.js");
      const js = readFileSync(entry, "utf8");
      assert.match(js, /spawnRhoWorkerPool/, "the entry imports the runtime package's pool");
      // The bundle minifies: the shapes survive without spaces.
      assert.match(js, /workers:\s*2/, "the pool size rides the option");
      assert.match(js, /entry:\s*"workerMain"/, "the designated entry rides the spawn");
      // The entry's own minification renames the module local; the shape
      // survives as `memory: <renamed>.memory` in the spawn's object.
      assert.match(js, /memory:\s*\w+\.memory/, "the pool shares the glue's own memory");
      assert.match(js, /\.main\s*=\s*async/, "main is wrapped to the join/terminate lifecycle");
      const dts = readFileSync(join(THREADS_FIXTURE, "app.rho.d.ts"), "utf8");
      assert.match(dts, /export declare const main: \(\) => Promise<number>/, "main's declaration is async");
    } finally {
      rmSync(outDir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the workers dev module's served client text parses — the hot cell's accessor arm keeps its braces", async () => {
    // The dev flavor's workers arm carries its own complete accessor
    // (`__rhoModule` through the hot cell); the lazy arm's closer rides
    // its own branch. A splice that shares the closer across the arms
    // ships a stray `}` and the page's import of the served module dies
    // as a syntax error — this gate is that parse.
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-workers-dev-"));
    try {
      for (const name of readdirSync(THREADS_FIXTURE)) {
        const file = join(THREADS_FIXTURE, name);
        if (
          statSync(file).isFile() &&
          (name.endsWith(".rho") || name.endsWith(".ts") || name.endsWith(".json") || name === "rho.toml")
        ) {
          cpSync(file, join(dir, name));
        }
      }
      const server = await createServer({
        root: dir,
        logLevel: "silent",
        plugins: [rhoPlugin({ workers: 2 })],
        optimizeDeps: { noDiscovery: true },
        server: { middlewareMode: true, hmr: false },
      });
      try {
        const served = await server.transformRequest("/app.rho");
        assert.ok(served?.code, "the dev transform answered the client module");
        assert.match(
          served.code,
          /function __rhoModule\(\) \{ return Promise\.resolve\(__rhoHot\.module\); \}/,
          "the workers arm's accessor reads the hot cell",
        );
        const servedFile = join(dir, "served-app.mjs");
        writeFileSync(servedFile, served.code);
        const check = spawnSync(process.execPath, ["--check", servedFile], { encoding: "utf8" });
        assert.equal(check.status, 0, `the served dev module must parse:\n${check.stderr}`);
      } finally {
        await server.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("generateModuleDeclarations is a pure function of the module bytes", async () => {
    const source = readFileSync(join(FIXTURE, "app.rho"), "utf8");
    const lib = readFileSync(join(FIXTURE, "lib.rho"), "utf8");
    const project = compileProject(source, {
      path: "app.rho",
      resolve: (imported, importingFile) => (importingFile.endsWith("app.rho") && imported === "lib.rho" ? lib : null),
    });
    assert.equal(project.result.ok, true);
    const first = generateModuleDeclarations(project.result.wasm, { moduleName: "app" });
    const second = generateModuleDeclarations(project.result.wasm, { moduleName: "app" });
    assert.equal(first, second, "same module, same bytes, same declarations");
    assert.equal(
      first,
      readFileSync(join(FIXTURE, "app.rho.d.ts"), "utf8"),
      "the file written beside the source is exactly what the generator produces",
    );
    // A module with no readable rho_abi section has no declarations.
    assert.equal(generateModuleDeclarations(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0, 0, 0]), { moduleName: "app" }), undefined);
  });

  it("the externs wrapper surfaces a missing host function at instantiation", async () => {
    // A rho-env that omits one of the two externs: the glue's own law
    // raises TypeError naming the pair, before anything crosses.
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-partial-env-"));
    try {
      for (const name of readdirSync(FIXTURE)) {
        if (name.endsWith(".rho") || name.endsWith(".ts") || name.endsWith(".json")) {
          cpSync(join(FIXTURE, name), join(dir, name));
        }
      }
      writeFileSync(
        join(dir, "rho-env.ts"),
        [
          `const env = { env: { scale: (n) => n * 2 } };`,
          `export default env;`,
          ``,
        ].join("\n"),
      );
      const outDir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-partial-out-"));
      await build({
        root: dir,
        logLevel: "silent",
        plugins: [rhoPlugin({ externs: "./rho-env.ts" })],
        build: {
          outDir,
          emptyOutDir: true,
          target: "es2022",
          rollupOptions: {
            input: join(dir, "index.ts"),
            output: { entryFileNames: "[name].js" },
            preserveEntrySignatures: "strict",
          },
        },
      });
      await assert.rejects(
        import(pathToFileURL(join(outDir, "index.js")).href),
        (error) => {
          const message = error instanceof Error ? error.message : String(error);
          assert.match(message, /"env\.tag".*options\.imports|env\.tag.*supply/, `the missing extern is named:\n${message}`);
          return true;
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
      for (const entry of readdirSync(SCRATCH_ROOT)) {
        if (entry.startsWith("rho-vite-partial-out-")) rmSync(join(SCRATCH_ROOT, entry), { recursive: true, force: true, maxRetries: 5 });
      }
    }
  });

  it("a manifest spelling sourcemap-sources = \"paths\" emits the map with package-relative sources and no embedded text", async () => {
    // A manifest project of its own: the plugin consumes `[build]
    // sourcemap-sources` exactly as the CLI's build does — the emitted
    // `app.wasm.map` names the sources relative to the manifest's
    // directory (the package root) and omits `sourcesContent` entirely,
    // the shape `rho pack`'s privacy gate holds a paths package's maps to.
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-paths-"));
    try {
      writeFileSync(
        join(dir, "rho.toml"),
        ['[package]', 'name = "paths-app"', 'version = "0.1.0"', "", "[build]", 'sourcemap-sources = "paths"', "", ""].join("\n"),
      );
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "app.rho"), "import \"util\";\n\npub fn twice(n: i32) -> i32 {\n  return util.twice(n);\n}\n");
      writeFileSync(join(dir, "src", "util.rho"), "pub fn twice(n: i32) -> i32 { return n * 2; }\n");
      writeFileSync(join(dir, "index.ts"), 'import { twice } from "./src/app.rho";\nexport const value = twice;\n');
      const outDir = await buildApp(dir, join(dir, "index.ts"), {});
      const assets = readdirSync(join(outDir, "assets"));
      const wasmAsset = assets.find((name) => name.startsWith("app") && name.endsWith(".wasm"));
      assert.ok(wasmAsset, `no app wasm asset in ${assets.join(", ")}`);
      const mapAsset = assets.find((name) => name === "app.wasm.map");
      assert.ok(mapAsset, `no map asset beside ${wasmAsset} in ${assets.join(", ")}`);
      const map = JSON.parse(readFileSync(join(outDir, "assets", mapAsset), "utf8"));
      assert.deepEqual(map.sources, ["src/app.rho", "src/util.rho"], "the sources are package-relative");
      assert.ok(!("sourcesContent" in map), "the paths spelling embeds no source text");
      const wasmBytes = readFileSync(join(outDir, "assets", wasmAsset));
      assert.equal(sourceMappingURLSection(wasmBytes), mapAsset, "the section names the emitted map");
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

describe("@play-rho/vite-plugin: the shared compile cache", () => {
  const wasmAssetOf = (outDir) => {
    const assets = readdirSync(join(outDir, "assets"));
    const name = assets.find((file) => file.startsWith("app") && file.endsWith(".wasm"));
    assert.ok(name, `no app wasm asset in ${assets.join(", ")}`);
    return readFileSync(join(outDir, "assets", name));
  };

  it("a warm rebuild compiles nothing and serves byte-identical bytes", async () => {
    const { rhoCacheStats } = await import("@play-rho/cli/cache");
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-cache-"));
    try {
      for (const name of readdirSync(FIXTURE)) {
        if (name.endsWith(".rho") || name.endsWith(".ts") || name.endsWith(".json")) {
          cpSync(join(FIXTURE, name), join(dir, name));
        }
      }
      // Cold: the cache fills beside the copied project (no manifest, so
      // the cache anchors at the source's directory).
      const out1 = await buildApp(dir, join(dir, "index.ts"), { externs: "./rho-env.ts" });
      const wasm1 = wasmAssetOf(out1);
      assert.ok(existsSync(join(dir, ".rho-cache")), "the cache lives beside the project");
      // Warm, unchanged: the rebuild compiles nothing — the whole graph
      // (the project compile and every standalone declaration compile)
      // answers from the cache — and the served wasm is the cold build's,
      // byte for byte.
      const before = rhoCacheStats.compiles;
      const out2 = await buildApp(dir, join(dir, "index.ts"), { externs: "./rho-env.ts" });
      assert.equal(rhoCacheStats.compiles - before, 0, "an unchanged rebuild compiles nothing");
      assert.deepEqual(wasmAssetOf(out2), wasm1, "the hit path is byte-identical");
      // The identity inputs decide: a changed define table is a different
      // key, so the same source RECOMPILES under it — and since this
      // fixture declares no constant the table could reach, the fresh
      // bytes are the old ones (two builds differ exactly where the values
      // reach; nothing reaches here). The compiles counter is the proof
      // the key moved; the byte-identity law above is the cache's law.
      const beforeDefine = rhoCacheStats.compiles;
      await buildApp(dir, join(dir, "index.ts"), { externs: "./rho-env.ts", define: { APP_ID: "7" } });
      assert.ok(rhoCacheStats.compiles - beforeDefine > 0, "a different define table recompiles");
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a load compiles once for the project; a warm session compiles nothing; an edit recompiles the project once", async () => {
    const { rhoCacheStats } = await import("@play-rho/cli/cache");
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-cachecount-"));
    const serve = () =>
      createServer({
        root: dir,
        logLevel: "silent",
        plugins: [rhoPlugin({ externs: "./rho-env.ts" })],
        server: { middlewareMode: true, hmr: false },
      });
    try {
      for (const name of readdirSync(FIXTURE)) {
        if (name.endsWith(".rho") || name.endsWith(".ts") || name.endsWith(".json")) {
          cpSync(join(FIXTURE, name), join(dir, name));
        }
      }
      // Cold session: the build-start declaration pass (each .rho
      // standalone, once) plus one compile for the project the import
      // serves. The count starts BEFORE the server exists, so the pass is
      // inside the window whichever side of serve() it runs on.
      const beforeCold = rhoCacheStats.compiles;
      const server1 = await serve();
      await server1.ssrLoadModule("/index.ts");
      await server1.close();
      const coldDelta = rhoCacheStats.compiles - beforeCold;
      assert.equal(coldDelta, 3, `a cold session compiles app.rho and lib.rho standalone plus once for the project, got ${coldDelta}`);
      // Warm session, unchanged: nothing compiles — every leg rides the
      // cache (the project compile included).
      const beforeWarm = rhoCacheStats.compiles;
      const server2 = await serve();
      await server2.ssrLoadModule("/index.ts");
      await server2.close();
      assert.equal(rhoCacheStats.compiles - beforeWarm, 0, "a warm session answers the load from the cache");
      // The edit: exactly one compile for the project (the import's) and
      // one for the edited file's own standalone declarations — lib.rho's
      // ride the cache untouched.
      const source = readFileSync(join(dir, "app.rho"), "utf8");
      writeFileSync(join(dir, "app.rho"), source.replace("n / 2.0", "n / 4.0"));
      const beforeEdit = rhoCacheStats.compiles;
      const server3 = await serve();
      const mod = await server3.ssrLoadModule("/index.ts");
      await server3.close();
      const editDelta = rhoCacheStats.compiles - beforeEdit;
      assert.equal(editDelta, 2, `an edit recompiles the project (the load) and the edited file's declarations, got ${editDelta}`);
      assert.equal(mod.results.hello, "<<rho:vite>>", "the edited project still serves");
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

describe("@play-rho/vite-plugin: dev serves the wasm as a URL asset", () => {
  it("the client dev module carries no base64, names the asset URL, accepts its own updates, and the middleware serves the bytes", async () => {
    // The transform-and-fetch runs in a child process: upstream vite keeps
    // its own event-loop reference alive after a served-module import
    // analysis, and a test process must exit on its own.
    const probe = spawnSync(process.execPath, [join(PACKAGE, "test", "url-asset-probe.mjs")], {
      encoding: "utf8",
      timeout: 120000,
    });
    assert.equal(probe.status, 0, `the URL-asset probe failed:\n${probe.stdout}\n${probe.stderr}`);
    const report = JSON.parse(probe.stdout);
    assert.equal(report.atob, false, "the served module never base64-decodes");
    assert.equal(report.fromBase64, false, "no base64 helper rides the served module");
    assert.ok(report.assetUrl !== null, `the served module names the asset URL: ${report.assetUrl}`);
    assert.match(report.assetUrl, /^\/@rho\/asset\/app-[0-9a-f]+\.wasm$/);
    assert.equal(report.hotAccept, true, "the dev module accepts its own updates");
    assert.equal(report.announcesHot, true, "the swap announcement rides the served module");
    assert.equal(report.status, 200, "the middleware answered the asset");
    assert.match(report.contentType, /application\/wasm/, "the bytes serve as application/wasm");
    assert.equal(report.wasmMagic, true, "the served asset is a wasm binary");
    assert.equal(report.ssrAtob, false, "the SSR dev module never base64-decodes either");
    // The map the section names: the middleware serves it beside the wasm,
    // as JSON, with the source file and its text embedded.
    assert.equal(report.mapStatus, 200, "the middleware answered the map");
    assert.match(report.mapContentType, /application\/json/, "the map serves as application/json");
    assert.equal(report.mapVersion, 3, "the served map is Source Map v3");
    assert.equal(report.mapSourceNamed, true, "the map names app.rho");
    assert.equal(report.mapContentEmbedded, true, "the map embeds the source text");
  });
});

describe("@play-rho/vite-plugin: a declared std dependency", () => {
  it("a project importing std/json compiles through the plugin and runs", async () => {
    // Default options: the std route resolves through the fixture's own
    // rho.toml table and the install under its node_modules — no plugin
    // wiring is needed, exactly as `rho run` resolves the same project.
    const outDir = await buildApp(STD_FIXTURE, join(STD_FIXTURE, "index.ts"), {});
    const mod = await import(pathToFileURL(join(outDir, "index.js")).href);
    assert.deepEqual(mod.results, {
      printed: "3\n176\n[72686f]\n", // split's three parts, 3 + 14 + 159, and lib.rho hexing "rho" through std/hex
      status: 0,
      leaks: 0,
    });
    // The imported module got its own declarations, compiled standalone
    // with the same builtin (its own `import "std/hex";` had to resolve).
    const libDts = readFileSync(join(STD_FIXTURE, "lib.rho.d.ts"), "utf8");
    assert.ok(
      libDts.includes("export declare const tagged: (s: string) => Promise<string>;"),
      "lib.rho.d.ts declares tagged",
    );
    // The std units the app imports get no declarations beside them: the
    // dependency's source tree is the package's own surface, not an
    // app-owned source directory. The tree is read CLEAN — the declaration
    // files are gitignored workspace-global state any crashed run of any
    // suite may have left beside the std units, and this pin's law is what
    // THIS build wrote (nothing), not what survived an earlier one.
    for (const stray of readdirSync(STD_UNITS_ROOT)) {
      if (stray.endsWith(".rho.d.ts")) rmSync(join(STD_UNITS_ROOT, stray));
    }
    const stray = readdirSync(STD_UNITS_ROOT).filter((f) => f.endsWith(".rho.d.ts"));
    assert.deepEqual(stray, [], "no .d.ts files beside the std units");
  });

  it("the dev server serves the std-importing app the same way", async () => {
    const server = await createServer({
      root: STD_FIXTURE,
      logLevel: "silent",
      plugins: [rhoPlugin()],
      server: { middlewareMode: true, hmr: false },
    });
    try {
      const mod = await server.ssrLoadModule("/index.ts");
      assert.equal(mod.results.printed, "3\n176\n[72686f]\n");
      assert.equal(mod.results.leaks, 0);
    } finally {
      await server.close();
    }
  });

  it("an undeclared std import is refused with the declaration-and-install cure", async () => {
    // The fixture's rho.toml removed: no manifest above the app, no
    // declared route — the import names the rho.toml entry and the install
    // step, never a bare unresolved import.
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-stdbare-"));
    try {
      cpSync(join(STD_FIXTURE, "app.rho"), join(dir, "app.rho"));
      cpSync(join(STD_FIXTURE, "lib.rho"), join(dir, "lib.rho"));
      cpSync(join(STD_FIXTURE, "index.ts"), join(dir, "index.ts"));
      cpSync(join(STD_FIXTURE, "tsconfig.json"), join(dir, "tsconfig.json"));
      await assert.rejects(buildApp(dir, join(dir, "index.ts"), {}), (error) => {
        const message = error instanceof Error ? error.message : String(error);
        assert.match(message, /imports 'std\//, `the refused std import is named:\n${message}`);
        assert.match(message, /run 'rho add @play-rho\/std'/, "the cure names the add");
        assert.match(message, /npm install @play-rho\/std/, "the cure names the install");
        return true;
      });
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the removed stdRoot spelling is refused as an unknown option", () => {
    assert.throws(
      () => rhoPlugin({ stdRoot: "/tmp/vendor" }),
      /unknown rhoPlugin option 'stdRoot'/,
    );
  });

  it("a [dependencies] std = … path dependency replaces the builtin (std is a dependency, not a root)", async () => {
    // A minimal vendored std as a PATH DEPENDENCY in the manifest — the
    // documented replacement for the removed stdRoot option: the plugin
    // reads the manifest, and an explicit `std` entry wins over the builtin.
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-vendor-app-"));
    try {
      mkdirSync(join(dir, "vendor", "std"), { recursive: true });
      // The vendored package carries its own manifest: only a package whose
      // root has one enters the rho source graph.
      writeFileSync(
        join(dir, "vendor", "std", "rho.toml"),
        '[package]\nname = "std"\nversion = "0.1.0"\n# The unit ships at the package root.\nsource = "."\n',
      );
      writeFileSync(
        join(dir, "vendor", "std", "answer.rho"),
        "// The vendored std's one unit.\npub fn answer() -> i32 {\n  42\n}\n",
      );
      writeFileSync(join(dir, "rho.toml"), '[package]\nname = "app"\n\n[dependencies]\nstd = "vendor/std"\n');
      writeFileSync(
        join(dir, "app.rho"),
        [
          'import "std/answer";',
          "",
          "fn main() -> i32 {",
          "  println(answer.answer());",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "index.ts"),
        [
          'import { main, setWrite } from "./app.rho";',
          "",
          'let printed = "";',
          "setWrite((text) => {",
          "  printed += text;",
          "});",
          "",
          "const status = await main();",
          "",
          "export const results = { printed, status };",
          "",
        ].join("\n"),
      );
      const outDir = await buildApp(dir, join(dir, "index.ts"), {});
      const mod = await import(pathToFileURL(join(outDir, "index.js")).href);
      assert.deepEqual(mod.results, { printed: "42\n", status: 0 });
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the dev server serves a manifest-vendored std the same way", async () => {
    // The std resolution happens in the plugin's load() — the same code a
    // dev serve runs — so the manifest's dependency routes in dev exactly
    // as in a build. Pinned here so the dev path cannot drift from the
    // build path.
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-vendor-dev-app-"));
    try {
      mkdirSync(join(dir, "vendor", "std"), { recursive: true });
      // The vendored package carries its own manifest, here too in dev.
      writeFileSync(
        join(dir, "vendor", "std", "rho.toml"),
        '[package]\nname = "std"\nversion = "0.1.0"\n# The unit ships at the package root.\nsource = "."\n',
      );
      writeFileSync(
        join(dir, "vendor", "std", "answer.rho"),
        "// The vendored std's one unit.\npub fn answer() -> i32 {\n  42\n}\n",
      );
      writeFileSync(join(dir, "rho.toml"), '[package]\nname = "app"\n\n[dependencies]\nstd = "vendor/std"\n');
      writeFileSync(
        join(dir, "app.rho"),
        [
          'import "std/answer";',
          "",
          "fn main() -> i32 {",
          "  println(answer.answer());",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "index.ts"),
        [
          'import { main, setWrite } from "./app.rho";',
          "",
          'let printed = "";',
          "setWrite((text) => {",
          "  printed += text;",
          "});",
          "",
          "const status = await main();",
          "",
          "export const results = { printed, status };",
          "",
        ].join("\n"),
      );
      const server = await createServer({
        root: dir,
        logLevel: "silent",
        plugins: [rhoPlugin()],
        server: { middlewareMode: true, hmr: false },
      });
      try {
        const mod = await server.ssrLoadModule("/index.ts");
        assert.deepEqual(mod.results, { printed: "42\n", status: 0 });
      } finally {
        await server.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("an undeclared std import refuses in the dev server too, with the cure", async () => {
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-stdbare-dev-"));
    try {
      cpSync(join(STD_FIXTURE, "app.rho"), join(dir, "app.rho"));
      cpSync(join(STD_FIXTURE, "lib.rho"), join(dir, "lib.rho"));
      cpSync(join(STD_FIXTURE, "index.ts"), join(dir, "index.ts"));
      const server = await createServer({
        root: dir,
        logLevel: "silent",
        plugins: [rhoPlugin()],
        server: { middlewareMode: true, hmr: false },
      });
      try {
        await assert.rejects(server.ssrLoadModule("/index.ts"), (error) => {
          const message = error instanceof Error ? error.message : String(error);
          assert.match(message, /imports 'std\//, `the refused std import is named:\n${message}`);
          assert.match(message, /run 'rho add @play-rho\/std'/);
          return true;
        });
      } finally {
        await server.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

describe("@play-rho/vite-plugin: the manifest joins the dev loop", () => {
  /** A one-constant app whose value the manifest's [build.define] overrides. */
  function writeDefineApp(dir) {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(
      join(dir, "rho.toml"),
      ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[build.define]", 'LIMIT = "3"', "", ""].join("\n"),
    );
    writeFileSync(
      join(dir, "src", "app.rho"),
      ["const LIMIT: i32 = 3;", "", "pub fn limit() -> i32 {", "  LIMIT", "}", "", "fn main() -> i32 {", "  0", "}", ""].join("\n"),
    );
    writeFileSync(
      join(dir, "index.ts"),
      'import { limit } from "./src/app.rho";\n\nexport const results = { limit: await limit() };\n',
    );
  }

  it("a rho.toml edit lands the served root's module and a broken manifest refuses the recompile", async () => {
    // `rho add`/`rho remove` edit rho.toml under a running dev server; the
    // manifest joins the watcher and the hot-update hook recompiles every
    // served root whose compile rode it — the same law the CLI's watch
    // keeps. The recompile is proven by the broken-manifest leg: a define
    // the const's type refuses makes the NEW compile fail — a stale cache
    // answering the old bytes would have succeeded.
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-manifest-"));
    try {
      writeDefineApp(dir);
      const plugin = rhoPlugin();
      const server = await createServer({
        root: dir,
        logLevel: "silent",
        plugins: [plugin],
        server: { middlewareMode: true, hmr: false },
      });
      try {
        const before = await server.ssrLoadModule("/index.ts");
        assert.equal(before.results.limit, 3, "the manifest's define shapes the first compile");

        // The manifest joined the watcher when the root was served.
        const watched = server.watcher.getWatched();
        assert.ok(
          (watched[dir] ?? []).includes("rho.toml"),
          `rho.toml sits in the watcher: ${JSON.stringify(watched[dir])}`,
        );

        const appModule = server.moduleGraph.getModuleById(join(dir, "src", "app.rho"));
        const spy = () => {
          const sent = [];
          const originalSend = server.ws.send.bind(server.ws);
          server.ws.send = (payload) => {
            sent.push(payload);
            return originalSend(payload);
          };
          return sent;
        };

        // The broken manifest: the recompile runs and refuses — the
        // overlay error rides, no module update is handed back, the page
        // keeps its last good module (the .rho edit's own law).
        writeFileSync(
          join(dir, "rho.toml"),
          ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[build.define]", 'LIMIT = "true"', "", ""].join("\n"),
        );
        let sent = spy();
        const refused = plugin.handleHotUpdate({ file: join(dir, "rho.toml"), server, timestamp: Date.now(), modules: [] });
        assert.deepEqual(refused, [], "the refused recompile hands back no module");
        assert.deepEqual(
          sent.map((m) => m.type),
          ["error"],
          `the compile refusal rides the overlay: ${JSON.stringify(sent.map((m) => m.type))}`,
        );
        assert.match(sent[0].err.message, /E0211/, `the refusal names the define's type law: ${sent[0].err.message}`);

        // The good manifest: the recompile succeeds — the served root's
        // glue module is handed back and the swap is announced.
        writeFileSync(
          join(dir, "rho.toml"),
          ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[build.define]", 'LIMIT = "7"', "", ""].join("\n"),
        );
        sent = spy();
        const update = plugin.handleHotUpdate({ file: join(dir, "rho.toml"), server, timestamp: Date.now(), modules: [] });
        assert.ok(
          Array.isArray(update) && update.some((node) => node.id === appModule?.id),
          `the served root's module is handed back: ${JSON.stringify(update?.map((n) => n.id))}`,
        );
        assert.deepEqual(
          sent.map((m) => m.type),
          ["custom"],
          `rho:hot announces the swap: ${JSON.stringify(sent.map((m) => m.type))}`,
        );
        assert.equal(sent[0].event, "rho:hot");
      } finally {
        await server.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a manifest-less rho source refuses with the rho init cure", async () => {
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-nomanifest-"));
    try {
      writeDefineApp(dir);
      // The import needs a route no manifest-less compile can serve: the
      // dependency-free file would compile standalone (the convenience
      // stands), this one cannot.
      writeFileSync(
        join(dir, "src", "app.rho"),
        ['import "geom/vec";', "", "const LIMIT: i32 = 3;", "", "pub fn limit() -> i32 {", "  LIMIT", "}", "", "fn main() -> i32 {", "  0", "}", ""].join("\n"),
      );
      rmSync(join(dir, "rho.toml"));
      const server = await createServer({
        root: dir,
        logLevel: "silent",
        plugins: [rhoPlugin()],
        server: { middlewareMode: true, hmr: false },
      });
      try {
        await assert.rejects(server.ssrLoadModule("/index.ts"), (error) => {
          const message = error instanceof Error ? error.message : String(error);
          assert.match(message, /nothing answers/, `the manifest cure is named:\n${message}`);
          assert.match(message, /this directory has no rho\.toml/);
          assert.match(message, /'rho init' scaffolds the project manifest, then 'rho add <package>'/);
          return true;
        });
      } finally {
        await server.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
