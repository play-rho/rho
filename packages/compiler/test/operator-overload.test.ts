import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, formatResult, instantiateRho } from "../src/index.js";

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
    assert.equal(outIs(stdout, wantOutput), true, `stdout: ${JSON.stringify(stdout)}`);
  }
  return stdout;
}

function outIs(got: string, want: string): boolean {
  return got === want;
}

/** Assert the source fails to compile with a diagnostic containing `needle`. */
function expectError(source: string, needle: string): void {
  const res = check(source);
  assert.equal(res.ok, false, `expected a compile error, got ok`);
  assert.ok(
    res.diagnostics.some((d) => d.severity === "error" && d.message.includes(needle)),
    `expected an error containing '${needle}', got: ${JSON.stringify(res.diagnostics.map((d) => d.message))}`,
  );
}

describe("operator overloading: arithmetic traits", () => {
  it("dispatches + to impl Add, monomorphized at compile time", async () => {
    await runMain(
      `
      struct Vec2 { x: i32, y: i32 }
      impl Add for Vec2 {
        fn add(self, other: Vec2) -> Vec2 {
          return Vec2 { x: self.x + other.x, y: self.y + other.y };
        }
      }
      fn main() -> i32 {
        let a = Vec2 { x: 1, y: 2 };
        let b = Vec2 { x: 10, y: 20 };
        let c = a + b;
        return c.x * 100 + c.y;
      }
    `,
      1122,
    );
  });

  it("provides Sub, Mul, Div, and Rem through their traits", async () => {
    await runMain(
      `
      struct N { v: i32 }
      impl Sub for N { fn sub(self, other: N) -> N { return N { v: self.v - other.v }; } }
      impl Mul for N { fn mul(self, other: N) -> N { return N { v: self.v * other.v }; } }
      impl Div for N { fn div(self, other: N) -> N { return N { v: self.v / other.v }; } }
      impl Rem for N { fn rem(self, other: N) -> N { return N { v: self.v % other.v }; } }
      fn main() -> i32 {
        let a = N { v: 103 };
        let b = N { v: 10 };
        let d = (a - b) / b;
        let r = (a - b) % b;
        let m = b * b;
        return d.v * 1000 + r.v * 10 + m.v;
      }
    `,
      // (103-10)=93; 93/10=9; 93%10=3; 10*10=100 => 9*1000 + 3*10 + 100
      9130,
    );
  });

  it("negates with unary - through impl Neg", async () => {
    await runMain(
      `
      struct Balance { cents: i32 }
      impl Neg for Balance {
        fn neg(self) -> Balance {
          return Balance { cents: -self.cents };
        }
      }
      fn main() -> i32 {
        let b = Balance { cents: 42 };
        let n = -b;
        return n.cents + 100;
      }
    `,
      58,
    );
  });

  it("dispatches the bitwise operators through their traits", async () => {
    await runMain(
      `
      struct Flags { bits: i32 }
      impl BitAnd for Flags { fn bitand(self, other: Flags) -> Flags { return Flags { bits: self.bits & other.bits }; } }
      impl BitOr for Flags { fn bitor(self, other: Flags) -> Flags { return Flags { bits: self.bits | other.bits }; } }
      impl BitXor for Flags { fn bxor(self, other: Flags) -> Flags { return Flags { bits: self.bits ^ other.bits }; } }
      impl Shl for Flags { fn shl(self, other: Flags) -> Flags { return Flags { bits: self.bits << other.bits }; } }
      impl Shr for Flags { fn shr(self, other: Flags) -> Flags { return Flags { bits: self.bits >> other.bits }; } }
      fn main() -> i32 {
        let a = Flags { bits: 12 };
        let b = Flags { bits: 10 };
        let mut acc = 0;
        acc += (a & b).bits * 10000;
        acc += (a | b).bits * 100;
        acc += (a ^ b).bits;
        acc += (a << b).bits;
        return acc;
      }
    `,
      // 12&10=8 -> 80000; 12|10=14 -> 1400; 12^10=6; 12<<10=12288 => 93694
      93694,
    );
  });

  it("keeps the impl method callable as a method too", async () => {
    await runMain(
      `
      struct Vec2 { x: i32, y: i32 }
      impl Add for Vec2 {
        fn add(self, other: Vec2) -> Vec2 {
          return Vec2 { x: self.x + other.x, y: self.y + other.y };
        }
      }
      fn main() -> i32 {
        let a = Vec2 { x: 1, y: 1 };
        let b = Vec2 { x: 2, y: 2 };
        let c = a.add(b);
        return c.x * 10 + c.y;
      }
    `,
      33,
    );
  });

  it("overloads on enums, not just structs", async () => {
    await runMain(
      `
      enum Amount {
        Val(i32),
        Zero
      }
      impl Add for Amount {
        fn add(self, other: Amount) -> Amount {
          match self {
            Amount.Val(v) => {
              match other {
                Amount.Val(w) => { return Amount.Val(v + w); }
                Amount.Zero => { return Amount.Val(v); }
              }
            }
            Amount.Zero => {
              return other;
            }
          }
        }
      }
      fn total(a: Amount) -> i32 {
        match a {
          Amount.Val(v) => { return v; }
          Amount.Zero => { return 0; }
        }
      }
      fn main() -> i32 {
        return total(Amount.Val(4) + Amount.Zero) * 10 + total(Amount.Zero + Amount.Val(3));
      }
    `,
      43,
    );
  });

  it("builds strings inside an overloaded operator without leaking", async () => {
    await runMain(
      `
      struct Name { first: string, last: string }
      impl Add for Name {
        fn add(self, other: Name) -> Name {
          return Name { first: self.first + other.first, last: self.last + other.last };
        }
      }
      fn main() -> i32 {
        let a = Name { first: "ada", last: "lovelace" };
        let b = Name { first: "grace", last: "hopper" };
        let c = a + b;
        return c.first.len() * 100 + c.last.len();
      }
    `,
      // ada+grace = "adagrace" (8), lovelace+hopper = "lovelacehopper" (14)
      814,
    );
  });

  it("works through a generic function with an Add bound", async () => {
    await runMain(
      `
      struct Vec { x: i32, y: i32 }
      impl Add for Vec {
        fn add(self, other: Vec) -> Vec {
          return Vec { x: self.x + other.x, y: self.y + other.y };
        }
      }
      fn twice[T: Add](v: T) -> T {
        return v + v;
      }
      fn main() -> i32 {
        let v = Vec { x: 3, y: 4 };
        let w = twice(v);
        return w.x * 10 + w.y;
      }
    `,
      68,
    );
  });

  it("materializes a generic trait impl per instantiation", async () => {
    await runMain(
      `
      struct Box[T] { v: T }
      impl Add for Box[T] {
        fn add(self, other: Box[T]) -> Box[T] {
          return Box { v: self.v + other.v };
        }
      }
      fn main() -> i32 {
        let a: Box[i32] = Box { v: 20 };
        let b: Box[i32] = Box { v: 22 };
        let c = a + b;
        return c.v;
      }
    `,
      42,
    );
  });
});

describe("operator overloading: Eq", () => {
  it("provides == and != from one eq method", async () => {
    await runMain(
      `
      struct Money { cents: i32 }
      impl Eq for Money {
        fn eq(self, other: Money) -> bool {
          return self.cents == other.cents;
        }
      }
      fn main() -> i32 {
        let a = Money { cents: 100 };
        let b = Money { cents: 100 };
        let c = Money { cents: 200 };
        if a == b && a != c && !(a == c) && !(a != b) {
          return 1;
        }
        return 0;
      }
    `,
      1,
    );
  });

  it("Eq with string fields compares by content and stays leak-free", async () => {
    await runMain(
      `
      struct Tag { name: string }
      impl Eq for Tag {
        fn eq(self, other: Tag) -> bool {
          return self.name == other.name;
        }
      }
      fn main() -> i32 {
        let a = Tag { name: "alpha" };
        let b = Tag { name: "alpha" };
        let c = Tag { name: "beta" };
        let mut hits = 0;
        if a == b { hits += 1; }
        if a != c { hits += 10; }
        return hits;
      }
    `,
      11,
    );
  });

  it("Eq satisfies an Eq bound in a generic function", async () => {
    await runMain(
      `
      struct Money { cents: i32 }
      impl Eq for Money {
        fn eq(self, other: Money) -> bool {
          return self.cents == other.cents;
        }
      }
      fn contains[T: Eq](needle: T, haystack: Array[T]) -> bool {
        for item in haystack {
          if item == needle {
            return true;
          }
        }
        return false;
      }
      fn main() -> i32 {
        let mut items: Array[Money] = Array.new();
        items.push(Money { cents: 1 });
        items.push(Money { cents: 5 });
        if contains(Money { cents: 5 }, items) {
          return 1;
        }
        return 0;
      }
    `,
      1,
    );
  });
});

describe("operator overloading: Cmp", () => {
  it("provides all four ordering operators from one cmp method", async () => {
    await runMain(
      `
      struct V { n: i32 }
      impl Cmp for V {
        fn cmp(self, other: V) -> i32 {
          if self.n < other.n { return -1; }
          if self.n > other.n { return 1; }
          return 0;
        }
      }
      fn main() -> i32 {
        let a = V { n: 5 };
        let b = V { n: 7 };
        let c = V { n: 5 };
        let mut acc = 0;
        if a < b { acc += 1; }
        if b > a { acc += 10; }
        if a <= c { acc += 100; }
        if b >= a { acc += 1000; }
        if a > b { acc += 10000; }
        if a >= c && a <= b { acc += 100000; }
        return acc;
      }
    `,
      // 1 + 10 + 100 + 1000 for the true arms, plus 100000 for the last;
      // `a > b` is false and adds nothing.
      101111,
    );
  });

  it("reads only the sign: any negative/zero/positive i32 works", async () => {
    await runMain(
      `
      struct Temp { tenths: i32 }
      impl Cmp for Temp {
        fn cmp(self, other: Temp) -> i32 { return self.tenths - other.tenths; }
      }
      fn main() -> i32 {
        let cold = Temp { tenths: -50 };
        let hot = Temp { tenths: 300 };
        let mut hits = 0;
        if cold < hot { hits += 1; }
        if hot > cold { hits += 10; }
        if cold <= cold && hot >= hot { hits += 100; }
        return hits;
      }
    `,
      111,
    );
  });

  it("Cmp with string fields builds and drops strings without leaking", async () => {
    await runMain(
      `
      struct S { name: string }
      impl Cmp for S {
        fn cmp(self, other: S) -> i32 {
          if self.name.len() < other.name.len() { return -1; }
          if self.name.len() > other.name.len() { return 1; }
          return 0;
        }
      }
      fn main() -> i32 {
        let a = S { name: "ab" };
        let b = S { name: "abcd" };
        if a < b && b > a && a <= a && b >= b {
          return 1;
        }
        return 0;
      }
    `,
      1,
    );
  });

  it("orders on enums, not just structs", async () => {
    await runMain(
      `
      enum Amount {
        Val(i32),
        Zero
      }
      impl Cmp for Amount {
        fn cmp(self, other: Amount) -> i32 {
          let a = match self {
            Amount.Val(v) => v,
            Amount.Zero => 0
          };
          let b = match other {
            Amount.Val(v) => v,
            Amount.Zero => 0
          };
          if a < b { return -1; }
          if a > b { return 1; }
          return 0;
        }
      }
      fn main() -> i32 {
        let a = Amount.Val(3);
        let z = Amount.Zero;
        if a > z && !(a < z) && z <= a {
          return 1;
        }
        return 0;
      }
    `,
      1,
    );
  });

  it("Cmp satisfies a Cmp bound in a generic function", async () => {
    await runMain(
      `
      struct V { n: i32 }
      impl Cmp for V {
        fn cmp(self, other: V) -> i32 {
          if self.n < other.n { return -1; }
          if self.n > other.n { return 1; }
          return 0;
        }
      }
      fn bigger[T: Cmp](x: T, y: T) -> T {
        if y > x {
          return y;
        }
        return x;
      }
      fn main() -> i32 {
        let r = bigger(V { n: 4 }, V { n: 9 });
        return r.n;
      }
    `,
      9,
    );
  });

  it("keeps the impl method callable as a method too", async () => {
    await runMain(
      `
      struct V { n: i32 }
      impl Cmp for V {
        fn cmp(self, other: V) -> i32 { return self.n - other.n; }
      }
      fn main() -> i32 {
        let a = V { n: 3 };
        let b = V { n: 9 };
        if a.cmp(b) < 0 {
          return 1;
        }
        return 0;
      }
    `,
      1,
    );
  });

  it("materializes a generic trait impl per instantiation", async () => {
    await runMain(
      `
      struct Box[T] { v: T }
      impl Cmp for Box[T] {
        fn cmp(self, other: Box[T]) -> i32 {
          if self.v < other.v { return -1; }
          if self.v > other.v { return 1; }
          return 0;
        }
      }
      fn main() -> i32 {
        let a: Box[i32] = Box { v: 1 };
        let b: Box[i32] = Box { v: 2 };
        if a < b {
          return 1;
        }
        return 0;
      }
    `,
      1,
    );
  });

  it("orders tuples lexicographically through the synthesized walk", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let a = (1, 2);
        let b = (1, 3);
        if a < b {
          return 1;
        }
        return 0;
      }
    `,
      1,
    );
  });

  it("rejects ordering on a tuple whose element cannot order", () => {
    expectError(
      `
      fn main() -> i32 {
        let a = (1, "a");
        let b = (2, "b");
        if a < b {
          return 1;
        }
        return 0;
      }
    `,
      "cannot compare values of type '(i32, string)' and '(i32, string)' with '<'",
    );
  });

  it("rejects an impl Cmp for a primitive type", () => {
    expectError(
      `
      impl Cmp for i32 {
        fn cmp(self, other: i32) -> i32 { return self - other; }
      }
      fn main() -> i32 { return 0; }
    `,
      "primitives keep their built-in operators",
    );
  });

  it("rejects a cmp method whose return type is not i32", () => {
    expectError(
      `
      struct V { n: i32 }
      impl Cmp for V {
        fn cmp(self, other: V) -> bool { return true; }
      }
      fn main() -> i32 { return 0; }
    `,
      "method 'cmp' returns 'bool', but trait 'Cmp' expects 'i32'",
    );
  });
});

describe("operator overloading: compound assignment", () => {
  it("lowers '+=' to impl Add on a local", async () => {
    await runMain(
      `
      struct Acc { n: i32 }
      impl Add for Acc {
        fn add(self, other: Acc) -> Acc { return Acc { n: self.n + other.n }; }
      }
      fn main() -> i32 {
        let mut x = Acc { n: 10 };
        let y = Acc { n: 32 };
        x += y;
        return x.n;
      }
    `,
      42,
    );
  });

  it("keeps the RC law with string fields: old value drops, new binds", async () => {
    await runMain(
      `
      struct Name { first: string, last: string }
      impl Add for Name {
        fn add(self, other: Name) -> Name {
          return Name { first: self.first + other.first, last: self.last + other.last };
        }
      }
      fn main() -> i32 {
        let mut a = Name { first: "ada", last: "lovelace" };
        let b = Name { first: "grace", last: "hopper" };
        a += b;
        return a.first.len() * 100 + a.last.len();
      }
    `,
      814,
    );
  });

  it("stays leak-free in a loop: each iteration drops the previous value", async () => {
    await runMain(
      `
      struct Name { first: string }
      impl Add for Name {
        fn add(self, other: Name) -> Name { return Name { first: self.first + other.first }; }
      }
      fn main() -> i32 {
        let mut a = Name { first: "x" };
        for i in 0..100 {
          a += Name { first: "y" };
        }
        return a.first.len();
      }
    `,
      101,
    );
  });

  it("lowers compound assignment on a struct field to the impl call", async () => {
    await runMain(
      `
      struct Acc { n: i32 }
      impl Add for Acc {
        fn add(self, other: Acc) -> Acc { return Acc { n: self.n + other.n }; }
      }
      struct Holder { acc: Acc }
      fn main() -> i32 {
        let mut h = Holder { acc: Acc { n: 10 } };
        h.acc += Acc { n: 32 };
        return h.acc.n;
      }
    `,
      42,
    );
  });

  it("lowers compound assignment on a captured 'let mut' (shared cell)", async () => {
    await runMain(
      `
      struct Acc { n: i32 }
      impl Add for Acc {
        fn add(self, other: Acc) -> Acc { return Acc { n: self.n + other.n }; }
      }
      fn main() -> i32 {
        let mut x = Acc { n: 10 };
        let bump = fn() -> unit {
          x += Acc { n: 32 };
        };
        bump();
        return x.n;
      }
    `,
      42,
    );
  });

  it("routes '<<=' through impl Shl", async () => {
    await runMain(
      `
      struct Flags { bits: i32 }
      impl Shl for Flags {
        fn shl(self, other: Flags) -> Flags { return Flags { bits: self.bits << other.bits }; }
      }
      impl Shr for Flags {
        fn shr(self, other: Flags) -> Flags { return Flags { bits: self.bits >> other.bits }; }
      }
      fn main() -> i32 {
        let mut f = Flags { bits: 12 };
        f <<= Flags { bits: 10 };
        f >>= Flags { bits: 0 };
        return f.bits;
      }
    `,
      12288,
    );
  });

  it("keeps the string '+=' fast path (no trait routing for strings)", async () => {
    await runMain(
      `
      struct Wrap { s: string }
      impl Add for Wrap {
        fn add(self, other: Wrap) -> Wrap { return Wrap { s: self.s + other.s }; }
      }
      fn main() -> i32 {
        let mut w = Wrap { s: "a" };
        w += Wrap { s: "b" };
        let mut s = "x";
        s += "y";
        s += "z";
        return w.s.len() * 10 + s.len();
      }
    `,
      23,
    );
  });

  it("rejects compound assignment on an immutable variable", () => {
    expectError(
      `
      struct Vec2 { x: i32, y: i32 }
      impl Add for Vec2 {
        fn add(self, other: Vec2) -> Vec2 { return other; }
      }
      fn main() -> i32 {
        let a = Vec2 { x: 1, y: 1 };
        let b = Vec2 { x: 2, y: 2 };
        a += b;
        return a.x;
      }
    `,
      "cannot assign to immutable variable 'a'",
    );
  });

  it("rejects compound assignment whose right operand has the wrong type", () => {
    expectError(
      `
      struct V { n: i32 }
      struct W { n: i32 }
      impl Add for V {
        fn add(self, other: V) -> V { return V { n: self.n + other.n }; }
      }
      fn main() -> i32 {
        let mut a = V { n: 1 };
        a += W { n: 2 };
        return a.n;
      }
    `,
      "right operand of '+=': expected 'V', found 'W'",
    );
  });

  it("rejects '+=' on a tuple (no tuple Add)", () => {
    expectError(
      `
      fn main() -> i32 {
        let mut a = (1, 2);
        a += (3, 4);
        return a.0;
      }
    `,
      "has no impl of 'Add'",
    );
  });
});

describe("operator overloading: rejections", () => {
  it("rejects an operator trait impl for a primitive type", () => {
    expectError(
      `
      impl Add for i32 {
        fn add(self, other: i32) -> i32 { return self + other; }
      }
      fn main() -> i32 { return 0; }
    `,
      "primitives keep their built-in operators",
    );
  });

  it("reports + on a type without an impl", () => {
    expectError(
      `
      struct Vec2 { x: i32, y: i32 }
      fn main() -> i32 {
        let a = Vec2 { x: 1, y: 2 };
        let b = Vec2 { x: 3, y: 4 };
        let c = a + b;
        return c.x;
      }
    `,
      "operator '+' is not defined for 'Vec2'",
    );
  });

  it("reports a missing method in an operator impl", () => {
    expectError(
      `
      struct Vec2 { x: i32, y: i32 }
      impl Add for Vec2 {
        fn plus(self, other: Vec2) -> Vec2 { return other; }
      }
      fn main() -> i32 { return 0; }
    `,
      "missing method 'add'",
    );
  });

  it("reports an operator impl method with the wrong arity", () => {
    expectError(
      `
      struct Vec2 { x: i32, y: i32 }
      impl Add for Vec2 {
        fn add(self) -> Vec2 { return self; }
      }
      fn main() -> i32 { return 0; }
    `,
      "has 1 parameter(s), but trait 'Add' expects 2",
    );
  });

  it("reports an operator impl method with the wrong return type", () => {
    expectError(
      `
      struct Vec2 { x: i32, y: i32 }
      impl Add for Vec2 {
        fn add(self, other: Vec2) -> i32 { return 0; }
      }
      fn main() -> i32 { return 0; }
    `,
      "expects 'Vec2'",
    );
  });

  it("an inherent 'add' method does not satisfy '+' (the trait is the contract)", () => {
    expectError(
      `
      struct Vec2 { x: i32, y: i32 }
      impl Vec2 {
        fn add(self, other: Vec2) -> Vec2 { return other; }
      }
      fn main() -> i32 {
        let a = Vec2 { x: 1, y: 1 };
        let b = Vec2 { x: 2, y: 2 };
        let c = a + b;
        return c.x;
      }
    `,
      "operator '+' is not defined for 'Vec2'",
    );
  });

  it("rejects a user trait named Add (the operator traits are predefined)", () => {
    expectError(
      `
      trait Add {
        fn add(self, other: Self) -> Self;
      }
      fn main() -> i32 { return 0; }
    `,
      "trait 'Add' is already defined",
    );
  });

  it("reports '+=' on a type without 'impl Add'", () => {
    expectError(
      `
      struct Vec2 { x: i32, y: i32 }
      fn main() -> i32 {
        let mut a = Vec2 { x: 1, y: 1 };
        let b = Vec2 { x: 2, y: 2 };
        a += b;
        return a.x;
      }
    `,
      "type 'Vec2' has no impl of 'Add'; 'x += y' needs one",
    );
  });

  it("orders a struct with a user Eq impl through the synthesized Cmp", async () => {
    // Eq and Cmp synthesize independently: a user `impl Eq` replaces the
    // equality walk only — the ordering law still materializes when every
    // field can order.
    await runMain(
      `
      struct Vec2 { x: i32, y: i32 }
      impl Eq for Vec2 {
        fn eq(self, other: Vec2) -> bool { return self.x == other.x && self.y == other.y; }
      }
      fn main() -> i32 {
        let a = Vec2 { x: 1, y: 1 };
        let b = Vec2 { x: 1, y: 2 };
        if a < b {
          return 1;
        }
        return 0;
      }
    `,
      1,
    );
  });

  it("reports ordering on a struct whose field cannot order, naming the field", () => {
    expectError(
      `
      struct Vec2 { x: i32, label: string }
      fn main() -> i32 {
        let a = Vec2 { x: 1, label: "a" };
        let b = Vec2 { x: 2, label: "b" };
        if a < b {
          return 1;
        }
        return 0;
      }
    `,
      "field 'label' of type 'string' does not support ordering",
    );
  });

  it("rejects unary - without impl Neg", () => {
    expectError(
      `
      struct Vec2 { x: i32, y: i32 }
      fn main() -> i32 {
        let a = Vec2 { x: 1, y: 1 };
        let b = -a;
        return b.x;
      }
    `,
      "impl Neg for Vec2",
    );
  });

  it("rejects a generic use of + on a type without the impl (checked per instantiation)", () => {
    expectError(
      `
      struct Vec { x: i32 }
      impl Add for Vec {
        fn add(self, other: Vec) -> Vec { return Vec { x: self.x + other.x }; }
      }
      struct Plain { n: i32 }
      fn twice[T](v: T) -> T {
        return v + v;
      }
      fn main() -> i32 {
        let p = Plain { n: 1 };
        return twice(p).n;
      }
    `,
      "operator '+' is not defined",
    );
  });

  it("rejects a generic call whose argument does not implement the bound", () => {
    expectError(
      `
      struct Vec { x: i32 }
      impl Add for Vec {
        fn add(self, other: Vec) -> Vec { return Vec { x: self.x + other.x }; }
      }
      struct Plain { n: i32 }
      fn twice[T: Add](v: T) -> T {
        return v + v;
      }
      fn main() -> i32 {
        let p = Plain { n: 1 };
        return twice(p).n;
      }
    `,
      "does not implement 'Add'",
    );
  });
});

describe("operator overloading: formatter", () => {
  it("round-trips an operator impl block idempotently", () => {
    const src = `struct Vec2 {
  x: i32,
  y: i32
}
impl Add for Vec2 {
  fn add(self, other: Vec2) -> Vec2 {
    return Vec2 { x: self.x + other.x, y: self.y + other.y };
  }
}
impl Eq for Vec2 {
  fn eq(self, other: Vec2) -> bool {
    return self.x == other.x && self.y == other.y;
  }
}
fn main() -> i32 {
  let a = Vec2 { x: 1, y: 2 };
  let b = Vec2 { x: 3, y: 4 };
  let want = Vec2 { x: 4, y: 6 };
  if a + b == want {
    return 1;
  }
  return 0;
}
`;
    const first = formatResult(src);
    assert.equal(first.diagnostics.length, 0, JSON.stringify(first.diagnostics));
    assert.equal(first.unplacedComments, 0);
    const second = formatResult(first.text);
    assert.equal(second.changed, false, "format must be idempotent");
    assert.equal(check(first.text).ok, true);
  });
});

describe("operator overloading: the traits' primitive half", () => {
  it("a T: Add bound admits the numerics: a generic sum runs on i32, i64, f64 and byte", async () => {
    await runMain(
      `
      fn sum[T: Add](a: T, b: T, c: T) -> T {
        return a + b + c;
      }
      fn main() -> i32 {
        let i = sum[i32](1, 2, 3);
        let l = sum[i64](10, 20, 30);
        let d = sum[f64](0.5, 0.25, 0.25);
        let b = sum[byte](1, 2, 3);
        return i + (l as i32) + (d as i32).rem(10) + b;
      }
    `,
      // 6 + 60 + (1 % 10) + 6
      73,
    );
  });

  it("the bound's body keeps the machine ops: no call for the operator spelling", async () => {
    // The generic body instantiates to the builtin widening and wrap law:
    // i32 addition wraps exactly as the plain operator does.
    await runMain(
      `
      fn twice[T: Add](x: T) -> T {
        return x + x;
      }
      fn main() -> i32 {
        let big = twice[i32](2000000000);
        let n = twice[i32](21);
        if big < 0 {
          return n + 1;
        }
        return n;
      }
    `,
      // 21*42=42; 2000000000*2 wraps negative
      43,
    );
  });

  it("a T: Cmp bound admits the numerics and char: a generic maximum", async () => {
    await runMain(
      `
      fn maximum[T: Cmp](a: T, b: T) -> T {
        if a < b {
          return b;
        }
        return a;
      }
      fn main() -> i32 {
        let i = maximum[i32](4, 9);
        let c = maximum[char]('b', 'a');
        let l = maximum[i64](2, 1);
        let mut acc = i * 100;
        if c == 'b' {
          acc += 10;
        }
        if l == 2 {
          acc += 1;
        }
        return acc;
      }
    `,
      911,
    );
  });

  it("a T: Eq bound admits the non-unit primitives", async () => {
    await runMain(
      `
      fn same[T: Eq](a: T, b: T) -> bool {
        return a == b;
      }
      fn main() -> i32 {
        let mut acc = 0;
        if same[i32](2, 2) {
          acc += 1;
        }
        if same[bool](true, true) {
          acc += 2;
        }
        if same[char]('x', 'y') {
          acc += 100;
        }
        if same[string]("ab", "ab") {
          acc += 4;
        }
        return acc;
      }
    `,
      7,
    );
  });

  it("string carries Add (the concatenation is the + there)", async () => {
    await runMain(
      `
      fn join[T: Add](a: T, b: T, sep: T) -> T {
        return a + sep + b;
      }
      fn main() -> i32 {
        let s = join[string]("ada", "byron", " ");
        if s.eq("ada byron") {
          return s.len();
        }
        return 0;
      }
    `,
      9,
    );
  });

  it("the method spelling materializes the compiler-provided impl: x.add(y) on i32", async () => {
    await runMain(
      `
      fn twiceM[T: Add](x: T) -> T {
        return x.add(x);
      }
      fn main() -> i32 {
        let a = twiceM[i32](21);
        let cmp = 3.cmp(9);
        let eq = 5.eq(5);
        if cmp == -1 && eq {
          return a + 3;
        }
        return a;
      }
    `,
      45,
    );
  });

  it("the synthesized impl is leak-free over strings", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut acc = 0;
        for i in 0..50 {
          let s = "ab".add("cd");
          acc += s.len();
        }
        return acc.rem(200);
      }
    `,
      0,
    );
  });

  it("a Show bound admits the scalars the formatters answer", async () => {
    await runMain(
      `
      fn showIt[T: Show](x: T) -> i32 {
        println("v=\${x}");
        return 0;
      }
      fn main() -> i32 {
        let a = showIt[i32](42);
        let b = showIt[char]('z');
        let c = showIt[bool](true);
        return a + b + c;
      }
    `,
      0,
      "v=42\nv=z\nv=true\n",
    );
  });

  it("the bound holds only where the operator is defined: Cmp refuses bool and string", () => {
    expectError(
      `
      fn maximum[T: Cmp](a: T, b: T) -> T {
        if a < b {
          return b;
        }
        return a;
      }
      fn main() -> i32 {
        let m = maximum[bool](true, false);
        return 0;
      }
    `,
      "'bool' does not implement 'Cmp' (bound of parameter 'T' in 'maximum') — the trait holds on a primitive only where its operator is defined: 'bool' carries none of 'Cmp'",
    );
    expectError(
      `
      fn maximum[T: Cmp](a: T, b: T) -> T {
        if a < b {
          return b;
        }
        return a;
      }
      fn main() -> i32 {
        let m = maximum[string]("a", "b");
        return 0;
      }
    `,
      "'string' does not implement 'Cmp'",
    );
  });

  it("Sub, Mul and Div admit no string: only Add carries concatenation, so the bound refuses at the call", async () => {
    expectError(
      `
      fn twiceSub[T: Sub](a: T, b: T) -> T {
        a.sub(b)
      }
      fn main() -> i32 {
        let s = twiceSub[string]("abc", "b");
        return 0;
      }
    `,
      "'string' does not implement 'Sub' (bound of parameter 'T' in 'twiceSub') — the trait holds on a primitive only where its operator is defined: 'string' carries none of 'Sub'",
    );
    expectError(
      `
      fn twiceMul[T: Mul](a: T, b: T) -> T {
        a.mul(b)
      }
      fn main() -> i32 {
        let s = twiceMul[string]("ab", "cd");
        return 0;
      }
    `,
      "'string' does not implement 'Mul' (bound of parameter 'T' in 'twiceMul') — the trait holds on a primitive only where its operator is defined: 'string' carries none of 'Mul'",
    );
    // The Add spelling keeps holding: the method materializes, the program
    // compiles and runs.
    await runMain(
      `
      fn twiceAdd[T: Add](a: T, b: T) -> T {
        a.add(b)
      }
      fn main() -> i32 {
        let s = twiceAdd[string]("ab", "cd");
        println(s);
        return 0;
      }
    `,
      0,
    );
  });

  it("a method the primitive has no operator for refuses with the operator named", () => {
    expectError(
      `
      fn main() -> i32 {
        let x = 1.5;
        let r = x.rem(2.0);
        return 0;
      }
    `,
      "the operator '%' is not defined for 'f64'",
    );
  });

  it("an impl targeting a primitive stays refused: nothing shadows the built-ins", () => {
    expectError(
      `
      impl Add for i32 {
        fn add(self, other: i32) -> i32 {
          return self + other;
        }
      }
      fn main() -> i32 { return 0; }
    `,
      "primitives keep their built-in operators",
    );
  });

  it("a dyn operator trait stays refused: static-only, stated", () => {
    expectError(
      `
      fn main() -> i32 {
        let d = 5 as dyn Add;
        return 0;
      }
    `,
      "has no trait-object form",
    );
  });
});
