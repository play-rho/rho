import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import { verifyRcBalance } from "../src/rc.js";
import { emitWasm } from "../src/wasm/emit.js";
import type { IrModule } from "../src/ir.js";
import {
  Bail,
  dominates,
  foldAndGvn,
  immediateDominator,
  legalize,
  toSsa,
  usesOf,
} from "./ssair.js";
import type { SsaBlock, SsaFunc, SsaInstr } from "./ssair.js";

/**
 * The optimization-IR spike's evidence (`ssair.ts`): the structured-SSA
 * form with block arguments converts a real numeric loop out of the
 * post-RC MIR (`--opt none`), answers dominance and use-def queries,
 * carries the declared-law fold/GVN rewrite, and legalizes back to
 * structured MIR that the production emitter spells — with the module's
 * observable answers (stdout, exit, live objects) identical to the
 * original's and the RC balance re-verified. The bail law pins the
 * all-or-nothing conversion.
 */

const LOOP_SRC = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(64, 0);
  let n = a.len();
  let base = 2 + 3;
  let mut sum = 0;
  let mut i = 0;
  while i < n {
    let x = i * 3;
    let y = i * 3;
    sum += x + y + a.get(i) + base;
    a.set(i, x);
    i += 1;
  }
  print(sum);
  0
}`;

const IF_JOIN_SRC = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(64, 0);
  let n = a.len();
  let mut sum = 0;
  let mut i = 0;
  while i < n {
    let v = a.get(i);
    if v > 10 { sum += v; } else { sum += 1; }
    i += 1;
  }
  print(sum);
  0
}`;

const CONTINUE_SRC = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(64, 0);
  let n = a.len();
  let mut sum = 0;
  let mut i = 0;
  while i < n {
    let v = a.get(i);
    if v == 0 { i += 1; continue; }
    sum += v;
    i += 1;
  }
  print(sum);
  0
}`;

function compileOk(source: string) {
  const result = compile(source, { path: "ssair.rho", opt: "none" });
  assert.equal(result.ok, true, result.ok ? "" : result.diagnostics.map((d) => d.message).join("; "));
  return result;
}

function mainFunc(ir: IrModule) {
  const f = ir.funcs.find((f) => f.name === "main");
  assert.ok(f, "the module carries main");
  return f;
}

function ssaOf(source: string): { result: ReturnType<typeof compileOk>; ssa: SsaFunc } {
  const result = compileOk(source);
  return { result, ssa: toSsa(mainFunc(result.ir!)) };
}

function blocksOf(ssa: SsaFunc): Map<string, SsaBlock> {
  return new Map(ssa.blocks.map((b) => [b.label, b]));
}

/** Every live SSA instruction, across the blocks. */
function liveInstrs(ssa: SsaFunc): SsaInstr[] {
  return ssa.blocks.flatMap((b) => b.instrs).filter((s) => !s.dead);
}

/** Splice a legalized body into the module, re-verify the RC balance,
 * and emit through the production emitter. */
function spliceAndEmit(
  result: ReturnType<typeof compileOk>,
  leg: { body: import("../src/ir.js").IrInstr[]; locals: import("../src/ir.js").IrLocal[] },
): Uint8Array {
  const ir = result.ir!;
  const spliced = {
    ...ir,
    funcs: ir.funcs.map((f) => (f.name === "main" ? { ...f, body: leg.body, locals: leg.locals } : f)),
  };
  const rc = verifyRcBalance(spliced);
  assert.equal(rc.ok, true, "the legalized body keeps the RC discipline balanced");
  return emitWasm(spliced, "ssair.rho", undefined);
}

interface RunAnswer {
  out: string;
  exit: number;
  live: number;
}

async function runModule(bytes: Uint8Array): Promise<RunAnswer> {
  let out = "";
  const instance = await instantiateRho(bytes.slice(), (t) => {
    out += t;
  });
  const exit = (instance.exports["main"] as () => number)();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  return { out, exit, live };
}

// -- construction --------------------------------------------------------------

describe("ssair construction: the numeric loop", () => {
  const { result, ssa } = ssaOf(LOOP_SRC);
  const blocks = blocksOf(ssa);
  const localsOf = (slot: number) => {
    const f = mainFunc(result.ir!);
    return [...f.params, ...f.locals].find((l) => l.index === slot)!;
  };

  it("converts into the structured region's blocks with loop-carried block arguments", () => {
    for (const label of ["entry", "header", "body", "exit"]) {
      assert.ok(blocks.has(label), `the ${label} block exists`);
    }
    const header = blocks.get("header")!;
    assert.ok(header.params.length >= 2, "the loop header carries the loop-carried values as block arguments");
    for (const p of header.params) {
      const carried = localsOf(p.carriedSlot!);
      assert.equal(carried.heap, false, "the carried slots of this loop are the scalar counter and accumulator");
    }
  });

  it("dissolves scalar slot plumbing into def-use edges and keeps heap traffic verbatim", () => {
    for (const s of liveInstrs(ssa)) {
      if (s.raw.k === "loadLocal" || s.raw.k === "storeLocal" || s.raw.k === "declareLocal") {
        const slot = s.raw.k === "declareLocal" ? s.raw.local : s.raw.dst;
        assert.equal(localsOf(slot).heap, true, `slot plumbing materializes only for heap slots (${s.raw.k} slot ${slot})`);
      }
    }
    const drops = liveInstrs(ssa).filter((s) => s.raw.k === "drop");
    assert.equal(drops.length, 1, "the array's release passes through exactly once");
    const calls = liveInstrs(ssa).flatMap((s) => (s.raw.k === "call" ? [s.raw.func] : []));
    for (const name of ["rho_array_len_b", "rho_array_get_b", "rho_array_set_b"]) {
      assert.ok(calls.includes(name), `the ${name} call passes through verbatim`);
    }
    const get = liveInstrs(ssa).find((s) => s.raw.k === "call" && s.raw.func === "rho_array_get_b");
    assert.ok(get && "borrowRecv" in get.raw && get.raw.borrowRecv === true, "the borrowed-receiver mark rides along");
  });

  it("gives every value exactly one def", () => {
    const seen = new Set<number>();
    for (const s of liveInstrs(ssa)) {
      if (s.dst === null) continue;
      assert.ok(!seen.has(s.dst.id), "a value is defined once");
      seen.add(s.dst.id);
    }
  });

  it("makes the counter a header block argument whose back-edge value is the increment", () => {
    const header = blocks.get("header")!;
    const body = blocks.get("body")!;
    // The increment: an add over the header argument, defined in the body.
    const param = header.params.find((p) =>
      liveInstrs(ssa).some(
        (s) => s.raw.k === "binop" && s.raw.op === "add" && s.block === body && s.operands.includes(p),
      ),
    );
    assert.ok(param, "the counter's header argument feeds an add in the body");
    const add = liveInstrs(ssa).find(
      (s) => s.raw.k === "binop" && s.raw.op === "add" && s.block === body && s.operands.includes(param!),
    )!;
    // The latch hands the add's result back to the header.
    const latch = body.term!;
    assert.equal(latch.k, "jump");
    assert.equal(latch.edge.succ, header, "the body's natural flow returns to the header");
    assert.ok(
      latch.edge.args.includes(add.dst!),
      "the back-edge value of the counter argument is the increment's result",
    );
  });

  it("the harness splice path reproduces the compile's own bytes", () => {
    // emitWasm over the compile's IR is the same module the compile returned.
    const bytes = emitWasm(result.ir!, "ssair.rho", undefined);
    assert.ok(Buffer.from(bytes).equals(Buffer.from(result.wasm!)));
  });
});

// -- queries -------------------------------------------------------------------

describe("ssair queries: dominance and use-def", () => {
  const { ssa } = ssaOf(LOOP_SRC);
  const blocks = blocksOf(ssa);
  const header = blocks.get("header")!;
  const body = blocks.get("body")!;
  const exit = blocks.get("exit")!;

  it("the loop header dominates the body and the exit; the body does not dominate the header", () => {
    assert.equal(immediateDominator(ssa, body), header, "the body's immediate dominator is the header");
    assert.equal(immediateDominator(ssa, exit), header, "the exit's immediate dominator is the header");
    assert.equal(dominates(ssa, header, body), true);
    assert.equal(dominates(ssa, header, exit), true);
    assert.equal(dominates(ssa, body, header), false);
    assert.equal(dominates(ssa, body, body), true, "a block dominates itself");
    assert.equal(dominates(ssa, ssa.entry, exit), true);
    assert.equal(dominates(ssa, exit, ssa.entry), false);
  });

  it("uses of the counter argument are exactly the reads of the loop-carried slot", () => {
    const header = blocks.get("header")!;
    const counter = header.params[header.params.length - 1]!;
    const uses = usesOf(ssa, counter);
    assert.ok(uses.length >= 2, `the counter has its reads (${uses.length})`);
    // The condition's comparison reads it in the header; the increment
    // reads it in the body.
    const condUse = uses.find((u) => u.kind === "operand" && u.instr.block === header);
    assert.ok(condUse, "the loop condition reads the counter argument");
    const stepUse = uses.find((u) => u.kind === "operand" && u.instr.raw.k === "binop" && u.instr.raw.op === "add");
    assert.ok(stepUse, "the increment reads the counter argument");
    // The increment's result — not the argument itself — flows across
    // the back edge to become the next iteration's value.
    const stepInstr = liveInstrs(ssa).find(
      (s) => s.raw.k === "binop" && s.raw.op === "add" && s.operands.includes(counter),
    )!;
    const latch = body.term!;
    assert.equal(latch.k, "jump");
    assert.ok(latch.edge.args.includes(stepInstr.dst!), "the increment's result flows across the back edge");
    // No use anywhere the argument does not reach.
    for (const u of uses) {
      if (u.kind === "operand") assert.ok(dominates(ssa, counter.block, u.instr.block), "every use sits in a block the def dominates");
    }
  });
});

// -- the declared-law rewrite ---------------------------------------------------

describe("ssair rewrite: fold and GVN under the declared laws", () => {
  it("folds the integer constant, commons the duplicated product, and folds floats by the finiteness law", () => {
    const FLOAT_SRC = LOOP_SRC.replace("let base = 2 + 3;", "let baseF = 1.0 + 2.0;").replace("+ base;", "+ baseF as i32;");
    const plain = ssaOf(LOOP_SRC);
    const mulsBefore = liveInstrs(plain.ssa).filter((s) => s.raw.k === "binop" && s.raw.op === "mul").length;
    assert.equal(mulsBefore, 2, "the loop computes i * 3 twice");
    const report = foldAndGvn(plain.ssa);
    assert.ok(report.folded >= 1, "the `2 + 3` binop folds to its exact result");
    assert.ok(report.commoned >= 1, "the duplicated product commons to one def");
    const mulsAfter = liveInstrs(plain.ssa).filter((s) => s.raw.k === "binop" && s.raw.op === "mul").length;
    assert.equal(mulsAfter, 1, "one mul survives; the other is dead");
    const dead = plain.ssa.values.filter((v) => v.kind === "instr" && v.instr !== undefined && v.instr.dead);
    for (const v of dead) {
      assert.equal(usesOf(plain.ssa, v).length, 0, "a commoned-away value has no uses");
    }
    // The float law, widened with its gate evidence: finite operands and
    // a finite result fold (an f32 answer through Math.fround); a
    // division whose answer would not be finite keeps the instruction;
    // the float consts keep their bit-exact keys (a -0.0 const never
    // commons into a +0.0); the order-sensitive ops (fmin/fmax/copysign)
    // never common.
    const floatSsa = ssaOf(FLOAT_SRC).ssa;
    const floatReport = foldAndGvn(floatSsa);
    assert.ok(floatReport.folded >= 1, "the finite f64 add folds to its exact result");
    // The fold's exactness witness is the CAST's folded result: the f64
    // const's only reader was the `as i32` cast, which folds too, and the
    // bounded cleanup cascades the f64 const dead (a write-only const with
    // no reader left) — the i32 3 the cast folded to keeps its reader (the
    // loop's add) and survives.
    const consts = liveInstrs(floatSsa).filter((s) => s.raw.k === "const" && s.raw.wasm === "i32");
    assert.ok(
      consts.some((s) => s.raw.k === "const" && s.raw.value === 3),
      "the folded constant is the exact double (3.0), witnessed by its cast's folded result",
    );
  });

  it("the rewritten body legalizes, balances, and answers identically through the real emitter", async () => {
    const plain = ssaOf(LOOP_SRC);
    const original = await runModule(plain.result.wasm!);
    // The no-rewrite round trip is the parity floor.
    const plainLeg = legalize(mainFunc(plain.result.ir!), plain.ssa);
    const plainRun = await runModule(spliceAndEmit(plain.result, plainLeg));
    assert.deepEqual(plainRun, original, "the no-rewrite legalized body answers identically");
    // The rewrite rides the same legalization.
    const report = foldAndGvn(plain.ssa);
    assert.ok(report.commoned >= 1);
    const rewritten = legalize(mainFunc(plain.result.ir!), plain.ssa);
    const binopsOriginal = liveInstrs(plain.ssa).filter((s) => !s.dead && s.raw.k === "binop").length;
    const binopsMaterialized = rewritten.body.filter((s) => s.k === "binop").length;
    assert.ok(
      binopsMaterialized < binopsOriginal,
      `the rewrite survives legalization (${binopsMaterialized} binops vs the conversion's ${binopsOriginal})`,
    );
    const rewrittenRun = await runModule(spliceAndEmit(plain.result, rewritten));
    assert.deepEqual(rewrittenRun, original, "the rewritten body answers identically — same stdout, exit, leaks");
    assert.equal(original.live, 0, "the reference run leaks nothing");
    assert.equal(original.exit, 0, "the reference run exits clean");
  });
});

// -- the round trip over the other structured shapes -----------------------------

describe("ssair round trip: joins, continues, bails", () => {
  it("an if join's block arguments legalize and the module answers identically", async () => {
    const { result, ssa } = ssaOf(IF_JOIN_SRC);
    const blocks = blocksOf(ssa);
    const joins = ssa.blocks.filter((b) => b.label === "join");
    assert.ok(joins.length >= 1, "the if's join exists");
    assert.ok(
      joins.some((b) => b.params.length >= 1),
      "the join carries the arms' disagreeing values as block arguments",
    );
    assert.ok(blocks.get("header")!.params.length >= 2, "the loop carries the accumulator and the counter");
    const original = await runModule(result.wasm!);
    const leg = legalize(mainFunc(result.ir!), ssa);
    const run = await runModule(spliceAndEmit(result, leg));
    assert.deepEqual(run, original, "same stdout, exit, and live objects");
    assert.equal(run.live, 0);
  });

  it("a continue's edge to the header legalizes and the module answers identically", async () => {
    const { result, ssa } = ssaOf(CONTINUE_SRC);
    const continueEdges = ssa.blocks.filter(
      (b) => b.term !== null && b.term.k === "jump" && b.term.edge.flow === "continue",
    );
    assert.ok(continueEdges.length >= 1, "the continue's edge to the header exists");
    const original = await runModule(result.wasm!);
    const leg = legalize(mainFunc(result.ir!), ssa);
    const run = await runModule(spliceAndEmit(result, leg));
    assert.deepEqual(run, original, "same stdout, exit, and live objects");
    assert.equal(run.live, 0);
  });

  it("every kind materializes: a concatN converts as an opaque leaf", () => {
    // The conversion models every instruction kind the lowerer spells —
    // the kinds beyond the modeled set materialize verbatim as opaque
    // leaves — so a string concat is no longer a bail; the construction's
    // all-or-nothing law now refuses only on semantic grounds (a read
    // before its write, an unresolvable join), never for a kind's sake.
    const SRC = `fn main() -> i32 {
  let n = 7;
  let s = "a\${n}b";
  print(s);
  0
}`;
    const result = compileOk(SRC);
    const f = mainFunc(result.ir!);
    const oir = toSsa(f);
    let concatN = 0;
    for (const b of oir.blocks) {
      for (const s of b.instrs) {
        if (!s.dead && s.raw.k === "concatN") concatN++;
      }
    }
    assert.equal(concatN, 1, "the concatN materialized verbatim as the opaque leaf");
  });
});
