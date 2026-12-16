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
/**
 * The `rho_abi` custom section's format version — the constant an ABI
 * consumer checks first, so a mismatched glue and module fail loudly instead
 * of corrupting memory. Bump when the section's layout or the export
 * signature alphabet changes. Version 2 records boundary value KINDS (one
 * kind byte per parameter/result: scalar, string, bytes, array-byte) instead
 * of version 1's bare scalar names, so generated glue and declarations can
 * be derived from the module alone for the rich boundary (strings and byte
 * buffers crossing as pointer/length pairs). This lives in the host module on
 * purpose: the version is the host-side contract, and keeping the host free
 * of the emitter lets a page import the barrel without dragging the
 * compiler's runtime names in.
 *
 * 2 -> 3: Array[byte] is byte-packed — element i lives at data + i (the
 * 4-byte element slots of v2 would have a host and a module disagreeing on
 * every stride), and the byte arrays carry their own disposal tag so the
 * element buffer recycles at cap * 1.
 *
 * 3 -> 4: the section records the module's IMPORT surface too — one entry
 * per reachable `extern` declaration (module name, field name, the same
 * VALUE encoding per parameter and result) after the export table, so a
 * binding generator can type the host functions a module expects. Rich
 * extern values ride the same kinds and the same pointer/ownership law the
 * rich exports do (parameters borrowed, results allocated through the
 * module's own `rho_abi_alloc` — see wasm/abiwrappers.ts).
 *
 * 4 -> 5: the VALUE encoding grew the composite kinds — struct (fields with
 * names and absolute offsets), enum (variants with payload slots), option
 * and result (the built-in enums' own kinds, so the glue spells `T | null`
 * and the typed throw instead of a generic tagged object) — each carrying
 * its object's size and runtime type tag for `rho_abi_alloc_obj`. A
 * recursive payload is a wire-format change, so the version moved; the
 * scalar/buffer encodings are byte-identical to version 4's, and a module
 * built before the bump still refuses to load with the same loud
 * `RhoAbiMismatch` (recompile, as the message says).
 */
export declare const RHO_ABI_VERSION = 5;
/**
 * Thrown by the `proc_exit` shim when a module's `_start` wrapper ends the
 * program — real WASI never returns from that call, and neither do we. `code`
 * is the status the wrapper relayed: `main()`'s return truncated to the low
 * byte, 0..255, the value the surrounding process exits with.
 */
export declare class RhoExit extends Error {
    readonly code: number;
    constructor(code: number);
}
/**
 * Thrown by the `rho.oom` shim when the module's allocator cannot grow linear
 * memory far enough — the program has allocated beyond the memory limit. The
 * error surfaces as the program's runtime failure, in place of the bare trap
 * the raw `unreachable` would have raised.
 */
export declare class RhoOOM extends Error {
    constructor();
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
/**
 * Extra host-side imports a module binds beyond the compiler's own shims:
 * one entry per `extern` declaration the module was built with, keyed by
 * (module, field) exactly as the import section names them — an `extern
 * "env" fn add(a: i32, b: i32) -> i32;` needs `imports.env.add`. Entries that
 * collide with a namespace the compiler provides (`wasi_snapshot_preview1`,
 * `rho`) keep the built-in shims: the module binds each (module, field) pair
 * once, and a rho-level `extern` re-declaring a WASI name shares the shim.
 */
export interface HostImports {
    imports?: WebAssembly.Imports;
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
export declare function wasiImports(write: WasiWrite, read?: WasiRead, opts?: {
    oomHook?: boolean;
} & HostImports): {
    imports: WebAssembly.Imports;
    attach: (instance: WebAssembly.Instance) => void;
};
/**
 * Thrown by `instantiateRho` when the module's `rho_abi` custom section
 * names a format version other than the one this host implements. The
 * version guards the whole binary contract — trap-record layout, heap
 * header shape, export signatures — so a mismatched pair must refuse to
 * load instead of reading a future module's memory wrong.
 */
export declare class RhoAbiMismatch extends Error {
    /** The version the module was built with. */
    readonly moduleVersion: number;
    /** The version this host implements. */
    readonly hostVersion: number;
    constructor(moduleVersion: number, hostVersion: number);
}
/**
 * Whether THIS engine can run the SIMD surface: `WebAssembly.validate` over a
 * tiny probe module whose body contains one v128 operation (`f32x4.add`), a
 * v128 parameter and a v128 result — the exact shape compiled SIMD code
 * needs, so a host that validates the probe can instantiate rejects an
 * unsupported engine BEFORE any module bytes are compiled or instantiated.
 * Pure and side-effect-free; the probe is a fixed 30-ish byte constant, so
 * the answer is a single validate call (browsers may cache it: the feature
 * cannot appear or disappear at runtime).
 *
 * The JS API itself cannot pass v128 across exports/imports (the checker
 * refuses every host-boundary use), so the only thing a SIMD module needs
 * from its engine is INTERNAL v128 support — exactly what this probe tests.
 */
export declare function simdSupported(): boolean;
/**
 * Thrown by `instantiateRho` when the engine cannot run the compiled
 * module's SIMD code (no 128-bit vector support). Named so a host can
 * distinguish "this engine is too old for the program" from any other
 * instantiation failure.
 */
export declare class RhoSimdUnsupported extends Error {
    constructor();
}
/**
 * The `rho_abi` format version a compiled module carries, or undefined when
 * the bytes hold no such section (a module from another producer, or a
 * hand-trimmed one): the version check applies only when the section is
 * present. Walks the section headers (id 0 custom sections, LEB128 sizes)
 * without any dependency on the emitter.
 */
export declare function readRhoAbiVersion(wasm: Uint8Array): number | undefined;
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
 * the engine's own missing-import error naming the pair. A module whose
 * `rho_abi` section names a format version this host does not understand is
 * refused up front with `RhoAbiMismatch` — a module and a host that disagree
 * about the ABI must fail loudly, never corrupt memory.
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
export declare function instantiateRho(wasm: BufferSource | Uint8Array<ArrayBufferLike>, write?: WasiWrite, read?: WasiRead, opts?: {
    oomHook?: boolean;
} & HostImports): Promise<WebAssembly.Instance>;
//# sourceMappingURL=host.d.ts.map