#!/usr/bin/env node
/**
 * The typed-function-references engine probe: one small hand-assembled module
 * per representation shape, validated and run on this machine's engines —
 * plain node (WebAssembly.validate + instantiate, no flag), node under its
 * opt-in V8 flags, plain `wasmtime run`, and wasmtime under the proposal
 * flags. The shapes, in dependency order:
 *
 *   baseline    — i32 table slot + call_indirect (rho's shipped fn-value
 *                 shape; the ABI's plain-wasmtime contract rides on it)
 *   reftypes    — the reference-types proposal alone: ref.null func,
 *                 ref.func, ref.is_null, a declarative element segment,
 *                 table.set/table.get over a funcref table — still dispatched
 *                 through call_indirect, because no shipped proposal can CALL
 *                 a funcref value (call_ref is function-references, below)
 *   typed_table — a `(ref null $sig)` table + table.get + call_ref: the
 *                 typed-function-references proposal's minimum callable shape
 *                 (the rung-one flavor `lab/funcref-ab.mjs` measured)
 *   bare_ref    — ref.func + call_ref with no table at all: the rung-two
 *                 shape a non-capturing closure value would ride
 *   gc_struct   — the funcref in a `(ref null $sig)` field of a wasm GC
 *                 struct, read back with struct.get + call_ref: the full
 *                 rung-two design (capturing closures keep a real object),
 *                 which needs the GC proposal on top of function-references
 *
 * Engine verdicts are probed and recorded, never assumed: a shape counts as
 * accepted only when the engine validates it (node) or runs it to the
 * expected answer (both). Records `lab/results/funcref-probe.json`.
 *
 * Usage: node lab/funcref-probe.mjs [--out lab/results/funcref-probe.json]
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as osMod from "node:os";
import { writeFileSync as writeOut } from "node:fs";

function uleb(n) {
  const out = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n !== 0) b |= 0x80;
    out.push(b);
  } while (n !== 0);
  return out;
}

function assemble(sections) {
  const parts = [new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])];
  for (const [id, bytes] of sections) {
    parts.push(new Uint8Array([id, ...uleb(bytes.length), ...bytes]));
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// One callee `inc(i32) -> i32 { arg + 1 }` and `main() -> i32` answering 42
// through the shape under test — every module exports `main` with no result
// ambiguity, so `wasmtime run --invoke main` is uniform across shapes.
const INC_BODY = [...uleb(0), 0x20, 0x00, 0x41, 0x01, 0x6a, 0x0b]; // local.get 0; i32.const 1; i32.add

/** i32 slot + call_indirect — rho's shipped shape. */
function baselineModule() {
  return assemble([
    [1, [2, 0x60, 0, 1, 0x7f, 0x60, 1, 0x7f, 1, 0x7f]], // 0: ()->i32, 1: (i32)->i32
    [3, [2, 0x01, 0x00]], // inc: type 1, main: type 0
    [4, [1, 0x70, 0x00, 1]], // one funcref table, min 1
    [7, [1, 0x04, 0x6d, 0x61, 0x69, 0x6e, 0x00, 0x01]], // export "main" -> func 1
    [9, [1, 0x00, 0x41, 0x00, 0x0b, 1, 0x00]], // active table 0 @0: [inc]
    [10, [
      2,
      ...uleb(INC_BODY.length), ...INC_BODY,
      ...uleb(9), ...uleb(0), 0x41, 0x29, 0x41, 0x00, 0x11, 0x01, 0x00, 0x0b, // 41; slot 0; call_indirect $1 0
    ]],
  ]);
}

/** Reference types alone: ref.null / ref.func / ref.is_null / table.set+get, dispatched by call_indirect. */
function reftypesModule() {
  // main: (ref.null func -> is_null = 1) + (table.get 0 -> is_null = 0) + (call_indirect -> 41)
  const main = [
    ...uleb(0),
    0xd0, 0x70, // ref.null func
    0xd1, // ref.is_null -> 1
    0x41, 0x00, 0xd2, 0x00, 0x26, 0x00, // table[0] = ref.func inc
    0x41, 0x00, 0x25, 0x00, 0xd1, // table.get 0; ref.is_null -> 0
    0x41, 0x29, 0x41, 0x00, 0x11, 0x01, 0x00, // call_indirect $1 0 -> 41
    0x6a, 0x6a, // add, add -> 42
    0x0b,
  ];
  return assemble([
    [1, [2, 0x60, 0, 1, 0x7f, 0x60, 1, 0x7f, 1, 0x7f]],
    [3, [2, 0x01, 0x00]],
    [4, [1, 0x70, 0x00, 1]],
    [7, [1, 0x04, 0x6d, 0x61, 0x69, 0x6e, 0x00, 0x01]],
    // active table-0 segment (populates the slot) + declarative segment (the
    // reference-types law: a ref.func in a body needs the index declared)
    [9, [2, 0x00, 0x41, 0x00, 0x0b, 1, 0x00, 0x03, 0x00, 1, 0x00]],
    [10, [2, ...uleb(INC_BODY.length), ...INC_BODY, ...uleb(main.length), ...main]],
  ]);
}

/** Typed-function-references minimum: a `(ref null $sig)` table read with table.get and called with call_ref. */
function typedTableModule() {
  const main = [...uleb(0), 0x41, 0x29, 0x41, 0x00, 0x25, 0x00, 0x14, 0x00, 0x0b]; // 41; table.get 0; call_ref $sig
  return assemble([
    [1, [2, 0x60, 1, 0x7f, 1, 0x7f, 0x60, 0, 1, 0x7f]], // 0: (i32)->i32, 1: ()->i32
    [3, [2, 0x00, 0x01]],
    [4, [1, 0x63, 0x00, 0x00, 1]], // one (ref null $sig) table, min 1
    [7, [1, 0x04, 0x6d, 0x61, 0x69, 0x6e, 0x00, 0x01]],
    [9, [1, 0x06, 0x00, 0x41, 0x00, 0x0b, 0x63, 0x00, 1, 0xd2, 0x00, 0x0b]], // typed segment: [ref.func inc]
    [10, [2, ...uleb(INC_BODY.length), ...INC_BODY, ...uleb(main.length), ...main]],
  ]);
}

/** ref.func + call_ref with no table — the rung-two non-capturing shape. */
function bareRefModule() {
  const main = [...uleb(0), 0x41, 0x29, 0xd2, 0x00, 0x14, 0x00, 0x0b]; // 41; ref.func inc; call_ref $sig
  return assemble([
    [1, [2, 0x60, 1, 0x7f, 1, 0x7f, 0x60, 0, 1, 0x7f]],
    [3, [2, 0x00, 0x01]],
    [7, [1, 0x04, 0x6d, 0x61, 0x69, 0x6e, 0x00, 0x01]],
    [9, [1, 0x03, 0x00, 1, 0x00]], // declare inc — the body's ref.func needs it
    [10, [2, ...uleb(INC_BODY.length), ...INC_BODY, ...uleb(main.length), ...main]],
  ]);
}

/** GC struct holding the funcref in a `(ref null $sig)` field — the full rung-two shape. */
function gcStructModule() {
  return assemble([
    [1, [
      4,
      0x60, 1, 0x7f, 1, 0x7f, // 0: $sig (i32)->i32
      0x5f, 2, 0x7f, 0x01, 0x63, 0x00, 0x00, // 1: $clo struct { mut i32, mut (ref null $sig) }
      0x60, 0, 1, 0x63, 0x01, // 2: () -> (ref null $clo)
      0x60, 0, 1, 0x7f, // 3: () -> i32
    ]],
    [3, [3, 0x00, 0x02, 0x03]], // inc, mk, main
    [7, [1, 0x04, 0x6d, 0x61, 0x69, 0x6e, 0x00, 0x02]],
    [9, [1, 0x03, 0x00, 1, 0x00]], // declare inc
    [10, [
      3,
      ...uleb(INC_BODY.length), ...INC_BODY,
      ...uleb(9), ...uleb(0), 0x41, 0x00, 0xd2, 0x00, 0xfb, 0x00, 0x01, 0x0b, // mk: struct.new $clo(0, ref.func inc)
      ...uleb(12), ...uleb(0), 0x41, 0x29, 0x10, 0x01, 0xfb, 0x02, 0x01, 0x01, 0x14, 0x00, 0x0b, // main: 41; mk; struct.get $clo 1; call_ref $sig
    ]],
  ]);
}

const SHAPES = [
  ["baseline", baselineModule, 42],
  ["reftypes", reftypesModule, 43],
  ["typed_table", typedTableModule, 42],
  ["bare_ref", bareRefModule, 42],
  ["gc_struct", gcStructModule, 42],
];

async function probeNode(wasm, expected) {
  try {
    if (!WebAssembly.validate(wasm)) return { accepted: false, stage: "validate" };
    const { instance } = await WebAssembly.instantiate(wasm.slice());
    const answer = instance.exports.main();
    return { accepted: true, answer, expected, matches: answer === expected };
  } catch (e) {
    return { accepted: false, stage: "instantiate/run", error: String(e.message ?? e) };
  }
}

/** Rerun one shape's validation inside a child node under the given flags —
 * a flag V8 no longer knows answers "bad option", which is itself the record
 * (a shipped proposal needs no flag and has none to spell). */
function probeNodeFlagged(shapeName, wasm, flags) {
  const dir = mkdtempSync(join(tmpdir(), "rho-funcref-probe-"));
  const path = join(dir, `${shapeName}.wasm`);
  const script = join(dir, "check.mjs");
  try {
    writeFileSync(path, wasm);
    writeFileSync(script, `const w = await import("node:fs").then((f) => f.readFileSync(${JSON.stringify(path)}));\nconsole.log(WebAssembly.validate(w) ? "valid" : "invalid");\n`);
    const proc = spawnSync(process.execPath, [...flags, script], { stdio: ["ignore", "pipe", "pipe"], timeout: 30000 });
    const firstErr = proc.stderr.toString().split("\n").find((l) => l.trim().length > 0) ?? "";
    return {
      status: proc.status ?? 1,
      stdout: proc.stdout.toString().trim(),
      flag_unknown: firstErr.includes("bad option"),
      stderr_first_line: firstErr,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function probeWasmtime(bin, shapeName, wasm, expected, extraFlags) {
  const dir = mkdtempSync(join(tmpdir(), "rho-funcref-probe-"));
  const path = join(dir, `${shapeName}.wasm`);
  try {
    writeFileSync(path, wasm);
    const proc = spawnSync(bin, ["run", ...extraFlags, "--invoke", "main", path], {
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
      timeout: 60000,
    });
    const firstErr = proc.stderr.toString().split("\n").find((l) => l.trim().length > 0) ?? "";
    const answer = proc.stdout.toString().trim();
    return {
      status: proc.status ?? 1,
      accepted: proc.status === 0 && answer === String(expected),
      answer,
      stderr_first_line: firstErr,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function wasmtimeBin() {
  const proc = spawnSync("which", ["wasmtime"], { stdio: ["ignore", "pipe", "pipe"] });
  const path = proc.stdout.toString().trim();
  if (path.length === 0) return undefined;
  const v = spawnSync(path, ["--version"], { stdio: ["ignore", "pipe", "pipe"] });
  return { path, version: v.stdout.toString().trim() };
}

async function main() {
  const out = process.argv.includes("--out")
    ? process.argv[process.argv.indexOf("--out") + 1]
    : "lab/results/funcref-probe.json";
  const record = {
    record: "typed function references: the engine probe matrix (default and opt-in, per shape)",
    date: new Date().toISOString().slice(0, 10),
    machine: {
      node: process.version,
      cpu: osMod.cpus()[0]?.model,
      os: `${osMod.type()} ${osMod.arch()} ${osMod.release()}`,
      load_1m: Math.round(osMod.loadavg()[0] * 100) / 100,
    },
    shapes: {
      baseline: "i32 table slot + call_indirect — rho's shipped fn-value shape",
      reftypes: "reference-types proposal alone (ref.null func / ref.func / table.set+get / declarative elem) — no callable funcref value: dispatch stays call_indirect",
      typed_table: "(ref null $sig) table + table.get + call_ref — typed-function-references, the rung-one flavor",
      bare_ref: "ref.func + call_ref, table-free — the rung-two non-capturing shape",
      gc_struct: "funcref in a GC struct field + struct.get + call_ref — the rung-two capturing-closure shape, needs GC on top",
    },
    node: { default: {}, flags: {} },
    wasmtime: {},
  };

  const wt = wasmtimeBin();
  record.wasmtime.bin = wt?.path ?? "(not on PATH)";
  record.wasmtime.version = wt?.version ?? "(absent)";

  for (const [name, build, expected] of SHAPES) {
    const wasm = build();
    record.node.default[name] = await probeNode(wasm, expected);
    if (wt !== undefined) {
      record.wasmtime[name] = {
        default: probeWasmtime(wt.path, name, wasm, expected, []),
        function_references: probeWasmtime(wt.path, name, wasm, expected, ["-W", "function-references=y"]),
        function_references_plus_gc: probeWasmtime(wt.path, name, wasm, expected, ["-W", "function-references=y", "-W", "gc=y"]),
      };
    }
  }

  // Node's opt-in flags: the proposal ships in V8's wasm core, so the staged
  // flag is expected gone — probed, not assumed.
  record.node.flags.typed_funcref_staged =
    probeNodeFlagged("typed_table", typedTableModule(), ["--experimental-wasm-typed-funcref"]);
  record.node.flags.staging =
    probeNodeFlagged("typed_table", typedTableModule(), ["--wasm-staging"]);
  record.node.flags_note =
    "flag_unknown: true means the V8 flag no longer exists — the proposal is shipped, no opt-in exists or is needed";

  writeOut(out, JSON.stringify(record, null, 1) + "\n");
  console.log(`probe record written to ${out}`);
  for (const [name] of SHAPES) {
    const n = record.node.default[name];
    const w = record.wasmtime[name];
    console.log(
      `${name.padEnd(12)} node=${n.accepted ? (n.matches ? "ok " + n.answer : "RUNS-MISMATCH") : "refused"}`
      + (w ? `  wasmtime: default=${w.default.accepted ? "ok" : "refused"} -Wfunc=${w.function_references.accepted ? "ok" : "refused"} -Wfunc+gc=${w.function_references_plus_gc.accepted ? "ok" : "refused"}` : ""),
    );
  }
  console.log(`node flags: staged=${record.node.flags.typed_funcref_staged.flag_unknown ? "gone" : record.node.flags.typed_funcref_staged.stdout} staging=${record.node.flags.staging.flag_unknown ? "gone" : record.node.flags.staging.stdout}`);
}

main();
