/**
 * The module hooks of @play-rho/register, in the synchronous shape
 * `module.registerHooks` takes: a resolve hook that confirms `.rho`
 * specifiers, and a load hook that compiles the file with
 * @play-rho/compiler and serves generated ES-module glue in its place.
 *
 * The compile pipeline and the embedding live in @play-rho/cli's shared
 * loader surface (`rhoProjectOptionsForFile`, `rhoModuleSurface`,
 * `embedGlueModule`) — the same machinery the esbuild plugin rides, and the
 * glue is the `rho build --web` glue (`generateGlue`) with `main` injected
 * and the whole module object as the default export. The wasm rides the
 * generated source as base64 — a loader module has no file beside it to
 * read — and the write shim lands program output on stdout/stderr.
 *
 * Project handling follows the CLI's law at the imported file: a `rho.toml`
 * found above it supplies the `[build]` emit options, the `[web]` glue
 * configuration and the `[dependencies]` scope graph; without one the file
 * compiles as a single-file program with the builtin `std` dependency, so
 * `import "std/json";` works the same way it does under `rho run`.
 *
 * A file that does not compile is a clean refusal: the hook throws an error
 * whose message is the compiler's own diagnostics, formatted with file,
 * line:col and a source snippet exactly the way the CLI prints them — Node
 * reports it as the import's failure, never a raw engine crash.
 *
 * This module runs inside Node's loading thread; everything it imports is
 * Node-side by design.
 */

import { readFileSync } from "node:fs";
import type {
  LoadFnOutput,
  LoadHookContext,
  LoadHookSync,
  ResolveFnOutput,
  ResolveHookContext,
  ResolveHookSync,
} from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { compileProject } from "@play-rho/compiler";
import {
  RhoEmbedError,
  embedGlueModule,
  rhoDiskResolver,
  rhoDiagnosticsMessage,
  rhoModuleSurface,
  rhoProjectOptionsForFile,
} from "@play-rho/cli/embed";
import { ManifestError } from "@play-rho/cli/manifest";

/** Options of `rhoRegister` — everything optional. */
export interface RegisterOptions {
  /**
   * Module specifier of the externs host module: its default export is the
   * object the generated modules pass as the glue's `imports` — one group
   * per wasm import module name (`{ env: { scale: (n) => n * 2 } }`). A
   * relative specifier resolves against EACH .rho file that needs it (the
   * import rides the generated module, whose URL is the .rho's own); a bare
   * specifier resolves through node_modules. A module that declares externs
   * without this configuration is an import error naming the pair.
   */
  externs?: string;
}

/**
 * The hook pair `module.registerHooks` takes, closed over one validated
 * options object. The functions are synchronous — the whole pipeline under
 * them is (file reads, `compileProject`, `generateGlue`, `WebAssembly.Module`)
 * — because `registerHooks` runs its hooks in the loading thread directly.
 */
export interface RhoHooks {
  resolve: ResolveHookSync;
  load: LoadHookSync;
}

/**
 * Build the hook pair for one options object. Unknown keys are refused by
 * name — a misspelled option must not silently fall back to defaults, the
 * same law every rho tool applies to its config.
 */
export function makeHooks(options: RegisterOptions = {}): RhoHooks {
  if (typeof options !== "object" || options === null) {
    throw new Error(`rhoRegister options must be an object, found ${typeof options}`);
  }
  for (const key of Object.keys(options)) {
    if (key !== "externs") {
      throw new Error(`unknown rhoRegister option '${key}' — known keys: externs`);
    }
  }
  const externs = options.externs;
  if (externs !== undefined && typeof externs !== "string") {
    throw new Error("rhoRegister option 'externs' must be a module specifier string");
  }
  return {
    resolve: (specifier, context, nextResolve) => resolveHook(specifier, context, nextResolve),
    load: (url, context, nextLoad) => loadHook(url, context, nextLoad, externs),
  };
}

/**
 * A compile refusal: `message` carries the file and the compiler's own
 * formatted diagnostics. The stack is the record itself — the diagnostic IS
 * the location information, and Node prints one clean block instead of
 * walking loader internals.
 */
export class RhoModuleError extends Error {
  /** The refusal's stable code, for tests and tooling; never an ERR_ name. */
  code = "RHO_COMPILE_ERROR";
  constructor(message: string) {
    super(message);
    this.name = "RhoModuleError";
    this.stack = `${this.name}: ${message}`;
  }
}

/** The absolute file a hook URL names, when it names a .rho file. */
function rhoFileOf(url: string | undefined): string | null {
  if (url === undefined || !url.startsWith("file:")) return null;
  let file: string;
  try {
    file = fileURLToPath(url);
  } catch {
    return null;
  }
  return file.endsWith(".rho") ? file : null;
}

/**
 * The resolve hook: a specifier whose target is a .rho file resolves through
 * Node's own law (relative against the parent, bare through node_modules) —
 * the hook only confirms the answer and takes the chain over. Everything
 * else passes through untouched.
 */
function resolveHook(
  specifier: string,
  context: ResolveHookContext,
  nextResolve: (specifier: string, context?: Partial<ResolveHookContext>) => ResolveFnOutput,
): ResolveFnOutput {
  const resolved = nextResolve(specifier, context);
  if (rhoFileOf(resolved.url) !== null) {
    return { url: resolved.url, shortCircuit: true };
  }
  return resolved;
}

/**
 * The load hook: compile the .rho file and serve the generated glue module.
 * A compile failure is a `RhoModuleError` whose message is the compiler's
 * formatted diagnostics; a program whose externs have no configured host is
 * refused by name, naming the remedy — never a half-instantiated module.
 */
function loadHook(
  url: string,
  context: LoadHookContext,
  nextLoad: (url: string, context?: Partial<LoadHookContext>) => LoadFnOutput,
  externs: string | undefined,
): LoadFnOutput {
  const file = rhoFileOf(url);
  if (file === null) return nextLoad(url, context);

  const moduleName = path.basename(file, ".rho");
  let source: string;
  try {
    source = readFileSync(file, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new RhoModuleError(`failed to read '${file}': ${msg}`);
  }
  let projectOptions;
  let web;
  try {
    ({ projectOptions, web } = rhoProjectOptionsForFile(file));
  } catch (err) {
    // A bad rho.toml above the file is an import failure too — the
    // manifest's message is already user-facing, with the path and line.
    if (err instanceof ManifestError) throw new RhoModuleError(err.message);
    throw err;
  }

  const project = compileProject(source, {
    path: file,
    resolve: rhoDiskResolver(),
    ...projectOptions,
  });
  if (!project.result.ok || project.result.wasm === undefined) {
    throw new RhoModuleError(rhoDiagnosticsMessage(file, project.result.diagnostics, project.modules));
  }

  let js: string;
  try {
    const { declaredImports, hasMain, methods } = rhoModuleSurface(project.result.wasm, file, externs !== undefined);
    js = embedGlueModule(project.result.wasm, declaredImports, {
      moduleName,
      hasMain,
      methods,
      ...(web.views !== undefined ? { views: web.views } : {}),
      ...(web.chars !== undefined ? { chars: web.chars } : {}),
      ...(externs !== undefined ? { externsSpecifier: externs } : {}),
      header: generatedHeader(file),
    });
  } catch (err) {
    // An externs refusal or a rho_abi-less module: an import failure with
    // the refusal's message, never a half-bound boundary.
    if (err instanceof RhoEmbedError) throw new RhoModuleError(err.message);
    throw err;
  }
  return { format: "module", source: js, shortCircuit: true };
}

/** The header every generated module starts with: the package, the source, the law. */
function generatedHeader(file: string): string {
  return [
    `// Generated by @play-rho/register from ${file} — do not edit.`,
    `// Compile-on-import through Node's module hooks; the project's rho.toml`,
    `// (when one sits above the source) shaped the build.`,
  ].join("\n");
}
