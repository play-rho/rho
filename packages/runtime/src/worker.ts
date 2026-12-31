/**
 * The `#[export(worker)]` runner (declaration polish): the runtime machinery
 * behind a glue's long export — the call runs on a worker instance of the
 * same module, the result crossing by value. The worker imports the GLUE
 * MODULE ITSELF at the URL the glue carries (`import.meta.url`), calls the
 * same `load` entry over the SAME compiled `WebAssembly.Module` (posted, not
 * recompiled), and answers one call message at a time through the module
 * object's own method — validation, conversion, the trap rendering and the
 * error classes are the glue's, running in the worker; the answer crosses
 * postMessage as the structured clone of the plain value the method
 * returned. A trap rejects with the same `RhoError` the main instance
 * throws (the worker posts its words and its `at`), and the worker's stdout
 * is the glue's own default write — discarded, the law the compiler's W0006
 * warns about at the print call sites.
 *
 * All of one glue's worker-marked calls run against ONE worker instance,
 * serialized in call order: the module's globals are one heap, and two
 * worker instances would see two heaps. The worker spawns lazily — the
 * first worker-marked call pays for it, a program that never calls one
 * never starts a thread.
 *
 * The import contract the worker's load binds is the glue's own default
 * table: the WASI shims (proc_exit ends the worker the way it ends a run —
 * posted as the call's failure, never a hang), the built-in groups'
 * defaults, optional externs left null. A REQUIRED extern is refused at the
 * compiler (E0314) — a JS function cannot cross postMessage — and a threads
 * module refuses here by name before the spawn (a worker instance shares no
 * memory pool).
 *
 * Browser-usable by construction, like the rest of the package: the spawn
 * is a module worker over an inline Blob URL, no bundler assumptions, and
 * `rhoGlueWorkerBody` is the seam a non-browser host runs the same protocol
 * in-process through (the pool's law: `port` is whatever carries
 * postMessage — a test double in the suite, a MessagePort in a host that
 * has one).
 */

import { RhoError } from "./errors.js";

/** One worker instance's call surface, as the generated glue holds it. */
export interface RhoGlueWorkerHandle {
  /**
   * Run one export call on the worker instance: resolves with the value the
   * module method answered (the structured clone — a result's buffers,
   * strings and composite objects arrive as fresh copies), or rejects with
   * the failure — a `RhoError` when the call trapped, the worker's own
   * Error text otherwise. Calls serialize in call order. The worker's
   * abnormal death and a `terminate()` alike reject every outstanding call
   * by name; a call attempted on a worker that already died rejects the
   * same way instead of reaching a worker that can no longer answer.
   */
  call(name: string, args: unknown[]): Promise<unknown>;
  /** Stop the worker now; outstanding calls reject naming the termination. */
  terminate(): void;
}

export interface RhoGlueWorkerOptions {
  /** The load entry's name in the glue module (`load` + the module prefix). */
  loadName: string;
  /** The compiled module the worker's load instantiates (posted, no recompile). */
  module: WebAssembly.Module;
}

/** The failure a call posts back, the facts a main-thread rethrow needs. */
export interface RhoGlueWorkerError {
  name: string;
  message: string;
  /** The trap's rho source location, when the worker's error carried one (a RhoError). */
  at?: string;
}

/** The messages the worker posts; the main side's dispatch reads exactly these. */
type WorkerOutbound =
  | { kind: "ready" }
  | { kind: "fail"; message: string }
  | { kind: "result"; id: number; ok: true; value: unknown }
  | { kind: "result"; id: number; ok: false; error: RhoGlueWorkerError };

/** The messages the main side posts; the body's dispatch reads exactly these. */
type WorkerInbound =
  | { kind: "call"; id: number; name: string; args: unknown[] };

/** True on a host that offers the module-worker embedding the spawn needs. */
function hasWorkerEmbedding(): boolean {
  return typeof Worker === "undefined" ? false : typeof Blob === "undefined" ? false : typeof URL?.createObjectURL === "function";
}

/**
 * The worker body, split from the Blob script so a non-browser host can run
 * the SAME protocol in-process (the runtime suite's seam): `port` is
 * whatever carries `postMessage`. The body imports the glue at `init.url`,
 * loads the module, posts `ready` (or `fail`), and answers call messages
 * through the returned dispatch. The body never touches the DOM, `self`, or
 * any browser API: one dynamic import, one load, one call per message.
 */
export async function rhoGlueWorkerBody(
  init: { url: string; load: string; module: WebAssembly.Module },
  port: { postMessage(message: WorkerOutbound): void },
): Promise<{ dispatch(message: WorkerInbound): void }> {
  const glue = (await import(/* @vite-ignore */ init.url)) as Record<string, unknown>;
  const loadFn = glue[init.load] as
    | ((source?: unknown, options?: unknown) => Promise<Record<string, unknown>>)
    | undefined;
  if (typeof loadFn !== "function") {
    port.postMessage({ kind: "fail", message: `the glue module carries no '${init.load}' load entry` });
    throw new Error(`the glue module carries no '${init.load}' load entry`);
  }
  let module: Record<string, unknown>;
  try {
    // The worker flag tells the glue THIS is the worker instance: its
    // bindings run the full wrapper machinery locally and never delegate
    // again. The import table stays the glue's own default (the WASI shims
    // whose write discards, the built-in groups' defaults, optional externs
    // null).
    module = await loadFn(init.module, { worker: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    port.postMessage({ kind: "fail", message: `the worker instance failed to load: ${message}` });
    throw err;
  }
  port.postMessage({ kind: "ready" });
  return {
    dispatch(message: WorkerInbound): void {
      if (message.kind !== "call") return;
      const fn = module[message.name];
      if (typeof fn !== "function") {
        port.postMessage({
          kind: "result",
          id: message.id,
          ok: false,
          error: { name: "Error", message: `the worker instance carries no '${message.name}' export` },
        });
        return;
      }
      Promise.resolve()
        .then(() => (fn as (...args: unknown[]) => unknown)(...message.args))
        .then(
          (value) => port.postMessage({ kind: "result", id: message.id, ok: true, value }),
          (err: unknown) => {
            const error: RhoGlueWorkerError =
              err instanceof Error
                ? {
                    name: err.name,
                    message: err.message,
                    ...(typeof (err as unknown as { at?: unknown }).at === "string"
                      ? { at: (err as unknown as { at: string }).at }
                      : {}),
                  }
                : { name: "Error", message: String(err) };
            port.postMessage({ kind: "result", id: message.id, ok: false, error });
          },
        );
    },
  };
}

/** The worker script, as source: the body's exact law, booting off the init message (the URL and the compiled module ride it). */
function workerSource(): string {
  return `let MOD = null;
const post = (m) => self.postMessage(m);
self.onmessage = (event) => {
  const msg = event.data;
  if (msg.kind === "init") {
    import(msg.url).then(async (glue) => {
      MOD = await glue[msg.load](msg.module, { worker: true });
      post({ kind: "ready" });
    }).catch((err) => post({ kind: "fail", message: (err && err.message) ? "the worker instance failed to load: " + err.message : String(err) }));
    return;
  }
  if (msg.kind !== "call") return;
  if (MOD === null) {
    post({ kind: "result", id: msg.id, ok: false, error: { name: "Error", message: "the worker instance is still loading" } });
    return;
  }
  const fn = MOD[msg.name];
  if (typeof fn !== "function") {
    post({ kind: "result", id: msg.id, ok: false, error: { name: "Error", message: "the worker instance carries no '" + msg.name + "' export" } });
    return;
  }
  Promise.resolve().then(() => fn(...msg.args)).then(
    (value) => post({ kind: "result", id: msg.id, ok: true, value }),
    (err) => post({ kind: "result", id: msg.id, ok: false, error: err instanceof Error
      ? { name: err.name, message: err.message, at: typeof err.at === "string" ? err.at : undefined }
      : { name: "Error", message: String(err) } }),
  );
};`;
}

/**
 * Spawn the worker runner: refuse a threads module by name (a worker
 * instance shares no memory pool), refuse a host without the module-worker
 * embedding (the runtime's named-refusal law), then start the worker and
 * hand the serialized call surface back. The glue calls this lazily, at the
 * first worker-marked export call, with its own `import.meta.url`.
 */
export function spawnRhoGlueWorker(glueUrl: string, options: RhoGlueWorkerOptions): RhoGlueWorkerHandle {
  // A threads build imports the shared memory — a worker instance binds its
  // own, and a shared WebAssembly.Memory cannot cross postMessage. The
  // refusal names the build, before any worker exists.
  const shared = WebAssembly.Module.imports(options.module).some(
    (imp) => imp.kind === "memory" && imp.module === "rho" && imp.name === "memory",
  );
  if (shared) {
    throw new Error(
      "spawnRhoGlueWorker: the module was built with the threads feature (a shared rho.memory import) — a worker instance shares no memory pool with the page; run a threads module from the pool host instead",
    );
  }
  if (!hasWorkerEmbedding()) {
    throw new Error(
      "spawnRhoGlueWorker: this host offers no module-worker embedding — the worker runner needs Worker, Blob and object URLs (a browser page; a Node host runs the glue's exports in-process)",
    );
  }
  const url = URL.createObjectURL(new Blob([workerSource()], { type: "text/javascript" }));
  const worker = new Worker(url, { type: "module" });
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let seq = 0;
  let terminated = false;
  let dead = false;
  let readyResolve: (() => void) | undefined;
  let readyReject: ((e: Error) => void) | undefined;
  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  worker.onmessage = (event: MessageEvent<WorkerOutbound>) => {
    const msg = event.data;
    if (msg.kind === "ready") {
      readyResolve?.();
      return;
    }
    if (msg.kind === "fail") {
      readyReject?.(new Error(`spawnRhoGlueWorker: ${msg.message}`));
      readyReject = undefined;
      return;
    }
    const entry = pending.get(msg.id);
    if (entry === undefined) return;
    pending.delete(msg.id);
    if (msg.ok) entry.resolve(msg.value);
    else entry.reject(reviveError(msg.error));
  };
  worker.onerror = (event) => {
    event.preventDefault();
    // One death response per worker: the first engine error rejects
    // readiness when the death lands before it, and sweeps the pending map
    // — every in-flight call rejects naming the death, the same law
    // terminate()'s sweep keeps. A later error event finds the flag up and
    // the map empty: one rejection per call, no double settle.
    if (dead) return;
    dead = true;
    readyReject?.(new Error("spawnRhoGlueWorker: the worker script itself errored"));
    readyReject = undefined;
    for (const [, entry] of pending) {
      entry.reject(new Error("spawnRhoGlueWorker: the worker died before this call finished"));
    }
    pending.clear();
  };
  // The boot message carries the glue URL, the load entry's name and the
  // compiled module — the worker script starts its import off it.
  worker.postMessage({ kind: "init", url: glueUrl, load: options.loadName, module: options.module });

  return {
    call(name: string, args: unknown[]): Promise<unknown> {
      const id = seq++;
      return ready.then(
        () =>
          new Promise<unknown>((resolve, reject) => {
            if (terminated) {
              reject(new Error("spawnRhoGlueWorker: the worker was terminated"));
              return;
            }
            if (dead) {
              reject(new Error("spawnRhoGlueWorker: the worker died"));
              return;
            }
            pending.set(id, { resolve, reject });
            worker.postMessage({ kind: "call", id, name, args });
          }),
      );
    },
    terminate(): void {
      if (terminated) return;
      terminated = true;
      for (const [, entry] of pending) {
        entry.reject(new Error("spawnRhoGlueWorker: the worker was terminated before this call finished"));
      }
      pending.clear();
      worker.terminate();
      URL.revokeObjectURL(url);
    },
  };
}

/** Rebuild a main-thread error from the worker's posted facts: a RhoError keeps its class and its location. */
function reviveError(error: RhoGlueWorkerError): Error {
  if (error.name === "RhoError") {
    return new RhoError(error.message, undefined, error.at);
  }
  const err = new Error(error.message);
  err.name = error.name;
  return err;
}
