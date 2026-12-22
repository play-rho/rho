/**
 * The composite boundary's raw contract (rho_abi v1), exercised through the
 * real pipeline: compile a module whose `pub fn`s carry structs, enums,
 * `Option` and `Result`, read the shape records out of the module's own
 * section, drive the `rho_abi_alloc_obj` / (offsets) / `rho_abi_free`
 * protocol by hand (exactly the steps the generated glue performs), and pin
 * every mapping cell — a struct built field by field (a string field is an
 * object of its own), an enum's variant tags and payload slots, the Option
 * and Result tag laws (Some/Ok 0, None/Err 1, the variant packed into the
 * type-tag word's high half, the payload slot at the recorded offset), a
 * result tree released with one root free, and no live object left behind.
 *
 * The producer side is pinned at the same level (2026 audit): a module that
 * HANDS a nested composite over — `Outer { p: Point }`, `Option[Point]`,
 * `Result[Shape, Point]` — records the full nested shape in its section,
 * returns the root pointer (the payload slot holds the nested object's
 * pointer, not an inlined copy), and one root free releases the whole tree.
 *
 * The host side here is the glue's law read directly: a parameter object is
 * built through `rho_abi_alloc_obj(size, tag)` (the size and tag come from
 * the section's shape record, never hand-derived), heap-typed slots point at
 * objects allocated first, and a result is read whole and released once —
 * the runtime's disposal walk frees the nested objects with the root.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, readRhoAbi, type RhoAbiValueType } from "../src/index.js";

interface CompositeExports {
  memory: WebAssembly.Memory;
  __rho_live_objects: () => number;
  rho_abi_alloc: (len: number, kind: number) => number;
  rho_abi_alloc_obj: (size: number, tag: number) => number;
  rho_abi_free: (ptr: number) => void;
  makePoint: () => number;
  reflect: (p: number) => number;
  area: (s: number) => number;
  echo: (s: number) => number;
  find: (v: number) => number;
  divide: (a: number, b: number) => number;
  wrap: (p: number) => number;
  unwrapOuter: (o: number) => number;
  maybePoint: (v: number) => number;
  classify: (v: number) => number;
}

const SOURCE = [
  // The export closure's privacy law: every type an export reaches is pub.
  "pub struct Point {",
  "  x: f64,",
  "  y: f64,",
  "  label: string,",
  "}",
  "pub struct Outer {",
  "  p: Point,",
  "}",
  "pub enum Shape {",
  "  Circle(f64),",
  "  Pigment(string, i32),",
  "  Bare,",
  "}",
  "fn main() -> i32 { 0 }",
  "pub fn makePoint() -> Point {",
  '  Point { x: 1.5, y: 2.5, label: "origin" }',
  "}",
  "pub fn reflect(p: Point) -> Point {",
  "  Point { x: p.y, y: p.x, label: p.label }",
  "}",
  "pub fn area(s: Shape) -> f64 {",
  "  match s {",
  "    Shape.Circle(r) => 3.0 * r * r,",
  "    _ => 0.0,",
  "  }",
  "}",
  "pub fn echo(s: Shape) -> Shape { s }",
  // The Option record exercises a BOXED flavor (a string payload): the
  // scalar Option[i32] is an INLINE enum now and cannot cross the host
  // boundary (E0223).
  "pub fn find(v: i32) -> Option[string] {",
  '  if v > 0 { Some("hit") } else { None }',
  "}",
  "pub fn divide(a: i32, b: i32) -> Result[i32, string] {",
  '  if b == 0 { Result.Err("div by zero") } else { Result.Ok(a / b) }',
  "}",
  // The producer side: nested composites handed OVER the boundary.
  "pub fn wrap(p: Point) -> Outer {",
  "  Outer { p: p }",
  "}",
  "pub fn unwrapOuter(o: Outer) -> Point {",
  "  o.p",
  "}",
  "pub fn maybePoint(v: i32) -> Option[Point] {",
  "  if v > 0 {",
  '    Some(Point { x: 1.5, y: 2.5, label: "maybe" })',
  "  } else {",
  "    None",
  "  }",
  "}",
  "pub fn classify(v: i32) -> Result[Shape, Point] {",
  "  if v > 0 {",
  "    Result.Ok(Shape.Circle(v as f64))",
  "  } else {",
  '    Result.Err(Point { x: -1.0, y: -2.0, label: "miss" })',
  "  }",
  "}",
  "",
].join("\n");

/** Compile, instantiate, and hand back the typed exports plus fresh views. */
async function load(source: string): Promise<{
  ex: CompositeExports;
  view: () => DataView;
  bytes: () => Uint8Array;
}> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const instance = await instantiateRho(result.wasm!.slice());
  const ex = instance.exports as unknown as CompositeExports;
  let buf: ArrayBuffer | null = null;
  let dataView: DataView | null = null;
  let byteArray: Uint8Array | null = null;
  return {
    ex,
    view: () => {
      if (ex.memory.buffer !== buf) {
        buf = ex.memory.buffer;
        dataView = new DataView(buf);
        byteArray = new Uint8Array(buf);
      }
      return dataView!;
    },
    bytes: () => {
      if (ex.memory.buffer !== buf) {
        buf = ex.memory.buffer;
        dataView = new DataView(buf);
        byteArray = new Uint8Array(buf);
      }
      return byteArray!;
    },
  };
}

/** The shape record for the named export's parameter/result, from the section. */
function sigOf(wasm: Uint8Array, name: string): { params: RhoAbiValueType[]; result?: RhoAbiValueType } {
  const abi = readRhoAbi(wasm)!;
  const exp = abi.exports.find((e) => e.name === name)!;
  return { params: exp.params, ...(exp.result !== undefined ? { result: exp.result } : {}) };
}

/** The host side of a string parameter/result payload (kind 1, bytes at +20). */
function allocString(ex: CompositeExports, view: () => DataView, bytes: () => Uint8Array, text: string): number {
  const payload = new TextEncoder().encode(text);
  const ptr = ex.rho_abi_alloc(payload.length, 1);
  bytes().set(payload, ptr + 24);
  void view;
  return ptr;
}

function readStringAt(ex: CompositeExports, view: () => DataView, bytes: () => Uint8Array, ptr: number): string {
  const len = view().getUint32(ptr + 12, true);
  return new TextDecoder().decode(bytes().subarray(ptr + 24, ptr + 24 + len));
}

/** Build a Point parameter from its section record and the field values. */
function buildPoint(
  ex: CompositeExports,
  view: () => DataView,
  bytes: () => Uint8Array,
  point: RhoAbiValueType & { kind: "struct" },
  x: number,
  y: number,
  label: string,
): number {
  const obj = ex.rho_abi_alloc_obj(point.size, point.tag);
  const labelPtr = allocString(ex, view, bytes, label);
  for (const field of point.fields) {
    if (field.value.kind === "scalar" && field.value.name === "f64") view().setFloat64(obj + field.offset, field.name === "x" ? x : y, true);
    if (field.value.kind === "string") view().setUint32(obj + field.offset, labelPtr, true);
  }
  return obj;
}

/** Read a Point result (field by field), leaving the release to the caller. */
function readPoint(
  ex: CompositeExports,
  view: () => DataView,
  bytes: () => Uint8Array,
  point: RhoAbiValueType & { kind: "struct" },
  ptr: number,
): { x: number; y: number; label: string } {
  const out: { x: number; y: number; label: string } = { x: 0, y: 0, label: "" };
  for (const field of point.fields) {
    if (field.value.kind === "scalar" && field.value.name === "f64") {
      out[field.name as "x" | "y"] = view().getFloat64(ptr + field.offset, true);
    }
    if (field.value.kind === "string") {
      const sp = view().getUint32(ptr + field.offset, true);
      out.label = readStringAt(ex, view, bytes, sp);
    }
  }
  return out;
}

/** Build a Shape parameter from its section record. */
function buildShape(
  ex: CompositeExports,
  view: () => DataView,
  bytes: () => Uint8Array,
  shape: RhoAbiValueType & { kind: "enum" },
  variant: "Circle" | "Pigment" | "Bare",
  payload?: number | string,
): number {
  const obj = ex.rho_abi_alloc_obj(shape.size, shape.tag);
  const index = shape.variants.findIndex((v) => v.name === variant);
  view().setUint32(obj + 8, shape.tag | (index << 16), true);
  const slots = shape.variants[index]!.payloads;
  if (variant === "Circle") {
    view().setFloat64(obj + slots[0]!.offset, payload as number, true);
  } else if (variant === "Pigment") {
    const sp = allocString(ex, view, bytes, payload as string);
    view().setUint32(obj + slots[0]!.offset, sp, true);
    view().setInt32(obj + slots[1]!.offset, 7, true);
  }
  return obj;
}

/** Build an Outer parameter: one shell whose p slot points at a built Point. */
function buildOuter(
  ex: CompositeExports,
  view: () => DataView,
  outer: RhoAbiValueType & { kind: "struct" },
  pointPtr: number,
): number {
  const obj = ex.rho_abi_alloc_obj(outer.size, outer.tag);
  const field = outer.fields.find((f) => f.name === "p")!;
  view().setUint32(obj + field.offset, pointPtr, true);
  return obj;
}

describe("interop values: the composite boundary over the real pipeline", () => {
  const result = compile(SOURCE);
  assert.equal(result.ok, true);
  const wasm = result.wasm!;

  it("the section records the composite shapes: names, sizes, tags, offsets", () => {
    const point = sigOf(wasm, "makePoint").result as RhoAbiValueType & { kind: "struct" };
    assert.equal(point.kind, "struct");
    assert.equal(point.name, "Point");
    assert.deepEqual(
      point.fields.map((f) => [f.name, f.offset, f.value.kind]),
      [
        ["x", 16, "scalar"],
        ["y", 24, "scalar"],
        ["label", 32, "string"],
      ],
    );
    const shape = sigOf(wasm, "area").params[0] as RhoAbiValueType & { kind: "enum" };
    assert.equal(shape.kind, "enum");
    assert.equal(shape.name, "Shape");
    assert.deepEqual(
      shape.variants.map((v) => [v.name, v.payloads.map((p) => p.value.kind)]),
      [
        ["Circle", ["scalar"]],
        ["Pigment", ["string", "scalar"]],
        ["Bare", []],
      ],
    );
    const option = sigOf(wasm, "find").result as RhoAbiValueType & { kind: "option" };
    assert.deepEqual(option, { kind: "option", size: option.size, tag: option.tag, offset: 12, inner: { kind: "string" } });
    const res = sigOf(wasm, "divide").result as RhoAbiValueType & { kind: "result" };
    assert.equal(res.ok.kind, "scalar");
    assert.equal(res.err.kind, "string");
    // The shell allocator joins the boundary pair the module exports.
    const names = readRhoAbi(wasm)!.exports.map((e) => e.name);
    assert.ok(names.includes("rho_abi_alloc_obj"), "the composite shell allocator is exported");
  });

  it("a struct result reads field by field and one root free releases the tree", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    const point = sigOf(wasm, "makePoint").result as RhoAbiValueType & { kind: "struct" };
    assert.equal(ex.__rho_live_objects(), 0);
    const ptr = ex.makePoint();
    assert.equal(ex.__rho_live_objects(), 1, "the result object is live until the host releases it");
    const out = readPoint(ex, view, bytes, point, ptr);
    assert.deepEqual(out, { x: 1.5, y: 2.5, label: "origin" });
    ex.rho_abi_free(ptr);
    assert.equal(ex.__rho_live_objects(), 0, "the root free released the label string with it");
  });

  it("a struct parameter built field by field round-trips; the module releases it", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    const point = sigOf(wasm, "reflect").params[0] as RhoAbiValueType & { kind: "struct" };
    const obj = buildPoint(ex, view, bytes, point, 3.0, 4.0, "leg");
    const resultPtr = ex.reflect(obj);
    const out = readPoint(ex, view, bytes, point, resultPtr);
    assert.deepEqual(out, { x: 4.0, y: 3.0, label: "leg" }, "the module saw the whole tree");
    ex.rho_abi_free(resultPtr);
    assert.equal(ex.__rho_live_objects(), 0, "parameter released by the module, result released by the host");
  });

  it("an enum parameter crosses by variant tag and payload slots, every arm", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    const shape = sigOf(wasm, "area").params[0] as RhoAbiValueType & { kind: "enum" };
    {
      const obj = buildShape(ex, view, bytes, shape, "Circle", 2.0);
      assert.equal(ex.area(obj), 12.0, "3 * r^2 for r = 2");
    }
    {
      const obj = buildShape(ex, view, bytes, shape, "Pigment", "red");
      assert.equal(ex.area(obj), 0.0, "the wildcard arm answers 0");
    }
    {
      const obj = buildShape(ex, view, bytes, shape, "Bare");
      assert.equal(view().getUint32(obj + 8, true) >>> 16, 2, "Bare is variant tag 2 (declaration order, packed into the tag word)");
      assert.equal(ex.area(obj), 0.0);
    }
    assert.equal(ex.__rho_live_objects(), 0, "every parameter object released by the module");
  });

  it("an enum result reads back by tag: the string stays owned by the root", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    const shape = sigOf(wasm, "echo").result as RhoAbiValueType & { kind: "enum" };
    const param = sigOf(wasm, "echo").params[0] as RhoAbiValueType & { kind: "enum" };
    const obj = buildShape(ex, view, bytes, param, "Pigment", "blue");
    const out = ex.echo(obj);
    const index = view().getUint32(out + 8, true) >>> 16;
    assert.equal(shape.variants[index]!.name, "Pigment");
    const slots = shape.variants[index]!.payloads;
    assert.equal(readStringAt(ex, view, bytes, view().getUint32(out + slots[0]!.offset, true)), "blue");
    assert.equal(view().getInt32(out + slots[1]!.offset, true), 7);
    ex.rho_abi_free(out);
    assert.equal(ex.__rho_live_objects(), 0);
  });

  it("Option reads by packed tag: Some carries the payload at the recorded offset, None is packed into the tag word", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    const option = sigOf(wasm, "find").result as RhoAbiValueType & { kind: "option" };
    {
      const ptr = ex.find(9);
      assert.equal(view().getUint32(ptr + 8, true), option.tag, "Some is variant 0: the tag word is the plain type id");
      // A string payload rides the object pointer at the recorded offset
      // (+12): the length is in the pointed-to object's header at +12, the
      // UTF-8 bytes at +20 — the same shape a rich boundary value has.
      const inner = view().getUint32(ptr + option.offset, true);
      const len = view().getUint32(inner + 12, true);
      const text = new TextDecoder().decode(bytes().subarray(inner + 24, inner + 24 + len));
      assert.equal(text, "hit", "the payload string rides its own object");
      assert.equal(option.inner.kind, "string");
      ex.rho_abi_free(ptr);
    }
    {
      const ptr = ex.find(-1);
      assert.equal(view().getUint32(ptr + 8, true), option.tag | (1 << 16), "None is variant 1, packed into the tag word's high half");
      ex.rho_abi_free(ptr);
    }
    assert.equal(ex.__rho_live_objects(), 0);
  });

  it("Result reads by tag: Ok carries the value, Err carries the message", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    const res = sigOf(wasm, "divide").result as RhoAbiValueType & { kind: "result" };
    assert.equal(res.ok.kind, "scalar");
    assert.equal(res.err.kind, "string");
    {
      const ptr = ex.divide(8, 2);
      assert.equal(view().getUint32(ptr + 8, true), res.tag, "Ok is variant 0: the tag word is the plain type id");
      assert.equal(view().getInt32(ptr + res.okOffset, true), 4);
      ex.rho_abi_free(ptr);
    }
    {
      const ptr = ex.divide(1, 0);
      assert.equal(view().getUint32(ptr + 8, true), res.tag | (1 << 16), "Err is variant 1, packed into the tag word's high half");
      const msgPtr = view().getUint32(ptr + res.errOffset, true);
      assert.equal(readStringAt(ex, view, bytes, msgPtr), "div by zero");
      ex.rho_abi_free(ptr);
    }
    assert.equal(ex.__rho_live_objects(), 0, "both arms released cleanly");
  });

  it("the section records the producer-side nested shapes: Outer, Option[Point], Result[Shape, Point]", () => {
    // Outer: a 16-byte shell whose one field is the nested Point record.
    const outer = sigOf(wasm, "wrap").result as RhoAbiValueType & { kind: "struct" };
    assert.equal(outer.kind, "struct");
    assert.equal(outer.name, "Outer");
    assert.deepEqual(
      outer.fields.map((f) => [f.name, f.offset, f.value.kind]),
      [["p", 12, "struct"]],
      "the nested struct slot sits at +12 and carries the inner record",
    );
    const inner = outer.fields[0]!.value as RhoAbiValueType & { kind: "struct" };
    assert.deepEqual(
      [inner.name, inner.size, inner.fields.map((f) => [f.name, f.offset, f.value.kind])],
      ["Point", 40, [["x", 16, "scalar"], ["y", 24, "scalar"], ["label", 32, "string"]]],
      "the nested Point record spells the same layout the flat boundary does",
    );
    // The parameter side of unwrapOuter records the same Outer shape.
    const outerParam = sigOf(wasm, "unwrapOuter").params[0] as RhoAbiValueType & { kind: "struct" };
    assert.deepEqual(outerParam, outer);
    // Option[Point]: the inner value is the struct record, not a scalar.
    const opt = sigOf(wasm, "maybePoint").result as RhoAbiValueType & { kind: "option" };
    assert.equal(opt.kind, "option");
    assert.equal(opt.inner.kind, "struct");
    assert.equal((opt.inner as RhoAbiValueType & { kind: "struct" }).name, "Point");
    // Result[Shape, Point]: the Ok arm is the enum record, the Err arm the struct.
    const res = sigOf(wasm, "classify").result as RhoAbiValueType & { kind: "result" };
    assert.equal(res.ok.kind, "enum");
    assert.equal((res.ok as RhoAbiValueType & { kind: "enum" }).name, "Shape");
    assert.deepEqual(
      (res.ok as RhoAbiValueType & { kind: "enum" }).variants.map((v) => [v.name, v.payloads.map((p) => [p.offset, p.value.kind])]),
      [["Circle", [[16, "scalar"]]], ["Pigment", [[12, "string"], [16, "scalar"]]], ["Bare", []]],
    );
    assert.equal(res.err.kind, "struct");
    assert.equal((res.err as RhoAbiValueType & { kind: "struct" }).name, "Point");
  });

  it("a producer hands a nested struct tree over: one root free releases Outer, Point and label", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    const point = sigOf(wasm, "wrap").params[0] as RhoAbiValueType & { kind: "struct" };
    const outer = sigOf(wasm, "wrap").result as RhoAbiValueType & { kind: "struct" };
    assert.equal(ex.__rho_live_objects(), 0);
    const param = buildPoint(ex, view, bytes, point, 3.0, 4.0, "leg");
    const root = ex.wrap(param);
    // The root holds the Outer shell, the nested Point and the RC-copied
    // label string; the parameter itself was consumed by the call.
    assert.equal(ex.__rho_live_objects(), 3, "the whole tree is live under the root");
    const innerPtr = view().getUint32(root + outer.fields[0]!.offset, true);
    assert.deepEqual(readPoint(ex, view, bytes, point, innerPtr), { x: 3.0, y: 4.0, label: "leg" });
    ex.rho_abi_free(root);
    assert.equal(ex.__rho_live_objects(), 0, "the disposal walk freed the nested tree with the root");
  });

  it("a hand-built Outer parameter crosses as one pointer; the module reads through the shell", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    const point = sigOf(wasm, "unwrapOuter").result as RhoAbiValueType & { kind: "struct" };
    const outer = sigOf(wasm, "unwrapOuter").params[0] as RhoAbiValueType & { kind: "struct" };
    const inner = buildPoint(ex, view, bytes, point, 10.0, 20.0, "deep");
    const shell = buildOuter(ex, view, outer, inner);
    const back = ex.unwrapOuter(shell);
    assert.deepEqual(readPoint(ex, view, bytes, point, back), { x: 10.0, y: 20.0, label: "deep" }, "the module saw through the shell");
    ex.rho_abi_free(back);
    assert.equal(ex.__rho_live_objects(), 0, "parameter released by the module, result released by the host");
  });

  it("an Option of a struct result: Some carries the Point pointer at the recorded offset, None is the packed tag", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    const opt = sigOf(wasm, "maybePoint").result as RhoAbiValueType & { kind: "option" };
    const point = sigOf(wasm, "wrap").params[0] as RhoAbiValueType & { kind: "struct" };
    {
      const ptr = ex.maybePoint(1);
      assert.equal(view().getUint32(ptr + 8, true), opt.tag, "Some is variant 0: the tag word is the plain type id");
      const innerPtr = view().getUint32(ptr + opt.offset, true);
      assert.deepEqual(readPoint(ex, view, bytes, point, innerPtr), { x: 1.5, y: 2.5, label: "maybe" });
      assert.equal(ex.__rho_live_objects(), 2, "the shell and the Point are live under the root (the label is a static constant)");
      ex.rho_abi_free(ptr);
      assert.equal(ex.__rho_live_objects(), 0, "one root free released the Some tree");
    }
    {
      const ptr = ex.maybePoint(-1);
      assert.equal(view().getUint32(ptr + 8, true), opt.tag | (1 << 16), "None is variant 1, packed into the tag word's high half");
      ex.rho_abi_free(ptr);
    }
    assert.equal(ex.__rho_live_objects(), 0);
  });

  it("a Result over an enum and a struct: Ok carries the Shape, Err carries the Point, one root free each", async () => {
    const { ex, view, bytes } = await load(SOURCE);
    const res = sigOf(wasm, "classify").result as RhoAbiValueType & { kind: "result" };
    const point = sigOf(wasm, "wrap").params[0] as RhoAbiValueType & { kind: "struct" };
    const shape = res.ok as RhoAbiValueType & { kind: "enum" };
    {
      const ptr = ex.classify(3);
      assert.equal(view().getUint32(ptr + 8, true), res.tag, "Ok is variant 0: the tag word is the plain type id");
      const shapePtr = view().getUint32(ptr + res.okOffset, true);
      assert.equal(view().getUint32(shapePtr + 8, true) >>> 16, 0, "the Ok payload is Shape.Circle (variant 0)");
      const slot = shape.variants[0]!.payloads[0]!;
      assert.equal(slot.offset, 16);
      assert.equal(view().getFloat64(shapePtr + slot.offset, true), 3.0, "the Circle radius rode through");
      ex.rho_abi_free(ptr);
      assert.equal(ex.__rho_live_objects(), 0, "the Ok tree freed with the root");
    }
    {
      const ptr = ex.classify(-1);
      assert.equal(view().getUint32(ptr + 8, true), res.tag | (1 << 16), "Err is variant 1, packed into the tag word's high half");
      const errPtr = view().getUint32(ptr + res.errOffset, true);
      assert.deepEqual(readPoint(ex, view, bytes, point, errPtr), { x: -1.0, y: -2.0, label: "miss" });
      ex.rho_abi_free(ptr);
      assert.equal(ex.__rho_live_objects(), 0, "the Err tree freed with the root");
    }
    assert.equal(ex.__rho_live_objects(), 0);
  });
});
