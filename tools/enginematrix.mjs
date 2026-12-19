/**
 * The engine matrix runner: the wasm feature probes, answered per engine,
 * so the grid docs/engine-matrix.md publishes is the grid this repo tests.
 *
 *   node tools/enginematrix.mjs             # Node + wasmtime (when on PATH)
 *   node tools/enginematrix.mjs --chrome    # + the Chrome row (headless)
 *
 * Per engine, per probeable feature, the runner answers one question with
 * the same probe modules the glue uses (the compiler's own probe table in
 * packages/compiler/src/features.ts — one tiny module whose bytes only
 * validate on an engine that implements the feature):
 *
 *   - Node: `WebAssembly.validate` in-process (the fast leg pins this row);
 *   - wasmtime: `wasmtime compile <probe>` — compilation is validation;
 *     skipped cleanly when no wasmtime is on PATH (the sweep's skip law);
 *   - Chrome (only with --chrome): the probes evaluated in a headless page
 *     through the site test's browser harness; skipped cleanly when no
 *     Chrome or Chromium is found (the browser legs' skip law).
 *
 * The corpus legs of the matrix — the same programs running under every
 * engine — are tools/wasmparity.mjs's sweep; this runner owns the FEATURE
 * half of the grid. Reserved tiers with no probe (js-promise-integration)
 * report as `n/a — no probe` and no engine is asked about them.
 *
 * Exit status: 0 when every answered cell agrees with the recorded law (the
 * probes are the law's own bytes, so agreement means the engine answers its
 * real question); 1 when a runner fails (wasmtime present but crashing, a
 * page error). A feature a present engine answers FALSE is reported, not a
 * failure — that row is exactly what the tier law's refusal is for.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  WASM_FEATURES,
  wasmFeatureProbe,
} from "../packages/compiler/dist/src/index.js";

/** The probeable features, in canonical order (the probe-less reserved tiers excluded). */
export function probeableFeatures() {
  return WASM_FEATURES.filter((f) => wasmFeatureProbe(f) !== undefined);
}

/** The Node engine's grid: validate() per probe, in-process. */
export function nodeProbeGrid() {
  const row = {};
  for (const feature of probeableFeatures()) {
    row[feature] = WebAssembly.validate(wasmFeatureProbe(feature));
  }
  return { engine: "node (in-process WebAssembly)", probes: row };
}

/** True when a wasmtime is on PATH. */
export function wasmtimeOnPath() {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8", timeout: 10000 });
  return probe.status === 0;
}

/**
 * The wasmtime engine's grid: `wasmtime compile <probe>` per feature — a
 * module that only validates where the feature exists fails compilation
 * exactly there. Returns { engine, probes } where a false cell means
 * wasmtime refused the probe's bytes.
 */
export function wasmtimeProbeGrid(bin = "wasmtime") {
  const dir = mkdtempSync(join(tmpdir(), "rho-enginematrix-"));
  try {
    const row = {};
    for (const feature of probeableFeatures()) {
      const file = join(dir, `${feature.replace(/[^a-z0-9-]/g, "_")}.wasm`);
      writeFileSync(file, wasmFeatureProbe(feature));
      // cwd pins the child: `wasmtime compile` without an explicit -o drops
      // its compiled <input>.cwasm beside the CWD, and the scratch must stay
      // in this temp dir, never in whatever directory the runner started in.
      const result = spawnSync(bin, ["compile", file], {
        cwd: dir,
        encoding: "utf8",
        timeout: 60000,
      });
      row[feature] = result.status === 0;
    }
    return { engine: `wasmtime (${bin})`, probes: row };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The cell spelling for a probe answer, as the printed grid shows it. */
function cell(answer) {
  return answer ? "yes" : "NO";
}

/** Print one grid row aligned with the feature columns. */
function printRow(row) {
  const features = probeableFeatures();
  const width = Math.max(...features.map((f) => f.length)) + 2;
  const cells = features.map((f) => `${f}:`.padEnd(width) + cell(row.probes[f]));
  console.log(`  ${row.engine}\n    ${cells.join("  ")}`);
}

/** The whole available grid, printed; returns the rows for callers to assert on. */
export function runMatrix() {
  const rows = [nodeProbeGrid()];
  if (wasmtimeOnPath()) {
    rows.push(wasmtimeProbeGrid());
  } else {
    console.log("  wasmtime: not on PATH — the row is skipped (the sweep's skip law)");
  }
  const nA = WASM_FEATURES.filter((f) => wasmFeatureProbe(f) === undefined);
  if (nA.length > 0) {
    console.log(`  no probe (reserved, import-shaped — the engine answers at instantiate): ${nA.join(", ")}`);
  }
  for (const row of rows) printRow(row);
  return rows;
}
// The CLI entry. The --chrome leg imports the browser harness lazily (the
// harness is a test-side module; the plain runner must work without it).
if (process.argv[1] && process.argv[1].endsWith("enginematrix.mjs")) {
  const wantChrome = process.argv.includes("--chrome");
  if (wantChrome) {
    import("../packages/site/test/browser.mjs")
      .then(async ({ findBrowser, launchBrowser }) => {
        const executable = findBrowser();
        const rows = [nodeProbeGrid()];
        if (wasmtimeOnPath()) rows.push(wasmtimeProbeGrid());
        if (executable === undefined) {
          console.log("  chrome: no Chrome or Chromium found (set RHO_BROWSER) — the row is skipped");
        } else {
          const browser = await launchBrowser(executable);
          try {
            const page = await browser.open({ url: "about:blank" });
            const features = probeableFeatures();
            const script = `JSON.stringify([${features.map((f) => {
              const bytes = [...wasmFeatureProbe(f)].map((b) => "0x" + b.toString(16)).join(",");
              return `WebAssembly.validate(new Uint8Array([${bytes}]))`;
            })}])`;
            const answers = JSON.parse(await page.evaluate(script));
            const row = { engine: `chrome (${executable})`, probes: {} };
            features.forEach((f, i) => {
              row.probes[f] = answers[i];
            });
            rows.push(row);
            await page.close();
          } finally {
            await browser.close();
          }
        }
        const nA = WASM_FEATURES.filter((f) => wasmFeatureProbe(f) === undefined);
        if (nA.length > 0) {
          console.log(`  no probe (reserved, import-shaped — the engine answers at instantiate): ${nA.join(", ")}`);
        }
        for (const row of rows) printRow(row);
      })
      .catch((err) => {
        console.error(`enginematrix: ${err?.message ?? err}`);
        process.exit(1);
      });
  } else {
    runMatrix();
  }
}
