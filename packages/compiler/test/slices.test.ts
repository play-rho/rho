import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, formatResult, TRAP_RECORD_ADDR } from "../src/index.js";
import { flattenWasmParams } from "../src/types.js";
import type { IrModule } from "../src/ir.js";

function errorsOf(source: string): { code: string; message: string }[] {
  return check(source)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

function expectE0216(source: string, fragment: string): void {
  const errs = errorsOf(source);
  const hit = errs.find((e) => e.code === "E0216" && e.message.includes(fragment));
  assert.ok(
    hit !== undefined,
    `expected an E0216 naming '${fragment}', got: ${JSON.stringify(errs)}`,
  );
}

function expectError(source: string, code: string, fragment: string): void {
  const errs = errorsOf(source);
  const hit = errs.find((e) => e.code === code && e.message.includes(fragment));
  assert.ok(
    hit !== undefined,
    `expected a ${code} naming '${fragment}', got: ${JSON.stringify(errs)}`,
  );
}

/** Compile with a display path and run main through the text host. */
async function run(source: string, path = "test-slices.rho"): Promise<{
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
  const ret = (instance.exports["main"] as () => unknown)();
  const liveObjects = (instance.exports["__rho_live_objects"] as () => number)();
  return { stdout, ret, liveObjects };
}

function heapAllocations(ir: IrModule): number {
  let allocs = 0;
  for (const f of ir.funcs) {
    if (f.extern !== undefined) continue;
    for (const ins of f.body) {
      if (ins.k === "call" && ins.func === "rho_alloc") allocs++;
      if (ins.k === "allocStruct" || ins.k === "allocEnum") allocs++;
    }
  }
  return allocs;
}

describe("slices: the borrowing view surface", () => {
  it("a slice view reads and writes live memory at zero allocation", async () => {
    const src = `
      fn sum(v: Slice[i32]) -> i32 {
        let mut total = 0;
        for x in v { total += x; }
        return total;
      }
      fn main() -> i32 {
        let xs: Array[i32] = Array.new();
        xs.push(3); xs.push(1); xs.push(4); xs.push(1);
        let ys = xs;
        let s = xs[0..xs.len()];
        head_into(s);
        ys.push(50);
        let head = s[0..2];
        let tail = s[2..4];
        head[1] = 10;
        let mut t = sum(tail) * 10 + s[1] + s.len();
        for i, v in s { t += i; }
        t
      }
      fn head_into(v: Slice[i32]) -> i32 { v[0] }
    `;
    const compiled = compile(src, { path: "slices.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.ir !== undefined);
    // Zero allocation SITES: the owner array's backing store grows inside
    // the runtime helper (a call, not a site), and the views themselves
    // contribute neither an allocStruct/allocEnum nor a rho_alloc — the
    // probe pins the same law at the run level (live objects end at 0).
    assert.equal(heapAllocations(compiled.ir), 0, "a slice view must never allocate");
    const { ret, liveObjects } = await run(src);
    // tail = [4, 1] -> 5*10 = 50; s[1] = 10 (the write through `head` is
    // visible through the root view: live memory); s.len() = 4 -> 64; the
    // indexed for adds 0+1+2+3 = 6 -> 70.
    assert.equal(ret, 70);
    assert.equal(liveObjects, 0);
  });

  it("compound element assign through a view: root, re-slice, heap and byte carriers", async () => {
    const src = `
      fn main() -> i32 {
        let xs: Array[i32] = [10, 20, 30, 40];
        let s = xs[0..4];
        s[0] += 100;
        s[1] -= 3;
        s[2] *= 2;
        let t = s[1..4];
        t[0] -= 1;
        t[2] /= 2;
        // The owner sees every write (the alias law), the re-slice's
        // slots included: 110 + 16 + 60 + 20.
        let acc = s[0] + s[1] + s[2] + s[3];
        // A heap-element compound: the read hands a fresh owning
        // reference to the concat, the write releases the slot's old
        // string (the read must not double-count it).
        let ws: Array[string] = ["ab", "cd"];
        let w = ws[0..2];
        w[1] += "xy";
        // A byte view compounds through the bytes helpers, mask applied.
        let bs: Array[byte] = [200, 5];
        let b = bs[0..2];
        b[0] += 10;
        b[1] *= 3;
        acc + w[1].len() as i32 + b[0] as i32 + b[1] as i32
      }
    `;
    const compiled = compile(src, { path: "slices-compound.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.equal(compiled.rcVerify?.ok, true, JSON.stringify(compiled.rcVerify?.diagnostics));
    const { ret, liveObjects } = await run(src);
    // 206 from the i32 views; the string compound lengthens "cd" -> "cdxy"
    // (4); the byte compounds mask: 200 + 10 = 210, 5 * 3 = 15.
    assert.equal(ret, 206 + 4 + 210 + 15);
    assert.equal(liveObjects, 0);
  });

  it("compound assign inside a loop over a slice stays RC-balanced", async () => {
    const src = `
      fn bump(v: Slice[i32], by: i32) -> i32 {
        let mut i = 0;
        while i < v.len() {
          v[i] += by;
          i += 1;
        }
        let mut total = 0;
        for x in v { total += x; }
        total
      }
      fn main() -> i32 {
        let xs: Array[i32] = Array.new();
        let mut k = 0;
        while k < 5 { xs.push(k); k += 1; }
        let s = xs[0..5];
        let mut acc = 0;
        for j in 0..s.len() {
          s[j] += j;
          acc += s[j];
        }
        let t = s[1..4];
        let mut m = 0;
        while m < t.len() {
          t[m] *= 2;
          m += 1;
        }
        bump(t, 3) + acc
      }
    `;
    // xs = [0,1,2,3,4]; s[j] += j makes [0,2,4,6,8] with acc = 20; the
    // re-slice t = [2,4,6] doubles in a while loop to [4,8,12]; bump adds
    // 3 per element through the parameter view -> 33. 33 + 20 = 53.
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 53);
    assert.equal(liveObjects, 0);
  });

  it("an empty range is legal and yields the empty slice", async () => {
    const src = `
      fn main() -> i32 {
        let xs: Array[i32] = Array.new();
        xs.push(1);
        let s = xs[1..1];
        let e = s[0..0];
        s.len() * 100 + e.len()
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("a Bytes slice is Slice[byte]: elements are bytes over either carrier", async () => {
    const src = `
      fn sumBytes(v: Slice[byte]) -> i32 {
        let mut total = 0;
        for b in v { total += b as i32; }
        return total;
      }
      fn main() -> i32 {
        let buf = Bytes.new();
        buf.push(202); buf.push(101); buf.push(51);
        let alias = buf;
        let view = buf[0..3];
        let mut t = sumBytes(view) * 10 + view[1] as i32;
        view[2] = 255;
        t += view[2] as i32 - alias.get(2);
        let arr: Array[byte] = Array.new();
        arr.push(200); arr.push(201);
        let fromArray = arr[0..2];
        t += fromArray[0] as i32 + fromArray[1] as i32 + fromArray.len();
        t
      }
    `;
    const { ret, liveObjects } = await run(src);
    // sum = 354 -> 3540 + 101 = 3641; the write stores 255's low 8 bits, the
    // read sees the same byte buf holds -> +0; fromArray adds 200+201+2.
    assert.equal(ret, 4044);
    assert.equal(liveObjects, 0);
  });

  it("heap element reads hand back fresh owning references", async () => {
    const src = `
      fn totalLength(v: Slice[string]) -> i32 {
        let mut t = 0;
        for s in v { t += s.len(); }
        return t;
      }
      fn main() -> i32 {
        let xs: Array[string] = Array.new();
        xs.push("alpha"); xs.push("beta"); xs.push("gamma");
        let s = xs[1..3];
        let first = s[0];
        totalLength(s) * 100 + first.len() * 10 + s.len()
      }
    `;
    const { ret, liveObjects } = await run(src);
    // beta + gamma = 9 -> 900; first.len() = 4 -> 40; +2 -> 942.
    assert.equal(ret, 942);
    assert.equal(liveObjects, 0);
  });

  it("growth is transparent to the owner and fixed for the view window", async () => {
    const src = `
      fn main() -> i32 {
        let xs: Array[i32] = Array.new();
        xs.push(1);
        let ys = xs;
        let s = xs[0..1];
        ys.push(200);
        s.len() * 1000 + ys.get(0) * 100 + ys.get(1)
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 1300);
    assert.equal(liveObjects, 0);
  });

  it("getUnchecked/setUnchecked skip the slice's own check and nothing else", async () => {
    const src = `
      fn main() -> i32 {
        let xs: Array[i32] = Array.new();
        xs.push(7); xs.push(8); xs.push(9);
        let alias = xs;
        let s = xs[1..3];
        s.setUnchecked(0, 80);
        let mut t = s.getUnchecked(0) * 10 + s.getUnchecked(1);
        t += alias.get(1) * 100;
        t
      }
    `;
    const { ret, liveObjects } = await run(src);
    // 80*10 + 9 = 809; the write landed in the owner: xs.get(1) = 80 ->
    // 809 + 8000 = 8809.
    assert.equal(ret, 8809);
    assert.equal(liveObjects, 0);
  });

  it("a slice parameter rides the flattened three-i32 ABI", async () => {
    const src = `
      fn middle3(v: Slice[i32]) -> i32 { v[1] }
      fn main() -> i32 {
        let xs: Array[i32] = Array.new();
        xs.push(10); xs.push(20); xs.push(30);
        let s = xs[0..3];
        let a = middle3(s);
        let t = s[1..3];
        let b = middle3(t);
        a * 100 + b * 10 + s.len()
      }
    `;
    const compiled = compile(src, { path: "slices-abi.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.ir !== undefined);
    // The callee's wasm parameters are the view's three words: owner, start,
    // len — one i32 each, in that order (the IR param entry is the group's
    // placeholder; the ABI is the flattened member list, the same order the
    // emitter assigns consecutive slots in).
    const callee = compiled.ir.funcs.find((f) => f.name === "middle3");
    assert.ok(callee !== undefined);
    assert.deepEqual(
      flattenWasmParams(callee.params.map((p) => p.type)),
      ["i32", "i32", "i32"],
    );
    const { ret, liveObjects } = await run(src);
    // 20*100 + 30*10 + 3 = 2303.
    assert.equal(ret, 2303);
    assert.equal(liveObjects, 0);
  });

  it("a slice works inside a generic body, instantiated per use", async () => {
    const src = `
      fn first[T](v: Slice[T]) -> T { v[0] }
      fn main() -> i32 {
        let xs: Array[i32] = Array.new();
        xs.push(41); xs.push(42);
        let s = xs[0..2];
        first(s) * 10 + first(s[1..2])
      }
    `;
    const { ret, liveObjects } = await run(src);
    // first(s) = 41 -> 410; first(s[1..2]) = 42 -> 452.
    assert.equal(ret, 452);
    assert.equal(liveObjects, 0);
  });

  it("a deferred slice binding takes its view inside the owner's scope", async () => {
    const src = `
      fn main() -> i32 {
        let t: Slice[i32];
        let xs: Array[i32] = Array.new();
        xs.push(5); xs.push(6);
        t = xs[0..2];
        t[0] * 10 + t[1]
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 56);
    assert.equal(liveObjects, 0);
  });

  it("the example workload's views allocate nothing beyond the owner arrays", () => {
    // The creation path itself: bounds words, header read, three plain
    // stores — no allocStruct/allocEnum/rho_alloc anywhere in a workload
    // whose only heap objects are the arrays the views borrow.
    const src = `
      fn sum(v: Slice[i32]) -> i32 { v[0] + v[1] }
      fn main() -> i32 {
        let xs: Array[i32] = Array.new();
        xs.push(1); xs.push(2);
        let s = xs[0..2];
        let t = s[0..1];
        sum(s) + sum(t) + s.len()
      }
    `;
    const compiled = compile(src, { path: "slices-noalloc.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.ir !== undefined);
    // One allocation: the array literal's backing heap array. (Array.new()
    // plus two pushes lower to runtime calls; the VIEWS contribute none of
    // the three allocation shapes.)
    const viewsAllocate = (() => {
      for (const f of compiled.ir!.funcs) {
        if (f.extern !== undefined) continue;
        for (const ins of f.body) {
          if (ins.k === "allocStruct" || ins.k === "allocEnum") return true;
        }
      }
      return false;
    })();
    assert.equal(viewsAllocate, false, "a slice view must never allocate an object");
  });
});

describe("slices: the move law", () => {
  it("slicing a binding silences every later use of it", () => {
    const base = "fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  xs.push(1);\n";
    const moved = "  let s = xs[0..1];\n";
    expectError(
      base + moved + "  xs.push(2);\n  return 0;\n}",
      "E0200",
      "moved into a slice view",
    );
    expectError(
      base + moved + "  let t = xs[0..1];\n  return 0;\n}",
      "E0200",
      "moved into a slice view",
    );
    expectError(
      base + moved + "  xs = Array.new();\n  return 0;\n}",
      "E0200",
      "moved into a slice view",
    );
    expectError(
      base + moved + "  return xs.len();\n}",
      "E0200",
      "moved into a slice view",
    );
  });

  it("a fresh view of an outer binding inside a loop refuses; the root-slice idiom compiles", () => {
    expectE0216(
      "fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  let mut n = 0;\n  while n < 3 {\n    let s = xs[0..1];\n    n += s.len();\n  }\n  return n;\n}",
      "declared outside the loop body",
    );
    const src = `
      fn main() -> i32 {
        let xs: Array[i32] = Array.new();
        xs.push(9);
        let root = xs[0..1];
        let mut n = 0;
        while n < 3 {
          let w = root[0..1];
          n += w[0];
        }
        return n;
      }
    `;
    const compiled = compile(src, { path: "slices-idiom.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
  });
});

describe("slices: the outlives law", () => {
  it("a view bound into a shallower scope refuses", () => {
    expectE0216(
      "fn main() -> i32 {\n  let t: Slice[i32];\n  if true {\n    let xs: Array[i32] = Array.new();\n    t = xs[0..1];\n  }\n  return 0;\n}",
      "outlive the region it views",
    );
  });

  it("the law holds through the chain: re-slices carry the root owner's scope", () => {
    // The chain t <- s <- xs: assigning a re-slice of s into an outer t
    // compares against xs's scope, not s's.
    expectE0216(
      "fn main() -> i32 {\n  let t: Slice[i32];\n  if true {\n    let xs: Array[i32] = Array.new();\n    xs.push(1);\n    let s = xs[0..1];\n    t = s[0..1];\n  }\n  return 0;\n}",
      "outlive the region it views",
    );
  });

  it("same-scope and deeper uses pass: lets, arguments, per-iteration re-slices", async () => {
    const src = `
      fn take(v: Slice[i32]) -> i32 { v.len() }
      fn main() -> i32 {
        let xs: Array[i32] = Array.new();
        xs.push(1); xs.push(2);
        let s = xs[0..2];
        let t = s;
        let mut acc = take(s) * 10 + take(t);
        for i in 0..2 {
          let row = s[i..i + 1];
          acc += row[0];
        }
        acc
      }
    `;
    const { ret, liveObjects } = await run(src);
    // 2*10 + 2 = 22; the per-iteration windows add 1 + 2.
    assert.equal(ret, 25);
    assert.equal(liveObjects, 0);
  });
});

describe("slices: the source law", () => {
  it("only a named binding of Array/Bytes/slice can be sliced", () => {
    expectE0216(
      "fn make() -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  a.push(1);\n  return a;\n}\nfn main() -> i32 {\n  let s = make()[0..1];\n  return 0;\n}",
      "a call result dies at the end of the statement",
    );
    expectE0216(
      "struct Box { data: Array[i32] }\nfn main() -> i32 {\n  let b = Box { data: Array.new() };\n  let s = b.data[0..1];\n  return 0;\n}",
      "has no binding of its own",
    );
    expectE0216(
      'fn main() -> i32 {\n  let s = "abcd"[0..2];\n  return 0;\n}',
      "cannot slice a value of type 'string'",
    );
    expectE0216(
      "fn main() -> i32 {\n  let m = Map.new();\n  let s = m[0..1];\n  return 0;\n}",
      "cannot slice a value of type",
    );
  });

  it("captured and boxed sources refuse with the snapshot workaround", () => {
    expectE0216(
      "fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  let f = fn() -> i32 {\n    let s = xs[0..1];\n    return s.len();\n  };\n  return f();\n}",
      "borrow a binding a closure captures",
    );
    expectE0216(
      "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  let f = fn() -> i32 {\n    xs.push(1);\n    return 0;\n  };\n  let s = xs[0..1];\n  return s.len() + f();\n}",
      "lives in a heap cell",
    );
  });
});

describe("slices: the placement refusals (E0216)", () => {
  const sliceSrc = (body: string): string =>
    `fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  xs.push(1);\n  let s = xs[0..1];\n${body}}\n`;

  it("a slice is never a function's return type", () => {
    expectE0216(
      "fn make() -> Slice[i32] {\n  let xs: Array[i32] = Array.new();\n  return xs[0..1];\n}\nfn main() -> i32 { return 0; }",
      "cannot return 'Slice[i32]'",
    );
    expectE0216(
      "fn main() -> i32 {\n  let f = fn() -> Slice[i32] {\n    let xs: Array[i32] = Array.new();\n    return xs[0..1];\n  };\n  return 0;\n}",
      "cannot return 'Slice[i32]'",
    );
  });

  it("a slice never rides a closure capture or a method value", () => {
    expectE0216(
      sliceSrc("  let f = fn() -> i32 {\n    return s.len();\n  };\n  return f();\n"),
      "cannot capture a 'Slice[i32]'",
    );
    expectError(
      sliceSrc("  let m = s.len;\n  return 0;\n"),
      "E0206",
      "method values are not supported",
    );
  });

  it("a slice never rides collections, payloads, weak, dyn, fields or tuples", () => {
    expectE0216(
      sliceSrc("  let holder: Array[Slice[i32]] = Array.new();\n  return 0;\n"),
      "collections cannot hold 'Slice[i32]'",
    );
    expectE0216(
      sliceSrc("  let m: Map[Slice[i32], i32] = Map.new();\n  return 0;\n"),
      "collections cannot hold 'Slice[i32]'",
    );
    expectE0216(
      sliceSrc("  let o: Option[Slice[i32]] = Option::None;\n  return 0;\n"),
      "enum variants cannot carry 'Slice[i32]'",
    );
    expectE0216(
      sliceSrc("  let w: weak[Slice[i32]] = weak(s);\n  return 0;\n"),
      "weak[Slice[i32]] is refused",
    );
    expectE0216(
      "trait Wrap { fn wrap(self) -> i32 }\n" +
        sliceSrc("  let d = s as dyn Wrap;\n  return 0;\n"),
      "cannot box 'Slice[i32]'",
    );
    expectE0216(
      "struct Holder { v: Slice[i32] }\nfn main() -> i32 { return 0; }",
      "struct fields cannot hold 'Slice[i32]'",
    );
    expectE0216(
      "value struct VHolder { v: Slice[i32] }\nfn main() -> i32 { return 0; }",
      "struct fields cannot hold 'Slice[i32]'",
    );
    expectE0216(
      sliceSrc("  let pair = (s, 1);\n  return 0;\n"),
      "struct fields cannot hold 'Slice[i32]'",
    );
    expectE0216(
      "fn main() -> i32 {\n  let t: Slice[Slice[i32]];\n  return 0;\n}",
      "no creator",
    );
    expectE0216(
      sliceSrc("  let built = Slice[i32] { owner: 0, start: 0, len: 0 };\n  return 0;\n"),
      "no literal or constructor",
    );
    expectE0216(
      sliceSrc("  let built = Slice[i32] { };\n  return 0;\n"),
      "no literal or constructor",
    );
    expectE0216(
      "impl Slice[i32] {\n  fn get2(self) -> i32 { return 2; }\n}\nfn main() -> i32 { return 0; }",
      "exposes no user-method surface",
    );
  });

  it("a slice never crosses the export or extern boundary", () => {
    expectE0216(
      "pub fn exported(v: Slice[i32]) -> i32 { return v.len(); }\nfn main() -> i32 { return 0; }",
      "exported functions cannot take or return 'Slice[i32]'",
    );
    expectE0216(
      "pub fn exported() -> Slice[i32] {\n  let xs: Array[i32] = Array.new();\n  return xs[0..1];\n}\nfn main() -> i32 { return 0; }",
      "exported functions cannot take or return 'Slice[i32]'",
    );
    expectE0216(
      "extern host_get(v: Slice[i32]) -> i32;\nfn main() -> i32 { return 0; }",
      "externs cannot take or return 'Slice[i32]'",
    );
  });
});

describe("slices: bounds trap, never clamp", () => {
  async function recordOf(source: string): Promise<{ kind: number; index: number; length: number; offset: number }> {
    const result = compile(source, { path: "trap-slices.rho" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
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

  const ownerSrc = (sliceLine: string): string =>
    `fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  xs.push(1);\n  xs.push(2);\n${sliceLine}  return 0;\n}\n`;

  it("creation past the end traps with (start, source length) and never clamps", async () => {
    const rec = await recordOf(ownerSrc("  let s = xs[0..5];\n"));
    assert.deepEqual(rec, { kind: 1, index: 0, length: 2, offset: rec.offset });
    assert.equal(rec.offset > 0, true, "the site's offset must be the creation's span");
  });

  it("a reversed range traps with the start as the index", async () => {
    const rec = await recordOf(ownerSrc("  let s = xs[2..1];\n"));
    assert.equal(rec.kind, 1);
    assert.equal(rec.index, 2);
    assert.equal(rec.length, 2);
  });

  it("a negative start traps, negative end too", async () => {
    const rec = await recordOf(ownerSrc("  let s = xs[0 - 1..2];\n"));
    assert.equal(rec.kind, 1);
    assert.equal(rec.index, -1);
    const rec2 = await recordOf(ownerSrc("  let s = xs[0..0 - 1];\n"));
    assert.equal(rec2.kind, 1);
    assert.equal(rec2.index, 0);
    assert.equal(rec2.length, 2);
  });

  it("element access out of the view's window traps with the slice's own length", async () => {
    const src = `fn main() -> i32 {
  let xs: Array[i32] = Array.new();
  xs.push(1); xs.push(2); xs.push(3);
  let s = xs[1..3];
  return s[2];
}
`;
    const rec = await recordOf(src);
    assert.equal(rec.kind, 1);
    assert.equal(rec.index, 2);
    // The SLICE's window (2), not the owner's (3): the view's own check.
    assert.equal(rec.length, 2);
  });

  it("a write past the window traps the same way", async () => {
    const src = `fn main() -> i32 {
  let xs: Array[i32] = Array.new();
  xs.push(1); xs.push(2);
  let s = xs[0..2];
  s[2] = 9;
  return 0;
}
`;
    const rec = await recordOf(src);
    assert.equal(rec.kind, 1);
    assert.equal(rec.index, 2);
    assert.equal(rec.length, 2);
  });

  it("a Bytes view traps on its own window", async () => {
    const src = `fn main() -> i32 {
  let b = Bytes.new();
  b.push(7);
  let s = b[0..1];
  return s[3] as i32;
}
`;
    const rec = await recordOf(src);
    assert.equal(rec.kind, 1);
    assert.equal(rec.index, 3);
    assert.equal(rec.length, 1);
  });
});

describe("slices: the grammar spells xs[start..end]", () => {
  it("the open forms are pointed syntax errors, not silent clamps", () => {
    const pre = "fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n";
    expectError(pre + "  let s = xs[..1];\n  return 0;\n}", "E0100", "exactly two bounds");
    expectError(pre + "  let s = xs[0..];\n  return 0;\n}", "E0100", "exactly two bounds");
    expectError(pre + "  let s = xs[..];\n  return 0;\n}", "E0100", "exactly two bounds");
    expectError(pre + "  let s = xs[0..=1];\n  return 0;\n}", "E0100", "exactly two bounds");
  });

  it("the bounds must be i32 integers", () => {
    const pre = "fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n";
    expectError(pre + "  let s = xs[0..1.5];\n  return 0;\n}", "E0200", "Slice end bound");
    expectError(pre + "  let s = xs[\"a\"..1];\n  return 0;\n}", "E0200", "Slice start bound");
  });
});

describe("slices: the formatter prints views back", () => {
  it("slices round-trip and fmt-of-fmt is idempotent", () => {
    const src = `fn main() -> i32 {
  let xs: Array[i32] = Array.new();
  xs.push(1);
  xs.push(2);
  let s = xs[0..2];
  let t = s[1..2];
  let w = t[0..1];
  return s.len() + t.len() + w.len() + (s[0] as i32);
}
`;
    const first = formatResult(src);
    assert.equal(first.unplacedComments, 0);
    assert.equal(first.diagnostics.length, 0);
    const second = formatResult(first.text);
    assert.equal(second.text, first.text, "fmt-of-fmt must be idempotent");
    assert.ok(first.text.includes("xs[0..2]"));
    assert.ok(first.text.includes("s[1..2]"));
  });

  it("a computed bound with operators round-trips without re-parenthesizing", () => {
    const src = `fn main() -> i32 {
  let xs: Array[i32] = Array.new();
  xs.push(1);
  let a = 0;
  let b = 1 + 1;
  let s = xs[a..a + b];
  return s.len();
}
`;
    const first = formatResult(src);
    assert.equal(first.diagnostics.length, 0);
    assert.ok(first.text.includes("xs[a..a + b]"));
  });

  it("a comment inside the brackets leaves the source untouched", () => {
    const src = `fn main() -> i32 {
  let xs: Array[i32] = Array.new();
  xs.push(1);
  // a real comment the printer must keep
  let s = xs[0.. /* interior */ 1];
  return s.len();
}
`;
    const result = formatResult(src);
    assert.ok(
      result.unplacedComments > 0,
      "the interior comment must be reported unplaced",
    );
    assert.equal(result.text, src, "an unplaceable comment leaves the source untouched");
    assert.ok(result.text.includes("/* interior */"));
  });
});
