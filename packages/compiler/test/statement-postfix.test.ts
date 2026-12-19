import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  formatResult,
  instantiateRho,
  parse,
  ArrayLitExpr,
  BlockExpr,
  CallExpr,
  ExprStmt,
  FnDecl,
  IfExpr,
} from "../src/index.js";

// The statement-position postfix law: a leading `(` or `[` after a block-like
// statement (if, match, block, closure) always begins a fresh expression
// statement — neither glues onto the previous statement's value. The bug this
// pins shut: the line after `if cond { }` opening with `(f())` parsed as one
// `(ifexpr)(f())` call on the if's value, which the checker answered with
// E0205 "value of type 'unit' is not callable" while the statement after the
// paren line was reported as a stray token; a line opening with `[1, 2]`
// glued the same way as an index on the if's value. The same glue hit match
// statements, bare blocks and let initializers alike.
//
// In ordinary expression position the postfix grammar is untouched: an if
// whose branches carry function values is still callable through the
// value-carrying spelling `(if cond { f } else { g })(x)`, an if whose
// branches carry array values is still indexable through
// `(if cond { a } else { b })[0]` (and the direct spelling too), and the
// immediately-invoked closure `fn(x: i32) -> i32 { ... }(5)` keeps working
// (pinned in interp-spec).

const IMPORTS = { proc_exit: () => undefined, oom: () => { throw new Error("out of memory"); } };

async function runMain(source: string): Promise<{ value: unknown; stdout: string; liveObjects: number }> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => `${d.code ?? ""}${d.message}`).join("; ")}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  let stdout = "";
  const instance = await instantiateRho(result.wasm.slice(), (text) => {
    stdout += text;
  });
  const main = instance.exports["main"] as () => unknown;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  return { value, stdout, liveObjects: live() };
}

/** The statements of `main`'s body. */
function mainStmts(source: string): { stmts: ExprStmt[]; tail: unknown } {
  const { module, diagnostics } = parse(source);
  assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
  const fn = module.items.find((i) => i.kind === "FnDecl" && (i as FnDecl).name === "main") as FnDecl;
  const body = fn.body as BlockExpr;
  return { stmts: body.stmts as ExprStmt[], tail: body.tail };
}

/** Statement kinds for failure messages; `let` statements carry no `.expr`. */
function kindsOf(stmts: { kind: string; expr?: { kind: string } }[]): string[] {
  return stmts.map((s) => (s.expr !== undefined ? `${s.kind}/${s.expr.kind}` : s.kind));
}

describe("parser: a leading '(' or '[' after a block-like statement starts a fresh statement", () => {
  it("an if statement followed by a parenthesized call parses as two statements", () => {
    const { stmts, tail } = mainStmts(`
      fn main() -> i32 {
        if true { }
        (f());
        0
      }
      fn f() -> i32 { 7 }
    `);
    assert.equal(stmts.length, 2, `two statements, got ${JSON.stringify(kindsOf(stmts))}`);
    assert.equal(stmts[0]!.expr.kind, "IfExpr");
    const call = stmts[1]!.expr as CallExpr;
    assert.equal(call.kind, "CallExpr");
    // The load-bearing bit: the if is not the call's callee.
    assert.notEqual(call.callee.kind, "IfExpr");
    assert.equal(call.callee.kind, "IdentExpr");
    assert.equal((tail as { kind: string }).kind, "IntLitExpr");
  });

  it("the same shape without a semicolon reports only the missing-semicolon law, never a call error", () => {
    // The exact repro shape: `(f())` is a fresh statement, so the missing `;`
    // before `0` is the ordinary semicolon law (E0100). The pre-fix run also
    // produced E0205 "value of type 'unit' is not callable" at the if — the
    // glue this grammar rule removes — and that report must stay gone.
    const { diagnostics } = parse(`
      fn main() -> i32 {
        if true { }
        (f())
        0
      }
      fn f() -> i32 { 7 }
    `);
    assert.ok(
      diagnostics.some((d) => d.message === "expected ';' or '}' after expression, found '0'"),
      `missing-semicolon report expected: ${JSON.stringify(diagnostics.map((d) => d.message))}`,
    );
    assert.ok(
      !diagnostics.some((d) => d.message.includes("not callable")),
      `no not-callable report may survive: ${JSON.stringify(diagnostics.map((d) => d.message))}`,
    );
  });

  it("a match statement followed by a parenthesized call parses as two statements", () => {
    const { stmts } = mainStmts(`
      fn main() -> i32 {
        let x = 1;
        match x { _ => 0 }
        (f());
        0
      }
      fn f() -> i32 { 7 }
    `);
    assert.equal(stmts.length, 3, `let, match, call: ${JSON.stringify(kindsOf(stmts))}`);
    assert.equal(stmts[1]!.expr.kind, "MatchExpr");
    assert.equal(stmts[2]!.expr.kind, "CallExpr");
    assert.notEqual((stmts[2]!.expr as CallExpr).callee.kind, "MatchExpr");
  });

  it("a bare block followed by a parenthesized call parses as two statements", () => {
    const { stmts } = mainStmts(`
      fn main() -> i32 {
        {
          let a = 1;
        }
        (f());
        0
      }
      fn f() -> i32 { 7 }
    `);
    assert.equal(stmts.length, 2, `block, call: ${JSON.stringify(kindsOf(stmts))}`);
    assert.equal(stmts[0]!.expr.kind, "BlockExpr");
    assert.equal(stmts[1]!.expr.kind, "CallExpr");
    assert.notEqual((stmts[1]!.expr as CallExpr).callee.kind, "BlockExpr");
  });

  it("an if statement followed by an array-literal statement parses as two statements", () => {
    const { stmts, tail } = mainStmts(`
      fn main() -> i32 {
        if true { }
        [1, 2, 3];
        0
      }
    `);
    assert.equal(stmts.length, 2, `if, array: ${JSON.stringify(kindsOf(stmts))}`);
    assert.equal(stmts[0]!.expr.kind, "IfExpr");
    // The load-bearing bit: the bracket line is an array literal of its own,
    // not an index on the if's value.
    assert.equal(stmts[1]!.expr.kind, "ArrayLitExpr");
    assert.notEqual(stmts[1]!.expr.kind, "IndexExpr");
    assert.equal((tail as { kind: string }).kind, "IntLitExpr");
  });
});

describe("run: the paren statement after a block-like statement executes its call", () => {
  it("an if statement then '(f());' runs f and keeps the tail", async () => {
    const { value, stdout, liveObjects } = await runMain(`
      fn f() -> i32 { println("f ran"); 7 }

      fn main() -> i32 {
        if true { }
        (f());
        0
      }
    `);
    assert.equal(value, 0);
    assert.ok(stdout.includes("f ran"), `f must run: ${JSON.stringify(stdout)}`);
    assert.equal(liveObjects, 0);
  });

  it("a match statement then '(g());' runs g", async () => {
    const { stdout, liveObjects } = await runMain(`
      fn g() -> i32 { println("g ran"); 3 }

      fn main() -> i32 {
        let x = 1;
        match x { _ => 0 }
        (g());
        0
      }
    `);
    assert.ok(stdout.includes("g ran"), `g must run: ${JSON.stringify(stdout)}`);
    assert.equal(liveObjects, 0);
  });

  it("a parenthesized tuple tail after an if statement — the spelling the media-image test had to route through a let binding", async () => {
    // `if` in statement position, then the block's tail opens with `(`. The
    // natural spelling used to glue into `(ifexpr)(n, "ok")` and fail E0205,
    // so the test suite had to spell it `let answer = (n, "ok"); answer`.
    const { value, stdout, liveObjects } = await runMain(`
      fn pick(n: i32) -> (i32, string) {
        if n > 0 {
          println("checked");
        }
        (n, "ok")
      }

      fn main() -> i32 {
        let r = pick(5);
        r.0
      }
    `);
    assert.equal(value, 5);
    assert.ok(stdout.includes("checked"), `the if statement must run: ${JSON.stringify(stdout)}`);
    assert.equal(liveObjects, 0);
  });

  it("a closure statement keeps its immediately-invoked call in expression position", async () => {
    // The gate is a statement-position law; ordinary expression positions —
    // including an if's function-valued branches called through
    // `(if cond { f } else { g })(x)` — keep the postfix call grammar.
    const { value, liveObjects } = await runMain(`
      fn f(x: i32) -> i32 { x * 10 }
      fn g(x: i32) -> i32 { x + 1 }

      fn main() -> i32 {
        let n = 1;
        let r = (if n == 1 { f } else { g })(2);
        let c = fn(x: i32) -> i32 { x * 2 }(21);
        r + c
      }
    `);
    assert.equal(value, 62);
    assert.equal(liveObjects, 0);
  });

  it("an if statement then '[1, 2, 3];' runs both statements in order", async () => {
    // The bracket twin of the paren law: the array literal after an if
    // statement is its own statement, never an index on the if's value.
    const { value, stdout, liveObjects } = await runMain(`
      fn main() -> i32 {
        if true { println("if ran"); }
        [1, 2, 3];
        println("after");
        0
      }
    `);
    assert.equal(value, 0);
    assert.ok(stdout.includes("if ran"), `the if statement must run: ${JSON.stringify(stdout)}`);
    assert.ok(stdout.includes("after"), `the bracket statement must not swallow the rest: ${JSON.stringify(stdout)}`);
    assert.equal(liveObjects, 0);
  });

  it("indexing an if's array value in expression position keeps working", async () => {
    // The gate is a statement-position law; ordinary expression positions —
    // paren-wrapped or the direct spelling — keep the postfix index grammar.
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let a = [10, 20, 30];
        let v = (if true { a } else { a })[1];
        let w = if true { a } else { a }[2];
        v + w
      }
    `);
    assert.equal(value, 50);
    assert.equal(liveObjects, 0);
  });
});

describe("formatter: the shape round-trips", () => {
  it("fmt of the shape is idempotent, keeps the comment, and the output re-parses to the same two statements", () => {
    const src = `fn f() -> i32 { println("f ran"); 7 }

fn main() -> i32 {
  if true { }
  // keep: this call is its own statement
  (f());
  0
}
`;
    const once = formatResult(src);
    assert.equal(once.unplacedComments, 0, `comment must place: ${JSON.stringify(once.diagnostics)}`);
    assert.ok(!once.text.includes("not callable"));
    const twice = formatResult(once.text);
    assert.equal(twice.text, once.text, "fmt-of-fmt must be idempotent");
    assert.ok(twice.text.includes("// keep: this call is its own statement"), "comment must survive");
    const { stmts } = mainStmts(twice.text);
    assert.equal(stmts[0]!.expr.kind, "IfExpr");
    assert.equal(stmts[1]!.expr.kind, "CallExpr");
    // And the formatted program still runs the call as its own statement.
    return runMain(twice.text).then(({ stdout }) => {
      assert.ok(stdout.includes("f ran"), `f must run after fmt: ${JSON.stringify(stdout)}`);
    });
  });
});

describe("checker: expression-position call errors are unchanged", () => {
  it("calling a non-callable if value in expression position still reports E0205 from the checker", () => {
    // A let initializer is expression position: the postfix call grammar
    // applies, and an if whose value is not a function answers there.
    const result = compile(`
      fn main() -> i32 {
        let n = 5;
        let x = if n > 0 { 1 } else { 2 } (5);
        x
      }
    `);
    assert.equal(result.ok, false, "expected a checker error");
    assert.ok(
      result.diagnostics.some((d) => d.message.includes("is not callable")),
      `not-callable report expected: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
    );
  });
});
