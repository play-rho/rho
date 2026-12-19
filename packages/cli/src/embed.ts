/**
 * The module a `.rho` import serves, as the Node-side integrations build it:
 * `@play-rho/register` (the `module.registerHooks` hooks) and the esbuild
 * plugin both compile a `.rho` file with @play-rho/compiler and answer an
 * ES-module source that instantiates it. The vite plugin keeps its own
 * embedding (its build emits the wasm as an asset and resolves the externs
 * module against the vite root), so this module is the shared home for
 * everything the two loaders hold in common:
 *
 * - `rhoProjectOptionsForFile` — the project context at a `.rho` file: the
 *   enclosing `rho.toml`'s `[build]` emit options, `[dependencies]` scope
 *   graph and `[web]` glue configuration when a manifest sits above it (the
 *   CLI's walk), or the single-file defaults — one root scope over the
 *   file's directory plus the builtin `std` dependency, following the std
 *   resolution order every host applies.
 * - `rhoDiagnosticsMessage` — the compile diagnostics as one refusal
 *   message: every diagnostic formatted with its file, line:col and a
 *   source snippet, exactly the way the CLI prints them.
 * - `embedGlueModule` — the generated ES module: the `rho build --web` glue
 *   (`generateGlue`) embedded with its load entry un-exported and `main`
 *   injected into the returned object, then an epilogue that instantiates
 *   the module once at import time (top-level await) and binds the exports.
 *   The wasm rides the source as base64 (a loader module has no file beside
 *   it to read), the write shim branches on `process.versions.node` (Node
 *   streams, the browser console), and the whole module object rides the
 *   default export beside the named per-export bindings.
 *
 * Node-side by design (it reads the filesystem); the generated module it
 * answers is browser-safe.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import type { Diagnostic, EmitOptions, ProjectModuleInfo, ProjectOptions } from "@play-rho/compiler";
import { formatDiagnostic, locateDiagnostic, readRhoAbi, rhoTsNames, walkDeclarableMethods } from "@play-rho/compiler";
import { installedStdRoot } from "@play-rho/compiler/node";
import { generateGlue } from "./glue.js";
import type { GlueCharSpec, GlueViewSpec, ModuleImport } from "./glue.js";
import { findManifest, loadDependencyScopes, loadManifest, type BuildConfig, type WebConfig } from "./manifest.js";
import { builtinStdRoot, dependencyUnitsFor, withBuiltinStd } from "./std.js";

/**
 * A refusal from the embedding pipeline itself — a module without a
 * readable `rho_abi` section, a glue whose shape moved, or a program whose
 * externs have no configured host. The loaders surface the message as the
 * import's failure (the register) or the build's error (the esbuild
 * plugin); it is never a raw engine crash.
 */
export class RhoEmbedError extends Error {}

/**
 * The `[build]` section resolved into the compiler's emit options — the
 * same mapping the CLI's build flags layer over (a TOML `stack-budget = 0`
 * spells the API's `false`, the one documented way to disable the check).
 */
export function emitOptionsFromBuild(build: BuildConfig): EmitOptions {
  return {
    oom: build.oom,
    ...(build.initialPages !== undefined ? { initialPages: build.initialPages } : {}),
    ...(build.maxPages !== undefined ? { maxPages: build.maxPages } : {}),
    ...(build.fixedMemory ? { fixedMemory: true } : {}),
    ...(build.stackBudget !== undefined
      ? { stackBudget: build.stackBudget === 0 ? false : build.stackBudget }
      : {}),
    ...(build.moduleName !== undefined ? { moduleName: build.moduleName } : {}),
    ...(build.features !== undefined ? { features: build.features } : {}),
    ...(build.debug !== undefined ? { debug: build.debug } : {}),
  };
}

/**
 * Forward slashes, no trailing separator — the display-path spelling every
 * scope table matches against.
 */
export function displayDirOf(dir: string): string {
  const slashed = dir.split(path.sep).join("/");
  return slashed.length > 1 && slashed.endsWith("/") ? slashed.slice(0, -1) : slashed;
}

/** A file's display path: relative to the working directory when shorter. */
export function displayPathOf(file: string): string {
  const rel = path.relative(process.cwd(), file);
  return rel.length > 0 && !rel.startsWith("..") ? rel : file;
}

/** The std root the builtin dependency routes into, by the option's three spellings. */
function stdRootFor(fileDir: string, stdRoot: string | null | undefined, bundled: string | null): string | null {
  if (stdRoot === null) return null;
  if (stdRoot !== undefined) return displayDirOf(stdRoot);
  return installedStdRoot(fileDir) ?? bundled;
}

/**
 * The project context at the .rho file `file`: what `compileProject` runs
 * with, plus the `[web]` glue configuration the generated module applies.
 * A `rho.toml` above the file (the CLI's walk) supplies `[build]`,
 * `[dependencies]` and `[web]`; manifest and dependency-graph errors throw
 * `ManifestError` with the loader's user-facing message. Without a manifest
 * the file compiles as a single-file program: one root scope over its
 * directory plus the builtin `std` dependency every host registers.
 *
 * `stdRoot` follows the vite plugin's option spellings: undefined follows
 * the std resolution order at the file (an installed @play-rho/std wins
 * over the std the CLI package bundles), a path pins the root, null turns
 * the builtin off.
 */
export function rhoProjectOptionsForFile(
  file: string,
  opts?: { stdRoot?: string | null; simd?: boolean },
): { projectOptions: ProjectOptions; web: WebConfig } {
  const bundled = builtinStdRoot();
  const build: EmitOptions = opts?.simd === false ? { simd: false } : {};
  const manifestPath = findManifest(path.dirname(file));
  if (manifestPath === null) {
    const dir = displayDirOf(path.dirname(file));
    const scopes = withBuiltinStd([{ dir, dependencies: [] }], stdRootFor(dir, opts?.stdRoot, bundled));
    return {
      projectOptions: {
        scopes,
        dependencyUnits: dependencyUnitsFor(scopes),
        ...(opts?.simd === false ? { build } : {}),
      },
      web: {},
    };
  }
  const manifest = loadManifest(manifestPath);
  const scopes = withBuiltinStd(
    loadDependencyScopes(manifest).map(({ dir, dependencies }) => ({ dir, dependencies })),
    stdRootFor(manifest.dir, opts?.stdRoot, bundled),
  );
  return {
    projectOptions: {
      scopes,
      dependencyUnits: dependencyUnitsFor(scopes),
      // The loader's own feature gate rides last: an explicit simd = false
      // on the integration wins over the manifest's, like a CLI flag does.
      build: { ...emitOptionsFromBuild(manifest.build), ...build },
    },
    web: manifest.web,
  };
}

/**
 * The compile diagnostics as one refusal message: every diagnostic located
 * in its own module and formatted with file, line:col and a source snippet
 * — the CLI's own print, one string.
 */
export function rhoDiagnosticsMessage(file: string, diagnostics: Diagnostic[], modules: ProjectModuleInfo[]): string {
  const parts = diagnostics.map((diag) => {
    const { module, local } = locateDiagnostic(diag, modules);
    return formatDiagnostic(module.source, local, displayPathOf(module.path));
  });
  return `${displayPathOf(file)} does not compile:\n\n${parts.join("\n\n")}`;
}

/**
 * The disk resolver the loaders compile with: an import path as written,
 * resolved against the importing file's directory; the file's source, or
 * null when it cannot be read.
 */
export function rhoDiskResolver(): NonNullable<ProjectOptions["resolve"]> {
  return (imported, importingFile) => {
    const baseDir = path.dirname(importingFile === "<root>" ? process.cwd() : importingFile);
    try {
      return readFileSync(path.resolve(baseDir, imported), "utf8");
    } catch {
      return null;
    }
  };
}

/**
 * The exact member line the generated glue's returned object ends with (the
 * CLI glue exposes its methods plus the leak counter). `main` is injected
 * right after it, still inside the object; a glue whose shape moved must
 * fail the build loudly instead of shipping without `main`. The vite plugin
 * pins the same anchor.
 */
const GLUE_RETURN_ANCHOR = "    liveObjects: () => M.__rho_live_objects(),";

/** The write target every generated module installs before anything runs. */
const DEFAULT_WRITE_JS = [
  `let __write = (text, fd) => {`,
  `  if (typeof process !== "undefined" && process.versions?.node) {`,
  `    (fd === 2 ? process.stderr : process.stdout).write(text);`,
  `  } else if (fd === 2) {`,
  `    console.error(text);`,
  `  } else {`,
  `    console.log(text);`,
  `  }`,
  `};`,
  `export function setWrite(write) { __write = write; }`,
].join("\n");

/** Base64 decoding for the module bytes, which ride the generated source. */
const FROM_BASE64_JS = [
  `function __fromBase64(text) {`,
  `  const binary = atob(text);`,
  `  const bytes = new Uint8Array(binary.length);`,
  `  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);`,
  `  return bytes;`,
  `}`,
].join("\n");

/** Options of `embedGlueModule` — everything but the module name optional. */
export interface EmbedGlueOptions {
  /** The module's name: the glue's TypeScript names and its header line. */
  moduleName: string;
  /** Inject `main` into the glue's returned object (the module has one). */
  hasMain: boolean;
  /** The export names to bind, in order (`main` included when declared). */
  methods: string[];
  /** The `[web.views]` per-export view configuration, as the manifest parsed it. */
  views?: GlueViewSpec;
  /** The `[web.chars]` per-export char configuration, as the manifest parsed it. */
  chars?: GlueCharSpec;
  /**
   * Module specifier of the externs host module, imported by the generated
   * module and handed to the glue as `imports`. Relative specifiers resolve
   * against the .rho file's own URL — the import rides the generated module.
   */
  externsSpecifier?: string;
  /**
   * First comment block of the generated file. The default names this
   * package and the compiler version; integrations name themselves.
   */
  header?: string;
}

/**
 * The ES-module source a `.rho` import serves: the `rho build --web` glue
 * (`generateGlue`) embedded with its load entry un-exported and `main`
 * injected when the module has one, then an epilogue that instantiates the
 * module once at import time (top-level await) and binds the exports — one
 * named binding per method plus `liveObjects` and `setWrite`, and the whole
 * module object as the default export. The wasm rides the source as base64;
 * the write shim branches on `process.versions.node`, so the same module
 * runs in Node and in a browser bundle. Throws when the module carries no
 * readable `rho_abi` section (there is no surface to expose) or when the
 * glue's shape moved (the anchors the embedding pins are gone).
 */
export function embedGlueModule(wasm: Uint8Array, declaredImports: ModuleImport[], options: EmbedGlueOptions): string {
  const glue = generateGlue(wasm, declaredImports, {
    moduleName: options.moduleName,
    ...(options.views !== undefined ? { views: options.views } : {}),
    ...(options.chars !== undefined ? { chars: options.chars } : {}),
  });
  if (glue === undefined) {
    throw new RhoEmbedError(
      `the compiled module '${options.moduleName}' carries no rho_abi section — the glue has no surface to expose`,
    );
  }
  const loadName = rhoTsNames(options.moduleName).load;
  const loadExport = `export async function ${loadName}(`;
  if (!glue.js.includes(loadExport)) {
    throw new RhoEmbedError(`the generated glue's shape moved: no '${loadExport}' — update the embedding`);
  }
  let js = glue.js.replace(loadExport, `async function ${loadName}(`);
  if (options.hasMain) {
    if (!js.includes(GLUE_RETURN_ANCHOR)) {
      throw new RhoEmbedError("the generated glue's shape moved: no return-object anchor — update the embedding");
    }
    js = js.replace(GLUE_RETURN_ANCHOR, `${GLUE_RETURN_ANCHOR}\n    main: () => M.main(),`);
  }

  const externsImport =
    options.externsSpecifier === undefined
      ? ""
      : `import __rho_externs from ${JSON.stringify(options.externsSpecifier)};\n\n`;
  const optionsExpr = options.externsSpecifier === undefined
    ? `{ write: (text, fd) => __write(text, fd) }`
    : `{ write: (text, fd) => __write(text, fd), imports: __rho_externs }`;
  const base64 = Buffer.from(wasm).toString("base64");

  const header =
    options.header ??
    `// Generated by @play-rho/cli ${readRhoAbi(wasm)?.compilerVersion ?? ""} from the module's rho_abi section — do not edit.`;
  const lines = [
    header,
    `// Importing this module instantiates the compiled module once (top-level await);`,
    `// the named exports bind the module's pub fns${options.hasMain ? ", main" : ""}, liveObjects and setWrite,`,
    `// and the default export is the module object.`,
    ``,
    externsImport,
    js,
    ``,
    DEFAULT_WRITE_JS,
    ``,
    FROM_BASE64_JS,
    ``,
    `const __module = await ${loadName}(__fromBase64(${JSON.stringify(base64)}), ${optionsExpr});`,
  ];
  for (const method of options.methods) {
    lines.push(`export const ${method} = __module.${method};`);
  }
  lines.push(`export const liveObjects = __module.liveObjects;`);
  lines.push(`export default __module;`);
  return `${lines.join("\n")}\n`;
}

/**
 * What the loaders derive from one compiled module, before embedding: the
 * ABI section (`main` included), the wasm import section, and the export
 * names the declaration walk declares — the same walk `generateGlue` ran,
 * so the module's surface and the glue's object cannot drift. Refuses (by
 * throwing, with the file named) a module whose externs have no configured
 * host module: a half-bound boundary is worse than a loud import failure.
 */
export function rhoModuleSurface(
  wasm: Uint8Array,
  file: string,
  externsConfigured: boolean,
): { declaredImports: ModuleImport[]; hasMain: boolean; methods: string[] } {
  const abi = readRhoAbi(wasm);
  if (abi === undefined) {
    throw new RhoEmbedError(`the compiled module '${file}' carries no rho_abi section`);
  }
  const declaredImports: ModuleImport[] = WebAssembly.Module.imports(new WebAssembly.Module(wasm.slice()));
  const externPairs = declaredImports.filter((imp) => imp.module !== "wasi_snapshot_preview1");
  if (externPairs.length > 0 && !externsConfigured) {
    const first = externPairs[0]!;
    throw new RhoEmbedError(
      `${file} imports "${first.module}.${first.name}" from the host — ` +
        `configure the externs module (rhoRegister({ externs: ... }) / rhoEsbuildPlugin({ externs: ... }))`,
    );
  }
  const skipped: string[] = [];
  const walked = walkDeclarableMethods(wasm, skipped, { includeMain: true });
  return {
    declaredImports,
    hasMain: abi.exports.some((exp) => exp.name === "main" && exp.kind === "fn"),
    methods: walked?.methods.map((method) => method.name) ?? [],
  };
}
