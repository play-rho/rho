import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse, check, compile, formatResult, FnDecl, BinaryExpr, CastExpr, Expr, NamedType, UnaryExpr, ForStmt, RangeExpr, AssignStmt } from "../src/index.js";

describe("parser", () => {
  it("parses structs, enums, functions, control flow, and match", () => {
    const src = `
      pub struct Point {
        x: i32,
        y: i32,
      }

      enum Maybe {
        Some(i32),
        None,
      }

      fn main() -> i32 {
        let mut p = Point { x: 1, y: 2 };
        p.x += 10;
        let m = Maybe.Some(p.x + p.y);
        let res = match m {
          Maybe.Some(v) => v,
          Maybe.None => 0,
        };
        if res > 0 { res } else { -1 }
      }
    `;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    assert.equal(module.items.length, 3);
    assert.equal(module.items[0]!.kind, "StructDecl");
    assert.equal(module.items[1]!.kind, "EnumDecl");
    assert.equal(module.items[2]!.kind, "FnDecl");
  });

  it("respects operator precedence in Pratt expression parser", () => {
    const src = `fn main() -> i32 { 1 + 2 * 3 - 4 / 2 }`;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0);
    const fn = module.items[0] as FnDecl;
    const tail = fn.body.tail as BinaryExpr;
    assert.equal(tail.kind, "BinaryExpr");
    assert.equal(tail.op, "-");
    assert.equal((tail.left as BinaryExpr).op, "+");
    assert.equal(((tail.left as BinaryExpr).right as BinaryExpr).op, "*");
    assert.equal((tail.right as BinaryExpr).op, "/");
  });

  it("parses bitwise operators tighter than equality but looser than shifts", () => {
    // Binding tightest to loosest: << >>, then &, then ^, then |, then ==.
    const src = `fn main() -> bool { 1 == 2 | 4 ^ 8 & 3 << 1 }`;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0);
    const fn = module.items[0] as FnDecl;
    // 1 == (2 | (4 ^ (8 & (3 << 1))))
    const eq = fn.body.tail as BinaryExpr;
    assert.equal(eq.op, "==");
    assert.equal((eq.left as any).kind, "IntLitExpr");
    const or = eq.right as BinaryExpr;
    assert.equal(or.op, "|");
    const xor = or.right as BinaryExpr;
    assert.equal(xor.op, "^");
    const and = xor.right as BinaryExpr;
    assert.equal(and.op, "&");
    const shl = and.right as BinaryExpr;
    assert.equal(shl.op, "<<");
  });

  it("parses additive expressions tighter than shift counts", () => {
    // 1 << 2 + 3 is 1 << (2 + 3), not (1 << 2) + 3.
    const src = `fn main() -> i32 { 1 << 2 + 3 }`;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0);
    const fn = module.items[0] as FnDecl;
    const shl = fn.body.tail as BinaryExpr;
    assert.equal(shl.op, "<<");
    assert.equal((shl.left as any).kind, "IntLitExpr");
    assert.equal((shl.right as BinaryExpr).op, "+");
  });

  it("binds a postfix method chain tighter than a binary operator", () => {
    // The documented law: `y / a.splat(2.0).ne(b)` is `y / (a.splat(2.0).ne(b))`,
    // never `(y / a.splat(2.0)).ne(b)` — the receiver's parentheses are what
    // spell the second tree. Both spellings parse clean; the law fixes which.
    const bare = parse(
      `fn f(y: F64x2) -> F64x2 { y / F64x2.splat(2.0).ne(F64x2.splat(0.0)) }`,
    );
    assert.equal(bare.diagnostics.length, 0, JSON.stringify(bare.diagnostics));
    const bareTail = (bare.module.items[0] as FnDecl).body.tail as BinaryExpr;
    assert.equal(bareTail.op, "/");
    assert.equal((bareTail.left as any).kind, "IdentExpr");
    const bareRight = bareTail.right as any;
    assert.equal(bareRight.kind, "CallExpr");
    assert.equal(bareRight.callee.kind, "FieldExpr");
    assert.equal(bareRight.callee.field, "ne");
    assert.equal(bareRight.callee.object.kind, "CallExpr");

    const parens = parse(
      `fn f(y: F64x2) -> F64x2 { (y / F64x2.splat(2.0)).ne(F64x2.splat(0.0)) }`,
    );
    assert.equal(parens.diagnostics.length, 0, JSON.stringify(parens.diagnostics));
    const parenTail = (parens.module.items[0] as FnDecl).body.tail as any;
    assert.equal(parenTail.kind, "CallExpr");
    assert.equal(parenTail.callee.kind, "FieldExpr");
    assert.equal(parenTail.callee.field, "ne");
    const receiver = parenTail.callee.object;
    assert.equal(receiver.kind, "BinaryExpr");
    assert.equal(receiver.op, "/");
  });

  it("parses comparisons tighter than bitwise operators", () => {
    // a & 2 == 2 groups as (a & 2) == 2 because & binds tighter than ==.
    const src = `fn main() -> bool { 3 & 2 == 2 && 1 | 2 > 1 }`;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0);
    const fn = module.items[0] as FnDecl;
    const andAnd = fn.body.tail as BinaryExpr;
    assert.equal(andAnd.op, "&&");
    const eq = andAnd.left as BinaryExpr;
    assert.equal(eq.op, "==");
    assert.equal((eq.left as BinaryExpr).op, "&");
    const gt = andAnd.right as BinaryExpr;
    assert.equal(gt.op, ">");
    assert.equal((gt.left as BinaryExpr).op, "|");
  });

  it("parses the range seam looser than every operator — endpoints at the loosest level", () => {
    // 0..n - 1 reads 0..(n - 1): the endpoint parses at the loosest level,
    // so the subtraction joins the end before the range seam sees it.
    const src = `fn main() -> i32 {
  let n = 5;
  let r = 0..n - 1;
  0
}`;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    const fn = module.items[0] as FnDecl;
    const init = (fn.body.stmts[1] as { init?: RangeExpr }).init;
    assert.ok(init && init.kind === "RangeExpr", "expected a RangeExpr initializer");
    assert.equal(init.inclusive, false);
    assert.equal((init.start as Expr).kind, "IntLitExpr");
    assert.equal((init.end as BinaryExpr).op, "-");
    assert.equal((init.end as BinaryExpr).right.kind, "IntLitExpr");
  });

  it("the range seam sits between '==' on both sides", () => {
    // a == b..c == d: the seam is the loosest operator, so the endpoints
    // are the full equality chains on each side.
    const src = `fn main() -> bool { a == b..c == d }`;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    const fn = module.items[0] as FnDecl;
    const range = fn.body.tail as RangeExpr;
    assert.equal(range.kind, "RangeExpr");
    assert.equal((range.start as BinaryExpr).op, "==");
    assert.equal((range.end as BinaryExpr).op, "==");
    assert.equal(((range.start as BinaryExpr).left as Expr).kind, "IdentExpr");
    assert.equal(((range.end as BinaryExpr).right as Expr).kind, "IdentExpr");
  });

  it("'||' binds tighter than the range seam on both endpoints", () => {
    const src = `fn main() -> bool { x || y..z || w }`;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    const fn = module.items[0] as FnDecl;
    const range = fn.body.tail as RangeExpr;
    assert.equal(range.kind, "RangeExpr");
    assert.equal((range.start as BinaryExpr).op, "||");
    assert.equal((range.end as BinaryExpr).op, "||");
  });

  it("assignment is looser than the range seam — 'r = 0..3' assigns the range", () => {
    const src = `fn main() -> i32 {
  let mut r = 0..2;
  r = 0..3;
  r.start
}`;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    const fn = module.items[0] as FnDecl;
    const assign = fn.body.stmts[1] as AssignStmt;
    assert.equal(assign.kind, "AssignStmt");
    assert.equal((assign.value as RangeExpr).kind, "RangeExpr");
    assert.equal(((assign.value as RangeExpr).end as Expr).kind, "IntLitExpr");
  });

  it("'..=' parses as an inclusive range value; '..' stays exclusive", () => {
    const src = `fn main() -> i32 {
  let a = 0..=9;
  let b = 0..9;
  0
}`;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    const fn = module.items[0] as FnDecl;
    const a = (fn.body.stmts[0] as any).init as RangeExpr;
    const b = (fn.body.stmts[1] as any).init as RangeExpr;
    assert.equal(a.kind, "RangeExpr");
    assert.equal(a.inclusive, true);
    assert.equal(b.kind, "RangeExpr");
    assert.equal(b.inclusive, false);
  });

  it("the for-head endpoint parses at the loosest level too", () => {
    // for i in 0..n - 1 walks to n - 1: the iterable range's end is the
    // subtraction, not the bare name.
    const src = `fn main() -> i32 {
  let n = 5;
  let mut s = 0;
  for i in 0..n - 1 {
    s += i;
  }
  s
}`;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    const fn = module.items[0] as FnDecl;
    const fors = fn.body.stmts.filter((st): st is ForStmt => st.kind === "ForStmt");
    assert.equal(fors.length, 1);
    const range = fors[0]!.iterable.kind === "range" ? fors[0]!.iterable : undefined;
    assert.ok(range, "expected a range iterable");
    assert.equal((range.end as BinaryExpr).op, "-");
  });

  it("parses every compound assignment operator", () => {
    const src = `fn main() -> i32 {
      let mut a = 1;
      a += 1;
      a -= 1;
      a *= 2;
      a /= 2;
      a %= 2;
      a &= 2;
      a |= 2;
      a ^= 2;
      a <<= 2;
      a >>= 2;
      a
    }`;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0);
    const fn = module.items[0] as FnDecl;
    const ops = fn.body.stmts
      .filter((s) => s.kind === "AssignStmt")
      .map((s) => (s as any).op);
    assert.deepEqual(ops, ["+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<=", ">>="]);
  });

  it("parses for statements over ranges and arrays", () => {
    const src = `
      fn main() -> i32 {
        let mut sum = 0;
        for i in 0..10 {
          sum += i;
        }
        for j in 0..=10 {
          sum += j;
        }
        for v in items {
          sum += v;
        }
        sum
      }
    `;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    const fn = module.items[0] as FnDecl;
    const fors = fn.body.stmts.filter((s): s is ForStmt => s.kind === "ForStmt");
    assert.equal(fors.length, 3);

    const excl = fors[0]!;
    assert.equal(excl.name, "i");
    const exclRange = excl.iterable.kind === "range" ? excl.iterable : undefined;
    assert.ok(exclRange, "expected a range iterable");
    assert.equal(exclRange.inclusive, false);
    assert.ok(exclRange.start !== undefined && exclRange.start.kind === "IntLitExpr");
    assert.ok(exclRange.end !== undefined && exclRange.end.kind === "IntLitExpr");
    assert.equal(excl.body.stmts.length, 1);

    const incl = fors[1]!;
    const inclRange = incl.iterable.kind === "range" ? incl.iterable : undefined;
    assert.ok(inclRange, "expected a range iterable");
    assert.equal(inclRange.inclusive, true);

    const arr = fors[2]!;
    assert.equal(arr.name, "v");
    const arrExpr = arr.iterable.kind === "expr" ? arr.iterable.expr : undefined;
    assert.ok(arrExpr, "expected an expression iterable");
    assert.equal(arrExpr.kind, "IdentExpr");
  });

  it("parses a range whose bound is a method call", () => {
    const src = `
      fn main() -> i32 {
        let mut sum = 0;
        for i in 0..items.len() {
          sum += i;
        }
        sum
      }
    `;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    const fn = module.items[0] as FnDecl;
    const loop = fn.body.stmts.find((s): s is ForStmt => s.kind === "ForStmt")!;
    const range = loop.iterable.kind === "range" ? loop.iterable : undefined;
    assert.ok(range, "expected a range iterable");
    assert.ok(range.end !== undefined && range.end.kind === "CallExpr");
  });

  it("reports for statements missing 'in' or a body", () => {
    const noIn = parse(`fn main() -> i32 {\n  for i 0..10 { }\n  0\n}\n`);
    assert.ok(noIn.diagnostics.some((d) => d.message.includes("expected 'in'")));

    const noBody = parse(`fn main() -> i32 {\n  for i in 0..10\n  0\n}\n`);
    assert.ok(noBody.diagnostics.some((d) => d.message.includes("expected '{'")));

    const noIterable = parse(`fn main() -> i32 {\n  for i in { }\n  0\n}\n`);
    assert.ok(noIterable.diagnostics.some((d) => d.message.includes("expected an iterable after 'in'")));
  });

  it("recovers from multiple syntax errors and returns multiple diagnostics", () => {
    const src = `
      fn bad1(x i32) -> i32 {
        let a = ;
        let b = 1 + * 2;
        a + b
      }

      ??? invalid top-level tokens

      fn bad2() -> i32 {
        let c = 10
        let d = 20;
        c + d
      }
    `;
    const { module, diagnostics } = parse(src);
    assert.ok(
      diagnostics.length >= 3,
      `expected >= 3 diagnostics from error recovery, got ${diagnostics.length}: ${JSON.stringify(diagnostics)}`,
    );
    // Both functions should still be parsed despite errors in between
    const fnNames = module.items
      .filter((i): i is FnDecl => i.kind === "FnDecl")
      .map((f) => f.name);
    assert.ok(fnNames.includes("bad1"));
    assert.ok(fnNames.includes("bad2"));
  });

  it("reports a bounded number of diagnostics for every unclosed-delimiter shape", () => {
    // Each broken file must parse without throwing, produce at least one
    // diagnostic, and never cascade into hundreds.
    const cases: [string, string][] = [
      ["unclosed paren at EOF", "fn main() -> i32 { (1 + 2"],
      ["unclosed brace at EOF", "fn main() -> i32 { let x = 1;"],
      ["unclosed bracket", "fn main() -> i32 { let a: Array[i32] = Array.new(); a[0 }"],
      ["missing comma between args", "fn f(a: i32, b: i32) -> i32 { a + b } fn main() -> i32 { f(1 2) }"],
      ["missing comma in struct literal", "struct P { x: i32, y: i32 } fn main() -> i32 { let p = P { x: 1 y: 2 }; p.x }"],
      ["trailing operator", "fn main() -> i32 { 1 + }"],
      ["operator run", "fn main() -> i32 { 1 + + + 2 }"],
      ["stray closing braces", "fn main() -> i32 { 1 } } } }"],
      ["missing semicolon", "fn main() -> i32 { let x = 1 let y = 2 x + y }"],
      ["else without if", "fn main() -> i32 { else { 1 } }"],
      ["match without scrutinee", "fn main() -> i32 { match { _ => 1 } }"],
      ["fn header without body", "fn main() -> i32;"],
      ["colon soup", "fn : : : main() -> i32 { 1 }"],
    ];
    for (const [name, src] of cases) {
      const { diagnostics } = parse(src);
      assert.ok(diagnostics.length >= 1, `${name}: expected at least one diagnostic`);
      assert.ok(
        diagnostics.length <= 40,
        `${name}: recovery cascaded to ${diagnostics.length} diagnostics`,
      );
    }
  });

  it("survives single-character mutations of every showcased example without throwing", () => {
    // Fuzz-lite: delete, duplicate, splice and brace-insert one byte at fixed
    // strides of each example. Recovery must terminate with diagnostics (or a
    // clean parse) and never an exception.
    const { readdirSync, readFileSync } = fs;
    const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../examples");
    const files = readdirSync(dir).filter((f) => f.endsWith(".rho"));
    assert.ok(files.length >= 5, "expected the showcased examples to exist");
    let mutations = 0;
    for (const f of files) {
      const text = readFileSync(path.join(dir, f), "utf8");
      const stride = Math.max(1, Math.floor(text.length / 20));
      for (let i = 0; i < text.length; i += stride) {
        for (const mutated of [
          text.slice(0, i) + text.slice(i + 1), // delete
          text.slice(0, i) + text[i] + text.slice(i), // duplicate
          text.slice(0, i) + ";" + text.slice(i + 1), // splice
          text.slice(0, i) + "}" + text.slice(i), // brace insert
        ]) {
          mutations += 1;
          assert.doesNotThrow(() => parse(mutated), `${f} mutation at ${i} threw`);
        }
      }
    }
    assert.ok(mutations > 500, `expected real coverage, ran ${mutations} mutations`);
  });
});

describe("parser: `as` casts", () => {
  it("parses `as` as a postfix operator binding tighter than binary operators", () => {
    const src = `fn main() -> i32 { 1 + x as i64 * 2 }`;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    const fn = module.items[0] as FnDecl;
    // 1 + ((x as i64) * 2)
    const add = fn.body.tail as BinaryExpr;
    assert.equal(add.kind, "BinaryExpr");
    assert.equal(add.op, "+");
    assert.equal(add.left.kind, "IntLitExpr");
    const mul = add.right as BinaryExpr;
    assert.equal(mul.op, "*");
    const cast = mul.left as CastExpr;
    assert.equal(cast.kind, "CastExpr");
    assert.equal(cast.expr.kind, "IdentExpr");
    assert.equal(cast.targetType.kind, "NamedType");
    assert.equal((cast.targetType as NamedType).name, "i64");
  });

  it("composes casts with field access, calls, chains, and unary minus", () => {
    const src = `
      fn main() -> i32 {
        let a = p.scale as i32;
        let b = f(1) as byte;
        let c = v as i64 as f64;
        let d = -x as i64;
        let e = (-x) as i64;
        a
      }
    `;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    const fn = module.items[0] as FnDecl;
    const stmts = fn.body.stmts as { kind: string; init: Expr }[];
    const initOf = (i: number): Expr => (stmts[i]!.init);

    // p.scale as i32  ->  CastExpr(PathExpr): the dotted chain is one path
    const a = initOf(0) as CastExpr;
    assert.equal(a.kind, "CastExpr");
    assert.equal(a.expr.kind, "PathExpr");
    assert.equal((a.targetType as NamedType).name, "i32");

    // f(1) as byte  ->  CastExpr(CallExpr)
    const b = initOf(1) as CastExpr;
    assert.equal(b.kind, "CastExpr");
    assert.equal(b.expr.kind, "CallExpr");

    // v as i64 as f64  ->  CastExpr(CastExpr(IdentExpr))
    const c = initOf(2) as CastExpr;
    assert.equal(c.kind, "CastExpr");
    assert.equal(c.expr.kind, "CastExpr");
    assert.equal((c.expr as CastExpr).expr.kind, "IdentExpr");
    assert.equal((c.targetType as NamedType).name, "f64");

    // -x as i64  ->  UnaryExpr(CastExpr): `as` binds tighter than unary minus
    const d = initOf(3) as UnaryExpr;
    assert.equal(d.kind, "UnaryExpr");
    assert.equal(d.operand.kind, "CastExpr");

    // (-x) as i64  ->  CastExpr(UnaryExpr)
    const e = initOf(4) as CastExpr;
    assert.equal(e.kind, "CastExpr");
    assert.equal(e.expr.kind, "UnaryExpr");
  });

  it("reports a syntax error when `as` is used as an identifier", () => {
    const { diagnostics } = parse("fn main() -> i32 { let as = 1; 0 }");
    assert.ok(
      diagnostics.some((d) => d.message.includes("expected")),
      `expected a parse diagnostic, got ${JSON.stringify(diagnostics)}`,
    );
  });
});

describe("parser: closures and function types", () => {
  it("parses a closure expression with typed params and return type", () => {
    const src = `
      fn main() -> i32 {
        let f = fn(x: i32, s: string) -> i32 { return x; };
        f(1, "a")
      }
    `;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    const fn = module.items[0] as FnDecl;
    const letStmt = fn.body.stmts[0] as { kind: string; init: Expr };
    assert.equal(letStmt.init.kind, "ClosureExpr");
    const closure = letStmt.init as unknown as {
      params: { name: string; type: { kind: string; name?: string } }[];
      returnType: { kind: string; name?: string };
      body: { kind: string };
    };
    assert.equal(closure.params.length, 2);
    assert.equal(closure.params[0]!.name, "x");
    assert.equal(closure.params[0]!.type.kind, "NamedType");
    assert.equal(closure.returnType.kind, "NamedType");
    assert.equal(closure.body.kind, "BlockExpr");
  });

  it("parses function types with parameter lists and return types", () => {
    const src = `
      fn apply(f: (i32, string) -> bool, v: i32, s: string) -> bool { f(v, s) }
      fn zero() -> () -> i32 { fn() -> i32 { return 0; } }
    `;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    const apply = module.items[0] as FnDecl;
    const fType = apply.params[0]!.type as unknown as { kind: string; params: { kind: string }[]; ret: { kind: string; name?: string } };
    assert.equal(fType.kind, "FnTypeExpr");
    assert.equal(fType.params.length, 2);
    assert.equal(fType.params[0]!.kind, "NamedType");
    assert.equal(fType.ret.kind, "NamedType");
    assert.equal(fType.ret.name, "bool");

    const zero = module.items[1] as FnDecl;
    const ret = zero.returnType as unknown as { kind: string; params: unknown[]; ret: { kind: string; name?: string } };
    assert.equal(ret.kind, "FnTypeExpr");
    assert.equal(ret.params.length, 0);
    assert.equal(ret.ret.name, "i32");
  });

  it("treats (i32) as a parenthesized type but (i32) -> i32 as a function type", () => {
    const src = `
      fn a(x: (i32)) -> i32 { x }
      fn b(f: (i32) -> i32) -> i32 { f(1) }
    `;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    const a = module.items[0] as FnDecl;
    assert.equal(a.params[0]!.type.kind, "NamedType");
    const b = module.items[1] as FnDecl;
    assert.equal(b.params[0]!.type.kind, "FnTypeExpr");
  });

  it("keeps a closure inside a block body without ending the block", () => {
    const src = `
      fn main() -> i32 {
        let f = fn() -> i32 {
          let x = 1;
          return x;
        };
        f()
      }
    `;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    const fn = module.items[0] as FnDecl;
    // The let is the first statement, the tail expression is the call.
    assert.equal(fn.body.stmts.length, 1);
    assert.equal(fn.body.tail?.kind, "CallExpr");
  });

  it("reports the missing return type of a closure", () => {
    const { diagnostics } = parse(`fn main() -> i32 { let f = fn(x: i32) { return x; }; f(1) }`);
    assert.ok(
      diagnostics.some((d) => d.message.includes("must declare a return type")),
      JSON.stringify(diagnostics),
    );
  });
});

describe("parser: not-yet-language shapes answer exactly one diagnostic", () => {
  // Each fixture is a shape the language does not have (Rust muscle memory:
  // the `ref` borrow pattern, a `where` clause). The parser recognizes the
  // shape, answers ONCE, and consumes the whole construct so no cascade of
  // `expected` lines follows it. (The trait method's default body was on
  // this list until the trait-system landing made it the language — it now
  // parses whole; its pins live beside the checker's trait-defaults suite.)
  it("a trait method with a default body parses whole — the form the impls inherit", () => {
    const src = "trait T { fn m(self) -> i32 { 42 } }\nfn main() -> i32 { 0 }";
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics.map((d) => d.message)));
    const trait = module.items.find((item) => item.kind === "TraitDecl") as {
      methods: { body?: unknown }[];
    };
    assert.equal(trait.methods.length, 1);
    assert.ok(trait.methods[0]!.body !== undefined, "the default body rode the signature");
  });

  it("two trait methods, one with a default body, keep both members", () => {
    const src = "trait T { fn a(self) -> i32 { 1 } fn b(self) -> i32; }\nfn main() -> i32 { 0 }";
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics.map((d) => d.message)));
    const trait = module.items.find((item) => item.kind === "TraitDecl") as {
      methods: { name: string; body?: unknown }[];
    };
    assert.deepEqual(trait.methods.map((m) => m.name), ["a", "b"]);
    assert.ok(trait.methods[0]!.body !== undefined);
    assert.ok(trait.methods[1]!.body === undefined);
  });

  it("a malformed default body answers once and the trait parses on", () => {
    // The default-body law's one-diagnostic voice: the block's own error is
    // the whole answer — the trait's remaining member parses on, never a
    // cascade off every token inside the block.
    const src = "trait T { fn m(self) -> i32 { return self.n } fn j(self) -> i32; }";
    const { diagnostics } = parse(src);
    assert.equal(diagnostics.length, 1, JSON.stringify(diagnostics.map((d) => d.message)));
  });

  it("a `ref mut` pattern answers once; the arm recovers as the binding it names", () => {
    // The single-arm shape: the recovered binding covers the scrutinee, so
    // the whole compile carries exactly the one diagnostic.
    const src = "fn main() -> i32 { let x = 5; let r = match x { ref mut y => y }; r }";
    const { diagnostics } = check(src);
    assert.equal(diagnostics.length, 1, JSON.stringify(diagnostics.map((d) => d.message)));
    assert.equal(diagnostics[0]!.code, "E0100");
    assert.match(diagnostics[0]!.message, /there is no 'ref' pattern/);
  });

  it("a plain `ref` pattern answers once too, and later arms stay reachable", () => {
    // The two-arm shape: recovery is the by-value binding the language
    // would have written, so the only follow-up is the honest unreachable-arm
    // warning — never a cascade of E0100s.
    const src = "fn main() -> i32 { let x = 5; let r = match x { ref y => y, _ => 0 }; r }";
    const { diagnostics } = check(src);
    const errors = diagnostics.filter((d) => d.severity === "error");
    assert.equal(errors.length, 1, JSON.stringify(diagnostics.map((d) => [d.code, d.message])));
    assert.match(errors[0]!.message, /there is no 'ref' pattern/);
    for (const d of diagnostics) {
      assert.ok(d.code !== "W0200" || errors[0]!.start < d.start, "a warning may follow, never a second parse error");
    }
  });

  it("a `where` clause answers once and the declaration parses on", () => {
    const src =
      "trait Draw { fn draw(self) -> i32; }\nfn f[T: Draw](x: T) -> T where T: Draw { return x; }\nfn main() -> i32 { 0 }";
    const { diagnostics } = check(src);
    assert.equal(diagnostics.length, 1, JSON.stringify(diagnostics.map((d) => d.message)));
    assert.equal(diagnostics[0]!.code, "E0100");
    assert.match(diagnostics[0]!.message, /there are no 'where' clauses yet/);
  });

  it("the recoveries never lose a later method, arm or function", () => {
    const src = [
      "trait T { fn a(self) -> i32 { 1 } fn b(self) -> i32; }",
      "fn g() -> i32 { let x = 5; let r = match x { ref y => y, _ => 0 }; return r + x; }",
      "fn h[T: T2](x: T) -> T where T: T2 { return x; }",
      "trait T2 { fn t(self) -> i32; }",
      "fn main() -> i32 { 0 }",
    ].join("\n");
    const { module, diagnostics } = parse(src);
    const errors = diagnostics.filter((d) => d.severity === "error");
    // Two, not three: the trait method's default body joined the language
    // (the trait-system landing), so only the `ref` pattern and the `where`
    // clause still answer.
    assert.equal(errors.length, 2, JSON.stringify(diagnostics.map((d) => [d.code, d.message])));
    // The recovered constructs parsed whole: the trait kept both methods,
    // the function kept its body, the where-clause fn kept its signature.
    const trait = module.items.find((item) => item.kind === "TraitDecl");
    assert.ok(trait !== undefined);
    const fnH = module.items.find(
      (item): item is Extract<typeof item, { kind: "FnDecl"; params: { name: string }[] }> =>
        item.kind === "FnDecl" && item.name === "h",
    );
    assert.ok(fnH !== undefined, JSON.stringify(module.items.map((i) => (i as { name?: string }).name)));
    assert.equal(fnH.params.length, 1);
  });
});

describe("parser: nesting depth guard", () => {
  // Depths are relative, never pinned to the numeric limit: the over-limit
  // sources sit far above any limit the parser could plausibly have, the
  // under-limit sources far below it.
  const DEEP = 5000;
  const MODERATE = 100;

  function nestedParens(n: number): string {
    return `fn main() -> i32 { ${"(".repeat(n)}1${")".repeat(n)} }`;
  }
  function binaryChain(n: number): string {
    return `fn main() -> i32 { 0${"+1".repeat(n)} }`;
  }
  function nestedMatches(n: number): string {
    let inner = "0";
    for (let i = 0; i < n; i++) inner = `match x { _ => ${inner}, }`;
    // `x` must resolve, or the checker would add one error per surviving arm
    // on top of the parser's nesting diagnostic.
    return `fn main() -> i32 { 0 } fn probe(x: i32) -> i32 { ${inner} }`;
  }
  function elseIfChain(n: number): string {
    let inner = "0";
    for (let i = 0; i < n; i++) inner = `if true { 1 } else ${inner}`;
    return `fn main() -> i32 { ${inner.replace(/0$/, "{ 0 }")} }`;
  }

  it("a file nested far past the limit reports a diagnostic instead of throwing (parens)", () => {
    const result = compile(nestedParens(DEEP));
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) => d.message.includes("nested too deeply")),
      JSON.stringify(result.diagnostics),
    );
    assert.ok(result.diagnostics.length < 10, "recovery must not cascade");
  });

  it("the nesting guard also covers unary spines, call chains, patterns and interpolations", () => {
    const unary = `fn main() -> i32 { ${"-".repeat(DEEP)}1 }`;
    assert.ok(
      compile(unary).diagnostics.some((d) => d.message.includes("nested too deeply")),
      "unary spines are guarded",
    );
    const calls = `fn f(x: i32) -> i32 { x }\nfn main() -> i32 { ${"f(".repeat(DEEP)}0${")".repeat(DEEP)} }`;
    assert.ok(
      compile(calls).diagnostics.some((d) => d.message.includes("nested too deeply")),
      "nested calls are guarded",
    );
    const pattern = `enum E { V(E), N }\nfn f(e: E) -> i32 { match e { ${"E.V(".repeat(DEEP)}_${")".repeat(DEEP)} => 1, _ => 0 } }\nfn main() -> i32 { f(E.N) }`;
    assert.ok(
      compile(pattern).diagnostics.some((d) => d.message.includes("nested too deeply")),
      "nested patterns are guarded",
    );
    const interp =
      'fn main() -> i32 { let s = "${' + "(".repeat(DEEP) + "1" + ")".repeat(DEEP) + '}"; 0 }';
    assert.ok(
      compile(interp).diagnostics.some((d) => d.message.includes("nested too deeply")),
      "deeply nested parenthesized expressions inside interpolations are guarded",
    );
  });

  it("a file nested far past the limit reports a diagnostic instead of throwing (binary chain)", () => {
    const result = compile(binaryChain(DEEP));
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) => d.message.includes("nested too deeply")),
      JSON.stringify(result.diagnostics),
    );
    assert.ok(result.diagnostics.length < 10, "recovery must not cascade");
  });

  it("a file nested far past the limit reports a diagnostic instead of throwing (match arms)", () => {
    const result = compile(nestedMatches(DEEP));
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) => d.message.includes("nested too deeply")),
      JSON.stringify(result.diagnostics),
    );
    assert.ok(result.diagnostics.length < 10, "recovery must not cascade");
  });

  it("a file nested far past the limit reports a diagnostic instead of throwing (else-if)", () => {
    const result = compile(elseIfChain(DEEP));
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) => d.message.includes("nested too deeply")),
      JSON.stringify(result.diagnostics),
    );
    assert.ok(result.diagnostics.length < 10, "recovery must not cascade");
  });

  it("moderate depth parses cleanly for every construct family", () => {
    for (const [name, source] of [
      ["parens", nestedParens(MODERATE)],
      ["chain", binaryChain(MODERATE)],
      ["match", nestedMatches(MODERATE)],
      ["else-if", elseIfChain(MODERATE)],
    ] as const) {
      const { diagnostics } = parse(source);
      assert.deepEqual(diagnostics, [], `${name} should parse without diagnostics`);
    }
  });

  it("moderate depth compiles and formats without the formatter blowing up", () => {
    const source = nestedParens(MODERATE);
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));

    const formatted = formatResult(source);
    assert.deepEqual(formatted.diagnostics, []);
    assert.equal(formatted.changed, true);
    assert.deepEqual(parse(formatted.text).diagnostics, [], "formatted output re-parses");
  });

  it("the guard leaves ordinary deep-enough code alone (check stays clean)", () => {
    const source = binaryChain(200);
    const result = check(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });
});

// Every parser diagnostic must be reachable and pinned by an exact message.
// The triggers here were chosen so the target message is among the reported
// diagnostics; recovery may add follow-up errors, which is fine.
describe("parser: diagnostic messages are pinned", () => {
  /** Assert the source parses with a diagnostic of exactly this message. */
  function expectMessage(src: string, message: string): void {
    const { diagnostics } = parse(src);
    assert.ok(
      diagnostics.some((d) => d.message === message),
      `expected '${message}' in: ${JSON.stringify(diagnostics.map((d) => d.message))}`,
    );
  }

  it("a single-element tuple literal with a trailing comma is rejected", () => {
    expectMessage(
      "fn main() { let x = (1,); }",
      "single-element tuples are not supported; '(x)' is just 'x'",
    );
  });

  it("a one-element destructuring pattern is rejected", () => {
    expectMessage(
      "fn main() { let (x) = 1; }",
      "a one-element destructuring pattern is not supported; write 'let x = ...' without the parentheses",
    );
  });

  it("a missing semicolon between statements is reported", () => {
    expectMessage("fn main() { 1 2 }", "expected ';' or '}' after expression, found '2'");
  });

  it("an impl body only accepts methods", () => {
    expectMessage(
      "trait T {} struct S {} impl T for S { let x = 1; }",
      "expected 'fn' in impl block, found 'let'",
    );
  });

  it("'for' needs 'in' after the loop variable", () => {
    expectMessage("fn main() { for i 5 {} }", "expected 'in' after 'for i', found '5'");
  });

  it("an iterable may not be omitted before the loop body", () => {
    expectMessage("fn main() { for i in { } }", "expected an iterable after 'in', found '{'");
  });

  it("an import needs a path string, not an identifier", () => {
    expectMessage(
      "import vector;",
      'expected a module path string after \'import\' (for example import "vector"), found \'vector\'',
    );
  });

  it("an empty interpolation is an error", () => {
    expectMessage('fn main() { let s = "a${}b"; }', "expected an expression in string interpolation");
  });

  it("a stray token in an interpolation is named", () => {
    expectMessage('fn main() { let s = "a${1 ; 2}b"; }', "unexpected ';' in string interpolation");
  });

  it("'let' needs an initializer expression", () => {
    expectMessage("fn main() { let x = ; }", "expected expression, found ';'");
  });

  it("a character that starts no token reports once, from the lexer, escaped", () => {
    // The lexer's E0009 names the character at its span; the parser stays
    // silent (a second report at the same spot adds nothing), and E0009 must
    // not pass an invisible character through raw.
    const nul = "fn main() { let x = " + String.fromCharCode(0) + "; }";
    const { diagnostics } = parse(nul);
    const hits = diagnostics.filter((d) => d.message.includes("\\u{0}"));
    assert.equal(hits.length, 1, `one report only: ${JSON.stringify(diagnostics)}`);
    assert.equal(hits[0]!.message, "unexpected character '\\u{0}'");
  });

  it("a float must spell digits on both sides of the dot", () => {
    // `5.` lexes as the integer 5 and then a field-access dot; `.5` is not a
    // literal at all. Both are syntax errors pointing at the dot.
    expectMessage("fn main() -> i32 { let x = 5.; }", "expected field name, found ';'");
    expectMessage("fn main() -> i32 { let x = .5; }", "expected expression, found '.'");
  });

  it("a lone CR is whitespace, so old-Mac line endings parse", () => {
    const result = compile("fn main() -> i32 {\r  print(1);\r  return 0;\r}");
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("a match arm needs a pattern before '=>'", () => {
    expectMessage("fn main() { let e = 1; match e { => 1, } }", "expected pattern, found '=>'");
  });

  it("only items may appear at the top level", () => {
    expectMessage(
      "let x = 5;",
      "expected top-level item ('fn', 'struct', 'enum', 'trait', 'impl', 'import', 'const', or 'extern'), found 'let'",
    );
  });

  it("'impl' needs a trait name before 'for'", () => {
    expectMessage("struct S {} impl for S {}", "expected trait name before 'for'");
  });

  it("an empty type position is an error", () => {
    expectMessage("fn main() { let x: = 1; }", "expected type, found '='");
  });

  it("a bracketed call whose entries spell no types is now the const-argument reading, refused at the checker", () => {
    // The const-generics landing grew the entry grammar: an integer literal
    // (or arithmetic over constants) is a CONST argument slot, so `id[1,
    // 2](5)` parses clean as the typed-call shape it spells — and the
    // CHECKER refuses it, naming the arity (`id` takes one type parameter,
    // and neither entry names a type). The old index-reading message moved
    // with the grammar; the single-entry numeric list on a local callee
    // still heals to an index at the checker (pinned in generics.test).
    const res = check("fn id[T](x: T) -> T { x } fn main() { id[1, 2](5); }");
    assert.equal(res.ok, false);
    assert.ok(
      res.diagnostics.some((d) => d.message.includes("'id' expects 1 type argument(s), found 2")),
      `expected the arity refusal, got: ${JSON.stringify(res.diagnostics.map((d) => d.message))}`,
    );
  });
});

describe("parser: postfix-chain depth guard", () => {
  const DEEP = 5000;

  it("field, try and cast chains report a diagnostic instead of throwing", () => {
    const base = "fn main() -> i32 { ";
    // Field chains on a plain struct type.
    const fieldSrc = `struct S { x: i32 }\n${base}let s = S { x: 1 }; return ${"s.".repeat(DEEP)}x; }`;
    const result = compile(fieldSrc);
    assert.ok(
      result.diagnostics.some((d) => d.message.includes("nested too deeply")),
      JSON.stringify(result.diagnostics.slice(0, 5)),
    );
    assert.ok(result.diagnostics.length < 10, "recovery must not cascade");

    // Try-operator chains: parse-level only, the checker never sees it.
    const trySrc = `${base}0${"?".repeat(DEEP)} }`;
    const parsed = parse(trySrc);
    assert.ok(
      parsed.diagnostics.some((d) => d.message.includes("nested too deeply")),
      JSON.stringify(parsed.diagnostics.slice(0, 5)),
    );

    // Cast chains.
    const castSrc = `${base}0${" as i32".repeat(DEEP)} }`;
    const castParsed = parse(castSrc);
    assert.ok(
      castParsed.diagnostics.some((d) => d.message.includes("nested too deeply")),
      JSON.stringify(castParsed.diagnostics.slice(0, 5)),
    );
  });
});
