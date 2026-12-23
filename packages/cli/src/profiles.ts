/**
 * Named build profiles and the feature-combination laws that keep them
 * safe.
 *
 * A profile is a named row of rho.toml's `[profiles.<name>]` tables: the
 * same keys the `[build]` section accepts (oom, initial-pages, max-pages,
 * fixed-memory, stack-budget, module-name, dts, features, simd, debug, overflow, sourcemap, alloc-log, cycle-collector, heap-reset, static-closures, coverage, wasm-opt, allow-leaks),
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
 * Not every feature combination is safe to enable together, and each
 * conflict is rejected where it can actually be seen: a same-table
 * `fixed-memory` × `max-pages` at manifest parse time, the cross-layer
 * disagreement between a profile and `[build]` at profile activation
 * (crossLayerConflict below), a SIMD call with the `features` list off
 * at its compile-time site (the compiler's E0213), an `oom = "hook"`
 * module at run selection (`--wasmtime` refuses it up front), and the
 * engine-support row by the browser hosts — @play-rho/vite-plugin maps
 * the project's browserslist onto it; the CLI cannot know the run target
 * and leaves the default on.
 */

import { BuildConfig, Manifest, ProfileTable } from "./manifest.js";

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
    ...(pick("shared-region-bytes", config.sharedRegionBytes, base.sharedRegionBytes) !== undefined
      ? { sharedRegionBytes: pick("shared-region-bytes", config.sharedRegionBytes, base.sharedRegionBytes)! }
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
    ...(pick("overflow", config.overflow, base.overflow) !== undefined
      ? { overflow: pick("overflow", config.overflow, base.overflow)! }
      : {}),
    ...(pick("panic", config.panic, base.panic) !== undefined
      ? { panic: pick("panic", config.panic, base.panic)! }
      : {}),
    ...(pick("sourcemap", config.sourcemap, base.sourcemap) !== undefined
      ? { sourcemap: pick("sourcemap", config.sourcemap, base.sourcemap)! }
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
    ...(pick("allow-leaks", config.allowLeaks, base.allowLeaks) !== undefined
      ? { allowLeaks: pick("allow-leaks", config.allowLeaks, base.allowLeaks)! }
      : {}),
    ...(pick("define", config.define, base.define) !== undefined
      ? { define: pick("define", config.define, base.define)! }
      : {}),
    ...(pick("comptime", config.comptime, base.comptime) !== undefined
      ? { comptime: pick("comptime", config.comptime, base.comptime)! }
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
