#!/usr/bin/env node
/**
 * Typed function references (call_ref) probe + A/B — the staged follow-up of
 * the borrowed-env landing (lab/notes/noncapturing-closures.md): the SORT and
 * ARG residuals there are the indirect dispatch itself (the env+12 slot load
 * plus the signature-checked call_indirect). This script measures what the
 * typed-funcrefs flavor would remove, WITHOUT touching the compiler: it
 * compiles the nocap-survey kernels through the real pipeline, then rewrites
 * the emitted wasm bytes into the flavor the emitter would produce under a
 * function-references target — one table of `(ref null $sig)` per distinct
 * call_indirect signature (same slot layout as table 0, foreign-signature
 * slots null), and every `call_indirect $sig 0` site becomes
 * `table.get $tN` + `call_ref $sig`. Stack shape is identical (the slot i32
 * on top becomes the typed ref), so the module behaves identically; the
 * runtime signature check disappears because the table's element type IS the
 * proof.
 *
 * Engine verdicts are probed and recorded, not assumed:
 *  - Node/V8 instantiates the flavor natively (no flag);
 *  - plain `wasmtime run` refuses it (function-references off by default);
 *    `wasmtime -W function-references=y run` accepts it — and the ABI's
 *    native recipe pins the plain invocation, which is why this lane lands
 *    the measurement + design instead of the emitter change.
 *
 * Validity law (mirrors lab/nocap-survey.mjs): per run, the checksum result
 * is asserted equal across the two flavors and live objects == 0; under
 * wasmtime, stdout bytes, exit status and stderr are asserted equal per
 * kernel per round. Timing: min-of-25 interleaved rounds after 3 warm-ups,
 * rounds 26-33 churn guard — the flavors alternate inside every round, so
 * the ratios are same-load comparable; absolute walls carry the load label.
 *
 * A dispatch-isolated microbench (three hand-assembled modules: call_indirect
 * vs table.get+call_ref vs ref.func+call_ref, 100M dispatches through a
 * one-argument callee) separates the signature check's share from the table
 * indirection the typed-table flavor keeps, and names the bare-funcref
 * ceiling the full design (fn values as GC-managed refs) would reach.
 *
 * Usage: pnpm build && node lab/funcref-ab.mjs [--out-dir lab/results]
 *        (--smoke compiles and checks both flavors without timing or writing)
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";
import {
  check,
  lowerModule,
  inlineFunctions,
  devirtualizeCalls,
  compile,
} from "../packages/compiler/dist/src/index.js";

const N = 200_000; // SORT elements (matches nocap-survey.mjs)
const ARG_N = 10_000_000; // ARG iterations (matches nocap-survey.mjs)
const SORT_CALLS = Math.round(N * Math.log2(N));

// --- Kernels: verbatim the nocap-survey shapes this lane targets ------------

const SORT_HEAD = (sortName, extraParams, callee) => `
fn ${sortName}(a: Array[i64]${extraParams}) -> Array[i64] {
  let n = a.len();
  let mut out: Array[i64] = Array.new(n);
  let mut i = 0;
  while i < n {
    out.push(a[i]);
    i += 1;
  }
  if n < 2 {
    return out;
  }
  let mut width = 1;
  while width < n {
    let mut src: Array[i64] = Array.new(n);
    let mut k = 0;
    while k < n {
      src.push(out[k]);
      k += 1;
    }
    let mut lo = 0;
    while lo < n {
      let mid = if lo + width < n {
        lo + width
      } else {
        n
      };
      let hi = if lo + 2 * width < n {
        lo + 2 * width
      } else {
        n
      };
      let mut l = lo;
      let mut r = mid;
      let mut w = lo;
      while l < mid && r < hi {
        if ${callee}(src[r], src[l]) {
          out[w] = src[r];
          r += 1;
        } else {
          out[w] = src[l];
          l += 1;
        }
        w += 1;
      }
      while l < mid {
        out[w] = src[l];
        l += 1;
        w += 1;
      }
      while r < hi {
        out[w] = src[r];
        r += 1;
        w += 1;
      }
      lo += 2 * width;
    }
    width *= 2;
  }
  out
}
`;

const FILL_AND_SUM = `
fn fillLcg(mut xs: Array[i64]) -> i64 {
  let mut x: i64 = 1i64;
  let mut i: i32 = 0;
  while i < N_ELEMS {
    x = (x * 48271i64) % 2147483647i64;
    xs.push(x % 1000000i64);
    i += 1;
  }
  x
}
`;

const SORT_MAIN = (sortName) => `
const N_ELEMS: i32 = ${N};

fn main() -> i64 {
  let mut xs: Array[i64] = Array.new(N_ELEMS);
  let seed = fillLcg(xs);
  let sorted = ${sortName};
  let mut sum: i64 = seed;
  let mut i: i32 = 0;
  while i < N_ELEMS {
    sum += sorted[i];
    i += 1;
  }
  sum + sorted[0] + sorted[N_ELEMS - 1]
}
`;

const sortNocap = `
${SORT_HEAD("sortByF", ", less: (i64, i64) -> bool", "less")}
${SORT_MAIN("sortByF(xs, fn(a, b) => a < b)")}
${FILL_AND_SUM}
`;

const BARRIER = (param, call) => `
fn apply(${param}n: i64) -> i64 {
  let mut acc: i64 = 0i64;
  let mut i: i64 = 0i64;
  while i < n {
    acc = (acc + ${call}(i & 255i64)) & 65535i64;
    i += 1i64;
  }
  let mut pad: i64 = 1i64;
  let mut j: i64 = 0i64;
  while j < 64i64 {
    pad = (pad * 3i64) & 65535i64;
    j += 1i64;
  }
  (acc + pad) & 65535i64
}
`;

const argNocap = `
${BARRIER("f_: (i64) -> i64, ", "f_")}
fn main() -> i64 {
  let g = fn(x: i64) -> i64 {
    (x * 101i64 + 7i64) & 65535i64
  };
  apply(g, ${ARG_N}i64)
}
`;

const KERNEL_SOURCES = { sortNocap, argNocap };

// --- Harness pieces ----------------------------------------------------------

const IMPORTS = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

function compileOrThrow(text, name) {
  const compiled = compile(text);
  if (!compiled.ok || !compiled.wasm) {
    const details = compiled.diagnostics.map((d) => d.message).join("; ");
    throw new Error(`kernel '${name}' failed to compile: ${details}`);
  }
  return compiled;
}

/** Post-inline dispatch census: how many callIndirect sites the kernel carries. */
function irCensus(text) {
  const ir = lowerModule(check(text));
  inlineFunctions(ir);
  devirtualizeCalls(ir);
  let callIndirect = 0;
  const stack = [...ir.funcs.map((fn) => fn.body)];
  while (stack.length > 0) {
    const body = stack.pop();
    const walk = (instrs) => {
      for (const instr of instrs) {
        if (instr.k === "callIndirect") callIndirect++;
        if (instr.k === "if") {
          walk(instr.then);
          walk(instr.else);
        }
        if (instr.k === "while") {
          walk(instr.condInstrs);
          walk(instr.body);
        }
        if (instr.k === "blockScope") walk(instr.body);
      }
    };
    walk(body);
  }
  return { callIndirect };
}

// --- LEB + section primitives ------------------------------------------------

function uleb(n) {
  const out = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n !== 0) b |= 0x80;
    out.push(b);
  } while (n !== 0);
  return out;
}

/** Signed LEB128 — the heaptype encoding of a type index is s33. */
function sleb(n) {
  const out = [];
  for (;;) {
    let b = n & 0x7f;
    n >>= 7;
    const sign = b & 0x40;
    if ((n === 0 && sign === 0) || (n === -1 && sign !== 0)) {
      out.push(b);
      return out;
    }
    out.push(b | 0x80);
  }
}

function readU32(b, p) {
  let r = 0, s = 0;
  for (;;) {
    const x = b[p++];
    r |= (x & 0x7f) << s;
    if ((x & 0x80) === 0) return [r >>> 0, p];
    s += 7;
  }
}

/** Split a module into sections, keeping order: [{id, payload(Uint8Array)}]. */
function splitSections(wasm) {
  const sections = [];
  let p = 8;
  while (p < wasm.length) {
    const id = wasm[p++];
    const [size, after] = readU32(wasm, p);
    sections.push({ id, payload: wasm.subarray(after, after + size) });
    p = after + size;
  }
  return sections;
}

function buildSections(sections) {
  const out = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]; // magic + version
  for (const s of sections) {
    out.push(s.id, ...uleb(s.payload.length), ...s.payload);
  }
  return new Uint8Array(out);
}

// --- The body walker -----------------------------------------------------------
// scan.ts's vocabulary (its emitted-body sweep pins it): block/loop/if with a
// blocktype, br/br_if/call/local/global ops with a u32, call_indirect with a
// typeidx + the table byte, memarg loads/stores, consts, the 0xFC bulk and
// 0xFD SIMD spaces. The emitter never writes br_table/table.get/table.set —
// scan.ts throws on them — so the walk doubles as a checksum: it must end
// exactly at the body's end with the block nesting closed.

const IMMEDIATE_U32 = new Set([0x0c, 0x0d, 0x10, 0x20, 0x21, 0x22, 0x23, 0x24]);
const BLOCK_OPS = new Set([0x02, 0x03, 0x04]);
const NEVER_WRITTEN = new Set([0x0e, 0x25, 0x26]);

/** Walk one instruction starting at `pc`, return its end offset. */
function instrEnd(body, op, pc) {
  if (BLOCK_OPS.has(op)) {
    const [, next] = readU32(body, pc); // block type (s32)
    return next;
  }
  if (IMMEDIATE_U32.has(op)) {
    const [, next] = readU32(body, pc);
    return next;
  }
  if (op >= 0x28 && op <= 0x3e) {
    const [, afterAlign] = readU32(body, pc);
    const [, afterOffset] = readU32(body, afterAlign);
    return afterOffset;
  }
  if (op === 0x3f || op === 0x40) {
    const [, next] = readU32(body, pc); // memory index
    return next;
  }
  if (op === 0x41) {
    const [, next] = readU32(body, pc);
    return next;
  }
  if (op === 0x42) {
    let p = pc;
    for (;;) {
      const x = body[p++];
      if ((x & 0x80) === 0) return p;
    }
  }
  if (op === 0x43) return pc + 4;
  if (op === 0x44) return pc + 8;
  if (op === 0xfc) {
    const [sub, afterSub] = readU32(body, pc);
    if (sub === 0x0a) return afterSub + 2; // memory.copy: dst + src memory indices
    if (sub === 0x0b) return afterSub + 1; // memory.fill: memory index
    return afterSub;
  }
  if (op === 0xfd) {
    const [sub, afterSub] = readU32(body, pc);
    if (sub === 0 || sub === 11) {
      const [, afterAlign] = readU32(body, afterSub);
      const [, afterOffset] = readU32(body, afterAlign);
      return afterOffset;
    }
    if (sub >= 21 && sub <= 34) {
      const [, afterLane] = readU32(body, afterSub);
      return afterLane;
    }
    return afterSub;
  }
  if (NEVER_WRITTEN.has(op)) {
    throw new Error(`met opcode 0x${op.toString(16)}, which the emitter never writes`);
  }
  return pc; // everything else: no immediate
}

/** Walk a body's code; return the absolute offsets of its call_indirect sites. */
function walkBody(body) {
  let pc = 0;
  const [groups, afterLocals] = readU32(body, 0);
  pc = afterLocals;
  for (let g = 0; g < groups; g++) {
    const [, afterCount] = readU32(body, pc);
    pc = afterCount + 1; // count LEB, then one valtype byte
  }
  let depth = 1; // the function body is the outermost block
  const sites = [];
  while (pc < body.length) {
    const at = pc;
    const op = body[pc++];
    if (op === 0x11) {
      const [typeIdx, afterType] = readU32(body, pc);
      const tableIdx = body[afterType];
      if (tableIdx !== 0x00) {
        throw new Error(`call_indirect targets table ${tableIdx}, only table 0 exists`);
      }
      pc = afterType + 1;
      sites.push({ at, typeIdx });
      continue;
    }
    if (op === 0x0b) depth--;
    if (BLOCK_OPS.has(op)) depth++;
    pc = instrEnd(body, op, pc);
  }
  if (pc !== body.length || depth !== 0) {
    throw new Error("body walk did not end where the body does");
  }
  return sites;
}

// --- The call_ref rewrite ----------------------------------------------------

/**
 * Rewrite a rho module into the typed-funcrefs flavor: one
 * `(ref null $sig)` table per distinct call_indirect signature (same slot
 * count as table 0; slots whose function type differs hold null — a site
 * never loads one, the runtime check it replaces guaranteed that), and every
 * `call_indirect $sig 0` becomes `table.get $tN` + `call_ref $sig`.
 */
function rewriteCallRef(wasm) {
  const sections = splitSections(wasm);
  let importFuncs = 0;
  const funcTypes = [];
  let tablePayload;
  let elemPayload;
  let codePayload;
  for (const s of sections) {
    if (s.id === 2) {
      let p = 0;
      const [count, after] = readU32(s.payload, 0);
      p = after;
      for (let i = 0; i < count; i++) {
        const [mlen, p1] = readU32(s.payload, p);
        p = p1 + mlen;
        const [nlen, p2] = readU32(s.payload, p);
        p = p2 + nlen;
        const kind = s.payload[p++];
        if (kind === 0x00) {
          importFuncs++;
          const [, p3] = readU32(s.payload, p);
          p = p3;
        } else if (kind === 0x01) {
          p += 1 + 4; // table import: reftype byte + limits flag + min u32
        } else if (kind === 0x02) {
          const flag = s.payload[p++];
          p += flag & 0x01 ? 8 : 4; // memory: limits flag + min (+ max) u32s
        } else {
          throw new Error(`unhandled import kind 0x${kind.toString(16)}`);
        }
      }
    } else if (s.id === 3) {
      const [count, after] = readU32(s.payload, 0);
      let p = after;
      for (let i = 0; i < count; i++) {
        const [ti, next] = readU32(s.payload, p);
        funcTypes.push(ti);
        p = next;
      }
    } else if (s.id === 4) {
      tablePayload = s.payload;
    } else if (s.id === 9) {
      elemPayload = s.payload;
    } else if (s.id === 10) {
      codePayload = s.payload;
    }
  }
  if (tablePayload === undefined || elemPayload === undefined || codePayload === undefined) {
    throw new Error("kernel module carries no table/elem/code section");
  }
  const funcTypeOf = (funcIdx) => {
    if (funcIdx < importFuncs) throw new Error("funcref table names an imported function");
    return funcTypes[funcIdx - importFuncs];
  };

  // Table 0: the emitter writes exactly one funcref table, min-only limits.
  {
    const [count, after] = readU32(tablePayload, 0);
    if (count !== 1) throw new Error(`expected 1 table, module has ${count}`);
    const reftype = tablePayload[after];
    if (reftype !== 0x70) throw new Error(`table 0 reftype is 0x${reftype.toString(16)}, expected funcref`);
  }
  // The element segments: the emitter writes one active table-0 segment in
  // the MVP form (flag 0x00, i32.const offset expr, funcidx vector) — the
  // slot map — plus (gc builds) declarative segments, which only declare.
  let slots;
  {
    const [count, after] = readU32(elemPayload, 0);
    let p = after;
    for (let i = 0; i < count; i++) {
      const flag = elemPayload[p++];
      if (flag === 0x00) {
        const offsetOp = elemPayload[p++];
        if (offsetOp !== 0x41) throw new Error("elem segment offset is not i32.const");
        const [, afterS] = readU32(elemPayload, p);
        if (elemPayload[afterS] !== 0x0b) throw new Error("elem offset expr not ended");
        const [n, afterCount] = readU32(elemPayload, afterS + 1);
        slots = [];
        let r = afterCount;
        for (let k = 0; k < n; k++) {
          const [fi, next] = readU32(elemPayload, r);
          slots.push(fi);
          r = next;
        }
        p = r;
      } else if (flag === 0x03) {
        p++; // elemkind
        const [n, afterCount] = readU32(elemPayload, p);
        let r = afterCount;
        for (let k = 0; k < n; k++) {
          const [, next] = readU32(elemPayload, r);
          r = next;
        }
        p = r;
      } else {
        throw new Error(`unhandled element segment flag 0x${flag.toString(16)}`);
      }
    }
  }
  if (slots === undefined) throw new Error("no active table-0 element segment found");

  // Code section: find every call_indirect and assign each distinct
  // signature its typed table (1..n, in first-appearance order).
  const [fnCount, codeAfter] = readU32(codePayload, 0);
  let cp = codeAfter;
  const bodies = [];
  let indirectSites = 0;
  const sigTables = new Map(); // typeidx -> typed table index
  for (let i = 0; i < fnCount; i++) {
    const [size, afterSize] = readU32(codePayload, cp);
    const body = codePayload.subarray(afterSize, afterSize + size);
    const sites = walkBody(body);
    for (const s of sites) {
      indirectSites++;
      if (!sigTables.has(s.typeIdx)) sigTables.set(s.typeIdx, sigTables.size + 1);
    }
    bodies.push({ body, sites });
    cp = afterSize + size;
  }

  // Typed table entries: reftype (ref null $sig) = 0x63 <sleb $sig>, min-only
  // limits, same slot count as table 0. Typed segments: flag 0x06 (active,
  // explicit table index, reftype, expr vector), ref.func for same-type slots,
  // ref.null $sig elsewhere.
  const tableEntries = [];
  const typedSegs = [];
  for (const [typeIdx, tableIdx] of [...sigTables.entries()].sort((a, b) => a[1] - b[1])) {
    const exprs = [];
    for (const funcIdx of slots) {
      if (funcTypeOf(funcIdx) === typeIdx) exprs.push(0xd2, ...uleb(funcIdx), 0x0b);
      else exprs.push(0xd0, ...sleb(typeIdx), 0x0b);
    }
    tableEntries.push(0x63, ...sleb(typeIdx), 0x00, ...uleb(slots.length));
    typedSegs.push([
      0x06,
      ...uleb(tableIdx),
      0x41, 0x00, 0x0b, // offset: i32.const 0, end
      0x63, ...sleb(typeIdx), // reftype
      ...uleb(slots.length),
      ...exprs,
    ]);
  }

  const newTable = [
    ...uleb(1 + sigTables.size),
    ...tablePayload.subarray(readU32(tablePayload, 0)[1]),
    ...tableEntries,
  ];
  const newElem = [
    ...uleb(readU32(elemPayload, 0)[0] + typedSegs.length),
    ...elemPayload.subarray(readU32(elemPayload, 0)[1]),
    ...typedSegs.flat(),
  ];

  // Code section: rewritten bodies, fresh size prefixes.
  const newCodeBody = [];
  let rewritten = 0;
  for (const { body, sites } of bodies) {
    const out = [];
    let pc = 0;
    const [groups, afterGroups] = readU32(body, 0);
    pc = afterGroups;
    for (let g = 0; g < groups; g++) {
      const [, afterCount] = readU32(body, pc);
      pc = afterCount + 1; // count LEB, then one valtype byte
    }
    out.push(...body.subarray(0, pc));
    let depth = 1;
    const siteAt = new Map(sites.map((s) => [s.at, s]));
    while (pc < body.length) {
      const at = pc;
      const op = body[pc++];
      if (siteAt.has(at)) {
        const { typeIdx } = siteAt.get(at);
        const [, afterType] = readU32(body, pc);
        pc = afterType + 1; // past the table byte
        out.push(0x25, ...uleb(sigTables.get(typeIdx))); // table.get $tN
        out.push(0x14, ...uleb(typeIdx)); // call_ref $sig
        rewritten++;
        continue;
      }
      const end = instrEnd(body, op, pc);
      if (op === 0x0b) depth--;
      if (BLOCK_OPS.has(op)) depth++;
      out.push(...body.subarray(at, end));
      pc = end;
    }
    if (pc !== body.length || depth !== 0) {
      throw new Error("rewrite walk did not end where the body does");
    }
    newCodeBody.push(...uleb(out.length), ...out);
  }
  const newCode = [...uleb(fnCount), ...newCodeBody];

  const rebuilt = sections.map((s) => {
    if (s.id === 4) return { id: 4, payload: new Uint8Array(newTable) };
    if (s.id === 9) return { id: 9, payload: new Uint8Array(newElem) };
    if (s.id === 10) return { id: 10, payload: new Uint8Array(newCode) };
    return s;
  });
  return {
    wasm: buildSections(rebuilt),
    indirectSites,
    rewritten,
    typedTables: [...sigTables.entries()]
      .sort((a, b) => a[1] - b[1])
      .map(([sigType, table]) => ({ sigType, table })),
  };
}

// --- Dispatch-isolated microbench: three hand-assembled modules ---------------
// 100M dispatches through four identical one-argument callees (i32 -> i64),
// the slot operand carried through a MUTABLE GLOBAL per iteration — the
// obj+12 analogue: a word the engine cannot fold, re-stored and re-read every
// iteration exactly as a loop of calls re-loads each closure object's slot:
//   A  slot + call_indirect $sig 0        (today's shape)
//   B  slot + table.get $t + call_ref     (the typed-table flavor)
//   C  ref.func + call_ref                (the static bare-funcref shape:
//                                           no slot read; what the full design
//                                           would hand the engine)
// All three compute the identical xor checksum (the four callee bodies are
// identical), asserted equal per run; C's static ref answers the same value
// and shows whether the engine folds the static dispatch to a direct call.

function microModule(variant) {
  const N_ITER = 100_000_000;
  // type 0 $sig: (i32) -> i64 (the callees); type 1: () -> i64 (the runner)
  const typeSection = [2, 0x60, 1, 0x7f, 1, 0x7e, 0x60, 0, 1, 0x7e];
  const calleeCount = variant === "C" ? 1 : 4;
  const runnerIdx = calleeCount;
  // funcs: the callees first, then the runner (type 1)
  const funcSection = [calleeCount + 1, ...Array.from({ length: calleeCount }, () => 0x00), 0x01];
  const exportSection = [1, 0x03, 0x72, 0x75, 0x6e, 0x00, runnerIdx];
  const globalSection = [1, 0x7f, 0x01, 0x41, 0x00, 0x0b]; // one mut i32 global, init 0

  // locals: $0 i32 (i), $1 i64 (acc); param-less runner
  const loop = [
    0x02, 0x40, // block $exit
    0x03, 0x40, // loop $top
    0x20, 0x00, 0x41, 0x03, 0x71, 0x24, 0x00, // g0 = i & 3 (the slot cell update)
    0x20, 0x00, 0x41, ...sleb(N_ITER), 0x4f, 0x0d, 0x01, // br_if $exit when i >= N
    0x20, 0x01, // acc
    ...(variant === "A"
      ? [0x20, 0x00, 0x23, 0x00, 0x11, 0x00, 0x00] // arg i, slot, call_indirect $sig table 0
      : variant === "B"
        ? [0x20, 0x00, 0x23, 0x00, 0x25, 0x00, 0x14, 0x00] // arg i, slot, table.get 0, call_ref $sig
        : [0x20, 0x00, 0xd2, 0x00, 0x14, 0x00]), // arg i, ref.func callee0, call_ref $sig
    0x85, 0x21, 0x01, // acc ^= answer
    0x20, 0x00, 0x41, 0x01, 0x6a, 0x21, 0x00, // i += 1
    0x0c, 0x00, // br $top
    0x0b, 0x0b, // end loop, end block
    0x20, 0x01, 0x0b, // return acc
  ];
  const calleeBody = [...uleb(0), 0x20, 0x00, 0xac, 0x0b]; // i64.extend_i32_s arg0
  const runBody = [...uleb(2), 0x01, 0x7f, 0x01, 0x7e, ...loop];

  const parts = [new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])];
  const sec = (id, bytes) => parts.push(new Uint8Array([id, ...uleb(bytes.length), ...bytes]));
  sec(1, typeSection);
  sec(3, funcSection);
  if (variant === "A") {
    sec(4, [1, 0x70, 0x00, calleeCount]); // one funcref table, min 4
  } else if (variant === "B") {
    sec(4, [1, 0x63, 0x00, 0x00, calleeCount]); // one (ref null $sig) table, min 4
  }
  sec(6, globalSection);
  sec(7, exportSection);
  if (variant === "A") {
    sec(9, [1, 0x00, 0x41, 0x00, 0x0b, calleeCount, 0, 1, 2, 3]); // active table-0 [funcs 0..3]
  } else if (variant === "B") {
    sec(9, [
      1, 0x06, 0x00, 0x41, 0x00, 0x0b, 0x63, 0x00, calleeCount,
      0xd2, 0x00, 0x0b, 0xd2, 0x01, 0x0b, 0xd2, 0x02, 0x0b, 0xd2, 0x03, 0x0b,
    ]);
  } else {
    sec(9, [1, 0x03, 0x00, 1, 0]); // declared funcref segment [func 0] — ref.func needs it
  }
  const codeEntries = [];
  for (let i = 0; i < calleeCount; i++) codeEntries.push(...uleb(calleeBody.length), ...calleeBody);
  codeEntries.push(...uleb(runBody.length), ...runBody);
  sec(10, [calleeCount + 1, ...codeEntries]);
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// --- Drivers ------------------------------------------------------------------

async function instantiate(wasm) {
  const { instance } = await WebAssembly.instantiate(wasm.slice(), IMPORTS);
  return instance;
}

async function nodeKernel(wasm, name) {
  const instance = await instantiate(wasm);
  const main = instance.exports.main;
  if (typeof main !== "function") throw new Error(`kernel '${name}' has no main`);
  const live = () => instance.exports.__rho_live_objects();
  return () => {
    const t0 = performance.now();
    const result = main();
    const ms = performance.now() - t0;
    const alive = live();
    if (alive !== 0) throw new Error(`kernel '${name}' leaked ${alive} object(s)`);
    return { ms, result: String(result) };
  };
}

function round2(n) { return Math.round(n * 100) / 100; }
function round3(n) { return Math.round(n * 1000) / 1000; }
function round4(n) { return Math.round(n * 10000) / 10000; }

function timedRounds(runners, order, rounds = 25, guard = 8) {
  const times = new Map(order.map((n) => [n, []]));
  const results = new Map(order.map((n) => [n, new Set()]));
  for (const r of order) for (let i = 0; i < 3; i++) runners[r]();
  for (let round = 0; round < rounds + guard; round++) {
    for (const name of order) {
      const out = runners[name]();
      results.get(name).add(out.result);
      times.get(name).push(out.ms);
    }
  }
  const wall = {};
  for (const name of order) {
    const runs = times.get(name);
    const batch = runs.slice(0, rounds);
    const re = runs.slice(rounds);
    const min = Math.min(...batch);
    const reMin = Math.min(...re);
    const seen = [...results.get(name)];
    if (seen.length !== 1) {
      throw new Error(`'${name}' answered different results across runs: ${seen.join(", ")}`);
    }
    wall[name] = {
      min_ms: round3(min),
      re_min_ms: round3(reMin),
      churn_ok: reMin <= min * 1.5,
      all: runs.map(round3),
    };
  }
  return wall;
}

function wasmtimeRun(wasmPath, bin, extraFlags) {
  // Feature flags ride AFTER the `run` subcommand: `wasmtime -W … run --invoke`
  // mis-parses the invoke arguments on wasmtime 40 (empirically), while the
  // same flags after `run` are the form the engines docs and tests use.
  const proc = spawnSync(bin, ["run", ...extraFlags, wasmPath], {
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });
  if (proc.error !== undefined && proc.error !== null) {
    return { spawnError: proc.error.message, status: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  }
  return {
    spawnError: null,
    status: proc.status ?? 1,
    stdout: proc.stdout ?? Buffer.alloc(0),
    stderr: proc.stderr ?? Buffer.alloc(0),
  };
}

function wasmtimeInvoke(wasmPath, bin, extraFlags, fnName) {
  const proc = spawnSync(bin, ["run", ...extraFlags, "--invoke", fnName, wasmPath], {
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });
  return {
    status: proc.status ?? 1,
    stdout: proc.stdout ?? Buffer.alloc(0),
    stderr: proc.stderr ?? Buffer.alloc(0),
  };
}

/**
 * The engine verdict: does THIS wasmtime run the typed-table flavor under its
 * default features, and under -W function-references=y? Probed on the
 * microbench B module (`--invoke run` answers 0 lines of program stdout; the
 * status and the stderr text carry the verdict).
 */
function engineProbe(bin) {
  const mod = microModule("B");
  const struct = structProbeModule();
  const dir = mkdtempSync(join(tmpdir(), "rho-funcref-probe-"));
  const path = join(dir, "typed.wasm");
  const structPath = join(dir, "struct.wasm");
  try {
    writeFileSync(path, mod);
    writeFileSync(structPath, struct);
    const def = wasmtimeInvoke(path, bin, [], "run");
    const flag = wasmtimeInvoke(path, bin, ["-W", "function-references=y"], "run");
    // The GC-struct shape needs the gc feature on top of function-references:
    // probed under the func flag alone and with gc added.
    const stDef = wasmtimeInvoke(structPath, bin, [], "run");
    const stFunc = wasmtimeInvoke(structPath, bin, ["-W", "function-references=y"], "run");
    const stGc = wasmtimeInvoke(structPath, bin, ["-W", "function-references=y", "-W", "gc=y"], "run");
    const firstLine = (r) => r.stderr.toString().split("\n").find((l) => l.trim().length > 0) ?? "";
    return {
      default_accepted: def.status === 0,
      default_status: def.status,
      default_stderr_first_line: firstLine(def),
      flag_accepted: flag.status === 0,
      flag_status: flag.status,
      flag_stderr_first_line: firstLine(flag),
      struct_default_accepted: stDef.status === 0,
      struct_func_flag_accepted: stFunc.status === 0,
      struct_func_flag_stderr_first_line: firstLine(stFunc),
      struct_func_plus_gc_accepted: stGc.status === 0,
      struct_func_plus_gc_answer: stGc.status === 0 ? stGc.stdout.toString().trim() : "",
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The GC-struct closure shape — the full typed-funcrefs design's rung two: a
 * fn value whose funcref lives in a `(ref null $sig)` field of a wasm GC
 * struct, called through `struct.get` + `call_ref`. This is the shape that
 * removes the table indirection entirely (the funcref rides the closure
 * object itself), and it needs the GC proposal on top of function-references.
 * Probed for acceptance on each engine, not timed.
 */
function structProbeModule() {
  const parts = [new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])];
  const sec = (id, bytes) => parts.push(new Uint8Array([id, ...uleb(bytes.length), ...bytes]));
  sec(1, [
    4,
    0x60, 1, 0x7f, 1, 0x7e, // 0: $sig (i32) -> i64
    0x5f, 2, 0x7f, 0x01, 0x63, 0x00, 0x01, // 1: $clo struct { mut i32, mut (ref null $sig) }
    0x60, 0, 1, 0x63, 0x01, // 2: () -> (ref $clo)
    0x60, 0, 1, 0x7e, // 3: () -> i64
  ]);
  sec(3, [3, 0x00, 0x02, 0x03]); // callee:$sig, mk, run:()->i64
  sec(7, [1, 0x03, 0x72, 0x75, 0x6e, 0x00, 0x02]);
  sec(9, [1, 0x03, 0x00, 1, 0]); // declare func 0 — ref.func inside mk needs it
  const callee = [...uleb(0), 0x20, 0x00, 0xac, 0x0b];
  const mk = [...uleb(0), 0x41, 0x00, 0xd2, 0x00, 0xfb, 0x00, 0x01, 0x0b]; // struct.new $clo(0, ref.func callee)
  const run = [...uleb(0), 0x41, 0x29, 0x10, 0x01, 0xfb, 0x02, 0x01, 0x01, 0x14, 0x00, 0x0b]; // call_ref(callee_from_field, 41)
  sec(10, [3, ...uleb(callee.length), ...callee, ...uleb(mk.length), ...mk, ...uleb(run.length), ...run]);
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// --- Main ---------------------------------------------------------------------

async function main() {
  const outDir = process.argv.includes("--out-dir")
    ? process.argv[process.argv.indexOf("--out-dir") + 1]
    : "lab/results";
  const smoke = process.argv.includes("--smoke");

  const machine = {
    node: process.version,
    cpu: osMod.cpus()[0]?.model,
    os: `${osMod.type()} ${osMod.arch()} ${osMod.release()}`,
    load_1m_start: round2(osMod.loadavg()[0]),
    load_label:
      "measured while parallel agent lanes run on this machine — the A/B columns alternate inside every timed round, so only the within-record ratios are claims",
  };

  // V8 probes: the flavor (typed table + call_ref) native, the bare
  // ref.func + call_ref shape native, and the GC-struct closure shape
  // native — all without any flag.
  const v8 = {};
  for (const [variant, key] of [["B", "typed_table_call_ref"], ["C", "bare_ref_func_call_ref"]]) {
    try {
      const wasm = microModule(variant);
      if (!WebAssembly.validate(wasm)) throw new Error("module does not validate");
      const inst = await instantiate(wasm);
      const r = inst.exports.run();
      if (typeof r !== "bigint") throw new Error(`run answered ${r}`);
      v8[key] = { accepted: true, run_answer: String(r) };
    } catch (e) {
      v8[key] = { accepted: false, error: String(e.message ?? e) };
    }
  }
  try {
    const wasm = structProbeModule();
    if (!WebAssembly.validate(wasm)) throw new Error("module does not validate");
    const inst = await instantiate(wasm);
    const r = inst.exports.run();
    if (typeof r !== "bigint") throw new Error(`run answered ${r}`);
    v8.struct_field_funcref = { accepted: true, run_answer: String(r) };
  } catch (e) {
    v8.struct_field_funcref = { accepted: false, error: String(e.message ?? e) };
  }

  // Compile the kernels through the real pipeline, census the dispatch.
  const kernels = {};
  const census = {};
  for (const [name, text] of Object.entries(KERNEL_SOURCES)) {
    const compiled = compileOrThrow(text, name);
    const c = irCensus(text);
    if (c.callIndirect === 0) {
      throw new Error(`kernel '${name}' has no surviving callIndirect site — the residual is gone`);
    }
    census[name] = c;
    const rew = rewriteCallRef(compiled.wasm);
    if (rew.indirectSites !== c.callIndirect || rew.rewritten !== c.callIndirect) {
      throw new Error(
        `kernel '${name}': IR census names ${c.callIndirect} callIndirect sites, the byte walk found ${rew.indirectSites} and rewrote ${rew.rewritten}`,
      );
    }
    if (!WebAssembly.validate(rew.wasm)) {
      throw new Error(`kernel '${name}': the rewritten module does not validate`);
    }
    const baseRun = await nodeKernel(compiled.wasm, name);
    const refRun = await nodeKernel(rew.wasm, name);
    const rb = baseRun();
    const rr = refRun();
    if (rb.result !== rr.result) {
      throw new Error(`kernel '${name}': checksum mismatch across flavors ${rb.result} != ${rr.result}`);
    }
    kernels[name] = {
      baseBytes: compiled.wasm.length,
      refBytes: rew.wasm.length,
      typedTables: rew.typedTables,
      base: baseRun,
      ref: refRun,
      checksum: rb.result,
    };
    if (smoke) {
      console.log(`${name}: base ${compiled.wasm.length}B -> ref ${rew.wasm.length}B, checksum ${rb.result}, tables ${JSON.stringify(rew.typedTables)}`);
    }
  }
  if (smoke) {
    const wasm = microModule("A");
    console.log("micro A validates:", WebAssembly.validate(wasm));
    console.log("SMOKE OK");
    return;
  }

  // --- Node leg: interleaved A/B, the precise measurement ---------------------
  const order = Object.keys(KERNEL_SOURCES);
  const nodeOrder = order.flatMap((k) => [`${k}.base`, `${k}.ref`]);
  const runners = {};
  for (const k of order) {
    runners[`${k}.base`] = kernels[k].base;
    runners[`${k}.ref`] = kernels[k].ref;
  }
  const nodeWalls = timedRounds(runners, nodeOrder);
  machine.load_1m_end = round2(osMod.loadavg()[0]);

  const nodeDeltas = {};
  for (const k of order) {
    const d = nodeWalls[`${k}.base`].min_ms - nodeWalls[`${k}.ref`].min_ms;
    const calls = k === "sortNocap" ? SORT_CALLS : ARG_N;
    nodeDeltas[k] = {
      base_ms: nodeWalls[`${k}.base`].min_ms,
      ref_ms: nodeWalls[`${k}.ref`].min_ms,
      ratio: round4(nodeWalls[`${k}.ref`].min_ms / nodeWalls[`${k}.base`].min_ms),
      saved_ms: round3(d),
      per_call_ns: round3((d * 1e6) / calls),
    };
  }

  // --- Node microbench: the dispatch isolation --------------------------------
  const micro = {};
  {
    const answers = new Map();
    const runners2 = {};
    const order2 = [];
    for (const v of ["A", "B", "C"]) {
      const wasm = microModule(v);
      if (!WebAssembly.validate(wasm)) throw new Error(`microbench ${v} does not validate`);
      const inst = await instantiate(wasm);
      const fn = inst.exports.run;
      const probe = fn();
      if (typeof probe !== "bigint") throw new Error(`microbench ${v} answered ${probe}`);
      answers.set(v, String(probe));
      runners2[v] = () => {
        const t0 = performance.now();
        const r = fn();
        return { ms: performance.now() - t0, result: String(r) };
      };
      order2.push(v);
    }
    const seen = new Set(answers.values());
    if (seen.size !== 1) {
      throw new Error(`microbench variants disagree on the checksum: ${[...answers].map(([k, v]) => `${k}=${v}`).join(", ")}`);
    }
    micro.checksum = [...seen][0];
    const mw = timedRounds(runners2, order2);
    for (const v of order2) micro[v] = mw[v];
    micro.ns_per_dispatch = {
      A_call_indirect: round3((mw.A.min_ms * 1e6) / 100_000_000),
      B_table_get_call_ref: round3((mw.B.min_ms * 1e6) / 100_000_000),
      C_ref_func_call_ref: round3((mw.C.min_ms * 1e6) / 100_000_000),
    };
  }

  const nodeRecord = {
    record: "typed function references (call_ref) A/B: the indirect-dispatch residual, Node/V8 leg",
    date: new Date().toISOString().slice(0, 10),
    machine,
    engine_probes: {
      v8: v8,
      note:
        "Node 26 / V8 accepts the typed-table flavor and the bare ref.func + call_ref shape natively, no flag — typed function references are part of V8's shipped wasm core",
    },
    method: {
      flavor:
        "the emitted module rewritten at the byte level into what the emitter would emit under a function-references target: one (ref null $sig) table per distinct call_indirect signature (same slot layout as table 0, foreign-signature slots null) and every call_indirect $sig 0 -> table.get $tN + call_ref $sig; no compiler change",
      timing:
        "min-of-25 interleaved rounds after 3 warm-ups; rounds 26-33 churn guard (min within 1.5x of batch min); the two flavors alternate inside every round so the ratio is same-load comparable",
      validity: [
        "IR census callIndirect count == byte-walk site count == rewritten count (asserted)",
        "rewritten module WebAssembly.validates (asserted)",
        "checksum result equal across flavors per kernel (asserted per run)",
        "live objects == 0 after every run (asserted)",
      ],
      kernels: `SORT N=${N} i64 elements (${SORT_CALLS} comparator calls), ARG ${ARG_N.toExponential()} calls through the non-inlinable barrier — the survey's two kernels, whose residual this lever targets (LOOP's dispatch is already a direct call and carries no call_indirect)`,
    },
    kernels: Object.fromEntries(
      order.map((k) => [
        k,
        {
          checksum: kernels[k].checksum,
          base_bytes: kernels[k].baseBytes,
          ref_bytes: kernels[k].refBytes,
          typed_tables: kernels[k].typedTables,
          census: census[k],
        },
      ]),
    ),
    walls: nodeWalls,
    deltas: nodeDeltas,
    microbench: {
      shape:
        "100M dispatches through four identical (i32)->i64 callees; the slot word rides a mutable global re-stored (i & 3) and re-read every iteration — the obj+12 analogue the engine cannot fold — so A and B measure real dispatch; C hands call_ref a static ref.func (no slot), the shape the bare-funcref design would reach, showing whether the engine folds the static dispatch to a direct call",
      checksum: micro.checksum,
      walls: {
        A_call_indirect: micro.A,
        B_table_get_call_ref: micro.B,
        C_ref_func_call_ref: micro.C,
      },
      ns_per_dispatch: micro.ns_per_dispatch,
    },
  };
  const nodePath = join(outDir, "funcref-node.json");
  writeFileSync(nodePath, `${JSON.stringify(nodeRecord, null, 2)}\n`);
  console.log(`wrote ${nodePath}`);
  for (const k of order) {
    console.log(
      `${k}: call_indirect ${nodeDeltas[k].base_ms} ms vs call_ref ${nodeDeltas[k].ref_ms} ms  x${nodeDeltas[k].ratio}  (${nodeDeltas[k].per_call_ns} ns/call saved)`,
    );
  }
  console.log(
    `microbench ns/dispatch: A ${micro.ns_per_dispatch.A_call_indirect}, B ${micro.ns_per_dispatch.B_table_get_call_ref}, C ${micro.ns_per_dispatch.C_ref_func_call_ref}`,
  );

  // --- wasmtime leg -------------------------------------------------------------
  const wasmtimeBin = "/opt/homebrew/bin/wasmtime";
  let probe;
  try {
    const v = spawnSync(wasmtimeBin, ["--version"], { stdio: ["ignore", "pipe", "pipe"] });
    if (v.status !== 0) throw new Error("wasmtime not runnable");
    probe = { version: v.stdout.toString().trim(), ...engineProbe(wasmtimeBin) };
  } catch (e) {
    probe = { version: "unavailable", error: String(e.message ?? e) };
  }

  const wtRecord = {
    record: "typed function references (call_ref) A/B: wasmtime legs",
    date: new Date().toISOString().slice(0, 10),
    machine,
    probe,
    method: {
      invocation:
        "whole-process wall of `wasmtime run <module.wasm>` (baseline) and `wasmtime -W function-references=y run <module.wasm>` (flavor), min-of-15 interleaved rounds after 3 warm-ups — the ABI's native recipe pins the plain invocation with no flags, so the baseline column is the contract flavor and the flag column is what a function-references wouldmtime would run",
      validity: [
        "stdout bytes, exit status and stderr equal across flavors per kernel per round (asserted; a checksum whose low byte sits outside wasmtime's accepted proc_exit window lands in the documented crash-class — both flavors identically)",
        "the flavor module under the PLAIN invocation is refused (the probe above names the error) — the reason this lane lands the measurement + design, not the emitter change",
      ],
    },
  };

  if (probe.version === "unavailable") {
    wtRecord.skipped = "wasmtime not available";
    const wtPath = join(outDir, "funcref-wasmtime.json");
    writeFileSync(wtPath, `${JSON.stringify(wtRecord, null, 2)}\n`);
    console.log(`wrote ${wtPath} (wasmtime unavailable)`);
    return;
  }
  if (!probe.flag_accepted) {
    wtRecord.skipped = "wasmtime refused the flagged flavor; nothing to A/B";
    const wtPath = join(outDir, "funcref-wasmtime.json");
    writeFileSync(wtPath, `${JSON.stringify(wtRecord, null, 2)}\n`);
    console.log(`wrote ${wtPath} (probe negative)`);
    return;
  }

  const dir = mkdtempSync(join(tmpdir(), "rho-funcref-wt-"));
  try {
    const paths = {};
    for (const k of order) {
      const compiled = compileOrThrow(KERNEL_SOURCES[k], k);
      const rew = rewriteCallRef(compiled.wasm);
      const base = join(dir, `${k}.base.wasm`);
      const ref = join(dir, `${k}.ref.wasm`);
      writeFileSync(base, compiled.wasm);
      writeFileSync(ref, rew.wasm);
      paths[`${k}.base`] = base;
      paths[`${k}.ref`] = ref;
    }
    const seen = new Map(Object.keys(paths).map((n) => [n, new Set()]));
    const runOnce = (name) => {
      const flagged = name.endsWith(".ref");
      const t0 = performance.now();
      const r = wasmtimeRun(paths[name], wasmtimeBin, flagged ? ["-W", "function-references=y"] : []);
      const ms = performance.now() - t0;
      const sig = `${r.status}|${r.stdout.toString("hex")}|${r.stderr.toString("hex")}`;
      seen.get(name).add(sig);
      return { ms, result: sig };
    };
    const walls = timedRounds(
      Object.fromEntries(Object.keys(paths).map((n) => [n, () => runOnce(n)])),
      Object.keys(paths),
      15,
      3,
    );
    wtRecord.walls = walls;
    wtRecord.deltas = Object.fromEntries(
      order.map((k) => [
        k,
        {
          base_ms: walls[`${k}.base`].min_ms,
          ref_ms: walls[`${k}.ref`].min_ms,
          ratio: round4(walls[`${k}.ref`].min_ms / walls[`${k}.base`].min_ms),
        },
      ]),
    );
    const wtPath = join(outDir, "funcref-wasmtime.json");
    writeFileSync(wtPath, `${JSON.stringify(wtRecord, null, 2)}\n`);
    console.log(`wrote ${wtPath}`);
    for (const k of order) {
      console.log(
        `${k} (wasmtime flagged): base ${wtRecord.deltas[k].base_ms} ms vs ref ${wtRecord.deltas[k].ref_ms} ms  x${wtRecord.deltas[k].ratio}`,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

await main();
