// PERF6 scratch: compile a .rho program and count its emitted wasm
// instructions and RC-relevant call sites. Load-independent (static counts).
// Usage: node lab/scratch/perf6/count.mjs <file.rho> [more.rho ...]
import { compile } from "../../../packages/compiler/dist/src/index.js";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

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

// Parse the module: function names (name custom section), code section body
// ranges. Returns [{ name, instrs, calls: Map<"call <name>", n> }].
export function analyze(wasm) {
  const u8 = wasm;
  let p = 8;
  let codeRange = null;
  const names = new Map();
  let imports = 0;
  while (p < u8.length) {
    const id = u8[p++];
    const [size, after] = readU32(u8, p);
    if (id === 2) {
      let body = after;
      const [nImp, b1] = readU32(u8, body);
      body = b1;
      for (let i = 0; i < nImp; i++) {
        const [mLen, m1] = readU32(u8, body);
        body = m1 + mLen;
        const [nLen, n1] = readU32(u8, body);
        body = n1 + nLen;
        const kind = u8[body++];
        if (kind === 0x00) { const [, k1] = readU32(u8, body); body = k1; imports++; }
        else if (kind === 0x01) { body += 1; const [, k2] = readU32(u8, body); body = k2; }
        else if (kind === 0x02) { body += 1 + 1; const [, k3] = readU32(u8, body); body = k3; const fl = u8[body++]; if (fl === 0x70 || fl === 0x6f) body += 1; }
        else if (kind === 0x03) { body += 2; }
      }
    }
    if (id === 10) codeRange = [after, after + size];
    if (id === 0) {
      const payloadStart = after;
      const secEnd = after + size;
      const [nl, n1] = readU32(u8, payloadStart);
      let body = n1;
      const secName = new TextDecoder().decode(u8.subarray(body, body + nl));
      body += nl;
      if (secName === "name") {
        while (body < secEnd) {
          const sub = u8[body++];
          const [subSize, s2] = readU32(u8, body);
          const subEnd = s2 + subSize;
          if (sub === 1) {
            const [count, c1] = readU32(u8, s2);
            let q = c1;
            for (let i = 0; i < count; i++) {
              const [idx, i1] = readU32(u8, q);
              const [len, i2] = readU32(u8, i1);
              names.set(idx, new TextDecoder().decode(u8.subarray(i2, i2 + len)));
              q = i2 + len;
            }
          }
          body = subEnd;
        }
      }
    }
    p = after + size;
  }

  const funcs = [];
  let q = codeRange[0];
  const [count, c1] = readU32(u8, q);
  q = c1;
  for (let i = 0; i < count; i++) {
    const [size, s1] = readU32(u8, q);
    const bodyStart = s1;
    const end = bodyStart + size;
    const [nl, l1] = readU32(u8, bodyStart);
    let b = l1;
    for (let j = 0; j < nl; j++) { const [, x] = readU32(u8, b); b = x + 1; }
    const calls = new Map();
    let instrs = 0;
    while (b < end) {
      instrs++;
      const op = u8[b++];
      if (op === 0x1c) { const [n, qq] = readU32(u8, b); b = qq + n * 2; continue; }
      if (op === 0xfc) {
        const [sub, qq] = readU32(u8, b);
        b = qq;
        if (sub === 0x0a || sub === 0x0b) b += 2;
        else if (sub === 0x0c || sub === 0x0e || sub === 0x11) b += 4;
        else if (sub === 0x0d || sub === 0x12) b += 8;
        else if (sub === 0x0f) b += 1;
        else if (sub === 0x10) b += 2;
        continue;
      }
      if (op >= 0x28 && op <= 0x3e) { b += 2; continue; }
      if (op === 0x3f || op === 0x40) { b += 1; continue; }
      if (op >= 0x41 && op <= 0x44) {
        if (op === 0x41 || op === 0x42) { const [, qq] = readU32(u8, b); b = qq; }
        else b += op === 0x43 ? 4 : 8;
        continue;
      }
      if (op >= 0x20 && op <= 0x24) { const [, qq] = readU32(u8, b); b = qq; continue; }
      if (op === 0x10) {
        const [f, qq] = readU32(u8, b);
        b = qq;
        // Call targets are absolute function indices (imports included).
        const n = names.get(f) ?? `f${f}`;
        calls.set(`call ${n}`, (calls.get(`call ${n}`) ?? 0) + 1);
        continue;
      }
      if (op === 0x11) { b += 3; continue; }
      if (op === 0xd2 || op === 0x14 || op === 0x15) { const [, qq] = readU32(u8, b); b = qq; continue; }
      if (op === 0x02 || op === 0x03 || op === 0x04 || op === 0x06) {
        const bt = u8[b++];
        if (bt === 0x40) continue;
        if (bt >= 0x70 && bt <= 0x7f) continue;
        const [, qq] = readU32(u8, b - 1);
        b = qq;
        continue;
      }
      if (op === 0x05 || op === 0x0b) continue;
      if (op === 0x0c || op === 0x0d) { const [, qq] = readU32(u8, b); b = qq; continue; }
      if (op === 0x0e) {
        const [n, qq] = readU32(u8, b);
        b = qq;
        for (let j = 0; j <= n; j++) { const [, q2] = readU32(u8, b); b = q2; }
        continue;
      }
    }
    funcs.push({ name: names.get(imports + i) ?? `f${i}`, instrs, calls });
    q = end;
  }
  return funcs;
}

const RC_KEYS = [
  "call rho_dup",
  "call rho_drop",
  "call rho_str_len",
  "call rho_str_len_b",
  "call rho_str_eq",
  "call rho_str_eq_borrow",
  "call rho_array_push",
  "call rho_array_push_b",
  "call rho_array_len",
  "call rho_array_len_b",
];

// CLI entry only when run directly (ab.mjs imports the analyze() helper).
const isMain = (() => {
  try {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  } catch {
    return false;
  }
})();
if (isMain) {
  for (const file of process.argv.slice(2)) {
    const src = readFileSync(file, "utf8");
    const r = compile(src);
    if (!r.ok) {
      console.error(`${file}: COMPILE FAIL — ${r.diagnostics[0]?.message ?? "?"}`);
      process.exit(1);
    }
    const funcs = analyze(r.wasm);
    const total = funcs.reduce((s, f) => s + f.instrs, 0);
    console.log(`${file}: ${r.wasm.length} bytes, ${funcs.length} bodies, ${total} instructions`);
    const main = funcs.find((f) => f.name === "main");
    if (main) {
      const parts = RC_KEYS.filter((k) => main.calls.has(k)).map((k) => `${k.replace("call ", "")}=${main.calls.get(k)}`);
      console.log(`  main: ${main.instrs} instrs${parts.length ? "  " + parts.join(" ") : "  (no RC calls)"}`);
    }
  }
}
