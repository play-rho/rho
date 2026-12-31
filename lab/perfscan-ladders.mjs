#!/usr/bin/env node
/**
 * perfscan body-size ladders: compile-time memory and wall scaling through the
 * real pipeline (measurement-only; the perf-opportunities scan's ladder leg).
 *
 *   node lab/perfscan-ladders.mjs --child <shape> <rung>     # one rung per
 *   process; launch under tools/memwatch.py run and read its peakProcess/
 *   peakTree line — the runner's footprint report is the record's peak column.
 *   node lab/perfscan-ladders.mjs --phase <shape> <rung>     # the pipeline's
 *   registered pass sequence with per-pass walls and post-gc heap at every
 *   boundary (the same drivers pipeline.ts calls, the speed level's set).
 *   node lab/perfscan-ladders.mjs --gen <shape> <rung>       # print the source
 *
 * Shapes (rung = the body-size knob):
 *   match  — a match with <rung> literal arms inside a counting while (the
 *            stack-safety pins' family; every 100th arm reads the loop
 *            counter so the arms stay live).
 *   stmts  — <rung> alternating add/multiply statements on one accumulator
 *            (adjacent statements never fold, so every statement survives
 *            local constant folding).
 *   depth  — a right-nested `1 + (1 + ( ... ))` expression <rung> levels deep.
 *
 * The child compiles once with the public compile() entry, prints one JSON
 * line (source bytes, wall ms, resourceUsage().maxRSS normalized to bytes,
 * wasm bytes, IR instruction count), and exits 0 only on a clean compile.
 */

import { performance } from "node:perf_hooks";

const DIST = new URL("../packages/compiler/dist/src/", import.meta.url).pathname;

function matchSource(arms) {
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

function stmtsSource(n) {
  const lines = [];
  lines.push("fn work(a: i32) -> i32 {");
  lines.push("  let mut s = a;");
  for (let k = 0; k < n; k++) {
    if (k % 2 === 0) lines.push(`  s = s + ${k + 1};`);
    else lines.push(`  s = s * ${(k % 7) + 2};`);
  }
  lines.push("  s");
  lines.push("}");
  lines.push("fn main() -> i32 {");
  lines.push("  work(3)");
  lines.push("}");
  return lines.join("\n") + "\n";
}

function depthSource(n) {
  let inner = "1";
  for (let k = 0; k < n; k++) inner = `(1 + ${inner})`;
  return `fn main() -> i32 {
  let x = ${inner};
  x
}
`;
}

/** Nested-if ladder: n levels of `if a > k { s = s + k; <next> }`. The
 * paren-expression form is front-end-capped at PARSER_MAX_NESTING_DEPTH
 * (600 parser nesting levels, ~300 paren levels because paren + binary each
 * count); block nesting hits the same 600, so this shape's legal rungs are
 * small (the substrate's deep chains arise from match lowering, not from
 * spellable source — the match ladder is the depth probe that scales). */
function nestSource(n) {
  const ind = " ".repeat(2);
  let body = `${ind}s = s + 1;`;
  for (let k = n; k >= 2; k--) {
    body = `${ind}if a > ${k} {
${ind}  s = s + ${k};
${ind}  ${body}
${ind}}`;
  }
  return `fn work(a: i32) -> i32 {
  let mut s = 0;
${body}
  s
}
fn main() -> i32 {
  work(3)
}
`;
}

function gen(shape, rung) {
  if (shape === "match") return matchSource(rung);
  if (shape === "stmts") return stmtsSource(rung);
  if (shape === "depth") return depthSource(rung);
  if (shape === "nest") return nestSource(rung);
  if (shape === "fns") return fnsSource(rung);
  throw new Error(`unknown shape ${shape}`);
}

/** Module-level ladder: <rung> small functions, main summing them all —
 * the axis the module-scale passes (emit, pools, link, coalesce) live on. */
function fnsSource(n) {
  const lines = [];
  for (let i = 0; i < n; i++) {
    lines.push(`fn compute_${i}(a: i32, b: i32) -> i32 {`);
    lines.push(`  let x = a * ${i + 1} + b;`);
    lines.push(`  let mut acc = 0;`);
    lines.push(`  for j in 0..(x % 100) {`);
    lines.push(`    if j % 3 == 0 {`);
    lines.push(`      acc += j;`);
    lines.push(`    } else {`);
    lines.push(`      acc += j * 2;`);
    lines.push(`    }`);
    lines.push(`  }`);
    lines.push(`  acc + x`);
    lines.push(`}`);
  }
  lines.push(`fn main() -> i32 {`);
  lines.push(`  let mut t = 0;`);
  for (let i = 0; i < n; i += 16) {
    lines.push(`  t += compute_${i}(t, ${i});`);
  }
  lines.push(`  t`);
  lines.push(`}`);
  return lines.join("\n") + "\n";
}

async function childMode(shape, rung) {
  const source = gen(shape, rung);
  const { compile } = await import(`file://${DIST}index.js`);
  const t = performance.now();
  const result = compile(source);
  const wallMs = performance.now() - t;
  // resourceUsage().maxRSS is KiB on darwin (a fresh node reads ~38k); the
  // read happens before any IR walk so the peak is the compile's own.
  const maxRssBytes = process.resourceUsage().maxRSS * 1024;
  if (!result.ok) {
    const diags = result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n");
    console.error(JSON.stringify({ shape, rung, ok: false, errors: diags.slice(0, 2000) }));
    process.exit(1);
  }
  // Cheap IR size probe after the peak read: instruction counts per function.
  // Explicit-stack walk: the lowered match chain is deeper than the JS stack.
  let instrs = 0;
  let funcs = 0;
  for (const f of result.ir.funcs) {
    funcs += 1;
    const stack = [f.body];
    while (stack.length) {
      const list = stack.pop();
      for (const s of list) {
        if (s.dead) continue;
        instrs += 1;
        if (s.body) stack.push(s.body);
        if (s.then) stack.push(s.then);
        if (s.else) stack.push(s.else);
        if (s.cases) for (const c of s.cases) stack.push(c.body);
        if (s.fallback) stack.push(s.fallback);
      }
    }
  }
  process.stdout.write(
    JSON.stringify({
      shape,
      rung,
      ok: true,
      sourceBytes: source.length,
      wallMs: Math.round(wallMs * 10) / 10,
      maxRssBytes,
      wasmBytes: result.wasm ? result.wasm.length : 0,
      irInstrs: instrs,
      irFuncs: funcs,
    }) + "\n",
  );
}

async function phaseMode(shape, rung) {
  const source = gen(shape, rung);
  const load = (p) => import(new URL(`file://${DIST}${p}`).href);
  const { buildProject } = await load("project.js");
  const { lowerModule } = await load("lower.js");
  const { eliminateTailRecursion } = await load("tailrec.js");
  const { inlineFunctions } = await load("inline.js");
  const { devirtualizeCalls } = await load("devirt.js");
  const { devirtualizeAcrossCalls } = await load("devirt-inter.js");
  const { oirConstprop } = await load("oir/constprop.js");
  const { oirBoundsElision } = await load("oir/bounds.js");
  const { rewriteBulkFills } = await load("bulkfill.js");
  const { rewriteBulkCopies } = await load("bulkcopy.js");
  const { presizeComputedFills } = await load("presize.js");
  const { oirLcgUnrollLoops, oirCountingUnrollLoops } = await load("oir/unroll.js");
  const { unswitchInvariantLoops } = await load("unswitch.js");
  const { vectorizeOnOir } = await load("oir/vec.js");
  const { promoteNonEscapingStructs } = await load("escape.js");
  const { insertRc, verifyRcBalance } = await load("rc.js");
  const { oirHoistInvariantAccess } = await load("oir/hoist.js");
  const { oirReduceInductionAddresses } = await load("oir/strength.js");
  const { coalesceTempLocals } = await load("coalesce.js");
  const { elideBorrowSandwiches, elideIndexedElementRetains, elideReadOnlyCallRetains, elideReadOnlyParamRetains } =
    await load("oir/borrow.js");
  const { emitWasm } = await load("wasm/emit.js");
  const { AnalysisCache } = await load("analyses.js");

  const gc = globalThis.gc;
  const snap = () => {
    if (gc) gc();
    if (gc) gc();
    if (gc) gc();
    return process.memoryUsage().heapUsed;
  };

  const phases = {};
  const retained = {};
  const step = (name, fn) => {
    const t = performance.now();
    const r = fn();
    phases[name] = Math.round((performance.now() - t) * 10) / 10;
    retained[name] = Math.round(snap() / 1048576);
    return r;
  };

  const project = step("check", () => buildProject(source, {}));
  if (!project.check.ok) {
    console.error(
      JSON.stringify({ shape, rung, ok: false, errors: project.check.diagnostics.map((d) => d.message).join("; ").slice(0, 2000) }),
    );
    process.exit(1);
  }
  const cOpts = { source };
  const ir = step("lower", () =>
    lowerModule(project.check, { debug: false, ...(cOpts.source !== undefined ? { source: cOpts.source } : {}) }),
  );
  step("tailrec", () => eliminateTailRecursion(ir));
  step("inline", () => inlineFunctions(ir, 1, true));
  step("devirt", () => devirtualizeCalls(ir));
  step("devirt-inter", () => devirtualizeAcrossCalls(ir, 1));
  step("oir-constprop", () => oirConstprop(ir));
  step("oir-bounds", () => oirBoundsElision(ir, new AnalysisCache(), true));
  step("bulkfill", () => rewriteBulkFills(ir, new AnalysisCache()));
  step("bulkcopy", () => rewriteBulkCopies(ir, new AnalysisCache()));
  step("presize", () => presizeComputedFills(ir, new AnalysisCache()));
  step("oir-lcgunroll", () => oirLcgUnrollLoops(ir));
  step("unswitch", () => unswitchInvariantLoops(ir));
  step("oir-vectorize", () => vectorizeOnOir(ir, undefined));
  step("oir-unroll", () => oirCountingUnrollLoops(ir));
  step("escape", () => promoteNonEscapingStructs(ir));
  step("rc-insert", () => insertRc(ir));
  step("oir-hoist", () => oirHoistInvariantAccess(ir, new AnalysisCache()));
  step("oir-strength", () => oirReduceInductionAddresses(ir));
  step("coalesce", () => coalesceTempLocals(ir));
  step("borrow-sandwich", () => elideBorrowSandwiches(ir));
  step("element-get-borrow", () => elideIndexedElementRetains(ir));
  step("read-only-call", () => elideReadOnlyCallRetains(ir, new AnalysisCache()));
  step("read-only-params", () => elideReadOnlyParamRetains(ir, new AnalysisCache()));
  const rcVerify = step("rcverify", () => verifyRcBalance(ir));
  if (!rcVerify.ok) {
    console.error(JSON.stringify({ shape, rung, ok: false, errors: "rc verify failed" }));
    process.exit(1);
  }
  const wasm = step("emit", () => emitWasm(ir, undefined, undefined));
  const maxRssBytes = process.resourceUsage().maxRSS * 1024;
  process.stdout.write(
    JSON.stringify({ shape, rung, ok: true, phases, retainedHeapMib: retained, maxRssBytes, wasmBytes: wasm.length }) + "\n",
  );
}

const mode = process.argv[2];
const shape = process.argv[3];
const rung = Number(process.argv[4]);
if (mode === "--gen") {
  process.stdout.write(gen(shape, rung));
} else if (mode === "--child") {
  await childMode(shape, rung);
} else if (mode === "--phase") {
  await phaseMode(shape, rung);
} else {
  console.error("usage: perfscan-ladders.mjs --child|--phase|--gen <match|stmts|depth|nest> <rung>");
  process.exit(2);
}
