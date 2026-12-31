// The collection and call-surface claims: the typed scalar arrays and
// their views, user-function inlining, collection literals with the
// Type.new() sugar and deferred init, default parameter values, and
// function overloads.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

export const collections = [
  // ---- the typed scalar arrays (collections by copy) ----
  // Array[i32]/[i64]/[f32]/[f64]/[bool]/[char] cross under the same
  // pointer/length contract, element i at data + width*i (4-byte word
  // slots for i32/f32/bool/char, 8-byte for i64/f64, all under the shared
  // scalar-array tag). The probes drive the raw protocol by hand —
  // rho_abi_alloc(len, kind), one typed set into the data region, gather
  // the result, one rho_abi_free — and pin the ownership law with the
  // leak counter: a parameter object is the module's from the call on (no
  // host free, live back to 0), a result object is the host's until freed.
  ["boundary/array-i32-elements",
    'pub fn sum(xs: Array[i32]) -> i32 {\n  let mut t = 0;\n  let mut i = 0;\n  while i < xs.len() {\n    t += xs.get(i);\n    i += 1;\n  }\n  t\n}\npub fn ramp(n: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, passTyped, gatherTyped, free, expect, live }) => {
        expect(ex.sum(passTyped(new Int32Array([1, 2, 3, -4]), 8, Int32Array)), 2, "word slots sum");
        expect(live(), 0, "the parameter object is the module's from the call on");
        const r = ex.ramp(5);
        expect(live(), 1, "the result object is the host's until freed");
        expect([...gatherTyped(r, Int32Array)], [0, 1, 2, 3, 4], "elements gather at the 4-byte stride");
        free(r);
        const r2 = ex.ramp(3);
        const out = [...gatherTyped(r2, Int32Array)];
        free(r2);
        expect(live(), 0, "one release per result object, exactly once each");
        return out;
      },
      want: [0, 1, 2], endLive: 0 }],

  ["boundary/array-i64-wide-slots",
    'pub fn total(xs: Array[i64]) -> i64 {\n  let mut t: i64 = 0;\n  let mut i = 0;\n  while i < xs.len() {\n    t += xs.get(i);\n    i += 1;\n  }\n  t\n}\npub fn make() -> Array[i64] {\n  let mut a: Array[i64] = Array.new();\n  a.push(1);\n  a.push(0 - 2);\n  a.push(4611686018427387904);\n  a\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, passTyped, gatherTyped, free, expect, live }) => {
        const big = 4611686018427387904n;
        // BigInts do not JSON-serialize (the `expect` helper stringify's both
        // sides), so the i64 comparisons stay element-wise.
        const total = ex.total(passTyped(new BigInt64Array([1n, 2n, big]), 9, BigInt64Array));
        if (total !== big + 3n) throw new Error(`8-byte slots: ${total}, want ${big + 3n}`);
        expect(live(), 0, "the wide parameter releases inside the call");
        const r = ex.make();
        // BigInts do not JSON-serialize, so the gather compares element-wise.
        const got = [...gatherTyped(r, BigInt64Array)];
        if (got.length !== 3 || got[0] !== 1n || got[1] !== -2n || got[2] !== big) {
          throw new Error(`wide elements: ${got.join(", ")}, want 1, -2, ${big}`);
        }
        free(r);
        expect(live(), 0, "the wide result frees with one rho_abi_free");
        return "i64 wide slots ok";
      },
      want: "i64 wide slots ok", endLive: 0 }],

  ["boundary/array-f32-f64-roundtrip",
    'pub fn scale(xs: Array[f32], k: f32) -> Array[f32] {\n  let mut a: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < xs.len() {\n    a.push(xs.get(i) * k);\n    i += 1;\n  }\n  a\n}\npub fn squares(xs: Array[f64]) -> Array[f64] {\n  let mut a: Array[f64] = Array.new();\n  let mut i = 0;\n  while i < xs.len() {\n    a.push(xs.get(i) * xs.get(i));\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, passTyped, gatherTyped, free, expect, live }) => {
        const r = ex.scale(passTyped(new Float32Array([1.0, 2.0, 4.0]), 10, Float32Array), 2.0);
        expect([...gatherTyped(r, Float32Array)], [2.0, 4.0, 8.0], "f32 elements cross at f32 precision");
        free(r);
        const s = ex.squares(passTyped(new Float64Array([1.5, 2.5]), 11, Float64Array));
        expect([...gatherTyped(s, Float64Array)], [2.25, 6.25], "f64 elements cross exactly");
        free(s);
        expect(live(), 0, "both float results freed");
        return "float arrays ok";
      },
      want: "float arrays ok", endLive: 0 }],

  ["boundary/array-bool-words",
    'pub fn count(xs: Array[bool]) -> i32 {\n  let mut t = 0;\n  let mut i = 0;\n  while i < xs.len() {\n    if xs.get(i) {\n      t += 1;\n    }\n    i += 1;\n  }\n  t\n}\npub fn toggle(xs: Array[bool]) -> Array[bool] {\n  let mut a: Array[bool] = Array.new();\n  let mut i = 0;\n  while i < xs.len() {\n    a.push(!xs.get(i));\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, passBools, gatherBools, free, expect, live }) => {
        expect(ex.count(passBools([true, false, true, true], 12)), 3, "bools read as 0/1 words");
        const r = ex.toggle(passBools([true, false], 12));
        expect(gatherBools(r), [false, true], "bool elements round trip");
        free(r);
        expect(live(), 0, "the bool parameter and result release");
        return "bool words ok";
      },
      want: "bool words ok", endLive: 0 }],

  ["boundary/array-char-codepoints",
    'pub fn codeOf(cs: Array[char]) -> i32 {\n  let mut t = 0;\n  let mut i = 0;\n  while i < cs.len() {\n    t += cs.get(i) as i32;\n    i += 1;\n  }\n  t\n}\npub fn astral() -> char { \'\\u{1F600}\' }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, passTyped, expect, live }) => {
        expect(ex.codeOf(passTyped(new Uint32Array([65, 0x1f600, 0x10ffff]), 13, Uint32Array)), 65 + 0x1f600 + 0x10ffff, "code points ride word slots");
        expect(ex.astral(), 0x1f600, "an astral char result");
        expect(live(), 0, "the char-array parameter releases inside the call");
        return "char arrays ok";
      },
      want: "char arrays ok", endLive: 0 }],

  ["boundary/array-empty",
    'pub fn count(xs: Array[i32]) -> i32 { xs.len() }\npub fn none() -> Array[i32] { Array.new() }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, passTyped, gatherTyped, free, expect, live }) => {
        expect(ex.count(passTyped(new Int32Array([]), 8, Int32Array)), 0, "an empty parameter crosses");
        expect(live(), 0, "the empty parameter releases");
        const r = ex.none();
        expect(gatherTyped(r, Int32Array).length, 0, "an empty result gathers empty");
        free(r);
        expect(live(), 0, "the empty result releases");
        return 0;
      },
      want: 0, endLive: 0 }],

  ["boundary/array-big-pagebound",
    'pub fn sum(xs: Array[i32]) -> i32 {\n  let mut t = 0;\n  let mut i = 0;\n  while i < xs.len() {\n    t += xs.get(i);\n    i += 1;\n  }\n  t\n}\npub fn ramp(n: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, passTyped, gatherTyped, free, expect, live }) => {
        // 2M elements: the parameter ALLOC grows linear memory mid-call,
        // the module's answer must survive the growth, and the result's
        // 8 MiB gather reads a region past the ORIGINAL page count.
        const big = new Int32Array(2_000_000);
        big[1_999_999] = 7;
        expect(ex.sum(passTyped(big, 8, Int32Array)), 7, "a 2M-element parameter crosses the growth");
        expect(live(), 0, "the big parameter releases inside the call");
        const r = ex.ramp(2_000_000);
        const out = gatherTyped(r, Int32Array);
        expect(out.length, 2_000_000, "the 8 MiB result gathers whole");
        expect(out[1_999_999], 1_999_999, "the last element is exact");
        free(r);
        expect(live(), 0, "the big result releases with one free");
        return out.length;
      },
      want: 2_000_000, endLive: 0 }],

  // ---- typed scalar-array views (the glue's [web.views] law, raw) ----
  // The view cells for the kinds that have a JS typed array: the exact
  // class over the payload region — len at +12, the data pointer at +20,
  // whose buffers come off rho_raw_alloc 8-byte aligned, so the wide
  // i64/f64 classes view as legal as the word-width ones. Array[bool]
  // has no view: JS has no boolean typed array, and a plain boolean[]
  // cannot alias module memory — the copy row stays its only mapping.
  // Three probes pin the glue's law at the raw layer: the module reads
  // the view's writes and the object is host-owned until one
  // rho_abi_free; a growth detaches every held view while the object
  // pointer survives it; and the same function read copy-vs-view
  // answers identically over different backing.
  ["boundary/typed-view-release",
    'pub fn sum(xs: Array[i32]) -> i32 {\n  let mut t = 0;\n  let mut i = 0;\n  while i < xs.len() {\n    t += xs.get(i);\n    i += 1;\n  }\n  t\n}\npub fn ramp(n: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, viewTyped, expect, free, live }) => {
        // A parameter viewed where it lies: writes through the view are
        // exactly what the module reads mid-call.
        const p = ex.rho_abi_alloc(3, 8);
        const pv = viewTyped(p, Int32Array);
        pv[0] = 10; pv[1] = 20; pv[2] = 5;
        expect(ex.sum(p), 35, "the module read the view's writes");
        expect(live(), 0, "the parameter object was the module's from the call on");
        // A result viewed where it lies: the exact class over the payload
        // region, host-owned until its one release.
        const r = ex.ramp(6);
        const rv = viewTyped(r, Int32Array);
        expect([...rv], [0, 1, 2, 3, 4, 5], "the region read where it lies");
        expect(rv.buffer === ex.memory.buffer, true, "the view aliases module memory — a copy never could");
        expect(live(), 1, "the view's object is live before its release");
        const out = [...rv];
        free(r);
        expect(live(), 0, "one release, exactly once");
        return out;
      },
      want: [0, 1, 2, 3, 4, 5], endLive: 0 }],

  ["boundary/typed-view-growth",
    'pub fn ramp(n: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, viewTyped, expect, free, live }) => {
        const held = ex.ramp(4);
        const hv = viewTyped(held, Int32Array);
        expect([...hv], [0, 1, 2, 3], "the held view before any growth");
        // A growth-causing allocation: a 1.2 MB Bytes payload grows linear
        // memory mid-alloc. The growth detaches every ArrayBuffer the old
        // memory backed — the held typed view reads byteLength 0, the
        // same growth-detach law the byte views live by.
        const big = ex.rho_abi_alloc(1200000, 2);
        expect(hv.byteLength, 0, "the growth detached the held view");
        // The object pointer survives the growth: one free each,
        // exactly once.
        free(held);
        free(big);
        // A fresh view rides the memory current now — never detached.
        const fresh = ex.ramp(3);
        expect([...viewTyped(fresh, Int32Array)], [0, 1, 2], "a fresh view over the grown memory");
        free(fresh);
        expect(live(), 0, "every object released exactly once across the growth");
        return 0;
      },
      want: 0, endLive: 0 }],

  ["boundary/typed-view-vs-copy",
    'pub fn twain(first: i64, second: i64) -> Array[i64] {\n  let mut out: Array[i64] = Array.new();\n  out.push(first);\n  out.push(second);\n  out\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, viewTyped, gatherTyped, free, expect, live }) => {
        // The same function read both ways: the copy gather is a fresh
        // JS-owned buffer, the view is the module's own memory — identical
        // values, different backing, the same one-free ownership law over
        // both reads.
        const big = 4611686018427387904n;
        const r1 = ex.twain(5n, big);
        const copied = gatherTyped(r1, BigInt64Array);
        expect(copied.buffer === ex.memory.buffer, false, "the copy does not alias module memory");
        const r2 = ex.twain(5n, big);
        const viewed = viewTyped(r2, BigInt64Array);
        expect(viewed.buffer === ex.memory.buffer, true, "the view is the module's memory");
        // BigInts do not JSON-serialize (the `expect` helper stringify's
        // both sides), so the value comparison stays element-wise.
        if (viewed.length !== 2 || viewed[0] !== 5n || viewed[1] !== big || copied[0] !== viewed[0] || copied[1] !== viewed[1]) {
          throw new Error(`copy-vs-view: copied ${copied.join(", ")}, viewed ${viewed.join(", ")}`);
        }
        free(r1);
        free(r2);
        expect(live(), 0, "both result objects released exactly once");
        return "typed view vs copy ok";
      },
      want: "typed view vs copy ok", endLive: 0 }],

  // ---- user-function inlining ----
  // The INLINE sentinel compiles TWO sources (a helper-call variant and a
  // hand-written twin), runs both, and asserts: identical main() results,
  // zero leaks on both sides, and the function-count law — `helper` is below
  // the body budget, so the with-helper module carries exactly the twin's
  // bodies (the mapped call left no standalone function behind). Set
  // wantRet.expectHelperBody for the negative probe: an over-budget helper
  // must stay a real call, so the with-helper module carries exactly ONE more
  // body than the twin. A red here means the inliner either dropped the
  // arithmetic (checksum mismatch), leaked across the inlined boundary, or
  // wrongly kept/dropped the helper body.
  //
  // A small helper called in a loop: the mapped body joins the loop body and
  // the helper leaves the module entirely.
  ["inline/arithmetic-checksum-loop",
    'fn mix(a: i32, b: i32) -> i32 {\n  let t = a * 31 + b;\n  let u = t & 0x7FFF;\n  return u + 12345;\n}\nfn main() -> i32 {\n  let mut total = 7;\n  for i in 0..20 {\n    total = mix(total + i, i + 3);\n  }\n  return total & 0xFFFF;\n}\n',
    "INLINE",
    { helper: "mix",
      withoutHelper:
        'fn main() -> i32 {\n  let mut total = 7;\n  for i in 0..20 {\n    let t = (total + i) * 31 + (i + 3);\n    let u = t & 0x7FFF;\n    total = u + 12345;\n  }\n  return total & 0xFFFF;\n}\n' }],
  // Early returns: the callee's dispatch ifs wrap in one region and its
  // returns become block exits carrying the call's value; every branch of the
  // checksum (negative, mid, over, boundary) takes a different path.
  ["inline/early-return-checksum",
    'fn clamp(x: i32) -> i32 {\n  if x < 0 {\n    return 0;\n  }\n  if x > 100 {\n    return 100;\n  }\n  x\n}\nfn main() -> i32 {\n  let mut s = 0;\n  s += clamp(0 - 5);\n  s += clamp(42);\n  s += clamp(1000);\n  s += clamp(100);\n  s += clamp(0);\n  return s;\n}\n',
    "INLINE",
    { helper: "clamp",
      withoutHelper:
        'fn clamp2(x: i32) -> i32 {\n  if x < 0 {\n    return 0;\n  }\n  if x > 100 {\n    return 100;\n  }\n  x\n}\nfn main() -> i32 {\n  let mut s = 0;\n  s += clamp2(0 - 5) * 3;\n  s += clamp2(42) * 3;\n  s += clamp2(1000) * 3;\n  s += clamp2(100) * 3;\n  s += clamp2(0) * 3;\n  return s / 3;\n}\n' }],
  // A closure-creating callee inlined into a loop: the closure object
  // allocates (and dies) once per iteration through the inlined region, and
  // its hoisted body is reached through the funcref table exactly as before.
  // Standard probe format — the runner's leak check does the verifying.
  ["inline/closure-callee-in-loop",
    'fn scale(base: i32, times: i32) -> i32 {\n  let f = fn(x: i32) -> i32 {\n    return x * base;\n  };\n  return f(times);\n}\nfn main() -> i32 {\n  let mut s = 0;\n  for i in 0..4 {\n    s += scale(i + 1, 10);\n  }\n  return s;\n}\n',
    "", 100],
  // Negative: a callee above the body budget keeps its call sites.
  ["inline/over-budget-stays-call",
    'fn bigmix(a: i32, b: i32) -> i32 {\n  let t = a * 31 + b;\n  let u = t ^ (t >> 4);\n  let v = u + 12345;\n  let w = v - (v / 97) * 97;\n  let z = w & 0x7FFF;\n  let q = z | (t << 3);\n  let r = q - (q / 251) * 251;\n  let s2 = r & 0xFFFF;\n  let p = s2 + (t / 7);\n  let m = p ^ (p >> 9);\n  let n = m + 424242;\n  return n;\n}\nfn main() -> i32 {\n  let mut total = 7;\n  for i in 0..6 {\n    total = bigmix(total + i, i + 3);\n  }\n  return total & 0xFFFF;\n}\n',
    "INLINE",
    { helper: "bigmix", expectHelperBody: true,
      withoutHelper:
        'fn main() -> i32 {\n  let mut total = 7;\n  for i in 0..6 {\n    let t = (total + i) * 31 + (i + 3);\n    let u = t ^ (t >> 4);\n    let v = u + 12345;\n    let w = v - (v / 97) * 97;\n    let z = w & 0x7FFF;\n    let q = z | (t << 3);\n    let r = q - (q / 251) * 251;\n    let s2 = r & 0xFFFF;\n    let p = s2 + (t / 7);\n    let m = p ^ (p >> 9);\n    let n = m + 424242;\n    total = n;\n  }\n  return total & 0xFFFF;\n}\n' }],

  // ---- collection literals, Type.new() sugar, deferred init ----
  // The lowering law: a literal lowers to exactly the `*_new` + insert
  // sequence the builtin calls spell, so the two spellings must behave
  // identically — the map one near-byte-identically (CODE-EQ; the residual
  // diff is the spans the staged records carry, never the insert logic).
  // Since the wide-literal cure's hoisted receiver/key/value slots the literal also
  // declares three fewer locals than the twin (the twin spells a fresh
  // receiver read per call), so the residual additionally carries the
  // re-encoded local indices after the declaration — measured 885 differing
  // bytes over the shared prefix and an 8-byte length delta on this probe's
  // two-entry shape; the budgets sit above both with headroom, and the run
  // law (same result, both leak-free) still pins the insert behavior.
  ["lit/map-literal-eq-builtin",
    'fn main() -> i32 {\n  let m: Map[string, i32] = {"a": 1, "b": 2};\n  return m.len();\n}\n',
    "CODE-EQ",
    { twin: 'fn main() -> i32 {\n  let mut m: Map[string, i32] = Map.new();\n  m.set("a", 1);\n  m.set("b", 2);\n  return m.len();\n}\n',
      maxDiffBytes: 1200, maxLenDelta: 32 }],
  ["lit/array-literal-push-law",
    'fn main() -> i32 {\n  let a: Array[i32] = [3, 1, 2];\n  let mut lo = a[0];\n  if a[1] < lo { lo = a[1]; }\n  if a[2] < lo { lo = a[2]; }\n  return a.len() * 10 + lo;\n}\n',
    "", 31],
  ["lit/nested-and-inferred",
    'fn main() -> i32 {\n  let grid: Array[Array[i32]] = [[1, 2], [3, 4]];\n  let pairs = {"one": 1, "two": 2};\n  let tags = {"x", "y"};\n  return grid[1][1] * 100 + pairs.len() * 10 + tags.len();\n}\n',
    "", 422],
  ["lit/empty-map-and-one-elem-set",
    'fn main() -> i32 {\n  let m: Map[string, i32] = {};\n  let s: Set[i32] = {7,};\n  return m.len() * 10 + s.len();\n}\n',
    "", 1],
  ["lit/set-dedup-and-mutation",
    'fn main() -> i32 {\n  let mut s: Set[string] = {"a", "bb", "a"};\n  s.add("ccc");\n  s.remove("a");\n  let mut n = 0;\n  for e in s {\n    n += e.len();\n  }\n  return n;\n}\n',
    "", 5],
  // Statement-leading `{` keeps the block: a scoped binding with a tail,
  // exactly the reading the grammar had before the literals existed.
  ["lit/statement-brace-stays-block",
    'fn main() -> i32 {\n  let outer = 5;\n  {\n    let outer = 1;\n    outer\n  }\n  return outer + 1;\n}\n',
    "", 6],
  ["lit/map-loop-leak-clean",
    'fn main() -> i32 {\n  let mut n = 0;\n  while n < 300 {\n    let m: Map[i32, Array[i32]] = {1: [1, 2], 2: [3]};\n    n += m.len();\n  }\n  return n;\n}\n',
    "", 300],
  // ---- default parameter values ----
  // A trailing default fills at the call site: the omitted call allocates a
  // fresh string per evaluation and the run still ends leak-free (the fill
  // is an ordinary argument expression to the RC pass). Explicit passing
  // skips the default; the defaulted string default rides every omitting
  // call.
  ["fn/defaults-omit-and-pass",
    'const WIDE: i32 = 8;\n\nfn pad(s: string, width: i32 = WIDE, punct: string = "!") -> string {\n  let mut out = s;\n  while out.len() < width {\n    out = out + ".";\n  }\n  out + punct\n}\n\nfn main() -> i32 {\n  let mut n = 0;\n  let mut acc = 0;\n  while n < 500 {\n    acc += pad("ab").len();\n    acc += pad("ab", 2).len();\n    acc += pad("ab", 2, "?").len();\n    n += 1;\n  }\n  return acc;\n}\n',
    "", 7500],
  // Defaults on a generic function (the default type-checks against the
  // instantiated signature), on an inherent method (the receiver is written,
  // the trailing step may be omitted), and an enum-constructor default whose
  // payload allocates per omitting call.
  ["fn/defaults-generic-method-enum",
    'enum Shade {\n  Pale,\n  Deep(i32),\n}\n\nfn id[T](x: T, pad: i32 = 0) -> T {\n  x\n}\n\nstruct Counter {\n  n: i32,\n}\n\nimpl Counter {\n  fn bump(self, step: i32 = 2) -> Counter {\n    Counter { n: self.n + step }\n  }\n}\n\nfn score(c: Shade = Shade.Deep(5)) -> i32 {\n  match c {\n    Shade.Pale => 1,\n    Shade.Deep(n) => n,\n  }\n}\n\nfn main() -> i32 {\n  if id(41) != 41 { return 1; }\n  if id[i64](41i64, 1) != 41 { return 2; }\n  let a = Counter { n: 5 }.bump();\n  let b = Counter { n: 5 }.bump(4);\n  if a.n != 7 { return 3; }\n  if b.n != 9 { return 4; }\n  if score() != 5 { return 5; }\n  if score(Shade.Deep(9)) != 9 { return 6; }\n  return 0;\n}\n',
    "", 0],
  // The constant law's refusal: a default that calls a runtime function has
  // no compile-time value to inline into the omitting call sites, so the
  // checker refuses the declaration (E0208, the constant-expression voice).
  ["fn/defaults-non-constant-reject",
    'fn side() -> i32 {\n  1\n}\n\nfn f(x: i32 = side()) -> i32 {\n  x\n}\n\nfn main() -> i32 {\n  f()\n}\n',
    "COMPILE-REJECT constant expression", 0],
  // ---- function overloads ----
  // Two candidates, two call sites: each call lands on the member whose exact
  // parameter types match (the i32 member and the string member return
  // unmistakably different values), and the whole run stays leak-free.
  ["ovl/two-members-dispatch",
    'fn f(a: i32) -> i32 { a + 100 }\nfn f(a: string) -> i32 { a.len() as i32 + 200 }\nfn main() -> i32 {\n  let mut n = 0;\n  while n < 50 {\n    n += 1;\n  }\n  return f(1) + f("zz") + n;\n}\n',
    "", 353],
  // Arity decides first: three members over one name, all three called.
  ["ovl/arity-dispatch",
    'fn g(a: i32) -> i32 { 1 }\nfn g(a: i32, b: i32) -> i32 { 2 }\nfn g(a: i32, b: i32, c: i32) -> i32 { 3 }\nfn main() -> i32 {\n  return g(0) * 100 + g(0, 0) * 10 + g(0, 0, 0);\n}\n',
    "", 123],
  // A type-less literal re-infers per candidate: [4, 5] can only ride the
  // Array[i32] member, so the string member is not a match and the call
  // dispatches there.
  ["ovl/literal-per-candidate",
    'fn h(a: Array[i32]) -> i32 { 10 }\nfn h(a: string) -> i32 { 20 }\nfn main() -> i32 {\n  return h([4, 5]) + h("x");\n}\n',
    "", 30],
  // The winner's element type drives the literal: [7, 1] spells Array[i32]
  // context-free (an unsuffixed literal defaults there — the literal law has
  // no i32 wrap window, so a past-i32 spelling must carry its own suffix),
  // and only the Array[i64] member can take the argument, so the elements
  // re-infer to i64 under the winner. The sum adds the past-i32 value as an
  // explicit i64 so a broken adaptation (widening the Array[i32] reading
  // instead of re-inferring) still changes the answer.
  ["ovl/literal-adapts-element-type",
    'fn w(a: Array[i64]) -> i64 {\n  let mut s: i64 = 0;\n  for v in a { s += v; }\n  return s;\n}\nfn w(a: string) -> i64 { 0 }\nfn main() -> i64 {\n  return w([7, 1]) + 3000000000i64;\n}\n',
    "", 3000000008n],
  // A deferred-init binding as an overload argument: the annotation decides
  // the member before the first assignment exists.
  ["ovl/deferred-init-arg",
    'fn pick(a: i32) -> i32 { a + 1 }\nfn pick(a: i64) -> i32 { a as i32 + 2 }\nfn main() -> i32 {\n  let x: i64;\n  x = 10;\n  return pick(x);\n}\n',
    "", 12],
  // Bare None rides the Option member, not the string member.
  ["ovl/none-per-candidate",
    'fn k(o: Option[i64]) -> i32 { 1 }\nfn k(s: string) -> i32 { 2 }\nfn main() -> i32 {\n  return k(None) + k("a");\n}\n',
    "", 3],
  // Heap-typed members in a churn loop: the set's string and array members
  // take part in 3000 builds+calls and the program still ends with zero live
  // objects (resolution is a checker feature; the RC paths see one callee).
  ["ovl/heap-members-churn-clean",
    'fn pack(v: string) -> Array[string] {\n  let a: Array[string] = [v];\n  return a;\n}\nfn pack(v: i32) -> Array[string] {\n  let a: Array[string] = ["n", "${v}"];\n  return a;\n}\nfn main() -> i32 {\n  let mut n = 0;\n  while n < 3000 {\n    let s = pack("x");\n    let t = pack(n);\n    n += s.len() + t.len();\n  }\n  return n;\n}\n',
    "", 3000],
  ["sugar/map-new-inferred",
    'fn main() -> i32 {\n  let mut m: Map[string, i32] = Map.new();\n  m.set("k", 41);\n  match m.get("k") {\n    Some(v) => { return v; }\n    None => { return 0; }\n  }\n}\n',
    "", 41],
  ["sugar/all-four-zero-arg",
    'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  let mut m: Map[string, i32] = Map.new();\n  let mut s: Set[string] = Set.new();\n  let mut b: Bytes = Bytes.new();\n  a.push(2);\n  m.set("m", 3);\n  s.add("s");\n  b.push(4);\n  return a.len() + m.len() + s.len() + b.len();\n}\n',
    "", 4],
  ["bytes/new-cap-reserves",
    'fn main() -> i32 {\n  let mut b: Bytes = Bytes.new(4096);\n  let mut i = 0;\n  while i < 4096 {\n    b.push(65);\n    i += 1;\n  }\n  return b.len() - 4096;\n}\n',
    "", 0],
  // The collection constructor family completed: Array.new(n) is the
  // Bytes.new(n) law at the array's own 4-slot starter. The reserve probe
  // pins the value law and the leak law over a hinted head (the array stays
  // EMPTY — the reservation shows only in memory, which the page-claim probe
  // below makes observable); the PAGES twin is the plain form's growth chain
  // vs one reservation. A red here means the hint stopped being honored by
  // the push path or the hinted head leaks.
  ["array/new-cap-reserves",
    'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new(4096);\n  let mut i = 0;\n  while i < 4096 {\n    a.push(65);\n    i += 1;\n  }\n  return a.len() - 4096;\n}\n',
    "", 0],
  ["array/new-cap-page-claim",
    'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < 200000 {\n    a.push(i);\n    i += 1;\n  }\n  return a.len();\n}\n',
    "PAGES",
    { preallocated: 'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new(200000);\n  let mut i = 0;\n  while i < 200000 {\n    a.push(i);\n    i += 1;\n  }\n  return a.len();\n}\n',
      minPageDelta: 8 }],
  // The capacity HINT's value law: a plain map and a hinted map fed the same
  // 300 entries answer the same fold (sum of key lengths plus values through
  // the keys — order-independent, so the deliberately-unspecified slot order
  // cannot mask a value difference) and the same length. A red here means the
  // hint changed what the table contains, not just when it grows.
  ["map/new-cap-hint-identity",
    'fn fold(hint: bool) -> i32 {\n  let mut m: Map[string, i32] = if hint { Map.new(256) } else { Map.new() };\n  let mut i = 0;\n  while i < 300 {\n    m.set("k${i}", i * 3);\n    i += 1;\n  }\n  let mut s = 0;\n  for k in m.keys() {\n    match m.get(k) {\n      Some(v) => { s += k.len() + v; }\n      None => { s += 1000000; }\n    }\n  }\n  return s;\n}\nfn main() -> i32 {\n  let p = fold(false);\n  let h = fold(true);\n  if p != h { return 1; }\n  return p;\n}\n',
    "", 135640],
  // The naming law: the snake_case runtime primitives refuse in any
  // source — nothing about a route or a file grants them — each refusal
  // naming the camelCase surface that replaces it and the compiler's
  // reserved core/raw module as the vocabulary's only door (E0225, the
  // call-mismatch family's undefined-function voice). A red here means a
  // primitive leaked back into user code's reachable surface, or the
  // pointer lost its spelling.
  ["primitives/bare-weak-refuse",
    'struct S { x: i32 }\nfn main() -> i32 { let w = weak_new(S { x: 1 }); 0 }\n',
    "COMPILE-REJECT unknown function 'weak_new' — the runtime primitives resolve only through the compiler's 'core/raw' intrinsic module; write 'Weak.new(v)'", 0],
  ["primitives/qualified-snake-refuse",
    'fn main() -> i32 { let o = string.from_bytes("hi".into_bytes()); 0 }\n',
    "COMPILE-REJECT unknown function 'string.from_bytes' — the runtime primitives resolve only through the compiler's 'core/raw' intrinsic module; write 'string.fromBytes(b)'", 0],
  // The lowercase weak type: Weak[T] is the only spelling, and the pointed
  // error names it.
  ["primitives/weak-type-refuse",
    'struct S { x: i32 }\nfn read(o: weak[S]) -> i32 { 0 }\nfn main() -> i32 { 0 }\n',
    "COMPILE-REJECT unknown type 'weak' — the weak-reference type is spelled 'Weak[T]'", 0],
  // The camelCase surface runs end to end: Weak.new/upgrade over a dying
  // strong value, the f32/f64 bit casts round-tripping exactly, and the
  // string decodes (Some when well-formed; one U+FFFD per maximal
  // ill-formed run lossy). Compile, run, exact result, leak-free.
  ["primitives/camelcase-surface-run",
    'struct S { x: i32 }\nfn read(observer: Weak[S]) -> i32 {\n  if let Some(sensor) = observer.upgrade() { sensor.x } else { -1 }\n}\nfn main() -> i32 {\n  let mut s = S { x: 21 };\n  let w = Weak.new(s);\n  let before = read(w);\n  s = S { x: 99 };\n  let after = read(w);\n  let f = f64.fromBits(3.5.toBits());\n  let g = f32.fromBits(0.5f32.toBits());\n  let ok = string.fromBytes("hi".intoBytes());\n  let lossy = string.fromBytesLossy("ab".intoBytes());\n  let score = before * 100 + after;\n  if f != 3.5 { return 1; }\n  if g != 0.5f32 { return 2; }\n  if ok.unwrapOr("?") != "hi" { return 3; }\n  if lossy != "ab" { return 4; }\n  score\n}\n',
    "", 2099],
  // The constructor sugar's value law: Array.new()/Map.new()/Set.new()/
  // Bytes.new() build exactly the collections the methods serve — the same
  // lengths the bare spellings answered when they were user surface. A red
  // here means the sugar stopped being a pure rename in the lowerer.
  ["sugar/constructor-surface-run",
    'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  let mut m: Map[string, i32] = Map.new();\n  let mut s: Set[string] = Set.new();\n  let mut b: Bytes = Bytes.new();\n  a.push(2);\n  m.set("m", 3);\n  s.add("s");\n  b.push(4);\n  return a.len() + m.len() + s.len() + b.len();\n}\n',
    "", 4],
  // The set-literal twin of lit/map-literal-eq-builtin, on the shape the
  // showcase migration used (a fixed add-chain becoming one literal): the
  // insert call sequence stays the same builtin calls, and the residual
  // bytes are the staging glue the literal front-end shares with the map
  // literal. Since the arraycure merge the literal's hoisted group slot
  // fills with one groupInit over the slot's base local (the cure that
  // replaced the per-member slot fill the twin still spells as three add
  // calls), so the residual additionally carries the fill's re-encoded
  // body — measured 873 differing bytes over the shared prefix and a
  // 24-byte length delta on this probe's three-entry shape; the budgets
  // sit above both with headroom, and the run law (same result, both
  // leak-free) still pins the insert behavior.
  ["sugar/set-literal-eq-add-chain",
    'fn main() -> i32 {\n  let seen: Set[string] = { "wasm", "rho", "wasm" };\n  return seen.len();\n}\n',
    "CODE-EQ",
    { twin: 'fn main() -> i32 {\n  let mut seen: Set[string] = Set.new();\n  seen.add("wasm");\n  seen.add("rho");\n  seen.add("wasm");\n  return seen.len();\n}\n',
      maxDiffBytes: 1200, maxLenDelta: 32 }],
  // Method sugar on a GENERIC call's result whose argument is a light
  // closure: the receiver's instantiated element type enters the same sugar
  // resolution as any other call result (the closure replays cleanly and its
  // capture record survives the sugar's second receiver check). A red here
  // means the sugar stopped resolving over generic results — the site falls
  // back to the E0231 "call it qualified" hint.
  ["sugar/generic-result-closure", "STDDEP " + `import "std/iter";
import "std/text";

fn main() -> i32 {
  let xs: Array[string] = ["a", "b"];
  let line = iter.map(xs, fn(s) => "\${s}!").join(" ");
  if line != "a! b!" { return 1; }
  return line.len() - 5;
}
`, "", 0],
  // Method sugar on a generic call's result whose closure argument carries
  // only a style warning (W0002 on the closure's parameter): the replay
  // gate reads the closure's check by its ERROR delta, so a body whose only
  // mark is a style lint still sugars — this exact shape was refused with
  // the E0231 "call it qualified" hint before the gate stopped counting
  // warnings, while the spelled-qualified twin compiled. A red here means a
  // warning started refusing the sugar again.
  ["sugar/generic-result-warning-closure", "STDDEP " + `import "std/iter";

fn main() -> i32 {
  let xs: Array[i32] = [1, 2, 3];
  let total = iter.map(xs, fn(snake_x) => snake_x * 2).sum();
  if total != 12 { return 1; }
  return total - 12;
}
`, "", 0],
  // The capacity claim made observable: preallocating the append target
  // costs materially fewer memory pages than growing it from the 8-byte
  // starter. The measured face moved twice: the grow-to-class cap fill
  // (the string lever's law generalized to the array buffers) replaced the
  // doubling chain's one-class-per-step ladder, and the growth path learned
  // to extend a buffer IN PLACE when the space after it is free — so when
  // the buffer is the program's own allocation the two forms became
  // page-identical (both file one allocation and end at the same pages at
  // every scale this claim measured: 200k, 1 MiB, 4 MiB, 8 MiB, beside a
  // live filler included). The reservation's page face lives where the
  // growth ladder's cost is real: a reserved SOURCE array beside the buffer
  // being copied out (the stored-block writer's own shape at this scale) —
  // there the growing form pays the class ladder's old + new holds (19
  // pages measured) while the reserved form touches one buffer (13 pages),
  // delta 6 with the threshold at 4. A red here means the reservation
  // stopped being honored — the reserved form paying the growth ladder too.
  ["bytes/new-cap-page-claim",
    'fn main() -> i32 {\n  let mut data: Bytes = Bytes.new(200000);\n  let mut i = 0;\n  while i < 200000 {\n    data.push(i & 255);\n    i += 1;\n  }\n  let mut out: Bytes = Bytes.new();\n  let mut off = 0;\n  while off < 200000 {\n    let room = 200000 - off;\n    let chunk = if room > 65535 { 65535 } else { room };\n    out.push(1);\n    out.push(chunk & 0xFF);\n    out.push(chunk >> 8 & 0xFF);\n    let nl = chunk ^ 0xFFFF;\n    out.push(nl & 0xFF);\n    out.push(nl >> 8 & 0xFF);\n    let mut i = 0;\n    while i < chunk {\n      out.push(data[off + i]);\n      i += 1;\n    }\n    off += chunk;\n  }\n  return out.len();\n}\n',
    "PAGES",
    { preallocated: 'fn main() -> i32 {\n  let mut data: Bytes = Bytes.new(200000);\n  let mut i = 0;\n  while i < 200000 {\n    data.push(i & 255);\n    i += 1;\n  }\n  let mut out: Bytes = Bytes.new(200000 + 5 * ((200000 + 65534) / 65535 + 1));\n  let mut off = 0;\n  while off < 200000 {\n    let room = 200000 - off;\n    let chunk = if room > 65535 { 65535 } else { room };\n    out.push(1);\n    out.push(chunk & 0xFF);\n    out.push(chunk >> 8 & 0xFF);\n    let nl = chunk ^ 0xFFFF;\n    out.push(nl & 0xFF);\n    out.push(nl >> 8 & 0xFF);\n    let mut i = 0;\n    while i < chunk {\n      out.push(data[off + i]);\n      i += 1;\n    }\n    off += chunk;\n  }\n  return out.len();\n}\n',
      minPageDelta: 4 }],
  // The deflateStoreRaw page claim: std's stored-block writer knows its
  // exact output size before the loop (5 header bytes per 65535-byte chunk,
  // one more for the final partial chunk) and reserves it with Bytes.new.
  // Both programs below run binary/inflate's own copy shape over an 8 MiB
  // input; the growing-from-empty twin briefly holds old + new buffers
  // through the doubling chain (~473 pages of high-water at this scale),
  // the reserved one touches one buffer. A red here means the writer went
  // back to growing from the starter (or the reservation stopped being
  // honored), and the avoidable realloc copies came back.
  ["bytes/deflate-storeraw-page-claim",
    'fn main() -> i32 {\n  let n = 8388608;\n  let mut data: Bytes = Bytes.new(n);\n  let mut i = 0;\n  while i < n {\n    data.push(i & 255);\n    i += 1;\n  }\n  let mut out: Bytes = Bytes.new();\n  let mut off = 0;\n  while off < n {\n    let room = n - off;\n    let chunk = if room > 65535 { 65535 } else { room };\n    let bfinal = if off + chunk >= n { 1 } else { 0 };\n    out.push(bfinal);\n    out.push(chunk & 0xFF);\n    out.push(chunk >> 8 & 0xFF);\n    let nl = chunk ^ 0xFFFF;\n    out.push(nl & 0xFF);\n    out.push(nl >> 8 & 0xFF);\n    let mut i = 0;\n    while i < chunk {\n      out.push(data[off + i]);\n      i += 1;\n    }\n    off += chunk;\n  }\n  return out.len();\n}\n',
    "PAGES",
    { preallocated: 'fn main() -> i32 {\n  let n = 8388608;\n  let mut data: Bytes = Bytes.new(n);\n  let mut i = 0;\n  while i < n {\n    data.push(i & 255);\n    i += 1;\n  }\n  let mut out: Bytes = Bytes.new(n + 5 * ((n + 65534) / 65535 + 1));\n  let mut off = 0;\n  while off < n {\n    let room = n - off;\n    let chunk = if room > 65535 { 65535 } else { room };\n    let bfinal = if off + chunk >= n { 1 } else { 0 };\n    out.push(bfinal);\n    out.push(chunk & 0xFF);\n    out.push(chunk >> 8 & 0xFF);\n    let nl = chunk ^ 0xFFFF;\n    out.push(nl & 0xFF);\n    out.push(nl >> 8 & 0xFF);\n    let mut i = 0;\n    while i < chunk {\n      out.push(data[off + i]);\n      i += 1;\n    }\n    off += chunk;\n  }\n  return out.len();\n}\n',
      minPageDelta: 300 }],
  // The re-entry reuse claim: a host may call main() again after it returned,
  // and the second run must reuse the first run's retired blocks — same
  // result, leak-free after each call, and NOT ONE PAGE more memory after the
  // second call (the free-list law: churn recycles instead of bumping). A red
  // here means cross-run reuse corrupted the heap or stopped recycling.
  ["mem/reentry-reuse",
    'fn churn(n: i32) -> i32 {\n  let mut m: Map[i32, i32] = Map.new();\n  let mut a: Array[i32] = Array.new();\n  let mut base = "reentry-churn";\n  let mut i = 0;\n  while i < n {\n    m.set(i & 255, i);\n    a.push(i);\n    let t = base + "x";\n    i += 1;\n  }\n  let mut sum = 0;\n  let mut j = 0;\n  while j < n {\n    sum += a.get(j);\n    j += 1;\n  }\n  sum + m.len() + a.len()\n}\nfn main() -> i32 {\n  churn(20000) + churn(20000)\n}\n',
    "TWICE",
    { }],
  // The string capacity word's law: an all-scalar interpolation's
  // capacity word must equal its length exactly — the ASCII flag rides bit 31
  // alone, so the drop walk's size recovery (align8(20 + cap)) classifies the
  // block into its birth class. A stray low bit (the bug this pins read cap =
  // len + 1 for even totals) states one class above the block's true capacity
  // under the fine classes, and the free list then hands the undersized block
  // to a bigger request: the reuse zero range spills into the next block,
  // whose recycled header or free-list link is clobbered — a leak on run 1
  // and a wild pointer on re-entry. The law walk below reads the free-list
  // head table (see ir.ts) and asserts no listed block's class size reaches
  // into a later listed block.
  ["mem/string-cap-word-law",
    'fn frame(n: i32) -> string {\n  "[" + "${n}" + "]"\n}\nfn churn(n: i32) -> i32 {\n  let mut s = "churn";\n  let mut a: Array[string] = Array.new();\n  let mut i = 0;\n  while i < n {\n    s += "${i}";\n    s += "-";\n    a.push("${i}${i}");\n    let mut c = "x";\n    let cs = s.chars();\n    c += "${cs[0]}";\n    i += 1;\n  }\n  let mut t = 0;\n  let mut j = 0;\n  while j < a.len() {\n    t += a.get(j).len();\n    j += 1;\n  }\n  t + s.len() + frame(n).len()\n}\nfn main() -> i32 {\n  let line = "${1}${3}${0}${0}";\n  let sum = churn(2000);\n  line.len() * 1000000 + sum\n}\n',
    "TWICE-LAW",
    { }],
  // The grow-to-class cap law: an owned string grown
  // past 64 KiB by one-byte `+=` appends must stay within its page cap. The law: above the fine band the
  // realloc capacity fills the allocator class the request lands in
  // (classSize(idx) - 20, cap word >= length, ASCII bit 31 untouched) instead
  // of doubling into a class twice the need. The final block is the
  // 131072-byte class filled exactly (cap 131052); the old law's final block
  // rode the 262144 class. Peak pages: 13 before, 7 after (the cap the check
  // enforces). The string-cap-word-law TWICE-LAW probe above walks the same
  // law white-box on every listed block; this one pins the WASTE itself.
  ["mem/str-grow-to-class-64k",
    'fn main() -> i32 {\n  let mut s = "a";\n  let mut i = 0;\n  while i < 65537 {\n    s += "b";\n    i += 1;\n  }\n  (s.len() - 65538) + (s.len() - s.len())\n}\n',
    "PAGECAP",
    { ret: 0, maxPages: 7 }],
  // The array-buffer twin (mem enabler #2): the same grow-to-class law at a
  // non-pow2 stride. A push-built inline-group array (three i32 members, the
  // 12-byte stride) grown to 65537 elements: the doubling law's last step
  // asked 1,572,864 B (the 2 MiB class) and every earlier step straddled the
  // same way (89 pages measured); the cap fill's request lands ON the class
  // boundary it names (the final buffer rides the 1 MiB class, 46 pages).
  // A red here means the array growth regressed to straddling pow2 classes.
  ["mem/arr-grow-to-class-straddle",
    'value struct S3 { a: i32, b: i32, c: i32 }\nfn main() -> i32 {\n  let mut xs: Array[S3] = Array.new();\n  let mut i = 0;\n  while i < 65537 {\n    xs.push(S3 { a: i, b: 1, c: 2 });\n    i += 1;\n  }\n  let mut s = 0;\n  let mut k = 0;\n  while k < 65537 {\n    let e = xs.get(k);\n    s += e.a + e.b + e.c;\n    k += 1;\n  }\n  let want = 65537 * 32768 + 3 * 65537;\n  if s == want { 0 } else { 1 }\n}\n',
    "PAGECAP",
    { ret: 0, maxPages: 46 }],
  // The struct-array lever's twin: the SAME flat shape as the S3 probe but a
  // plain (heap) struct, whose Array the unboxed-element law stores INLINE at
  // the same 12-byte stride. The boxed pointer-array law this lane retired
  // would pay one boxed object per element (65,537 of them, ~24 B each) on
  // top of the buffer chain — far over the cap; the unboxed law pays the
  // buffer chain alone, so the page law is the S3 probe's own 46. A red here
  // means the unboxing regressed to the pointer array or the cap fill
  // regressed to straddling pow2 classes.
  ["mem/arr-unboxed-struct-straddle",
    'struct S3h { a: i32, b: i32, c: i32 }\nfn main() -> i32 {\n  let mut xs: Array[S3h] = Array.new();\n  let mut i = 0;\n  while i < 65537 {\n    xs.push(S3h { a: i, b: 1, c: 2 });\n    i += 1;\n  }\n  let mut s = 0;\n  let mut k = 0;\n  while k < 65537 {\n    let e = xs.get(k);\n    s += e.a + e.b + e.c;\n    k += 1;\n  }\n  let want = 65537 * 32768 + 3 * 65537;\n  if s == want { 0 } else { 1 }\n}\n',
    "PAGECAP",
    { ret: 0, maxPages: 46 }],
  // The packed enum variant tag's law: the variant rides the type-tag
  // word's high half, an Option[i32] wrapper is a 16-byte object, and every
  // tag reader (match discrimination, isSome/isNone, the disposal walk's
  // masked dispatch, map_get's hand-built Options) must agree. The program
  // below interleaves every construction shape — scalar wrappers, heap
  // payloads, Option values in a map, ?-operator plumbing — and re-enters
  // main so the shrunken 16-byte blocks recycle across variant boundaries.
  // A red here means a tag word was written or read unpacked somewhere: a
  // wrong arm, a missed child drop (a leak or a wild pointer), or a re-entry
  // that stopped recycling.
  ["mem/enum-tag-pack",
    'fn parse(n: i32) -> Result[i32, string] {\n  if n < 0 {\n    return Err("negative");\n  }\n  Ok(n * 2)\n}\nfn none() -> Option[string] {\n  None\n}\nfn churn(n: i32) -> i32 {\n  let mut m: Map[i32, Option[string]] = Map.new();\n  let mut acc = 0;\n  let mut i = 0;\n  while i < n {\n    let r = parse(i & 63);\n    acc += match r {\n      Ok(v) => v,\n      Err(msg) => msg.len(),\n    };\n    if (i & 3) == 0 {\n      m.set(i & 255, Some("${i}"));\n    } else {\n      m.set(i & 255, none());\n    }\n    let slot = m.get(i & 255);\n    acc += match slot {\n      Some(inner) => match inner {\n        Some(s) => s.len(),\n        None => 1,\n      },\n      None => 3,\n    };\n    let cell = Some(i);\n    acc += if cell.isSome() { 1 } else { 2 };\n    i += 1;\n  }\n  let mut k = 0;\n  while k < 256 {\n    let slot = m.get(k);\n    acc += match slot {\n      Some(inner) => match inner {\n        Some(s) => s.len(),\n        None => 1,\n      },\n      None => 3,\n    };\n    k += 1;\n  }\n  acc + m.len()\n}\nfn main() -> i32 {\n  churn(8000) + churn(8000)\n}\n',
    "TWICE",
    { }],
  // The packed tag's WEAK-RETIRE law (packaudit): a weak handle over a
  // payload-carrying enum retires through rho_weak_drop, whose size-class
  // recovery must mask the variant out of the +8 word before matching (an
  // unpacked tag matches NO enum branch, states objSize 0 and abandons the
  // block — a leak per retire; a wrong mask misclassifies the block and the
  // free list then hands an undersized one to a bigger alloc). The program
  // alternates the upgrade law's two answers at n=4000 scale: values held
  // alive upgrade to Some and read the wide slot back, values whose strong
  // died inside Weak.new answer None and retire every churn iteration, and
  // TWICE re-entry recycles the retired 16/24-byte classes across runs.
  ["mem/enum-tag-weak-retire",
    // The boxed spelling rides the mask-spill face (33 heap-payload variants
    // spill the i32 guard mask, so the enum keeps the heap layout the weak
    // handle needs): an inline-guarded enum's words have no heap identity,
    // and Weak.new refuses one by name (the weak law's own E0222).
    'enum Frame { Empty, Node(string, i32), Big(i64), X0(string), X1(string), X2(string), X3(string), X4(string), X5(string), X6(string), X7(string), X8(string), X9(string), X10(string), X11(string), X12(string), X13(string), X14(string), X15(string), X16(string), X17(string), X18(string), X19(string), X20(string), X21(string), X22(string), X23(string), X24(string), X25(string), X26(string), X27(string), X28(string), X29(string), X30(string), X31(string), X32(string) }\nfn pick(i: i32) -> Frame {\n  if (i & 3) == 0 { Frame.Big(9000000000i64 + i as i64) }\n  else if (i & 3) == 1 { Frame.Node("node", i) }\n  else { Frame.Empty }\n}\nfn churn(n: i32) -> i32 {\n  let mut acc = 0;\n  let mut i = 0;\n  while i < n {\n    if (i & 1) == 0 {\n      let f = pick(i);\n      let w = Weak.new(f);\n      acc += match w.upgrade() {\n        Some(frame) => match frame {\n          Frame.Empty => 1,\n          Frame.Node(s, v) => s.len() + v,\n          Frame.Big(v) => if v > 8000000000i64 { 7 } else { 70 },\n          _ => 5,\n        },\n        None => 900,\n      };\n    } else {\n      let w = Weak.new(pick(i));\n      acc += match w.upgrade() {\n        Some(_) => 9000,\n        None => 2,\n      };\n    }\n    i += 1;\n  }\n  acc\n}\nfn main() -> i32 { churn(4000) + churn(4000) }\n',
    "TWICE",
    { }],
  // The nullable-pointer Option repr's own leak-law rows (the design note's
  // claimcheck item): the niche carries the Option AS the word — 0 is None,
  // the payload pointer is Some — and no Some wrapper ever allocates. The
  // first row is probe 20's own population (Option[S3] Some-heavy churn at
  // re-entry scale); the second is the nested discrimination law
  // (Option[Option[S3]] keeps the OUTER wrapper, so Some(None) and None
  // select different arms), exercised at churn scale through re-entry.
  ["mem/opt-niche-struct-100k",
    'struct S3 { a: i32, b: i32, c: i32 }\nfn churn(n: i32) -> i32 {\n  let mut acc = 0;\n  let mut i = 0;\n  while i < n {\n    let mut keep: Array[Option[S3]] = Array.new();\n    let mut j = 0;\n    while j < 40 {\n      keep.push(Some(S3 { a: i + j, b: j, c: (i + j) & 255 }));\n      j += 1;\n    }\n    let head = match keep.get(0) {\n      Some(v) => v.a,\n      None => -1,\n    };\n    let tail = match keep.get(39) {\n      Some(v) => v.c,\n      None => -1,\n    };\n    acc += head + tail;\n    i += 1;\n  }\n  acc\n}\nfn main() -> i32 { churn(500) + churn(500) }\n',
    "TWICE",
    { }],
  ["mem/opt-niche-nested-somenone",
    'struct S3 { a: i32 }\nfn churn(n: i32) -> i32 {\n  let mut acc = 0;\n  let mut i = 0;\n  while i < n {\n    let inner: Option[S3] = if (i & 1) == 0 { None } else { Some(S3 { a: i }) };\n    let outerSome = Some(inner);\n    let outerNone: Option[Option[S3]] = None;\n    acc += match outerSome {\n      Some(o) => match o { Some(v) => v.a & 1, None => 2 },\n      None => 7,\n    };\n    acc += match outerNone { Some(_) => 100, None => 3 };\n    i += 1;\n  }\n  acc\n}\nfn main() -> i32 { churn(4000) + churn(4000) }\n',
    "TWICE",
    { }],
  // The wide-array drop-walk strand (optfix1): the disposal walk recycles an
  // array's element buffer by the width the object's tag names, and the wide
  // scalar arrays (Array[i64]/Array[u64]/Array[f64], tag 12) were once
  // recycled at cap * 4 — one class below the block's bump reservation — so
  // the exact-class free lists (no split) stranded the block per
  // create-then-drop and the churn below grew 818 pages (~2.7 KB per
  // iteration) while the Array[i32] twin held flat 0. The fix states cap * 8
  // for the wide tag, and the churn recycles exactly like the word twin: the
  // page cap below holds the churn shape to flat (the fixed shape measures 1
  // page; the strand's 818 is the red this cap exists to bite). The
  // one-iteration warm run first so the growth reallocs' one-time recycle
  // effects cannot mask the churn shape.
  ["mem/wide-array-drop-churn",
    'fn churn(n: i32) -> i32 {\n  let mut sink = 0;\n  let mut i = 0;\n  while i < n {\n    let mut a: Array[f64] = Array.new();\n    let mut j = 0;\n    while j < 256 { a.push(1.5); j += 1; }\n    sink += a.len();\n    i += 1;\n  }\n  sink\n}\nfn main() -> i32 {\n  let warm = churn(1);\n  let churned = churn(20000);\n  warm + churned\n}\n',
    "PAGECAP",
    { ret: 5120256, maxPages: 2 }],
  // Deferred initialization: reads before the initializing assignment are
  // compile errors on every path shape (DIAG probes pin the pointed
  // message); the sound paths compile, run and leak nothing.
  ["defer/use-before-assign",
    'fn main() -> i32 {\n  let x: i32;\n  return x;\n}\n',
    "DIAG",
    { message: "not assigned yet" }],
  ["defer/if-join-unassigned",
    'fn main() -> i32 {\n  let x: i32;\n  if 1 < 2 {\n    x = 1;\n  }\n  return x;\n}\n',
    "DIAG",
    { message: "not assigned yet" }],
  ["defer/while-body-never-counts",
    'fn main() -> i32 {\n  let x: i32;\n  while 1 < 2 {\n    x = 1;\n  }\n  return x;\n}\n',
    "DIAG",
    { message: "not assigned yet" }],
  ["defer/double-init-immutable",
    'fn main() -> i32 {\n  let x: i32;\n  x = 1;\n  x = 2;\n  return x;\n}\n',
    "DIAG",
    { message: "immutable variable 'x'" }],
  ["defer/compound-is-a-read",
    'fn main() -> i32 {\n  let x: i32;\n  x += 1;\n  return x;\n}\n',
    "DIAG",
    { message: "not assigned yet" }],
  ["defer/branch-both-assigned-runs",
    'fn main() -> i32 {\n  let x: i32;\n  if 1 < 2 {\n    x = 10;\n  } else {\n    x = 20;\n  }\n  return x;\n}\n',
    "", 10],
  ["defer/early-return-path-runs",
    'fn main() -> i32 {\n  let x: i32;\n  if 2 > 1 {\n    return 9;\n  }\n  x = 3;\n  return x;\n}\n',
    "", 9],
  ["defer/heap-aggregates-leak-clean",
    'fn main() -> i32 {\n  let mut n = 0;\n  while n < 200 {\n    let a: Array[i32];\n    a = [1, 2, 3];\n    let m: Map[string, i32];\n    m = {"x": n};\n    let mut b: Bytes;\n    b = Bytes.new(16);\n    n += a.len() + m.len() + b.len();\n  }\n  return n;\n}\n',
    "", 200],
  ["defer/one-assignment-non-mut",
    'fn main() -> i32 {\n  let x: i32;\n  x = 41;\n  return x + 1;\n}\n',
    "", 42],

];

