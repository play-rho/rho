/**
 * `assets/debug-worker.js`: the playground debugger's debuggee — the browser
 * twin of @play-rho/lsp's `debugWorker.ts`. It instantiates the
 * instrumented module (`debug = "full"`), runs its `main()`, and implements
 * the `rho_debug.step` import: the hook every statement boundary calls,
 * parking in `Atomics.wait` while a breakpoint (or a step) holds the run —
 * the only way a browser can hold a synchronous wasm call — and servicing
 * the page's resume commands and memory reads over the shared control
 * channel (the same SAB cell law `runner.ts` spells; the browser-shaped
 * ARM_RESUME command is documented in the playground's `debug.ts`).
 *
 * Stops, stdout chunks and the exit go to the page over postMessage. The
 * stop message carries the shadow call stack (`readTraceStack`), read at
 * the park, so the panel renders the frames without another round trip.
 *
 * The host bindings mirror a plain run (`run-worker.ts`): the host clock
 * (`rho_clock`), the host canvas (`rho_canvas`, an OffscreenCanvas here)
 * and the host audio graph (`rho_webaudio`, the deterministic offline
 * engine) bind exactly when the module declares the namespace, so a
 * clock-reading or drawing program debugs the way it runs. The module's
 * stdin, when the page sent one, is served as one chunk then end of input.
 */

import { browserCanvasSurfaceMaker } from "@play-rho/playground/core";
import {
  emptyEnvSnapshot,
  instantiateRho,
  readTraceStack,
  rhoCanvasGroupFor,
  rhoClockGroupFor,
  rhoEnvGroupFor,
  rhoWebAudioGroupFor,
  softwareCanvasMaker,
  RhoExit,
  TRACE_STACK_COUNT,
} from "@play-rho/compiler";
import type { ArmedBreakpoint, ResumeMode } from "@play-rho/lsp/debug-session";

// Typed by hand: this file is bundled for a worker, while the project's
// library set describes a window.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<StartMessage>) => void) | null;
  postMessage(message: unknown): void;
};

interface StartMessage {
  type: "start";
  /** The control channel (the page's `BrowserDebugRunner` shares it). */
  sab: SharedArrayBuffer;
  wasm: Uint8Array;
  breakpoints: ArmedBreakpoint[];
  stopOnEntry: boolean;
  input?: Uint8Array;
}

/** The cells, by index — the law `runner.ts` spells and the page's runner
 * (playground `debug.ts`) writes. */
const CELLS = { cmd: 0, arg0: 1, arg1: 2, seq: 3, resSeq: 4, resLen: 5, err: 6 };
const PAYLOAD_OFFSET = 16;

const CMD_RUN = 1;
const CMD_STEP_OVER = 2;
const CMD_STEP_IN = 3;
const CMD_STEP_OUT = 4;
const CMD_READ_MEMORY = 5;
const CMD_ARM_RESUME = 7;

let cells: Int32Array | undefined;
let payload: Uint8Array | undefined;

let armed = new Set<string>();
let mode: ResumeMode = "run";
let stopDepth = 0;
let stopOnEntry = false;
let firstStep = true;
let memory: WebAssembly.Memory | undefined;
let depthCache = -1;

const arm = (pairs: ArmedBreakpoint[]): void => {
  armed = new Set(pairs.map((p) => `${p.frame}:${p.stmt}`));
};

/** The in-flight rho frame count the debug build's shadow stack keeps —
 * the call depth stepOver/stepOut need. */
const traceDepth = (): number => {
  if (memory === undefined) return 0;
  const value = new DataView(memory.buffer).getUint32(TRACE_STACK_COUNT, true);
  depthCache = value;
  return value;
};

const post = (msg: Record<string, unknown>): void => {
  scope.postMessage(msg);
};

const complete = (seq: number, len: number, failed = false): void => {
  Atomics.store(cells!, CELLS.resLen, len);
  Atomics.store(cells!, CELLS.resSeq, seq);
  Atomics.store(cells!, CELLS.err, failed ? 1 : 0);
  // Wake the page's ack poll — a store alone never wakes a waiter on the
  // other host, and here the page polls RES_SEQ anyway; the notify keeps
  // the law symmetrical with the Node pair.
  Atomics.notify(cells!, CELLS.resSeq, 1);
};

/** The parked loop: one command per wake, exactly like the Node worker's. */
const serviceChannel = (): { resume: ResumeMode } => {
  for (;;) {
    Atomics.wait(cells!, CELLS.cmd, 0);
    const cmd = Atomics.load(cells!, CELLS.cmd);
    Atomics.store(cells!, CELLS.cmd, 0);
    if (cmd === CMD_RUN) return { resume: "run" };
    if (cmd === CMD_STEP_OVER) {
      stopDepth = traceDepth();
      return { resume: "stepOver" };
    }
    if (cmd === CMD_STEP_IN) return { resume: "stepIn" };
    if (cmd === CMD_STEP_OUT) {
      stopDepth = traceDepth();
      return { resume: "stepOut" };
    }
    if (cmd === CMD_READ_MEMORY) {
      // The whole memory, capped by the payload region: the panel's reads
      // are far below the cap for playground-scale modules.
      const seq = Atomics.load(cells!, CELLS.seq);
      if (memory === undefined || payload === undefined) {
        complete(seq, 0, true);
        continue;
      }
      const bytes = new Uint8Array(memory.buffer);
      const len = Math.min(bytes.length, payload.length);
      payload.set(bytes.subarray(0, len), 0);
      complete(seq, len);
      continue;
    }
    if (cmd === CMD_ARM_RESUME) {
      // The browser-shaped command: arm the payload's breakpoints and
      // resume with the mode in ARG0, atomically (the page cannot block on
      // an ack between the two halves — see playground `debug.ts`).
      const seq = Atomics.load(cells!, CELLS.seq);
      const modeCode = Atomics.load(cells!, CELLS.arg0);
      const len = Atomics.load(cells!, CELLS.arg1);
      try {
        // `slice`, not `subarray`: TextDecoder.decode refuses a view over a
        // SharedArrayBuffer in the browser ("must not be shared"), and the
        // payload region lives on the control channel's SAB. The copy is
        // the decode's own law, not a data race (the parked page wrote the
        // bytes before the notify that woke this loop).
        const text = new TextDecoder().decode(payload!.slice(0, len));
        arm(JSON.parse(text) as ArmedBreakpoint[]);
        complete(seq, 0);
        if (modeCode === CMD_STEP_OVER) {
          stopDepth = traceDepth();
          return { resume: "stepOver" };
        }
        if (modeCode === CMD_STEP_IN) return { resume: "stepIn" };
        if (modeCode === CMD_STEP_OUT) {
          stopDepth = traceDepth();
          return { resume: "stepOut" };
        }
        return { resume: "run" };
      } catch (err) {
        complete(seq, 0, true);
        // The arm failure rides the message channel as a warning (the page
        // runner reports it; the run keeps waiting in its park).
        post({ type: "armFailed", text: err instanceof Error ? err.message : String(err) });
        continue;
      }
    }
    // An unknown command: acknowledge and keep waiting.
    complete(Atomics.load(cells!, CELLS.seq), 0, true);
  }
};

const step = (frame: number, stmt: number): void => {
  if (memory !== undefined && memory.buffer.byteLength !== 0) traceDepth();
  const entryStop = firstStep && stopOnEntry;
  firstStep = false;
  const key = `${frame}:${stmt}`;
  const hit = armed.has(key);
  const depth = depthCache;
  const wantsStop =
    entryStop ||
    hit ||
    mode === "stepIn" ||
    (mode === "stepOver" && depth <= stopDepth) ||
    (mode === "stepOut" && depth < stopDepth);
  if (!wantsStop) return;
  // The shadow call stack at the park (innermost first): the panel's
  // frames, read while the run is still alive.
  const stack =
    instance !== undefined
      ? readTraceStack(instance).map((f) => ({ name: f.name, offset: f.offset }))
      : undefined;
  post({ type: "stopped", frame, stmt, ...(stack !== undefined ? { stack } : {}) });
  const resume = serviceChannel();
  mode = resume.resume;
};

let instance: WebAssembly.Instance | undefined;

const stdinChunks: { bytes: Uint8Array | undefined; fed: boolean } = { bytes: undefined, fed: false };

scope.onmessage = (event: MessageEvent<StartMessage>) => {
  const msg = event.data;
  if (msg.type !== "start" || msg.wasm === undefined) return;
  cells = new Int32Array(msg.sab);
  payload = new Uint8Array(msg.sab, PAYLOAD_OFFSET);
  arm(msg.breakpoints ?? []);
  stopOnEntry = msg.stopOnEntry === true;
  stdinChunks.bytes = msg.input;
  stdinChunks.fed = false;
  mode = "run";
  firstStep = true;
  const run = async (): Promise<void> => {
    let fresh: WebAssembly.Instance;
    try {
      // The host groups, exactly as the plain run binds them (see
      // run-worker.ts): clock, canvas, audio and the program environment
      // (the page's own program — the bare name, no environment), each only
      // when declared.
      const clock = rhoClockGroupFor(msg.wasm);
      const canvas = rhoCanvasGroupFor(msg.wasm, (w, h) =>
        browserCanvasSurfaceMaker(w, h) ?? softwareCanvasMaker(w, h),
      );
      const audio = rhoWebAudioGroupFor(msg.wasm);
      const env = rhoEnvGroupFor(msg.wasm, emptyEnvSnapshot());
      fresh = await instantiateRho(msg.wasm, (text) => {
        post({ type: "output", text });
      }, () => {
        if (stdinChunks.bytes === undefined || stdinChunks.fed) return null;
        stdinChunks.fed = true;
        return stdinChunks.bytes;
      }, {
        imports: {
          rho_debug: { step },
          ...(clock ?? {}),
          ...(canvas?.imports ?? {}),
          ...(audio?.imports ?? {}),
          ...(env ?? {}),
        },
      });
      canvas?.attach(fresh);
      audio?.attach(fresh);
    } catch (err) {
      reportExit(1, err instanceof Error ? err.message : String(err));
      return;
    }
    instance = fresh;
    const memoryExport = instance.exports["memory"];
    memory = memoryExport instanceof WebAssembly.Memory ? memoryExport : undefined;
    const main = instance.exports["main"];
    if (typeof main !== "function") {
      reportExit(1, "the module does not define a 'main' function");
      return;
    }
    try {
      const ret = main() as number | bigint | undefined;
      const status = typeof ret === "bigint" ? Number(ret & 255n) : typeof ret === "number" ? ret & 255 : 0;
      const liveExport = instance.exports["__rho_live_objects"] as (() => number) | undefined;
      const live = typeof liveExport === "function" ? liveExport() : undefined;
      reportExit(status, undefined, typeof ret === "bigint" ? `${ret}` : ret === undefined ? undefined : String(ret), live);
    } catch (err) {
      // proc_exit ends a run the way a returned status does; a trap reports
      // the engine's reason — the shapes a plain run reports.
      if (err instanceof RhoExit) {
        reportExit(err.code & 255);
        return;
      }
      reportExit(1, err instanceof Error ? err.message : String(err));
    }
  };
  void run();
};

let exitReported = false;
const reportExit = (exit: number, error?: string, value?: string, live?: number): void => {
  if (exitReported) return;
  exitReported = true;
  post({ type: "exited", exit, ...(error !== undefined ? { error } : {}), ...(value !== undefined ? { value } : {}), ...(live !== undefined ? { live } : {}) });
};
