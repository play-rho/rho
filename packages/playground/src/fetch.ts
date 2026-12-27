/**
 * `src/fetch.ts` — the playground's recorded net: the `rho_fetch` host
 * group, bound exactly when a program declares the namespace (`extern
 * "rho_fetch" async fn fetch(url: string) -> string;` — the async face the
 * async example races against). No page fetches anything at run
 * time: the answers come from a fixed table of recorded responses, the
 * same bodies the recorded harnesses serve, so a run here reads exactly
 * the run the recorded pins speak for. An unrecorded url never answers —
 * the operation loses any timeout race to the clock, and a run's end
 * settles the leftover ticket with a rejection (the recorded sweep).
 *
 * The shim's shape is the wrapped async import: the wasm call arrives as
 * `(urlPtr, ticket)` and the loader's asyncHosts wrap appends the
 * delivery resolve as the last argument. The resolve lands on a later
 * turn (queueMicrotask) — never re-entrantly inside the import call, the
 * delivery law.
 */

/** The recorded responses: url -> body, the same table the harnesses serve. */
export const RECORDED_RESPONSES: Readonly<Record<string, string>> = {
  "https://rho.example/greeting": "hello from the recorded net",
};

const RHO_FETCH_NAMESPACE = "rho_fetch";

/** The heap string's header layout: the byte length at +12, the UTF-8 payload at +24. */
const STR_LEN_OFFSET = 12;
const STR_DATA_OFFSET = 24;

export function rhoFetchGroupFor(
  wasm: Uint8Array<ArrayBufferLike>,
): {
  imports: WebAssembly.Imports;
  attach: (instance: WebAssembly.Instance) => void;
  sweep: () => void;
} | undefined {
  const bytes: Uint8Array<ArrayBuffer> = ArrayBuffer.isView(wasm)
    ? new Uint8Array(wasm.buffer as ArrayBuffer, wasm.byteOffset, wasm.byteLength)
    : new Uint8Array(wasm);
  let mod: WebAssembly.Module;
  try {
    mod = new WebAssembly.Module(bytes);
  } catch {
    return undefined; // let instantiate report an unreadable module
  }
  const wanted: string[] = [];
  for (const imp of WebAssembly.Module.imports(mod)) {
    if (imp.kind === "function" && imp.module === RHO_FETCH_NAMESPACE) wanted.push(imp.name);
  }
  if (wanted.length === 0) return undefined;

  let instance: WebAssembly.Instance | undefined;
  const view = (): DataView => new DataView((instance!.exports["memory"] as WebAssembly.Memory).buffer);
  const readString = (ptr: number): string => {
    const len = view().getUint32(ptr + STR_LEN_OFFSET, true);
    return new TextDecoder().decode(new Uint8Array((instance!.exports["memory"] as WebAssembly.Memory).buffer, ptr + STR_DATA_OFFSET, len));
  };
  const writeString = (text: string): number => {
    const bytesBody = new TextEncoder().encode(text);
    const alloc = instance!.exports["rho_abi_alloc"] as (len: number, kind: number) => number;
    const ptr = alloc(bytesBody.length, 1);
    view().setUint32(ptr + STR_LEN_OFFSET, bytesBody.length, true);
    new Uint8Array((instance!.exports["memory"] as WebAssembly.Memory).buffer, ptr + STR_DATA_OFFSET, bytesBody.length).set(bytesBody);
    return ptr;
  };

  // The tickets the table cannot answer: the resolve the asyncHosts wrap
  // appends joins the leftovers, and the run's end settles them with a
  // rejection — the recorded sweep, the same shape the harnesses run
  // (tools/example-harness.mjs sweeps `leftover(0)` after main's turns).
  const leftovers: Array<(ok: number, value?: number) => void> = [];
  const group: Record<string, (...args: unknown[]) => number> = {};
  for (const name of wanted) {
    group[name] = (urlPtr: unknown, _ticket: unknown, resolve?: unknown): number => {
      if (instance === undefined || typeof resolve !== "function") return 0;
      const deliver = resolve as (ok: number, value?: number) => void;
      const body = RECORDED_RESPONSES[readString(urlPtr as number)];
      if (body === undefined) {
        leftovers.push(deliver);
        return 0;
      }
      queueMicrotask(() => deliver(1, writeString(body)));
      return 0;
    };
  }
  return {
    imports: { [RHO_FETCH_NAMESPACE]: group },
    attach: (bound: WebAssembly.Instance) => {
      instance = bound;
    },
    // The recorded host's end-of-run sweep: the run has decided its
    // races; every ticket still pending settles with a rejection (a
    // losing arm's decided flag makes that delivery a no-op), and one
    // more turn lands the winners. Sweep exactly once per run.
    sweep: () => {
      for (const deliver of leftovers.splice(0)) deliver(0);
    },
  };
}
