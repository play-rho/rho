/**
 * The playground's embedded std sources: the toolchain's own units, as the
 * generated module prepare.mjs writes (app/data/generated/std-sources.ts).
 * The import here is dynamic, so the sources ride their own route chunk —
 * fetched once, on the first std import a program declares, never bundled
 * into the page's engine chunk or the compiler bundle. A std import then
 * resolves in the browser against this data (the project's std layer,
 * `PlaygroundProject.declaredPackages`), with no file list, no picker and no network
 * fetch per unit: the chunk carries every unit, and the compiler loads
 * only the modules the program actually imports.
 */

let loading: Promise<Record<string, string>> | undefined;

/** The embedded sources, keyed by unit stem (`json` → the source). Cached. */
export function loadStdSources(): Promise<Record<string, string>> {
  loading ??= import("../../app/data/generated/std-sources").then(
    (module) => module.STD_SOURCES,
  );
  return loading;
}
