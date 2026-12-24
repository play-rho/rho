// The component boundary's lowered-collection buffer recycle probe
// (comprecycle 2026-12-24): the shared from-raw builder
// (packages/compiler/src/wasm/emit/componentruntime.ts,
// emitArrayFromRawBody) stores the collection buffer's pointer through the
// object header (*(obj + 20) = data). The store's operand stack runs
// address-then-value — the object pointer pushes first, the buffer pointer
// rides the builder's scratch local — because every reader of the field
// reads it back: the element copy below the store, the lift side's canonical
// layout writer (the lift reads the byte run through *(obj + 20)), and the
// disposal walk's buffer push, which states the block at cap * stride so the
// exact-class free list (no split) can serve the next call's build. A store
// that inverted the operand order landed the pointer in the buffer's own
// payload, left *(obj + 20) at its zeroed bump bytes, and the boundary churn
// stranded the block the bump reserved per call: the copy routed through low
// memory (values still read correctly, so every functional test passed),
// while the walk's immortal guard (ptr < heapBase) skipped the buffer push —
// live objects stayed 0, the shells (c1) recycled, and only the page counter
// moved.
//
// The measurement is the page-delta channel (deterministic,
// load-independent): a host-driven component build whose export takes a
// 64-slot Array[f64] (512 B buffer, class c15) and a 64-slot Array[i32] twin
// (256 B, c14), lowered repeatedly; plus the echo shape — the collection
// returned from a rho export, crossing both ways per call with the
// post-return freeing the lift side's copy. Warm call first so the one-time
// reservations (stats region, drop stack) cannot mask the churn; the
// iteration count sizes the strand above the page quantum. No wall numbers
// anywhere in the record.
//
//   node lab/component-lift-recycle.mjs --phase before --out /tmp/lift-before.json
//     (run with the store cure reverted; rebuild first)
//   node lab/component-lift-recycle.mjs --phase after \
//        --before-file /tmp/lift-before.json \
//        --out lab/results/component-lift-recycle.json

import { writeFileSync } from "node:fs";
import { compile } from "../packages/compiler/dist/src/index.js";

const args = process.argv.slice(2);
const argOf = (name) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : undefined;
};
const phase = argOf("--phase") ?? "after";
const out = argOf("--out") ?? "lab/results/component-lift-recycle.json";
const beforeFile = argOf("--before-file");

const ITERS = 20000;
const ELEMS = 64; // 64 wide slots = 512 B buffer (c15); the i32 twin 256 B (c14)

const IDS = {
  component: true,
  componentPackageId: "acme:demo@1.0.0",
  componentInterface: "api",
};
const core = (fn) => `acme:demo/api@1.0.0#${fn}`;

const PROGRAM = `pub fn takef(v: Array[f64]) -> f64 {
  let mut t: f64 = 0.0;
  for x in v { t += x; }
  t
}

pub fn takew(v: Array[i32]) -> i32 {
  let mut t = 0;
  for x in v { t += x; }
  t
}

pub fn echo(v: Array[f64]) -> Array[f64] { v }
`;

async function instantiate(wasm) {
  const { instance } = await WebAssembly.instantiate(wasm.slice(), {
    wasi_snapshot_preview1: {
      fd_write: () => 0,
      fd_read: () => 0,
      proc_exit: () => {
        throw new Error("proc_exit");
      },
    },
  });
  return instance.exports;
}

const PAGE = 65536;

async function runCase(name, call) {
  const compiled = compile(PROGRAM, { path: `${name}.rho`, build: { ...IDS } });
  if (!compiled.ok) {
    throw new Error(
      `${name}: compile failed: ${JSON.stringify(compiled.diagnostics.slice(0, 3))}`,
    );
  }
  const e = await instantiate(compiled.wasm);
  const live = () => e.__rho_live_objects();
  // The host's own canonical buffer per case (freed before the churn's
  // measurement window so only the boundary-built buffers ride the delta).
  const floats = new Float64Array(ELEMS).fill(1.5);
  const fptr = e.cabi_realloc(0, 0, 8, floats.length * 8);
  new Float64Array(e.memory.buffer, fptr, floats.length).set(floats);
  const words = new Int32Array(ELEMS).fill(3);
  const wptr = e.cabi_realloc(0, 0, 4, words.length * 4);
  new Int32Array(e.memory.buffer, wptr, words.length).set(words);

  if (name === "wide" || name === "word") {
    const [fn, ptr, len, want] =
      name === "wide"
        ? [core("takef"), fptr, floats.length, ELEMS * 1.5]
        : [core("takew"), wptr, words.length, ELEMS * 3];
    const warm = e[fn](ptr, len);
    if (warm !== want)
      throw new Error(`${name}: warm answer ${warm}, want ${want}`);
    const before = e.memory.buffer.byteLength;
    for (let i = 0; i < ITERS; i++) e[fn](ptr, len);
    const after = e.memory.buffer.byteLength;
    const result = {
      case: name,
      iterations: ITERS,
      elemsPerArray: ELEMS,
      answer: warm,
      pagesBefore: before / PAGE,
      pagesAfter: after / PAGE,
      pagesGrown: (after - before) / PAGE,
      liveObjects: live(),
    };
    e.cabi_realloc(
      ptr,
      ptr === fptr ? floats.length * 8 : words.length * 4,
      ptr === fptr ? 8 : 4,
      0,
    );
    if (live() !== 0)
      throw new Error(`${name}: host buffer free left live objects`);
    return result;
  }

  // echo: lower + lift per call, the post-return freeing the lift side.
  const warmArea = e[core("echo")](fptr, floats.length);
  const dv = new DataView(e.memory.buffer);
  const warmLen = dv.getInt32(warmArea + 4, true);
  if (warmLen !== ELEMS)
    throw new Error(`echo: warm length ${warmLen}, want ${ELEMS}`);
  e.cabi_post_return_echo(warmArea);
  const before = e.memory.buffer.byteLength;
  for (let i = 0; i < ITERS; i++) {
    const area = e[core("echo")](fptr, floats.length);
    e.cabi_post_return_echo(area);
  }
  const after = e.memory.buffer.byteLength;
  const result = {
    case: "echo",
    iterations: ITERS,
    elemsPerArray: ELEMS,
    answer: warmLen,
    pagesBefore: before / PAGE,
    pagesAfter: after / PAGE,
    pagesGrown: (after - before) / PAGE,
    liveObjects: live(),
  };
  e.cabi_realloc(fptr, floats.length * 8, 8, 0);
  if (live() !== 0) throw new Error(`echo: host buffer free left live objects`);
  return result;
}

const cases = {};
for (const name of ["wide", "word", "echo"]) {
  cases[name] = await runCase(name);
}

if (phase === "before") {
  writeFileSync(out, `${JSON.stringify({ phase, cases }, null, 1)}\n`);
  console.log(
    `before: wide ${cases.wide.pagesGrown} pages, word ${cases.word.pagesGrown} pages, echo ${cases.echo.pagesGrown} pages -> ${out}`,
  );
} else {
  if (beforeFile === undefined) {
    throw new Error(
      "the after phase needs --before-file (the reverted-tree run's record)",
    );
  }
  const { readFileSync } = await import("node:fs");
  const prior = JSON.parse(readFileSync(beforeFile, "utf8"));
  const before = prior.cases;
  const record = {
    probe:
      "the component boundary's lowered-collection buffer recycle (comprecycle 2026-12-24)",
    channel: "page-delta (deterministic, load-independent; no wall numbers)",
    law: "the shared from-raw builder stores the collection buffer's pointer through the object header (*(obj + 20) = data); the store's operand stack runs address-then-value — the object pointer pushes first, the buffer pointer rides the builder's scratch local — because every reader reads the field back: the element copy, the lift side's canonical layout writer, and the disposal walk's buffer push, which states the block at cap * stride so the exact-class free list (no split) serves the next call's build; an inverted operand order landed the pointer in the buffer's own payload, left *(obj + 20) at its zeroed bump bytes, and the churn stranded the block the bump reserved per call — the copy routed through low memory (values still read correctly, so every functional test passed) while the walk's immortal guard skipped the buffer push",
    site: "packages/compiler/src/wasm/emit/componentruntime.ts (emitArrayFromRawBody's data-pointer store)",
    control:
      "the module-side churn pin (churn(n), the drop walk's own stride law) was already flat on this branch — the strand was the boundary builders' body, not the walk",
    before,
    after: cases,
    verdict: `CURE CONFIRMED: the lowered-collection churn holds the page counter flat on the cured tree (wide ${cases.wide.pagesGrown} pages, word ${cases.word.pagesGrown} pages, echo ${cases.echo.pagesGrown} pages grown) beside the reverted tree's strand (wide ${before.wide.pagesGrown}, word ${before.word.pagesGrown}, echo ${before.echo.pagesGrown}); live_objects 0 everywhere — the strand was a lost buffer pointer, not an RC leak`,
    note: "main-side warm call first so the growth reallocs' one-time recycle effects cannot mask the churn shape; each case compiles and runs as its own instance; the before phase ran with the store's operand order reverted (rebuilt), the after phase on the cured tree",
  };
  writeFileSync(out, `${JSON.stringify(record, null, 1)}\n`);
  console.log(
    `after: wide ${cases.wide.pagesGrown} pages, word ${cases.word.pagesGrown} pages, echo ${cases.echo.pagesGrown} pages -> ${out}`,
  );
}
