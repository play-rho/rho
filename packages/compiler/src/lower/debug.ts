// The lowering pass, the instrumented builds' step-hook and coverage sites — Lowerer members moved verbatim from lower.ts.

import { Stmt } from "../ast.js";
import { DebugFrameInfo, DebugStepLocal } from "../ir.js";
import { isGroupType, typeName, wasmOf } from "../types.js";
import { DEBUG_STEP_FUNC, isStepSpillableWasm } from "./shared.js";
import type { LowererCtor } from "./core.js";

export function WithDebug<TBase extends LowererCtor>(Base: TBase) {
return class extends Base {

  // ------------------------------------------------------------------
  // Instrumented builds: the rho_debug.step hook sites
  // ------------------------------------------------------------------

  /**
   * The instrumented build's statement-boundary hook (`debugFull`), called
   * from `lowerStmtList` immediately before each user statement lowers.
   * Mints the enclosing function's shadow frame lazily (a frame exists
   * exactly while that function carries at least one site), snapshots the
   * locals visible at the boundary (innermost scope first, shadowed names
   * resolved to their innermost binding), records the site — the
   * statement's span, the visible locals, the site's id — and emits one
   * zero-argument call to the synthetic `rho_debug.step` extern stamped
   * with the id. The emitter turns each stamped call into the frame's
   * shadow-block spill (the site's visible locals, then the frame and
   * statement ids into the block's header words) followed by the import
   * call; the host import reads the block to render the stopped frame.
   *
   * The frame is keyed to the function being lowered: the synthesized
   * thunk builders save and restore the surrounding function's lowering
   * state but emit no statements, so they never mint frames of their own
   * and the enclosing function's frame survives their save/restore.
   */
  emitStepSite(stmt: Stmt): void {
    let frame = this.curStepFrame;
    if (frame === undefined) {
      frame = {
        id: this.stepFrames.length,
        name: this.currentSig?.name ?? "$fn",
        base: 0, // assigned once every frame's slot count is final (lowerModule)
        locals: [],
        steps: [],
      };
      this.curStepFrame = frame;
      this.stepFrames.push(frame);
    }
    // The visible locals, innermost scope first; a shadowed name resolves
    // to its innermost binding. A local keeps one 8-byte slot for the
    // frame's whole lifetime (the union of its sites' lists), so every
    // site's spill of the same binding reads and writes the same slot.
    const seenNames = new Set<string>();
    const locals: DebugStepLocal[] = [];
    for (let s = this.scopes.length - 1; s >= 0; s--) {
      for (const [name, entry] of this.scopes[s]!) {
        if (seenNames.has(name)) continue;
        if ("capture" in entry) continue; // a closure capture rides the env object, not this frame
        if ("cell" in entry) {
          // A boxed `let mut`: the value rides the cell's single field, so
          // the spill loads that field out of the cell pointer. Only a
          // scalar-cell value has a single slot to spill into.
          const valueWasm = wasmOf(entry.valueType);
          if (!isStepSpillableWasm(valueWasm) || isGroupType(entry.valueType)) continue;
          seenNames.add(name);
          locals.push(
            this.stepSlotFor(frame, {
              name,
              local: entry.local,
              wasm: valueWasm,
              type: typeName(entry.valueType),
              cellOffset: entry.cellDef.fields[0]?.offset ?? 0,
            }),
          );
          continue;
        }
        const wasm = entry.wasm;
        // Spillable: a scalar width or a heap pointer, but never a GROUP
        // (whose "i32" is the placeholder — the value is several slots) and
        // never a temporary.
        if (entry.isTemp || !isStepSpillableWasm(wasm) || isGroupType(entry.type)) continue;
        seenNames.add(name);
        locals.push(
          this.stepSlotFor(frame, {
            name,
            local: entry.index,
            wasm,
            type: typeName(entry.type),
          }),
        );
      }
    }
    const stmtId = frame.steps.length;
    frame.steps.push({ stmt: stmtId, start: stmt.span.start, end: stmt.span.end, locals });
    this.emit({ k: "call", func: DEBUG_STEP_FUNC, args: [], debugStep: stmtId });
  }

  /** The frame-local slot entry for one spilled local: the first site that
   * names the IR local assigns the slot, every later site reuses it. */
  stepSlotFor(frame: DebugFrameInfo, info: Omit<DebugStepLocal, "slot">): DebugStepLocal {
    const found = frame.locals.find((l) => l.local === info.local);
    if (found !== undefined) return found;
    const entry: DebugStepLocal = { ...info, slot: frame.locals.length * 8 };
    frame.locals.push(entry);
    return entry;
  }

  /**
   * The coverage build's statement boundary (`covOn`), called from
   * `lowerStmtList` immediately before each user statement lowers — on the
   * escape-guard path too, where the step hook keeps no sites (coverage must
   * answer for every statement that runs). Records the statement's span as
   * the NEXT slot — site i answers counter word i — and emits one
   * zero-argument call stamped `covSlot: slot`, the same synthetic
   * `rho_debug.step` call shape the step hook stamps (so every IR pass
   * between here and the emitter treats it like any other void extern call).
   * The emitter expands the stamp into the slot's i32 increment; a
   * coverage-only build declares no `rho_debug.step` extern, so no import
   * exists and no host hook runs — the per-statement cost is the three
   * instructions of the increment itself.
   */
  emitCovSite(stmt: Stmt): void {
    // The panic hook's fire path is runtime layer (core.builtins' own
    // header names the family so): the hand-emitted trap body dispatches it,
    // the reach walk roots it only where a registration exists, and no test
    // can drive its statements meaningfully — a passing test never traps.
    // The runtime layer never answers for coverage, the same way the
    // hand-emitted helpers never appear in the map. The owner match is the
    // rooting law's own match (hooksroot.ts).
    const owner = this.currentFnName;
    if (owner === "panicHookFire" || owner.endsWith(".panicHookFire")) return;
    const slot = this.coverageSites.length;
    this.coverageSites.push({ start: stmt.span.start, end: stmt.span.end });
    this.emit({ k: "call", func: DEBUG_STEP_FUNC, args: [], covSlot: slot });
  }

  /**
   * The source-map build's statement boundary (`smOn`), called from
   * `lowerStmtList` immediately before each user statement lowers — on the
   * escape-guard path too, where the code the guard wraps still emits and a
   * run that takes it reports against the same lines. Emits one zero-argument
   * call stamped `smStmt` with the statement's span start, the same
   * synthetic `rho_debug.step` call shape the step hook and the coverage
   * stamp ride: the emitter answers the stamp by recording one mapping at
   * the current body offset and emitting NOTHING — no import, no bytes, the
   * code section exactly the plain build's.
   */
  emitSmSite(stmt: Stmt): void {
    this.emit({ k: "call", func: DEBUG_STEP_FUNC, args: [], smStmt: stmt.span.start });
  }
};
}
