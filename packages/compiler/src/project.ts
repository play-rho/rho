/**
 * Multi-file project driver for rho (`import "vector.rho";`).
 *
 * The law, as implemented here:
 * - An import is `import "vector.rho";` at the top level of a file. The path
 *   resolves relative to the importing file's directory; the module's NAME is
 *   the file's stem and must be a usable identifier (not a keyword, not
 *   `Option`/`Result`, which would hijack built-in `::` paths).
 * - Every imported item is used QUALIFIED: `vector::Item` for types/enums/
 *   traits/structs, `vector::fn_name(...)` for functions. There is no flat
 *   re-export, and transitive imports are not re-exported either — each file
 *   imports what it uses.
 * - Cycles are a compile error naming the chain (`circular import: a -> b -> a`).
 * - The same file imported twice via different spellings normalizes to one
 *   module (same stem + same source text).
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
 *   The module name stays the file's stem, and all stems share the one
 *   project-wide namespace, so a collision across dependencies is the
 *   existing duplicate-module error.
 * - Dependencies live strictly inside their declaring project, so a
 *   dependency graph cannot cycle; the remaining cycles are import cycles,
 *   and the circular-import diagnosis covers those across boundaries too.
 *
 * Implementation shape: the modules are flattened into ONE `Module` AST.
 * Every top-level item of module `m` is renamed to `m::Name`; references
 * inside `m` to its own items are rewritten to the mangled form, and
 * qualified references `m::Name` written in other files already carry that
 * form once their `::` segments are joined. Because imported items exist only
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
import { parse } from "./parser.js";
import type { EmitOptions } from "./wasm/emit.js";
import { Diagnostic, Span, makeError } from "./span.js";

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
}

/** One import declaration as recorded while loading its file. */
export interface ProjectImportInfo {
  /** The import path exactly as written. */
  path: string;
  /** Span of the whole import declaration, in composite-source coordinates. */
  span: Span;
  /** The module name when the import resolved. */
  module?: string;
}

/** One loaded file of the project, root first in load order. */
export interface ProjectModuleInfo {
  /**
   * The file's stem. Imported modules use it as the qualifier for their
   * items (`vector::Item`); the root file keeps it only for cycle detection
   * — its own items stay unqualified.
   */
  name: string;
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

/** Keywords: a module stem must not be one, or `stem::item` cannot parse. */
const KEYWORD_MODULE_NAMES = new Set([
  "fn", "let", "mut", "struct", "enum", "match", "if", "else", "while",
  "return", "break", "continue", "true", "false", "pub", "import", "trait",
  "impl", "for", "as", "self",
]);

/** Module names that would hijack built-in `::` paths. */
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

// ----------------------------------------------------------------------
// Loading: resolve imports, detect cycles, shift spans
// ----------------------------------------------------------------------

interface LoaderState {
  options: ProjectOptions;
  order: ProjectModuleInfo[];
  byName: Map<string, ProjectModuleInfo>;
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
    byName: new Map(),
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
  };

  // The root file's name is its stem when the caller gave a path (so a file
  // importing the root by its stem is a cycle), but the root's items are
  // always unqualified: `prefix` below stays "" for the root.
  const rootName = options.path !== undefined ? stemOf(options.path) : "";
  loadOne(state, rootName, options.path ?? "<root>", source, undefined, 0, undefined, true);
  return state;
}

function loadOne(
  state: LoaderState,
  name: string,
  displayPath: string,
  source: string,
  /** The import declaration that pulled this file in (composite coordinates). */
  viaImport: ImportDecl | undefined,
  base: number,
  rootImportSpan: Span | undefined,
  isRoot = false,
): void {
  const existing = state.byName.get(name);
  if (existing !== undefined) {
    const span = viaImport?.span ?? { start: base, end: base + source.length };
    const chainIndex = state.stack.indexOf(name);
    if (chainIndex !== -1) {
      // An ancestor of the same name: a cycle through the current chain.
      const chain = [...state.stack.slice(chainIndex), name].join(" -> ");
      errorAt(state.diagnostics, `circular import: ${chain}`, span);
      return;
    }
    // Off the stack: a repeat import. Identical text normalizes to the one
    // loaded module; a different file under the same stem is ambiguous.
    if (existing.source !== source) {
      errorAt(
        state.diagnostics,
        `module '${name}' is already imported from a different file; module names come from file stems and must be unique`,
        span,
      );
    }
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

  const info: ProjectModuleInfo = { name, path: displayPath, base, source, imports: [], ast };
  if (rootImportSpan !== undefined) info.rootImportSpan = rootImportSpan;
  state.byName.set(name, info);
  state.order.push(info);
  state.stack.push(name);

  const scope: ModuleScope = {
    name,
    prefix: isRoot || name === "" ? "" : `${name}::`,
    imports: new Set(),
    types: new Set(),
    fns: new Set(),
    consts: new Set(),
    traits: new Set(),
    allModuleNames: new Set(), // filled once the whole project is loaded
    failedImports: new Set(),
  };
  state.scopes.set(info, scope);

  // This file's own top-level names, for the reference rewriter.
  for (const item of ast.items) {
    if (item.kind === "StructDecl" || item.kind === "EnumDecl") scope.types.add(item.name);
    else if (item.kind === "FnDecl") scope.fns.add(item.name);
    else if (item.kind === "ExternDecl") scope.fns.add(item.name);
    else if (item.kind === "ConstDecl") scope.consts.add(item.name);
    else if (item.kind === "TraitDecl") scope.traits.add(item.name);
  }

  for (const item of ast.items) {
    if (item.kind !== "ImportDecl") continue;
    const decl = item;
    const importInfo: ProjectImportInfo = { path: decl.path, span: decl.span };
    info.imports.push(importInfo);

    state.options.onPath?.(displayPath, decl.path);

    const invalid = validateImportPath(decl.path);
    if (invalid !== undefined) {
      errorAt(state.diagnostics, invalid, decl.span);
      continue;
    }
    const moduleName = stemOf(decl.path);
    if (!isValidModuleName(moduleName)) {
      errorAt(
        state.diagnostics,
        `import '${decl.path}': module names come from the file's stem, and '${moduleName}' is not a valid identifier`,
        decl.span,
      );
      continue;
    }
    if (RESERVED_MODULE_NAMES.has(moduleName)) {
      errorAt(
        state.diagnostics,
        `import '${decl.path}': module name '${moduleName}' is reserved; rename the file`,
        decl.span,
      );
      continue;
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
      scope.failedImports.add(moduleName);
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
      scope.failedImports.add(moduleName);
      continue;
    }

    loadOne(
      state,
      moduleName,
      childDisplay,
      resolved,
      decl,
      nextBase(state),
      rootImportSpan ?? decl.span,
    );
    // loadOne may have rejected the child (cycle/uniqueness); record the
    // import as resolved only when a module exists under the name.
    if (state.byName.has(moduleName)) {
      scope.imports.add(moduleName);
      importInfo.module = moduleName;
    }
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
  /** The module's name; "" for the root file. */
  name: string;
  /** The rename prefix: "" for the root, otherwise `${name}::`. */
  prefix: string;
  imports: Set<string>;
  /** Top-level struct/enum names declared in this file (generic included). */
  types: Set<string>;
  /** Top-level function names declared in this file (generic included; externs too — they are module-scope functions). */
  fns: Set<string>;
  /** Top-level constant names declared in this file (`const NAME: T = ...;`). */
  consts: Set<string>;
  /** Top-level trait names declared in this file. */
  traits: Set<string>;
  /** Every module name loaded anywhere in the project. */
  allModuleNames: Set<string>;
  /**
   * Module names this file's imports WOULD have introduced but whose import
   * failed to load (unresolvable, E0211, or ambiguous, E0212): the failure's
   * own diagnostic already names the import, so every qualified use through
   * such a name stays silent instead of re-reporting as an unknown name —
   * one root cause, one report.
   */
  failedImports: Set<string>;
}

interface RewriteContext {
  scope: ModuleScope;
  /** Driver diagnostics collected while rewriting (composite coordinates). */
  diagnostics: Diagnostic[];
}

// ----------------------------------------------------------------------
// Rewriting: flatten module-qualified names into the merged AST
// ----------------------------------------------------------------------

/**
 * Rewrite one module's items so the merged single `Module` resolves the way
 * the per-file law requires:
 * - this module's own top-level items become `name::item` (no-op for the root);
 * - qualified references through imported modules join into that form;
 * - unqualified references to another module's items are left alone, where
 *   the flat table correctly reports them undefined — nothing is re-exported.
 */
function rewriteModule(items: Item[], scope: ModuleScope, diagnostics: Diagnostic[]): Item[] {
  const ctx: RewriteContext = { scope, diagnostics };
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
      // mangled name (`module::NAME`), its type rewrites like any type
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
  return out;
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
    if (!decl.traitName.includes("::") && ctx.scope.traits.has(decl.traitName)) {
      decl.traitName = ctx.scope.prefix + decl.traitName;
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
  // bound must be prefixed too or it dangles after the merge.
  if (ctx.scope.prefix !== "" && decl.typeParamBounds !== undefined) {
    for (const bound of decl.typeParamBounds) {
      for (const trait of bound.traits) {
        if (!trait.name.includes("::") && ctx.scope.traits.has(trait.name)) {
          trait.name = ctx.scope.prefix + trait.name;
        }
      }
    }
  }
  const shadowed = new Set<string>();
  for (const param of decl.params) {
    rewriteTypeExpr(param.type, ctx);
    shadowed.add(param.name);
  }
  if (decl.returnType !== undefined) rewriteTypeExpr(decl.returnType, ctx);
  rewriteBlock(decl.body, ctx, shadowed);
}

/** Rewrite a type expression's named types to this module's mangled form. */
function rewriteTypeExpr(te: TypeExpr, ctx: RewriteContext): void {
  if (te.kind === "NamedType") {
    // A qualified name was written against another module (`vector::Item`)
    // and already matches the registered (mangled) declaration; an
    // unqualified name is this module's own item when declared here.
    if (!te.name.includes("::") && ctx.scope.types.has(te.name) && ctx.scope.prefix !== "") {
      te.name = ctx.scope.prefix + te.name;
    }
    for (const arg of te.typeArgs) rewriteTypeExpr(arg, ctx);
    return;
  }
  // `dyn Trait` names a trait the same way an impl header does: an
  // unqualified name of this module's trait gains the module prefix.
  if (te.kind === "DynTypeExpr") {
    if (!te.name.includes("::") && ctx.scope.traits.has(te.name) && ctx.scope.prefix !== "") {
      te.name = ctx.scope.prefix + te.name;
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
        rewriteExpr(stmt.cond, ctx, shadowed);
        rewriteBlock(stmt.body, ctx, inner);
        return;
      }
      rewriteExpr(stmt.cond, ctx, shadowed);
      rewriteBlock(stmt.body, ctx, new Set(shadowed));
      return;
    case "LoopStmt":
      // No header expression: only the body's references rewrite, into a
      // scope where the loop (if labeled) shadows nothing extra — labels are
      // not value names.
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
      rewriteBlock(stmt.body, ctx, inner);
      return;
    }
    case "ReturnStmt":
      if (stmt.value !== undefined) rewriteExpr(stmt.value, ctx, shadowed);
      return;
    case "ExprStmt":
      rewriteExpr(stmt.expr, ctx, shadowed);
      return;
    default:
      return; // BreakStmt / ContinueStmt bind nothing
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
      rewritePathExpr(expr, ctx);
      return;
    case "CallExpr":
      rewriteExpr(expr.callee, ctx, shadowed);
      // Explicit type arguments are type positions too: a qualified type
      // inside the list (`deque::new[Job](j)`) rewrites like any annotation.
      if (expr.typeArgs !== undefined) {
        for (const te of expr.typeArgs) rewriteTypeExpr(te, ctx);
      }
      for (const arg of expr.args) rewriteExpr(arg, ctx, shadowed);
      return;
    case "IndexExpr":
      // An index read `obj[i]` (the sugar's node): both the indexed
      // expression and the index itself are ordinary expression positions —
      // `lib::make()[0]` indexes an imported module's call result and
      // `xs[lib::pick(i)]` carries a qualified path inside the brackets —
      // so both sides must ride the same walk as every other expression,
      // or the checker sees the unrewritten `lib::make` path and reports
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
      rewriteStructLit(expr, ctx);
      return;
    case "BlockExpr":
      rewriteBlock(expr, ctx, new Set(shadowed));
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
        rewriteExpr(arm.body, ctx, inner);
      }
      return;
    }
    case "ClosureExpr": {
      const inner = new Set(shadowed);
      for (const param of expr.params) {
        rewriteTypeExpr(param.type, ctx);
        inner.add(param.name);
      }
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

function rewriteStructLit(expr: StructLitExpr, ctx: RewriteContext): void {
  if (!expr.name.includes("::") && ctx.scope.types.has(expr.name) && ctx.scope.prefix !== "") {
    expr.name = ctx.scope.prefix + expr.name;
  }
  if (expr.typeArgs !== undefined) {
    for (const te of expr.typeArgs) rewriteTypeExpr(te, ctx);
  }
  for (const field of expr.fields) rewriteExpr(field.value, ctx, new Set());
  if (expr.base !== undefined) rewriteExpr(expr.base, ctx, new Set());
}

/** Rewrite a pattern's enum references (module-qualified or own-module). */
function rewritePattern(pattern: Pattern, ctx: RewriteContext): void {
  if (pattern.kind !== "VariantPat") return;
  if (pattern.enumName !== undefined) {
    if (pattern.enumName.includes("::")) {
      const head = pattern.enumName.split("::")[0]!;
      if (ctx.scope.allModuleNames.has(head) && !ctx.scope.imports.has(head)) {
        errorAt(
          ctx.diagnostics,
          `module '${head}' is not imported here; imports are not re-exported, add import "${head}${MODULE_EXT}" to this file`,
          pattern.span,
        );
        // Blank the pattern so the checker does not repeat the diagnosis.
        Object.assign(pattern, { kind: "ErrorPat" });
        return;
      }
      if (ctx.scope.failedImports.has(head)) {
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
 * Rewrite a `::` path expression. The first segment decides:
 * - an imported module name → join into the mangled item name
 *   (`vector::helper` used as a value, `vector::Color::Red` as a variant);
 * - this module's own enum name → prefix it (the ordinary `Color::Red`);
 * - any other module name that exists in the project → "not imported" (the
 *   no-re-export law); anything else is left for the checker to report, which
 *   keeps the single-file "unknown enum 'X'" message for plain typos.
 */
function rewritePathExpr(expr: Extract<Expr, { kind: "PathExpr" }>, ctx: RewriteContext): void {
  const segments = expr.segments;
  const head = segments[0]!;
  if (segments.length < 2) return;

  if (ctx.scope.imports.has(head)) {
    if (segments.length === 2) {
      // `vector::helper` used as a value: an IdentExpr with the mangled name.
      // Rewritten in place (the node's parents hold it by identity); the
      // leftover `segments` field is emptied and dropped.
      const record = expr as unknown as Record<string, unknown>;
      record.kind = "IdentExpr";
      record.name = segments.join("::");
      delete record.segments;
      return;
    }
    if (segments.length === 3) {
      // `vector::Color::Red` — collapse the module into the enum name.
      segments[0] = `${head}::${segments[1]}`;
      segments.splice(1, 1);
      return;
    }
    errorAt(
      ctx.diagnostics,
      `path '${segments.join("::")}' has too many segments; at most module::Type::Variant is supported`,
      expr.span,
    );
    return;
  }

  if (ctx.scope.types.has(head)) {
    if (segments.length === 2) {
      if (ctx.scope.prefix !== "") segments[0] = ctx.scope.prefix + head;
      return;
    }
    errorAt(
      ctx.diagnostics,
      `path '${segments.join("::")}' has too many segments; at most module::Type::Variant is supported`,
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
  }
}

// ----------------------------------------------------------------------
// Merging: one flat AST, the root owns main
// ----------------------------------------------------------------------

function mergeModules(state: LoaderState): { module: Module; rootModule: Module } {
  const allModuleNames = new Set<string>();
  for (const info of state.order) {
    if (info.name !== "") allModuleNames.add(info.name);
  }
  for (const scope of state.scopes.values()) {
    scope.allModuleNames = allModuleNames;
  }

  const rootInfo = state.order[0]!;
  const mergedItems: Item[] = [];
  for (const info of state.order) {
    const scope = state.scopes.get(info)!;
    const kept: Item[] = [];
    for (const item of info.ast.items) {
      // The root file owns the entry point; a module's main is a diagnostic
      // and is dropped so the root's main stays the program's main.
      if (info !== rootInfo && item.kind === "FnDecl" && item.name === "main") {
        errorAt(state.diagnostics, "main is only valid in the program's root file", item.nameSpan);
        continue;
      }
      kept.push(item);
    }
    mergedItems.push(...rewriteModule(kept, scope, state.diagnostics));
  }

  const rootAst = rootInfo.ast;
  return {
    module: { kind: "Module", items: mergedItems, span: rootAst.span },
    rootModule: rootAst,
  };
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
 * (`geom::helper` points at `import "geom/vec";`). Undefined when the host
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

  // The build's feature gates ride the check stage: `build.simd = false`
  // (EmitOptions) rejects every SIMD builtin call at its site, so a profile
  // that turns the surface off is enforced where the calls are written.
  // The unit hints ride with them: the checker's forgotten-import diagnostic
  // ("std/text exists but is not imported") reads the table built below.
  const moduleHints = unitImportHints(options.dependencyUnits);
  const checked = checkModule(module, state.diagnostics, {
    simdDisabled: options.build?.simd === false,
    ...(moduleHints !== undefined ? { moduleHints } : {}),
  });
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
