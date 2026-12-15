/**
 * The std-unit fetch mapping, shared by the docs pages' cards (docs-cards.ts)
 * and the playground (playground.ts).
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
 * The std unit stems this build ships under `assets/std/`, in the std page's
 * section order — the same list the build's prepare step walks (see
 * `prepare.mjs`). The editor uses it for the module-shaped quick fixes (an
 * unknown `json::` qualifier or an unresolved `import "json";` path gets the
 * `import "std/json";` fix); `std-units.test.mjs` pins the list against the
 * files actually shipped, so a unit added without this table (or the other
 * way) turns the site tests red.
 */
export const STD_UNITS: readonly string[] = [
  "audio", "base64", "bigint", "bits", "bitset", "bytesio", "checked", "csv", "deque",
  "dsp", "fmt", "hash", "hex", "image", "inflate", "ini", "json", "math", "nn", "omap",
  "parse", "pqueue", "props", "random", "sort", "test", "text", "time", "video", "wav",
];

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
 * Fetch one std unit — and, recursively, the siblings its own imports
 * name — into the project's file map. Each module registers once, under
 * the `.rho`-formed spellings above; a module already present under any of
 * its spellings (including a project tab of the same name, which keeps
 * precedence) is not fetched again.
 */
export async function fetchStdUnit(unit: string, into: Map<string, string>): Promise<void> {
  const fileName = stdUnitFileName(unit) ?? stdSiblingFileName(unit);
  if (fileName === undefined) {
    throw new Error(`the project imports '${unit}', which is neither a std unit nor a project file`);
  }
  if (into.has(`std/${fileName}`) || into.has(`../std/${fileName}`) || into.has(fileName)) return;
  const response = await fetch(new URL(fileName, STD_BASE));
  if (!response.ok) throw new Error(`the std unit '${unit}' did not load (${response.status})`);
  const source = await response.text();
  registerUnit(into, fileName, source);
  for (const imported of importsOf(source)) {
    await fetchStdUnit(imported, into);
  }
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
  /** The readable reason the unit did not load. */
  message: string;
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
      });
    }
  }
  return failures;
}
