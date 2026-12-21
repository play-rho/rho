/**
 * The host program environment: the built-in `rho_env` group std/env wraps —
 * the program's arguments and the environment variables the host carries.
 *
 * The group's functions are deliberately ALL-SCALAR and total: a caller reads
 * one entry's byte length and then its bytes one at a time, and every
 * out-of-range index answers -1. No function allocates on the module's behalf
 * (no `rho_abi_alloc` round trip, no rich result to fail), no function keeps
 * state, and the whole surface is a pure function of the snapshot the host
 * supplies — the same determinism the clock group keeps. The scalar shape is
 * also what lets an engine with no custom-import support serve the group at
 * all: a fixed forwarding module (the CLI's wasmtime path writes one) can
 * relay every i32 in and out, where a rich-result group could not cross.
 *
 * `rhoEnvGroupFor` is the exact binding law `rho run`, `rho test` and the
 * site's run paths apply: every FUNCTION import in the `rho_env` namespace
 * binds the snapshot's function under the field as the section spells it,
 * falling back to the plain name after the field's last `.` (a std unit's
 * extern arrives qualified — `env.envArgCount` — and binds the plain one).
 * Undefined when the module declares no `rho_env` function import at all, so
 * a program that reads neither its arguments nor the environment merges
 * nothing and keeps the empty-import default. A host that wants different
 * answers (an embedder replaying recorded arguments, a page answering its
 * own) builds its own snapshot and passes it here; a host table the caller
 * assembles by hand replaces the group wholesale, the namespace-level
 * replace law every built-in group keeps.
 */

/** The wasm import namespace rho's program environment rides. */
export const RHO_ENV_NAMESPACE = "rho_env";

/**
 * The snapshot a host answers the group from: the program's arguments with
 * its own name first (the convention every platform's argv keeps), and the
 * environment's name/value pairs in the order the host supplies them. A
 * repeated name keeps both pairs — `envAll()` reports the host's order
 * exactly, and `env(name)` reads the LAST pair carrying the name, the
 * effective value a shell or `process.env` answers.
 */
export interface RhoEnvSnapshot {
  /** The program's arguments; index 0 is the program's own name. */
  args: readonly string[];
  /** The environment's pairs, in the host's order. */
  vars: readonly (readonly [string, string])[];
}

/** The empty snapshot: one bare program name, no environment. */
export function emptyEnvSnapshot(name = "program.rho"): RhoEnvSnapshot {
  return { args: [name], vars: [] };
}

/** UTF-8 bytes of one snapshot string, computed once per group build. */
function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/**
 * The built-in program environment as the exact import-object binding the
 * wasm bytes in `wasm` declare — the law `rho run`, `rho test` and the
 * site's run paths apply over the snapshot the host passes. Undefined when
 * the module declares no `rho_env` function import at all.
 *
 * Every function is total: an index past the snapshot answers -1 (the
 * caller's out-of-range report), a byte index past its entry's length too.
 * The functions never consult the instance — no `attach` hook rides this
 * group, the way the clock's stateless pair needs none.
 */
export function rhoEnvGroupFor(
  wasm: Uint8Array<ArrayBufferLike>,
  snapshot: RhoEnvSnapshot,
): WebAssembly.Imports | undefined {
  const bytes: Uint8Array<ArrayBuffer> = ArrayBuffer.isView(wasm)
    ? new Uint8Array(wasm.buffer as ArrayBuffer, wasm.byteOffset, wasm.byteLength)
    : new Uint8Array(wasm);
  let mod: WebAssembly.Module;
  try {
    mod = new WebAssembly.Module(bytes);
  } catch {
    return undefined; // let instantiate report an unreadable module
  }
  const wanted = new Set<string>();
  for (const imp of WebAssembly.Module.imports(mod)) {
    if (imp.kind === "function" && imp.module === RHO_ENV_NAMESPACE) wanted.add(imp.name);
  }
  if (wanted.size === 0) return undefined;

  // The snapshot's UTF-8 bytes, computed once: every call afterwards is a
  // bounds-checked array read, never an encoder round trip.
  const argBytes = snapshot.args.map(encode);
  const keyBytes = snapshot.vars.map((pair) => encode(pair[0]));
  const valBytes = snapshot.vars.map((pair) => encode(pair[1]));
  const argCount = snapshot.args.length;
  const pairCount = snapshot.vars.length;

  const byteAt = (data: Uint8Array, j: unknown): number => {
    const index = j as number;
    return Number.isInteger(index) && index >= 0 && index < data.length ? data[index]! : -1;
  };

  const group: Record<string, (...args: unknown[]) => number> = {
    envArgCount(): number {
      return argCount;
    },
    envArgLen(i: unknown): number {
      const index = i as number;
      if (!Number.isInteger(index) || index < 0 || index >= argCount) return -1;
      return argBytes[index]!.length;
    },
    envArgByte(i: unknown, j: unknown): number {
      const index = i as number;
      if (!Number.isInteger(index) || index < 0 || index >= argCount) return -1;
      return byteAt(argBytes[index]!, j);
    },
    envPairCount(): number {
      return pairCount;
    },
    envKeyLen(i: unknown): number {
      const index = i as number;
      if (!Number.isInteger(index) || index < 0 || index >= pairCount) return -1;
      return keyBytes[index]!.length;
    },
    envKeyByte(i: unknown, j: unknown): number {
      const index = i as number;
      if (!Number.isInteger(index) || index < 0 || index >= pairCount) return -1;
      return byteAt(keyBytes[index]!, j);
    },
    envValLen(i: unknown): number {
      const index = i as number;
      if (!Number.isInteger(index) || index < 0 || index >= pairCount) return -1;
      return valBytes[index]!.length;
    },
    envValByte(i: unknown, j: unknown): number {
      const index = i as number;
      if (!Number.isInteger(index) || index < 0 || index >= pairCount) return -1;
      return byteAt(valBytes[index]!, j);
    },
  };

  // The table lookup carries a hasOwn guard, the same one the clock's
  // binding applies: the import field name is module-controlled source text,
  // and a bare member lookup would answer an inherited Object.prototype
  // function for fields like `toString`.
  const fn = (name: string): ((...args: unknown[]) => number) | undefined =>
    Object.hasOwn(group, name) ? group[name] : undefined;
  let bound: Record<string, (...args: unknown[]) => number> | undefined;
  for (const name of wanted) {
    const f =
      fn(name) ??
      (name.includes(".") ? fn(name.slice(name.lastIndexOf(".") + 1)) : undefined);
    if (f === undefined) continue; // left unbound: the engine's missing-import error names it
    if (bound === undefined) bound = {};
    bound[name] = f;
  }
  if (bound === undefined) return undefined;
  return { [RHO_ENV_NAMESPACE]: bound };
}
