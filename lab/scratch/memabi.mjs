// MEM-lane survey, byte-exact microscope: the rich ABI boundary's
// rho_abi_alloc(len, kind) / rho_abi_free(ptr) run the module's own
// rho_alloc / rho_raw_alloc / rho_drop bodies, so consecutive returned
// POINTERS measure block strides, LIFO free-list reuse and the no-split
// law exactly — no page quantization, no grow slack.
// Each section gets a fresh instance so free lists start empty.
//   node lab/scratch/memabi.mjs
import { compile, instantiateRho } from "../../packages/compiler/dist/src/index.js";

// One rich export is enough to carry rho_abi_alloc/rho_abi_free.
const src = `pub fn hi(n: i32) -> string { "hi" }`;
const r = compile(src);
if (!r.ok) throw new Error(r.diagnostics[0].message);

async function fresh() {
  return instantiateRho(r.wasm.slice(), () => {});
}

let failures = 0;
const check = (label, cond, detail) => {
  if (!cond) failures++;
  console.log(`${cond ? "OK  " : "RED "}${label}${detail ? " — " + detail : ""}`);
};

// ---- 1. the class staircase: consecutive bump allocations ----
// A fresh module's free lists are empty, so consecutive pointers differ by
// exactly the class size of the (8-aligned) request.
{
  const ex = (await fresh()).exports;
  const alloc = (len, kind) => ex.rho_abi_alloc(len, kind);
  const free = (p) => ex.rho_abi_free(p);
  const lens = [];
  for (let len = 0; len <= 130; len += 1) lens.push(len);
  const ps = lens.map((len) => alloc(len, 1));
  const collapsed = [];
  for (let i = 0; i < lens.length - 1; i += 1) {
    const stride = ps[i + 1] - ps[i];
    const last = collapsed[collapsed.length - 1];
    if (last && last.stride === stride) last.to = lens[i];
    else collapsed.push({ len: lens[i], to: lens[i], stride });
  }
  console.log("string kind: request align8(20+len) -> measured block stride");
  for (const { len, to, stride } of collapsed) {
    console.log(`  len ${String(len).padStart(3)}..${String(to).padStart(3)}  -> ${stride} B`);
  }
  for (const p of ps) free(p);
  check("staircase: all freed", ex.__rho_live_objects() === 0);
}

// ---- 2. raw_alloc staircase: Bytes data buffers of max(len, 8) bytes ----
// Sequence without frees: obj stride is 32 B; next obj - data = class(data).
{
  const ex = (await fresh()).exports;
  const lens = [];
  for (let len = 0; len <= 140; len += 1) lens.push(len);
  const objs = [];
  const datas = [];
  for (const len of lens) {
    const obj = ex.rho_abi_alloc(len, 2);
    objs.push(obj);
    datas.push(new DataView(ex.memory.buffer).getUint32(obj + 20, true));
  }
  const collapsed = [];
  for (let i = 0; i < lens.length; i += 1) {
    const stride = i + 1 < lens.length ? objs[i + 1] - datas[i] : NaN;
    const last = collapsed[collapsed.length - 1];
    if (last && last.stride === stride) last.to = lens[i];
    else collapsed.push({ len: lens[i], to: lens[i], stride });
  }
  console.log("raw kind: data request max(len,8) -> measured block stride");
  for (const { len, to, stride } of collapsed) {
    console.log(`  len ${String(len).padStart(3)}..${String(to).padStart(3)}  -> ${stride} B`);
  }
  for (const p of objs) ex.rho_abi_free(p);
  check("raw staircase: all freed", ex.__rho_live_objects() === 0);
}

// ---- 3. free-list law: LIFO exact-class reuse, zeroed payload ----
{
  const ex = (await fresh()).exports;
  const alloc = (len, kind) => ex.rho_abi_alloc(len, kind);
  const free = (p) => ex.rho_abi_free(p);
  const u8 = () => new Uint8Array(ex.memory.buffer);
  const p1 = alloc(40, 1); // align8(60) -> class 64
  u8().fill(0xaa, p1 + 20, p1 + 64); // pollute the payload region
  const p2 = alloc(100, 1); // align8(120) -> class 128
  u8().fill(0xaa, p2 + 20, p2 + 128);
  free(p1);
  free(p2);
  const p3 = alloc(44, 1); // class 64 again
  const p4 = alloc(104, 1); // class 128 again
  check("reuse: same-class realloc pops the exact freed block (LIFO)", p3 === p1 && p4 === p2,
    `p1 ${p1} p2 ${p2} p3 ${p3} p4 ${p4}`);
  check("reuse: payload zeroed before reuse", u8().slice(p3 + 20, p3 + 64).every((b) => b === 0) &&
    u8().slice(p4 + 20, p4 + 128).every((b) => b === 0));
  free(p3);
  free(p4);
  check("reuse cycle: all freed", ex.__rho_live_objects() === 0);
}

// ---- 4. no-split law: a freed 128 block never serves a 64 request ----
{
  const ex = (await fresh()).exports;
  const alloc = (len, kind) => ex.rho_abi_alloc(len, kind);
  const free = (p) => ex.rho_abi_free(p);
  const p128 = alloc(100, 1); // class 128
  free(p128);
  const probe = alloc(4, 1); // class 32: bumps (32-list empty)
  const q = alloc(40, 1); // class 64 request: must bump, NOT split p128
  check("no-split: 64 request does not take the freed 128 block", q !== p128 && q > probe,
    `p128 ${p128} probe ${probe} q ${q}`);
  free(probe);
  free(q);
  const again = alloc(104, 1); // class 128 -> pops p128 back
  check("no-split: freed 128 block still there for a 128 request", again === p128, `again ${again}`);
  free(again);
  check("no-split: all freed", ex.__rho_live_objects() === 0);
}

// ---- 5. Bytes disposal recycles obj AND data buffer ----
{
  const ex = (await fresh()).exports;
  const alloc = (len, kind) => ex.rho_abi_alloc(len, kind);
  const view = () => new DataView(ex.memory.buffer);
  const p = alloc(1000, 2); // obj (32) + data (1024-class)
  const data = view().getUint32(p + 20, true);
  ex.rho_abi_free(p);
  const q = alloc(1000, 2);
  const data2 = view().getUint32(q + 20, true);
  check("bytes disposal: obj and data blocks both recycled", q === p && data2 === data,
    `obj ${q} (want ${p}), data ${data2} (want ${data})`);
  ex.rho_abi_free(q);
  check("bytes disposal: all freed", ex.__rho_live_objects() === 0);
}

// ---- 6. alignment law: every pointer 8-aligned ----
{
  const ex = (await fresh()).exports;
  let aligned = true;
  for (let i = 0; i < 32; i += 1) {
    const p = ex.rho_abi_alloc(i, 1);
    if (p % 8 !== 0) aligned = false;
    ex.rho_abi_free(p);
  }
  check("alignment: all pointers 8-aligned", aligned);
}

// ---- 7. the abandoned tail: 8-byte Bytes starter data buffers ----
// Fresh lists; three len-0 Bytes objects bump obj+data each; the 8-byte
// data blocks are below the 16-byte minimum class and must be abandoned
// (never listed), while the 32-byte objects recycle.
{
  const ex = (await fresh()).exports;
  const alloc = (len, kind) => ex.rho_abi_alloc(len, kind);
  const view = () => new DataView(ex.memory.buffer);
  const objs = [alloc(0, 2), alloc(0, 2), alloc(0, 2)];
  const datas = objs.map((o) => view().getUint32(o + 20, true));
  console.log(`bytes(0) strides: obj->data ${datas[0] - objs[0]} B (obj 32-class + data 16-class), data->next obj ${objs[1] - datas[0]} B`);
  for (const o of objs) ex.rho_abi_free(o);
  const p4 = alloc(0, 2);
  const d4 = view().getUint32(p4 + 20, true);
  const objsOk = objs.includes(p4);
  const dataAbandoned = !datas.includes(d4);
  check("tail: 32-byte objects recycled, 8-byte data blocks abandoned", objsOk && dataAbandoned,
    `obj ${p4} recycled=${objsOk}, data ${d4} fresh=${dataAbandoned}`);
  ex.rho_abi_free(p4);
  check("tail: all freed", ex.__rho_live_objects() === 0);
}

console.log(failures === 0 ? "\nmemabi: all checks green" : `\nmemabi: ${failures} RED`);
process.exitCode = failures === 0 ? 0 : 1;
