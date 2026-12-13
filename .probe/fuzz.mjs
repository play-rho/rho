// Seeded compiler fuzz for rho — the tool AGENTS.md promises.
//
// Strategies, all driven by one seeded PRNG so every run is reproducible:
//   gen     grammar-generated programs (compilable or cleanly rejected).
//           Weighted shapes: the classic soup plus one focused generator per
//           surface the soup never touched — match (payload variants,
//           guards, or/range/wildcard arms), generics [T] over two
//           instantiations, weak_new/weak_upgrade on structs, Bytes
//           push/get/len with the byte masking law, closures capturing heap
//           values (string/array by reference, struct by move, `let mut` as
//           a shared cell), string `+`/`+=` build-up loops, numeric `as`
//           casts (truncate/saturate/clamp/wrap laws), and `?` on Result
//           chains, char literals/escapes/astral code points, `pub fn`
//           exports over boundary types, tuple destructuring and tuple
//           match arms, and interpolation edge shapes (a close brace, a
//           char, a block expr, literal braces)
//   expr    pure i32 expression programs with an exact JS oracle (finds
//           miscompiles, not just crashes)
//   mut     token-level mutations of examples/ + demo/ sources
//   stress  deep nesting / wide declarations / long chains, size-bounded
//   multi   generated multi-file import graphs through compileProject
//   extern  programs with `extern "env"` declarations plus a matching host
//           import table, so the module actually instantiates and runs (the
//           only mode that generates host imports; every other program
//           stays host-free)
// Oracles, applied to every strategy:
//   - the compiler never throws an undiagnosed error (any throw is a bug)
//   - every diagnostic obeys the span law: 0 <= start <= end <= len
//   - compiled programs: run twice, identical stdout and main() result,
//     no leaked objects at exit, no OOM (bounded programs only)
//   - formatter invariants on anything that parses: fmt output parses,
//     fmt∘fmt is idempotent, no comment is ever lost, and when the printer
//     cannot place a comment formatResult returns the source untouched
//   - formatter semantics: when a program actually ran, the formatted text
//     is compiled and run too and must print the same stdout and return the
//     same main() value (skips counted honestly in the summary)
//   - formatter AST equality: for every parseable program, the formatted
//     text re-parses to the same AST up to spans — the run-based oracle's
//     skips never leave a structural change unobserved
//
// Usage: node .probe/fuzz.mjs [--seeds N] [--start S] [--mode MODE] [--quiet]
// Any violation is written to .probe/fuzz-fail/ with the seed and mode, and
// the process exits 1.
import { readdirSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import childProcess from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compile,
  check,
  parse,
  formatResult,
  instantiateRho,
  compileProject,
} from "../packages/compiler/dist/src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
const failDir = join(here, "fuzz-fail");

// ---------- PRNG ----------
function mulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class R {
  constructor(seed) {
    this.next = mulberry32(seed);
  }
  f() {
    return this.next();
  }
  int(lo, hi) {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }
  pick(arr) {
    return arr[Math.floor(this.next() * arr.length)];
  }
  chance(p) {
    return this.next() < p;
  }
  shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
}

// ---------- grammar generation ----------
// Generates programs that are *shaped* like rho but not guaranteed valid.
// The oracle only needs: no crash, diagnostics sane, and for compilable
// programs determinism + leak-freedom.
const TYPES = ["i32", "i64", "f64", "bool", "string", "byte", "char"];
const LITERALS = ["0", "1", "7", "-3", "42", "255", "0xFF", "1.5", "-2.0", "true", "false",
  '"hi"', '""', '"a${1+2}b"', "'x'", "'\\n'", "200byte", "0x10i64"];

function genExpr(r, depth) {
  if (depth <= 0 || r.chance(0.35)) {
    return r.chance(0.5) ? r.pick(LITERALS) : `x${r.int(0, 3)}`;
  }
  switch (r.int(0, 11)) {
    case 0: return `(${genExpr(r, depth - 1)} + ${genExpr(r, depth - 1)})`;
    case 1: return `(${genExpr(r, depth - 1)} - ${genExpr(r, depth - 1)})`;
    case 2: return `(${genExpr(r, depth - 1)} * ${genExpr(r, depth - 1)})`;
    case 3: return `(${genExpr(r, depth - 1)} == ${genExpr(r, depth - 1)})`;
    case 4: return `(${genExpr(r, depth - 1)} < ${genExpr(r, depth - 1)})`;
    case 5: return `(${genExpr(r, depth - 1)} & ${genExpr(r, depth - 1)})`;
    case 6: return `(${genExpr(r, depth - 1)} | ${genExpr(r, depth - 1)})`;
    case 7: return `(-${genExpr(r, depth - 1)})`;
    case 8: return `(if ${genExpr(r, depth - 1)} { ${genExpr(r, depth - 1)} } else { ${genExpr(r, depth - 1)} })`;
    case 9: return `s${r.int(0, 1)}.len()`;
    case 10: return `${r.pick(["a", "m", "s0"])}${r.pick(["", ".len()", "[0]"])}`;
    default: return `${genExpr(r, depth - 1)} ${r.pick(["<", "&&", "||", "+"])} ${genExpr(r, depth - 1)}`;
  }
}

function genStmt(r, depth, indent) {
  const pad = "  ".repeat(indent);
  if (depth <= 0) return `${pad}let v${r.int(0, 5)} = ${genExpr(r, 1)};\n`;
  switch (r.int(0, 7)) {
    case 0: return `${pad}let x${r.int(0, 9)} = ${genExpr(r, 2)};\n`;
    case 1: return `${pad}let mut m${r.int(0, 5)} = ${genExpr(r, 2)};\n`;
    case 2: return `${pad}if ${genExpr(r, 2)} {\n${genStmt(r, depth - 1, indent + 1)}${pad}}\n`;
    case 3: return `${pad}if ${genExpr(r, 2)} {\n${genStmt(r, depth - 1, indent + 1)}${pad}} else {\n${genStmt(r, depth - 1, indent + 1)}${pad}}\n`;
    case 4: return `${pad}while x0 < 3 {\n${pad}  x0 = x0 + 1;\n${pad}}\n`;
    case 5: return `${pad}m${r.int(0, 5)} += ${r.int(1, 9)};\n`;
    case 6: return `${pad}println(${genExpr(r, 1)});\n`;
    default: return `${pad}let _ = ${genExpr(r, 2)};\n`;
  }
}

// The classic soup: the historical gen shape, kept as-is except for one
// spelling fix (Set.add, not Set.insert — the checker only knows `add`).
function genClassicProgram(r) {
  let s = "";
  // Optional struct and enum decls.
  if (r.chance(0.4)) s += `struct P {\n  x: i32,\n  y: i32\n}\n`;
  if (r.chance(0.3)) s += `enum E {\n  A,\n  B(i32)\n}\n`;
  if (r.chance(0.25)) s += `trait G {\n  fn g(self) -> i32;\n}\n`;
  if (r.chance(0.2)) s += `fn helper(n: i32) -> i32 {\n  return n * 2;\n}\n`;
  // A closure value (exercises the fat-object paths).
  if (r.chance(0.3)) s += `fn main() -> i32 {\n  let f = fn(a: i32) -> i32 { return a + 1; };\n  let mut x0 = f(1);\n`;
  else s += `fn main() -> i32 {\n  let mut x0 = ${r.int(0, 9)};\n`;
  const stmts = r.int(1, 6);
  for (let i = 0; i < stmts; i++) s += genStmt(r, r.int(1, 3), 1);
  // Some collections.
  if (r.chance(0.4)) {
    s += `  let a: Array[i32] = array_new();\n  a.push(${r.int(0, 9)});\n  a.push(${r.int(0, 9)});\n  let mut acc = 0;\n  for v in a {\n    acc += v;\n  }\n`;
  }
  if (r.chance(0.3)) {
    s += `  let mut set: Set[string] = set_new();\n  set.add("k");\n  let n = set.len();\n`;
  }
  // New-in-0.1 surfaces: tuples, dyn Trait boxes, operator traits, for-over-Map.
  if (r.chance(0.35)) {
    s += `  let t = (${r.int(0, 9)}, "${r.pick(["a", "bb", "ccc"])}");\n  let (tn, ts) = t;\n  x0 += tn + ts.len();\n`;
  }
  if (r.chance(0.35)) {
    s += `  let mut m2: Map[string, i32] = map_new();\n  m2.set("k${r.int(0, 9)}", ${r.int(1, 9)});\n  m2.set("z", ${r.int(1, 9)});\n  for (wk, wv) in m2 {\n    x0 += wv * wk.len();\n  }\n`;
  }
  if (r.chance(0.3)) {
    // P implements Cmp and Add so ordering and compound assignment route
    // through the impls; the generated comparisons exercise the sign-only
    // dispatch and the assign-back paths.
    s = `struct P {\n  x: i32,\n  y: i32\n}\nimpl Cmp for P {\n  fn cmp(self, other: P) -> i32 {\n    return self.x - other.x;\n  }\n}\nimpl Add for P {\n  fn add(self, other: P) -> P {\n    P { x: self.x + other.x, y: self.y + other.y }\n  }\n}\n` + s;
    s += `  let p1 = P { x: ${r.int(0, 5)}, y: ${r.int(0, 5)} };\n  let p2 = P { x: ${r.int(0, 5)}, y: ${r.int(0, 5)} };\n  p1 += p2;\n  if p1 < p2 {\n    x0 += 1;\n  }\n  if p1 > p2 {\n    x0 += 2;\n  }\n`;
  }
  if (r.chance(0.3)) {
    s = `trait Area {\n  fn area(self) -> i32;\n}\nstruct C {\n  r: i32\n}\nimpl Area for C {\n  fn area(self) -> i32 {\n    return self.r * self.r;\n  }\n}\nstruct S {\n  w: i32\n}\nimpl Area for S {\n  fn area(self) -> i32 {\n    return self.w;\n  }\n}\n` + s;
    s += `  let shapes: Array[dyn Area] = array_new();\n  shapes.push(C { r: ${r.int(1, 4)} });\n  shapes.push(S { w: ${r.int(1, 4)} });\n  for sh in shapes {\n    x0 += sh.area();\n  }\n`;
  }
  // Guarded early returns keep the program total.
  s += `  if x0 > 1000000 {\n    return 1;\n  }\n  return ${r.chance(0.5) ? "0" : genExpr(r, 2)};\n}\n`;
  // A stray comment somewhere (the formatter must never lose it).
  if (r.chance(0.35)) {
    const lines = s.split("\n");
    const at = r.int(1, lines.length - 1);
    lines.splice(at, 0, "  // " + r.pick(["fuzz", "section", "x".repeat(r.int(1, 40))]));
    s = lines.join("\n");
  }
  return s;
}

// ---------- focused new-surface generators ----------
// Each builds a full program around one surface the classic soup never
// touched, with enough random variation to explore it. Every shape emitted
// here was verified against the real checker (a rejected seed is wasted
// budget), so the focused generators stay inside spellings the checker
// accepts. Known limits respected: match arm bodies are value expressions
// or blocks (never a bare `place op= ...`), a match covers every variant of
// its own scrutinee (guards get a same-variant binding fallback), user
// variant paths are always qualified, nested constructor patterns never
// carry exhaustiveness on their own, and there is no index syntax (`a[i]`
// parses as type arguments and is rejected).

/** Drops a `// word` comment on a random inner line (the printer must keep it). */
function sprinkleComment(r, s) {
  if (!r.chance(0.4)) return s;
  const lines = s.split("\n");
  const at = r.int(1, lines.length - 1);
  lines.splice(at, 0, "  // " + r.pick(["fuzz", "arm", "note", "x".repeat(r.int(1, 30))]));
  return lines.join("\n");
}

const MATCH_ENUM_NAMES = ["E", "Shape", "Tok", "Node"];
const MATCH_VARIANT_NAMES = ["A", "B", "C"];

/** match on a payload enum (wildcard / guard / binding arms) driving an i32 result. */
function genMatchProgram(r) {
  const eName = r.pick(MATCH_ENUM_NAMES);
  const nV = r.int(2, 3);
  const variants = [];
  for (let i = 0; i < nV; i++) {
    variants.push({ name: MATCH_VARIANT_NAMES[i], arity: i === 0 ? r.int(0, 2) : r.int(1, 3) });
  }
  let s = `enum ${eName} {\n`;
  s += variants.map((v) => (v.arity === 0 ? v.name : `${v.name}(${new Array(v.arity).fill("i32").join(", ")})`)).join(",\n");
  s += ",\n}\n";

  // Arm plan. A wildcard (when used) absorbs the last variant; a guard
  // never carries exhaustiveness, so its variant always gets an unguarded
  // binding arm right after it. Every arm body is an i32 expression over
  // the bindings it binds, so all arms agree on the match type.
  const wildcard = r.chance(0.35);
  const payloadIdx = variants.findIndex((v) => v.arity > 0);
  const guardIdx = !wildcard && payloadIdx >= 0 && r.chance(0.45) ? payloadIdx : -1;
  const covered = wildcard ? variants.slice(0, -1) : variants;
  const armOf = (v, bigValues) => {
    const binds = Array.from({ length: v.arity }, (_, i) => `b${i}`);
    const k = r.int(0, 9);
    const rhs = binds.length === 0
      ? String(k + 1)
      : binds.length === 1
        ? `(b0 * ${r.int(2, 5)} + ${k})`
        : `(${binds.join(" + ")} + ${k})`;
    const pat = `${eName}::${v.name}(${binds.join(", ")})`;
    return { pat, rhs };
  };
  const arms = [];
  for (const v of covered) {
    if (variants.indexOf(v) === guardIdx) {
      const guarded = armOf(v, true);
      arms.push(`${guarded.pat} if b0 > ${r.int(30, 150)} => ${guarded.rhs},`);
      const plain = armOf(v, false);
      arms.push(`${plain.pat} => ${plain.rhs},`);
    } else {
      const a = armOf(v, false);
      arms.push(`${a.pat} => ${a.rhs},`);
    }
  }
  if (wildcard) arms.push(`_ => ${r.int(1, 9)},`);
  const matchExpr = `match e {\n    ${arms.join("\n    ")}\n  }`;

  const ctor = (v) => {
    const n = v.arity === 0 ? 0 : v.arity;
    const vals = Array.from({ length: n }, () => r.int(0, 220));
    return vals.length === 0 ? `${eName}::${v.name}` : `${eName}::${v.name}(${vals.join(", ")})`;
  };
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  if (r.chance(0.5)) {
    // The match drives a helper function; main feeds it every variant.
    s += `fn score(e: ${eName}) -> i32 {\n  ${matchExpr}\n}\n`;
    for (const v of variants) main += `  x0 += score(${ctor(v)});\n`;
  } else {
    // Inline matches; each scrutinee gets the same total arm set.
    for (const v of variants) {
      main += `  let e = ${ctor(v)};\n  x0 += ${matchExpr};\n`;
    }
  }
  // An integer dispatch: or-patterns, a range, a guard, then the wildcard.
  if (r.chance(0.3)) {
    const lo = r.int(0, 3);
    s += `fn bucket(n: i32) -> i32 {\n  match n {\n    ${lo} => ${r.int(1, 5)},\n    ${lo + 1} | ${lo + 2} => ${r.int(1, 5)},\n    ${lo + 3}..=${lo + 8} => ${r.int(1, 5)},\n    x if x % 2 == 0 => ${r.int(1, 5)},\n    _ => ${r.int(1, 5)},\n  }\n}\n`;
    main += `  for n in 0..${r.int(6, 12)} {\n    x0 += bucket(n);\n  }\n`;
  }
  main += `  return x0;\n}\n`;
  return sprinkleComment(r, s + main);
}

/** A generic fn [T] with two (or more) monomorphizations at inferred sites. */
function genGenericProgram(r) {
  let s = "";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  // (a) identity over i32 + string, plus one of struct / bool / i64.
  s += `fn id[T](x: T) -> T {\n  x\n}\n`;
  main += `  x0 += id(${r.int(1, 99)});\n`;
  main += `  x0 += id("${r.pick(["ab", "k", "wxyz"])}").len();\n`;
  const extra = r.int(0, 2);
  if (extra === 0) {
    s += `struct P {\n  x: i32,\n}\n`;
    main += `  x0 += id(P { x: ${r.int(1, 9)} }).x;\n`;
  } else if (extra === 1) {
    main += `  if id(true) {\n    x0 += 1;\n  }\n`;
  } else {
    main += `  if id(${r.int(1, 99)}i64) > ${r.int(0, 9)} {\n    x0 += 2;\n  }\n`;
  }
  // (b) generic over Array[T]: len is meaningful for any element type.
  if (r.chance(0.5)) {
    s += `fn size[T](xs: Array[T]) -> i32 {\n  xs.len()\n}\n`;
    main += `  let ga: Array[i32] = array_new();\n  ga.push(${r.int(1, 9)});\n  ga.push(${r.int(1, 9)});\n  let gs: Array[string] = array_new();\n  gs.push("${r.pick(["ab", "k"])}");\n  x0 += size(ga) * 10 + size(gs);\n`;
  }
  // (c) two type parameters, both inferred at each call.
  if (r.chance(0.3)) {
    s += `fn pick2[S, D](one: S, two: D) -> i32 {\n  1\n}\n`;
    main += `  x0 += pick2(${r.int(1, 9)}, "${r.pick(["a", "bb"])}") + pick2("${r.pick(["a", "bb"])}", ${r.int(1, 9)});\n`;
  }
  // (d) generic struct with an inherent impl method.
  if (r.chance(0.35)) {
    s += `struct Pair[T] {\n  a: T,\n  b: T,\n}\nimpl Pair[T] {\n  fn second(self) -> T {\n    self.b\n  }\n}\n`;
    main += `  let pr = Pair { a: ${r.int(0, 9)}, b: ${r.int(1, 9)} };\n  x0 += pr.second() * 10;\n  let qs = Pair { a: "x", b: "${r.pick(["yz", "w"])}" };\n  x0 += qs.second().len();\n`;
  }
  main += `  return x0;\n}\n`;
  return sprinkleComment(r, s + main);
}

/** weak_new / weak_upgrade over a struct, with the may-fail None path. */
function genWeakProgram(r) {
  const sName = r.pick(["Sensor", "Cell", "Node"]);
  const twoFields = r.chance(0.4);
  let s = `struct ${sName} {\n  v: i32,\n${twoFields ? "  w: i32,\n" : "}\n"}`;
  if (twoFields) s += "}\n";
  const a = r.int(1, 40);
  const b = r.int(41, 90);
  const c = r.int(1, 20);
  const readBody = twoFields ? `sensor.v + sensor.w` : `sensor.v`;
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  if (r.chance(0.5)) {
    // Helper-fn shape: the weak handle crosses a call boundary.
    s += `fn read(observer: weak[${sName}]) -> i32 {\n  match weak_upgrade(observer) {\n    Some(sensor) => ${readBody},\n    None => -1,\n  }\n}\n`;
    main += `  let mut it = ${sName} { v: ${a}${twoFields ? `, w: ${c}` : ""} };\n`;
    main += `  let ob = weak_new(it);\n  let before = read(ob);\n`;
    main += `  it = ${sName} { v: ${b}${twoFields ? `, w: ${r.int(1, 9)}` : ""} };\n`;
    main += `  let after = read(ob);\n  x0 += before * 100 + after;\n`;
  } else {
    // Inline shape: two live weaks, then the first object dies.
    main += `  let mut it = ${sName} { v: ${a}${twoFields ? `, w: ${c}` : ""} };\n`;
    main += `  let w1 = weak_new(it);\n`;
    main += `  let other = ${sName} { v: ${b}${twoFields ? `, w: ${r.int(1, 9)}` : ""} };\n`;
    main += `  let w2 = weak_new(other);\n`;
    main += `  let g1 = match weak_upgrade(w1) {\n    Some(x) => ${twoFields ? "x.v + x.w" : "x.v"},\n    None => -1,\n  };\n`;
    main += `  let g2 = match weak_upgrade(w2) {\n    Some(x) => ${twoFields ? "x.v + x.w" : "x.v"},\n    None => -1,\n  };\n`;
    main += `  it = ${sName} { v: ${c}${twoFields ? `, w: ${r.int(1, 9)}` : ""} };\n`;
    main += `  let g3 = match weak_upgrade(w1) {\n    Some(x) => ${twoFields ? "x.v + x.w" : "x.v"},\n    None => -1,\n  };\n`;
    main += `  x0 += g1 * 100 + g2 * 10 + g3;\n`;
  }
  main += `  return x0;\n}\n`;
  return sprinkleComment(r, s + main);
}

/** Bytes push/get/len loops plus the 8-bit byte arithmetic law. */
function genBytesProgram(r) {
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n  let buf: Bytes = bytes_new();\n`;
  const n = r.int(2, 5);
  for (let i = 0; i < n; i++) {
    const v = r.chance(0.85) ? r.int(0, 255) : r.int(256, 511); // >255 rides the push mask
    main += `  buf.push(${v});\n`;
  }
  main += `  for b in buf {\n    x0 += b as i32;\n  }\n`;
  main += `  x0 += buf.len() * ${r.int(2, 9)};\n`;
  // In-range gets: byte + byte masks to 8 bits, shifts shift zeros in.
  const i1 = r.int(0, n - 1);
  const i2 = r.int(0, n - 1);
  main += `  let g1 = buf.get(${i1});\n  let g2 = buf.get(${i2});\n  x0 += (g1 + g2) as i32;\n`;
  if (r.chance(0.5)) main += `  x0 += (g1 << 1) as i32 + (g2 >> 2) as i32;\n`;
  if (r.chance(0.5)) {
    // The pinned byte law: + masks, - wraps, >> shifts zeros in.
    main += `  let a: byte = 200;\n  let b: byte = 100;\n  if a + b == 44 {\n    x0 += 1;\n  }\n  if b - a == 156 {\n    x0 += 2;\n  }\n  if a >> 3 == 25 {\n    x0 += 4;\n  }\n`;
  }
  main += `  return x0;\n}\n`;
  return sprinkleComment(r, main);
}

/** Closures capturing heap values: string/array by reference, struct by move, `let mut` as a shared cell. */
function genCaptureProgram(r) {
  let s = "";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  const shapes = r.shuffle(["string", "array", "struct", "mutcell", "nested"]).slice(0, r.int(1, 3));
  let tag = 0;
  for (const shape of shapes) {
    const t = tag++;
    if (shape === "string") {
      // Reference capture: the original stays usable after the closure.
      main += `  let s${t} = "${r.pick(["abc", "hello", "x"])}";\n`;
      main += `  let f${t} = fn() -> i32 {\n    s${t}.len()\n  };\n`;
      main += `  let g${t} = fn(k: i32) -> i32 {\n    s${t}.len() + k\n  };\n`;
      main += `  x0 += f${t}() * 10 + g${t}(${r.int(1, 5)}) + s${t}.len();\n`;
    } else if (shape === "array") {
      // Reference capture, and pushes after the capture are visible through it.
      main += `  let a${t}: Array[i32] = array_new();\n`;
      const pushes = r.int(1, 3);
      for (let i = 0; i < pushes; i++) main += `  a${t}.push(${r.int(1, 9)});\n`;
      main += `  let f${t} = fn() -> i32 {\n    a${t}.len() * 10 + a${t}.getUnchecked(0)\n  };\n`;
      main += `  a${t}.push(${r.int(1, 9)});\n`;
      main += `  x0 += f${t}() + a${t}.len();\n`;
    } else if (shape === "struct") {
      // Move capture: the original is consumed and never touched again.
      s += `struct Q${t} {\n  x: i32,\n}\n`;
      main += `  let q${t} = Q${t} { x: ${r.int(1, 20)} };\n`;
      main += `  let pre${t} = q${t}.x;\n`;
      main += `  let f${t} = fn() -> i32 {\n    q${t}.x\n  };\n`;
      main += `  x0 += f${t}() * 10 + pre${t};\n`;
    } else if (shape === "mutcell") {
      if (r.chance(0.5)) {
        // A captured `let mut` i32 becomes one shared heap cell.
        main += `  let mut t${t} = 0;\n`;
        main += `  let earn${t} = fn(k: i32) -> unit {\n    t${t} += k;\n  };\n`;
        main += `  earn${t}(${r.int(1, 9)});\n  earn${t}(${r.int(1, 9)});\n`;
        main += `  x0 += t${t} * 10;\n`;
      } else {
        // A captured `let mut` struct: writes through the closure are visible.
        s += `struct R${t} {\n  x: i32,\n}\n`;
        main += `  let mut r${t} = R${t} { x: ${r.int(1, 9)} };\n`;
        main += `  let bump${t} = fn() -> unit {\n    r${t}.x += 1;\n  };\n`;
        main += `  bump${t}();\n  bump${t}();\n  x0 += r${t}.x;\n`;
      }
    } else {
      // A closure factory: the inner capture sources from the outer env.
      main += `  let n${t} = "${r.pick(["abcd", "xy"])}";\n`;
      main += `  let mk${t} = fn() -> (i32) -> i32 {\n    fn(k: i32) -> i32 {\n      n${t}.len() + k\n    }\n  };\n`;
      main += `  let f${t} = mk${t}();\n  x0 += f${t}(${r.int(1, 5)}) + n${t}.len();\n`;
    }
  }
  main += `  return x0;\n}\n`;
  return sprinkleComment(r, s + main);
}

/** String concatenation with + and += inside a loop (the amortized in-place law). */
function genStringProgram(r) {
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  // A char local declared up front: the interpolation shapes may embed it.
  main += `  let ch = '${r.pick(["q", "A", "z", "\\n", "\\'", "\\t"])}';\n`;
  main += `  x0 += ch as i32 % 7;\n`;
  main += `  let mut s = ${JSON.stringify(r.pick(["a", "", "seed"]))};\n`;
  const iters = r.int(3, 12);
  const piece = r.pick(["x", "y", "bc", "${i}"]);
  main += `  let mut i = 0;\n  while i < ${iters} {\n`;
  main += r.chance(0.5) ? `    s += "${piece}";\n` : `    s = s + "${piece}";\n`;
  main += `    i += 1;\n  }\n`;
  if (r.chance(0.6)) {
    main += `  let t = "${r.pick(["x", "rho-", ""])}" + s + "!";\n  x0 += t.len();\n`;
  } else {
    main += `  x0 += s.len();\n`;
  }
  // Interpolation edge shapes (2026 audit): an interpolation whose payload
  // string ends in a close brace, a char payload, a block-expression
  // payload, and a literal brace pair that must stay text.
  if (r.chance(0.45)) {
    const shape = r.int(0, 3);
    if (shape === 0) {
      main += `  let q = "` + "}" + `";\n`;
      main += `  let t = "a\${q}b";\n  x0 += t.len();\n`;
    } else if (shape === 1) {
      main += `  let u = "c=\${ch}!";\n  x0 += u.len();\n`;
    } else if (shape === 2) {
      main += `  let u = "${'{'} ${r.int(1, 9)} ${'}'}";\n  x0 += u.len();\n`;
    } else {
      main += `  let braces = "text { not interp } more";\n  x0 += braces.len();\n`;
    }
  }
  if (r.chance(0.4)) {
    main += `  for c in s {\n    x0 += 1;\n  }\n`;
  }
  if (r.chance(0.3)) {
    main += `  let g = match s.char_at(0) {\n    Some(c) => c as i32 / 32,\n    None => 0,\n  };\n  x0 += g % 5;\n`;
  }
  main += `  return x0;\n}\n`;
  return sprinkleComment(r, main);
}

/** Char literals and escapes: comparisons, arithmetic, escapes, astral planes. */
function genCharProgram(r) {
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  const esc = r.pick(["q", "A", "z", "0", " ", "\\n", "\\'", "\\t", "\\\\", "\u{1D54F}", "\u{7f}"]);
  main += `  let c = '${esc}';\n`;
  // A second char local, for the interpolation shape below.
  main += `  let ch = '${r.pick(["m", "K", "w"])}';\n`;
  main += `  x0 += c as i32 % 64;\n`;
  if (r.chance(0.6)) main += `  if c == '${esc}' {\n    x0 += 1;\n  }\n`;
  if (r.chance(0.6)) main += `  if c ${r.pick(["<", "!="])} '${r.pick(["q", "A", "z", "\\n"])}' {\n    x0 += 2;\n  }\n`;
  if (r.chance(0.5)) main += `  for c in "${r.pick(["ab", "x", "a\u{1D54F}b"])}" {\n    x0 += c as i32 / 32;\n  }\n`;
  if (r.chance(0.4)) main += `  let t = "ch=\${ch}";\n  x0 += t.len();\n`;
  main += `  return x0 % 4096;\n}\n`;
  return sprinkleComment(r, main);
}

/** `pub fn` exports with boundary types, called from main like any item. */
function genPubExportProgram(r) {
  let s = "";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  const shapes = r.shuffle(["i32", "string", "char", "bytes", "multi"]).slice(0, r.int(2, 5));
  let tag = 0;
  for (const shape of shapes) {
    const t = tag++;
    if (shape === "i32") {
      const k = r.int(2, 9);
      s += `pub fn double${t}(x: i32) -> i32 { x * ${k} }\n`;
      main += `  x0 += double${t}(${r.int(1, 20)});\n`;
    } else if (shape === "string") {
      const suffix = r.pick(["!", "?", "..."]);
      s += `pub fn decorate${t}(name: string) -> string { name + "${suffix}" }\n`;
      main += `  x0 += decorate${t}("${r.pick(["a", "rho"])}").len();\n`;
    } else if (shape === "char") {
      s += `pub fn echo${t}(c: char) -> char { c }\n`;
      main += `  x0 += echo${t}('${r.pick(["q", "A"])}') as i32 % 16;\n`;
    } else if (shape === "bytes") {
      s += `pub fn sum${t}(buf: Bytes) -> i32 {\n  let mut t = 0;\n  for b in buf {\n    t += b as i32;\n  }\n  t\n}\n`;
      main += `  let b${t}: Bytes = bytes_new();\n  b${t}.push(${r.int(1, 60)});\n  b${t}.push(${r.int(1, 60)});\n  x0 += sum${t}(b${t});\n`;
    } else {
      s += `pub fn widen${t}(x: i32) -> i64 { x as i64 * 2 }\n`;
      main += `  if widen${t}(${r.int(1, 20)}) > ${r.int(0, 9)} {\n    x0 += 1;\n  }\n`;
    }
  }
  main += `  return x0;\n}\n`;
  return sprinkleComment(r, s + main);
}

/** Tuples: nested destructuring, wildcards, and match arms over tuple scrutinees. */
function genTupleProgram(r) {
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  const withStr = r.chance(0.5);
  const inner = withStr ? `(${r.int(1, 9)}, "${r.pick(["a", "bcd"])}")` : `(${r.int(1, 9)}, ${r.int(1, 9)})`;
  main += `  let t = (${r.int(0, 5)}, ${inner});\n`;
  if (r.chance(0.6)) {
    // Nested destructuring with every slot bound.
    main += withStr
      ? `  let (a, (b, c)) = t;\n  x0 += a + b + c.len();\n`
      : `  let (a, (b, c)) = t;\n  x0 += a + b + c;\n`;
  } else {
    // A wildcard absorbs the nested slot.
    main += `  let (a, _) = t;\n  x0 += a;\n`;
  }
  if (r.chance(0.5)) {
    // match over a tuple scrutinee: a literal-headed arm, then bindings.
    // `b` binds the inner tuple; its slots are read positionally.
    const lit = r.int(0, 5);
    main += withStr
      ? `  let m = match t {\n    (${lit}, b) => b.1.len() + ${r.int(1, 4)},\n    (a, b) => a + b.1.len(),\n  };\n  x0 += m;\n`
      : `  let m = match t {\n    (${lit}, b) => b.0 + ${r.int(1, 4)},\n    (a, b) => a + b.0,\n  };\n  x0 += m;\n`;
  }
  if (r.chance(0.4)) {
    // Positional field reads on a fresh pair.
    main += `  let pair = (${r.int(1, 9)}, ${r.int(1, 9)});\n  x0 += pair.0 * pair.1;\n`;
  }
  main += `  return x0;\n}\n`;
  return sprinkleComment(r, main);
}

/** `as` casts between numeric types: truncate / saturate / clamp / wrap laws. */
function genCastProgram(r) {
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  const pins = [
    `  if 3.9 as i32 == 3 {\n    x0 += 1;\n  }\n`,
    `  if 1.5e20 as i32 == 2147483647 {\n    x0 += 2;\n  }\n`,
    `  if (0.0 - 1.5e20) as i32 == -2147483648 {\n    x0 += 4;\n  }\n`,
    `  if 300.9 as byte == 255 {\n    x0 += 8;\n  }\n`,
    `  if 5i32 as i64 == 5 {\n    x0 += 16;\n  }\n`,
  ];
  main += r.shuffle(pins).slice(0, r.int(2, pins.length)).join("");
  // Free casts with random operands: values unpinned, run deterministic.
  main += `  let w = ${r.int(100, 5000)} as i64;\n  if w > 10 {\n    x0 += w as i32;\n  }\n`;
  main += `  let f = ${r.pick(["2.9", "7.8", "100.4", "-3.7"])} as i32;\n  x0 += f % 1000;\n`;
  main += `  let g = ${r.pick(["12.75", "300.9", "0.5"])} as byte;\n  x0 += g as i32;\n`;
  main += `  let ch = '${r.pick(["q", "A", "z"])}';\n  x0 += ch as i32 / 32;\n`;
  main += `  let b: byte = ${r.int(0, 255)};\n  x0 += b as i32 % 251;\n`;
  main += `  return x0;\n}\n`;
  return sprinkleComment(r, main);
}

/** `?` on Result values inside a `-> Result[..]` chain, unwrapped by match in main. */
function genQuestionProgram(r) {
  const stringErr = r.chance(0.4);
  const errType = stringErr ? "string" : "Fail";
  const k = r.int(2, 5);
  const lim = r.int(5, 40);
  let s = "";
  if (stringErr) {
    s += `fn step(n: i32) -> Result[i32, string] {\n  if n > ${lim} {\n    return Result::Err("too big");\n  }\n  Result::Ok(n * ${k} + 1)\n}\n`;
  } else {
    const withPayload = r.chance(0.5);
    s += `enum Fail {\n  Bad,\n${withPayload ? "  Worse(i32),\n" : ""}}\n`;
    s += `fn step(n: i32) -> Result[i32, Fail] {\n  if n > ${lim} {\n    return Result::Err(Fail::Bad);\n  }\n${withPayload ? `  if n < 0 {\n    return Result::Err(Fail::Worse(n));\n  }\n` : ""}  Result::Ok(n * ${k} + 1)\n}\n`;
  }
  const steps = r.int(2, 3);
  s += `fn run(n: i32) -> Result[i32, ${errType}] {\n`;
  const names = ["a", "b", "c"];
  for (let i = 0; i < steps; i++) {
    s += `  let ${names[i]} = step(${i === 0 ? "n" : names[i - 1]})?;\n`;
  }
  s += `  Result::Ok(${names.slice(0, steps).join(" + ")})\n}\n`;
  const n0 = r.int(-4, 20);
  const n1 = r.int(-4, 20);
  let main = `fn main() -> i32 {\n  let v = match run(${n0}) {\n    Result::Ok(v) => v % 1000,\n    Result::Err(_) => -1,\n  };\n`;
  main += `  let v2 = match run(${n1}) {\n    Result::Ok(v) => v % 1000,\n    Result::Err(_) => -2,\n  };\n  return v + v2;\n}\n`;
  return sprinkleComment(r, s + main);
}

// Weighted dispatch: the classic soup plus one focused shape per new
// surface. Weights are of the gen-mode slice only.
function genProgram(r) {
  const roll = r.f();
  if (roll < 0.25) return genClassicProgram(r);
  if (roll < 0.33) return genMatchProgram(r);
  if (roll < 0.41) return genGenericProgram(r);
  if (roll < 0.49) return genWeakProgram(r);
  if (roll < 0.57) return genBytesProgram(r);
  if (roll < 0.65) return genCaptureProgram(r);
  if (roll < 0.73) return genStringProgram(r);
  if (roll < 0.79) return genCastProgram(r);
  if (roll < 0.85) return genQuestionProgram(r);
  if (roll < 0.90) return genCharProgram(r);
  if (roll < 0.95) return genPubExportProgram(r);
  return genTupleProgram(r);
}

// ---------- extern mode ----------
// Scalar-signed `extern "env"` declarations plus the matching host import
// table, so the compiled module instantiates and runs against this harness.
// Kept in its own mode: no other program this harness generates touches the
// host. Host-side marshaling: i64 is BigInt, byte arrives 0..255, bool as
// boolean; the impls are pure functions of the arguments, so two runs (and
// the formatted rerun) agree.
const EXTERN_PARAM_TYPES = ["i32", "i64", "f64", "byte", "bool"];
const EXTERN_NAMES = ["add", "scale", "mix", "probe", "gain", "delta", "fold", "tail", "mark", "bump"];

/** A deterministic pure-JS impl for one generated extern signature. */
function externEnvImpl(spec) {
  const k = spec.name.length + spec.params.length;
  return (...args) => {
    let h = k;
    spec.params.forEach((p, i) => {
      const a = args[i];
      switch (p.type) {
        case "i32": h += a | 0; break;
        case "i64": h += Number(a % 9973n); break;
        case "f64": h += Math.trunc(a) % 9991; break;
        case "byte": h += a; break;
        case "bool": h += a ? 1 : 0; break;
      }
    });
    switch (spec.ret) {
      case "i32": return (h * 3 + 1) | 0;
      case "i64": return BigInt((h % 100003) + 1);
      case "f64": return ((h % 97) + 1) / 4;
      case "bool": return (h & 1) === 0;
      default: return undefined;
    }
  };
}

function genExternProgram(r) {
  const n = r.int(1, 3);
  const names = r.shuffle([...EXTERN_NAMES]).slice(0, n);
  const specs = [];
  let decls = "";
  for (let i = 0; i < names.length; i++) {
    const nParams = r.int(0, 3);
    const params = [];
    for (let j = 0; j < nParams; j++) params.push({ name: `p${j}`, type: r.pick(EXTERN_PARAM_TYPES) });
    const ret = r.pick(["i32", "i32", "bool", "i64", "f64", "unit"]);
    specs.push({ name: names[i], params, ret });
    const sig = params.map((p) => `${p.name}: ${p.type}`).join(", ");
    decls += `extern "env" fn ${names[i]}(${sig})${ret === "unit" ? ";" : ` -> ${ret};`}\n`;
  }
  const argOf = (p) => {
    switch (p.type) {
      case "i32": return String(r.int(-5, 99));
      case "i64": return `${r.int(1, 99)}i64`;
      case "f64": return r.pick(["0.5", "1.5", "2.25", "0.75", "1.25"]);
      case "byte": return `${r.int(0, 255)}byte`;
      case "bool": return r.pick(["true", "false"]);
      default: return "0";
    }
  };
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const args = spec.params.map(argOf).join(", ");
    const call = `${spec.name}(${args})`;
    // A dead extern stays legal (the import is tree-shaken); the rest run.
    if (r.chance(0.15) && specs.length > 1) continue;
    switch (spec.ret) {
      case "unit":
        main += `  ${call};\n`;
        break;
      case "bool": {
        const neg = r.chance(0.4) ? "!" : "";
        main += `  if ${neg}${call} {\n    x0 += ${r.int(1, 9)};\n  }\n`;
        break;
      }
      case "i32":
        main += `  x0 += ${call};\n`;
        break;
      case "i64": {
        if (r.chance(0.5)) {
          main += `  x0 += ${call} as i32;\n`;
        } else {
          const lv = `big${i}`;
          main += `  let ${lv} = ${call};\n  if ${lv} > ${r.int(0, 9)} {\n    x0 += ${r.int(1, 9)};\n  }\n`;
        }
        break;
      }
      default: {
        const fv = `f${i}`;
        main += `  let ${fv} = ${call};\n  if ${fv} > 1.0 {\n    x0 += ${r.int(1, 9)};\n  } else {\n    x0 += 1;\n  }\n`;
      }
    }
  }
  main += `  return x0;\n}\n`;
  const env = {};
  for (const spec of specs) env[spec.name] = externEnvImpl(spec);
  return { src: sprinkleComment(r, decls + main), env };
}

// ---------- i32 expression programs with an exact oracle ----------
// Fully literal expression trees: `b` of / % is a nonzero literal, shift
// amounts are masked literals, so the JS-computed value is exact. rho i32
// arithmetic is 32-bit wrapping; `/` truncates toward zero, `%` is the
// remainder — the oracle folds the tree in JS and compares against main().
function genI32ExprSafe(r, depth) {
  if (depth <= 0 || r.chance(0.3)) {
    const v = r.int(-100, 100);
    return { s: String(v), v };
  }
  const a = genI32ExprSafe(r, depth - 1);
  const op = r.int(0, 9);
  if (op === 3 || op === 4) {
    let d = 0;
    do { d = r.int(-97, 97); } while (d === 0);
    const v = op === 3 ? a.v % d : Math.trunc(a.v / d);
    return { s: `(${a.s} ${op === 3 ? "%" : "/"} ${d})`, v: v | 0 };
  }
  if (op === 5 || op === 6) {
    const k = r.int(0, 31);
    const v = op === 5 ? a.v << k : a.v >> k;
    return { s: `(${a.s} ${op === 5 ? "<<" : ">>"} ${k})`, v: v | 0 };
  }
  const b = genI32ExprSafe(r, depth - 1);
  switch (op) {
    case 0: return { s: `(${a.s} + ${b.s})`, v: (a.v + b.v) | 0 };
    case 1: return { s: `(${a.s} - ${b.s})`, v: (a.v - b.v) | 0 };
    case 2: return { s: `(${a.s} * ${b.s})`, v: Math.imul(a.v, b.v) };
    case 7: return { s: `(${a.s} & ${b.s})`, v: (a.v & b.v) | 0 };
    case 8: return { s: `(${a.s} | ${b.s})`, v: (a.v | b.v) | 0 };
    default: return { s: `(${a.s} ^ ${b.s})`, v: (a.v ^ b.v) | 0 };
  }
}

// ---------- mutation ----------
const INSERT_POOL = ["}", "{", "(", ")", ";", ",", "fn", "let", "mut", "if", "else", "match",
  "while", "for", "in", "return", "0", "1", '"s"', "x", "+", "-", "*", "==", "->", ":", "::",
  "i32", "string", "// c", "/* c */", "${1}", "trait", "impl", "self"];

function collectSources() {
  const out = [];
  const walk = (dir) => {
    let ents;
    try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".rho")) {
        try { out.push(readFileSync(p, "utf8")); } catch { /* skip */ }
      }
    }
  };
  walk(join(repo, "examples"));
  walk(join(repo, "demo"));
  return out;
}

function mutate(r, src) {
  // Token-ish spans: split keeping offsets roughly stable.
  const tokens = [];
  const re = /[A-Za-z_][A-Za-z0-9_]*|\d+\.\d+|\d+|"[^"\n]*"?|'[^'\n]*'?|\S/g;
  let m2;
  while ((m2 = re.exec(src)) !== null) tokens.push({ s: m2.index, e: m2.index + m2[0].length });
  if (tokens.length === 0) return src;
  const kind = r.int(0, 4);
  const i = r.int(0, tokens.length - 1);
  const t = tokens[i];
  switch (kind) {
    case 0: return src.slice(0, t.s) + src.slice(t.e); // delete
    case 1: return src.slice(0, t.e) + src.slice(t.s) + src.slice(t.e); // duplicate
    case 2: { // swap two tokens
      const j = r.int(0, tokens.length - 1);
      const u = tokens[Math.min(i, j)], v = tokens[Math.max(i, j)];
      if (u.e > v.s) return src;
      return src.slice(0, u.s) + src.slice(v.s, v.e) + src.slice(u.e, v.s) +
        src.slice(u.s, u.e) + src.slice(v.e);
    }
    case 3: return src.slice(0, t.s) + r.pick(INSERT_POOL) + src.slice(t.e); // replace
    default: return src.slice(0, t.s) + r.pick(INSERT_POOL) + " " + src.slice(t.s); // insert
  }
}

// ---------- stress ----------
function genStress(r) {
  const kind = r.int(0, 5);
  const n = r.int(20, 300);
  switch (kind) {
    case 0: { // deep paren chain
      let e = "1";
      for (let i = 0; i < n; i++) e = `(${e} + ${r.int(1, 9)})`;
      return `fn main() -> i32 {\n  return ${e};\n}\n`;
    }
    case 1: { // deep if nesting
      let s = "fn main() -> i32 {\n";
      for (let i = 0; i < n; i++) s += "  ".repeat(i + 1) + `if 1 == 1 {\n`;
      s += "  ".repeat(n + 1) + "return 0;\n";
      for (let i = n - 1; i >= 0; i--) s += "  ".repeat(i + 1) + "}\n";
      return s + "}\n";
    }
    case 2: { // wide match
      let s = "fn main() -> i32 {\n  let x = 7;\n  match x {\n";
      for (let i = 0; i < n; i++) s += `    ${i} => ${i},\n`;
      s += "    _ => -1,\n  }\n}\n";
      return s;
    }
    case 3: { // many declarations
      let s = "fn main() -> i32 {\n";
      for (let i = 0; i < n; i++) s += `  let v${i} = ${i % 7};\n`;
      s += "  return v0;\n}\n";
      return s;
    }
    case 4: { // long binary chain
      const parts = [];
      for (let i = 0; i < n; i++) parts.push(String(i % 5));
      return `fn main() -> i32 {\n  return ${parts.join(" + ")};\n}\n`;
    }
    default: { // long interpolation
      const pieces = [];
      for (let i = 0; i < Math.min(n, 60); i++) pieces.push(`\${${i % 9}}`);
      return `fn main() -> i32 {\n  let s = "${pieces.join("")}";\n  return s.len() as i32 - ${pieces.length};\n}\n`;
    }
  }
}

// ---------- multi-file ----------
function genMulti(r) {
  const nFiles = r.int(2, 4);
  const files = [];
  const names = r.shuffle(["alpha", "beta", "gamma", "delta"]).slice(0, nFiles);
  for (let i = 0; i < nFiles; i++) {
    let f = "";
    if (i > 0) f += `import "${names[i - 1]}.rho";\n`;
    f += `fn v${i}() -> i32 {\n  return ${r.int(1, 20)}${i > 0 ? ` + ${names[i - 1]}::v${i - 1}()` : ""};\n}\n`;
    files.push([names[i] + ".rho", f]);
  }
  // main calls every module's fn, so it imports every module directly:
  // imports are not re-exported, a transitive import binds no names here.
  let mainImports = "";
  let mainCalls = "";
  for (let i = 0; i < nFiles; i++) {
    mainImports += `import "${names[i]}.rho";\n`;
    mainCalls += `  let _ = ${names[i]}::v${i}();\n`;
  }
  files.push(["main.rho", `${mainImports}fn main() -> i32 {\n${mainCalls}  return 0;\n}\n`]);
  return files;
}

// ---------- oracles ----------
function spanLaw(diags, src, label, seed, mode) {
  for (const d of diags) {
    if (!(Number.isInteger(d.start) && Number.isInteger(d.end) && d.start >= 0 && d.start <= d.end && d.end <= src.length)) {
      fail(label, seed, mode, src, `span law violated: [${d.start}, ${d.end}) len=${src.length} msg=${JSON.stringify(d.message)}`);
    }
    if (typeof d.message !== "string" || d.message.length === 0) {
      fail(label, seed, mode, src, "empty diagnostic message");
    }
  }
}

function typeEq(a, b) {
  if (typeof BigInt !== "undefined" && typeof a === "bigint") return b === a;
  return a === b;
}

// Mutated programs may loop forever (a mutation can make a `while`
// condition tautological, e.g. `while i <= i`). A synchronous wasm call
// cannot be interrupted, so mutated programs execute in a fresh Worker that
// the driver terminates on timeout: the run is abandoned (counted, not a
// failure), and the thread survives. Generated programs (gen/expr/stress/
// multi/extern) terminate by construction and run in-thread.
const MUT_RUN_MS = 1200;
let runExceeded = 0;
// Runs abandoned because the program tripped one of rho's defined trap
// records (1 index OOB, 2 OOM, 3 division fault, 4 call depth, 5 assert).
const runTrapped = {};

const RUNNER_SRC = `
import { instantiateRho } from ${JSON.stringify(new URL("../packages/compiler/dist/src/index.js", import.meta.url).href)};
// rho writes a trap record at 3840 before trapping: 0 none, 1 index OOB,
// 2 out of memory, 3 division fault, 4 call depth, 5 failed assert. All five
// are the language's defined runtime behavior, so a mutated program that
// trips one is a defined trap of a (possibly pathological) program, not a
// compiler failure — the runner reports the kind and the driver abandons the
// run. An engine-level throw with no record stays a reported failure.
function rhoTrapKind(instance) {
  try {
    const mem = instance.exports && instance.exports.memory;
    if (mem instanceof WebAssembly.Memory) {
      return new DataView(mem.buffer).getUint32(3840, true);
    }
  } catch {}
  return 0;
}
process.on("message", async (msg) => {
  if (msg === "die") process.exit(0);
  try {
    const results = [];
    for (let i = 0; i < 2; i++) {
      let out = "";
      const instance = await instantiateRho(msg.wasm, (t) => { out += t; });
      let ret;
      try {
        ret = typeof instance.exports.main === "function" ? instance.exports.main() : undefined;
      } catch (e) {
        if (e && e.name === "RhoExit") { process.send({ kind: "exit" }); return; }
        const kind = rhoTrapKind(instance);
        if (kind > 0) { process.send({ kind: "trapped", trapKind: kind }); return; }
        throw e;
      }
      if (ret === undefined) { process.send({ kind: "norun" }); return; }
      const live = instance.exports.__rho_live_objects ? instance.exports.__rho_live_objects() : -1;
      results.push({ out, ret, live });
    }
    process.send({ kind: "ok", results });
  } catch (e) {
    process.send({ kind: e && e.name === "RhoExit" ? "exit" : "throw", message: String(e && e.stack || e) });
  }
});
`;

function runCompiledWorker(wasm, label, seed, mode, src) {
  return new Promise((resolve) => {
    const { spawn } = childProcess;
    const child = spawn(process.execPath, ["--input-type=module", "-e", RUNNER_SRC], {
      cwd: repo,
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      // Advanced serialization is what carries the wasm Uint8Array over the
      // IPC channel intact; the JSON default turns it into a plain object.
      serialization: "advanced",
    });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      runExceeded++;
      if (!quiet) console.log(`  ... seed ${seed} run exceeded ${MUT_RUN_MS}ms (non-terminating program, run abandoned)`);
      resolve();
    }, MUT_RUN_MS);
    child.on("message", (m) => {
      if (settled) return;
      if (m.kind === "ok") {
        settled = true;
        clearTimeout(timer);
        child.kill("SIGKILL");
        const [r0, r1] = m.results;
        ranOk++;
        if (r1.live > 0) fail(label, seed, mode, src, `leaked ${r1.live} objects after main()`);
        if (r0.out !== r1.out) fail(label, seed, mode, src, `nondeterministic stdout: ${JSON.stringify(r0.out)} vs ${JSON.stringify(r1.out)}`);
        if (!typeEq(r0.ret, r1.ret)) fail(label, seed, mode, src, `nondeterministic main(): ${r0.ret} vs ${r1.ret}`);
        resolve();
      } else if (m.kind === "norun" || m.kind === "exit") {
        settled = true;
        clearTimeout(timer);
        child.kill("SIGKILL");
        resolve();
      } else if (m.kind === "trapped") {
        // A rho trap record (OOB / OOM / div / depth / assert): the defined
        // runtime behavior of a mutated — often pathological — program, the
        // memory cousin of a non-terminating loop. Abandoned, not a failure.
        settled = true;
        clearTimeout(timer);
        child.kill("SIGKILL");
        runTrapped[m.trapKind] = (runTrapped[m.trapKind] || 0) + 1;
        if (!quiet) console.log(`  ... seed ${seed} trapped (rho trap kind ${m.trapKind}, run abandoned)`);
        resolve();
      } else {
        settled = true;
        clearTimeout(timer);
        child.kill("SIGKILL");
        fail(label, seed, mode, src, `worker run threw: ${m.message}`);
        resolve();
      }
    });
    child.on("error", (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fail(label, seed, mode, src, `worker spawn failed: ${e}`);
      resolve();
    });
    child.send({ wasm: wasm.slice() });
  });
}

/**
 * Runs a compiled module twice, asserting identical stdout, identical
 * main() result and no leaked objects. `hostImports` supplies extern
 * imports (extern mode); every other mode runs host-free. Returns the
 * first run's { out, ret } so the formatter semantic oracle can reuse it,
 * or null when the program had nothing to run (unit/no main) or the run
 * was worker-isolated (mut mode).
 */
async function runCompiled(wasm, label, seed, mode, src, hostImports) {
  if (mode === "mut") return runCompiledWorker(wasm, label, seed, mode, src);
  const runs = [];
  for (let i = 0; i < 2; i++) {
    let out = "";
    let instance;
    try {
      instance = await instantiateRho(wasm.slice(), (t) => { out += t; }, undefined,
        hostImports ? { imports: { env: hostImports } } : undefined);
    } catch (e) {
      // RhoExit is a defined program behavior (exit()); OOM on a bounded
      // generated program is not.
      if (e && e.name === "RhoExit") return null;
      fail(label, seed, mode, src, `instantiation/run threw: ${e.stack || e}`);
      return null;
    }
    const ret = typeof instance.exports.main === "function" ? instance.exports.main() : undefined;
    if (ret === undefined) return null; // no valid entry point; nothing to run
    const live = instance.exports.__rho_live_objects ? instance.exports.__rho_live_objects() : -1;
    runs.push({ out, ret });
    ranOk++;
    if (live > 0 && i === 1) fail(label, seed, mode, src, `leaked ${live} objects after main()`);
  }
  if (runs[0].out !== runs[1].out) fail(label, seed, mode, src, `nondeterministic stdout: ${JSON.stringify(runs[0].out)} vs ${JSON.stringify(runs[1].out)}`);
  if (!typeEq(runs[0].ret, runs[1].ret)) fail(label, seed, mode, src, `nondeterministic main(): ${runs[0].ret} vs ${runs[1].ret}`);
  return runs[0];
}

// ---------- formatter oracle ----------
let fmtChecked = 0;
let fmtSemCompared = 0;
let fmtSemSkipped = 0;
const fmtSkip = { unchanged: 0, noRunnableMain: 0, workerIsolated: 0, multiFile: 0 };

/**
 * The structural formatter contract for anything parseable: the formatted
 * text parses, fmt∘fmt is idempotent, no comment is lost, and
 * unplacedComments implies the source came back untouched. Returns the
 * formatResult for the semantic oracle, or null when the source does not
 * parse (nothing to check).
 */
function checkFormatter(src, label, seed, mode) {
  const parsed = parse(src);
  if (parsed.diagnostics.length > 0) return null; // formatter contract only for parseable sources
  const res = formatResult(src);
  if (res.unplacedComments > 0) {
    if (res.text !== src) fail(label, seed, mode, src, "unplacedComments set but the source was modified (must leave the file alone)");
    fmtChecked++;
    return res;
  }
  const reparsed = parse(res.text);
  spanLaw(reparsed.diagnostics, res.text, label, seed, mode);
  if (reparsed.diagnostics.length > 0) {
    fail(label, seed, mode, src, `formatted output no longer parses: ${reparsed.diagnostics[0].message}`);
  }
  const again = formatResult(res.text);
  if (again.text !== res.text) fail(label, seed, mode, src, "fmt∘fmt not idempotent");
  // Never lose a comment: count comment tokens before and after.
  const count = (s) => (s.match(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g) || []).length;
  if (count(src) !== count(res.text)) {
    fail(label, seed, mode, src, `comment count changed: ${count(src)} -> ${count(res.text)}`);
  }
  // Semantics, structurally: the formatted text must re-parse to the same
  // AST, up to spans. This covers every parseable program — including the
  // ones the run-based oracle below has to skip (no runnable main,
  // worker-isolated mut runs). A canonical form keeps the comparison stable:
  // spans drop, BigInt values type-tag so an i64 0 never equals an i32 0.
  const canon = (node) => JSON.stringify(node, (k, v) => {
    if (typeof v === "bigint") return "BIGINT:" + v.toString();
    if (k === "span" || k.endsWith("Span")) return undefined;
    return v;
  });
  const before = canon(parsed.module);
  const after = canon(reparsed.module);
  if (before !== after) {
    // Find one concrete divergence to report instead of a wall of JSON.
    let at = 0;
    while (at < before.length && before[at] === after[at]) at++;
    fail(
      label, seed, mode, src,
      `formatter changed the AST at byte ${at}: original ${before.slice(at, at + 80)} vs formatted ${after.slice(at, at + 80)}`,
    );
  }
  fmtChecked++;
  return res;
}

/**
 * The formatter semantic oracle: when the original program ran, compile and
 * run the formatted text too — it must print the same stdout and return the
 * same main() value, with the same zero-leak law. Reuses the original's
 * first run (`origRun`) instead of running it again; every skip is counted.
 */
async function checkFormatterSemantics(res, src, label, seed, mode, origRun, hostImports) {
  if (res === null) return; // unparseable: never eligible, structural oracle skipped it too
  if (origRun === null || origRun === undefined) {
    fmtSemSkipped++;
    fmtSkip.noRunnableMain++;
    return;
  }
  if (res.text === src) {
    // The printer left the program alone: a rerun would compare it with
    // itself, and fmt∘fmt idempotence already pins this text.
    fmtSemSkipped++;
    fmtSkip.unchanged++;
    return;
  }
  const fc = compile(res.text);
  spanLaw(fc.diagnostics, res.text, label, seed, mode);
  if (!fc.ok) {
    fail(label, seed, mode, res.text, `formatted program no longer compiles: ${fc.diagnostics[0]?.message}`);
    return;
  }
  let out = "";
  let instance;
  try {
    instance = await instantiateRho(fc.wasm.slice(), (t) => { out += t; }, undefined,
      hostImports ? { imports: { env: hostImports } } : undefined);
  } catch (e) {
    if (e && e.name === "RhoExit") {
      fail(label, seed, mode, res.text, "formatted program exits where the original did not");
    } else {
      fail(label, seed, mode, res.text, `formatted program run threw: ${e.stack || e}`);
    }
    return;
  }
  const ret = typeof instance.exports.main === "function" ? instance.exports.main() : undefined;
  if (ret === undefined) {
    fail(label, seed, mode, res.text, "formatted program lost its runnable main()");
    return;
  }
  const live = instance.exports.__rho_live_objects ? instance.exports.__rho_live_objects() : -1;
  if (live > 0) fail(label, seed, mode, res.text, `formatted program leaked ${live} objects`);
  if (out !== origRun.out) fail(label, seed, mode, src, `formatter changed behavior: stdout ${JSON.stringify(origRun.out)} -> ${JSON.stringify(out)}`);
  if (!typeEq(ret, origRun.ret)) fail(label, seed, mode, src, `formatter changed behavior: main() ${origRun.ret} -> ${ret}`);
  fmtSemCompared++;
}

async function fuzzOne(r, seed, mode, src, label, hostImports) {
  let c;
  try {
    c = compile(src);
  } catch (e) {
    return fail(label, seed, mode, src, `compiler threw: ${e.stack || e}`);
  }
  spanLaw(c.diagnostics, src, label, seed, mode);
  if (!c.ok) rejected++;
  if (mode === "expr") {
    if (!c.ok) fail(label, seed, mode, src, `oracle program rejected: ${c.diagnostics[0]?.message}`);
    return runCompiled(c.wasm, label, seed, mode, src);
  }
  if (c.ok) {
    if (!/"fn main"|fn main/.test(src)) {
      // Nothing to run; the formatter contract still covers anything parseable.
      try {
        checkFormatter(src, label, seed, mode);
      } catch (e) {
        fail(label, seed, mode, src, `formatter threw: ${e.stack || e}`);
      }
      return;
    }
    let res = null;
    try {
      res = checkFormatter(src, label, seed, mode);
    } catch (e) {
      fail(label, seed, mode, src, `formatter threw: ${e.stack || e}`);
    }
    const orig = await runCompiled(c.wasm, label, seed, mode, src, hostImports);
    if (mode === "mut") {
      // mut runs are worker-isolated (the timeout harness owns the call);
      // the formatted rerun does not happen there.
      fmtSemSkipped++;
      fmtSkip.workerIsolated++;
      return;
    }
    try {
      await checkFormatterSemantics(res, src, label, seed, mode, orig, hostImports);
    } catch (e) {
      fail(label, seed, mode, src, `formatter semantic oracle threw: ${e.stack || e}`);
    }
    return;
  }
  // Rejected: diagnostics must be well-formed (spanLaw already checked).
  try {
    checkFormatter(src, label, seed, mode);
  } catch (e) {
    fail(label, seed, mode, src, `formatter threw: ${e.stack || e}`);
  }
}

// ---------- failure reporting ----------
let failures = 0;
let ranOk = 0;
let rejected = 0;
let processed = 0;
function fail(label, seed, mode, src, why) {
  failures++;
  mkdirSync(failDir, { recursive: true });
  const file = join(failDir, `${mode}-${seed}.rho`);
  writeFileSync(file, typeof src === "string" ? src : JSON.stringify(src, null, 2));
  console.error(`FUZZ FAIL [${mode} seed=${seed} ${label}] ${why}\n  source: ${file}`);
  if (failures > 10) {
    console.error("too many failures; stopping");
    process.exit(1);
  }
}

// ---------- driver ----------
function arg(name, dflt) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : dflt;
}
const totalSeeds = parseInt(arg("--seeds", "4000"), 10);
const startSeed = parseInt(arg("--start", "1"), 10);
const only = arg("--mode", "all");
const quiet = process.argv.includes("--quiet");
const seconds = parseInt(arg("--seconds", "420"), 10);
const sources = collectSources();
if (sources.length === 0) {
  console.error("no .rho sources found for mutation; run from the repo or build first");
}
const t0 = Date.now();

outer:
for (let k = 0; k < totalSeeds; k++) {
  if (Date.now() - t0 > seconds * 1000) {
    console.log(`time budget (${seconds}s) reached after ${k} seeds`);
    break;
  }
  const seed = startSeed + k;
  const r = new R(seed);
  const mode = (() => {
    if (only !== "all") return only;
    const w = r.f();
    if (w < 0.2) return "gen";
    if (w < 0.45) return "expr";
    if (w < 0.7) return "mut";
    if (w < 0.8) return "stress";
    if (w < 0.9) return "multi";
    return "extern";
  })();
  const label = `seed=${seed}`;
  if (!quiet && k % 500 === 0) console.log(`  ... ${k}/${totalSeeds} (${((Date.now() - t0) / 1000) | 0}s)`);
  processed++;
  try {
    await fuzzSeed(r, seed, mode, label);
  } catch (e) {
    // A compiler throw IS a fuzz failure; the per-mode handlers dump the
    // source themselves, so here the seed alone identifies the case.
    fail(label, seed, mode, "(see mode dump or regenerate)", `uncaught compiler throw: ${e.stack || e}`);
  }
}

async function fuzzSeed(r, seed, mode, label) {
  if (mode === "expr") {
    // The oracle expression is fully literal; the generator knows its value,
    // but the runner only asserts determinism + leak-freedom — the exact
    // value check would need the generator to thread `expected` through, so
    // expr mode's miscompile detection comes from the JS-computed fold below.
    const e = genI32ExprSafe(r, 3);
    const src = `fn main() -> i32 {\n  return ${e.s};\n}\n`;
    const c = compile(src);
    spanLaw(c.diagnostics, src, `expr@${seed}`, seed, "expr");
    if (!c.ok) { fail(`expr@${seed}`, seed, "expr", src, `oracle program rejected: ${c.diagnostics[0]?.message}`); return; }
    let out = "";
    const instance = await instantiateRho(c.wasm.slice(), (t) => { out += t; });
    const ret = instance.exports.main();
    const want = BigInt(e.v);
    if (BigInt(ret) !== want) {
      fail(`expr@${seed}`, seed, "expr", src, `miscompile: main()=${ret}, oracle=${want}`);
    }
    if (instance.exports.__rho_live_objects() !== 0) {
      fail(`expr@${seed}`, seed, "expr", src, `leaked ${instance.exports.__rho_live_objects()}`);
    }
    // The exact-value program is the cheapest semantic-oracle input there
    // is: the formatted text must return the same oracle value.
    const res = checkFormatter(src, `expr@${seed}`, seed, "expr");
    await checkFormatterSemantics(res, src, `expr@${seed}`, seed, "expr", { out, ret }, undefined);
  } else if (mode === "gen") {
    await fuzzOne(r, seed, "gen", genProgram(r), label);
  } else if (mode === "mut") {
    const base = r.pick(sources);
    let src = base;
    const rounds = r.int(1, 4);
    for (let i = 0; i < rounds; i++) src = mutate(r, src);
    await fuzzOne(r, seed, "mut", src, label);
  } else if (mode === "stress") {
    await fuzzOne(r, seed, "stress", genStress(r), label);
  } else if (mode === "multi") {
    const files = genMulti(r);
    const table = new Map(files);
    const root = table.get("main.rho");
    try {
      const pc = compileProject(root, {
        path: "main.rho",
        resolve: (p) => table.get(p.replace(/^\.\//, "")) ?? null,
      });
      const res = pc.result;
      if (res.ok) {
        await runCompiled(res.wasm, label, seed, "multi", files.map((f) => f[0]).join(", "));
        // The formatted rerun would need the whole project, not one file.
        fmtSemSkipped++;
        fmtSkip.multiFile++;
      } else {
        spanLaw(res.diagnostics, files.map((f) => f.join("\n")).join("\n---\n"), label, seed, "multi");
      }
    } catch (e) {
      fail(label, seed, "multi", files.map((f) => f[1]).join("\n---\n"), `compileProject threw: ${e.stack || e}`);
    }
  } else if (mode === "extern") {
    const gen = genExternProgram(r);
    await fuzzOne(r, seed, "extern", gen.src, label, gen.env);
  }
}

const fmtSummary = `formatter: ${fmtChecked} structural, semantic oracle ${fmtSemCompared} compared / ${fmtSemSkipped} skipped (unchanged ${fmtSkip.unchanged}, no runnable main ${fmtSkip.noRunnableMain}, worker-isolated ${fmtSkip.workerIsolated}, multi-file ${fmtSkip.multiFile})`;
const trapNames = { 1: "OOB", 2: "OOM", 3: "DIV", 4: "DEPTH", 5: "ASSERT" };
const trappedTotal = Object.values(runTrapped).reduce((a, b) => a + b, 0);
const trapSummary = trappedTotal === 0
  ? ""
  : `, ${trappedTotal} trapped runs abandoned (${Object.entries(runTrapped).map(([k, v]) => `${trapNames[k] ?? "?"}=${v}`).join(" ")})`;
console.log(failures === 0
  ? `FUZZ OK — ${processed} seeds, ${ranOk} programs executed, ${rejected} cleanly rejected, ${runExceeded} non-terminating runs abandoned${trapSummary}, ${fmtSummary}, ${((Date.now() - t0) / 1000) | 0}s`
  : `FUZZ FAILED — ${failures} failure(s); see ${failDir}`);
process.exit(failures === 0 ? 0 : 1);
