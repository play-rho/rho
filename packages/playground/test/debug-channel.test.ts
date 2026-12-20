import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "@play-rho/compiler";
import { readDebugSection, stepCoversLine, type DebugSection } from "@play-rho/lsp/debug";
import { DebugSession } from "@play-rho/lsp/debug-session";
import { BrowserDebugRunner, compositeMapper } from "../src/debug.js";

/**
 * The playground debugger's protocol law, without a browser: the page-side
 * runner (`BrowserDebugRunner`) drives a FAKE parked worker over the real
 * SharedArrayBuffer control channel — the same cell law the site's
 * debug-worker.ts spells — while the real `DebugSession` (the component the
 * rho-dap adapter and the panel both drive) runs the flow end to end over a
 * REAL instrumented compile: adopt, breakpoint verification against the
 * statement tables, the stop events, a memory read decoded into the locals
 * panel's values, an arm-and-resume (the browser-shaped command), and the
 * exit.
 *
 * The fake never blocks in `Atomics.wait` (one thread cannot park itself);
 * it services the channel from a timer, which is exactly what a parked
 * worker looks like to the page between its wakes. The REAL park — wasm's
 * step hook blocked mid-`main()`, the page waking it — is pinned in Chrome
 * by the site's browser test; here the honest unit leg is the message
 * protocol.
 */

/** The loop program the breakpoint walk runs on (the dap test's shape). */
const LOOP_PROGRAM = `fn main() -> i32 {
  let mut total = 0;
  let mut i = 0;
  while i < 3 {
    total += i * 10;
    i += 1;
  }
  total
}`;

/** The 1-based line of the first occurrence of a fragment. */
function lineOf(source: string, fragment: string): number {
  const idx = source.indexOf(fragment);
  assert.ok(idx >= 0, `the fixture contains ${fragment}`);
  return source.slice(0, idx).split("\n").length;
}

/**
 * The fake parked worker: the `debug-worker.ts` twin. It speaks the SAB
 * cell law (read memory, arm-and-resume), answers with scripted stops, and
 * lets the test write values into a real linear memory at the addresses the
 * debug section's tables name — so `DebugSession.locals()` decodes real
 * bytes from a real read round trip.
 */
class FakeDebugWorker {
  onmessage: ((ev: { data: Record<string, unknown> }) => void) | null = null;
  onerror: ((ev: { preventDefault(): void }) => void) | null = null;

  private cells: Int32Array | undefined;
  private payload: Uint8Array | undefined;
  private readonly memory = new WebAssembly.Memory({ initial: 128 });
  private timer: ReturnType<typeof setInterval> | undefined;
  private armed: { frame: number; stmt: number }[] = [];
  /** Scripted stops after the first: each non-run resume takes the next. */
  readonly nextStops: Array<{ frame: number; stmt: number }> = [];
  /** The exit the final run-mode resume reports. */
  exitMessage: Record<string, unknown> = { type: "exited", exit: 0, value: "0", live: 0 };
  /** Runs before each memory read completes: the test writes slot values. */
  onServeMemory: (() => void) | undefined;
  /** Observes every arm-and-resume (mode code + the fresh breakpoint set). */
  onArmAndResume: ((mode: number, breakpoints: { frame: number; stmt: number }[]) => void) | undefined;
  /** The stack the next stop reports (innermost first). */
  nextStack: Array<{ name: string; offset: number }> = [];

  /** The page → worker direction (the runner's postMessage). */
  postMessage(msg: Record<string, unknown>): void {
    if (msg.type !== "start") return;
    this.cells = new Int32Array(msg.sab as SharedArrayBuffer);
    this.payload = new Uint8Array(msg.sab as SharedArrayBuffer, 16);
    this.armed = (msg.breakpoints ?? []) as { frame: number; stmt: number }[];
    // The parked worker's service loop: in a browser it sits inside
    // Atomics.wait and wakes per command; on this one thread a timer reads
    // the same cells — the page sees the same protocol either way.
    this.timer = setInterval(() => this.service(), 1);
  }

  terminate(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** The worker → page direction. */
  private post(msg: Record<string, unknown>): void {
    this.onmessage?.({ data: msg });
  }

  private complete(seq: number, len: number, failed = false): void {
    Atomics.store(this.cells!, 5, len);
    Atomics.store(this.cells!, 4, seq);
    Atomics.store(this.cells!, 6, failed ? 1 : 0);
    Atomics.notify(this.cells!, 4, 1);
  }

  private service(): void {
    const cells = this.cells!;
    const cmd = Atomics.load(cells, 0);
    if (cmd === 0) return;
    Atomics.store(cells, 0, 0);
    if (cmd === 5) {
      // Read memory: the whole linear memory, capped by the payload region.
      const seq = Atomics.load(cells, 3);
      this.onServeMemory?.();
      const bytes = new Uint8Array(this.memory.buffer);
      const len = Math.min(bytes.length, this.payload!.length);
      this.payload!.set(bytes.subarray(0, len), 0);
      this.complete(seq, len);
      return;
    }
    if (cmd === 7) {
      // Arm-and-resume: breakpoints in the payload, the mode in ARG0.
      const seq = Atomics.load(cells, 3);
      const mode = Atomics.load(cells, 1);
      const len = Atomics.load(cells, 2);
      try {
        this.armed = JSON.parse(
          new TextDecoder().decode(this.payload!.subarray(0, len)),
        ) as { frame: number; stmt: number }[];
        this.complete(seq, 0);
      } catch {
        this.complete(seq, 0, true);
        return;
      }
      this.onArmAndResume?.(mode, this.armed);
      if (mode === 1) {
        // Run to the exit.
        this.terminate();
        this.post(this.exitMessage);
        return;
      }
      const next = this.nextStops.shift();
      if (next === undefined) {
        // A real parked worker never ends a run on its own: with no
        // scripted stop it keeps servicing the channel.
        return;
      }
      this.post({
        type: "stopped",
        frame: next.frame,
        stmt: next.stmt,
        ...(this.nextStack.length > 0 ? { stack: this.nextStack } : {}),
      });
      return;
    }
    // Unknown command: the failure ack, like the real worker.
    this.complete(Atomics.load(cells, 3), 0, true);
  }

  /** The initial run: stop at the first armed pair, like the real step hook
   * hitting an armed statement boundary. No armed pair: run to the exit. */
  beginStart(): void {
    const first = this.armed[0];
    if (first === undefined) {
      this.terminate();
      this.post(this.exitMessage);
      return;
    }
    this.post({
      type: "stopped",
      frame: first.frame,
      stmt: first.stmt,
      ...(this.nextStack.length > 0 ? { stack: this.nextStack } : {}),
    });
  }

  /** Write an i32 into the fake linear memory (the slot writes the test
   * stages through `onServeMemory`). */
  writeI32(addr: number, value: number): void {
    new DataView(this.memory.buffer).setInt32(addr, value, true);
  }

  /** Observe the start message's armed set, then begin the scripted run. */
  interceptStart(hook: (breakpoints: { frame: number; stmt: number }[]) => void): void {
    const original = this.postMessage.bind(this);
    this.postMessage = (msg: Record<string, unknown>): void => {
      if (msg.type === "start") hook((msg.breakpoints ?? []) as { frame: number; stmt: number }[]);
      original(msg);
      if (msg.type === "start") this.beginStart();
    };
  }

  /** The fake wears the Worker surface the runner programs against. */
  asWorker(): Worker {
    return this as unknown as Worker;
  }
}

/** Compile the fixture and hand back the wasm plus its debug section. */
function compileFixture(): { wasm: Uint8Array; section: DebugSection } {
  const compiled = compile(LOOP_PROGRAM, { build: { debug: "full" } });
  assert.equal(compiled.ok, true);
  const section = readDebugSection(compiled.wasm!);
  assert.ok(section !== undefined, "the instrumented build carries the rho_debug section");
  return { wasm: compiled.wasm!, section };
}

/** The statement site that covers `line`, with the frame that owns it. */
function coveringSite(section: DebugSection, source: string, line: number): {
  frameId: number;
  stmt: number;
  start: number;
} {
  for (const frame of section.frames) {
    for (const step of frame.steps) {
      if (stepCoversLine(step, source, line)) {
        return { frameId: frame.id, stmt: step.stmt, start: step.start };
      }
    }
  }
  assert.fail(`a statement starts on line ${line}`);
}

/** Poll until `holds` — the session's events cross the runner's timer poll. */
async function waitFor(holds: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!holds()) {
    if (Date.now() > deadline) assert.fail("the debuggee never reached the expected state");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("the playground debugger's channel over a fake parked worker", () => {
  it("stops at an armed breakpoint, decodes a slot value from a real memory read, steps with new values, and exits", async () => {
    const { wasm, section } = compileFixture();
    // The breakpoint line the loop's `total +=` starts on; the statement
    // site that covers it is where the debuggee arms and parks.
    const bpLine = lineOf(LOOP_PROGRAM, "total += i * 10;");
    const site = coveringSite(section, LOOP_PROGRAM, bpLine);
    const pair = { frame: site.frameId, stmt: site.stmt };
    const frame = section.frames.find((f) => f.id === site.frameId)!;
    const coveringStep = frame.steps.find((s) => s.stmt === site.stmt)!;
    const local = coveringStep.locals.find((l) => l.wasm === "i32");
    assert.ok(local !== undefined, "the stopped statement spills an i32 local");
    // The address the section's tables spell: the frame's shadow-block base
    // plus the local's slot — the exact math `decodeLocalValue` runs.
    const slotAddr = frame.base + local.slot;

    const worker = new FakeDebugWorker();
    // A second stop at the same pair (the loop body runs the statement
    // again), then the exit on the run-mode resume.
    worker.nextStops.push(pair);
    let intercept: ((bps: { frame: number; stmt: number }[]) => void) | undefined;
    worker.interceptStart((bps) => intercept?.(bps));

    const session = new DebugSession(() => new BrowserDebugRunner({ makeWorker: () => worker.asWorker() }));
    const adopted = session.adopt(wasm, LOOP_PROGRAM);
    assert.equal(adopted.ok, true);

    // The breakpoint verifies against the statement tables.
    const verdicts = session.setBreakpoints([bpLine]);
    assert.equal(verdicts.length, 1);
    assert.equal(verdicts[0]!.verified, true);
    assert.equal(verdicts[0]!.resolvedLine, bpLine);

    // The start message carries the armed (frame, stmt) pair.
    let armedPairs: { frame: number; stmt: number }[] = [];
    intercept = (bps) => {
      armedPairs = bps;
    };
    let slotValue = 42;
    worker.onServeMemory = () => worker.writeI32(slotAddr, slotValue);

    let exited = false;
    session.onExit(() => {
      exited = true;
    });
    session.start(false);

    await waitFor(() => session.isStopped);
    assert.deepEqual(armedPairs, [pair]);
    assert.equal(session.stoppedPosition?.functionName, "main");

    // The locals panel's value: read over the channel, decoded at the slot.
    const locals = await session.locals();
    const total = locals.find((l) => l.name === local.name);
    assert.ok(total !== undefined, `the stop spills '${local.name}'`);
    assert.equal(total.display, "42");

    // Step over: the arm-and-resume command (mode in ARG0), a fresh stop,
    // and the slot's new value ride the same round trip.
    slotValue = 43;
    session.resume("stepOver");
    await waitFor(() => session.isStopped);
    const stepped = await session.locals();
    assert.equal(stepped.find((l) => l.name === local.name)?.display, "43");

    // Continue: run mode ends the run with the exit report.
    session.resume("run");
    await waitFor(() => exited);
    assert.equal(session.hasExited, true);
  });

  it("carries the fresh breakpoint set and the mode in every arm-and-resume", async () => {
    const worker = new FakeDebugWorker();
    const seen: Array<{ mode: number; breakpoints: { frame: number; stmt: number }[] }> = [];
    worker.onArmAndResume = (mode, breakpoints) => {
      seen.push({ mode, breakpoints: breakpoints.map((b) => ({ ...b })) });
    };
    const runner = new BrowserDebugRunner({ makeWorker: () => worker.asWorker(), pollMs: 1 });
    runner.start({ wasm: new Uint8Array(8), breakpoints: [{ frame: 0, stmt: 0 }], stopOnEntry: false });
    // The parked worker is resumed twice — sequentially, the way the DAP
    // law sequences them (a resume only from a stop): stepIn with a fresh
    // set, then run with another. Each command carries its own set and its
    // mode code; a command written before the worker woke would clobber the
    // cell, which is exactly why the page's facade never sends two without
    // a stopped event between.
    runner.resume("stepIn", [{ frame: 2, stmt: 5 }]);
    await waitFor(() => seen.length >= 1);
    runner.resume("run", [{ frame: 9, stmt: 9 }]);
    await waitFor(() => seen.length >= 2);
    assert.deepEqual(seen[0], { mode: 3, breakpoints: [{ frame: 2, stmt: 5 }] });
    assert.deepEqual(seen[1], { mode: 1, breakpoints: [{ frame: 9, stmt: 9 }] });
  });

  it("maps tab lines to composite lines and stops back to files", () => {
    // One project: the root main.rho, then util.rho after a newline — the
    // composite the compiler builds ("root, then each imported file after a
    // newline"), with util's base recorded at its first character.
    const mainSource = "fn main() -> i32 {\n  helper()\n}\n";
    const utilSource = "fn helper() -> i32 {\n  7\n}\n";
    const composite = `${mainSource}\n${utilSource}`;
    const mapper = compositeMapper([
      { path: "main.rho", base: 0, source: mainSource },
      { path: "util.rho", base: mainSource.length + 1, source: utilSource },
    ]);
    assert.equal(composite, "fn main() -> i32 {\n  helper()\n}\n\nfn helper() -> i32 {\n  7\n}\n");

    // The root's lines are the composite's.
    assert.equal(mapper.toCompositeLine("main.rho", 1), 1);
    assert.equal(mapper.toCompositeLine("main.rho", 3), 3);
    // util's line 1 sits after the root's three lines and the join newline.
    assert.equal(mapper.toCompositeLine("util.rho", 1), 5);
    assert.equal(mapper.toCompositeLine("util.rho", 2), 6);
    // Out-of-range and unknown files answer undefined (never a wrong arm).
    assert.equal(mapper.toCompositeLine("util.rho", 9), undefined);
    assert.equal(mapper.toCompositeLine("ghost.rho", 1), undefined);

    // The inverse path: a stop inside util locates its file and line.
    const utilLine2Offset = mainSource.length + 1 + utilSource.indexOf("7");
    const located = mapper.locate(utilLine2Offset);
    assert.deepEqual(located, { file: "util.rho", line: 2, column: 3 });
    // A stop in the root stays in the root.
    const mainLine2Offset = mainSource.indexOf("helper()");
    assert.deepEqual(mapper.locate(mainLine2Offset), { file: "main.rho", line: 2, column: 3 });
  });
});
