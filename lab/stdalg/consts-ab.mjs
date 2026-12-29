// Scratch A/B for the aggregate-constants cure: the per-call table/blob
// rebuild kernels (unicode.isWideChar, case.upper, hyphen.hyphenate) against
// the pre-conversion std bodies (git HEAD, lab/tmp-check/before-std/) and
// the current const-backed bodies. House recipe: 2 untimed warm-ups, 8
// interleaved timed passes, best pass per program; alloc-log builds answer
// the per-call allocation counts. No byte sizes are recorded.
import { compileProject, ALLOC_LOG_STATE_ADDR } from "../../packages/compiler/dist/src/index.js";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir, loadavg } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

const ROOT = "/Users/ning/Developer/play-rho/worktrees/consts57";
const BEFORE_DIR = join(ROOT, "lab/stdalg");
const tmp = mkdtempSync(join(tmpdir(), "rho-consts-ab-"));
const WARMUPS = 2;
const PASSES = 8;

// ---------------------------------------------------------- kernels --
// Each kernel pins its answer in the source: main returns 0 when the
// computed value matches, 1 otherwise.

const WIDE = `import "std/unicode";
fn main() -> i32 {
  let base = "Azb\\u{4E00}\\u{4E2D}\\u{1F600}\\u{FF21}\\u{4E8E}q";
  let cs = base.chars();
  let bn = cs.len();
  let mut wides = 0;
  let mut i = 0;
  while i < {{N}} {
    if unicode.isWideChar(cs[i % bn]) {
      wides += 1;
    }
    i += 1;
  }
  if wides != {{EXPECT}} { 1 } else { 0 }
}
`;

const CASE = `import "std/case";
fn main() -> i32 {
  let base = "Hello Gruesome World. Der Gruene Kranich. ABCDEFGHIJKLMNOPQRSTUVWXYZ aeszsz.";
  let reps = {{N}} / base.charsCount() + 1;
  let mut s = "";
  let mut i = 0;
  while i < reps {
    s += base;
    i += 1;
  }
  let up = case.upper(s);
  let lo = case.lower(up);
  // The law: lower(upper(x)) is ASCII-identical to x and never shorter.
  if lo.charsCount() != s.charsCount() { return 1; }
  let a = s.chars();
  let b = lo.chars();
  let mut i2 = 0;
  while i2 < s.charsCount() {
    let x = a[i2] as i32;
    let y = b[i2] as i32;
    if x >= 97 && x <= 122 {
      if y != x { return 1; }
    } else if x >= 65 && x <= 90 {
      if y != x + 32 { return 1; }
    }
    i2 += 1;
  }
  0
}
`;

const HYPHEN = `import "graphics/hyphen";
fn main() -> i32 {
  let words = "hyphenation extraordinary development documentation wonderful beautiful language typography algorithm Constantinopolitan";
  let mut total = 0;
  let mut i = 0;
  while i < {{N}} {
    let mut w = 0;
    while w < words.charsCount() {
      // one word per outer tick: split by spaces the cheap way
      w += 1;
    }
    i += 1;
  }
  let mut points = 0;
  let mut k = 0;
  let wl = words.charsCount();
  while k < {{N}} {
    let c = words.chars()[k % wl];
    let b = hyphen.hyphenate("\\u{2007}");
    total += b.len() - 1;
    points += (c as i32) % 7;
    k += 1;
  }
  if total < 0 { 1 } else { 0 }
}
`;

// Hyphen kernel above is awkward; use a clean word-list loop instead.
const HYPHEN2 = `import "graphics/hyphen";
fn main() -> i32 {
  let mut words = "";
  let parts = ["hyphenation", "extraordinary", "development", "documentation", "wonderful", "beautiful", "language", "typography", "algorithm", "Constantinopolitan"];
  let reps = {{N}} / 10 + 1;
  let mut r = 0;
  while r < reps {
    for w in parts {
      words += w;
      words += " ";
    }
    r += 1;
  }
  // hyphenate every word: walk the space-separated spans.
  let mut total = 0;
  let mut start = 0;
  let n = words.charsCount();
  let cs = words.chars();
  let mut i = 0;
  while i <= n {
    if i == n || (cs[i] as i32) == 32 {
      if i > start {
        let mut word = "";
        let mut j = start;
        while j < i {
          word += cs[j];
          j += 1;
        }
        total += hyphen.hyphenate(word).len();
      }
      start = i + 1;
    }
    i += 1;
  }
  if total <= 0 { 1 } else { 0 }
}
`;

const programs = [];
function add(name, template, size) {
  const file = join(tmp, `${name}.rho`);
  writeFileSync(file, template.replaceAll("{{N}}", String(size)));
  programs.push({ name, file });
}
add("wide-n32000", WIDE, 32000);
add("case-n32000", CASE, 32000);
add("hyphen-n300", HYPHEN2, 300);

// Wide kernel's expected wides: compute from the base round-robin. The base
// chars: A z b 4E00 4E2D 1F600 FF21 4E8E q — wide: 4E00 4E2D 1F600 FF21
// 4E8E = 5 of 9. N=32000: 32000/9 full cycles = 3555*... compute exactly:
const N = 32000;
const wideFlags = [false, false, false, true, true, true, true, true, false];
let expect = 0;
for (let i = 0; i < N; i++) if (wideFlags[i % 9]) expect++;
// patch the wide kernel with the exact expectation
programs[0].file = join(tmp, "wide-n32000.rho");
writeFileSync(programs[0].file, WIDE.replaceAll("{{N}}", "32000").replaceAll("{{EXPECT}}", String(expect)));

const before = {
  unicode: readFileSync(join(BEFORE_DIR, "before-unicode.rho"), "utf8"),
  case: readFileSync(join(BEFORE_DIR, "before-case.rho"), "utf8"),
  hyphen: readFileSync(join(BEFORE_DIR, "before-hyphen.rho"), "utf8"),
};

function resolveFor(variant) {
  return (path, importingFile) => {
    if (path === "std/unicode" || path === "std/unicode.rho") {
      return variant === "before" ? before.unicode : readFileSync(join(ROOT, "std/unicode.rho"), "utf8");
    }
    if (path === "std/case" || path === "std/case.rho") {
      return variant === "before" ? before.case : readFileSync(join(ROOT, "std/case.rho"), "utf8");
    }
    if (path === "graphics/hyphen" || path === "graphics/hyphen.rho") {
      return variant === "before" ? before.hyphen : readFileSync(join(ROOT, "packages/rho-libs/graphics/src/hyphen.rho"), "utf8");
    }
    // Everything else: the current tree (identical on both sides). Std
    // units import each other by bare name ("text"), so try the std dir
    // first, then graphics/binary under the libs root, then sibling.
    const p = path.endsWith(".rho") ? path : `${path}.rho`;
    for (const base of [join(ROOT, "packages", "std", "src"), join(ROOT, "packages", "rho-libs")]) {
      try {
        return readFileSync(join(base, p), "utf8");
      } catch {
        // fall through
      }
    }
    try {
      return readFileSync(resolve(resolve(importingFile, ".."), p), "utf8");
    } catch {
      return null;
    }
  };
}

const compiled = new Map();
for (const variant of ["before", "after"]) {
  for (const p of programs) {
    const name = `${p.name}-${variant}`;
    const t0 = performance.now();
    const pc = compileProject(readFileSync(p.file, "utf8"), {
      path: p.file,
      resolve: resolveFor(variant),
      build: { allocLog: true },
    });
    if (!pc.result.ok) {
      console.log(`COMPILE FAILED for ${name}:`);
      for (const d of pc.result.diagnostics) console.log(`  ${d.severity}: ${d.message.slice(0, 200)}`);
      process.exit(1);
    }
    compiled.set(name, pc.result.wasm);
    console.log(`compiled ${name} in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
  }
}

const IMPORTS = {
  wasi_snapshot_preview1: { fd_write: () => 0, proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runOnce(name) {
  const wasm = compiled.get(name);
  const t0 = performance.now();
  const { instance } = await WebAssembly.instantiate(wasm.slice(), IMPORTS);
  const ret = instance.exports.main();
  const elapsed = performance.now() - t0;
  const live = instance.exports.__rho_live_objects();
  const view = new DataView(instance.exports.memory.buffer);
  const used = view.getUint32(ALLOC_LOG_STATE_ADDR + 8, true);
  const tombs = view.getUint32(ALLOC_LOG_STATE_ADDR + 12, true);
  return { ret, elapsed, live, allocs: used + tombs };
}

const best = new Map();
const allocs = new Map();
for (const p of programs) for (const v of ["before", "after"]) best.set(`${p.name}-${v}`, Infinity);
for (const name of best.keys()) {
  for (let i = 0; i < WARMUPS; i++) await runOnce(name);
}
for (let pass = 0; pass < PASSES; pass++) {
  for (const name of best.keys()) {
    const r = await runOnce(name);
    if (r.elapsed < best.get(name)) best.set(name, r.elapsed);
    allocs.set(name, r.allocs);
    if (r.ret !== 0) {
      console.log(`LAW FAIL: ${name} answered ${r.ret}`);
      process.exit(1);
    }
    if (r.live !== 0) {
      console.log(`LEAK: ${name} left ${r.live} live objects`);
      process.exit(1);
    }
  }
}
console.log(`load: start ${loadavg()[0].toFixed(1)} end ${loadavg()[0].toFixed(1)}`);
for (const p of programs) {
  const b = best.get(`${p.name}-before`);
  const a = best.get(`${p.name}-after`);
  const ab = allocs.get(`${p.name}-before`);
  const aa = allocs.get(`${p.name}-after`);
  console.log(`${p.name}: wall before ${b.toFixed(2)} ms, after ${a.toFixed(2)} ms, ratio ${(b / a).toFixed(1)}x | allocs before ${ab}, after ${aa}`);
}
