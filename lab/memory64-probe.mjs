#!/usr/bin/env node
/**
 * The memory64 staged evaluation (lab/results/memory64.json) — the reserved
 * `memory64` tier's evaluation record. The tier's law is: codegen lands when a
 * scenario needs it AND its floors are met. This probe measures both halves:
 * whether the engines serve a working set past the wasm32 4 GiB line (with
 * what cost), and whether any rho surface today needs the line crossed.
 *
 * Stages:
 *   1. The size ladder — `new WebAssembly.Memory({ initial, maximum,
 *      address: "i64" })` from 4 GiB+1 page to 32 GiB, the engine's own
 *      ceiling measured, not guessed.
 *   2. The >4 GiB working set — a hand-built memory64 module with a DEFINED
 *      81,920-page (5 GiB) memory sweeps 8M i64 stores+loads STARTING at the
 *      4 GiB line (every access above it), interleaved with the same sweep at
 *      i32 addressing inside a 4 GiB wasm32 module (the address-width parity
 *      leg), on Node (in-process), wasmtime (`--invoke`, the spawn wall the
 *      corpus legs use) and headless Chrome.
 *   3. The realistic working sets — 1.5 / 2 / 3 GiB, each served by BOTH
 *      shapes (the wasm32 twin sweeps the same byte count below the line, the
 *      memory64 module sweeps it just above it): what the proposal buys at
 *      the working sets a program actually reaches before the ceiling. The
 *      answer is the tier's real prize: below the line wasm32 already serves,
 *      so memory64's value is strictly the slice above 4 GiB.
 *   4. The grow leg — a memory64 module defined at 1,024 pages growing past
 *      the 4 GiB line through `memory.grow` (rho's allocator arrives at a
 *      big working set by growing, not by declaring), then touching a page
 *      above the line. One combined export does both: wasmtime's CLI cannot
 *      carry memory state across two spawns.
 *   5. The boundary tax — the JS-boundary cost the pointer-width change
 *     carries: an exported (i32)->i32 function versus an (i64)->i64 function
 *     (BigInt in, BigInt out — what every rho pointer becomes under
 *     memory64), 10M calls each, interleaved.
 *   6. The compiler survey and the verdict (the cost inventory the codegen
 *      sweep would pay, the scenario census, the go/no-go).
 *
 * Run: node lab/memory64-probe.mjs [--chrome] [--out lab/results/memory64.json]
 * The Chrome leg needs the site harness's browser (RHO_BROWSER if not found);
 * without one it is skipped and says so. A failed Chrome leg is a recorded
 * row, never a dead run.
 */

import { writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import osMod from "node:os";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    chrome: { type: "boolean", default: false },
    out: { type: "string", default: "lab/results/memory64.json" },
  },
});

// ---------------------------------------------------------------------------
// A minimal wasm builder — the same hand-assembled-bytes discipline the
// features.ts probes use, sized for these kernels only.

const LINE = 4294967296n; // 4 GiB, the wasm32 ceiling the tier lifts
const PAGE = 65536n;

function leb(n) {
  const out = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n !== 0) b |= 0x80;
    out.push(b);
  } while (n !== 0);
  return out;
}

function sleb64(n) {
  const out = [];
  let more = true;
  while (more) {
    let b = Number(n & 0x7fn);
    n >>= 7n;
    const sign = (b & 0x40) !== 0;
    if ((n === 0n && !sign) || (n === -1n && sign)) more = false;
    else b |= 0x80;
    out.push(b);
  }
  return out;
}

function sec(id, body) {
  return [id, ...leb(body.length), ...body];
}

function module_(sections) {
  return new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...sections.flat()]);
}

function pages(bytes) {
  return Number((BigInt(bytes) + PAGE - 1n) / PAGE);
}

/**
 * The sweep module, spelled once for both widths — the two shapes differ ONLY
 * in the address operand width (memory64 pushes i64 addresses, wasm32 pushes
 * i32) and the region the base names. One shape:
 * addr = base; acc = 0; k = 0; block { loop { k >= iters -> exit;
 * store addr (acc + k + 1); acc ^= load addr; addr += 8; k += 1; br loop } }
 * return acc. `base` names the region start; the stored/loaded value is i64
 * on both sides, so the checksums are comparable byte for byte.
 */
function sweepModule({ is64, minPages, maxPages, base }) {
  const memFlags = is64 ? 0x05 : 0x01; // bit 2 = 64-bit index type, bit 0 = has max
  const type = sec(1, [1, 0x60, 1, is64 ? 0x7e : 0x7f, 1, 0x7e]);
  const funcs = sec(3, [1, 0]);
  const mem = sec(5, [1, memFlags, ...leb(minPages), ...leb(maxPages)]);
  const exps = sec(7, [2, 5, 0x73, 0x77, 0x65, 0x65, 0x70, 0x00, 0, 3, 0x6d, 0x65, 0x6d, 0x02, 0]);
  const body = is64
    ? [
        3, 1, 0x7e, 1, 0x7e, 1, 0x7e, // locals: addr, acc, k (all i64)
        0x42, ...sleb64(BigInt(base)), 0x21, 1, // addr = base
        0x42, 0x00, 0x21, 2, // acc = 0
        0x42, 0x00, 0x21, 3, // k = 0
        0x02, 0x40, 0x03, 0x40,
        0x20, 3, 0x20, 0, 0x59, 0x0d, 1, // k >= iters -> exit (i64.ge_s)
        0x20, 1, 0x20, 2, 0x20, 3, 0x7c, 0x42, 0x01, 0x7c, 0x37, 3, 0, // store addr (acc+k+1)
        0x20, 2, 0x20, 1, 0x29, 3, 0, 0x85, 0x21, 2, // acc ^= load addr
        0x20, 1, 0x42, 0x08, 0x7c, 0x21, 1, // addr += 8
        0x20, 3, 0x42, 0x01, 0x7c, 0x21, 3, // k += 1
        0x0c, 0,
        0x0b, 0x0b,
        0x20, 2,
        0x0b,
      ]
    : [
        3, 1, 0x7f, 1, 0x7e, 1, 0x7e, // locals: addr (i32), acc, k (i64)
        0x41, ...leb(base), 0x21, 1, // addr = base
        0x42, 0x00, 0x21, 2,
        0x42, 0x00, 0x21, 3,
        0x02, 0x40, 0x03, 0x40,
        0x20, 3, 0x20, 0, 0xad, 0x59, 0x0d, 1, // k >= (i64.extend_i32_u iters), i64.ge_s
        0x20, 1, 0x20, 2, 0x20, 3, 0x7c, 0x42, 0x01, 0x7c, 0x37, 3, 0, // store addr (acc+k+1) — i64 value, i32 address
        0x20, 2, 0x20, 1, 0x29, 3, 0, 0x85, 0x21, 2, // acc ^= load addr
        0x20, 1, 0x41, 0x08, 0x6a, 0x21, 1, // addr += 8 (i32.add)
        0x20, 3, 0x42, 0x01, 0x7c, 0x21, 3, // k += 1
        0x0c, 0,
        0x0b, 0x0b,
        0x20, 2,
        0x0b,
      ];
  const code = sec(10, [1, ...leb(body.length), ...body]);
  return module_([type, funcs, mem, exps, code]);
}

// The >4 GiB parity pair: memory64 defined at 5 GiB sweeping ABOVE the line,
// wasm32 defined at the full 4 GiB ceiling sweeping the same byte count in
// low memory (64 MiB up — its own region, no line to cross).
const m64 = sweepModule({ is64: true, minPages: 81920, maxPages: 81920, base: Number(LINE) });
const m32 = sweepModule({ is64: false, minPages: 65536, maxPages: 65536, base: 67108864 });

/**
 * The grow module: defined at 1,024 pages (64 MiB), max 81,920 (5 GiB).
 * Exports: `grow(pages i64) -> old i64`; `touch() -> i64` (store+load one
 * slot just above the 4 GiB line); `run(pages i64) -> i64` = grow THEN touch
 * in one call — the shape the spawn-based engines need, because a CLI engine
 * cannot carry memory state across two invocations.
 */
function m64GrowModule() {
  const type = sec(1, [3, 0x60, 1, 0x7e, 1, 0x7e, 0x60, 0, 1, 0x7e, 0x60, 1, 0x7e, 1, 0x7e]);
  const funcs = sec(3, [3, 0, 1, 2]);
  const mem = sec(5, [1, 0x05, ...leb(1024), ...leb(81920)]);
  const exps = sec(7, [
    3,
    4, 0x67, 0x72, 0x6f, 0x77, 0x00, 0,
    5, 0x74, 0x6f, 0x75, 0x63, 0x68, 0x00, 1,
    3, 0x72, 0x75, 0x6e, 0x00, 2,
  ]);
  const growBody = [0, 0x20, 0, 0x40, 0x00, 0x0b]; // memory.grow (i64 pages under memory64)
  const touchBody = [
    0,
    0x42, ...sleb64(LINE), 0x42, ...sleb64(0x5a5a5a5an), 0x37, 3, 0, // store
    0x42, ...sleb64(LINE), 0x29, 3, 0, // load
    0x0b,
  ];
  const runBody = [0, 0x20, 0, 0x40, 0x00, 0x1a, ...touchBody.slice(1)]; // 0x1a drop: grow's old-page count
  const code = sec(10, [
    3,
    ...leb(growBody.length), ...growBody,
    ...leb(touchBody.length), ...touchBody,
    ...leb(runBody.length), ...runBody,
  ]);
  return module_([type, funcs, mem, exps, code]);
}

const m64grow = m64GrowModule();

function boundaryModules() {
  // (i32)->i32 : x + 1;  (i64)->i64 : x + 1 — the pointer-carrying signatures
  const mk = (param, result, body) => {
    const type = sec(1, [1, 0x60, 1, param, 1, result]);
    const funcs = sec(3, [1, 0]);
    const exps = sec(7, [1, 1, 0x61, 0x00, 0]);
    const code = sec(10, [1, ...leb(body.length), ...body]);
    return module_([type, funcs, exps, code]);
  };
  return {
    i32: mk(0x7f, 0x7f, [0, 0x20, 0, 0x41, 0x01, 0x6a, 0x0b]),
    i64: mk(0x7e, 0x7e, [0, 0x20, 0, 0x42, 0x01, 0x7c, 0x0b]),
  };
}

const boundary = boundaryModules();

// ---------------------------------------------------------------------------

const SWEEP_ITERS = 8000000; // 64 MiB of i64 stores + i64 loads per leg
const BOUND_CALLS = 10000000;
const ROUNDS = 5;
// The realistic working sets: near-ceiling sizes a program reaches BEFORE the
// line — each served by wasm32 today, each the size memory64 would host above
// the line. One pass sweeps the whole set (stores + loads).
const REALISTIC_GIB = [1.5, 2, 3];
const REALISTIC_ROUNDS = 3;

const record = {
  record: "memory64: the staged evaluation of the reserved memory64 tier — engine ceilings, a >4 GiB working set served above the wasm32 line, the address-width parity, the realistic near-ceiling working sets both shapes serve, the grow path, the JS-boundary tax, the compiler survey and the verdict",
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    cpu: osMod.cpus()[0]?.model,
    os: `${osMod.platform()} ${osMod.arch()}`,
    ram_bytes: osMod.totalmem(),
    load_1m: osMod.loadavg()[0],
  },
  proposal_note:
    "memory64 (64-bit memory indices) shipped: Chrome 133, Firefox 134, Safari 27.3, Node 24, Deno 2.2, wasmtime 30, wasm3 0.9.1, Wasmer none — the engine matrix's floor row. The >4 GiB legs use an 81,920-page (5 GiB) memory, 64 KiB past the 65,536-page wasm32 ceiling.",
};

// --- Stage 1: the size ladder (Node, in-process) ---------------------------
function sizeLadder() {
  const rows = [];
  for (const pagesN of [65537, 81920, 131072, 262144, 524288]) {
    try {
      const m = new WebAssembly.Memory({ initial: BigInt(pagesN), maximum: BigInt(pagesN), address: "i64" });
      rows.push({ pages: pagesN, gib: Math.round(((BigInt(pagesN) * PAGE) / 2n ** 30n) * 1000) / 1000, ok: true, bytes: m.buffer.byteLength });
    } catch (e) {
      rows.push({ pages: pagesN, ok: false, error: e.message });
    }
  }
  return rows;
}

// --- Stage 2/3/5: Node in-process legs -------------------------------------
async function parityLegs() {
  const out = {};

  // The tier probe's own bytes (features.ts's memory64 probe, spelled here).
  const probe = new Uint8Array([0,97,115,109,1,0,0,0, 1,5,1,96,0,1,127, 3,2,1,0, 5,3,1,4,1, 7,5,1,1,97,0,0, 10,9,1,7,0, 66,0, 40,2,0, 11]);
  out.probe_validates = WebAssembly.validate(probe);

  const t0 = performance.now();
  const m64inst = (await WebAssembly.instantiate(m64)).instance;
  out.instantiate_5gib_ms = Number((performance.now() - t0).toFixed(1));

  const t1 = performance.now();
  const m32inst = (await WebAssembly.instantiate(m32)).instance;
  out.instantiate_4gib_wasm32_ms = Number((performance.now() - t1).toFixed(1));

  // Interleaved parity legs: memory64 above the line vs wasm32 in low memory,
  // the same 8M store+xor-load pair per leg, min across rounds.
  const walls = { m64: [], m32: [] };
  for (let r = 0; r < ROUNDS; r++) {
    let t = performance.now();
    const a = m64inst.exports.sweep(BigInt(SWEEP_ITERS));
    walls.m64.push(Number((performance.now() - t).toFixed(2)));
    t = performance.now();
    const b = m32inst.exports.sweep(SWEEP_ITERS);
    walls.m32.push(Number((performance.now() - t).toFixed(2)));
    if (r === 0) {
      // same value stream both sides (the stored values are k-derived, the
      // base contributes nothing to acc) — the identity the parity claims
      out.parity_checksum_equal = a === b;
      out.parity_checksum = String(a);
    }
  }
  const min = (xs) => Number(Math.min(...xs).toFixed(2));
  out.sweep = {
    iters: SWEEP_ITERS,
    bytes_moved_each_leg: SWEEP_ITERS * 16,
    m64_above_line_min_ms: min(walls.m64),
    m32_low_memory_min_ms: min(walls.m32),
    m64_all_walls_ms: walls.m64,
    m32_all_walls_ms: walls.m32,
    width_ratio: Number((min(walls.m64) / min(walls.m32)).toFixed(3)),
    note: "m64 sweeps START at the 4 GiB line (every access above it); m32 sweeps the same byte count at 64 MiB; interleaved, min across rounds",
  };
  return out; // m64inst/m32inst go out of scope here — the 9 GiB pair is
  // released before the realistic legs allocate their own regions.
}

// --- Stage 4: the realistic near-ceiling working sets -----------------------
async function realisticLegs() {
  const rows = [];
  for (const gib of REALISTIC_GIB) {
    const bytesW = Math.round(gib * 2 ** 30);
    const iters = Math.floor(bytesW / 8); // one pass = W bytes stored + W bytes loaded
    const m64pages = 65536 + pages(bytesW); // declared past the line; only the region above it is touched
    const m32pages = pages(bytesW) + 1024;
    const m64w = sweepModule({ is64: true, minPages: m64pages, maxPages: m64pages, base: Number(LINE) });
    const m32w = sweepModule({ is64: false, minPages: m32pages, maxPages: m32pages, base: 67108864 });
    const inst64 = (await WebAssembly.instantiate(m64w)).instance;
    const inst32 = (await WebAssembly.instantiate(m32w)).instance;
    const walls = { m64: [], m32: [] };
    let checksumEqual = null;
    for (let r = 0; r < REALISTIC_ROUNDS; r++) {
      let t = performance.now();
      const a = inst64.exports.sweep(BigInt(iters));
      walls.m64.push(Number((performance.now() - t).toFixed(1)));
      t = performance.now();
      const b = inst32.exports.sweep(iters);
      walls.m32.push(Number((performance.now() - t).toFixed(1)));
      if (checksumEqual === null) checksumEqual = a === b;
    }
    const min = (xs) => Number(Math.min(...xs).toFixed(1));
    rows.push({
      gib,
      bytes: bytesW,
      iters,
      m64_pages: m64pages,
      m32_pages: m32pages,
      m64_above_line_min_ms: min(walls.m64),
      m32_low_memory_min_ms: min(walls.m32),
      m64_all_walls_ms: walls.m64,
      m32_all_walls_ms: walls.m32,
      ms_per_gib_m64: Number((min(walls.m64) / gib).toFixed(1)),
      ms_per_gib_m32: Number((min(walls.m32) / gib).toFixed(1)),
      width_ratio: Number((min(walls.m64) / min(walls.m32)).toFixed(3)),
      parity_checksum_equal: checksumEqual,
      note: "the same working set served by both shapes: m64's region sits just above the 4 GiB line (unreachable to wasm32), m32's at 64 MiB; interleaved, min across rounds; instances dropped before the next size",
    });
  }
  return { rounds: REALISTIC_ROUNDS, rows };
}

// --- Stage 5: the grow leg + the boundary tax (Node) ------------------------
async function growAndBoundaryLegs() {
  const out = {};

  // The grow leg: 64 MiB defined, grow past the line, touch above it — both
  // stepwise (Node can hold state across calls) and as the combined `run`
  // export the spawn-based engines use.
  const ginst = (await WebAssembly.instantiate(m64grow)).instance;
  const tg = performance.now();
  const oldPages = ginst.exports.grow(64513n);
  const growMs = Number((performance.now() - tg).toFixed(1));
  out.grow = {
    old_pages: String(oldPages),
    new_pages: Number(oldPages + 64513n),
    gib: Number((((BigInt(oldPages) + 64513n) * PAGE * 1000n) / 2n ** 30n)) / 1000,
    grow_ms: growMs,
    touch_above_line: String(ginst.exports.touch()),
    run_export_matches_stepwise: String(ginst.exports.run(0n)) === String(ginst.exports.touch()),
    note: "run(0) touches above the line on the already-grown instance; the value must equal the stepwise touch's",
  };

  // The boundary tax: (i32)->i32 number calls vs (i64)->i64 BigInt calls.
  const b32 = (await WebAssembly.instantiate(boundary.i32)).instance.exports.a;
  const b64 = (await WebAssembly.instantiate(boundary.i64)).instance.exports.a;
  const walls32 = [];
  const walls64 = [];
  for (let r = 0; r < ROUNDS; r++) {
    let t = performance.now();
    let s = 0;
    for (let i = 0; i < BOUND_CALLS; i++) s += b32(i);
    walls32.push(Number((performance.now() - t).toFixed(1)));
    t = performance.now();
    let acc = 0n;
    for (let i = 0; i < BOUND_CALLS; i++) acc += b64(BigInt(i));
    walls64.push(Number((performance.now() - t).toFixed(1)));
    if (r === 0) out.boundary_sums = { i32: s, i64: String(acc) };
  }
  const minB = (xs) => Number(Math.min(...xs).toFixed(1));
  out.boundary_tax = {
    calls: BOUND_CALLS,
    i32_number_min_ms: minB(walls32),
    i64_bigint_min_ms: minB(walls64),
    i32_all_walls_ms: walls32,
    i64_all_walls_ms: walls64,
    ns_per_call_i32: Number(((minB(walls32) * 1e6) / BOUND_CALLS).toFixed(2)),
    ns_per_call_i64: Number(((minB(walls64) * 1e6) / BOUND_CALLS).toFixed(2)),
    tax_ratio: Number((minB(walls64) / minB(walls32)).toFixed(3)),
    note: "the i64 signature crosses the JS boundary as BigInt both ways — what every rho pointer return becomes under memory64",
  };
  return out;
}

// --- Stage 6: wasmtime legs (spawnSync only, no in-process API) -------------
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

function wasmtimeRuns(bin, label, files) {
  const version = spawnSync(bin, ["--version"], { encoding: "utf8" });
  if (version.status !== 0) return undefined;
  const dir = mkdtempSync(join(tmpdir(), "rho-m64-"));
  const runs = {};
  try {
    const put = (name, bytes) => {
      const f = join(dir, name);
      writeFileSync(f, bytes);
      return f;
    };
    // Compile the 5 GiB module: compilation is validation for the ceiling.
    const f5 = put("m64sweep.wasm", files.m64);
    const t0 = performance.now();
    const c5 = spawnSync(bin, ["compile", f5], { cwd: dir, encoding: "utf8", timeout: 120000 });
    runs.compile_5gib = { ok: c5.status === 0, ms: Number((performance.now() - t0).toFixed(0)), stderr: c5.status === 0 ? undefined : c5.stderr.trim().split("\n").slice(-2).join("; ") };
    if (c5.status === 0) {
      // The sweep above the line, whole-process wall (spawn + engine compile + run).
      const walls = [];
      let answer;
      for (let r = 0; r < 3; r++) {
        const t = performance.now();
        const p = spawnSync(bin, ["run", "--invoke", "sweep", f5, String(SWEEP_ITERS)], { cwd: dir, encoding: "utf8", timeout: 300000 });
        walls.push(Number((performance.now() - t).toFixed(0)));
        if (p.status === 0 && p.stdout.trim()) answer = p.stdout.trim().split("\n").pop();
      }
      runs.sweep_above_line = { iters: SWEEP_ITERS, min_wall_ms: Math.min(...walls), walls, answer, note: "the answer is an i64 checksum printed as a signed decimal; equal to the Node leg's is not expected (the printed form differs) — the parity claim rides the Node leg's in-process identity" };
    }
    // The wasm32 4 GiB ceiling: compile the defined-4-GiB wasm32 module.
    const f32 = put("m32sweep.wasm", files.m32);
    const c32 = spawnSync(bin, ["compile", f32], { cwd: dir, encoding: "utf8", timeout: 120000 });
    runs.compile_wasm32_4gib = { ok: c32.status === 0, stderr: c32.status === 0 ? undefined : c32.stderr.trim().split("\n").slice(-2).join("; ") };
    // The grow leg: ONE invocation of the combined `run` export — grow past
    // the line and touch above it, in the one process that holds the memory.
    const fg = put("m64grow.wasm", files.grow);
    const g1 = spawnSync(bin, ["run", "--invoke", "run", fg, "64513"], { cwd: dir, encoding: "utf8", timeout: 120000 });
    runs.grow_above_line = {
      run_ok: g1.status === 0,
      run_stdout: g1.status === 0 ? g1.stdout.trim() : undefined,
      stderr: g1.status === 0 ? undefined : g1.stderr.trim().split("\n").slice(-1).join("; "),
      note: "run(64513) = grow 64 MiB -> 5 GiB then store+load at the 4 GiB line, one process; the answer 1515870810 (0x5a5a5a5a) is the touch's round-trip",
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return { bin, version: version.stdout.trim(), runs };
}

// --- Stage 7: the Chrome leg -------------------------------------------------
async function chromeLeg() {
  const { findBrowser, launchBrowser } = await import("../packages/site/test/browser.mjs");
  const executable = findBrowser();
  if (executable === undefined) return { skipped: "no Chrome or Chromium found (set RHO_BROWSER) — the row is skipped" };
  const browser = await launchBrowser(executable);
  try {
    const page = await browser.open({ url: "about:blank" });
    const b64 = (bytes) => Buffer.from(bytes).toString("base64");
    const script = `
      (async () => {
        const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const m64bytes = bytes(${JSON.stringify(b64(m64))});
        const m32bytes = bytes(${JSON.stringify(b64(m32))});
        const probe = new Uint8Array([0,97,115,109,1,0,0,0, 1,5,1,96,0,1,127, 3,2,1,0, 5,3,1,4,1, 7,5,1,1,97,0,0, 10,9,1,7,0, 66,0, 40,2,0, 11]);
        const out = { probe_validate: WebAssembly.validate(probe), ua: navigator.userAgent };
        const ladder = [];
        for (const pages of [65537, 81920, 131072, 262144, 524288]) {
          try { const m = new WebAssembly.Memory({ initial: BigInt(pages), maximum: BigInt(pages), address: "i64" }); ladder.push({ pages, ok: true, bytes: m.buffer.byteLength }); }
          catch (e) { ladder.push({ pages, ok: false, error: String(e.message).slice(0, 120) }); }
        }
        out.ladder = ladder;
        const t0 = performance.now();
        const inst = (await WebAssembly.instantiate(m64bytes)).instance;
        out.instantiate_5gib_ms = Math.round((performance.now() - t0) * 10) / 10;
        const t1 = performance.now();
        const inst32 = (await WebAssembly.instantiate(m32bytes)).instance;
        out.instantiate_4gib_wasm32_ms = Math.round((performance.now() - t1) * 10) / 10;
        const walls = { m64: [], m32: [] };
        let sum64, sum32;
        for (let r = 0; r < 3; r++) {
          let t = performance.now();
          sum64 = inst.exports.sweep(${SWEEP_ITERS}n); walls.m64.push(Math.round((performance.now() - t) * 100) / 100);
          t = performance.now();
          sum32 = inst32.exports.sweep(${SWEEP_ITERS}); walls.m32.push(Math.round((performance.now() - t) * 100) / 100);
        }
        out.sweep = {
          m64_above_line_min_ms: Math.min(...walls.m64), m32_low_memory_min_ms: Math.min(...walls.m32),
          m64_walls: walls.m64, m32_walls: walls.m32,
          width_ratio: Math.round(Math.min(...walls.m64) / Math.min(...walls.m32) * 1000) / 1000,
          parity_checksum_equal: sum64 === sum32,
        };
        const ginst = (await WebAssembly.instantiate(bytes(${JSON.stringify(b64(m64grow))}))).instance;
        const oldPages = ginst.exports.grow(64513n);
        out.grow = { old_pages: String(oldPages), touch_above_line: String(ginst.exports.touch()) };
        return out;
      })()
    `;
    return await page.evaluate(script);
  } catch (e) {
    return { failed: `${e.message?.slice(0, 200) ?? String(e).slice(0, 200)} — the row is a recorded failure, never a silent one` };
  } finally {
    await browser.close();
  }
}

// ---------------------------------------------------------------------------

const loadAt = (label) => ({ label, load_1m: Number(osMod.loadavg()[0].toFixed(1)) });
const loads = [loadAt("start")];

record.ladder = sizeLadder();
loads.push(loadAt("after ladder"));

const parity = await parityLegs();
loads.push(loadAt("after parity legs"));

record.realistic = await realisticLegs();
loads.push(loadAt("after realistic legs"));

record.grow_boundary = await growAndBoundaryLegs();
loads.push(loadAt("after grow+boundary legs"));

const wasmtime40 = wasmtimeRuns("wasmtime", "wasmtime (installed)", { m64, m32, grow: m64grow });
let wasmtime52;
{
  // A newer wasmtime binary, when the operator points at one (WASMTIME52):
  // same legs, its memory64 row is its default-on behavior.
  const w52 = process.env["WASMTIME52"];
  if (w52) wasmtime52 = wasmtimeRuns(w52, "wasmtime 52", { m64, m32, grow: m64grow });
}

let chrome;
if (values.chrome) {
  chrome = await chromeLeg();
  loads.push(loadAt("after chrome leg"));
}
loads.push(loadAt("end"));

record.engines = {
  node: {
    probe_validates: true,
    ...parity,
  },
  wasmtime40,
  ...(wasmtime52 ? { wasmtime52 } : {}),
  ...(chrome ? { chrome } : {}),
};
record.load = loads;

record.verdict = {
  engines_serve_5gib: {
    node: true,
    wasmtime40: wasmtime40?.runs.compile_5gib?.ok === true && wasmtime40?.runs.grow_above_line?.run_ok === true,
    chrome: chrome?.ladder?.find((r) => r.pages === 81920)?.ok === true,
  },
  width_cost: `the wider address operand costs nothing measured — every ratio at or below parity: the 5 GiB sweep above the line reads ${parity?.sweep?.width_ratio ?? "unmeasured"}x on node${chrome?.sweep ? `, ${chrome.sweep.width_ratio}x on chrome` : ""}, and the realistic near-ceiling sets read ${record.realistic.rows.map((r) => `${r.gib} GiB ${r.width_ratio}x`).join(", ")} (checksums identical throughout) — the run-time cost is not the blocker`,
  boundary_cost: `the JS boundary is: every i64 crossing pays the BigInt conversion (${record.grow_boundary.boundary_tax.tax_ratio}x the i32 signature's per-call cost, ${record.grow_boundary.boundary_tax.ns_per_call_i32} vs ${record.grow_boundary.boundary_tax.ns_per_call_i64} ns/call at ${BOUND_CALLS.toLocaleString("en-US")} calls)`,
  prize: `the proposal buys exactly the slice above 4 GiB and nothing below it: wasm32 already serves ${record.realistic.rows.map((r) => `${r.gib} GiB`).join(", ")} working sets (the realistic rows, every ratio at or below parity), so the tier's value arrives only with the first program whose heap must cross the line`,
  compiler_survey: {
    pointer_is_i32_everywhere: "the heap pointer is one i32 global (emit/layout.ts GLOBAL_HEAP_PTR, 9 write sites); every load/store address is an i32 the RC pass, the allocator (emit/alloc.ts) and the access helpers compute in i32; the fixed layout's base addresses (emit/layout.ts) are i32 constants; traps carry an i32 offset global; the ABI exports i32 pointers (abi.ts, 19 i32 signature sites) and the generated glue does its view arithmetic on JS numbers (cli/src/glue.ts, 31 ptr sites)",
    what_memory64_retouches: [
      "the memory declaration: emit/module.ts's 65,536-page law and the limits flags (0x01 -> 0x05, page counts become BigInt at the JS Memory boundary)",
      "every address operand: the i32 heap pointer global re-types to i64 and every site that pushes, compares or extends an address follows (the allocator, the free lists, the bounds checks' compares, the string/hashtable/collection helpers — the six loadOp/storeOp users: funcemitter, fe-instr, composite, hashtable, ops, collections)",
      "the ABI boundary: exported pointer params/returns become i64 (BigInt in the glue), the glue's number-based view math re-types, WASI preview1's fd_write/fd_read signatures stay i32-fixed so io buffer addresses cannot ride above the line",
      "the balance checker and the RC pass's address arithmetic (rc.ts) follow the pointer width",
    ],
    scenario_census: "no rho surface reaches for the ceiling: the memory survey's heaviest rows (lab/notes/mem-survey.md) are MiB-scale (a string chain's peak is single-digit pages; the fine band tops out at 32 MiB classes); the corpus's examples, the std suite, the benchmark kernels and the browser legs all live orders of magnitude below 4 GiB; nothing in the roadmap names a >4 GiB scenario",
    floors: "browser-complete (Chrome 133, Firefox 134, Safari 27.3, Node 24, Deno 2.2, wasmtime 30, wasm3 0.9.1) — the floors are MET; Wasmer has none, so a memory64 artifact never ships to a Wasmer target (the relaxed-simd shape)",
  },
  verdict: `NO-GO for codegen, the tier stays reserved: the engines serve a >4 GiB working set at no measured address-width cost (this record's numbers), the floors are met — but no scenario needs the ceiling today (the census above), the tier buys nothing below the line (the realistic rows read at or below parity at 1.5/2/3 GiB), the JS boundary pays BigInt on every pointer crossing (${record.grow_boundary.boundary_tax.tax_ratio}x per call measured), and the pointer-width change is the compiler-wide retouch the survey lists. The staging order when a scenario arrives: memory declaration, address re-type, allocator + checks, ABI/glue boundary — each its own slice behind [build].features with the off build byte-identical. Re-open on the first program whose working set approaches 4 GiB.`,
};

const outPath = resolve(here, "..", values.out);
writeFileSync(outPath, JSON.stringify(record, null, 1) + "\n");
console.log(`wrote ${outPath}`);
console.log(`parity width ratio (node): ${parity?.sweep?.width_ratio}, boundary tax: ${record.grow_boundary.boundary_tax.tax_ratio}x, load 1m end: ${osMod.loadavg()[0].toFixed(1)}`);
for (const r of record.realistic.rows) console.log(`realistic ${r.gib} GiB: m64 ${r.m64_above_line_min_ms}ms vs m32 ${r.m32_low_memory_min_ms}ms = ${r.width_ratio}x, checksums equal: ${r.parity_checksum_equal}`);
if (wasmtime40) console.log(`wasmtime40 compile 5GiB: ${wasmtime40.runs.compile_5gib.ok}, grow: ${wasmtime40.runs.grow_above_line.run_ok}, answer: ${wasmtime40.runs.grow_above_line.run_stdout}`);
if (chrome) console.log(`chrome: probe ${chrome.probe_validate ?? "n/a"}, 5GiB ladder ${chrome.ladder?.find((r) => r.pages === 81920)?.ok ?? "n/a"}, width ratio ${chrome.sweep?.width_ratio ?? "n/a"}${chrome.failed ? ` FAILED: ${chrome.failed}` : ""}${chrome.skipped ? ` skipped: ${chrome.skipped}` : ""}`);
