/**
 * capsmooth construction-vs-pass decomposition on the many-loop family
 * (the shape the strength scaling pin pins): build the IR untimed exactly
 * as the pin does, then time lowerToOir(fn) alone and the strength pass
 * alone on fresh IRs, per rung. Names the owner of the family's growth —
 * the construction's per-join env copies or the pass's own walk.
 *
 *   node lab/capsmooth-strength-probe.mjs
 *
 * One JSON line per rung; launch under tools/memwatch.py run.
 */

import { performance } from "node:perf_hooks";
import { parse } from "../packages/compiler/dist/src/parser.js";
import { checkModule } from "../packages/compiler/dist/src/checker.js";
import { lowerModule } from "../packages/compiler/dist/src/lower.js";
import { lowerToOir } from "../packages/compiler/dist/src/oir/form.js";
import { oirReduceInductionAddresses } from "../packages/compiler/dist/src/oir/strength.js";
import { pipelineConfigOf, runPassPipeline } from "../packages/compiler/dist/src/pipeline.js";

function arrayLoops(nLoops) {
  const parts = [];
  for (let k = 0; k < nLoops; k++) {
    parts.push(`  let mut a${k}: Array[i32] = Array.new();`);
    parts.push(`  a${k}.push(${k});`);
  }
  parts.push("  let mut t = 0;");
  for (let k = 0; k < nLoops; k++) {
    parts.push(`  {
    let n${k} = a${k}.len();
    let mut i${k} = 0;
    while i${k} < n${k} {
      t += a${k}.get(i${k});
      i${k} += 1;
    }
  }`);
  }
  parts.push("  t");
  return `fn main() -> i32 {\n${parts.join("\n")}\n}\n`;
}

function buildStrengthInput(nLoops) {
  const source = arrayLoops(nLoops);
  const parsed = parse(source);
  const checked = checkModule(parsed.module, parsed.diagnostics, {});
  if (checked.ok !== true) throw new Error("check failed");
  const ir = lowerModule(checked, { source });
  runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
    only: [
      "tailrec",
      "inline",
      "devirt",
      "oir-constprop",
      "oir-bounds",
      "bulkfill",
      "bulkcopy",
      "presize",
      "oir-lcgunroll",
      "rc-insert",
      "oir-hoist",
    ],
  });
  return ir;
}

for (const n of [1000, 2000, 4000, 8000]) {
  const ir = buildStrengthInput(n);
  const fn = ir.funcs.find((f) => f.name === "main");
  // The construction alone, on a throwaway clone (lowerToOir is read-only
  // over the IR body — it builds the form; safe to run then discard).
  const t0 = performance.now();
  const form = lowerToOir(fn);
  const formMs = performance.now() - t0;
  void form;
  // The pass alone, on a fresh IR (the pass mutates its input).
  const ir2 = buildStrengthInput(n);
  const fn2 = ir2.funcs.find((f) => f.name === "main");
  void fn2;
  const t1 = performance.now();
  const res = oirReduceInductionAddresses(ir2);
  const passMs = performance.now() - t1;
  console.log(
    JSON.stringify({
      loops: n,
      formMs: Math.round(formMs * 10) / 10,
      passMs: Math.round(passMs * 10) / 10,
      passCensus: { oirFuncs: res.oirFuncs, bailedFuncs: res.bailedFuncs, bailReasons: res.bailReasons },
    }),
  );
}
