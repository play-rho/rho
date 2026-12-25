/**
 * The Node debuggee runner: the module runs in a `worker_threads` worker
 * (`debugWorker.ts`), the pause state machine and the memory reads cross a
 * SharedArrayBuffer — the step import blocks the worker in
 * `Atomics.wait`, and the main thread wakes it with resume commands and
 * read requests it answers from its own linear memory. This file and the
 * worker are Node-only; the session and the protocol layer above them are
 * not.
 *
 * The SAB cell layout (Int32Array indexes):
 *   0 CMD     0 idle; 1 resume-run; 2 resume stepOver; 3 resume stepIn;
 *             4 resume stepOut; 5 read memory; 6 set breakpoints;
 *             7 write memory
 *   1 ARG0    the write's absolute address (write memory)
 *   2 ARG1    the read's byte length (-1 = the whole memory), or the
 *             payload byte count (set breakpoints / write memory)
 *   3 SEQ     the request's sequence (read / breakpoints / write)
 *   4 RES_SEQ the last completed request's sequence (0 = none yet)
 *   5 RES_LEN the payload bytes the worker wrote
 *   6 ERR     1 when the worker reported a request failure
 *   16..      payload region: breakpoints JSON, read results, write bytes
 */

import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import type { ArmedBreakpoint, DebugLinkChain, DebugStackFrame, DebuggeeRunner, ResumeMode } from "./session.js";

/** The payload region's offset in the SAB, and its byte capacity. */
const PAYLOAD_OFFSET = 16;
const PAYLOAD_BYTES = 4 * 1024 * 1024;

export class WorkerRunner implements DebuggeeRunner {
  private readonly sab: SharedArrayBuffer;
  private readonly cells: Int32Array;
  private worker: Worker | undefined;
  private seq = 0;
  private stopCb: ((ev: { frame: number; stmt: number; stack?: DebugStackFrame[] }) => void) | undefined;
  private exitCb: ((ev: { exit: number; error?: string }) => void) | undefined;
  private outputCb: ((text: string) => void) | undefined;
  private lastExit: { exit: number; error?: string } | undefined;
  private readonly output: string[] = [];

  constructor() {
    this.sab = new SharedArrayBuffer(PAYLOAD_OFFSET + PAYLOAD_BYTES);
    this.cells = new Int32Array(this.sab);
  }

  start(opts: { wasm: Uint8Array; breakpoints: ArmedBreakpoint[]; stopOnEntry: boolean; input?: Uint8Array; chain?: DebugLinkChain }): void {
    // The worker file sits beside this module after the build.
    const workerUrl = new URL("./debugWorker.js", import.meta.url);
    this.worker = new Worker(fileURLToPath(workerUrl), {
      workerData: { sab: this.sab },
    });
    this.worker.on("message", (msg: { type: string; [k: string]: unknown }) => {
      if (msg.type === "stopped") {
        this.stopCb?.({
          frame: msg.frame as number,
          stmt: msg.stmt as number,
          ...(msg.stack !== undefined ? { stack: msg.stack as DebugStackFrame[] } : {}),
        });
      } else if (msg.type === "output") {
        this.output.push(msg.text as string);
        this.outputCb?.(msg.text as string);
      } else if (msg.type === "exited") {
        this.lastExit = { exit: msg.exit as number, ...(msg.error !== undefined ? { error: msg.error as string } : {}) };
        this.exitCb?.(this.lastExit);
      }
    });
    this.worker.on("error", (err) => {
      if (this.lastExit === undefined) {
        this.lastExit = { exit: 1, error: err.message };
        this.exitCb?.(this.lastExit);
      }
    });
    // The initial breakpoint set rides the start message; the worker arms
    // it before running main. `input`, when given, is the program's whole
    // stdin — the worker serves it as one chunk, then end of input. A
    // linked launch's chain rides too: the worker builds the core instance,
    // instantiates every dependency against it, then the app.
    this.worker.postMessage({
      type: "start",
      wasm: opts.wasm,
      breakpoints: opts.breakpoints,
      stopOnEntry: opts.stopOnEntry,
      ...(opts.chain !== undefined ? { chain: opts.chain } : {}),
      ...(opts.input !== undefined ? { input: opts.input } : {}),
    });
  }

  resume(mode: ResumeMode, breakpoints: ArmedBreakpoint[]): void {
    // Fresh breakpoints first (the worker acknowledges inside its wait
    // loop), then the wake. Only a stopped worker receives these.
    const payload = new TextEncoder().encode(JSON.stringify(breakpoints));
    if (payload.length > PAYLOAD_BYTES) throw new Error("too many breakpoints for the control channel");
    new Uint8Array(this.sab, PAYLOAD_OFFSET, payload.length).set(payload);
    const seq = ++this.seq;
    Atomics.store(this.cells, 2, payload.length);
    Atomics.store(this.cells, 3, seq);
    Atomics.store(this.cells, 0, 6);
    Atomics.notify(this.cells, 0);
    this.waitAck(seq);
    const cmd = mode === "run" ? 1 : mode === "stepOver" ? 2 : mode === "stepIn" ? 3 : 4;
    Atomics.store(this.cells, 0, cmd);
    Atomics.notify(this.cells, 0);
  }

  /** Block until the worker completes the sequence (it answers from its
   * wait loop, so the main thread's Atomics.wait parks until then). */
  private waitAck(seq: number): void {
    for (;;) {
      const done = Atomics.load(this.cells, 4);
      if (done === seq) return;
      const result = Atomics.wait(this.cells, 4, done, 5000);
      if (result === "timed-out" && Atomics.load(this.cells, 4) === done) {
        throw new Error("the debuggee stopped answering the control channel");
      }
    }
  }

  async readMemory(): Promise<Uint8Array | undefined> {
    if (this.worker === undefined) return undefined;
    const seq = ++this.seq;
    Atomics.store(this.cells, 1, 0);
    Atomics.store(this.cells, 2, -1); // the whole memory
    Atomics.store(this.cells, 3, seq);
    Atomics.store(this.cells, 0, 5);
    Atomics.notify(this.cells, 0);
    this.waitAck(seq);
    if (Atomics.load(this.cells, 6) === 1) return undefined;
    const len = Atomics.load(this.cells, 5);
    return new Uint8Array(this.sab.slice(PAYLOAD_OFFSET, PAYLOAD_OFFSET + len));
  }

  /**
   * Write `bytes` at absolute address `addr` in the paused debuggee's
   * linear memory (the control channel's write command, answered inside
   * the worker's wait loop). False when no worker is running or the
   * debuggee reported the write as refused.
   */
  async writeMemory(addr: number, bytes: Uint8Array): Promise<boolean> {
    if (this.worker === undefined) return false;
    if (bytes.length > PAYLOAD_BYTES) throw new Error("the write does not fit the control channel");
    new Uint8Array(this.sab, PAYLOAD_OFFSET, bytes.length).set(bytes);
    const seq = ++this.seq;
    Atomics.store(this.cells, 1, addr);
    Atomics.store(this.cells, 2, bytes.length);
    Atomics.store(this.cells, 3, seq);
    Atomics.store(this.cells, 0, 7);
    Atomics.notify(this.cells, 0);
    this.waitAck(seq);
    return Atomics.load(this.cells, 6) !== 1;
  }

  onStopped(cb: (ev: { frame: number; stmt: number; stack?: DebugStackFrame[] }) => void): void {
    this.stopCb = cb;
  }

  onOutput(cb: (text: string) => void): void {
    this.outputCb = cb;
  }

  onExited(cb: (ev: { exit: number; error?: string }) => void): void {
    this.exitCb = cb;
    if (this.lastExit !== undefined) cb(this.lastExit);
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = undefined;
  }
}
