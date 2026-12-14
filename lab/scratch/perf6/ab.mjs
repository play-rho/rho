// PERF6 A/B harness: static instruction/call counts + peak pages for the
// RC-elision audit cases. Static counts are load-independent; pages are
// deterministic (fresh instance, high-water memory after one main() call).
// Wall time is deliberately NOT measured here (loaded machine).
//
// Usage: node lab/scratch/perf6/ab.mjs <tag>   (writes results-perf6-<tag>.json)
import { compile, instantiateRho } from "../../../packages/compiler/dist/src/index.js";
import { readFileSync, writeFileSync } from "node:fs";
import { analyze } from "./count.mjs";

const PAGE = 65536;
const dir = new URL(".", import.meta.url).pathname;

const fileCase = (label, file) => ({ label, src: readFileSync(dir + file, "utf8") });

const cases = [
  fileCase("len-loop", "len.rho"),
  fileCase("eq-loop", "eq.rho"),
  fileCase("move-loop", "move.rho"),
  fileCase("carried-loop", "carried.rho"),
  fileCase("maplen-loop", "maplen.rho"),
  fileCase("fir", "../../kernels/fir.rho"),
  fileCase("fnv", "../../kernels/fnv.rho"),
  fileCase("mandel", "../../kernels/mandel.rho"),
  fileCase("luma", "../../kernels/luma.rho"),
  {
    label: "rcpage-str-read-50k",
    src: `fn main() -> i32 {
  let keep: Array[string] = array_new();
  let base = "abcdefghij";
  let mut i = 0;
  while i < 50000 {
    keep.push(base + "x");
    i += 1;
  }
  let mut total = 0;
  let mut r = 0;
  while r < 10 {
    let mut j = 0;
    while j < keep.len() {
      total += keep.get(j).len();
      j += 1;
    }
    r += 1;
  }
  return total;
}
`,
  },
  {
    label: "rcpage-eq-scan-50k",
    src: `fn main() -> i32 {
  let keep: Array[string] = array_new();
  let mut i = 0;
  while i < 50000 {
    keep.push("line " + "x");
    i += 1;
  }
  let want = "line x";
  let mut hits = 0;
  let mut j = 0;
  while j < keep.len() {
    if keep.get(j) == want {
      hits += 1;
    }
    j += 1;
  }
  return hits;
}
`,
  },
  {
    label: "rcpage-build-churn-50k",
    src: `fn main() -> i32 {
  let sink: Array[string] = array_new();
  let mut i = 0;
  while i < 50000 {
    let s = "payload-" + "x";
    sink.push(s);
    if sink.len() > 100 {
      sink.pop();
    }
    i += 1;
  }
  return sink.len();
}
`,
  },
];

const tag = process.argv[2] ?? "base";
const results = {};
console.log(`=== variant ${tag} ===`);
for (const c of cases) {
  const r = compile(c.src);
  if (!r.ok) {
    console.log(`${c.label}: COMPILE FAIL ${r.diagnostics[0]?.message ?? ""}`);
    results[c.label] = { error: "compile" };
    continue;
  }
  const funcs = analyze(r.wasm);
  const main = funcs.find((f) => f.name === "main") ?? { instrs: 0, calls: new Map() };
  const dup = main.calls.get("call rho_dup") ?? 0;
  const drop = main.calls.get("call rho_drop") ?? 0;
  const entry = {
    bytes: r.wasm.length,
    bodies: funcs.length,
    instrs: funcs.reduce((s, f) => s + f.instrs, 0),
    mainInstrs: main.instrs,
    mainDup: dup,
    mainDrop: drop,
    mainLenB: main.calls.get("call rho_str_len_b") ?? 0,
    mainLen: main.calls.get("call rho_str_len") ?? 0,
    mainEqB: main.calls.get("call rho_str_eq_borrow") ?? 0,
    mainEq: main.calls.get("call rho_str_eq") ?? 0,
    mainPushB: main.calls.get("call rho_array_push_b") ?? 0,
    mainPush: main.calls.get("call rho_array_push") ?? 0,
  };
  // Peak pages: fresh instance, one main() call, high-water buffer size.
  try {
    const inst = await instantiateRho(r.wasm.slice(), () => {});
    const before = inst.exports.memory.buffer.byteLength;
    const ret = inst.exports.main();
    const after = inst.exports.memory.buffer.byteLength;
    const live = inst.exports.__rho_live_objects();
    entry.pages = Math.round((after - before) / PAGE);
    entry.ret = String(ret);
    entry.live = Number(live);
  } catch (e) {
    entry.run = "ERR " + String(e).slice(0, 60);
  }
  results[c.label] = entry;
  console.log(
    `${c.label}: ${entry.instrs} instrs (main ${entry.mainInstrs}, dup ${entry.mainDup}, drop ${entry.mainDrop}, lenB ${entry.mainLenB}, eqB ${entry.mainEqB}, pushB ${entry.mainPushB})` +
      (entry.pages !== undefined ? `  pages +${entry.pages} live ${entry.live}` : `  ${entry.run ?? ""}`),
  );
}
writeFileSync(dir + `results-perf6-${tag}.json`, JSON.stringify(results, null, 1) + "\n");
console.log(`saved ${dir}results-perf6-${tag}.json`);
