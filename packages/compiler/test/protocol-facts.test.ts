import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";
import { OPERATOR_TRAIT_SPECS } from "../src/checker/trait-decls.js";
import { RHO_BUILTIN_METHODS, RHO_BUILTIN_TYPES, builtinMethodsOf } from "../src/builtins-doc.js";
import type { IrInstr } from "../src/ir.js";

/**
 * The numeric protocol's language facts: the substrate `spec/internals/
 * numeric-surface.md` section 11 rests on, pinned through the real
 * pipeline. A user trait implemented for a primitive and called through a
 * bound; the predefined operator traits as supertraits with `+ - *` and
 * the ordering operators admitted in a body bounded by the union alone;
 * an associated type bound to a lane family and operators on
 * projection-typed values; the refusal of two user traits declaring one
 * method name for one type (E0230); the protocol member names enumerated
 * against the operator traits' method names and the builtin method
 * tables, per compute type; a receiverless member called through a
 * bounded parameter; the tag-dispatch pin — a match whose scrutinee folds
 * to a literal selects ONE arm per instantiation, with no comparison
 * instruction left in the monomorphized body — and the post-180
 * projection-only field at two impls. Two IR pins ride the same file: a
 * bounded arithmetic body monomorphizes to plain operations with no
 * indirect call, no trait dispatch and no boxing, and the missing-bound
 * diagnostic names the trait and the refused type.
 */

/** Compile, run main, and assert the result and that no heap object leaked. */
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

/** Assert the source fails to compile with one diagnostic exactly `message` at `code`. */
function expectExact(source: string, message: string, code: string): void {
  const res = check(source);
  assert.equal(res.ok, false, "expected a compile error, got ok");
  assert.ok(
    res.diagnostics.some((d) => d.severity === "error" && d.code === code && d.message === message),
    `expected [${code}] exactly '${message}', got: ${JSON.stringify(res.diagnostics.map((d) => [d.code, d.message]))}`,
  );
}

/** Every instruction kind in a function body, descending through the nesting. */
function kindsIn(body: IrInstr[]): string[] {
  const out: string[] = [];
  const walk = (instrs: IrInstr[]): void => {
    for (const ins of instrs) {
      out.push(ins.k);
      if (ins.k === "if") {
        walk(ins.then);
        walk(ins.else);
      } else if (ins.k === "while") {
        walk(ins.condInstrs);
        walk(ins.body);
      } else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  walk(body);
  return out;
}

/** The const integer values a function body carries, descending through the nesting. */
function intConstsIn(body: IrInstr[]): number[] {
  const out: number[] = [];
  const walk = (instrs: IrInstr[]): void => {
    for (const ins of instrs) {
      if (ins.k === "const" && typeof ins.value === "number") out.push(ins.value);
      else if (ins.k === "if") {
        walk(ins.then);
        walk(ins.else);
      } else if (ins.k === "while") {
        walk(ins.condInstrs);
        walk(ins.body);
      } else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  walk(body);
  return out;
}

describe("numeric protocol facts: the language substrate", () => {
  it("a user trait implemented for a primitive is used through a bound", async () => {
    const { value, live } = await runMain(`
      trait Half {
        fn half(self) -> Self;
      }
      impl Half for f64 {
        fn half(self) -> f64 { return self / 2.0; }
      }
      fn useit[T: Half](x: T) -> T {
        return x.half();
      }
      fn main() -> i32 {
        return useit(10.0) as i32;
      }
    `);
    assert.equal(value, 5);
    assert.equal(live, 0);
  });

  it("the operator traits as supertraits admit + - * and ordering in a body bounded by the union alone", async () => {
    const { value, live } = await runMain(`
      trait Num: Add, Sub, Mul, Cmp {}
      impl Num for i32 {}
      fn calc[T: Num](a: T, b: T) -> T {
        if a < b {
          return a + b - a * b;
        }
        return a * b;
      }
      fn main() -> i32 {
        return calc(3, 5) + calc(5, 3);
      }
    `);
    // calc(3, 5) = 3 + 5 - 15 = -7; calc(5, 3) = 15; sum 8.
    assert.equal(value, 8);
    assert.equal(live, 0);
  });

  it("an associated type bound to a lane family carries operators on projection-typed values", async () => {
    const { value, live } = await runMain(`
      trait Lanes {
        type Vec;
      }
      impl Lanes for f32 {
        type Vec = F32x4;
      }
      fn madd[T: Lanes](a: T.Vec, b: T.Vec, c: T.Vec) -> T.Vec {
        return a * b + c;
      }
      fn main() -> i32 {
        let v = madd[f32](F32x4.splat(2.0), F32x4.splat(3.0), F32x4.splat(4.0));
        return v.lane(0) as i32;
      }
    `);
    assert.equal(value, 10);
    assert.equal(live, 0);
  });

  it("an associated type bound on the declaration is enforced at the impl, and operators ride the projection", async () => {
    const { value, live } = await runMain(`
      trait Arith: Add, Sub, Mul {}
      impl Arith for i64 {}
      trait Carries {
        type Compute: Arith;
        fn seed() -> Self.Compute;
      }
      impl Carries for i32 {
        type Compute = i64;
        fn seed() -> i64 { return 5; }
      }
      fn calc[T: Carries](x: T.Compute) -> T.Compute {
        return x * x + T.seed();
      }
      fn main() -> i32 {
        return calc[i32](3) as i32;
      }
    `);
    assert.equal(value, 14);
    assert.equal(live, 0);
  });

  it("an associated-type bound the binding misses refuses with the trait named", () => {
    const res = check(`
      trait Arith: Add, Sub, Mul {}
      trait Carries {
        type Compute: Arith;
      }
      impl Carries for i32 {
        type Compute = bool;
        fn seed() -> bool { return true; }
      }
      fn main() -> i32 { return 0; }
    `);
    assert.equal(res.ok, false, "the non-conforming binding must refuse");
    assert.ok(
      res.diagnostics.some((d) => d.code === "E0230" && d.message.includes("does not implement 'Arith'")),
      JSON.stringify(res.diagnostics.map((d) => [d.code, d.message])),
    );
  });

  it("two user traits declaring one method name for one type refuse E0230", () => {
    expectExact(
      `
      trait A { fn m(self) -> i32; }
      trait B { fn m(self) -> i32; }
      struct S { n: i32 }
      impl A for S { fn m(self) -> i32 { return self.n; } }
      impl B for S { fn m(self) -> i32 { return self.n; } }
      fn main() -> i32 { return 0; }
    `,
      "method 'm' is already defined on 'S'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type",
      "E0230",
    );
  });

  it("a receiverless member is called through a bounded parameter", async () => {
    const { value, live } = await runMain(`
      trait Zero {
        fn zero() -> Self;
      }
      impl Zero for i32 {
        fn zero() -> i32 { return 7; }
      }
      fn getzero[T: Zero]() -> T {
        return T.zero();
      }
      fn main() -> i32 {
        return getzero[i32]();
      }
    `);
    assert.equal(value, 7);
    assert.equal(live, 0);
  });

  it("a projection-only field type instantiates at two impls", async () => {
    const { value, live } = await runMain(`
      trait Cell2 { type Store; }
      struct RowA { z: i32 }
      struct RowB { z: i32 }
      impl Cell2 for RowA { type Store = f64; }
      impl Cell2 for RowB { type Store = i32; }
      struct Buf[T: Cell2] { cells: Array[T.Store], n: i32 }
      fn main() -> i32 {
        let a = Buf[RowA] { cells: [1.5], n: 1 };
        let b = Buf[RowB] { cells: [7], n: 2 };
        return b.cells[0] + a.n + b.n;
      }
    `);
    assert.equal(value, 10);
    assert.equal(live, 0);
  });

  it("the missing-bound diagnostic names the trait and the refused type", () => {
    expectExact(
      `
      trait Dtype { const TAG: i32; }
      impl Dtype for i32 { const TAG: i32 = 7; }
      fn tagOf[T: Dtype]() -> i32 { return T.TAG; }
      fn main() -> i32 { return tagOf[bool](); }
    `,
      "'bool' does not implement 'Dtype' (bound of parameter 'T' in 'tagOf')",
      "E0230",
    );
  });
});

describe("numeric protocol facts: the member-name disjointness", () => {
  // The record's section 11 name law: the protocol's member names match
  // none of the operator traits' thirteen method names (`add` through
  // `cmp`), none of the builtin method tables' names for the compute
  // types, and none of the const names (`WIDTH`, `TAG`, `LANES`) collides
  // with a builtin surface.
  const PROTOCOL_METHODS = [
    "load", "store", "zero", "one", "widen", "truncate", "fromReal",
    "splat", "loadVec", "storeVec", "sumVec", "loadWindow", "storeWindow",
    "minimum", "maximum", "absolute", "toF64", "fromF64", "divChecked",
    "remChecked", "saturatingAdd", "saturatingSub", "saturatingMul",
    "saturatingFromF64", "next",
  ];
  const PROTOCOL_CONSTS = ["WIDTH", "TAG", "LANES"];
  const COMPUTE_TYPES = ["f64", "f32", "i64", "i32", "u32", "u64"];

  it("no protocol member name is an operator trait method name", () => {
    const operatorMethods = OPERATOR_TRAIT_SPECS.map((s) => s.method);
    for (const name of PROTOCOL_METHODS) {
      assert.ok(!operatorMethods.includes(name), `protocol member '${name}' collides with an operator trait method`);
    }
  });

  it("per compute type, no protocol member name is a builtin method name of that type", () => {
    // The record's law is per type (the E0230 name law is per type): the
    // builtin method surfaces of the NUMERIC receivers — f64, f32, i32 and
    // i64 carry method tables; u32 and u64 carry none — match none of the
    // protocol's member names. Collection receivers are other types and
    // stand outside the law (Array[T] carries its own `truncate`, a
    // different type's member, exactly as std/time's `zero` and
    // std/atomic's `load`/`store` are free functions).
    for (const type of COMPUTE_TYPES) {
      const doc = builtinMethodsOf(type);
      if (doc === undefined) continue;
      for (const method of doc.methods) {
        assert.ok(
          !PROTOCOL_METHODS.includes(method.name),
          `protocol member '${method.name}' collides with a builtin method of '${type}'`,
        );
      }
    }
    const numeric = new Set<string>();
    for (const type of ["f64", "f32", "i32", "i64"]) {
      const doc = builtinMethodsOf(type);
      if (doc === undefined) continue;
      for (const m of doc.methods) numeric.add(m.name);
    }
    for (const name of PROTOCOL_METHODS) {
      assert.ok(!numeric.has(name), `protocol member '${name}' collides with a numeric builtin method name`);
    }
  });

  it("no protocol const name collides with a builtin surface", () => {
    const builtinNames = new Set<string>(RHO_BUILTIN_TYPES.map((t) => t.name));
    for (const surface of RHO_BUILTIN_METHODS) {
      for (const m of surface.methods) builtinNames.add(m.name);
      builtinNames.add(surface.type);
    }
    for (const name of PROTOCOL_CONSTS) {
      assert.ok(!builtinNames.has(name), `protocol const '${name}' collides with a builtin surface`);
    }
  });

  it("per compute type, a trait declaring every protocol member name compiles for the primitive", () => {
    for (const type of COMPUTE_TYPES) {
      const members = PROTOCOL_METHODS.map((n) => `  fn ${n}() -> ${type};`).join("\n");
      const impls = PROTOCOL_METHODS.map(
        (n) => `  fn ${n}() -> ${type} { return 0 as ${type}; }`,
      ).join("\n");
      const source = `trait Prot {\n${members}\n}\nimpl Prot for ${type} {\n${impls}\n}\nfn main() -> i32 { return 0; }`;
      const res = compile(source);
      assert.equal(
        res.ok,
        true,
        `the protocol member names must compile on '${type}': ${res.diagnostics.map((d) => d.message).join("; ")}`,
      );
    }
  });
});

describe("numeric protocol facts: the tag-dispatch fold and the IR pins", () => {
  it("a match whose scrutinee folds to T.TAG keeps one arm per instantiation and no comparison", async () => {
    const source = `
      trait Tagged { const TAG: i32; }
      struct A { n: i32 }
      struct B { m: i32 }
      impl Tagged for A { const TAG: i32 = 7; }
      impl Tagged for B { const TAG: i32 = 9; }
      fn tagOf[T: Tagged]() -> i32 { return T.TAG; }
      fn pick[T: Tagged]() -> i32 {
        match T.TAG {
          7 => 100,
          9 => 200,
          _ => 0,
        }
      }
      fn main() -> i32 {
        return tagOf[A]() + tagOf[B]() + pick[A]() + pick[B]();
      }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // 7 + 9 + 100 + 200
    assert.equal(Number((await (async () => {
      const instance = await instantiateRho(result.wasm!.slice());
      return (instance.exports.main as () => number)();
    })())), 316);
    const ir = result.ir!;
    const pickA = ir.funcs.find((f) => f.name === "pick__A");
    const pickB = ir.funcs.find((f) => f.name === "pick__B");
    assert.ok(pickA !== undefined && pickB !== undefined, "both instances lower: pick__A, pick__B");
    // One arm per instantiation: pick__A carries the 100 arm body only, pick__B
    // the 200 arm body only, and no instruction compares (no if, no binop, no
    // calls) — the selector folded away with the tag.
    assert.ok(intConstsIn(pickA!.body).includes(100), "pick__A keeps the 7 arm's body");
    assert.ok(!intConstsIn(pickA!.body).includes(200), "pick__A keeps no arm of the other row");
    assert.ok(intConstsIn(pickB!.body).includes(200), "pick__B keeps the 9 arm's body");
    assert.ok(!intConstsIn(pickB!.body).includes(100), "pick__B keeps no arm of the other row");
    for (const fn of [pickA!, pickB!]) {
      const kinds = kindsIn(fn.body);
      assert.ok(!kinds.includes("if"), `${fn.name} carries no branch on the tag`);
      assert.ok(!kinds.includes("while"), `${fn.name} carries no loop`);
      assert.ok(!kinds.includes("binop"), `${fn.name} carries no comparison`);
      assert.ok(!kinds.includes("call"), `${fn.name} carries no call`);
    }
  });

  it("a generic arithmetic body monomorphizes to plain operations with no indirect call and no boxing", () => {
    const source = `
      trait NumArith: Add, Sub, Mul {}
      impl NumArith for i32 {}
      impl NumArith for f64 {}
      fn mix[T: NumArith](a: T, b: T, c: T) -> T {
        return a + b * c - a;
      }
      fn main() -> i32 {
        return mix(1, 2, 3) + (mix(1.0, 2.0, 3.0) as i32);
      }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const ir = result.ir!;
    for (const name of ["mix__i32", "mix__f64"]) {
      const fn = ir.funcs.find((f) => f.name === name);
      assert.ok(fn !== undefined, `${name} is lowered`);
      const kinds = kindsIn(fn!.body);
      assert.ok(!kinds.includes("callIndirect"), `${name} carries no indirect call`);
      assert.ok(!kinds.includes("allocStruct"), `${name} carries no boxed struct`);
      assert.ok(!kinds.includes("allocEnum"), `${name} carries no boxed enum`);
      assert.ok(!kinds.includes("call"), `${name} carries no call at all — operators are plain operations`);
      assert.ok(kinds.filter((k) => k === "binop").length === 3, `${name} carries exactly the three operators as binops`);
    }
  });
});

describe("the build's memory flags select the cfg arms", () => {
  const source = `
    #[cfg(fixed-memory)]
    fn pick() -> i32 { 7 }
    #[cfg(not(fixed-memory))]
    fn pick() -> i32 { 9 }
    fn main() -> i32 { pick() }
  `;

  it("parses fixed-memory with no manifest vocabulary and selects one arm per memory flag", async () => {
    const plain = compile(source);
    assert.equal(plain.ok, true, JSON.stringify(plain.diagnostics));
    const plainMain = await instantiateRho(plain.wasm!.slice());
    assert.equal(Number((plainMain.exports.main as () => number)()), 9, "the growing-memory build compiles the refusing arm");

    const fixed = compile(source, { build: { fixedMemory: true, initialPages: 16 } });
    assert.equal(fixed.ok, true, JSON.stringify(fixed.diagnostics));
    const fixedMain = await instantiateRho(fixed.wasm!.slice());
    assert.equal(Number((fixedMain.exports.main as () => number)()), 7, "the fixed-memory build compiles the answering arm");

    const shared = compile(source, { build: { features: ["threads"] } });
    assert.equal(shared.ok, true, JSON.stringify(shared.diagnostics));
    const sharedPick = shared.ir!.funcs.find((f) => f.name === "pick");
    assert.ok(sharedPick !== undefined, "pick lowers under the shared-memory build");
    assert.ok(intConstsIn(sharedPick!.body).includes(7), "the shared-memory build selects the answering arm");
    assert.ok(!intConstsIn(sharedPick!.body).includes(9), "the shared-memory build drops the refusing arm");
  });

  it("a memory flag name in requires refuses as a tier contract", () => {
    const res = check("#[requires(fixed-memory)]\nfn f() -> i32 { 1 }\n");
    assert.equal(res.ok, false);
    assert.ok(
      res.diagnostics.some((d) => /requires states a wasm tier contract/.test(d.message)),
      JSON.stringify(res.diagnostics.map((d) => d.message)),
    );
  });
});

describe("numeric protocol facts: the tag-dispatch fold with guards", () => {
  it("a guarded literal arm over a folded T.TAG falls through to the fallback when false", async () => {
    const { value, live } = await runMain(`
      trait Tagged { const TAG: i32; }
      struct A { n: i32 }
      struct B { m: i32 }
      impl Tagged for A { const TAG: i32 = 7; }
      impl Tagged for B { const TAG: i32 = 9; }
      fn pickLit[T: Tagged](gate: bool) -> i32 {
        return match T.TAG {
          7 if gate => 100,
          _ => 200,
        };
      }
      fn pickNext[T: Tagged](gate: bool) -> i32 {
        return match T.TAG {
          7 if gate => 100,
          7 => 150,
          _ => 200,
        };
      }
      fn main() -> i32 {
        let t = 1 > 0;
        // A true: 100; A false: fallback 200; next false: 150; B false: 200.
        return pickLit[A](!t) + pickLit[A](t) * 10 + pickNext[A](!t) * 100 + pickLit[B](!t) * 1000;
      }
    `);
    // 200 + 1000 + 15000 + 200000 = 216200.
    assert.equal(Number(value), 216200);
    assert.equal(live, 0);
  });

  it("a guarded wildcard arm over a folded T.TAG keeps both guard outcomes", async () => {
    const { value, live } = await runMain(`
      trait Tagged { const TAG: i32; }
      struct A { n: i32 }
      impl Tagged for A { const TAG: i32 = 7; }
      fn pickWild[T: Tagged](gate: bool) -> i32 {
        return match T.TAG {
          _ if gate => 300,
          _ => 400,
        };
      }
      fn main() -> i32 {
        let t = 1 > 0;
        return pickWild[A](!t) + pickWild[A](t) * 10;
      }
    `);
    assert.equal(Number(value), 3400);
    assert.equal(live, 0);
  });

  it("a guarded literal arm over T.Compute.LANES falls through to the fallback when false", async () => {
    const { value, live } = await runMain(`
      trait Op {
        const LANES: i32;
      }
      trait Dt {
        type Compute: Op;
      }
      struct Row { n: i32 }
      impl Op for i32 { const LANES: i32 = 4; }
      impl Dt for Row { type Compute = i32; }
      fn pickLanes[T: Dt](gate: bool) -> i32 {
        return match T.Compute.LANES {
          4 if gate => 10,
          _ => 20,
        };
      }
      fn main() -> i32 {
        let t = 1 > 0;
        return pickLanes[Row](!t) + pickLanes[Row](t) * 10;
      }
    `);
    assert.equal(Number(value), 120);
    assert.equal(live, 0);
  });

  it("range and or patterns over a folded T.TAG lower on the chain path correctly", async () => {
    const { value, live } = await runMain(`
      trait Tagged { const TAG: i32; }
      struct A { n: i32 }
      struct B { m: i32 }
      impl Tagged for A { const TAG: i32 = 7; }
      impl Tagged for B { const TAG: i32 = 1; }
      fn pickRange[T: Tagged]() -> i32 {
        return match T.TAG {
          0..=3 => 5,
          4..=9 => 6,
          _ => 9,
        };
      }
      fn pickOr[T: Tagged]() -> i32 {
        return match T.TAG {
          0 | 1 => 20,
          7 | 8 => 30,
          _ => 40,
        };
      }
      fn main() -> i32 {
        return pickRange[A]() + pickRange[B]() * 10 + pickOr[A]() * 100 + pickOr[B]() * 1000;
      }
    `);
    // 6 + 50 + 3000 + 20000 = 23056.
    assert.equal(Number(value), 23056);
    assert.equal(live, 0);
  });
});
