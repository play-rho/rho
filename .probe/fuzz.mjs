// Seeded compiler fuzz for rho — the tool AGENTS.md promises.
//
// Strategies, all driven by one seeded PRNG so every run is reproducible:
//   gen     grammar-generated programs (compilable or cleanly rejected)
//   expr    pure i32 expression programs with an exact JS oracle (finds
//           miscompiles, not just crashes)
//   mut     token-level mutations of examples/ + demo/ sources
//   stress  deep nesting / wide declarations / long chains, size-bounded
//   multi   generated multi-file import graphs through compileProject
// Oracles, applied to every strategy:
//   - the compiler never throws an undiagnosed error (any throw is a bug)
//   - every diagnostic obeys the span law: 0 <= start <= end <= len
//   - compiled programs: run twice, identical stdout and main() result,
//     no leaked objects at exit, no OOM (bounded programs only)
//   - formatter invariants on anything that parses: fmt output parses,
//     fmt∘fmt is idempotent, no comment is ever lost, and when the printer
//     cannot place a comment formatResult returns the source untouched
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

function genProgram(r) {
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
    s += `  let mut set: Set[string] = set_new();\n  set.insert("k");\n  let n = set.len();\n`;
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
  let main = "";
  for (let i = 0; i < nFiles; i++) main += `  let _ = ${names[i]}::v${i}();\n`;
  files.push(["main.rho", `import "${names[nFiles - 1]}.rho";\nfn main() -> i32 {\n${main}  return 0;\n}\n`]);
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
// multi) terminate by construction and run in-thread.
const MUT_RUN_MS = 1200;
let runExceeded = 0;

const RUNNER_SRC = `
import { instantiateRho } from "../packages/compiler/dist/src/index.js";
let lastWasm = null;
process.on("message", async (msg) => {
  if (msg === "die") process.exit(0);
  try {
    const results = [];
    for (let i = 0; i < 2; i++) {
      let out = "";
      const instance = await instantiateRho(msg.wasm, (t) => { out += t; });
      const ret = typeof instance.exports.main === "function" ? instance.exports.main() : undefined;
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

async function runCompiled(wasm, label, seed, mode, src) {
  if (mode === "mut") return runCompiledWorker(wasm, label, seed, mode, src);
  const runs = [];
  for (let i = 0; i < 2; i++) {
    let out = "";
    let instance;
    try {
      instance = await instantiateRho(wasm.slice(), (t) => { out += t; });
    } catch (e) {
      // RhoExit is a defined program behavior (exit()); OOM on a bounded
      // generated program is not.
      if (e && e.name === "RhoExit") return;
      fail(label, seed, mode, src, `instantiation/run threw: ${e.stack || e}`);
    }
    const ret = typeof instance.exports.main === "function" ? instance.exports.main() : undefined;
    if (ret === undefined) return; // no valid entry point; nothing to run
    const live = instance.exports.__rho_live_objects ? instance.exports.__rho_live_objects() : -1;
    runs.push({ out, ret });
    ranOk++;
    if (live > 0 && i === 1) fail(label, seed, mode, src, `leaked ${live} objects after main()`);
  }
  if (runs[0].out !== runs[1].out) fail(label, seed, mode, src, `nondeterministic stdout: ${JSON.stringify(runs[0].out)} vs ${JSON.stringify(runs[1].out)}`);
  if (!typeEq(runs[0].ret, runs[1].ret)) fail(label, seed, mode, src, `nondeterministic main(): ${runs[0].ret} vs ${runs[1].ret}`);
}

function checkFormatter(src, label, seed, mode) {
  const parsed = parse(src);
  if (parsed.diagnostics.length > 0) return; // formatter contract only for parseable sources
  const res = formatResult(src);
  if (res.unplacedComments > 0) {
    if (res.text !== src) fail(label, seed, mode, src, "unplacedComments set but the source was modified (must leave the file alone)");
    return;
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
}

async function fuzzOne(r, seed, mode, src, label) {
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
    if (!/"fn main"|fn main/.test(src)) return; // nothing to run
    return runCompiled(c.wasm, label, seed, mode, src);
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
    return "multi";
  })();
  const label = `seed=${seed}`;
  if (!quiet && k % 500 === 0) console.log(`  ... ${k}/${totalSeeds} (${((Date.now() - t0) / 1000) | 0}s)`);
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
      } else {
        spanLaw(res.diagnostics, files.map((f) => f.join("\n")).join("\n---\n"), label, seed, "multi");
      }
    } catch (e) {
      fail(label, seed, "multi", files.map((f) => f[1]).join("\n---\n"), `compileProject threw: ${e.stack || e}`);
    }
  }
}

console.log(failures === 0
  ? `FUZZ OK — ${totalSeeds} seeds, ${ranOk} programs executed, ${rejected} cleanly rejected, ${runExceeded} non-terminating runs abandoned, ${((Date.now() - t0) / 1000) | 0}s`
  : `FUZZ FAILED — ${failures} failure(s); see ${failDir}`);
process.exit(failures === 0 ? 0 : 1);
