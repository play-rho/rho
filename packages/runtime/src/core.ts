/**
 * The core instance: the shared runtime a dynamic library loads against
 * (spec/abi.md chapters 6 and 9). A core is a core-provider build — the
 * compiler's provider shape over a trivial anchor program — instantiated
 * once; its exports carry every module-independent fixed helper, the four
 * runtime globals, the shared linear memory, the identity export and the
 * type registry. A dynamic library module imports that surface under the
 * `rho.core` key, so many libraries share one runtime artifact and one
 * heap, and a host that wants to own the runtime creates the core itself.
 *
 * This module is that host API: `createCore()` instantiates the core
 * provider wasm this package ships (`dist/core.wasm`, built by this
 * package's own build from the same compiler this toolchain ships — the
 * identity export's version pair is therefore the toolchain's own), with
 * default WASI streams shims over the core's memory and injectable
 * `bytes`/`write`/`read`/`imports`/`memory` options. The compiled core
 * module is cached at the module level: the wasm is read and compiled ONCE
 * per JavaScript realm, and every `createCore()` call answers a fresh
 * INSTANCE over that one compiled module — independently published
 * libraries default to one core instance (one shared heap) per library,
 * all served by the same bytes.
 *
 * The memory law is the ABI's, not this file's: the exact `rho.core` import
 * list, the growth over a module's relocated static pool, the shared bump
 * heap's start and the type registry stay spec/abi.md's chapters 3, 4 and 6.
 */

import { wasiStreams, type WasiWrite, type WasiRead } from "./wasi.js";
import { makeViews, type RhoMemoryViews } from "./views.js";
import type { AbiIdentity } from "./gate.js";

/**
 * The core layer's own identity pair — the twin of the compiler's
 * `RHO_CORE_MAJOR`/`RHO_CORE_MINOR` (the emit-side constants the section's
 * records and the provider's identity export bake). One counter, two
 * spellings: this side names what THIS package's shipped core.wasm answers,
 * and the test that instantiates the shipped bytes against the compiler's
 * exported pair holds the two spellings together — a build whose sides
 * disagree reds there, before any loader can load a mismatched pair.
 */
export const RHO_CORE_MAJOR = 1;
export const RHO_CORE_MINOR = 1;

/**
 * The core instance's exports, as far as a loader (or a host owning the
 * runtime) reads them: the shared linear memory, the four runtime globals
 * under their registry names, the identity export (the packed version pair)
 * and the type registry. Everything else — the module-independent fixed
 * helpers a dynamic module imports by name — rides the index signature: the
 * exact names are the ABI's import list (spec/abi.md chapter 6), validated
 * per module by the generated loader.
 */
export interface RhoCoreExports {
  readonly memory: WebAssembly.Memory;
  readonly g_heap_ptr: WebAssembly.Global<"i32">;
  readonly g_live_objects: WebAssembly.Global<"i32">;
  readonly g_trap_offset: WebAssembly.Global<"i32">;
  readonly g_stack: WebAssembly.Global<"i32">;
  /** The identity export: `(major << 32) | minor`, read back unsigned (see `coreVersionOf`). */
  __rho_core_version(): bigint;
  /** The type registry's intern: the packed u64 structural hash in, the canonical id out (0 = the registry is full). */
  __rho_core_register_type(hash: bigint): number;
  readonly [name: string]: unknown;
}

export interface CoreCreateOptions {
  /**
   * The core provider build's bytes. The default is this package's shipped
   * `core.wasm` (read once, compiled once per realm); a host that compiles
   * its own provider (a toolchain-pinned custom core, a test double) hands
   * its bytes here and this loader never touches the shipped asset.
   */
  bytes?: BufferSource;
  /** Receives the core's fd 1/fd 2 text (a core helper's print lands here). Default: discarded. */
  write?: WasiWrite;
  /** Serves stdin bytes for the core's readers. Default: end of input. */
  read?: WasiRead;
  /**
   * Extra host imports merged UNDER the built WASI shims, per namespace:
   * a pair both sides name takes the caller's, the same law every rho
   * loader keeps. The core imports only the WASI streams subset its
   * helpers call, so this is the knob that reroutes those calls.
   */
  imports?: WebAssembly.Imports;
  /**
   * The shared memory to bind when the core module IMPORTS its memory (a
   * threads-built core). The default core provider defines its own memory —
   * the module exports it, and every dynamic library's grow law runs
   * against that object — so this option is refused for a defining core:
   * a knob that silently did nothing would be a typo wearing a name.
   */
  memory?: WebAssembly.Memory;
}

/**
 * Split the identity export's packed i64 into the version pair it names
 * (the unsigned reading — major in the high half, minor in the low).
 */
export function coreVersionOf(core: RhoCoreExports): AbiIdentity {
  const raw = BigInt.asUintN(64, core.__rho_core_version());
  return { major: Number(raw >> 32n), minor: Number(raw & 0xffffffffn) };
}

/**
 * The core provider wasm this package ships, read beside this module: Node's
 * fs through `process.getBuiltinModule` (never a top-level `node:` import, so
 * a browser bundler has nothing to stub), or `fetch` everywhere else. The
 * URL is `new URL("./core.wasm", import.meta.url)` — correct through an
 * `npm install` (the asset ships in the same directory as the built module),
 * a plain filesystem checkout, and a bundler that serves the asset beside
 * the bundle (the same sibling law every generated library glue keeps).
 */
async function readShippedCoreBytes(): Promise<Uint8Array> {
  const url = new URL("./core.wasm", import.meta.url);
  if (typeof process !== "undefined" && process.versions?.node) {
    const { readFile } = process.getBuiltinModule("node:fs/promises");
    const { fileURLToPath } = process.getBuiltinModule("node:url");
    return new Uint8Array(await readFile(fileURLToPath(url)));
  }
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `the runtime package's core.wasm was not found beside its module (${url.href}, the fetch answered ${response.status}) — a bundler build must serve the package's wasm asset beside the bundle, or hand the core bytes to createCore({ bytes })`,
    );
  }
  return new Uint8Array(await response.arrayBuffer());
}

// The one read and the one compile per realm: both promises are cached at
// the module level, so independently created cores share the compiled
// module and no second read or compile ever runs for the shipped bytes.
let shippedBytesPromise: Promise<Uint8Array> | undefined;
let shippedModulePromise: Promise<WebAssembly.Module> | undefined;

/**
 * The shipped core's compiled module — read and compiled once per realm,
 * every later call answering the SAME `WebAssembly.Module` object. A host
 * that instantiates additional core instances cheaply (or wants to count
 * compiles) reaches the cache through here; `createCore` instantiates
 * exactly this module when no `bytes` option rides the call.
 */
export function loadCoreModule(): Promise<WebAssembly.Module> {
  if (shippedModulePromise === undefined) {
    shippedModulePromise = (shippedBytesPromise ??= readShippedCoreBytes()).then(
      (bytes) => new WebAssembly.Module(bytes as BufferSource),
    );
  }
  return shippedModulePromise;
}

/**
 * Instantiate one core instance: the shared runtime a dynamic library loads
 * against. Fresh instance per call, one compiled module per realm (the
 * shipped bytes are read and compiled the first time only). The instance's
 * WASI imports serve the core's own helpers — a print one formats lands on
 * the `write` this call passes, so a library loaded against this core and
 * its core helpers write to the same sink. `loadCore` is the
 * zero-configuration spelling of this call.
 */
export async function createCore(options: CoreCreateOptions = {}): Promise<RhoCoreExports> {
  // A caller-provided compile path never touches the shipped cache: the
  // bytes are theirs, the module is theirs alone.
  const compiled =
    options.bytes !== undefined
      ? new WebAssembly.Module(options.bytes)
      : await loadCoreModule();
  // The shims bind exactly the preview1 functions the core declares (its
  // helpers' streams subset), over the instance's own memory — the memory
  // export exists after instantiation, and a shim body only ever RUNS after
  // that; the closure defers to the same lazy cache the views module keeps.
  const declared = WebAssembly.Module.imports(compiled);
  const wasiNames = declared
    .filter((imp) => imp.module === "wasi_snapshot_preview1" && imp.kind === "function")
    .map((imp) => imp.name);
  const memoryImport = declared.some((imp) => imp.kind === "memory");
  if (memoryImport && options.memory === undefined) {
    throw new Error(
      "createCore: this core imports its memory (a threads-built core) — hand the one shared WebAssembly.Memory to createCore({ memory }), the object every instance and worker of the chain instantiates against",
    );
  }
  if (!memoryImport && options.memory !== undefined) {
    throw new Error(
      "createCore: options.memory names a memory this core does not import — the core provider build defines its own memory (it exports it; every dynamic library's grow law runs against that object), so there is no memory import to bind",
    );
  }
  const memoryRef: { memory?: WebAssembly.Memory } = {};
  let viewCache: (() => RhoMemoryViews) | undefined;
  const shims = wasiStreams({
    views: () => {
      const memory = memoryRef.memory;
      if (memory === undefined) throw new Error("createCore: a WASI shim ran before the core's memory was bound");
      return (viewCache ??= makeViews(memory))();
    },
    write: options.write ?? (() => {}),
    read: options.read ?? (() => null),
  });
  const bound: WebAssembly.Imports = {};
  if (wasiNames.length > 0) {
    const wasiGroup: Record<string, WebAssembly.ImportValue> = {};
    for (const name of wasiNames) {
      wasiGroup[name] = shims[name as keyof typeof shims];
    }
    bound.wasi_snapshot_preview1 = wasiGroup;
  }
  // The guards above proved the pair (a memory import exactly when the
  // option rides), so the definite assignment is the branch's own law.
  if (memoryImport) bound.rho = { memory: options.memory! };
  // The caller's imports merge UNDER the built groups, per namespace: a
  // pair both sides name takes the caller's (the escape hatch wins).
  for (const [namespace, group] of Object.entries(options.imports ?? {})) {
    bound[namespace] =
      bound[namespace] === undefined
        ? group
        : { ...(bound[namespace] as object), ...(group as object) };
  }
  const instance = await WebAssembly.instantiate(compiled, bound);
  const core = instance.exports as RhoCoreExports;
  memoryRef.memory = core.memory;
  // The core instance's surface is the ABI's law: a build missing any of it
  // is a broken provider, refused by name — never handed to a loader that
  // would die deeper inside with the engine's bare error.
  if (
    !(core.memory instanceof WebAssembly.Memory) ||
    !(core.g_heap_ptr instanceof WebAssembly.Global) ||
    typeof core.__rho_core_version !== "function"
  ) {
    throw new Error(
      "createCore: the core provider build does not carry the core instance's surface (memory, g_heap_ptr, __rho_core_version) — the bytes are not a core provider build of this toolchain; rebuild or hand the real bytes to createCore({ bytes })",
    );
  }
  return core;
}

/**
 * The zero-configuration spelling of `createCore`: one call, no options —
 * a fresh core instance over the shipped core.wasm, default WASI shims,
 * the compiled module shared across every call. Independently published
 * libraries each default to their own instance (their own shared heap);
 * hosts that want libraries to SHARE one heap create one core here and
 * hand it to every loader's `options.core`.
 */
export function loadCore(options?: CoreCreateOptions): Promise<RhoCoreExports> {
  return createCore(options);
}
