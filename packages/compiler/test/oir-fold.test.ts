import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  instantiateRho,
  lowerCheckedForTest,
  TRAP_RECORD_ADDR,
  TRAP_KIND_DIV_FAULT,
} from "../src/index.js";
import { runPassPipeline, pipelineConfigOf } from "../src/pipeline.js";
import { isGuardedInlineEnum } from "../src/types.js";
import type { IrInstr } from "../src/ir.js";

/**
 * The fold step's own pins (oir/fold.ts — the declared-law value rewrites
 * the `oir-constprop` descriptor drives). The constprop suite pins the
 * pass's configuration law and a few representative shapes; nothing held
 * the TABLE to its documented trap shapes and bit laws. These pins hold,
 * each at the IR (the instruction the rewrite must keep or must delete)
 * and at the run (the exact printed bytes or the exact trap record):
 *
 * - the trap shapes stay instructions: a constant MIN / -1 in both
 *   integer widths, a constant zero divisor and a constant zero
 *   remainder divisor — the fold must never claim a value the site
 *   would trap on, and the kept site traps with the exact record (the
 *   divisor's and dividend's bits in the record's words);
 * - the exact shapes fold: 42 / 7 in both widths, MIN % -1 folding to 0
 *   in both widths (wasm defines it so), the shift counts masking
 *   (i32 by 31, i64 by 63), comparisons folding to the 0/1;
 * - the float law: f32 arithmetic rounds per operation (`Math.fround`
 *   once — the printed bytes distinguish it from an f64 computation
 *   rounded at the end), `-1.0 * 0.0` keeps its negative zero apart
 *   from `1.0 * 0.0`, a NaN answer keeps the instruction (0.0 / 0.0
 *   stays a division and runs to the printed `nan`), and a comparison
 *   of known operands folds exactly;
 * - the GVN keys on float constants are bit-exact: a `0.0 * a` site
 *   commons with its twin while the `-0.0 * a` site beside it stays
 *   its own value — three muls, two after the commoning, the printed
 *   answer agreeing;
 * - the narrow mask law: byte arithmetic folds to its masked value
 *   (250 + 6 wraps to 0, 250 * 2 wraps to 244), the same law the
 *   emitter spells at runtime;
 * - the GVN refuses the RC machine's managed rows: a const whose
 *   destination is a plain heap slot or a guarded inline enum's group
 *   slot is consumable, so it never commons (a call consumes every
 *   managed argument position — commoning would name one row twice, or
 *   repoint a second read at an already-consumed row, the E9000
 *   use-after-move the balance verifier throws on; the TCO trampoline
 *   wrappers' `$tco.seed` temps are the shape).
 */

/** Every instruction in a body, nested flow included. */
function allInstrs(body: IrInstr[]): IrInstr[] {
  const out: IrInstr[] = [];
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      out.push(instr);
      if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "switch") {
        for (const c of instr.cases) walk(c.body);
        walk(instr.fallback);
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  walk(body);
  return out;
}

/** One function's binop ops (with width) after the fold step ran alone. */
function foldedOps(source: string, fnName = "main"): string[] {
  const checked = check(source, { opt: "speed" });
  assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
  const ir = lowerCheckedForTest(checked);
  runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
    only: ["oir-constprop"],
  });
  return allInstrs(ir.funcs.find((f) => f.name === fnName)!.body)
    .filter((i): i is Extract<IrInstr, { k: "binop" }> => i.k === "binop")
    .map((i) => `${i.op}:${i.wasm}`);
}

async function runMain(source: string): Promise<{
  ended: "returned" | "trap";
  out: string;
  live: number;
  record: number[] | undefined;
}> {
  const result = compile(source, { opt: "speed" });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  let out = "";
  const instance = await instantiateRho(result.wasm!.slice(), (t) => {
    out += t;
  });
  let ended: "returned" | "trap" = "returned";
  let record: number[] | undefined;
  try {
    (instance.exports["main"] as () => unknown)();
  } catch {
    ended = "trap";
    const mem = instance.exports["memory"] as WebAssembly.Memory;
    const dv = new DataView(mem.buffer);
    record = [0, 4, 8, 12].map((o) => dv.getInt32(TRAP_RECORD_ADDR + o, true));
  }
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  return { ended, out, live, record };
}

const I32_TRAP_SHAPES = `fn main() -> i32 {
  let mn = 0 - 2147483647 - 1;
  let d = mn / (0 - 1);
  let z = mn / 0;
  let r = mn % 0;
  print(d); print(z); print(r);
  0
}`;

const I32_MIN_REM_MINUS_ONE = `fn main() -> i32 {
  let mn = 0 - 2147483647 - 1;
  let w = mn % (0 - 1);
  print(w);
  0
}`;

const I32_EXACT_DIV = `fn main() -> i32 {
  let q = 42 / 7;
  print(q);
  0
}`;

const I64_TRAP_SHAPE = `fn main() -> i64 {
  let mn: i64 = 0i64 - 9223372036854775807i64 - 1i64;
  let d = mn / (0i64 - 1i64);
  print(d);
  0i64
}`;

const I64_FOLDS = `fn main() -> i32 {
  let mn: i64 = 0i64 - 9223372036854775807i64 - 1i64;
  let w = mn % (0i64 - 1i64);
  let q = 84i64 / 7i64;
  let s = 1i64 << 65;
  let t = (0i64 - 8i64) >> 1i64;
  print(w);
  print(q);
  print(s);
  print(t);
  0
}`;

const I32_SHIFTS = `fn main() -> i32 {
  let a = 1 << 33;
  let b = (0 - 8) >> 1;
  let c = 255 << 1;
  print(a); print(b); print(c);
  0
}`;

const I32_COMPARISONS = `fn main() -> i32 {
  let t = 3 < 5;
  let f = 5 < 3;
  if t { print(1); }
  if f { print(2); }
  0
}`;

const F32_PER_OP = `fn main() -> i32 {
  let a: f32 = 0.1;
  let s = a + a;
  let m = a * 10.0;
  print(s);
  print(m);
  0
}`;

const NEGATIVE_ZERO = `fn main() -> i32 {
  let z = -1.0 * 0.0;
  let p = 1.0 * 0.0;
  print(z);
  print(p);
  0
}`;

const NAN_KEEPS_SITE = `fn main() -> i32 {
  let n = 0.0 / 0.0;
  print(n);
  0
}`;

const GVN_FLOAT_KEYS = `fn mix(a: f64) -> f64 {
  let z = 0.0 * a;
  let z2 = 0.0 * a;
  let nz = -0.0 * a;
  return z + z2 + nz;
}
fn main() -> i32 {
  print(mix(3.0));
  0
}`;

const BYTE_NARROW_MASK = `fn main() -> i32 {
  let b: byte = 250;
  let c = b + 6;
  let d = b * 2;
  print(c);
  print(d);
  0
}`;

describe("oir-fold: the trap shapes stay instructions", () => {
  it("a constant MIN / -1, a constant zero divisor and a zero remainder divisor keep their sites", () => {
    const ops = foldedOps(I32_TRAP_SHAPES);
    assert.equal(ops.filter((o) => o === "div:i32").length, 2, "both trap divisions stay");
    assert.equal(ops.filter((o) => o === "rem:i32").length, 1, "the zero-remainder divisor stays");
    assert.equal(ops.filter((o) => o.startsWith("sub:")).length, 0, "the exact subs folded away");
  });

  it("the kept MIN / -1 site traps with the divisor's and dividend's bits", async () => {
    const run = await runMain(I32_TRAP_SHAPES);
    assert.equal(run.ended, "trap", "the first kept site traps at run");
    assert.ok(run.record !== undefined);
    assert.equal(run.record![0], TRAP_KIND_DIV_FAULT);
    assert.equal(run.record![1], -1, "the record names the divisor's bits");
    assert.equal(run.record![2], -2147483648, "the record names the dividend's bits");
    assert.ok(run.record![3]! > 0, "the record names the division site");
  });

  it("a constant i64 MIN / -1 keeps its site and traps with the record's words", async () => {
    const ops = foldedOps(I64_TRAP_SHAPE);
    assert.deepEqual(ops, ["div:i64"], "only the trap division stays");
    const run = await runMain(I64_TRAP_SHAPE);
    assert.equal(run.ended, "trap");
    assert.ok(run.record !== undefined);
    assert.equal(run.record![0], TRAP_KIND_DIV_FAULT);
    assert.equal(run.record![1], -1, "the divisor's low word");
    assert.equal(run.record![2], 0, "i64 MIN's low word is zero — the dividend's low word rides the record");
  });
});

describe("oir-fold: the exact shapes fold", () => {
  it("an exact i32 division folds away and the run answers the quotient", async () => {
    assert.deepEqual(foldedOps(I32_EXACT_DIV), [], "the exact division folded");
    const run = await runMain(I32_EXACT_DIV);
    assert.equal(run.out, "6");
    assert.equal(run.live, 0);
  });

  it("MIN % -1 folds to zero in both widths (wasm defines it so)", async () => {
    assert.deepEqual(foldedOps(I32_MIN_REM_MINUS_ONE), [], "the i32 remainder folded");
    const run = await runMain(I32_MIN_REM_MINUS_ONE);
    assert.equal(run.out, "0");
    assert.equal(run.live, 0);
    assert.equal(foldedOps(I64_FOLDS, "main").filter((o) => o === "rem:i64").length, 0, "the i64 remainder folded too");
  });

  it("the shift counts mask: i32 by 31, i64 by 63", async () => {
    assert.deepEqual(foldedOps(I32_SHIFTS), [], "every constant shift folded under the masked law");
    const run = await runMain(I32_SHIFTS);
    assert.equal(run.out, "2-4510", "1<<33 is 2, -8>>1 is -4, 255<<1 is 510");
    assert.equal(run.live, 0);
    const i64ops = foldedOps(I64_FOLDS);
    assert.equal(i64ops.filter((o) => o.startsWith("sh")).length, 0, "the i64 shifts folded too");
    const i64run = await runMain(I64_FOLDS);
    assert.equal(i64run.out, "0122-4", "MIN%-1 is 0, 84/7 is 12, 1<<65 masks to 1<<1 = 2, -8>>1 is -4");
    assert.equal(i64run.live, 0);
  });

  it("comparisons of known operands fold to the 0/1", async () => {
    assert.deepEqual(foldedOps(I32_COMPARISONS), [], "the comparisons folded");
    const run = await runMain(I32_COMPARISONS);
    assert.equal(run.out, "1", "the true comparison printed once, the false never did");
    assert.equal(run.live, 0);
  });
});

describe("oir-fold: the float law", () => {
  it("f32 arithmetic rounds per operation: the printed bytes name the fround-once answers", async () => {
    assert.deepEqual(foldedOps(F32_PER_OP), [], "the f32 sites folded");
    const run = await runMain(F32_PER_OP);
    assert.equal(run.out, "0.21.0", "0.1f+0.1f is 0.2 and 0.1f*10 is exactly 1.0 — the per-op rounding an f64 computation rounded at the end would not spell");
    assert.equal(run.live, 0);
  });

  it("negative zero stays apart from positive zero", async () => {
    assert.deepEqual(foldedOps(NEGATIVE_ZERO), [], "both products folded");
    const run = await runMain(NEGATIVE_ZERO);
    assert.equal(run.out, "-0.00.0", "-1.0*0.0 keeps its negative zero, 1.0*0.0 keeps its positive zero");
    assert.equal(run.live, 0);
  });

  it("a NaN answer keeps the instruction: the site stays and the run prints nan", async () => {
    assert.deepEqual(foldedOps(NAN_KEEPS_SITE), ["div:f64"], "the non-finite answer refused the fold");
    const run = await runMain(NAN_KEEPS_SITE);
    assert.equal(run.ended, "returned", "a float division by zero never traps");
    assert.equal(run.out, "nan", "the kept site computed the NaN at run");
    assert.equal(run.live, 0);
  });
});

describe("oir-fold: the GVN keys on float constants are bit-exact", () => {
  it("0.0 * a commons with its twin; the -0.0 * a site beside it stays its own value", async () => {
    const checked = check(GVN_FLOAT_KEYS, { opt: "speed" });
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    const ir = lowerCheckedForTest(checked);
    const before = allInstrs(ir.funcs.find((f) => f.name === "mix")!.body).filter((i) => i.k === "binop").length;
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
      only: ["oir-constprop"],
    });
    const after = allInstrs(ir.funcs.find((f) => f.name === "mix")!.body).filter((i) => i.k === "binop").length;
    assert.equal(before, 5, "three muls and two adds before the step");
    assert.equal(after, 4, "the equal-keyed twin commoned away; the negative-zero key kept its own site");
    const run = await runMain(GVN_FLOAT_KEYS);
    assert.equal(run.out, "0.0", "the commoned and the distinct zero keys answer the sum's exact spelling");
    assert.equal(run.live, 0);
  });
});

describe("oir-fold: the GVN refuses the RC machine's managed rows", () => {
  // The consume model's flag is the value's heap flag ONLY for the plain
  // heap rows; a guarded inline enum's group row is managed too (rc.ts's
  // isManagedSlot consumes it at every call) while its heap flag stays
  // false. The TCO trampoline entry wrappers' `$tco.seed` temps are the
  // shape: several null seeds share the `const|i32|0` key, and commoning
  // them handed one managed row to two of the wrapper call's argument
  // positions — the E9000 "consumed after being consumed" the balance
  // verifier threw on the guarded-enum tail-call cycle. The law is
  // managed-only: two UNTRACKED scalars naming one row stays lawful (the
  // wrapper's scalar seed and its zero selector still common, and the
  // balanced module runs).
  it("a wrapper's guarded null seed keeps its own const; the trampoline call names no managed slot twice", () => {
    const source = `
      enum Opt {
        None,
        Some(string),
      }
      fn a(o: Opt, n: i32) -> i32 {
        match o {
          Opt.None => 0,
          Opt.Some(s) => b(n, s),
        }
      }
      fn b(n: i32, s: string) -> i32 {
        if n <= 0 {
          s.len()
        } else {
          a(Opt.Some(s), n - 1)
        }
      }
      fn main() -> i32 {
        a(Opt.Some("hi"), 5)
      }
    `;
    const checked = check(source, { opt: "speed" });
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    const ir = lowerCheckedForTest(checked);
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
      only: ["tailrec", "oir-constprop"],
    });
    for (const memberName of ["a", "b"]) {
      const wrapper = ir.funcs.find((f) => f.name === memberName);
      assert.ok(wrapper, `the entry wrapper keeps its member name (${memberName})`);
      const instrs = allInstrs(wrapper.body);
      const seedConsts = instrs.filter(
        (i) => i.k === "const" && wrapper.locals.find((l) => l.index === i.dst)?.name === "$tco.seed",
      );
      assert.equal(
        seedConsts.length,
        2,
        `both null seed consts survive in '${memberName}' (the guarded enum seed and its scalar twin)`,
      );
      const call = instrs.find((i) => i.k === "call" && i.func.startsWith("$tco$")) as
        | Extract<IrInstr, { k: "call" }>
        | undefined;
      assert.ok(call, `the wrapper's trampoline call (${memberName})`);
      // The consume law, not pairwise distinctness: a managed slot (a
      // plain heap row, or a guarded inline enum's group row) may appear
      // at most once among the arguments — an untracked scalar row may
      // lawfully serve two positions after the commoning.
      const managed = new Set(
        wrapper.locals.filter((l) => l.heap === true || isGuardedInlineEnum(l.type)).map((l) => l.index),
      );
      const seen = new Set<number>();
      for (const arg of call.args) {
        if (!managed.has(arg)) continue;
        assert.ok(!seen.has(arg), `managed slot ${arg} named by a second argument in '${memberName}'`);
        seen.add(arg);
      }
      assert.ok(seen.size >= 1, `the call carries at least one managed slot (${memberName})`);
    }
  });
});

describe("oir-fold: the narrow mask law", () => {
  it("byte arithmetic folds to its masked value", async () => {
    assert.deepEqual(foldedOps(BYTE_NARROW_MASK), [], "the byte sites folded under the mask");
    const run = await runMain(BYTE_NARROW_MASK);
    assert.equal(run.out, "0244", "250 + 6 wraps to 0 and 250 * 2 wraps to 244");
    assert.equal(run.live, 0);
  });
});
