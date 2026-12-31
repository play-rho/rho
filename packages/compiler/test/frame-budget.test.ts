import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * The frame budget's two faces, pinned end to end:
 *
 * - The checker's per-array width law (E0220, `FIXED_ARRAY_MAX_ELEMENTS` —
 *   8192 laid-out elements): a fixed array is an inline group, one declared
 *   wasm local per element per copy, and the plain `[0i32; N]` literal
 *   spelling lowers its array into three group locals (the binding, the
 *   literal's init temp, the move temp — `[0i32; 30000]` measured 90002
 *   declared slots in `main`). The engines cap one function at 50000
 *   declared locals (V8 instantiates exactly 50000 and refuses 50001 with
 *   `local count too large`; the empirical cliff for the plain spelling is
 *   N=16666, exactly 3N+2 = 50000), so a huge array used to compile green
 *   and die at the engine's own validation with no rho diagnostic, no span
 *   and no cure. The law refuses it at the spelling instead, naming the
 *   heap cures.
 * - The lowering's function frame budget (E0400, `INLINE_LOCALS_CEILING` —
 *   45000 declared slots): the class's backstop. The checker's law bounds
 *   each array; several lawful arrays in one frame (or a copy chain over
 *   one) sum past the budget the same way — three 8000-element arrays
 *   measure 72008 slots. The ceiling sits under the engine cliff by the
 *   5000-slot headroom the later passes' bounded additions reserve (the
 *   same product law the inliner's splice gate enforces on its own
 *   growth), so a frame past it refuses at compile time with the span and
 *   the cure instead of dying at the engine's validation. Two 7000-element
 *   arrays (42005 slots) still fit; the boundary between them is the law.
 *
 * The degradation alternative was weighed and refused: a fixed array is a
 * VALUE type (member-wise copies, no allocation identity, E0220's own law
 * keeps it out of every heap carrier), so a silent rewrite onto a heap
 * `Array` would flip semantics under aliasing and drop a silent ~10x
 * per-copy performance cliff on bulk data. The named refusal keeps the
 * choice at the spelling.
 */

function errorsOf(source: string): { code: string; message: string; start: number; end: number }[] {
  return check(source)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message, start: d.start, end: d.end }));
}

async function run(source: string): Promise<{ ret: unknown; liveObjects: number }> {
  const compiled = compile(source, { path: "frame-budget.rho" });
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  const instance = await instantiateRho(compiled.wasm.slice(), () => {});
  const ret = (instance.exports.main as () => unknown)();
  const liveObjects = (instance.exports["__rho_live_objects"] as () => number)();
  return { ret, liveObjects };
}

describe("the fixed array's width law (E0220)", () => {
  it("a 30000-element repeat literal refuses with the exact message and span", () => {
    const src = `fn main() -> i32 { let a = [0i32; 30000]; return a[0]; }`;
    const errs = errorsOf(src);
    assert.equal(errs.length, 1, JSON.stringify(errs));
    assert.equal(errs[0]!.code, "E0220");
    assert.equal(
      errs[0]!.message,
      `'[i32; 30000]' is refused: a fixed array holds at most 8192 laid-out elements — the array is an inline group of wasm locals (one slot per element per copy) and the engines cap a function at 50000 declared locals; build bulk data on the heap with 'Array.new(30000, v)' or 'Bytes', or spell smaller fixed arrays`,
    );
    // The span is the offending literal itself.
    assert.equal(errs[0]!.start, src.indexOf("[0i32; 30000]"));
    assert.equal(errs[0]!.end, errs[0]!.start + "[0i32; 30000]".length);
  });

  it("an annotated huge array refuses at the type slot and the literal (the family's two-voice law)", () => {
    // The typed-zero refusal established the family's shape: each offending
    // spelling (the written type, the literal) names itself once.
    const src = `fn main() -> i32 { let a: [i32; 30000] = [0; 30000]; return a[0]; }`;
    const errs = errorsOf(src);
    assert.equal(errs.length, 2, JSON.stringify(errs));
    assert.ok(errs.every((e) => e.code === "E0220"));
    assert.equal(src.slice(errs[0]!.start, errs[0]!.end), "[i32; 30000]");
    assert.equal(src.slice(errs[1]!.start, errs[1]!.end), "[0; 30000]");
    // A signature's parameter type refuses the same way.
    const param = errorsOf(`fn f(a: [i32; 30000]) -> i32 { return a[0]; }\nfn main() -> i32 { return 0; }`);
    assert.equal(param.length, 1, JSON.stringify(param));
    assert.equal(param[0]!.code, "E0220");
  });

  it("the width law judges the laid-out total, so nested spellings cannot sneak through", () => {
    // 4096 x 3 = 12288 laid-out members: over the ceiling through a small
    // outer count.
    const nested = errorsOf(`fn main() -> i32 { let a = [[0i32; 4096]; 3]; return a[0][0]; }`);
    assert.equal(nested.length, 1, JSON.stringify(nested));
    assert.equal(nested[0]!.code, "E0220");
    assert.ok(nested[0]!.message.includes("'[[i32; 4096]; 3]' is refused"));
  });

  it("8193 elements refuse; the ceiling's edge compiles and runs exact", async () => {
    const over = errorsOf(`fn main() -> i32 { let a = [0i32; 8193]; return a[0]; }`);
    assert.equal(over.length, 1, JSON.stringify(over));
    assert.equal(over[0]!.code, "E0220");
    // 8192 laid-out elements: the plain spelling's three group locals cost
    // 24578 of the 45000-slot frame budget — legal, and the engine
    // instantiates it.
    const edge = await run(`fn main() -> i32 { let a = [0i32; 8192]; return a[8191]; }`);
    assert.equal(edge.ret, 0);
    assert.equal(edge.liveObjects, 0);
  });

  it("a 3000-element array compiles and runs leak-free", async () => {
    const ok = await run(
      `fn main() -> i32 { let a = [0i32; 3000]; let mut s = 0; for v in a { s += v; } return s / 1000; }`,
    );
    assert.equal(ok.ret, 0);
    assert.equal(ok.liveObjects, 0);
  });
});

describe("the function frame budget (E0400)", () => {
  // The registry's own repro: three lawful arrays whose frames sum to
  // 72008 declared slots — over the 45000-slot budget (and, for the
  // record, over the engines' 50000-local cliff too; the boundary cases
  // between the two ceilings pin below).
  const THREE = `fn main() -> i32 {\n  let a = [0i32; 8000];\n  let b = [0i32; 8000];\n  let c = [0i32; 8000];\n  return a[0] + b[0] + c[0];\n}`;

  it("three lawful 8000-element arrays refuse with the exact message and the fn-name span", async () => {
    const res = compile(THREE, { path: "frame-budget.rho" });
    assert.equal(res.ok, false);
    const errs = res.diagnostics.filter((d) => d.severity === "error");
    assert.equal(errs.length, 1, JSON.stringify(errs));
    assert.equal(errs[0]!.code, "E0400");
    assert.equal(
      errs[0]!.message,
      `function 'main' lowers to 72008 declared wasm locals, past the 45000-slot function frame budget — the engines cap one function at 50000 declared locals and the later passes' bounded additions reserve the gap, so a frame this wide refuses at compile time: a fixed array's elements ride the frame as one wasm local per element per copy — build bulk data on the heap with 'Array.new' (or 'Bytes'), or split the function`,
    );
    // The span is the offending declaration's name.
    assert.equal(errs[0]!.start, THREE.indexOf("main"));
    assert.equal(errs[0]!.end, errs[0]!.start + "main".length);
  });

  it("a copy chain over one lawful array refuses the same way", () => {
    // Each copy binding adds its own N slots: a(1) + the literal's two
    // temps + b + c measure 56002.
    const res = compile(
      `fn main() -> i32 { let a = [0i32; 8000]; let b = a; let c = b; return c[0]; }`,
      { path: "frame-budget.rho" },
    );
    assert.equal(res.ok, false);
    const errs = res.diagnostics.filter((d) => d.code === "E0400");
    assert.equal(errs.length, 1, JSON.stringify(res.diagnostics));
    assert.ok(errs[0]!.message.includes("lowers to 56002 declared wasm locals"));
  });

  it("two lawful 7000-element arrays fit the budget and run leak-free", async () => {
    // 6 group locals x 7000 + small temps = 42005 slots — under the
    // 45000 budget with the later passes' headroom intact.
    const ok = await run(
      `fn main() -> i32 {\n  let a = [0i32; 7000];\n  let b = [0i32; 7000];\n  return (a[0] + b[0]) / 10;\n}`,
    );
    assert.equal(ok.ret, 0);
    assert.equal(ok.liveObjects, 0);
  });

  it("the refusal's cure runs: the heap twin carries 30000 elements", async () => {
    const ok = await run(
      `fn main() -> i32 { let a = Array.new(30000, 0i32); let mut s = 0; for v in a { s += v; } return s / 30000; }`,
    );
    assert.equal(ok.ret, 0);
    assert.equal(ok.liveObjects, 0);
  });
});
