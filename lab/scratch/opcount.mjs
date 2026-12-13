// Scratch: compile a kernel, parse the wasm code + name sections, count
// memory ops / calls / local traffic per function. Usage:
//   node lab/scratch/opcount.mjs lab/kernels/luma.rho
import { compile } from "../../packages/compiler/dist/src/index.js";
import { readFileSync } from "node:fs";

const file = process.argv[2] ?? "lab/kernels/luma.rho";
const src = readFileSync(file, "utf8");
const r = compile(src);
if (!r.ok) {
  console.error(r.diagnostics);
  process.exit(1);
}
const u8 = r.wasm;

const readU32 = (b, p) => {
  let x = 0, s = 0;
  for (;;) {
    const byte = b[p++];
    x |= (byte & 0x7f) << s;
    if ((byte & 0x80) === 0) break;
    s += 7;
  }
  return [x >>> 0, p];
};

// Walk top-level sections.
let p = 8;
let codeRange = null;
const names = new Map();
let IMPORTS = 0;
while (p < u8.length) {
  const id = u8[p++];
  const [size, after] = readU32(u8, p);
  if (id === 2) {
    // import section: count func imports (kind 0x00) to offset name indices
    let body = after;
    const [nImp, b1] = readU32(u8, body);
    body = b1;
    for (let i = 0; i < nImp; i++) {
      const [mLen, m1] = readU32(u8, body);
      body = m1 + mLen;
      const [nLen, n1] = readU32(u8, body);
      body = n1 + nLen;
      const kind = u8[body++];
      if (kind === 0x00) { const [, k1] = readU32(u8, body); body = k1; IMPORTS++; }
      else if (kind === 0x01) { body += 1; const [, k2] = readU32(u8, body); body = k2; }
      else if (kind === 0x02) { body += 1 + 1; const [, k3] = readU32(u8, body); body = k3; const fl = u8[body++]; if (fl === 0x70 || fl === 0x6f) body += 1; }
      else if (kind === 0x03) { body += 2; }
    }
  }
  if (id === 10) codeRange = [after, after + size];
  if (id === 0) {
    const payloadStart = after;
    const secEnd = after + size;
    const nl = readU32(u8, payloadStart);
    let body = nl[1];
    const secName = new TextDecoder().decode(u8.subarray(body, body + nl[0]));
    body += nl[0];
    if (secName === "name") {
      while (body < secEnd) {
        const sub = u8[body++];
        const [subSize, s2] = readU32(u8, body);
        const subEnd = s2 + subSize;
        if (sub === 1) {
          const [count, c1] = readU32(u8, s2);
          let q2 = c1;
          for (let i = 0; i < count; i++) {
            const [idx, i1] = readU32(u8, q2);
            const [len, i2] = readU32(u8, i1);
            names.set(idx, new TextDecoder().decode(u8.subarray(i2, i2 + len)));
            q2 = i2 + len;
          }
        }
        body = subEnd;
      }
    }
  }
  p = after + size;
}

const MEM_NAMES = {
  0x28: "i32.load", 0x29: "i64.load", 0x2a: "f32.load", 0x2b: "f64.load",
  0x2c: "i32.load8_s", 0x2d: "i32.load8_u", 0x2e: "i32.load16_s", 0x2f: "i32.load16_u",
  0x30: "i64.load8_s", 0x31: "i64.load8_u", 0x32: "i64.load16_s", 0x33: "i64.load16_u",
  0x34: "i64.load32_s", 0x35: "i64.load32_u",
  0x36: "i32.store", 0x37: "i64.store", 0x38: "f32.store", 0x39: "f64.store",
  0x3a: "i32.store8", 0x3b: "i32.store16", 0x3c: "i64.store8", 0x3d: "i64.store16", 0x3e: "i64.store32",
};

function scanBody(body, end) {
  const counts = new Map();
  const locals = { get: 0, set: 0, tee: 0 };
  while (body < end) {
    const op = u8[body++];
    if (op === 0x1c) { const [n, q] = readU32(u8, body); body = q + n * 2; continue; }
    if (op === 0xfc) {
      const [sub, q] = readU32(u8, body);
      body = q;
      counts.set(`0xfc.${sub}`, (counts.get(`0xfc.${sub}`) ?? 0) + 1);
      if (sub === 0x0a || sub === 0x0b) body += 2;
      else if (sub === 0x0c || sub === 0x0e || sub === 0x11) body += 4;
      else if (sub === 0x0d || sub === 0x12) body += 8;
      else if (sub === 0x0f) body += 1;
      else if (sub === 0x10) body += 2;
      continue;
    }
    if (op >= 0x28 && op <= 0x3e) { body += 2; counts.set(MEM_NAMES[op], (counts.get(MEM_NAMES[op]) ?? 0) + 1); continue; }
    if (op === 0x3f || op === 0x40) { body += 1; continue; }
    if (op >= 0x41 && op <= 0x44) {
      if (op === 0x41 || op === 0x42) { const [, q] = readU32(u8, body); body = q; }
      else body += op === 0x43 ? 4 : 8;
      continue;
    }
    if (op >= 0x20 && op <= 0x24) {
      const [, q] = readU32(u8, body);
      body = q;
      if (op === 0x20) locals.get++;
      else if (op === 0x21) locals.set++;
      else locals.tee++;
      continue;
    }
    if (op === 0x10) {
      const [f, q] = readU32(u8, body);
      body = q;
      const n = names.get(f) ?? `f${f}`;
      counts.set(`call ${n}`, (counts.get(`call ${n}`) ?? 0) + 1);
      continue;
    }
    if (op === 0x11) { body += 3; counts.set("call_indirect", (counts.get("call_indirect") ?? 0) + 1); continue; }
    if (op === 0xd2 || op === 0x14 || op === 0x15) { const [, q] = readU32(u8, body); body = q; continue; }
    if (op === 0x02 || op === 0x03 || op === 0x04 || op === 0x06) {
      const bt = u8[body++];
      if (bt === 0x40) continue; // void
      if (bt >= 0x70 && bt <= 0x7f) continue; // valtype blocktype, single byte
      const [, q] = readU32(u8, body - 1); // type index as sleb u32
      body = q;
      continue;
    }
    if (op === 0x05 || op === 0x0b) continue;
    if (op === 0x0c || op === 0x0d) { const [, q] = readU32(u8, body); body = q; continue; }
    if (op === 0x0e) {
      const [n, q] = readU32(u8, body);
      body = q;
      for (let i = 0; i <= n; i++) { const [, q2] = readU32(u8, body); body = q2; }
      continue;
    }
    counts.set(`op ${op.toString(16)}`, (counts.get(`op ${op.toString(16)}`) ?? 0) + 1);
  }
  return { counts, locals };
}

let q = codeRange[0];
const [count, c1] = readU32(u8, q);
q = c1;
console.log(`functions: ${count}, module ${u8.length} bytes`);
for (let i = 0; i < count; i++) {
  const [size, s1] = readU32(u8, q);
  const bodyStart = s1;
  const end = bodyStart + size;
  const [nl, l1] = readU32(u8, bodyStart);
  let b = l1;
  for (let i2 = 0; i2 < nl; i2++) { const [n, x] = readU32(u8, b); b = x + 1; } // group = count + 1 type byte
  const { counts, locals } = scanBody(b, end);
  const name = names.get(IMPORTS + i) ?? `f${i}`;
  let total = 0;
  for (const [k, v] of counts) if (!k.startsWith("call")) total += v;
  console.log(`\n=== ${name} (idx ${i}) ops=${total} local.get=${locals.get} local.set=${locals.set}`);
  const mem = [...counts.entries()].filter(([k]) => MEM_NAMES[k] !== undefined || k.startsWith("0xfc"));
  for (const [k, v] of mem) console.log(`  ${k} x${v}`);
  const calls = [...counts.entries()].filter(([k]) => k.startsWith("call "));
  if (calls.length) console.log(`  calls: ${calls.map(([k, v]) => `${k.replace("call ", "")} x${v}`).join(", ")}`);
  q = end;
}
