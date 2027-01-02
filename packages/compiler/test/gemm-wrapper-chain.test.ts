import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { existsSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, instantiateRho, type IrInstr, type ProjectOptions } from "../src/index.js";
type ProjectScope = NonNullable<ProjectOptions["scopes"]>[number];

/**
 * The mixed-precision GEMM rows' wrapper-chain pin — the census's top
 * non-promise gaps held to their abstraction-free truth.
 *
 * lab/results/numerics-census.json files `kernels/mixed.gemmI8-i8`
 * (mixedFraction:wasmtime 14.277, v8 9.8035) and
 * `kernels/mixed.gemmI16-i16` (13.5968 / 7.9693) under the wrapper-chain
 * gap — "the library call's own overhead … a core call the inliner
 * declined — the row's library arm reads above its in-driver plain-loop
 * twin". On the substrate the wrapper chain carries NO such overhead
 * today, and this pin holds the facts the filing's law reads:
 *
 *  - the chain is direct calls: `gemmI8Into` enters the monomized walk
 *    (`gemmSmallInto__i8`) directly — no intermediate frame;
 *  - the SmallInt trait leaves (`i8__loadSmall`, `i8__storeSmall`, and
 *    the i16 twins) make zero calls from the walk: the monomorphized
 *    trait-method leaf inlines flat at its call sites (the abstraction
 *    taxes' cure 2, packages/compiler/test/taxes-parity.test.ts);
 *  - no indirect call anywhere reachable from main (the dynamic-dispatch
 *    law the wrapper-chain class names);
 *  - the walk's remaining calls are the extent checks (`mixExtent`, once
 *    per operand), the mixed-fraction integer dot tile's kernel
 *    (`gemmSmallDot`, once, through the dispatch's inlined gate — the
 *    kernels-level cure that rides the contiguous signed layout's SIMD
 *    dot lanes; the strided, transposed and unsigned rows keep the
 *    walk's own scalar tile) and the runtime's own element helpers —
 *    nothing else. Every one of the non-helper calls sits OUTSIDE every
 *    loop: no per-cell call survives anywhere in the chain, which is the
 *    fact the wrapper-chain filing's law reads.
 *
 * What the rows DO carry is the check ladder, and the cure's boundary is
 * now pinned on both sides. The strided-window prelude law LANDED for
 * the constant-stride grid class (route-B windows `base*scale + (c +
 * counter)*stride`, numeric `stride >= 1`, the division-spelled
 * first-trap record the exact first-trapping-site law reads — pinned by
 * the strided-grid class in oir-bounds.test.ts, and the harness-shaped
 * walk pin below moves 12 -> 5 under it: the A/B harness's load ladders
 * elide, the store ladders keep — the stores' loop frame carries the
 * nested p loop's own windows, the composition law's refusal). THIS
 * walk keeps its 12 ladders LAWFULLY: the strides are if-joins of the
 * `lda`/`ldb` parameters (`if transA == 1 { 1 } else { lda }`), and the
 * facts layer carries no post-call value region — mixExtent's
 * non-inlined call accepts `ld == 0`, so `stride >= 1` is not derivable
 * across that boundary without the callee-guard-summary family (the
 * named remainder; a stride not provably positive keeps the per-element
 * check). The measured room the harness ladder carried lives in
 * lab/results/perffollow-gemmi8-boundstax-ab.json (the checked walk
 * 1.38-1.48x its unchecked twin, both dtypes; taken by
 * lab/perffollow-boundstax-ab.mjs) and its after record in
 * lab/results/strided-prelude-gemm-ab.json (the load ladders' share
 * closes toward the unchecked twin; the store ladders are the named
 * remainder's room).
 *
 * The remainder of the rows' mixedFraction reading — the walk's scalar
 * i32 chain against the f32 gemm core's F32x4 register tile — is the
 * rows' own Scalar-class algorithm (the operation table declares them
 * Scalar), not a compiler tax; a narrow-dtype lane walk is the named
 * language-surface follow-up, not this pin's law.
 */

// The repo root discovery (oir-window-elision.test.ts's walk).
const REPO_ROOT = (() => {
  let dir = resolvePath(dirname(fileURLToPath(import.meta.url)));
  for (let i = 0; i < 12; i++) {
    if (existsSync(join(dir, "examples", "heat-plate.rho"))) return dir + "/";
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("the repo root (examples/ beside it) not found above this test file");
})();

/** The repo's own example harness (tools/import-resolver.mjs +
 * tools/package-catalog.mjs), loaded at runtime from the discovered root —
 * the exact machinery the examples gate compiles every showcase with. */
const exampleHarness = (async (): Promise<{
  resolve: NonNullable<ProjectOptions["resolve"]>;
  scopes: ProjectScope[];
}> => {
  const resolver = (await import(REPO_ROOT + "tools/import-resolver.mjs")) as {
    diskResolver: () => ProjectOptions["resolve"];
  };
  const catalog = (await import(REPO_ROOT + "tools/package-catalog.mjs")) as {
    repoDependencyTable: () => ProjectScope["dependencies"];
  };
  const scopes: ProjectScope[] = [
    { dir: REPO_ROOT + "examples/", dependencies: catalog.repoDependencyTable() },
  ];
  return { resolve: resolver.diskResolver()!, scopes };
})();

// The rows' driver: the census's bulk cube (m = n = k = 64), the Into form
// (the allocating wrapper allocates nothing), the checksum line the run law
// reads. The i16 shape rides the packed little-endian byte windows the
// SmallInt law spells.
const DRIVER_I8 = `
import "kernels/mixed";

fn main() -> i32 {
  let m = 64;
  let n = 64;
  let k = 64;
  let a: Array[byte] = Array.new(m * k, 3);
  let b: Array[byte] = Array.new(k * n, 5);
  let mut out: Array[byte] = Array.new(m * n, 0);
  let ow = out[0..m * n];
  let aw = a[0..m * k];
  let bw = b[0..k * n];
  match mixed.gemmI8Into(ow, aw, bw, m, n, k, k, n, n, 0, 0) {
    Ok(_) => {},
    Err(_) => { return 1; }
  }
  let mut ck: i64 = 0;
  let mut i = 0;
  while i < m * n {
    ck = ck + ow[i] as i64;
    i += 1;
  }
  println("ck=\${ck}");
  0
}
`;

const DRIVER_I16 = `
import "kernels/mixed";

fn main() -> i32 {
  let m = 64;
  let n = 64;
  let k = 64;
  let a: Array[byte] = Array.new(m * k * 2, 3);
  let b: Array[byte] = Array.new(k * n * 2, 5);
  let mut out: Array[byte] = Array.new(m * n * 2, 0);
  let ow = out[0..m * n * 2];
  let aw = a[0..m * k * 2];
  let bw = b[0..k * n * 2];
  match mixed.gemmI16Into(ow, aw, bw, m, n, k, k, n, n, 0, 0) {
    Ok(_) => {},
    Err(_) => { return 1; }
  }
  let mut ck: i64 = 0;
  let mut i = 0;
  while i < m * n * 2 {
    ck = ck + ow[i] as i64;
    i += 1;
  }
  println("ck=\${ck}");
  0
}
`;

/** The A/B harness's walk shapes (lab/perffollow-boundstax-ab.mjs's own
 * spellings): the four-column register block over constant strides, the
 * i16 arm riding the packed little-endian x2 windows. */
const HARNESS_WALK_I8 = `
fn walkChecked(mut out: Slice[byte], a: Slice[byte], b: Slice[byte], m: i32, n: i32, k: i32) {
  let mut i = 0;
  while i < m {
    let aRow = i * k;
    let oRow = i * n;
    let mut j = 0;
    while j + 4 <= n {
      let mut c0 = 0;
      let mut c1 = 0;
      let mut c2 = 0;
      let mut c3 = 0;
      let mut p = 0;
      while p < k {
        let av = a.loadI8(aRow + p);
        let bv0 = b.loadI8(j + p);
        c0 = c0 + av * bv0;
        c1 = c1 + av * b.loadI8(j + 1 + p);
        c2 = c2 + av * b.loadI8(j + 2 + p);
        c3 = c3 + av * b.loadI8(j + 3 + p);
        p += 1;
      }
      out.storeI8(oRow + j, c0 as i8);
      out.storeI8(oRow + j + 1, c1 as i8);
      out.storeI8(oRow + j + 2, c2 as i8);
      out.storeI8(oRow + j + 3, c3 as i8);
      j += 4;
    }
    while j < n {
      let mut acc = 0;
      let mut p = 0;
      while p < k {
        acc = acc + a.loadI8(aRow + p) * b.loadI8(j + p);
        p += 1;
      }
      out.storeI8(oRow + j, acc as i8);
      j += 1;
    }
    i += 1;
  }
}
`;

const HARNESS_WALK_I16 = `
fn walkChecked(mut out: Slice[byte], a: Slice[byte], b: Slice[byte], m: i32, n: i32, k: i32) {
  let mut i = 0;
  while i < m {
    let aRow = i * k;
    let oRow = i * n;
    let mut j = 0;
    while j + 4 <= n {
      let bCol = j * 2;
      let mut c0 = 0;
      let mut c1 = 0;
      let mut c2 = 0;
      let mut c3 = 0;
      let mut p = 0;
      while p < k {
        let av = a.loadI16((aRow + p) * 2);
        let bv0 = b.loadI16(bCol + p * 2);
        c0 = c0 + av * bv0;
        c1 = c1 + av * b.loadI16(bCol + 2 + p * 2);
        c2 = c2 + av * b.loadI16(bCol + 4 + p * 2);
        c3 = c3 + av * b.loadI16(bCol + 6 + p * 2);
        p += 1;
      }
      out.storeI16(oRow * 2 + j * 2, c0 as i16);
      out.storeI16(oRow * 2 + j * 2 + 2, c1 as i16);
      out.storeI16(oRow * 2 + j * 2 + 4, c2 as i16);
      out.storeI16(oRow * 2 + j * 2 + 6, c3 as i16);
      j += 4;
    }
    i += 1;
  }
}
`;

/** Every instruction in the body, walked through every control shape. */
function instrs(body: IrInstr[]): IrInstr[] {
  const out: IrInstr[] = [];
  const stack: IrInstr[][] = [body];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      out.push(instr);
      if (instr.k === "if") stack.push(instr.then, instr.else ?? []);
      else if (instr.k === "while") stack.push(instr.condInstrs ?? [], instr.body);
      else if (instr.k === "switch") for (const c of instr.cases) stack.push(c.body), stack.push(instr.fallback);
      else if (instr.k === "blockScope") stack.push(instr.body);
    }
  }
  return out;
}

/** The call-graph reachable set from `main`, then the indirect-call count
 * over every reachable function — the executed code's law (the
 * taxes-parity pin's own walk). */
function reachableIndirectCalls(ir: { funcs: { name: string; body: IrInstr[] }[] }): number {
  const byName = new Map(ir.funcs.map((f) => [f.name, f]));
  const seen = new Set<string>(["main"]);
  const queue = ["main"];
  let indirect = 0;
  while (queue.length > 0) {
    const fn = byName.get(queue.pop()!);
    if (fn === undefined) continue;
    for (const instr of instrs(fn.body)) {
      if (instr.k === "callIndirect") indirect += 1;
      if (instr.k === "call" && !seen.has(instr.func)) {
        seen.add(instr.func);
        queue.push(instr.func);
      }
    }
  }
  return indirect;
}

/** Every `call` target in one function's body. */
function callsIn(ir: { funcs: { name: string; body: IrInstr[] }[] }, name: string): string[] {
  const fn = ir.funcs.find((f) => f.name === name);
  if (fn === undefined) return [];
  return instrs(fn.body)
    .filter((i): i is Extract<IrInstr, { k: "call" }> => i.k === "call")
    .map((i) => i.func);
}

/** The `{func, loopDepth}` face of one function's calls — loopDepth is the
 * number of enclosing `while` shapes, so 0 names a call outside every
 * loop (the shape the wrapper-chain law reads: per-cell work is inline,
 * the called kernels ride once per invocation). */
function callsWithLoopDepth(ir: { funcs: { name: string; body: IrInstr[] }[] }, name: string): { func: string; loopDepth: number }[] {
  const fn = ir.funcs.find((f) => f.name === name);
  const out: { func: string; loopDepth: number }[] = [];
  if (fn === undefined) return out;
  const walk = (body: IrInstr[], loopDepth: number): void => {
    for (const instr of body) {
      if (instr.k === "call") out.push({ func: instr.func, loopDepth });
      else if (instr.k === "if") {
        walk(instr.then, loopDepth);
        walk(instr.else ?? [], loopDepth);
      } else if (instr.k === "while") {
        walk(instr.condInstrs ?? [], loopDepth + 1);
        walk(instr.body, loopDepth + 1);
      } else if (instr.k === "switch") {
        for (const c of instr.cases) walk(c.body, loopDepth);
        walk(instr.fallback, loopDepth);
      } else if (instr.k === "blockScope") walk(instr.body, loopDepth);
    }
  };
  walk(fn.body, 0);
  return out;
}

interface Compiled {
  ir: NonNullable<ReturnType<typeof compile>["ir"]>;
  wasm: NonNullable<ReturnType<typeof compile>["wasm"]>;
}

async function compileRow(source: string, name: string): Promise<Compiled> {
  const { resolve, scopes } = await exampleHarness;
  const result = compile(source, {
    path: join(REPO_ROOT, "examples", `perffollow-${name}.rho`),
    resolve,
    scopes,
    opt: "speed",
  });
  assert.equal(result.ok, true, result.ok ? "" : result.diagnostics.slice(0, 3).map((d) => d.message).join("; "));
  assert.ok(result.rcVerify?.ok, `${name}: RC balance must verify`);
  return { ir: result.ir!, wasm: result.wasm! };
}

describe("mixed gemm: the wrapper chain is abstraction-free (the census's top non-promise gaps)", () => {
  for (const [dtype, driver, walk, leaves] of [
    ["i8", DRIVER_I8, "mixed.gemmSmallInto__i8", ["i8__loadSmall", "i8__storeSmall"]],
    ["i16", DRIVER_I16, "mixed.gemmSmallInto__i16", ["i16__loadSmall", "i16__storeSmall"]],
  ] as const) {
    it(`${dtype}: no indirect call anywhere reachable from main`, async () => {
      const { ir } = await compileRow(driver, dtype);
      assert.equal(
        reachableIndirectCalls(ir),
        0,
        "every function reachable from main spells its calls directly",
      );
    });

    it(`${dtype}: the SmallInt trait leaves inline flat — the walk makes zero leaf calls`, async () => {
      const { ir } = await compileRow(driver, dtype);
      assert.ok(ir.funcs.some((f) => f.name === walk), `the monomized walk ${walk} is in the module`);
      const calls = callsIn(ir, walk);
      for (const leaf of leaves) {
        assert.equal(
          calls.filter((c) => c === leaf).length,
          0,
          `${leaf} must not survive as a call in the walk (the flat-leaf inline)`,
        );
      }
    });

    it(`${dtype}: the chain enters the monomized walk directly, and the walk calls only the extent checks, the dot tile and the element helpers`, async () => {
      const { ir } = await compileRow(driver, dtype);
      const into = dtype === "i8" ? "mixed.gemmI8Into" : "mixed.gemmI16Into";
      const intoCalls = callsIn(ir, into);
      assert.ok(
        intoCalls.includes(walk),
        `${into} must call ${walk} directly, got ${JSON.stringify(intoCalls)}`,
      );
      // The walk's own calls: the two extent checks, the integer dot
      // tile's kernel (the dispatch's gate inlined; the contiguous signed
      // layout's SIMD walk — the kernels-level cure, called once,
      // monomized per dtype) and the runtime's element helpers (loads,
      // stores, the check ladders' traps) — nothing else. Both non-helper
      // callees sit OUTSIDE every loop: the per-cell work stays the
      // walk's own inline tile, the shape the wrapper-chain filing's law
      // reads.
      const dotKernel = `mixed.gemmSmallDot__${dtype}`;
      const walkCalls = callsIn(ir, walk);
      const foreign = walkCalls.filter(
        (c) =>
          c !== "mixed.mixExtent" &&
          c !== dotKernel &&
          !c.startsWith("rho_bytes_") &&
          !c.startsWith("rho_array_") &&
          !c.startsWith("rho_simd_") &&
          c !== "__rho_trap",
      );
      assert.deepEqual(foreign, [], `the walk names no other callee, got ${JSON.stringify(foreign)}`);
      assert.ok(walkCalls.includes("__rho_trap"), "the per-element check ladders are spelled");
      const depths = callsWithLoopDepth(ir, walk);
      for (const kernel of ["mixed.mixExtent", dotKernel]) {
        assert.ok(
          depths.some((c) => c.func === kernel && c.loopDepth === 0),
          `${kernel} must ride outside every loop (the once-per-invocation shape)`,
        );
        assert.deepEqual(
          depths.filter((c) => c.func === kernel && c.loopDepth > 0),
          [],
          `no ${kernel} call may ride inside a loop`,
        );
      }
    });

    it(`${dtype}: the check-ladder count holds the lawful decline (the strided-prelude cure's boundary)`, async () => {
      const { ir } = await compileRow(driver, dtype);
      const traps = callsIn(ir, walk).filter((c) => c === "__rho_trap").length;
      // 7 checked loads (5 in the four-column block, 2 in the tail) + 5
      // checked stores (4 + 1) = 12 ladders, held LAWFULLY: the walk's
      // strides are if-joins of the lda/ldb parameters and the facts
      // layer carries no post-call value region across mixExtent's
      // non-inlined call (whose own `ld == 0` acceptance keeps
      // `stride >= 1` unprovable) — a stride not provably a
      // loop-invariant positive value keeps the per-element check. The
      // constant-stride grid class the cure landed for is pinned in
      // oir-bounds.test.ts's strided-grid class and by the harness-shaped
      // walk pin below (12 -> 5 there); when the callee-guard-summary
      // facts land this pin moves with them, deliberately.
      assert.equal(traps, 12, `the ${dtype} walk's check ladders`);
    });

    it(`${dtype}: the harness-shaped walk's load ladders elide under the strided-grid prelude (12 -> 5, the stores keep)`, async () => {
      // The A/B harness's walk (lab/perffollow-boundstax-ab.mjs): the
      // four-column block's loads ride constant strides with consecutive
      // grid offsets — the strided-grid prelude's class. The walk's 12
      // ladders move to 5: the quad p loop's five load ladders and the
      // tail p loop's two elide under the one-time proof (the records
      // trap-identical, oir-bounds.test.ts's strided-grid class), the
      // five store ladders KEEP (their loop's frame carries the nested
      // p loop's own windows — the composition law's refusal).
      const walkSrc = dtype === "i8" ? HARNESS_WALK_I8 : HARNESS_WALK_I16;
      const result = compile(walkSrc, { opt: "speed" });
      assert.equal(result.ok, true, result.ok ? "" : result.diagnostics.slice(0, 3).map((d) => d.message).join("; "));
      assert.ok(result.rcVerify?.ok, "RC balance must verify");
      const fn = result.ir!.funcs.find((f) => f.name === "walkChecked")!;
      // A per-element ladder spells as the check branch in the access's
      // own instruction list, within a few instructions ahead of the
      // access call it guards; the strided-grid prelude's one-time
      // decision tree splices before its `while`, never beside an access.
      // The walk counts checked accesses positionally: a load or store
      // call with a trap-bearing branch behind it in the same list.
      let checkedLoads = 0;
      let checkedStores = 0;
      let loads = 0;
      const hasTrap = (body: IrInstr[]): boolean =>
        body.some(
          (s) =>
            (s.k === "call" && s.func === "__rho_trap") ||
            (s.k === "if" ? hasTrap(s.then) || hasTrap(s.else ?? []) : false),
        );
      const walk = (body: IrInstr[]): void => {
        for (let i = 0; i < body.length; i++) {
          const instr = body[i]!;
          if (instr.k === "call" && instr.func.startsWith("rho_bytes_load")) {
            loads += 1;
            let checked = false;
            for (let back = i - 1; back >= 0 && i - back <= 12; back--) {
              const prev = body[back]!;
              if (prev.k === "if" && hasTrap([prev])) { checked = true; break; }
            }
            if (checked) checkedLoads += 1;
          }
          if (instr.k === "call" && instr.func.startsWith("rho_bytes_store")) {
            let checked = false;
            for (let back = i - 1; back >= 0 && i - back <= 12; back--) {
              const prev = body[back]!;
              if (prev.k === "if" && hasTrap([prev])) { checked = true; break; }
            }
            if (checked) checkedStores += 1;
          }
          if (instr.k === "if") {
            walk(instr.then);
            walk(instr.else ?? []);
          } else if (instr.k === "while") {
            walk(instr.condInstrs ?? []);
            walk(instr.body);
          } else if (instr.k === "switch") {
            for (const c of instr.cases) walk(c.body);
            walk(instr.fallback);
          } else if (instr.k === "blockScope") {
            walk(instr.body);
          }
        }
      };
      walk(fn.body);
      const expectedStores = dtype === "i8" ? 5 : 4;
      const expectedLoads = dtype === "i8" ? 7 : 5;
      assert.equal(loads, expectedLoads, `the ${dtype} harness walk's load calls`);
      assert.equal(checkedLoads, 0, `the ${dtype} harness walk's load ladders elided (the strided-grid prelude)`);
      assert.equal(checkedStores, expectedStores, `the ${dtype} harness walk's store ladders keep (the nested-frame law)`);
      assert.ok(checkedStores > 0, "the kept ladders are the walk's only traps beside the chain");
    });
  }

  it("the i8 row runs clean: the checksum answers and nothing leaks", { timeout: 120_000 }, async () => {
    const { wasm } = await compileRow(DRIVER_I8, "i8");
    const out = { text: "" };
    const instance = await instantiateRho(wasm.slice(), (chunk) => {
      out.text += chunk;
    });
    assert.equal((instance.exports["main"] as () => number)(), 0);
    // m = n = k = 64: each cell accumulates 3*5*64 = 960, truncates to the
    // i8 store law's low byte (960 & 0xFF = 192 unsigned), and the checksum
    // sums the stored bytes: 4096 * 192.
    assert.equal(out.text.trim(), "ck=786432");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});
