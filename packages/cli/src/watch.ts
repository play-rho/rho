/**
 * `rho watch` — the dev loop: recompile on every save, re-run with --run.
 *
 * The target resolves exactly once at start, by the same source-or-project
 * law `rho run` keeps (a failure there is the one nonzero exit a session
 * has), and then the command loops: build, report one line, watch the files
 * this build actually loaded, and rebuild when one of them changes. The
 * watched set is never a directory glob — it is the import closure the
 * compiler loaded (`project.modules`), plus every rho.toml governing the
 * build (the root manifest and each dependency project's own); the
 * toolchain's builtin std sources stay out of it, the way `rho package`
 * leaves them out of the archive — and a build that ended in error unions
 * the previous set rather than replacing it, so a file whose absence broke
 * the build stays watched until its fix lands. The watchers sit on the
 * smallest set of
 * directories covering the files (`fs.watch`, recursive — the project
 * directory itself is always one of them), and an event rebuilds only when
 * its path is in the set — and, since fs.watch delivers several events per
 * save, only when the file actually changed since the last build's snapshot
 * (mtime and size); until the first closure lands, every event under a
 * watched directory counts, so even a build that fails before anything loads
 * still sees the fix arrive. Events inside the debounce window coalesce into
 * one rebuild — an editor's save-all storm is one build — and a change that
 * lands while a build is running schedules exactly one trailing rebuild,
 * re-verified against the identities that build just adopted.
 *
 * With `--run` the program executes after every good build, as a detached
 * child running `rho run` with the same target: the child leads its own
 * process group, so the next change kills that whole group (SIGTERM,
 * escalating to SIGKILL after a grace) and the replacement starts only once
 * the corpse is confirmed — a long-running program never blocks the loop and
 * two runs never interleave their output. The run's stdout and stderr stream
 * live; a nonzero exit is one more line. A run killed for the next build
 * stays quiet — the next build line speaks for it.
 *
 * Ctrl-C (or SIGTERM) closes the watchers, kills any running child, prints
 * one summary line and exits 0. A compile failure is a line, not an exit —
 * watch stays up for the fix. The other nonzero exits are the fatal ones: a
 * target that does not resolve at start, or a watch that cannot observe (a
 * watched directory gone, the OS refusing another watcher) — a watch that
 * cannot see is not a watch.
 */

import { readFileSync, realpathSync, statSync, watch, type FSWatcher } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  compileProject,
  FunctionReuseCache,
  locateDiagnostic,
  offsetToLineCol,
  type EmitOptions,
  type ParsedModuleCache,
  type ParsedModuleEntry,
  type ProjectCompileResult,
  type ProjectModuleInfo,
  type ProjectOptions,
  type ProjectScope,
  CORE_BUILTINS_ENTRY,
  CORE_RAW_ENTRY,
} from "@play-rho/compiler";
import { dependencyUnitsFor, resolverWithStdCure } from "./embed.js";

/**
 * A fresh parsed-module supply for one watch session (see the session's
 * `parsedModules` field for the law): a map-backed `ParsedModuleCache`, the
 * plain shape the compiler's project loader reads — entries keyed by display
 * path, each validated against the exact source text it consumed before it
 * can serve.
 */
function watchParsedModules(): ParsedModuleCache {
  const entries = new Map<string, ParsedModuleEntry>();
  return {
    get: (path) => entries.get(path),
    put: (path, entry) => {
      // Bounded: a miss always parses fresh, so a clear costs time on the
      // next rebuild, never correctness.
      if (entries.size >= 512 && !entries.has(path)) entries.clear();
      entries.set(path, entry);
    },
  };
}
import {
  entryPath,
  findManifest,
  loadDependencyScopes,
  loadManifest,
  ManifestError,
  type BuildConfig,
  type DependencyScope,
  type Manifest,
} from "./manifest.js";

/** What the `watch` command handed over, after its own parse and resolution. */
export interface WatchTarget {
  /**
   * The watched thing as an absolute, filesystem-real path: the project
   * directory (the manifest may sit at or above it), or the single `.rho`
   * file. Empty string means the enclosing project of `cwd`.
   */
  input: string;
  /** `project` when a manifest governs the build, `file` for the single-file shape. */
  kind: "project" | "file";
  /** The working directory the session resolves and displays against. */
  cwd: string;
  /** `--run`: execute the program again after every good build. */
  run: boolean;
}

/** The `[build]` defaults, for a single-file watch running outside any manifest. */
const DEFAULT_BUILD: BuildConfig = { oom: "trap", fixedMemory: false };

/**
 * The `RHO_WATCH_DEBOUNCE_MS` override: a nonnegative integer in milliseconds,
 * or undefined when unset. A set-but-invalid value is refused — the message is
 * printed and the process exits 2 before anything is watched (a usage
 * refusal: the environment is part of the invocation) — the same strict law
 * the command flags keep, never a silent fall-back to the default window.
 */
function debounceOverride(): number | undefined {
  const raw = process.env.RHO_WATCH_DEBOUNCE_MS;
  if (raw === undefined) return undefined;
  if (!/^[0-9]+$/.test(raw)) {
    console.error(`error: RHO_WATCH_DEBOUNCE_MS must be a nonnegative integer (milliseconds), found '${raw}'`);
    process.exit(2);
  }
  return Math.max(0, parseInt(raw, 10));
}

/** A path's filesystem-real spelling, falling back to the resolved one when the file is gone. */
function realOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** A path for display: relative to `cwd` when that is shorter, absolute otherwise. */
function displayPath(cwd: string, path: string): string {
  const rel = relative(cwd, path);
  return rel.length > 0 && !rel.startsWith("..") ? rel : path;
}

/**
 * The disk resolver the watch compiles with: an import path as written,
 * resolved against the importing file's directory; a rooted spelling (a
 * scope or dependency root's joined display, absolute or `./`-prefixed)
 * reads as-is. The answer is LOCATED — the display is the resolved path the
 * host read, so one file answering under two candidate spellings (the
 * as-written climb and the scope root's join) is the one module it is. (The
 * same resolver `rho run` compiles with.)
 */
function diskResolver(cwd: string): NonNullable<ProjectOptions["resolve"]> {
  return (path, importingFile) => {
    const baseDir = dirname(resolve(importingFile === "<root>" ? cwd : importingFile));
    const rooted = isAbsolute(path) || path.startsWith("./");
    const candidate = rooted ? path : resolve(baseDir, path);
    try {
      return {
        source: readFileSync(candidate, "utf8"),
        display: candidate.split(sep).join("/"),
      };
    } catch {
      return null;
    }
  };
}

/**
 * The manifest's `[build]` section shaped as the compiler's emit options —
 * `cli.ts`'s resolveBuildOptions with nothing to override (watch takes no
 * build flags; the manifest's section alone shapes the module).
 */
function emitOptions(build: BuildConfig, hostTarget?: string): EmitOptions {
  return {
    oom: build.oom,
    ...(build.initialPages !== undefined ? { initialPages: build.initialPages } : {}),
    ...(build.fixedMemory ? { fixedMemory: true } : {}),
    ...(build.maxPages !== undefined ? { maxPages: build.maxPages } : {}),
    ...(build.stackBudget !== undefined
      ? { stackBudget: build.stackBudget === 0 ? false : build.stackBudget }
      : {}),
    ...(build.moduleName !== undefined ? { moduleName: build.moduleName } : {}),
    ...(build.features !== undefined ? { features: build.features } : {}),
    ...(build.debug !== undefined ? { debug: build.debug } : {}),
    ...(build.panic !== undefined ? { panic: build.panic } : {}),
    // The [host].target rides the watch build like every other command's
    // (the cfg(target(…)) arms select against it).
    ...(hostTarget !== undefined ? { target: hostTarget } : {}),
  };
}

/** A walked dependency scope into the compiler's realpath-spelled shape. */
function toCompilerScope(scope: DependencyScope): ProjectScope {
  return {
    dir: scope.dir.split(sep).join("/"),
    dependencies: scope.dependencies.map((dep) => ({
      name: dep.name,
      root: dep.root.split(sep).join("/"),
    })),
  };
}

/** The local wall-clock stamp every watch line opens with (`10:32:05`). */
function stamp(): string {
  const d = new Date();
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/** `${n} words`, pluralized the way the summary and the ok line spell it. */
function count(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** What one build produced, for the caller's one-line report. */
interface BuildOutcome {
  ok: boolean;
  /** The event line, timestamp included — the report IS this line. */
  line: string;
  /** The compile result, when a compile ran this build. */
  project: ProjectCompileResult | null;
}

/**
 * Run the watch session to its end: resolves only when the session finishes
 * (Ctrl-C, SIGTERM, or a fatal watch error), carrying the process exit code.
 */
export async function runWatch(target: WatchTarget, cliEntry: string): Promise<number> {
  // The override is read (and a bad one refused) before anything is watched,
  // so a mis-set RHO_WATCH_DEBOUNCE_MS is a clean exit-1 at start, the same
  // class as a target that does not resolve.
  const debounceWindow = debounceOverride() ?? 50;
  const show = (p: string): string => displayPath(target.cwd, p);

  /** The files whose change rebuilds: absolute, filesystem-real spellings. */
  const watchFiles = new Set<string>();
  /**
   * Each watched file's identity at the last build. fs.watch delivers more
   * than one event per save, sometimes well apart under load, so an event
   * whose file still matches the last build's snapshot is that save's tail,
   * never a new change.
   */
  const snapshots = new Map<string, { mtimeMs: number; size: number }>();
  /** One `fs.watch` per covering directory root. */
  const watchers = new Map<string, FSWatcher>();
  /** Whether a compile's closure has been adopted yet (until then, any event under a root counts). */
  let adopted = false;

  let builds = 0;
  let errors = 0;
  /** The manifest the last build resolved, when project mode has one in hand. */
  let manifest: Manifest | null = null;
  /**
   * The session's function-reuse cache (the compiler's incremental
   * lowering): rebuilds re-lower only the functions whose lowering inputs
   * moved — an edited function and its callers — and replay the rest,
   * verified. One cache per watch session; a fresh `rho watch` starts cold.
   */
  const reuse = new FunctionReuseCache();
  /**
   * The session's parsed-module supply (the compiler's `parsedModules`
   * option): every rebuild re-lexes and re-parses the import closure's
   * unchanged units — for a project importing std that is the largest
   * fixed slice of a rebuild — and the supply answers them from the last
   * build's parses. Each entry carries the exact source text it consumed
   * and the loader revalidates it against the text it serves, so an edited
   * file always parses fresh; the shared units parse once per session, not
   * once per save.
   */
  const parsedModules = watchParsedModules();

  let stopping = false;
  let building = false;
  let dirtyAgain = false;
  /** The files whose events landed mid-build, pending the fresh identities' verdict. */
  const dirtyDuringBuild = new Set<string>();
  let debounceTimer: NodeJS.Timeout | null = null;
  let resolveDone!: (code: number) => void;
  const done = new Promise<number>((res) => {
    resolveDone = res;
  });

  // The --run child: the live run, and a sequence number every exit handler
  // captures — a handler whose run was killed for the next one stays quiet.
  let current: ChildProcess | null = null;
  let runSeq = 0;

  /** The directory the session's own roots hang off. */
  const baseDir = (): string => {
    if (target.kind === "file") return dirname(target.input);
    if (manifest !== null) return manifest.dir;
    return target.input === "" ? target.cwd : target.input;
  };

  /**
   * The project directory itself, always watched recursively: saves outside
   * the current closure still land in a covered tree, and the manifest lives
   * here.
   */
  const projectRoot = (): string | null =>
    target.kind === "project" ? realOf(target.input === "" ? target.cwd : target.input) : null;

  /**
   * The directories to watch, each recursively: the project root, plus one
   * directory per watched file — with the nested ones dropped (a parent's
   * recursive watch already covers them), so an event never arrives twice.
   */
  function rootsFor(): string[] {
    const roots = new Set<string>();
    const root0 = projectRoot();
    if (root0 !== null) roots.add(root0);
    for (const file of watchFiles) roots.add(dirname(file));
    if (roots.size === 0) roots.add(baseDir());
    const sorted = [...roots].sort();
    const kept: string[] = [];
    for (const r of sorted) {
      if (!kept.some((k) => r === k || r.startsWith(k + sep))) kept.push(r);
    }
    return kept;
  }

  /** Open watchers for the roots the current set needs; close the rest. */
  function recomputeWatchers(): void {
    for (const [root, watcher] of watchers) {
      if (!rootsFor().includes(root)) {
        watcher.close();
        watchers.delete(root);
      }
    }
    for (const root of rootsFor()) {
      if (watchers.has(root)) continue;
      let watcher: FSWatcher;
      try {
        watcher = watch(root, { recursive: true }, (_eventType, filename) => onEvent(root, filename));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        fatal(`failed to watch '${show(root)}': ${msg}`);
        return;
      }
      watcher.on("error", (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        fatal(`watch failed on '${show(root)}': ${msg}`);
      });
      watchers.set(root, watcher);
    }
  }

  /** One filesystem event: rebuild when it names a participating file that changed on disk. */
  function onEvent(root: string, filename: string | null): void {
    if (stopping) return;
    if (!adopted || filename === null) {
      // Before the first closure lands, every event under a watched
      // directory counts (the fix must be seen even when nothing loaded
      // yet); an event the OS declined to name is one too.
      schedule(null);
      return;
    }
    const unresolved = resolve(root, filename);
    const real = realOf(unresolved);
    // Both spellings: a file deleted (or mid-rename) has no real path, and
    // its deletion must still reach the build that reports it.
    const key = watchFiles.has(real) ? real : watchFiles.has(unresolved) ? unresolved : null;
    if (key === null) return;
    if (building) {
      // The build already running will adopt the new identities; whether
      // this event still owes a rebuild is decided against them, after it.
      dirtyDuringBuild.add(key);
      dirtyAgain = true;
      return;
    }
    if (changedOnDisk(key)) schedule(key);
  }

  /**
   * Whether `path` differs from what the last build captured: a changed
   * mtime or size arms the debounce, a match is the tail of an
   * already-built save. Anything the snapshot cannot vouch for — a file it
   * never identified, one now deleted — counts as changed, and the build
   * that follows reports it.
   */
  function changedOnDisk(path: string): boolean {
    const known = snapshots.get(path);
    if (known === undefined) return true;
    let stats;
    try {
      stats = statSync(path);
    } catch {
      return true; // deleted: the rebuild is the report
    }
    return stats.mtimeMs !== known.mtimeMs || stats.size !== known.size;
  }

  /**
   * Mark dirty and arm the debounce. `origin` is the event's own file, when
   * it has one — kept so a storm of tails arriving mid-build can be
   * re-verified against the fresh snapshot instead of blindly rebuilding.
   */
  function schedule(origin: string | null): void {
    if (building) {
      if (origin !== null) dirtyDuringBuild.add(origin);
      dirtyAgain = true;
      return;
    }
    if (debounceTimer !== null) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void rebuild();
    }, debounceWindow);
  }

  async function rebuild(): Promise<void> {
    if (stopping) return;
    building = true;
    dirtyDuringBuild.clear();
    try {
      // The previous run dies before the new build reports: one program at a
      // time, and its exit never interleaves with the next build's line.
      await stopRun();
      if (stopping) return;
      const outcome = build();
      if (stopping) return;
      console.log(outcome.line);
      if (outcome.ok && target.run && outcome.project !== null) startRun();
    } catch (err) {
      fatal(`watch build failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    } finally {
      building = false;
    }
    if (dirtyAgain && !stopping) {
      dirtyAgain = false;
      // The trailing edge: an event that landed mid-build rebuilds only if
      // its file still differs from the identities that build adopted — the
      // tails of saves the build already covered stay quiet.
      const pending = [...dirtyDuringBuild].filter((key) => changedOnDisk(key));
      if (pending.length > 0) schedule(null);
    }
    dirtyDuringBuild.clear();
  }

  /**
   * One build: re-resolve what governs the target (the manifest every time
   * in project mode — rho.toml is watched, and its edits take effect on the
   * next build), compile, adopt this build's closure as the watch set, and
   * return the event line. A failure anywhere in the first half is an error
   * line and keeps the previous set; a compile that ran adopts what it
   * loaded, diagnostics or not. Never exits: a failed build is a line.
   */
  function build(): BuildOutcome {
    builds += 1;
    const started = performance.now();
    const failed = (message: string): BuildOutcome => {
      errors += 1;
      return { ok: false, line: `${stamp()} error — ${message}`, project: null };
    };

    if (target.kind === "project") {
      const found = findManifest(target.input === "" ? target.cwd : target.input);
      if (found === null) {
        manifest = null;
        return failed(
          target.input === ""
            ? "no rho.toml found in this directory or above — 'rho watch' works inside a rho project; 'rho init' scaffolds one"
            : `no rho.toml found in '${show(target.input)}' or above — 'rho watch' works on a rho project directory, and a project needs a rho.toml manifest; 'rho init' scaffolds one`,
        );
      }
      try {
        manifest = loadManifest(found);
      } catch (err) {
        if (err instanceof ManifestError) return failed(err.message);
        throw err;
      }
    }

    let compilePath: string;
    if (manifest !== null) {
      try {
        compilePath = realOf(entryPath(manifest));
      } catch (err) {
        if (err instanceof ManifestError) return failed(err.message);
        throw err;
      }
    } else {
      compilePath = target.input;
    }

    let source: string;
    try {
      source = readFileSync(compilePath, "utf8");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return failed(`failed to read '${show(compilePath)}': ${msg}`);
    }

    let scopes: ProjectScope[];
    let manifestPaths: string[];
    if (manifest !== null) {
      try {
        const walked = loadDependencyScopes(manifest);
        scopes = walked.map(toCompilerScope);
        manifestPaths = walked
          .map((scope) => scope.manifestPath)
          .filter((p): p is string => p !== null)
          .map(realOf);
      } catch (err) {
        if (err instanceof ManifestError) return failed(err.message);
        throw err;
      }
    } else {
      const dir = dirname(compilePath).split(sep).join("/");
      scopes = [{ dir, dependencies: [] }];
      manifestPaths = [];
    }
    // Installed material: its sources ride in every closure but never in
    // the watch set — installed packages are the project's declared
    // dependencies, not its dev loop (the same law `rho package` applies to
    // the archive). An authored path dependency stays watched.
    const stdRoots: string[] = [];
    for (const scope of scopes) {
      for (const dep of scope.dependencies) {
        if (dep.root.split("\\").join("/").includes("/node_modules/")) stdRoots.push(dep.root);
      }
    }

    const path = show(compilePath);
    const project = compileProject(source, {
      path,
      resolve: resolverWithStdCure(scopes, diskResolver(target.cwd)),
      build: emitOptions(manifest !== null ? manifest.build : DEFAULT_BUILD, manifest?.host.target),
      scopes,
      dependencyUnits: dependencyUnitsFor(scopes),
      reuse,
      parsedModules,
    });
    const ms = performance.now() - started;
    const result = project.result;
    adopt(manifestPaths, project.modules, stdRoots, !result.ok || result.wasm === undefined);
    if (stopping) return { ok: false, line: "", project: null };

    if (!result.ok || result.wasm === undefined) {
      errors += 1;
      const first = result.diagnostics.find((d) => d.severity === "error") ?? result.diagnostics[0];
      let where: string;
      if (first === undefined) {
        where = `${path}: failed to compile`;
      } else {
        const { module, local } = locateDiagnostic(first, project.modules);
        const label = module.base === 0 ? path : show(module.path);
        const loc = offsetToLineCol(module.source, local.start);
        const code = first.code !== undefined && first.code !== null ? `[${first.code}] ` : "";
        where = `${label}:${loc.line}:${loc.col}: ${code}${first.message}`;
      }
      return { ok: false, line: `${stamp()} error — ${where}`, project };
    }
    // A clean compile's surviving diagnostics are warnings; the ok line
    // counts them so a style trip is never silent.
    const warnings = result.diagnostics.length;
    const warnTail = warnings > 0 ? ` (${count(warnings, "warning")})` : "";
    return { ok: true, line: `${stamp()} ok — ${ms.toFixed(1)} ms${warnTail}`, project };
  }

  /**
   * Make `manifestPaths ∪ this compile's closure` the watch set. No compile
   * result, no adoption: the previous set stands, so a build that failed
   * before anything loaded still watches what fixed it last time. A compile
   * that ran but ENDED IN ERROR unions the previous set instead of
   * replacing it — its closure is whatever loaded before the failing load,
   * so a clean replace would shed the very file whose absence broke the
   * build (a deleted import, a rename mid-flight) and its recreation would
   * never rebuild; the fix must be seen. A clean compile's closure is the
   * honest set and replaces outright.
   */
  function adopt(
    manifestPaths: string[],
    modules: ProjectModuleInfo[],
    stdRoots: string[],
    errored: boolean,
  ): void {
    const underStd = (p: string): boolean =>
      stdRoots.some((root) => p === root || p.startsWith(root + sep));
    const next = new Set<string>(manifestPaths);
    for (const module of modules) {
      // core.builtins and the core/raw intrinsic module ride the compiler
      // embedded — no file backs either, and a phantom entry in the watch
      // set would watch a path that never changes.
      if (module.path === CORE_BUILTINS_ENTRY || module.path === CORE_RAW_ENTRY) continue;
      const abs = realOf(resolve(target.cwd, module.path));
      if (!underStd(abs)) next.add(abs);
    }
    if (errored) {
      for (const p of watchFiles) next.add(p);
    }
    watchFiles.clear();
    for (const p of next) watchFiles.add(p);
    snapshotAll();
    adopted = true;
    recomputeWatchers();
  }

  /** Record what every watched file looked like at this build. */
  function snapshotAll(): void {
    snapshots.clear();
    for (const file of watchFiles) {
      try {
        const stats = statSync(file);
        snapshots.set(file, { mtimeMs: stats.mtimeMs, size: stats.size });
      } catch {
        // Already gone: no identity to hold it to, so its next event —
        // recreation included — counts as changed.
      }
    }
  }

  /**
   * Spawn the program as a detached child running `rho run` on the same
   * target: the child leads its own process group (detached), so the
   * group-kill on the next change lands on it and everything it spawned, and
   * a terminal Ctrl-C reaches watch alone — watch owns the run's lifetime.
   * stdout and stderr are inherited, so the program's output streams live
   * into whatever watch's own streams are.
   */
  function startRun(): void {
    runSeq += 1;
    const id = runSeq;
    const child = spawn(
      process.execPath,
      target.input === "" ? [cliEntry, "run"] : [cliEntry, "run", target.input],
      {
        cwd: target.cwd,
        detached: true,
        stdio: "inherit",
      },
    );
    current = child;
    child.on("error", (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      fatal(`failed to run the program: ${msg}`);
    });
    child.on("exit", (code, signal) => {
      if (current === child) current = null;
      // A run killed for the next build (or for the shutdown) stays quiet:
      // the next build line — or the summary — speaks for it.
      if (stopping || id !== runSeq) return;
      if (signal !== null) console.log(`${stamp()} run ended on signal ${signal}`);
      else if (code !== null && code !== 0) console.log(`${stamp()} run exited ${code}`);
    });
  }

  /**
   * Kill the running child's whole process group — SIGTERM now, SIGKILL
   * after a grace — and wait for the exit, so a replacement run never
   * overlaps its predecessor's output. The victim's exit handler goes quiet
   * (its run number is retired): the next build line speaks for it.
   */
  async function stopRun(): Promise<void> {
    const child = current;
    if (child === null || child.pid === undefined) return;
    current = null;
    runSeq += 1;
    const pid = child.pid;
    const signalGroup = (sig: NodeJS.Signals): void => {
      try {
        process.kill(-pid, sig);
      } catch {
        // No such group (already gone, or a platform without group kills):
        // the child alone, then nothing more to do.
        try {
          child.kill(sig);
        } catch {
          // Already dead; the await below confirms it.
        }
      }
    };
    if (child.exitCode !== null || child.signalCode !== null) return;
    signalGroup("SIGTERM");
    await new Promise<void>((finished) => {
      const hard = setTimeout(() => signalGroup("SIGKILL"), 1000);
      child.once("exit", () => {
        clearTimeout(hard);
        finished();
      });
    });
  }

  /** The closing line: what was watched, how many builds ran, how many failed. */
  function summaryLine(): string {
    return `watched ${count(watchFiles.size, "file")}, ${count(builds, "build")}, ${count(errors, "error")}`;
  }

  /** The startup banner: the set's size, what it hangs under, whether saves re-run. */
  function banner(): string {
    const where =
      target.kind === "project" ? `under ${show(baseDir())}` : `from ${show(target.input)}`;
    const runNote = target.run ? " — re-running on save" : "";
    return `watching ${count(watchFiles.size, "file")} ${where}${runNote} (Ctrl-C to stop)`;
  }

  /** Leave the session: the run's group dies first, then the watchers, then the last line. */
  function finish(code: number, errorLine: string | null): void {
    if (stopping) {
      // An impatient second Ctrl-C: the first stop already told the run's
      // group to die — leave at once.
      process.exit(0);
    }
    stopping = true;
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    void (async () => {
      await stopRun();
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
      if (errorLine !== null) console.error(errorLine);
      else console.log(summaryLine());
      resolveDone(code);
    })();
  }

  /** A fatal watch failure: one error line and a nonzero exit. */
  function fatal(message: string): void {
    finish(1, `error: ${message}`);
  }

  process.on("SIGINT", () => finish(0, null));
  process.on("SIGTERM", () => finish(0, null));

  // Watchers open first: a save landing during the first build must not be
  // lost (it comes back as the trailing rebuild). Then the opening build and
  // its report, then the loop runs on events.
  recomputeWatchers();
  const first = build();
  if (!stopping) {
    console.log(banner());
    console.log(first.line);
    if (first.ok && target.run && first.project !== null) startRun();
  }
  return await done;
}
