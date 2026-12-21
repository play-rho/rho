/**
 * The runtime's error classes, exported at module level: a consumer catches
 * them with `instanceof`, and a generated glue's `.d.ts` names them instead
 * of declaring lookalikes. Every class carries its stable runtime `name`
 * (`"RhoExit"`, `"RhoOOM"`, ...) so string-matching hosts see the same words
 * the shims have always thrown.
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
 * Thrown by the `rho.oom` shim when the module's allocator cannot grow linear
 * memory far enough — the program has allocated beyond the memory limit. The
 * error surfaces as the program's runtime failure, in place of the bare trap
 * the raw `unreachable` would have raised.
 */
export class RhoOOM extends Error {
  /** The refused allocation's byte count, as the module reported it. */
  readonly bytes: number | undefined;
  /** The allocation site's composite source offset (0 = no source site). */
  readonly site: number | undefined;

  /**
   * `bytes` and `site` are the two facts the module's hook passes (the same
   * two the trap-mode record carries); `at` is the ALREADY-RENDERED
   * file:line:col phrase a host that compiled the source resolves the site
   * to — the glue's debug carry renders it, a release glue leaves it off.
   */
  constructor(bytes?: number, site?: number, at?: string) {
    super(
      bytes === undefined
        ? "out of memory"
        : at === undefined
          ? `out of memory (${bytes} bytes)`
          : `out of memory (${bytes} bytes) at ${at}`,
    );
    this.name = "RhoOOM";
    this.bytes = bytes;
    this.site = site;
  }
}

/**
 * Thrown when the module's `rho_abi` custom section names a format version
 * other than the one the loading side implements. The version guards the
 * whole binary contract — trap-record layout, heap header shape, export
 * signatures — so a mismatched pair must refuse to load instead of reading a
 * future module's memory wrong. `moduleVersion` is the section's own number,
 * or the string `"none"` for a module that carries no section at all (the
 * glue's law: the generated wrappers bake the section's layout in, so a
 * module without one has no contract to honor); the load path that only
 * checks a section it finds passes numbers alone.
 */
export class RhoAbiMismatch extends Error {
  /** The version the module was built with, or `"none"` when it carries no section. */
  readonly moduleVersion: number | "none";
  /** The version the loading side implements. */
  readonly hostVersion: number;

  constructor(moduleVersion: number | "none", hostVersion: number) {
    super(
      `module needs rho ABI version ${moduleVersion}, this host implements ${hostVersion} — recompile the module`,
    );
    this.name = "RhoAbiMismatch";
    this.moduleVersion = moduleVersion;
    this.hostVersion = hostVersion;
  }
}

/**
 * Thrown when a module's `rho_abi` section records wasm features the engine
 * cannot prove — a feature whose probe module fails `WebAssembly.validate`,
 * or a name this host does not know at all (a newer producer's tier).
 * `missing` carries the names in the section's order and the message lists
 * them, so the refusal says exactly which tier the engine lacks instead of
 * surfacing the engine's bare compile error.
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
 * The debug build's runtime error: a trap the compile instrumented (its
 * record carries the checked text and the source offset) renders as the
 * record's own words under the shadow call stack — the same rendering
 * `rho run` prints — wrapped in this class so a host can distinguish a
 * rendered rho failure from any other error crossing the boundary. An error
 * the compile did not instrument (a TypeError, an extern throw, a bare
 * engine trap with a zeroed record) passes through unwrapped.
 */
export class RhoRuntimeError extends Error {
  constructor(what: string, trace?: string) {
    super(trace === undefined ? what : `${what}\n${trace}`);
    this.name = "RhoRuntimeError";
  }
}
