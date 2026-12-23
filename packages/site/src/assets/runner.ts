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
 */

import { executeProgram, type ExecutionResult } from "@play-rho/playground/core";

// The worker file is referenced by URL so the bundler (vite, since the
// React port) compiles it as its own worker chunk and the page resolves it
// relative to this module's own script, at any deployment path. The whole
// pattern must stay inline in the `new Worker` call: vite rewrites worker
// references only for a literal `new URL(..., import.meta.url)` right there.
export const DEFAULT_LIMIT_MS = 5000;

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
 * One worker round trip: post a request, take the result back, and stop the
 * whole thing after `limitMs` with `timedOut`. `runInPlace` covers the pages
 * without workers (and a worker script that fails to load) — each caller
 * supplies its own, so this module never pulls the export-call machinery in.
 * The fallback races the same `limitMs` (a fresh window from its own start),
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
    let worker: Worker;
    try {
      worker = new Worker(new URL("./run-worker.ts", import.meta.url), { type: "module" });
    } catch {
      resolve(runInPlace());
      return;
    }

    let finished = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (result: ExecutionResult): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      worker.terminate();
      resolve(result);
    };
    timer = setTimeout(() => finish({ ok: false, timedOut: true }), limitMs);

    worker.onmessage = (event: MessageEvent<{ id: number; result: ExecutionResult }>) => {
      finish(event.data.result);
    };
    worker.onerror = (event) => {
      // The worker script itself failed to load: the page can still run here,
      // with the same limit the worker would have had. The failed attempt has
      // already spent part of the window, so the stale timer is retired and
      // the limit restarts from the fallback's first tick: the fallback is
      // raced against limitMs, and a fallback that never settles reports
      // timedOut like a worker run would. (A fallback blocked inside a
      // synchronous infinite `main` cannot be preempted on the page thread —
      // no timer can fire while wasm holds the thread — so this race bounds
      // every case the event loop can serve.)
      event.preventDefault();
      clearTimeout(timer);
      timer = setTimeout(() => finish({ ok: false, timedOut: true }), limitMs);
      void runInPlace().then(finish);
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
    let worker: Worker;
    try {
      worker = new Worker(new URL("./run-worker.ts", import.meta.url), { type: "module" });
    } catch {
      resolve({ ok: false, runtimeError: "the interactive run's worker could not start" });
      return;
    }

    let finished = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (result: ExecutionResult): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      worker.terminate();
      resolve(result);
    };
    const arm = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => finish({ ok: false, timedOut: true }), limitMs);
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
      finish(data.result ?? { ok: false, runtimeError: "the interactive run ended without a result" });
    };
    worker.onerror = (event) => {
      event.preventDefault();
      finish({ ok: false, runtimeError: "the interactive run's worker failed to load" });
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
