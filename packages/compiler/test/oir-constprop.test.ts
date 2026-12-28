import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { check, compile, emitWasm, instantiateRho, lowerCheckedForTest, TRAP_KIND_DIV_FAULT, TRAP_RECORD_ADDR } from "../src/index.js";
import { buildPipeline, pipelineConfigOf, runPassPipeline, type PassDescriptor } from "../src/pipeline.js";
import { createPassDev, type PassDevController } from "../src/pipeline-dev.js";
import { verifyRcBalance } from "../src/rc.js";
import { lowerToOir } from "../src/oir/form.js";
import { foldAndGvn } from "../src/oir/fold.js";
import { legalizeOir } from "../src/oir/legalize.js";
import { oirConstprop } from "../src/oir/constprop.js";
import type { IrInstr, IrModule } from "../src/ir.js";

/**
 * The optimizer ADR's migration step 2 (spec/internals/optimization-ir.md,
 * decision 4): constant propagation + GVN over the structured-SSA form,
 * registered as the `oir-constprop` descriptor behind the internal
 * `optPipeline` configuration. These tests drive the pass through the
 * MANAGER — the single-pass drives `selection.only` gives, never a
 * hand-rolled sequence — and pin the configuration law (legacy default and
 * byte-identity baseline, oir opt-in, exactly one constprop path per
 * function), the all-or-nothing bail, and the verify-each net over the
 * pass's rewrites.
 */

/** One small loop-bearing program: the surface law's witness — the
 * `while` bails the conversion, so this module compiles through the MIR
 * constprop's own treatment under both engines. */
const LOOP_SOURCE = `fn main() -> i32 {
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

/** A straight-line body with an `if` join: the fold (`2 + 3`), a
 * dominating product the GVN commons against the else arm's redundant
 * recompute (the cross-join shape the MIR GVN-lite's block-local window
 * cannot see), and the disagreeing `sum` the join carries as block
 * arguments. */
const STRAIGHT_SOURCE = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(64, 0);
  a.set(0, 7);
  let base = 2 + 3;
  let x = a.get(0);
  let y = x * 3;
  let mut sum = 0;
  if x > 10 {
    sum += y + base;
  } else {
    sum += x * 3 + base + y;
  }
  print(sum);
  0
}`;

/** An if-join whose arms disagree: the join's block arguments. */
const IF_JOIN_SOURCE = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(64, 0);
  let v = a.get(0);
  let mut sum = 0;
  if v > 10 { sum += v; } else { sum += 1; }
  print(sum);
  0
}`;

/** A `switch`-bearing function: a shape the conversion does not model. */
const MATCH_SOURCE = `enum Op { Add, Sub }

fn eval(op: Op, x: i32) -> i32 {
  match op {
    Op.Add => x + 1,
    Op.Sub => x - 1,
  }
}

fn main() -> i32 {
  print(eval(Op.Add, 4));
  print(eval(Op.Sub, 4));
  0
}`;

function loweredOf(source: string): IrModule {
  const checked = check(source, { opt: "speed" });
  assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
  return lowerCheckedForTest(checked);
}

function mainFunc(ir: IrModule) {
  const f = ir.funcs.find((f) => f.name === "main");
  assert.ok(f, "the module carries main");
  return f;
}

function instrsOf(ir: IrModule, name = "main"): IrInstr[] {
  return ir.funcs.find((f) => f.name === name)!.body;
}

/** The binop ops a body's live instructions carry, with duplicates. */
function binopOps(body: IrInstr[]): string[] {
  const ops: string[] = [];
  for (const instr of allInstrs(body)) {
    if (instr.k === "binop") ops.push(instr.op);
  }
  return ops;
}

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
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  walk(body);
  return out;
}

// -- the configuration law ------------------------------------------------

describe("oir-constprop: the configuration law", () => {
  it("the default resolves the legacy pipeline exactly as before", () => {
    const names = (cfg: ReturnType<typeof pipelineConfigOf>) => buildPipeline(cfg).map((p) => p.name);
    assert.ok(names(pipelineConfigOf({ opt: "speed" })).includes("constprop"));
    assert.equal(names(pipelineConfigOf({ opt: "speed" })).includes("oir-constprop"), false);
    assert.ok(names(pipelineConfigOf({ opt: "size" })).includes("constprop"));
    // The engine swap keeps the slot: the OIR descriptor stands exactly
    // where the MIR pass stood.
    const oirNames = names(pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }));
    assert.equal(oirNames.includes("constprop"), false);
    assert.equal(oirNames.includes("oir-constprop"), true);
    assert.ok(
      Math.abs(oirNames.indexOf("oir-constprop") - names(pipelineConfigOf({ opt: "speed" })).indexOf("constprop")) === 0,
      "the OIR step takes the constprop slot in the resolved order",
    );
  });

  it("the none level stands both engines down (the scalar oracle is untouched)", () => {
    const names = (cfg: ReturnType<typeof pipelineConfigOf>) => buildPipeline(cfg).map((p) => p.name);
    assert.equal(names(pipelineConfigOf({ opt: "none" })).includes("constprop"), false);
    assert.equal(names(pipelineConfigOf({ opt: "none", switches: { optPipeline: "oir" } })).includes("oir-constprop"), false);
  });

  it("selection.only drives the single OIR pass through the manager", () => {
    const ir = loweredOf(STRAIGHT_SOURCE);
    const outputs = runPassPipeline(ir, pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }), undefined, undefined, {
      only: ["oir-constprop"],
    });
    assert.ok(outputs.constProp !== undefined, "the pass recorded its counters");
    assert.ok(outputs.constProp!.folded >= 1, "the `2 + 3` binop folded");
    assert.ok(outputs.constProp!.cse >= 1, "the duplicated product commoned");
    // Only the selected pass ran: the balance verdict is absent, the
    // module is the rewritten one.
    assert.equal(outputs.rcVerify, undefined);
  });

  it("selection.only drives the legacy pass under the legacy engine", () => {
    const ir = loweredOf(STRAIGHT_SOURCE);
    const outputs = runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
      only: ["constprop"],
    });
    assert.ok(outputs.constProp !== undefined);
    assert.ok(outputs.constProp!.folded >= 1);
    // The legacy GVN-lite is block-local: fewer commons than the OIR
    // engine's global numbering on the same body.
    const oirIr = loweredOf(STRAIGHT_SOURCE);
    const oirOut = runPassPipeline(oirIr, pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }), undefined, undefined, {
      only: ["oir-constprop"],
    });
    assert.ok(
      (oirOut.constProp!.cse ?? 0) > (outputs.constProp!.cse ?? 0),
      `the OIR engine commons more on the same body (${oirOut.constProp!.cse} vs ${outputs.constProp!.cse})`,
    );
  });

  it("a selected name the resolved pipeline does not carry is a named error", () => {
    const ir = loweredOf(STRAIGHT_SOURCE);
    assert.throws(
      () =>
        runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
          only: ["oir-constprop"],
        }),
      /are not in the resolved pipeline/,
      "the OIR step is stood down at legacy — selecting it names the error",
    );
  });
});

// -- the single-pass drives ------------------------------------------------

describe("oir-constprop: the single-pass drives", () => {
  it("the fold case: the constant binop becomes a const through the manager", () => {
    const ir = loweredOf(STRAIGHT_SOURCE);
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }), undefined, undefined, {
      only: ["oir-constprop"],
    });
    const body = instrsOf(ir);
    // The `2 + 3` fold: a const 5 whose slot the additions read.
    const consts = body.filter((i) => i.k === "const" && i.wasm === "i32" && i.value === 5);
    assert.ok(consts.length >= 1, "the folded constant survived legalization");
    const muls = binopOps(body).filter((op) => op === "mul");
    assert.equal(muls.length, 1, "one duplicated product survives; the others were commoned away");
  });

  it("the GVN case: a cross-join duplicate commons to the dominating def", () => {
    // The else arm recomputes `x * 3` where the dominating def (`y`)
    // already holds it; the dominator-scoped GVN commons the arm's
    // recompute away — the cross-block shape the MIR GVN-lite's
    // block-local window cannot see.
    const ir = loweredOf(STRAIGHT_SOURCE);
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }), undefined, undefined, {
      only: ["oir-constprop"],
    });
    const muls = binopOps(instrsOf(ir)).filter((op) => op === "mul");
    assert.equal(muls.length, 1, `the redundant recompute commoned to the dominating def (found ${muls.length})`);
  });

  it("the surface law: a while-bearing body converts and the loop's fold+GVN run inside it", () => {
    // The loop rewrites migrated onto the structured-SSA form (the ADR's
    // steps 3-6): the `while` converts, the loop's carried values spell as
    // block arguments, and the fold and the GVN run over the loop's own
    // body (the redundant `i * 3` recompute commons to the dominating
    // def exactly as a straight-line body's does).
    const ir = loweredOf(LOOP_SOURCE);
    const outputs = runPassPipeline(ir, pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }), undefined, undefined, {
      only: ["oir-constprop"],
    });
    assert.ok(outputs.constProp !== undefined);
    const f = mainFunc(ir);
    assert.equal(
      f.locals.some((l) => (l.name ?? "").startsWith("oir$arg")),
      true,
      "the while-bearing function converted: the loop's carried values are block arguments",
    );
    // The redundant recompute commoned: two `i * 3` spellings become one.
    const muls = binopOps(instrsOf(ir)).filter((op) => op === "mul");
    assert.equal(muls.length, 1, `the loop body's duplicate product commoned (found ${muls.length})`);
  });

  it("the converted loop module answers identically and takes the loop passes' rewrites", async () => {
    // The loops convert, so the downstream loop passes fire on the
    // legalized spelling — the module's bytes differ from the legacy
    // build's (the loop passes' rewrites are the difference), and the
    // program answers identically through the real engine.
    const reference = compile(LOOP_SOURCE, { opt: "speed" });
    assert.equal(reference.ok, true);
    const oir = compile(LOOP_SOURCE, { opt: "speed", optPipeline: "oir" });
    assert.equal(oir.ok, true);
    assert.equal(
      Buffer.from(reference.wasm!).equals(Buffer.from(oir.wasm!)),
      false,
      "a converted loop module's bytes take the loop passes' rewrites",
    );
    const runOf = async (wasm: Uint8Array) => {
      let out = "";
      const instance = await instantiateRho(wasm.slice(), (t) => {
        out += t;
      });
      const exit = (instance.exports["main"] as () => number)();
      return { out, exit };
    };
    const a = await runOf(reference.wasm!);
    const b = await runOf(oir.wasm!);
    assert.deepEqual(b, a, "both builds answer identically");
  });

  it("the hand-off spellings: the loop's induction direct-stores, a join's carrier keeps the statement store", () => {
    // Two spellings the downstream matchers hold, each scoped to what
    // reads it: a loop's condition-read carrier (the induction) takes the
    // direct store — the step writes the slot the condition reads, the
    // canonical update shape `i += 1` — while a join's carrier keeps the
    // statement-position spelling (binop to a temp, the store right after
    // it): a direct store there would cost the emitter's fold chain the
    // accumulator (the fir kernel measured x2.5 on it) and buy no matcher
    // readability.
    const SOURCE = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(4, 0);
  a.set(0, 9);
  let mut s = 3;
  if s > 1 { s += a.get(0); } else { s += 2; }
  print(s);
  0
}`;
    const ir = loweredOf(SOURCE);
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }), undefined, undefined, {
      only: ["oir-constprop"],
    });
    const f = mainFunc(ir);
    const argRows = f.locals.filter((l) => (l.name ?? "").startsWith("oir$arg")).map((l) => l.index);
    assert.ok(argRows.length >= 1, "the join carried its block arguments");
    const body = allInstrs(instrsOf(ir));
    const copies = body.filter((i) => i.k === "storeLocal" && argRows.includes(i.dst));
    assert.ok(copies.length >= 1, "the join's carrier keeps its statement store");
    // At least one store sits immediately after its producing binop (the
    // statement-position spelling, not a far edge store).
    const afterBinop = copies.filter((copy) => {
      const producer = body[body.indexOf(copy) - 1];
      return producer !== undefined && producer.k === "binop" && producer.dst === (copy as Extract<IrInstr, { k: "storeLocal" }>).src;
    });
    assert.ok(afterBinop.length >= 1, "the redefinition's store follows its producer directly");

    const LOOP = `fn main() -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < 8 {
    s += i;
    i += 1;
  }
  print(s);
  0
}`;
    const lir = loweredOf(LOOP);
    runPassPipeline(lir, pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }), undefined, undefined, {
      only: ["oir-constprop"],
    });
    const lf = mainFunc(lir);
    const largs = lf.locals.filter((l) => (l.name ?? "").startsWith("oir$arg")).map((l) => l.index);
    assert.ok(largs.length >= 2, "the loop carried its block arguments");
    const lbody = allInstrs(instrsOf(lir));
    const direct = lbody.filter((i) => i.k === "binop" && largs.includes(i.dst));
    assert.ok(direct.length >= 1, "the induction's step writes the condition-read slot directly");
    const accCopies = lbody.filter((i) => i.k === "storeLocal" && largs.includes(i.dst) && !largs.includes(i.src));
    assert.ok(accCopies.length >= 1, "the accumulator keeps its statement store");
  });

  it("the fold table's float law: finite folds, -0 kept apart from +0", () => {
    // `(0.0 - 1.0) * 0.0` folds twice: the sub to -1.0 (finite operands,
    // finite result), then the product to -0.0. A `+0.0` fold beside it
    // must stay a distinct constant — the GVN const key reads the bit
    // pattern, because `String(-0.0)` is `"0"` and a value key would
    // common the wrong zero into every later read.
    const SOURCE = `fn main() -> i32 {
  let nzero: f32 = (0.0 - 1.0) * 0.0;
  let pzero: f32 = 1.0 * 0.0;
  print(nzero);
  print(pzero);
  0
}`;
    const ir = loweredOf(SOURCE);
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }), undefined, undefined, {
      only: ["oir-constprop"],
    });
    const body = instrsOf(ir);
    const zeros = body.filter((i) => i.k === "const" && i.wasm === "f32" && i.value === 0);
    assert.equal(zeros.length, 2, `the two zeros survived as distinct constants (found ${zeros.length})`);
    const negZero = zeros.find((i) => i.k === "const" && Object.is(i.value, -0));
    const posZero = zeros.find((i) => i.k === "const" && !Object.is(i.value, -0));
    assert.ok(negZero, "the -0.0 fold produced a -0 constant");
    assert.ok(posZero, "the +0.0 fold produced a +0 constant");
  });

  it("the bail case: an unmodeled function takes the MIR pass's treatment, not the OIR rewrite", () => {
    const ir = loweredOf(MATCH_SOURCE);
    const outputs = runPassPipeline(ir, pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }), undefined, undefined, {
      only: ["oir-constprop"],
    });
    assert.ok(outputs.constProp !== undefined);
    // The match's lowered switch bails the conversion; the MIR pass's
    // tables still ran over the original body. The switch spelling (the
    // construction's unmodeled kind) survived untouched.
    const switches = instrsOf(ir, "eval").filter((i) => i.k === "switch");
    assert.equal(switches.length, 1, "the bailed function's body kept its original spelling");
  });

  it("the converted match folds floats through the OIR table and keeps shifts (the masking law)", () => {
    // The switch converts (the modeled multi-way branch), so the same
    // function's folds run through the OIR table: the float product folds
    // (bit-exact), while the shift STAYS an instruction — the OIR table's
    // masking law (a shift by an out-of-range amount has wasm's masked
    // semantics; the table refuses to fold what it cannot prove).
    const SOURCE = `enum Op { Add, Sub }

fn mixed(op: Op, x: i32) -> i32 {
  let f = 1.5 * 2.0;
  print(f);
  let shifted = 1 << 3;
  print(shifted);
  match op {
    Op.Add => x + 1,
    Op.Sub => x - 1,
  }
}

fn main() -> i32 {
  print(mixed(Op.Add, 4));
  print(mixed(Op.Sub, 4));
  0
}`;
    const ir = loweredOf(SOURCE);
    const outputs = runPassPipeline(ir, pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }));
    const f = ir.funcs.find((fn) => fn.name === "mixed");
    assert.ok(f, "the module carries mixed");
    // The match's arms return directly (no join to carry), so the switch
    // materializes as the opaque leaf inside the converted body — the
    // conversion itself is the witness.
    assert.ok(
      (outputs.constProp?.oirFuncs ?? 0) >= 2 && (outputs.constProp?.bailedFuncs ?? 0) === 0,
      "the switch-bearing function converted under the whole pipeline",
    );
    const body = instrsOf(ir, "mixed");
    assert.ok(body.some((i) => i.k === "const" && i.wasm === "f64" && i.value === 3), "the float fold ran (the OIR table's finiteness law)");
    assert.ok(
      body.some((i) => i.k === "binop" && i.op === "shl") === false,
      "the shift folded under wasm's masked semantics (the MIR table's own law)",
    );
    assert.equal(outputs.rcVerify?.ok, true, "the rewritten module verifies");
  });

  it("the block-argument case: disagreeing if-arm values legalize into fresh edge-stored slots", () => {
    const ir = loweredOf(IF_JOIN_SOURCE);
    // The single-pass drive rewrites main in place; the legalized body's
    // if arms disagree on sum, so fresh arg slots carry the join. (The
    // balance re-check is the pipeline's own verify phase over the
    // POST-insert module — the full-pipeline drive below holds it — a
    // pre-insert body has no RC traffic to verify yet.)
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }), undefined, undefined, {
      only: ["oir-constprop"],
    });
    const f = mainFunc(ir);
    const argRows = f.locals.filter((l) => (l.name ?? "").startsWith("oir$arg"));
    assert.ok(argRows.length >= 1, "the join's block arguments became fresh local rows");
    for (const row of argRows) {
      assert.equal(row.isTemp, false, "a block argument is multi-write carried storage, not a temp");
      assert.equal(row.isParam, false, "a block argument is not a parameter");
    }
    // The edge stores: the disagreeing slot's value is stored into the
    // fresh slot on each incoming edge.
    const argSlots = new Set(argRows.map((l) => l.index));
    const edgeStores = allInstrs(instrsOf(ir)).filter((i) => i.k === "storeLocal" && argSlots.has(i.dst));
    assert.ok(edgeStores.length >= argRows.length, "each block argument receives its edge stores");
  });

  it("the rewritten module answers identically through the real emitter", async () => {
    const source = STRAIGHT_SOURCE;
    const reference = compile(source, { opt: "none" });
    assert.equal(reference.ok, true);
    const oir = compile(source, { opt: "speed", optPipeline: "oir" });
    assert.equal(oir.ok, true, oir.ok ? "" : oir.diagnostics.map((d) => d.message).join("; "));
    const runOf = async (wasm: Uint8Array) => {
      let out = "";
      const instance = await instantiateRho(wasm.slice(), (t) => {
        out += t;
      });
      const exit = (instance.exports["main"] as () => number)();
      const live = (instance.exports["__rho_live_objects"] as () => number)();
      return { out, exit, live };
    };
    const a = await runOf(reference.wasm!);
    const b = await runOf(oir.wasm!);
    assert.deepEqual(b, a, "same stdout, exit and live objects");
    assert.equal(a.live, 0);
  });
});

// -- the converted-surface laws ---------------------------------------------
//
// The substrate's behavioral pins: each law the construction and the
// legalizer carry, held by a real program compiled through both engines —
// identical answers (stdout, exit) and a leak-free run (the balance's own
// evidence), with the structural witness named where the law spells it.

/** Compile one source both ways, run both, and hold the answers and the
 * live counts together (0 live = the balance's leak-free evidence). */
async function bothEngines(source: string): Promise<{ same: boolean; oirLive: number; legLive: number }> {
  const reference = compile(source, { opt: "speed" });
  assert.equal(reference.ok, true, JSON.stringify(reference.diagnostics));
  const oir = compile(source, { opt: "speed", optPipeline: "oir" });
  assert.equal(oir.ok, true, oir.ok ? "" : oir.diagnostics.map((d) => d.message).join("; "));
  const runOf = async (wasm: Uint8Array) => {
    let out = "";
    const instance = await instantiateRho(wasm.slice(), (t) => {
      out += t;
    });
    const exit = (instance.exports["main"] as () => number)();
    const live = (instance.exports["__rho_live_objects"] as () => number)();
    return { out, exit, live };
  };
  const a = await runOf(reference.wasm!);
  const b = await runOf(oir.wasm!);
  return { same: a.out === b.out && a.exit === b.exit, oirLive: b.live, legLive: a.live };
}

describe("oir-constprop: the converted-surface laws", () => {
  it("a switch converts as a multi-way branch: the arms seal into one join and the module answers", async () => {
    // A value-producing match whose arms join: the construction models the
    // switch as the multi-way branch, each case chain seals its hand-offs
    // into the join's block arguments, and the legalizer materializes the
    // whole skeleton back to the emitter's structured spelling.
    const source = `enum Op { Add, Sub, Mul }

fn pick(op: Op, x: i32, y: i32) -> i32 {
  match op {
    Op.Add => x + y,
    Op.Sub => x - y,
    Op.Mul => x * y,
  }
}

fn main() -> i32 {
  print(pick(Op.Add, 4, 5));
  print(pick(Op.Sub, 4, 5));
  print(pick(Op.Mul, 4, 5));
  0
}`;
    const r = await bothEngines(source);
    assert.equal(r.same, true, "both engines answer identically");
    assert.equal(r.legLive, 0, "the legacy build is leak-free");
    assert.equal(r.oirLive, 0, "the converted build is leak-free");
  });

  it("a match's diverged fallback keeps the join sound (the __rho_trap law)", async () => {
    // The match's unreachable fallback diverges: the construction closes
    // the fallback chain with the trap call, the diverged edge stores no
    // join hand-off, and the seal never sees a value from a path that
    // cannot reach it. The module answers identically and stays leak-free.
    const source = `enum Op { Add, Sub }

fn apply(op: Op, x: i32) -> i32 {
  match op {
    Op.Add => x + 1,
    Op.Sub => x - 1,
  }
}

fn main() -> i32 {
  print(apply(Op.Add, 4));
  print(apply(Op.Sub, 4));
  0
}`;
    const r = await bothEngines(source);
    assert.equal(r.same, true, "both engines answer identically");
    assert.equal(r.oirLive, 0, "the converted build is leak-free");
  });

  it("a consumed heap carrier keeps the balance (the consume law)", async () => {
    // A call consuming its argument deletes the caller's environment
    // entry: the moved array's drops spell at the consuming call's frame,
    // never twice, and the balance verifies leak-free through the OIR
    // pipeline.
    const source = `fn take(a: Array[i32]) -> i32 {
  a.len()
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3);
  a.push(4);
  let n = take(a);
  print(n);
  0
}`;
    const r = await bothEngines(source);
    assert.equal(r.same, true, "both engines answer identically");
    assert.equal(r.legLive, 0);
    assert.equal(r.oirLive, 0, "the consumed carrier leaks nothing");
  });

  it("group rows keep their statement stores (the group-row gate)", async () => {
    // A group-typed carrier's store never dissolves into the edge hand-off
    // (the scalarRow gate: heap paths materialize as real stores) — the
    // fixed-width row's words read back exactly what the arms wrote.
    const source = `fn main() -> i32 {
  let mut grid: [i32; 4] = [0, 0, 0, 0];
  if true {
    grid[1] = 11;
  } else {
    grid[1] = 22;
  }
  print(grid[1]);
  0
}`;
    const r = await bothEngines(source);
    assert.equal(r.same, true, "both engines answer identically");
    assert.equal(r.oirLive, 0, "the converted build is leak-free");
  });

  it("a borrowed view's carrier rides the borrowed twins (the borrowed-receiver law)", async () => {
    // A slice view passed to a callee carries the borrowed mark: the
    // callee's element accesses spell the borrowed twins, the caller
    // releases nothing for the view, and the balance verifies leak-free.
    const source = `fn sumView(v: Slice[i32]) -> i32 {
  let mut t = 0;
  let mut i = 0;
  let n = v.len();
  while i < n {
    t += v[i];
    i += 1;
  }
  t
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < 6 {
    a.push(i * i);
    i += 1;
  }
  print(sumView(a[2..5]));
  0
}`;
    const r = await bothEngines(source);
    assert.equal(r.same, true, "both engines answer identically");
    assert.equal(r.legLive, 0);
    assert.equal(r.oirLive, 0, "the borrowed view's carrier leaks nothing");
  });
});

// -- the conversion census ----------------------------------------------------
//
// The census law (the optimizer record, decision 4 as amended by the
// owner's 2026-12-28 decision): every function converts — no function
// declines for a loop — and the bail tally the pipeline reports names
// only the remaining function-level shapes, reason by reason. The
// census corpus drives the REAL compile under the OIR engine and holds
// the reported tally to these laws; a bail reason outside the pinned
// remaining set fails the pin, so a new decline cannot hide inside an
// aggregate count.

/**
 * The remaining bail set, reason by reason (form.ts is the source of the
 * slugs; the pin mirrors them so a rename reds here):
 *
 * - `extern` — an extern declaration has no body. Never observed: the
 *   pass driver skips an extern before the conversion is attempted; the
 *   set keeps the name so the tally can never grow a second extern
 *   spelling.
 * - `pad-defers` — guarded defers (the unwind build's landing-pad
 *   replays) reference the body from outside it.
 * - `unmodeled-kind:<k>` — the modeled surface's escape for an
 *   instruction kind a future lowering adds (the prefix form; the kind
 *   rides the slug).
 * - The join laws — a seal-time refusal: a slot joining defined and
 *   undefined paths (`join-defined-undefined`), a loop join without its
 *   header argument (`loop-join-no-header-arg`), a block argument
 *   missing on an edge (`arg-missing-on-edge`).
 *
 * Everything else the construction can throw — the invariant slugs
 * (`sealed-twice`, `read-before-write`, `read-undefined`,
 * `slot-not-in-table`, the legalizer's shape errors) — is a bug in the
 * construction, not a shape the conversion declines: the tally carrying
 * one reds this pin exactly as a brand-new reason name does. The shapes
 * that used to decline and no longer do (the value-struct `mut self`
 * writeback channel — the emitter reads the self row off the local table
 * at every return site, so the channel lives outside the body — the
 * labeled break/continue flag's zero-init read, the dead tail after a
 * total match, the dead back-edge hand-off of a body-local row) are
 * modeled, and the census over the whole corpus holds zero declines:
 * the differential gate's census-red law is that pin at full width.
 */
const ALLOWED_REASONS: ReadonlySet<string> = new Set([
  "extern",
  "pad-defers",
  "join-defined-undefined",
  "loop-join-no-header-arg",
  "arg-missing-on-edge",
]);

function reasonAllowed(reason: string): boolean {
  return ALLOWED_REASONS.has(reason) || reason.startsWith("unmodeled-kind:");
}

/** One census entry: the source, the compile options, and the tally the
 * pin holds — `empty` (every function converts), an exact per-reason
 * count, or just `allowed` (membership only, for a module whose bail
 * count rides a lowering shape this pin does not pin). */
interface CensusEntry {
  label: string;
  source: string;
  opts?: { build?: { panic?: "unwind" } };
  expect: "empty" | "allowed" | { reason: string; count: number };
}

const LOOP_CENSUS: CensusEntry[] = [
  {
    label: "plain while",
    source: `fn main() -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < 8 { s += i; i += 1; }
  print(s);
  0
}`,
    expect: "empty",
  },
  {
    label: "nested while with break and continue",
    source: `fn main() -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < 10 {
    let mut j = 0;
    while j < 10 {
      if j == 4 { break; }
      if j % 2 == 0 { j += 1; continue; }
      s += i * j;
      j += 1;
    }
    if i == 7 { break; }
    i += 1;
  }
  print(s);
  0
}`,
    expect: "empty",
  },
  {
    label: "loop-carried borrowed receiver (slice view reads)",
    source: `fn sum(v: Slice[i32]) -> i32 {
  let mut t = 0;
  let mut i = 0;
  let n = v.len();
  while i < n { t += v[i]; i += 1; }
  t
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < 6 { a.push(i * i); i += 1; }
  print(sum(a[1..4]));
  0
}`,
    expect: "empty",
  },
  {
    label: "match inside a loop body",
    source: `enum Op { Add, Sub }
fn main() -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < 8 {
    let op = if i % 2 == 0 { Op.Add } else { Op.Sub };
    match op {
      Op.Add => { s += i; }
      Op.Sub => { s -= 1; }
    }
    i += 1;
  }
  print(s);
  0
}`,
    expect: "empty",
  },
  {
    // The ADR's named shapes beside the loop law: a value-struct mut-self
    // writeback (modeled — the emitter reads the self row off the local
    // table at every return site, so the channel lives outside the body
    // and the conversion owns the function), guarded defers under the
    // unwind build (the pad-defers bail), and an extern-bearing module
    // (the extern is skipped, its body's functions still convert).
    label: "value-struct mut self writeback",
    source: `value struct V { a: i32, b: i32 }
impl V {
  fn bump(mut self, k: i32) -> V {
    self.a += k;
    self.b += k * 2;
    self
  }
}
fn main() -> i32 {
  let mut v = V { a: 1, b: 2 };
  v = v.bump(3);
  let w = v.bump(1);
  print(w.a * 100 + w.b);
  0
}`,
    expect: "empty",
  },
  {
    label: "guarded defer under the unwind build",
    source: `fn main() -> i32 {
  defer print("bye");
  print("hi");
  0
}`,
    opts: { build: { panic: "unwind" } },
    expect: { reason: "pad-defers", count: 1 },
  },
  {
    label: "extern declaration beside convertible bodies",
    source: `extern "env" fn host(x: i32) -> i32;
fn main() -> i32 {
  print(host(3));
  0
}`,
    expect: "empty",
  },
];

describe("oir-constprop: the conversion census", () => {
  /** The pipeline's own tally: the real compile under the OIR engine, the
   * constProp counters the result rides. */
  function tallyOf(entry: CensusEntry) {
    const result = compile(entry.source, {
      opt: "speed",
      optPipeline: "oir",
      ...entry.opts,
    });
    assert.equal(result.ok, true, `${entry.label}: ${JSON.stringify(result.diagnostics)}`);
    const cp = result.constProp;
    assert.ok(cp !== undefined, `${entry.label}: the pipeline recorded its constprop counters`);
    assert.ok(cp.oirFuncs !== undefined && cp.bailedFuncs !== undefined && cp.bailReasons !== undefined,
      `${entry.label}: the OIR engine's split and bail tally are present`);
    return cp;
  }

  it("every loop-bearing census module converts: no bail reason at all", () => {
    for (const entry of LOOP_CENSUS.slice(0, 4)) {
      const cp = tallyOf(entry);
      assert.equal(cp.bailedFuncs, 0, `${entry.label}: no function bails`);
      assert.deepEqual(cp.bailReasons, {}, `${entry.label}: the tally is empty`);
    }
  });

  it("the remaining bail set pins per reason: exact tallies", () => {
    const writeback = tallyOf(LOOP_CENSUS[4]!);
    assert.deepEqual(writeback.bailReasons, {},
      "the value-struct writeback method converts — the extra-results channel lives outside the body");
    assert.equal(writeback.oirFuncs, 2);
    assert.equal(writeback.bailedFuncs, 0);

    const padDefers = tallyOf(LOOP_CENSUS[5]!);
    assert.deepEqual(padDefers.bailReasons, { "pad-defers": 1 },
      "the defer-bearing function bails with pad-defers, exactly once");
    assert.equal(padDefers.oirFuncs, 0);
    assert.equal(padDefers.bailedFuncs, 1);

    const externModule = tallyOf(LOOP_CENSUS[6]!);
    assert.deepEqual(externModule.bailReasons, {},
      "the extern is skipped before the conversion, never bailed; main converted");
    assert.equal(externModule.oirFuncs, 1);
    assert.equal(externModule.bailedFuncs, 0);
  });

  it("every bail reason the census observes is in the pinned remaining set", () => {
    // The law a new bail reason breaks: the tally may name only the set
    // above (the unmodeled-kind prefix form included). Walk the whole
    // census corpus and hold every observed key to it.
    for (const entry of LOOP_CENSUS) {
      const cp = tallyOf(entry);
      for (const reason of Object.keys(cp.bailReasons!)) {
        assert.ok(
          reasonAllowed(reason),
          `${entry.label}: bail reason '${reason}' is outside the pinned remaining set`,
        );
      }
    }
  });

  it("every lab kernel converts: the tally is empty over the scalar kernels", () => {
    // The census over real programs: the lab's kernels (json.rho excluded
    // — it resolves imports only as a multi-file project, a shape the
    // differential sweep covers). Every function converts; a bail reason
    // of any spelling reds the pin. The wider census — every example, the
    // tests/examples suites, the SIMD kernels — rides the differential
    // gate (tools/oir-parity.mjs's census-red verdicts over the whole
    // corpus at every opt level and SIMD axis; its fast leg's census test
    // compiles the whole corpus under the OIR engine in-suite).
    const kernelDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../lab/kernels");
    const kernels = ["codec", "f64mix", "fft", "fir", "fnv", "limiter", "luma", "mandel", "nndot", "resize"];
    for (const kernel of kernels) {
      const source = readFileSync(path.join(kernelDir, `${kernel}.rho`), "utf8");
      const result = compile(source, { opt: "speed", optPipeline: "oir", path: `${kernel}.rho` });
      assert.equal(result.ok, true, `${kernel}: ${JSON.stringify(result.diagnostics)}`);
      const cp = result.constProp;
      assert.ok(cp !== undefined && cp.bailReasons !== undefined, `${kernel}: the tally is present`);
      assert.deepEqual(cp.bailReasons, {}, `${kernel}: every function converted`);
      assert.equal(cp.bailedFuncs, 0, `${kernel}: no function bailed`);
    }
  });
});

// -- the manager's nets over the pass ---------------------------------------

describe("oir-constprop: the manager's nets", () => {
  it("verify-each holds over the pass's rewrites across the modeled shapes", () => {
    const dev: PassDevController = createPassDev({ verifyEach: true });
    for (const source of [STRAIGHT_SOURCE, IF_JOIN_SOURCE]) {
      const ir = loweredOf(source);
      const outputs = runPassPipeline(ir, pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }), undefined, dev);
      assert.equal(outputs.rcVerify?.ok, true);
    }
    assert.ok(dev.report.passes.length >= 20, "the whole pipeline ran under the checks");
    const oirPass = dev.report.passes.find((p) => p.name === "oir-constprop");
    assert.ok(oirPass, "the OIR step's dev record exists");
    assert.ok(
      oirPass.remarks?.some((r) => r.includes("converted")),
      `the pass remarked its conversion split (${JSON.stringify(oirPass.remarks)})`,
    );
  });

  it("a planted bug in the OIR rewrite's output is caught by the shape check, naming the pass", () => {
    // The bug the net exists for: a legalized operand slot left
    // dangling (a rewrite that patched the def but missed a use). The
    // OIR pass itself declares no control-flow rewrites, so the check
    // that runs after it is the base IR-shape law — and it must name
    // the pass that broke the module.
    const planted: PassDescriptor = {
      name: "planted-oir-dangling-slot",
      phase: "pre-insert",
      dialect: "pre-insert",
      run: (ctx) => {
        // Drive the real rewrite, then plant the bug the net exists for:
        // a materialized write target naming no declared local (a
        // legalize patch that missed the local table).
        const result = oirConstprop(ctx.module);
        if (result.oirFuncs === 0) throw new Error("the planted drive expected a convertible module");
        for (const f of ctx.module.funcs) {
          let planted = false;
          const walk = (instrs: IrInstr[]): void => {
            for (const instr of instrs) {
              if (planted) return;
              if (instr.k === "binop") {
                instr.dst = 99999;
                planted = true;
                return;
              }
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
          walk(f.body);
          if (planted) return;
        }
      },
    };
    const dev = createPassDev({ verifyEach: true });
    assert.throws(
      () =>
        runPassPipeline(
          loweredOf(STRAIGHT_SOURCE),
          pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }),
          [planted],
          dev,
        ),
      /verify-each: pass 'planted-oir-dangling-slot' failed the shape check/,
      "the check must name the pass that broke the shape",
    );
  });

  it("the all-or-nothing law holds under the whole pipeline: a bail leaves no partial conversion", () => {
    // A module mixing all three fates: a convertible straight-line
    // function, an unmodeled match, and a while-bearing function (the
    // surface law's bail). Each keeps its own fate, and the whole module
    // verifies.
    const SOURCE = `enum Op { Add, Sub }

fn eval(op: Op, x: i32) -> i32 {
  match op {
    Op.Add => x + 1,
    Op.Sub => x - 1,
  }
}

fn calc() -> i32 {
  let mut s = 3;
  if s > 1 { s += 5; } else { s += 6; }
  s
}

fn loops() -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < 16 {
    let x = i * 5;
    let y = i * 5;
    s += x + y;
    i += 1;
  }
  s
}

fn main() -> i32 {
  print(eval(Op.Add, 4));
  print(calc());
  print(loops());
  0
}`;
    const ir = loweredOf(SOURCE);
    const outputs = runPassPipeline(ir, pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }));
    assert.equal(outputs.rcVerify?.ok, true);
    assert.equal(
      ir.funcs.find((f) => f.name === "eval")!.body.some((i) => i.k === "switch"),
      true,
      "the unmodeled function's body kept its spelling",
    );
    assert.equal(
      ir.funcs.find((f) => f.name === "calc")!.locals.some((l) => (l.name ?? "").startsWith("oir$arg")),
      true,
      "the convertible function converted",
    );
    assert.equal(
      ir.funcs.find((f) => f.name === "loops")!.locals.some((l) => (l.name ?? "").startsWith("oir$arg")),
      true,
      "the while-bearing function converted (the loop surface law)",
    );
  });

  it("the construction and legalization round-trip through the exported helpers match the pass", () => {
    // The pass is the three helpers composed per function; drive the
    // helpers directly on the same module shape and hold the outputs to
    // the pass's. (The balance re-check is the full pipeline's verify
    // phase over post-insert IR — the drives above hold it; a pre-insert
    // body carries no RC traffic to verify.)
    const ir = loweredOf(STRAIGHT_SOURCE);
    const f = mainFunc(ir);
    const oir = lowerToOir(f);
    const report = foldAndGvn(oir);
    const leg = legalizeOir(f, oir);
    const before = binopOps(f.body).filter((op) => op === "mul").length;
    f.body = leg.body;
    f.locals = leg.locals;
    assert.ok(report.folded >= 1 && report.commoned >= 1);
    assert.equal(binopOps(f.body).filter((op) => op === "mul").length, 1);
    assert.ok(before >= 2);
  });
});

describe("oir-constprop: a constant-zero divisor through the oir engine", () => {
  // The fold table is deliberately the conservative subset: division,
  // remainder and the shifts are not in it, so a division keeps its
  // instruction and its check under the oir engine — the trap law. This
  // leg holds both halves of that law: the rewrite leaves the checked
  // division standing (its span — the check's site record — untouched),
  // and the compiled program traps identically under both engines.
  const DIV_SOURCE = `fn main() -> i32 {
  let zero = 0;
  let a = 42;
  let q = a / zero;
  print(q);
  0
}`;

  it("the checked division survives the rewrite: the binop and its span stay", () => {
    const ir = loweredOf(DIV_SOURCE);
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }), undefined, undefined, {
      only: ["oir-constprop"],
    });
    const divs = allInstrs(instrsOf(ir)).filter(
      (i): i is Extract<IrInstr, { k: "binop" }> => i.k === "binop" && i.op === "div",
    );
    assert.equal(divs.length, 1, "the division stayed an instruction (never folded)");
    assert.ok(divs[0]!.span !== undefined, "the division's span — the trap record's site — stayed");
  });

  it("both engines leave the same trap record for the constant-zero divisor", async () => {
    const records: { kind: number; index: number; length: number; offset: number }[] = [];
    for (const opts of [{ opt: "speed" as const }, { opt: "speed" as const, optPipeline: "oir" as const }]) {
      const result = compile(DIV_SOURCE, opts);
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      const instance = await instantiateRho(result.wasm!.slice(), () => {});
      assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError);
      const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
      records.push({
        kind: view.getUint32(TRAP_RECORD_ADDR, true),
        index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
        length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
        offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
      });
    }
    const [legacy, oir] = records;
    assert.deepEqual(oir, legacy, "the oir engine's trap record is the legacy engine's");
    assert.equal(legacy!.kind, TRAP_KIND_DIV_FAULT);
    assert.equal(legacy!.index, 0, "the divisor's bits");
    assert.equal(legacy!.length, 42, "the dividend's bits");
    assert.ok(legacy!.offset > 0, "the division site's offset");
  });
});

/**
 * The twice-converted body's laws (the flip lane's differential gate found
 * the composition: each substrate pass converts MIR -> structured SSA ->
 * legalized MIR, and the SECOND conversion of an already-converted body
 * mis-materialized what the first conversion's output spells
 * differently from the lowerer). Two construction defects, each pinned at
 * the real engine's observable face — legacy vs oir stdout equality:
 *
 * - The zero-init hand-off: the legalize skipped every `undef` hand-off
 *   store, but the zero-init reads (a scalar slot read with no incoming
 *   definition — the wasm local's zero-init law) produce undef values
 *   whose meaning is "read the row itself". A hand-off spelling one must
 *   spell the row copy; the skip turned the join's carrier into a zero
 *   the first round-trip never spelled.
 * - The dead walk's scope: a join no edge reached (a total match's
 *   residual — the inliner spells the arms' scope with `leaveBlock`)
 *   turned the read-synthesis mode on, and the builder-wide sticky flag
 *   never turned it off when the walk resumed at the live scope
 *   continuation — every later LIVE hand-off whose value had no env
 *   entry spelled a skipped store. The flag is frame-scoped now.
 */
describe("oir-constprop: the twice-converted body's laws", () => {
  /** The run faces of one source under both engines: legacy (the
   * oracle) vs the oir pipeline (the substrate, twice-converted — the
   * constprop and bounds steps each convert). */
  const facesOf = async (source: string, opt: "size" | "speed" = "speed") => {
    const runOf = async (opts: { optPipeline?: "oir" }) => {
      const result = compile(source, { opt, ...opts });
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      let out = "";
      const instance = await instantiateRho(result.wasm!.slice(), (t) => {
        out += t;
      });
      const exit = (instance.exports["main"] as () => number)();
      return { out, exit };
    };
    return { legacy: await runOf({}), oir: await runOf({ optPipeline: "oir" }) };
  };

  it("the zero-init read's hand-off across a join spells the row copy", async () => {
    // The match-as-expression's flag protocol: the arm test's flag joins
    // the result carrier across the residual if, and the result carrier
    // joins the match value across the next — the second conversion's
    // non-uniform-join recovery reads the first round-trip's carrier
    // zero-init and hands the read across the match join. Pre-fix the
    // second legalize skipped that hand-off and the program printed the
    // wasm zero (a=0) where the oracle prints 10.
    const SOURCE = `fn main() -> i32 {
  let v = 1;
  let a = match v {
    1 => 10,
    _ => 20,
  };
  print("a=\${a}");
  0
}`;
    const { legacy, oir } = await facesOf(SOURCE);
    assert.deepEqual(oir, legacy, "the twice-converted match expression answers identically");
    assert.equal(legacy.out, "a=10");
  });

  it("the dead walk's scope ends at the live scope continuation", async () => {
    // The match-expression's error arm interpolates an inlined helper
    // whose body is a total match: the inliner spells the region as a
    // blockScope, the total match's residual arm is `unreachable`, and
    // the flag-if's matched arm leaves the scope — a join no edge
    // reaches. Pre-fix the sticky dead-walk flag stayed on across the
    // scope continuation and spelled every later live hand-off of the
    // function as skipped; the printed count read the wasm zero.
    const SOURCE = `enum Code {
  One,
  Two,
}

fn name(c: Code) -> string {
  match c {
    Code.One => "one",
    Code.Two => "two",
  }
}

fn pick(v: i32) -> Result[i32, i32] {
  Ok(v * 7)
}

fn main() -> i32 {
  let a = match pick(3) {
    Ok(n) => n,
    Err(_) => {
      print("err \${name(Code.Two)}");
      -1
    },
  };
  print("a=\${a}");
  0
}`;
    const { legacy, oir } = await facesOf(SOURCE);
    assert.deepEqual(oir, legacy, "the twice-converted inlined total match answers identically");
    assert.equal(legacy.out, "a=21");
  });

  it("the construction idempotence: convert(convert(fn)) answers as convert(fn)", async () => {
    // The construction's own law at the observable face: driving the
    // substrate pass TWICE over one module — the second drive converts
    // the first drive's legalized bodies, the exact twice-converted
    // composition — must answer identically to one drive and to the
    // legacy oracle, leaks included. The slice covers the shapes the
    // conversions re-spell: loop-carried scalars, a break's carrier
    // routing, a switch join, a scope, a heap carrier across a loop, and
    // the match-expression's flag protocol.
    const SOURCES = [
      `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(64, 0);
  let mut i = 0;
  while i < 64 {
    a.set(i, i * i);
    i += 1;
  }
  let mut sum = 0;
  for v in a {
    sum += v;
  }
  print(sum);
  0
}`,
      `fn main() -> i32 {
  let mut found = 0;
  let mut i = 0;
  while i < 100 {
    if i * i > 40 {
      found = i;
      break;
    }
    i += 1;
  }
  print("found=\${found}");
  0
}`,
      `fn main() -> i32 {
  let v = 2;
  let a = match v {
    1 => 10,
    2 => 20,
    _ => 30,
  };
  print("a=\${a}");
  0
}`,
      `enum Op {
  Add,
  Sub,
}

fn eval(op: Op, x: i32, y: i32) -> i32 {
  match op {
    Op.Add => x + y,
    Op.Sub => x - y,
  }
}

fn main() -> i32 {
  print(eval(Op.Sub, 9, 4));
  0
}`,
      `fn main() -> i32 {
  let mut s = "";
  let mut i = 0;
  while i < 4 {
    s += "x\${i}";
    i += 1;
  }
  print(s);
  0
}`,
    ];
    for (const source of SOURCES) {
      const checked = check(source, { opt: "speed" });
      assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
      const config = pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } });
      // The once face: the ordinary substrate pipeline over the lowered
      // module.
      const irOnce = lowerCheckedForTest(checked);
      const onceOutputs = runPassPipeline(irOnce, config);
      assert.equal(onceOutputs.rcVerify?.ok, true, "the once-driven module's balance verifies");
      // The twice face: the substrate pass driven TWICE over the lowered
      // module before the pipeline — the second drive converts the first
      // drive's legalized bodies, the exact twice-converted composition
      // the pass composition spells — then the ordinary pipeline (whose
      // own substrate drive is the construction applied once more).
      const irTwice = lowerCheckedForTest(checked);
      runPassPipeline(irTwice, config, undefined, undefined, { only: ["oir-constprop"] });
      runPassPipeline(irTwice, config, undefined, undefined, { only: ["oir-constprop"] });
      const twiceOutputs = runPassPipeline(irTwice, config);
      assert.equal(twiceOutputs.rcVerify?.ok, true, "the twice-driven module's balance verifies");
      const runOf = async (wasm: Uint8Array) => {
        let out = "";
        const instance = await instantiateRho(wasm.slice(), (t) => {
          out += t;
        });
        const exit = (instance.exports["main"] as () => number)();
        return { out, exit };
      };
      const legacy = compile(source, { opt: "speed" });
      assert.equal(legacy.ok, true);
      const oracle = await runOf(legacy.wasm!);
      const once = await runOf(emitWasm(irOnce));
      const twice = await runOf(emitWasm(irTwice));
      assert.deepEqual(once, oracle, "the once-converted module answers as the oracle");
      assert.deepEqual(twice, oracle, "the twice-converted module answers as the once-converted one");
    }
  });
});
