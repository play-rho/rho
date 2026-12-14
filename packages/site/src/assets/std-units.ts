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
 * and ships as `assets/std/<name>.rho` (the build copies exactly the units
 * the pages' cards need), and the in-memory key stays the path as written.
 * Every fetched unit is registered under all the spellings a resolver may
 * ask for, so a card compiles whatever spelling its shown source carries.
 */

/** Where the build copies the std units the pages' cards import. */
const STD_BASE = new URL("./std/", import.meta.url);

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
 * Register one fetched unit's source under the import path as written AND
 * every other spelling the shown sources may carry — the resolver asks for
 * the path exactly as written, and the same unit may be named `std/json`,
 * `std/json.rho`, `../std/json.rho` or `json.rho` depending on which
 * source names it.
 */
function registerUnit(files: Map<string, string>, asWritten: string, unitName: string, source: string): void {
  for (const key of [asWritten, `${unitName}.rho`, unitName, `std/${unitName}`, `std/${unitName}.rho`, `../std/${unitName}.rho`]) {
    if (!files.has(key)) files.set(key, source);
  }
}

/**
 * Fetch one std unit — and, recursively, the siblings its own imports
 * name — into the project's file map. The keys stay the import paths as
 * written; the URLs resolve through the mapping above.
 */
export async function fetchStdUnit(unit: string, into: Map<string, string>): Promise<void> {
  if (into.has(unit)) return;
  const fileName = stdUnitFileName(unit) ?? stdSiblingFileName(unit);
  if (fileName === undefined) {
    throw new Error(`the project imports '${unit}', which is neither a std unit nor a project file`);
  }
  const response = await fetch(new URL(fileName, STD_BASE));
  if (!response.ok) throw new Error(`the std unit '${unit}' did not load (${response.status})`);
  const source = await response.text();
  const unitName = fileName.slice(0, -".rho".length);
  registerUnit(into, unit, unitName, source);
  for (const imported of importsOf(source)) {
    if (!into.has(imported)) await fetchStdUnit(imported, into);
  }
}
