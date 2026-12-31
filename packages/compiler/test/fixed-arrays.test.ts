import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, formatResult } from "../src/index.js";
import { TRAP_KIND_INDEX_OOB, TRAP_RECORD_ADDR, type IrModule } from "../src/ir.js";

function errorsOf(source: string): { code: string; message: string }[] {
  return check(source)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

function expectE0215(source: string, fragment: string): void {
  const errs = errorsOf(source);
  const hit = errs.find((e) => e.code === "E0220" && e.message.includes(fragment));
  assert.ok(
    hit !== undefined,
    `expected an E0220 naming '${fragment}', got: ${JSON.stringify(errs)}`,
  );
}

function expectE0216(source: string, fragment: string): void {
  const errs = errorsOf(source);
  const hit = errs.find((e) => e.code === "E0221" && e.message.includes(fragment));
  assert.ok(
    hit !== undefined,
    `expected an E0221 naming '${fragment}', got: ${JSON.stringify(errs)}`,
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
    // The inline-array law lets an Array slot hold the group,
    // so the heap-struct-only refusal is gone and the conversion runs —
    // fixarr_toArray copies member-wise into the inline layout.
    const src =
      "value struct P { x: i32 }\nfn main() -> i32 {\n  let a: [P; 2] = [P { x: 1 }, P { x: 2 }];\n  let h = a.toArray();\n  h.len() as i32 * 10 + h.get(1).x\n}";
    const { ret } = await run(src);
    assert.equal(ret, 22);
  });
});

describe("fixed arrays: the E0221 index law", () => {
  it("refuses an out-of-range literal index on a read", () => {
    expectE0216(
      "fn main() -> i32 { let a: [i32; 3] = [1, 2, 3]; a[3] }",
      "out of range for '[i32; 3]'",
    );
  });

  it("refuses an out-of-range literal index on a write", () => {
    expectE0216(
      "fn main() -> i32 { let mut a: [i32; 2] = [1, 2]; a[2] = 3; a[0] }",
      "out of range for '[i32; 2]'",
    );
  });

  it("a non-literal index compiles: the runtime dispatch, the trap its fallback", async () => {
    // The runtime index law: a computed index on a group receiver dispatches
    // member-wise (one index switch, the OOB trap its fallback) — in range
    // it reads the element, out of range (negative included: the dispatch
    // reads the index unsigned) it traps with the index-ob record.
    const src = `
      fn pick(n: i32) -> i32 {
        let a: [i32; 3] = [10, 20, 30];
        a[n]
      }
      fn main() -> i32 { pick(1) + pick(0) * 100 }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 20 + 1000);
    await assert.rejects(
      () => run(`fn main() -> i32 { let a: [i32; 3] = [1, 2, 3]; let i = 5; a[i] }`),
      (err: unknown) => err instanceof WebAssembly.RuntimeError,
    );
    // A negative computed index wraps huge under the unsigned dispatch and
    // takes the same trap.
    await assert.rejects(
      () => run(`fn main() -> i32 { let a: [i32; 2] = [1, 2]; a[0 - 1] }`),
      (err: unknown) => err instanceof WebAssembly.RuntimeError,
    );
    // A negative LITERAL is still the compile-time law: the compiler knows
    // the answer before anything runs.
    expectE0216(
      "fn main() -> i32 { let a: [i32; 2] = [1, 2]; a[-1] }",
      "fixed-array index -1 is out of range",
    );
  });

  it("a non-literal index on a write takes the same dispatch, out of range traps", async () => {
    const { ret } = await run(`
      fn main() -> i32 {
        let mut a: [i32; 4] = [1, 2, 3, 4];
        let i = 2;
        a[i] = 30;
        a[i] * 10 + a[0]
      }
    `);
    assert.equal(ret, 301);
  });

  it("a long local group refuses the runtime index, naming the workarounds", () => {
    // Past the dispatch budget a group of locals has no address to compute
    // and no compact dispatch: the refusal names the by-index for, the
    // heap-object route and toArray().
    expectE0216(
      "fn main() -> i32 { let a: [f64; 100] = [0.0; 100]; let i = 3; a[i] as i32 }",
      "needs a receiver the compiler can address",
    );
    expectE0216(
      "fn main() -> i32 { let mut a: [f64; 100] = [0.0; 100]; let i = 3; a[i] = 1.0; 0 }",
      "needs a receiver the compiler can address",
    );
  });
});

describe("fixed arrays: the E0220 refusal set", () => {
  it("a closure capture moves the group into the env (the capture law's lift)", async () => {
    // The capture-span law: a fixed array is an anonymous value struct
    // whose member words pack into the env object's capture span, so the
    // old E0220 capture refusal turned into acceptance — the capture moves
    // (the aggregate law), and the original binding is invalidated.
    const { ret, liveObjects } = await run(
      "fn main() -> i32 {\n  let a: [i32; 2] = [7, 9];\n  let c = fn() -> i32 { a[0] * 10 + a[1] };\n  let v = c();\n  v\n}",
    );
    assert.equal(ret, 79);
    assert.equal(liveObjects, 0);
    const errs = errorsOf(
      "fn main() -> i32 {\n  let a: [i32; 2] = [1, 2];\n  let c = fn() -> i32 { a[0] };\n  if a[0] == 1 { return 1; }\n  return c()\n}",
    );
    assert.ok(
      errs.some((e) => e.code === "E0230" && e.message.includes("moved into a closure")),
      `the capture moves: a later use is the moved error, got: ${JSON.stringify(errs)}`,
    );
  });

  it("refuses dyn boxing of a composite carrying a fixed array", () => {
    // The printed '[T; N]' spelling reaches no impl header, so a fixed array
    // implements no trait directly; the boxable route is a composite whose
    // field carries one — the same E0220, naming the outer carrier.
    expectE0215(
      "trait T { fn m(self) -> i32 }\nvalue struct Wrap[T] { v: T }\nimpl T for Wrap[T] { fn m(self) -> i32 { self.v[0] } }\nfn take(v: dyn T) -> i32 { v.m() }\nfn main() -> i32 { let w = Wrap[[i32; 2]] { v: [9, 9] }; take(w) }",
      "cannot box 'Wrap[[i32; 2]]' into a trait object",
    );
  });

  it("an Array of fixed arrays rides the inline-array law; tables keep the refusal", () => {
    // The inline-array law: an Array slot holds the group, so
    // Array[[i32; 2]] is a legal inline layout — the collection refusal
    // stays on the table sides, which deep-copy keys and refuse group
    // values (the E0220 law's remaining home).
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
    expectE0215(
      "fn main() -> i32 { let w: Weak[[i32; 2]] = weak(nil); if w.isNil() { 1 } else { 0 } }",
      "Weak[[i32; 2]] is refused",
    );
  });

  it("the default wire refuses the boundaries naming the flat cure; the flat wire carries it", async () => {
    // The default (pointer) wire keeps the refusal, its wording naming the
    // `[abi] canonical = "flat"` cure; the flat build carries the fixed
    // array both directions — the two member words ARE the flat expansion.
    expectE0215(
      "pub fn exported(a: [i32; 2]) -> i32 { a[0] }\nfn main() -> i32 { 0 }",
      "exported functions cannot take or return '[i32; 2]'",
    );
    const flat = compile(
      "pub fn exported(a: [i32; 2]) -> i32 { a[0] * 10 + a[1] }\nfn main() -> i32 { 0 }",
      { build: { canonical: "flat" } },
    );
    assert.equal(flat.ok, true, JSON.stringify(flat.diagnostics));
    const flatExtern = compile(
      'extern "env" fn host(a: [i32; 2]) -> i32;\nfn main() -> i32 { 0 }',
      { build: { canonical: "flat" } },
    );
    assert.equal(flatExtern.ok, true, JSON.stringify(flatExtern.diagnostics));
    const instance = await instantiateRho(flat.wasm!.slice(), () => {});
    const exported = instance.exports["exported"] as (a: number, b: number) => number;
    assert.equal(exported(3, 4), 34);
  });

  it("refuses [T; 0] — an inline group with no element to copy", () => {
    expectE0215(
      "fn main() -> i32 { let a: [i32; 0] = []; a.len() as i32 }",
      "'[T; 0]' is refused",
    );
  });

  it("refuses heap-typed elements, naming Array[T]", () => {
    expectE0215(
      'fn main() -> i32 { let a: [string; 2] = ["x", "y"]; a[0].len() as i32 }',
      "element type must be non-heap",
    );
    expectE0215(
      "fn main() -> i32 { let a: [Array[i32]; 1] = [Array.new()]; a[0].len() as i32 }",
      "element type must be non-heap",
    );
  });

  it("carries V128 elements inline; a slice element still refuses", () => {
    // The layout widening: a vector element rides the anonymous value
    // struct's member list (one 16-byte member per element).
    const ok = compile(
      "fn main() -> i32 { let a: [V128; 2] = [(0.0f32).f32x4Splat(), (1.0f32).f32x4Splat()]; return if a[1].f32x4ExtractLane(0) == 1.0 { 1 } else { 0 }; }",
    );
    assert.equal(ok.ok, true, ok.diagnostics.map((d) => `${d.code} ${d.message}`).join("; "));
    // The view's own law fires first (E0222, the slice voice) — the
    // element cannot ride the slot it would outlive.
    expectError(
      "fn main() -> i32 { let owner: Array[i32] = Array.new(); let a: [Slice[i32]; 1] = [owner[0..1]]; 0 }",
      "fixed arrays cannot hold",
    );
    const errs = errorsOf("fn main() -> i32 { let owner: Array[i32] = Array.new(); let a: [Slice[i32]; 1] = [owner[0..1]]; 0 }");
    assert.ok(errs.some((e) => e.code === "E0222"), JSON.stringify(errs));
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

  it("reports a missing length with the const-argument voice", () => {
    // The const-generics landing grew the length grammar: a bare name is a
    // constant-expression length (`[f64; N]` over a const parameter or a
    // const item), so `[i32; x]` now folds `x` — and an unknown name
    // refuses there, naming the shapes the length reads.
    expectError(
      "fn main() -> i32 { let a: [i32; x] = [1]; a[0] }",
      "names no constant in scope",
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

// The runtime-index law's trap record: the same fixed 24-byte record every
// checked access reports through `__rho_trap` (the layout ir.ts documents),
// read straight out of linear memory after the (expected) trap.
async function trapRecordOf(source: string): Promise<{ kind: number; index: number; length: number; offset: number }> {
  const compiled = compile(source, { path: "test-fixarr-trap.rho" });
  assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
  const instance = await instantiateRho(compiled.wasm!.slice(), () => {});
  try {
    (instance.exports["main"] as () => unknown)();
  } catch {
    // The trap is the point.
  }
  const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
  return {
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
    offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
  };
}

/** One loop body copy of `for v in a` over the array binding, in the IR. */
function loopBodyCopies(ir: IrModule, name: string): number {
  const fn = ir.funcs.find((f) => f.name === name);
  assert.ok(fn !== undefined, `function ${name} missing`);
  let copies = 0;
  const walk = (instrs: { k: string }[]): void => {
    for (const ins of instrs) {
      if (ins.k === "while") copies += 1;
      for (const key of ["then", "else", "body", "condInstrs"] as const) {
        const sub = (ins as unknown as Record<string, { k: string }[] | undefined>)[key];
        if (sub !== undefined) walk(sub);
      }
    }
  };
  walk(fn.body);
  return copies;
}

describe("fixed arrays: the runtime index", () => {
  it("dispatches a computed read member-wise, in range and out", async () => {
    const src = `
      fn pick(n: i32) -> i32 {
        let a: [i32; 5] = [10, 20, 30, 40, 50];
        a[n]
      }
      fn main() -> i32 { pick(0) + pick(4) * 100 }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 10 + 5000);
    assert.equal(liveObjects, 0, "the dispatch never allocates");
    // The trap record: index 3 is in range, index 5 reports (5, 5) — the
    // record's index word carries the failing index, the length the static N.
    const rec = await trapRecordOf("fn main() -> i32 { let a: [i32; 5] = [1, 1, 1, 1, 1]; let i = 5; a[i] }");
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 5);
    assert.equal(rec.length, 5);
    assert.ok(rec.offset > 0, "the indexing site's offset is recorded");
    // A negative computed index wraps huge under the unsigned dispatch.
    const neg = await trapRecordOf("fn main() -> i32 { let a: [i32; 4] = [1, 1, 1, 1]; a[0 - 1] }");
    assert.equal(neg.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(neg.length, 4);
  });

  it("writes a computed index in place: the binding's own members move", async () => {
    const src = `
      fn main() -> i32 {
        let mut a: [i32; 4] = [1, 2, 3, 4];
        let i = 1;
        a[i] = 20;
        a[i] += 5;
        a[i] * 1000 + a[0] * 100 + a[2] * 10 + a[3]
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 25134);
    assert.equal(liveObjects, 0);
  });

  it("writes through a value-struct field chain: the dispatch stores the field's members", async () => {
    // The field-chain law (`g.rows[i] = v` where `g` is a value struct whose
    // field `rows` is a fixed array): case k of the write dispatch stores
    // the FIELD's element k — the receiver binding's member base plus the
    // dispatched array's own element span. The bug this pins: the spans
    // were looked up in the receiver binding's own struct def (whose fields
    // are `tag` and `rows`, none named "0"), every case body stayed empty,
    // and the write dropped silently — the dispatch ran, nothing trapped,
    // and the target kept its old value. The direct binding's twin (the
    // array itself is the binding) rode the same lowering with both defs
    // identical, so only the chain ever dropped.
    const src = `
      value struct Grid { tag: i32, rows: [f32; 16] }
      fn main() -> i32 {
        let mut g = Grid { tag: 7, rows: [1.5; 16] };
        let mut i = 0;
        while i < 16 {
          g.rows[i] = 9.0;
          i += 1;
        }
        println("\${g.rows[0]} \${g.rows[8]} \${g.rows[15]} \${g.tag}");
        let mut rows: [f32; 16] = [1.5; 16];
        let mut j = 0;
        while j < 16 {
          rows[j] = 9.0;
          j += 1;
        }
        println("\${rows[0]} \${rows[8]} \${rows[15]}");
        0
      }
    `;
    const { stdout, liveObjects } = await run(src);
    // The chain's writes LAND (the printed value changes) and the binding's
    // other members keep theirs; the direct twin answers the same bytes.
    assert.equal(stdout, "9.0 9.0 9.0 7\n9.0 9.0 9.0\n");
    assert.equal(liveObjects, 0);
  });

  it("field-chain writes land at the computed index: first, last, and a read-after-write chain", async () => {
    // Every dispatchable index stores its own element: 0, a computed mid,
    // the last — and the read in the value's own expression sees the value
    // an earlier write in the same statement sequence stored.
    const src = `
      value struct Grid { tag: i32, rows: [f32; 16] }
      fn main() -> i32 {
        let mut g = Grid { tag: 3, rows: [0.0; 16] };
        let first = 5 * 0;
        let mid = 5 * 2 + 1;
        let last = 3 * 5;
        g.rows[first] = 0.5;
        g.rows[mid] = 4.25;
        g.rows[last] = 8.75;
        g.rows[2] = g.rows[mid] + 1.0;
        println("\${g.rows[0]} \${g.rows[2]} \${g.rows[mid]} \${g.rows[15]} \${g.tag}");
        0
      }
    `;
    const { stdout, liveObjects } = await run(src);
    assert.equal(stdout, "0.5 5.25 4.25 8.75 3\n");
    assert.equal(liveObjects, 0);
  });

  it("a field-chain write keeps the OOB trap: the dispatch's fallback fires", async () => {
    // The empty-case bug could never hide the bounds law (the fallback is
    // the trap whatever the cases hold) — pin it stays: the out-of-range
    // and the negative computed index both trap with the field's length,
    // exactly like the direct binding's write.
    const rec = await trapRecordOf(`
      value struct Grid { tag: i32, rows: [i32; 4] }
      fn main() -> i32 {
        let mut g = Grid { tag: 0, rows: [1, 2, 3, 4] };
        let i = 4;
        g.rows[i] = 9;
        0
      }
    `);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 4);
    assert.equal(rec.length, 4);
    const neg = await trapRecordOf(`
      value struct Grid { tag: i32, rows: [i32; 4] }
      fn main() -> i32 {
        let mut g = Grid { tag: 0, rows: [1, 2, 3, 4] };
        g.rows[0 - 1] = 9;
        0
      }
    `);
    assert.equal(neg.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(neg.length, 4);
  });

  it("compound writes through the field chain read, apply, and store back", async () => {
    // `g.rows[i] += v`: the same dispatch, each case self-contained — read
    // the element, apply, write back. The empty-case bug dropped the store
    // half of every case; the pin holds the full read-modify-write.
    const src = `
      value struct Grid { tag: i32, rows: [f32; 16] }
      fn main() -> i32 {
        let mut g = Grid { tag: 7, rows: [1.0; 16] };
        let mut i = 0;
        while i < 16 {
          g.rows[i] += 2.5;
          i += 1;
        }
        println("\${g.rows[0]} \${g.rows[8]} \${g.rows[15]} \${g.tag}");
        0
      }
    `;
    const { stdout, liveObjects } = await run(src);
    assert.equal(stdout, "3.5 3.5 3.5 7\n");
    assert.equal(liveObjects, 0);
  });

  it("a value-struct chain with struct elements writes through the member step and the whole element", async () => {
    // The chain's static steps fold into the member delta WITHIN the
    // dispatched array's element span: `n.pairs[j].b` is member
    // `start + 2*j + 1`, `.a` is `start + 2*j`. The whole-element write
    // (`n.pairs[j] = pair`) extracts the value's members member-wise into
    // the same slots. Neighbors (`lo`, `hi`) and the other element's member
    // keep their values.
    const src = `
      value struct Pair { a: i32, b: f32 }
      value struct Net { lo: i32, pairs: [Pair; 4], hi: i32 }
      fn main() -> i32 {
        let mut n = Net { lo: 1, pairs: [Pair { a: 0, b: 0.5 }; 4], hi: 2 };
        let mut j = 0;
        while j < 4 {
          n.pairs[j].b = n.pairs[j].b * 4.0;
          n.pairs[j].a = j * 10;
          j += 1;
        }
        n.pairs[1] = Pair { a: 99, b: 7.5 };
        println("\${n.pairs[0].b} \${n.pairs[3].b} \${n.pairs[3].a} \${n.pairs[1].a} \${n.pairs[1].b} \${n.lo} \${n.hi}");
        0
      }
    `;
    const { stdout, liveObjects } = await run(src);
    assert.equal(stdout, "2.0 2.0 30 99 7.5 1 2\n");
    assert.equal(liveObjects, 0);
  });

  it("an overloaded compound writes the whole element through the chain", async () => {
    // The whole-element compound (`s.vecs[i] += v` over an Add impl): each
    // case reads the element into its own group temp, calls the impl, and
    // scatters the result's members back into the chain's slots — the same
    // member addressing the plain write spells. The empty-case bug dropped
    // the scatter half; the pin holds the impl call's effect on the field.
    const src = `
      value struct Vec2 { x: i32, y: i32 }
      impl Add for Vec2 {
        fn add(self, other: Vec2) -> Vec2 {
          Vec2 { x: self.x + other.x, y: self.y + other.y }
        }
      }
      value struct Sheet { id: i32, vecs: [Vec2; 3] }
      fn main() -> i32 {
        let mut s = Sheet { id: 4, vecs: [Vec2 { x: 1, y: 2 }; 3] };
        let mut i = 0;
        while i < 3 {
          s.vecs[i] += Vec2 { x: 10, y: 20 };
          i += 1;
        }
        println("\${s.vecs[0].x} \${s.vecs[0].y} \${s.vecs[2].x} \${s.vecs[2].y} \${s.id}");
        0
      }
    `;
    const { stdout, liveObjects } = await run(src);
    assert.equal(stdout, "11 22 11 22 4\n");
    assert.equal(liveObjects, 0);
  });

  it("addresses a heap struct's field by arithmetic at any length", async () => {
    // The memory path: one bounds compare inside the helper, the element
    // addressed at (object + field offset + idx * stride) — 40 elements
    // written and read back through a computed index, zero elements copied.
    const src = `
      struct Kernel { taps: [f64; 40], order: i32 }
      fn main() -> i32 {
        let mut k = Kernel { taps: [0.0; 40], order: 6 };
        let mut i = 0;
        while i < 40 {
          k.taps[i] = (i * i) as f64;
          i += 1;
        }
        (k.taps[7] + k.taps[1]) as i32 + k.order
      }
    `;
    const compiled = compile(src, { path: "test-fixarr-mem.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.ir !== undefined);
    // The writes and reads ride the helper family; the only allocation is
    // the Kernel object itself.
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 50 + 6);
    assert.equal(liveObjects, 0);
    // An out-of-range index through the field traps with the field's length.
    const rec = await trapRecordOf(`
      struct Kernel { taps: [f64; 40], order: i32 }
      fn main() -> i32 {
        let k = Kernel { taps: [0.0; 40], order: 0 };
        let i = 40;
        k.taps[i] as i32
      }
    `);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 40);
    assert.equal(rec.length, 40);
  });

  it("walks a nested runtime index: the flat fold and the composed read", async () => {
    // The WRITE folds the literal row step into a flat index the helper
    // checks against n_outer * n_inner (exact: the outer stride is exactly
    // n_inner inner strides); the READ composes — the outer dispatch (or
    // helper) yields the row, the inner step reads it.
    const src = `
      struct Grid { rows: [[i32; 2]; 30], tag: i32 }
      fn main() -> i32 {
        let mut g = Grid { rows: [[0; 2]; 30], tag: 1 };
        let mut i = 0;
        while i < 30 {
          g.rows[i][0] = i;
          g.rows[i][1] = i * 2;
          i += 1;
        }
        let r = 10;
        g.rows[r][0] * 100 + g.rows[r][1] * 2 + g.tag
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 1000 + 40 + 1);
    assert.equal(liveObjects, 0);
    // The composed read's OUTER step checks first: row 30 (out of range)
    // traps with the field's own length, before the inner step runs.
    const rec = await trapRecordOf(`
      struct Grid { rows: [[i32; 2]; 30], tag: i32 }
      fn main() -> i32 {
        let g = Grid { rows: [[0; 2]; 30], tag: 0 };
        let i = 30;
        g.rows[i][0]
      }
    `);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 30);
    assert.equal(rec.length, 30);
  });

  it("a member step above the runtime index addresses the element's own member", async () => {
    const src = `
      value struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let mut pts: [P; 3] = [P { x: 1, y: 2 }, P { x: 3, y: 4 }, P { x: 5, y: 6 }];
        let i = 2;
        pts[i].x = 50;
        pts[i].y += 10;
        pts[i].x * 100 + pts[i].y
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 5016);
    assert.equal(liveObjects, 0);
    // The same shape through a heap object's field, any length.
    const src2 = `
      value struct P { x: i32, y: i32 }
      struct Row { pts: [P; 40], tag: i32 }
      fn main() -> i32 {
        let mut row = Row { pts: [P { x: 0, y: 0 }; 40], tag: 2 };
        let i = 7;
        row.pts[i].x = 70;
        row.pts[i].y = row.pts[i].x + 1;
        row.pts[i].y * 100 + row.tag
      }
    `;
    const { ret: ret2 } = await run(src2);
    assert.equal(ret2, 7102);
  });

  it("[f64; 4096] sums in one loop body: the by-index for never unrolls here", async () => {
    // The for over a fixed array lowers as the real 0..N loop — one body —
    // and the unroll pass's flat-body gate refuses the dispatch-based reads,
    // so the budget never expands it. Past the dispatch budget the loop
    // snapshots the array once into a heap buffer and reads by address.
    const src = `
      fn main() -> i32 {
        let a: [f64; 4096] = [1.5; 4096];
        let mut s = 0.0;
        for v in a { s += v; }
        s as i32
      }
    `;
    const compiled = compile(src, { path: "test-fixarr-for4096.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.ir !== undefined);
    assert.equal(loopBodyCopies(compiled.ir, "main"), 1, "one loop, one body");
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 6144);
    // The snapshot buffer allocates and releases with the loop: the run
    // ends leak-free.
    assert.equal(liveObjects, 0);
  });

  it("a short for stays zero-allocation: the dispatch rides the group temp", async () => {
    // The IR scan pins the zero-alloc law over the by-index loop at
    // dispatchable lengths: no allocStruct, no rho_alloc anywhere.
    const src = `
      fn main() -> i32 {
        let mut a: [i32; 3] = [1, 2, 3];
        let mut t = 0;
        for v in a { t += v; }
        for i, v in a { t += i * 10; }
        a[0] + t
      }
    `;
    const compiled = compile(src, { path: "test-fixarr-for3.rho" });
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
        if (ins.k === "switch") {
          const sw = ins as unknown as { cases: { body: { k: string }[] }[]; fallback: { k: string }[] };
          for (const c of sw.cases) walk(c.body);
          walk(sw.fallback);
        }
        if (ins.k === "blockScope") walk((ins as unknown as { body: { k: string }[] }).body);
      }
    };
    for (const f of compiled.ir.funcs) {
      if (f.extern !== undefined) continue;
      walk(f.body);
    }
    assert.equal(n, 0, "a dispatchable fixed-array loop never allocates");
    const { ret } = await run(src);
    assert.equal(ret, 1 + 6 + 30);
  });

  it("a struct holding a fixed array prints, and the array prints alone", async () => {
    const src = `
      struct P { vals: [i32; 3], tag: i32 }
      fn main() -> i32 {
        let a: [i32; 3] = [1, 2, 3];
        println(a);
        let p = P { vals: [4, 5, 6], tag: 7 };
        println(p);
        0
      }
    `;
    const { stdout, ret, liveObjects } = await run(src);
    assert.equal(stdout, "[1, 2, 3]\nP { vals: [4, 5, 6], tag: 7 }\n");
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
    // The printer's own surface: `.show()` answers the same string, composites
    // render through their own printers, and a long array prints through the
    // snapshot read.
    const src2 = `
      value struct V { x: i32 }
      struct L { vals: [i32; 40], v: V }
      fn main() -> i32 {
        let v: [V; 2] = [V { x: 1 }, V { x: 2 }];
        println(v);
        let n: [[i32; 2]; 2] = [[1, 2], [3, 4]];
        println(n);
        let mut l = L { vals: [0; 40], v: V { x: 9 } };
        let mut i = 0;
        while i < 40 { l.vals[i] = i + 1; i += 1; }
        let s = l.vals.show();
        println(s.len() as i32);
        println(l);
        l.v.x
      }
    `;
    const { stdout: stdout2, ret: ret2 } = await run(src2);
    assert.ok(stdout2.startsWith("[V { x: 1 }, V { x: 2 }]\n[[1, 2], [3, 4]]\n"), stdout2);
    assert.ok(stdout2.includes("[1, 2, 3, 4, 5,"), stdout2);
    assert.equal(ret2, 9);
  });

  it("break and labeled jumps ride the real loop's machinery", async () => {
    // The by-index for is a real while now: a plain break branches, a
    // labeled break out of the fixed-array loop ends the enclosing while —
    // the same answers the unrolled copies gave, one body instead of N.
    const src = `
      fn main() -> i32 {
        let a: [i32; 5] = [5, 1, 3, 7, 9];
        let mut t = 0;
        for v in a {
          if v == 3 { break; }
          if v == 1 { continue; }
          t = t * 10 + v;
        }
        let b: [i32; 3] = [1, 2, 3];
        outer: while t < 100000 {
          for v in b {
            t += v * 1000;
            if t > 4000 { break outer; }
          }
        }
        t
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 5 + 1000 + 2000 + 3000);
  });
});
