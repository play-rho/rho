/**
 * The soak-leg memory probe: compile the stack-safety pins' exact sources
 * at a parameterized size so the compile-time memory wall can be measured
 * and profiled one run at a time under the memory-bounded runner.
 *
 *   node --max-old-space-size=8192 lab/soakmem-probe.mjs match-loop 20000
 *   node --heap-prof --max-old-space-size=8192 lab/soakmem-probe.mjs match-loop 8000
 *
 * Sources (kept byte-identical to packages/compiler/test/stack-safety.test.ts):
 *   match-loop   the 20000-arm match inside a counting loop (the bounds
 *                elision pin's source, `loopMatchSource`)
 *   match-build  the 20000-arm match inside a build-law loop (the interval
 *                path's source)
 *   dead-code    the 20000-arm match in a never-called helper
 *
 * The probe prints one JSON line: the arm count, the compile verdict, the
 * compile wall, the process RSS sampled during the compile, and the pass
 * remarks the pipeline recorded (which treatment each function took).
 */
import { compile } from "../packages/compiler/dist/src/index.js";
import { penvAncestryFallbacks } from "../packages/compiler/dist/src/oir/form.js";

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

function buildLawMatchSource(arms) {
  let src = `fn main() -> i32 {
  let n = 100;
  let mut a: Array[i32] = Array.new();
  let mut i2 = 0;
  while i2 < n {
    a.push(i2);
    i2 += 1;
  }
  let mut t = 0;
  let x = 0;
  let mut i = 0;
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

function deadCodeSource(arms) {
  let deep = `fn deep(a: Array[i32], i: i32) -> i32 {
  match i {
`;
  for (let k = 0; k < arms; k++) deep += `    ${k} => a.get(i),\n`;
  deep += `    _ => 0,
  }
}
`;
  return (
    deep +
    `
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(7);
        a.get(0)
      }
      `
  );
}

const SOURCES = {
  "match-loop": loopMatchSource,
  "match-build": buildLawMatchSource,
  "dead-code": deadCodeSource,
};

const kind = process.argv[2] ?? "match-loop";
const arms = Number(process.argv[3] ?? 20000);
const make = SOURCES[kind];
if (make === undefined) {
  console.error(`unknown source kind ${kind}; expected one of ${Object.keys(SOURCES).join(", ")}`);
  process.exit(2);
}

const src = make(arms);
let peakRss = 0;
const sampler = setInterval(() => {
  const rss = process.memoryUsage.rss();
  if (rss > peakRss) peakRss = rss;
}, 20);

const t0 = performance.now();
const result = compile(src);
const wallMs = performance.now() - t0;
clearInterval(sampler);

if (!result.ok) {
  console.log(JSON.stringify({ kind, arms, ok: false, wallMs: Math.round(wallMs), peakRssMib: Math.round(peakRss / 1048576), diagnostics: result.diagnostics.map((d) => `${d.severity}: ${d.message}`) }));
  process.exit(1);
}
console.log(
  JSON.stringify({
    kind,
    arms,
    ok: true,
    wallMs: Math.round(wallMs),
    peakRssMib: Math.round(peakRss / 1048576),
    heapUsedMib: Math.round(process.memoryUsage().heapUsed / 1048576),
    penvFallbacks: penvAncestryFallbacks(),
  }),
);
