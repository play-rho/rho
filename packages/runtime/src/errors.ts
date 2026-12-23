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
 * Thrown when the module's `rho_abi` prologue names an `abiMajor` other
 * than the one the loading side implements — the one refusal the
 * versioning law has (an `abiMinor` addition never refuses; its unknown
 * clear-bit records simply skip). The major guards the whole binary
 * contract — prologue, record grammar, kind meanings — so a mismatched
 * pair must refuse to load, naming both numbers, instead of reading a
 * future module's memory wrong. `moduleVersion` is the section's own
 * `abiMajor.abiMinor` pair, or the string `"none"` for a module that
 * carries no section at all (the glue's law: the generated wrappers bake
 * the section's layout in, so a module without one has no contract to
 * honor); the load path that only checks a section it finds passes pairs
 * alone.
 */
export class RhoAbiMismatch extends Error {
  /** The `abiMajor.abiMinor` pair the module was built with, or `"none"` when it carries no section. */
  readonly moduleVersion: { major: number; minor: number } | "none";
  /** The `abiMajor.abiMinor` pair the loading side implements. */
  readonly hostVersion: { major: number; minor: number };

  constructor(moduleVersion: { major: number; minor: number } | "none", hostVersion: { major: number; minor: number }) {
    const spell = (v: { major: number; minor: number }): string => `${v.major}.${v.minor}`;
    super(
      `module needs rho ABI ${typeof moduleVersion === "string" ? moduleVersion : spell(moduleVersion)}, this host implements ${spell(hostVersion)} — recompile the module`,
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
 * Thrown by `instantiateModule` when a module's import section names
 * preview1 fs-tier functions (`path_*` and the file `fd_*` — spec/abi.md
 * chapter 8's two seam tiers: fd 0/1/2 are the streams tier, everything
 * else the seam declares is the fs tier) and the caller supplied no
 * binding for them. The refusal names the module's fs functions and the
 * cure — bind a shim over `wasi_snapshot_preview1` (node:fs on Node, the
 * Origin-Private File System or an in-memory map on a page) — so an
 * fs-tier program under a host with no file system fails with its reason,
 * never the engine's bare missing-import error. `wanted` carries the names
 * in import order, the shape every host group's named refusal keeps.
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
 * THE runtime error a consumer catches — every build flavor, one class. A
 * trap the compile instrumented (its record carries the checked words and
 * the source offset) rethrows the engine's bare `WebAssembly.RuntimeError`
 * as this class: the trap record's own words as the message (the debug
 * build's under its shadow call stack — the same rendering `rho run`
 * prints), `stack` rewritten where a table can name the frames (a release
 * build's source map: every wasm frame that maps names its `.rho` line and
 * column, the runtime helpers' frames staying as the engine spelled them),
 * and — the whole point — `at`: the rho source location as one
 * `file:line:col` string, resolved from the trap record's offset through
 * the debug carry's line table or, in release, through the source map's
 * offset table (the top mapped frame of the translated stack). A release
 * build carrying neither table still answers this class — the record's kind
 * words, `at` undefined — so the error a host catches is named the same way
 * everywhere, and an error the compile did not instrument (a TypeError, an
 * extern throw, a bare engine trap with a zeroed record) passes through
 * unwrapped: it is not a rho failure and keeps its own class.
 */
export class RhoError extends Error {
  /** The trap's rho source location (`file:line:col`), when a table resolved it; undefined when the build carries no table. */
  readonly at: string | undefined;

  constructor(message: string, stack?: string, at?: string) {
    super(message);
    this.name = "RhoError";
    this.at = at;
    // The translated stack IS the error's stack: the engine's raw frames
    // (`wasm-function[N]:0x…`) would undo the whole translation. Define —
    // not assign — because Error.prototype.stack is a getter on modern
    // engines.
    if (stack !== undefined) {
      Object.defineProperty(this, "stack", { value: stack, writable: true, configurable: true });
    }
  }
}
