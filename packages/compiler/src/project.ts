/**
 * Multi-file project driver for rho (`import "vector.rho";`).
 *
 * The law, as implemented here:
 * - An import is `import "vector.rho";` at the top level of a file. The path
 *   resolves relative to the importing file's directory; the module's NAME is
 *   the file's stem, or the alias the import spells (`import "std/json" as
 *   j;` names it `j` in this file). A name must be a usable identifier (not
 *   a keyword, not `Option`/`Result`, which would hijack built-in `.`
 *   paths), and an alias must not collide with a top-level item of its file.
 * - Module names live PER FILE: the same name can bind differently in
 *   different files, two files with the same stem import side by side (under
 *   aliases when one file wants both), and two imports of ONE file that land
 *   on the same name are a compile error naming both lines and the `as` fix.
 *   Internally each loaded file still carries one project-wide unique name
 *   (the stem, disambiguated with a `$N` suffix when distinct files share
 *   it) — the merged program's mangled item names are built from it, so the
 *   flattening below stays collision-free.
 * - Every imported item is used QUALIFIED: `vector.Item` for types/enums/
 *   traits/structs, `vector.fn_name(...)` for functions. There is no flat
 *   re-export, and transitive imports are not re-exported either — each file
 *   imports what it uses.
 * - Cycles are a compile error naming the chain (`circular import: a -> b -> a`).
 * - The same resolved file imported twice (through any spellings, aliased
 *   or not) normalizes to one module.
 * - Modules are checked as one merged program; every diagnostic carries
 *   composite-source spans plus the `file` it belongs to.
 * - The ROOT file owns `main`; a module defining `main` is a diagnostic and
 *   its `main` is dropped.
 * - Generic instantiation works across module boundaries: a generic declared
 *   in a module monomorphizes per use site exactly like a local one.
 *
 * Path dependencies (`[dependencies]` in rho.toml, resolved by the host and
 * handed in as `options.scopes`):
 * - A dependency maps a NAME to a root directory: `geom = "vendor/geom"`. An
 *   import whose first path segment names a dependency routes into it:
 *   `import "geom/vec.rho";` resolves the rest of the path under that root.
 *   The name is explicit in the import; a bare `import "vec.rho";` never
 *   reaches into a dependency.
 * - Candidates are tried in law order: the importing file's directory first,
 *   then the named dependency's root, and at each location the exact path
 *   first, then the path with `.rho` appended (for an import that does not
 *   already end in `.rho`). An import must resolve to EXACTLY ONE file —
 *   when several candidates answer, that is a compile error naming them all.
 * - The toolchain's standard library is an ordinary dependency named `std`:
 *   every host (CLI, LSP, playground host, site) registers a builtin
 *   dependency `std` whose root is the toolchain's std directory, so
 *   `import "std/json";` resolves there. A project may override it by
 *   declaring its own `[dependencies] std = …`; an explicit manifest entry
 *   wins and the builtin steps aside. The compiler itself has no opinion
 *   about the name — routing is the same first-segment law as any
 *   dependency, and a host that registers nothing sees no std route.
 * - Each project's dependency table applies only to its own files: a file
 *   inside a dependency routes imports against THAT dependency's own table
 *   (its rho.toml [dependencies], walked by the host), never the root's.
 *   Module names are per file (the stem, or the import's alias), so two
 *   dependencies can both ship a `vec.rho` — a file wanting both spells two
 *   aliases; a file binding the same name to two different files is the
 *   collision error below.
 * - Dependencies live strictly inside their declaring project, so a
 *   dependency graph cannot cycle; the remaining cycles are import cycles,
 *   and the circular-import diagnosis covers those across boundaries too.
 *
 * Implementation shape: the modules are flattened into ONE `Module` AST.
 * Every top-level item of module `m` is renamed to `m.Name`; references
 * inside `m` to its own items are rewritten to the mangled form, and
 * qualified references `m.Name` written in other files already carry that
 * form once their `.` segments are joined. Because imported items exist only
 * under mangled names, an unqualified reference can never reach another
 * module's item: nothing is re-exported, implicitly or otherwise. The
 * downstream stages (checker, lower, rc, emit) see a single flat module and
 * stay unchanged apart from module-aware unqualified variant resolution.
 *
 * Pure TypeScript with zero Node-only dependencies for browser compatibility:
 * path handling is lexical string work on display names; reading files from
 * disk is the resolver callback's job (CLI / LSP provide it).
 */

import {
  BlockExpr,
  DestructurePattern,
  Expr,
  FnDecl,
  ImplDecl,
  ImportDecl,
  Item,
  Module,
  Pattern,
  Stmt,
  StructLitExpr,
  TraitDecl,
  TypeExpr,
} from "./ast.js";
import { checkModule, CheckResult } from "./checker.js";
import { lintModule, lintVoiceFor, redundantCastLints, unwrapOrLints, type LintOptions } from "./lints.js";
import { parse } from "./parser.js";
import type { EmitOptions } from "./wasm/emit.js";
import { simdSurfaceEnabled } from "./features.js";
import { attributesSelect, enabledFeatures, firstFailingCfg } from "./capabilities.js";
import { Diagnostic, Span, makeError, makeWarning } from "./span.js";

/** How a compile call resolves imports. Absent `resolve` keeps single-file behavior. */
export interface ProjectOptions {
  /**
   * Display path of the root file (as the caller knows it, relative or
   * absolute). Used for diagnostics naming and as the `importingFile` given
   * for the root file's imports. Optional for in-memory compilation.
   */
  path?: string;
  /**
   * The path recorded in the module's trap source-name region (see
   * TRAP_SOURCE_NAME in ir.ts), when it should differ from the display path:
   * a caller whose display path varies with the working directory (manifest
   * commands printing paths relative to the caller) passes a stable identity
   * here so the emitted module stays byte-identical across invocations.
   * Defaults to `path`.
   */
  modulePath?: string;
  /**
   * Resolve one import candidate to the file's source text, or null when the
   * file cannot be read. `path` is the candidate path: the import as written
   * (`"vector.rho"`, `"std/json"`) for a candidate under the importing file's
   * directory — the host resolves it against that directory — or the lexically
   * joined dependency candidate path (a rooted display path, resolvable
   * without the importing file's directory) for a candidate under a
   * dependency root; `importingFile` is the display path of the file
   * containing the import.
   */
  resolve?: (path: string, importingFile: string) => string | null;
  /** Observe each import encountered: the importing file and the path as written. */
  onPath?: (importingFile: string, path: string) => void;
  /**
   * The project's dependency scopes, as resolved from the rho.toml manifests
   * by the host (the CLI and the LSP read and validate them; this driver only
   * routes with the result). Index 0 is the root project whose manifest
   * directory owns the compiled sources; each further scope is a dependency
   * that declares its own rho.toml, or an un-manifested dependency directory.
   * A file's scope is the deepest scope whose directory prefixes its display
   * path, and that scope's table — never another project's — routes the
   * file's `name/…` imports. Absent: every import resolves against the
   * importing file's directory only, exactly as before.
   */
  scopes?: ProjectScope[];
  /**
   * The units each dependency offers, as the host enumerated them: keyed by
   * the dependency's route name (`"std"` included), the `.rho` stems directly
   * under its root. A qualified reference whose first segment names no module
   * in scope consults this table so the diagnostic can say the unit exists —
   * "unknown name 'text' — std/text exists but is not imported; add
   * 'import \"std/text\";'" instead of the bare "unknown enum 'text'" a
   * forgotten `import "std/text";` produces today. Absent (the in-memory
   * API's default): no unit is known, and the plain unknown-name wording
   * stands — a typo never gets a false hint.
   */
  dependencyUnits?: ReadonlyMap<string, readonly string[]>;
  /**
   * Internal switch for the self-tail-recursion IR pass (default on). Test
   * code passes false to compile the plain recursive form for comparison.
   */
  tailCallOpt?: boolean;
  /**
   * Build-time emit options (see EmitOptions): the OOM reporting mode and
   * the linear-memory shape (initial pages, maximum, fixed-size mode), the
   * feature gates (the SIMD builtin surface), plus the module name and
   * compiler version the custom sections record. Absent means the defaults:
   * OOM through the trap record, 1 initial page, no maximum, SIMD available.
   */
  build?: EmitOptions;
  /**
   * The lint voice (see LintOptions): which modules the documentation and
   * style lints run over. `rho lint` names its per-file targets; the LSP
   * names the open buffer; a std-unit root carries the doc lints by itself.
   * Absent: no lint voice — `rho check` and `rho build` report exactly the
   * warnings they always did.
   */
  lints?: LintOptions;
}

/** One import declaration as recorded while loading its file. */
export interface ProjectImportInfo {
  /** The import path exactly as written. */
  path: string;
  /** Span of the whole import declaration, in composite-source coordinates. */
  span: Span;
  /**
   * The name the import binds in its file: the alias when one is spelled,
   * else the path's stem. This is the name qualified references in the
   * importing file are written against (`j.parse`).
   */
  name: string;
  /** The alias as written (`j` of `import "std/json" as j;`), when spelled. */
  alias?: string;
  /** The loaded module's name when the import resolved and bound. */
  module?: string;
}

/** One loaded file of the project, root first in load order. */
export interface ProjectModuleInfo {
  /**
   * The module's internal name: the file's stem, kept unique project-wide
   * with a `$N` suffix when distinct files share a stem. It prefixes the
   * merged program's mangled item names (`vector.Item`) — the root file's
   * own items stay unqualified. The name an importing FILE writes is its
   * own binding (the import's alias or the stem); see ProjectImportInfo.
   */
  name: string;
  /** The file's stem — the default module name an import of this file binds. */
  stem: string;
  /** Display path: the root path as given, or the lexically joined import path. */
  path: string;
  /** Offset of this file's first character inside the composite source. */
  base: number;
  source: string;
  imports: ProjectImportInfo[];
  /**
   * Span (root-file coordinates) of the root-level import that pulled in this
   * module, directly or transitively; the root itself has none. Editors use
   * it to surface a nested module's diagnostics on an import line.
   */
  rootImportSpan?: Span;
  /** The parsed (span-shifted) AST of this file, as it enters the merge. */
  ast: Module;
}

/**
 * One entry of a rho.toml `[dependencies]` table: a dependency NAME (the
 * leading import path segment that routes into it) and the display path of
 * its root directory, resolved against the declaring manifest's directory by
 * the host.
 */
export interface ProjectDependency {
  name: string;
  root: string;
  /**
   * True for the dependency a HOST auto-registers rather than the project
   * declaring (the toolchain's builtin `std`). It resolves imports exactly
   * like any dependency; suggestion engines skip it, because it is present
   * in every project and its generic names (normalize, trim, sort, ...)
   * would permanently refuse one-answer quickfixes for the project's own
   * dependencies. A project declaring its own `std` replaces the builtin
   * (withBuiltinStd never double-adds) and keeps full participation.
   */
  builtin?: boolean;
}

/**
 * One project of the dependency graph: a manifest directory and its
 * `[dependencies]` table in manifest order. The root project comes first in
 * `ProjectOptions.scopes`; each dependency that declares its own rho.toml
 * contributes the next, so a file inside a dependency routes imports against
 * its own table, never the root's.
 */
export interface ProjectScope {
  /** Display path of the project directory (the manifest's directory). */
  dir: string;
  dependencies: ProjectDependency[];
}

export interface ProjectCheck {
  ok: boolean;
  /** Diagnostics over the composite source; each carries `file` when known. */
  diagnostics: Diagnostic[];
  /** The merged, flattened module the checker ran on. */
  module: Module;
  /** The root file's own parsed module (unshifted spans). */
  rootModule: Module;
  /** Root source, then each imported file after a newline, in load order. */
  composite: string;
  /** Loaded modules in load order; index 0 is the root file. */
  modules: ProjectModuleInfo[];
  /** The underlying checker result over the merged module. */
  check: CheckResult;
}

const MODULE_EXT = ".rho";

/** Keywords: a module stem must not be one, or `stem.item` cannot parse. */
const KEYWORD_MODULE_NAMES = new Set([
  "fn", "let", "mut", "struct", "enum", "match", "if", "else", "while",
  "return", "break", "continue", "true", "false", "pub", "import", "trait",
  "impl", "for", "as", "self",
]);

/**
 * Module names that would hijack built-in `.` paths. Stems face the whole
 * set (a file named `as.rho` cannot bind a nameable module); aliases face it
 * too, though the parser already refuses the keyword spellings — the
 * identifier expectation after `as` cannot accept an `As`/`Fn`/… token.
 */
const RESERVED_MODULE_NAMES = new Set([...KEYWORD_MODULE_NAMES, "Option", "Result"]);

function isValidModuleName(name: string): boolean {
  if (name.length === 0) return false;
  const first = name[0]!;
  const startOk =
    (first >= "A" && first <= "Z") || (first >= "a" && first <= "z") || first === "_";
  if (!startOk) return false;
  for (const ch of name) {
    if (
      !((ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "_" || (ch >= "0" && ch <= "9"))
    ) {
      return false;
    }
  }
  return true;
}

/** The module name for an import path: the file's stem. */
function stemOf(path: string): string {
  const base = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  return base.endsWith(MODULE_EXT) ? base.slice(0, -MODULE_EXT.length) : base;
}

/** Lexical dirname of a display path ("" when there is no directory part). */
function dirOf(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut === -1 ? "" : path.slice(0, cut);
}

/** Lexically join a directory and an import path into a display path. */
function joinDisplay(dir: string, path: string): string {
  const raw = `${dir.length > 0 ? `${dir}/` : ""}${path}`;
  const absolute = raw.startsWith("/");
  const out: string[] = [];
  for (const part of raw.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") {
        out.pop();
      } else if (!absolute) {
        out.push("..");
      }
      continue;
    }
    out.push(part);
  }
  return (absolute ? "/" : "") + out.join("/");
}

/**
 * Deep-clone a value, shifting every `{ start, end }` span by `base`.
 * AST nodes are plain data, so a structural copy is exact.
 */
function shiftSpans<T>(value: T, base: number): T {
  if (Array.isArray(value)) {
    return value.map((item) => shiftSpans(item, base)) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(source)) {
      out[k] = shiftSpans(v, base);
    }
    if (typeof out.start === "number" && typeof out.end === "number") {
      out.start = (out.start as number) + base;
      out.end = (out.end as number) + base;
    }
    return out as unknown as T;
  }
  return value;
}

function shiftDiagnostic(diag: Diagnostic, base: number): Diagnostic {
  return { ...diag, start: diag.start + base, end: diag.end + base };
}

function errorAt(diags: Diagnostic[], message: string, span: Span, code = "E0210"): void {
  diags.push(makeError(message, span, code));
}

function warnAt(diags: Diagnostic[], message: string, span: Span, code?: string): void {
  diags.push(makeWarning(message, span, code));
}

// ----------------------------------------------------------------------
// Loading: resolve imports, detect cycles, shift spans
// ----------------------------------------------------------------------

interface LoaderState {
  options: ProjectOptions;
  order: ProjectModuleInfo[];
  /** Loaded files by resolved display path — the module identity law. */
  byPath: Map<string, ProjectModuleInfo>;
  /** Internal names already handed out, for the `$N` disambiguation. */
  usedNames: Set<string>;
  /** Per-module name sets for the rewriter, parallel to `order`. */
  scopes: Map<ProjectModuleInfo, ModuleScope>;
  /** Modules whose load is still in progress (the DFS stack), for cycles. */
  stack: string[];
  diagnostics: Diagnostic[];
  /**
   * The dependency scopes with display paths normalized (forward slashes, no
   * trailing slash); index 0 is the root project. Empty when no scopes were
   * given: every import then resolves against the importing file's directory.
   */
  projectScopes: ProjectScope[];
  /**
   * The build's enabled feature set (the `[build].features` list, the
   * deprecated `simd` alias folded; the default surface when the build
   * spells neither). The selection law reads it: `#[cfg]` attributes select
   * against it, `#![requires]` module contracts check against it.
   */
  features: readonly string[];
  /**
   * The `#[cfg]`-dropped names, keyed by the merged name a use spells (the
   * module prefix applied) -> the variant spelling that names the drop. The
   * checker's unknown-name diagnostics consult it so a use of a dropped
   * name is the ordinary undefined-name error naming the variant.
   */
  cfgDropped: Map<string, string>;
}

/**
 * Normalize a scope display path for prefix matching: forward slashes (the
 * driver's display-path separator), no trailing slash.
 */
function normalizeScopeDir(dir: string): string {
  const slashed = dir.split("\\").join("/");
  return slashed.length > 1 && slashed.endsWith("/") ? slashed.slice(0, -1) : slashed;
}

/**
 * The scope whose directory prefixes `displayPath` deepest — the project the
 * file belongs to, whose own `[dependencies]` table routes its imports. The
 * root scope answers anything else (the compiled sources hang off it).
 */
function scopeOfDisplay(scopes: ProjectScope[], displayPath: string): ProjectScope | undefined {
  let best: ProjectScope | undefined;
  let bestLen = -1;
  for (const scope of scopes) {
    const dir = scope.dir;
    if (displayPath === dir || displayPath.startsWith(`${dir}/`)) {
      if (dir.length > bestLen) {
        best = scope;
        bestLen = dir.length;
      }
    }
  }
  return best ?? scopes[0];
}

/**
 * The dependency an import's first path segment names in its scope's table
 * (manifest order decides when names could repeat — they cannot: TOML keys
 * are unique). Only a path with a directory part routes: a bare
 * `import "vec.rho";` never reaches into a dependency.
 */
function dependencyForImport(
  scope: ProjectScope | undefined,
  importPath: string,
): ProjectDependency | undefined {
  const cut = importPath.indexOf("/");
  if (cut <= 0) return undefined;
  const head = importPath.slice(0, cut);
  return scope?.dependencies.find((dep) => dep.name === head);
}

function loadModules(source: string, options: ProjectOptions): LoaderState {
  const state: LoaderState = {
    options,
    order: [],
    byPath: new Map(),
    usedNames: new Set(),
    scopes: new Map(),
    stack: [],
    diagnostics: [],
    projectScopes: (options.scopes ?? []).map((scope) => ({
      dir: normalizeScopeDir(scope.dir),
      dependencies: scope.dependencies.map((dep) => ({
        name: dep.name,
        root: normalizeScopeDir(dep.root),
      })),
    })),
    features: enabledFeatures(options.build),
    cfgDropped: new Map<string, string>(),
  };

  // The root file's stem keeps it reachable in cycle detection (a file
  // importing the root's path re-enters it), but the root's items are
  // always unqualified: `prefix` below stays "" for the root.
  const rootStem = options.path !== undefined ? stemOf(options.path) : "";
  loadOne(state, rootStem, options.path ?? "<root>", source, undefined, 0, undefined, true);
  return state;
}

/**
 * The unique internal name for a loaded file: its stem, or the stem with a
 * `$N` suffix when a DIFFERENT file already took the plain stem. `$` cannot
 * appear in a rho identifier (stems and aliases are identifier text), so the
 * suffixed name can never collide with a user-written module binding.
 */
function internalNameFor(state: LoaderState, stem: string): string {
  if (!state.usedNames.has(stem)) return stem;
  let n = 2;
  while (state.usedNames.has(`${stem}$${n}`)) n++;
  return `${stem}$${n}`;
}

function loadOne(
  state: LoaderState,
  stem: string,
  displayPath: string,
  source: string,
  /** The import declaration that pulled this file in (composite coordinates). */
  viaImport: ImportDecl | undefined,
  base: number,
  rootImportSpan: Span | undefined,
  isRoot = false,
): void {
  // Module identity is the resolved file: the same display path loaded twice
  // is one module, whatever the spellings or aliases of the imports that
  // reached it.
  const existing = state.byPath.get(displayPath);
  if (existing !== undefined) {
    const span = viaImport?.span ?? { start: base, end: base + source.length };
    const chainIndex = state.stack.indexOf(existing.name);
    if (chainIndex !== -1) {
      // An ancestor of the same file: a cycle through the current chain.
      const chain = [...state.stack.slice(chainIndex), existing.name].join(" -> ");
      errorAt(state.diagnostics, `circular import: ${chain}`, span);
    }
    // Off the stack: a repeat import of the same file — one module, bound
    // again under whatever name this import spells. Nothing to load.
    return;
  }

  const parsed = parse(source);
  for (const diag of parsed.diagnostics) {
    state.diagnostics.push(shiftDiagnostic(diag, base));
  }

  // Cloning shifts every span of this file into composite coordinates. The
  // root (base 0) keeps its own nodes so the returned rootModule and the
  // checker's per-node maps address the same objects for the root file.
  const ast: Module = base === 0 ? parsed.module : shiftSpans(parsed.module, base);

  const name = internalNameFor(state, stem);
  state.usedNames.add(name);
  const info: ProjectModuleInfo = {
    name,
    stem,
    path: displayPath,
    base,
    source,
    imports: [],
    ast,
  };
  if (rootImportSpan !== undefined) info.rootImportSpan = rootImportSpan;
  state.byPath.set(displayPath, info);
  state.order.push(info);
  state.stack.push(name);

  const scope: ModuleScope = {
    name,
    prefix: isRoot || name === "" ? "" : `${name}.`,
    imports: new Map(),
    types: new Set(),
    fns: new Set(),
    consts: new Set(),
    traits: new Set(),
    allModuleNames: new Set(), // filled once the whole project is loaded
    failedImports: new Set(),
  };
  state.scopes.set(info, scope);

  // This file's own top-level names, for the reference rewriter — and the
  // set an import alias must not collide with.
  for (const item of ast.items) {
    if (item.kind === "StructDecl" || item.kind === "EnumDecl") scope.types.add(item.name);
    else if (item.kind === "FnDecl") scope.fns.add(item.name);
    else if (item.kind === "ExternDecl") scope.fns.add(item.name);
    else if (item.kind === "ConstDecl") scope.consts.add(item.name);
    else if (item.kind === "TraitDecl") scope.traits.add(item.name);
  }

  // A binding lands here once its import resolved: name -> module. The
  // collision law reads it: a second import binding the same name to a
  // DIFFERENT module is one error naming both lines and the `as` fix.
  const bound = new Map<string, { module: string; decl: ImportDecl }>();

  /** The 1-based line of a composite span inside THIS file's own source. */
  const lineOf = (span: Span): number =>
    source.slice(0, Math.max(0, Math.min(source.length, span.start - base))).split("\n").length;

  for (const item of ast.items) {
    if (item.kind !== "ImportDecl") continue;
    const decl = item;
    // The build's selection law: a cfg'd-out import never resolves, never
    // loads, and never binds — the module is not part of this build. The
    // binding's name joins the dropped table so a qualified use of one of
    // the module's names is the ordinary undefined-name error naming the
    // variant, not a forgotten-import guess.
    if (!attributesSelect(decl.attributes, state.features)) {
      const variant = firstFailingCfg(decl.attributes, state.features);
      if (variant !== undefined) state.cfgDropped.set(decl.alias ?? stemOf(decl.path), variant);
      continue;
    }
    // The name this import binds: the alias when spelled, else the stem.
    const localName = decl.alias ?? stemOf(decl.path);
    const importInfo: ProjectImportInfo = {
      path: decl.path,
      span: decl.span,
      name: localName,
      ...(decl.alias !== undefined ? { alias: decl.alias } : {}),
    };
    info.imports.push(importInfo);

    state.options.onPath?.(displayPath, decl.path);

    const invalid = validateImportPath(decl.path);
    if (invalid !== undefined) {
      errorAt(state.diagnostics, invalid, decl.span);
      continue;
    }

    // The name laws. Without an alias the stem is the module name and faces
    // the whole stem law (usable identifier, not reserved); with one, the
    // alias is the module name — the parser already refused keyword
    // spellings, the reservation set still applies, and the alias must not
    // collide with a top-level item of this file.
    if (decl.alias !== undefined) {
      if (RESERVED_MODULE_NAMES.has(decl.alias)) {
        errorAt(
          state.diagnostics,
          `import '${decl.path}': module alias '${decl.alias}' is reserved; choose another name`,
          decl.aliasSpan ?? decl.span,
        );
        scope.failedImports.add(localName);
        continue;
      }
      const itemKind = scope.types.has(decl.alias)
        ? "type"
        : scope.fns.has(decl.alias)
          ? "fn"
          : scope.consts.has(decl.alias)
            ? "const"
            : scope.traits.has(decl.alias)
              ? "trait"
              : undefined;
      if (itemKind !== undefined) {
        errorAt(
          state.diagnostics,
          `import '${decl.path}': alias '${decl.alias}' collides with a top-level ${itemKind} of this file; choose another name`,
          decl.aliasSpan ?? decl.span,
        );
        scope.failedImports.add(localName);
        continue;
      }
    } else {
      const moduleName = localName;
      if (!isValidModuleName(moduleName)) {
        errorAt(
          state.diagnostics,
          `import '${decl.path}': module names come from the file's stem, and '${moduleName}' is not a valid identifier; name the module with 'as' — for example import "${decl.path}" as vector`,
          decl.span,
        );
        scope.failedImports.add(localName);
        continue;
      }
      if (RESERVED_MODULE_NAMES.has(moduleName)) {
        errorAt(
          state.diagnostics,
          `import '${decl.path}': module name '${moduleName}' is reserved; rename the file`,
          decl.span,
        );
        scope.failedImports.add(localName);
        continue;
      }
      // One name, one meaning per file: with `.` the only separator, a name
      // bound as both a module and a type makes `X.item` ambiguous (a field
      // walk on the type vs the module's item). The import is where the
      // collision is reported; the alias is the fix.
      if (scope.types.has(moduleName) || scope.traits.has(moduleName)) {
        errorAt(
          state.diagnostics,
          `import '${decl.path}': module name '${moduleName}' collides with a top-level ${scope.types.has(moduleName) ? "type" : "trait"} of this file — a name cannot be both a module and a type; import it under an alias — for example import "${decl.path}" as ${moduleName}Mod`,
          decl.span,
        );
        scope.failedImports.add(localName);
        continue;
      }
    }

    // Candidate resolution. The candidates are, in law order: the importing
    // file's directory first (the unchanged law), then a dependency route
    // named by the first path segment, with the rest of the path under the
    // dependency's root; at each location the exact path answers first, then
    // the path with `.rho` appended (for an import that does not already end
    // in `.rho` — `import "std/json";` and `import "std/json.rho";` name the
    // same file). An import must resolve to exactly one file: when several
    // candidates answer, that is an ambiguity error naming them all.
    const resolve = state.options.resolve;
    const dep = dependencyForImport(scopeOfDisplay(state.projectScopes, displayPath), decl.path);
    /** One candidate: the display path it names and the source that answered. */
    const answers: Array<{ display: string; source: string }> = [];
    for (const candidate of importCandidates(decl.path)) {
      const localDisplay = joinDisplay(dirOf(displayPath), candidate);
      if (resolve !== undefined) {
        const source = resolve(candidate, displayPath);
        if (source !== null && source !== undefined) {
          answers.push({ display: localDisplay, source });
        }
      }
      if (dep === undefined) continue;
      const depDisplay = joinDisplay(dep.root, candidate.slice(dep.name.length + 1));
      // The dependency route and the local route name the same file when the
      // dependency's root IS the importing file's directory: ask once.
      if (resolve === undefined || depDisplay === localDisplay) continue;
      const depSource = resolve(depDisplay, displayPath);
      if (depSource !== null && depSource !== undefined) {
        answers.push({ display: depDisplay, source: depSource });
      }
    }

    if (answers.length > 1) {
      // Two answers read as the classic pair; more name every candidate that
      // answered, in law order.
      const named =
        answers.length === 2
          ? `both '${answers[0]!.display}' and '${answers[1]!.display}'`
          : answers.map((a) => `'${a.display}'`).join(", ");
      errorAt(
        state.diagnostics,
        `import '${decl.path}' is ambiguous: it resolves to ${named}; an import must resolve to exactly one file`,
        decl.span,
        "E0212",
      );
      scope.failedImports.add(localName);
      continue;
    }
    let childDisplay: string;
    let resolved: string;
    if (answers.length === 1) {
      childDisplay = answers[0]!.display;
      resolved = answers[0]!.source;
    } else {
      // Nothing answered: name the lookup law so the next step is obvious —
      // which spellings were tried, and where. A dependency named by the
      // path's first segment is worth mentioning by name — a missing file
      // under a declared dependency root is a common manifest-shaped mistake.
      // When no dependency answers to the leading segment at all, the hint
      // names the declaration law: `name/module` imports route only through
      // [dependencies], a path inside the project or an installed npm
      // package — the compiler never fetches one on its own.
      const where =
        dep !== undefined
          ? `imports resolve against the importing file's directory, then under dependency '${dep.name}' at '${dep.root}'`
          : decl.path.includes("/")
            ? `imports resolve against the importing file's directory; '${decl.path.slice(0, decl.path.indexOf("/"))}/...' routes only through [dependencies] — declare '${decl.path.slice(0, decl.path.indexOf("/"))}' with a path inside the project, or { npm = "..." } for an npm-installed package`
            : "imports resolve against the importing file's directory";
      errorAt(
        state.diagnostics,
        `cannot resolve import '${decl.path}'; tried '${importCandidates(
          decl.path,
        ).join("', '")}': ${where}`,
        decl.span,
        "E0211",
      );
      scope.failedImports.add(localName);
      continue;
    }

    loadOne(
      state,
      stemOf(childDisplay),
      childDisplay,
      resolved,
      decl,
      nextBase(state),
      rootImportSpan ?? decl.span,
    );
    const child = state.byPath.get(childDisplay);
    // loadOne may have rejected the child (a cycle); record the import as
    // resolved only when the file actually loaded.
    if (child === undefined) continue;

    // The collision law: two imports of this file binding the same name to
    // two DIFFERENT modules. One diagnostic, at the second import, naming
    // both lines and the `as` fix; the name stays bound to the first import
    // and joins failedImports, so every use through it stays silent instead
    // of cascading.
    const earlier = bound.get(localName);
    if (earlier !== undefined && earlier.module !== child.name) {
      errorAt(
        state.diagnostics,
        `two imports of this file both bind the module name '${localName}' (line ${lineOf(
          earlier.decl.span,
        )} and line ${lineOf(decl.span)}); module names are per file — rename one with 'as', for example import "${decl.path}" as ${localName}2;`,
        decl.span,
      );
      scope.failedImports.add(localName);
      continue;
    }
    scope.imports.set(localName, child.name);
    importInfo.module = child.name;
    if (earlier === undefined) bound.set(localName, { module: child.name, decl });
  }

  state.stack.pop();
}

/** The composite offset where the next loaded file's source will start. */
function nextBase(state: LoaderState): number {
  const last = state.order[state.order.length - 1];
  return last === undefined ? 0 : last.base + last.source.length + 1;
}

/**
 * The candidate paths one import spelling names, in law order: the exact
 * path first, then the path with `.rho` appended for an import that does not
 * already end in the extension. An import without the extension (`"std/json"`,
 * `"vector"`) therefore names the `.rho` file, and an import that spells the
 * extension (`"std/json.rho"`) keeps the single exact candidate it always had.
 */
function importCandidates(path: string): string[] {
  return path.endsWith(MODULE_EXT) ? [path] : [path, path + MODULE_EXT];
}

/**
 * Import-path validation shared by the driver: non-empty and relative. The
 * extension is not validated here — an import without `.rho` names the
 * `.rho` file through the candidate law above, and resolution (or the
 * cannot-resolve diagnosis) decides what a spelling answers.
 * Returns the diagnostic message, or undefined when the path is acceptable.
 */
function validateImportPath(path: string): string | undefined {
  if (path.length === 0) return "import path is empty";
  if (path.startsWith("/")) {
    return `import '${path}' must be a relative path (imports resolve against the importing file's directory)`;
  }
  return undefined;
}

/** Per-file names the rewriter needs: what this module defines and imports. */
interface ModuleScope {
  /** The module's internal name; "" for the root file. */
  name: string;
  /** The rename prefix: "" for the root, otherwise `${name}.`. */
  prefix: string;
  /**
   * This file's module bindings: the name its imports WRITE (alias or stem)
   * -> the loaded module's internal name. Per file by law — the same written
   * name binds differently in different files, and the rewriter resolves
   * every qualified head through THIS map.
   */
  imports: Map<string, string>;
  /** Top-level struct/enum names declared in this file (generic included). */
  types: Set<string>;
  /** Top-level function names declared in this file (generic included; externs too — they are module-scope functions). */
  fns: Set<string>;
  /** Top-level constant names declared in this file (`const NAME: T = ...;`). */
  consts: Set<string>;
  /** Top-level trait names declared in this file. */
  traits: Set<string>;
  /** Every module stem loaded anywhere in the project (the not-imported hint). */
  allModuleNames: Set<string>;
  /**
   * Module names this file's imports WOULD have bound but whose import
   * failed to load (unresolvable, E0211, ambiguous, E0212, a name-law or
   * collision error): the failure's own diagnostic already names the import,
   * so every qualified use through such a name stays silent instead of
   * re-reporting as an unknown name — one root cause, one report.
   */
  failedImports: Set<string>;
}

interface RewriteContext {
  scope: ModuleScope;
  /** Driver diagnostics collected while rewriting (composite coordinates). */
  diagnostics: Diagnostic[];
  /**
   * Bindings of this file whose name is also an imported module's local
   * name, with the binding's own name span (first declaration wins). The
   * shadowing lint (W0208) reads it: a local binding wins the fixed
   * resolution order over the module, so every later `mod.` use in the file
   * silently reads the binding — the lint points at the import alias fix.
   */
  shadowBindings: Map<string, Span>;
  /** The `mod.` uses a shadow turned into binding reads, with their spans. */
  shadowedModuleUses: Map<string, Span[]>;
}

// ----------------------------------------------------------------------
// Rewriting: flatten module-qualified names into the merged AST
// ----------------------------------------------------------------------

/**
 * Rewrite one module's items so the merged single `Module` resolves the way
 * the per-file law requires:
 * - this module's own top-level items become `name.item` (no-op for the root);
 * - qualified references through imported modules join into that form — the
 *   written head (alias or stem) resolves through this file's import map to
 *   the loaded module's internal name, in expressions AND in every type,
 *   pattern, struct-literal and impl position that can carry a module
 *   qualifier;
 * - unqualified references to another module's items are left alone, where
 *   the flat table correctly reports them undefined — nothing is re-exported.
 */
function rewriteModule(items: Item[], scope: ModuleScope, diagnostics: Diagnostic[]): Item[] {
  const ctx: RewriteContext = {
    scope,
    diagnostics,
    shadowBindings: new Map(),
    shadowedModuleUses: new Map(),
  };
  const out: Item[] = [];
  for (const item of items) {
    if (item.kind === "ImportDecl") continue; // consumed by the loader
    if (item.kind === "FnDecl") {
      // rewriteFnDecl applies the mangled name (and skips it for methods).
      rewriteFnDecl(item, ctx, false);
      out.push(item);
    } else if (item.kind === "ExternDecl") {
      // An extern is a module-scope function: it gains the mangled name like
      // any fn (its calls were rewritten through scope.fns above), and the
      // wasm import's field name becomes the qualified name — two modules
      // declaring `extern "env" fn add` then bind two distinct imports
      // instead of colliding on one.
      if (scope.prefix !== "") item.name = scope.prefix + item.name;
      for (const param of item.params) rewriteTypeExpr(param.type, ctx);
      if (item.returnType !== undefined) rewriteTypeExpr(item.returnType, ctx);
      out.push(item);
    } else if (item.kind === "ConstDecl") {
      // A constant is a module-scope name like a function's: it gains the
      // mangled name (`module.NAME`), its type rewrites like any type
      // position, and its initializer rewrites like any expression body —
      // including references to this module's own fns and constants.
      if (scope.prefix !== "") item.name = scope.prefix + item.name;
      rewriteTypeExpr(item.type, ctx);
      rewriteExpr(item.init, ctx, new Set());
      out.push(item);
    } else if (item.kind === "StructDecl" || item.kind === "EnumDecl") {
      if (scope.prefix !== "") item.name = scope.prefix + item.name;
      if (item.kind === "StructDecl") {
        for (const field of item.fields) rewriteTypeExpr(field.type, ctx);
      } else {
        for (const variant of item.variants) {
          for (const payload of variant.payload ?? []) rewriteTypeExpr(payload, ctx);
        }
      }
      out.push(item);
    } else if (item.kind === "TraitDecl") {
      if (scope.prefix !== "") item.name = scope.prefix + item.name;
      rewriteTraitDecl(item, ctx);
      out.push(item);
    } else if (item.kind === "ImplDecl") {
      rewriteImplDecl(item, ctx);
      out.push(item);
    }
  }
  emitShadowLints(ctx);
  return out;
}

/**
 * The module-shadowing lint (W0208). `.` is the one path separator and the
 * fixed resolution order answers a local binding before any type or module,
 * so a binding named like an imported module quietly captures every later
 * `mod.` chain in its scope. One warning per name, pointed at the binding:
 * the fix is an import alias, which keeps both meanings spelled apart
 * (`import "json.rho" as j`). The uses are collected while the reference
 * rewrite walks — a shadowed module-head path is the exact shape the lint
 * exists for.
 */
function emitShadowLints(ctx: RewriteContext): void {
  for (const [name, uses] of ctx.shadowedModuleUses) {
    const bindingSpan = ctx.shadowBindings.get(name);
    if (bindingSpan === undefined || uses.length === 0) continue;
    const usesWord =
      uses.length === 1 ? "one later use" : `${uses.length} later uses`;
    warnAt(
      ctx.diagnostics,
      `'${name}' shadows the imported module '${name}' — ${usesWord} of '${name}.' in this file read this binding, not the module; if you meant the module, import it under an alias ('import "${name}${MODULE_EXT}" as ${name}Mod') and spell its uses through the alias`,
      bindingSpan,
      "W0211",
    );
  }
}

/**
 * Rewrite a qualified name's module head through this file's import map: the
 * written head (`j` of `import "std/json" as j;`) is replaced with the bound
 * module's internal name, so the merged program's mangled names answer the
 * reference. A head this file binds nothing by is left untouched — the
 * checker reports it, or the not-imported law already did.
 */
function rewriteQualifiedHead(name: string, ctx: RewriteContext): string {
  const cut = name.indexOf(".");
  if (cut <= 0) return name;
  const bound = ctx.scope.imports.get(name.slice(0, cut));
  return bound === undefined ? name : `${bound}${name.slice(cut)}`;
}

function rewriteTraitDecl(decl: TraitDecl, ctx: RewriteContext): void {
  for (const method of decl.methods) {
    for (const param of method.params) rewriteTypeExpr(param.type, ctx);
    if (method.returnType !== undefined) rewriteTypeExpr(method.returnType, ctx);
  }
}

function rewriteImplDecl(decl: ImplDecl, ctx: RewriteContext): void {
  rewriteTypeExpr(decl.targetType, ctx);
  if (decl.traitName !== undefined) {
    if (!decl.traitName.includes(".") && ctx.scope.traits.has(decl.traitName)) {
      decl.traitName = ctx.scope.prefix + decl.traitName;
    } else {
      decl.traitName = rewriteQualifiedHead(decl.traitName, ctx);
    }
  }
  for (const method of decl.methods) rewriteFnDecl(method, ctx, true);
}

/** Rewrite a function's signature and body. Methods keep their names. */
function rewriteFnDecl(decl: FnDecl, ctx: RewriteContext, isMethod: boolean): void {
  if (!isMethod && ctx.scope.prefix !== "") {
    decl.name = ctx.scope.prefix + decl.name;
  }
  // A bound names this module's traits the same way an impl header does: the
  // trait itself gains the module prefix during the merge, so an unqualified
  // bound must be prefixed too or it dangles after the merge. A qualified
  // bound (`j.Shape`) resolves through the import map like any qualified
  // name.
  if (ctx.scope.prefix !== "" && decl.typeParamBounds !== undefined) {
    for (const bound of decl.typeParamBounds) {
      for (const trait of bound.traits) {
        if (!trait.name.includes(".") && ctx.scope.traits.has(trait.name)) {
          trait.name = ctx.scope.prefix + trait.name;
        } else {
          trait.name = rewriteQualifiedHead(trait.name, ctx);
        }
      }
    }
  }
  const shadowed = new Set<string>();
  for (const param of decl.params) {
    rewriteTypeExpr(param.type, ctx);
    shadowed.add(param.name);
    noteShadowBindings(ctx, [[param.name, param.nameSpan]]);
  }
  if (decl.returnType !== undefined) rewriteTypeExpr(decl.returnType, ctx);
  rewriteBlock(decl.body, ctx, shadowed);
}

/**
 * Record bindings that may shadow an imported module's local name, for the
 * W0208 shadowing lint: `name -> span` pairs, first declaration wins.
 */
function noteShadowBindings(ctx: RewriteContext, pairs: Array<[string, Span]>): void {
  for (const [name, span] of pairs) {
    if (ctx.scope.imports.has(name) && !ctx.shadowBindings.has(name)) {
      ctx.shadowBindings.set(name, span);
    }
  }
}

/** A destructuring pattern's element bindings, recursively. */
function destructureBindSpans(pattern: DestructurePattern, into: Map<string, Span>): void {
  for (const elem of pattern.elems) {
    if (elem.kind === "name") {
      if (!into.has(elem.name)) into.set(elem.name, elem.nameSpan);
    } else {
      destructureBindSpans(elem.pattern, into);
    }
  }
}

/** The pattern walk `patternBinds` does, recording each binding's name span. */
function patternBindSpans(pattern: Pattern, into: Map<string, Span>): void {
  switch (pattern.kind) {
    case "IdentPat":
      if (!into.has(pattern.name)) into.set(pattern.name, pattern.span);
      return;
    case "VariantPat":
      for (const field of pattern.fields) patternBindSpans(field, into);
      return;
    default:
      return;
  }
}

/** Rewrite a type expression's named types to this module's mangled form. */
function rewriteTypeExpr(te: TypeExpr, ctx: RewriteContext): void {
  if (te.kind === "NamedType") {
    // A qualified name is written against another module (`vector.Item`,
    // `j.Vec3`): its module head resolves through this file's import map —
    // an unqualified name is this module's own item when declared here.
    if (te.name.includes(".")) {
      te.name = rewriteQualifiedHead(te.name, ctx);
    } else if (ctx.scope.types.has(te.name) && ctx.scope.prefix !== "") {
      te.name = ctx.scope.prefix + te.name;
    }
    for (const arg of te.typeArgs) rewriteTypeExpr(arg, ctx);
    return;
  }
  // `dyn Trait` names a trait the same way an impl header does: an
  // unqualified name of this module's trait gains the module prefix; a
  // qualified one (`j.Shape`) resolves through the import map.
  if (te.kind === "DynTypeExpr") {
    if (!te.name.includes(".") && ctx.scope.traits.has(te.name) && ctx.scope.prefix !== "") {
      te.name = ctx.scope.prefix + te.name;
    } else {
      te.name = rewriteQualifiedHead(te.name, ctx);
    }
    return;
  }
  if (te.kind === "FnTypeExpr") {
    for (const param of te.params) rewriteTypeExpr(param, ctx);
    rewriteTypeExpr(te.ret, ctx);
  }
  if (te.kind === "TupleTypeExpr") {
    // A tuple's element types rewrite like any other type position: a
    // module-generic (`Pair[T]`) inside a tuple type must gain the module
    // prefix, or the checker resolves it against nothing ("unknown generic
    // type").
    for (const element of te.elems) rewriteTypeExpr(element, ctx);
  }
  if (te.kind === "ArrayTypeExpr") {
    // A fixed-array type's element rewrites the same way: a module-generic
    // (`Pair[T]`) inside `[Pair[T]; 2]` must gain the module prefix, or the
    // checker resolves it against nothing ("unknown generic type").
    rewriteTypeExpr(te.elem, ctx);
  }
}

function rewriteBlock(block: BlockExpr, ctx: RewriteContext, shadowed: Set<string>): void {
  for (const stmt of block.stmts) rewriteStmt(stmt, ctx, shadowed);
  if (block.tail !== undefined) rewriteExpr(block.tail, ctx, shadowed);
}

function rewriteStmt(stmt: Stmt, ctx: RewriteContext, shadowed: Set<string>): void {
  switch (stmt.kind) {
    case "LetStmt": {
      // The initializer runs before the binding exists, so `let f = f(...)`
      // inside a module calls the module-level `f`.
      rewriteExpr(stmt.init, ctx, shadowed);
      if (stmt.type !== undefined) rewriteTypeExpr(stmt.type, ctx);
      shadowed.add(stmt.name);
      // A destructuring let binds its element names too — `let (text, n) = t;`
      // makes `text.` a chain over the binding, and the fixed order's first
      // answer (a local wins) needs the name in this set.
      const boundSpans = new Map<string, Span>([[stmt.name, stmt.nameSpan]]);
      if (stmt.destructure !== undefined) {
        destructureBindSpans(stmt.destructure, boundSpans);
        for (const name of boundSpans.keys()) shadowed.add(name);
      }
      noteShadowBindings(ctx, [...boundSpans]);
      return;
    }
    case "AssignStmt": {
      if (stmt.target.kind === "FieldTarget") rewriteExpr(stmt.target.object, ctx, shadowed);
      // An index write `obj[i] = v` (or the compound `obj[i] += v`): the
      // indexed expression and the index are expression positions exactly
      // like the field target's object, with the same rewrite law.
      if (stmt.target.kind === "IndexTarget") {
        rewriteExpr(stmt.target.object, ctx, shadowed);
        rewriteExpr(stmt.target.index, ctx, shadowed);
      }
      rewriteExpr(stmt.value, ctx, shadowed);
      return;
    }
    case "WhileStmt":
      // A `while let` header rewrites like a match arm's: the pattern's
      // names rewrite (qualified variants), and the bindings shadow this
      // module's top-level fns inside the body. The matched expression runs
      // before any binding exists, so it stays in the outer shadow set.
      if (stmt.letPattern !== undefined) {
        rewritePattern(stmt.letPattern, ctx);
        const inner = new Set(shadowed);
        patternBinds(stmt.letPattern, inner);
        const boundSpans = new Map<string, Span>();
        patternBindSpans(stmt.letPattern, boundSpans);
        noteShadowBindings(ctx, [...boundSpans]);
        rewriteExpr(stmt.cond, ctx, shadowed);
        rewriteBlock(stmt.body, ctx, inner);
        return;
      }
      rewriteExpr(stmt.cond, ctx, shadowed);
      rewriteBlock(stmt.body, ctx, new Set(shadowed));
      return;
    case "ForStmt": {
      if (stmt.iterable.kind === "range") {
        rewriteExpr(stmt.iterable.start, ctx, shadowed);
        rewriteExpr(stmt.iterable.end, ctx, shadowed);
      } else {
        rewriteExpr(stmt.iterable.expr, ctx, shadowed);
      }
      const inner = new Set(shadowed);
      inner.add(stmt.name);
      // `for i, v in items` binds the index alongside the element: the
      // index name shadows this module's top-level fns inside the body the
      // same way the element name does, or a body reference to it is
      // rewritten to a mangled fn the loop binding hides.
      if (stmt.indexName !== undefined) inner.add(stmt.indexName);
      const boundSpans = new Map<string, Span>([[stmt.name, stmt.nameSpan]]);
      if (stmt.indexName !== undefined && stmt.indexNameSpan !== undefined) {
        boundSpans.set(stmt.indexName, stmt.indexNameSpan);
      }
      if (stmt.destructure !== undefined) destructureBindSpans(stmt.destructure, boundSpans);
      noteShadowBindings(ctx, [...boundSpans]);
      rewriteBlock(stmt.body, ctx, inner);
      return;
    }
    case "ReturnStmt":
      if (stmt.value !== undefined) rewriteExpr(stmt.value, ctx, shadowed);
      return;
    case "ExprStmt":
      rewriteExpr(stmt.expr, ctx, shadowed);
      return;
    case "BreakStmt":
      // The break's VALUE is an expression like a return's: its references
      // rewrite (a `break helper(x);` inside a module file qualifies the
      // call the way any other call site does). A labeled break binds and
      // reads nothing.
      if (stmt.value !== undefined) rewriteExpr(stmt.value, ctx, shadowed);
      return;
    case "ContinueStmt":
      return; // binds nothing
    default:
      return;
  }
}

/** Names a pattern binds (ident patterns, recursively into variants). */
function patternBinds(pattern: Pattern, into: Set<string>): void {
  switch (pattern.kind) {
    case "IdentPat":
      into.add(pattern.name);
      return;
    case "VariantPat":
      for (const field of pattern.fields) patternBinds(field, into);
      return;
    default:
      return;
  }
}

function rewriteExpr(expr: Expr, ctx: RewriteContext, shadowed: Set<string>): void {
  switch (expr.kind) {
    case "IdentExpr":
      // A reference to this module's own top-level function (as a callee or a
      // first-class value) — rewritten to its mangled name unless a local
      // binding shadows it. A top-level constant resolves the same way: the
      // bare name gains the module prefix so the merged checker's constant
      // table answers under the mangled key.
      if (ctx.scope.prefix !== "" && !shadowed.has(expr.name)) {
        if (ctx.scope.fns.has(expr.name)) {
          expr.name = ctx.scope.prefix + expr.name;
        } else if (ctx.scope.consts.has(expr.name)) {
          expr.name = ctx.scope.prefix + expr.name;
        }
      }
      return;
    case "PathExpr":
      rewritePathExpr(expr, ctx, shadowed);
      return;
    case "CallExpr":
      rewriteExpr(expr.callee, ctx, shadowed);
      // Explicit type arguments are type positions too: a qualified type
      // inside the list (`deque.new[Job](j)`) rewrites like any annotation.
      if (expr.typeArgs !== undefined) {
        for (const te of expr.typeArgs) rewriteTypeExpr(te, ctx);
      }
      for (const arg of expr.args) rewriteExpr(arg, ctx, shadowed);
      return;
    case "IndexExpr":
      // An index read `obj[i]` (the sugar's node): both the indexed
      // expression and the index itself are ordinary expression positions —
      // `lib.make()[0]` indexes an imported module's call result and
      // `xs[lib.pick(i)]` carries a qualified path inside the brackets —
      // so both sides must ride the same walk as every other expression,
      // or the checker sees the unrewritten `lib.make` path and reports
      // "unknown enum 'lib'".
      rewriteExpr(expr.object, ctx, shadowed);
      rewriteExpr(expr.index, ctx, shadowed);
      return;
    case "FieldExpr":
      rewriteExpr(expr.object, ctx, shadowed);
      return;
    case "UnaryExpr":
      rewriteExpr(expr.operand, ctx, shadowed);
      return;
    case "BinaryExpr":
      rewriteExpr(expr.left, ctx, shadowed);
      rewriteExpr(expr.right, ctx, shadowed);
      return;
    case "CastExpr":
      rewriteExpr(expr.expr, ctx, shadowed);
      rewriteTypeExpr(expr.targetType, ctx);
      return;
    case "TryExpr":
      rewriteExpr(expr.expr, ctx, shadowed);
      return;
    case "StructLitExpr":
      rewriteStructLit(expr, ctx, shadowed);
      return;
    case "BlockExpr":
      rewriteBlock(expr, ctx, new Set(shadowed));
      return;
    case "LoopExpr":
      // No header expression: only the body's references rewrite, into a
      // scope where the loop (if labeled) shadows nothing extra — labels are
      // not value names.
      rewriteBlock(expr.body, ctx, new Set(shadowed));
      return;
    case "IfExpr":
      // An `if let` header rewrites like a match arm: the pattern's names
      // rewrite, its bindings shadow inside the then-branch only, and the
      // matched expression runs before any binding exists. An `else if let`
      // chain recurses through the same case.
      if (expr.letPattern !== undefined) {
        rewritePattern(expr.letPattern, ctx);
        const inner = new Set(shadowed);
        patternBinds(expr.letPattern, inner);
        const boundSpans = new Map<string, Span>();
        patternBindSpans(expr.letPattern, boundSpans);
        noteShadowBindings(ctx, [...boundSpans]);
        rewriteExpr(expr.cond, ctx, shadowed);
        rewriteBlock(expr.thenBranch, ctx, inner);
      } else {
        rewriteExpr(expr.cond, ctx, shadowed);
        rewriteBlock(expr.thenBranch, ctx, new Set(shadowed));
      }
      if (expr.elseBranch !== undefined) {
        if (expr.elseBranch.kind === "IfExpr") rewriteExpr(expr.elseBranch, ctx, shadowed);
        else rewriteBlock(expr.elseBranch, ctx, new Set(shadowed));
      }
      return;
    case "MatchExpr": {
      rewriteExpr(expr.scrutinee, ctx, shadowed);
      for (const arm of expr.arms) {
        rewritePattern(arm.pattern, ctx);
        const inner = new Set(shadowed);
        patternBinds(arm.pattern, inner);
        const boundSpans = new Map<string, Span>();
        patternBindSpans(arm.pattern, boundSpans);
        noteShadowBindings(ctx, [...boundSpans]);
        rewriteExpr(arm.body, ctx, inner);
      }
      return;
    }
    case "ClosureExpr": {
      const inner = new Set(shadowed);
      const boundSpans = new Map<string, Span>();
      for (const param of expr.params) {
        rewriteTypeExpr(param.type, ctx);
        inner.add(param.name);
        boundSpans.set(param.name, param.nameSpan);
      }
      noteShadowBindings(ctx, [...boundSpans]);
      rewriteTypeExpr(expr.returnType, ctx);
      rewriteBlock(expr.body, ctx, inner);
      return;
    }
    case "InterpStringExpr":
      for (const part of expr.parts) {
        if (part.kind === "expr") rewriteExpr(part.expr, ctx, shadowed);
      }
      return;
    case "TupleExpr":
      // A tuple literal's elements are ordinary expressions: a reference to
      // this module's own top-level function inside one must gain the mangled
      // name like any other call or value position, or the checker reports
      // "undefined function" for the flattened module.
      for (const element of expr.elems) rewriteExpr(element, ctx, shadowed);
      return;
    case "ArrayLitExpr":
    case "SetLitExpr":
      // Collection literal elements are ordinary expression positions too —
      // same law as the tuple case above.
      for (const element of expr.elems) rewriteExpr(element, ctx, shadowed);
      return;
    case "MapLitExpr":
      // Both sides of every entry are ordinary expression positions.
      for (const entry of expr.entries) {
        rewriteExpr(entry.key, ctx, shadowed);
        rewriteExpr(entry.value, ctx, shadowed);
      }
      return;
    default:
      return; // literals and ErrorExpr bind nothing
  }
}

function rewriteStructLit(expr: StructLitExpr, ctx: RewriteContext, shadowed: Set<string>): void {
  if (!expr.name.includes(".") && ctx.scope.types.has(expr.name) && ctx.scope.prefix !== "") {
    expr.name = ctx.scope.prefix + expr.name;
  } else {
    // A qualified literal head (`j.Vec3 { ... }`) resolves through this
    // file's import map like any qualified name.
    expr.name = rewriteQualifiedHead(expr.name, ctx);
  }
  if (expr.typeArgs !== undefined) {
    for (const te of expr.typeArgs) rewriteTypeExpr(te, ctx);
  }
  // The field values are ordinary expression positions in the enclosing
  // scope: a bare head there (`fill: scene.bg` under a `scene` parameter)
  // answers to the same shadow set as every other expression.
  for (const field of expr.fields) rewriteExpr(field.value, ctx, shadowed);
  if (expr.base !== undefined) rewriteExpr(expr.base, ctx, shadowed);
}

/** Rewrite a pattern's enum references (module-qualified or own-module). */
function rewritePattern(pattern: Pattern, ctx: RewriteContext): void {
  if (pattern.kind !== "VariantPat") return;
  if (pattern.enumName !== undefined) {
    if (pattern.enumName.includes(".")) {
      const head = pattern.enumName.split(".")[0]!;
      const bound = ctx.scope.imports.get(head);
      if (bound !== undefined) {
        // `j.Color.Red` under the alias: the enum head joins the bound
        // module's internal name so the merged table answers.
        pattern.enumName = `${bound}${pattern.enumName.slice(head.length)}`;
      } else if (ctx.scope.allModuleNames.has(head)) {
        errorAt(
          ctx.diagnostics,
          `module '${head}' is not imported here; imports are not re-exported, add import "${head}${MODULE_EXT}" to this file`,
          pattern.span,
        );
        // Blank the pattern so the checker does not repeat the diagnosis.
        Object.assign(pattern, { kind: "ErrorPat" });
        return;
      } else if (ctx.scope.failedImports.has(head)) {
        // The import failed at its declaration (E0211/E0212 named it); the
        // pattern through its name is derivative — blank it for the checker.
        Object.assign(pattern, { kind: "ErrorPat" });
        return;
      }
    } else if (ctx.scope.types.has(pattern.enumName) && ctx.scope.prefix !== "") {
      pattern.enumName = ctx.scope.prefix + pattern.enumName;
    }
  }
  for (const field of pattern.fields) rewritePattern(field, ctx);
}

/**
 * Rewrite a `.` path expression. The first segment — the name this file
 * WRITES, alias or stem — decides, under the fixed resolution order:
 * - a local binding of the head wins FIRST (the checker reads the chain as a
 *   field walk); when the head is also an imported module's name the shadow
 *   is recorded for the W0208 lint, because every such use silently reads
 *   the binding;
 * - a module this file imports → resolve through the import map and join
 *   into the mangled item name (`vector.helper` used as a value,
 *   `vector.Color.Red` as a variant);
 * - this module's own enum name → prefix it (the ordinary `Color.Red`);
 * - any other module stem that exists in the project → "not imported" (the
 *   no-re-export law); anything else is left for the checker to report, which
 *   keeps the single-file "unknown enum 'X'" message for plain typos.
 */
function rewritePathExpr(
  expr: Extract<Expr, { kind: "PathExpr" }>,
  ctx: RewriteContext,
  shadowed: Set<string>,
): void {
  const segments = expr.segments;
  const head = segments[0]!;
  if (segments.length < 2) return;

  // The fixed order's first answer: a local binding of the head. The chain
  // is field/method access on it and reaches the checker unrewritten (its
  // local-head desugar reads it); if the name is ALSO a module this file
  // imports, the shadow is lint material.
  if (shadowed.has(head)) {
    if (ctx.scope.imports.has(head)) {
      const uses = ctx.shadowedModuleUses.get(head);
      if (uses !== undefined) uses.push(expr.span);
      else ctx.shadowedModuleUses.set(head, [expr.span]);
    }
    return;
  }

  const bound = ctx.scope.imports.get(head);
  if (bound !== undefined) {
    if (segments.length === 2) {
      // `vector.helper` used as a value: an IdentExpr with the mangled name
      // — the written head resolves through the import map first, so an
      // alias joins the bound module's internal name. Rewritten in place
      // (the node's parents hold it by identity); the leftover `segments`
      // field is emptied and dropped.
      const record = expr as unknown as Record<string, unknown>;
      record.kind = "IdentExpr";
      record.name = `${bound}.${segments[1]}`;
      delete record.segments;
      delete record.segmentSpans;
      return;
    }
    if (segments.length === 3) {
      // `vector.Color.Red` — collapse the module into the enum name.
      segments[0] = `${bound}.${segments[1]}`;
      segments.splice(1, 1);
      return;
    }
    errorAt(
      ctx.diagnostics,
      `path '${segments.join(".")}' has too many segments; at most module.Type.Variant is supported`,
      expr.span,
    );
    return;
  }

  // A top-level constant of this file as a chain's head (`LABEL.len()`):
  // the head joins the module's mangled name exactly like a type head, so
  // the merged constant table answers the desugared field chain.
  if (ctx.scope.consts.has(head)) {
    if (ctx.scope.prefix !== "") segments[0] = ctx.scope.prefix + head;
    return;
  }

  if (ctx.scope.types.has(head)) {
    if (segments.length === 2) {
      if (ctx.scope.prefix !== "") segments[0] = ctx.scope.prefix + head;
      return;
    }
    if (segments.length === 3) {
      // `Type.Variant.method` — the constructor-prefix chain (the checker's
      // splitCtorHeadChain splits it and walks the rest as a method read).
      // The driver holds no variant table, so the shape passes through and
      // the checker adjudicates: a variant head splits; anything else keeps
      // the too-many-segments voice there.
      if (ctx.scope.prefix !== "") segments[0] = ctx.scope.prefix + head;
      return;
    }
    errorAt(
      ctx.diagnostics,
      `path '${segments.join(".")}' has too many segments; at most module.Type.Variant is supported`,
      expr.span,
    );
    return;
  }

  if (ctx.scope.allModuleNames.has(head)) {
    errorAt(
      ctx.diagnostics,
      `module '${head}' is not imported here; imports are not re-exported, add import "${head}${MODULE_EXT}" to this file`,
      expr.span,
    );
    // The checker has nothing to add here; blank the reference so the
    // "unknown enum" fallback does not repeat the diagnosis.
    const record = expr as unknown as Record<string, unknown>;
    record.kind = "ErrorExpr";
    delete record.segments;
    delete record.segmentSpans;
    return;
  }

  if (ctx.scope.failedImports.has(head)) {
    // The import itself failed (E0211/E0212 named it at the declaration), so
    // the qualified use through its name is derivative of that one failure:
    // blank the reference the same way the not-imported case does, and the
    // checker never re-reports the name the import diagnostic already named.
    const record = expr as unknown as Record<string, unknown>;
    record.kind = "ErrorExpr";
    delete record.segments;
    delete record.segmentSpans;
  }
}

// ----------------------------------------------------------------------
// Merging: one flat AST, the root owns main
// ----------------------------------------------------------------------

function mergeModules(state: LoaderState): { module: Module; rootModule: Module } {
  // The not-imported hint keys on STEMS — the names a file's qualified
  // references are written against when they reach for a module by its
  // default name. Internal `$N`-disambiguated names are never written.
  const allModuleNames = new Set<string>();
  for (const info of state.order) {
    if (info.stem !== "") allModuleNames.add(info.stem);
  }
  for (const scope of state.scopes.values()) {
    scope.allModuleNames = allModuleNames;
  }

  const rootInfo = state.order[0]!;
  const mergedItems: Item[] = [];
  /**
   * The types this build DROPPED (cfg'd out, or under a module contract the
   * build refused), keyed by the merged name — the impl-orphan pass's exact
   * membership test. Only a dropped user type orphans an impl: a target the
   * project never declared (a builtin, a primitive) keeps its impl, whose
   * own header law then refuses it at the checker with its usual voice.
   */
  const droppedTypeNames = new Set<string>();
  /** Per-file selection results, resolved after every file has selected. */
  const plans: Array<{ scope: ModuleScope; kept: Item[] }> = [];
  for (const info of state.order) {
    const scope = state.scopes.get(info)!;
    // The module-level contract gate, before anything else: a
    // `#![requires(name)]` whose capability the build does not provide
    // refuses the module (E0213 at the attribute) and every name it declares
    // joins the dropped table — the whole file is one variant this build
    // does not select.
    let fileRefused = false;
    const unmetContractNames: string[] = [];
    for (const attr of info.ast.attributes ?? []) {
      if (attr.attr !== "requires") continue;
      if (!state.features.includes(attr.name)) {
        errorAt(
          state.diagnostics,
          `this module states #![requires(${attr.name})] and this build does not provide it — add "${attr.name}" to the build's [build].features list, or drop the contract`,
          attr.span,
          "E0213",
        );
        fileRefused = true;
        if (!unmetContractNames.includes(attr.name)) unmetContractNames.push(attr.name);
      }
    }
    if (fileRefused) {
      const note = `#![requires(${unmetContractNames.join(" ")})]`;
      for (const item of info.ast.items) {
        const name = selectionItemName(item);
        if (name === undefined) continue;
        state.cfgDropped.set(scope.prefix + name, note);
        if (item.kind === "StructDecl" || item.kind === "EnumDecl") {
          droppedTypeNames.add(scope.prefix + name);
        }
      }
      continue;
    }
    const kept: Item[] = [];
    for (const item of info.ast.items) {
      // The root file owns the entry point; a module's main is a diagnostic
      // and is dropped so the root's main stays the program's main.
      if (info !== rootInfo && item.kind === "FnDecl" && item.name === "main") {
        errorAt(state.diagnostics, "main is only valid in the program's root file", item.nameSpan);
        continue;
      }
      if (item.kind === "ImplDecl") {
        const target = selectionTargetTypeName(item);
        // The impl's own run decides first: a cfg'd-out impl is the dropped
        // variant of the whole block, and every method it carries joins the
        // dropped table (keyed `T.m`, the way the checker's method
        // resolution spells a miss) before the block disappears.
        const implVariant = firstFailingCfg(item.attributes, state.features);
        if (implVariant !== undefined) {
          if (target !== undefined) {
            for (const method of item.methods) {
              state.cfgDropped.set(`${scope.prefix}${target}.${method.name}`, implVariant);
            }
          }
          continue;
        }
        // A kept impl's methods select individually: a dropped method is the
        // variant of `Type.method`.
        const keptMethods: FnDecl[] = [];
        for (const method of item.methods) {
          if (!attributesSelect(method.attributes, state.features)) {
            const variant = firstFailingCfg(method.attributes, state.features);
            if (variant !== undefined && target !== undefined) {
              state.cfgDropped.set(`${scope.prefix}${target}.${method.name}`, variant);
            }
            continue;
          }
          keptMethods.push(method);
        }
        item.methods = keptMethods;
        kept.push(item);
        continue;
      }
      // The build's selection law: a cfg'd-out item is one variant of its
      // name — dropped before anything type-checks (its body never checks),
      // with the name joining the dropped table so a use is the ordinary
      // undefined-name error naming the variant.
      if (!attributesSelect(item.attributes, state.features)) {
        const variant = firstFailingCfg(item.attributes, state.features);
        const name = selectionItemName(item);
        if (variant !== undefined && name !== undefined) {
          state.cfgDropped.set(scope.prefix + name, variant);
          if (item.kind === "StructDecl" || item.kind === "EnumDecl") {
            droppedTypeNames.add(scope.prefix + name);
          }
        }
        continue;
      }
      kept.push(item);
    }
    plans.push({ scope, kept });
  }
  // The impl-orphan pass, after every file has selected: an impl whose
  // TARGET type this build dropped is part of the dropped variant — its
  // methods join the dropped table and the impl never reaches the checker
  // (which would refuse the unknown type). Targets resolve through the
  // importing file's own import map, so a qualified impl header
  // (`impl geo.Point` in the root) keys exactly the merged name a use
  // spells.
  for (const { scope, kept } of plans) {
    const withoutOrphanImpls: Item[] = [];
    for (const item of kept) {
      if (item.kind === "ImplDecl") {
        const target = selectionTargetMergedName(item, scope);
        if (target !== undefined && droppedTypeNames.has(target)) {
          for (const method of item.methods) {
            state.cfgDropped.set(`${target}.${method.name}`, `cfg-out of '${target}'`);
          }
          continue;
        }
      }
      withoutOrphanImpls.push(item);
    }
    mergedItems.push(...rewriteModule(withoutOrphanImpls, scope, state.diagnostics));
  }

  const rootAst = rootInfo.ast;
  return {
    module: { kind: "Module", items: mergedItems, span: rootAst.span },
    rootModule: rootAst,
  };
}

/** The name a selection decision keys: the item's declared name when it has one. */
function selectionItemName(item: Item): string | undefined {
  switch (item.kind) {
    case "FnDecl":
    case "StructDecl":
    case "EnumDecl":
    case "TraitDecl":
    case "ConstDecl":
    case "ExternDecl":
      return item.name;
    default:
      return undefined;
  }
}

/**
 * An impl block's target type's WRITTEN name — the key the method-level
 * drops use (`prefix + T.m`, the merged spelling for a bare target and the
 * qualified one for a header that names the module).
 */
function selectionTargetTypeName(item: ImplDecl): string | undefined {
  const target = item.targetType;
  return target.kind === "NamedType" ? target.name : undefined;
}

/**
 * An impl block's target type's MERGED name — what the merged program and
 * the checker spell (`geo.Point` for the geo file's Point, qualified or
 * not). The orphan pass compares against the project's kept type names.
 */
function selectionTargetMergedName(item: ImplDecl, scope: ModuleScope): string | undefined {
  const written = selectionTargetTypeName(item);
  if (written === undefined) return undefined;
  if (!written.includes(".")) return scope.prefix + written;
  const cut = written.indexOf(".");
  const bound = scope.imports.get(written.slice(0, cut));
  return bound === undefined ? written : `${bound}.${written.slice(cut + 1)}`;
}

/** Which loaded module contains a composite offset (for diagnostic files). */
export function moduleAtOffset(modules: ProjectModuleInfo[], offset: number): ProjectModuleInfo {
  let found = modules[0]!;
  for (const info of modules) {
    if (offset >= info.base) found = info;
    else break;
  }
  return found;
}

/** True when `path` sits inside any of the display-path roots (or equals one). */
export function isUnderAny(path: string, roots: readonly string[]): boolean {
  return roots.some((root) => root.length > 0 && (path === root || path.startsWith(`${root}/`)));
}

/** A display path's file stem without directories (`std/hex.rho` -> `hex`). */
function stemOfPath(path: string): string {
  const stripped = path.split(/[\\/]/).pop() ?? path;
  const dot = stripped.lastIndexOf(".");
  return dot > 0 ? stripped.slice(0, dot) : stripped;
}

/**
 * The module a diagnostic belongs to, and the diagnostic rewritten into that
 * file's own coordinates (root-file diagnostics keep their offsets, since the
 * root sits at composite offset 0). Callers format with
 * `formatDiagnostic(module.source, local, module.path)` to get true per-file
 * line/column numbers and snippets.
 */
export function locateDiagnostic(
  diag: Diagnostic,
  modules: ProjectModuleInfo[],
): { module: ProjectModuleInfo; local: Diagnostic } {
  const module = moduleAtOffset(modules, diag.start);
  const local =
    module.base === 0
      ? diag
      : { ...diag, start: diag.start - module.base, end: diag.end - module.base };
  return { module, local };
}

// ----------------------------------------------------------------------
// Entry point: load, merge, check
// ----------------------------------------------------------------------

/**
 * The forgotten-import hint table for the checker: a qualified reference's
 * first segment -> the import spelling that binds it ("text" -> "std/text").
 * Built from the host's unit enumeration; a head two units both offer gets
 * the empty string (no one-answer import, so no hint), and a dependency
 * whose root holds exactly one unit also answers under its own route name
 * (`geom.helper` points at `import "geom/vec";`). Undefined when the host
 * enumerated nothing — the plain unknown-name wording stands.
 */
export function unitImportHints(
  units: ReadonlyMap<string, readonly string[]> | undefined,
): ReadonlyMap<string, string> | undefined {
  if (units === undefined || units.size === 0) return undefined;
  const hints = new Map<string, string>();
  for (const [dep, depUnits] of units) {
    for (const unit of depUnits) {
      const spelling = `${dep}/${unit}`;
      const seen = hints.get(unit);
      hints.set(unit, seen === undefined || seen === spelling ? spelling : "");
    }
    if (depUnits.length === 1 && !hints.has(dep)) {
      hints.set(dep, `${dep}/${depUnits[0]!}`);
    }
  }
  return hints;
}

/**
 * Build a multi-file project: resolve every import, flatten the modules into
 * one AST and run the checker over it. Diagnostics (parse, driver, and check)
 * come back in composite-source coordinates with `file` set per module.
 */
export function buildProject(source: string, options: ProjectOptions = {}): ProjectCheck {
  const state = loadModules(source, options);

  // Composite source: the root file first (spans unshifted), then each
  // imported file after a newline, so per-file line/column numbers stay the
  // real ones.
  let composite = "";
  for (const info of state.order) {
    composite += (composite.length > 0 ? "\n" : "") + info.source;
  }

  const { module, rootModule } = mergeModules(state);

  // The build's feature gates ride the check stage: a build whose `features`
  // list omits "simd" (the deprecated `simd = false` spelling maps onto that
  // law) rejects every SIMD builtin call at its site, so a build that turns
  // the surface off is enforced where the calls are written.
  // The unit hints ride with them: the checker's forgotten-import diagnostic
  // ("std/text exists but is not imported") reads the table built below.
  const moduleHints = unitImportHints(options.dependencyUnits);
  // The std-only law's reach: every dependency named `std` (the toolchain's
  // builtin route or a project-declared replacement) marks the files the
  // loader resolved under it, and the checker resolves the snake_case
  // runtime primitives only inside those files. The ranges ride composite
  // coordinates — each module's base and source length — so a call span
  // reads its own file's std-ness directly.
  const stdRoots: string[] = [...(options.lints?.stdRoots ?? [])];
  const depRoots: string[] = [];
  for (const scope of state.projectScopes) {
    for (const dep of scope.dependencies) {
      depRoots.push(dep.root);
      if (dep.name === "std" && !stdRoots.includes(dep.root)) stdRoots.push(dep.root);
    }
  }
  const stdRanges: { start: number; end: number }[] = [];
  if (stdRoots.length > 0) {
    for (const info of state.order) {
      if (isUnderAny(info.path, stdRoots)) {
        stdRanges.push({ start: info.base, end: info.base + info.source.length });
      }
    }
  }
  const checked = checkModule(module, state.diagnostics, {
    simdDisabled: !simdSurfaceEnabled(options.build),
    features: state.features,
    ...(state.cfgDropped.size > 0 ? { cfgDropped: state.cfgDropped } : {}),
    ...(moduleHints !== undefined ? { moduleHints } : {}),
    ...(stdRanges.length > 0 ? { stdRanges } : {}),
  });
  // The lint voice: the documentation and style lints over the modules the
  // caller asked for (rho lint's per-file targets, the whole-compile voice,
  // or a root that is itself a std unit). A compile that already failed
  // stays as it is — a broken file's recovered AST is no lint target.
  const rootIsStd = isUnderAny(state.order[0]!.path, stdRoots);
  if ((options.lints !== undefined || rootIsStd) && !checked.diagnostics.some((d) => d.severity === "error")) {
    for (let i = 0; i < state.order.length; i++) {
      const info = state.order[i]!;
      const isDependency = isUnderAny(info.path, depRoots);
      const isStdUnit = isUnderAny(info.path, stdRoots);
      const isTopLevelStdUnit =
        isStdUnit && stdRoots.some((root) => info.path === `${root}/${stemOfPath(info.path)}.rho`);
      const voice = lintVoiceFor(
        options.lints,
        { path: info.path, isRoot: i === 0, isDependency },
        isStdUnit,
      );
      checked.diagnostics.push(
        ...lintModule({
          source: info.source,
          module: info.ast,
          base: info.base,
          path: info.path,
          isStdUnit,
          isTopLevelStdUnit,
          voice,
        }),
      );
      if (voice.indexLoop) {
        checked.diagnostics.push(
          ...redundantCastLints(checked.redundantCasts, info),
        );
      }
      if (voice.unwrapOr) {
        checked.diagnostics.push(
          ...unwrapOrLints(checked.unwrapOrMatches, info),
        );
      }
    }
  }
  const diagnostics = checked.diagnostics;
  for (const diag of diagnostics) {
    diag.file = moduleAtOffset(state.order, diag.start).path;
  }

  return {
    ok: !diagnostics.some((d) => d.severity === "error"),
    diagnostics,
    module,
    rootModule,
    composite,
    modules: state.order,
    check: checked,
  };
}
