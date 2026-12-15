/**
 * The composite boundary's raw contract (rho_abi v5), exercised through the
 * real pipeline: compile a module whose `pub fn`s carry structs, enums,
 * `Option` and `Result`, read the shape records out of the module's own
 * section, drive the `rho_abi_alloc_obj` / (offsets) / `rho_abi_free`
 * protocol by hand (exactly the steps the generated glue performs), and pin
 * every mapping cell — a struct built field by field (a string field is an
 * object of its own), an enum's variant tags and payload slots, the Option
 * and Result tag laws (Some/Ok 0, None/Err 1, the payload slot at +16), a
 * result tree released with one root free, and no live object left behind.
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
}

const SOURCE = [
  "struct Point {",
  "  x: f64,",
  "  y: f64,",
  "  label: string,",
  "}",
  "enum Shape {",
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
  "    Shape::Circle(r) => 3.0 * r * r,",
  "    _ => 0.0,",
  "  }",
  "}",
  "pub fn echo(s: Shape) -> Shape { s }",
  "pub fn find(v: i32) -> Option[i32] {",
  "  if v > 0 { Some(v) } else { None }",
  "}",
  "pub fn divide(a: i32, b: i32) -> Result[i32, string] {",
  '  if b == 0 { Result::Err("div by zero") } else { Result::Ok(a / b) }',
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
  bytes().set(payload, ptr + 20);
  void view;
  return ptr;
}

function readStringAt(ex: CompositeExports, view: () => DataView, bytes: () => Uint8Array, ptr: number): string {
  const len = view().getUint32(ptr + 12, true);
  return new TextDecoder().decode(bytes().subarray(ptr + 20, ptr + 20 + len));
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
  view().setUint32(obj + 12, index, true);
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
    assert.deepEqual(option, { kind: "option", size: option.size, tag: option.tag, inner: { kind: "scalar", name: "i32" } });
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
      assert.equal(view().getUint32(obj + 12, true), 2, "Bare is variant tag 2 (declaration order)");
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
    const index = view().getUint32(out + 12, true);
    assert.equal(shape.variants[index]!.name, "Pigment");
    const slots = shape.variants[index]!.payloads;
    assert.equal(readStringAt(ex, view, bytes, view().getUint32(out + slots[0]!.offset, true)), "blue");
    assert.equal(view().getInt32(out + slots[1]!.offset, true), 7);
    ex.rho_abi_free(out);
    assert.equal(ex.__rho_live_objects(), 0);
  });

  it("Option reads by tag: Some carries the payload at +16, None reads 0-owned", async () => {
    const { ex, view } = await load(SOURCE);
    const option = sigOf(wasm, "find").result as RhoAbiValueType & { kind: "option" };
    {
      const ptr = ex.find(9);
      assert.equal(view().getUint32(ptr + 12, true), 0, "Some is variant tag 0");
      assert.equal(view().getInt32(ptr + 16, true), 9, "the payload slot sits at +16");
      assert.equal(option.inner.kind, "scalar");
      ex.rho_abi_free(ptr);
    }
    {
      const ptr = ex.find(-1);
      assert.equal(view().getUint32(ptr + 12, true), 1, "None is variant tag 1");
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
      assert.equal(view().getUint32(ptr + 12, true), 0, "Ok is variant tag 0");
      assert.equal(view().getInt32(ptr + 16, true), 4);
      ex.rho_abi_free(ptr);
    }
    {
      const ptr = ex.divide(1, 0);
      assert.equal(view().getUint32(ptr + 12, true), 1, "Err is variant tag 1");
      const msgPtr = view().getUint32(ptr + 16, true);
      assert.equal(readStringAt(ex, view, bytes, msgPtr), "div by zero");
      ex.rho_abi_free(ptr);
    }
    assert.equal(ex.__rho_live_objects(), 0, "both arms released cleanly");
  });
});
