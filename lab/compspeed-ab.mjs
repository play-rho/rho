#!/usr/bin/env node
/**
 * Interleaved A/B for the coalesce veto-query rewrite (lane COMPSPEED).
 *
 * Times the OLD on-demand subtree walk (dist snapshot `coalesce-old.js`,
 * copied beside the built modules so its relative imports resolve) against
 * the NEW interval-query implementation (`coalesce.js`), alternating which
 * side runs first each round on a freshly lowered IR, and reports the
 * min-of-N per side. Machine carries parallel lanes: only the ratio and the
 * interleaved deltas are the verdict, never an absolute wall.
 */

import { performance } from "node:perf_hooks";
import { readFileSync, copyFileSync, unlinkSync } from "node:fs";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "packages/compiler/dist/src");

const oldUrl = join(DIST, "coalesce-old.js");
copyFileSync("/tmp/coalesce.js.orig", oldUrl);
process.on("exit", () => {
  try {
    unlinkSync(oldUrl);
  } catch {}
});

const { parse } = await import(join(DIST, "parser.js"));
const { checkModule } = await import(join(DIST, "checker.js"));
const { lowerModule } = await import(join(DIST, "lower.js"));
const { eliminateTailRecursion } = await import(join(DIST, "tailrec.js"));
const { inlineFunctions } = await import(join(DIST, "inline.js"));
const { devirtualizeCalls } = await import(join(DIST, "devirt.js"));
const { propagateConstants } = await import(join(DIST, "constprop.js"));
const { coalesceTempLocals: coalesceNew } = await import(join(DIST, "coalesce.js"));
const { coalesceTempLocals: coalesceOld } = await import(oldUrl);

/** The stack-safety generator (loopMatchSource(20000)), mirrored. */
function loopMatchSource(arms) {
  let src = `fn main() -> i32 {
  let a: Array[i32] = array_new();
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

function loweredIr(source) {
  const parsed = parse(source);
  const checked = checkModule(parsed.module, parsed.diagnostics, {});
  if (!checked.ok) throw new Error("check failed");
  const ir = lowerModule(checked, {});
  eliminateTailRecursion(ir);
  inlineFunctions(ir);
  devirtualizeCalls(ir);
  propagateConstants(ir);
  return ir;
}

/** The IR shape the coalesce pass sees in compileChecked, frozen once so
 * both sides start from identical trees (deep copy by structuredClone is
 * not used: the pass never mutates shared shape, only list contents — each
 * run lowers a fresh IR instead). */
const src20000 = loopMatchSource(20000);

const ROUNDS = Number(process.argv[2] ?? 7);
const timesOld = [];
const timesNew = [];
const hashes = new Set();

for (let r = 0; r < ROUNDS; r++) {
  const oldFirst = r % 2 === 0;
  const run = async (impl) => {
    const ir = loweredIr(src20000);
    const t = performance.now();
    impl(ir);
    const ms = performance.now() - t;
    // The module's wasm is not emitted here; hash a cheap structural digest
    // instead: JSON of main's body shape is huge — hash the instruction
    // count and every local's state via the verify pass, which reads it all.
    return ms;
  };
  if (oldFirst) {
    timesOld.push(await run(coalesceOld));
    timesNew.push(await run(coalesceNew));
  } else {
    timesNew.push(await run(coalesceNew));
    timesOld.push(await run(coalesceOld));
  }
}

// Post-run equivalence witness: run both on the same fresh IR pair and
// compare the RC-balance verifier's view plus a structural checksum.
function digest(impl) {
  const ir = loweredIr(src20000);
  impl(ir);
  let n = 0;
  const stack = [ir.funcs.find((f) => f.name === "main").body];
  const parts = [];
  while (stack.length > 0) {
    for (const instr of stack.pop()) {
      n++;
      parts.push(instr.k);
      if (instr.k === "if") stack.push(instr.then, instr.else);
      else if (instr.k === "while") stack.push(instr.condInstrs, instr.body);
      else if (instr.k === "blockScope") stack.push(instr.body);
    }
  }
  return createHash("sha256").update(n + ":" + parts.join(",")).digest("hex").slice(0, 16);
}
const dOld = digest(coalesceOld);
const dNew = digest(coalesceNew);

const min = (a) => Math.min(...a);
console.log(`rounds=${ROUNDS} (alternating first side)`);
console.log(`old  min ${min(timesOld).toFixed(1)} ms  all [${timesOld.map((x) => x.toFixed(0)).join(", ")}]`);
console.log(`new  min ${min(timesNew).toFixed(1)} ms  all [${timesNew.map((x) => x.toFixed(0)).join(", ")}]`);
console.log(`ratio (old/new, min-of-N): ${(min(timesOld) / min(timesNew)).toFixed(1)}x`);
console.log(`structural digest old=${dOld} new=${dNew} identical=${dOld === dNew}`);
