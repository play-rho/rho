#!/usr/bin/env node
/**
 * The link byte-assembly A/B (the optsurvey's row 6, lane perfopts2):
 * `pruneLinkedModule` (packages/compiler/src/link.ts) assembles the
 * rewritten module through JS number[] builders pushed one byte at a time
 * (`out`/`codeOut`/`dataOut`/`abiOut`) and pays a final `new Uint8Array(out)`
 * copy. This probe A/Bs that shape against the dist's current
 * implementation (master's number[] shape BEFORE the lane's rewrite, the
 * ByteWriter shape AFTER), on the survey's own workload shapes:
 *
 * - `forty` — the acceptance corpus exactly (packages/cli/test/link.test.mjs's
 *   forty-export dependency, two doors reached),
 * - `wide` — the same shape scaled to 240 exports with a multi-MB const pool
 *   (the "multi-MB dependency link" the survey names the win class),
 * - `small` — the 8-export library shape (the everyday scale).
 *
 * Three channels:
 *
 * 1. BYTE IDENTITY (the law): the baseline's bytes and the dist's bytes are
 *    asserted equal for every case, every run. The linked module's bytes are
 *    the correctness contract; this pin rides every measurement.
 * 2. ALLOCATION SHAPE (load-independent): the baseline copy is instrumented
 *    with element-write counters (every push, the per-byte loops, the body
 *    slice/spread transients, the four builders' peak simultaneous element
 *    count, the final copy). The heap transient itself is bisected in child
 *    processes: the smallest `--max-old-space-size` (1 MB granularity) the
 *    prune completes under, per side per case — a heap cap either holds or
 *    throws RangeError, no wall clock in the measurement.
 * 2b. HEAP DELTA (`--heap`, the linkwriter lane's tip re-run channel): each
 *    side runs in an `--expose-gc` child that samples
 *    `process.memoryUsage().heapUsed` immediately around the prune call,
 *    `gc()` before every run, the min AND max delta over the runs recorded.
 *    The min cuts run-to-run noise but can undercount a true peak (a GC
 *    landing inside the call window reclaims early transients); the
 *    heap-cap bisection of channel 2 stays the load-independent peak read.
 * 3. WALL (interleaved, quiet clock named): min/p50 of alternating rounds
 *    baseline-then-dist, the calibration reading and the 1-minute load
 *    average recorded beside the numbers, per the walls-ledger law.
 *
 *   node lab/perfopts2-linkbuf.mjs [--out lab/results/linkbuf-ab.json]
 *         [--stage before|after] [--wall-rounds 25] [--bisect] [--heap]
 *         [--heap-runs 9] [--provenance <text>]
 *
 * `--stage` tags the record (the before run happened on master's dist, the
 * after run on the lane's ByteWriter dist); both records merge into the
 * canonical lab/results/linkbuf-ab.json. `--bisect` runs the child-process
 * heap bisection and `--heap` the heapUsed-delta children (both off by
 * default so a rerun is cheap). `--provenance` names the tree the run
 * measured, recorded verbatim in the record's machine block.
 */

import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import { writeFileSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, dirname, resolve as pathResolve } from "node:path";
import { tmpdir } from "node:os";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { compile, readRhoAbi, pruneLinkedModule as pruneLinkedModuleDist } from "../packages/compiler/dist/src/index.js";
import { calibrationReading } from "../packages/compiler/dist/src/calibration.js";

const HERE = dirname(fileURLToPath(import.meta.url));

const args = process.argv.slice(2);
const argOf = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};
const OUT = argOf("--out", "lab/results/linkbuf-ab.json");
const STAGE = argOf("--stage", "after");
const WALL_ROUNDS = Number(argOf("--wall-rounds", "25"));
const DO_BISECT = args.includes("--bisect");
const DO_HEAP = args.includes("--heap");
const HEAP_RUNS = Number(argOf("--heap-runs", "9"));
const PROVENANCE = argOf("--provenance", "");

// ---------------------------------------------------------------------------
// The corpus shapes (real rho sources, compiled through the real pipeline).
// ---------------------------------------------------------------------------

/** The 8-export library shape (packages/compiler/test/link.test.ts's LIB_SOURCE). */
function smallSource() {
  return [
    "pub fn shout(s: string) -> string {",
    "  s + \"!\"",
    "}",
    "",
    "pub fn twice(x: i32) -> i32 {",
    "  x * 2",
    "}",
    "",
    "pub fn whisper(s: string) -> string {",
    "  \"shh: \" + s",
    "}",
    "",
    "pub fn widen(x: i32, y: i32) -> i64 {",
    "  x as i64 * 1000 + y as i64",
    "}",
    "",
    "pub fn half(x: f64) -> f64 {",
    "  x / 2.0",
    "}",
    "",
    "fn buried() -> i32 {",
    "  whisper(\"private\").len() as i32 + 1",
    "}",
    "",
    "pub fn dup[T](x: T) -> T {",
    "  let a = x;",
    "  a",
    "}",
    "",
  ].join("\n");
}

/** The acceptance corpus (cli link.test.mjs's `wide` dep): forty exports,
 * ten scalar, ten over distinct string literals, twenty over 10-element
 * const arrays. Reaches two doors; the rest prune. */
function fortySource() {
  const lines = [];
  for (let i = 1; i <= 10; i++) lines.push(`pub fn f${i}() -> i32 { ${i} }`);
  for (let i = 1; i <= 10; i++) lines.push(`pub fn s${i}() -> string { "wide-literal-${i}-padding-padding-padding" }`);
  for (let i = 1; i <= 20; i++) {
    lines.push(`const C${i}: Array[i32] = [${Array.from({ length: 10 }, (_, k) => k * 100 + i).join(", ")}];`);
  }
  for (let i = 1; i <= 20; i++) lines.push(`pub fn c${i}() -> i32 { C${i}[2] + C${i}[9] }`);
  return lines.join("\n") + "\n";
}

/** The survey's win class scaled up: 240 exports, ~200-byte string literals,
 * 80 const pools of 4000 f64 elements (32 KB each — a multi-MB data
 * section), so the multi-MB dependency link the survey names has a real
 * shape here. */
function wideSource() {
  const lines = [];
  const padTail = "-padding-padding-padding-padding-padding-padding-padding-padding-padding-padding-padding-padding-padding-padding-padding-padding-padding-padding-padding-padding";
  for (let i = 1; i <= 80; i++) lines.push(`pub fn f${i}() -> i32 { ${i} }`);
  for (let i = 1; i <= 80; i++) lines.push(`pub fn s${i}() -> string { "wide-literal-${i}${padTail}" }`);
  for (let i = 1; i <= 80; i++) {
    lines.push(`const W${i}: Array[f64] = [${Array.from({ length: 4000 }, (_, k) => ((k * 7 + i) % 97) + 0.5).join(", ")}];`);
  }
  for (let i = 1; i <= 80; i++) lines.push(`pub fn c${i}() -> f64 { W${i}[2] + W${i}[3999] }`);
  return lines.join("\n") + "\n";
}

const CASES = [
  { name: "small", source: smallSource(), doors: ["$shout", "$twice"], instantiate: ["dup[i32]"] },
  { name: "forty", source: fortySource(), doors: ["$f1", "$s1"] },
  { name: "wide", source: wideSource(), doors: ["$f1", "$s1"] },
  // The retain-heavy twin: the same multi-MB module with every const door
  // reached, so the whole data section survives the prune and the
  // assembly re-pushes ~every module byte — the survey's "multi-MB
  // dependency links with a several-x module-size transient" shape.
  {
    name: "widekept",
    source: wideSource(),
    doors: ["$f1", "$s1", ...Array.from({ length: 80 }, (_, k) => `$c${k + 1}`)],
  },
];

function buildCase(spec) {
  const build = { library: true };
  if (spec.instantiate !== undefined) build.libInstantiate = spec.instantiate;
  const compiled = compile(spec.source, { path: `${spec.name}.rho`, build });
  if (!compiled.ok) {
    throw new Error(`${spec.name}: compile failed: ${compiled.diagnostics.slice(0, 3).map((d) => d.message).join("; ")}`);
  }
  const wasm = compiled.wasm;
  const abi = readRhoAbi(wasm);
  if (abi === undefined || abi.link === undefined) throw new Error(`${spec.name}: no link record`);
  for (const door of spec.doors) {
    if (!abi.link.doors.some((d) => d.name === door)) throw new Error(`${spec.name}: door ${door} missing`);
  }
  return { ...spec, wasm, moduleBytes: wasm.length };
}

// ---------------------------------------------------------------------------
// The baseline: master's pruneLinkedModule VERBATIM (packages/compiler/src/link.ts
// at 18a215630), instrumented with the element-write counters. The logic —
// every push, every loop bound — is the implementation's; only the counting
// statements were added.
// ---------------------------------------------------------------------------

function makeBaselineCounters() {
  return {
    elementWrites: 0, // every number[] element pushed, all builders
    bodySliceBytes: 0, // the reached bodies' wasm.slice() Uint8Array transients
    bodySpreadElements: 0, // the [...slice] number[] transients
    recordPayloadBytes: 0, // encodeLinkRecord's transient payload array
    peakElements: 0, // codeOut+dataOut+abiOut+out alive together at the final copy
    finalCopyBytes: 0, // new Uint8Array(out)
  };
}

function writeU32Baseline(out, value, C) {
  let v = value;
  for (;;) {
    const byte = v & 0x7f;
    v >>>= 7;
    if (v === 0) {
      out.push(byte);
      C.elementWrites += 1;
      return;
    }
    out.push(byte | 0x80);
    C.elementWrites += 1;
  }
}

function writeNameBaseline(out, text, C) {
  const bytes = new TextEncoder().encode(text);
  writeU32Baseline(out, bytes.length, C);
  for (const b of bytes) out.push(b);
  C.elementWrites += bytes.length;
}

function pruneLinkedModuleBaseline(wasm, reachedDoors, C) {
  const abi = readRhoAbi(wasm);
  if (abi === undefined || abi.link === undefined) {
    throw new Error("the module carries no rho_abi link record — a linkable library always does");
  }
  const link = abi.link;
  const readByte = (p) => wasm[p];
  const readU32 = (p) => {
    let result = 0;
    let shift = 0;
    let bytes = 0;
    let at = p;
    for (;;) {
      const byte = readByte(at++);
      bytes += 1;
      result += (byte & 0x7f) * 2 ** shift;
      shift += 7;
      if ((byte & 0x80) === 0) return [result, at - p];
    }
  };
  const readS32 = (p) => {
    let result = 0;
    let shift = 0;
    let at = p;
    for (;;) {
      const byte = readByte(at++);
      result |= (byte & 0x7f) << shift;
      shift += 7;
      if ((byte & 0x80) === 0) {
        if (shift < 32 && (byte & 0x40) !== 0) result |= -1 << shift;
        return [result, at - p];
      }
    }
  };
  const readName = (p) => {
    const [len, n] = readU32(p);
    let text = "";
    for (let i = 0; i < len; i++) text += String.fromCharCode(readByte(p + n + i));
    return [text, n + len];
  };

  let p = 8;
  let importFuncCount = 0;
  let codeCount = -1;
  const codeBodies = [];
  const dataSegments = [];
  let abiStart = -1;
  let abiLen = -1;
  while (p < wasm.length) {
    const id = readByte(p++);
    const [size, n] = readU32(p);
    p += n;
    const bodyEnd = p + size;
    if (bodyEnd > wasm.length) throw new Error("a section runs past the module's end");
    if (id === 0) {
      const [name, nn] = readName(p);
      if (name === "rho_abi") {
        abiStart = p + nn;
        abiLen = size - nn;
      }
    } else if (id === 2) {
      let q = p;
      const [count, cn] = readU32(q);
      q += cn;
      for (let i = 0; i < count; i++) {
        const [, mn] = readName(q);
        q += mn;
        const [, fn2] = readName(q);
        q += fn2;
        const kind = readByte(q++);
        if (kind === 0) {
          q += readU32(q)[1];
          importFuncCount += 1;
        } else if (kind === 1) {
          q += 1;
          const [, flags] = readU32(q);
          q += flags;
          const [hasMax, hn] = readU32(q);
          q += hn;
          if (hasMax === 1) q += readU32(q)[1];
          q += readU32(q)[1];
        } else if (kind === 2) {
          const [flags] = readU32(q);
          const fl = readU32(q)[1];
          q += fl;
          q += readU32(q)[1];
          if ((flags & 0x1) !== 0) q += readU32(q)[1];
        } else if (kind === 3) {
          q += 2;
        } else {
          throw new Error(`an import entry carries unknown kind byte ${kind}`);
        }
      }
      if (importFuncCount !== link.importFuncCount) {
        throw new Error("the module's function imports disagree with its link record");
      }
    } else if (id === 10) {
      let q = p;
      const [count, cn] = readU32(q);
      q += cn;
      codeCount = count;
      for (let i = 0; i < count; i++) {
        const [len, ln] = readU32(q);
        q += ln;
        codeBodies.push({ start: q, len });
        q += len;
      }
    } else if (id === 11) {
      let q = p;
      const [count, cn] = readU32(q);
      q += cn;
      for (let i = 0; i < count; i++) {
        const headerStart = q;
        const flags = readByte(q++);
        if ((flags & 0x01) !== 0) {
          const memIdx = readByte(q++);
          if (memIdx !== 0) throw new Error("the data section names a memory other than 0");
        }
        const op = readByte(q++);
        if (op !== 0x41) throw new Error("a segment's offset expression is not an i32.const");
        const [, sn] = readS32(q);
        q += sn;
        if (readByte(q++) !== 0x0b) throw new Error("a segment's offset expression does not end");
        const [len, ln] = readU32(q);
        q += ln;
        dataSegments.push({ headerStart, start: q, len });
        q += len;
      }
    }
    p = bodyEnd;
  }
  if (codeCount < 0 || codeCount !== codeBodies.length) throw new Error("the module carries no code section");
  if (codeCount !== link.funcs.length) {
    throw new Error("the code section's function count disagrees with the link record");
  }
  if (abiStart < 0) throw new Error("the module carries no rho_abi section");

  const reached = new Set();
  const doorByFunc = new Map();
  for (const door of link.doors) doorByFunc.set(door.funcIndex, door.name);
  const work = [];
  const doorByName = new Map();
  for (const door of link.doors) if (!doorByName.has(door.name)) doorByName.set(door.name, door);
  const reachDoor = (name) => {
    const door = doorByName.get(name);
    if (door === undefined) throw new Error(`the program imports door '${name}', which the module's link record does not carry`);
    const internal = door.funcIndex - link.importFuncCount;
    if (internal < 0 || internal >= link.funcs.length) {
      throw new Error(`door '${name}' names function ${door.funcIndex}, outside the module's code`);
    }
    if (!reached.has(internal)) {
      reached.add(internal);
      work.push(internal);
    }
  };
  for (const name of reachedDoors) reachDoor(name);
  while (work.length > 0) {
    const at = work.pop();
    for (const callee of link.funcs[at].callees) {
      const internal = callee - link.importFuncCount;
      if (internal < 0 || internal >= link.funcs.length) continue;
      if (!reached.has(internal)) {
        reached.add(internal);
        work.push(internal);
      }
    }
  }
  const prunedFuncs = link.funcs.length - reached.size;

  const keptSegs = new Set(link.keptSegments);
  for (const at of reached) {
    for (const seg of link.funcs[at].segments) keptSegs.add(seg);
  }
  for (const seg of keptSegs) {
    if (seg >= dataSegments.length) throw new Error("the link record names a data segment past the section's end");
  }
  const droppedSegments = dataSegments.length - keptSegs.size;

  const UNREACHED_BODY = [0x00, 0x00, 0x0b];
  const codeOut = [];
  writeU32Baseline(codeOut, codeCount, C);
  for (let i = 0; i < codeCount; i++) {
    const body = reached.has(i) ? [...wasm.slice(codeBodies[i].start, codeBodies[i].start + codeBodies[i].len)] : UNREACHED_BODY;
    if (reached.has(i)) {
      C.bodySliceBytes += codeBodies[i].len;
      C.bodySpreadElements += codeBodies[i].len;
    }
    writeU32Baseline(codeOut, body.length, C);
    for (const b of body) codeOut.push(b);
    C.elementWrites += body.length;
  }

  const dataOut = [];
  writeU32Baseline(dataOut, keptSegs.size, C);
  for (let i = 0; i < dataSegments.length; i++) {
    if (!keptSegs.has(i)) continue;
    const seg = dataSegments[i];
    for (let k = seg.headerStart; k < seg.start + seg.len; k++) dataOut.push(readByte(k));
    C.elementWrites += seg.start + seg.len - seg.headerStart;
  }

  const segRemap = new Map();
  let nextSeg = 0;
  for (let i = 0; i < dataSegments.length; i++) {
    if (keptSegs.has(i)) segRemap.set(i, nextSeg++);
  }
  const remapSegs = (ids) => ids.map((id) => segRemap.get(id)).filter((id) => id !== undefined);
  const newLink = {
    importFuncCount: link.importFuncCount,
    doors: link.doors,
    funcs: link.funcs.map((f) => ({ callees: f.callees, segments: remapSegs(f.segments) })),
    keptSegments: remapSegs(link.keptSegments),
    registry: link.registry,
  };
  const abiOut = rewriteAbiSectionBaseline(wasm, abiStart, abiLen, newLink, C);

  const out = [];
  for (let i = 0; i < 8; i++) out.push(readByte(i));
  C.elementWrites += 8;
  let q = 8;
  while (q < wasm.length) {
    const id = readByte(q++);
    const [size, n] = readU32(q);
    q += n;
    const bodyStart = q;
    const bodyEnd = q + size;
    if (id === 10) {
      out.push(id);
      C.elementWrites += 1;
      writeU32Baseline(out, codeOut.length, C);
      for (const b of codeOut) out.push(b);
      C.elementWrites += codeOut.length;
    } else if (id === 11) {
      if (keptSegs.size > 0) {
        out.push(id);
        C.elementWrites += 1;
        writeU32Baseline(out, dataOut.length, C);
        for (const b of dataOut) out.push(b);
        C.elementWrites += dataOut.length;
      }
    } else if (id === 0 && abiStart === bodyStart + readName(bodyStart)[1]) {
      out.push(id);
      C.elementWrites += 1;
      writeU32Baseline(out, abiOut.length, C);
      for (const b of abiOut) out.push(b);
      C.elementWrites += abiOut.length;
    } else {
      out.push(id);
      C.elementWrites += 1;
      writeU32Baseline(out, size, C);
      for (let k = 0; k < size; k++) out.push(readByte(bodyStart + k));
      C.elementWrites += size;
    }
    q = bodyEnd;
  }
  C.peakElements = Math.max(C.peakElements, out.length + codeOut.length + dataOut.length + abiOut.length);
  C.finalCopyBytes = out.length;
  C.builderLens = { out: out.length, codeOut: codeOut.length, dataOut: dataOut.length, abiOut: abiOut.length };
  return { wasm: new Uint8Array(out), prunedFuncs, droppedSegments };
}

function rewriteAbiSectionBaseline(wasm, start, len, link, C) {
  const out = [];
  writeNameBaseline(out, "rho_abi", C);
  const readByte = (p) => wasm[p];
  for (let i = 0; i < 8; i++) out.push(readByte(start + i));
  C.elementWrites += 8;
  let p = start + 8;
  const end = start + len;
  while (p < end) {
    const kindByte = readByte(p++);
    const size = (readByte(p) | (readByte(p + 1) << 8) | (readByte(p + 2) << 16) | (readByte(p + 3) << 24)) >>> 0;
    p += 4;
    const payloadStart = p;
    p += size;
    if ((kindByte & 0x7f) === 9) {
      out.push(kindByte);
      C.elementWrites += 1;
      const payload = encodeLinkRecordBaseline(link, C);
      C.recordPayloadBytes = Math.max(C.recordPayloadBytes, payload.length);
      const n = payload.length;
      out.push(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
      C.elementWrites += 4;
      for (const b of payload) out.push(b);
      C.elementWrites += payload.length;
    } else {
      out.push(kindByte);
      out.push(size & 0xff, (size >>> 8) & 0xff, (size >>> 16) & 0xff, (size >>> 24) & 0xff);
      C.elementWrites += 5;
      for (let k = 0; k < size; k++) out.push(readByte(payloadStart + k));
      C.elementWrites += size;
    }
  }
  return out;
}

function encodeLinkRecordBaseline(link, C) {
  const out = [];
  const writeU32 = (value) => writeU32Baseline(out, value, C);
  const writeU64 = (value) => {
    let v = value;
    for (let i = 0; i < 8; i++) {
      out.push(Number(v & 0xffn));
      v >>= 8n;
    }
    C.elementWrites += 8;
  };
  writeU32(link.importFuncCount);
  writeU32(link.doors.length);
  for (const door of link.doors) {
    const bytes = new TextEncoder().encode(door.name);
    writeU32(bytes.length);
    for (const b of bytes) out.push(b);
    C.elementWrites += bytes.length;
    writeU32(door.funcIndex);
    writeU64(BigInt("0x" + door.signatureHash));
  }
  writeU32(link.funcs.length);
  for (const row of link.funcs) {
    writeU32(row.callees.length);
    for (const c of row.callees) writeU32(c);
    writeU32(row.segments.length);
    for (const s of row.segments) writeU32(s);
  }
  writeU32(link.keptSegments.length);
  for (const s of link.keptSegments) writeU32(s);
  writeU32(link.registry.length);
  for (const row of link.registry) {
    writeU32(row.tag);
    writeU64(BigInt("0x" + row.hash));
  }
  return out;
}

// ---------------------------------------------------------------------------
// The channels.
// ---------------------------------------------------------------------------

function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** The child-mode prune: `--child <baseline|after> <caseJson>`. The parent
 * spawns it with a heap cap and `--expose-gc`; exit 0 = the prune completed
 * under the cap, non-zero = RangeError (or any failure) under it. Prints
 * the result's byte length. */
function childPrune(mode, caseFile) {
  const raw = JSON.parse(readFileSync(caseFile, "utf8"));
  const wasm = Uint8Array.from(Buffer.from(raw.wasm, "base64"));
  if (mode === "baseline") {
    const C = makeBaselineCounters();
    const r = pruneLinkedModuleBaseline(wasm, raw.doors, C);
    return r.wasm.length;
  }
  const r = pruneLinkedModuleDist(wasm, raw.doors);
  return r.wasm.length;
}

function runChild(mode, caseFile, capMB) {
  const proc = spawnSync(
    process.execPath,
    ["--max-old-space-size=" + capMB, "--expose-gc", fileURLToPath(import.meta.url), "--child", mode, caseFile],
    { encoding: "utf8", timeout: 60000 },
  );
  if (proc.status === 0) return { ok: true, out: (proc.stdout || "").trim() };
  return { ok: false, err: (proc.stderr || "").split("\n").filter((l) => l.length > 0).slice(0, 2).join(" | ") || `status ${proc.status}` };
}

/** The child-mode heap sample: `--heap-child <baseline|dist> <caseJson>
 * <runs>`. Samples `process.memoryUsage().heapUsed` immediately around one
 * prune call, `gc()` before the sample and again after, over `runs` rounds,
 * and reports every delta plus the min and the max. The min is the stable
 * floor read (run-to-run noise averages out), the max the
 * uncollected-transient upper read; a GC landing INSIDE the call window
 * reclaims early transients and shrinks that round's delta, so the min can
 * undercount a true peak — the heap-cap bisection is the channel that sees
 * the peak (a cap either holds or throws). */
function childHeap(mode, caseFile, runs) {
  const gc = globalThis.gc;
  if (typeof gc !== "function") throw new Error("the heap child needs --expose-gc");
  const raw = JSON.parse(readFileSync(caseFile, "utf8"));
  const wasm = Uint8Array.from(Buffer.from(raw.wasm, "base64"));
  const deltas = [];
  let floorBytes = Infinity;
  for (let i = 0; i < runs; i++) {
    gc();
    const before = process.memoryUsage().heapUsed;
    if (mode === "baseline") pruneLinkedModuleBaseline(wasm, raw.doors, makeBaselineCounters());
    else pruneLinkedModuleDist(wasm, raw.doors);
    deltas.push(process.memoryUsage().heapUsed - before);
    floorBytes = Math.min(floorBytes, before);
    gc();
  }
  return { mode, runs, deltas, minDeltaBytes: Math.min(...deltas), maxDeltaBytes: Math.max(...deltas), floorBytes };
}

/** The parent's spawn for `--heap-child`: a generous heap (the default —
 * neither side should OOM here, the bisection is the cap channel) and
 * `--expose-gc`. */
function runHeapChild(mode, caseFile, runs) {
  const proc = spawnSync(
    process.execPath,
    ["--expose-gc", fileURLToPath(import.meta.url), "--heap-child", mode, caseFile, String(runs)],
    { encoding: "utf8", timeout: 120000 },
  );
  if (proc.status !== 0) throw new Error(`the heap child (${mode}) failed: ${(proc.stderr || "").split("\n")[0] || `status ${proc.status}`}`);
  return JSON.parse(proc.stdout);
}

/** The cap "holds" when the child passes `times` consecutive runs (GC timing
 * near a knife-edge cap is jittery; a three-pass floor is stable). */
function holdsAt(mode, caseFile, capMB, times) {
  for (let i = 0; i < times; i++) {
    if (!runChild(mode, caseFile, capMB).ok) return false;
  }
  return true;
}

/** Bisect the smallest heap cap (MB) the prune completes under — the floor
 * confirmed with three consecutive passes before it is reported. A
 * knife-edge floor can jitter on a loaded machine (GC timing inside the
 * child): the confirmation walks UP in 2 MB steps, bounded, before it
 * gives up — and the caller records a bounded give-up as the case's named
 * skip, never a dead run. */
function bisectHeap(mode, caseFile) {
  let lo = 8; // known-fail bound (below any node heap that reads the case)
  let hi = 256;
  while (!holdsAt(mode, caseFile, hi, 1)) {
    hi *= 2;
    if (hi > 4096) throw new Error(`no passing cap under 4 GB for ${mode}`);
  }
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (holdsAt(mode, caseFile, mid, 2)) hi = mid;
    else lo = mid;
  }
  if (!holdsAt(mode, caseFile, hi, 3)) {
    let confirmed = false;
    const floorAt = hi;
    for (let step = 0; step < 8 && !confirmed; step++) {
      hi += 2;
      confirmed = holdsAt(mode, caseFile, hi, 3);
    }
    if (!confirmed) throw new Error(`no confirming heap floor within +16 MB of ${floorAt} MB for ${mode} (loaded machine?)`);
  }
  return hi;
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 === 1 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

// ---------------------------------------------------------------------------

async function main() {
  if (args[0] === "--child") {
    const len = childPrune(args[1], args[2]);
    process.stdout.write(String(len));
    return;
  }
  if (args[0] === "--heap-child") {
    process.stdout.write(JSON.stringify(childHeap(args[1], args[2], Number(args[3] ?? HEAP_RUNS))));
    return;
  }

  const calibration = calibrationReading();
  const machine = {
    takenAt: new Date().toISOString(),
    stage: STAGE,
    provenance: PROVENANCE === "" ? undefined : PROVENANCE,
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    cpuModel: (() => {
      const c = os.cpus()[0];
      return c ? c.model : "";
    })(),
    cores: os.availableParallelism(),
    calibration: {
      verdict: calibration.verdict,
      observedMs: calibration.observedMs,
      referenceMs: calibration.referenceMs,
      ratio: calibration.ratio,
    },
    loadavg1mStart: os.loadavg()[0],
    wallRounds: WALL_ROUNDS,
    note: "the walls are interleaved min/p50 over alternating rounds (baseline then dist each round); only ratios and deltas are the verdict when the machine carries parallel jobs — the counters and the heap-cap bisection are the load-independent channels",
  };

  const cases = {};
  const scratch = mkdtempSync(join(tmpdir(), "perfopts2-linkbuf-"));
  try {
    for (const spec of CASES) {
      const c = buildCase(spec);
      const row = { moduleBytes: c.moduleBytes, doors: c.doors };

      // -- channel 1: byte identity (the law) --------------------------------
      const counters = makeBaselineCounters();
      const t0 = performance.now();
      const base = pruneLinkedModuleBaseline(c.wasm, c.doors, counters);
      const tBase0 = performance.now() - t0;
      // The counters above are the single-run allocation shape; the wall loop
      // below runs its own copy so the recorded counts are one run's.
      const wallCounters = makeBaselineCounters();
      const t1 = performance.now();
      const after = pruneLinkedModuleDist(c.wasm, c.doors);
      const tAfter0 = performance.now() - t1;
      row.byteIdentity = bytesEqual(base.wasm, after.wasm);
      if (!row.byteIdentity) {
        const n = Math.min(base.wasm.length, after.wasm.length);
        let firstDivergence = -1;
        for (let i = 0; i < n; i++) {
          if (base.wasm[i] !== after.wasm[i]) {
            firstDivergence = i;
            break;
          }
        }
        throw new Error(
          `${c.name}: BYTE IDENTITY FAILED — baseline ${base.wasm.length}B, after ${after.wasm.length}B, first divergence at ${firstDivergence}`,
        );
      }
      row.prunedFuncs = base.prunedFuncs;
      row.droppedSegments = base.droppedSegments;
      row.resultBytes = after.wasm.length;

      // -- channel 2: allocation shape ---------------------------------------
      row.baselineCounters = counters;
      row.baselineArithmetic = {
        note: "each number[] element is one tagged slot (4 B under V8 pointer compression for the SMI byte values); the recorded counts are the load-independent shape, the heap-cap bisection below measures the heap directly",
        elementWrites: counters.elementWrites,
        elementWritesPerModuleByte: counters.elementWrites / c.moduleBytes,
      };

      // -- channel 3: interleaved wall A/B -----------------------------------
      const baseWalls = [];
      const afterWalls = [];
      for (let r = 0; r < WALL_ROUNDS; r++) {
        const a = performance.now();
        pruneLinkedModuleBaseline(c.wasm, c.doors, wallCounters);
        baseWalls.push(performance.now() - a);
        const b = performance.now();
        pruneLinkedModuleDist(c.wasm, c.doors);
        afterWalls.push(performance.now() - b);
      }
      row.wall = {
        rounds: WALL_ROUNDS,
        baselineMinMs: Math.min(...baseWalls),
        baselineP50Ms: median(baseWalls),
        afterMinMs: Math.min(...afterWalls),
        afterP50Ms: median(afterWalls),
        firstRoundBaselineMs: tBase0,
        firstRoundAfterMs: tAfter0,
      };

      // -- the heap channels (child processes; the case rides a temp file) ---
      if (DO_BISECT || DO_HEAP) {
        const caseFile = join(scratch, `${c.name}.json`);
        writeFileSync(caseFile, JSON.stringify({ wasm: Buffer.from(c.wasm).toString("base64"), doors: c.doors }));
        if (DO_HEAP) {
          const baseHeap = runHeapChild("baseline", caseFile, HEAP_RUNS);
          const afterHeap = runHeapChild("dist", caseFile, HEAP_RUNS);
          row.heapDelta = {
            unit: "bytes of process.memoryUsage().heapUsed moved by one prune call, sampled immediately around it; gc() before every run; min and max over the runs (the min cuts noise, a GC inside the call window can undercount it — the heapCap bisection is the peak read)",
            runs: HEAP_RUNS,
            baseline: { minDeltaBytes: baseHeap.minDeltaBytes, maxDeltaBytes: baseHeap.maxDeltaBytes, floorBytes: baseHeap.floorBytes, deltas: baseHeap.deltas },
            after: { minDeltaBytes: afterHeap.minDeltaBytes, maxDeltaBytes: afterHeap.maxDeltaBytes, floorBytes: afterHeap.floorBytes, deltas: afterHeap.deltas },
          };
        }
        if (DO_BISECT) {
          try {
            row.heapCap = {
              unit: "MB of --max-old-space-size, the smallest cap the prune completes under (1 MB bisection, floor confirmed on a second run)",
              baseline: bisectHeap("baseline", caseFile),
              after: bisectHeap("after", caseFile),
            };
          } catch (err) {
            // The named skip, never a dead run: the identity, counters,
            // heapDelta and walls above all measured; only the cap read
            // failed to confirm (a knife-edge floor on a loaded machine).
            row.heapCap = { skipped: String((err && err.message) || err) };
          }
        }
      }
      cases[c.name] = row;
      process.stdout.write(
        `${c.name}: identity=${row.byteIdentity} module=${c.moduleBytes}B writes=${counters.elementWrites} wall base=${row.wall.baselineMinMs.toFixed(1)}ms after=${row.wall.afterMinMs.toFixed(1)}ms${row.heapDelta ? ` heapDelta base=${(row.heapDelta.baseline.minDeltaBytes / 1048576).toFixed(1)}-${(row.heapDelta.baseline.maxDeltaBytes / 1048576).toFixed(1)}MB after=${(row.heapDelta.after.minDeltaBytes / 1048576).toFixed(1)}-${(row.heapDelta.after.maxDeltaBytes / 1048576).toFixed(1)}MB` : ""}${row.heapCap ? (row.heapCap.skipped !== undefined ? ` heapCap SKIPPED (${row.heapCap.skipped})` : ` heapCap base=${row.heapCap.baseline}MB after=${row.heapCap.after}MB`) : ""}\n`,
      );
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  machine.loadavg1mEnd = os.loadavg()[0];
  const record = { machine, cases };
  writeFileSync(pathResolve(OUT), JSON.stringify(record, null, 1) + "\n");
  process.stdout.write(`record: ${pathResolve(OUT)}\n`);
}

main().catch((err) => {
  process.stderr.write(`${err && err.stack ? err.stack : err}\n`);
  process.exit(1);
});
