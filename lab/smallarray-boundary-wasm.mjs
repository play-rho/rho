#!/usr/bin/env node
/**
 * The smallArray call boundary's wasm-level probe: compile the boundary
 * arms' drivers (the boxed-Result boundary, the unit-return boundary, the
 * unit-return boundary with one store), read the emitted modules' name
 * sections, and count the runtime-helper calls each boundary spelling
 * carries (rho_alloc / rho_dup / rho_drop / the drop chain). The timing
 * decomposition (lab/smallarray-decompose.mjs) prices the layers and the
 * IR probe (lab/smallarray-boundary-ir.mjs) names the fold; this probe
 * names the machinery the folded boundary still runs — the boxed Result's
 * allocation and its RC teardown — so the floor attribution is structural
 * at the wasm level, not inferred from the walls.
 *
 *   node lab/smallarray-boundary-wasm.mjs
 */

import { srcFor } from "/tmp/boundary-srcs.mjs";

import { compiler, repoScopes, repoResolve } from "./numerics/harness.mjs";

function readLeb(bytes, p) { let r = 0, s = 0, b; do { b = bytes[p.p++]; r |= (b & 0x7f) << s; s += 7; } while (b & 0x80); return r; }
function lebBytes(n) { const out = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n); return out; }

function nameMap(bytes) {
  let p = { p: 8 };
  let names = {};
  while (p.p < bytes.length) {
    const secId = bytes[p.p++];
    const size = readLeb(bytes, p);
    if (secId === 0) {
      const end = p.p + size;
      const nlen = readLeb(bytes, p);
      const secName = String.fromCharCode(...bytes.slice(p.p, p.p + nlen));
      p.p += nlen;
      if (secName === 'name') {
        while (p.p < end) {
          const sub = bytes[p.p++];
          const subSize = readLeb(bytes, p);
          const subEnd = p.p + subSize;
          if (sub === 1) {
            const count = readLeb(bytes, p);
            for (let i = 0; i < count; i++) {
              const idx = readLeb(bytes, p);
              const len = readLeb(bytes, p);
              names[idx] = String.fromCharCode(...bytes.slice(p.p, p.p + len));
              p.p += len;
            }
          }
          p.p = subEnd;
        }
      }
    }
    p.p += size;
  }
  return names;
}

function countPattern(code, pat) {
  let c = 0, from = 0;
  while (true) { const at = code.indexOf(pat, from); if (at < 0) break; c += 1; from = at + 1; }
  return c;
}

const drivers = {
  callOnly: srcFor("probeCallOnly", "Result[unit, vector.KerErr]", "  Ok(())", "match probeCallOnly(z, a, b) { Ok(_) => {}, Err(_) => return 1 };"),
  callUnit: srcFor("probeCallUnit", "unit", "", "probeCallUnit(z, a, b);"),
  unitStore: srcFor("probeCallUnitStore", "unit", "  z[0] = a[0] + b[0];", "probeCallUnitStore(z, a, b);"),
};
for (const [name, src] of Object.entries(drivers)) {
  const project = compiler.compileProject(src, { path: `/numerics/${name}.rho`, scopes: repoScopes, resolve: repoResolve });
  if (!project.result.ok) throw new Error(name + ' failed: ' + project.result.diagnostics.map(d => d.message).join('; '));
  const bytes = Buffer.from(project.result.wasm);
  const names = nameMap(bytes);
  // code section bounds
  let p = { p: 8 };
  let codeStart = -1, codeSize = 0;
  while (p.p < bytes.length) {
    const secId = bytes[p.p++];
    const size = readLeb(bytes, p);
    if (secId === 10) { codeStart = p.p; codeSize = size; } else p.p += size;
  }
  const code = bytes.slice(codeStart, codeStart + codeSize);
  const counts = {};
  for (const [idx, nm] of Object.entries(names)) {
    if (!/rho_(alloc|drop|dup)|probe|main/.test(nm)) continue;
    counts[nm] = { idx: Number(idx), callsToIt: countPattern(code, Buffer.from([0x10, ...lebBytes(Number(idx))])) };
  }
  console.log(name, 'bytes', bytes.length, JSON.stringify(counts, null, 0));
}
