/**
 * The build options every module-building command shares: the build-family
 * flags and their value readers, the `[build]`/profile precedence chain
 * (`activeBuildBase`), and the merge into the compiler's `EmitOptions`
 * (`resolveBuildOptions`). The arms import this surface beside the shared
 * parser; the wiring stays in cli.ts.
 */

import type { EmitOptions } from "@play-rho/compiler";
import type { BuildConfig, Manifest } from "../manifest.js";
import { ProfileError, resolveActiveBuild } from "../profiles.js";
import { formatHostLine, resolveHostBuild } from "../hostmode.js";
import type { HostLogLine } from "../hostmode.js";
import { applyWasmOpt } from "../wasmopt.js";
import { USAGE_EXIT, displayPath, logInfo, withWasmOptErrors } from "./shared.js";

/** The `[build]` defaults, for commands running outside any manifest. */
export const DEFAULT_BUILD: BuildConfig = { oom: "trap", fixedMemory: false };

/** The no-value build-option flags every module-building command accepts. */
export const BUILD_FLAG_FLAGS = ["--fixed-memory", "--oom-hook"];
/** The build-option flags that take one value, same commands. */
export const BUILD_VALUE_FLAGS = ["--initial-pages", "--max-pages", "--stack-budget"];
/** The build-family value flags plus the optimization level: the compile commands. */
export const COMPILE_VALUE_FLAGS = ["--opt", ...BUILD_VALUE_FLAGS];

/**
 * Run the offline `wasm-opt` pass over a compiled module when the build
 * asked for it: the `--wasm-opt` flag (explicit — a missing binary refuses,
 * the user asked for the pass and is owed the error) or the active build
 * configuration's `wasm-opt = true` (a missing binary skips cleanly with a
 * note — the project builds unoptimized and says so). The applied pass and
 * the skip each print one stderr line; a failed pass (nonzero exit, an
 * invalid output) is one clean exit-1 error and the caller never writes
 * what it returned — the module is only shipped when the pass succeeded or
 * never ran. The commands that produce artifacts (`rho build`, `rho
 * package`) call this; run and test are dev loops and build plain.
 */
export function wasmOptPass(
  wasm: Uint8Array<ArrayBufferLike>,
  opts: { level: "1" | "2" | "3"; explicit: boolean; manifestWasmOpt: boolean | undefined },
): Uint8Array<ArrayBufferLike> {
  const outcome = withWasmOptErrors(() => applyWasmOpt(wasm, opts));
  if (outcome.line !== undefined) console.error(outcome.line);
  return outcome.wasm;
}

/**
 * The value of a `--initial-pages` / `--max-pages` flag: a decimal integer
 * in the wasm memory-limit range 1..65536, or a clean exit-1 error naming
 * the flag and the constraint. Undefined when the flag was not given.
 */
function pagesFlagValue(flag: string, values: Map<string, string>): number | undefined {
  const raw = values.get(flag);
  if (raw === undefined) return undefined;
  if (!/^[0-9]+$/.test(raw)) {
    console.error(`error: ${flag} must be an integer, found '${raw}'`);
    process.exit(USAGE_EXIT);
  }
  const pages = parseInt(raw, 10);
  if (pages < 1 || pages > 65536) {
    console.error(`error: ${flag} must be between 1 and 65536, found ${raw}`);
    process.exit(USAGE_EXIT);
  }
  return pages;
}

/**
 * The value of a `--stack-budget` flag: a decimal integer from 0 to 2^31-1,
 * in bytes, where 0 disables the stack-budget check, or a clean exit-1 error
 * naming the flag and the constraint. Undefined when the flag was not given.
 */
function stackBudgetFlagValue(flag: string, values: Map<string, string>): number | undefined {
  const raw = values.get(flag);
  if (raw === undefined) return undefined;
  if (!/^[0-9]+$/.test(raw)) {
    console.error(`error: ${flag} must be an integer, found '${raw}'`);
    process.exit(USAGE_EXIT);
  }
  const budget = parseInt(raw, 10);
  if (budget > 0x7fffffff) {
    console.error(`error: ${flag} must be at most 2147483647, found ${raw}`);
    process.exit(USAGE_EXIT);
  }
  return budget;
}

/**
 * The value of a `--timeout` flag: a non-negative number of seconds, where
 * 0 disables the limit, or a clean exit-1 error naming the flag and the
 * constraint. Undefined when the flag was not given (the caller applies its
 * own default — `rho test` bounds each file at 60 seconds).
 */
export function timeoutFlagValue(values: Map<string, string>): number | undefined {
  const raw = values.get("--timeout");
  if (raw === undefined) return undefined;
  const seconds = Number(raw);
  if (raw === "" || !Number.isFinite(seconds) || seconds < 0) {
    console.error(`error: --timeout must be a non-negative number of seconds, found '${raw}'`);
    process.exit(USAGE_EXIT);
  }
  return seconds;
}

/** What the command's own flags name of the build options, before merging. */
export interface BuildFlagOverrides {
  /** Collect the loop vectorizer's per-loop remarks (--vectorize-report). */
  vectorizeReport?: boolean;
  /** `--oom-hook`: build with `oom: "hook"` regardless of the manifest. */
  oomHook?: boolean;
  initialPages?: number;
  maxPages?: number;
  fixedMemory?: boolean;
  /** `--stack-budget N` in bytes (0 disables the check), overriding the manifest key. */
  stackBudget?: number;
  /** `--set NAME=value` (repeatable), overriding the manifest's `[build.define]` per key. */
  define?: Record<string, string>;
  /** `--build-id <none|content|hash|string>`, mapped onto the compiler's EmitOptions.buildId. */
  buildId?: string;
  /** `--opt <none|size|speed>`, mapped onto the compiler's ProjectOptions.opt. */
  opt?: "none" | "size" | "speed";
  /** `--sourcemap[=embedded]` (bare spells external), overriding the manifest key. */
  sourcemap?: "external" | "embedded";
}

/**
 * The `--set NAME=value` spellings a parsed argument set carries, as the
 * override table the compiler's `EmitOptions.define` takes. Each entry
 * splits at the FIRST `=` (a value may carry more); an entry without an `=`
 * or with an empty name is a clean usage error naming the flag's shape.
 */
function setFlagValues(multiValues: Map<string, string[]>): Record<string, string> | undefined {
  const entries = multiValues.get("--set");
  if (entries === undefined) return undefined;
  const define: Record<string, string> = {};
  for (const entry of entries) {
    const eq = entry.indexOf("=");
    const name = eq === -1 ? entry : entry.slice(0, eq);
    const value = eq === -1 ? undefined : entry.slice(eq + 1);
    if (eq === -1 || name === "" || value === undefined) {
      console.error(
        `error: --set expects NAME=value — an override name, an '=', and the value ('${entry}' does not spell one)`,
      );
      process.exit(USAGE_EXIT);
    }
    if (define[name] !== undefined) {
      console.error(`error: --set names '${name}' twice — one value per constant`);
      process.exit(USAGE_EXIT);
    }
    define[name] = value;
  }
  return define;
}

/**
 * The `--build-id` spelling, mapped onto the compiler's `EmitOptions.buildId`:
 * `none` (the default when the flag is absent) is no identity at all,
 * `content` and `hash` pass through as the compiler's two computed modes
 * (`hash` is `module-hash` there — the digest over the module's pre-section
 * bytes), and any other spelling is a literal recorded verbatim.
 */
function buildIdFlagValue(values: Map<string, string>): string | undefined {
  const raw = values.get("--build-id");
  if (raw === undefined) return undefined;
  if (raw === "none") return undefined;
  if (raw === "hash") return "module-hash";
  if (raw === "content" || raw === "module-hash") return raw;
  if (raw === "") {
    console.error(`error: --build-id expects none, content, hash, or a literal identity string`);
    process.exit(USAGE_EXIT);
  }
  return raw;
}

/**
 * The `--opt` spelling, mapped onto the compiler's `ProjectOptions.opt`:
 * `none` skips every optimizing IR pass (the level a compiler bug is
 * debugged against), `size` runs the shrink passes with the unrolls off and
 * the inline budgets at half, `speed` (the default when the flag is absent)
 * is the full release pipeline. Orthogonal to `--profile`/`--debug`, which
 * shape what the passes emit, not which of them run.
 */
function optLevelFlagValue(values: Map<string, string>): "none" | "size" | "speed" | undefined {
  const raw = values.get("--opt");
  if (raw === undefined) return undefined;
  if (raw === "none" || raw === "size" || raw === "speed") return raw;
  console.error(`error: --opt expects none, size, or speed, found '${raw === "" ? "no value" : raw}'`);
  process.exit(USAGE_EXIT);
}

/** Read the command's build-option flags out of a parsed argument set. */
export function buildFlagOverrides(
  flags: Set<string>,
  values: Map<string, string>,
  multiValues?: Map<string, string[]>,
): BuildFlagOverrides {
  const overrides: BuildFlagOverrides = {};
  const initialPages = pagesFlagValue("--initial-pages", values);
  if (initialPages !== undefined) overrides.initialPages = initialPages;
  const maxPages = pagesFlagValue("--max-pages", values);
  if (maxPages !== undefined) overrides.maxPages = maxPages;
  if (flags.has("--fixed-memory")) overrides.fixedMemory = true;
  if (flags.has("--oom-hook")) overrides.oomHook = true;
  if (flags.has("--vectorize-report")) overrides.vectorizeReport = true;
  const stackBudget = stackBudgetFlagValue("--stack-budget", values);
  if (stackBudget !== undefined) overrides.stackBudget = stackBudget;
  const define = multiValues !== undefined ? setFlagValues(multiValues) : undefined;
  if (define !== undefined) overrides.define = define;
  const buildId = buildIdFlagValue(values);
  if (buildId !== undefined) overrides.buildId = buildId;
  const opt = optLevelFlagValue(values);
  if (opt !== undefined) overrides.opt = opt;
  // `--sourcemap` is a value flag whose bare spelling was rewritten to
  // `=external` before the parser saw it, so a present value is always one
  // of the two spellings; anything else is a clean usage error.
  const sourcemap = values.get("--sourcemap");
  if (sourcemap !== undefined) {
    if (sourcemap !== "external" && sourcemap !== "embedded") {
      console.error(`error: --sourcemap expects 'external' or 'embedded' (bare means external), found '${sourcemap}'`);
      process.exit(USAGE_EXIT);
    }
    overrides.sourcemap = sourcemap;
  }
  return overrides;
}

/**
 * The `[features]` selection one build compiles with: the manifest's
 * default-on names plus the `--features` spellings (features are additive —
 * a name joins the set, the table's default state is what a build without
 * the flag compiles with; turning a default-on feature off is the
 * manifest's edit). `undefined` when the project declares no features and
 * none were spelled: the compile option stays unset and the cfg vocabulary
 * is the wasm tiers alone. A spelled name the table does not declare is a
 * usage refusal naming the table — a typo never silently compiles a
 * different program.
 */
export function enabledUnitFeatures(manifest: Manifest, featureOverride?: string[]): {
  declared: string[];
  enabled: string[];
} | undefined {
  const declared = manifest.features.map((feature) => feature.name);
  const spelled = featureOverride ?? [];
  for (const name of spelled) {
    if (!declared.includes(name)) {
      const table = declared.length > 0
        ? `the manifest's [features] table declares: ${declared.join(", ")}`
        : "the manifest's [features] table names no feature — declare it first (name = true|false)";
      console.error(`error: --features names '${name}', but ${table}`);
      process.exit(USAGE_EXIT);
    }
  }
  if (manifest.features.length === 0 && spelled.length === 0) return undefined;
  const defaults = manifest.features.filter((feature) => feature.on).map((feature) => feature.name);
  const enabled = [...new Set([...defaults, ...spelled])];
  return { declared, enabled };
}

/**
 * The `--features a,b` spellings as the name list: commas split, the
 * pieces trimmed, an empty piece is a usage error, a repeated name is a
 * usage error (one spelling per feature — the additive law reads cleaner
 * than a silent dedupe). Undefined when the flag is absent.
 */
export function featuresFlagValue(values: Map<string, string>): string[] | undefined {
  const raw = values.get("--features");
  if (raw === undefined) return undefined;
  const names = raw.split(",").map((piece) => piece.trim());
  for (const name of names) {
    if (name === "") {
      console.error(`error: --features expects a comma-separated name list, found an empty name in '${raw}'`);
      process.exit(USAGE_EXIT);
    }
  }
  const dup = names.find((name, i) => names.indexOf(name) !== i);
  if (dup !== undefined) {
    console.error(`error: --features names '${dup}' twice — one spelling per feature`);
    process.exit(USAGE_EXIT);
  }
  return names;
}

/**
 * The `--inline-max-bytes <N>` spelling as the byte threshold: a
 * non-negative integer (0 — the default — never inlines). Anything else is
 * a usage refusal naming the shape.
 */
export function inlineMaxBytesFlagValue(values: Map<string, string>): number | undefined {
  const raw = values.get("--inline-max-bytes");
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    console.error(`error: --inline-max-bytes expects a non-negative integer (bytes), found '${raw}'`);
    process.exit(USAGE_EXIT);
  }
  return parsed;
}

/**
 * The host's mode decides debug: one precedence in every host.
 * The CLI's commands carry their own default mode — run and test default
 * to the dev profile when the manifest defines one, build, bench and
 * package to release — spelled here, one entry per command.
 */
const COMMAND_MODES: Record<string, "dev" | "release"> = {
  run: "dev",
  test: "dev",
  build: "release",
  package: "release",
  bench: "release",
};

/** Print the shared host lines the CLI's way: stderr, and an error level exits 1. */
export function printModeLines(lines: HostLogLine[]): void {
  for (const line of lines) {
    // Quiet drops the progress chatter — the INFO selection line; a
    // warning and an error are diagnostics, they always print.
    if (line.level === "info") logInfo(formatHostLine(line));
    else console.error(formatHostLine(line));
    if (line.level === "error") process.exit(1);
  }
}

/**
 * The build-configuration base a command compiles with, through the
 * one precedence chain: an explicit `--profile <name>` (or the `--debug`
 * one-off flag) beats everything; otherwise the profile the command's mode
 * maps to (`[profiles.dev]` for run/test, `[profiles.release]` for
 * build/package) layers over `[build]` when the manifest defines it; `[build]`
 * alone otherwise; the compiler's defaults for a command outside any
 * manifest. Every automatic decision logs its mode, its signal and its
 * profile (one INFO line, stderr) — and logs nothing when nothing resolved,
 * so a manifest-less run and a manifest without the mode's profile table
 * print exactly what they always printed. The warning law rides the
 * resolution: a release build with debug (or alloc-log, or coverage) on
 * warns; `RHO_STRICT=1` makes the warning an error.
 *
 * `cmd` names the command (`rho run`) and its default mode; `fileMode` adds
 * the note that the manifest above a named FILE shaped this compile — the
 * honoring the line names. Profile errors (an unknown name, a layer
 * conflict, `--profile` without a manifest) are clean usage-refusal
 * errors (exit 2), exactly the shape the flag validators keep.
 */
export function activeBuildBase(
  manifest: Manifest | undefined,
  values: Map<string, string>,
  flags: Set<string>,
  cmd: { name: string; fileMode?: string },
): BuildConfig {
  const mode = COMMAND_MODES[cmd.name] ?? "dev";
  const profileName = values.get("--profile");
  if (profileName !== undefined) {
    // Explicit selection: the profiles module validates the name and the
    // cross-layer conflicts, exiting cleanly on either — the resolution
    // call is the validation; its result rides the host decision below.
    try {
      resolveActiveBuild(manifest, profileName);
    } catch (err) {
      if (err instanceof ProfileError) {
        console.error(`error: ${err.message}`);
        process.exit(USAGE_EXIT);
      }
      throw err;
    }
    const decision = resolveHostBuild({
      host: `rho ${cmd.name}`,
      manifest,
      mode,
      signal: `--profile ${profileName}`,
      profile: profileName,
      ...(flags.has("--debug") ? { debug: true } : {}),
    });
    printModeLines(decision.lines);
    return decision.base;
  }
  const decision = resolveHostBuild({
    host: `rho ${cmd.name}`,
    manifest,
    mode,
    signal: "command default",
    ...(flags.has("--debug") ? { debug: true } : {}),
    ...(cmd.fileMode !== undefined && manifest !== undefined
      ? { decisionNote: `manifest ${displayPath(manifest.filePath)} above ${displayPath(cmd.fileMode)}` }
      : {}),
  });
  printModeLines(decision.lines);
  return decision.base;
}

/**
 * Merge the active build configuration — the `[build]` section, or the
 * selected profile layered over it (`--profile`) — with the command's flags,
 * each flag overriding its manifest or profile key, into the compiler's
 * `EmitOptions`. `--fixed-memory` pins the memory maximum at the initial
 * size, so it overrides any maximum too; a flag-named maximum below the
 * effective initial size is a clean error. The manifest's own cross-key laws
 * are checked when it loads, and a profile that conflicts with `[build]`
 * across layers is rejected at profile activation — a flag stays an
 * override. The stack budget spells 0 as "disabled" (TOML and flags cannot
 * write the compiler's `false`), which maps to `stackBudget: false`; an unset
 * key keeps the compiler's default. The feature gates (`features`, `debug`)
 * carry through from the active configuration; no flag overrides them.
 * The allocation log rides `[build] alloc-log` and is implied by the debug
 * build (`debug = true` — a debugging build carries the leak report's side
 * table, the same law that ties the overflow checks to the same flag).
 */
export function resolveBuildOptions(
  manifestBuild: BuildConfig | undefined,
  overrides: BuildFlagOverrides,
  hostTarget?: string,
): EmitOptions {
  const base = manifestBuild ?? DEFAULT_BUILD;
  const initialPages = overrides.initialPages ?? base.initialPages;
  const fixedMemory = overrides.fixedMemory === true || base.fixedMemory;
  let maxPages = overrides.maxPages ?? base.maxPages;
  if (fixedMemory) {
    maxPages = undefined;
  } else if (maxPages !== undefined && initialPages !== undefined && maxPages < initialPages) {
    console.error(`error: --max-pages (${maxPages}) must be at least --initial-pages (${initialPages})`);
    process.exit(USAGE_EXIT);
  }
  const rawStackBudget = overrides.stackBudget ?? base.stackBudget;
  const allocLog = base.debug === true || base.debug === "full" || base.allocLog === true;
  // The override table: the manifest's `[build.define]`, with the command's
  // `--set` spellings over it per key (flags win last, the same chain every
  // other build key rides).
  const define =
    overrides.define !== undefined || base.define !== undefined
      ? { ...(base.define ?? {}), ...(overrides.define ?? {}) }
      : undefined;
  return {
    oom: overrides.oomHook === true ? "hook" : base.oom,
    ...(overrides.vectorizeReport === true || base.vectorizeReport === true ? { vectorizeReport: true } : {}),
    ...(initialPages !== undefined ? { initialPages } : {}),
    ...(fixedMemory ? { fixedMemory: true } : {}),
    ...(maxPages !== undefined ? { maxPages } : {}),
    ...(base.sharedRegionBytes !== undefined ? { sharedRegionBytes: base.sharedRegionBytes } : {}),
    ...(rawStackBudget !== undefined ? { stackBudget: rawStackBudget === 0 ? false : rawStackBudget } : {}),
    ...(base.moduleName !== undefined ? { moduleName: base.moduleName } : {}),
    ...(base.features !== undefined ? { features: base.features } : {}),
    ...(base.debug !== undefined ? { debug: base.debug } : {}),
    ...(base.overflow !== undefined ? { overflow: base.overflow } : {}),
    ...(base.panic !== undefined ? { panic: base.panic } : {}),
    ...(base.coverage === true ? { coverage: true } : {}),
    ...(allocLog ? { allocLog: true } : {}),
    ...(base.cycleCollector === true ? { cycleCollector: true } : {}),
    ...(base.heapReset === true ? { heapReset: true } : {}),
    ...(base.canonical === "flat" ? { canonical: "flat" as const } : {}),
    ...(base.staticClosures === true ? { staticClosures: true } : {}),
    ...(base.allowLeaks === true ? { allowLeaks: true } : {}),
    ...(define !== undefined ? { define } : {}),
    // The comptime budgets: the manifest's `[build.comptime]` ceilings, handed
    // to the compiler the checker drain reads.
    ...(base.comptime !== undefined ? { comptime: base.comptime } : {}),
    ...(overrides.buildId !== undefined ? { buildId: overrides.buildId } : {}),
    // The source map: the flag overrides the manifest key (the help's law —
    // "[build] sourcemap spells the same"), and the sources mode rides the
    // active configuration alone (`embed` by default, `paths` the
    // publishable spelling `rho pack`'s privacy gate holds maps to).
    ...(overrides.sourcemap !== undefined || base.sourcemap !== undefined
      ? { sourcemap: overrides.sourcemap ?? base.sourcemap }
      : {}),
    ...(base.sourcemapSources !== undefined ? { sourcemapSources: base.sourcemapSources } : {}),
    // The [host].target: the cfg(target(…)) arms' selection input, and the
    // name the module's rho_abi section records (the target-<name> policy).
    ...(hostTarget !== undefined ? { target: hostTarget } : {}),
  };
}
