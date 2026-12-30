/**
 * Compile once, instantiate many: the load path the generated glue shares.
 * A source may be raw bytes (compiled here), a `WebAssembly.Module` a caller
 * compiled once through `compileRhoModule` (the module-object reuse law —
 * compile is the expensive step, instantiation is the cheap one, and every
 * instance gets its own linear memory, heap and leak counter), or a
 * `Response` — the sibling-module fetch's answer — which instantiates
 * through `WebAssembly.instantiateStreaming`, compiling and instantiating
 * while the bytes download, with the buffered path as the fallback for an
 * engine without streaming support or a response whose content type is not
 * `application/wasm` — the explicit-fallback law's one remaining leg: the
 * fallback is named here, LOGGED when it is taken (the cause and the cure,
 * on the console), and pinned by the runtime suite. Every source kind
 * passes the `rho_abi` identity gate
 * before the caller can reach a wrapper: raw bytes are gated off the bytes
 * themselves (the cheap refusal, before the engine sees the module at all),
 * a compiled module off its own custom section before instantiation, and a
 * streamed download off the compiled module's section the moment the
 * engine's stream answers — a differing `abiMajor` (or, when the caller
 * requires the section, its absence) refuses with `RhoAbiMismatch`, naming
 * both numbers; a higher `abiMinor` loads, its unknown clear-bit records
 * never reaching a wrapper. The host groups' named-refusal law applies on
 * the same gates: a module whose import section names preview1 fs-tier
 * functions (`path_*`, the file `fd_*`) and an import object that binds
 * none of them refuses with `RhoFsUnavailable`, naming the functions and
 * the shim cure, instead of the engine's bare missing-import error.
 */

import { RhoAbiMismatch, RhoFsUnavailable } from "./errors.js";
import { RHO_ABI_MAJOR, RHO_ABI_MINOR, moduleAbiVersion, readRhoAbiVersion, type AbiIdentity } from "./gate.js";

/**
 * The fs-tier preview1 functions the seam's fs unit declares (spec/abi.md
 * chapter 8's two tiers: the streams trio below is the other tier, and
 * every OTHER function the seam names is the fs tier — the path set and
 * the remaining file `fd_*`). The list is the ABI's frozen vocabulary, the
 * same set the compiler's capability recording and `rho run`'s named
 * refusal read; a name outside it rides the import table like any raw
 * extern and never trips this gate.
 */
const WASI_FS_FUNCTIONS: ReadonlySet<string> = new Set([
  "fd_close",
  "fd_seek",
  "fd_filestat_get",
  "fd_prestat_get",
  "fd_prestat_dir_name",
  "fd_readdir",
  "path_open",
  "path_filestat_get",
  "path_create_directory",
  "path_remove_directory",
  "path_unlink_file",
  "path_rename",
]);

/**
 * The named fs-shim refusal, one import list at a time: every fs-tier
 * preview1 function the module imports that the caller's import object
 * does not bind is collected in import order and refused BY NAME
 * (RhoFsUnavailable) before instantiation is attempted — the same law the
 * host groups keep, applied to the file-system tier. An import object that
 * binds even the needed subset instantiates; a module with no fs-tier
 * import never trips the scan.
 */
function refuseMissingFsShim(module: WebAssembly.Module, imports: WebAssembly.Imports): void {
  const bound = imports.wasi_snapshot_preview1 as Record<string, unknown> | undefined;
  const wanted: string[] = [];
  for (const imp of WebAssembly.Module.imports(module)) {
    if (imp.kind !== "function" || imp.module !== "wasi_snapshot_preview1") continue;
    if (!WASI_FS_FUNCTIONS.has(imp.name)) continue;
    if (bound === undefined || !Object.hasOwn(bound, imp.name)) wanted.push(imp.name);
  }
  if (wanted.length > 0) throw new RhoFsUnavailable(wanted);
}

export interface InstantiateOptions {
  /**
   * The `abiMajor.abiMinor` pair the module's section must name — the
   * generated glue passes its own generation-time pair. A differing
   * `abiMajor` refuses naming both numbers; a higher `abiMinor` loads. When
   * given, a module whose section is absent is refused too (`"none"` named
   * as the module's side): the glue's wrappers bake the section's layout
   * in, so a module without one has no contract to honor. When omitted, a
   * section-less module loads and a present section still gates against
   * this runtime's own identity (the compiler's host law).
   */
  requiredAbi?: AbiIdentity;
}

/**
 * Compile raw module bytes into a `WebAssembly.Module` — the once-per-program
 * step `compile()` answers, ready for `instantiateModule` to instantiate many
 * times over.
 */
export function compileRhoModule(source: BufferSource): WebAssembly.Module {
  return new WebAssembly.Module(source);
}

/** The identity gate one found pair at a time: a differing major refuses, a minor never does. */
function gate(found: AbiIdentity | undefined, expected: AbiIdentity, required: boolean): void {
  if (found !== undefined) {
    if (found.major !== expected.major) throw new RhoAbiMismatch(found, expected);
    return;
  }
  if (required) throw new RhoAbiMismatch("none", expected);
}

/**
 * Instantiate one module instance from any source shape the glue accepts:
 * bytes, a compiled `WebAssembly.Module` (instantiated directly — every
 * instance its own memory, heap and leak counter), or a
 * `Response`/`Promise<Response>` from the sibling fetch, which streams.
 */
export async function instantiateModule(
  source: BufferSource | WebAssembly.Module | Response | Promise<Response | BufferSource | WebAssembly.Module>,
  imports: WebAssembly.Imports = {},
  options: InstantiateOptions = {},
): Promise<WebAssembly.Instance> {
  const expected = options.requiredAbi ?? { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR };
  const required = options.requiredAbi !== undefined;
  const resolved = await source;
  // Raw bytes gate first, the cheap way: a mismatched or section-less
  // buffer is refused before the engine compiles anything at all. A source
  // that is neither a typed byte view nor an ArrayBuffer (a DataView, say)
  // skips the byte walk and answers to the engine alone — the same law the
  // boundary has always kept for a source outside the documented shape.
  if (!(resolved instanceof WebAssembly.Module) && !(typeof Response === "function" && resolved instanceof Response)) {
    const raw = resolved instanceof ArrayBuffer ? new Uint8Array(resolved) : resolved instanceof Uint8Array ? resolved : null;
    if (raw !== null) {
      gate(readRhoAbiVersion(raw), expected, required);
      // The named fs-shim refusal rides the byte path too: compiling here
      // (the instantiate below compiles anyway) buys the import scan, so an
      // fs-tier module under a shim-less host refuses by name before the
      // engine's bare missing-import error can.
      const compiled = new WebAssembly.Module(raw as BufferSource);
      refuseMissingFsShim(compiled, imports);
      return WebAssembly.instantiate(compiled, imports);
    }
    return (await WebAssembly.instantiate(resolved as BufferSource, imports)).instance;
  }
  if (resolved instanceof WebAssembly.Module) {
    gate(moduleAbiVersion(resolved), expected, required);
    refuseMissingFsShim(resolved, imports);
    return WebAssembly.instantiate(resolved, imports);
  }
  // The streamed path: compile and instantiate while the bytes download.
  // The gate reads the module the engine answers with, the moment it
  // answers — a mismatch refuses before the caller's first wrapper call,
  // which is the contract the wrappers care about (instantiation itself
  // runs no rho code: a rho module carries no start section).
  const canStream = typeof WebAssembly.instantiateStreaming === "function" && resolved.ok;
  if (canStream) {
    try {
      const { module, instance } = await WebAssembly.instantiateStreaming(resolved.clone(), imports);
      gate(moduleAbiVersion(module), expected, required);
      refuseMissingFsShim(module, imports);
      return instance;
    } catch (err) {
      if (err instanceof RhoAbiMismatch) throw err;
      if (err instanceof RhoFsUnavailable) throw err;
      // Any other streaming refusal — the content type, a mid-stream
      // engine error — falls through to the buffered path below, NAMED:
      // the buffered read is the capability-difference fallback (a server
      // that mislabels the module's content type, an engine whose stream
      // broke), and the explicit-fallback law logs the cause when it is
      // taken instead of silently paying a second read. The warn names the
      // cure: `application/wasm` keeps the compile on the stream.
      console.warn(
        `rho runtime: the streaming instantiate fell back to the buffered read (${err instanceof Error ? err.message : String(err)}) — serve the module as 'application/wasm' to keep the compile on the stream`,
      );
    }
  } else if (resolved.ok && typeof Response === "function" && resolved instanceof Response) {
    // The other fallback trigger, equally named: an engine without
    // instantiateStreaming at all loads every Response through the
    // buffered read — one warn per load, the cause in the console.
    console.warn(
      "rho runtime: this engine offers no instantiateStreaming — the module loads through the buffered read",
    );
  }
  if (!resolved.ok) {
    throw new Error(`the module's fetch answered ${resolved.status} — the wasm was not found where the glue reads it`);
  }
  const bytes = await resolved.arrayBuffer();
  const module = new WebAssembly.Module(bytes);
  gate(moduleAbiVersion(module), expected, required);
  refuseMissingFsShim(module, imports);
  return WebAssembly.instantiate(module, imports);
}
