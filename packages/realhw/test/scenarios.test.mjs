/**
 * The platform scenarios' budget legs: the
 * three scenarios re-run through the same real hosts the record
 * (`lab/results/platform-scenarios.json`, written by
 * lab/platform-scenarios.mjs — the harness and its method live there) was
 * taken with, and the record's budget lines asserted against the fresh
 * measurement. A red budget names the regression in the record's own
 * words.
 *
 * THE SPLIT. The structural laws always assert — the run's exit status,
 * the exact callback counts, the leak count, and the cross-host oracles
 * (the audio minute's checksum and the cull's visible total must equal the
 * Node runs of the same wasm byte for byte). The WALL budgets assert only
 * inside the band the record names (calibration healthy, the 1-minute load
 * average under the record's budget band, and the running machine in the
 * record's own class — a runner materially below the recording machine's
 * core count renders the same scenario slower by class, not by regression,
 * which is a skip with both counts named, never a red) — a loaded machine
 * or a machine the record never described must never turn a recorded
 * budget into a false red, and the skip says what would have been checked.
 *
 * This file is a spawn-heavy browser leg: it pays tools/load-gate.mjs's
 * pre-flight once at file load like the other spawn storms, and skips
 * whole when the machine is saturated (the failure there is a dead run,
 * not a false red).
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findBrowser, launchBrowser } from "./browser.mjs";
import { loadGateSkip } from "../../../tools/load-gate.mjs";
import {
  budgetClassGuard,
  budgetGuard,
  budgetVerdict,
  nodeAudioMinuteOracle,
  nodeFramesOracle,
  runAudioOfflineEngine,
  runAudioWorklet,
  runFramesScenario,
  compileScenario,
  AUDIO_MINUTE,
  CULL_PATH,
  DRAW_1080_FLUSH,
  DRAW_1080_SUBMISSION,
  DRAW_SHAPE,
} from "../../../lab/platform-scenarios.mjs";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const PAGE_JS = join(REPO, "packages", "realhw", "dist", "page.js");
const RECORD_JSON = join(REPO, "lab", "results", "platform-scenarios.json");

/** The committed budget record: the single source of the budget lines. Null when it is missing. */
function loadRecord() {
  if (!existsSync(RECORD_JSON)) return null;
  return JSON.parse(readFileSync(RECORD_JSON, "utf8"));
}

/** The named skip for a missing record, or false: the legs that need it cannot run without one. */
function recordSkip(record) {
  return record === null ? "the committed budget record lab/results/platform-scenarios.json is missing — run node lab/platform-scenarios.mjs --out lab/results/platform-scenarios.json to take it" : false;
}

describe("the platform scenarios' budgets (headless Chrome)", () => {
  // The skip-all close-path pin (tools/scenarios-skip.test.mjs) forces this
  // named skip in a child run; the variable can only force the skip, never
  // override the calibration guard's own verdict.
  const forcedSkip =
    process.env.RHO_REALHW_SCENARIOS_FORCE_SKIP === "1"
      ? "forced skip — the skip-all close-path pin"
      : false;
  const spawnSkip = forcedSkip !== false ? forcedSkip : loadGateSkip();
  const executable = findBrowser();
  const skip =
    spawnSkip !== false
      ? spawnSkip
      : executable === undefined
        ? "no Chrome or Chromium found (set RHO_BROWSER)"
        : existsSync(PAGE_JS)
          ? false
          : "the realhw page bundle is missing — run pnpm build";

  let browser;
  let page;
  let server;
  let url;

  /**
   * The wedge-class failure: the browser session or the renderer never
   * answered. Engine matrix run 52118493214 rode exactly this into a full
   * silent hour (a headless Chrome audio-service wedge on the deviceless
   * runner; the same leg passed at 52076514904 and 52087455405, so the
   * wedge is a transient of the runner's Chrome, not of the code). The
   * harness's send deadline is what turns the class from a silent hang
   * into these named errors. Assertion failures and page throws never
   * ride this class — a real red relaunches nothing.
   */
  function isWedgeSessionFailure(error) {
    return /never answered within|the DevTools socket never opened|the DevTools connection failed|the browser did not announce|the browser exited before it was ready|timed out loading|timed out waiting for/.test(
      String(error?.message),
    );
  }

  /** Launch the browser and open the scenario page. */
  async function openSession() {
    browser = await launchBrowser(executable);
    page = await browser.open({ url });
    await page.waitFor("window.rhoReal !== undefined");
  }

  /** Close the session; close() forces a wedged browser down when Browser.close is refused. */
  async function closeSession() {
    try {
      await page?.close();
    } catch {}
    try {
      await browser?.close();
    } catch {}
    browser = undefined;
    page = undefined;
  }

  /**
   * One relaunch per leg: a wedged session (the wedge class above) gets
   * exactly one fresh browser and one re-run — the house's re-run-once
   * law for spawn races — and a second wedge-class failure propagates
   * named. A page throw or a failed assertion never relaunches.
   */
  async function withSessionRelaunch(run) {
    try {
      return await run();
    } catch (error) {
      if (!isWedgeSessionFailure(error)) throw error;
      console.warn(
        `the leg's browser session wedged (${error.message}) — relaunching the browser once and re-running the leg`,
      );
      await closeSession();
      await openSession();
      return await run();
    }
  }

  before(async function () {
    if (skip !== false) return;
    const pageJs = readFileSync(PAGE_JS, "utf8");
    server = createServer((req, res) => {
      res.setHeader("cross-origin-opener-policy", "same-origin");
      res.setHeader("cross-origin-embedder-policy", "require-corp");
      if (req.url === "/page.js") {
        res.setHeader("content-type", "text/javascript");
        res.end(pageJs);
        return;
      }
      res.setHeader("content-type", "text/html");
      res.end(
        '<!doctype html><html><head><meta charset="utf-8"><title>rho platform scenarios</title></head><body><script src="/page.js"></script></body></html>',
      );
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${server.address().port}/`;
    try {
      await openSession();
    } catch (error) {
      if (!isWedgeSessionFailure(error)) throw error;
      console.warn(
        `the scenario page's first session wedged (${error.message}) — relaunching the browser once`,
      );
      await closeSession();
      await openSession();
    }
  });

  after(async () => {
    await closeSession();
    // A skip-all run leaves before() an early return and `server` undefined:
    // closing only what was opened is what lets the suite exit instead of
    // awaiting a server that never listened (the skip-all leg used to hang
    // to its wall timeout when this promised unconditionally).
    if (server !== undefined) {
      const listening = server;
      server = undefined;
      await new Promise((resolve) => listening.close(resolve));
    }
  });

  /**
   * Assert every budget line the record carries for these measurements,
   * guard first. A missing record is a named warn, never a crash: the
   * structural assertions above already ran, and the record legs below
   * name the missing file.
   */
  function assertBudgets(record, measured, names) {
    if (record === null) {
      console.warn(recordSkip(record));
      return;
    }
    const guard = budgetGuard();
    const classGuard = budgetClassGuard(record);
    const wallSkip = guard !== false ? guard : classGuard;
    for (const line of record.budgets) {
      if (!names.includes(line.id)) continue;
      if (line.wall === true && wallSkip !== false) {
        console.warn(`skip ${line.id}: ${wallSkip}`);
        continue;
      }
      const red = budgetVerdict(line, measured);
      assert.equal(red, null, `budget ${line.id} is red: ${red} — ${line.red}`);
    }
  }

  // Each browser leg rides the relaunch-once law: a wedged session (the
  // wedge class above) gets exactly one fresh browser and one re-run, a
  // second wedge-class failure propagates named, and a page throw or a
  // failed assertion never relaunches.
  it("scenario (a): a minute of audio callbacks with zero overruns — the offline engine and the worklet path", { skip }, () => withSessionRelaunch(async () => {
    const record = loadRecord();
    const audio = await runAudioOfflineEngine(page);
    const worklet = await runAudioWorklet(page);
    const nodeAudio = await nodeAudioMinuteOracle(compileScenario(AUDIO_MINUTE, "audio-minute"));

    // The structural laws, always: the minute happened on both halves, and
    // the samples agree with the Node oracle's byte for byte.
    assert.equal(audio.status, 0, `the offline engine's run exited ${audio.status}`);
    assert.equal(audio.live, 0, "the offline engine's run must end leak-free");
    assert.equal(audio.renderMs.length, 22500, "the offline engine must answer the minute's 22500 callbacks");
    assert.equal(worklet.callbackCount, 22500, "the worklet must answer the minute's 22500 callbacks");
    assert.equal(audio.stdout, nodeAudio.stdout, "the minute's checksum must match the Node oracle's byte for byte");

    assertBudgets(record, { scenarios: {
      audioOfflineEngine: {
        callbacks: audio.renderMs.length,
        renderOverruns: audio.renderOverruns,
        realtimeMultiple: audio.realtimeMultiple,
        checksumAgrees: audio.stdout === nodeAudio.stdout && audio.stdout.length > 0,
      },
      audioWorkletPath: {
        callbackCount: worklet.callbackCount,
        hardOverrunsAt5ms: worklet.hardOverrunsAt5ms,
        realtimeMultiple: worklet.realtimeMultiple,
      },
    } }, [
      "audio-offline-callbacks",
      "audio-offline-overruns",
      "audio-offline-realtime",
      "audio-checksum-agrees",
      "audio-worklet-callbacks",
      "audio-worklet-overruns",
      "audio-worklet-realtime",
    ]);
  }));

  it("scenario (b): the target frame rate at 1080p over the recorded draw", { skip }, () => withSessionRelaunch(async () => {
    const record = loadRecord();
    const submission = await runFramesScenario(page, DRAW_1080_SUBMISSION, "draw-1080-submission", [DRAW_SHAPE]);
    const flushed = await runFramesScenario(page, DRAW_1080_FLUSH, "draw-1080-flushed", [DRAW_SHAPE]);

    // The structural laws, always: both legs drew the generated content,
    // leak-free, and the flushed leg's first frame carried the clear color.
    assert.equal(submission.status, 0, `the submission leg exited ${submission.status}`);
    assert.equal(flushed.status, 0, `the flushed leg exited ${flushed.status}`);
    assert.equal(submission.live, 0, "the submission leg must end leak-free");
    assert.equal(flushed.live, 0, "the flushed leg must end leak-free");
    assert.match(submission.stdout, /grid 24576 ball 2304/, "the mesh unit's generated content must ride the frame");
    assert.equal(submission.stdout, flushed.stdout, "both draw legs must print the same content line");

    assertBudgets(record, { scenarios: {
      draw1080: {
        submissionMeanMs: submission.frame.meanMs,
        flushedP50Ms: flushed.frame.p50Ms,
      },
    } }, ["draw-submission-frame", "draw-flushed-frame"]);
  }));

  it("scenario (c): a stable frame rate at 200000 particles on the CPU-side cull path", { skip }, () => withSessionRelaunch(async () => {
    const record = loadRecord();
    const cull = await runFramesScenario(page, CULL_PATH, "cull-frames", []);
    const nodeCull = await nodeFramesOracle(compileScenario(CULL_PATH, "cull-frames"));
    const total = Number(cull.stdout.match(/visible-total (\d+)/)?.[1]);
    const nodeTotal = Number(nodeCull.stdout.match(/visible-total (\d+)/)?.[1]);

    // The structural laws, always: the stated particle count culled for the
    // stated frames, leak-free, the survivors equal to the Node oracle's.
    assert.equal(cull.status, 0, `the cull run exited ${cull.status}`);
    assert.equal(cull.live, 0, "the cull run must end leak-free");
    assert.equal(cull.frame.n, 300, `the cull must span 300 frames, saw ${cull.frame.n}`);
    assert.ok(!Number.isNaN(total), "the cull must report its visible total");
    assert.equal(total, nodeTotal, "the cull's survivors must match the Node oracle's");
    assert.ok(total > 0, "the rotating frustum must hold some particles");

    assertBudgets(record, { scenarios: {
      cullFrames: {
        cullMeanMs: cull.frame.meanMs,
        cullCadence: cull.cadence,
        survivorsAgree: total === nodeTotal && !Number.isNaN(total),
      },
    } }, ["cull-frame", "cull-stable-cadence", "cull-survivors-agree"]);
  }));

  it("the record's budget lines hold against the record's own measurement", { skip }, async function () {
    // The committed record is self-consistent: its budget lines, judged
    // against its own scenarios block, all pass — the budgets were true
    // when recorded. The fresh legs above re-check them live.
    const record = loadRecord();
    if (recordSkip(record) !== false) return this.skip(recordSkip(record));
    for (const line of record.budgets) {
      const red = budgetVerdict(line, record);
      assert.equal(red, null, `the committed record's own ${line.id} reads red against itself: ${red}`);
    }
  });

  it("the record names the platform facts beside the numbers", { skip }, async function () {
    const record = loadRecord();
    if (recordSkip(record) !== false) return this.skip(recordSkip(record));
    assert.match(record.loadAverageAtStart, /^\d+\.\d+ \d+\.\d+ \d+\.\d+$/, "the load must be named beside the numbers");
    assert.match(record.method, /22500 128-frame audio callbacks/, "the audio scenario's shape must be named");
    assert.match(record.method, /1920x1080/, "the draw scenario's shape must be named");
    assert.match(record.method, /200000 half-float-packed particles/, "the cull scenario's shape must be named");
    assert.ok(record.machine.cores > 0, "the machine line must carry the core count");
    assert.ok(record.browser.flags.includes("--use-angle=swiftshader"), "the GL backend must be named");
    // The WebGPU probe rides the record: the adapter answer, and with it
    // the reason no frame-rate budget rides WebGPU (the recorded WebGPU
    // sessions are byte-scale compute dispatches — no recorded draw exists
    // at frame scale).
    assert.ok(record.webgpuAdapter !== undefined, "the WebGPU adapter probe must ride the record");
  });
});
