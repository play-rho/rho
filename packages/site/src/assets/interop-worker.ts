/**
 * `assets/interop-worker.js`: the interop page's boundary calls, off the
 * page's thread — a visitor-edited export is visitor code, so one that never
 * returns is stopped exactly like a program is (the page terminates this
 * worker after its time limit).
 *
 * One call per message: instantiate the module FRESH (the instance contract
 * a host that needs a clean slate follows — see the page's contract section),
 * cross every parameter per its `rho_abi` kind, call, read the result, and
 * release what the call left host-owned. This is the same copy-mode contract
 * the `rho build --web` glue implements: a string allocates with
 * `rho_abi_alloc` and its UTF-8 bytes go inline at ptr+20; a Bytes/Array[byte]
 * allocates with its own kind and its bytes go behind the data pointer the
 * header at +20 names; a rich result comes back as the object's pointer, its
 * length in the header at +12, copied out before `rho_abi_free` releases it.
 * The kind codes are the `rho_abi` section's own (ABI_VALUE_KIND_CODES in
 * @play-rho/compiler: scalar 0, string 1, bytes 2, array-byte 3).
 *
 * Traps decode through the module's trap record, so a failing export reads
 * like a failing program — same words, same `line:col` against the source
 * the wasm was compiled from.
 */

import {
  instantiateRho,
  offsetToLineCol,
  TRAP_RECORD_ADDR,
  TRAP_KIND_NONE,
  TRAP_KIND_INDEX_OOB,
  TRAP_KIND_OOM,
  TRAP_KIND_DIV_FAULT,
  TRAP_KIND_STACK,
  TRAP_KIND_ASSERT,
  TRAP_KIND_NEG_LEN,
} from "@play-rho/compiler";

/** One parameter or result at the boundary, as the `rho_abi` section spells it. */
export interface BoundaryValue {
  kind: "scalar" | "string" | "bytes" | "array-byte";
  /** For `kind: "scalar"`, the rho prim name (`"i32"`, `"char"`, ...). */
  name?: string;
}

/** One export call the page asks this worker to perform. */
export interface BoundaryCall {
  name: string;
  params: BoundaryValue[];
  result?: BoundaryValue;
  /** One validated JavaScript value per parameter, in order. */
  args: unknown[];
}

interface BoundaryRequest {
  id: number;
  wasm: Uint8Array;
  /** The source the wasm was compiled from; locates a trap's record. */
  source?: string;
  call: BoundaryCall;
}

/** What one call produces: a JS value, or the failure text. */
export interface BoundaryResult {
  ok: boolean;
  value?: unknown;
  printed?: string;
  runMs?: number;
  liveObjects?: number;
  runtimeError?: string;
}

const ALLOC_STRING = 1;
const ALLOC_BYTES = 2;
const ALLOC_ARRAY_BYTE = 3;

// Typed by hand: this file is bundled for a worker, while the project's
// library set describes a window.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<BoundaryRequest>) => void) | null;
  postMessage(message: unknown): void;
};

/** Text of a runtime failure, the words `rho run` prints (see the page's contract section). */
function describeTrap(instance: WebAssembly.Instance, fallback: string, source?: string): string {
  const memory = instance.exports["memory"] as WebAssembly.Memory | undefined;
  if (memory === undefined) return fallback;
  const view = new DataView(memory.buffer);
  const kind = view.getUint32(TRAP_RECORD_ADDR, true);
  if (kind === TRAP_KIND_NONE) return fallback;
  const index = view.getInt32(TRAP_RECORD_ADDR + 4, true);
  const length = view.getUint32(TRAP_RECORD_ADDR + 8, true);
  const offset = view.getUint32(TRAP_RECORD_ADDR + 12, true);
  let what: string;
  switch (kind) {
    case TRAP_KIND_INDEX_OOB:
      what = `index ${index} out of bounds (length ${length})`;
      break;
    case TRAP_KIND_OOM:
      what = `out of memory (${index} bytes)`;
      break;
    case TRAP_KIND_DIV_FAULT:
      what = `integer division fault (divisor ${index})`;
      break;
    case TRAP_KIND_STACK:
      what = `stack budget exceeded (used ${length} of ${index} bytes)`;
      break;
    case TRAP_KIND_ASSERT: {
      const msgPtr = view.getUint32(TRAP_RECORD_ADDR + 16, true);
      const msgLen = view.getUint32(TRAP_RECORD_ADDR + 20, true);
      const message = new TextDecoder().decode(new Uint8Array(memory.buffer, msgPtr, msgLen));
      what = `assertion failed: ${message}`;
      break;
    }
    case TRAP_KIND_NEG_LEN:
      // A negative constructor count (Array.new(count, fill) / Bytes.new
      // (count, fill)): the record's index carries the count as computed.
      what = `negative length (count ${index})`;
      break;
    default:
      return fallback;
  }
  if (offset !== 0 && source !== undefined) {
    const at = offsetToLineCol(source, offset);
    return `${what} at ${at.line}:${at.col}`;
  }
  return what;
}

/** One full boundary call on a fresh instance of `wasm`. */
async function performCall(wasm: Uint8Array, call: BoundaryCall, source?: string): Promise<BoundaryResult> {
  const runStart = performance.now();
  let printed = "";
  let instance: WebAssembly.Instance | undefined;
  try {
    instance = await instantiateRho(new Uint8Array(wasm), (text) => {
      printed += text;
    });
    const fn = instance.exports[call.name];
    if (typeof fn !== "function") {
      return { ok: false, runtimeError: `the module exports no function named '${call.name}'` };
    }
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const alloc = instance.exports["rho_abi_alloc"] as ((len: number, kind: number) => number) | undefined;
    const free = instance.exports["rho_abi_free"] as ((ptr: number) => void) | undefined;
    // Fresh views on every read: an alloc may grow linear memory, and a grow
    // detaches every ArrayBuffer the old memory backed (the same law the
    // generated glue's view caches obey).
    const view = () => new DataView(memory.buffer);
    const bytes = () => new Uint8Array(memory.buffer);

    // Rich parameters enter the call module-owned: the host (this worker)
    // allocates through rho_abi_alloc, writes the bytes, passes the pointer;
    // the module's own reference counting frees the object after the call.
    const callArgs: unknown[] = [];
    call.params.forEach((param, i) => {
      const arg = call.args[i];
      if (param.kind === "scalar") {
        if (param.name === "bool") {
          callArgs.push(arg ? 1 : 0);
        } else if (param.name === "i64" && typeof arg === "number") {
          // The page validated the safe integer; the raw wasm export takes
          // the bigint alone, so the number converts exactly here.
          callArgs.push(BigInt(arg));
        } else {
          callArgs.push(arg);
        }
        return;
      }
      const encoded = param.kind === "string" ? new TextEncoder().encode(arg as string) : (arg as Uint8Array);
      const kind = param.kind === "string" ? ALLOC_STRING : param.kind === "bytes" ? ALLOC_BYTES : ALLOC_ARRAY_BYTE;
      const ptr = alloc!(encoded.length, kind);
      if (param.kind === "string") {
        bytes().set(encoded, ptr + 24);
      } else {
        const data = view().getUint32(ptr + 20, true);
        if (param.kind === "bytes") {
          bytes().set(encoded, data);
        } else {
          // Array[byte] sits in the generic array's 4-byte element slots,
          // one word per byte — the array law's own shape.
          for (let j = 0; j < encoded.length; j++) {
            view().setUint32(data + 4 * j, encoded[j]!, true);
          }
        }
      }
      callArgs.push(ptr);
    });

    const raw = (fn as (...args: unknown[]) => unknown)(...callArgs);

    // A rich result leaves host-owned: read the header, copy out, release.
    let value: unknown = raw;
    if (call.result !== undefined && call.result.kind !== "scalar") {
      const ptr = raw as number;
      const len = view().getUint32(ptr + 12, true);
      if (call.result.kind === "string") {
        value = new TextDecoder().decode(bytes().subarray(ptr + 24, ptr + 24 + len));
      } else {
        const data = view().getUint32(ptr + 20, true);
        const out = new Uint8Array(len);
        for (let j = 0; j < len; j++) {
          out[j] = call.result.kind === "bytes" ? bytes()[data + j]! : view().getUint32(data + 4 * j, true) & 0xff;
        }
        value = out;
      }
      free!(ptr);
    }
    const live = instance.exports["__rho_live_objects"] as (() => number) | undefined;
    return {
      ok: true,
      value,
      ...(printed !== "" ? { printed } : {}),
      runMs: performance.now() - runStart,
      ...(typeof live === "function" ? { liveObjects: live() } : {}),
    };
  } catch (error) {
    const fallback = error instanceof Error ? error.message : String(error);
    const what = instance === undefined ? fallback : describeTrap(instance, fallback, source);
    return { ok: false, runtimeError: what };
  }
}

scope.onmessage = (event) => {
  const { id, wasm, source, call } = event.data;
  void performCall(wasm, call, source).then((result) => scope.postMessage({ id, result }));
};
