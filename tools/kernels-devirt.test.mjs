import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { diskResolver, stdScopes } from "./import-resolver.mjs";

/**
 * The known-callback pin over the real kernels library: the wrapper-chain
 * and known-closure shapes must show direct inlined operations in IR — no
 * indirect call anywhere the executed chain runs — and this file holds the
 * numeric stack's own surface (`@rho-libs/kernels`'s vector module, the
 * `map`/`zipMap` pair the acceptance names) to it through the real
 * pipeline, the same compile the kernels suites ride.
 *
 * Three laws hold on this tree (probes re-measured 2026-12-31, one M-series
 * machine, the default pipeline at its default level, the inliner's
 * `INLINE_BODY_BUDGET` at 40 taken at pass entry):
 *
 *  - the `map` wrapper chain folds ALL THE WAY into the caller:
 *    `vector.map(a, closure)` flattens the wrapper (its IR body fits the
 *    inliner's per-callee budget) and the core itself flattens beside it —
 *    `vector.mapInto`'s own entry body fits the raised budget, so main
 *    spells the core's element walk and its f64x2 window directly and the
 *    interprocedural devirtualizer has no site left to clone (no
 *    reachable `vector.mapInto`, no `mapInto$d` clone, no `callIndirect`);
 *  - a one-hop call of either core (`vector.mapInto`/`vector.zipMapInto`)
 *    with a known fn folds the same way — the construction meets the
 *    dispatch in the caller's own frame;
 *  - THE GAP: the `zipMap` wrapper chain does not fold. `vector.zipMap`'s
 *    IR body is 65 instructions against the inliner's `INLINE_BODY_BUDGET`
 *    of 40 (`packages/compiler/src/inline.ts`), so the wrapper never
 *    flattens into the caller; the closure construction stays in main's
 *    frame and the dispatching loop in `vector.zipMapInto`'s, and the
 *    interprocedural devirtualizer clones exactly one call site per run —
 *    it does not cascade clone-seeded facts through an un-inlined wrapper.
 *    A known callback through `vector.zipMap` keeps one `callIndirect` per
 *    element. The behavior is exact (the runs below answer the scalar
 *    oracle's sums) and the dispatch is dynamic. The cure's own shapes —
 *    a budget the measured A/B names, or clone-seed cascading in the
 *    devirtualizer — belong to the optimizer's measured A/B law, not to
 *    this pin: the pin freezes today's state so the day either lands, the
 *    change reds here and the gap record moves with it.
 */

const resolveImport = diskResolver();

/** The walk the tax pins spell: every `callIndirect` over every function
 * reachable from `main` — the executed code's law (an unreachable walk
 * body's residual indirect call is dead code the emitter may keep). */
function reachableIndirectCalls(ir) {
  const byName = new Map(ir.funcs.map((f) => [f.name, f]));
  const seen = new Set(["main"]);
  const queue = ["main"];
  let indirect = 0;
  const carriers = new Set();
  const walk = (list) => {
    for (const instr of list) {
      if (instr.k === "callIndirect") {
        indirect += 1;
      }
      if (instr.k === "call" && !seen.has(instr.func)) {
        seen.add(instr.func);
        queue.push(instr.func);
      }
      if (instr.k === "if") walk(instr.then), walk(instr.else ?? []);
      else if (instr.k === "while") walk(instr.condInstrs), walk(instr.body);
      else if (instr.k === "switch") for (const c of instr.cases) walk(c.body), walk(instr.fallback);
      else if (instr.k === "blockScope") walk(instr.body);
    }
  };
  while (queue.length > 0) {
    const fn = byName.get(queue.pop());
    if (fn === undefined) continue;
    const before = indirect;
    walk(fn.body);
    if (indirect > before) carriers.add(fn.name);
  }
  return { indirect, carriers: [...carriers], reachable: seen };
}

async function compileDriver(source) {
  const compiled = compileProject(source, {
    resolve: resolveImport,
    scopes: stdScopes(),
  });
  const result = compiled.result;
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics.map((d) => `${d.code}: ${d.message}`))}`);
  assert.equal(result.rcVerify?.ok, true, "the shipped balance verifier holds");
  return result;
}

async function runMain(result, expected) {
  const out = { text: "" };
  const instance = await instantiateRho(result.wasm.slice(), (chunk) => {
    out.text += chunk;
  });
  assert.equal(instance.exports.main(), 0);
  assert.equal(out.text.trim(), expected, "the run answers the scalar oracle's sum");
  assert.equal(instance.exports.__rho_live_objects(), 0, "the run leaks nothing");
}

describe("kernels-devirt: the known-callback shapes show direct operations in IR", () => {
  it("the map wrapper chain folds — no indirect call in the executed chain", async () => {
    const result = await compileDriver(`
import "kernels/vector";

fn main() -> i32 {
  let a: Array[f64] = Array.new(8, 1.5);
  let mapped = vector.map(a, fn(x: f64) -> f64 { x * 2.0 });
  let mut s: f64 = 0.0;
  let mut i = 0;
  while i < 8 {
    s = s + mapped[i];
    i += 1;
  }
  print(s);
  0
}
`);
    const census = reachableIndirectCalls(result.ir);
    assert.equal(
      census.indirect,
      0,
      `every function reachable from main spells the callback's operations directly (the indirect carriers were: ${JSON.stringify(census.carriers)})`,
    );
    // The raised body budget flattens the whole chain into main: the
    // wrapper and the core both splice (the core's entry body fits
    // INLINE_BODY_BUDGET), so main spells the core's element walk and its
    // f64x2 window directly — the devirtualizer has no site left to clone.
    const mainFn = result.ir.funcs.find((f) => f.name === "main" || f.name.endsWith(".main"));
    const mainCalls = [];
    const collect = (list) => {
      for (const instr of list) {
        if (instr.k === "call") mainCalls.push(instr.func);
        if (instr.k === "if") collect(instr.then), collect(instr.else ?? []);
        else if (instr.k === "while") collect(instr.condInstrs), collect(instr.body);
        else if (instr.k === "blockScope") collect(instr.body);
      }
    };
    collect(mainFn.body);
    assert.ok(
      mainCalls.includes("rho_array_set8f_unchecked_b") && mainCalls.includes("rho_array_get8f_unchecked_b"),
      `main spells the map core's element walk directly (main's calls were: ${JSON.stringify(mainCalls)})`,
    );
    assert.ok(
      !census.reachable.has("vector.mapInto") && ![...census.reachable].some((n) => n.startsWith("vector.mapInto$d")),
      "the generic walk is dead and no devirt-clone spelling executes — the whole chain flattened into the caller",
    );
    await runMain(result, "24.0");
  });

  it("a one-hop call of either core with a known fn folds", async () => {
    const result = await compileDriver(`
import "kernels/vector";

fn addPair(x: f64, y: f64) -> f64 {
  return x + y;
}

fn dbl(x: f64) -> f64 {
  return x * 2.0;
}

fn main() -> i32 {
  let a: Array[f64] = Array.new(8, 1.5);
  let b: Array[f64] = Array.new(8, 2.5);
  let out: Array[f64] = Array.new(8, 0.0);
  let o2: Array[f64] = Array.new(8, 0.0);
  match vector.zipMapInto(out, a, b, addPair) {
    Ok(_) => {}
    Err(_) => { return 1; }
  }
  vector.mapInto(o2, a, dbl);
  let mut s: f64 = 0.0;
  let mut i = 0;
  while i < 8 {
    s = s + out[i] + o2[i];
    i += 1;
  }
  print(s);
  0
}
`);
    const census = reachableIndirectCalls(result.ir);
    assert.equal(
      census.indirect,
      0,
      `the one-hop chains fold (the indirect carriers were: ${JSON.stringify(census.carriers)})`,
    );
    await runMain(result, "56.0");
  });

  it("the zipMap wrapper chain keeps its dynamic dispatch — today's state, pinned", async () => {
    const result = await compileDriver(`
import "kernels/vector";

fn addPair(x: f64, y: f64) -> f64 {
  return x + y;
}

fn main() -> i32 {
  let a: Array[f64] = Array.new(8, 1.5);
  let b: Array[f64] = Array.new(8, 2.5);
  let mut s: f64 = 0.0;
  match vector.zipMap(a, b, addPair) {
    Ok(z) => {
      let mut i = 0;
      while i < 8 {
        s = s + z[i];
        i += 1;
      }
    }
    Err(_) => { s = 0.0 - 1.0; }
  }
  print(s);
  0
}
`);
    const census = reachableIndirectCalls(result.ir);
    assert.ok(census.reachable.has("vector.zipMap"), "the 65-instruction wrapper never flattens into the caller");
    assert.deepEqual(
      census.carriers,
      ["vector.zipMapInto"],
      "the generic core keeps exactly the one indirect call in its loop — the closure construction and the dispatch never share a frame",
    );
    assert.equal(census.indirect, 1, "one dynamic dispatch per element is the gap's shape");
    assert.ok(
      ![...census.reachable].some((name) => name.includes("$d")),
      "no clone exists for the chain: the devirtualizer's one-level cloning does not cascade through the un-inlined wrapper",
    );
    // The behavior is exact — the dispatch is the only tax.
    await runMain(result, "32.0");
  });
});
