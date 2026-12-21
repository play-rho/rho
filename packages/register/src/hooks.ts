/**
 * The module hooks of @play-rho/register, in the synchronous shape
 * `module.registerHooks` takes: a resolve hook that confirms `.rho`
 * specifiers, and a load hook that compiles the file with
 * @play-rho/compiler and serves generated ES-module glue in its place.
 *
 * The compile pipeline and the embedding live in @play-rho/cli's shared
 * loader surface (`rhoHostContextForFile`, `rhoModuleSurface`,
 * `embedGlueModule`) — the same machinery the esbuild plugin rides, and the
 * glue is the `rho build --web` glue (`generateGlue`) with `main` injected
 * and the whole module object as the default export. The wasm rides the
 * generated source as base64 — a loader module has no file beside it to
 * read — and the write shim lands program output on stdout/stderr.
 *
 * Project handling follows the CLI's law at the imported file: a `rho.toml`
 * found above it supplies the mode-resolved `[build]` emit options (the
 * mode-mapped `[profiles.<mode>]` table layered over it), the `[web]` glue
 * configuration and the `[dependencies]` scope graph; without one the file
 * compiles as a single-file program with the builtin `std` dependency, so
 * `import "std/json";` works the same way it does under `rho run`. The
 * host's mode decides debug (item 53): the register keys on NODE_ENV
 * ("production" → release, "development" → dev; unset — this is a run path —
 * dev, the signal says so), with `rhoRegister({ mode })` and
 * `rhoRegister({ debug })` overriding. A release build with debug on warns;
 * strict (`rhoRegister({ strict: true })` or `RHO_STRICT=1`) refuses the
 * load. Every automatic decision logs its mode, its signal and its profile,
 * once, on the first `.rho` load. What debug carries: a debug build's glue
 * renders the trap record and the shadow call stack under a runtime error.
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
  embedGlueModule,
  lineStartsOf,
  refusingStdResolver,
  rhoDiskResolver,
  rhoDiagnosticsMessage,
  rhoHostContextForFile,
  rhoModuleSurface,
  RhoEmbedError,
} from "@play-rho/cli/embed";
import type { HostLogLine, ModeDecision } from "@play-rho/cli/hostmode";
import { formatHostLine, nodeEnvMode } from "@play-rho/cli/hostmode";
import { ManifestError } from "@play-rho/cli/manifest";
import { ProfileError } from "@play-rho/cli/profiles";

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
  /**
   * The `rho.toml` every compile runs with: a path (relative to the working
   * directory, absolute passes through) pins one manifest; `null` removes
   * the manifest walk. Default: the walk up from each imported file.
   */
  config?: string | null;
  /**
   * The mode every compile runs under, overriding the detection: "dev" or
   * "release" ("auto", the default, detects). The mode maps the manifest's
   * `[profiles.dev]` / `[profiles.release]` table over `[build]` and turns
   * the warning law's release/dev lines; see the module doc comment.
   */
  mode?: "dev" | "release" | "auto";
  /**
   * The debug build for every compile (true: the overflow traps and the
   * shadow call stack; "full": the instrumented debugger build, which a
   * debugger requests — never a mode — and which warns here; false:
   * explicit off). When spelled it beats the manifest and every
   * `[profiles.<mode>]` layer — item 53's precedence, explicit option first.
   */
  debug?: boolean | "full";
  /**
   * The std dependency: `true` (the default) registers the builtin — the
   * npm-installed `@play-rho/std` above the project wins over the std the
   * CLI package bundles, and an explicit `[dependencies] std = …` manifest
   * entry wins over both. `false` removes the builtin AND refuses `import
   * "std/…"` with an error naming the setting.
   */
  std?: boolean;
  /**
   * The wasm feature tiers the compiles declare (the compiler's
   * `build.features` spelling): an omitted tier is rejected at its use
   * sites over the manifest's `[build] features`, like a CLI flag. Absent,
   * the manifest's list (or the compiler's default) stands.
   */
  features?: string[];
  /**
   * Build-time constant overrides, applied to every compile the hooks
   * run — the same seam the bundler plugins' `define` and the CLI's
   * `--set` spell, layered OVER the manifest's `[build.define]` per key.
   * Each value is the raw text the compiler parses against the constant's
   * declared type at compile time (E0232 on a mismatch, W0214 for a name
   * nothing declares); the defines are identity inputs, so two runs of one
   * source with the same table compile byte-identical modules.
   */
  define?: Record<string, string>;
  /**
   * Escalates the warning law to errors: a release build with debug (or
   * alloc-log, or coverage) on refuses the load instead of warning.
   * `RHO_STRICT=1` spells the same demand in the environment.
   */
  strict?: boolean;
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
 * same law every rho tool applies to its config. The removed spellings are
 * refused with their cure named (stdRoot died with item 53's option shrink).
 */
export function makeHooks(options: RegisterOptions = {}): RhoHooks {
  if (typeof options !== "object" || options === null) {
    throw new Error(`rhoRegister options must be an object, found ${typeof options}`);
  }
  for (const key of Object.keys(options)) {
    if (key === "stdRoot") {
      throw new Error(
        "unknown rhoRegister option 'stdRoot' — removed: std is the @play-rho/std dependency (overridden by a path " +
          "dependency in rho.toml); pass rhoRegister({ std: false }) to compile without std",
      );
    }
    if (!["externs", "config", "mode", "debug", "std", "features", "define", "strict"].includes(key)) {
      throw new Error(
        `unknown rhoRegister option '${key}' — known keys: externs, config, mode, debug, std, features, define, strict`,
      );
    }
  }
  if (options.externs !== undefined && typeof options.externs !== "string") {
    throw new Error("rhoRegister option 'externs' must be a module specifier string");
  }
  if (options.mode !== undefined && options.mode !== "auto" && options.mode !== "dev" && options.mode !== "release") {
    throw new Error(`rhoRegister option 'mode' must be "dev", "release" or "auto", found ${JSON.stringify(options.mode)}`);
  }
  if (
    options.debug !== undefined &&
    options.debug !== true &&
    options.debug !== false &&
    options.debug !== "full"
  ) {
    throw new Error(`rhoRegister option 'debug' must be true, false or "full", found ${JSON.stringify(options.debug)}`);
  }
  if (options.std !== undefined && typeof options.std !== "boolean") {
    throw new Error(`rhoRegister option 'std' must be true or false, found ${JSON.stringify(options.std)}`);
  }
  if (options.define !== undefined) {
    if (typeof options.define !== "object" || options.define === null || Array.isArray(options.define)) {
      throw new Error(`rhoRegister option 'define' must be an object of NAME: value-string pairs, found ${typeof options.define}`);
    }
    for (const [name, value] of Object.entries(options.define)) {
      if (typeof value !== "string") {
        throw new Error(
          `rhoRegister option 'define' values must be strings — the raw text the compiler parses against the constant's declared type ('${name}' carries ${typeof value})`,
        );
      }
    }
  }
  return {
    resolve: (specifier, context, nextResolve) => resolveHook(specifier, context, nextResolve),
    load: (url, context, nextLoad) => loadHook(url, context, nextLoad, options),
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

/** The MODE, decided once per options object (item 53's detection law). */
function decideMode(options: RegisterOptions): ModeDecision {
  const detected = nodeEnvMode(process.env.NODE_ENV, {
    mode: "dev",
    signal: "NODE_ENV unset (run default)",
  });
  if (options.mode !== undefined && options.mode !== "auto") {
    return { mode: options.mode, signal: `rhoRegister({ mode: "${options.mode}" })` };
  }
  return detected;
}

/**
 * The load hook: compile the .rho file and serve the generated glue module.
 * A compile failure is a `RhoModuleError` whose message is the compiler's
 * formatted diagnostics; a program whose externs have no configured host is
 * refused by name, naming the remedy — never a half-instantiated module.
 * The host's decision lines print once, on the first `.rho` load.
 */
function loadHook(
  url: string,
  context: LoadHookContext,
  nextLoad: (url: string, context?: Partial<LoadHookContext>) => LoadFnOutput,
  options: RegisterOptions,
): LoadFnOutput {
  const file = rhoFileOf(url);
  if (file === null) return nextLoad(url, context);

  // The decision lines print once per registration — the first load speaks
  // for the whole process, its mode, its signal and its profile.
  let printed = false;
  const printDecision = (lines: HostLogLine[]): void => {
    if (printed) return;
    printed = true;
    for (const line of lines) {
      if (line.level === "error") throw new RhoModuleError(line.text);
      console.error(formatHostLine(line));
    }
  };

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
    const modeDecision = decideMode(options);
    const hostContext = rhoHostContextForFile(file, {
      host: "register",
      modeDecision,
      ...(options.config !== undefined ? { config: options.config } : {}),
      ...(options.debug !== undefined ? { debug: options.debug } : {}),
      ...(options.std !== undefined ? { std: options.std } : {}),
      stdSetting: "rhoRegister({ std: false })",
      alwaysLogDecision: true,
      ...(options.features !== undefined ? { features: options.features } : {}),
      ...(options.define !== undefined ? { define: options.define } : {}),
      ...(options.strict !== undefined ? { strict: options.strict } : {}),
    });
    printDecision(hostContext.lines);
    projectOptions = hostContext.projectOptions;
    web = hostContext.web;
    const disk = rhoDiskResolver();
    const project = compileProject(source, {
      path: file,
      // std: false refuses a std import naming the setting, before the
      // compiler can report a bare unresolved import — the host's own
      // option spelling, or the manifest's `[dependencies] std = false`
      // key when the manifest removed std.
      resolve:
        options.std === false || hostContext.stdRefusal !== undefined
          ? refusingStdResolver(hostContext.stdRefusal ?? "rhoRegister({ std: false })", disk)
          : disk,
      ...projectOptions,
    });
    if (!project.result.ok || project.result.wasm === undefined) {
      throw new RhoModuleError(rhoDiagnosticsMessage(file, project.result.diagnostics, project.modules));
    }
    const { declaredImports, hasMain, methods } = rhoModuleSurface(
      project.result.wasm,
      file,
      options.externs !== undefined,
    );
    // What debug carries (item 53): a debug build's glue renders the trap
    // record and the shadow call stack under a runtime error. The register
    // is a Node host — no page-unload leak report rides it.
    const debug = hostContext.debugCarry
      ? {
          modules: project.modules.map((module) => ({
            name: module.path,
            base: module.base,
            lines: lineStartsOf(module.source),
          })),
        }
      : undefined;
    const js = embedGlueModule(project.result.wasm, declaredImports, {
      moduleName,
      hasMain,
      methods,
      ...(web.views !== undefined ? { views: web.views } : {}),
      ...(web.chars !== undefined ? { chars: web.chars } : {}),
      ...(options.externs !== undefined ? { externsSpecifier: options.externs } : {}),
      ...(debug !== undefined ? { debug } : {}),
      header: generatedHeader(file),
    });
    return { format: "module", source: js, shortCircuit: true };
  } catch (err) {
    // A bad rho.toml above the file, a profile that conflicts with [build],
    // an externs refusal or a rho_abi-less module: an import failure with
    // the refusal's message, never a half-bound boundary.
    if (
      err instanceof ManifestError ||
      err instanceof ProfileError ||
      err instanceof RhoEmbedError ||
      err instanceof RhoModuleError
    ) {
      throw err instanceof RhoModuleError ? err : new RhoModuleError(err.message);
    }
    throw err;
  }
}

/** The header every generated module starts with: the package, the source, the law. */
function generatedHeader(file: string): string {
  return [
    `// Generated by @play-rho/register from ${file} — do not edit.`,
    `// Compile-on-import through Node's module hooks; the project's rho.toml`,
    `// (when one sits above the source) shaped the build.`,
  ].join("\n");
}
