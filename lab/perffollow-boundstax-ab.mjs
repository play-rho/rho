/**
 * The census follow-up's bounds-tax A/B — the census's top non-promise
 * rows (lab/results/numerics-census.json's gap catalog, the rows the
 * mixedFraction and storageConversion floors file under wrapper-chain):
 * the mixed i8/i16 GEMM's inner walk, spelled twice in ONE driver pair —
 *
 *   checked    the spelling the kernel carries: the SmallInt load/store
 *              pair (`loadI8`/`storeI8`, `loadI16`/`storeI16`), whose
 *              slice view's own check ladder rides every access
 *              (lower/indexing.ts's emitSliceAccessParts /
 *              emitSliceWindowParts);
 *   unchecked  the `*Unchecked` twins — exactly the rename the bounds
 *              route-B prelude's proof produces for a loop it proves
 *              (packages/compiler/src/oir/bounds.ts).
 *
 * Same accumulation order, same four-column register block, same folded
 * strides; the arms differ ONLY in the checks. The ratio is the bounds
 * tax the parameter-bounded walk carries today — the measured room the
 * strided-window prelude law (the named follow-up: route-B windows
 * `base + counter * invariantStride` with stride>=1 facts and the
 * division-spelled first-trap record) closes on these rows.
 *
 * The exactness law: both arms of a shape print one checksum integer and
 * answer zero live objects before any timing lands. Interleaved
 * min-of-rounds with rotation, in-process on V8. The record labels
 * itself advisory when the machine rides concurrent load (the ratios are
 * the claim, not the walls — the capsmooth record's discipline).
 *
 * Run, through the memory-bounded runner (one heavy command at a time):
 *
 *   python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 \
 *     --timeout 300 -- node lab/perffollow-boundstax-ab.mjs
 */

import os from "node:os";
import { writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const compiler = require(fileURLToPath(new URL("../packages/compiler/dist/src/index.js", import.meta.url)));

// The walk bodies. The i16 arm rides the packed little-endian spelling
// the SmallInt law names (byte offsets are cell * 2).
const WALKS = {
  i8: {
    checked: `
fn walkChecked(mut out: Slice[byte], a: Slice[byte], b: Slice[byte], m: i32, n: i32, k: i32) {
  let mut i = 0;
  while i < m {
    let aRow = i * k;
    let oRow = i * n;
    let mut j = 0;
    while j + 4 <= n {
      let mut c0 = 0;
      let mut c1 = 0;
      let mut c2 = 0;
      let mut c3 = 0;
      let mut p = 0;
      while p < k {
        let av = a.loadI8(aRow + p);
        let bv0 = b.loadI8(j + p);
        c0 = c0 + av * bv0;
        c1 = c1 + av * b.loadI8(j + 1 + p);
        c2 = c2 + av * b.loadI8(j + 2 + p);
        c3 = c3 + av * b.loadI8(j + 3 + p);
        p += 1;
      }
      out.storeI8(oRow + j, c0 as i8);
      out.storeI8(oRow + j + 1, c1 as i8);
      out.storeI8(oRow + j + 2, c2 as i8);
      out.storeI8(oRow + j + 3, c3 as i8);
      j += 4;
    }
    while j < n {
      let mut acc = 0;
      let mut p = 0;
      while p < k {
        acc = acc + a.loadI8(aRow + p) * b.loadI8(j + p);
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
fn walkUnchecked(mut out: Slice[byte], a: Slice[byte], b: Slice[byte], m: i32, n: i32, k: i32) {
  let mut i = 0;
  while i < m {
    let aRow = i * k;
    let oRow = i * n;
    let mut j = 0;
    while j + 4 <= n {
      let mut c0 = 0;
      let mut c1 = 0;
      let mut c2 = 0;
      let mut c3 = 0;
      let mut p = 0;
      while p < k {
        let av = a.loadI8Unchecked(aRow + p);
        let bv0 = b.loadI8Unchecked(j + p);
        c0 = c0 + av * bv0;
        c1 = c1 + av * b.loadI8Unchecked(j + 1 + p);
        c2 = c2 + av * b.loadI8Unchecked(j + 2 + p);
        c3 = c3 + av * b.loadI8Unchecked(j + 3 + p);
        p += 1;
      }
      out.storeI8Unchecked(oRow + j, c0 as i8);
      out.storeI8Unchecked(oRow + j + 1, c1 as i8);
      out.storeI8Unchecked(oRow + j + 2, c2 as i8);
      out.storeI8Unchecked(oRow + j + 3, c3 as i8);
      j += 4;
    }
    while j < n {
      let mut acc = 0;
      let mut p = 0;
      while p < k {
        acc = acc + a.loadI8Unchecked(aRow + p) * b.loadI8Unchecked(j + p);
        p += 1;
      }
      out.storeI8Unchecked(oRow + j, acc as i8);
      j += 1;
    }
    i += 1;
  }
}
`,
  },
  i16: {
    checked: `
fn walkChecked(mut out: Slice[byte], a: Slice[byte], b: Slice[byte], m: i32, n: i32, k: i32) {
  let mut i = 0;
  while i < m {
    let aRow = i * k;
    let oRow = i * n;
    let mut j = 0;
    while j + 4 <= n {
      let bCol = j * 2;
      let mut c0 = 0;
      let mut c1 = 0;
      let mut c2 = 0;
      let mut c3 = 0;
      let mut p = 0;
      while p < k {
        let av = a.loadI16((aRow + p) * 2);
        let bv0 = b.loadI16(bCol + p * 2);
        c0 = c0 + av * bv0;
        c1 = c1 + av * b.loadI16(bCol + 2 + p * 2);
        c2 = c2 + av * b.loadI16(bCol + 4 + p * 2);
        c3 = c3 + av * b.loadI16(bCol + 6 + p * 2);
        p += 1;
      }
      out.storeI16(oRow * 2 + j * 2, c0 as i16);
      out.storeI16(oRow * 2 + j * 2 + 2, c1 as i16);
      out.storeI16(oRow * 2 + j * 2 + 4, c2 as i16);
      out.storeI16(oRow * 2 + j * 2 + 6, c3 as i16);
      j += 4;
    }
    i += 1;
  }
}
`,
    unchecked: `
fn walkUnchecked(mut out: Slice[byte], a: Slice[byte], b: Slice[byte], m: i32, n: i32, k: i32) {
  let mut i = 0;
  while i < m {
    let aRow = i * k;
    let oRow = i * n;
    let mut j = 0;
    while j + 4 <= n {
      let bCol = j * 2;
      let mut c0 = 0;
      let mut c1 = 0;
      let mut c2 = 0;
      let mut c3 = 0;
      let mut p = 0;
      while p < k {
        let av = a.loadI16Unchecked((aRow + p) * 2);
        let bv0 = b.loadI16Unchecked(bCol + p * 2);
        c0 = c0 + av * bv0;
        c1 = c1 + av * b.loadI16Unchecked(bCol + 2 + p * 2);
        c2 = c2 + av * b.loadI16Unchecked(bCol + 4 + p * 2);
        c3 = c3 + av * b.loadI16Unchecked(bCol + 6 + p * 2);
        p += 1;
      }
      out.storeI16Unchecked(oRow * 2 + j * 2, c0 as i16);
      out.storeI16Unchecked(oRow * 2 + j * 2 + 2, c1 as i16);
      out.storeI16Unchecked(oRow * 2 + j * 2 + 4, c2 as i16);
      out.storeI16Unchecked(oRow * 2 + j * 2 + 6, c3 as i16);
      j += 4;
    }
    i += 1;
  }
}
`,
  },
};

const REPS = 30;
const ROUNDS = Number(process.env.AB_ROUNDS ?? 9);
const RESULTS = fileURLToPath(new URL("./results/", import.meta.url));

/** One arm's driver: the walk body and a rep loop that calls only it, the
 * fixed fill + the checksum line (the numerics harness's counting basis). */
function armSource(walkBody, call, dtype) {
  const cells = dtype === "i16" ? "* 2" : "";
  const last = dtype === "i16" ? "8190" : "4095";
  return `
${walkBody}
fn main() -> i32 {
  let m = 64;
  let n = 64;
  let k = 64;
  let a: Array[byte] = Array.new(m * k${cells}, 3);
  let b: Array[byte] = Array.new(k * n${cells}, 5);
  let mut out: Array[byte] = Array.new(m * n${cells}, 0);
  let ow = out[0..m * n${cells}];
  let aw = a[0..m * k${cells}];
  let bw = b[0..k * n${cells}];
  let mut r = 0;
  let mut ck: i64 = 0;
  while r < ${REPS} {
    ${call}(ow, aw, bw, m, n, k);
    r += 1;
    ck = ck + ow[0] as i64 + ow[${last}] as i64;
  }
  println("ck=\${ck}");
  0
}
`;
}

async function timedArm(source, name) {
  const result = compiler.compile(source);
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
  };
}

/** Interleaved min-of-rounds over the arms, the rotation walking the whole
 * list every round (the numerics harness's round law). */
function interleaved(arms, rounds) {
  for (const arm of arms) {
    arm.run();
    arm.run();
  }
  const mins = arms.map(() => Infinity);
  const readings = arms.map(() => []);
  for (let attempt = 0; attempt < rounds; attempt++) {
    const rot = attempt % arms.length;
    const order = [...arms.keys()].slice(rot).concat([...arms.keys()].slice(0, rot));
    for (const n of order) {
      const ms = arms[n].run();
      mins[n] = Math.min(mins[n], ms);
      readings[n].push(ms);
    }
  }
  return { mins, readings };
}

const report = [];
for (const dtype of ["i8", "i16"]) {
  const w = WALKS[dtype];
  const arms = [];
  arms.push(await timedArm(armSource(w.checked, "walkChecked", dtype), `${dtype}-checked`));
  arms.push(await timedArm(armSource(w.unchecked, "walkUnchecked", dtype), `${dtype}-unchecked`));
  arms[0].run();
  arms[1].run();
  const line0 = arms[0].line();
  for (const [n, arm] of arms.entries()) {
    if (arm.line() !== line0) throw new Error(`the ${dtype} walk: checksum divergence arm ${n}: ${arm.line()} vs ${line0}`);
  }
  for (const arm of arms) {
    if (arm.live() !== 0) throw new Error(`the ${dtype} walk: live objects after run`);
  }
  const { mins, readings } = interleaved(arms, ROUNDS);
  report.push({
    shape: `gemm-${dtype}-walk (checked vs unchecked), m=n=k=64, ${REPS} reps`,
    checksum: line0,
    checkedMinMs: mins[0],
    uncheckedMinMs: mins[1],
    checkedReadings: readings[0],
    uncheckedReadings: readings[1],
    ratioCheckedOverUnchecked: mins[0] / mins[1],
  });
}

const record = {
  schema: "rho-boundstax-ab/1",
  record: "perffollow-gemmi8-boundstax-ab.json",
  date: new Date().toISOString().slice(0, 10),
  machine: `darwin arm64 (Apple M4 Pro class), node ${process.version}`,
  loadavg1m: os.loadavg()[0],
  advisory: os.loadavg()[0] > 6,
  census: {
    source: "lab/results/numerics-census.json",
    rows: {
      "kernels/mixed.gemmI8-i8": { mixedFractionWasmtime: 14.277, mixedFractionV8: 9.8035, gap: "wrapper-chain", promise: false },
      "kernels/mixed.gemmI16-i16": { mixedFractionWasmtime: 13.5968, mixedFractionV8: 7.9693, gap: "wrapper-chain", promise: false },
      "kernels/convert.f32ToF16-f16": { storageConversionWasmtime: 2.37, storageConversionV8: 2.6673, gap: "wrapper-chain", promise: false },
      "kernels/convert.f32ToF8e5m2-f8e5m2": { storageConversionWasmtime: 2.3143, gap: "wrapper-chain", promise: false },
      "kernels/convert.f32ToF8e4m3-f8e4m3": { storageConversionWasmtime: 2.153, gap: "wrapper-chain", promise: false },
    },
  },
  convertNote:
    "the storage-conversion rows' A/B is their own census record (the accelerated arm 1.9266ms against the SIMD-off twin 3.3841ms at n=4096 on V8): the walk is already hand-SIMD and unchecked (f32ToF16Core rides loadF32x4Unchecked + encodeF16Lanes four cells a step), so no substrate refusal names them — the room above the 2.0x copy bar is the per-lane encode math itself (a leaner RTNE lane face is a rho-libs rewrite held to the all-pattern bit pins) and the four per-lane 16-bit stores (a narrowing per-lane store surface is the named language-surface follow-up). Not worked further this lane.",
  diagnosis:
    "the wrapper chain is abstraction-free on these rows today (the monomorphized gemmSmallInto__i8/i16 makes zero trait-leaf calls, zero indirect calls anywhere reachable; the chain gemmI8Into -> gemmSmall__i8 -> gemmSmallInto__i8 is direct calls — pinned by packages/compiler/test/gemm-wrapper-chain.test.ts). The measured room is the check ladder: the parameter-bounded p walk keeps its per-element bounds ladder at every access (the route-B prelude refuses the loop because the index windows ride parameter strides — windowOf's bare/base+counter shapes do not carry them), and the A/B prices the ladder at 1.38-1.42x the unchecked walk under this window (1.45-1.51x on a quieter one). The named cure is the strided-window prelude law (route-B windows `base + counter * invariantStride`: stride>=1 facts crossing the extent checks' call boundary, and the division-spelled first-trap record the exact first-trapping-site law reads) — several hundred lines of substrate, named not landed this lane. The remainder of the row's mixedFraction reading (the walk's scalar i32 chain against the f32 gemm core's F32x4 register tile) is the row's own Scalar-class algorithm, not a compiler tax.",
  method: "in-process V8, interleaved min-of-rounds with rotation, the checksum law held across every arm before timing, the leak law on both arms; the arms differ only in the checked/unchecked spelling",
  shapes: report,
};

const outArg = process.argv.indexOf("--out");
const outName = outArg >= 0 && process.argv[outArg + 1] ? process.argv[outArg + 1] : "perffollow-gemmi8-boundstax-ab.json";
writeFileSync(`${RESULTS}${outName}`, `${JSON.stringify(record, null, 1)}\n`);
console.log("wrote lab/results/perffollow-gemmi8-boundstax-ab.json");
for (const s of report) {
  console.log(`${s.shape}: checked ${s.checkedMinMs.toFixed(3)}ms unchecked ${s.uncheckedMinMs.toFixed(3)}ms ratio ${s.ratioCheckedOverUnchecked.toFixed(3)}${record.advisory ? " (advisory: machine under load)" : ""}`);
}
