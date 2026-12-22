/**
 * The threads tier's browser worker pool: the `rho run --workers N` law,
 * embedded. The pool spawns N workers over ONE compiled module and ONE
 * shared `WebAssembly.Memory` — the memory a threads build imports under
 * `rho.memory` (spec/abi.md chapter 6), read back out of the module bytes
 * with the same bounds-checked walk the compiler's host keeps. Every
 * worker instantiates the SAME compiled module against the SAME memory
 * and calls the module's designated entry (`workerMain(workerId: i32) ->
 * i32`, ids 0..N-1), while the CALLER instantiates its own main instance
 * against `pool.memory` and runs the program's coordinating half — the
 * pool's law is the CLI's: spawn BEFORE the caller runs main (a protocol
 * that starts polling immediately meets a pool already instantiating),
 * join after a successful main, and TERMINATE on a failed one (parked
 * workers nobody notifies must not hang the page past its own failure).
 *
 * The worker script is a self-contained classic worker built from an
 * inline Blob URL, so a page at any deployment path spawns the pool with
 * no extra asset and no bundler assumptions. The script's import table is
 * deliberately minimal — `rho.memory` plus the WASI trio (`proc_exit`
 * ends the worker the way it ends a run, `fd_write` swallows bytes: the
 * pool's stdout discipline is the main thread's, `fd_read` answers
 * EBADF) — and a module importing anything else refuses BY NAME before
 * the spawn, because a JS function cannot cross postMessage: the caller
 * whose module needs `rho_process` or a clock runs that pool from a host
 * that can bind them (the CLI's `--workers`), not from a page.
 *
 * Every worker's verdict lands in `pool.joined` in id order:
 * `{ ok: true, result }` with the entry's return, or `{ ok: false,
 * message }` for a trap — the engine's own error text, the same shape the
 * CLI's pool posts. A cross-origin-isolated page is the BROWSER floor,
 * not this file's: `SharedArrayBuffer` exists only where the COOP/COEP
 * response headers say so, and the page's own embedding decides whether
 * it can send them (the playground's threads mode states the law it
 * cannot satisfy on a host that cannot isolate).
 */

/** One worker task's payload — what the page posts and the body answers. */
export interface RhoPoolTask {
  /** The compiled module (structured-cloneable — no recompilation). */
  module: WebAssembly.Module;
  /** THE shared memory: the same object the caller's main instance gets. */
  memory: WebAssembly.Memory;
  /** The designated entry each worker calls with its id. */
  entry: string;
  /** This worker's id, 0-based. */
  id: number;
}

/** One worker's outcome, in id order once the pool joins. */
export interface RhoWorkerVerdict {
  /** The worker's id. */
  id: number;
  /** The entry ran to its return (true) or trapped (false). */
  ok: boolean;
  /** The entry's return, when `ok` (a bigint i64 renders as its decimal text). */
  result?: number | string;
  /** The trap's error text, when not `ok`. */
  message?: string;
}

export interface RhoWorkerPoolOptions {
  /**
   * The module BYTES every worker instantiates: the pool compiles them
   * once (`new WebAssembly.Module`) and posts the module object to each
   * worker — no recompilation — and reads the shared memory's limits back
   * out of the same bytes. The bytes, not a compiled `WebAssembly.Module`,
   * because the limits ride the import section and a Module object does
   * not expose them; a caller holding a module holds its bytes too.
   */
  source: BufferSource;
  /**
   * The pool size, 1..64: the `--workers` law, mirrored. Each worker is
   * one thread over the one shared memory.
   */
  workers: number;
  /**
   * The designated entry each worker calls with its id (default
   * `"workerMain"` — the rho source's `#[cfg(threads)] pub fn
   * workerMain(workerId: i32) -> i32`).
   */
  entry?: string;
}

export interface RhoWorkerPool {
  /**
   * THE shared memory, created by the pool from the module import's own
   * limits: instantiate the caller's main instance against it (bind it
   * under `rho.memory`) and the whole program shares one linear memory.
   * Its buffer is a `SharedArrayBuffer` on a cross-origin-isolated page.
   */
  memory: WebAssembly.Memory;
  /** The pool size, 1..64. */
  workers: number;
  /** The designated entry the workers ran. */
  entry: string;
  /**
   * Every worker's verdict, in id order, once all workers finished. A
   * caller that cannot tolerate a stuck worker terminates the pool
   * (`terminate()` settles every outstanding verdict with the termination
   * named) — the failed-main path's law.
   */
  joined: Promise<RhoWorkerVerdict[]>;
  /**
   * Stop every worker now and settle `joined` with a named failure per
   * worker still outstanding: a main that never reached its end leaves
   * parked workers nobody will notify, and waiting for them would hang
   * the page past its own failure.
   */
  terminate(): void;
}

/**
 * The worker body, split from the Blob script so a non-browser host can
 * run the SAME task shape in-process (the runtime suite's seam): `port`
 * is whatever carries `postMessage` — a `DedicatedWorkerGlobalScope` in
 * the browser, a test double in the suite. The body never touches the
 * DOM, `self`, or any browser API: instantiation, the entry call, and
 * one verdict post.
 */
export function rhoPoolWorkerBody(task: RhoPoolTask, port: { postMessage(message: unknown): void }): void {
  try {
    // WASI errno 8: bad file descriptor — a worker never reads.
    const EBADF = 8;
    const instance = new WebAssembly.Instance(task.module, {
      rho: { memory: task.memory },
      wasi_snapshot_preview1: {
        proc_exit(code: number): never {
          throw new Error(`worker called proc_exit(${code}) — the pool's workers end by returning from the entry`);
        },
        fd_write(): number {
          return 0;
        },
        fd_read(): number {
          return EBADF;
        },
      },
    });
    const entry = instance.exports[task.entry];
    if (typeof entry !== "function") {
      port.postMessage({ id: task.id, ok: false, message: `module exports no '${task.entry}' function` });
      return;
    }
    const result = (entry as (id: number) => number | bigint)(task.id);
    port.postMessage({ id: task.id, ok: true, result: typeof result === "bigint" ? result.toString() : result });
  } catch (err) {
    port.postMessage({ id: task.id, ok: false, message: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * The worker script, as source: one message handler over the body's exact
 * law, inlined verbatim. Keeping the source HERE (not in an asset file)
 * is the deployment law — the Blob URL resolves at any path, and the
 * script carries no imports for a bundler to rewrite.
 */
const POOL_WORKER_SOURCE = `self.onmessage = (event) => {
  const task = event.data;
  try {
    const EBADF = 8;
    const instance = new WebAssembly.Instance(task.module, {
      rho: { memory: task.memory },
      wasi_snapshot_preview1: {
        proc_exit(code) { throw new Error("worker called proc_exit(" + code + ") — the pool's workers end by returning from the entry"); },
        fd_write() { return 0; },
        fd_read() { return EBADF; },
      },
    });
    const entry = instance.exports[task.entry];
    if (typeof entry !== "function") {
      self.postMessage({ id: task.id, ok: false, message: "module exports no '" + task.entry + "' function" });
      return;
    }
    const result = entry(task.id);
    self.postMessage({ id: task.id, ok: true, result: typeof result === "bigint" ? result.toString() : result });
  } catch (err) {
    self.postMessage({ id: task.id, ok: false, message: err instanceof Error ? err.message : String(err) });
  }
};`;

/**
 * The shared-memory import's limits, read straight from the module bytes:
 * `{ initial, maximum }` in pages, or undefined when the module imports no
 * SHARED memory (the shared flag — limits flags byte 0x02 in the limits
 * byte with the maximum bit — is the marker). The bounds-checked walk is
 * the compiler host's `readSharedMemoryImport` twin, kept here so the
 * runtime package stays self-contained (a page that loaded the compiler
 * bundle anyway may use either — the answers are the same bytes).
 */
export function readSharedMemoryImport(wasm: Uint8Array): { initial: number; maximum: number } | undefined {
  let p = 8; // the fixed magic + version header
  const u32 = (): number | undefined => {
    let result = 0;
    let shift = 0;
    for (;;) {
      if (p >= wasm.length) return undefined;
      const byte = wasm[p++]!;
      result += (byte & 0x7f) * 2 ** shift;
      shift += 7;
      if ((byte & 0x80) === 0) return result;
    }
  };
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const size = u32();
    if (size === undefined) return undefined;
    const bodyEnd = p + size;
    if (bodyEnd < p || bodyEnd > wasm.length) return undefined;
    if (id === 2) {
      // The import section: one entry per import — two names, a kind byte,
      // then the kind's payload. Memory entries (kind 0x02) carry limits.
      const count = u32();
      if (count === undefined) return undefined;
      for (let i = 0; i < count; i++) {
        const moduleLen = u32();
        if (moduleLen === undefined) return undefined;
        if (p + moduleLen > wasm.length) return undefined;
        p += moduleLen;
        const nameLen = u32();
        if (nameLen === undefined || p + nameLen > wasm.length) return undefined;
        p += nameLen;
        const kind = wasm[p++];
        if (kind === undefined) return undefined;
        if (kind === 0x02) {
          const flags = wasm[p++];
          if (flags === undefined) return undefined;
          const initial = u32();
          if (initial === undefined) return undefined;
          if ((flags & 0x01) !== 0) {
            const maximum = u32();
            if (maximum === undefined) return undefined;
            // Limits flags bit 1 (0x02) is the shared flag; the threads
            // build's import carries 0x03 (maximum + shared).
            if ((flags & 0x02) !== 0) return { initial, maximum };
          }
        } else if (kind === 0x00) {
          // A function import: one type-index LEB.
          if (u32() === undefined) return undefined;
        } else if (kind === 0x01) {
          // A table import: element-type byte, limits, and an init LEB
          // when the limits carry a maximum.
          const tflags = wasm[p++];
          if (tflags === undefined) return undefined;
          if (u32() === undefined) return undefined;
          if ((tflags & 0x01) !== 0 && u32() === undefined) return undefined;
        } else if (kind === 0x03) {
          // A global import: value-type byte, mutability byte.
          p += 2;
        } else {
          // Any other import kind: this walk's contract answers undefined
          // rather than guessing past an unknown payload.
          return undefined;
        }
        if (p > bodyEnd) return undefined;
      }
    }
    p = bodyEnd;
  }
  return undefined;
}

/**
 * Spawn the pool: validate the `--workers` law against the module (the
 * named refusals fire BEFORE any worker exists), create the one shared
 * memory from the import's own limits, and start every worker on the
 * inline Blob script. The caller instantiates its main instance against
 * `pool.memory` and runs `main` — the pool never runs rho's main.
 */
export function spawnRhoWorkerPool(options: RhoWorkerPoolOptions): RhoWorkerPool {
  const entry = options.entry ?? "workerMain";
  const workers = options.workers;
  if (!Number.isInteger(workers) || workers < 1 || workers > 64) {
    throw new Error(`spawnRhoWorkerPool: workers expects an integer in 1..64, found ${String(workers)}`);
  }
  if (typeof entry !== "string" || entry.length === 0) {
    throw new Error(`spawnRhoWorkerPool: entry expects a non-empty export name, found ${String(entry)}`);
  }
  // A plain-ArrayBuffer view for the walk and the compile: the same
  // widening re-wrap every BufferSource entry point in the runtime keeps
  // (no trust added — the bytes came from the caller).
  const bytes: Uint8Array<ArrayBuffer> = ArrayBuffer.isView(options.source)
    ? new Uint8Array(options.source.buffer as ArrayBuffer, options.source.byteOffset, options.source.byteLength)
    : new Uint8Array(options.source as ArrayBuffer);
  const module = new WebAssembly.Module(bytes);
  // The tier's own marker, straight off the compiled module: no shared
  // memory import, no pool — the refusal names the missing feature, the
  // way `rho run --workers` refuses a non-threads module.
  const imports = WebAssembly.Module.imports(module);
  const hasSharedMemoryImport =
    imports.some((imp) => imp.module === "rho" && imp.name === "memory" && imp.kind === "memory") &&
    readSharedMemoryImport(bytes) !== undefined;
  if (!hasSharedMemoryImport) {
    throw new Error(
      'spawnRhoWorkerPool: the module was built without the threads feature — the pool needs a module whose [build].features list includes "threads" (a shared memory to run the pool against)',
    );
  }
  // Function imports beyond the worker contract cannot cross postMessage:
  // refuse naming the pairs before any worker exists.
  const unbindable = imports
    .filter((imp) => imp.kind === "function" && imp.module !== "wasi_snapshot_preview1" && !(imp.module === "rho" && imp.name === "memory"))
    .map((imp) => `${imp.module}.${imp.name}`);
  if (unbindable.length > 0) {
    throw new Error(
      `spawnRhoWorkerPool: the module imports host functions the pool's workers cannot bind (${unbindable.join(", ")}) — a pool worker's import table is rho.memory plus the WASI trio only; run such a pool from a host that can bind them (the CLI's --workers)`,
    );
  }
  const exportNames = WebAssembly.Module.exports(module).map((e) => e.name);
  if (!exportNames.includes(entry)) {
    throw new Error(
      `spawnRhoWorkerPool: the module exports no '${entry}' entry for the pool to run — add a #[cfg(threads)] pub fn ${entry}(workerId: i32) -> i32 to the program's root file`,
    );
  }
  // The browser floor: no Worker / Blob / object URLs, no pool — the
  // refusal names what the host is missing, the runtime's named-refusal
  // law (a Node host runs the CLI's own pool instead).
  if (typeof Worker === "undefined" || typeof Blob === "undefined" || typeof URL?.createObjectURL !== "function") {
    throw new Error(
      "spawnRhoWorkerPool: this host offers no Worker/Blob embedding — the browser pool needs a cross-origin-isolated page; on Node, 'rho run --workers N' is the pool's host",
    );
  }
  const limits = readSharedMemoryImport(bytes)!;
  const memory = new WebAssembly.Memory({ initial: limits.initial, maximum: limits.maximum, shared: true });
  const url = URL.createObjectURL(new Blob([POOL_WORKER_SOURCE], { type: "text/javascript" }));
  const handles: Worker[] = [];
  const verdicts: (RhoWorkerVerdict | undefined)[] = new Array(workers);
  let joinedResolve: ((verdicts: RhoWorkerVerdict[]) => void) | undefined;
  const joined = new Promise<RhoWorkerVerdict[]>((resolve) => {
    joinedResolve = resolve;
  });
  let terminated = false;
  const settle = (verdict: RhoWorkerVerdict): void => {
    if (verdicts[verdict.id] === undefined) {
      verdicts[verdict.id] = verdict;
      if (verdicts.every((v) => v !== undefined) && joinedResolve !== undefined) {
        joinedResolve(verdicts as RhoWorkerVerdict[]);
        URL.revokeObjectURL(url);
      }
    }
  };
  for (let id = 0; id < workers; id++) {
    const worker = new Worker(url);
    handles.push(worker);
    worker.onmessage = (event: MessageEvent<RhoWorkerVerdict>) => settle(event.data);
    worker.onerror = (event) => {
      event.preventDefault();
      settle({ id, ok: false, message: "the pool worker failed to start (the worker script itself errored)" });
    };
    const task: RhoPoolTask = { module, memory, entry, id };
    worker.postMessage(task);
  }
  return {
    memory,
    workers,
    entry,
    joined,
    terminate(): void {
      if (terminated) return;
      terminated = true;
      for (let id = 0; id < workers; id++) {
        handles[id]!.terminate();
        if (verdicts[id] === undefined) {
          settle({ id, ok: false, message: "the pool was terminated before this worker finished" });
        }
      }
    },
  };
}
