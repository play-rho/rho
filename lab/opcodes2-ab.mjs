#!/usr/bin/env node
/**
 * Item 96's SIMD-families A/B (lab/results/opcodes.json's families block).
 *
 * Four kernel pairs, one per family row: the scalar twin versus the family
 * spelling of the same kernel, both compiled through ONE built compiler in
 * ONE process — the same intra-compiler law as lab/vec-ab.mjs. Per row the
 * script (1) decodes both code sections op-by-op with the scanner's
 * immediate discipline (LEB memargs, lane immediates, v128.const's sixteen
 * payload bytes, i8x16.shuffle's sixteen lane bytes) and counts the family's
 * sub-opcodes plus the whole 0xFD space; (2) runs both sides once and
 * requires byte-identical stdout (every row's twins are bit-identical by
 * std/simd's per-lane laws — the integer families wrap/clamp exactly like
 * the scalar ops of the lane width, and the f64 row keeps the IEEE op
 * order); (3) times ROUNDS interleaved rounds alternating the sides so both
 * sample the same load window, reporting every round (run-to-run spread is
 * the record, not a claim) plus the 1-minute load average at start and end.
 *
 * Under a loaded machine the absolute walls are provisional; the census
 * columns are deterministic and carry the row's claim.
 *
 * Usage: pnpm build && node lab/opcodes2-ab.mjs [--rounds 9]
 */

import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({ options: { rounds: { type: "string", default: "9" } } });
const ROUNDS = Number(args.values.rounds);

const compiler = await import(pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href);

// --- the census decoder (the scanner's immediate discipline) -----------------

function readU32(b, at) {
  let r = 0, s = 0, q = at;
  for (;;) {
    const x = b[q++];
    r |= (x & 0x7f) << s;
    if ((x & 0x80) === 0) break;
    s += 7;
  }
  return [r >>> 0, q];
}

function codeBodies(wasm) {
  const b = wasm;
  let p = 8;
  const bodies = [];
  while (p < b.length) {
    const id = b[p++];
    const [size, after] = readU32(b, p);
    p = after;
    if (id === 10) {
      const [count, q0] = readU32(b, p);
      let q = q0;
      for (let i = 0; i < count; i++) {
        const [bsize, q1] = readU32(b, q);
        bodies.push(b.subarray(q1, q1 + bsize));
        q = q1 + bsize;
      }
    }
    p += size;
  }
  return bodies;
}

function bodySize(b) {
  let pc = 0;
  const [localGroups, afterLocals] = readU32(b, 0);
  pc = afterLocals;
  for (let g = 0; g < localGroups; g++) {
    const [, afterCount] = readU32(b, pc);
    pc = afterCount + 1;
  }
  const end = b.length;
  let simd = 0;
  while (pc < end) {
    const op = b[pc++];
    if (op === 0xfd) {
      simd++;
      const [sub, next] = readU32(b, pc);
      pc = next;
      if (sub <= 11) {
        const [, afterAlign] = readU32(b, pc);
        const [, afterOffset] = readU32(b, afterAlign);
        pc = afterOffset;
      } else if (sub === 12 || sub === 13) {
        pc += 16;
      } else if (sub >= 21 && sub <= 34) {
        const [, afterLane] = readU32(b, pc);
        pc = afterLane;
      }
    } else if (op === 0x02 || op === 0x03 || op === 0x04) {
      let s = 0;
      for (;;) { const x = b[pc++]; if ((x & 0x80) === 0) break; s += 7; }
    } else if (op >= 0x28 && op <= 0x3e) {
      const [, afterAlign] = readU32(b, pc);
      const [, afterOffset] = readU32(b, afterAlign);
      pc = afterOffset;
    } else if (op === 0x10 || op === 0x11 || op === 0x0c || op === 0x0d || op === 0x20 || op === 0x21 || op === 0x22 || op === 0x23 || op === 0x24) {
      const [, next] = readU32(b, pc);
      pc = next;
      if (op === 0x11) pc += 1;
    } else if (op === 0x41) {
      let s = 0;
      for (;;) { const x = b[pc++]; if ((x & 0x80) === 0) break; s += 7; }
    } else if (op === 0x42) {
      for (;;) { const x = b[pc++]; if ((x & 0x80) === 0) break; }
    } else if (op === 0x43) {
      pc += 4;
    } else if (op === 0x44) {
      pc += 8;
    } else if (op === 0x3f || op === 0x40) {
      const [, next] = readU32(b, pc);
      pc = next;
    } else if (op === 0x0e) {
      const [count, next] = readU32(b, pc);
      pc = next;
      for (let t = 0; t < count + 1; t++) {
        const [, l] = readU32(b, pc);
        pc = l;
      }
    }
  }
  if (pc !== end) throw new Error("census decode ran off the body end");
  return { bytes: b.length, simd };
}

function census(wasm, familySubs) {
  const subs = new Map(familySubs.map((s) => [s, 0]));
  let bytes = 0;
  let simd = 0;
  for (const body of codeBodies(wasm)) {
    const one = bodySize(body);
    bytes += one.bytes;
    simd += one.simd;
  }
  // A second pass counts the family subs op-by-op.
  for (const body of codeBodies(wasm)) {
    let pc = 0;
    const [localGroups, afterLocals] = readU32(body, 0);
    pc = afterLocals;
    for (let g = 0; g < localGroups; g++) {
      const [, afterCount] = readU32(body, pc);
      pc = afterCount + 1;
    }
    const end = body.length;
    while (pc < end) {
      const op = body[pc++];
      if (op === 0xfd) {
        const [sub, next] = readU32(body, pc);
        pc = next;
        if (subs.has(sub)) subs.set(sub, subs.get(sub) + 1);
        if (sub <= 11) {
          const [, afterAlign] = readU32(body, pc);
          const [, afterOffset] = readU32(body, afterAlign);
          pc = afterOffset;
        } else if (sub === 12 || sub === 13) {
          pc += 16;
        } else if (sub >= 21 && sub <= 34) {
          const [, afterLane] = readU32(body, pc);
          pc = afterLane;
        }
      } else if (op >= 0x28 && op <= 0x3e) {
        const [, afterAlign] = readU32(body, pc);
        const [, afterOffset] = readU32(body, afterAlign);
        pc = afterOffset;
      } else if (op === 0x10 || op === 0x11 || op === 0x0c || op === 0x0d || op === 0x20 || op === 0x21 || op === 0x22 || op === 0x23 || op === 0x24) {
        const [, next] = readU32(body, pc);
        pc = next;
        if (op === 0x11) pc += 1;
      } else if (op === 0x41) {
        let s = 0;
        for (;;) { const x = body[pc++]; if ((x & 0x80) === 0) break; s += 7; }
      } else if (op === 0x42) {
        for (;;) { const x = body[pc++]; if ((x & 0x80) === 0) break; }
      } else if (op === 0x43) {
        pc += 4;
      } else if (op === 0x44) {
        pc += 8;
      } else if (op === 0x3f || op === 0x40) {
        const [, next] = readU32(body, pc);
        pc = next;
      } else if (op === 0x0e) {
        const [count, next] = readU32(body, pc);
        pc = next;
        for (let t = 0; t < count + 1; t++) {
          const [, l] = readU32(body, pc);
          pc = l;
        }
      } else if (op === 0x02 || op === 0x03 || op === 0x04) {
        let s = 0;
        for (;;) { const x = body[pc++]; if ((x & 0x80) === 0) break; s += 7; }
      }
    }
  }
  return { bytes, simd, subs: Object.fromEntries(subs) };
}

// --- the rows ----------------------------------------------------------------

const ROWS = [
  {
    name: "f64mix",
    what: "an element-wise f64 mix (mul+add+min over 65536 lanes) — the f64x2 family's kernel, the auto-vectorizer's widened flavor",
    scalar: "lab/kernels/f64mix.rho",
    family: "lab/kernels/f64mix-simd.rho",
    subs: [240, 241, 242, 244, 20, 0, 11],
  },
  {
    name: "limiter",
    what: "a 16-bit audio limiter's boost stage (Q15 rounding multiply + saturating mix over 32768 frames in Bytes) — the i16x8 family's kernel",
    scalar: "lab/kernels/limiter.rho",
    family: "lab/kernels/limiter-simd.rho",
    subs: [130, 143, 16, 0, 11],
  },
  {
    name: "codec",
    what: "a two-plane byte codec's saturating mix over 65536 byte pairs — the i8x16 family's kernel",
    scalar: "lab/kernels/codec.rho",
    family: "lab/kernels/codec-simd.rho",
    subs: [112, 15, 0, 11],
  },
  {
    name: "nndot",
    what: "a quantized two-layer dot over 65536 i16 lanes — the i32x4.dot_i16x8_s row's kernel",
    scalar: "lab/kernels/nndot.rho",
    family: "lab/kernels/nndot-simd.rho",
    subs: [186, 0, 11],
  },
];

const loadStart = osMod.loadavg()[0];
const out = { load_1m_start: loadStart, rounds: ROUNDS, rows: {} };

for (const row of ROWS) {
  const scalarSrc = readFileSync(join(REPO, row.scalar), "utf8");
  const familySrc = readFileSync(join(REPO, row.family), "utf8");
  const t0 = performance.now();
  const scalarC = compiler.compile(scalarSrc);
  const familyC = compiler.compile(familySrc);
  const compileMs = performance.now() - t0;
  if (!scalarC.ok || !familyC.ok) throw new Error(`${row.name}: compile failed`);

  const sc = census(scalarC.wasm, row.subs);
  const fc = census(familyC.wasm, row.subs);

  let scalarOut = "";
  let familyOut = "";
  const scalarI = await compiler.instantiateRho(scalarC.wasm.slice(), (t) => { scalarOut += t; });
  const familyI = await compiler.instantiateRho(familyC.wasm.slice(), (t) => { familyOut += t; });
  (scalarI.exports["main"])();
  (familyI.exports["main"])();
  if (scalarOut !== familyOut) {
    throw new Error(`${row.name}: the twins' stdout diverged — ${JSON.stringify(scalarOut)} vs ${JSON.stringify(familyOut)}`);
  }
  const live = scalarI.exports["__rho_live_objects"]() + familyI.exports["__rho_live_objects"]();
  if (live !== 0) throw new Error(`${row.name}: leak check failed (${live})`);

  const scalarRounds = [];
  const familyRounds = [];
  for (let r = 0; r < ROUNDS; r++) {
    let t = performance.now();
    (scalarI.exports["main"])();
    scalarRounds.push(Math.round((performance.now() - t) * 10) / 10);
    t = performance.now();
    (familyI.exports["main"])();
    familyRounds.push(Math.round((performance.now() - t) * 10) / 10);
  }
  const min = (xs) => Math.min(...xs);
  out.rows[row.name] = {
    what: row.what,
    census: {
      scalar: { bytes: sc.bytes, simdTotal: sc.simd, subs: sc.subs },
      family: { bytes: fc.bytes, simdTotal: fc.simd, subs: fc.subs },
    },
    stdout: scalarOut.trim(),
    wallMs: { scalarRounds, familyRounds, scalarMin: min(scalarRounds), familyMin: min(familyRounds) },
  };
  console.error(`${row.name}: scalar ${sc.bytes}B simd=${sc.simd} family ${fc.bytes}B simd=${fc.simd} min ${min(scalarRounds)} vs ${min(familyRounds)} ms`);
}

out.load_1m_end = osMod.loadavg()[0];
console.log(JSON.stringify(out, null, 2));
