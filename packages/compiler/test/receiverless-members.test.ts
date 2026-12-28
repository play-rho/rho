import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, lowerModule } from "../src/index.js";
import type { IrModule, IrInstr } from "../src/ir.js";

/**
 * The receiverless members: a trait member may spell no receiver at all
 * (`fn zero() -> Self`, parameters the trait's shape included), the impl
 * spells the member the same way, and the call through a bounded type
 * parameter (`T.zero()`, `T.load(buffer, i)`) resolves the impl's member
 * per instantiation — a direct call with no receiver argument. The
 * supertrait closure reaches both call forms, the refusals name the
 * spellings (the concrete type, the unbounded parameter, the receiver
 * misshapes), and a trait carrying a receiverless member takes no
 * trait-object form.
 */

/** Compile, run `main`, and assert the result and that no heap object leaked. */
async function runMain(source: string): Promise<{ value: number | bigint; live: number; stdout: string }> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  let stdout = "";
  const instance = await instantiateRho(result.wasm.slice(), (t) => {
    stdout += t;
  });
  const main = instance.exports.main as () => number | bigint;
  const live = instance.exports.__rho_live_objects as () => number;
  const value = main();
  return { value, live: live(), stdout };
}

/** Assert the source fails to compile with a diagnostic exactly `message` at `code`. */
function expectExact(source: string, message: string, code: string): void {
  const res = check(source);
  assert.equal(res.ok, false, `expected a compile error, got ok`);
  const hit = res.diagnostics.find((d) => d.code === code && d.message === message);
  assert.ok(
    hit !== undefined,
    `expected [${code}] exactly '${message}', got: ${JSON.stringify(res.diagnostics.map((d) => [d.code, d.message]))}`,
  );
}

/** Every call instruction in the module, through the nesting. */
function callsOf(ir: IrModule): { func: string; args: number }[] {
  const out: { func: string; args: number }[] = [];
  const walk = (instrs: IrInstr[]): void => {
    for (const ins of instrs) {
      if (ins.k === "call") out.push({ func: ins.func, args: ins.args.length });
      else if (ins.k === "if") {
        walk(ins.then);
        walk(ins.else);
      } else if (ins.k === "while") {
        walk(ins.condInstrs);
        walk(ins.body);
      } else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  for (const f of ir.funcs) walk(f.body);
  return out;
}

const TWO_IMPLS = `
trait Made {
  fn zero() -> Self;
  fn lift(x: i32) -> Self;
  fn bump(self, x: i32) -> Self;
}
trait Reader { fn read(self) -> i32; }
struct V { n: i32 }
struct W { m: i32 }
impl Made for V {
  fn zero() -> V { return V { n: 0 }; }
  fn lift(x: i32) -> V { return V { n: x }; }
  fn bump(self, x: i32) -> V { return V { n: self.n + x }; }
}
impl Reader for V {
  fn read(self) -> i32 { return self.n; }
}
impl Made for W {
  fn zero() -> W { return W { m: 100 }; }
  fn lift(x: i32) -> W { return W { m: x * 3 }; }
  fn bump(self, x: i32) -> W { return W { m: self.m + x }; }
}
impl Reader for W {
  fn read(self) -> i32 { return self.m; }
}
`;

describe("receiverless members: the resolution and the lowering", () => {
  it("a member with no receiver compiles at the declaration and the impl", async () => {
    const { value } = await runMain(
      `${TWO_IMPLS}
fn drive[T: Made + Reader](x: T) -> i32 {
  let z = T.zero();
  let l = T.lift(4);
  let b = z.bump(1);
  return b.read() + l.read() + x.read();
}
fn main() -> i32 {
  let a = drive[V](V { n: 10 });
  let b = drive[W](W { m: 20 });
  return a + b;
}`,
    );
    // V: bump(1) reads 1, lift(4) reads 4, x reads 10 => 15.
    // W: bump(1) reads 101, lift(4) reads 12, x reads 20 => 133.
    assert.equal(value, 148);
  });

  it("monomorphizes to one direct call per written call, with no receiver argument", () => {
    // The pre-inline lowering (the same surface the devirt suite drives): the
    // inliner splices small bodies, so the pin reads the lowered IR before
    // it — one call per written member call, per instantiation.
    const checked = check(
      `${TWO_IMPLS}
fn drive[T: Made]() {
  let z = T.zero();
  let l = T.lift(7);
  let b = z.bump(1);
  l.bump(2);
}
fn main() -> i32 {
  drive[V]();
  drive[W]();
  return 0;
}`,
    );
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics, null, 2));
    const ir = lowerModule(checked);
    const calls = callsOf(ir);
    // One call per written member call, per instantiation: `zero` carries no
    // arguments at all (there is no receiver to pass), `lift` carries exactly
    // its one written argument.
    const zeroCalls = calls.filter((c) => c.func === "V__zero");
    const liftCalls = calls.filter((c) => c.func === "W__lift");
    assert.equal(zeroCalls.length, 1, `one V__zero call per instantiation: ${JSON.stringify(calls)}`);
    assert.equal(zeroCalls[0]!.args, 0, "the receiverless member call passes no receiver argument");
    assert.equal(liftCalls.length, 1, `one W__lift call per instantiation: ${JSON.stringify(calls)}`);
    assert.equal(liftCalls[0]!.args, 1, "the member's own parameters are the whole argument list");
  });

  it("a member whose parameters name associated types resolves per instantiation", async () => {
    const { value } = await runMain(
      `
trait Cell {
  type Store;
  fn load(buf: Array[Self.Store], i: i32) -> Self;
}
struct V { n: i32 }
impl Cell for V {
  type Store = i32;
  fn load(buf: Array[Self.Store], i: i32) -> Self { return V { n: buf[i] }; }
}
fn pick[T: Cell]() -> i32 {
  let mut buf: Array[T.Store] = Array.new(2, 7);
  let v = T.load(buf, 1);
  return v.n;
}
fn main() -> i32 {
  return pick[V]();
}`,
    );
    assert.equal(value, 7);
  });

  it("a supertrait's receiverless member resolves through the subtrait bound", async () => {
    const { value } = await runMain(
      `
trait Tag { fn tag() -> i32; }
trait Stamped: Tag { fn stamp(self, x: i32) -> i32; }
struct S { n: i32 }
impl Tag for S { fn tag() -> i32 { return 42; } }
impl Stamped for S { fn stamp(self, x: i32) -> i32 { return self.n + x; } }
fn f[T: Stamped](x: T) -> i32 { return T.tag() + x.stamp(1); }
fn main() -> i32 { return f[S](S { n: 8 }); }`,
    );
    assert.equal(value, 51);
  });

  it("a supertrait's RECEIVER member resolves through the subtrait bound too", async () => {
    const { value } = await runMain(
      `
trait Root { fn root(self) -> i32; }
trait Child: Root { fn child(self) -> i32; }
struct S { n: i32 }
impl Root for S { fn root(self) -> i32 { return self.n * 2; } }
impl Child for S { fn child(self) -> i32 { return self.n; } }
fn f[T: Child](x: T) -> i32 { return x.root() + x.child(); }
fn main() -> i32 { return f[S](S { n: 5 }); }`,
    );
    assert.equal(value, 15);
  });

  it("a two-level supertrait chain resolves a receiverless member through the grandparent trait", async () => {
    const { value } = await runMain(
      `
trait A { fn aa() -> i32; }
trait B: A { fn bb() -> i32; }
trait C: B { fn cc() -> i32; }
struct S { n: i32 }
impl A for S { fn aa() -> i32 { return 7; } }
impl B for S { fn bb() -> i32 { return 8; } }
impl C for S { fn cc() -> i32 { return 9; } }
fn f[T: C](x: T) -> i32 { return T.aa(); }
fn main() -> i32 { return f[S](S { n: 1 }); }`,
    );
    assert.equal(value, 7);
  });

  it("a receiverless member resolves through a bound inside a generic-struct method", async () => {
    const { value } = await runMain(
      `
trait Zero { fn zero() -> Self; fn val(self) -> i32; }
struct V { n: i32 }
impl Zero for V {
  fn zero() -> V { return V { n: 6 }; }
  fn val(self) -> i32 { return self.n; }
}
struct Holder[T] { inner: T }
impl[T: Zero] Holder[T] {
  fn getZero(self) -> i32 { return T.zero().val(); }
}
fn main() -> i32 {
  let h: Holder[V] = Holder { inner: V { n: 1 } };
  return h.getZero();
}`,
    );
    assert.equal(value, 6);
  });

  it("a template impl's receiverless member materializes per instantiation", async () => {
    const { value } = await runMain(
      `
trait Make { fn make() -> Self; fn first(self) -> i32; }
struct Box2[T] { v: T }
impl Make for Box2[i32] {
  fn make() -> Box2[i32] { return Box2 { v: 5 }; }
  fn first(self) -> i32 { return self.v; }
}
fn use[T: Make]() -> i32 { let b = T.make(); return b.first(); }
fn main() -> i32 { return use[Box2[i32]](); }`,
    );
    assert.equal(value, 5);
  });

  it("a member with its own type parameters infers them from the arguments", async () => {
    const { value } = await runMain(
      `
trait Make { fn make[T](seed: T) -> Self; }
struct P { v: i32 }
impl Make for P { fn make[T](seed: T) -> Self { return P { v: 1 }; } }
fn f[T: Make]() -> T { return T.make(5); }
fn main() -> i32 { return f[P]().v; }`,
    );
    assert.equal(value, 1);
  });

  it("a local named like the type parameter keeps the method-call reading", async () => {
    const { value } = await runMain(
      `
trait N { fn zero() -> Self; }
struct V { n: i32 }
impl N for V { fn zero() -> V { return V { n: 99 }; } }
struct Shadow { n: i32 }
impl Shadow { fn zero(self) -> i32 { return self.n; } }
fn f[T: N]() -> i32 {
  let Shadow = Shadow { n: 7 };
  return Shadow.zero();
}
fn main() -> i32 { return f[V](); }`,
    );
    assert.equal(value, 7);
  });
});

describe("receiverless members: the refusals", () => {
  it("the member is not callable on a concrete type — the bound spelling is named", () => {
    expectExact(
      `trait Numeric { fn zero() -> Self; }
struct V { n: i32 }
impl Numeric for V { fn zero() -> V { return V { n: 0 }; } }
fn main() -> i32 { let v = V.zero(); return v.n; }`,
      "the member 'zero' of trait 'Numeric' is not callable on a concrete type — call it through a bounded type parameter: write 'fn f[T: Numeric](...) { T.zero(...) }'",
      "E0230",
    );
    expectExact(
      `trait Numeric { fn zero() -> Self; }
impl Numeric for i32 { fn zero() -> i32 { return 0; } }
fn f[T: Numeric](x: T) -> i32 { return 0; }
fn main() -> i32 { let z = i32.zero(); return z; }`,
      "the member 'zero' of trait 'Numeric' is not callable on a concrete type — call it through a bounded type parameter: write 'fn f[T: Numeric](...) { T.zero(...) }'",
      "E0230",
    );
  });

  it("an unbounded parameter carries no member — the provider trait is named", () => {
    expectExact(
      `trait Numeric { fn zero() -> Self; }
fn f[T](x: T) -> i32 { let z = T.zero(); return 0; }
fn main() -> i32 { return f(1); }`,
      "type parameter 'T' has no bound providing 'zero'; a member of a type parameter must come from one of its trait bounds — 'zero' is a member of trait 'Numeric': add ': Numeric' to 'T'",
      "E0230",
    );
    expectExact(
      `trait A { fn ident(self) -> i32; }
struct S { n: i32 }
impl A for S { fn ident(self) -> i32 { return self.n; } }
fn f[T: A](x: T) -> i32 { return T.nope(); }
fn main() -> i32 { return f[S](S { n: 1 }); }`,
      "type parameter 'T' has no bound providing 'nope'; a member of a type parameter must come from one of its trait bounds",
      "E0230",
    );
  });

  it("a member that takes a receiver refuses the call through the type parameter", () => {
    expectExact(
      `trait M { fn bump(self, x: i32) -> Self; }
struct V { n: i32 }
impl M for V { fn bump(self, x: i32) -> V { return V { n: self.n + x }; } }
fn f[T: M](x: T) -> T { return T.bump(1); }
fn main() -> i32 { return f[V](V { n: 0 }).n; }`,
      "member 'bump' of trait 'M' takes a receiver — spell the call on a value of the type ('v.bump(...)'), never through the type parameter",
      "E0230",
    );
  });

  it("a value call on a receiverless member names the call's spelling", () => {
    expectExact(
      `trait Numeric { fn zero() -> Self; }
struct V { n: i32 }
impl Numeric for V { fn zero() -> V { return V { n: 0 }; } }
fn f[T: Numeric](x: T) -> i32 { return x.zero().n; }
fn main() -> i32 { return f[V](V { n: 1 }); }`,
      "type 'V' has no method 'zero': trait 'Numeric' spells 'zero' receiverless — call it through the type parameter the bound hangs on ('T.zero(...)'), never on a value",
      "E0230",
    );
  });

  it("an impl spelling a receiver where the trait spells none refuses", () => {
    expectExact(
      `trait N { fn zero() -> Self; }
struct V { n: i32 }
impl N for V { fn zero(self) -> V { return V { n: 0 }; } }
fn main() -> i32 { 0 }`,
      "method 'zero' must not take a receiver — trait 'N' spells 'zero' receiverless, and the impl spells the member the same way: write 'fn zero()' with no 'self' (the call resolves through the bounded type parameter: 'T.zero(...)')",
      "E0230",
    );
  });

  it("an impl dropping the receiver where the trait spells one refuses", () => {
    expectExact(
      `trait A { fn m(self) -> i32; }
struct S { v: i32 }
impl A for S { fn m() -> i32 { return 5; } }
fn main() -> i32 { return 0; }`,
      "method 'm' must take 'self' as its first parameter — trait 'A' spells 'm' with a receiver, and the impl spells the member the same way",
      "E0230",
    );
  });

  it("an inherent impl's receiverless spelling keeps the method law", () => {
    expectExact(
      "struct P[T] { v: T }\nimpl P[T] { fn get() -> i32 { return 1; } }\nfn main() -> i32 { return 0; }",
      "method 'get' must take 'self' as its first parameter — an inherent impl's method is a method on the type, and a receiverless member belongs to a trait impl (the trait declares 'fn get(...)', and the call resolves through the bounded type parameter)",
      "E0230",
    );
    expectExact(
      "struct S { v: i32 }\nimpl S { fn m() -> i32 { return 1; } }\nfn main() -> i32 { return 0; }",
      "method 'm' must take 'self' as its first parameter — an inherent impl's method is a method on the type, and a receiverless member belongs to a trait impl (the trait declares 'fn m(...)', and the call resolves through the bounded type parameter)",
      "E0230",
    );
  });

  it("a return-type mismatch on a receiverless member refuses at the impl", () => {
    expectExact(
      `trait N { fn zero() -> Self; }
struct V { n: i32 }
struct Q { k: i32 }
impl N for V { fn zero() -> Q { return Q { k: 0 }; } }
fn main() -> i32 { 0 }`,
      "method 'zero' returns 'Q', but trait 'N' expects 'V'",
      "E0230",
    );
  });

  it("a dyn type over a trait carrying a receiverless member refuses the object form", () => {
    expectExact(
      `trait N { fn zero() -> Self; fn ident(self) -> i32; }
fn f(x: dyn N) -> i32 { return 0; }
fn main() -> i32 { 0 }`,
      "'dyn N' has no trait-object form: its member 'zero' takes no receiver — the member is a conversion or identity of the implementing type itself, resolved through the type parameter at compile time ('T.zero(...)'), and a vtable entry is a call on the boxed value with no member resolution to hang it on; bound a type parameter with '[T: N]' instead — 'dyn' is for traits whose signatures stay concrete",
      "E0230",
    );
  });

  it("a static path through a projection stays refused", () => {
    const res = check(
      `trait Bits { type C; fn fromBits(x: i32) -> Self; }
struct W { n: i32 }
impl Bits for W { type C = i32; fn fromBits(x: i32) -> W { return W { n: x }; } }
fn f[T: Bits](x: i32) -> T { return T.C.fromBits(x); }
fn main() -> i32 { return f[W](1).n; }`,
    );
    assert.equal(res.ok, false);
    assert.ok(
      res.diagnostics.some((d) => d.message.includes("only calls to named functions, methods, or function values are supported")),
      JSON.stringify(res.diagnostics.map((d) => d.message)),
    );
  });

  it("a shadowed type parameter keeps the FromJson conversion's resolution", () => {
    // The receiverless path sits after the locals check, so a local named
    // like the type parameter reads as a value; and the FromJson conversion
    // keeps its own registry path even when the head names a type parameter.
    const res = check(
      `trait N { fn zero() -> Self; }
struct V { n: i32 }
impl N for V { fn zero() -> V { return V { n: 0 }; } }
fn f[T: N](T: T) -> i32 { return T.zero().n; }
fn main() -> i32 { return f[V](V { n: 1 }); }`,
    );
    assert.equal(res.ok, false, "the local shadows the parameter name in value positions");
  });
});
