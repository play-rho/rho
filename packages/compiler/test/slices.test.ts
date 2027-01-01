import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { check, checkProject, compile, instantiateRho, formatResult, TRAP_RECORD_ADDR } from "../src/index.js";
import { flattenWasmParams } from "../src/types.js";
import { diskModuleResolver } from "./disk-module-resolver.js";
import type { IrInstr, IrModule } from "../src/ir.js";

// The toolchain std the FromJson contract probe compiles against (the
// trait lives in std/json; single-file checks never see it). The four
// ups read from dist/test, where this file runs.
const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url)).replace(/[/\\]+$/, "");
const STD_DIR = fileURLToPath(new URL("../../../../packages/std/src/", import.meta.url)).replace(/[/\\]+$/, "");
const resolveImport = diskModuleResolver();

function errorsOf(source: string): { code: string; message: string }[] {
  return check(source)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

function expectE0217(source: string, fragment: string): void {
  const errs = errorsOf(source);
  const hit = errs.find((e) => e.code === "E0222" && e.message.includes(fragment));
  assert.ok(
    hit !== undefined,
    `expected an E0222 naming '${fragment}', got: ${JSON.stringify(errs)}`,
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

/**
 * Pin one refusal exactly: the whole message, the code, and — where the
 * audit flagged span accuracy — the span as a [start, end] pair the caller
 * computes from the fixture (a unique fragment's indexOf, so the offsets
 * stay honest when the fixture moves).
 */
function expectExactDiag(source: string, code: string, message: string, span?: [number, number]): void {
  const diags = check(source).diagnostics.filter((d) => d.severity === "error");
  const hit = diags.find((d) => d.message === message);
  assert.ok(hit !== undefined, `expected '${message}' in: ${JSON.stringify(diags)}`);
  assert.equal(hit.code, code, `wrong code for '${message}'`);
  if (span !== undefined) {
    assert.equal(hit.start, span[0], `wrong span start for '${message}'`);
    assert.equal(hit.end, span[1], `wrong span end for '${message}'`);
  }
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
        let mut xs: Array[i32] = Array.new();
        xs.push(3); xs.push(1); xs.push(4); xs.push(1);
        let mut ys = xs;
        let s = xs[0..xs.len()];
        head_into(s);
        ys.push(50);
        let mut head = s[0..2];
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
        let mut s = xs[0..4];
        s[0] += 100;
        s[1] -= 3;
        s[2] *= 2;
        let mut t = s[1..4];
        t[0] -= 1;
        t[2] /= 2;
        // The owner sees every write (the alias law), the re-slice's
        // slots included: 110 + 16 + 60 + 20.
        let acc = s[0] + s[1] + s[2] + s[3];
        // A heap-element compound: the read hands a fresh owning
        // reference to the concat, the write releases the slot's old
        // string (the read must not double-count it).
        let ws: Array[string] = ["ab", "cd"];
        let mut w = ws[0..2];
        w[1] += "xy";
        // A byte view compounds through the bytes helpers, mask applied.
        let bs: Array[byte] = [200, 5];
        let mut b = bs[0..2];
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
      fn bump(mut v: Slice[i32], by: i32) -> i32 {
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
        let mut xs: Array[i32] = Array.new();
        let mut k = 0;
        while k < 5 { xs.push(k); k += 1; }
        let mut s = xs[0..5];
        let mut acc = 0;
        for j in 0..s.len() {
          s[j] += j;
          acc += s[j];
        }
        let mut t = s[1..4];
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
        let mut xs: Array[i32] = Array.new();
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
        let mut buf = Bytes.new();
        buf.push(202); buf.push(101); buf.push(51);
        let alias = buf;
        let mut view = buf[0..3];
        let mut t = sumBytes(view) * 10 + view[1] as i32;
        view[2] = 255;
        t += view[2] as i32 - alias.get(2);
        let mut arr: Array[byte] = Array.new();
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
        let mut xs: Array[string] = Array.new();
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
        let mut xs: Array[i32] = Array.new();
        xs.push(1);
        let mut ys = xs;
        let s = xs[0..1];
        ys.push(200);
        s.len() * 1000 + ys.get(0) * 100 + ys.get(1)
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 1300);
    assert.equal(liveObjects, 0);
  });

  it("iterating a view stays on the fixed window while the owner grows through an alias", async () => {
    // The loop's trip count reads the view's window — start and length
    // captured at the view's creation — so pushes through an alias land
    // after the window and the iteration never sees them. The owner binding
    // itself stays frozen (the move law above); the alias is its own
    // binding, and its growth is the defined mutation the window law fixes.
    const src = `
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(10);
        xs.push(20);
        let mut ys = xs;
        let s = xs[0..2];
        let mut seen = 0;
        let mut sum = 0;
        for i, v in s {
          sum += v * (i + 1);
          ys.push(v);
          seen += 1;
        }
        sum * 100 + seen * 10 + ys.len()
      }
    `;
    const { ret, liveObjects } = await run(src);
    // sum = 10*1 + 20*2 = 50 over the FIXED window of 2 (the two pushes
    // land past it); ys ends at 4 elements.
    assert.equal(ret, 5024);
    assert.equal(liveObjects, 0);
  });

  it("getUnchecked/setUnchecked skip the slice's own check and nothing else", async () => {
    const src = `
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(7); xs.push(8); xs.push(9);
        let alias = xs;
        let mut s = xs[1..3];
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
        let mut xs: Array[i32] = Array.new();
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
        let mut xs: Array[i32] = Array.new();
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
        let mut t: Slice[i32];
        let mut xs: Array[i32] = Array.new();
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
        let mut xs: Array[i32] = Array.new();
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
  it("slicing a binding silences its mutating and moving uses; reads observe", async () => {
    const base = "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n";
    const moved = "  let s = xs[0..1];\n";
    expectError(
      base + moved + "  xs.push(2);\n  return 0;\n}",
      "E0208",
      "moved into a slice view",
    );
    expectError(
      base + moved + "  let t = xs[0..1];\n  return 0;\n}",
      "E0208",
      "moved into a slice view",
    );
    expectError(
      base + moved + "  xs = Array.new();\n  return 0;\n}",
      "E0208",
      "moved into a slice view",
    );
    expectError(
      base + moved + "  xs.set(0, 7);\n  return 0;\n}",
      "E0208",
      "moved into a slice view",
    );
    expectError(
      base + moved + "  xs[0] = 7;\n  return 0;\n}",
      "E0208",
      "moved into a slice view",
    );
    // The observing reads stay legal: the header and one element, through the
    // binding's own slot — the view extends nothing, the reference moves
    // nothing. The leak check rides the run: the binding still drops exactly
    // once at scope end.
    const { ret, liveObjects } = await run(
      "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1); xs.push(2);\n  let s = xs[0..1];\n  return xs.len() * 10 + xs[1] + s.len();\n}",
    );
    assert.equal(ret, 23);
    assert.equal(liveObjects, 0);
    const { ret: retGet, liveObjects: liveGet } = await run(
      "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1); xs.push(2);\n  let s = xs[0..1];\n  return xs.get(0) + xs.getUnchecked(1) + s.len();\n}",
    );
    assert.equal(retGet, 4);
    assert.equal(liveGet, 0);
  });

  it("a write through an immutable view binding refuses with the mutability law's own voice", async () => {
    // The view is a place whose element writes go through the caller's
    // object, so the write law is the mutability law: the view BINDING must
    // be `let mut` for any element write, compound or plain — the owner's
    // mutability never lends the view one. The refusal names the binding
    // and the fix, exactly as an array's index write does.
    const immutable = "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  let s = xs[0..1];\n";
    expectError(
      immutable + "  s[0] = 7;\n  return 0;\n}",
      "E0217",
      "receiver of an index write must be a mutable place: 's' is immutable",
    );
    expectError(
      immutable + "  s[0] += 7;\n  return 0;\n}",
      "E0217",
      "receiver of an index write must be a mutable place: 's' is immutable",
    );
    expectError(
      immutable + "  s.setUnchecked(0, 7);\n  return 0;\n}",
      "E0217",
      "'setUnchecked' writes through the caller's object",
    );
    // The same write through a `let mut` view binding stays the legal shape
    // (the move law's positive above holds it end to end); the owner may
    // even be an immutable binding — the view's own binding is the one the
    // write reads.
    const { ret, liveObjects } = await run(
      "fn main() -> i32 {\n  let xs: Array[i32] = [10, 20];\n  let mut s = xs[0..2];\n  s[0] = 7;\n  return s[0];\n}",
    );
    assert.equal(ret, 7);
    assert.equal(liveObjects, 0);
  });

  it("a fresh view of an outer binding inside a loop refuses; the root-slice idiom compiles", () => {
    expectE0217(
      "fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  let mut n = 0;\n  while n < 3 {\n    let s = xs[0..1];\n    n += s.len();\n  }\n  return n;\n}",
      "declared outside the loop body",
    );
    const src = `
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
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
    expectE0217(
      "fn main() -> i32 {\n  let mut t: Slice[i32];\n  if true {\n    let xs: Array[i32] = Array.new();\n    t = xs[0..1];\n  }\n  return 0;\n}",
      "outlive the region it views",
    );
  });

  it("the law holds through the chain: re-slices carry the root owner's scope", () => {
    // The chain t <- s <- xs: assigning a re-slice of s into an outer t
    // compares against xs's scope, not s's.
    expectE0217(
      "fn main() -> i32 {\n  let mut t: Slice[i32];\n  if true {\n    let mut xs: Array[i32] = Array.new();\n    xs.push(1);\n    let s = xs[0..1];\n    t = s[0..1];\n  }\n  return 0;\n}",
      "outlive the region it views",
    );
  });

  it("same-scope and deeper uses pass: lets, arguments, per-iteration re-slices", async () => {
    const src = `
      fn take(v: Slice[i32]) -> i32 { v.len() }
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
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
    expectE0217(
      "fn make() -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  a.push(1);\n  return a;\n}\nfn main() -> i32 {\n  let s = make()[0..1];\n  return 0;\n}",
      "a call result dies at the end of the statement",
    );
    // A field path still needs a named binding at its ROOT: a call result's
    // field dies with the statement, so the view would dangle.
    expectE0217(
      "struct Box { data: Array[i32] }\nfn make() -> Box {\n  return Box { data: Array.new() };\n}\nfn main() -> i32 {\n  let s = make().data[0..1];\n  return 0;\n}",
      "must root at a named struct binding",
    );
    expectE0217(
      'fn main() -> i32 {\n  let s = "abcd"[0..2];\n  return 0;\n}',
      "cannot slice a value of type 'string'",
    );
    expectE0217(
      "fn main() -> i32 {\n  let mut m: Map[i32, i32] = Map.new();\n  let s = m[0..1];\n  return 0;\n}",
      "cannot slice a value of type",
    );
    // A literal has no owner either.
    expectE0217(
      "fn main() -> i32 {\n  let s = [1, 2][0..1];\n  return 0;\n}",
      "only a named binding has a scope the view can live inside",
    );
  });

  it("captured and boxed sources refuse with the snapshot workaround", () => {
    expectE0217(
      "fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  let f = fn() -> i32 {\n    let s = xs[0..1];\n    return s.len();\n  };\n  return f();\n}",
      "borrow a binding a closure captures",
    );
    expectE0217(
      "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  let f = fn() -> i32 {\n    xs.push(1);\n    return 0;\n  };\n  let s = xs[0..1];\n  return s.len() + f();\n}",
      "lives in a heap cell",
    );
  });
});

describe("slices: the placement refusals (E0222)", () => {
  const sliceSrc = (body: string): string =>
    `fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  let s = xs[0..1];\n${body}}\n`;

  it("a slice is never a function's return type", () => {
    expectE0217(
      "fn make() -> Slice[i32] {\n  let xs: Array[i32] = Array.new();\n  return xs[0..1];\n}\nfn main() -> i32 { return 0; }",
      "cannot return 'Slice[i32]'",
    );
    expectE0217(
      "fn main() -> i32 {\n  let f = fn() -> Slice[i32] {\n    let xs: Array[i32] = Array.new();\n    return xs[0..1];\n  };\n  return 0;\n}",
      "cannot return 'Slice[i32]'",
    );
  });

  it("a slice never rides a closure capture or a method value", () => {
    expectE0217(
      sliceSrc("  let f = fn() -> i32 {\n    return s.len();\n  };\n  return f();\n"),
      "cannot capture a 'Slice[i32]'",
    );
    expectError(
      sliceSrc("  let m = s.len;\n  return 0;\n"),
      "E0231",
      "method values are not supported",
    );
  });

  it("a slice never rides collections, payloads, weak, dyn, fields or tuples", () => {
    expectE0217(
      sliceSrc("  let holder: Array[Slice[i32]] = Array.new();\n  return 0;\n"),
      "collections cannot hold 'Slice[i32]'",
    );
    // The key law (E0219) names the view before the collection-element law
    // reaches it: a slice borrows its owner, so it is no key.
    expectError(
      sliceSrc("  let m: Map[Slice[i32], i32] = Map.new();\n  return 0;\n"),
      "E0219",
      "'Slice[i32]' cannot be hashed — a slice borrows its owner instead of owning its bytes",
    );
    expectE0217(
      sliceSrc("  let o: Option[Slice[i32]] = None;\n  return 0;\n"),
      "enum variants cannot carry 'Slice[i32]'",
    );
    // The inferred construction rides the same law: a bare `Some(view)` /
    // `Ok(view)` / `Err(view)` never spells the Option/Result type, so the
    // refusal must fire at the constructor — the spelled-type check above
    // never runs. The security review's inferred-ctor probe found the
    // bypass (the payload slot kept only the view's owner word, wrecking
    // the start/len pair behind it); these pins hold the fix.
    expectE0217(
      "struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let o = Some(img.data[0..2]);\n  return 0;\n}",
      "enum variants cannot carry 'Slice[i32]'",
    );
    expectE0217(
      "struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let r = Ok(img.data[0..2]);\n  return 0;\n}",
      "enum variants cannot carry 'Slice[i32]'",
    );
    expectE0217(
      "struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let r = Err(img.data[0..2]);\n  return 0;\n}",
      "enum variants cannot carry 'Slice[i32]'",
    );
    expectE0217(
      sliceSrc("  let w: Weak[Slice[i32]] = weak(s);\n  return 0;\n"),
      "Weak[Slice[i32]] is refused",
    );
    expectE0217(
      "trait Wrap { fn wrap(self) -> i32 }\n" +
        sliceSrc("  let d = s as dyn Wrap;\n  return 0;\n"),
      "cannot box 'Slice[i32]'",
    );
    expectE0217(
      "struct Holder { v: Slice[i32] }\nfn main() -> i32 { return 0; }",
      "struct fields cannot hold 'Slice[i32]'",
    );
    expectE0217(
      "value struct VHolder { v: Slice[i32] }\nfn main() -> i32 { return 0; }",
      "struct fields cannot hold 'Slice[i32]'",
    );
    expectE0217(
      sliceSrc("  let pair = (s, 1);\n  return 0;\n"),
      "struct fields cannot hold 'Slice[i32]'",
    );
    expectE0217(
      "fn main() -> i32 {\n  let t: Slice[Slice[i32]];\n  return 0;\n}",
      "no creator",
    );
    expectE0217(
      sliceSrc("  let built = Slice[i32] { owner: 0, start: 0, len: 0 };\n  return 0;\n"),
      "no literal or constructor",
    );
    expectE0217(
      sliceSrc("  let built = Slice[i32] { };\n  return 0;\n"),
      "no literal or constructor",
    );
    expectE0217(
      "impl Slice[i32] {\n  fn get2(self) -> i32 { return 2; }\n}\nfn main() -> i32 { return 0; }",
      "exposes no user-method surface",
    );
  });

  it("a slice never crosses the export or extern boundary", () => {
    expectE0217(
      "pub fn exported(v: Slice[i32]) -> i32 { return v.len(); }\nfn main() -> i32 { return 0; }",
      "exported functions cannot take or return 'Slice[i32]'",
    );
    expectE0217(
      "pub fn exported() -> Slice[i32] {\n  let xs: Array[i32] = Array.new();\n  return xs[0..1];\n}\nfn main() -> i32 { return 0; }",
      "exported functions cannot take or return 'Slice[i32]'",
    );
    expectE0217(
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
    `fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  xs.push(2);\n${sliceLine}  return 0;\n}\n`;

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

  it("the owner's length is the boundary: len..len is the legal empty window, len..len+1 traps", async () => {
    // The one legal spelling at the edge: an empty window whose start equals
    // the owner's length. The same start with any larger end is past the
    // region and traps with (start, owner length), never clamps.
    const legal = `
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(1);
        xs.push(2);
        let n = xs.len();
        let s = xs[n..n];
        s.len()
      }
    `;
    const { ret, liveObjects } = await run(legal);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
    const rec = await recordOf(ownerSrc("  let n = xs.len();\n  let s = xs[n..n + 1];\n"));
    assert.deepEqual(rec, { kind: 1, index: 2, length: 2, offset: rec.offset });
  });

  it("element access out of the view's window traps with the slice's own length", async () => {
    const src = `fn main() -> i32 {
  let mut xs: Array[i32] = Array.new();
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
  let mut xs: Array[i32] = Array.new();
  xs.push(1); xs.push(2);
  let mut s = xs[0..2];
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
  let mut b = Bytes.new();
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

  it("a re-slice's boundary is the WINDOW's own length, never the owner's", async () => {
    // The bounds law names "the source's length" — for a re-slice the
    // source is the view, so the window's len word is the boundary and the
    // record's length word carries it. The owner's 8 slots stay out of
    // reach: `w[0..4]` over a 3-wide window refuses before any owner byte
    // is named, with (0, 3), not (0, 8).
    const windowSrc = (sliceLine: string): string =>
      `fn main() -> i32 {\n  let xs = [1, 2, 3, 4, 5, 6, 7, 8];\n  let w = xs[2..5];\n${sliceLine}  return 0;\n}\n`;
    const pastEnd = await recordOf(windowSrc("  let t = w[0..4];\n"));
    assert.deepEqual(
      { kind: pastEnd.kind, index: pastEnd.index, length: pastEnd.length },
      { kind: 1, index: 0, length: 3 },
      "the past-the-window creation carries the window's length",
    );
    const reversed = await recordOf(windowSrc("  let t = w[2..1];\n"));
    assert.equal(reversed.kind, 1);
    assert.equal(reversed.index, 2);
    assert.equal(reversed.length, 3);
    const negative = await recordOf(windowSrc("  let t = w[0 - 1..2];\n"));
    assert.equal(negative.kind, 1);
    assert.equal(negative.index, -1);
    assert.equal(negative.length, 3);
    const openPast = await recordOf(windowSrc("  let t = w[4..];\n"));
    assert.equal(openPast.kind, 1);
    assert.equal(openPast.index, 4);
    assert.equal(openPast.length, 3, "the open end reads the window length, and 4 is past it");
    // The edge spellings stay legal: start == the window's length is the
    // empty re-slice, and the open end exactly at the window length is the
    // window's own tail.
    const legal = `
      fn main() -> i32 {
        let xs = [1, 2, 3, 4, 5, 6, 7, 8];
        let w = xs[2..5];
        let empty = w[3..3];
        let tail = w[1..];
        if empty.len() != 0 { return 1; }
        if tail.len() != 2 { return 2; }
        if tail[1] != 5 { return 3; }
        return 0;
      }
    `;
    const { ret, liveObjects } = await run(legal);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });
});

describe("slices: the grammar spells xs[start..end]", () => {
  it("the open forms read the missing bound as 0 / the length", async () => {
    // The open spellings are legal slices: the missing bound resolves to 0
    // at the start and the length at the end — exactly what the closed
    // spellings would write. Zero new lowering, zero allocation.
    const runOpen = await run(
      "fn main() -> i32 {\n" +
      "  let mut xs: Array[i32] = Array.new();\n" +
      "  xs.push(4);\n" +
      "  xs.push(5);\n" +
      "  xs.push(6);\n" +
      "  let mut got = 0;\n" +
      "  {\n    let a = xs[..2];\n    got += a[0] + a.len();\n  }\n" +
      "  {\n    let b = xs[1..];\n    got += b[0] * 100 + b.len() * 10;\n  }\n" +
      "  {\n    let c = xs[..];\n    got += c[2] * 10000 + c.len() * 1000;\n  }\n" +
      "  return got;\n" +
      "}\n",
    );
    // a = [4,5]: 4 + 2; b = [5,6]: 500 + 20; c = [4,5,6]: 60000 + 3000
    assert.equal(runOpen.ret, 4 + 2 + 500 + 20 + 60000 + 3000);
    assert.equal(runOpen.liveObjects, 0);
  });

  it("'..=' has no slice reading anywhere", () => {
    const pre = "fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n";
    expectError(pre + "  let s = xs[0..=1];\n  return 0;\n}", "E0100", "'..=' has no slice reading");
    expectError(pre + "  let s = xs[..=1];\n  return 0;\n}", "E0100", "'..=' has no slice reading");
  });

  it("the bounds must be i32 integers", () => {
    const pre = "fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n";
    expectError(pre + "  let s = xs[0..1.5];\n  return 0;\n}", "E0208", "Slice end bound");
    expectError(pre + "  let s = xs[\"a\"..1];\n  return 0;\n}", "E0208", "Slice start bound");
  });
});

describe("slices: the formatter prints views back", () => {
  it("slices round-trip and fmt-of-fmt is idempotent", () => {
    const src = `fn main() -> i32 {
  let mut xs: Array[i32] = Array.new();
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
  let mut xs: Array[i32] = Array.new();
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
  let mut xs: Array[i32] = Array.new();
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

describe("slices: the field-path view law", () => {
  it("img.data[a..b] roots at the owner object: compiles, runs, leaks nothing", async () => {
    const { ret, liveObjects } = await run(`
      struct Image { w: i32, h: i32, data: Array[i32] }
      fn main() -> i32 {
        let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };
        let view = img.data[1..3];
        let mut sum = 0;
        for v in view { sum += v; }
        return sum;
      }
    `);
    assert.equal(ret, 50);
    assert.equal(liveObjects, 0);
  });

  it("a per-iteration view of an outer root is legal — the loop rule belongs to the binding's permanent move, not the scoped freeze", async () => {
    const { ret, liveObjects } = await run(`
      struct Image { w: i32, h: i32, data: Array[i32] }
      fn main() -> i32 {
        let img = Image { w: 4, h: 2, data: [1, 2, 3, 4, 5, 6, 7, 8] };
        let mut total = 0;
        for row in 0..img.h {
          let v = img.data[row * img.w..row * img.w + img.w];
          for px in v { total += px; }
        }
        return total;
      }
    `);
    assert.equal(ret, 36);
    assert.equal(liveObjects, 0);
  });

  it("reads through the path observe under a live view; sibling-slot writes pass", async () => {
    const { ret, liveObjects } = await run(`
      struct Image { w: i32, h: i32, data: Array[i32] }
      fn main() -> i32 {
        let mut img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };
        let view = img.data[1..3];
        img.w = 3;
        img.h = img.data.len() + view.len();
        return img.w + img.h + img.data[0] / 10 + view[0];
      }
    `);
    // 3 + (4 + 2) + 1 + 20
    assert.equal(ret, 30);
    assert.equal(liveObjects, 0);
  });

  it("the freeze ends at the view's scope: rewrite after the block passes", async () => {
    const { ret, liveObjects } = await run(`
      struct Image { w: i32, h: i32, data: Array[i32] }
      fn main() -> i32 {
        let mut img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };
        let mut n = 0;
        if true {
          let view = img.data[1..3];
          n = view.len();
        }
        img = Image { w: 1, h: 1, data: [7, 8, 9] };
        let v2 = img.data[0..3];
        return n * 10 + v2.len();
      }
    `);
    assert.equal(ret, 23);
    assert.equal(liveObjects, 0);
  });

  it("self.data views work in const and mut methods; sibling writes under the view pass", async () => {
    const { ret, liveObjects } = await run(`
      struct Font { size: i32, glyphs: Array[i32] }
      impl Font {
        fn glyphSum(self) -> i32 {
          let g = self.glyphs[1..3];
          let mut s = 0;
          for v in g { s += v; }
          return s * self.size;
        }
        fn bumpSize(mut self) -> i32 {
          let view = self.glyphs[0..2];
          self.size = self.size + view.len();
          return self.size + view[0];
        }
      }
      fn main() -> i32 {
        let f = Font { size: 5, glyphs: [10, 20, 30, 40] };
        let mut f2 = Font { size: 100, glyphs: [11, 22, 33] };
        return f.glyphSum() + f2.bumpSize();
      }
    `);
    // 50 * 5 + (102 + 11)
    assert.equal(ret, 363);
    assert.equal(liveObjects, 0);
  });

  it("nested heap-struct chains root through every hop", async () => {
    const { ret, liveObjects } = await run(`
      struct Inner { name: string, samples: Array[i32] }
      struct Outer { tag: i32, inner: Inner }
      fn main() -> i32 {
        let o = Outer { tag: 1, inner: Inner { name: "x", samples: [5, 6, 7] } };
        let v = o.inner.samples[1..3];
        return v.len() * 10 + v[0];
      }
    `);
    assert.equal(ret, 26);
    assert.equal(liveObjects, 0);
  });

  it("a field-path view bound into a shallower binding refuses — it would outlive the freeze", () => {
    expectE0217(
      "struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let mut img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let t: Slice[i32];\n  if true {\n    t = img.data[0..2];\n  }\n  img.data = [9, 9, 9, 9];\n  return t.len();\n}",
      "outlive the region it views",
    );
    // The chain carries the creating scope: a re-slice of the view bound
    // further out refuses the same way.
    expectE0217(
      "struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let mut img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let t: Slice[i32];\n  if true {\n    let v = img.data[0..2];\n    t = v[0..1];\n  }\n  img.data = [9, 9, 9, 9];\n  return t.len();\n}",
      "outlive the region it views",
    );
  });

  it("sibling field paths hold views at the same time; the same path refuses a second root view", () => {
    const src = `
      struct Bufs { a: Array[i32], b: Array[i32] }
      fn main() -> i32 {
        let bufs = Bufs { a: [1, 2, 3], b: [4, 5, 6] };
        let va = bufs.a[0..2];
        let vb = bufs.b[1..3];
        return va.len() * 10 + vb.len();
      }
    `;
    const compiled = compile(src, { path: "slices-fieldpath-sibling.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    expectE0217(
      "struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let v1 = img.data[0..2];\n  let v2 = img.data[2..4];\n  return v1.len() + v2.len();\n}",
      "one field path yields one root view",
    );
  });

  it("the frozen chain refuses writes, moves, snapshots, second views and root rewrites while a view is live", () => {
    const base = "struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let mut img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let view = img.data[1..3];\n";
    expectE0217(
      base + "  img.data = [0, 0, 0, 0];\n  return view.len();\n}",
      "a slice view is live over this field chain",
    );
    expectE0217(
      base + "  img = Image { w: 1, h: 1, data: [9] };\n  return view.len();\n}",
      "a field-path slice view is live over its fields",
    );
    expectE0217(
      base + "  img.data.push(99);\n  return view.len();\n}",
      "the call may rewrite or reallocate",
    );
    expectE0217(
      base + "  let xs = img.data;\n  return xs.len() + view.len();\n}",
      "the owning reference cannot leave the field",
    );
    expectE0217(
      base + "  img.data[0] = 9;\n  return view.len();\n}",
      "write through the view itself",
    );
    expectE0217(
      "struct Image { w: i32, h: i32, data: Array[i32] }\nfn describe(i: Image) -> i32 { return i.w; }\nfn main() -> i32 {\n  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let view = img.data[1..3];\n  return describe(img) + view.len();\n}",
      "a field-path slice view is live over its fields",
    );
    expectE0217(
      "struct Image { w: i32, h: i32, data: Array[i32] }\nimpl Image {\n  fn resize(mut self, w: i32, h: i32) { self.w = w; self.h = h; }\n}\nfn main() -> i32 {\n  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let view = img.data[1..3];\n  img.resize(3, 3);\n  return view.len();\n}",
      "the call may rewrite or reallocate",
    );
  });

  it("boxed and captured roots refuse like the binding law", () => {
    expectE0217(
      "struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let mut img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let f = fn() -> i32 {\n    img.w = 3;\n    return img.w;\n  };\n  let view = img.data[0..2];\n  return f() + view.len();\n}",
      "lives in a heap cell",
    );
    expectE0217(
      "struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let f = fn() -> i32 {\n    let view = img.data[0..2];\n    return view.len();\n  };\n  return f();\n}",
      "borrow a field of a binding a closure captures",
    );
  });
});

describe("slices: the root's observing reads", () => {
  it("a root read inside a closure body still refuses — the closure may outlive the view", () => {
    expectError(
      "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  let s = xs[0..1];\n  let f = fn() -> i32 {\n    return xs.len();\n  };\n  return f();\n}",
      "E0208",
      "moved into a slice view",
    );
  });
});

describe("slices: the builtin equality", () => {
  it("comparing the roots while one holds its view refuses with the move law: the equality is a moving use", () => {
    // The comparison row of the move law: `==` on two builtin arrays reads
    // region-wise and moves nothing — but the root holding a live view no
    // longer accepts MOVING uses, and the builtin equality is one. The
    // refusal is the move law's own voice naming the binding, spanned on
    // the compared value, exactly the shape a reader writes after slicing.
    const src =
      "fn main() -> i32 {\n  let a = [1, 2, 3];\n  let b = [1, 2, 3];\n  let s = a[0..1];\n  if a == b { return 1; }\n  return 0;\n}";
    expectExactDiag(
      src,
      "E0208",
      "cannot use 'a': it was moved into a slice view and no longer accepts mutating or moving uses here — one binding yields one root view, and only reads ('a.len()', 'a[i]') observe it; re-slice the view ('s[a..b]') instead",
      [src.indexOf("if a ==") + 3, src.indexOf("if a ==") + 4],
    );
    // The compared ROOT is the one that refuses: flip the view to the
    // other side and the same law names that binding.
    const flipped =
      "fn main() -> i32 {\n  let a = [1, 2, 3];\n  let b = [1, 2, 3];\n  let s = b[0..1];\n  if a == b { return 1; }\n  return 0;\n}";
    const errs = errorsOf(flipped);
    const hit = errs.find((d) => d.code === "E0208" && d.message.includes("it was moved into a slice view"));
    assert.ok(hit !== undefined, `expected the move-law refusal, got: ${JSON.stringify(errs)}`);
    assert.ok(hit.message.includes("cannot use 'b'"), `the refusal must name the viewed root: ${hit.message}`);
  });

  it("two named views compare region-wise: s1 == s2 answers the elements, leak-free", async () => {
    // The named spelling of the region compare: each root yields its one
    // view, and the views themselves compare element-wise across their
    // distinct owners. Re-slicing a viewed root here would refuse — that
    // is the move law above, not the equality's business.
    const { ret, liveObjects } = await run(`
      fn main() -> i32 {
        let a = [1, 2, 3, 4, 5];
        let b = [7, 8, 3, 4, 5];
        let c = [7, 8, 3, 4, 9];
        let sa = a[2..4];
        let sb = b[2..4];
        let sc = c[2..5];
        let mut n = 0;
        if sa == sb { n += 1; }
        if sa != sc { n += 10; }
        if sb != sc { n += 100; }
        return n;
      }
    `);
    assert.equal(ret, 111);
    assert.equal(liveObjects, 0);
  });

  it("region compare a[i..j] == b[k..l] answers the element law with the length gate", async () => {
    const { ret, liveObjects } = await run(`
      fn main() -> i32 {
        let a1 = [1, 2, 3, 4, 5]; let b1 = [7, 8, 3, 4, 5];
        let a2 = [1, 2, 3, 4, 5]; let b2 = [7, 8, 3, 4, 9];
        let a3 = [1, 2, 3, 4, 5]; let b3 = [7, 8, 3, 4, 5];
        let a4 = [1, 2, 3, 4, 5]; let b4 = [7, 8, 3, 4, 9];
        let mut n = 0;
        if a1[2..4] == b1[2..4] { n += 1; }
        if a2[2..5] != b2[2..5] { n += 1; }
        if a3[0..2] == b3[0..2] { n += 1; }
        if a4[3..4] == b4[3..4] { n += 1; }
        return n;
      }
    `);
    // eq [3,4]; neq [3,4,5] vs [3,4,9]; eq refuses [1,2] vs [7,8]; eq [4]
    assert.equal(ret, 3);
    assert.equal(liveObjects, 0);
  });

  it("multiple windows over one pair ride the root-view idiom: one root, re-slices compare", async () => {
    const { ret, liveObjects } = await run(`
      fn main() -> i32 {
        let a = [1, 2, 3, 4, 5];
        let b = [7, 8, 3, 4, 9];
        let sa = a[0..a.len()];
        let sb = b[0..b.len()];
        let mut n = 0;
        if sa[2..4] == sb[2..4] { n += 1; }
        if sa[2..5] != sb[2..5] { n += 1; }
        return n;
      }
    `);
    assert.equal(ret, 2);
    assert.equal(liveObjects, 0);
  });

  it("byte views compare bytewise; slice parameters compare at the call", async () => {
    const { ret, liveObjects } = await run(`
      fn sameRegion(a: Slice[i32], b: Slice[i32]) -> bool {
        a == b
      }
      fn main() -> i32 {
        let mut x = Bytes.new();
        x.push(65); x.push(66); x.push(67);
        let mut y = Bytes.new();
        y.push(88); y.push(66); y.push(67);
        let mut n = 0;
        if x[1..3] == y[1..3] { n += 1; }
        let p = [1, 2, 3];
        let q = [9, 2, 3];
        if sameRegion(p[1..3], q[1..3]) { n += 1; }
        return n;
      }
    `);
    assert.equal(ret, 2);
    assert.equal(liveObjects, 0);
  });

  it("an element without == refuses; a user impl on a slice stays refused", () => {
    expectError(
      "struct Point { x: i32, y: i32 }\nfn main() -> i32 {\n  let a = [Point { x: 1, y: 2 }];\n  let b = [Point { x: 1, y: 2 }];\n  if a[0..1] == b[0..1] { return 1; }\n  return 0;\n}",
      "E0208",
      "element type 'Point' does not support equality",
    );
    expectE0217(
      "fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  return 0;\n}\nimpl Eq for Slice[i32] {\n  fn eq(self, other: Slice[i32]) -> bool { return true; }\n}",
      "a slice exposes no user-method surface",
    );
  });
});

describe("slices: the field-path law's edges", () => {
  it("a three-hop chain roots at the owner object and stays RC-balanced", async () => {
    const { ret, liveObjects } = await run(`
      struct L3 { samples: Array[i32] }
      struct L2 { deeper: L3 }
      struct L1 { inner: L2 }
      fn main() -> i32 {
        let r = L1 { inner: L2 { deeper: L3 { samples: [1, 2, 3, 4] } } };
        let v = r.inner.deeper.samples[1..3];
        return v.len() * 10 + v[0];
      }
    `);
    assert.equal(ret, 22);
    assert.equal(liveObjects, 0);
  });

  it("a Bytes field-path view rides the same law, byte views included", async () => {
    const { ret, liveObjects } = await run(`
      struct Buf { name: string, bytes: Bytes }
      fn main() -> i32 {
        let mut b = Buf { name: "n", bytes: Bytes.new() };
        b.bytes.push(65);
        b.bytes.push(66);
        let v = b.bytes[0..2];
        let mut acc = v.len() * 10;
        if v[0] == 65 { acc += 1; }
        return acc;
      }
    `);
    assert.equal(ret, 21);
    assert.equal(liveObjects, 0);
  });

  it("a view of a field of an ARRAY ELEMENT refuses with the pointed path law", () => {
    // rows[0].data has no named owner this scope protects: the element read
    // dies at the statement's end, so a view would dangle. The refusal names
    // the shape ("a call result or indexed value") and the cure.
    expectE0217(
      "struct Row { data: Array[i32] }\nfn main() -> i32 {\n  let mut rows: Array[Row] = Array.new();\n  rows.push(Row { data: [1, 2, 3] });\n  let v = rows[0].data[0..2];\n  return v.len();\n}",
      "a call result or indexed value has no owner this scope protects",
    );
    // A call result root refuses with the same pointed message.
    expectE0217(
      "struct Inner { samples: Array[i32] }\nstruct Outer { inner: Inner }\nfn mk() -> Outer { return Outer { inner: Inner { samples: [1, 2] } }; }\nfn main() -> i32 {\n  let v = mk().inner.samples[0..2];\n  return v.len();\n}",
      "a call result or indexed value has no owner this scope protects",
    );
  });

  it("the freeze reaches across a deep chain: prefix writes, viewed writes, copy-out, root moves and whole-object uses refuse", () => {
    const base =
      "struct Inner { tag: i32, samples: Array[i32] }\nstruct Outer { inner: Inner }\nfn describe(o: Outer) -> i32 { return o.inner.tag; }\nfn main() -> i32 {\n  let mut o = Outer { inner: Inner { tag: 1, samples: [1, 2, 3] } };\n  let v = o.inner.samples[0..2];\n";
    // Rewriting the PREFIX field would drop the object the viewed slot hangs off.
    expectE0217(
      base + "  o.inner = Inner { tag: 2, samples: [4, 5] };\n  return v.len();\n}",
      "rewriting it would release or replace the region the view borrows",
    );
    // Rewriting the viewed field itself, spelled through the full path.
    expectE0217(
      base + "  o.inner.samples = [9, 9];\n  return v.len();\n}",
      "rewriting it would release or replace the region the view borrows",
    );
    // Copying the intermediate struct out would put writable copies of the
    // chain in two places.
    expectE0217(
      base + "  let s = o.inner;\n  return s.tag + v.len();\n}",
      "the owning reference cannot leave the field",
    );
    // Reassigning the root moves the whole object.
    expectE0217(
      base + "  o = Outer { inner: Inner { tag: 2, samples: [4, 5] } };\n  return v.len();\n}",
      "a field-path slice view is live over its fields",
    );
    // Handing the root to a call is a move, even three hops from the view.
    expectE0217(
      base + "  return describe(o) + v.len();\n}",
      "a field-path slice view is live over its fields",
    );
  });

  it("a sibling of the viewed field inside the deep struct writes in place", async () => {
    const { ret, liveObjects } = await run(`
      struct Inner { tag: i32, samples: Array[i32] }
      struct Outer { inner: Inner }
      fn main() -> i32 {
        let mut o = Outer { inner: Inner { tag: 1, samples: [1, 2, 3] } };
        let v = o.inner.samples[0..2];
        o.inner.tag = 7;
        return v.len() + o.inner.tag;
      }
    `);
    assert.equal(ret, 9);
    assert.equal(liveObjects, 0);
  });

  it("per-iteration views root at a PARAMETER, and two roots take views at once", async () => {
    const { ret, liveObjects } = await run(`
      struct Image { w: i32, h: i32, data: Array[i32] }
      struct P { xs: Array[i32] }
      fn rowSum(img: Image) -> i32 {
        let mut total = 0;
        for row in 0..img.h {
          let v = img.data[row * img.w..row * img.w + img.w];
          for px in v { total += px; }
        }
        return total;
      }
      fn zipSum(a: P, b: P) -> i32 {
        let mut total = 0;
        for i in 0..a.xs.len() {
          let va = a.xs[i..i + 1];
          let vb = b.xs[i..i + 1];
          total += va[0] + vb[0];
        }
        return total;
      }
      fn main() -> i32 {
        return rowSum(Image { w: 3, h: 2, data: [1, 2, 3, 4, 5, 6] })
          + zipSum(P { xs: [1, 2] }, P { xs: [10, 20] });
      }
    `);
    // 21 (two rows of 6) + 33 (1+10 + 2+20)
    assert.equal(ret, 54);
    assert.equal(liveObjects, 0);
  });

  it("a chained re-slice xs[a..b][c..d] answers the outlives law like the two-step spelling", async () => {
    // The grammar allows the chain, and the window arithmetic rides the
    // re-slice law: [1..5) of [1..5) is the two elements at 2 and 3.
    const { ret, liveObjects } = await run(`
      fn main() -> i32 {
        let xs = [1, 2, 3, 4, 5];
        let v = xs[1..5][0..2];
        return v.len() * 10 + v[0];
      }
    `);
    assert.equal(ret, 22);
    assert.equal(liveObjects, 0);

    // The owner scope rides the chain: bound into an outer deferred
    // binding inside a deeper scope, the chain answers the law against the
    // ROOT's scope exactly as `let v = xs[0..4]; t = v[0..2];` does — no
    // refusal from the chain spelling itself. (The remaining E0215 is the
    // definite-assignment law: an `if` without an `else` may skip the
    // assignment — the same diagnostic the two-step spelling leaves.)
    const chained = errorsOf(
      "fn main() -> i32 {\n  let xs = [1, 2, 3, 4, 5];\n  let t: Slice[i32];\n  if true {\n    t = xs[0..4][0..2];\n  }\n  return t.len();\n}",
    );
    assert.ok(
      !chained.some((e) => e.code === "E0222"),
      `the chained spelling must not refuse the outlives law: ${JSON.stringify(chained)}`,
    );
    const twoStep = errorsOf(
      "fn main() -> i32 {\n  let xs = [1, 2, 3, 4, 5];\n  let t: Slice[i32];\n  if true {\n    let v = xs[0..4];\n    t = v[0..2];\n  }\n  return t.len();\n}",
    );
    assert.deepEqual(
      chained.map((e) => e.code),
      twoStep.map((e) => e.code),
      "both spellings answer with the same diagnostic codes",
    );

    // The fully-assigned shape runs: both branches' chains feed the one
    // deferred binding, against the roots' function scope.
    const assigned = await run(`
      fn main() -> i32 {
        let xs = [1, 2, 3, 4, 5];
        let ys = [9, 8, 7, 6, 5];
        let t: Slice[i32];
        if xs.len() > 2 { t = xs[0..4][0..2]; } else { t = ys[0..3][0..2]; }
        return t.len() * 10 + t[0];
      }
    `);
    assert.equal(assigned.ret, 21);
    assert.equal(assigned.liveObjects, 0);
  });

  it("a FIELD-PATH chain bound past its creating scope still refuses — the freeze's honest life", () => {
    // The chain's inner view is a field-path view: its owner scope is the
    // creating scope (the freeze's life), and the outer re-slice inherits
    // it — unlike the plain binding chain above, this one refuses, because
    // the freeze would end at the block's pop while `t` lived on.
    expectE0217(
      "struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let t: Slice[i32];\n  if true {\n    t = img.data[0..4][0..2];\n  }\n  return t.len();\n}",
      "outlive the region it views",
    );
  });
// The security-review re-verification pins (2026-12-19): the hostile shapes
// the boundary review's amendments run through the real pipeline. The
// records, refusals and defined behaviors here are the probe evidence the
// review's slice/field-path amendments cite.
describe("slices: the security review's hostile probes", () => {
  async function fpRecordOf(source: string): Promise<{ kind: number; index: number; length: number; offset: number }> {
    const result = compile(source, { path: "trap-fp-slices.rho" });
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

  const fpSrc = (body: string): string =>
    `struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n${body}  return 0;\n}\n`;

  it("field-path creation traps with the signed extremes exact", async () => {
    // Reversed: the record names the start, like the binding law's twin.
    const reversed = await fpRecordOf(fpSrc("  let v = img.data[3..1];\n"));
    assert.equal(reversed.kind, 1);
    assert.equal(reversed.index, 3);
    assert.equal(reversed.length, 4);
    // i32.MIN as the start: the signed compare sees the true value, no wrap.
    const minStart = await fpRecordOf(fpSrc("  let v = img.data[-2147483648..0];\n"));
    assert.deepEqual(
      { kind: minStart.kind, index: minStart.index, length: minStart.length },
      { kind: 1, index: -2147483648, length: 4 },
    );
    // i32.MAX as the end.
    const maxEnd = await fpRecordOf(fpSrc("  let v = img.data[0..2147483647];\n"));
    assert.equal(maxEnd.kind, 1);
    assert.equal(maxEnd.index, 0);
    // Both extremes at once: the start is reported (bounds evaluate in
    // written order, and the start compare fails first).
    const both = await fpRecordOf(fpSrc("  let v = img.data[-2147483648..2147483647];\n"));
    assert.equal(both.index, -2147483648);
    assert.equal(both.length, 4);
  });

  it("field-path element access traps with the view's own window at the extremes", async () => {
    const past = await fpRecordOf(fpSrc("  let v = img.data[1..3];\n  return v[2];\n"));
    assert.equal(past.kind, 1);
    assert.equal(past.index, 2);
    // The SLICE's window (2), not the owner's (4).
    assert.equal(past.length, 2);
    const min = await fpRecordOf(fpSrc("  let v = img.data[1..3];\n  return v[-2147483648];\n"));
    assert.equal(min.index, -2147483648);
    assert.equal(min.length, 2);
    const max = await fpRecordOf(fpSrc("  let v = img.data[1..3];\n  return v[2147483647];\n"));
    assert.equal(max.index, 2147483647);
    assert.equal(max.length, 2);
    // The write path traps the same way.
    const write = await fpRecordOf(fpSrc("  let mut v = img.data[1..3];\n  v[-1] = 9;\n"));
    assert.equal(write.kind, 1);
    assert.equal(write.index, -1);
    assert.equal(write.length, 2);
  });

  it("a closure capturing the view variable itself refuses like any capture", () => {
    expectE0217(
      "struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let view = img.data[0..2];\n  let f = fn() -> i32 {\n    return view[0];\n  };\n  return f();\n}",
      "cannot capture a 'Slice[i32]' value in a closure",
    );
  });

  it("an element write outside the window still refuses under a live field-path view", () => {
    // The freeze is path-based, not window-based: the write cannot touch
    // the chain the view borrows even where the view's window doesn't
    // reach — the conservative refusal the review's amendment states.
    expectE0217(
      "struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let mut img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let v = img.data[0..2];\n  img.data[3] = 9;\n  return v.len();\n}",
      "element writes under a live view are refused",
    );
  });

  it("mutation between per-iteration views is legal, defined and leak-free", async () => {
    // The scoped freeze ends at each iteration's scope, so the mutating
    // call between one iteration's dead view and the next iteration's
    // fresh view is the freeze's honest life — each view sees a consistent
    // window of the live array.
    const { ret, liveObjects } = await run(`
      struct Image { w: i32, h: i32, data: Array[i32] }
      fn main() -> i32 {
        let mut img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };
        let mut acc = 0;
        for row in 0..2 {
          img.data.push(row * 100);
          let v = img.data[0..img.data.len()];
          for x in v { acc += x; }
        }
        return acc;
      }
    `);
    assert.equal(ret, 300);
    assert.equal(liveObjects, 0);
  });

  it("a pre-view alias keeps the region live: growth is transparent, the window fixed", async () => {
    // The freeze covers the field PATH, not aliases made before the view —
    // the documented mutable-collection aliasing law. The alias's push
    // reallocates nothing the view can see: accesses re-read the data
    // pointer each time, the window's start/len stay fixed, and the alias's
    // owning reference keeps the region alive.
    const { ret, liveObjects } = await run(`
      struct Image { w: i32, h: i32, data: Array[i32] }
      fn main() -> i32 {
        let mut img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };
        let mut alias = img.data;
        let v = img.data[1..3];
        alias.push(99);
        alias.push(50);
        return v[0] * 100 + v[1];
      }
    `);
    assert.equal(ret, 2030);
    assert.equal(liveObjects, 0);
  });
});
});

describe("slices: returns through the phase-2 parameter law", () => {
  // The shared helpers (`run`, `errorsOf`) hold every run to the RC
  // balance and the leak check; the law's caller half rides the same
  // pipeline the views already use.

  it("a view over an ARRAY parameter returns to the caller and reads the owner's live storage", async () => {
    const { ret, liveObjects } = await run(`
      fn row(xs: Array[i32], w: i32, i: i32) -> Slice[i32] {
        return xs[i * w..i * w + w];
      }
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(10);
        xs.push(11);
        xs.push(12);
        xs.push(13);
        let r = row(xs, 4, 0);
        return r.len() * 1000 + r[0] * 100 + r[1] * 10 + r[3];
      }
    `);
    assert.equal(ret, 5123);
    assert.equal(liveObjects, 0);
  });

  it("the returned view composes through slice-taking re-slices and iterates", async () => {
    const { ret, stdout, liveObjects } = await run(`
      fn row(xs: Array[i32], w: i32, i: i32) -> Slice[i32] {
        return xs[i * w..i * w + w];
      }
      fn half(s: Slice[i32]) -> Slice[i32] {
        return s[0..s.len() / 2];
      }
      fn sum(v: Slice[i32]) -> i32 {
        let mut acc = 0;
        for x in v {
          acc += x;
        }
        acc
      }
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(10);
        xs.push(11);
        xs.push(12);
        xs.push(13);
        let r = row(xs, 4, 0);
        println(sum(half(r)));
        return half(r).len();
      }
    `);
    assert.equal(stdout, "21\n");
    assert.equal(ret, 2);
    assert.equal(liveObjects, 0);
  });

  it("an inherent method returns a field-path view rooted at the receiver parameter", async () => {
    const { ret, liveObjects } = await run(`
      struct Grid { w: i32, h: i32, data: Array[i32] }
      impl Grid {
        fn row(self, i: i32) -> Slice[i32] {
          return self.data[i * self.w..i * self.w + self.w];
        }
      }
      fn main() -> i32 {
        let g = Grid { w: 2, h: 2, data: [1, 2, 3, 4] };
        let r = g.row(1);
        return r.len() * 100 + r[0] * 10 + r[1];
      }
    `);
    assert.equal(ret, 234);
    assert.equal(liveObjects, 0);
  });

  it("a generic instance returns a view over its parameter, per call site", async () => {
    const { ret, liveObjects } = await run(`
      fn mid[T](xs: Array[T]) -> Slice[T] {
        let n = xs.len();
        return xs[n / 2..n];
      }
      fn main() -> i32 {
        let a = [1, 2, 3, 4];
        let b = [10, 20, 30, 40, 50, 60];
        let ma = mid(a);
        let mb = mid(b);
        return ma.len() * 1000 + ma[0] * 100 + mb.len() * 10 + mb[1] / 10;
      }
    `);
    assert.equal(ret, 2335);
    assert.equal(liveObjects, 0);
  });

  it("a return hands a call's view onward: the root resolves one frame up", async () => {
    // `return row(xs, w, i)` roots the view at THIS function's own
    // parameter — the call's owner argument — so the parameter law reads
    // through the call result, and the caller's scope law then reads the
    // wrapper's owner parameters at its call sites.
    const { ret, liveObjects } = await run(`
      fn row(xs: Array[i32], w: i32, i: i32) -> Slice[i32] {
        return xs[i * w..i * w + w];
      }
      fn wrap(xs: Array[i32], w: i32) -> Slice[i32] {
        return row(xs, w, 0);
      }
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(7);
        a.push(8);
        let r = wrap(a, 2);
        return r.len() * 10 + r[1] - 7;
      }
    `);
    assert.equal(ret, 21);
    assert.equal(liveObjects, 0);
  });

  it("a call-rooted view over a local still refuses at the return", () => {
    expectE0217(
      "fn row(xs: Array[i32], w: i32, i: i32) -> Slice[i32] {\n  return xs[i * w..i * w + w];\n}\nfn mk() -> Array[i32] {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  return xs;\n}\nfn f() -> Slice[i32] {\n  let xs = mk();\n  return row(xs, 1, 0);\n}\nfn main() -> i32 { 0 }",
      "over the local 'xs'",
    );
  });

  it("the caller's scope law reads the call result: a view cannot bind past its owner's scope", () => {
    expectE0217(
      "fn row(xs: Array[i32], w: i32, i: i32) -> Slice[i32] {\n  return xs[i * w..i * w + w];\n}\nfn main() -> i32 {\n  let t: Slice[i32];\n  if true {\n    let mut inner: Array[i32] = Array.new();\n    inner.push(1);\n    t = row(inner, 1, 0);\n  }\n  return t.len();\n}",
      "would outlive the region it views",
    );
  });

  it("one owner binding yields one root view: a second call over the same array refuses", () => {
    expectError(
      "fn row(xs: Array[i32], w: i32, i: i32) -> Slice[i32] {\n  return xs[i * w..i * w + w];\n}\nfn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  xs.push(2);\n  let a = row(xs, 1, 0);\n  let b = row(xs, 1, 1);\n  return a.len() + b.len();\n}",
      "E0208",
      "one binding yields one root view per straight-line scope",
    );
  });

  it("the owner freezes under a live call-rooted view: growth refuses, reads observe", () => {
    expectError(
      "fn row(xs: Array[i32], w: i32, i: i32) -> Slice[i32] {\n  return xs[i * w..i * w + w];\n}\nfn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  let r = row(xs, 1, 0);\n  xs.push(2);\n  return r.len();\n}",
      "E0208",
      "moved into a slice view",
    );
  });

  it("a temporary owner argument refuses (E0222): the region would die inside the call", () => {
    // Plain call: the message spells the written name.
    expectE0217(
      "fn row(xs: Array[i32], w: i32, i: i32) -> Slice[i32] {\n  return xs[i * w..i * w + w];\n}\nfn mk() -> Array[i32] {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  return xs;\n}\nfn main() -> i32 {\n  let r = row(mk(), 1, 0);\n  return r.len();\n}",
      "cannot pass a temporary as parameter 1 of 'row'",
    );
    // Generic call: the message spells the WRITTEN name, never the mangled
    // instance the call resolved to.
    const errs = errorsOf(
      "fn mid[T](xs: Array[T]) -> Slice[T] {\n  let n = xs.len();\n  return xs[n / 2..n];\n}\nfn mk() -> Array[i32] {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  return xs;\n}\nfn main() -> i32 {\n  let m = mid(mk());\n  return m.len();\n}",
    );
    const hit = errs.find((e) => e.code === "E0222" && e.message.includes("cannot pass a temporary as parameter 1 of 'mid'"));
    assert.ok(hit !== undefined, `expected an E0222 naming 'mid', got: ${JSON.stringify(errs)}`);
    assert.ok(!errs.some((e) => e.message.includes("mid__")), `no mangled instance name may leak: ${JSON.stringify(errs)}`);
  });

  it("a view over a local still refuses with the parameter-law wording", () => {
    expectE0217(
      "fn f() -> Slice[i32] {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  return xs[0..1];\n}\nfn main() -> i32 { 0 }",
      "root owner is one of its PARAMETERS",
    );
  });

  it("the call marks its owner argument, and a read-only callee borrows it", () => {
    // A body fat enough to escape the inliner, so the direct call survives
    // to rc-insert with its marks. `row` never stores, returns or drops its
    // array parameter (the view roots at the caller's region, not at an
    // owned copy), so the read-only call's rewrite marks the parameter
    // `borrowedRecv` and the site names the owner binding's own local under
    // `borrowRecv` — the region's one reference stays with the caller, the
    // returned view's outlives requirement satisfied with zero RC
    // operations instead of the dup-plus-callee-drop pair.
    const src = `
      fn row(xs: Array[i32], w: i32, i: i32) -> Slice[i32] {
        let base = xs[i * w..i * w + w];
        let a = xs.len();
        let b = w * 8 + a;
        let c = b - a * 2;
        let d = c + w * 3;
        let e = d - i;
        let f = e + a - b;
        let g = f + c - d;
        let h = g + i * 2;
        let j = h - f + e;
        let k = j + g - h;
        let m = k + j - i;
        if m > 100000 {
          return base[0..0];
        }
        return base;
      }
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(10);
        xs.push(11);
        xs.push(12);
        xs.push(13);
        let r = row(xs, 4, 0);
        return r[0] + r[3];
      }
    `;
    const compiled = compile(src, { path: "t-slice-return.rho" });
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("\n"));
    assert.equal(compiled.rcVerify?.ok, true, JSON.stringify(compiled.rcVerify?.diagnostics));
    const calls: Extract<IrInstr, { k: "call" }>[] = [];
    const walk = (instrs: IrInstr[]): void => {
      for (const instr of instrs) {
        if (instr.k === "call" && instr.func === "row") calls.push(instr);
        else if (instr.k === "if") {
          walk(instr.then);
          walk(instr.else);
        } else if (instr.k === "while") {
          walk(instr.condInstrs);
          walk(instr.body);
        } else if (instr.k === "blockScope") {
          walk(instr.body);
        }
      }
    };
    for (const f of compiled.ir!.funcs) walk(f.body);
    assert.equal(calls.length, 1, `one surviving call to row: ${JSON.stringify(calls)}`);
    assert.deepEqual(calls[0]!.resultBorrowsArg, [0]);
    // The read-only callee's borrowed parameter: the site reads the owner
    // binding's own local (no dup temp, no move rewrite) under borrowRecv,
    // and the callee's frame-end drop of the parameter is gone.
    assert.equal(calls[0]!.borrowRecv, true, `the site rides the borrowed ABI: ${calls[0]!.func}`);
    assert.equal(calls[0]!.args[0], 0, "the owner binding's own local rides the call");
    const row = compiled.ir!.funcs.find((f) => f.name === "row")!;
    assert.equal(row.params[0]!.borrowedRecv, true, "the read-only array parameter enters borrowedRecv");
    assert.ok(
      !row.body.some((i) => i.k === "drop" && i.local === row.params[0]!.index),
      "the borrowed parameter is never dropped in the callee",
    );
  });

  /** Every `call` to `func`, plus every instr defining a temp, through nesting. */
  function callsWithDefs(
    ir: IrModule,
    func: string,
  ): { calls: Extract<IrInstr, { k: "call" }>[]; defs: IrInstr[] } {
    const calls: Extract<IrInstr, { k: "call" }>[] = [];
    const defs: IrInstr[] = [];
    const walk = (instrs: IrInstr[]): void => {
      for (const instr of instrs) {
        if (instr.k === "call" && instr.func === func) calls.push(instr);
        if ("dst" in instr && instr.dst !== undefined) defs.push(instr);
        if (instr.k === "if") {
          walk(instr.then);
          walk(instr.else);
        } else if (instr.k === "while") {
          walk(instr.condInstrs);
          walk(instr.body);
        } else if (instr.k === "blockScope") {
          walk(instr.body);
        }
      }
    };
    for (const f of ir.funcs) walk(f.body);
    return { calls, defs };
  }

  /** A compact shape summary of one call, for failure messages (BigInt-safe). */
  function callShape(call: Extract<IrInstr, { k: "call" }>): string {
    return JSON.stringify({
      func: call.func,
      args: call.args,
      resultBorrowsArg: call.resultBorrowsArg,
      borrowRecv: call.borrowRecv,
    });
  }

  /** A compact shape summary of the defining instrs (BigInt-safe: const values are dropped). */
  function defsShape(defs: IrInstr[]): string {
    return JSON.stringify(
      defs.map((d) => ({
        k: d.k,
        dst: "dst" in d && d.dst !== undefined ? d.dst : undefined,
        src: d.k === "dup" || d.k === "loadLocal" ? d.src : undefined,
        borrow: d.k === "loadLocal" ? d.borrow : undefined,
      })),
    );
  }

  it("a mut-self method returns a view over its array parameter: the receiver answers the write", async () => {
    // The dedicated mut-self lowering path (the borrowed receiver ABI plus
    // the borrow marks on the ordinary parameters): the view roots at the
    // ARRAY parameter, so the parameter law reads it exactly like a free
    // function's, while the receiver rides the call as a borrow and never a
    // move. The write through `mut self` must land on the caller's own
    // object — the returned window's length reads the mutated `w`, which a
    // receiver copy could never produce.
    const { ret, liveObjects } = await run(`
      struct Row { w: i32 }
      impl Row {
        fn win(mut self, xs: Array[i32], i: i32) -> Slice[i32] {
          self.w = self.w + 1;
          return xs[i..i + self.w];
        }
      }
      fn main() -> i32 {
        let mut r = Row { w: 1 };
        let a = [1, 2, 3, 4];
        let v = r.win(a, 1);
        return v.len() * 100 + v[0] * 10 + v[1];
      }
    `);
    // self.w went 1 -> 2 through the borrowed receiver, so the window is
    // a[1..3]: len 2, elements 2 and 3. A by-value receiver would answer
    // len 1 (the write lost), a receiver move a compile refusal.
    assert.equal(ret, 223);
    assert.equal(liveObjects, 0);
  });

  it("the mut-self call keeps the receiver on the borrow path and marks the array parameter", () => {
    // The dedicated lowering's IR shape: the call carries `borrowRecv` (the
    // receiver is read as a borrowed place — one plain load, zero RC
    // operations at the site) and its `resultBorrowsArg` names ONLY the
    // array parameter the returned view roots at — parameter 0 is the
    // borrowed receiver and is never a move, so it carries no mark. The
    // read-only parameter rewrite then converts the array parameter (the
    // callee never stores it — the returned view roots at it, and the
    // region's life is the binding's own reference either way), so the site
    // rides the fully-borrowed marking (`borrowArgs`, which subsumes the
    // receiver skip) and names the binding's own local for the array: the
    // dup the owned ABI banked at the site is gone. The receiver's temp is
    // still fed by a borrow-marked loadLocal (never a dup, never the move
    // rewrite), and the receiver binding's own local never rides the call's
    // argument list. The fat body escapes the inliner, so the direct call
    // survives to rc-insert with its marks.
    const src = `
      struct Row { w: i32 }
      impl Row {
        fn win(mut self, xs: Array[i32], i: i32) -> Slice[i32] {
          self.w = self.w + 1;
          let base = xs[i..i + self.w];
          let a = xs.len();
          let b = self.w * 8 + a;
          let c = b - a * 2;
          let d = c + self.w * 3;
          let e = d - i;
          let f = e + a - b;
          let g = f + c - d;
          let h = g + i * 2;
          let j = h - f + e;
          let k = j + g - h;
          let m = k + j - i;
          if m > 100000 {
            return base[0..0];
          }
          return base;
        }
      }
      fn main() -> i32 {
        let mut r = Row { w: 1 };
        let a = [1, 2, 3, 4];
        let v = r.win(a, 1);
        return v.len() + v[0] + v[1];
      }
    `;
    const compiled = compile(src, { path: "t-slice-return-mut.rho" });
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("\n"));
    assert.equal(compiled.rcVerify?.ok, true, JSON.stringify(compiled.rcVerify?.diagnostics));
    const { calls, defs } = callsWithDefs(compiled.ir!, "Row__win");
    assert.equal(calls.length, 1, `one surviving call to Row__win: ${calls.map(callShape).join("; ")}`);
    assert.equal(calls[0]!.borrowArgs, true, "the mut-self call must carry the fully-borrowed flag");
    assert.equal(calls[0]!.borrowRecv, undefined, "the two borrow flags never combine");
    assert.deepEqual(calls[0]!.resultBorrowsArg, [1], "only the array parameter carries the borrow mark");
    const winFn = compiled.ir!.funcs.find((f) => f.name === "Row__win")!;
    assert.equal(winFn.params[0]!.borrowedRecv, true, "the mut receiver stays borrowedRecv");
    assert.equal(winFn.params[1]!.borrowedRecv, true, "the array parameter enters borrowedRecv");
    const recvTemp = calls[0]!.args[0]!;
    const ownerTemp = calls[0]!.args[1]!;
    const recvDef = defs.find((d) => "dst" in d && d.dst === recvTemp);
    assert.ok(recvDef !== undefined, `the receiver temp must be defined in main: ${defsShape(defs)}`);
    assert.equal(recvDef.k, "loadLocal", `the receiver rides a plain load: ${defsShape([recvDef])}`);
    assert.equal(
      (recvDef as Extract<IrInstr, { k: "loadLocal" }>).borrow,
      true,
      `the receiver's load is borrow-marked: ${defsShape([recvDef])}`,
    );
    assert.ok(
      !defs.some((d) => d.k === "dup" && d.dst === recvTemp),
      `the receiver must never be dup'd (it is not an owner argument): ${defsShape(defs)}`,
    );
    // The converted array argument names the binding's own local (a
    // write-once temp would chain into another position's rewrite): the dup
    // the owned ABI banked is deleted, the binding keeps its one reference.
    const ownerLocal = compiled.ir!.funcs.find((f) => f.name === "main")!.locals[ownerTemp]!;
    assert.ok(ownerLocal !== undefined, `the owner argument's local must exist: ${calls[0]!.args}`);
    assert.equal(ownerLocal.isTemp, false, `the owner argument is the binding, not a temp: ${ownerLocal.name}`);
    assert.equal(ownerLocal.heap, true, `the owner argument is the heap binding: ${ownerLocal.name}`);
    assert.ok(
      !defs.some((d) => d.k === "dup" && d.dst === ownerTemp),
      `the binding must never be dup'd for the call: ${defsShape(defs)}`,
    );
    assert.ok(
      !calls[0]!.args.some((a) => a === 0),
      "the receiver binding's own local must not ride the call",
    );
  });

  it("the owning-receiver call marks the receiver argument, borrowed through a read-only callee", () => {
    // The plain method path's slice-return shape: the view roots at the
    // receiver parameter (self.data). `win` never stores, returns or drops
    // its receiver, so the read-only rewrite marks the parameter
    // `borrowedRecv` and the site names the receiver binding's own local
    // under `borrowRecv` — the caller keeps its one reference, the view's
    // region outlives the call, and the pair the owned ABI banked (the dup
    // at the site, the callee's frame-end drop) is gone.
    const src = `
      struct Img { w: i32, data: Array[i32] }
      impl Img {
        fn win(self, i: i32) -> Slice[i32] {
          let base = self.data[i..i + self.w];
          let a = self.data.len();
          let b = self.w * 8 + a;
          let c = b - a * 2;
          let d = c + self.w * 3;
          let e = d - i;
          let f = e + a - b;
          let g = f + c - d;
          let h = g + i * 2;
          let j = h - f + e;
          let k = j + g - h;
          let m = k + j - i;
          if m > 100000 {
            return base[0..0];
          }
          return base;
        }
      }
      fn main() -> i32 {
        let g = Img { w: 2, data: [1, 2, 3, 4, 5, 6] };
        let v = g.win(1);
        return v.len() + v[0] + v[1];
      }
    `;
    const compiled = compile(src, { path: "t-slice-return-owning.rho" });
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("\n"));
    assert.equal(compiled.rcVerify?.ok, true, JSON.stringify(compiled.rcVerify?.diagnostics));
    const { calls } = callsWithDefs(compiled.ir!, "Img__win");
    assert.equal(calls.length, 1, `one surviving call to Img__win: ${calls.map(callShape).join("; ")}`);
    assert.equal(calls[0]!.borrowRecv, true, "the read-only receiver rides the borrowed ABI");
    assert.deepEqual(calls[0]!.resultBorrowsArg, [0], "the receiver parameter carries the borrow mark");
    assert.equal(calls[0]!.args[0], 0, "the receiver binding's own local rides the call");
    const win = compiled.ir!.funcs.find((f) => f.name === "Img__win")!;
    assert.equal(win.params[0]!.borrowedRecv, true, "the read-only receiver enters borrowedRecv");
  });

  it("a generic-instance call with a defaulted argument carries the mark and the fill", async () => {
    // The generic call path's slice-return shape, with a trailing default
    // participating: the omitted `from` fills at the call site like a
    // written argument, and the marks ride regardless — the instance's array
    // parameter carries `resultBorrowsArg` and its temp is dup'd, at the
    // omitting call and the explicit one alike.
    const src = `
      fn mid[T](xs: Array[T], from: i32 = 1) -> Slice[T] {
        let base = xs[from..xs.len()];
        let a = xs.len();
        let b = a * 2 + from;
        let c = b - a * 3;
        let d = c + from * 4;
        let e = d - a;
        let f = e + from - b;
        let g = f + c - d;
        let h = g + a * 2;
        let j = h - f + e;
        let k = j + g - h;
        let m = k + j - from;
        if m > 100000 {
          return base[0..0];
        }
        return base;
      }
      fn main() -> i32 {
        let a = [1, 2, 3, 4];
        let b = [10, 20, 30, 40, 50, 60];
        let ma = mid(a);
        let mb = mid(b, 2);
        return ma.len() * 100 + ma[0] + mb.len() * 10 + mb[0] / 10;
      }
    `;
    // The default fill answers first: ma = a[1..4] (len 3, head 2), the
    // explicit mb = b[2..6] (len 4, head 30) -> 300 + 2 + 40 + 3.
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 345);
    assert.equal(liveObjects, 0);
    const compiled = compile(src, { path: "t-slice-return-generic-default.rho" });
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("\n"));
    assert.equal(compiled.rcVerify?.ok, true, JSON.stringify(compiled.rcVerify?.diagnostics));
    const { calls, defs } = callsWithDefs(compiled.ir!, "mid__i32");
    assert.equal(calls.length, 2, `both call sites survive to rc-insert: ${calls.map(callShape).join("; ")}`);
    for (const call of calls) {
      assert.deepEqual(
        call.resultBorrowsArg,
        [0],
        `the instance's array parameter carries the mark: ${callShape(call)}`,
      );
      assert.equal(call.args.length, 2, `the omitted default filled at the site: ${callShape(call)}`);
      // The instance's array parameter is read-only (the view roots at the
      // caller's region), so the site names the owner binding's own local
      // under borrowRecv — no dup temp rides the call.
      assert.equal(call.borrowRecv, true, `the read-only site rides the borrowed ABI: ${callShape(call)}`);
      assert.ok(
        !defs.some((d) => d.k === "dup" && d.dst === call.args[0]),
        `no dup temp feeds the owner argument: ${callShape(call)} defs ${defsShape(defs)}`,
      );
      assert.ok(!calls.some((c2) => c2 !== call && c2.args[0] === call.args[0]), "each site names its own owner binding");
    }
  });

  it("a trait method cannot return a slice: the dyn vtable carries no borrow marks (E0222)", () => {
    // The census's #1 shape, refused at the law's source: a slice returned
    // across a trait boundary would dispatch through the dyn vtable, whose
    // call_indirect carries no borrow marks — the dispatch could not tell the
    // caller which argument's region the view roots at, so the caller's
    // move/drop law could not be derived. The refusal fires at BOTH spellings
    // that would feed the vtable — the impl method's own signature and the
    // trait's requirement — and nowhere else: no cascade reaches the dyn call
    // site, because there is no lowering to protect once the signature is
    // refused. The fix the message names is the static one: a generic bound,
    // whose monomorphized call sites the slice-return law checks.
    const errs = errorsOf(`
      trait Row {
        fn row(self, i: i32) -> Slice[i32];
      }
      struct Grid { w: i32, data: Array[i32] }
      impl Row for Grid {
        fn row(self, i: i32) -> Slice[i32] {
          return self.data[i * self.w..i * self.w + self.w];
        }
      }
      fn main() -> i32 {
        let g = Grid { w: 2, data: [1, 2, 3, 4, 5, 6] };
        let d: dyn Row = g;
        let r = d.row(1);
        return r.len() * 100 + r[0] * 10 + r[1];
      }
    `);
    const hits = errs.filter((e) => e.code === "E0222");
    assert.equal(hits.length, 2, `the impl signature and the requirement refuse, nothing else: ${JSON.stringify(errs)}`);
    for (const hit of hits) {
      assert.ok(
        hit.message.includes("from a trait method"),
        `the voice names the trait surface: ${hit.message}`,
      );
      assert.ok(
        hit.message.includes("no borrow marks"),
        `the law names the vtable's missing marks: ${hit.message}`,
      );
      assert.ok(
        hit.message.includes("generic bound"),
        `the fix names the static-dispatch spelling: ${hit.message}`,
      );
    }
    assert.ok(
      !errs.some((e) => e.code !== "E0222"),
      `no cascade beyond the two signature refusals: ${JSON.stringify(errs)}`,
    );
  });

  it("a trait may declare a slice return: the refusal lives where an impl would feed the vtable", () => {
    // Declaring is legal — a trait nobody impls dispatches nothing. The law
    // refuses the first spelling that would actually put a view-returning
    // method behind a vtable: the impl (both its method signature and, at the
    // requirement's own span, the trait's).
    const src = `
      trait Row {
        fn row(self, i: i32) -> Slice[i32];
      }
      fn main() -> i32 { 0 }
    `;
    const errs = errorsOf(src);
    assert.equal(errs.length, 0, `the declaration alone checks clean: ${JSON.stringify(errs)}`);
  });

  it("a dyn dispatch may answer a value-struct group: flat results cross the vtable", async () => {
    // The sibling contrast that makes the trait refusal exactly shaped: a
    // value struct's return is one flattened word per member — no region, no
    // borrow, nothing for the indirect call to mark. It dispatches freely;
    // only the borrowing view cannot cross.
    const { ret, liveObjects } = await run(`
      value struct P { a: i32, b: i32 }
      trait Pair {
        fn pick(self, i: i32) -> P;
      }
      struct H { k: i32 }
      impl Pair for H {
        fn pick(self, i: i32) -> P {
          return P { a: self.k + i, b: self.k - i };
        }
      }
      fn main() -> i32 {
        let h = H { k: 10 };
        let d: dyn Pair = h;
        let r = d.pick(3);
        return r.a * 100 + r.b * 10;
      }
    `);
    assert.equal(ret, 1370);
    assert.equal(liveObjects, 0);
  });

  it("a dyn dispatch may answer an owning Array: ownership transfers, no marks needed", async () => {
    // The second half of the contrast: an owning return hands the caller a
    // fresh strong reference — rc-insert treats the indirect call's result as
    // owned like any call's. A view is the one return whose safety needs the
    // caller to know which argument keeps the region alive, which is the law
    // the trait surface refuses.
    const { ret, liveObjects } = await run(`
      trait Gen {
        fn gen(self, n: i32) -> Array[i32];
      }
      struct M { k: i32 }
      impl Gen for M {
        fn gen(self, n: i32) -> Array[i32] {
          let mut xs: Array[i32] = Array.new();
          let mut i = 0;
          while i < n {
            xs.push(self.k + i);
            i += 1;
          }
          return xs;
        }
      }
      fn main() -> i32 {
        let m = M { k: 5 };
        let d: dyn Gen = m;
        let xs = d.gen(3);
        return xs.len() * 100 + xs[0] * 10 + xs[2];
      }
    `);
    assert.equal(ret, 357);
    assert.equal(liveObjects, 0);
  });

  it("a method rooting at a second parameter freezes only that parameter: the receiver stays usable", async () => {
    // The false-refusal twin (the census's companion): impl bodies check
    // before free-function bodies, so this call site reads the exact owner
    // set — {xs}, not the fallback's every-owner-capable-parameter — and the
    // receiver binding is never frozen. After the call, a scalar field read
    // of the receiver and a second call rooting at a DIFFERENT array both
    // compile and run; the owner array itself stays frozen (its own twin
    // below). The checked answer: v = a[0..2] (len 2), t = win.w = 2,
    // w2 = b[1..3] (len 2, head 8).
    const { ret, liveObjects } = await run(`
      struct Win { w: i32 }
      impl Win {
        fn win(self, xs: Array[i32], i: i32) -> Slice[i32] {
          return xs[i..i + self.w];
        }
      }
      fn main() -> i32 {
        let win = Win { w: 2 };
        let a = [1, 2, 3, 4];
        let v = win.win(a, 0);
        let t = win.w;
        let mut b: Array[i32] = Array.new();
        b.push(7);
        b.push(8);
        b.push(9);
        b.push(10);
        let w2 = win.win(b, 1);
        return v.len() * 1000 + t * 100 + w2.len() * 10 + w2[0] / 7;
      }
    `);
    assert.equal(ret, 2221);
    assert.equal(liveObjects, 0);
  });

  it("a second call over the owner array still refuses: the exact freeze did not overcorrect", () => {
    // The twin's law-mate: the receiver is usable again, but the parameter
    // the view ACTUALLY roots at keeps the whole-binding freeze — a second
    // call rooting at the same array is one binding yielding two root views.
    expectError(
      "struct Win { w: i32 }\nimpl Win {\n  fn win(self, xs: Array[i32], i: i32) -> Slice[i32] {\n    return xs[i..i + self.w];\n  }\n}\nfn main() -> i32 {\n  let win = Win { w: 2 };\n  let mut a: Array[i32] = Array.new();\n  a.push(1);\n  a.push(2);\n  let v = win.win(a, 0);\n  let t = win.w;\n  let w2 = win.win(a, 1);\n  return v.len() + t + w2.len();\n}",
      "E0208",
      "moved into a slice view",
    );
  });

  it("a method rooting at the receiver freezes the receiver: a second mut call refuses", () => {
    // The exact-set freeze on the receiver itself: the view roots at
    // self.data, so the owner set is {self} and the receiver binding is the
    // one that freezes — a mutating call through it would grow or replace the
    // region under the live view. Reads of the viewed surface observe; the
    // mut call refuses.
    expectError(
      "struct Img { w: i32, data: Array[i32] }\nimpl Img {\n  fn cap(self) -> Slice[i32] {\n    return self.data[0..2];\n  }\n  fn resize(mut self, n: i32) -> i32 {\n    self.w = n;\n    return self.w;\n  }\n}\nfn main() -> i32 {\n  let mut g = Img { w: 2, data: [1, 2, 3, 4] };\n  let v = g.cap();\n  let n = g.resize(5);\n  return v.len() + n;\n}",
      "E0208",
      "moved into a slice view",
    );
  });
});

describe("slices: the move ends at the view's scope", () => {
  it("a root is usable again after the view's scope: push, write, reassign, a new root view", async () => {
    const { ret, liveObjects } = await run(`fn main() -> i32 {
  let mut xs: Array[i32] = Array.new();
  xs.push(1); xs.push(2); xs.push(3);
  {
    let s = xs[0..2];
    if s.len() != 2 { return 1; }
    if s[1] != 2 { return 2; }
  }
  // Every mutating or moving use the view's scope refused is legal again.
  xs.push(4);
  xs.set(0, 9);
  xs[1] = 8;
  // The whole-binding reassignment: no view is live, the binding is ordinary.
  xs = Array.new[i32]();
  xs.push(7);
  xs.push(8);
  let t = xs[0..2];
  return t.len() * 10 + xs.len() + t[1];
}`);
    // t = [7, 8]: len 2; xs.len() 2; t[1] = 8.
    assert.equal(ret, 30);
    assert.equal(liveObjects, 0, "the rebound binding drops exactly what it owns");
  });

  it("a use inside the view's scope still refuses with the slice law and its fix", () => {
    expectError(
      "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  let s = xs[0..1];\n  xs.push(2);\n  return s.len();\n}",
      "E0208",
      "moved into a slice view",
    );
    expectError(
      "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  let s = xs[0..1];\n  xs = Array.new();\n  return s.len();\n}",
      "E0208",
      "moved into a slice view",
    );
  });

  it("a view bound into an outer binding keeps the root silenced past the creating block", () => {
    // The outlives law makes this binding legal (the root's scope contains
    // the target's), so the silence follows the view chain's life: the
    // shallowest live view decides.
    expectError(
      "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1); xs.push(2);\n  let t: Slice[i32];\n  if true {\n    t = xs[0..2];\n  }\n  xs.push(3);\n  return 0;\n}",
      "E0208",
      "moved into a slice view",
    );
    // ...and the silence ends when THAT binding's scope ends: the function
    // body's pop. A same-scope second view still refuses first.
    expectError(
      "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1); xs.push(2);\n  let t: Slice[i32];\n  if true {\n    t = xs[0..2];\n  }\n  let u = xs[1..2];\n  return 0;\n}",
      "E0208",
      "moved into a slice view",
    );
  });

  it("a re-slice bound shallower than the root view's scope extends the silence", () => {
    expectError(
      "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1); xs.push(2); xs.push(3);\n  let t: Slice[i32];\n  {\n    let s = xs[0..3];\n    t = s[1..3];\n  }\n  xs.push(4);\n  return 0;\n}",
      "E0208",
      "moved into a slice view",
    );
  });

  it("a slice-valued call's freeze lifts at the call's scope", () => {
    const row = "fn row(xs: Array[i32], w: i32, i: i32) -> Slice[i32] {\n  return xs[i * w..i * w + w];\n}\n";
    expectError(
      row + "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  let a = row(xs, 1, 0);\n  xs.push(2);\n  return a.len();\n}",
      "E0208",
      "moved into a slice view",
    );
    // The same call inside a block: the block's pop is the view's scope.
    const compiled = compile(row + "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1); xs.push(2);\n  {\n    let a = row(xs, 1, 0);\n    if a.len() != 1 { return 1; }\n  }\n  xs.push(3);\n  let b = row(xs, 1, 1);\n  return b.len() * 10 + xs.len();\n}");
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics.map((d) => d.message)));
  });

  it("a loop body's root view un-moves per iteration shape: a body-declared owner works", async () => {
    // The loop rule keeps outer bindings refused inside the loop; a binding
    // declared in the body owns its views per iteration, and the un-move at
    // the body scope's pop is exactly the per-iteration reset.
    const { ret, liveObjects } = await run(`fn main() -> i32 {
  let mut total = 0;
  let mut k = 0;
  while k < 3 {
    let mut xs: Array[i32] = Array.new();
    xs.push(10 * k + 1);
    xs.push(10 * k + 2);
    {
      let s = xs[0..2];
      total = total * 100 + s[0] + s[1];
    }
    xs.push(3);
    total += xs.len();
    k += 1;
  }
  return total;
}`);
    // The ring per iteration (10*k+1, 10*k+2 — 1,2 then 11,12 then 21,22):
    // total = total*100 + (s0 + s1), then += the length (3) read after the
    // view's block: 3+3=6; 6*100+23+3=626; 626*100+43+3=62646.
    assert.equal(ret, 62646, `the per-iteration reset gave ${ret}`);
    assert.equal(liveObjects, 0);
  });
});

describe("slices: the unchecked hatch keeps the owner alive through a rolled loop", () => {
  // A trip count past the unroller's bound keeps the loop rolled, and the
  // hatch's owner word is a groupGet temp — no loadLocal sandwich for
  // rc-insert to cancel — so the helper calls must spell borrowRecv or every
  // iteration drops the owner and the freed block's link byte lands in the
  // data. The values below are exact, slot 0 included.
  it("a byte view's setUnchecked loop paints every slot exactly", async () => {
    const { ret, liveObjects } = await run(`fn main() -> i32 {
  let mut dst = Bytes.new();
  let mut f = 0;
  while f < 16 { dst.push(255); f += 1; }
  let mut b = dst[0..16];
  let mut i = 0;
  while i < 16 { b.setUnchecked(i, 7); i += 1; }
  let mut t = 0;
  let mut j = 0;
  while j < 16 { t += dst[j] as i32; j += 1; }
  return t;
}`);
    assert.equal(ret, 112, `the owner read back ${ret}, not sixteen 7s`);
    assert.equal(liveObjects, 0);
  });

  it("a byte view<-view copy loop carries every byte exactly", async () => {
    const { ret, liveObjects } = await run(`fn main() -> i32 {
  let mut src = Bytes.new();
  let mut k = 0;
  while k < 80 { src.push(k as byte); k += 1; }
  let mut dst = Bytes.new();
  let mut f = 0;
  while f < 64 { dst.push(255); f += 1; }
  let a = src[16..80];
  let mut b = dst[0..64];
  let mut i = 0;
  while i < 64 { b.setUnchecked(i, a.getUnchecked(i)); i += 1; }
  let mut t = 0;
  let mut j = 0;
  while j < 64 { t += b[j] as i32; j += 1; }
  return t;
}`);
    // src bytes 16..80 wrap mod 256: the window's sum is sum(16..79) = 3040.
    assert.equal(ret, 3040, `the window read back ${ret}`);
    assert.equal(liveObjects, 0);
  });

  it("an i32 view's setUnchecked/getUnchecked loop rounds every slot exactly", async () => {
    const { ret, liveObjects } = await run(`fn main() -> i32 {
  let mut arr: Array[i32] = Array.new();
  let mut f = 0;
  while f < 16 { arr.push(9); f += 1; }
  let mut b = arr[0..16];
  let mut i = 0;
  while i < 16 { b.setUnchecked(i, 5); i += 1; }
  let mut t = 0;
  let mut j = 0;
  while j < 16 { t += b.getUnchecked(j); j += 1; }
  return t;
}`);
    assert.equal(ret, 80, `the view read back ${ret}, not sixteen 5s`);
    assert.equal(liveObjects, 0);
  });
});

// The coverage-audit pins (2026-12-26): slice-law raise sites whose exact
// refusal wording no other test held — several of these fired nowhere at
// all. Each pin holds the raiser's whole message, the code, and the span
// the diagnostic points at; a wording no test pins is one refactor away
// from quietly changing what it tells the programmer.
describe("slices: the law's exact refusal voices (audit pins)", () => {
  it("slicing an ownerless expression names the statement-death law exactly", () => {
    const callSrc =
      "fn make() -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  a.push(1);\n  return a;\n}\nfn main() -> i32 {\n  let s = make()[0..1];\n  return 0;\n}";
    const at = callSrc.indexOf("= make()") + 2;
    expectExactDiag(
      callSrc,
      "E0222",
      "cannot slice this expression: a call result dies at the end of the statement; bind the region to a name and slice the binding — the view borrows the binding's scope",
      [at, at + "make()".length],
    );
    const litSrc = "fn main() -> i32 {\n  let s = [1, 2][0..1];\n  return 0;\n}";
    const litAt = litSrc.indexOf("= [1, 2]") + 2;
    expectExactDiag(
      litSrc,
      "E0222",
      "cannot slice this expression: only a named binding has a scope the view can live inside; bind the region to a name and slice the binding — the view borrows the binding's scope",
      [litAt, litAt + "[1, 2]".length],
    );
  });

  it("the field-path root law names the named-binding cure exactly", () => {
    const src =
      "struct Box { data: Array[i32] }\nfn make() -> Box {\n  return Box { data: Array.new() };\n}\nfn main() -> i32 {\n  let s = make().data[0..1];\n  return 0;\n}";
    const at = src.indexOf("= make().data") + 2;
    expectExactDiag(
      src,
      "E0222",
      "cannot slice this expression: the field path must root at a named struct binding ('root.field[a..b]') — a call result or indexed value has no owner this scope protects; bind the region to a name and slice the binding",
      [at, at + "make().data".length],
    );
  });

  it("a runtime index on a long local fixed array refuses with the honest workarounds, exactly", () => {
    const message =
      "a runtime index on '[i32; 100]' needs a receiver the compiler can address: a fixed-array field of a heap object ('box.data[i]') addresses by bounds check and arithmetic at any length, and a group of locals dispatches member-wise up to 16 elements — this receiver is a longer local group, so iterate it with 'for v in arr', move the data under a heap object, or copy it to a heap array with 'arr.toArray()'";
    const read = "fn main() -> i32 { let a: [i32; 100] = [0; 100]; let i = 3; a[i] }";
    const readAt = read.indexOf("a[i]");
    expectExactDiag(read, "E0221", message, [readAt + 2, readAt + 3]);
    const write = "fn main() -> i32 { let mut a: [i32; 100] = [0; 100]; let i = 3; a[i] = 1; 0 }";
    const writeAt = write.indexOf("a[i]");
    expectExactDiag(write, "E0221", message, [writeAt + 2, writeAt + 3]);
  });

  it("a slice exposes no fields: the surface law names every spelling the view carries", () => {
    const src =
      "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  let s = xs[0..1];\n  let x = s.ghost;\n  return 0;\n}";
    const at = src.indexOf(".ghost");
    expectExactDiag(
      src,
      "E0208",
      "a slice exposes no fields: the view's surface is 's.len()', the element spellings 's[i]' / 's[i] = v', a re-slice 's[a..b]', and 'for v in s'",
      [at + 1, at + 1 + "ghost".length],
    );
    // The method spellings the view DOES carry report through the builtin
    // method-value voice instead: `len` must be called, never referenced.
    const mval =
      "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  let s = xs[0..1];\n  let m = s.len;\n  return 0;\n}";
    const mAt = mval.indexOf(".len");
    expectExactDiag(
      mval,
      "E0231",
      "method values are not supported for built-in methods: 'len' must be called, not referenced; wrap it in a closure if you need a function value",
      [mAt + 1, mAt + 1 + "len".length],
    );
  });

  it("the slice cannot-impl law: concrete, trait and parameterized spellings each get their voice", () => {
    const concrete = "impl Slice[i32] {\n  fn get2(self) -> i32 { return 2; }\n}\nfn main() -> i32 { return 0; }";
    expectExactDiag(
      concrete,
      "E0222",
      "cannot impl for 'Slice[i32]': a slice exposes no user-method surface — the view's spellings (s.len(), s[i], s[a..b]) are the compiler's own",
      ["impl ".length, "impl ".length + "Slice[i32]".length],
    );
    const traitImpl =
      "trait Eq2 { fn eq2(self, other: Self) -> bool }\nfn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  return 0;\n}\nimpl Eq2 for Slice[i32] {\n  fn eq2(self, other: Slice[i32]) -> bool { return true; }\n}";
    const tAt = traitImpl.indexOf("for Slice[i32]") + "for ".length;
    expectExactDiag(
      traitImpl,
      "E0222",
      "cannot impl for 'Slice[i32]': a slice exposes no user-method surface — the view's spellings (s.len(), s[i], s[a..b]) are the compiler's own",
      [tAt, tAt + "Slice[i32]".length],
    );
    // The parameterized spelling never resolves (`Slice` registers no
    // generic template), and it used to answer "unknown type 'T'" — the
    // law now speaks at the header, for every spelling that names the view.
    const parameterized = "impl Slice[T] {\n  fn get2(self) -> i32 { return 2; }\n}\nfn main() -> i32 { return 0; }";
    expectExactDiag(
      parameterized,
      "E0222",
      "cannot impl for a slice type: a slice exposes no user-method surface — the view's spellings (s.len(), s[i], s[a..b]) are the compiler's own",
      ["impl ".length, "impl ".length + "Slice[T]".length],
    );

    // The FromJson contract's own collector refuses before its method-shape
    // laws: a slice joins no tree decoding. The trait lives in std/json, so
    // the probe compiles as a project over the toolchain std.
    const fromJson = [
      'import "std/json";',
      "",
      "fn main() -> i32 {",
      "  return 0;",
      "}",
      "",
      "impl json.FromJson for Slice[i32] {",
      "  fn fromJson(v: json.Json) -> Result[Slice[i32], json.JErr] {",
      '    Err(json.JErr { msg: "no", pos: 0 - 1 })',
      "  }",
      "}",
    ].join("\n");
    const result = checkProject(fromJson, {
      path: REPO_ROOT + "/slices-fromjson-probe.rho",
      resolve: resolveImport,
      scopes: [
        {
          dir: REPO_ROOT,
          dependencies: [{ name: "std", root: STD_DIR }],
        },
      ],
    });
    const hit = result.diagnostics.find(
      (d) => d.message === "cannot impl for 'Slice[i32]': a slice exposes no user-method surface",
    );
    assert.ok(
      hit !== undefined,
      `expected the FromJson slice refusal in: ${JSON.stringify(result.diagnostics)}`,
    );
    assert.equal(hit.code, "E0222", "wrong code for the FromJson slice refusal");
    const fAt = fromJson.indexOf("for Slice[i32]") + "for ".length;
    assert.equal(hit.start, fAt, "wrong span start for the FromJson slice refusal");
    assert.equal(hit.end, fAt + "Slice[i32]".length, "wrong span end for the FromJson slice refusal");
  });

  it("the packed-view creation laws refuse with the borrowing voice, exactly", () => {
    const pre = "#[repr(packed)] struct V { a: byte }\n";
    const arity = pre + "fn main() -> i32 {\n  let hdr = Bytes.new();\n  let v = V.view(hdr);\n  return 0;\n}";
    const arityAt = arity.indexOf("V.view");
    expectExactDiag(
      arity,
      "E0222",
      "'V.view' takes the Bytes it borrows and the byte offset — V.view(hdr, 0); the view reads and writes the struct's fields at their packed offsets over that region",
      [arityAt, arityAt + "V.view".length],
    );
    const nonIdent = pre + "fn main() -> i32 {\n  let v = V.view(Bytes.new(), 0);\n  return 0;\n}";
    const niAt = nonIdent.indexOf("Bytes.new(), 0");
    expectExactDiag(
      nonIdent,
      "E0222",
      "'V.view' borrows a named Bytes binding — the view holds no reference of its own, so the region needs an owner this scope protects; bind the bytes first ('let hdr = Bytes...;') and view the binding",
      [niAt, niAt + "Bytes.new()".length],
    );
    const nonBytes = pre + "fn main() -> i32 {\n  let n = 1;\n  let v = V.view(n, 0);\n  return 0;\n}";
    const nbAt = nonBytes.indexOf("V.view(") + "V.view(".length;
    expectExactDiag(
      nonBytes,
      "E0222",
      "'V.view' borrows a Bytes binding, and 'n' is a 'i32' — a view over raw bytes takes 'Bytes'; the packed struct's fields read and write the region's bytes in place",
      [nbAt, nbAt + 1],
    );
    const boxed =
      pre +
      "fn main() -> i32 {\n  let mut hdr = Bytes.new();\n  let f = fn() -> i32 {\n    hdr.push(1);\n    return 0;\n  };\n  let v = V.view(hdr, 0);\n  return f() + v.a as i32;\n}";
    const bxAt = boxed.indexOf("V.view(") + "V.view(".length;
    expectExactDiag(
      boxed,
      "E0222",
      "cannot view 'hdr' while a closure shares it: a mutably captured binding lives in a heap cell no one scope owns — take an owning snapshot first: 'let snap = hdr;' and view 'snap'",
      [bxAt, bxAt + "hdr".length],
    );
    const captured =
      pre +
      "fn main() -> i32 {\n  let hdr = Bytes.new();\n  let f = fn() -> i32 {\n    let v = V.view(hdr, 0);\n    return v.a as i32;\n  };\n  return f();\n}";
    const cpAt = captured.indexOf("V.view(") + "V.view(".length;
    expectExactDiag(
      captured,
      "E0222",
      "cannot view 'hdr' here: the view would borrow a binding a closure captures — the view needs an owner this scope protects; take an owning snapshot first: 'let snap = hdr;' and view 'snap'",
      [cpAt, cpAt + "hdr".length],
    );
    const looped =
      pre +
      "fn main() -> i32 {\n  let hdr = Bytes.new();\n  let mut n = 0;\n  while n < 3 {\n    let v = V.view(hdr, 0);\n    n += v.a as i32;\n  }\n  return n;\n}";
    const lpAt = looped.indexOf("V.view(") + "V.view(".length;
    expectExactDiag(
      looped,
      "E0222",
      "cannot view 'hdr' inside a loop; 'hdr' is declared outside the loop body and would be read again after being moved — make one root view before the loop and copy it per iteration (a view is two words, freely copied)",
      [lpAt, lpAt + "hdr".length],
    );
  });

  it("a view's field surface names the elem's fields exactly", () => {
    const src =
      "#[repr(packed)] struct V { a: byte }\nfn main() -> i32 {\n  let hdr = Bytes.new();\n  let v = V.view(hdr, 0);\n  let x = v.ghost;\n  return 0;\n}";
    const at = src.indexOf(".ghost");
    expectExactDiag(
      src,
      "E0222",
      "a 'View[V]' view exposes the 'V' fields only (its fields are 'a') — the view's own words are the representation, never surface",
      [at + 1, at + 1 + "ghost".length],
    );
  });

  it("the root's post-view refusal is exact: reads observe, mutations and moves refuse", () => {
    const src =
      "fn main() -> i32 {\n  let mut xs = Array.new[i32]();\n  xs.push(1);\n  let s = xs[0..1];\n  xs.push(2);\n  return s.len();\n}";
    const at = src.indexOf("xs.push(2)");
    expectExactDiag(
      src,
      "E0208",
      "cannot use 'xs': it was moved into a slice view and no longer accepts mutating or moving uses here — one binding yields one root view, and only reads ('xs.len()', 'xs[i]') observe it; re-slice the view ('s[a..b]') instead",
      [at, at + "xs".length],
    );
  });

  it("a multi-root binding answers the return law with its whole root set", async () => {
    // The union flows: a view bound from an `if` value carries BOTH arms'
    // roots, so a return over the binding is judged by the same facts as
    // the expression spelling — legal when every root is a parameter. The
    // caller's owner freeze covers both arguments, exactly as the direct
    // if-return spelling's does (the reads below observe; no mutation).
    const pick =
      "fn pick(c: bool, a: Array[i32], b: Array[i32]) -> Slice[i32] {\n  let s = if c { a[0..1] } else { b[0..1] };\n  return s;\n}\n";
    const { ret, liveObjects } = await run(
      pick + "fn main() -> i32 {\n  let a = [10, 20];\n  let b = [30, 40];\n  let r = pick(true, a, b);\n  return r[0] * 10 + r.len();\n}",
    );
    assert.equal(ret, 101);
    assert.equal(liveObjects, 0);
    // A root set with a local in it refuses naming that local — the same
    // voice the single-root spelling uses.
    const mixed =
      "fn pick(c: bool, a: Array[i32], b: Array[i32]) -> Slice[i32] {\n  let mut b2 = b;\n  let s = if c { a[0..1] } else { b2[0..1] };\n  return s;\n}\nfn main() -> i32 { return 0; }";
    const mAt = mixed.indexOf("return s;") + "return ".length;
    expectExactDiag(
      mixed,
      "E0222",
      "cannot return 'Slice[i32]' over the local 'b2': the binding lives in this function's own frame, and its scope ends at return — the view would dangle. The parameter law: a function may return a view only when the view's root owner is one of its PARAMETERS, whose caller argument owns the region; take the region as a parameter and slice it here",
      [mAt, mAt + 1],
    );
  });
});

describe("slices: element-kind corners", () => {
  it("for v in slice walks value-struct, inline-enum and fixed-array elements", async () => {
    const src = `
      value struct V { a: i32, b: i32 }
      enum E { A, B(i32) }
      fn main() -> i32 {
        let vs: Array[V] = [V { a: 1, b: 2 }, V { a: 3, b: 4 }, V { a: 5, b: 6 }];
        let v = vs[0..3];
        let mut vsum = 0;
        for e in v { vsum += e.a * 10 + e.b; }
        if vsum != 12 + 34 + 56 { return 1; }
        let es: Array[E] = [E.A, E.B(5), E.B(7)];
        let e = es[0..3];
        let mut esum = 0;
        for x in e {
          match x {
            E.A => { esum += 100; }
            E.B(y) => { esum += y; }
          }
        }
        if esum != 112 { return 2; }
        let fs: Array[[i32; 2]] = [[1, 2], [3, 4], [5, 6]];
        let f = fs[0..3];
        let mut fsum = 0;
        for p in f { fsum += p.0 * 10 + p.1; }
        if fsum != 12 + 34 + 56 { return 3; }
        0
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("for v in slice walks plain-struct elements, heap fields included", async () => {
    const src = `
      struct H { x: i32, y: i32 }
      struct S { tag: string, n: i32 }
      fn main() -> i32 {
        let hs: Array[H] = [H { x: 1, y: 2 }, H { x: 3, y: 4 }, H { x: 5, y: 6 }];
        let h = hs[0..3];
        let mut hsum = 0;
        for e in h { hsum += e.x * 10 + e.y; }
        if hsum != 12 + 34 + 56 { return 1; }
        let ss: Array[S] = [S { tag: "a", n: 1 }, S { tag: "b", n: 2 }, S { tag: "c", n: 3 }];
        let s = ss[0..3];
        let mut ssum = 0;
        for e in s { ssum += e.n * 10 + e.tag.len(); }
        if ssum != 11 + 21 + 31 { return 2; }
        0
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("slice read, write and compound assign on plain-struct elements stay leak-free", async () => {
    const src = `
      struct H { x: i32, y: i32 }
      impl Add for H {
        fn add(self, other: H) -> H { H { x: self.x + other.x, y: self.y + other.y } }
      }
      struct S { tag: string, n: i32 }
      impl Add for S {
        fn add(self, other: S) -> S { S { tag: self.tag + other.tag, n: self.n + other.n } }
      }
      fn main() -> i32 {
        let hs: Array[H] = [H { x: 1, y: 2 }, H { x: 3, y: 4 }, H { x: 5, y: 6 }];
        let mut h = hs[0..3];
        let r = h[1];
        if r.x != 3 || r.y != 4 { return 1; }
        h[0] = H { x: 10, y: 20 };
        h[2] += H { x: 1, y: 2 };
        let h0 = h[0];
        let h2 = h[2];
        if h0.x != 10 || h0.y != 20 || h2.x != 6 || h2.y != 8 { return 2; }
        let mut inner = h[1..3];
        let mut outer = inner[0..2];
        outer[0] += H { x: 1, y: 1 };
        if inner[0].x != 4 || h[1].y != 5 { return 3; }

        let ss: Array[S] = [S { tag: "a", n: 1 }, S { tag: "b", n: 2 }, S { tag: "c", n: 3 }];
        let mut s = ss[0..3];
        let sr = s[1];
        if sr.tag != "b" || sr.n != 2 { return 4; }
        s[0] = S { tag: "x", n: 10 };
        s[1] += S { tag: "y", n: 20 };
        let s0 = s[0];
        let s1 = s[1];
        if s0.tag != "x" || s0.n != 10 || s1.tag != "by" || s1.n != 22 { return 5; }
        let mut s2 = s[1..3];
        let mut so = s2[0..1];
        so[0] = S { tag: "z", n: 9 };
        if s[1].tag != "z" || s2[1].n != 3 { return 6; }
        0
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("slice write and compound on group elements keep the borrowed owner alive", async () => {
    const src = `
      value struct V { a: i32, b: i32 }
      impl Add for V {
        fn add(self, other: V) -> V { V { a: self.a + other.a, b: self.b + other.b } }
      }
      enum E { A, B(i32) }
      fn main() -> i32 {
        // Value-struct elements: the write must not free the array behind
        // the view (the corruption answered 20 and read the free-list link
        // as the second element's first word).
        let vs: Array[V] = [V { a: 1, b: 2 }, V { a: 3, b: 4 }];
        let mut v = vs[0..2];
        v[0] = V { a: 10, b: 20 };
        let r = v[0];
        if r.a * 100 + r.b != 1020 { return 1; }
        let r1 = v[1];
        if r1.a != 3 || r1.b != 4 { return 2; }
        v[1] += V { a: 1, b: 1 };
        let r2 = v[1];
        if r2.a != 4 || r2.b != 5 { return 3; }
        v.setUnchecked(0, V { a: 7, b: 8 });
        let ru = v.getUnchecked(0);
        if ru.a != 7 || ru.b != 8 { return 4; }

        // Inline-enum elements.
        let es: Array[E] = [E.A, E.B(5)];
        let mut e = es[0..2];
        e[0] = E.B(9);
        let x0 = match e[0] { E.A => 0, E.B(n) => n };
        if x0 != 9 { return 5; }
        let x1 = match e[1] { E.A => 100, E.B(n) => n };
        if x1 != 5 { return 6; }
        e[1] = E.A;
        let x2 = match e[1] { E.A => 100, E.B(n) => n };
        if x2 != 100 { return 7; }
        e.setUnchecked(0, E.B(11));
        let x3 = match e.getUnchecked(0) { E.A => 0, E.B(n) => n };
        if x3 != 11 { return 8; }

        // Fixed-array elements.
        let fs: Array[[i32; 2]] = [[1, 2], [3, 4]];
        let mut f = fs[0..2];
        f[0] = [10, 20];
        let p0 = f[0];
        if p0.0 * 100 + p0.1 != 1020 { return 9; }
        let p1 = f[1];
        if p1.0 != 3 || p1.1 != 4 { return 10; }
        f.setUnchecked(1, [5, 6]);
        let pu = f.getUnchecked(1);
        if pu.0 * 10 + pu.1 != 56 { return 11; }
        0
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("slice reads and slice-of-slice walk group elements", async () => {
    const src = `
      value struct V { a: i32, b: i32 }
      enum E { A, B(i32) }
      fn main() -> i32 {
        let vs: Array[V] = [V { a: 1, b: 2 }, V { a: 3, b: 4 }, V { a: 5, b: 6 }];
        let v = vs[0..3];
        let v1 = v[1];
        if v1.a != 3 || v1.b != 4 { return 1; }
        let vw = v[1..3];
        let vw0 = vw[0];
        if vw0.a != 3 || vw0.b != 4 { return 2; }

        let es: Array[E] = [E.A, E.B(5), E.B(7)];
        let e = es[0..3];
        match e[1] {
          E.A => { return 3; }
          E.B(x) => { if x != 5 { return 4; } }
        }
        let ew = e[1..3];
        match ew[1] {
          E.A => { return 5; }
          E.B(x) => { if x != 7 { return 6; } }
        }

        let fs: Array[[i32; 2]] = [[1, 2], [3, 4], [5, 6]];
        let f = fs[0..3];
        let f1 = f[1];
        if f1.0 != 3 || f1.1 != 4 { return 7; }
        let fw = f[1..3];
        let fw0 = fw[0];
        if fw0.0 != 3 || fw0.1 != 4 { return 8; }
        0
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });
});


describe("generic slice-returning callees inside generic bodies (the pending-drain law)", () => {
  // A generic body calling a generic slice-returning function used to
  // re-enter the pending-instance drain from `recordSliceCallResult` and
  // overflow the JS stack: the nested drain started from the head of the
  // queue and re-checked the instance whose body was on the stack. The
  // queue's per-entry in-flight marks make the drain re-entrant; these pins
  // hold the compile-and-run shapes and the order independence.
  it("a generic function calling a generic slice-returning function compiles and runs", async () => {
    const source = `
      fn sliceOf[T](xs: Array[T]) -> Slice[T] { return xs[0..xs.len()]; }
      fn first[T](xs: Array[T]) -> i32 {
        let s = sliceOf(xs);
        return s.len();
      }
      fn main() -> i32 {
        let xs: Array[i32] = Array.new(3, 4);
        return first(xs);
      }
    `;
    const { ret, liveObjects } = await run(source);
    assert.equal(ret, 3);
    assert.equal(liveObjects, 0);
  });

  it("a generic wrapper returning Slice[T] through another generic slice-returning callee compiles and runs", async () => {
    const source = `
      fn tail[T](xs: Array[T]) -> Slice[T] { return xs[1..xs.len()]; }
      fn wrapper[T](xs: Array[T]) -> Slice[T] { return tail(xs); }
      fn main() -> i32 {
        let xs: Array[i32] = Array.new(4, 7);
        let s = wrapper(xs);
        return s.len() * 10 + s[0];
      }
    `;
    const { ret, liveObjects } = await run(source);
    assert.equal(ret, 37);
    assert.equal(liveObjects, 0);
  });

  it("the generic caller and callee declaration order does not matter", async () => {
    const callerFirst = `
      fn main() -> i32 {
        let xs: Array[i32] = Array.new(3, 5);
        return first(xs);
      }
      fn first[T](xs: Array[T]) -> i32 {
        let s = sliceOf(xs);
        return s.len();
      }
      fn sliceOf[T](xs: Array[T]) -> Slice[T] { return xs[0..xs.len()]; }
    `;
    const calleeLast = `
      fn sliceOf[T](xs: Array[T]) -> Slice[T] { return xs[0..xs.len()]; }
      fn first[T](xs: Array[T]) -> i32 {
        let s = sliceOf(xs);
        return s.len();
      }
      fn main() -> i32 {
        let xs: Array[i32] = Array.new(3, 5);
        return first(xs);
      }
    `;
    for (const source of [callerFirst, calleeLast]) {
      const { ret, liveObjects } = await run(source);
      assert.equal(ret, 3);
      assert.equal(liveObjects, 0);
    }
  });

  it("two slice calls on one binding inside a generic body still refuse E0208", () => {
    const source = `
      fn sliceOf[T](xs: Array[T]) -> Slice[T] { return xs[0..xs.len()]; }
      fn two[T](xs: Array[T]) -> i32 {
        let a = sliceOf(xs);
        let b = sliceOf(xs);
        return a.len() + b.len();
      }
      fn main() -> i32 {
        let xs: Array[i32] = Array.new(3, 4);
        return two(xs);
      }
    `;
    const compiled = compile(source, { path: "t-generic-slice-two.rho" });
    assert.equal(compiled.ok, false, "two root views over one binding refuse");
    assert.ok(
      compiled.diagnostics.some(
        (d) => d.code === "E0208" && d.message.includes("one binding yields one root view"),
      ),
      JSON.stringify(compiled.diagnostics.map((d) => [d.code, d.message])),
    );
  });
});

describe("slices: the value-channel escape law (E0222)", () => {
  // The law: a slice value carried out of the block that owns its root — an
  // if/else join, an `if let` join, a match join, a bare block expression's
  // value, or a loop's break value — must root at bindings of the receiving
  // scope or shallower. The view holds no reference of its own: the block's
  // own bindings die when the expression ends, and the value borrowed
  // outward would read freed cells (the ndarray lane's matvec read a
  // materialized copy's buffer after the arm that owned it ended). Every
  // refusal names the owning block, the escaping root binding and the borrow
  // law; every twin keeps the slice's use inside the owner's block or roots
  // the value at storage declared outside it.

  it("the ndarray shape refuses: an if/else arm hands a block-local's slice to a fn-scope let", () => {
    const errs = errorsOf(`
      fn pick(flag: bool) -> i32 {
        let mut keep: Array[i32] = Array.new();
        keep.push(7);
        keep.push(8);
        let w: Slice[i32] = if flag {
          let mut storage: Array[i32] = Array.new();
          storage.push(10);
          storage.push(20);
          storage.push(30);
          storage[0..3]
        } else {
          keep[0..2]
        };
        let mut total = 0;
        let mut i = 0;
        while i < w.len() {
          total += w[i];
          i += 1;
        }
        return total;
      }
      fn main() -> i32 {
        pick(true)
      }
    `);
    const hit = errs.find(
      (e) => e.code === "E0222" && e.message.includes("cannot carry this slice value out of its block"),
    );
    assert.ok(hit !== undefined, `expected the escape refusal, got: ${JSON.stringify(errs)}`);
    assert.ok(hit.message.includes("'storage'"), `the refusal names the escaping root: ${hit.message}`);
    assert.ok(hit.message.includes("if/else"), `the refusal names the owning block: ${hit.message}`);
    assert.ok(
      hit.message.includes("a slice borrows the owner's buffer, and the borrow may not outlive the owner's scope"),
      `the refusal states the borrow law: ${hit.message}`,
    );
  });

  it("the same shape through a call argument refuses: the owner dies before the callee runs", () => {
    expectE0217(
      "fn take(v: Slice[i32]) -> i32 { return v.len(); }\n" +
        "fn pick(flag: bool) -> i32 {\n" +
        "  return take(if flag {\n" +
        "    let mut storage: Array[i32] = Array.new();\n" +
        "    storage.push(1);\n" +
        "    storage[0..1]\n" +
        "  } else {\n" +
        "    let mut keep: Array[i32] = Array.new();\n" +
        "    keep.push(2);\n" +
        "    keep[0..1]\n" +
        "  });\n" +
        "}\n" +
        "fn main() -> i32 { pick(true) }",
      "cannot carry this slice value out of its block",
    );
  });

  it("a match arm's payload view refuses: the arm's binding dies when the match ends", () => {
    const errs = errorsOf(`
      fn fresh() -> Array[i32] {
        let mut v: Array[i32] = Array.new();
        v.push(10);
        v.push(20);
        return v;
      }
      fn pick() -> i32 {
        let mut keep: Array[i32] = Array.new();
        keep.push(1);
        keep.push(2);
        let source: Result[Array[i32], i32] = Ok(fresh());
        let w: Slice[i32] = match source {
          Ok(v) => v[0..2],
          Err(_) => keep[0..2],
        };
        return w.len();
      }
      fn main() -> i32 {
        pick()
      }
    `);
    const hit = errs.find(
      (e) => e.code === "E0222" && e.message.includes("cannot carry this slice value out of its block"),
    );
    assert.ok(hit !== undefined, `expected the escape refusal, got: ${JSON.stringify(errs)}`);
    assert.ok(hit.message.includes("'v'"), `the refusal names the arm's root: ${hit.message}`);
    assert.ok(hit.message.includes("match"), `the refusal names the match: ${hit.message}`);
  });

  it("an if let arm's payload view refuses the same way", () => {
    expectE0217(
      "fn fresh() -> Array[i32] {\n" +
        "  let mut v: Array[i32] = Array.new();\n" +
        "  v.push(10);\n" +
        "  return v;\n" +
        "}\n" +
        "fn pick() -> i32 {\n" +
        "  let source: Result[Array[i32], i32] = Ok(fresh());\n" +
        "  let mut keep: Array[i32] = Array.new();\n" +
        "  keep.push(1);\n" +
        "  keep.push(2);\n" +
        "  let w: Slice[i32] = if let Ok(v) = source {\n" +
        "    v[0..1]\n" +
        "  } else {\n" +
        "    keep[0..2]\n" +
        "  };\n" +
        "  return w.len();\n" +
        "}\n" +
        "fn main() -> i32 { pick() }",
      "cannot carry this slice value out of its block",
    );
  });

  it("a bare block expression's value rooted at a block-local refuses", () => {
    expectE0217(
      "fn pick() -> i32 {\n" +
        "  let w: Slice[i32] = {\n" +
        "    let mut storage: Array[i32] = Array.new();\n" +
        "    storage.push(4);\n" +
        "    storage[0..1]\n" +
        "  };\n" +
        "  return w.len();\n" +
        "}\n" +
        "fn main() -> i32 { pick() }",
      "cannot carry this slice value out of its block",
    );
  });

  it("a loop's break value rooted at the body's local refuses", () => {
    const errs = errorsOf(`
      fn pick() -> i32 {
        let w: Slice[i32] = loop {
          let mut storage: Array[i32] = Array.new();
          storage.push(9);
          break storage[0..1];
        };
        return w.len();
      }
      fn main() -> i32 {
        pick()
      }
    `);
    const hit = errs.find(
      (e) => e.code === "E0222" && e.message.includes("cannot hand this slice value out of the loop"),
    );
    assert.ok(hit !== undefined, `expected the break-value refusal, got: ${JSON.stringify(errs)}`);
    assert.ok(hit.message.includes("'storage'"), `the refusal names the body's root: ${hit.message}`);
  });

  it("a diverging arm skips its chain: the surviving arm's deep root still refuses", () => {
    // The else arm returns, so the if's value is the then arm's — whose
    // slice roots at the then block's own local. The join law reads the
    // surviving arm's chain alone.
    expectE0217(
      "fn pick(flag: bool) -> i32 {\n" +
        "  let w: Slice[i32] = if flag {\n" +
        "    let mut storage: Array[i32] = Array.new();\n" +
        "    storage.push(1);\n" +
        "    storage[0..1]\n" +
        "  } else {\n" +
        "    return 0;\n" +
        "  };\n" +
        "  return w.len();\n" +
        "}\n" +
        "fn main() -> i32 { pick(true) }",
      "cannot carry this slice value out of its block",
    );
  });

  it("within-block use keeps compiling and runs clean: the view never leaves its owner's block", async () => {
    // The ndarray cure's shape: the materialized copy stays in the block
    // that owns it, the GEMM-shaped call borrows the view INSIDE that block.
    const r = await run(`
      fn take(v: Slice[i32]) -> i32 {
        let mut total = 0;
        let mut i = 0;
        while i < v.len() {
          total += v[i];
          i += 1;
        }
        return total;
      }
      fn pick(flag: bool) -> i32 {
        let mut keep: Array[i32] = Array.new();
        keep.push(7);
        keep.push(8);
        keep.push(9);
        return if flag {
          let mut storage: Array[i32] = Array.new();
          storage.push(10);
          storage.push(20);
          storage.push(30);
          take(storage[0..3])
        } else {
          take(keep[0..2])
        };
      }
      fn main() -> i32 {
        print(pick(true));
        print(pick(false));
        0
      }
    `);
    assert.equal(r.stdout, "6015");
    assert.equal(r.ret, 0);
    assert.equal(r.liveObjects, 0);
  });

  it("an if/else value rooted at fn storage on both arms keeps compiling and runs clean", async () => {
    // matvec's hoisted spelling: the materialized storage binds at function
    // scope, the strided corner arms both view THAT — the value crossing the
    // join roots at the receiving scope.
    const r = await run(`
      fn take(v: Slice[i32]) -> i32 {
        let mut total = 0;
        let mut i = 0;
        while i < v.len() {
          total += v[i];
          i += 1;
        }
        return total;
      }
      fn pick(flag: bool) -> i32 {
        let mut keep: Array[i32] = Array.new();
        keep.push(10);
        keep.push(20);
        keep.push(30);
        let w: Slice[i32] = if flag {
          keep[0..3]
        } else {
          keep[1..3]
        };
        return take(w);
      }
      fn main() -> i32 {
        print(pick(true));
        print(pick(false));
        0
      }
    `);
    assert.equal(r.stdout, "6050");
    assert.equal(r.ret, 0);
    assert.equal(r.liveObjects, 0);
  });

  it("a match value rooted at fn storage on every arm keeps compiling and runs clean", async () => {
    const r = await run(`
      fn take(v: Slice[i32]) -> i32 {
        let mut total = 0;
        let mut i = 0;
        while i < v.len() {
          total += v[i];
          i += 1;
        }
        return total;
      }
      fn pick(which: i32) -> i32 {
        let mut keep: Array[i32] = Array.new();
        keep.push(1);
        keep.push(2);
        keep.push(3);
        let w: Slice[i32] = match which {
          0 => keep[0..1],
          _ => keep[1..3],
        };
        return take(w);
      }
      fn main() -> i32 {
        print(pick(0));
        print(pick(1));
        0
      }
    `);
    assert.equal(r.stdout, "15");
    assert.equal(r.ret, 0);
    assert.equal(r.liveObjects, 0);
  });

  it("a loop break handing out a fn-scope re-slice keeps compiling and runs clean", async () => {
    const r = await run(`
      fn take(v: Slice[i32]) -> i32 {
        let mut total = 0;
        let mut i = 0;
        while i < v.len() {
          total += v[i];
          i += 1;
        }
        return total;
      }
      fn pick() -> i32 {
        let mut keep: Array[i32] = Array.new();
        keep.push(5);
        keep.push(6);
        let root = keep[0..2];
        let w: Slice[i32] = loop {
          break root[1..2];
        };
        return take(w);
      }
      fn main() -> i32 {
        print(pick());
        0
      }
    `);
    assert.equal(r.stdout, "6");
    assert.equal(r.ret, 0);
    assert.equal(r.liveObjects, 0);
  });

  it("a block expression viewing fn storage keeps compiling and runs clean", async () => {
    const r = await run(`
      fn take(v: Slice[i32]) -> i32 {
        let mut total = 0;
        let mut i = 0;
        while i < v.len() {
          total += v[i];
          i += 1;
        }
        return total;
      }
      fn pick() -> i32 {
        let mut keep: Array[i32] = Array.new();
        keep.push(3);
        keep.push(4);
        let total = {
          let w = keep[0..2];
          take(w)
        };
        return total;
      }
      fn main() -> i32 {
        print(pick());
        0
      }
    `);
    assert.equal(r.stdout, "7");
    assert.equal(r.ret, 0);
    assert.equal(r.liveObjects, 0);
  });

  it("an if/else value over fn PARAMETER views keeps compiling: the caller owns the region", async () => {
    // The parameter is the free crossing — both arms rooted at parameters
    // resolve shallow against the join.
    const r = await run(`
      fn take(v: Slice[i32]) -> i32 {
        let mut total = 0;
        let mut i = 0;
        while i < v.len() {
          total += v[i];
          i += 1;
        }
        return total;
      }
      fn pick(a: Slice[i32], b: Slice[i32], flag: bool) -> i32 {
        let w: Slice[i32] = if flag {
          a[0..2]
        } else {
          b[0..2]
        };
        return take(w);
      }
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(10);
        xs.push(20);
        xs.push(30);
        let mut ys: Array[i32] = Array.new();
        ys.push(1);
        ys.push(2);
        let ra = xs[0..3];
        let rb = ys[0..2];
        print(pick(ra, rb, true));
        print(pick(ra, rb, false));
        0
      }
    `);
    assert.equal(r.stdout, "303");
    assert.equal(r.ret, 0);
    assert.equal(r.liveObjects, 0);
  });

  it("a diverging arm is honest: the surviving shallow arm keeps compiling", async () => {
    // The then arm returns; the else arm's view roots at fn storage — the
    // join's value is the else arm's and it resolves shallow. (The reverse
    // arm order — the deep arm surviving — refuses; pinned above.)
    const { ret } = await run(`
      fn pick(flag: bool) -> i32 {
        let mut keep: Array[i32] = Array.new();
        keep.push(8);
        keep.push(9);
        let w: Slice[i32] = if flag {
          return 0;
        } else {
          keep[0..2]
        };
        let mut total = 0;
        let mut i = 0;
        while i < w.len() {
          total += w[i];
          i += 1;
        }
        return total;
      }
      fn main() -> i32 {
        pick(false)
      }
    `);
    assert.equal(ret, 17);
  });
});
