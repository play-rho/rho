/**
 * The host-function bridge: a minimal wasm module that turns a JavaScript
 * callable into a WASM function object, the only value a funcref table
 * accepts. The optional externs' dispatch table (`rho_optional`)
 * is a module-owned funcref table the loader fills after instantiation —
 * and a loader holding a plain JS function cannot `Table.set` it directly:
 * the engines answer "must be null or a Wasm function object". The bridge
 * is the standard crossing: one function per signature, importing the host
 * callable (JS functions bind as IMPORTS in every engine) and exporting one
 * wasm wrapper that forwards the arguments and the result. Modules cache by
 * signature, so one bridge instance serves every optional extern of the
 * same shape; each call pays the two extra crossings (JS -> bridge -> host)
 * the indirection costs.
 *
 * This is the compiler package's twin of @play-rho/runtime's
 * `wasmBridgeFunction` (the generated glue's copy): the compiler cannot
 * depend on the runtime package, so the one bridge law lives twice, pinned
 * on both sides by the suites that drive optional externs through it.
 *
 * Zero Node-only dependencies for browser compatibility.
 */

/** The wasm value types a boundary signature can spell, by name. */
export type BridgeValType = "i32" | "i64" | "f32" | "f64";

const WASM_MAGIC_VERSION = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

const TYPE_SECTION = 0x01;
const IMPORT_SECTION = 0x02;
const FUNCTION_SECTION = 0x03;
const EXPORT_SECTION = 0x07;
const CODE_SECTION = 0x0a;

const VALTYPE_BYTES: Record<BridgeValType, number> = { i32: 0x7f, i64: 0x7e, f32: 0x7d, f64: 0x7c };

/** Unsigned LEB128. */
function u32(out: number[], value: number): void {
  let v = value;
  for (;;) {
    const byte = v & 0x7f;
    v >>>= 7;
    if (v === 0) {
      out.push(byte);
      return;
    }
    out.push(byte | 0x80);
  }
}

function section(out: number[], id: number, payload: number[]): void {
  out.push(id);
  u32(out, payload.length);
  out.push(...payload);
}

function name(out: number[], text: string): void {
  u32(out, text.length);
  for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i));
}

const bridgeCache = new Map<string, WebAssembly.Module>();
/** Bound the signature cache: evict the oldest entry when a new shape lands past the cap. */
const BRIDGE_CACHE_CAP = 256;

/**
 * The bridge module for one signature: imports
 * `rho_host.f (params) -> results` and exports `f` forwarding to it. The
 * body is the flat argument shuffle (`local.get i` per parameter) and the
 * one `call 0`, so the wrapper's own frame holds nothing.
 */
function bridgeModule(params: BridgeValType[], results: BridgeValType[]): WebAssembly.Module {
  const key = `${params.join(",")}->${results.join(",")}`;
  const cached = bridgeCache.get(key);
  if (cached !== undefined) return cached;
  const out: number[] = [...WASM_MAGIC_VERSION];
  {
    const p: number[] = [];
    u32(p, 1); // one type
    u32(p, 0x60); // func
    u32(p, params.length);
    for (const t of params) p.push(VALTYPE_BYTES[t]);
    u32(p, results.length);
    for (const t of results) p.push(VALTYPE_BYTES[t]);
    section(out, TYPE_SECTION, p);
  }
  {
    const p: number[] = [];
    u32(p, 1); // one import
    name(p, "rho_host");
    name(p, "f");
    p.push(0x00); // func import
    u32(p, 0); // type 0
    section(out, IMPORT_SECTION, p);
  }
  {
    const p: number[] = [];
    u32(p, 1); // one function
    u32(p, 0); // type 0
    section(out, FUNCTION_SECTION, p);
  }
  {
    const p: number[] = [];
    u32(p, 1); // one export
    name(p, "f");
    p.push(0x00); // func export
    u32(p, 1); // function 1 (the import is index 0)
    section(out, EXPORT_SECTION, p);
  }
  {
    const body: number[] = [];
    u32(body, 0); // no locals
    for (let i = 0; i < params.length; i++) {
      body.push(0x20); // local.get
      u32(body, i);
    }
    body.push(0x10); // call
    u32(body, 0);
    body.push(0x0b); // end
    const p: number[] = [];
    u32(p, 1); // one body
    u32(p, body.length);
    p.push(...body);
    section(out, CODE_SECTION, p);
  }
  const mod = new WebAssembly.Module(new Uint8Array(out));
  if (bridgeCache.size >= BRIDGE_CACHE_CAP) {
    const oldest = bridgeCache.keys().next();
    if (!oldest.done) bridgeCache.delete(oldest.value);
  }
  bridgeCache.set(key, mod);
  return mod;
}

/**
 * Wrap one host callable as a WASM function object of the signature's
 * shape: the boundary scalars spell their own width, everything else
 * (string, Bytes, a typed array, a composite) rides the i32 pointer and the
 * host reads it under its own law.
 */
export function hostFunctionBridge(
  params: BridgeValType[],
  results: BridgeValType[],
  fn: (...args: unknown[]) => unknown,
): (...args: never[]) => unknown {
  const mod = bridgeModule(params, results);
  const instance = new WebAssembly.Instance(mod, {
    rho_host: { f: fn as (...args: never[]) => unknown },
  });
  return instance.exports["f"] as (...args: never[]) => unknown;
}

/**
 * The wasm widths one boundary value rides, from the `rho_abi` section's
 * scalar spelling: an i64 rides the i64 slot, the floats their own widths,
 * every other boundary value (the i32-width scalars, and every rich or
 * composite kind — the heap object's pointer) rides an i32.
 */
export function bridgeValType(scalarName: string | undefined, kind: string): BridgeValType {
  if (kind === "scalar") {
    if (scalarName === "i64" || scalarName === "u64") return "i64";
    if (scalarName === "f32") return "f32";
    if (scalarName === "f64") return "f64";
    return "i32";
  }
  return "i32";
}
