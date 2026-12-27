/**
 * Host side of the calls a rho module can import: the WASI preview1
 * `fd_write`, which a program uses when it writes output; `fd_read`, which a
 * program uses when it reads input with `readLine()`; and `proc_exit`, which
 * the module's generated `_start` wrapper uses to relay `main()`'s return
 * value as the process exit status. The compiler's own `rho.oom` — which a
 * module built with `oom: "hook"` imports so its allocator can raise a
 * catchable `RhoOOM` instead of trapping — is opt-in here, because modules do
 * not require it: the default build reports out of memory through the trap
 * record and needs no import at all. Anything else a module imports is a
 * rho-level `extern` declaration; the host supplies those through the
 * `imports` option, keyed as the import section names them.
 *
 * A module with a `main` imports `proc_exit`, `fd_write` when it prints,
 * `fd_read` when it reads. A module that neither prints nor reads imports
 * nothing else, and a default-built module that cannot allocate — and calls
 * no extern — imports nothing at all: it loads with an empty import object.
 * The compiler package stays free of Node-only APIs, so the text is handed to
 * a callback and the input bytes come from one.
 */

import { RHO_ABI_MAJOR, RHO_ABI_MINOR, readRhoAbi } from "./abi.js";
import { typedExternImports } from "./typedexterns.js";
import { bridgeValType, hostFunctionBridge } from "./hostbridge.js";
import { missingWasmFeatures, wasmFeatureProbe } from "./features.js";
import { wasiTierForFunction } from "./capabilities.js";
import { TRAP_RECORD_ADDR } from "./ir.js";
import type { Diagnostic } from "./span.js";
import type { ProjectModuleInfo } from "./project.js";

/**
 * The ABI version constants this host implements — `RHO_ABI_MAJOR`/
 * `RHO_ABI_MINOR`, the `abiMajor.abiMinor` pair the section's prologue
 * carries — live in abi.ts beside the one reader that checks them: one
 * reader, one place the numbering is named. The loader imports them from
 * there; the pre-grammar integer counter and its per-version layout
 * history are gone with the positional layout they numbered.
 */

/**
 * Thrown by the `proc_exit` shim when a module's `_start` wrapper ends the
 * program — real WASI never returns from that call, and neither do we. `code`
 * is the status the wrapper relayed: `main()`'s return truncated to the low
 * byte, 0..255, the value the surrounding process exits with.
 */
export class RhoExit extends Error {
  readonly code: number;

  constructor(code: number) {
    super(`rho module exited with status ${code}`);
    this.name = "RhoExit";
    this.code = code;
  }
}

/**
 * Thrown by a host binding that refuses a surface the module asked for, at
 * the call: the message names the surface and the working alternative (the
 * process group's interrupt registration refuses this way — no host
 * dispatches interrupt handlers yet). The throw unwinds the wasm call the
 * way a host-side refusal always has: no trap record is written, the
 * instance stays usable, and the next export call runs.
 */
export class RhoRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RhoRefused";
  }
}

/**
 * Thrown by the `rho.oom` shim when the module's allocator cannot grow linear
 * memory far enough — the program has allocated beyond the memory limit. The
 * error surfaces as the program's runtime failure, in place of the bare trap
 * the raw `unreachable` would have raised. The module passes the same two
 * facts the trap-mode record carries: `bytes`, the refused allocation's byte
 * count, and `site`, the allocation site's composite source offset (0 where
 * a shared runtime helper allocated — the same 0-law the trap record's
 * offset word keeps). A host that compiled the source resolves `site` to
 * `file:line:col` the way it resolves a trap record's.
 */
export class RhoOOM extends Error {
  /** The refused allocation's byte count, as the module reported it. */
  readonly bytes: number | undefined;
  /** The allocation site's composite source offset (0 = no source site). */
  readonly site: number | undefined;

  constructor(bytes?: number, site?: number) {
    super(bytes !== undefined ? `out of memory (${bytes} bytes)` : "out of memory");
    this.name = "RhoOOM";
    this.bytes = bytes;
    this.site = site;
  }
}

/** Receives decoded UTF-8 text as the module writes it. `fd` is 1 for output and 2 for errors. */
export type WasiWrite = (text: string, fd: number) => void;

/**
 * Serves the bytes a program reads from standard input. Each call returns the
 * next chunk of input, or null once the source is exhausted. A chunk longer
 * than the module asked for keeps its unread remainder here until the next
 * `fd_read`, so no byte is lost and a short read never blocks a longer one.
 */
export type WasiRead = () => Uint8Array | null;

const STDIN_FD = 0;
const STDIO = new Set([1, 2]);
/** WASI errno: bad file descriptor. */
const EBADF = 8;
/** The wasm sections' name decoder: import module and field names are
 * UTF-8 (the wasm spec's rule, the writer's TextEncoder), never
 * byte-per-char latin1. */
const NAME_UTF8 = new TextDecoder("utf-8");

/**
 * Extra host-side imports a module binds beyond the compiler's own shims:
 * one entry per `extern` declaration the module was built with, keyed by
 * (module, field) exactly as the import section names them — an `extern
 * "env" fn add(a: i32, b: i32) -> i32;` needs `imports.env.add`. Entries that
 * collide with a namespace the compiler provides (`wasi_snapshot_preview1`,
 * `rho`) keep the built-in shims: the module binds each (module, field) pair
 * once, and a rho-level `extern` re-declaring a WASI name shares the shim.
 *
 * `typedImports` is the same surface with the marshaling done for the host:
 * each function the module's `rho_abi` section declares and the table covers
 * is wrapped so a rich `string`/`Bytes`/`Array[byte]` parameter arrives as a
 * decoded string or a copied Uint8Array (never a linear-memory address), a
 * `bool` crosses as a JS boolean both ways, and a rich result may be a plain
 * JS value — the wrapper allocates through the module's own `rho_abi_alloc`
 * — or null, the boundary's allocation-failure report. See
 * `typedExternImports` for the full law. A (module, field) both options name
 * takes the RAW `imports` form — the raw object is the escape hatch and wins.
 */
export interface HostImports {
  imports?: WebAssembly.Imports;
  typedImports?: WebAssembly.Imports;
}

/**
 * The wasm import namespace rho's host clock rides: `rho_clock`, the
 * (module, field) pair the std/clock unit's extern declarations spell. It is
 * deliberately NOT a namespace the compiler builds into every module — only a
 * source whose reachable externs name it carries the import, so a program
 * that never reads the clock instantiates with no `rho_clock` group at all
 * (the same purity every other extern keeps).
 */
export const RHO_CLOCK_NAMESPACE = "rho_clock";

/**
 * The debugger step hook's import namespace: the instrumented build
 * (`debug = "full"`) binds exactly one function here — `step(frame, stmt)`,
 * the statement-boundary call the lowering inserts — and `rho run` treats
 * the namespace as its own (bound as a no-op unless a debugger drives it),
 * the same law the clock's namespace keeps.
 */
export const RHO_DEBUG_NAMESPACE = "rho_debug";

/**
 * The default host clock's function table — the pair std/clock wraps:
 *
 * - `monotonicMs() -> f64` — `performance.now()`: milliseconds on a
 *   monotonic clock whose origin is arbitrary (the page's or process's time
 *   origin). Durations and orderings read from it are honest; its absolute
 *   value means nothing.
 * - `wallEpochMs() -> f64` — `Date.now()`: whole milliseconds since the Unix
 *   epoch. Exact through 2^53 ms (long past any representable date), but a
 *   wall clock: it can jump when the machine's clock does.
 *
 * `performance` and `Date` are web standards Node also exposes globally, so
 * this one table is the default shim for the CLI's `rho run`, the site's
 * run paths and any embedder that wants the same semantics. A host that
 * supplies no clock group fails a clock-reading module at instantiate with
 * the engine's own missing-import error naming the pair — the loud refusal
 * every extern gives — and `rho run` lets `--extern rho_clock=<module.mjs>`
 * replace the group wholesale.
 */
const RHO_CLOCK_TABLE: Record<string, (...args: unknown[]) => number> = {
  monotonicMs(): number {
    return performance.now();
  },
  wallEpochMs(): number {
    return Date.now();
  },
  /**
   * The clock's ASYNC member (std/future's awaited sleep races it): the
   * host resolves the delivery after the span the call names — a real
   * timer here, the same wall law the pair above keeps. The signature is
   * the wrapped async shape `(ms, ticket, resolve)`: the ticket the module
   * handed over, and the resolve the loader's asyncHosts wrap appends (a
   * host driving the raw import passes none — the guard keeps that call
   * inert rather than crashing on the missing callback). A timer keeps the
   * embedding loop alive until it fires, so a `rho run` program that
   * sleeps holds the process for the span and the delivery lands before
   * exit; a page's run path drives the same table.
   */
  sleepMs(ms: unknown, _ticket: unknown, resolve?: unknown): number {
    const span = typeof ms === "number" && ms > 0 ? ms : 0;
    if (typeof resolve === "function") {
      setTimeout(() => (resolve as (ok: number) => void)(1), span);
    }
    return 0;
  },
};

/**
 * The default clock as the raw per-namespace group a host that runs its own
 * (module, field) mapping law merges into its import object — `rho run`
 * does exactly that (`externGroupsFor` binds each declared import by exact
 * field name first, then by the plain name after the `file.` qualifier an
 * extern declared in an imported file carries).
 */
export function rhoClockImports(): WebAssembly.Imports {
  return { [RHO_CLOCK_NAMESPACE]: { ...RHO_CLOCK_TABLE } };
}

/**
 * The default clock as the exact import-object group the wasm bytes in
 * `wasm` declare — the law `rho run` applies, done here for hosts that
 * instantiate through `instantiateRho`'s plain `imports` option: every
 * FUNCTION import in the `rho_clock` namespace binds the default table's
 * function under the field as the section spells it, falling back to the
 * plain name after the field's last `.` (an extern declared in an imported
 * file arrives qualified — `clock.monotonicMs` — and binds the table's
 * `monotonicMs`). Undefined when the module declares no `rho_clock` function
 * import at all, so a non-clock module's host merges nothing and keeps the
 * empty-import default; a `rho_clock` import NEITHER name covers is left
 * unbound, and instantiate fails with the engine's own missing-import error
 * naming the pair.
 */
export function rhoClockGroupFor(wasm: Uint8Array<ArrayBufferLike>): WebAssembly.Imports | undefined {
  // The same ArrayBuffer-backed re-wrap `instantiateRho` does (a view, no
  // copy): `WebAssembly.Module` wants a `BufferSource`, and a producer this
  // API documents never hands a SharedArrayBuffer-backed view — the engine
  // throws its own TypeError before any import is read then.
  const bytes: Uint8Array<ArrayBuffer> = ArrayBuffer.isView(wasm)
    ? new Uint8Array(wasm.buffer as ArrayBuffer, wasm.byteOffset, wasm.byteLength)
    : new Uint8Array(wasm);
  let mod: WebAssembly.Module;
  try {
    mod = new WebAssembly.Module(bytes);
  } catch {
    return undefined; // let instantiate report an unreadable module
  }
  // The table lookup carries a hasOwn guard: the import field name is
  // module-controlled source text, and a bare member lookup would answer an
  // inherited Object.prototype function for fields like `toString`, binding
  // a bogus clock instead of leaving the import unbound for the engine's
  // missing-import refusal.
  const clockFn = (name: string): ((...args: unknown[]) => number) | undefined =>
    Object.hasOwn(RHO_CLOCK_TABLE, name) ? RHO_CLOCK_TABLE[name] : undefined;
  let group: Record<string, (...args: unknown[]) => number> | undefined;
  for (const imp of WebAssembly.Module.imports(mod)) {
    if (imp.kind !== "function" || imp.module !== RHO_CLOCK_NAMESPACE) continue;
    const fn =
      clockFn(imp.name) ??
      (imp.name.includes(".") ? clockFn(imp.name.slice(imp.name.lastIndexOf(".") + 1)) : undefined);
    if (fn === undefined) continue;
    if (group === undefined) group = {};
    group[imp.name] = fn;
  }
  return group === undefined ? undefined : { [RHO_CLOCK_NAMESPACE]: group };
}

/**
 * The import object for a rho module, plus the hook that tells it where the
 * module's memory is. Most callers want `instantiateRho` instead. `read` is
 * optional: without it the module gets no `fd_read` import to bind, so a
 * module that reads input cannot instantiate — pass a source (an
 * end-of-input source is `() => null`) whenever the program may call
 * `readLine()`. `oomHook` is false by default, so a default-built module —
 * which imports no `rho.oom` — instantiates with no `rho` namespace at all;
 * pass true only for a module built with `oom: "hook"`. `imports` carries the
 * extern imports (see HostImports).
 */
export function wasiImports(
  write: WasiWrite,
  read?: WasiRead,
  opts?: { oomHook?: boolean } & HostImports,
): {
  imports: WebAssembly.Imports;
  attach: (instance: WebAssembly.Instance) => void;
} {
  let memory: WebAssembly.Memory | undefined;
  let decoder = new TextDecoder();
  /**
   * One span of the module's linear memory, in a shape TextDecoder
   * accepts: a view over a SHARED buffer — the threads build's memory,
   * whose buffer reads back as a SharedArrayBuffer — is refused by
   * decode's own law ("must not be shared"), so a span over one copies
   * before the decode. A plain memory's spans stay zero-copy subarrays.
   * The check reads the `SharedArrayBuffer` binding through `globalThis`:
   * a browser page the COOP/COEP headers do not isolate has no such
   * binding at all, and a bare `instanceof` would raise a ReferenceError
   * there — this shim rides the playground's run paths, every run of
   * which decodes through it.
   */
  const sharedTag = (globalThis as { SharedArrayBuffer?: typeof SharedArrayBuffer }).SharedArrayBuffer;
  const decodable = (bytes: Uint8Array<ArrayBufferLike>, start: number, end: number): Uint8Array<ArrayBuffer> =>
    sharedTag !== undefined && bytes.buffer instanceof sharedTag ? bytes.slice(start, end) : bytes.subarray(start, end) as Uint8Array<ArrayBuffer>;
  // Views over the module's linear memory, cached across calls and refreshed
  // only when growing the memory replaces the buffer behind `memory.buffer`.
  let cachedBuffer: ArrayBuffer | undefined;
  let view: DataView | undefined;
  let bytes: Uint8Array | undefined;
  const refreshViews = (): { view: DataView; bytes: Uint8Array } => {
    const buffer = memory!.buffer;
    if (view === undefined || bytes === undefined || buffer !== cachedBuffer) {
      cachedBuffer = buffer;
      view = new DataView(buffer);
      bytes = new Uint8Array(buffer);
    }
    return { view: view!, bytes: bytes! };
  };
  // The unread remainder of the chunk the source returned last.
  let pending: Uint8Array | undefined;
  let pendingOffset = 0;

  /** Copy up to `want` input bytes into `target` at `start`; returns how many landed. */
  const pull = (target: Uint8Array, start: number, want: number): number => {
    let filled = 0;
    while (filled < want) {
      if (pending === undefined || pendingOffset >= pending.length) {
        const chunk = read?.();
        pendingOffset = 0;
        // A null or empty chunk is the end of the source.
        if (chunk === null || chunk === undefined || chunk.length === 0) {
          pending = undefined;
          break;
        }
        pending = chunk;
      }
      const take = Math.min(want - filled, pending.length - pendingOffset);
      target.set(pending.subarray(pendingOffset, pendingOffset + take), start + filled);
      pendingOffset += take;
      filled += take;
    }
    return filled;
  };

  const wasi: NonNullable<WebAssembly.Imports["wasi_snapshot_preview1"]> = {
    // Every module with a `main` imports this for its `_start` wrapper, and
    // never returns from it: the throw below is how the host ends the run.
    proc_exit(code: number): never {
      throw new RhoExit(code);
    },
    fd_write(fd: number, iovs: number, iovsLen: number, nwritten: number): number {
      if (!STDIO.has(fd)) return EBADF;
      if (memory === undefined) return EBADF;
      const { view, bytes } = refreshViews();
      // The iovec arguments are the module's own numbers, so every read this
      // loop is about to make is checked first: the iovec table and the
      // result pointer must sit inside linear memory, and each iovec's span
      // must too. A hand-built module that lies about any of them gets the
      // same EBADF refusal a bad descriptor gets — never a host-side
      // RangeError escaping into the module call, and never a decode driven
      // past the memory's end by a claimed length.
      const size = memory.buffer.byteLength;
      if (iovs < 0 || iovsLen < 0 || iovs + iovsLen * 8 > size) return EBADF;
      if (nwritten < 0 || nwritten + 4 > size) return EBADF;
      let total = 0;
      let text = "";
      for (let i = 0; i < iovsLen; i++) {
        const ptr = view.getUint32(iovs + i * 8, true);
        const len = view.getUint32(iovs + i * 8 + 4, true);
        if (ptr + len > size) return EBADF;
        // A character cut in two by an iovec boundary is finished by the next one.
        text += decoder.decode(decodable(bytes, ptr, ptr + len), { stream: i < iovsLen - 1 });
        total += len;
      }
      view.setUint32(nwritten, total, true);
      write(text, fd);
      return 0;
    },
  };

  if (read !== undefined) {
    wasi.fd_read = (fd: number, iovs: number, iovsLen: number, nread: number): number => {
      if (fd !== STDIN_FD) return EBADF;
      if (memory === undefined) return EBADF;
      const { view, bytes } = refreshViews();
      // The iovec law fd_write applies, enforced before ANY byte moves: the
      // table and the result pointer are checked below, and then a pre-pass
      // walks EVERY span before the first pull. A lie in a later entry must
      // not cost the honest earlier spans their input and their bytes in
      // memory — a refused call leaves the source and the module's memory
      // exactly as it found them, answered with the same EBADF a bad
      // descriptor gets, never a host-side RangeError escaping into the
      // module call. The fill loop keeps its own per-span check because an
      // earlier span's fill can overwrite a later entry of a self-overlapping
      // table: the pre-pass validated the original values, and every write
      // must still be bounded by the values it actually uses.
      const size = memory.buffer.byteLength;
      if (iovs < 0 || iovsLen < 0 || iovs + iovsLen * 8 > size) return EBADF;
      if (nread < 0 || nread + 4 > size) return EBADF;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = view.getUint32(iovs + i * 8, true);
        const len = view.getUint32(iovs + i * 8 + 4, true);
        if (ptr + len > size) return EBADF;
      }
      let total = 0;
      let exhausted = false;
      for (let i = 0; i < iovsLen && !exhausted; i++) {
        const ptr = view.getUint32(iovs + i * 8, true);
        const len = view.getUint32(iovs + i * 8 + 4, true);
        if (ptr + len > size) return EBADF;
        const filled = pull(bytes, ptr, len);
        total += filled;
        // The source ran dry before the buffer was full.
        exhausted = filled < len;
      }
      view.setUint32(nread, total, true);
      return 0;
    };
  }

  return {
    attach(instance) {
      const exported = instance.exports["memory"];
      memory = exported instanceof WebAssembly.Memory ? exported : undefined;
    },
    imports: {
      // Extern imports first, so a name the compiler also provides keeps the
      // built-in shim below (see HostImports). preview1 is the one namespace
      // merged per FUNCTION instead: the caller's binding wins (a host's own
      // fs shim must survive — the fs tier's whole contract is that the host
      // supplies it), and the built-in fills the run's floor (proc_exit,
      // fd_write, the stdin fd_read) so a partial shim still prints.
      ...opts?.imports,
      wasi_snapshot_preview1: {
        ...wasi,
        ...opts?.imports?.wasi_snapshot_preview1,
      },
      // `rho.oom` only when asked: default-built modules import nothing in
      // the `rho` namespace, so an empty import object works everywhere.
      ...(opts?.oomHook === true
        ? {
            rho: {
              // The allocator hits this when memory.grow refuses, passing the
              // refused byte count and the allocation site — the same two
              // facts the trap-mode record carries; the throw ends the run
              // the way proc_exit ends it — never returning to the module.
              oom(bytes: number, site: number): never {
                throw new RhoOOM(bytes, site);
              },
            },
          }
        : {}),
    },
  };
}

/**
 * Thrown by `instantiateRho` when the module's `rho_abi` prologue names an
 * `abiMajor` other than the one this host implements — the one refusal the
 * versioning law has (an `abiMinor` addition never refuses; its unknown
 * clear-bit records simply skip). The major guards the whole binary
 * contract — prologue, record grammar, kind meanings — so a mismatched
 * pair must refuse to load, naming both numbers, instead of reading a
 * future module's memory wrong.
 */
export class RhoAbiMismatch extends Error {
  /** The abiMajor.abiMinor pair the module was built with. */
  readonly moduleVersion: { major: number; minor: number };
  /** The abiMajor.abiMinor pair this host implements. */
  readonly hostVersion: { major: number; minor: number };

  constructor(moduleVersion: { major: number; minor: number }, hostVersion: { major: number; minor: number }) {
    super(
      `module needs rho ABI ${moduleVersion.major}.${moduleVersion.minor}, this host implements ` +
        `${hostVersion.major}.${hostVersion.minor} — recompile the module`,
    );
    this.name = "RhoAbiMismatch";
    this.moduleVersion = moduleVersion;
    this.hostVersion = hostVersion;
  }
}

/**
 * Whether THIS engine can run the SIMD tier: `WebAssembly.validate` over the
 * feature-probe module the tier table carries (features.ts) — a tiny module
 * whose body contains one v128 operation (`f32x4.add`), a v128 parameter and
 * a v128 result, the exact shape compiled SIMD code needs, so a host that
 * validates the probe rejects an unsupported engine BEFORE any module bytes
 * are compiled or instantiated. Pure and side-effect-free; the probe is a
 * fixed byte constant, so the answer is a single validate call (browsers may
 * cache it: the feature cannot appear or disappear at runtime). This is the
 * `"simd"` row of `missingWasmFeatures`' probe table, kept as its own named
 * function because the bench page and the docs speak of it directly.
 *
 * The JS API itself cannot pass v128 across exports/imports (the checker
 * refuses every host-boundary use), so the only thing a SIMD module needs
 * from its engine is INTERNAL v128 support — exactly what this probe tests.
 */
export function simdSupported(): boolean {
  const probe = wasmFeatureProbe("simd");
  return probe !== undefined && WebAssembly.validate(probe);
}

/**
 * Thrown by `instantiateRho` when the engine cannot run the compiled
 * module's SIMD code (no 128-bit vector support) — the section-less
 * fallback's refusal, named so a host can distinguish "this engine is too
 * old for the program" from any other instantiation failure. A module whose
 * section records its features gets the finer `RhoFeatureUnsupported`
 * instead, naming every missing tier.
 */
export class RhoSimdUnsupported extends Error {
  constructor() {
    super(
      "this WebAssembly engine does not support 128-bit SIMD (v128), which the compiled module's std/simd code requires",
    );
    this.name = "RhoSimdUnsupported";
  }
}

/**
 * Thrown by `instantiateRho` when a module's `rho_abi` section records wasm
 * features the engine cannot prove — a feature whose probe module fails
 * `WebAssembly.validate`, or a name this host does not know at all (a newer
 * producer's tier). `missing` carries the names in the section's order and
 * the message lists them, so the refusal says exactly which tier the engine
 * lacks instead of surfacing the engine's bare compile error.
 */
export class RhoFsUnavailable extends Error {
  /** The fs-tier preview1 functions the module imports, in import order. */
  readonly wanted: string[];

  constructor(wanted: string[]) {
    super(
      `the module reads the file system (preview1 ${wanted.map((f) => `'${f}'`).join(", ")}) and this host binds no fs shim — ` +
        "pass one through the `imports` option (`wasi_snapshot_preview1`, the fs tier: node:fs on Node, the Origin-Private File System or an in-memory map on a page); " +
        "a host binding neither refuses by name, the way every host group does",
    );
    this.name = "RhoFsUnavailable";
    this.wanted = wanted;
  }
}

/**
 * Thrown by `instantiateRho` when a module's import section names preview1's
 * blocking wait (`poll_oneoff` — std/clock's `sleep`) and the caller supplied
 * no binding for it. A blocking host binds the shim (the CLI's own does —
 * preview1's poll over a real wait); a browser page CANNOT block its thread
 * at all, so there the refusal is the answer, and the door that fits it is
 * the language's `await` (the async seam — a page program that needs to wait
 * waits asynchronously, never by stopping the thread). The refusal names the
 * function, the tier and the alternative, the way every host group's does.
 */
export class RhoPollUnavailable extends Error {
  /** The poll-tier preview1 functions the module imports, in import order. */
  readonly wanted: string[];

  constructor(wanted: string[]) {
    super(
      `the module blocks on the host (preview1 ${wanted.map((f) => `'${f}'`).join(", ")}, the wasi-poll tier — std/clock's sleep) ` +
        "and this host binds no shim for it: a blocking host passes one through the `imports` option (`wasi_snapshot_preview1.poll_oneoff`, a real wait — the CLI's own does); " +
        "a browser page cannot block its thread at all, so there this refusal is the answer and the language's `await` (the async seam) is the door that fits it",
    );
    this.name = "RhoPollUnavailable";
    this.wanted = wanted;
  }
}

export class RhoFeatureUnsupported extends Error {
  /** The recorded feature names this engine cannot prove, in the section's order. */
  readonly missing: string[];

  constructor(missing: string[]) {
    super(
      `this WebAssembly engine cannot run the compiled module — it needs the wasm feature${missing.length === 1 ? "" : "s"} ` +
        missing.map((f) => `'${f}'`).join(", ") +
        ", which this engine does not provide (rebuild without the feature, or run on an engine that has it)",
    );
    this.name = "RhoFeatureUnsupported";
    this.missing = missing;
  }
}

/**
 * The shared linear memory a threads build imports (`[build].features`
 * including `"threads"`), read straight from the module's import section:
 * `{ initial, maximum }` in pages, or undefined when the module imports no
 * SHARED memory (the shared flag — limits byte 0x03 — is the marker; a
 * plain memory import is some other producer's contract and answers
 * undefined). These are the two numbers the importing host creates the one
 * `WebAssembly.Memory({ initial, maximum, shared: true })` with — the
 * memory object every instance (the program's own, and every worker the
 * host's glue spawns) must receive under `rho.memory`, because a defined
 * memory would give each instantiation its OWN buffer. The walk is the
 * ABI readers' discipline: bounds-checked, never throwing — a malformed
 * section answers undefined and the engine's own instantiate error speaks.
 *
 * The runtime pool carries this walk's twin (packages/runtime/src/pool.ts
 * `readSharedMemoryImport`) so a page needs no compiler bundle; one walk
 * spelled twice must give both packages the same answer for every byte
 * stream — an agreement pinned over a fixture matrix plus a seeded
 * differential in tools/agreement-pins.test.mjs.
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
  const name = (len: number): string | undefined => {
    if (p + len > wasm.length) return undefined;
    const text = NAME_UTF8.decode(wasm.subarray(p, p + len));
    p += len;
    return text;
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
        if (moduleLen === undefined || name(moduleLen) === undefined) return undefined;
        const fieldLen = u32();
        if (fieldLen === undefined || name(fieldLen) === undefined) return undefined;
        if (p >= wasm.length) return undefined;
        const kind = wasm[p++]!;
        if (kind === 0x02) {
          if (p >= wasm.length) return undefined;
          const flags = wasm[p++]!;
          const initial = u32();
          if (initial === undefined) return undefined;
          // Only a SHARED import (flag bit 1 set — the format pairs it with
          // the has-maximum bit, limits byte 0x03) is the
          // threads build's memory; anything else is not ours to create.
          if ((flags & 0x02) === 0) return undefined;
          const maximum = u32();
          if (maximum === undefined) return undefined;
          return { initial, maximum };
        }
        if (kind === 0x00) {
          // A function import: one type-index u32.
          if (u32() === undefined) return undefined;
        } else if (kind === 0x01) {
          // A table import: the element-type byte, then the limits (the
          // flags byte, the initial count, and the maximum when the flags
          // carry it) — the binary order the spec spells.
          if (p >= wasm.length) return undefined;
          p += 1; // the element-type byte: consumed, its value unchecked here
          if (p >= wasm.length) return undefined;
          const tableFlags = wasm[p++]!;
          if (u32() === undefined) return undefined;
          if ((tableFlags & 0x01) !== 0 && u32() === undefined) return undefined;
        } else if (kind === 0x03) {
          // A global import: valtype byte then mutability byte.
          if (p + 2 > wasm.length) return undefined;
          p += 2;
        } else {
          // A tag import (exception handling) or anything newer: one
          // attribute byte plus a type index — refuse the whole walk
          // rather than guess; the engine's instantiate error is the
          // honest voice for a module this host cannot read.
          return undefined;
        }
        // An entry may not spill past its section's frame: a section size
        // that lies ends the walk here, the same frame law the runtime
        // pool's twin walk keeps (the engine's instantiate error is the
        // honest voice for a module whose sections do not parse).
        if (p > bodyEnd) return undefined;
      }
      return undefined;
    }
    p = bodyEnd;
  }
  return undefined;
}

/**
 * The module's linear-memory limits in pages, read straight from the bytes:
 * `{ initial, maximum }` where `maximum` is the declared cap (undefined when
 * the module declares none — the engine's wasm32 ceiling, 65,536 pages, is
 * then the law), or undefined when the module defines and imports no memory
 * at all. An IMPORTED memory (the threads build's shared one) answers its
 * import's limits — the module's only memory either way, so the first memory
 * the walk meets is the answer. This is what a failure report reads to print
 * the current pages against the maximum after an out of memory: the trap
 * record names the refused bytes, the instance's memory names the pages the
 * run reached, and this walk names the ceiling those pages hit. The walk is
 * the ABI readers' discipline (bounds-checked, never throwing — a malformed
 * section answers undefined).
 */
export function readMemoryLimits(wasm: Uint8Array): { initial: number; maximum?: number } | undefined {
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
  const limits = (): { initial: number; maximum?: number } | undefined => {
    if (p >= wasm.length) return undefined;
    const flags = wasm[p++]!;
    const initial = u32();
    if (initial === undefined) return undefined;
    if ((flags & 0x01) === 0) return { initial };
    const maximum = u32();
    if (maximum === undefined) return undefined;
    return { initial, maximum };
  };
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const size = u32();
    if (size === undefined) return undefined;
    const bodyEnd = p + size;
    if (bodyEnd < p || bodyEnd > wasm.length) return undefined;
    if (id === 2) {
      // The import section: a memory import (kind 0x02) is the threads
      // build's shared memory — the module's only memory — and its limits
      // are the answer. Other import kinds skip past their payloads.
      const count = u32();
      if (count === undefined) return undefined;
      for (let i = 0; i < count; i++) {
        const moduleLen = u32();
        if (moduleLen === undefined) return undefined;
        if (p + moduleLen > wasm.length) return undefined;
        p += moduleLen;
        const fieldLen = u32();
        if (fieldLen === undefined) return undefined;
        if (p + fieldLen > wasm.length) return undefined;
        p += fieldLen;
        if (p >= wasm.length) return undefined;
        const kind = wasm[p++]!;
        if (kind === 0x02) return limits();
        if (kind === 0x00) {
          if (u32() === undefined) return undefined;
        } else if (kind === 0x01) {
          if (p >= wasm.length) return undefined;
          const flags = wasm[p++]!;
          if (u32() === undefined) return undefined;
          if ((flags & 0x01) !== 0 && u32() === undefined) return undefined;
          if (p >= wasm.length) return undefined;
          p += 1; // the element type byte
        } else if (kind === 0x03) {
          if (p + 2 > wasm.length) return undefined;
          p += 2;
        } else {
          // A tag import or anything newer: refuse the walk rather than
          // guess — the engine's instantiate error is the honest voice.
          return undefined;
        }
      }
    } else if (id === 5) {
      // The memory section: one defined memory is the ordinary build's
      // shape; its limits are the answer.
      const count = u32();
      if (count === undefined) return undefined;
      if (count < 1) return undefined;
      return limits();
    }
    p = bodyEnd;
  }
  return undefined;
}

/**
 * The trap law's host-side answer, read off a live instance: `kind` is the
 * trap record's kind word (0 = nothing pending — a fresh instance, or one
 * whose next export entry has since re-entered and cleared the record:
 * every export entry's prologue stores kind 0, so the pair is read after
 * the trap and before the recovery call), and `leaked`
 * is the trapped call's surviving allocations — the difference
 * `__rho_trap_leaked()` answers against the live-object count the export
 * boundary recorded at entry. `leaked` is an UPPER BOUND on what the trap
 * leaked: everything the call's locals still owned when the frames were
 * abandoned. The record's remaining words (index, length, offset,
 * msgPtr/msgLen) stay readable from the exported memory at
 * `TRAP_RECORD_ADDR` — or through the `rho_trap(ptr, cap) -> len`
 * specification export — for hosts that locate the failure; this helper covers
 * the two questions every host asks first — what happened, and how much
 * did it leave behind.
 *
 * THE GUIDANCE the number serves (spec/internals/memory.md): a trap leaves
 * the HEAP valid — free lists and RC headers — but the program's logical
 * state may be half-changed, so a STATEFUL kernel is re-instantiated after
 * a trap and a STATELESS one may continue. Resources held only by locals
 * (files, handles) leak until unwinding lands. The instance itself stays
 * safe to call: any export runs to completion correctly after a trap, and
 * the exit-time leak check reads only what genuinely survived.
 *
 * A module without the specification export (another producer's, or a
 * hand-trimmed one) answers `leaked: 0` rather than guessing.
 */
export interface RhoTrapState {
  /** The trap record's kind word: 0 none pending, 2 out of memory, 1 index
   * out of bounds, and so on (the TRAP_KIND_* table in ir.ts). */
  kind: number;
  /** The trapped call's surviving allocations (0 when `kind` is 0). */
  leaked: number;
}

/**
 * Read `trapState()` off an instance (see `RhoTrapState`): the trap
 * record's kind from the exported memory, and — only when a trap is
 * actually pending — the leaked count from the `__rho_trap_leaked()`
 * specification export. Calling it between calls (kind 0) reports no
 * leak even though the export would answer the previous call's net
 * allocation: the leaked count means something only alongside a trap.
 */
export function trapState(instance: WebAssembly.Instance): RhoTrapState {
  const memoryExport = instance.exports["memory"];
  if (!(memoryExport instanceof WebAssembly.Memory)) return { kind: 0, leaked: 0 };
  // A fresh DataView per call: memory.grow replaces the buffer underneath
  // any cached view, and this read is always about the current buffer.
  const view = new DataView(memoryExport.buffer);
  const kind = view.getUint32(TRAP_RECORD_ADDR, true);
  if (kind === 0) return { kind: 0, leaked: 0 };
  const leakedFn = instance.exports["__rho_trap_leaked"];
  const leaked = typeof leakedFn === "function" ? Number(leakedFn()) : 0;
  return { kind, leaked };
}

/**
 * Instantiate a compiled rho module. Whatever it writes goes to `write`; the
 * bytes it reads with `readLine()` come from `read`, whose default is an
 * end-of-input source, so a program that reads stdin sees it as empty unless
 * a source is given. Calling the module's `_start` export ends the run by
 * throwing `RhoExit`, carrying the status `main()` returned. A default-built
 * program that allocates past its memory limit ends the call by trapping
 * (with the kind-2 record in its exported memory); pass `oomHook: true` for
 * a module built with `oom: "hook"`, whose allocation failure throws
 * `RhoOOM` instead. `imports` supplies the extern imports (see HostImports):
 * a module whose externs the object does not cover fails to instantiate with
 * the engine's own missing-import error naming the pair. `typedImports` is
 * the marshaled form of the same surface — see HostImports and
 * `typedExternImports`; a (module, field) pair both options name takes the
 * raw form. A module whose
 * `rho_abi` section names a format version this host does not understand is
 * refused up front with `RhoAbiMismatch` — a module and a host that disagree
 * about the ABI must fail loudly, never corrupt memory. The same section
 * records the wasm features the module's code needs; `instantiateRho` probes
 * each with `WebAssembly.validate` over a tiny per-feature module and refuses
 * with `RhoFeatureUnsupported` naming the missing ones before instantiating.
 *
 * `wasm` accepts `Uint8Array<ArrayBufferLike>` beside `BufferSource` — the
 * HOST side carries the widening, not `CompileResult`. Under TS 5.7+ the
 * typed-array types grew a buffer-type parameter whose default makes
 * `CompileResult.wasm`'s `Uint8Array` mean `Uint8Array<ArrayBufferLike>`,
 * while the DOM lib narrowed `BufferSource` to `ArrayBufferView<ArrayBuffer>`:
 * the compiler cannot prove the emitted bytes sit on an `ArrayBuffer`, so the
 * documented `instantiateRho(result.wasm)` flow failed strict mode and hosts
 * needed a `new Uint8Array(wasm)` re-wrap that changes nothing at runtime.
 * This parameter is the honest smaller fix (the type annotation is this
 * package's contract; the emitter's return type stays as-is). The cast below
 * adds no trust: every producer this API documents hands an ArrayBuffer-backed
 * view, and a SharedArrayBuffer-backed one makes `WebAssembly.instantiate`
 * throw its own TypeError before any module runs.
 */
export async function instantiateRho(
  wasm: BufferSource | Uint8Array<ArrayBufferLike>,
  write: WasiWrite = () => {},
  read: WasiRead = () => null,
  opts?: { oomHook?: boolean; memory?: WebAssembly.Memory; asyncHosts?: boolean } & HostImports,
): Promise<WebAssembly.Instance> {
  // `bytes` must stay an ArrayBuffer-backed view for `WebAssembly.instantiate`
  // (a `BufferSource`); see the widening note above for the one cast's reason.
  const bytes: Uint8Array<ArrayBuffer> = ArrayBuffer.isView(wasm)
    ? new Uint8Array(wasm.buffer as ArrayBuffer, wasm.byteOffset, wasm.byteLength)
    : new Uint8Array(wasm);
  // The one reader walks the section (the prologue's identity pair, the
  // feature list, everything else the loader and the probes need); the
  // refusal reason tells a section-less module (another producer's, or a
  // hand-trimmed one — the coarse fallback applies) from a refused one.
  let refusal: string | undefined;
  let modulePair: { major: number; minor: number } | undefined;
  const abi = readRhoAbi(bytes, {
    refuse: (reason) => (refusal = reason),
    onPrologue: (abiVersion) => (modulePair = abiVersion),
  });
  if (refusal !== undefined) {
    if (abi !== undefined) throw new Error("unreachable: a refusal always refuses the section");
    if (refusal.startsWith("the module carries no rho_abi section")) {
      // Section-less: the coarse fallback below decides.
    } else if (refusal.startsWith("module needs rho ABI")) {
      throw new RhoAbiMismatch(modulePair!, { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR });
    } else {
      throw new Error(`this module's rho_abi section is unreadable: ${refusal} — recompile the module`);
    }
  }
  // Feature probing before any instantiate work: a module whose `rho_abi`
  // section records the wasm features its code needs is checked tier by
  // tier — `WebAssembly.validate` over one tiny probe module per recorded
  // feature — and a feature the engine cannot prove refuses the
  // instantiation BY NAME (RhoFeatureUnsupported) instead of the engine's
  // bare CompileError. A section-less module keeps the coarse fallback: a
  // module the engine cannot validate on a v128-less engine is a SIMD
  // module, refused as such; a valid module proceeds and any genuine
  // validation failure then surfaces from instantiate itself with its own
  // precise message.
  if (abi !== undefined) {
    const missing = missingWasmFeatures(abi.features);
    if (missing.length > 0) throw new RhoFeatureUnsupported(missing);
  } else if (!WebAssembly.validate(bytes) && !simdSupported()) {
    throw new RhoSimdUnsupported();
  }
  // The fs tier's named refusal: the module's import section names preview1
  // fs-tier functions (`path_*`, the file `fd_*`) and the caller supplied no
  // binding for them — the refusal names the tier and the cure, the same
  // law the rho_* host groups keep. The poll tier scans the same walk: a
  // module importing `poll_oneoff` (std/clock's sleep) without a binding
  // refuses by name too, with the await door named for the page hosts that
  // cannot block their thread. The streams tier needs no scan: every
  // rho host binds print's `fd_write` (this file's own shim below).
  {
    const mod = new WebAssembly.Module(bytes);
    const wanted: string[] = [];
    const wantedPoll: string[] = [];
    const bound = opts?.imports?.wasi_snapshot_preview1 as Record<string, unknown> | undefined;
    for (const imp of WebAssembly.Module.imports(mod)) {
      if (imp.kind !== "function" || imp.module !== "wasi_snapshot_preview1") continue;
      const tier = wasiTierForFunction(imp.name);
      if (tier !== "wasi-fs" && tier !== "wasi-poll") continue;
      if (bound !== undefined && Object.hasOwn(bound, imp.name)) continue;
      if (tier === "wasi-fs") wanted.push(imp.name);
      else wantedPoll.push(imp.name);
    }
    if (wanted.length > 0) throw new RhoFsUnavailable(wanted);
    if (wantedPoll.length > 0) throw new RhoPollUnavailable(wantedPoll);
  }
  // The typed extern wrappers ride the same import object: each declared
  // extern the table covers binds through typedExternImports (which reads the
  // module's own rho_abi section for the signatures), merged UNDER a raw
  // `imports` object — the raw form is the escape hatch and wins a pair. The
  // covered OPTIONAL externs come back separately (`optionalBindings`): they
  // contribute no wasm import, so their wrappers join the module's exported
  // `rho_optional` table after instantiation, below.
  let externs = opts?.imports;
  let typedAttach: ((instance: WebAssembly.Instance) => void) | undefined;
  let optionalTypedBindings: { module: string; name: string; slot: number; wrapper: (...args: unknown[]) => unknown }[] = [];
  if (opts?.typedImports !== undefined) {
    const typed = typedExternImports(bytes, opts.typedImports);
    if (Object.keys(typed.imports).length > 0) {
      externs = externs === undefined ? typed.imports : { ...typed.imports, ...externs };
      typedAttach = typed.attach;
    }
    optionalTypedBindings = typed.optionalBindings;
  }
  const host = wasiImports(
    write,
    read,
    externs === undefined ? opts : { ...opts, imports: externs },
  );
  // The threads build's shared memory: the module imports it (`rho.memory`,
  // shared limits — readSharedMemoryImport), so THIS host creates the one
  // `WebAssembly.Memory({ initial, maximum, shared: true })` and binds it
  // before instantiating. The memory object itself is the sharing: a host
  // that wants workers hands the SAME object to their instances (the
  // buffer reads back as a SharedArrayBuffer, and worker-thread hosts may
  // post the Memory object directly). The `rho` namespace merge keeps the
  // oom hook when the module asks for both.
  const sharedLimits = readSharedMemoryImport(bytes);
  let importsForInstantiate = host.imports;
  if (sharedLimits !== undefined) {
    // The host may hand its OWN shared memory (the worker pool's — the
    // object its workers already hold) instead of letting this loader
    // create one; a mismatch with the import's limits is a refused
    // instantiation the engine's validation names anyway. No shared
    // import and a memory given is a refused option — the memory would
    // never be bound, and a knob that silently did nothing would be a
    // typo wearing a name.
    if (opts?.memory !== undefined) {
      importsForInstantiate = { ...host.imports, rho: { ...host.imports.rho, memory: opts.memory } };
    } else {
      const shared = new WebAssembly.Memory({ initial: sharedLimits.initial, maximum: sharedLimits.maximum, shared: true });
      importsForInstantiate = { ...host.imports, rho: { ...host.imports.rho, memory: shared } };
    }
  } else if (opts?.memory !== undefined) {
    throw new Error(
      "instantiateRho: opts.memory names a memory this module does not import — the module was not built with the threads feature (a shared memory to bind), so there is no rho.memory to hand",
    );
  }
  // The async face (opt-in): the module's async externs — the rows the
  // section's async-imports record spells — get their imports wrapped so
  // the host's function receives the delivery resolve as its LAST argument
  // (the wasm args stay (declared..., ticket); the extra JS argument is
  // invisible to the engine and to a host that ignores it). The resolve
  // late-binds the instance — the exports do not exist at wrap time — and
  // calls the module's `rho_async_resolve$<ordinal>` with the call's own
  // ticket. A caller that passes no function for a row leaves the import
  // unbound: the engine's own missing-import refusal names it, the same
  // law every extern keeps.
  const asyncCell: { instance?: WebAssembly.Instance } = {};
  if (opts?.asyncHosts === true && abi !== undefined && abi.asyncImports.length > 0) {
    const table = importsForInstantiate as Record<string, Record<string, unknown>>;
    for (const row of abi.asyncImports) {
      const group = table[row.module];
      const fn = group?.[row.name];
      if (group === undefined || typeof fn !== "function") continue;
      group[row.name] = (...args: unknown[]) => {
        const resolve = (ok: number, value?: number | bigint, errName?: number, errMsg?: number): void => {
          const resolveFn = asyncCell.instance?.exports[`rho_async_resolve$${row.ordinal}`] as
            | ((...a: unknown[]) => void)
            | undefined;
          if (resolveFn === undefined) return;
          resolveFn(args[args.length - 1], ok, value ?? 0, errName ?? 0, errMsg ?? 0);
        };
        return (fn as (...a: unknown[]) => unknown)(...args, resolve);
      };
    }
  }
  const { instance } = await WebAssembly.instantiate(bytes, importsForInstantiate);
  host.attach(instance);
  typedAttach?.(instance);
  bindOptionalExterns(instance, bytes, externs, optionalTypedBindings);
  if (opts?.asyncHosts === true) asyncCell.instance = instance;
  return instance;
}

/**
 * Bind a module's OPTIONAL externs: the pairs the host's tables covered are
 * written into the exported `rho_optional` table at their recorded slots
 * (typed wrappers first, the raw `imports` object underneath winning a
 * collision — the same precedence the instantiate path keeps), the rest of
 * the slots stay null. A JS function is not itself a funcref (the engines
 * accept only WASM function objects in a table), so each binding crosses
 * the host-function bridge first — the minimal module whose export forwards
 * to the callable. An instance with no such table has nothing optional;
 * binding nothing is the no-op every non-optional module takes.
 */
function bindOptionalExterns(
  instance: WebAssembly.Instance,
  bytes: Uint8Array<ArrayBuffer>,
  rawImports: WebAssembly.Imports | undefined,
  typedBindings: readonly { module: string; name: string; slot: number; wrapper: (...args: unknown[]) => unknown }[],
): void {
  const table = instance.exports["rho_optional"];
  if (!(table instanceof WebAssembly.Table)) return;
  // A typed wrapper's shape follows its row (the scalar widths, the
  // unit-less forward otherwise); the raw form binds through the same
  // bridge with the row's own signature.
  const rows = readRhoAbi(bytes)?.imports ?? [];
  const rowOf = new Map<string, (typeof rows)[number]>();
  for (const row of rows) rowOf.set(`${row.module}.${row.name}`, row);
  for (const binding of typedBindings) {
    const row = rowOf.get(`${binding.module}.${binding.name}`);
    const params = (row?.params ?? []).map((p) => bridgeValType(p.kind === "scalar" ? p.name : undefined, p.kind));
    const results = row?.result !== undefined ? [bridgeValType(row.result.kind === "scalar" ? row.result.name : undefined, row.result.kind)] : [];
    table.set(
      binding.slot,
      hostFunctionBridge(params, results, binding.wrapper) as (...args: never[]) => unknown,
    );
  }
  // The raw form's coverage of an optional pair: a raw entry needs no
  // wrapper — the raw law hands pointers, and the host reads them itself.
  if (rawImports !== undefined) {
    for (const row of rows) {
      if (row.optional === undefined) continue;
      const provided = (rawImports[row.module] as Record<string, unknown> | undefined)?.[row.name];
      if (typeof provided !== "function") continue;
      const params = row.params.map((p) => bridgeValType(p.kind === "scalar" ? p.name : undefined, p.kind));
      const results = row.result !== undefined ? [bridgeValType(row.result.kind === "scalar" ? row.result.name : undefined, row.result.kind)] : [];
      table.set(
        row.optional.slot,
        hostFunctionBridge(params, results, provided as (...args: unknown[]) => unknown) as (...args: never[]) => unknown,
      );
    }
  }
}


// ---------------------------------------------------------------------------
// The light host face: everything a host needs to RUN and inspect compiled
// modules — the ABI and declarations readers, the per-module diagnostic
// location, the host device groups and their replay/transcript parsers, the
// link-table builders and the ABI json/WIT writers — re-exported beside this
// module's own instantiate/trap machinery so a host that never compiles can
// take all of it from one entry (`@play-rho/compiler/host`) without loading
// the pipeline (parser, checker, passes, emitter — the main entry's graph,
// tens of milliseconds where this face is single-digit). The re-exports sit
// at the file's end: every source here is a leaf or a light cluster, and a
// re-export-triggered evaluation of this module is over before the cycle
// back through process.js can touch a binding.
// ---------------------------------------------------------------------------

export {
  ABI_VALUE_KIND_CODES,
  RHO_ARRAY_TS_TYPES,
  RHO_SCALAR_TS_TYPES,
  isArrayValue,
  invokeSlotWidth,
  isCollectionValue,
  isObjectValue,
  readRhoAbi,
  rhoValueTsType,
} from "./abi.js";
export { wasmFeatureProbe } from "./features.js";
export { RHO_CORE_MODULE, CORE_VERSION_EXPORT } from "./wasm/emit/dynamiccore.js";
export { OPTIONAL_TABLE_EXPORT } from "./wasm/emit/exportsurface.js";
export { offsetToLineCol, formatDiagnostic } from "./span.js";
export { rhoTsPrefix, rhoTsNames, tsParamName, walkDeclarableMethods, generateDeclarations, TS_IDENTIFIER, TS_RESERVED } from "./dts.js";
export { generateAbiJson } from "./abijson.js";
export { generateWit } from "./wit.js";
export { linkImportModule, pruneLinkedModule, registerLinkTypes } from "./link.js";
export { RHO_ENV_NAMESPACE, rhoEnvGroupFor } from "./env.js";
export { INTERRUPT_REFUSAL_MESSAGE, RHO_PROCESS_NAMESPACE, rhoProcessGroupFor } from "./process.js";
export { RHO_CANVAS_NAMESPACE, rhoCanvasGroupFor } from "./canvas.js";
export { RHO_MIDI_NAMESPACE, parseMidiTranscript, replayDeviceMakerForMidi, rhoMidiGroupFor } from "./midi.js";
export { RHO_SERIAL_NAMESPACE, parseSerialTranscript, replayDeviceMaker, rhoSerialGroupFor } from "./serial.js";
export { RHO_WEBAUDIO_NAMESPACE, rhoWebAudioGroupFor } from "./webaudio.js";
export { RHO_WEBCODECS_NAMESPACE, parseWebcodecsTranscript, replayEncoderMaker, rhoWebcodecsGroupFor } from "./webcodecs.js";
export { RHO_WEBGL_NAMESPACE, parseWebglTranscript, replayContextMaker, rhoWebglGroupFor } from "./webgl.js";
export { RHO_WEBGPU_NAMESPACE, parseWebgpuTranscript, replayDeviceMakerForWebgpu, rhoWebgpuGroupFor } from "./webgpu.js";

/**
 * The module a composite-source offset lands in: the last loaded module
 * whose base precedes the offset (modules arrive in load order, root
 * first). The resolver report rendering, the test coverage map and the
 * trap/coverage locators all read offsets through it.
 */
export function moduleAtOffset(modules: ProjectModuleInfo[], offset: number): ProjectModuleInfo {
  let found = modules[0]!;
  for (const info of modules) {
    if (offset >= info.base) found = info;
    else break;
  }
  return found;
}

/**
 * The module a diagnostic belongs to, and the diagnostic rewritten into that
 * file's own coordinates (root-file diagnostics keep their offsets, since the
 * root sits at composite offset 0). Callers format with
 * `formatDiagnostic(module.source, local, module.path)` to get true per-file
 * line/column numbers and snippets.
 */
export function locateDiagnostic(
  diag: Diagnostic,
  modules: ProjectModuleInfo[],
): { module: ProjectModuleInfo; local: Diagnostic } {
  const module = moduleAtOffset(modules, diag.start);
  const local =
    module.base === 0
      ? diag
      : {
          ...diag,
          start: diag.start - module.base,
          end: diag.end - module.base,
          // The mechanical fix's edits ride the same composite coordinates
          // the span did: the mapped diagnostic carries them in the file's
          // own coordinates, exactly what the quick-fix layer and the CLI's
          // per-file --fix arithmetic read.
          ...(diag.fix !== undefined
            ? {
                fix: {
                  edits: diag.fix.edits.map((edit) => ({
                    ...edit,
                    start: edit.start - module.base,
                    end: edit.end - module.base,
                  })),
                },
              }
            : {}),
        };
  return { module, local };
}
