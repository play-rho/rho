import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, formatResult, parse } from "../src/index.js";

// A compiled module with a `main` imports `proc_exit` for its generated
// `_start` wrapper; these tests call `main` directly, so the shim never runs.
const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runMain<T = number | bigint>(source: string): Promise<{
  value: T;
  liveObjects: number;
}> {
  const compiled = compile(source);
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  assert.equal(
    compiled.rcVerify?.ok,
    true,
    `RC balance verification failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
  );

  const { instance } = await WebAssembly.instantiate(compiled.wasm.slice(), IMPORTS);
  const main = instance.exports["main"] as () => T;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  const liveObjects = live();
  return { value, liveObjects };
}

function errorsOf(source: string): string[] {
  return check(source).diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
}

const STOCK = `
  let stock: Map[string, i32] = { "pin": 10, "nut": 3 };
`;

describe("if let: parsing", () => {
  it("parses the flat form, the else form and else-if-let chains", () => {
    const src = `fn main() -> i32 {
      ${STOCK}
      let mut n = 0;
      if let Some(v) = stock.get("pin") {
        n += v;
      }
      if let Some(v) = stock.get("pin") {
        n += v;
      } else {
        n += 1;
      }
      if let Some(v) = stock.get("x") {
        n += v;
      } else if let Some(w) = stock.get("nut") {
        n += w * 10;
      } else {
        n += 100;
      }
      n
    }`;
    const parsed = parse(src);
    assert.equal(parsed.diagnostics.length, 0, parsed.diagnostics.map((d) => d.message).join("; "));
    assert.equal(check(src).ok, true, errorsOf(src).join("; "));
  });

  it("rejects a missing '=' and a missing pattern", () => {
    assert.ok(errorsOf(`fn main() -> i32 { if let Some(v) stock.get("k") { } }`).some((m) => m.includes("'='")));
    assert.ok(errorsOf("fn main() -> i32 { if let = m.get(\"k\") { } }").some((m) => m.length > 0));
  });

  it("accepts every pattern shape match accepts (variants, tuples, literals, or-patterns)", () => {
    const src = `enum Wrap { Held(i32), Free }
    enum Tri { A(i32), B(i32), C }
    fn main() -> i32 {
      let w = Wrap.Held(4);
      let t = Tri.B(9);
      let mut n = 0;
      if let Wrap.Held(v) = w {
        n += v;
      }
      if let (1, p) = (1, 9) {
        n += p;
      }
      if let 5 = stockHint() {
        n += 100;
      }
      // A refutable or-pattern: both alternatives bind the same name, and
      // Tri.C still escapes the pattern.
      if let Tri.A(x) | Tri.B(x) = t {
        n += x;
      }
      n
    }
    fn stockHint() -> i32 { 5 }`;
    assert.equal(check(src).ok, true, errorsOf(src).join("; "));
  });
});

describe("if let: refutability law", () => {
  it("rejects irrefutable patterns, naming the type and the honest spelling", () => {
    const errs = errorsOf(`fn main() -> i32 {
      let x = 3;
      if let y = x {
        return y;
      }
      return 0;
    }`);
    assert.equal(errs.length, 1, errs.join("; "));
    assert.match(errs[0]!, /irrefutable/);
    assert.match(errs[0]!, /bind with 'let' instead/);
  });

  it("rejects a wildcard and a total struct pattern", () => {
    assert.ok(errorsOf(`fn main() -> i32 { if let _ = 3 { } }`).some((m) => m.includes("irrefutable")));
    assert.ok(
      errorsOf(`struct P { a: i32 }
      fn main() -> i32 {
        let p = P { a: 1 };
        if let P { a } = p { return a; }
        return 0;
      }`).some((m) => m.includes("irrefutable")),
    );
  });

  it("rejects an or-pattern whose alternatives jointly cover the type", () => {
    const errs = errorsOf(`enum Two { A, B }
    fn main() -> i32 {
      let t = Two.A;
      if let Two.A | Two.B = t {
        return 1;
      }
      return 0;
    }`);
    assert.ok(errs.some((m) => m.includes("irrefutable")), errs.join("; "));
  });

  it("while let rejects irrefutable patterns with the loop wording", () => {
    const errs = errorsOf(`fn main() -> i32 {
      let x = 3;
      while let y = x {
        break;
      }
      return 0;
    }`);
    assert.equal(errs.length, 1, errs.join("; "));
    assert.match(errs[0]!, /irrefutable/);
    assert.match(errs[0]!, /'break'|while true/);
  });

  it("does not double-report when the pattern itself is malformed", () => {
    const errs = errorsOf(`fn main() -> i32 {
      if let Nope(x) = 3 {
        return x;
      }
      return 0;
    }`);
    // The variant-vs-scrutinee mismatch is one error; no second irrefutable
    // error rides on the recovery shape.
    assert.ok(!errs.some((m) => m.includes("irrefutable")), errs.join("; "));
  });
});

describe("if let: scoping and typing", () => {
  it("keeps the pattern's bindings in the then-branch only", () => {
    const errs = errorsOf(`fn main() -> i32 {
      ${STOCK}
      if let Some(v) = stock.get("pin") {
        return v;
      }
      return v;
    }`);
    assert.ok(errs.some((m) => m.includes("v")), errs.join("; "));
  });

  it("type-checks the construct as an expression over the branch values", () => {
    const errs = errorsOf(`fn main() -> i32 {
      ${STOCK}
      let n = if let Some(v) = stock.get("pin") { v } else { 0 };
      let bad: string = if let Some(v) = stock.get("pin") { v } else { 0 };
      return n;
    }`);
    assert.ok(errs.length >= 1, errs.join("; "));
  });

  it("rejects a non-matchable scrutinee with the match wording", () => {
    const errs = errorsOf(`fn main() -> i32 {
      let xs: Array[i32] = [1, 2];
      if let x = xs[0] {
        return x;
      }
      return 0;
    }`);
    // The array INDEX itself is an i32 (refutable via literals only) — this
    // program's real error is the irrefutable binding; the scrutinee gate
    // fires on the array value itself.
    assert.ok(errs.length >= 1, errs.join("; "));
    // Array[T] joined the matchable scrutinees with the slice patterns, so
    // the gate's wording now names a type that stayed out, Bytes.
    const gate = errorsOf(`fn main() -> i32 {
      let b = Bytes.new();
      if let Some(x) = b {
        return 1;
      }
      return 0;
    }`);
    assert.ok(gate.some((m) => m.includes("must be an enum, a struct or a matchable primitive")), gate.join("; "));
  });

  it("if let without else evaluates to unit, under the same law as a plain if", () => {
    const clean = check(`fn main() -> i32 {
      ${STOCK}
      let mut n = 0;
      if let Some(v) = stock.get("pin") {
        n += v;
      }
      return n;
    }`);
    assert.equal(clean.ok, true);
    assert.equal(clean.diagnostics.length, 0, clean.diagnostics.map((d) => d.message).join("; "));
    // A non-unit tail under the unit expectation is the plain if's own
    // branch-type error; the discarded-value warning rides with it.
    const warns = check(`fn main() -> i32 {
      ${STOCK}
      let mut n = 0;
      if let Some(v) = stock.get("pin") {
        n += v;
        v
      }
      return n;
    }`);
    assert.ok(!warns.ok);
    assert.ok(
      warns.diagnostics.some((d) => d.message.includes("then branch: expected 'unit'")),
      warns.diagnostics.map((d) => d.message).join("; "),
    );
    assert.ok(
      warns.diagnostics.some((d) => d.severity === "warning" && d.message.includes("discarded")),
      warns.diagnostics.map((d) => d.message).join("; "),
    );
  });
});

describe("if let: running", () => {
  it("binds on a match, takes the else on a miss, chains else-if-let", async () => {
    const { value, liveObjects } = await runMain(`
      fn pick(m: Map[string, i32], k: string) -> i32 {
        if let Some(v) = m.get(k) {
          v * 2
        } else if let Some(w) = m.get("nut") {
          w * 100
        } else {
          -1
        }
      }

      fn main() -> i32 {
        ${STOCK}
        pick(stock, "pin") * 10000 + pick(stock, "nope") * 100 + pick(stock, "zzz")
      }
    `);
    // "pin"=10 -> 20; "nope" misses and the chain's middle arm answers
    // ("nut"=3 -> 300); "zzz" likewise 300. 20*10000 + 300*100 + 300.
    assert.equal(value, 230300);
    assert.equal(liveObjects, 0);
  });

  it("runs a while let to completion: re-evaluated per pass, heap payloads released", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut i = 0;
        let mut acc = 0;
        while let Some(c) = "rho".charAt(i) {
          acc += c as i32;
          i += 1;
        }
        acc
      }
    `);
    // 'r' + 'h' + 'o' = 114 + 104 + 111.
    assert.equal(value, 329);
    assert.equal(liveObjects, 0);
  });

  it("re-binds a HEAP payload every pass and stays leak-free (the RC pass drops the previous iteration's match local)", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let stock: Map[string, string] = { "a": "x", "b": "yy", "c": "zzz" };
        let mut total = 0;
        let mut i = 0;
        let keys = stock.keys();
        while i < keys.len() {
          while let Some(v) = stock.get(keys[i]) {
            total += v.len();
            break;
          }
          i += 1;
        }
        total
      }
    `);
    assert.equal(value, 6);
    assert.equal(liveObjects, 0);
  });

  it("labels, break and continue target a while let like a plain while", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut passes = 0;
        outer: while let Some(c) = "xyz".charAt(0) {
          passes += 1;
          if passes == 1 {
            continue outer;
          }
          break outer;
        }
        let mut seen = 0;
        while let Some(c) = "ab".charAt(seen) {
          seen += 1;
          if c == 'a' {
            continue;
          }
        }
        passes * 10 + seen
      }
    `);
    assert.equal(value, 22);
    assert.equal(liveObjects, 0);
  });

  it("an if let whose then-branch always returns does not poison the join", async () => {
    const { value, liveObjects } = await runMain(`
      fn classify(n: i32) -> i32 {
        let m: Map[string, i32] = { "hit": 5 };
        if let Some(v) = m.get("hit") {
          if v > 100 {
            return -1;
          }
          return v;
        }
        0
      }

      fn main() -> i32 {
        classify(0)
      }
    `);
    assert.equal(value, 5);
    assert.equal(liveObjects, 0);
  });
});

describe("if let / while let: the formatter", () => {
  it("prints both forms back; fmt is idempotent", () => {
    const src = `fn main() -> i32 {
  let m: Map[string, i32] = { "k": 5 };
  let mut n = 0;
  if let Some(v) = m.get("k") {
    n += v;
  } else if let Some(w) = m.get("x") {
    n += w;
  } else {
    n += 1;
  }
  while let Some(v) = m.get("k") {
    n += v;
    break;
  }
  n
}
`;
    const one = formatResult(src);
    assert.equal(one.diagnostics.length, 0);
    assert.equal(one.changed, false, `first pass changed the source:\n${one.text}`);
    const two = formatResult(one.text);
    assert.equal(two.text, one.text);
    assert.equal(two.unplacedComments, 0);
  });

  it("keeps a written one-line if let; never loses a comment", () => {
    // The single-line preservation law: the if-let chain was written on one
    // line and fits the width, so it stays on one line (a multi-line if let
    // is never merged into one). The comments around it still place, and a
    // second pass is idempotent.
    const src = `fn main() -> i32 {
  let m: Map[string, i32] = { "k": 5 };
  // the lookup decides
  if let Some(v) = m.get("k") { n += v; } else { n += 1; }
  while let Some(v) = m.get("k") { break; } // trailing
  n
}
`;
    const one = formatResult(src);
    assert.equal(one.unplacedComments, 0, "comments must place");
    const two = formatResult(one.text);
    assert.equal(two.text, one.text, "fmt∘fmt idempotent");
    assert.ok(one.text.includes("// the lookup decides"));
    assert.ok(one.text.includes("// trailing"));
    assert.ok(
      one.text.includes("if let Some(v) = m.get(\"k\") { n += v; } else { n += 1; }"),
      "the written one-line if let stays one line",
    );
    assert.ok(
      one.text.includes("while let Some(v) = m.get(\"k\") {"),
      "the written one-line while let opens the block (the law is about if)",
    );
  });
});

describe("if let / while let: pattern-shape and scoping edges", () => {
  it("a range pattern drives both forms (inclusive bounds at runtime)", async () => {
    // The spec's grammar sentence: "every pattern shape (variants, tuples,
    // structs, literals, ranges, or-patterns) works". Ranges were the one
    // shape the sugar tests never spelled; this pins the inclusive edges
    // (1, 3 and 5 match, 0 and 6 do not) through the real machinery.
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let ns: Array[i32] = [0, 1, 3, 5, 6];
        let mut hits = 0;
        for n in ns {
          if let 1..=5 = n {
            hits += 1;
          }
        }
        let band = if let 6..=9 = 7 { 1 } else { 0 };
        hits * 10 + band
      }
    `);
    assert.equal(value, 31);
    assert.equal(liveObjects, 0);
  });

  it("a refutable struct pattern (a nested Option field) works", async () => {
    // The refutability law rejects a TOTAL struct pattern (pinned above);
    // its positive face — a struct pattern whose one refutable field lets
    // the non-Some values escape — had no pin. This sits on the same
    // single-arm coverage machinery the match runs.
    const { value, liveObjects } = await runMain(`
      struct Slot { tag: Option[i32], w: i32 }
      fn main() -> i32 {
        let a = Slot { tag: Some(5), w: 2 };
        let b = Slot { tag: None, w: 3 };
        let mut n = 0;
        if let Slot { tag: Some(v), w } = a {
          n += v * w;
        }
        if let Slot { tag: Some(v), w } = b {
          n += v * w;
        } else {
          n += 100;
        }
        n
      }
    `);
    assert.equal(value, 110);
    assert.equal(liveObjects, 0);
  });

  it("while let walks a Result until the Err ends the loop", async () => {
    // The loop-exit law names a "non-match" as the exit; Result receivers
    // were the one builtin family the while-let tests never drove (every
    // pinned walk used Option/charAt).
    const { value, liveObjects } = await runMain(`
      fn step(n: i32) -> Result[i32, string] {
        if n > 0 { Ok(n) } else { Err("done") }
      }
      fn main() -> i32 {
        let mut i = 4;
        let mut acc = 0;
        while let Ok(v) = step(i) {
          acc += v;
          i -= 1;
        }
        acc
      }
    `);
    assert.equal(value, 10);
    assert.equal(liveObjects, 0);
  });

  it("assignments inside a while-let body are never definite at the exit", () => {
    // The spec's definite-assignment sentence for while let: "assignments
    // inside the body are never definite at the exit" — the loop's normal
    // exit is the non-match, which skipped the body. Reading the binding
    // after the loop is the deferred-init error; inside the body it reads.
    const errs = errorsOf(`fn main() -> i32 {
      let m: Map[string, i32] = Map.new();
      let x: i32;
      while let Some(v) = m.get("k") {
        x = v;
        if x > 0 {
          break;
        }
      }
      return x;
    }`);
    assert.equal(errs.length, 1, errs.join("; "));
    assert.match(errs[0]!, /not assigned yet/);
    // Inside the body, after an in-body assignment, the binding reads fine.
    assert.equal(
      check(`fn main() -> i32 {
      let m: Map[string, i32] = Map.new();
      let x: i32;
      while let Some(v) = m.get("k") {
        x = v;
        return x;
      }
      return 0;
    }`).ok,
      true,
    );
  });

  it("the scrutinee runs before the bindings exist: an outer name feeds it, the pattern rebinds", async () => {
    // The spec's scoping sentence: "The matched expression runs before any
    // binding exists, so a binding it names cannot shadow into the
    // pattern." The scrutinee's `x` is the OUTER string; the pattern's `x`
    // is the fresh i32 — one program, two meanings, no shadowing either way.
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set("5", 7);
        let x = "5";
        if let Some(x) = m.get(x) {
          return x;
        }
        return 0;
      }
    `);
    assert.equal(value, 7);
    assert.equal(liveObjects, 0);
  });

  it("the else branch never sees the pattern's bindings", () => {
    const errs = errorsOf(`fn main() -> i32 {
      let m: Map[string, i32] = Map.new();
      if let Some(v) = m.get("k") {
        return v;
      } else {
        return v;
      }
    }`);
    assert.ok(errs.some((m) => m.includes("undefined variable 'v'")), errs.join("; "));
  });

  it("an else-if-let chain works as an expression over the branch values", async () => {
    // The two-arm expression form was pinned; the three-arm chain in VALUE
    // position exercises the branch-type law across every arm of it.
    const { value, liveObjects } = await runMain(`
      fn pick(m: Map[string, i32], k: string) -> i32 {
        if let Some(v) = m.get(k) {
          v
        } else if let Some(w) = m.get("nut") {
          w * 10
        } else {
          -1
        }
      }
      fn main() -> i32 {
        ${STOCK}
        pick(stock, "pin") * 100 + pick(stock, "nope") + pick(stock, "zzz")
      }
    `);
    assert.equal(value, 1060);
    assert.equal(liveObjects, 0);
  });
});
