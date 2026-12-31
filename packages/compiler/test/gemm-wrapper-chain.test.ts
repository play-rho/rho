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
 *    per operand, outside every loop) and the runtime's own element
 *    helpers — nothing else.
 *
 * What the rows DO carry is the check ladder: the parameter-bounded p
 * walk keeps its per-element bounds ladder at every access (the route-B
 * prelude refuses the loop because the index windows ride parameter
 * strides — `bounds.ts`'s windowOf carries the bare and `base + counter`
 * shapes only). The count pin below holds today's exact ladder count (7
 * checked loads + 5 checked stores = 12 ladders per walk) so the named
 * cure — the strided-window prelude law (`base + counter *
 * invariantStride` windows with stride>=1 facts crossing the extent
 * checks' call boundary, and the division-spelled first-trap record the
 * exact first-trapping-site law reads) — is a one-line, reviewed change
 * here when it lands. The measured room the ladder carries lives in
 * lab/results/perffollow-gemmi8-boundstax-ab.json (the checked walk
 * 1.38-1.48x its unchecked twin, min-of-rounds interleaved, both dtypes;
 * taken by lab/perffollow-boundstax-ab.mjs, advisory-labeled: the fleet
 * was riding concurrent lanes in the recorded window).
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

    it(`${dtype}: the chain enters the monomized walk directly, and the walk calls only the extent checks and the element helpers`, async () => {
      const { ir } = await compileRow(driver, dtype);
      const into = dtype === "i8" ? "mixed.gemmI8Into" : "mixed.gemmI16Into";
      const intoCalls = callsIn(ir, into);
      assert.ok(
        intoCalls.includes(walk),
        `${into} must call ${walk} directly, got ${JSON.stringify(intoCalls)}`,
      );
      // The walk's own calls: the two extent checks and the runtime's
      // element helpers (loads, stores, the check ladders' traps) — nothing
      // else. The extent checks sit outside every loop (the refusal ladder).
      const walkCalls = callsIn(ir, walk);
      const foreign = walkCalls.filter(
        (c) =>
          c !== "mixed.mixExtent" &&
          !c.startsWith("rho_bytes_") &&
          !c.startsWith("rho_array_") &&
          c !== "__rho_trap",
      );
      assert.deepEqual(foreign, [], `the walk names no other callee, got ${JSON.stringify(foreign)}`);
      assert.ok(walkCalls.includes("__rho_trap"), "the per-element check ladders are spelled");
    });

    it(`${dtype}: the check-ladder count holds today's exact number (the strided-prelude cure's move point)`, async () => {
      const { ir } = await compileRow(driver, dtype);
      const traps = callsIn(ir, walk).filter((c) => c === "__rho_trap").length;
      // 7 checked loads (5 in the four-column block, 2 in the tail) + 5
      // checked stores (4 + 1) = 12 ladders today. The named cure — the
      // bounds route-B prelude over strided windows — renames these to
      // their unchecked twins under its one-time proof; when it lands this
      // pin moves with it, deliberately.
      assert.equal(traps, 12, `the ${dtype} walk's check ladders`);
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
