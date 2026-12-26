/**
 * The module-surface contract corpus, shared by the browser legs.
 *
 * The compiled modules, the boundary value plans, the tagged-value transport
 * and the assertion helpers are engine-independent: the Chrome leg (the CDP
 * driver, tools/browser-contract.test.mjs), the Safari leg (safaridriver)
 * and the Firefox leg (geckodriver, tools/browser-contract-firefox.test.mjs)
 * must assert exactly the same things about exactly the same reports, so the
 * plans and their mirrors live here once and every driver imports them.
 * Only the transports differ per browser; this file carries none of them.
 *
 * Everything here is compiled and built at import time through the real
 * pipeline (the same cost one leg paid before the split); the file is not a
 * test — it matches no `tools/*.test.mjs` glob, so the fast suite never
 * sweeps it in, and importing it does no driving of any browser.
 */

import assert from "node:assert/strict";
import { build as esbuildBuild } from "esbuild";
import { fileURLToPath } from "node:url";
import {
  compile,
  TRAP_RECORD_ADDR,
} from "../packages/compiler/dist/src/index.js";

/** Compile through the real pipeline and hand back the exact wasm bytes. */
export function compileOk(source) {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed:\n${result.diagnostics.map((d) => d.message).join("\n")}`,
  );
  assert.equal(result.rcVerify?.ok, true, "RC balance verification failed");
  return result.wasm;
}

// --- JSON-safe value transport between Node and a page ---------------------
//
// The bridges serialize with JSON, which has no NaN, no -0.0, no bigint and
// no i64. Every value crossing them goes through a tag:
//
//   i32/byte/bool  plain numbers (bool arrives as 0/1, the raw wasm ABI)
//   i64            decimal string, rebuilt as a bigint on the far side
//   f32/f64        decimal string of the IEEE-754 bit pattern, so NaN,
//                  ±0.0 and the subnormals survive bit-exactly
//   unit           ["unit", null], decoded as undefined

const f64Bits = (v) => {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setFloat64(0, v);
  return dv.getBigUint64(0).toString();
};
const f32Bits = (v) => {
  const dv = new DataView(new ArrayBuffer(4));
  dv.setFloat32(0, v);
  return dv.getUint32(0).toString();
};
const f64FromBits = (s) => {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setBigUint64(0, BigInt(s));
  return dv.getFloat64(0);
};
const f32FromBits = (s) => {
  const dv = new DataView(new ArrayBuffer(4));
  dv.setUint32(0, Number(BigInt(s)));
  return dv.getFloat32(0);
};

// Tagged arguments; the tags tell the page how to rebuild the exact value.
// The corpus's plans carry them pre-built; the legs that hand-write a few
// ops (the trap plans) import the constructors instead of re-spelling the
// tag shapes.
export const i32 = (v) => ["i32", v];
export const i64 = (v) => ["i64", v.toString()];
export const f64 = (v) => ["f64", f64Bits(v)];
export const f32 = (v) => ["f32", f32Bits(Math.fround(v))]; // the wasm param conversion, pre-applied
export const byte = (v) => ["byte", v];
export const bool = (v) => ["bool", v];

/** Decode a tagged result the page read back out of the instance. */
export function decodeResult([t, v]) {
  if (t === "f64") return f64FromBits(v);
  if (t === "f32") return f32FromBits(v);
  if (t === "i64") return BigInt(v);
  if (t === "unit") return undefined;
  return v; // i32, byte and bool arrive as plain numbers
}

/** Float equality with the JS-API special cases kept intact (the Node leg's rule). */
export const numEq = (a, b) =>
  Object.is(a, b) || (Number.isNaN(a) && Number.isNaN(b));

export const b64 = (bytes) => Buffer.from(bytes).toString("base64");

/** The Node-side reader for the trap record (same layout, same constants). */
export function nodeTrapRecord(instance) {
  const view = new DataView(instance.exports.memory.buffer);
  return {
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getInt32(TRAP_RECORD_ADDR + 8, true),
    offset: view.getInt32(TRAP_RECORD_ADDR + 12, true),
  };
}

// --- The modules, one per boundary group ------------------------------------
//
// Library builds (no main): nothing imports, so every module loads with
// the empty import object in the page — which is itself part of the
// section-1 contract.

// Integers: add/mul-shape arithmetic, an ordering shape, i64 identity.
const INTS_SOURCE = `pub fn add32(a: i32, b: i32) -> i32 {
  a + b
}

pub fn cmp32(a: i32, b: i32) -> i32 {
  if a < b {
    -1
  } else {
    if a > b {
      1
    } else {
      0
    }
  }
}

pub fn wideId(v: i64) -> i64 {
  v
}

pub fn add64(a: i64, b: i64) -> i64 {
  a + b
}
`;

// Floats: a sign-shape over f64, an f64->i32 classifier, and f32/f64
// arithmetic whose mirrors are Math.fround and plain JS multiplication.
const FLOATS_SOURCE = `pub fn fabs(v: f64) -> f64 {
  if v < 0.0 {
    -v
  } else {
    v
  }
}

pub fn zeroSign(v: f64) -> i32 {
  if v == 0.0 {
    if 1.0 / v < 0.0 {
      -1
    } else {
      1
    }
  } else {
    0
  }
}

pub fn f32half(v: f32) -> f32 {
  v * 0.5
}
`;

// The remaining boundary shapes: the byte wrap, the bool pair, the unit.
const SMALL_SOURCE = `pub fn byteAdd(a: byte, b: byte) -> byte {
  a + b
}

pub fn notb(v: bool) -> bool {
  !v
}

pub fn mark() {
}
`;

// The trapping shape: `raw` indexes a two-element array with the raw input
// and traps for everything outside {0, 1}; `elem` masks with & 3 and can
// never trap, so it proves the instance still computes after traps.
const TRAP_SOURCE = `pub fn raw(i: i32) -> i32 {
  let mut arr: Array[i32] = Array.new();
  arr.push(1);
  arr.push(2);
  arr.get(i)
}

pub fn elem(a: i32) -> i32 {
  let mut arr: Array[i32] = Array.new();
  arr.push(10);
  arr.push(20);
  arr.push(30);
  arr.push(40);
  arr.get(a & 3)
}
`;

// Heap growth: `sumTo` allocates an n-element array on the instance's own
// heap before summing, so its footprint is proportional to the input.
const INSTANCES_SOURCE = `pub fn sumTo(n: i32) -> i64 {
  let mut arr: Array[i64] = Array.new();
  let mut k: i64 = 1;
  while k <= n as i64 {
    arr.push(k);
    k += 1;
  }
  let mut sum: i64 = 0;
  let mut i = 0;
  while i < arr.len() {
    sum += arr.get(i);
    i += 1;
  }
  sum
}

pub fn inc(delta: i32) -> i32 {
  delta + 1
}

pub fn raw(i: i32) -> i32 {
  let mut arr: Array[i32] = Array.new();
  arr.push(1);
  arr.push(2);
  arr.get(i)
}
`;

// The empty-import-object group (same shapes the Node leg pins).
const QUIET_SOURCE = "fn main() {\n}\n";
const ALLOC_SOURCE =
  "fn main() {\n  let mut a: Array[i32] = Array.new();\n  a.push(5);\n  a.push(6);\n}\n";
const LIB_SOURCE = "pub fn add(a: i32, b: i32) -> i32 {\n  a + b\n}\n";
const STATUS_SOURCE = "fn main() -> i32 {\n  7\n}\n";

// --- The compiled modules ----------------------------------------------------
//
// Compiled once, in Node, through the real pipeline; the same bytes go to
// Chrome, Safari and Firefox. The plans and the assertion helpers below are
// engine-independent: all legs must assert exactly the same things about
// exactly the same reports.

export const intsWasm = compileOk(INTS_SOURCE);
export const floatsWasm = compileOk(FLOATS_SOURCE);
export const smallWasm = compileOk(SMALL_SOURCE);
export const trapWasm = compileOk(TRAP_SOURCE);
export const instancesWasm = compileOk(INSTANCES_SOURCE);
export const quietWasm = compileOk(QUIET_SOURCE);
export const allocWasm = compileOk(ALLOC_SOURCE);
export const libWasm = compileOk(LIB_SOURCE);
export const statusWasm = compileOk(STATUS_SOURCE);

// --- The boundary value plans ------------------------------------------------
//
// The same value classes the Node fuzz uses, trimmed to a solid
// representative set (60 clean calls total across the three groups).
// i32 entries may exceed the range on the JS side: the wasm JS API
// converts them with ToInt32, and the mirrors normalize the same way
// (`| 0`) so both sides always see identical bits.

const INT_ROWS = [];
const add32 = (a, b) => ({
  fn: "add32",
  args: [i32(a), i32(b)],
  res: "i32",
  expect: ((a | 0) + (b | 0)) | 0,
});
INT_ROWS.push(add32(0, 0)); // 0
INT_ROWS.push(add32(1, 1)); // 2
INT_ROWS.push(add32(-1, -1)); // -2
INT_ROWS.push(add32(2147483647, 1)); // INT32_MAX + 1 wraps to INT32_MIN
INT_ROWS.push(add32(-(2 ** 31), -1)); // INT32_MIN - 1 wraps to INT32_MAX
INT_ROWS.push(add32(2147483647, 2147483647)); // -2
INT_ROWS.push(add32(2 ** 31, 0)); // ToInt32(2**31) = INT32_MIN
INT_ROWS.push(add32(-(2 ** 31) - 1, 1)); // ToInt32 = INT32_MAX; + 1 wraps to INT32_MIN

const cmp32 = (a, b) => {
  const x = a | 0;
  const y = b | 0;
  return {
    fn: "cmp32",
    args: [i32(a), i32(b)],
    res: "i32",
    expect: x < y ? -1 : x > y ? 1 : 0,
  };
};
INT_ROWS.push(cmp32(0, 1));
INT_ROWS.push(cmp32(1, 0));
INT_ROWS.push(cmp32(1, 1));
INT_ROWS.push(cmp32(-(2 ** 31), 2147483647));
INT_ROWS.push(cmp32(2147483647, -(2 ** 31)));
INT_ROWS.push(cmp32(2 ** 31, -(2 ** 31))); // both ToInt32 to INT32_MIN: equal

const I64_EDGES = [
  0n,
  1n,
  -1n,
  (1n << 63n) - 1n, // i64.MAX
  -(1n << 63n), // i64.MIN
  1n << 32n,
  1234567890123456789n,
];
for (const v of I64_EDGES) {
  INT_ROWS.push({ fn: "wideId", args: [i64(v)], res: "i64", expect: v });
}
const add64 = (a, b) => ({
  fn: "add64",
  args: [i64(a), i64(b)],
  res: "i64",
  expect: BigInt.asIntN(64, a + b),
});
INT_ROWS.push(add64(0n, 0n));
INT_ROWS.push(add64(1n, -1n));
INT_ROWS.push(add64((1n << 63n) - 1n, 1n)); // MAX + 1 wraps to MIN
INT_ROWS.push(add64(-(1n << 63n), -1n)); // MIN - 1 wraps to MAX
INT_ROWS.push(add64((1n << 63n) - 1n, (1n << 63n) - 1n)); // MAX + MAX = -2
INT_ROWS.push(add64(1n << 32n, 1234567890123456789n));

const FLOAT_ROWS = [];
const F64_EDGES = [
  NaN,
  Infinity,
  -Infinity,
  0.0,
  -0.0,
  5e-324,
  -5e-324,
  1.5,
  -2.25,
];
for (const v of F64_EDGES) {
  // The body is `if v < 0.0 { -v } else { v }`: sign-flipping only on the
  // strictly-negative side, so -0.0 and NaN flow through untouched.
  FLOAT_ROWS.push({
    fn: "fabs",
    args: [f64(v)],
    res: "f64",
    expect: v < 0 ? -v : v,
    float: true,
  });
}
for (const v of [NaN, Infinity, -Infinity, 0.0, -0.0, 1.5, -2.25]) {
  // zeroSign classifies signed zero through `1.0 / v` (float division by a
  // zero float is not a wasm trap — it gives ±Infinity).
  const sign = v === 0 ? (1 / v < 0 ? -1 : 1) : 0;
  FLOAT_ROWS.push({ fn: "zeroSign", args: [f64(v)], res: "i32", expect: sign });
}
for (const v of [
  0.5,
  1.5,
  -0.0,
  Infinity,
  -Infinity,
  NaN,
  3.4028234663852886e38,
  5e-324,
]) {
  // f32 arithmetic rounds to nearest float32; Math.fround is its mirror.
  // The set carries the f32 maximum and an f64 subnormal (which frounds
  // to zero) on top of the Node fuzz's classes.
  FLOAT_ROWS.push({
    fn: "f32half",
    args: [f32(v)],
    res: "f32",
    expect: Math.fround(Math.fround(v) * 0.5),
    float: true,
  });
}

const SMALL_ROWS = [];
const byteAdd = (a, b) => ({
  fn: "byteAdd",
  args: [byte(a), byte(b)],
  res: "byte",
  expect: (a + b) & 0xff,
});
SMALL_ROWS.push(byteAdd(0, 0)); // 0
SMALL_ROWS.push(byteAdd(0, 255)); // 255: the byte maximum reads back
SMALL_ROWS.push(byteAdd(1, 255)); // wraps to 0
SMALL_ROWS.push(byteAdd(128, 128)); // wraps to 0
SMALL_ROWS.push(byteAdd(200, 200)); // wraps to 144
SMALL_ROWS.push(byteAdd(255, 1)); // wraps to 0
for (const v of [0, 1]) {
  SMALL_ROWS.push({
    fn: "notb",
    args: [bool(v)],
    res: "bool",
    expect: v ? 0 : 1,
  });
}
SMALL_ROWS.push({ fn: "mark", args: [], res: "unit", expect: undefined });

// Every `raw` input outside {0, 1} must trap through the bounds check —
// the exact argument list the Node leg uses.
export const TRAP_ARGS = [2, 3, 99, -1, 2147483647, -(2 ** 31)];

export const PAGE_BYTES = 65536; // one 64 KiB wasm page

// The ops for the two-instances test: interleaved steps over instances
// 0 (a) and 1 (b), each with a key the Node side looks up by name.
export const TWO_INSTANCE_OPS = [
  { op: "inst", mod: 0, key: "instA" },
  { op: "inst", mod: 0, key: "instB" },
  { op: "bytes", inst: 0, key: "bytesA0" },
  { op: "bytes", inst: 1, key: "bytesB0" },
  { op: "call", inst: 0, fn: "inc", args: [i32(41)], res: "i32", key: "incA0" },
  { op: "call", inst: 1, fn: "inc", args: [i32(41)], res: "i32", key: "incB0" },
  {
    op: "call",
    inst: 0,
    fn: "sumTo",
    args: [i32(200000)],
    res: "i64",
    key: "sumToA",
  },
  { op: "bytes", inst: 0, key: "bytesA1" },
  { op: "bytes", inst: 1, key: "bytesB1" },
  {
    op: "call",
    inst: 1,
    fn: "sumTo",
    args: [i32(3)],
    res: "i64",
    key: "sumToB",
  },
  { op: "call", inst: 0, fn: "raw", args: [i32(9)], res: "i32", key: "trapA1" },
  { op: "call", inst: 0, fn: "raw", args: [i32(9)], res: "i32", key: "trapA2" },
  {
    op: "call",
    inst: 1,
    fn: "raw",
    args: [i32(-1)],
    res: "i32",
    key: "trapB1",
  },
  { op: "record", inst: 0, key: "recordA" },
  { op: "record", inst: 1, key: "recordB" },
  { op: "live", inst: 0, key: "liveA" },
  { op: "live", inst: 1, key: "liveB" },
  { op: "grow", inst: 1, pages: 1, key: "growB" },
  { op: "bytes", inst: 1, key: "bytesB2" },
  { op: "bytes", inst: 0, key: "bytesA2" },
  { op: "call", inst: 0, fn: "inc", args: [i32(41)], res: "i32", key: "incA1" },
  { op: "call", inst: 1, fn: "inc", args: [i32(41)], res: "i32", key: "incB1" },
];

export const EMPTY_IMPORT_OPS = [
  { op: "inst", mod: 0, imports: {}, key: "quietInst" },
  { op: "call", inst: 0, fn: "main", args: [], res: "unit", key: "quietMain" },
  { op: "inst", mod: 1, imports: {}, key: "allocInst" },
  { op: "call", inst: 1, fn: "main", args: [], res: "unit", key: "allocMain" },
  { op: "inst", mod: 2, imports: {}, key: "libInst" },
  {
    op: "call",
    inst: 2,
    fn: "add",
    args: [i32(2), i32(3)],
    res: "i32",
    key: "libAdd",
  },
];

export const STATUS_OPS = [
  { op: "instExpectFail", mod: 0, imports: {}, key: "rejectEmpty" },
  { op: "inst", mod: 0, imports: "procExitShim", key: "shimInst" },
  { op: "call", inst: 0, fn: "main", args: [], res: "i32", key: "shimMain" },
];

export const callPlan = (rows) => [
  { op: "inst", mod: 0, imports: {} },
  ...rows.map((row) => ({
    op: "call",
    inst: 0,
    fn: row.fn,
    args: row.args,
    res: row.res,
  })),
];

export { INT_ROWS, FLOAT_ROWS, SMALL_ROWS };

/** Every planned clean call: exact mirror value, zero live objects. */
export function assertCallRows(rows, report, label) {
  const inst = report[0];
  assert.equal(inst.op, "inst", `${label}: instantiation must come first`);
  assert.deepEqual(
    inst.imports,
    [],
    `${label}: the library build declares no imports`,
  );
  for (const row of rows) {
    assert.ok(
      inst.exports.includes(`function:${row.fn}`),
      `${label}: ${row.fn} must be exported (got ${inst.exports.join(", ")})`,
    );
  }
  const calls = report.filter((e) => e.op === "call");
  assert.equal(calls.length, rows.length, `${label}: every planned call ran`);
  rows.forEach((row, k) => {
    const entry = calls[k];
    const args = row.args.map(([, v]) => String(v)).join(", ");
    const at = `${label}: ${row.fn}(${args})`;
    assert.equal(
      entry.fn,
      row.fn,
      `call order must follow the plan (entry ${k})`,
    );
    assert.equal(
      entry.trap,
      false,
      `${at} must not trap: ${entry.message ?? ""}`,
    );
    const got = decodeResult(entry.result);
    if (row.float) {
      assert.ok(numEq(got, row.expect), `${at} = ${got}, want ${row.expect}`);
    } else {
      assert.strictEqual(got, row.expect, at);
    }
    assert.equal(entry.live, 0, `${at} must balance to zero live objects`);
  });
}

// --- The synchronous in-page runner -----------------------------------------
//
// One function per execute/sync call, driven by a list of ops (instantiate,
// call, read the trap record, read the live counter, read/grow memory). It
// performs the mechanical wasm work and returns JSON-safe tagged values;
// every assertion stays on the Node side. The steps use the synchronous
// construction pair (`new WebAssembly.Module` + `new WebAssembly.Instance`)
// — the composition the async API wraps — so a WebDriver execute/sync
// transport never depends on how a driver settles promises (the Safari and
// Firefox legs' law; the Chrome leg's async runner lives in the CDP file).

export const SYNC_RUNNER = `(function runContract(modulesB64, ops) {
  const bytesList = modulesB64.map((b64) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  });

  const instances = [];
  const report = [];
  const dv64 = new DataView(new ArrayBuffer(8));
  const dv32 = new DataView(new ArrayBuffer(4));

  const argValue = ([t, v]) => {
    if (t === "i32" || t === "byte" || t === "bool") return v;
    if (t === "i64") return BigInt(v);
    if (t === "f64") { dv64.setBigUint64(0, BigInt(v)); return dv64.getFloat64(0); }
    if (t === "f32") { dv32.setUint32(0, Number(BigInt(v))); return dv32.getFloat32(0); }
    throw new Error("unknown arg tag " + t);
  };

  const resultValue = (v, t) => {
    if (t === "unit") return ["unit", v === undefined ? null : String(v)];
    if (t === "i64") return ["i64", v.toString()];
    if (t === "f64") { dv64.setFloat64(0, v); return ["f64", dv64.getBigUint64(0).toString()]; }
    if (t === "f32") { dv32.setFloat32(0, v); return ["f32", dv32.getUint32(0).toString()]; }
    return [t, v];
  };

  // The trap record layout at TRAP_RECORD_ADDR: little-endian words kind,
  // index, length, offset (see the compiler's ir.ts).
  const trapRecord = (instance) => {
    const view = new DataView(instance.exports.memory.buffer);
    return {
      kind: view.getUint32(${TRAP_RECORD_ADDR}, true),
      index: view.getInt32(${TRAP_RECORD_ADDR + 4}, true),
      length: view.getInt32(${TRAP_RECORD_ADDR + 8}, true),
      offset: view.getInt32(${TRAP_RECORD_ADDR + 12}, true),
    };
  };

  const importsFor = (op) =>
    op.imports === "procExitShim"
      ? {
          wasi_snapshot_preview1: {
            proc_exit: () => {
              throw new Error("proc_exit should not run for a plain main() call");
            },
          },
        }
      : op.imports ?? {};

  for (const op of ops) {
    const key = op.key;
    if (op.op === "inst") {
      const module = new WebAssembly.Module(bytesList[op.mod ?? 0]);
      const instance = new WebAssembly.Instance(module, importsFor(op));
      instances.push(instance);
      report.push({
        op: "inst",
        key,
        // The stable triple the contract names, projected: the JS API's
        // function-import type reflection is engine-private in presence
        // and shape (JavaScriptCore reports {parameters, results}; V8 and
        // SpiderMonkey omit the field), so a cell here must not depend on
        // it — one corpus, judged identically per browser.
        imports: WebAssembly.Module.imports(module).map(
          ({ module: namespace, name, kind }) => ({ module: namespace, name, kind }),
        ),
        exports: WebAssembly.Module.exports(module).map((e) => e.kind + ":" + e.name),
      });
    } else if (op.op === "instExpectFail") {
      try {
        const module = new WebAssembly.Module(bytesList[op.mod ?? 0]);
        new WebAssembly.Instance(module, importsFor(op));
        report.push({ op: "instExpectFail", key, failed: false });
      } catch (e) {
        report.push({
          op: "instExpectFail",
          key,
          failed: true,
          isTypeError: e instanceof TypeError,
          isWasmLinkError: e instanceof WebAssembly.LinkError,
          name: e.constructor.name,
          message: String(e.message),
        });
      }
    } else if (op.op === "call") {
      const instance = instances[op.inst];
      const f = instance.exports[op.fn];
      if (typeof f !== "function") throw new Error(op.fn + " is not a function export");
      const entry = { op: "call", key, fn: op.fn };
      try {
        entry.result = resultValue(f(...(op.args ?? []).map(argValue)), op.res);
        entry.trap = false;
      } catch (e) {
        entry.trap = true;
        entry.isWasmRuntimeError = e instanceof WebAssembly.RuntimeError;
        entry.name = e.constructor.name;
        entry.message = String(e.message);
      }
      entry.live = instance.exports.__rho_live_objects();
      report.push(entry);
    } else if (op.op === "record") {
      report.push({ op: "record", key, record: trapRecord(instances[op.inst]) });
    } else if (op.op === "live") {
      report.push({ op: "live", key, live: instances[op.inst].exports.__rho_live_objects() });
    } else if (op.op === "bytes") {
      report.push({ op: "bytes", key, bytes: instances[op.inst].exports.memory.buffer.byteLength });
    } else if (op.op === "grow") {
      report.push({ op: "grow", key, grown: instances[op.inst].exports.memory.grow(op.pages) });
    } else {
      throw new Error("unknown op " + op.op);
    }
  }
  return report;
})`;

// The runner page. window.__rhoProblems stands in for the DevTools problem
// feed the Chrome leg reads: console output has no WebDriver equivalent,
// but uncaught page errors still land here.
export const RUNNER_PAGE_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>rho module-surface contract runner</title></head>
<body>
<script>
"use strict";
window.__rhoProblems = [];
window.addEventListener("error", function (e) {
  window.__rhoProblems.push(String(e.message));
});
window.runContract = ${SYNC_RUNNER};
</script>
</body>
</html>`;

// The generated web glue (the ES module `rho build --web` writes) driven in
// the page itself: the glue text ships as a blob module, the host functions
// are page-side, and one rich-extern round trip pins the borrow/alloc law in
// a browser engine — string parameter decoded for the host, Bytes result
// allocated through the module's own rho_abi_alloc by the wrapper, byte for
// byte back out, nothing live. The glue is browser-usable by construction
// (zero Node-only APIs); this is the check of that claim. These runners are
// async (the glue is an ES module), so the Chrome leg drives them through
// Runtime.evaluate's awaitPromise and the WebDriver legs through
// execute/async — never through execute/sync.
export const GLUE_RUNNER = `
  async (glueText, wasmB64, runtimeB64, loadName) => {
    const bytes = Uint8Array.from(atob(wasmB64), (c) => c.charCodeAt(0));
    // The glue imports its machinery from the bare "@play-rho/runtime"
    // specifier; a blob module has no node_modules to walk, so the page
    // gets the bundled runtime as its own blob module and the glue's one
    // import line points at it — what a bundler does for a real consumer.
    const runtimeUrl = URL.createObjectURL(
      new Blob([Uint8Array.from(atob(runtimeB64), (c) => c.charCodeAt(0))], { type: "text/javascript" }),
    );
    const glued = glueText.replaceAll('"@play-rho/runtime"', JSON.stringify(runtimeUrl));
    const url = URL.createObjectURL(new Blob([glued], { type: "text/javascript" }));
    try {
      const mod = await import(url);
      const seen = { text: null };
      // The glue's entry is module-named (loadApp for module app — the
      // cross-module naming law); the 4th argument carries the name, and
      // a glue is always module-named — the bare unnamed spelling is gone.
      const load = mod[loadName];
      const m = await load(bytes, {
        imports: {
          env: {
            shout: (s) => {
              seen.text = s;
              return new TextEncoder().encode(s).length;
            },
            fetch: () => new Uint8Array([114, 104, 111]),
            flip: (t) => t,
          },
        },
      });
      const out = m.drive("h\u00e9llo");
      return { out, seen: seen.text, live: m.liveObjects() };
    } finally {
      URL.revokeObjectURL(url);
    }
  }
`;

export const VARIADIC_GLUE_RUNNER = `
  async (glueText, wasmB64, runtimeB64, loadName) => {
    const bytes = Uint8Array.from(atob(wasmB64), (c) => c.charCodeAt(0));
    const runtimeUrl = URL.createObjectURL(
      new Blob([Uint8Array.from(atob(runtimeB64), (c) => c.charCodeAt(0))], { type: "text/javascript" }),
    );
    const glued = glueText.replaceAll('"@play-rho/runtime"', JSON.stringify(runtimeUrl));
    const url = URL.createObjectURL(new Blob([glued], { type: "text/javascript" }));
    try {
      const mod = await import(url);
      // A glue is always module-named (the cross-module naming law): the
      // 4th argument carries the entry's name, and there is no bare
      // unnamed spelling to fall back to.
      const load = mod[loadName];
      const m = await load(bytes, { imports: {} });
      const fixed = m.total(10, 1, 2, 3);
      const empty = m.total(10);
      const typed = m.total(100, ...Int32Array.of(2, 4));
      const restView = m.total(...[1, 2]);
      const joined = m.word(97, 98, 99);
      return {
        fixed,
        empty,
        typed,
        restIsArray: restView === 3,
        joined,
        live: m.liveObjects(),
      };
    } finally {
      URL.revokeObjectURL(url);
    }
  }
`;

// The runtime package, bundled once for the page: the generated glue's
// bare "@play-rho/runtime" import cannot resolve inside a blob module, so
// the glue's import line is rewritten to a blob URL of this bundle (what a
// bundler does for a real consumer).
let runtimeText;
export async function bundleRuntimeForPage() {
  if (runtimeText !== undefined) return runtimeText;
  const out = await esbuildBuild({
    entryPoints: [
      fileURLToPath(
        new URL("../packages/runtime/dist/index.js", import.meta.url),
      ),
    ],
    bundle: true,
    format: "esm",
    write: false,
  });
  runtimeText = out.outputFiles[0].text;
  return runtimeText;
}

export const ASYNC_GLUE_RUNNER = `
  async (glueText, wasmB64, runtimeB64, loadName) => {
    const bytes = Uint8Array.from(atob(wasmB64), (c) => c.charCodeAt(0));
    const runtimeUrl = URL.createObjectURL(
      new Blob([Uint8Array.from(atob(runtimeB64), (c) => c.charCodeAt(0))], { type: "text/javascript" }),
    );
    const glued = glueText.replaceAll('"@play-rho/runtime"', JSON.stringify(runtimeUrl));
    const url = URL.createObjectURL(new Blob([glued], { type: "text/javascript" }));
    try {
      const mod = await import(url);
      const claims = [];
      // The glue's entry is module-named (loadAsync for module async — the
      // cross-module naming law); the 4th argument carries the name, and
      // a glue is always module-named — the bare unnamed spelling is gone.
      const load = mod[loadName];
      const m = await load(bytes, {
        imports: {
          env: {
            work: (n, ticket) => {
              claims.push({ n, ticket });
              return 0;
            },
          },
        },
      });
      // A machine that completes inside the entry: the done call fires on
      // the watch call itself, the Promise settles without any host turn.
      const quick = await m.five();
      // A pending machine: the Promise parks, the page resolves the extern's
      // claim through the module's own resolve export, the await answers.
      const pending = m.load(5);
      const claim = claims[0];
      m.rho_async_resolve$0(claim.ticket, 1, 15, "", "");
      const answered = await pending;
      // A string answer: the machine's completion hands the host-owned
      // pointer, the done handler decodes and releases it.
      const text = await m.greet();
      return { quick, answered, text, live: m.liveObjects() };
    } finally {
      URL.revokeObjectURL(url);
    }
  }
`;

export const WORKER_GLUE_RUNNER = `
  async (wasmB64, glueUrl, loadName) => {
    const bytes = Uint8Array.from(atob(wasmB64), (c) => c.charCodeAt(0));
    // The glue is SERVED at a real same-origin URL (the loopback server
    // below): the worker runner imports THIS URL from inside its spawned
    // worker, so the glue's own machinery — validation, conversion, the
    // trap rendering, the error classes — runs in the worker. The glue's
    // "@play-rho/runtime" import line was rewritten to a blob module of the
    // bundled runtime before serving, what a bundler does for a consumer.
    const mod = await import(glueUrl);
    // The glue's entry is module-named (loadWorker for module worker — the
    // cross-module naming law); the 3rd argument carries the name, and
    // a glue is always module-named — the bare unnamed spelling is gone.
    const load = mod[loadName];
    const m = await load(bytes);
    const value = await m.crunch(1000);
    let trap = null;
    try {
      await m.explode(5);
    } catch (err) {
      trap = { name: err.name, message: err.message, at: err.at };
    }
    return { value, trap, live: m.liveObjects() };
  }
`;
