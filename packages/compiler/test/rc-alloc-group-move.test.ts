import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  instantiateRho,
  lowerModule,
  rcBalanceDiagnostics,
} from "../src/index.js";
import { pipelineConfigOf, runPassPipeline } from "../src/pipeline.js";
import { isGuardedInlineEnum } from "../src/types.js";
import type { IrFunc, IrInstr, IrModule, RcVerifyResult } from "../src/index.js";

/**
 * The allocation-move borrowed-view law (the balance verifier's side of the
 * From-conversion `?` cure): when an allocation family instruction —
 * `allocStruct`, `allocEnum`, `allocClosure`, `allocDyn` — stores a
 * GUARDED GROUP source member-wise, the row's ownership claim transfers to
 * the allocation (the allocation's own drop releases it) while the row's
 * word stays bit-valid, so a later read of the row is not a use after move.
 * The verifier reads those rows as "borrowed" — the state every read
 * accepts and no frame-end drop expects — instead of "consumed", which is
 * what refused the From-conversion `?` lift's converted group and the
 * method value's member-wise environment capture before the cure.
 *
 * These tests pin the cure's four faces:
 *
 *  - the two positive program faces compile, verify (rcVerify clean) and
 *    run leak-free, and their IR really does carry the allocation move of
 *    a guarded-group row (the shape the law exists for);
 *  - a CALL-moved row — consumed, the emitter zeroed it — still refuses
 *    through the same allocation cases: the allowance covers only the
 *    allocation's own member-wise move, never a prior consume;
 *  - the documented residual is an accepted hole: a second allocation
 *    naming an ALLOCATION-MOVED row would also pass — no known producer
 *    (the language's own move checker refuses user-level double moves and
 *    temps are single-use), and the borrowed state's read acceptance is
 *    the model's existing law for borrowed receiver views. The pin holds
 *    that acceptance visible on the tree, so a later model change that
 *    names the state more precisely re-derives this pin on purpose.
 */

/** Every instruction in `fn`'s body, nested flow included, in order. */
function allInstrs(fn: IrFunc): IrInstr[] {
  const out: IrInstr[] = [];
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      out.push(instr);
      if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  walk(fn.body);
  return out;
}

/** Whether `row` in `fn` is a guarded group slot (the law's subject). */
function isGuardedGroupRow(fn: IrFunc, row: number): boolean {
  const local = fn.locals[row];
  return local !== undefined && isGuardedInlineEnum(local.type);
}

/** The allocEnum instructions whose payload source names a guarded group row, with their function. */
function guardedGroupAllocEnumMoves(
  ir: IrModule,
): { fn: IrFunc; instr: Extract<IrInstr, { k: "allocEnum" }>; row: number }[] {
  const out: { fn: IrFunc; instr: Extract<IrInstr, { k: "allocEnum" }>; row: number }[] = [];
  for (const fn of ir.funcs) {
    if (fn.extern !== undefined) continue;
    for (const instr of allInstrs(fn)) {
      if (instr.k !== "allocEnum") continue;
      for (const payload of instr.payloads) {
        if (isGuardedGroupRow(fn, payload.src)) {
          out.push({ fn, instr, row: payload.src });
        }
      }
    }
  }
  return out;
}

/**
 * Lower + insert RC (the single-pass drive, the same sequence the crafted
 * fixtures in rc-verify.test.ts ride), hand the mutated `main` body to
 * `mutate`, then verify through the pass manager's rc-verify pass.
 */
function verifyAfterMutation(
  source: string,
  mutate: (body: IrInstr[], fn: IrFunc, ir: IrModule) => void,
  fnName = "main",
): RcVerifyResult {
  const res = check(source);
  assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  const ir = lowerModule(res);
  runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
    only: ["rc-insert"],
  });
  const fn = ir.funcs.find((f) => f.name === fnName)!;
  assert.ok(fn !== undefined, `fixture expected a function named '${fnName}'`);
  mutate(fn.body, fn, ir);
  return runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
    only: ["rc-verify"],
  }).rcVerify!;
}

describe("rc: an allocation's guarded-group move reads as the borrowed view", () => {
  it("the From-conversion ? face compiles, verifies and runs leak-free", async () => {
    // The `?` lift's cross-error From conversion: the inlined from() call's
    // converted OuterErr group feeds the boxed Result.Err allocEnum — the
    // allocation move of a guarded group the law reads as borrowed — and
    // the join's carrier copies hand the group's words on under the
    // guarded copy law. Before the cure the verifier read the moved row
    // consumed and refused the compile with E9000 use-after-move.
    const source = `
      enum InnerErr {
        Lost(string),
      }
      enum OuterErr {
        Wrapped(string),
      }
      impl From[InnerErr] for OuterErr {
        fn from(e: InnerErr) -> OuterErr {
          return match e {
            InnerErr.Lost(what) => OuterErr.Wrapped(what),
          };
        }
      }
      fn dig() -> Result[i32, InnerErr] {
        return Err(InnerErr.Lost("shovel"));
      }
      fn work() -> Result[i32, OuterErr] {
        let n = dig()?;
        return Ok(n);
      }
      fn main() -> i32 {
        match work() {
          Ok(v) => v,
          Err(e) => match e {
            OuterErr.Wrapped(what) => what.len(),
          },
        }
      }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 2));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify?.diagnostics)}`);
    // The compile really rides the cured shape: a boxed allocEnum stores a
    // guarded-group row member-wise (the allocation move the law names).
    assert.ok(
      guardedGroupAllocEnumMoves(result.ir!).length >= 1,
      "the ? face's compile must carry an allocEnum move of a guarded-group row",
    );
    const instance = await instantiateRho(result.wasm!.slice());
    assert.equal((instance.exports["main"] as () => number)(), 6, "the converted payload answers its length");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "every heap object must be released");
  });

  it("the member-capture face compiles, verifies and runs leak-free", async () => {
    // The method value's environment capture: the receiver is a guarded
    // inline enum, so the environment stores it member-wise and the
    // capture list names the SAME guarded-group row for member:0 and
    // member:1 — allocClosure consumes the row twice. Before the cure the
    // second consume read the row already-consumed and refused.
    const source = `
      enum Slot {
        Held(string),
      }
      impl Slot {
        fn take(self) -> i32 {
          match self {
            Slot.Held(text) => text.len(),
          }
        }
      }
      fn main() -> i32 {
        let e = Slot.Held("hey");
        let k = e.take;
        k()
      }
    `;
    // The raw lowering after rc-insert carries the double capture: one
    // allocClosure whose capture list names one guarded-group row twice.
    const res = check(source);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const ir = lowerModule(res);
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
      only: ["rc-insert"],
    });
    const doubleCaptures = ir.funcs.flatMap((fn) =>
      allInstrs(fn)
        .filter((i): i is Extract<IrInstr, { k: "allocClosure" }> => i.k === "allocClosure")
        .filter((instr) => {
          const rows = new Set(instr.captures.map((c) => c.src));
          return instr.captures.length >= 2 && rows.size < instr.captures.length
            ? instr.captures.some((c) => isGuardedGroupRow(fn, c.src))
            : false;
        }),
    );
    assert.ok(
      doubleCaptures.length >= 1,
      "the member-capture face must capture one guarded-group row for two env members",
    );

    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 2));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify?.diagnostics)}`);
    const instance = await instantiateRho(result.wasm!.slice());
    assert.equal((instance.exports["main"] as () => number)(), 3, "the captured payload answers its length");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "every heap object must be released");
  });

  it("a call-moved row still refuses through the allocation family (use after move)", () => {
    // The allowance's fence: consumeAllocatedGroup transitions a LIVE row
    // (owned/maybe/borrowed) to borrowed, but a row a CALL already consumed
    // keeps "consumed" and the allocation's move of it refuses with the
    // same E9000 use-after-move law every other consume-after-consume
    // reads. The crafted fixture inserts the consuming call in front of
    // the allocEnum whose payload source names the guarded-group row — no
    // rho source can spell it (the move checker refuses the user-level
    // double move upstream).
    const source = `
      enum InnerErr {
        Lost(string),
      }
      enum OuterErr {
        Wrapped(InnerErr),
      }
      fn conv(e: InnerErr) -> i32 {
        return 1;
      }
      fn main() -> i32 {
        let g = InnerErr.Lost("x");
        let o = OuterErr.Wrapped(g);
        match o {
          OuterErr.Wrapped(inner) => match inner {
            InnerErr.Lost(s) => s.len(),
          },
        }
      }
    `;
    const verify = verifyAfterMutation(source, (body, fn) => {
      const alloc = body.find(
        (i): i is Extract<IrInstr, { k: "allocEnum" }> =>
          i.k === "allocEnum" && i.payloads.length > 0 && isGuardedGroupRow(fn, i.payloads[0]!.src),
      );
      assert.ok(alloc !== undefined, "fixture expected an allocEnum move of a guarded-group row");
      const row = alloc.payloads[0]!.src;
      // The call moves the row before the allocation names it: the emitter
      // zeroed the group word on the call move, so the allocation's
      // member-wise store would read a dead word.
      body.splice(body.indexOf(alloc), 0, { k: "call", func: "conv", args: [row] });
    });
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) => d.message.endsWith("is consumed after being consumed (use after move)")),
      JSON.stringify(verify.diagnostics),
    );
    const mapped = rcBalanceDiagnostics(verify);
    assert.ok(
      mapped.some((d) => d.code === "E9000" && d.severity === "error"),
      `the refusal maps to the E9000 internal-balance diagnostic: ${JSON.stringify(mapped.map((d) => [d.code, d.severity]))}`,
    );
  });

  it("the accepted residual: a second allocation naming an allocation-moved row verifies", () => {
    // The documented accepted hole (the verifier's consumeAllocatedGroup
    // comment): the single "borrowed" state cannot name an allocation
    // move, so a SECOND allocation storing the same guarded-group row
    // member-wise also passes — both allocations would claim the payload
    // and both drops would release it. Accepted because no producer
    // exists: the language's own move checker refuses user-level double
    // moves and temps are single-use, and the borrowed state's read
    // acceptance is the model's existing law for borrowed receiver views.
    // This pin holds the acceptance visible on the tree on purpose — a
    // model change that names the state more precisely re-derives it.
    const source = `
      enum InnerErr {
        Lost(string),
      }
      enum OuterErr {
        Wrapped(InnerErr),
      }
      fn main() -> i32 {
        let g = InnerErr.Lost("x");
        let o = OuterErr.Wrapped(g);
        match o {
          OuterErr.Wrapped(inner) => match inner {
            InnerErr.Lost(s) => s.len(),
          },
        }
      }
    `;
    const verify = verifyAfterMutation(source, (body, fn) => {
      const alloc = body.find(
        (i): i is Extract<IrInstr, { k: "allocEnum" }> =>
          i.k === "allocEnum" && i.payloads.length > 0 && isGuardedGroupRow(fn, i.payloads[0]!.src),
      );
      assert.ok(alloc !== undefined, "fixture expected an allocEnum move of a guarded-group row");
      // A second allocation of the same row, on a fresh destination: the
      // shape no producer spells and the verifier, per the accepted hole,
      // accepts.
      const second: Extract<IrInstr, { k: "allocEnum" }> = {
        ...structuredClone(alloc),
        dst: fn.locals.length,
      };
      fn.locals.push({
        ...fn.locals[alloc.dst]!,
        index: fn.locals.length,
        name: "$crafted.secondAlloc",
      });
      body.splice(body.indexOf(alloc) + 1, 0, second);
    });
    assert.equal(verify.ok, true, JSON.stringify(verify.diagnostics));
    assert.deepEqual(verify.diagnostics, [], "the accepted hole passes with no diagnostic");
  });
});
