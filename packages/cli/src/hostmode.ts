/**
 * The host's mode decides debug — the shared precedence, detection and
 * warning law every host applies (todo item 53).
 *
 * One chain, spelled once, used by the CLI commands, the vite/esbuild/webpack
 * plugins and the register loader:
 *
 *   an explicit option (rhoPlugin({ debug }), --debug, --profile)
 *     > the profile the mode maps to ([profiles.<mode>] over [build])
 *     > [build]
 *     > the compiler default (debug = false, byte-identical release).
 *
 * The MODE is detected per host — vite keys on NODE_ENV, then config.command
 * (a config.mode naming a [profiles.<mode>] table selects it); webpack keys
 * on compiler.options.mode; esbuild and @play-rho/register key on NODE_ENV
 * (with each one's own fallback); the CLI defaults per command (run/test to
 * the dev profile when the manifest defines one, build/package to release).
 * Every automatic decision logs its mode, its signal and its profile — one
 * INFO line naming all three.
 *
 * The warning law sits on top of whatever the chain resolved: a RELEASE build
 * with debug = true or "full" (or with alloc-log or coverage on) is a
 * WARNING naming the cost and the fix; strict (the option, or RHO_STRICT=1
 * for CI) makes it an error. A dev build with debug = false is an INFO line.
 * `debug = "full"` warns in every mode: it is the instrumented debugger
 * build, requested only by a debugger (the DAP adapter), never by a mode.
 * Features never vary by mode — the browserslist decision applies to both,
 * with its existing source-naming log; this module owns no feature logic.
 *
 * Node-only by design (it reads the environment); the callers run inside
 * builds and CLI processes.
 */

import type { BuildConfig, Manifest } from "./manifest.js";
import { resolveActiveBuild, resolveModeBuild } from "./profiles.js";

/** The two modes a host runs under. "full" is a debug spelling, not a mode. */
export type HostMode = "dev" | "release";

/** One log line a host decision or the warning law produced. */
export interface HostLogLine {
  level: "info" | "warning" | "error";
  text: string;
}

/** How a host decided its mode, with the signal the log line names. */
export interface ModeDecision {
  mode: HostMode;
  /** What decided the mode, spelled for the decision line (never empty). */
  signal: string;
}

/**
 * vite's mode law: NODE_ENV first ("production" → release, "development" →
 * dev), then config.command ("build" → release, anything else — serve — dev).
 * A config.mode that names a `[profiles.<mode>]` table (staging) selects that
 * PROFILE instead of the dev/release mapping; it does not change the mode
 * itself, which stays what NODE_ENV or the command decided.
 */
export function viteMode(inputs: { env?: string | undefined; command?: string | undefined }): ModeDecision {
  if (inputs.env === "production") return { mode: "release", signal: "NODE_ENV=production" };
  if (inputs.env === "development") return { mode: "dev", signal: "NODE_ENV=development" };
  if (inputs.command === "build") return { mode: "release", signal: `config.command "build"` };
  return { mode: "dev", signal: `config.command ${JSON.stringify(inputs.command ?? "serve")}` };
}

/**
 * webpack's mode law: compiler.options.mode. "production" → release,
 * "development" → dev, "none" or unset → release (webpack's own default).
 */
export function webpackMode(modeOption: string | undefined): ModeDecision {
  if (modeOption === "development") return { mode: "dev", signal: `compiler.options.mode "development"` };
  if (modeOption === "none") return { mode: "release", signal: `compiler.options.mode "none"` };
  if (modeOption === undefined) {
    return { mode: "release", signal: "compiler.options.mode unset (webpack's production default)" };
  }
  return { mode: "release", signal: `compiler.options.mode ${JSON.stringify(modeOption)}` };
}

/**
 * The NODE_ENV law esbuild and @play-rho/register apply: "production" →
 * release, "development" → dev, and — when the variable says nothing — the
 * host's own fallback, spelled with its signal (esbuild falls to release, a
 * build default; the register falls to dev, a run default).
 */
export function nodeEnvMode(env: string | undefined, fallback: ModeDecision): ModeDecision {
  if (env === "production") return { mode: "release", signal: "NODE_ENV=production" };
  if (env === "development") return { mode: "dev", signal: "NODE_ENV=development" };
  return fallback;
}

/** The profile name each abstract mode maps to. */
export function modeProfileName(mode: HostMode): string {
  return mode === "dev" ? "dev" : "release";
}

/** What one host's build resolution produced, logs included. */
export interface HostBuildDecision {
  /** The active build configuration: the chain's winner, before command flags. */
  base: BuildConfig;
  /** The profile the chain applied, when one was selected. */
  profileName?: string;
  mode: HostMode;
  /**
   * The lines to print: the automatic decision's INFO line (mode, signal,
   * profile) when one fired, then the warning-law lines. A host prints them
   * through its own logger; the CLI prints to stderr and treats an error
   * level as exit 1.
   */
  lines: HostLogLine[];
  /**
   * True when the resolved build compiled with the debug instruments on
   * (debug = true or "full", or alloc-log on — the leak report's side table):
   * the hosts carry the browser debug surface (the glue's trap rendering and
   * the dev unload leak report) exactly under this flag.
   */
  debugCarry: boolean;
}

/** One host build resolution. The manifest may be absent (no project). */
export interface HostBuildRequest {
  /** The host speaking, spelled as the decision line names it ("vite", "rho run", …). */
  host: string;
  manifest: Manifest | undefined;
  mode: HostMode;
  /** The mode signal (viteMode/webpackMode/nodeEnvMode's answer, or the CLI's command default). */
  signal: string;
  /**
   * The host's own raw mode string (vite's config.mode, webpack's mode):
   * when the manifest defines a `[profiles.<raw>]` table, it selects instead
   * of the abstract dev/release mapping.
   */
  rawModeName?: string;
  /** An explicit profile selection (--profile): beats every mapping. */
  profile?: string;
  /** An explicit debug option (rhoPlugin({ debug }), --debug): beats every manifest layer. */
  debug?: boolean | "full";
  /** strict = true (the option or RHO_STRICT=1) escalates the warning law to errors. */
  strict?: boolean;
  /**
   * A note appended to the decision line when one is emitted — file mode's
   * `manifest rho.toml above src/other.rho`, say. Never forces the line on
   * its own.
   */
  decisionNote?: string;
  /**
   * Emit the decision line even when nothing changed (no manifest, no
   * profile, no override): the plugins always log their automatic mode
   * decision; the CLI logs only when something actually resolved.
   */
  alwaysLogDecision?: boolean;
}

/**
 * Resolve one host's build configuration through the precedence chain, with
 * every log and warning line the law produces. Explicit profile selections
 * (--profile) throw the profiles module's `ProfileError` for an unknown name
 * or a cross-layer conflict; the caller surfaces it its own way. The
 * manifest's `[build]` section carries the debug keys the manifest parsed;
 * the explicit `debug` request (when spelled) overrides the resolved value —
 * true, false and "full" alike.
 */
export function resolveHostBuild(req: HostBuildRequest): HostBuildDecision {
  const strict = req.strict === true || process.env.RHO_STRICT === "1";
  let base: BuildConfig;
  let profileName: string | undefined;
  let profileApplied = false;
  if (req.profile !== undefined) {
    // Explicit: the profiles module validates the name and the cross-layer
    // conflicts, throwing ProfileError with the user-facing message.
    base = resolveActiveBuild(req.manifest, req.profile).base;
    profileName = req.profile;
    profileApplied = true;
  } else {
    // The profile the mode maps to: the host's own raw mode string when the
    // manifest defines that table (staging), else the abstract dev/release
    // name ([profiles.dev] / [profiles.release]) when defined, else [build].
    const raw =
      req.rawModeName !== undefined &&
      req.manifest !== undefined &&
      req.manifest.profiles[req.rawModeName] !== undefined
        ? req.rawModeName
        : modeProfileName(req.mode);
    const resolved = resolveModeBuild(req.manifest, raw);
    base = resolved.base;
    if (resolved.profileName !== undefined) {
      profileName = resolved.profileName;
      profileApplied = true;
    }
  }
  // The explicit debug option beats every manifest layer, whatever it spells.
  const debugOverride = req.debug !== undefined;
  if (debugOverride) base = { ...base, debug: req.debug! };

  const lines: HostLogLine[] = [];
  const debugCarry = base.debug === true || base.debug === "full" || base.allocLog === true;

  // The automatic decision line: mode, signal, profile. The plugins always
  // log it; the CLI logs it when a profile was selected, a debug option
  // overrode, a decision note asked (file mode honoring a manifest), or the
  // warning law fired below.
  const decisionFired =
    req.alwaysLogDecision === true || profileApplied || debugOverride || req.decisionNote !== undefined;
  if (decisionFired) {
    const manifestText =
      req.manifest === undefined
        ? "no manifest ([build] defaults)"
        : profileApplied
          ? `profile '${profileName}' ([profiles.${profileName}] over [build])`
          : "profile none ([build])";
    const note = req.decisionNote !== undefined ? `; ${req.decisionNote}` : "";
    const overrideText = debugOverride ? `; debug = ${JSON.stringify(req.debug)} (explicit option)` : "";
    lines.push({
      level: "info",
      text: `${req.host}: mode ${req.mode} (${req.signal}); ${manifestText}${overrideText}${note}`,
    });
  }

  // The warning law, on whatever the chain resolved.
  const modeText = `release build with`;
  const fix = `set debug = false in [profiles.release] or drop the override`;
  if (req.mode === "release" && (base.debug === true || base.debug === "full")) {
    const cost =
      base.debug === "full"
        ? `${modeText} debug = "full" — the overflow checks and the shadow call stack run on every call, the step hook fires at every statement boundary, and the output is not the release shape; `
        : `${modeText} debug = true — the overflow checks and the shadow call stack run on every call, and the output is not the release shape; `;
    lines.push({ level: "warning", text: `${cost}${fix}` });
  }
  if (req.mode === "release" && base.allocLog === true) {
    lines.push({
      level: "warning",
      text: `${modeText} alloc-log = true — every heap allocation records its type and site; set alloc-log = false in [profiles.release] or drop the override`,
    });
  }
  if (req.mode === "release" && base.coverage === true) {
    lines.push({
      level: "warning",
      text: `${modeText} coverage = true — one counter bump per statement boundary runs for the whole program; set coverage = false in [profiles.release] or drop the override`,
    });
  }
  if (base.debug === "full") {
    lines.push({
      level: "warning",
      text:
        'debug = "full" is the instrumented debugger build — a rho_debug.step hook at every statement boundary, ' +
        "the visible locals spilled to a per-frame shadow block, and the rho_debug section to decode; " +
        "request it from a debugger (the DAP adapter, the playground debugger), never from a mode",
    });
  }
  if (req.mode === "dev" && base.debug === false) {
    lines.push({
      level: "info",
      text:
        "dev build with debug = false — the overflow traps and the shadow call stack are off, " +
        "and a runtime trap prints the engine's bare message (debug = true in [profiles.dev] turns them on)",
    });
  }
  // strict: the option or RHO_STRICT=1 turns the build-shape warnings into
  // errors, for the CI that must fail the build instead of warning.
  if (strict) {
    for (const line of lines) {
      if (line.level === "warning") line.level = "error";
    }
  }
  return { base, ...(profileName !== undefined ? { profileName } : {}), mode: req.mode, lines, debugCarry };
}

/**
 * The console spelling of the shared lines, for the hosts that print to the
 * process streams (the CLI's stderr; the register's and esbuild's logs).
 * Errors carry the CLI's `error:` voice — the caller exits on them.
 */
export function formatHostLine(line: HostLogLine): string {
  if (line.level === "error") return `error: rho: ${line.text}`;
  if (line.level === "warning") return `rho: warning: ${line.text}`;
  return `rho: ${line.text}`;
}
