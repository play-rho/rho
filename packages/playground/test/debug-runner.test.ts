/**
 * The debug runner's failure edges, without a browser: a memory read whose
 * debuggee never acknowledges times out to undefined, a failed
 * acknowledgment reads as no memory, a resume before a start is a quiet
 * no-op, a worker that dies mid-run reports the exit the run never did (and
 * a later listener still sees it), disposal terminates the debuggee, and a
 * breakpoint set too large for the control channel's payload refuses by
 * name. The fake workers speak just enough of the `Worker` surface — the
 * same seam `debug-channel.test.ts` uses for the protocol's happy paths.
 */
import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { BrowserDebugRunner } from "../src/debug.js";

/** A worker that takes the start message and then never answers the channel. */
class SilentWorker {
  onmessage: ((ev: { data: Record<string, unknown> }) => void) | null = null;
  onerror: ((ev: { preventDefault(): void; message?: string }) => void) | null =
    null;
  terminated = false;

  postMessage(): void {}

  terminate(): void {
    this.terminated = true;
  }

  asWorker(): Worker {
    return this as unknown as Worker;
  }
}

/** A worker that answers every command with the failure acknowledgment. */
class FailingWorker {
  onmessage: ((ev: { data: Record<string, unknown> }) => void) | null = null;
  onerror: ((ev: { preventDefault(): void; message?: string }) => void) | null =
    null;
  private cells: Int32Array | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;

  postMessage(msg: Record<string, unknown>): void {
    if (msg.type !== "start") return;
    this.cells = new Int32Array(msg.sab as SharedArrayBuffer);
    this.timer = setInterval(() => this.service(), 1);
  }

  terminate(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }

  private service(): void {
    const cells = this.cells!;
    if (Atomics.load(cells, 0) === 0) return;
    Atomics.store(cells, 0, 0);
    const seq = Atomics.load(cells, 3);
    Atomics.store(cells, 5, 0);
    Atomics.store(cells, 6, 1);
    Atomics.store(cells, 4, seq);
  }

  asWorker(): Worker {
    return this as unknown as Worker;
  }
}

/** A worker that throws outside the run as soon as it starts. */
class CrashingWorker {
  onmessage: ((ev: { data: Record<string, unknown> }) => void) | null = null;
  onerror: ((ev: { preventDefault(): void; message?: string }) => void) | null =
    null;

  postMessage(msg: Record<string, unknown>): void {
    if (msg.type !== "start") return;
    queueMicrotask(() => {
      this.onerror?.({
        preventDefault() {},
        message: "the debuggee chunk is missing",
      });
    });
  }

  terminate(): void {}

  asWorker(): Worker {
    return this as unknown as Worker;
  }
}

/** The started runners to dispose when the test ends (the fakes hold timers). */
const runners: BrowserDebugRunner[] = [];

describe("the debug runner's failure edges", () => {
  afterEach(() => {
    while (runners.length > 0) runners.pop()?.dispose();
  });

  it("a memory read times out to undefined when the debuggee never answers", async () => {
    const runner = new BrowserDebugRunner({
      makeWorker: () => new SilentWorker().asWorker(),
      pollMs: 1,
      ackTimeoutMs: 30,
    });
    runners.push(runner);
    runner.start({
      wasm: new Uint8Array(8),
      breakpoints: [],
      stopOnEntry: false,
    });
    assert.equal(await runner.readMemory(), undefined);
  });

  it("a failed acknowledgment reads as no memory", async () => {
    const runner = new BrowserDebugRunner({
      makeWorker: () => new FailingWorker().asWorker(),
      pollMs: 1,
      ackTimeoutMs: 2000,
    });
    runners.push(runner);
    runner.start({
      wasm: new Uint8Array(8),
      breakpoints: [],
      stopOnEntry: false,
    });
    assert.equal(await runner.readMemory(), undefined);
  });

  it("a resume or a read before any start is a quiet no-op", async () => {
    const runner = new BrowserDebugRunner({
      makeWorker: () => new SilentWorker().asWorker(),
    });
    runners.push(runner);
    runner.resume("run", [{ frame: 0, stmt: 0 }]);
    assert.equal(await runner.readMemory(), undefined);
  });

  it("a crashed worker reports the exit the run never did, once, and replays it", async () => {
    const runner = new BrowserDebugRunner({
      makeWorker: () => new CrashingWorker().asWorker(),
    });
    runners.push(runner);
    const exits: unknown[] = [];
    runner.onExited((ev) => exits.push(ev));
    runner.start({
      wasm: new Uint8Array(8),
      breakpoints: [],
      stopOnEntry: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(exits, [
      { exit: 1, error: "the debuggee chunk is missing" },
    ]);
    let replay: unknown;
    runner.onExited((ev) => {
      replay = ev;
    });
    assert.deepEqual(replay, {
      exit: 1,
      error: "the debuggee chunk is missing",
    });
  });

  it("a start replaces the previous debuggee, terminating it", () => {
    const first = new SilentWorker();
    const second = new SilentWorker();
    const made: SilentWorker[] = [];
    const runner = new BrowserDebugRunner({
      makeWorker: () => {
        const worker = made.length === 0 ? first : second;
        made.push(worker);
        return worker.asWorker();
      },
    });
    runners.push(runner);
    runner.start({
      wasm: new Uint8Array(8),
      breakpoints: [],
      stopOnEntry: false,
    });
    runner.start({
      wasm: new Uint8Array(8),
      breakpoints: [],
      stopOnEntry: false,
    });
    assert.equal(
      first.terminated,
      true,
      "the previous debuggee is terminated by the next start",
    );
    assert.equal(second.terminated, false, "the current debuggee stays");
  });

  it("dispose terminates the debuggee", async () => {
    const worker = new SilentWorker();
    const runner = new BrowserDebugRunner({
      makeWorker: () => worker.asWorker(),
    });
    runner.start({
      wasm: new Uint8Array(8),
      breakpoints: [],
      stopOnEntry: false,
    });
    assert.equal(worker.terminated, false);
    runner.dispose();
    assert.equal(worker.terminated, true);
    assert.equal(
      await runner.readMemory(),
      undefined,
      "a disposed runner reads no memory",
    );
  });

  it("a breakpoint set too large for the payload refuses by name", () => {
    const runner = new BrowserDebugRunner({
      makeWorker: () => new SilentWorker().asWorker(),
    });
    runners.push(runner);
    runner.start({
      wasm: new Uint8Array(8),
      breakpoints: [],
      stopOnEntry: false,
    });
    const huge = Array.from({ length: 300000 }, () => ({
      frame: 100000,
      stmt: 100000,
    }));
    assert.throws(
      () => runner.resume("run", huge),
      /too many breakpoints for the control channel/,
    );
  });
});
