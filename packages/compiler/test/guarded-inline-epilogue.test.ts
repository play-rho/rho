import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrInstr } from "../src/index.js";

/**
 * The guarded inline enum's REGION-EPILOGUE pins — the drop-order law the
 * inlined region's frame homing rides. A function whose body is
 * `let t = <guarded builder>(); <tail>` splices the builder as a blockScope
 * region; the region's locals' drops must spell BEFORE control leaves the
 * function, never after the terminal `return`.
 *
 * The defect these pins hold closed: the RC walk's slot-bearing frame list
 * (framesWithSlots) must stay in STACK order. The guarded homing targets the
 * FUNCTION frame while inner frames sit on the stack (an inlined region
 * homes its heap locals in the region frame before the mapped body's
 * guarded temps home in the fn frame); an append put the stack's bottom
 * frame above them, so the region frame's pop removed the FN frame's entry
 * from the list — the stale region frame masked the fn frame from every
 * later `dropAllFrames`, and the function's owned guarded slots rode past
 * the `return` to the fn-frame epilogue: drops spelled AFTER the terminal
 * return, dead code, one leaked object per call (the recycled classes
 * corrupted under churn). The cure inserts the fn frame at the list's
 * bottom (rc.ts's setHome); these pins speak the order.
 *
 * The repro's enum declares ONE heap-payload variant beside a scalar one
 * (the qualification's single-guarded-slot law — the two-heap-variant tree
 * boxes by design), so the builder's region homes guarded temps in the fn
 * frame and the carrier is a guarded slot: the exact homing order the
 * misordered list corrupted.
 *
 * - the leak pin: the repro shape ends every churn cycle at zero live
 *   objects with the answer unchanged (the return-value pin);
 * - the IR pin: the enum still qualifies guarded, main's final IR carries
 *   NO drop/dropGuarded after its terminal `return`, and the carrier's
 *   dropGuarded spells ahead of it (the return-path release);
 * - the non-inlined twin: the same builder consumed through a real call
 *   (the callee too large to inline) stays leak-free — the region path and
 *   the call path balance under the same law.
 */

/** The repro shape: a guarded builder consumed into a local, the function returning past it. */
const REPRO = `enum N {
  Num(f64),
  Kids(Array[N]),
}

fn build(n: i64) -> N {
  let mut kids: Array[N] = Array.new();
  let mut i: i64 = 0;
  while i < n {
    kids.push(N.Num(1.5));
    i = i + 1;
  }
  N.Kids(kids)
}

fn main() -> i64 {
  let t = build(3);
  0
}
`;

/** Collect a body's instructions in walk order (control flow flattened). */
function flatten(list: IrInstr[], out: IrInstr[]): void {
  for (const instr of list) {
    out.push(instr);
    if (instr.k === "if") {
      flatten(instr.then, out);
      flatten(instr.else, out);
    } else if (instr.k === "while") {
      flatten(instr.condInstrs, out);
      flatten(instr.body, out);
    } else if (instr.k === "switch") {
      for (const c of instr.cases) flatten(c.body, out);
      flatten(instr.fallback, out);
    } else if (instr.k === "blockScope") {
      flatten(instr.body, out);
    }
  }
}

describe("guarded inline enum: the region-epilogue drop order", () => {
  it("the repro shape churns leak-free with the answer unchanged (the leak and return-value pins)", async () => {
    const compiled = compile(REPRO);
    assert.equal(
      compiled.ok,
      true,
      `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
    assert.ok(compiled.wasm);
    assert.equal(
      compiled.rcVerify?.ok,
      true,
      `RC balance verification failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
    );
    const instance = await instantiateRho(compiled.wasm!.slice(), () => {});
    const main = instance.exports["main"] as () => bigint;
    const live = instance.exports["__rho_live_objects"] as () => number;
    const answer = main();
    assert.equal(answer, 0n, "the repro's main answers 0");
    assert.equal(live(), 0, "the leak law: cycle 1 ends at zero live objects");
    for (let cycle = 2; cycle <= 6; cycle++) {
      main();
      assert.equal(live(), 0, `the leak law: churn cycle ${cycle} ends at zero live objects`);
    }
  });

  it("main's final IR spells the region's epilogue drops BEFORE the terminal return (the IR pin)", () => {
    const compiled = compile(REPRO);
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    // The layout law: the repro's enum still qualifies guarded (the pin's
    // subject is the guarded homing order; a boxed flip would silently
    // re-scope this pin onto the plain path).
    const def = compiled.ir!.enums.find((e) => e.name === "N");
    assert.ok(def, "N is registered in the IR");
    assert.equal(def.inline, true, "the repro's enum rides the guarded inline layout");
    assert.ok(def.guardedArrayTag !== undefined, "Array[N] mints the guarded array's disposal tag");
    const main = compiled.ir!.funcs.find((f) => f.name === "main");
    assert.ok(main, "main is in the module");
    const flat: IrInstr[] = [];
    flatten(main!.body, flat);
    const lastReturn = flat.reduce((acc, instr, i) => (instr.k === "return" ? i : acc), -1);
    assert.ok(lastReturn >= 0, "main carries a return");
    // Every drop after the terminal return is dead code — the exact face the
    // misordered frame list spelled. The region's epilogue drops ride the
    // return path instead.
    const deadDrops = flat
      .slice(lastReturn + 1)
      .filter((instr) => instr.k === "drop" || instr.k === "dropGuarded");
    assert.deepEqual(
      deadDrops.map((d) => d.k),
      [],
      "no drop/dropGuarded may sit after main's terminal return",
    );
    // And the drops DO ride the return path: the guarded carrier's release
    // spells ahead of it.
    const beforeReturn = flat.slice(0, lastReturn);
    assert.ok(
      beforeReturn.some((instr) => instr.k === "dropGuarded"),
      "the guarded carrier's dropGuarded spells ahead of the return (the return-path release)",
    );
  });

  it("the non-inlined twin (a builder too large to inline) churns leak-free through a real call", async () => {
    // The builder padded past INLINE_BODY_BUDGET so the site keeps its call:
    // the call path and the region path balance under the same frame law.
    const filler = Array.from({ length: 24 }, (_, i) => `  kids.push(N.Num(${(i + 2) * 0.25}));`).join("\n");
    const src = `enum N {
  Num(f64),
  Kids(Array[N]),
}

fn build(n: i64) -> N {
  let mut kids: Array[N] = Array.new();
  let mut i: i64 = 0;
  while i < n {
${filler}
    kids.push(N.Num(1.5));
    i = i + 1;
  }
  N.Kids(kids)
}

fn main() -> i64 {
  let t = build(3);
  0
}
`;
    const compiled = compile(src);
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.equal(
      compiled.rcVerify?.ok,
      true,
      `RC balance verification failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
    );
    const instance = await instantiateRho(compiled.wasm!.slice(), () => {});
    const main = instance.exports["main"] as () => bigint;
    const live = instance.exports["__rho_live_objects"] as () => number;
    main();
    assert.equal(live(), 0, "the call path ends cycle 1 at zero live objects");
    for (let cycle = 2; cycle <= 4; cycle++) {
      main();
      assert.equal(live(), 0, `the call path ends churn cycle ${cycle} at zero live objects`);
    }
  });
});
