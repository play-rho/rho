import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * The unboxed twin write law (E0218): an `Array[S]` whose elements ride the
 * inline strided storage (the struct-array lever, `grouparray.ts`'s
 * `unboxedStructLayout`) boxes a FRESH twin per index read — the member
 * words copied out, the heap-field handles dup'd — so a field or place write
 * through a local bound from such a read mutates the twin alone: the silent
 * lost write the checker refuses. Two more shapes hand out the same twin and
 * refuse the same way: the `for` loop's element bind (the loop's
 * per-iteration read is the same boxing read — `for mut v in a { v.x = 9 }`
 * writes the round's twin), and a mut-method call whose receiver resolves to
 * the twin (or to a chain of the twin's own inline words). A pop is NOT one
 * of them: it hands out the retired element's own boxed value (the slot is
 * beyond the new length, unreachable), so a write through the popped binding
 * is the ordinary owned-object write and stays legal. The pins here:
 *
 * - the refusal fires at the write site with the round-trip place and the
 *   explicit-copy escape both named (exact code, message and span);
 * - the compound form and the `.get(i)` spelling refuse the same way, and a
 *   re-binding of another twin read keeps the law honest;
 * - the loop bind refuses with its origin named — the in-loop indexed place
 *   (the index bind's own spell, or the re-spelled header) and the clone
 *   escape — and the round-trip spell inside the loop runs end to end;
 *   a slice view's bind stays unmarked (the view's element read is no
 *   place, so the in-place fix would have no spelling);
 * - the mut-method receiver refuses with its origin named — the in-place
 *   writes, or the explicit copy stored back — and the honest receivers
 *   (a boxed-array read's shared object, a heap-field descent's pointee,
 *   an immutable method's read) stay silent;
 * - a write through a twin from any OTHER source stays legal: a boxed-array
 *   read hands out the shared element object the slot points at (the write
 *   lands in the element — run end to end), a value-struct array's read
 *   hands out the group copy the value law keeps, and a descent through the
 *   twin's heap-typed fields reaches shared pointees the element sees too;
 * - pop's honesty is pinned with a run: the write through the popped
 *   binding lands in the value's only home, visible through its aliases;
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

describe("unboxed twin writes: the lost field write refused (E0218)", () => {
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
    const hit = errs.find((e) => e.code === "E0218");
    assert.ok(hit, `E0218 must fire, got: ${JSON.stringify(errs.map((e) => e.code))}`);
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
    assert.ok(errorsOf(compound).some((e) => e.code === "E0218"), "the compound form fires");
    const viaGet = `
      struct Point { x: i32, y: i32 }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1, y: 2 });
        let mut p = a.get(0);
        p.x = 5;
        return 0;
      }`;
    const hit = errorsOf(viaGet).find((e) => e.code === "E0218");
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
    assert.ok(errorsOf(member).some((e) => e.code === "E0218"), "the inline member write fires");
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
    assert.ok(errorsOf(nested).some((e) => e.code === "E0218"), "the nested group member write fires");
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
      errorsOf(twinAgain).some((e) => e.code === "E0218"),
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
      errorsOf(rebound).filter((e) => e.code === "E0218").length,
      0,
      "a re-bound value is no twin: the write is the binding's own",
    );
  });

  it("a boxed-element array's twin write stays legal and lands in the element", async () => {
    // An `impl Drop` keeps the struct off the inline layout (the lever's own
    // eligibility law), so the array is the boxed pointer law's: `a[0]` hands
    // out the shared element object, and the write through the binding is
    // the alias every heap struct promises. E0218 must NOT fire, and the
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
      errorsOf(src).filter((e) => e.code === "E0218").length,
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
    // member write the value law keeps. E0218 must not fire (the whole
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
    const errs = errorsOf(src).filter((e) => e.code === "E0218");
    assert.equal(errs.length, 0, "the value copy's write is the value law's own");
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 507, "the copy moved, the element holds its own write");
    assert.equal(liveObjects, 0, "the leak law");
  });

  it("a descent through the twin's heap-typed fields reaches the shared pointee and stays legal", async () => {
    // The twin's handle word is a dup'd reference to the SAME inner object
    // the element's slot names, so the deeper write is real — E0218 must not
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
      errorsOf(src).filter((e) => e.code === "E0218").length,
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

  it("pop hands out the retired element's OWN value: the write lands and E0218 never fires", async () => {
    // The pop helper moves the last element's words into a fresh box and the
    // vacated slot is beyond the new length — unreachable — so the popped
    // binding is the value's ONLY home. A write through it is the ordinary
    // owned-object write (visible through the binding and its aliases), not
    // a lost write: the twin refusal must stay silent, and the run must read
    // the write back through an alias.
    const src = `
      struct Point { x: i32 }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1 });
        let mut p = a.pop();
        p.x = 5;
        let mut q = p;
        q.x = 7;
        return p.x * 10 + a.len();
      }`;
    assert.equal(
      errorsOf(src).filter((e) => e.code === "E0218").length,
      0,
      "the popped value's write is the binding's own and never fires",
    );
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 70, "the write landed (7) and the element is retired (len 0)");
    assert.equal(liveObjects, 0, "the leak law");
  });
});

describe("unboxed twin writes: the for loop's bind is a twin (E0218)", () => {
  it("a field write through the loop bind refuses, naming the bind and the in-loop indexed place", () => {
    const src = `
      struct Point { x: i32, y: i32 }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1, y: 2 });
        for mut v in a {
          v.x = 9;
        }
        return 0;
      }`;
    const hit = errorsOf(src).find((e) => e.code === "E0218");
    assert.ok(hit, `E0218 must fire, got: ${JSON.stringify(errorsOf(src).map((e) => e.code))}`);
    assert.equal(
      hit.message,
      "cannot assign to 'v.x': 'v' is the loop bind over 'a' — iterating an array whose element type " +
        "stores inline boxes a fresh twin of each element (the same read 'a[i]' is), so this write " +
        "mutates the twin and the array's element never sees it — write the element in place " +
        "('a[i].x = v' — take the loop's index bind ('for mut i, v in a')), or mutate a clone " +
        "('let mut c = v.clone();') when a scratch value is what you meant",
    );
    assert.equal(hit.start, src.indexOf("v.x = 9"));
  });

  it("with the index bind the fix quotes the indexed place alone", () => {
    const src = `
      struct Point { x: i32 }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1 });
        for mut i, v in a {
          v.x = 9;
        }
        return 0;
      }`;
    const hit = errorsOf(src).find((e) => e.code === "E0218");
    assert.ok(hit, "the indexed form fires");
    assert.match(hit.message, /write the element in place \('a\[i\]\.x = v'\), or mutate a clone/);
    assert.ok(!hit.message.includes("take the loop's index bind"), "no header re-spell when the index bind exists");
  });

  it("the compound form and the fixed-array member write refuse through the bind", () => {
    const compound = `
      struct Point { x: i32, y: i32 }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1, y: 2 });
        for mut v in a {
          v.y += 5;
        }
        return 0;
      }`;
    assert.ok(errorsOf(compound).some((e) => e.code === "E0218"), "the compound form fires");
    const member = `
      struct S { tag: i32, cells: [i32; 2] }
      fn main() -> i32 {
        let mut a: Array[S] = Array.new();
        a.push(S { tag: 1, cells: [2, 3] });
        for mut v in a {
          v.cells[1] = 9;
        }
        return 0;
      }`;
    const hit = errorsOf(member).find((e) => e.code === "E0218");
    assert.ok(hit, "the member write fires");
    assert.match(hit.message, /'v' is the loop bind over 'a'/);
  });

  it("the zip form's bind refuses, naming its own side's iterable", () => {
    const src = `
      struct Point { x: i32 }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        let mut b: Array[Point] = Array.new();
        a.push(Point { x: 1 });
        b.push(Point { x: 2 });
        for mut u, v in a, b {
          v.x = u.x;
        }
        return 0;
      }`;
    const hit = errorsOf(src).find((e) => e.code === "E0218");
    assert.ok(hit, "the zip's bind fires");
    assert.match(hit.message, /'v' is the loop bind over 'b'/);
  });

  it("a whole-binding re-bind of the loop variable clears the mark", () => {
    const src = `
      struct Point { x: i32 }
      fn make() -> Point { Point { x: 7 } }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1 });
        for mut v in a {
          v = make();
          v.x = 5;
        }
        return 0;
      }`;
    assert.equal(
      errorsOf(src).filter((e) => e.code === "E0218").length,
      0,
      "a re-bound value is no twin: the write is the binding's own",
    );
  });

  it("an immutable loop bind keeps its own mutability voice, not the twin refusal", () => {
    const src = `
      struct Point { x: i32 }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1 });
        for v in a {
          v.x = 5;
        }
        return 0;
      }`;
    const errs = errorsOf(src);
    assert.equal(
      errs.filter((e) => e.code === "E0218").length,
      0,
      "the immutable bind's write is the mutability law's site",
    );
    assert.ok(errs.some((e) => e.code === "E0208"), "the immutable voice speaks");
  });

  it("a boxed-element array's for-bind write is the alias law's own and lands in the element", async () => {
    const src = `
      struct P { x: i32 }
      impl Drop for P { fn drop(mut self) { let _ = self.x; } }
      fn main() -> i32 {
        let mut a: Array[P] = Array.new();
        a.push(P { x: 1 });
        for mut v in a {
          v.x = 9;
        }
        return a[0].x;
      }`;
    assert.equal(
      errorsOf(src).filter((e) => e.code === "E0218").length,
      0,
      "the boxed element bind is the shared object and never fires",
    );
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 9, "the write reached the element the bind aliases");
    assert.equal(liveObjects, 0, "the leak law");
  });

  it("a heap-field descent through the loop bind reaches the shared pointee and stays legal", async () => {
    const src = `
      struct Inner { v: i32 }
      struct Outer { inner: Inner, tag: i32 }
      fn main() -> i32 {
        let mut a: Array[Outer] = Array.new();
        a.push(Outer { inner: Inner { v: 1 }, tag: 2 });
        for mut v in a {
          v.inner.v = 9;
        }
        return a[0].inner.v;
      }`;
    assert.equal(
      errorsOf(src).filter((e) => e.code === "E0218").length,
      0,
      "the shared pointee write is real and never fires",
    );
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 9, "the write landed in the shared inner object");
    assert.equal(liveObjects, 0, "the leak law");
  });

  it("the round-trip place inside the loop writes the element: the supported spell runs", async () => {
    const src = `
      struct Point { x: i32, y: i32 }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1, y: 2 });
        a.push(Point { x: 3, y: 4 });
        for mut i, v in a {
          a[i].x = 9;
        }
        return a[0].x * 100 + a[1].x;
      }`;
    const errs = errorsOf(src);
    assert.equal(errs.length, 0, `the in-loop round-trip compiles clean: ${JSON.stringify(errs)}`);
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 909, "both elements hold the write");
    assert.equal(liveObjects, 0, "the leak law");
  });

  it("a slice view's for-bind write never fires: the view's element is no place, so the silence stays", () => {
    // The slice view's per-iteration read boxes a fresh twin too, but the
    // in-place fix the refusal would name has no spelling there — the view's
    // element read comes back by value and is no place (E0208 owns that
    // spelling) — so the slice bind stays unmarked: zero false positives
    // first, no refusal without a fix the program can write.
    const src = `
      struct Point { x: i32 }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1 });
        let s = a[0..1];
        for mut v in s {
          v.x = 9;
        }
        return 0;
      }`;
    const errs = errorsOf(src);
    assert.equal(
      errs.filter((e) => e.code === "E0218").length,
      0,
      "the slice bind never fires",
    );
    assert.equal(errs.length, 0, `the slice bind's write compiles clean: ${JSON.stringify(errs)}`);
    // And the slice view's element read refusing the place spelling is the
    // very law that keeps the fix unnameable (the guard's own witness):
    const place = `
      struct Point { x: i32 }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1 });
        let s = a[0..1];
        s[0].x = 9;
        return 0;
      }`;
    assert.ok(
      errorsOf(place).some((e) => e.code === "E0208"),
      "the view's element read is no place (E0208's voice, the silence's ground)",
    );
  });
});

describe("unboxed twin writes: the mut-method receiver is a twin (E0218)", () => {
  const BUMP = `
      struct Point { x: i32 }
      impl Point { fn bump(mut self) { self.x = self.x + 1; } }`;

  it("a mut call on the twin refuses, naming the read and the copy-and-store-back escape", () => {
    const src = `
      ${BUMP}
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1 });
        let mut p = a[0];
        p.bump();
        return 0;
      }`;
    const hit = errorsOf(src).find((e) => e.code === "E0218");
    assert.ok(hit, `E0218 must fire, got: ${JSON.stringify(errorsOf(src).map((e) => e.code))}`);
    assert.equal(
      hit.message,
      "cannot call mut method 'bump()' on 'p': 'p' holds the boxed twin the index read 'a[0]' handed " +
        "out — an array whose element type stores inline boxes a fresh element per read, so the call's " +
        "writes mutate the twin and the array's element never sees it — write the element in place " +
        "('a[0].x = v'), or mutate an explicit copy and store it back ('let mut c = a[0].clone(); " +
        "c.bump(); a[0] = c;')",
    );
    assert.equal(hit.start, src.indexOf("p.bump()"));
  });

  it("a mut call on the loop bind refuses with the bind's origin and fixes", () => {
    const src = `
      ${BUMP}
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1 });
        for mut v in a {
          v.bump();
        }
        return 0;
      }`;
    const hit = errorsOf(src).find((e) => e.code === "E0218");
    assert.ok(hit, "the loop bind's mut call fires");
    assert.match(hit.message, /cannot call mut method 'bump\(\)' on 'v': 'v' is the loop bind over 'a'/);
    assert.match(hit.message, /write the element in place \('a\[i\]\.x = v' — take the loop's index bind \('for mut i, v in a'\)\)/);
    assert.equal(hit.start, src.indexOf("v.bump()"));
  });

  it("a mut call through the twin's inline value-struct field refuses through the same law", () => {
    const src = `
      value struct G { a: i32, b: i32 }
      struct S { tag: i32, name: string, g: G }
      impl G { fn bump(mut self) { self.a = self.a + 1; } }
      fn main() -> i32 {
        let mut a: Array[S] = Array.new();
        a.push(S { tag: 1, name: "n", g: G { a: 2, b: 3 } });
        let mut p = a[0];
        p.g.bump();
        return 0;
      }`;
    const hit = errorsOf(src).find((e) => e.code === "E0218");
    assert.ok(hit, "the inline-field receiver fires");
    assert.match(hit.message, /'p' holds the boxed twin the index read 'a\[0\]' handed out/);
  });

  it("a boxed-array read's receiver is the shared element object and never fires", async () => {
    const src = `
      struct P { x: i32 }
      impl Drop for P { fn drop(mut self) { let _ = self.x; } }
      impl P { fn bump(mut self) { self.x = self.x + 1; } }
      fn main() -> i32 {
        let mut a: Array[P] = Array.new();
        a.push(P { x: 1 });
        let mut p = a[0];
        p.bump();
        return a[0].x;
      }`;
    assert.equal(
      errorsOf(src).filter((e) => e.code === "E0218").length,
      0,
      "the shared element receiver is the reference law's own and never fires",
    );
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 2, "the call's mutation reached the element");
    assert.equal(liveObjects, 0, "the leak law");
  });

  it("a receiver through the twin's heap-typed field reaches the shared pointee and never fires", async () => {
    const src = `
      struct Inner { v: i32 }
      impl Inner { fn grow(mut self) { self.v = self.v + 1; } }
      struct Outer { inner: Inner, tag: i32 }
      fn main() -> i32 {
        let mut a: Array[Outer] = Array.new();
        a.push(Outer { inner: Inner { v: 1 }, tag: 2 });
        let mut o = a[0];
        o.inner.grow();
        return a[0].inner.v * 10 + o.inner.v;
      }`;
    assert.equal(
      errorsOf(src).filter((e) => e.code === "E0218").length,
      0,
      "the shared pointee receiver is real and never fires",
    );
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 22, "the element reads the mutation back through its own handle");
    assert.equal(liveObjects, 0, "the leak law");
  });

  it("an immutable method through a twin never reaches the law (no mutation to lose)", () => {
    const src = `
      struct Point { x: i32 }
      impl Point { fn area(self) -> i32 { return self.x; } }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1 });
        let p = a[0];
        return p.area();
      }`;
    assert.equal(
      errorsOf(src).filter((e) => e.code === "E0218").length,
      0,
      "an observing method's receiver is no write surface",
    );
  });

  it("the place law's own carriers keep E0217's voice (not the twin refusal)", () => {
    const src = `
      ${BUMP}
      fn make() -> Point { Point { x: 7 } }
      fn main() -> i32 {
        let mut a: Array[Point] = Array.new();
        a.push(Point { x: 1 });
        make().bump();
        return 0;
      }`;
    const errs = errorsOf(src);
    assert.equal(
      errs.filter((e) => e.code === "E0218").length,
      0,
      "a temporary receiver is the place law's site",
    );
    assert.ok(errs.some((e) => e.code === "E0217"), "the temporary carrier speaks");
  });
});
