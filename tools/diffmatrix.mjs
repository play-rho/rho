/**
 * The optimizer's differential corpus matrix (the diffmatrix lane): the
 * acceptance law says the differential corpus is IDENTICAL in observable
 * results across every build configuration — the opt levels `none`, `size`
 * and `speed`, with the SIMD surface on and off — and that every pass
 * preserves trap parity, RC balance, deterministic output and exact
 * float/NaN behavior. This harness compiles every corpus program at every
 * one of the six configurations, runs every compiled module in-process
 * (the `rho run` engine path) and — where the module's import set is
 * bindable — under the external `wasmtime` reference runtime, then compares:
 *
 *   - every configuration against the `--opt none` oracle (simd on — the
 *     pure, pass-free build),
 *   - the pairwise axes the law names: speed-vs-size (on each SIMD axis)
 *     and simd-on-vs-off (at each opt level; a program the off build
 *     lawfully refuses — the E0300 surface refusal — is a named,
 *     non-comparable config, never a silent green and never a failure),
 *
 * judging each comparison on exactly the observables oir-parity's
 * differential shape judges: stdout bytes, stderr bytes, the exit status
 * (main's low-byte relay), the trap record (did the run fail, with the
 * stdout written before the failure agreeing bit-for-bit and the trap's
 * error class equal — the class, not the engine's function-index-bearing
 * suffix, which inlining legitimately moves), `__rho_live_objects()` at
 * exit for every clean run (the RC-balance law: 0 at exit), and the float
 * answers as PRINTED bytes — the printer's spelling is round-trip exact,
 * so equal printed bytes are equal float bit patterns (NaN payloads, -0.0,
 * f32 rounding included).
 *
 * The corpus is the parity corpus wasmparity already selects (every
 * `examples/*.rho`, every `examples/projects/*` manifest entry and its own
 * `src/*.test.rho` suites, the std drivers under `packages/std/tests/*.rho`,
 * and the `tests/{examples,language,std-docs,ndarray}` programs) plus the
 * dedicated differential pins oir-parity carries (the float/NaN, trap,
 * loop-carry, labeled-break and block-scope pins). The corpus thunks take
 * the axis options (unlike wasmparity's fixed-shape ones) so each program
 * compiles once per configuration — six compiles per program, each through
 * the ONE real pipeline, only the axis options differing.
 *
 * Per program the harness reports `identical` (every lawful comparison
 * agrees), `diverged` (with the exact config pair, the drift kind, the
 * first differing byte offset and printable heads), or one of the named
 * exclusions (`simd-refused-off`, `lib-unit`, `host-clock`, `oom-hook`,
 * `extern`, `compile-error`, `nondeterministic`). The determinism guard:
 * the oracle configuration runs TWICE and must agree with itself, so a
 * program that cannot sit still is named rather than falsely judged.
 * Divergences are findings, never cures: the record carries each one and
 * `minimization` is filled by hand afterwards, never auto-shrunk here.
 *
 *   node tools/diffmatrix.mjs --out lab/results/diffmatrix-2026-12-30.json
 *   node tools/diffmatrix.mjs --pilot --out /tmp/diffmatrix-pilot.json
 *   node tools/diffmatrix.mjs --filter <substring> [--limit N] [--no-wasmtime]
 *
 * The unfiltered run is the gate: `diverged` + `compile-error` must be 0.
 * Heavy runs go under the memory-bounded runner (the numerics README's
 * registry convention: publish where the standing daemon reads).
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compileProject } from "../packages/compiler/dist/src/index.js";
import { entryPath, loadDependencyScopes, loadManifest } from "../packages/cli/dist/manifest.js";
import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { hashWasm } from "./byteidentity.mjs";
import { engineClass, findWasmtime, wasmtimeLeg } from "./wasmparity.mjs";
import { nodeLeg } from "./oir-parity.mjs";
import { differentialCorpus } from "./oir-parity.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The six configuration keys, in run order (the oracle first). */
export const CONFIGS = [
  "none|on",
  "size|on",
  "speed|on",
  "none|off",
  "size|off",
  "speed|off",
];
const ORACLE = "none|on";

/** The compile options one axis spelling rides: the opt level, and the
 * baseline feature surface for the SIMD-off axis (the checker refuses
 * every SIMD call there with E0300 and the vectorizer stands down). */
function axisOptions(config) {
  const [opt, simd] = config.split("|");
  return simd === "off" ? { opt, build: { features: [] } } : { opt };
}

/** Hex sha256 of one byte buffer. */
function shaOf(buf) {
  return createHash("sha256").update(buf).digest("hex");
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

/** One diagnostic list's code sequence, for the E0300 refusal law. */
function refusalCodes(diagnostics) {
  return diagnostics.map((d) => `${d.code ?? d.severity}`).join(",");
}

/** A trap record's comparable class: the error message's leading text,
 * stripped of the engine's parenthesized location suffix (a function
 * index or offset a legitimate inline may move). */
function trapClass(error) {
  return String(error ?? "").split("(")[0].trim();
}

/* ------------------------------------------------------------------ */
/* The corpus: wasmparity's selection with axis-capable thunks,        */
/* plus oir-parity's dedicated pins.                                   */
/* ------------------------------------------------------------------ */

function resultOf(result) {
  return {
    ok: result.ok === true,
    wasm: result.wasm,
    diagnostics: result.diagnostics ?? [],
    counter: result.constProp,
  };
}

/** A standalone program: one file, the CLI's single-file compile shape
 * (the wasmparity corpus's own), with the axis options spread in. The
 * pinned modulePath keeps the display path out of the checkout's absolute
 * layout and identical across configurations. */
function standalone(label, file) {
  return {
    label,
    compile(extra) {
      const compiled = compileProject(readFileSync(file, "utf8"), {
        path: file,
        modulePath: `corpus/${label}`,
        resolve: diskResolver(),
        scopes: [{ dir: dirname(file), dependencies: repoDependencyTable() }],
        ...extra,
      });
      return resultOf(compiled.result);
    },
  };
}

/** One `examples/projects/*` project: its manifest entry and its own
 * `src/*.test.rho` suites, the manifest scopes loaded exactly the way the
 * CLI loads them (the builtin std dependency added unless declared). */
function projectPrograms(manifestPath) {
  const dir = dirname(manifestPath);
  const name = relative(join(ROOT, "examples", "projects"), dir).split(sep).join("/");
  const manifest = loadManifest(manifestPath);
  const entry = entryPath(manifest);
  const scopes = loadDependencyScopes(manifest).map((scope) => ({
    dir: scope.dir.split(sep).join("/"),
    dependencies: scope.dependencies.map((dep) => ({ name: dep.name, root: dep.root.split(sep).join("/") })),
  }));
  if (!scopes[0].dependencies.some((dep) => dep.name === "std")) {
    scopes[0].dependencies.push(...repoDependencyTable());
  }
  const projectCompile = (label, file) => ({
    label,
    compile(extra) {
      const compiled = compileProject(readFileSync(file, "utf8"), {
        path: file,
        modulePath: `corpus/${label}`,
        resolve: diskResolver(),
        scopes,
        ...extra,
      });
      return resultOf(compiled.result);
    },
  });
  const programs = [projectCompile(`examples/projects/${name}/entry`, entry)];
  const srcDir = join(dir, "src");
  if (existsSync(srcDir)) {
    for (const fileName of readdirSync(srcDir).sort()) {
      if (fileName.endsWith(".test.rho")) {
        const file = join(srcDir, fileName);
        if (statSync(file).isFile()) {
          programs.push(projectCompile(`examples/projects/${name}/src/${fileName}`, file));
        }
      }
    }
  }
  return programs;
}

/** Every `*.rho` file under `root`, recursively, sorted — the tests walker. */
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
 * The whole matrix corpus, lazily compiled, in a stable order: the
 * wasmparity parity corpus's selection (examples, example projects,
 * std/tests drivers, the tests/ groups), then oir-parity's dedicated
 * differential pins (one entry per pin; the pin thunks carry their own
 * fixed source, path and std scope, and honor the axis options through
 * the same `extra` spread).
 */
export function diffCorpus() {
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
      const file = join(stdTestsDir, name);
      programs.push({
        label: `std/tests/${name}`,
        compile(extra) {
          const compiled = compileProject(readFileSync(file, "utf8"), {
            path: file,
            modulePath: `corpus/std/tests/${name}`,
            scopes: [{ dir: stdTestsDir, dependencies: repoDependencyTable() }],
            resolve: diskResolver(),
            ...extra,
          });
          return resultOf(compiled.result);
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
  const seen = new Set(programs.map((p) => p.label));
  for (const entry of differentialCorpus()) {
    if (!entry.label.startsWith("pin/") || !entry.label.endsWith("@none")) continue;
    const label = entry.label.replace(/@none$/, "");
    if (seen.has(label)) continue;
    seen.add(label);
    programs.push({ label, compile: entry.compile });
  }
  return programs;
}

/** The pilot's representative slice: first corpus match per substring —
 * recursion, loops, the SIMD surface (the off axis's lawful refusal),
 * traps, floats/NaN, collections/handles, fs/string work, the i64 relay,
 * a tests/language pin and an ndarray suite (the heavy-compile class). */
const PILOT_PICKS = [
  "examples/fibonacci.rho",
  "examples/loops.rho",
  "examples/simd-lanes.rho",
  "examples/bounds-and-unchecked.rho",
  "examples/mlp-xor.rho",
  "examples/collections.rho",
  "examples/word-frequency.rho",
  "examples/result.rho",
  "pin/float-nan-and-negzero",
  "pin/trap-oob-after-print",
  "pin/trap-div-zero",
  "pin/i64-relay-and-print",
  "pin/loop-carry-and-continue",
  "tests/language/",
  "tests/ndarray/",
];

/* ------------------------------------------------------------------ */
/* One program through the matrix.                                     */
/* ------------------------------------------------------------------ */

/**
 * One configuration's face: compile, then the in-process run. The face
 * carries the observable record the comparisons judge — ended class,
 * status, stdout/stderr bytes (hashed for the record, held as bytes for
 * the comparison), live objects at exit, trap class — plus the module
 * hash, the census (the compile's declined-function tally, informational
 * here) and the engine face where the reference runtime ran.
 */
async function configFace(entry, config, wasmtimeBin) {
  const t0 = performance.now();
  const r = entry.compile(axisOptions(config));
  const compileMs = performance.now() - t0;
  if (!r.ok) {
    const codes = refusalCodes(r.diagnostics);
    return {
      state: codes.includes("E0300") ? "simd-refused" : "compile-refused",
      codes,
      compileMs,
      detail: r.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; ").slice(0, 300),
    };
  }
  const census = { bailed: r.counter?.bailedFuncs ?? 0, reasons: r.counter?.bailReasons ?? {} };
  const moduleSha = hashWasm(r.wasm);
  // Validation probe: a compile that reports ok but emits a module the
  // engine refuses to even compile is a finding of its own — named per
  // config here, never a crashed sweep.
  try {
    new WebAssembly.Module(r.wasm);
  } catch (err) {
    return {
      state: "wasm-invalid",
      compileMs,
      moduleSha,
      detail: `the compiled module fails WebAssembly validation: ${String(err.message).slice(0, 200)}`,
    };
  }
  const n = await nodeLeg(r.wasm);
  const face = {
    state: "ran",
    compileMs,
    moduleSha,
    census,
    // held so the determinism guard can re-run the same module without a
    // second compile, dropped from the record:
    _wasm: r.wasm,
    ended: n.ended,
    status: n.status,
    stdoutSha: shaOf(n.stdout),
    stderrSha: shaOf(n.stderr),
    stdoutBytes: n.stdout.length,
    stderrBytes: n.stderr.length,
    live: n.ended === "returned" ? n.live : undefined,
    error: n.error,
    // held for the comparisons, dropped from the record:
    _stdout: n.stdout,
    _stderr: n.stderr,
  };
  if (n.ended === "trap" || n.ended === "error") face.trapClass = trapClass(n.error);
  // The engine leg: the reference runtime, where the import set binds.
  // `__rho_live_objects` is observable only in-process — the leak law
  // rides the node leg alone.
  const cls = engineClass(r.wasm);
  face.engineClass = cls;
  if (cls !== "eligible") {
    face.engine = { state: `excluded:${cls}` };
  } else if (wasmtimeBin === undefined) {
    face.engine = { state: "wasmtime-absent" };
  } else {
    const w = wasmtimeLeg(r.wasm, wasmtimeBin);
    face.engine = engineVerdict(face, w);
  }
  return face;
}

/**
 * One config's engine face: the wasmparity comparison laws, applied to a
 * pre-computed node face and the `wasmtime run` result — clean runs
 * compare status and both streams bit-for-bit (with the one documented
 * refusal: wasmtime 40 rejects `proc_exit` codes outside [0..126), a
 * named outcome, never a divergence); failing runs must fail under both
 * engines with the pre-failure stdout agreeing bit-for-bit (wasmtime's
 * crash report is its own shape, so stderr is not byte-compared there).
 */
function engineVerdict(n, w) {
  if (w.spawnError !== null) {
    return { state: "spawn-failure", detail: w.spawnError };
  }
  if (n.ended === "trap" || n.ended === "error" || n.ended === "unbind") {
    if (w.status === 0) {
      return { state: "engine-divergence", kind: "trap-vs-ok", detail: `the in-process engine failed the run (${n.ended}) but wasmtime exited 0` };
    }
    const at = firstDiff(n._stdout, w.stdout);
    if (at >= 0) {
      return { state: "engine-divergence", kind: "engine-stdout-drift", detail: `pre-failure stdout differs at byte ${at}: node ${head(n._stdout, at)} vs wasmtime ${head(w.stdout, at)}` };
    }
    return { state: "ok-trap", status: w.status, stdoutSha: shaOf(w.stdout), detail: `both engines failed the run (${n.ended}); wasmtime status ${w.status}, pre-failure stdout agrees (${n._stdout.length}B)` };
  }
  const refusedSuffix =
    w.stderr.length > n._stderr.length &&
    w.stderr.subarray(0, n._stderr.length).equals(n._stderr) &&
    w.stderr.includes("invalid exit status outside of [0..126)", n._stderr.length);
  if (refusedSuffix && n.status > 125) {
    return { state: "status-refused", detail: `wasmtime refused the status relay: main's status ${n.status} is outside its accepted [0..126) window (stdout and stderr agree)` };
  }
  const outAt = firstDiff(n._stdout, w.stdout);
  if (outAt >= 0) {
    return { state: "engine-divergence", kind: "engine-stdout-drift", detail: `stdout differs at byte ${outAt} (node ${n._stdout.length}B, wasmtime ${w.stdout.length}B): node ${head(n._stdout, outAt)} vs wasmtime ${head(w.stdout, outAt)}` };
  }
  const errAt = firstDiff(n._stderr, w.stderr);
  if (errAt >= 0) {
    return { state: "engine-divergence", kind: "engine-stderr-drift", detail: `stderr differs at byte ${errAt}: node ${head(n._stderr, errAt)} vs wasmtime ${head(w.stderr, errAt)}` };
  }
  if (n.status !== w.status) {
    return { state: "engine-divergence", kind: "engine-status-drift", detail: `exit status ${n.status} in-process vs ${w.status} under wasmtime (stdout agrees, ${n._stdout.length} bytes)` };
  }
  return { state: "ok", status: w.status, stdoutSha: shaOf(w.stdout), detail: `wasmtime agrees (status ${w.status}, stdout ${w.stdout.length}B, stderr ${w.stderr.length}B)` };
}

/** The behavioral payload one comparison judges. */
function behavior(face) {
  return {
    ended: face.ended,
    status: face.status,
    stdout: face._stdout,
    stderr: face._stderr,
    live: face.live,
    trapClass: face.trapClass,
  };
}

/** One comparison's verdict: agree, or diverge with the kind, the byte
 * offset and the printable heads naming the first observable that moved. */
function compareFaces(configA, faceA, configB, faceB) {
  const a = behavior(faceA);
  const b = behavior(faceB);
  const pair = [configA, configB];
  if (a.ended !== b.ended) {
    return {
      pair,
      verdict: "diverge",
      kind: "ended-drift",
      detail: `${configA} ended ${a.ended}${a.error ? ` (${trapClass(a.error)})` : ""} vs ${configB} ended ${b.ended}${b.error ? ` (${trapClass(b.error)})` : ""}; pre-failure stdout ${firstDiff(a.stdout, b.stdout) < 0 ? "agrees" : `differs at ${firstDiff(a.stdout, b.stdout)}`}`,
    };
  }
  const outAt = firstDiff(a.stdout, b.stdout);
  if (outAt >= 0) {
    return {
      pair,
      verdict: "diverge",
      kind: "stdout-drift",
      detail: `stdout differs at byte ${outAt} (${configA} ${a.stdout.length}B ${head(a.stdout, outAt)} vs ${configB} ${b.stdout.length}B ${head(b.stdout, outAt)})`,
    };
  }
  const errAt = firstDiff(a.stderr, b.stderr);
  if (errAt >= 0) {
    return {
      pair,
      verdict: "diverge",
      kind: "stderr-drift",
      detail: `stderr differs at byte ${errAt} (${configA} ${head(a.stderr, errAt)} vs ${configB} ${head(b.stderr, errAt)})`,
    };
  }
  if (a.status !== b.status) {
    return { pair, verdict: "diverge", kind: "status-drift", detail: `exit status ${a.status} (${configA}) vs ${b.status} (${configB}); stdout agrees (${a.stdout.length} bytes)` };
  }
  if (a.trapClass !== b.trapClass) {
    return { pair, verdict: "diverge", kind: "trap-class-drift", detail: `both failed the run but the trap class moved: ${configA} '${a.trapClass}' vs ${configB} '${b.trapClass}'` };
  }
  if (a.ended === "returned" && a.live !== b.live) {
    return { pair, verdict: "diverge", kind: "live-drift", detail: `__rho_live_objects at exit: ${a.live} (${configA}) vs ${b.live} (${configB})` };
  }
  return { pair, verdict: "agree" };
}

/** The lawful comparison set for one program's six config faces: every
 * config against the `none|on` oracle, speed-vs-size on each SIMD axis,
 * simd-on-vs-off at each opt level. Pairs touching a config that did not
 * produce a runnable module are skipped here (the caller classifies the
 * program from the refusal shapes first). */
export function comparisonPairs() {
  const pairs = [];
  for (const config of CONFIGS) {
    if (config !== ORACLE) pairs.push([config, ORACLE, "vs-oracle"]);
  }
  pairs.push(["speed|on", "size|on", "speed-vs-size"]);
  pairs.push(["speed|off", "size|off", "speed-vs-size"]);
  pairs.push(["none|on", "none|off", "simd-on-off"]);
  pairs.push(["size|on", "size|off", "simd-on-off"]);
  pairs.push(["speed|on", "speed|off", "simd-on-off"]);
  return pairs;
}

/** One program through the whole matrix. Returns the program verdict:
 * class, per-config faces (record shape, buffers stripped), the
 * comparison rows, and the divergences with their evidence. */
export async function matrixEntry(entry, wasmtimeBin) {
  const faces = {};
  for (const config of CONFIGS) {
    faces[config] = await configFace(entry, config, wasmtimeBin);
  }
  const oracle = faces[ORACLE];
  const comparisons = [];
  const divergences = [];

  // Exclusion and failure classes read off the faces before any
  // comparison runs.
  const oracleClass = oracle.state === "ran" ? oracle.engineClass : undefined;
  const offRefused = CONFIGS.filter((c) => c.endsWith("|off") && faces[c].state === "simd-refused");
  const compileRefused = CONFIGS.filter((c) => faces[c].state === "compile-refused");
  const invalidConfigs = CONFIGS.filter((c) => faces[c].state === "wasm-invalid");
  const ranConfigs = CONFIGS.filter((c) => faces[c].state === "ran");

  // The determinism guard: the oracle twice (the same module bytes, no
  // second compile). A program that disagrees with itself has no config
  // verdict to give — named, never judged.
  if (oracle.state === "ran") {
    const n2 = await nodeLeg(oracle._wasm);
    const again = {
      ended: n2.ended,
      status: n2.status,
      stdout: n2.stdout,
      stderr: n2.stderr,
      live: n2.live,
      trapClass: n2.ended === "trap" || n2.ended === "error" ? trapClass(n2.error) : undefined,
    };
    const direct = compareRaw(behavior(oracle), again);
    if (direct !== null) {
      return finish(entry, "nondeterministic", faces, comparisons, divergences,
        `the oracle configuration (${ORACLE}) disagreed with itself across two in-process runs: ${direct}`, oracleClass);
    }
  }

  if (compileRefused.length > 0) {
    return finish(entry, "compile-error", faces, comparisons, divergences,
      compileRefused.map((c) => `${c}: ${faces[c].detail}`).join(" | ").slice(0, 400), oracleClass);
  }
  if (invalidConfigs.length > 0) {
    // The compile reported ok but the engine refuses the module: a
    // finding of its own (config named, V8's validation error carried),
    // never a crashed sweep and never a silent pass.
    const dvg = invalidConfigs.map((c) => ({
      pair: [c],
      verdict: "diverge",
      kind: "wasm-invalid",
      detail: faces[c].detail,
    }));
    for (const d of dvg) comparisons.push({ axis: "validation", ...d });
    return finish(entry, "invalid-wasm", faces, comparisons, dvg,
      dvg.map((d) => `[${d.pair[0]}] ${d.detail}`).join(" | ").slice(0, 500), oracleClass);
  }
  if (ranConfigs.length === 0) {
    // Every axis refused: a pure SIMD-surface program under the off
    // builds, and the on axis... the on axis never refuses E0300, so this
    // is unreachable unless the on-axis module could not run at all.
    return finish(entry, "compile-error", faces, comparisons, divergences, "no configuration produced a runnable module", oracleClass);
  }
  if (oracle.state !== "ran") {
    // The oracle itself did not run (unbind: oom-hook/extern the host
    // does not carry). Named exclusion, compile parity only.
    return finish(entry, oracleClass ?? "excluded", faces, comparisons, divergences,
      `the oracle module cannot run in-process (${oracle.state}: ${oracle.detail ?? oracle.error ?? "?"}) — named exclusion, compile parity only`, oracleClass);
  }
  if (oracle.ended === "no-main") {
    return finish(entry, "lib-unit", faces, comparisons, divergences,
      "the unit defines no main — a library; compile parity only", oracleClass);
  }
  if (oracle.ended === "unbind") {
    return finish(entry, oracleClass ?? "extern", faces, comparisons, divergences,
      `the module's import set the host leg cannot bind (${oracle.error ?? "unbind"}) — named exclusion`, oracleClass);
  }

  // The lawful comparisons over the runnable faces. A pair whose two
  // sides both ran compares; a pair touching a simd-refused config is
  // recorded as not-comparable (the surface law), never silent.
  let diverged = false;
  for (const [configA, configB, axis] of comparisonPairs()) {
    const fa = faces[configA];
    const fb = faces[configB];
    if (fa.state !== "ran" || fb.state !== "ran") {
      const refused = fa.state === "simd-refused" || fb.state === "simd-refused";
      comparisons.push({
        pair: [configA, configB],
        axis,
        verdict: refused ? "not-comparable" : "skipped",
        detail: refused
          ? `the off build refuses the SIMD surface (${(fa.state === "simd-refused" ? fa : fb).codes}) — the surface law, named`
          : `a side did not run (${fa.state}/${fb.state})`,
      });
      continue;
    }
    const v = compareFaces(configA, fa, configB, fb);
    comparisons.push({ pair: [configA, configB], axis, ...v });
    if (v.verdict === "diverge") {
      diverged = true;
      divergences.push(v);
    }
  }

  // The engine faces: a reference-runtime disagreement is a divergence
  // of its own (the engine-parity law riding the same matrix), named per
  // config with its kind.
  for (const config of ranConfigs) {
    const e = faces[config].engine;
    if (e?.state === "engine-divergence" || e?.state === "spawn-failure") {
      diverged = true;
      divergences.push({ pair: [config, "wasmtime"], verdict: "diverge", kind: e.kind ?? e.state, detail: e.detail });
      comparisons.push({ pair: [config, "wasmtime"], axis: "engine", ...{ verdict: "diverge", kind: e.kind ?? e.state, detail: e.detail } });
    }
  }

  // The leak law rides every clean config face: live must be 0 at exit.
  for (const config of ranConfigs) {
    const f = faces[config];
    if (f.ended === "returned" && f.live !== 0) {
      diverged = true;
      const leak = { pair: [config], verdict: "diverge", kind: "leak", detail: `${f.live} live object(s) at exit under ${config} — the RC-balance law names 0` };
      divergences.push(leak);
      comparisons.push({ axis: "leak", ...leak });
    }
  }

  if (diverged) {
    return finish(entry, "diverged", faces, comparisons, divergences,
      divergences.map((d) => `[${d.pair.join(" vs ")}] ${d.kind}: ${d.detail}`).join(" | ").slice(0, 600), oracleClass);
  }
  const censusNote = ranConfigs.filter((c) => faces[c].census.bailed > 0 || Object.keys(faces[c].census.reasons).length > 0);
  const bytesMoved = ranConfigs.filter((c) => faces[c].moduleSha !== oracle.moduleSha).length;
  return finish(entry, "identical", faces, comparisons, divergences,
    `${ranConfigs.length} configs ran, ${comparisons.filter((c) => c.verdict === "agree").length} comparisons agree` +
      `${offRefused.length > 0 ? `, ${offRefused.length} off-axis configs lawfully refused (E0300)` : ""}` +
      `${bytesMoved > 0 ? `, ${bytesMoved} config(s) with different module bytes than the oracle (behavior identical)` : ""}` +
      `${censusNote.length > 0 ? `, CENSUS bails under ${censusNote.join("/")}` : ""}`,
    oracleClass);
}

/** Compare two behavior payloads directly; null when they agree, the
 * detail string when they do not (the determinism guard's shape). */
function compareRaw(a, b) {
  if (a.ended !== b.ended) return `ended ${a.ended} vs ${b.ended}`;
  const outAt = firstDiff(a.stdout, b.stdout);
  if (outAt >= 0) return `stdout differs at byte ${outAt}: ${head(a.stdout, outAt)} vs ${head(b.stdout, outAt)}`;
  const errAt = firstDiff(a.stderr, b.stderr);
  if (errAt >= 0) return `stderr differs at byte ${errAt}`;
  if (a.status !== b.status) return `status ${a.status} vs ${b.status}`;
  if (a.trapClass !== b.trapClass) return `trap class '${a.trapClass}' vs '${b.trapClass}'`;
  if (a.ended === "returned" && a.live !== b.live) return `live ${a.live} vs ${b.live}`;
  return null;
}

/** Assemble the program's record row: the class, the per-config faces
 * (buffers stripped, shas kept), the comparison rows, the divergences. */
function finish(entry, cls, faces, comparisons, divergences, detail, oracleClass) {
  const configRecord = {};
  for (const [config, f] of Object.entries(faces)) {
    const { _stdout, _stderr, _wasm, ...rest } = f;
    configRecord[config] = rest;
  }
  return {
    label: entry.label,
    class: cls,
    oracleEngineClass: oracleClass ?? null,
    detail,
    configs: configRecord,
    comparisons,
    divergences,
    minimization: divergences.length > 0 ? null : undefined,
  };
}

/* ------------------------------------------------------------------ */
/* The sweep.                                                          */
/* ------------------------------------------------------------------ */

/**
 * Run the matrix over `programs`. Returns the tally, the kinds, and the
 * full verdict rows for the record writer. `onVerdict` fires per program
 * (the console reporter).
 */
export async function runMatrix(programs, wasmtimeBin, onVerdict = undefined) {
  const tally = {
    programs: programs.length,
    configsPerProgram: CONFIGS.length,
    compiles: programs.length * CONFIGS.length,
    identical: 0,
    diverged: 0,
    nondeterministic: 0,
    compileError: 0,
    invalidWasm: 0,
    simdRefusedOff: 0,
    libUnit: 0,
    hostClock: 0,
    oomHook: 0,
    extern: 0,
    excluded: 0,
    comparisonsAgree: 0,
    comparisonsDiverge: 0,
    comparisonsNotComparable: 0,
    bytesMovedConfigs: 0,
    censusBails: 0,
  };
  const kinds = {};
  const verdicts = [];
  for (const entry of programs) {
    const verdict = await matrixEntry(entry, wasmtimeBin);
    verdicts.push(verdict);
    switch (verdict.class) {
      case "identical": tally.identical++; break;
      case "diverged": tally.diverged++; break;
      case "nondeterministic": tally.nondeterministic++; break;
      case "compile-error": tally.compileError++; break;
      case "invalid-wasm": tally.invalidWasm++; break;
      case "lib-unit": tally.libUnit++; break;
      case "host-clock": tally.hostClock++; break;
      case "oom-hook": tally.oomHook++; break;
      case "extern": tally.extern++; break;
      default: tally.excluded++;
    }
    // Clock-importing programs: the classed unbind rows plus the ones
    // that still ran in-process (bound clock, wasmtime excluded) — the
    // import class is the signal, so count both shapes once.
    if (verdict.oracleEngineClass === "host-clock" && verdict.class !== "host-clock") tally.hostClock++;
    for (const f of Object.values(verdict.configs)) {
      if (f.state === "simd-refused") tally.simdRefusedOff++;
      if (verdict.class === "identical" && f.state === "ran") {
        if (f.moduleSha !== verdict.configs[ORACLE].moduleSha) tally.bytesMovedConfigs++;
        if (f.census.bailed > 0 || Object.keys(f.census.reasons).length > 0) tally.censusBails++;
      }
    }
    for (const c of verdict.comparisons ?? []) {
      if (c.verdict === "agree") tally.comparisonsAgree++;
      else if (c.verdict === "diverge") {
        tally.comparisonsDiverge++;
        kinds[c.kind] = (kinds[c.kind] ?? 0) + 1;
      } else tally.comparisonsNotComparable++;
    }
    onVerdict?.(verdict);
  }
  return { tally, kinds, verdicts };
}

/** The record writer: the schema the lab/results records speak. */
function writeRecord(path, { loadStart, loadEnd, load, tally, kinds, verdicts, seconds, wasmtimeVersion, budget, pilot, filter, allCount }) {
  const red = tally.diverged + tally.compileError + tally.invalidWasm > 0;
  const divergedRows = verdicts.filter(
    (v) => v.class === "diverged" || v.class === "compile-error" || v.class === "invalid-wasm" || v.class === "nondeterministic",
  );
  // The census section: every config face whose compile declined at
  // least one function (the oir-parity census law names zero declined
  // functions; here a bail is recorded as a finding-shaped signal beside
  // the behavioral verdict, which is bytes and stands on its own).
  const censusRows = [];
  for (const v of verdicts) {
    const faces = Object.entries(v.configs).filter(
      ([, f]) => f.state === "ran" && (f.census.bailed > 0 || Object.keys(f.census.reasons ?? {}).length > 0),
    );
    if (faces.length > 0) {
      censusRows.push({
        label: v.label,
        class: v.class,
        configs: faces.map(([config, f]) => ({
          config,
          bailed: f.census.bailed,
          reasons: f.census.reasons,
        })),
      });
    }
  }
  const record = {
    date: new Date().toLocaleDateString("en-CA"),
    what:
      "the optimizer's differential corpus matrix: every corpus program compiled at {opt: none, size, speed} x {simd: on, off} through the one real pipeline, every compiled module run in-process (the rho run engine path) and under wasmtime where the import set binds, every configuration compared against the --opt none oracle and pairwise (speed-vs-size, simd-on-vs-off) on stdout bytes, stderr bytes, exit status, trap records (pre-failure stdout bit-for-bit, trap class), __rho_live_objects at exit (RC balance: 0) and the printed float bytes (the printer's round-trip-exact spelling carries the bit patterns: NaN, -0.0, f32 rounding)",
    acceptance_law:
      "the differential corpus is identical in results across every configuration; every pass preserves trap parity, RC balance, deterministic output and exact float/NaN behavior; a divergence is a finding (minimized program, config pair, expected vs actual), never auto-cured",
    verdict: red
      ? `RED — ${tally.diverged} diverged program(s), ${tally.compileError} compile error(s), ${tally.invalidWasm} invalid-wasm program(s)`
      : `GREEN — ${tally.identical} program(s) identical across all lawful comparisons`,
    runner: `python3 tools/memwatch.py run --process-mib ${budget.processMib} --tree-mib ${budget.treeMib} --timeout ${budget.timeoutSec} -- node tools/diffmatrix.mjs --out ${path}${pilot ? " --pilot" : ""}${filter ? ` --filter ${filter}` : ""}`,
    slice: pilot ? "pilot (~15 representative programs: schema + runtime validation)" : filter ? `filter '${filter}'` : "the full corpus",
    corpus: {
      programs: verdicts.length,
      of_catalog: allCount,
      sources: [
        "the wasmparity parity corpus's selection: examples/*.rho, examples/projects/* manifest entries and their src/*.test.rho suites, packages/std/tests/*.rho drivers, tests/{examples,language,std-docs,ndarray} programs",
        "oir-parity's dedicated differential pins (float/NaN, f32 rounding, traps, i64 relay, loop carry, labeled break, block scope)",
      ],
      byPrefix: Object.entries(
        verdicts.reduce((acc, v) => {
          const prefix = v.label.split("/")[0];
          acc[prefix] = (acc[prefix] ?? 0) + 1;
          return acc;
        }, {}),
      ).map(([prefix, n]) => `${prefix}: ${n}`),
    },
    matrix: {
      config_keys: CONFIGS,
      oracle: ORACLE,
      comparisons_per_program: comparisonPairs().length,
      comparison_axes: ["vs-oracle (each config vs none|on)", "speed-vs-size (per simd axis)", "simd-on-vs-off (per opt level)", "engine (each config's node face vs wasmtime, where eligible)"],
      named_exclusions: [
        "simd-refused: the off build's E0300 surface refusal — lawful, the pair is not comparable",
        "status-refused: wasmtime's [0..126) exit-status window refusal — the documented boundary, named per config",
        "lib-unit / host-clock / oom-hook / extern: no main to run, or an import set the engines cannot share",
        "nondeterministic: the oracle configuration disagreed with itself across two in-process runs",
      ],
    },
    engines: {
      node: process.version,
      wasmtime: wasmtimeVersion ?? "absent — the reference-runtime leg did not run",
    },
    machine: {
      platform: `${load.platform()} ${load.arch()} ${load.release()}`,
      cpus: load.cpus().length,
      loadavg_start: loadStart.map((x) => Number(x.toFixed(2))),
      loadavg_end: loadEnd.map((x) => Number(x.toFixed(2))),
      load_note: "the verdicts are bytes, never time — a loaded machine cannot bend them",
    },
    budget: { ...budget, note: "the memory-bounded runner's named budgets for this run (a wider matrix names its budget in advance and runs alone)" },
    tally: { ...tally, kinds, seconds },
    census: censusRows.length > 0
      ? {
          note:
            "compile-census bails beside the behavioral verdict: the oir-parity census law names zero declined functions; these programs declined functions at the named configs (riding their unoptimized original bodies, the pass skipped) while every lawful comparison still agreed — filed, not cured, by this lane",
          programs: censusRows,
        }
      : "clean — no configuration declined a function anywhere in the matrix",
    divergences: divergedRows.map((v) => ({
      label: v.label,
      class: v.class,
      detail: v.detail,
      divergences: v.divergences,
      minimization: v.minimization ?? null,
    })),
    programs: verdicts.map((v) => ({
      label: v.label,
      class: v.class,
      oracle_engine_class: v.oracleEngineClass,
      detail: v.detail,
      configs: v.configs,
      comparisons: v.comparisons,
      ...(v.divergences.length > 0 ? { divergences: v.divergences } : {}),
      ...(v.minimization !== undefined ? { minimization: v.minimization } : {}),
    })),
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(record, null, 1) + "\n");
  return record;
}

async function sweepMain(argv) {
  const args = argv.slice(2);
  let out;
  let filter;
  let limit;
  let pilot = false;
  let noWasmtime = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--out") out = args[++i];
    else if (args[i] === "--filter") filter = args[++i];
    else if (args[i] === "--limit") limit = Number(args[++i]);
    else if (args[i] === "--pilot") pilot = true;
    else if (args[i] === "--no-wasmtime") noWasmtime = true;
  }
  if (out === undefined) {
    console.error("diffmatrix: --out <path> names the record (lab/results/diffmatrix-<date>.json)");
    process.exit(2);
  }
  const wasmtimeBin = noWasmtime ? undefined : findWasmtime();
  const wasmtimeVersion = wasmtimeBin === undefined ? undefined : spawnSync(wasmtimeBin, ["--version"], { encoding: "utf8" }).stdout.trim();
  const load = await import("node:os");
  const loadStart = load.loadavg();
  const all = diffCorpus();
  let programs = all;
  if (pilot) {
    programs = [];
    for (const pick of PILOT_PICKS) {
      const found = all.find((p) => p.label.includes(pick) && !programs.includes(p));
      if (found !== undefined) programs.push(found);
    }
  } else if (filter !== undefined) {
    programs = all.filter((p) => p.label.includes(filter));
  }
  if (limit !== undefined && Number.isFinite(limit)) programs = programs.slice(0, limit);
  console.log(
    `diffmatrix — ${programs.length} of ${all.length} corpus programs x ${CONFIGS.length} configs (${programs.length * CONFIGS.length} compiles), ` +
      `${comparisonPairs().length} lawful comparisons/program + engine faces, wasmtime ${wasmtimeBin ?? "absent"}, loadavg ${loadStart.map((x) => x.toFixed(2)).join("/")}`,
  );
  const started = Date.now();
  const { tally, kinds, verdicts } = await runMatrix(programs, wasmtimeBin, (verdict) => {
    if (verdict.class === "identical") {
      if (process.env.RHO_DIFFMATRIX_VERBOSE === "1") console.log(`ok   ${verdict.label} — ${verdict.detail}`);
      return;
    }
    const tag =
      verdict.class === "diverged" ? "RED" : verdict.class === "compile-error" ? "COMPILE" : verdict.class === "invalid-wasm" ? "INVALID" : verdict.class === "nondeterministic" ? "NONDET" : "SKIP";
    console.log(`${tag} ${verdict.label} [${verdict.class}] ${verdict.detail}`);
  });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
      `diffmatrix: ${tally.programs} programs x ${tally.configsPerProgram} configs = ${tally.compiles} compiles — ` +
      `${tally.identical} identical, ${tally.diverged} diverged, ${tally.compileError} compile errors, ${tally.invalidWasm} invalid-wasm, ${tally.nondeterministic} nondeterministic, ` +
      `${tally.simdRefusedOff} simd-refused configs (the off builds' lawful E0300), ${tally.libUnit} lib units, ${tally.hostClock} host-clock, ${tally.oomHook} oom-hook, ${tally.extern} extern, ${tally.excluded} other-excluded — ` +
      `${tally.comparisonsAgree} comparisons agree, ${tally.comparisonsDiverge} diverge, ${tally.comparisonsNotComparable} not-comparable — ` +
      `${seconds}s${wasmtimeBin === undefined ? " (wasmtime absent — the reference-runtime leg did not run)" : ""}`,
  );
  if (out !== undefined) {
    const budget = {
      processMib: Number(process.env.RHO_DIFFMATRIX_PROCESS_MIB ?? 12288),
      treeMib: Number(process.env.RHO_DIFFMATRIX_TREE_MIB ?? 24576),
      timeoutSec: Number(process.env.RHO_DIFFMATRIX_TIMEOUT ?? 3600),
    };
    writeRecord(out, { loadStart, loadEnd: load.loadavg(), tally, kinds, verdicts, seconds, wasmtimeVersion, budget, pilot, filter, allCount: all.length, load });
    console.log(`diffmatrix: record written to ${out}`);
  }
  process.exit(tally.diverged + tally.compileError + tally.invalidWasm > 0 ? 1 : 0);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1] ?? "")).href === import.meta.url) {
  await sweepMain(process.argv);
}
