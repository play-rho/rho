/**
 * Field punning in struct literals: a bare identifier field (`P { x, y }`)
 * means `field: field` — the field name is bound to the in-scope value of
 * the same name. The parser desugars the pun to exactly the longhand
 * `field: field` (the value node is the identifier at the name's span), so
 * every stage below — the checker's binding resolution and field-type
 * unification, the RC pass, the lowering — sees the expression the pun
 * abbreviates, and the IR is byte-for-byte the longhand's.
 *
 * The laws under test:
 *
 * - Punning compiles and runs wherever a struct literal is legal (let
 *   initializers, arguments, returns, nested literals, the struct update's
 *   listed fields), and the written-order law carries over: punned fields
 *   evaluate in written order like any longhand init.
 * - The checker's diagnostics fire exactly as if written longhand — the
 *   "no such field" voice when a binding of the same name exists, the
 *   ordinary undefined-variable when the field is real but the binding is
 *   not, the ordinary type mismatch when the binding's type differs from
 *   the field's — with ONE extension: a bare identifier that is neither a
 *   field of the struct nor a binding in scope names both failures of the
 *   pun in a single pointed diagnostic.
 * - The formatter's canonical-form law: punned fields print as the bare
 *   name; longhand `x: x` prints verbatim (no normalization — matching
 *   rustfmt, both spellings are accepted input, punned is the output
 *   spelling only for input written punned); fmt∘fmt is idempotent and a
 *   comment with no legal slot still leaves the source untouched.
 * - The refusal paths are unchanged: a slice's no-literal refusal, the
 *   value-struct placement — punning adds no new ownership semantics, so
 *   the balance verifier stays green by construction (it sees the
 *   longhand's IR).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, formatResult, instantiateRho, parse } from "../src/index.js";

function errorsOf(source: string): string[] {
  return check(source).diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
}

/** Compile with a display path and run main through the text host. */
async function run(source: string, path = "test-struct-punning.rho"): Promise<{
  stdout: string;
  ret: unknown;
  liveObjects: number;
}> {
  const compiled = compile(source, { path });
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  assert.equal(
    compiled.rcVerify?.ok,
    true,
    `RC balance failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
  );
  let stdout = "";
  const instance = await instantiateRho(compiled.wasm.slice(), (text, fd) => {
    if (fd === 1) stdout += text;
  });
  const ret = (instance.exports.main as () => unknown)();
  const live = instance.exports["__rho_live_objects"] as () => number;
  return { stdout, ret, liveObjects: live() };
}

describe("punning: the parser's laws", () => {
  it("reads a bare identifier as `field: field` with the ident as the value", () => {
    const parsed = parse("fn main() -> i32 { let x = 1; let p = P { x, y: 2 }; p.x }");
    assert.deepEqual(parsed.diagnostics, []);
    // Walk to the literal: the punned field's value is the ident at the
    // name's own span — exactly the longhand's shape.
    const found: Array<{ name: string; punned: boolean; valueKind: string }> = [];
    const walk = (node: unknown): void => {
      if (node === null || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) walk(item);
        return;
      }
      const rec = node as Record<string, unknown>;
      if (rec.kind === "StructLitExpr" && Array.isArray(rec.fields)) {
        for (const field of rec.fields as Array<Record<string, unknown>>) {
          found.push({
            name: field.name as string,
            punned: field.punned === true,
            valueKind: (field.value as { kind: string }).kind,
          });
        }
      }
      for (const child of Object.values(rec)) walk(child);
    };
    walk(parsed.module);
    assert.deepEqual(found, [
      { name: "x", punned: true, valueKind: "IdentExpr" },
      { name: "y", punned: false, valueKind: "IntLitExpr" },
    ]);
  });

  it("accepts every field-list head the longhand accepts: `P { x }`, `P { x, ..base }`, statement position", () => {
    for (const src of [
      "struct P { x: i32 } fn main() -> i32 { let x = 1; let p = P { x }; p.x }",
      "struct P { x: i32, y: i32 } fn main() -> i32 { let a = P { x: 1, y: 2 }; let y = 7; let b = P { y, ..a }; b.x + b.y }",
      "struct P { x: i32 } fn main() -> i32 { let x = 3; P { x }; 0 }",
      "struct P { x: i32 } fn take(p: P) -> i32 { p.x } fn main() -> i32 { let x = 5; take(P { x }) }",
    ]) {
      assert.equal(check(src).ok, true, src);
    }
  });

  it("reports a targeted error for a bare field followed by neither ',' nor '}'", () => {
    const errs = errorsOf(
      "struct P { x: i32, y: i32 } fn main() -> i32 { let p = P { x, y 1 }; p.x }",
    );
    assert.match(errs[0]!, /expected ':' after field name, found '1'/);
    assert.match(errs[0]!, /punned field/);
  });

  it("keeps the header contexts' precedent: the punned spelling parses exactly where the longhand does", () => {
    // A parenthesized header condition is a non-header position (the longhand
    // precedent), and the punned spelling rides it identically: the type
    // error below proves the braces parsed as a struct literal, not a block.
    const errs = errorsOf(`
      struct P { x: i32 }
      fn main() -> i32 {
        let x = 1;
        if (5 == P { x }) { return 1; }
        0
      }
    `);
    assert.ok(
      errs.some((m) => m.includes("cannot compare values of type 'i32' and 'P'")),
      errs.join("\n"),
    );
  });
});

describe("punning: the checker's laws", () => {
  it("compiles and runs the pun as the longhand copy, result-pinned, leak-free", async () => {
    const src = `
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let x = 3;
        let y = 4;
        let a = P { x, y };
        a.x + a.y
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 7);
    assert.equal(liveObjects, 0);
  });

  it("puns in the struct update's listed fields, the base after them", async () => {
    const src = `
      struct P { x: i32, y: i32, tag: string }
      fn main() -> i32 {
        let a = P { x: 1, y: 2, tag: "t" };
        let y = 40;
        let tag = "u";
        let b = P { y, tag, ..a };
        if b.x != 1 || b.y != 40 || b.tag != "u" { return -1; }
        if a.x != 1 || a.y != 2 || a.tag != "t" { return -2; }
        b.x + b.y + b.tag.len() as i32
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 42);
    assert.equal(liveObjects, 0);
  });

  it("puns through nested literals with mixed punned and longhand fields", async () => {
    const src = `
      struct Inner { a: i32, b: i32 }
      struct Outer { in: Inner, tag: string }
      fn main() -> i32 {
        let a = 1;
        let tag = "t";
        let o = Outer { in: Inner { a, b: 9 }, tag };
        o.in.a * 10 + o.in.b + (if o.tag == "t" { 1 } else { 0 })
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 20);
    assert.equal(liveObjects, 0);
  });

  it("puns in generic struct bodies, inferred and annotated", async () => {
    const src = `
      struct Pair[T] { a: T, b: T }
      fn main() -> i32 {
        let a = 1;
        let b = 2;
        let p = Pair { a, b };
        let q: Pair[string] = Pair { a: "x", b: "y" };
        if q.a != "x" || q.b != "y" { return -1; }
        p.a + p.b
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 3);
    assert.equal(liveObjects, 0);
  });

  it("puns a value struct's fields with the same zero-allocation lowering", async () => {
    const src = `
      value struct V { x: i32, y: i32 }
      fn dot(p: V, q: V) -> i32 { p.x * q.x + p.y * q.y }
      fn main() -> i32 {
        let x = 3;
        let y = 4;
        let v = V { x, y };
        let mut w = v;
        w.x = 30;
        if v.x != 3 || w.x != 30 { return -1; }
        dot(v, w)
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 106);
    assert.equal(liveObjects, 0);
  });

  it("runs punned inits in written order, like the longhand's written-order law", async () => {
    const src = `
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let mut log = "";
        let mark = fn(s: string, n: i32) -> i32 { log += s; n };
        let x = 7;
        let y = 40;
        let p = P { y: mark("y", y), x: mark("x", x) };
        if log != "yx" { return -1; }
        p.x + p.y
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 47);
    assert.equal(liveObjects, 0);
  });

  it("puns a first-class function value through a generic field", async () => {
    const src = `
      fn twice(v: i32) -> i32 { v * 2 }
      struct Wrap[T] { f: T }
      fn main() -> i32 {
        let w = Wrap { f: twice };
        let w2 = Wrap { f: twice };
        w.f(3) + w2.f(4)
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 14);
    assert.equal(liveObjects, 0);
  });

  it("names both failures of the pun when the bare name is neither field nor binding", () => {
    const errs = errorsOf(`
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let a = P { x: 1, y: 2 };
        let q = P { z };
        q.y
      }
    `);
    assert.ok(
      errs.some((m) => m === "'z' is not a field of struct 'P' and there is no binding 'z' to pun"),
      errs.join("\n"),
    );
    // No undefined-variable cascade for the desugared value: the extended
    // voice replaces the longhand pair.
    assert.ok(!errs.some((m) => m.includes("undefined variable 'z'")), errs.join("\n"));
  });

  it("fires the ordinary undefined-binding diagnostic when the field is real but no binding shadows it", () => {
    const errs = errorsOf(`
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let a = P { x, y: 2 };
        a.x
      }
    `);
    assert.deepEqual(errs, ["undefined variable 'x'"]);
  });

  it("fires the ordinary no-such-field voice when the punned name is a binding in scope", () => {
    const errs = errorsOf(`
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let z = 1;
        let a = P { x: 1, y: 2 };
        let q = P { z };
        q.y
      }
    `);
    assert.ok(errs.some((m) => m === "struct 'P' has no field 'z'"), errs.join("\n"));
    assert.ok(!errs.some((m) => m.includes("to pun")), errs.join("\n"));
  });

  it("fires the ordinary type mismatch when the binding's type differs from the field's", () => {
    const errs = errorsOf(`
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let x: string = "s";
        let a = P { x, y: 2 };
        a.x
      }
    `);
    assert.ok(
      errs.some((m) => m === "field 'x': expected 'i32', found 'string'"),
      errs.join("\n"),
    );
  });

  it("keeps a function name a binding: the pun fails with the longhand no-field voice, not the pun voice", () => {
    const errs = errorsOf(`
      fn twice(v: i32) -> i32 { v * 2 }
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let q = P { x: 1, y: 2, twice };
        q.x
      }
    `);
    assert.ok(errs.some((m) => m === "struct 'P' has no field 'twice'"), errs.join("\n"));
    assert.ok(!errs.some((m) => m.includes("to pun")), errs.join("\n"));
  });

  it("leaves the refusal paths unchanged: a slice still has no literal, punned fields and all", () => {
    const errs = errorsOf(`
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let x = 1;
        let s = Slice[i32] { x };
        0
      }
    `);
    assert.ok(
      errs.some((m) => m.startsWith("a slice has no literal or constructor")),
      errs.join("\n"),
    );
  });

  it("records the punned value as a real use of the binding: a deferred read still errors", () => {
    const errs = errorsOf(`
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let mut x: i32;
        let p = P { x, y: 2 };
        p.x
      }
    `);
    assert.ok(
      errs.some((m) => m.includes("x")),
      `expected the unassigned-read diagnostic, got: ${errs.join("\n")}`,
    );
  });
});

describe("punning: the formatter's canonical-form law", () => {
  it("prints punned fields as the bare name, longhand verbatim, idempotent", () => {
    const src = `struct P { x: i32, y: i32 }
fn main() -> i32 {
  let x = 1;
  let a = P { x, y: 2 };
  let b = P { x: x, y: 2 };
  a.x + b.x
}
`;
    const r1 = formatResult(src);
    assert.equal(r1.unplacedComments, 0, JSON.stringify(r1));
    assert.equal(r1.changed, true);
    assert.equal(r1.text.includes("P { x, y: 2 }"), true, r1.text);
    // The canonical-form decision: longhand stays longhand — `x: x` does
    // not normalize to `x` (matching rustfmt; both spellings are accepted
    // input, punned is the output spelling only for input written punned).
    assert.equal(r1.text.includes("P { x: x, y: 2 }"), true, r1.text);
    const r2 = formatResult(r1.text);
    assert.equal(r2.text, r1.text, "fmt-of-fmt must be idempotent");
    assert.equal(r2.unplacedComments, 0);
  });

  it("keeps punned fields punned across the width break, `..base` included", () => {
    const src = `struct Headline { lead: i32, follow: i32, tail: i32, tag: string, edition: i32, shelfmark: i32, folio: i32, section: i32 }
fn main() -> i32 {
  let a = Headline { lead: 1, follow: 2, tail: 3, tag: "t", edition: 7, shelfmark: 12345, folio: 8, section: 9 };
  let lead = 1;
  let follow = 2;
  let tag = "u";
  let h = Headline { lead, follow, tag, tail: 999, edition: 7, shelfmark: 12345, folio: 8, section: 42, ..a };
  h.lead + h.follow
}
`;
    const r1 = formatResult(src);
    assert.equal(r1.unplacedComments, 0, JSON.stringify(r1));
    assert.equal(r1.text.includes("  lead,\n"), true, r1.text);
    assert.equal(r1.text.includes("  follow,\n"), true, r1.text);
    assert.equal(r1.text.includes("  tag,\n"), true, r1.text);
    assert.equal(r1.text.includes("tail: 999,"), true, r1.text);
    assert.equal(r1.text.includes("..a,"), true, r1.text);
    const r2 = formatResult(r1.text);
    assert.equal(r2.text, r1.text, "fmt-of-fmt must be idempotent");
  });

  it("never loses a comment: an interior comment in a punned field leaves the source untouched", () => {
    const src = `struct P {
  x: i32,
  y: i32,
}

fn main() -> i32 {
  let x = 1;
  let a = P { x /* slot */, y: 2 };
  a.x
}
`;
    const r = formatResult(src);
    assert.equal(r.changed, false, r.text);
    assert.equal(r.unplacedComments, 1);
    assert.equal(r.text, src, "the formatter must return the source untouched");
  });
});
