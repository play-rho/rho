/**
 * The wasm engine parity sweep: rho's execution policy names the external
 * `wasmtime` engine the reference runtime, and the language promises
 * deterministic execution — so every module the real pipeline builds must
 * behave bit-for-bit identically under Node's built-in WebAssembly engine
 * and under `wasmtime run`. This module is both the harness the fast leg
 * (tools/wasmparity.test.mjs) drives over a representative subset and the
 * full-sweep runner over the whole corpus:
 *
 *   node tools/wasmparity.mjs            # the whole corpus
 *   node tools/wasmparity.mjs <filter>   # one probe-name substring, the way
 *                                        # claimcheck.mjs filters (the unfiltered
 *                                        # run is the gate: RED must stay 0)
 *
 * The corpus is every program the repo's own legs already exercise:
 * `examples/*.rho`, every `examples/projects/*` entry compiled through its
 * manifest (plus each project's own `src/*.test.rho` suites), the std
 * drivers under `std/tests/*.rho`, and the language pin programs under
 * `tests/` — since the corpuswiden wave not just `tests/examples`,
 * `tests/language`, `tests/std-docs` and the ndarray suites but also the
 * tensors, kernels and syntax suites and the core-builtins pin suite in
 * its concat shape (the widening that carries the language surface the
 * differential gate's corpus never had when the batch gate's speed-level
 * tensors miscompile slipped past it; the tensors group seeds its
 * committed fixtures into both engines' preopen roots). Each
 * program compiles ONCE through the real pipeline (the same compile shapes
 * `tools/examples.test.mjs` and `tools/claimcheck.mjs` use), then runs under
 * both engines.
 *
 * The Node leg is `rho run`'s own engine path (packages/cli/src/wasi.ts's
 * byte-exact WASI shim, stdin at end-of-input, the built-in `rho_clock`
 * clock bound exactly as every `rho run` binds it, `main()` called directly
 * the way `rho run` calls it). The wasmtime leg mirrors the CLI's
 * `runWithWasmtime` faithfully: `wasmtime run <module.wasm>`, no linker
 * flags (the modules the toolchain builds import only standard WASI), stdin
 * at end-of-input, both output streams captured.
 *
 * The oracle is bytes and exit codes, never wall-clock:
 *
 *   - a clean run: main()'s status (the low byte, exactly what the module's
 *     `_start` wrapper hands `proc_exit`) and the stdout AND stderr bytes
 *     must be equal under both engines;
 *   - a trapped run: the in-process engine reports the trap as an exception
 *     while wasmtime exits nonzero with its own crash report — the honest
 *     agreement is "both engines failed the run", so the status comparison
 *     relaxes to nonzero-under-wasmtime and stderr degrades to a class
 *     (the crash text is wasmtime's shape, not the module's); the stdout
 *     written BEFORE the failure must still match bit-for-bit;
 *   - a program whose main returns a status outside wasmtime's accepted
 *     window: the spec promises the low byte (0..255) as the process status,
 *     but wasmtime 40 refuses `proc_exit` codes outside [0..126) with its
 *     own refusal and status 1. The computed value, stdout and stderr still
 *     agree bit-for-bit — only the OS status channel is refused, loudly —
 *     so the sweep reports such programs as `status-refused` (their own
 *     tally and tag, never green, never a silent pass), and the boundary
 *     itself is pinned by the fast leg (tools/wasmparity.test.mjs) so a
 *     wasmtime that starts accepting 126..255 flips the pin into a real
 *     full-parity check;
 *   - a program whose module imports the host clock (`rho_clock`) or the
 *     oom hook (`rho.oom`) cannot run under wasmtime at all — `rho run
 *     --wasmtime` refuses both up front — so the sweep classifies them
 *     out of the wasmtime leg (excluded, reported, never counted green);
 *   - the Node leg runs every program twice: two in-process runs that
 *     disagree are nondeterministic on their own terms and say so (a
 *     determinism claim, not an engine-parity verdict).
 *
 * `__rho_live_objects()` is observable only in-process (wasmtime does not
 * hand linear memory back after `_start` ends), so the live count rides
 * the Node leg's result as information, not as a parity oracle — the
 * leak-free law is pinned by `tools/examples.test.mjs` and the drivers.
 *
 * Every divergence prints the program label, the drift kind (stdout drift,
 * status drift, one engine failing where the other succeeded) and the
 * first differing byte offset, then the sweep exits 1. The tally line is
 * the gate.
 */

import { spawnSync } from "node:child_process";
import { repoDependencyTable } from "./package-catalog.mjs";
import { diskResolver as sharedDiskResolver } from "./import-resolver.mjs";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compile, compileProject, rhoClockImports } from "../packages/compiler/dist/src/index.js";
import { entryPath, loadDependencyScopes, loadManifest } from "../packages/cli/dist/manifest.js";
import { wasiByteImports } from "../packages/cli/dist/wasi.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const STD_DIR = join(ROOT, "packages", "std", "src");

/**
 * The bytes an fs-tier program's `input.txt` carries — the same seed
 * `tools/examples.test.mjs` writes for the file tools (cat, wc, grep), so
 * both harnesses judge identical work.
 */
export const EXAMPLE_FS_INPUT = "rho is a WebAssembly-first programming language.\nplain text below.\n";

/**
 * Whether the module's preview1 imports reach past the streams tier: any
 * `wasi_snapshot_preview1` function besides fd_read/fd_write (stdio) and
 * proc_exit (the exit relay every module imports) is the fs tier (std/fs's
 * path and file functions — the tier `rho run --wasmtime` preopens a root
 * for and the in-process shim binds a root for, each seeded the same way).
 */
export function importsFsTier(mod) {
  const names = new Set(
    WebAssembly.Module.imports(mod)
      .filter((imp) => imp.module === "wasi_snapshot_preview1" && imp.kind === "function")
      .map((imp) => imp.name),
  );
  for (const base of ["fd_read", "fd_write", "proc_exit"]) names.delete(base);
  return names.size > 0;
}

/**
 * The engine leg `rho run` runs on, mirrored in-process: the CLI's
 * byte-exact WASI shim, stdin at end-of-input (an empty pipe), the built-in
 * clock group bound beside the shims exactly as `rho run` merges it, and
 * `main()` called directly. An fs-tier module's import set binds a shim
 * over a fresh temp root seeded with `input.txt` (removed when the leg
 * ends) — the same root `rho run` passes the shim for a std/fs program. A
 * run ends when `main` returns (status = the low byte of its result), when
 * the host's `_start`-style exit relay fires (`RhoExit`), or when the
 * module traps (`WebAssembly.RuntimeError` — the failure class the
 * wasmtime leg compares against). Exported so the fast leg's boundary pins
 * can quote each engine's raw answer.
 */
export { nodeLeg };
async function nodeLeg(wasm, fsSeed = undefined) {
  const stdout = [];
  const stderr = [];
  let fsDir = null;
  if (importsFsTier(new WebAssembly.Module(wasm))) {
    fsDir = mkdtempSync(join(tmpdir(), "rho-wasmparity-fs-"));
    writeFileSync(join(fsDir, "input.txt"), EXAMPLE_FS_INPUT, "utf8");
    // A corpus entry's fs seed: the committed fixtures a suite reads
    // through its preopen root (`rho test tests/tensors` spells the same
    // root), copied beside input.txt so the in-process leg sees exactly
    // what the wasmtime leg sees. The program's own writes land in this
    // temp root, never in the tree.
    if (fsSeed !== undefined) cpSync(fsSeed, fsDir, { recursive: true });
  }
  try {
    const host = wasiByteImports(
      (bytes, fd) => {
        (fd === 2 ? stderr : stdout).push(bytes);
      },
      // End-of-input source: the same empty stdin the wasmtime leg sees.
      () => null,
      fsDir === null ? undefined : { root: fsDir },
    );
    const imports = { ...rhoClockImports(), ...host.imports };
    let instance;
    try {
      ({ instance } = await WebAssembly.instantiate(wasm.slice(), imports));
    } catch (err) {
      // A module whose import set no bound shim serves (a tier or group the
      // leg cannot bind) is a named failure of THIS leg — never a dead
      // sweep: the verdict machinery below compares the two engines'
      // failures, and a crash here would kill the whole run instead.
      return {
        ended: "error",
        status: 1,
        error: String(err.message ?? err).slice(0, 200),
        stdout: concat(stdout),
        stderr: concat(stderr),
        live: undefined,
      };
    }
    host.attach(instance);
    const liveExport = instance.exports["__rho_live_objects"];
    const live = typeof liveExport === "function" ? liveExport() : undefined;
    const main = instance.exports["main"];
    if (typeof main !== "function") {
      return { ended: "no-main", status: 1, stdout: concat(stdout), stderr: concat(stderr), live };
    }
    let ret;
    try {
      ret = main();
    } catch (err) {
      const ended = err instanceof WebAssembly.RuntimeError ? "trap" : "error";
      return {
        ended,
        status: 1,
        error: String(err.message ?? err).slice(0, 200),
        stdout: concat(stdout),
        stderr: concat(stderr),
        live,
      };
    }
    // The status relay: i32 and i64 results truncated to the low byte, the
    // way `_start` hands them to `proc_exit`; 0 for a unit main.
    const status =
      typeof ret === "number" ? ret & 255 : typeof ret === "bigint" ? Number(ret & 255n) : 0;
    return { ended: "returned", status, stdout: concat(stdout), stderr: concat(stderr), live };
  } finally {
    if (fsDir !== null) rmSync(fsDir, { recursive: true, force: true });
  }
}

/** `rho run --wasmtime`'s engine, mirrored: `wasmtime run` on the module bytes. Exported for the fast leg's boundary pins. */
export { wasmtimeLeg };
function wasmtimeLeg(wasm, bin, fsSeed = undefined) {
  const dir = mkdtempSync(join(tmpdir(), "rho-wasmparity-"));
  const wasmPath = join(dir, "module.wasm");
  // An fs-tier module preopens a root of its own — the same law the CLI's
  // runWithWasmtime keeps (`--dir` on the root the paths resolve against) —
  // seeded with the same input.txt the in-process leg writes, plus a
  // corpus entry's fs seed when one is named (a suite's committed fixtures,
  // copied beside input.txt so both legs see exactly the same root). The
  // root is a SECOND temp dir, the module file never inside it: the
  // program's listDir and friends must see exactly the files both legs
  // seed, never the module binary the wasmtime leg happens to carry.
  let spawnArgs = ["run"];
  let fsDir = null;
  if (importsFsTier(new WebAssembly.Module(wasm))) {
    fsDir = mkdtempSync(join(tmpdir(), "rho-wasmparity-fs-"));
    writeFileSync(join(fsDir, "input.txt"), EXAMPLE_FS_INPUT, "utf8");
    if (fsSeed !== undefined) cpSync(fsSeed, fsDir, { recursive: true });
    spawnArgs = ["run", "--dir", fsDir];
  }
  try {
    writeFileSync(wasmPath, wasm);
    // No linker flags, stdin ignored (end-of-input), both output streams
    // captured — the contract packages/cli's runWithWasmtime documents.
    const proc = spawnSync(bin, [...spawnArgs, wasmPath], {
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 256 * 1024 * 1024,
    });
    if (proc.error !== undefined && proc.error !== null) {
      return { spawnError: proc.error.message, status: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
    }
    return { spawnError: null, status: proc.status ?? 1, stdout: proc.stdout ?? Buffer.alloc(0), stderr: proc.stderr ?? Buffer.alloc(0) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    if (fsDir !== null) rmSync(fsDir, { recursive: true, force: true });
  }
}

function concat(chunks) {
  return Buffer.concat(chunks);
}

/**
 * Which engine(s) can run this module: the same classification `rho run
 * --wasmtime` applies before it spawns (the oom hook first, then the host
 * clock — a plain WASI engine links neither), plus the extern catch-all.
 * Only `eligible` modules reach the two legs.
 */
export function engineClass(wasm) {
  const mod = new WebAssembly.Module(wasm);
  const foreign = WebAssembly.Module.imports(mod).filter(
    (imp) => imp.kind === "function" && imp.module !== "wasi_snapshot_preview1",
  );
  if (foreign.some((imp) => imp.module === "rho")) return "oom-hook";
  if (foreign.some((imp) => imp.module === "rho_clock")) return "host-clock";
  if (foreign.length > 0) return "extern";
  return "eligible";
}

/** The wasmtime binary, or undefined when none answers. `RHO_WASMTIME` names one explicitly. */
export function findWasmtime() {
  const named = process.env.RHO_WASMTIME;
  if (named !== undefined && named !== "") {
    const probe = spawnSync(named, ["--version"], { stdio: "ignore" });
    return probe.error === undefined && probe.status === 0 ? named : undefined;
  }
  const probe = spawnSync("wasmtime", ["--version"], { stdio: "ignore" });
  return probe.error === undefined && probe.status === 0 ? "wasmtime" : undefined;
}

/** First index where the two buffers differ, or -1 when they are equal. */
function firstDiff(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return i;
  }
  return a.length === b.length ? -1 : n;
}

/** A short printable head for a divergence report. */
function head(buf, at = 0) {
  return JSON.stringify(buf.toString("utf8", at, at + 100));
}

/**
 * One program through both engines. Returns the verdict:
 *
 *   ok              — statuses, stdout and stderr agree bit-for-bit
 *   ok-trap         — both engines failed the run; pre-trap stdout agrees
 *   status-refused  — wasmtime refused the status relay (main's low-byte
 *                     status outside its accepted [0..126) window); the
 *                     value, stdout and stderr agree, the status channel
 *                     is the engine's documented refusal
   *   host-clock      — excluded: the module imports the host clock
   *   oom-hook        — excluded: the module imports the oom hook
   *   extern          — excluded: the module declares other host externs
   *   lib-unit        — excluded: the unit defines no main (a library;
   *                     compile parity only)
 *   nondeterministic — the Node leg disagreed with itself; no wasmtime verdict
 *   compile-error   — the program did not compile (a sweep or corpus problem)
 *   divergence      — an engine parity failure; `kind` names the drift
 *
 * `detail` carries the human-readable evidence for everything but `ok`.
 */
export async function parityEntry(entry, bin) {
  const compiled = entry.compile();
  if (!compiled.ok) {
    return {
      label: entry.label,
      class: "compile-error",
      detail: compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n").slice(0, 400),
    };
  }
  const wasm = compiled.wasm;
  const cls = engineClass(wasm);
  if (cls !== "eligible") {
    return { label: entry.label, class: cls, detail: "excluded — rho run --wasmtime refuses this import set too" };
  }
  // The determinism guard: the Node leg twice, bytes and status. A program
  // that disagrees with ITSELF has no parity verdict to give.
  const n1 = await nodeLeg(wasm, entry.fsSeed);
  if (n1.ended === "no-main") {
    // A library unit: no `main` export, so there is no program to run under
    // either engine (in-process refuses, wasmtime's _start-less module is a
    // no-op exit 0). The unit still paid its compile leg above — compile
    // parity is the reason it is in the corpus at all — but a run verdict
    // would compare a refusal to a no-op, so it is excluded like the host
    // groups the engines cannot share.
    return {
      label: entry.label,
      class: "lib-unit",
      detail: "excluded — the unit defines no main; it is a library (compile parity only)",
    };
  }
  const n2 = await nodeLeg(wasm, entry.fsSeed);
  const selfDiff =
    firstDiff(n1.stdout, n2.stdout) >= 0 ||
    firstDiff(n1.stderr, n2.stderr) >= 0 ||
    n1.status !== n2.status ||
    n1.ended !== n2.ended;
  if (selfDiff) {
    return {
      label: entry.label,
      class: "nondeterministic",
      detail: `two in-process runs disagree (status ${n1.status} vs ${n2.status}, ended ${n1.ended} vs ${n2.ended})`,
      node: n1,
    };
  }
  const w = wasmtimeLeg(wasm, bin, entry.fsSeed);
  if (w.spawnError !== null) {
    return {
      label: entry.label,
      class: "divergence",
      kind: "spawn-failure",
      node: n1,
      wasmtime: w,
      detail: `wasmtime could not run: ${w.spawnError}`,
    };
  }
  if (n1.ended === "trap" || n1.ended === "error") {
    // Both engines must fail the run; the stdout written before the failure
    // must agree bit-for-bit. wasmtime's stderr is its own crash report, so
    // it is class-checked (nonempty) rather than byte-compared.
    if (w.status === 0) {
      return {
        label: entry.label,
        class: "divergence",
        kind: "trap-vs-ok",
        node: n1,
        wasmtime: w,
        detail: `the in-process engine failed the run (${n1.ended}: ${n1.error ?? "?"}) but wasmtime exited 0`,
      };
    }
    const at = firstDiff(n1.stdout, w.stdout);
    if (at >= 0) {
      return {
        label: entry.label,
        class: "divergence",
        kind: "stdout-drift",
        node: n1,
        wasmtime: w,
        detail: `pre-trap stdout differs at byte ${at}: node ${head(n1.stdout, at)} vs wasmtime ${head(w.stdout, at)}`,
      };
    }
    return {
      label: entry.label,
      class: "ok-trap",
      detail: `both engines failed the run (${n1.ended}${n1.error ? `: ${n1.error}` : ""}); wasmtime status ${w.status}, pre-trap stdout agrees (${n1.stdout.length} bytes)`,
    };
  }
  // A clean run (a returned main, or the exit relay): status and both output
  // streams must match bit-for-bit, and wasmtime must have printed nothing
  // of its own (a clean wasmtime run is silent on stderr) — except the one
  // documented refusal: wasmtime 40 rejects `proc_exit` codes outside
  // [0..126), and the spec's status relay is the full low byte (0..255).
  // When wasmtime's refusal text names exactly that policy, sits strictly
  // AFTER the module's own agreeing stderr bytes, and the in-process status
  // is exactly the value outside its window, the engines agree on everything
  // the program DID; the boundary is pinned by the fast leg, and a wasmtime
  // that widens the window turns these verdicts into full parity checks.
  const refusedSuffix =
    w.stderr.length > n1.stderr.length &&
    w.stderr.subarray(0, n1.stderr.length).equals(n1.stderr) &&
    w.stderr.includes("invalid exit status outside of [0..126)", n1.stderr.length);
  if (refusedSuffix && n1.status > 125) {
    return {
      label: entry.label,
      class: "status-refused",
      detail: `wasmtime refused the status relay: main's status ${n1.status} is outside its accepted [0..126) window (stdout ${n1.stdout.length}B and stderr ${n1.stderr.length}B agree)`,
      node: n1,
      wasmtime: w,
    };
  }
  const outAt = firstDiff(n1.stdout, w.stdout);
  if (outAt >= 0) {
    return {
      label: entry.label,
      class: "divergence",
      kind: "stdout-drift",
      node: n1,
      wasmtime: w,
      detail: `stdout differs at byte ${outAt} (node ${n1.stdout.length}B, wasmtime ${w.stdout.length}B): node ${head(n1.stdout, outAt)} vs wasmtime ${head(w.stdout, outAt)}`,
    };
  }
  const errAt = firstDiff(n1.stderr, w.stderr);
  if (errAt >= 0) {
    return {
      label: entry.label,
      class: "divergence",
      kind: "stderr-drift",
      node: n1,
      wasmtime: w,
      detail: `stderr differs at byte ${errAt} (node ${n1.stderr.length}B, wasmtime ${w.stderr.length}B): node ${head(n1.stderr, errAt)} vs wasmtime ${head(w.stderr, errAt)}`,
    };
  }
  if (n1.status !== w.status) {
    return {
      label: entry.label,
      class: "divergence",
      kind: "status-drift",
      node: n1,
      wasmtime: w,
      detail: `exit status ${n1.status} in-process vs ${w.status} under wasmtime (stdout agrees, ${n1.stdout.length} bytes)`,
    };
  }
  return {
    label: entry.label,
    class: "ok",
    detail: `status ${w.status}, stdout ${w.stdout.length}B, stderr ${w.stderr.length}B agree`,
    node: n1,
    wasmtime: w,
  };
}

// ---------------------------------------------------------------------------
// The corpus: every program the repo's own legs exercise, each as a lazy
// compile thunk so the fast leg pays only for its subset.
// ---------------------------------------------------------------------------

/**
 * A synthetic corpus entry for a source string the fast leg pins directly
 * (the engine boundary pins): compiled in the CLI's single-file shape.
 */
export function inlineProgram(label, source) {
  return {
    label,
    compile() {
      const compiled = compileProject(source, {
        path: join(ROOT, "tools", ".wasmparity-inline.rho"),
        resolve: diskResolver(),
        scopes: builtinStdScope(ROOT),
      });
      return { ok: compiled.result.ok === true, wasm: compiled.result.wasm, diagnostics: compiled.result.diagnostics ?? [] };
    },
  };
}

/**
 * The disk resolver the CLI compiles with — the shared one (both module
 * shapes answer: a directory module's whole tree, sub-modules included).
 */
const diskResolver = sharedDiskResolver;

/** The builtin `std` scope every standalone compile gets, exactly as the CLI registers it. */
function builtinStdScope(dir) {
  // The whole repo table: the builtin std plus every @rho-libs package.
  return [{ dir, dependencies: repoDependencyTable() }];
}

/** A standalone program: one file, the CLI's single-file compile shape.
 * `fsSeed` optionally names a directory of committed files the run legs
 * copy beside their seeded input.txt (the fixtures a suite reads through
 * its preopen root — `rho test` spells the same root). */
function standalone(label, file, fsSeed = undefined) {
  return {
    label,
    ...(fsSeed !== undefined ? { fsSeed } : {}),
    compile() {
      const source = readFileSync(file, "utf8");
      const compiled = compileProject(source, {
        path: file,
        resolve: diskResolver(),
        scopes: builtinStdScope(dirname(file)),
      });
      return { ok: compiled.result.ok === true, wasm: compiled.result.wasm, diagnostics: compiled.result.diagnostics ?? [] };
    },
  };
}

/**
 * A program compiled through a project manifest: the entry, or one of the
 * project's own `src/*.test.rho` suites — the shape `rho run`/`rho test`
 * build inside the project directory.
 */
function projectProgram(label, file, scopes) {
  return {
    label,
    compile() {
      const source = readFileSync(file, "utf8");
      const compiled = compileProject(source, {
        path: file,
        resolve: diskResolver(),
        scopes,
      });
      return {
        ok: compiled.result.ok === true,
        wasm: compiled.result.wasm,
        diagnostics: compiled.result.diagnostics ?? [],
      };
    },
  };
}

/**
 * One `examples/projects/*` project, loaded and validated the way the CLI
 * loads it (the manifest parsed, its dependency graph walked, the builtin
 * `std` dependency added to the root scope unless the manifest declares one).
 * Returns every program the project contributes: its entry and its own
 * test suites.
 */
function projectPrograms(manifestPath) {
  const dir = dirname(manifestPath);
  const display = (p) => p.split(sep).join("/");
  const manifest = loadManifest(manifestPath);
  const entry = entryPath(manifest);
  const scopes = loadDependencyScopes(manifest).map((scope) => ({
    dir: display(scope.dir),
    dependencies: scope.dependencies.map((dep) => ({ name: dep.name, root: display(dep.root) })),
  }));
  if (!scopes[0].dependencies.some((dep) => dep.name === "std")) {
    scopes[0].dependencies.push(...repoDependencyTable());
  }
  const rel = (p) => relative(ROOT, p).split(sep).join("/");
  const programs = [projectProgram(`${rel(entry)} (manifest entry)`, entry, scopes)];
  // The project's own test suites, compiled with the project's manifest
  // exactly the way `rho test` inside the project directory builds them.
  const srcDir = join(dir, "src");
  if (existsSync(srcDir)) {
    for (const name of readdirSync(srcDir).sort()) {
      if (name.endsWith(".test.rho")) {
        const file = join(srcDir, name);
        if (statSync(file).isFile()) {
          programs.push(projectProgram(rel(file), file, scopes));
        }
      }
    }
  }
  return programs;
}

/** Every `*.rho` file under `root`, recursively, sorted — the tests/ walker. */
function rhoFiles(root) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "target") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".rho")) found.push(full);
    }
  };
  walk(root);
  return found.sort();
}

/**
 * The whole parity corpus, lazily compiled. Order is stable: examples, then
 * example projects (entries and their suites), then the std drivers, then
 * the tests/ programs — the four recursive groups the sweep has always
 * carried, then the corpuswiden groups (tensors, kernels, syntax, each
 * top-level only) and the core-builtins concat pin.
 */
export function collectCorpus() {
  const programs = [];
  const examplesDir = join(ROOT, "examples");
  for (const name of readdirSync(examplesDir).sort()) {
    if (name.endsWith(".rho")) {
      const file = join(examplesDir, name);
      if (statSync(file).isFile()) programs.push(standalone(`examples/${name}`, file));
    }
  }
  const projectsDir = join(ROOT, "examples", "projects");
  if (existsSync(projectsDir)) {
    for (const entry of readdirSync(projectsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      const manifestPath = join(projectsDir, entry.name, "rho.toml");
      if (statSync(manifestPath, { throwIfNoEntry: false })?.isFile() === true) {
        programs.push(...projectPrograms(manifestPath));
      }
    }
  }
  const stdTestsDir = join(ROOT, "packages", "std", "tests");
  for (const name of readdirSync(stdTestsDir).sort()) {
    if (name.endsWith(".rho")) {
      // The std drivers import their units dependency-routed (std/json) —
      // and the seam drivers (fs_api) climb relatively ("../fs"), which the
      // raw-vocabulary law resolves only inside the std root's own scope —
      // so the compile carries the repo dependency table, the shape the
      // std-tests-io leg and claimcheck's PROJECT probes use.
      const file = join(stdTestsDir, name);
      programs.push({
        label: `std/tests/${name}`,
        compile() {
          const compiled = compileProject(readFileSync(file, "utf8"), {
            path: file,
            scopes: builtinStdScope(stdTestsDir),
            resolve: diskResolver(),
          });
          return {
            ok: compiled.result.ok === true,
            wasm: compiled.result.wasm,
            diagnostics: compiled.result.diagnostics ?? [],
          };
        },
      });
    }
  }
  for (const group of ["examples", "language", "std-docs", "ndarray"]) {
    const dir = join(ROOT, "tests", group);
    if (!existsSync(dir)) continue;
    for (const file of rhoFiles(dir)) {
      programs.push(standalone(relative(ROOT, file).split(sep).join("/"), file));
    }
  }
  // The corpuswiden groups: the tests/ tree's remaining suite shapes — the
  // tensors, kernels and syntax suites, enumerated TOP-LEVEL only (the same
  // law the differential gate's corpus spells for the same groups). The
  // subdirectory sources the syntax group carries (tests/syntax/dirunit,
  // tests/syntax/modules) are library modules their top-level programs
  // import — they ride every sweep through those importers' compiles, never
  // as standalone rows. The tensors group names its own directory as the
  // run legs' fs seed: its committed fixtures ride the preopen root both
  // engines see (`rho test tests/tensors` spells the same root), so the
  // recorded face is the real computation, never a fixtures-absent skip.
  for (const group of ["tensors", "kernels", "syntax"]) {
    const dir = join(ROOT, "tests", group);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) {
      const file = join(dir, name);
      if (!name.endsWith(".rho") || !statSync(file).isFile()) continue;
      // golden.test.rho stays out, named: the golden-bytes verification
      // suite TRAPS at the default (speed) compile on this tree — a
      // deterministic raw out-of-bounds trap on BOTH engines' compiles of
      // the same module, with no trap record written. That is the live
      // speed-pass miscompile the batch gate's tensors leg found (the bug
      // the goldsplice lane owns the cure for); this sweep compiles at the
      // default level only, so the row's only face here is the miscompile's
      // own — both engines failing identically would green-light it forever.
      // The row joins beside that cure's landing, exactly as the
      // differential gate's corpus names.
      if (group === "tensors" && name === "golden.test.rho") continue;
      programs.push(standalone(`tests/${group}/${name}`, file, group === "tensors" ? dir : undefined));
    }
  }
  // The core-builtins pin suite in its concat shape (tools/core-builtins
  // .test.mjs's lawful compile): the suite file alone refuses (E0224 — its
  // checks call the module's functions), so the corpus carries the module
  // source with the suite appended — one namespace, no std dependency and
  // no manifest. Whatever import face the concat carries, the sweep names
  // it (an extern group the plain WASI engines cannot share is the named
  // exclusion class, never a silent green).
  {
    const modPath = join(ROOT, "packages", "core", "builtins", "mod.rho");
    const suitePath = join(ROOT, "tests", "core-builtins", "core-builtins.test.rho");
    programs.push({
      label: "tests/core-builtins/core-builtins.test.rho (concat)",
      compile() {
        const concat = `${readFileSync(modPath, "utf8")}\n${readFileSync(suitePath, "utf8")}`;
        const compiled = compileProject(concat, { path: "packages/core/builtins/mod.rho" });
        return { ok: compiled.result.ok === true, wasm: compiled.result.wasm, diagnostics: compiled.result.diagnostics ?? [] };
      },
    });
  }
  return programs;
}

// ---------------------------------------------------------------------------
// The full sweep.
// ---------------------------------------------------------------------------

const EXCLUDED = new Set(["host-clock", "oom-hook", "extern", "lib-unit"]);

/**
 * Run the sweep over `programs`, calling `onResult` per program. Returns the
 * tally: compared-green (ok + ok-trap), the status-refused boundary count,
 * excluded, nondeterministic, compile errors and divergences, with the
 * divergence kinds broken out.
 */
export async function runSweep(programs, bin, onResult = undefined) {
  const tally = {
    total: programs.length,
    ok: 0,
    okTrap: 0,
    statusRefused: 0,
    excluded: 0,
    nondeterministic: 0,
    compileError: 0,
    diverged: 0,
  };
  const kinds = {};
  const excludedKinds = {};
  for (const entry of programs) {
    const verdict = await parityEntry(entry, bin);
    if (verdict.class === "ok") tally.ok++;
    else if (verdict.class === "ok-trap") tally.okTrap++;
    else if (verdict.class === "status-refused") tally.statusRefused++;
    else if (EXCLUDED.has(verdict.class)) {
      tally.excluded++;
      excludedKinds[verdict.class] = (excludedKinds[verdict.class] ?? 0) + 1;
    } else if (verdict.class === "nondeterministic") tally.nondeterministic++;
    else if (verdict.class === "compile-error") tally.compileError++;
    else {
      tally.diverged++;
      kinds[verdict.kind] = (kinds[verdict.kind] ?? 0) + 1;
    }
    onResult?.(verdict);
  }
  return { tally, kinds, excludedKinds };
}

/** The sweep's own main: the whole corpus, a per-divergence report, the gate. */
export async function sweepMain(argv) {
  const filter = argv[2];
  const bin = findWasmtime();
  if (bin === undefined) {
    console.error("error: no wasmtime binary found (set RHO_WASMTIME) — the parity sweep is pointless without the reference engine");
    process.exit(1);
  }
  const version = spawnSync(bin, ["--version"], { encoding: "utf8" }).stdout.trim();
  const all = collectCorpus();
  const programs = filter ? all.filter((p) => p.label.includes(filter)) : all;
  console.log(`wasm parity sweep — ${bin} (${version}), ${programs.length} of ${all.length} corpus programs${filter ? ` (filter '${filter}')` : ""}`);
  const started = Date.now();
  const { tally, kinds, excludedKinds } = await runSweep(programs, bin, (verdict) => {
    if (verdict.class === "ok") return; // the tally line speaks for the green
    const tag =
      verdict.class === "divergence"
        ? "RED"
        : verdict.class === "compile-error"
          ? "COMPILE"
          : verdict.class === "nondeterministic"
            ? "NONDET"
            : verdict.class === "status-refused"
              ? "REFUSED"
              : "SKIP";
    console.log(`${tag} ${verdict.label} [${verdict.class}${verdict.kind ? `/${verdict.kind}` : ""}] ${verdict.detail}`);
  });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `wasmparity: ${tally.total} programs — ${tally.ok} parity ok, ${tally.okTrap} failed-under-both (pre-failure stdout agrees), ` +
      `${tally.statusRefused} status-refused (wasmtime's [0..126) window), ` +
      `${tally.excluded} excluded (${Object.entries(excludedKinds).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}), ` +
      `${tally.nondeterministic} nondeterministic, ${tally.compileError} compile errors, ${tally.diverged} divergences ` +
      `${Object.keys(kinds).length > 0 ? `(${Object.entries(kinds).map(([k, v]) => `${k} ${v}`).join(", ")})` : ""} — ${seconds}s`,
  );
  process.exit(tally.diverged + tally.compileError > 0 ? 1 : 0);
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? "")).href) {
  await sweepMain(process.argv);
}
