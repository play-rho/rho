import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, parse, scanComments, tokenize } from "@play-rho/compiler";
import {
  collectVisibleLocals,
  collectVisibleLocalsWalk,
  createAnalysisDoc,
  findAstContext,
  findAstContextWalk,
  findEnclosingFn,
  findEnclosingFnWalk,
  visibleLocalAt,
} from "../src/analysis/index.js";

/**
 * The visibility-interval index must answer exactly what the reference walks
 * answer — the walkers are the spec, the index is their interval encoding.
 * Every source below is compared at EVERY byte offset: the AST context, the
 * enclosing function, the full visible-locals map (key order included, so
 * the shadow law's "nested binding overwrites the value, outer keeps the
 * insertion slot" is pinned) and the single-name query. The battery covers
 * each construct whose visibility region has a quirk: shadowing, `if let` /
 * `while let`, match arms and guards, destructuring lets and `for` loops
 * (the iterable hides the loop variable), closures, interpolated strings,
 * struct literals with punning and `..base`, variant patterns, deferred
 * declarations, casts, impl methods and a broken document (error recovery
 * produces overlapping spans the index must resolve first-checked-wins).
 */
const SOURCES: Record<string, string> = {
  shadowNested: `fn main() -> i32 {
  let x = 1;
  let y = x + 1;
  if y > 2 {
    let x = y * 2;
    print(x);
  }
  print(x);
  return 0;
}
`,
  ifLetWhileLet: `fn main() -> i32 {
  let maybe = Some(3);
  if let Some(v) = maybe {
    print(v);
  }
  let w = 0;
  while let Some(u) = next(w) {
    print(u);
    w = u + 1;
  }
  return 0;
}
`,
  matchArms: `fn main() -> i32 {
  let r = 0;
  match value() {
    Some(x) => r = x,
    Pair((a, b)) if a > b => r = a - b,
    _ => r = 1,
  }
  return r;
}
fn value() -> Option<i32> { return Some(2); }
`,
  destructuresAndFors: `fn main() -> i32 {
  let (a, b) = pair();
  let c: i32 = a + b;
  let (p, _) = pair();
  for (k, v) in entries() {
    print(k);
    print(v);
  }
  for i in 0..3 {
    print(i);
  }
  return c;
}
fn pair() -> (i32, i32) { return (1, 2); }
fn entries() -> Map<i32, i32> { let mut m = Map.new(); return m; }
`,
  closures: `fn main() -> i32 {
  let a = 1;
  let f = fn(x: i32) -> i32 { return x + a; };
  let g = fn(y) => y * a;
  let h = fn(z: i32, q: i32) -> i32 {
    let z2 = z;
    return z2 + q;
  };
  return f(a) + g(2) + h(3, 4);
}
`,
  interpStrings: `fn main() -> i32 {
  let who = "world";
  let s = "hello \${who}, \${1 + 2}";
  print(s);
  return 0;
}
`,
  structLiterals: `struct Point { x: i32, y: i32 }
fn main() -> i32 {
  let p = Point { x: 1, y: 2 };
  let q = Point { x: p.x, ..p };
  p.x = 3;
  return q.y;
}
`,
  impls: `trait Draw {
  fn area(self) -> i32;
}
struct Rect { w: i32, h: i32 }
impl Draw for Rect {
  fn area(self) -> i32 {
    let doubled = self.w * self.h * 2;
    self.w = self.w + 1;
    return doubled;
  }
}
fn main() -> i32 {
  let r = Rect { w: 2, h: 3 };
  let d = r.area();
  return d;
}
`,
  variantsAndCasts: `enum Shape {
  Circle(i32),
}
fn main() -> i32 {
  let s = Shape.Circle(3);
  let area = match s {
    Shape.Circle(rad) => rad * rad * 3,
  };
  let n = 4;
  let f = n as f64;
  return area + (f as i32);
}
`,
  deferred: `fn main() -> i32 {
  let mut total: i32;
  let base = 2;
  total = base * 3;
  let copy = total;
  return copy;
}
`,
  broken: `fn main() -> i32 {
  let x = ;
  if {
  let y = x +;
  return y;
}
`,
};

const api = { tokenize, check, parse, scanComments };

/** BigInt-safe stringify (spans may carry big offsets from merged modules). */
const json = (value: unknown): string =>
  JSON.stringify(value, (_key, x) => (typeof x === "bigint" ? Number(x) : x));

describe("visibility-index: the index answers exactly what the walks answer", () => {
  for (const [name, text] of Object.entries(SOURCES)) {
    it(`every offset of ${name}`, () => {
      const doc = createAnalysisDoc(api, text);
      for (let offset = 0; offset <= text.length; offset++) {
        const contextWalk = findAstContextWalk(doc.module, offset);
        const contextIndex = findAstContext(doc.module, offset);
        assert.equal(json(contextIndex), json(contextWalk), `context at ${offset}`);

        const fnWalk = findEnclosingFnWalk(doc.module, offset);
        const fnIndex = findEnclosingFn(doc.module, offset);
        assert.equal(fnIndex === undefined, fnWalk === undefined, `enclosing fn presence at ${offset}`);
        if (fnWalk !== undefined && fnIndex !== undefined) {
          assert.equal(fnIndex.name, fnWalk.name, `enclosing fn at ${offset}`);
          assert.equal(fnIndex.nameSpan.start, fnWalk.nameSpan.start, `enclosing fn at ${offset}`);
        }

        const fnDecl = fnWalk ?? fnIndex;
        if (fnDecl === undefined) continue;
        const walkMap = collectVisibleLocalsWalk(fnDecl, offset, doc.analysis);
        const indexMap = collectVisibleLocals(fnDecl, offset, doc.analysis);
        type LocalBinding = NonNullable<ReturnType<typeof visibleLocalAt>>;
        const entry = (map: Map<string, LocalBinding>): string =>
          json(
            [...map].map(([key, binding]) => [
              key,
              binding.kind,
              binding.typeText,
              binding.isMut,
              binding.nameSpan.start,
              binding.nameSpan.end,
              binding.resolvedType !== undefined,
              binding.deferred === true,
            ]),
          );
        assert.equal(entry(indexMap), entry(walkMap), `visible locals at ${offset}`);
        for (const probeName of [...walkMap.keys(), "noSuchLocal"]) {
          assert.equal(
            visibleLocalAt(fnDecl, offset, probeName, doc.analysis) === undefined,
            walkMap.get(probeName) === undefined,
            `single-name query for ${probeName} at ${offset}`,
          );
        }
      }
    });
  }

  it("a two-thousand-item document: the index answers what the walk answers", () => {
    // The scale where the request path's per-use enclosing-fn query stops
    // being free: 2,000 free fns and impl methods in one document, the walk
    // scanning all of them per offset while the index binary-searches. The
    // walk is O(items) per offset, so the stride samples the document (every
    // fn's span boundaries land on the stride's neighbors via the fudge
    // offsets below).
    const parts: string[] = [];
    const FN_COUNT = 1000;
    const IMPL_COUNT = 500;
    for (let i = 0; i < FN_COUNT; i++) {
      parts.push(`fn wide${i}(x: i32) -> i32 {\n  let y = x + ${i};\n  return y * 2;\n}\n`);
    }
    parts.push("struct WideBox {\n  v: i32,\n}\n");
    for (let i = 0; i < IMPL_COUNT; i++) {
      parts.push(`impl WideBox {\n  fn m${i}(self) -> i32 {\n    return self.v + ${i};\n  }\n}\n`);
    }
    const text = parts.join("\n");
    const doc = createAnalysisDoc(api, text);
    const fns = doc.module.items.filter((item) => item.kind === "FnDecl");
    const impls = doc.module.items.filter((item) => item.kind === "ImplDecl");
    assert.ok(fns.length >= FN_COUNT, `expected ${FN_COUNT} free fns, got ${fns.length}`);
    assert.ok(impls.length >= IMPL_COUNT, `expected ${IMPL_COUNT} impls, got ${impls.length}`);
    const probeOffsets: number[] = [];
    for (let offset = 0; offset <= text.length; offset += 8) probeOffsets.push(offset);
    for (const item of doc.module.items) {
      const span = (item as { span?: { start: number; end: number } }).span;
      if (span === undefined) continue;
      probeOffsets.push(span.start, span.end, span.start + 1, Math.max(0, span.end - 1));
    }
    for (const offset of probeOffsets) {
      const fnWalk = findEnclosingFnWalk(doc.module, offset);
      const fnIndex = findEnclosingFn(doc.module, offset);
      assert.equal(fnIndex === undefined, fnWalk === undefined, `enclosing fn presence at ${offset}`);
      if (fnWalk === undefined || fnIndex === undefined) continue;
      assert.equal(fnIndex.name, fnWalk.name, `enclosing fn at ${offset}`);
      assert.equal(fnIndex.nameSpan.start, fnWalk.nameSpan.start, `enclosing fn at ${offset}`);
    }
  });

  it("the shadow law: a nested binding overwrites the value, the outer keeps the slot", () => {
    const doc = createAnalysisDoc(api, SOURCES.shadowNested!);
    const innerLet = doc.text.indexOf("print(x);");
    const atOuter = doc.text.lastIndexOf("print(x);");
    const outerBlock = doc.text.indexOf("if y > 2 {");
    // Inside the inner block the shadowing `let x = y * 2` wins the value.
    const inside = collectVisibleLocals(doc.module.items[0] as never, innerLet, doc.analysis).get("x");
    assert.ok(inside !== undefined);
    assert.equal(inside.typeText, "i32");
    // After the inner block closes, the outer `let x = 1` is visible again —
    // and the map's key order still lists `x` first (it was inserted there).
    const after = collectVisibleLocals(doc.module.items[0] as never, atOuter, doc.analysis);
    const afterX = after.get("x");
    assert.ok(afterX !== undefined);
    assert.equal(afterX.nameSpan.start, doc.text.indexOf("let x = 1;") + "let ".length);
    assert.equal([...after.keys()][0], "x");
    assert.ok(outerBlock < innerLet);
  });

  it("a single-name query agrees with the map at a declaration's own span and past its end", () => {
    const text = SOURCES.destructuresAndFors!;
    const doc = createAnalysisDoc(api, text);
    const fnDecl = findEnclosingFn(doc.module, text.indexOf("let (a, b)") + 4)!;
    assert.ok(fnDecl !== undefined);
    // On the destructuring pattern itself the names are not bound yet.
    const midPattern = text.indexOf("(a, b)") + 2;
    assert.equal(visibleLocalAt(fnDecl, midPattern, "a", doc.analysis), undefined);
    // At the `let` keyword they already are (the reference walk's own quirk).
    const atLet = text.indexOf("let (a, b)");
    assert.ok(visibleLocalAt(fnDecl, atLet, "a", doc.analysis) !== undefined);
    // Inside the for iterable the loop variable does not exist yet.
    const inIterable = text.indexOf("0..3");
    assert.equal(visibleLocalAt(fnDecl, inIterable, "i", doc.analysis), undefined);
    // Inside the loop body it does.
    const inBody = text.indexOf("print(i);");
    assert.ok(visibleLocalAt(fnDecl, inBody, "i", doc.analysis) !== undefined);
  });
});
