// MEM-lane survey, scaled page-visible workloads + timing sanity.
// These are the before/after numbers for allocator levers: pages (peak) are
// deterministic; wall time on a loaded machine is reported for sanity only
// (deltas under ~10% are noise).
//   node lab/scratch/memscale.mjs [--save lab/results/lane-mem-before.json]
import { compile, instantiateRho } from "../../packages/compiler/dist/src/index.js";
import { writeFileSync } from "node:fs";

const PAGE = 65536;
const lit = (n) => '"' + "a".repeat(n) + '"';

const cases = {
  // Footprint: 100k live 21-char strings (request 41 -> 64-class today).
  "live-str21-100k": {
    src: `fn main() -> i32 {
  let mut keep: Array[string] = array_new();
  let mut base = ${lit(20)};
  let mut i = 0;
  while i < 100000 { keep.push(base + "x"); i += 1; }
  keep.get(0).len() + keep.get(99999).len() as i32
}`,
  },
  // Footprint: 100k live 46-char strings (request 66 -> 128-class today).
  "live-str46-100k": {
    src: `fn main() -> i32 {
  let mut keep: Array[string] = array_new();
  let mut base = ${lit(45)};
  let mut i = 0;
  while i < 100000 { keep.push(base + "x"); i += 1; }
  keep.get(0).len() + keep.get(99999).len() as i32
}`,
  },
  // Footprint: 100k live 109-char strings (request 129 -> 256-class today).
  "live-str109-100k": {
    src: `fn main() -> i32 {
  let mut keep: Array[string] = array_new();
  let mut base = ${lit(108)};
  let mut i = 0;
  while i < 100000 { keep.push(base + "x"); i += 1; }
  keep.get(0).len() + keep.get(99999).len() as i32
}`,
  },
  // Footprint: 50k empty arrays (obj 32-class + data 16-class today).
  "live-arr-empty-50k": {
    src: `fn main() -> i32 {
  let mut keep: Array[Array[i32]] = array_new();
  let mut i = 0;
  while i < 50000 { keep.push(array_new()); i += 1; }
  keep.get(0).len() as i32 + keep.get(49999).len() as i32
}`,
  },
  // Footprint: 50k empty maps (obj 32 + table 128 today).
  "live-map-empty-50k": {
    src: `fn main() -> i32 {
  let mut keep: Array[Map[i32, i32]] = array_new();
  let mut i = 0;
  while i < 50000 { keep.push(map_new()); i += 1; }
  keep.get(0).len() as i32 + keep.get(49999).len() as i32
}`,
  },
  // Footprint: 50k live 3-field structs.
  "live-struct3-50k": {
    src: `struct S3 { a: i32, b: i32, c: i32 }
fn main() -> i32 {
  let mut keep: Array[S3] = array_new();
  let mut i = 0;
  while i < 50000 { keep.push(S3 { a: i, b: i, c: i }); i += 1; }
  keep.get(0).a + keep.get(49999).c
}`,
  },
  // Churn: 200k mixed-size string builds dropped immediately (free-list
  // traffic; peak shows retained slack, time shows allocator cost).
  "churn-mixed-200k": {
    src: `fn main() -> i32 {
  let mut base1 = ${lit(20)};
  let mut base2 = ${lit(60)};
  let mut sum = 0;
  let mut i = 0;
  while i < 200000 {
    let s = base1 + "x";
    let t = base2 + "x";
    sum += s.len() as i32 + t.len() as i32;
    i += 1;
  }
  sum
}`,
  },
  // The reliability soak's inner shape at 200k (concat churn + compare).
  "soak-strings-200k": {
    src: `fn soakStep(n: i32) -> i64 {
  let a = "soak-";
  let b = "iter";
  let s1 = "soak-\${n}-\${b}";
  let s2 = "soak-\${n}-\${b}";
  let mut sum: i64 = 0;
  if s1 == s2 {
    sum = s1.len() as i64;
  } else {
    sum = -1;
  }
  sum
}
fn main() -> i32 {
  let mut sum: i64 = 0;
  let mut i = 0;
  while i < 200000 { sum += soakStep(i % 97); i += 1; }
  sum as i32
}`,
  },
  // Timing sanity kernel: collection-heavy loop (push, map set/get, string
  // churn) — the no-wall-regression gate reads this, pages as witness.
  "sanity-kernel": {
    src: `fn main() -> i32 {
  let mut a: Array[i32] = array_new();
  let mut m: Map[i32, i32] = map_new();
  let mut s: Set[i32] = set_new();
  let mut base = ${lit(20)};
  let mut acc = 0;
  let mut i = 0;
  while i < 200000 {
    a.push(i);
    m.set(i & 65535, i);
    s.add(i & 65535);
    let t = base + "x";
    acc += t.len() as i32;
    if i >= 100 && i % 3 == 0 { acc += a.get(i - 100); }
    i += 1;
  }
  acc + a.len() + m.len() + s.len()
}`,
  },
};

const argv = process.argv.slice(2);
const savePath = (() => {
  const i = argv.indexOf("--save");
  return i >= 0 ? argv[i + 1] : null;
})();
const only = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--save");
const results = {};
for (const [name, { src }] of Object.entries(cases)) {
  if (only.length > 0 && !only.includes(name)) continue;
  const r = compile(src);
  if (!r.ok) {
    console.log(`${name}: COMPILE FAIL ${r.diagnostics[0] ? r.diagnostics[0].message : "?"}`);
    continue;
  }
  let out = "";
  const inst = await instantiateRho(r.wasm, (chunk) => { out += chunk; });
  const before = inst.exports.memory.buffer.byteLength;
  // Warm once (page high-water is sticky; take a fresh instance for pages).
  const t0 = performance.now();
  const ret = inst.exports.main();
  const ms = performance.now() - t0;
  const after = inst.exports.memory.buffer.byteLength;
  const live = inst.exports.__rho_live_objects();
  // Fresh instance for a clean second timing (JIT warmed by the first run).
  const inst2 = await instantiateRho(r.wasm, () => {});
  const t1 = performance.now();
  inst2.exports.main();
  const ms2 = performance.now() - t1;
  const msMin = Math.min(ms, ms2);
  results[name] = { pages: (after - before) / PAGE, bytes: after - before, live, ret, msMin, wasm: r.wasm.length };
  console.log(
    `${name}: +${(after - before) / PAGE} pages, live ${live}, ret ${ret}, ms ${msMin.toFixed(1)}, wasm ${r.wasm.length} B`,
  );
}
if (savePath) {
  writeFileSync(savePath, JSON.stringify(results, null, 2) + "\n");
  console.log(`saved ${savePath}`);
}
