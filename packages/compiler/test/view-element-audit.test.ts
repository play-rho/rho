import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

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
async function run(source: string, path = "test-view-elements.rho"): Promise<{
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
  const liveObjects = (instance.exports["__rho_live_objects"] as () => number)();
  return { stdout, ret, liveObjects };
}

/**
 * The element-position audit (2026-12-24): the negative matrix found the
 * fixed-array element position, the tuple element position and — for the
 * packed views — the heap `Array[T]` element position all ACCEPTING the two
 * view families, and every downstream carrier (a fn return, a closure
 * capture, a heap-struct embedding) then carried a borrowed view past the
 * owner's scope: the probe shape returned a fixed array of views over a
 * dropped local and the caller's element read landed in freed memory. The
 * law is the slice chapter's own, one hop deeper: nothing that copies by
 * assignment can hold a view. These pins hold the refusals at every spelled
 * position and the legal contrasts beside them.
 */
describe("view element positions: the fixed-array law", () => {
  const SLICE_LOCAL = "let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  let s = xs[0..1];\n";

  it("a fixed-array annotation refuses a slice element, at every written spelling", () => {
    // The local annotation.
    expectError(
      `fn main() -> i32 {\n  ${SLICE_LOCAL}  let a: [Slice[i32]; 1] = [s];\n  return 0;\n}`,
      "E0221",
      "fixed arrays cannot hold 'Slice[i32]'",
    );
    // The fn return type — the shape that made the hole real: the array of
    // views crossed the return and the caller read freed memory.
    expectError(
      "fn make(xs: Array[i32]) -> [Slice[i32]; 1] {\n  let s = xs[0..2];\n  let a: [Slice[i32]; 1] = [s];\n  return a;\n}\nfn main() -> i32 { return 0; }",
      "E0221",
      "fixed arrays cannot hold 'Slice[i32]'",
    );
    // A fn parameter, a heap-struct field, an inline-enum payload, a packed
    // struct's field: every spelling resolves through the same element law.
    expectError(
      "fn take(w: [Slice[i32]; 1]) -> i32 { return w[0].len(); }\nfn main() -> i32 { return 0; }",
      "E0221",
      "fixed arrays cannot hold 'Slice[i32]'",
    );
    expectError(
      "struct H { w: [Slice[i32]; 1] }\nfn main() -> i32 { return 0; }",
      "E0221",
      "fixed arrays cannot hold 'Slice[i32]'",
    );
    expectError(
      "enum Holder { Empty, Full([Slice[i32]; 1]) }\nfn main() -> i32 { return 0; }",
      "E0221",
      "fixed arrays cannot hold 'Slice[i32]'",
    );
    expectError(
      "#[repr(packed)] struct P { w: [Slice[i32]; 1] }\nfn main() -> i32 { return 0; }",
      "E0221",
      "fixed arrays cannot hold 'Slice[i32]'",
    );
  });

  it("an inferred array literal of slices refuses (the collection-element voice)", () => {
    // The repeat spelling and the plain literal under a fixed-array
    // expectation both refuse: the literal's element laws run before the
    // array can exist.
    expectError(
      `fn main() -> i32 {\n  ${SLICE_LOCAL}  let a = [s; 2];\n  return 0;\n}`,
      "E0221",
      "collections cannot hold 'Slice[i32]'",
    );
    expectError(
      "fn make(xs: Array[i32]) -> [Slice[i32]; 2] {\n  let s = xs[0..2];\n  return [s, s];\n}\nfn main() -> i32 { return 0; }",
      "E0221",
      "fixed arrays cannot hold 'Slice[i32]'",
    );
  });

  it("every escape carrier the hole opened now refuses before any run", () => {
    // The closure capture of a fixed array of slices.
    expectError(
      `fn main() -> i32 {\n  ${SLICE_LOCAL}  let a: [Slice[i32]; 1] = [s];\n  let f = fn() -> i32 { return a[0][1]; };\n  return f();\n}`,
      "E0221",
      "fixed arrays cannot hold 'Slice[i32]'",
    );
    // The heap struct embedding, returned whole.
    expectError(
      "struct H { w: [Slice[i32]; 1] }\nfn make() -> H {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(7); xs.push(8);\n  let s = xs[0..2];\n  return H { w: [s] };\n}\nfn main() -> i32 { return 0; }",
      "E0221",
      "fixed arrays cannot hold 'Slice[i32]'",
    );
  });

  it("the packed view refuses the array, repeat and tuple element positions", () => {
    const viewPre =
      '#[repr(packed)] struct V { a: byte, b: u16 }\nfn main() -> i32 {\n  let hdr = b"\\x01\\x02\\x03";\n  let v = V.view(hdr, 0);\n';
    // The plain inferred literal (a heap Array of views).
    expectError(
      `${viewPre}  let w = [v, v];\n  return 0;\n}`,
      "E0221",
      "arrays cannot hold 'View[V]'",
    );
    // The repeat spelling.
    expectError(
      `${viewPre}  let w = [v; 2];\n  return 0;\n}`,
      "E0221",
      "arrays cannot hold 'View[V]'",
    );
    // The Array.new fill.
    expectError(
      `${viewPre}  let w = Array.new(2, v);\n  return 0;\n}`,
      "E0221",
      "arrays cannot hold 'View[V]'",
    );
    // The tuple element.
    expectError(
      `${viewPre}  let t = (v, 1);\n  return 0;\n}`,
      "E0221",
      "tuples cannot hold 'View[V]'",
    );
  });

  it("the legal contrasts beside the refusals run and leak nothing", async () => {
    // A fixed array of packed structs with f16 fields is an ordinary inline
    // group — the element position holds values, never views.
    const { stdout, liveObjects } = await run(`
      #[repr(packed)] struct V { x: f32, y: f16 }
      struct Holder { n: byte, vs: [V; 2], tail: i64 }
      fn main() -> i32 {
        let h = Holder { n: 2, vs: [V { x: 1.0, y: f16.fromBits(0x3C00) }, V { x: 2.0, y: f16.fromBits(0x4000) }], tail: 7 };
        println(h.vs[1].y.toBits());
        println(offsetOf(Holder, "vs"));
        println(h.tail);
        0
      }
    `);
    // 0x4000 = 16384; vs sits at 12 (the header) + 1 (the byte) = 16
    // (alignment 1 — no padding); tail 7.
    assert.equal(stdout, "16384\n16\n7\n");
    assert.equal(liveObjects, 0);
    // A heap Array of packed structs takes a slice view and reads the
    // packed elements through it.
    const sliceView = await run(`
      #[repr(packed)] struct V { x: f32, y: f16 }
      fn main() -> i32 {
        let mut xs: Array[V] = Array.new();
        xs.push(V { x: 1.0, y: f16.fromBits(0x3C00) });
        xs.push(V { x: 2.0, y: f16.fromBits(0x4000) });
        let s = xs[0..2];
        println(s[1].y.toBits());
        println(s[0].x + s[1].x);
        0
      }
    `);
    assert.equal(sliceView.stdout, "16384\n3.0\n");
    assert.equal(sliceView.liveObjects, 0);
    // A tuple of value structs and an inline-enum payload of a fixed packed
    // array ride their element positions (values, never views).
    const groups = await run(`
      #[repr(packed)] struct V { a: byte, b: u16 }
      value struct P { n: i32 }
      enum Holder { Empty, Full([V; 1]) }
      fn main() -> i32 {
        let t = (P { n: 5 }, P { n: 6 });
        let h = Holder.Full([V { a: 1, b: 2 }]);
        let acc = t.0.n * 10 + t.1.n;
        return match h {
          Holder.Empty() => 0,
          Holder.Full(vs) => acc * 10 + vs[0].b as i32,
        };
      }
    `);
    // 5*10 + 6 = 56; 56*10 + 2 = 562.
    assert.equal(groups.ret, 562);
    assert.equal(groups.liveObjects, 0);
  });

  it("a packed view still copies free and reads its own region (the two-word value law)", async () => {
    const { stdout, liveObjects } = await run(`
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
    `);
    assert.equal(stdout, "1\n9\n9\n");
    assert.equal(liveObjects, 0);
  });

  it("every repeat element read of an Array[struct] answers the live buffer (the borrowed-get law)", async () => {
    // The audit's use-after-free: the group element get's owned body
    // released the receiver the sites kept — the first read freed the
    // array and every later read answered the freed block's bytes. The
    // `_b` twins carry the borrowed law at every read shape.
    const { stdout, liveObjects } = await run(`
      #[repr(packed)] struct T { a: byte, b: i32, c: byte }
      fn main() -> i32 {
        let mut xs: Array[T] = Array.new();
        xs.push(T { a: 7, b: 1000, c: 9 });
        let s = xs[0..1];
        println(s[0].a);
        println(s[0].b);
        println(s[0].c);
        println(xs[0].a);
        println(xs[0].b);
        println(xs[0].c);
        println(xs.get(0).b);
        println(xs.getUnchecked(0).c);
        0
      }
    `);
    assert.equal(stdout, "7\n1000\n9\n7\n1000\n9\n1000\n9\n");
    assert.equal(liveObjects, 0);
  });

  it("the word-slotted family reads repeat exactly the same way", async () => {
    const { ret, liveObjects } = await run(`
      value struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let mut xs: Array[P] = Array.new();
        xs.push(P { x: 7, y: 1000 });
        let s = xs[0..1];
        let mut acc = s[0].x * 10 + s[0].y;
        acc += xs[0].x + xs[0].y;
        acc += xs.get(0).y + xs.getUnchecked(0).x;
        let mut k = 0;
        while k < 3 {
          acc += xs[0].x;
          k += 1;
        }
        return acc;
      }
    `);
    // 70+1000 + 1007 + 1007 + 21 = 3105.
    assert.equal(ret, 3105);
    assert.equal(liveObjects, 0);
  });

  it("an unaligned f64 or i64 member assembles byte-wise, load and store", async () => {
    // The stride breaks the wide member's natural alignment, so the packed
    // family assembles every byte — the load's high half starts its own
    // word at byte 4, and the store wraps every byte (the invalid-module
    // shapes the audit surfaced: an i32.or over the low half's i64, a
    // store8 over an unwrapped i64).
    const { stdout, liveObjects } = await run(`
      #[repr(packed)] struct D { pad: byte, w: f64, n: i32 }
      fn main() -> i32 {
        let mut xs: Array[D] = Array.new();
        xs.push(D { pad: 1, w: 2.5, n: 42 });
        xs[0] = D { pad: 9, w: 7.5, n: 43 };
        println(xs[0].w);
        println(xs[0].n);
        println(xs[0].pad);
        let s = xs[0..1];
        println(s[0].w);
        println(s[0].n);
        0
      }
    `);
    assert.equal(stdout, "7.5\n43\n9\n7.5\n43\n");
    assert.equal(liveObjects, 0);
    const wide = await run(`
      #[repr(packed)] struct L { pad: byte, v: i64, t: byte }
      fn main() -> i32 {
        let mut xs: Array[L] = Array.new();
        xs.push(L { pad: 1, v: -3, t: 2 });
        let s = xs[0..1];
        println(s[0].v);
        println(s[0].v);
        println(xs[0].v);
        0
      }
    `);
    assert.equal(wide.stdout, "-3\n-3\n-3\n");
    assert.equal(wide.liveObjects, 0);
  });

  it("a for-in over an Array[struct] reads every element through the walk", async () => {
    const { stdout, liveObjects } = await run(`
      value struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let mut xs: Array[P] = Array.new();
        xs.push(P { x: 1, y: 2 });
        xs.push(P { x: 3, y: 4 });
        let mut acc = 0;
        for p in xs { acc += p.x * 10 + p.y; }
        println(acc);
        0
      }
    `);
    assert.equal(stdout, "46\n");
    assert.equal(liveObjects, 0);
  });

  it("slice equality over struct elements compares through the views", async () => {
    const { stdout, liveObjects } = await run(`
      value struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let a = [P { x: 1, y: 2 }, P { x: 3, y: 4 }];
        let b = [P { x: 1, y: 2 }, P { x: 3, y: 5 }];
        let sa = a[0..2];
        let sb = b[0..2];
        println(sa == sb);
        let c = [P { x: 1, y: 2 }, P { x: 3, y: 4 }];
        let sc = c[0..2];
        println(sa == sc);
        0
      }
    `);
    assert.equal(stdout, "false\ntrue\n");
    assert.equal(liveObjects, 0);
  });
});
