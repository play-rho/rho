/**
 * The std-unit mapping, shared by the docs pages' cards (docs-cards.ts) and
 * the playground (playground.ts). The cards fetch a unit's source over HTTP
 * (fetchStdUnit, ensureStdImports); the playground resolves its std imports
 * against the toolchain's embedded sources through planStdImports — no
 * fetch, and no unit ever becomes a project tab.
 *
 * The MODULES convention: a program's std imports are first-class
 * `import "std/<name>";` — the pages' `data-needs` are authored in that
 * spelling — while the repo's example sources may still carry the
 * historical `import "../std/<name>.rho";` and the std units' own sibling
 * imports (`import "text.rho";`, extension-less at the merge). The mapping
 * is one law on both sides: `std/<name>` names the repo's `std/<name>.rho`
 * and ships as `assets/std/<name>.rho` (the build copies every unit, so a
 * visitor's own typed import can name any of them), and every fetched unit
 * registers once under the `.rho`-formed keys — the spellings that answer
 * exactly one candidate of whatever the shown source writes (see
 * registerUnit), so an import the candidate law probes twice never finds
 * the module under both spellings.
 */

/** Where the build copies the std units beside the page assets. */
const STD_BASE = new URL("./std/", import.meta.url);

/**
 * The std units, by stem. This is the runtime's own copy of the build's
 * manifest (prepare.mjs writes app/data/generated/std-units.json from the
 * same list): the close-match suggestions below read it, the quick fixes'
 * std tier takes it, and the site tests pin it against both the generated
 * manifest and the units shipped under `assets/std/`.
 */
export const STD_UNITS: ReadonlyArray<string> = [
<<<<<<< HEAD
  "audio", "base64", "bigint", "bench", "bits", "bitset", "bytesio", "checked", "clock", "case", "csv",
  "deque", "dsp", "fmt", "font", "geom", "hash", "hex", "image", "inflate", "ini", "json", "math", "nn", "omap",
=======
  "arrays", "audio", "base64", "bigint", "bench", "bits", "bitset", "bytesio", "checked", "clock", "case", "csv",
  "deque", "dsp", "fmt", "geom", "hash", "hex", "image", "inflate", "ini", "iter", "json", "math", "nn", "omap",
>>>>>>> lane-stditer
  "parse", "pqueue", "props", "random", "regex", "simd", "sort", "svg", "test", "text", "time", "video", "wav",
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
  const stem = /^(?:\.\.\/)?std\/([\w-]+?)(?:\.rho)?$/.exec(name)?.[1] ?? name.toLowerCase();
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
 * first-class `std/<name>` and `std/<name>.rho`, the repo's historical
 * `../std/<name>.rho`, and a bare sibling `<name>.rho` all resolve; a bare
 * name without an extension is ambiguous (a project may import its own
 * sibling that way) and answers undefined here.
 */
export function stdUnitFileName(unit: string): string | undefined {
  const std = /^(?:\.\.\/)?std\/([\w-]+?)(?:\.rho)?$/.exec(unit);
  if (std !== null) return `${std[1]}.rho`;
  if (/^[\w-]+\.rho$/.test(unit)) return unit;
  return undefined;
}

/**
 * The lenient sibling spelling, used only while walking a fetched unit's
 * OWN imports: inside std/, a bare extension-less name is a sibling unit
 * (`import "text";` at the merge, `import "text.rho";` today).
 */
function stdSiblingFileName(unit: string): string | undefined {
  const bare = /^([\w-]+)$/.exec(unit);
  return bare === null ? undefined : `${bare[1]}.rho`;
}

/** The import paths a rho source declares, in order. */
function importsOf(source: string): string[] {
  return [...source.matchAll(/^\s*import\s+"([^"]+)";\s*$/gm)].map((match) => match[1] ?? "");
}

/**
 * The import paths a rho source declares, as written — std-spelled, legacy,
 * and the project-relative sibling forms alike. The embedded-sources planner
 * (planStdImports) walks a unit's own imports through this to close over the
 * units a program reaches; the card pages keep the std-spelled filter
 * (stdImportsOf) for their fetch step.
 */
export function declaredImports(source: string): string[] {
  return importsOf(source);
}

/**
 * Register one fetched unit's source under the spellings that resolve
 * without ambiguity. The compiler's candidate law probes an import's exact
 * path and then the path with `.rho` appended, and an import two candidates
 * answer is a compile error — so the map holds every key in the `.rho`
 * form and NEVER an extension-less spelling: `import "std/json";` probes
 * `std/json` (a miss) and then `std/json.rho` (the hit), `import
 * "std/json.rho";` hits exactly, `import "../std/json.rho";` — the repo's
 * historical spelling — hits the legacy key, and a unit's internal sibling
 * import (`import "text.rho";`) hits the sibling key. One candidate per
 * import answers, whatever spelling the shown source carries.
 */
function registerUnit(files: Map<string, string>, fileName: string, source: string): void {
  const canonical = `std/${fileName}`;
  const legacy = `../std/${fileName}`;
  if (!files.has(canonical)) files.set(canonical, source);
  if (!files.has(legacy)) files.set(legacy, source);
  // A unit fetched through its bare-sibling spelling (a std unit's own
  // `import "text.rho";`) also answers that spelling directly — it ends in
  // `.rho`, so it cannot collide with a candidate pair either.
  if (!/^(?:\.\.\/)?std\//.test(fileName) && !files.has(fileName)) files.set(fileName, source);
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
export async function fetchStdUnit(unit: string, into: Map<string, string>): Promise<void> {
  const fileName = stdUnitFileName(unit) ?? stdSiblingFileName(unit);
  if (fileName === undefined) {
    throw new StdFetchError(
      "notStd",
      `the project imports '${unit}', which is neither a std unit nor a project file`,
    );
  }
  if (into.has(`std/${fileName}`) || into.has(`../std/${fileName}`) || into.has(fileName)) return;
  const response = await fetch(new URL(fileName, STD_BASE));
  if (!response.ok) {
    // A misspelled unit names the close spellings a visitor probably meant,
    // so the error line reads as a hint rather than a dead end.
    const close = closeStdUnits(unit);
    const message = `the std unit '${unit}' did not load (${response.status})`;
    throw new StdFetchError("loadFailed", close.length > 0 ? message + suggestionsSuffix(close) : message, {
      status: response.status,
      close,
    });
  }
  const source = await response.text();
  registerUnit(into, fileName, source);
  for (const imported of importsOf(source)) {
    await fetchStdUnit(imported, into);
  }
}

/** The plain-text suggestion tail: ` — close std units: std/json, std/text`. */
function suggestionsSuffix(close: string[]): string {
  return ` — close std units: ${close.join(", ")}`;
}

/**
 * The std-spelled imports (`std/<name>`, the legacy `../std/<name>...`) a
 * rho source declares, in order. A bare sibling (`import "text.rho";`) is a
 * project file, not a fetch: it never appears here — inside std/ the units'
 * own siblings join through fetchStdUnit's recursive walk instead.
 */
export function stdImportsOf(source: string): string[] {
  return importsOf(source).filter((unit) => /^(?:\.\.\/)?std\//.test(unit));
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
  /** The import path as written (`std/json`, `../std/hex.rho`). */
  unit: string;
}

/**
 * What planning the std imports against the embedded sources produced: the
 * readable failures (a misspelled unit, a hostile path) and the units the
 * requests reach — each request's unit plus, transitively, the siblings the
 * units' own imports name. The playground uses this to keep the project's
 * std surface (completions after `json::`, the import fixes) exactly as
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
