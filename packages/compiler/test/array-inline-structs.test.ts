import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";
import { groupArrayLayout, layoutFromWidths } from "../src/grouparray.js";
import type { IrInstr, IrModule } from "../src/ir.js";
import type { RhoType, WasmVal } from "../src/types.js";

function errorsOf(source: string): { code: string; message: string }[] {
  return check(source)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

/** Compile and run main through the text host, with the RC balance verified. */
async function run(source: string, path = "test-array-inline-structs.rho"): Promise<{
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

/** Every `rho_alloc` / `rho_raw_alloc` call site the walk finds (the scan the zero-alloc pin counts). */
function allocCalls(ir: IrModule, fnName: string): { inLoop: number; total: number } {
  let inLoop = 0;
  let total = 0;
  const isAlloc = (ins: IrInstr): boolean =>
    ins.k === "call" &&
    ((ins as { func?: string }).func === "rho_alloc" || (ins as { func?: string }).func === "rho_raw_alloc");
  const key = "body";
  const walk = (instrs: IrInstr[], insideLoop: boolean): void => {
    for (const ins of instrs) {
      if (isAlloc(ins)) {
        total++;
        if (insideLoop) inLoop++;
      }
      const sub = (ins as unknown as Record<string, IrInstr[] | undefined>)[key];
      if (sub !== undefined) walk(sub, insideLoop || ins.k === "while");
    }
  };
  const fn = ir.funcs.find((f) => f.name === fnName);
  if (fn !== undefined) walk(fn.body, false);
  return { inLoop, total };
}

describe("inline value-struct arrays: the surface", () => {
  it("get/set/push/pop copy field-wise and the run stays leak-free", async () => {
    const src = `
      value struct Vec2 { x: f32, y: f32 }
      fn main() -> i32 {
        let mut ps: Array[Vec2] = [Vec2 { x: 1.0, y: 2.0 }, Vec2 { x: 3.0, y: 4.0 }];
        ps.push(Vec2 { x: 5.0, y: 6.0 });
        if ps.len() != 3 { return 1; }
        let p0 = ps.get(0);
        if p0.x != 1.0 || p0.y != 2.0 { return 2; }
        ps.set(0, Vec2 { x: 10.0, y: 20.0 });
        let q = ps.get(0);
        if q.x != 10.0 || q.y != 20.0 { return 3; }
        let last = ps.pop();
        if last.x != 5.0 || last.y != 6.0 || ps.len() != 2 { return 4; }
        // The discarded pop still retires the element (len drops).
        ps.pop();
        if ps.len() != 1 { return 5; }
        return 0;
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("insert slides the tail up, removeAt slides it down, both leak-free", async () => {
    const src = `
      value struct P { a: i32, b: i32 }
      fn eq(p: P, q: P) -> bool { p.a == q.a && p.b == q.b }
      fn main() -> i32 {
        let mut ps: Array[P] = [P { a: 1, b: 1 }, P { a: 3, b: 3 }];
        ps.insert(1, P { a: 2, b: 2 });
        if ps.len() != 3 { return 1; }
        if !eq(ps.get(1), P { a: 2, b: 2 }) { return 2; }
        if !eq(ps.get(2), P { a: 3, b: 3 }) { return 3; }
        let gone = ps.removeAt(0);
        if !eq(gone, P { a: 1, b: 1 }) { return 4; }
        if ps.len() != 2 || !eq(ps.get(0), P { a: 2, b: 2 }) { return 5; }
        return 0;
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("indexOf and contains answer the structural equality", async () => {
    const src = `
      value struct P { a: i32, b: i64 }
      fn main() -> i32 {
        let ps: Array[P] = [P { a: 1, b: 1 }, P { a: 2, b: 2 }, P { a: 3, b: 3 }];
        if ps.indexOf(P { a: 2, b: 2 }) != 1 { return 1; }
        if ps.indexOf(P { a: 9, b: 9 }) != -1 { return 2; }
        if !ps.contains(P { a: 3, b: 3 }) { return 3; }
        if ps.contains(P { a: 1, b: 9 }) { return 4; }
        return 0;
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("== compares element-wise structurally", async () => {
    const src = `
      value struct P { a: i32, b: i32 }
      fn main() -> i32 {
        let a: Array[P] = [P { a: 1, b: 2 }, P { a: 3, b: 4 }];
        let b: Array[P] = [P { a: 1, b: 2 }, P { a: 3, b: 4 }];
        let c: Array[P] = [P { a: 1, b: 2 }, P { a: 3, b: 5 }];
        let d: Array[P] = [P { a: 1, b: 2 }];
        if !(a == b) { return 1; }
        if a == c { return 2; }
        if a == d { return 3; }
        if a != b { return 4; }
        return 0;
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("for-in copies each iteration; writing through the copy does not alias the array", async () => {
    const src = `
      value struct P { a: i32, b: i32 }
      fn main() -> i32 {
        let ps: Array[P] = [P { a: 1, b: 1 }, P { a: 2, b: 2 }];
        let mut sum = 0;
        for p in ps {
          sum += p.a * 10 + p.b;
        }
        if sum != 33 { return 1; }
        // The loop variable is a fresh copy per iteration: writing through a
        // mut binding copy never aliases the array's own buffer.
        for p in ps {
          let mut scratch = p;
          scratch.a = 99;
          if scratch.a != 99 { return 2; }
        }
        if ps.get(0).a != 1 || ps.get(1).a != 2 { return 3; }
        return 0;
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("the constructors fill member-wise: Array.new(n, v), Array.new(n, fn), Array.new(n)", async () => {
    const src = `
      value struct P { a: i32, b: i32 }
      fn main() -> i32 {
        let fill = Array.new(3, P { a: 7, b: -2 });
        if fill.len() != 3 { return 1; }
        let f2 = fill.get(2);
        if f2.a != 7 || f2.b != -2 { return 2; }
        let tab = Array.new(4, fn(i) => P { a: i, b: i * i });
        let t3 = tab.get(3);
        if t3.a != 3 || t3.b != 9 { return 3; }
        let mut empty: Array[P] = Array.new(0);
        if empty.len() != 0 { return 4; }
        empty.push(P { a: 1, b: 1 });
        if empty.len() != 1 { return 5; }
        return 0;
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("array literals and a [T; N].toArray() round trip carry the group element", async () => {
    const src = `
      value struct P { a: i32, b: i32 }
      fn main() -> i32 {
        let mut ps: Array[P] = [];
        ps.push(P { a: 1, b: 2 });
        ps.push(P { a: 3, b: 4 });
        if ps.len() != 2 || ps.get(1).b != 4 { return 1; }
        let fix: [P; 2] = [P { a: 8, b: 9 }, P { a: 1, b: 1 }];
        let heap = fix.toArray();
        if heap.len() != 2 { return 2; }
        let h1 = heap.get(1);
        if h1.a != 1 || h1.b != 1 { return 3; }
        return 0;
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("a fixed-array element rides the array inline; nested groups flatten", async () => {
    const src = `
      fn main() -> i32 {
        let mut m: Array[[i32; 2]] = [[1, 2], [3, 4], [5, 6]];
        let e = m.get(1);
        if e.0 != 3 || e.1 != 4 { return 1; }
        m.set(2, [7, 8]);
        let f = m.get(2);
        if f.0 != 7 || f.1 != 8 { return 2; }
        if m.len() != 3 { return 3; }
        return 0;
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("mixed-width members store at their aligned offsets and read back bit-exact", async () => {
    const src = `
      value struct Mixed { a: i32, b: i64, c: f32 }
      fn main() -> i32 {
        let mut ms: Array[Mixed] = [Mixed { a: 1, b: 2, c: 3.5 }, Mixed { a: -1, b: -2, c: -3.5 }];
        ms.push(Mixed { a: 100, b: 200, c: 0.25 });
        let m = ms.get(1);
        if m.a != -1 || m.b != -2 { return 1; }
        let n = ms.get(2);
        if n.a != 100 || n.b != 200 { return 2; }
        let c0 = ms.get(0);
        let want1: f32 = 3.5;
        let want2: f32 = 0.25;
        if c0.c.toBits() != want1.toBits() { return 3; }
        if n.c.toBits() != want2.toBits() { return 4; }
        return 0;
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("a slice view over the inline array reads and iterates member-wise", async () => {
    const src = `
      value struct P { a: i32, b: i32 }
      fn main() -> i32 {
        let ps: Array[P] = [P { a: 1, b: 1 }, P { a: 2, b: 2 }, P { a: 3, b: 3 }];
        let view: Slice[P] = ps[1..3];
        if view.len() != 2 { return 1; }
        let v0 = view[0];
        if v0.a != 2 { return 2; }
        let mut sum = 0;
        for p in view {
          sum += p.a;
        }
        if sum != 5 { return 3; }
        return 0;
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("push growth past the starter keeps every element readable", async () => {
    const src = `
      value struct P { a: i32, b: i64 }
      fn main() -> i32 {
        let mut ps: Array[P] = [];
        let mut k = 0;
        while k < 100 {
          ps.push(P { a: k, b: k as i64 * 2 });
          k += 1;
        }
        if ps.len() != 100 { return 1; }
        let mut i = 0;
        while i < 100 {
          let p = ps.get(i);
          if p.a != i || p.b != i as i64 * 2 { return 2; }
          i += 1;
        }
        return 0;
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });
});

describe("inline value-struct arrays: the zero-alloc law", () => {
  it("a particle loop over Array[Vec2] allocates nothing per frame (IR scan)", async () => {
    const src = `
      value struct Vec2 { x: f32, y: f32 }
      fn step(p: Vec2) -> Vec2 {
        Vec2 { x: p.x + p.y * 0.016, y: p.y - 0.5 }
      }
      fn main() -> i32 {
        let mut ps: Array[Vec2] = Array.new(64, Vec2 { x: 0.0, y: 1.0 });
        let mut frame = 0;
        while frame < 60 {
          let mut i = 0;
          while i < ps.len() {
            ps.set(i, step(ps.get(i)));
            i += 1;
          }
          frame += 1;
        }
        let last = ps.get(63);
        if last.y > 0.0 { return 1; }
        return 0;
      }
    `;
    const compiled = compile(src, { path: "array-inline-particles.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.ir !== undefined);
    const counts = allocCalls(compiled.ir, "main");
    assert.equal(
      counts.inLoop,
      0,
      `the per-frame loop body must hold no rho_alloc sites, got ${counts.inLoop}`,
    );
    // The frame loop's only allocations happened at construction (the fill).
    const { ret, liveObjects } = await run(src, "array-inline-particles.rho");
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });
});

describe("inline value-struct arrays: the layout law", () => {
  it("the suffix, offsets and stride derive from the flat member widths", () => {
    const f32t: RhoType = { kind: "prim", name: "f32", wasm: "f32", heap: false };
    const i32t: RhoType = { kind: "prim", name: "i32", wasm: "i32", heap: false };
    const i64t: RhoType = { kind: "prim", name: "i64", wasm: "i64", heap: false };
    const word = groupArrayLayout({ kind: "array", elem: i32t } as RhoType);
    assert.equal(word, undefined, "scalar elements keep the scalar families");
    // A group's layout object comes from the checker's own types; the pure
    // width law is pinned through the exported helper on synthesized widths.
    const vec = layoutOfWidths([f32t.wasm, f32t.wasm]);
    assert.equal(vec.suffix, "gff");
    assert.deepEqual(vec.members, [{ wasm: "f32", offset: 0 }, { wasm: "f32", offset: 4 }]);
    assert.equal(vec.stride, 8);
    const mixed = layoutOfWidths(["i32", "i64", "f32"]);
    assert.deepEqual(mixed.members, [{ wasm: "i32", offset: 0 }, { wasm: "i64", offset: 8 }, { wasm: "f32", offset: 16 }]);
    assert.equal(mixed.stride, 24);
    const wide = layoutOfWidths(["i64", "i64"]);
    assert.equal(wide.stride, 16);
    const one = layoutOfWidths(["i64"]);
    assert.equal(one.stride, 8);
  });
});

describe("inline value-struct arrays: the refusals keep their named reasons", () => {
  it("a Map value side refuses the value struct (E0214, the carrier named)", () => {
    const errs = errorsOf(`
      value struct Vec2 { x: f32, y: f32 }
      fn main() -> i32 {
        let m: Map[i32, Vec2] = Map.new();
        return 0;
      }
    `);
    const hit = errs.find((e) => e.code === "E0214" && e.message.includes("collections cannot hold 'Vec2'"));
    assert.ok(hit !== undefined, `expected the Map-values refusal, got: ${JSON.stringify(errs)}`);
    assert.ok(hit!.message.includes("collection slots are reference-sized words"));
    assert.ok(hit!.message.includes("use a plain struct, or store the fields separately"));
  });

  it("a payload-less inline enum rides the array slot (the element law's lift)", async () => {
    // The item-63 element law: an inline enum rides the group array under
    // the same packed-element layout a value struct does (the tag word is
    // member 0 of the same flat list), so the old E0223
    // collection-element refusal turned into acceptance.
    const src = `
      enum E { A, B }
      fn main() -> i32 {
        let mut es: Array[E] = [E.A, E.B, E.A];
        es.set(1, E.A);
        let mut b = 0;
        for v in es {
          match v { E.A => { b += 1; } E.B => { b += 10; } }
        }
        if b != 3 { return 1; }
        return 0;
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0, "the element reads retire; the array dies at scope end");
  });

  it("a slice element still refuses (a view cannot ride a slot it would outlive)", () => {
    const errs = errorsOf(`
      fn main() -> i32 {
        let ss: Array[Slice[i32]] = [];
        return 0;
      }
    `);
    const hit = errs.find((e) => e.code === "E0216");
    assert.ok(hit !== undefined, `expected the slice-element refusal, got: ${JSON.stringify(errs)}`);
  });

  it("V128 still refuses every collection slot", () => {
    const errs = errorsOf(`
      fn main() -> i32 {
        let vs: Array[V128] = [];
        return 0;
      }
    `);
    const hit = errs.find((e) => e.code === "E0214" && e.message.includes("Array[V128] elements"));
    assert.ok(hit !== undefined, `expected the V128 refusal, got: ${JSON.stringify(errs)}`);
  });
});

function layoutOfWidths(widths: string[]): { suffix: string; members: { wasm: string; offset: number }[]; stride: number } {
  // The layout is a pure function of the flat widths — the same law the
  // lowering (from the element type) and the emitter (from the parsed
  // helper name) share.
  return layoutFromWidths(widths as WasmVal[]);
}
