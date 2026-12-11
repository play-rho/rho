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
            Amount::Val(v) => {
              match other {
                Amount::Val(w) => { return Amount::Val(v + w); }
                Amount::Zero => { return Amount::Val(v); }
              }
            }
            Amount::Zero => {
              return other;
            }
          }
        }
      }
      fn total(a: Amount) -> i32 {
        match a {
          Amount::Val(v) => { return v; }
          Amount::Zero => { return 0; }
        }
      }
      fn main() -> i32 {
        return total(Amount::Val(4) + Amount::Zero) * 10 + total(Amount::Zero + Amount::Val(3));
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
        let items: Array[Money] = array_new();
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

  it("rejects compound assignment on an overloaded type, with the spelled-out form", () => {
    expectError(
      `
      struct Vec2 { x: i32, y: i32 }
      impl Add for Vec2 {
        fn add(self, other: Vec2) -> Vec2 { return other; }
      }
      fn main() -> i32 {
        let mut a = Vec2 { x: 1, y: 1 };
        let b = Vec2 { x: 2, y: 2 };
        a += b;
        return a.x;
      }
    `,
      "compound assignment '+=' is not supported on user types",
    );
  });

  it("rejects ordering comparisons on a user type", () => {
    expectError(
      `
      struct Vec2 { x: i32, y: i32 }
      impl Eq for Vec2 {
        fn eq(self, other: Vec2) -> bool { return self.x == other.x && self.y == other.y; }
      }
      fn main() -> i32 {
        let a = Vec2 { x: 1, y: 1 };
        let b = Vec2 { x: 2, y: 2 };
        if a < b {
          return 1;
        }
        return 0;
      }
    `,
      "ordering '<' is not supported for 'Vec2' yet",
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
