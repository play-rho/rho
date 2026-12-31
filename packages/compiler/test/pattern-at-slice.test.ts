import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, format, formatResult } from "../src/index.js";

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

describe("at-binding: v @ subpattern", () => {
  it("binds the whole matched value while a range sub-pattern checks it (inline enum layout)", async () => {
    const { value, liveObjects } = await runMain(`
      enum Opt { Some(i32), None }

      fn classify(o: Opt) -> i32 {
        match o {
          Opt.Some(v @ 1..=9) => v,
          Opt.Some(v) => v * 100,
          Opt.None => 0 - 1,
        }
      }

      fn main() -> i32 {
        classify(Opt.Some(7)) * 10000 + classify(Opt.Some(42)) * 100 + classify(Opt.None)
      }
    `);
    // 7 -> 7; 42 falls the range arm and binds whole -> 4200; None -> -1.
    // 7 * 10000 + 4200 * 100 - 1 = 489999.
    assert.equal(value, 489999);
    assert.equal(liveObjects, 0);
  });

  it("binds a heap payload while a literal sub-pattern checks it (boxed enum layout)", async () => {
    const { value, liveObjects } = await runMain(`
      enum Heap { Str(string), Num(i32) }

      fn word(h: Heap) -> i32 {
        match h {
          Heap.Str(s @ "hi") => 1,
          Heap.Str(s) => s.len() * 10,
          Heap.Num(n @ 5..=9) => n,
          Heap.Num(n) => 0 - n,
        }
      }

      fn main() -> i32 {
        word(Heap.Str("hi")) + word(Heap.Str("abcd")) * 100 +
        word(Heap.Num(6)) * 10000 + word(Heap.Num(2)) * 1000000
      }
    `);
    // 1 + 40*100 + 6*10000 - 2*1000000 = -1935999.
    assert.equal(value, -1935999);
    assert.equal(liveObjects, 0);
  });

  it("nests inside variant payloads beside the sub-pattern's own bindings", async () => {
    const { value, liveObjects } = await runMain(`
      enum Inner { V(i32), W }
      enum Outer { Hold(Inner), Empty }

      fn digInner(i: Inner) -> i32 {
        match i {
          Inner.V(n) => n,
          Inner.W => 0,
        }
      }

      fn dig(o: Outer) -> i32 {
        match o {
          Outer.Hold(inner @ Inner.V(v @ 1..=5)) => v * 100 + digInner(inner),
          Outer.Hold(_) => 0 - 2,
          Outer.Empty => 0 - 3,
        }
      }

      fn main() -> i32 {
        dig(Outer.Hold(Inner.V(3))) * 1000 + dig(Outer.Hold(Inner.V(9))) + dig(Outer.Empty)
      }
    `);
    // V(3): 300 + 3 = 303 -> 303000; V(9): the range arm falls, -2; Empty: -3.
    assert.equal(value, 302995);
    assert.equal(liveObjects, 0);
  });

  it("joins or-patterns with the same binding set and shares one body", async () => {
    const { value, liveObjects } = await runMain(`
      enum Opt { Some(i32), None }

      fn pick(o: Opt) -> i32 {
        match o {
          Opt.Some(x @ 1) | Opt.Some(x @ 3) => x * 10,
          Opt.Some(x) => x,
          Opt.None => 0 - 1,
        }
      }

      fn main() -> i32 {
        pick(Opt.Some(1)) * 100 + pick(Opt.Some(3)) * 10 + pick(Opt.Some(5)) + pick(Opt.None)
      }
    `);
    // 10*100 + 30*10 + 5 - 1 = 1304
    assert.equal(value, 1304);
    assert.equal(liveObjects, 0);
  });

  it("shares or bindings for slice-element at-binds over an Array scrutinee", async () => {
    const { value, liveObjects } = await runMain(`
      fn f(xs: Array[i32]) -> i32 {
        match xs {
          [x @ 1, y] | [x, y] => x * 10 + y,
          _ => 0 - 1,
        }
      }

      fn main() -> i32 {
        f([1, 5]) * 1000 + f([2, 5]) * 100 + f([1, 2, 3])
      }
    `);
    // [1,5]: the at-literal alternative answers 15; [2,5]: it fails and the
    // plain alternative rebinds -> 25; length 3 answers neither -> -1.
    // 15 * 1000 + 25 * 100 - 1 = 17499.
    assert.equal(value, 17499);
    assert.equal(liveObjects, 0);
  });

  it("shares or bindings for slice-element at-binds over a fixed array", async () => {
    const { value, liveObjects } = await runMain(`
      fn f(g: [i32; 2]) -> i32 {
        match g {
          [x @ 1, y] | [x, y] => x * 10 + y,
        }
      }

      fn main() -> i32 {
        f([1, 7]) * 1000 + f([2, 7])
      }
    `);
    // [1,7]: 17; [2,7]: 27. 17000 + 27 = 17027.
    assert.equal(value, 17027);
    assert.equal(liveObjects, 0);
  });

  it("shares or bindings through a variant payload holding a slice pattern", async () => {
    const { value, liveObjects } = await runMain(`
      enum Wrap { Hold(Array[i32]), Empty }

      fn dig(w: Wrap) -> i32 {
        match w {
          Wrap.Hold([x @ 1, y]) | Wrap.Hold([x, y]) => x * 10 + y,
          Wrap.Hold(_) => 0 - 2,
          Wrap.Empty => 0 - 3,
        }
      }

      fn main() -> i32 {
        dig(Wrap.Hold([1, 5])) * 1000 + dig(Wrap.Hold([2, 5])) * 100 + dig(Wrap.Empty)
      }
    `);
    // 15 * 1000 + 25 * 100 - 3 = 17497.
    assert.equal(value, 17497);
    assert.equal(liveObjects, 0);
  });

  it("releases a heap payload an earlier or-alternative abandoned mid-slot", async () => {
    const { value, liveObjects } = await runMain(`
      fn heap(xs: Array[string]) -> i32 {
        match xs {
          [s @ "a", t @ "b"] => 1,
          [s, t] => s.len() * 100 + t.len(),
          _ => 0 - 1,
        }
      }

      fn main() -> i32 {
        heap(["a", "bcd"]) * 10 + heap(["xy", "bcd"])
      }
    `);
    // ["a","bcd"]: the first alternative binds s then fails t ("bcd" != "b");
    // the second rebinds both into the shared slots -> 103. The abandoned
    // payload is released by the defensive drop, not leaked. ["xy","bcd"]:
    // 203. 103 * 10 + 203 = 1233.
    assert.equal(value, 1233);
    assert.equal(liveObjects, 0);
  });

  it("runs the arm guard against the or's shared slice bindings", async () => {
    const { value, liveObjects } = await runMain(`
      fn f(xs: Array[i32]) -> i32 {
        match xs {
          [a, b] | [b, a] if a > b => a * 10 + b,
          _ => 0 - 1,
        }
      }

      fn main() -> i32 {
        f([4, 3]) * 1000 + f([3, 4])
      }
    `);
    // [4,3]: guard 4 > 3 holds -> 43; [3,4]: the pattern matches but the
    // guard fails, and no alternative re-runs -> -1. 43000 - 1 = 42999.
    assert.equal(value, 42999);
    assert.equal(liveObjects, 0);
  });

  it("duplicated alternatives share one bound-rest view", async () => {
    const { value, liveObjects } = await runMain(`
      fn f(xs: Array[i32]) -> i32 {
        match xs {
          [a, ..rest] | [a, ..rest] => a * 100 + rest.len() * 10 + rest[0],
          _ => 0 - 1,
        }
      }

      fn main() -> i32 {
        f([5, 6, 7]) * 10 + f([])
      }
    `);
    // [5,6,7]: 500 + 20 + 6 = 526; the empty array answers neither
    // alternative -> -1. 526 * 10 - 1 = 5259.
    assert.equal(value, 5259);
    assert.equal(liveObjects, 0);
  });

  it("binds the whole scrutinee at the top level beside a variant test", async () => {
    const { value, liveObjects } = await runMain(`
      enum Opt { Some(i32), None }

      fn inner_(o: Opt) -> i32 {
        match o {
          Opt.Some(x) => x,
          Opt.None => 0,
        }
      }

      fn total(o: Opt) -> i32 {
        match o {
          whole @ Opt.Some(v) => v + inner_(whole),
          Opt.None => 0 - 7,
        }
      }

      fn main() -> i32 {
        total(Opt.Some(4)) + total(Opt.None)
      }
    `);
    // Some(4): 4 + 4 = 8; None: -7.
    assert.equal(value, 1);
    assert.equal(liveObjects, 0);
  });

  it("wraps a slice pattern: the whole collection binds beside the pieces", async () => {
    const { value, liveObjects } = await runMain(`
      fn f(xs: Array[i32]) -> i32 {
        match xs {
          w @ [a, ..rest] => a * 100 + rest.len() * 10 + w[1],
          _ => 0 - 1,
        }
      }

      fn exact(g: [i32; 2]) -> i32 {
        match g {
          w @ [a, b] => a * 10 + b + w[1],
        }
      }

      fn main() -> i32 {
        f([3, 4, 5]) * 100 + exact([3, 4])
      }
    `);
    // [3,4,5]: 300 + 20 + 4 = 324; fixed [3,4]: 34 + 4 = 38.
    assert.equal(value, 32438);
    assert.equal(liveObjects, 0);
  });

  it("keeps the refutability law: an irrefutable at-binding is rejected in 'if let'", () => {
    const errors = errorsOf(`
      fn main() -> i32 {
        if let x @ (a, b) = (1, 2) {
          println(x + a + b);
        }
        0
      }
    `);
    assert.ok(
      errors.some((e) => e.includes("irrefutable") && e.includes("bind with 'let' instead")),
      JSON.stringify(errors),
    );
  });

  it("works in 'if let' when the sub-pattern is refutable", async () => {
    const { value, liveObjects } = await runMain(`
      enum Opt { Some(i32), None }

      fn main() -> i32 {
        let mut hits = 0;
        if let Opt.Some(v @ 1..=9) = Opt.Some(3) {
          hits += v;
        }
        if let Opt.Some(v @ 1..=9) = Opt.Some(30) {
          hits += v * 100;
        }
        hits
      }
    `);
    // Only the first if-let runs: hits = 3.
    assert.equal(value, 3);
    assert.equal(liveObjects, 0);
  });
});

describe("slice patterns: [a, b, ..rest]", () => {
  it("matches an Array[T] prefix and binds the rest as a usable Slice[T] view", async () => {
    const { value, liveObjects } = await runMain(`
      fn f(xs: Array[i32]) -> i32 {
        match xs {
          [a, b, ..rest] => a * 1000 + b * 100 + rest.len() * 10 + rest[0],
          [a] => a,
          [] => 0 - 1,
          _ => 0 - 2,
        }
      }

      fn main() -> i32 {
        f([1, 2, 5, 6]) * 100 + f([9]) * 10 + f([])
      }
    `);
    // [1,2,5,6]: 1000 + 200 + 20 + 5 = 1225; [9]: 9; []: -1.
    // 1225 * 100 + 9 * 10 - 1 = 122589.
    assert.equal(value, 122589);
    assert.equal(liveObjects, 0);
  });

  it("checks the length at run time and falls through to the next arm, never trapping", async () => {
    const { value, liveObjects } = await runMain(`
      fn pick(xs: Array[i32]) -> i32 {
        match xs {
          [a, b] => a * 10 + b,
          [a, b, c] => a * 100 + b * 10 + c,
          _ => 0 - 1,
        }
      }

      fn main() -> i32 {
        pick([1, 2]) * 10000 + pick([1, 2, 3]) * 100 + pick([1, 2, 3, 4])
      }
    `);
    // 12 -> 120000; 3 != 2 so the first arm falls through and 123 answers
    // the second -> 12300; four elements answer the catch-all -> -1.
    assert.equal(value, 132299);
    assert.equal(liveObjects, 0);
  });

  it("with a rest checks at-least-the-prefix; the bound tail re-slices and reads", async () => {
    const { value, liveObjects } = await runMain(`
      fn f(xs: Array[i32]) -> i32 {
        match xs {
          [a, ..tail] => a * 100 + tail.len() * 10 + tail[0],
          _ => 0 - 7,
        }
      }

      fn main() -> i32 {
        f([7, 8, 9]) + f([4, 4])
      }
    `);
    // [7,8,9]: 700 + 20 + 8 = 728; [4,4]: 400 + 10 + 4 = 414.
    assert.equal(value, 1142);
    assert.equal(liveObjects, 0);
  });

  it("matches a Slice[T] view and binds a re-based rest over the same window", async () => {
    const { value, liveObjects } = await runMain(`
      fn f(s: Slice[i32]) -> i32 {
        match s {
          [a, b] => a * 10 + b,
          [a, b, ..rest] => a * 1000 + b * 100 + rest.len() * 10 + rest[0],
          _ => 0 - 3,
        }
      }

      fn main() -> i32 {
        let long: Array[i32] = [2, 4, 6, 8];
        let mid: Array[i32] = [3, 5];
        let tail: Array[i32] = [9, 1, 7, 3];
        f(long[0..4]) * 100 + f(mid[0..2]) * 10 + f(tail[1..4])
      }
    `);
    // long [2,4,6,8]: 2000 + 400 + 20 + 6 = 2426; mid [3,5]: 35; the
    // re-based window tail[1..4] = [1,7,3]: 1000 + 700 + 10 + 3 = 1713.
    // 242600 + 350 + 1713 = 244663.
    assert.equal(value, 244663);
    assert.equal(liveObjects, 0);
  });

  it("matches a fixed array exactly with no run-time check, and '..' absorbs the tail", async () => {
    const { value, liveObjects } = await runMain(`
      fn exact(g: [i32; 3]) -> i32 {
        match g {
          [a, b, c] => a * 100 + b * 10 + c,
        }
      }

      fn absorb(g: [i32; 4]) -> i32 {
        match g {
          [a, b, ..] => a * 10 + b,
        }
      }

      fn main() -> i32 {
        exact([1, 2, 3]) + absorb([7, 2, 0, 0])
      }
    `);
    // 123 + 72 = 195: the fixed array's read is member-wise with no run-time
    // check, and the bare '..' absorbs the two members no pattern names.
    assert.equal(value, 195);
    assert.equal(liveObjects, 0);
  });

  it("makes an exact-length fixed-array pattern exhaustive on its own", async () => {
    const res = check(`
      fn total(g: [i32; 2]) -> i32 {
        match g {
          [a, b] => a * 10 + b,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });

  it("reads or-alternatives as separate rows over a fixed array: an at beside a plain bind is total", async () => {
    const res = check(`
      fn total(g: [i32; 2]) -> i32 {
        match g {
          [x @ 1, y] | [x, y] => x * 10 + y,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const warnings = res.diagnostics
      .filter((d) => d.severity === "warning")
      .map((d) => d.message);
    assert.deepEqual(warnings, [], JSON.stringify(warnings));
  });

  // The fixed-array twin of the struct bool hole: each element column is
  // jointly covered by some arm, yet `[true, true]` matches neither. The
  // matrix check specializes per element WITH the rest of each row and
  // refuses, naming the uncovered element vector.
  it("refuses the fixed-array bool pair whose element columns are jointly covered", () => {
    const res = check(`
      fn pick(g: [bool; 2]) -> i32 {
        match g {
          [true, false] => 1,
          [false, true] => 2,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.equal(res.ok, false, JSON.stringify(res.diagnostics));
    const hit = res.diagnostics.find((d) => d.message.includes("not exhaustive"));
    assert.ok(hit !== undefined, JSON.stringify(res.diagnostics));
    assert.equal(hit.code, "E0216");
    assert.match(hit.message, /match on \[bool; 2\] is not exhaustive/);
    assert.match(hit.message, /no arm covers \[true, true\]/);
  });

  it("refuses an int-literal fixed-array element pair, neither arm total", () => {
    const res = check(`
      fn pick(g: [i32; 2]) -> i32 {
        match g {
          [1, true] => 1,
          [2, false] => 2,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.equal(res.ok, false, JSON.stringify(res.diagnostics));
    const hit = res.diagnostics.find((d) => d.message.includes("not exhaustive"));
    assert.ok(hit !== undefined, JSON.stringify(res.diagnostics));
    // The uncovered vector rides an open (i32) column: no witness, standard
    // message.
    assert.match(hit.message, /match on \[i32; 2\] is not exhaustive; add a total struct pattern/);
  });

  it("keeps the per-element-consistent bool rows exhaustive over a fixed array", async () => {
    const source = `
      fn pick(g: [bool; 2]) -> i32 {
        match g {
          [true, _] => 10,
          [false, _] => 20,
        }
      }
      fn main() -> i32 { pick([true, false]) + pick([false, true]) }
    `;
    const { value, liveObjects } = await runMain(source);
    assert.equal(value, 30);
    assert.equal(liveObjects, 0);
  });

  it("keeps a literal beside a total row exhaustive over a fixed array", async () => {
    const source = `
      fn pick(g: [i32; 2]) -> i32 {
        match g {
          [1, _] => g[0],
          [_, _] => g[1],
        }
      }
      fn main() -> i32 { pick([3, 4]) }
    `;
    const { value, liveObjects } = await runMain(source);
    assert.equal(value, 4);
    assert.equal(liveObjects, 0);
  });

  it("rejects a wrong fixed-array length and a bound rest over a fixed array", () => {
    const short = errorsOf(`
      fn main() -> i32 {
        let g: [i32; 3] = [1, 2, 3];
        match g {
          [a, b] => a + b,
        }
      }
    `);
    assert.ok(short.some((e) => e.includes("covers 2 of the 3 element(s)")), JSON.stringify(short));
    const bound = errorsOf(`
      fn main() -> i32 {
        let g: [i32; 3] = [1, 2, 3];
        match g {
          [a, ..rest] => a,
        }
      }
    `);
    assert.ok(
      bound.some((e) => e.includes("can only absorb") && e.includes("'..")),
      JSON.stringify(bound),
    );
    const long = errorsOf(`
      fn main() -> i32 {
        let g: [i32; 2] = [1, 2];
        match g {
          [a, b, c] => a + b + c,
        }
      }
    `);
    assert.ok(
      long.some((e) => e.includes("3 element(s), but the fixed array '[i32; 2]' holds 2")),
      JSON.stringify(long),
    );
  });

  it("rejects a slice pattern over a non-array scrutinee", () => {
    const errors = errorsOf(`
      fn main() -> i32 {
        match 5 {
          [a, b] => a + b,
          _ => 0,
        }
      }
    `);
    assert.ok(
      errors.some((e) => e.includes("slice patterns match Array[T], Slice[T] and fixed arrays")),
      JSON.stringify(errors),
    );
  });

  it("stays conservative over the dynamic shapes: Array[T] still needs a catch-all", () => {
    const errors = errorsOf(`
      fn main() -> i32 {
        let xs: Array[i32] = [1, 2];
        match xs {
          [a, b] => a + b,
        }
      }
    `);
    assert.ok(errors.some((e) => e.includes("needs a catch-all arm")), JSON.stringify(errors));
  });

  it("never warns an arm unreachable behind an identical earlier slice arm", () => {
    const res = check(`
      fn main() -> i32 {
        let xs: Array[i32] = [1, 2];
        match xs {
          [a, b] => a,
          [c, d] => c * 10 + d,
          _ => 0 - 1,
        }
      }
    `);
    const warnings = res.diagnostics.filter((d) => d.severity === "warning").map((d) => d.message);
    assert.deepEqual(warnings, [], JSON.stringify(warnings));
  });

  it("carries heap elements out of a matched array without leaking", async () => {
    const { value, liveObjects } = await runMain(`
      fn f(xs: Array[string]) -> i32 {
        match xs {
          [a, b, ..rest] => a.len() * 1000 + b.len() * 100 + rest.len(),
          [a] => a.len(),
          _ => 0 - 1,
        }
      }

      fn main() -> i32 {
        let strs: Array[string] = ["abc", "de", "fghij"];
        f(strs) * 10 + f(["solo"])
      }
    `);
    // ["abc","de","fghij"]: 3000 + 200 + 1 = 3201; ["solo"]: 4 -> 32014.
    assert.equal(value, 32014);
    assert.equal(liveObjects, 0);
  });

  it("rides 'if let' and 'while let' when the length is a run-time question", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut hits = 0;
        let xs: Array[i32] = [1, 2, 3];
        if let [a, ..rest] = xs {
          hits += a * 100 + rest.len();
        }
        if let [a, b, c, d] = xs {
          hits += a + b + c + d;
        }
        while let [x, y, ..r] = xs {
          hits += x + y + r.len();
          break;
        }
        hits
      }
    `);
    // if-let [a, ..rest]: 102; the exact-length one falls (3 != 4); the
    // while-let adds 4. 102 + 4 = 106.
    assert.equal(value, 106);
    assert.equal(liveObjects, 0);
  });

  it("keeps the refutability law: an exact fixed-array pattern is rejected in 'if let'", () => {
    const errors = errorsOf(`
      fn main() -> i32 {
        let g: [i32; 2] = [5, 6];
        if let [a, b] = g {
          println(a + b);
        }
        0
      }
    `);
    assert.ok(
      errors.some((e) => e.includes("irrefutable") && e.includes("bind with 'let' instead")),
      JSON.stringify(errors),
    );
  });
});

describe("formatter: at-bindings and slice patterns", () => {
  it("prints both forms back and stays idempotent", () => {
    const src = `fn f(o: Opt, xs: Array[i32]) -> i32 {
  match o {
    Opt.Some(v @ 1..=9) => v,
    Opt.Some(_) => 0 - 1,
    Opt.None => 0,
  } + match xs {
    [a, b, ..rest] => a + b + rest.len(),
    [a] => a,
    [..] => 0,
    _ => 0,
  }
}

enum Opt {
  Some(i32),
  None,
}
`;
    const once = formatResult(src);
    assert.deepEqual(once.diagnostics, [], JSON.stringify(once.diagnostics));
    assert.equal(once.unplacedComments, 0);
    assert.equal(once.text, src, "canonical input prints unchanged");
    assert.equal(format(once.text), once.text, "formatting is idempotent");
  });

  it("normalizes messy spellings into the canonical shape", () => {
    const messy = `fn f(xs: Array[i32]) -> i32 {
  match xs {
    [a,b,..rest] => a+b+rest.len(),
    [ a ] => a,
    [..] => 0 - 2,
    _ => 0,
  }
}
`;
    const once = formatResult(messy);
    assert.deepEqual(once.diagnostics, []);
    assert.equal(
      once.text,
      `fn f(xs: Array[i32]) -> i32 {
  match xs {
    [a, b, ..rest] => a + b + rest.len(),
    [a] => a,
    [..] => 0 - 2,
    _ => 0,
  }
}
`,
      JSON.stringify(once.text),
    );
    assert.equal(format(once.text), once.text);
  });

  it("never loses a comment written inside a slice pattern", () => {
    const src = `fn f(xs: Array[i32]) -> i32 {
  match xs {
    [a, /* mid */ b, ..rest] => a + b + rest.len(),
    _ => 0,
  }
}
`;
    const result = formatResult(src);
    assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics));
    assert.ok(result.unplacedComments > 0, "the unplaceable comment should be reported");
    assert.equal(result.changed, false);
    assert.equal(result.text, src, "the source stays untouched");
  });
});
