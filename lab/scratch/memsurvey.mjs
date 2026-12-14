// MEM-lane survey: where memory goes, one isolated allocator behavior per case.
// Pages are deterministic (allocation shape), so pages — not wall time — are
// the trustworthy currency while the machine is shared; ms is reported for
// sanity only.
//   node lab/scratch/memsurvey.mjs [section|name ...]
// Sections: layout, grow, freelist, elements
import { compile, instantiateRho } from "../../packages/compiler/dist/src/index.js";

const PAGE = 65536;

// A literal of exactly n ASCII 'a' characters (n >= 1).
const lit = (n) => '"' + "a".repeat(n) + '"';

// A string of exact length L kept live in an array: the left operand is a
// local holding a pool literal (never a constant fold, never single-owner),
// so rho_str_concat allocates exactly align8(20 + L) — the class staircase
// shows up directly as bytes per kept string.
function strLenCase(L, n) {
  return `fn main() -> i32 {
  let mut keep: Array[string] = array_new();
  let mut base = ${lit(Math.max(1, L - 1))};
  let mut i = 0;
  while i < ${n} { keep.push(base + "x"); i += 1; }
  keep.get(0).len() + keep.get(${n - 1}).len() as i32
}`;
}

const cases = {
  // ---- layout: N live objects of one shape; pages/N = footprint each ----
  "baseline-empty": {
    sec: "layout",
    src: `fn main() -> i32 { 0 }`,
  },
  "arr-empty-4k": {
    sec: "layout",
    src: `fn main() -> i32 {
  let mut keep: Array[Array[i32]] = array_new();
  let mut i = 0;
  while i < 4000 { keep.push(array_new()); i += 1; }
  keep.len() as i32
}`,
  },
  "map-empty-4k": {
    sec: "layout",
    src: `fn main() -> i32 {
  let mut keep: Array[Map[i32, i32]] = array_new();
  let mut i = 0;
  while i < 4000 { keep.push(map_new()); i += 1; }
  keep.len() as i32
}`,
  },
  "set-empty-4k": {
    sec: "layout",
    src: `fn main() -> i32 {
  let mut keep: Array[Set[i32]] = array_new();
  let mut i = 0;
  while i < 4000 { keep.push(set_new()); i += 1; }
  keep.len() as i32
}`,
  },
  "bytes-empty-4k": {
    sec: "layout",
    src: `fn main() -> i32 {
  let mut keep: Array[Bytes] = array_new();
  let mut i = 0;
  while i < 4000 { keep.push(Bytes.new()); i += 1; }
  keep.len() as i32
}`,
  },
  "bytes-empty-cap-4k": {
    sec: "layout",
    src: `fn main() -> i32 {
  let mut keep: Array[Bytes] = array_new();
  let mut i = 0;
  while i < 4000 { keep.push(Bytes.new(8)); i += 1; }
  keep.len() as i32
}`,
  },
  "str-len4-4k": { sec: "layout", src: strLenCase(4, 4000) },
  "str-len12-4k": { sec: "layout", src: strLenCase(12, 4000) },
  "str-len13-4k": { sec: "layout", src: strLenCase(13, 4000) },
  "str-len20-4k": { sec: "layout", src: strLenCase(20, 4000) },
  "str-len28-4k": { sec: "layout", src: strLenCase(28, 4000) },
  "str-len44-4k": { sec: "layout", src: strLenCase(44, 4000) },
  "str-len45-4k": { sec: "layout", src: strLenCase(45, 4000) },
  "str-len60-2k": { sec: "layout", src: strLenCase(60, 2000) },
  "str-len108-2k": { sec: "layout", src: strLenCase(108, 2000) },
  "str-len109-2k": { sec: "layout", src: strLenCase(109, 2000) },
  "struct1-4k": {
    sec: "layout",
    src: `struct S1 { a: i32 }
fn main() -> i32 {
  let mut keep: Array[S1] = array_new();
  let mut i = 0;
  while i < 4000 { keep.push(S1 { a: i }); i += 1; }
  keep.get(0).a + keep.get(3999).a
}`,
  },
  "struct3-4k": {
    sec: "layout",
    src: `struct S3 { a: i32, b: i32, c: i32 }
fn main() -> i32 {
  let mut keep: Array[S3] = array_new();
  let mut i = 0;
  while i < 4000 { keep.push(S3 { a: i, b: i, c: i }); i += 1; }
  keep.get(0).a + keep.get(3999).c
}`,
  },
  "struct6-4k": {
    sec: "layout",
    src: `struct S6 { a: i32, b: i32, c: i32, d: i32, e: i32, f: i32 }
fn main() -> i32 {
  let mut keep: Array[S6] = array_new();
  let mut i = 0;
  while i < 4000 { keep.push(S6 { a: i, b: i, c: i, d: i, e: i, f: i }); i += 1; }
  keep.get(0).a + keep.get(3999).f
}`,
  },
  "closure-4k": {
    sec: "layout",
    src: `fn main() -> i32 {
  let mut keep: Array[(i32) -> i32] = array_new();
  let mut i = 0;
  while i < 4000 {
    let base = i;
    let f = fn(x: i32) -> i32 { base + x };
    keep.push(f);
    i += 1;
  }
  keep.get(0)(1) + keep.get(3999)(1)
}`,
  },

  // ---- grow: peak pages of one collection driven through its growth law ----
  "arr-push-64k": {
    sec: "grow",
    src: `fn main() -> i32 {
  let mut a: Array[i32] = array_new();
  let mut i = 0;
  while i < 65536 { a.push(i); i += 1; }
  let s = a.get(0) + a.get(65535);
  s
}`,
  },
  "arr-fill-64k": {
    sec: "grow",
    src: `fn main() -> i32 {
  let mut a: Array[i32] = array_new();
  let mut i = 0;
  while i < 65536 { a.push(7); i += 1; }
  let mut s = 0;
  let mut j = 0;
  while j < 65536 { s += a.get(j); j += 1; }
  s - a.get(65535)
}`,
  },
  "arr-push-65537": {
    sec: "grow",
    src: `fn main() -> i32 {
  let mut a: Array[i32] = array_new();
  let mut i = 0;
  while i < 65537 { a.push(i); i += 1; }
  a.get(65536)
}`,
  },
  "bytes-push-64k": {
    sec: "grow",
    src: `fn main() -> i32 {
  let mut b: Bytes = Bytes.new();
  let mut i = 0;
  while i < 65536 { b.push(i as i32 & 255); i += 1; }
  b.get(0) as i32 + b.get(65535) as i32
}`,
  },
  "bytes-prealloc-64k": {
    sec: "grow",
    src: `fn main() -> i32 {
  let mut b = Bytes.new(65536);
  let mut i = 0;
  while i < 65536 { b.push(i as i32 & 255); i += 1; }
  b.get(0) as i32 + b.get(65535) as i32
}`,
  },
  "str-append-32k": {
    sec: "grow",
    src: `fn main() -> i32 {
  let mut s = "x";
  let mut i = 0;
  while i < 32768 { s += "y"; i += 1; }
  s.len() as i32
}`,
  },
  "map-grow-10k": {
    sec: "grow",
    src: `fn main() -> i32 {
  let mut m: Map[i32, i32] = map_new();
  let mut i = 0;
  while i < 10000 { m.set(i, i); i += 1; }
  match m.get(9999) { Some(v) => v, None => -1 }
}`,
  },
  "map-wide-grow-10k": {
    sec: "grow",
    src: `fn main() -> i32 {
  let mut m: Map[i32, i64] = map_new();
  let mut i = 0;
  while i < 10000 { m.set(i, i as i64); i += 1; }
  match m.get(9999) { Some(v) => v as i32, None => -1 }
}`,
  },
  "set-grow-10k": {
    sec: "grow",
    src: `fn main() -> i32 {
  let mut s: Set[i32] = set_new();
  let mut i = 0;
  while i < 10000 { s.add(i); i += 1; }
  if s.has(9999) { 1 } else { 0 }
}`,
  },
  "luma-frame": {
    sec: "grow",
    src: `fn main() -> i32 {
  let n = 1920 * 1080 * 4;
  let frame: Array[byte] = array_new();
  let mut i = 0;
  while i < n { frame.push(0); i += 1; }
  let mut s = 0;
  let mut j = 0;
  while j < n { s += frame.get(j) as i32; j += 1; }
  s
}`,
  },

  // ---- freelist: alloc/fit/free cycles; reuse keeps the bump flat ----
  // 1000 exact-size strings (request align8(41) -> one class) built and
  // dropped per iteration-free pass: pages(2x) - pages(1x) ~ 0 iff reuse.
  "free-cycle-1x": {
    sec: "freelist",
    src: `fn main() -> i32 {
  let mut base = ${lit(20)};
  let mut sum = 0;
  let mut i = 0;
  while i < 1000 { let s = base + "x"; sum += s.len() as i32; i += 1; }
  sum
}`,
  },
  "free-cycle-2x": {
    sec: "freelist",
    src: `fn main() -> i32 {
  let mut base = ${lit(20)};
  let mut sum = 0;
  let mut i = 0;
  while i < 2000 { let s = base + "x"; sum += s.len() as i32; i += 1; }
  sum
}`,
  },
  "free-cycle-4x": {
    sec: "freelist",
    src: `fn main() -> i32 {
  let mut base = ${lit(20)};
  let mut sum = 0;
  let mut i = 0;
  while i < 4000 { let s = base + "x"; sum += s.len() as i32; i += 1; }
  sum
}`,
  },
  // Cross-size: pass 1 of len-21 strings (class A), pass 2 of len-61
  // (class B). The second pass must pay its own pages (exact-class pops).
  "free-cross-AB": {
    sec: "freelist",
    src: `fn main() -> i32 {
  let mut base1 = ${lit(20)};
  let mut base2 = ${lit(60)};
  let mut sum = 0;
  let mut i = 0;
  while i < 1000 { let s = base1 + "x"; sum += 1; i += 1; }
  let mut j = 0;
  while j < 1000 { let s = base2 + "x"; sum += 1; j += 1; }
  sum
}`,
  },
  "free-cross-B": {
    sec: "freelist",
    src: `fn main() -> i32 {
  let mut base2 = ${lit(60)};
  let mut sum = 0;
  let mut j = 0;
  while j < 1000 { let s = base2 + "x"; sum += 1; j += 1; }
  sum
}`,
  },
  // Mixed churn: alternate two classes 20k times, drop each — reuse must
  // keep the bump flat or name the slack.
  "churn-mixed-20k": {
    sec: "freelist",
    src: `fn main() -> i32 {
  let mut base1 = ${lit(20)};
  let mut base2 = ${lit(60)};
  let mut sum = 0;
  let mut i = 0;
  while i < 20000 {
    let s = base1 + "x";
    let t = base2 + "x";
    sum += s.len() as i32 + t.len() as i32;
    i += 1;
  }
  sum
}`,
  },
  // A push-grown array dropped, then rebuilt: the retired doubling chain
  // (classes 16..512K) should be popped by the second chain exactly.
  "chain-once-16k": {
    sec: "freelist",
    src: `fn main() -> i32 {
  let mut a: Array[i32] = array_new();
  let mut i = 0;
  while i < 16384 { a.push(i); i += 1; }
  a.get(16383)
}`,
  },
  "chain-twice-16k": {
    sec: "freelist",
    src: `fn main() -> i32 {
  let mut a: Array[i32] = array_new();
  let mut i = 0;
  while i < 16384 { a.push(i); i += 1; }
  let first = a.get(16383);
  let mut b: Array[i32] = array_new();
  let mut j = 0;
  while j < 16384 { b.push(j); j += 1; }
  first + b.get(16383)
}`,
  },

  // ---- elements: slope between two sizes = bytes per element ----
  "arr-slope-32k": {
    sec: "elements",
    src: `fn main() -> i32 {
  let mut a: Array[i32] = array_new();
  let mut i = 0;
  while i < 32768 { a.push(i); i += 1; }
  a.get(32767)
}`,
  },
  "arr-slope-64k": {
    sec: "elements",
    src: `fn main() -> i32 {
  let mut a: Array[i32] = array_new();
  let mut i = 0;
  while i < 65536 { a.push(i); i += 1; }
  a.get(65535)
}`,
  },
  "map-slope-5k": {
    sec: "elements",
    src: `fn main() -> i32 {
  let mut m: Map[i32, i32] = map_new();
  let mut i = 0;
  while i < 5000 { m.set(i, i); i += 1; }
  m.get(4999)
}`,
  },
  "map-slope-10k": {
    sec: "elements",
    src: `fn main() -> i32 {
  let mut m: Map[i32, i32] = map_new();
  let mut i = 0;
  while i < 10000 { m.set(i, i); i += 1; }
  m.get(9999)
}`,
  },
  "set-slope-5k": {
    sec: "elements",
    src: `fn main() -> i32 {
  let mut s: Set[i32] = set_new();
  let mut i = 0;
  while i < 5000 { s.add(i); i += 1; }
  s.has(4999) as i32
}`,
  },
  "set-slope-10k": {
    sec: "elements",
    src: `fn main() -> i32 {
  let mut s: Set[i32] = set_new();
  let mut i = 0;
  while i < 10000 { s.add(i); i += 1; }
  s.has(9999) as i32
}`,
  },
};

// Ideal peak for a growth case, in bytes, from the documented layout laws
// (header 8 + tag 4; string 20 + cap; array/bytes obj 24; map/set obj 32;
// slots 16/24 at load factor 0.75 doubling from 8; array data cap*stride
// doubling from 4 slots; bytes doubling from 8 B).
function idealBytes(name) {
  switch (name) {
    case "arr-push-64k":
    case "arr-fill-64k":
    case "arr-slope-64k":
      return 24 + 131072 * 4; // cap doubles to 131072
    case "arr-push-65537":
      return 24 + 131072 * 4; // just past 65536: cap 131072
    case "arr-slope-32k":
      return 24 + 32768 * 4; // exactly a doubling boundary
    case "bytes-push-64k":
    case "bytes-prealloc-64k":
      return 24 + 65536; // bytes cap reaches 65536
    case "str-append-32k":
      return 20 + 32768; // one final string, cap 32768
    case "map-grow-10k":
    case "map-slope-10k":
      return 32 + 16384 * 16; // slots double to 16384
    case "map-slope-5k":
      return 32 + 8192 * 16;
    case "map-wide-grow-10k":
      return 32 + 16384 * 24;
    case "set-grow-10k":
    case "set-slope-10k":
      return 32 + 16384 * 16;
    case "set-slope-5k":
      return 32 + 8192 * 16;
    case "luma-frame":
      return 24 + 8294400; // fill path: cap = len exactly
    case "chain-once-16k":
    case "chain-twice-16k":
      return 24 + 16384 * 4; // live at end (chain-once) / peak
    default:
      return null;
  }
}

const only = process.argv.slice(2);
const results = [];
for (const [name, { src, sec }] of Object.entries(cases)) {
  if (
    only.length > 0 &&
    !only.includes(name) &&
    !only.includes(sec)
  ) {
    continue;
  }
  const r = compile(src);
  if (!r.ok) {
    console.log(`${name}: COMPILE FAIL ${r.diagnostics[0] ? r.diagnostics[0].message : "?"}`);
    continue;
  }
  let out = "";
  const inst = await instantiateRho(r.wasm, (chunk) => { out += chunk; });
  const before = inst.exports.memory.buffer.byteLength;
  const t0 = performance.now();
  const ret = inst.exports.main();
  const ms = performance.now() - t0;
  const after = inst.exports.memory.buffer.byteLength;
  const delta = after - before;
  const live = inst.exports.__rho_live_objects();
  const ideal = idealBytes(name);
  const idealStr =
    ideal === null ? "" : ` ideal ${(ideal / PAGE).toFixed(2)}p over x${(delta / ideal).toFixed(2)}`;
  results.push({ name, sec, delta, live, ms, wasm: r.wasm.length });
  console.log(
    `${name}: +${delta} B = ${(delta / PAGE).toFixed(2)} pages, live ${live}, ret ${ret}` +
    `${out ? ` out ${JSON.stringify(out)}` : ""}, ms ${ms.toFixed(1)}, wasm ${r.wasm.length} B${idealStr}`,
  );
}

// Footprint-per-object table for the layout section (fixed N per case).
const perObj = {
  "arr-empty-4k": 4000, "map-empty-4k": 4000, "set-empty-4k": 4000,
  "bytes-empty-4k": 4000, "bytes-empty-cap-4k": 4000,
  "str-len4-4k": 4000, "str-len12-4k": 4000, "str-len13-4k": 4000,
  "str-len20-4k": 4000, "str-len28-4k": 4000, "str-len44-4k": 4000,
  "str-len45-4k": 4000, "str-len60-2k": 2000, "str-len108-2k": 2000,
  "str-len109-2k": 2000,
  "struct1-4k": 4000, "struct3-4k": 4000, "struct6-4k": 4000,
  "closure-4k": 4000,
};
if (only.length === 0 || only.includes("layout")) {
  console.log("\n-- bytes per kept object (pages delta / N; incl. page rounding) --");
  for (const [name, n] of Object.entries(perObj)) {
    const r = results.find((x) => x.name === name);
    if (r) console.log(`${name}: ${(r.delta - (r.delta % PAGE)) / n}..${Math.ceil(r.delta / PAGE) * PAGE / n} B/obj (raw ${(r.delta / n).toFixed(1)})`);
  }
}
