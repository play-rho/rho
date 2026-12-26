/**
 * spec/abi.md's conformance leg (a): the static artifact loads from a
 * hand-written import object.
 *
 * The law under test (spec/abi.md, chapters 2, 5, 8, 9, 10): a compiled rho
 * program instantiates with ONLY hand-written `wasi_snapshot_preview1`
 * shims — `fd_write`, `fd_read`, `proc_exit`, written here from the spec's
 * contract, no rho package in the import object — and answers to the
 * documented entry and boundary laws: `main` returns the status, `_start`
 * relays it through `proc_exit`, rich values cross as pointers under the
 * ownership law (a parameter enters module-owned, a result leaves
 * host-owned and is released with exactly one `rho_abi_free`), and the run
 * ends leak-free (`__rho_live_objects() === 0`).
 *
 * The same leg parses the `rho_abi` custom section with a reader written
 * FROM chapter 2's grammar — the test is the grammar's proof: if this
 * parser and the emitter disagree, the spec is wrong and must be fixed to
 * the artifact (the drift is a finding, never papered over). The parsed
 * section is then pinned field by field against the fixture's compile, and
 * cross-checked for deep equality against the compiler's own `readRhoAbi`.
 * The reading law's refusals (a truncated payload, a foreign format
 * version) close the leg.
 *
 * Legs (b) and (c) of spec/abi.md's conformance section ride this file's
 * dynamic-library block: (b) loads a `rho build --lib` artifact against a
 * core instance from plain JavaScript — a hand-written import object, no rho
 * package on the page — and (c) refuses a module whose required core major
 * differs, or whose required core minor the running core does not meet,
 * with a TypeError naming both.
 */

import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compile,
  instantiateRho,
  readRhoAbi,
  coreVersionPair,
  unpackedCoreVersion,
  DYNAMIC_POOL_BASE,
  RhoAbiMismatch,
  RHO_ABI_MAJOR,
  RHO_ABI_MINOR,
} from "../packages/compiler/dist/src/index.js";
import { SCRATCH_ROOT } from "../packages/cli/test/scratch-root.mjs";

// ---------------------------------------------------------------------------
// The fixture: one program that exercises the whole static surface — a
// status-returning main, print and readLine, and one export per boundary
// shape class (scalars, string, struct, enum, Option, Result, typed arrays).
// ---------------------------------------------------------------------------

const FIXTURE = `
pub struct Pair {
  x: i32,
  name: string,
}

pub enum Shape {
  Corner(i32, i32),
  Labeled(string),
  Bare,
}

pub fn ident(n: i32) -> i32 {
  n
}

pub fn shout(s: string) -> string {
  s
}

pub fn make(x: i32, name: string) -> Pair {
  Pair { x, name }
}

pub fn area(s: Shape) -> i32 {
  match s {
    Shape.Corner(w, h) => w * h,
    Shape.Labeled(label) => label.len(),
    Shape.Bare => 0,
  }
}

pub fn maybe(flag: bool) -> Option[string] {
  if flag {
    Some("yes")
  } else {
    None
  }
}

pub fn classify(n: i32) -> Result[string, string] {
  if n >= 0 {
    Ok("fine")
  } else {
    Err("negative")
  }
}

pub fn total(xs: Array[i32]) -> i32 {
  let mut acc = 0;
  for x in xs {
    acc += x;
  }
  acc
}

pub fn flags() -> Array[byte] {
  let bs: Array[byte] = [1, 2, 3];
  bs
}

fn main() -> i32 {
  print("hello abi\\n");
  let line = match readLine() {
      Some(l) => l,
      None => "",
    };
  println("len=\${line.len()}");
  0
}
`;

const CLOCK_PROBE = `
extern "rho_clock" fn monotonicMs() -> f64;

fn main() -> i32 {
  println("clock \${monotonicMs()}");
  0
}
`;

function compileOk(source) {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed:\n${result.diagnostics.map((d) => d.message).join("\n")}`,
  );
  assert.equal(result.rcVerify?.ok, true, "RC balance verification failed");
  return result.wasm;
}

// ---------------------------------------------------------------------------
// The hand-written WASI shims — spec/abi.md chapter 8's contract, typed as
// WASI preview1 spells the three functions: iovec tables (8 bytes per entry:
// pointer, length), the moved count through the result pointer, 0 or errno.
// ---------------------------------------------------------------------------

const EBADF = 8;

/** The exit marker `proc_exit` raises: the run ends, the status is the code. */
class WasiExit extends Error {
  constructor(code) {
    super(`proc_exit(${code})`);
    this.name = "WasiExit";
    this.code = code;
  }
}

/**
 * Build the import object a static program needs — the three WASI functions
 * and nothing else. `stdin` is the bytes `fd_read` serves; `fds` collects
 * each descriptor's decoded text (the host's `write` callback, minus the
 * plumbing); `onExit` receives every `proc_exit` code.
 */
function wasiShims({ stdin = new Uint8Array(0), onExit = () => {} } = {}) {
  let memory;
  const attach = (instance) => {
    memory = instance.exports.memory;
  };
  const view = () => new DataView(memory.buffer);
  const bytes = () => new Uint8Array(memory.buffer);
  const decoder = new TextDecoder();
  const written = new Map(); // fd -> text
  let pending = stdin; // the unread remainder of the input

  const collect = (fd, text) => written.set(fd, (written.get(fd) ?? "") + text);

  return {
    attach,
    text(fd) {
      return written.get(fd) ?? "";
    },
    imports: {
      wasi_snapshot_preview1: {
        proc_exit(code) {
          onExit(code);
          throw new WasiExit(code);
        },
        fd_write(fd, iovs, iovsLen, nwritten) {
          if (fd !== 1 && fd !== 2) return EBADF;
          const v = view();
          const size = memory.buffer.byteLength;
          if (iovs < 0 || iovsLen < 0 || iovs + iovsLen * 8 > size) return EBADF;
          if (nwritten < 0 || nwritten + 4 > size) return EBADF;
          let total = 0;
          let text = "";
          for (let i = 0; i < iovsLen; i++) {
            const ptr = v.getUint32(iovs + i * 8, true);
            const len = v.getUint32(iovs + i * 8 + 4, true);
            if (ptr + len > size) return EBADF;
            text += decoder.decode(bytes().subarray(ptr, ptr + len), { stream: i < iovsLen - 1 });
            total += len;
          }
          v.setUint32(nwritten, total, true);
          collect(fd, text);
          return 0;
        },
        fd_read(fd, iovs, iovsLen, nread) {
          if (fd !== 0) return EBADF;
          const v = view();
          const size = memory.buffer.byteLength;
          if (iovs < 0 || iovsLen < 0 || iovs + iovsLen * 8 > size) return EBADF;
          if (nread < 0 || nread + 4 > size) return EBADF;
          for (let i = 0; i < iovsLen; i++) {
            const ptr = v.getUint32(iovs + i * 8, true);
            const len = v.getUint32(iovs + i * 8 + 4, true);
            if (ptr + len > size) return EBADF;
          }
          let total = 0;
          for (let i = 0; i < iovsLen; i++) {
            const ptr = v.getUint32(iovs + i * 8, true);
            const len = v.getUint32(iovs + i * 8 + 4, true);
            const take = Math.min(len, pending.length);
            bytes().set(pending.subarray(0, take), ptr);
            pending = pending.subarray(take);
            total += take;
          }
          v.setUint32(nread, total, true);
          return 0;
        },
      },
    },
  };
}

// ---------------------------------------------------------------------------
// The raw-pointer helpers — the host side of the ownership law (chapter 5),
// driven by the parsed section's shape records, never re-derived.
// ---------------------------------------------------------------------------

function lenAt(instance, ptr) {
  return new DataView(instance.exports.memory.buffer).getUint32(ptr + 12, true);
}

/** Read a string object the module handed over (payload inline at +24; the +20 slot is the side-index pointer, unbuilt — 0 — for a string the host stored or a result the module built without indexing). */
function readString(instance, ptr) {
  const len = lenAt(instance, ptr);
  const text = new TextDecoder().decode(
    new Uint8Array(instance.exports.memory.buffer, ptr + 24, len),
  );
  instance.exports.rho_abi_free(ptr); // the result leaves host-owned: free exactly once
  return text;
}

/** Allocate a string parameter the module will own from the call on. */
function allocString(instance, text) {
  const bytes = new TextEncoder().encode(text);
  const ptr = instance.exports.rho_abi_alloc(bytes.length, 1); // kind 1: string
  new Uint8Array(instance.exports.memory.buffer, ptr + 24, bytes.length).set(bytes);
  return ptr;
}

/**
 * Build a composite parameter from its section shape record: allocate the
 * shell (`rho_abi_alloc_obj(size, tag)`), write the +8 tag word with the
 * variant packed in its high half, then each payload slot at the offset the
 * record names — heap-typed slots first as their own objects.
 */
function allocComposite(instance, shape, variantIndex, buildSlots) {
  const ptr = instance.exports.rho_abi_alloc_obj(shape.size, shape.tag);
  const view = new DataView(instance.exports.memory.buffer);
  view.setUint32(ptr + 8, shape.tag | (variantIndex << 16), true);
  const variant = shape.kind === "struct" ? { payloads: shape.fields } : shape.variants[variantIndex];
  for (const [slot, value] of buildSlots(instance, variant)) {
    if (typeof value === "number") view.setInt32(ptr + slot.offset, value, true);
    else view.setUint32(ptr + slot.offset, value, true);
  }
  return ptr;
}

/** Read one variant payload slot's value per its VALUE kind. */
function readSlot(instance, ptr, slot) {
  const view = new DataView(instance.exports.memory.buffer);
  if (slot.value.kind === "string") {
    const inner = view.getUint32(ptr + slot.offset, true);
    const len = lenAt(instance, inner);
    const text = new TextDecoder().decode(
      new Uint8Array(instance.exports.memory.buffer, inner + 24, len),
    );
    return text;
  }
  if (slot.value.kind === "scalar") return view.getInt32(ptr + slot.offset, true);
  return view.getUint32(ptr + slot.offset, true);
}

// ---------------------------------------------------------------------------
// The section parser — written from spec/abi.md chapter 2's grammar, so the
// test and the spec cannot drift apart silently: a parse failure here is a
// spec finding. The grammar: an 8-byte fixed prologue [u16 abiMajor]
// [u16 abiMinor][u16 coreMajor][u16 coreMinor], no LEB; then records
// [u8 kind | bit7 must-understand][u32 byte length][payload] in the fixed
// order; inside the payload the integers are canonical LEB128 and the frames
// (records, pool nodes) carry fixed-width little-endian lengths.
// ---------------------------------------------------------------------------

/** Parse the payload spanning [start, end) of the `rho_abi` section. */
function parseRhoAbiPayload(wasm, start, end) {
  let p = start;
  const fail = (what) => {
    throw new Error(`spec grammar: ${what} at byte ${p}`);
  };
  const bounds = (n) => {
    if (p + n > end) fail("payload ends mid-field");
  };
  const byte = () => {
    bounds(1);
    return wasm[p++];
  };
  /** Fixed-width little-endian u16 (the prologue's fields) — no LEB. */
  const u16 = () => {
    bounds(2);
    const value = wasm[p] | (wasm[p + 1] << 8);
    p += 2;
    return value;
  };
  /** Fixed-width little-endian u32 (the frame lengths) — no LEB. */
  const rawU32 = () => {
    bounds(4);
    const value = (wasm[p] | (wasm[p + 1] << 8) | (wasm[p + 2] << 16) | (wasm[p + 3] << 24)) >>> 0;
    p += 4;
    return value;
  };
  /** Canonical LEB128 u32: overlong and truncated encodings refuse. */
  const u32 = () => {
    let result = 0;
    let shift = 0;
    let bytes = 0;
    let lastGroup = 0;
    for (;;) {
      const b = byte();
      bytes += 1;
      if (bytes > 5) fail("an overlong LEB128 (a u32 in more than five bytes)");
      lastGroup = b & 0x7f;
      result += lastGroup * 2 ** shift;
      shift += 7;
      if ((b & 0x80) === 0) {
        if (bytes === 5 && (lastGroup & 0x70) !== 0) fail("a u32 LEB128 carries bits above 32");
        if (bytes > 1 && result < 2 ** (7 * (bytes - 1))) fail("an overlong LEB128 (a shorter encoding exists)");
        return result;
      }
    }
  };
  const s32 = () => {
    let result = 0;
    let shift = 0;
    for (;;) {
      const b = byte();
      result += (b & 0x7f) * 2 ** shift;
      shift += 7;
      if ((b & 0x80) === 0) {
        if (shift < 32 && (b & 0x40) !== 0) result |= -(2 ** shift);
        return result | 0;
      }
    }
  };
  const s64 = () => {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      const b = byte();
      result += BigInt(b & 0x7f) << shift;
      shift += 7n;
      if ((b & 0x80) === 0) {
        if (shift < 64n && (b & 0x40) !== 0) result += -1n << shift;
        return result;
      }
    }
  };
  const f32 = () => {
    bounds(4);
    const value = new Float32Array(wasm.slice(p, p + 4).buffer)[0];
    p += 4;
    return value;
  };
  const f64 = () => {
    bounds(8);
    const value = new Float64Array(wasm.slice(p, p + 8).buffer)[0];
    p += 8;
    return value;
  };
  const name = () => {
    const len = u32();
    bounds(len);
    const text = new TextDecoder().decode(wasm.subarray(p, p + len));
    p += len;
    return text;
  };
  const boolByte = () => {
    const b = byte();
    if (b !== 0 && b !== 1) fail(`expected a bool byte, read ${b}`);
    return b === 1;
  };

  // The prologue: four fixed-width u16s.
  if (p + 8 > end) fail("the prologue is truncated");
  const abiVersion = { major: u16(), minor: u16() };
  const coreVersion = { major: u16(), minor: u16() };

  // The records, walked in the payload's fixed order: [kind|mu][rawU32 len]
  // [payload]; every payload must be consumed exactly.
  const requiredKinds = new Set([1, 2, 3, 4, 5, 6, 7]);
  const seenKinds = new Set();
  const records = new Map();
  let lastKind = 0;
  while (p < end) {
    if (p + 5 > end) fail("a record header runs past the section's end");
    const kindByte = byte();
    const kind = kindByte & 0x7f;
    const mustUnderstand = (kindByte & 0x80) !== 0;
    const length = rawU32();
    const recordEnd = p + length;
    if (recordEnd > end) fail(`record ${kind} runs past the section's end`);
    if (kind === 0) fail("record 0 is not a record (the numbering starts at 1)");
    if (kind <= 7) {
      if (!mustUnderstand) fail(`record ${kind} carries a clear must-understand bit`);
      if (kind <= lastKind) {
        fail(kind === lastKind ? `duplicate record ${kind}` : `record ${kind} appears out of the fixed order`);
      }
      lastKind = kind;
      seenKinds.add(kind);
      records.set(kind, { start: p, end: recordEnd });
    } else if (kind === 11 || kind === 12 || kind === 13 || kind === 14 || kind === 15 || kind === 16) {
      // The optional records (written with a CLEAR must-understand bit —
      // chapter 2's exception): 11 the panic-hook flag (1.1), 12 the
      // variadic exports' names (1.1), 13 the docs rows (1.7 — declaration
      // polish), 14 the worker exports' names (1.7), 15 the async-exports
      // ordinals (1.8 — the Promise face), 16 the async-imports ordinals
      // (1.8 — the async externs' resolve rows). A 1.0 reader of this
      // parser's shape skips each whole, this one reads them. Optional,
      // order-checked, payload consumed exactly.
      if (kind <= lastKind) {
        fail(kind === lastKind ? `duplicate record ${kind}` : `record ${kind} appears out of the fixed order`);
      }
      lastKind = kind;
      records.set(kind, { start: p, end: recordEnd });
    } else if (mustUnderstand) {
      fail(`unknown record ${kind} carries the must-understand bit — rebuild with a rho that knows it`);
    }
    // An unknown kind with a clear bit skips via its byte length.
    p = recordEnd;
  }
  for (const kind of requiredKinds) {
    if (!seenKinds.has(kind)) fail(`missing required record ${kind}`);
  }

  /** Parse a record's payload with a fresh cursor, ending exactly at its end. */
  const inRecord = (kind, body) => {
    const record = records.get(kind);
    const saved = p;
    p = record.start;
    const result = body(record.end);
    if (p !== record.end) fail(`record ${kind}'s payload was not consumed exactly (${record.end - p} trailing bytes)`);
    p = saved;
    return result;
  };

  // The type pool (record 4): one framed node per monomorphization.
  const pool = [];
  inRecord(4, (recordEnd) => {
    const count = u32();
    for (let i = 0; i < count; i++) {
      if (p + 12 > recordEnd) fail(`pool node ${i}'s frame runs past the record's end`);
      p += 8; // the structural hash (recorded, FNV-1a over the canonical encoding)
      const bodyLength = rawU32();
      const nodeEnd = p + bodyLength;
      if (nodeEnd > recordEnd) fail(`pool node ${i}'s body runs past the record's end`);
      const kindCode = byte();
      pool.push({ kindCode, nodeEnd });
      p = nodeEnd;
    }
  });

  // One EDGE inside a node body or signature: an inline leaf, or a
  // type-ref to a smaller node (the by-value law; a back-reference
  // refuses — the O(1) cycle law).
  const readEdge = (self) => {
    const code = byte();
    if (code === 0) return { kind: "scalar", name: name() };
    if (code === 1) return { kind: "string" };
    if (code === 2) return { kind: "bytes" };
    if (code === 3) return { kind: "array-byte" };
    if (code >= 8 && code <= 13) {
      return { kind: ["array-i32", "array-i64", "array-f32", "array-f64", "array-bool", "array-char"][code - 8] };
    }
    if (code === 14) {
      const id = u32();
      if (self !== undefined && id >= self) {
        fail(`pool node ${self} references pool node ${id} — a by-value edge references only smaller ids`);
      }
      if (id >= pool.length) fail(`a signature references pool node ${id}, past the pool's end`);
      return { kind: "type-ref", node: id };
    }
    if (code >= 4 && code <= 7) fail(`boundary value kind ${code} is a pool node kind, not an inline edge`);
    if (code >= 128) fail(`boundary value kind ${code} is in the refused range (128..255)`);
    fail(`reserved boundary value kind ${code} (15..127 is reserved)`);
  };

  /** One node body, parsed by its kind with edges as type-ref leaves. */
  const readNodeBody = (kindName, self) => {
    if (kindName === "struct") {
      const structName = name();
      const size = u32();
      const tag = u32();
      const count = u32();
      const fields = [];
      for (let i = 0; i < count; i++) {
        const fieldName = name();
        const offset = u32();
        fields.push({ name: fieldName, offset, value: readEdge(self) });
      }
      return { kind: "struct", name: structName, size, tag, fields };
    }
    if (kindName === "enum") {
      const enumName = name();
      const size = u32();
      const tag = u32();
      const count = u32();
      const variants = [];
      for (let i = 0; i < count; i++) {
        const variantName = name();
        const payloadCount = u32();
        const payloads = [];
        for (let j = 0; j < payloadCount; j++) {
          const offset = u32();
          payloads.push({ offset, value: readEdge(self) });
        }
        variants.push({ name: variantName, payloads });
      }
      return { kind: "enum", name: enumName, size, tag, variants };
    }
    if (kindName === "option") {
      const size = u32();
      const tag = u32();
      const offset = u32();
      return { kind: "option", size, tag, offset, inner: readEdge(self) };
    }
    const size = u32();
    const tag = u32();
    const okOffset = u32();
    const errOffset = u32();
    return { kind: "result", size, tag, okOffset, errOffset, ok: readEdge(self), err: readEdge(self) };
  };

  // Parse the known composite nodes' bodies (the pool record's cursor
  // walks each frame again, now decoding).
  inRecord(4, (recordEnd) => {
    const count = u32();
    const KIND_NAMES = { 4: "struct", 5: "enum", 6: "option", 7: "result" };
    for (let i = 0; i < count; i++) {
      p += 8;
      const bodyLength = rawU32();
      const nodeEnd = p + bodyLength;
      const kindCode = byte();
      const kindName = KIND_NAMES[kindCode];
      if (kindName === undefined) {
        p = nodeEnd;
        continue; // an unknown node kind skips (the forward-compatibility law)
      }
      pool[i].tree = readNodeBody(kindName, i);
      if (p !== nodeEnd) fail(`pool node ${i}'s body was not consumed exactly`);
      p = nodeEnd;
    }
  });

  /** Materialize a tree's type-ref leaves into the referenced shapes. */
  const materialize = (value, path = new Set()) => {
    if (value.kind === "type-ref") {
      if (path.has(value.node)) {
        return value; // the cycle closes here: the leaf stays (feature 'handle')
      }
      const next = new Set(path);
      next.add(value.node);
      return materialize(pool[value.node].tree, next);
    }
    if (value.kind === "struct") {
      return { ...value, fields: value.fields.map((f) => ({ ...f, value: materialize(f.value, path) })) };
    }
    if (value.kind === "enum") {
      return {
        ...value,
        variants: value.variants.map((v) => ({
          name: v.name,
          payloads: v.payloads.map((s) => ({ offset: s.offset, value: materialize(s.value, path) })),
        })),
      };
    }
    if (value.kind === "option") return { ...value, inner: materialize(value.inner, path) };
    if (value.kind === "result") {
      return { ...value, ok: materialize(value.ok, path), err: materialize(value.err, path) };
    }
    return value;
  };

  // One default record: row byte 0 scalar / 1 string.
  const readDefault = () => {
    const row = byte();
    if (row === 1) return { kind: "string", value: name() };
    if (row !== 0) fail(`unknown default row byte ${row}`);
    const prim = name();
    if (prim === "bool") return { kind: "scalar", name: prim, value: boolByte() };
    if (prim === "i64") return { kind: "scalar", name: prim, value: s64() };
    if (prim === "f32") return { kind: "scalar", name: prim, value: f32() };
    if (prim === "f64") return { kind: "scalar", name: prim, value: f64() };
    if (prim === "u32") return { kind: "scalar", name: prim, value: s32() >>> 0 };
    return { kind: "scalar", name: prim, value: s32() };
  };

  const compilerVersion = inRecord(1, () => {
    const cv = name();
    const buildId = name();
    return { compilerVersion: cv, buildId };
  });
  const features = inRecord(2, () => {
    const count = u32();
    const list = [];
    for (let i = 0; i < count; i++) list.push(name());
    return list;
  });
  const capabilities = inRecord(3, () => {
    const count = u32();
    const list = [];
    for (let i = 0; i < count; i++) list.push(name());
    return list;
  });
  const types = inRecord(5, () => {
    const count = u32();
    const ids = [];
    const handleRows = [];
    for (let i = 0; i < count; i++) {
      const id = u32();
      if (id >= pool.length) fail(`exported-type row ${i} names pool node ${id}, past the pool's end`);
      ids.push(id);
      // The face byte (abi 1.5): 0 the value face, 1 the handle face with
      // its method table — one name per method, each naming the wasm export
      // whose signature row spells the method whole.
      const face = byte();
      if (face === 1) {
        const methodCount = u32();
        const methodNames = [];
        for (let m = 0; m < methodCount; m++) methodNames.push(name());
        handleRows.push({ id, methods: methodNames });
      } else if (face !== 0) {
        fail(`exported-type row ${i} carries face byte ${face} (0 the value face, 1 the handle face)`);
      }
    }
    return { types: ids.map((id) => materialize(pool[id].tree)), handleRows };
  });
  const exports = inRecord(6, () => {
    const count = u32();
    const rows = [];
    for (let e = 0; e < count; e++) {
      const exportName = name();
      const kindByte = byte();
      if (kindByte !== 0 && kindByte !== 1 && kindByte !== 2 && kindByte !== 3) fail(`unknown export kind byte ${kindByte}`);
      const paramCount = u32();
      const params = [];
      const paramNames = [];
      const paramDefaults = new Array(paramCount).fill(undefined);
      for (let i = 0; i < paramCount; i++) {
        params.push(materialize(readEdge()));
        paramNames.push(name());
        if (boolByte()) paramDefaults[i] = readDefault();
      }
      const hasResult = boolByte();
      const result = hasResult ? materialize(readEdge()) : undefined;
      const entry = { name: exportName, kind: kindByte === 1 ? "table" : kindByte === 2 ? "memory" : kindByte === 3 ? "global" : "fn", params, paramNames };
      if (paramDefaults.some((d) => d !== undefined)) entry.paramDefaults = paramDefaults;
      if (result !== undefined) entry.result = result;
      rows.push(entry);
    }
    return rows;
  });
  const imports = inRecord(7, () => {
    const count = u32();
    const rows = [];
    for (let i = 0; i < count; i++) {
      const module = name();
      const field = name();
      const paramCount = u32();
      const params = [];
      const paramNames = [];
      for (let k = 0; k < paramCount; k++) {
        params.push(materialize(readEdge()));
        paramNames.push(name());
      }
      const hasResult = boolByte();
      const result = hasResult ? materialize(readEdge()) : undefined;
      // The optional cells: a 0 byte spells the hard import; a 1 byte
      // spells an `optional` extern, followed by its slot in the module's
      // exported `rho_optional` table. The throws cell rides after them:
      // a 0 byte the default law, a 1 byte a `throws`-marked group whose
      // boundary catches the host exception into the row's own Result.
      const optionalByte = byte();
      if (optionalByte !== 0 && optionalByte !== 1) fail(`unknown optional byte ${optionalByte}`);
      const optional = optionalByte ? { slot: u32() } : undefined;
      const throwsByte = byte();
      if (throwsByte !== 0 && throwsByte !== 1) fail(`unknown throws byte ${throwsByte}`);
      const entry = { module, name: field, params, paramNames };
      if (result !== undefined) entry.result = result;
      if (optional !== undefined) entry.optional = optional;
      if (throwsByte) entry.throws = true;
      rows.push(entry);
    }
    return rows;
  });
  // The panic-hook record (11), when the build wrote it: one bool byte.
  const hookPath = records.has(11) ? inRecord(11, () => boolByte()) : false;
  // The variadic-exports record (12), when the build wrote it: a u32 count,
  // then that many export names. The fixture registers no variadic export,
  // so the default is the empty list.
  const variadicExports = records.has(12)
    ? inRecord(12, () => {
        const n = u32();
        const names = [];
        for (let i = 0; i < n; i++) names.push(name());
        return names;
      })
    : [];
  // The docs record (13, abi 1.4), when the build wrote it: a u32 count,
  // then that many (export name, doc run) rows — the exports whose
  // declarations carry an attached `///` run. The rows join the export
  // table by name; a row naming no export row fails (the section's tables
  // must agree).
  if (records.has(13)) {
    inRecord(13, (recordEnd) => {
      const n = u32();
      const exportRows = new Map(exports.map((e) => [e.name, e]));
      for (let i = 0; i < n; i++) {
        const exportName = name();
        const doc = name();
        const row = exportRows.get(exportName);
        if (row === undefined) fail(`the docs record names '${exportName}', which the export table carries no row for`);
        row.doc = doc;
      }
      if (p !== recordEnd) fail("the docs record's payload was not consumed exactly");
    });
  }
  // The worker-exports record (14, abi 1.4), when the build wrote it: a
  // u32 count, then that many export names — the `#[export(worker)]`
  // marks, joined to the export table by name like the docs rows.
  if (records.has(14)) {
    inRecord(14, (recordEnd) => {
      const n = u32();
      const exportRows = new Map(exports.map((e) => [e.name, e]));
      for (let i = 0; i < n; i++) {
        const exportName = name();
        const row = exportRows.get(exportName);
        if (row === undefined) fail(`the worker-exports record names '${exportName}', which the export table carries no row for`);
        row.worker = true;
      }
      if (p !== recordEnd) fail("the worker-exports record's payload was not consumed exactly");
    });
  }
  // The async-exports record (15, abi 1.8), when the build wrote it: a
  // u32 count, then that many (export name, ordinal) rows — the exported
  // async fns whose Promise face the watch/done plumbing drives, the
  // export names joined to the export table like the docs rows.
  const asyncExports = records.has(15)
    ? inRecord(15, (recordEnd) => {
        const n = u32();
        const rows = [];
        const exportRows = new Map(exports.map((e) => [e.name, e]));
        for (let i = 0; i < n; i++) {
          const exportName = name();
          const ordinal = u32();
          if (!exportRows.has(exportName)) fail(`the async-exports record names '${exportName}', which the export table carries no row for`);
          rows.push({ export: exportName, ordinal });
        }
        if (p !== recordEnd) fail("the async-exports record's payload was not consumed exactly");
        return rows;
      })
    : [];
  // The async-imports record (16, abi 1.8), when the build wrote it: a
  // u32 count, then that many (module, field, ordinal) rows — the async
  // externs whose `rho_async_resolve$<ordinal>` export the host driver
  // calls to deliver the Result on its own turn.
  const asyncImports = records.has(16)
    ? inRecord(16, (recordEnd) => {
        const n = u32();
        const rows = [];
        for (let i = 0; i < n; i++) {
          const moduleName = name();
          const fieldName = name();
          const ordinal = u32();
          rows.push({ module: moduleName, name: fieldName, ordinal });
        }
        if (p !== recordEnd) fail("the async-imports record's payload was not consumed exactly");
        return rows;
      })
    : [];
  if (p !== end) fail(`payload carries ${end - p} trailing bytes`);
  // The handle faces: pair each face row's method names with their
  // export-table signature rows (the methods ARE exports; the pairing is
  // the record's law — a name with no row refuses, a row is shared by one
  // name only by construction).
  const handles = types.handleRows.map(({ id, methods }) => {
    const node = pool[id].tree;
    const typeName = node.kind === "struct" ? node.name : `pool node ${id}`;
    const sigs = methods.map((m) => {
      const row = exports.find((e) => e.name === `${typeName}.${m}`);
      if (row === undefined) fail(`handle face of '${typeName}' names method '${m}', whose export row the section does not carry`);
      return row;
    });
    return { typeName, methods: sigs };
  });
  return {
    abiVersion,
    buildId: compilerVersion.buildId,
    compilerVersion: compilerVersion.compilerVersion,
    features,
    capabilities,
    exports,
    imports,
    types: types.types,
    handles,
    coreVersion,
    hookPath,
    variadicExports,
    asyncExports,
    asyncImports,
  };
}

/** Walk the custom sections; return the `rho_abi` payload's [start, end). */
function findRhoAbiSection(wasm) {
  let p = 8; // the fixed magic + version header
  const u32 = () => {
    let result = 0;
    let shift = 0;
    for (;;) {
      const b = wasm[p++];
      result += (b & 0x7f) * 2 ** shift;
      shift += 7;
      if ((b & 0x80) === 0) return result;
    }
  };
  while (p < wasm.length) {
    const id = wasm[p++];
    const size = u32();
    const bodyEnd = p + size;
    if (bodyEnd > wasm.length) throw new Error("spec walk: a section header outruns the module");
    if (id === 0) {
      const nameLen = u32();
      const payloadStart = p + nameLen;
      if (new TextDecoder().decode(wasm.subarray(p, payloadStart)) === "rho_abi") {
        return [payloadStart, bodyEnd];
      }
    }
    p = bodyEnd;
  }
  throw new Error("spec walk: the module carries no rho_abi section");
}

// ---------------------------------------------------------------------------
// The compiled fixture, shared by the legs (one compile, many instances).
// ---------------------------------------------------------------------------

const FIXTURE_WASM = compileOk(FIXTURE);
const CLOCK_WASM = compileOk(CLOCK_PROBE);
const FIXTURE_ABI = parseRhoAbiPayload(FIXTURE_WASM, ...findRhoAbiSection(FIXTURE_WASM));
const exportShape = (name) => {
  const shape = FIXTURE_ABI.exports.find((e) => e.name === name);
  assert.ok(shape, `the section records no export '${name}'`);
  return shape;
};

describe("abi conformance (spec/abi.md leg a)", () => {
  it("the static artifact instantiates from hand-written WASI shims alone", async () => {
    // The import section names exactly the streams subset (chapter 8).
    const mod = new WebAssembly.Module(FIXTURE_WASM);
    assert.deepEqual(
      WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}`),
      [
        "wasi_snapshot_preview1.fd_write",
        "wasi_snapshot_preview1.fd_read",
        "wasi_snapshot_preview1.proc_exit",
      ],
    );
    const host = wasiShims({ stdin: new TextEncoder().encode("rho rules\n") });
    const { instance } = await WebAssembly.instantiate(FIXTURE_WASM, host.imports);
    host.attach(instance);
    // The entry law (chapter 9): main returns the status directly.
    assert.equal(instance.exports.main(), 0);
    assert.equal(host.text(1), "hello abi\nlen=9\n");
    assert.equal(host.text(2), "", "stderr stays quiet");
    // The leak law: the run ends at zero live objects.
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });

  it("_start relays the status through proc_exit", async () => {
    let exitCode;
    const host = wasiShims({ stdin: new TextEncoder().encode("x\n"), onExit: (code) => (exitCode = code) });
    const { instance } = await WebAssembly.instantiate(FIXTURE_WASM, host.imports);
    host.attach(instance);
    assert.throws(() => instance.exports._start(), WasiExit);
    assert.equal(exitCode, 0, "main returned 0; proc_exit carried it");
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });

  it("scalars cross by value with their source names recorded", async () => {
    const host = wasiShims();
    const { instance } = await WebAssembly.instantiate(FIXTURE_WASM, host.imports);
    host.attach(instance);
    assert.equal(instance.exports.ident(-3), -3);
    assert.equal(instance.exports.__rho_live_objects(), 0);
    // The section spells the signature the call just exercised (chapter 2).
    assert.deepEqual(exportShape("ident"), {
      name: "ident",
      kind: "fn",
      params: [{ kind: "scalar", name: "i32" }],
      paramNames: ["n"],
      result: { kind: "scalar", name: "i32" },
    });
  });

  it("strings cross under the ownership law: param in module-owned, result out host-owned", async () => {
    const host = wasiShims();
    const { instance } = await WebAssembly.instantiate(FIXTURE_WASM, host.imports);
    host.attach(instance);
    const shoutShape = exportShape("shout");
    assert.deepEqual(shoutShape.params, [{ kind: "string" }]);
    assert.deepEqual(shoutShape.result, { kind: "string" });
    const resultPtr = instance.exports.shout(allocString(instance, "hey there"));
    assert.equal(readString(instance, resultPtr), "hey there");
    // The module released the parameter itself; the host freed the result.
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });

  it("a struct result crosses as one pointer, its shape read from the section", async () => {
    const host = wasiShims();
    const { instance } = await WebAssembly.instantiate(FIXTURE_WASM, host.imports);
    host.attach(instance);
    const makeShape = exportShape("make");
    assert.deepEqual(makeShape.result, {
      kind: "struct",
      name: "Pair",
      size: 24,
      tag: 16,
      fields: [
        { name: "x", offset: 12, value: { kind: "scalar", name: "i32" } },
        { name: "name", offset: 16, value: { kind: "string" } },
      ],
    });
    const ptr = instance.exports.make(7, allocString(instance, "rho"));
    const view = new DataView(instance.exports.memory.buffer);
    assert.equal(view.getInt32(ptr + 12, true), 7, "field x rides the offset the record names");
    assert.equal(readString(instance, view.getUint32(ptr + 16, true)), "rho");
    instance.exports.rho_abi_free(ptr); // the root once; the walk frees the nested string
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });

  it("an enum parameter is built from the section's variant slots", async () => {
    const host = wasiShims();
    const { instance } = await WebAssembly.instantiate(FIXTURE_WASM, host.imports);
    host.attach(instance);
    const areaShape = exportShape("area");
    const shapeParam = areaShape.params[0];
    assert.equal(shapeParam.kind, "enum");
    assert.equal(shapeParam.name, "Shape");
    assert.deepEqual(
      shapeParam.variants.map((v) => v.name),
      ["Corner", "Labeled", "Bare"],
    );
    // Corner(3, 4): variant 0, two i32 slots at the recorded offsets.
    const ptr = allocComposite(instance, shapeParam, 0, (inst, variant) => [
      [variant.payloads[0], 3],
      [variant.payloads[1], 4],
    ]);
    assert.equal(instance.exports.area(ptr), 12);
    // Labeled("four"): variant 1, one string slot — freed by the module.
    const labeled = allocComposite(instance, shapeParam, 1, (inst, variant) => [
      [variant.payloads[0], allocString(inst, "four")],
    ]);
    assert.equal(instance.exports.area(labeled), 4);
    // Bare: variant 2, no slots.
    const bare = allocComposite(instance, shapeParam, 2, () => []);
    assert.equal(instance.exports.area(bare), 0);
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });

  it("Option and Result cross with their variant packed in the tag word", async () => {
    const host = wasiShims();
    const { instance } = await WebAssembly.instantiate(FIXTURE_WASM, host.imports);
    host.attach(instance);
    const maybeShape = exportShape("maybe").result;
    const view = new DataView(instance.exports.memory.buffer);
    const some = instance.exports.maybe(true);
    assert.equal(view.getUint32(some + 8, true) & 0xffff, maybeShape.tag);
    assert.equal((view.getUint32(some + 8, true) >> 16) & 0xffff, 0, "Some is variant 0");
    assert.equal(readSlot(instance, some, { offset: maybeShape.offset, value: maybeShape.inner }), "yes");
    instance.exports.rho_abi_free(some);
    const none = instance.exports.maybe(false);
    assert.equal((view.getUint32(none + 8, true) >> 16) & 0xffff, 1, "None is variant 1");
    instance.exports.rho_abi_free(none);
    const classifyShape = exportShape("classify").result;
    const ok = instance.exports.classify(5);
    assert.equal((view.getUint32(ok + 8, true) >> 16) & 0xffff, 0, "Ok is variant 0");
    assert.equal(readSlot(instance, ok, { offset: classifyShape.okOffset, value: classifyShape.ok }), "fine");
    instance.exports.rho_abi_free(ok);
    const err = instance.exports.classify(-1);
    assert.equal((view.getUint32(err + 8, true) >> 16) & 0xffff, 1, "Err is variant 1");
    assert.equal(readSlot(instance, err, { offset: classifyShape.errOffset, value: classifyShape.err }), "negative");
    instance.exports.rho_abi_free(err);
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });

  it("typed scalar arrays cross by copy through the boundary allocator", async () => {
    const host = wasiShims();
    const { instance } = await WebAssembly.instantiate(FIXTURE_WASM, host.imports);
    host.attach(instance);
    // Array[i32] parameter: kind 8 allocates the 24-byte object with the
    // indirect buffer; element i rides data + 4*i, len in elements at +12.
    const totalShape = exportShape("total");
    assert.deepEqual(totalShape.params, [{ kind: "array-i32" }]);
    const elements = [10, -20, 30];
    const obj = instance.exports.rho_abi_alloc(elements.length, 8);
    const view = new DataView(instance.exports.memory.buffer);
    assert.equal(view.getUint32(obj + 12, true), elements.length, "the allocator wrote the length");
    const data = view.getUint32(obj + 20, true);
    for (const [i, value] of elements.entries()) view.setInt32(data + 4 * i, value, true);
    assert.equal(instance.exports.total(obj), 20, "the module released the parameter; the sum is exact");
    // Array[byte] result: byte-packed, element i at data + i.
    assert.deepEqual(exportShape("flags").result, { kind: "array-byte" });
    const flagsPtr = instance.exports.flags();
    const flagLen = view.getUint32(flagsPtr + 12, true);
    const flagData = view.getUint32(flagsPtr + 20, true);
    assert.deepEqual(
      Array.from(new Uint8Array(instance.exports.memory.buffer, flagData, flagLen)),
      [1, 2, 3],
    );
    instance.exports.rho_abi_free(flagsPtr);
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });

  it("the section parses per the spec's grammar and agrees with the compiler's reader", () => {
    // The identity fields (chapter 1 and 2's law): the numbering starts at
    // abi 1.0 / core 1.0 with the record grammar; the bare compile records
    // no compiler version and no build id, the core pair is the core
    // counter's own (core 1.1 is the type registry's addition — the intern
    // and the provider reserve's registry region).
    assert.deepEqual(FIXTURE_ABI.abiVersion, { major: 1, minor: 9 }, "the numbering restarted at 1.0 with the record grammar; 1.9 is the dynamic VALUE kind (code 24, the builtin dynamic type's held-opaque JavaScript value) beside 1.8's async face's records (the async-exports record 15 and the async-imports record 16, the Promise face's rows) beside 1.7's docs and worker-exports records and the extern-handle kind (code 23 — the opaque host-object references; 1.6 the array-packed kind — edge 22; 1.5 the handle kind, 1.4 the fn value kind, 1.3 the link and core records, 1.2 the tuple and element-walking collection kinds, 1.1 the panic-hook and variadic-exports records)");
    assert.deepEqual(FIXTURE_ABI.coreVersion, { major: 1, minor: 1 }, "the core counter restarts at 1.0 beside it; 1.1 is the type registry");
    assert.deepEqual(FIXTURE_ABI.coreVersion, coreVersionPair(), "the section records the core counter's own pair");
    assert.equal(FIXTURE_ABI.buildId, "", "a bare build records no build id");
    assert.equal(FIXTURE_ABI.compilerVersion, "");
    // The features record follows the emitted BYTES, not the source's
    // spelling (features.ts's per-byte tier law): the fixture spells no
    // SIMD type, but the default build's vectorizer widens `total`'s
    // for-in reduction over Array[i32] into v128 window loads (a build
    // with `features = []` compiles the same loop byte-for-byte scalar
    // and records nothing — the off build is the gate), so the module
    // needs the simd tier and the section records it.
    assert.deepEqual(FIXTURE_ABI.features, ["simd"]);
    // The capability list is the "what does this module need" answer
    // (chapter 8): the module's own wasm feature tiers first — the simd
    // tier the vectorizer's widened `total` loop put in the bytes — then
    // the host groups and the seam tiers the import section names. The
    // fixture's status main carries the `_start` wrapper, whose proc_exit
    // import records the streams tier (the fixed imports record their
    // tier beside the declared externs).
    assert.deepEqual(FIXTURE_ABI.capabilities, ["simd", "wasi-streams"]);
    assert.equal(FIXTURE_ABI.hookPath, false, "a build that registers no hook records no panic-hook row");
    // The whole section, parser against the compiler's own reader: the
    // grammar and the artifact cannot drift apart silently.
    assert.deepStrictEqual(FIXTURE_ABI, readRhoAbi(FIXTURE_WASM));
    // The export map's fixed order (chapter 7): memory, the leak counter,
    // its trap-law twin, the trap record's read side, the memory
    // statistics' getters, the boundary allocators, the entry pair, then
    // the source names verbatim in declaration order.
    assert.deepEqual(
      FIXTURE_ABI.exports.map((e) => e.name),
      [
        "memory",
        "__rho_live_objects",
        "__rho_trap_leaked",
        "rho_trap",
        "__rho_stats_allocs",
        "__rho_stats_frees",
        "__rho_stats_live_bytes",
        "__rho_stats_high_water",
        "__rho_stats_pages",
        "__rho_stats_hist",
        "rho_abi_alloc",
        "rho_abi_free",
        "rho_abi_alloc_obj",
        "main",
        "_start",
        "ident",
        "shout",
        "make",
        "area",
        "maybe",
        "classify",
        "total",
        "flags",
      ],
    );
    // The plumbing entries carry empty source names (chapter 2's law).
    const allocShape = exportShape("rho_abi_alloc");
    assert.deepEqual(allocShape.paramNames, ["", ""]);
    assert.deepEqual(allocShape.params, [
      { kind: "scalar", name: "i32" },
      { kind: "scalar", name: "i32" },
    ]);
    assert.deepEqual(allocShape.result, { kind: "scalar", name: "i32" });
    const startShape = exportShape("_start");
    assert.deepEqual(startShape.params, []);
    assert.equal(startShape.result, undefined, "_start carries no result");
    const mainShape = exportShape("main");
    assert.deepEqual(mainShape.result, { kind: "scalar", name: "i32" }, "main's status is the result");
    // memory is the one export-kind-2 entry (chapter 7's fixed names).
    assert.equal(exportShape("memory").kind, "memory");
    assert.equal(FIXTURE_ABI.exports.filter((e) => e.kind === "memory").length, 1);
    // A pure module's import table is empty: the WASI shims are the
    // runtime's plumbing, never recorded (chapter 2's law).
    assert.deepEqual(FIXTURE_ABI.imports, []);
  });

  it("the reading law refuses a truncated payload and a foreign version loudly", async () => {
    // A truncated section (the last byte cut): the reader answers no section
    // instead of guessing (chapter 2's reading law).
    const truncated = FIXTURE_WASM.subarray(0, FIXTURE_WASM.length - 1);
    assert.equal(readRhoAbi(truncated), undefined);
    // A foreign abiMajor: the one reader refuses it, and the checked loader
    // refuses the module naming both pairs (chapter 1's consumer law). A
    // higher abiMinor, by contrast, loads — the addition never refuses.
    const [start] = findRhoAbiSection(FIXTURE_WASM);
    const foreign = new Uint8Array(FIXTURE_WASM);
    foreign[start] = 2; // the prologue's abiMajor low byte: one past this reader's major
    assert.equal(readRhoAbi(foreign), undefined);
    await assert.rejects(
      () => instantiateRho(foreign),
      (error) => {
        assert.ok(error instanceof RhoAbiMismatch);
        assert.deepEqual(error.moduleVersion, { major: RHO_ABI_MAJOR + 1, minor: RHO_ABI_MINOR }, "the foreign module carries the fixture's own minor beside its raised major");
        assert.deepEqual(error.hostVersion, { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR }, `this reader implements ${RHO_ABI_MAJOR}.${RHO_ABI_MINOR} — the link records' minor`);
        assert.match(error.message, /recompile the module/);
        return true;
      },
    );
    const newerMinor = new Uint8Array(FIXTURE_WASM);
    newerMinor[start + 2] = 10; // the abiMinor low byte: past this reader's own minor (9)
    const newerAbi = readRhoAbi(newerMinor);
    assert.ok(newerAbi, "a higher abiMinor loads");
    assert.deepEqual(newerAbi.abiVersion, { major: 1, minor: 10 });
  });

  it("forward compatibility: an unknown clear-bit record skips, a must-understand one refuses by number, a reserved VALUE code refuses", async () => {
    // Rebuild the real artifact with extra bytes appended inside the
    // rho_abi section (the section's size rewritten with it): the shape a
    // future minor's addition takes — records ride after the required ones.
    const sectionBounds = () => {
      let p = 8; // the fixed magic + version header
      const u32At = () => {
        let result = 0;
        let shift = 0;
        for (;;) {
          const b = FIXTURE_WASM[p++];
          result += (b & 0x7f) * 2 ** shift;
          shift += 7;
          if ((b & 0x80) === 0) return result;
        }
      };
      while (p < FIXTURE_WASM.length) {
        const afterId = p + 1;
        const id = FIXTURE_WASM[p++];
        const size = u32At();
        const afterSize = p;
        const bodyEnd = p + size;
        if (id === 0) {
          const nameLen = u32At();
          const payloadStart = p + nameLen;
          if (new TextDecoder().decode(FIXTURE_WASM.subarray(p, payloadStart)) === "rho_abi") {
            return [afterId, afterSize, bodyEnd];
          }
        }
        p = bodyEnd;
      }
      throw new Error("spec walk: the module carries no rho_abi section");
    };
    const moduleWithRider = (rider) => {
      const [afterId, afterSize, bodyEnd] = sectionBounds();
      const sizeBytes = [];
      let size = bodyEnd - afterSize + rider.length;
      for (;;) {
        const b = size & 0x7f;
        size >>>= 7;
        if (size === 0) {
          sizeBytes.push(b);
          break;
        }
        sizeBytes.push(b | 0x80);
      }
      return new Uint8Array([
        ...FIXTURE_WASM.subarray(0, afterId),
        ...sizeBytes,
        ...FIXTURE_WASM.subarray(afterSize, bodyEnd),
        ...rider,
        ...FIXTURE_WASM.subarray(bodyEnd),
      ]);
    };
    // An unknown record with the must-understand bit clear (kind 42, a
    // future minor's addition): the reader skips it through its byte length
    // and answers the same surface — and the module still instantiates and
    // runs leak-free (a custom section never invalidates a module).
    const riderClear = new Uint8Array([0x2a, 3, 0, 0, 0, 1, 2, 3]);
    const withClear = moduleWithRider(riderClear);
    const readClear = readRhoAbi(withClear);
    assert.ok(readClear, "an unknown clear-bit record skips");
    assert.deepEqual(readClear, readRhoAbi(FIXTURE_WASM));
    const clearInstance = await instantiateRho(withClear);
    assert.equal(clearInstance.exports.main(), 0);
    assert.equal(clearInstance.exports.__rho_live_objects(), 0, "the run stays leak-free");
    // The same record with the bit set: a reader that cannot spell it
    // refuses, naming the record number — the grammar it would misread is
    // behind that byte.
    const riderSet = new Uint8Array([0x2a | 0x80, 3, 0, 0, 0, 1, 2, 3]);
    const refusals = [];
    assert.equal(readRhoAbi(moduleWithRider(riderSet), { refuse: (r) => refusals.push(r) }), undefined);
    assert.match(refusals.join(""), /record 42/);
    // A reserved VALUE code (15..127) in edge position: the inline edge
    // alphabet is frozen at this ABI major and an unframed edge cannot be
    // skipped, so the reader refuses naming the number. A refused code
    // (128..255) answers the same way. The payload here is spelled from
    // chapter 2 alone: the 8-byte prologue, then the seven required
    // records, the exports record carrying one export whose parameter's
    // edge byte is the foreign code. The payload-internal integers are
    // canonical LEB; the frames' lengths are fixed-width little-endian.
    const raw32 = (v) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
    const leb = (v) => {
      const out = [];
      for (;;) {
        const b = v & 0x7f;
        v >>>= 7;
        if (v === 0) {
          out.push(b);
          return out;
        }
        out.push(b | 0x80);
      }
    };
    const half16 = (v) => [v & 255, (v >> 8) & 255];
    const name = (s) => [...leb(s.length), ...[...s].map((c) => c.charCodeAt(0))];
    const record = (kind, body) => [kind | 0x80, ...raw32(body.length), ...body];
    const payloadWithForeignEdge = (code) => [
      ...half16(1), ...half16(0), ...half16(1), ...half16(0),
      ...record(1, [...name(""), ...name("")]),
      ...record(2, [0]),
      ...record(3, [0]),
      ...record(4, [0]),
      ...record(5, [0]),
      ...record(6, [...leb(1), ...name("f"), 0x00, ...leb(1), code, ...name("a"), 0x00, 0x00]),
      ...record(7, [0]),
    ];
    const moduleWithPayload = (payload) => {
      const framed = [...name("rho_abi"), ...payload];
      return new Uint8Array([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
        0x00, ...leb(framed.length), ...framed,
      ]);
    };
    for (const code of [42, 200]) {
      const edgeRefusals = [];
      const withEdge = moduleWithPayload(payloadWithForeignEdge(code));
      assert.equal(readRhoAbi(withEdge, { refuse: (r) => edgeRefusals.push(r) }), undefined, `edge kind ${code}`);
      assert.match(edgeRefusals.join(""), new RegExp(`\\b${code}\\b`), `edge kind ${code} refuses by number`);
    }
  });

  it("an extern group is declared in source, recorded in the section, and bound by the host", async () => {
    const { instance, host, abi } = await (async () => {
      const shims = wasiShims();
      const { instance: clockInstance } = await WebAssembly.instantiate(CLOCK_WASM, {
        ...shims.imports,
        rho_clock: { monotonicMs: () => 1234.5 }, // the hand binding (chapter 8's declare-and-bind)
      });
      shims.attach(clockInstance);
      const [start, end] = findRhoAbiSection(CLOCK_WASM);
      return { instance: clockInstance, host: shims, abi: parseRhoAbiPayload(CLOCK_WASM, start, end) };
    })();
    // The capability list records the host group, canonical name (chapter
    // 8), beside the wrapper tier the fixture's status main carries (the
    // fixed imports record their tier).
    assert.deepEqual(abi.capabilities, ["rho_clock", "wasi-streams"]);
    assert.deepEqual(abi.features, []);
    // The import table carries the reachable extern's boundary signature.
    assert.deepEqual(abi.imports, [
      {
        module: "rho_clock",
        name: "monotonicMs",
        params: [],
        paramNames: [],
        result: { kind: "scalar", name: "f64" },
      },
    ]);
    // The bound extern answers through the call; the run ends clean.
    assert.equal(instance.exports.main(), 0);
    assert.equal(host.text(1), "clock 1234.5\n");
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });
});

// ---------------------------------------------------------------------------
// The application-build leg: the same law against the artifact an
// application actually ships — `rho build`'s manifest-project output —
// plus the byte-identity law held at that level: two builds of the one
// source, in separate scratch trees, are byte-identical.
// ---------------------------------------------------------------------------

/** Run the repo's built CLI from inside `dir`. */
function rhoIn(dir, ...args) {
  const cli = fileURLToPath(new URL("../packages/cli/dist/cli.js", import.meta.url));
  const proc = spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Scaffold the spec's fixture as a manifest project under a fresh root. */
function scaffoldFixture(root) {
  const project = join(root, "abifixture");
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(
    join(project, "rho.toml"),
    '[package]\nname = "abifixture"\nversion = "0.1.0"\n',
  );
  writeFileSync(join(project, "src", "main.rho"), FIXTURE);
  return project;
}

describe("abi conformance: the application build (rho build)", () => {
  const work = mkdtempSync(join(SCRATCH_ROOT, "rho-abi-conformance-"));
  after(() => rmSync(work, { recursive: true, force: true }));

  /** The wasm of a fresh `rho build` of the fixture project under `root`. */
  function buildFixture(root) {
    const project = scaffoldFixture(root);
    const built = rhoIn(project, "build");
    assert.equal(built.status, 0, `rho build failed:\n${built.stderr}`);
    return readFileSync(join(project, "target", "abifixture", "abifixture.wasm"));
  }

  it("two builds of one source are byte-identical, across separate trees", () => {
    const first = buildFixture(join(work, "one"));
    const second = buildFixture(join(work, "two"));
    assert.ok(first.length > 0, "the build produced a module");
    assert.deepEqual(
      [...first],
      [...second],
      "two rho builds of one source must be byte-identical",
    );
  });

  it("a registering build records the panic-hook row, read per chapter 2's grammar", () => {
    const root = join(work, "hook");
    const project = join(root, "hookbuild");
    mkdirSync(join(project, "src"), { recursive: true });
    writeFileSync(
      join(project, "rho.toml"),
      '[package]\nname = "hookbuild"\nversion = "0.1.0"\n',
    );
    writeFileSync(
      join(project, "src", "main.rho"),
      "fn hook(trap: TrapInfo) {\n  let _ = trap.kind;\n}\n\nfn main() -> i32 {\n  setPanicHook(hook);\n  0\n}\n",
    );
    const built = rhoIn(project, "build");
    assert.equal(built.status, 0, `rho build failed:\n${built.stderr}`);
    const wasm = readFileSync(join(project, "target", "hookbuild", "hookbuild.wasm"));
    // The spec-only parser walks the section: the pair reads the compiler's
    // own current minor (1.8 — the async face's records are the grammar's
    // latest additions; the docs and worker-exports records at 1.7, the
    // array-packed kind at 1.6 and the panic-hook record at 1.1 were
    // earlier), and the record itself —
    // one byte after the imports record — reads 1. The same parser read
    // the plain fixture's section above and found no row.
    const parsed = parseRhoAbiPayload(wasm, ...findRhoAbiSection(wasm));
    assert.deepEqual(parsed.abiVersion, { major: 1, minor: 9 });
    assert.equal(parsed.hookPath, true, "a registering build records the panic-hook row");
    assert.equal(readRhoAbi(wasm)?.hookPath, true, "the compiler's reader answers the same");
  });

  it("the docs record (abi 1.4) rides the section and both parsers agree on it", () => {
    // A documented export: the `///` run rides the section as the docs
    // record's one row, keyed by the export's surface name; an undocumented
    // sibling records nothing. The spec-only parser and the compiler's
    // reader answer the same attached row — the whole-section agreement
    // leg's law, on the new record.
    const source = [
      "/// Doubles the input, exactly.",
      "///",
      "/// # Params",
      "/// - n: the value to double",
      "pub fn double(n: i32) -> i32 {",
      "  n * 2",
      "}",
      "",
      "pub fn bare(x: i32) -> i32 {",
      "  x",
      "}",
      "",
      "fn main() -> i32 { 0 }",
      "",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, `compile failed:\n${result.diagnostics.map((d) => d.message).join("\n")}`);
    const wasm = result.wasm;
    const parsed = parseRhoAbiPayload(wasm, ...findRhoAbiSection(wasm));
    const read = readRhoAbi(wasm);
    const run = "Doubles the input, exactly.\n\n# Params\n- n: the value to double";
    assert.equal(parsed.exports.find((e) => e.name === "double").doc, run, "the spec parser attaches the run");
    assert.equal(read.exports.find((e) => e.name === "double").doc, run, "the compiler's reader attaches the same run");
    assert.equal(parsed.exports.find((e) => e.name === "bare").doc, undefined);
    assert.equal(read.exports.find((e) => e.name === "bare").doc, undefined);
    assert.deepStrictEqual(parsed, read, "the whole section agrees, docs record included");
    // An undocumented module writes no docs record at all: the parsed
    // surface carries no doc row anywhere.
    const plainResult = compile("pub fn one(x: i32) -> i32 {\n  x\n}\nfn main() -> i32 { 0 }\n");
    assert.equal(plainResult.ok, true);
    const plainParsed = parseRhoAbiPayload(plainResult.wasm, ...findRhoAbiSection(plainResult.wasm));
    for (const exp of plainParsed.exports) assert.equal(exp.doc, undefined);
  });

  it("the built artifact loads from the hand-written WASI shims alone", async () => {
    const wasm = buildFixture(join(work, "three"));
    // The import section names the WASI functions only — the load below may
    // not need a fourth key, and nothing rho-specific may be named.
    const mod = new WebAssembly.Module(wasm);
    const imports = WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}`);
    assert.deepEqual(
      imports,
      ["wasi_snapshot_preview1.fd_write", "wasi_snapshot_preview1.fd_read", "wasi_snapshot_preview1.proc_exit"],
    );
    const host = wasiShims({ stdin: new TextEncoder().encode("rho rules\n") });
    const { instance } = await WebAssembly.instantiate(wasm, host.imports);
    host.attach(instance);
    assert.equal(instance.exports.main(), 0);
    assert.equal(host.text(1), "hello abi\nlen=9\n");
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });
});

// ---------------------------------------------------------------------------
// The dynamic-library legs (b) and (c): a `rho build --lib` artifact set.
// Leg (b) is the plain-JavaScript law — the module loads against a core
// instance with a hand-written import object and no rho package on the
// page; every heap fact the host needs comes from the shipped abi.json
// (data, read with JSON.parse), every step from spec/abi.md's chapters 3,
// 5 and 9. Leg (c) is the version refusal: the artifact set's own loader
// refuses a core whose major differs, or whose minor does not meet the
// module's requirement, with a TypeError naming both sides. The block also
// pins the release-artifact law (no name section; besides the
// specification and #[export] names only $-prefixed link exports may
// exist — none today) and the dynamic build's byte identity.
// ---------------------------------------------------------------------------

/** The dynamic fixture: an annotated struct one export consumes by pointer. */
const LIB_FIXTURE = `
#[export]
pub struct Pair {
  x: i32,
  y: i32,
}

#[export]
pub fn twice(n: i32) -> i32 {
  n * 2
}

#[export]
pub fn sum(p: Pair) -> i32 {
  p.x + p.y
}
`;

describe("abi conformance: the dynamic library (rho build --lib)", () => {
  const work = mkdtempSync(join(SCRATCH_ROOT, "rho-abi-dynamic-"));
  after(() => rmSync(work, { recursive: true, force: true }));

  /** Scaffold and build the dynamic fixture under `root`; return its dist dir. */
  function buildLib(root) {
    const project = join(root, "pairlib");
    mkdirSync(join(project, "src"), { recursive: true });
    writeFileSync(
      join(project, "rho.toml"),
      '[package]\nname = "pairlib"\nversion = "0.1.0"\n',
    );
    writeFileSync(join(project, "src", "main.rho"), LIB_FIXTURE);
    const built = rhoIn(project, "build", "--lib", "--shared", "--out", "dist");
    assert.equal(built.status, 0, `rho build --lib failed:\n${built.stderr}`);
    return join(project, "dist");
  }

  /**
   * A core instance built the plain way: the provider compile, then one
   * instantiate over the hand-written shims (the exported surface includes
   * the print helpers, whose bodies call the WASI functions).
   */
  async function makeCorePlain() {
    const provider = compile("pub fn anchor() -> i32 {\n  7\n}\n", { build: { coreProvider: true, library: true } });
    assert.equal(provider.ok, true, "the core provider compile failed");
    const host = wasiShims();
    const { instance } = await WebAssembly.instantiate(provider.wasm, host.imports);
    host.attach(instance);
    return instance.exports;
  }

  /** The abi.json the artifact set ships, parsed with nothing rho-specific. */
  function readAbiJson(dist) {
    return JSON.parse(readFileSync(join(dist, "pairlib.abi.json"), "utf8"));
  }

  it("(b) loads against a core instance from plain JavaScript with no rho package on the page", async () => {
    const dist = buildLib(join(work, "plain"));
    const abiJson = readAbiJson(dist);
    // The identity the host reads before touching the wasm: the dynamic
    // link mode, the core pair to require of the offered instance, the
    // memory law (the module's static data sits at the dynamic base; the
    // shared heap begins at heapStart).
    assert.equal(abiJson.link, "dynamic");
    assert.ok(abiJson.core.major >= 0 && abiJson.core.minor >= 0, "abi.json names the required core pair");
    assert.equal(abiJson.memory.staticDataBase, DYNAMIC_POOL_BASE);
    const heapStart = abiJson.memory.heapStart;
    assert.ok(heapStart >= DYNAMIC_POOL_BASE, "the shared heap begins at or above the relocated pool's end");

    const core = await makeCorePlain();
    // The import object a plain host writes by hand — exactly the keys the
    // module's import section names, nothing rho-specific on the page.
    const mod = new WebAssembly.Module(readFileSync(join(dist, "pairlib.wasm")));
    const importKeys = [...new Set(WebAssembly.Module.imports(mod).map((i) => i.module))];
    assert.deepEqual(importKeys, ["rho.core"], "a non-printing dynamic library names the rho.core key alone");
    // The chapter 3 memory law, as the plain host performs it: grow the
    // core's shared memory over the module's relocated static data, aim the
    // shared bump heap above it, then instantiate.
    const needPages = Math.ceil(heapStart / 65536);
    const havePages = core.memory.buffer.byteLength / 65536;
    if (havePages < needPages) core.memory.grow(needPages - havePages);
    core.g_heap_ptr.value = heapStart;
    // (An engine may resolve a Module+imports instantiate to the instance
    // itself; both shapes are handled.)
    const settled = await WebAssembly.instantiate(mod, { "rho.core": core });
    const instance = settled.instance ?? settled;
    // The module runs on the shared heap: a scalar call, then the boundary
    // law — a Pair constructed through rho_abi_alloc_obj at the offsets the
    // abi.json type record names, handed to sum by pointer, owned by the
    // module from the call on.
    assert.equal(instance.exports.twice(21), 42);
    const pair = abiJson.types.find((t) => t.kind === "struct" && t.name === "Pair");
    assert.ok(pair !== undefined, "abi.json carries the exported struct's shape record");
    const allocObj = instance.exports.rho_abi_alloc_obj;
    assert.equal(typeof allocObj, "function", "the boundary allocator is exported under the spec name");
    const fieldOffset = (fieldName) => pair.fields.find((f) => f.name === fieldName).offset;
    const makePair = (x, y) => {
      const ptr = allocObj(pair.size, pair.tag);
      const view = new DataView(core.memory.buffer);
      view.setInt32(ptr + fieldOffset("x"), x, true);
      view.setInt32(ptr + fieldOffset("y"), y, true);
      return ptr;
    };
    const p = makePair(20, 22);
    assert.equal(instance.exports.sum(p), 42, "the constructed object crosses by pointer");
    assert.equal(instance.exports.__rho_live_objects(), 0, "the call consumed the object: the module released it");
    // A value the host keeps is the host's until one rho_abi_free.
    const kept = makePair(1, 2);
    assert.equal(instance.exports.__rho_live_objects(), 1, "the kept object lives on the shared heap");
    assert.equal(typeof instance.exports.rho_abi_free, "function", "the boundary free is exported under the spec name");
    instance.exports.rho_abi_free(kept);
    assert.equal(instance.exports.__rho_live_objects(), 0, "free() releases exactly one constructed value");
    // The release-artifact law, read off the shipped bytes: no name
    // section, and besides the specification names and the #[export]
    // names the export surface carries only $-prefixed link exports —
    // none today (no cross-module link exists).
    const sections = WebAssembly.Module.customSections(mod, "name");
    assert.equal(sections.length, 0, "the release artifact ships no name section");
    const specNames = new Set([
      "memory",
      "__rho_live_objects",
      // The trap law's leak answer: a specification name every module carries.
      "__rho_trap_leaked",
      // The trap record's read side: a specification name every module carries.
      "rho_trap",
      // The memory statistics' getters: specification names every module carries.
      "__rho_stats_allocs",
      "__rho_stats_frees",
      "__rho_stats_live_bytes",
      "__rho_stats_high_water",
      "__rho_stats_pages",
      "__rho_stats_hist",
      "rho_abi_alloc",
      "rho_abi_free",
      "rho_abi_alloc_obj",
      "rho_abi_reset",
    ]);
    const residual = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .filter((name) => !specNames.has(name) && !["twice", "sum"].includes(name));
    assert.ok(
      residual.every((name) => name.startsWith("$")),
      `every non-spec, non-entry export is a $ link export (found: ${JSON.stringify(residual)})`,
    );
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });

  it("(c) refuses a core whose major differs or whose minor is not met, naming both", async () => {
    const dist = buildLib(join(work, "refuse"));
    const abiJson = readAbiJson(dist);
    const { major, minor } = abiJson.core;
    const core = await makeCorePlain();
    assert.equal(typeof core.__rho_core_version, "function", "the core instance answers the identity export");
    assert.deepEqual(unpackedCoreVersion(core.__rho_core_version()), { major, minor }, "the provider reports its own toolchain pair");
    const loader = (await import(`${`file://${join(dist, "pairlib.js")}`}`)).default;
    // A differing major: the incompatible-toolchain refusal, both majors named.
    const foreignMajor = {
      ...core,
      __rho_core_version: () => (BigInt(major + 1) << 32n) | BigInt(minor),
    };
    await assert.rejects(
      () => loader({ core: foreignMajor }),
      (err) => {
        assert.ok(err instanceof TypeError, "the refusal is a TypeError");
        assert.match(err.message, /core major mismatch/);
        assert.match(err.message, new RegExp(`major ${major}\\b`), "the module's required major is named");
        assert.match(err.message, new RegExp(`major ${major + 1}\\b`), "the offered core's major is named");
        return true;
      },
    );
    // An older minor: the not-met refusal, both minors named. The core
    // counter sits at minor 0 (the grammar restart), so the module's baked
    // requirement rises by one instead of the core's report falling below
    // it — the same check, exercised from the other side of the compare.
    const loaderPath = join(dist, "pairlib.js");
    const loaderText = readFileSync(loaderPath, "utf8");
    // The comparison and the message each bake the required minor; both rise.
    const raisedText = loaderText
      .replace(new RegExp(`__coreMinor < ${minor}`), `__coreMinor < ${minor + 1}`)
      .replace(
        new RegExp(`\\+ ${minor} \\+ ", the core instance provides minor "`),
        `+ ${minor + 1} + ", the core instance provides minor "`,
      );
    assert.notEqual(raisedText, loaderText, "the generated loader bakes the required minor");
    writeFileSync(loaderPath, raisedText);
    const raisedLoader = (await import(`file://${loaderPath}?raised=${Date.now()}`)).default;
    const olderMinor = {
      ...core,
      __rho_core_version: () => (BigInt(major) << 32n) | BigInt(minor),
    };
    await assert.rejects(
      () => raisedLoader({ core: olderMinor }),
      (err) => {
        assert.ok(err instanceof TypeError, "the refusal is a TypeError");
        assert.match(err.message, /core minor not met/);
        assert.match(err.message, new RegExp(`minor ${minor + 1}\\b`), "the module's required minor is named");
        assert.match(err.message, new RegExp(`minor ${minor}\\b`), "the offered core's minor is named");
        return true;
      },
    );
    writeFileSync(loaderPath, loaderText);
    // A newer minor is the additive case: the same major loads and runs.
    const newerMinor = {
      ...core,
      __rho_core_version: () => (BigInt(major) << 32n) | BigInt(minor + 1),
    };
    const lib = await loader({ core: newerMinor });
    assert.equal(lib.twice(21), 42, "a newer minor core serves the module");
    assert.equal(lib.liveObjects(), 0);
    // An offered object that answers no identity export is not a core
    // instance, and the loader says so before anything instantiates.
    await assert.rejects(
      () => loader({ core: { ...core, __rho_core_version: undefined } }),
      (err) => {
        assert.ok(err instanceof TypeError);
        assert.match(err.message, /__rho_core_version/);
        return true;
      },
    );
  });

  it("two lib builds of one source are byte-identical, across separate trees", () => {
    const first = readFileSync(join(buildLib(join(work, "ident-one")), "pairlib.wasm"));
    const second = readFileSync(join(buildLib(join(work, "ident-two")), "pairlib.wasm"));
    assert.ok(first.length > 0, "the lib build produced a module");
    assert.deepEqual(
      [...first],
      [...second],
      "two rho build --lib runs of one source must be byte-identical",
    );
  });
});
