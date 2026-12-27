import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, TRAP_RECORD_ADDR, TRAP_KIND_DIV_FAULT, trapState } from "../src/index.js";
import type { IrInstr } from "../src/index.js";
import { instrCount } from "../src/inline.js";
import { SPECIALIZE_GLOBAL_INSTR_BUDGET } from "../src/devirt-inter.js";

async function runMain(source: string, opts?: { devirtInterOpt?: boolean; opt?: "none" | "size" | "speed" }): Promise<{
  value: number | bigint;
  live: number;
}> {
  const result = compile(source, opts);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm!.slice());
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  assert.equal(live(), 0, "every heap object must be released");
  return { value, live: live() };
}

function compiledIr(
  source: string,
  opts?: { devirtInterOpt?: boolean; opt?: "none" | "size" | "speed"; build?: { panic?: "abort" | "unwind" } },
) {
  const result = compile(source, opts);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.rcVerify?.ok, "RC balance must hold");
  return { ir: result.ir!, wasm: result.wasm! };
}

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

/** Every direct call a function body spells, with its target names. */
function callsOf(fn: { body: IrInstr[] }): { func: string; args: number[] }[] {
  const out: { func: string; args: number[] }[] = [];
  walk(fn.body, (instr) => {
    if (instr.k === "call") out.push({ func: instr.func, args: instr.args });
  });
  return out;
}

function indirectCount(fn: { body: IrInstr[] }): number {
  let n = 0;
  walk(fn.body, (instr) => {
    if (instr.k === "callIndirect") n++;
  });
  return n;
}

/**
 * The big callee the inliner refuses (its body sits far over the
 * 30-instruction budget): sixteen doubling steps, a division, and a loop
 * whose per-iteration value dispatches through the fn parameter. Every
 * expected value below rides the same derivation: from v=1, sixteen
 * `s += s + 1` steps land s at 131071, the halving step at 196606, and the
 * loop sums f(196606)+f(196607)+f(196608).
 */
const BIG_APPLY = `
  fn apply(f: (i32) -> i32, v: i32) -> i32 {
    let mut s = v;
    s += s + 1; s += s + 1; s += s + 1; s += s + 1;
    s += s + 1; s += s + 1; s += s + 1; s += s + 1;
    s += s + 1; s += s + 1; s += s + 1; s += s + 1;
    s += s + 1; s += s + 1; s += s + 1; s += s + 1;
    s = s / 2 + s;
    let mut w = 0;
    let mut k = 0;
    while k < 3 { w += f(s + k); k += 1; }
    w
  }
`;

describe("devirt-inter: the specialization law", () => {
  it("specializes a fn-taking callee the inliner cannot inline, per proven argument", async () => {
    const source = `
      fn twice(x: i32) -> i32 { return x * 2; }
      fn thrice(x: i32) -> i32 { return x * 3; }
      ${BIG_APPLY}
      fn main() -> i32 {
        return apply(twice, 1) + apply(thrice, 1);
      }
    `;
    const { ir } = compiledIr(source);
    const main = ir.funcs.find((f) => f.name === "main");
    assert.ok(main, "expected main");
    const targets = callsOf(main).map((c) => c.func).filter((n) => n.startsWith("apply"));
    assert.deepEqual(targets.sort(), ["apply$d0", "apply$d1"], "each proven site redirects to its own instance");
    for (const name of ["apply$d0", "apply$d1"]) {
      const inst = ir.funcs.find((f) => f.name === name);
      assert.ok(inst, `expected the ${name} instance`);
      assert.equal(indirectCount(inst), 0, "the clone's dispatches are direct");
    }
    const original = ir.funcs.find((f) => f.name === "apply");
    assert.ok(original, "the original keeps the indirect form");
    assert.ok(indirectCount(original) > 0, "the original's indirect form remains for unprovable sites");
    const { value } = await runMain(source);
    // twice: 2*(196606+196607+196608) = 1179642; thrice: 1769463.
    assert.equal(value, 2949105);
  });

  it("an unprovable site keeps the call to the original alongside the specialized one", async () => {
    const source = `
      fn twice(x: i32) -> i32 { return x * 2; }
      ${BIG_APPLY}
      fn main() -> i32 {
        let mut a: Array[(i32) -> i32] = Array.new();
        a.push(twice);
        let proven = apply(twice, 1);
        let unproven = apply(a.get(0), 1);
        return proven + unproven;
      }
    `;
    const { ir } = compiledIr(source);
    const main = ir.funcs.find((f) => f.name === "main");
    assert.ok(main, "expected main");
    const targets = callsOf(main).map((c) => c.func).filter((n) => n.startsWith("apply"));
    assert.deepEqual(targets.sort(), ["apply", "apply$d0"], "the proven site redirects; the heap-read site stays with the original");
    const original = ir.funcs.find((f) => f.name === "apply");
    assert.ok(original && indirectCount(original) > 0, "the original keeps its dispatch");
    const { value } = await runMain(source);
    assert.equal(value, 2359284);
  });

  it("equal facts share one instance; the instance cap bounds the set", async () => {
    const source = `
      fn a(x: i32) -> i32 { return x + 1; }
      fn b(x: i32) -> i32 { return x + 2; }
      fn c(x: i32) -> i32 { return x + 3; }
      fn d(x: i32) -> i32 { return x + 4; }
      fn e(x: i32) -> i32 { return x + 5; }
      ${BIG_APPLY}
      fn main() -> i32 {
        return apply(a, 1) + apply(a, 1) + apply(b, 1) + apply(c, 1) + apply(d, 1) + apply(e, 1);
      }
    `;
    const { ir } = compiledIr(source);
    const names = ir.funcs.map((f) => f.name).filter((n) => n.startsWith("apply$d"));
    // apply(a,1) twice shares one instance (equal facts); b, c, d land three
    // more; the fifth distinct argument set keeps the original — the
    // MAX_INSTANCES_PER_FUNCTION law.
    assert.equal(names.length, 4, "four instances: the shared a-pair plus b, c, d");
    const main = ir.funcs.find((f) => f.name === "main");
    assert.ok(main);
    const originalCalls = callsOf(main).filter((call) => call.func === "apply");
    assert.equal(originalCalls.length, 1, "the fifth distinct argument set keeps the indirect form");
    const { value } = await runMain(source);
    // per fn k: (196607+k)+(196608+k)+(196609+k); the a-pair runs twice.
    assert.equal(value, 3538974);
  });

  it("a callee whose parameter is reassigned inside its loop refuses the clone", async () => {
    const source = `
      fn twice(x: i32) -> i32 { return x * 2; }
      fn flippy(f: (i32) -> i32, v: i32) -> i32 {
        let mut g = f;
        let mut acc = 0;
        let mut i = 0;
        let mut pad = v;
        pad += pad + 1; pad += pad + 1; pad += pad + 1; pad += pad + 1;
        pad += pad + 1; pad += pad + 1; pad += pad + 1; pad += pad + 1;
        while i < 3 {
          acc += g(i) + pad / (pad / 2 + 1);
          if i == 0 { g = fn(x: i32) -> i32 { return x * 10; }; }
          i += 1;
        }
        acc + v
      }
      fn main() -> i32 {
        flippy(twice, 1)
      }
    `;
    const { ir } = compiledIr(source);
    const clones = ir.funcs.filter((f) => f.name.startsWith("flippy$d"));
    assert.equal(clones.length, 0, "no rewrite inside the clone: no clone commits");
    const main = ir.funcs.find((f) => f.name === "main");
    assert.ok(main);
    assert.ok(callsOf(main).some((c) => c.func === "flippy"), "the site keeps the original");
    const { value } = await runMain(source);
    // The reassignment answers through the indirect form: the pad term adds
    // 511/256 = 1 per iteration, so (0*2+1) + (10*1+1) + (10*2+1) + v = 34.
    assert.equal(value, 34);
  });

  it("the specialization carries through a struct's fn-valued fields and folds the scalar words", async () => {
    // The lazy-driver shape: the terminal reads its stage closures and its
    // flags from the view struct's fields; the construction happens in main
    // (the inliner flattened it there), the dispatch happens two call layers
    // deep (the terminal, then the composed stage closure).
    const source = `
      fn isEven(x: i32) -> bool { x % 2 == 0 }
      fn double(x: i32) -> i32 { x * 2 }
      struct View {
        data: Array[i32],
        keep: (i32) -> bool,
        hasKeep: bool,
        f: (i32) -> i32,
        hasMap: bool,
        limit: i32,
      }
      fn wrap(v: View, g: (i32) -> i32) -> View {
        let oldF = v.f;
        let newF = fn(x: i32) -> i32 { g(oldF(x)) };
        View { data: v.data, keep: v.keep, hasKeep: v.hasKeep, f: newF, hasMap: true, limit: v.limit }
      }
      fn terminal(self: View) -> i32 {
        let data = self.data;
        let keep = self.keep;
        let f = self.f;
        let limit = self.limit;
        let n = data.len();
        let mut total = 0;
        let mut seen = 0;
        let mut i = 0;
        while i < n {
          if keep(data[i]) {
            total += f(i);
            seen += 1;
          }
          i += 1;
        }
        total + limit * seen * 0
      }
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        let mut i = 0;
        while i < 8 { xs.push(i); i += 1; }
        let base = View { data: xs, keep: isEven, hasKeep: false, f: double, hasMap: false, limit: -1 };
        let composed = wrap(base, double);
        terminal(composed)
      }
    `;
    const { ir } = compiledIr(source);
    const inst = ir.funcs.find((f) => f.name.startsWith("terminal$d"));
    assert.ok(inst, "the terminal specializes on the struct's field facts");
    assert.equal(indirectCount(inst), 0, "the fused loop's dispatches are direct");
    let hasLimitLoad = false;
    let hasLimitConst = false;
    walk(inst.body, (instr) => {
      if (instr.k === "loadField" && instr.offset === 32) hasLimitLoad = true;
      if (instr.k === "const" && instr.wasm === "i32" && instr.value === -1) hasLimitConst = true;
    });
    assert.equal(hasLimitLoad, false, "the take bound's field load folded to its construction constant");
    assert.equal(hasLimitConst, true, "the folded constant stands in the clone");
    // The composed stage's own body specializes on its capture facts: a
    // clone of the closure body with zero indirect dispatches.
    const closureClones = ir.funcs.filter((f) => /^closure\$\d+\$d\d+$/.test(f.name));
    assert.equal(closureClones.length, 1, "the composed stage's body specializes once");
    assert.equal(indirectCount(closureClones[0]!), 0, "the capture dispatches are direct");
    const { value } = await runMain(source);
    // keep = isEven over 0..7: survivors 0, 2, 4, 6; f(x) = double(double(x))
    // (the wrap composes onto the base's double): 0+8+16+24.
    assert.equal(value, 48);
  });

  it("a trait-object argument specializes on the vtable and dispatches the thunk direct", async () => {
    const source = `
      trait Shape {
        fn area(self) -> i32;
        fn perimeter(self) -> i32;
      }
      struct Sq { s: i32 }
      impl Shape for Sq {
        fn area(self) -> i32 { return self.s * self.s; }
        fn perimeter(self) -> i32 { return self.s * 4; }
      }
      struct Ci { r: i32 }
      impl Shape for Ci {
        fn area(self) -> i32 { return self.r * 3; }
        fn perimeter(self) -> i32 { return self.r * 6; }
      }
      fn describe(d: dyn Shape) -> i32 {
        let mut acc = 0;
        let mut i = 0;
        let mut pad = d.perimeter();
        pad += pad + 1; pad += pad + 1; pad += pad + 1; pad += pad + 1;
        pad += pad + 1; pad += pad + 1; pad += pad + 1; pad += pad + 1;
        while i < 4 { acc += d.perimeter() + pad / (pad / 2 + 1); i += 1; }
        acc
      }
      fn main() -> i32 {
        let proven = Sq { s: 5 } as dyn Shape;
        let mut picks: Array[dyn Shape] = Array.new();
        picks.push(Sq { s: 2 } as dyn Shape);
        picks.push(Ci { r: 7 } as dyn Shape);
        return describe(proven) + describe(picks.get(0)) + describe(picks.get(1));
      }
    `;
    const { ir } = compiledIr(source);
    const clones = ir.funcs.filter((f) => f.name.startsWith("describe$d"));
    assert.equal(clones.length, 1, "the provable upcast specializes describe on its vtable");
    assert.equal(indirectCount(clones[0]!), 0, "the clone's dispatch is the direct dyn thunk (the biased vtable slot)");
    const original = ir.funcs.find((f) => f.name === "describe");
    assert.ok(original && indirectCount(original) > 0, "the heap-read sites keep the indirect form");
    const { value } = await runMain(source);
    // The padded arithmetic (per describe: 4*(perimeter + pad/(pad/2+1))
    // after eight `p += p + 1` doublings) is the program's fixed answer; the
    // level and switch twins below in this file hold it identical.
    assert.equal(value, 292);
  });

  it("the off build keeps the indirect form; a no-surface program is byte-identical across the switch", () => {
    const surface = `
      fn twice(x: i32) -> i32 { return x * 2; }
      ${BIG_APPLY}
      fn main() -> i32 {
        return apply(twice, 1);
      }
    `;
    const on = compiledIr(surface);
    const off = compiledIr(surface, { devirtInterOpt: false });
    assert.equal(on.ir.funcs.some((f) => f.name.startsWith("apply$d")), true, "the on build specializes");
    assert.equal(off.ir.funcs.some((f) => f.name.startsWith("apply$d")), false, "the off build never clones");
    assert.equal(
      Buffer.from(on.wasm).equals(Buffer.from(off.wasm)),
      false,
      "the surface shape's bytes differ across the switch",
    );
    const original = off.ir.funcs.find((f) => f.name === "apply");
    assert.ok(original && indirectCount(original) > 0, "the off build's dispatch stays indirect");

    const plain = `
      fn main() -> i32 {
        let mut acc = 0;
        let mut i = 0;
        while i < 10 { acc += i * i; i += 1; }
        acc
      }
    `;
    const plainOn = compiledIr(plain);
    const plainOff = compiledIr(plain, { devirtInterOpt: false });
    assert.equal(
      Buffer.from(plainOn.wasm).equals(Buffer.from(plainOff.wasm)),
      true,
      "a program with no specialization surface compiles byte-identically on both sides of the switch",
    );
  });

  it("none stands down entirely; size specializes at the halved budgets; every level answers alike", async () => {
    const source = `
      fn twice(x: i32) -> i32 { return x * 2; }
      ${BIG_APPLY}
      fn main() -> i32 {
        return apply(twice, 1);
      }
    `;
    const none = compiledIr(source, { opt: "none" });
    assert.equal(none.ir.funcs.some((f) => f.name.includes("$d")), false, "none: no clones");
    const { ir: sizeIr } = compiledIr(source, { opt: "size" });
    assert.equal(sizeIr.funcs.some((f) => f.name.startsWith("apply$d")), true, "size specializes at the halved budgets");
    const answers = new Set<string>();
    for (const opt of ["none", "size", "speed"] as const) {
      const { value } = await runMain(source, { opt });
      answers.add(String(value));
    }
    assert.deepEqual([...answers], ["1179642"], "every level answers the specialized law's value");
  });

  it("the per-module budget: one spent instance refuses the second big site, and a later cheap site still specializes", async () => {
    // The budget is per-module: one pool of SPECIALIZE_GLOBAL_INSTR_BUDGET
    // instructions the whole pass draws from, spent by landed clones in
    // module order (functions walk in module order, sites in body walk
    // order). The premise here: `big`'s body is affordable ONCE but not
    // twice, and the remainder still affords `slow` — measured with the
    // pass's own metric on the none build (whose bodies are the pass-time
    // bodies; every shrinking pass runs later). The second site's refusal
    // is the budget's alone: the instance cap (MAX_INSTANCES_PER_FUNCTION
    // = 4) and the depth cap both leave it room, and its seed key differs
    // from the first site's — the cheap site landing AFTER the refusal
    // pins that a spent budget starves only what no longer fits.
    const steps: string[] = [];
    for (let i = 0; i < 3000; i++) steps.push("    s += s + 1;");
    const source = `
      fn big(f: (i32) -> i32, v: i32) -> i32 {
        let mut s = v;
${steps.join("\n")}
        let mut w = 0;
        let mut t = 0;
        while t < 3 { w += f(s + t); t += 1; }
        w
      }
      fn slow(f: (i32) -> i32, v: i32) -> i32 {
        let mut p = v;
        p += p + 1; p += p + 1; p += p + 1; p += p + 1;
        p += p + 1; p += p + 1; p += p + 1; p += p + 1;
        let mut acc = f(p);
        acc += f(v);
        acc
      }
      fn twice(x: i32) -> i32 { return x * 2; }
      fn thrice(x: i32) -> i32 { return x * 3; }
      fn main() -> i32 {
        let a = big(twice, 1);
        let b = big(thrice, 1);
        let c = slow(twice, 1);
        a + b + c
      }
    `;
    const none = compiledIr(source, { opt: "none" });
    const bigFn = none.ir.funcs.find((f) => f.name === "big");
    const slowFn = none.ir.funcs.find((f) => f.name === "slow");
    assert.ok(bigFn && slowFn, "expected big and slow");
    const bigSize = instrCount(bigFn.body);
    const slowSize = instrCount(slowFn.body);
    assert.ok(
      bigSize <= SPECIALIZE_GLOBAL_INSTR_BUDGET,
      `the first clone of big must be affordable: ${bigSize} vs ${SPECIALIZE_GLOBAL_INSTR_BUDGET}`,
    );
    assert.ok(
      2 * bigSize > SPECIALIZE_GLOBAL_INSTR_BUDGET,
      `a second instance of big must be unaffordable: 2 * ${bigSize} vs ${SPECIALIZE_GLOBAL_INSTR_BUDGET}`,
    );
    assert.ok(
      SPECIALIZE_GLOBAL_INSTR_BUDGET - bigSize >= slowSize,
      `the spent remainder must still afford slow: ${SPECIALIZE_GLOBAL_INSTR_BUDGET - bigSize} vs ${slowSize}`,
    );

    const { ir } = compiledIr(source);
    const bigClones = ir.funcs.filter((f) => f.name.startsWith("big$d"));
    assert.equal(bigClones.length, 1, "exactly one instance of big landed");
    const main = ir.funcs.find((f) => f.name === "main");
    assert.ok(main, "expected main");
    const targets = callsOf(main)
      .map((c) => c.func)
      .filter((n) => n.startsWith("big") || n.startsWith("slow"));
    assert.deepEqual(
      targets,
      ["big$d0", "big", "slow$d1"],
      "body-walk order: the first site redirects, the spent budget keeps the second on the original, the later cheap site still specializes",
    );
    const original = ir.funcs.find((f) => f.name === "big");
    assert.ok(original && indirectCount(original) > 0, "the refused site's callee keeps the indirect form");
    const slowClone = ir.funcs.find((f) => f.name === "slow$d1");
    assert.ok(slowClone && indirectCount(slowClone) === 0, "the cheap site's clone dispatches direct");
    const { value } = await runMain(source);
    // 3000 `s += s + 1` steps wrap i32 into the -1 fixed point, so each big
    // site answers f(-1) + f(0) + f(1) = 0 (the second through the original's
    // indirect form, the same math); slow's pad reaches 511 and answers
    // 2 * 511 + 2 = 1024 through its specialized dispatch.
    assert.equal(value, 1024);
  });

  it("a mutating call kills the object fact: the post-call field read's dispatch stays indirect while the identities ride", async () => {
    // The callee-updated-after-analysis law (the mutating-call kill): a
    // direct call whose callee carries a borrowed receiver that writes
    // through the object (`mut self`, with `writesThroughParam` confirming
    // the write is real) invalidates the construction the caller's facts
    // named. Inside the specialized clone: the field read taken BEFORE the
    // call keeps its identity (the funcref slot is written once at
    // creation — the object it names is that object whatever the write
    // does to the field word), the plain fn parameter rides, and the read
    // taken AFTER the call carries no fact — its dispatch stays for the
    // dynamic path, where it reads the field's new content.
    const source = `
      struct Handler { f: (i32) -> i32 }
      fn twice(x: i32) -> i32 { return x * 2; }
      fn thrice(x: i32) -> i32 { return x * 3; }
      impl Handler {
        fn overwrite(mut self) -> i32 {
          let mut pad = 1;
          pad += pad + 1; pad += pad + 1; pad += pad + 1; pad += pad + 1;
          pad += pad + 1; pad += pad + 1; pad += pad + 1; pad += pad + 1;
          pad += pad + 1; pad += pad + 1; pad += pad + 1; pad += pad + 1;
          pad += pad + 1; pad += pad + 1; pad += pad + 1; pad += pad + 1;
          self.f = thrice;
          pad / (pad / 2 + 1)
        }
      }
      fn driver(mut h: Handler, g: (i32) -> i32, v: i32) -> i32 {
        let stale = h.f;
        let mut pad = v;
        pad += pad + 1; pad += pad + 1; pad += pad + 1; pad += pad + 1;
        pad += pad + 1; pad += pad + 1; pad += pad + 1; pad += pad + 1;
        let mark = h.overwrite();
        let fresh = h.f;
        let mixed = pad / (pad / 2 + 1);
        stale(v) + fresh(v) + g(v) + mark + mixed
      }
      fn main() -> i32 {
        driver(Handler { f: twice }, thrice, 3)
      }
    `;
    const { ir } = compiledIr(source);
    const original = ir.funcs.find((f) => f.name === "driver");
    assert.ok(original && indirectCount(original) === 3, "the unspecialized body dispatches all three reads");
    const clone = ir.funcs.find((f) => f.name.startsWith("driver$d"));
    assert.ok(clone, "the driver specializes on its seeded facts");
    assert.equal(indirectCount(clone), 1, "exactly the post-call field read's dispatch stays indirect");
    // The surviving indirect is the read taken after the mutating call: it
    // walks after `call Handler__overwrite` in the clone's body order.
    const ops: string[] = [];
    walk(clone.body, (instr) => {
      if (instr.k === "call") ops.push(`call:${instr.func}`);
      if (instr.k === "callIndirect") ops.push("callIndirect");
    });
    const overwriteAt = ops.indexOf("call:Handler__overwrite");
    const indirectAt = ops.indexOf("callIndirect");
    assert.ok(
      overwriteAt !== -1 && indirectAt > overwriteAt,
      `the surviving dispatch must follow the write: ${ops.join(", ")}`,
    );
    const { value } = await runMain(source);
    // stale dispatches the pre-call object (twice: 6), fresh reads the
    // field the write replaced (thrice: 9 — through the kept indirect),
    // g rides its parameter fact (thrice: 9); pad 511 and mark each add 1.
    assert.equal(value, 26);
  });
});

describe("devirt-inter: a trap inside the specialized dispatch under panic = unwind", () => {
  // The specialization shapes above were judged on abort builds only. This
  // leg compiles the big-callee shape with `panic: "unwind"`: the stable
  // closure commits the specialized instance (the precondition below pins
  // it) and the dispatched body's division fault fires inside the clone's
  // hot loop. The landing pads must unwind the clone's frame and the
  // caller's — releasing the closure object among the rest — and the
  // record must read exactly as an abort build's does.
  const source = `
    ${BIG_APPLY}
    fn main() -> i32 {
      let zero = 0;
      let g = fn(x: i32) -> i32 { return (x + 196606) / zero; };
      let mut acc = 0;
      let mut i = 0;
      while i < 2 {
        acc += apply(g, i);
        i += 1;
      }
      acc
    }
  `;

  it("the stable closure commits its instance in the unwinding build", () => {
    const { ir } = compiledIr(source, { build: { panic: "unwind" } });
    const clone = ir.funcs.find((f) => f.name.startsWith("apply$d"));
    assert.ok(clone, "the proven site must specialize under unwind too");
    assert.equal(indirectCount(clone), 0, "the clone's dispatch is direct");
  });

  async function trapRecordOf(opts?: { build: { panic: "abort" | "unwind" } }) {
    const result = compile(
      source,
      opts as Parameters<typeof compile>[1],
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError);
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    return {
      kind: view.getUint32(TRAP_RECORD_ADDR, true),
      index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
      length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
      state: trapState(instance),
      live: (instance.exports["__rho_live_objects"] as () => number)(),
    };
  }

  it("the trap inside the clone unwinds leak-free, byte-equal to the abort twin's record", async () => {
    const unwind = await trapRecordOf({ build: { panic: "unwind" } });
    assert.equal(unwind.kind, TRAP_KIND_DIV_FAULT);
    assert.equal(unwind.index, 0, "the divisor's bits");
    // The first dispatched call rides apply's v = i = 0: sixteen
    // `s += s + 1` steps land s at 65535, the halving step at 98302, and
    // the closure divides 98302 + 196606 = 294908 by zero.
    assert.equal(unwind.length, 294908, "the dividend's bits");
    assert.equal(unwind.state.leaked, 0, "the pads released the closure and the clone's frame");
    assert.equal(unwind.live, 0);
    const abort = await trapRecordOf({ build: { panic: "abort" } });
    assert.deepEqual(
      [abort.kind, abort.index, abort.length],
      [unwind.kind, unwind.index, unwind.length],
      "the two panic modes leave the same record",
    );
  });
});
