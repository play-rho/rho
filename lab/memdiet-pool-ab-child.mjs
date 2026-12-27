// One fresh child per (side, fixture): compile + instantiate + run, print
// the measurement row as JSON. Spawned by lab/memdiet-pool-ab.mjs.
//
// Usage: node lab/memdiet-pool-ab-child.mjs <distDir> <fixtureName> [sourceFile]
//   distDir: the compiler dist whose src/index.js compiles (the A/B side)
//   fixtureName: see the FIXTURES map below, or any name when sourceFile is
//     given (the file's content compiles instead — the control program)
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const distDir = path.resolve(process.argv[2]);
const fixture = process.argv[3];
const sourceFile = process.argv[4];

function loopMatchSource(arms) {
  let src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(7);
  let mut t = 0;
  let x = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    t += match x {
`;
  for (let k = 0; k < arms; k++) {
    src += `      ${k} => ${k % 100 === 0 ? "a.get(i)" : "t"},\n`;
  }
  src += `      _ => 0,
    };
    i += 1;
  }
  t
}
`;
  return src;
}

function matchOverIndex(arms, walks = 40) {
  let src = `fn main() -> i32 {
  let xs = Array.new(${arms}, fn(i) => i * 3);
  let mut acc = 0;
  let mut i = 0;
  while i < ${walks} {
    acc += match xs[i] {
`;
  for (let k = 0; k < arms; k++) src += `      ${k} => ${k} - 7,\n`;
  src += `      _ => 0 - 1,
    };
    i += 1;
  }
  println(acc);
  acc
}
`;
  return src;
}

function literalArray(n) {
  const elems = Array.from({ length: n }, (_, i) => i % 97);
  return `fn main() -> i32 {
  let a = [${elems.join(", ")}];
  let mut s = 0;
  for v in a { s += v; }
  return s;
}
`;
}

const FIXTURES = {
  "match-5000": () => `fn main() -> i32 {
  let mut n = 0;
  for i in 0..3 { n = i; }
  match n {
${Array.from({ length: 5000 }, (_, k) => `    ${k} => ${k} * 2,`).join("\n")}
    _ => -1,
  }
}`,
  "loopmatch-3000": () => loopMatchSource(3000),
  "scale-2500": () => matchOverIndex(2500),
  "literal-20000": () => literalArray(20000),
  "literal-30000": () => literalArray(30000),
  // The landing sizes: widths whose pre-pool instantiate stays inside a
  // 2048 MiB budget, so the growth CURVE is measured on both sides even
  // where the suite-width fixtures breach it (their before-side children
  // are the fast suite's own observed behavior: killed at the budget).
  "chain-1000": () => `fn main() -> i32 {
  let mut n = 0;
  for i in 0..3 { n = i; }
  match n {
${Array.from({ length: 1000 }, (_, k) => `    ${k} => ${k} * 2,`).join("\n")}
    _ => -1,
  }
}`,
  "chain-1500": () => `fn main() -> i32 {
  let mut n = 0;
  for i in 0..3 { n = i; }
  match n {
${Array.from({ length: 1500 }, (_, k) => `    ${k} => ${k} * 2,`).join("\n")}
    _ => -1,
  }
}`,
  "literal-2000": () => literalArray(2000),
  "literal-4000": () => literalArray(4000),
};

const build = sourceFile !== undefined
  ? () => fs.readFileSync(sourceFile, "utf8")
  : FIXTURES[fixture];
if (build === undefined) {
  console.error(`unknown fixture ${fixture}`);
  process.exit(2);
}

const { compile, instantiateRho } = await import(`${distDir}/src/index.js`);

const t0 = performance.now();
const result = compile(build());
const compileMs = performance.now() - t0;
if (!result.ok) {
  console.log(JSON.stringify({ fixture, ok: false, diagnostics: result.diagnostics.map((d) => d.message) }));
  process.exit(0);
}
const wasm = result.wasm;
const sha = crypto.createHash("sha256").update(wasm).digest("hex").slice(0, 16);
const rcOk = result.rcVerify?.ok === true;
let instantiateMs = null;
let mainMs = null;
let mainRet = null;
let instantiateError = null;
const t1 = performance.now();
try {
  const instance = await instantiateRho(wasm.slice(), () => {});
  instantiateMs = performance.now() - t1;
  const t2 = performance.now();
  mainRet = instance.exports["main"]();
  mainMs = performance.now() - t2;
  const live = instance.exports["__rho_live_objects"]();
  console.log(JSON.stringify({
    fixture, ok: true, compileMs: Math.round(compileMs), wasmBytes: wasm.length, sha, rcOk,
    instantiateMs: Math.round(instantiateMs), mainMs: Math.round(mainMs), mainRet, live,
  }));
} catch (e) {
  instantiateError = String(e?.message ?? e).slice(0, 120);
  console.log(JSON.stringify({
    fixture, ok: true, compileMs: Math.round(compileMs), wasmBytes: wasm.length, sha, rcOk,
    instantiateMs: Math.round(performance.now() - t1), mainMs: null, mainRet: null,
    instantiateError,
  }));
}
const ru = process.resourceUsage();
console.log(JSON.stringify({ fixture, maxRssMib: Math.round(ru.maxRSS / 1024) }));
