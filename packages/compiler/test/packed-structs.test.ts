import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, formatResult } from "../src/index.js";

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
      "E0214",
      "field 'v' of packed struct 'Wrap[string]'",
    );
    expectError(
      "#[repr(packed)] struct Box[T] { v: T }\nfn main() -> i32 { let w = Box[Array[i32]] { v: Array.new() }; 0 }",
      "E0214",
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
      "E0214",
      "field 'name' of packed struct 'V' cannot hold 'string'",
    );
    expectError(
      "#[repr(packed)] struct V { xs: Array[i32] }\nfn main() -> i32 { 0 }",
      "E0214",
      "is never a heap type",
    );
    expectError(
      "struct Plain { x: i32 }\n#[repr(packed)] struct V { p: Plain }\nfn main() -> i32 { 0 }",
      "E0214",
      "field 'p' of packed struct 'V' cannot hold 'Plain'",
    );
  });

  it("refuses a non-packed value-struct field and an inline-enum field", () => {
    expectError(
      "value struct P { x: i32 }\n#[repr(packed)] struct V { p: P }\nfn main() -> i32 { 0 }",
      "E0214",
      "the word-slot group has no byte offsets to embed; mark it '#[repr(packed)]'",
    );
    expectError(
      "enum E { A, B(i32) }\n#[repr(packed)] struct V { e: E }\nfn main() -> i32 { 0 }",
      "E0214",
      "field 'e' of packed struct 'V'",
    );
  });

  it("refuses self-containment and V128 fields through the value law's own voice", () => {
    expectError(
      "#[repr(packed)] struct V { v: V }\nfn main() -> i32 { 0 }",
      "E0214",
      "a packed struct cannot contain itself",
    );
    expectError(
      "#[repr(packed)] struct V { v: V128 }\nfn main() -> i32 { 0 }",
      "E0214",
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
