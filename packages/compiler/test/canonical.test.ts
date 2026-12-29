/**
 * The canonical-flat boundary, end to end through the
 * real pipeline: `[abi] canonical = "flat"` (the EmitOptions `canonical`
 * flag) puts a thunk door in front of every export whose signature carries
 * a flat-eligible composite — a flat scalar struct and a boxed enum's
 * scalar slots cross as multi-value wasm, the door validating variant
 * tags, narrow scalars' ranges and rich parameters' spans IN WASM (the
 * kind-13 "invalid boundary span" record) before the body runs. The
 * default ("off") is the heap form byte for byte: the pins that hold it
 * are the proof, and the byte-identity leg here re-checks it on flat-shaped
 * sources.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, check, instantiateRho, lowerModule, readRhoAbi, TRAP_RECORD_ADDR, TRAP_KIND_BOUNDARY_SPAN } from "../src/index.js";
import { injectCanonicalThunks } from "../src/canonical.js";
import type { IrModule } from "../src/ir.js";

const FLAT = { canonical: "flat" as const };

/**
 * The tag registry the disposal walk reads: every def whose typeId names a
 * registered layout (structs and enums, the cells, the handles, the closure
 * layouts) plus the unboxed-array shapes' tags. The mint in canonical.ts
 * must draw from this same registry — a tag any entry here holds is taken.
 */
function tagHolders(ir: IrModule): Map<number, string[]> {
  const holders = new Map<number, string[]>();
  const hold = (tag: number, who: string): void => {
    const names = holders.get(tag);
    if (names === undefined) holders.set(tag, [who]);
    else names.push(who);
  };
  for (const s of ir.structs) hold(s.typeId, s.name ?? "struct");
  for (const e of ir.enums) hold(e.typeId, e.name ?? "enum");
  for (const c of ir.cells ?? []) hold(c.typeId, `cell:${c.name ?? "?"}`);
  for (const h of ir.handles ?? []) hold(h.typeId, `handle:${h.name ?? "?"}`);
  for (const c of ir.closures ?? []) hold(c.typeId, "closure");
  for (const shape of ir.unboxedArrays ?? []) hold(shape.tag, "unboxed-array");
  return holders;
}

/** The trap record's reading shape (the six words' first four). */
interface TrapRecord {
  kind: number;
  index: number;
  length: number;
  offset: number;
}

/** Compile flat and hand back a raw instance plus the record reader. */
async function flatInstance(source: string, build: Record<string, unknown> = {}) {
  const result = compile(source, { build: { ...FLAT, ...build } });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null);
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const view = new DataView(memory.buffer);
  const record = (): TrapRecord => ({
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
    offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
  });
  const trapOf = (call: () => unknown): { trapped: false } | { trapped: true; rec: TrapRecord } => {
    try {
      call();
      return { trapped: false };
    } catch {
      return { trapped: true, rec: record() };
    }
  };
  return {
    instance,
    e: instance.exports as Record<string, (...args: unknown[]) => unknown>,
    memory,
    view,
    record,
    trapOf,
  };
}

const POINT_SOURCE = `pub struct Point { x: i32, y: i64 }
#[export]
pub fn make(x: i32, y: i64) -> Point {
  Point { x: x, y: y }
}
#[export]
pub fn swapx(p: Point) -> i64 {
  p.y + p.x as i64
}
fn main() -> i32 { 0 }`;

describe("canonical-flat: the wire form", () => {
  it("a flat struct crosses as one wasm value per field, both directions", async () => {
    const { e } = await flatInstance(POINT_SOURCE);
    // The result: the multi-value answer arrives as the JS array of slots.
    assert.deepEqual((e.make as (x: number, y: bigint) => unknown)(3, 40n), [3, 40n]);
    // The parameter: the flat slots construct the object the body reads.
    assert.equal((e.swapx as (x: number, y: bigint) => number)(3, 40n), 43n);
  });

  it("the default keeps the heap form: the same source compiles byte-identical with the flag off", () => {
    const heap = compile(POINT_SOURCE);
    const off = compile(POINT_SOURCE, { build: { canonical: "off" } });
    assert.equal(heap.ok && off.ok, true);
    assert.deepEqual(Buffer.from(off.wasm!).equals(Buffer.from(heap.wasm!)), true, "canonical: off is byte-identical");
    // And the flat build genuinely differs (the thunks, the policy row).
    const flat = compile(POINT_SOURCE, { build: FLAT });
    assert.equal(flat.ok, true);
    assert.equal(Buffer.from(flat.wasm!).equals(Buffer.from(heap.wasm!)), false);
  });

  it("the flat build records the canonical-flat policy; the heap build does not", () => {
    const flat = readRhoAbi(compile(POINT_SOURCE, { build: FLAT }).wasm!);
    const heap = readRhoAbi(compile(POINT_SOURCE).wasm!);
    assert.ok(flat!.capabilities.includes("canonical-flat"), "the flat build states the policy");
    assert.equal(heap!.capabilities.includes("canonical-flat"), false);
    // The export rows keep describing the SHAPES on both sides: the same
    // struct record with the same fields, the policy is what says the wire
    // is their flat expansion.
    const flatMake = flat!.exports.find((x) => x.name === "make");
    const heapMake = heap!.exports.find((x) => x.name === "make");
    assert.deepEqual(flatMake, heapMake);
  });

  it("a boxed enum's scalar slots cross as the tag plus one value per slot", async () => {
    const { e } = await flatInstance(`pub enum Big { A, B(i64, i64, i64) }
#[export]
pub fn area(r: Big) -> i64 {
  match r {
    Big.A => 0,
    Big.B(a, b, c) => a + b * 10 + c * 100,
  }
}
#[export]
pub fn pick(tag: i32) -> Big {
  match tag {
    0 => Big.A,
    _ => Big.B(1, 2, 3),
  }
}
fn main() -> i32 { 0 }`);
    // The parameter: tag 1 + three slot words.
    assert.equal((e.area as (...a: unknown[]) => bigint)(0, 0n, 0n, 0n), 0n);
    assert.equal((e.area as (...a: unknown[]) => bigint)(1, 2n, 3n, 4n), 432n);
    // The result: the tag word plus the widest layout's slots, read out of
    // the object the body built and released.
    // The widest arity always returns: a payload-less variant reads zero slots.
    assert.deepEqual((e.pick as (t: number) => unknown)(0), [0, 0n, 0n, 0n]);
    assert.deepEqual((e.pick as (t: number) => unknown)(1), [1, 1n, 2n, 3n]);
  });
});

describe("canonical-flat: the wasm-side checks (kind 13)", () => {
  it("a tag outside the declared set traps with the kind-13 record naming the count", async () => {
    const { e, trapOf } = await flatInstance(`pub enum Big { A, B(i64, i64, i64) }
#[export]
pub fn area(r: Big) -> i64 {
  match r {
    Big.A => 0,
    Big.B(a, b, c) => a + b * 10 + c * 100,
  }
}
fn main() -> i32 { 0 }`);
    const area = e.area as (...a: unknown[]) => bigint;
    const t = trapOf(() => area(5, 0n, 0n, 0n));
    assert.equal(t.trapped, true, "tag 5 is outside {0, 1}");
    assert.equal(t.trapped && t.rec.kind, TRAP_KIND_BOUNDARY_SPAN);
    assert.equal(t.trapped && t.rec.index, 5, "the offending tag word");
    assert.equal(t.trapped && t.rec.length, 2, "the declared variant count is the refused bound");
    assert.ok(t.trapped && t.rec.offset > 0, "the boundary declaration's offset names the site");
  });

  it("a narrow scalar outside its range traps with the range top as the bound", async () => {
    const { e, trapOf } = await flatInstance(`pub struct Chip { kind: byte, score: i32 }
#[export]
pub fn kind(c: Chip) -> i32 {
  c.kind as i32 * 1000 + c.score
}
fn main() -> i32 { 0 }`);
    const kindFn = e.kind as (a: number, b: number) => number;
    const t = trapOf(() => kindFn(300, 7));
    assert.equal(t.trapped, true, "300 is not a byte");
    assert.equal(t.trapped && t.rec.kind, TRAP_KIND_BOUNDARY_SPAN);
    assert.equal(t.trapped && t.rec.index, 300);
    assert.equal(t.trapped && t.rec.length, 255);
    // In range, the same export answers exactly.
    assert.equal((e.kind as (a: number, b: number) => number)(200, 7), 200007);
  });

  it("a signed range checks both ends", async () => {
    const { e, trapOf } = await flatInstance(`pub struct S { a: i16 }
#[export]
pub fn f(s: S) -> i32 {
  s.a as i32
}
fn main() -> i32 { 0 }`);
    assert.equal((e.f as (a: number) => number)(-32768), -32768);
    assert.equal((e.f as (a: number) => number)(32767), 32767);
    const f = e.f as (a: number) => number;
    const low = trapOf(() => f(-32769));
    assert.equal(low.trapped && low.rec.index, -32769);
    const high = trapOf(() => f(32768));
    assert.equal(high.trapped && high.rec.index, 32768);
    assert.equal(high.trapped && high.rec.length, 32767);
  });

  it("a char slot refuses surrogates with the same two checks the JS path makes", async () => {
    const { e, trapOf } = await flatInstance(`pub struct Tagged { c: char }
#[export]
pub fn code(t: Tagged) -> i32 {
  t.c as i32
}
fn main() -> i32 { 0 }`);
    assert.equal((e.code as (c: number) => number)(65), 65);
    const codeFn = e.code as (c: number) => number;
    const surrogate = trapOf(() => codeFn(0xd800));
    assert.equal(surrogate.trapped && surrogate.rec.kind, TRAP_KIND_BOUNDARY_SPAN);
    const tooBig = trapOf(() => codeFn(0x110000));
    assert.equal(tooBig.trapped && tooBig.rec.kind, TRAP_KIND_BOUNDARY_SPAN);
  });
});

describe("canonical-flat: the span door", () => {
  it("a rich parameter of a flat export is span-checked before the first byte moves", async () => {
    const { e, view, trapOf } = await flatInstance(`pub struct Point { x: i32, y: i64 }
#[export]
pub fn mix(p: Point, s: string) -> i32 {
  p.x + s.len() as i32
}
fn main() -> i32 { 0 }`);
    // A live string the host allocated through the boundary allocator.
    const alloc = e.rho_abi_alloc as (len: number, kind: number) => number;
    const p = alloc(5, 1);
    new Uint8Array(view.buffer).set([104, 101, 108, 108, 111], p + 24);
    view.setUint32(p + 12, 5, true);
    const mixFn = e.mix as (...a: unknown[]) => number;
    assert.equal(mixFn(7, 0n, p), 12, "a well-formed span crosses");
    // A wild pointer: the header span refuses with the start as the index
    // and the refused byte length (the header's 24 — the string header
    // carries the side-index slot at +20) as the bound.
    const wild = trapOf(() => mixFn(7, 0n, 0x7fffff00));
    assert.equal(wild.trapped, true);
    assert.equal(wild.trapped && wild.rec.kind, TRAP_KIND_BOUNDARY_SPAN);
    assert.equal(wild.trapped && wild.rec.index, 0x7fffff00);
    assert.equal(wild.trapped && wild.rec.length, 24);
    // A corrupt length on a live object: the payload span refuses with
    // ptr+24 as the start and the refused length as the bound.
    view.setUint32(p + 12, 0xffffff00, true);
    const corrupt = trapOf(() => mixFn(7, 0n, p));
    assert.equal(corrupt.trapped, true);
    assert.equal(corrupt.trapped && corrupt.rec.kind, TRAP_KIND_BOUNDARY_SPAN);
    assert.equal(corrupt.trapped && corrupt.rec.index, p + 24);
    assert.equal(corrupt.trapped && corrupt.rec.length, 0xffffff00);
    // Restored, the same instance answers exactly.
    view.setUint32(p + 12, 5, true);
    assert.equal(mixFn(7, 0n, p), 12);
  });
});

describe("canonical-flat: the eligibility law", () => {
  it("an exported type (a class handle) keeps the pointer form", async () => {
    // Point is #[export]-annotated: its instances pass by pointer as class
    // handles, so the wire stays the pointer and the door is not built.
    const result = compile(`#[export]
pub struct Point { x: i32 }
#[export]
pub fn reflect(p: Point) -> i32 {
  p.x
}
fn main() -> i32 { 0 }`, { build: FLAT });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null);
    const allocObj = instance.exports["rho_abi_alloc_obj"] as ((size: number, tag: number) => number) | undefined;
    assert.ok(allocObj !== undefined, "the composite boundary stays on the pointer wire");
    // The host builds the shell (size 16: header + one i32 field) and the
    // body answers the field: the pointer wire, not slots.
    const ptr = allocObj(16, 16);
    const memory = (instance.exports["memory"] as WebAssembly.Memory).buffer;
    new DataView(memory).setInt32(ptr + 12, 41, true);
    assert.equal((instance.exports["reflect"] as (p: number) => number)(ptr), 41);
  });

  it("a shape past the 16-slot budget keeps the pointer form", async () => {
    const fields = Array.from({ length: 17 }, (_, i) => `f${i}: i32`).join(", ");
    const sum = Array.from({ length: 17 }, (_, i) => `s.f${i}`).join(" + ");
    const { e, view } = await flatInstance(`pub struct Wide { ${fields} }
#[export]
pub fn total(s: Wide) -> i32 {
  ${sum}
}
fn main() -> i32 { 0 }`);
    // The pointer wire: the host builds the shell through alloc_obj and
    // the call takes ONE argument.
    const allocObj = e.rho_abi_alloc_obj as (size: number, tag: number) => number;
    const ptr = allocObj(16 + 17 * 4, 16);
    assert.ok(ptr > 0);
    let expect = 0;
    for (let i = 0; i < 17; i++) {
      view.setInt32(ptr + 12 + 4 * i, i + 1, true);
      expect += i + 1;
    }
    assert.equal((e.total as (p: number) => number)(ptr), expect, "the pointer wire crosses");
  });
});

describe("canonical-flat: the tag mint", () => {
  it("a minted wire carrier takes a tag no registered layout already holds", () => {
    // The flat Point source: the synthesis mints the return group beside
    // the ordinary defs, and the mint once re-issued Point's own tag (the
    // watermark seeded at the largest TAKEN tag and handed it out first —
    // Point=16 and the minted make::ret=16), a duplicate the disposal
    // walk's table then had to defend against. The mint draws from the
    // registry the walk reads and hands out the next FREE tag instead.
    const checked = check(POINT_SOURCE);
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    const ir = lowerModule(checked);
    const before = tagHolders(ir);
    const maxBefore = Math.max(...before.keys());
    const count = injectCanonicalThunks(ir, "flat", new Map());
    assert.equal(count, 2, "both flat exports take doors (make's result, swapx's param)");
    const after = tagHolders(ir);
    for (const [tag, names] of after) {
      assert.equal(names.length, 1, `tag ${tag} is held by ${names.join(", ")}`);
    }
    // The minted group rode the registry past the pre-existing defs: one
    // mint (make's flat result), at the first free tag.
    assert.equal(after.size, before.size + 1, "one layout joined the registry");
    assert.ok(after.has(maxBefore + 1), `the minted carrier took tag ${maxBefore + 1}`);
  });

  it("two exports minting carriers take distinct, ascending tags", () => {
    const src = `pub struct Point { x: i32, y: i64 }
#[export]
pub fn make(x: i32, y: i64) -> Point {
  Point { x: x, y: y }
}
#[export]
pub fn alt(x: i32, y: i64) -> Point {
  Point { x: x, y: y }
}
fn main() -> i32 { 0 }`;
    const checked = check(src);
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    const ir = lowerModule(checked);
    const maxBefore = Math.max(...tagHolders(ir).keys());
    injectCanonicalThunks(ir, "flat", new Map());
    const after = tagHolders(ir);
    for (const [tag, names] of after) {
      assert.equal(names.length, 1, `tag ${tag} is held by ${names.join(", ")}`);
    }
    // Dense and ascending from the registry's high-water mark: the mint is
    // a pure function of the source, so the same module compiles to the
    // same tags everywhere.
    assert.deepEqual(
      [...after.keys()].filter((t) => t > maxBefore).sort((a, b) => a - b),
      [maxBefore + 1, maxBefore + 2],
      "the two carriers minted the next free tags in export order",
    );
  });
});
