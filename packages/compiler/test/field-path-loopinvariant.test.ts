import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  instantiateRho,
  TRAP_RECORD_ADDR,
  type IrInstr,
} from "../src/index.js";

/**
 * The field-path access's loop-invariant treatment — the access-path tax's
 * remaining half (the binding cure's companion pin file).
 *
 * The law (the binding cure's own header, lower/fieldbind.ts): the access
 * through a field path must ride the loop passes' standing treatment exactly
 * as the access through a local binding of the same array rides it — the
 * loop-invariant header words (hoistedLen / hoistedPtr, the emitter's
 * contract), the strength-reduced addressing register (addrLocal), and the
 * borrowed runtime twins — with no per-access traffic the local spelling
 * does not pay: no retain, no release, no region, no helper the local
 * spelling would not call.
 *
 * WHERE THE TAX LIVED. The structured-SSA substrate's value facts: the OIR
 * construction read a loadField's heap fact off the instruction's own flag,
 * and both shapes that put a field reference in a receiver row flatten that
 * flag — the binder's borrowed walk (the read is an untracked alias, the
 * reference belongs to the field's slot) and rc-insert's owned-read rewrite
 * (heap:false plus the explicit dupReg). The receiver value answered
 * not-heap, and every loop pass reads that fact as "this value does not pin
 * the object" — the hoist refused the receiver group, the strength pass (it
 * rides the hoist's annotations) refused the addressing register, and every
 * `place.field[i]` access in a hot loop paid the per-access header re-read
 * (data pointer at +20, length at +12 on a checked site) that a local
 * binding's register never pays. The local binding of the SAME field
 * (`let yv = y.data`) dissolved the same way — its declareLocal's init edge
 * was the flattened value — so both spellings paid; only an array bound
 * straight from a constructor or a parameter rode the treatment.
 *
 * THE CURE, written once in the lowering and the row laws:
 *  - lower/fieldbind.ts binds the path into a DECLARED row (one
 *    declareLocal whose init is the borrowed field read) — the local
 *    spelling's own binding shape, minus the retain/release the borrowed
 *    proof makes unnecessary;
 *  - rc-insert's declareLocal law inherits the init's borrowed state (a
 *    binding whose init is a borrowed read is a view: no frame-end drop,
 *    alive at exit by design — the same law a borrowed parameter rides);
 *  - the OIR construction materializes a heap row's carrier whenever the
 *    ROW is heap (the row is the binding; the binding names the object —
 *    owned state by its own reference, borrowed state by the owner chain's),
 *    so the receiver value's heap fact stops lying;
 *  - the bound sites call the borrowed runtime twins by name (the same
 *    helper the local spelling's sites ride after rc-insert's rename), so a
 *    site that ever fell back to a real call would still be the no-drop
 *    body its borrowRecv contract names.
 *
 * The hoist itself is unchanged: its receiver demands (never written or
 * dropped in the frame, the call judge) now simply see the truth. The
 * binding's soundness across the loop stays where it has always been — the
 * binder's disqualifier scan (movers, aliased stores, handed arguments,
 * boxed roots), whose refusals this file pins on the NEW surface too: a
 * shape the scan must refuse keeps zero bound sites and zero annotations,
 * and answers the exact current-field values.
 *
 * THE PINS:
 *  - the loop-invariant pins: both spellings' bound sites carry the hoisted
 *    header words and the addressing register (mut and read-only variants);
 *  - the twin-name pin: every bound site calls the `_b` body;
 *  - the refusal pins: the mid-loop field store and the aliased-slot store
 *    keep zero bound sites, zero annotations, the per-access re-load (the
 *    NOT-optimized shape, pinned), and the exact current-field answers;
 *  - the A/B pin: `fieldPathBindOpt: false` still produces the pre-cure
 *    spelling (per-access owned walks, the dup/drop traffic present) — the
 *    before the census rows measure against;
 *  - the differential pins: --opt none vs default byte-identical stdout,
 *    `__rho_live_objects` 0 on both, and the out-of-bounds trap through the
 *    path recording the same site words on both levels (the
 *    first-trapping-site law; a plain struct field path has no null-field
 *    trap in 0.1 — the checker refuses every uninitialized field read — so
 *    the bounds site is the law's whole surface here).
 */

// ---------------------------------------------------------------------------
// The shapes.
// ---------------------------------------------------------------------------

const HELP = `
struct Buf {
  data: Array[f32],
}

fn filled(n: i32, v: f32) -> Buf {
  Buf { data: Array.new(n, v) }
}
`;

/** The read-write census shape: the loop writes and reads through the path. */
const FIELD_RW = `
${HELP}
fn main() -> i32 {
  let n = 64;
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y = filled(n, 1.25);
  let alpha: f32 = 1.25;
  let mut p = 0;
  while p < 3 {
    let mut i = 0;
    while i < n {
      y.data[i] = y.data[i] + alpha * x[i];
      i += 1;
    }
    p += 1;
  }
  let mut ck: f32 = 0.0;
  let mut k = 0;
  while k < n {
    ck = ck + y.data[k];
    k += 1;
  }
  println("\${ck}");
  return 0;
}
`;

/** The read-only variant: the loop only accumulates through the path. */
const FIELD_RO = `
${HELP}
fn main() -> i32 {
  let n = 64;
  let y = filled(n, 1.25);
  let mut acc: f32 = 0.0;
  let mut p = 0;
  while p < 3 {
    acc = 0.0;
    let mut i = 0;
    while i < n {
      acc = acc + y.data[i];
      i += 1;
    }
    p += 1;
  }
  println("\${acc}");
  return 0;
}
`;

/** The checked-site shape: the index is data-dependent (`y.data[x[i]]`), so
 * the elision cannot prove it and no pre-loop guard can carry the check —
 * the site keeps its per-iteration bounds check, and the check's length must
 * hoist with the pointer (the same treatment a local binding's checked site
 * gets). */
const FIELD_CHECKED = `
${HELP}
fn sumTo(y: Buf, x: Array[i32], n: i32) -> f32 {
  let mut s: f32 = 0.0;
  let mut i = 0;
  while i < n {
    s = s + y.data[x[i]];
    i += 1;
  }
  return s;
}

fn main() -> i32 {
  let y = filled(64, 0.5);
  let x: Array[i32] = Array.new(64, 3);
  println("\${sumTo(y, x, 64)}");
  return 0;
}
`;

/** The refusal shape: the loop stores the FIELD SLOT mid-body — the binder
 * must refuse the path, every access must re-read the slot, and the answers
 * must follow the current field. */
const FIELD_STORE_MIDLOOP = `
${HELP}
fn main() -> i32 {
  let n = 8;
  let mut y = filled(n, 1.0);
  let mut acc: f32 = 0.0;
  let mut i = 0;
  while i < n {
    acc = acc + y.data[i];
    if i == 3 { y.data = Array.new(n, 9.0); }
    i += 1;
  }
  println("\${acc}");
  return 0;
}
`;

/** The refusal shape: an aliased binding stores the shared field slot
 * mid-body — the same slot y.data names (the alias law: two bindings of one
 * struct name one object), so a bound path would answer the freed array. */
const FIELD_STORE_ALIAS = `
${HELP}
fn main() -> i32 {
  let n = 8;
  let mut y = filled(n, 1.0);
  let mut z = y;
  let mut acc: f32 = 0.0;
  let mut i = 0;
  while i < n {
    acc = acc + y.data[i];
    if i == 2 { z.data = Array.new(n, 9.0); }
    i += 1;
  }
  println("\${acc}");
  return 0;
}
`;

/** The trapping shape: one out-of-bounds read through the path after a clean
 * loop — the trap record's words must agree across opt levels. */
const FIELD_TRAP = `
${HELP}
fn main() -> i32 {
  let n = 16;
  let y = filled(n, 0.5);
  let mut s: f32 = 0.0;
  let mut i = 0;
  while i < n {
    s = s + y.data[i];
    i += 1;
  }
  let _ = y.data[n];
  println("\${s}");
  return 0;
}
`;

// ---------------------------------------------------------------------------
// IR helpers.
// ---------------------------------------------------------------------------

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

interface BoundSurvey {
  /** Rows the binder's walks filled (the walked temp, or the declared row
   * the cure initializes from it). */
  boundRows: Set<number>;
  /** Borrowed field loads (one binding walk per hop per loop). */
  borrowedFieldLoads: number;
  /** Bound-receiver access calls riding the borrowed twin by name. */
  boundBorrowedNameSites: number;
  /** Bound-receiver access calls with hoisted header words. */
  boundHoistedSites: number;
  /** Bound-receiver access calls with the strength-reduced address register. */
  boundAddrRegisterSites: number;
  /** Every access call on a bound receiver (any name). */
  boundAccessCalls: number;
  /** The per-access owned walks' retain traffic (dupReg). */
  dupRegs: number;
  /** Frame-end releases. */
  drops: number;
}

/** Survey one function: find the binder's rows, then classify the access
 * calls whose receiver is one of them. A binding is either the declared row
 * the cure initializes from the walk (declareLocal local=r init=w with w
 * written by a borrowed loadField chain) or — the pre-cure spelling — the
 * walked temp row itself. */
function surveyBound(fn: { body: IrInstr[] }): BoundSurvey {
  const borrowedWrites = new Set<number>();
  let borrowedFieldLoads = 0;
  let dupRegs = 0;
  let drops = 0;
  walk(fn.body, (instr) => {
    if (instr.k === "loadField" && instr.borrowed === true) borrowedWrites.add(instr.dst);
    if (instr.k === "loadField" && instr.borrowed === true) borrowedFieldLoads += 1;
    if (instr.k === "dupReg") dupRegs += 1;
    if (instr.k === "drop") drops += 1;
  });
  const boundRows = new Set<number>(borrowedWrites);
  walk(fn.body, (instr) => {
    if (instr.k === "declareLocal" && instr.init !== undefined && borrowedWrites.has(instr.init)) {
      boundRows.add(instr.local);
    }
  });
  const survey: BoundSurvey = {
    boundRows,
    borrowedFieldLoads,
    boundBorrowedNameSites: 0,
    boundHoistedSites: 0,
    boundAddrRegisterSites: 0,
    boundAccessCalls: 0,
    dupRegs,
    drops,
  };
  walk(fn.body, (instr) => {
    if (instr.k !== "call") return;
    if (!/^(rho_array|rho_bytes|rho_simd)/.test(instr.func)) return;
    if (instr.args[0] === undefined || !boundRows.has(instr.args[0])) return;
    survey.boundAccessCalls += 1;
    if (instr.func.endsWith("_b")) survey.boundBorrowedNameSites += 1;
    if (instr.hoistedLen !== undefined || instr.hoistedPtr !== undefined) survey.boundHoistedSites += 1;
    if (instr.addrLocal !== undefined) survey.boundAddrRegisterSites += 1;
  });
  return survey;
}

function fnOf(ir: NonNullable<ReturnType<typeof compile>["ir"]>, name: string): { body: IrInstr[] } {
  const fn = ir.funcs.find((f) => f.name === name);
  assert.ok(fn !== undefined, `function ${name} expected in the module`);
  return fn;
}

function compileOk(source: string, opts?: Parameters<typeof compile>[1]) {
  const result = compile(source, opts);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 2));
  assert.ok(result.rcVerify?.ok, `the RC balance check refused the build: ${JSON.stringify(result.rcVerify)}`);
  return result;
}

async function runMain(source: string, opts?: Parameters<typeof compile>[1]): Promise<{ out: string; live: number }> {
  const result = compileOk(source, opts);
  let out = "";
  const instance = await instantiateRho(result.wasm!.slice(), (chunk) => {
    out += chunk;
  });
  const rc = (instance.exports["main"] as () => number)();
  assert.equal(rc, 0, `main returned ${rc}`);
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  return { out, live };
}

// ---------------------------------------------------------------------------
// The loop-invariant pins: the bound sites ride the standing treatment.
// ---------------------------------------------------------------------------

describe("the field-path access's loop-invariant treatment", () => {
  it("the read-write loop's bound sites carry the hoisted header words", () => {
    const survey = surveyBound(fnOf(compileOk(FIELD_RW).ir!, "main"));
    // One binding per loop that reads the path: the pass loop and the
    // checksum loop (two loops x one walk; the pass loop's get+set share it).
    assert.ok(survey.borrowedFieldLoads >= 2, `the path binds per loop (got ${survey.borrowedFieldLoads})`);
    assert.ok(survey.boundAccessCalls >= 4, `the accesses ride the binding (got ${survey.boundAccessCalls})`);
    // THE TAX'S PIN: the bound accesses hoist the header words exactly like
    // a local binding's accesses do. The vectorized window loop refuses the
    // hoist wholesale (its lane traffic is not a header-neutral kind), so
    // the bar is the scalar tail's pair (the read and the write) plus the
    // checksum loop's read.
    assert.ok(
      survey.boundHoistedSites >= 3,
      `the bound accesses hoist the header words (got ${survey.boundHoistedSites})`,
    );
    // The strength-reduced addressing register: one register walks the
    // elements, the per-access pointer re-read and index scaling gone.
    assert.ok(
      survey.boundAddrRegisterSites >= 1,
      `the bound accesses ride the addressing register (got ${survey.boundAddrRegisterSites})`,
    );
    // No retain, no release the local spelling does not pay: the borrowed
    // walk costs zero dupRegs (the local spelling's one dupReg+drop is its
    // binding's own owned bookkeeping; the borrowed binding's is zero).
    assert.equal(survey.dupRegs, 0, `the bound spelling retains nothing (got ${survey.dupRegs} dupRegs)`);
  });

  it("the read-only loop's bound reads carry the hoisted pointer", () => {
    const survey = surveyBound(fnOf(compileOk(FIELD_RO).ir!, "main"));
    assert.equal(survey.borrowedFieldLoads, 1, "the read-only path binds once");
    assert.ok(survey.boundAccessCalls >= 1, "the reads ride the binding");
    assert.ok(
      survey.boundHoistedSites >= 1,
      `the bound reads hoist the header words (got ${survey.boundHoistedSites})`,
    );
    assert.equal(survey.dupRegs, 0, "the read-only walk retains nothing");
  });

  it("the checked bound site hoists the length its bounds check reads", () => {
    const survey = surveyBound(fnOf(compileOk(FIELD_CHECKED).ir!, "sumTo"));
    assert.equal(survey.borrowedFieldLoads, 1, "the checked shape binds its path");
    assert.ok(
      survey.boundHoistedSites >= 1,
      `the checked bound site hoists (got ${survey.boundHoistedSites})`,
    );
    // The length word itself: the check reads the hoisted length, not the
    // receiver's header, on at least one site.
    const ir = compileOk(FIELD_CHECKED).ir!;
    const fn = fnOf(ir, "sumTo");
    const boundRows = survey.boundRows;
    let checkedHoistedLen = 0;
    walk(fn.body, (instr) => {
      if (instr.k === "call" && instr.args[0] !== undefined && boundRows.has(instr.args[0]) && instr.hoistedLen !== undefined) {
        checkedHoistedLen += 1;
      }
    });
    assert.ok(checkedHoistedLen >= 1, `the check's length hoists (got ${checkedHoistedLen})`);
  });

  it("every bound site calls the borrowed twin by name (the helper parity law)", () => {
    for (const source of [FIELD_RW, FIELD_RO, FIELD_CHECKED]) {
      const result = compileOk(source);
      const fnName = source === FIELD_CHECKED ? "sumTo" : "main";
      const survey = surveyBound(fnOf(result.ir!, fnName));
      assert.equal(
        survey.boundBorrowedNameSites,
        survey.boundAccessCalls,
        `every bound access rides the borrowed twin (${survey.boundBorrowedNameSites}/${survey.boundAccessCalls}) in ${fnName}`,
      );
    }
  });
});

// ---------------------------------------------------------------------------
// The refusal pins: the cure refuses where the loop writes the field.
// ---------------------------------------------------------------------------

describe("the field-path cure refuses where the loop moves the field", () => {
  it("a mid-loop field store keeps the per-access re-load and the exact answers", async () => {
    const result = compileOk(FIELD_STORE_MIDLOOP);
    const survey = surveyBound(fnOf(result.ir!, "main"));
    // The structural red: the mover loop binds nothing (the walk's loads
    // are absent), so no bound site and no annotation can exist.
    assert.equal(survey.borrowedFieldLoads, 0, "the mover loop binds nothing");
    assert.equal(survey.boundAccessCalls, 0, "no access rides a binding");
    assert.equal(survey.boundHoistedSites, 0, "no bound site hoists");
    // The NOT-optimized shape, pinned: the per-access owned path walk
    // retains (the dupReg the owned read carries) — the traffic the bound
    // spelling never pays, kept exactly where the proof fails.
    assert.ok(survey.dupRegs >= 1, `the refused accesses ride the owned walk (got ${survey.dupRegs} dupRegs)`);
    // The exact current-field answers: reads before the store see 1.0, the
    // read after it sees 9.0.
    let acc = 0;
    for (let i = 0; i < 8; i++) {
      acc = Math.fround(acc + (i <= 3 ? 1.0 : 9.0));
    }
    const { out, live } = await runMain(FIELD_STORE_MIDLOOP);
    assert.equal(parseFloat(out.trim()), acc, "the reads follow the current field");
    assert.equal(live, 0);
  });

  it("an aliased binding's field store refuses the binding too (the alias law's red)", async () => {
    const result = compileOk(FIELD_STORE_ALIAS);
    const survey = surveyBound(fnOf(result.ir!, "main"));
    assert.equal(survey.borrowedFieldLoads, 0, "the aliased mover loop binds nothing");
    assert.equal(survey.boundHoistedSites, 0, "no annotation survives the refusal");
    assert.ok(survey.dupRegs >= 1, "the refused accesses keep the owned walk");
    let acc = 0;
    for (let i = 0; i < 8; i++) {
      acc = Math.fround(acc + (i <= 2 ? 1.0 : 9.0));
    }
    const { out, live } = await runMain(FIELD_STORE_ALIAS);
    assert.equal(parseFloat(out.trim()), acc, "the store through the alias is visible");
    assert.equal(live, 0);
  });
});

// ---------------------------------------------------------------------------
// The A/B pin: the off switch still produces the pre-cure spelling.
// ---------------------------------------------------------------------------

describe("the fieldPathBindOpt off switch keeps the before", () => {
  it("the off build walks the path into owned temps per loop and the on build binds", () => {
    const on = compileOk(FIELD_RW);
    const off = compileOk(FIELD_RW, { fieldPathBindOpt: false });
    const onSurvey = surveyBound(fnOf(on.ir!, "main"));
    const offSurvey = surveyBound(fnOf(off.ir!, "main"));
    // The off switch: no binding, and the per-access owned walks' retain
    // traffic present — the record's baseline state, one this compiler can
    // still produce.
    assert.equal(offSurvey.borrowedFieldLoads, 0, "the off build binds nothing");
    assert.equal(offSurvey.boundHoistedSites, 0, "the off build annotates nothing");
    assert.ok(offSurvey.dupRegs >= 1, `the off build's owned walks retain (got ${offSurvey.dupRegs} dupRegs)`);
    assert.ok(onSurvey.borrowedFieldLoads >= 2, "the on build binds");
    // Both builds answer identical bytes (the optimization never moves the
    // answer) and leak nothing.
  });

  it("both switch states answer identical bytes and leak nothing", async () => {
    const on = await runMain(FIELD_RW);
    const off = await runMain(FIELD_RW, { fieldPathBindOpt: false });
    assert.equal(on.out, off.out, "the stdout bytes must be identical across the switch");
    assert.equal(on.live, 0);
    assert.equal(off.live, 0);
  });
});

// ---------------------------------------------------------------------------
// The differential pins: opt levels, live objects, the trap record.
// ---------------------------------------------------------------------------

describe("the field-path loops' differential identity", () => {
  it("the read-write and read-only loops answer identical bytes at --opt none and default", async () => {
    for (const source of [FIELD_RW, FIELD_RO]) {
      const none = await runMain(source, { opt: "none" });
      const speed = await runMain(source);
      assert.equal(none.out, speed.out, `the stdout bytes must be identical across opt levels (${source === FIELD_RW ? "rw" : "ro"})`);
      assert.equal(none.live, 0);
      assert.equal(speed.live, 0);
    }
  });

  it("the out-of-bounds trap through the path records the same site on both opt levels", async () => {
    const views = await Promise.all([
      trapView(FIELD_TRAP, { opt: "none" }),
      trapView(FIELD_TRAP, { opt: "speed" }),
    ]);
    assert.equal(views[0]!.ended, "trap", "the none build traps at the out-of-bounds read");
    assert.equal(views[1]!.ended, "trap", "the default build traps at the out-of-bounds read");
    assert.deepEqual(views[0]!.record, views[1]!.record, "the trap record's words must agree (the same first trapping site)");
    assert.equal(views[0]!.out, views[1]!.out, "the stdout bytes before the trap must agree");
  });
});

async function trapView(
  source: string,
  opts?: Parameters<typeof compile>[1],
): Promise<{ ended: "returned" | "trap"; out: string; record: number[] | undefined }> {
  const result = compile(source, opts);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.rcVerify?.ok);
  let out = "";
  const instance = await instantiateRho(result.wasm!.slice(), (chunk) => {
    out += chunk;
  });
  try {
    (instance.exports["main"] as () => unknown)();
    return { ended: "returned", out, record: undefined };
  } catch {
    const mem = (instance.exports["memory"] as WebAssembly.Memory | undefined) ??
      (instance.exports["mem"] as WebAssembly.Memory | undefined);
    const record = mem !== undefined
      ? [0, 4, 8, 12, 16, 20].map((o) => new DataView(mem.buffer).getInt32(TRAP_RECORD_ADDR + o, true))
      : undefined;
    return { ended: "trap", out, record };
  }
}
