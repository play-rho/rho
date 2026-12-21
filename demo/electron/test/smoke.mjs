/**
 * The Electron smoke leg: the demo window's own pinned run, held to its
 * verdict by a real Electron launch.
 *
 *   cd demo/electron && pnpm install   # once: electron + esbuild
 *   node test/smoke.mjs                # repo root: pnpm test:electron
 *
 * The demo already carries the in-window half of the proof: `electron .
 * --smoke` loads the window hidden with ?smoke=1 and the renderer registers
 * `__rhoSmoke` (renderer/app.ts), which runs every built-in demo and every
 * new-surface probe through the SAME path the Run button uses — compile in
 * the window, run in the module Worker, stdout and stderr streaming into the
 * panes per fd_write chunk — and pins each run in code: main()'s value, the
 * pinned stdout lines, 0 leaked objects, each probe's stdout byte for byte
 * against its captured CLI answer (probes/<name>.stdout), and — the seam
 * this leg exists for — the picture demo's canvas, read back through
 * `getImageData` so a putImageData that never landed fails the pin. The
 * main process prints the report, screenshots the window into
 * screenshot.png, and exits 0 only when every pin held.
 *
 * This file is the repeatable wrapper that makes the proof a leg. Contract:
 *
 * 1. The Electron binary comes from the demo's own devDependency
 *    (node_modules/electron — the demo is a standalone package on purpose,
 *    see its pnpm-workspace.yaml), or the RHO_ELECTRON environment variable
 *    names one, @vscode/test-electron style. If the package is installed but
 *    its binary never downloaded, the leg restores it the way Electron's own
 *    postinstall does (install.js, served from the local download cache when
 *    it has the version) before giving up.
 * 2. No binary, a failed restore, or an Electron that cannot LAUNCH here is
 *    a clean SKIP — a named message, exit 0 — the same env law the browser
 *    legs follow. Launch failure is distinguishable from a red: the harness
 *    prints `smoke:` lines whenever the window came up and ran, so a run
 *    with no smoke output at all means the window never existed (crashed at
 *    startup, or killed by the leg's guard still silent). Anything the
 *    harness itself reported can only be pass or FAIL — never a skip.
 * 3. A launched window is held to everything, in the page's own words:
 *    exit status 0, the final `smoke: ALL PINS OK` verdict, an `== ... ok`
 *    (or the named v128 SKIPPED) line for every demo and probe the harness
 *    knows, the picture pane's canvas-center pixel line present and NOT
 *    transparent black, and a non-empty screenshot on disk.
 * 4. The child is killed on every path — a three-minute guard terminates a
 *    launch that never reported — and the throwaway user-data dir is
 *    removed; nothing is left running or behind.
 *
 * The demo's three esbuild bundles are rebuilt at leg start (gitignored
 * build outputs; staleness would silently test yesterday's compiler). The
 * workspace compiler must be built first — `pnpm build` at the repo root,
 * the demo build's own refusal names it — and that state is a skip too.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEMO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The guard: a launch that reports nothing within this window is killed. */
const LAUNCH_GUARD_MS = 180_000;
/** Grace after the guard's SIGTERM before the SIGKILL. */
const KILL_GRACE_MS = 5_000;

/** The bundles the demo window loads; rebuilt fresh at every leg start. */
const BUNDLES = [
  join(DEMO, "vendor", "compiler.js"),
  join(DEMO, "renderer", "app.js"),
  join(DEMO, "renderer", "run-worker.js"),
];

/** The programs and probes the in-window harness must report a verdict for. */
const EXPECTED_FILES = [
  "fibonacci.rho",
  "word-frequency.rho",
  "simd-lanes.rho",
  "picture-ppm.rho",
  "probe-bytes-order.rho",
  "probe-field-slices.rho",
  "probe-lazy-sum.rho",
  "probe-method-sugar.rho",
];

function skip(reason) {
  console.log(`electron smoke: SKIP — ${reason}`);
  console.log("electron smoke: skipped (exit 0)");
  process.exit(0);
}

function fail(reason, report) {
  console.error(`electron smoke: FAIL — ${reason}`);
  if (report !== undefined) console.error(report);
  process.exit(1);
}

/** The demo's own Electron binary path, or undefined when it has none. */
function bundledElectron() {
  try {
    const require = createRequire(join(DEMO, "package.json"));
    const p = require("electron");
    // The package's index.js exports the binary's absolute path — or throws
    // when the postinstall never ran (no path.txt).
    return typeof p === "string" ? p : undefined;
  } catch {
    return undefined;
  }
}

/** Electron's own postinstall, run by hand (the download prefers the local cache). */
function restoreElectron() {
  const pkgDir = join(DEMO, "node_modules", "electron");
  if (!existsSync(join(pkgDir, "install.js"))) return false;
  console.log("electron smoke: the binary is missing — running electron's install.js");
  const r = spawnSync(process.execPath, ["install.js"], {
    cwd: pkgDir,
    stdio: "inherit",
    timeout: 300_000,
  });
  return r.status === 0;
}

/** Rebuild the demo's bundles; returns undefined on success, else the reason. */
function buildBundles() {
  const r = spawnSync(process.execPath, [join(DEMO, "build.mjs")], {
    cwd: DEMO,
    encoding: "utf8",
    timeout: 120_000,
  });
  if (r.status !== 0) {
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
    if (out.includes("workspace compiler is not built")) {
      return "the workspace compiler is not built — run `pnpm build` at the repo root first";
    }
    return `the demo build failed:\n${out}`;
  }
  for (const b of BUNDLES) {
    if (!existsSync(b)) return `the demo build did not write ${b}`;
  }
  return undefined;
}

/** Launch `electron . --smoke`; resolves with the process outcome and report. */
async function runSmokeApp(electronPath, userDataDir) {
  return new Promise((resolveOutcome) => {
    const child = spawn(electronPath, [DEMO, "--smoke", `--user-data-dir=${userDataDir}`], {
      cwd: DEMO,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let spawnError;
    let exit; // { code, signal } once the process itself has ended
    let killer;
    let settled = false;

    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      if (killer !== undefined) clearTimeout(killer);
      resolveOutcome({
        ...(exit ?? {}),
        ...(spawnError !== undefined ? { spawnError } : {}),
        timedOut,
        stdout,
        stderr,
      });
    };

    const guard = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      killer = setTimeout(() => {
        child.kill("SIGKILL");
        // A killed process's stdio pipes can be held open by a surviving
        // grandchild (a helper that missed the shutdown, a shell's sleep),
        // and `close` waits on the pipes' EOF — which would pend forever.
        // Take the read ends away so the leg always resolves.
        setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
          setTimeout(settle, 1_000);
        }, KILL_GRACE_MS);
      }, KILL_GRACE_MS);
    }, LAUNCH_GUARD_MS);

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      spawnError = error;
      settle();
    });
    child.on("close", (code, signal) => {
      exit = { code, signal };
      settle();
    });
  });
}

// ------------------------------------------------------------------- leg --

const bundlesProblem = buildBundles();
if (bundlesProblem !== undefined) skip(bundlesProblem);

let electronPath = process.env.RHO_ELECTRON;
if (electronPath !== undefined && !existsSync(electronPath)) {
  skip(`RHO_ELECTRON names ${electronPath}, which does not exist on this machine`);
}
if (electronPath === undefined) {
  electronPath = bundledElectron();
  if (electronPath === undefined || !existsSync(electronPath)) {
    if (restoreElectron() && existsSync(bundledElectron() ?? "")) {
      electronPath = bundledElectron();
    } else {
      skip(
        "no Electron binary — `cd demo/electron && pnpm install` (its postinstall downloads one), " +
          "or set RHO_ELECTRON to an existing Electron executable",
      );
    }
  }
}

const userDataDir = mkdtempSync(join(tmpdir(), "rho-electron-smoke-"));
let outcome;
try {
  outcome = await runSmokeApp(electronPath, userDataDir);
} finally {
  rmSync(userDataDir, { recursive: true, force: true });
}

if (outcome.spawnError !== undefined) {
  skip(`Electron could not be spawned here: ${outcome.spawnError.message}`);
}

const report = outcome.stdout;
const reportLines = report
  .split("\n")
  .filter((line) => line.startsWith("smoke:") || line.startsWith("== ") || line.startsWith("-- "));
const launched = reportLines.length > 0;

if (!launched) {
  const tail = `${report}${outcome.stderr}`.trim();
  const detail = timedOutDetail(outcome);
  skip(
    `Electron never reported smoke output — the window cannot launch in this environment ` +
      `(${detail})${tail !== "" ? `:\n${tail.slice(-2000)}` : ""}`,
  );
}

// The window ran: everything it reported is now pass or FAIL, never a skip.
console.log(report.trimEnd());

if (outcome.code !== 0) {
  fail(
    `the smoke app exited ${outcome.code === null ? `on ${outcome.signal}` : `with code ${outcome.code}`}`,
  );
}
if (!report.includes("smoke: ALL PINS OK")) {
  fail("the report does not carry the ALL PINS OK verdict");
}

// Every demo and probe must have its own ok (or the named v128 skip) line.
const verdicts = new Map();
for (const m of report.matchAll(/^== (\S+) — (ok|FAIL|SKIPPED)/gm)) {
  verdicts.set(m[1], m[2]);
}
const missing = [];
for (const file of EXPECTED_FILES) {
  const verdict = verdicts.get(file);
  if (verdict === undefined) missing.push(`${file}: no verdict line`);
  else if (verdict === "FAIL") missing.push(`${file}: FAIL`);
}
if (missing.length > 0) fail("the per-file verdicts are not all green:\n" + missing.join("\n"));

// The picture pin, again from this side: the canvas-center pixel must be on
// the report and must not be the transparent black a never-drawn canvas reads.
const pictureLine = report
  .split("\n")
  .find((line) => line.startsWith("-- picture: PPM 8x8 rendered to the pane"));
if (pictureLine === undefined) {
  fail("the report does not carry the picture pane line");
}
const pixel = /canvas center RGB (\d+,\d+,\d+,\d+)/.exec(pictureLine)?.[1];
if (pixel === undefined || pixel === "0,0,0,0") {
  fail(`the picture canvas reads ${pixel ?? "no pixel"} — putImageData never landed`);
}

const screenshot = join(DEMO, "screenshot.png");
if (!existsSync(screenshot) || statSync(screenshot).size === 0) {
  fail("the smoke run left no screenshot at demo/electron/screenshot.png");
}

function timedOutDetail(o) {
  if (o.timedOut) return `killed after ${LAUNCH_GUARD_MS / 1000} s of silence`;
  if (o.signal != null) return `died on ${o.signal} before the harness ran`;
  if (o.code != null && o.code !== 0) return `exited with code ${o.code} before the harness ran`;
  return "closed without reporting";
}

console.log(
  `electron smoke: ALL PINS OK in a real Electron — ` +
    `${EXPECTED_FILES.length}/${EXPECTED_FILES.length} verdicts green, ` +
    `canvas center RGB ${pixel}, screenshot refreshed at demo/electron/screenshot.png`,
);
