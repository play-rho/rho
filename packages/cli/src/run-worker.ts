/**
 * The worker thread `rho run --workers N` runs each pool member on: the
 * threads tier's host glue. The worker instantiates the SAME compiled
 * module the parent runs against the SAME shared `WebAssembly.Memory`
 * object (the threads tier's whole sharing mechanism — the buffer reads
 * back as a SharedArrayBuffer here, and both instances see one linear
 * memory), then calls the module's designated worker entry with its own
 * id and reports the outcome to the parent: `{ ok: true, result }` with
 * the entry's i32 return, or `{ ok: false, message }` for a trap (an
 * assert in worker code, or any other wasm trap — the worker's record
 * writes went to shared memory, but the parent's own record is the one
 * the CLI reports).
 *
 * The worker's WASI table is deliberately minimal: `proc_exit` ends the
 * worker the way it ends a run (RhoExit), `fd_write` swallows bytes
 * (worker bodies must not print — the pool's stdout discipline is the
 * main thread's), `fd_read` answers EBADF. The worker never calls the
 * module's `_start`; only the entry runs.
 *
 * Importing cli.js is safe here (the same law test-worker.ts keeps): its
 * command dispatch runs only when cli.js is the entry script, which a
 * worker never is.
 */

import { parentPort, workerData } from "node:worker_threads";
import { RhoExit } from "@play-rho/compiler";

/** One worker task's payload, posted as workerData. */
interface RunWorkerTask {
  /** The compiled module bytes (copied — a Buffer is not shared). */
  wasm: Buffer;
  /** THE shared memory: the same object the parent instantiated against. */
  memory: WebAssembly.Memory;
  /** The export name to call ("workerMain" — the designated entry). */
  entry: string;
  /** This worker's id, 0-based, passed to the entry. */
  id: number;
}

const port = parentPort;
if (port === null) {
  // Not a worker (someone ran this file as a script): nothing to answer.
  process.exit(1);
}

const task = workerData as RunWorkerTask;
// A plain-ArrayBuffer view for the compiler API (a posted Buffer's backing
// store types as ArrayBufferLike; the copy is the same widening re-wrap
// instantiateRho documents — no trust added, the bytes came from the parent).
const bytes = new Uint8Array(task.wasm);

try {
  const module = new WebAssembly.Module(bytes);
  // WASI errno: bad file descriptor — a worker never reads.
  const EBADF = 8;
  const instance = new WebAssembly.Instance(module, {
    rho: { memory: task.memory },
    wasi_snapshot_preview1: {
      proc_exit(code: number): never {
        throw new RhoExit(code);
      },
      fd_write(_fd: number, _iovs: number, _iovsLen: number, _nwritten: number): number {
        return 0;
      },
      fd_read(_fd: number, _iovs: number, _iovsLen: number, _nread: number): number {
        return EBADF;
      },
    },
  });
  const entry = instance.exports[task.entry];
  if (typeof entry !== "function") {
    port.postMessage({ ok: false, message: `module exports no '${task.entry}' function` });
  } else {
    const result = (entry as (id: number) => number | bigint)(task.id);
    port.postMessage({ ok: true, result: typeof result === "bigint" ? result.toString() : result });
  }
} catch (err) {
  port.postMessage({ ok: false, message: err instanceof Error ? err.message : String(err) });
}
