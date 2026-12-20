import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, formatResult } from "../src/index.js";
import type { IrModule } from "../src/ir.js";

function errorsOf(source: string): { code: string; message: string }[] {
  return check(source)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

function expectE0214(source: string, fragment: string): void {
  const errs = errorsOf(source);
  const hit = errs.find((e) => e.code === "E0214" && e.message.includes(fragment));
  assert.ok(
    hit !== undefined,
    `expected an E0214 naming '${fragment}', got: ${JSON.stringify(errs)}`,
  );
}

function expectE0215(source: string, fragment: string): void {
  const errs = errorsOf(source);
  const hit = errs.find((e) => e.code === "E0215" && e.message.includes(fragment));
  assert.ok(
    hit !== undefined,
    `expected an E0215 naming '${fragment}', got: ${JSON.stringify(errs)}`,
  );
}

function expectError(source: string, fragment: string): void {
  const errs = errorsOf(source);
  const hit = errs.find((e) => e.message.includes(fragment));
  assert.ok(
    hit !== undefined,
    `expected an error naming '${fragment}', got: ${JSON.stringify(errs)}`,
  );
}

/** Compile with a display path and run main through the text host. */
async function run(source: string, path = "test-fixed-arrays.rho"): Promise<{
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

describe("fixed arrays: the performance law", () => {
  /** Every heap allocation shape the inline-group lanes must never emit. */
  function heapAllocations(ir: IrModule): number {
    let n = 0;
    const walk = (instrs: { k: string }[]): void => {
      for (const ins of instrs) {
        if (ins.k === "allocStruct" || ins.k === "allocEnum" || ins.k === "allocClosure") n++;
        if (ins.k === "call" && (ins as { func?: string }).func === "rho_alloc") n++;
        for (const key of ["then", "else", "body", "condInstrs"] as const) {
          const sub = (ins as unknown as Record<string, { k: string }[] | undefined>)[key];
          if (sub !== undefined) walk(sub);
        }
      }
    };
    for (const f of ir.funcs) {
      if (f.extern !== undefined) continue;
      walk(f.body);
    }
    return n;
  }

  it("a fixed-array workload compiles to zero heap allocations", async () => {
    const src = `
      fn sum(a: [i32; 3]) -> i32 { a[0] + a[1] + a[2] }
      fn main() -> i32 {
        let mut a: [i32; 3] = [1, 2, 3];
        let b = a;
        a[1] = 20;
        let mut t = sum(b);
        for v in a { t += v; }
        for i, v in b { t += i; }
        t
      }
    `;
    const compiled = compile(src, { path: "fixed-arrays.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.ir !== undefined);
    assert.equal(heapAllocations(compiled.ir), 0, "a fixed array must never allocate");
    const { ret, liveObjects } = await run(src);
    // sum(b) = 6; the unrolled for over a = [1, 20, 3] adds 24; the indexed
    // for over b adds 0+1+2 = 3. 6 + 24 + 3 = 33.
    assert.equal(ret, 33);
    assert.equal(liveObjects, 0);
  });

  it("a heap struct with a fixed-array field allocates exactly one object", async () => {
    const src = `
      struct Reading { tag: i32, samples: [f64; 4], name: string }
      fn main() -> i32 {
        let r = Reading { tag: 1, samples: [0.5, 1.0, 1.5, 2.0], name: "r" };
        let mut t = 0.0;
        for v in r.samples { t += v; }
        (t as i32) + r.tag + r.name.len() as i32
      }
    `;
    const compiled = compile(src, { path: "fixed-arrays-outer.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.ir !== undefined);
    // One allocStruct for the Reading object; the four f64s are inline words.
    assert.equal(heapAllocations(compiled.ir), 1);
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 7);
    assert.equal(liveObjects, 0);
  });
});

describe("fixed arrays: the copy law", () => {
  it("whole-array assignment copies element-wise: the bindings stay independent", async () => {
    const src = `
      fn main() -> i32 {
        let a: [i32; 3] = [1, 2, 3];
        let mut b = a;
        b[0] = 10;
        b[2] = 30;
        if a[0] != 1 || a[1] != 2 || a[2] != 3 { return -1; }
        if b[0] != 10 || b[1] != 2 || b[2] != 30 { return -2; }
        b = a;
        if b[0] != 1 { return -3; }
        1
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 1);
  });

  it("copying a field out of a heap object is an independent snapshot", async () => {
    const src = `
      struct Store { cells: [i32; 3], tag: i32 }
      fn main() -> i32 {
        let mut s = Store { cells: [4, 5, 6], tag: 1 };
        let snapshot = s.cells;
        s.cells[1] = 50;
        if snapshot[1] != 5 { return -1; }
        if s.cells[1] != 50 { return -2; }
        s.tag
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 1);
  });

  it("argument passing copies: the callee's element writes stay local", async () => {
    const src = `
      fn bump(a: [i32; 2]) -> i32 {
        let mut local = a;
        local[0] = local[0] * 100;
        local[0] + local[1]
      }
      fn main() -> i32 {
        let a: [i32; 2] = [3, 4];
        let r = bump(a);
        if a[0] != 3 { return -1; }
        r
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 304);
  });

  it("wide elements ride the flattened ABI: i64 and f64 arrays pass by value", async () => {
    const src = `
      fn wide(g: [[i64; 2]; 2]) -> i64 { g[0][0] + g[1][1] }
      fn reals(a: [f64; 2]) -> f64 { a[0] + a[1] }
      fn main() -> i32 {
        let g: [[i64; 2]; 2] = [[1, 2], [3, 4]];
        let a: [f64; 2] = [1.5, 2.25];
        if wide(g) != 5 { return -1; }
        if reals(a) != 3.75 { return -2; }
        0
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 0);
  });
});

describe("fixed arrays: elements, nesting, places", () => {
  it("nested arrays read, write and whole-write element-wise", async () => {
    const src = `
      fn main() -> i32 {
        let mut grid: [[i32; 2]; 2] = [[1, 2], [3, 4]];
        if grid[0][1] != 2 { return -1; }
        grid[1][0] = 30;
        if grid[1][0] != 30 || grid[0][0] != 1 { return -2; }
        grid[0] = [8, 9];
        if grid[0][0] + grid[0][1] != 17 { return -3; }
        grid[1][1]
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 4);
  });

  it("a fixed-array field writes through the object pointer at inline offsets", async () => {
    const src = `
      struct Grid { cells: [[i32; 2]; 2], tag: i32 }
      fn main() -> i32 {
        let mut h = Grid { cells: [[1, 2], [3, 4]], tag: 9 };
        h.cells[1][0] = 30;
        if h.cells[1][0] != 30 { return -1; }
        if h.cells[0][0] != 1 { return -2; }
        let snapshot = h.cells;
        h.cells[0][1] = 20;
        if snapshot[0][1] != 2 { return -3; }
        h.tag
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 9);
  });

  it("value-struct elements: literal, field write through the index, iteration", async () => {
    const src = `
      value struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let mut pts: [P; 2] = [P { x: 1, y: 2 }, P { x: 3, y: 4 }];
        pts[0].x = 30;
        if pts[0].x != 30 || pts[1].x != 3 { return -1; }
        let mut t = 0;
        for p in pts { t = t * 100 + p.x * 10 + p.y; }
        t
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 30234);
  });

  it("deferred initialization assigns element-wise into the group", async () => {
    const src = `
      fn main() -> i32 {
        let mut a: [i32; 2];
        a = [7, 8];
        a[0] + a[1]
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 15);
  });

  it("deferred initialization joins branches: both arms assign, the join reads", async () => {
    // The deferral's group binds at the declaration; each branch's whole
    // literal fills its own copy and the join reads whichever ran.
    const src = `
      fn pick(n: i32) -> i32 {
        let mut a: [i32; 3];
        if n > 0 {
          a = [11, 12, 13];
        } else {
          a = [21, 22, 23];
        }
        a[0] * 100 + a[1] * 10 + a[2]
      }
      fn main() -> i32 {
        pick(1) * 10000 + pick(-1)
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 12332343);
  });

  it("a fixed array rides a tuple element (inline words in the heap tuple)", async () => {
    const src = `
      fn main() -> i32 {
        let t = ([5, 7], [9, 11]);
        let a = t.0;
        let b = t.1;
        a[0] * 1000 + a[1] * 100 + b[0] * 10 + b[1]
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 5801);
  });

  it("copying OUT of a value-struct field is independent, and the write through the chain lands", async () => {
    // The heap object's inline group copies out field-wise (heap struct
    // -> value struct -> fixed array): mutating the copy never reaches
    // the container, and the write through h.v.cells[1] mutates exactly
    // the object's slot.
    const src = `
      value struct V { cells: [i32; 2] }
      struct H { tag: i32, v: V }
      fn main() -> i32 {
        let mut h = H { tag: 1, v: V { cells: [5, 7] } };
        let mut copy = h.v;
        copy.cells[0] = 50;
        let out1 = h.v.cells[0] == 5 && copy.cells[0] == 50;
        h.v.cells[1] = 70;
        let out2 = h.v.cells[1] == 70;
        let r = if out1 && out2 { 1 } else { 0 };
        r * 1000 + h.v.cells[0] * 10 + h.v.cells[1] / 10
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 1057);
  });

  it("swap two whole arrays and self-assign through a binding stay exact", async () => {
    const src = `
      fn main() -> i32 {
        let mut a = [1, 2];
        let mut b = [3, 4];
        let tmp = a;
        a = b;
        b = tmp;
        let out1 = a[0] * 1000 + a[1] * 100 + b[0] * 10 + b[1];
        let mut grid = [[1, 2], [3, 4]];
        grid[1][0] = 30;
        grid = grid;
        out1 * 10 + grid[1][0] * 100 + grid[0][1] * 1 + grid[1][1]
      }
    `;
    const { ret } = await run(src);
    // swap 3412, then grid [1,2],[30,4]: 34120 + 3000 + 2 + 4 = 37126
    assert.equal(ret, 37126);
  });

  it("compound assignment follows the element's scalar rule", async () => {
    const src = `
      fn main() -> i32 {
        let mut c: [i32; 2] = [10, 20];
        c[0] += 5;
        c[1] *= 2;
        c[0] + c[1]
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 55);
  });

  it("a generic value struct instantiates at a fixed-array argument", () => {
    const src = `
      value struct Wrap[T] { v: T }
      fn get(w: Wrap[[i32; 2]]) -> i32 { w.v[1] }
      fn main() -> i32 {
        let w = Wrap[[i32; 2]] { v: [10, 20] };
        get(w)
      }
    `;
    assert.equal(check(src).ok, true, JSON.stringify(check(src).diagnostics));
  });
});

describe("fixed arrays: the unrolled for", () => {
  it("iterates in element order with side effects observable on stdout", async () => {
    const src = `
      fn main() -> i32 {
        let a: [i32; 4] = [10, 20, 30, 40];
        for v in a {
          println(v);
        }
        0
      }
    `;
    const { ret, stdout } = await run(src);
    assert.equal(ret, 0);
    assert.equal(stdout, "10\n20\n30\n40\n");
  });

  it("for i, v binds the constant index and the element per copy", async () => {
    const src = `
      fn main() -> i32 {
        let a: [i32; 3] = [5, 6, 7];
        let mut t = 0;
        for i, v in a { t = t + i * 100 + v; }
        t
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, (0 * 100 + 5) + (1 * 100 + 6) + (2 * 100 + 7));
  });

  it("break skips the remaining copies, continue only the current one", async () => {
    const src = `
      fn main() -> i32 {
        let a: [i32; 5] = [5, 1, 3, 7, 9];
        let mut t = 0;
        for v in a {
          if v == 3 { break; }
          if v == 1 { continue; }
          t = t * 10 + v;
        }
        t
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 5);
  });

  it("a labeled break out of the unrolled loop consumes the enclosing while", async () => {
    const src = `
      fn main() -> i32 {
        let a: [i32; 3] = [1, 2, 3];
        let mut t = 0;
        outer: while t < 100 {
          for v in a {
            t += v;
            if t > 4 { break outer; }
          }
        }
        t
      }
    `;
    const { ret } = await run(src);
    // copies: +1 (1), +2 (3), +3 (6 > 4) -> break outer ends the while.
    assert.equal(ret, 6);
  });

  it("a fixed-array for nested in a real loop keeps both jump laws", async () => {
    const src = `
      fn main() -> i32 {
        let a: [i32; 2] = [1, 2];
        let mut t = 0;
        for i in 0..3 {
          for v in a {
            if v == 2 { continue; }
            t += v;
          }
          t += 10;
        }
        t
      }
    `;
    const { ret } = await run(src);
    // each round: +1 (v=1), skip v=2, +10 -> 11 * 3
    assert.equal(ret, 33);
  });

  it("iteration over a nested array binds whole sub-arrays", async () => {
    const src = `
      fn main() -> i32 {
        let grid: [[i32; 2]; 2] = [[1, 2], [3, 4]];
        let mut t = 0;
        for pair in grid { t = t * 10 + pair[0] + pair[1]; }
        t
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 37);
  });
});

describe("fixed arrays: toArray", () => {
  it("copies to a fresh heap Array with the right length and elements", async () => {
    const src = `
      fn main() -> i32 {
        let a: [i32; 3] = [1, 2, 3];
        let h = a.toArray();
        if h.len() != 3 { return -1; }
        if h.get(0) != 1 || h.get(2) != 3 { return -2; }
        let mut t = 0;
        for v in h { t += v; }
        t
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 6);
    // The one heap array the conversion creates; the fixed array itself never
    // allocates, and main drops the array at scope end.
    assert.equal(liveObjects, 0);
  });

  it("the copy is independent of the source array", async () => {
    const src = `
      fn main() -> i32 {
        let mut a: [i32; 2] = [1, 2];
        let h = a.toArray();
        a[0] = 9;
        if h.get(0) != 1 { return -1; }
        if a[0] != 9 { return -2; }
        0
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 0);
  });

  it("byte elements convert through the byte-packed array", async () => {
    const src = `
      fn main() -> i32 {
        let b: [byte; 3] = [1, 2, 3];
        let h = b.toArray();
        if h.len() != 3 { return -1; }
        h.get(1) as i32 + 40
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 42);
  });

  it("toArray rides the inline-array law: a value-struct element converts", async () => {
    // The inline-array landing (todo 22) lets an Array slot hold the group,
    // so the heap-struct-only refusal is gone and the conversion runs —
    // fixarr_toArray copies member-wise into the inline layout.
    const src =
      "value struct P { x: i32 }\nfn main() -> i32 {\n  let a: [P; 2] = [P { x: 1 }, P { x: 2 }];\n  let h = a.toArray();\n  h.len() as i32 * 10 + h.get(1).x\n}";
    const { ret } = await run(src);
    assert.equal(ret, 22);
  });
});

describe("fixed arrays: the E0215 index law", () => {
  it("refuses an out-of-range literal index on a read", () => {
    expectE0215(
      "fn main() -> i32 { let a: [i32; 3] = [1, 2, 3]; a[3] }",
      "out of range for '[i32; 3]'",
    );
  });

  it("refuses an out-of-range literal index on a write", () => {
    expectE0215(
      "fn main() -> i32 { let mut a: [i32; 2] = [1, 2]; a[2] = 3; a[0] }",
      "out of range for '[i32; 2]'",
    );
  });

  it("refuses a non-constant index on a read, naming the honest alternatives", () => {
    expectE0215(
      "fn main() -> i32 { let a: [i32; 3] = [1, 2, 3]; let i = 1; a[i] }",
      "compile-time integer literal",
    );
    expectE0215(
      "fn main() -> i32 { let a: [i32; 3] = [1, 2, 3]; a[0 + 1] }",
      "compile-time integer literal",
    );
  });

  it("refuses a non-constant index on a write", () => {
    expectE0215(
      "fn main() -> i32 { let mut a: [i32; 2] = [1, 2]; let i = 0; a[i] = 3; a[0] }",
      "compile-time integer literal",
    );
  });

  it("computed spellings take the non-constant branch of the same law", () => {
    // The literal law keys on the literal TOKEN: `0 - 1` is a computed
    // expression, so it takes the non-constant branch — the same E0215,
    // naming the same alternatives. `-1` folds into a negative literal at
    // parse time, so it takes the out-of-range literal branch instead.
    expectE0215(
      "fn main() -> i32 { let a: [i32; 2] = [1, 2]; a[0 - 1] }",
      "compile-time integer literal",
    );
    expectE0215(
      "fn main() -> i32 { let a: [i32; 2] = [1, 2]; a[-1] }",
      "fixed-array index -1 is out of range",
    );
  });
});

describe("fixed arrays: the E0214 refusal set", () => {
  it("refuses a closure capture, naming the parameter workaround", () => {
    expectE0214(
      "fn main() -> i32 {\n  let a: [i32; 2] = [1, 2];\n  let c = fn() -> i32 { a[0] };\n  c()\n}",
      "cannot capture a '[i32; 2]' value in a closure",
    );
  });

  it("refuses dyn boxing of a composite carrying a fixed array", () => {
    // The printed '[T; N]' spelling reaches no impl header, so a fixed array
    // implements no trait directly; the boxable route is a composite whose
    // field carries one — the same E0214, naming the outer carrier.
    expectE0214(
      "trait T { fn m(self) -> i32 }\nvalue struct Wrap[T] { v: T }\nimpl T for Wrap[T] { fn m(self) -> i32 { self.v[0] } }\nfn take(v: dyn T) -> i32 { v.m() }\nfn main() -> i32 { let w = Wrap[[i32; 2]] { v: [9, 9] }; take(w) }",
      "cannot box 'Wrap[[i32; 2]]' into a trait object",
    );
  });

  it("an Array of fixed arrays rides the inline-array law; tables keep the refusal", () => {
    // The inline-array landing (todo 22): an Array slot holds the group, so
    // Array[[i32; 2]] is a legal inline layout — the collection refusal
    // stays on the table sides, which deep-copy keys and refuse group
    // values (the E0214 law's remaining home).
    const arrElem = check(
      "fn main() -> i32 { let a: Array[[i32; 2]] = Array.new(); a.len() as i32 }",
    );
    assert.equal(arrElem.ok, true, JSON.stringify(arrElem.diagnostics));
    // A fixed array KEYS a table now - it is an anonymous value struct whose
    // members are the key walk's members (structural-keys.test.ts runs it).
    const mapKey = check(
      "fn main() -> i32 { let mut m: Map[[i32; 2], i32] = Map.new(); m.len() as i32 }",
    );
    assert.equal(mapKey.ok, true, JSON.stringify(mapKey.diagnostics));
    const setElem = check(
      "fn main() -> i32 { let mut s: Set[[i32; 2]] = Set.new(); s.len() as i32 }",
    );
    assert.equal(setElem.ok, true, JSON.stringify(setElem.diagnostics));
  });

  it("carries fixed-array payloads in enums, boxed slots included", () => {
    // The slot model is group-aware (the inline-enum milestone): a fixed
    // array's element members embed in the payload slot's span, inline for
    // a qualifying enum and member-wise inside a boxed one.
    const r = compile(
      "enum E { V([i32; 2]) }\nfn main() -> i32 { match E.V([3, 4]) { V(a) => a[0] * 10 + a[1], _ => 0 } }",
    );
    assert.equal(r.ok, true, JSON.stringify(r.diagnostics));
    const o = compile(
      "fn main() -> i32 { let v: Option[[i32; 2]] = Some([3, 4]); match v { Some(a) => a[0] + a[1], None => 0 } }",
    );
    assert.equal(o.ok, true, JSON.stringify(o.diagnostics));
  });

  it("refuses Weak[T] over a fixed array", () => {
    expectE0214(
      "fn main() -> i32 { let w: Weak[[i32; 2]] = weak(nil); if w.isNil() { 1 } else { 0 } }",
      "Weak[[i32; 2]] is refused",
    );
  });

  it("refuses the export and extern boundaries, naming the element flattening", () => {
    expectE0214(
      "pub fn exported(a: [i32; 2]) -> i32 { a[0] }\nfn main() -> i32 { 0 }",
      "exported functions cannot take or return '[i32; 2]'",
    );
    expectE0214(
      'extern "env" fn host(a: [i32; 2]) -> i32;\nfn main() -> i32 { 0 }',
      "externs cannot take or return '[i32; 2]'",
    );
  });

  it("refuses [T; 0] — an inline group with no element to copy", () => {
    expectE0214(
      "fn main() -> i32 { let a: [i32; 0] = []; a.len() as i32 }",
      "'[T; 0]' is refused",
    );
  });

  it("refuses heap-typed elements, naming Array[T]", () => {
    expectE0214(
      'fn main() -> i32 { let a: [string; 2] = ["x", "y"]; a[0].len() as i32 }',
      "element type must be non-heap",
    );
    expectE0214(
      "fn main() -> i32 { let a: [Array[i32]; 1] = [Array.new()]; a[0].len() as i32 }",
      "element type must be non-heap",
    );
  });

  it("refuses V128 elements through the shared non-heap law", () => {
    expectError(
      "fn main() -> i32 { let a: [V128; 2] = [zero_i32x4(), zero_i32x4()]; 0 }",
      "cannot",
    );
  });

  it("refuses whole-group compound assignment — no arithmetic on '[T; N]'", () => {
    expectError(
      "fn main() -> i32 { let mut g: [[i32; 2]; 2] = [[1, 2], [3, 4]]; g[0] += [1, 1]; g[0][0] }",
      "has no arithmetic of its own",
    );
  });

  it("refuses a destructured loop variable — a fixed array yields elements, not tuples", () => {
    const errs = errorsOf(
      "fn main() -> i32 { let g: [[i32; 2]; 2] = [[1, 2], [3, 4]]; for (x, y) in g { println(x + y); } 0 }",
    );
    assert.ok(
      errs.some((e) => e.message.includes("cannot destructure the loop variable of type '[i32; 2]'")),
      JSON.stringify(errs),
    );
  });
});

describe("fixed arrays: the literal count law", () => {
  it("an element count below N is a type error naming both numbers", () => {
    expectError(
      "fn main() -> i32 { let a: [i32; 3] = [1, 2]; a[0] }",
      "needs exactly 3 element(s), found 2",
    );
  });

  it("an element count above N is the same error", () => {
    expectError(
      "fn main() -> i32 { let a: [i32; 2] = [1, 2, 3]; a[0] }",
      "needs exactly 2 element(s), found 3",
    );
  });

  it("without an expectation the literal stays a heap Array", () => {
    const src = `
      fn main() -> i32 {
        let a = [1, 2, 3];
        a.len() as i32 + a.get(0)
      }
    `;
    assert.equal(check(src).ok, true, JSON.stringify(check(src).diagnostics));
  });
});

describe("fixed arrays: the parser", () => {
  it("parses the type in every position: annotation, parameter, field, generic argument", () => {
    const src = `
      value struct Wrap[T] { v: T }
      struct Holder { grid: [[i32; 2]; 2], tag: i32 }
      fn take(a: [i32; 4], w: Wrap[[i32; 2]]) -> i32 { a[0] + w.v[1] }
      fn main() -> i32 {
        let a: [i32; 4] = [1, 2, 3, 4];
        let h = Holder { grid: [[1, 2], [3, 4]], tag: 1 };
        take(a, Wrap[[i32; 2]] { v: [10, 20] }) + h.tag
      }
    `;
    assert.equal(check(src).ok, true, JSON.stringify(check(src).diagnostics));
  });

  it("reports the array-literal spelling in a type position once, with the pointed fix", () => {
    expectError(
      "fn main() -> i32 { let a: [1, 2] = [1, 2]; a[0] }",
      "an array literal is not a type",
    );
    expectError(
      "fn main() -> i32 { let a: [i32] = [1]; a[0] }",
      "an array literal is not a type",
    );
  });

  it("a repeat literal takes a VALUE, so a type name in the value slot refuses", () => {
    // `[i32; 3]` in an expression position parses as the repeat spelling —
    // the same words the type syntax spells — and the checker refuses the
    // value slot honestly: a type name is not a binding to copy.
    expectError("fn main() -> i32 { let a = [i32; 3]; a[0] }", "undefined variable 'i32'");
    // With more than one element before the `;` the spelling cannot be a
    // repeat, and the parser's own diagnostic names the law.
    expectError(
      "fn main() -> i32 { let a = [1, 2; 3]; return 0; }",
      "cannot appear in an array literal",
    );
  });

  it("reports a missing length with the '[T; N]' fix", () => {
    expectError(
      "fn main() -> i32 { let a: [i32; x] = [1]; a[0] }",
      "must be a plain positive integer literal",
    );
  });
});

describe("fixed arrays: the formatter", () => {
  it("prints '[T; N]' back in every position, keeps comments, and is idempotent", () => {
    const src = [
      "// leading comment",
      "struct Holder { grid: [[i32; 2]; 2], row: [i64; 3] }",
      "",
      "fn sum(a: [i32; 3]) -> i32 { a[0] + a[1] + a[2] }",
      "",
      "fn main() -> i32 {",
      "  let a: [i32; 3] = [1, 2, 3]; // trailing",
      "  let mut g: [[i32; 2]; 2] = [[1, 2], [3, 4]];",
      "  g[0][1] = 9;",
      "  for i, v in a {",
      "    if v == 2 { break; }",
      "  }",
      "  sum(a) + g[0][1]",
      "}",
    ].join("\n");
    const once = formatResult(src);
    assert.ok(once.text.includes("[[i32; 2]; 2]"), once.text);
    assert.ok(once.text.includes("row: [i64; 3]"), once.text);
    assert.ok(once.text.includes("a: [i32; 3]"), once.text);
    assert.ok(once.text.includes("// leading comment"), once.text);
    assert.ok(once.text.includes("// trailing"), once.text);
    const twice = formatResult(once.text);
    assert.equal(twice.text, once.text, "fmt of fmt must be the identity");
  });
});

describe("fixed arrays: identity and spelling", () => {
  it("two occurrences of the same [T; N] are one type (assignment unifies)", () => {
    const src = `
      fn take(a: [i32; 2]) -> i32 { a[0] }
      fn main() -> i32 {
        let b: [i32; 2] = [3, 4];
        take(b)
      }
    `;
    assert.equal(check(src).ok, true, JSON.stringify(check(src).diagnostics));
  });

  it("different lengths are different types", () => {
    expectError(
      "fn take(a: [i32; 2]) -> i32 { a[0] }\nfn main() -> i32 { take([1, 2, 3]) }",
      "needs exactly 2 element(s), found 3",
    );
  });

  it("the printed name is not a spellable constructor: no struct-literal route exists", () => {
    // The repeat spelling `[v; N]` is a literal, not a constructor name: a
    // struct-literal suffix after one is plain syntax noise, refused by the
    // parser the way any expression followed by `{` is.
    expectError(
      "fn main() -> i32 { let a = [i32; 2] { 0: 1, 1: 2 }; a[0] }",
      "expected ';' after let statement",
    );
  });
});

describe("fixed arrays: the multi-value return ABI", () => {
  it("a fixed array is a legal return: the call collects the elements, order pinned", async () => {
    // The checksum is order- and width-sensitive: a collect that swapped the
    // flattened members (an i64 into an i32 slot) fails validation outright,
    // and a same-width swap changes the answer.
    const src = `
      fn pair(x: i32, y: i64) -> [i64; 2] { [x as i64, y] }
      fn main() -> i32 {
        let a = pair(3, 40);
        (a[0] * 100 + a[1]) as i32
      }
    `;
    const { ret, liveObjects } = await run(src);
    // (3, 40): 3*100 + 40 = 340; a swapped collect reads 40 into a[0].
    assert.equal(ret, 340);
    assert.equal(liveObjects, 0);
  });

  it("a returned fixed array keeps the zero-allocation law", async () => {
    const src = `
      value struct P { x: i32, y: i32 }
      fn row() -> [P; 2] { [P { x: 1, y: 2 }, P { x: 3, y: 4 }] }
      fn main() -> i32 {
        let r = row();
        let mut t = 0;
        for p in r { t = t * 10 + p.x + p.y; }
        t
      }
    `;
    const compiled = compile(src, { path: "test-fixarr-return.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.ir !== undefined);
    let n = 0;
    const walk = (instrs: { k: string }[]): void => {
      for (const ins of instrs) {
        if (ins.k === "allocStruct" || ins.k === "allocEnum" || ins.k === "allocClosure") n++;
        if (ins.k === "call" && (ins as { func?: string }).func === "rho_alloc") n++;
        for (const key of ["then", "else", "body", "condInstrs"] as const) {
          const sub = (ins as unknown as Record<string, { k: string }[] | undefined>)[key];
          if (sub !== undefined) walk(sub);
        }
        if (ins.k === "blockScope") walk((ins as unknown as { body: { k: string }[] }).body);
      }
    };
    for (const f of compiled.ir.funcs) {
      if (f.extern !== undefined) continue;
      walk(f.body);
    }
    assert.equal(n, 0, "a fixed array never allocates, a return included");
    const { ret, liveObjects } = await run(src);
    // (1+2), then (3+4): 0*10+3 = 3 -> 3*10+7 = 37.
    assert.equal(ret, 37);
    assert.equal(liveObjects, 0);
  });
});
