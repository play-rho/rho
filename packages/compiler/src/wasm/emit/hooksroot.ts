// The reach walk's hook families — the drop hooks and the panic hook's fire
// path, moved from emitWasm (module.ts) behind one fragment so the split's
// ceiling holds.

import { IrFunc, IrInstr, IrModule } from "../../ir.js";
import { setHookFireName } from "./state.js";

/** The keptVia edge kinds the rooting records. */
type HookVia = { parent: string | undefined; how: "program entry" | "export" | "call" | "closure" | "vtable" | "drop hook" | "externbound probe" | "panic hook" };

/** The reach walk's context, as the rooting fragments read it. */
export interface HookRootContext {
  module: IrModule;
  reachable: Set<string>;
  keptVia: Map<string, HookVia>;
  reachWorklist: IrFunc[];
  allFuncs: Map<string, IrFunc>;
  scanReachability: (instrs: IrInstr[], from: string) => void;
  onFireName: (name: string) => void;
}

/** Drain the worklist: every rooted body's own edges join the walk. */
function drain(worklist: IrFunc[], scan: (instrs: IrInstr[], from: string) => void): void {
  while (worklist.length > 0) {
    const next = worklist.pop()!;
    scan(next.body, next.name);
  }
}

/**
 * Root the two hook families and answer whether a panic-hook registration
 * is reachable (the emit mark the variant trap body and the section's hook
 * byte read).
 *
 * Drop hooks: a struct carrying an `impl Drop` has its `drop` method
 * dispatched by the runtime disposal walk — `rho_drop` calls it the moment
 * the struct's strong count reaches zero — never by an IR `call`, so the
 * ordinary edges cannot vouch for it. Any reachable function that can
 * construct the struct (an `allocStruct` of its type tag) can bring an
 * object to that death, so the construction sites root the hook exactly
 * like a call edge. A struct built only in dead code keeps its hook out of
 * the module, like any other dead function.
 *
 * The panic hook's fire path: the lowered `setPanicHook` site calls
 * `__rho_panic_hook_set` (an IR edge the walk names), but the fire function
 * the trap body dispatches has no IR call to vouch for it — the
 * hand-emitted variant reaches it, the way the disposal walk reaches a drop
 * hook. The core route's rho source registers under its module's prefix
 * (the loader's `$N` suffix law can shift the head), so the fire function
 * is found by its tail, not by the bare name — and a registration whose
 * fire path is missing is an internal error, never a silent misfire. A
 * module without a registration keeps the fire path out, byte for byte
 * unchanged, and the fire name resets.
 */
export function rootHookFamilies(ctx: HookRootContext): boolean {
  const { module, reachable, keptVia, reachWorklist, allFuncs, scanReachability, onFireName } = ctx;
  const dropHookByTag = new Map<number, IrFunc>();
  for (const s of module.structs) {
    if (s.dropFunc === undefined) continue;
    const hook = allFuncs.get(s.dropFunc);
    if (hook !== undefined) dropHookByTag.set(s.typeId, hook);
  }
  if (dropHookByTag.size > 0) {
    const constructed = new Set<number>();
    const scanConstructs = (instrs: IrInstr[]): void => {
      const stack: IrInstr[][] = [instrs];
      while (stack.length > 0) {
        for (const instr of stack.pop()!) {
          if (instr.k === "allocStruct") {
            constructed.add(instr.typeId);
          } else if (instr.k === "switch") {
            stack.push(...instr.cases.map((c) => c.body), instr.fallback);
          } else if (instr.k === "if") {
            stack.push(instr.else, instr.then);
          } else if (instr.k === "while") {
            stack.push(instr.body, instr.condInstrs);
          } else if (instr.k === "blockScope") {
            stack.push(instr.body);
          }
        }
      }
    };
    for (const fn of module.funcs) {
      if (fn.extern === undefined && reachable.has(fn.name)) scanConstructs(fn.body);
    }
    for (const [tag, hook] of dropHookByTag) {
      if (constructed.has(tag) && !reachable.has(hook.name)) {
        reachable.add(hook.name);
        keptVia.set(hook.name, { parent: undefined, how: "drop hook" });
        reachWorklist.push(hook);
      }
    }
    drain(reachWorklist, scanReachability);
  }

  let panicHookSite = false;
  for (const fn of module.funcs) {
    if (fn.extern !== undefined || !reachable.has(fn.name)) continue;
    const stack: IrInstr[][] = [fn.body];
    while (stack.length > 0 && !panicHookSite) {
      for (const instr of stack.pop()!) {
        if (instr.k === "call" && instr.func === "__rho_panic_hook_set") {
          panicHookSite = true;
          break;
        }
        if (instr.k === "if") stack.push(instr.else, instr.then);
        else if (instr.k === "switch") stack.push(...instr.cases.map((c) => c.body), instr.fallback);
        else if (instr.k === "while") stack.push(instr.body, instr.condInstrs);
        else if (instr.k === "blockScope") stack.push(instr.body);
      }
    }
    if (panicHookSite) break;
  }
  if (panicHookSite) {
    const fire = module.funcs.find(
      (fn) => fn.extern === undefined && (fn.name === "panicHookFire" || fn.name.endsWith(".panicHookFire")),
    );
    if (fire === undefined) {
      throw new Error("internal: a reachable setPanicHook registration found no fire path to root");
    }
    reachable.add(fire.name);
    onFireName(fire.name);
    keptVia.set(fire.name, { parent: undefined, how: "panic hook" });
    reachWorklist.push(fire);
    drain(reachWorklist, scanReachability);
  } else {
    onFireName("");
  }
  return panicHookSite;
}
