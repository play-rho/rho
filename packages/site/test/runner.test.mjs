import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SHARED_COPY } from "../src/assets/i18n.ts";

// The runner now imports its pool sibling the TypeScript way
// (`./worker-pool.js`), and the interop engine imports several siblings
// that way: the same resolve hook i18n-lookup.test.mjs registers maps the
// sibling spellings onto the .ts sources for this file only.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".js") && context.parentURL?.includes("/src/assets/")) {
      const sibling = (ext) => fileURLToPath(new URL(specifier.replace(/\.js$/, ext), context.parentURL));
      if (!existsSync(sibling(".js")) && existsSync(sibling(".ts"))) {
        return nextResolve(specifier.replace(/\.js$/, ".ts"), context);
      }
    }
    return nextResolve(specifier, context);
  },
});

/**
 * The run worker's round-trip laws, driven through `viaWorker` with a fake
 * Worker (Node strips the runner's types; the playground core import stays
 * real) and a mocked timer pair, so every ordering is exact ticks rather
 * than wall-clock margins. The worker comes from the page's pool: the first
 * run spawns, a clean run's worker becomes the pool's spare and the next
 * run rides it, and the killability law stops a worker that hit its time
 * limit or errored — that worker is terminated and never recycled. The
 * worker is the ONLY execution path: a page without workers, a spawn that
 * threw, or a worker whose script fails is a named refusal
 * (`runtimeError`), never an in-place run — the visitor program never runs
 * on the page thread, where no timer can preempt a synchronous infinite
 * `main`. Dispose answers only the spare slot — a run still in flight
 * settles normally and its worker re-parks — and `kill` is idempotent on an
 * already-stopped worker: the second call finds it stopped, changes
 * nothing, throws nothing. The interop boundary call rides the same pool
 * under the same law, with its own four faces: the clean recycle, the call
 * ceiling, a spawn that cannot start, and a script that fails to load.
 */

/** The fake Worker: records the post, answers through test-driven events. */
class FakeWorker {
  static last = null;
  static constructed = 0;
  constructor() {
    FakeWorker.last = this;
    FakeWorker.constructed += 1;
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
  FakeWorker.constructed = 0;
  return Promise.resolve(body()).finally(() => {
    globalThis.Worker = real;
    FakeWorker.last = null;
  });
};

/** Both pools emptied between cases: a test starts cold, no spare carried over. */
const resetPools = async () => {
  const { runWorkerPool } = await import("../src/assets/runner.ts");
  const { interopWorkerPool } = await import("../src/assets/interop.ts");
  runWorkerPool.dispose();
  interopWorkerPool.dispose();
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
  afterEach(async () => {
    FakeWorker.last = null;
    await resetPools();
  });

  it("a working worker answers the posted result and is recycled, not stopped", async () => {
    const { viaWorker } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const run = viaWorker(WASM, 5000, { source: "fn main() -> i32 { 7 }" });
      const worker = FakeWorker.last;
      assert.ok(worker !== null, "the worker was constructed");
      assert.equal(worker.posted.id, 0, "the request carries id 0");
      assert.equal(worker.posted.source, "fn main() -> i32 { 7 }");
      worker.answer(OK);
      assert.deepEqual(await run, OK);
      assert.equal(
        worker.terminated,
        false,
        "the clean run's worker is not stopped: the pool recycles it as the next run's spare",
      );
    });
  });

  it("a worker whose script fails refuses by name — the page never runs the program in place", async () => {
    const { viaWorker } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const run = viaWorker(WASM, 5000, {});
      FakeWorker.last.failScript();
      const result = await run;
      assert.equal(result.ok, false, "the run does not answer ok");
      assert.match(result.runtimeError, /worker failed to load/, "the refusal names the failed worker");
      assert.equal(FakeWorker.last.terminated, true, "the failed worker is stopped");
    });
  });

  it("a host without workers refuses by name, no worker constructed", async () => {
    const { viaWorker } = await import("../src/assets/runner.ts");
    // No Worker global at all (the real global is restored by withFakeWorker;
    // here the test runs without it — Node carries no Worker, the browser
    // floor's absence).
    const run = viaWorker(WASM, 5000, {});
    const result = await run;
    assert.equal(result.ok, false, "the run does not answer ok");
    assert.match(result.runtimeError, /needs workers/, "the refusal names the missing worker support");
  });

  it("a worker answer arriving after the timed-out limit is ignored", async () => {
    // The limit resolves first and kills the worker; a result the (real or
    // fake) worker still manages to deliver afterwards lands on a settled
    // run — the finish guard keeps the first result, the promise never
    // re-resolves, no timer is revived, and the killed worker is never
    // handed back to the pool on the strength of a late answer.
    const { viaWorker } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const clock = mockTimers();
      try {
        const run = viaWorker(WASM, 1000, {});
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
});

describe("the run worker pool: one spare, the killability law over it", () => {
  afterEach(async () => {
    FakeWorker.last = null;
    await resetPools();
  });

  it("a clean run's worker becomes the spare and the next run rides it without a new spawn", async () => {
    const { viaWorker } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const first = viaWorker(WASM, 5000, {});
      const firstWorker = FakeWorker.last;
      assert.equal(FakeWorker.constructed, 1, "the cold pool spawned once");
      firstWorker.answer(OK);
      assert.deepEqual(await first, OK);
      assert.equal(firstWorker.terminated, false, "the clean worker is kept");

      const second = viaWorker(WASM, 5000, {});
      assert.equal(FakeWorker.constructed, 1, "the spare was handed out — no second spawn");
      assert.equal(FakeWorker.last, firstWorker, "the next run rides the same worker");
      const OK2 = { ok: true, value: "8" };
      firstWorker.answer(OK2);
      assert.deepEqual(await second, OK2, "the recycled worker answers end to end");
      assert.equal(firstWorker.terminated, false, "and goes back to the spare slot again");
    });
  });

  it("the killability law: a timed-out run's worker is terminated and never recycled", async () => {
    const { viaWorker } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const clock = mockTimers();
      try {
        const run = viaWorker(WASM, 1000, {});
        const deadWorker = FakeWorker.last;
        clock.tick(1000);
        assert.deepEqual(await run, TIMED_OUT, "the limit answers");
        assert.equal(deadWorker.terminated, true, "the timed-out worker is stopped");

        const next = viaWorker(WASM, 5000, {});
        assert.equal(FakeWorker.constructed, 2, "the pool spawned fresh — the dead worker is not handed out");
        assert.notEqual(FakeWorker.last, deadWorker, "no later run inherits the worker that ignored its limit");
        FakeWorker.last.answer(OK);
        assert.deepEqual(await next, OK);
      } finally {
        clock.restore();
      }
    });
  });

  it("the killability law: a worker whose script failed is stopped and never enters the spare", async () => {
    const { viaWorker } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const failed = viaWorker(WASM, 5000, {});
      const deadWorker = FakeWorker.last;
      deadWorker.failScript();
      await failed;
      assert.equal(deadWorker.terminated, true, "the errored worker is stopped at the error");

      const next = viaWorker(WASM, 5000, {});
      assert.equal(FakeWorker.constructed, 2, "the pool spawned fresh — an errored worker is not recycled");
      assert.notEqual(FakeWorker.last, deadWorker);
      FakeWorker.last.answer(OK);
      await next;
    });
  });

  it("a clean spare that dies while idle is dropped: the next run spawns fresh", async () => {
    const { viaWorker } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const first = viaWorker(WASM, 5000, {});
      const spare = FakeWorker.last;
      spare.answer(OK);
      await first;
      assert.equal(spare.terminated, false, "the clean worker was parked as the spare");

      // The spare's script dies while it idles (the pool keeps the idle
      // error handler): the pool must not hand it to a later run.
      spare.failScript();
      assert.equal(spare.terminated, true, "the dead spare is stopped");
      const next = viaWorker(WASM, 5000, {});
      assert.equal(FakeWorker.constructed, 2, "the pool rebuilt the spare lazily");
      assert.notEqual(FakeWorker.last, spare);
      FakeWorker.last.answer(OK);
      await next;
    });
  });

  it("two overlapping clean runs leave one spare; the surplus clean worker stops", async () => {
    const { viaWorker } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const a = viaWorker(WASM, 5000, {});
      const workerA = FakeWorker.last;
      const b = viaWorker(WASM, 5000, {});
      const workerB = FakeWorker.last;
      assert.equal(FakeWorker.constructed, 2, "no spare at hand-out time: two spawns");
      assert.notEqual(workerA, workerB);

      workerA.answer(OK);
      await a;
      assert.equal(workerA.terminated, false, "the first clean worker becomes the spare");
      workerB.answer(OK);
      await b;
      assert.equal(workerB.terminated, true, "the pool keeps ONE idle worker: the surplus stops");
      assert.equal(workerA.terminated, false, "the spare survives the surplus's stop");

      const firstPost = workerA.posted;
      const third = viaWorker(WASM, 5000, {});
      assert.equal(FakeWorker.constructed, 2, "the third run rides the spare — no third spawn");
      // The spare is handed out, not constructed: the request lands on the
      // worker that came back clean, and only its answer settles the run.
      assert.notEqual(workerA.posted, firstPost, "the third run's request was posted to the spare");
      workerA.answer(OK);
      assert.deepEqual(await third, OK, "the recycled spare answers end to end");
    });
  });

  it("dispose stops the idle spare and the next run spawns fresh", async () => {
    const { viaWorker, runWorkerPool } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const first = viaWorker(WASM, 5000, {});
      const spare = FakeWorker.last;
      spare.answer(OK);
      await first;

      runWorkerPool.dispose();
      assert.equal(spare.terminated, true, "dispose stops the parked worker");
      const next = viaWorker(WASM, 5000, {});
      assert.equal(FakeWorker.constructed, 2, "the pool is cold after dispose");
      FakeWorker.last.answer(OK);
      await next;
    });
  });

  it("dispose while a run is in flight stops only the spare: the pending run settles and its worker re-parks", async () => {
    // Dispose answers only the spare slot — nothing it does touches a
    // worker a caller holds. With one run in flight and another worker
    // parked as the spare, dispose stops the parked worker, the in-flight
    // run's promise still settles RESOLVED with its worker's answer (the
    // pool never rejects a handed-out run), and the answered worker is
    // released into the emptied pool — it re-parks as the spare and the
    // next run rides it without a new spawn.
    const { viaWorker, runWorkerPool } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const first = viaWorker(WASM, 5000, {});
      const workerA = FakeWorker.last;
      workerA.answer(OK);
      assert.deepEqual(await first, OK);
      assert.equal(workerA.terminated, false, "workerA is parked as the spare");

      // workerA leaves the spare slot for the second run (in flight); a
      // third run spawns fresh and its clean answer parks it — one worker
      // in flight, one parked, two spawns in the pool's whole life.
      const second = viaWorker(WASM, 5000, {});
      assert.equal(FakeWorker.last, workerA, "the second run rode the spare — no second spawn");
      const secondPost = workerA.posted;
      const third = viaWorker(WASM, 5000, {});
      const workerC = FakeWorker.last;
      assert.equal(FakeWorker.constructed, 2, "no spare at hand-out time: the third run spawned fresh");
      assert.notEqual(workerC, workerA);
      workerC.answer(OK);
      assert.deepEqual(await third, OK);
      assert.equal(workerC.terminated, false, "the third worker is parked as the spare");
      assert.equal(workerA.terminated, false, "the second run's worker is in flight");

      runWorkerPool.dispose();
      assert.equal(workerC.terminated, true, "dispose stops the parked spare even while a run is in flight");
      assert.equal(workerA.terminated, false, "dispose never touches a worker a caller holds");

      workerA.answer(OK);
      assert.deepEqual(await second, OK, "the pending run settles resolved with its worker's answer");

      const next = viaWorker(WASM, 5000, {});
      assert.equal(FakeWorker.constructed, 2, "no new spawn: the settled run's worker re-parked as the spare");
      assert.notEqual(workerA.posted, secondPost, "the next run's request landed on the re-parked worker");
      workerA.answer(OK);
      await next;
    });
  });

  it("kill on an already-stopped worker is idempotent: no throw, no double-terminate corruption", async () => {
    // kill is the pool's unconditional stop: the first call terminates the
    // worker and clears the spare slot if it held it; a second call on the
    // same worker finds it already stopped and the slot already empty —
    // nothing throws, the state does not double-apply, and the killed
    // workers are never handed back out.
    const { WorkerPool } = await import("../src/assets/worker-pool.ts");
    await withFakeWorker(async () => {
      const pool = new WorkerPool(() => new FakeWorker());

      // Kill a worker the pool never parked, twice over.
      const lonely = pool.acquire();
      assert.ok(lonely !== undefined, "the cold pool spawned once");
      pool.kill(lonely);
      pool.kill(lonely);
      assert.equal(lonely.terminated, true, "the untracked worker stopped at the first kill");

      // Kill the parked spare, then kill it again: the first kill stops it
      // and empties the spare slot, the second finds both already done.
      const parked = pool.acquire();
      assert.ok(parked !== undefined);
      pool.release(parked);
      assert.equal(parked.terminated, false, "the released worker parked clean");
      pool.kill(parked);
      assert.equal(parked.terminated, true, "the first kill stopped the parked worker");
      pool.kill(parked);
      assert.equal(parked.terminated, true, "the second kill found the worker already stopped");

      // The pool is cold and honest: the next acquire spawns fresh, and
      // neither killed worker is handed out.
      const next = pool.acquire();
      assert.ok(next !== undefined);
      assert.equal(FakeWorker.constructed, 3, "the spawn counter saw every fresh spawn");
      assert.notEqual(next, lonely, "no killed worker is handed back out");
      assert.notEqual(next, parked, "no killed worker is handed back out");
      assert.equal(next.terminated, false, "the fresh spawn is alive");
    });
  });
});

describe("the interactive run through the pool", () => {
  afterEach(async () => {
    FakeWorker.last = null;
    await resetPools();
  });

  it("a clean interactive run recycles its worker and the line protocol still rounds", async () => {
    const { runInteractiveInWorker } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const lines = [];
      const run = runInteractiveInWorker(WASM, 5000, {
        onLine: async (printed) => {
          lines.push(printed);
          return "Ada";
        },
      });
      const worker = FakeWorker.last;
      assert.equal(worker.posted.interactive, true, "the request carries the interactive flag");

      // The program asks for a line; the page answers and the clock rearms.
      worker.onmessage?.({ data: { id: 0, kind: "line", printed: "What is your name? " } });
      await new Promise((resolve) => setTimeout(resolve, 0)); // the onLine chain's microtasks, then the reply's post
      assert.deepEqual(lines, ["What is your name? "], "the ask reached the page's onLine");
      assert.deepEqual(worker.posted, { id: 0, kind: "line", text: "Ada" }, "the page's line went back");

      worker.answer(OK);
      assert.deepEqual(await run, OK, "the interactive result rides through");
      assert.equal(worker.terminated, false, "the clean interactive run's worker is recycled");

      const second = runInteractiveInWorker(WASM, 5000, { onLine: async () => null });
      assert.equal(FakeWorker.constructed, 1, "the next interactive run rides the spare");
      FakeWorker.last.answer(OK);
      await second;
    });
  });

  it("the killability law holds on the interactive path: a timed-out run's worker is never recycled", async () => {
    const { runInteractiveInWorker } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const clock = mockTimers();
      try {
        // The program parks forever at the shim; the page never answers a
        // line, the clock runs out, the worker dies.
        const run = runInteractiveInWorker(WASM, 1000, {
          onLine: () => new Promise(() => {}),
        });
        const deadWorker = FakeWorker.last;
        clock.tick(1000);
        assert.deepEqual(await run, TIMED_OUT, "the compute ceiling answers");
        assert.equal(deadWorker.terminated, true, "the parked run's worker is stopped");

        const next = runInteractiveInWorker(WASM, 5000, { onLine: async () => null });
        assert.equal(FakeWorker.constructed, 2, "the pool spawned fresh for the next run");
        assert.notEqual(FakeWorker.last, deadWorker);
        FakeWorker.last.answer(OK);
        await next;
      } finally {
        clock.restore();
      }
    });
  });

  it("the line ask's page-side failure answers EOF, not an error: the run carries on", async () => {
    const { runInteractiveInWorker } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const run = runInteractiveInWorker(WASM, 5000, {
        onLine: async () => {
          throw new Error("the page's line source failed");
        },
      });
      const worker = FakeWorker.last;
      worker.onmessage?.({ data: { id: 0, kind: "line", printed: "name? " } });
      await new Promise((resolve) => setTimeout(resolve, 0)); // the onLine chain's microtasks, then the reply's post
      assert.deepEqual(
        worker.posted,
        { id: 0, kind: "line", text: null },
        "a rejecting onLine answers EOF for the program — the page-side failure never becomes the run's error",
      );
      worker.answer(OK);
      assert.deepEqual(await run, OK, "the run carries on past the failed line");
      assert.equal(worker.terminated, false, "the clean run's worker is recycled");
    });
  });

  it("a message with no result ends the run with the protocol refusal, and its worker still parks", async () => {
    const { runInteractiveInWorker } = await import("../src/assets/runner.ts");
    await withFakeWorker(async () => {
      const run = runInteractiveInWorker(WASM, 5000, { onLine: async () => null });
      const worker = FakeWorker.last;
      // A worker message that is neither a line ask's reply carrier nor a
      // result — protocol garbage — ends the run with the spelled refusal.
      worker.onmessage?.({ data: { id: 0 } });
      assert.deepEqual(
        await run,
        { ok: false, runtimeError: "the interactive run ended without a result" },
        "the protocol refusal, spelled",
      );
      assert.equal(
        worker.terminated,
        false,
        "the protocol refusal is not a killability failure — the worker answered, so it parks",
      );
      const next = runInteractiveInWorker(WASM, 5000, { onLine: async () => null });
      assert.equal(FakeWorker.constructed, 1, "the next run rides the parked worker");
      FakeWorker.last.answer(OK);
      await next;
    });
  });

  it("the interactive flavor refuses by name: a page without workers, and a script that fails to load", async () => {
    const { runInteractiveInWorker } = await import("../src/assets/runner.ts");
    // No Worker global at all (Node carries none natively — the browser
    // floor's absence): the interactive refusal names its own flavor.
    const noWorker = await runInteractiveInWorker(WASM, 5000, { onLine: async () => null });
    assert.deepEqual(
      noWorker,
      { ok: false, runtimeError: "the interactive run needs workers, which this page does not have" },
      "the no-worker refusal names the interactive flavor",
    );
    await withFakeWorker(async () => {
      const run = runInteractiveInWorker(WASM, 5000, { onLine: async () => null });
      const worker = FakeWorker.last;
      worker.failScript();
      assert.deepEqual(
        await run,
        { ok: false, runtimeError: "the interactive run's worker failed to load" },
        "the failed-load refusal names the interactive flavor",
      );
      assert.equal(worker.terminated, true, "the killability law stops the failed worker");
      const next = runInteractiveInWorker(WASM, 5000, { onLine: async () => null });
      assert.equal(FakeWorker.constructed, 2, "the next run spawns fresh — the failed worker is never handed out");
      FakeWorker.last.answer(OK);
      await next;
    });
  });
});

describe("the interop boundary call through the pool", () => {
  afterEach(async () => {
    FakeWorker.last = null;
    await resetPools();
  });

  it("a clean call recycles the boundary worker and the next call rides it", async () => {
    const { callInWorker } = await import("../src/assets/interop.ts");
    await withFakeWorker(async () => {
      const call = { name: "add", params: [{ kind: "scalar", name: "i32" }, { kind: "scalar", name: "i32" }], args: [6, 7] };
      const first = callInWorker(WASM, call, "pub fn add(a: i32, b: i32) -> i32 { a + b }");
      const worker = FakeWorker.last;
      assert.equal(worker.posted.call.name, "add", "the request carries the call");
      worker.onmessage?.({ data: { id: 0, result: { ok: true, value: 13 } } });
      assert.deepEqual(await first, { ok: true, value: 13 });
      assert.equal(worker.terminated, false, "the clean call's worker is not stopped");

      const second = callInWorker(WASM, call, "pub fn add(a: i32, b: i32) -> i32 { a + b }");
      assert.equal(FakeWorker.constructed, 1, "the next call rides the spare — no second spawn");
      assert.equal(FakeWorker.last, worker);
      worker.onmessage?.({ data: { id: 0, result: { ok: true, value: 20 } } });
      assert.deepEqual(await second, { ok: true, value: 20 });
    });
  });

  it("the killability law: a boundary call that runs past its limit is stopped and never recycled", async () => {
    const { callInWorker } = await import("../src/assets/interop.ts");
    await withFakeWorker(async () => {
      const clock = mockTimers();
      try {
        const call = { name: "spin", params: [], args: [] };
        const run = callInWorker(WASM, call, "pub fn spin() { loop {} }");
        const deadWorker = FakeWorker.last;
        clock.tick(5000);
        assert.deepEqual(await run, { ok: false, timedOut: true }, "the call ceiling answers");
        assert.equal(deadWorker.terminated, true, "the timed-out boundary worker is stopped");

        const next = callInWorker(WASM, call, "pub fn spin() { loop {} }");
        assert.equal(FakeWorker.constructed, 2, "the pool spawned fresh — the dead worker is not handed out");
        assert.notEqual(FakeWorker.last, deadWorker);
        FakeWorker.last.onmessage?.({ data: { id: 0, result: { ok: true, value: 1 } } });
        await next;
      } finally {
        clock.restore();
      }
    });
  });

  it("a spawn that cannot start the boundary worker refuses by its own name, and the pool stays alive", async () => {
    const { callInWorker } = await import("../src/assets/interop.ts");
    await withFakeWorker(async () => {
      // The worker global present but every spawn throwing (a hostile
      // embedder, a policy block): the pool's acquire answers undefined and
      // the call refuses by name — the page shows the words, the program
      // never runs in place.
      const real = globalThis.Worker;
      globalThis.Worker = class {
        constructor() {
          throw new Error("spawn refused");
        }
      };
      let result;
      try {
        const call = { name: "add", params: [{ kind: "scalar", name: "i32" }, { kind: "scalar", name: "i32" }], args: [6, 7] };
        result = await callInWorker(WASM, call, "pub fn add(a: i32, b: i32) -> i32 { a + b }");
      } finally {
        globalThis.Worker = real;
      }
      assert.deepEqual(
        result,
        { ok: false, runtimeError: "the boundary worker did not start" },
        "the refusal spells its own face, resolved never rejected",
      );

      // A refused spawn touched no pool state: the next call spawns fresh
      // and answers end to end.
      const next = callInWorker(WASM, { name: "one", params: [], args: [] }, "pub fn one() -> i32 { 1 }");
      assert.equal(FakeWorker.constructed, 1, "the pool rebuilt the spare lazily after the refused spawn");
      FakeWorker.last.onmessage?.({ data: { id: 0, result: { ok: true, value: 1 } } });
      assert.deepEqual(await next, { ok: true, value: 1 });
    });
  });

  it("a boundary worker whose script fails refuses by its own name and is never recycled", async () => {
    const { callInWorker } = await import("../src/assets/interop.ts");
    await withFakeWorker(async () => {
      const call = { name: "add", params: [{ kind: "scalar", name: "i32" }, { kind: "scalar", name: "i32" }], args: [6, 7] };
      const run = callInWorker(WASM, call, "pub fn add(a: i32, b: i32) -> i32 { a + b }");
      const deadWorker = FakeWorker.last;
      deadWorker.failScript();
      assert.deepEqual(
        await run,
        { ok: false, runtimeError: "the boundary worker failed to load" },
        "the refusal spells its own face",
      );
      assert.equal(deadWorker.terminated, true, "the failed worker is stopped at the error");

      const next = callInWorker(WASM, call, "pub fn add(a: i32, b: i32) -> i32 { a + b }");
      assert.equal(FakeWorker.constructed, 2, "the pool spawned fresh — the failed worker is not handed out");
      assert.notEqual(FakeWorker.last, deadWorker, "no later call inherits the worker that failed to load");
      FakeWorker.last.onmessage?.({ data: { id: 0, result: { ok: true, value: 13 } } });
      assert.deepEqual(await next, { ok: true, value: 13 });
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
