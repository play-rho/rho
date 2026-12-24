// The module-worker embedding double the suite's spawn pins run through.
//
// A Node host has no browser `Worker` global, so `spawnRhoGlueWorker` and
// `spawnRhoWorkerPool` refuse at the named embedding floor and the spawn
// paths — the onerror dispatch that rejects readiness, the settle twin
// that answers an abnormal death — never execute in a bare Node suite.
// This double installs a `Worker` global for the duration of one test so
// the REAL spawn code runs: the script the spawn builds really crosses a
// Blob and the real object-URL machinery (the Blob constructor is captured
// only to keep the source text readable — a Node Blob exposes its parts
// asynchronously, and the double's engine turn must run it synchronously),
// the handlers the spawn wires are the ones the pins fire, and the
// messages the script posts arrive as async engine events.
//
// The engine's timing is modeled as test-driven turns:
//
// - `boot()` is the fetch-and-evaluate turn: it runs the captured script
//   source exactly as the engine would start it. Without `provideSelf`
//   the script finds none of the worker globals it needs and errors at
//   top level — the same onerror any unrunnable script produces in a
//   browser — which is the scenario the spawn-failure pins ride. With
//   `provideSelf` the script finds a `self` shim whose `postMessage`
//   crosses to the main side as an async event, so a REAL body runs: the
//   pool worker instantiates the posted module and posts ready and its
//   verdict, the glue worker imports the glue and answers calls.
// - `crash(error)` is the engine surfacing an error event on a worker
//   that is already up — the browser's onerror after an abnormal death.
//   It fires synchronously so the test, not the double, owns the race
//   against other pending deliveries.
//
// `bounded()` guards every settle-expected await in the pins: a runtime
// regression that turns a settle into a hang fails the bound with a named
// error instead of hanging the suite.

export class SpawnWorkerDouble {
  // The install's live registry: the spawn order is the array order.
  static instances = [];
  // Object URL -> script source, captured at createObjectURL time.
  static sources = new Map();
  // Whether boot() runs the script against a `self` shim (a runnable
  // body) or against an empty global (the script errors at top level).
  static provideSelf = false;

  #shim = null;

  constructor(url, options) {
    this.url = url;
    this.type = options?.type;
    this.source = SpawnWorkerDouble.sources.get(url) ?? null;
    this.booted = false;
    this.terminated = false;
    // Messages the runtime posted into the worker, and messages the
    // script posted back out — the recorded trail a pin asserts on.
    this.inbound = [];
    this.outbound = [];
    // Every error event the double surfaced, in order.
    this.errors = [];
    this.onmessage = null;
    this.onerror = null;
    SpawnWorkerDouble.instances.push(this);
  }

  /** The engine's fetch-and-evaluate turn: run the captured script source. */
  boot() {
    if (this.terminated || this.booted) return;
    this.booted = true;
    try {
      if (SpawnWorkerDouble.provideSelf) {
        // Function scope per spawn: each worker's script sees its own
        // top-level bindings (the glue script's `let MOD` stays per-worker).
        this.#shim = { onmessage: null, postMessage: (m) => this.#postOutbound(m) };
        new Function("self", this.source).call(undefined, this.#shim);
      } else {
        // No worker globals: the first `self` reference throws at top
        // level, exactly the engine's unrunnable-script shape.
        new Function(this.source).call(undefined);
      }
    } catch (err) {
      this.#fireError(err);
    }
  }

  /**
   * The engine surfacing an error event on this worker — the browser's
   * onerror after an abnormal death. Synchronous on purpose: the test
   * decides where the death lands relative to pending deliveries.
   */
  crash(error) {
    this.#fireError(error);
  }

  /** The engine delivering the spawn's task or init message into the script. */
  postMessage(message) {
    if (this.terminated) return;
    this.inbound.push(message);
    setImmediate(() => {
      if (this.terminated) return;
      this.#shim?.onmessage?.({ data: message });
    });
  }

  terminate() {
    this.terminated = true;
  }

  #fireError(error) {
    this.errors.push(error);
    this.onerror?.({ preventDefault() {}, message: String(error?.message ?? error), error });
  }

  #postOutbound(message) {
    this.outbound.push(message);
    setImmediate(() => {
      if (!this.terminated && this.onmessage) this.onmessage({ data: message });
    });
  }
}

/**
 * Install the double over the module-worker embedding the runtime probes
 * (`Worker`, `Blob`, `URL.createObjectURL`): the Blob constructor is
 * captured so the spawn's script text stays readable, the object URL stays
 * the REAL one. Restore in a `finally` — every patch is scoped to one test.
 */
export function installWorkerDouble({ provideSelf = false } = {}) {
  const realWorker = globalThis.Worker;
  const realBlob = globalThis.Blob;
  const realCreateObjectURL = URL.createObjectURL;
  const sources = new Map();

  class CapturingBlob extends realBlob {
    constructor(parts, options) {
      super(parts, options);
      this.sourceText = parts.map((part) => (typeof part === "string" ? part : "")).join("");
    }
  }

  SpawnWorkerDouble.instances = [];
  SpawnWorkerDouble.sources = sources;
  SpawnWorkerDouble.provideSelf = provideSelf;
  globalThis.Blob = CapturingBlob;
  URL.createObjectURL = (blob) => {
    const url = realCreateObjectURL(blob);
    if (blob instanceof CapturingBlob) sources.set(url, blob.sourceText);
    return url;
  };
  globalThis.Worker = SpawnWorkerDouble;

  return {
    /** The install's workers, in spawn order. */
    spawned: SpawnWorkerDouble.instances,
    restore() {
      globalThis.Worker = realWorker;
      globalThis.Blob = realBlob;
      URL.createObjectURL = realCreateObjectURL;
    },
  };
}

/**
 * Await a promise under a named bound: a settle the runtime turned into a
 * hang fails here with the bound's error instead of hanging the suite.
 */
export async function bounded(promise, ms = 2000, label = "the promise") {
  let timer;
  const bound = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} never settled within the test's ${ms}ms bound`)), ms);
  });
  try {
    return await Promise.race([Promise.resolve(promise), bound]);
  } finally {
    clearTimeout(timer);
  }
}
