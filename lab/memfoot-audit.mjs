// The memory-footprint audit's measurement harness: compile representative
// programs through the real pipeline and record, per program —
//
//   module bytes (and the section breakdown),
//   the memory section's initial/max pages,
//   the data segments (address + payload bytes, classified by builder),
//   the emit report's pool facts (live/pruned string pool, const pool, heapStart),
//   the run's final linear-memory pages (wasm memory never shrinks, so the
//     final page count IS the peak), the bump high-water (g_heap_ptr) and
//     the live-object count after main (the leak law: 0),
//
// then derive the gap: static bytes the layout reserves vs the bytes the
// segments actually carry, and page-level slack (pages*64KiB - heapStart).
//
// Usage: node lab/memfoot-audit.mjs [--json <out.json>]
// The programs: a hello-world, three examples/ programs (small, medium,
// data-heavy) and two lab kernels at their SMALL parameter sets.

import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { stdCompileOptions } from "./common.mjs";

const require = createRequire(import.meta.url);
const compiler = require("../packages/compiler/dist/src/index.js");

// --- minimal wasm section reader -------------------------------------------
// Reads the top-level sections and, inside the memory and data sections,
// the exact facts the audit needs. Enough structure for rho's own output
// (no name section parse, no code decode).

function readLeb(buf, at) {
  let result = 0;
  let shift = 0;
  let pos = at;
  for (;;) {
    const b = buf[pos++];
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  return { value: result >>> 0, next: pos };
}

function parseWasm(bytes) {
  const magic = bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d;
  if (!magic) throw new Error("not a wasm module");
  let at = 8;
  const sections = [];
  let memory = undefined;
  const dataSegments = [];
  while (at < bytes.length) {
    const id = bytes[at++];
    const size = readLeb(bytes, at);
    const start = size.next;
    const end = start + size.value;
    sections.push({ id, size: size.value });
    if (id === 5) {
      // Memory section: count, then limits (flag 0x00 min, 0x01 min+max,
      // 0x03 shared min+max).
      const count = readLeb(bytes, start);
      let p = count.next;
      for (let i = 0; i < count.value; i++) {
        const flag = bytes[p++];
        const min = readLeb(bytes, p);
        p = min.next;
        let max = undefined;
        if (flag & 0x01) {
          const m = readLeb(bytes, p);
          max = m.value;
          p = m.next;
        }
        memory = { min: min.value, max, shared: (flag & 0x02) !== 0 };
      }
    } else if (id === 11) {
      // Data section: count, then entries. Active-on-memory-0 entries ride
      // flag 0x00 with an offset expression (i32.const N, 0x0b).
      const count = readLeb(bytes, start);
      let p = count.next;
      for (let i = 0; i < count.value; i++) {
        const flag = bytes[p++];
        if (flag === 0x00 || flag === 0x02) {
          if (flag === 0x02) p++; // memidx byte
          // offset expr: expect 0x41 (i32.const) LEB 0x0b
          const op = bytes[p++];
          if (op !== 0x41) throw new Error(`data segment ${i}: expected i32.const offset, got 0x${op.toString(16)}`);
          const off = readLeb(bytes, p);
          p = off.next;
          if (bytes[p++] !== 0x0b) throw new Error(`data segment ${i}: expected end of offset expr`);
          const len = readLeb(bytes, p);
          p = len.next;
          dataSegments.push({ addr: off.value | 0, bytes: len.value });
          p += len.value;
        } else {
          const len = readLeb(bytes, p);
          p = len.next + len.value; // passive/declarative: skip payload
        }
      }
    }
    at = end;
  }
  return { sections, memory, dataSegments };
}

// --- programs ---------------------------------------------------------------

const hello = `fn main() -> i32 {
  println("hello, world");
  0
}`;

const PROGRAMS = [
  { name: "hello-world", kind: "inline", source: hello },
  {
    name: "example:collections",
    kind: "file",
    path: "examples/collections.rho",
  },
  {
    name: "example:word-frequency",
    kind: "file",
    path: "examples/word-frequency.rho",
  },
  {
    name: "example:json-walk",
    kind: "file",
    path: "examples/json-walk.rho",
  },
  {
    name: "example:atomic-ledger",
    kind: "file",
    path: "examples/atomic-ledger.rho",
  },
  {
    name: "example:bigint-counting",
    kind: "file",
    path: "examples/bigint-counting.rho",
  },
  { name: "kernel:fir-small", kind: "kernel", kernel: "fir" },
  { name: "kernel:luma-small", kind: "kernel", kernel: "luma" },
];

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
const LAB_DIR = fileURLToPath(new URL("./", import.meta.url));

// applySmallSizes, copied from lab/common.mjs's exact law (the same three-line shape).
function applySmallSizes(source, kernelName) {
  const smallSizes = { fir: { samples: 65536 }, luma: { width: 480, height: 270, frames: 2 } };
  let out = source;
  for (const [key, value] of Object.entries(smallSizes[kernelName])) {
    const pattern = new RegExp(`^fn ${key}\\(\\) -> i32 \\{\\n  \\d+\\n\\}$`, "m");
    if (!pattern.test(out)) throw new Error(`${kernelName}: size fn ${key} not in shape`);
    out = out.replace(pattern, `fn ${key}() -> i32 {\n  ${value}\n}`);
  }
  return out;
}

async function runProgram(name, source) {
  let report = undefined;
  const build = { onReport: (r) => { report = r; } };
  const compiled = compiler.compileProject(source, { ...stdCompileOptions(), build }).result;
  if (!compiled.ok || !compiled.wasm) {
    const details = compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; ");
    throw new Error(`${name} failed to compile: ${details}`);
  }
  const wasm = compiled.wasm;
  const parsed = parseWasm(wasm);

  const captured = { text: "" };
  const instance = await compiler.instantiateRho(wasm.slice(), (chunk, fd) => {
    if (fd === 1) captured.text += chunk;
  });
  const exp = instance.exports;
  const pagesBefore = exp.memory.buffer.byteLength / 65536;
  const t0 = performance.now();
  exp.main();
  const ms = performance.now() - t0;
  const pagesAfter = exp.memory.buffer.byteLength / 65536;
  const liveAfter = exp.__rho_live_objects();
  const liveBytes = Number(exp.__rho_stats_live_bytes());
  const highWater = Number(exp.__rho_stats_high_water());
  const allocs = Number(exp.__rho_stats_allocs());
  const frees = Number(exp.__rho_stats_frees());
  // Re-entry: the leak law's own second run (retention shows as page growth).
  const pagesAfterRun1 = pagesAfter;
  let reentryDelta = 0;
  try {
    exp.main();
    reentryDelta = exp.memory.buffer.byteLength / 65536 - pagesAfterRun1;
  } catch (e) {
    reentryDelta = -1;
  }

  // Classify the report's data blocks (the emitter's own view) and total them.
  const blockByKind = {};
  for (const b of report?.dataBlocks ?? []) {
    blockByKind[b.kind] = (blockByKind[b.kind] ?? 0) + b.bytes;
  }
  const segTotal = parsed.dataSegments.reduce((s, x) => s + x.bytes, 0);
  const heapStart = report?.heapStart;
  return {
    name,
    moduleBytes: wasm.length,
    codeSection: parsed.sections.find((s) => s.id === 10)?.size ?? 0,
    dataSection: parsed.sections.find((s) => s.id === 11)?.size ?? 0,
    customSections: parsed.sections.filter((s) => s.id === 0).length,
    memory: parsed.memory,
    segments: parsed.dataSegments.length,
    segmentBytes: segTotal,
    segmentSlack: heapStart - segTotal, // bytes below heapStart no segment carries (zero gaps + fixed regions)
    heapStart,
    dataPagesNeeded: Math.ceil(heapStart / 65536),
    pagesBefore,
    pagesAfter,
    liveBytes,
    highWater,
    allocs,
    frees,
    liveAfter,
    reentryDeltaPages: reentryDelta,
    ms: Math.round(ms * 10) / 10,
    report: {
      codeSectionBytes: report?.codeSectionBytes,
      dataSectionBytes: report?.dataSectionBytes,
      moduleBytes: report?.moduleBytes,
      stringPoolEntries: report?.stringPoolEntries,
      stringPoolBytes: report?.stringPoolBytes,
      stringPoolPruned: report?.stringPoolPruned,
      constPoolBytes: report?.constPoolBytes,
      dataBlocks: report?.dataBlocks?.map((b) => ({ kind: b.kind, addr: b.addr, bytes: b.bytes })),
    },
    stdoutHead: captured.text.slice(0, 80),
  };
}

const results = [];
for (const p of PROGRAMS) {
  let source;
  if (p.kind === "inline") source = p.source;
  else if (p.kind === "file") source = readFileSync(`${LAB_DIR}../${p.path}`, "utf8");
  else {
    const raw = readFileSync(`${LAB_DIR}kernels/${p.kernel}.rho`, "utf8");
    source = applySmallSizes(raw, p.kernel);
  }
  results.push(await runProgram(p.name, source));
}

const jsonIdx = process.argv.indexOf("--json");
const jsonOut = jsonIdx >= 0 ? process.argv[jsonIdx + 1] : undefined;
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(results, (_, v) => typeof v === "bigint" ? Number(v) : v, 1));

for (const r of results) {
  console.log(`== ${r.name}`);
  console.log(`   module ${r.moduleBytes} B (code ${r.codeSection}, data ${r.dataSection})`);
  console.log(`   memory: initial ${r.memory?.min}p max ${r.memory?.max ?? "-"}${r.memory?.shared ? " shared" : ""}; heapStart ${r.heapStart} (needs ${r.dataPagesNeeded}p)`);
  console.log(`   data: ${r.segments} segments, ${r.segmentBytes} B payload, ${r.segmentSlack} B unsegmented below heapStart`);
  console.log(`   report: strings ${r.report.stringPoolEntries} entries / ${r.report.stringPoolBytes} B, pruned ${JSON.stringify(r.report.stringPoolPruned)}, constPool ${r.report.constPoolBytes ?? 0} B`);
  for (const b of r.report.dataBlocks ?? []) console.log(`     block ${b.kind} @${b.addr} ${b.bytes} B`);
  console.log(`   run: pages ${r.pagesBefore} -> ${r.pagesAfter} (slack ${((r.pagesAfter * 65536 - r.heapStart - r.liveBytes) / 1024).toFixed(0)} KiB above live set), liveBytes ${r.liveBytes}, highWater ${r.highWater}, allocs ${r.allocs}/${r.frees} frees, live ${r.liveAfter}, reentry Δpages ${r.reentryDeltaPages}, ${r.ms} ms`);
  console.log(`   stdout: ${JSON.stringify(r.stdoutHead.slice(0, 60))}`);
}
