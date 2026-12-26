/**
 * Run a compiled module in a worker. The program is whatever the visitor last
 * typed, so it cannot be trusted to return: after `limitMs` the worker is
 * terminated and the run is reported as stopped. The page stays responsive
 * the whole time. `input`, when given, is the whole of the program's stdin
 * (the textarea's bytes); the worker serves it as one chunk, then end of input.
 *
 * Calls of exported `pub fn`s ride the same worker with the same limit, from
 * `export-runner.ts` — an export that never returns must not freeze the page
 * any more than a `main` that never does. This module stays out of that
 * path (the landing page imports only `runInWorker`, and its bundle carries
 * no export-call machinery).
 *
 * The worker under a run comes from the page's pool (`worker-pool.ts`): the
 * first run spawns, and every run after rides the spare the last clean run
 * handed back, instead of paying the worker's boot again. The time-limit
 * law is unchanged — the limit still terminates the worker — and the pool
 * adds the killability rule on top: a timed-out worker, like an errored
 * one, dies and is never recycled, because a worker that ignored its
 * ceiling is precisely the worker no later run may inherit. A clean run's
 * worker becomes the next run's spare.
 */

import { executeProgram, type ExecutionResult } from "@play-rho/playground/core";
import { WorkerPool } from "./worker-pool.js";

// The worker file is referenced by URL so the bundler (vite, since the
// React port) compiles it as its own worker chunk and the page resolves it
// relative to this module's own script, at any deployment path. The whole
// pattern must stay inline in the `new Worker` call: vite rewrites worker
// references only for a literal `new URL(..., import.meta.url)` right there.

/**
 * The three named ceilings a page's card run lives under, each with its
 * own user-facing message (the `card.cap.*` copy keys):
 *
 * - `DOWNLOAD_LIMIT_MS` bounds the compiler engine's download — the one
 *   ceiling a network can breach on an otherwise fine machine. The race
 *   is real (`withDownloadCap`): a fetch can hang, and the event loop
 *   stays free to fire the timer while it waits.
 * - `COMPILE_LIMIT_MS` bounds the compile step. The page-thread compile is
 *   synchronous and cannot be preempted mid-flight, so the ceiling is
 *   enforced as a checked measurement: a compile that returns over the
 *   ceiling reports the compile-cap message and the run never starts (a
 *   compile that never returns freezes the page as it always has — the
 *   worker-based preemptible compile is a different shape and a different
 *   design).
 * - `RUN_LIMIT_MS` bounds the run — the worker is terminated at it, the
 *   runner's original single limit, now named for what it covers and
 *   covering only the run.
 */
export const DOWNLOAD_LIMIT_MS = 15000;
export const COMPILE_LIMIT_MS = 10000;
export const RUN_LIMIT_MS = 5000;
/** The run ceiling's original name, kept for the callers it still reads. */
export const DEFAULT_LIMIT_MS = RUN_LIMIT_MS;

/**
 * The download ceiling's refusal, thrown by `withDownloadCap` when the
 * engine download breaches its window. The card engines catch it and show
 * the download-cap message — the ceiling's own copy, distinct from a run
 * timeout's.
 */
export class DownloadCapError extends Error {
  /** The ceiling that answered, in milliseconds. */
  readonly limitMs: number;

  constructor(limitMs: number) {
    super(`the compiler engine did not download within ${limitMs} ms`);
    this.name = "DownloadCapError";
    this.limitMs = limitMs;
  }
}

/**
 * Race `load` against the download ceiling: whichever settles first wins,
 * so a hung engine download answers with `DownloadCapError` instead of a
 * card that waits forever. (The engine download is a network fetch — the
 * event loop stays free, and the race is a real preemption, unlike the
 * compile ceiling's checked measurement.)
 */
export async function withDownloadCap<T>(
  load: () => Promise<T>,
  limitMs: number = DOWNLOAD_LIMIT_MS,
): Promise<T> {
  let breached = false;
  const guard = new Promise<never>((_, reject) => {
    setTimeout(() => {
      breached = true;
      reject(new DownloadCapError(limitMs));
    }, limitMs);
  });
  const result = await Promise.race([load(), guard]);
  // A load that settles after the breach must not leak its timer's
  // rejection as an unhandled error: the guard settled already, so the
  // loser's rejection is silenced by the very race that discarded it.
  void breached;
  return result;
}

/**
 * The compile ceiling's check: true when a finished compile took longer
 * than its ceiling — the caller reports the compile-cap message and skips
 * the run. A compile hanging past this check never reaches it (the
 * page-thread compile cannot be interrupted); the ceiling catches every
 * compile that finishes slow and gives the hang's message its own line.
 */
export function compileOverrunsCeiling(compileMs: number, limitMs: number = COMPILE_LIMIT_MS): boolean {
  return compileMs > limitMs;
}

/** The request a run worker answers with one `ExecutionResult`. */
export interface RunRequestMessage {
  /** The program's stdin, served as one chunk followed by end of input. */
  input?: Uint8Array | undefined;
  /** The program text the wasm was compiled from; locates a trap's record. */
  source?: string | undefined;
  /** The in-memory file root the run binds (the playground's fs shim):
   * the seeded names a file-reading program opens. */
  fsFiles?: Record<string, string> | undefined;
  /**
   * The build's source map JSON (`build.sourcemap`), when the compile
   * carried one: a release run's trap translates the engine's wasm frames
   * through it, so the error panel names the .rho lines without the debug
   * build's shadow stack.
   */
  sourceMap?: string | undefined;

  /** The threads run's shared memory (the pool's — the page spawned the
   * worker pool over the same module bytes and hands its memory here, so
   * the run's main half and every pool worker share one linear memory). */
  memory?: WebAssembly.Memory | undefined;

}

/**
 * The page's run-worker pool: one idle spare over the `run-worker` script,
 * shared by every run path that posts to it — the plain runs, the export
 * calls (through `export-runner.ts`) and the interactive stdin runs are
 * one call at a time per handed-out worker, so the worker's message
 * protocol is unchanged; only its lifetime grew from one run to as many
 * clean runs as the page makes. Exported for the pages that own the
 * pool's lifetime (and the tests that reset it between cases).
 */
export const runWorkerPool = new WorkerPool(() =>
  new Worker(new URL("./run-worker.ts", import.meta.url), { type: "module" }),
);

/**
 * How a settled run's worker ends: `"recycle"` — the run answered cleanly,
 * its worker goes back to the pool as the next call's spare — or `"kill"`,
 * the killability law's path (the limit fired, or the worker already
 * errored) where the worker terminates and is never recycled.
 */
type WorkerDisposition = "recycle" | "kill";

/**
 * One worker round trip: post a request, take the result back, and stop the
 * whole thing after `limitMs` with `timedOut`. The worker comes from the
 * page's pool — the warm spare when one waits, a fresh spawn otherwise —
 * and a clean answer hands it back. `runInPlace` covers the pages without
 * workers (and a worker script that fails to load) — each caller supplies
 * its own, so this module never pulls the export-call machinery in. The
 * fallback races the same `limitMs` (a fresh window from its own start),
 * so a run answers within the limit on either path. `M` lets the export
 * runner extend the message with its call.
 */
export function viaWorker<M extends RunRequestMessage>(
  wasm: Uint8Array,
  limitMs: number,
  message: M,
  runInPlace: () => Promise<ExecutionResult>,
): Promise<ExecutionResult> {
  // Without workers (or on a protocol that refuses them) run in place.
  if (typeof Worker === "undefined") {
    return runInPlace();
  }

  return new Promise((resolve) => {
    const worker = runWorkerPool.acquire();
    if (worker === undefined) {
      // The spawn threw (no worker support here, or the constructor
      // refused): the page can still run in place, with no race — the same
      // shape a bare `new Worker` throw had before the pool.
      resolve(runInPlace());
      return;
    }

    let finished = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (result: ExecutionResult, disposition: WorkerDisposition): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (disposition === "recycle") runWorkerPool.release(worker);
      else runWorkerPool.kill(worker);
      resolve(result);
    };
    timer = setTimeout(() => finish({ ok: false, timedOut: true }, "kill"), limitMs);

    worker.onmessage = (event: MessageEvent<{ id: number; result: ExecutionResult }>) => {
      finish(event.data.result, "recycle");
    };
    worker.onerror = (event) => {
      // The worker script itself failed to load: the worker is done — the
      // killability law stops it here, never to be recycled — but the page
      // can still run in place, with the same limit the worker would have
      // had. The failed attempt has already spent part of the window, so
      // the stale timer is retired and the limit restarts from the
      // fallback's first tick: the fallback is raced against limitMs, and
      // a fallback that never settles reports timedOut like a worker run
      // would. (A fallback blocked inside a synchronous infinite `main`
      // cannot be preempted on the page thread — no timer can fire while
      // wasm holds the thread — so this race bounds every case the event
      // loop can serve.) The restarted limit's own finish kills again,
      // harmlessly: the worker died at the error.
      event.preventDefault();
      runWorkerPool.kill(worker);
      clearTimeout(timer);
      timer = setTimeout(() => finish({ ok: false, timedOut: true }, "kill"), limitMs);
      void runInPlace().then((result) => finish(result, "kill"));
    };
    worker.postMessage({ id: 0, wasm, ...message });
  });
}

export function runInWorker(
  wasm: Uint8Array,
  limitMs: number = DEFAULT_LIMIT_MS,
  input?: Uint8Array,
  source?: string,
  fsFiles?: Record<string, string>,
  sourceMap?: string,
  memory?: WebAssembly.Memory,
): Promise<ExecutionResult> {
  return viaWorker(wasm, limitMs, { input, source, fsFiles, sourceMap, memory }, () =>
    executeProgram(wasm, input, source, fsFiles, sourceMap, memory),
  );
}

/**
 * The interactive stdin flavor: the run executes in a worker through the
 * JSPI suspend path (see @play-rho/playground core's
 * `executeProgramInteractive`), and whenever the program's stdin runs dry
 * the worker asks the page for a line and parks. `onLine(printed)` shows
 * the visitor the terminal line — `printed` is what the program wrote so
 * far, so the prompt is on the strip before they type — and answers with
 * the next line (no newline), or null to close stdin for good.
 *
 * Two laws keep this path honest. The cap covers the run's COMPUTE, not
 * the visitor's typing: the timer retires while a line request is open and
 * restarts on the reply, so a thinker is not killed mid-sentence and a
 * looping program still meets the ceiling. And the visitor program never
 * runs on the page thread: there is no in-place fallback here — a page
 * without workers, or a worker that fails to load, reports the refusal
 * like any other runtime error instead of freezing itself.
 */
export interface InteractiveRunOptions {
  /** Asked whenever the program wants a line it cannot get from stdin. */
  onLine: (printed: string) => Promise<string | null>;
  /** The program text the wasm was compiled from; locates a trap's record. */
  source?: string;
  /** The in-memory file root the run binds (the playground's fs shim). */
  fsFiles?: Record<string, string>;
  /** The build's source map JSON, when the compile carried one. */
  sourceMap?: string;
}

export function runInteractiveInWorker(
  wasm: Uint8Array,
  limitMs: number = DEFAULT_LIMIT_MS,
  opts: InteractiveRunOptions,
): Promise<ExecutionResult> {
  if (typeof Worker === "undefined") {
    return Promise.resolve({ ok: false, runtimeError: "the interactive run needs workers, which this page does not have" });
  }
  return new Promise((resolve) => {
    const worker = runWorkerPool.acquire();
    if (worker === undefined) {
      resolve({ ok: false, runtimeError: "the interactive run's worker could not start" });
      return;
    }

    let finished = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (result: ExecutionResult, disposition: WorkerDisposition): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (disposition === "recycle") runWorkerPool.release(worker);
      else runWorkerPool.kill(worker);
      resolve(result);
    };
    const arm = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => finish({ ok: false, timedOut: true }, "kill"), limitMs);
    };
    arm();

    worker.onmessage = (event: MessageEvent<{ id: number; kind?: string; printed?: string; result?: ExecutionResult }>) => {
      const data = event.data;
      if (data.kind === "line") {
        // The program is parked at the shim: retire the compute clock and
        // hand the ask to the page. The clock restarts when the line (or
        // the EOF) goes back, whatever took the visitor.
        clearTimeout(timer);
        void opts
          .onLine(data.printed ?? "")
          .then(
            (line) => ({ line }),
            () => ({ line: null }),
          )
          .then(({ line }) => {
            if (finished) return;
            arm();
            worker.postMessage({ id: data.id, kind: "line", text: line });
          });
        return;
      }
      finish(data.result ?? { ok: false, runtimeError: "the interactive run ended without a result" }, "recycle");
    };
    worker.onerror = (event) => {
      // The worker is done the moment it errors — killed, never recycled
      // (the killability law) — and the interactive run has no in-place
      // fallback: a page without a working worker reports the refusal.
      event.preventDefault();
      runWorkerPool.kill(worker);
      finish({ ok: false, runtimeError: "the interactive run's worker failed to load" }, "kill");
    };
    worker.postMessage({
      id: 0,
      wasm,
      interactive: true,
      source: opts.source,
      fsFiles: opts.fsFiles,
      sourceMap: opts.sourceMap,
    });
  });
}
