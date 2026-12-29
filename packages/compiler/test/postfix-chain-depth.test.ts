import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";
import { checkModule } from "../src/checker.js";
import { parse } from "../src/parser.js";
import type { Expr, FnDecl, ReturnStmt } from "../src/ast.js";

/**
 * The depth guard's postfix arms and the closure parameter list's recovery,
 * which no suite walked. The nesting-depth overflow is pinned in
 * nesting-limits.test.ts for the recursive paren form and the iterative
 * binary-fold form; the postfix loop keeps its own depth accounting per
 * step — index, slice, named field, tuple field, the dotted-float split, and
 * method calls — and each arm must refuse with the SAME one diagnostic,
 * recovered, not cascaded. Below the limit, long chains parse clean.
 * The dotted path chain (the `.` separator's PathExpr) charges the same
 * budget per segment and RELEASES the charge when the chain ends, so a file
 * may hold far more segments in total than one chain may — the accumulation
 * arm pins that release.
 * The closure parameter list pins: a non-identifier parameter is refused per
 * parameter and recovered at the comma, a `self` parameter spells the
 * receiver's type, and the light `=>` form's walls stay up.
 */

const DEPTH_MESSAGE = "expression is nested too deeply (over 600 nesting levels); split it into smaller parts";

function depthHits(source: string) {
  const result = check(source);
  return {
    result,
    hits: result.diagnostics.filter((d) => d.message === DEPTH_MESSAGE),
  };
}

describe("parser limits: the postfix chain depth arms", () => {
  it("a 700-long index chain reports the depth overflow exactly once", () => {
    // A chain of `[0]` steps: the postfix loop bumps the depth per index
    // expression, and step 601 refuses — once, at the chain, not per step.
    const { result, hits } = depthHits(`fn main() -> i32 { let a = [1]; return a${"[0]".repeat(700)}; }`);
    assert.equal(hits.length, 1, `exactly one depth diagnostic: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
    assert.equal(hits[0]!.code, "E0100");
  });

  it("a 700-long slice chain reports the depth overflow exactly once", () => {
    const { result, hits } = depthHits(`fn main() -> i32 { let a = [1, 2]; return a${"[0..2]".repeat(700)}.len() as i32; }`);
    assert.equal(hits.length, 1, `exactly one depth diagnostic: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
    assert.equal(hits[0]!.code, "E0100");
  });

  it("a 700-long named-field chain reports the depth overflow exactly once", () => {
    const { result, hits } = depthHits(
      `struct S { s: S2 }
      struct S2 { s: S3 }
      struct S3 { v: i32 }
      fn main() -> i32 { let a = S { s: S2 { s: S3 { v: 1 } } }; return a${".s".repeat(700)}.v; }`,
    );
    assert.equal(hits.length, 1, `exactly one depth diagnostic: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
    assert.equal(hits[0]!.code, "E0100");
  });

  it("a 700-long tuple-field chain reports the depth overflow exactly once", () => {
    const { result, hits } = depthHits(`fn main() -> i32 { let t = ((1, 2), 3); return t${".0".repeat(700)}.0; }`);
    assert.equal(hits.length, 1, `exactly one depth diagnostic: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
    assert.equal(hits[0]!.code, "E0100");
  });

  it("a dotted-float field chain splits per numeral and still refuses at the depth limit", () => {
    // `t.1.5` lexes as one FloatLit token; the postfix loop splits it into
    // one FieldExpr per numeral, each bumping the depth. A chain of these
    // still hits the same guard, once.
    const { result, hits } = depthHits(`fn main() -> i32 { let t = ((1, 2), 3); return t${".1.5".repeat(400)}.0; }`);
    assert.equal(hits.length, 1, `exactly one depth diagnostic: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
    assert.equal(hits[0]!.code, "E0100");
  });

  it("a 700-long method-call chain reports the depth overflow exactly once", () => {
    const { result, hits } = depthHits(`fn main() -> i32 { let a = [1]; return a${".len()".repeat(700)}; }`);
    assert.equal(hits.length, 1, `exactly one depth diagnostic: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
    assert.equal(hits[0]!.code, "E0100");
  });

  it("a chain the engine's own stack cannot walk still refuses with the spelled depth diagnostic, never a crash", () => {
    // The checker's stack seam: the parser's guard bounds every SOURCE-
    // built chain at 600, but the checker's own walk rides the engine's
    // real stack, and a chain near the parse ceiling can outrun it under
    // load (the flaky red this seam cures — the engine's RangeError used
    // to escape as a crash instead of the spelled refusal). The force here
    // is a hand-built AST (the parser cannot spell a chain past its own
    // guard): 5000 unary wrappers around main's return drive the checker's
    // recursion far past any engine state, deterministically. The seam's
    // law: exactly one depth diagnostic, the parser guard's own message
    // and E0100, the result a clean refusal — whether or not the engine
    // overflows (a surviving walk reports nothing further; the refusal is
    // the deep chain's own fact).
    const parsed = parse(`fn main() -> i32 { let a = [1]; return a; }`);
    assert.deepEqual(parsed.diagnostics, [], "the base module parses clean");
    const mainFn = parsed.module.items.find((item) => item.kind === "FnDecl" && item.name === "main") as FnDecl | undefined;
    assert.ok(mainFn !== undefined, "main is present");
    const ret = mainFn.body.stmts.find((s) => s.kind === "ReturnStmt") as ReturnStmt | undefined;
    assert.ok(ret !== undefined, "the return statement is present");
    let deep: Expr = { kind: "IdentExpr", name: "a", span: ret.span };
    for (let i = 0; i < 5000; i++) {
      deep = { kind: "UnaryExpr", op: "-", operand: deep, span: ret.span };
    }
    ret.value = deep;
    const result = checkModule(parsed.module);
    const hits = result.diagnostics.filter((d) => d.message === DEPTH_MESSAGE);
    assert.equal(hits.length, 1, `exactly one depth diagnostic: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`);
    assert.equal(hits[0]!.code, "E0100");
    assert.equal(result.ok, false, "the deep chain is a refusal");
  });

  it("a 300-long index chain parses without the depth diagnostic (the boundary from below)", () => {
    // The chain is type-nonsense (an i32 is indexed), but the PARSE is what
    // is under test: no depth refusal below the limit — the only diagnostic
    // is the ordinary type error.
    const { result, hits } = depthHits(`fn main() -> i32 { let a = [1]; return a${"[0]".repeat(300)}; }`);
    assert.equal(hits.length, 0, `no depth diagnostic below the limit: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
    const typeHits = result.diagnostics.filter((d) =>
      d.message === "cannot index a value of type 'i32'; write 'impl Index for i32' with 'fn get(self, i: i32) -> Item' to index it",
    );
    assert.equal(typeHits.length, 1, "the chain's one honest type refusal stays");
  });
});

describe("parser limits: the dotted path chain depth", () => {
  it("a 700-long dotted path reports the depth overflow exactly once", () => {
    // The primary ident chain builds one PathExpr for the whole dotted path,
    // which the checker desugars into a field chain of the same depth — so
    // the parser charges the nesting budget per segment. A path over the
    // limit refuses with the same one diagnostic, not per segment.
    const { result, hits } = depthHits(`fn main() -> i32 { let a = 1; return a${".b".repeat(700)}; }`);
    assert.equal(hits.length, 1, `exactly one depth diagnostic: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
    assert.equal(hits[0]!.code, "E0100");
  });

  it("a 300-long dotted path carries no depth refusal (the boundary from below)", () => {
    const { result, hits } = depthHits(`fn main() -> i32 { let a = 1; return a${".b".repeat(300)}; }`);
    assert.equal(hits.length, 0, `no depth diagnostic below the limit: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
  });

  it("many short dotted paths across one file never accumulate toward the limit", () => {
    // The charge releases when each chain ends: this file holds far more
    // path segments in total than one chain may carry. The regression this
    // pins — a depth leak that kept earlier chains' charges alive and tripped
    // the guard on a later innocent `while c < img.width * 3`.
    const stmts = Array.from({ length: 500 }, (_, i) => `let t${i} = p.x + p.y;`).join(" ");
    const src =
      `struct P { x: i32, y: i32 }\nfn main() -> i32 { let p = P { x: 1, y: 2 }; ${stmts} return p.x; }`;
    const { result, hits } = depthHits(src);
    assert.equal(hits.length, 0, `no depth diagnostic: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
    assert.equal(result.ok, true, `compiles clean: ${JSON.stringify(result.diagnostics.slice(0, 5))}`);
  });
});

describe("parser limits: the closure parameter list", () => {
  it("a non-identifier parameter is refused per parameter and recovered at the comma", () => {
    // `fn(1, 2) => 1`: each numeral refuses on its own line — the recovery
    // consumes up to the comma and carries on — so both bad parameters name
    // themselves, at their own spans.
    const result = check(`fn main() -> i32 { let g = fn(1, 2) => 1; return 0; }`);
    const hits = result.diagnostics.filter((d) => d.message === "expected parameter name, found '1'"
      || d.message === "expected parameter name, found '2'");
    assert.equal(hits.length, 2, `both parameters refuse: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`);
    assert.deepEqual([hits[0]!.start, hits[0]!.end], [30, 31]);
    assert.deepEqual([hits[1]!.start, hits[1]!.end], [33, 34]);
    assert.ok(hits.every((h) => h.code === "E0100"));
  });

  it("a lone comma parameter refuses once with the same voice", () => {
    const result = check(`fn main() -> i32 { let g = fn(,) => 1; return 0; }`);
    const hit = result.diagnostics.find((d) => d.message === "expected parameter name, found ','");
    assert.ok(hit !== undefined, `got: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
    assert.equal(hit.code, "E0100");
    assert.deepEqual([hit.start, hit.end], [30, 31]);
  });

  it("a dotted parameter refuses the dot and the missing colon, in order", () => {
    // `fn(a.b) => 0`: the name `a` is taken, the `.` cannot start a type, so
    // the list refuses the stray token first and the missing `:` second.
    const result = check(`fn main() -> i32 { let g = fn(a.b) => 0; return 0; }`);
    const dot = result.diagnostics[0]!;
    assert.equal(dot.message, "expected ')', found '.'");
    assert.deepEqual([dot.start, dot.end], [31, 32]);
    const colon = result.diagnostics[1]!;
    assert.equal(colon.message, "expected ':' after parameter name");
    assert.deepEqual([colon.start, colon.end], [30, 31]);
    assert.ok([dot, colon].every((d) => d.code === "E0100"));
  });

  it("a self parameter in a typed closure spells the receiver's type and counts as one parameter", async () => {
    // The closure parameter list gives a bare `self` the enclosing impl's
    // Self type; spelled `self: S` it is an ordinary S parameter — the call
    // passes the receiver explicitly and the body reads its fields.
    const compiled = compile(
      `struct S { x: i32 }
      impl S {
        fn twice(self) -> i32 {
          let f = fn(self: S) -> i32 { return self.x + self.x; };
          return f(self);
        }
      }
      fn main() -> i32 { return S { x: 21 }.twice(); }`,
    );
    assert.equal(
      compiled.ok,
      true,
      compiled.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "),
    );
    assert.ok(compiled.rcVerify?.ok, "RC balance must hold");
    const instance = await instantiateRho(compiled.wasm!.slice());
    assert.equal((instance.exports["main"] as () => number)(), 42);
  });

  it("calling a typed closure without its self parameter names the arity, with the fn type spelled", () => {
    const result = check(
      `struct S { x: i32 }
      impl S { fn twice(self) -> i32 { let f = fn(self: S) -> i32 { return self.x; }; return f(); } }
      fn main() -> i32 { return S { x: 1 }.twice(); }`,
    );
    const hit = result.diagnostics.find((d) =>
      d.message === "function of type '(S) -> i32' expects 1 argument(s), found 0",
    );
    assert.ok(hit !== undefined, `got: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`);
    assert.equal(hit.code, "E0224");
  });

  it("a bare self parameter in a light closure: Self resolves only inside an impl method", () => {
    // The parameter list gives a bare `self` the Self type. Inside an impl
    // method's body that type HAS a resolution — the impl's target — so the
    // closure checks (the trait system's default bodies are spelled against
    // the same Self). Outside one — a free function's body — Self names
    // nothing and refuses; spell the parameter `self: S` there.
    const inside = `struct S { x: i32 }
      impl S { fn twice(self) -> i32 { let f: (S) -> i32 = fn(self) => self.x; return f(self); } }
      fn main() -> i32 { return S { x: 1 }.twice(); }`;
    const insideResult = check(inside);
    assert.equal(insideResult.ok, true, JSON.stringify(insideResult.diagnostics));
    const outside = `struct S { x: i32 }
      fn main() -> i32 { let g = fn(self) => self.x; return 0; }`;
    const result = check(outside);
    const hit = result.diagnostics.find((d) => d.message === "unknown type 'Self'");
    assert.ok(hit !== undefined, `got: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`);
    assert.equal(hit.code, "E0207");
  });

  it("the light '=>' form keeps both of its walls up", () => {
    // A typed parameter is the typed form's territory, and a block body too.
    const typed = check(`fn main() -> i32 { let g = fn(x: i32) => x; return 0; }`);
    const typedHit = typed.diagnostics.find((d) =>
      d.message === "a '=>' closure takes bare parameter names — the expected fn type supplies them; write the typed form 'fn(x: T) -> R { ... }' instead",
    );
    assert.ok(typedHit !== undefined, `got: ${JSON.stringify(typed.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`);
    assert.equal(typedHit.code, "E0100");
    assert.deepEqual([typedHit.start, typedHit.end], [33, 36], "the span is the written parameter type");

    const block = check(`fn main() -> i32 { let g = fn(x) => { return x; }; return 0; }`);
    const blockHit = block.diagnostics.find((d) =>
      d.message === "a '=>' closure's body is a single expression — write the typed form 'fn(params) -> T { ... }' for a block body",
    );
    assert.ok(blockHit !== undefined, `got: ${JSON.stringify(block.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`);
    assert.equal(blockHit.code, "E0100");
    assert.deepEqual([blockHit.start, blockHit.end], [36, 37], "the span is the '{' opening the block body");
  });
});
