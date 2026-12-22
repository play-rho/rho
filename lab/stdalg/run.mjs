#!/usr/bin/env node
/**
 * The std-algorithms census measurements (lane-stdalg): three growth-curve
 * kernels over std hot paths, each generated per size from one template and
 * compiled by the built compiler.
 *
 *  - jsort  — std/json parse of 16 objects x M members whose keys arrive in
 *             REVERSE order (insertion sort's worst case) at M in
 *             64..2048, walked back through the public access API with an
 *             in-code strict-ascending law check. Compiled TWICE per size:
 *             the "before" body resolves std/json to the pre-fix snapshot
 *             (lab/stdalg/before-json.rho), the "after" body to the current
 *             std/json.rho — the A/B. The per-size checksums must agree
 *             before anything records.
 *  - wide   — unicode.isWideChar per character at N in 500..32000 beside
 *             unicode.columnWidth over the same N characters (the
 *             once-per-call ceiling). The census EXAMINED AND KEPT this
 *             site: the per-call wide-table rebuild is language-bound
 *             (no aggregate consts or module state), and the numbers
 *             document the constant the compiler lever would delete.
 *  - inisec — ini/ini parse of S sections at S in 100..1600, compiled
 *             TWICE per size: the "before" body resolves ini to the
 *             pre-fix snapshot (lab/stdalg/before-ini.rho, findSection's
 *             O(S^2) per-header linear walk), the "after" body to the
 *             current tree — the plan's Map section index built at parse
 *             time. The per-size section counts must
 *             agree before anything records.
 *
 * Method (the house recipe, lab/notes/wall-measurement-recipe.md): 2
 * untimed warm-ups, then 8 interleaved timed passes (each pass runs every
 * program once, so the variants share the machine's load profile per
 * pass); the recorded wall is the best pass per program; the timed unit is
 * instantiate + main. Byte/page/live columns are exact and
 * load-independent; live == 0 is the leak law and a nonzero sentinel
 * answer fails the run before anything records.
 *
 * Usage: pnpm build && node lab/stdalg/run.mjs [--out lab/results/stdalg.json]
 */

import { compileProject } from "../../packages/compiler/dist/src/index.js";
import { diskResolver } from "../../tools/import-resolver.mjs";
import { libRoot, repoDependencyTable, STD_ROOT } from "../../tools/package-catalog.mjs";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(DIR, "..", "..");
const WARMUPS = 2;
const PASSES = 8;

function loadAvg() {
  return loadavg()[0].toFixed(2);
}

// ------------------------------------------------------------ templates --

const JSORT = `// stdalg jsort kernel: std/json parse of 16 objects x {{M}} members whose
// keys arrive in reverse order — the insertion sort's worst case — then a
// walk through the public access API that holds every object's member list
// to the strict-ascending law and folds a checksum. The answer is 0 on any
// law break; the runner gates on a nonzero answer agreed across the
// before/after variants before anything records.
import "std/json";

// The member key at rank r: "k" plus seven descending digits, so building
// ranks 0..M-1 in order emits the object's keys in REVERSE lexicographic
// order.
fn rankKey(r: i32) -> string {
  let id = 9999999 - r;
  let mut s = "k";
  let mut d = 1000000;
  while d >= 1 {
    s += "\${(0x30 + (id / d) % 10) as byte as char}";
    d = d / 10;
  }
  s
}

fn buildDoc(objects: i32, members: i32) -> string {
  let mut doc = "{";
  let mut o = 0;
  while o < objects {
    if o > 0 {
      doc += ",";
    }
    doc += "\\"o\${o}\\":{";
    let mut m = 0;
    let mut state: i64 = 12345 + o * 7919 + members;
    while m < members {
      if m > 0 {
        doc += ",";
      }
      state = (state * 1664525 + 1013904223) % 1000003;
      doc += "\\"\${rankKey(m)}\\":\${state}";
      m += 1;
    }
    doc += "}";
    o += 1;
  }
  doc += "}";
  doc
}

fn main() -> i32 {
  let doc = buildDoc(16, {{M}});
  let mut bad = 0;
  let mut sum: i64 = 0;
  match json.parse(doc.intoBytes()) {
    Result.Err(e) => {
      bad = 1;
      sum += e.pos as i64;
    },
    Result.Ok(v) => {
      let rootN = json.memberCount(v);
      let mut oi = 0;
      while oi < rootN {
        let m = json.memberAt(v, oi).unwrapOr(json.member("x", json.Json.Null));
        let mc = json.memberCount(m.val);
        sum += mc as i64;
        let mut prev = Bytes.new();
        let mut mi = 0;
        while mi < mc {
          let mm = json.memberAt(m.val, mi).unwrapOr(json.member("x", json.Json.Null));
          if json.bytesCompare(prev, mm.key) >= 0 {
            bad = 1;
          }
          for c in mm.key {
            sum += c as i64;
          }
          match json.asInt(mm.val) {
            Option.Some(n) => { sum += n; }
            Option.None => { bad = 1; }
          }
          prev = mm.key;
          mi += 1;
        }
        oi += 1;
      }
      sum += rootN as i64;
    },
  }
  if bad == 1 {
    0 - 1
  } else {
    (sum % 2147483647) as i32
  }
}
`;

const WIDE = `// stdalg wide kernel: unicode.isWideChar asked once per character over
// {{N}} characters drawn round-robin from a mixed base (ASCII, CJK, emoji,
// fullwidth). The per-call wide-table rebuild is the cost under measurement.
import "std/unicode";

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
  wides
}
`;

const WIDEONCE = `// stdalg wide-once kernel: the same {{N}} characters measured by one
// unicode.columnWidth call — the table builds once per CALL, so this is
// the in-language ceiling the per-character site cannot reach without
// module-level state.
import "std/text";
import "std/unicode";

fn main() -> i32 {
  let base = "Azb\\u{4E00}\\u{4E2D}\\u{1F600}\\u{FF21}\\u{4E8E}q";
  let bn = base.charsCount();
  let reps = {{N}} / bn + 1;
  let s = text.repeat(base, reps);
  let n = s.charsCount();
  // Walk the same round-robin prefix length as the per-character kernel.
  let head = if n > {{N}} {
    text.substring(s, 0, {{N}})
  } else {
    s
  };
  unicode.columnWidth(head)
}
`;

const INISEC = `// stdalg inisec kernel: ini/ini parse of {{S}} sections (two keys each).
// The answer is the parsed section count; any other answer fails the run.
// The before side of the A/B carries findSection's per-header linear
// walk (O(S^2) per file); the after side answers through the plan's
// section index, so the per-header cost stays flat in S.
import "ini/ini";

fn buildDoc(sections: i32) -> string {
  let mut doc = "";
  let mut s = 0;
  while s < sections {
    doc += "[s\${s}]\\na=1\\nb=2\\n";
    s += 1;
  }
  doc
}

fn main() -> i32 {
  let doc = buildDoc({{S}});
  match ini.parse(doc.intoBytes()) {
    Result.Err(e) => {
      0 - 1 - e.line
    },
    Result.Ok(p) => p.secNameStart.len(),
  }
}
`;

// ------------------------------------------------------------- programs --

const JSORT_SIZES = [64, 128, 256, 512, 1024, 2048];
const WIDE_SIZES = [500, 2000, 8000, 32000];
const INISEC_SIZES = [100, 200, 400, 800, 1600];

const tmp = mkdtempSync(join(tmpdir(), "rho-stdalg-"));
const programs = [];
function addProgram(name, template, placeholder, size, variant) {
  const file = join(tmp, `${name.replace(/[^a-z0-9]+/gi, "-")}.rho`);
  writeFileSync(file, template.replaceAll(placeholder, String(size)));
  programs.push({ name, file, size, variant });
}
for (const m of JSORT_SIZES) {
  addProgram(`jsort-before-m${m}`, JSORT, "{{M}}", m, "before");
  addProgram(`jsort-after-m${m}`, JSORT, "{{M}}", m, "after");
}
for (const n of WIDE_SIZES) {
  addProgram(`wide-perchar-n${n}`, WIDE, "{{N}}", n, "current");
  addProgram(`wide-once-n${n}`, WIDEONCE, "{{N}}", n, "current");
}
for (const s of INISEC_SIZES) {
  addProgram(`inisec-before-s${s}`, INISEC, "{{S}}", s, "before");
  addProgram(`inisec-after-s${s}`, INISEC, "{{S}}", s, "after");
}

// The before worlds, on disk where the disk resolver reads them: the
// pre-fix bodies are snapshots (before-json.rho, before-ini.rho), and the
// before-json snapshot is the pre-split monofile — its own sibling imports
// ("text.rho", "bytesio.rho") name files the splits retired, so its std
// world is the three pre-split files verbatim (before-siblings/). Every
// other unit — both sides — comes from the one current tree (the ini
// before-side's std rides the repo's std/ root; the current tree carries
// the fix's twin spelling nowhere, so the A/B measures exactly the
// snapshot's body against the current one).
const beforeStdDir = join(tmp, "before-std");
mkdirSync(beforeStdDir);
copyFileSync(join(DIR, "before-json.rho"), join(beforeStdDir, "json.rho"));
copyFileSync(join(DIR, "before-siblings", "text.rho"), join(beforeStdDir, "text.rho"));
copyFileSync(join(DIR, "before-siblings", "bytesio.rho"), join(beforeStdDir, "bytesio.rho"));
const beforeIniDir = join(tmp, "before-ini-pkg");
mkdirSync(beforeIniDir);
copyFileSync(join(DIR, "before-ini.rho"), join(beforeIniDir, "ini.rho"));

/**
 * One program's compile scopes: the current tree for the after side (the
 * repo's whole dependency table), and for the before side the family's
 * snapshot world — the json kernels get the pre-split std (the snapshot
 * monofile plus its text.rho/bytesio.rho siblings, the whole world it was
 * written against), the ini kernels get the current std root (the
 * snapshot imports std/bytesio and std/hex, both flat files unchanged in
 * kind) with ini routed to the pre-fix snapshot package.
 */
function scopesFor(program) {
  if (program.variant !== "before") return [{ dir: tmp, dependencies: repoDependencyTable() }];
  if (program.name.startsWith("jsort-")) {
    return [{ dir: tmp, dependencies: [{ name: "std", root: beforeStdDir, builtin: true }] }];
  }
  return [
    {
      dir: tmp,
      dependencies: [
        { name: "std", root: STD_ROOT, builtin: true },
        { name: "ini", root: beforeIniDir },
      ],
    },
  ];
}
function readOrNull(p) {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
}
// The compile rides the repo's own disk resolver over real scope roots —
// the A/B picks the std/ini world per variant (the before world's std is
// the three pre-split files the snapshot imports; the current tree's is
// the repo's whole dependency table), the same candidate law every host
// runs, no hand-rolled shadow of it to drift.
const resolve = diskResolver();
const compiled = new Map();
for (const p of programs) {
  const pc = compileProject(readFileSync(p.file, "utf8"), {
    path: p.file,
    scopes: scopesFor(p),
    resolve,
  });
  if (!pc.result.ok) {
    console.log(`COMPILE FAILED for ${p.name}:`);
    for (const d of pc.result.diagnostics) console.log(`  ${d.severity}: ${d.message}`);
    process.exit(1);
  }
  compiled.set(p.name, { wasm: pc.result.wasm, bytes: pc.result.wasm.length });
}

const IMPORTS = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runOnce(name) {
  const { wasm } = compiled.get(name);
  const t0 = performance.now();
  const { instance } = await WebAssembly.instantiate(wasm.slice(), IMPORTS);
  const initialPages = instance.exports.memory.buffer.byteLength / 65536;
  const ret = instance.exports.main();
  const elapsed = performance.now() - t0;
  const peakPages = instance.exports.memory.buffer.byteLength / 65536;
  const live = instance.exports.__rho_live_objects();
  return { ret, elapsed, initialPages, peakPages, live };
}

// Warm-ups (untimed), then the interleaved passes; best-of per program.
const best = new Map(programs.map((p) => [p.name, Infinity]));
const readings = new Map();
const loadAtGate = loadAvg();
for (const p of programs) {
  for (let i = 0; i < WARMUPS; i++) {
    readings.set(p.name, await runOnce(p.name));
  }
}
for (let pass = 0; pass < PASSES; pass++) {
  for (const p of programs) {
    const r = await runOnce(p.name);
    if (r.elapsed < best.get(p.name)) best.set(p.name, r.elapsed);
    readings.set(p.name, r);
  }
}
const loadAtEnd = loadAvg();

// The law gates: every program answers a nonzero sentinel-free value with
// live == 0, and the A/B pair agrees per size before anything records.
for (const p of programs) {
  const r = readings.get(p.name);
  if (r.ret === -1 || r.ret === -2) {
    console.log(`LAW FAIL: ${p.name} answered the failure sentinel ${r.ret}`);
    process.exit(1);
  }
  if (r.live !== 0) {
    console.log(`LEAK: ${p.name} left ${r.live} live objects`);
    process.exit(1);
  }
}
for (const m of JSORT_SIZES) {
  const b = readings.get(`jsort-before-m${m}`).ret;
  const a = readings.get(`jsort-after-m${m}`).ret;
  if (b !== a) {
    console.log(`CHECKSUM MISMATCH at m=${m} — the before/after bodies disagree: ${b} vs ${a}`);
    process.exit(1);
  }
}
for (const s of INISEC_SIZES) {
  const b = readings.get(`inisec-before-s${s}`).ret;
  const a = readings.get(`inisec-after-s${s}`).ret;
  if (b !== s || a !== s) {
    console.log(`COUNT FAIL: inisec-s${s} answered before ${b} / after ${a}, expected ${s}`);
    process.exit(1);
  }
}

// ------------------------------------------------------------ the record --

const kernel = (family) =>
  programs
    .filter((p) => p.name.startsWith(family))
    .map((p) => ({
      name: p.name,
      size: p.size,
      variant: p.variant,
      bestMs: Number(best.get(p.name).toFixed(3)),
      moduleBytes: compiled.get(p.name).bytes,
      initialPages: readings.get(p.name).initialPages,
      peakPages: readings.get(p.name).peakPages,
      live: readings.get(p.name).live,
      checksum: readings.get(p.name).ret,
    }));

const jsortRows = JSORT_SIZES.map((m) => {
  const b = best.get(`jsort-before-m${m}`);
  const a = best.get(`jsort-after-m${m}`);
  return {
    members: m,
    beforeMs: Number(b.toFixed(3)),
    afterMs: Number(a.toFixed(3)),
    afterOverBefore: Number((a / b).toFixed(4)),
    beforeSlope: null,
    afterSlope: null,
  };
});
for (let i = 1; i < jsortRows.length; i++) {
  jsortRows[i].beforeSlope = Number((jsortRows[i].beforeMs / jsortRows[i - 1].beforeMs).toFixed(3));
  jsortRows[i].afterSlope = Number((jsortRows[i].afterMs / jsortRows[i - 1].afterMs).toFixed(3));
}
const wideRows = WIDE_SIZES.map((n) => ({
  chars: n,
  perCharMs: Number(best.get(`wide-perchar-n${n}`).toFixed(3)),
  onceMs: Number(best.get(`wide-once-n${n}`).toFixed(3)),
  perCharOverOnce: Number((best.get(`wide-perchar-n${n}`) / best.get(`wide-once-n${n}`)).toFixed(1)),
  perCharSlope:
    n === WIDE_SIZES[0]
      ? null
      : Number(
          (best.get(`wide-perchar-n${n}`) / best.get(`wide-perchar-n${WIDE_SIZES[WIDE_SIZES.indexOf(n) - 1]}`)).toFixed(3),
        ),
}));
const iniRows = INISEC_SIZES.map((s, i) => {
  const beforeMs = best.get(`inisec-before-s${s}`);
  const afterMs = best.get(`inisec-after-s${s}`);
  return {
    sections: s,
    beforeMs: Number(beforeMs.toFixed(3)),
    afterMs: Number(afterMs.toFixed(3)),
    afterOverBefore: Number((afterMs / beforeMs).toFixed(3)),
    slopeBefore:
      i === 0
        ? null
        : Number((beforeMs / best.get(`inisec-before-s${INISEC_SIZES[i - 1]}`)).toFixed(3)),
    slopeAfter:
      i === 0
        ? null
        : Number((afterMs / best.get(`inisec-after-s${INISEC_SIZES[i - 1]}`)).toFixed(3)),
  };
});

console.log("lane-stdalg census kernels — jsort + inisec (fixed), wide (examined and kept)");
console.log(
  `Node ${process.version}; load average ${loadAtGate} at gate, ${loadAtEnd} at end (the house quiet-window threshold is 1.5; this run rode the ~4-parallel-agent loaded machine, so the walls carry the loud-machine caveat and the ratios are the fair reading).`,
);
console.log("");
for (const r of jsortRows) {
  console.log(
    `jsort m=${String(r.members).padEnd(5)} before ${String(r.beforeMs).padStart(9)} ms  after ${String(r.afterMs).padStart(9)} ms  after/before ${r.afterOverBefore}  slope ${r.beforeSlope ?? "-"} / ${r.afterSlope ?? "-"}`,
  );
}
for (const r of wideRows) {
  console.log(
    `wide  n=${String(r.chars).padEnd(6)} per-char ${String(r.perCharMs).padStart(9)} ms  once ${String(r.onceMs).padStart(8)} ms  x${r.perCharOverOnce}  per-char slope ${r.perCharSlope ?? "-"}`,
  );
}
console.log("ini   (the section-index A/B: findSection's walk vs the plan's Map index)");
for (const r of iniRows) {
  console.log(
    `ini   s=${String(r.sections).padEnd(5)} before ${String(r.beforeMs).padStart(9)} ms (slope ${r.slopeBefore ?? "-"})  after ${String(r.afterMs).padStart(8)} ms (slope ${r.slopeAfter ?? "-"})  after/before ${r.afterOverBefore}`,
  );
}

rmSync(tmp, { recursive: true, force: true });

const outIdx = process.argv.indexOf("--out");
const outPath =
  outIdx >= 0 ? process.argv[outIdx + 1] : join(ROOT, "lab", "results", "stdalg.json");
const payload = {
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    engine: "node V8 (wasmtime not exercised; the iterlazy precedent)",
    loadAverageAtGate: loadAtGate,
    loadAverageAtEnd: loadAtEnd,
    loadCaveat:
      "the ~4-parallel-agent loaded machine; interleaved passes with best-of per program keep the ratios the fairest reading, and the byte/page/live columns are exact and load-independent",
  },
  jsort: {
    kernel: "std/json parse, 16 objects x M reverse-ordered members, accessed back through memberAt/get with an in-code strict-ascending law check",
    sizes: jsortRows,
    programs: kernel("jsort"),
    law: "the before/after checksums agree per size (gated above); both bodies are stable sorts, so the outputs are bit-identical by the sort law, asserted in-code and across the A/B",
  },
  wide: {
    kernel: "unicode.isWideChar per character vs one unicode.columnWidth call over the same characters",
    sizes: wideRows,
    programs: kernel("wide"),
    verdict: "examined and kept — the per-call table rebuild is language-bound (scalar-literal-only consts, no module state); the compiler lever (aggregate consts/static tables) owns the fix",
  },
  inisec: {
    kernel: "ini/ini parse of S sections, two keys each — the before body resolves the pre-fix snapshot (lab/stdalg/before-ini.rho, findSection's per-header linear walk), the after body the plan's Map index built at parse time (the section-index landing)",
    sizes: iniRows,
    programs: kernel("inisec"),
    law: "the before/after section counts agree per size (gated above); the count is exact, so both bodies parsed the identical document",
  },
};
writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n");
console.log(`\nrecord written to ${outPath}`);
