/**
 * The security corpus leg: the boundary fuzz's recorded
 * adversarial corpus, run through the PRODUCTION glue in headless Chrome,
 * asserting the same refusals Node answers — the re-probe that closes
 * spec/internals/security-review.md's risk 6 ("the browser legs were reviewed by
 * reading, not probed under Chrome").
 *
 * The corpus is recorded, not invented here: this script regenerates the
 * boundary fuzz's own seeded workload (tools/boundary-fuzz.test.mjs — the
 * same mulberry32 PRNG, the same audited garbage and valid pools, the same
 * per-seed call shapes, over a fixed seed range of each battery), ships the
 * resulting call list to the page as JSON, and runs the identical calls
 * against the identical glue in both engines. The law is equality:
 *
 *   - every refusal Node answers (TypeError naming the export and the
 *     first malformed parameter, never a wasm trap) Chrome answers with
 *     the same constructor, the same message byte for byte, and the same
 *     live-object count;
 *   - every call Node accepts Chrome accepts with a bit-exact result
 *     (floats travel as IEEE-754 bit strings, i64 as decimal strings);
 *   - the live-object law holds in both engines (a rejected or clean call
 *     leaves nothing live; a poisoned host return strands exactly what
 *     Node's instance stranded).
 *
 * The batteries: the flat scalar/buffer/typed-array exports and the
 * composite boundary (structs, nested structs, enums, Option, Result, the
 * tuple, the element arrays, the table-backed Map/Set) over module
 * `fuzzmod`, the extern wrappers' host-return validation (poisoned
 * results on fresh instances, honest recovery and round-trip calls on a
 * pristine one) over module `impmod`, the throws extern's catch law (the
 * Err arm's two facts, the poisoned Ok arm's fresh-instance refusal) over
 * the same module, the [web.results] value mode (both arms as values, the
 * caller mistake staying a TypeError) over module `resmod`, and the
 * extern-handle doors' materialization law (a non-reference-shaped twin
 * answer refuses naming the door, before anything materializes; the honest
 * round trip balances) over the same `impmod` — the kinds the 2026-12-23
 * review extension added to the fuzz and this corpus alike, plus the
 * extern-handle kind the 2026-12-24 extension added.
 * All three modules build through the real CLI (`rho build --web`, the
 * value mode through its project manifest), so the glue the page imports
 * is the production artifact — the blob-module + bundled-runtime delivery
 * is what a bundler does for a real consumer (the browser contract's
 * GLUE_RUNNER shape).
 *
 * Node-side audits keep the leg honest (it must not pass against a
 * drifted corpus): every hostile call raises exactly a TypeError (never a
 * WebAssembly.RuntimeError) and leaves zero live objects; every valid
 * call returns the pinned expectation and leaves zero live objects.
 *
 * Mechanics: the page opens on a loopback HTTP origin (blob modules have
 * no origin of their own), imports both glues as blob modules with their
 * single "@play-rho/runtime" import rewritten to the bundled runtime blob,
 * decodes the corpus's tagged values, calls, and returns a JSON report
 * that Node compares entry by entry. Shared decode/tag/run functions are
 * literally the same source in both engines (the page runner embeds their
 * .toString()), so the two sides cannot drift. Comments are only
 * comments: every expectation here is a real assert over a real call.
 *
 * This file is NOT a tools/*.test.mjs: the fast suite never collects it.
 * `pnpm test:browser` runs it explicitly (`node --test`), and it skips
 * cleanly with a named reason and exit 0 when no Chrome or Chromium is
 * found (RHO_BROWSER names one).
 *
 * Usage: node --test tools/security-corpus-chrome.mjs
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import os from "node:os";
import { SCRATCH_ROOT } from "../packages/cli/test/scratch-root.mjs";
import { findBrowser, launchBrowser } from "../packages/site/test/browser.mjs";
import { build as esbuildBuild } from "esbuild";

const CLI = fileURLToPath(new URL("../packages/cli/dist/cli.js", import.meta.url));

// ---------------------------------------------------------------------------
// The tagged-value transport. Every value in the corpus document is a
// [tag, payload] pair that decodes identically in Node and in the page —
// JSON cannot carry NaN, -0, bigint, symbol, Map, Set, a detached buffer or
// a shadowed length, and the hostile corpus is full of them. Numbers travel
// as IEEE-754 f64 bit strings (f32 results as f32 bits), i64 as decimal
// strings, symbols by description, typed arrays by class plus elements or
// length. The same source runs in both engines (the page runner embeds
// these functions' .toString()).
// ---------------------------------------------------------------------------

function f64bits(v) {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setFloat64(0, v);
  return dv.getBigUint64(0).toString();
}

function f32bits(v) {
  const dv = new DataView(new ArrayBuffer(4));
  dv.setFloat32(0, v);
  return dv.getUint32(0).toString();
}

function f64FromBits(s) {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setBigUint64(0, BigInt(s));
  return dv.getFloat64(0);
}

/** A Uint8Array over a detached ArrayBuffer (its buffer transferred away). */
function makeDetached() {
  const view = new Uint8Array(8);
  structuredClone(view.buffer, { transfer: [view.buffer] });
  return view;
}

/** A typed scalar array over a detached ArrayBuffer (the detachment probe). */
function makeDetachedOf(cls) {
  const view = new cls(4);
  structuredClone(view.buffer, { transfer: [view.buffer] });
  return view;
}

/** The glue's own detachment probe: slicing a detached buffer throws. */
function isDetached(a) {
  try {
    a.buffer.slice(0, 0);
    return false;
  } catch {
    return true;
  }
}

/**
 * Decode one tagged corpus value. `errCls` is the module-named RhoError
 * class (the glue's own export) for the Result battery's "err" tags; it is
 * undefined for the module that crosses no Result.
 */
function decodeTagged(tag, errCls) {
  const kind = tag[0];
  if (kind === "u") return undefined;
  if (kind === "nl") return null;
  if (kind === "b") return tag[1];
  if (kind === "num") return f64FromBits(tag[1]);
  if (kind === "big") return BigInt(tag[1]);
  if (kind === "str") return tag[1];
  if (kind === "sym") return Symbol(tag[1]);
  if (kind === "fn") return () => 1;
  if (kind === "jerr") {
    // A host-side throw shape for the throws-extern battery: an Error
    // carrying the tagged constructor name and message text.
    const e = new Error(tag[1][1]);
    e.name = tag[1][0];
    return e;
  }
  if (kind === "u8") return Uint8Array.from(tag[1]);
  if (kind === "shadowed-u8") {
    const v = new Uint8Array(0);
    Object.defineProperty(v, "length", { value: tag[1] });
    return v;
  }
  if (kind === "detached-u8") return makeDetached();
  if (kind === "ta") {
    const cls = globalThis[tag[1].cls];
    if (tag[1].elems !== undefined) return new cls(tag[1].elems.map((el) => decodeTagged(el, errCls)));
    return new cls(tag[1].len);
  }
  if (kind === "detached-ta") return makeDetachedOf(globalThis[tag[1]]);
  if (kind === "dv") return new DataView(new ArrayBuffer(tag[1]));
  if (kind === "ab") return new ArrayBuffer(tag[1]);
  if (kind === "arr") return tag[1].map((el) => decodeTagged(el, errCls));
  if (kind === "shadowed-plain") {
    const a = tag[1].elems.map((el) => decodeTagged(el, errCls));
    a.length = tag[1].bound + 1;
    return a;
  }
  if (kind === "map") {
    return new Map(tag[1].map((e) => [decodeTagged(e[0], errCls), decodeTagged(e[1], errCls)]));
  }
  if (kind === "set") return new Set(tag[1].map((el) => decodeTagged(el, errCls)));
  if (kind === "shadowed-table") {
    const t = tag[1].kind === "map"
      ? new Map(tag[1].entries.map((e) => [decodeTagged(e[0], errCls), decodeTagged(e[1], errCls)]))
      : new Set(tag[1].entries.map((el) => decodeTagged(el, errCls)));
    Object.defineProperty(t, "size", { value: tag[1].size });
    return t;
  }
  if (kind === "err") return new errCls(decodeTagged(tag[1], errCls));
  if (kind === "obj") {
    const o = {};
    for (const e of tag[1]) o[e[0]] = decodeTagged(e[1], errCls);
    return o;
  }
  throw new Error("unknown corpus tag " + kind);
}

/**
 * A plain (JSON-shaped) value's tag for the value-mode union's payloads —
 * strings, numbers and one-level objects of both, the only shapes the
 * results module's Err arms carry. Keys sort, so the object form is stable.
 */
function tagPlain(v) {
  if (typeof v === "string") return ["s", v];
  if (typeof v === "number") return ["num", f64bits(v)];
  if (v === null || typeof v !== "object") return ["s", String(v)];
  return ["o", Object.keys(v).sort().map((k) => [k, tagPlain(v[k])])];
}

/**
 * Tag one VALID call's result for the cross-engine comparison. The result
 * kind is the export's static shape (the corpus carries it), so the float
 * results ride their bit strings and the point/tuple shapes their field
 * walk — NaN and -0.0 compare bit-exactly across engines.
 */
function tagResult(v, res) {
  if (res === "i64") return ["big", v.toString()];
  if (res === "f64") return ["f64", f64bits(v)];
  if (res === "f32") return ["f32", f32bits(v)];
  if (res === "string") return ["str", v];
  if (res === "bool") return ["b", v];
  if (res === "bytes") return ["u8", Array.from(v)];
  if (res === "point") return ["pt", [f64bits(v.x), f64bits(v.y), v.label]];
  if (res === "line") {
    return ["ln", [
      [f64bits(v.a.x), f64bits(v.a.y), v.a.label],
      [f64bits(v.b.x), f64bits(v.b.y), v.b.label],
    ]];
  }
  if (res === "tuple") return ["tup", [f64bits(v[0]), v[1]]];
  if (res === "resval") {
    // The [web.results] value union: the Ok arm's value and the Err arm's
    // carrier name plus its converted payload, both plain-tagged.
    if (v.ok === true) return ["res-ok", tagPlain(v.value)];
    return ["res-err", [v.error.name, tagPlain(v.error.payload)]];
  }
  return ["n", v];
}

/**
 * The corpus engine, in one source for both engines: walk the calls, decode
 * the tagged arguments, call the production glue, record the outcome. The
 * env abstracts the loaders:
 *   state        — the shared host-return overrides (fetch/rows/flip and
 *                  the throws extern's parseThrow/parseOk)
 *   nsOf(mod)    — the pristine module namespace
 *   errClsOf(mod)— the module-named error class (or undefined)
 *   freshImp()   — a fresh impmod instance over the same bytes, its host
 *                  functions reading the CURRENT state (the poison law
 *                  strands what the raising call allocated, so each fresh
 *                  instance is discarded after its call)
 * "fresh" and "host" entries set the state first and reset it after
 * (null = the honest answer: an empty buffer, flip mirroring its argument,
 * parse answering its input's length, twin answering a fresh host object).
 * The host array's slots: [fetch, rows, flip, parseThrow, parseOk, twin].
 */
async function runCorpus(env, corpus) {
  const report = [];
  const state = env.state;
  for (const call of corpus.calls) {
    const cls = env.errClsOf(call.mod);
    let ns;
    if (call.k === "fresh" || call.k === "host") {
      state.fetch = call.host[0] === null ? null : decodeTagged(call.host[0], cls);
      state.rows = call.host[1] === null ? null : decodeTagged(call.host[1], cls);
      state.flip = call.host[2] === null ? undefined : decodeTagged(call.host[2], cls);
      state.parseThrow = call.host[3] === undefined || call.host[3] === null
        ? null
        : decodeTagged(call.host[3], cls);
      state.parseOk = call.host[4] === undefined || call.host[4] === null
        ? null
        : decodeTagged(call.host[4], cls);
      state.twin = call.host[5] === undefined || call.host[5] === null
        ? null
        : decodeTagged(call.host[5], cls);
      ns = call.k === "fresh" ? await env.freshImp() : env.nsOf(call.mod);
    } else {
      ns = env.nsOf(call.mod);
    }
    const args = call.args.map((t) => decodeTagged(t, cls));
    let outcome;
    try {
      const value = ns[call.exp](...args);
      outcome = { threw: false, result: tagResult(value, call.res) };
    } catch (e) {
      outcome = {
        threw: true,
        isTypeError: e instanceof TypeError,
        isRuntimeError: e instanceof WebAssembly.RuntimeError,
        name: e && e.constructor ? e.constructor.name : String(e),
        message: e && e.message !== undefined ? String(e.message) : String(e),
      };
    }
    outcome.live = ns.liveObjects();
    if (call.k === "fresh" || call.k === "host") {
      state.fetch = null;
      state.rows = null;
      state.flip = undefined;
      state.parseThrow = null;
      state.parseOk = null;
      state.twin = null;
    }
    report.push(outcome);
  }
  return report;
}

// ---------------------------------------------------------------------------
// The corpus builder (Node side only): the boundary fuzz's own generator —
// mulberry32, the audited garbage and valid pools, the per-seed workloads —
// hand-copied from tools/boundary-fuzz.test.mjs. Every garbage-pool entry
// is malformed for its kind (the fuzz's standing audit), which the Node leg
// re-checks below: a hostile-marked call that Node answers with a value is
// a corpus bug and fails the run.
// ---------------------------------------------------------------------------

function mulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t) ^ (t >>> 14)) >>> 0;
    return t / 4294967296;
  };
}

class R {
  constructor(seed) {
    this.next = mulberry32(seed);
  }
  f() {
    return this.next();
  }
  int(lo, hi) {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }
  pick(arr) {
    return arr[Math.floor(this.next() * arr.length)];
  }
  chance(p) {
    return this.next() < p;
  }
}

// The fuzz module: one export per boundary kind plus a six-kind mix, the
// composite interop shapes, and the rho_abi v1.2 collection kinds — the
// boundary fuzz's own module, verbatim.
const MODULE_SOURCE = [
  "pub fn addI32(a: i32, b: i32) -> i32 {",
  "  a + b",
  "}",
  "",
  "pub fn addI64(a: i64, b: i64) -> i64 {",
  "  a + b",
  "}",
  "",
  "pub fn halfF64(d: f64) -> f64 {",
  "  d / 2.0",
  "}",
  "",
  "pub fn halfF32(f: f32) -> f32 {",
  "  f / 2.0",
  "}",
  "",
  "pub fn wrapByte(b: byte) -> byte {",
  "  b + 1",
  "}",
  "",
  "pub fn notBool(t: bool) -> bool {",
  "  !t",
  "}",
  "",
  "pub fn echoStr(s: string) -> string {",
  "  s",
  "}",
  "",
  "pub fn lenBytes(b: Bytes) -> i32 {",
  "  b.len()",
  "}",
  "",
  "pub fn copyBytes(a: Array[byte]) -> Array[byte] {",
  "  a",
  "}",
  "",
  "pub fn sumI32(xs: Array[i32]) -> i64 {",
  "  let mut t: i64 = 0;",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    t += xs.get(i) as i64;",
  "    i += 1;",
  "  }",
  "  t",
  "}",
  "",
  "pub fn xorI64(xs: Array[i64]) -> i64 {",
  "  let mut t: i64 = 0;",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    t = t ^ xs.get(i);",
  "    i += 1;",
  "  }",
  "  t",
  "}",
  "",
  "pub fn sumF32(xs: Array[f32]) -> f64 {",
  "  let mut t: f64 = 0.0;",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    t += xs.get(i) as f64;",
  "    i += 1;",
  "  }",
  "  t",
  "}",
  "",
  "pub fn sumF64(xs: Array[f64]) -> f64 {",
  "  let mut t = 0.0;",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    t += xs.get(i);",
  "    i += 1;",
  "  }",
  "  t",
  "}",
  "",
  "pub fn countTrue(xs: Array[bool]) -> i32 {",
  "  let mut t = 0;",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    if xs.get(i) { t += 1; }",
  "    i += 1;",
  "  }",
  "  t",
  "}",
  "",
  "pub fn sumChars(xs: Array[char]) -> i64 {",
  "  let mut t: i64 = 0;",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    t += (xs.get(i) as i32) as i64;",
  "    i += 1;",
  "  }",
  "  t",
  "}",
  "",
  "pub fn echoChar(c: char) -> char {",
  "  c",
  "}",
  "",
  "pub fn mixChar(c: char, n: i32) -> i32 {",
  "  c as i32 + n",
  "}",
  "",
  "pub fn mix(s: string, n: i32, b: Bytes, t: bool, d: f64, l: i64) -> i32 {",
  "  s.len() + n + b.len() + (if t { 1 } else { 0 }) + (d as i32) + (l as i32)",
  "}",
  "",
  "pub struct Point {",
  "  x: f64,",
  "  y: f64,",
  "  label: string,",
  "}",
  "pub struct Line {",
  "  a: Point,",
  "  b: Point,",
  "}",
  "pub enum Shape {",
  "  Circle(f64),",
  "  Pigment(string, i32),",
  "  Bare,",
  "}",
  "pub fn reflect(p: Point) -> Point {",
  "  Point { x: p.y, y: p.x, label: p.label }",
  "}",
  "pub fn ends(l: Line) -> Line {",
  "  Line { a: l.b, b: l.a }",
  "}",
  "pub fn area(s: Shape) -> f64 {",
  "  match s {",
  "    Shape.Circle(r) => 3.0 * r * r,",
  "    _ => 0.0,",
  "  }",
  "}",
  "pub fn maybe(p: Option[Point]) -> i64 {",
  "  match p {",
  "    Some(q) => q.x as i64 + q.y as i64,",
  "    None => -1,",
  "  }",
  "}",
  "pub fn unwrap(r: Result[i32, string]) -> i32 {",
  "  match r {",
  "    Ok(v) => v,",
  "    Err(e) => 0 - e.len() as i32,",
  "  }",
  "}",
  "",
  "pub fn echoPair(t: (i32, string)) -> (i32, string) {",
  "  t",
  "}",
  "pub fn countNames(xs: Array[string]) -> i32 {",
  "  xs.len()",
  "}",
  "pub fn countPts(xs: Array[Point]) -> i32 {",
  "  xs.len()",
  "}",
  "pub fn tabSize(m: Map[string, i32]) -> i32 {",
  "  m.len()",
  "}",
  "pub fn wideMap(m: Map[i32, i64]) -> i32 {",
  "  m.len()",
  "}",
  "pub fn keyI64(m: Map[i64, i32]) -> i32 {",
  "  m.len()",
  "}",
  "pub fn tagSet(s: Set[string]) -> i32 {",
  "  s.len()",
  "}",
  "pub fn setInts(s: Set[i32]) -> i32 {",
  "  s.len()",
  "}",
  "",
].join("\n");

// The import fuzz's module: rich externs whose host returns the wrappers
// validate, plus the throws extern whose wrapper catches — verbatim from
// the fuzz.
const IMPORT_MODULE_SOURCE = [
  'extern "env" fn shout(s: string) -> i32;',
  'extern "env" fn fetch(b: Bytes) -> Bytes;',
  'extern "env" fn rows() -> Array[byte];',
  'extern "env" fn flip(t: bool) -> bool;',
  'extern "env" fn note(n: i32);',
  'extern "dom" throws fn parse(s: string) -> i32;',
  // The extern-handle doors, verbatim with the fuzz's battery:
  // one materializing door (twin), one identity door (adopt), one plain
  // door (label).
  'extern "dom" class Panel {',
  '  new(label: string);',
  '  fn adopt(self, other: Panel);',
  '  fn twin(self) -> Panel;',
  '  fn label(self) -> string;',
  '}',
  "pub fn drive(s: string, b: Bytes, t: bool, n: i32) -> i32 {",
  "  let f = fetch(b);",
  "  let mut total = shout(s) + f.len() + rows().len() + n + (if flip(t) { 1 } else { 0 });",
  "  total",
  "}",
  "pub fn probePanel(s: string) -> i32 {",
  "  let p = Panel.new(s);",
  "  let t = p.twin();",
  "  p.adopt(t);",
  "  p.label().len()",
  "}",
  "pub fn probeParse(s: string) -> string {",
  "  let r = parse(s);",
  "  match r {",
  '    Ok(v) => "ok",',
  '    Err(e) => e.name + "|" + e.message,',
  "  }",
  "}",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

// The value-mode module: the [web.results] battery's project (the manifest
// is project-shaped), verbatim from the fuzz's value-mode battery.
const RESULTS_TOML = [
  "[package]",
  'name = "results"',
  'version = "0.1.0"',
  "",
  "[web.results]",
  'checkedDiv = "value"',
  "",
].join("\n");

const RESULTS_MODULE_SOURCE = [
  "pub enum MathErr { Overflow, Negative(string) }",
  "pub fn checkedDiv(a: i32, b: i32) -> Result[i32, MathErr] {",
  "  if b == 0 {",
  '    Err(MathErr.Negative("division by zero"))',
  "  } else if a == -1 && b == -1 {",
  "    Err(MathErr.Overflow)",
  "  } else {",
  "    Ok(a / b)",
  "  }",
  "}",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

// Every export of the fuzz module with its parameter names and kinds (the
// source labels the glue's TypeErrors spell), plus the static result kind
// the result tagger rides.
const EXPORTS = [
  { name: "addI32", params: ["a", "b"], kinds: ["i32", "i32"] },
  { name: "addI64", params: ["a", "b"], kinds: ["i64", "i64"] },
  { name: "halfF64", params: ["d"], kinds: ["f64"] },
  { name: "halfF32", params: ["f"], kinds: ["f32"] },
  { name: "wrapByte", params: ["b"], kinds: ["byte"] },
  { name: "notBool", params: ["t"], kinds: ["bool"] },
  { name: "echoStr", params: ["s"], kinds: ["string"] },
  { name: "lenBytes", params: ["b"], kinds: ["Bytes"] },
  { name: "copyBytes", params: ["a"], kinds: ["Array[byte]"] },
  { name: "sumI32", params: ["xs"], kinds: ["Array[i32]"] },
  { name: "xorI64", params: ["xs"], kinds: ["Array[i64]"] },
  { name: "sumF32", params: ["xs"], kinds: ["Array[f32]"] },
  { name: "sumF64", params: ["xs"], kinds: ["Array[f64]"] },
  { name: "countTrue", params: ["xs"], kinds: ["Array[bool]"] },
  { name: "sumChars", params: ["xs"], kinds: ["Array[char]"] },
  { name: "echoChar", params: ["c"], kinds: ["char"] },
  { name: "mixChar", params: ["c", "n"], kinds: ["char", "i32"] },
  { name: "mix", params: ["s", "n", "b", "t", "d", "l"], kinds: ["string", "i32", "Bytes", "bool", "f64", "i64"] },
];

const RESULT_KIND = {
  addI32: "i32", addI64: "i64", halfF64: "f64", halfF32: "f32", wrapByte: "byte",
  notBool: "bool", echoStr: "string", lenBytes: "i32", copyBytes: "bytes",
  sumI32: "i64", xorI64: "i64", sumF32: "f64", sumF64: "f64", countTrue: "i32",
  sumChars: "i64", echoChar: "char", mixChar: "i32", mix: "i32",
  reflect: "point", ends: "line", area: "f64", maybe: "i64", unwrap: "i32",
  echoPair: "tuple", countNames: "i32", countPts: "i32", tabSize: "i32",
  wideMap: "i32", keyI64: "i32", tagSet: "i32", setInts: "i32", drive: "i32",
  probeParse: "string", checkedDiv: "resval",
};

const COMPOSITE_EXPORTS = [
  { name: "reflect", param: "p" },
  { name: "ends", param: "l" },
  { name: "area", param: "s" },
  { name: "maybe", param: "p" },
  { name: "unwrap", param: "r" },
  { name: "echoPair", param: "t" },
  { name: "countNames", param: "xs" },
  { name: "countPts", param: "xs" },
  { name: "tabSize", param: "m" },
  { name: "wideMap", param: "m" },
  { name: "keyI64", param: "m" },
  { name: "tagSet", param: "s" },
  { name: "setInts", param: "s" },
];

const MAX_BYTES = 2147483647;
const MAX_WORDS = Math.floor(MAX_BYTES / 4);
const MAX_WIDE = Math.floor(MAX_BYTES / 8);

// The garbage pools, audited malformed for their kind — verbatim from the
// fuzz (the shared junk is shape garbage; the per-kind entries sit just
// outside each law; null is absent everywhere except the shells that must
// refuse it, because null is the boundary's ALLOCATION-FAILURE report).
const JUNK = [undefined, null, {}, [], () => 1, Symbol("fuzz")];
const ARRAY_JUNK = JUNK.filter((v) => !Array.isArray(v));
const GARBAGE = {
  i32: [...JUNK, "42", "NaN", "Infinity", "-Infinity", 1.5, NaN, Infinity, -Infinity,
    2 ** 31, -(2 ** 31) - 1, 2 ** 53, 42n, 2n ** 31n, -(2n ** 63n)],
  i64: [...JUNK, "42", "1e999", 1.5, 2.5, NaN, Infinity, -Infinity,
    2 ** 53, 1e20, -(2 ** 53) - 2, 2n ** 63n, -(2n ** 63n) - 1n, 2n ** 64n, 2n ** 100n, -(2n ** 100n)],
  f32: [...JUNK, "1.5", "NaN", "Infinity", "-Infinity", 1n, 2n ** 64n],
  f64: [...JUNK, "1.5", "NaN", "Infinity", "-Infinity", 1n, 2n ** 64n],
  byte: [...JUNK, "128", "255", -1, 256, 1.5, 255.5, NaN, Infinity, -Infinity,
    0n, 2n ** 8n, 2 ** 31],
  char: [...JUNK, "65", -1, 0xd800, 0xdfff, 0x10ffff + 1, -0x10ffff - 1, 1.5, 65.5,
    NaN, Infinity, -Infinity, 0n, 65n, 2n ** 21n, 2 ** 31, 2 ** 53 + 1],
  bool: [undefined, null, 0, 1, -1, "true", "false", "", NaN, Infinity, {}, [], 1n, Symbol("fuzz")],
  string: [...JUNK, 42, -0, NaN, Infinity, 1n, 2n ** 64n],
  // The byte kinds' pool mirrors tools/boundary-fuzz.test.mjs's own after
  // declaration polish slice 5: a DataView and a Uint8ClampedArray ARE
  // valid Bytes/Array[byte] crossings now (the unsigned 8-bit views and
  // DataView at every crossing; the wrong element type stays refused), so
  // neither rides the hostile pool any more.
  Bytes: [...JUNK, "bytes", 42, NaN, Infinity, 1n,
    new ArrayBuffer(8), new Int8Array(4), new BigUint64Array(2),
    { length: 4, 0: 1 }],
  "Array[byte]": [...JUNK, "bytes", 42, NaN, Infinity, 1n,
    new ArrayBuffer(8), new Int8Array(4), new BigUint64Array(2),
    { length: 4, 0: 1 }],
  "Array[i32]": [...ARRAY_JUNK, "rows", 42, NaN, true, 1n,
    new Uint8Array(4), new BigInt64Array(2), new Float64Array(2), new Uint32Array(2),
    new DataView(new ArrayBuffer(8)), new ArrayBuffer(8), { length: 2, 0: 1, 1: 2 },
    [1.5], [2 ** 31], [NaN], [1, undefined], [1n], [""],
    shadowedPlain(MAX_WORDS), makeDetachedOf(Int32Array)],
  "Array[i64]": [...ARRAY_JUNK, "rows", 42, NaN, true, 1,
    new Uint8Array(4), new Int32Array(2), new Float32Array(2), new BigUint64Array(2),
    new DataView(new ArrayBuffer(8)), new ArrayBuffer(8), { length: 1, 0: 0n },
    [2 ** 53], [2n ** 63n], [-(2n ** 63n) - 1n], [0n, 1.5], ["x"], [7, 2.5],
    shadowedPlain(MAX_WIDE), makeDetachedOf(BigInt64Array)],
  "Array[f32]": [...ARRAY_JUNK, "rows", 42, true, 1n,
    new Int32Array(2), new Float64Array(2), new BigInt64Array(2),
    new DataView(new ArrayBuffer(8)), new ArrayBuffer(8), { length: 1, 0: 1.5 },
    ["1.5"], [1n], [{}], [1, undefined],
    shadowedPlain(MAX_WORDS), makeDetachedOf(Float32Array)],
  "Array[f64]": [...ARRAY_JUNK, "rows", 42, true, 1n,
    new Int32Array(2), new Float32Array(2), new BigInt64Array(2),
    new DataView(new ArrayBuffer(8)), new ArrayBuffer(8), { length: 1, 0: 1.5 },
    ["x"], [1n], [undefined],
    shadowedPlain(MAX_WIDE), makeDetachedOf(Float64Array)],
  "Array[bool]": [...ARRAY_JUNK, "rows", 42, 1, 0, NaN, 1n,
    new Int32Array(2), new Uint8Array(2), new DataView(new ArrayBuffer(8)),
    new ArrayBuffer(8), { length: 1, 0: true },
    [1], [0], ["true"], [null], [true, undefined],
    shadowedPlain(MAX_WORDS)],
  "Array[char]": [...ARRAY_JUNK, "rows", 42, true, 1n,
    new Int32Array(2), new Uint8Array(2), new Float64Array(2), new BigInt64Array(2),
    new DataView(new ArrayBuffer(8)), new ArrayBuffer(8), { length: 1, 0: 65 },
    [0xd800], [0xdfff], [-1], [0x10ffff + 1], [65.5], ["A"], [1n], [65, undefined],
    shadowedPlain(MAX_WORDS), makeDetachedOf(Uint32Array)],
};

// Valid pools at the boundary's edges — verbatim from the fuzz.
const VALID = {
  i32: [0, -0, 1, -1, 7, 2147483647, -2147483648],
  i64: [0n, -1n, 1n, 42n, (1n << 63n) - 1n, -(1n << 63n),
    0, 5, -5, 2 ** 53 - 1, -(2 ** 53) + 1],
  f32: [0, -0.0, 1.5, -2.25, NaN, Infinity, -Infinity, 5e-324],
  f64: [0, -0.0, 1.5, -2.25, NaN, Infinity, -Infinity, 5e-324],
  byte: [0, 1, 127, 200, 255],
  char: [0, 1, 65, 0x10ffff, 0xd7ff, 0xe000, 0x1f389],
  bool: [true, false],
  string: ["", "rho", "héllo → 🎉", "\uD800", "\uDC00\uD800", "NaN", "Infinity", "x".repeat(64)],
  Bytes: [new Uint8Array([1, 2, 3]), new Uint8Array(0), new Uint8Array([255, 0, 128])],
  "Array[byte]": [new Uint8Array([9, 8, 7, 0]), new Uint8Array(1)],
  "Array[i32]": [new Int32Array([1, -2, 3]), new Int32Array(0), [4, 5, -2147483648, 2147483647]],
  "Array[i64]": [new BigInt64Array([1n, -2n]), new BigInt64Array(0), [7n, -(1n << 63n)],
    [7, 15], [7n, 8, -(2 ** 53) + 1]],
  "Array[f32]": [new Float32Array([1.5, -2.25]), new Float32Array(0), [0.5, NaN, Infinity]],
  "Array[f64]": [new Float64Array([1.5, -2.25]), new Float64Array(0), [0.5, NaN, -Infinity, 5e-324]],
  "Array[bool]": [[true, false], [], [true]],
  "Array[char]": [new Uint32Array([65, 0x1f389]), new Uint32Array(0), [0, 0x10ffff, 0xe000]],
};

// A Uint8Array whose (shadowed) length claims one byte past the glue's
// allocation bound: type-valid, length-malformed.
const SHADOWED = new Uint8Array(0);
Object.defineProperty(SHADOWED, "length", { value: MAX_BYTES + 1 });

/** A plain array whose shadowed length claims one element past the bound. */
function shadowedPlain(bound) {
  const a = [1];
  a.length = bound + 1;
  return a;
}

/** A Map or Set whose own `size` lies past the element bound. */
function shadowedTable(t) {
  Object.defineProperty(t, "size", { value: MAX_WORDS + 1 });
  return t;
}

// Garbage for a rich host result and for the bool mirror — verbatim from
// the fuzz (null/undefined absent: the allocation-failure report, never
// garbage).
const RESULT_GARBAGE = [42, -0, NaN, Infinity, "str", {}, [], () => 1, Symbol("fuzz"), 7n, true, false,
  new DataView(new ArrayBuffer(8)), new ArrayBuffer(8), new Int8Array(4), new BigUint64Array(2)];
// The byte-kind positions' audited pool (declaration polish's view law): a
// DataView IS a valid byte-kind host return now — the audit removes exactly
// the accepted view from what the fresh-poison loop may feed fetch/rows,
// the same split the fuzz's BYTE_KIND_RESULT_GARBAGE keeps.
const BYTE_KIND_RESULT_GARBAGE = RESULT_GARBAGE.filter((v) => !(v instanceof DataView));
const BOOL_GARBAGE = [0, 1, -1, "true", NaN, {}, []];

// The extern-handle door's garbage: every entry that is not reference-shaped
// must raise (the fuzz's pool verbatim) — objects/arrays/functions are the
// VALID pool (the object table's law), never garbage here.
const EXTERN_HANDLE_GARBAGE = [42, -0, NaN, Infinity, "str", "", 7n, true, false, Symbol("fuzz")];

// The throws extern's Ok-arm garbage: the rich-result garbage audited
// against the declared return's i32 law (42 and -0 are VALID answers), the
// fuzz's pool shape.
const OK_GARBAGE = RESULT_GARBAGE.filter(
  (v) => !(typeof v === "number" && Number.isSafeInteger(v) && v >= -2147483648 && v <= 2147483647),
);

// The composite pools — verbatim from the fuzz.
const C_POINTS = [
  { x: 1.5, y: 2.5, label: "origin" },
  { x: 0, y: -0.0, label: "" },
  { x: -3, y: 4, label: "héllo → 🎉" },
];
const C_SHAPES = [
  "Bare",
  { tag: "Circle", f0: 2 },
  { tag: "Pigment", f0: "red", f1: 7 },
];
const C_I32S = [0, 5, -2, 2147483647, -2147483648];
const C_ERRS = ["boom", "", "héllo"];
const C_TUPLES = [[7, "seven"], [0, ""], [-2147483648, "héllo → 🎉"]];
const C_STRING_ARRAYS = [[], ["a", "b"], ["héllo → 🎉", ""]];
const C_POINT_ARRAYS = [[], C_POINTS.slice(0, 1), C_POINTS.slice(0, 2)];
const C_STRING_MAPS = [new Map(), new Map([["a", 1], ["b", -2]])];
const C_WIDE_MAPS = [new Map([[0, 0n]]), new Map([[7, 5n], [-2, -(1n << 63n)]])];
const C_I64_KEY_MAPS = [new Map([[0n, 1]]), new Map([[7n, 2], [-(1n << 63n), -3]])];
const C_STRING_SETS = [new Set(), new Set(["a", "héllo"])];
const C_I32_SETS = [new Set([5]), new Set([0, -2147483648])];

const SHELL_GARBAGE = [undefined, null, 0, 42, NaN, true, "", "Point", [], [1, 2], () => 1, Symbol("fuzz")];
const STRUCT_GARBAGE = [
  { x: 1, y: 2 }, // missing field
  { x: 1, y: 2, label: "l", junk: 1 }, // extra field
  { x: 1, y: 2, label: 5 }, // wrong leaf kind
  { x: "s", y: 2, label: "l" }, // wrong f64 leaf
  [],
  null,
];
const ENUM_GARBAGE = [
  "Triangle", // unknown variant name
  "Circle", // payload variant spelled as a bare string
  "Pigment",
  { tag: "Triangle", f0: 1 }, // unknown tag object
  { tag: "Bare" }, // payload-less variant as an object
  { tag: "Circle" }, // missing payload
  { tag: "Circle", f0: 1, f1: 2 }, // extra payload
  { tag: "Circle", f0: "x" }, // wrong payload kind
  { tag: 7, f0: 1 }, // non-string tag
  null,
  0,
];
const OPTION_GARBAGE = [0, 42, -1, "x", {}, [], true,
  { x: 1, y: 2 }, // inner struct missing a field
  { x: "s", y: 2, label: "l" }]; // inner leaf wrong
// The composite Result garbage: the Err-arm entries ride the module-named
// error class, which exists only after the glue is imported — the pool is
// assembled below, next to ERR_CLS (the fuzz's pool shape, verbatim).
const RESULT_GARBAGE_SCALAR = [null, {}, "x", true, 1.5, NaN, 2 ** 31, -(2 ** 31) - 1];

const COLLECTION_SHELL_GARBAGE = SHELL_GARBAGE.filter((v) => !Array.isArray(v));

function hostilePointShaped(r) {
  const p = r.pick(C_POINTS);
  const kind = r.int(0, 2);
  if (kind === 0) {
    const q = { ...p };
    delete q[r.pick(["x", "y", "label"])];
    return q;
  }
  if (kind === 1) {
    const q = { ...p };
    q[r.pick(["junk", "extra", "z"])] = 1;
    return q;
  }
  const q = { ...p };
  if (r.chance(0.5)) q[r.pick(["x", "y"])] = r.pick(GARBAGE.f64);
  else q.label = r.pick(GARBAGE.string);
  return q;
}

function hostilePoint(r) {
  // A Shape value where the struct is expected is its own hostile shape.
  if (r.chance(0.15)) return r.pick(C_SHAPES);
  if (r.chance(0.3)) return r.pick(COLLECTION_SHELL_GARBAGE);
  return hostilePointShaped(r);
}

function hostileLine(r) {
  if (r.chance(0.25)) return r.pick(SHELL_GARBAGE);
  const kind = r.int(0, 2);
  if (kind === 0) return { a: hostilePointShaped(r), b: r.pick(C_POINTS) };
  if (kind === 1) return { a: r.pick(C_POINTS), b: hostilePointShaped(r) };
  const l = { a: r.pick(C_POINTS), b: r.pick(C_POINTS) };
  if (r.chance(0.5)) {
    delete l[r.pick(["a", "b"])];
    return l;
  }
  l[r.pick(["junk", "c"])] = 1;
  return l;
}

function hostileOpt(r) {
  // null stays out: it is the None arm, a VALID Option[Point] value.
  if (r.chance(0.4)) return r.pick(OPTION_GARBAGE);
  return hostilePointShaped(r);
}

/**
 * The composite Result garbage, assembled once the glue's error class
 * exists: three Err-arm instances with payloads of the wrong kind (a
 * number, null, an object — each refused at the Err arm) ahead of the
 * scalar Ok-arm garbage, the fuzz's pool shape verbatim.
 */
function makeResultGarbageComposite(errCls) {
  return [new errCls(42), new errCls(null), new errCls({}), ...RESULT_GARBAGE_SCALAR];
}

function hostileResult(r, resultGarbage) {
  if (r.chance(0.4)) return r.pick(resultGarbage);
  // An Ok payload from the leaf garbage (the Ok arm validates like any i32).
  return r.pick(GARBAGE.i32);
}

function hostileTuple(r) {
  if (r.chance(0.3)) return r.pick(COLLECTION_SHELL_GARBAGE);
  const kind = r.int(0, 2);
  if (kind === 0) {
    // A wrong arity (short and long both refuse at the tuple itself).
    return r.chance(0.5) ? r.pick(C_TUPLES).slice(0, 1) : [...r.pick(C_TUPLES), 1];
  }
  if (kind === 1) {
    return r.chance(0.5) ? [r.pick(GARBAGE.i32), r.pick(C_TUPLES)[1]] : [r.pick(C_TUPLES)[0], r.pick(GARBAGE.string)];
  }
  // A right-shaped tuple with both elements wrong: the FIRST one is named.
  return [r.pick(GARBAGE.i32), r.pick(GARBAGE.string)];
}

function hostileStringArray(r) {
  if (r.chance(0.3)) return r.pick(COLLECTION_SHELL_GARBAGE);
  if (r.chance(0.5)) {
    const good = r.pick(C_STRING_ARRAYS);
    const bad = r.pick([7, 1.5, {}, ["nested"], null]);
    return [...good, bad];
  }
  return shadowedPlain(MAX_WORDS);
}

function hostilePointArray(r) {
  if (r.chance(0.3)) return r.pick(COLLECTION_SHELL_GARBAGE);
  const good = r.pick(C_POINT_ARRAYS);
  const kind = r.int(0, 1);
  if (kind === 0) return [...good, r.pick([7, "x", null, { x: 1, y: 2 }])];
  return [...good, hostilePointShaped(r)];
}

function hostileStringMap(r) {
  if (r.chance(0.2)) return r.pick(COLLECTION_SHELL_GARBAGE);
  if (r.chance(0.15)) return shadowedTable(new Map([["a", 1]]));
  const kind = r.int(0, 2);
  if (kind === 0) {
    return new Map([[r.pick([7, 1.5, true, {}, null, [1]]), 1], ["b", 2]]);
  }
  if (kind === 1) {
    return new Map([["a", r.pick([1.5, NaN, "x", {}, 2 ** 31, undefined])]]);
  }
  return new Map([["a", hostilePointShaped(r)]]);
}

function hostileWideMap(r) {
  if (r.chance(0.3)) return r.pick(COLLECTION_SHELL_GARBAGE);
  if (r.chance(0.4)) {
    return new Map([[r.pick(["x", 1.5, {}, NaN]), 1n]]);
  }
  return new Map([[r.pick(C_I32S), r.pick([1.5, 2 ** 53, "x", NaN, 2n ** 63n, undefined])]]);
}

function hostileI64KeyMap(r) {
  if (r.chance(0.3)) return r.pick(COLLECTION_SHELL_GARBAGE);
  if (r.chance(0.4)) {
    return new Map([[r.pick(["x", 1.5, {}, NaN, 2 ** 53]), 1]]);
  }
  return new Map([[r.pick([0n, 7n]), r.pick([1.5, 2 ** 31, "x", NaN, undefined])]]);
}

function hostileStringSet(r) {
  if (r.chance(0.3)) return r.pick(COLLECTION_SHELL_GARBAGE);
  if (r.chance(0.15)) return shadowedTable(new Set(["a"]));
  return new Set([...r.pick(C_STRING_SETS), r.pick([7, 1.5, {}, ["keep"], null])]);
}

function hostileI32Set(r) {
  if (r.chance(0.3)) return r.pick(COLLECTION_SHELL_GARBAGE);
  return new Set([...r.pick(C_I32_SETS), r.pick([1.5, NaN, "x", {}, undefined])]);
}

/** The seeded valid argument for one composite export. */
function validArgOf(exp, r, errCls) {
  switch (exp.name) {
    case "reflect": return r.pick(C_POINTS);
    case "ends": return { a: r.pick(C_POINTS), b: r.pick(C_POINTS) };
    case "area": return r.pick(C_SHAPES);
    case "maybe": return r.chance(0.5) ? null : r.pick(C_POINTS);
    case "unwrap": return r.chance(0.5) ? r.pick(C_I32S) : new errCls(r.pick(C_ERRS));
    case "echoPair": return r.pick(C_TUPLES);
    case "countNames": return r.pick(C_STRING_ARRAYS);
    case "countPts": return r.pick(C_POINT_ARRAYS);
    case "tabSize": return r.pick(C_STRING_MAPS);
    case "wideMap": return r.pick(C_WIDE_MAPS);
    case "keyI64": return r.pick(C_I64_KEY_MAPS);
    case "tagSet": return r.pick(C_STRING_SETS);
    case "setInts": return r.pick(C_I32_SETS);
    default: throw new Error("no valid pool for " + exp.name);
  }
}

function hostileArgOf(exp, r, resultGarbage) {
  switch (exp.name) {
    case "reflect": return hostilePoint(r);
    case "ends": return hostileLine(r);
    case "area": return r.chance(0.5) ? r.pick(ENUM_GARBAGE) : hostilePointShaped(r);
    case "maybe": return hostileOpt(r);
    case "unwrap": return hostileResult(r, resultGarbage);
    case "echoPair": return hostileTuple(r);
    case "countNames": return hostileStringArray(r);
    case "countPts": return hostilePointArray(r);
    case "tabSize": return hostileStringMap(r);
    case "wideMap": return hostileWideMap(r);
    case "keyI64": return hostileI64KeyMap(r);
    case "tagSet": return hostileStringSet(r);
    case "setInts": return hostileI32Set(r);
    default: throw new Error("no hostile pool for " + exp.name);
  }
}

// ---------------------------------------------------------------------------
// encodeTagged: the corpus builder's inverse of decodeTagged (Node side
// only — the page only ever decodes). The special shapes (shadowed lengths,
// detached buffers, shadowed table sizes, module-named errors) are detected
// structurally so the pools can hand over values directly.
// ---------------------------------------------------------------------------

function encodeTagged(v, errCls) {
  if (v === undefined) return ["u"];
  if (v === null) return ["nl"];
  const t = typeof v;
  if (t === "boolean") return ["b", v];
  if (t === "number") return ["num", f64bits(v)];
  if (t === "bigint") return ["big", v.toString()];
  if (t === "string") return ["str", v];
  if (t === "symbol") return ["sym", v.description];
  if (t === "function") return ["fn"];
  if (errCls !== undefined && v instanceof errCls) return ["err", encodeTagged(v.payload, errCls)];
  if (v instanceof Uint8Array) {
    if (v.byteLength === 0 && v.length !== 0) return ["shadowed-u8", v.length];
    if (v.byteLength === 0 && isDetached(v)) return ["detached-u8"];
    return ["u8", Array.from(v)];
  }
  // DataView is a view too — it must be routed before the typed-array walk.
  if (v instanceof DataView) return ["dv", v.byteLength];
  if (ArrayBuffer.isView(v)) {
    const cls = v.constructor.name;
    if (v.byteLength === 0 && isDetached(v)) return ["detached-ta", cls];
    const elems = [];
    for (let i = 0; i < v.length; i++) elems.push(encodeTagged(v[i], errCls));
    return ["ta", { cls, elems }];
  }
  if (v instanceof ArrayBuffer) return ["ab", v.byteLength];
  if (Array.isArray(v)) {
    if (v.length > 1024) {
      // A shadowed-length plain array: the real elements are the prefix.
      const elems = [];
      for (let i = 0; i < Math.min(v.length, 8) && v[i] !== undefined; i++) elems.push(encodeTagged(v[i], errCls));
      return ["shadowed-plain", { elems, bound: v.length - 1 }];
    }
    return ["arr", v.map((el) => encodeTagged(el, errCls))];
  }
  if (v instanceof Map || v instanceof Set) {
    const shadowed = Object.getOwnPropertyDescriptor(v, "size") !== undefined;
    if (shadowed) {
      const fakeSize = Object.getOwnPropertyDescriptor(v, "size").value;
      const entries = v instanceof Map
        ? [...v.entries()].map((e) => [encodeTagged(e[0], errCls), encodeTagged(e[1], errCls)])
        : [...v.values()].map((el) => encodeTagged(el, errCls));
      return ["shadowed-table", { kind: v instanceof Map ? "map" : "set", entries, size: fakeSize }];
    }
    return v instanceof Map
      ? ["map", [...v.entries()].map((e) => [encodeTagged(e[0], errCls), encodeTagged(e[1], errCls)])]
      : ["set", [...v.values()].map((el) => encodeTagged(el, errCls))];
  }
  if (t === "object") {
    return ["obj", Object.keys(v).map((k) => [k, encodeTagged(v[k], errCls)])];
  }
  throw new Error("no corpus encoding for " + t);
}

// ---------------------------------------------------------------------------
// The production glue: both modules build through the real CLI, the way the
// boundary fuzz builds its own. One build per module, then the glue text is
// read (the page side ships it as a blob module) and the scratch removed.
// ---------------------------------------------------------------------------

function buildWebGlue(dir, stem, source) {
  const rhoFile = join(dir, stem + ".rho");
  writeFileSync(rhoFile, source);
  const build = spawnSync(
    process.execPath,
    [CLI, "build", rhoFile, "-o", join(dir, stem + ".wasm"), "--web"],
    { encoding: "utf8" },
  );
  assert.equal(build.status, 0, `build failed: ${build.stderr}`);
  return {
    js: readFileSync(join(dir, stem + ".js"), "utf8"),
    wasm: readFileSync(join(dir, stem + ".wasm")),
  };
}

/** A project build (`rho.toml` + `src/main.rho`) — where the [web.results] table lives. */
function buildWebProjectGlue(dir, toml, source) {
  writeFileSync(join(dir, "rho.toml"), toml);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "main.rho"), source);
  const build = spawnSync(
    process.execPath,
    [CLI, "build", "-o", "out.wasm", "--web"],
    { encoding: "utf8", cwd: dir },
  );
  assert.equal(build.status, 0, `build failed: ${build.stderr}`);
  return {
    js: readFileSync(join(dir, "out.js"), "utf8"),
    wasm: readFileSync(join(dir, "out.wasm")),
  };
}

const buildDir = mkdtempSync(join(SCRATCH_ROOT, "rho-secpol-corpus-"));
let fuzzGlueArtifacts;
let impGlueArtifacts;
let resGlueArtifacts;
try {
  fuzzGlueArtifacts = buildWebGlue(buildDir, "fuzzmod", MODULE_SOURCE);
  impGlueArtifacts = buildWebGlue(buildDir, "impmod", IMPORT_MODULE_SOURCE);
  const resDir = join(buildDir, "resproj");
  mkdirSync(resDir, { recursive: true });
  resGlueArtifacts = buildWebProjectGlue(resDir, RESULTS_TOML, RESULTS_MODULE_SOURCE);
  // The import side needs no error class (no Result crosses), the export
  // side does — the corpus builder hands it to the Result pools.
  const fuzzGlue = await import(pathToFileURL(join(buildDir, "fuzzmod.js")));
  const impGlue = await import(pathToFileURL(join(buildDir, "impmod.js")));
  const resGlue = await import(pathToFileURL(join(resDir, "out.js")));
  var glueNamespaces = { fuzzmod: fuzzGlue, impmod: impGlue, resmod: resGlue };
} finally {
  rmSync(buildDir, { recursive: true, force: true });
}

const MOD = {
  fuzzmod: { load: "loadFuzzmod", errClass: "FuzzmodRhoError" },
  impmod: { load: "loadImpmod", errClass: "__none__" },
  resmod: { load: "loadOut", errClass: "OutRhoError" },
};
const ERR_CLS = glueNamespaces.fuzzmod[MOD.fuzzmod.errClass];
assert.equal(typeof ERR_CLS, "function", "a Result export makes the glue export the module-named error class");
const RES_ERR_CLS = glueNamespaces.resmod[MOD.resmod.errClass];
assert.equal(typeof RES_ERR_CLS, "function", "a value-mode Result export makes its glue export the error class");

// The corpus's fixed seed ranges: recorded slices of the fuzz's own seed
// range per battery (the fuzz runs 600/300/200 in full; this leg takes the
// opening slice of each — the same generator, the same per-seed shapes).
const FLAT_SEEDS = 50;
const COMPOSITE_SEEDS = 30;
const IMPORT_SEEDS = 20;
const RESULTS_SEEDS = 20;

/** The flat battery: the fuzz's fuzzSeed workload, minus its predictions. */
function buildFlatBattery(calls) {
  for (let seed = 1; seed <= FLAT_SEEDS; seed++) {
    const r = new R(seed);
    const order = [...EXPORTS];
    const cut = r.int(0, order.length - 1);
    const rotated = [...order.slice(cut), ...order.slice(0, cut)];
    const push = (exp, args, audit) =>
      calls.push({ k: "call", mod: "fuzzmod", exp: exp.name, args, res: RESULT_KIND[exp.name], audit });
    for (const exp of rotated) {
      const validArgs = exp.kinds.map((k) => r.pick(VALID[k]));
      push(exp, validArgs.map((a) => encodeTagged(a, ERR_CLS)), "valid");

      // One poisoned position, valid elsewhere.
      const at = r.int(0, exp.kinds.length - 1);
      const args = validArgs.slice();
      args[at] = r.pick(GARBAGE[exp.kinds[at]]);
      push(exp, args.map((a) => encodeTagged(a, ERR_CLS)), "hostile");

      // The all-garbage tuple.
      if (r.chance(0.5)) {
        const all = exp.kinds.map((k) => r.pick(GARBAGE[k]));
        push(exp, all.map((a) => encodeTagged(a, ERR_CLS)), "hostile");
      }

      // The truncated call.
      if (r.chance(0.3) && exp.kinds.length > 1) {
        const keep = r.int(1, exp.kinds.length - 1);
        push(exp, validArgs.slice(0, keep).map((a) => encodeTagged(a, ERR_CLS)), "hostile");
      }
    }

    // The shadowed-length buffer against a buffer-carrying export.
    if (r.chance(0.5)) {
      const exp = r.pick(EXPORTS.filter((e) => e.kinds.includes("Bytes") || e.kinds.includes("Array[byte]")));
      const pos = exp.kinds.findIndex((k) => k === "Bytes" || k === "Array[byte]");
      const args = exp.kinds.map((k, i) => (i === pos ? SHADOWED : r.pick(VALID[k])));
      push(exp, args.map((a) => encodeTagged(a, ERR_CLS)), "hostile");
    }

    // A detached buffer against the same exports.
    if (r.chance(0.5)) {
      const exp = r.pick(EXPORTS.filter((e) => e.kinds.includes("Bytes") || e.kinds.includes("Array[byte]")));
      const pos = exp.kinds.findIndex((k) => k === "Bytes" || k === "Array[byte]");
      const args = exp.kinds.map((k, i) => (i === pos ? makeDetached() : r.pick(VALID[k])));
      push(exp, args.map((a) => encodeTagged(a, ERR_CLS)), "hostile");
    }
  }
}

/** The composite battery: the fuzz's composite workload. */
function buildCompositeBattery(calls) {
  const resultGarbage = makeResultGarbageComposite(ERR_CLS);
  for (let seed = 1; seed <= COMPOSITE_SEEDS; seed++) {
    const r = new R(seed);
    const order = [...COMPOSITE_EXPORTS];
    const cut = r.int(0, order.length - 1);
    const rotated = [...order.slice(cut), ...order.slice(0, cut)];
    const push = (exp, value, audit) =>
      calls.push({ k: "call", mod: "fuzzmod", exp: exp.name, args: [encodeTagged(value, ERR_CLS)], res: RESULT_KIND[exp.name], audit });
    for (const exp of rotated) {
      push(exp, validArgOf(exp, r, ERR_CLS), "valid");
      push(exp, hostileArgOf(exp, r, resultGarbage), "hostile");
      if (r.chance(0.5)) push(exp, hostileArgOf(exp, r, resultGarbage), "hostile");
    }
  }
}

/** The import battery: the fuzz's poisoned-return workload, plus the throws extern's. */
function buildImportBattery(calls) {
  const enc = (v) => encodeTagged(v, ERR_CLS);
  const drive = (args, res) => ({ exp: "drive", args, res });
  const probeParse = (args, res) => ({ exp: "probeParse", args, res });
  for (let seed = 1; seed <= IMPORT_SEEDS; seed++) {
    const r = new R(seed);
    // (1) One poisoned result position per seed, on a FRESH instance (the
    // raising call strands what it allocated — the instance is discarded).
    const poisoned = r.int(0, 2);
    const fetch = poisoned === 0 ? r.pick(BYTE_KIND_RESULT_GARBAGE) : null;
    const rows = poisoned === 1 ? r.pick(BYTE_KIND_RESULT_GARBAGE) : null;
    const flip = poisoned === 2 ? r.pick(BOOL_GARBAGE) : null;
    const n = r.int(-1000, 1000);
    calls.push({
      k: "fresh", mod: "impmod",
      host: [fetch === null ? null : enc(fetch), rows === null ? null : enc(rows), flip === null ? null : enc(flip)],
      ...drive([enc("s"), enc(new Uint8Array([1])), enc(true), enc(n)], "i32"),
      audit: "hostile",
    });
    // (2) The recovery call on the pristine instance (the state is honest).
    const n2 = r.int(0, 9);
    calls.push({
      k: "host", mod: "impmod", host: [null, null, null],
      ...drive([enc("héllo"), enc(new Uint8Array(0)), enc(true), enc(n2)], "i32"),
      audit: "valid",
    });
    // (3) The throws extern's poisoned Ok arm: the wrapper's checkV runs
    // before anything builds, the raise takes the module call's unwind, and
    // the fresh-instance law holds the strand. The seed picks from the
    // Ok-arm garbage (audited i32-invalid — the fuzz's pool).
    calls.push({
      k: "fresh", mod: "impmod",
      host: [null, null, null, null, enc(r.pick(OK_GARBAGE))],
      ...probeParse([enc("s")], "string"),
      audit: "hostile",
    });
    // (4) The catch row on the pristine instance: a seeded throw shape
    // (an Error, a raw number, a plain object) lands as the Err arm's two
    // facts — the seeded spelling the string result carries.
    const shape = seed % 3;
    const throwTag = shape === 0 ? ["jerr", ["TypeError", "bad input: boom"]]
      : shape === 1 ? ["num", f64bits(42)]
        : ["obj", []];
    const want = shape === 0 ? "TypeError|bad input: boom" : shape === 1 ? "number|42" : "object|[object Object]";
    calls.push({
      k: "host", mod: "impmod", host: [null, null, null, throwTag, null],
      ...probeParse([enc("boom")], "string"),
      audit: "valid",
      expect: ["str", want],
    });
    // (5) The Ok row: the honest answer crosses wrapped.
    calls.push({
      k: "host", mod: "impmod", host: [null, null, null, null, null],
      ...probeParse([enc("hi")], "string"),
      audit: "valid",
      expect: ["str", "ok"],
    });
    // (6) The extern-handle door's poison: a non-reference-shaped
    // twin answer must raise TypeError naming the door BEFORE anything
    // materializes — the fresh-instance unwind law holds the strand.
    const poison = enc(r.pick(EXTERN_HANDLE_GARBAGE));
    calls.push({
      k: "fresh", mod: "impmod",
      host: [null, null, null, null, null, poison],
      ...{ exp: "probePanel", args: [enc("x")], res: "i32" },
      audit: "hostile",
    });
    // (7) The recovery row on the pristine instance: the honest twin
    // materializes, adopt crosses the handle back, the drive answers the
    // label's length and nothing stays live.
    calls.push({
      k: "host", mod: "impmod", host: [null, null, null, null, null, null],
      ...{ exp: "probePanel", args: [enc("box")], res: "i32" },
      audit: "valid",
      expect: ["n", 3],
    });
  }
}

/** The value-mode battery: the [web.results] module's arms and argument law. */
function buildResultsBattery(calls) {
  const enc = (v) => encodeTagged(v, undefined);
  // The valid pools at the arms' edges — the seeded b pool never carries 0
  // (the Negative arm rides pins) or -1 (with a = i32.MIN the division
  // itself would trap), the fuzz's own law.
  const VALID_A = [0, 5, -2, 7, 2147483647, -2147483648];
  const VALID_B = [2, -2, 3, 7];
  const mirror = (a, b) => {
    if (b === 0) return { ok: false, payload: { tag: "Negative", f0: "division by zero" } };
    if (a === -1 && b === -1) return { ok: false, payload: "Overflow" };
    return { ok: true, value: Math.trunc(a / b) + 0 };
  };
  for (let seed = 1; seed <= RESULTS_SEEDS; seed++) {
    const r = new R(seed);
    // (1) The valid row: either arm, the mirror's answer as the expectation.
    const a = r.pick(VALID_A);
    const b = r.pick(VALID_B);
    const want = mirror(a, b);
    calls.push({
      k: "call", mod: "resmod", exp: "checkedDiv",
      args: [enc(a), enc(b)], res: "resval", audit: "valid",
      expect: want.ok ? ["res-ok", ["num", f64bits(want.value)]] : ["res-err", ["RhoError", tagPlain(want.payload)]],
    });
    // (2) The hostile row: one garbage i32 position, the caller mistake
    // staying a TypeError (the throw channel).
    const ga = r.pick(GARBAGE.i32);
    const args = r.chance(0.5) ? [ga, b] : [a, ga];
    calls.push({
      k: "call", mod: "resmod", exp: "checkedDiv",
      args: [enc(args[0]), enc(args[1])], res: "resval", audit: "hostile",
    });
    // (3) The Err arm as a value: the business failure answers, never throws.
    calls.push({
      k: "call", mod: "resmod", exp: "checkedDiv",
      args: [enc(r.pick([1, -7, 100])), enc(0)], res: "resval", audit: "valid",
      expect: ["res-err", ["RhoError", ["o", [["f0", ["s", "division by zero"]], ["tag", ["s", "Negative"]]]]]],
    });
  }
}

/** The canonical pins: fixed calls with pinned expectations. */
function buildCanonicalPins(calls) {
  const enc = (v) => encodeTagged(v, ERR_CLS);
  const pin = (mod, k, host, exp, args, expect) =>
    calls.push({ k, mod, host, exp, args: args.map((a) => enc(a)), res: RESULT_KIND[exp], expect, audit: "valid" });
  const flat = (exp, args, expect) => pin("fuzzmod", "call", undefined, exp, args, expect);

  // The scalar kinds and the stated surrogate law.
  flat("addI32", [2, 3], tagResult(5, "i32"));
  flat("addI64", [2n, 3n], tagResult(5n, "i64"));
  flat("addI64", [2, 3], tagResult(5n, "i64"));
  flat("halfF64", [5], tagResult(2.5, "f64"));
  flat("wrapByte", [254], tagResult(255, "byte"));
  flat("wrapByte", [255], tagResult(0, "byte"));
  flat("notBool", [true], tagResult(false, "bool"));
  flat("echoStr", ["rho"], tagResult("rho", "string"));
  flat("echoStr", [""], tagResult("", "string"));
  flat("echoStr", ["\uD800"], tagResult("\uFFFD", "string"));
  flat("echoChar", [65], tagResult(65, "char"));
  flat("echoChar", [0x10ffff], tagResult(0x10ffff, "char"));
  flat("lenBytes", [new Uint8Array([1, 2, 3])], tagResult(3, "i32"));
  flat("copyBytes", [new Uint8Array([9, 8])], tagResult(new Uint8Array([9, 8]), "bytes"));
  flat("sumI32", [new Int32Array([1, -2, 3])], tagResult(2n, "i64"));
  flat("sumI32", [[10, 20, 30]], tagResult(60n, "i64"));
  flat("xorI64", [new BigInt64Array([5n, 3n])], tagResult(6n, "i64"));
  flat("sumF32", [new Float32Array([1, 2])], tagResult(3, "f64"));
  flat("sumF64", [[1.5, 2.25]], tagResult(3.75, "f64"));
  flat("countTrue", [[true, false, true]], tagResult(2, "i32"));
  flat("sumChars", [new Uint32Array([65, 66])], tagResult(131n, "i64"));
  flat("mix", ["ab", 3, new Uint8Array([1, 2]), true, 2.5, 7n], tagResult(17, "i32"));

  // The composite boundary's canonical results.
  flat("reflect", [{ x: 1, y: 2, label: "héllo" }], tagResult({ x: 2, y: 1, label: "héllo" }, "point"));
  flat("ends", [{ a: { x: 0, y: 0, label: "o" }, b: { x: 3, y: 4, label: "p" } }],
    tagResult({ a: { x: 3, y: 4, label: "p" }, b: { x: 0, y: 0, label: "o" } }, "line"));
  flat("area", [{ tag: "Circle", f0: 2 }], tagResult(12, "f64"));
  flat("area", [{ tag: "Pigment", f0: "red", f1: 7 }], tagResult(0, "f64"));
  flat("area", ["Bare"], tagResult(0, "f64"));
  flat("maybe", [null], tagResult(-1n, "i64"));
  flat("maybe", [{ x: 1, y: 2, label: "" }], tagResult(3n, "i64"));
  flat("unwrap", [7], tagResult(7, "i32"));
  flat("unwrap", [new ERR_CLS("boom")], tagResult(-4, "i32"));
  flat("echoPair", [[7, "seven"]], tagResult([7, "seven"], "tuple"));
  flat("countNames", [["a", "b"]], tagResult(2, "i32"));
  flat("countPts", [[{ x: 1, y: 2, label: "l" }]], tagResult(1, "i32"));
  flat("tabSize", [new Map([["a", 1], ["b", -2]])], tagResult(2, "i32"));
  flat("wideMap", [new Map([[7, 5n]])], tagResult(1, "i32"));
  flat("keyI64", [new Map([[7n, 2]])], tagResult(1, "i32"));
  flat("tagSet", [new Set(["a", "b"])], tagResult(2, "i32"));
  flat("setInts", [new Set([5])], tagResult(1, "i32"));

  // The import side: the pristine instance's canonical call and the valid
  // rich-result round trip (a fetched payload crossing back out).
  pin("impmod", "host", [null, null, null], "drive",
    ["ab", new Uint8Array([9]), true, 0], tagResult(3, "i32"));
  pin("impmod", "host", [["u8", [1, 2]], ["u8", [7]], null], "drive",
    ["ab", new Uint8Array(0), false, 5], tagResult(10, "i32"));
  pin("impmod", "host", [["u8", [1, 2, 3]], ["u8", []], null], "drive",
    ["ab", new Uint8Array(0), true, 3], tagResult(9, "i32"));

  // The throws extern's canonical laws: the Ok arm, the Error catch (the
  // constructor name and message text), the non-Error catch, and the honest
  // i32 answer riding the Ok arm.
  pin("impmod", "host", [null, null, null, null, null], "probeParse",
    ["hi"], tagResult("ok", "string"));
  pin("impmod", "host", [null, null, null, ["jerr", ["TypeError", "bad input: boom"]], null], "probeParse",
    ["boom"], tagResult("TypeError|bad input: boom", "string"));
  pin("impmod", "host", [null, null, null, ["num", f64bits(42)], null], "probeParse",
    ["boom"], tagResult("number|42", "string"));
  pin("impmod", "host", [null, null, null, ["obj", []], null], "probeParse",
    ["boom"], tagResult("object|[object Object]", "string"));
  pin("impmod", "host", [null, null, null, null, ["num", f64bits(7)]], "probeParse",
    ["x"], tagResult("ok", "string"));

  // The value mode's canonical laws: both arms as values, the carrier's
  // name, the payload-less variant's name, and a caller mistake on the
  // record side is covered by the hostile battery (the throw channel).
  pin("resmod", "call", undefined, "checkedDiv",
    [84, 2], ["res-ok", ["num", f64bits(42)]]);
  pin("resmod", "call", undefined, "checkedDiv",
    [1, 0], ["res-err", ["RhoError", ["o", [["f0", ["s", "division by zero"]], ["tag", ["s", "Negative"]]]]]]);
  pin("resmod", "call", undefined, "checkedDiv",
    [-1, -1], ["res-err", ["RhoError", ["s", "Overflow"]]]);
  pin("resmod", "call", undefined, "checkedDiv",
    [-7, 2], ["res-ok", ["num", f64bits(-3)]]);
}

function buildCorpus() {
  const calls = [];
  buildCanonicalPins(calls);
  buildFlatBattery(calls);
  buildCompositeBattery(calls);
  buildImportBattery(calls);
  buildResultsBattery(calls);
  const byAudit = { valid: 0, hostile: 0, fresh: 0 };
  for (const c of calls) {
    byAudit[c.audit] += 1;
    // Fresh-instance poisons carry audit "hostile" (the same refusal law);
    // count them separately too so the summary names the batteries.
    if (c.k === "fresh") byAudit.fresh += 1;
  }
  return { calls, stats: { total: calls.length, ...byAudit } };
}

// The Node env: the same production glue, imported in Node, with the same
// host-return overrides (the fuzz's importOverride shape).
function makeHostImports(state) {
  return {
    imports: {
      env: {
        shout: (s) => new TextEncoder().encode(s).length,
        fetch: () => (state.fetch !== null ? state.fetch : new Uint8Array(0)),
        rows: () => (state.rows !== null ? state.rows : new Uint8Array(0)),
        flip: (t) => (state.flip !== undefined ? state.flip : t),
        note: () => {},
      },
      dom: {
        parse: (s) => {
          if (state.parseThrow !== null) throw state.parseThrow;
          if (state.parseOk !== null) return state.parseOk;
          return s.length;
        },
      },
      rho_extern_dom: {
        "Panel.new": (label) => ({ label }),
        "Panel.adopt": (self, other) => {
          self.other = other;
        },
        "Panel.twin": (self) => (state.twin !== null ? state.twin : { label: `${self.label}-twin` }),
        "Panel.label": (self) => self.label,
      },
    },
  };
}

async function makeNodeEnv() {
  const state = { fetch: null, rows: null, flip: undefined, parseThrow: null, parseOk: null };
  const instances = {
    fuzzmod: await glueNamespaces.fuzzmod[MOD.fuzzmod.load](fuzzGlueArtifacts.wasm),
    impmod: await glueNamespaces.impmod[MOD.impmod.load](impGlueArtifacts.wasm, makeHostImports(state)),
    resmod: await glueNamespaces.resmod[MOD.resmod.load](resGlueArtifacts.wasm),
  };
  return {
    state,
    nsOf: (mod) => instances[mod],
    errClsOf: (mod) => (mod === "fuzzmod" ? ERR_CLS : mod === "resmod" ? RES_ERR_CLS : undefined),
    freshImp: () => glueNamespaces.impmod[MOD.impmod.load](impGlueArtifacts.wasm, makeHostImports(state)),
  };
}

// ---------------------------------------------------------------------------
// The page runner: the SAME engine source (runCorpus + decode + tag) with a
// page-side env — blob modules over the bundled runtime, the delivery a
// bundler gives a real consumer.
// ---------------------------------------------------------------------------

const PAGE_RUNNER = `(async (args) => {
  ${f64bits.toString()}
  ${f32bits.toString()}
  ${f64FromBits.toString()}
  ${makeDetached.toString()}
  ${makeDetachedOf.toString()}
  ${isDetached.toString()}
  ${decodeTagged.toString()}
  ${tagPlain.toString()}
  ${tagResult.toString()}
  ${runCorpus.toString()}
  const MODS = ${JSON.stringify({
    fuzzmod: { load: MOD.fuzzmod.load, errClass: MOD.fuzzmod.errClass },
    impmod: { load: MOD.impmod.load },
    resmod: { load: MOD.resmod.load, errClass: MOD.resmod.errClass },
  })};
  const rtUrl = URL.createObjectURL(new Blob(
    [Uint8Array.from(atob(args.runtime), (c) => c.charCodeAt(0))],
    { type: "text/javascript" },
  ));
  async function loadGlue(g) {
    const text = g.js.replaceAll('"@play-rho/runtime"', JSON.stringify(rtUrl));
    const url = URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
    try {
      return await import(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const glueNs = {};
  for (const k of Object.keys(args.glues)) glueNs[k] = await loadGlue(args.glues[k]);
  const bytesOf = (k) => Uint8Array.from(atob(args.glues[k].wasm), (c) => c.charCodeAt(0));
  const state = { fetch: null, rows: null, flip: undefined, parseThrow: null, parseOk: null, twin: null };
  const importsFor = (st) => ({ imports: {
    env: {
      shout: (s) => new TextEncoder().encode(s).length,
      fetch: () => (st.fetch !== null ? st.fetch : new Uint8Array(0)),
      rows: () => (st.rows !== null ? st.rows : new Uint8Array(0)),
      flip: (t) => (st.flip !== undefined ? st.flip : t),
      note: () => {},
    },
    dom: {
      parse: (s) => {
        if (st.parseThrow !== null) throw st.parseThrow;
        if (st.parseOk !== null) return st.parseOk;
        return s.length;
      },
    },
    rho_extern_dom: {
      "Panel.new": (label) => ({ label }),
      "Panel.adopt": (self, other) => {
        self.other = other;
      },
      "Panel.twin": (self) => (st.twin !== null ? st.twin : { label: \`\${self.label}-twin\` }),
      "Panel.label": (self) => self.label,
    },
  } });
  const instances = {};
  for (const k of Object.keys(MODS)) {
    // resmod declares no extern — the value-mode module loads bare.
    instances[k] = await glueNs[k][MODS[k].load](bytesOf(k), k === "impmod" ? importsFor(state) : undefined);
  }
  const env = {
    state,
    nsOf: (mod) => instances[mod],
    errClsOf: (mod) => (MODS[mod].errClass && MODS[mod].errClass !== "__none__" ? glueNs[mod][MODS[mod].errClass] : undefined),
    freshImp: () => glueNs.impmod[MODS.impmod.load](bytesOf("impmod"), importsFor(state)),
  };
  const report = await runCorpus(env, args.corpus);
  return { report, ua: navigator.userAgent };
})`;

// The runtime bundle the page's glue imports point at (what a bundler
// emits for a real consumer).
let runtimeB64;
async function bundleRuntimeB64() {
  if (runtimeB64 !== undefined) return runtimeB64;
  const out = await esbuildBuild({
    entryPoints: [fileURLToPath(new URL("../packages/runtime/dist/index.js", import.meta.url))],
    bundle: true,
    format: "esm",
    write: false,
  });
  runtimeB64 = Buffer.from(out.outputFiles[0].text).toString("base64");
  return runtimeB64;
}

// ---------------------------------------------------------------------------
// The tests. First the Node leg: build the corpus, record Node's answers
// through the production glue, audit the refusal law. Then the Chrome leg:
// the same corpus through the same glue in the page, compared entry by
// entry.
// ---------------------------------------------------------------------------

let corpus;
let nodeReport;
let nodeSeconds;
const t0 = Date.now();

// The browser leg's skip state, decided once up front: the exact pattern of
// tools/browser-contract.test.mjs — collect the executable, and skip the
// Chrome test with a named reason (exit 0) when the machine has none.
const BROWSER = findBrowser();
const BROWSER_SKIP = BROWSER === undefined ? "no Chrome or Chromium found (set RHO_BROWSER)" : false;

describe("security corpus: the boundary fuzz's recorded corpus through the production glue", () => {
  it("records Node's answers and audits the refusal law over every call", async () => {
    corpus = buildCorpus();
    assert.ok(corpus.stats.hostile > 1000, "the corpus must carry a real hostile battery: " + JSON.stringify(corpus.stats));
    const env = await makeNodeEnv();
    nodeReport = await runCorpus(env, corpus);
    nodeSeconds = ((Date.now() - t0) / 1000).toFixed(1);
    assert.equal(nodeReport.length, corpus.calls.length, "one outcome per corpus call");
    let refusals = 0;
    for (const [i, call] of corpus.calls.entries()) {
      const o = nodeReport[i];
      const at = `call ${i} (${call.k} ${call.mod}.${call.exp})`;
      if (call.audit === "hostile" || call.k === "fresh") {
        refusals += 1;
        assert.equal(o.threw, true, `${at}: hostile input must raise`);
        assert.equal(o.isTypeError, true, `${at}: expected TypeError, got ${o.name}: ${o.message}`);
        assert.equal(o.isRuntimeError, false, `${at}: a wasm trap escaped the boundary`);
        // A fresh instance's poisoned call strands what it allocated (the
        // trap unwind law) — its live count is recorded and compared
        // against Chrome, not pinned to zero; everything else must refuse
        // without a single live object.
        if (call.audit === "hostile" && call.k !== "fresh") {
          assert.equal(o.live, 0, `${at}: a rejected call must leave nothing live`);
        }
      } else {
        assert.equal(o.threw, false, `${at}: valid input must not raise`);
        assert.equal(o.live, 0, `${at}: a clean call must balance to zero live objects`);
        if (call.expect !== undefined) {
          assert.deepEqual(o.result, call.expect, `${at}: the pinned canonical result`);
        }
      }
    }
    console.log(
      `NODE CORPUS OK — ${corpus.stats.total} calls ` +
        `(${corpus.stats.valid} valid, ${corpus.stats.hostile} hostile, ${corpus.stats.fresh} fresh-instance poisons; ` +
        `${refusals} refusals), ${nodeSeconds}s`,
    );
  });

  it("answers the same corpus identically in headless Chrome", { skip: BROWSER_SKIP }, async () => {
    assert.ok(nodeReport, "the Node recording leg must pass first");
    assert.ok(corpus, "the corpus must be built");
    const runtime = await bundleRuntimeB64();
    const browser = await launchBrowser(BROWSER);
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<!doctype html><title>rho security corpus</title>");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const t1 = Date.now();
    try {
      const page = await browser.open({ url: `http://127.0.0.1:${server.address().port}/` });
      try {
        const chrome = await page.evaluate(
          `(${PAGE_RUNNER})(${JSON.stringify({
            glues: {
              fuzzmod: { js: fuzzGlueArtifacts.js, wasm: fuzzGlueArtifacts.wasm.toString("base64") },
              impmod: { js: impGlueArtifacts.js, wasm: impGlueArtifacts.wasm.toString("base64") },
              resmod: { js: resGlueArtifacts.js, wasm: resGlueArtifacts.wasm.toString("base64") },
            },
            runtime,
            corpus,
          })})`,
        );
        const chromeSeconds = ((Date.now() - t1) / 1000).toFixed(1);
        assert.equal(chrome.report.length, nodeReport.length, "one outcome per corpus call in Chrome");
        // The page's report arrives through the DevTools JSON bridge
        // (returnByValue): an undefined label crosses as null. The Node
        // report takes the same JSON round trip, so the comparison runs
        // over the identical transport form on both sides.
        const nodeTransported = JSON.parse(JSON.stringify(nodeReport));
        let refusals = 0;
        for (const [i, call] of corpus.calls.entries()) {
          const a = nodeTransported[i];
          const b = chrome.report[i];
          const at = `call ${i} (${call.k} ${call.mod}.${call.exp})`;
          assert.equal(b.threw, a.threw, `${at}: Node ${a.threw ? "refused" : "accepted"}, Chrome ${b.threw ? "refused" : "accepted"}`);
          if (a.threw) {
            refusals += 1;
            assert.equal(b.isTypeError, a.isTypeError, `${at}: the error class drifted (node: ${a.name}, chrome: ${b.name})`);
            assert.equal(b.isRuntimeError, a.isRuntimeError, `${at}: a wasm trap escaped in one engine only`);
            assert.equal(b.name, a.name, `${at}: the constructor name drifted`);
            assert.equal(b.message, a.message, `${at}: the refusal's message drifted\n  node:   ${a.message}\n  chrome: ${b.message}`);
            assert.equal(b.live, a.live, `${at}: the live count drifted`);
          } else {
            assert.deepEqual(b.result, a.result, `${at}: the valid result drifted between engines\n  node:   ${JSON.stringify(a.result)}\n  chrome: ${JSON.stringify(b.result)}`);
            assert.equal(b.live, a.live, `${at}: the live count drifted`);
          }
        }
        assert.deepEqual(page.problems, [], "the page must stay clean (no uncaught errors)");
        const load = os.loadavg()[0].toFixed(2);
        console.log(
          `CHROME CORPUS OK — ${corpus.stats.total} calls answered identically ` +
            `(${refusals} refusals matched byte for byte), ` +
            `node ${nodeSeconds}s + chrome ${chromeSeconds}s, load 1m=${load} on ${os.cpus().length} cores, ` +
            `engine: ${chrome.ua}`,
        );
      } finally {
        await page.close();
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await browser.close();
    }
  });
});
