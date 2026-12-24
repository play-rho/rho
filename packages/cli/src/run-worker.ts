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
import { RhoExit } from "@play-rho/compiler/host";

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

/**
 * This worker's own trap record, read AT TRAP TIME from the instance's
 * (shared) linear memory before the verdict posts: the fixed record the
 * lowering fills just before a checked failure traps — kind, the operands'
 * low words, the failing site's source offset — the same layout the CLI's
 * readTrapRecord walks. The memory is shared, but the record is this
 * worker's diagnosis: two workers trapping in one run race the shared
 * cells, and the verdict that carries the read-at-trap fields is the one
 * whose report names its own failure. An instance without a memory export
 * (a hand-built module) or a memory too small to hold the record answers
 * undefined, and the verdict carries the engine's raw trap text alone.
 *
 * The read completes because the pool's run compiles the export entries'
 * trap-record reset out (the CLI's `trapRecordReset: false` shape): every
 * instance here instantiates against the SAME shared memory, so the
 * record's cells are global, and a sibling instance's entry-start clear —
 * a plain kind-0 store whose landing point the scheduler picks — used to
 * be able to erase this worker's fill in the window between its trap and
 * this read, answering the bare engine text ("unreachable") for a checked
 * failure. With the reset out, the record's only writers within the run
 * are the fills themselves, so the read answers this worker's own record
 * or nothing (a genuinely unchecked trap) — never a torn answer.
 */
function readOwnTrapRecord(instance: WebAssembly.Instance): { kind: number; index: number; length: number; offset: number } | undefined {
  const memory = instance.exports["memory"];
  if (!(memory instanceof WebAssembly.Memory)) return undefined;
  const base = 3840; // TRAP_RECORD_ADDR (ir.ts) — the record's fixed address
  if (memory.buffer.byteLength < base + 16) return undefined;
  const view = new DataView(memory.buffer);
  return {
    kind: view.getUint32(base, true),
    index: view.getInt32(base + 4, true),
    length: view.getUint32(base + 8, true),
    offset: view.getUint32(base + 12, true),
  };
}
// A plain-ArrayBuffer view for the compiler API (a posted Buffer's backing
// store types as ArrayBufferLike; the copy is the same widening re-wrap
// instantiateRho documents — no trust added, the bytes came from the parent).
const bytes = new Uint8Array(task.wasm);

  let instance: WebAssembly.Instance | undefined;
  try {
    const module = new WebAssembly.Module(bytes);
    // WASI errno: bad file descriptor — a worker never reads.
    const EBADF = 8;
    // The process surface (std/process's group), bound under the field
    // spellings the module declares — exit throws RhoExit the way the
    // WASI shim's does, the cancellation poll answers 0 (a worker is never
    // cancelled; the parent terminates the pool instead), and the
    // interrupt registration refuses by name.
    const procFields = WebAssembly.Module.imports(module)
      .filter((imp) => imp.kind === "function" && imp.module === "rho_process")
      .map((imp) => imp.name);
    const procGroup: Record<string, (...args: number[]) => number> = {};
    for (const field of procFields) {
      const plain = field.includes(".") ? field.slice(field.lastIndexOf(".") + 1) : field;
      procGroup[field] =
        plain === "procExitHost"
          ? (code: number): never => {
              throw new RhoExit(code);
            }
          : plain === "cancelPoll"
            ? () => 0
            : (): number => {
                const refused = new Error(
                  "std/process.onInterrupt is refused on this host: no host dispatches interrupt handlers yet (calling a rho handler back needs the core handler slot, still to come) — poll process.cancelled() in the loop and end with process.exit(code)",
                );
                refused.name = "RhoRefused";
                throw refused;
              };
    }
    instance = new WebAssembly.Instance(module, {
      rho: { memory: task.memory },
      ...(procFields.length > 0 ? { rho_process: procGroup } : {}),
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
  const trap = instance !== undefined ? readOwnTrapRecord(instance) : undefined;
  const record = trap !== undefined && trap.kind !== 0 ? trap : undefined;
  port.postMessage({
    ok: false,
    message: err instanceof Error ? err.message : String(err),
    ...(record !== undefined ? { trap: record } : {}),
  });
}
