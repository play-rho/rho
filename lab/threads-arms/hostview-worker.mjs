// The host-view leg's worker (lab/sharedbuf-probe/run.mjs spawns it): the
// CLI pool's shape in miniature — one worker thread, instantiating the SAME
// compiled module against the SAME shared WebAssembly.Memory object the
// harness's main instance holds (the threads tier's whole sharing
// mechanism: memory.buffer reads back as a SharedArrayBuffer on both
// sides), then calling the designated `workerMain(workerId: i32)` entry
// with its id and posting the verdict: `{ ok: true, result }` with the
// entry's i32 return, or `{ ok: false, message }` for a trap.
//
// Mirrors packages/cli/src/run-worker.ts (the CLI's own glue) in the one
// shape this probe needs: no extern groups, a minimal WASI table (print's
// fd_write swallows — worker bodies must not print), no trap-record dance
// (the harness reads nothing from a trapped worker; its verdict message is
// the diagnosis).

import { parentPort, workerData } from "node:worker_threads";
import { RhoExit } from "../../packages/compiler/dist/src/host.js";

const task = workerData;

try {
  const module = new WebAssembly.Module(new Uint8Array(task.wasm));
  const instance = new WebAssembly.Instance(module, {
    rho: { memory: task.memory },
    wasi_snapshot_preview1: {
      proc_exit(code) {
        throw new RhoExit(code);
      },
      fd_write() {
        return 0;
      },
      fd_read() {
        return 8; // EBADF — a worker never reads
      },
    },
  });
  const entry = instance.exports[task.entry];
  // The boot line: the harness awaits these before running main, so a
  // worker that cannot instantiate names its failure BEFORE the protocol
  // needs it (a parked worker never posts again).
  parentPort.postMessage({ booted: true, exports: Object.keys(instance.exports).length });
  if (typeof entry !== "function") {
    parentPort.postMessage({ ok: false, message: `module exports no '${task.entry}' function` });
  } else {
    const result = entry(task.id);
    parentPort.postMessage({ ok: true, result: typeof result === "bigint" ? result.toString() : result });
  }
} catch (err) {
  parentPort.postMessage({ ok: false, message: err instanceof Error ? err.message : String(err) });
}
