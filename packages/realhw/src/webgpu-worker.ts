/**
 * The real-hardware WebGPU leg's runner: the worker the wasm runs on. The
 * binding's device methods are synchronous and the platform executes
 * asynchronously, so this worker owns the blocking side of the bridge
 * (`Atomics.wait` — a worker may block; the page's main thread may not),
 * while the page owns the platform device and serves every call with its
 * loop free. The rho driver runs here as ONE continuous `main()` call —
 * the same compiled driver the Node replay oracle runs — and every device
 * answer arrives through the bridge carrying the platform's own bytes.
 */

import { instantiateRho, rhoWebgpuGroupFor, type WebgpuDevice } from "@play-rho/compiler";
import { WebgpuBridge, createWebgpuProxyDevice } from "./webgpu.js";

/** One session's bootstrap facts, as the page's ensure answered them. */
interface SessionFacts {
  name: string;
  vendor: string;
  architecture: string;
  device: string;
  description: string;
  maxBufferSize: number;
  maxStorageBufferBindingSize: number;
  maxComputeWorkgroupsPerDimension: number;
  features: readonly string[];
}

/** The bootstrap the page posts once the sessions are ensured. */
interface Bootstrap {
  type: "bootstrap";
  wasmB64: string;
  sab: SharedArrayBuffer;
  sessions: SessionFacts[];
}

let instance: WebAssembly.Instance | null = null;
let stdout = { text: "" };
let live = (): number => -1;
const devices = new Map<string, WebgpuDevice>();

self.onmessage = (event: MessageEvent) => {
  const data = event.data as Bootstrap | { type: string; fn?: string; ints?: number[]; payloadB64?: string };
  if (data.type === "bootstrap") {
    void bootstrap(data as Bootstrap);
    return;
  }
  if (data.type === "main") {
    try {
      if (instance === null) throw new Error("the runner is not bootstrapped");
      stdout = { text: "" };
      (instance.exports as unknown as { main(): void }).main();
      post({ type: "main", ok: true, stdout: stdout.text, live: live() });
    } catch (error) {
      post({ type: "main", ok: false, error: String(error) });
    }
    return;
  }
  if (data.type === "export") {
    const { fn, ints, bytesB64 } = data as { type: string; fn: string; ints: number[]; bytesB64?: string };
    try {
      if (instance === null) throw new Error("the runner is not bootstrapped");
      const M = instance.exports as unknown as Record<string, unknown>;
      const f = M[fn!];
      if (typeof f !== "function") throw new Error(`no export named ${fn}`);
      const call = f as (...args: unknown[]) => unknown;
      const alloc = M.rho_abi_alloc as ((len: number, kind: number) => number) | undefined;
      if (bytesB64 === undefined) {
        const call2 = f as (...args: unknown[]) => unknown;
        const answer = call2(...(ints ?? []));
        post({
          type: "export",
          ok: true,
          value: typeof answer === "number" ? answer : 0,
          stdout: stdout.text,
          live: live(),
        });
        return;
      }
      // A Bytes parameter arrives through the module's own allocator (the
      // raw boundary's host-side allocation: a Bytes object, kind 2, its
      // data pointer at +20 behind the 24-byte header); the ints ride as
      // the remaining parameters.
      if (alloc === undefined) throw new Error("the module exports no rho_abi_alloc");
      const payload = bytesFromB64(bytesB64);
      const objPtr = alloc(payload.length, 2);
      const memory = instance.exports.memory as WebAssembly.Memory;
      const view = new DataView(memory.buffer);
      const dataPtr = view.getUint32(objPtr + 20, true);
      new Uint8Array(memory.buffer, dataPtr, payload.length).set(payload);
      const answer = call(objPtr, ...(ints ?? []));
      post({
        type: "export",
        ok: true,
        value: typeof answer === "number" ? answer : 0,
        stdout: stdout.text,
        live: live(),
      });
    } catch (error) {
      post({ type: "export", ok: false, error: String(error) });
    }
    return;
  }
};

async function bootstrap(data: Bootstrap): Promise<void> {
  try {
    const bridge = new WebgpuBridge(data.sab);
    bridge.onCall = () => post({ type: "op" });
    for (let i = 0; i < data.sessions.length; i++) {
      const facts = data.sessions[i]!;
      devices.set(
        facts.name,
        createWebgpuProxyDevice(bridge, i, facts.name, facts),
      );
    }
    const bin = atob(data.wasmB64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const binding = rhoWebgpuGroupFor(bytes, (name) => devices.get(name));
    if (binding === undefined) throw new Error("the driver declares no rho_webgpu import");
    stdout = { text: "" };
    const instance_ = await instantiateRho(
      bytes,
      (chunk, fd) => {
        if (fd === 1) stdout.text += chunk;
      },
      undefined,
      { imports: binding.imports },
    );
    binding.attach(instance_);
    instance = instance_;
    live = () => (instance_!.exports as unknown as { __rho_live_objects(): number }).__rho_live_objects();
    post({ type: "ready" });
  } catch (error) {
    post({ type: "ready", error: String(error) });
  }
}

function post(message: unknown): void {
  (self as unknown as Worker).postMessage(message);
}

function bytesFromB64(text: string): Uint8Array {
  const bin = atob(text);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
