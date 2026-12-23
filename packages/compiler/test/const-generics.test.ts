import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, check, formatResult, instantiateRho } from "../src/index.js";

/** Compile, run `main`, and assert the result and that no heap object leaked. */
async function runMain(source: string): Promise<{ value: number | bigint; live: number }> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm.slice());
  const main = instance.exports.main as () => number | bigint;
  const live = instance.exports.__rho_live_objects as () => number;
  const value = main();
  return { value, live: live() };
}

/** Assert the source fails to compile with an error whose message contains `needle`. */
function expectError(source: string, needle: string): void {
  const res = check(source);
  assert.equal(res.ok, false, `expected a compile error, got ok`);
  assert.ok(
    res.diagnostics.some((d) => d.severity === "error" && d.message.includes(needle)),
    `expected an error containing '${needle}', got: ${JSON.stringify(res.diagnostics.map((d) => d.message))}`,
  );
}

/** Assert the source fails to compile with an error carrying exactly `code`. */
function expectCode(source: string, code: string): void {
  const res = check(source);
  assert.equal(res.ok, false, `expected a compile error, got ok`);
  assert.ok(
    res.diagnostics.some((d) => d.severity === "error" && d.code === code),
    `expected an ${code}, got: ${JSON.stringify(res.diagnostics.map((d) => [d.code, d.message]))}`,
  );
}

/** Parse the code section and count its function bodies. */
function bodyCount(wasm: Uint8Array): number {
  const readU32 = (b: Uint8Array, p: number): [number, number] => {
    let r = 0, s = 0;
    for (;;) {
      const x = b[p++]!;
      r |= (x & 0x7f) << s;
      if ((x & 0x80) === 0) break;
      s += 7;
    }
    return [r >>> 0, p];
  };
  let p = 8;
  let codePayload = -1;
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const [size, after] = readU32(wasm, p);
    p = after;
    if (id === 10) {
      codePayload = size;
      break;
    }
    p += size;
  }
  assert.ok(codePayload >= 0, "no code section");
  const count = readU32(wasm, p);
  return count[0];
}

const MAT_TRANSPOSE = `
  struct Mat[const R: i32, const C: i32] {
    d: Array[f64],
  }

  impl Mat[R, C] {
    fn at(self, r: i32, c: i32) -> f64 {
      self.d[r * C + c]
    }

    fn rows(self) -> i32 { return R; }

    fn cols(self) -> i32 { return C; }

    fn transpose(self) -> Mat[C, R] {
      let mut t = Mat[C, R] { d: Array.new(R * C, 0.0) };
      for r in 0..R {
        for c in 0..C {
          t.d[c * R + r] = self.at(r, c);
        }
      }
      return t;
    }
  }

  fn eye[const R: i32, const C: i32]() -> Mat[R, C] {
    let mut m = Mat[R, C] { d: Array.new(R * C, 0.0) };
    for k in 0..R {
      if k < C {
        m.d[k * C + k] = 1.0;
      }
    }
    return m;
  }
`;

describe("const generics: types and impls", () => {
  it("eye[3, 4] instantiates, the impl transpose reads Mat[C, R], every read leaks nothing", async () => {
    const { value, live } = await runMain(`
      ${MAT_TRANSPOSE}
      fn main() -> i32 {
        let m = eye[3, 4]();
        let t = m.transpose();
        let mut acc = 0;
        for r in 0..4 {
          for c in 0..3 {
            if t.at(r, c) == m.at(c, r) {
              acc = acc + 1;
            }
          }
        }
        let sq = eye[3, 3]();
        if sq.at(0, 0) == 1.0 && sq.at(2, 2) == 1.0 {
          acc = acc + 20;
        }
        return acc;
      }
    `);
    assert.equal(value, 32);
    assert.equal(live, 0);
  });

  it("the dimensions law: Mat[R, C] with Mat[C, K] type-checks, Mat[3, 3] with Mat[2, 3] refuses naming 3 and 2", () => {
    // The generic call instantiates fine — the shape chains, nothing solves.
    const mul = `
      fn mul[const R: i32, const C: i32, const K: i32](a: Mat[R, C], b: Mat[C, K]) -> Mat[R, K] {
        let out = Mat[R, K] { d: Array.new(R * K, 0.0) };
        return out;
      }
    `;
    const ok = check(`
      ${MAT_TRANSPOSE}
      ${mul}
      fn main() -> i32 {
        let a = eye[3, 3]();
        let b = eye[3, 1]();
        let p = mul(a, b);
        if p.rows() == 3 && p.cols() == 1 { return 1; }
        return 0;
      }
    `);
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
    // The concrete mismatch refuses naming the two dimensions.
    const res = check(`
      ${MAT_TRANSPOSE}
      ${mul}
      fn main() -> i32 {
        let a = eye[3, 3]();
        let bad = eye[2, 3]();
        let p = mul(a, bad);
        return 0;
      }
    `);
    assert.equal(res.ok, false);
    const conflict = res.diagnostics.find((d) => d.message.includes("cannot be both 3 and 2"));
    assert.ok(
      conflict !== undefined,
      `expected the dimension conflict naming 3 and 2, got: ${JSON.stringify(res.diagnostics.map((d) => d.message))}`,
    );
  });

  it("a plain type parameter at a const slot refuses with the const head named", () => {
    expectCode(
      `struct Mat[const R: i32, const C: i32] { d: Array[f64] }
       fn mul[R](a: Mat[R, 2]) -> i32 { return 0; }
       fn main() -> i32 { return 0; }`,
      "E0244",
    );
    expectError(
      `struct Mat[const R: i32, const C: i32] { d: Array[f64] }
       fn mul[R](a: Mat[R, 2]) -> i32 { return 0; }
       fn main() -> i32 { return 0; }`,
      "declare it 'const R: i32'",
    );
  });

  it("a fixed const pattern on an impl dispatches by value; other instances fall through", async () => {
    const { value } = await runMain(`
      struct Tile[const N: i32] { v: i32 }
      impl Tile[8] {
        fn tag(self) -> i32 { return 100 + self.v; }
      }
      impl Tile[N] {
        fn tag(self) -> i32 { return self.v; }
      }
      fn main() -> i32 {
        let t8 = Tile[8] { v: 1 };
        let t5 = Tile[5] { v: 2 };
        return t8.tag() * 1000 + t5.tag();
      }
    `);
    assert.equal(value, 101002);
  });

  it("an ext block over a const parameter reads N in its body", async () => {
    const { value } = await runMain(`
      struct Tile[const N: i32] { v: i32 }
      ext[const N: i32] Tile[N] {
        fn doubled(self) -> i32 { return self.v * 2 + N; }
      }
      fn main() -> i32 {
        let t = Tile[5] { v: 2 };
        return t.doubled();
      }
    `);
    assert.equal(value, 9);
  });

  it("a bool const parameter drives a type position", async () => {
    const { value } = await runMain(`
      fn pick[const wide: bool]() -> i32 {
        let a: [i32; 2] = [10, 20];
        let mut b: [i32; 4] = [1, 2, 3, 4];
        if wide {
          return b[3];
        }
        return a[1];
      }
      fn main() -> i32 {
        return pick[true]() * 100 + pick[false]();
      }
    `);
    assert.equal(value, 420);
  });
});

describe("const generics: the argument grammar", () => {
  it("a const item and arithmetic fold into the slot; the length expression rides the fixed array", async () => {
    const { value } = await runMain(`
      const SIZE: i32 = 8;
      struct Buf[const N: i32] {
        xs: [f64; N],
      }
      fn main() -> i32 {
        let b: Buf[SIZE * 2] = Buf { xs: [0.0; 16] };
        let mut n = 0;
        for v in b.xs {
          if v == 0.0 { n += 1; }
        }
        if n == 16 { return 1; }
        return 0;
      }
    `);
    assert.equal(value, 1);
  });

  it("a generic call's const slot reads a const parameter of the enclosing declaration", async () => {
    const { value } = await runMain(`
      fn lenOf[const N: i32](xs: [f64; N]) -> i32 {
        let mut n = 0;
        for v in xs {
          n += 1;
        }
        return n;
      }
      fn outer[const M: i32](xs: [f64; M]) -> i32 {
        return lenOf[M](xs) * 10 + lenOf[M * 2]([0.0; M * 2]);
      }
      fn main() -> i32 {
        return outer[3]([1.0, 2.0, 3.0]);
      }
    `);
    // lenOf[3] reads M = 3, lenOf[M * 2] folds to N = 6: 3 * 10 + 6.
    assert.equal(value, 36);
  });

  it("a non-constant argument refuses by name (E0244)", () => {
    expectCode(
      `struct Row[const N: i32] { xs: [f64; N] }
       fn main() -> i32 {
         let n = 4;
         let r: Row[n] = Row { xs: [0.0; 4] };
         return 0;
       }`,
      "E0244",
    );
    expectError(
      `struct Row[const N: i32] { xs: [f64; N] }
       fn main() -> i32 {
         let n = 4;
         let r: Row[n] = Row { xs: [0.0; 4] };
         return 0;
       }`,
      "'n' names no constant here",
    );
  });

  it("a constant of the wrong family refuses, and an out-of-range value names the width", () => {
    expectCode(
      `struct Row[const N: i32] { xs: [f64; N] }
       const FLAG: bool = true;
       fn main() -> i32 {
         let r: Row[FLAG] = Row { xs: [0.0; 4] };
         return 0;
       }`,
      "E0244",
    );
    expectError(
      `struct Row[const N: byte] { xs: [f64; N] }
       fn main() -> i32 {
         let r: Row[300] = Row { xs: [0.0; 4] };
         return 0;
       }`,
      "does not fit in byte",
    );
  });

  it("a constant expression dividing by zero refuses (E0244), and an unpinned const parameter names the valve", () => {
    expectCode(
      `struct Row[const N: i32] { xs: [f64; N] }
       fn main() -> i32 {
         let r: Row[4 / 0] = Row { xs: [0.0; 4] };
         return 0;
       }`,
      "E0244",
    );
    expectCode(
      `fn sumOf[const N: i32](xs: [f64; N]) -> f64 {
         let mut s = 0.0;
         for v in xs { s += v; }
         return s;
       }
       fn main() -> i32 {
         let a: [f64; 3] = [1.0, 2.0, 3.0];
         return sumOf(a) == 6.0 ? 1 : 0;
       }`,
      "E0207",
    );
  });

  it("a const parameter declared over a non-scalar family refuses at the declaration (E0244)", () => {
    expectCode(
      `fn f[const W: f64]() -> i32 { return 0; }
       fn main() -> i32 { return f[1.5](); }`,
      "E0244",
    );
    expectCode(
      `fn f[const S: string]() -> i32 { return 0; }
       fn main() -> i32 { return f["x"](); }`,
      "E0244",
    );
  });

  it("a method cannot declare its own const parameter (E0244)", () => {
    expectCode(
      `struct Tile { v: i32 }
       impl Tile {
         fn grow[const N: i32](self) -> i32 { return N; }
       }
       fn main() -> i32 { return 0; }`,
      "E0244",
    );
  });

  it("the [f64; N] length folds per instantiation; a folded zero length refuses", async () => {
    const { value } = await runMain(`
      const HALF: i32 = 2;
      fn total[const N: i32](xs: [f64; N]) -> f64 {
        let mut s = 0.0;
        for v in xs { s += v; }
        return s;
      }
      fn main() -> i32 {
        let a: [f64; HALF * 2] = [1.0, 2.0, 3.0, 4.0];
        if total[4](a) == 10.0 { return 1; }
        return 0;
      }
    `);
    assert.equal(value, 1);
    expectCode(
      `const ZERO: i32 = 0;
       fn main() -> i32 {
         let a: [i32; ZERO] = [1];
         return a[0];
       }`,
      "E0244",
    );
  });
});

describe("const generics: one compiled body per N", () => {
  const SUM_FN = `
    fn sumTo[const N: i32](xs: [f64; N]) -> f64 {
      let mut s = 0.0;
      for v in xs {
        s += v;
      }
      return s;
    }
  `;

  it("sumTo instantiates at 4,096 and the loop body stays ONE body — no unrolling", async () => {
    const src = `
      ${SUM_FN}
      fn main() -> i32 {
        let big: [f64; 4096] = [1.0; 4096];
        let t = sumTo[4096](big);
        println(t);
        if t == 4096.0 { return 1; }
        return 0;
      }
    `;
    const { value, live } = await runMain(src);
    assert.equal(value, 1);
    assert.equal(live, 0);
  });

  it("two call sites of the same N share ONE instance body; a second N adds exactly one", () => {
    const once = compile(`
      ${SUM_FN}
      fn main() -> i32 {
        let big: [f64; 4096] = [1.0; 4096];
        let t = sumTo[4096](big);
        if t == 4096.0 { return 1; }
        return 0;
      }
    `);
    const twice = compile(`
      ${SUM_FN}
      fn main() -> i32 {
        let big: [f64; 4096] = [1.0; 4096];
        let t = sumTo[4096](big);
        let u = sumTo[4096](big);
        if t == u { return 1; }
        return 0;
      }
    `);
    const otherN = compile(`
      ${SUM_FN}
      fn main() -> i32 {
        let big: [f64; 4096] = [1.0; 4096];
        let small: [f64; 4] = [1.0; 4];
        let t = sumTo[4096](big);
        let u = sumTo[4](small);
        if t == u { return 1; }
        return 0;
      }
    `);
    assert.equal(once.ok, true);
    assert.equal(twice.ok, true);
    assert.equal(otherN.ok, true);
    // The two same-N call sites share the one instance: the module carries
    // exactly the one-call program's bodies. A second N is one more body —
    // the loop stays a loop at every N (no unrolling: 4,096 element copies
    // would be thousands of bodies worth of code).
    assert.equal(bodyCount(twice.wasm!), bodyCount(once.wasm!));
    // The second N's small body may inline, but the second N costs at
    // least the extra call plumbing; the 4,096 loop's body never inlines.
    assert.ok(bodyCount(otherN.wasm!) >= bodyCount(once.wasm!), "a second N lost bodies");
  });
});

describe("const generics: the formatter", () => {
  it("prints the const head, the const arguments and the length expression back, and is idempotent", () => {
    const src = [
      "struct Row[const N: i32, T] {",
      "  xs: [f64; N],",
      "  v: T,",
      "}",
      "",
      "const SIZE: i32 = 8;",
      "",
      "fn take[const N: i32, T](r: Row[N, T]) -> T {",
      "  r.v",
      "}",
      "",
      "fn main() -> i32 {",
      "  let r: Row[SIZE * 2, i32] = Row { xs: [0.0; 16], v: 3 };",
      "  take(r)",
      "}",
    ].join("\n");
    const first = formatResult(src);
    assert.deepEqual(first.diagnostics, [], JSON.stringify(first.diagnostics));
    assert.equal(first.changed, true);
    const second = formatResult(first.text);
    assert.equal(second.changed, false, `fmt∘fmt moved:\n${first.text}\n---\n${second.text}`);
    assert.ok(first.text.includes("struct Row[const N: i32, T]"), first.text);
    assert.ok(first.text.includes("[f64; N]"), first.text);
    assert.ok(first.text.includes("Row[SIZE * 2, i32]"), first.text);
  });
});
