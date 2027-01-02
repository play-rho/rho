import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrInstr, IrModule } from "../src/ir.js";

/**
 * The strength pass's adversarial edges (the covwave9 lane): the shapes the
 * register law's boundaries meet in real source, each pinned value-exact
 * across the opt levels and leak-free, with the IR census the law predicts.
 *
 * - **The negative-coefficient site.** A reverse walk (`a.get(n - 1 - i)`)
 *   resolves to `m = -1` over the ascending induction; the register seeds at
 *   the top of the array and steps by `-m * step * stride` — the same
 *   lockstep, walked backward. No existing pin held a negative coefficient;
 *   the law's i32 wraparound argument covers it (the register and the fresh
 *   index chain agree modulo 2^32 because every step write advances both),
 *   and this file makes the face a test.
 * - **The conditional extra step.** One path adds a second step write
 *   before the latch; the join's block argument is a phi the affine law
 *   cannot read as `ind + s`, so the loop refuses the register and keeps
 *   its per-access arithmetic — the value pin is the refusal's substance.
 * - **The push inside the loop.** The mutating call passes the receiver
 *   itself, the stage-C judge poisons it (the direct-argument alias the
 *   plain chase always saw), the hoist stands down, and the strength pass
 *   — whose only target is a hoisted site — never fires. The loop reads
 *   through the reallocated buffer and answers the oracle's bytes.
 * - **The huge-coefficient fence.** An index whose multiply exceeds the
 *   pass's NUM_LIMIT headroom refuses the register; the per-access
 *   arithmetic wraps exactly where the source wraps, and the first
 *   trapping site names the same class with the same pre-trap stdout at
 *   none and speed (the trap-parity law over a refused register).
 */

/** The element-access calls' annotations, with their nesting. */
function siteInstrs(ir: IrModule): { func: string; ann: string[] }[] {
  const out: { func: string; ann: string[] }[] = [];
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call") {
        if (/rho_(array|bytes)_(get|set)/.test(instr.func)) {
          const ann = ["hoistedLen", "hoistedPtr", "addrLocal", "addrNoIdx"].filter((k) => (instr as Record<string, unknown>)[k] !== undefined);
          out.push({ func: instr.func, ann });
        }
      } else if (instr.k === "if") {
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
  for (const fn of ir.funcs) walk(fn.body);
  return out;
}

/** `while` nodes in the module (the loop-survival faces). */
function whileCount(ir: IrModule): number {
  let n = 0;
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "while") {
        n++;
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  for (const fn of ir.funcs) walk(fn.body);
  return n;
}

async function runMain(source: string, opt: "none" | "size" | "speed"): Promise<unknown> {
  const result = compile(source, { opt });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
  assert.ok(result.rcVerify?.ok, "RC balance must verify");
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const value = (instance.exports["main"] as () => unknown)();
  assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "leaked objects");
  return value;
}

describe("strength-edges: the negative-coefficient register", () => {
  it("a reverse walk fires the register and answers the oracle at every level", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  for k in 0..6 { a.push((k + 1) * 10); }
  let n = a.len();
  let mut s = 0;
  let mut i = 0;
  while i < n {
    s += a.get(n - 1 - i);
    i += 1;
  }
  s
}
`;
    // 60 + 50 + ... + 10 — the register walks the array backward.
    const values: unknown[] = [];
    for (const opt of ["none", "size", "speed"] as const) {
      values.push(await runMain(src, opt));
    }
    assert.equal(values[0], 210, `the oracle face: ${values[0]}`);
    assert.equal(values[1], values[0], `size diverged: ${values}`);
    assert.equal(values[2], values[0], `speed diverged: ${values}`);
    // Every element site the counting loop carries rides its register (the
    // trip-6 counting shape unrolls into its copies; the negative
    // coefficient rides each copy's site the same as a positive one would).
    const sites = siteInstrs(compile(src, { opt: "speed" }).ir!).filter((s) => s.func.includes("array_get"));
    assert.equal(sites.length, 3, `the rewritten census: ${JSON.stringify(sites)}`);
    assert.ok(
      sites.every((s) => s.ann.includes("addrLocal")),
      `every site carries its backward register: ${JSON.stringify(sites)}`,
    );
  });
});

describe("strength-edges: the conditional extra step refuses", () => {
  it("one path's second step write keeps the loop scalar and the value exact", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  for k in 0..8 { a.push(k * 2); }
  let mut s = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    if i * 2 == 4 { i += 1; }
    s += a.get(i);
    i += 1;
  }
  s * 10 + i
}
`;
    // i skips 3: the read sequence is 0, 2, 6, 8, 10, 12, 14 — s = 52,
    // the exit i = 8, the relay 528. The affine law cannot read the join's
    // hand-off as one uniform step, so the register refuses; the hoist's
    // header pair still pins (no call in the loop touches the array).
    const values: unknown[] = [];
    for (const opt of ["none", "size", "speed"] as const) {
      values.push(await runMain(src, opt));
    }
    assert.equal(values[0], 528, `the oracle face: ${values[0]}`);
    assert.equal(values[1], values[0], `size diverged: ${values}`);
    assert.equal(values[2], values[0], `speed diverged: ${values}`);
    const sites = siteInstrs(compile(src, { opt: "speed" }).ir!).filter((s) => s.func.includes("array_get"));
    assert.equal(sites.length, 1, `one site: ${JSON.stringify(sites)}`);
    assert.ok(
      !sites[0]!.ann.includes("addrLocal"),
      `the conditional step must refuse the register: ${JSON.stringify(sites)}`,
    );
    assert.ok(sites[0]!.ann.includes("hoistedPtr"), `the header pair still pins beside the scalar loop: ${JSON.stringify(sites)}`);
  });
});

describe("strength-edges: the push inside the loop keeps every read on the live array", () => {
  it("a fuel-bounded push loop reads through the reallocation at every level", async () => {
    // The push passes the receiver itself: the judge poisons it, no header
    // word pins, no register fires, and the loop — whose condition re-reads
    // the growing length — reads every pushed cell through the reallocated
    // buffer. Trace: (i, get, len) = (0,1,3) (1,2,4) (2,3,5) (3,77,6)
    // (4,77,7) (5,77,7) (6,77,7); s builds 1315547.
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(1); a.push(2); a.push(3);
  let mut fuel = 4;
  let mut i = 0;
  let mut s = 0;
  while i < a.len() {
    s = s * 10 + a.get(i);
    if fuel > 0 { a.push(77); fuel -= 1; }
    i += 1;
  }
  s
}
`;
    const values: unknown[] = [];
    for (const opt of ["none", "size", "speed"] as const) {
      values.push(await runMain(src, opt));
    }
    assert.equal(values[0], 1315547, `the oracle face: ${values[0]}`);
    assert.equal(values[1], values[0], `size diverged: ${values}`);
    assert.equal(values[2], values[0], `speed diverged: ${values}`);
    const sites = siteInstrs(compile(src, { opt: "speed" }).ir!).filter((s) => s.func.includes("array_get"));
    assert.equal(sites.length, 1, `one site: ${JSON.stringify(sites)}`);
    assert.ok(
      sites[0]!.ann.length === 0,
      `no hoisted operand and no register beside the mutating call: ${JSON.stringify(sites)}`,
    );
  });
});

describe("strength-edges: the huge-coefficient fence keeps trap parity", () => {
  it("an out-of-headroom index stays scalar, wraps per access, and traps at the same site", async () => {
    // `i * 1073741824 + 1` exceeds the pass's NUM_LIMIT headroom on both
    // the coefficient and the constant, so the register refuses and the
    // site keeps its per-access arithmetic (whose i32 wrap is the source's
    // own). The index walks 1, then 2^30 + 1 — out of range against the
    // length-2 array: the checked get traps at i == 1 with "go" printed.
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(5); a.push(6);
  print("go");
  let mut i = 0;
  let mut s = 0;
  while i < 4 {
    s += a.get(i * 1073741824 + 1);
    i += 1;
  }
  s
}
`;
    const faces: { opt: string; printed: string; trap: string }[] = [];
    for (const opt of ["none", "speed"] as const) {
      let printed = "";
      const result = compile(src, { opt });
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      const instance = await instantiateRho(result.wasm!.slice(), (t) => {
        printed += t;
      });
      let trap = "";
      try {
        (instance.exports["main"] as () => unknown)();
        assert.fail(`${opt}: the run must trap`);
      } catch (err) {
        trap = String((err as Error).message).split("(")[0]!.trim();
      }
      faces.push({ opt, printed, trap });
    }
    assert.equal(faces[0]!.printed, faces[1]!.printed, `pre-trap stdout must agree: ${JSON.stringify(faces)}`);
    assert.equal(faces[0]!.printed, "go", "the trap fires after the loop's first print");
    assert.equal(faces[0]!.trap, faces[1]!.trap, `the trap class must agree: ${JSON.stringify(faces)}`);
    // The fence: the hoist's header pair pins (scalar loop, no calls), the
    // register does not fire, and the loop survives as a loop.
    const ir = compile(src, { opt: "speed" }).ir!;
    const sites = siteInstrs(ir).filter((s) => s.func.includes("array_get"));
    assert.equal(sites.length, 1, `one site: ${JSON.stringify(sites)}`);
    assert.ok(!sites[0]!.ann.includes("addrLocal"), `the fence must refuse the register: ${JSON.stringify(sites)}`);
    assert.equal(whileCount(ir), 1, "the loop survives whole");
  });
});
