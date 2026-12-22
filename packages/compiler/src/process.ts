/**
 * The process surface: the built-in `rho_process` group std/process wraps —
 * exit, the cancellation flag a host can set, and the interrupt
 * registration the unit's `onInterrupt` arms. Three functions, all scalar:
 * `procExitHost(code)` hands an exit status to the host, `cancelPoll()`
 * reads the host's interruption flag, `armInterrupt()` is the registration
 * handshake. No function allocates on the module's behalf and no function
 * keeps state here — the status and the flag live with the host that owns
 * the process (or the page) the module runs in.
 *
 * EXIT rides the group (not a WASI extern) because a std unit's extern
 * arrives module-qualified (`process.procExitHost`) and a WASI field must
 * keep the engine's own spelling — re-declaring `proc_exit` through a std
 * unit would break every host's fixed shim, wasmtime's native one
 * included. Each host states what the status means: `rho run` and
 * `rho test` end the run with it (the CLI relays it as the process's own
 * exit status), `rho run --wasmtime` reaches the engine's own `proc_exit`
 * through the preloaded bridge and the process ends natively, and the
 * generated glue (browser and Node embedder alike) throws `RhoExit(code)`
 * for the caller to catch. Exit is NOT a trap: the status crosses as a
 * host-side throw or an engine exit, so no trap record is written and the
 * instance stays usable — the next export call runs.
 *
 * THE INTERRUPTION LAW, as this surface implements it. `cancelled()` is
 * the interruption a host can deliver without stopping the kernel: the
 * host sets its flag through the handle it owns (the glue's
 * `setCancelled()`, an embedder's own `cancelled` answer in this group's
 * options) and a long loop polls the answer — one host call per poll, the
 * cadence the unit's documentation states. `onInterrupt`'s registration
 * handshake has no dispatcher on any current host — calling a rho handler
 * back requires the core handler slot (the panic-hook machinery, items 65
 * and 80) — so every host's `armInterrupt` binding refuses the call by
 * name, naming the alternative (`cancelled()`, then `exit(code)`). The
 * refusal throws through the wasm call and surfaces as the module call's
 * failure; the instance stays usable and no trap record is written, the
 * same law a host-side refusal keeps everywhere.
 *
 * `rhoProcessGroupFor` is the exact binding law `rho run`, `rho test` and
 * the site's run paths apply, mirroring `rhoEnvGroupFor`: every FUNCTION
 * import in the `rho_process` namespace binds under the field as the
 * section spells it, falling back to the plain name after the field's last
 * `.` (a std unit's extern arrives qualified — `process.cancelledPoll`).
 * Undefined when the module declares no `rho_process` function import at
 * all, so a program that never exits and never polls merges nothing and
 * keeps the empty-import default. A host that owns a real flag passes its
 * own `cancelled` answer here; a host table the caller assembles by hand
 * replaces the group wholesale, the namespace-level replace law every
 * built-in group keeps.
 */

/** The wasm import namespace rho's process surface rides. */
export const RHO_PROCESS_NAMESPACE = "rho_process";

import { RhoExit, RhoRefused } from "./host.js";

/**
 * The message every current host answers `rho_process.armInterrupt` with:
 * the call is refused by name, the gap named (no host can call a rho
 * handler back yet) and the working alternative spelled out. The generated
 * glue emits the same text — one law, every host.
 */
export const INTERRUPT_REFUSAL_MESSAGE =
  "std/process.onInterrupt is refused on this host: no host dispatches interrupt handlers yet (calling a rho handler back needs the core handler slot, still to come) — poll process.cancelled() in the loop and end with process.exit(code)";

/** Options of `rhoProcessGroupFor`: the host's own cancellation answer. */
export interface RhoProcessOptions {
  /**
   * The flag the host sets: true once the host wants the module to stop.
   * Absent or false answers "not cancelled" — a process host never cancels
   * (its own signals end the process; the shell's law), the plain answer
   * `rho run` and the wasmtime bridge give.
   */
  cancelled?: () => boolean;
}

/** The exit status a host relays, truncated the way WASI truncates: the low byte, 0..255. */
export function exitStatusOf(code: number): number {
  return code & 255;
}

/**
 * The built-in process surface as the exact import-object binding the wasm
 * bytes in `wasm` declare — the law `rho run`, `rho test` and the site's
 * run paths apply. Undefined when the module declares no `rho_process`
 * function import at all.
 */
export function rhoProcessGroupFor(
  wasm: Uint8Array<ArrayBufferLike>,
  options?: RhoProcessOptions,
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
    if (imp.kind === "function" && imp.module === RHO_PROCESS_NAMESPACE) wanted.add(imp.name);
  }
  if (wanted.size === 0) return undefined;

  const group: Record<string, (...args: unknown[]) => number> = {
    // Exit: the throw is the run's end, the way the WASI proc_exit shim's
    // throw is — the host catches RhoExit and states what the status means
    // (a process host exits with it; an embedder hands it to its caller).
    procExitHost(code: unknown): never {
      throw new RhoExit(typeof code === "number" ? exitStatusOf(code) : 0);
    },
    // The poll: one i32 out, the host's flag at the moment of the call. A
    // long loop pays one host call per poll — the cadence the unit's
    // documentation states.
    cancelPoll(): number {
      return options?.cancelled?.() === true ? 1 : 0;
    },
    // The registration handshake: refused by name on every current host —
    // the law the namespace's doc comment states. The throw unwinds the
    // wasm call as a host-side refusal: no trap record, the instance keeps.
    armInterrupt(): number {
      throw new RhoRefused(INTERRUPT_REFUSAL_MESSAGE);
    },
  };

  // The table lookup carries a hasOwn guard, the same one the env group's
  // binding applies: the import field name is module-controlled source
  // text, and a bare member lookup would answer an inherited
  // Object.prototype function for fields like `toString`.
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
  return { [RHO_PROCESS_NAMESPACE]: bound };
}
