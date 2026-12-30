/**
 * The pages' run-worker pool: one idle spare per worker script, handed to
 * the next call, refilled from every clean run. Before the pool, every run
 * and every export call spawned a fresh worker and stopped it at the
 * answer — each call paid the worker's boot (fetching and evaluating the
 * playground core the worker script imports) before a single wasm byte was
 * touched. The pool amortizes that: the first call pays it, and every call
 * after rides the spare the last clean call left behind.
 *
 * The pool's constraint is the killability law. A visitor program cannot be
 * trusted to return, so the call is raced against its time limit and the
 * worker is terminated when the limit answers — and a worker that ignored
 * its ceiling, or one whose script failed to load, is exactly the worker no
 * later run may inherit. It is killed and never recycled. Only a call that
 * ended cleanly hands its worker back.
 */

export class WorkerPool {
  /** The idle spare, when there is one: a clean run's worker, waiting. */
  #spare: Worker | undefined;
  readonly #makeWorker: () => Worker;

  /**
   * The factory must carry the whole `new Worker(new URL(..., import.meta.url), { type: "module" })`
   * pattern inline — vite rewrites the worker reference only for that
   * literal shape, wherever the expression sits.
   */
  constructor(makeWorker: () => Worker) {
    this.#makeWorker = makeWorker;
  }

  /**
   * Take a worker for one call: the warm spare when there is one, a fresh
   * spawn otherwise. `undefined` when the spawn threw — the caller refuses
   * by name (its run's `runtimeError`), never an in-place rerun: the
   * visitor program does not execute on the page thread. The caller owns
   * the handlers from here: it installs its own onmessage/onerror for the
   * run and decides this worker's end (`release` when the run is clean,
   * `kill` when it is not).
   */
  acquire(): Worker | undefined {
    const spare = this.#spare;
    if (spare !== undefined) {
      this.#spare = undefined;
      // The idle keepers come off: the caller installs its own handlers.
      spare.onmessage = null;
      spare.onerror = null;
      return spare;
    }
    try {
      return this.#makeWorker();
    } catch {
      return undefined;
    }
  }

  /**
   * Hand a clean run's worker back: it becomes the idle spare the next
   * call rides. The pool keeps ONE idle worker — a second clean worker
   * (two runs overlapped) stops, a capacity decision about a worker whose
   * cleanliness was never in doubt.
   */
  release(worker: Worker): void {
    if (this.#spare !== undefined) {
      worker.terminate();
      return;
    }
    // While parked the pool keeps the handlers: a spare that dies on its
    // own (a failed script fetch, an engine kill) must not be handed to a
    // later run — it is stopped and forgotten, and the next acquire
    // rebuilds the spare.
    worker.onmessage = null;
    worker.onerror = (event) => {
      event.preventDefault();
      worker.terminate();
      if (this.#spare === worker) this.#spare = undefined;
    };
    this.#spare = worker;
  }

  /**
   * Stop a worker for good: its time limit fired, or it errored. The
   * killability law's own path — a worker that ran past its ceiling or
   * failed to load is precisely the worker no run may inherit, so this
   * worker never reaches the spare slot. Terminating an already-stopped
   * worker is a no-op, so callers may kill unconditionally on the error
   * paths.
   */
  kill(worker: Worker): void {
    worker.terminate();
    if (this.#spare === worker) this.#spare = undefined;
  }

  /**
   * Stop the idle spare and forget it: the pool comes back to its cold
   * state and the next call spawns fresh. Nothing here touches a worker a
   * caller holds — dispose answers only the spare slot.
   */
  dispose(): void {
    const spare = this.#spare;
    this.#spare = undefined;
    spare?.terminate();
  }
}
