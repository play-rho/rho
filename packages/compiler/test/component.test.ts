/**
 * The component face's canonical lift/lower adapters, end to end through
 * the real pipeline: `component = true` plus the WIT identity injects the
 * core exports (`ns:pkg/iface@ver#kebab`), the canonical allocator
 * (`cabi_realloc`) and the area results' `cabi_post_return_*` doors. The
 * tests instantiate the compiled core module in-process and drive the
 * canonical wire by hand — flat parameters, pointer results, the realloc
 * buffers both directions ride — pinning the round-trips (scalars, char,
 * string, bytes, the typed arrays, records by value, variants, options,
 * results, tuples), the check law (a bad discriminant traps with the
 * kind-13 record), the refusals (map, set — the export stays a plain rho
 * export, the world omits it naming the kind), and the leak law
 * (`__rho_live_objects()` back to 0 after every call's post-return).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  componentRefusal,
  generateWit,
  TRAP_KIND_BOUNDARY_SPAN,
  TRAP_RECORD_ADDR,
} from "../src/index.js";

const IDS = {
  component: true as const,
  componentPackageId: "acme:demo@1.0.0",
  componentInterface: "api",
};

/** Compile for the component face with the tests' WIT identity. */
function compileComponent(source: string, mainName?: string): Uint8Array {
  const result = compile(source, {
    build: {
      ...IDS,
      ...(mainName !== undefined ? { componentMainName: mainName } : {}),
    },
  });
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.wasm, "expected wasm bytes");
  return result.wasm;
}

interface Driven {
  /** One export's checked call (a missing export names itself). */
  call: (name: string, ...args: unknown[]) => unknown;
  view: DataView;
  memory: WebAssembly.Memory;
  bytes: (ptr: number, len: number) => Uint8Array;
  /** One canonical buffer's fresh allocation, bytes copied in, ptr answered. */
  pack: (data: Uint8Array) => number;
  /** The pack buffer's canonical free (the caller lowers through it). */
  free: (ptr: number, size: number) => void;
  alloc: (align: number, size: number) => number;
  trapOf: (call: () => unknown) => { trapped: false } | { trapped: true; kind: number };
  live: () => number;
}

/** Instantiate the compiled core module raw (it carries its own runtime). */
async function drive(wasm: Uint8Array): Promise<Driven> {
  // A command build (main's run door) carries the preview1 import group the
  // program shape spells; the stubs stand where the host's WASI would (a
  // library ignores the extra imports entirely).
  const { instance } = await WebAssembly.instantiate(wasm.slice(), {
    wasi_snapshot_preview1: {
      fd_write: () => 0,
      fd_read: () => 0,
      proc_exit: () => {
        throw new Error("proc_exit");
      },
    },
  });
  const e = instance.exports as unknown as Record<string, unknown>;
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const live = e["__rho_live_objects"] as () => number;
  const call = (name: string, ...args: unknown[]): unknown => {
    const f = e[name];
    assert.ok(typeof f === "function", `missing export '${name}'`);
    return (f as (...a: unknown[]) => unknown)(...args);
  };
  const bytes = (ptr: number, len: number): Uint8Array =>
    new Uint8Array(memory.buffer, ptr, len);
  const pack = (data: Uint8Array): number => {
    const ptr = (call("cabi_realloc", 0, 0, 1, data.length) as number) || 0;
    bytes(ptr, data.length).set(data);
    return ptr;
  };
  const free = (ptr: number, size: number): void => {
    call("cabi_realloc", ptr, size, 1, 0);
  };
  const view = () => new DataView(memory.buffer);
  const trapOf = (fn: () => unknown): { trapped: false } | { trapped: true; kind: number } => {
    try {
      fn();
      return { trapped: false };
    } catch {
      return { trapped: true, kind: view().getUint32(TRAP_RECORD_ADDR, true) };
    }
  };
  return {
    call,
    view: view(),
    memory,
    bytes,
    pack,
    free,
    alloc: (align: number, size: number): number => call("cabi_realloc", 0, 0, align, size) as number,
    trapOf,
    live: (): number => live(),
  };
}

/** The core export's name for one API function (the address form). */
const core = (fn: string): string => `acme:demo/api@1.0.0#${fn}`;

describe("component face: the canonical allocator", () => {
  it("allocates fresh, 8-aligned, zero-filled; grows with a copy; frees", async () => {
    const d = await drive(compileComponent("pub fn zero() -> i32 { 0 }\n"));
    const a = d.alloc(4, 12);
    assert.ok(a !== 0 && a % 8 === 0, `fresh block 8-aligned, got ${a}`);
    assert.deepEqual(Array.from(d.bytes(a, 12)), new Array(12).fill(0), "fresh blocks zero-fill");
    d.bytes(a, 12).set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const b = d.call("cabi_realloc", a, 12, 4, 32) as number;
    assert.ok(b % 8 === 0, `grown block 8-aligned, got ${b}`);
    assert.deepEqual(
      Array.from(d.bytes(b, 12)),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
      "the grow copies the old bytes",
    );
    const stub = d.call("cabi_realloc", b, 32, 4, 0) as number;
    assert.equal(stub, 1, "the size-0 free answers the non-null stub");
    assert.equal(d.live(), 0, "raw blocks carry no rho live objects");
  });
});

describe("component face: scalars and char", () => {
  it("round-trips the scalar widths flat, both directions", async () => {
    const d = await drive(
      compileComponent(
        [
          "pub fn w(v: i64) -> i64 { v * 2 }",
          "pub fn f(v: f64) -> f64 { v + 1.0 }",
          "pub fn b(v: bool) -> bool { !v }",
          "pub fn n(v: byte) -> byte { v + 1 }",
        ].join("\n"),
      ),
    );
    assert.equal(d.call(core("w"), 3n), 6n, "i64 flat both sides");
    assert.equal(d.call(core("f"), 1.5), 2.5, "f64 flat both sides");
    assert.equal(d.call(core("b"), 1), 0, "bool crosses as an i32 word");
    assert.equal(d.call(core("n"), 41), 42, "u8 rides one i32 word");
    assert.equal(d.live(), 0);
  });

  it("checks char's unicode law: surrogates and out-of-range trap", async () => {
    const d = await drive(compileComponent("pub fn c(v: char) -> char { v }\n"));
    assert.equal(d.call(core("c"), 0x1f600), 0x1f600, "a scalar value crosses");
    const bad = d.trapOf(() => d.call(core("c"), 0xd800));
    assert.equal(bad.trapped, true, "a surrogate half traps");
    assert.equal(bad.kind, TRAP_KIND_BOUNDARY_SPAN, "the check names the boundary");
    const over = d.trapOf(() => d.call(core("c"), 0x110000));
    assert.equal(over.trapped, true, "past the unicode top traps");
    assert.equal(over.kind, TRAP_KIND_BOUNDARY_SPAN);
  });

  it("checks narrow scalars' ranges on the way in", async () => {
    const d = await drive(compileComponent("pub fn n(v: byte) -> byte { v }\n"));
    assert.equal(d.call(core("n"), 200), 200);
    const bad = d.trapOf(() => d.call(core("n"), 256));
    assert.equal(bad.trapped, true);
    assert.equal(bad.kind, TRAP_KIND_BOUNDARY_SPAN);
  });
});

describe("component face: strings", () => {
  const GREET = 'pub fn greet(name: string) -> string { "hi, " + name + "!" }\n';

  it("crosses a string in and out through realloc'd buffers, leak-free", async () => {
    const d = await drive(compileComponent(GREET));
    const name = new TextEncoder().encode("component");
    const ptr = d.pack(name);
    const area = d.call(core("greet"), ptr, name.length) as number;
    assert.ok(area % 4 === 0, "the result area is aligned");
    const outPtr = d.view.getInt32(area, true);
    const outLen = d.view.getInt32(area + 4, true);
    assert.equal(new TextDecoder().decode(d.bytes(outPtr, outLen)), "hi, component!");
    d.call("cabi_post_return_greet", area);
    d.free(ptr, name.length);
    assert.equal(d.live(), 0, "every buffer freed: the engine's in, the area's and the copied string's out");
  });

  it("an empty string crosses as a zero-length pair", async () => {
    const d = await drive(compileComponent(GREET));
    const area = d.call(core("greet"), 0, 0) as number;
    const outLen = d.view.getInt32(area + 4, true);
    assert.equal(outLen, 5, 'the empty name still spells "hi, !"');
    d.call("cabi_post_return_greet", area);
    assert.equal(d.live(), 0);
  });

  it("rejects an out-of-memory-span string with the boundary record", async () => {
    const d = await drive(compileComponent(GREET));
    const bad = d.trapOf(() => d.call(core("greet"), d.memory.buffer.byteLength + 8, 4));
    assert.equal(bad.trapped, true);
    assert.equal(bad.kind, TRAP_KIND_BOUNDARY_SPAN, "the span check refuses past the memory end");
  });
});

describe("component face: bytes and the typed arrays", () => {
  it("round-trips Bytes and Array[i32], leak-free", async () => {
    const d = await drive(
      compileComponent(
        [
          "pub fn rev(v: Bytes) -> Bytes {",
          "  let mut out = Bytes.new();",
          "  let mut i = v.len();",
          "  while i > 0 { i -= 1; out.push(v[i]); }",
          "  out",
          "}",
          "pub fn sum(v: Array[i32]) -> i64 {",
          "  let mut t: i64 = 0;",
          "  for x in v { t += x as i64; }",
          "  t",
          "}",
        ].join("\n"),
      ),
    );
    const data = new Uint8Array([10, 20, 30]);
    const ptr = d.pack(data);
    const area = d.call(core("rev"), ptr, data.length) as number;
    const outPtr = d.view.getInt32(area, true);
    const outLen = d.view.getInt32(area + 4, true);
    assert.deepEqual(Array.from(d.bytes(outPtr, outLen)), [30, 20, 10]);
    d.call("cabi_post_return_rev", area);
    d.free(ptr, data.length);
    assert.equal(d.live(), 0);

    const words = new Int32Array([7, -8, 9]);
    const wptr = d.alloc(4, words.length * 4);
    new Int32Array(d.memory.buffer, wptr, words.length).set(words);
    assert.equal(d.call(core("sum"), wptr, words.length), 8n);
    d.free(wptr, words.length * 4);
    assert.equal(d.live(), 0);
  });

  it("lifts Array[i64]/Array[f64] through the wide builders, leak-free", async () => {
    const d = await drive(
      compileComponent(
        [
          "pub fn sumw(v: Array[i64]) -> i64 {",
          "  let mut t: i64 = 0;",
          "  for x in v { t += x; }",
          "  t",
          "}",
          "pub fn sumf(v: Array[f64]) -> f64 {",
          "  let mut t: f64 = 0.0;",
          "  for x in v { t += x; }",
          "  t",
          "}",
          "pub fn churn(n: i32) -> f64 {",
          "  let mut t: f64 = 0.0;",
          "  let mut i = 0;",
          "  while i < n {",
          "    let mut a: Array[f64] = Array.new();",
          "    let mut j = 0;",
          "    while j < 64 { a.push(1.5); j += 1; }",
          "    t += a.len() as f64;",
          "    i += 1;",
          "  }",
          "  t",
          "}",
        ].join("\n"),
      ),
    );
    const words = new BigInt64Array([3n, -4n, 5n]);
    const wptr = d.alloc(8, words.length * 8);
    new BigInt64Array(d.memory.buffer, wptr, words.length).set(words);
    assert.equal(d.call(core("sumw"), wptr, words.length), 4n);
    const floats = new Float64Array([1.5, 2.25, 3.0]);
    const fptr = d.alloc(8, floats.length * 8);
    new Float64Array(d.memory.buffer, fptr, floats.length).set(floats);
    assert.equal(d.call(core("sumf"), fptr, floats.length), 6.75);
    // The disposal walk's recycling law, pinned through the component build's
    // own binary: a create+fill+drop churn of wide arrays holds the page
    // counter flat (the deterministic page-delta channel) — the cap * 8
    // statement lands each buffer in the class its bump reservation used,
    // where the exact-class free lists (no split) can serve it again. A
    // cap * 4 mis-statement would strand one block per iteration one class
    // below its reservation and the growth would be linear.
    assert.equal(d.call(core("churn"), 1), 64);
    const before = d.memory.buffer.byteLength;
    assert.equal(d.call(core("churn"), 2000), 128000);
    assert.equal(d.memory.buffer.byteLength - before, 0, "the wide churn holds the page counter flat");
    assert.equal(d.live(), 0, "every array dropped");
    d.free(wptr, words.length * 8);
    d.free(fptr, floats.length * 8);
    assert.equal(d.live(), 0);
  });

  it("churns lowered collections flat: the boundary builders' buffers recycle at their class", async () => {
    const d = await drive(
      compileComponent(
        [
          "pub fn takef(v: Array[f64]) -> f64 {",
          "  let mut t: f64 = 0.0;",
          "  for x in v { t += x; }",
          "  t",
          "}",
          "pub fn takew(v: Array[i32]) -> i32 {",
          "  let mut t = 0;",
          "  for x in v { t += x; }",
          "  t",
          "}",
        ].join("\n"),
      ),
    );
    const floats = new Float64Array(64).fill(1.5);
    const fptr = d.alloc(8, floats.length * 8);
    new Float64Array(d.memory.buffer, fptr, floats.length).set(floats);
    const words = new Int32Array(64).fill(3);
    const wptr = d.alloc(4, words.length * 4);
    new Int32Array(d.memory.buffer, wptr, words.length).set(words);
    assert.equal(d.call(core("takef"), fptr, floats.length), 96);
    assert.equal(d.call(core("takew"), wptr, words.length), 192);
    const before = d.memory.buffer.byteLength;
    for (let i = 0; i < 4000; i++) {
      d.call(core("takef"), fptr, floats.length);
      d.call(core("takew"), wptr, words.length);
    }
    // The from-raw builder's buffer pointer must ride the object header
    // (*(obj + 20) = data): the disposal walk's buffer push reads it back and
    // states the block at cap * stride, so the exact-class free list serves
    // the next call's build and the bump never advances. A pointer stored
    // into the buffer's own payload strands one block per call one class
    // below the walk's immortal guard, and the growth is linear.
    assert.equal(d.memory.buffer.byteLength - before, 0, "the lowered collections' churn holds the page counter flat");
    assert.equal(d.live(), 0, "every lowered array dropped");
    d.free(fptr, floats.length * 8);
    d.free(wptr, words.length * 4);
    assert.equal(d.live(), 0);
  });

  it("churns the lifted result flat: an exported collection echoes back page-flat", async () => {
    const d = await drive(compileComponent("pub fn echo(v: Array[f64]) -> Array[f64] { v }"));
    const floats = new Float64Array(64).fill(1.5);
    const ptr = d.alloc(8, floats.length * 8);
    new Float64Array(d.memory.buffer, ptr, floats.length).set(floats);
    const area = d.call(core("echo"), ptr, floats.length) as number;
    const outPtr = d.view.getInt32(area, true);
    const outLen = d.view.getInt32(area + 4, true);
    assert.equal(outLen, 64);
    assert.deepEqual(Array.from(new Float64Array(d.memory.buffer, outPtr, 3)), [1.5, 1.5, 1.5]);
    d.call("cabi_post_return_echo", area);
    const before = d.memory.buffer.byteLength;
    for (let i = 0; i < 4000; i++) {
      const next = d.call(core("echo"), ptr, floats.length) as number;
      d.call("cabi_post_return_echo", next);
    }
    // The echo crosses both ways per call: the lowering builds the rho array
    // through the from-raw builder, the lift copies the byte run into a
    // canonical buffer, and the post-return frees the lift side's own copy.
    // Every buffer rides the class its bump reservation used, so the repeated
    // lift/lower pair holds the page counter flat.
    assert.equal(d.memory.buffer.byteLength - before, 0, "the echoed collections' churn holds the page counter flat");
    assert.equal(d.live(), 0, "every crossing dropped");
    d.free(ptr, floats.length * 8);
    assert.equal(d.live(), 0);
  });

  it("round-trips Array[string] element-wise, leak-free", async () => {
    const d = await drive(
      compileComponent(
        [
          "pub fn join(v: Array[string]) -> string {",
          '  let mut s = "";',
          "  for x in v { s = s + x; }",
          "  s",
          "}",
        ].join("\n"),
      ),
    );
    const parts = ["ab", "cd"];
    const stride = 8;
    const buf = d.alloc(4, parts.length * stride);
    let cursor = 0;
    const packed: [number, number][] = [];
    for (const p of parts) {
      const enc = new TextEncoder().encode(p);
      const sp = d.pack(enc);
      d.view.setInt32(buf + cursor, sp, true);
      d.view.setInt32(buf + cursor + 4, enc.length, true);
      packed.push([sp, enc.length]);
      cursor += stride;
    }
    const area = d.call(core("join"), buf, parts.length) as number;
    const outPtr = d.view.getInt32(area, true);
    const outLen = d.view.getInt32(area + 4, true);
    assert.equal(new TextDecoder().decode(d.bytes(outPtr, outLen)), "abcd");
    d.call("cabi_post_return_join", area);
    for (const [p, n] of packed) d.free(p, n);
    d.free(buf, parts.length * stride);
    assert.equal(d.live(), 0, "the strings the array's lift copied free in the thunk");
  });
});

describe("component face: records by value", () => {
  it("crosses a flat-record param flattened and a heap-record result as an area", async () => {
    const d = await drive(
      compileComponent(
        [
          "#[export] pub struct Point { x: i32, y: i64 }",
          "#[export] pub struct Pair { a: i32, b: i32 }",
          "#[export] pub fn spread(p: Point) -> i64 { p.x as i64 + p.y }",
          "#[export] pub fn make(v: i32) -> Pair { Pair { a: v, b: v * 2 } }",
        ].join("\n"),
      ),
    );
    // A heap-form param flattens member-wise: x at word 0, y at word 1 (i64).
    assert.equal(d.call(core("spread"), 3, 40n), 43n);
    // A heap-form result rides the area: the record's canonical layout.
    const area = d.call(core("make"), 21) as number;
    assert.equal(d.view.getInt32(area, true), 21);
    assert.equal(d.view.getInt32(area + 4, true), 42);
    d.call("cabi_post_return_make", area);
    assert.equal(d.live(), 0);
  });
});

describe("component face: variants, options and results", () => {
  it("crosses a boxed variant by discriminant and payload, both directions", async () => {
    const d = await drive(
      compileComponent(
        [
          "pub enum Shape {",
          "  Dot,",
          "  Named(string),",
          "}",
          'pub fn label(s: Shape) -> string { match s { Shape.Dot => "dot", Shape.Named(n) => n } }',
          "pub fn nameIt(v: string) -> Shape { Shape.Named(v) }",
        ].join("\n"),
      ),
    );
    // In: disc word 0 (Dot), then the widest case's slots (a string pair,
    // zeroed for Dot). Out: the area's disc at 0, the pair at offset 4.
    const name = new TextEncoder().encode("circle");
    const nptr = d.pack(name);
    const area = d.call(core("label"), 0, 0, 0) as number;
    const dotPtr = d.view.getInt32(area, true);
    const dotLen = d.view.getInt32(area + 4, true);
    assert.equal(new TextDecoder().decode(d.bytes(dotPtr, dotLen)), "dot");
    d.call("cabi_post_return_label", area);

    const area2 = d.call(core("label"), 1, nptr, name.length) as number;
    const outPtr = d.view.getInt32(area2, true);
    const outLen = d.view.getInt32(area2 + 4, true);
    assert.equal(new TextDecoder().decode(d.bytes(outPtr, outLen)), "circle");
    d.call("cabi_post_return_label", area2);

    // Out as a variant: disc 1, the copied string's pair at offset 4.
    const area3 = d.call(core("name-it"), nptr, name.length) as number;
    assert.equal(d.view.getUint8(area3), 1);
    const p3 = d.view.getInt32(area3 + 4, true);
    const l3 = d.view.getInt32(area3 + 8, true);
    assert.equal(new TextDecoder().decode(d.bytes(p3, l3)), "circle");
    d.call("cabi_post_return_name-it", area3);
    d.free(nptr, name.length);
    assert.equal(d.live(), 0);
  });

  it("a variant discriminant past the last arm traps with the boundary record", async () => {
    const d = await drive(
      compileComponent(
        [
          "pub enum Shape {",
          "  Dot,",
          "  Named(string),",
          "}",
          'pub fn label(s: Shape) -> string { match s { Shape.Dot => "dot", Shape.Named(n) => n } }',
        ].join("\n"),
      ),
    );
    const bad = d.trapOf(() => d.call(core("label"), 2, 0, 0));
    assert.equal(bad.trapped, true);
    assert.equal(bad.kind, TRAP_KIND_BOUNDARY_SPAN);
  });

  it("crosses Option and the unit-ok Result on the documented arms", async () => {
    const d = await drive(
      compileComponent(
        [
          'pub fn maybe(v: i32) -> Option[string] { if v > 0 { Some("yes") } else { None } }',
          'pub fn divide(v: i32) -> Result[i32, string] { if v == 0 { Err("div") } else { Ok(100 / v) } }',
        ].join("\n"),
      ),
    );
    const some = d.call(core("maybe"), 1, 0, 0) as number;
    // The canonical option law (the one variant family whose orders
    // disagree with rho's): the disc spells none=0/some=1, whatever the rho
    // object numbers its own arms. A wasmtime-class host reads exactly
    // these numbers off the area.
    assert.equal(d.view.getUint8(some), 1, "the canonical disc spells some=1");
    const sp = d.view.getInt32(some + 4, true);
    const sl = d.view.getInt32(some + 8, true);
    assert.equal(new TextDecoder().decode(d.bytes(sp, sl)), "yes");
    d.call("cabi_post_return_maybe", some);

    const none = d.call(core("maybe"), 0, 0, 0) as number;
    assert.equal(d.view.getUint8(none), 0, "the canonical disc spells none=0");
    d.call("cabi_post_return_maybe", none);

    const ok = d.call(core("divide"), 4) as number;
    assert.equal(d.view.getUint8(ok), 0);
    assert.equal(d.view.getInt32(ok + 4, true), 25);
    d.call("cabi_post_return_divide", ok);

    const err = d.call(core("divide"), 0) as number;
    assert.equal(d.view.getUint8(err), 1);
    const ep = d.view.getInt32(err + 4, true);
    const el = d.view.getInt32(err + 8, true);
    assert.equal(new TextDecoder().decode(d.bytes(ep, el)), "div");
    d.call("cabi_post_return_divide", err);
    assert.equal(d.live(), 0);
  });

  it("crosses a tuple flat in and as an area out", async () => {
    const d = await drive(
      compileComponent(
        [
          "pub fn swap(v: (i32, string)) -> (string, i32) {",
          "  (v.1, v.0)",
          "}",
        ].join("\n"),
      ),
    );
    // In: the tuple's members flatten in order — i32 word, then the pair.
    const s = new TextEncoder().encode("tuple");
    const sp = d.pack(s);
    const area = d.call(core("swap"), 7, sp, s.length) as number;
    const op = d.view.getInt32(area, true);
    const ol = d.view.getInt32(area + 4, true);
    assert.equal(new TextDecoder().decode(d.bytes(op, ol)), "tuple");
    assert.equal(d.view.getInt32(area + 8, true), 7);
    d.call("cabi_post_return_swap", area);
    d.free(sp, s.length);
    assert.equal(d.live(), 0);
  });
});

describe("component face: refusals and the run door", () => {
  it("refuses map and set exports with the kind named", async () => {
    const wasm = compileComponent(
      [
        "pub fn counts(m: Map[string, i32]) -> i32 { 0 }",
        "pub fn seen(s: Set[i32]) -> i32 { 0 }",
        "pub fn fine(v: i32) -> i32 { v }",
      ].join("\n"),
    );
    const generated = generateWit(wasm, {
      packageId: "acme:demo@1.0.0",
      worldName: "demo",
      interfaceName: "api",
    });
    assert.ok(generated);
    assert.deepEqual(
      generated.omitted,
      [
        { name: "counts", kind: "map" },
        { name: "seen", kind: "set" },
      ],
    );
    assert.deepEqual(generated.functions, ["fine"]);
    // The core module builds and carries the fine export; the refused ones
    // stay plain rho exports the component world never spells.
    const d = await drive(wasm);
    assert.equal(d.call(core("fine"), 5), 5);
    assert.equal(d.live(), 0);
  });

  it("an export whose signature carries a handle omits with the kind named, and the world never spells its record", async () => {
    // The handle face's class crossing passes the live pointer;
    // the section's by-value shape would spell the record — spelling it
    // handed a host the pointer rendered as its first field, so the face
    // refuses (the component face's law) and the export stays a plain rho export.
    const wasm = compileComponent(
      [
        "#[export(handle)]",
        "pub struct Counter {",
        "  value: i32,",
        "}",
        "impl Counter {",
        "  pub fn read(self) -> i32 { self.value }",
        "}",
        '#[export("make")]',
        "pub fn make() -> Counter { Counter { value: 3 } }",
        '#[export("take")]',
        "pub fn take(c: Counter) -> i32 { c.read() }",
        '#[export("fresh")]',
        "pub fn fresh() -> i32 { 7 }",
      ].join("\n"),
    );
    const generated = generateWit(wasm, {
      packageId: "acme:demo@1.0.0",
      worldName: "demo",
      interfaceName: "api",
    });
    assert.ok(generated);
    assert.deepEqual(
      generated.omitted,
      [
        { name: "make", kind: "handle" },
        { name: "take", kind: "handle" },
      ],
    );
    assert.deepEqual(generated.functions, ["fresh"]);
    assert.ok(!generated.text.includes("counter"), "the handle type's record never joins the world");
    // The carried export answers, and the refused ones keep their plain rho
    // exports in the core module (no thunk, no component address spelling) —
    // `make` answers the raw pointer the class face serves, released through
    // the handle surface's one-release door.
    const d = await drive(wasm);
    assert.equal(d.call(core("fresh")), 7);
    const ptr = d.call("make") as number;
    assert.equal(typeof ptr, "number", "the plain rho export stays in the core");
    d.call("rho_release", ptr);
    assert.equal(d.live(), 0);
  });

  it("a handle reached through a carried struct's field refuses the carrier with the kind named", async () => {
    // The walk is by name at every depth: a struct field whose type is a
    // handle-face struct makes the whole signature a handle crossing (the
    // field's by-value spelling would embed the pointer the same way).
    const wasm = compileComponent(
      [
        "#[export(handle)]",
        "pub struct Counter {",
        "  value: i32,",
        "}",
        "impl Counter {",
        "  pub fn read(self) -> i32 { self.value }",
        "}",
        "pub struct Wrap {",
        "  c: Counter,",
        "  name: string,",
        "}",
        '#[export("peek")]',
        "pub fn peek(w: Wrap) -> i32 { w.name.len() }",
      ].join("\n"),
    );
    const generated = generateWit(wasm, {
      packageId: "acme:demo@1.0.0",
      worldName: "demo",
      interfaceName: "api",
    });
    assert.ok(generated);
    assert.deepEqual(generated.omitted, [{ name: "peek", kind: "handle" }]);
    assert.deepEqual(generated.functions, []);
    assert.ok(!generated.text.includes("wrap"), "the carrier's record never joins the world either");
    assert.equal((await drive(wasm)).live(), 0);
  });

  it("the refusal kinds name handle, closure, map, set and cyclic shapes", () => {
    // A handle wraps its value shape; an fn value carries the invoke area;
    // a type-ref is the cyclic-shape escape. Real compiles refuse these
    // earlier (the checker's own laws), so the kinds are pinned at the
    // planner — the boundary fuzz walks the same answers.
    assert.equal(componentRefusal({ kind: "handle", type: { kind: "scalar", name: "i32" } }), "handle");
    assert.equal(componentRefusal({ kind: "fn", area: 0, slots: [] }), "closure");
    assert.equal(componentRefusal({ kind: "type-ref", node: 1 }), "cyclic shape");
    assert.equal(
      componentRefusal({
        kind: "map",
        key: { kind: "scalar", name: "i32" },
        value: { kind: "scalar", name: "i32" },
      }),
      "map",
    );
    assert.equal(
      componentRefusal({
        kind: "set",
        elem: { kind: "scalar", name: "i32" },
      }),
      "set",
    );
    // The handle-name law (the section's `handles` rows / the IR's
    // `exportHandle` defs): a struct whose NAME is on the list refuses at
    // any depth — a plain struct's name not on it still carries.
    const handles = new Set(["Counter"]);
    const counterShape = {
      kind: "struct" as const,
      name: "Counter",
      size: 16,
      tag: 1,
      fields: [{ name: "value", offset: 12, value: { kind: "scalar" as const, name: "i32" } }],
    };
    assert.equal(componentRefusal(counterShape, handles), "handle");
    assert.equal(componentRefusal(counterShape), undefined, "the same shape without the list crosses");
    assert.equal(
      componentRefusal(
        {
          kind: "result",
          size: 24,
          tag: 2,
          okOffset: 4,
          errOffset: 4,
          ok: counterShape,
          err: { kind: "scalar", name: "string" as const },
        },
        handles,
      ),
      "handle",
      "a shape reaching the handle type refuses through options, results, tuples and arrays alike",
    );
  });

  it("the run door lifts main's status: zero Ok, nonzero Err, under the wasi:cli address", async () => {
    // The command door is the wasi:cli face: its core export spells the
    // wasi:cli/run address whatever the module's own interface is, and the
    // world generator spells the foreign interface beside it.
    const runCore = "wasi:cli/run@0.2.6#run";
    const d = await drive(compileComponent("fn main() -> i32 { 0 }\n", "run"));
    assert.equal(d.call(runCore), 0, "a zero status lifts as Ok");
    const d2 = await drive(compileComponent("fn main() -> i32 { 3 }\n", "run"));
    assert.equal(d2.call(runCore), 1, "any nonzero status lifts as Err");
    const wit = generateWit(compileComponent("fn main() -> i32 { 0 }\n", "run"), {
      packageId: "acme:demo@1.0.0",
      worldName: "demo",
      interfaceName: "api",
    });
    assert.ok(wit);
    assert.match(wit.text, /export wasi:cli\/run@0\.2\.6;/, "the world exports the foreign run interface");
    assert.equal(wit.depsText !== undefined, true, "the foreign package's file rides the answer");
    assert.match(wit.depsText!, /package wasi:cli@0\.2\.6;/);
    assert.ok(!wit.functions.includes("run"), "the door is not an api function");
    assert.equal(d.live(), 0);
    assert.equal(d2.live(), 0);
  });

  it("spells the injected names into the world (the unwrap law)", async () => {
    const wasm = compileComponent("pub fn greet(name: string) -> string { name }\n");
    const generated = generateWit(wasm, {
      packageId: "acme:demo@1.0.0",
      worldName: "demo",
      interfaceName: "api",
    });
    assert.ok(generated);
    assert.match(generated.text, /greet: func\(name: string\) -> string;/);
    assert.deepEqual(generated.functions, ["greet"]);
    const d = await drive(wasm);
    const area = d.call(core("greet"), 0, 0) as number;
    assert.equal(d.view.getInt32(area + 4, true), 0, "the core export exists and answers");
    d.call("cabi_post_return_greet", area);
    assert.equal(d.live(), 0);
  });
});

describe("component face: the memory mode (the 16-word budget)", () => {
  // The memory mode's core export takes one pointer; the caller packs every
  // parameter at its canonical offset in signature order. The fresh-view
  // helper reads the buffer the instance holds now (an allocation may have
  // grown it).
  const viewOf = (d: Driven): DataView => new DataView(d.memory.buffer);

  it("a signature past the 16-word budget lowers into one packed pointer, leak-free", async () => {
    const d = await drive(
      compileComponent(
        [
          "pub fn pick(a: i32, b: i32, c: i32, d: i32, e: i32, f: i32, g: i32, h: i32, i: i32, j: i32,",
          "        k: i32, l: i32, m: i32, n: i32, o: i32, p: i32, q: i32) -> i32 {",
          "  a + q + p",
          "}",
        ].join("\n"),
      ),
    );
    // 17 i32 words: one past the budget, so the whole list lowers into
    // memory and the core signature is the single pointer.
    const base = d.alloc(4, 68);
    for (let i = 0; i < 17; i++) viewOf(d).setInt32(base + i * 4, i + 1, true);
    assert.equal(d.call(core("pick"), base), 34, "the body read every packed parameter (1 + 17 + 16)");
    d.free(base, 68);
    assert.equal(d.live(), 0);
  });

  it("the packed layout spells each parameter at its canonical offset", async () => {
    const d = await drive(
      compileComponent(
        [
          "pub fn tag(a: i32, b: i32, c: i32, d2: i32, e: i32, f: i32, g: i32, h: i32, i: i32, j: i32,",
          "        k: i32, l: i32, m: i32, n: i32, o: i32, s: string, w: u16) -> i32 {",
          "  s.len() as i32 + w as i32 + a",
          "}",
        ].join("\n"),
      ),
    );
    // The packed walk is memLayout's own law: fifteen i32 words at 0..56,
    // the string pair at 60 (8 bytes), the u16 cell at 68 — 70 bytes whole.
    const enc = new TextEncoder().encode("pack");
    const sp = d.pack(enc);
    const base = d.alloc(4, 72);
    for (let i = 0; i < 15; i++) viewOf(d).setInt32(base + i * 4, i + 1, true);
    viewOf(d).setInt32(base + 60, sp, true);
    viewOf(d).setInt32(base + 64, enc.length, true);
    viewOf(d).setUint16(base + 68, 1200, true);
    assert.equal(
      d.call(core("tag"), base),
      1205,
      "the string pair, the u16 cell and the first scalar read where the layout spells them",
    );
    // The span check rides the packed pair: a pointer past the memory end
    // traps with the boundary record before the first byte moves.
    viewOf(d).setInt32(base + 60, d.memory.buffer.byteLength + 8, true);
    const bad = d.trapOf(() => d.call(core("tag"), base));
    assert.equal(bad.trapped, true, "the packed string's span check refuses past the memory end");
    assert.equal(bad.kind, TRAP_KIND_BOUNDARY_SPAN);
    assert.equal(d.live(), 0);
    d.free(sp, enc.length);
    d.free(base, 72);
  });

  it("the packed layout's checks run in memory terms before the first construction", async () => {
    const words = Array.from({ length: 16 }, (_, i) => `${String.fromCharCode(97 + i)}: i32`).join(", ");
    const d = await drive(
      compileComponent(
        [
          "pub enum Shape { Dot, Named(string) }",
          `pub fn shapeTag(${words}, s: Shape) -> i32 {`,
          "  match s { Shape.Dot => 0, Shape.Named(n) => n.len() as i32 }",
          "}",
          `pub fn flaggy(${words}, flag: bool) -> i32 { if flag { 1 } else { 0 } }`,
          `pub fn chr(${words}, cc: char) -> i32 { cc as i32 }`,
        ].join("\n"),
      ),
    );
    // Each signature rides 17+ flat words: the enum (disc + pair), the bool
    // word and the char word all cross through the packed layout.
    const enc = new TextEncoder().encode("named");
    const sp = d.pack(enc);
    const shapeBase = d.alloc(4, 80);
    viewOf(d).setUint8(shapeBase + 64, 1);
    viewOf(d).setInt32(shapeBase + 68, sp, true);
    viewOf(d).setInt32(shapeBase + 72, enc.length, true);
    assert.equal(d.call(core("shape-tag"), shapeBase), 5, "the packed enum's payload crossed");
    viewOf(d).setUint8(shapeBase + 64, 2);
    const disc = d.trapOf(() => d.call(core("shape-tag"), shapeBase));
    assert.equal(disc.trapped, true, "a discriminant past the arms traps in the memory mode too");
    assert.equal(disc.kind, TRAP_KIND_BOUNDARY_SPAN);
    assert.equal(d.live(), 0, "the trapping call constructed nothing: no half-built arguments leaked");

    const flagBase = d.alloc(4, 68);
    viewOf(d).setUint8(flagBase + 64, 2);
    const flag = d.trapOf(() => d.call(core("flaggy"), flagBase));
    assert.equal(flag.trapped, true, "a bool cell outside the 0/1 band traps");
    assert.equal(flag.kind, TRAP_KIND_BOUNDARY_SPAN);

    const charBase = d.alloc(4, 68);
    viewOf(d).setUint32(charBase + 64, 0xd800, true);
    const surrogate = d.trapOf(() => d.call(core("chr"), charBase));
    assert.equal(surrogate.trapped, true, "the char cell refuses a surrogate half in the memory mode too");
    assert.equal(surrogate.kind, TRAP_KIND_BOUNDARY_SPAN);

    viewOf(d).setUint32(charBase + 64, 0x1f600, true);
    assert.equal(d.call(core("chr"), charBase), 0x1f600, "a scalar value crosses the packed cell");
    d.free(sp, enc.length);
    d.free(shapeBase, 80);
    d.free(flagBase, 68);
    d.free(charBase, 68);
    assert.equal(d.live(), 0);
  });

  it("the signed narrow cells cross as the flat wire words do (the two modes agree)", async () => {
    // The same parameters over both spellings: the flat twin rides one i32
    // word per narrow (the flat wire word carries the sign-extension), the
    // packed twin rides the 1- and 2-byte cells past the 16-word budget.
    // The two answers must agree bit-for-bit: the loaded cell reaches the
    // body exactly as the flat slot does.
    const body = "  lo as i32 + sh as i32 + s.len() as i32\n}";
    const fillers = Array.from({ length: 15 }, (_, i) => `${String.fromCharCode(97 + i)}: i32`).join(", ");
    const d = await drive(
      compileComponent(
        [
          "pub fn narrowFlat(lo: i8, sh: i16, s: string) -> i32 {",
          body,
          `pub fn narrowPacked(${fillers}, s: string, lo: i8, sh: i16) -> i32 {`,
          body,
        ].join("\n"),
      ),
    );
    const enc = new TextEncoder().encode("pack");
    const sp = d.pack(enc);
    const flat = d.call(core("narrow-flat"), -56, -300, sp, enc.length) as number;
    assert.equal(flat, -352, "the flat wire words carry the signed narrows sign-extended");
    // The packed twin's layout: fifteen i32 words at 0..56, the string pair
    // at 60 (8 bytes), the i8 cell at 68, the i16 cell at 70 — memLayout's
    // own walk.
    const base = d.alloc(4, 72);
    for (let i = 0; i < 15; i++) viewOf(d).setInt32(base + i * 4, i + 1, true);
    viewOf(d).setInt32(base + 60, sp, true);
    viewOf(d).setInt32(base + 64, enc.length, true);
    viewOf(d).setInt8(base + 68, -56);
    viewOf(d).setInt16(base + 70, -300, true);
    const packed = d.call(core("narrow-packed"), base) as number;
    assert.equal(packed, flat, "the packed cells deliver the same words the flat slots do");
    // The flat door's bands keep their teeth on the 32-bit wire words. The
    // packed cell cannot even spell an out-of-band narrow — its bits ARE
    // the two's-complement value, the wrap the next test pins — so these
    // refusals live on the flat side alone.
    const over = d.trapOf(() => d.call(core("narrow-flat"), 200, -300, sp, enc.length));
    assert.equal(over.trapped, true, "an i8 wire word past 127 traps on the flat door");
    assert.equal(over.kind, TRAP_KIND_BOUNDARY_SPAN);
    const under = d.trapOf(() => d.call(core("narrow-flat"), -129, -300, sp, enc.length));
    assert.equal(under.trapped, true, "an i8 wire word under -128 traps on the flat door");
    assert.equal(under.kind, TRAP_KIND_BOUNDARY_SPAN);
    const wide = d.trapOf(() => d.call(core("narrow-flat"), -56, 40000, sp, enc.length));
    assert.equal(wide.trapped, true, "an i16 wire word past 32767 traps on the flat door");
    assert.equal(wide.kind, TRAP_KIND_BOUNDARY_SPAN);
    const deep = d.trapOf(() => d.call(core("narrow-flat"), -56, -32769, sp, enc.length));
    assert.equal(deep.trapped, true, "an i16 wire word under -32768 traps on the flat door");
    assert.equal(deep.kind, TRAP_KIND_BOUNDARY_SPAN);
    d.free(sp, enc.length);
    d.free(base, 72);
    assert.equal(d.live(), 0);
  });

  it("the narrow bands hold at the packed width's edges (signed wrap, unsigned zero-extend)", async () => {
    // Sixteen fillers put every narrow past the budget: the cell sits at 64.
    const words = Array.from({ length: 16 }, (_, i) => `${String.fromCharCode(97 + i)}: i32`).join(", ");
    const d = await drive(
      compileComponent(
        [
          `pub fn sign8(${words}, lo: i8) -> i32 { lo as i32 }`,
          `pub fn sign16(${words}, sh: i16) -> i32 { sh as i32 }`,
          `pub fn unsign8(${words}, v8: byte) -> i32 { v8 as i32 }`,
          `pub fn unsign16(${words}, v16: u16) -> i32 { v16 as i32 }`,
        ].join("\n"),
      ),
    );
    const cell = (): number => {
      const base = d.alloc(4, 68);
      for (let i = 0; i < 16; i++) viewOf(d).setInt32(base + i * 4, i, true);
      return base;
    };
    // The signed narrows cross their full bands, and a packed pattern in the
    // positive half's top bit reads as its two's-complement value: the
    // cell's bits ARE the value, so the packed surface has no unspellable
    // narrow — the bands' teeth are the flat door's, pinned in the test
    // above.
    const b8 = cell();
    viewOf(d).setInt8(b8 + 64, -128);
    assert.equal(d.call(core("sign8"), b8), -128, "the i8 cell's low edge crosses");
    viewOf(d).setInt8(b8 + 64, -127);
    assert.equal(d.call(core("sign8"), b8), -127, "one step inside the band crosses");
    viewOf(d).setInt8(b8 + 64, 127);
    assert.equal(d.call(core("sign8"), b8), 127, "the i8 cell's high edge crosses");
    viewOf(d).setUint8(b8 + 64, 128);
    assert.equal(d.call(core("sign8"), b8), -128, "packed 0x80 reads as its two's-complement value");
    const b16 = cell();
    viewOf(d).setInt16(b16 + 64, -32768, true);
    assert.equal(d.call(core("sign16"), b16), -32768, "the i16 cell's low edge crosses");
    viewOf(d).setInt16(b16 + 64, 32767, true);
    assert.equal(d.call(core("sign16"), b16), 32767, "the i16 cell's high edge crosses");
    viewOf(d).setUint16(b16 + 64, 32768, true);
    assert.equal(d.call(core("sign16"), b16), -32768, "packed 0x8000 reads as its two's-complement value");
    // The unsigned narrows keep the raw loads' zero-extension: the cell's
    // bits are the whole word and the whole band passes. The packer's own
    // wrap (256 into a byte cell is 0) is the packing surface's law, not a
    // crossing refusal.
    const u8base = cell();
    viewOf(d).setUint8(u8base + 64, 0);
    assert.equal(d.call(core("unsign8"), u8base), 0, "the byte cell's low edge crosses");
    viewOf(d).setUint8(u8base + 64, 255);
    assert.equal(d.call(core("unsign8"), u8base), 255, "the byte cell's high edge crosses");
    viewOf(d).setUint8(u8base + 64, 256);
    assert.equal(d.call(core("unsign8"), u8base), 0, "256 packs as the byte 0 — the cell's bits are the value");
    const u16base = cell();
    viewOf(d).setUint16(u16base + 64, 65535, true);
    assert.equal(d.call(core("unsign16"), u16base), 65535, "the u16 cell's high edge crosses");
    viewOf(d).setUint16(u16base + 64, 65536, true);
    assert.equal(d.call(core("unsign16"), u16base), 0, "65536 packs as the halfword 0 — the cell's bits are the value");
    d.free(b8, 68);
    d.free(b16, 68);
    d.free(u8base, 68);
    d.free(u16base, 68);
    assert.equal(d.live(), 0);
  });

  it("the kind-13 record names the boundary declaration's offset, not the call site", async () => {
    const source = [
      "pub fn anchor() -> i32 { 0 }",
      "",
      "pub fn narrow(v: byte) -> byte { v }",
      "",
    ].join("\n");
    const d = await drive(compileComponent(source));
    const at = source.indexOf("pub fn narrow");
    assert.ok(at > 0, "the fixture's declaration sits at a non-zero offset");
    const bad = d.trapOf(() => d.call(core("narrow"), 256));
    assert.equal(bad.trapped, true);
    assert.equal(bad.kind, TRAP_KIND_BOUNDARY_SPAN);
    const record = new DataView(d.memory.buffer);
    assert.equal(
      record.getInt32(TRAP_RECORD_ADDR + 12, true),
      at,
      "the record's offset word names the export fn's own declaration",
    );
    assert.equal(d.live(), 0);
  });

  it("a main without a component run name carries no run door", async () => {
    const wasm = compileComponent("fn main() -> i32 { 0 }\n");
    const names = WebAssembly.Module.exports(new WebAssembly.Module(wasm.slice())).map((e) => e.name);
    assert.ok(!names.includes("wasi:cli/run@0.2.6#run"), "no componentMainName, no command door");
    // The build still carries the component face's own shape.
    assert.ok(names.includes("cabi_realloc"), "the canonical allocator still exports");
    assert.equal((await drive(wasm)).live(), 0, "the door-less build instantiates clean");
  });
});
