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
import { Module } from "./ast.js";
import { CheckResult } from "./checker.js";
import type { EmitOptions } from "./wasm/emit.js";
import { Diagnostic, Span } from "./span.js";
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
     * Internal switch for the self-tail-recursion IR pass (default on). Test
     * code passes false to compile the plain recursive form for comparison.
     */
    tailCallOpt?: boolean;
    /**
     * Build-time emit options (see EmitOptions): the OOM reporting mode and
     * the linear-memory shape (initial pages, maximum, fixed-size mode), plus
     * the module name and compiler version the custom sections record. Absent
     * means the defaults: OOM through the trap record, 1 initial page, no
     * maximum.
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
/** Which loaded module contains a composite offset (for diagnostic files). */
export declare function moduleAtOffset(modules: ProjectModuleInfo[], offset: number): ProjectModuleInfo;
/**
 * The module a diagnostic belongs to, and the diagnostic rewritten into that
 * file's own coordinates (root-file diagnostics keep their offsets, since the
 * root sits at composite offset 0). Callers format with
 * `formatDiagnostic(module.source, local, module.path)` to get true per-file
 * line/column numbers and snippets.
 */
export declare function locateDiagnostic(diag: Diagnostic, modules: ProjectModuleInfo[]): {
    module: ProjectModuleInfo;
    local: Diagnostic;
};
/**
 * Build a multi-file project: resolve every import, flatten the modules into
 * one AST and run the checker over it. Diagnostics (parse, driver, and check)
 * come back in composite-source coordinates with `file` set per module.
 */
export declare function buildProject(source: string, options?: ProjectOptions): ProjectCheck;
//# sourceMappingURL=project.d.ts.map