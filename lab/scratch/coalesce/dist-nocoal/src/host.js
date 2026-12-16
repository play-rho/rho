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
export const RHO_ABI_VERSION = 5;
/**
 * Thrown by the `proc_exit` shim when a module's `_start` wrapper ends the
 * program — real WASI never returns from that call, and neither do we. `code`
 * is the status the wrapper relayed: `main()`'s return truncated to the low
 * byte, 0..255, the value the surrounding process exits with.
 */
export class RhoExit extends Error {
    code;
    constructor(code) {
        super(`rho module exited with status ${code}`);
        this.name = "RhoExit";
        this.code = code;
    }
}
/**
 * Thrown by the `rho.oom` shim when the module's allocator cannot grow linear
 * memory far enough — the program has allocated beyond the memory limit. The
 * error surfaces as the program's runtime failure, in place of the bare trap
 * the raw `unreachable` would have raised.
 */
export class RhoOOM extends Error {
    constructor() {
        super("out of memory");
        this.name = "RhoOOM";
    }
}
const STDIN_FD = 0;
const STDIO = new Set([1, 2]);
/** WASI errno: bad file descriptor. */
const EBADF = 8;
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
export function wasiImports(write, read, opts) {
    let memory;
    let decoder = new TextDecoder();
    // Views over the module's linear memory, cached across calls and refreshed
    // only when growing the memory replaces the buffer behind `memory.buffer`.
    let cachedBuffer;
    let view;
    let bytes;
    const refreshViews = () => {
        const buffer = memory.buffer;
        if (view === undefined || bytes === undefined || buffer !== cachedBuffer) {
            cachedBuffer = buffer;
            view = new DataView(buffer);
            bytes = new Uint8Array(buffer);
        }
        return { view: view, bytes: bytes };
    };
    // The unread remainder of the chunk the source returned last.
    let pending;
    let pendingOffset = 0;
    /** Copy up to `want` input bytes into `target` at `start`; returns how many landed. */
    const pull = (target, start, want) => {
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
    const wasi = {
        // Every module with a `main` imports this for its `_start` wrapper, and
        // never returns from it: the throw below is how the host ends the run.
        proc_exit(code) {
            throw new RhoExit(code);
        },
        fd_write(fd, iovs, iovsLen, nwritten) {
            if (!STDIO.has(fd))
                return EBADF;
            if (memory === undefined)
                return EBADF;
            const { view, bytes } = refreshViews();
            let total = 0;
            let text = "";
            for (let i = 0; i < iovsLen; i++) {
                const ptr = view.getUint32(iovs + i * 8, true);
                const len = view.getUint32(iovs + i * 8 + 4, true);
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
        wasi.fd_read = (fd, iovs, iovsLen, nread) => {
            if (fd !== STDIN_FD)
                return EBADF;
            if (memory === undefined)
                return EBADF;
            const { view, bytes } = refreshViews();
            let total = 0;
            let exhausted = false;
            for (let i = 0; i < iovsLen && !exhausted; i++) {
                const ptr = view.getUint32(iovs + i * 8, true);
                const len = view.getUint32(iovs + i * 8 + 4, true);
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
                        // The allocator hits this when memory.grow refuses; the throw
                        // ends the run the way proc_exit ends it — never returning to
                        // the module.
                        oom() {
                            throw new RhoOOM();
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
    moduleVersion;
    /** The version this host implements. */
    hostVersion;
    constructor(moduleVersion, hostVersion) {
        super(`module needs rho ABI version ${moduleVersion}, this host implements ${hostVersion} — recompile the module`);
        this.name = "RhoAbiMismatch";
        this.moduleVersion = moduleVersion;
        this.hostVersion = hostVersion;
    }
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
export function simdSupported() {
    // (func (param v128 v128) (result v128) local.get 0; local.get 1;
    //  0xFD 228 (f32x4.add))
    const probe = new Uint8Array([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, // magic + version
        0x01, 0x07, 0x01, 0x60, 0x02, 0x7b, 0x7b, 0x01, 0x7b, // type: (v128, v128) -> v128
        0x03, 0x02, 0x01, 0x00, // func section: one function, type 0
        0x07, 0x05, 0x01, 0x01, 0x61, 0x00, 0x00, // export "a" -> func 0
        0x0a, 0x0b, 0x01, 0x09, 0x00, // code section: body size 9, 0 locals
        0x20, 0x00, // local.get 0
        0x20, 0x01, // local.get 1
        0xfd, 0xe4, 0x01, // f32x4.add
        0x0b, // end
    ]);
    return WebAssembly.validate(probe);
}
/**
 * Thrown by `instantiateRho` when the engine cannot run the compiled
 * module's SIMD code (no 128-bit vector support). Named so a host can
 * distinguish "this engine is too old for the program" from any other
 * instantiation failure.
 */
export class RhoSimdUnsupported extends Error {
    constructor() {
        super("this WebAssembly engine does not support 128-bit SIMD (v128), which the compiled module's std/simd code requires");
        this.name = "RhoSimdUnsupported";
    }
}
/**
 * The `rho_abi` format version a compiled module carries, or undefined when
 * the bytes hold no such section (a module from another producer, or a
 * hand-trimmed one): the version check applies only when the section is
 * present. Walks the section headers (id 0 custom sections, LEB128 sizes)
 * without any dependency on the emitter.
 */
export function readRhoAbiVersion(wasm) {
    let p = 8; // the fixed magic + version header
    const u32 = () => {
        let result = 0;
        let shift = 0;
        for (;;) {
            const byte = wasm[p++];
            result |= (byte & 0x7f) << shift;
            shift += 7;
            if ((byte & 0x80) === 0)
                return result;
        }
    };
    const name = (len) => {
        let text = "";
        for (let i = 0; i < len; i++)
            text += String.fromCharCode(wasm[p++]);
        return text;
    };
    while (p < wasm.length) {
        const id = wasm[p++];
        const size = u32();
        const bodyEnd = p + size;
        if (id === 0) {
            const nameLen = u32();
            const nameStart = p;
            if (name(nameLen) === "rho_abi") {
                return u32();
            }
            p = nameStart + nameLen;
        }
        p = bodyEnd;
    }
    return undefined;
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
export async function instantiateRho(wasm, write = () => { }, read = () => null, opts) {
    // `bytes` must stay an ArrayBuffer-backed view for `WebAssembly.instantiate`
    // (a `BufferSource`); see the widening note above for the one cast's reason.
    const bytes = ArrayBuffer.isView(wasm)
        ? new Uint8Array(wasm.buffer, wasm.byteOffset, wasm.byteLength)
        : new Uint8Array(wasm);
    const abi = readRhoAbiVersion(bytes);
    if (abi !== undefined && abi !== RHO_ABI_VERSION) {
        throw new RhoAbiMismatch(abi, RHO_ABI_VERSION);
    }
    // Feature detection before any compile work: a module the engine cannot
    // VALIDATE on a v128-less engine (its std/simd code carries v128 locals and
    // 0xFD opcodes) fails loudly with the named error instead of the engine's
    // bare CompileError. A valid module (no SIMD, or a SIMD-capable engine)
    // proceeds; any genuine validation failure then surfaces from instantiate
    // itself with its own precise message.
    if (!WebAssembly.validate(bytes) && !simdSupported()) {
        throw new RhoSimdUnsupported();
    }
    const host = wasiImports(write, read, opts);
    const { instance } = await WebAssembly.instantiate(bytes, host.imports);
    host.attach(instance);
    return instance;
}
//# sourceMappingURL=host.js.map