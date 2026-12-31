/**
 * The CLI's implementation module, loaded by the thin bin entry
 * (`cli.ts`). Everything the commands do lives here (`rho build`,
 * `rho check`, `rho doc`, `rho run`, `rho test`, `rho bench`, `rho fmt`,
 * `rho init`/`rho new`, `rho package`).
 *
 * Commands that take a rho file work standalone; `rho build`, `rho run` and
 * `rho test` with no file argument, and `rho package` always, work on the
 * enclosing rho.toml project instead (see manifest.ts).
 */

import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readSync, realpathSync, rmSync, writeFileSync, writeSync} from "node:fs";
import type {Dirent} from "node:fs";
import {spawnSync} from "node:child_process";
import {createRequire} from "node:module";
import {availableParallelism, tmpdir} from "node:os";
import {parseWasmSourceMap} from "@play-rho/runtime";
import {isMainThread, Worker} from "node:worker_threads";
import {basename, dirname, extname, join, relative, resolve, resolve as pathResolve, sep} from "node:path";
import {pathToFileURL} from "node:url";
import type {EmitOptions, EmitReport, EncoderTranscript, IrModule, MidiTranscript, ParsedModuleCache, ParsedModuleEntry, ProjectCompileResult, ProjectOptions, ProjectScope, RhoEnvSnapshot, SerialTranscript, WasiRead, WebglTranscript, WebgpuTranscript} from "@play-rho/compiler";
import {ALLOC_LOG_ENTRY_SIZE, ALLOC_LOG_STATE_ADDR, DYNAMIC_POOL_BASE, TRAP_KIND_ASSERT, TRAP_KIND_BUFFER_CHANGED, TRAP_KIND_DENSE_INDEX_OOB, TRAP_KIND_DIV_FAULT, TRAP_KIND_EXTERN_BOUND, TRAP_KIND_INDEX_OOB, TRAP_KIND_INT_OVERFLOW, TRAP_KIND_INVARIANT, TRAP_KIND_LIBRARY_BASE, TRAP_KIND_NEG_LEN, TRAP_KIND_NONE, TRAP_KIND_OOM, TRAP_KIND_OPTION_NONE, TRAP_KIND_RESULT_ERR, TRAP_KIND_STACK, TRAP_KIND_UNSUPPORTED_SHAPE, TRAP_RECORD_ADDR} from "@play-rho/compiler/constants";
import {formatDiagnostic, generateAbiJson, generateDeclarations, instantiateRho, linkImportModule, locateDiagnostic, moduleAtOffset, offsetToLineCol, parseMidiTranscript, parseSerialTranscript, parseWebcodecsTranscript, parseWebglTranscript, parseWebgpuTranscript, pruneLinkedModule, readRhoAbi, readSharedMemoryImport, replayContextMaker, replayDeviceMaker, replayDeviceMakerForMidi, replayDeviceMakerForWebgpu, replayEncoderMaker, rhoCanvasGroupFor, rhoClockGroupFor, rhoEnvGroupFor, rhoMidiGroupFor, rhoProcessGroupFor, rhoSerialGroupFor, rhoTsNames, rhoWebAudioGroupFor, rhoWebcodecsGroupFor, rhoWebglGroupFor, rhoWebgpuGroupFor, RhoExit, RhoOOM, RhoRefused, RHO_CANVAS_NAMESPACE, RHO_CLOCK_NAMESPACE, RHO_DEBUG_NAMESPACE, RHO_ENV_NAMESPACE, RHO_MIDI_NAMESPACE, RHO_PROCESS_NAMESPACE, RHO_SERIAL_NAMESPACE, RHO_WEBAUDIO_NAMESPACE, RHO_WEBCODECS_NAMESPACE, RHO_WEBGL_NAMESPACE, RHO_WEBGPU_NAMESPACE} from "@play-rho/compiler/host";

import {renderVectorizeReport} from "./report.js";
import type {VectorizeReport} from "@play-rho/compiler";
import type {RhoCacheResult, TypeTagRecord} from "./cache.js";
import {wasiByteImports} from "./wasi.js";
import {envBridgeWat, processBridgeWat} from "./envbridge.js";
import {generateGlue, GlueConfigError} from "./glue.js";
import type {GlueDebugCarry, ModuleImport} from "./glue.js";
import {libRuntimeBundle, standalonePackageDts, standalonePackageJs} from "./libstandalone.js";
import {RhoEmbedError} from "./embed.js";
import {entryPath, loadManifest, Manifest, WebConfig} from "./manifest.js";
import type {TestCoverageFile, TestFailureLocation, TestOutcome} from "./reporters.js";
import {dependencyUnitsFor} from "./embed.js";
import {commandManual, commandNames, renderCommandList, renderCommandManual} from "./help.js";


/**
 * Print the loop vectorizer's per-loop remarks (`rho build
 * --vectorize-report`, or the `[build] vectorize-report` key) to stdout:
 * one `vec ` line per candidate loop, the vectorized ones with their
 * window width, lane family and shape, the scalar ones with the reason. A
 * program with no candidate loops renders the one "no candidate loops"
 * line; a reporting build always compiles fresh, so a present-but-missing
 * report is not a cache shape the output can hit.
 */
export function printVectorizeReport(report: VectorizeReport | undefined): void {
  console.log(renderVectorizeReport(report));
}

/**
 * The declarations path for a built module: the module's output path with
 * its extension replaced by `.d.ts` (`out.wasm` becomes `out.d.ts`); a path
 * with no extension gains one.
 */
function declarationsPath(output: string): string {
  const ext = extname(output);
  return ext !== "" ? output.slice(0, output.length - ext.length) + ".d.ts" : output + ".d.ts";
}

/**
 * The glue path for a built module: the module's output path with its
 * extension replaced by `.js` (`out.wasm` becomes `out.js`); a path with no
 * extension gains one.
 */
function gluePath(output: string): string {
  const ext = extname(output);
  return ext !== "" ? output.slice(0, output.length - ext.length) + ".js" : output + ".js";
}

/**
 * The module name the generated TypeScript surface derives its names from
 * (`rhoTsNames`): the manifest's `module-name` when set, else the output
 * artifact's basename without its extension — `build/app.wasm` names `app`,
 * the default `target/<name>/<name>.wasm` names the manifest's package name.
 * Every generated file the CLI writes is named, so its exported types
 * (`AppRhoModule`, `AppRhoError`, ...) cannot collide with another module's
 * in one importing source.
 */
function tsModuleName(explicit: string | undefined, output: string): string {
  if (explicit !== undefined) return explicit;
  const base = basename(output);
  const ext = extname(base);
  return ext !== "" ? base.slice(0, base.length - ext.length) : base;
}

/**
 * The `--web` tail of `rho build`: write an ES-module JS glue beside the
 * module (see `gluePath`) plus the glue's TypeScript declarations (see
 * `declarationsPath`). The glue instantiates the module with exactly the
 * imports it declares — an empty import object for a library module, WASI
 * shims for a program — and exposes one validated method per export, so a
 * wrong call raises TypeError instead of trapping. A module without a
 * readable `rho_abi` section writes nothing and says so. The generated
 * TypeScript names derive from the module's name — the manifest's
 * `module-name`, else the output artifact's basename (`tsModuleName`) — so
 * two modules' glues import into one source without identifier collisions.
 * `web` (the manifest's `[web]` section) carries the per-export view-mode
 * and char configuration, which the glue generator validates against the
 * module's own signatures — a key naming something the module does not carry
 * is a hard error, never a silent fall-back to copy.
 */
/**
 * The source map's compact glue table: the map JSON's mappings decoded into
 * the `[moduleOffset, sourceIndex, line, column]` rows the generated glue
 * embeds (the runtime's own parser — the same decode DevTools's consumer
 * runs). The sources ride as the map's `sources` array; the frames keep the
 * map's byte order (ascending offsets), which the translator's binary
 * search relies on.
 */
export function mapToGlueTable(mapJson: string): { sources: string[]; frames: Array<[number, number, number, number]> } {
  const parsed = parseWasmSourceMap(mapJson);
  return {
    sources: parsed.sources,
    frames: parsed.frames.map((row) => {
      const [offset, source, line, column] = Array.isArray(row) ? row : [row.offset, row.source, row.line, row.column];
      return [offset, source, line, column] as [number, number, number, number];
    }),
  };
}

export function writeWebGlue(
  wasm: Uint8Array,
  output: string,
  moduleName?: string,
  web?: WebConfig,
  debug?: GlueDebugCarry,
  sourceMap?: { sources: string[]; frames: Array<[number, number, number, number]> },
  inlineBytes?: Uint8Array,
): void {
  let declaredImports: ModuleImport[];
  try {
    // A copy, so the bytes back a plain ArrayBuffer (the DOM BufferSource
    // type rejects a SharedArrayBuffer view, which the compile result only
    // names in its widest form).
    declaredImports = WebAssembly.Module.imports(new WebAssembly.Module(wasm.slice())) as ModuleImport[];
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to inspect the module's imports: ${msg}`);
    process.exit(1);
  }
  let generated: ReturnType<typeof generateGlue>;
  try {
    generated = generateGlue(wasm, declaredImports, {
      moduleName: tsModuleName(moduleName, output),
      // The glue reads its sibling module when load() is called without the
      // bytes — the wasm the build writes beside the glue (see gluePath) —
      // unless the module fit the --inline-max-bytes threshold and the
      // bytes are embedded instead: one self-contained file, no fetch.
      ...(inlineBytes !== undefined ? { inlineBytes } : { wasmName: basename(output) }),
      ...(web?.views !== undefined ? { views: web.views } : {}),
      ...(web?.chars !== undefined ? { chars: web.chars } : {}),
      ...(web?.results !== undefined ? { results: web.results } : {}),
      ...(debug !== undefined ? { debug } : {}),
      ...(sourceMap !== undefined ? { sourceMap } : {}),
    });
  } catch (err) {
    if (err instanceof GlueConfigError) {
      console.error(`error: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
  if (generated === undefined) {
    console.log(
      `note: ${displayPath(gluePath(output))} not written — the module carries no rho_abi section (or one this compiler cannot read)`,
    );
    return;
  }
  const jsPath = gluePath(output);
  const dtsPath = declarationsPath(output);
  try {
    writeFileSync(jsPath, generated.js, "utf8");
    writeFileSync(dtsPath, generated.dts, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to write the glue: ${msg}`);
    process.exit(1);
  }
  const plural = generated.exports === 1 ? "" : "s";
  console.log(`wrote ${displayPath(jsPath)} (glue, ${generated.exports} export${plural})`);
  console.log(`wrote ${displayPath(dtsPath)} (glue declarations)`);
  if (inlineBytes !== undefined) {
    console.log(
      `note: the glue embeds the module (${inlineBytes.length} bytes, at or below the --inline-max-bytes threshold) — load() needs no sibling fetch`,
    );
  }
  if (generated.skipped.length > 0) {
    console.log(`note: skipped ${generated.skipped.join(", ")}`);
  }
}

/**
 * The byte loader the lib build's `<name>.js` glue carries as its default
 * export's tail: read `<name>.wasm` from beside the glue file — Node's fs
 * through `process.getBuiltinModule` (never a top-level `node:` import, so
 * a browser bundler has nothing to stub and a Node run of the same bundle
 * still reaches the real modules), or `fetch` everywhere else. The URL is
 * `new URL("./<name>.wasm", import.meta.url)`, which stays correct through
 * an `npm install` (the .wasm ships in the same directory as the .js) and
 * a plain filesystem checkout alike.
 */
function libLoaderJs(wasmName: string): string {
  return [
    ``,
    `// The package's loader: reads ${wasmName} from beside this file (Node fs or`,
    `// fetch) and instantiates it once per load() call. Bundled apps consume the`,
    `// pair through @play-rho/vite-plugin instead, which serves the .wasm itself.`,
    `async function __rhoLoadPackageBytes(url) {`,
    `  if (typeof process !== "undefined" && process.versions?.node) {`,
    `    const { readFile } = process.getBuiltinModule("node:fs/promises");`,
    `    const { fileURLToPath } = process.getBuiltinModule("node:url");`,
    `    return readFile(fileURLToPath(url));`,
    `  }`,
    `  const response = await fetch(url);`,
    `  return response.arrayBuffer();`,
    `}`,
  ].join("\n");
}

/**
 * The `--lib` tail of `rho build`: write the publishable artifact set into
 * `outDir` — `<name>.wasm`, `<name>.js` (the same module-prefixed ES-module
 * glue `--web` generates, plus the package tail the shape spells),
 * `<name>.d.ts`, the `abi.json` and the `package.json`. Every generated
 * TypeScript name carries the module's name as its prefix (`rhoTsNames`), so
 * two libraries' artifact sets import into one app without identifier
 * collisions — the law the multi-module story is built on. The package
 * document carries no toolchain marker: the shape is what the entry IS (a
 * consumer imports it and the shipped loader answers), and the wasm's own
 * `rho_abi` section is the ABI record.
 *
 * The default shape is `standalone`: the module is the ordinary static
 * `library: true` build (no `rho.core` import), the glue embeds the frozen
 * runtime bundle (no undeclared import, nothing to install beside the
 * tarball), the module initializes once at import, every exported
 * function/member is a direct named export, and the module object is the
 * default export. `--shared` keeps the dynamic-core shape: the module
 * imports the shared `rho.core` surface, and its loader makes
 * `options.core` optional — an explicit core stays the override, a load
 * without one creates the default core through the runtime package's
 * `createCore` (the dependency the package declares). `--both` adds the
 * explicit-core loader beside it at `./core` — one wasm, one abi.json,
 * each loader holding one law.
 */
export function writeLibPackage(
  wasm: Uint8Array,
  outDir: string,
  name: string,
  moduleName: string | undefined,
  web: WebConfig | undefined,
  meta: { version: string; description?: string; license?: string },
  /** The package shape: "standalone" — the default, self-contained — or the dynamic-core loader flavors ("explicit", "shared", or both). */
  shape: "standalone" | readonly ("explicit" | "shared")[],
  report?: { coreVersion: { major: number; minor: number }; heapStart: number },
  /**
   * The build's source map JSON (`--sourcemap`), for the external spelling:
   * written as `<name>.wasm.map` beside `<name>.wasm` — the exact name the
   * module's `sourceMappingURL` section spells — and added to the package's
   * `files`, so a published facade's map rides the tarball and DevTools
   * resolves the section against a real sibling. Absent (embedded or no
   * map): no side file, and `files` names none.
   */
  sourceMap?: string,
): void {
  const moduleTsName = moduleName ?? name;
  let declaredImports: ModuleImport[];
  try {
    declaredImports = WebAssembly.Module.imports(new WebAssembly.Module(wasm.slice())) as ModuleImport[];
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to inspect the module's imports: ${msg}`);
    process.exit(1);
  }
  const standalone = shape === "standalone";
  const flavors: readonly ("explicit" | "shared")[] = standalone ? [] : shape;
  const sharedWanted = flavors.includes("shared");
  const explicitWanted = flavors.includes("explicit");
  // Both flavors requested: the auto-core loader is the package's main
  // entry (the zero-configuration reading is the default one) and the
  // explicit-core loader rides the `./core` subpath — one wasm, one
  // abi.json, two loaders each holding one law.
  const primary: "explicit" | "shared" = sharedWanted ? "shared" : "explicit";
  // The artifact list walks the primary flavor first, whatever order the
  // caller spelled, so the package's files read main-entry-first.
  const ordered = [primary, ...flavors.filter((flavor) => flavor !== primary)];
  const names = rhoTsNames(moduleTsName);
  const wasmName = `${name}.wasm`;
  const jsName = `${name}.js`;
  const dtsName = `${name}.d.ts`;
  const abiJsonName = `${name}.abi.json`;
  // The dynamic flavors' file names ride the primary/secondary split.
  const jsNameOf = (flavor: "explicit" | "shared"): string =>
    flavor === primary ? jsName : `${name}.core.js`;
  const dtsNameOf = (flavor: "explicit" | "shared"): string =>
    flavor === primary ? dtsName : `${name}.core.d.ts`;
  const dynamicOf = (flavor: "explicit" | "shared") => ({
    coreMajor: report!.coreVersion.major,
    coreMinor: report!.coreVersion.minor,
    heapStart: report!.heapStart,
    poolBase: DYNAMIC_POOL_BASE,
    ...(flavor === "shared" ? { shared: true } : {}),
  });
  if (!standalone && report === undefined) {
    console.error(
      "error: the dynamic library flavors need the build report's core version and heap start",
    );
    process.exit(1);
  }
  const generated = new Map<"explicit" | "shared", NonNullable<ReturnType<typeof generateGlue>>>();
  let standaloneGlue: NonNullable<ReturnType<typeof generateGlue>> | undefined;
  if (standalone) {
    let one: ReturnType<typeof generateGlue>;
    try {
      one = generateGlue(wasm, declaredImports, {
        moduleName: moduleTsName,
        ...(web?.views !== undefined ? { views: web.views } : {}),
        ...(web?.chars !== undefined ? { chars: web.chars } : {}),
        ...(web?.results !== undefined ? { results: web.results } : {}),
        wasmName,
        // The standalone glue carries its machinery: the frozen runtime
        // bundle replaces the import — no undeclared import, nothing to
        // install beside the tarball.
        vendoredRuntime: libRuntimeBundle(),
      });
    } catch (err) {
      if (err instanceof GlueConfigError) {
        console.error(`error: ${err.message}`);
        process.exit(1);
      }
      throw err;
    }
    if (one === undefined) {
      console.error(
        "error: the compiled module carries no rho_abi section (or one this compiler cannot read) — nothing to package",
      );
      process.exit(1);
    }
    standaloneGlue = one;
  } else {
    for (const flavor of flavors) {
      let one: ReturnType<typeof generateGlue>;
      try {
        one = generateGlue(wasm, declaredImports, {
          moduleName: moduleTsName,
          ...(web?.views !== undefined ? { views: web.views } : {}),
          ...(web?.chars !== undefined ? { chars: web.chars } : {}),
          ...(web?.results !== undefined ? { results: web.results } : {}),
          wasmName,
          dynamic: dynamicOf(flavor),
        });
      } catch (err) {
        if (err instanceof GlueConfigError) {
          console.error(`error: ${err.message}`);
          process.exit(1);
        }
        throw err;
      }
      if (one === undefined) {
        console.error(
          "error: the compiled module carries no rho_abi section (or one this compiler cannot read) — nothing to package",
        );
        process.exit(1);
      }
      generated.set(flavor, one);
    }
  }
  // The package tails. The standalone shape initializes once at import and
  // re-exports the module surface directly; the dynamic flavors keep the
  // loader function a host aims at its own core instance (the explicit
  // flavor) or lets a load without options.core create the default core
  // through the runtime package (the shared flavor). In all of them, the
  // named `load<Name>(source?, options?)` and `compile<Name>` stay exactly
  // as the glue body spells them.
  const loadFromUrl = `load${names.prefix}FromUrl`;
  const jsOf = (flavor: "explicit" | "shared"): string => {
    const one = generated.get(flavor)!;
    return [
      one.js,
      libLoaderJs(wasmName),
      ``,
      `export default async function ${loadFromUrl}(options) {`,
      `  return ${names.load}(await __rhoLoadPackageBytes(new URL(${JSON.stringify(`./${wasmName}`)}, import.meta.url)), options);`,
      `}`,
      ``,
    ].join("\n");
  };
  const dtsOf = (flavor: "explicit" | "shared"): string => {
    const one = generated.get(flavor)!;
    return [
      one.dts,
      ``,
      `/**`,
      ` * Loads the module from ${wasmName}, read from beside this package's`,
      ` * ${jsNameOf(flavor)} (Node fs or fetch). Same surface as ${names.load}: one`,
      ` * validated method per export on the returned module.`,
      ` */`,
      `export default function ${loadFromUrl}(options?: ${names.loadOptions}): Promise<${names.module}>;`,
      ``,
    ].join("\n");
  };
  // The ABI's fourth artifact: the per-module instance of
  // spec/abi.md's chapters 1, 3 and 5 — identity, the boundary (every
  // export's signature and the exported types' shape records), and — the
  // dynamic flavors only — the memory law (where this module's static data
  // sits in the shared linear memory, where the shared heap begins) and the
  // core version pair riding the section. A consumer reads it without
  // parsing the wasm.
  const abiJson = generateAbiJson(wasm, {
    // A module is named or the artifact refuses: the manifest's
    // `module-name`, else the output artifact's basename (moduleTsName).
    moduleName: moduleTsName,
    ...(!standalone
      ? { dynamic: { staticDataBase: DYNAMIC_POOL_BASE, heapStart: report!.heapStart } }
      : {}),
  });
  if (abiJson === undefined) {
    console.error("error: the compiled module carries no rho_abi section — no abi.json to write");
    process.exit(1);
  }
  // The package manifest the shapes spell. The standalone shape is the
  // complete, publishable document: every field is final — the name,
  // version, description and license ride the rho.toml `[package]` table
  // (the description generated when the author spelled none), and no
  // toolchain marker rides the field list — the shape is what the entry is,
  // and the wasm's rho_abi section is the ABI record. Nothing here awaits a
  // hand edit, and no runtime dependency rides the field list: the glue
  // carries its machinery. The dynamic flavors keep the skeleton to fill in
  // before publishing: the shared flavor's loader imports its machinery
  // from the runtime package (the auto-core leg creates the default core
  // through it), so the package declares the dependency — a fresh
  // consumer's install resolves it, no repo, no hand wiring. The
  // explicit-only skeleton stays dependency-free exactly as before.
  // The exports map carries every entry the package serves; the
  // "./package.json" row is the npm convention for exposing the manifest
  // itself to tooling that resolves it through the package's own name.
  const exportsMap: Record<string, { types: string; default: string } | string> = standalone
    ? {
        ".": { types: `./${dtsName}`, default: `./${jsName}` },
        "./package.json": "./package.json",
      }
    : {
        ".": { types: `./${dtsNameOf(primary)}`, default: `./${jsNameOf(primary)}` },
      };
  if (!standalone && explicitWanted && sharedWanted) {
    exportsMap["./core"] = { types: `./${dtsNameOf("explicit")}`, default: `./${jsNameOf("explicit")}` };
  }
  const files: string[] = standalone
    ? [wasmName, ...(sourceMap !== undefined ? [`${wasmName}.map`] : []), jsName, dtsName, abiJsonName]
    : [
        wasmName,
        ...(sourceMap !== undefined ? [`${wasmName}.map`] : []),
        ...ordered.flatMap((flavor) => [jsNameOf(flavor), dtsNameOf(flavor)]),
        abiJsonName,
      ];
  const packageJson = JSON.stringify(
    standalone
      ? {
          name,
          version: meta.version,
          description: meta.description ?? `rho library ${name}`,
          type: "module",
          exports: exportsMap,
          types: `./${dtsName}`,
          files,
          // The floor is the generated package's own, not the toolchain's:
          // the glue reads its sibling wasm through process.getBuiltinModule,
          // which the v20 line first ships in v20.16.0 — a consumer runs the
          // package there even though building it needs Node >= 24.
          engines: { node: ">=20.16.0" },
          sideEffects: false,
          license: meta.license ?? "UNLICENSED",
        }
      : {
          name,
          version: "0.0.0",
          description: `rho library ${name} — fill in the real name, version and description before publishing.`,
          type: "module",
          exports: exportsMap,
          types: `./${dtsNameOf(primary)}`,
          files,
          sideEffects: false,
          license: "MIT",
          ...(sharedWanted ? { dependencies: { "@play-rho/runtime": `^${runtimePackageVersion()}` } } : {}),
        },
    null,
    2,
  ) + "\n";
  const wasmPath = join(outDir, wasmName);
  const abiJsonPath = join(outDir, abiJsonName);
  const manifestPath = join(outDir, "package.json");
  // The standalone tail: the glue plus the direct named surface (the module
  // object rides the default export). A module export sharing a top-level
  // entry's name (`loadGeomlib`, `compileGeomlib`) cannot re-export under
  // it — the method stays on the module object, and the direct surface
  // skips it by name.
  const standaloneTail = standalone
    ? (() => {
        const reserved = new Set<string>([names.load, names.compile]);
        const members = standaloneGlue!.moduleMembers.filter((member) => !reserved.has(member));
        return {
          js: standaloneGlue!.js + standalonePackageJs({ names, wasmName, members }),
          dts: standaloneGlue!.dts + standalonePackageDts({ names, wasmName, members }),
        };
      })()
    : undefined;
  try {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(wasmPath, wasm);
    if (sourceMap !== undefined) {
      // The map rides as `<name>.wasm.map` — the exact name the module's
      // `sourceMappingURL` section spells — so a shipped facade's section
      // resolves against a real sibling in the tarball.
      writeFileSync(join(outDir, `${wasmName}.map`), sourceMap, "utf8");
      console.log(`wrote ${displayPath(join(outDir, `${wasmName}.map`))} (${Buffer.byteLength(sourceMap, "utf8")} bytes)`);
    }
    if (standalone) {
      writeFileSync(join(outDir, jsName), standaloneTail!.js, "utf8");
      writeFileSync(join(outDir, dtsName), standaloneTail!.dts, "utf8");
    } else {
      for (const flavor of ordered) {
        writeFileSync(join(outDir, jsNameOf(flavor)), jsOf(flavor), "utf8");
        writeFileSync(join(outDir, dtsNameOf(flavor)), dtsOf(flavor), "utf8");
      }
    }
    writeFileSync(abiJsonPath, abiJson, "utf8");
    writeFileSync(manifestPath, packageJson, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to write the library package into '${displayPath(outDir)}': ${msg}`);
    process.exit(1);
  }
  console.log(`wrote ${displayPath(wasmPath)} (${wasm.length} bytes)`);
  if (standalone) {
    const plural = standaloneGlue!.exports === 1 ? "" : "s";
    console.log(`wrote ${displayPath(join(outDir, jsName))} (standalone glue, ${standaloneGlue!.exports} export${plural})`);
    console.log(`wrote ${displayPath(join(outDir, dtsName))} (glue declarations)`);
    console.log(`wrote ${displayPath(abiJsonPath)} (ABI identity and boundary signatures)`);
    console.log(`wrote ${displayPath(manifestPath)} (the publishable package document)`);
    if (standaloneGlue!.skipped.length > 0) {
      console.log(`note: skipped ${standaloneGlue!.skipped.join(", ")}`);
    }
  } else {
    for (const flavor of ordered) {
      const one = generated.get(flavor)!;
      const plural = one.exports === 1 ? "" : "s";
      // The established line keeps its shape (`glue + package loader, N
      // export(s)` — the pin other tools read); the flavor rides behind it.
      const kind =
        flavor === "shared"
          ? explicitWanted
            ? "the auto-core flavor (options.core optional)"
            : "the auto-core flavor (a load without options.core creates the default core)"
          : "the explicit-core flavor (options.core required)";
      console.log(`wrote ${displayPath(join(outDir, jsNameOf(flavor)))} (glue + package loader, ${one.exports} export${plural}, ${kind})`);
      console.log(`wrote ${displayPath(join(outDir, dtsNameOf(flavor)))} (glue declarations)`);
    }
    console.log(`wrote ${displayPath(abiJsonPath)} (ABI identity, memory layout and boundary signatures)`);
    console.log(`wrote ${displayPath(manifestPath)} (package skeleton — fill in name and version before publishing)`);
    const skipped = [...new Set(flavors.flatMap((flavor) => generated.get(flavor)!.skipped))];
    if (skipped.length > 0) {
      console.log(`note: skipped ${skipped.join(", ")}`);
    }
  }
}

/**
 * The npm version of this build's `@play-rho/runtime` — the dependency
 * range a shared library package's skeleton declares. Read once from the
 * runtime package's own manifest through the same resolution the embed's
 * ABI-pair reader uses; a missing version is a refused build, never a
 * guessed range.
 */
let cachedRuntimePackageVersion: string | undefined;
function runtimePackageVersion(): string {
  if (cachedRuntimePackageVersion === undefined) {
    const pkgJson = createRequire(import.meta.url).resolve("@play-rho/runtime/package.json");
    const parsed = JSON.parse(readFileSync(pkgJson, "utf8")) as { version?: unknown };
    if (typeof parsed.version !== "string" || parsed.version === "") {
      console.error(`error: ${displayPath(pkgJson)} carries no version — reinstall @play-rho/runtime`);
      process.exit(1);
    }
    cachedRuntimePackageVersion = parsed.version;
  }
  return cachedRuntimePackageVersion;
}

/**
 * The `--dts` tail of `rho build`: generate the module's TypeScript
 * declarations from its `rho_abi` section and write them next to it (see
 * `declarationsPath`). A module without a readable section, or without a
 * single function to declare on either side of the boundary — no `pub fn`
 * exports AND no extern imports the section records — writes nothing and
 * says so — a note, not an error: the module itself built fine. A module
 * that only IMPORTS (externs, no pub fns) still gets its file: the
 * declarations' imports interface types the host functions it expects,
 * which is the export-side story read backwards. The interface's name —
 * like every generated type name — carries the module's name as its prefix:
 * the manifest's `module-name`, else the output artifact's basename
 * (`tsModuleName`).
 */
export function writeBuildDeclarations(wasm: Uint8Array, output: string, moduleName?: string): void {
  const dtsPath = declarationsPath(output);
  const generated = generateDeclarations(wasm, {
    moduleName: tsModuleName(moduleName, output),
  });
  if (generated === undefined) {
    console.log(
      `note: ${displayPath(dtsPath)} not written — the module carries no rho_abi section (or one this compiler cannot read)`,
    );
    return;
  }
  if (generated.exports === 0 && generated.imports === 0) {
    console.log(
      `note: ${displayPath(dtsPath)} not written — the module exports no functions to declare`,
    );
    return;
  }
  try {
    writeFileSync(dtsPath, generated.text, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to write '${displayPath(dtsPath)}': ${msg}`);
    process.exit(1);
  }
  const plural = generated.exports === 1 ? "" : "s";
  // An imports-only module declares no functions — what it writes is the
  // module-prefixed imports interface, so the summary names that instead of
  // a count of 0.
  const summary =
    generated.exports > 0
      ? `${generated.exports} declaration${plural}`
      : "the module's imports interface";
  console.log(`wrote ${displayPath(dtsPath)} (${summary})`);
  if (generated.skipped.length > 0) {
    console.log(`note: skipped ${generated.skipped.join(", ")}`);
  }
}

/**
 * A clean exit-1 refusal for `--wasmtime` with an `oom = "hook"` module:
 * wasmtime is a plain WASI engine and cannot provide the `rho.oom` import,
 * so the module needs the in-process engine.
 */
export function refuseWasmtimeOomHook(): never {
  console.error(
    'error: module built with oom = "hook" needs the in-process engine; wasmtime cannot provide the hook',
  );
  process.exit(USAGE_EXIT);
}

/**
 * A clean exit-1 refusal for `--wasmtime` with a module that reads a
 * built-in host group: the module's import section names `rho_clock`
 * functions (the pair std/clock wraps, or a sibling extern a program
 * declared in the same namespace), `rho_canvas` functions (the surface
 * std/canvas wraps), `rho_webaudio` functions (the graph std/webaudio
 * wraps), `rho_serial` functions (the replay ports std/serial wraps),
 * `rho_webcodecs` functions (the frames and encoders web/webcodecs
 * wraps), `rho_webgl` functions (the replay contexts web/webgl wraps), or
 * the `rho_debug.step` hook (the instrumented
 * `debug = "full"` build's debugger leg), and wasmtime is a plain WASI
 * engine that links no host functions. The refused pairs are named, and so
 * is the way out — the in-process engine carries the built-in groups by
 * default.
 */
export function refuseWasmtimeHostGroup(label: string, wasm: Uint8Array<ArrayBuffer>): void {
  let mod: WebAssembly.Module;
  try {
    mod = new WebAssembly.Module(wasm);
  } catch {
    return; // let the engine report an unreadable module
  }
  const wanted = WebAssembly.Module.imports(mod)
    .filter(
      (imp) =>
        imp.kind === "function" &&
        (imp.module === RHO_CLOCK_NAMESPACE ||
          imp.module === RHO_CANVAS_NAMESPACE ||
          imp.module === RHO_WEBAUDIO_NAMESPACE ||
          imp.module === RHO_SERIAL_NAMESPACE ||
          imp.module === RHO_WEBCODECS_NAMESPACE ||
          imp.module === RHO_WEBGL_NAMESPACE ||
          imp.module === RHO_WEBGPU_NAMESPACE ||
          imp.module === RHO_MIDI_NAMESPACE ||
          imp.module === RHO_DEBUG_NAMESPACE),
    )
    .map((imp) => `${imp.module}.${imp.name}`);
  // The process surface rides the preloaded bridge (exit forwards to the
  // engine's own proc_exit, the cancellation poll answers 0) — except the
  // interrupt registration, which no engine-host serves: a signal ends the
  // wasmtime process itself, so there is nothing to register against. The
  // refusal names the field and the alternative, before any spawn.
  const interruptWanted = WebAssembly.Module.imports(mod).some(
    (imp) => imp.kind === "function" && imp.module === RHO_PROCESS_NAMESPACE && imp.name.endsWith("armInterrupt"),
  );
  if (interruptWanted) {
    console.error(
      `error: module '${label}' registers an interrupt handler (${RHO_PROCESS_NAMESPACE}.armInterrupt) — wasmtime runs plain WASI commands and cannot dispatch one: a signal ends the engine's own process (drop the onInterrupt call — poll process.cancelled() and end with process.exit(code) — or drop --wasmtime to run with the built-in engine, where the registration refuses by name the same way)`,
    );
    process.exit(1);
  }
  if (wanted.length === 0) return;
  const clockWanted = wanted.some((name) => name.startsWith(`${RHO_CLOCK_NAMESPACE}.`));
  const audioWanted = wanted.some((name) => name.startsWith(`${RHO_WEBAUDIO_NAMESPACE}.`));
  const stepWanted = wanted.some((name) => name.startsWith(`${RHO_DEBUG_NAMESPACE}.`));
  const serialWanted = wanted.some((name) => name.startsWith(`${RHO_SERIAL_NAMESPACE}.`));
  const webcodecsWanted = wanted.some((name) => name.startsWith(`${RHO_WEBCODECS_NAMESPACE}.`));
  const webglWanted = wanted.some((name) => name.startsWith(`${RHO_WEBGL_NAMESPACE}.`));
  const webgpuWanted = wanted.some((name) => name.startsWith(`${RHO_WEBGPU_NAMESPACE}.`));
  const midiWanted = wanted.some((name) => name.startsWith(`${RHO_MIDI_NAMESPACE}.`));
  const group = clockWanted
    ? "clock"
    : audioWanted
      ? "audio graph"
      : stepWanted
        ? "step hook"
        : serialWanted
          ? "serial ports"
          : webcodecsWanted
            ? "webcodecs frames and encoders"
            : webglWanted
              ? "replay contexts"
              : webgpuWanted
                ? "WebGPU devices"
                : midiWanted
                  ? "MIDI devices"
                  : "canvas";
  console.error(
    `error: module '${label}' imports the host ${group} (${wanted.join(", ")}) — wasmtime runs plain WASI commands and cannot link host functions; drop --wasmtime to run with the built-in ${group === "step hook" ? "engine (the hook binds as a no-op unless a debugger drives it)" : group}`,
  );
  process.exit(1);
}

/**
 * The project-shaped answer a cache hit rebuilds for the run paths: the
 * stored wasm, the hit's unit list as modules, and a composite source
 * assembled lazily — the trap reports are its only readers, and a clean
 * run never names the text, so the hit serves without reading the closure
 * the stat fast path just validated.
 */
export function cachedRunProject(
  outcome: Extract<RhoCacheResult, { ok: true }>,
  typeTags: TypeTagRecord[] | undefined,
): ProjectCompileResult {
  const project = {
    result: {
      ok: true,
      wasm: outcome.wasm,
      diagnostics: [],
      ...(typeTags !== undefined ? { ir: tagsToIr(typeTags) } : {}),
    },
    composite: "",
    modules: unitsToModules(outcome.units),
  } as ProjectCompileResult;
  let composite: string | undefined;
  Object.defineProperty(project, "composite", {
    enumerable: true,
    get() {
      if (composite === undefined) composite = outcome.units.map((unit) => unit.source).join("\n");
      return composite;
    },
  });
  return project;
}

/**
 * The leak report's naming rows off a compile's IR: every struct, enum and
 * closure tag with the name the report prints, and the structs' drop-hook
 * flag (the `[Drop]` mark). This is the whole surface the run's leak report
 * reads off `result.ir` — a cached run's hit has no compile to read, so the
 * cache record carries exactly these rows beside the bytes.
 */
export function leakTypeTags(ir: IrModule | undefined): TypeTagRecord[] {
  if (ir === undefined) return [];
  return [
    ...ir.structs.map((s) => ({
      kind: "struct" as const,
      tag: s.typeId,
      name: s.name,
      ...(s.dropFunc !== undefined ? { drop: true } : {}),
    })),
    ...ir.enums.map((e) => ({ kind: "enum" as const, tag: e.typeId, name: e.name })),
    ...(ir.closures ?? []).map((c) => ({ kind: "closure" as const, tag: c.typeId, name: "closure" })),
  ];
}

/**
 * The IR stub a cache hit answers the leak report's reads with, rebuilt from
 * the record's naming rows. Only the two readers' tables are carried (see
 * `leakTypeTags`); the rest of the IR is compile-time-only and no reader
 * past the run's compile touches it.
 */
function tagsToIr(tags: TypeTagRecord[]): IrModule {
  return {
    structs: tags
      .filter((row) => row.kind === "struct")
      .map((row) => ({ kind: "struct", name: row.name, typeId: row.tag, ...(row.drop === true ? { dropFunc: "" } : {}) })),
    enums: tags
      .filter((row) => row.kind === "enum")
      .map((row) => ({ kind: "enum", name: row.name, typeId: row.tag })),
    closures: tags
      .filter((row) => row.kind === "closure")
      .map((row) => ({ kind: "closure", typeId: row.tag, captures: [], size: 0 })),
    funcs: [],
  } as unknown as IrModule;
}

/**
 * One binary dependency the build links through the doors: a `[dependencies]`
 * entry whose package ships `*.wasm` and its `abi.json` (the lib build's
 * artifact set) with no rho sources beside them — source stays the default,
 * so a package that carries sources still compiles from them.
 */
interface BinaryDep {
  name: string;
  /** The absolute path of the dependency's wasm (the build copies the pruned module beside the app's output). */
  wasmPath: string;
  /** The dependency's module bytes. */
  wasm: Uint8Array;
  /** The dep's abi.json facts (the memory law): static pool base and the heap start the loader aims the shared bump pointer above. */
  staticDataBase: number;
  heapStart: number;
}

/** The byte address one 64 KiB page up from (the dynamic window's page granularity). */
export function nextDynamicPage(addr: number): number {
  return Math.max(DYNAMIC_POOL_BASE, Math.ceil(addr / 65536) * 65536);
}

/**
 * The binary dependencies of one manifest: for each `[dependencies]` entry,
 * a package root that carries `<name>.wasm` and no `.rho` source under it is
 * a binary dependency — read its wasm and its `abi.json` (the memory law a
 * consumer's link needs; a package without the json is refused naming the
 * rebuild). A root with sources compiles from them as always.
 */
export function resolveBinaryDeps(manifest: Manifest): BinaryDep[] {
  const deps: BinaryDep[] = [];
  for (const dep of manifest.dependencies) {
    if (dep.kind !== "path" || dep.root === "") continue;
    const wasmPath = join(dep.root, `${dep.name}.wasm`);
    if (!existsSync(wasmPath)) continue;
    if (hasRhoSourceUnder(dep.root)) continue;
    const abiJsonPath = join(dep.root, `${dep.name}.abi.json`);
    if (!existsSync(abiJsonPath)) {
      console.error(
        `error: the binary dependency '${dep.name}' (${displayPath(dep.root)}) ships no ${dep.name}.abi.json beside its ${dep.name}.wasm — the consumer's link reads the memory layout from it; rebuild the package with 'rho build --lib'`,
      );
      process.exit(1);
    }
    let wasm: Uint8Array;
    try {
      wasm = new Uint8Array(readFileSync(wasmPath));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to read '${displayPath(wasmPath)}': ${msg}`);
      process.exit(1);
    }
    let facts: { memory?: { staticDataBase?: number; heapStart?: number } };
    try {
      facts = JSON.parse(readFileSync(abiJsonPath, "utf8"));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to read '${displayPath(abiJsonPath)}': ${msg}`);
      process.exit(1);
    }
    const staticDataBase = facts.memory?.staticDataBase;
    const heapStart = facts.memory?.heapStart;
    if (typeof staticDataBase !== "number" || typeof heapStart !== "number") {
      console.error(
        `error: the binary dependency '${dep.name}' (${displayPath(abiJsonPath)}) carries no memory block — a dynamic library's abi.json always does; rebuild the package with 'rho build --lib'`,
      );
      process.exit(1);
    }
    deps.push({ name: dep.name, wasmPath, wasm, staticDataBase, heapStart });
  }
  // The per-module window law: every linked module relocates its static
  // pool into the dynamic region, each to its OWN 64 KiB-aligned window,
  // and two pools that overlap corrupt each other's literals. A shipped
  // artifact's window is fixed — its baked pool addresses ride its bytes —
  // so two binary dependencies whose shipped windows collide refuse here,
  // naming both; a module the consuming build compiles (`[link] separate`,
  // the application itself) takes the next free page above the windows
  // already claimed (the build driver's window walk).
  const sorted = [...deps].sort((a, b) => a.staticDataBase - b.staticDataBase);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const at = sorted[i]!;
    if (at.staticDataBase < prev.heapStart) {
      console.error(
        `error: the binary dependencies '${prev.name}' and '${at.name}' ship overlapping static-data windows (${prev.name} [${prev.staticDataBase}, ${prev.heapStart}), ${at.name} [${at.staticDataBase}, ${at.heapStart})) — two linked modules whose pools overlap corrupt each other's literals in the shared memory; link the packages from sources ([link] separate builds each at its own window) or link one package at a time`,
      );
      process.exit(1);
    }
  }
  return deps;
}

/** Whether any `.rho` file sits under a dependency root (recursively). */
function hasRhoSourceUnder(root: string): boolean {
  let found = false;
  const walk = (dir: string): void => {
    if (found) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found) return;
      const at = join(dir, entry.name);
      if (entry.isDirectory()) walk(at);
      else if (entry.isFile() && entry.name.endsWith(".rho")) found = true;
    }
  };
  walk(root);
  return found;
}

/**
 * The `[link] separate` builder: a named SOURCE dependency builds as its
 * own dynamic module (the lib shape, its own manifest's [lib.instantiate]
 * applying) and links through the doors — the application build's separate
 * shape. The dependency's module and abi.json land in a staging directory
 * beside the app's output, and the returned BinaryDep joins the link the
 * binary path already drives. `poolBase` is the window the build driver's
 * walk assigned this module — its static pool relocates there, disjoint
 * from every other linked module's (the several-entry build's per-module
 * window law), and the staged abi.json records the same fact.
 */
export function buildSeparateDependency(manifest: Manifest, stagingDir: string, name: string, poolBase: number): BinaryDep {
  const entry = manifest.dependencies.find((d) => d.name === name);
  if (entry === undefined || entry.kind !== "path" || entry.root === "") {
    console.error(
      `error: [link] separate names '${name}', which no path dependency of this project declares — the separate shape builds a dependency's sources as their own module; declare it under [dependencies] first`,
    );
    process.exit(1);
  }
  const manifestPath = join(entry.root, "rho.toml");
  if (!existsSync(manifestPath)) {
    console.error(
      `error: [link] separate names '${name}', whose dependency at ${displayPath(entry.root)} carries no rho.toml — the separate shape builds the dependency's own manifest`,
    );
    process.exit(1);
  }
  const depManifest = withManifestErrors(() => loadManifest(manifestPath));
  const report: { heapStart?: number; coreVersion?: { major: number; minor: number } } = {};
  const libOpts: EmitOptions = {
    library: true,
    dynamicCore: true,
    poolBase,
    ...(depManifest.libInstantiate.length > 0 ? { libInstantiate: depManifest.libInstantiate } : {}),
    names: false,
    onReport: (r) => {
      report.heapStart = r.heapStart;
      report.coreVersion = r.coreVersion;
    },
  };
  const built = compileManifestEntry(depManifest, libOpts);
  const wasm = built.result.wasm!;
  if (report.heapStart === undefined) {
    console.error(`error: the separate build of '${name}' answered no heap start — its module cannot be linked`);
    process.exit(1);
  }
  const abiJson = generateAbiJson(wasm, {
    moduleName: depManifest.name,
    dynamic: { staticDataBase: poolBase, heapStart: report.heapStart },
  });
  try {
    mkdirSync(stagingDir, { recursive: true });
    writeFileSync(join(stagingDir, `${name}.wasm`), wasm);
    if (abiJson !== undefined) writeFileSync(join(stagingDir, `${name}.abi.json`), abiJson, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to write the separate build of '${name}' into '${displayPath(stagingDir)}': ${msg}`);
    process.exit(1);
  }
  console.log(
    `separate: built '${name}' as its own module (${wasm.length} bytes, static data at ${poolBase}) — it links through its doors`,
  );
  return { name, wasmPath: join(stagingDir, `${name}.wasm`), wasm, staticDataBase: poolBase, heapStart: report.heapStart };
}

/**
 * The consumer's link driver: after the app's module compiled with
 * `linkDeps`, prune every binary dependency to the doors the program
 * reached — bodies `unreachable`, unreferenced data segments dropped,
 * module and section rewritten together — and write the pruned modules and
 * the link manifest beside the app's output. `rho run` reads the manifest
 * to chain the load (core instance, then the dependencies, then the app).
 */
export function writeLinkedArtifacts(
  output: string,
  wasm: Uint8Array,
  deps: BinaryDep[],
  appHeapStart: number,
): void {
  // The doors the program reached, off the app's own import section: every
  // (module = rho.link.<dep>, field = $door) pair is a reached door.
  let mod: WebAssembly.Module;
  try {
    mod = new WebAssembly.Module(wasm.slice());
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: the built module does not parse (${msg})`);
    process.exit(1);
  }
  const imports = WebAssembly.Module.imports(mod);
  const outDir = dirname(output);
  const stem = basename(output).replace(/\.wasm$/, "");
  const depsDir = join(outDir, `${stem}.deps`);
  const manifestRows: unknown[] = [];
  try {
    mkdirSync(depsDir, { recursive: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to create '${displayPath(depsDir)}': ${msg}`);
    process.exit(1);
  }
  for (const dep of deps) {
    const key = linkImportModule(dep.name);
    const doors = imports.filter((imp) => imp.module === key).map((imp) => imp.name);
    const depAbi = readRhoAbi(dep.wasm);
    if (depAbi === undefined || depAbi.link === undefined) {
      console.error(
        `error: the binary dependency '${dep.name}' carries no link record — a linked package always does; rebuild it with 'rho build --lib'`,
      );
      process.exit(1);
    }
    // The link verification: every door the program imports must exist in
    // the dependency's record, and its signature content hash must match the
    // hash the dep's own section keys it by — the two are the same section,
    // so this holds for an intact package; a mismatch names the rebuild.
    for (const door of doors) {
      const row = depAbi.link.doors.find((d) => d.name === door);
      if (row === undefined) {
        console.error(
          `error: the program imports door '${door}' of '${dep.name}', which the dependency's link record does not carry — the shipped module does not offer the surface the program was checked against; rebuild against the dependency's current artifact`,
        );
        process.exit(1);
      }
    }
    const pruned = pruneLinkedModule(dep.wasm, doors);
    const depOut = join(depsDir, `${dep.name}.wasm`);
    try {
      writeFileSync(depOut, pruned.wasm);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to write '${displayPath(depOut)}': ${msg}`);
      process.exit(1);
    }
    manifestRows.push({
      name: dep.name,
      wasm: displayPath(depOut) === depOut ? basename(depOut) : `${stem}.deps/${dep.name}.wasm`,
      key,
      doors,
      staticDataBase: dep.staticDataBase,
      heapStart: dep.heapStart,
      prunedFunctions: pruned.prunedFuncs,
      droppedSegments: pruned.droppedSegments,
    });
    console.log(
      `linked ${dep.name}: ${doors.length} door${doors.length === 1 ? "" : "s"} reached, ${pruned.prunedFuncs} function${pruned.prunedFuncs === 1 ? "" : "s"} pruned to unreachable, ${pruned.droppedSegments} data segment${pruned.droppedSegments === 1 ? "" : "s"} dropped`,
    );
  }
  const linkManifest = {
    rho: 1,
    app: { heapStart: appHeapStart },
    dependencies: manifestRows,
  };
  const manifestPath = join(outDir, `${stem}.link.json`);
  try {
    writeFileSync(manifestPath, JSON.stringify(linkManifest, null, 2) + "\n", "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to write '${displayPath(manifestPath)}': ${msg}`);
    process.exit(1);
  }
  console.log(`wrote ${displayPath(manifestPath)} (the link manifest — 'rho run' chains the load from it)`);
}

export function compileManifestEntry(
  manifest: Manifest,
  build: EmitOptions,
  json?: "json",
  opt?: "none" | "size" | "speed",
  featureOverride?: string[],
): ProjectCompileResult {
  const entryDisplay = displayPath(withManifestErrors(() => entryPath(manifest)));
  const source = readSource(entryDisplay);
  const manifestScopes = compilerScopes(manifest);
  // The `[features]` selection: the manifest's default-on names plus the
  // command's `--features` additions. `undefined` when the project declares
  // no features and none were spelled — the compile option stays unset, the
  // cfg vocabulary stays the tiers alone, exactly the no-manifest law.
  const unitFeatures = enabledUnitFeatures(manifest, featureOverride);
  // The compile resolver: the plain disk resolver wrapped with the
  // undeclared-std cure — an import of a route the table does not declare
  // names the rho.toml entry and the install step, the same voice the
  // single-file commands print. The throw surfaces as the one-line error
  // the other manifest mistakes print.
  const resolve = diskResolverFor(manifestScopes);
  // The binary dependencies (the link doors' consumers): the synthesized
  // surface modules the checker type-checks the program's calls against —
  // plus the `[link] separate` builds' staged modules (their wasm landed
  // beside the app's output at the build arm's own staging step; a staged
  // module stands in for the dependency's sources here).
  const linkDeps = resolveBinaryDeps(manifest).map((dep) => ({ name: dep.name, wasm: dep.wasm }));
  for (const name of manifest.linkSeparate) {
    const staged = join(manifest.dir, "target", manifest.name, "separate", `${name}.wasm`);
    if (!existsSync(staged)) continue;
    linkDeps.push({ name, wasm: new Uint8Array(readFileSync(staged)) });
  }
  // The display path varies with the working directory (diagnostics print it
  // relative to the caller); the module's own identity path stays the
  // manifest-relative entry, so the emitted bytes — the trap record's source
  // name included — are identical from any directory.
  let project: ProjectCompileResult;
  try {
    project = compileProject(source, {
      path: entryDisplay,
      modulePath: manifest.entry,
      // The `"paths"` map spelling's base: the package root, so a shipped
      // map's sources are package-relative (`src/main.rho`), never the
      // caller's machine shape.
      ...(build.sourcemapSources === "paths" ? { sourcemapSourcesRoot: manifest.dir.split(sep).join("/") } : {}),
      resolve,
      // The `[host]` table rides the compile options beside the `[build]`
      // ones: the host-surface setting (`wasi = "none" | "streams" | "fs" |
      // "full"`) gates the WASI needs at their sites, naming the setting.
      build:
        manifest.host.wasi !== undefined
          ? { ...build, host: manifest.host }
          : build,
      ...(opt !== undefined ? { opt } : {}),
      // The `[dependencies]` graph, walked and validated: a bad dependency
      // (missing directory, bad nested manifest) is a manifest error here.
      scopes: manifestScopes,
      // The std/dependency unit names, for the forgotten-import diagnostic.
      dependencyUnits: dependencyUnitsFor(manifestScopes),
      // The binary dependencies' surface modules (an empty list shapes
      // nothing): the calls through them lower to the `$name` door imports.
      ...(linkDeps.length > 0 ? { linkDeps } : {}),
      ...(unitFeatures !== undefined ? { unitFeatures } : {}),
    });
  } catch (err) {
    if (err instanceof RhoEmbedError) {
      console.error(`error: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
  const result = project.result;
  if (result.diagnostics.length > 0) {
    printProjectDiagnostics(result.diagnostics, project.modules, entryDisplay);
  }
  if (!result.ok || !result.wasm) {
    if (json === "json") {
      console.log(projectDiagnosticsJson(result.diagnostics, project.modules, entryDisplay));
    }
    process.exit(1);
  }
  return project;
}

/** How many stdin bytes each `fd_read` refill asks the kernel for. */
const STDIN_CHUNK = 64 * 1024;

/**
 * A pull-based reader over this process's standard input: each call blocks
 * until the kernel has at least one byte or reports end-of-input, so the
 * module's `fd_read` (and with it `readLine()`) draws input lazily — a
 * producer that keeps the pipe open is never waited out in full, and from a
 * terminal the visitor presses Ctrl-D when done (see --help). Chunks are
 * views over one reused buffer: the consuming shim copies bytes into the
 * module's memory and asks for more only once the previous chunk is fully
 * consumed, so the reuse never clobbers unread data. Reading one chunk past
 * end-of-input returns null; a stdin that cannot be read at all behaves
 * as empty.
 */
export function stdinSource(): () => Uint8Array | null {
  const scratch = new Uint8Array(STDIN_CHUNK);
  let exhausted = false;
  return () => {
    if (exhausted) return null;
    try {
      // A null position reads (and advances) from the descriptor's current
      // offset — sequential for redirects, natural for pipes and ttys.
      const n = readSync(0, scratch, 0, STDIN_CHUNK, null);
      if (n === 0) {
        exhausted = true;
        return null;
      }
      return scratch.subarray(0, n);
    } catch {
      exhausted = true;
      return null;
    }
  };
}

/** What calling a compiled module's `main()` in-process did. `instance`
 * rides every variant that reached instantiation — the leak report walks the
 * module's memory and live counter after `main` is done with them (an
 * `imports` or `engine` failure never instantiated, so those carry none). */
/**
 * The time-to-first-result sink the bench's start-up columns read: the wall
 * time the engine spent instantiating the module and the wall time the
 * first `main()` call spent (first result). Both optional — a caller that
 * passes no sink pays no timing stamps.
 */
export interface RunTimings {
  instantiateMs?: number;
  firstCallMs?: number;
}

export type MainRun =
  | {
      ok: true;
      ret: unknown;
      printed: boolean;
      instance: WebAssembly.Instance;
      /**
       * Set when the program ended ITSELF through std/process.exit: the
       * status the module handed the host, truncated to the low byte. The
       * run's own `ret` is meaningless then (main never returned), the
       * exit-time leak check does not apply (the program abandoned its
       * frames on purpose), and this status is the process's exit status.
       */
      exitStatus?: number;
    }
  | {
      ok: false;
      kind: "refused";
      /** The refusal's own message (it names the surface and the alternative). */
      reason: string;
      instance: WebAssembly.Instance;
    }
  | { ok: false; kind: "no-main"; reason: string; instance: WebAssembly.Instance }
  | {
      ok: false;
      kind: "oom";
      reason: string;
      /** The refused byte count and the allocation site the rho.oom hook passed (a pre-hook module's throw carries neither). */
      bytes?: number;
      site?: number;
      instance: WebAssembly.Instance;
    }
  | { ok: false; kind: "imports"; reason: string }
  | {
      ok: false;
      kind: "workers";
      reason: string;
      instance?: WebAssembly.Instance;
      /**
       * The failing workers' verdicts, one entry per failed worker in pool
       * order: its id, its engine's raw text, and — when the worker read
       * one AT TRAP TIME — the trap record the lowering filled before the
       * wasm trap unwound. The caller renders a record-carrying failure
       * the way main's traps render, located against the compile's sources,
       * and never pairs it with the raw text: the fallback answers only a
       * verdict that read nothing (a trap no checked path filled — the
       * engine's own stack overflow, say), so a report never mixes the
       * fallback text with a worker record. The pool's run compiles the
       * entries' trap-record reset out, so within the run the record's only
       * writers are the fills themselves and a record-carrying verdict is
       * the shape, not the exception.
       */
      failures?: WorkerFailure[];
    }
  | {
      ok: false;
      kind: "trap";
      reason: string;
      /** The record the module left, when the trap was a checked failure. */
      trap?: TrapRecord;
      /** The instance, for post-mortem reads past the record (the shadow call stack, the leak report). */
      instance?: WebAssembly.Instance;
    }
  | {
      ok: false;
      kind: "result-err";
      reason: string;
      /** The kind-7 record, for the caller's site resolution. */
      trap: TrapRecord;
      instance?: WebAssembly.Instance;
    }
  | {
      ok: false;
      kind: "engine";
      /**
       * The engine's own validation refused the module at instantiate — a
       * wasm-valid, rho_abi-valid module whose functions pass the compiler
       * but not an engine limit no rho budget names (the frame-budget class
       * refuses at compile time now — E0219 the width law, E0400 the frame
       * budget — so this face covers the shapes outside those named
       * budgets). The reason is the CLI's voice over the engine's own
       * complaint, so the caller renders a named `error:` line and exits 1
       * instead of the raw Node stack an uncaught CompileError printed.
       * Nothing instantiated, so no instance rides.
       */
      reason: string;
    };

/**
 * The trap record a module fills just before a checked runtime failure traps
 * (kind, index, length, the source offset of the failing access, and — for a
 * failed assertion — the message's address and byte length; see the layout at
 * TRAP_RECORD_ADDR in @play-rho/compiler). Read from the module's exported
 * memory after the wasm trap unwound; the memory survives the trap. An
 * assertion message's bytes point into the module's static string pool, which
 * is immortal, so `msg` decodes right here and stays valid.
 */
export interface TrapRecord {
  kind: number;
  index: number;
  length: number;
  offset: number;
  /** The record's message-pointer word: the pool message's address on the kinds that carry one, and the LIBRARY kinds' (14-17) trap site — those spend all three operand words, so their site moves here. */
  msgPtr?: number;
  /** The pool message a checked failure carries, decoded after the trap (an assertion's own message on kind 5, unwrap's fixed "unwrap on None" on kind 8). */
  msg?: string;
}

/**
 * One failed worker's verdict in the pool's answer: its pool id, the raw
 * text its engine answered (the trap's message, an uncaught error's text,
 * or the exit-status line a hard kill leaves), and — when the worker read
 * one at trap time — the trap record its instance filled just before the
 * wasm trap unwound. A verdict carries EITHER the record (the caller
 * renders the record's own text, located like main's traps) OR the raw
 * text (the fallback, for a trap no checked path filled) — never both as
 * the answer, so a report never mixes the fallback with a worker record.
 */
interface WorkerFailure {
  id: number;
  message: string;
  trap?: TrapRecord;
}

/** Read the module's trap record, or undefined when there is no memory export. */
function readTrapRecord(instance: WebAssembly.Instance): TrapRecord | undefined {
  const memory = instance.exports["memory"];
  if (!(memory instanceof WebAssembly.Memory)) return undefined;
  // The record must fit: a memory too small to hold it (a hand-built module
  // can export zero pages, where the DataView reads would throw) reports no
  // record, the same answer a missing memory export gives.
  if (memory.buffer.byteLength < TRAP_RECORD_ADDR + 24) return undefined;
  const view = new DataView(memory.buffer);
  const kind = view.getUint32(TRAP_RECORD_ADDR, true);
  const msgPtr = view.getUint32(TRAP_RECORD_ADDR + 16, true);
  const msgLen = view.getUint32(TRAP_RECORD_ADDR + 20, true);
  let msg: string | undefined;
  if (
    (kind === TRAP_KIND_ASSERT || kind === TRAP_KIND_OPTION_NONE || kind === TRAP_KIND_EXTERN_BOUND) &&
    msgLen > 0 &&
    msgPtr + msgLen <= memory.buffer.byteLength
  ) {
    const bytes = new Uint8Array(memory.buffer, msgPtr, msgLen);
    try {
      msg = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    } catch {
      msg = undefined;
    }
  }
  return {
    kind,
    index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
    offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
    msgPtr: msgPtr,
    ...(msg !== undefined ? { msg } : {}),
  };
}

/**
 * The record's own text, shared by the one-line `rho run` failure and the
 * per-test failure report: the failure the kind names, with its operands —
 * the offending index and length, the allocation size, the divisor, the
 * stack budget and charged bytes, or the assertion message.
 */
function trapWhat(trap: TrapRecord): string {
  switch (trap.kind) {
    case TRAP_KIND_INDEX_OOB:
      return `index ${trap.index} out of bounds (length ${trap.length})`;
    case TRAP_KIND_OOM:
      return `out of memory (${trap.index} bytes)`;
    case TRAP_KIND_DIV_FAULT:
      // The divisor's low 32 bits as the program computed them: 0 for a
      // zero divisor, -1 for the MIN/-1 overflow pair.
      return `integer division fault (divisor ${trap.index})`;
    case TRAP_KIND_INT_OVERFLOW:
      // A debug build's check on a source-level + - * fired before the
      // wrapped value could carry on: the operands' low 32 bits ride
      // index/length, and the site offset resolves to file:line:col below.
      return "integer overflow";
        case TRAP_KIND_STACK:
      return `stack budget exceeded (used ${trap.length} of ${trap.index} bytes)`;
    case TRAP_KIND_ASSERT:
      return `assertion failed: ${trap.msg ?? "<unreadable message>"}`;
    case TRAP_KIND_OPTION_NONE:
      // The fixed pool message names the operation; there is no payload to
      // interpolate (the trap abandons an arbitrary Option).
      return `unwrap on None`;
    case TRAP_KIND_NEG_LEN:
      // A negative constructor count (`Array.new(count, fill)` /
      // `Bytes.new(count, fill)`): a length is data, not a hint, so the
      // record carries the count as computed instead of clamping.
      return `negative length (count ${trap.index})`;
    case TRAP_KIND_RESULT_ERR:
      // A Result main's Err: the module printed the diagnostic line itself,
      // so a host that reaches the generic path still names the family.
      return "main returned Err";
    case TRAP_KIND_EXTERN_BOUND:
      // An optional extern's unbound-call guard: the record's message words
      // carry the declaration's own pool literal ("unbound optional extern
      // 'ns.name'") — the run names the extern, never a bare kind.
      return trap.msg ?? "unbound optional extern";
    case TRAP_KIND_INVARIANT:
      // The library trap entry's invariant kind: the use's pair in the
      // first two operand words, the third unused (0).
      return `library invariant failed (${trap.index}, ${trap.length})`;
    case TRAP_KIND_UNSUPPORTED_SHAPE:
      // The entry's shape kind: the first offending axis and both lengths
      // whole — the record names both shapes.
      return `unsupported shape (axis ${trap.index}: ${trap.length} vs ${trap.offset})`;
    case TRAP_KIND_BUFFER_CHANGED:
      // The entry's buffer-changed kind: the lengths the operation
      // validated and the ones it found after the callback.
      return `buffer changed under a callback (expected ${trap.index}, found ${trap.length})`;
    case TRAP_KIND_DENSE_INDEX_OOB:
      // The entry's dense-index kind: the offending index, that axis's
      // length, and the axis and the rank packed in one word (the axis in
      // its low half, the rank in its high half) — the rendered report
      // names the rank, the axis, the index and the length.
      return `dense index ${trap.index} out of range (length ${trap.length}, axis ${trap.offset & 0xffff}, rank ${trap.offset >>> 16})`;
    default:
      return `runtime failure (kind ${trap.kind})`;
  }
}

/**
 * The message a checked runtime failure reports: the record's own text, plus
 * the file:line:col the compiler stamped into the record, resolved against the
 * project's composite source the same way compile diagnostics are. A record
 * with no resolvable offset — an allocation that rode a shared runtime
 * helper (raw buffer growth, string building) reads that way, the same 0-law
 * the alloc-log's site column keeps — reports no position at all.
 */
export function trapMessage(
  trap: TrapRecord,
  project: ProjectCompileResult | undefined,
  label: string,
  what: string = trapWhat(trap),
): string {
  // The LIBRARY kinds (14-17) spend all three operand words, so their trap
  // site rides the record's message-pointer word — the same 0-based source
  // offset the offset word carries for every other kind, resolved to
  // file:line:col the same way.
  const site =
    trap.kind >= TRAP_KIND_LIBRARY_BASE && trap.msgPtr !== undefined ? trap.msgPtr : trap.offset;
  if (
    project === undefined ||
    site <= 0 ||
    site >= project.composite.length ||
    project.composite[site] === undefined
  ) {
    return what;
  }
  const { module, local } = locateDiagnostic(
    { severity: "error", message: "", start: site, end: site },
    project.modules,
  );
  const fileLabel = module.base === 0 ? label : displayPath(module.path);
  const loc = offsetToLineCol(module.source, local.start);
  return `${what} at ${fileLabel}:${loc.line}:${loc.col}`;
}

/**
 * The rho source location a trap's offset resolves to — the same resolution
 * `trapMessage` spells into its `at file:line:col` tail, structured for the
 * reporters. Undefined when the offset answers nothing (a trapped run whose
 * address the compile result cannot resolve keeps its message bare).
 */
function trapLocation(
  trap: TrapRecord,
  project: ProjectCompileResult | undefined,
  label: string,
): TestFailureLocation | undefined {
  if (
    project === undefined ||
    trap.offset <= 0 ||
    trap.offset >= project.composite.length ||
    project.composite[trap.offset] === undefined
  ) {
    return undefined;
  }
  const { module, local } = locateDiagnostic(
    { severity: "error", message: "", start: trap.offset, end: trap.offset },
    project.modules,
  );
  const at = offsetToLineCol(module.source, local.start);
  return { file: module.base === 0 ? label : displayPath(module.path), line: at.line, column: at.col };
}

/**
 * The ` (pages X/Y)` suffix an out-of-memory report carries: X, the pages the
 * run's memory reached when the failure surfaced; Y, the module's declared
 * maximum — or wasm32's 65,536-page ceiling when the build declared none,
 * which is the law the manifest docs state: an unset `max-pages` runs until
 * the program exhausts the whole 4 GiB wasm32 space.
 */
export function oomPagesSuffix(
  instance: WebAssembly.Instance | undefined,
  limits: { initial: number; maximum?: number } | undefined,
): string {
  const memory = instance?.exports["memory"];
  const current =
    memory instanceof WebAssembly.Memory ? memory.buffer.byteLength / 65536 : (limits?.initial ?? 1);
  const max = limits?.maximum ?? 65536;
  return ` (pages ${current}/${max})`;
}

/** The runtime type tags the host names without the compile result's tables. */
const BUILTIN_TAG_NAMES: ReadonlyMap<number, string> = new Map([
  [0, "string"],
  [1, "Array"],
  [2, "Array"],
  [3, "Bytes"],
  [4, "Map"],
  [5, "Map"],
  [6, "Map"],
  [7, "Map"],
  [8, "Set"],
  [9, "Set"],
  [10, "Array[byte]"],
]);

/**
 * The type name a type tag resolves to: the compiled program's own structs,
 * enums and closure layouts first (the `rho run` compile result carries the
 * IR), then the runtime's builtin collection tags, then the bare tag number.
 * A prebuilt module has no compile result, so its struct tags show as
 * `type tag N` — the type names ride the compile, not the module.
 */
function typeNameFor(
  tag: number,
  project: ProjectCompileResult | undefined,
): string {
  if (project !== undefined) {
    const ir = project.result.ir;
    if (ir !== undefined) {
      const s = ir.structs.find((d) => d.typeId === tag);
      if (s !== undefined) return s.name;
      const e = ir.enums.find((d) => d.typeId === tag);
      if (e !== undefined) return e.name;
      if ((ir.closures ?? []).some((c) => c.typeId === tag)) return "closure";
    }
  }
  return BUILTIN_TAG_NAMES.get(tag) ?? `type tag ${tag}`;
}

/**
 * Whether the type a leaked tag resolves to carries a drop hook (`impl Drop`
 * — the struct's def names the hook the disposal walk would have called).
 * The leak report marks those rows `[Drop]`: a leaked object of such a type
 * is a hook that never ran, and the one shape that strands them is a
 * reference cycle (a count that never reaches zero). Enums and closures
 * never carry hooks; builtin collections answer false.
 */
function leakedTypeHasDrop(
  tag: number,
  project: ProjectCompileResult | undefined,
): boolean {
  const ir = project?.result.ir;
  if (ir === undefined) return false;
  return ir.structs.some((d) => d.typeId === tag && d.dropFunc !== undefined);
}

/**
 * The module's live-object count, read straight off the export every
 * compiled module carries — the counter the exit check reads.
 */
export function liveObjectCount(instance: WebAssembly.Instance): number {
  const liveExport = instance.exports["__rho_live_objects"];
  return typeof liveExport === "function" ? (liveExport as () => number)() : 0;
}

/**
 * A memory-statistics getter off the instance, or undefined when the module
 * carries none (a module from before the statistics' exports existed): the
 * reader stays total either way and `--mem-report` says so.
 */
function statsGetter(
  instance: WebAssembly.Instance,
  name: string,
): (() => bigint) | (() => number) | undefined {
  const ex = instance.exports[name];
  return typeof ex === "function" ? (ex as () => bigint) : undefined;
}

/**
 * The memory report `--mem-report` prints after the run: the allocator's
 * counters — allocations, deallocations, live objects, live bytes, the
 * high-water mark, the memory's page count — read through the module's own
 * specification exports, the same numbers std/memory's readers answer the
 * program (one counter, one story; the exit check's live count and
 * `allocations - deallocations` agree by construction). Under the totals,
 * one line per size class holding live objects (`24 B: 3`), so a leak's
 * shape shows without the allocation log. The counters answer as BigInt
 * across the boundary; the report prints them as plain decimals.
 */
export function renderMemReport(instance: WebAssembly.Instance): string | undefined {
  const allocs = statsGetter(instance, "__rho_stats_allocs");
  const pages = statsGetter(instance, "__rho_stats_pages");
  if (allocs === undefined || pages === undefined) {
    return undefined;
  }
  const frees = statsGetter(instance, "__rho_stats_frees");
  const liveBytes = statsGetter(instance, "__rho_stats_live_bytes");
  const highWater = statsGetter(instance, "__rho_stats_high_water");
  const live = liveObjectCount(instance);
  const pageLines: string[] = [];
  const hist = statsGetter(instance, "__rho_stats_hist");
  if (hist !== undefined) {
    for (let cls = 0; cls < 32; cls++) {
      const n = Number((hist as (i: number) => number)(cls));
      if (n > 0) {
        const size = classSizeOf(cls);
        pageLines.push(`  class ${size >= 1024 ? `${size / 1024} KiB` : `${size} B`}: ${n}`);
      }
    }
  }
  const lines = [
    `mem report: ${Number(allocs())} allocations, ${frees !== undefined ? Number(frees()) : "?"} deallocations, ${live} live object${live === 1 ? "" : "s"}, ${liveBytes !== undefined ? Number(liveBytes()) : "?"} live bytes (high-water ${highWater !== undefined ? Number(highWater()) : "?"}), ${Number(pages())} page${Number(pages()) === 1 ? "" : "s"}`,
    ...pageLines,
  ];
  return lines.join("\n");
}

/** The byte size of one free-list class (the ladder `__rho_class_size` serves). */
function classSizeOf(cls: number): number {
  if (cls < 6) return 16 + cls * 8;
  if (cls < 11) return 64 + (cls - 6) * 16;
  if (cls < 14) return 160 + (cls - 11) * 32;
  return 1 << (cls - 6);
}

/**
 * The leak report the exit check and `--leak-report` print after `main`
 * returns: one line per leaked type — `2 × Node (allocated at main.rho:6,
 * main.rho:7)` — bucketed from the alloc-log side table the module kept
 * (built with `debug = true` or `[build] alloc-log = true`; the run and
 * test commands turn the log on for their own builds so the failing
 * report names sites). A row whose type carries a drop hook is marked
 * `[Drop]` — those objects are hooks that never ran. A program that ends
 * clean answers undefined; a module without the log gets the count and the
 * build flags that add it. Under either shape the last line is the fix
 * note: `weak` is the documented way to break the cycle that strands the
 * objects, and `[build] allow-leaks = true` the way to allow a leak on
 * purpose. Sites resolve against the composite source exactly like a trap
 * record's; allocations inside shared runtime helpers record no site and
 * report as `(allocated in runtime helpers)`.
 */
export function renderLeakReport(
  instance: WebAssembly.Instance,
  project: ProjectCompileResult | undefined,
  label: string,
): string | undefined {
  const live = liveObjectCount(instance);
  if (live === 0) return undefined;
  const memory = instance.exports["memory"];
  if (!(memory instanceof WebAssembly.Memory) || memory.buffer.byteLength < ALLOC_LOG_STATE_ADDR + 16) {
    return [
      `leak report: ${live} live object${live === 1 ? "" : "s"} at exit — the module carries no allocation log; build with 'debug = true' or '[build] alloc-log = true' to name them`,
      LEAK_FIX_NOTE,
    ].join("\n");
  }
  const view = new DataView(memory.buffer);
  const base = view.getUint32(ALLOC_LOG_STATE_ADDR, true);
  const cap = view.getUint32(ALLOC_LOG_STATE_ADDR + 4, true);
  if (base === 0 || cap === 0) {
    return [
      `leak report: ${live} live object${live === 1 ? "" : "s"} at exit — the module carries no allocation log; build with 'debug = true' or '[build] alloc-log = true' to name them`,
      LEAK_FIX_NOTE,
    ].join("\n");
  }
  // Bucket the live entries by (type tag, site offset). Tombstones (ptr -1)
  // and empty slots (0) are table debris, not leaks.
  const buckets = new Map<string, { tag: number; site: number; count: number }>();
  for (let slot = 0; slot < cap; slot++) {
    const entry = base + slot * ALLOC_LOG_ENTRY_SIZE;
    if (entry + ALLOC_LOG_ENTRY_SIZE > memory.buffer.byteLength) break;
    const ptr = view.getUint32(entry, true);
    if (ptr === 0 || ptr === 0xffffffff) continue;
    const tag = view.getUint32(entry + 4, true);
    const site = view.getUint32(entry + 8, true);
    const key = `${tag}@${site}`;
    const bucket = buckets.get(key);
    if (bucket !== undefined) {
      bucket.count++;
    } else {
      buckets.set(key, { tag, site, count: 1 });
    }
  }
  // Collapse to one line per type: the counts per site, the sites sorted by
  // frequency then offset.
  const byTag = new Map<number, { sites: { site: number; count: number }[]; total: number }>();
  for (const { tag, site, count } of buckets.values()) {
    const entry = byTag.get(tag) ?? { sites: [], total: 0 };
    entry.sites.push({ site, count });
    entry.total += count;
    byTag.set(tag, entry);
  }
  const lines = [...byTag.entries()].sort((a, b) =>
    b[1].total !== a[1].total ? b[1].total - a[1].total : typeNameFor(a[0], project).localeCompare(typeNameFor(b[0], project)),
  );
  const out = [`leak report: ${live} live object${live === 1 ? "" : "s"} at exit`];
  for (const [tag, entry] of lines) {
    const sites = entry.sites.sort((a, b) => (b.count !== a.count ? b.count - a.count : a.site - b.site));
    const parts = sites.map(({ site }) => {
      if (site === 0) return "runtime helpers";
      if (project === undefined) return `source offset ${site}`;
      if (site >= project.composite.length || project.composite[site] === undefined) return `source offset ${site}`;
      const { module, local } = locateDiagnostic(
        { severity: "error", message: "", start: site, end: site },
        project.modules,
      );
      const fileLabel = module.base === 0 ? label : displayPath(module.path);
      const loc = offsetToLineCol(module.source, local.start);
      return `${fileLabel}:${loc.line}`;
    });
    // A `[Drop]` row names a type with a drop hook — the hook never ran for
    // these objects (a count that never reached zero: the cycle shape).
    const dropMark = leakedTypeHasDrop(tag, project) ? " [Drop]" : "";
    out.push(
      `  ${entry.total} × ${typeNameFor(tag, project)}${dropMark} (allocated at ${parts.join(", ")})`,
    );
  }
  out.push(LEAK_FIX_NOTE);
  return out.join("\n");
}

/**
 * The fix note the leak report closes with: `weak` is the documented way to
 * break a reference cycle (the shape that strands objects past main's
 * return), and the manifest key the builds that leak on purpose opt out
 * with.
 */
const LEAK_FIX_NOTE =
  "leak fix: break the cycle with a weak reference — store 'Weak.new(x)', read it back with '.upgrade()' — or drop every owner before main returns; '[build] allow-leaks = true' turns this check off";

/**
 * The leak report's FIRST site — the largest bucket's most frequent
 * allocation site — resolved to `file:line:col` against the compile, the
 * position a failing test's verdict line names so the editor's problem
 * matcher can drop a diagnostic right on the allocating line. Undefined
 * when the module carries no log (nothing to resolve) or the first bucket's
 * site sits inside a shared runtime helper (no source position exists).
 */
function leakFirstSite(
  instance: WebAssembly.Instance,
  project: ProjectCompileResult | undefined,
  label: string,
): string | undefined {
  const live = liveObjectCount(instance);
  if (live === 0) return undefined;
  const memory = instance.exports["memory"];
  if (!(memory instanceof WebAssembly.Memory) || memory.buffer.byteLength < ALLOC_LOG_STATE_ADDR + 16) {
    return undefined;
  }
  const view = new DataView(memory.buffer);
  const base = view.getUint32(ALLOC_LOG_STATE_ADDR, true);
  const cap = view.getUint32(ALLOC_LOG_STATE_ADDR + 4, true);
  if (base === 0 || cap === 0) return undefined;
  // The same (tag, site) buckets the report renders, then the report's own
  // row order (bigger total first, ties in name order) and site order
  // (frequency, then offset) pick the head.
  const buckets = new Map<string, { tag: number; site: number; count: number }>();
  for (let slot = 0; slot < cap; slot++) {
    const entry = base + slot * ALLOC_LOG_ENTRY_SIZE;
    if (entry + ALLOC_LOG_ENTRY_SIZE > memory.buffer.byteLength) break;
    const ptr = view.getUint32(entry, true);
    if (ptr === 0 || ptr === 0xffffffff) continue;
    const tag = view.getUint32(entry + 4, true);
    const site = view.getUint32(entry + 8, true);
    const key = `${tag}@${site}`;
    const bucket = buckets.get(key);
    if (bucket !== undefined) {
      bucket.count++;
    } else {
      buckets.set(key, { tag, site, count: 1 });
    }
  }
  const byTag = new Map<number, { sites: { site: number; count: number }[]; total: number }>();
  for (const { tag, site, count } of buckets.values()) {
    const entry = byTag.get(tag) ?? { sites: [], total: 0 };
    entry.sites.push({ site, count });
    entry.total += count;
    byTag.set(tag, entry);
  }
  const rows = [...byTag.entries()].sort((a, b) =>
    b[1].total !== a[1].total ? b[1].total - a[1].total : typeNameFor(a[0], project).localeCompare(typeNameFor(b[0], project)),
  );
  const head = rows[0];
  if (head === undefined) return undefined;
  const site = head[1].sites.sort((a, b) => (b.count !== a.count ? b.count - a.count : a.site - b.site))[0]!.site;
  if (site === 0 || project === undefined) return undefined;
  if (site >= project.composite.length || project.composite[site] === undefined) return undefined;
  const { module, local } = locateDiagnostic(
    { severity: "error", message: "", start: site, end: site },
    project.modules,
  );
  const fileLabel = module.base === 0 ? label : displayPath(module.path);
  const loc = offsetToLineCol(module.source, local.start);
  return `${fileLabel}:${loc.line}:${loc.col}`;
}

/**
 * The debug build's shadow-call-stack line, composed the way `trapMessage`
 * locates the trap itself: one `at <fn> (<file>:<line>:<col>)` per frame,
 * innermost first, joined by ` ← `, capped with `... N more`. Undefined when
 * the run left no frames — a release module pushes none and a finished run
 * pops them all. A prebuilt module (no project) resolves no source position,
 * the same answer its trap records give.
 */
export function traceLine(
  instance: WebAssembly.Instance | undefined,
  project: ProjectCompileResult | undefined,
  label: string,
): string | undefined {
  if (instance === undefined) return undefined;
  return formatTraceLine(readTraceStack(instance), (frame) => {
    if (project === undefined || frame.offset <= 0 || frame.offset >= project.composite.length) {
      return undefined;
    }
    const { module, local } = locateDiagnostic(
      { severity: "error", message: "", start: frame.offset, end: frame.offset },
      project.modules,
    );
    const fileLabel = module.base === 0 ? label : displayPath(module.path);
    const loc = offsetToLineCol(module.source, local.start);
    return `${fileLabel}:${loc.line}:${loc.col}`;
  });
}

/**
 * Call an instantiated module's `main()` and report what that did. A run that
 * cannot happen — there is no `main` to call — or cannot finish — the
 * allocator hit the memory limit, a checked runtime failure (an
 * out-of-bounds access) filled the trap record and trapped, or a host
 * function the module called raised (an `--extern` shim's own throw, an
 * answer whose shape the wasm boundary refuses) or refused — comes back as
 * `ok: false`, and the callers render the failure their command's way.
 * `printed` is read
 * through a getter AFTER `main()` returns (it records whether the module
 * wrote anything to fd 1 along the way, in which case its return value stays
 * quiet). `afterMain`, when given, runs over the instance after a finished
 * (ok) main call — the run report's counter read, which wants the exported
 * memory while the instance is alive — and its throw propagates.
 */
function callModuleMain(
  instance: WebAssembly.Instance,
  printed: () => boolean,
  afterMain?: (instance: WebAssembly.Instance) => void,
  timings?: RunTimings,
): MainRun {
  const main = instance.exports["main"];
  if (typeof main !== "function") {
    return { ok: false, kind: "no-main", reason: "does not define a 'main' function", instance };
  }
  let ret: unknown;
  const callStart = timings !== undefined ? performance.now() : 0;
  try {
    ret = (main as () => unknown)();
  } catch (err) {
    // The program ended itself through std/process.exit: a completed run
    // whose status is the relayed code. No trap record was written (the
    // host's throw is not a wasm trap), so this is not the trap path — the
    // caller exits with the code and skips the exit-time leak check (the
    // program abandoned its frames on purpose; whether its locals' defers
    // and drops run is the panic-mode law).
    if (err instanceof RhoExit) {
      return { ok: true, ret: undefined, printed: printed(), instance, exitStatus: err.code & 255 };
    }
    // A host-side refusal at the call: the process group's interrupt
    // registration, and (the fall-through arm below) any host function the
    // module called raising or answering off-shape. The message names the
    // surface and the alternative, no trap record was written, and the
    // instance stays.
    if (err instanceof RhoRefused) {
      return { ok: false, kind: "refused", reason: err.message, instance };
    }
    if (err instanceof RhoOOM) {
      // The program allocated beyond the memory limit; a clean runtime
      // error instead of a bare trap. The module's hook call passed the
      // refused byte count and the allocation site — the same two facts the
      // trap-mode record carries — and the reason names the size so every
      // reporter reads one shape.
      return {
        ok: false,
        kind: "oom",
        reason: err.bytes !== undefined ? `out of memory (${err.bytes} bytes)` : "out of memory",
        ...(err.bytes !== undefined ? { bytes: err.bytes } : {}),
        ...(err.site !== undefined ? { site: err.site } : {}),
        instance,
      };
    }
    if (err instanceof WebAssembly.RuntimeError) {
      // The record is write-on-trap and main's entry cleared it, so a
      // nonzero kind always describes the trap that just ended this call.
      const trap = readTrapRecord(instance);
      if (trap !== undefined && trap.kind !== TRAP_KIND_NONE) {
        // A Result main's Err: the module printed the diagnostic line itself
        // before trapping, so the host stays quiet (`rho run` relays stderr
        // live); the reason only names what failed, for test reports.
        if (trap.kind === TRAP_KIND_RESULT_ERR) {
          return { ok: false, kind: "result-err", reason: resultErrWhat(instance, trap), trap, instance };
        }
        return { ok: false, kind: "trap", reason: trapWhat(trap), trap, instance };
      }
    }
    // Any other error the call raised comes from a HOST function the module
    // called — a `--extern` shim that threw, or an answer whose shape the
    // wasm boundary refuses (an i64 door answered with a Number). It is a
    // failure of the run the caller renders, never a crash of the CLI: the
    // reason carries the error's own text, the shape every other failure
    // kind reports under, and the process exits 1 instead of printing a
    // raw engine stack.
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, kind: "refused", reason: `a host function failed: ${message}`, instance };
  }
  if (timings !== undefined) timings.firstCallMs = performance.now() - callStart;
  if (afterMain !== undefined) afterMain(instance);
  return { ok: true, ret, printed: printed(), instance };
}

/**
 * The failure a kind-7 record describes, for the hosts that quote it (the
 * test reports): the Err payload when the record carries the string's
 * address. The source site is resolved by the caller against the project's
 * composite source, the same way trapMessage resolves one.
 */
function resultErrWhat(instance: WebAssembly.Instance, trap: TrapRecord): string {
  let payload: string | undefined;
  const memory = instance.exports["memory"];
  if (
    trap.index > 0 &&
    memory instanceof WebAssembly.Memory &&
    trap.index + 24 <= memory.buffer.byteLength
  ) {
    const view = new DataView(memory.buffer);
    // A rho string keeps its bytes INLINE: len at +12, data at +24 (the
    // header carries the side-index slot at +20).
    const len = view.getUint32(trap.index + 12, true);
    if (trap.index + 24 + len <= memory.buffer.byteLength) {
      try {
        payload = new TextDecoder("utf-8", { fatal: false }).decode(
          new Uint8Array(memory.buffer, trap.index + 24, len),
        );
      } catch {
        payload = undefined;
      }
    }
  }
  return payload !== undefined ? `main returned Err('${payload}')` : "main returned Err";
}

/**
 * The module's declared FUNCTION imports, read off one compile: every
 * built-in host group's probe (`rhoClockGroupFor` and its peers) re-compiles
 * the bytes internally just to answer "does the module name my namespace",
 * so the caller that gates each probe on one shared walk keeps a plain
 * module's run at zero pre-instantiate compiles and a declaring module's
 * at one per actually-declared namespace, instead of one per probe. The
 * compiled module rides along so the instantiate that follows binds the
 * SAME object (the engine's own compile — the only one the run pays) and
 * `undefined` when the bytes do not parse, with the empty list: every
 * probe's own unreadable-module answer is `undefined`/false, and the
 * instantiate reports the engine's error exactly as before. The walk is
 * exported because the run arm (commands/run.ts) gates its own env and
 * process group probes on it and hands the result to `runMainBytes`, so
 * one run pays exactly one compile for a plain module.
 */
export interface DeclaredImports {
  module: WebAssembly.Module | undefined;
  namespaces: Set<string>;
}

export function declaredFunctionImports(wasm: Uint8Array<ArrayBufferLike>): DeclaredImports {
  try {
    // The ArrayBuffer-backed re-wrap the compiler host's loaders keep (a
    // view, no copy): `WebAssembly.Module` wants a `BufferSource`, and a
    // producer this API documents never hands a SharedArrayBuffer-backed
    // view — the engine throws its own TypeError before any import is
    // read then, the same unreadable-module answer the empty set spells.
    const bytes: Uint8Array<ArrayBuffer> = ArrayBuffer.isView(wasm)
      ? new Uint8Array(wasm.buffer as ArrayBuffer, wasm.byteOffset, wasm.byteLength)
      : new Uint8Array(wasm);
    const module = new WebAssembly.Module(bytes);
    const namespaces = new Set<string>();
    for (const imp of WebAssembly.Module.imports(module)) {
      if (imp.kind === "function") namespaces.add(imp.module);
    }
    return { module, namespaces };
  } catch {
    return { module: undefined, namespaces: new Set<string>() };
  }
}

/**
 * The `rho_env` function fields the module declares, in import order —
 * std/env's group or a program's own externs declared in the namespace.
 * Empty when the module names no `rho_env` import (or its bytes do not
 * parse, letting the engine report the unreadable module).
 */
export function declaredEnvFields(wasm: Uint8Array<ArrayBufferLike>): string[] {
  try {
    return WebAssembly.Module.imports(new WebAssembly.Module(wasm as Uint8Array<ArrayBuffer>))
      .filter((imp) => imp.kind === "function" && imp.module === RHO_ENV_NAMESPACE)
      .map((imp) => imp.name);
  } catch {
    return [];
  }
}

/** The `rho_process` fields a module declares — the process bridge's export list. */
export function declaredProcessFields(wasm: Uint8Array<ArrayBufferLike>): string[] {
  try {
    return WebAssembly.Module.imports(new WebAssembly.Module(wasm as Uint8Array<ArrayBuffer>))
      .filter((imp) => imp.kind === "function" && imp.module === RHO_PROCESS_NAMESPACE)
      .map((imp) => imp.name);
  } catch {
    return [];
  }
}

/**
 * This process's environment as the snapshot's pair list: the entries whose
 * value is a string (the type admits undefined for values Node never
 * actually carries in `process.env`'s own reading).
 */
export function processEnvVars(): [string, string][] {
  return Object.entries(process.env).filter((pair): pair is [string, string] => pair[1] !== undefined);
}

/**
 * Instantiate a compiled module with the compiler's text host and call its
 * `main()` in-process — the engine `rho test` runs on: whatever the module
 * writes is decoded UTF-8 handed to `write` (fd 1 counts as program stdout),
 * which is what showing a failed test's own output under its result line
 * wants. Its `readLine()` input comes from `read`. `oomHook` binds the
 * `rho.oom` import for a module built with `oom: "hook"`. `serial`
 * carries the recorded serial transcripts `rho test --serial-transcripts`
 * loaded — the replay devices the rho_serial group answers opens with
 * (an absent set is the empty recorded farm: every open refuses with the
 * no-such-device condition). `webcodecs` carries the recorded encoder
 * transcripts `rho test --webcodecs-transcripts` loaded — the replay
 * devices the rho_webcodecs group answers creates with (frames and pools
 * need no recordings; an absent set is the empty recorded farm: every
 * create refuses with the no-such-encoder condition). `webgl` carries the
 * recorded WebGL transcripts `rho test --webgl-transcripts` loaded — the
 * replay contexts the rho_webgl group answers creates with (an absent set
 * is the empty recorded farm: every create refuses with the
 * no-such-context condition). `webgpu` carries the recorded WebGPU
 * transcripts `rho test --webgpu-transcripts` loaded — the replay devices
 * the rho_webgpu group answers creates with (an absent set is the empty
 * recorded farm: every create refuses with the no-such-adapter condition).
 * `midi` carries the recorded MIDI transcripts `rho test
 * --midi-transcripts` loaded — the replay devices the rho_midi group
 * answers opens with (an absent set is the empty recorded farm: every
 * open refuses with the no-such-device condition).
 */
/** The lossy UTF-8 decode the text-mode host paths keep (one U+FFFD per
 * maximal malformed subpart — the same law the compiler's own text shim). */
const textDecoder = new TextDecoder("utf-8", { fatal: false });

function textDecode(bytes: Uint8Array): string {
  return textDecoder.decode(bytes);
}

export async function runMainText(
  wasm: Uint8Array<ArrayBuffer>,
  write: (text: string, fd: number) => void,
  read: WasiRead,
  oomHook: boolean,
  serial?: SerialTranscript[],
  webcodecs?: EncoderTranscript[],
  webgl?: WebglTranscript[],
  webgpu?: WebgpuTranscript[],
  midi?: MidiTranscript[],
  root?: string,
  env?: RhoEnvSnapshot,
  timings?: RunTimings,
): Promise<MainRun> {
  let printed = false;
  let instance: WebAssembly.Instance;
  // The file-system tier a test file may import: with a root, the byte
  // shim's wasi_snapshot_preview1 replaces the text shim's wholesale (the
  // same fd_write/fd_read/proc_exit trio — the bytes decode here — plus
  // the path functions over the root). No root, no fs functions: a test
  // file that opens a path cannot instantiate, the named-refusal law.
  const fsHost =
    root === undefined
      ? undefined
      : wasiByteImports(
          (bytes, fd) => {
            if (fd !== 2) printed = true;
            write(textDecode(bytes), fd);
          },
          read,
          { ...(oomHook ? { oomHook: true } : {}), ...(root === undefined ? {} : { root }) },
        );
  // The built-in host groups bind under a test run exactly as they do
  // under `rho run`: the rho_clock pair std/clock wraps is the host's own
  // performance and epoch clocks, the rho_canvas group is the software
  // canvas std/canvas wraps, the rho_webaudio group is the offline audio
  // engine std/webaudio wraps, the rho_serial group is the replay
  // engine std/serial wraps over `serial`'s recorded devices, the
  // rho_webcodecs group is the frames-and-encoders engine web/webcodecs
  // wraps over `webcodecs`'s recorded encoders, the rho_webgl group is the
  // replay engine web/webgl wraps over `webgl`'s recorded contexts,
  // the rho_webgpu group is the replay engine web/webgpu wraps over
  // `webgpu`'s recorded devices, and the rho_env group is the suite's own
  // program environment (`env`'s snapshot — the suite's path as its argv[0],
  // this process's environment) — each bound under every spelling the wasm
  // declares (a std extern arrives qualified — `clock.monotonicMs`,
  // `canvas.canvasCreateHost`, `webaudio.audioContextCreateHost`,
  // `serial.serialOpenHost`, `webcodecs.webcodecsFrameCreateHost`,
  // `webgl.webglCreateHost`, `webgpu.webgpuCreateHost`, `env.envArgCount` —
  // and the plain spelling is a program's own declaration), so a clock-,
  // canvas-, audio-, serial-, webcodecs-, webgl-, webgpu- or env-reading
  // suite runs with no flag. Anything past the covered names still refuses
  // with the missing-import line.
  // One shared walk decides which built-in groups the module actually
  // declares: a probe whose namespace the module never names returns
  // `undefined` by its own law, so gating the call on the walk's answer
  // changes nothing observable — it only keeps a suite that imports none
  // of the rich namespaces from paying a compile per probe (each probe
  // compiles the bytes internally just to answer the question). The
  // unreadable-module shape falls out naturally: the walk answers an empty
  // set, every probe skips, and the instantiate below reports the engine's
  // error exactly as it did.
  const declared = declaredFunctionImports(wasm);
  const declares = (namespace: string): boolean => declared.namespaces.has(namespace);
  const clock = declares(RHO_CLOCK_NAMESPACE) ? rhoClockGroupFor(wasm) : undefined;
  const canvas = declares(RHO_CANVAS_NAMESPACE) ? rhoCanvasGroupFor(wasm) : undefined;
  // The step hook binds as a no-op here too: a suite compiled with
  // `debug = "full"` runs like any other, the debugger absent.
  const stepImports = declares(RHO_DEBUG_NAMESPACE) ? { rho_debug: { step: () => {} } } : undefined;
  const audio = declares(RHO_WEBAUDIO_NAMESPACE) ? rhoWebAudioGroupFor(wasm) : undefined;
  const serialGroup = declares(RHO_SERIAL_NAMESPACE) ? rhoSerialGroupFor(wasm, replayDeviceMaker(serial ?? [])) : undefined;
  const webcodecsGroup = declares(RHO_WEBCODECS_NAMESPACE) ? rhoWebcodecsGroupFor(wasm, replayEncoderMaker(webcodecs ?? [])) : undefined;
  const webglGroup = declares(RHO_WEBGL_NAMESPACE) ? rhoWebglGroupFor(wasm, replayContextMaker(webgl ?? [])) : undefined;
  const webgpuGroup = declares(RHO_WEBGPU_NAMESPACE) ? rhoWebgpuGroupFor(wasm, replayDeviceMakerForWebgpu(webgpu ?? [])) : undefined;
  const midiGroup = declares(RHO_MIDI_NAMESPACE) ? rhoMidiGroupFor(wasm, replayDeviceMakerForMidi(midi ?? [])) : undefined;
  const envGroup = env !== undefined && declares(RHO_ENV_NAMESPACE) ? rhoEnvGroupFor(wasm, env) : undefined;
  // The built-in process surface (std/process's group) binds under the
  // same law: exit ends the run (the caller reads the relayed status off
  // the RhoExit throw), the cancellation poll answers "never cancelled" —
  // a run's own signals end the process — and the interrupt registration
  // refuses by name.
  const procGroup = declares(RHO_PROCESS_NAMESPACE) ? rhoProcessGroupFor(wasm) : undefined;
  const host = {
    ...(oomHook ? { oomHook: true as const } : {}),
    ...(clock !== undefined ||
    canvas !== undefined ||
    audio !== undefined ||
    serialGroup !== undefined ||
    webcodecsGroup !== undefined ||
    webglGroup !== undefined ||
    webgpuGroup !== undefined ||
    midiGroup !== undefined ||
    envGroup !== undefined ||
    procGroup !== undefined ||
    stepImports !== undefined
      ? {
          imports: {
            ...(clock ?? {}),
            ...(canvas?.imports ?? {}),
            ...(audio?.imports ?? {}),
            ...(serialGroup?.imports ?? {}),
            ...(webcodecsGroup?.imports ?? {}),
            ...(webglGroup?.imports ?? {}),
            ...(webgpuGroup?.imports ?? {}),
            ...(midiGroup?.imports ?? {}),
            ...(envGroup ?? {}),
            ...(procGroup ?? {}),
            ...(stepImports ?? {}),
          },
        }
      : {}),
  };
  const effectiveHost =
    fsHost === undefined
      ? host
      : ({
          ...host,
          imports: {
            ...((host.imports ?? {}) as Record<string, unknown>),
            ...(fsHost.imports.wasi_snapshot_preview1 !== undefined
              ? { wasi_snapshot_preview1: fsHost.imports.wasi_snapshot_preview1 }
              : {}),
            ...(fsHost.imports.rho !== undefined
              ? { rho: { ...(((host.imports ?? {}) as Record<string, Record<string, unknown>>).rho ?? {}), ...fsHost.imports.rho } }
              : {}),
          },
        } as typeof host);
  try {
    const instantiateStart = timings !== undefined ? performance.now() : 0;
    instance = await instantiateRho(
      wasm,
      (text, fd) => {
        if (fd !== 2) printed = true;
        write(text, fd);
      },
      read,
      effectiveHost,
    );
    if (timings !== undefined) timings.instantiateMs = performance.now() - instantiateStart;
    // The canvas, audio, serial, webcodecs, webgl and webgpu groups'
    // attach hands their functions the instance's memory views (the clock
    // needs no instance; the canvas reads and writes module memory during
    // each pixel call, the audio engine writes each capture's f32 frames
    // there, the serial ports read and write it during each exchange call,
    // the webcodecs encoders during each frame upload, the webgl contexts
    // during each upload and read, the webgpu devices during each write,
    // copy, dispatch and read).
    canvas?.attach(instance);
    audio?.attach(instance);
    serialGroup?.attach(instance);
    webcodecsGroup?.attach(instance);
    webglGroup?.attach(instance);
    webgpuGroup?.attach(instance);
    midiGroup?.attach(instance);
    // The fs host's own attach: its byte shim reads the instance's memory
    // through views it binds here — without it every fd_write answers
    // EBADF and the run's own prints trap.
    fsHost?.attach(instance);
  } catch (err) {
    const needs = missingExternImports(err, wasm);
    if (needs !== undefined) return { ok: false, kind: "imports", reason: needs };
    const engine = engineValidationRefusal(err);
    if (engine !== undefined) return engine;
    throw err;
  }
  return callModuleMain(instance, () => printed, undefined, timings);
}

/**
 * Instantiate a compiled module with the CLI's byte host and call its
 * `main()` in-process — the engine `rho run` runs on: whatever the module
 * writes reaches `write` as the raw fd_write bytes, undecoded, so a program
 * can emit bytes that are not text; its `readLine()` input comes from
 * `read`, pulled lazily. `oomHook` binds the `rho.oom` import for a module
 * built with `oom: "hook"`, so an allocation failure surfaces as `RhoOOM`.
 * `externs` carries the extern shim functions, one group per wasm import
 * namespace, merged beside the host's own namespaces — the built-in
 * `rho_clock` clock and the built-in `rho_env` program environment under
 * every plain run (merged by the caller), the
 * built-in `rho_canvas` canvas, `rho_webaudio` audio graph, `rho_serial`
 * replay ports, `rho_webcodecs` frames-and-encoders, `rho_webgl` replay
 * contexts, `rho_webgpu` WebGPU devices and `rho_midi` MIDI devices bound
 * HERE for exactly the modules that declare them (their surfaces and
 * engines are per-run state the binding attaches to the instance;
 * `serial` carries the recorded transcripts `--serial-transcripts` loaded,
 * the empty recorded farm without it; `webcodecs` carries the recorded
 * encoder transcripts `--webcodecs-transcripts` loaded — frames and pools
 * need no recordings; `webgl`, `webgpu` and `midi` carry the recorded
 * transcripts `--webgl-transcripts`, `--webgpu-transcripts` and
 * `--midi-transcripts` loaded — the empty recorded farm without any),
 * plus one group per
 * `--extern` spec (see `externShims`); a caller-provided namespace
 * replaces the built-in group wholesale, the same law the clock keeps.
 * `externed` says whether the user named any
 * `--extern` module, so the shortfall message can blame the right absence.
 */
export async function runMainBytes(
  wasm: Uint8Array<ArrayBuffer>,
  write: (bytes: Uint8Array, fd: number) => void,
  read: WasiRead,
  oomHook: boolean,
  externs?: WebAssembly.Imports,
  externed = false,
  afterMain?: (instance: WebAssembly.Instance) => void,
  serial?: SerialTranscript[],
  webcodecs?: EncoderTranscript[],
  webgl?: WebglTranscript[],
  webgpu?: WebgpuTranscript[],
  midi?: MidiTranscript[],
  workers = 0,
  root?: string,
  /** The chain's own printed flag: a linked app's prints flow through the CORE instance's fd_write (rho_print is the core's helper), so the quiet-status law reads this too. */
  chainPrinted?: () => boolean,
  /** The caller's own walk over the same bytes (the run arm's env and process gates share it): when handed, this call walks nothing and binds the caller's module. */
  precompiled?: DeclaredImports,
): Promise<MainRun> {
  // One shared walk decides which built-in groups the module actually
  // declares (the runMainText comment spells the law): a plain module —
  // WASI imports alone — pays zero pre-instantiate compiles, a declaring
  // module one per declared namespace, instead of one per probe. The walk's
  // compiled module is the one the instantiate below binds, so the run's
  // only engine compile is the instantiate's own.
  const declared = precompiled ?? declaredFunctionImports(wasm);
  const declares = (namespace: string): boolean => declared.namespaces.has(namespace);
  // The built-in canvas, audio, serial, webcodecs, webgl and webgpu
  // groups bind for exactly the modules that declare them; a caller's own
  // rho_canvas, rho_webaudio, rho_serial, rho_webcodecs, rho_webgl or
  // rho_webgpu table (--extern, or an import object an embedder path
  // assembled) replaces it wholesale, the namespace-level replace law the
  // clock keeps.
  const canvasBinding = declares(RHO_CANVAS_NAMESPACE) ? rhoCanvasGroupFor(wasm) : undefined;
  const userProvidesCanvas = externs?.[RHO_CANVAS_NAMESPACE] !== undefined;
  const canvasAttach =
    canvasBinding !== undefined && !userProvidesCanvas ? canvasBinding.attach : undefined;
  // The instrumented build's step hook binds as a no-op for a plain run —
  // `rho run` executes an instrumented module at full speed unless a
  // debugger drives it — under the same replace law (a caller's own
  // rho_debug table wins).
  const userProvidesStep = externs?.[RHO_DEBUG_NAMESPACE] !== undefined;
  const stepGroup = !userProvidesStep && declares(RHO_DEBUG_NAMESPACE)
    ? { [RHO_DEBUG_NAMESPACE]: { step: () => {} } }
    : undefined;
  const audioBinding = declares(RHO_WEBAUDIO_NAMESPACE) ? rhoWebAudioGroupFor(wasm) : undefined;
  const userProvidesAudio = externs?.[RHO_WEBAUDIO_NAMESPACE] !== undefined;
  const audioAttach =
    audioBinding !== undefined && !userProvidesAudio ? audioBinding.attach : undefined;
  const serialBinding = declares(RHO_SERIAL_NAMESPACE) ? rhoSerialGroupFor(wasm, replayDeviceMaker(serial ?? [])) : undefined;
  const userProvidesSerial = externs?.[RHO_SERIAL_NAMESPACE] !== undefined;
  const serialAttach =
    serialBinding !== undefined && !userProvidesSerial ? serialBinding.attach : undefined;
  const webcodecsBinding = declares(RHO_WEBCODECS_NAMESPACE) ? rhoWebcodecsGroupFor(wasm, replayEncoderMaker(webcodecs ?? [])) : undefined;
  const userProvidesWebcodecs = externs?.[RHO_WEBCODECS_NAMESPACE] !== undefined;
  const webcodecsAttach =
    webcodecsBinding !== undefined && !userProvidesWebcodecs ? webcodecsBinding.attach : undefined;
  const webglBinding = declares(RHO_WEBGL_NAMESPACE) ? rhoWebglGroupFor(wasm, replayContextMaker(webgl ?? [])) : undefined;
  const userProvidesWebgl = externs?.[RHO_WEBGL_NAMESPACE] !== undefined;
  const webglAttach =
    webglBinding !== undefined && !userProvidesWebgl ? webglBinding.attach : undefined;
  const webgpuBinding = declares(RHO_WEBGPU_NAMESPACE) ? rhoWebgpuGroupFor(wasm, replayDeviceMakerForWebgpu(webgpu ?? [])) : undefined;
  const userProvidesWebgpu = externs?.[RHO_WEBGPU_NAMESPACE] !== undefined;
  const webgpuAttach =
    webgpuBinding !== undefined && !userProvidesWebgpu ? webgpuBinding.attach : undefined;
  const midiBinding = declares(RHO_MIDI_NAMESPACE) ? rhoMidiGroupFor(wasm, replayDeviceMakerForMidi(midi ?? [])) : undefined;
  const userProvidesMidi = externs?.[RHO_MIDI_NAMESPACE] !== undefined;
  const midiAttach = midiBinding !== undefined && !userProvidesMidi ? midiBinding.attach : undefined;
  const builtInHost =
    canvasAttach === undefined &&
    audioAttach === undefined &&
    serialAttach === undefined &&
    webcodecsAttach === undefined &&
    webglAttach === undefined &&
    webgpuAttach === undefined &&
    midiAttach === undefined
      ? undefined
      : {
          imports: {
            ...(canvasAttach !== undefined ? canvasBinding!.imports : {}),
            ...(audioAttach !== undefined ? audioBinding!.imports : {}),
            ...(serialAttach !== undefined ? serialBinding!.imports : {}),
            ...(webcodecsAttach !== undefined ? webcodecsBinding!.imports : {}),
            ...(webglAttach !== undefined ? webglBinding!.imports : {}),
            ...(webgpuAttach !== undefined ? webgpuBinding!.imports : {}),
            ...(midiAttach !== undefined ? midiBinding!.imports : {}),
          },
        };
  const effectiveExterns =
    builtInHost === undefined ? externs : { ...builtInHost.imports, ...externs };
  // The extern groups bind BEFORE instantiating, so a missing extern is
  // reported by the CLI's own message instead of the engine's loader text:
  // one line naming exactly the `namespace.name` pairs the module wanted and
  // the run did not have.
  const externGroups =
    effectiveExterns === undefined ? undefined : externGroupsFor(wasm, effectiveExterns, declared.module);
  if (externGroups !== undefined && externGroups.missing.length > 0) {
    return {
      ok: false,
      kind: "imports",
      reason: externShortfallMessage(externGroups.missing, externed),
    };
  }
  let printed = false;
  const host = wasiByteImports(
    (bytes, fd) => {
      if (fd !== 2) printed = true;
      write(bytes, fd);
    },
    read,
    oomHook ? { oomHook: true, ...(root === undefined ? {} : { root }) } : root === undefined ? undefined : { root },
  );
  let instance: WebAssembly.Instance;
  // The threads tier's shared memory: the module imports it (`rho.memory`,
  // shared limits — the emitting side of this contract is
  // `[build].features = ["threads"]`), so THIS host creates the one
  // `WebAssembly.Memory({ initial, maximum, shared: true })` every
  // instance shares. The `rho` namespace merge keeps the oom hook when a
  // module asks for both; a plain module imports nothing here and never
  // notices.
  const sharedLimits = readSharedMemoryImport(wasm);
  const sharedMemory =
    sharedLimits !== undefined
      ? new WebAssembly.Memory({ initial: sharedLimits.initial, maximum: sharedLimits.maximum, shared: true })
      : undefined;
  const hostImports: WebAssembly.Imports =
    sharedMemory === undefined
      ? host.imports
      : { ...host.imports, rho: { ...host.imports.rho, memory: sharedMemory } };
  let compiled: WebAssembly.Module;
  try {
    // The shared walk's compiled module is the instantiate's own source
    // when the bytes parsed (the run's only engine compile); an unreadable
    // module instantiates from the bytes and reports the engine's error
    // exactly as before. The two `WebAssembly.instantiate` overloads shape
    // the answer differently — bytes answer the `{ module, instance }`
    // pair, a compiled module answers the instance — so each arm takes
    // its own shape.
    if (declared.module !== undefined) {
      compiled = declared.module;
      instance = await WebAssembly.instantiate(compiled, {
        ...stepGroup,
        // The caller's raw externs bind first: a linked app's rho.core
        // carries the shared memory and the runtime globals — non-function
        // imports the groups' walk (functions only) never binds.
        ...effectiveExterns,
        // The per-function groups then merge PER NAMESPACE over them: the
        // groups carry the dotted-field spellings the raw namespace tables
        // cannot name (an extern declared in an imported file imports as
        // `file.name`, and the raw table's plain `name` would leave it
        // unbound), while the raw namespace's non-function bindings — the
        // chain's memory and runtime globals — survive the merge.
        ...Object.fromEntries(
          Object.entries(externGroups?.groups ?? {}).map(([ns, group]) => [
            ns,
            { ...(effectiveExterns ?? {})[ns], ...group },
          ]),
        ),
        ...hostImports,
      });
    } else {
      const bound = await WebAssembly.instantiate(wasm, {
        ...stepGroup,
        // The caller's raw externs bind first: a linked app's rho.core
        // carries the shared memory and the runtime globals — non-function
        // imports the groups' walk (functions only) never binds.
        ...effectiveExterns,
        // The per-function groups then merge PER NAMESPACE over them: the
        // groups carry the dotted-field spellings the raw namespace tables
        // cannot name (an extern declared in an imported file imports as
        // `file.name`, and the raw table's plain `name` would leave it
        // unbound), while the raw namespace's non-function bindings — the
        // chain's memory and runtime globals — survive the merge.
        ...Object.fromEntries(
          Object.entries(externGroups?.groups ?? {}).map(([ns, group]) => [
            ns,
            { ...(effectiveExterns ?? {})[ns], ...group },
          ]),
        ),
        ...hostImports,
      });
      instance = bound.instance;
      compiled = bound.module;
    }
  } catch (err) {
    const needs = missingExternImports(err, wasm);
    if (needs !== undefined) return { ok: false, kind: "imports", reason: needs };
    const engine = engineValidationRefusal(err);
    if (engine !== undefined) return engine;
    throw err;
  }
  host.attach(instance);
  // The canvas, audio, serial, webcodecs and webgl groups' functions read
  // and write module memory during each pixel/capture/exchange/upload call,
  // so they need the instance's memory views — handed over here, after
  // instantiate succeeded and before any module code runs.
  canvasAttach?.(instance);
  audioAttach?.(instance);
  serialAttach?.(instance);
  webcodecsAttach?.(instance);
  webglAttach?.(instance);
  webgpuAttach?.(instance);
  midiAttach?.(instance);
  // The threads tier's worker pool (the host glue — never rho source):
  // N worker threads, each instantiating the SAME module against the SAME
  // shared memory and running the designated `workerMain(workerId: i32)`
  // entry with its id, while the main thread's own main() runs the
  // program's coordinating half. Spawned BEFORE main so a protocol that
  // starts polling immediately meets a pool already instantiating. A
  // successful main JOINS the pool (every worker's verdict lands before
  // the process exits); a failed or thrown main TERMINATED it — a main
  // that never reached its end leaves parked workers nobody will notify,
  // and waiting for them would hang the run past its own failure.
  if (workers > 0) {
    if (sharedMemory === undefined) {
      return {
        ok: false,
        kind: "workers",
        reason:
          "was built without the threads feature — 'rho run --workers N' needs a module whose [build].features list includes \"threads\" (a shared memory to run the pool against)",
      };
    }
    const exportNames = WebAssembly.Module.exports(compiled).map((e) => e.name);
    if (!exportNames.includes(WORKER_ENTRY)) {
      return {
        ok: false,
        kind: "workers",
        reason: `exports no '${WORKER_ENTRY}(workerId: i32)' entry for the pool to run — add a #[cfg(threads)] pub fn ${WORKER_ENTRY}(workerId: i32) -> i32 to the program's root file`,
        instance,
      };
    }
  }
  if (workers === 0) {
    return callModuleMain(instance, () => printed || (chainPrinted?.() === true), afterMain);
  }
  const pool: Worker[] = [];
  const workerUrl = new URL("./run-worker.js", import.meta.url);
  for (let id = 0; id < workers; id++) {
    pool.push(
      new Worker(workerUrl, {
        workerData: { wasm: Buffer.from(wasm), memory: sharedMemory, entry: WORKER_ENTRY, id },
      }),
    );
  }
  let mainRun: MainRun;
  try {
    mainRun = callModuleMain(instance, () => printed, afterMain);
  } catch (err) {
    for (const w of pool) void w.terminate();
    throw err;
  }
  if (!mainRun.ok) {
    for (const w of pool) void w.terminate();
    return mainRun;
  }
  const verdicts = await Promise.all(
    pool.map(
      (w) =>
        new Promise<{ ok: boolean; message?: string; trap?: { kind: number; index: number; length: number; offset: number } }>(
          (resolve) => {
            w.on("message", (m) => resolve(m));
            w.on("error", (e) => resolve({ ok: false, message: String(e) }));
            w.on("exit", (code) =>
              resolve(code === 0 ? { ok: true } : { ok: false, message: `worker exited with status ${code}` }),
            );
          },
        ),
    ),
  );
  const failed = verdicts.filter((v) => !v.ok);
  if (failed.length > 0) {
    // Each failing worker's own record, read at trap time (the verdict's
    // `trap` field): the caller renders it the way main's traps render,
    // located against the compile's sources. A verdict without a record
    // keeps the engine's raw text — the honest answer for a trap no
    // checked path filled. The pool's run compiles the entries' trap-record
    // reset out (the `trapRecordReset: false` shape above), so within the
    // run the record's only writers are the fills themselves and a trapped
    // worker's read completes — the scheduler cannot starve the read into
    // a torn answer the way a sibling instance's entry-start clear could
    // when the reset rode every entry.
    const failures: WorkerFailure[] = failed.map((v) => ({
      id: verdicts.indexOf(v),
      message: v.message ?? "worker failed",
      ...(v.trap !== undefined && v.trap.kind !== 0 ? { trap: v.trap as TrapRecord } : {}),
    }));
    return {
      ok: false,
      kind: "workers",
      reason: failed.map((v) => v.message ?? "worker failed").join("; "),
      instance,
      failures,
    };
  }
  return mainRun;
}

/**
 * The message for an instantiation failure that is a missing import — the
 * shape an `extern`-declaring module produces under a host that supplies no
 * functions for it (`rho test`'s text engine; `rho run` pre-checks its own
 * instantiation in `externShortfall` and only reaches this as a fall-back) —
 * or undefined when `err` is something else. The names come from the
 * module's own import section, minus the namespaces the CLI's host supplies
 * (`wasi_snapshot_preview1`; `rho` when the hook is bound; `rho_debug` when
 * an instrumented module's step hook is), so the message names exactly what
 * an embedder's import object must carry.
 */
function missingExternImports(err: unknown, wasm: Uint8Array<ArrayBuffer>): string | undefined {
  const text = err instanceof Error ? err.message : String(err);
  if (!/Import #\d+/.test(text)) return undefined;
  let mod: WebAssembly.Module;
  try {
    mod = new WebAssembly.Module(wasm);
  } catch {
    return undefined;
  }
  const provided = new Set(["wasi_snapshot_preview1", "rho", RHO_DEBUG_NAMESPACE]);
  const needs = WebAssembly.Module.imports(mod)
    .filter((imp) => imp.kind === "function" && !provided.has(imp.module))
    .map((imp) => `${imp.module}.${imp.name}`);
  if (needs.length === 0) return undefined;
  return `needs host imports (${needs.join(", ")}) — 'rho run' provides none; instantiate the module with an import object that supplies them`;
}

/**
 * The structured failure for an instantiation the engine's own validation
 * refused — the `WebAssembly.CompileError` class. The frame-budget class —
 * the size cliff a source spelling dies of at instantiate — refuses at
 * compile time under named rho diagnostics (E0219 the fixed array's width law, E0400
 * the function frame budget), and this failure stays the CLI's named voice
 * over any engine limit the compiler imposes no budget for: a module past
 * such a limit compiles green and dies at instantiate. The refusal keeps
 * the named-voice law over that death: the reason carries the engine's own
 * complaint (which function, which failure, at which offset) and the caller
 * renders it under the module's label at exit 1 — never the raw Node stack
 * an uncaught CompileError printed. Anything else is not this class and
 * stays an unexpected throw.
 */
function engineValidationRefusal(err: unknown): { ok: false; kind: "engine"; reason: string } | undefined {
  if (!(err instanceof WebAssembly.CompileError)) return undefined;
  const message = err instanceof Error ? err.message : String(err);
  return {
    ok: false,
    kind: "engine",
    reason: `fails the WebAssembly engine's own validation: ${message}`,
  };
}

/** The namespaces `rho run` itself provides; `--extern` cannot name them. */
const HOST_PROVIDED_NAMESPACES = new Set(["wasi_snapshot_preview1", "rho", RHO_DEBUG_NAMESPACE]);

/**
 * The designated worker entry `rho run --workers N` runs on every pool
 * member: the exported `pub fn workerMain(workerId: i32) -> i32` in the
 * program's root file (the threads tier's naming law — one convention the
 * glue and the std/atomic docs both spell, so a program needs no flag to
 * name its own entry).
 */
const WORKER_ENTRY = "workerMain";

/** One parsed `--extern` value: a wasm import namespace and a module path. */
export interface ExternSpec {
  /** The wasm import namespace the shim's functions are provided under. */
  namespace: string;
  /** The ES-module path exactly as given (resolved against the cwd). */
  path: string;
}

/**
 * Parse one `--extern` value: `[<namespace>=]<path-to-module.mjs>`. The
 * namespace before the first `=`; without one it is `env`, the conventional
 * namespace rho's extern declarations use. An empty namespace, an empty
 * path, a reserved host namespace (`wasi_snapshot_preview1` — the WASI
 * shims; `rho` — the oom hook; `rho_debug` — the instrumented build's step
 * hook; the built-in `rho_clock` clock, `rho_canvas` canvas and `rho_env`
 * program environment are NOT reserved: naming any replaces the default
 * group), or the same namespace
 * named twice across the command's specs is a clean exit-1 error: the
 * mapping law stays one shim module per namespace.
 */
export function parseExternSpecs(values: string[]): ExternSpec[] {
  const specs: ExternSpec[] = [];
  const seen = new Map<string, string>();
  for (const value of values) {
    const eq = value.indexOf("=");
    const namespace = eq < 0 ? "env" : value.slice(0, eq);
    const path = eq < 0 ? value : value.slice(eq + 1);
    if (namespace.length === 0 || path.length === 0) {
      console.error(`error: --extern: expected [<namespace>=]<module.mjs>, found '${value}'`);
      process.exit(USAGE_EXIT);
    }
    if (HOST_PROVIDED_NAMESPACES.has(namespace)) {
      console.error(
        `error: --extern: '${namespace}' is provided by rho run itself (${namespace === "rho" ? "the oom-hook namespace" : "the WASI shims"}); externs cannot override it`,
      );
      process.exit(USAGE_EXIT);
    }
    const previous = seen.get(namespace);
    if (previous !== undefined) {
      console.error(`error: --extern: namespace '${namespace}' is provided twice ('${previous}' and '${path}')`);
      process.exit(USAGE_EXIT);
    }
    seen.set(namespace, path);
    specs.push({ namespace, path });
  }
  return specs;
}

/**
 * Load the `--extern` shim modules and shape them as raw per-namespace
 * function tables. Each spec's ES module is imported by its path resolved
 * against the working directory; when its default export is an object (the
 * shape a `.mjs` hosting a whole table in one binding uses), that object is
 * the namespace's table, otherwise the module's named exports ARE the table.
 * Only callable entries enter the table. Binding to the module's declared
 * imports — including the `file.name` field spelling an extern declared in
 * an imported file carries — is `externGroupsFor`'s law below.
 */
export async function externShims(specs: ExternSpec[]): Promise<WebAssembly.Imports> {
  const groups: WebAssembly.Imports = {};
  for (const spec of specs) {
    const url = pathToFileURL(resolve(spec.path)).href;
    let mod: Record<string, unknown>;
    try {
      mod = await import(url);
    } catch (err) {
      // A module that is not there at all is the common case and gets the
      // pointed message — where the resolver looked, and the path law —
      // instead of the loader's raw text (which names this CLI's own path as
      // the importer and reads like a bug here). Any other failure (a syntax
      // error in the shim, a bad transitive import) keeps the loader's own
      // message: it says exactly what broke.
      if ((err as NodeJS.ErrnoException | null)?.code === "ERR_MODULE_NOT_FOUND") {
        console.error(
          `error: --extern: failed to load '${spec.path}': no module file there (looked for '${resolve(spec.path)}') — the path resolves against the working directory`,
        );
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`error: --extern: failed to load '${spec.path}': ${msg}`);
      }
      process.exit(USAGE_EXIT);
    }
    const table: Record<string, unknown> =
      mod.default !== null && typeof mod.default === "object"
        ? (mod.default as Record<string, unknown>)
        : mod;
    const group: Record<string, (...args: unknown[]) => unknown> = {};
    for (const [name, value] of Object.entries(table)) {
      if (typeof value === "function") group[name] = value as (...args: unknown[]) => unknown;
    }
    groups[spec.namespace] = group;
  }
  return groups;
}

/**
 * Bind the loaded `--extern` tables to the module's declared imports. THE
 * MAPPING LAW, pinned: an extern is provided by the shim export named after
 * it; an extern declared in an IMPORTED file reaches the shim under its own
 * name too — the `file.` qualification is rho-internal (it keeps two files'
 * same-named externs from colliding in the wasm import section) and is
 * stripped for the lookup, so `env.lib.scale` binds the shim's `scale`. An
 * export spelled with the exact wasm field (`export { scale as "lib.scale"
 * }`) wins over the plain name, giving a shim a way to tell two files'
 * externs apart.
 *
 * Returns the import object's extern groups, keyed by the wasm import
 * section's own `module`/`name` pairs, plus every `namespace.name` pair no
 * table provided — the caller reports those as one clean `error:` line, so
 * an incomplete shim is never an engine LinkError.
 */
function externGroupsFor(
  wasm: Uint8Array<ArrayBuffer>,
  externs: WebAssembly.Imports,
  precompiled?: WebAssembly.Module,
): { groups: WebAssembly.Imports; missing: string[] } {
  const bound: WebAssembly.Imports = {};
  const missing: string[] = [];
  let mod: WebAssembly.Module;
  try {
    mod = precompiled ?? new WebAssembly.Module(wasm);
  } catch {
    return { groups: bound, missing }; // let instantiate report an unreadable module
  }
  for (const imp of WebAssembly.Module.imports(mod)) {
    if (imp.kind !== "function" || HOST_PROVIDED_NAMESPACES.has(imp.module)) continue;
    const group = externs[imp.module] as Record<string, unknown> | undefined;
    if (group === undefined) {
      missing.push(`${imp.module}.${imp.name}`);
      continue;
    }
    const fn =
      typeof group[imp.name] === "function"
        ? group[imp.name]
        : imp.name.includes(".")
          ? group[imp.name.slice(imp.name.lastIndexOf(".") + 1)]
          : undefined;
    if (typeof fn !== "function") {
      missing.push(`${imp.module}.${imp.name}`);
      continue;
    }
    let ns = bound[imp.module] as Record<string, unknown> | undefined;
    if (ns === undefined) ns = bound[imp.module] = {};
    ns[imp.name] = fn;
  }
  return { groups: bound, missing };
}

/**
 * Why the module cannot instantiate yet, as one message: every
 * `namespace.name` function import the module declares that neither the
 * host's own namespaces (`wasi_snapshot_preview1`, `rho`, and the
 * `rho_debug` step hook an instrumented module binds), the built-in
 * `rho_clock` clock, the built-in `rho_canvas` canvas, the built-in
 * `rho_webaudio` audio graph, the built-in `rho_env` program environment,
 * nor a loaded `--extern` group provides.
 * Undefined when everything wanted is at hand.
 * Without `--extern`, the message names the built-in groups as the only
 * extern surface `rho run` carries on its own; everything past them wants
 * a shim or an import object.
 */
function externShortfallMessage(missing: string[], externed: boolean): string {
  if (!externed) {
    return `needs host imports (${missing.join(", ")}) — 'rho run' provides only its WASI shims, the built-in rho_clock clock, the built-in rho_canvas canvas, the built-in rho_webaudio audio graph, the built-in rho_serial replay ports, the built-in rho_webcodecs webcodecs frames and encoders, the built-in rho_webgl replay contexts, the built-in rho_webgpu WebGPU devices, the built-in rho_midi replay devices, the built-in rho_env program environment, the built-in rho_process surface (exit, the cancellation poll) and the instrumented build's no-op rho_debug step hook; supply these with --extern <namespace>=<module.mjs> or an import object that carries them`;
  }
  return `needs host imports (${missing.join(", ")}) — the --extern modules do not provide them; each namespace module must export a function per wanted name`;
}

/**
 * Load the recorded serial transcripts `--serial-transcripts <dir>` names:
 * every `.json` file directly in the directory, parsed through the
 * compiler's `parseSerialTranscript` (the format the rho_serial group's
 * header spells). Any unreadable file or parse failure is a clean exit-1
 * error naming the file and the reason; an empty directory loads nothing
 * (the group answers every open with the no-such-device condition), and a
 * path that is not a directory is the same clean error.
 */
export function loadMidiTranscripts(dir: string): MidiTranscript[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    console.error(`error: --midi-transcripts cannot read '${displayPath(dir)}': ${err instanceof Error ? err.message : String(err)}`);
    process.exit(USAGE_EXIT);
  }
  const transcripts: MidiTranscript[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const file = join(dir, entry.name);
    const parsed = parseMidiTranscript(readFileSync(file, "utf8"));
    if (!parsed.ok) {
      console.error(`error: ${displayPath(file)}: ${parsed.error}`);
      process.exit(USAGE_EXIT);
    }
    transcripts.push(parsed.transcript);
  }
  return transcripts;
}

export function loadSerialTranscripts(dir: string): SerialTranscript[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    console.error(`error: --serial-transcripts cannot read '${displayPath(dir)}': ${err instanceof Error ? err.message : String(err)}`);
    process.exit(USAGE_EXIT);
  }
  const transcripts: SerialTranscript[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const file = join(dir, entry.name);
    const parsed = parseSerialTranscript(readFileSync(file, "utf8"));
    if (!parsed.ok) {
      console.error(`error: ${displayPath(file)}: ${parsed.error}`);
      process.exit(USAGE_EXIT);
    }
    transcripts.push(parsed.transcript);
  }
  return transcripts;
}

/**
 * Load the recorded webcodecs encoder transcripts `--webcodecs-transcripts
 * <dir>` names: every `.json` file directly in the directory, parsed
 * through the compiler's `parseWebcodecsTranscript` (the format the
 * rho_webcodecs group's header spells). Any unreadable file or parse
 * failure is a clean exit-1 error naming the file and the reason; an empty
 * directory loads nothing (the group answers every create with the
 * no-such-encoder condition — frames and pools are unaffected), and a
 * path that is not a directory is the same clean error.
 */
export function loadWebcodecsTranscripts(dir: string): EncoderTranscript[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    console.error(`error: --webcodecs-transcripts cannot read '${displayPath(dir)}': ${err instanceof Error ? err.message : String(err)}`);
    process.exit(USAGE_EXIT);
  }
  const transcripts: EncoderTranscript[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const file = join(dir, entry.name);
    const parsed = parseWebcodecsTranscript(readFileSync(file, "utf8"));
    if (!parsed.ok) {
      console.error(`error: ${displayPath(file)}: ${parsed.error}`);
      process.exit(USAGE_EXIT);
    }
    transcripts.push(parsed.transcript);
  }
  return transcripts;
}

/**
 * Load the recorded WebGL transcripts `--webgl-transcripts <dir>` names:
 * every `.json` file directly in the directory, parsed through the
 * compiler's `parseWebglTranscript` (the format the rho_webgl group's
 * header spells). Any unreadable file or parse failure is a clean exit-1
 * error naming the file and the reason; an empty directory loads nothing
 * (the group answers every create with the no-such-context condition), and
 * a path that is not a directory is the same clean error.
 */
export function loadWebglTranscripts(dir: string): WebglTranscript[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    console.error(`error: --webgl-transcripts cannot read '${displayPath(dir)}': ${err instanceof Error ? err.message : String(err)}`);
    process.exit(USAGE_EXIT);
  }
  const transcripts: WebglTranscript[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const file = join(dir, entry.name);
    const parsed = parseWebglTranscript(readFileSync(file, "utf8"));
    if (!parsed.ok) {
      console.error(`error: ${displayPath(file)}: ${parsed.error}`);
      process.exit(USAGE_EXIT);
    }
    transcripts.push(parsed.transcript);
  }
  return transcripts;
}

/**
 * Load the recorded WebGPU transcripts `--webgpu-transcripts <dir>` names:
 * every `.json` file in the directory through the compiler's
 * `parseWebgpuTranscript` (the format the rho_webgpu group's header
 * spells). A broken fixture is a clean exit-1 error naming the file, and
 * an unreadable directory the same — both before anything compiles.
 */
export function loadWebgpuTranscripts(dir: string): WebgpuTranscript[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    console.error(`error: --webgpu-transcripts cannot read '${displayPath(dir)}': ${err instanceof Error ? err.message : String(err)}`);
    process.exit(USAGE_EXIT);
  }
  const transcripts: WebgpuTranscript[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const file = join(dir, entry.name);
    const parsed = parseWebgpuTranscript(readFileSync(file, "utf8"));
    if (!parsed.ok) {
      console.error(`error: ${displayPath(file)}: ${parsed.error}`);
      process.exit(USAGE_EXIT);
    }
    transcripts.push(parsed.transcript);
  }
  return transcripts;
}

/**
 * Write every byte of `bytes` to the open descriptor `fd`: a partial write —
 * possible on a pipe once its buffer fills — is continued until done, and a
 * write that makes no progress is an error rather than a spin.
 */
export function writeAll(fd: number, bytes: Uint8Array): void {
  let offset = 0;
  while (offset < bytes.length) {
    const written = writeSync(fd, bytes, offset, bytes.length - offset);
    if (written <= 0) {
      throw new Error(`write to file descriptor ${fd} made no progress`);
    }
    offset += written;
  }
}

/** What handing a compiled module to an external wasmtime did. */
interface WasmtimeRun {
  /** The process status, or 1 when wasmtime could not run the module at all. */
  status: number;
  /** What the module wrote to stdout; captured only on request. */
  stdout: string;
  /** Why wasmtime could not be spawned, when it could not. */
  spawnError: string | null;
  /** Whether the run was killed for outliving `timeoutMs`, when that was given. */
  timedOut?: boolean;
}

/**
 * The program environment's spawn options: `argv` is the program's own
 * argv (its name first — wasmtime's `--argv0` pins it, so the snapshot
 * answers the name the user spelled, never the temp module path), and
 * `inheritEnv` passes this process's environment through (`-S inherit-env`).
 * `envFields` (non-empty) writes the `rho_env` bridge module beside the
 * run's module and preloads it under the `rho_env` namespace: the bridge's
 * own imports are the four WASI functions that carry argv and environ, its
 * exports follow the fields the run module declares, and a module that
 * reads the environment runs on the plain engine exactly as it does
 * in-process. See envbridge.ts.
 */
interface WasmtimeEnvOptions {
  argv?: string[];
  inheritEnv?: boolean;
  envFields?: string[];
  /** The `rho_process` fields the module declares — the process bridge's exports follow them. */
  procFields?: string[];
}

/**
 * Hand a compiled module to an external `wasmtime run` — the other engine
 * `rho run` and `rho test` share. The module exports a `_start` WASI-command
 * wrapper that calls main and relays its result through proc_exit, so
 * `wasmtime run` makes the process exit status main()'s return, the way the
 * in-process path relays it too. No linker flags: the modules the CLI builds
 * import only standard WASI — out of memory reports through the trap record
 * and a trap, and nothing in the `rho` namespace exists to link — so a plain
 * `wasmtime run` is the contract this path verifies on every run. With
 * `capture`, what the module writes to stdout is collected instead of passed
 * through. A runtime failure under this engine shows wasmtime's own crash
 * report (function names from the name section, no rho source position —
 * the trap record lives in memory wasmtime does not expose afterwards); the
 * located `error:` lines are the in-process engine's. `timeoutMs` bounds the
 * run: a module still going when it lapses is killed with the engine's own
 * process and `timedOut` says so — the external engine cannot be interrupted
 * the way the in-process one is, so its kill has to ride the spawn.
 */
export function runWithWasmtime(
  wasm: Uint8Array<ArrayBuffer>,
  capture: boolean,
  timeoutMs?: number,
  root?: string,
  env?: WasmtimeEnvOptions,
): WasmtimeRun {
  const dir = mkdtempSync(join(tmpdir(), "rho-run-"));
  const wasmPath = join(dir, "module.wasm");
  try {
    writeFileSync(wasmPath, wasm);
    const spawnArgs = ["run"];
    if (root !== undefined) {
      // The fs tier's root: wasmtime preopens the same directory the
      // in-process engine resolves the paths against, so a std/fs program
      // answers byte-identical under both engines.
      spawnArgs.push("--dir", root);
    }
    if (env?.envFields !== undefined && env.envFields.length > 0) {
      const bridgePath = join(dir, "env-bridge.wat");
      writeFileSync(bridgePath, envBridgeWat(env.envFields));
      spawnArgs.push("--preload", `rho_env=${bridgePath}`);
    }
    if (env?.procFields !== undefined && env.procFields.length > 0) {
      // The process bridge: exit forwards to the engine's own proc_exit and
      // the cancellation poll answers 0. armInterrupt is exported by
      // nothing — the CLI refuses the run naming it before the spawn.
      const procPath = join(dir, "process-bridge.wat");
      writeFileSync(procPath, processBridgeWat(env.procFields));
      spawnArgs.push("--preload", `rho_process=${procPath}`);
    }
    if (env?.inheritEnv === true) {
      spawnArgs.push("-S", "inherit-env=y");
    }
    if (env?.argv !== undefined && env.argv.length > 0) {
      // argv[0] is the program's own name: wasmtime would answer the temp
      // module path it was handed, and the convention every host keeps is
      // the name the user spelled.
      spawnArgs.push("--argv0", env.argv[0]!);
    }
    spawnArgs.push(wasmPath);
    if (env?.argv !== undefined && env.argv.length > 1) {
      spawnArgs.push(...env.argv.slice(1));
    }
    const proc = spawnSync("wasmtime", spawnArgs, {
      stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
      encoding: "utf8",
      ...(timeoutMs !== undefined && timeoutMs > 0 ? { timeout: timeoutMs } : {}),
    });
    if (proc.error) {
      // The pointed fix for the common shape (spawn wasmtime ENOENT): the
      // engine is an external binary, and its absence has a standard cure.
      return {
        status: 1,
        stdout: "",
        spawnError: `${proc.error.message} — is a wasmtime binary installed and on PATH?`,
      };
    }
    // A timed-out run reports no status (the child died to the timeout's
    // signal), so the kill is named here rather than dressed up as exit 1.
    const timedOut = timeoutMs !== undefined && timeoutMs > 0 && proc.signal === "SIGTERM";
    return { status: proc.status ?? 1, stdout: proc.stdout ?? "", spawnError: null, ...(timedOut ? { timedOut } : {}) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * A test file's display title: a leading run of `// title:` lines at the very
 * top of the file, the last one winning. The first top-of-file line that is
 * not a `// title:` (a blank line, code, any other comment) ends the run;
 * nothing later in the file counts. The title is display metadata only — it
 * names the test in the result lines and matches `--filter` — and it never
 * decides the verdict: a test passes or fails by its run's exit status
 * alone, and no expectation is ever read out of a comment.
 */
export function parseTestTitle(text: string): string | undefined {
  let rest = text;
  let title: string | undefined;
  for (;;) {
    const match = /^\/\/ title: (.*)\n?/.exec(rest);
    if (!match) break;
    title = match[1]!.trim();
    rest = rest.slice(match[0].length);
  }
  return title;
}

// The test runner's result shapes live beside the machine reporters that
// serialize them (reporters.ts): the human reporter and `--reporter
// junit|json` read one set of outcomes, collected once.
export type { TestCoverageFile, TestOutcome, TestFailureLocation } from "./reporters.js";
import {enabledUnitFeatures} from "./commands/buildopts.js";
import {runExplain} from "./commands/explain.js";
import {runHelp} from "./commands/help.js";
import {compilerScopes, diskResolverFor, printProjectDiagnostics, projectDiagnosticsJson, readSource, singleFileScopes, unitsToModules} from "./commands/project.js";
import {USAGE_EXIT, closestMatch, compileProject, displayPath, formatTraceLine, loadCompiler, readTraceStack, withManifestErrors} from "./commands/shared.js";
import {runVersion} from "./commands/version.js";
import type {CommandContext} from "./commands/context.js";
import {runTest} from "./commands/test.js";
import {runRun} from "./commands/run.js";
import {runBuild} from "./commands/build.js";
import {runBench} from "./commands/bench.js";
import {runWatch} from "./commands/watch.js";
import {runFmt} from "./commands/fmt.js";
import {runLint} from "./commands/lint.js";
import {runCheck} from "./commands/check.js";
import {runDoc} from "./commands/doc.js";
import {runAbi} from "./commands/abi.js";
import {runApi} from "./commands/api.js";
import {runDts} from "./commands/dts.js";
import {runExterns} from "./commands/externs.js";
import {runInit} from "./commands/init.js";
import {runAdd, runRemove} from "./commands/add.js";
import {runDeps} from "./commands/deps.js";
import {runPack} from "./commands/pack.js";
import {runPackage} from "./commands/package.js";
import {runSync} from "./commands/sync.js";

/** The optional observers a host hangs on one test file's run. */
export interface TestRunHooks {
  /** The test's display name, as soon as the file's title has been read. */
  onStart?: (name: string) => void;
  /** Every chunk the test's own run writes to stdout, as it is written. */
  onStdout?: (text: string) => void;
}

/**
 * Read one run's coverage counters out of the instance's exported memory and
 * map every statement slot onto its source file and line: the slot's span is
 * a composite-source offset, so the module it lands in answers through
 * `moduleAtOffset` — the exact resolution the compile diagnostics use — the
 * line through `offsetToLineCol` over that module's own source, and the file
 * label through the diagnostic law (the root module reports under the test
 * file's own relative path, an imported module under its display path).
 * Lines carrying statement sites merge their slots' counts additively (two
 * sites on one line are one DA record); `total`/`covered` stay per STATEMENT,
 * the honest pair the summary prints. `[]` when the run left no readable
 * memory or the counter region does not fit it — a host that cannot read the
 * table reports no coverage, never a wrong number.
 */
function readTestCoverage(
  project: ProjectCompileResult,
  cov: NonNullable<EmitReport["coverage"]>,
  instance: WebAssembly.Instance | undefined,
  rootLabel: string,
): TestCoverageFile[] {
  if (instance === undefined) return [];
  const memory = instance.exports["memory"];
  if (!(memory instanceof WebAssembly.Memory)) return [];
  const span = cov.base + 4 * cov.stmts.length;
  if (span > memory.buffer.byteLength) return [];
  const view = new DataView(memory.buffer);
  const files = new Map<string, { total: number; covered: number; lines: Map<number, number> }>();
  for (let i = 0; i < cov.stmts.length; i++) {
    const site = cov.stmts[i]!;
    const mod = moduleAtOffset(project.modules, site.start);
    const local = site.start - mod.base;
    if (local < 0 || local >= mod.source.length) continue;
    const line = offsetToLineCol(mod.source, local).line;
    const label = mod.base === 0 ? rootLabel : displayPath(mod.path);
    let entry = files.get(label);
    if (entry === undefined) {
      entry = { total: 0, covered: 0, lines: new Map() };
      files.set(label, entry);
    }
    entry.total += 1;
    const count = view.getInt32(cov.base + 4 * i, true);
    if (count > 0) entry.covered += 1;
    entry.lines.set(line, (entry.lines.get(line) ?? 0) + count);
  }
  return [...files.entries()]
    .map(([file, entry]) => ({
      file,
      total: entry.total,
      covered: entry.covered,
      lines: [...entry.lines.entries()]
        .sort(([a], [b]) => a - b)
        .map(([line, count]) => ({ line, count })),
    }))
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/**
 * Compile and run one test file and judge it by its run's exit status: a
 * test passes when the file compiles, runs without trapping, `main()`
 * returns 0, and the run leaves no heap objects alive — the exit check
 * (leaks fail by default) reads the module's live counter after a clean
 * return and fails the file with the leak report under the verdict, unless
 * the build opted out (`[build] allow-leaks = true`; the external wasmtime
 * engine cannot read the counter at all, so its runs skip the check).
 * Anything else — a compile error, a trap, a nonzero return — is a failed
 * test. A test states its expectations in code, as checks (a
 * std/test `Suite`, whose `exitCode(s)` is `main`'s return, is the
 * conventional shape), never in comment headers: comments are prose, and
 * nothing here parses an expectation out of them. The leading `// title:`
 * comment only names the test. `build` carries the resolved build options
 * (flags, and the manifest's `[build]` when the run is rooted at a project),
 * `scopes` the project's dependency graph when there is one — a
 * project-rooted run resolves `name/…` imports against the manifest's
 * dependencies. The same engines `rho run` uses do the running; a compile
 * error, a trap or a nonzero exit is a failed test, never a crashed
 * `rho test`. `timeoutSec` (the `--timeout` value, 0 disabling) bounds the
 * external engine only — the in-process run is bounded by its host (the
 * worker thread the parallel runner gives each file, whose terminate is the
 * only interrupt a wasm loop cannot outwait); the wasmtime spawn kills
 * itself at the same deadline, so a `--wasmtime` test cannot hang past its
 * limit either. `hooks` stream the run's progress to that host. A build with
 * `coverage: true` (the `--coverage` flag) compiles the instrumented build
 * and, when the run leaves an instance to read, attaches the per-source-file
 * statement counts to the outcome — a failed test reports the coverage its
 * partial run reached, exactly what its counters hold.
 */
/**
 * The std/test skip lines in a suite's own stdout: the report spells every
 * skip as one `label: skipped (reason)` line — the pinned message law the
 * std tests hold character-for-character — and that shape is the contract
 * this scan reads. The suite's stdout is the one channel a wasm suite
 * carries its report out on, and any line of that shape IS a std/test skip
 * line, so a green run can name the pins it skipped under its verdict
 * instead of leaving the skips silent. Undefined when the run named none.
 */
function suiteSkips(stdout: string | undefined): string[] | undefined {
  if (stdout === undefined || stdout === "") return undefined;
  const lines = stdout.split("\n").filter((line) => line.includes(": skipped ("));
  return lines.length > 0 ? lines : undefined;
}

/**
 * One thread's parsed-module supply for the test runner: a test lane
 * (`rho test`) compiles its files one after another on one worker (the
 * serial run rides the main thread the same way), and every file's import
 * closure re-lexes and re-parses the same std/dependency units each time —
 * for the std suite that is the largest shared cost after the engine itself.
 * The supply answers those repeats from the loader's parsed-module law: each
 * entry carries the exact source text it consumed, the loader revalidates it
 * against the text it is about to serve and parses fresh on any mismatch, so
 * an edited file (or a foreign unit that answers at a reused path) can never
 * ride a stale parse. One supply per thread — worker threads never share
 * objects — created on the first file and held for the lane's life, bounded
 * by a clear once it outgrows the bound (a miss always parses fresh, so
 * correctness never depends on what the supply holds).
 */
let testParseSupply: ParsedModuleCache | undefined;
function parsedModulesForTests(): ParsedModuleCache {
  if (testParseSupply !== undefined) return testParseSupply;
  const entries = new Map<string, ParsedModuleEntry>();
  testParseSupply = {
    get: (path) => entries.get(path),
    put: (path, entry) => {
      // The bound keeps a long lane's supply from holding every root file's
      // AST it ever served; the shared std units re-enter on the next miss.
      if (entries.size >= 512 && !entries.has(path)) entries.clear();
      entries.set(path, entry);
    },
  };
  return testParseSupply;
}

export async function runOneTest(
  file: string,
  wasmtime: boolean,
  build: EmitOptions,
  options?: {
    scopes?: ProjectScope[];
    /** The group's `[features]` selection, when its project declares one. */
    unitFeatures?: ProjectOptions["unitFeatures"];
    /**
     * The resolver the compile uses, when the caller pre-wraps it — the
     * group manifest's undeclared-dependency refusal (a std import names
     * the rho.toml entry and the install step that answer it). Absent: the
     * plain disk resolver.
     */
    resolve?: ProjectOptions["resolve"];
    timeoutSec?: number;
    hooks?: TestRunHooks;
    /** The recorded serial transcripts `--serial-transcripts` loaded. */
    serialTranscripts?: SerialTranscript[];
    /** The recorded webcodecs encoder transcripts `--webcodecs-transcripts` loaded. */
    webcodecsTranscripts?: EncoderTranscript[];
    /** The recorded WebGL transcripts `--webgl-transcripts` loaded. */
    webglTranscripts?: WebglTranscript[];
    /** The recorded WebGPU transcripts `--webgpu-transcripts` loaded. */
    webgpuTranscripts?: WebgpuTranscript[];
    /** The recorded MIDI transcripts `--midi-transcripts` loaded. */
    midiTranscripts?: MidiTranscript[];
  },
): Promise<TestOutcome> {
  // A test lane compiles: the pipeline loads on the first file, never at
  // the worker's bootstrap.
  await loadCompiler();
  const { scopes, timeoutSec, hooks, serialTranscripts, webcodecsTranscripts, webglTranscripts, webgpuTranscripts, midiTranscripts, resolve, unitFeatures } = options ?? {};
  const path = relative(process.cwd(), file);
  let source: string;
  try {
    source = readFileSync(file, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { name: path, passed: false, reason: `failed to read: ${msg}` };
  }
  const name = parseTestTitle(source) ?? path;
  hooks?.onStart?.(name);
  const absFile = pathResolve(file).split(sep).join("/");
  const testScopes = scopes ?? singleFileScopes(absFile);
  if (process.env.RHO_DEBUG_LOAD !== undefined) console.error("[scopes]", JSON.stringify(testScopes));

  // The exit check (leaks fail by default) is on unless the build opted
  // out, and an on-check compiles the allocation log so its failing report
  // names the allocation site per object — the run owns its shape, the same
  // law `rho run` and `--leak-report` keep.
  const leakCheckActive = build.allowLeaks !== true;
  const runBuild = leakCheckActive ? { ...build, allocLog: true } : build;

  // The coverage build (`--coverage`): the counters are this run's own
  // instrumentation — the run owns its shape, the same law `rho run
  // --report` keeps — so the flag layers `coverage: true` over the resolved
  // options here, with the report sink the compile fills (the counter
  // region's base and the statement map). A build without the flag compiles
  // byte-identical to the plain shape.
  const covSink: { report?: EmitReport } = {};
  const covOn = build.coverage === true;
  // The compile may refuse from the resolver's own cure (an undeclared
  // std import, a package-shaped import under no rho.toml — the manifest
  // cure). In the WORKER those are a failed test carrying the refusal,
  // never an exit: `resolverGuard`'s process.exit here would read as a
  // crashed worker, and the suite's verdict would be lost. The run arm
  // keeps its guard — one program, one process.
  let project;
  try {
    project = compileProject(source, {
      path: absFile,
      resolve: resolve ?? diskResolverFor(testScopes),
      ...(covOn
        ? {
            build: {
              ...runBuild,
              coverage: true,
              onReport: (r: EmitReport) => {
                covSink.report = r;
              },
            },
          }
        : { build: runBuild }),
      // The project's dependency graph when the run is project-rooted; a
      // single-file test compiles with no dependencies at all.
      scopes: testScopes,
      // The std/dependency unit names, for the forgotten-import diagnostic.
      dependencyUnits: dependencyUnitsFor(testScopes),
      // The lane's parsed-module supply (see `parsedModulesForTests`): the
      // shared units parse once per lane, not once per file.
      parsedModules: parsedModulesForTests(),
      ...(unitFeatures !== undefined ? { unitFeatures } : {}),
    });
  } catch (err) {
    if (err instanceof RhoEmbedError) {
      return { name, passed: false, reason: "failed to compile", diagnostic: err.message };
    }
    throw err;
  }
  const result = project.result;
  if (!result.ok || !result.wasm) {
    // A file that does not compile is a failed test carrying the first
    // diagnostic, addressed the way `rho check` would address it — and the
    // rho source location the reporters attach to the failure.
    const first = result.diagnostics[0];
    if (first === undefined) {
      return { name, passed: false, reason: "failed to compile" };
    }
    const { module, local } = locateDiagnostic(first, project.modules);
    const label = module.base === 0 ? path : displayPath(module.path);
    const at = offsetToLineCol(module.source, local.start);
    return {
      name,
      passed: false,
      reason: "failed to compile",
      location: { file: label, line: at.line, column: at.col },
      diagnostic: formatDiagnostic(module.source, local, label),
    };
  }

  if (wasmtime) {
    // The in-process path notices a missing main() when it instantiates and
    // looks for the export; wasmtime cannot see that (a library module runs,
    // vacuously, to exit status 0), so the export list is checked here to
    // give both engines the same verdict.
    let hasMain: boolean;
    try {
      const mod = new WebAssembly.Module(result.wasm.slice());
      hasMain = WebAssembly.Module.exports(mod).some((exp) => exp.name === "main");
    } catch (err) {
      return {
        name,
        passed: false,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
    if (!hasMain) {
      return { name, passed: false, reason: "does not define a 'main' function" };
    }
    // The fs tier's root and the program environment ride the external
    // engine too: wasmtime preopens a temporary directory — the same root
    // law the in-process leg keeps, removed when the run ends — and the
    // suite's path is argv[0] with this process's environment behind it.
    const wasmtimeRoot = mkdtempSync(join(tmpdir(), "rho-test-"));
    const run = runWithWasmtime(
      result.wasm.slice(),
      true,
      timeoutSec !== undefined && timeoutSec > 0 ? timeoutSec * 1000 : undefined,
      wasmtimeRoot,
      {
        argv: [path],
        inheritEnv: true,
        envFields: declaredEnvFields(result.wasm),
      },
    );
    rmSync(wasmtimeRoot, { recursive: true, force: true });
    if (run.spawnError !== null) {
      return { name, passed: false, reason: `failed to run wasmtime: ${run.spawnError}` };
    }
    if (run.timedOut === true) {
      return {
        name,
        passed: false,
        reason: `timed out after ${String(timeoutSec)}s (the wasmtime run was killed)`,
        stdout: run.stdout,
      };
    }
    // The verdict is the exit status, under wasmtime as in-process: a run
    // that exits nonzero — a suite with a failed check, or any other
    // nonzero main() — is a failed test.
    if (run.status !== 0) {
      return { name, passed: false, reason: `wasmtime exited with ${run.status}`, stdout: run.stdout };
    }
    const skips = suiteSkips(run.stdout);
    return { name, passed: true, ...(skips !== undefined ? { skips } : {}) };
  }

  // A test does not read this process's stdin: every readLine() inside it
  // sees end-of-input, whatever the `rho test` invocation itself was fed.
  // The file tests run in a temporary directory — the fs tier's root —
  // removed when the run ends, whatever its verdict.
  const fileRoot = mkdtempSync(join(tmpdir(), "rho-test-"));
  let stdout = "";
  let run: MainRun;
  try {
    run = await runMainText(
      result.wasm.slice(),
      (text, fd) => {
        if (fd !== 2) {
          stdout += text;
          hooks?.onStdout?.(text);
        }
      },
      () => null,
      build.oom === "hook",
      serialTranscripts,
      webcodecsTranscripts,
      webglTranscripts,
      webgpuTranscripts,
      midiTranscripts,
      fileRoot,
      // The suite's own program environment: its path as argv[0] — the
      // program's own name, the convention every host keeps (the file, never
      // the display title a `// title:` line carries) — and this process's
      // environment behind it. A suite that reads neither imports
      // no rho_env group at all, so the snapshot costs nothing.
      { args: [path], vars: processEnvVars() },
    );
  } catch (err) {
    rmSync(fileRoot, { recursive: true, force: true });
    // A trapped run is a failed test carrying the trap's message.
    return { name, passed: false, reason: err instanceof Error ? err.message : String(err) };
  }
  rmSync(fileRoot, { recursive: true, force: true });
  // The coverage read, over the instance right after the run — the counters
  // live in the exported memory and survive a trap the way the leak report's
  // table does, so a failed test reports the coverage its partial run
  // reached. A run that left no instance (or a memory too small for the
  // table) reports none.
  const cov =
    covOn && covSink.report?.coverage !== undefined
      ? readTestCoverage(
          project,
          covSink.report.coverage,
          "instance" in run ? run.instance : undefined,
          path,
        )
      : undefined;
  const withCov = (outcome: TestOutcome): TestOutcome =>
    cov !== undefined && cov.length > 0 ? { ...outcome, coverage: cov } : outcome;
  // The exit check (leaks fail by default) judges a run that RETURNED: the
  // report rendered once over the returned instance and attached to the
  // verdict — a clean return that left objects alive is itself a failure.
  // A run that trapped or returned nonzero failed for its own reason; its
  // in-flight allocations are not leaks, so no report rides those verdicts.
  if (!run.ok) {
    // A checked runtime failure reports the record's message with the same
    // file:line:col resolution the compile diagnostics use — and the
    // reporters carry the same resolution as the failure's location.
    if (run.kind === "trap" && run.trap !== undefined) {
      const at = trapLocation(run.trap, project, path);
      return withCov({
        name,
        passed: false,
        reason: trapMessage(run.trap, project, path),
        ...(at !== undefined ? { location: at } : {}),
        stdout,
      });
    }
    if (run.kind === "result-err") {
      const at = trapLocation(run.trap, project, path);
      return withCov({
        name,
        passed: false,
        reason: trapMessage(run.trap, project, path, run.reason),
        ...(at !== undefined ? { location: at } : {}),
        stdout,
      });
    }
    return withCov({ name, passed: false, reason: run.reason, stdout });
  }
  const leakText = leakCheckActive ? renderLeakReport(run.instance, project, path) : undefined;
  // A green run names the pins it skipped (the skip law): the suite's own
  // stdout carried the report's `label: skipped (reason)` lines, and the
  // scan lifts them onto the verdict.
  const skips = suiteSkips(stdout);
  // A suite that ended itself through std/process.exit skips the leak
  // check (the program abandoned its frames on purpose) and is judged by
  // the status it handed the host: nonzero is a failed test, 0 passed.
  if (run.exitStatus !== undefined) {
    return withCov(
      run.exitStatus !== 0
        ? { name, passed: false, reason: `the suite exited with ${run.exitStatus} (std/process.exit)`, stdout }
        : { name, passed: true, ...(skips !== undefined ? { skips } : {}) },
    );
  }
  if (run.ret !== 0) {
    // Nonzero is the one verdict a test program itself can produce: a
    // failing check makes main() return the suite's nonzero exit code.
    return withCov({ name, passed: false, reason: `main() returned ${String(run.ret)}`, stdout });
  }
  if (leakText !== undefined) {
    // The exit check's own verdict: main returned 0 but the run left heap
    // objects alive. The reason names the count and — when the allocation
    // log resolved one — the report's first allocation site as
    // `at file:line:col`, the shape the editor's problem matcher turns into
    // a diagnostic on the allocating line; the full report rides the
    // outcome and prints under the failing verdict.
    const live = liveObjectCount(run.instance);
    const site = leakFirstSite(run.instance, project, path);
    return withCov({
      name,
      passed: false,
      reason: `${live} live object${live === 1 ? "" : "s"} at exit${site !== undefined ? ` at ${site}` : ""}`,
      stdout,
      leakReport: leakText,
    });
  }
  return withCov({ name, passed: true, ...(skips !== undefined ? { skips } : {}) });
}

/**
 * The worker entry `rho test` runs one file in: a sibling of this module,
 * loaded from the build output this file itself sits in. Its code (see
 * test-worker.ts) imports the test engine from here and answers one `run`
 * message per file with the file's outcome — the same `runOneTest` verdict
 * a serial run computed, on the worker's own thread.
 */
const TEST_WORKER_URL = new URL("./test-worker.js", import.meta.url);

/** A covered-percentage word: whole percents plain, otherwise one decimal. */
export function coveragePercent(covered: number, total: number): string {
  if (total === 0) return "100%";
  const p = Math.round((covered / total) * 1000) / 10;
  return `${Number.isInteger(p) ? String(p) : p.toFixed(1)}%`;
}

/** The covered lines compressed into ascending ranges (`2-4, 7`). */
export function coveredLineRanges(lines: { line: number; count: number }[]): string {
  const hits = lines.filter((l) => l.count > 0).map((l) => l.line);
  const parts: string[] = [];
  let start = 0;
  let prev = 0;
  for (const line of hits) {
    if (start !== 0 && line === prev + 1) {
      prev = line;
      continue;
    }
    if (start !== 0) parts.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = line;
    prev = line;
  }
  if (start !== 0) parts.push(start === prev ? `${start}` : `${start}-${prev}`);
  return parts.join(", ");
}

/**
 * Merge every outcome's per-source coverage into one map keyed by source
 * label: counts add (a statement two test files reach counts both runs'
 * executions), `covered` recomputes off the merged counts, and the per-file
 * totals agree because the same source lowers to the same statement sites
 * under every root. Insertion order follows the outcomes' discovery order,
 * so the LCOV records and the total come out in the run's own order.
 */
export function mergeCoverage(outcomes: TestOutcome[]): Map<string, TestCoverageFile> {
  const merged = new Map<string, { total: number; counts: Map<number, number> }>();
  for (const outcome of outcomes) {
    for (const file of outcome.coverage ?? []) {
      let entry = merged.get(file.file);
      if (entry === undefined) {
        entry = { total: file.total, counts: new Map() };
        merged.set(file.file, entry);
      }
      for (const { line, count } of file.lines) {
        entry.counts.set(line, (entry.counts.get(line) ?? 0) + count);
      }
    }
  }
  return new Map(
    [...merged.entries()].map(([file, entry]) => {
      const lines = [...entry.counts.entries()]
        .sort(([a], [b]) => a - b)
        .map(([line, count]) => ({ line, count }));
      return [
        file,
        {
          file,
          total: entry.total,
          covered: lines.filter((l) => l.count > 0).length,
          lines,
        },
      ];
    }),
  );
}

/** One LCOV record per source file: SF, the DA records ascending, LF, LH. */
export function renderLcov(merged: Map<string, TestCoverageFile>): string {
  const out: string[] = [];
  for (const file of merged.values()) {
    out.push(`SF:${file.file}`);
    for (const { line, count } of file.lines) {
      out.push(`DA:${line},${count}`);
    }
    out.push(`LF:${file.lines.length}`);
    out.push(`LH:${file.lines.filter((l) => l.count > 0).length}`);
    out.push("end_of_record");
  }
  return out.join("\n") + (out.length > 0 ? "\n" : "");
}

/** One test file queued for the parallel runner, with its run's inputs. */
export interface TestTask {
  file: string;
  wasmtime: boolean;
  build: EmitOptions;
  /** The project's dependency graph, when the file's group has a manifest. */
  scopes?: ProjectScope[];
  /** The group's `[features]` selection, when its project declares one. */
  unitFeatures?: ProjectOptions["unitFeatures"];
  /** The file's `--timeout` budget in seconds; 0 disables the limit. */
  timeoutSec: number;
  /** The recorded serial transcripts `--serial-transcripts` loaded, shared by every task. */
  serialTranscripts?: SerialTranscript[];
  /** The recorded webcodecs encoder transcripts `--webcodecs-transcripts` loaded, shared by every task. */
  webcodecsTranscripts?: EncoderTranscript[];
  /** The recorded WebGL transcripts `--webgl-transcripts` loaded, shared by every task. */
  webglTranscripts?: WebglTranscript[];
  /** The recorded WebGPU transcripts `--webgpu-transcripts` loaded, shared by every task. */
  webgpuTranscripts?: WebgpuTranscript[];
  /** The recorded MIDI transcripts `--midi-transcripts` loaded, shared by every task. */
  midiTranscripts?: MidiTranscript[];
}

/** The per-file `--timeout` default, in seconds: one minute, then it fails. */
export const DEFAULT_TEST_TIMEOUT_SEC = 60;

/**
 * Run one test file on a worker thread and wait for its verdict: the worker
 * is created here, sent the task, and resolved by the first of the outcome
 * message, an unexpected worker crash, or the file's `--timeout` deadline —
 * at which the worker is terminated, the one interrupt a wasm loop cannot
 * outwait (the thread is gone; the event loop here never stopped ticking).
 * Whatever the test printed before the kill arrives as streamed `stdout`
 * messages, so a timed-out file fails with its partial output under the
 * line, like any other failure. `dead` reports whether the worker is no
 * longer usable (terminated for the timeout, or crashed), so the calling
 * lane can replace it before the next file.
 */
async function runTestInWorker(worker: Worker, task: TestTask): Promise<{ outcome: TestOutcome; dead: boolean }> {
  return new Promise((resolve) => {
    // The partial stdout, streamed over while the run is still going — the
    // text a timed-out file printed before its kill.
    let streamed = "";
    let name: string | undefined;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const settle = (outcome: TestOutcome, dead: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ outcome, dead });
    };
    timer =
      task.timeoutSec > 0
        ? setTimeout(() => {
            // The deadline law: the worker dies at the timeout, the file
            // fails naming it, and the streamed output shows what got done.
            void worker.terminate();
            settle(
              {
                name: name ?? relative(process.cwd(), task.file),
                passed: false,
                reason: `timed out after ${String(task.timeoutSec)}s`,
                stdout: streamed,
              },
              true,
            );
          }, task.timeoutSec * 1000)
        : undefined;
    // One run's listeners only: a reused worker arrives here with the
    // previous file's handlers still attached.
    worker.removeAllListeners("message");
    worker.removeAllListeners("error");
    worker.removeAllListeners("exit");
    worker.on("message", (msg: { kind: string; name?: string; text?: string; outcome?: TestOutcome }) => {
      if (msg.kind === "name" && typeof msg.name === "string") {
        name = msg.name;
      } else if (msg.kind === "stdout" && typeof msg.text === "string") {
        streamed += msg.text;
      } else if (msg.kind === "outcome" && msg.outcome !== undefined) {
        settle(msg.outcome, false);
      }
    });
    worker.on("error", (err: Error) => {
      settle(
        {
          name: name ?? relative(process.cwd(), task.file),
          passed: false,
          reason: `test worker failed: ${err.message}`,
        },
        true,
      );
    });
    worker.on("exit", () => {
      // An exit without a verdict: the timeout's terminate above is the
      // expected sender (it settles first); anything else lost its verdict
      // and is a failed test naming that, never a hung runner.
      settle(
        {
          name: name ?? relative(process.cwd(), task.file),
          passed: false,
          reason: "test worker exited without a verdict",
        },
        true,
      );
    });
    worker.postMessage({
      kind: "run",
      task: {
        file: task.file,
        wasmtime: task.wasmtime,
        build: task.build,
        scopes: task.scopes,
        unitFeatures: task.unitFeatures,
        timeoutSec: task.timeoutSec,
        serialTranscripts: task.serialTranscripts,
        webcodecsTranscripts: task.webcodecsTranscripts,
        webglTranscripts: task.webglTranscripts,
        webgpuTranscripts: task.webgpuTranscripts,
        midiTranscripts: task.midiTranscripts,
      },
    });
  });
}

/**
 * One lane of the parallel runner: a worker thread kept alive across the
 * lane's files — the engine import is paid once per lane, not per file —
 * replaced whenever a file kills it (the `--timeout` terminate, a crash),
 * so the next file in the lane starts on a fresh worker.
 */
class TestLane {
  private worker: Worker | null = null;

  async run(task: TestTask): Promise<TestOutcome> {
    const worker = this.worker ?? new Worker(TEST_WORKER_URL);
    this.worker = worker;
    const started = Date.now();
    const { outcome, dead } = await runTestInWorker(worker, task);
    // The runner stamps what only it knows: the file the outcome answers
    // (its path from the working directory — the reporters' classname and
    // `file` field) and the run's wall-clock duration (queue wait included,
    // the lane runs one file at a time).
    outcome.durationMs = Date.now() - started;
    outcome.file = relative(process.cwd(), task.file);
    if (dead) {
      this.worker = null;
    }
    return outcome;
  }
}

/**
 * Run the queued test files on a pool of worker lanes and print every
 * verdict the moment all earlier files' verdicts have printed: the output is
 * the serial run's, line for line and in the discovery order (sorted paths),
 * only faster — the pool is as wide as the machine's cores, capped by the
 * number of files. The caller reads the tallies back out of `passed` and
 * `failed`.
 */
export async function runTestPool(tasks: TestTask[], onOutcome: (outcome: TestOutcome) => void): Promise<void> {
  const outcomes = new Array<TestOutcome | undefined>(tasks.length);
  let nextToPrint = 0;
  const flush = (): void => {
    while (nextToPrint < tasks.length && outcomes[nextToPrint] !== undefined) {
      const outcome = outcomes[nextToPrint]!;
      outcomes[nextToPrint] = undefined;
      nextToPrint += 1;
      onOutcome(outcome);
    }
  };
  let nextTask = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(availableParallelism(), tasks.length)) }, async () => {
    const lane = new TestLane();
    for (;;) {
      const index = nextTask;
      nextTask += 1;
      if (index >= tasks.length) return;
      outcomes[index] = await lane.run(tasks[index]!);
      flush();
    }
  });
  await Promise.all(lanes);
  flush();
}

export async function runCommand(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(renderCommandList());
    process.exit(0);
  }

  // The one context the arms read: the raw argv and the resolved command
  // word. Everything shared lives in the helper modules under commands/.
  const ctx: CommandContext = { args, cmd };

  if (cmd === "help") return runHelp(ctx);

  if (cmd === "--version" || cmd === "-V" || cmd === "-v" || cmd === "version") return runVersion(ctx);

  if (cmd === "--explain") return runExplain(ctx);

  // `rho <command> --help` is that command's manual — intercepted before the
  // strict flag parser, which would otherwise refuse '--help' as unknown.
  // The flag is position-independent like every other flag, but a `--` ends
  // the flags: past it a `--help` token is a path, not a request.
  const manual = commandManual(cmd);
  if (manual !== undefined) {
    for (let i = 1; i < args.length; i++) {
      const a = args[i];
      if (a === "--") break;
      if (a === "--help" || a === "-h") {
        console.log(renderCommandManual(manual));
        process.exit(0);
      }
    }
  }

  if (cmd === "check") return runCheck(ctx);

  if (cmd === "doc") return runDoc(ctx);

  if (cmd === "build") return runBuild(ctx);

  if (cmd === "run") return runRun(ctx);

  if (cmd === "watch") return runWatch(ctx);

  if (cmd === "test") return runTest(ctx);

  if (cmd === "bench") return runBench(ctx);

  if (cmd === "fmt") return runFmt(ctx);

  if (cmd === "lint") return runLint(ctx);

  if (cmd === "init" || cmd === "new") return runInit(ctx);

  if (cmd === "add") return runAdd(ctx);

  if (cmd === "remove") return runRemove(ctx);

  if (cmd === "deps") return runDeps(ctx);

  if (cmd === "package") return runPackage(ctx);

  if (cmd === "pack") return runPack(ctx);

  if (cmd === "sync") return runSync(ctx);

  if (cmd === "api") return runApi(ctx);

  if (cmd === "abi") return runAbi(ctx);

  if (cmd === "dts") return runDts(ctx);

  if (cmd === "externs") return runExterns(ctx);

  const near = closestMatch(cmd, commandNames());
  console.error(`error: unknown command '${cmd}'${near !== undefined ? ` — did you mean '${near}'?` : ""}`);
  console.error("run 'rho help <command>' for a command's manual, or 'rho --help' for the command list");
  console.error("");
  console.error(renderCommandList());
  process.exit(USAGE_EXIT);
}
