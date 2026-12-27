import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * The unboxed twin write law (E0252): an `Array[S]` whose elements ride the
 * inline strided storage (the struct-array lever, `grouparray.ts`'s
 * `unboxedStructLayout`) boxes a FRESH twin per index read — the member
 * words copied out, the heap-field handles dup'd — so a field or place write
 * through a local bound from such a read mutates the twin alone: the silent
 * lost write the checker refuses. The pins here:
 *
 * - the refusal fires at the write site with the round-trip place and the
 *   explicit-copy escape both named (exact code, message and span);
 * - the compound form and the `.get(i)` spelling refuse the same way, and a
 *   re-binding of another twin read keeps the law honest;
 * - a write through a twin from any OTHER source stays legal: a boxed-array
 *   read hands out the shared element object the slot points at (the write
 *   lands in the element — run end to end), a value-struct array's read
 *   hands out the group copy the value law keeps, and a descent through the
 *   twin's heap-typed fields reaches shared pointees the element sees too;
 * - the supported spell works: the round-trip place writes the element (run),
 *   and the explicit `.clone()` copy is an independent scratch value (run).
 */

function errorsOf(source: string): { code: string; message: string; start: number }[] {
  return check(source, { path: "twin.rho" })
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message, start: d.start }));
}

/** Compile and run main through the text host, with the RC balance verified. */
async function run(source: string): Promise<{ ret: number; liveObjects: number }> {
  const compiled = compile(source, { path: "twin.rho" });
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  assert.equal(compiled.rcVerify?.ok, true, "the RC balance verifier");
  const inst = await instantiateRho(compiled.wasm.slice(), () => {});
  const ret = (inst.exports.main as () => number)();
  return { ret, liveObjects: (inst.exports.__rho_live_objects as () => number)() };
}

describe("unboxed twin writes: the lost field write refused (E0252)", () => {
  const REFUSAL_SRC = `
    struct Point { x: i32, y: i32 }
    fn main() -> i32 {
      let mut a: Array[Point] = Array.new();
      a.push(Point { x: 1, y: 2 });
      let mut p = a[0];
      p.x = 5;
      return 0;
    }`;

  it("the twin's field write refuses with the round-trip place and the copy escape named", () => {
    const errs = errorsOf(REFUSAL_SRC);
    const hit = errs.find((e) => e.code === "E0252");
    assert.ok(hit, `E0252 must fire, got: ${JSON.stringify(errs.map((e) => e.code))}`);
    assert.equal(
      hit.message,
      "cannot assign to 'p.x': 'p' holds the boxed twin the index read 'a[0]' handed out — " +
        "an array whose element type stores inline boxes a fresh element per read, so this write " +
        "mutates the twin and the array's element never sees it — write the element in place " +
        "('a[0].x = v'), or bind an explicit copy ('let mut p = a[0].clone();') when a scratch " +
        "value is what you meant",
    );
    // The span sits at the write's own target ('p.x'), not the statement.
    assert.equal(hit.start, REFUSAL_SRC.indexOf("p.x = 5"));
  });

  it("the compound form refuses, and the `.get(i)` spelling is the same read", () => {
    const compound = `
      struct Point { x: i32, y: i32 }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1, y: 2 });
        let mut p = a[0];
        p.x += 5;
        return 0;
      }`;
    assert.ok(errorsOf(compound).some((e) => e.code === "E0252"), "the compound form fires");
    const viaGet = `
      struct Point { x: i32, y: i32 }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1, y: 2 });
        let mut p = a.get(0);
        p.x = 5;
        return 0;
      }`;
    const hit = errorsOf(viaGet).find((e) => e.code === "E0252");
    assert.ok(hit, "the `.get(i)` spelling fires");
    assert.match(hit.message, /the index read 'a\[0\]' handed out/);
  });

  it("a fixed-array member and a nested group member of the twin refuse through the same law", () => {
    const member = `
      struct S { tag: i32, cells: [i32; 2] }
      fn main() -> i32 {
        let mut a: Array[S] = Array.new();
        a.push(S { tag: 1, cells: [2, 3] });
        let mut p = a[0];
        p.cells[1] = 9;
        return 0;
      }`;
    assert.ok(errorsOf(member).some((e) => e.code === "E0252"), "the inline member write fires");
    const nested = `
      value struct G { a: i32, b: i32 }
      struct S { tag: i32, name: string, g: G }
      fn main() -> i32 {
        let mut a: Array[S] = Array.new();
        a.push(S { tag: 1, name: "n", g: G { a: 2, b: 3 } });
        let mut p = a[0];
        p.g.a = 9;
        return 0;
      }`;
    assert.ok(errorsOf(nested).some((e) => e.code === "E0252"), "the nested group member write fires");
  });

  it("a re-binding of another twin read keeps the mark; a re-binding of any other value clears it", () => {
    const twinAgain = `
      struct Point { x: i32 }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1 });
        a.push(Point { x: 2 });
        let mut p = a[0];
        p = a[1];
        p.x = 5;
        return 0;
      }`;
    assert.ok(
      errorsOf(twinAgain).some((e) => e.code === "E0252"),
      "the mark follows another twin read",
    );
    const rebound = `
      struct Point { x: i32 }
      fn make() -> Point { Point { x: 7 } }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1 });
        let mut p = a[0];
        p = make();
        p.x = 5;
        return p.x;
      }`;
    assert.equal(
      errorsOf(rebound).filter((e) => e.code === "E0252").length,
      0,
      "a re-bound value is no twin: the write is the binding's own",
    );
  });

  it("a boxed-element array's twin write stays legal and lands in the element", async () => {
    // An `impl Drop` keeps the struct off the inline layout (the lever's own
    // eligibility law), so the array is the boxed pointer law's: `a[0]` hands
    // out the shared element object, and the write through the binding is
    // the alias every heap struct promises. E0252 must NOT fire, and the
    // element must read the write back.
    const src = `
      struct P { x: i32 }
      impl Drop for P { fn drop(mut self) { let _ = self.x; } }
      fn main() -> i32 {
        let mut a: Array[P] = Array.new();
        a.push(P { x: 1 });
        let mut p = a[0];
        p.x = 5;
        return a[0].x;
      }`;
    assert.equal(
      errorsOf(src).filter((e) => e.code === "E0252").length,
      0,
      "the boxed twin write is the reference law's own and never fires",
    );
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 5, "the write reached the element the slot points at");
    assert.equal(liveObjects, 0, "the leak law");
  });

  it("a value-struct array's copy keeps the value law (the copy is the honest semantic)", async () => {
    // A value struct's element read hands out the group copy — the copy IS
    // the value, and a write through the binding is the ordinary `let mut`
    // member write the value law keeps. E0252 must not fire (the whole
    // element write `a[0] = V { ... }` is the element's surface there).
    const src = `
      value struct V { x: i32 }
      fn main() -> i32 {
        let mut a: Array[V] = Array.new();
        a.push(V { x: 1 });
        let mut v = a[0];
        v.x = 5;
        a[0] = V { x: 7 };
        return v.x * 100 + a[0].x;
      }`;
    const errs = errorsOf(src).filter((e) => e.code === "E0252");
    assert.equal(errs.length, 0, "the value copy's write is the value law's own");
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 507, "the copy moved, the element holds its own write");
    assert.equal(liveObjects, 0, "the leak law");
  });

  it("a descent through the twin's heap-typed fields reaches the shared pointee and stays legal", async () => {
    // The twin's handle word is a dup'd reference to the SAME inner object
    // the element's slot names, so the deeper write is real — E0252 must not
    // fire, and the element reads the write back through its own handle.
    const src = `
      struct Inner { v: i32 }
      struct Outer { inner: Inner, tag: i32 }
      fn main() -> i32 {
        let mut a: Array[Outer] = Array.new();
        a.push(Outer { inner: Inner { v: 1 }, tag: 2 });
        let mut o = a[0];
        o.inner.v = 9;
        return a[0].inner.v * 100 + o.inner.v;
      }`;
    assert.equal(
      errorsOf(src).filter((e) => e.code === "E0252").length,
      0,
      "the shared pointee write is real and never fires",
    );
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 909, "the write landed in the shared inner object");
    assert.equal(liveObjects, 0, "the leak law");
  });

  it("the round-trip place writes the element: the supported spell runs", async () => {
    const src = `
      struct Point { x: i32, y: i32 }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1, y: 2 });
        a[0].x = 5;
        a[0].y += 7;
        return a[0].x * 100 + a[0].y;
      }`;
    const errs = errorsOf(src);
    assert.equal(errs.length, 0, `the round-trip spell compiles clean: ${JSON.stringify(errs)}`);
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 509, "the element holds both writes");
    assert.equal(liveObjects, 0, "the leak law");
  });

  it("the explicit clone is the scratch escape: an independent copy, the element untouched", async () => {
    const src = `
      struct Point { x: i32, y: i32 }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1, y: 2 });
        let mut p = a[0].clone();
        p.x = 5;
        return p.x * 100 + a[0].x;
      }`;
    const errs = errorsOf(src);
    assert.equal(errs.length, 0, `the clone escape compiles clean: ${JSON.stringify(errs)}`);
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 501, "the copy moved, the element did not");
    assert.equal(liveObjects, 0, "the leak law");
  });
});
