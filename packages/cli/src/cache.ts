/**
 * The shared compile cache: `.rho-cache/` beside a project's `rho.toml`
 * (or beside a standalone `.rho` file), keyed on the compile's identity
 * inputs — the local compiler build identity (a content hash over the
 * compiler build's emitted `.js` tree, so a mid-iteration compiler rebuild
 * can never answer from pre-change entries), the toolchain version and the
 * compiler's ABI pair (the compiled bytes' dialect), the root source's
 * hash, the manifest's hash, the host's mode and the resolved emit options
 * (debug, features, define, the memory shape — everything the emitter
 * reads), and the std-removal setting — with the whole import closure
 * validated by content. Every host that compiles a `.rho` file rides it:
 * the CLI's build, the register, and the vite/esbuild/webpack plugins.
 *
 * A cache entry stores the compiled wasm plus the compile's input list —
 * every module file the project loaded, in load order, each with its
 * content hash and, for the files, the (mtimeMs, size, ctimeMs) stat the
 * entry was written under. A lookup hashes the cheap identity inputs into
 * a key, reads that key's entry, and validates every recorded input — by
 * stat where the recorded stat still matches the file, by content
 * everywhere else: any edit anywhere in the closure (the root, an imported
 * unit, a std unit, a path dependency) misses, and so does an added or
 * removed import (the root's hash moves). What a hit returns is therefore
 * what the same compile would have answered — byte-identical by
 * construction, and pinned by a test that compares a cold build against a
 * warm one.
 *
 * The unit list also feeds the hosts' watch graphs and the debug glue's
 * source table on the hit path, where no compile ran: a hit re-validates
 * the recorded files and re-derives each file's composite offset the way
 * the project loader laid them out — the root first, then each imported
 * file after a newline.
 *
 * The declarations each host writes beside the sources are compiled
 * through the same cache: an imported unit's standalone compile runs
 * once per (unit, manifest, mode, features, define) across every load,
 * so a warm session compiles a project once per edit — the project
 * compile itself — and nothing more.
 *
 * Nothing here is authoritative: the directory is disposable build
 * state (gitignore it), a truncated or corrupt entry is a miss — the
 * record's own parse and key check refuse a corrupt record, and the
 * record's hash over the wasm bytes (`wasmSha`) refuses truncated or
 * edited bytes, which would otherwise be served blind and fail the run's
 * instantiation under an engine stack trace — and a write lands through a
 * temp file renamed into place so two concurrent builds of one project
 * cannot tear an entry. The directory is bounded: every write prunes it
 * (once per process per directory) back under the entry and byte budgets
 * the prune law states at its site — the key hashes the root source's
 * content, so every edit mints a new key and orphans the old pair, and
 * without the prune a watch session accrues dead entries without end.
 */

import { createHash } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type Dirent,
  type Stats,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The cache's bootstrap scalars ride the compiler's light constants entry:
// keying a cache must never load the compile pipeline itself.
import { CORE_BUILTINS_ENTRY, CORE_RAW_ENTRY, RHO_ABI_MAJOR, RHO_ABI_MINOR, VERSION } from "@play-rho/compiler/constants";
import type { EmitOptions, ProjectModuleInfo } from "@play-rho/compiler";

/** The cache directory's name, created beside a manifest or a source file. */
export const RHO_CACHE_DIRNAME = ".rho-cache";

/**
 * The live counts, for the tools that pin the cache's behavior: a build
 * that compiles once and loads twice must show exactly one real
 * `compileProject` call between the loads. Process-global by design —
 * one build process, one set of numbers.
 */
export const rhoCacheStats = { compiles: 0, hits: 0, misses: 0 };

/** SHA-256 over UTF-8 text, hex. */
function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** SHA-256 over raw bytes, hex. */
function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Stable JSON: object keys sorted, so two builds spelling one table in
 * different orders hash the same. Functions drop (JSON.stringify skips
 * them) — the emit options' `onReport` sink never rides the key.
 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * One input file of a compile: its display path and its content hash.
 * A synthetic module (the compiler's own runtime core, whose display path
 * names no file on disk) rides with its source stored — it re-hashes
 * against the stored text, not a file.
 *
 * `stat` is the side-record the lookup's fast path reads: the file's
 * (mtimeMs, size, ctimeMs) observed at entry-write time, recorded only
 * after the file's current bytes were re-read and hashed equal to `sha` —
 * so a recorded stat attests "the hashed content was on disk under this
 * stat". A lookup whose fresh stat equals the recorded one trusts the
 * content without re-reading or re-hashing it; every other shape (no stat
 * recorded, a stat field, a stat error) falls to the content hash. The
 * ctime leg is what makes mtime+size equality safe to trust: mtime and
 * size are both userland-settable (utimes, tar extraction, rsync -a), so
 * a same-size edit under a restored mtime would forge the pair — but the
 * kernel moves ctime on every inode data or metadata change and no userland
 * call sets it, so the forged shape trips the ctime comparison into the
 * content hash, which misses.
 *
 * `n` is the unit's character length, recorded beside the stat: the hit
 * path derives every unit's composite base offset from the predecessors'
 * lengths (the same arithmetic the project loader ran), which on the fast
 * path must not read the texts. A fast-path unit always rides a recorded
 * `n` — the same entry write put both there.
 */
interface CacheUnit {
  path: string;
  sha: string;
  source?: string;
  stat?: { m: number; s: number; c: number };
  n?: number;
}

/**
 * One row of a compile's leak-report naming tables: a runtime type tag, the
 * IR kind it came from, the name the compile's IR answers for it, and — for
 * a struct — whether the type carries a drop hook. The run's leak report
 * reads exactly this off the compile result — a hit has no compile to read,
 * so the record carries the rows.
 */
export interface TypeTagRecord {
  kind: "struct" | "enum" | "closure";
  tag: number;
  name: string;
  drop?: boolean;
}

/** The on-disk entry record beside the wasm bytes. */
interface CacheEntry {
  key: string;
  toolchain: string;
  units: CacheUnit[];
  /**
   * The wasm file's content hash at write time. The record's units carry
   * their own shas, and the bytes are the entry's whole answer — a copy cut
   * short by a full disk, an interrupted rsync or a crash-recovered
   * filesystem would otherwise be served blind and fail the run's
   * instantiation with an engine stack trace instead of missing (the
   * truncation the header law names). A record without it is a record this
   * law does not trust: a miss.
   */
  wasmSha?: string;
  /**
   * True when the entry carries a source map: the build asked for one
   * (`build.sourcemap` rides the key), and the map's JSON sits beside the
   * wasm at `<key>.map`. A hit re-reads it with the bytes; a record that
   * names a map the disk does not hold is a miss (a build without its
   * map would write an artifact whose section points at nothing).
   */
  map?: boolean;
  /**
   * The leak report's naming rows (the compile's own struct, enum and
   * closure tags), when the compile answered an IR. A hit hands them back
   * so a cached run's leak report names types exactly as a fresh one does.
   */
  tags?: TypeTagRecord[];
}

/**
 * The `.rho-cache` directory for one compile: beside the manifest when
 * one runs, beside the root file otherwise — unless the host pins the
 * directory itself (`cacheDir`).
 */
export function rhoCacheDir(file: string, manifestPath: string | null, cacheDir?: string): string {
  if (cacheDir !== undefined) return cacheDir;
  return path.join(path.dirname(manifestPath ?? file), RHO_CACHE_DIRNAME);
}

/**
 * The unit list a served compile carries — the compile's inputs in load
 * order, the root first, each with its composite base offset (the offset
 * its first character sits at in the joined composite source), its source
 * text, and its path as the compiler displayed it. Everything the hosts
 * derive from `project.modules` (watch files, the debug glue's source
 * table, the per-unit declarations) reads off it, both on the fresh path
 * and on the hit path.
 */

/** The compile a miss runs, and what it must answer. */
export interface RhoCacheCompile {
  ok: boolean;
  wasm?: Uint8Array | undefined;
  modules: ProjectModuleInfo[];
  /**
   * The compile's leak-report naming rows (see TypeTagRecord), when the
   * compile answered an IR — recorded beside the bytes and served back on
   * a hit, so a cached run's leak report names types like a fresh one.
   */
  typeTags?: TypeTagRecord[] | undefined;
  /**
   * True when the caller refuses to have this compile recorded: the served
   * shape would differ from what a fresh compile answers (the CLI's run
   * prints a successful compile's diagnostics — warnings — on every
   * invocation, and a hit carries none, so a diagnostics-bearing success
   * must always recompile). The compile's bytes still answer this lookup;
   * only the memoization is skipped.
   */
  noStore?: boolean | undefined;
  /**
   * The build's source map JSON (`build.sourcemap`), when the compile
   * produced one: stored beside the wasm and served back on a hit, so a
   * cached `--sourcemap` build still writes its `.map`. Absent on a build
   * that asked for none.
   */
  sourceMap?: string | undefined;
}

/** One input unit of a served compile, as the result carries it. */
export interface RhoCacheUnit {
  path: string;
  base: number;
  source: string;
  isRoot: boolean;
}

/** A served compile: the bytes, the input list, and the bytes' cache file. */
export type RhoCacheResult =
  | {
      ok: true;
      wasm: Uint8Array;
      units: Array<{ path: string; base: number; source: string; isRoot: boolean }>;
      /** True when the bytes came from the cache (no compile ran). */
      hit: boolean;
      /**
       * The file the bytes live at under `.rho-cache/` — the on-disk copy
       * a host that must name a real wasm file (a dev-mode URL asset)
       * points at. Present for hits and misses alike.
       */
      wasmPath: string;
      /**
       * The build's source map JSON, when the build asked for one (`build.
       * sourcemap` rides the key) — the stored map on a hit, the fresh one
       * on a miss. Present only when the build carries a map.
       */
      sourceMap?: string;
      /**
       * The leak report's naming rows — the compile's on a miss, the
       * stored record's on a hit — present when the compile answered an
       * IR (an empty array is a real answer: a program with no user
       * types).
       */
      typeTags?: TypeTagRecord[];
    }
  | {
      /** The compile failed; its diagnostics stay the caller's to report. */
      ok: false;
    };

/** Options of `rhoCachedProjectCompile` — the compile itself is the caller's. */
export interface RhoCachedCompileOptions {
  /**
   * The root file's path, as the compile names it (`ProjectOptions.path`).
   * Anchors the default cache directory and the key's directory field.
   */
  file: string;
  /**
   * The root file's source text, as the compile reads it. Hashed into the
   * key: an edit to the entry file moves the key before any disk work.
   */
  source: string;
  /** The manifest the compile runs under, or null when the file is standalone. */
  manifestPath: string | null;
  /** The manifest's text (read by the host's context builder); null with no manifest. */
  manifestText: string | null;
  /**
   * The host's mode identity: the resolved mode plus whatever raw string
   * selected a profile ("release", "dev", "staging" — the profile table
   * is part of the manifest's hash, the chosen name is not).
   */
  mode: string;
  /**
   * The module identity path the compile records in the module's trap
   * source-name region (`ProjectOptions.modulePath`, falling back to
   * `ProjectOptions.path`) — passed when it is NOT derivable from the
   * already-keyed inputs: a manifest-relative entry spelling, or a path the
   * caller typed (two spellings of one file compile to different bytes and
   * must not share an entry). Absent means the host names the module by the
   * absolute `file` itself, which `dir` and `source` already imply.
   */
  modulePath?: string | undefined;
  /**
   * The optimization level the compile runs at (`ProjectOptions.opt` — the
   * CLI's `--opt none|size|speed`). It decides which IR passes run and so
   * which bytes come out, and it rides OUTSIDE the resolved emit options —
   * the host passes it here so two levels never share one key.
   */
  opt?: "none" | "size" | "speed" | undefined;
  /** The resolved emit options the compile runs with (functions ignored). */
  build?: EmitOptions | undefined;
  /**
   * The enabled project-feature names (the manifest's `[features]` defaults
   * plus the host's `--features` additions), when the build carries one.
   * The manifest text hash already covers a table edit; this names what the
   * FLAG moved — a spelled addition the manifest does not carry, hashed as
   * the sorted set so the same selection hashes the same key.
   */
  features?: string[];
  /**
   * The cache directory, when the host pins it; the default is
   * `.rho-cache` beside the manifest (or beside the root file without
   * one). Different hosts compiling one project share the directory.
   */
  cacheDir?: string;
  /**
   * The compile to run on a miss. Answers the project compile's result:
   * ok, the wasm and the loaded modules in load order — or ok:false with
   * the diagnostics the caller reports itself. Nothing failure-shaped is
   * ever cached.
   */
  compile: () => RhoCacheCompile;
}

/**
 * The hit-or-null probe the lazy hosts use: a caller that only wants the
 * pipeline loaded on an actual miss asks this first, and reaches
 * `rhoCachedProjectCompile` (whose miss arm compiles) only when it answers
 * null. The identity checks are the compile path's own — the same key, the
 * same closure re-hash, the same sourcemap downgrade — so a probe miss is
 * exactly the compile arm's miss.
 */
export function rhoCacheLookup(options: Omit<RhoCachedCompileOptions, "compile">): RhoCacheResult | null {
  // The fail-closed law: a build the identity cannot attest serves no
  // entry — the compile runs fresh, and nothing below is read.
  if (compilerBuildIdentity() === undefined) return null;
  const key = cacheKey(options);
  const dir = rhoCacheDir(options.file, options.manifestPath, options.cacheDir);
  const hit = readHit(dir, key);
  if (hit !== null) {
    // A compile whose request carries a sourcemap must answer a map: an
    // entry recorded without one (the request changed under the recorded
    // key, or a cache written before the map rode the entry) is not the
    // build the request asked for — it downgrades to a miss and recompiles.
    if (options.build?.sourcemap === undefined || hit.sourceMap !== undefined) {
      return hit;
    }
  }
  return null;
}

/**
 * Compile a `.rho` project through the shared cache: a hit answers the
 * stored bytes plus the re-read input list, a miss runs the caller's
 * compile and records the entry. Never throws for cache reasons — a
 * corrupt, truncated or racing entry is a miss — and never caches a
 * failure: a compile that answers no wasm comes back as `{ ok: false }`,
 * its diagnostics untouched for the caller's own refusal shape.
 */
export function rhoCachedProjectCompile(options: RhoCachedCompileOptions): RhoCacheResult {
  const hit = rhoCacheLookup(options);
  if (hit !== null) {
    rhoCacheStats.hits++;
    return hit;
  }
  rhoCacheStats.misses++;
  const key = cacheKey(options);
  const dir = rhoCacheDir(options.file, options.manifestPath, options.cacheDir);
  const project = options.compile();
  if (!project.ok || project.wasm === undefined) {
    return { ok: false };
  }
  rhoCacheStats.compiles++;
  // The write's own gate: an unattestable compiler build records nothing
  // (an entry keyed under a guessed identity would poison the directory
  // for the build that can attest it), beside the noStore law below.
  const attestable = compilerBuildIdentity() !== undefined;
  if (project.noStore === true || !attestable) {
    return {
      ok: true,
      wasm: project.wasm,
      units: unitsWithBases(project.modules.map((m) => ({ path: m.path, source: m.source }))),
      hit: false,
      wasmPath: path.join(dir, `${key}.wasm`),
      // The unstored compile still answers everything it answered: the map
      // the build asked for rides the served shape exactly as it would ride
      // a stored entry — the noStore law's own words ("the compile's bytes
      // still answer this lookup; only the memoization is skipped") name
      // the answer, not the bytes alone. An unattested build skips the
      // cache, never the compile's own answer (CI run 52108114922's
      // node-26 red was exactly this arm dropping the map: the build wrote
      // the module, printed no map line, and exited 0 map-less).
      ...(project.sourceMap !== undefined ? { sourceMap: project.sourceMap } : {}),
      ...(project.typeTags !== undefined ? { typeTags: project.typeTags } : {}),
    };
  }
  writeEntry(
    dir,
    key,
    {
      key,
      toolchain: VERSION,
      wasmSha: sha256Bytes(project.wasm),
      units: project.modules.map((module) =>
        // The compiler's own runtime modules (core.builtins and the
        // core/raw intrinsic module) answer synthetic display paths — no
        // file backs either; their sources ride the entry so the composite
        // reconstruction and the validation both see them. Every file unit
        // records its character length (`n`): the hit path derives the
        // composite base offsets from the predecessors' lengths, which the
        // stat fast path must not read the texts to know.
        module.path === CORE_BUILTINS_ENTRY || module.path === CORE_RAW_ENTRY
          ? { path: module.path, sha: sha256(module.source), source: module.source }
          : { path: module.path, sha: sha256(module.source), n: module.source.length },
      ),
      ...(project.sourceMap !== undefined ? { map: true } : {}),
      ...(project.typeTags !== undefined ? { tags: project.typeTags } : {}),
    },
    project.wasm,
    project.sourceMap,
  );
  return {
    ok: true,
    wasm: project.wasm,
    units: unitsWithBases(project.modules.map((m) => ({ path: m.path, source: m.source }))),
    hit: false,
    wasmPath: path.join(dir, `${key}.wasm`),
    ...(project.sourceMap !== undefined ? { sourceMap: project.sourceMap } : {}),
    ...(project.typeTags !== undefined ? { typeTags: project.typeTags } : {}),
  };
}

/**
 * The local compiler build identity: a content hash over the emitted
 * `.js` tree of the `@play-rho/compiler` build this process would load —
 * every file under the package's `dist/src`, sorted by their
 * slash-normalized relative paths, each file's path and bytes feeding one
 * sha256. The key's other compiler inputs (the npm version, the ABI pair)
 * stand still while a compiler source edit rebuilds the package in place —
 * a development iteration that a version- or ABI-keyed cache would serve
 * green from pre-change entries — so the identity rides the key and every
 * rebuild of the compiler orphans the entries the previous build wrote.
 *
 * The inputs and the laws, at the site:
 *
 * - Content, not stat. A content hash answers the same identity across
 *   rebuilds that emit identical bytes (an incremental `tsc -b` that
 *   produces no changed output) and cannot be forged the way a
 *   userland-settable mtime can. The pass is content over every file, so
 *   the per-process cost is the read-and-hash of the dist tree — and the
 *   attestation fast path (the record beside the tree, the laws at
 *   IdentityAttestation) lets a process whose dist still carries the last
 *   hash's stat triples answer that hash without re-reading it: stat-only
 *   when attested, full hash on the first open after any rebuild (which
 *   re-records), and every mismatch falls to content. The trust chain is
 *   the entry units' own: a recorded stat attests content because the
 *   write hashed the very bytes it stat'ed, and ctime closes the forging
 *   gap the same way.
 * - Emitted code only. The `.d.ts` and `.js.map` siblings ride nothing the
 *   compile reads; the `.js` tree is what the compile executes.
 * - Resolved, not imported. The package is located through
 *   `import.meta.resolve` (the same resolution the compile's own import
 *   takes) and hashed from disk — the light-bootstrap law holds: a cache
 *   lookup must never load the compile pipeline, and this reads file
 *   bytes only.
 * - Lazy and held. The hash runs on the first cache open of the process —
 *   never at import, so the light arms (`--version`, `--help`, the error
 *   paths) never pay it — and the answer is held for the process's life:
 *   one process loads one compiler build (a rebuild cannot hot-swap into
 *   a running module graph), so re-hashing per lookup would only tax the
 *   declaration pass's many compiles.
 * - Fail-closed. A build the cache cannot attest — the resolution fails,
 *   `dist/src` is missing, a file will not read — answers undefined, and
 *   an unattested build serves nothing and records nothing: the lookups
 *   miss and the writes skip. Serving entries keyed under a guessed or
 *   absent identity would be the very false-green this input exists to
 *   close.
 */
let heldBuildIdentity: string | undefined | null = null;

/**
 * The identity fast path's on-disk attestation, at the compiler package's
 * own root (`.rho-build-identity.json` beside its package.json — the
 * package's `files` ships `dist/src` only, so the record never rides the
 * published tarball, and one record per package checkout means per-dist
 * attestation with no cross-tree state): the identity the last full
 * content hash answered, recorded with the (mtimeMs, size, ctimeMs) triple
 * every hashed file carried AT WRITE TIME — stat taken first, bytes read
 * and hashed second, the stat recorded beside the hash of the very bytes
 * the read answered. The trust law is the entry units' own (readHit's,
 * verifiedStatRecord's order): a recorded stat attests "this content hash
 * was on disk under this stat", the ctime leg is the kernel-maintained one
 * no userland call sets, so a lookup whose fresh walk stats every file
 * equal to the record answers the recorded identity WITHOUT re-reading or
 * re-hashing — the same shortcut the units' stat fast path takes, applied
 * to the identity's own inputs. A rebuild writes new files (new stats) or
 * edits one (mtime and ctime move) and the triple comparison refuses into
 * the full content hash, which re-answers and re-records. The residual is
 * readHit's own: a platform whose stat ctime is the birth time rather than
 * the inode change time degrades to mtime+size there, exactly as the
 * units' fast path does. Content, not stat, stays the law — the stat is
 * only ever read THROUGH a content-verified attestation, and every
 * mismatch, absence or unreadable record falls to the full hash.
 */
interface IdentityAttestation {
  /** The record's own shape version. */
  v: 1;
  /** The content identity the full hash answered. */
  identity: string;
  /** Slash-relative dist path -> (mtimeMs, size, ctimeMs) per hashed file. */
  files: Record<string, [number, number, number]>;
}

/** The attestation file's name, at the compiler package's root (outside
 * the shipped `dist/src`, so the publish gate's file-kind law never sees
 * it; the walk collects `.js` files under `dist/src` only, so the record
 * never feeds the identity it attests). */
const IDENTITY_ATTESTATION_NAME = ".rho-build-identity.json";

/**
 * The attested identity for the walked file list, when the on-disk record
 * still holds: every file's fresh stat must equal the recorded triple and
 * the file SETS must match exactly (an added or removed file is a new
 * build). Undefined on any mismatch — the caller runs the full hash.
 */
function attestedIdentity(packageRoot: string, distSrc: string, files: string[]): string | undefined {
  const raw = readOrNull(path.join(packageRoot, IDENTITY_ATTESTATION_NAME));
  if (raw === null) return undefined;
  let record: IdentityAttestation;
  try {
    const parsed = JSON.parse(raw.toString("utf8")) as IdentityAttestation;
    if (
      parsed?.v !== 1 ||
      typeof parsed.identity !== "string" ||
      parsed.identity.length === 0 ||
      parsed.files === null ||
      typeof parsed.files !== "object" ||
      Array.isArray(parsed.files)
    ) {
      return undefined;
    }
    record = parsed;
  } catch {
    return undefined;
  }
  const recorded = record.files;
  if (Object.keys(recorded).length !== files.length) return undefined;
  for (const file of files) {
    const relative = path.relative(distSrc, file).split(path.sep).join("/");
    const triple = recorded[relative];
    const st = statOrNull(file);
    if (
      triple === undefined ||
      !Array.isArray(triple) ||
      triple.length !== 3 ||
      st === null ||
      st.mtimeMs !== triple[0] ||
      st.size !== triple[1] ||
      st.ctimeMs !== triple[2]
    ) {
      return undefined;
    }
  }
  return record.identity;
}

/**
 * Record the identity the full hash just answered, with each file's
 * write-time stat. Best effort throughout — a read-only or vanished dist
 * (the npm-installed package) records nothing and every process pays the
 * full hash, exactly the pre-attestation law; a raced write is last-writer
 * -wins and every record's identity is a content hash of that record's own
 * file set. The write lands through a temp file renamed into place, so a
 * concurrent lookup never parses a torn record.
 */
function recordIdentityAttestation(packageRoot: string, distSrc: string, files: string[], identity: string): void {
  try {
    const record: IdentityAttestation = { v: 1, identity, files: {} };
    for (const file of files) {
      const st = statOrNull(file);
      if (st === null) return; // a file gone between hash and stat: no record at all
      record.files[path.relative(distSrc, file).split(path.sep).join("/")] = [st.mtimeMs, st.size, st.ctimeMs];
    }
    const target = path.join(packageRoot, IDENTITY_ATTESTATION_NAME);
    const tmp = path.join(packageRoot, `${IDENTITY_ATTESTATION_NAME}.${process.pid}.tmp`);
    writeFileSync(tmp, JSON.stringify(record));
    renameSync(tmp, target);
  } catch {
    // A dist the process cannot write (an npm install, a read-only mount)
    // keeps the full-hash law; nothing here is a build failure.
  }
}

/** The compiler package root of the module URL `import.meta.resolve`
 * answered: the nearest enclosing directory whose package.json names the
 * package — the exports map hides package.json, so the entry file's
 * directory walk is the honest route. Undefined when the walk exits the
 * tree without finding the root. */
function compilerPackageRootOf(entryUrl: string): string | undefined {
  let dir = path.dirname(fileURLToPath(entryUrl));
  for (;;) {
    try {
      const manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { name?: unknown };
      if (manifest.name === "@play-rho/compiler") return dir;
    } catch {
      // Not a package root (or unreadable): keep walking up.
    }
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** The held identity, computed on this process's first cache open.
 * Undefined when the compiler build cannot be attested (see the block
 * above). */
export function compilerBuildIdentity(): string | undefined {
  if (heldBuildIdentity !== null) return heldBuildIdentity ?? undefined;
  let entry: string;
  try {
    entry = import.meta.resolve("@play-rho/compiler");
  } catch {
    heldBuildIdentity = undefined;
    return undefined;
  }
  const root = compilerPackageRootOf(entry);
  const distSrc = root === undefined ? undefined : path.join(root, "dist", "src");
  if (distSrc === undefined || !statSync(distSrc, { throwIfNoEntry: false })) {
    heldBuildIdentity = undefined;
    return undefined;
  }
  const files: string[] = [];
  const walk = (base: string): boolean => {
    let entries: Dirent[];
    try {
      entries = readdirSync(base, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const item of entries) {
      const child = path.join(base, item.name);
      if (item.isDirectory()) {
        if (!walk(child)) return false;
      } else if (item.isFile() && item.name.endsWith(".js")) {
        files.push(child);
      }
    }
    return true;
  };
  if (!walk(distSrc)) {
    heldBuildIdentity = undefined;
    return undefined;
  }
  files.sort((a, b) => {
    const ra = path.relative(distSrc, a).split(path.sep).join("/");
    const rb = path.relative(distSrc, b).split(path.sep).join("/");
    return ra < rb ? -1 : ra > rb ? 1 : 0;
  });
  // The attested fast path: the walk already stat'ed nothing, so the
  // attestation's own stat pass (one stat per file, no reads) decides —
  // all triples equal means the last full hash's inputs stand unchanged
  // and its identity answers again, without the read-and-hash pass the
  // unattested shape pays per process.
  const attested = root !== undefined ? attestedIdentity(root, distSrc, files) : undefined;
  if (attested !== undefined) {
    heldBuildIdentity = attested;
    return heldBuildIdentity;
  }
  const hash = createHash("sha256");
  for (const file of files) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(file);
    } catch {
      heldBuildIdentity = undefined;
      return undefined;
    }
    hash.update(path.relative(distSrc, file).split(path.sep).join("/"));
    hash.update(new Uint8Array([0]));
    hash.update(bytes);
  }
  heldBuildIdentity = hash.digest("hex");
  if (root !== undefined) recordIdentityAttestation(root, distSrc, files, heldBuildIdentity);
  return heldBuildIdentity;
}

/**
 * The cache key for one compile: the key's own version, the local compiler
 * build identity (the emitted `.js` tree of the compiler build this process
 * resolved — a mid-iteration compiler rebuild must never answer from
 * pre-change entries; an unattestable build disables the cache entirely,
 * the fail-closed law at `compilerBuildIdentity`), the toolchain version
 * and the compiler's ABI pair (an output-dialect change — the section's
 * grammar moved — must invalidate every entry even while the npm version
 * stands still), the root source's hash, the manifest's hash, the mode
 * string, the module identity path when the host passes one, the
 * optimization level, the resolved emit options and the std setting, hashed
 * over their stable JSON. The root file's own directory rides the key — two
 * same-named files in different directories resolving imports differently
 * must not thrash one shared entry. `v` is the key's own bump: an output
 * change that moves neither the toolchain version nor the ABI pair — the
 * object-layout moves do exactly that — invalidates every entry once, the
 * way v2 rode the string header's +24 move. v3 added the module identity
 * path and the optimization level to the keyed inputs (both change the
 * emitted bytes without moving anything else the key spelled). v4 rides
 * the feature selection joining the key in both run arms beside the build
 * arms — an entry a run recorded under one selection must not answer a
 * differently selected run, and the entries the unkeyed runs wrote under
 * a selection poison the null key for the plain run, so every pre-v4
 * entry invalidates once. v5 rides the rho_abi section's record order fix
 * (the docs record moving before the worker-exports record): the emitted
 * section's bytes changed under the standing 1.7 pair, so a pre-fix
 * entry must not answer a fixed build. v6 rides the component face's
 * canonical fixes (the WIT speller passes an already-kebab core export
 * name through; the option adapter spells the canonical none=0/some=1
 * disc): the emitted adapter and world bytes changed under the standing
 * pair, so a pre-fix component build must not answer a fixed one. v7 rode
 * the explicit-host cutover taking the std opt-out back out of the key
 * (the `std` boolean left with the builtin-std injection it keyed). v8
 * rides the compiler build identity joining the key: every pre-identity
 * entry invalidates once, and with it every cache a compiler rebuild could
 * have answered green. v9 rides the record's wasm integrity field
 * (`wasmSha`) joining the served bytes' law: a pre-cure entry's record
 * spells no bytes hash, so every entry the previous key generation wrote
 * invalidates once.
 */
function cacheKey(options: Omit<RhoCachedCompileOptions, "compile">): string {
  return sha256(
    stableStringify({
      v: 9,
      compiler: compilerBuildIdentity(),
      toolchain: VERSION,
      abi: `${RHO_ABI_MAJOR}.${RHO_ABI_MINOR}`,
      dir: path.dirname(options.file).split(path.sep).join("/"),
      source: sha256(options.source),
      manifest: options.manifestPath === null || options.manifestText === null ? null : sha256(options.manifestText),
      mode: options.mode,
      modulePath: options.modulePath ?? null,
      opt: options.opt ?? null,
      build: options.build ?? null,
      ...(options.features !== undefined ? { features: [...options.features].sort() } : { features: null }),
    }),
  );
}

/** The composite base offset of each unit: root at 0, each next after a newline. */
function unitsWithBases(units: Array<{ path: string; source: string }>): RhoCacheUnit[] {
  let base = 0;
  return units.map((unit, index) => {
    const entry = { path: unit.path, base, source: unit.source, isRoot: index === 0 };
    base += unit.source.length + (index < units.length - 1 ? 1 : 0);
    return entry;
  });
}

/** Read a file's bytes or null; existence is not assumed. */
function readOrNull(file: string): Buffer | null {
  try {
    return readFileSync(file);
  } catch {
    return null;
  }
}

/** Stat a file or null; existence is not assumed. */
function statOrNull(file: string): Stats | null {
  try {
    return statSync(file);
  } catch {
    return null;
  }
}

/**
 * A not-yet-read file's text, materializing on the first call and holding
 * there. The stat fast path trusted the file without reading it, so the
 * read waits for a consumer that actually names the text (a trap report's
 * composite, a debug build's source table); the consumers that read only
 * paths and offsets (the watch graph, the per-unit declaration pass, the
 * report's unit table) never pay it. A file that vanishes between the
 * lookup's stat and this read answers the empty string — the same degraded
 * result the offset bounds-checks already spell ("no position named"), not
 * a throw inside a report the caller cannot retry.
 */
function fileTextReader(unitPath: string): () => string {
  let text: string | undefined;
  return () => {
    if (text === undefined) {
      try {
        text = readFileSync(unitPath, "utf8");
      } catch {
        text = "";
      }
    }
    return text;
  };
}

/**
 * The hit path's served unit list: the composite base offsets derived from
 * the predecessors' lengths (the recorded `n` on a stat-validated unit,
 * the in-hand text's own length on a content-validated one — the same
 * arithmetic the project loader ran), each unit's text materializing on
 * first access through the served object's own getter.
 */
function servedUnits(units: HitUnit[]): RhoCacheUnit[] {
  let base = 0;
  return units.map((unit, index) => {
    const entry = { path: unit.path, base, source: "", isRoot: index === 0 } as RhoCacheUnit;
    let text: string | undefined = unit.text;
    Object.defineProperty(entry, "source", {
      enumerable: true,
      configurable: true,
      get(): string {
        if (text === undefined) text = unit.read !== undefined ? unit.read() : "";
        return text;
      },
    });
    base += (unit.n ?? (text !== undefined ? text.length : 0)) + (index < units.length - 1 ? 1 : 0);
    return entry;
  });
}

/** One validated input of a hit: its text when content validation read it,
 * else the deferred reader the stat fast path trusts. */
interface HitUnit {
  path: string;
  text?: string;
  read?: () => string;
  n?: number;
}

/**
 * The hit path: read the entry, validate every recorded input — by the
 * recorded stat's (mtimeMs, size, ctimeMs) equality where it still matches
 * the file, by content everywhere else — and answer the stored wasm with
 * the unit list. Null on any mismatch — a changed, missing or unreadable
 * file, or a corrupt record.
 *
 * The invalidation law, stated at the site: the three-field stat equality
 * is the fast-path identity, and content hashing is the miss law and the
 * drift check's backbone. The root source and the manifest text never ride
 * the fast path at all — their hashes are the key itself, checked before
 * any disk work. A recorded stat is trusted only because the entry write
 * verified it against the content (stat observed, then bytes read and
 * hashed equal to the compile's own unit hash), so "stat matches" means
 * "the hashed content was on disk under this stat at write time". Any
 * stat difference — any of the three fields, the file gone, or no stat
 * recorded (old entries, a mid-compile edit at write time) — falls to the
 * full content hash, the exact law this file always answered by: an edit
 * that moves mtime, size or ctime is caught exactly as before, and a moved
 * or deleted file stat-errors into the content path, whose failed read
 * misses.
 *
 * Why the tuple cannot be forged into serving stale output: mtime and size
 * are userland-settable (utimes, tar extraction, rsync -a), so a same-size
 * edit under a restored mtime would reproduce the pair — the shape a plain
 * mtime+size key serves stale on. The ctime leg closes it: the kernel
 * moves ctime on every inode data or metadata change (writes, chmod,
 * utimes itself) and no userland call sets it, so the edited file's ctime
 * sits strictly past the recorded one and the comparison refuses into the
 * content hash, which misses. The tuple therefore holds on every POSIX
 * filesystem regardless of timestamp granularity; the named residual is a
 * platform whose stat ctime is the birth time rather than the inode
 * change time (Windows), where the ctime leg never moves and the law
 * degrades to mtime+size. The LSP's mtime-keyed read cache carries a
 * cousin law (handlers.ts' readProjectFile), with size and the unforgable
 * ctime joined here and the key-hashed root and manifest — the two inputs
 * whose staleness would actually change the program — kept exact.
 */
function readHit(dir: string, key: string): Extract<RhoCacheResult, { ok: true }> | null {
  const raw = readOrNull(path.join(dir, `${key}.json`));
  if (raw === null) return null;
  let entry: CacheEntry;
  try {
    entry = JSON.parse(raw.toString("utf8")) as CacheEntry;
  } catch {
    return null;
  }
  if (entry?.key !== key || !Array.isArray(entry.units) || entry.units.length === 0) return null;
  const units: HitUnit[] = [];
  for (const unit of entry.units) {
    if (typeof unit?.path !== "string") return null;
    if (typeof unit.source === "string") {
      // A synthetic module: re-hash the stored source, never a file.
      if (sha256(unit.source) !== unit.sha) return null;
      units.push({ path: unit.path, text: unit.source });
      continue;
    }
    // The stat fast path: the recorded (mtimeMs, size, ctimeMs) still
    // observed on the file is the entry's own write-time attestation that
    // the hashed content sits there — trust it and defer the read. The
    // ctime leg is the unforgable one (kernel-maintained, no userland
    // setter), so a restored-mtime same-size edit cannot reproduce the
    // tuple. A fast-path unit always rides its recorded length (the same
    // write put both there); a stat-shaped unit without one is a shape
    // this law does not trust, and it falls to the content hash below.
    const recorded = unit.stat;
    const fresh = recorded !== undefined && typeof unit.n === "number" ? statOrNull(unit.path) : null;
    if (
      fresh !== null &&
      typeof recorded?.m === "number" &&
      typeof recorded.s === "number" &&
      typeof recorded.c === "number" &&
      fresh.mtimeMs === recorded.m &&
      fresh.size === recorded.s &&
      fresh.ctimeMs === recorded.c
    ) {
      const n = unit.n;
      units.push({ path: unit.path, read: fileTextReader(unit.path), ...(typeof n === "number" ? { n } : {}) });
      continue;
    }
    const bytes = readOrNull(unit.path);
    if (bytes === null || sha256(bytes.toString("utf8")) !== unit.sha) return null;
    units.push({ path: unit.path, text: bytes.toString("utf8") });
  }
  const wasmFile = path.join(dir, `${key}.wasm`);
  const wasmBytes = readOrNull(wasmFile);
  if (wasmBytes === null || wasmBytes.length === 0) return null;
  // The bytes' own integrity: the record names what the write hashed, and a
  // hit serves only the same bytes. A truncated or edited module misses —
  // the entry is a miss, never a failed instantiation downstream.
  if (typeof entry.wasmSha !== "string" || sha256Bytes(wasmBytes) !== entry.wasmSha) return null;
  let sourceMap: string | undefined;
  if (entry.map === true) {
    const mapBytes = readOrNull(path.join(dir, `${key}.map`));
    if (mapBytes === null || mapBytes.length === 0) return null;
    sourceMap = mapBytes.toString("utf8");
  }
  return {
    ok: true,
    wasm: new Uint8Array(wasmBytes),
    units: servedUnits(units),
    hit: true,
    wasmPath: wasmFile,
    ...(sourceMap !== undefined ? { sourceMap } : {}),
    ...(entry.tags !== undefined ? { typeTags: entry.tags } : {}),
  };
}

/**
 * The stat side-record for one file unit, taken at entry-write time: stat
 * FIRST, then re-read the bytes and hash them, and name the stat only when
 * the hash equals the compile's own — so a recorded stat attests "the
 * hashed content was on disk under this stat at write time". The order is
 * the law: an edit landing between the stat and the read moves the content
 * (hash mismatch — no stat recorded, the content law governs the unit), and
 * an edit landing after the read moves mtime and ctime past the recorded
 * ones (the lookup's fast path refuses, the content hash answers). A unit
 * whose file is unreadable at write time records no stat.
 */
function verifiedStatRecord(unitPath: string, sha: string): { m: number; s: number; c: number } | undefined {
  const st = statOrNull(unitPath);
  if (st === null) return undefined;
  const bytes = readOrNull(unitPath);
  if (bytes === null || sha256(bytes.toString("utf8")) !== sha) return undefined;
  return { m: st.mtimeMs, s: st.size, c: st.ctimeMs };
}

/**
 * The prune's budget law: the directory holds the newest 128 entries — one
 * entry is one key's file group, the `.json` record plus its `.wasm` and
 * the optional `.map` — whose combined bytes stay within 256 MiB. The keep
 * set is a prefix of the entries' newest-mtime order: the walk starts at
 * the newest entry and stops at the first entry that would cross either
 * budget, and that entry and every older one is unlinked. The entry a
 * write just recorded is exempt (it is the very key the next lookup
 * reads), whatever it does to the budgets. The prune rides the entry
 * write and runs at most once per process per directory — the in-process
 * marker below keeps a host that compiles many units under one manifest
 * (the declaration pass) and a fleet of concurrent builds from thrashing
 * the same files; each process prunes once, the mtimes agree on which
 * entries are the old ones, and the failures are the safe kind. A prune
 * that races another process's write can unlink an entry that process is
 * about to read — the read misses, the compile reruns, no wrong answer is
 * reachable (nothing prunes the key this process is writing, and every
 * unlink error — ENOENT from a racing prune, EACCES from a read-only
 * directory, a directory standing where a file should be — is swallowed
 * per file). Version bumps and watch-session edit churn mint their
 * orphans exactly here: a toolchain change invalidates the whole
 * directory at once, and the writes of the new generation push the dead
 * one off the prefix end.
 */
const PRUNE_MAX_ENTRIES = 128;
const PRUNE_MAX_BYTES = 256 * 1024 * 1024;

/** The directories this process has pruned: at most one pass per directory. */
const prunedDirs = new Set<string>();

/** One key's file group: every `<key>.{json,wasm,map}` spelling on disk. */
interface PruneGroup {
  newest: number;
  bytes: number;
  files: string[];
}

/**
 * Prune `dir` back under the budgets, newest-first, exempting `liveKey`.
 * Best effort throughout: a vanished or unreadable directory, a file
 * unstatable or unlinkable — each is skipped or swallowed, and the loss
 * is at worst a later miss. The `<key>.<pid>.*.tmp` files a crashed
 * writer may leave do not match an entry spelling and are not the prune's
 * subject.
 */
function pruneCacheDir(dir: string, liveKey: string): void {
  if (prunedDirs.has(dir)) return;
  prunedDirs.add(dir);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  const groups = new Map<string, PruneGroup>();
  for (const name of names) {
    const dot = name.lastIndexOf(".");
    if (dot <= 0) continue;
    const suffix = name.slice(dot + 1);
    if (suffix !== "json" && suffix !== "wasm" && suffix !== "map") continue;
    const st = statOrNull(path.join(dir, name));
    if (st === null) continue;
    const key = name.slice(0, dot);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { newest: st.mtimeMs, bytes: st.size, files: [name] });
    } else {
      if (st.mtimeMs > group.newest) group.newest = st.mtimeMs;
      group.bytes += st.size;
      group.files.push(name);
    }
  }
  // Newest first; equal mtimes order by key, so the pass is deterministic.
  const ordered = [...groups.entries()].sort((a, b) =>
    b[1].newest !== a[1].newest ? b[1].newest - a[1].newest : a[0] < b[0] ? -1 : 1,
  );
  let keptEntries = 0;
  let keptBytes = 0;
  for (const [key, group] of ordered) {
    if (key === liveKey) {
      // The write's own entry is kept whatever the budgets read: it is
      // the key this very lookup reads back, and its bytes count against
      // the budget the older entries must fit.
      keptEntries++;
      keptBytes += group.bytes;
      continue;
    }
    if (keptEntries < PRUNE_MAX_ENTRIES && keptBytes + group.bytes <= PRUNE_MAX_BYTES) {
      keptEntries++;
      keptBytes += group.bytes;
      continue;
    }
    for (const file of group.files) {
      try {
        rmSync(path.join(dir, file));
      } catch {
        // A racing prune unlinked it first, or the file refuses to move;
        // either way the next lookup for it is a miss, never a lie.
      }
    }
  }
}

/** Write one entry (record + bytes + the build's map, when it asked for one). */
function writeEntry(dir: string, key: string, entry: CacheEntry, wasm: Uint8Array, sourceMap?: string): void {
  try {
    // The stat side-records ride the same swallow-everything window as the
    // write itself: a stat or read failure costs the unit its fast path,
    // never the entry.
    for (const unit of entry.units) {
      if (typeof unit.source !== "string") {
        const stat = verifiedStatRecord(unit.path, unit.sha);
        if (stat !== undefined) unit.stat = stat;
      }
    }
    mkdirSync(dir, { recursive: true });
    const jsonTmp = path.join(dir, `${key}.${process.pid}.json.tmp`);
    writeFileSync(jsonTmp, JSON.stringify(entry));
    renameSync(jsonTmp, path.join(dir, `${key}.json`));
    const wasmTmp = path.join(dir, `${key}.${process.pid}.wasm.tmp`);
    writeFileSync(wasmTmp, wasm);
    renameSync(wasmTmp, path.join(dir, `${key}.wasm`));
    if (sourceMap !== undefined) {
      const mapTmp = path.join(dir, `${key}.${process.pid}.map.tmp`);
      writeFileSync(mapTmp, sourceMap);
      renameSync(mapTmp, path.join(dir, `${key}.map`));
    }
    // The prune rides the successful write: the just-recorded entry is on
    // disk and exempt, and the directory is bounded before the caller
    // moves on. A failed write skips it — a read-only directory has no
    // prune to answer for.
    pruneCacheDir(dir, key);
  } catch {
    // A read-only or vanished cache directory is not a build failure:
    // the compile already answered, only the memoization is lost.
  }
}

/**
 * Walk a root for every `.rho` file the declaration pass compiles: the
 * whole tree under `root`, skipping the directories that hold no project
 * sources (`node_modules`, the cache itself, the common build output
 * names, dot directories). Sorted, so a pass walks a project the same way
 * twice.
 */
export function rhoSourcesUnderRoot(root: string): string[] {
  const SKIP_DIRS = new Set([RHO_CACHE_DIRNAME, "node_modules", "dist", "build", "target", "out", "coverage"]);
  const found: string[] = [];
  const walk = (dir: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const item of entries) {
      const child = path.join(dir, item.name);
      if (item.isDirectory()) {
        if (!SKIP_DIRS.has(item.name) && !item.name.startsWith(".")) walk(child);
      } else if (item.isFile() && item.name.endsWith(".rho")) {
        found.push(child);
      }
    }
  };
  walk(root);
  return found;
}
