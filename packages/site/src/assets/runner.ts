/**
 * Run a compiled module in a worker. The program is whatever the visitor last
 * typed, so it cannot be trusted to return: after `limitMs` the worker is
 * terminated and the run is reported as stopped. The page stays responsive
 * the whole time. `input`, when given, is the whole of the program's stdin
 * (the textarea's bytes); the worker serves it as one chunk, then end of input.
 */

import { executeProgram, type ExecutionResult } from "@play-rho/playground/core";

const workerFile = "./run-worker.js";
export const DEFAULT_LIMIT_MS = 5000;

export function runInWorker(
  wasm: Uint8Array,
  limitMs: number = DEFAULT_LIMIT_MS,
  input?: Uint8Array,
  source?: string,
): Promise<ExecutionResult> {
  // Without workers (or on a protocol that refuses them) run in place.
  if (typeof Worker === "undefined") {
    return executeProgram(wasm, input, source);
  }

  return new Promise((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL(workerFile, import.meta.url), { type: "module" });
    } catch {
      resolve(executeProgram(wasm, input, source));
      return;
    }

    let finished = false;
    const finish = (result: ExecutionResult): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, timedOut: true }), limitMs);

    worker.onmessage = (event: MessageEvent<{ id: number; result: ExecutionResult }>) => {
      finish(event.data.result);
    };
    worker.onerror = (event) => {
      // The worker script itself failed to load: the page can still run here.
      event.preventDefault();
      void executeProgram(wasm, input, source).then(finish);
    };
    worker.postMessage({ id: 0, wasm, input, source });
  });
}
