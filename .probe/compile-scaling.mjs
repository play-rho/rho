// PART B: compile-time scaling on ~2000-line synthetic programs.
// Wall clock is noisy (shared machine), so each shape is compiled 5 times and
// we compare shapes relative to each other rather than absolute times.
import { parse, check, compile, format } from "../packages/compiler/dist/src/index.js";
import { performance } from "node:perf_hooks";

function manyFunctions(nFns) {
  const parts = [];
  for (let i = 0; i < nFns; i++) {
    parts.push(`fn compute_${i}(a: i32, b: i32) -> i32 {
  let x = a * ${i + 1} + b;
  let y = x % 1000;
  let mut acc = 0;
  for j in 0..y {
    if j % 3 == 0 {
      acc += j;
    } else if j % 3 == 1 {
      acc -= j / 2;
    } else {
      acc += j * 2;
    }
  }
  return acc + x - y;
}`);
  }
  const calls = Array.from({ length: nFns }, (_, i) => `  total += compute_${i}(i, ${i});`).join("\n");
  parts.push(`fn main() -> i32 {
  let mut total = 0;
  for i in 0..${nFns} {
${calls}
  }
  return total;
}`);
  return parts.join("\n\n");
}

function bigMatch(nArms) {
  const arms = Array.from({ length: nArms }, (_, i) => `    ${i} => { return ${i} * 3; }`).join("\n");
  return `fn classify(x: i32) -> i32 {
  match x {
${arms}
    _ => { return -1; }
  }
}
fn main() -> i32 { return classify(7); }`;
}

function genericHeavy(nInstances) {
  const parts = [`struct Box[T] { v: T }`, `impl Box[T] { fn get(self) -> T { return self.v; } }`];
  const calls = [];
  for (let i = 0; i < nInstances; i++) {
    parts.push(`fn wrap_${i}(x: i32) -> i32 {
  let b = Box[i32] { v: x + ${i} };
  let s = "v=${i}";
  return b.get() + s.len();
}`);
    calls.push(`  total += wrap_${i}(i);`);
  }
  parts.push(`fn main() -> i32 {
  let mut total = 0;
  for i in 0..${nInstances} {
${calls.join("\n")}
  }
  return total;
}`);
  return parts.join("\n\n");
}

function stringHeavy(nLines) {
  const parts = [];
  for (let i = 0; i < nLines; i++) {
    // \${...} stays a rho interpolation inside the emitted program.
    parts.push(`fn greet_${i}(name: string) -> string {
  let n = name.len() + ${i};
  let line = "hello " + name + "!" + "x=" + "hey there \${n}";
  return line + line;
}`);
  }
  parts.push(`fn main() -> i32 { return greet_0("a").len(); }`);
  return parts.join("\n\n");
}

async function measure(name, text) {
  const lines = text.split("\n").length;
  // warm-up
  compile(text);
  const times = { parse: [], check: [], compile: [], format: [] };
  for (let round = 0; round < 5; round++) {
    let t = performance.now();
    parse(text);
    times.parse.push(performance.now() - t);
    t = performance.now();
    check(text);
    times.check.push(performance.now() - t);
    t = performance.now();
    const c = compile(text);
    times.compile.push(performance.now() - t);
    t = performance.now();
    format(text);
    times.format.push(performance.now() - t);
    if (!c.ok) throw new Error(name + " failed to compile: " + c.diagnostics[0]?.message);
  }
  const min = (a) => Math.min(...a).toFixed(1);
  const med = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)].toFixed(1);
  console.log(
    name.padEnd(28),
    `lines=${String(lines).padStart(5)}`,
    `parse min/med ${min(times.parse)}/${med(times.parse)} ms |`,
    `check ${min(times.check)}/${med(times.check)} ms |`,
    `compile ${min(times.compile)}/${med(times.compile)} ms |`,
    `format ${min(times.format)}/${med(times.format)} ms`,
  );
}

await measure("many-functions(150)", manyFunctions(150));
await measure("many-functions(600)", manyFunctions(600));
await measure("big-match(500 arms)", bigMatch(500));
await measure("big-match(400 arms)", bigMatch(400));
await measure("generic-heavy(400)", genericHeavy(400));
await measure("string-heavy(400)", stringHeavy(400));
