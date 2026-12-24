/**
 * The default bindings for std's system-service extern groups: `rho_clock`
 * (`performance.now` and `Date.now` — the browser pair; Node answers the
 * same names), `rho_securerandom` (`crypto.getRandomValues`, chunked past
 * the 65536-byte cap Web Cryptography puts on one call) and `rho_log`
 * (`console`, the level rank mapped to the console method). A library that
 * imports one of these groups loads in a browser with no shim at all — the
 * glue consults this table for any (module, field) pair the caller did not
 * supply through `options.imports` — and a host that wants its own
 * implementation passes it the same way, which overrides the default.
 *
 * The table is keyed exactly as the wasm import section spells the pairs,
 * and answers undefined for anything it does not carry — an unknown group
 * is nobody's default, and the glue demands it from the caller by name.
 */

/** The level rank std/log puts in `logWriteHost`'s first parameter: trace = 0 .. error = 4. */
function consoleFor(rank: number, message: string): void {
  if (rank >= 4) console.error(message);
  else if (rank >= 3) console.warn(message);
  else console.log(message);
}

/** `crypto.getRandomValues` into a fresh buffer, looping past the one-call cap. */
function secureBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  const c = globalThis.crypto;
  if (c === undefined) {
    throw new TypeError("rho_securerandom.secureBytesHost: this host carries no Web Cryptography (globalThis.crypto) — supply the group via options.imports");
  }
  const CAP = 65536; // getRandomValues' own per-call byte cap
  for (let at = 0; at < n; at += CAP) {
    c.getRandomValues(out.subarray(at, Math.min(at + CAP, n)));
  }
  return out;
}

/**
 * The default binding for one (module, field) import pair, or undefined
 * when this runtime carries no default for it (the pair is then the
 * caller's to supply — the glue refuses an unsupplied, default-less pair
 * by name).
 */
export function defaultBinding(module: string, field: string): ((...args: never[]) => unknown) | undefined {
  if (module === "rho_clock") {
    if (field === "monotonicMs") return () => performance.now();
    if (field === "wallEpochMs") return () => Date.now();
    return undefined;
  }
  if (module === "rho_securerandom") {
    if (field === "secureBytesHost") return (n: number) => secureBytes(n);
    return undefined;
  }
  if (module === "rho_log") {
    if (field === "logWriteHost") return (rank: number, message: string) => consoleFor(rank, message);
    return undefined;
  }
  return undefined;
}

/**
 * Whether a (module, field) pair is one of the built-in groups — the test
 * the vite plugin applies to decide that a module importing it needs no
 * externs configuration (the law: `externs` is required only for groups
 * that are not built in).
 */
export function isBuiltinImport(module: string, field: string): boolean {
  return defaultBinding(module, field) !== undefined;
}
