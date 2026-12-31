/**
 *  * `unwind` pass: composes and verifies the trap landing pads of and verifies the trap landing pads of
 * an unwind build (`[build] panic = "unwind"`).
 *
 * The pad's LAW. A trap (and `std/process`'s exit) unwinds through the
 * exception-handling proposal's `try_table`: every function whose body
 * carries cleanup — registered defers or RC frame slots — wraps its body in
 * a `try_table` whose `catch_all_ref` lands in the function's pad; the pad
 * runs the cleanup and `throw_ref`s the SAME exception to the next
 * enclosing handler. There is no user-visible catch anywhere: the only pads
 * that terminate the unwinding are the export boundary's, and the host sees
 * the ordinary trap (the boundary writes the record from the caught payload
 * and executes `unreachable`).
 *
 * The pad's CONTENT, per function (composed here, from the facts the
 * lowering and rc-insert recorded on the IrFunc):
 *
 * 1. The guarded defer replays (`fn.padDefers`, one flag-guarded `if` per
 *    registration, reverse registration order — innermost-registered
 *    first). The guard is the registration's pad-flag local (set 1 at the
 *    `defer`, cleared before every natural replay), so at any trap point
 *    exactly the not-yet-run registrations execute — a block whose defers
 *    already replayed at its natural end skips in the pad. The defers run
 *    BEFORE any frame's drops: their captured operands are still owned
 *    there (each replay consumes its captures and zeroes the slots, and
 *    every later drop of a zeroed slot is a no-op).
 * 2. The frame-end drop walk (`fn.unwindFrames` reversed: innermost frame
 *    first, each frame's slots in reverse initialization order — the exact
 *    shape the natural scope-end walks use). The walk is replay-safe at
 *    every trap point because the slot discipline zeroes as it goes: a
 *    consuming instruction zeroes its source at emission, a `drop` stores 0
 *    after the release, and `rho_drop(0)` is a no-op — so a slot the body
 *    already released reads 0 in the pad and does no memory work, and a
 *    slot still owned is released exactly once.
 *
 * TRAP PARITY AT THE PAD BOUNDARY (the law every IR pass keeps — a
 * trapping instruction never moves across another trapping one — extended
 * to the pads): this pass MOVES nothing. The pad's instructions are (a) the
 * lowering's own replay of each registered action — the same sequence the
 * natural exits run, composed once, in the recorded order — and (b) the
 * frame-end drops rc-insert placed, in the recorded scope-end order. No
 * instruction crosses another; the body is untouched (the pass only wraps
 * it, at the emitter). The replays' bodies were rc-inserted and are
 * balance-verified below as a second body (`RcVerifier` over a maybe-seeded
 * state — at a trap point every slot is owned-or-already-zero, which is
 * exactly the `maybe` state); the drop walk is verified structurally: every
 * pad drop names a heap slot some completed frame homed, and no slot drops
 * twice in one pad (the walk's no-op-on-zero law makes a repeat harmless at
 * run time, but the verification still refuses one — the composition must
 * stay the recorded walk, not a heuristic).
 */

import { IrInstr, IrModule } from "./ir.js";
import { RcVerifier } from "./rc.js";
import { isGuardedInlineEnum, isGuardedSpanRowType } from "./types.js";

/** The pad composition + verification result for one module. */
export interface UnwindPadResult {
  ok: boolean;
  /** The diagnostics, `func` + `message`, the shape rcVerify reports. */
  diagnostics: { func: string; message: string }[];
}

/**
 * Compose every function's landing pad (`fn.pad`) and verify both halves.
 * Runs after `insertRc` + `verifyRcBalance` (the pad's facts exist only
 * after insertion) and before `emitWasm`; only an unwind build calls it.
 * Abort builds never see this pass — their functions carry no pad fields
 * and their bytes are unchanged.
 */
export function buildUnwindPads(module: IrModule): UnwindPadResult {
  const diagnostics: { func: string; message: string }[] = [];
  for (const fn of module.funcs) {
    const padDefers = fn.padDefers;
    const hasDefers = padDefers !== undefined && padDefers.length > 0;
    const frameCount = fn.unwindFrames?.length ?? 0;
    if (!hasDefers && frameCount === 0) continue;

    // The drop walk: every completed frame, innermost first, each frame's
    // slots in reverse initialization order.
    const dropped = new Set<number>();
    const pad: IrInstr[] = [...(padDefers ?? [])];
    if (fn.unwindFrames !== undefined) {
      for (let f = fn.unwindFrames.length - 1; f >= 0; f--) {
        const slots = fn.unwindFrames[f]!;
        for (let i = slots.length - 1; i >= 0; i--) {
          const slot = slots[i]!;
          const local = fn.locals[slot];
          if (local === undefined) {
            diagnostics.push({ func: fn.name, message: `pad drop names local #${slot}, which the function does not declare` });
            continue;
          }
          if (local.heap !== true && !isGuardedInlineEnum(local.type) && !isGuardedSpanRowType(local.type)) {
            diagnostics.push({ func: fn.name, message: `pad drop names '${local.name ?? `local${slot}`}', which is not a heap slot` });
            continue;
          }
          if (dropped.has(slot)) {
            diagnostics.push({ func: fn.name, message: `pad drops '${local.name ?? `local${slot}`}' twice` });
            continue;
          }
          dropped.add(slot);
          // A guarded group slot's pad drop is the guarded spelling (the
          // release reads the slot's own tag and skips the scalar variants);
          // a guarded span row's releases every embedded handle word under
          // its own embedding's tag.
          pad.push(local.heap === true ? { k: "drop", local: slot } : { k: "dropGuarded", local: slot });
        }
      }
    }
    fn.pad = pad;

    // The defers' bodies: balance-verified over the maybe-seeded state (the
    // RcVerifier's own param law seeds owned on top, as a trap point sees).
    if (hasDefers) {
      const seed = new Map<number, "maybe">();
      for (const local of fn.locals) {
        if (local.heap === true || isGuardedInlineEnum(local.type) || isGuardedSpanRowType(local.type)) seed.set(local.index, "maybe");
      }
      const result = new RcVerifier(fn, seed, padDefers).verify();
      if (!result.ok) {
        for (const d of result.diagnostics) {
          diagnostics.push({ func: fn.name, message: `pad defer: ${d.message}` });
        }
      }
    }
  }
  return { ok: diagnostics.length === 0, diagnostics };
}
