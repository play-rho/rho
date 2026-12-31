import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, inlineFunctions, lowerModule } from "../src/index.js";
import { IrFunc, IrInstr, IrModule } from "../src/ir.js";

/**
 * Stack- and engine-limit safety pins for compiler passes whose inputs grow
 * with user program size. Two of the four defects this file pins threw real
 * engine errors on the pre-fix build; the comments record those observations
 * (machine: Apple Silicon mac, node v24, default stack) since a test cannot
 * always reproduce a crash and a fix in one commit.
 */

// A compiled module with a `main` imports `proc_exit` for its generated
// `_start` wrapper; these tests call `main` directly, so the shim never runs.
const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runMain(source: string, build?: { initialPages?: number }): Promise<{ value: number | bigint; liveObjects: number }> {
  const compiled = compile(source, build !== undefined ? { build } : undefined);
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  const { instance } = await WebAssembly.instantiate(compiled.wasm.slice(), IMPORTS);
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  return { value, liveObjects: live() };
}

/** Max nesting depth of if/while/blockScope lists, counted iteratively. */
function nestingDepth(body: IrInstr[]): number {
  let max = 0;
  const stack: { instrs: IrInstr[]; depth: number }[] = [{ instrs: body, depth: 0 }];
  while (stack.length > 0) {
    const frame = stack.pop()!;
    for (const instr of frame.instrs) {
      const depth = frame.depth + 1;
      if (depth > max) max = depth;
      if (instr.k === "if") {
        stack.push({ instrs: instr.then, depth }, { instrs: instr.else, depth });
      } else if (instr.k === "while") {
        stack.push({ instrs: instr.condInstrs, depth }, { instrs: instr.body, depth });
      } else if (instr.k === "blockScope") {
        stack.push({ instrs: instr.body, depth });
      }
    }
  }
  return max;
}

/** Every remaining `call` targeting `name`, counted iteratively. */
function countCalls(body: IrInstr[], name: string): number {
  let n = 0;
  const stack: IrInstr[][] = [body];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      if (instr.k === "call" && instr.func === name) n++;
      if (instr.k === "if") stack.push(instr.then, instr.else);
      else if (instr.k === "while") stack.push(instr.condInstrs, instr.body);
      else if (instr.k === "blockScope") stack.push(instr.body);
    }
  }
  return n;
}

describe("inline: deep instruction trees", () => {
  it("rewrites a call site at the bottom of a 60000-deep nesting without overflowing", async () => {
    // transformList must not recurse one JS frame per nesting level: lowered
    // match arms nest one `if` per arm, so the recursion depth grows with the
    // arm count and overflows past ~8000 nested ifs (a 10000-arm match throws
    // RangeError: Maximum call stack size exceeded with frames of
    // transformList). rc.ts's RcInserter.walk and the emitter's emitList hold
    // the same bound for the same reason. The other passes that bound how
    // deep a SOURCE program may nest (the checker's visitors and
    // bounds-check elision) have their own limits, so this test builds the
    // deep IR directly and exercises inlineFunctions in isolation, where
    // the inliner's own stack safety is the only thing under test.
    const checked = check(`
      fn helper(a: i32) -> i32 { return a + 1; }
      fn main() -> i32 { return helper(41); }
    `);
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    const module: IrModule = lowerModule(checked);
    const main = module.funcs.find((f: IrFunc) => f.name === "main")!;
    assert.ok(main, "main must lower");
    const cond = main.locals.find((l) => l.wasm === "i32")!;

    // Wrap main's body 60000 levels deep, cycling all three nested-list
    // instruction kinds so every frame/job kind of the walk runs at depth.
    let body = main.body;
    for (let i = 0; i < 60000; i++) {
      const kind = i % 3;
      if (kind === 0) {
        body = [{ k: "blockScope", body }];
      } else if (kind === 1) {
        body = [{ k: "if", cond: cond.index, then: body, else: [] }];
      } else {
        body = [{ k: "while", condInstrs: [], cond: cond.index, body }];
      }
    }
    const wrapped = body;
    const preDepth = nestingDepth(wrapped);
    assert.ok(preDepth >= 60000, `test setup: wrapping must reach depth 60000, got ${preDepth}`);

    main.body = wrapped;
    const result = inlineFunctions(module);
    assert.equal(result.sites, 1, "the helper call site must inline");
    assert.equal(countCalls(main.body, "helper"), 0, "no call to helper may survive");
    const postDepth = nestingDepth(main.body);
    assert.ok(
      postDepth >= 60000,
      `inlining must preserve the nesting depth, got ${postDepth}`,
    );
  });
});

describe("lowerer: string pool", () => {
  it("compiles and runs a 200KB string literal", async () => {
    // addString must not append a literal's bytes with one spread call:
    // `poolBytes.push(...immortal)` passes every byte as a call
    // argument, and V8 throws once the argument frame exceeds the machine
    // stack (a 200KB literal threw `RangeError: Maximum call stack size
    // exceeded`, 1MB/5MB the same). The chunked copy keeps every push
    // call's argument count bounded regardless of literal size.
    const len = 200_000;
    // The static pool rides the data segment, which must fit the INITIAL
    // linear memory to load. Default builds auto-fit the initial pages to the
    // pool (see EmitOptions.initialPages), so no explicit reservation is
    // needed here any more — this run doubles as the auto-fit pin: the static
    // data ends at byte 204128, which needs 4 pages the default 1-page build
    // does not have, and the module still instantiates and runs.
    const { value, liveObjects } = await runMain(
      `
      fn main() -> i32 {
        let s = "${"x".repeat(len)}";
        s.len()
      }
      `,
    );
    assert.equal(value, len);
    assert.equal(liveObjects, 0);
  });
});

describe("bounds elision: deep match trees", () => {
  // Lowered match arms nest one `if` per arm, so the elision walk's input
  // depth grows with the arm count. Its recursive visit overflowed the
  // compiler stack past ~6500 arms (measured by bisection on the pre-fix
  // build, this machine, node v24: 6500 arms compiled, 6600 threw
  // `RangeError: Maximum call stack size exceeded` with visit frames; for a
  // qualifying loop the nested `scan` overflowed first; 2026-12-13). The
  // explicit-stack walk below (the rc.ts WalkFrame pattern, with the
  // visibility chain as linked nodes instead of copied arrays) compiles
  // 20000 arms — 3x the old ceiling — and keeps going until a different,
  // non-recursive limit: rc.ts's per-function writer Map passes 800000 arms
  // and hits V8's Map capacity near 860000. The tests pin 20000, deep enough
  // to prove the recursion is gone, small enough to keep the feedback loop
  // short.

  /** A match with `arms` literal arms, every 100th reading the loop counter. */
  function loopMatchSource(arms: number): string {
    let src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(7);
  let mut t = 0;
  let x = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    t += match x {
`;
    for (let k = 0; k < arms; k++) {
      src += `      ${k} => ${k % 100 === 0 ? "a.get(i)" : "t"},\n`;
    }
    src += `      _ => 0,
    };
    i += 1;
  }
  t
}
`;
    return src;
  }

  it("compiles a 20000-arm match inside a counting loop past every walker", () => {
    // The 20000-arm shape (~220k lowered instructions) now sits INSIDE the
    // substrate's per-function budget (oir/cap.ts raised it to 262144, the
    // construction's measured-linear edge — lab/results/capsmooth-ab-2026-12-31.json
    // holds the ladder both faces), so the layer runs on it proportionally
    // instead of declining at the old cliff: the conversion builds, the
    // in-place passes (unroll, hoist, strength) judge, and the elision's
    // wholesale ADOPTION then declines by name — the function's legalized
    // SSA table scales with the body and crosses the inliner's locals
    // ceiling (substrate-locals-ceiling, bounds.ts's adoption gate), so
    // the function keeps its checked accesses and its original table.
    // What this pin proves is the DEPTH face: the compile survives a
    // 20000-deep nested chain through the lowerer, the conversion
    // attempts, RC insertion and the emitter, balances — and the decline
    // that keeps the checks is still named in the census (the valve moved
    // from the size cap to the constraint that actually binds here; the
    // elision proof at depth rides the 7000-arm pin below, whose shape the
    // substrate constructs and whose adoption lands).
    const source = loopMatchSource(20000);
    const result = compile(source);
    assert.equal(
      result.ok,
      true,
      `compile failed:\n${result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    const main = result.ir!.funcs.find((f) => f.name === "main")!;
    // The lowered chain really is one `if` per arm: the tree compile() just
    // survived is at least 20000 lists deep.
    assert.ok(nestingDepth(main.body) >= 20000, "the match must lower to a 20000-deep chain");
    // The elision's decline is named, not silent: the adoption gate refused
    // the wholesale table replacement (the body's SSA table is past the
    // locals ceiling) and the function keeps its checks.
    assert.equal(
      result.bailCensus?.["oir-bounds"]?.bailReasons?.["substrate-locals-ceiling"],
      1,
      `the over-ceiling body's elision decline must be named in the census, got ${JSON.stringify(result.bailCensus?.["oir-bounds"])}`,
    );
  });

  it("the structured-SSA conversion survives a 7000-arm match and keeps the elision", () => {
    // The OIR surface runs the same corpus through the construction's own
    // explicit-stack walks (form.ts's frame machine): every modeled kind
    // lifts, the deep if-chain materializes through the legalization, and
    // the loop rewrites run on the legalized spelling — the bounds elision
    // renames the same 100 deep gets (the matchers read the legalized
    // spelling now). 7000 arms: past the pre-fix ceiling the recursive
    // visit threw at (6500), proving the OIR walks' iteration the same way
    // the legacy pins prove theirs. This pin was the file's residual wall
    // while the seal re-recorded ENV_DELETED markers for fork-absent dead
    // slots (each join's delta carried the earlier joins' growing resolved
    // chunks, ~n^1.9 in the arm count, OOM at the 8192 heap on the 20000
    // pins); the marker-drop cure landed, the compile went linear in the
    // arms (lab/results/soakmem-seal-markers.json holds the sweep), and
    // the 20000 pins above now run on the same law this pin spells.
    const source = loopMatchSource(7000);
    const result = compile(source);
    assert.equal(
      result.ok,
      true,
      `compile failed:\n${result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    const main = result.ir!.funcs.find((f) => f.name === "main")!;
    assert.equal(countCalls(main.body, "rho_array_get_unchecked_b"), 70, "every deep get elided on the legalized spelling");
    assert.equal(countCalls(main.body, "rho_array_get"), 0, "no checked get left");
  });

  it("compiles a 20000-arm match inside a build-law loop past every walker", () => {
    // The interval analysis's own walks (recognition, the site scan, the
    // knowledge scan) are iterative like the outer walk, and this shape
    // now rides INSIDE the substrate's per-function budget (oir/cap.ts,
    // 262144 — the capmove lane's measured raise), where the layer runs
    // proportionally and the elision's wholesale adoption declines by name
    // (substrate-locals-ceiling — the body's SSA table crosses the
    // inliner's locals ceiling; the function keeps its checks). The depth
    // proof (the compile survives the 20000-deep chain) is the pin's own;
    // the interval-path rename proof rides the shapes the substrate
    // constructs AND adopts (the counting-loop pin's family in
    // bounds.test.ts, the 7000-arm pin above).
    const arms = 20000;
    let src = `fn main() -> i32 {
  let n = 100;
  let mut a: Array[i32] = Array.new();
  let mut i2 = 0;
  while i2 < n {
    a.push(i2);
    i2 += 1;
  }
  let mut t = 0;
  let x = 0;
  let mut i = 0;
  while i < n {
    t += match x {
`;
    for (let k = 0; k < arms; k++) {
      src += `      ${k} => ${k % 100 === 0 ? "a.get(i)" : "t"},\n`;
    }
    src += `      _ => 0,
    };
    i += 1;
  }
  t
}
`;
    const result = compile(src);
    assert.equal(result.ok, true, result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; "));
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    const main = result.ir!.funcs.find((f) => f.name === "main")!;
    assert.ok(nestingDepth(main.body) >= 20000, "the match must lower to a 20000-deep chain");
    assert.equal(
      result.bailCensus?.["oir-bounds"]?.bailReasons?.["substrate-locals-ceiling"],
      1,
      `the over-ceiling body's elision decline must be named in the census, got ${JSON.stringify(result.bailCensus?.["oir-bounds"])}`,
    );
  });

  it("a module whose 20000-arm match is dead code compiles, runs and leaks nothing", async () => {
    // A live 20k-arm function carries ~180k locals (9 per arm) — past every
    // engine's 50k per-function validation cap, so no amount of compiler-side
    // stack safety can make main itself instantiate at this depth. The run
    // therefore puts the deep match in a helper main never calls: every pass
    // (lower, inline, the bounds walk, RC) still walks it — the pre-fix build
    // threw RangeError here too — and the emitter's reachability drops it, so
    // the emitted module is main-sized and instantiates cleanly. That the
    // module instantiates at all is the proof the deep function left the code
    // section.
    let deep = `fn deep(a: Array[i32], i: i32) -> i32 {
  match i {
`;
    for (let k = 0; k < 20000; k++) deep += `    ${k} => a.get(i),\n`;
    deep += `    _ => 0,
  }
}
`;
    const { value, liveObjects } = await runMain(
      `${deep}
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(7);
        a.get(0)
      }
      `,
    );
    assert.equal(value, 7);
    assert.equal(liveObjects, 0);
  });
});

describe("checker: duplicate struct fields keep first-occurrence matching", () => {
  // A struct declaration with two fields of one name is an error, but the
  // compiler recovers and lays the def out with BOTH fields; every field
  // lookup by name must keep matching the FIRST declaration (the pre-memo
  // code scanned the array with `find`/`some`, which return the first hit,
  // and the lazy name->index memo deliberately stores the first occurrence
  // for the same reason).
  it("a literal field unifies against the first declared duplicate", () => {
    const res = check(`
      struct D { v: i32, v: string }
      fn main() -> i32 {
        let d = D { v: 5 };
        d.v
      }
    `);
    const messages = res.diagnostics.map((d) => d.message);
    assert.ok(
      messages.includes("duplicate field 'v' in struct 'D'"),
      `expected the declaration duplicate error, got: ${JSON.stringify(messages)}`,
    );
    assert.equal(
      messages.length,
      1,
      `the literal's 'v' must bind to the first (i32) field with no further errors, got: ${JSON.stringify(messages)}`,
    );
  });

  it("a literal field of the wrong type reports the first duplicate's type", () => {
    const res = check(`
      struct D { v: i32, v: string }
      fn main() -> i32 {
        let d = D { v: "x" };
        0
      }
    `);
    const messages = res.diagnostics.map((d) => d.message);
    assert.ok(
      messages.includes("duplicate field 'v' in struct 'D'"),
      `expected the declaration duplicate error, got: ${JSON.stringify(messages)}`,
    );
    assert.ok(
      messages.some((m) => m.includes("field 'v'") && m.includes("expected 'i32'")),
      `expected a unify error against the first field's i32, got: ${JSON.stringify(messages)}`,
    );
  });

  it("a generic literal's inference reads the first declared duplicate", () => {
    const res = check(`
      struct G[T] { f: T, f: T }
      fn main() -> i32 {
        let g = G { f: 7 };
        g.f
      }
    `);
    const messages = res.diagnostics.map((d) => d.message);
    assert.ok(
      messages.includes("duplicate field 'f' in struct 'G'"),
      `expected the declaration duplicate error, got: ${JSON.stringify(messages)}`,
    );
    assert.equal(
      messages.length,
      1,
      `inference must bind T from the first field (i32) with no further errors, got: ${JSON.stringify(messages)}`,
    );
  });
});
