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

import { typedExternImports } from "./typedexterns.js";
import { readRhoAbi } from "./abi.js";
import { bridgeValType, hostFunctionBridge } from "./hostbridge.js";
import { missingWasmFeatures, readRhoAbiFeatures, wasmFeatureProbe } from "./features.js";
import { TRAP_RECORD_ADDR } from "./ir.js";

/**
 * The `rho_abi` custom section's format version — the constant an ABI
 * consumer checks first, so a mismatched glue and module fail loudly instead
 * of corrupting memory. Bump when the section's layout or the export
 * signature alphabet changes INCOMPATIBLY after a release (nothing is
 * published that an earlier-versioned module could meet: the numbering was
 * reset from the pre-release development history — whose versions 1..5
 * exist only in this repository's git history — to 1 before the first
 * publish, and no migration shims exist or are needed). Version 1 recorded
 * boundary value KINDS only (one kind byte per parameter/result: scalar,
 * string, bytes, array-byte, plus the composite kinds
 * struct/enum/option/result, each spelling its own shape). Version 2
 * extends every fn signature (exports and the import
 * table alike) with each parameter's SOURCE NAME, one string per parameter
 * after its VALUE: the rho source's parameter identifier (empty when the
 * producer has none, say a hand-built section), so generated declarations
 * and glue spell `count(n: i32)` instead of a positional `arg0` — see
 * `RhoAbiExport.paramNames`/`RhoAbiImport.paramNames`. A reader that only
 * implements an earlier version refuses a later section loudly rather than
 * guessing, and a v2 reader refuses a v1 section the same way (an old
 * module carries no names to recover; its declarations cannot be spelled).
 * The section also
 * records the module's IMPORT surface — one entry per reachable `extern`
 * declaration (module name, field name, the same VALUE-plus-name encoding per
 * parameter and result) after the export table, so a binding generator can
 * type the host functions a module expects; rich extern values ride the
 * same kinds and the same pointer/ownership law the rich exports do
 * (parameters borrowed, results allocated through the module's own
 * `rho_abi_alloc` — see wasm/abiwrappers.ts). This lives in the host module
 * on purpose: the version is the host-side contract, and keeping the host
 * free of the emitter lets a page import the barrel without dragging the
 * compiler's runtime names in.
 *
 * Version history: 1 the original kind set; 2 added the per-parameter source
 * names; 3 records the Option/Result payload slot offsets (the packed enum
 * variant tag makes the slot width-dependent: +12 for a 4-byte inner, +16 for
 * an 8-byte one — recorded, never recomputed, per the section's own law); 4
 * records an EXPORT parameter's trailing default — a has-default byte per
 * parameter and, when set, the folded constant VALUE (a scalar or a string),
 * so the generated glue fills an omitted JS argument with the same constant
 * the rho source's call sites evaluate; 5 records the module's WASM FEATURE
 * set — a u32 count and that many names, right after the compiler version
 * string and before the export table — the optional wasm tiers the module's
 * code needs (baseline is the default and records nothing; std/simd code
 * records `simd`; a build declaring a reserved tier records it), so every
 * host probes the features with `WebAssembly.validate` over tiny probe
 * modules BEFORE instantiating and refuses naming the missing ones (see
 * features.ts); 6 records the module's CAPABILITY set right after the
 * feature list — a u32 count and that many names: the feature list's wasm
 * tiers plus the built-in host groups (`rho_clock`, `rho_canvas`,
 * `rho_webaudio`, `rho_serial`, `rho_webcodecs`, `rho_webgl`, `rho_webgpu`,
 * `rho_securerandom`, `rho_log`, `rho_stream`, `rho_env`, `rho_debug`)
 * among the import table's namespaces, in canonical order — the one
 * self-describing "what does this module need" list the capability page and
 * `rho doc --capabilities` read (see capabilities.ts). The import table
 * stays unchanged: an extern refuses defaults, so an imported signature
 * never carries one. 7 appended the exported-type table after the import
 * table (the `#[export]` law's shape records). 8 appended the CORE HASH —
 * the core surface's identity, one hex string after the exported-type
 * table — and widened the export-kind byte with 3 (global): the
 * core-provider build exports the runtime globals and the identity hash,
 * and the section mirrors the wasm export section, globals included. Both
 * moves kept every existing field in place (additive appends) and both
 * moved the counter, because an old reader's law refuses trailing bytes
 * rather than stepping over them. 9 appended the BUILD IDENTITY — one
 * string after the core version pair, the `EmitOptions.buildId` the build
 * spells (a literal, the content digest, or the module-hash digest; the
 * empty string when the build names none, the byte-identity default) — the
 * identity field `rho run --build-info` prints, the generated glue reports
 * and the capability page shows. 10 appended the IMPORT rows' optional
 * cells — a 0 byte for the hard import every row carried before, and for an
 * `optional` extern (`extern "ns" optional fn …;`) the 1 byte plus the
 * slot's index in the module's exported `rho_optional` funcref table (the
 * table export itself rides the export table as kind byte 1, no signature
 * row): the loader binds an optional pair by writing its slot after
 * instantiation, a slot left null traps the call with the kind-12 record,
 * and `externBound(ns, name)` answers the same table.
 */
export const RHO_ABI_VERSION = 10;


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
        text += decoder.decode(bytes.subarray(ptr, ptr + len), { stream: i < iovsLen - 1 });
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
      // built-in shim below (see HostImports).
      ...opts?.imports,
      wasi_snapshot_preview1: wasi,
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
 * Thrown by `instantiateRho` when the module's `rho_abi` custom section
 * names a format version other than the one this host implements. The
 * version guards the whole binary contract — trap-record layout, heap
 * header shape, export signatures — so a mismatched pair must refuse to
 * load instead of reading a future module's memory wrong.
 */
export class RhoAbiMismatch extends Error {
  /** The version the module was built with. */
  readonly moduleVersion: number;
  /** The version this host implements. */
  readonly hostVersion: number;

  constructor(moduleVersion: number, hostVersion: number) {
    super(
      `module needs rho ABI version ${moduleVersion}, this host implements ${hostVersion} — recompile the module`,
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
 * The `rho_abi` format version a compiled module carries, or undefined when
 * the bytes hold no such section (a module from another producer, or a
 * hand-trimmed one), or when a section header does not fit the module (a
 * truncated or hostile walk: the checks are the same discipline the full
 * reader in abi.ts applies, because a section header is untrusted input — a
 * walk that trusted a claimed name length or section size could be driven
 * past the module's end to build an arbitrary-length string, a host crash
 * from a few bytes of module). The version check applies only when the
 * section is present. Walks the section headers (id 0 custom sections,
 * LEB128 sizes) without any dependency on the emitter.
 */
export function readRhoAbiVersion(wasm: Uint8Array): number | undefined {
  let p = 8; // the fixed magic + version header
  const u32 = (): number => {
    let result = 0;
    let shift = 0;
    for (;;) {
      if (p >= wasm.length) return NaN; // truncated LEB: malformed walk
      const byte = wasm[p++]!;
      result += (byte & 0x7f) * 2 ** shift; // + keeps the walk off int32 wrap
      shift += 7;
      if ((byte & 0x80) === 0) return result;
    }
  };
  const name = (len: number): string => {
    if (p + len > wasm.length) return ""; // claimed length past the module: malformed
    let text = "";
    for (let i = 0; i < len; i++) text += String.fromCharCode(wasm[p++]!);
    return text;
  };
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const size = u32();
    if (Number.isNaN(size)) return undefined;
    const bodyEnd = p + size;
    // A section body must fit inside the module and move the walk forward;
    // anything else is a malformed binary (this also rules out a hostile
    // negative size rewinding the cursor). The engine rejects the module on
    // the same grounds, so refusing here only saves it the work.
    if (bodyEnd < p || bodyEnd > wasm.length) return undefined;
    if (id === 0) {
      const nameLen = u32();
      if (Number.isNaN(nameLen)) return undefined;
      const nameStart = p;
      if (name(nameLen) === "rho_abi") {
        const version = u32();
        // A section too short to hold the version is malformed metadata, not
        // a readable version: report no section (the engine's own view of
        // such a module is a validation error either way).
        return Number.isNaN(version) ? undefined : version;
      }
      p = nameStart + nameLen;
    }
    p = bodyEnd;
  }
  return undefined;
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
    let text = "";
    for (let i = 0; i < len; i++) text += String.fromCharCode(wasm[p++]!);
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
          // Only a SHARED import (flag bit 1 set — which in today's wasm
          // implies the has-maximum bit too, limits byte 0x03) is the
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
          // A table import: limits then element-type byte.
          if (p >= wasm.length) return undefined;
          const flags = wasm[p++]!;
          if (u32() === undefined) return undefined;
          if ((flags & 0x01) !== 0 && u32() === undefined) return undefined;
          if (p >= wasm.length) return undefined;
          p += 1; // the element type byte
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
 * whose `main` has since re-entered and cleared the record), and `leaked`
 * is the trapped call's surviving allocations — the difference
 * `__rho_trap_leaked()` answers against the live-object count the export
 * boundary recorded at entry. `leaked` is an UPPER BOUND on what the trap
 * leaked: everything the call's locals still owned when the frames were
 * abandoned. The record's remaining words (index, length, offset,
 * msgPtr/msgLen) stay readable from the exported memory at
 * `TRAP_RECORD_ADDR` for hosts that locate the failure; this helper covers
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
  opts?: { oomHook?: boolean } & HostImports,
): Promise<WebAssembly.Instance> {
  // `bytes` must stay an ArrayBuffer-backed view for `WebAssembly.instantiate`
  // (a `BufferSource`); see the widening note above for the one cast's reason.
  const bytes: Uint8Array<ArrayBuffer> = ArrayBuffer.isView(wasm)
    ? new Uint8Array(wasm.buffer as ArrayBuffer, wasm.byteOffset, wasm.byteLength)
    : new Uint8Array(wasm);
  const abi = readRhoAbiVersion(bytes);
  if (abi !== undefined && abi !== RHO_ABI_VERSION) {
    throw new RhoAbiMismatch(abi, RHO_ABI_VERSION);
  }
  // Feature probing before any instantiate work: a module whose `rho_abi`
  // section records the wasm features its code needs is checked tier by
  // tier — `WebAssembly.validate` over one tiny probe module per recorded
  // feature — and a feature the engine cannot prove refuses the
  // instantiation BY NAME (RhoFeatureUnsupported) instead of the engine's
  // bare CompileError. A section-less module (another producer, or a
  // hand-trimmed one) keeps the coarse fallback: a module the engine cannot
  // validate on a v128-less engine is a SIMD module, refused as such; a
  // valid module proceeds and any genuine validation failure then surfaces
  // from instantiate itself with its own precise message.
  const features = readRhoAbiFeatures(bytes);
  if (features !== undefined) {
    const missing = missingWasmFeatures(features);
    if (missing.length > 0) throw new RhoFeatureUnsupported(missing);
  } else if (!WebAssembly.validate(bytes) && !simdSupported()) {
    throw new RhoSimdUnsupported();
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
    const shared = new WebAssembly.Memory({ initial: sharedLimits.initial, maximum: sharedLimits.maximum, shared: true });
    importsForInstantiate = { ...host.imports, rho: { ...host.imports.rho, memory: shared } };
  }
  const { instance } = await WebAssembly.instantiate(bytes, importsForInstantiate);
  host.attach(instance);
  typedAttach?.(instance);
  bindOptionalExterns(instance, bytes, externs, optionalTypedBindings);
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
