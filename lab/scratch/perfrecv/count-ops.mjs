#!/usr/bin/env node
// perfrecv lane: count per-innermost-loop wasm ops in the compiled lab
// kernels, following the lane-perfcoal3/perf11 counting pattern
// (wasm2wat --enable-all, nesting-aware innermost-loop extraction).
//
// Focus: header traffic — i32.load offset 12 (length) and 20 (data
// pointer), i32.store offset 12 (length write-back) — and rho_* helper
// calls inside loop bodies: the receiver-length/pointer re-loads this
// lane inventories.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const OUT = new URL("./out/", import.meta.url).pathname;
const KERNELS = ["luma", "fir", "fnv", "mandel"];

const CTRL = new Set([
  "block", "loop", "if", "else", "end", "then", "br", "br_if", "br_table",
  "return", "call", "call_indirect", "unreachable", "drop", "select",
  "memory.grow", "memory.size", "memory.copy", "memory.fill", "nop",
]);

function splitFunctions(lines) {
  const fns = [];
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*\(func\s+(?:\(export\s+"([^"]+)"\)\s*)?(\$[^\s(]+)?/);
    // a function's last instruction line carries the closing paren; strip
    // the wasm2wat annotations ((result ...), (;label;)) before testing
    const stripped = lines[i].replace(/\(;?[^)]*\)/g, "").replace(/;;.*$/, "");
    if (m && cur === null) {
      cur = { name: m[1] || m[2] || "?", start: i };
    } else if (cur && /\)\s*$/.test(stripped) && !/^\s*\(/.test(stripped)) {
      cur.end = i;
      fns.push(cur);
      cur = null;
    }
  }
  return fns;
}

// Within [from, to]: stack-match block/loop/if against `end` lines and
// report every `loop` whose body (to its own end) contains no nested loop.
function innermostLoops(lines, from, to) {
  const found = [];
  const stack = [];
  for (let i = from; i <= to; i++) {
    const m = lines[i].match(/^\s*(block|loop|if)\b/);
    if (m) stack.push({ kind: m[1], start: i });
    else if (/^\s*end\b/.test(lines[i])) {
      const node = stack.pop();
      if (node && node.kind === "loop") {
        const hasNested = stack.some((f) => f.kind === "loop");
        if (!hasNested) found.push(node);
        // note: stack currently lacks this node; check BEFORE pop instead
      }
      if (node && node.kind === "loop" && !found.includes(node)) {
        // handled above
      }
    }
  }
  return found;
}

// Simpler correct pass: for each `loop` line, find its matching end with a
// local counter; innermost = body contains no `loop` line.
function innermostLoops2(lines, from, to) {
  const found = [];
  for (let i = from; i <= to; i++) {
    if (!/^\s*loop\b/.test(lines[i])) continue;
    let depth = 0;
    let j = i;
    for (; j <= to; j++) {
      if (/^\s*(block|loop|if)\b/.test(lines[j])) depth++;
      else if (/^\s*end\b/.test(lines[j])) {
        depth--;
        if (depth === 0) break;
      }
    }
    let nested = false;
    for (let k = i + 1; k < j && !nested; k++) {
      if (/^\s*loop\b/.test(lines[k])) nested = true;
    }
    if (!nested) found.push({ start: i, end: j });
  }
  return found;
}

function countRegion(lines, from, to) {
  let total = 0;
  const calls = {};
  const mem = { loadLen: 0, loadPtr: 0, storeLen: 0, otherMem: 0, heapSizes: {} };
  for (let i = from; i <= to; i++) {
    const t = lines[i].trim();
    const m = t.match(/^([a-z][a-z0-9._]*)/);
    if (!m) continue;
    const op = m[1];
    if (!CTRL.has(op)) total++;
    if (op === "drop" || op === "select") total++;
    // the perf11 counter included the loop's own br (back edge) and br_if
    // (exit) in the per-iteration total; keep that convention
    if (op === "br" || op === "br_if") total++;
    const cm = t.match(/^call\s+(\S+)/);
    if (cm) calls[cm[1]] = (calls[cm[1]] || 0) + 1;
    const mm = t.match(/^(i32|i64|f32|f64|v128)\.(load|store)(\d*\w*)/);
    if (mm) {
      const offM = t.match(/offset=(0x[0-9a-f]+|\d+)/);
      const off = offM
        ? offM[1].startsWith("0x")
          ? parseInt(offM[1], 16)
          : parseInt(offM[1], 10)
        : 0;
      const isLoad = mm[2] === "load";
      const wide = mm[1]; // header words are exactly i32 at offset 12 / 20
      if (wide === "i32" && off === 12 && isLoad) mem.loadLen++;
      else if (wide === "i32" && off === 20 && isLoad) mem.loadPtr++;
      else if (wide === "i32" && off === 12 && !isLoad) mem.storeLen++;
      else {
        mem.otherMem++;
        const key = `${wide}.${mm[2]}${mm[3]}@${off}`;
        mem.heapSizes[key] = (mem.heapSizes[key] || 0) + 1;
      }
    }
  }
  return { total, calls, mem };
}

const report = {};
for (const k of KERNELS) {
  const wat = execFileSync("wasm2wat", ["--enable-all", join(OUT, `${k}.wasm`)], {
    encoding: "utf8",
  });
  writeFileSync(join(OUT, `${k}.wat`), wat);
  const lines = wat.split("\n");
  const fns = splitFunctions(lines);
  const loopReports = [];
  const fnTotals = {};
  for (const fn of fns) {
    fnTotals[fn.name] = countRegion(lines, fn.start + 1, fn.end).total;
    for (const lp of innermostLoops2(lines, fn.start + 1, fn.end)) {
      const c = countRegion(lines, lp.start + 1, lp.end - 1);
      loopReports.push({ fn: fn.name, lines: [lp.start + 1, lp.end + 1], ...c });
    }
  }
  report[k] = { loops: loopReports, fnTotals };
  console.log(`\n=== ${k} ===`);
  for (const lr of loopReports) {
    console.log(
      `${lr.fn}  wat ${lr.lines[0]}-${lr.lines[1]}  ops=${lr.total}  ` +
        `lenLoads=${lr.mem.loadLen} ptrLoads=${lr.mem.loadPtr} lenStores=${lr.mem.storeLen} otherMem=${lr.mem.otherMem}`,
    );
    const cs = Object.entries(lr.calls);
    if (cs.length) console.log("   calls:", cs.map(([n, c]) => `${n} x${c}`).join(", "));
    const hs = Object.entries(lr.mem.heapSizes);
    if (hs.length) console.log("   mem:", hs.map(([n, c]) => `${n} x${c}`).join(", "));
  }
}
writeFileSync(join(OUT, "ops-report.json"), JSON.stringify(report, null, 2));
console.log("\nwrote", join(OUT, "ops-report.json"));
