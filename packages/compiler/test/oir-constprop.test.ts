import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, lowerCheckedForTest, TRAP_KIND_DIV_FAULT, TRAP_RECORD_ADDR } from "../src/index.js";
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

  it("the surface law: a while-bearing body bails, its spelling untouched", () => {
    // The loop rewrites (the bounds elision, the pre-sizing rewrite, the
    // LCG unroll, the unroll, the hoist, the strength reduction, the
    // vectorizer) match the lowerer's loop spelling; the step-2 A/B
    // measured a converted loop as a net loss (up to 30x on the fir
    // kernel), so the surface excludes `while` until those passes
    // migrate onto the form (the ADR's steps 3-6).
    const ir = loweredOf(LOOP_SOURCE);
    const outputs = runPassPipeline(ir, pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }), undefined, undefined, {
      only: ["oir-constprop"],
    });
    assert.ok(outputs.constProp !== undefined);
    const f = mainFunc(ir);
    assert.equal(
      f.locals.some((l) => (l.name ?? "").startsWith("oir$arg")),
      false,
      "the while-bearing function bailed: no block-argument rows",
    );
    assert.equal(
      allInstrs(f.body).some((i) => i.k === "while"),
      true,
      "the bailed function's body kept its original spelling",
    );
    // The bail still takes the MIR constprop's own treatment: the `2 + 3`
    // fold runs either way.
    assert.ok(outputs.constProp!.folded >= 1, "the bail fallback folded through the MIR table");
  });

  it("the surface law's no-regression leg: a loop-only module compiles byte-identically under the oir switch", () => {
    // Every function bails, so every function carries its legacy bytes
    // — the downstream loop passes' optimizations are all still there.
    const reference = compile(LOOP_SOURCE, { opt: "speed" });
    assert.equal(reference.ok, true);
    const oir = compile(LOOP_SOURCE, { opt: "speed", optPipeline: "oir" });
    assert.equal(oir.ok, true);
    assert.equal(
      Buffer.from(reference.wasm!).equals(Buffer.from(oir.wasm!)),
      true,
      "a bailing module's bytes are the legacy bytes",
    );
  });

  it("the direct store: a join's scalar redefinition materializes into the carried slot", () => {
    // The naive spelling (binop to a temp, then storeLocal into the
    // carried row at the join edge) is semantically identical but is a
    // shape the loop rewrites' matchers never held — the legalize
    // patches the single redefinition directly into the carried row and
    // the edge store disappears.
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
    assert.equal(copies.length, 0, `the carried rows take no edge-store copies (found ${copies.length})`);
    const direct = body.filter((i) => i.k === "binop" && argRows.includes(i.dst));
    assert.ok(direct.length >= 1, "the redefining binop writes the carried row directly");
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

  it("the bail fallback folds what only the MIR table folds (floats, shifts)", () => {
    // The switch bails the conversion; the same function's float product
    // and shift then take the MIR table's own treatment inside the pass.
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
    const outputs = runPassPipeline(ir, pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }), undefined, undefined, {
      only: ["oir-constprop"],
    });
    const body = instrsOf(ir, "mixed");
    assert.ok(body.some((i) => i.k === "const" && i.wasm === "f64" && i.value === 3), "the float fold ran (the MIR table's finiteness law)");
    assert.ok(body.some((i) => i.k === "const" && i.wasm === "i32" && i.value === 8), "the shift fold ran (the MIR table's masking law)");
    assert.equal(outputs.constProp!.clonedEntries !== undefined, true);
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
      false,
      "the while-bearing function bailed (the surface law)",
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
