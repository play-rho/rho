/**
 * The debuggee worker: instantiates the instrumented module, runs its
 * `main()`, and implements the `rho_debug.step` import — the hook every
 * statement boundary calls. It parks in `Atomics.wait` while paused,
 * servicing the control channel's resume commands and memory reads, and
 * reports stops, output and the exit to the main thread over postMessage.
 */

import { parentPort, workerData } from "node:worker_threads";
import { compile, instantiateRho, RhoExit, readTraceStack, registerLinkTypes, TRACE_STACK_COUNT } from "@play-rho/compiler";
import type { ArmedBreakpoint, DebugLinkChain, DebugStackFrame, ResumeMode } from "./session.js";

interface Cells {
  cmd: number;
  arg0: number;
  arg1: number;
  seq: number;
  resSeq: number;
  resLen: number;
  err: number;
}

const CELLS: Cells = { cmd: 0, arg0: 1, arg1: 2, seq: 3, resSeq: 4, resLen: 5, err: 6 };
const PAYLOAD_OFFSET = 16;

const sab: SharedArrayBuffer = workerData.sab;
const cells = new Int32Array(sab);
const payload = new Uint8Array(sab, PAYLOAD_OFFSET);

let armed = new Set<string>();
let mode: ResumeMode = "run";
let stopDepth = 0;
let stopOnEntry = false;
let firstStep = true;
let memory: WebAssembly.Memory | undefined;
let depthCache = -1;
let instance: WebAssembly.Instance | undefined;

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
  parentPort?.postMessage(msg);
};

const complete = (seq: number, len: number, failed = false): void => {
  Atomics.store(cells, CELLS.resLen, len);
  Atomics.store(cells, CELLS.resSeq, seq);
  Atomics.store(cells, CELLS.err, failed ? 1 : 0);
  // Wake the main thread's waitAck — a store alone never wakes a futex, and
  // the waiter would otherwise burn its full timeout on every request.
  Atomics.notify(cells, CELLS.resSeq, 1);
};

const serviceChannel = (): { resume: ResumeMode } => {
  for (;;) {
    Atomics.wait(cells, CELLS.cmd, 0);
    const cmd = Atomics.load(cells, CELLS.cmd);
    Atomics.store(cells, CELLS.cmd, 0);
    if (cmd === 1) return { resume: "run" };
    if (cmd === 2) {
      stopDepth = traceDepth();
      return { resume: "stepOver" };
    }
    if (cmd === 3) return { resume: "stepIn" };
    if (cmd === 4) {
      stopDepth = traceDepth();
      return { resume: "stepOut" };
    }
    if (cmd === 5) {
      // The whole memory, capped by the payload region: the panel's reads
      // are far below the cap for playground-scale modules.
      const seq = Atomics.load(cells, CELLS.seq);
      if (memory === undefined) {
        complete(seq, 0, true);
        continue;
      }
      const bytes = new Uint8Array(memory.buffer);
      const len = Math.min(bytes.length, payload.length);
      payload.set(bytes.subarray(0, len), 0);
      complete(seq, len);
      continue;
    }
    if (cmd === 6) {
      const seq = Atomics.load(cells, CELLS.seq);
      const len = Atomics.load(cells, CELLS.arg1);
      try {
        const text = new TextDecoder().decode(payload.subarray(0, len));
        arm(JSON.parse(text) as ArmedBreakpoint[]);
        complete(seq, 0);
      } catch {
        complete(seq, 0, true);
      }
      continue;
    }
    if (cmd === 7) {
      // The memory write (setVariable): the absolute address rides ARG0,
      // the byte count ARG1, the bytes the payload region. Only the paused
      // debuggee's memory answers; a running or uninstantiated module
      // refuses.
      const seq = Atomics.load(cells, CELLS.seq);
      const addr = Atomics.load(cells, CELLS.arg0);
      const len = Atomics.load(cells, CELLS.arg1);
      if (memory === undefined) {
        complete(seq, 0, true);
        continue;
      }
      const bytes = new Uint8Array(memory.buffer);
      if (addr < 0 || addr + len > bytes.byteLength) {
        complete(seq, 0, true);
        continue;
      }
      bytes.set(payload.subarray(0, len), addr);
      complete(seq, 0);
      continue;
    }
    // An unknown command: acknowledge and keep waiting.
    complete(Atomics.load(cells, CELLS.seq), 0, true);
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
  // The shadow call stack at the park (innermost first): the stackTrace's
  // caller frames, read while the run is still alive.
  const stack: DebugStackFrame[] | undefined =
    instance !== undefined
      ? readTraceStack(instance).map((f) => ({ name: f.name, offset: f.offset }))
      : undefined;
  post({ type: "stopped", frame, stmt, ...(stack !== undefined && stack.length > 0 ? { stack } : {}) });
  const resume = serviceChannel();
  mode = resume.resume;
};

const stdoutChunks: string[] = [];
/** The program's whole stdin, served as one chunk followed by end of input. */
let stdin: Uint8Array | undefined;
let stdinFed = false;
let exitReported = false;
const reportExit = (exit: number, error?: string): void => {
  if (exitReported) return;
  exitReported = true;
  post({ type: "exited", exit, ...(error !== undefined ? { error } : {}) });
};

/** The load chain a linked launch instantiates against (the CLI's law,
 * spelled in-memory): a fresh core provider — every module-independent
 * fixed helper, the runtime globals, the shared memory — the shared heap
 * aimed above every module's static pool, the type registration over every
 * dependency's bytes, then the app's `rho.core` and `rho.link.<dep>`
 * imports bound. The chain serves both linked shapes: the degraded one
 * (heap-carrying doors — the app is a dynamic-core module importing
 * `rho.core` and the shared memory) and the debuggable one (scalar-only
 * doors — the app keeps the instruments and its own memory, and binds only
 * its `rho.link.<dep>` doors from here). */
const chainImports = async (chain: DebugLinkChain, write: (text: string) => void, read: () => Uint8Array | null): Promise<WebAssembly.Imports> => {
  const provider = compile("pub fn anchor() -> i32 {\n  7\n}\n", {
    build: { coreProvider: true, library: true },
  });
  if (!provider.ok || provider.wasm === undefined) {
    throw new Error("the linked launch's core provider build failed");
  }
  const coreInstance = await instantiateRho(provider.wasm, write, read, {});
  const core = coreInstance.exports;
  if (typeof core.__rho_core_version !== "function" || !(core.g_heap_ptr instanceof WebAssembly.Global)) {
    throw new Error("the core provider build does not carry the core instance's surface (identity export, globals, memory)");
  }
  const memory = core.memory ?? (core.mem as WebAssembly.Memory | undefined);
  if (memory instanceof WebAssembly.Memory) {
    if (memory.buffer.byteLength < chain.heapTop) {
      memory.grow(Math.ceil(chain.heapTop / 65536) - memory.buffer.byteLength / 65536);
    }
  }
  const depImports: WebAssembly.Imports = {};
  const depBytes: Uint8Array[] = [];
  for (const dep of chain.deps) {
    const depInstance = await instantiateRho(dep.wasm, write, read, {
      imports: { "rho.core": core },
    });
    depBytes.push(dep.wasm);
    depImports[dep.key] = depInstance.exports;
  }
  registerLinkTypes(core, depBytes);
  (core.g_heap_ptr as WebAssembly.Global).value = chain.heapTop;
  return { "rho.core": core, ...depImports };
};

parentPort?.on("message", (msg: { type: string; wasm?: Uint8Array; breakpoints?: ArmedBreakpoint[]; stopOnEntry?: boolean; input?: Uint8Array; chain?: DebugLinkChain }) => {
  if (msg.type !== "start" || msg.wasm === undefined) return;
  arm(msg.breakpoints ?? []);
  stopOnEntry = msg.stopOnEntry === true;
  stdin = msg.input;
  const run = async (): Promise<void> => {
    try {
      const write = (text: string): void => {
        stdoutChunks.push(text);
        post({ type: "output", text });
      };
      const read = (): Uint8Array | null => {
        if (stdin === undefined || stdinFed) return null;
        stdinFed = true;
        return stdin;
      };
      const imports: Record<string, unknown> = { rho_debug: { step } };
      if (msg.chain !== undefined) {
        Object.assign(imports, await chainImports(msg.chain, write, read));
      }
      instance = await instantiateRho(msg.wasm!, write, read, { imports: imports as WebAssembly.Imports });
    } catch (err) {
      reportExit(1, err instanceof Error ? err.message : String(err));
      return;
    }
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
      reportExit(status);
    } catch (err) {
      // proc_exit ends a run the way a returned status does; a trap reports
      // the engine's reason — the shapes a plain `rho run` prints.
      if (err instanceof RhoExit) {
        reportExit(err.code & 255);
        return;
      }
      reportExit(1, err instanceof Error ? err.message : String(err));
    }
  };
  void run();
});
