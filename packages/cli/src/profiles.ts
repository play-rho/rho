/**
 * Named build profiles and the compatibility matrix that keeps their
 * feature combinations safe.
 *
 * A profile is a named row of rho.toml's `[profiles.<name>]` tables: the
 * same keys the `[build]` section accepts (oom, initial-pages, max-pages,
 * fixed-memory, stack-budget, module-name, dts, features, simd, debug, alloc-log, cycle-collector, heap-reset, static-closures, coverage, wasm-opt),
 * layered over `[build]` when a command selects it with `--profile <name>`. The
 * precedence law is one chain, each layer overriding the previous:
 *
 *   compiler defaults < rho.toml [build] < rho.toml [profiles.<selected>] < CLI flags
 *
 * A profile overrides `[build]` key by key, and only the keys the profile
 * table explicitly spells — a profile that names no `oom` keeps the base's
 * `oom = "hook"`. The default (no `--profile`) is the safe baseline —
 * `[build]` alone, or the compiler defaults — so a manifest without a
 * `[profiles]` table builds exactly as it always did.
 *
 * Because not every feature combination is safe to enable together, the
 * matrix below is the data the CLI consults when a profile goes active.
 * Each row names the feature, what it conflicts with, and where the
 * combination is rejected — at manifest parse time, at profile activation,
 * at compile time (a pointed diagnostic) or at run selection. A new knob
 * adds a row instead of a new special case.
 */

import { BuildConfig, Manifest, ProfileTable } from "./manifest.js";

/**
 * One row of the compatibility matrix, as data. `value` is the setting the
 * row applies to; `conflicts` names the features it must not combine with
 * and why; `checkedAt` says where the combination is actually rejected.
 */
export interface FeatureRow {
  /** The feature key as the manifest spells it, or a pseudo-feature for a host condition. */
  feature: string;
  /** The setting the row applies to (the row is vacuous for other settings). */
  value: string | boolean;
  /** Features this setting must not combine with, with the reason a build rejects it. */
  conflicts: { feature: string; reason: string }[];
  /** Where the conflicting combination is rejected. */
  checkedAt: "manifest" | "profile activation" | "compile" | "run selection" | "host mapping";
}

/**
 * The compatibility matrix, as data. The enforced rows:
 *
 * - `fixed-memory = true` pins the memory maximum at the initial size, so it
 *   conflicts with an explicit `max-pages` — rejected at manifest parse time
 *   when both keys sit in one table, and at profile activation when the
 *   profile and `[build]` disagree across layers. A CLI flag stays an
 *   override: `--fixed-memory` deliberately wins over a spelled maximum,
 *   exactly as it did before profiles existed.
 * - `oom = "hook"` builds a module that imports `rho.oom`, which an external
 *   engine cannot link — rejected at run selection (`rho run`/`rho test
 *   --wasmtime` refuses up front, profile or not).
 * - a `features` list that omits `simd` rejects every SIMD builtin call at
 *   its site with E0213 — rejected at compile time, wherever the call is
 *   written (the program's own files or the std units it imports). The old
 *   bare `simd = false` key is a deprecated alias for that same list.
 *
 * The last row is deployment data for the hosts: a build whose `features`
 * list names `simd` (the default) requires engines that support wasm SIMD.
 * The fixed-width SIMD proposal shipped in Chrome/Edge 91 (May 2021),
 * Opera 77, Firefox 89 (June 2021), Safari and iOS 16.4 (March 2023),
 * Samsung Internet 16, and the V8 9.1 runtimes Node 16.4 and Deno 1.9 — a
 * module carrying v128 instructions does not even compile in an older
 * engine, so code destined there builds with `features = []` and fails
 * early, at its call sites, instead of late, at instantiation.
 * @play-rho/vite-plugin maps the project's browserslist onto this row
 * automatically; the CLI cannot know the run target and leaves the
 * default on.
 */
export const FEATURE_MATRIX: readonly FeatureRow[] = [
  {
    feature: "fixed-memory",
    value: true,
    conflicts: [
      {
        feature: "max-pages",
        reason:
          "fixed-memory pins the memory maximum at initial-pages; an explicit max-pages would never be reached",
      },
    ],
    checkedAt: "manifest",
  },
  {
    feature: "oom",
    value: "hook",
    conflicts: [
      {
        feature: "wasmtime-execution",
        reason: "the rho.oom hook is a host import; wasmtime links no host functions and cannot provide it",
      },
    ],
    checkedAt: "run selection",
  },
  {
    feature: "features",
    value: "without simd",
    conflicts: [
      {
        feature: "simd-builtin-calls",
        reason:
          "the SIMD surface is off; every V128 method, splat and window load/store is rejected at its call site (E0213)",
      },
    ],
    checkedAt: "compile",
  },
  {
    feature: "features",
    value: "with simd",
    conflicts: [
      {
        feature: "wasm-simd-engine",
        reason:
          "the module carries v128 instructions; engines older than Chrome/Edge 91, Opera 77, Firefox 89, Safari/iOS 16.4, Samsung Internet 16, Node 16.4 or Deno 1.9 cannot compile it",
      },
    ],
    // The CLI cannot know the run target: the browser hosts map their own
    // target knowledge (a browserslist) onto this row instead.
    checkedAt: "host mapping",
  },
];

/**
 * A profile the manifest does not define, or `--profile` without a manifest:
 * the message is the full `error: …` line to print.
 */
export class ProfileError extends Error {}

/**
 * The active build configuration, as the layering produces it: the
 * `[build]` section with the selected profile's keys over it. A key the
 * profile table does not spell keeps `[build]`'s value; a key neither
 * spells stays absent and the compiler's own default applies. The CLI's
 * flags still override either layer — `resolveBuildOptions` handles that on
 * top of whatever base this returns.
 */
export function layerProfileOver(base: BuildConfig, profile: ProfileTable): BuildConfig {
  const spelled = new Set(profile.spelled);
  const pick = <T>(key: string, profileValue: T | undefined, baseValue: T | undefined): T | undefined =>
    spelled.has(key) ? profileValue : baseValue;
  // The deprecated `simd` key resolves to the features list at parse time,
  // so a profile that spells the alias layers as one that spelled
  // `features` (the same-table conflict law already refused a table that
  // spelled both).
  const featuresSpelled = spelled.has("features") || spelled.has("simd");
  const config = profile.config;
  return {
    oom: pick("oom", config.oom, base.oom) ?? "trap",
    fixedMemory: pick("fixed-memory", config.fixedMemory, base.fixedMemory) ?? false,
    ...(pick("initial-pages", config.initialPages, base.initialPages) !== undefined
      ? { initialPages: pick("initial-pages", config.initialPages, base.initialPages)! }
      : {}),
    ...(pick("max-pages", config.maxPages, base.maxPages) !== undefined
      ? { maxPages: pick("max-pages", config.maxPages, base.maxPages)! }
      : {}),
    ...(pick("stack-budget", config.stackBudget, base.stackBudget) !== undefined
      ? { stackBudget: pick("stack-budget", config.stackBudget, base.stackBudget)! }
      : {}),
    ...(pick("module-name", config.moduleName, base.moduleName) !== undefined
      ? { moduleName: pick("module-name", config.moduleName, base.moduleName)! }
      : {}),
    ...(pick("dts", config.dts, base.dts) !== undefined
      ? { dts: pick("dts", config.dts, base.dts)! }
      : {}),
    ...(featuresSpelled && config.features !== undefined
      ? { features: config.features }
      : !featuresSpelled && base.features !== undefined
        ? { features: base.features }
        : {}),
    ...(pick("debug", config.debug, base.debug) !== undefined
      ? { debug: pick("debug", config.debug, base.debug)! }
      : {}),
    ...(pick("alloc-log", config.allocLog, base.allocLog) !== undefined
      ? { allocLog: pick("alloc-log", config.allocLog, base.allocLog)! }
      : {}),
    ...(pick("cycle-collector", config.cycleCollector, base.cycleCollector) !== undefined
      ? { cycleCollector: pick("cycle-collector", config.cycleCollector, base.cycleCollector)! }
      : {}),
    ...(pick("heap-reset", config.heapReset, base.heapReset) !== undefined
      ? { heapReset: pick("heap-reset", config.heapReset, base.heapReset)! }
      : {}),
    ...(pick("coverage", config.coverage, base.coverage) !== undefined
      ? { coverage: pick("coverage", config.coverage, base.coverage)! }
      : {}),
    ...(pick("wasm-opt", config.wasmOpt, base.wasmOpt) !== undefined
      ? { wasmOpt: pick("wasm-opt", config.wasmOpt, base.wasmOpt)! }
      : {}),
  };
}

/**
 * The matrix rows profile activation enforces: the fixed-memory × max-pages
 * law where the layers meet. The same law rejects the combination inside
 * one table at manifest parse time; here it fires when the profile and
 * `[build]` disagree across layers, where no single table parse could see
 * it. (A CLI flag stays an override — `--fixed-memory` over a spelled
 * maximum is the documented flag law and does not regress.) Returns the
 * full `error: …` message, or undefined when the combination is clean.
 */
function crossLayerConflict(base: BuildConfig, profile: ProfileTable, profileName: string): string | undefined {
  const spelled = new Set(profile.spelled);
  // Profile turns fixed-memory on over a base maximum: the pin would
  // silently discard the spelled maximum.
  if (spelled.has("fixed-memory") && profile.config.fixedMemory && base.maxPages !== undefined && !base.fixedMemory) {
    return (
      `profile '${profileName}' sets fixed-memory, but [build] sets max-pages = ${base.maxPages} — ` +
      `fixed-memory pins the memory maximum at initial-pages; drop 'max-pages' from [build] or set it to the profile's initial-pages`
    );
  }
  // The mirror: a profile maximum over a fixed base would silently discard it.
  if (spelled.has("max-pages") && base.fixedMemory && !profile.config.fixedMemory) {
    return (
      `profile '${profileName}' sets max-pages = ${profile.config.maxPages}, but [build] sets fixed-memory, ` +
      `which pins the memory maximum at initial-pages — drop 'max-pages' from the profile or move it into [build] with fixed-memory = false`
    );
  }
  return undefined;
}

/**
 * Resolve `--profile <name>` against a loaded manifest: the selected
 * profile layered over `[build]`, or `[build]` alone when `name` is absent.
 * Unknown names and layer conflicts are `ProfileError`s whose messages are
 * the full `error: …` lines; the caller prints and exits. A command without
 * a manifest passes `manifest === undefined` — `--profile` is a manifest
 * concept and errors there too.
 */
export function resolveActiveBuild(
  manifest: Manifest | undefined,
  profileName: string | undefined,
): { base: BuildConfig; profileName?: string } {
  if (profileName === undefined) {
    return { base: manifest?.build ?? { oom: "trap", fixedMemory: false } };
  }
  if (manifest === undefined) {
    throw new ProfileError(
      `--profile '${profileName}' needs a rho.toml project — profiles are named rows of the manifest's [profiles.<name>] tables, and no manifest was found`,
    );
  }
  const profile = manifest.profiles[profileName];
  if (profile === undefined) {
    const known = Object.keys(manifest.profiles);
    const knownText =
      known.length > 0
        ? `rho.toml defines: ${known.map((n) => `'${n}'`).join(", ")}`
        : `rho.toml has no [profiles.<name>] tables`;
    throw new ProfileError(`unknown profile '${profileName}' — ${knownText}`);
  }
  const conflict = crossLayerConflict(manifest.build, profile, profileName);
  if (conflict !== undefined) {
    throw new ProfileError(conflict);
  }
  return { base: layerProfileOver(manifest.build, profile), profileName };
}

/**
 * The profile a host's MODE maps to (`[profiles.dev]` / `[profiles.release]`,
 * or a raw mode name like staging): selected only when the manifest defines
 * the table — without one the `[build]` section applies as is, and nothing
 * changed. The same cross-layer checks an explicit `--profile` runs apply
 * here (a mode-mapped profile that conflicts with `[build]` is an activation
 * error too, thrown as `ProfileError`).
 */
export function resolveModeBuild(
  manifest: Manifest | undefined,
  profileName: string,
): { base: BuildConfig; profileName?: string } {
  if (manifest === undefined || manifest.profiles[profileName] === undefined) {
    return { base: manifest?.build ?? { oom: "trap", fixedMemory: false } };
  }
  const profile = manifest.profiles[profileName]!;
  const conflict = crossLayerConflict(manifest.build, profile, profileName);
  if (conflict !== undefined) {
    throw new ProfileError(conflict);
  }
  return { base: layerProfileOver(manifest.build, profile), profileName };
}
