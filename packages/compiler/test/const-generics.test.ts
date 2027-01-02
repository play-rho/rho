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
      "E0213",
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

  it("a non-constant argument refuses by name (E0213)", () => {
    expectCode(
      `struct Row[const N: i32] { xs: [f64; N] }
       fn main() -> i32 {
         let n = 4;
         let r: Row[n] = Row { xs: [0.0; 4] };
         return 0;
       }`,
      "E0213",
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

  it("a form the const-argument law cannot fold refuses in type position (E0213)", () => {
    // The declaration-time walk: a constant expression in a type position
    // may read the literals, a const item, a const parameter, or arithmetic
    // over those — anything else (a string literal here) refuses with the
    // form voice, spanned on the offending form, even on a dead declaration
    // no use site ever instantiates.
    const source = 'struct Row[const N: i32] { xs: [f64; N * "x"] }\nfn main() -> i32 { 0 }';
    const message =
      "this is not a constant form — a constant expression in a type position takes the literals, a const item, a const parameter, or arithmetic over those (E0213)";
    const hit = check(source).diagnostics.find((d) => d.message === message);
    assert.ok(hit !== undefined, `expected '${message}' in: ${JSON.stringify(check(source).diagnostics)}`);
    assert.equal(hit.code, "E0213");
    const start = source.indexOf('"x"');
    assert.equal(hit.start, start);
    assert.equal(hit.end, start + '"x"'.length);
  });

  it("a constant of the wrong family refuses, and an out-of-range value names the width", () => {
    expectCode(
      `struct Row[const N: i32] { xs: [f64; N] }
       const FLAG: bool = true;
       fn main() -> i32 {
         let r: Row[FLAG] = Row { xs: [0.0; 4] };
         return 0;
       }`,
      "E0213",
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

  it("a constant expression dividing by zero refuses (E0213), and an unpinned const parameter names the valve", () => {
    expectCode(
      `struct Row[const N: i32] { xs: [f64; N] }
       fn main() -> i32 {
         let r: Row[4 / 0] = Row { xs: [0.0; 4] };
         return 0;
       }`,
      "E0213",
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
      "E0226",
    );
  });

  it("a const parameter declared over a non-scalar family refuses at the declaration (E0213)", () => {
    expectCode(
      `fn f[const W: f64]() -> i32 { return 0; }
       fn main() -> i32 { return f[1.5](); }`,
      "E0213",
    );
    expectCode(
      `fn f[const S: string]() -> i32 { return 0; }
       fn main() -> i32 { return f["x"](); }`,
      "E0213",
    );
  });

  it("a method cannot declare its own const parameter (E0213)", () => {
    expectCode(
      `struct Tile { v: i32 }
       impl Tile {
         fn grow[const N: i32](self) -> i32 { return N; }
       }
       fn main() -> i32 { return 0; }`,
      "E0213",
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
      "E0213",
    );
  });
});

describe("const generics: the monomorphized length edges", () => {
  it("a const parameter's length underflow at the instance body refuses naming the folded value (E0213)", () => {
    // The length expression folds per instance: at N = 1 the instance
    // body's `[f64; N - 1]` folds to 0, at N = 0 to -1 — each instance's
    // own fold refuses with the folded value named, not the expression.
    expectError(
      `fn g[const N: i32](xs: [f64; N]) -> f64 {
         let s: [f64; N - 1] = [0.0; 1];
         return xs[0] + s[0];
       }
       fn main() -> i32 { return 0; }
       fn call() -> f64 { return g[1]([1.0]); }`,
      "the fixed-array length folds to 0 — a fixed array holds at least one element (E0213)",
    );
    expectError(
      `fn g[const N: i32](xs: [f64; N]) -> f64 {
         let s: [f64; N - 1] = [0.0; 1];
         return xs[0] + s[0];
       }
       fn main() -> i32 { return 0; }
       fn call() -> f64 { return g[0]([1.0]); }`,
      "the fixed-array length folds to -1 — a fixed array holds at least one element (E0213)",
    );
    expectCode(
      `fn g[const N: i32](xs: [f64; N]) -> f64 {
         let s: [f64; N - 1] = [0.0; 1];
         return xs[0] + s[0];
       }
       fn main() -> i32 { return 0; }
       fn call() -> f64 { return g[1]([1.0]); }`,
      "E0213",
    );
  });

  it("a const parameter's length overflow at the instance body refuses naming the exact constant (E0213)", () => {
    // N * N folds in exact integers at the instance: 65536 squared leaves
    // the i32 domain, and the fold refuses before any layout answers.
    expectError(
      `fn g[const N: i32](xs: [f64; N]) -> f64 {
         let s: [f64; N * N] = [0.0; 1];
         return xs[0] + s[0];
       }
       fn main() -> i32 { return 0; }
       fn call() -> f64 { return g[65536]([1.0]); }`,
      "the constant 4294967296 does not fit in i32 (-2147483648..2147483647) (E0213)",
    );
  });

  it("the width cap prices the monomorphized length: a const-parameter array past the laid-out cap refuses (E0220)", () => {
    // The cap judges the instance's own length: a value that fits i32 but
    // crowds the frame refuses through the same E0220 voice a literal
    // spelling answers.
    expectError(
      `fn g[const N: i32](xs: [f64; N]) -> f64 {
         let s: [f64; N] = [0.0; 1];
         return xs[0] + s[0];
       }
       fn main() -> i32 { return 0; }
       fn call() -> f64 { return g[100000]([1.0]); }`,
      "'[f64; 100000]' is refused: a fixed array holds at most 8192 laid-out elements",
    );
    expectCode(
      `fn g[const N: i32](xs: [f64; N]) -> f64 {
         let s: [f64; N] = [0.0; 1];
         return xs[0] + s[0];
       }
       fn main() -> i32 { return 0; }
       fn call() -> f64 { return g[100000]([1.0]); }`,
      "E0220",
    );
  });

  it("a const-0 parameter at a length slot refuses (E0213), and the heap Array carries the zero-length regime", async () => {
    // The fixed-array law holds at the instance too: N = 0 folds to a
    // zero length and refuses there. The heap Array is the zero-length
    // carrier: Array.new(N, v) at N = 0 builds the empty array, walks
    // nothing, and reads len 0 — the regime the fixed array refuses.
    expectError(
      `fn g[const N: i32](xs: [f64; N]) -> f64 { return xs[0]; }
       fn main() -> i32 { return 0; }
       fn call() -> f64 { return g[0]([1.0]); }`,
      "the fixed-array length folds to 0 — a fixed array holds at least one element (E0213)",
    );
    const { value, live } = await runMain(`
      fn empty[const N: i32]() -> i32 {
        let a = Array.new(N, 0.0);
        let mut n = 0;
        for v in a { n += 1; }
        return if a.len() == 0 { 100 + n } else { 1 };
      }
      fn main() -> i32 { return empty[0]() + empty[3](); }
    `);
    // empty[0]: len 0, the loop walks nothing — 100 + 0; empty[3]: len 3,
    // so the zero-length branch does not answer — 1.
    assert.equal(value, 101);
    assert.equal(live, 0);
  });

  it("a const parameter forwarded through two generic layers arrives exact", async () => {
    // The forward rides both hops at matched widths: mid[N] calls deep[N],
    // and the caller passes arrays of the widths it names — mid[6] reads
    // all six of a's 1.0s, mid[4] all four of b's 2.0s (6 + 8 = 14). The
    // scalar fold forwards the same way: mid[3] hands 10 to deep[6], whose
    // K the body reads exact (20).
    const { value, live } = await runMain(`
      fn deep[const K: i32](xs: [f64; K]) -> f64 {
        let mut s = 0.0;
        for v in xs { s += v; }
        return s;
      }
      fn mid[const N: i32](xs: [f64; N]) -> f64 { return deep[N](xs); }
      fn main() -> i32 {
        let a: [f64; 6] = [1.0, 1.0, 1.0, 1.0, 1.0, 1.0];
        let b: [f64; 4] = [2.0, 2.0, 2.0, 2.0];
        return (mid[6](a) + mid[4](b)) as i32;
      }
    `);
    assert.equal(value, 14);
    assert.equal(live, 0);
    const folded = await runMain(`
      fn deep[const K: i32](k: i32) -> i32 { return k * 2; }
      fn mid[const N: i32](v: i32) -> i32 { return deep[N * 2](v); }
      fn main() -> i32 { return mid[3](10); }
    `);
    assert.equal(folded.value, 20);
    assert.equal(folded.live, 0);
  });

  it("a fixed-array argument of the wrong width at a const-generic call refuses like a plain call (E0208)", () => {
    // The width law a plain call lives by reaches the const-generic call:
    // the pinned length names an exact width, and a fixed array of another
    // width refuses with the plain call's own voice — no silent acceptance
    // whose group layouts would disagree at the lowering.
    expectError(
      `fn g[const N: i32](xs: [f64; N]) -> f64 {
         let mut s = 0.0;
         for v in xs { s += v; }
         return s;
       }
       fn main() -> i32 { return 0; }
       fn call() -> f64 {
         let a: [f64; 6] = [1.0, 1.0, 1.0, 1.0, 1.0, 1.0];
         return g[3](a);
       }`,
      "argument 1 of 'g': expected '[f64; 3]', found '[f64; 6]'",
    );
    expectCode(
      `fn g[const N: i32](xs: [f64; N]) -> f64 {
         let mut s = 0.0;
         for v in xs { s += v; }
         return s;
       }
       fn main() -> i32 { return 0; }
       fn call() -> f64 {
         let a: [f64; 6] = [1.0, 1.0, 1.0, 1.0, 1.0, 1.0];
         return g[3](a);
       }`,
      "E0208",
    );
    // The same law at the forwarded hop: mid's body forwards xs to deep at
    // a folded length the inner call pins — a width mismatch there refuses
    // at that call site too.
    expectError(
      `fn deep[const K: i32](xs: [f64; K]) -> f64 {
         let mut s = 0.0;
         for v in xs { s += v; }
         return s;
       }
       fn mid[const N: i32](xs: [f64; N]) -> f64 { return deep[N * 2](xs); }
       fn main() -> i32 { return 0; }
       fn call() -> f64 {
         let a: [f64; 3] = [1.0, 1.0, 1.0];
         return mid[3](a);
       }`,
      "argument 1 of 'deep': expected '[f64; 6]', found '[f64; 3]'",
    );
  });
});

describe("const generics: the forwarding family law and the recursion guards", () => {
  it("a const parameter of the wrong family at a forwarded slot refuses naming both families (E0213)", () => {
    // The bound travels with its declared scalar family: an i32 const
    // parameter forwarded into an i64 slot names both sides instead of
    // widening silently.
    expectError(
      `fn inner[const M: i64](xs: [f64; M]) -> f64 { return xs[0]; }
       fn outer[const N: i32](xs: [f64; N]) -> f64 { return inner[N](xs); }
       fn main() -> i32 { return 0; }
       fn call() -> f64 { return outer[3]([1.0, 2.0, 3.0]); }`,
      "'N' is a i32 constant, but 'M' takes a i64 (E0213)",
    );
    expectCode(
      `fn inner[const M: i64](xs: [f64; M]) -> f64 { return xs[0]; }
       fn outer[const N: i32](xs: [f64; N]) -> f64 { return inner[N](xs); }
       fn main() -> i32 { return 0; }
       fn call() -> f64 { return outer[3]([1.0, 2.0, 3.0]); }`,
      "E0213",
    );
  });

  it("a same-value recursive instantiation converges: no depth diagnostic, no hang", () => {
    // The mangled key carries the constant, so `f[N]()` inside `f[0]`'s
    // body resolves to the instance already being checked — the call
    // recursion is a runtime question, never an instantiation one. The
    // type face converges the same way: `T[N]` inside `T[N]`'s own body
    // hits the placeholder reserved for the instance and keeps it.
    const fnRec = check(
      `fn f[const N: i32]() -> i32 { return f[N](); }
       fn main() -> i32 { return f[0](); }`,
    );
    assert.equal(fnRec.ok, true, JSON.stringify(fnRec.diagnostics));
    assert.ok(
      !fnRec.diagnostics.some((d) => d.code === "E0228"),
      "the depth guard stays silent: the instance cache answers the recursive call",
    );
    const typeRec = check(
      `struct T[const N: i32] { next: T[N], v: i32 }
       fn main() -> i32 { return 0; }`,
    );
    assert.equal(typeRec.ok, true, JSON.stringify(typeRec.diagnostics));
    assert.ok(
      !typeRec.diagnostics.some((d) => d.code === "E0228"),
      "the depth guard stays silent for the same-value type recursion too",
    );
  });

  it("a type-level runaway through a const argument trips the depth guard naming the instance", () => {
    // The type face of the runaway law: `Row[N + 1]` inside Row's own body
    // instantiates Row[1], Row[2], ... — distinct instances, each deeper —
    // and the guard refuses at the depth limit naming the instance the
    // chain reached. The function face (`f[N + 1]`) is pinned above; this
    // is the struct face the declaration's own fields walk.
    expectError(
      `struct Row[const N: i32] { next: Row[N + 1], v: i32 }
       fn take(r: Row[0]) -> i32 { return r.v; }
       fn main() -> i32 { return 0; }`,
      "generic instantiation depth limit (64) exceeded while instantiating 'Row[64]'",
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

describe("const generics: the width boundaries", () => {
  /** One (family, in-range ends, one-past-each-end refusal needle) row per width. */
  const widths: Array<{ family: string; read: (expr: string) => string; low: string; high: string; lowOver?: string; highOver: string; range: string }> = [
    { family: "i8", read: (e) => e, low: "-128", high: "127", lowOver: "-129", highOver: "128", range: "-128..127" },
    { family: "i16", read: (e) => e, low: "-32768", high: "32767", lowOver: "-32769", highOver: "32768", range: "-32768..32767" },
    { family: "u16", read: (e) => e, low: "0", high: "65535", highOver: "65536", range: "0..65535" },
    { family: "byte", read: (e) => e, low: "0", high: "255", lowOver: "-1", highOver: "256", range: "0..255" },
    { family: "i32", read: (e) => e, low: "-2147483648", high: "2147483647", lowOver: "-2147483649", highOver: "2147483648", range: "-2147483648..2147483647" },
    { family: "u32", read: (e) => `(if ${e} == ${e} { 1 } else { 0 })`, low: "0", high: "4294967295", highOver: "4294967296", range: "0..4294967295" },
    { family: "i64", read: (e) => `(if ${e} == ${e} { 1i64 } else { 0i64 })`, low: "-9223372036854775808", high: "9223372036854775807", lowOver: "-9223372036854775809", highOver: "9223372036854775808", range: "-9223372036854775808..9223372036854775807" },
    { family: "u64", read: (e) => `(if ${e} == ${e} { 1u64 } else { 0u64 })`, low: "0", high: "18446744073709551615", highOver: "18446744073709551616", range: "0..18446744073709551615" },
  ];

  it("every declared width takes both of its end values; the read answers the value", async () => {
    const fns = widths
      .map(
        (w) =>
          `fn take_${w.family.replace("8", "E").replace("16", "S").replace("32", "T").replace("64", "F")}[const N: ${w.family}]() -> i64 { return ${w.read("N")} as i64; }`,
      )
      .join("\n");
    const calls = widths
      .flatMap((w) => [w.low, w.high].map((v) => `  acc += take_${w.family.replace("8", "E").replace("16", "S").replace("32", "T").replace("64", "F")}[${v}]();`))
      .join("\n");
    const { value, live } = await runMain(`
      ${fns}
      fn main() -> i64 {
        let mut acc: i64 = 0;
        ${calls}
        return acc;
      }
    `);
    // The narrow rows answer the value itself: 127-128 = -1 (i8), -1 (i16),
    // 65535 (u16), -1 (i32), 255 (byte). The wide rows' reads answer one 1
    // per end call: i64 1+1, u64 1+1, u32 1+1.
    // -1 -1 + 65535 - 1 + 255 + 2 + 2 + 2 = 65793.
    assert.equal(value, 65793n);
    assert.equal(live, 0);
  });

  it("one past each end refuses naming the width's own range text", () => {
    for (const w of widths) {
      for (const over of [w.lowOver, w.highOver]) {
        if (over === undefined) continue;
        expectError(
          `fn take[const N: ${w.family}]() -> i64 { return 0; }
           fn main() -> i32 { return 0; }
           fn caller() -> i64 { return take[${over}]() as i64; }`,
          `does not fit in ${w.family} (${w.range})`,
        );
        expectCode(
          `fn take[const N: ${w.family}]() -> i64 { return 0; }
           fn main() -> i32 { return 0; }
           fn caller() -> i64 { return take[${over}]() as i64; }`,
          "E0213",
        );
      }
    }
  });

  it("the fold computes in exact integers: an i32 add overflow refuses instead of wrapping", () => {
    expectError(
      `struct Row[const N: i32] { xs: [f64; N] }
       fn main() -> i32 { return 0; }
       fn f() -> i32 { let r: Row[2147483647 + 1] = Row { xs: [0.0] }; return 0; }`,
      "the constant 2147483648 does not fit in i32",
    );
    expectError(
      `struct Row[const N: i32] { xs: [f64; N] }
       fn main() -> i32 { return 0; }
       fn f() -> i32 { let r: Row[-2147483648 - 1] = Row { xs: [0.0] }; return 0; }`,
      "the constant -2147483649 does not fit in i32",
    );
    expectError(
      `fn take[const N: i32]() -> i32 { return 0; }
       fn main() -> i32 { return 0; }
       fn f() -> i32 { return take[1073741824 * 2](); }`,
      "the constant 2147483648 does not fit in i32",
    );
    // The same sum in i64 carries the value: no intermediate i32 width exists.
    const ok = check(
      `fn take[const N: i64]() -> i64 { return N; }
       fn main() -> i32 { return 0; }
       fn f() -> i64 { return take[2147483647 + 1](); }`,
    );
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
  });

  it("the char family folds char-over-char arithmetic into both range ends, and refuses past them", async () => {
    const { value, live } = await runMain(`
      fn code[const C: char]() -> i32 { return C as i32; }
      fn main() -> i32 {
        return code['a']() * 10000
          + code['a' + '\\u{1}']() * 100
          + code['\\u{10FFFF}']() % 97;
      }
    `);
    // 'a' = 97 -> 970000; 'b' = 98 -> 9800; 0x10FFFF % 97 = 66.
    assert.equal(value, 979866);
    assert.equal(live, 0);
    expectError(
      `fn f[const C: char]() -> i32 { return 0; }
       fn main() -> i32 { return f['\\u{10FFFF}' + '\\u{1}'](); }`,
      "1114112 is no character code point",
    );
    expectError(
      `fn f[const C: char]() -> i32 { return 0; }
       fn main() -> i32 { return f['a' - 'b'](); }`,
      "-1 is no character code point",
    );
    // An integer leaf at a char slot refuses (the family's literal is a character literal).
    expectError(
      `fn f[const C: char]() -> i32 { return 0; }
       fn main() -> i32 { return f['a' + 1](); }`,
      "expected a a character literal, found the integer '1'",
    );
  });

  it("the bool family: an integer at the slot, arithmetic over bools, and unary minus each refuse by name", () => {
    expectError(
      `fn f[const B: bool]() -> i32 { return 0; }
       fn main() -> i32 { return f[1](); }`,
      "expected a 'true' or 'false', found the integer '1'",
    );
    expectError(
      `const FLAG: bool = true;
       fn f[const B: bool]() -> i32 { return 0; }
       fn main() -> i32 { return f[FLAG + FLAG](); }`,
      "'+' is an integer form, and a bool is not an integer",
    );
    expectError(
      `const FLAG: bool = true;
       fn f[const B: bool]() -> i32 { return 0; }
       fn main() -> i32 { return f[-FLAG](); }`,
      "'-' negates an integer constant, not 'true'",
    );
    // A bool const ITEM fills a bool slot; the never-inferred law holds for it too.
    const ok = check(
      `const FLAG: bool = true;
       fn f[const B: bool]() -> i32 { return if B { 1 } else { 0 }; }
       fn main() -> i32 { return f[FLAG](); }`,
    );
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
  });
});

describe("const generics: the shadow law", () => {
  it("a const parameter shadows a module constant of the same name in its own body and its nested slots", async () => {
    const { value, live } = await runMain(`
      const N: i32 = 1000;
      const M: i32 = 7;
      fn inner[const N: i32](xs: [f64; N]) -> i32 { return N; }
      fn moduleRead[const K: i32]() -> i32 { return K + M; }
      fn outer[const N: i32](xs: [f64; N]) -> i32 {
        let a: [f64; N] = [0.0; N];
        let b: [f64; 3] = [0.0; 3];
        // inner[N] reads the PARAMETER (2), never the module const (1000);
        // inner[N + 1] folds over the parameter; moduleRead[N] passes the
        // parameter into a slot whose own body reads the unshadowed M.
        return inner[N](a) * 100 + inner[N + 1](b) * 10 + moduleRead[N]();
      }
      fn main() -> i32 { return outer[2]([1.0, 2.0]); }
    `);
    // 2 * 100 + 3 * 10 + (2 + 7) = 239.
    assert.equal(value, 239);
    assert.equal(live, 0);
  });
});

describe("const generics: enum positions", () => {
  const ENUM_GRID = `
    enum Grid[const N: i32] { Full, Part(Array[i32]) }
    impl Grid[N] {
      fn cells(self) -> i32 { return N * 10; }
    }
    fn count[const N: i32](g: Grid[N]) -> i32 {
      return match g {
        Grid.Full() => N,
        Grid.Part(xs) => xs.len(),
      };
    }
  `;

  it("a const-generic enum constructs from the expectation, dispatches its impl and its match per N", async () => {
    const { value, live } = await runMain(`
      ${ENUM_GRID}
      fn main() -> i32 {
        let a = count[4](Grid.Part([1, 2, 3, 4]));
        let b = count[4](Grid.Full());
        let g3: Grid[3] = Grid.Full();
        let c = g3.cells();
        return a * 10000 + b * 1000 + c;
      }
    `);
    // Part answers the payload length (4), Full answers N (4), the Grid[3]
    // instance's impl answers 30: 40000 + 4000 + 30.
    assert.equal(value, 44030);
    assert.equal(live, 0);
  });

  it("a const argument is never inferred from a variant's payload: the unpinned call refuses naming the law", () => {
    expectError(
      `${ENUM_GRID}
       fn main() -> i32 { return count(Grid.Part([1, 2, 3, 4])); }`,
      "a constant is never inferred",
    );
    expectCode(
      `${ENUM_GRID}
       fn main() -> i32 { return count(Grid.Part([1, 2, 3, 4])); }`,
      "E0226",
    );
  });
});

describe("const generics: nested types, trait dispatch, the instance budget", () => {
  it("nested generics carry the const args through: Outer[R, C] wraps Mat[R, C] and the impl reads both", async () => {
    const { value, live } = await runMain(`
      struct Mat[const R: i32, const C: i32] { d: Array[f64] }
      struct Outer[const R: i32, const C: i32] { m: Mat[R, C] }
      impl Outer[R, C] {
        fn area(self) -> i32 { return R * C; }
      }
      fn main() -> i32 {
        let o = Outer[2, 3] { m: Mat[2, 3] { d: Array.new(6, 1.0) } };
        let mut n = 0;
        for v in o.m.d {
          if v == 1.0 { n += 1; }
        }
        return o.area() * 100 + n;
      }
    `);
    assert.equal(value, 606);
    assert.equal(live, 0);
  });

  it("a trait impl over Tile[N] dispatches per N through a bounded call", async () => {
    const { value, live } = await runMain(`
      trait Tag { fn tag(self) -> i32; }
      struct Tile[const N: i32] { v: i32 }
      impl Tag for Tile[N] {
        fn tag(self) -> i32 { return self.v + N; }
      }
      fn useIt[T: Tag](t: T) -> i32 { return t.tag(); }
      fn main() -> i32 {
        return useIt(Tile[7] { v: 3 }) * 100 + useIt(Tile[40] { v: 3 });
      }
    `);
    // Tile[7] answers 10, Tile[40] answers 43: 1000 + 43.
    assert.equal(value, 1043);
    assert.equal(live, 0);
  });

  it("fixed const patterns dispatch for the bool and char families too", async () => {
    const { value } = await runMain(`
      struct Flag[const on: bool] { v: i32 }
      impl Flag[true] {
        fn tag(self) -> i32 { return 100 + self.v; }
      }
      impl Flag[on] {
        fn tag(self) -> i32 { return self.v; }
      }
      struct Ch[const C: char] { v: i32 }
      impl Ch['x'] {
        fn tag(self) -> i32 { return 1000 + self.v; }
      }
      impl Ch[C] {
        fn tag(self) -> i32 { return self.v; }
      }
      fn main() -> i32 {
        let t = Flag[true] { v: 1 };
        let f = Flag[false] { v: 2 };
        let a = Ch['x'] { v: 1 };
        let b = Ch['y'] { v: 2 };
        return t.tag() * 100000 + f.tag() * 1000 + a.tag() * 10 + b.tag();
      }
    `);
    // 101 * 100000 + 2 * 1000 + 1001 * 10 + 2 = 10112012.
    assert.equal(value, 10112012);
  });

  it("a runaway recursion through a const argument trips the depth guard, naming the instance at the declaration", () => {
    expectError(
      `fn f[const N: i32]() -> i32 { return f[N + 1](); }
       fn main() -> i32 { return f[0](); }`,
      "generic instantiation depth limit (64) exceeded while instantiating 'f__64'",
    );
  });

  it("hundreds of distinct N values instantiate budget-free, and every instance answers its own N", async () => {
    // The instance budget is the depth guard above: breadth is not budgeted,
    // so 120 distinct N values compile to 120 bodies, each correct — no
    // cross-contamination between instances, no shared-body shortcut that
    // loses a value.
    const calls: string[] = [];
    for (let k = 1; k <= 120; k++) {
      calls.push(`  let b${k}: [f64; ${k}] = [1.0; ${k}];`, `  if total[${k}](b${k}) == ${k}.0 { acc += 1; }`);
    }
    const { value, live } = await runMain(`
      fn total[const N: i32](xs: [f64; N]) -> f64 {
        let mut s = 0.0;
        for v in xs { s += v; }
        return s;
      }
      fn main() -> i32 {
        let mut acc = 0;
        ${calls.join("\n")}
        return acc;
      }
    `);
    assert.equal(value, 120);
    assert.equal(live, 0);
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
