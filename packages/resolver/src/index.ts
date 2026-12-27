/**
 * The shared Node-side resolver for rho projects: the authoring manifest's
 * grammar, the route resolution and the npm publication projection, as one
 * import for every host that resolves packages (the CLI, the language
 * server, the bundler plugins, the register hooks).
 *
 * This package reads the filesystem (the installed node_modules tree, the
 * resolved packages) and is Node-only by design; the compiler stays free of
 * Node APIs and receives the resolution as data.
 */

export {
  ManifestError,
  defaultEntry,
  isValidNpmPackageName,
  loadAuthoringManifest,
  normalizePackageSource,
  parseDependenciesGrammar,
  projectSourceRoot,
  routeName,
  typeName,
  validateEntryPath,
  validatePackageSourceRoot,
} from "./manifest.js";
export type { AuthoringManifest, AuthoringPackage, ParsedDependency } from "./manifest.js";
export { nodeModulesPackageRoot, resolveDependency } from "./resolve.js";
export type { DependencyOrigin, ResolvedDependency } from "./resolve.js";
export {
  defaultRouteForPackage,
  insertDependencyEntry,
  parseAddSpec,
  removeDependencyEntry,
  renderDependencyEntry,
} from "./addremove.js";
export type { AddSpec, ManifestEdit } from "./addremove.js";
export { dependencyDrift, lockfileStateOf } from "./drift.js";
export type { DependencyDrift, LockfileState } from "./drift.js";
export { packageTableField, scanBasicString } from "./pkgtable.js";
export { mergeAuthoredSurface, publicationProjection, syncState } from "./projection.js";
export type { MergedPublication, ProjectedDependencies, PublicationProjection, SyncState } from "./projection.js";
export { parseToml } from "./toml.js";
export type { TomlError, TomlResult, TomlTable, TomlValue } from "./toml.js";
