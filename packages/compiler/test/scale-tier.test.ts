import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { run } from "../src/index.js";

/**
 * The fast suite's standing scale tier: whole programs at sizes the everyday
 * corpus never reaches, compiled AND run end to end through the in-process
 `run` helper, their computed results asserted in code. The soak-pinned
 * stack-safety file owns the survival shapes (tens of thousands of arms,
 * 60000-deep IR nesting); this tier sits an order below it on purpose —
 * a few seconds total — so every fast-suite run exercises the passes whose
 * recent rewrites (the rc bulk-drop walk, the emit plan reader, the IR
 * walkInstrs, the inlined-region continuation merge) previously had only
 * lab A/Bs and soak-size pins watching them: a deep lowered match over an
 * index expression, return paths climbing out of many nested heap-holding
 * scopes, and a module of hundreds of cross-calling functions.
 */

/** Compile, instantiate and run `source`; assert a clean run, return it. */
async function runClean(source: string, opts?: { opt?: "none" | "size" | "speed" }) {
  const ran = await run(source, opts);
  assert.equal(
    ran.ok,
    true,
    `the scale program must compile and run: ${ran.error ?? JSON.stringify(ran.diagnostics)}`,
  );
  const live = ran.instance!.exports["__rho_live_objects"] as () => number;
  assert.equal(live(), 0, "a completed scale program must leak nothing");
  return ran;
}

describe("scale tier: deep match over an index expression", () => {
  // 2500 live arms — a quarter of the soak tier's 20000 (which must sit in
  // dead code to instantiate) and comfortably under the engine's 50k
  // per-function local cap (~9 lowered locals per arm). The scrutinee is the
  // indexing sugar over an array, so the scrutinee's own read rides the deep
  // chain's entry, and a small loop drives a handful of chain walks at run
  // time.
  const ARMS = 2500;
  const WALKS = 40;

  function matchSource(arms: number): string {
    let src = `fn main() -> i32 {
  let xs = Array.new(${arms}, fn(i) => i * 3);
  let mut acc = 0;
  let mut i = 0;
  while i < ${WALKS} {
    acc += match xs[i] {
`;
    for (let k = 0; k < arms; k++) src += `      ${k} => ${k} - 7,\n`;
    src += `      _ => 0 - 1,
    };
    i += 1;
  }
  println(acc);
  acc
}
`;
    return src;
  }

  it("compiles, runs and computes a 2500-arm match over xs[i]", async () => {
    const ran = await runClean(matchSource(ARMS));
    // xs[i] = i * 3 < ARMS for every i in the loop, so every walk lands the
    // arm `i * 3` and the catch-all never fires.
    let expected = 0;
    for (let i = 0; i < WALKS; i++) expected += i * 3 - 7;
    assert.equal(ran.value, expected);
    assert.equal(ran.stdout, `${expected}\n`);
  });
});

describe("scale tier: return paths out of nested heap-holding scopes", () => {
  // 40 nested scopes, each holding a string: the innermost `return` climbs
  // out of all of them at once, so the RC pass must lay one bulk drop path
  // releasing every enclosing scope's heap local — the shape the rc
  // bulk-drop walk rewrote. main calls the deep returner and the shallow
  // fall-through so both exits of the ladder run.
  const DEPTH = 40;

  function nestingSource(depth: number): string {
    let src = `fn dive(n: i32) -> i32 {\n  let s0 = "level0";\n`;
    let indent = "  ";
    let close = "";
    for (let d = 1; d <= depth; d++) {
      indent += "  ";
      src += `${indent.slice(2)}if n >= ${d} {\n`;
      src += `${indent}let s${d} = "level${d}";\n`;
      close += `${indent.slice(2, -2)}}\n`;
    }
    src += `${indent}return s${depth}.len() + n;\n`;
    src += close;
    src += `  return s0.len();\n}\n\n`;
    src += `fn main() -> i32 {\n  println(dive(${depth}));\n  dive(${depth}) + dive(1)\n}\n`;
    return src;
  }

  it("compiles, runs and returns through 40 nested string scopes", async () => {
    const ran = await runClean(nestingSource(DEPTH));
    // dive(40): "level40" is 7 bytes, + 40 → 47; dive(1): "level1" is 6
    // bytes → 6. The sum rides past the println'd dive(40).
    assert.equal(ran.value, 47 + 6);
    assert.equal(ran.stdout, "47\n");
  });
});

describe("scale tier: a module of cross-calling functions", () => {
  // 300 functions, each calling its successor and folding one more residue:
  // every call in one module, the shape the emit plan reader and the
  // inlined-region continuation merge chew. The chain is small enough to
  // stay whole at every opt level (the inliner's budgets keep it from
  // collapsing) and main calls it twice.
  const FUNCS = 300;

  function functionsSource(count: number): string {
    let src = "";
    for (let i = count - 1; i >= 0; i--) {
      if (i === count - 1) {
        src += `fn f${i}(x: i32) -> i32 {\n  x + ${i}\n}\n\n`;
      } else {
        src += `fn f${i}(x: i32) -> i32 {\n  f${i + 1}(x) + ${i % 7}\n}\n\n`;
      }
    }
    src += `fn main() -> i32 {\n  let a = f0(0);\n  println(a);\n  a * 10 + f0(1)\n}\n`;
    return src;
  }

  it("compiles, runs and threads 300 cross-calls twice", async () => {
    const ran = await runClean(functionsSource(FUNCS));
    // f0(0) folds the successors' residues: sum(i % 7, i in 0..298) plus the
    // terminal +299; f0(1) adds one more before the same fold.
    let fold = 299;
    for (let i = 0; i < FUNCS - 1; i++) fold += i % 7;
    const a = fold;
    assert.equal(ran.value, a * 10 + fold + 1);
    assert.equal(ran.stdout, `${a}\n`);
  });
});
