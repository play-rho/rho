import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import { INLINE_LOCALS_CEILING, declaredLocalSlots } from "../src/inline.js";
import type { IrFunc, IrInstr } from "../src/index.js";

/**
 * The declared-locals ceiling: the product-law budget the 2026-12-23 gate
 * bug rode. Two growth points composed past the engines' function-local
 * limit: the inliner's splices moved a small callee's whole frame into a
 * caller at thousands of sites (the plain hot-callee shape, and the shape
 * the specialization pass gathers when it redirects many proven sites onto
 * one shared instance), and the struct-promotion pass then amplified every
 * spliced construction site with its per-member frame slots — a program in
 * the wild compiled to a `main` with 69,496 declared locals, a module no
 * real engine accepts (`local count too large`), and past the default
 * stack budget's frame size it would have trapped at entry beside. Both
 * growth points now enforce the same ceiling at their own decision
 * granularity: the inliner refuses a splice whose caller would cross it
 * and keeps the call; the promotion refuses the candidates whose frame
 * expansion would cross it and keeps their objects heap. These pins hold
 * the reproducing shapes to the ceiling, hold the ceiling under the
 * measured engine limit, and pin the graceful degradation: the program
 * compiles, instantiates in the real engine, and computes exactly what it
 * computed before, with the refused work visibly degraded (kept calls,
 * unpromoted objects) rather than refused whole.
 */

/** Nested instruction lists of one instruction, in walk order. */
function kids(instr: IrInstr): IrInstr[][] {
  if (instr.k === "if") return [instr.then, instr.else];
  if (instr.k === "while") return [instr.condInstrs, instr.body];
  if (instr.k === "switch") return [...instr.cases.map((c) => c.body), instr.fallback];
  if (instr.k === "blockScope") return [instr.body];
  return [];
}

function walk(instrs: IrInstr[], visit: (instr: IrInstr) => void): void {
  const stack: IrInstr[][] = [instrs];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      visit(instr);
      stack.push(...kids(instr));
    }
  }
}

function fnByName(ir: { funcs: IrFunc[] }, name: string): IrFunc {
  const fn = ir.funcs.find((f) => f.name === name);
  assert.ok(fn, `expected the function ${name}`);
  return fn;
}

/** Direct calls a function body spells to a given target name. */
function callsTo(fn: IrFunc, name: string): number {
  let n = 0;
  walk(fn.body, (instr) => {
    if (instr.k === "call" && instr.func === name) n++;
  });
  return n;
}

/** Spliced regions in a function body (every site the inliner took). */
function splicedRegions(fn: IrFunc): number {
  let n = 0;
  walk(fn.body, (instr) => {
    if (instr.k === "blockScope") n++;
  });
  return n;
}

/**
 * The engines' own view: the declared locals each code-section body
 * carries, read off the module bytes (the locals declaration is the body's
 * first fields — the same count V8's `local count too large` judges).
 */
function wasmDeclaredLocals(bytes: Uint8Array): number[] {
  let p = 8;
  const u32 = (): number => {
    let r = 0;
    let s = 0;
    for (;;) {
      const b = bytes[p++]!;
      r |= (b & 0x7f) << s;
      if ((b & 0x80) === 0) return r >>> 0;
      s += 7;
    }
  };
  const counts: number[] = [];
  while (p < bytes.length) {
    const id = bytes[p++]!;
    const size = u32();
    const end = p + size;
    if (id === 10) {
      const n = u32();
      for (let i = 0; i < n; i++) {
        const bsize = u32();
        const bend = p + bsize;
        const groups = u32();
        let total = 0;
        for (let g = 0; g < groups; g++) {
          total += u32();
          p++; // the valtype byte
        }
        counts.push(total);
        p = bend;
      }
    }
    p = end;
  }
  return counts;
}

/** The reproducing shape: a wide value struct, a small callee, many sites. */
function manySitesProgram(sites: number, members: number): string {
  const fields = Array.from({ length: members }, (_, i) => `f${i}: i32`).join(", ");
  const lit = Array.from({ length: members }, (_, i) => `f${i}: ${i + 1}`).join(", ");
  const sum = Array.from({ length: members }, (_, i) => `u.f${i}`).join(" + ");
  const calls = Array.from({ length: sites }, (_, i) => `  acc = acc + small(w, ${i});`).join("\n");
  return `
struct W { ${fields} }
fn small(w: W, k: i32) -> i32 {
  let t = w;
  let u = t;
  return ${sum} + k;
}
fn main() -> i32 {
  let w = W { ${lit} };
  let mut acc = 0;
${calls}
  return acc;
}
`;
}

/** The devirt-flavored shape: a small fn-taking dispatcher, many proven sites. */
function dispatchProgram(sites: number, members: number): string {
  const fields = Array.from({ length: members }, (_, i) => `f${i}: i32`).join(", ");
  const lit = Array.from({ length: members }, (_, i) => `f${i}: ${i + 1}`).join(", ");
  const sum = Array.from({ length: members }, (_, i) => `t.f${i}`).join(" + ");
  const bump = Array.from({ length: members }, (_, i) => `f${i}: t.f${i} + 1`).join(", ");
  const calls = Array.from({ length: sites }, (_, i) => `  acc = acc + drive(g, w, ${i});`).join("\n");
  return `
struct W { ${fields} }
fn g(w: W) -> W {
  let t = w;
  return W { ${bump} };
}
fn drive(f: (W) -> W, w: W, k: i32) -> i32 {
  let t = w;
  let r = f(w);
  return r.f0 + k;
}
fn main() -> i32 {
  let w = W { ${lit} };
  let mut acc = 0;
${calls}
  return acc;
}
`;
}

const SITES = 2400;
const MEMBERS = 8;

describe("inline: the declared-locals ceiling", () => {
  it("the plain many-site shape stays under the ceiling, computes exactly, and degrades to kept calls", async () => {
    // Each site's expected contribution: the struct's member sum plus the
    // site's own k. members sum = 1+..+MEMBERS; k runs 0..SITES-1.
    const memberSum = (MEMBERS * (MEMBERS + 1)) / 2;
    const expected = memberSum * SITES + ((SITES - 1) * SITES) / 2;
    const source = manySitesProgram(SITES, MEMBERS);
    const result = compile(source);
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    assert.ok(result.rcVerify?.ok, "RC balance must hold");
    const ir = result.ir!;
    const main = fnByName(ir, "main");
    const wasmCounts = wasmDeclaredLocals(result.wasm!);
    const maxWasm = Math.max(...wasmCounts);
    assert.ok(
      maxWasm <= INLINE_LOCALS_CEILING,
      `the widest function declares ${maxWasm} locals, past the ${INLINE_LOCALS_CEILING} ceiling`,
    );
    assert.equal(
      maxWasm,
      Math.max(...ir.funcs.map(declaredLocalSlots)),
      "the emitted locals sections mirror declaredLocalSlots across every function",
    );
    // The graceful degradation: sites before the ceiling spliced (regions),
    // sites after it kept their calls to the original callee.
    const kept = callsTo(main, "small");
    const spliced = splicedRegions(main);
    assert.ok(kept > 0, "the ceiling refuses the late sites: they keep their calls");
    assert.ok(spliced > 0, "the early sites still splice: the pass works under the ceiling");
    const instance = await instantiateRho(result.wasm!.slice());
    const value = instance.exports["main"] as () => number;
    assert.equal(value(), expected, "the degraded build computes the exact sum");
    const live = instance.exports["__rho_live_objects"] as () => number;
    assert.equal(live(), 0, "every heap object must be released");
  });

  it("the specialization shape's shared instance splices under the ceiling and the rest keeps its dispatch", async () => {
    // Enough sites that the first inline round's budgets saturate: the sites
    // they refuse keep `drive` calls, the specialization pass serves those
    // with one shared instance, and the second round splices that instance
    // until the locals ceiling closes — the exact chain the 2026-12-23 gate
    // bug rode.
    const sites = SITES;
    // Each site contributes g(w).f0 + k: g bumps every member by one, so
    // f0 arrives as w.f0 + 1 = 2, and k runs 0..sites-1.
    const expected = 2 * sites + ((sites - 1) * sites) / 2;
    const source = dispatchProgram(sites, MEMBERS);
    const result = compile(source);
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    assert.ok(result.rcVerify?.ok, "RC balance must hold");
    const ir = result.ir!;
    const main = fnByName(ir, "main");
    const instances = ir.funcs.filter((f) => f.name.startsWith("drive$d"));
    assert.ok(instances.length > 0, "the specialization ran: drive has instances");
    for (const inst of instances) {
      let indirect = 0;
      walk(inst.body, (instr) => {
        if (instr.k === "callIndirect") indirect++;
      });
      assert.equal(indirect, 0, "the instance's dispatches are direct");
    }
    const wasmCounts = wasmDeclaredLocals(result.wasm!);
    const maxWasm = Math.max(...wasmCounts);
    assert.ok(
      maxWasm <= INLINE_LOCALS_CEILING,
      `the widest function declares ${maxWasm} locals, past the ${INLINE_LOCALS_CEILING} ceiling`,
    );
    // The ceiling refuses the late sites: they keep their calls, named at
    // the original callee or at the specialized instance that served them
    // (the instance cap decides per site).
    const kept =
      callsTo(main, "drive") + instances.reduce((n, inst) => n + callsTo(main, inst.name), 0);
    assert.ok(kept > 0, "the ceiling refuses the late sites: they keep their calls");
    assert.ok(splicedRegions(main) > 0, "the early sites still splice");
    const instance = await instantiateRho(result.wasm!.slice());
    const value = instance.exports["main"] as () => number;
    assert.equal(value(), expected, "the degraded build computes the exact sum");
    const live = instance.exports["__rho_live_objects"] as () => number;
    assert.equal(live(), 0, "every heap object must be released");
  });

  it("the ceiling sits under the engines' measured function-local limit and counts the frame a splice moves", () => {
    // V8's boundary, measured on real modules: 50,000 declared locals
    // instantiate, 50,001 refuse with `local count too large`. The ceiling
    // keeps at least the 5,000-slot headroom the later passes' bounded
    // additions spend under that limit.
    assert.ok(
      INLINE_LOCALS_CEILING <= 45_000,
      "the ceiling keeps the post-inline headroom under the engine's 50,000-local limit",
    );
    // The splice cost counts the callee's whole frame: a wide value struct's
    // locals declare one slot per member.
    const wide = compile(`
      struct W { a: i32, b: i64, c: f64, d: i32, e: i32, f: i32, g: i32, h: i32 }
      fn holder(k: i32) -> i32 {
        let w = W { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8 };
        let u = w;
        return u.a + k;
      }
      fn main() -> i32 { return holder(1); }
    `);
    assert.equal(wide.ok, true);
    const holder = fnByName(wide.ir!, "holder");
    // holder's frame: 3 group locals of 8 members each + the scalar temps.
    assert.ok(declaredLocalSlots(holder) >= 24, "the group locals weigh their member counts");
    const counts = wasmDeclaredLocals(wide.wasm!);
    assert.equal(
      Math.max(...counts),
      Math.max(...wide.ir!.funcs.map(declaredLocalSlots)),
      "the emitted locals sections mirror declaredLocalSlots on the wide frame",
    );
  });
});
