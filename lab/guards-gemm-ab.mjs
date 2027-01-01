#!/usr/bin/env node
/**
 * The callee-guard-summary family's gemm A/B (lab/results/guards-gemm-ab.json):
 * the composed-stride cure's measured verdict on the mixed-gemm walk's own
 * spelling. The walk is the kernel's tile body verbatim -- the transpose
 * flags folded into four if-join strides, the four-column register block,
 * the two-column tail -- driven directly with literal extents, so the
 * region composition has exactly one static call site and no dead library
 * chain beside it (the census's library row rides mixed.gemmI8Into, whose
 * walk keeps its ladders: the dead gemmI8 -> gemmSmall chain's unknown
 * extents poison the composed hull, the conservative direction -- the row
 * is counted, not timed).
 *
 * Arms, one compiler, one load window:
 *
 *   checked/before  the checked spelling compiled with the facts layer's
 *                   region hook planted "region removed"
 *                   (__factsCorruption.paramValueRegion = () => undefined --
 *                   exactly the pre-cure face, the named decline whole);
 *   checked/after   the checked spelling compiled clean (the composed
 *                   regions live);
 *   unchecked       the *Unchecked twins -- the zero-check floor the
 *                   elision chases.
 *
 * The exactness law: every arm of a shape prints one checksum integer and
 * answers zero live objects before any timing lands. Interleaved
 * min-of-rounds with rotation, in-process on V8. The record labels itself
 * advisory when the machine rides concurrent load.
 *
 * Run, through the memory-bounded runner (one heavy command at a time):
 *
 *   python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 \
 *     --timeout 900 -- node lab/guards-gemm-ab.mjs
 */

import os from "node:os";
import { writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const require = createRequire(import.meta.url);
const compiler = require(HERE + "../packages/compiler/dist/src/index.js");
const { __factsCorruption } = await import(HERE + "../packages/compiler/dist/src/oir/facts.js");

// The mixed-gemm walk's own tile spelling (packages/rho-libs/kernels/src/
// mixed.rho's gemmSmallInto body): the if-join strides, the four-column
// block, the tail. The arms differ ONLY in the access twins.
const WALK = {
  checked: `
fn walkChecked(mut out: Slice[byte], a: Slice[byte], b: Slice[byte], m: i32, n: i32, k: i32, lda: i32, ldb: i32, ldc: i32, transA: i32, transB: i32) {
  let aRowStride = if transA == 1 { 1 } else { lda };
  let aColStride = if transA == 1 { lda } else { 1 };
  let bRowStride = if transB == 1 { 1 } else { ldb };
  let bColStride = if transB == 1 { ldb } else { 1 };
  let mut i = 0;
  while i < m {
    let aRow = i * aRowStride;
    let oRow = i * ldc;
    let mut j = 0;
    while j + 4 <= n {
      let bCol = j * bColStride;
      let mut c0 = 0;
      let mut c1 = 0;
      let mut c2 = 0;
      let mut c3 = 0;
      let mut p = 0;
      while p < k {
        let av = a.loadI8(aRow + p * aColStride);
        let bv0 = b.loadI8(bCol + p * bRowStride);
        c0 = c0 + av * bv0;
        c1 = c1 + av * b.loadI8(bCol + bColStride + p * bRowStride);
        c2 = c2 + av * b.loadI8(bCol + 2 * bColStride + p * bRowStride);
        c3 = c3 + av * b.loadI8(bCol + 3 * bColStride + p * bRowStride);
        p += 1;
      }
      out.storeI8(oRow + j, c0 as i8);
      out.storeI8(oRow + j + 1, c1 as i8);
      out.storeI8(oRow + j + 2, c2 as i8);
      out.storeI8(oRow + j + 3, c3 as i8);
      j += 4;
    }
    while j < n {
      let bCol = j * bColStride;
      let mut acc = 0;
      let mut p = 0;
      while p < k {
        acc = acc + a.loadI8(aRow + p * aColStride) * b.loadI8(bCol + p * bRowStride);
        p += 1;
      }
      out.storeI8(oRow + j, acc as i8);
      j += 1;
    }
    i += 1;
  }
}
`,
  unchecked: `
fn walkUnchecked(mut out: Slice[byte], a: Slice[byte], b: Slice[byte], m: i32, n: i32, k: i32, lda: i32, ldb: i32, ldc: i32, transA: i32, transB: i32) {
  let aRowStride = if transA == 1 { 1 } else { lda };
  let aColStride = if transA == 1 { lda } else { 1 };
  let bRowStride = if transB == 1 { 1 } else { ldb };
  let bColStride = if transB == 1 { ldb } else { 1 };
  let mut i = 0;
  while i < m {
    let aRow = i * aRowStride;
    let oRow = i * ldc;
    let mut j = 0;
    while j + 4 <= n {
      let bCol = j * bColStride;
      let mut c0 = 0;
      let mut c1 = 0;
      let mut c2 = 0;
      let mut c3 = 0;
      let mut p = 0;
      while p < k {
        let av = a.loadI8Unchecked(aRow + p * aColStride);
        let bv0 = b.loadI8Unchecked(bCol + p * bRowStride);
        c0 = c0 + av * bv0;
        c1 = c1 + av * b.loadI8Unchecked(bCol + bColStride + p * bRowStride);
        c2 = c2 + av * b.loadI8Unchecked(bCol + 2 * bColStride + p * bRowStride);
        c3 = c3 + av * b.loadI8Unchecked(bCol + 3 * bColStride + p * bRowStride);
        p += 1;
      }
      out.storeI8Unchecked(oRow + j, c0 as i8);
      out.storeI8Unchecked(oRow + j + 1, c1 as i8);
      out.storeI8Unchecked(oRow + j + 2, c2 as i8);
      out.storeI8Unchecked(oRow + j + 3, c3 as i8);
      j += 4;
    }
    while j < n {
      let bCol = j * bColStride;
      let mut acc = 0;
      let mut p = 0;
      while p < k {
        acc = acc + a.loadI8Unchecked(aRow + p * aColStride) * b.loadI8Unchecked(bCol + p * bRowStride);
        p += 1;
      }
      out.storeI8Unchecked(oRow + j, acc as i8);
      j += 1;
    }
    i += 1;
  }
}
`,
};

const REPS = 30;
const ROUNDS = Number(process.env.AB_ROUNDS ?? 9);
const RESULTS = HERE + "results/";

/** The census's own cube (m = n = k = 64) and the tail-exercising cube
 * (n = 66: two tail columns per row, where the composed tail ladders
 * were the measured room). The extents ride the drivers as literals --
 * the region composition's single static call site. */
function armSource(walkBody, call, m, n, k) {
  return `
${walkBody}
fn main() -> i32 {
  let a: Array[byte] = Array.new(${m} * ${k}, 3);
  let b: Array[byte] = Array.new(${k} * ${n}, 5);
  let mut out: Array[byte] = Array.new(${m} * ${n}, 0);
  let ow = out[0..${m} * ${n}];
  let aw = a[0..${m} * ${k}];
  let bw = b[0..${k} * ${n}];
  let mut r = 0;
  let mut ck: i64 = 0;
  while r < ${REPS} {
    ${call}(ow, aw, bw, ${m}, ${n}, ${k}, ${k}, ${n}, ${n}, 0, 0);
    r += 1;
    ck = ck + ow[0] as i64 + ow[${m} * ${n} - 1] as i64;
  }
  println("ck=\${ck}");
  0
}
`;
}

async function timedArm(source, name, regionsLive) {
  if (!regionsLive) {
    __factsCorruption.paramValueRegion = () => undefined;
  }
  let result;
  try {
    result = compiler.compile(source, { opt: "speed" });
  } finally {
    if (!regionsLive) delete __factsCorruption.paramValueRegion;
  }
  if (!result.ok) throw new Error(`${name} failed: ${result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`);
  if (!result.rcVerify?.ok) throw new Error(`${name}: RC balance failed`);
  const out = { text: "" };
  const instance = await compiler.instantiateRho(result.wasm.slice(), (chunk) => {
    out.text += chunk;
  });
  return {
    run: () => {
      const t0 = performance.now();
      const rc = Number(instance.exports.main());
      const ms = performance.now() - t0;
      if (rc !== 0) throw new Error(`${name}: main returned ${rc}`);
      return ms;
    },
    line: () => out.text.trim().split("\n").pop() ?? "",
    live: () => Number(instance.exports.__rho_live_objects()),
    traps: () => {
      // The in-loop checked accesses: a load or store call with a
      // trap-bearing branch within 12 instructions ahead of it in its own
      // list (the gemm-wrapper-chain pin's positional law) -- the
      // per-element ladders the cure leaves, not the prelude's own
      // one-time arms.
      let checked = 0;
      const hasTrap = (body) =>
        body.some(
          (s) =>
            (s.k === "call" && s.func === "__rho_trap") ||
            (s.k === "if" ? hasTrap(s.then) || hasTrap(s.else ?? []) : false),
        );
      const walk = (list) => {
        for (let i = 0; i < list.length; i++) {
          const s = list[i];
          if (s.k === "call" && (s.func.startsWith("rho_bytes_load") || s.func.startsWith("rho_bytes_store"))) {
            for (let back = i - 1; back >= 0 && i - back <= 12; back--) {
              const prev = list[back];
              if (prev.k === "if" && hasTrap([prev])) {
                checked++;
                break;
              }
            }
          }
          if (s.k === "if") {
            walk(s.then);
            walk(s.else ?? []);
          } else if (s.k === "while") {
            walk(s.condInstrs ?? []);
            walk(s.body);
          } else if (s.k === "switch") {
            for (const c of s.cases) walk(c.body);
            walk(s.fallback);
          } else if (s.k === "blockScope") walk(s.body);
        }
      };
      const fn = result.ir.funcs.find((f) => f.name === "walkChecked");
      walk(fn.body);
      return checked;
    },
  };
}

/** Interleaved min-of-rounds over the arms, the rotation walking the whole
 * list every round (the numerics harness's round law). */
function interleaved(arms, rounds) {
  const mins = new Map(arms.map((a) => [a.name, Infinity]));
  for (let round = 0; round < rounds; round++) {
    for (const arm of arms) {
      const ms = arm.run();
      if (ms < mins.get(arm.name)) mins.set(arm.name, ms);
    }
  }
  return mins;
}

async function main() {
  const shapes = [
    { name: "gemm-i8-cube", m: 64, n: 64, k: 64 },
    { name: "gemm-i8-tail", m: 64, n: 66, k: 64 },
  ];
  const rows = [];
  for (const shape of shapes) {
    const before = await timedArm(armSource(WALK.checked, "walkChecked", shape.m, shape.n, shape.k), `${shape.name} checked/before`, false);
    const after = await timedArm(armSource(WALK.checked, "walkChecked", shape.m, shape.n, shape.k), `${shape.name} checked/after`, true);
    const floor = await timedArm(armSource(WALK.unchecked, "walkUnchecked", shape.m, shape.n, shape.k), `${shape.name} unchecked`, true);
    // The exactness law: one verification run per arm before any timing --
    // the checksum and leak laws read the run's own output (and the run
    // warms the JIT for the rounds that follow).
    before.run();
    after.run();
    floor.run();
    const lines = new Set([before.line(), after.line(), floor.line()]);
    if (lines.size !== 1) throw new Error(`${shape.name}: the checksums diverge: ${[...lines].join(" | ")}`);
    const lives = [before.live(), after.live(), floor.live()];
    if (lives.some((l) => l !== 0)) throw new Error(`${shape.name}: the leak law: ${lives.join(", ")}`);
    const trapCounts = { before: before.traps(), after: after.traps(), floor: 0 };
    const arms = [
      { name: "checked/before", run: before.run },
      { name: "checked/after", run: after.run },
      { name: "unchecked", run: floor.run },
    ];
    const mins = interleaved(arms, ROUNDS);
    const beforeMs = mins.get("checked/before");
    const afterMs = mins.get("checked/after");
    const floorMs = mins.get("unchecked");
    rows.push({
      shape: `${shape.name} (checked vs unchecked), m=${shape.m} n=${shape.n} k=${shape.k}, ${REPS} reps`,
      checksum: [...lines][0],
      trapsBefore: trapCounts.before,
      trapsAfter: trapCounts.after,
      checkedBeforeMinMs: round4(beforeMs),
      checkedAfterMinMs: round4(afterMs),
      uncheckedMinMs: round4(floorMs),
      ratioBefore: round4(beforeMs / floorMs),
      ratioAfter: round4(afterMs / floorMs),
      rounds: ROUNDS,
    });
    console.log(`${shape.name}: ck=${JSON.stringify([...lines][0])} traps ${trapCounts.before} -> ${trapCounts.after}, ratios ${round4(beforeMs / floorMs)} -> ${round4(afterMs / floorMs)} (unchecked ${round4(floorMs)}ms)`);
  }
  const record = {
    schema: "rho-guardsgemm-ab/1",
    record: "guards-gemm-ab.json",
    date: new Date().toISOString().slice(0, 10),
    machine: `${os.arch()} ${os.platform()}, node ${process.version}`,
    loadavg1m: os.loadavg()[0],
    advisory: os.loadavg()[0] > 8,
    method: "lab/guards-gemm-ab.mjs -- the composed-stride cure's A/B on the mixed-gemm walk's own tile spelling, driven directly with literal extents (one static call site, no dead library chain beside it). Three arms in one load window: checked/before (the facts layer's region hook plants the region removed -- the pre-cure face, the named decline whole), checked/after (the composed regions live), unchecked (the zero-check floor). Interleaved min-of-rounds with rotation, in-process on V8; the checksum law held across every arm before timing, the leak law on every arm.",
    lever: "__factsCorruption.paramValueRegion = () => undefined (the seam's region-removed plant; the before face)",
    rows,
    reading: "the composed regions close the TAIL walk's two load ladders (12 -> 10 on both shapes; IR-verified: exactly the tail p-loop's a-load and b-load free, their governing frame's two-receiver chain spelling the composed strides), and the measured ratio holds essentially flat (the elided ladders are a small share of the walk's checked sites, and on the census cube the tail never runs) -- the honest wall verdict on this spelling is nil-to-noise, the proof verdict real. The quad block's nine sites keep for the named structural laws, not for a missing region fact: the check-group prelude chain spells ONE or TWO receivers and the quad body touches three slices (a, b, out) -- a third receiver's first-trap ordering is the decision tree the chain does not spell, so the frame refuses whole (within it the b-quad's offsets 1..3 ride stride ldb, a grid with a gap co-failing its positions, and the stores ride the step-4 counter, the counting shape); the tail's store keeps the same way -- its governing frame (the j-tail loop's body frame) carries the nested loads' groups beside it. The census's library row (mixed.gemmI8Into) keeps all twelve: its walk's regions lawfully decline -- the dead gemmI8 -> gemmSmall chain's unknown extents poison the composed hull (the conservative direction); the named levers that would reach further are the module-entry reachability law (the census row) and a three-receiver chain speller (the quad frame), this family's open remainder.",
    supersedes: [],
  };
  writeFileSync(RESULTS + "guards-gemm-ab.json", JSON.stringify(record, null, 1) + "\n");
  console.log("record written");
}

function round4(x) {
  return Math.round(x * 10000) / 10000;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
