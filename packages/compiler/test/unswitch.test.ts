import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, run } from "../src/index.js";
import type { IrModule, IrInstr } from "../src/ir.js";

/** Every `while` instruction left in the compiled module's IR. */
/** The `if` nodes at the function bodies' top level (depth 0) — the
 * hoisted unswitch branch's fingerprint beside the lowering's own guard. */
function topLevelIfCount(ir: IrModule): number {
  let n = 0;
  for (const f of ir.funcs) {
    for (const ins of f.body) {
      if (ins.k === "if") n += 1;
    }
  }
  return n;
}

function whileCount(ir: IrModule): number {
  let n = 0;
  const walk = (instrs: IrInstr[]): void => {
    for (const ins of instrs) {
      if (ins.k === "while") {
        n += 1;
        walk(ins.condInstrs);
        walk(ins.body);
      } else if (ins.k === "if") {
        walk(ins.then);
        walk(ins.else);
      } else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  for (const f of ir.funcs) walk(f.body);
  return n;
}

/**
 * Loop unswitching (unswitch.ts): a counting loop with at least two
 * provable iterations whose body tests a condition no instruction in the
 * loop can change takes the branch test out of the loop — the condition's
 * pure scalar chain is evaluated once before the loop and the two loop
 * copies run one arm each. The laws pinned here:
 *
 * - the rewrite fires on the guard-from-data shape (an opaque bool read
 *   before the loop) and on the pure comparison chain (`if wide > 0`),
 *   leaving exactly the two specialized copies;
 * - the trip law refuses what it cannot prove: a trip-1 constant bound and
 *   a runtime bound keep the single loop (trip 2 is the firing boundary);
 * - the invariance law refuses a guard the loop rewrites, and the chain's
 *   trap law refuses an integer division in the hoisted chain — pinned
 *   with a trip-0 loop whose chain would divide by zero if the pass moved
 *   it: the trap never moves, so the run stays clean;
 * - the trap law itself: an untaken arm's out-of-bounds access never
 *   fires while the guard picks the other arm, and fires exactly when the
 *   guard picks it;
 * - heap values (string arms), nested loops inside an arm, and the debug
 *   build's step stamps all ride the copies coherently — the untaken
 *   arm's statement never steps and the taken arm's steps exactly trip
 *   times;
 * - the size budget: a body past MAX_BODY instructions refuses rather than
 *   double.
 */

const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => undefined },
};

async function runMain(source: string): Promise<{ printed: string[]; live: number }> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
  assert.ok(result.rcVerify?.ok, "RC balance must verify");
  let printed = "";
  const instance = await instantiateRho(result.wasm!.slice(), (t) => { printed += t; });
  (instance.exports["main"] as () => void)();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  return { printed: printed.split("\n"), live };
}

/** The guard-from-data kernel: an opaque bool from an array element, a
 * constant-trip strided accumulation where the guard selects the op. */
const guardKernel = (trip: number, truthy: boolean, step: number): string => `fn main() -> i32 {
  let flags = Array.new(2, ${truthy ? 1 : 0});
  let mode = flags.get(0) == 1;
  let mut acc: i64 = 0;
  let mut i = 0;
  while i < ${trip} {
    if mode {
      acc += (i * 7) as i64;
    } else {
      acc -= (i * 5) as i64;
    }
    i += ${step};
  }
  println("\${acc}");
  0
}`;

describe("unswitch: the rewrite fires", () => {
  it("a guard from data unswitches into two specialized copies (both guard values exact)", async () => {
    for (const [truthy, expected] of [[true, "196"], [false, "-140"]] as const) {
      const { printed, live } = await runMain(guardKernel(8, truthy, 1));
      assert.equal(live, 0, "leaked objects");
      assert.equal(printed[0], expected);
    }
    // WHITE-BOX PIN: the one guard loop is now two — the specialized pair —
    // with no branch left inside either body.
    const checked = compile(guardKernel(8, true, 1), { path: "test-unswitch-fires.rho" });
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    assert.ok(checked.ir);
    assert.equal(whileCount(checked.ir), 2);
  });

  it("a pure comparison chain hoists (if wide > 0 over an opaque i64)", async () => {
    const src = `fn main() -> i32 {
  let flags = Array.new(1, 3);
  let wide = flags.get(0) as i64 * 1000000;
  let mut acc: i64 = 0;
  let mut i = 0;
  while i < 10 {
    if wide > 0 {
      acc += 2;
    } else {
      acc -= 3;
    }
    i += 1;
  }
  println("\${acc}");
  0
}`;
    const { printed, live } = await runMain(src);
    assert.equal(live, 0, "leaked objects");
    assert.equal(printed[0], "20");
    const checked = compile(src, { path: "test-unswitch-chain.rho" });
    assert.ok(checked.ir);
    // WHITE-BOX PIN: the pair fired and each copy's thin trip-10 body then
    // full-unrolled under the counting unroll (the substrate composition:
    // the unswitch slot runs before the vectorizer and the unroll slot
    // after it) — no `while` survives anywhere, and the hoisted guard is
    // one of main's two top-level `if`s beside the fill's trap guard.
    assert.equal(whileCount(checked.ir), 0, "the copies straight-lined");
    assert.equal(topLevelIfCount(checked.ir), 2, "the hoisted branch sits beside the trap guard");
  });

  it("both arms' checksums match a hand-rolled model at the negative guard", async () => {
    // trip 8, guard false: acc = -(0+5+10+...+35) = -140 — the else copy ran
    // the whole interval and the exit state is exact.
    const { printed, live } = await runMain(guardKernel(8, false, 1));
    assert.equal(live, 0, "leaked objects");
    assert.equal(printed[0], "-140");
  });
});

describe("unswitch: the trip law", () => {
  it("trip 1 refuses (the branch is cheaper than the copy)", async () => {
    const checked = compile(guardKernel(1, true, 1), { path: "test-unswitch-trip1.rho" });
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    assert.ok(checked.ir);
    assert.equal(whileCount(checked.ir), 1, "one iteration: the loop keeps its branch");
    const { printed, live } = await runMain(guardKernel(1, true, 1));
    assert.equal(live, 0, "leaked objects");
    assert.equal(printed[0], "0");
  });

  it("trip 2 is the firing boundary", async () => {
    const checked = compile(guardKernel(2, true, 1), { path: "test-unswitch-trip2.rho" });
    assert.ok(checked.ir);
    // The pair fires at trip 2 (trip 1 refuses above); each copy's thin
    // 2-trip body then full-unrolls under the counting unroll — the same
    // substrate composition the chain pin names — so no `while` survives
    // and the hoisted guard is the second top-level `if`.
    assert.equal(whileCount(checked.ir), 0, "the pair fired and straight-lined");
    assert.equal(topLevelIfCount(checked.ir), 2, "the hoisted branch sits beside the trap guard");
    const { printed, live } = await runMain(guardKernel(2, true, 1));
    assert.equal(live, 0, "leaked objects");
    // 0*7 + 1*7 = 7
    assert.equal(printed[0], "7");
  });

  it("a runtime bound cannot prove its dominant trip and refuses", async () => {
    const src = `fn kernel(mode: bool, n: i32) -> i64 {
  let mut acc: i64 = 0;
  let mut i = 0;
  while i < n {
    if mode {
      acc += 1;
    } else {
      acc -= 1;
    }
    i += 1;
  }
  acc
}
fn main() -> i32 {
  println("\${kernel(true, 5)}");
  println("\${kernel(false, 0)}");
  0
}`;
    const checked = compile(src, { path: "test-unswitch-runtime.rho" });
    assert.ok(checked.ir);
    // The pin is per-function: the kernel's own loop keeps its branch — its
    // bound is a runtime parameter. (main's inlined copies see the call
    // arguments' constants and follow THEIR law; the trip-0 copy refuses.)
    const kernelFn = checked.ir.funcs.find((f) => f.name === "kernel")!;
    let kernelWhiles = 0;
    const walk = (instrs: IrInstr[]): void => {
      for (const ins of instrs) {
        if (ins.k === "while") {
          kernelWhiles += 1;
          walk(ins.condInstrs);
          walk(ins.body);
        } else if (ins.k === "if") {
          walk(ins.then);
          walk(ins.else);
        } else if (ins.k === "blockScope") walk(ins.body);
      }
    };
    walk(kernelFn.body);
    assert.equal(kernelWhiles, 1, "runtime bound: no unswitch");
    const { printed, live } = await runMain(src);
    assert.equal(live, 0, "leaked objects");
    assert.deepEqual(printed.slice(0, 2), ["5", "0"]);
  });
});

describe("unswitch: the invariance and chain-trap refusals", () => {
  it("a guard the loop rewrites refuses", async () => {
    const src = `fn main() -> i32 {
  let mut acc: i64 = 0;
  let mut mode = true;
  let mut i = 0;
  while i < 6 {
    if mode {
      acc += 1;
    } else {
      acc -= 1;
    }
    mode = i > 2;
    i += 1;
  }
  println("\${acc}");
  0
}`;
    const checked = compile(src, { path: "test-unswitch-variant.rho" });
    assert.ok(checked.ir);
    assert.equal(whileCount(checked.ir), 1, "the guard is variant: no unswitch");
    const { printed, live } = await runMain(src);
    assert.equal(live, 0, "leaked objects");
    // i = 0,1,2 take +1; mode flips before i = 3, so i = 3,4,5 take -1.
    assert.equal(printed[0], "0");
  });

  it("an integer division in the chain refuses, and a trip-0 loop over a zero divisor stays clean", async () => {
    // The hoisted chain would run the division even for a trip-0 loop,
    // where the original never executes it — the trap would move. The
    // refusal keeps it at its per-iteration site: the run below divides by
    // zero-in-data and must stay clean because the loop never runs.
    const src = `fn main() -> i32 {
  let flags = Array.new(2, 0);
  let z = flags.get(0) + 7;
  let d = flags.get(1);
  let mut acc: i64 = 0;
  let mut i = 0;
  while i < 0 {
    if z / d == 1 {
      acc += 1;
    } else {
      acc -= 1;
    }
    i += 1;
  }
  println("\${acc}");
  0
}`;
    const checked = compile(src, { path: "test-unswitch-divchain.rho" });
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    assert.ok(checked.ir);
    assert.equal(whileCount(checked.ir), 1, "a can-trap chain op refuses the hoist");
    const { printed, live } = await runMain(src);
    assert.equal(live, 0, "leaked objects");
    assert.equal(printed[0], "0");
  });
});

describe("unswitch: the trap law", () => {
  it("the untaken arm's out-of-bounds access never fires; the taken arm's fires exactly", async () => {
    const kernel = (truthy: boolean): string => `fn main() -> i32 {
  let flags = Array.new(2, ${truthy ? 1 : 0});
  let mode = flags.get(0) == 1;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < 4 {
    a.push(i * 10);
    i += 1;
  }
  let mut acc: i64 = 0;
  let mut k = 0;
  while k < 4 {
    if mode {
      acc += a.get(k) as i64;
    } else {
      acc += a.get(999) as i64;
    }
    k += 1;
  }
  println("\${acc}");
  0
}`;
    // guard true: the else copy (with the wild get) never enters.
    const ok = await runMain(kernel(true));
    assert.equal(ok.live, 0, "leaked objects");
    assert.equal(ok.printed[0], "60");
    // guard false: the wild get is the TAKEN arm and traps — the same trap
    // the original loop's arm would have hit, at the same per-iteration site.
    const result = compile(kernel(false));
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    assert.throws(() => (instance.exports["main"] as () => void)(), /out of bounds|unreachable|trap/i);
  });
});

describe("unswitch: heap values, nested flow and the debug stamps ride the copies", () => {
  it("string arms stay balanced and exact (the copies carry the moves)", async () => {
    const src = `fn main() -> i32 {
  let flags = Array.new(2, 1);
  let mode = flags.get(0) == 1;
  let mut msg = "";
  let mut i = 0;
  while i < 4 {
    if mode {
      msg = msg + "a";
    } else {
      msg = msg + "b";
    }
    i += 1;
  }
  println(msg);
  0
}`;
    const { printed, live } = await runMain(src);
    assert.equal(live, 0, "leaked objects");
    assert.equal(printed[0], "aaaa");
  });

  it("a nested loop inside an arm deep-clones into both copies", async () => {
    const src = `fn main() -> i32 {
  let flags = Array.new(2, 1);
  let mode = flags.get(0) == 1;
  let mut acc: i64 = 0;
  let mut i = 0;
  while i < 3 {
    if mode {
      let mut j = 0;
      while j < 4 {
        acc += j;
        j += 1;
      }
    } else {
      acc -= 100;
    }
    i += 1;
  }
  println("\${acc}");
  0
}`;
    const checked = compile(src, { path: "test-unswitch-nested.rho" });
    assert.ok(checked.ir);
    // Two specialized copies of the outer loop; the inner loop rides only
    // the copy whose taken arm holds it (the else copy carries no inner
    // loop): 2 outer + 1 inner = 3 whiles.
    assert.equal(whileCount(checked.ir), 3);
    const { printed, live } = await runMain(src);
    assert.equal(live, 0, "leaked objects");
    // (0+1+2+3) * 3 = 18
    assert.equal(printed[0], "18");
  });

  it("the debug build's step hook sees the taken arm only, trip times", async () => {
    const trip = 4;
    const src = `fn main() -> i32 {
  let flags = Array.new(2, 1);
  let mode = flags.get(0) == 1;
  let mut acc: i64 = 0;
  let mut i = 0;
  while i < ${trip} {
    if mode {
      acc += 1;
    } else {
      acc -= 1;
    }
    i += 1;
  }
  println("\${acc}");
  0
}`;
    const checked = compile(src, { build: { debug: "full" } });
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    assert.ok(checked.ir?.debugInfo, "the instrumented build carries its layout");
    // The two arm statements' spans: the then-arm's `acc += 1` sits before
    // the else-arm's `acc -= 1` in the source.
    const thenOffset = src.indexOf("acc += 1");
    const elseOffset = src.indexOf("acc -= 1");
    const steps = checked.ir.debugInfo.frames.flatMap((f) => f.steps);
    const thenStmt = new Set(steps.filter((s) => s.start === thenOffset).map((s) => s.stmt));
    const elseStmt = new Set(steps.filter((s) => s.start === elseOffset).map((s) => s.stmt));
    assert.equal(thenStmt.size, 1, "the then-arm statement is a stamped site");
    assert.equal(elseStmt.size, 1, "the else-arm statement is a stamped site");
    const seen = new Map<number, number>();
    const ran = await run(src, {
      build: { debug: "full" },
      debug: {
        step: (event) => {
          seen.set(event.stmt, (seen.get(event.stmt) ?? 0) + 1);
        },
      },
    });
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.stdout, "4\n");
    assert.equal(seen.get([...thenStmt][0]!), trip, "the taken arm's statement stepped once per iteration");
    assert.equal(seen.get([...elseStmt][0]!), undefined, "the untaken arm's statement never stepped");
  });
});

describe("unswitch: the size budget", () => {
  it("a body past the budget refuses rather than double", async () => {
    // MAX_BODY counts the whole body subtree; 24 accumulation statements
    // clear it by a wide margin, so the guard loop keeps its branch.
    const body = Array.from({ length: 24 }, (_, j) => `    acc = acc + i * ${j + 1};`).join("\n");
    const src = `fn main() -> i32 {
  let flags = Array.new(2, 1);
  let mode = flags.get(0) == 1;
  let mut acc: i64 = 0;
  let mut i = 0;
  while i < 6 {
    if mode {
${body}
    } else {
      acc -= 1;
    }
    i += 1;
  }
  println("\${acc}");
  0
}`;
    const checked = compile(src, { path: "test-unswitch-budget.rho" });
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    assert.ok(checked.ir);
    assert.equal(whileCount(checked.ir), 1, "an oversized body refuses the copy");
    const { printed, live } = await runMain(src);
    assert.equal(live, 0, "leaked objects");
    // Per iteration i contributes i * (1+...+24) = i * 300; i = 0..5 sums to 4500.
    assert.equal(printed[0], "4500");
  });
});
