// The acquittal walk's extension probes (2026-12-23 lane, post-merge):
// two quadratic candidates flagged by inspection in the widen99 landings —
// the hoist stage-C per-receiver judge and the escape merge recognition's
// per-carrier scans — measured before and after their fixes with the lane's
// method: direct drive of the compiled pass functions from
// packages/compiler/dist, hand-built worst-case IR shapes, one process,
// sizes back-to-back, only RATIOS stand (no wall-clock absolutes).
//
// Unlike the original stress.mjs (whose passes carry fixed overhead that
// compresses a linear pass to ~1.4-3x per 10x input), these two passes are
// thin walks, so the harness measures PASS-ONLY (inputs pre-built outside
// the timed closure) and reads the verdict from the growth EXPONENT: a
// linear pass reads ~10x per 10x (exponent 1.0); the verdict line sits at
// exponent 1.5 (>= 32x per 10x, or >= 8x per 4x sweep step). Each candidate
// also runs a 250 / 1000 / 4000 sweep (two 4x steps) whose two ratios name
// the curve; JIT warm-up is paid before the first timed leg.

import { performance } from "node:perf_hooks";
import { hoistInvariantAccess } from "../../packages/compiler/dist/src/hoist.js";
import { promoteNonEscapingStructs } from "../../packages/compiler/dist/src/escape.js";

const gcAvailable = typeof globalThis.gc === "function";

const I32 = { kind: "prim", name: "i32", wasm: "i32", heap: false };
const ARRAY_I32 = { kind: "array", elem: I32 };
const STRUCT_T = {
  kind: "struct",
  def: { kind: "struct", name: "P", nameSpan: { start: 0, end: 0 }, fields: [], size: 16, typeId: 7 },
};

function baseModule(funcs) {
  return {
    structs: [STRUCT_T.def],
    enums: [],
    funcs,
    stringPool: { bytes: new Uint8Array(0), entries: new Map() },
    constPool: { base: 4096, objects: [] },
  };
}

// ------------------------------------------- A. hoist stage-C per-receiver judge --
// One while loop whose body carries S element-set sites on S distinct array
// receivers (each a parameter, borrowRecv set — the rc-insert shape) and J
// user calls whose single argument is a struct-typed param (heap, but type-
// disjoint from every receiver — the judge's full sites-times-judged walk
// runs without a poison short-cut). The judge was the only superlinear term
// in the pass: the scan and the write-count walk are linear.
function hoistModule(s, j) {
  const locals = [];
  const recv = [];
  for (let k = 0; k < s; k++) {
    recv.push(locals.length);
    locals.push({ index: locals.length, name: `a${k}`, type: ARRAY_I32, wasm: "i32", heap: true, isParam: true, isTemp: false });
  }
  const p = locals.length;
  locals.push({ index: p, name: "p", type: STRUCT_T, wasm: "i32", heap: true, isParam: true, isTemp: false });
  const i = locals.length;
  locals.push({ index: i, name: "i", type: I32, wasm: "i32", heap: false, isParam: false, isTemp: false });
  const v = locals.length;
  locals.push({ index: v, name: "v", type: I32, wasm: "i32", heap: false, isParam: false, isTemp: false });
  const body = [];
  for (let k = 0; k < s; k++) {
    body.push({ k: "call", func: "rho_array_set", args: [recv[k], i, v], borrowRecv: true });
  }
  for (let t = 0; t < j; t++) {
    body.push({ k: "call", func: `user_helper${t % 8}`, args: [p] });
  }
  const cond = locals.length;
  locals.push({ index: cond, name: "go", type: I32, wasm: "i32", heap: false, isParam: false, isTemp: false });
  const fn = {
    name: "main",
    params: locals.filter((l) => l.isParam),
    locals,
    retType: I32,
    wasmRet: "i32",
    body: [
      { k: "const", dst: i, wasm: "i32", value: 0 },
      { k: "const", dst: cond, wasm: "i32", value: 1 },
      { k: "while", condInstrs: [], cond, body },
      { k: "const", dst: cond, wasm: "i32", value: 0 },
      { k: "return", src: cond },
    ],
  };
  return baseModule([fn]);
}

// --------------------------------------- B. escape merge recognition per-carrier scans --
// C merge carriers, each: a bare declare, an if/else whose LAST instruction in
// each arm is an unpaired allocStruct into the carrier (two arms — the write
// count matches), and one binding declare after the if. The recognition ran
// one bare-declare scan and one full-body bindings scan PER carrier, so the
// pair cost O(C x B) on a body of B ~ 10 x C instructions.
function escapeModule(c) {
  const locals = [];
  const body = [];
  const carrier = [];
  for (let k = 0; k < c; k++) {
    const cl = locals.length;
    locals.push({ index: cl, name: `c${k}`, type: I32, wasm: "none", heap: false, isParam: false, isTemp: false });
    carrier.push(cl);
  }
  for (let k = 0; k < c; k++) {
    const home = locals.length;
    locals.push({ index: home, name: `h${k}`, type: I32, wasm: "none", heap: false, isParam: false, isTemp: false });
    const t = locals.length;
    locals.push({ index: t, name: `t${k}`, type: I32, wasm: "i32", heap: false, isParam: false, isTemp: false });
    body.push({ k: "const", dst: t, wasm: "i32", value: 1 });
    body.push({ k: "declareLocal", local: carrier[k] });
    body.push({
      k: "if",
      cond: t,
      then: [{ k: "allocStruct", dst: carrier[k], typeId: 7, size: 16, fields: [] }],
      else: [{ k: "allocStruct", dst: carrier[k], typeId: 7, size: 16, fields: [] }],
    });
    body.push({ k: "declareLocal", local: home, init: carrier[k] });
    body.push({ k: "const", dst: t, wasm: "i32", value: 2 });
    body.push({ k: "binop", dst: t, op: "add", wasm: "i32", lhs: t, rhs: t });
  }
  const fn = {
    name: "main",
    params: [],
    locals,
    retType: I32,
    wasmRet: "none",
    body: [...body, { k: "return" }],
  };
  return baseModule([fn]);
}

// ------------------------------------------------------------------ report --

function timeOne(pass, input) {
  if (gcAvailable) globalThis.gc();
  const t0 = performance.now();
  pass(input);
  return performance.now() - t0;
}

/** Pair + sweep for one candidate: the pair names the 10x ratio, the sweep
 * (two 4x steps) names the curve; verdict by exponent >= 1.5. */
function probe(name, pass, build, small, large, warm) {
  warm(pass, build); // pay JIT warm-up untimed
  const t1 = timeOne(pass, build(small));
  const t2 = timeOne(pass, build(large));
  const pairRatio = t2 / t1;
  const sweep = [];
  let superlinear = false;
  let prev = timeOne(pass, build(250));
  for (const n of [1000, 4000]) {
    const cur = timeOne(pass, build(n));
    const step = cur / prev;
    sweep.push({ n, ms: Math.round(cur * 100) / 100, per4x: Math.round(step * 100) / 100 });
    if (step >= 8) superlinear = true; // exponent >= 1.5 per 4x
    prev = cur;
  }
  return {
    candidate: name,
    pair: {
      small: { n: small, ms: Math.round(t1 * 100) / 100 },
      large: { n: large, ms: Math.round(t2 * 100) / 100 },
      ratioPer10x: Math.round(pairRatio * 100) / 100,
    },
    sweep,
    verdict: superlinear ? "SUPERLINEAR (quadratic candidate)" : "linear-band",
    loadNote: "ratio of back-to-back runs in one process, pass-only (inputs pre-built), never an absolute; verdict line at exponent 1.5 (8x per 4x sweep step)",
  };
}

const results = [];
results.push(probe(
  "hoist-stageC-judge",
  hoistInvariantAccess,
  (n) => hoistModule(n, n),
  100,
  1000,
  (pass, build) => pass(build(50, 50)),
));
results.push(probe(
  "escape-merge-recognition",
  promoteNonEscapingStructs,
  (n) => escapeModule(n),
  200,
  2000,
  (pass, build) => pass(build(100)),
));

console.log(JSON.stringify({ gc: gcAvailable, results }, null, 2));
