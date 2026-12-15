import { compile } from "/private/tmp/rho-lane-perf9/packages/compiler/dist/src/index.js";

// code-section byte size (mirror claimcheck's codeBytes helper)
function sectionBytes(wasm, id) {
  const b = wasm;
  let pc = 8; // magic + version
  const u32 = () => { let r = 0, s = 0; for (;;) { const x = b[pc++]; r |= (x & 0x7f) << s; s += 7; if (!(x & 0x80)) break; } return r; };
  while (pc < b.length) {
    const sid = b[pc++];
    const size = u32();
    if (sid === id) return size;
    pc += size;
  }
  return -1;
}
const codeBytes = (wasm) => sectionBytes(wasm, 10);
const bodyCount = (wasm) => sectionBytes(wasm, 3) > 0 ? codeBytes(wasm) >= 0 ? (sectionBytes(wasm, 3), 0) : 0 : 0;

const firing = `fn main() -> i32 {
  let inflated = Bytes.new();
  let mut k = 0;
  while k < 100 {
    inflated.push(k as byte);
    k += 1;
  }
  let cur = Bytes.new();
  let mut f = 0;
  while f < 50 {
    cur.push(0);
    f += 1;
  }
  let rowBytes = 50;
  let rowStart = 0;
  let mut x = 0;
  while x < rowBytes {
    cur[x] = inflated[rowStart + 1 + x];
    x += 1;
  }
  let mut bad = 0;
  let mut j = 0;
  while j < 50 {
    if cur[j] as i32 != j + 1 {
      bad += 1;
    }
    j += 1;
  }
  return bad;
}
`;
const twin = firing.replace("cur[x] = inflated[rowStart + 1 + x];", "cur[x | 0] = inflated[rowStart + 1 + (x | 0)];");
// overlap probe: smear-direction self-copy firing vs the param-bound scalar twin
const overlapFire = `fn main() -> i32 {
  let buf = Bytes.new();
  let mut k = 0;
  while k < 64 {
    buf.push(k as byte);
    k += 1;
  }
  let mut i = 0;
  while i < 32 {
    buf[i + 4] = buf[i];
    i += 1;
  }
  let mut acc = 0;
  let mut j = 0;
  while j < 64 {
    acc += buf[j] as i32;
    j += 1;
  }
  return acc;
}
`;
const overlapTwin = `fn smear(buf: Bytes, n: i32) -> i32 {
  let mut i = 0;
  while i < n {
    buf[i + 4] = buf[i];
    i += 1;
  }
  let mut acc = 0;
  let mut j = 0;
  while j < 64 {
    acc += buf[j] as i32;
    j += 1;
  }
  acc
}
fn main() -> i32 {
  let buf = Bytes.new();
  let mut k = 0;
  while k < 64 {
    buf.push(k as byte);
    k += 1;
  }
  return smear(buf, 32);
}
`;

for (const [name, src] of Object.entries({ firing, twin, overlapFire, overlapTwin })) {
  const r = compile(src);
  if (!r.ok) { console.log(`${name}: FAIL ${r.diagnostics[0]?.message}`); continue; }
  console.log(`${name}: codeBytes=${codeBytes(r.wasm)}`);
}
