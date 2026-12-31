/**
 * capsmooth frame-equivalence probe: for every loop of every probe shape,
 * assert the tree's precomputed frame (frameIdsOf) equals the membership
 * the passes' original per-loop scans spelled — region ∪ body-frame minus
 * the loop's own exit, computed here straight off the tree's own queries.
 * The cures' behavior-preservation proof at the frame API's own seam.
 *
 *   node lab/capsmooth-framecheck.mjs
 */

import { parse } from "../packages/compiler/dist/src/parser.js";
import { checkModule } from "../packages/compiler/dist/src/checker.js";
import { lowerModule } from "../packages/compiler/dist/src/lower.js";
import { lowerToOir } from "../packages/compiler/dist/src/oir/form.js";

const shapes = [
  ["family-200", (() => {
    const parts = [];
    for (let k = 0; k < 200; k++) {
      parts.push(`  let mut a${k}: Array[i32] = Array.new();`);
      parts.push(`  a${k}.push(${k});`);
    }
    parts.push("  let mut t = 0;");
    for (let k = 0; k < 200; k++) {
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
  })()],
  ["nested-3", `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(1); a.push(2); a.push(3);
  let mut t = 0;
  let mut i = 0;
  while i < a.len() {
    let mut j = 0;
    while j < a.len() {
      let mut k = 0;
      while k < a.len() {
        t += a.get(i) + a.get(j) + a.get(k);
        if t > 100 { break; }
        k += 1;
      }
      j += 1;
    }
    i += 1;
  }
  t
}`],
  ["match-500", (() => {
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
    for (let k = 0; k < 500; k++) src += `      ${k} => ${k % 100 === 0 ? "a.get(i)" : "t"},\n`;
    src += `      _ => 0,
    };
    i += 1;
  }
  t
}
`;
    return src;
  })()],
  ["switch-continue", `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(1); a.push(2);
  let mut t = 0;
  let mut i = 0;
  while i < a.len() {
    let x = a.get(i);
    match x {
      1 => { t += 1; }
      _ => { t += 2; }
    };
    if x == 1 { i += 1; continue; }
    i += 1;
  }
  t
}`],
];

let loops = 0;
let mismatches = 0;
for (const [label, source] of shapes) {
  const parsed = parse(source);
  const checked = checkModule(parsed.module, parsed.diagnostics, {});
  if (checked.ok !== true) throw new Error(`${label}: check failed`);
  const ir = lowerModule(checked, { source });
  for (const fn of ir.funcs) {
    if (fn.extern !== undefined) continue;
    let form;
    try {
      form = lowerToOir(fn);
    } catch {
      continue; // a bail: the tree is never built
    }
    const tree = form.tree ?? undefined;
    void tree;
    // Rebuild the tree through the same public entry the passes use.
    const { loopTreeOf } = await import("../packages/compiler/dist/src/oir/looptree.js");
    const t = loopTreeOf(form);
    for (const loop of t.loops) {
      loops++;
      // The original membership: region ∪ body-frame minus the loop's own exit.
      const expected = new Set();
      for (const b of form.blocks) {
        if (b.id === loop.exit.id) continue;
        if (t.inConditionRegion(loop, b) || t.inBodyFrame(loop, b)) expected.add(b.id);
      }
      const got = t.frameIdsOf(loop);
      if (got.size !== expected.size) {
        mismatches++;
        console.log(`MISMATCH ${label} loop@${loop.header.id}: sizes ${got.size} vs ${expected.size}`);
        continue;
      }
      for (const id of expected) {
        if (!got.has(id)) {
          mismatches++;
          console.log(`MISMATCH ${label} loop@${loop.header.id}: missing ${id}`);
          break;
        }
      }
      // The block ORDER: the frame list must equal the block order filtered.
      const expectedOrder = form.blocks.filter((b) => expected.has(b.id)).map((b) => b.id);
      const gotOrder = t.frameBlocksOf(loop).map((b) => b.id);
      if (gotOrder.length !== expectedOrder.length || gotOrder.some((id, at) => id !== expectedOrder[at])) {
        mismatches++;
        console.log(`ORDER MISMATCH ${label} loop@${loop.header.id}`);
      }
    }
  }
}
console.log(JSON.stringify({ loops, mismatches, ok: mismatches === 0 }));
