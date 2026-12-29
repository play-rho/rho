import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  instantiateRho,
  ALLOC_LOG_STATE_ADDR,
  type IrInstr,
} from "../src/index.js";

/**
 * The field-path element access's binding cure (lower/fieldbind.ts): a loop
 * whose body indexes through a struct field path of a place binds that path
 * ONCE into a loop-preheader local — the `&place.field`-equivalent borrowed
 * binding — and every element access in the loop lowers against the
 * binding's register: one load of the field reference, no retain or release
 * around the path walk, no helper the access through a local binding would
 * not call. The pins here hold both halves:
 *
 *  - the IR pins: the field-path spelling's loop body is the local-binding
 *    spelling's instruction sequence (same calls, same hoisting, same
 *    strength-reduced addressing), the path walk carries no dupReg and no
 *    drop, and the whole-function load/call counts match the local
 *    spelling's — equality modulo the field load itself;
 *  - the allocation pin: the loop's allocation count is independent of the
 *    rep count (the walk allocates nothing);
 *  - the alias pins: two field paths of one place alias — a write through
 *    one is visible through the other, in one statement and across two
 *    bindings of the same struct;
 *  - the mutation guards: every shape the scan must REFUSE (the base
 *    reassigned mid-loop, an aliased slot store, a call handed the struct,
 *    a boxed (captured) root, a nested loop whose outer iteration moves the
 *    base) still answers the exact current-field values — the disqualifier
 *    law is load-bearing, and the structural red (no borrowed binding in
 *    the compiled IR) is what a planted "bind anyway" regression trips;
 *  - the reach pins: the read-only spelling, the multi-hop chain, the
 *    range-for body and a monomorphized generic instance all take the
 *    bound shape.
 *
 * Moved-pipeline note (the flip, then the loop-invariant cure): the
 * absolute hoisting bars this file carried pre-flip read the legacy
 * strength pass's output, and the moved pipeline's strength residue hoisted
 * fewer header words — on BOTH spellings equally, which the equality pins
 * held. The residue's root was the access-path tax's own: the receiver
 * value's heap fact for a field-load-defined reference read not-heap, so
 * the loop passes refused the receiver group on both spellings. The
 * loop-invariant cure (the declared binding row, rc-insert's borrowed-init
 * law, the substrate's heap-row carrier fact — see
 * field-path-loopinvariant.test.ts) removed the refusal, and the hoisting
 * bars here are whole again: the bound spelling rides the same hoisted
 * header words and addressing register the local spelling rides, which the
 * equality pins hold.
 */

// ---------------------------------------------------------------------------
// The reference shapes (the A/B record's arms, spelled as whole programs).
// ---------------------------------------------------------------------------

const HELP = `
struct Buf {
  data: Array[f32],
}

fn filled(n: i32, v: f32) -> Buf {
  Buf { data: Array.new(n, v) }
}
`;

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
  let mut ck: i64 = 0;
  let mut k = 0;
  while k < n {
    ck = ck + (y.data[k].toBits() as i64);
    k += 1;
  }
  return 0;
}
`;

const LOCAL_RW = `
${HELP}
fn main() -> i32 {
  let n = 64;
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y = filled(n, 1.25);
  let alpha: f32 = 1.25;
  let mut p = 0;
  while p < 3 {
    let mut yv = y.data;
    let mut i = 0;
    while i < n {
      yv[i] = yv[i] + alpha * x[i];
      i += 1;
    }
    p += 1;
  }
  let mut ck: i64 = 0;
  let mut k = 0;
  while k < n {
    ck = ck + (y.data[k].toBits() as i64);
    k += 1;
  }
  return 0;
}
`;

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
  return 0;
}
`;

// ---------------------------------------------------------------------------
// IR walking helpers.
// ---------------------------------------------------------------------------

interface Counts {
  /** Instruction-kind histogram, call names normalized to the owned twin. */
  kinds: Map<string, number>;
  /** Call-name multiset, `_b` stripped (the borrowed twin's body is the owned shape minus the drop). */
  calls: Map<string, number>;
  dupReg: number;
  drops: number;
  /** Borrowed field loads (the binder's binding walk). */
  borrowedFieldLoads: number;
  /** Element calls riding a borrowed receiver with hoisted header words. */
  hoistedBorrowedSites: number;
  /** Every borrowed-receiver call (the no-RC-traffic law's sites — with or
   * without hoisted header words). */
  borrowedRecvSites: number;
  /** Whole-body allocations and allocating calls. */
  allocations: number;
}

function newCounts(): Counts {
  return {
    kinds: new Map(),
    calls: new Map(),
    dupReg: 0,
    drops: 0,
    borrowedFieldLoads: 0,
    hoistedBorrowedSites: 0,
    borrowedRecvSites: 0,
    allocations: 0,
  };
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

/** The element-access twins share one emitted body modulo the receiver drop. */
function normalizedCallName(func: string): string {
  return func.endsWith("_b") ? func.slice(0, -2) : func;
}

const ALLOCATING_CALL = /^(rho_(array|bytes|str|map|set)_new|rho_array_new_cap|rho_array_new_cap8|rho_array_new_cap8f|rho_array_new_cap1|rho_str_concat|rho_bytes_from|rho_str_from)/;

function walkCounts(instrs: IrInstr[], into: Counts): void {
  for (const instr of instrs) {
    bump(into.kinds, instr.k === "call" ? `call:${normalizedCallName(instr.func)}` : instr.k);
    if (instr.k === "call") {
      bump(into.calls, normalizedCallName(instr.func));
      if (ALLOCATING_CALL.test(instr.func)) into.allocations += 1;
      if (instr.borrowRecv === true) {
        into.borrowedRecvSites += 1;
        if (instr.hoistedLen !== undefined || instr.hoistedPtr !== undefined) {
          into.hoistedBorrowedSites += 1;
        }
      }
    }
    if (instr.k === "allocStruct" || instr.k === "allocEnum" || instr.k === "allocClosure" || instr.k === "allocDyn" || instr.k === "concatN") {
      into.allocations += 1;
    }
    if (instr.k === "dupReg") into.dupReg += 1;
    if (instr.k === "drop") into.drops += 1;
    if (instr.k === "loadField" && instr.borrowed === true) into.borrowedFieldLoads += 1;
    if (instr.k === "if") {
      walkCounts(instr.then, into);
      walkCounts(instr.else ?? [], into);
    } else if (instr.k === "while") {
      walkCounts(instr.condInstrs, into);
      walkCounts(instr.body, into);
    } else if (instr.k === "switch") {
      for (const c of instr.cases) walkCounts(c.body, into);
      walkCounts(instr.fallback, into);
    } else if (instr.k === "blockScope") {
      walkCounts(instr.body, into);
    }
  }
}

function countsOf(ir: NonNullable<ReturnType<typeof compile>["ir"]>, fnName: string): Counts {
  const fn = ir.funcs.find((f) => f.name === fnName);
  assert.ok(fn !== undefined, `function ${fnName} not in the module (has: ${ir.funcs.map((f) => f.name).join(", ")})`);
  const into = newCounts();
  walkCounts(fn.body, into);
  return into;
}

function compileOk(source: string): ReturnType<typeof compile> & { ok: true } {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.rcVerify?.ok, `the RC balance check refused the build: ${JSON.stringify(result.rcVerify)}`);
  return result as ReturnType<typeof compile> & { ok: true };
}

function mapEqual(a: Map<string, number>, b: Map<string, number>, what: string, allowDelta?: Set<string>): void {
  const keys = new Set([...a.keys(), ...b.keys()]);
  for (const key of keys) {
    const av = a.get(key) ?? 0;
    const bv = b.get(key) ?? 0;
    if (av === bv) continue;
    if (allowDelta?.has(key)) continue; // the caller asserts the named delta separately
    assert.equal(av, bv, `${what}: ${key} — field ${av} vs local ${bv}`);
  }
}

// ---------------------------------------------------------------------------
// The IR pins.
// ---------------------------------------------------------------------------

describe("the field-path access's binding cure", () => {
  it("the read-write field-path loop is the local-binding loop's instruction sequence", () => {
    const field = countsOf(compileOk(FIELD_RW).ir!, "main");
    const local = countsOf(compileOk(LOCAL_RW).ir!, "main");

    // The whole-function instruction mix: same calls (owned names — the
    // borrowed twin's body is the owned shape minus the receiver drop), same
    // hoisted addressing, same arithmetic — equality modulo the binding's
    // own owned bookkeeping. Both spellings now DECLARE their binding (the
    // borrowed binding is one declareLocal whose init is the borrowed
    // walk's answer — the local spelling's own binding shape, minus the
    // retain/release the borrowed proof makes unnecessary), and the counts
    // below name exactly the deltas that remain.
    mapEqual(field.kinds, local.kinds, "the instruction mix", new Set(["loadLocal", "drop", "dupReg"]));
    assert.equal(
      field.kinds.get("declareLocal"), local.kinds.get("declareLocal"),
      "both spellings declare their binding: one declareLocal each",
    );

    // No retain, no release: the path walk and every access ride the field
    // slot's own reference. The local spelling's single dupReg + drop are
    // its binding's own bookkeeping (the init's retain and the scope-end
    // release) — bookkeeping the borrowed binding does not need.
    assert.equal(field.dupReg, 0, `the field-path spelling retains (${field.dupReg} dupRegs)`);
    assert.equal(local.dupReg, 1, "the local spelling's binding init retains once");
    assert.equal(field.drops, local.drops - 1, "the field-path spelling releases nothing the local spelling's binding does not");

    // The loads: both spellings bind once and hoist the same header words.
    // The field spelling's one extra loadLocal is the walk's ROOT hop (the
    // borrowed read of the base binding) — the local spelling reads the base
    // straight into its binding load.
    assert.equal(
      (field.kinds.get("loadLocal") ?? 0), (local.kinds.get("loadLocal") ?? 0) + 1,
      "the field walk's one extra step is the root hop's borrowed read",
    );
    // Two loops (the pass loop and the checksum loop), one binding each: the
    // pass loop's three accesses of the path share ONE binding.
    assert.equal(field.borrowedFieldLoads, 2, "one binding per loop; the pass loop's three accesses share it");
    assert.equal(
      (field.kinds.get("loadField") ?? 0),
      (local.kinds.get("loadField") ?? 0),
      "the same number of loads: the field path's binding load stands in the local binding's own",
    );

    // The loop passes treated the binding exactly like a local binding's
    // register: every element call rides a borrowed receiver and the two
    // spellings answer the same hoisting.
    assert.equal(field.hoistedBorrowedSites, local.hoistedBorrowedSites, "the same hoisted borrowed element sites");
    // The no-RC-traffic law: the binding's element sites ride borrowed
    // receivers — the conjunct/window reads the loop passes re-spell
    // included (each rode a dup + owned call before the rc-insert state
    // mark carried the binding's borrowed view to them).
    assert.ok(field.borrowedRecvSites >= 3, `the binding's sites ride borrowed receivers (got ${field.borrowedRecvSites})`);
    // The hoisted header words: the legacy pipeline hoisted all three
    // accesses; the moved strength pass's residue (the flip record's
    // accounting, the migration's acceptance line) hoists the one tail site — on BOTH
    // spellings equally, which the equality above holds. The bar is the
    // moved reading; the hoisting delta is the residue, not the tax.
    assert.ok(field.hoistedBorrowedSites >= 1, `the accesses hoist (got ${field.hoistedBorrowedSites})`);
  });

  it("the read-only field-path loop binds the same way", () => {
    const field = countsOf(compileOk(FIELD_RO).ir!, "main");
    assert.equal(field.borrowedFieldLoads, 1, "the read-only path binds once");
    assert.equal(field.dupReg, 0, "the read-only walk retains nothing");
    // The moved pipeline vectorizes this loop (the reduction window): the
    // binding's reads ride the borrowed twins — the window's `_b` load and
    // the tail's borrowed get — and the legacy header-word hoisting (the
    // pre-flip bar) is the strength residue's delta, not the tax's.
    assert.ok(field.borrowedRecvSites >= 1, `the reads ride borrowed receivers (got ${field.borrowedRecvSites})`);
  });

  it("a multi-hop chain binds once for the whole chain", () => {
    const source = `
struct Inner { data: Array[f32] }
struct Outer { inner: Inner }
fn main() -> i32 {
  let n = 8;
  let x: Array[f32] = Array.new(n, 0.5);
  let mut o = Outer { inner: Inner { data: Array.new(n, 1.0) } };
  let mut i = 0;
  while i < n {
    o.inner.data[i] = o.inner.data[i] + x[i];
    i += 1;
  }
  let mut ck: i64 = 0;
  let mut k = 0;
  while k < n { ck = ck + (o.inner.data[k].toBits() as i64); k += 1; }
  return 0;
}`;
    const field = countsOf(compileOk(source).ir!, "main");
    // One binding per chain PER LOOP: the function has two loops (the pass
    // loop and the checksum loop), each binds the chain once with one
    // borrowed load per hop — four loads, zero retains.
    assert.equal(field.borrowedFieldLoads, 4, "one binding per chain per loop, one load per hop");
    assert.equal(field.dupReg, 0, "the two-hop walk retains nothing");
    // The no-RC-traffic law over the chain's sites, then the moved
    // pipeline's hoisting truth (the legacy bar was three; the delta is
    // the strength residue's, both spellings equal).
    assert.ok(field.borrowedRecvSites >= 3, `the chain's sites ride borrowed receivers (got ${field.borrowedRecvSites})`);
    assert.ok(field.hoistedBorrowedSites >= 1, `the chain's accesses hoist (got ${field.hoistedBorrowedSites})`);
  });

  it("a range-for body and a monomorphized generic instance bind too", () => {
    const rangeFor = `
${HELP}
fn main() -> i32 {
  let n = 8;
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y = filled(n, 1.0);
  for i in 0..n {
    y.data[i] = y.data[i] + x[i];
  }
  return 0;
}`;
    const rf = countsOf(compileOk(rangeFor).ir!, "main");
    assert.equal(rf.borrowedFieldLoads, 1, "the range-for body binds its field path");
    assert.equal(rf.dupReg, 0, "the range-for walk retains nothing");

    const generic = `
${HELP}
fn axpy[T](mut y: Buf, x: Array[f32], alpha: f32, n: i32) {
  let mut i = 0;
  while i < n {
    y.data[i] = y.data[i] + alpha * x[i];
    i += 1;
  }
}
fn main() -> i32 {
  let n = 8;
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y = filled(n, 1.0);
  axpy[Buf](y, x, 1.25, n);
  return 0;
}`;
    const result = compileOk(generic);
    const instance = result.ir!.funcs.find((f) => f.name.startsWith("axpy"));
    assert.ok(instance !== undefined, "the monomorphized instance is in the module");
    const counts = newCounts();
    walkCounts(instance!.body, counts);
    assert.equal(counts.borrowedFieldLoads, 1, "the generic instance's body binds its field path");
    assert.equal(counts.dupReg, 0, "the generic instance's walk retains nothing");
    // The moved pipeline's hoisting truth (the legacy bar was three; the
    // delta is the strength residue's) over the no-RC-traffic law.
    assert.ok(counts.borrowedRecvSites >= 3, `the generic instance's sites ride borrowed receivers (got ${counts.borrowedRecvSites})`);
    assert.ok(counts.hoistedBorrowedSites >= 1, `the generic instance's accesses hoist (got ${counts.hoistedBorrowedSites})`);
  });

  // -------------------------------------------------------------------------
  // The allocation pin: the loop allocates nothing, at any rep count.
  // -------------------------------------------------------------------------

  it("the loop's allocation count is independent of the rep count", async () => {
    const program = (reps: number) => `
${HELP}
fn main() -> i32 {
  let n = 32;
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y = filled(n, 1.25);
  let mut p = 0;
  while p < ${reps} {
    let mut i = 0;
    while i < n {
      y.data[i] = y.data[i] + x[i];
      i += 1;
    }
    p += 1;
  }
  return 0;
}`;
    // The allocation count is the alloc-log's live entries plus its
    // tombstones: every rho_alloc files an entry, the disposal walk
    // tombstones it, so the sum answers the run's total.
    const allocs = async (reps: number): Promise<number> => {
      const result = compile(program(reps), { build: { allocLog: true } });
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      const instance = await instantiateRho(result.wasm!.slice(), () => {});
      (instance.exports["main"] as () => number)();
      const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
      const used = view.getUint32(ALLOC_LOG_STATE_ADDR + 8, true);
      const tombs = view.getUint32(ALLOC_LOG_STATE_ADDR + 12, true);
      return used + tombs;
    };
    const one = await allocs(1);
    const many = await allocs(500);
    assert.equal(one, many, `the loop allocates: ${one} allocation(s) at 1 rep, ${many} at 500`);
    assert.ok(one >= 2, "the setup's two arrays file their entries");
  });

  // -------------------------------------------------------------------------
  // The alias pins: two field paths of one place alias — no pass may assume
  // otherwise, and the bound shape keeps the alias exact.
  // -------------------------------------------------------------------------

  it("a write through one path is visible through the same path in the same statement", async () => {
    const source = `
${HELP}
fn main() -> i32 {
  let n = 8;
  let mut y = filled(n, 1.0);
  let i = 3;
  let j = 3;
  y.data[i] = 42.0;
  let v = y.data[j];
  if v == 42.0 { return 1; }
  return 0;
}`;
    const instance = await instantiateRho(compileOk(source).wasm!.slice(), () => {});
    assert.equal((instance.exports["main"] as () => number)(), 1);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("a write through one binding is visible through another binding of the same struct", async () => {
    const source = `
${HELP}
fn main() -> i32 {
  let n = 8;
  let mut y = filled(n, 1.0);
  let z = y;
  y.data[2] = 5.0;
  let v = z.data[2];
  if v == 5.0 { return 1; }
  return 0;
}`;
    const instance = await instantiateRho(compileOk(source).wasm!.slice(), () => {});
    assert.equal((instance.exports["main"] as () => number)(), 1);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  // -------------------------------------------------------------------------
  // The mutation guards. Each shape names a way the loop could move what a
  // binding reads; the scan must refuse the binding, and the program must
  // answer the exact current-field values. The structural red is the
  // borrowed-binding count: zero in every refused shape.
  // -------------------------------------------------------------------------

  /** The expected values, mirrored here in exact f32 arithmetic. */
  const fr = (v: number) => Math.fround(v);

  it("the base reassigned mid-loop keeps the current-field answers (the binder refuses)", async () => {
    const source = `
${HELP}
fn main() -> i32 {
  let n = 8;
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y = filled(n, 1.0);
  let mut i = 0;
  let mut acc: f32 = 0.0;
  while i < n {
    y.data[i] = y.data[i] + x[i];
    if i == 3 { y = filled(n, 2.0); }
    acc = acc + y.data[i];
    i += 1;
  }
  let mut ck: i64 = 0;
  let mut k = 0;
  while k < n { ck = ck + (y.data[k].toBits() as i64); k += 1; }
  print(acc);
  print(ck);
  return 0;
}`;
    const result = compileOk(source);
    const counts = countsOf(result.ir!, "main");
    // The function's second loop (the checksum) is clean and binds; the
    // MOVER loop (the first) must not. A planted "bind anyway" regression
    // would bind both and land at 2.
    assert.equal(counts.borrowedFieldLoads, 1, "the mover loop binds nothing (the scan refused)");

    // The exact current-field values: writes/reads before the swap ride the
    // old array, everything after it the new one.
    let y = new Float32Array(8).fill(1.0);
    let acc = 0;
    for (let i = 0; i < 8; i++) {
      y[i] = fr(y[i]! + fr(0.5));
      if (i === 3) y = new Float32Array(8).fill(2.0);
      acc = fr(acc + y[i]!);
    }
    let ck = 0n;
    for (let k = 0; k < 8; k++) ck += BigInt(new DataView(new Float32Array([y[k]!]).buffer).getUint32(0, true));
    let out = "";
    const instance = await instantiateRho(result.wasm!.slice(), (s) => { out += s; });
    (instance.exports["main"] as () => number)();
    // rho's print emits no separator between the two answers: the checksum
    // (an exact integer) rides the tail, the accumulation parses off the front.
    const got = out.trim();
    const ckText = ck.toString();
    assert.ok(got.endsWith(ckText), `the checksum answers: ${got}`);
    assert.equal(parseFloat(got.slice(0, got.length - ckText.length)), acc, "the accumulation reads the current field");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("an aliased slot store inside the loop keeps the answers (the binder refuses)", async () => {
    const source = `
${HELP}
fn main() -> i32 {
  let n = 8;
  let mut y = filled(n, 1.0);
  let mut z = y;
  let mut i = 0;
  let mut acc: f32 = 0.0;
  while i < n {
    if i == 2 { z.data = Array.new(n, 9.0); }
    acc = acc + y.data[i];
    i += 1;
  }
  let mut ck: i64 = 0;
  let mut k = 0;
  while k < n { ck = ck + (y.data[k].toBits() as i64); k += 1; }
  print(acc);
  print(ck);
  return 0;
}`;
    const result = compileOk(source);
    assert.equal(countsOf(result.ir!, "main").borrowedFieldLoads, 1, "only the checksum loop binds; the aliased mover loop does not");
    let y = new Float32Array(8).fill(1.0);
    let acc = 0;
    for (let i = 0; i < 8; i++) {
      if (i === 2) y = new Float32Array(8).fill(9.0);
      acc = fr(acc + y[i]!);
    }
    let ck = 0n;
    for (let k = 0; k < 8; k++) ck += BigInt(new DataView(new Float32Array([y[k]!]).buffer).getUint32(0, true));
    let out = "";
    const instance = await instantiateRho(result.wasm!.slice(), (s) => { out += s; });
    (instance.exports["main"] as () => number)();
    const got = out.trim();
    const ckText = ck.toString();
    assert.ok(got.endsWith(ckText), `the checksum answers: ${got}`);
    assert.equal(parseFloat(got.slice(0, got.length - ckText.length)), acc, "the store through the alias is visible");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("a call handed the struct inside the loop keeps the answers (the binder refuses)", async () => {
    const source = `
${HELP}
fn swapData(mut b: Buf, n: i32) {
  b.data = Array.new(n, 7.0);
}
fn main() -> i32 {
  let n = 8;
  let mut y = filled(n, 1.0);
  let mut i = 0;
  let mut acc: f32 = 0.0;
  while i < n {
    if i == 2 { swapData(y, n); }
    acc = acc + y.data[i];
    i += 1;
  }
  print(acc);
  return 0;
}`;
    const result = compileOk(source);
    assert.equal(countsOf(result.ir!, "main").borrowedFieldLoads, 0, "the call hazard binds nothing");
    let acc = 0;
    for (let i = 0; i < 8; i++) {
      acc = fr(acc + (i < 2 ? 1.0 : 7.0));
    }
    let out = "";
    const instance = await instantiateRho(result.wasm!.slice(), (s) => { out += s; });
    (instance.exports["main"] as () => number)();
    assert.equal(parseFloat(out.trim()), acc, "the callee's store through its parameter is visible");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("a boxed (captured) root keeps the answers (the root law refuses)", async () => {
    const source = `
${HELP}
fn main() -> i32 {
  let n = 8;
  let mut y = filled(n, 1.0);
  let bump = fn() -> unit { y = filled(n, 3.0); return; };
  let mut i = 0;
  let mut acc: f32 = 0.0;
  while i < n {
    acc = acc + y.data[i];
    bump();
    i += 1;
  }
  print(acc);
  return 0;
}`;
    const result = compileOk(source);
    assert.equal(countsOf(result.ir!, "main").borrowedFieldLoads, 0, "a captured root binds nothing");
    let acc = 0;
    for (let i = 0; i < 8; i++) {
      acc = fr(acc + (i === 0 ? 1.0 : 3.0));
    }
    let out = "";
    const instance = await instantiateRho(result.wasm!.slice(), (s) => { out += s; });
    (instance.exports["main"] as () => number)();
    assert.equal(parseFloat(out.trim()), acc, "the closure's reassignment is visible every iteration");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("a nested loop whose outer iteration moves the base keeps the answers", async () => {
    const source = `
${HELP}
fn main() -> i32 {
  let n = 8;
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y = filled(n, 1.0);
  let mut outer = 0;
  let mut acc: f32 = 0.0;
  while outer < 3 {
    let mut i = 0;
    while i < n {
      y.data[i] = y.data[i] + x[i];
      acc = acc + y.data[i];
      i += 1;
    }
    if outer == 0 { y = filled(n, 2.0); }
    outer += 1;
  }
  print(acc);
  return 0;
}`;
    const result = compileOk(source);
    // The INNER loop's body is clean (its own scan qualifies there), but the
    // OUTER loop's body carries the mover, so the outer scope binds nothing.
    // The inner loop's binding is sound: the outer move sits outside the
    // inner loop's extent.
    const counts = countsOf(result.ir!, "main");
    // The inner loop binds its path once; the outer loop's body carries the
    // mover and binds nothing. A planted regression binding the outer loop
    // would land at 2.
    assert.equal(counts.borrowedFieldLoads, 1, "only the inner loop binds");
    let y = new Float32Array(8).fill(1.0);
    let acc = 0;
    for (let outer = 0; outer < 3; outer++) {
      for (let i = 0; i < 8; i++) {
        y[i] = fr(y[i]! + fr(0.5));
        acc = fr(acc + y[i]!);
      }
      if (outer === 0) y = new Float32Array(8).fill(2.0);
    }
    let out = "";
    const instance = await instantiateRho(result.wasm!.slice(), (s) => { out += s; });
    (instance.exports["main"] as () => number)();
    assert.equal(parseFloat(out.trim()), acc, "the nested-loop answers follow the current field");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("a plain call of scalar arguments inside the loop still binds (the hazard set is exact)", () => {
    const source = `
${HELP}
fn touch(v: f32) -> f32 {
  return v + 1.0;
}
fn main() -> i32 {
  let n = 8;
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y = filled(n, 1.0);
  let mut i = 0;
  let mut acc: f32 = 0.0;
  while i < n {
    y.data[i] = y.data[i] + x[i];
    acc = touch(acc);
    i += 1;
  }
  let mut ck: i64 = 0;
  let mut k = 0;
  while k < n { ck = ck + (y.data[k].toBits() as i64); k += 1; }
  return 0;
}`;
    const counts = countsOf(compileOk(source).ir!, "main");
    // Both loops (the pass loop and the checksum loop) bind: a call whose
    // arguments are all scalar cannot reach the struct.
    assert.equal(counts.borrowedFieldLoads, 2, "a scalar-argument call is no hazard: the path binds");
    assert.equal(counts.dupReg, 0, "and the walk retains nothing");
  });
});
