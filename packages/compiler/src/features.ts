/**
 * The wasm feature tiers: the law for the optional WebAssembly features a
 * compiled module may need, and the probe machinery a host applies to it.
 *
 * The tiers:
 *
 * - *Baseline* — core wasm plus bulk memory, multi-value, sign extension,
 *   non-trapping float-to-int conversions and reference types: every engine
 *   since 2021, the default, and everything rho lowers to unless a build
 *   turns a further tier on. A module built with no feature carries no
 *   bytes beyond the baseline, so it instantiates on any baseline engine.
 * - *SIMD* (`"simd"`) — the fixed-width SIMD proposal (v128). Today's
 *   default surface, switchable: a build whose `features` list omits it
 *   rejects every SIMD call at its site (the checker's E0213), which is
 *   what makes a no-features module stay on the baseline even when the
 *   program imports std/simd and never calls a method.
 * - *Threads* (`"threads"`) — the threads proposal (shared linear memory +
 *   atomics). An opt-in tier with codegen: a build that declares it gets an
 *   IMPORTED shared memory (the host creates the one
 *   `WebAssembly.Memory({ initial, maximum, shared: true })` every instance
 *   shares), reserves the shared region below the heap, and expands
 *   std/atomic's primitives into single wasm atomic instructions; the unit
 *   is `#[cfg(threads)]`-gated like std/simd, so the off build is
 *   byte-identical to the plain shape. Declaring the tier IS the codegen
 *   switch: the memory's shape is module-wide, so a declared tier records
 *   even when no atomic byte made it into this module.
 * - *Tail calls* (`"tail-call"`) — the tail-call proposal (`return_call` /
 *   `return_call_indirect`). An opt-in tier with codegen: a build that
 *   declares it lets the emitter answer a lowered tail call — the RC pass's
 *   adjacent `call` + `return` pair — with the proposal's opcode instead of
 *   call-then-return, so the caller's frame does not survive the call
 *   (spec/internals/pipeline.md's tail-call section). The shape is
 *   per-byte exactly like SIMD's, so the recording is per-byte too: a
 *   declared build whose emitted code carries no return_call stays baseline
 *   and records nothing. The off build never meets the tail form — its
 *   bytes are the plain shapes, byte-identical to the pre-tier emitter.
 * - *Exception handling* (`"exception-handling"`) — the exception-handling
 *   proposal (`try_table` / `throw` / `throw_ref`, tags). A tier whose
 *   codegen switch is the panic mode (`[build] panic = "unwind"`, item
 *   129), not the features list: an unwind build lowers traps to a `throw`
 *   of the module's trap tag and wraps every cleanup-carrying function in
 *   a `try_table` landing pad, so `defer` and `Drop` run on the trap and
 *   exit paths. The recording is per-byte like tail-call's: an abort build
 *   emits no EH byte and records nothing; an unwind build's bytes only
 *   validate on an engine that carries the proposal, so every such module
 *   records the tier and every glue probes for it before instantiate. The
 *   engine floors the default decision reads live in the matrix
 *   (docs/engine-matrix.md, `lab/results/exception-handling.json`): until
 *   every target engine measures clean, the default panic mode is abort.
 * - *Reserved* — `"relaxed-simd"`, `"memory64"`,
 *   `"js-promise-integration"`: the manifest and the `rho_abi` section
 *   accept and record the names today, no codegen lowers to them yet, and
 *   each lands with its own codegen path later. A build that spells a
 *   reserved tier declares its run target: the module's section records the
 *   name, so every glue that meets the module probes for it and refuses by
 *   name.
 *
 * The probes: per feature, one tiny module whose bytes only validate on an
 * engine that implements the proposal. A host reads the module's recorded
 * features (`readRhoAbi(..).features`), validates each probe with
 * `WebAssembly.validate`, and refuses the instantiation naming the missing
 * ones — before any real module bytes are compiled. `js-promise-integration`
 * has no probe yet: the proposal is import-shaped (a reserved `wasm:`
 * namespace), validation cannot see it on today's engines, and the probe
 * lands with the tier's codegen — a recorded name with no probe passes the
 * probe step and the engine answers at instantiate.
 *
 * Zero Node-only dependencies for browser compatibility.
 */

/** The canonical feature names, in the order the `rho_abi` section records them. */
export const WASM_FEATURES = [
  "simd",
  "relaxed-simd",
  "threads",
  "tail-call",
  "exception-handling",
  "memory64",
  "js-promise-integration",
] as const;

/** One canonical feature name. */
export type WasmFeatureName = (typeof WASM_FEATURES)[number];

/** True for a name the tier law knows; the manifest and the emitter refuse everything else. */
export function isWasmFeatureName(name: string): name is WasmFeatureName {
  return (WASM_FEATURES as readonly string[]).includes(name);
}

/** The tier a feature sits in: a codegen tier (the SIMD default surface, or the opt-in threads / tail-call / exception-handling tiers), or a reserved future one. */
export type WasmFeatureTier = "simd" | "threads" | "tail-call" | "exception-handling" | "reserved";

const FEATURE_TIERS: Readonly<Record<WasmFeatureName, WasmFeatureTier>> = {
  simd: "simd",
  "relaxed-simd": "reserved",
  threads: "threads",
  "tail-call": "tail-call",
  "exception-handling": "exception-handling",
  memory64: "reserved",
  "js-promise-integration": "reserved",
};

/** The tier a feature sits in (the name is validated first). */
export function wasmFeatureTier(name: WasmFeatureName): WasmFeatureTier {
  return FEATURE_TIERS[name];
}

/**
 * The probe modules, keyed by feature name: fixed byte constants whose only
 * content is the feature's own minimum shape, so `WebAssembly.validate`
 * answers the question "can this engine run code using the feature" in one
 * call. Every probe here was checked against a real engine per proposal
 * (V8 and wasmtime); the shape each carries:
 *
 * - `simd` — `(v128, v128) -> v128` over `f32x4.add` (the `0xFD` prefix):
 *   the exact shape compiled SIMD code needs internally (the JS API itself
 *   never crosses a v128, the checker keeps them off the boundary).
 * - `relaxed-simd` — `(v128, v128) -> v128` over `i8x16.relaxed_swizzle`,
 *   the proposal's lowest relaxed opcode: a plain-SIMD engine rejects the
 *   opcode's sub-number.
 * - `threads` — a shared linear memory (the limits flag with the shared
 *   bit) and one `i32.atomic.load` over it: the shared memory alone
 *   validates everywhere, the atomic opcode is the proposal's minimum.
 * - `tail-call` — a `return_call` from one function to another: the
 *   proposal's only addition.
 * - `exception-handling` — one tag (the tag section is the proposal's own
 *   section), a `try_table` whose `catch_all_ref` clause covers the body,
 *   and a `throw` of that tag: the three shapes unwind lowering emits (the
 *   pad, the rethrow, the trap throw). A pre-EH engine fails validation on
 *   the `0x1f` opcode before it can even read the tag section.
 * - `memory64` — a memory with the 64-bit index flag and one `i32.load`
 *   addressed by an `i64`: the index type is the proposal's minimum.
 */
const WASM_FEATURE_PROBES: Readonly<Record<WasmFeatureName, Uint8Array<ArrayBuffer> | undefined>> = {
  simd: new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, // magic + version
    0x01, 0x07, 0x01, 0x60, 0x02, 0x7b, 0x7b, 0x01, 0x7b, // type: (v128, v128) -> v128
    0x03, 0x02, 0x01, 0x00, // func section: one function, type 0
    0x07, 0x05, 0x01, 0x01, 0x61, 0x00, 0x00, // export "a" -> func 0
    0x0a, 0x0b, 0x01, 0x09, 0x00, // code section: body size 9, 0 locals
    0x20, 0x00, // local.get 0
    0x20, 0x01, // local.get 1
    0xfd, 0xe4, 0x01, // f32x4.add
    0x0b, // end
  ]),
  "relaxed-simd": new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x01, 0x07, 0x01, 0x60, 0x02, 0x7b, 0x7b, 0x01, 0x7b, // type: (v128, v128) -> v128
    0x03, 0x02, 0x01, 0x00,
    0x07, 0x05, 0x01, 0x01, 0x61, 0x00, 0x00,
    0x0a, 0x0b, 0x01, 0x09, 0x00,
    0x20, 0x00,
    0x20, 0x01,
    0xfd, 0x80, 0x02, // i8x16.relaxed_swizzle (the proposal's lowest relaxed opcode)
    0x0b,
  ]),
  threads: new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7f, // type: () -> i32
    0x03, 0x02, 0x01, 0x00,
    0x05, 0x04, 0x01, 0x03, 0x01, 0x01, // memory: shared, min 1, max 1
    0x07, 0x05, 0x01, 0x01, 0x61, 0x00, 0x00,
    0x0a, 0x0a, 0x01, 0x08, 0x00,
    0x41, 0x00, // i32.const 0
    0xfe, 0x10, 0x02, 0x00, // i32.atomic.load align 2 offset 0, over the shared memory
    0x0b,
  ]),
  "tail-call": new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x01, 0x04, 0x01, 0x60, 0x00, 0x00, // type: () -> ()
    0x03, 0x03, 0x02, 0x00, 0x00, // two functions, type 0
    0x07, 0x05, 0x01, 0x01, 0x61, 0x00, 0x00,
    0x0a, 0x09, 0x02, 0x04, 0x00, 0x12, 0x01, 0x0b, // func 0: return_call 1
    0x02, 0x00, 0x0b, // func 1: empty body
  ]),
  "exception-handling": new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x01, 0x04, 0x01, 0x60, 0x00, 0x00, // type: () -> ()
    0x03, 0x02, 0x01, 0x00, // func section: one function, type 0
    0x0d, 0x03, 0x01, 0x00, 0x00, // tag section: one tag, attribute 0, type 0
    0x07, 0x05, 0x01, 0x01, 0x61, 0x00, 0x00, // export "a" -> func 0
    0x0a, 0x11, 0x01, 0x0f, 0x00, // code section: body size 15, 0 locals
    0x02, 0x69, // block (result exnref) — the landing pad
    0x1f, 0x40, 0x01, 0x03, 0x00, // try_table (void), one catch_all_ref -> label 0 (the block; catch labels resolve OUTSIDE the try_table, innermost enclosing first)
    0x08, 0x00, // throw 0
    0x0b, // end try_table
    0x00, // unreachable (the body's only path out is the throw)
    0x0b, // end block — the catch lands here with an exnref
    0x1a, // drop
    0x0b, // end func
  ]),
  memory64: new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7f, // type: () -> i32
    0x03, 0x02, 0x01, 0x00,
    0x05, 0x03, 0x01, 0x04, 0x01, // memory: 64-bit index, min 1, max 1
    0x07, 0x05, 0x01, 0x01, 0x61, 0x00, 0x00,
    0x0a, 0x09, 0x01, 0x07, 0x00,
    0x42, 0x00, // i64.const 0 (the 64-bit address)
    0x28, 0x02, 0x00, // i32.load align 2 offset 0
    0x0b,
  ]),
  // js-promise-integration: import-shaped (a reserved `wasm:` namespace),
  // invisible to validation on today's engines — no probe until the tier's
  // codegen lands. A recorded name with no probe skips the probe step.
  "js-promise-integration": undefined,
};

/** The probe module for one feature, or undefined when the tier has no probe yet. */
export function wasmFeatureProbe(name: string): Uint8Array<ArrayBuffer> | undefined {
  return isWasmFeatureName(name) ? WASM_FEATURE_PROBES[name] : undefined;
}

/**
 * The recorded feature names the engine cannot prove, in the order given:
 * a feature whose probe fails `WebAssembly.validate`, and any name this
 * host does not know at all (a newer producer's tier — the loud refusal,
 * the same law an ABI version mismatch follows). A known name whose tier
 * has no probe yet is NOT missing here: the probe cannot answer for it,
 * and the engine's own instantiate decides.
 */
export function missingWasmFeatures(features: readonly string[]): string[] {
  const missing: string[] = [];
  for (const feature of features) {
    const probe = wasmFeatureProbe(feature);
    if (probe === undefined) {
      if (!isWasmFeatureName(feature)) missing.push(feature);
      continue;
    }
    if (!WebAssembly.validate(probe)) missing.push(feature);
  }
  return missing;
}

/**
 * Whether a build's options leave the SIMD surface available. `features`
 * spelled is EXACT — the surface is available only when the list names
 * `"simd"`; the deprecated `simd` alias maps onto that law (`false` is the
 * empty list). Absent: the compiler's default applies (the surface on).
 * The check stage calls this to place the E0213 gate.
 */
export function simdSurfaceEnabled(build?: { features?: string[]; simd?: boolean }): boolean {
  if (build?.features !== undefined) return build.features.includes("simd");
  return build?.simd !== false;
}

/**
 * The feature names a module's section records for a build: the features
 * the emitted code USES (`simd` for v128 bytes, `tail-call` for a
 * return_call — both detected by the emitter, the per-byte tiers) unioned
 * with the tiers the build declared whose presence is module-wide
 * (`threads`, and every reserved tier) and the wasm tiers the module's
 * `#[requires(...)]` / `#![requires(...)]` contracts state (`stated` — the
 * parser validated the names, and a stated contract must hold at
 * instantiate even when the body's own bytes stay baseline, so a host
 * probes for it exactly as for a declared tier). Declared-but-unused
 * `simd` and `tail-call` record nothing — the section carries what the
 * module NEEDS, so a baseline engine refuses only modules that truly
 * require more. Unknown names are refused here, loudly, naming the known
 * set — a build never records a name the tier law does not define.
 */
export function recordedWasmFeatures(
  usedSimd: boolean,
  usedTailCall: boolean,
  usedEH: boolean,
  declared: readonly string[] | undefined,
  stated: readonly string[] = [],
): string[] {
  const recorded = new Set<string>();
  if (usedSimd) recorded.add("simd");
  if (usedTailCall) recorded.add("tail-call");
  if (usedEH) recorded.add("exception-handling");
  if (declared !== undefined) {
    for (const feature of declared) {
      if (!isWasmFeatureName(feature)) {
        throw new Error(
          `emitWasm: unknown build feature '${feature}' — known features: ${WASM_FEATURES.join(", ")}`,
        );
      }
      // Declared codegen tiers with module-wide shapes record even when this
      // module's bodies stayed baseline: threads swaps the memory for a
      // shared import the host must provide, exactly like a reserved tier's
      // recorded promise. The per-byte tiers — SIMD, tail calls, exception
      // handling — record only when the emitted code actually carries their
      // bytes.
      if (
        FEATURE_TIERS[feature] !== "simd" &&
        FEATURE_TIERS[feature] !== "tail-call" &&
        FEATURE_TIERS[feature] !== "exception-handling"
      ) {
        recorded.add(feature);
      }
    }
  }
  for (const feature of stated) {
    if (!isWasmFeatureName(feature)) {
      throw new Error(
        `emitWasm: unknown stated capability '${feature}' — known features: ${WASM_FEATURES.join(", ")}`,
      );
    }
    recorded.add(feature);
  }
  // The canonical order, whatever order the build spelled.
  return WASM_FEATURES.filter((f) => recorded.has(f));
}
