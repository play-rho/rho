/**
 * The wide-literal growth-driver probe: a hand-assembled wasm module that
 * repeats the push fast-path shape N times over K cycling locals — per
 * element `i32.const; local.set; load; load; i32.ge_s; if -> call / else ->
 * stores; end` — so the two axes the Liftoff first-call cost sits on can be
 * swept independently of the rho pipeline. The probe answered the wide-literal
 * minimization: with K fixed small the first call stays at the noise floor
 * no matter N (12,416 elements: ~15 MiB over baseline); with K scaled to the
 * lowering's 2N+ locals the first call reproduces the incident class
 * (N=4096 K=8248: 1.4 GiB; N=2048 K=4152: 419 MiB, both matching rho's
 * pre-cure numbers at the same widths). The driver: merge count is innocent,
 * declared local count is the multiplier — first-call compile memory grows
 * with merges x locals, N^2 on the old per-element-temp lowering. The full
 * A/B record lives in lab/results/wide-literal-liftoff-ab.json; every run
 * goes through tools/memwatch.py.
 *
 * Usage: node lab/wide-literal-probe.mjs <N> <K>
 * (N past ~16384 trips the probe's own one-page fake array — a probe limit,
 * not an engine one; the header store writes past page 1.)
 */

import { performance } from "node:perf_hooks";

function leb(n) { const out = []; n >>>= 0; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n); return out; }
function sleb(n) { const out = []; let more = true; while (more) { let b = n & 0x7f; n >>= 7; if ((n === 0 && !(b & 0x40)) || (n === -1 && (b & 0x40))) more = false; else b |= 0x80; out.push(b); } return out; }
function sec(id, payload) { return [id, ...leb(payload.length), ...payload]; }
function vec(items) { return [...leb(items.length), ...items.flat()]; }

const N = Number(process.argv[2]);
const K = Number(process.argv[3]);
const elems = [];
for (let i = 0; i < N; i++) elems.push((i * 7) % 100);

// types: type0 = () -> i32  (0x60 00 01 7f), type1 = (i32,i32) -> () for the slow call
const types = vec([
  [0x60, 0x00, 0x01, 0x7f],
  [0x60, 0x02, 0x7f, 0x7f, 0x00],
]);
const funcs = vec([[0x00], [0x01]]); // main: type0, slow: type1
const mems = vec([[0x00, 0x01]]); // 1 page
const exportsSec = vec([["main".length, ..."main".split("").map(c => c.charCodeAt(0)), 0x00, 0x00]]); // main = func 0
// imports: none; functions: main(0), slow(1). slow is defined to bump a memory slot.
let body = [];
body.push(...leb(1), ...leb(K + 1), 0x7f); // 1 local group: K+1 i32 locals (indices 0..K)
for (let i = 0; i < N; i++) {
  const t = 1 + (i % K);
  body.push(0x41, ...sleb(elems[i])); // i32.const elem
  body.push(0x21, ...leb(t));         // local.set t
  body.push(0x20, 0x00, 0x28, 0x02, 0x0c); // local.get 0; i32.load offset=12
  body.push(0x20, 0x00, 0x28, 0x02, 0x10); // local.get 0; i32.load offset=16
  body.push(0x48);                    // i32.ge_s
  body.push(0x04, 0x40);              // if (void)
  body.push(0x20, 0x00, 0x20, ...leb(t), 0x10, 0x01); // local.get 0; local.get t; call slow
  body.push(0x05);                    // else
  body.push(0x20, 0x00, 0x28, 0x02, 0x14); // local.get 0; i32.load offset=20
  body.push(0x20, 0x00, 0x28, 0x02, 0x0c); // local.get 0; i32.load offset=12
  body.push(0x41, 0x04, 0x6c);        // i32.const 4; i32.mul
  body.push(0x6a);                    // i32.add
  body.push(0x20, ...leb(t), 0x36, 0x02, 0x00); // local.get t; i32.store
  body.push(0x20, 0x00, 0x20, 0x00, 0x28, 0x02, 0x0c, 0x41, 0x01, 0x6a, 0x36, 0x02, 0x0c); // len += 1
  body.push(0x0b);                    // end if
}
body.push(0x20, 0x00); // local.get 0 -> result
body.push(0x0b);       // end function
const slowBody = [...leb(1), 0x00, 0x7f, 0x20, 0x00, 0x41, 0x40, 0x36, 0x02, 0x00, 0x0b]; // 1 extra i32 local; store arg at 64
const code = vec([
  [...leb(body.length), ...body],
  [...leb(slowBody.length), ...slowBody],
]);
const mod = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  ...sec(1, types), ...sec(3, funcs), ...sec(5, mems), ...sec(7, exportsSec), ...sec(10, code)]);
const { memory } = new WebAssembly.Instance(new WebAssembly.Module(mod), {});
const t0 = performance.now();
const rss0 = Math.round(process.memoryUsage.rss() / 1048576);
const ret = exportsGo(mod);
function exportsGo() {
  // re-instantiate fresh so the timed call is the FIRST call (Liftoff)
  const inst = new WebAssembly.Instance(new WebAssembly.Module(mod), {});
  const r = inst.exports.main();
  return r;
}
const t1 = performance.now();
const rss1 = Math.round(process.memoryUsage.rss() / 1048576);
console.log(JSON.stringify({ N, K, moduleBytes: mod.length, firstCallMs: Math.round(t1 - t0), rss0, rss1, ret }));
