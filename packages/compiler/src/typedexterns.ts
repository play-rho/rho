/**
 * Typed extern imports: the marshaling layer that lets a host implement a
 * rho `extern` declaration in natural JavaScript values and never touch the
 * module's linear memory. The raw law (see wasm/abiwrappers.ts) hands a rich
 * `string`/`Bytes`/`Array[byte]` parameter across as ONE i32 — the heap
 * object's pointer, length in the header at +12, payload inline at +20 (a
 * string) or behind the data pointer at +20 (the byte kinds) — and expects a
 * rich result back as a pointer the host allocated first through the
 * module's exported `rho_abi_alloc(len, kind)`, 0 reporting allocation
 * failure. Those addresses are the ABI's business, not a host application's:
 * this module wraps each declared extern the caller's table covers so the
 * callback receives a decoded `string`, a copied `Uint8Array`, or the plain
 * scalars (`bool` as a JS boolean, everything else the engine's own number /
 * bigint), and may answer with those same natural shapes.
 *
 * The signatures come from the module's own `rho_abi` section import table —
 * one entry per reachable extern declaration — so the wrapper always marshals
 * exactly what the module declared, and an entry of the caller's table that
 * no declaration names is ignored (the same surplus-key law a raw `imports`
 * object lives by). A declared extern the table does not cover is left
 * unbound, so instantiation fails with the engine's missing-import error and
 * the usual named cure, never a silently wrong call. Scalars ride unwrapped
 * except the `bool` cells, converted between the JS boolean and the wasm i32
 * exactly like the generated glue converts them; `char` keeps its code-point
 * number and `byte` its 0..255 number on both sides.
 *
 * A rich RESULT accepts the natural JS value (`string`, `Uint8Array`) or
 * `null`/`undefined`, which crosses as 0 — the boundary's allocation-failure
 * report the call site traps on with the kind-6 record. Anything else throws
 * a `TypeError` naming `module.field`, validation on the JavaScript side of
 * the boundary. A `Bytes`/`Array[byte]` PARAMETER arrives as a fresh copy (a
 * `Uint8Array` the host may retain), not a view: the convenience layer pays
 * the copy so no host can hold a detached buffer past a memory growth; a
 * borrow-view host that minds the copy's cost implements the raw law
 * directly instead (the `imports` option stays the escape hatch).
 *
 * The alloc/free ownership law is unchanged — see wasm/abiwrappers.ts. The
 * wrapper allocates through the module's own `rho_abi_alloc` (a module whose
 * externs carry rich values exports it) and the module releases the result
 * like anything else; a parameter stays module-owned and untouched.
 *
 * Zero Node-only dependencies for browser compatibility.
 */

import { readRhoAbi, type RhoAbiValueType } from "./abi.js";

/**
 * The largest request `rho_abi_alloc` can carry: its `len` parameter is a
 * wasm i32, so anything past 2^31-1 cannot be spelled. The generated glue
 * validates against the same bound (MAX_BYTES in the CLI's glue generator).
 */
const MAX_ALLOC = 2147483647;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: false });

/** The `rho_abi` kind codes the allocator's `kind` parameter takes here. */
const KIND_STRING = 1;
const KIND_BYTES = 2;
const KIND_ARRAY_BYTE = 3;

/** One result wrapper refused the value: the TypeError naming the import. */
function resultTypeError(key: string, want: string): TypeError {
  return new TypeError(`${key}: the result must be ${want} (or null to report allocation failure)`);
}

/**
 * Typed extern imports for a compiled rho module.
 *
 * `typed` is keyed like the raw `imports` option — by the import's namespace,
 * then its field — but the field lookup follows the CLI's `--extern` mapping
 * law: the exact wasm field name first (an extern declared in an imported
 * file carries the `file::name` qualification there), then the plain name
 * after the field's last `::`, so a host names `env.scale` whether the
 * declaration lived in the root file or an imported one. Only entries the
 * module's `rho_abi` section declares are wrapped; the rest of the table is
 * ignored, and a declared extern nothing covers stays unbound for the
 * engine's missing-import error to name.
 *
 * Returns the import object holding the wrappers (merge it UNDER a raw
 * `imports` object — the raw form wins a (namespace, field) collision — and
 * beside the WASI shims) and the `attach` hook that hands the wrappers their
 * instance, exactly like `wasiImports`' own attach: call it once the
 * instance exists, before any module code can run.
 */
export function typedExternImports(
  wasm: Uint8Array,
  typed: WebAssembly.Imports,
): { imports: WebAssembly.Imports; attach: (instance: WebAssembly.Instance) => void; covered: string[] } {
  const abi = readRhoAbi(wasm);
  const declared = abi?.imports ?? [];
  let instance: WebAssembly.Instance | undefined;

  /** The module's exported memory views, fresh per call (a growth replaces the buffer). */
  const views = (): { view: DataView; bytes: Uint8Array } => {
    const memory = instance?.exports["memory"];
    if (!(memory instanceof WebAssembly.Memory)) {
      throw new TypeError("the module exports no memory — a rich extern value cannot cross");
    }
    const buffer = memory.buffer;
    return { view: new DataView(buffer), bytes: new Uint8Array(buffer) };
  };

  /** The module's `rho_abi_alloc`, or the TypeError a rich result needs named. */
  const alloc = (len: number, kind: number): number => {
    const fn = instance?.exports["rho_abi_alloc"];
    if (typeof fn !== "function") {
      throw new TypeError(
        "the module exports no rho_abi_alloc — a rich extern result cannot be allocated",
      );
    }
    return (fn as (len: number, kind: number) => number)(len, kind);
  };

  /** Decode one borrowed rich parameter into the natural JS value. */
  const param = (value: RhoAbiValueType, ptr: number): unknown => {
    const { view, bytes } = views();
    const len = view.getUint32(ptr + 12, true);
    if (value.kind === "string") {
      return decoder.decode(bytes.subarray(ptr + 20, ptr + 20 + len));
    }
    // Bytes / Array[byte]: the payload rides the indirect data pointer at +20.
    // A COPY, per the module header: the host may retain what it receives.
    const data = view.getUint32(ptr + 20, true);
    return bytes.slice(data, data + len);
  };

  /** Marshal one rich result into the pointer the module receives. */
  const result = (value: RhoAbiValueType, key: string, ret: unknown): number => {
    if (ret === null || ret === undefined) return 0;
    if (value.kind === "string") {
      if (typeof ret !== "string") throw resultTypeError(key, "a string");
      const encoded = encoder.encode(ret);
      if (encoded.length > MAX_ALLOC) throw resultTypeError(key, `a string of at most ${MAX_ALLOC} bytes`);
      const ptr = alloc(encoded.length, KIND_STRING);
      const { bytes } = views();
      bytes.set(encoded, ptr + 20);
      return ptr;
    }
    if (!(ret instanceof Uint8Array)) throw resultTypeError(key, "a Uint8Array");
    if (ret.length > MAX_ALLOC) throw resultTypeError(key, `a Uint8Array of at most ${MAX_ALLOC} bytes`);
    const kind = value.kind === "bytes" ? KIND_BYTES : KIND_ARRAY_BYTE;
    const ptr = alloc(ret.length, kind);
    const { view, bytes } = views();
    bytes.set(ret, view.getUint32(ptr + 20, true));
    return ptr;
  };

  const imports: WebAssembly.Imports = {};
  const covered: string[] = [];
  for (const imp of declared) {
    const group = typed[imp.module] as Record<string, unknown> | undefined;
    if (group === undefined) continue;
    const provided =
      typeof group[imp.name] === "function"
        ? group[imp.name]
        : imp.name.includes("::")
          ? typeof group[imp.name.slice(imp.name.lastIndexOf("::") + 2)] === "function"
            ? group[imp.name.slice(imp.name.lastIndexOf("::") + 2)]
            : undefined
          : undefined;
    if (typeof provided !== "function") continue;
    const key = `${imp.module}.${imp.name}`;
    const fn = provided as (...args: unknown[]) => unknown;
    imports[imp.module] ??= {};
    (imports[imp.module] as Record<string, (...args: unknown[]) => unknown>)[imp.name] = (
      ...raw: unknown[]
    ): unknown => {
      if (instance === undefined) {
        throw new Error(`extern ${key} ran before its instance was attached`);
      }
      const args = imp.params.map((p, i) => {
        if (p.kind !== "scalar") return param(p, raw[i] as number);
        if (p.name === "bool") return (raw[i] as number) !== 0;
        return raw[i];
      });
      const ret = fn(...args);
      const res = imp.result;
      if (res === undefined) return undefined;
      if (res.kind === "scalar") {
        if (res.name === "bool") {
          if (typeof ret !== "boolean") {
            throw new TypeError(`${key}: the result must be a boolean`);
          }
          return ret ? 1 : 0;
        }
        return ret;
      }
      return result(res, key, ret);
    };
    covered.push(key);
  }
  if (covered.length === 0) {
    return { imports: {}, attach: () => {}, covered };
  }
  return {
    imports,
    attach(next: WebAssembly.Instance): void {
      instance = next;
    },
    covered,
  };
}
