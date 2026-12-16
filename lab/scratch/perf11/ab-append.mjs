// PERF11 lane — same-process interleaved A/B for the scalar-append lever.
// Base dist (master snapshot) vs lane dist (rho_str_concat_char family).
// Alternating rounds, per-side median; checksums asserted equal before timing.
// Machine CONTENDED (parallel lanes compiling): provisional numbers only.
import fs from "node:fs";

const BASE = process.argv[2] ?? "/private/tmp/rho-lane-perfsurvey/lab/scratch/perf11/dist-base/src/index.js";
const LANE = process.argv[3] ?? "/private/tmp/rho-lane-perfsurvey/packages/compiler/dist/src/index.js";

const PROGRAMS = {
  // text::substring/reverse/replaceAll shape: char-per-append over a decoded
  // ASCII string (2,000,000 appends).
  charLoop: `
fn main() -> i32 {
  let src = "The quick brown fox jumps over the lazy dog and keeps running around the block.";
  let cs = src.chars();
  let rep = 40000;
  let mut s = "";
  let mut r = 0;
  while r < rep {
    let mut i = 0;
    while i < cs.len() {
      s += "\${cs[i]}";
      i += 1;
    }
    r += 1;
  }
  s.len()
}
`,
  // bigint::toDecimalString/pad9 shape: i32 digit-per-append (500,000 digits).
  digitLoop: `
fn main() -> i32 {
  let mut s = "";
  let mut i = 0;
  while i < 500000 {
    s += "\${i % 10}";
    i += 1;
  }
  s.len()
}
`,
  // hex/base64 encoder shape: lookup-table char-per-append (1,000,000 nibbles).
  nibbleLoop: `
fn digits(v: i32) -> char {
  let table = "0123456789abcdef";
  let cs = table.chars();
  cs[v]
}

fn main() -> i32 {
  let mut s = "";
  let mut i = 0;
  while i < 500000 {
    s += "\${digits(i % 16)}";
    i += 1;
  }
  s.len()
}
`,
  // latin1Decode shape: byte-per-append from a Bytes buffer (500,000 bytes).
  byteLoop: `
fn main() -> i32 {
  let mut b = Bytes.new(500000);
  let mut i = 0;
  while i < 500000 {
    b.push((i % 256) as i32 as byte);
    i += 1;
  }
  let mut s = "";
  let mut i2 = 0;
  while i2 < 500000 {
    s += "\${b[i2] as byte as char}";
    i2 += 1;
  }
  s.len()
}
`,
  // A large accumulator (the replaceAll-on-a-big-document shape): exercises
  // the in-place path across capacity doublings (8 MB of appends).
  bigAccumulator: `
fn main() -> i32 {
  let mut s = "";
  let mut i = 0;
  while i < 262144 {
    s += "\${(i % 97)}";
    s += "\${(i % 89)}";
    s += "\${(i % 83)}";
    i += 1;
  }
  s.len()
}
`,
};

const ROUND_MS = 900; // target wall per round, both sides
const ROUNDS = 15;

async function compileAll(distUrl) {
  const m = await import(distUrl);
  const out = {};
  for (const [name, src] of Object.entries(PROGRAMS)) {
    const r = m.compile(src);
    if (!r.ok) throw new Error(`${name}: ${r.diagnostics.map((d) => d.message).join(" | ")}`);
    let text = "";
    const inst = await m.instantiateRho(r.wasm.slice(), (s) => (text += s));
    out[name] = { inst, run: inst.exports.main, size: r.wasm.length };
  }
  return out;
}

const timeRun = (run) => {
  const t0 = process.hrtime.bigint();
  const ret = run();
  const t1 = process.hrtime.bigint();
  return { ms: Number(t1 - t0) / 1e6, ret };
};

(async () => {
  const base = await compileAll(BASE);
  const lane = await compileAll(LANE);
  const os = await import("node:os");
  const loadLine = os.loadavg().map((v) => v.toFixed(2)).join(" ");
  const results = {};
  for (const name of Object.keys(PROGRAMS)) {
    const b = base[name];
    const l = lane[name];
    if (b.run() !== l.run()) throw new Error(`${name}: checksum drift base=${b.run()} lane=${l.run()}`);
    const samples = { base: [], lane: [] };
    for (let round = 0; round < ROUNDS; round++) {
      // warm + timed, alternating sides
      let warm = timeRun(b.run);
      if (warm.ms < ROUND_MS / 3) {
        // repeat to a measurable window: run k times per round
        const k = Math.max(1, Math.ceil(ROUND_MS / warm.ms));
        const t0 = process.hrtime.bigint();
        for (let i = 0; i < k; i++) b.run();
        const t1 = process.hrtime.bigint();
        samples.base.push(Number(t1 - t0) / 1e6 / k);
        const t2 = process.hrtime.bigint();
        for (let i = 0; i < k; i++) l.run();
        const t3 = process.hrtime.bigint();
        samples.lane.push(Number(t3 - t2) / 1e6 / k);
      } else {
        samples.base.push(timeRun(b.run).ms);
        samples.lane.push(timeRun(l.run).ms);
      }
    }
    const median = (arr) => {
      const s = [...arr].sort((x, y) => x - y);
      return s[Math.floor(s.length / 2)];
    };
    const mb = median(samples.base);
    const ml = median(samples.lane);
    results[name] = {
      base_ms: Number(mb.toFixed(4)),
      lane_ms: Number(ml.toFixed(4)),
      lane_over_base: Number((ml / mb).toFixed(4)),
      base_rounds: samples.base.length,
      wasm_base: b.size,
      wasm_lane: l.size,
    };
    console.log(name, JSON.stringify(results[name]));
  }
  const record = {
    date: new Date().toISOString().slice(0, 10),
    lane: "lane-perfsurvey",
    lever: "scalar-append (rho_str_concat_char/_i32/_byte/_i64 + lowering intercept)",
    method: "same-process interleaved A/B (alternating rounds, per-side median of 15), V8 in-process via WebAssembly.instantiate; checksums asserted equal base vs lane before timing. Machine CONTENDED (parallel lanes compiling): provisional, quiet re-take owed.",
    loadavg_1min: loadLine,
    results,
  };
  fs.writeFileSync(
    "/private/tmp/rho-lane-perfsurvey/lab/scratch/perf11/ab-append-results.json",
    JSON.stringify(record, null, 2),
  );
  console.log("recorded lab/scratch/perf11/ab-append-results.json");
})();
