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
 * `application/wasm`. Every source kind passes the `rho_abi` version gate
 * before the caller can reach a wrapper: raw bytes are gated off the bytes
 * themselves (the cheap refusal, before the engine sees the module at all),
 * a compiled module off its own custom section before instantiation, and a
 * streamed download off the compiled module's section the moment the
 * engine's stream answers — the mismatch (or, when the caller requires the
 * section, its absence) refuses with `RhoAbiMismatch`, naming both versions.
 */

import { RhoAbiMismatch } from "./errors.js";
import { RHO_ABI_VERSION, moduleAbiVersion, readRhoAbiVersion } from "./gate.js";

export interface InstantiateOptions {
  /**
   * The `rho_abi` version the module's section must name — the generated
   * glue passes its own generation-time version. When given, a module whose
   * section is absent is refused too (`"none"` named as the module's side):
   * the glue's wrappers bake the section's layout in, so a module without
   * one has no contract to honor. When omitted, a section-less module loads
   * and a present section still gates against this runtime's own
   * `RHO_ABI_VERSION` (the compiler's host law).
   */
  requiredAbi?: number;
}

/**
 * Compile raw module bytes into a `WebAssembly.Module` — the once-per-program
 * step `compile()` answers, ready for `instantiateModule` to instantiate many
 * times over.
 */
export function compileRhoModule(source: BufferSource): WebAssembly.Module {
  return new WebAssembly.Module(source);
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
  const expected = options.requiredAbi ?? RHO_ABI_VERSION;
  const resolved = await source;
  // Raw bytes gate first, the cheap way: a mismatched or section-less
  // buffer is refused before the engine compiles anything at all. A source
  // that is neither a typed byte view nor an ArrayBuffer (a DataView, say)
  // skips the byte walk and answers to the engine alone — the same law the
  // boundary has always kept for a source outside the documented shape.
  if (!(resolved instanceof WebAssembly.Module) && !(typeof Response === "function" && resolved instanceof Response)) {
    const raw = resolved instanceof ArrayBuffer ? new Uint8Array(resolved) : resolved instanceof Uint8Array ? resolved : null;
    if (raw !== null) {
      const found = readRhoAbiVersion(raw);
      if (found !== undefined) {
        if (found !== expected) throw new RhoAbiMismatch(found, expected);
      } else if (options.requiredAbi !== undefined) {
        throw new RhoAbiMismatch("none", expected);
      }
    }
    const { instance } = await WebAssembly.instantiate(resolved, imports);
    return instance;
  }
  if (resolved instanceof WebAssembly.Module) {
    const found = moduleAbiVersion(resolved);
    if (found !== undefined) {
      if (found !== expected) throw new RhoAbiMismatch(found, expected);
    } else if (options.requiredAbi !== undefined) {
      throw new RhoAbiMismatch("none", expected);
    }
    const { instance } = await WebAssembly.instantiate(resolved, imports);
    return instance;
  }
  // The streamed path: compile and instantiate while the bytes download.
  // The gate reads the module the engine answers with, the moment it
  // answers — a mismatch refuses before the caller's first wrapper call,
  // which is the contract the wrappers care about (instantiation itself
  // runs no rho code: a rho module carries no start section).
  if (typeof WebAssembly.instantiateStreaming === "function" && resolved.ok) {
    try {
      const { module, instance } = await WebAssembly.instantiateStreaming(resolved.clone(), imports);
      const found = moduleAbiVersion(module);
      if (found !== undefined) {
        if (found !== expected) throw new RhoAbiMismatch(found, expected);
      } else if (options.requiredAbi !== undefined) {
        throw new RhoAbiMismatch("none", expected);
      }
      return instance;
    } catch (err) {
      if (err instanceof RhoAbiMismatch) throw err;
      // Any other streaming refusal — the content type, a mid-stream
      // engine error — falls through to the buffered path below.
    }
  }
  if (!resolved.ok) {
    throw new Error(`the module's fetch answered ${resolved.status} — the wasm was not found where the glue reads it`);
  }
  const bytes = await resolved.arrayBuffer();
  const module = new WebAssembly.Module(bytes);
  const found = moduleAbiVersion(module);
  if (found !== undefined) {
    if (found !== expected) throw new RhoAbiMismatch(found, expected);
  } else if (options.requiredAbi !== undefined) {
    throw new RhoAbiMismatch("none", expected);
  }
  const { instance } = await WebAssembly.instantiate(module, imports);
  return instance;
}
