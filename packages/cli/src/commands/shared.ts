/**
 * The CLI's shared invocation surface: the lazy compile-pipeline loader,
 * the strict flag parser and its global output flags, the usage exit
 * code, the quiet/verbose log pair, the suggestion matcher and display
 * paths, and the manifest/wasm-opt/component error wrappers. Every
 * module under src/commands/ starts here.
 */

import { readdirSync, writeSync } from "node:fs";
import { relative, resolve } from "node:path";
import { ComponentError } from "../component.js";
import { ManifestError } from "../manifest.js";
import { WasmOptError } from "../wasmopt.js";

// The compiler loads in two faces. The light faces (`/constants`, the
// `/diagnostics` registry, `/capabilities` and the `/host` run face) hold
// everything a command can touch without compiling — the version, the ABI
// pair, the trap layout, the diagnostic registry, the host device groups —
// a few milliseconds in all. The pipeline (parser, checker, passes,
// emitter — the main entry, tens of milliseconds) rides the lazy
// `loadCompiler()` below and loads only where a command actually compiles:
// `rho --version`, `--help`, `--explain`, the cache arms and every
// error/usage path stay off it entirely.
// The compile pipeline: the one compiler graph that stays expensive, loaded
// on the paths that actually compile (the build/check/fmt/lint/doc/bench/
// package arms, a cache miss, a run's trap report). Until `loadCompiler()`
// resolves, these hold nothing — every use site sits behind an await of it.
export let compileProject: (typeof import("@play-rho/compiler"))["compileProject"];

export let checkProject: (typeof import("@play-rho/compiler"))["checkProject"];

export let formatResult: (typeof import("@play-rho/compiler"))["formatResult"];

export let compilerCompile: (typeof import("@play-rho/compiler"))["compile"];

export let formatTraceLine: (typeof import("@play-rho/compiler"))["formatTraceLine"];

export let readTraceStack: (typeof import("@play-rho/compiler"))["readTraceStack"];

export let compilerPipeline: Promise<typeof import("@play-rho/compiler")> | undefined;

/**
 * The compiler's pipeline, loaded on first need and cached for the process.
 * One awaited import before the command dispatch would put its price on
 * every invocation, `rho --version` included; the per-arm shape keeps the
 * load on the arms that compile and leaves the light commands untouched.
 */
export function loadCompiler(): Promise<typeof import("@play-rho/compiler")> {
  compilerPipeline ??= import("@play-rho/compiler").then((m) => {
    compileProject = m.compileProject;
    checkProject = m.checkProject;
    formatResult = m.formatResult;
    compilerCompile = m.compile;
    formatTraceLine = m.formatTraceLine;
    readTraceStack = m.readTraceStack;
    return m;
  });
  return compilerPipeline;
}

/** The edit distance between two short tokens (command and flag names). */
export function editDistance(a: string, b: string): number {
  // One row of Levenshtein's DP: the flags and commands are a handful of
  // characters, so no banding is needed.
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length]!;
}

/** How far a typo may sit from the real spelling for a suggestion to fire. */
export const SUGGEST_DISTANCE = 2;

/**
 * The candidate a mistyped token most plausibly meant, or undefined when none
 * sits close enough — a suggestion names the cure, never a guess. A long
 * token (a `--` flag, a command name) matches within a small edit distance,
 * case-blind. A one- or two-character token — a short flag — is too close to
 * its letter neighbors for distance to mean anything, so it suggests only
 * its own case-variant (`-Q` suggests `-q`, never `-o`).
 */
export function closestMatch(token: string, candidates: string[]): string | undefined {
  const lower = token.toLowerCase();
  if (lower.length <= 2) {
    return candidates.find((candidate) => candidate.toLowerCase() === lower && candidate !== token);
  }
  let best: string | undefined;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    const distance = editDistance(lower, candidate.toLowerCase());
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return bestDistance > 0 && bestDistance <= SUGGEST_DISTANCE ? best : undefined;
}

/**
 * A file's path for display: relative to the working directory when that is
 * shorter, absolute otherwise — what every project command prints.
 */
export function displayPath(path: string): string {
  const rel = relative(process.cwd(), path);
  return rel.length > 0 && !rel.startsWith("..") ? rel : path;
}

/**
 * The real path a mistyped input path most plausibly named, or undefined
 * when nothing sits close enough: the missing path's own directory is read
 * (when it exists) and the basename matched against its entries with the
 * same `closestMatch` law the flags and commands use. A token that starts
 * with `-` is never matched — a flag-like path is a misparsed flag, and
 * suggesting a file for it would dress the real refusal up as a typo.
 */
export function didYouMeanPath(input: string): string | undefined {
  if (input.startsWith("-")) return undefined;
  const sep = input.lastIndexOf("/");
  const dir = sep >= 0 ? input.slice(0, sep) : ".";
  const base = sep >= 0 ? input.slice(sep + 1) : input;
  if (base.length === 0) return undefined;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return undefined;
  }
  const near = closestMatch(base, entries);
  return near !== undefined ? (dir === "." ? near : `${dir}/${near}`) : undefined;
}

/**
 * The one refusal a missing input path prints, every command the same
 * words: the path as spelled, the reason, and a near-miss sibling's
 * spelling when the directory holds one (`didYouMeanPath`) — a typo's cure
 * is the real name beside it, the same did-you-mean law the flags and
 * commands speak. Exits with the usage code, a usage refusal.
 */
export function missingInputRefusal(input: string): never {
  const near = didYouMeanPath(input);
  console.error(`error: '${input}' does not exist${near !== undefined ? ` — did you mean '${near}'?` : ""}`);
  process.exit(USAGE_EXIT);
}

/** One command's arguments, parsed strictly. */
export interface ParsedArgs {
  /** The single input file, when the command takes exactly one. */
  input: string;
  /** Every positional argument in order; `rho test` takes a list of paths. */
  inputs: string[];
  /**
   * The arguments after the input file, when the command passes them to the
   * program (`rho run`'s operands become the program's argv, the input file
   * itself leading). Empty for every other command.
   */
  programArgs: string[];
  /** The flags given that take no value. */
  flags: Set<string>;
  /** The values of flags that take one (`-o`). */
  values: Map<string, string>;
  /**
   * Every value of each repeatable value flag, in order (`--extern ns=file`,
   * given once per namespace). Flags not in the command's repeatable list
   * never appear here.
   */
  multiValues: Map<string, string[]>;
}

/**
 * Parse one command's arguments strictly: exactly one input file (or, with
 * `multipleInputs`, a list of paths that may be empty; or, with
 * `allowNoInput`, no input at all — the manifest-aware commands fall back to
 * the enclosing project then), and every `-`-prefixed token one of the
 * command's flags. Anything else is a hard error naming what the command
 * accepts — never silently ignored, which is how
 * `rho build x.rho --out y.wasm` once wrote out.wasm. `valueFlags` are the
 * flags that must be followed by a value; a flag in `multiValueFlags` may be
 * repeated, each occurrence contributing one value to `multiValues` in order.
 * With `programArgs` set, every positional past the input file is the
 * program's own argument — `rho run` hands them to the module's argv.
 *
 * Three conventional spellings are accepted: `--` ends the flags, so a path
 * starting with `-` can be given; `--flag=value` attaches a value flag's
 * value; and a value flag may be given once — a second spelling is an error
 * naming both values, never a silent last-one-wins.
 */
/**
 * The usage-refusal exit code: a command line that cannot be served — an
 * unknown flag or command, a bad flag value, a flag pair that refuses each
 * other, an input or project that does not resolve — exits 2, distinct from
 * a compile failure's 1 (and from a run's own verdict), so a CI can tell
 * "the invocation is wrong" from "the program failed". Bench's quiet gate
 * keeps its own 2: a gate refusal is the measurement's verdict, not the
 * invocation's.
 */
export const USAGE_EXIT = 2;

/**
 * The output flags' shared state: parseArgs records what the invocation
 * asked for (`--quiet`/`-q`, `--verbose` — global flags every command
 * accepts) and the per-command logs read it through these two helpers.
 * `logInfo` is the progress chatter quiet drops; `logStep` is the
 * verbose-only per-step line, always on stderr so a command's stdout
 * payload (a program's output, a reporter's document) stays exactly as it
 * was. Neither helper touches the diagnostics and the refusals: they print
 * whatever the flags say.
 */
export const LOG = { quiet: false, verbose: false };

export function logInfo(line: string): void {
  if (!LOG.quiet) console.error(line);
}

export function logStep(line: string): void {
  if (LOG.verbose) console.error(`verbose: ${line}`);
}

/**
 * Write a machine document to stdout synchronously: a reporter's document
 * is the command's payload, and `process.exit` does not wait for the pipe
 * to drain — a document larger than the pipe buffer would land truncated
 * under whatever CI read it. `writeSync` blocks until the bytes are the
 * kernel's, so the exit that follows cannot cut one.
 */
export function writeStdout(text: string): void {
  writeSync(1, text);
}

export function parseArgs(
  cmd: string,
  args: string[],
  allowed: string[],
  hint: string,
  valueFlags: string[] = [],
  multipleInputs = false,
  allowNoInput = false,
  multiValueFlags: string[] = [],
  programArgs = false,
): ParsedArgs {
  // The global output flags ride every command's parser: `-q` normalizes to
  // its long spelling, and the accepted-flags hint names all three at print
  // time (the hint cannot lag the parser, and the parser cannot lag the
  // pages — the help cross-check enforces both directions).
  const allowedAll = allowed.includes("--quiet") ? allowed : [...allowed, "--quiet", "-q", "--verbose"];
  const hintSpelled = hint.includes("--quiet")
    ? hint
    : `${hint}, -q/--quiet, --verbose (global output flags)`;
  const positional: string[] = [];
  const flags = new Set<string>();
  const values = new Map<string, string>();
  const multiValues = new Map<string, string[]>();
  let endOfFlags = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!endOfFlags && arg === "--") {
      // The conventional end-of-flags marker: everything after it is a path,
      // even one that starts with '-'.
      endOfFlags = true;
      continue;
    }
    if (!endOfFlags && arg.startsWith("-")) {
      // The attached spelling `--flag=value` names the same flag the
      // separated spelling does; the split is at the FIRST '=' (an --extern
      // value itself carries 'namespace=path').
      let flag = arg;
      let attached: string | undefined;
      const eq = arg.indexOf("=");
      if (eq > 2) {
        flag = arg.slice(0, eq);
        attached = arg.slice(eq + 1);
      }
      if (flag === "-q") flag = "--quiet";
      if (!allowedAll.includes(flag)) {
        // An obvious typo names the real spelling: the cure is the flag.
        const near = closestMatch(flag, allowed);
        console.error(`error: unknown flag '${arg}' for 'rho ${cmd}'${near !== undefined ? ` — did you mean '${near}'?` : ""}`);
        console.error(hintSpelled);
        console.error(`run 'rho help ${cmd}' for this command's manual`);
        process.exit(USAGE_EXIT);
      }
      if (valueFlags.includes(flag)) {
        let value: string | undefined = attached;
        if (value === undefined) {
          value = args[++i];
          if (value === undefined) {
            console.error(`error: flag '${flag}' needs a value (${hintSpelled})`);
            process.exit(USAGE_EXIT);
          }
        }
        if (multiValueFlags.includes(flag)) {
          const list = multiValues.get(flag);
          if (list === undefined) multiValues.set(flag, [value]);
          else list.push(value);
        } else {
          // A flag that takes one value takes it once: a repeated spelling
          // is a mistake to name, never a silent last-one-wins.
          const previous = values.get(flag);
          if (previous !== undefined) {
            console.error(`error: flag '${flag}' is given twice ('${previous}', then '${value}') — one value only`);
            process.exit(USAGE_EXIT);
          }
          values.set(flag, value);
        }
      } else {
        if (attached !== undefined) {
          console.error(`error: flag '${flag}' takes no value (${hintSpelled})`);
          process.exit(USAGE_EXIT);
        }
        flags.add(flag);
      }
    } else {
      positional.push(arg);
    }
  }
  if (positional.length === 0 && !multipleInputs && !allowNoInput) {
    // Dormant (every command either names a project fallback or takes a
    // path list), but kept in the house voice should a command ever reach it.
    console.error("error: missing input file");
    console.error(hintSpelled);
    console.error(`run 'rho help ${cmd}' for this command's manual`);
    process.exit(USAGE_EXIT);
  }
  if (positional.length > 1 && !multipleInputs && !programArgs) {
    // The pointed fix: a path list where one input was wanted — say what the
    // command accepts.
    const note = "it takes one input file";
    console.error(`error: unexpected argument '${positional[1]}' for 'rho ${cmd}' — ${note}`);
    console.error(hintSpelled);
    console.error(`run 'rho help ${cmd}' for this command's manual`);
    process.exit(USAGE_EXIT);
  }
  LOG.quiet = flags.has("--quiet");
  LOG.verbose = flags.has("--verbose");
  return {
    input: positional[0] ?? "",
    inputs: positional,
    programArgs: programArgs && positional.length > 1 ? positional.slice(1) : [],
    flags,
    values,
    multiValues,
  };
}

/** Run a manifest step, turning its `ManifestError` into one clean exit-1 line. */
export function withManifestErrors<T>(body: () => T): T {
  try {
    return body();
  } catch (err) {
    if (err instanceof ManifestError) {
      console.error(`error: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}

/** Run a wasm-opt step, turning its `WasmOptError` into one clean exit-1 line. */
export function withWasmOptErrors<T>(body: () => T): T {
  try {
    return body();
  } catch (err) {
    if (err instanceof WasmOptError) {
      console.error(`error: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}

/** Run a component-embed step, turning its `ComponentError` into one clean exit-1 line. */
export function withComponentErrors<T>(body: () => T): T {
  try {
    return body();
  } catch (err) {
    if (err instanceof ComponentError) {
      console.error(`error: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}
