import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, TRAP_RECORD_ADDR, check, formatResult, parse } from "../src/index.js";
import type { IrInstr, IrModule } from "../src/ir.js";

/**
 * The range law's pins: the compiler-provided Range value struct's layout,
 * the zero-allocation law, the invariant-trap records for the computed
 * edge cases, and the E-code refusals the literal spellings carry. The
 * behavior tables (step, rev, len, the negative-step twin, the top-of-type
 * termination) live in tests/syntax/range-values.rho; the precedence pins
 * live in parser.test.ts.
 */

/** Every heap allocation shape a range program must never emit. */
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

async function run(source: string, path = "range-pins.rho"): Promise<{ ret: unknown; liveObjects: number; stdout: string }> {
  const compiled = compile(source, { path });
  assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
  let stdout = "";
  const instance = await instantiateRho(compiled.wasm!.slice(), (text, fd) => {
    if (fd === 1) stdout += text;
  });
  const ret = (instance.exports["main"] as () => unknown)();
  const liveObjects = (instance.exports["__rho_live_objects"] as () => number)();
  return { ret, liveObjects, stdout };
}

describe("range values: the layout and allocation law", () => {
  it("sizeOf(Range) answers the four-word total", async () => {
    const { ret } = await run("fn main() -> i32 { sizeOf(Range) }");
    assert.equal(ret, 16);
  });

  it("a range value allocates nothing — binding, step, rev, len, call and walk", async () => {
    const src = `
      fn walk(r: Range) -> i32 {
        let mut n = 0;
        for v in r {
          n += v;
        }
        return n;
      }
      fn main() -> i32 {
        let r = 0..6;
        let stepped = r.step(2);
        let reversed = stepped.rev();
        let count = reversed.len();
        let mut copy = reversed;
        copy.start = 1;
        let passed = walk(r);
        count + passed + copy.start
      }
    `;
    const compiled = compile(src, { path: "range-alloc.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.ir !== undefined);
    assert.equal(heapAllocations(compiled.ir), 0, "a range value must never allocate");
    const { ret, liveObjects } = await run(src);
    // len(reversed 0..6 step 2) = 3; walk(0..6) = 15; copy.start = 1
    assert.equal(ret, 3 + 15 + 1);
    assert.equal(liveObjects, 0);
  });

  it("an open-ended slice allocates nothing", async () => {
    const src = `
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(4);
        xs.push(5);
        xs.push(6);
        let mut got = 0;
        {
          let a = xs[..2];
          got += a[0] + a.len();
        }
        {
          let b = xs[1..];
          got += b[0] * 10 + b.len();
        }
        {
          let c = xs[..];
          got += c[2] * 100 + c.len();
        }
        got
      }
    `;
    const compiled = compile(src, { path: "range-openslice.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.ir !== undefined);
    assert.equal(heapAllocations(compiled.ir), 0, "an open slice must allocate nothing");
    const { ret, liveObjects } = await run(src);
    // a: 4 + 2; b: 5*10 + 2; c: 6*100 + 3
    assert.equal(ret, 6 + 52 + 603);
    assert.equal(liveObjects, 0);
  });

  it("a range component through an impl Index allocates nothing beyond the overload", async () => {
    const src = `
      struct Torch {
        cells: Array[i32],
      }
      impl Index for Torch {
        type Item = i32;
        fn get(self, i: i32) -> i32 {
          return self.cells[i];
        }
        fn set(mut self, i: i32, v: i32) {
          self.cells[i] = v;
        }
        fn get(self, r: Range) -> i32 {
          let mut n = 0;
          for v in r {
            n += self.cells[v];
          }
          return n;
        }
      }
      fn main() -> i32 {
        let mut cells: Array[i32] = Array.new();
        cells.push(10);
        cells.push(20);
        cells.push(30);
        let mut t = Torch { cells: cells };
        t.set(0, 10);
        t.set(1, 20);
        t.set(2, 30);
        let r = 0..3;
        t[r]
      }
    `;
    const compiled = compile(src, { path: "range-impl-index.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.ir !== undefined);
    // The only allocation in the program is the Array's own object (the
    // struct literal moves the reference); the Range value rides inline and
    // the overload's walk allocates nothing.
    assert.equal(heapAllocations(compiled.ir), 1);
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 60);
    assert.equal(liveObjects, 0);
  });
});

describe("range values: the invariant trap at the computed edges", () => {
  async function trapRecordOf(source: string): Promise<{ kind: number; w1: number; w2: number; w3: number }> {
    const result = compile(source, { path: "range-trap.rho" });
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
      w1: view.getInt32(TRAP_RECORD_ADDR + 4, true),
      w2: view.getInt32(TRAP_RECORD_ADDR + 8, true),
      w3: view.getInt32(TRAP_RECORD_ADDR + 12, true),
    };
  }

  it("a computed step of zero traps at the walk with (flags, 0)", async () => {
    const rec = await trapRecordOf(
      "fn mk(z: i32) -> Range { return (0..6).step(z); }\nfn main() -> i32 { let mut n = 0; for v in mk(0) { n += 1; } return n; }",
    );
    assert.equal(rec.kind, 14, "the invariant trap");
    assert.equal(rec.w1, 3, "the flags word: start and end set");
    assert.equal(rec.w2, 0, "the offending step");
  });

  it("a computed step of i32's minimum traps at the walk", async () => {
    const rec = await trapRecordOf(
      "fn mk(z: i32) -> Range { return (0..6).step(z); }\nfn main() -> i32 { let mut n = 0; for v in mk(-2147483648) { n += 1; } return n; }",
    );
    assert.equal(rec.kind, 14);
    assert.equal(rec.w1, 3);
    assert.equal(rec.w2, -2147483648);
  });

  it("a len() whose count does not fit i32 traps naming the overflow", async () => {
    const rec = await trapRecordOf("fn main() -> i32 { return (0..=2147483647).len(); }");
    assert.equal(rec.kind, 14);
    assert.equal(rec.w1, 7, "the flags word: start and end set, inclusive");
    assert.equal(rec.w2, 1);
  });

  it("a start-unset flags word traps at the walk with (flags, step)", async () => {
    const rec = await trapRecordOf(
      "fn main() -> i32 { let mut r = 0..4; r.flags = 2; let mut n = 0; for v in r { n += 1; } return n; }",
    );
    assert.equal(rec.kind, 14, "the invariant trap");
    assert.equal(rec.w1, 2, "the flags word: end set, start unset");
    assert.equal(rec.w2, 1, "the step word");
  });

  it("an end-unset flags word traps at the walk with (flags, step)", async () => {
    const rec = await trapRecordOf(
      "fn main() -> i32 { let mut r = 0..4; r.flags = 1; let mut n = 0; for v in r { n += 1; } return n; }",
    );
    assert.equal(rec.kind, 14, "the invariant trap");
    assert.equal(rec.w1, 1, "the flags word: start set, end unset");
    assert.equal(rec.w2, 1, "the step word");
  });

  it("a len() whose span starts at i32's minimum traps at the walk", async () => {
    const rec = await trapRecordOf("fn main() -> i32 { return (-2147483648..0).len(); }");
    assert.equal(rec.kind, 14);
    assert.equal(rec.w1, 3, "the flags word: start and end set");
    assert.equal(rec.w2, 1, "the step word");
  });
});

describe("range values: the inclusive walk's successor guard", () => {
  it("the inclusive range's counter loop guards the increment with an equality break", () => {
    // The termination pin without the 2^31-visit run: the counter loop's
    // equality guard against the end bound fires before the i32 increment,
    // so the step at i32's maximum never wraps negative and the walk stops.
    const compiled = compile(
      "fn main() -> i32 { let mut n: i64 = 0; for v in 0..=2147483647 { n += 1; } return n as i32; }",
      { path: "range-termination.rho" },
    );
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.ir !== undefined);
    const main = compiled.ir.funcs.find((f) => f.name === "main");
    assert.ok(main !== undefined, "main must lower");
    const endConst = main.body.find(
      (i): i is Extract<IrInstr, { k: "const" }> => i.k === "const" && Number(i.value) === 2147483647,
    );
    assert.ok(endConst !== undefined, "the inclusive end bound lowers as a constant local");
    const loop = main.body.find((i): i is Extract<IrInstr, { k: "while" }> => i.k === "while");
    assert.ok(loop !== undefined, "the range walk lowers as a while");
    const cond = loop.condInstrs.find(
      (i): i is Extract<IrInstr, { k: "binop" }> => i.k === "binop",
    );
    assert.ok(cond !== undefined);
    assert.equal(cond.op, "le", "the header tests the counter against the end");
    assert.equal(cond.rhs, endConst.dst);
    // The break arm's spelling rode the structured-SSA flip (the substrate's
    // legalize re-spells the loop body's writeback store into BOTH of the
    // body's exits — the break arm and the fall-through — so the arm now
    // opens with the body's own stores before the brk). The law the pin
    // holds is the termination one: the arm is stores-then-brk (never the
    // counter's increment — the wrap-capable step must stay after the arm),
    // the guard compares the counter against the end bound, and the
    // guard-firing iteration's body effect PERSISTS (the runtime companion
    // below answers 11 for 0..=10, which only the arm's own store can
    // produce).
    const guardIdx = loop.body.findIndex(
      (i) =>
        i.k === "if" &&
        i.then.length >= 1 &&
        i.then[i.then.length - 1]!.k === "brk" &&
        i.then.every((t) => t.k === "storeLocal" || t.k === "brk"),
    );
    assert.ok(guardIdx > 0, "the inclusive step carries its equality-break guard");
    const guard = loop.body[guardIdx - 1] as Extract<IrInstr, { k: "binop" }>;
    assert.equal(guard.k, "binop");
    assert.equal(guard.op, "eq", "the guard compares the counter against the bound");
    assert.equal(guard.rhs, endConst.dst);
    assert.equal(guard.lhs, cond.lhs, "the guard reads the loop's own counter");
    const breakIf = loop.body[guardIdx] as Extract<IrInstr, { k: "if" }>;
    assert.equal(breakIf.k, "if");
    assert.equal(breakIf.cond, guard.dst, "the break rides the equality's answer");
    const step = loop.body
      .slice(guardIdx + 1)
      .find(
        (i): i is Extract<IrInstr, { k: "binop" }> =>
          i.k === "binop" && i.op === "add" && i.lhs === guard.lhs,
      );
    assert.ok(step !== undefined, "the counter increment follows the guard");
    assert.equal(step.wasm, "i32", "the counter is the i32 word");
    const one = loop.body.find(
      (i): i is Extract<IrInstr, { k: "const" }> =>
        i.k === "const" && i.dst === step.rhs && Number(i.value) === 1,
    );
    assert.ok(one !== undefined, "the increment is by one");
    // The counter's writeback, both spellings the pipeline produces: the MIR
    // one stores the step's answer back into the counter's slot; the
    // structured-SSA legalize coalesces the copy, so the increment itself
    // writes the counter's row (step.dst === guard.lhs, the lhs's own row).
    const storeBack =
      step.dst === guard.lhs ||
      loop.body.some(
        (i): i is Extract<IrInstr, { k: "storeLocal" }> =>
          i.k === "storeLocal" && i.src === step.dst && i.dst === guard.lhs,
      );
    assert.ok(storeBack, "the step writes the counter back");
  });

  it("the guard-firing iteration's body effect persists (0..=10 answers 11)", async () => {
    // The termination guard's own run, small enough to execute: the walk's
    // last iteration is the one the equality break fires in, and the body's
    // writeback store rides the break arm (the substrate's spelling since
    // the structured-SSA flip) — so the body's effect on that iteration must
    // still land. 11 is only the break arm's store answering; a spelling
    // that dropped the arm's store would answer 10.
    const { ret, liveObjects } = await run(
      "fn main() -> i32 { let mut n: i64 = 0; for v in 0..=10 { n += 1; } return n as i32; }",
    );
    assert.equal(ret, 11);
    assert.equal(liveObjects, 0);
  });
});

describe("range values: the compiler-provided surface", () => {
  it("the Range name resolves in type positions and refuses a user re-declaration", () => {
    const ok = check("fn f(r: Range) -> i32 { return r.len(); }\nfn main() -> i32 { return f(0..4); }");
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
    const dup = check("struct Range { x: i32 }\nfn main() -> i32 { return 0; }");
    assert.equal(dup.ok, false);
    const dupErr = dup.diagnostics.find((d) => d.severity === "error");
    assert.ok(dupErr !== undefined);
    assert.equal(dupErr.message, "type 'Range' is already defined");
  });

  it("a literal unset endpoint refuses with the law's message, never a parse error", () => {
    for (const spelling of ["let r = 0..;", "let r = ..5;", "let n = (0..).len();"]) {
      const src = `fn main() -> i32 { ${spelling} return 0; }`;
      const result = check(src);
      const err = result.diagnostics.find((d) => d.severity === "error");
      assert.ok(err !== undefined, `${spelling} must refuse`);
      assert.equal(err.code, "E0208");
      assert.ok(
        err.message.includes("a range with an unset endpoint has no iteration and no length outside a sized bracket"),
        `${spelling}: ${err.message}`,
      );
    }
  });
});

describe("range values: the formatter prints ranges back", () => {
  it("ranges round-trip and fmt-of-fmt is idempotent", () => {
    const cases = [
      "fn main() -> i32 {\n  let n = 5;\n  let r = 0..n - 1;\n  return 0;\n}\n",
      "fn main() -> i32 {\n  let r = 0..=9;\n  return 0;\n}\n",
      "fn main() -> i32 {\n  let r = (0..6).step(2).rev();\n  return 0;\n}\n",
      "fn main() -> i32 {\n  for x in 0..n - 1 {\n    s += x;\n  }\n  return 0;\n}\n",
      "fn main() -> i32 {\n  let b = r == (0..4);\n  return 0;\n}\n",
    ];
    for (const src of cases) {
      const first = formatResult(src);
      assert.equal(first.unplacedComments, 0, src);
      assert.equal(first.diagnostics.length, 0, JSON.stringify(first.diagnostics));
      // The printed text re-parses to the same shape and fmt-of-fmt holds.
      assert.equal(parse(first.text).diagnostics.length, 0, first.text);
      const second = formatResult(first.text);
      assert.equal(second.text, first.text, `fmt-of-fmt drifted for: ${first.text}`);
    }
  });

  it("open slices print bare and '..=' spells back", () => {
    const src = "fn main() -> i32 {\n  let s = xs[..2];\n  let t = xs[1..];\n  let u = xs[..];\n  return 0;\n}\n";
    const first = formatResult(src);
    assert.equal(first.diagnostics.length, 0);
    assert.ok(first.text.includes("xs[..2]"), first.text);
    assert.ok(first.text.includes("xs[1..]"), first.text);
    assert.ok(first.text.includes("xs[..]"), first.text);
    const second = formatResult(first.text);
    assert.equal(second.text, first.text);
  });
});
