import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  instantiateRho,
  offsetToLineCol,
  TRAP_KIND_NEG_LEN,
  TRAP_RECORD_ADDR,
} from "../src/index.js";

/**
 * `Array.new(count, fill)` and the tabulate overload `Array.new(count,
 * fn(i) => …)`, `Bytes.new(count, fill)`, and the fixed-array repeat literal
 * `[v; N]` — the fill family. The shared law: the second argument (or the
 * repeat value) evaluates ONCE, and a mutable reference type refuses with
 * the tabulate spelling named as the fix. A count is a LENGTH here, not the
 * one-argument capacity form's hint: a negative count traps with the kind-10
 * record naming the call site, while `Type.new(n)` keeps its clamp.
 */

async function runMain(
  source: string,
  expected: number | bigint,
  wantOutput?: string,
): Promise<void> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  let out = "";
  const instance = await instantiateRho(result.wasm.slice(), (t) => {
    out += t;
  });
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  if (typeof expected === "bigint" || typeof value === "bigint") {
    assert.equal(BigInt(value), BigInt(expected));
  } else {
    assert.equal(value, expected);
  }
  assert.equal(live(), 0, "program must end with zero live objects");
  if (wantOutput !== undefined) {
    assert.equal(out, wantOutput);
  }
}

function reject(source: string, messagePart: string, code?: string): void {
  const result = check(source);
  assert.equal(result.ok, false, "expected the program to be rejected");
  const hit = result.diagnostics.find(
    (d) => d.message.includes(messagePart) && (code === undefined || d.code === code),
  );
  assert.ok(
    hit !== undefined,
    `expected a ${code ?? "diagnostic"} naming '${messagePart}', got: ${JSON.stringify(result.diagnostics)}`,
  );
}

/** Compile, run main expecting the trap, and read the record the module left. */
async function trapRecord(source: string): Promise<{
  kind: number;
  index: number;
  length: number;
  offset: number;
}> {
  const result = compile(source);
  assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  try {
    (instance.exports["main"] as () => unknown)();
  } catch {
    // The trap is the point.
  }
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const view = new DataView(memory.buffer);
  return {
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
    offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
  };
}

describe("Array.new(count, fill): the fill constructor", () => {
  it("a length-count array whose every slot holds the fill value", async () => {
    await runMain(
      `fn main() -> i32 {
        let a: Array[i32] = Array.new(10, 0);
        let mut s = 0;
        for v in a { s += v; }
        let b: Array[i32] = Array.new(3, 7);
        let mut ok = 0;
        for v in b { if v == 7 { ok += 1; } }
        return a.len() * 1000 + s + ok;
      }`,
      10_003,
    );
  });

  it("the fill evaluates exactly once, whatever the count", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut calls = 0;
        let f = fn() -> i64 { calls += 1; return 42; };
        let a: Array[i64] = Array.new(5, f());
        let mut s: i64 = 0;
        for v in a { s += v; }
        let one: Array[i64] = Array.new(1, f());
        let zero: Array[i64] = Array.new(0, f());
        let mut ok = 0;
        if s == 210 { ok += 1; }
        if one.len() == 1 { ok += 1; }
        if zero.len() == 0 { ok += 1; }
        return ok * 1000 + calls;
      }`,
      3003,
    );
  });

  it("a non-uniform fill value lands intact in every slot (no fill-byte shortcut)", async () => {
    await runMain(
      `fn main() -> i32 {
        let a: Array[i32] = Array.new(4, 0x01020304);
        let mut ok = 0;
        for v in a { if v == 0x01020304 { ok += 1; } }
        return ok;
      }`,
      4,
    );
  });

  it("wide and byte slots take the fill at their own width", async () => {
    await runMain(
      `fn main() -> i32 {
        let w: Array[i64] = Array.new(3, 7);
        let f: Array[f64] = Array.new(3, 2.5);
        let b: Array[byte] = Array.new(3, 200);
        let mut ok = 0;
        for v in w { if v == 7 { ok += 1; } }
        for v in f { if v == 2.5 { ok += 1; } }
        for v in b { if v == 200 { ok += 1; } }
        return ok;
      }`,
      9,
    );
  });

  it("immutable shared fills: string and tuple slots hold the one value", async () => {
    // The string/tuple rows pin the shared-fill law on the heap element
    // families (the wrapper builds per slot through the tabulate form — a
    // heap-struct fill refuses the shared-fill spelling). The inline-enum
    // element rides the group array directly (its fill test
    // is its own row below); the wrapper spelling stays legal either way.
    await runMain(
      `struct BoxedOpt { v: Option[i32] }
       fn main() -> i32 {
        let s: Array[string] = Array.new(2, "xy");
        let mut lens = 0;
        for v in s { lens += v.len(); }
        let o: Array[BoxedOpt] = Array.new(3, fn(_i) => BoxedOpt { v: None });
        let mut none = 0;
        for b in o { if b.v.isNone() { none += 1; } }
        let t: Array[(i32, i32)] = Array.new(3, (4, 5));
        let mut sum = 0;
        for v in t { sum += v.0 + v.1; }
        return lens * 10000 + none * 100 + sum;
      }`,
      40_327,
    );
  });

  it("an inline enum fill paints every slot (the element law's lift)", async () => {
    // The element boxing law answers the old E0222: an inline enum element
    // rides the group array, so the fill constructor paints the packed
    // member words into every slot — one allocation, the array's own.
    await runMain(
      `fn main() -> i32 {
        let o: Array[Option[i32]] = Array.new(4, None);
        let mut none = 0;
        let mut sum = 0;
        for v in o {
          match v {
            Some(n) => { sum += n; }
            None => { none += 1; }
          }
        }
        return none * 100 + sum;
      }`,
      400,
    );
  });

  it("the fill form is one allocation: no push helper rides in the module", () => {
    const result = compile(
      `fn main() -> i32 {
        let a: Array[i32] = Array.new(10, 0);
        return a.len();
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.wasm, "expected wasm output");
    const names = Buffer.from(result.wasm).toString("latin1");
    assert.ok(names.includes("rho_array_fill_val"), "the fill helper is in the module");
    assert.ok(!names.includes("rho_array_push"), "no push loop: the fill lowers to one helper call");
  });

  it("a zero count is empty; the one-arg capacity form still clamps a negative", async () => {
    await runMain(
      `fn main() -> i32 {
        let empty: Array[i32] = Array.new(0, 5);
        let mut hinted: Array[i32] = Array.new(0 - 5);
        hinted.push(3);
        return empty.len() * 10 + hinted.len();
      }`,
      1,
    );
  });
});

describe("Array.new(count, fn(i) => …): the tabulate overload", () => {
  it("calls the closure per index; each slot is a fresh value", async () => {
    await runMain(
      `struct P { x: i32 }
      fn main() -> i32 {
        let mut c = 0;
        let a: Array[P] = Array.new(4, fn(i: i32) -> P { c += 1; return P { x: i * 2 }; });
        let mut s = 0;
        for p in a { s += p.x; }
        return a.len() * 1000 + s * 10 + c;
      }`,
      4124,
    );
  });

  it("the slots are DISTINCT objects: a get's twin is a copy, the element write spelling persists", async () => {
    // The struct-array lever moved the read law (unboxing a qualifying
    // struct's elements makes them values): a get boxes a fresh twin, and
    // the twin write law (E0217) refuses a field write through the held
    // read — the copy's own mutation is spelled as the explicit `.clone()`
    // copy, whose write the element never sees, while the element-level
    // spelling `a[1].x = 7` is the write that persists (the round-trip
    // place). 0 + 1*10000 + 2*100 + 7 = 10207, where the pointer-array law
    // aliased slot 1 through the get and answered 10002.
    await runMain(
      `struct P { x: i32 }
      fn main() -> i32 {
        let mut a: Array[P] = Array.new(3, fn(i) => P { x: i });
        let mut p1 = a.get(1).clone();
        p1.x = 100;
        let p0 = a.get(0);
        let p2 = a.get(2);
        let p1again = a.get(1);
        a[1].x = 7;
        let throughPlace = a[1].x;
        return p0.x * 100000 + p1again.x * 10000 + p2.x * 100 + throughPlace;
      }`,
      10_207,
    );
  });

  it("the light closure infers i: i32 and the element type from the annotation", async () => {
    await runMain(
      `fn main() -> i32 {
        let a: Array[i32] = Array.new(4, fn(i) => i * 3);
        let mut s = 0;
        for v in a { s += v; }
        return s;
      }`,
      18,
    );
  });

  it("a first-class fn value tabulates the same way", async () => {
    await runMain(
      `struct P { x: i32 }
      fn mk(i: i32) -> P { return P { x: i + 1 }; }
      fn main() -> i32 {
        let a: Array[P] = Array.new(3, mk);
        let mut s = 0;
        for p in a { s += p.x; }
        return a.len() * 100 + s;
      }`,
      306,
    );
  });

  it("the explicit type-argument spelling pins the element: Array.new[T](count, fill)", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut a = Array.new[byte](3, 9);
        let mut ok = 0;
        for v in a { if v == 9 { ok += 1; } }
        let mut b = Array.new[i32](2, fn(i) => i * 5);
        let mut s = 0;
        for v in b { s += v; }
        return ok * 100 + s;
      }`,
      305,
    );
  });

  it("the closure must take exactly one i32; the element laws hold for the return", () => {
    reject(
      `fn main() -> i32 {
        let a: Array[i32] = Array.new(3, fn(a: i32, b: i32) -> i32 { return a + b; });
        return 0;
      }`,
      "takes a one-parameter function",
      "E0224",
    );
    reject(
      `value struct V { x: i32 }
      fn main() -> i32 {
        let a: Array[i32] = Array.new(3, fn(i) => V { x: i });
        return 0;
      }`,
      "expected 'Array[i32]', found 'Array[V]'",
      "E0207",
    );
  });

  it("pins the tabulate form's exact type law, on the closure and the fn value alike (E0224)", () => {
    // The message names the one-parameter shape and the count it found; the
    // span is the fill argument itself — both spellings the tabulate reading
    // covers (a typed closure literal, a first-class fn value).
    const message = "Array.new's tabulate form takes a one-parameter function '(i32) -> T', found 2 parameter(s)";
    const closure = "fn main() -> i32 { let a = Array.new(3, fn(a: i32, b: i32) -> i32 { return a; }); return 0; }";
    const hit = check(closure).diagnostics.find((d) => d.message === message);
    assert.ok(hit !== undefined, `expected '${message}' in: ${JSON.stringify(check(closure).diagnostics)}`);
    assert.equal(hit.code, "E0224");
    const fill = "fn(a: i32, b: i32) -> i32 { return a; }";
    const fillStart = closure.indexOf(fill);
    assert.equal(hit.start, fillStart);
    assert.equal(hit.end, fillStart + fill.length);

    const fnValue = "fn pick(a: i32, b: i32) -> i32 { return a; }\nfn main() -> i32 { let a = Array.new(3, pick); return 0; }";
    const hit2 = check(fnValue).diagnostics.find((d) => d.message === message);
    assert.ok(hit2 !== undefined, `expected '${message}' in: ${JSON.stringify(check(fnValue).diagnostics)}`);
    assert.equal(hit2.code, "E0224");
    assert.equal(hit2.start, fnValue.indexOf("pick)"));
    assert.equal(hit2.end, fnValue.indexOf("pick)") + "pick".length);
  });
});

describe("Bytes.new(count, fill)", () => {
  it("a length-count buffer painted with the byte, in one bulk fill", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut b = Bytes.new(4, 255);
        let mut s: i32 = 0;
        for v in b { s += v as i32; }
        let mut empty = Bytes.new(0, 7);
        return b.len() * 1000 + s + empty.len();
      }`,
      5020,
    );
    const result = compile(`fn main() -> i32 { let mut b = Bytes.new(16, 255); return b.len(); }`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.wasm, "expected wasm output");
    const names = Buffer.from(result.wasm).toString("latin1");
    assert.ok(names.includes("__rho_bytes_fill_new"), "the bulk fill helper is in the module");
  });

  it("the fill must be a byte", () => {
    reject(
      `fn main() -> i32 { let mut b = Bytes.new(4, "x"); return 0; }`,
      "Bytes.new fill",
    );
  });
});

describe("the sharing law: mutable reference fills refuse", () => {
  it("a struct fill names the type, the aliasing, and the closure spelling", () => {
    const result = check(
      `struct Point { x: i32 }
      fn main() -> i32 {
        let p = Point { x: 1 };
        let a: Array[Point] = Array.new(3, p);
        return 0;
      }`,
    );
    assert.equal(result.ok, false);
    const hit = result.diagnostics.find((d) => d.code === "E0219");
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
    assert.equal(
      hit.message,
      "'Point' is a mutable reference type: every slot would alias one object; build the elements with Array.new(n, fn(i) => …)",
    );
  });

  it("every mutable reference family refuses: Array, Map, Set, Bytes, dyn", () => {
    reject(
      `fn main() -> i32 { let a: Array[Array[i32]] = Array.new(3, Array.new()); return 0; }`,
      "'Array[i32]' is a mutable reference type",
      "E0219",
    );
    reject(
      `fn main() -> i32 { let a: Array[Map[string, i32]] = Array.new(3, Map.new()); return 0; }`,
      "'Map[string, i32]' is a mutable reference type",
      "E0219",
    );
    reject(
      `fn main() -> i32 { let a: Array[Set[i32]] = Array.new(3, Set.new()); return 0; }`,
      "'Set[i32]' is a mutable reference type",
      "E0219",
    );
    reject(
      `fn main() -> i32 { let a: Array[Bytes] = Array.new(3, Bytes.new()); return 0; }`,
      "'Bytes' is a mutable reference type",
      "E0219",
    );
    reject(
      `trait Sh { fn show(self) -> string }
      struct P { x: i32 }
      impl Sh for P { fn show(self) -> string { return "p"; } }
      fn main() -> i32 {
        let d: dyn Sh = P { x: 1 };
        let a: Array[dyn Sh] = Array.new(2, d);
        return 0;
      }`,
      "is a mutable reference type",
      "E0219",
    );
  });

  it("a value-struct fill compiles under the inline-array law: the fill copies into the slots", () => {
    // The inline-array law makes Array[V] with V a value
    // struct an inline layout, so the value-semantic fill is legal — the
    // aliasing refusal stays on the mutable reference types above.
    const result = check(
      `value struct V { x: i32 }
      fn main() -> i32 {
        let v = V { x: 1 };
        let a: Array[V] = Array.new(3, v);
        return a.get(2).x;
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });
});

describe("the fixed-array repeat literal [v; N]", () => {
  it("[0.0; 16] is a [f64; 16]: N copies of one value", async () => {
    await runMain(
      `fn main() -> i32 {
        let g: [f64; 16] = [0.0; 16];
        let mut s: f64 = 0.0;
        for v in g { s += v; }
        let h = [5; 4];
        let mut t = 0;
        for v in h { t += v; }
        let m: [i32; 3] = [7; 3];
        let mut zero = 0;
        if s == 0.0 { zero = 1; }
        return t * 100 + m[1] * 10 + zero;
      }`,
      2071,
    );
  });

  it("the repeat value is a value expression: a struct value refuses", () => {
    const result = check(
      `struct Point { x: i32 }
      fn main() -> i32 {
        let p = Point { x: 1 };
        let g = [p; 3];
        return 0;
      }`,
    );
    assert.equal(result.ok, false);
    const hit = result.diagnostics.find((d) => d.code === "E0219");
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
    assert.equal(
      hit.message,
      "'Point' is a mutable reference type: every slot would alias one object; build the elements with Array.new(n, fn(i) => …)",
    );
  });

  it("a heap-typed value refuses with the non-heap element law", () => {
    reject(
      `fn main() -> i32 {
        let s = "ab";
        let g = [s; 4];
        return 0;
      }`,
      "'[string; 4]' is refused: a fixed array's element type must be non-heap",
      "E0219",
    );
  });

  it("a zero count refuses; the count is part of the type under a [T; N] expectation", () => {
    reject(`fn main() -> i32 { let a = [0; 0]; return 0; }`, "'[v; 0]' is refused", "E0219");
    reject(
      `fn main() -> i32 { let a: [i32; 3] = [0; 4]; return 0; }`,
      "repeats the wrong count",
    );
  });

  it("a heap Array expectation fails the unify honestly: the spelling builds a fixed array", () => {
    reject(
      `fn main() -> i32 { let a: Array[f64] = [0.0; 16]; return 0; }`,
      "expected 'Array[f64]', found '[f64; 16]'",
    );
  });

  it("the count must fold to a positive constant", () => {
    reject(
      `fn main() -> i32 { let a = [0; ]; return 0; }`,
      "must be a plain positive integer literal, an associated-const projection 'T.CAP' over a bounded type parameter, or a constant expression",
    );
    // The const-generic fold law the type slot applies: the count is a
    // const-argument slot, and a negative fold names a width no layout
    // carries (the const-generic-argument family's bound).
    reject(
      `fn main() -> i32 { let a = [0; -1]; return 0; }`,
      "the repeat count folds to -1 — a fixed array holds at least one element (E0212)",
    );
  });
});

describe("the negative-count trap: a length is data, not a hint", () => {
  it("Array.new(count, fill) traps with kind 10, the count, and the call site", async () => {
    const source = `fn main() -> i32 {
  let a: Array[i32] = Array.new(0 - 3, 9);
  return 0;
}`;
    const record = await trapRecord(source);
    assert.equal(record.kind, TRAP_KIND_NEG_LEN);
    assert.equal(record.index, -3);
    assert.equal(record.length, 0);
    assert.ok(record.offset > 0, "the record names the call site");
    const at = offsetToLineCol(source, record.offset);
    assert.equal(at.line, 2, "the offset lands on the Array.new line");
  });

  it("the tabulate form traps the same way", async () => {
    const record = await trapRecord(
      `fn main() -> i32 {
        let a: Array[i32] = Array.new(0 - 1, fn(i) => i);
        return 0;
      }`,
    );
    assert.equal(record.kind, TRAP_KIND_NEG_LEN);
    assert.equal(record.index, -1);
  });

  it("Bytes.new(count, fill) traps with the same record", async () => {
    const record = await trapRecord(
      `fn main() -> i32 {
        let mut b = Bytes.new(0 - 7, 0xFF);
        return 0;
      }`,
    );
    assert.equal(record.kind, TRAP_KIND_NEG_LEN);
    assert.equal(record.index, -7);
  });

  it("the capacity forms keep their clamp: Array.new(-5) and Bytes.new(-5) run", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new(0 - 5);
        a.push(3);
        let mut b = Bytes.new(0 - 5);
        b.push(3);
        return a.len() * 10 + b.len();
      }`,
      11,
    );
  });
});
