/**
 * Multi-file project driver for rho (`import "vector";`).
 *
 * The law, as implemented here:
 * - An import is `import "vector";` at the top level of a file, and it names
 *   a MODULE, never a file: the `.rho` spelling is refused outright. A module
 *   is a file `x.rho` or a directory `x/` holding the entry file `mod.rho`
 *   beside its sibling units. The path resolves relative to the importing file's
 *   directory first, then the enclosing package's root, then the dependency
 *   the first path segment names; the module's NAME is the path's last
 *   segment, or the alias the import spells (`import "std/json" as j;` names
 *   it `j` in this file). A name must be a usable identifier (not a keyword,
 *   not `Option`/`Result`, which would hijack built-in `.` paths), and an
 *   alias must not collide with a top-level item of its file.
 * - A directory is a module only when it holds `mod.rho`; without one it is
 *   a plain folder of file modules (`src/geom/vec.rho` stays
 *   `import "geom/vec"`). The files of a directory module share ONE
 *   namespace — a split is cut and paste, no import edits, call sites
 *   unchanged — and two declarations of one name that this build KEEPS are
 *   an error naming both files: the selection law runs first, so opposite
 *   cfg variants across the files are one definition per build, and only
 *   co-selected duplicates refuse. Diagnostics keep per-file positions.
 *   A directory module's sibling units include its SUB-MODULES, the `s/`
 *   directories holding an entry `mod.rho`: their files join the same
 *   namespace (the split stays cut and paste), and a sub-module imports as
 *   its own module (`import "geom/linalg/vec";`) over the enclosing
 *   module's namespace minus the enclosing entries — the cut-and-paste
 *   names its files spell resolve the same way they do through the parent.
 *   Importing a file inside a module (`import "json/parser"`) is refused:
 *   the files of a module are not modules, the module is — a sub-module
 *   (a directory with its own entry) is the one nested shape that imports.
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
 *   `import "geom/vec";` resolves the rest of the path under that root.
 *   The name is explicit in the import; a bare `import "vec";` never
 *   reaches into a dependency.
 * - Candidates are tried in law order: the importing file's directory first,
 *   then the enclosing package's root (the importing file's scope
 *   directory), then the root of the package the importing file itself
 *   lives in (the dependency root that prefixes its path — a package's own
 *   nested files reach their siblings by bare name), then the named
 *   dependency's root; at each location the file
 *   module `x.rho` answers first, then the directory module `x/mod.rho`. An
 *   import must resolve to EXACTLY ONE module — when several candidates
 *   answer, that is a compile error naming them all.
 * - The standard library is an ordinary package: a project that imports
 *   `std/json` declares it in rho.toml (`std = { package = "@play-rho/std",
 *   version = "…" }`) and installs it with npm, exactly like any other
 *   dependency. The compiler has no opinion about any name — routing is
 *   the same first-segment law as any dependency, a host injects nothing,
 *   and a project that declares no dependency sees no route for it.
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

import { generateLinkDepSurface, type LinkDependency, type LinkDepSurface } from "./linkdeps.js";
import {
  BlockExpr,
  ConstParamDecl,
  DestructurePattern,
  Expr,
  ExtDecl,
  FnDecl,
  ImplDecl,
  ImportDecl,
  Item,
  Module,
  Param,
  Pattern,
  Stmt,
  StructLitExpr,
  TraitDecl,
  TypeExpr,
} from "./ast.js";
import { checkModule, CheckResult } from "./checker.js";
import { CORE_BUILTINS_ENTRY, CORE_BUILTINS_FILES } from "./core-builtins.js";
import { CORE_RAW_ENTRY, CORE_RAW_FILES, CORE_RAW_IMPORT_PATH } from "./core-raw.js";
import type { FunctionReuseCache } from "./incremental.js";
import { lintModule, lintVoiceFor, redundantCastLints, unwrapOrLints, type LintOptions } from "./lints.js";
import { attachedDocRun } from "./doc-text.js";
import { scanComments, type CommentToken } from "./lexer.js";
import { parse } from "./parser.js";
import type { EmitOptions } from "./wasm/emit.js";
import { simdSurfaceEnabled } from "./features.js";
import { SHARED_REGION_ORPHAN_MESSAGE, attributesSelect, buildTarget, cfgSelectionFeatures, enabledFeatures, firstFailingCfg } from "./capabilities.js";
import { makeSpan, Diagnostic, DiagnosticExtra, Span, makeError, makeWarning } from "./span.js";
import { locateDiagnostic, moduleAtOffset } from "./host.js";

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
   * TRAP_SOURCE_NAME in ir.ts) and spelled by every baked string the
   * lowering composes from a path (the Result-main Err epilogue's
   * ` at <file>:<line>:<col>` suffix), when either should differ from the
   * display path: a caller whose display path varies with the working
   * directory (manifest commands printing paths relative to the caller)
   * passes a stable identity here so the emitted module stays
   * byte-identical across invocations. Defaults to `path`.
   */
  modulePath?: string;
  /**
   * The base the source map's `"paths"` spelling (`build.sourcemapSources`)
   * makes `sources` relative to — the package root as a display path
   * (forward slashes). A file under it maps to its path relative to the
   * base (`src/main.rho`); one outside it (an installed dependency's
   * source) maps to its lexical relative spelling (`../..` climbs included)
   * so no absolute or machine-shaped path ever rides a published map.
   * Absent: the root file's own directory is the base. Read only when the
   * build spells `sourcemapSources: "paths"`.
   */
  sourcemapSourcesRoot?: string;
  /**
   * Resolve one import candidate to a module, or null when nothing answers.
   * `path` is the candidate FILE path the candidate law built — always a
   * file path: `x.rho` (the file module) or `x/mod.rho` (a directory
   * module's entry) — spelled as written for a candidate under the importing
   * file's directory (the host joins it against that directory), or the
   * lexically joined candidate path (a rooted display path, resolvable
   * without the importing file's directory — spelled with a leading `./`
   * when the root rendered itself relative, so the two shapes never
   * collide) for a candidate under a package or dependency root;
   * `importingFile` is the display path of the file containing the import.
   * The answer is the FILE'S SOURCE TEXT for a single-file answer — or a
   * `{ source, display }` located answer, where `display` is the display
   * path the host actually read, so two candidate spellings that reach one
   * file (an as-written climb and a scope root's join) count as the one
   * module they are — or a ResolvedModule — the entry plus the sibling
   * units — when the candidate is a directory module's entry and the host
   * can enumerate its files. A plain string answer for an `x/mod.rho` probe
   * means the directory module carries its entry alone (the host cannot
   * enumerate siblings); disk hosts enumerate.
   */
  resolve?: (path: string, importingFile: string) => string | LocatedSource | ResolvedModule | null;
  /** Observe each import encountered: the importing file and the path as written. */
  onPath?: (importingFile: string, path: string) => void;
  /**
   * The binary dependencies the build links through the doors (the link
   * slices' consumer path): each names a precompiled `*.wasm` whose own
   * `rho_abi` section spells the surface. An import whose path names one
   * binds the SYNTHESIZED surface module (generateLinkDepSurface's externs
   * under the `rho.link.<name>` import key) — the consumer's calls
   * type-check against the signatures the dependency shipped and lower to
   * imports of its `$name` doors; the CLI prunes the dependency module to
   * the doors the program reaches before anything ships. The compile
   * receives bytes and reports the door surface — no file IO here.
   */
  linkDeps?: LinkDependency[];
  /**
   * The project's dependency scopes, as resolved from the rho.toml manifests
   * by the host (the CLI and the LSP read and validate them; this driver only
   * routes with the result). Index 0 is the root project whose manifest
   * directory owns the compiled sources; each further scope is a dependency
   * that declares its own rho.toml — only rho.toml opts a package into rho
   * source consumption, so a host refusing manifest-less dependency roots
   * never hands the driver an un-manifested scope. A file's scope is the
   * deepest scope whose directory prefixes its display path, and that
   * scope's table — never another project's — routes the file's `name/…`
   * imports. Absent: every import resolves against the importing file's
   * directory only.
   */
  scopes?: ProjectScope[];
  /**
   * The units each dependency offers, as the host enumerated them: keyed by
   * the dependency's route name (`"std"` included), the `.rho` stems directly
   * under its root. A qualified reference whose first segment names no module
   * in scope consults this table so the diagnostic can say the unit exists —
   * "unknown name 'text' — std/text exists but is not imported; add
   * 'import \"std/text\";'" instead of the bare "unknown enum 'text'" a
   * forgotten `import "std/text";` produces. Absent (the in-memory
   * API's default): no unit is known, and the plain unknown-name wording
   * stands — a typo never gets a false hint.
   */
  dependencyUnits?: ReadonlyMap<string, readonly string[]>;
  /**
   * Collect the loop vectorizer's per-loop remarks (vec.ts) onto the
   * result's `vectorizeReport`: the loops that vectorized (window width,
   * lane family, shape) and the loops that stayed scalar with the reason.
   * A diagnostic surface only — never a gate; the compiled bytes are
   * identical with and without it.
   */
  vectorizeReport?: boolean;
  /**
   * Internal switch for the self-tail-recursion IR pass (default on). Test
   * code passes false to compile the plain recursive form for comparison.
   */
  tailCallOpt?: boolean;
  /**
   * Internal switch for the borrow-sandwich IR pass (default on): the paired
   * increment/decrement elision around borrow-only reads of heap locals
   * (oir/borrow.ts). Test code and the lab A/B harness pass false to keep the
   * `dup`/`drop` pairs the pass would delete, so both sides of the record
   * ride one compiler.
   */
  borrowSandwichOpt?: boolean;
  /**
   * Internal switch for the indexed-element read's retained-window elision
   * (default on): the element get marked `borrowResult` and the read temp's
   * drop deleted where the window law pins the array slot (oir/borrow.ts).
   * Test code and the lab A/B harness pass false to keep the get's
   * retain/release pair, so both sides of the record ride one compiler.
   */
  elementGetBorrowOpt?: boolean;
  /**
   * Internal switch for the bounds pass's one-time loop prelude (default
   * on): the pre-loop min-length chain that proves a parameter-bounded
   * loop's element windows and renames its per-element checks away
   * (oir/bounds.ts route B), with every window proof that rides the chain.
   * Test code and the lab A/B harness pass false to keep those loops'
   * per-element checks, so both sides of the param-bound tax's A/B record
   * ride one compiler.
   */
  boundsPreludeOpt?: boolean;
  /**
   * Internal switch for the invariant-seed prelude (default on): the
   * seed-slot chain and the +1 twin counters of route B (oir/bounds.ts) —
   * a loop whose counter seeds from one loop-invariant row
   * (`for i in lo..hi`, the merge tails' `dst[k] = src[i]`) gains the
   * one-time chain spelled against that row, the checked spelling's three
   * trap regimes included, and its per-element checks rename away. Test
   * code and the lab A/B harness pass false to keep the constant-seed
   * chains alone, so both sides of the cure's A/B record ride one
   * compiler.
   */
  boundsSeedOpt?: boolean;
  /**
   * Internal switch for the read-only user call's borrowed rewrite (default
   * on): the callee whose first parameter the escape analysis proves never
   * stored enters `borrowedRecv` and every dup-shaped call site names the
   * source local under `borrowRecv` (oir/borrow.ts) — `self.report()` inside
   * a mut body costs no retain/release pair. Test code and the lab A/B
   * harness pass false to keep the owned pairs, so both sides of the record
   * ride one compiler.
   */
  readOnlyCallOpt?: boolean;
  /**
   * Internal switch for the read-only heap parameters' borrowed rewrite
   * above position 0 (default on): the callee whose every heap parameter
   * the escape analysis proves never stored enters `borrowedRecv` on all of
   * them and every dup-shaped call site names the source locals under
   * `borrowArgs` (oir/borrow.ts) — a read-only cross-call parameter costs no
   * retain/release pair. Test code and the lab A/B harness pass false to
   * keep the owned pairs, so both sides of the record ride one compiler.
   */
  readOnlyParamsOpt?: boolean;
  /**
   * Internal switch for the division-by-constant strength reduction (default
   * on): the multiply-high + shift rewrite of `x / const` and `x % const`
   * (lower/binary.ts). Test code and the lab A/B harness pass false to keep
   * the native division, so both sides of the i64-division record ride one
   * compiler.
   */
  strengthDivRemOpt?: boolean;
  /**
   * Internal switch for the field-path element-access binding (default on):
   * the loop-preheader binder that lowers `y.data[i]` through the borrowed
   * binding the local-binding spelling makes (lower/fieldbind.ts). Test
   * code and the lab A/B harness pass false to lower every field-path
   * access through the ordinary owned walk, so both sides of the
   * field-path tax's A/B record ride one compiler.
   */
  fieldPathBindOpt?: boolean;
  /**
   * Internal switch for the monomorphized trait leaf's flat inline (default
   * on): the borrowed-ABI admission and no-frame substitution for
   * `d.load(a, i)`-shaped trait impl methods (inline.ts). Test code and the
   * lab A/B harness pass false to keep every trait-method call, so both
   * sides of the trait-call tax's A/B record ride one compiler.
   */
  traitLeafInlineOpt?: boolean;
  /**
   * Internal switch for the plain-site leaf borrow (default on): the
   * facts-summaried admission that splices a monomorphized generic (or
   * plain) leaf with heap arguments flat at its plain call sites — no
   * frame, no region, no per-element retain/release (inline.ts, the
   * generic-leaf tax's cure). Test code and the lab A/B harness pass false
   * to keep the region path's argument transfer at every plain-call leaf
   * site, so both sides of the generic-leaf tax's A/B record ride one
   * compiler.
   */
  leafBorrowInlineOpt?: boolean;
  /**
   * Internal switch for the borrowed region binding (default on): the
   * spliced callee's heap parameter whose structural mention law and
   * dup-shaped transfer both hold binds as a borrowed read — no argument
   * dup, no region frame-end release (inline.ts, the wrapper-chain cure's
   * lever). Test code and the lab A/B harness pass false to keep the
   * region path's owned move at every spliced site, so both sides of the
   * wrapper-chain A/B record ride one compiler.
   */
  borrowBindingsInlineOpt?: boolean;
  /**
   * Internal switch for the interprocedural devirtualization pass (default
   * on): the callee whose provable arguments the caller-side facts carry is
   * specialized per argument set and the clone's dispatches rewrite direct
   * (devirt-inter.ts, with its paired second inline round). Test code and
   * the lab A/B harness pass false to keep the indirect form, so both sides
   * of the record ride one compiler; the off build is the pass's
   * byte-identity baseline. Both opt levels run the pair — the switch is the
   * A/B harness's, not a level dial.
   */
  devirtInterOpt?: boolean;
  /**
   * Build-time emit options (see EmitOptions): the OOM reporting mode and
   * the linear-memory shape (initial pages, maximum, fixed-size mode), the
   * feature gates (the SIMD builtin surface), plus the module name and
   * compiler version the custom sections record. Absent means the defaults:
   * OOM through the trap record, 1 initial page, no maximum, SIMD available.
   */
  build?: EmitOptions;
  /**
   * The project's own feature switches (the manifest's `[features]` table,
   * the `[unit.features]`-style selection the conditional-compilation law
   * selects against): `declared` names the vocabulary `#[cfg(name)]` accepts
   * beside the wasm feature tiers, `enabled` the subset this build compiles
   * in — an item under `#[cfg(name)]` compiles only when `enabled` carries
   * `name`, an item under `#[cfg(not(name))]` only when it does not. The
   * emitted module's bytes depend on the set (a compiled-out item's code and
   * literals never reach them); the set never records into the module's
   * `rho_abi` section — a project feature is a source-selection switch, not
   * an engine tier, and no host probes for it. Absent: the cfg vocabulary is
   * the tiers alone, exactly as a no-manifest build spells it.
   */
  unitFeatures?: { declared: readonly string[]; enabled: readonly string[] };
  /**
   * The optimization level (`rho run --opt`, `rho build --opt`). `"speed"`
   * (the default) is the release pipeline, byte for byte; `"size"` runs
   * the same pipeline with the unroll passes off and the inline budgets at
   * half; `"none"` skips every optimizing IR pass and keeps only the
   * semantically required shape (lowering, the tail-call rewrite behind the
   * language's constant-stack recursion law, the deterministic RC
   * insertion, the balance verifier) — the level a compiler bug is
   * debugged against.
   * The levels decide only which passes run: a program's observable result
   * is the same at every level (the corpus identity pins hold it), and the
   * level is orthogonal to the debug/release profile (the build
   * configuration), which decides what the passes emit, not which run.
   */
  opt?: "none" | "size" | "speed";
  /**
   * The lint voice (see LintOptions): which modules the documentation and
   * style lints run over. `rho lint` names its per-file targets; the LSP
   * names the open buffer; a std-unit root carries the doc lints by itself.
   * Absent: no lint voice — `rho check` and `rho build` report exactly the
   * warnings they always did.
   */
  lints?: LintOptions;
  /**
   * The host's function-reuse cache (`incremental.ts`), held across rebuilds
   * of one project — the watch loop's or a dev server's. When present, the
   * lowering stage fingerprints every function's lowering inputs and re-lowers
   * only the functions whose inputs moved (an edited function and, through the
   * recursive callee fingerprints, its callers); every other function replays
   * its recorded lowering, verified against the running module state and
   * rolled back to a fresh lowering on any mismatch. The incremental module is
   * pinned byte-identical to a from-scratch compile. Absent (the default),
   * every compile lowers everything. In-process only: nothing persists to the
   * compile cache's directory, and instrumented builds (`debug: "full"`)
   * never reuse.
   */
  reuse?: FunctionReuseCache;
  /**
   * The host's parsed-module supply: a cache of units' parse results the
   * loader consults before it parses, and reports its own fresh parses to.
   * The reload-heavy hosts — the language server above all — re-resolve the
   * same import closure on every keystroke, and a unit whose text has not
   * moved must not be re-lexed and re-parsed each time; the changed unit
   * parses fresh exactly as before. Each entry is one file's parse result
   * (see ParsedModuleEntry); the loader validates every candidate against
   * the text it is about to serve and the build's cfg vocabulary, so a
   * stale or foreign entry can never reach a compile — the host's own
   * invalidation (mtime, buffer text, content hash) is the first net, this
   * check the second. Absent: every file parses fresh, exactly as before.
   * Node-free: the interface is plain data and callbacks, and the loader
   * never mutates an entry it was given (a consumed AST enters the run as a
   * structural copy), so a host may share one cache across compiles and
   * threads that never touch each other's objects.
   */
  parsedModules?: ParsedModuleCache;
}

/**
 * One entry of the parsed-module supply: one file's parse result, exactly
 * as the loader's own fresh parse of the same text would produce it — the
 * parsed module with file-local spans and the `///` doc runs attached, and
 * the parse's own diagnostics (a cached unit replays them shifted like
 * fresh ones, so a parse error on an unchanged import republishes). The
 * identity fields are the loader's validation law: the entry is trusted
 * only when its `source` is the exact text being served and its
 * `declaredFeatures` is the build's own cfg vocabulary.
 */
export interface ParsedModuleEntry {
  /** The exact source text this parse consumed. */
  source: string;
  /**
   * The declared cfg vocabulary the parse accepted
   * (`ProjectOptions.unitFeatures.declared`), when the build spelled one.
   * The parser refuses an unknown project name in a `#[cfg]` key against
   * this list, so the same text parses differently under a changed
   * manifest — an entry recorded under one vocabulary never serves a build
   * that spells another.
   */
  declaredFeatures?: readonly string[];
  /** The parsed module: file-local spans, doc runs attached. */
  ast: Module;
  /** The parse's own diagnostics, file-local (possibly empty). */
  diagnostics: readonly Diagnostic[];
}

/**
 * The parsed-module supply's two verbs. `get` answers the host's candidate
 * for a display path (or undefined); the loader validates the candidate
 * against the served text and vocabulary and parses fresh on any mismatch.
 * `put` records a fresh parse the loader itself just made — the entry is
 * the loader's own object, handed over on the law that the host stores it
 * verbatim and never mutates it; the loader never mutates it afterwards
 * (the run's own AST is a structural copy of it). The supply answers per
 * display path: the same file reached through two candidate spellings is
 * one path, one entry.
 */
export interface ParsedModuleCache {
  /** The host's candidate for `path`, or undefined. */
  get(path: string): ParsedModuleEntry | undefined;
  /** Record the loader's fresh parse of `path`. */
  put(path: string, entry: ParsedModuleEntry): void;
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
   * The MODULE's internal name: the module's stem (the import path's last
   * segment), kept unique project-wide with a `$N` suffix when distinct
   * modules share a stem. It prefixes the merged program's mangled item
   * names (`vector.Item`) — the root file's own items stay unqualified. The
   * name an importing FILE writes is its own binding (the import's alias or
   * the stem); see ProjectImportInfo.
   */
  name: string;
  /** The FILE's stem — the display path's last segment without `.rho`. */
  stem: string;
  /** Display path: the root path as given, or the lexically joined candidate path. */
  path: string;
  /** Offset of this file's first character inside the composite source. */
  base: number;
  source: string;
  imports: ProjectImportInfo[];
  /**
   * True when this file is its module's ENTRY: a file module's single file,
   * or a directory module's `mod.rho` — the file whose leading `///` run is
   * the module doc (see the module-doc law). The root file is always an
   * entry.
   */
  isModuleEntry?: boolean;
  /**
   * Span (root-file coordinates) of the root-level import that pulled in this
   * module, directly or transitively; the root itself has none. Editors use
   * it to surface a nested module's diagnostics on an import line.
   */
  rootImportSpan?: Span;
  /** The parsed (span-shifted) AST of this file, as it enters the merge. */
  ast: Module;
  /**
   * The parse's own comment stream — file-local offsets, source order, the
   * records `scanComments` would return — present only when this load
   * FRESHLY parsed the file. A supplied parse (the host's parsed-module
   * cache) replays its recorded AST and carries none; a comment-reading
   * pass over this file then runs its own scan exactly as before. The
   * doc-attach pass and the comment-reading lints consume it so a load never
   * tokenizes a file twice.
   */
  comments?: CommentToken[];
}

/**
 * One file of a resolved module, as the host's resolver answers it: the
 * display path the loader records (diagnostics name it) and the source text.
 */
export interface ResolvedModuleFile {
  path: string;
  source: string;
  /**
   * The wasm import fields a synthesized module's externs bind (extern rho
   * name -> field): the link dependencies' surface module spells its
   * `$name` doors this way — the same channel the WASI shims' plain names
   * ride. Absent for every real file, whose externs bind under their
   * declared names.
   */
  externWasmFields?: ReadonlyMap<string, string>;
}

/**
 * A resolved directory module: the entry file's display path plus every file
 * of the module — the entry first, then its sibling units. A file module
 * needs no wrapper: the resolver answers the file's source text directly.
 */
export interface ResolvedModule {
  /** The entry file's display path — the module's identity. */
  entry: string;
  /** The entry first, then each sibling unit of the directory module. */
  files: ReadonlyArray<ResolvedModuleFile>;
}

/**
 * A file-module answer that names where the file lives: `display` is the
 * display path the host actually read. One physical file can answer two
 * candidate spellings — the import as written beside the importing file,
 * and the same file under a scope root's join — and the driver counts the
 * answers as the one module they are by this display. A host that cannot
 * canonicalize answers the bare source string and the candidate spellings
 * stand on their own.
 */
export interface LocatedSource {
  /** The file's source text. */
  source: string;
  /** The display path the host read — the module's identity. */
  display: string;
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

export type { LinkDependency } from "./linkdeps.js";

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
    // An indexed loop over a pre-sized result: the same array `map` builds,
    // without the per-element closure call.
    const out = new Array<unknown>(value.length);
    for (let i = 0; i < value.length; i++) out[i] = shiftSpans(value[i], base);
    return out as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const keys = Object.keys(source);
    const out: Record<string, unknown> = {};
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]!;
      out[k] = shiftSpans(source[k], base);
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

/**
 * Attach each top-level declaration's `///` doc run to its AST node: the
 * contiguous run ending on the line directly above the declaration
 * (`doc-text.ts`'s convention), joined with `\n`. FnDecl, StructDecl and
 * EnumDecl carry it; the other item kinds have no doc slot (a trait's or
 * impl's items are not the compiled module's surface — `rho doc` and the
 * lints keep their own scans for those). A reverse walk per item over the
 * comments — the pass is O(comments + items). The comments come from the
 * caller's own parse when it collected them (`ParseOptions.onComment` — the
 * records are byte-identical to `scanComments`, the same lexer emits them
 * file-locally in source order); a caller without a threaded array falls
 * back to one scanComments pass, exactly as before. Shared with the
 * single-file fast path in index.ts (the barrel), which parses without the
 * loader. `base` is the coordinate space the items' spans were born in
 * (0 for a file-local parse): the comments read file-local offsets, so a
 * born-composite parse subtracts its base here.
 */
export function attachDocRuns(
  source: string,
  items: Module["items"],
  base = 0,
  comments?: readonly CommentToken[],
): void {
  const scanned = comments ?? scanComments(source);
  if (scanned.length === 0) return;
  for (const item of items) {
    if (item.kind !== "FnDecl" && item.kind !== "StructDecl" && item.kind !== "EnumDecl") continue;
    const run = attachedDocRun(source, scanned, item.span.start - base);
    if (run !== undefined) item.doc = run.join("\n");
  }
}

function errorAt(
  diags: Diagnostic[],
  message: string,
  span: Span,
  code = "E0200",
  extra?: DiagnosticExtra,
): void {
  const diag = makeError(message, span, code);
  if (extra?.data !== undefined) diag.data = extra.data;
  diags.push(diag);
}

function warnAt(diags: Diagnostic[], message: string, span: Span, code?: string): void {
  diags.push(makeWarning(message, span, code));
}

// ----------------------------------------------------------------------
// Loading: resolve imports, detect cycles, shift spans
// ----------------------------------------------------------------------

interface LoaderState {
  options: ProjectOptions;
  /** Loaded FILES by display path, root first in load order. */
  order: ProjectModuleInfo[];
  /**
   * Loaded MODULES by their entry file's display path — the module identity
   * law: the same module loaded twice (through any spellings or aliases) is
   * one module.
   */
  modules: Map<string, ModuleRecord>;
  /** Modules in load order; index 0 is the root file's module. */
  moduleOrder: ModuleRecord[];
  /** The completion rank handed to each module as its load finishes. */
  completeCounter: number;
  /** Internal names already handed out, for the `$N` disambiguation. */
  usedNames: Set<string>;
  /** Per-file name sets for the rewriter, parallel to `order`. */
  fileScopes: Map<ProjectModuleInfo, FileScope>;
  /** The module each loaded file belongs to, parallel to `order`. */
  moduleOf: Map<ProjectModuleInfo, ModuleRecord>;
  /**
   * The names a file declared that an EARLIER file of the same module
   * already declared (the cross-file duplicate law's drops): the E0208 is
   * the loader's, and the later declaration never reaches the merge.
   */
  duplicateNames: Map<ProjectModuleInfo, Set<string>>;
  /** Modules whose load is still in progress (the DFS stack), for cycles. */
  stack: string[];
  diagnostics: Diagnostic[];
  /**
   * The dependency scopes with display paths normalized (forward slashes, no
   * trailing slash); index 0 is the root project. Empty when no scopes were
   * given: every import resolves against the importing file's directory.
   */
  projectScopes: ProjectScope[];
  /**
   * The link dependencies' synthesized surfaces, by dependency name: built
   * once (the dep's section is the truth), bound by every import that names
   * the dependency, and loaded as one virtual module per dependency.
   */
  linkDepSurfaces: Map<string, LinkDepSurface>;
  /**
   * The generic items each link dependency offers over the link, by the
   * VIRTUAL MODULE's internal name — the inventory the checker's
   * unknown-name diagnostics consult for the E0204 refusal (an unlisted
   * instantiation names the two fixes instead of a plain undefined name).
   */
  linkDepGenericItems: Map<string, string[]>;
  /**
   * The build's enabled feature set (the `[build].features` list spelled
   * exactly; the default surface when the build spells none). The selection
   * law reads it: `#[cfg]` attributes select against it, `#![requires]`
   * module contracts check against it.
   */
  features: readonly string[];
  /**
   * The project features (the manifest's `[features]` table), when the build
   * carries one: `declared` is the name vocabulary the parser accepts in
   * `#[cfg(...)]` beside the wasm tiers; `enabled` is the subset this build
   * compiles in (the table's default-on names plus the host's additions).
   * Absent — the single-file, no-manifest spelling — the cfg vocabulary is
   * the tiers alone, exactly as before.
   */
  unitFeatures?: { declared: readonly string[]; enabled: readonly string[] };
  /**
   * The build's target (the `[host].target` name; `wasm` when the build
   * spells none). The selection law reads it: `#[cfg(target(name))]`
   * attributes select against it, and the target-arm fallback law (E0320)
   * names it in the refusal.
   */
  target: string;
  /**
   * The `#[cfg]`-dropped names, keyed by the merged name a use spells (the
   * module prefix applied) -> the variant spelling that names the drop. The
   * checker's unknown-name diagnostics consult it so a use of a dropped
   * name is the ordinary undefined-name error naming the variant.
   */
  cfgDropped: Map<string, string>;
}

/**
 * One loaded module: a file module (one file, the entry) or a directory
 * module (the `mod.rho` entry beside its sibling units). The module's files
 * share ONE namespace — the scope below is the merged law — and the module's
 * name (the import path's last segment) is what an import binds.
 */
interface ModuleRecord {
  /** The module's internal name: the stem, `$N`-disambiguated when shared. */
  name: string;
  /** The module's name: the import path's last segment. */
  stem: string;
  /** The entry file's display path — the module's identity. */
  entryPath: string;
  /** The merged namespace the module's files share (see ModuleScope). */
  scope: ModuleScope;
  /** The module's files, entry first, in load order. */
  files: ProjectModuleInfo[];
  /**
   * The first declaration of each top-level name across the module's files,
   * for the cross-file duplicate law: a second file declaring the name is
   * E0208 naming both files, and its declaration drops.
   */
  firstDecl: Map<string, { file: ProjectModuleInfo; kind: string; nameSpan: Span }>;
  /**
   * The module's completion rank in the load's DFS: dependencies complete
   * before their importers (the rank climbs once per finished module), so a
   * phase that needs one module's tables before another's items — the impl
   * collection's dependency-first law — reads this instead of the merged
   * order, which is pre-order ENTRY and puts an importer ahead of its own
   * imports.
   */
  completeOrder: number;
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
 * `import "vec";` never reaches into a dependency.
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
    modules: new Map(),
    moduleOrder: [],
    completeCounter: 0,
    usedNames: new Set(),
    fileScopes: new Map(),
    moduleOf: new Map(),
    duplicateNames: new Map(),
    stack: [],
    diagnostics: [],
    projectScopes: (options.scopes ?? []).map((scope) => ({
      dir: normalizeScopeDir(scope.dir),
      dependencies: scope.dependencies.map((dep) => ({
        name: dep.name,
        root: normalizeScopeDir(dep.root),
      })),
    })),
    linkDepSurfaces: new Map(),
    linkDepGenericItems: new Map(),
    // The selection set is the wasm tiers plus the enabled project features:
    // one list the `#[cfg]` law reads, the two vocabularies joined (a
    // `requires` contract still spells a tier alone — the parser refuses a
    // project name there — so a project name in this list never reaches a
    // recorded ABI feature).
    features: [...cfgSelectionFeatures(options.build), ...(options.unitFeatures?.enabled ?? [])],
    target: buildTarget(options.build),
    ...(options.unitFeatures !== undefined ? { unitFeatures: options.unitFeatures } : {}),
    cfgDropped: new Map<string, string>(),
  };

  // The root file's stem keeps it reachable in cycle detection (a file
  // importing the root's path re-enters it), but the root's items are
  // always unqualified: `prefix` below stays "" for the root.
  const rootStem = options.path !== undefined ? stemOf(options.path) : "";
  loadModule(
    state,
    rootStem,
    options.path ?? "<root>",
    [{ path: options.path ?? "<root>", source }],
    undefined,
    undefined,
  );
  // core.builtins rides EVERY compile: the builtin
  // method surface's rho source, embedded in the compiler, loaded after the
  // root and its imports — the position the placement law wants (the module
  // is there whether or not anything reaches it) without moving a single
  // existing offset. The root's file keeps its spans (every byte pin holds,
  // byte for byte), the imports keep theirs, and the builtins' own spans
  // sit at the composite's end. Nothing dispatches into the module yet: its
  // functions are generic reference implementations of the method families
  // rho can spell, they never monomorphize in a program that cannot name
  // them, and the reachability walk tree-shakes them whole — the emitted
  // module is unchanged. The dispatch flip (which lowers a method's call
  // sites into the matching monomorphized instance) lands one method at a time;
  // spec/internals/core-builtins.md carries the census and the plan. The
  // module identity is a synthetic display path no host resolver can answer
  // (dependency displays are absolute; local ones carry the project's own
  // directory), so this load cannot deduplicate against a project's own
  // file, and a user module named `builtins` still binds cleanly (the
  // loader's `$N` suffix law de-duplicates module names).
  loadModule(state, "builtins", CORE_BUILTINS_ENTRY, CORE_BUILTINS_FILES, undefined, undefined);
  return state;
}

/**
 * The unique internal name for a loaded module: its stem, or the stem with a
 * `$N` suffix when a DIFFERENT module already took the plain stem. `$` cannot
 * appear in a rho identifier (stems and aliases are identifier text), so the
 * suffixed name can never collide with a user-written module binding.
 */
function internalNameFor(state: LoaderState, stem: string): string {
  if (!state.usedNames.has(stem)) return stem;
  let n = 2;
  while (state.usedNames.has(`${stem}$${n}`)) n++;
  return `${stem}$${n}`;
}

/**
 * Load one module: the entry file plus, for a directory module, its sibling
 * units. The module's identity is its entry file's display path — the same
 * module loaded twice (through any spellings or aliases of the imports that
 * reached it) is one module; re-entering it through the current DFS chain is
 * a circular import. Every file parses into its own ProjectModuleInfo (its
 * own composite base, its own per-file diagnostics), and the files share one
 * namespace: the top-level names all land in the module's scope, and a name
 * a LATER file declares again is E0208 naming both files, its declaration
 * dropped.
 *
 * Returns the module's record — the existing one for a repeat load — or
 * undefined only when the entry display path is already registered AND the
 * load refused; callers bind the import to `record.name` either way.
 */
function loadModule(
  state: LoaderState,
  stem: string,
  entryPath: string,
  files: ReadonlyArray<ResolvedModuleFile>,
  viaImport: ImportDecl | undefined,
  rootImportSpan: Span | undefined,
): ModuleRecord | undefined {
  // Module identity is the resolved entry file: the same display path loaded
  // twice is one module, whatever the spellings or aliases of the imports
  // that reached it.
  const existing = state.modules.get(entryPath);
  if (existing !== undefined) {
    const span = viaImport?.span ?? { start: 0, end: 0 };
    const chainIndex = state.stack.indexOf(existing.name);
    if (chainIndex !== -1) {
      // An ancestor of the same module: a cycle through the current chain.
      const chain = [...state.stack.slice(chainIndex), existing.name].join(" -> ");
      errorAt(state.diagnostics, `circular import: ${chain}`, span);
    }
    // Off the stack: a repeat import of the same module — one module, bound
    // again under whatever name this import spells. Nothing to load.
    return existing;
  }

  const name = internalNameFor(state, stem);
  state.usedNames.add(name);
  const scope: ModuleScope = {
    name,
    prefix: state.moduleOrder.length === 0 ? "" : `${name}.`,
    types: new Set(),
    fns: new Set(),
    consts: new Set(),
    traits: new Set(),
    pubItems: new Set(),
    externs: new Set(),
    allModuleNames: new Set(), // filled once the whole project is loaded
    intrinsic: entryPath === CORE_RAW_ENTRY,
  };
  const record: ModuleRecord = {
    name,
    stem,
    entryPath,
    completeOrder: 0,
    scope,
    files: [],
    firstDecl: new Map(),
  };
  state.modules.set(entryPath, record);
  state.moduleOrder.push(record);
  state.stack.push(name);

  // Each file: its own base, its own parse, its own import loop; the shared
  // namespace accumulates across the files in load order.
  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    loadModuleFile(state, record, file, {
      isEntry: i === 0,
      viaImport: i === 0 ? viaImport : undefined,
      rootImportSpan: i === 0 ? rootImportSpan : undefined,
    });
  }

  record.completeOrder = state.completeCounter++;
  state.stack.pop();
  return record;
}

/**
 * Whether a supply entry may serve this load: its recorded text must be the
 * exact text being served (a moved file — mtime, size or one edited byte —
 * answers false and invalidates exactly this unit), and its recorded cfg
 * vocabulary must be this build's own (the same text parses differently
 * under a changed manifest's declared names). The loader runs this on every
 * `get` answer, so the host's own invalidation is the first net and this
 * check the second: a stale or foreign entry can never reach a compile.
 */
function suppliedParseMatches(
  entry: ParsedModuleEntry,
  source: string,
  declared: readonly string[] | undefined,
): boolean {
  if (entry.source !== source) return false;
  const recorded = entry.declaredFeatures;
  if (recorded === undefined) return declared === undefined;
  if (declared === undefined || recorded.length !== declared.length) return false;
  for (let i = 0; i < recorded.length; i++) {
    if (recorded[i] !== declared[i]) return false;
  }
  return true;
}

/** One file of a module under load: parse, namespace, imports. */
function loadModuleFile(
  state: LoaderState,
  record: ModuleRecord,
  file: ResolvedModuleFile,
  role: {
    isEntry: boolean;
    viaImport: ImportDecl | undefined;
    rootImportSpan: Span | undefined;
  },
): void {
  const displayPath = file.path;
  const source = file.source;
  const base = nextBase(state);

  // The parsed-module supply: a host-held record of this file's parse
  // result (the reload-heavy hosts — the language server above all — keep
  // one keyed by each unit's text identity). A validated hit replays the
  // recorded parse — module and parse diagnostics — exactly as a fresh
  // parse of the same text would produce it, and skips the lex, the parse
  // and the doc-attach scan; the changed unit (its text moved) misses and
  // parses fresh, exactly as before. The candidate is validated here
  // against the served text and this build's cfg vocabulary — see
  // suppliedParseMatches.
  const supplied = state.options.parsedModules?.get(displayPath);
  // Whether a supply rides the WHOLE load (the host table's presence), not
  // just this one file: one recorded entry — or the table itself — moves
  // every fresh parse of the load back to file-local birth coordinates,
  // because a recorded entry must stay the pristine parse it recorded. With
  // no supply anywhere on the load (every one-shot CLI compile, every
  // playground type-check) the run exclusively owns every fresh parse, and
  // each one is BORN in composite coordinates (the parse runs at this
  // file's base) — the spans land where a post-parse walk would have put
  // them, and no walk remains to run.
  const supplyRides = state.options.parsedModules !== undefined;
  let parsed: { module: Module; diagnostics: readonly Diagnostic[] };
  let fromSupply: boolean;
  /**
   * The fresh parse's own comment stream (file-local, source order), present
   * only on a fresh parse — a supply hit replays the recorded AST and has no
   * parse to collect from, so the comment-reading passes over this file fall
   * back to their own scan.
   */
  let freshComments: CommentToken[] | undefined = undefined;
  if (supplied !== undefined && suppliedParseMatches(supplied, source, state.unitFeatures?.declared)) {
    parsed = { module: supplied.ast, diagnostics: supplied.diagnostics };
    fromSupply = true;
  } else {
    // The project features' declared names join the cfg vocabulary for every
    // file of this build (the parser refuses an unknown name pointing at the
    // manifest's [features] table as the fix). The comment collector rides
    // the parse: the lexer emits each comment once, file-locally, and the
    // doc attach pass and the comment-reading lints read this stream instead
    // of re-tokenizing the text.
    const comments: CommentToken[] = [];
    const collect = (comment: CommentToken): void => {
      comments.push(comment);
    };
    const fresh = supplyRides
      ? parse(source, state.unitFeatures?.declared, { onComment: collect })
      : parse(source, state.unitFeatures?.declared, { spanBase: base, onComment: collect });
    // The doc attach pass: each top-level declaration's `///` run (the
    // contiguous run ending on the line directly above it — doc-text's
    // convention) rides the AST as one string, so the pipeline's consumers —
    // the `rho_abi` section's docs record, `rho doc`, the lints — read the
    // same words without re-scanning comments. The pass reads the run's
    // anchors in FILE coordinates (the comments are file-local, the parse's
    // own stream): a born-composite parse hands it the base to subtract.
    attachDocRuns(source, fresh.module.items, supplyRides ? 0 : base, comments);
    parsed = fresh;
    fromSupply = false;
    freshComments = comments;
  }

  // The coordinates the served parse ran in: file-local for a supply hit
  // (the recorded entry replays pristine) and for any fresh parse under a
  // supply (the record side needs the pristine parse); composite for the
  // exclusive-ownership fresh parse.
  const bornComposite = !fromSupply && !supplyRides;
  // The root (base 0) keeps its own nodes so the returned rootModule and the
  // checker's per-node maps address the same objects for the root file —
  // except a supplied root parse, which enters as a structural copy: the
  // merge below rewrites names on the run's own nodes, and the host's
  // cached object must stay the pristine parse it recorded.
  //
  // A born-composite parse needs no shift at all — its spans already carry
  // the file's base. Every other imported file's parse (a supply hit, or a
  // fresh parse under a supply) enters as the structural copy shifted from
  // its file-local birth: the copy keeps the recorded object pristine.
  const ast: Module =
    base === 0
      ? fromSupply
        ? shiftSpans(parsed.module, 0)
        : parsed.module
      : bornComposite
        ? parsed.module
        : shiftSpans(parsed.module, base);

  // A synthesized module's extern fields (the link dependencies' `$name`
  // doors): the source spells legal rho identifiers, the wasm field rides
  // this map — the same loader-set channel the WASI shims' plain names use.
  // On the run's own AST (the structural copy above), never on a supplied
  // entry's object.
  if (file.externWasmFields !== undefined) {
    for (const item of ast.items) {
      if (item.kind !== "ExternDecl") continue;
      const field = file.externWasmFields.get(item.name);
      if (field !== undefined) item.wasmName = field;
    }
  }
  for (const diag of parsed.diagnostics) {
    // A born-composite parse's diagnostics carry the base at birth; the
    // file-local births (a supply hit, a fresh parse under a supply) move
    // here exactly as before.
    state.diagnostics.push(shiftDiagnostic(diag, bornComposite ? 0 : base));
  }

  // The supply's record side: a fresh parse of an IMPORTED file (base past
  // the root's) is handed to the host verbatim. The law that lets the host
  // hold it: the run's own AST above is a structural copy, so nothing
  // downstream — the merge's name rewrites, the checker's per-node maps —
  // ever writes through to the recorded object. The root's fresh parse is
  // never recorded: its nodes ARE the run's objects (the identity law
  // above), and copying it per keystroke would cost what the supply saves.
  if (!fromSupply && base !== 0 && state.options.parsedModules !== undefined) {
    state.options.parsedModules.put(displayPath, {
      source,
      ast: parsed.module,
      diagnostics: parsed.diagnostics,
      ...(state.unitFeatures !== undefined
        ? { declaredFeatures: state.unitFeatures.declared }
        : {}),
    });
  }

  const info: ProjectModuleInfo = {
    name: record.name,
    stem: stemOf(displayPath),
    path: displayPath,
    base,
    source,
    imports: [],
    ast,
    ...(freshComments !== undefined ? { comments: freshComments } : {}),
    ...(role.isEntry ? { isModuleEntry: true } : {}),
  };
  if (role.rootImportSpan !== undefined) info.rootImportSpan = role.rootImportSpan;
  state.order.push(info);
  record.files.push(info);
  state.moduleOf.set(info, record);

  const scope = record.scope;
  const fileScope: FileScope = {
    imports: new Map(),
    failedImports: new Set(),
  };
  state.fileScopes.set(info, fileScope);

  // This file's top-level names join the MODULE's shared namespace, for the
  // reference rewriter — a sibling file's bare call site resolves the same
  // name without an import (a split is cut and paste). A name a LATER file
  // declares again is the cross-file duplicate law: E0208 naming both files
  // with their per-file positions, the later declaration dropped so the
  // checker sees one definition — the law reading only what this build
  // keeps, so opposite cfg variants across the files are one definition
  // per build, never a duplicate.
  for (const item of ast.items) {
    const name = selectionItemName(item);
    const nameSpan = topLevelNameSpan(item);
    if (name === undefined || nameSpan === undefined) continue;
    // The namespace registration runs for every named declaration, the
    // selection not yet applied: the rewriter mangles references to any
    // name the module's files spell, and a dropped variant's reference
    // resolves against the checker's dropped-variant table (the ordinary
    // undefined-name error naming the variant). Only the DUPLICATE law
    // waits for the selection: a declaration this build drops is a variant
    // that never reaches the merge, so it cannot collide with another
    // file's declaration — two files spelling opposite variants of one
    // shared name are one definition per build (the same cut-and-paste
    // namespace that shows exactly one declaration per build), while two
    // declarations the build keeps still refuse as the cross-file
    // duplicate.
    const selects = attributesSelect(item.attributes, state.features, state.target);
    if (!selects) {
      if (item.kind === "StructDecl" || item.kind === "EnumDecl") scope.types.add(name);
      else if (item.kind === "FnDecl") scope.fns.add(name);
      else if (item.kind === "ExternDecl") { scope.fns.add(name); scope.externs.add(name); }
      else if (item.kind === "ConstDecl") scope.consts.add(name);
      else if (item.kind === "TraitDecl") scope.traits.add(name);
      // The pub registration rides the namespace registration (both run
      // pre-selection): a use of a dropped variant's name must reach the
      // checker's dropped-variant voice (E0225), not the boundary's.
      if (topLevelIsPub(item)) scope.pubItems.add(name);
      continue;
    }
    // The pub surface registers beside the namespace: the boundary law
    // reads it at every qualified head the rewriter resolves through an
    // import map (a name spelled twice across files — the duplicate above —
    // keeps its first declaration's visibility, the one that survives).
    if (topLevelIsPub(item)) {
      scope.pubItems.add(name);
    }
    const earlier = record.firstDecl.get(name);
    if (earlier !== undefined && earlier.file !== info) {
      const here = lineColOf(source, base, nameSpan);
      const there = lineColOf(earlier.file.source, earlier.file.base, earlier.nameSpan);
      errorAt(
        state.diagnostics,
        `duplicate name '${name}' in module '${record.stem}': '${displayPath}:${here}' and '${earlier.file.path}:${there}' both declare it — the files of a directory module share one namespace; rename one or move the item`,
        nameSpan,
        "E0208",
      );
      let drops = state.duplicateNames.get(info);
      if (drops === undefined) {
        drops = new Set();
        state.duplicateNames.set(info, drops);
      }
      drops.add(name);
      continue;
    }
    if (item.kind === "StructDecl" || item.kind === "EnumDecl") scope.types.add(name);
    else if (item.kind === "FnDecl") {
      // An overload set publishes its name: the set is one name the module
      // offers, and the export law (E0300) keeps a `pub fn` name unique — an
      // export is one ABI row — so a set can carry no `pub` mark of its own.
      // The repeated name is the surface registration; the set resolution
      // picks the member per call site.
      if (scope.fns.has(name)) scope.pubItems.add(name);
      scope.fns.add(name);
    }
    else if (item.kind === "ExternDecl") { scope.fns.add(name); scope.externs.add(name); }
    else if (item.kind === "ConstDecl") scope.consts.add(name);
    else if (item.kind === "TraitDecl") scope.traits.add(name);
    if (earlier === undefined) {
      record.firstDecl.set(name, { file: info, kind: topLevelKindOf(item)!, nameSpan });
    }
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
    const decl: ImportDecl = item;
    // The build's selection law: a cfg'd-out import never resolves, never
    // loads, and never binds — the module is not part of this build. The
    // binding's name joins the dropped table so a qualified use of one of
    // the module's names is the ordinary undefined-name error naming the
    // variant, not a forgotten-import guess.
    if (!attributesSelect(decl.attributes, state.features, state.target)) {
      const variant = firstFailingCfg(decl.attributes, state.features, state.target);
      if (variant !== undefined) state.cfgDropped.set(decl.alias ?? stemOf(decl.path), variant);
      continue;
    }
    // The name this import binds: the alias when spelled, else the path's
    // last segment (the module's name).
    const localName = decl.alias ?? stemOf(decl.path);
    const importInfo: ProjectImportInfo = {
      path: decl.path,
      span: decl.span,
      name: localName,
      ...(decl.alias !== undefined ? { alias: decl.alias } : {}),
    };
    info.imports.push(importInfo);

    // The reserved intrinsic module: the one import spelling the loader
    // answers from the compiler's own embedded source, before any lookup or
    // host notification — no local file, no dependency route, no link
    // dependency serves or shadows it (its import root is never a package
    // route), and no host import-path callback fires (nothing on disk or in
    // a dependency answers it, so no host watches for it). The loaded
    // module carries the intrinsic mark, which is what lets its own bodies
    // spell the bare primitive vocabulary — a right that rides the mark,
    // never the path, the route or the file name a source wrote. The
    // binding obeys the same collision law as any module binding: a name
    // this file already gave a type or trait refuses with the alias fix.
    if (decl.path === CORE_RAW_IMPORT_PATH) {
      const typeOrTrait = scope.types.has(localName)
        ? "type"
        : scope.traits.has(localName)
          ? "trait"
          : undefined;
      if (typeOrTrait !== undefined) {
        errorAt(
          state.diagnostics,
          `import '${decl.path}': module name '${localName}' collides with a top-level ${typeOrTrait} of this file — a name cannot be both a module and a type; bind it under an alias — for example import "${decl.path}" as ${localName}Mod`,
          decl.span,
        );
        fileScope.failedImports.add(localName);
        continue;
      }
      const child = loadModule(
        state,
        stemOf(decl.path),
        CORE_RAW_ENTRY,
        CORE_RAW_FILES,
        decl,
        role.rootImportSpan ?? decl.span,
      );
      if (child !== undefined) {
        const earlier = bound.get(localName);
        if (earlier !== undefined && earlier.module !== child.name) {
          errorAt(
            state.diagnostics,
            `two imports of this file both bind the module name '${localName}' (line ${lineOf(earlier.decl.span)} and line ${lineOf(decl.span)}); module names are per file — rename one with 'as', for example import "${decl.path}" as ${localName}2;`,
            decl.span,
          );
          fileScope.failedImports.add(localName);
          continue;
        }
        fileScope.imports.set(localName, child.name);
        importInfo.module = child.name;
        if (earlier === undefined) bound.set(localName, { module: child.name, decl });
      }
      continue;
    }

    state.options.onPath?.(displayPath, decl.path);

    const invalid = validateImportPath(decl.path);
    if (invalid !== undefined) {
      errorAt(state.diagnostics, invalid, decl.span);
      continue;
    }

    // The link dependencies: an import whose path names a binary dependency
    // binds the dependency's synthesized surface module — no candidates, no
    // resolver. The surface is built once from the dep's own section; its
    // generic items join the checker's E0204 inventory.
    const linkDep = state.options.linkDeps?.find((d) => d.name === decl.path);
    if (linkDep !== undefined) {
      let surface = state.linkDepSurfaces.get(linkDep.name);
      if (surface === undefined) {
        // No bytes, no section to read — the same refusal a section-less
        // module answers (a host that hands the API undefined bytes is the
        // missing-package shape, not a crash).
        const generated =
          linkDep.wasm !== undefined && linkDep.wasm.length > 0
            ? generateLinkDepSurface(linkDep)
            : undefined;
        if (generated === undefined) {
          errorAt(
            state.diagnostics,
            `the binary dependency '${linkDep.name}' carries no readable rho_abi section (or no link record) — a linked package always ships both; rebuild the package with 'rho build --lib'`,
            decl.span,
            "E0204",
          );
          fileScope.failedImports.add(localName);
          continue;
        }
        surface = generated;
        state.linkDepSurfaces.set(linkDep.name, surface);
      }
      const entryPath = `linkdep:${linkDep.name}`;
      const child = loadModule(
        state,
        linkDep.name,
        entryPath,
        [{ path: `<${linkDep.name} link surface>`, source: surface.source, externWasmFields: surface.externWasmFields }],
        decl,
        role.rootImportSpan ?? decl.span,
      );
      if (child === undefined) continue;
      if (surface.genericItems.length > 0) {
        state.linkDepGenericItems.set(child.name, surface.genericItems);
      }
      const earlier = bound.get(localName);
      if (earlier !== undefined && earlier.module !== child.name) {
        errorAt(
          state.diagnostics,
          `two imports of this file both bind the module name '${localName}' (line ${lineOf(earlier.decl.span)} and line ${lineOf(decl.span)}); module names are per file — rename one with 'as', for example import "${decl.path}" as ${localName}2;`,
          decl.span,
        );
        fileScope.failedImports.add(localName);
        continue;
      }
      fileScope.imports.set(localName, child.name);
      importInfo.module = child.name;
      if (earlier === undefined) bound.set(localName, { module: child.name, decl });
      continue;
    }

    // The module law's first refusal: an import names a module, never a
    // file — the `.rho` spelling names a file, so it is refused outright
    // with the pointed fix.
    if (decl.path.endsWith(MODULE_EXT)) {
      errorAt(
        state.diagnostics,
        `an import names a module, not a file: write '${decl.path.slice(0, -MODULE_EXT.length)}'`,
        decl.span,
        "E0203",
      );
      fileScope.failedImports.add(localName);
      continue;
    }

    // The name laws. Without an alias the module's name is the binding and
    // faces the whole stem law (usable identifier, not reserved); with one,
    // the alias is the binding — the parser already refused keyword
    // spellings, the reservation set still applies, and the alias must not
    // collide with a top-level item of the module's shared namespace.
    if (decl.alias !== undefined) {
      if (RESERVED_MODULE_NAMES.has(decl.alias)) {
        errorAt(
          state.diagnostics,
          `import '${decl.path}': module alias '${decl.alias}' is reserved; choose another name`,
          decl.aliasSpan ?? decl.span,
        );
        fileScope.failedImports.add(localName);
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
        fileScope.failedImports.add(localName);
        continue;
      }
    } else {
      const moduleName = localName;
      if (!isValidModuleName(moduleName)) {
        errorAt(
          state.diagnostics,
          `import '${decl.path}': module names come from the path's last segment, and '${moduleName}' is not a valid identifier; name the module with 'as' — for example import "${decl.path}" as vector`,
          decl.span,
        );
        fileScope.failedImports.add(localName);
        continue;
      }
      if (RESERVED_MODULE_NAMES.has(moduleName)) {
        errorAt(
          state.diagnostics,
          `import '${decl.path}': module name '${moduleName}' is reserved; rename the module`,
          decl.span,
        );
        fileScope.failedImports.add(localName);
        continue;
      }
      // One name, one meaning per namespace: with `.` the only separator, a
      // name bound as both a module and a type makes `X.item` ambiguous (a
      // field walk on the type vs the module's item). The import is where
      // the collision is reported; the alias is the fix.
      if (scope.types.has(moduleName) || scope.traits.has(moduleName)) {
        errorAt(
          state.diagnostics,
          `import '${decl.path}': module name '${moduleName}' collides with a top-level ${scope.types.has(moduleName) ? "type" : "trait"} of this file — a name cannot be both a module and a type; bind it under an alias — for example import "${decl.path}" as ${moduleName}Mod`,
          decl.span,
        );
        fileScope.failedImports.add(localName);
        continue;
      }
    }

    // Candidate resolution. An import names a MODULE: at each searched
    // location the candidates are the file module `x.rho` and the directory
    // module `x/mod.rho` — a directory is a module only when it holds the
    // entry file, without one it is a plain folder of file modules. The
    // locations are, in law order: the importing file's directory, then the
    // enclosing package's root (the importing file's scope directory), then
    // the dependency the first path segment names. An import must resolve to
    // exactly one module: when several candidates answer, that is an
    // ambiguity error naming them all; a path that names a file INSIDE a
    // module is refused — the files of a module are not modules.
    const resolve = state.options.resolve;
    const owningScope = scopeOfDisplay(state.projectScopes, displayPath);
    const dep = dependencyForImport(owningScope, decl.path);
    /** One candidate: the display path it names and the module that answered. */
    const answers: Array<{ display: string; module: ResolvedModule | undefined; source: string | undefined }> = [];
    /** Candidate display paths already probed (identical routes ask once). */
    const probed = new Set<string>();
    const localDir = dirOf(displayPath);
    const shapeCandidates = importCandidates(decl.path);

    // The searched locations, in law order: the importing file's directory,
    // the enclosing package's root when scopes exist and it differs, the
    // PACKAGE the importing file itself belongs to (the dependency root that
    // prefixes its path — a package's own nested files reach their siblings
    // by bare name: `import "color";` from inside graphics/linalg/vec/
    // resolves at the graphics root), and the dependency the first path
    // segment names, with the REST of the path under it (the dep name itself
    // never appears under its own root). Identical displays ask once.
    // A rooted location answers the path UNDER its root: a base that climbs
    // (`..`) would escape the root it names — the package and dependency
    // roots are not where a climbing path looks, the importing file's own
    // directory is — so a climbing path probes only at location 1.
    const climbs = decl.path.split("/").includes("..");
    const owningPackageRoot = ((scope, file) => {
      if (scope === undefined) return undefined;
      let best: string | undefined = undefined;
      for (const candidate of scope.dependencies) {
        if (file === candidate.root || file.startsWith(`${candidate.root}/`)) {
          if (best === undefined || candidate.root.length > best.length) best = candidate.root;
        }
      }
      return best;
    })(owningScope, displayPath);
    const locationsFor = (base: string, depStripped: string): Array<{ dir: string; base: string; asWritten: boolean }> => {
      const list: Array<{ dir: string; base: string; asWritten: boolean }> = [
        { dir: localDir, base, asWritten: true },
      ];
      if (!climbs && owningScope !== undefined && owningScope.dir !== localDir && owningScope.dir !== "") {
        list.push({ dir: owningScope.dir, base, asWritten: false });
      }
      if (!climbs && owningPackageRoot !== undefined && owningPackageRoot !== localDir) {
        list.push({ dir: owningPackageRoot, base, asWritten: false });
      }
      if (dep !== undefined && !climbs) {
        list.push({ dir: dep.root, base: depStripped, asWritten: false });
      }
      return list;
    };

    // The files-inside-a-module refusal: when the path has a parent and the
    // parent names a directory module at any searched location, the path
    // spells a file of that module — refused with the module as the fix.
    // THE SUB-MODULE ANSWER: a directory module's sibling units include its
    // sub-modules (the `x/` directories holding an entry `mod.rho`), and a
    // sub-module imports as its own module — when the child's own entry
    // answers beside the parent's, the import resolves to it and nothing is
    // refused. A relative climb's parent (`..` of `../text`) is a directory,
    // not a nameable module, so the refusal names modules only.
    const parentCut = decl.path.lastIndexOf("/");
    const parent = parentCut > 0 ? decl.path.slice(0, parentCut) : "";
    const parentIsNameable =
      parent !== "" && !parent.split("/").includes("..") && !parent.split("/").includes(".");
    if (parentIsNameable) {
      const parentBase = parent.slice(dep?.name.length === undefined ? 0 : dep.name.length + 1);
      const stem = decl.path.slice(parentCut + 1);
      const subBase = parentBase.length > 0 ? `${parentBase}/${stem}` : stem;
      for (const location of locationsFor(parent, parentBase)) {
        const display = joinDisplay(location.dir, `${location.base}/mod.rho`);
        const candidate = location.asWritten
          ? `${location.base}/mod.rho`
          : rootedCandidate(display);
        if (probed.has(display)) continue;
        probed.add(display);
        if (resolve === undefined) continue;
        const answer = resolve(candidate, displayPath);
        if (answer !== null && answer !== undefined) {
          // The parent answers as a directory module here. The child is a
          // sub-module — no refusal, the candidates below resolve it — when
          // its own entry answers at the same location; otherwise the path
          // spells one of the parent's files, refused with the module as
          // the fix.
          const subDisplay = joinDisplay(location.dir, `${subBase}/mod.rho`);
          const subCandidate = location.asWritten
            ? `${subBase}/mod.rho`
            : rootedCandidate(subDisplay);
          const sub = resolve(subCandidate, displayPath);
          if (sub !== null && sub !== undefined) break;
          errorAt(
            state.diagnostics,
            `the files of '${parent}' are not modules; import '${parent}'`,
            decl.span,
            "E0201",
          );
          fileScope.failedImports.add(localName);
          break;
        }
      }
      if (fileScope.failedImports.has(localName)) continue;
    }

    // The candidates, at the law's locations, each spelling the two module
    // shapes off its own base.
    const locations = locationsFor(decl.path, dep !== undefined ? decl.path.slice(dep.name.length + 1) : decl.path);
    for (const location of locations) {
      const shapes = [
        `${location.base}${MODULE_EXT}`,
        joinDisplay(location.base, "mod.rho"),
      ];
      for (const shape of shapes) {
        const display = joinDisplay(location.dir, shape);
        if (probed.has(display)) continue;
        probed.add(display);
        if (resolve === undefined) continue;
        const candidate = location.asWritten ? shape : rootedCandidate(display);
        const answer = resolve(candidate, displayPath);
        if (answer === null || answer === undefined) continue;
        if (typeof answer === "string") {
          answers.push({ display, module: undefined, source: answer });
        } else if ("files" in answer) {
          answers.push({ display, module: answer, source: undefined });
        } else {
          // A located answer: the host echoes the display it actually read,
          // so the answer lands on the file's own identity — the same file
          // answering under a second spelling collapses into this one below.
          answers.push({ display: answer.display, module: undefined, source: answer.source });
        }
      }
    }

    // One physical module under two candidate spellings is one module: the
    // answers dedupe by display, where a host's located answer carries the
    // file's own identity. The first spelling in law order stands for the
    // group — its display is what messages name.
    const distinct: Array<{ display: string; module: ResolvedModule | undefined; source: string | undefined }> = [];
    for (const answer of answers) {
      if (distinct.some((seen) => seen.display === answer.display)) continue;
      distinct.push(answer);
    }

    if (distinct.length > 1) {
      // Two answers read as the classic pair; more name every candidate that
      // answered, in law order. The list is the DISTINCT modules — one file
      // answering under two candidate spellings is one module, named once.
      const named =
        distinct.length === 2
          ? `both '${distinct[0]!.display}' and '${distinct[1]!.display}'`
          : distinct.map((a) => `'${a.display}'`).join(", ");
      errorAt(
        state.diagnostics,
        `import '${decl.path}' is ambiguous: it resolves to ${named}; a module binding must resolve to exactly one module`,
        decl.span,
        "E0202",
      );
      fileScope.failedImports.add(localName);
      continue;
    }
    let childEntryPath: string;
    let childFiles: ReadonlyArray<ResolvedModuleFile>;
    if (distinct.length === 1) {
      const answer = distinct[0]!;
      if (answer.module !== undefined) {
        // A directory module: the host enumerated the entry and its sibling
        // units; the entry's display path is the module's identity.
        childEntryPath = answer.module.entry;
        childFiles = answer.module.files;
      } else {
        childEntryPath = answer.display;
        childFiles = [{ path: answer.display, source: answer.source! }];
      }
    } else {
      // Nothing answered: name the lookup law so the next step is obvious —
      // which module shapes were tried, and where. A dependency named by the
      // path's first segment is worth mentioning by name — a missing module
      // under a declared dependency root is a common manifest-shaped
      // mistake. When no dependency answers to the leading segment at all,
      // the hint is the missing-dependency cure: `rho add` declares the
      // route in rho.toml's [dependencies] and installs the npm package in
      // one step (the compiler never fetches, and never guesses which
      // package ships a route — the user names it), and the hand-written
      // table spellings — the npm range plus its install, the local path —
      // are the fallback. Nothing resolves until the entry exists and the
      // package is installed.
      const head = decl.path.includes("/") ? decl.path.slice(0, decl.path.indexOf("/")) : "";
      const where =
        dep !== undefined
          ? `imports resolve against the importing file's directory, then under dependency '${dep.name}' at '${dep.root}'`
          : head !== ""
            ? `imports resolve against the importing file's directory; '${head}/...' routes only through [dependencies] — run 'rho add <package>' to declare '${head}' and install the npm package that ships it (rho never guesses the package from node_modules), or add the entry by hand: '${head} = { version = "..." }' (an npm package, then run 'npm install ${head}') or '${head} = "vendor/${head}"' (a local path)`
            : "imports resolve against the importing file's directory";
      errorAt(
        state.diagnostics,
        `cannot resolve import '${decl.path}'; tried '${shapeCandidates.join(
          "', '",
        )}': ${where}`,
        decl.span,
        "E0201",
        { data: { fix: "unresolved-import", path: decl.path } },
      );
      fileScope.failedImports.add(localName);
      continue;
    }

    const child = loadModule(
      state,
      stemOf(decl.path),
      childEntryPath,
      childFiles,
      decl,
      role.rootImportSpan ?? decl.span,
    );
    // A cycle named its chain; the import still binds the module it reached.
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
      fileScope.failedImports.add(localName);
      continue;
    }
    fileScope.imports.set(localName, child.name);
    importInfo.module = child.name;
    if (earlier === undefined) bound.set(localName, { module: child.name, decl });
  }
}

/** The item's declared name's span, for the named top-level kinds. */
function topLevelNameSpan(item: Item): Span | undefined {
  switch (item.kind) {
    case "FnDecl":
    case "StructDecl":
    case "EnumDecl":
    case "TraitDecl":
    case "ConstDecl":
    case "ExternDecl":
      return item.nameSpan;
    default:
      return undefined;
  }
}

/** The kind words for a top-level item, or undefined when it declares no name. */
function topLevelKindOf(item: Item): "type" | "fn" | "const" | "trait" | undefined {
  switch (item.kind) {
    case "StructDecl":
    case "EnumDecl":
      return "type";
    case "FnDecl":
    case "ExternDecl":
      return "fn";
    case "ConstDecl":
      return "const";
    case "TraitDecl":
      return "trait";
    default:
      return undefined;
  }
}

/** Whether a top-level item carries the `pub` mark (the boundary law's fact). */
function topLevelIsPub(item: Item): boolean {
  switch (item.kind) {
    case "StructDecl":
    case "EnumDecl":
    case "FnDecl":
    case "ConstDecl":
    case "TraitDecl":
      return item.isPub === true;
    default:
      // An extern is a host import, never a pub surface row (the parser
      // refuses `pub extern` — the import belongs to the declaring
      // module's own file set).
      return false;
  }
}

/** The `file:line:col` of a composite span, in its file's own coordinates. */
function lineColOf(source: string, base: number, span: Span): string {
  const local = Math.max(0, Math.min(source.length, span.start - base));
  const before = source.slice(0, local);
  const line = before.split("\n").length;
  const lineStart = before.lastIndexOf("\n") + 1;
  const col = local - lineStart + 1;
  return `${line}:${col}`;
}

/** The composite offset where the next loaded file's source will start. */
function nextBase(state: LoaderState): number {
  const last = state.order[state.order.length - 1];
  return last === undefined ? 0 : last.base + last.source.length + 1;
}

/**
 * The candidate paths one import spelling names, in law order: the file
 * module `x.rho` first, then the directory module's entry `x/mod.rho`. The
 * old exact-path spelling is gone — an import names a module, never a file,
 * and the `.rho` spelling is refused outright.
 */

/**
 * A candidate the host reads AS-IS (a scope or dependency root's joined
 * display path) is spelled so the host can tell it from an as-written one:
 * an absolute display reads as itself, and a relative one carries the `./`
 * the joined form starts with — `joinDisplay(".", "text.rho")` is
 * `"text.rho"`, indistinguishable from the spelling a unit's own sibling
 * import probes, so the rooted shape is marked explicitly. The host joins
 * everything else against the importing file's directory.
 */
function rootedCandidate(display: string): string {
  return display.startsWith("/") || display.startsWith("./") ? display : `./${display}`;
}
function importCandidates(path: string): string[] {
  return [`${path}${MODULE_EXT}`, joinDisplay(path, "mod.rho")];
}

/**
 * Import-path validation shared by the driver: non-empty and relative. The
 * extension is not validated here — the `.rho` spelling has its own pointed
 * refusal (an import names a module, not a file), and resolution decides
 * what an extension-less spelling answers.
 * Returns the diagnostic message, or undefined when the path is acceptable.
 */
function validateImportPath(path: string): string | undefined {
  if (path.length === 0) return "import path is empty";
  if (path === "." || path.startsWith("./")) {
    // The self segment never spells: the file's own directory is where
    // unqualified module names resolve, so `./json` is `json` written with
    // a prefix the module law has no meaning for (and `.` alone names
    // nothing). Pointed fix, the E0010 kind.
    const rest = path === "." ? "" : path.slice(2);
    const fix = rest === "" ? "name the module ('json')" : `write '${rest}'`;
    return `import '${path}' spells the self segment '.': ${fix}, not '${path}'`;
  }
  if (path.startsWith("/")) {
    return `import '${path}' must be a relative path (imports resolve against the importing file's directory)`;
  }
  return undefined;
}

/** The MODULE's merged namespace: what its files define, under one prefix. */
interface ModuleScope {
  /** The module's internal name; "" never (the root module keeps its stem). */
  name: string;
  /** The rename prefix: "" for the root module, otherwise `${name}.`. */
  prefix: string;
  /** Top-level struct/enum names declared across the module's files (generic included). */
  types: Set<string>;
  /** Top-level function names declared across the module's files (generic included; externs too — they are module-scope functions). */
  fns: Set<string>;
  /** Top-level constant names declared across the module's files (`const NAME: T = ...;`). */
  consts: Set<string>;
  /** Top-level trait names declared across the module's files. */
  traits: Set<string>;
  /**
   * The module's pub surface: every top-level name declared `pub` across
   * the module's files. The import boundary's law reads it: a qualified reference through
   * another module's import reaches the module's `pub` declarations only —
   * anything else refuses (E0205) naming the declaring module and the fix.
   * A module's own files read every name bare, so the table governs the
   * qualified heads the rewriter resolves through an import map and the
   * method-sugar lookups over an imported unit — never the module's own
   * files.
   */
  pubItems: Set<string>;
  /**
   * The module's extern declarations. An extern is the host-import plumbing
   * the module boundary itself owns — the compiled module's import table
   * keys it under the module-qualified field name and the host binds one
   * import per (namespace, field) pair — so it rides the import surface
   * beside the pub rows: another file's qualified call reaches it (the ABI
   * law pins the qualified key), and the visibility law never refuses it.
   */
  externs: Set<string>;
  /** Every module stem loaded anywhere in the project (the not-imported hint). */
  allModuleNames: Set<string>;
  /**
   * True only for the compiler's reserved intrinsic module (core.raw, the
   * module loaded from `CORE_RAW_ENTRY`): the mark that lets its own bodies
   * spell the bare primitive vocabulary and that pins its exit handoff's
   * ABI field. No other module carries it, and no path, route or file name
   * produces it — the mark is the load's, keyed on the compiler-owned
   * entry constant no resolver answers.
   */
  intrinsic: boolean;
}

/** Per-file names the rewriter needs: what this file's imports bind. */
interface FileScope {
  /**
   * This file's module bindings: the name its imports WRITE (alias or stem)
   * -> the loaded module's internal name. Per file by law — the same written
   * name binds differently in different files, and the rewriter resolves
   * every qualified head through THIS map.
   */
  imports: Map<string, string>;
  /**
   * Module names this file's imports WOULD have bound but whose import
   * failed to load (unresolvable, the files-are-not-modules refusal,
   * ambiguous, a name-law or collision error): the failure's own diagnostic
   * already names the import, so every qualified use through such a name
   * stays silent instead of re-reporting as an unknown name — one root
   * cause, one report.
   */
  failedImports: Set<string>;
}

interface RewriteContext {
  /** The module's merged namespace: the rename prefix and the name sets. */
  mod: ModuleScope;
  /** The file's import bindings (the names its qualified heads write). */
  file: FileScope;
  /** Driver diagnostics collected while rewriting (composite coordinates). */
  diagnostics: Diagnostic[];
  /**
   * The project's pub surfaces, keyed by module internal name: the import
   * boundary's law reads the target module's table at every qualified head
   * an import map resolves (E0205). Filled once the whole project loaded —
   * the rewrite phase runs after every file's namespace registered.
   */
  pubSurfaces: Map<string, ModuleScope>;
  /**
   * Bindings of this file whose name is also an imported module's local
   * name, with the binding's own name span (first declaration wins). The
   * shadowing lint (W0010) reads it: a local binding wins the fixed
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
function rewriteModule(
  items: Item[],
  mod: ModuleScope,
  file: FileScope,
  diagnostics: Diagnostic[],
  pubSurfaces: Map<string, ModuleScope>,
): Item[] {
  const ctx: RewriteContext = {
    mod,
    file,
    diagnostics,
    pubSurfaces,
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
      // preview1's namespace binds by the plain declared name (the fixed
      // vocabulary wasmtime carries natively); every other module keeps the
      // unit-qualified field the rho_* groups are bound by. The intrinsic
      // module's exit handoff is the one exception: the compiler pins the
      // field to the ABI spelling every embedder binds
      // (`process.procExitHost`) and marks the declaration as the exit
      // intrinsic — the emitter finds the unwind build's exit landing by
      // that mark, never by a name a source spelling would derive.
      if (item.module === "wasi_snapshot_preview1") item.wasmName = item.name;
      if (ctx.mod.intrinsic && item.module === "rho_process") {
        item.wasmName = "process.procExitHost";
        item.intrinsicExit = true;
      }
      if (ctx.mod.prefix !== "") item.name = ctx.mod.prefix + item.name;
      // The extern's own type parameters are its signature's binding
      // environment (a generic extern's parameter types spell them; the
      // checker resolves the parameter before any module type of the same
      // name), so the walks carry them bare exactly as the checker reads.
      const externNames = declParamNames(item);
      for (const param of item.params) rewriteTypeExpr(param.type, ctx, externNames);
      if (item.returnType !== undefined) rewriteTypeExpr(item.returnType, ctx, externNames);
      out.push(item);
    } else if (item.kind === "ConstDecl") {
      // A constant is a module-scope name like a function's: it gains the
      // mangled name (`module.NAME`), its type rewrites like any type
      // position, and its initializer rewrites like any expression body —
      // including references to this module's own fns and constants.
      if (ctx.mod.prefix !== "") item.name = ctx.mod.prefix + item.name;
      rewriteTypeExpr(item.type, ctx);
      rewriteExpr(item.init, ctx, new Set());
      out.push(item);
    } else if (item.kind === "StructDecl" || item.kind === "EnumDecl") {
      if (ctx.mod.prefix !== "") item.name = ctx.mod.prefix + item.name;
      if (item.kind === "StructDecl") {
        for (const field of item.fields) rewriteTypeExpr(field.type, ctx);
      } else {
        for (const variant of item.variants) {
          for (const payload of variant.payload ?? []) rewriteTypeExpr(payload, ctx);
        }
      }
      out.push(item);
    } else if (item.kind === "TraitDecl") {
      if (ctx.mod.prefix !== "") item.name = ctx.mod.prefix + item.name;
      rewriteTraitDecl(item, ctx);
      out.push(item);
    } else if (item.kind === "ImplDecl") {
      rewriteImplDecl(item, ctx);
      out.push(item);
    } else if (item.kind === "ExtDecl") {
      rewriteExtDecl(item, ctx);
      out.push(item);
    } else if (item.kind === "ExternTypeDecl") {
      // An opaque handle declaration: the type name mangles like
      // any declaration's, the member doors' types rewrite like any type
      // position (the doors are the module's own imports, so a second
      // module declaring one namespace's class binds its own doors).
      if (ctx.mod.prefix !== "") item.name = ctx.mod.prefix + item.name;
      for (const member of item.members) {
        if (member.kind === "getter") {
          if (member.returnType !== undefined) rewriteTypeExpr(member.returnType, ctx);
        } else if (member.kind === "setter") {
          rewriteTypeExpr(member.param.type, ctx);
        } else if (member.kind === "constructor") {
          for (const param of member.params) rewriteTypeExpr(param.type, ctx);
        } else {
          for (const param of member.params) rewriteTypeExpr(param.type, ctx);
          if (member.returnType !== undefined) rewriteTypeExpr(member.returnType, ctx);
        }
      }
      out.push(item);
    }
  }
  emitShadowLints(ctx);
  return out;
}

/**
 * The module-shadowing lint (W0010). `.` is the one path separator and the
 * fixed resolution order answers a local binding before any type or module,
 * so a binding named like an imported module quietly captures every later
 * `mod.` chain in its scope. One warning per name, pointed at the binding:
 * the fix is an import alias, which keeps both meanings spelled apart
 * (`import "json" as j`). The uses are collected while the reference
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
      `'${name}' shadows the imported module '${name}' — ${usesWord} of '${name}.' in this file read this binding, not the module; if you meant the module, import it under an alias ('import "${name}" as ${name}Mod') and spell its uses through the alias`,
      bindingSpan,
      "W0009",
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
function rewriteQualifiedHead(name: string, ctx: RewriteContext, span: Span): string {
  const cut = name.indexOf(".");
  if (cut <= 0) return name;
  const head = name.slice(0, cut);
  const bound = ctx.file.imports.get(head);
  if (bound === undefined) return name;
  // The first segment after the module head is the item the head reaches —
  // a fn, a const, a type or a trait (`helper.hidden`, `helper.Pair`); a
  // third segment names a variant of the type (`helper.Color.Red`), whose
  // boundary fact is the ENUM's.
  refuseNonPubUse(bound, name.slice(cut + 1).split(".")[0]!, ctx, span);
  return `${bound}${name.slice(cut)}`;
}

/**
 * The import boundary's law at one qualified head: `bound` is the internal
 * name of a module the file imports, and `item` names a top-level
 * declaration of that module the head reaches. The module's import surface
 * is its `pub` declarations — anything else refuses (E0205) naming the
 * declaring module, the declaration and the fix; the name still rewrites,
 * so the merged checker resolves it and the report stays one line. A name
 * the module declares nowhere keeps its own diagnostic (the checker's
 * unknown-member voice, E0225) — the boundary speaks only about names the
 * module declares without the mark. A module's own files read every name
 * bare (the prefix path never routes through an import map), so the law
 * never fires inside the declaring module.
 */
function refuseNonPubUse(bound: string, item: string, ctx: RewriteContext, span: Span): void {
  const scope = ctx.pubSurfaces.get(bound);
  if (scope === undefined || scope.pubItems.has(item)) return;
  // An extern declaration is the import surface's own plumbing (see the
  // scope field's law): the qualified call reaches it, the boundary never
  // refuses it.
  if (scope.externs.has(item)) return;
  const declared =
    scope.fns.has(item) ||
    scope.types.has(item) ||
    scope.consts.has(item) ||
    scope.traits.has(item);
  if (!declared) return;
  const modName = `'${bound}'`;
  const kind = scope.types.has(item)
    ? "type"
    : scope.consts.has(item)
      ? "constant"
      : scope.traits.has(item)
        ? "trait"
        : "function";
  errorAt(
    ctx.diagnostics,
    `'${bound}.${item}' is not pub — a module's import surface is its 'pub' declarations: ${modName} declares the ${kind} without the mark, so spell 'pub' on it in ${modName}, or keep the use inside ${modName} (a module's own files read every name bare)`,
    span,
    "E0205",
    { data: { fix: "make-pub", name: item } },
  );
}

function rewriteTraitDecl(decl: TraitDecl, ctx: RewriteContext): void {
  // The supertrait list is a type position: an own-module trait gains the
  // module prefix, a qualified one resolves through the import map — the
  // same walk an impl header's trait name takes. A bare supertrait is a
  // TRAIT, so the prefix rides the module's trait set (the type walk only
  // prefixes this module's types).
  for (const sup of decl.supertraits ?? []) {
    rewriteTypeExpr(sup, ctx);
    if (sup.kind === "NamedType" && !sup.name.includes(".") && ctx.mod.traits.has(sup.name) && ctx.mod.prefix !== "") {
      sup.name = ctx.mod.prefix + sup.name;
    }
  }
  // An associated type's bound list reads the same way: a bare bound names
  // this module's trait (or an import's), and gains the prefix here.
  for (const member of decl.assocTypes ?? []) {
    for (const bound of member.bounds ?? []) {
      if (!bound.name.includes(".") && ctx.mod.traits.has(bound.name) && ctx.mod.prefix !== "") {
        bound.name = ctx.mod.prefix + bound.name;
      } else if (bound.name.includes(".")) {
        bound.name = rewriteQualifiedHead(bound.name, ctx, bound.nameSpan);
      }
    }
  }
  // A requirement or default-method signature and body walk exactly like a
  // fn declaration's (rewriteCallable): the generic names the method
  // declares are its binding environment, a default body rewrites in the
  // trait's own module scope (its bare value names gain the prefix, its
  // type names the type walk takes, so the body the impl inherits reads
  // absolute names the merged checker resolves anywhere), and a parameter's
  // default value — refused on requirements by the checker, spelled by no
  // trait method — walks the same constant law if the AST ever carries one.
  for (const method of decl.methods) rewriteCallable(method, ctx);
}

/**
 * The imported module whose trait table carries the bare name, for the
 * impl header's own law: an impl of an IMPORTED trait spelled bare
 * (`impl Cell for QRow` in a module that owns no Cell) keys its
 * registration under the trait's merged name, and the merge prefixes it
 * with the bound module's internal name — the same answer the qualified
 * spelling rewrite produces. Undefined when no imported module owns the
 * name (the fallback paths take over).
 *
 * When two or more DIFFERENT imported modules own the bare name the
 * spelling is ambiguous and no import may win silently: the answer carries
 * every written binding head that owns the name (sorted, so the diagnosis
 * reads the same whatever the import order), and the caller reports the
 * ambiguity naming the qualified spellings as the fix.
 */
function ownerImportForTrait(
  name: string,
  ctx: RewriteContext,
): { owner: string } | { ambiguous: string[] } | undefined {
  if (name.includes(".")) return undefined;
  const owners: { head: string; bound: string }[] = [];
  for (const [head, bound] of ctx.file.imports) {
    const scope = ctx.pubSurfaces.get(bound);
    if (scope !== undefined && scope.traits.has(name)) owners.push({ head, bound });
  }
  if (owners.length === 0) return undefined;
  const distinct = new Set(owners.map((o) => o.bound));
  if (distinct.size === 1) return { owner: owners[0]!.bound };
  return { ambiguous: owners.map((o) => o.head).sort() };
}

function rewriteImplDecl(decl: ImplDecl, ctx: RewriteContext): void {
  // The impl's own generic names are the binding environment of its header
  // and associated bindings: a type parameter spelled in the target type
  // (`impl[T] PartialEq for Pair[T]`) or in an associated binding's type
  // stays bare exactly as the checker resolves it — first, before any
  // module type of the same name.
  const names = declParamNames(decl);
  rewriteTypeExpr(decl.targetType, ctx, names);
  // The impl's own module, recorded for the impl-ownership law: the merged
  // header names no origin (a third module's `impl pair.Pair` and the pair
  // module's own `impl Pair` spell the same merged target), so the law's
  // evidence rides the declaration.
  decl.originModule = ctx.mod.prefix;
  // The block's own bounds name this module's traits exactly like a fn's:
  // the bounded-impl spelling's bounds are additional bounds the block
  // resolves its members through, and an unqualified bound must gain the
  // module prefix or it dangles after the merge (rewriteFnDecl's law).
  if (ctx.mod.prefix !== "" && decl.typeParamBounds !== undefined) {
    for (const bound of decl.typeParamBounds) {
      for (const trait of bound.traits) {
        if (!trait.name.includes(".") && ctx.mod.traits.has(trait.name)) {
          trait.name = ctx.mod.prefix + trait.name;
        } else {
          trait.name = rewriteQualifiedHead(trait.name, ctx, trait.nameSpan);
        }
      }
    }
  }
  if (decl.traitName !== undefined) {
    if (!decl.traitName.includes(".")) {
      if (ctx.mod.traits.has(decl.traitName)) {
        decl.traitName = ctx.mod.prefix + decl.traitName;
      } else {
        // The bare name of an IMPORTED trait: the owning import's bound
        // prefixes it, exactly as the qualified spelling would — an impl
        // of another module's trait spelled bare registers under the same
        // merged name the trait's own module spells. Two imported modules
        // owning the name is ambiguous: name both and the qualified
        // spelling that picks one, and key the registration under the first
        // sorted owner so both import orders land the same diagnosis (and
        // the same downstream facts) instead of whichever import came first.
        const owned = ownerImportForTrait(decl.traitName, ctx);
        if (owned !== undefined && "ambiguous" in owned) {
          const heads = owned.ambiguous;
          const named = heads.length === 2
            ? `'${heads[0]!}' and '${heads[1]!}'`
            : heads.map((h) => `'${h}'`).join(", ");
          const picks = heads.map((h) => `'${h}.${decl.traitName}'`).join(" or ");
          errorAt(
            ctx.diagnostics,
            `bare trait '${decl.traitName}' is ambiguous: the imported modules ${named} each declare a pub trait '${decl.traitName}' — spell the trait with its module qualifier (${picks}) so the impl names one trait`,
            decl.traitNameSpan ?? decl.targetType.span,
            "E0206",
          );
          decl.traitName = `${ctx.file.imports.get(heads[0]!)}.${decl.traitName}`;
        } else if (owned !== undefined) {
          decl.traitName = `${owned.owner}.${decl.traitName}`;
        } else {
          decl.traitName = rewriteQualifiedHead(decl.traitName, ctx, decl.traitNameSpan ?? decl.targetType.span);
        }
      }
    } else {
      decl.traitName = rewriteQualifiedHead(decl.traitName, ctx, decl.traitNameSpan ?? decl.targetType.span);
    }
  }
  // The associated bindings are type and value positions of their own: a
  // bound type reads like any annotation (this module's types gain the
  // prefix), and a const binding's initializer is a constant expression the
  // merged checker folds — a bare constant or fn reference gains the module
  // prefix like any top-level value position. Unrewritten, a dependency
  // module's `type Item = Tok;` keeps the bare name the merged module does
  // not know ("unknown type 'Tok'" at the binding) while the same impl as
  // the entry compiles clean.
  for (const binding of decl.assocTypes ?? []) {
    rewriteTypeExpr(binding.type, ctx, names);
  }
  for (const binding of decl.assocConsts ?? []) {
    rewriteTypeExpr(binding.type, ctx, names);
    rewriteExpr(binding.init, ctx, new Set<string>());
  }
  for (const method of decl.methods) rewriteFnDecl(method, ctx, true);
}

function rewriteExtDecl(decl: ExtDecl, ctx: RewriteContext): void {
  // The target type rewrites like an impl header's, over the block's own
  // generic names: a type parameter spelled in the target or its arguments
  // stays bare (the checker resolves the parameter first), and a const
  // argument in the header folds against the merged constant table with the
  // same two-sided law. The ext carries its origin module like an impl
  // does — the rho doc listing and the diagnostic voices read it.
  rewriteTypeExpr(decl.targetType, ctx, declParamNames(decl));
  decl.originModule = ctx.mod.prefix;
  for (const method of decl.methods) rewriteFnDecl(method, ctx, true);
}

/** Rewrite a function's signature and body. Methods keep their names. */
function rewriteFnDecl(decl: FnDecl, ctx: RewriteContext, isMethod: boolean): void {
  if (!isMethod && ctx.mod.prefix !== "") {
    decl.name = ctx.mod.prefix + decl.name;
  }
  rewriteCallable(decl, ctx);
}

/**
 * The signature-and-body walk one callable declaration takes — a top-level
 * fn, an impl or ext method, or a trait requirement with its default body:
 * the same law everywhere (the declaration's generic names are its binding
 * environment, a trailing default walks the constant law over no bindings,
 * the body's value names shadow). The parameter is the structural shape
 * FnDecl and TraitMethodSig both carry, so the trait's method loop takes the
 * identical walk a written impl method does.
 */
function rewriteCallable(
  decl: {
    typeParams?: string[];
    constParams?: ConstParamDecl[];
    typeParamBounds?: { traits: Array<{ name: string; nameSpan: Span }> }[];
    params: Param[];
    returnType?: TypeExpr;
    body?: BlockExpr;
  },
  ctx: RewriteContext,
): void {
  // A bound names this module's traits the same way an impl header does: the
  // trait itself gains the module prefix during the merge, so an unqualified
  // bound must be prefixed too or it dangles after the merge. A qualified
  // bound (`j.Shape`) resolves through the import map like any qualified
  // name.
  if (ctx.mod.prefix !== "" && decl.typeParamBounds !== undefined) {
    for (const bound of decl.typeParamBounds) {
      for (const trait of bound.traits) {
        if (!trait.name.includes(".") && ctx.mod.traits.has(trait.name)) {
          trait.name = ctx.mod.prefix + trait.name;
        } else {
          trait.name = rewriteQualifiedHead(trait.name, ctx, trait.nameSpan);
        }
      }
    }
  }
  // The declaration's generic names are the binding environment of its
  // signature and body (see declParamNames): the checker resolves a type
  // parameter before any module type and a const parameter before any
  // module constant, so the walk leaves those spellings bare even when the
  // module declares an item of the same name. `shadowed` carries the VALUE
  // names only — the const parameters (values the body reads, lowered to
  // instance bindings) and the value parameters — so a body read of the
  // const parameter stays bare instead of folding the module constant's
  // value; the type parameters ride only the type-position environment
  // (`names`), never the value one.
  const names = declParamNames(decl);
  const shadowed = new Set<string>();
  if (decl.constParams !== undefined) {
    for (const cp of decl.constParams) shadowed.add(cp.name);
  }
  for (const param of decl.params) {
    rewriteTypeExpr(param.type, ctx, names);
    // A trailing parameter's default value is a constant form evaluated at
    // the omitting call sites — OUTSIDE the body, where no binding of this
    // declaration is in scope. The constant law admits literals, const
    // items and enum constructors, so the walk's environment names nothing:
    // a module constant's spelling gains the prefix (unwalked, the merged
    // checker read the bare name and refused E0208 "names no constant"), an
    // own enum constructor's head prefixes through the type walk of the
    // path law, and a name that is neither refuses at the check exactly as
    // before.
    if (param.defaultValue !== undefined) rewriteExpr(param.defaultValue, ctx, NO_NAMES);
    shadowed.add(param.name);
    noteShadowBindings(ctx, [[param.name, param.nameSpan]]);
  }
  if (decl.returnType !== undefined) rewriteTypeExpr(decl.returnType, ctx, names);
  // A trait requirement carries no body (the signature is the whole
  // surface); every other callable declares one and walks it.
  if (decl.body !== undefined) rewriteBlock(decl.body, ctx, shadowed, names);
}

/**
 * Record bindings that may shadow an imported module's local name, for the
 * W0010 shadowing lint: `name -> span` pairs, first declaration wins.
 */
function noteShadowBindings(ctx: RewriteContext, pairs: Array<[string, Span]>): void {
  for (const [name, span] of pairs) {
    if (ctx.file.imports.has(name) && !ctx.shadowBindings.has(name)) {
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
    case "TypedBindPat":
      if (!into.has(pattern.name)) into.set(pattern.name, pattern.nameSpan);
      return;
    case "VariantPat":
      for (const field of pattern.fields) patternBindSpans(field, into);
      return;
    default:
      return;
  }
}

/**
 * The empty binding environment: the set every constant-form walk shares
 * when its position names no declaration parameters (a default value, a
 * const-arg expression in a context with no generics in scope). Never
 * mutated — the walkers only read it.
 */
const NO_NAMES: Set<string> = new Set<string>();

/**
 * The declaration's own generic names — its type parameters and its `const`
 * parameters — as one set. These are the binding environment's own names in
 * every signature and body position of that declaration: the checker
 * resolves them FIRST (a type parameter shadows a same-named module type, a
 * const parameter shadows a same-named module constant), so the rewrite must
 * leave them bare even when the module declares an item of the same name.
 * Without them the walk prefixed a declaration's own parameter spellings —
 * `fn idt[P](x: P)` under a module `struct P` welded the signature to
 * `lib.P` (the generic refused at every OTHER instantiation, E0208
 * expected-'lib.P'), and a body read of `fn twice[const N: i32]() { N * 2 }`
 * under a module `const N` folded the MODULE constant's value — the call
 * `twice[7]()` answered 200 where the parameter's answer is 14 — both faces
 * the identical source compiles correctly as the root program, where the
 * empty prefix never moves a name.
 */
function declParamNames(decl: { typeParams?: string[]; constParams?: ConstParamDecl[] }): Set<string> {
  const names = new Set<string>();
  if (decl.typeParams !== undefined) {
    for (const tp of decl.typeParams) names.add(tp);
  }
  if (decl.constParams !== undefined) {
    for (const cp of decl.constParams) names.add(cp.name);
  }
  return names;
}

/**
 * Rewrite a type expression's named types to this module's mangled form.
 * `names` is the binding environment the position sits in — the enclosing
 * declaration's generic names (see declParamNames) — and every position that
 * can carry one threads it: a type parameter of the declaration never gains
 * the module prefix, and a constant expression inside a const-argument slot
 * (`Mat[R, C]`, `[f64; SIZE * 2]`) walks with the same environment, so a
 * const-parameter spelling stays bare while a module constant's spelling
 * gains the prefix. Absent: the position declares no generics of its own and
 * every own-module name prefixes exactly as before.
 */
function rewriteTypeExpr(te: TypeExpr, ctx: RewriteContext, names?: Set<string>, inTypeArgs = false): void {
  if (te.kind === "NamedType") {
    // A qualified name is written against another module (`vector.Item`,
    // `j.Vec3`): its module head resolves through this file's import map —
    // an unqualified name is this module's own item when declared here,
    // UNLESS the name is the declaration's own generic parameter: the
    // checker resolves that parameter first, so prefixing it would weld the
    // signature to the module type.
    if (te.name.includes(".")) {
      te.name = rewriteQualifiedHead(te.name, ctx, te.span);
    } else if (ctx.mod.types.has(te.name) && ctx.mod.prefix !== "" && !(names?.has(te.name) ?? false)) {
      te.name = ctx.mod.prefix + te.name;
    } else if (
      inTypeArgs &&
      !te.name.includes(".") &&
      !ctx.mod.types.has(te.name) &&
      ctx.mod.consts.has(te.name) &&
      ctx.mod.prefix !== "" &&
      !(names?.has(te.name) ?? false)
    ) {
      // A TYPE-ARGUMENT slot carries const arguments beside type arguments
      // (`area[SIDE, 2]()`, `Board[SIDE] { ... }`, `let b: Board[SIDE]`):
      // the slot's bare name that names no type but names a module constant
      // is a constant argument the checker folds against the merged
      // constant table, so it gains the prefix exactly as the constant's
      // other reading positions do. Outside a type-argument list the name
      // stays as the plain type law left it (a type slot reads types only).
      te.name = ctx.mod.prefix + te.name;
    }
    for (const arg of te.typeArgs) rewriteTypeExpr(arg, ctx, names, true);
    return;
  }
  // `dyn Trait` names a trait the same way an impl header does: an
  // unqualified name of this module's trait gains the module prefix; a
  // qualified one (`j.Shape`) resolves through the import map.
  if (te.kind === "DynTypeExpr") {
    if (!te.name.includes(".") && ctx.mod.traits.has(te.name) && ctx.mod.prefix !== "") {
      te.name = ctx.mod.prefix + te.name;
    } else {
      te.name = rewriteQualifiedHead(te.name, ctx, te.span);
    }
    return;
  }
  if (te.kind === "FnTypeExpr") {
    for (const param of te.params) rewriteTypeExpr(param, ctx, names);
    rewriteTypeExpr(te.ret, ctx, names);
  }
  if (te.kind === "TupleTypeExpr") {
    // A tuple's element types rewrite like any other type position: a
    // module-generic (`Pair[T]`) inside a tuple type must gain the module
    // prefix, or the checker resolves it against nothing ("unknown generic
    // type").
    for (const element of te.elems) rewriteTypeExpr(element, ctx, names);
  }
  if (te.kind === "ArrayTypeExpr") {
    // A fixed-array type's element rewrites the same way: a module-generic
    // (`Pair[T]`) inside `[Pair[T]; 2]` must gain the module prefix, or the
    // checker resolves it against nothing ("unknown generic type").
    rewriteTypeExpr(te.elem, ctx, names);
    // The constant-expression length (`[f64; SIZE * 2]` over a const item,
    // `[i32; N]` over the declaration's const parameter) is an EXPRESSION
    // the checker folds against the merged constant table: the module's own
    // constants must gain the prefix here or the fold reads a bare name the
    // merged table does not know (E0213 "names no constant in scope"), while
    // the declaration's const parameters stay bare (`names`) so the
    // instance's own bindings answer. The same walk every other expression
    // position takes, over the position's own binding environment.
    if (te.lengthExpr !== undefined) rewriteExpr(te.lengthExpr, ctx, names ?? NO_NAMES);
  }
  if (te.kind === "ConstArgTypeExpr") {
    // A const-argument slot in a generic's type-argument list
    // (`eye[SIDE, 2]()`, `Mat[R, C]`): the expression folds against the
    // merged constant table exactly like an array length, with the same
    // two-sided law — a module constant gains the prefix, the declaration's
    // const parameter stays bare. Unwalked, the slot's bare constant refused
    // E0213 ("'SIDE' names no constant here") in any non-root module while
    // the identical call compiled as the root program.
    rewriteExpr(te.expr, ctx, names ?? NO_NAMES);
  }
}

function rewriteBlock(block: BlockExpr, ctx: RewriteContext, shadowed: Set<string>, names?: Set<string>): void {
  for (const stmt of block.stmts) rewriteStmt(stmt, ctx, shadowed, names);
  if (block.tail !== undefined) rewriteExpr(block.tail, ctx, shadowed, names);
}

function rewriteStmt(stmt: Stmt, ctx: RewriteContext, shadowed: Set<string>, names?: Set<string>): void {
  switch (stmt.kind) {
    case "LetStmt": {
      // The early-exit binding rewrites like a `while let` header: the
      // matched expression runs before any binding exists (outer shadows),
      // the else block runs without the bindings (its own inner set), and
      // the pattern's names rewrite and shadow for the rest of the block.
      if (stmt.pattern !== undefined) {
        rewritePattern(stmt.pattern, ctx);
        const boundSpans = new Map<string, Span>();
        patternBindSpans(stmt.pattern, boundSpans);
        // The matched expression runs before any binding exists (outer
        // shadows), and the else block runs without the bindings (its own
        // inner set) — both rewrite BEFORE the names shadow.
        rewriteExpr(stmt.init, ctx, shadowed, names);
        if (stmt.elseBlock !== undefined) rewriteBlock(stmt.elseBlock, ctx, new Set(shadowed), names);
        noteShadowBindings(ctx, [...boundSpans]);
        for (const name of boundSpans.keys()) shadowed.add(name);
        return;
      }
      // The initializer runs before the binding exists, so `let f = f(...)`
      // inside a module calls the module-level `f`.
      rewriteExpr(stmt.init, ctx, shadowed, names);
      // The annotation is a type position of the enclosing declaration: a
      // const-argument length (`[i32; SIZE]`) folds against the merged
      // constant table, so the module's own constant gains the prefix and
      // the declaration's own const parameter (in `names`) stays bare.
      if (stmt.type !== undefined) rewriteTypeExpr(stmt.type, ctx, names);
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
      if (stmt.target.kind === "FieldTarget") rewriteExpr(stmt.target.object, ctx, shadowed, names);
      // An index write `obj[i] = v` (or the compound `obj[i] += v`): the
      // indexed expression and the index are expression positions exactly
      // like the field target's object, with the same rewrite law.
      if (stmt.target.kind === "IndexTarget") {
        rewriteExpr(stmt.target.object, ctx, shadowed, names);
        for (const idx of stmt.target.indices) rewriteExpr(idx, ctx, shadowed, names);
      }
      rewriteExpr(stmt.value, ctx, shadowed, names);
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
        rewriteExpr(stmt.cond, ctx, shadowed, names);
        rewriteBlock(stmt.body, ctx, inner, names);
        return;
      }
      rewriteExpr(stmt.cond, ctx, shadowed, names);
      rewriteBlock(stmt.body, ctx, new Set(shadowed), names);
      return;
    case "ForStmt": {
      if (stmt.iterable.kind === "range") {
        if (stmt.iterable.start !== undefined) rewriteExpr(stmt.iterable.start, ctx, shadowed, names);
        if (stmt.iterable.end !== undefined) rewriteExpr(stmt.iterable.end, ctx, shadowed, names);
      } else {
        rewriteExpr(stmt.iterable.expr, ctx, shadowed, names);
      }
      // The zip form's second sequence evaluates once at loop entry, before
      // any binding of either name exists — an expression position of the
      // ENCLOSING scope exactly like the first (`for a, b in xs, gen()`
      // calls the module's own fn; unrewritten, the merged checker read the
      // bare name and refused E0225 "undefined function" while the same
      // header compiled as the root program). Both iterable shapes walk:
      // the range spelling is refused for the zip form at the check, and a
      // refusal's derivative spellings stay walked so nothing dangles.
      if (stmt.second !== undefined) {
        const it = stmt.second.iterable;
        if (it.kind === "range") {
          if (it.start !== undefined) rewriteExpr(it.start, ctx, shadowed, names);
          if (it.end !== undefined) rewriteExpr(it.end, ctx, shadowed, names);
        } else {
          rewriteExpr(it.expr, ctx, shadowed, names);
        }
      }
      const inner = new Set(shadowed);
      inner.add(stmt.name);
      // `for i, v in items` binds the index alongside the element: the
      // index name shadows this module's top-level fns inside the body the
      // same way the element name does, or a body reference to it is
      // rewritten to a mangled fn the loop binding hides.
      if (stmt.indexName !== undefined) inner.add(stmt.indexName);
      // The zip form's second element binding shadows inside the body the
      // same way the first one does.
      if (stmt.second !== undefined) inner.add(stmt.second.name);
      const boundSpans = new Map<string, Span>([[stmt.name, stmt.nameSpan]]);
      if (stmt.indexName !== undefined && stmt.indexNameSpan !== undefined) {
        boundSpans.set(stmt.indexName, stmt.indexNameSpan);
      }
      if (stmt.second !== undefined) boundSpans.set(stmt.second.name, stmt.second.nameSpan);
      if (stmt.destructure !== undefined) destructureBindSpans(stmt.destructure, boundSpans);
      noteShadowBindings(ctx, [...boundSpans]);
      rewriteBlock(stmt.body, ctx, inner, names);
      return;
    }
    case "ReturnStmt":
      if (stmt.value !== undefined) rewriteExpr(stmt.value, ctx, shadowed, names);
      return;
    case "DeferStmt":
      rewriteStmt(stmt.stmt, ctx, shadowed, names);
      return;
    case "ExprStmt":
      rewriteExpr(stmt.expr, ctx, shadowed, names);
      return;
    case "BreakStmt":
      // The break's VALUE is an expression like a return's: its references
      // rewrite (a `break helper(x);` inside a module file qualifies the
      // call the way any other call site does). A labeled break binds and
      // reads nothing.
      if (stmt.value !== undefined) rewriteExpr(stmt.value, ctx, shadowed, names);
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
    case "TypedBindPat":
      into.add(pattern.name);
      return;
    case "VariantPat":
      for (const field of pattern.fields) patternBinds(field, into);
      return;
    default:
      return;
  }
}

function rewriteExpr(expr: Expr, ctx: RewriteContext, shadowed: Set<string>, names?: Set<string>): void {
  switch (expr.kind) {
    case "IdentExpr":
      // A reference to this module's own top-level function (as a callee or a
      // first-class value) — rewritten to its mangled name unless a local
      // binding shadows it. A top-level constant resolves the same way: the
      // bare name gains the module prefix so the merged checker's constant
      // table answers under the mangled key.
      if (ctx.mod.prefix !== "" && !shadowed.has(expr.name)) {
        if (ctx.mod.fns.has(expr.name)) {
          expr.name = ctx.mod.prefix + expr.name;
        } else if (ctx.mod.consts.has(expr.name)) {
          expr.name = ctx.mod.prefix + expr.name;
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
        // The bracketed list is a type-argument list of the enclosing
        // declaration: a const argument in it (`eye[SIDE, 2]()`) folds
        // against the merged constant table, so the module's own constant
        // gains the prefix (`names`) and the declaration's const parameter
        // stays bare.
        for (const te of expr.typeArgs) rewriteTypeExpr(te, ctx, names, true);
      }
      for (const arg of expr.args) rewriteExpr(arg, ctx, shadowed, names);
      return;
    case "IndexExpr":
      // An index read `obj[i]` (the sugar's node): both the indexed
      // expression and the index itself are ordinary expression positions —
      // `lib.make()[0]` indexes an imported module's call result and
      // `xs[lib.pick(i)]` carries a qualified path inside the brackets —
      // so both sides must ride the same walk as every other expression,
      // or the checker sees the unrewritten `lib.make` path and reports
      // "unknown enum 'lib'".
      rewriteExpr(expr.object, ctx, shadowed, names);
      for (const idx of expr.indices) rewriteExpr(idx, ctx, shadowed, names);
      return;
    case "FieldExpr":
      rewriteExpr(expr.object, ctx, shadowed, names);
      return;
    case "UnaryExpr":
      rewriteExpr(expr.operand, ctx, shadowed, names);
      return;
    case "BinaryExpr":
      rewriteExpr(expr.left, ctx, shadowed, names);
      rewriteExpr(expr.right, ctx, shadowed, names);
      return;
    case "CastExpr":
      rewriteExpr(expr.expr, ctx, shadowed, names);
      rewriteTypeExpr(expr.targetType, ctx, names);
      return;
    case "TryExpr":
      rewriteExpr(expr.expr, ctx, shadowed, names);
      return;
    case "AwaitExpr":
      // The await's operand is an ordinary call position (`await sleepMs(ms)`
      // — the async extern's completion-form read): the callee rewrites like
      // any other call's, or a prefixed module's own async extern is
      // invisible to its own await (the E0225 names the unrewritten name).
      rewriteExpr(expr.expr, ctx, shadowed, names);
      return;
    case "StructLitExpr":
      rewriteStructLit(expr, ctx, shadowed, names);
      return;
    case "BlockExpr":
      rewriteBlock(expr, ctx, new Set(shadowed), names);
      return;
    case "LoopExpr":
      // No header expression: only the body's references rewrite, into a
      // scope where the loop (if labeled) shadows nothing extra — labels are
      // not value names.
      rewriteBlock(expr.body, ctx, new Set(shadowed), names);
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
        rewriteExpr(expr.cond, ctx, shadowed, names);
        rewriteBlock(expr.thenBranch, ctx, inner, names);
      } else {
        rewriteExpr(expr.cond, ctx, shadowed, names);
        rewriteBlock(expr.thenBranch, ctx, new Set(shadowed), names);
      }
      if (expr.elseBranch !== undefined) {
        if (expr.elseBranch.kind === "IfExpr") rewriteExpr(expr.elseBranch, ctx, shadowed, names);
        else rewriteBlock(expr.elseBranch, ctx, new Set(shadowed), names);
      }
      return;
    case "MatchExpr": {
      rewriteExpr(expr.scrutinee, ctx, shadowed, names);
      for (const arm of expr.arms) {
        rewritePattern(arm.pattern, ctx);
        const inner = new Set(shadowed);
        patternBinds(arm.pattern, inner);
        const boundSpans = new Map<string, Span>();
        patternBindSpans(arm.pattern, boundSpans);
        noteShadowBindings(ctx, [...boundSpans]);
        // The guard is an expression position like the body, checked with the
        // arm's bindings in scope — a reference to this module's own fn or
        // constant inside one must gain the mangled name the same way, or the
        // merged checker reads the bare name and reports "undefined function"
        // for the flattened module (the root program's empty prefix never
        // saw it). An arm binding of the same name shadows the module item
        // here exactly as it does in the body.
        if (arm.guard !== undefined) rewriteExpr(arm.guard, ctx, inner, names);
        rewriteExpr(arm.body, ctx, inner, names);
      }
      return;
    }
    case "ClosureExpr": {
      const inner = new Set(shadowed);
      const boundSpans = new Map<string, Span>();
      for (const param of expr.params) {
        rewriteTypeExpr(param.type, ctx, names);
        inner.add(param.name);
        boundSpans.set(param.name, param.nameSpan);
      }
      noteShadowBindings(ctx, [...boundSpans]);
      rewriteTypeExpr(expr.returnType, ctx, names);
      rewriteBlock(expr.body, ctx, inner, names);
      return;
    }
    case "ComptimeExpr":
      // The comptime prefix's operand is an ordinary expression position:
      // the wrapped call's callee and arguments rewrite like any call's, or
      // the merged checker sees the unrewritten names and reports them
      // undefined.
      rewriteExpr(expr.expr, ctx, shadowed, names);
      return;
    case "InterpStringExpr":
      for (const part of expr.parts) {
        if (part.kind === "expr") rewriteExpr(part.expr, ctx, shadowed, names);
      }
      return;
    case "TupleExpr":
      // A tuple literal's elements are ordinary expressions: a reference to
      // this module's own top-level function inside one must gain the mangled
      // name like any other call or value position, or the checker reports
      // "undefined function" for the flattened module.
      for (const element of expr.elems) rewriteExpr(element, ctx, shadowed, names);
      return;
    case "ArrayLitExpr":
    case "SetLitExpr":
      // Collection literal elements are ordinary expression positions too —
      // same law as the tuple case above.
      for (const element of expr.elems) rewriteExpr(element, ctx, shadowed, names);
      return;
    case "MapLitExpr":
      // Both sides of every entry are ordinary expression positions.
      for (const entry of expr.entries) {
        rewriteExpr(entry.key, ctx, shadowed, names);
        rewriteExpr(entry.value, ctx, shadowed, names);
      }
      return;
    case "RangeExpr":
      // A range VALUE in expression position (the receiver of a range-method
      // chain — `(0..bitLen(n)).rev()` in a for header — a let-bound range,
      // a slice endpoint): both bounds are ordinary expression positions, so
      // a bound calling this module's fn gains the prefix like any callee.
      // The for header's own range iterable rewrites its endpoints at the
      // statement, but an expression-position RangeExpr reached the default
      // and its bounds kept the bare name — the merged checker read
      // `bitLen` where only `w.bitLen` is registered (E0225) while the same
      // module as the entry compiled clean.
      if (expr.start !== undefined) rewriteExpr(expr.start, ctx, shadowed, names);
      if (expr.end !== undefined) rewriteExpr(expr.end, ctx, shadowed, names);
      return;
    case "SliceExpr":
      // The sliced expression is an ordinary expression position exactly
      // like IndexExpr's object (`make()[0..2]` chains a module call into
      // the view): unwalked, the postfix base kept the bare name and the
      // merged checker refused E0225 "undefined function" while the same
      // spelling over an IndexExpr postfix (`make()[0]`) resolved.
      rewriteExpr(expr.object, ctx, shadowed, names);
      // The open-slice spelling's bounds are expression positions the same
      // way (`xs[0..bitLen(n)]` — the endpoints computed): the same law the
      // RangeExpr case states, and the same refusal when missed.
      if (expr.start !== undefined) rewriteExpr(expr.start, ctx, shadowed, names);
      if (expr.end !== undefined) rewriteExpr(expr.end, ctx, shadowed, names);
      return;
    case "SpreadExpr":
      // The spread's inner expression is an ordinary expression position
      // (`total(1, make()...)` computes the tail by a module call): unwalked,
      // the argument's elements kept the bare name and the merged checker
      // refused E0225 while the same call with an explicit binding compiled.
      rewriteExpr(expr.expr, ctx, shadowed, names);
      return;
    default:
      return; // literals and ErrorExpr bind nothing
  }
}

function rewriteStructLit(expr: StructLitExpr, ctx: RewriteContext, shadowed: Set<string>, names?: Set<string>): void {
  if (!expr.name.includes(".") && ctx.mod.types.has(expr.name) && ctx.mod.prefix !== "") {
    expr.name = ctx.mod.prefix + expr.name;
  } else {
    // A qualified literal head (`j.Vec3 { ... }`) resolves through this
    // file's import map like any qualified name.
    expr.name = rewriteQualifiedHead(expr.name, ctx, expr.nameSpan);
  }
  if (expr.typeArgs !== undefined) {
    // A struct literal's bracketed list is a type-argument list (`Board[SIDE]
    // { ... }`): const-argument slots fold against the merged constant table
    // under the same two-sided law as a call's.
    for (const te of expr.typeArgs) rewriteTypeExpr(te, ctx, names, true);
  }
  // The field values are ordinary expression positions in the enclosing
  // scope: a bare head there (`fill: scene.bg` under a `scene` parameter)
  // answers to the same shadow set as every other expression.
  for (const field of expr.fields) rewriteExpr(field.value, ctx, shadowed);
  if (expr.base !== undefined) rewriteExpr(expr.base, ctx, shadowed);
}

/**
 * Rewrite a pattern's enum and type references (module-qualified or
 * own-module). The walk recurses through EVERY composite pattern shape the
 * parser produces — variant payloads, tuple elements, struct heads and
 * fields, or-alternatives, at-binding sub-patterns and slice elements —
 * because a qualified enum head may sit at any depth: a directory module's
 * sibling unit matching `(Json.Null, Json.Null)` or `Json.Null |
 * Json.Bool(_)` needs its heads rewritten exactly like a top-level arm's, or
 * the merged checker reads the unrewritten name and reports "unknown enum".
 * Wildcards, identifiers, literals, ranges and the error node name no enum
 * and bind no type, so they stay leaves.
 */
function rewritePattern(pattern: Pattern, ctx: RewriteContext): void {
  switch (pattern.kind) {
    case "TypedBindPat":
      // The downcast arm's written type is a type position: an own-module
      // type gains the module prefix, a qualified one resolves through the
      // import map — the same walk an annotation takes.
      rewriteTypeExpr(pattern.ty, ctx);
      return;
    case "VariantPat": {
      if (pattern.enumName !== undefined) {
        if (pattern.enumName.includes(".")) {
          const head = pattern.enumName.split(".")[0]!;
          const bound = ctx.file.imports.get(head);
          if (bound !== undefined) {
            // `j.Color.Red` under the alias: the enum head joins the bound
            // module's internal name so the merged table answers. The
            // boundary fact is the enum's.
            refuseNonPubUse(bound, pattern.enumName.split(".")[1]!, ctx, pattern.span);
            pattern.enumName = `${bound}${pattern.enumName.slice(head.length)}`;
          } else if (ctx.mod.allModuleNames.has(head)) {
            errorAt(
              ctx.diagnostics,
              `module '${head}' is not imported here; imports are not re-exported, add import "${head}" to this file`,
              pattern.span,
            );
            // Blank the pattern so the checker does not repeat the diagnosis.
            Object.assign(pattern, { kind: "ErrorPat" });
            return;
          } else if (ctx.file.failedImports.has(head)) {
            // The import failed at its declaration (E0201/E0202 named it); the
            // pattern through its name is derivative — blank it for the checker.
            Object.assign(pattern, { kind: "ErrorPat" });
            return;
          }
        } else if (ctx.mod.types.has(pattern.enumName) && ctx.mod.prefix !== "") {
          pattern.enumName = ctx.mod.prefix + pattern.enumName;
        }
      }
      for (const field of pattern.fields) rewritePattern(field, ctx);
      return;
    }
    case "TuplePat":
      // A tuple pattern's elements are pattern positions at full depth —
      // `(Json.Null, Json.Null)` carries a qualified head per element, and a
      // nested tuple carries its own.
      for (const elem of pattern.elems) rewritePattern(elem, ctx);
      return;
    case "StructPat":
      // A struct pattern's head names a type: an own-module name gains the
      // module prefix, a qualified one resolves through the import map —
      // the same law a struct literal's head takes. The field sub-patterns
      // are pattern positions too (`Point { pos: Json.Null, .. }`): the
      // field walk is the same walk.
      if (!pattern.name.includes(".") && ctx.mod.types.has(pattern.name) && ctx.mod.prefix !== "") {
        pattern.name = ctx.mod.prefix + pattern.name;
      } else {
        pattern.name = rewriteQualifiedHead(pattern.name, ctx, pattern.span);
      }
      for (const field of pattern.fields) rewritePattern(field.pattern, ctx);
      return;
    case "OrPat":
      // Every or-alternative is a whole pattern with its own heads —
      // `Json.Null | Json.Bool(_)` qualifies each side independently.
      for (const alt of pattern.alts) rewritePattern(alt, ctx);
      return;
    case "AtPat":
      // The at-binding's sub-pattern after `@` is a pattern position at full
      // depth: `v @ Json.Null` carries the qualified head inside the binding.
      rewritePattern(pattern.pattern, ctx);
      return;
    case "SlicePat":
      // Slice elements are pattern positions: `[Json.Null, ..rest]` carries a
      // qualified head in the prefix (the `..rest` tail binds a name only).
      for (const elem of pattern.prefix) rewritePattern(elem, ctx);
      return;
    default:
      return; // WildcardPat, IdentPat, LitPat, RangePat, ErrorPat: leaves
  }
}

/**
 * Rewrite a `.` path expression. The first segment — the name this file
 * WRITES, alias or stem — decides, under the fixed resolution order:
 * - a local binding of the head wins FIRST (the checker reads the chain as a
 *   field walk); when the head is also an imported module's name the shadow
 *   is recorded for the W0010 lint, because every such use silently reads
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
    if (ctx.file.imports.has(head)) {
      const uses = ctx.shadowedModuleUses.get(head);
      if (uses !== undefined) uses.push(expr.span);
      else ctx.shadowedModuleUses.set(head, [expr.span]);
    }
    return;
  }

  const bound = ctx.file.imports.get(head);
  if (bound !== undefined) {
    if (segments.length === 2) {
      // `vector.helper` used as a value: an IdentExpr with the mangled name
      // — the written head resolves through the import map first, so an
      // alias joins the bound module's internal name. Rewritten in place
      // (the node's parents hold it by identity); the leftover `segments`
      // field is emptied and dropped.
      refuseNonPubUse(bound, segments[1]!, ctx, expr.segmentSpans?.[1] ?? expr.span);
      const record = expr as unknown as Record<string, unknown>;
      record.kind = "IdentExpr";
      record.name = `${bound}.${segments[1]}`;
      delete record.segments;
      delete record.segmentSpans;
      return;
    }
    if (segments.length === 3) {
      // `vector.Color.Red` — collapse the module into the enum name. The
      // boundary fact is the enum's: a variant crosses when its enum is pub.
      refuseNonPubUse(bound, segments[1]!, ctx, expr.span);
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
  if (ctx.mod.consts.has(head)) {
    if (ctx.mod.prefix !== "") segments[0] = ctx.mod.prefix + head;
    return;
  }

  if (ctx.mod.types.has(head)) {
    if (segments.length === 2) {
      if (ctx.mod.prefix !== "") segments[0] = ctx.mod.prefix + head;
      return;
    }
    if (segments.length === 3) {
      // `Type.Variant.method` — the constructor-prefix chain (the checker's
      // splitCtorHeadChain splits it and walks the rest as a method read).
      // The driver holds no variant table, so the shape passes through and
      // the checker adjudicates: a variant head splits; anything else keeps
      // the too-many-segments voice there.
      if (ctx.mod.prefix !== "") segments[0] = ctx.mod.prefix + head;
      return;
    }
    errorAt(
      ctx.diagnostics,
      `path '${segments.join(".")}' has too many segments; at most module.Type.Variant is supported`,
      expr.span,
    );
    return;
  }

  if (ctx.mod.allModuleNames.has(head)) {
    errorAt(
      ctx.diagnostics,
      `module '${head}' is not imported here; imports are not re-exported, add import "${head}" to this file`,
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

  if (ctx.file.failedImports.has(head)) {
    // The import itself failed (E0201/E0202 named it at the declaration), so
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
  for (const record of state.moduleOrder) {
    if (record.stem !== "") allModuleNames.add(record.stem);
  }
  for (const record of state.moduleOrder) {
    record.scope.allModuleNames = allModuleNames;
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
  /**
   * The target-arm bookkeeping, per module: the names whose declarations
   * carry a `cfg(target(…))` selection (the arm groups the fallback law
   * checks), whether any declaration of the name SURVIVED selection, and
   * whether the load-time duplicate law already dropped the name (E0208
   * refused the build; the coverage refusal would only cascade). One entry
   * per module record.
   */
  const armGroups = new Map<ModuleRecord, { armed: Map<string, { span: Span; targets: string[] }>; kept: Set<string>; dupDropped: Set<string> }>();
  /** Per-file selection results, resolved after every file has selected. */
  const plans: Array<{ info: ProjectModuleInfo; mod: ModuleScope; file: FileScope; kept: Item[] }> = [];
  const armGroupOf = (record: ModuleRecord) => {
    let g = armGroups.get(record);
    if (g === undefined) {
      g = { armed: new Map(), kept: new Set(), dupDropped: new Set() };
      armGroups.set(record, g);
    }
    return g;
  };
  /** The target names one attribute run's `cfg(target(…))` selections spell — the names the parser accepted only (a refused name's refusal is the one diagnostic; the arm never arms a coverage group). */
  const targetArmsOf = (attrs: ImportDecl["attributes"]): string[] => {
    const out: string[] = [];
    for (const attr of attrs ?? []) {
      if (attr.attr === "cfg" && attr.isTarget === true && attr.refused !== true && !out.includes(attr.name)) out.push(attr.name);
    }
    return out;
  };
  for (const info of state.order) {
    const record = state.moduleOf.get(info)!;
    const mod = record.scope;
    const file = state.fileScopes.get(info)!;
    // The module-level contract gate, before anything else: a
    // `#![requires(name)]` whose capability the build does not provide
    // refuses the module (E0318 at the attribute) and every name it declares
    // joins the dropped table — the whole file is one variant this build
    // does not select.
    let fileRefused = false;
    const unmetContractNames: string[] = [];
    for (const attr of info.ast.attributes ?? []) {
      if (attr.attr !== "requires") continue;
      // A name the parser refused (its E0100 is the one diagnostic) never
      // re-judges here: the contract gate answers only for names the
      // vocabulary accepted and this build actually lacks.
      if (attr.refused === true) continue;
      if (!state.features.includes(attr.name)) {
        errorAt(
          state.diagnostics,
          `this module states #![requires(${attr.name})] and this build does not provide it — add "${attr.name}" to the build's [build].features list, or drop the contract`,
          attr.span,
          "E0318",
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
        state.cfgDropped.set(mod.prefix + name, note);
        if (item.kind === "StructDecl" || item.kind === "EnumDecl") {
          droppedTypeNames.add(mod.prefix + name);
        }
      }
      continue;
    }
    const kept: Item[] = [];
    const drops = state.duplicateNames.get(info);
    const arms = armGroupOf(record);
    for (const item of info.ast.items) {
      // A cross-file duplicate (E0208 named both files at load time) never
      // reaches the merge: the earlier file's declaration is the namespace's.
      if (drops !== undefined) {
        const name = selectionItemName(item);
        if (name !== undefined && drops.has(name)) {
          arms.dupDropped.add(name);
          continue;
        }
      }
      // The root file owns the entry point; a module's main is a diagnostic
      // and is dropped so the root's main stays the program's main.
      if (info !== rootInfo && item.kind === "FnDecl" && item.name === "main") {
        errorAt(state.diagnostics, "main is only valid in the program's root file", item.nameSpan);
        continue;
      }
      if (item.kind === "ImplDecl" || item.kind === "ExtDecl") {
        const target = selectionTargetTypeName(item);
        // The impl's own run decides first: a cfg'd-out impl is the dropped
        // variant of the whole block, and every method it carries joins the
        // dropped table (keyed `T.m`, the way the checker's method
        // resolution spells a miss) before the block disappears. An ext
        // block selects the same way — its methods join the type's surface
        // exactly like an impl's.
        const implVariant = firstFailingCfg(item.attributes, state.features, state.target);
        if (implVariant !== undefined) {
          if (target !== undefined) {
            for (const method of item.methods) {
              state.cfgDropped.set(`${mod.prefix}${target}.${method.name}`, implVariant);
            }
          }
          continue;
        }
        // A kept impl's methods select individually: a dropped method is the
        // variant of `Type.method`.
        const keptMethods: FnDecl[] = [];
        for (const method of item.methods) {
          if (!attributesSelect(method.attributes, state.features, state.target)) {
            const variant = firstFailingCfg(method.attributes, state.features, state.target);
            if (variant !== undefined && target !== undefined) {
              state.cfgDropped.set(`${mod.prefix}${target}.${method.name}`, variant);
            }
            continue;
          }
          keptMethods.push(method);
        }
        // The target-arm groups of a KEPT impl: every surviving method's key
        // closes its group (an unconditional method is the fallback a group
        // needs), and an armed method's spelled targets name the group.
        if (target !== undefined) {
          for (const method of keptMethods) {
            const key = `${mod.prefix}${target}.${method.name}`;
            const methodArms = targetArmsOf(method.attributes);
            if (methodArms.length > 0) {
              const entry = arms.armed.get(key) ?? { span: method.nameSpan, targets: [] };
              entry.targets = [...new Set([...entry.targets, ...methodArms])];
              arms.armed.set(key, entry);
            }
            arms.kept.add(key);
          }
        }
        item.methods = keptMethods;
        kept.push(item);
        continue;
      }
      // The build's selection law: a cfg'd-out item is one variant of its
      // name — dropped before anything type-checks (its body never checks),
      // with the name joining the dropped table so a use is the ordinary
      // undefined-name error naming the variant.
      if (!attributesSelect(item.attributes, state.features, state.target)) {
        const variant = firstFailingCfg(item.attributes, state.features, state.target);
        const name = selectionItemName(item);
        if (variant !== undefined && name !== undefined) {
          state.cfgDropped.set(mod.prefix + name, variant);
          if (item.kind === "StructDecl" || item.kind === "EnumDecl") {
            droppedTypeNames.add(mod.prefix + name);
          }
        }
        // A target-armed declaration that dropped joins its name's group:
        // the coverage law asks after it once every file has selected.
        const itemArms = targetArmsOf(item.attributes);
        if (itemArms.length > 0 && name !== undefined) {
          const entry = arms.armed.get(name) ?? { span: topLevelNameSpan(item) ?? item.span, targets: [] };
          entry.targets = [...new Set([...entry.targets, ...itemArms])];
          arms.armed.set(name, entry);
        }
        continue;
      }
      // A surviving declaration closes its name's target-arm group: one kept
      // declaration — an armed arm or an unconditional fallback — means the
      // build's target is served.
      const itemArms2 = targetArmsOf(item.attributes);
      const keptName = selectionItemName(item);
      if (keptName !== undefined) {
        if (itemArms2.length > 0) {
          const entry = arms.armed.get(keptName) ?? { span: topLevelNameSpan(item) ?? item.span, targets: [] };
          entry.targets = [...new Set([...entry.targets, ...itemArms2])];
          arms.armed.set(keptName, entry);
        }
        arms.kept.add(keptName);
      }
      kept.push(item);
    }
    plans.push({ info, mod, file, kept });
  }
  // The target-arm coverage law: every name armed with `cfg(target(…))`
  // declarations keeps at least one arm under this build's target, or an
  // unconditional fallback, or the build refuses by name — silently
  // compiling a target group to nothing would leave every use of the name
  // the dropped-variant error, and the program would not know which target
  // its build failed to serve.
  for (const [record, group] of armGroups) {
    for (const [name, entry] of group.armed) {
      if (group.kept.has(name) || group.dupDropped.has(name)) continue;
      errorAt(
        state.diagnostics,
        `no arm of '${name}' survives this build: its declarations are target-selected (${entry.targets.map((t) => `target(${t})`).join(", ")}) and the build's target is '${state.target}' — add an unconditional fallback declaration, or an arm for target '${state.target}' (the manifest's [host].target names the build's target)`,
        entry.span,
        "E0321",
      );
    }
  }
  // The impl-orphan pass, after every file has selected: an impl whose
  // TARGET type this build dropped is part of the dropped variant — its
  // methods join the dropped table and the impl never reaches the checker
  // (which would refuse the unknown type). Targets resolve through the
  // importing file's own import map, so a qualified impl header
  // (`impl geo.Point` in the root) keys exactly the merged name a use
  // spells. The pub surfaces join the rewrite context here: every module's
  // namespace registered by now, so the boundary law reads complete tables.
  const pubSurfaces = new Map<string, ModuleScope>();
  for (const record of state.moduleOrder) {
    pubSurfaces.set(record.name, record.scope);
  }
  for (const { info, mod, file, kept } of plans) {
    const withoutOrphanImpls: Item[] = [];
    for (const item of kept) {
      if (item.kind === "ImplDecl" || item.kind === "ExtDecl") {
        const target = selectionTargetMergedName(item, mod, file);
        if (target !== undefined && droppedTypeNames.has(target)) {
          for (const method of item.methods) {
            state.cfgDropped.set(`${target}.${method.name}`, `cfg-out of '${target}'`);
          }
          continue;
        }
      }
      withoutOrphanImpls.push(item);
    }
    mergedItems.push(...rewriteModule(withoutOrphanImpls, mod, file, state.diagnostics, pubSurfaces));
  }

  const rootAst = rootInfo.ast;
  const moduleCompleteOrder = new Map<string, number>();
  for (const record of state.moduleOrder) {
    moduleCompleteOrder.set(record.name, record.completeOrder);
  }
  return {
    module: { kind: "Module", items: mergedItems, span: rootAst.span, moduleCompleteOrder },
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
function selectionTargetTypeName(item: ImplDecl | ExtDecl): string | undefined {
  const target = item.targetType;
  return target.kind === "NamedType" ? target.name : undefined;
}

/**
 * An impl block's target type's MERGED name — what the merged program and
 * the checker spell (`geo.Point` for the geo file's Point, qualified or
 * not). The orphan pass compares against the project's kept type names.
 */
function selectionTargetMergedName(
  item: ImplDecl | ExtDecl,
  mod: ModuleScope,
  file: FileScope,
): string | undefined {
  const written = selectionTargetTypeName(item);
  if (written === undefined) return undefined;
  if (!written.includes(".")) return mod.prefix + written;
  const cut = written.indexOf(".");
  const bound = file.imports.get(written.slice(0, cut));
  return bound === undefined ? written : `${bound}.${written.slice(cut + 1)}`;
}

/** True when `path` sits inside any of the display-path roots (or equals one). */
export function isUnderAny(path: string, roots: readonly string[]): boolean {
  return roots.some((root) => root.length > 0 && (path === root || path.startsWith(`${root}/`)));
}

/** The display path's directory segment directly above the file (`std/linalg/mod.rho` -> `linalg`). */
function dirSegmentAbove(path: string): string {
  const parts = path.split("/");
  return parts.length >= 2 ? parts[parts.length - 2]! : path;
}

/** A display path's file stem without directories (`std/hex.rho` -> `hex`). */
function stemOfPath(path: string): string {
  const stripped = path.split(/[\\/]/).pop() ?? path;
  const dot = stripped.lastIndexOf(".");
  return dot > 0 ? stripped.slice(0, dot) : stripped;
}

// `locateDiagnostic` and `moduleAtOffset` live in host.ts (the light host
// face) so hosts that only run and inspect compiled modules never load this
// pipeline module for them; the names re-export from here for every
// existing consumer.
export { locateDiagnostic, moduleAtOffset };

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

  // The shared region's build contract (E0323): the manifest loader passes
  // `shared-region-bytes` through on purpose (a profile may layer the
  // feature in), so the project check judges the pairing here — the orphan
  // build refuses before anything else reports, with the cure named. The
  // single-file driver's twin sits in check(); the emitter keeps its own
  // refusal as the direct-API backstop.
  if (options.build?.sharedRegionBytes !== undefined && !state.features.includes("threads")) {
    errorAt(state.diagnostics, SHARED_REGION_ORPHAN_MESSAGE, makeSpan(0, 0), "E0323");
  }

  // Composite source: the root file first (spans unshifted), then each
  // imported file after a newline, so per-file line/column numbers stay the
  // real ones.
  let composite = "";
  for (const info of state.order) {
    composite += (composite.length > 0 ? "\n" : "") + info.source;
  }

  const { module, rootModule } = mergeModules(state);

  // The build's feature gates ride the check stage: a build whose `features`
  // list omits "simd" rejects every SIMD builtin call at its site, so a build
  // that turns the surface off is enforced where the calls are written.
  // The unit hints ride with them: the checker's forgotten-import diagnostic
  // ("std/text exists but is not imported") reads the table built below.
  const moduleHints = unitImportHints(options.dependencyUnits);
  // The dependency roots (for the lint voice's isDependency split). No
  // dependency NAME confers anything: a dependency named `std` marks no
  // files and grants no primitives — the only primitive vocabulary the
  // checker resolves from rho source is the intrinsic module's, reached by
  // the reserved `core/raw` import, never by a route or a root.
  const depRoots: string[] = [];
  for (const scope of state.projectScopes) {
    for (const dep of scope.dependencies) {
      depRoots.push(dep.root);
    }
  }
  // The intrinsic module's reach: the files the loader loaded from the
  // compiler's own embedded source (the reserved `core/raw` import, and
  // core.builtins' eager import of the same module). The checker resolves
  // the bare implementation vocabulary only inside these ranges — keyed on
  // the load's own mark, never on a path, a route or a file name.
  const rawRanges: { start: number; end: number }[] = [];
  for (const info of state.order) {
    if (state.moduleOf.get(info)?.scope.intrinsic === true) {
      rawRanges.push({ start: info.base, end: info.base + info.source.length });
    }
  }
  // The mint alias classes: two modules whose stems collide are ONE module
  // resolved twice when their entry files' bytes are equal — the same
  // package reached through two install roots (the workspace's nested link
  // beside the root install). The loader minted the second registration
  // `$N` to keep the names distinct; the checker's method-sugar fallback
  // searches the merged table by name suffix, so without the class it would
  // read one function as several candidates and refuse a call the
  // qualified spelling resolves unambiguously. The class maps the minted
  // name to the first taker and rides to the checker for exactly that
  // collapse. Two genuinely different modules whose stems collide (two
  // packages shipping one unit name) carry different bytes: no alias, both
  // registrations stand, and the ambiguity refusal names them exactly as
  // before.
  const mintAliases = new Map<string, string>();
  const stemFirst = new Map<string, { name: string; source: string }>();
  for (const record of state.moduleOrder) {
    const entry = record.files[0];
    if (entry === undefined) continue;
    const first = stemFirst.get(record.stem);
    if (first === undefined) {
      stemFirst.set(record.stem, { name: record.name, source: entry.source });
      continue;
    }
    if (first.source === entry.source) mintAliases.set(record.name, first.name);
  }
  // The impl blocks' collection order: each module listed after every module
  // it (transitively) imports, the root last — a post-order walk of the
  // load's import graph (cycles are refused at load, so the walk is a DAG).
  // The checker collects impl blocks in this order: an imported impl
  // header's instantiation reads the bounds its dependencies' impl blocks
  // registered at their own collection, and the load order (which
  // interleaves an importer's siblings between its dependencies) must never
  // decide whose impls answer.
  const importedModules = new Map<string, Set<string>>();
  for (const info of state.order) {
    const record = state.moduleOf.get(info);
    if (record === undefined) continue;
    let set = importedModules.get(record.name);
    if (set === undefined) {
      set = new Set();
      importedModules.set(record.name, set);
    }
    for (const imp of info.imports) {
      if (imp.module !== undefined) set.add(imp.module);
    }
  }
  const implCollectionOrder: string[] = [];
  const topoSeen = new Set<string>();
  const visitImports = (name: string): void => {
    if (topoSeen.has(name)) return;
    topoSeen.add(name);
    for (const dep of importedModules.get(name) ?? []) visitImports(dep);
    implCollectionOrder.push(name);
  };
  for (const record of state.moduleOrder) visitImports(record.name);
  const checked = checkModule(module, state.diagnostics, {
    simdDisabled: !simdSurfaceEnabled(options.build),
    features: state.features,
    implCollectionOrder,
    ...(options.build?.define !== undefined ? { define: options.build.define } : {}),
    // The host-surface gate: the build's `[host] wasi` setting (the
    // manifest's `[host]` table, the compiler option's spelling) and the
    // library flag (a library's main has no `_start` wrapper to refuse).
    ...(options.build?.host?.wasi !== undefined ? { hostWasi: options.build.host.wasi } : {}),
    ...(options.build?.library === true ? { libraryBuild: true } : {}),
    // The comptime budgets: the build's `[build.comptime]` ceilings, handed
    // to the checker whose drain runs the evaluations.
    ...(options.build?.comptime !== undefined ? { comptime: options.build.comptime } : {}),
    ...(options.build?.libInstantiate !== undefined ? { libInstantiate: options.build.libInstantiate } : {}),
    ...(state.linkDepGenericItems.size > 0 ? { linkDepGenericItems: state.linkDepGenericItems } : {}),
    // The flat-boundary policy: `[abi] canonical = "flat"` lifts the
    // inline-group refusal at the export/extern signatures, and the flat
    // thunks the compile injects carry the wire.
    ...(options.build?.canonical === "flat" ? { canonicalFlat: true } : {}),
    ...(state.cfgDropped.size > 0 ? { cfgDropped: state.cfgDropped } : {}),
    ...(mintAliases.size > 0 ? { mintAliases } : {}),
    ...(moduleHints !== undefined ? { moduleHints } : {}),
    ...(rawRanges.length > 0 ? { rawRanges } : {}),
  });
  // The lint voice: the documentation and style lints over the modules the
  // caller asked for (rho lint's per-file targets or the whole-compile
  // voice). A compile that already failed stays as it is — a broken file's
  // recovered AST is no lint target. Nothing about a root's own path turns
  // the lints on: the std profile's module-example lint rides the explicit
  // profile roots the lint command passes (`rho lint --std-profile`), and
  // no directory or route name selects a lint by itself.
  if (options.lints !== undefined && !checked.diagnostics.some((d) => d.severity === "error")) {
    const profileRoots = options.lints.stdProfile ?? [];
    for (let i = 0; i < state.order.length; i++) {
      const info = state.order[i]!;
      const isDependency = isUnderAny(info.path, depRoots);
      // A profiled top-level unit is the FILE module `<root>/<unit>.rho` —
      // or the DIRECTORY module `<root>/<unit>/` through its entry: the
      // entry's own header run is the module doc the W0011 law reads (the
      // module doc's law puts the doc on the entry, so the law follows it).
      // A sibling unit's file never carries the unit's example law, and a
      // nested directory (`<root>/tests/...`) stays outside: the segment
      // above the entry names the unit, exactly one below the profile root.
      const isProfiledUnit = isUnderAny(info.path, profileRoots);
      const isTopLevelProfiledUnit =
        isProfiledUnit &&
        profileRoots.some(
          (root) =>
            info.path === `${root}/${stemOfPath(info.path)}.rho` ||
            (info.isModuleEntry === true &&
              info.path === `${root}/${dirSegmentAbove(info.path)}/mod.rho`),
        );
      const voice = lintVoiceFor(options.lints, {
        path: info.path,
        isRoot: i === 0,
        isDependency,
      });
      checked.diagnostics.push(
        ...lintModule({
          source: info.source,
          module: info.ast,
          base: info.base,
          path: info.path,
          isProfiledUnit,
          isTopLevelProfiledUnit,
          voice,
          types: checked.typeOf,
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
