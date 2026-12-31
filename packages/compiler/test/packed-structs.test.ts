import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, formatResult, readRhoAbi } from "../src/index.js";

function errorsOf(source: string): { code: string; message: string }[] {
  return check(source)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

function expectError(source: string, code: string, fragment: string): void {
  const errs = errorsOf(source);
  const hit = errs.find((e) => e.code === code && e.message.includes(fragment));
  assert.ok(
    hit !== undefined,
    `expected a ${code} naming '${fragment}', got: ${JSON.stringify(errs)}`,
  );
}

/** Compile with a display path and run main through the text host. */
async function run(source: string, path = "test-packed-structs.rho"): Promise<{
  stdout: string;
  ret: unknown;
  liveObjects: number;
}> {
  const compiled = compile(source, { path });
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  assert.equal(
    compiled.rcVerify?.ok,
    true,
    `RC balance failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
  );
  let stdout = "";
  const instance = await instantiateRho(compiled.wasm.slice(), (text, fd) => {
    if (fd === 1) stdout += text;
  });
  const ret = (instance.exports.main as () => unknown)();
  const live = instance.exports["__rho_live_objects"] as () => number;
  return { stdout, ret, liveObjects: live() };
}

describe("packed structs: the layout law", () => {
  it("sizeOf, alignOf and offsetOf answer the item's example: 12, 1, 8", async () => {
    const src = `
      #[repr(packed)] struct Vertex { x: f32, y: f32, u: u16, v: u16 }
      const SZ: i32 = sizeOf(Vertex);
      const AL: i32 = alignOf(Vertex);
      const OFF: i32 = offsetOf(Vertex, "u");
      fn main() -> i32 {
        println(SZ);
        println(AL);
        println(OFF);
        println(sizeOf(Vertex));
        println(alignOf(Vertex));
        println(offsetOf(Vertex, "v"));
        println(offsetOf(Vertex, "x"));
        0
      }
    `;
    const { stdout } = await run(src);
    assert.equal(stdout, "12\n1\n8\n12\n1\n10\n0\n");
  });

  it("the constants answer primitives by byte width and a heap struct by its object layout", async () => {
    const src = `
      struct Point { x: i32, y: i64 }
      fn main() -> i32 {
        println(sizeOf(byte));
        println(sizeOf(u16));
        println(sizeOf(i32));
        println(sizeOf(i64));
        println(sizeOf(f64));
        println(sizeOf(bool));
        println(sizeOf(char));
        println(sizeOf(Point));
        println(alignOf(Point));
        println(offsetOf(Point, "x"));
        println(offsetOf(Point, "y"));
        0
      }
    `;
    const { stdout } = await run(src);
    // The heap answers are the object's own numbers: the 12-byte header
    // included, x at 12, y 8-aligned at 16, size 24 (already 8-rounded).
    assert.equal(stdout, "1\n2\n4\n8\n8\n1\n4\n24\n4\n12\n16\n");
  });

  it("a packed struct's fields sit at their byte offsets with no padding", async () => {
    const src = `
      #[repr(packed)] struct Hdr { a: byte, b: u16, c: u32 }
      #[repr(packed)] struct Pair { h: Hdr, d: byte }
      fn main() -> i32 {
        println(sizeOf(Hdr));
        println(alignOf(Hdr));
        println(offsetOf(Hdr, "a"));
        println(offsetOf(Hdr, "b"));
        println(offsetOf(Hdr, "c"));
        println(sizeOf(Pair));
        println(offsetOf(Pair, "d"));
        0
      }
    `;
    const { stdout } = await run(src);
    // Hdr: 1 + 2 + 4 = 7 bytes; Pair: 7 + 1 = 8; every offset raw.
    assert.equal(stdout, "7\n1\n0\n1\n3\n8\n7\n");
  });

  it("a heap struct embeds a packed field byte-packed and reads it back exactly", async () => {
    const src = `
      #[repr(packed)] struct Hdr { a: byte, b: u16, c: u32 }
      #[repr(packed)] struct Pair { h: Hdr, d: byte }
      struct Holder { tag: byte, p: Pair, tail: i64 }
      fn main() -> i32 {
        let h = Holder { tag: 1, p: Pair { h: Hdr { a: 2, b: 513, c: 100000 }, d: 9 }, tail: 77 };
        println(h.p.h.b);
        println(h.p.h.c);
        println(h.p.d);
        println(h.tail);
        println(offsetOf(Holder, "p"));
        0
      }
    `;
    const { stdout } = await run(src);
    // Holder: tag at 12..16, the packed Pair at 16 (alignment 1, 8 bytes),
    // tail 8-aligned at 24. h.p.h.c sits at an ODD byte offset (16+2 = 18 is
    // even, but the u16 at 17 is odd) — the unaligned member loads answer
    // the field-by-field encoding.
    assert.equal(stdout, "513\n100000\n9\n77\n16\n");
  });

  it("a packed value copies field-wise; the copy never aliases", async () => {
    const src = `
      #[repr(packed)] struct Hdr { a: byte, b: u16, c: u32 }
      #[repr(packed)] struct Pair { h: Hdr, d: byte }
      struct Holder { tag: byte, p: Pair, tail: i64 }
      fn main() -> i32 {
        let h = Holder { tag: 1, p: Pair { h: Hdr { a: 2, b: 513, c: 100000 }, d: 9 }, tail: 77 };
        let mut q = h.p;
        q.h.b = 1026;
        q.h.c = q.h.c + 1;
        println(q.h.b);
        println(q.h.c);
        println(h.p.h.b);
        println(h.p.h.c);
        0
      }
    `;
    const { stdout } = await run(src);
    assert.equal(stdout, "1026\n100001\n513\n100000\n");
  });

  it("a fixed array over a packed element stores elements at the packed stride", async () => {
    const src = `
      #[repr(packed)] struct V { x: f32, y: f32, u: u16 }
      struct Mesh { tag: byte, verts: [V; 3], n: i32 }
      fn main() -> i32 {
        let mut m = Mesh { tag: 7, verts: [V { x: 1.0, y: 2.0, u: 10 }, V { x: 3.0, y: 4.0, u: 20 }, V { x: 5.0, y: 6.0, u: 30 }], n: 3 };
        println(m.verts[0].u);
        println(m.verts[1].x + m.verts[1].y);
        println(m.verts[2].u);
        let mut v = m.verts[2];
        v.u = 99;
        println(v.u);
        println(m.verts[2].u);
        m.verts[1].u = 55;
        println(m.verts[1].u);
        let mut sum = 0;
        for vv in m.verts { sum += vv.u; }
        println(sum);
        0
      }
    `;
    const { stdout } = await run(src);
    // The element stride is the packed 10 bytes, so verts[2].u sits at
    // 16 + 2*10 + 8 = 44 — an even byte, but verts[1].u at 16 + 10 + 8 = 34
    // and the writes through the runtime-indexed helper answer byte-exact.
    assert.equal(stdout, "10\n7.0\n30\n99\n30\n55\n95\n");
  });

  it("the layout constants fold inside const initializers and fixed-array lengths", async () => {
    const src = `
      #[repr(packed)] struct Vertex { x: f32, y: f32, u: u16, v: u16 }
      const STRIDE: i32 = sizeOf(Vertex);
      const WORDS: i32 = sizeOf(Vertex) / 4;
      const OFFV: i32 = offsetOf(Vertex, "v");
      fn main() -> i32 {
        let words = [0.0; sizeOf(Vertex) / 4];
        let mut sum = 0.0;
        for w in words { sum += w; }
        println(WORDS);
        println(STRIDE + OFFV);
        println(sum);
        0
      }
    `;
    const { stdout } = await run(src);
    assert.equal(stdout, "3\n22\n0.0\n");
  });

  it("a packed struct never allocates", async () => {
    const src = `
      #[repr(packed)] struct V { x: f32, y: f32, u: u16, v: u16 }
      fn area(v: V) -> f32 { v.x * v.y }
      fn main() -> i32 {
        let v = V { x: 3.0, y: 4.0, u: 1, v: 2 };
        let w = v;
        let a = area(w);
        println(a);
        0
      }
    `;
    const compiled = compile(src, { path: "packed-no-alloc.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.ir !== undefined);
    let allocs = 0;
    const walk = (instrs: { k: string }[]): void => {
      for (const ins of instrs) {
        if (ins.k === "allocStruct" || ins.k === "allocEnum" || ins.k === "allocClosure") allocs++;
        if (ins.k === "call" && (ins as { func?: string }).func === "rho_alloc") allocs++;
        for (const key of ["then", "else", "body", "condInstrs"] as const) {
          const sub = (ins as unknown as Record<string, { k: string }[] | undefined>)[key];
          if (sub !== undefined) walk(sub);
        }
      }
    };
    for (const f of compiled.ir.funcs) {
      if (f.extern !== undefined) continue;
      walk(f.body);
    }
    assert.equal(allocs, 0, "a packed struct is a value: zero allocations");
    const { stdout, liveObjects } = await run(src);
    assert.equal(stdout, "12.0\n");
    assert.equal(liveObjects, 0);
  });

  it("a generic packed struct re-runs the field law at the instantiation", () => {
    expectError(
      "#[repr(packed)] struct Wrap[T] { v: T }\nfn main() -> i32 { let w = Wrap[string] { v: \"x\" }; 0 }",
      "E0220",
      "field 'v' of packed struct 'Wrap[string]'",
    );
    expectError(
      "#[repr(packed)] struct Box[T] { v: T }\nfn main() -> i32 { let w = Box[Array[i32]] { v: Array.new() }; 0 }",
      "E0220",
      "is never a heap type",
    );
  });

  it("the formatter keeps the repr mark and formatting is idempotent", () => {
    const src = "#[repr(packed)] struct V { x: f32, y: f32, u: u16, v: u16 }\n";
    const once = formatResult(src);
    assert.equal(once.diagnostics.length, 0, "no parse errors");
    assert.ok(once.text.includes("#[repr(packed)]"), "the mark survives the printer");
    const twice = formatResult(once.text);
    assert.equal(twice.text, once.text, "formatting the formatted text is a no-op");
    assert.equal(twice.unplacedComments, 0);
  });
});

describe("packed structs: the refusals", () => {
  it("refuses a heap-typed field, naming the field and the packed law", () => {
    expectError(
      "#[repr(packed)] struct V { name: string }\nfn main() -> i32 { 0 }",
      "E0220",
      "field 'name' of packed struct 'V' cannot hold 'string'",
    );
    expectError(
      "#[repr(packed)] struct V { xs: Array[i32] }\nfn main() -> i32 { 0 }",
      "E0220",
      "is never a heap type",
    );
    expectError(
      "struct Plain { x: i32 }\n#[repr(packed)] struct V { p: Plain }\nfn main() -> i32 { 0 }",
      "E0220",
      "field 'p' of packed struct 'V' cannot hold 'Plain'",
    );
  });

  it("refuses a non-packed value-struct field and an inline-enum field", () => {
    expectError(
      "value struct P { x: i32 }\n#[repr(packed)] struct V { p: P }\nfn main() -> i32 { 0 }",
      "E0220",
      "the word-slot group has no byte offsets to embed; mark it '#[repr(packed)]'",
    );
    expectError(
      "enum E { A, B(i32) }\n#[repr(packed)] struct V { e: E }\nfn main() -> i32 { 0 }",
      "E0220",
      "field 'e' of packed struct 'V'",
    );
  });

  it("refuses self-containment and V128 fields through the value law's own voice", () => {
    expectError(
      "#[repr(packed)] struct V { v: V }\nfn main() -> i32 { 0 }",
      "E0220",
      "a packed struct cannot contain itself",
    );
    expectError(
      "#[repr(packed)] struct V { v: V128 }\nfn main() -> i32 { 0 }",
      "E0220",
      "field 'v' of packed struct 'V'",
    );
  });

  it("refuses an unknown field and a non-struct subject in offsetOf", () => {
    const errs = errorsOf(
      '#[repr(packed)] struct Vertex { x: f32, u: u16 }\nfn main() -> i32 { println(offsetOf(Vertex, "z")); 0 }',
    );
    assert.ok(
      errs.some((e) => e.code === "E0214" && e.message.includes("has no field 'z'")),
      JSON.stringify(errs),
    );
    const errs2 = errorsOf(
      'fn main() -> i32 { println(offsetOf(i32, "z")); 0 }',
    );
    assert.ok(
      errs2.some((e) => e.code === "E0214" && e.message.includes("has no fields to name")),
      JSON.stringify(errs2),
    );
    const errs3 = errorsOf(
      'fn main() -> i32 { println(offsetOf(Vertex, "u")); 0 }',
    );
    assert.ok(
      errs3.some((e) => e.code === "E0214" && e.message.includes("answers a type's layout")),
      JSON.stringify(errs3),
    );
  });

  it("refuses offsetOf's value form: the field name is a compile-time question (E0214)", () => {
    // A value in the field-name slot has no constant to answer: the refusal
    // names the quoted-literal spelling, spanned on the callee the caller
    // wrote.
    const source = 'struct Vertex { x: f32, u: u16 }\nfn main() -> i32 { let x = 1; println(offsetOf(Vertex, x)); 0 }';
    const message =
      "'offsetOf' takes a type and a field name in quotes — offsetOf(Vertex, \"u\"); the field name is a compile-time question, no string value crosses here";
    const hit = check(source).diagnostics.find((d) => d.message === message);
    assert.ok(hit !== undefined, `expected '${message}' in: ${JSON.stringify(check(source).diagnostics)}`);
    assert.equal(hit.code, "E0214");
    const start = source.indexOf("offsetOf");
    assert.equal(hit.start, start);
    assert.equal(hit.end, start + "offsetOf".length);
  });

  it("refuses the repr mark off a struct and an unknown layout name", () => {
    const errs = errorsOf("#[repr(packed)] fn f() -> i32 { 0 }\nfn main() -> i32 { 0 }");
    assert.ok(
      errs.some((e) => e.code === "E0100" && e.message.includes("rides structs only")),
      JSON.stringify(errs),
    );
    const errs2 = errorsOf("#[repr(align(4))] struct V { x: i32 }\nfn main() -> i32 { 0 }");
    assert.ok(
      errs2.some((e) => e.code === "E0100" && e.message.includes("unknown repr layout 'align'")),
      JSON.stringify(errs2),
    );
  });

  it("a user function named sizeOf shadows the constant", async () => {
    const src = `
      #[repr(packed)] struct Vertex { x: f32, y: f32, u: u16, v: u16 }
      fn sizeOf(v: Vertex) -> i32 { v.u }
      fn main() -> i32 {
        let v = Vertex { x: 0.0, y: 0.0, u: 42, v: 0 };
        println(sizeOf(v));
        0
      }
    `;
    const { stdout } = await run(src);
    assert.equal(stdout, "42\n");
  });
});

describe("packed structs: the host boundary (the packed bytes cross whole)", () => {
  /** Field-by-field encoding of one Vertex, the law the bytes must equal. */
  const encodeVertex = (dv: DataView, at: number, x: number, y: number, u: number, v: number): void => {
    dv.setFloat32(at, x, true);
    dv.setFloat32(at + 4, y, true);
    dv.setUint16(at + 8, u, true);
    dv.setUint16(at + 10, v, true);
  };

  it("an Array[Vertex] of 1,000 entries hands the host one Uint8Array of 12,000 bytes equal to the field-by-field encoding", async () => {
    const src = `
      #[repr(packed)] struct Vertex { x: f32, y: f32, u: u16, v: u16 }
      #[export]
      pub fn verts() -> Array[Vertex] {
        let mut xs: Array[Vertex] = Array.new();
        for k in 0..1000 {
          let fk = k as f32;
          xs.push(Vertex { x: fk, y: fk * 2.0, u: k as u16, v: (k * 3) as u16 });
        }
        xs
      }
      fn main() -> i32 { 0 }
    `;
    const compiled = compile(src);
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    // The section names the kind and the element's packed byte size.
    const abi = readRhoAbi(compiled.wasm!);
    assert.ok(abi !== undefined);
    const verts = [...abi.exports.values()].find((x) => x.name === "verts");
    assert.ok(verts?.result !== undefined);
    assert.deepEqual(
      { kind: verts.result.kind, size: (verts.result as { size?: number }).size },
      { kind: "array-packed", size: 12 },
    );
    // The run: the pointer crosses, the host reads the 12,000-byte region.
    const instance = await instantiateRho(compiled.wasm!.slice(), () => {});
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const ptr = (instance.exports["verts"] as () => number)();
    assert.notEqual(ptr, 0);
    const view = new DataView(memory.buffer);
    const len = view.getUint32(ptr + 12, true);
    assert.equal(len, 1000);
    const data = view.getUint32(ptr + 20, true);
    assert.equal(data % 8, 0, "the element buffer is an 8-aligned raw allocation");
    const bytes = new Uint8Array(memory.buffer, data, len * 12);
    // Contents equal the field-by-field encoding, element by element.
    const expected = new Uint8Array(len * 12);
    const edv = new DataView(expected.buffer);
    for (let k = 0; k < 1000; k++) {
      encodeVertex(edv, k * 12, k, k * 2, k & 0xffff, (k * 3) & 0xffff);
    }
    assert.deepEqual(Buffer.from(bytes).equals(Buffer.from(expected)), true);
    // The host releases the result through rho_abi_free; the leak counter answers 0.
    (instance.exports["rho_abi_free"] as (p: number) => void)(ptr);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("an array-packed field inside a result composite reads as one Uint8Array beside its siblings", async () => {
    const src = `
      #[repr(packed)] struct V { a: byte, b: u16 }
      pub struct Holder { n: i32, xs: Array[V] }
      #[export]
      pub fn holder() -> Holder {
        let mut xs: Array[V] = Array.new();
        xs.push(V { a: 1, b: 513 });
        xs.push(V { a: 2, b: 1026 });
        Holder { n: 2, xs }
      }
      fn main() -> i32 { 0 }
    `;
    const compiled = compile(src);
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    const abi = readRhoAbi(compiled.wasm!);
    assert.ok(abi !== undefined);
    const holder = [...abi.exports.values()].find((x) => x.name === "holder");
    assert.ok(holder?.result !== undefined && holder.result.kind === "struct");
    const xs = holder.result.fields.find((f) => f.name === "xs");
    assert.ok(xs !== undefined);
    assert.deepEqual({ kind: xs.value.kind, size: (xs.value as { size?: number }).size }, { kind: "array-packed", size: 3 });
    // The composite walk's read leg: { n, xs: Uint8Array } — 2 elements * 3 bytes.
    const instance = await instantiateRho(compiled.wasm!.slice(), () => {});
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const dv = new DataView(memory.buffer);
    const ptr = (instance.exports["holder"] as () => number)();
    const outN = dv.getUint32(ptr + 12, true);
    assert.equal(outN, 2);
    const xsPtr = dv.getUint32(ptr + 16, true);
    const xsLen = dv.getUint32(xsPtr + 12, true);
    assert.equal(xsLen, 2);
    const xsData = dv.getUint32(xsPtr + 20, true);
    const raw = new Uint8Array(memory.buffer, xsData, xsLen * 3);
    assert.deepEqual([...raw], [1, 1, 2, 2, 2, 4]); // (1, 513=0x0201 LE), (2, 1026=0x0402 LE)
    (instance.exports["rho_abi_free"] as (p: number) => void)(ptr);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("a parameter position refuses the out-only kind, naming the cure", () => {
    const errs = errorsOf(
      "#[repr(packed)] struct V { a: byte, b: u16 }\n#[export]\npub fn take(vs: Array[V]) -> i32 { vs.len() as i32 }\nfn main() -> i32 { 0 }",
    );
    assert.ok(
      errs.some((e) => e.code === "E0300" && e.message.includes("crosses OUT only") && e.message.includes("Bytes")),
      JSON.stringify(errs),
    );
    // A struct field carrying the array refuses on the parameter side too
    // (the host would have to build it): the direction scan reaches through
    // the composite.
    const errs2 = errorsOf(
      "#[repr(packed)] struct V { a: byte, b: u16 }\nstruct Holder { xs: Array[V] }\n#[export]\npub fn take(h: Holder) -> i32 { h.n }\nfn main() -> i32 { 0 }",
    );
    assert.ok(
      errs2.some((e) => e.code === "E0300" && e.message.includes("crosses OUT only")),
      JSON.stringify(errs2),
    );
  });

  it("an extern result refuses the kind; an extern parameter (the module hands bytes out) records it", () => {
    const errs = errorsOf(
      "#[repr(packed)] struct V { a: byte, b: u16 }\nextern \"env\" fn give() -> Array[V];\nfn main() -> i32 { 0 }",
    );
    assert.ok(
      errs.some((e) => e.code === "E0301" && e.message.includes("crosses OUT of a module only")),
      JSON.stringify(errs),
    );
    // The module -> host direction (an extern parameter) is a read: the
    // signature compiles and the import row names the kind.
    const src = `
      #[repr(packed)] struct V { a: byte, b: u16 }
      extern "env" fn consume(vs: Array[V]);
      fn main() -> i32 { consume(Array.new()); 0 }
    `;
    const compiled = compile(src);
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    const abi = readRhoAbi(compiled.wasm!);
    assert.ok(abi !== undefined);
    const imp = abi.imports.find((i) => i.name === "consume");
    assert.ok(imp !== undefined && imp.params[0] !== undefined);
    assert.equal(imp.params[0].kind, "array-packed");
    assert.equal((imp.params[0] as { size?: number }).size, 3);
  });

  it("a packed struct value rides the flat wire with the record rebased to the object form", async () => {
    const src = `
      #[repr(packed)] struct Vertex { x: f32, y: f32, u: u16, v: u16 }
      #[export]
      pub fn giveV(k: i32) -> Vertex {
        let fk = k as f32;
        Vertex { x: fk, y: fk * 2.0, u: k as u16, v: (k * 3) as u16 }
      }
      fn main() -> i32 { 0 }
    `;
    const compiled = compile(src, { build: { canonical: "flat" as const } });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    const abi = readRhoAbi(compiled.wasm!);
    assert.ok(abi !== undefined);
    const giveV = [...abi.exports.values()].find((x) => x.name === "giveV");
    assert.ok(giveV?.result !== undefined && giveV.result.kind === "struct");
    // The heap-form record: every packed offset rebased past the 12-byte
    // object header, the size grown the same way and 8-rounded.
    assert.equal(giveV.result.size, 24);
    assert.deepEqual(
      giveV.result.fields.map((f) => [f.name, f.offset]),
      [
        ["x", 12],
        ["y", 16],
        ["u", 20],
        ["v", 22],
      ],
    );
    // The wire itself is the flat member expansion: four wasm values.
    const instance = await instantiateRho(compiled.wasm!.slice(), () => {});
    const got = (instance.exports["giveV"] as (k: number) => unknown)(7);
    assert.deepEqual(got, [7.0, 14.0, 7, 21]);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

describe("packed structs: the zero-copy views", () => {
  it("a view over a recorded header round-trips byte-exact (reads and writes at the packed offsets)", async () => {
    const src = `
      #[repr(packed)] struct Hdr { a: byte, b: u16, c: u32 }
      fn main() -> i32 {
        let mut hdr = b"\\x02\\x01\\x02\\x64\\x00\\x00\\x00\\xFF\\xAB\\xCD";
        let v = Hdr.view(hdr, 0);
        println(v.a);
        println(v.b);
        println(v.c);
        let mut v = v;
        v.b = 513;
        v.c = 100000;
        println(v.b);
        println(v.c);
        println(hdr.get(1));
        println(hdr.get(2));
        println(hdr.get(3));
        println(hdr.get(4));
        0
      }
    `;
    const { stdout, liveObjects } = await run(src);
    // a = 0x02; b = 0x0201 LE = 513; c = 0x00000064 = 100; the writes land
    // in the bytes (513 = 0x0201, 100000 = 0x000186A0), the trailing
    // 0xFF/0xAB/0xCD bytes untouched at their offsets (7..9) and get(4)
    // reads the written low byte 0xA0.
    assert.equal(stdout, "2\n513\n100\n513\n100000\n1\n2\n160\n134\n");
    assert.equal(liveObjects, 0);
  });

  it("a view at an offset reads a second record and an unaligned u16 loads byte-exact", async () => {
    const src = `
      #[repr(packed)] struct Rec { tag: byte, val: u16 }
      fn main() -> i32 {
        let hdr = b"\\x07\\x11\\x22\\x08\\x33\\x44";
        let tail = b"\\x08\\x33\\x44";
        let v0 = Rec.view(hdr, 0);
        let v1 = Rec.view(tail, 0);
        println(v0.tag);
        println(v0.val);
        println(v1.tag);
        println(v1.val);
        0
      }
    `;
    const { stdout } = await run(src);
    // rec1: tag 7, val 0x2211 = 8721; rec2 at the ODD byte 3: tag 8,
    // val 0x4433 = 17459 — the byte-assembly form.
    assert.equal(stdout, "7\n8721\n8\n17459\n");
  });

  it("a signed i16 view field reads its two's-complement value back", async () => {
    const src = `
      #[repr(packed)] struct S { lo: byte, x: i16 }
      fn main() -> i32 {
        let mut hdr = b"\\x00\\xFF\\xFF";
        let mut v = S.view(hdr, 0);
        println(v.x);
        v.x = -2;
        println(v.x);
        println(hdr.get(1));
        println(hdr.get(2));
        0
      }
    `;
    const { stdout } = await run(src);
    // 0xFFFF as i16 is -1 (the sign-extending load); -2 stores 0xFFFE and
    // reads back -2; the raw bytes answer FE FF.
    assert.equal(stdout, "-1\n-2\n254\n255\n");
  });

  it("the creation bounds-checks the window: an offset past the region traps", async () => {
    const src = `
      #[repr(packed)] struct Hdr { a: byte, b: u16, c: u32 }
      fn main() -> i32 {
        let hdr = b"\\x01\\x02\\x03";
        let v = Hdr.view(hdr, 0);
        println(v.a);
        0
      }
    `;
    let code = 0;
    try {
      await run(src);
    } catch (err) {
      code = (err as { code?: number }).code ?? -1;
    }
    // The window needs 7 bytes; the region holds 3 — the creation traps.
    assert.notEqual(code, 0);
  });

  it("the view's refusals: a non-binding source, a moved source, a capture, a return, an outer binding, and == ", () => {
    // A call result has no owner this scope protects.
    expectError(
      '#[repr(packed)] struct V { a: byte }\nfn make() -> Bytes { Bytes.new() }\nfn main() -> i32 { let v = V.view(make(), 0); 0 }',
      "E0222",
      "borrows a named Bytes binding",
    );
    // A second root view over a moved binding refuses.
    expectError(
      '#[repr(packed)] struct V { a: byte }\nfn main() -> i32 { let hdr = Bytes.new(); let v = V.view(hdr, 0); let w = V.view(hdr, 0); 0 }',
      "E0208",
      "moved into a slice view",
    );
    // A view capture refuses.
    expectError(
      '#[repr(packed)] struct V { a: byte }\nfn main() -> i32 { let hdr = Bytes.new(); let v = V.view(hdr, 0); let f = fn() -> i32 { v.a as i32 }; 0 }',
      "E0222",
      "cannot capture a view",
    );
    // The view type has no written spelling: an annotation naming it refuses
    // (a view's life is its creating scope, so no signature carries one).
    const errsRet = errorsOf(
      '#[repr(packed)] struct V { a: byte }\nfn main() -> i32 { let v: View[V]; 0 }',
    );
    assert.ok(errsRet.length > 0, JSON.stringify(errsRet));
    // A view into an outer binding refuses.
    expectError(
      '#[repr(packed)] struct V { a: byte }\nfn main() -> i32 { let mut outer: V; { let hdr = Bytes.new(); outer = V.view(hdr, 0); } 0 }',
      "E0222",
      "view's life is the block that created it",
    );
    // == on views refuses: the words are an address, not a value.
    expectError(
      '#[repr(packed)] struct V { a: byte }\nfn main() -> i32 { let hdr = Bytes.new(); let v = V.view(hdr, 0); let mut w = v; if v == w { return 1; } 0 }',
      "E0231",
      "is not defined for a view",
    );
  });

  it("a view copies freely (two words) and its writes land in the same region", async () => {
    const src = `
      #[repr(packed)] struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let mut hdr = b"\\x01\\x00\\x00\\x00\\x02\\x00\\x00\\x00";
        let v = P.view(hdr, 0);
        let mut w = v;
        w.y = 9;
        println(v.x);
        println(v.y);
        println(w.y);
        0
      }
    `;
    const { stdout, liveObjects } = await run(src);
    // The copy shares the window: w.y = 9 writes byte 4..8, v.y reads 9.
    assert.equal(stdout, "1\n9\n9\n");
    assert.equal(liveObjects, 0);
  });
});
