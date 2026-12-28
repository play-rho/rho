/**
 * The std-unit mapping, shared by the docs pages' cards (docs-cards.ts) and
 * the playground (playground.ts). The cards fetch a unit's source over HTTP
 * (fetchStdUnit, ensureStdImports); the playground resolves its std imports
 * against the site's embedded std sources through planStdImports — no
 * fetch, and no unit ever becomes a project tab. The set is @play-rho/std's
 * own — the declared std dependency's units, the site's catalog preloading
 * the one official package: the @rho-libs units live
 * in their own packages and the playground serves none of them, so an
 * import spelling `<package>/<module>` reaches the compiler unresolved and
 * the cannot-resolve diagnostic names the manifest law it needs.
 *
 * The MODULES convention: a program's std imports are first-class
 * `import "std/<name>";` — the pages' `data-needs` are authored in that
 * spelling — while the std units' own sibling imports are the bare
 * extension-less form (`import "text";`). The mapping
 * is one law on both sides: `std/<name>` names the repo's `std/<name>.rho`
 * and ships as `assets/std/<name>.rho` (the build copies every unit, so a
 * visitor's own typed import can name any of them), and every fetched unit
 * registers once under the `.rho`-formed keys — the spellings that answer
 * exactly one candidate of whatever the shown source writes (see
 * registerUnit), so an import the candidate law probes twice never finds
 * the module under both spellings.
 */

/** Where the build copies the library sources beside the page assets. */
const STD_BASE = new URL("./std/", import.meta.url);

// The @rho-libs packages, as the generated table prepare.mjs writes from the
// catalog — the same package→modules shape the build-side card check
// resolves, so the fetch law and the check cannot drift.
import { LIB_MODULES } from "../../app/data/generated/std-lib-modules.ts";

/** The package an import's `<pkg>/<module>` spelling names, or undefined. */
function libPackageOf(unit: string): string | undefined {
  const pair = /^([\w-]+)\/([\w-]+?)(?:\.rho)?$/.exec(unit);
  if (pair === null) return undefined;
  const [pkg, mod] = [pair[1]!, pair[2]!];
  return LIB_MODULES.find(([name, mods]) => name === pkg && mods.includes(mod)) !== undefined
    ? pkg
    : undefined;
}

/**
 * The std units, by stem. This is the runtime's own copy of the build's
 * manifest (prepare.mjs writes app/data/generated/std-units.json from the
 * same list): the close-match suggestions below read it, the quick fixes'
 * std tier takes it, and the site tests pin it against both the generated
 * manifest and the units shipped under `assets/std/`.
 */
export const STD_UNITS: ReadonlyArray<string> = [
  "arrays", "atomic", "base64", "bench", "bigint", "bits", "bytesio", "case", "checked", "complex", "clock", "env", "error", "fmt", "fs", "hash",
  "future", "hex", "io", "iter", "json", "log", "math", "mathsimd", "memory", "net", "omap", "parallel", "parse", "process", "props", "random", "regex", "securerandom", "simd",
  "sort", "stream", "test", "text", "time", "trap", "toml", "unicode", "wasm",
];

/** Levenshtein distance, small strings only: the suggestion search's metric. */
function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, at) => at);
  for (let at = 1; at <= a.length; at += 1) {
    let diagonal = row[0]!;
    row[0] = at;
    for (let inner = 1; inner <= b.length; inner += 1) {
      const above = row[inner]!;
      row[inner] = Math.min(
        row[inner]! + 1,
        row[inner - 1]! + 1,
        diagonal + (a[at - 1] === b[inner - 1] ? 0 : 1),
      );
      diagonal = above;
    }
  }
  return row[b.length]!;
}

/**
 * The std units closest to a (possibly misspelled) name: either name
 * starting the other (so `js` still finds `json` and `jsonn` finds `json`
 * too), or an edit distance that is small in absolute terms (two or less)
 * *and* relative ones (at most half the longer name — `jsn` finds `json`
 * but not `csv`, where two of three letters differ). Best first, at most
 * three, each spelled the way an import writes it (`std/<name>`).
 */
export function closeStdUnits(name: string): string[] {
  const stem = /^std\/([\w-]+?)(?:\.rho)?$/.exec(name)?.[1] ?? name.toLowerCase();
  return STD_UNITS.map((unit) => ({ unit, distance: editDistance(stem, unit) }))
    .filter(
      ({ unit, distance }) =>
        unit.startsWith(stem) ||
        stem.startsWith(unit) ||
        (distance <= 2 && distance * 2 <= Math.max(stem.length, unit.length)),
    )
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 3)
    .map(({ unit }) => `std/${unit}`);
}

/**
 * The file name under `assets/std/` that carries the unit `unit` names, or
 * undefined when the path is a project file rather than a std unit: the
 * first-class `std/<name>` and `std/<name>.rho`, and a bare sibling
 * `<name>.rho` (a fetched unit's own display form) all resolve; a bare
 * name without an extension is ambiguous (a project may import its own
 * sibling that way) and answers undefined here.
 */
export function stdUnitFileName(unit: string): string | undefined {
  const std = /^std\/([\w-]+?)(?:\.rho)?$/.exec(unit);
  if (std !== null) return `${std[1]}.rho`;
  // A @rho-libs module: the file under its package's directory of the
  // assets root (`graphics/image` -> `graphics/image.rho`). The package's
  // known name decides — an unknown module under a known package maps and
  // fetches, so the misspelling answers the fetcher's 404 (no std
  // suggestions), not the notStd refusal.
  const pair = /^([\w-]+)\/([\w-]+?)(?:\.rho)?$/.exec(unit);
  if (pair !== null && LIB_MODULES.some(([name]) => name === pair[1])) return `${unit}.rho`;
  if (/^[\w-]+\.rho$/.test(unit)) return unit;
  return undefined;
}

/**
 * The sibling spelling, used only while walking a fetched unit's OWN
 * imports: a bare extension-less name is a sibling unit — the one spelling
 * the std units' sources write (`import "text";` names std/text.rho).
 */
function stdSiblingFileName(unit: string): string | undefined {
  const bare = /^([\w-]+)$/.exec(unit);
  return bare === null ? undefined : `${bare[1]}.rho`;
}

/** The import paths a rho source declares, in order — aliased spellings
 * (`import "std/io" as traits;`) carry the same path. */
function importsOf(source: string): string[] {
  return [...source.matchAll(/^\s*import\s+"([^"]+)"(?:\s+as\s+[\w.]+)?;\s*$/gm)].map((match) => match[1] ?? "");
}

/**
 * The import paths a rho source declares, as written — the std-spelled and
 * project-relative sibling forms alike. The embedded-sources planner
 * (planStdImports) walks a unit's own imports through this to close over the
 * units a program reaches; the card pages keep the std-spelled filter
 * (stdImportsOf) for their fetch step.
 */
export function declaredImports(source: string): string[] {
  return importsOf(source);
}

/**
 * Register one fetched unit's source under its one canonical key. The
 * compiler's candidate law probes, at one location, the file module `x.rho`
 * and then the directory module `x/mod.rho`, and the `.rho` spelling in an
 * import is refused outright — so the map holds the key in the `.rho` form
 * and never an extension-less spelling: `import "std/json";` probes
 * `std/json.rho` (the hit) and then `std/json/mod.rho` (a miss; no unit is
 * a directory). A unit's own sibling import (`import "text";` from
 * `std/json.rho`) probes `text.rho` as written, and the resolver joins
 * that against the importing file's directory — the same canonical key
 * answers. One candidate per import answers.
 */
function registerUnit(files: Map<string, string>, fileName: string, source: string): void {
  // A library module registers under its package path as written — the
  // compiler's `<pkg>/<module>` candidate probes `<pkg>/<module>.rho` at
  // the project root, and the module's own bare siblings join its package
  // directory onto the same key. A std unit keeps the `std/` prefix (the
  // declared dependency's candidate spells it).
  const canonical = fileName.includes("/") ? fileName : `std/${fileName}`;
  if (!files.has(canonical)) files.set(canonical, source);
}

/**
 * A std-fetch refusal the prepare step can show: the kind carries the
 * structure (so the UI can phrase it in the page's language), the message
 * stays the plain-English sentence (log lines, Node-side tests).
 */
class StdFetchError extends Error {
  readonly kind: "notStd" | "loadFailed";
  readonly status?: number;
  readonly close: string[];

  constructor(
    kind: "notStd" | "loadFailed",
    message: string,
    options: { status?: number; close?: string[] } = {},
  ) {
    super(message);
    this.kind = kind;
    this.close = options.close ?? [];
    if (options.status !== undefined) this.status = options.status;
  }
}

/**
 * Fetch one std unit — and, recursively, the siblings its own imports
 * name — into the project's file map. Each module registers once, under
 * the `.rho`-formed spellings above; a module already present under any of
 * its spellings (including a project tab of the same name, which keeps
 * precedence) is not fetched again.
 */
export async function fetchStdUnit(
  unit: string,
  into: Map<string, string>,
  fromPkg?: string,
): Promise<void> {
  // The compiler's reserved `core/raw` spelling needs no fetch (the
  // compiler's project build carries it; see planStdImports's exemption).
  // The check precedes the tier walk: a bare `import "core/raw"` reached
  // through a package tier (kernels/shared's) would otherwise compute
  // `<pkg>/core/raw.rho` as its file name — a file no package ships —
  // and 404 the page's selftest.
  if (unit === "core/raw") return;
  // The package tier the fetch walks under: a @rho-libs module's own bare
  // siblings join its package's directory, a std unit's join the std root
  // (a std unit reached THROUGH a library module resets the tier), a bare
  // sibling inherits the importing module's tier.
  const ownPkg = /^std\//.test(unit) ? undefined : (libPackageOf(unit) ?? fromPkg);
  const fileName =
    stdUnitFileName(unit) ?? (ownPkg !== undefined ? `${ownPkg}/${unit}.rho` : stdSiblingFileName(unit));
  if (fileName === undefined) {
    throw new StdFetchError(
      "notStd",
      `the project imports '${unit}', which is neither a std unit nor a project file`,
    );
  }
  if (into.has(`std/${fileName}`) || into.has(fileName)) return;
  const response = await fetch(new URL(fileName, STD_BASE));
  if (!response.ok) {
    // A misspelled unit names the close spellings a visitor probably meant,
    // so the error line reads as a hint rather than a dead end. A library
    // spelling carries no suggestion table — the package's manifest names
    // its modules.
    const close = libPackageOf(unit) !== undefined || ownPkg !== undefined ? [] : closeStdUnits(unit);
    const message = `the std unit '${unit}' did not load (${response.status})`;
    throw new StdFetchError("loadFailed", close.length > 0 ? message + suggestionsSuffix(close) : message, {
      status: response.status,
      close,
    });
  }
  const source = await response.text();
  registerUnit(into, fileName, source);
  for (const imported of importsOf(source)) {
    await fetchStdUnit(imported, into, ownPkg);
  }
}

/** The plain-text suggestion tail: ` — close std units: std/json, std/text`. */
function suggestionsSuffix(close: string[]): string {
  return ` — close std units: ${close.join(", ")}`;
}

/**
 * The std-spelled imports (`std/<name>`) a rho source declares, in order. A
 * bare sibling (`import "text";`) is a project file, not a fetch: it never
 * appears here — inside std/ the units' own siblings join through
 * fetchStdUnit's recursive walk instead.
 */
export function stdImportsOf(source: string): string[] {
  // The playground's embedded surface: std's own units under `std/<name>`
  // and every @rho-libs module under the dependency route its imports
  // spell (`audio/wav`) — the sources record keys both, so the planner
  // loads the layer for either spelling and the compile registers the
  // route's dependency.
  return importsOf(source).filter(
    (unit) => /^std\//.test(unit) || LIB_MODULES.some(([name]) => unit.startsWith(`${name}/`)),
  );
}

/** One std import a prepare step could not fetch, with the reason to show. */
export interface StdFetchFailure {
  /** The import path as the source wrote it (`std/no-such-unit`). */
  unit: string;
  /** The readable reason the unit did not load (English; the UI re-phrases). */
  message: string;
  /** The failure's structure, when the fetcher classified it. */
  kind?: "notStd" | "loadFailed";
  /** The fetch's HTTP status, for a `loadFailed`. */
  status?: number;
  /** The close std spellings to suggest instead, best first. */
  close?: string[];
}

/**
 * The prepare step for imports a visitor typed themselves: fetch every std
 * unit `source` imports — and, through fetchStdUnit, every unit those units
 * import — into the project's file map, so the compile that follows
 * resolves them (an example open goes through the same call via the
 * project's scan). Idempotent and cached: a unit already in the map costs
 * nothing, so the debounced keystroke check repeats this for free.
 * Non-fatal: a unit that fails to load is reported as a failure entry and
 * the source's other units still fetch; nothing throws, and the compile
 * runs anyway, so the import line carries the compiler's own diagnostic
 * beside the failure the caller places.
 */
export async function ensureStdImports(
  source: string,
  into: Map<string, string>,
): Promise<StdFetchFailure[]> {
  const failures: StdFetchFailure[] = [];
  for (const unit of stdImportsOf(source)) {
    try {
      await fetchStdUnit(unit, into);
    } catch (error) {
      failures.push({
        unit,
        message: error instanceof Error ? error.message : String(error),
        ...(error instanceof StdFetchError
          ? {
              kind: error.kind,
              ...(error.status !== undefined ? { status: error.status } : {}),
              close: error.close,
            }
          : {}),
      });
    }
  }
  return failures;
}

/** One std-spelled import a page's prepare step found, with its tab. */
export interface StdPlanRequest {
  /** The tab whose source declares the import. */
  file: string;
  /** The import path as written (`std/json`). */
  unit: string;
}

/**
 * What planning the std imports against the embedded sources produced: the
 * readable failures (a misspelled unit, a hostile path) and the units the
 * requests reach — each request's unit plus, transitively, the siblings the
 * units' own imports name. The playground uses this to keep the project's
 * std surface (completions after `json.`, the import fixes) exactly as
 * broad as the program makes it, without any unit becoming a tab.
 */
export interface StdPlan {
  failures: Array<{ file: string; failure: StdFetchFailure }>;
  /** The reached units' stems (`json`, `hex`), in first-reach order. */
  units: string[];
}

/**
 * Plan the std imports against the toolchain's embedded sources — the
 * offline sibling of ensureStdImports: no fetch, no file-map mutation, the
 * project's own tabs never consulted (a project file keeps precedence in
 * the resolver that sits under this planner). A request whose stem is not
 * a unit — or a path that is neither std-spelled nor a `.rho` sibling —
 * comes back as a failure entry with the same structure a fetch refusal
 * carries, so the page's error rendering and its copy layer stay one law.
 */
export function planStdImports(
  requests: readonly StdPlanRequest[],
  sources: Record<string, string>,
): StdPlan {
  const failures: Array<{ file: string; failure: StdFetchFailure }> = [];
  const reached = new Set<string>();
  const walk = (unit: string): void => {
    const fileName = stdUnitFileName(unit) ?? stdSiblingFileName(unit);
    if (fileName === undefined) return;
    const stem = fileName.slice(0, -".rho".length);
    const source = sources[stem];
    if (source === undefined || reached.has(stem)) return;
    reached.add(stem);
    for (const imported of declaredImports(source)) walk(imported);
  };
  for (const request of requests) {
    // The compiler's reserved `core/raw` spelling is answered inside the
    // compiler itself (the project build's own CORE_RAW_FILES) — no unit
    // ships it, and a program whose std units reach it (std/clock's raw
    // vocabulary) needs nothing the page must carry. The same exemption
    // the build-time needs-walk keeps.
    if (request.unit === "core/raw") continue;
    const fileName = stdUnitFileName(request.unit);
    if (fileName === undefined) {
      failures.push({
        file: request.file,
        failure: {
          unit: request.unit,
          message: `the project imports '${request.unit}', which is neither a std unit nor a project file`,
          kind: "notStd",
        },
      });
      continue;
    }
    const stem = fileName.slice(0, -".rho".length);
    if (sources[stem] === undefined) {
      const close = closeStdUnits(request.unit);
      const message = `the std unit '${request.unit}' does not exist`;
      failures.push({
        file: request.file,
        failure: {
          unit: request.unit,
          message: close.length > 0 ? `${message}${suggestionsSuffix(close)}` : message,
          kind: "loadFailed",
          close,
        },
      });
      continue;
    }
    walk(request.unit);
  }
  return { failures, units: [...reached] };
}
