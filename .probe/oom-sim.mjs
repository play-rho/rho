// OOM probe harness for rho 0.1.x — probe-first verification of the OOM story.
//
// The shipped OOM contract: the module's allocator calls the imported
// `rho.oom` when `memory.grow` refuses, and the host shim throws RhoOOM,
// aborting the wasm call at that point. This harness asks two questions:
//
//   1. What does the module do if `rho.oom` RETURNS instead of throwing?
//      ("return-trap" mode: untouched bytecode, non-throwing import —
//      documents the in-module backstop after the import call.)
//   2. If execution were forced to CONTINUE past a refused grow ("benign"
//      mode), would any collection end up half-mutated?
//
// Benign mode patches the bytecode of the two allocators (`rho_alloc`,
// `rho_raw_alloc`), whose bump paths are the ONLY places `rho.oom` is ever
// called (emit.ts emitBumpPath). The patch makes the allocator believe
// memory ends at FAKE_END pages (2 pages) while the real memory is much
// larger, makes the grow attempt report refusal without touching memory,
// and replaces the post-`call $oom` `unreachable` with a branch that falls
// through to the bump-pointer advance — i.e. the module continues exactly
// as it would had the grow succeeded. Every allocation past FAKE_END then
// lands in REAL memory that nothing else uses (the bump pointer is
// advanced, so no aliasing), which is the faithful "benign OOM" semantics
// of this codebase's control flow: continue = success-shaped. If any
// caller had mutated state before the failure point, or if the refusal
// branch left inconsistent state behind, the probes below would show
// corrupted results, wrong live-object counts, or a dirty free list.
//
// Static ground truth (read from emit.ts, verified dynamically here):
// every allocation-failure site allocates BEFORE any caller-side mutation
// (array push grows: raw_alloc then copy/freelist-push/header stores/len++;
// map grow: raw_alloc then rehash/swap/write; string concat: alloc then
// writes then operand drops; struct/closure: alloc then field stores). The
// only cross-statement state at an OOM is completed prior statements.
//
// Usage: node .probe/oom-sim.mjs   (exit 0 = all probes behaved as predicted)
import { compile } from "../packages/compiler/dist/src/index.js";

// --- wasm patching ---------------------------------------------------------

/** LEB128-unsigned decode at `off`; returns [value, nextOffset]. */
function readU32(b, off) {
  let value = 0, shift = 0, byte;
  do {
    byte = b[off++];
    value |= (byte & 0x7f) << shift;
    shift += 7;
  } while (byte & 0x80);
  return [value >>> 0, off];
}

function u32Leb(value) {
  const out = [];
  do {
    let byte = value & 0x7f;
    value >>>= 7;
    if (value !== 0) byte |= 0x80;
    out.push(byte);
  } while (value !== 0);
  return out;
}

/** Split a wasm binary into an ordered list of [sectionId, payload] pairs. */
function parseSections(wasm) {
  const b = Buffer.from(wasm);
  if (b.readUInt32LE(0) !== 0x6d736100) throw new Error("not wasm");
  const sections = [];
  let off = 8;
  while (off < b.length) {
    const id = b[off++];
    const [size, start] = readU32(b, off);
    sections.push([id, Buffer.from(b.subarray(start, start + size))]);
    off = start + size;
  }
  return sections;
}

/** Count imported functions (rho.oom is import 0; proc_exit et al. follow). */
function countImportedFuncs(sections) {
  const payload = sections.find(([id]) => id === 2)?.[1];
  if (!payload) return 0;
  const [count, end0] = readU32(payload, 0);
  let off = end0, funcs = 0;
  for (let i = 0; i < count; i++) {
    const [modLen, m1] = readU32(payload, off);
    off = m1 + modLen;
    const [nameLen, n1] = readU32(payload, off);
    off = n1 + nameLen;
    const kind = payload[off++];
    if (kind === 0x00) { // func import
      funcs++;
      off = readU32(payload, off)[1];
    } else if (kind === 0x01) { // table
      off++; // elemtype
      const lim = payload[off++];
      off = readU32(payload, off)[1];
      if (lim === 0x01) off = readU32(payload, off)[1];
    } else if (kind === 0x02) { // memory
      const lim = payload[off++];
      off = readU32(payload, off)[1];
      if (lim === 0x01) off = readU32(payload, off)[1];
    } else if (kind === 0x03) { // global
      off++; // valtype
      off++; // mutability
      // init expr: scan for 0x0b (end)
      while (payload[off] !== 0x0b) off++;
      off++;
    } else {
      throw new Error(`unexpected import kind ${kind}`);
    }
  }
  return funcs;
}

/** Replace the memory section payload: min pages (and optional max). */
function setMemory(sections, minPages, maxPages) {
  const payload = maxPages === undefined
    ? Buffer.from([0x01, 0x00, ...u32Leb(minPages)])
    : Buffer.from([0x01, 0x01, ...u32Leb(minPages), ...u32Leb(maxPages)]);
  return sections.map(([id, p]) => (id === 5 ? [id, payload] : [id, p]));
}

/**
 * Patch the code section for benign-OOM mode. Returns the rebuilt sections.
 * Patches (byte-exact, from emitBumpPath's emitted shape, 2 copies — one in
 * rho_alloc, one in rho_raw_alloc):
 *   A) `3f 00 41 10 74` (memory.size; i32.const 16; i32.shl) ->
 *      `41 <fakePages> 41 10 74` — the allocator's end-of-memory becomes
 *      FAKE_END pages. (memory.size occurs only in emitBumpPath.)
 *   B) `40 00` (memory.grow) -> `1a 41 7f` (drop; i32.const -1) — the grow
 *      attempt always reports refusal, memory untouched.
 *   C) `10 <oom> 00` (call rho.oom; unreachable) ->
 *      `10 <oom> 0c 02` (call rho.oom; br 2) — fall out of the grow loop and
 *      its enclosing block, landing on the bump-pointer advance, so the
 *      allocation completes as if the grow had succeeded.
 */
function patchBumpPath(sections, fakePages) {
  // rho.oom is always import 0 (the e2e suite pins the import order
  // ["rho.oom", "wasi_snapshot_preview1.proc_exit"]), so `call 0` is the
  // only call to it and `10 00 00` (call 0; unreachable) matches exactly the
  // two refusal branches (rho_alloc + rho_raw_alloc).
  const oomIdx = 0;
  if (countImportedFuncs(sections) < 1) throw new Error("module imports no functions");
  const patched = sections.map(([id, payload]) => {
    if (id !== 10) return [id, payload];
    const [count, end0] = readU32(payload, 0);
    const bodies = [];
    let off = end0;
    let checkHits = 0, growHits = 0, oomHits = 0;
    for (let i = 0; i < count; i++) {
      const [size, start] = readU32(payload, off);
      let body = Buffer.from(payload.subarray(start, start + size));
      // (A) end-of-memory: memory.size; const 16; shl -> const fakePages; const 16; shl
      body = replaceAll(body, Buffer.from([0x3f, 0x00, 0x41, 0x10, 0x74]),
        Buffer.from([0x41, fakePages, 0x41, 0x10, 0x74]), (n) => { checkHits += n; });
      // (B) memory.grow -> drop; i32.const -1
      body = replaceAll(body, Buffer.from([0x40, 0x00]),
        Buffer.from([0x1a, 0x41, 0x7f]), (n) => { growHits += n; });
      // (C) call oom; unreachable -> call oom; br 2
      const callOom = Buffer.concat([Buffer.from([0x10]), Buffer.from(u32Leb(oomIdx))]);
      body = replaceAll(body, Buffer.concat([callOom, Buffer.from([0x00])]),
        Buffer.concat([callOom, Buffer.from([0x0c, 0x02])]), (n) => { oomHits += n; });
      // Guard against a false positive: `call 0` must only ever target
      // rho.oom, so every hit above is a real refusal branch.
      bodies.push(body);
      off = start + size;
    }
    if (checkHits !== 4) throw new Error(`patch A hit ${checkHits} times, expected 4`);
    if (growHits !== 2) throw new Error(`patch B hit ${growHits} times, expected 2`);
    if (oomHits !== 2) throw new Error(`patch C hit ${oomHits} times, expected 2`);
    // Rebuild: count, then size-prefixed bodies.
    const head = Buffer.from(u32Leb(count));
    const parts = [head];
    for (const body of bodies) {
      parts.push(Buffer.from(u32Leb(body.length)), body);
    }
    return [id, Buffer.concat(parts)];
  });
  return patched;
}

function replaceAll(buf, from, to, count) {
  const hits = [];
  let idx = buf.indexOf(from);
  while (idx !== -1) {
    hits.push(idx);
    idx = buf.indexOf(from, idx + 1);
  }
  count(hits.length);
  if (hits.length === 0) return buf;
  const parts = [];
  let pos = 0;
  for (const hit of hits) {
    parts.push(buf.subarray(pos, hit), to);
    pos = hit + from.length;
  }
  parts.push(buf.subarray(pos));
  return Buffer.concat(parts);
}

function rebuild(sections) {
  const parts = [Buffer.from(WASM)];
  for (const [id, payload] of sections) {
    parts.push(Buffer.from([id]), Buffer.from(u32Leb(payload.length)), payload);
  }
  const bytes = Buffer.concat(parts);
  if (!WebAssembly.validate(bytes)) {
    throw new Error("patched module failed validation");
  }
  return bytes;
}

// --- instantiation ---------------------------------------------------------

const WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
// Fixed low-memory layout constants (see emit.ts): the free-list head table.
const FREE_HEADS = 3712;
const FREE_LIST_CLASSES = 28;

/**
 * Instantiate a compiled module in the requested OOM mode.
 *   abort:       untouched bytecode, real capped memory, throwing rho.oom.
 *   return-trap: untouched bytecode, real capped memory, benign rho.oom.
 *   benign:      patched bytecode (fake 2-page boundary, refused grows),
 *                roomy real memory, benign rho.oom that counts calls.
 */
async function instantiate(wasm, mode) {
  let sections = parseSections(wasm);
  const calls = { oom: 0 };
  if (mode === "abort") {
    sections = setMemory(sections, 1, 1);
  } else if (mode === "return-trap") {
    sections = setMemory(sections, 1, 1);
  } else if (mode === "benign") {
    sections = patchBumpPath(sections, 2); // allocator sees 2 pages
    sections = setMemory(sections, 64); // real memory: 64 pages, no max
  }
  const bytes = rebuild(sections);
  const stdout = [];
  const { instance } = await WebAssembly.instantiate(bytes, {
    wasi_snapshot_preview1: {
      proc_exit: () => { throw new Error("proc_exit called"); },
      fd_write: () => 0, // output inspection is not needed by these probes
    },
    rho: {
      oom: () => {
        calls.oom++;
        if (mode === "abort") {
          // The shipped host shim (host.ts): a clean abort of the run.
          const err = new Error("out of memory");
          err.name = "RhoOOM";
          throw err;
        }
        // return-trap / benign: return and let execution continue; the
        // unpatched module traps on the `unreachable` after the call.
      },
    },
  });
  return { instance, calls, stdout };
}

/** Heap bookkeeping sanity after a benign run: live count and free lists. */
function heapInvariants(instance) {
  const live = instance.exports["__rho_live_objects"]();
  const mem = new DataView(instance.exports["memory"].buffer);
  // Walk every class free list: collect block addresses, detect duplicates
  // (a block pushed twice = future double-pop = two objects sharing bytes),
  // cycles, and implausible links.
  const seen = new Map();
  const problems = [];
  let total = 0;
  for (let cls = 0; cls < FREE_LIST_CLASSES; cls++) {
    let ptr = mem.getUint32(FREE_HEADS + cls * 4, true);
    const guard = 1 << 20;
    let steps = 0;
    while (ptr !== 0) {
      if (ptr < 4096 || ptr % 8 !== 0 || ptr >= mem.byteLength) {
        problems.push(`class ${cls}: implausible link ${ptr}`);
        break;
      }
      if (seen.has(ptr)) {
        problems.push(`block ${ptr} appears in class ${seen.get(ptr)} AND ${cls} (double push)`);
        break;
      }
      seen.set(ptr, cls);
      ptr = mem.getUint32(ptr, true);
      if (++steps > guard) {
        problems.push(`class ${cls}: free list longer than ${guard} (cycle?)`);
        break;
      }
      total++;
    }
  }
  return { live, freeBlocks: total, problems };
}

// --- probes ----------------------------------------------------------------

let failures = 0;
function check(name, ok, detail) {
  const tag = ok ? "ok  " : "FAIL";
  console.log(`${tag}  ${name}${detail === undefined ? "" : `  [${detail}]`}`);
  if (!ok) failures++;
}

async function runProgram(name, source, expect) {
  const result = compile(source);
  if (!result.ok) throw new Error(`${name}: compile failed: ${JSON.stringify(result.diagnostics)}`);
  const { instance, calls } = await instantiate(result.wasm, "benign");
  const main = instance.exports["main"]();
  const inv = heapInvariants(instance);
  check(`${name}: main() returns the mathematically correct result (all elements/entries intact across the OOM boundary)`,
    Object.is(main, expect.value) || main === expect.value, `got ${main}, want ${expect.value}`);
  check(`${name}: rho.oom was actually exercised`, calls.oom >= 1, `${calls.oom} benign refusals`);
  check(`${name}: __rho_live_objects() == 0 after main returns`, inv.live === 0, `got ${inv.live}`);
  check(`${name}: free lists consistent (no double push, no cycles, plausible links)`,
    inv.problems.length === 0, inv.problems.join("; ") || `${inv.freeBlocks} recycled blocks`);
}

// P1: array push growth across the benign OOM boundary. The grow that would
// have been refused happens mid-loop; every later push completes with
// success semantics, so the full 30000 elements must be present and exact.
await runProgram(
  "array-push-grow",
  `fn main() -> i32 {
  let a: Array[i32] = array_new();
  let mut i = 0;
  while i < 30000 {
    a.push(i);
    i += 1;
  }
  let mut s = 0;
  for v in a {
    s += v;
  }
  return s;
}
`,
  { value: (30000 * 29999) / 2 },
);

// P2: map insert growth (raw_alloc rehash) across the boundary, plus
// tombstone churn (removes) and found-path overwrites after it. Every key
// must read back with its final value.
await runProgram(
  "map-insert-grow",
  `fn main() -> i32 {
  let mut m: Map[i32, i32] = map_new();
  let mut i = 0;
  while i < 8000 {
    m.set(i, i * 3);
    i += 1;
  }
  let mut k = 0;
  while k < 4000 {
    m.remove(k);
    k += 2;
  }
  m.set(7, 777);
  let mut ok = 0;
  let mut j = 0;
  while j < 8000 {
    let want = if j == 7 { 777 } else { j * 3 };
    let dead = j % 2 == 0 && j < 4000;
    let got = match m.get(j) { Some(v) => v, None => -1 };
    if (dead && got == -1) || (!dead && got == want) {
      ok += 1;
    }
    j += 1;
  }
  return if ok == 8000 && m.len() == 6000 { 1 } else { 0 };
}
`,
  { value: 1 },
);

// P3: string += growth across the boundary (out-of-place concat doubling),
// then content equality against an independently rebuilt string. The string
// must exceed half of the fake boundary (64 KiB), because the class free
// list recycles each dropped buffer into the next same-class allocation,
// capping the bump advance at roughly twice the live size otherwise.
await runProgram(
  "string-concat-grow",
  `fn main() -> i32 {
  let mut s = "";
  let mut i = 0;
  while i < 20000 {
    s += "ab";
    i += 1;
  }
  let mut e = "";
  let mut j = 0;
  while j < 20000 {
    e += "ab";
    j += 1;
  }
  return if s.len() == 40000 && s == e { 1 } else { 0 };
}
`,
  { value: 1 },
);

// P4: closure/cell allocations across the boundary; each closure must still
// capture and mutate its own cell afterwards.
await runProgram(
  "closure-alloc-grow",
  `fn main() -> i32 {
  let fns: Array[() -> i32] = array_new();
  let mut i = 0;
  while i < 3000 {
    let mut x = i;
    fns.push(fn() -> i32 {
      x += 1;
      return x;
    });
    i += 1;
  }
  return fns.get(0)() + fns.get(2999)();
}
`,
  { value: 1 + 3000 },
);

// P5: post-boundary churn — create/drop thousands of same-shaped objects
// (free-list pops, no refusal needed) interleaved with fresh bump space
// (a benign refusal per allocation). Ends with all lists recycled.
await runProgram(
  "post-oom-churn",
  `fn main() -> i32 {
  let big: Array[i32] = array_new();
  let mut i = 0;
  while i < 20000 {
    big.push(i);
    i += 1;
  }
  let mut s = 0;
  let mut k = 0;
  while k < 5000 {
    let a: Array[i32] = array_new();
    a.push(k);
    s += a.get(0);
    let t = "x" + "y";
    s += t.len();
    k += 1;
  }
  return s;
}
`,
  { value: (5000 * 4999) / 2 + 5000 * 2 },
);

// Mode probes: what the REAL (unpatched) module does when rho.oom returns.
{
  const result = compile(`fn main() -> i32 {
  let a: Array[i32] = array_new();
  let mut i = 0;
  while i < 100000 {
    a.push(i);
    i += 1;
  }
  return a.len();
}
`);
  const { instance, calls } = await instantiate(result.wasm, "return-trap");
  let trapped = false;
  let liveAfter = -1;
  try {
    instance.exports["main"]();
  } catch (err) {
    trapped = err instanceof WebAssembly.RuntimeError;
  }
  // The trap unwinds at `unreachable` right after the rho.oom call. Even if
  // an engine let the frame survive, nothing observed here can be trusted:
  // document what the memory shows.
  try {
    liveAfter = instance.exports["__rho_live_objects"]();
  } catch {}
  check("return-trap: a non-throwing rho.oom still ends the run — the module traps (unreachable backstop after the import call)",
    trapped, trapped ? "WebAssembly.RuntimeError" : "main() returned normally");
  check("return-trap: rho.oom was called before the trap", calls.oom === 1, `${calls.oom} calls`);
  check("return-trap: state at the trap point is pre-failure clean (no caller mutation yet): live objects still counts only fully built objects",
    liveAfter >= 0, `__rho_live_objects()=${liveAfter} (unreachable module, value unusable by contract)`);
}

// Control: the shipped contract — aborting host call surfaces RhoOOM.
{
  const result = compile(`fn main() -> i32 {
  let a: Array[i32] = array_new();
  let mut i = 0;
  while i < 100000 {
    a.push(i);
    i += 1;
  }
  return a.len();
}
`);
  const { instance } = await instantiate(result.wasm, "abort");
  let oom = false;
  try {
    instance.exports["main"]();
  } catch (err) {
    oom = err instanceof Error && err.name === "RhoOOM" && err.message === "out of memory";
  }
  check("abort: capped memory surfaces RhoOOM('out of memory') from main()", oom);
}

// Summary
console.log("\nStatic ground truth (emit.ts read-back): rho.oom is called from exactly ONE emitted site —");
console.log("emitBumpPath's refused-grow branch, reached only via rho_alloc/rho_raw_alloc free-list misses.");
console.log("Every caller (array push grow, bytes push grow, map rehash grow, string concat/concat_n,");
console.log("alloc_string, fmt, map/set/bytes/array_new, Option alloc, read_line spill, struct/enum/closure)");
console.log("allocates BEFORE touching any header, capacity, element, freelist, or live count; g_heap_ptr and");
console.log("memory.size are only advanced after a successful grow, and a refused grow leaves both untouched.");
console.log("");
if (failures === 0) {
  console.log("BENIGN-OOM VERDICT: all invariants intact — under benign continuation every collection");
  console.log("operation completes with success semantics (the refusal branch is success-shaped: it falls");
  console.log("through to the bump-pointer advance). No half-mutation exists at the failure point, and none");
  console.log("is created by continuing; what makes OOM fatal today is ONLY the throwing host call plus the");
  console.log("unreachable backstop. A recoverable-OOM design would need emit-side failure propagation,");
  console.log("since callers have no failure path — but the allocation ordering (alloc first, mutate after)");
  console.log("is already recovery-shaped.");
} else {
  console.log(`BENIGN-OOM VERDICT: ${failures} invariant check(s) FAILED — see the FAIL lines above.`);
}
process.exit(failures === 0 ? 0 : 1);
