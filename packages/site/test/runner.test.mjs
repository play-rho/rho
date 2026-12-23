import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { SHARED_COPY } from "../src/assets/i18n.ts";

/**
 * The run worker's round-trip laws, driven through `viaWorker` with a fake
 * Worker (Node strips the runner's types; the playground core import stays
 * real) and a mocked timer pair, so every ordering is exact ticks rather
 * than wall-clock margins. The worker path answers the posted result; a
 * worker whose script fails falls back to `runInPlace` with its OWN full
 * limit — the failed attempt's stale timer is retired, the fallback is
 * raced against `limitMs`, and a fallback that never settles reports
 * `timedOut` like a worker run would.
 */

/** The fake Worker: records the post, answers through test-driven events. */
class FakeWorker {
  static last = null;
  constructor() {
    FakeWorker.last = this;
    this.posted = undefined;
    this.terminated = false;
    this.onmessage = null;
    this.onerror = null;
  }
  postMessage(msg) {
    this.posted = msg;
  }
  terminate() {
    this.terminated = true;
  }
  /** The worker script failed to load: fire the error event. */
  failScript() {
    this.onerror?.({ preventDefault() {} });
  }
  /** The worker run finished: deliver its result. */
  answer(result) {
    this.onmessage?.({ data: { id: 0, result } });
  }
}

const withFakeWorker = (body) => {
  const real = globalThis.Worker;
  globalThis.Worker = FakeWorker;
  return Promise.resolve(body()).finally(() => {
    globalThis.Worker = real;
    FakeWorker.last = null;
  });
};

/**
 * Replace setTimeout/clearTimeout with a manual clock: `tick(ms)` advances
 * time and fires every due callback in due order. Everything the runner
 * schedules — and everything the test schedules — lands on this clock.
 */
function mockTimers() {
  const callbacks = new Map();
  let now = 0;
  let nextId = 1;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = (fn, ms) => {
    const id = nextId++;
    callbacks.set(id, { fn, at: now + (ms ?? 0), seq: id });
    return id;
  };
  globalThis.clearTimeout = (id) => {
    callbacks.delete(id);
  };
  const fireDue = (target) => {
    // Event-driven: jump to each due callback's time in order, so callbacks
    // scheduled BY a due callback (the fallback's own clock, the restarted
    // limit) land on the same clock and fire when their time comes.
    for (;;) {
      const due = [...callbacks.values()]
        .filter((entry) => entry.at <= target)
        .sort((a, b) => a.at - b.at || a.seq - b.seq);
      const entry = due[0];
      if (entry === undefined) break;
      now = Math.max(now, entry.at);
      callbacks.delete(entry.seq);
      entry.fn();
    }
    now = Math.max(now, target);
  };
  return {
    tick(ms) {
      fireDue(now + ms);
    },
    pending() {
      return callbacks.size;
    },
    restore() {
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
    },
  };
}

const WASM = new Uint8Array([0, 97, 115, 109]);
const OK = { ok: true, value: "7" };
const TIMED_OUT = { ok: false, timedOut: true };

describe("viaWorker: the run worker round trip", () => {
  afterEach(() => {
    FakeWorker.last = null;
  });

  it("a working worker answers the posted result and is terminated", async () => {
    const { viaWorker } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const run = viaWorker(WASM, 5000, { source: "fn main() -> i32 { 7 }" }, async () => {
        throw new Error("the fallback must not run when the worker answers");
      });
      const worker = FakeWorker.last;
      assert.ok(worker !== null, "the worker was constructed");
      assert.equal(worker.posted.id, 0, "the request carries id 0");
      assert.equal(worker.posted.source, "fn main() -> i32 { 7 }");
      worker.answer(OK);
      assert.deepEqual(await run, OK);
      assert.equal(worker.terminated, true, "the worker is stopped after the answer");
    });
  });

  it("a failed worker script falls back in place and publishes the in-place result", async () => {
    const { viaWorker } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const run = viaWorker(WASM, 5000, {}, async () => OK);
      FakeWorker.last.failScript();
      assert.deepEqual(await run, OK, "the in-place result rides through");
      assert.equal(FakeWorker.last.terminated, true, "the failed worker is stopped");
    });
  });

  it("a never-settling fallback reports timedOut at the limit", async () => {
    const { viaWorker } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const clock = mockTimers();
      try {
        const run = viaWorker(WASM, 1000, {}, () => new Promise(() => {}));
        FakeWorker.last.failScript();
        clock.tick(2000);
        assert.deepEqual(await run, TIMED_OUT, "the raced limit answers timedOut");
        assert.equal(FakeWorker.last.terminated, true);
        assert.equal(clock.pending(), 0, "no timer dangles past the answer");
      } finally {
        clock.restore();
      }
    });
  });

  it("a worker answer arriving after the timed-out limit is ignored", async () => {
    // The limit resolves first and terminates the worker; a result the
    // (real or fake) worker still manages to deliver afterwards lands on a
    // settled run — the finish guard keeps the first result, the promise
    // never re-resolves, and no timer is revived.
    const { viaWorker } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const clock = mockTimers();
      try {
        const run = viaWorker(WASM, 1000, {}, async () => {
          throw new Error("the fallback must not run after a worker timeout");
        });
        const worker = FakeWorker.last;
        clock.tick(1000);
        assert.deepEqual(await run, TIMED_OUT, "the limit answers first");
        assert.equal(worker.terminated, true, "the worker is stopped at the limit");
        worker.answer(OK);
        assert.deepEqual(await run, TIMED_OUT, "the promise keeps the timed-out result");
        assert.equal(clock.pending(), 0, "no timer dangles after the late answer");
      } finally {
        clock.restore();
      }
    });
  });

  it("the fallback is raced against its OWN full limit: the failed attempt's stale timer cannot cut the window short", async () => {
    const { viaWorker } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const clock = mockTimers();
      try {
        // The script fails at tick 150 — the attempt spent 150 of the 1000 —
        // and the in-place run needs 900 ticks from its own start. Under the
        // fresh window it finishes at tick 1050, before the restarted limit
        // at 1150; a stale timer would have fired at 1000 and answered
        // timedOut while the run was still going.
        let resolveFallback;
        const run = viaWorker(
          WASM,
          1000,
          {},
          () =>
            new Promise((resolve) => {
              setTimeout(() => {
                resolveFallback = resolve;
              }, 900);
            }),
        );
        const worker = FakeWorker.last;
        setTimeout(() => worker.failScript(), 150);
        clock.tick(1000); // the stale limit is retired at 150; the fallback clock starts
        clock.tick(50); // the fallback's own 900-tick timer is due at 1050
        assert.ok(resolveFallback !== undefined, "the fallback window was not cut short");
        resolveFallback(OK);
        await Promise.resolve(); // the finish microtask retires the restarted limit
        clock.tick(2000);
        assert.deepEqual(await run, OK, "the in-place result beats the restarted limit");
        assert.equal(worker.terminated, true);
        assert.equal(clock.pending(), 0, "the restarted limit timer was retired with the answer");
      } finally {
        clock.restore();
      }
    });
  });
});

describe("the three named time caps", () => {
  it("carries three distinct, positive, named ceilings, the run one keeping its original name", async () => {
    const { DOWNLOAD_LIMIT_MS, COMPILE_LIMIT_MS, RUN_LIMIT_MS, DEFAULT_LIMIT_MS } = await import("../src/assets/runner.ts");
    assert.equal(typeof DOWNLOAD_LIMIT_MS, "number", "the download ceiling is a number");
    assert.equal(typeof COMPILE_LIMIT_MS, "number", "the compile ceiling is a number");
    assert.equal(typeof RUN_LIMIT_MS, "number", "the run ceiling is a number");
    assert.ok(DOWNLOAD_LIMIT_MS > 0 && COMPILE_LIMIT_MS > 0 && RUN_LIMIT_MS > 0, "every ceiling is positive");
    assert.equal(
      new Set([DOWNLOAD_LIMIT_MS, COMPILE_LIMIT_MS, RUN_LIMIT_MS]).size,
      3,
      "the three ceilings are distinct — each is its own decision",
    );
    assert.equal(DEFAULT_LIMIT_MS, RUN_LIMIT_MS, "the runner's original single limit is the run ceiling");
  });

  it("the download cap races a hung engine download and rejects with its own error at the limit", async () => {
    const { withDownloadCap, DownloadCapError, DOWNLOAD_LIMIT_MS } = await import("../src/assets/runner.ts");
    const clock = mockTimers();
    try {
      // A load that never settles: the ceiling answers first, naming itself.
      const hung = withDownloadCap(() => new Promise(() => {}));
      const refusal = clock.tick(DOWNLOAD_LIMIT_MS);
      await assert.rejects(hung, (error) => {
        assert.ok(error instanceof DownloadCapError, "the breach is a DownloadCapError");
        assert.equal(error.limitMs, DOWNLOAD_LIMIT_MS, "the error carries its ceiling");
        assert.match(error.message, /15\d\d\d|15000/, "the error's text names the window");
        return true;
      });
      assert.equal(refusal, undefined);
      // A load that settles before the ceiling wins the race whole.
      const settled = await withDownloadCap(() => Promise.resolve("engine"), DOWNLOAD_LIMIT_MS);
      assert.equal(settled, "engine", "a timely download rides through");
      // A different window, same race: the configurable ceiling holds.
      const quick = withDownloadCap(() => new Promise(() => {}), 50);
      clock.tick(50);
      await assert.rejects(quick, (error) => error instanceof DownloadCapError && error.limitMs === 50);
    } finally {
      clock.restore();
    }
  });

  it("the compile ceiling's check is a strict over-the-line measurement", async () => {
    const { compileOverrunsCeiling, COMPILE_LIMIT_MS } = await import("../src/assets/runner.ts");
    assert.equal(compileOverrunsCeiling(COMPILE_LIMIT_MS - 1), false, "under the ceiling is not over");
    assert.equal(compileOverrunsCeiling(COMPILE_LIMIT_MS), false, "at the ceiling is not over");
    assert.equal(compileOverrunsCeiling(COMPILE_LIMIT_MS + 1), true, "past the ceiling is over");
    assert.equal(compileOverrunsCeiling(1, 10), false, "the ceiling is configurable downward");
  });

  it("each cap's message is pinned, in both languages, and the compile hang's is its own", () => {
    // The three caps' copy keys, exactly as the card engines show them:
    // the run ceiling's long-standing message, and the download and
    // compile ceilings' own lines. The compile message must not be the
    // run timeout's — a hung compile reads differently from a looping run.
    const runEn = SHARED_COPY.en["card.stopped"];
    const downloadEn = SHARED_COPY.en["card.cap.download"];
    const compileEn = SHARED_COPY.en["card.cap.compile"];
    assert.match(runEn, /^Stopped: the program did not finish within \{seconds\} seconds\.$/, "the run cap's message");
    assert.match(
      downloadEn,
      /^Stopped: the compiler engine took longer than \{seconds\} seconds to download/,
      "the download cap's message",
    );
    assert.match(
      compileEn,
      /^Stopped: compiling took longer than the \{seconds\}-second ceiling, so the run did not start\.$/,
      "the compile cap's message",
    );
    for (const message of [runEn, downloadEn, compileEn]) {
      assert.ok(!message.includes("undefined"), "every cap's message renders its seconds");
    }
    assert.notEqual(compileEn, runEn, "the compile hang's message is its own, not the run timeout's");
    assert.notEqual(downloadEn, runEn, "the download cap's message is its own");
    assert.notEqual(downloadEn, compileEn, "the download and compile messages are distinct");
    assert.equal(typeof SHARED_COPY.zh["card.stopped"], "string");
    assert.match(SHARED_COPY.zh["card.cap.download"], /下载/, "the download cap speaks Chinese too");
    assert.match(SHARED_COPY.zh["card.cap.compile"], /编译/, "the compile cap speaks Chinese too");
    assert.notEqual(SHARED_COPY.zh["card.cap.compile"], SHARED_COPY.zh["card.stopped"], "zh compile message is its own");
  });
});
