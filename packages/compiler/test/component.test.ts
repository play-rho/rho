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
          'pub fn maybe(v: i32) -> Option[string] { if v > 0 { Option.Some("yes") } else { Option.None } }',
          'pub fn divide(v: i32) -> Result[i32, string] { if v == 0 { Result.Err("div") } else { Result.Ok(100 / v) } }',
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
