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
 * Legs (b) and (c) of spec/abi.md's conformance section are phases 4–5;
 * they ride this file only as the spec's pending rows.
 */

import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compile,
  instantiateRho,
  readRhoAbi,
  readRhoAbiVersion,
  RHO_ABI_VERSION,
  RhoAbiMismatch,
} from "../packages/compiler/dist/src/index.js";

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
    Option.Some("yes")
  } else {
    Option.None
  }
}

pub fn classify(n: i32) -> Result[string, string] {
  if n >= 0 {
    Result.Ok("fine")
  } else {
    Result.Err("negative")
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
  let line = readLine();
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

/** Read a string object the module handed over (payload inline at +20). */
function readString(instance, ptr) {
  const len = lenAt(instance, ptr);
  const text = new TextDecoder().decode(
    new Uint8Array(instance.exports.memory.buffer, ptr + 20, len),
  );
  instance.exports.rho_abi_free(ptr); // the result leaves host-owned: free exactly once
  return text;
}

/** Allocate a string parameter the module will own from the call on. */
function allocString(instance, text) {
  const bytes = new TextEncoder().encode(text);
  const ptr = instance.exports.rho_abi_alloc(bytes.length, 1); // kind 1: string
  new Uint8Array(instance.exports.memory.buffer, ptr + 20, bytes.length).set(bytes);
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
      new Uint8Array(instance.exports.memory.buffer, inner + 20, len),
    );
    return text;
  }
  if (slot.value.kind === "scalar") return view.getInt32(ptr + slot.offset, true);
  return view.getUint32(ptr + slot.offset, true);
}

// ---------------------------------------------------------------------------
// The section parser — written from spec/abi.md chapter 2's grammar, so the
// test and the spec cannot drift apart silently: a parse failure here is a
// spec finding.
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
  const u32 = () => {
    let result = 0;
    let shift = 0;
    for (;;) {
      const b = byte();
      result += (b & 0x7f) * 2 ** shift;
      shift += 7;
      if ((b & 0x80) === 0) return result;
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

  // One VALUE: the kind byte plus the kind's own payload (chapter 2's table).
  const readValue = () => {
    const kind = byte();
    if (kind === 0) return { kind: "scalar", name: name() };
    if (kind === 1) return { kind: "string" };
    if (kind === 2) return { kind: "bytes" };
    if (kind === 3) return { kind: "array-byte" };
    if (kind >= 8 && kind <= 13) {
      return { kind: ["array-i32", "array-i64", "array-f32", "array-f64", "array-bool", "array-char"][kind - 8] };
    }
    if (kind === 4) {
      const structName = name();
      const size = u32();
      const tag = u32();
      const count = u32();
      const fields = [];
      for (let i = 0; i < count; i++) {
        const fieldName = name();
        const offset = u32();
        fields.push({ name: fieldName, offset, value: readValue() });
      }
      return { kind: "struct", name: structName, size, tag, fields };
    }
    if (kind === 5) {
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
          payloads.push({ offset, value: readValue() });
        }
        variants.push({ name: variantName, payloads });
      }
      return { kind: "enum", name: enumName, size, tag, variants };
    }
    if (kind === 6) {
      const size = u32();
      const tag = u32();
      const offset = u32();
      return { kind: "option", size, tag, offset, inner: readValue() };
    }
    if (kind === 7) {
      const size = u32();
      const tag = u32();
      const okOffset = u32();
      const errOffset = u32();
      return { kind: "result", size, tag, okOffset, errOffset, ok: readValue(), err: readValue() };
    }
    fail(`unknown VALUE kind byte ${kind}`);
  };

  // One default record (v4): row byte 0 scalar / 1 string.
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

  const version = u32();
  if (version !== 7) fail(`format version ${version}, the spec pins 7`);
  const compilerVersion = name();
  const featureCount = u32();
  const features = [];
  for (let i = 0; i < featureCount; i++) features.push(name());
  const capabilityCount = u32();
  const capabilities = [];
  for (let i = 0; i < capabilityCount; i++) capabilities.push(name());
  const exportCount = u32();
  const exports = [];
  for (let e = 0; e < exportCount; e++) {
    const exportName = name();
    const kindByte = byte();
    if (kindByte !== 0 && kindByte !== 2) fail(`unknown export kind byte ${kindByte}`);
    const paramCount = u32();
    const params = [];
    const paramNames = [];
    const paramDefaults = new Array(paramCount).fill(undefined);
    for (let i = 0; i < paramCount; i++) {
      params.push(readValue());
      paramNames.push(name());
      if (boolByte()) paramDefaults[i] = readDefault();
    }
    const hasResult = boolByte();
    const result = hasResult ? readValue() : undefined;
    const entry = { name: exportName, kind: kindByte === 2 ? "memory" : "fn", params, paramNames };
    if (paramDefaults.some((d) => d !== undefined)) entry.paramDefaults = paramDefaults;
    if (result !== undefined) entry.result = result;
    exports.push(entry);
  }
  const importCount = u32();
  const imports = [];
  for (let i = 0; i < importCount; i++) {
    const module = name();
    const field = name();
    const paramCount = u32();
    const params = [];
    const paramNames = [];
    for (let k = 0; k < paramCount; k++) {
      params.push(readValue());
      paramNames.push(name());
    }
    const hasResult = boolByte();
    const result = hasResult ? readValue() : undefined;
    const entry = { module, name: field, params, paramNames };
    if (result !== undefined) entry.result = result;
    imports.push(entry);
  }
  // v7's exported-type table (the #[export] law): one count, then per
  // annotated type a VALUE record (kind 4 struct / 5 enum) — a module with
  // no annotation writes the zero count alone, one byte.
  const typeCount = u32();
  const types = [];
  for (let t = 0; t < typeCount; t++) types.push(readValue());
  if (p !== end) fail(`payload carries ${end - p} trailing bytes`);
  return { version, compilerVersion, features, capabilities, exports, imports, types };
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
    // The identity fields (chapter 2's opening law): version 7 (the
    // #[export] law's counter), the bare compile records no compiler
    // version, a pure module records no feature and no capability.
    assert.equal(FIXTURE_ABI.version, 7);
    assert.equal(FIXTURE_ABI.version, RHO_ABI_VERSION, "the spec's version and the compiler's counter agree");
    assert.equal(FIXTURE_ABI.compilerVersion, "");
    assert.deepEqual(FIXTURE_ABI.features, []);
    assert.deepEqual(FIXTURE_ABI.capabilities, []);
    // The whole section, parser against the compiler's own reader: the
    // grammar and the artifact cannot drift apart silently.
    assert.deepStrictEqual(FIXTURE_ABI, readRhoAbi(FIXTURE_WASM));
    // The export map's fixed order (chapter 7): memory, the leak counter,
    // the boundary allocators, the entry pair, then the source names
    // verbatim in declaration order.
    assert.deepEqual(
      FIXTURE_ABI.exports.map((e) => e.name),
      [
        "memory",
        "__rho_live_objects",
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
    // A foreign format version: the fast path reports it, the full reader
    // refuses it, and the checked loader refuses the module naming both
    // numbers (chapter 1's consumer law).
    const [start] = findRhoAbiSection(FIXTURE_WASM);
    const foreign = new Uint8Array(FIXTURE_WASM);
    foreign[start] = 8; // the version u32's first byte: 7 -> 8 (both single-byte LEBs)
    assert.equal(readRhoAbiVersion(foreign), 8);
    assert.equal(readRhoAbi(foreign), undefined);
    await assert.rejects(
      () => instantiateRho(foreign),
      (error) => {
        assert.ok(error instanceof RhoAbiMismatch);
        assert.equal(error.moduleVersion, 8);
        assert.equal(error.hostVersion, RHO_ABI_VERSION);
        assert.match(error.message, /recompile the module/);
        return true;
      },
    );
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
    // The capability list records the host group, canonical name (chapter 8).
    assert.deepEqual(abi.capabilities, ["rho_clock"]);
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
// The application-build leg (item 52 phase 2): the same law against the
// artifact an application actually ships — `rho build`'s manifest-project
// output — plus the phase's byte-identity law held at that level: two
// builds of the one source, in separate scratch trees, are byte-identical.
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
  const work = mkdtempSync(join(tmpdir(), "rho-abi-conformance-"));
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
