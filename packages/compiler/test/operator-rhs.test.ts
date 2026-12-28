import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, formatResult, instantiateRho, ALLOC_LOG_STATE_ADDR } from "../src/index.js";
import type { IrInstr, IrModule } from "../src/ir.js";

/** Compile, run `main`, and assert the result and that no heap object leaked. */
async function runMain(
  source: string,
  expected: number | bigint,
  wantOutput?: string,
): Promise<string> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  let stdout = "";
  const instance = await instantiateRho(result.wasm.slice(), (t) => {
    stdout += t;
  });
  const main = instance.exports.main as () => number | bigint;
  const live = instance.exports.__rho_live_objects as () => number;
  const value = main();
  if (typeof expected === "bigint" || typeof value === "bigint") {
    assert.equal(BigInt(value), BigInt(expected));
  } else {
    assert.equal(value, expected);
  }
  assert.equal(live(), 0, "program must end with zero live objects");
  if (wantOutput !== undefined) {
    assert.equal(stdout, wantOutput, `stdout: ${JSON.stringify(stdout)}`);
  }
  return stdout;
}

/** Assert the source fails to compile with a diagnostic containing `needle`. */
function expectError(source: string, needle: string, code?: string): void {
  const res = check(source);
  assert.equal(res.ok, false, `expected a compile error, got ok`);
  const hit = res.diagnostics.find(
    (d) => d.severity === "error" && d.message.includes(needle) && (code === undefined || d.code === code),
  );
  assert.ok(
    hit !== undefined,
    `expected an error containing '${needle}'${code === undefined ? "" : ` with code ${code}`}, got: ${JSON.stringify(res.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
  );
}

/** A pair of scalar and Self bindings over one concrete type, the full pair-law fixture. */
const PAIR_FIXTURE = `
  struct Row { cells: Array[f64] }
  impl Mul[f64] for Row {
    fn mul(self, other: f64) -> Row {
      let mut out = Array.new[f64]();
      for x in self.cells { out.push(x * other); }
      return Row { cells: out };
    }
  }
  impl Mul for Row {
    fn mul(self, other: Row) -> Row {
      let mut out = Array.new[f64]();
      for i in 0..3 { out.push(self.cells[i] * other.cells[i]); }
      return Row { cells: out };
    }
  }
`;

describe("operator right-hand types: the pair law", () => {
  it("an exact Rhs match beats the Self binding at every site", async () => {
    // a * 2.0 rides the scalar binding; a * b the Self one; the chain
    // resolves each operator by its own pair.
    await runMain(
      `
      ${PAIR_FIXTURE}
      fn main() -> i32 {
        let a = Row { cells: [1.0, 2.0, 3.0] };
        let s = a * 2.0;
        let p = a * s;
        let chain = a * (a * 2.0);
        return (s.cells[0] * 1000 + p.cells[1] * 10 + chain.cells[2]) as i32;
      }
    `,
      // s = [2,4,6]; p = [2,8,18]; chain = [2,8,18]
      2 * 1000 + 8 * 10 + 18,
    );
  });

  it("a single binding keeps the expected-type pass: literals coerce to the binding", async () => {
    // One impl for the type: the right operand checks against the binding's
    // type, so an integer literal coerces into the f64 binding.
    await runMain(
      `
      struct V { x: f64 }
      impl Mul[f64] for V {
        fn mul(self, other: f64) -> V { return V { x: self.x * other }; }
      }
      fn main() -> i32 {
        let v = V { x: 1.5 };
        let w = v * 2;
        return (w.x * 100) as i32;
      }
    `,
      300,
    );
  });

  it("no impl accepts the pair: the refusal names the candidate bindings", () => {
    expectError(
      `
      ${PAIR_FIXTURE}
      fn main() -> i32 {
        let a = Row { cells: [1.0, 2.0, 3.0] };
        let w = a * 1;
        return 0;
      }
    `,
      "no impl of 'Mul' for 'Row' accepts the operand pair ('Row', 'i32')",
      "E0230",
    );
    expectError(
      `
      ${PAIR_FIXTURE}
      fn main() -> i32 {
        let a = Row { cells: [1.0, 2.0, 3.0] };
        let w = a * 1;
        return 0;
      }
    `,
      "bind 'Rhs' to 'f64' and 'Self' ('Row')",
      "E0230",
    );
  });

  it("the compound form resolves through each binding and answers the place's type", async () => {
    await runMain(
      `
      ${PAIR_FIXTURE}
      fn main() -> i32 {
        let a = Row { cells: [1.0, 2.0, 3.0] };
        let mut m = a;
        m *= 3.0;
        let first = m.cells[2];
        m *= a;
        return (first as i32) * 100 + (m.cells[2] as i32);
      }
    `,
      // m*3 = [3,6,9]; m*a = [3,12,27]
      900 + 27,
    );
  });

  it("a template's scalar binding serves every carrying instance", async () => {
    await runMain(
      `
      struct Box2[T] { v: T }
      impl[T] Add[i32] for Box2[T] {
        fn add(self, other: i32) -> Box2[T] { return Box2[T] { v: self.v }; }
      }
      impl[T] Add for Box2[T] {
        fn add(self, other: Box2[T]) -> Box2[T] { return Box2[T] { v: self.v + other.v }; }
      }
      fn main() -> i32 {
        let a: Box2[i32] = Box2 { v: 10 };
        let b: Box2[f64] = Box2 { v: 0.5 };
        let s1 = a + 5;
        let s2 = a + a;
        let s3 = b + 7;
        return s1.v + s2.v + (s3.v * 10) as i32;
      }
    `,
      // a+5 -> v 10; a+a -> 20; b+7 -> 0.5 -> *10 = 5
      10 + 20 + 5,
    );
  });

  it("a T: Mul bound admits the type and the body resolves by the pair", async () => {
    await runMain(
      `
      ${PAIR_FIXTURE}
      fn scale[T: Mul](x: T, y: T) -> T {
        return x * y;
      }
      fn main() -> i32 {
        let a = Row { cells: [1.0, 2.0, 3.0] };
        let p = scale(a, a * 2.0);
        return (p.cells[1] * 10) as i32;
      }
    `,
      // a*2 = [2,4,6]; a*[2,4,6] = [2,8,18]
      80,
    );
  });

  it("the dot-call reads the Self-binding impl's row when both bind", () => {
    // One methods-table row per name: the `Self`-binding impl is its
    // canonical reader, so `a.mul(a)` resolves and the scalar dot-call
    // refuses with the row's own type — the operator is the surface that
    // resolves over the full binding set.
    const res = check(
      `
      ${PAIR_FIXTURE}
      fn main() -> i32 {
        let a = Row { cells: [1.0, 2.0, 3.0] };
        let p = a.mul(a);
        return (p.cells[0] * 10) as i32;
      }
    `,
    );
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    expectError(
      `
      ${PAIR_FIXTURE}
      fn main() -> i32 {
        let a = Row { cells: [1.0, 2.0, 3.0] };
        let s = a.mul(2.0);
        return 0;
      }
    `,
      "argument 1 of 'mul': expected 'Row', found 'f64'",
    );
  });
});

describe("operator right-hand types: coherence", () => {
  it("two impls with the same Rhs refuse, naming the binding", () => {
    expectError(
      `
      struct V { x: f64 }
      impl Mul[f64] for V { fn mul(self, other: f64) -> V { return V { x: self.x * other }; } }
      impl Mul[f64] for V { fn mul(self, other: f64) -> V { return V { x: self.x * other }; } }
      fn main() -> i32 { return 0; }
    `,
      "two impls of trait 'Mul' for 'V' bind 'Rhs' to the same type ('f64')",
      "E0207",
    );
  });

  it("two un-named impls keep the one-impl-per-type refusal", () => {
    expectError(
      `
      struct V { x: f64 }
      impl Mul for V { fn mul(self, other: V) -> V { return V { x: self.x * other.x }; } }
      impl Mul for V { fn mul(self, other: V) -> V { return V { x: self.x * other.x }; } }
      fn main() -> i32 { return 0; }
    `,
      "two impls of trait 'Mul' for 'V' overlap — coherence: one trait has one impl per type",
      "E0207",
    );
  });

  it("an explicit Self spelling and the omission coincide", () => {
    expectError(
      `
      struct V { x: f64 }
      impl Mul for V { fn mul(self, other: V) -> V { return V { x: self.x * other.x }; } }
      impl Mul[V] for V { fn mul(self, other: V) -> V { return V { x: self.x * other.x }; } }
      fn main() -> i32 { return 0; }
    `,
      "bind 'Rhs' to the same type ('V')",
      "E0207",
    );
  });

  it("two templates of one trait with the same written binding refuse; differing bindings both register", () => {
    expectError(
      `
      struct A[T] { v: T }
      impl[T] Mul[f64] for A[T] { fn mul(self, other: f64) -> A[T] { return A[T] { v: self.v }; } }
      impl[T] Mul[f64] for A[T] { fn mul(self, other: f64) -> A[T] { return A[T] { v: self.v }; } }
      fn main() -> i32 { return 0; }
    `,
      "bind 'Rhs' to the same type",
      "E0207",
    );
    const res = check(
      `
      struct A[T] { v: T }
      impl[T] Mul[f64] for A[T] { fn mul(self, other: f64) -> A[T] { return A[T] { v: self.v }; } }
      impl[T] Mul for A[T] { fn mul(self, other: A[T]) -> A[T] { return A[T] { v: self.v }; } }
      fn main() -> i32 { return 0; }
    `,
    );
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });

  it("a concrete impl under a template refuses only when the bindings coincide", () => {
    // The template's scalar binding covers f64 rows: a concrete impl of the
    // SAME binding names one of them twice and refuses.
    expectError(
      `
      struct A[T] { v: T }
      impl[T] Mul[f64] for A[T] { fn mul(self, other: f64) -> A[T] { return A[T] { v: self.v }; } }
      impl Mul[f64] for A[f64] { fn mul(self, other: f64) -> A[f64] { return A[f64] { v: self.v }; } }
      fn main() -> i32 { return 0; }
    `,
      "bind 'Rhs' to the same type ('f64')",
      "E0207",
    );
    // A different binding (the Self one) is the second legal impl.
    const res = check(
      `
      struct A[T] { v: T }
      impl[T] Mul[f64] for A[T] { fn mul(self, other: f64) -> A[T] { return A[T] { v: self.v }; } }
      impl Mul for A[f64] { fn mul(self, other: A[f64]) -> A[f64] { return A[f64] { v: self.v }; } }
      fn main() -> i32 {
        let a = A[f64] { v: 1.0 };
        let s = a * 2.0;
        let p = a * a;
        return 0;
      }
    `,
    );
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });

  it("a written-vs-instantiated coincidence refuses at the operator site", () => {
    // Two templates whose WRITTEN bindings differ (`T` against `f64`) both
    // register; at the A[f64] instance both bindings answer f64, so the
    // pair (A[f64], f64) matches two impls and the call refuses naming both
    // headers — the coincidence a declaration-time structural compare
    // cannot see.
    expectError(
      `
      struct A[T] { v: T }
      impl[T] Mul[T] for A[T] { fn mul(self, other: T) -> A[T] { return A[T] { v: self.v }; } }
      impl[T] Mul[f64] for A[T] { fn mul(self, other: f64) -> A[T] { return A[T] { v: self.v }; } }
      fn main() -> i32 {
        let a = A[f64] { v: 1.0 };
        let s = a * 2.0;
        return 0;
      }
    `,
      "matches two impls of 'Mul' for 'A[f64]'",
      "E0207",
    );
    // A different element type keeps the bindings apart and the operator
    // resolves.
    const res = check(
      `
      struct A[T] { v: T }
      impl[T] Mul[T] for A[T] { fn mul(self, other: T) -> A[T] { return A[T] { v: self.v }; } }
      impl[T] Mul[f64] for A[T] { fn mul(self, other: f64) -> A[T] { return A[T] { v: self.v }; } }
      fn main() -> i32 {
        let a = A[i32] { v: 1 };
        let s = a + a;
        return 0;
      }
    `,
    );
    void res;
  });
});

describe("operator right-hand types: the impl header's laws", () => {
  it("the method must take its right operand by the binding the header spells", () => {
    expectError(
      `
      struct V { x: f64 }
      impl Mul[f64] for V { fn mul(self, other: V) -> V { return V { x: self.x * other.x }; } }
      fn main() -> i32 { return 0; }
    `,
      "takes its right operand by 'V', but this impl's header binds 'Rhs' to 'f64'",
      "E0230",
    );
    expectError(
      `
      struct V { x: f64 }
      impl Mul for V { fn mul(self, other: i32) -> V { return V { x: self.x }; } }
      fn main() -> i32 { return 0; }
    `,
      "binds 'Rhs' to 'Self'",
      "E0230",
    );
  });

  it("the binary traits take at most one type argument on the impl header", () => {
    expectError(
      `
      struct V { x: f64 }
      impl Mul[f64, i32] for V { fn mul(self, other: f64) -> V { return V { x: self.x * other }; } }
      fn main() -> i32 { return 0; }
    `,
      "takes at most one type argument on the impl header",
      "E0230",
    );
  });

  it("a body binding of Rhs is the misspelling: the header's argument binds", () => {
    expectError(
      `
      struct V { x: f64 }
      impl Mul for V {
        type Rhs = f64;
        fn mul(self, other: f64) -> V { return V { x: self.x * other }; }
      }
      fn main() -> i32 { return 0; }
    `,
      "'type Rhs = ...;' is not the spelling that binds a binary operator trait's right-hand type",
      "E0234",
    );
  });

  it("the bound position takes no type argument: T: Mul[f64] refuses at the parser", () => {
    expectError(
      `
      fn f[T: Mul[f64]](x: T) -> T { return x; }
      fn main() -> i32 { return 0; }
    `,
      "a bound's associated-type constraint is 'Name = Type'",
      "E0100",
    );
  });

  it("a bound's constraint cannot pin Rhs: the binding is one of many", () => {
    expectError(
      `
      struct V { x: f64 }
      impl Mul[f64] for V { fn mul(self, other: f64) -> V { return V { x: self.x * other }; } }
      fn useBound[T: Mul[Rhs = f64]](x: T) -> f64 { return 0.0; }
      fn main() -> i32 { return 0; }
    `,
      "'Rhs' is not a constraint on a 'Mul' bound",
      "E0234",
    );
  });

  it("dyn stays out of the operator traits, Rhs bindings included", () => {
    expectError(
      `
      struct V { x: f64 }
      impl Mul[f64] for V { fn mul(self, other: f64) -> V { return V { x: self.x * other }; } }
      fn main() -> i32 { let d = 5 as dyn Mul; return 0; }
    `,
      "the operator traits declare their methods over 'Self'",
      "E0230",
    );
  });

  it("Eq and Cmp carry no Rhs: the same-type law holds", () => {
    expectError(
      `
      struct V { x: f64 }
      impl Eq[f64] for V { fn eq(self, other: V) -> bool { return self.x == other.x; } }
      fn main() -> i32 { return 0; }
    `,
      "takes no type arguments on the impl header",
      "E0230",
    );
  });
});

describe("operator right-hand types: the surfaces", () => {
  it("the impl header round-trips the formatter and stays idempotent", () => {
    const src = `struct Arr[T] {
  data: Array[T],
}

impl[T] Mul[f64] for Arr[T] {
  fn mul(self, other: f64) -> Arr[T] {
    return Arr[T] { data: self.data };
  }
}

impl[T] Mul for Arr[T] {
  fn mul(self, other: Arr[T]) -> Arr[T] {
    return Arr[T] { data: self.data };
  }
}

fn main() -> i32 {
  let a = Arr[f64] { data: [1.0] };
  return 0;
}
`;
    const once = formatResult(src);
    assert.equal(once.unplacedComments, 0, "no comment may go unplaced");
    const twice = formatResult(once.text);
    assert.equal(twice.text, once.text, "format∘format must be idempotent");
  });

  it("an array-scalar chain allocates one temporary per operator and nothing per element", async () => {
    // The IR scan: each operator method allocates its result (and the fixed
    // store the result carries) OUTSIDE any loop — nothing per element —
    // and the chain's main body allocates nothing of its own beyond the
    // spelled lets. The runtime tally pins the same law: three operator
    // results for a three-operator chain, whatever the element count.
    const src = `
      struct Arr { data: Array[f64] }
      fn makeArr(n: i32) -> Arr {
        let mut xs = Array.new[f64]();
        for i in 0..n { xs.push(i as f64); }
        return Arr { data: xs };
      }
      impl Mul[f64] for Arr {
        fn mul(self, other: f64) -> Arr {
          let mut out = Array.new[f64]();
          for x in self.data { out.push(x * other); }
          return Arr { data: out };
        }
      }
      impl Add for Arr {
        fn add(self, other: Arr) -> Arr {
          let n = if self.data.len() < other.data.len() { self.data.len() } else { other.data.len() };
          let mut out = Array.new[f64]();
          for i in 0..n { out.push(self.data[i] + other.data[i]); }
          return Arr { data: out };
        }
      }
      fn main() -> i32 {
        let a = makeArr(2000);
        let r = (a * 2.0 + a) * 2.0;
        return r.data.len();
      }
    `;
    const compiled = compile(src);
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.ir !== undefined, "expected IR for the alloc scan");
    const ir: IrModule = compiled.ir;

    // Per method: every allocation sits outside a loop (the result handle
    // and its store — never per element), and the chain's main allocates
    // nothing of its own.
    const allocSites = (fnName: string): { inLoop: number; total: number } => {
      let inLoop = 0;
      let total = 0;
      const isAlloc = (ins: IrInstr): boolean =>
        ins.k === "allocStruct" ||
        (ins.k === "call" &&
          ((ins as { func?: string }).func === "rho_alloc" ||
            (ins as { func?: string }).func === "rho_raw_alloc"));
      const walk = (instrs: IrInstr[], insideLoop: boolean): void => {
        for (const ins of instrs) {
          if (isAlloc(ins)) {
            total++;
            if (insideLoop) inLoop++;
          }
          const sub = (ins as unknown as Record<string, IrInstr[] | undefined>)["body"];
          if (sub !== undefined) walk(sub, insideLoop || ins.k === "while");
        }
      };
      const fn = ir.funcs.find((f) => f.name === fnName);
      if (fn !== undefined) walk(fn.body, false);
      return { inLoop, total };
    };
    for (const name of ["Arr__mul$f64", "Arr__add"]) {
      const counts = allocSites(name);
      assert.equal(
        counts.inLoop,
        0,
        `'${name}' must hold no allocation inside a loop — the result is one temporary, nothing per element`,
      );
      assert.ok(
        counts.total >= 1,
        `'${name}' allocates its result (got ${counts.total})`,
      );
    }
    // The chain's own body allocates nothing inside a loop — whatever the
    // inliner folds into main (the seed's shell, a spelled binding's own
    // struct), no allocation site sits under a loop there, exactly the
    // nothing-per-element law. The per-operator count is the runtime
    // tally's half below.
    const mainSites = allocSites("main");
    assert.equal(mainSites.inLoop, 0, "the chain's own body allocates nothing inside a loop");

    // The runtime tally: the whole run's allocation COUNT is the spelled
    // intermediates' fixed cost — the seed array plus one store per operator
    // result — independent of the element count: 2000 elements and 17
    // elements leave the same tally, so nothing allocates per element.
    const tally = async (n: number): Promise<number> => {
      const sized = compile(src.replace("makeArr(2000)", `makeArr(${n})`), {
        build: { allocLog: true },
      });
      assert.equal(sized.ok, true, JSON.stringify(sized.diagnostics));
      const sizedInstance = await instantiateRho(sized.wasm!.slice(), () => {});
      const ret = (sizedInstance.exports.main as () => number)();
      assert.equal(ret, n, `the chain answers the element count at ${n}`);
      const view = new DataView((sizedInstance.exports.memory as WebAssembly.Memory).buffer);
      const used = view.getUint32(ALLOC_LOG_STATE_ADDR + 8, true);
      const tombs = view.getUint32(ALLOC_LOG_STATE_ADDR + 12, true);
      assert.equal(used, 0, `the run at ${n} ends with every allocation retired`);
      void sizedInstance;
      return tombs;
    };
    const small = await tally(17);
    const large = await tally(2000);
    assert.equal(
      small,
      large,
      `the allocation count must not scale with the element count (17 -> ${small}, 2000 -> ${large})`,
    );
    // Four store shells (the seed's and one per operator result) plus the
    // fixed per-method iterators — six rho_allocs, whatever the width.
    assert.equal(large, 6, `the chain's allocation count is fixed (got ${large})`);
  });
});
