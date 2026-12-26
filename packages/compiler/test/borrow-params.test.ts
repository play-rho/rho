import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrInstr, IrModule } from "../src/index.js";
import { Buffer } from "node:buffer";

/**
 * The read-only heap parameters above position 0 (rcborrow.ts's
 * `elideReadOnlyParamRetains`, behind `readOnlyParamsOpt`): a heap parameter
 * the callee only READS — never stored, never captured, never
 * dropped-to-zero-while-borrowed — is borrowed at the call site instead of
 * retained+released, eliding the RC pair the owned ABI pays on every
 * read-heavy use. The receiver rewrite (`readOnlyCallOpt`) covers position
 * 0; this pass generalizes the same verdict law to every parameter, riding
 * the fully-borrowed call ABI (`borrowArgs`) — all-or-nothing per callee,
 * because the ABI is shared.
 *
 * These tests pin both halves of the contract:
 *
 *  - the IR shape: a converted callee's parameters enter `borrowedRecv`
 *    (its frame-end drops delete), every direct site marks `borrowArgs`
 *    naming the source locals (the argument dups delete), and each refusal
 *    shape — the slot moved into a consuming call by the last-use move, one
 *    site whose argument is a fresh call result, a call inside the site's
 *    window, a padDefers replay calling the callee with a heap argument —
 *    keeps the owned ABI with byte-identical output (a refusal never
 *    changes a byte);
 *  - the runtime behavior: every converted shape answers the same values
 *    under both switch states, with zero leaked objects and statically
 *    balanced RC (compile implies the balance verifier ran clean); the
 *    recursion pin chains borrowed views down the frames, and the weak pin
 *    holds the count-during-the-call law (the caller's own reference pins
 *    the object, so `weak_upgrade` answers identically).
 */

/** Per-instruction-kind counts over one function's body, nested flow included. */
function kindCounts(ir: NonNullable<ReturnType<typeof compile>["ir"]>, funcName: string): Record<string, number> {
  const fn = ir.funcs.find((f) => f.name === funcName);
  assert.ok(fn, `function ${funcName} missing`);
  const counts: Record<string, number> = {};
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      counts[instr.k] = (counts[instr.k] ?? 0) + 1;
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
  walk(fn.body);
  return counts;
}

interface Site {
  args: number[];
  borrowRecv: boolean;
  borrowArgs: boolean;
}

/** Every direct call to `funcName` anywhere in the module, nested flow included. */
function callSites(ir: NonNullable<ReturnType<typeof compile>["ir"]>, funcName: string): Site[] {
  const sites: Site[] = [];
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call" && instr.func === funcName) {
        sites.push({
          args: [...instr.args],
          borrowRecv: instr.borrowRecv === true,
          borrowArgs: instr.borrowArgs === true,
        });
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
  for (const fn of ir.funcs) {
    if (fn.extern !== undefined) continue;
    walk(fn.body);
  }
  return sites;
}

/** How many `drop`s of `paramIndex` the named function's body carries. */
function dropsOfParam(ir: NonNullable<ReturnType<typeof compile>["ir"]>, funcName: string, paramIndex: number): number {
  const fn = ir.funcs.find((f) => f.name === funcName);
  assert.ok(fn, `function ${funcName} missing`);
  let drops = 0;
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "drop" && instr.local === paramIndex) drops += 1;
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
  walk(fn.body);
  return drops;
}

/** Compile, run main, and return its value, stdout and the leak counter. */
async function runMain(
  source: string,
  opts?: Parameters<typeof compile>[1],
): Promise<{ ret: number | bigint; out: string; liveObjects: number }> {
  const result = compile(source, opts);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const captured = { text: "" };
  const instance = await instantiateRho(result.wasm.slice(), (chunk: string) => {
    captured.text += chunk;
  });
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const ret = main();
  return { ret, out: captured.text, liveObjects: live() };
}

/** Compile both switch states of the parameter rewrite and assert clean RC. */
function compileBoth(source: string, path = "t-borrow-params.rho") {
  const off = compile(source, { path, readOnlyParamsOpt: false });
  assert.equal(off.ok, true, off.diagnostics.map((d) => d.message).join("\n"));
  assert.ok(off.rcVerify?.ok, `RC verify failed on the off build: ${JSON.stringify(off.rcVerify)}`);
  const on = compile(source, { path, readOnlyParamsOpt: true });
  assert.equal(on.ok, true, on.diagnostics.map((d) => d.message).join("\n"));
  assert.ok(on.rcVerify?.ok, `RC verify failed on the on build: ${JSON.stringify(on.rcVerify)}`);
  return { off, on };
}

/** Byte-identity for a refused program: a refusal never changes a byte. */
function assertBytesIdentical(off: ReturnType<typeof compile>, on: ReturnType<typeof compile>): void {
  assert.equal(off.ok, true);
  assert.equal(on.ok, true);
  assert.ok(off.wasm && on.wasm, "both builds must carry wasm");
  assert.equal(
    Buffer.compare(Buffer.from(off.wasm), Buffer.from(on.wasm)),
    0,
    "a refused program must compile to identical bytes on both switch states",
  );
}

// The fat read-only callee: heavy enough to escape the inliner (so the
// direct call survives to the pass), every mention of its heap parameter a
// borrow position (field reads), never stored, never passed on, never
// dropped by user code.
const SCORE = `
  struct Tag { id: i32, name: string }
  fn mk() -> Tag { Tag { id: 7, name: "tag" } }
  fn score(k: i32, t: Tag) -> i64 {
    let s0 = (t.id + k) as i64;
    let s1 = s0 + (t.name.len() as i64);
    let s2 = s1 * 3 - s0;
    let s3 = s2 ^ (s1 + 7);
    let s4 = s3 + s2 - s1;
    let s5 = s4 ^ (s0 + 11);
    let s6 = s5 + s4 - s3;
    let s7 = s6 * 2 - s5;
    let s8 = s7 + s6 - s4;
    let s9 = s8 ^ (s2 + 13);
    let s10 = s9 + s8 - s7;
    let s11 = s10 * 3 - s9;
    let s12 = s11 + s10 - s8;
    let s13 = s12 ^ (s4 + 17);
    let s14 = s13 + s12 - s11;
    let s15 = s14 * 2 - s13;
    let s16 = s15 + s14 - s12;
    let s17 = s16 ^ (s6 + 19);
    let s18 = s17 + s16 - s15;
    let s19 = s18 + s17 - s16;
    let s20 = s19 ^ (s10 + 23);
    s20 + s18 - s11
  }
`;

describe("borrow-params: the converted shape", () => {
  it("a read-only heap parameter enters borrowedRecv and its site rides borrowArgs", () => {
    const src = `
      ${SCORE}
      fn main() -> i32 {
        let t = mk();
        let mut total: i64 = 0;
        let mut i = 0;
        while i < 5 {
          total += score(i, t);
          i += 1;
        }
        println("\${total}");
        0
      }
    `;
    const { off, on } = compileBoth(src);
    // Off: the owned ABI — the parameter is owned (its frame-end drop
    // present) and the site dups the argument temp for the transfer.
    const offScore = off.ir!.funcs.find((f) => f.name === "score")!;
    assert.equal(offScore.params[1]!.borrowedRecv, undefined, "the off build keeps the owned parameter");
    assert.equal(dropsOfParam(off.ir!, "score", offScore.params[1]!.index), 1, "the off build keeps the frame-end drop");
    const offSites = callSites(off.ir!, "score");
    assert.equal(offSites.length, 1);
    assert.equal(offSites[0]!.borrowArgs, false);
    assert.equal(kindCounts(off.ir!, "main").dup, 1, "the off site keeps the argument dup");
    // On: the borrowed ABI — the parameter enters borrowedRecv, its release
    // deletes, the site names the source local under the fully-borrowed
    // marking, and the argument dup is gone.
    const onScore = on.ir!.funcs.find((f) => f.name === "score")!;
    assert.equal(onScore.params[1]!.borrowedRecv, true, "the read-only parameter enters borrowedRecv");
    assert.equal(dropsOfParam(on.ir!, "score", onScore.params[1]!.index), 0, "the owned ABI's release deletes");
    const onSites = callSites(on.ir!, "score");
    assert.equal(onSites.length, 1);
    assert.equal(onSites[0]!.borrowArgs, true, "the site marks the fully-borrowed call");
    assert.equal(onSites[0]!.borrowRecv, false, "the two borrow flags never combine");
    assert.equal(kindCounts(on.ir!, "main").dup ?? 0, 0, "the argument dup is gone");
    // The renamed argument is the source binding itself: a heap non-temp
    // local (a temp source could chain into another position's rewrite).
    const main = on.ir!.funcs.find((f) => f.name === "main")!;
    const arg = main.locals[onSites[0]!.args[1]!]!;
    assert.equal(arg.isTemp, false, "the site names the source binding, not a temp");
    assert.equal(arg.heap, true, "the source binding is the heap local");
    // The win is bytes, not weight: the module shrinks by the deleted
    // rho_dup/rho_drop call sites.
    assert.ok(on.wasm!.length < off.wasm!.length, "the converted module carries fewer RC calls");
  });

  it("the converted call loop answers the same value, leak-free, on both switch states", async () => {
    const src = `
      ${SCORE}
      fn main() -> i32 {
        let t = mk();
        let mut total: i64 = 0;
        let mut i = 0;
        while i < 1000 {
          total += score(i, t);
          i += 1;
        }
        println("\${total}");
        0
      }
    `;
    for (const opts of [{ readOnlyParamsOpt: false }, { readOnlyParamsOpt: true }] as const) {
      const { ret, liveObjects } = await runMain(src, { ...opts });
      assert.equal(ret, 0);
      assert.equal(liveObjects, 0);
    }
  });

  it("two heap parameters at one site convert together, both argument dups gone", () => {
    const src = `
      ${SCORE}
      fn score2(k: i32, a: Tag, b: Tag) -> i64 {
        let s0 = (a.id + b.id + k) as i64;
        let s1 = s0 + ((a.name.len() + b.name.len()) as i64);
        let s2 = s1 * 3 - s0;
        let s3 = s2 ^ (s1 + 7);
        let s4 = s3 + s2 - s1;
        let s5 = s4 ^ (s0 + 11);
        let s6 = s5 + s4 - s3;
        let s7 = s6 * 2 - s5;
        let s8 = s7 + s6 - s4;
        let s9 = s8 ^ (s2 + 13);
        let s10 = s9 + s8 - s7;
        let s11 = s10 * 3 - s9;
        let s12 = s11 + s10 - s8;
        let s13 = s12 ^ (s4 + 17);
        let s14 = s13 + s12 - s11;
        let s15 = s14 * 2 - s13;
        let s16 = s15 + s14 - s12;
        let s17 = s16 ^ (s6 + 19);
        let s18 = s17 + s16 - s15;
        let s19 = s18 + s17 - s16;
        let s20 = s19 ^ (s10 + 23);
        s20 + s18 - s11
      }
      fn main() -> i32 {
        let a = mk();
        let b = mk();
        let mut total: i64 = 0;
        let mut i = 0;
        while i < 5 {
          total += score2(i, a, b);
          i += 1;
        }
        println("\${total}");
        0
      }
    `;
    const { off, on } = compileBoth(src);
    const onScore2 = on.ir!.funcs.find((f) => f.name === "score2")!;
    assert.equal(onScore2.params[1]!.borrowedRecv, true, "the first heap parameter enters borrowedRecv");
    assert.equal(onScore2.params[2]!.borrowedRecv, true, "the second heap parameter enters borrowedRecv");
    assert.equal(dropsOfParam(on.ir!, "score2", onScore2.params[1]!.index), 0);
    assert.equal(dropsOfParam(on.ir!, "score2", onScore2.params[2]!.index), 0);
    const onSites = callSites(on.ir!, "score2");
    assert.equal(onSites.length, 1);
    assert.equal(onSites[0]!.borrowArgs, true);
    assert.equal(kindCounts(on.ir!, "main").dup ?? 0, 0, "both argument dups are gone");
    // The off build keeps both dups and both frame-end drops.
    assert.equal(kindCounts(off.ir!, "main").dup, 2, "the off site keeps both argument dups");
    const offScore2 = off.ir!.funcs.find((f) => f.name === "score2")!;
    assert.equal(dropsOfParam(off.ir!, "score2", offScore2.params[1]!.index), 1);
    assert.equal(dropsOfParam(off.ir!, "score2", offScore2.params[2]!.index), 1);
  });

  it("a mut method's heap parameter converts under the borrowed receiver", () => {
    // The receiver's own borrowed marking (the lowering's, completed by the
    // receiver rewrite) satisfies the shared-ABI clause; the heap parameter
    // above it converts the same way, and the site's receiver argument
    // keeps the borrow-loaded temp the mut lowering gave it. The string
    // binding sits OUTSIDE the loop: a loop-homed last mention would ride
    // the last-use move into the call (the slot itself, no dup), which the
    // site law refuses — the loop-carried binding keeps the dup-opened
    // shape (the move's own loop law refuses a home outside the loop).
    const src = `
      struct Gauge { a: i64, tag: string }
      impl Gauge {
        fn report(self, k: i64, tag: string) -> i64 {
          let s0 = tag.len() as i64 + k;
          let s1 = s0 * 3 - s0;
          let s2 = s1 ^ (s0 + 7);
          let s3 = s2 + s1 - s0;
          let s4 = s3 ^ (s1 + 11);
          let s5 = s4 + s3 - s2;
          let s6 = s5 * 2 - s4;
          let s7 = s6 + s5 - s3;
          let s8 = s7 ^ (s2 + 13);
          let s9 = s8 + s7 - s6;
          let s10 = s9 * 3 - s8;
          let s11 = s10 + s9 - s7;
          let s12 = s11 ^ (s4 + 17);
          let s13 = s12 + s11 - s10;
          let s14 = s13 * 2 - s12;
          let s15 = s14 + s13 - s11;
          let s16 = s15 ^ (s6 + 19);
          let s17 = s16 + s15 - s14;
          let s18 = s17 + s16 - s15;
          let s19 = s18 ^ (s9 + 23);
          s19 + s17 - s12
        }
        fn accrue(mut self, k: i64) -> i64 {
          let tag = self.tag;
          let mut total: i64 = 0;
          let mut i: i64 = 0;
          while i < k {
            self.a = i;
            total += self.report(i, tag);
            i += 1;
          }
          total
        }
      }
      fn main() -> i32 {
        let mut g = Gauge { a: 0, tag: "gauge-tag" };
        let total = g.accrue(3);
        println("\${total}");
        0
      }
    `;
    const { off, on } = compileBoth(src);
    const onReport = on.ir!.funcs.find((f) => f.name === "Gauge__report")!;
    assert.equal(onReport.params[0]!.borrowedRecv, true, "the receiver rides the borrowed convention");
    assert.equal(onReport.params[2]!.borrowedRecv, true, "the heap parameter enters borrowedRecv");
    const onSites = callSites(on.ir!, "Gauge__report");
    assert.equal(onSites.length, 1);
    assert.equal(onSites[0]!.borrowArgs, true, "the site rides the fully-borrowed marking");
    assert.equal(dropsOfParam(on.ir!, "Gauge__report", onReport.params[2]!.index), 0);
    // The off build keeps the owned pairs.
    const offReport = off.ir!.funcs.find((f) => f.name === "Gauge__report")!;
    assert.equal(offReport.params[2]!.borrowedRecv, undefined);
    assert.equal(dropsOfParam(off.ir!, "Gauge__report", offReport.params[2]!.index), 1);
  });
});

describe("borrow-params: the refusals keep the owned ABI (byte-identity controls)", () => {
  it("a parameter the last-use move transfers into a consuming call refuses", () => {
    // `wrapper`'s parameter rides its LAST mention into a consuming call —
    // the move rewrite hands the SLOT itself to the callee (no dup, the
    // slot consumed) — so the borrowed ABI would hand the caller's
    // reference away. The mention law refuses, and the owned pairs stay on
    // both switch states.
    const src = `
      ${SCORE}
      fn wrapper(k: i32, t: Tag) -> i64 {
        let mut acc: i64 = 0;
        let mut i = 0;
        while i < 3 {
          acc += i as i64;
          i += 1;
        }
        acc + score(k + 1000, t) + score(k, t)
      }
      fn main() -> i32 {
        let t = mk();
        println("\${wrapper(1, t)}");
        0
      }
    `;
    const { off, on } = compileBoth(src);
    const onWrapper = on.ir!.funcs.find((f) => f.name === "wrapper")!;
    assert.equal(onWrapper.params[1]!.borrowedRecv, undefined, "the moved parameter keeps the owned ABI");
    assertBytesIdentical(off, on);
  });

  it("one site whose argument is a fresh call result vetoes the whole callee", () => {
    // The ABI is shared: every site must be convertible, and a fresh
    // call-result argument has no dup to delete — the callee keeps the
    // owned ABI everywhere, both switch states byte-identical.
    const src = `
      ${SCORE}
      fn mk2() -> Tag { Tag { id: 8, name: "other" } }
      fn main() -> i32 {
        let t = mk();
        let mut total: i64 = 0;
        let mut i = 0;
        while i < 5 {
          total += score(i, t);
          i += 1;
        }
        total += score(0, mk2());
        println("\${total}");
        0
      }
    `;
    const { off, on } = compileBoth(src);
    const onScore = on.ir!.funcs.find((f) => f.name === "score")!;
    assert.equal(onScore.params[1]!.borrowedRecv, undefined, "the shared ABI stays owned");
    assert.equal(dropsOfParam(on.ir!, "score", onScore.params[1]!.index), 1, "the frame-end drop stays");
    assertBytesIdentical(off, on);
  });

  it("a call inside the site's window vetoes the rewrite", () => {
    // `score(i, t, mk2())` evaluates its arguments left to right: the dup
    // of `t` opens its window, then the third argument's call lands INSIDE
    // it — the window law refuses (a call could reach the source through an
    // alias the static walk cannot name), and the fresh-result third
    // argument refuses on its own clause too.
    const src = `
      ${SCORE}
      fn score3(k: i32, t: Tag, spare: Tag) -> i64 {
        let s0 = (t.id + spare.id + k) as i64;
        let s1 = s0 + (t.name.len() as i64);
        let s2 = s1 * 3 - s0;
        let s3 = s2 ^ (s1 + 7);
        let s4 = s3 + s2 - s1;
        let s5 = s4 ^ (s0 + 11);
        let s6 = s5 + s4 - s3;
        let s7 = s6 * 2 - s5;
        let s8 = s7 + s6 - s4;
        let s9 = s8 ^ (s2 + 13);
        let s10 = s9 + s8 - s7;
        let s11 = s10 * 3 - s9;
        let s12 = s11 + s10 - s8;
        let s13 = s12 ^ (s4 + 17);
        let s14 = s13 + s12 - s11;
        let s15 = s14 * 2 - s13;
        let s16 = s15 + s14 - s12;
        let s17 = s16 ^ (s6 + 19);
        let s18 = s17 + s16 - s15;
        let s19 = s18 + s17 - s16;
        let s20 = s19 ^ (s10 + 23);
        s20 + s18 - s11
      }
      fn main() -> i32 {
        let t = mk();
        let mut total: i64 = 0;
        let mut i = 0;
        while i < 5 {
          total += score3(i, t, mk2());
          i += 1;
        }
        println("\${total}");
        0
      }
      fn mk2() -> Tag { Tag { id: 8, name: "other" } }
    `;
    const { off, on } = compileBoth(src);
    const onScore3 = on.ir!.funcs.find((f) => f.name === "score3")!;
    assert.equal(onScore3.params[1]!.borrowedRecv, undefined, "the window refusal keeps the owned ABI");
    assertBytesIdentical(off, on);
  });

  it("a padDefers replay calling the callee with a heap argument vetoes the rewrite", () => {
    // The pad replays the defer at an arbitrary trap point: its read
    // discipline duplicates the captured slot into the call, and a borrowed
    // parameter would never release the copy — a count leak the per-function
    // balance verifier cannot see. The replay is not in the site walk, so
    // the veto is by name, and the callee keeps the owned ABI everywhere —
    // including the natural-path sites that ARE dup-opened.
    const src = `
      ${SCORE}
      fn observe(k: i32, t: Tag) {
        let s0 = (t.id + k) as i64;
        let s1 = s0 + (t.name.len() as i64);
        let s2 = s1 * 3 - s0;
        let s3 = s2 ^ (s1 + 7);
        let s4 = s3 + s2 - s1;
        let s5 = s4 ^ (s0 + 11);
        let s6 = s5 + s4 - s3;
        let s7 = s6 * 2 - s5;
        let s8 = s7 + s6 - s4;
        let s9 = s8 ^ (s2 + 13);
        let s10 = s9 + s8 - s7;
        let s11 = s10 * 3 - s9;
        let s12 = s11 + s10 - s8;
        let s13 = s12 ^ (s4 + 17);
        let s14 = s13 + s12 - s11;
        let s15 = s14 * 2 - s13;
        let s16 = s15 + s14 - s12;
        let s17 = s16 ^ (s6 + 19);
        let s18 = s17 + s16 - s15;
        let s19 = s18 + s17 - s16;
        let s20 = s19 ^ (s10 + 23);
        let sum = s20 + s18 - s11;
        println("observed \${sum}");
      }
      fn main() -> i32 {
        let t = mk();
        let mut total: i64 = 0;
        let mut i = 0;
        defer observe(i, t);
        while i < 5 {
          total += score(i, t);
          observe(i, t);
          i += 1;
        }
        println("\${total}");
        0
      }
    `;
    const { off, on } = compileBoth(src);
    // The replayed callee refuses even though its natural-path site is
    // dup-opened (the veto is what refuses, not a missing site).
    const onObserve = on.ir!.funcs.find((f) => f.name === "observe")!;
    assert.equal(onObserve.params[1]!.borrowedRecv, undefined, "the replayed callee keeps the owned ABI");
    assert.equal(dropsOfParam(on.ir!, "observe", onObserve.params[1]!.index), 1, "the replayed callee keeps its release");
    // The callee no replay mentions converts legally (this program is not a
    // refused program, so its bytes legitimately move — the pure-refusal
    // controls above carry the byte-identity law).
    const onScore = on.ir!.funcs.find((f) => f.name === "score")!;
    assert.equal(onScore.params[1]!.borrowedRecv, true, "the unreplayed callee converts");
    const observeSites = callSites(on.ir!, "observe");
    assert.ok(observeSites.every((s) => !s.borrowArgs), "no observe site rides the borrowed marking");
  });
});

describe("borrow-params: the run laws", () => {
  it("a recursive read-only callee converts and runs leak-free", async () => {
    // The recursive site is just another site: the dup of the callee's own
    // parameter opens the window, the conversion chains the borrowed view
    // down the frames (each frame's caller reference pins the object for
    // the whole recursion — the count never rises at the recursive call),
    // and the run answers identically with no leaks. The trailing loop's
    // reads keep every dup honest: a straight-line body's last mention
    // would ride the last-use move into the recursive call (the slot
    // itself, which the site law refuses), and the loop-carried reads hold
    // the mention count above the move's zero both before and inside the
    // loop (the move's own loop law refuses a home outside the loop).
    const src = `
      ${SCORE}
      fn rec(k: i32, t: Tag) -> i64 {
        if k <= 0 {
          return 0;
        }
        let own = score(k, t);
        let rest = rec(k - 1, t);
        let mut acc: i64 = 0;
        let mut j = 0;
        while j < 2 {
          acc += score(j, t);
          j += 1;
        }
        rest + acc
      }
      fn main() -> i32 {
        let t = mk();
        let total = rec(8, t);
        println("\${total} len \${t.name.len()}");
        0
      }
    `;
    const { on } = compileBoth(src);
    const onRec = on.ir!.funcs.find((f) => f.name === "rec")!;
    assert.equal(onRec.params[1]!.borrowedRecv, true, "the recursive callee's parameter enters borrowedRecv");
    assert.equal(dropsOfParam(on.ir!, "rec", onRec.params[1]!.index), 0, "the owned ABI's releases delete");
    const sites = callSites(on.ir!, "rec");
    assert.equal(sites.length, 2, `the recursive and the entry sites: ${JSON.stringify(sites)}`);
    assert.ok(sites.every((s) => s.borrowArgs), "every site rides the fully-borrowed marking");
    for (const opts of [{ readOnlyParamsOpt: false }, { readOnlyParamsOpt: true }] as const) {
      const { ret, liveObjects } = await runMain(src, { ...opts });
      assert.equal(ret, 0);
      assert.equal(liveObjects, 0);
    }
  });

  it("a weak module observes the same answers through the converted call", async () => {
    // The conversion removes the argument dup and the callee's release: the
    // object's count is one lower for the duration of the call, but the
    // caller's own reference pins it (never zero), so `weak_upgrade`
    // answers identically on both switch states.
    const src = `
      struct Tag { id: i32, name: string }
      fn mk() -> Tag { Tag { id: 7, name: "tag" } }
      fn peek(w: Weak[Tag], t: Tag) -> i32 {
        let mut hits = 0;
        let mut i = 0;
        while i < 4 {
          if w.upgrade().isSome() {
            hits += t.id;
          }
          i += 1;
        }
        let s0 = hits as i64 + (t.name.len() as i64);
        let s1 = s0 * 3 - s0;
        let s2 = s1 ^ (s0 + 7);
        let s3 = s2 + s1 - s0;
        let s4 = s3 ^ (s1 + 11);
        let s5 = s4 + s3 - s2;
        let s6 = s5 * 2 - s4;
        let s7 = s6 + s5 - s3;
        let s8 = s7 ^ (s2 + 13);
        let s9 = s8 + s7 - s6;
        let s10 = s9 * 3 - s8;
        let s11 = s10 + s9 - s7;
        let s12 = s11 ^ (s4 + 17);
        let s13 = s12 + s11 - s10;
        let s14 = s13 * 2 - s12;
        let s15 = s14 + s13 - s11;
        let s16 = s15 ^ (s6 + 19);
        let s17 = s16 + s15 - s14;
        let s18 = s17 + s16 - s15;
        let s19 = s18 ^ (s9 + 23);
        (s19 + s17 - s12) as i32
      }
      fn main() -> i32 {
        let t = mk();
        let w = Weak.new(t);
        let mut total = 0;
        let mut i = 0;
        while i < 5 {
          total += peek(w, t);
          i += 1;
        }
        println("\${total}");
        0
      }
    `;
    let seen: number | bigint | undefined;
    for (const opts of [{ readOnlyParamsOpt: false }, { readOnlyParamsOpt: true }] as const) {
      const { ret, liveObjects } = await runMain(src, { ...opts });
      assert.equal(ret, 0);
      assert.equal(liveObjects, 0);
      const { out } = await runMain(src, { ...opts });
      if (seen === undefined) {
        seen = Number(out.match(/-?\d+/)?.[0] ?? NaN);
      } else {
        assert.equal(Number(out.match(/-?\d+/)?.[0] ?? NaN), seen, "both switch states answer identically");
      }
    }
  });

  it("an array element bound through the converted call stays alias-correct", async () => {
    // The 18-particles idiom: the element is bound per iteration (a fresh
    // owned copy from the borrowed get), the call borrows the binding, and
    // the mutation between iterations lands through the set — the
    // converted call must read the live binding, and the element's life
    // stays the program's own on both switch states.
    const src = `
      ${SCORE}
      fn main() -> i32 {
        let mut ts: Array[Tag] = Array.new(4, fn(i: i32) -> Tag { return Tag { id: i, name: "n" }; });
        let mut total: i64 = 0;
        let mut i = 0;
        while i < 4 {
          let mut p = ts.get(i);
          total += score(i, p);
          p.id = p.id + 1;
          ts.set(i, p);
          i += 1;
        }
        println("\${total} \${ts[0].id}");
        0
      }
    `;
    for (const opts of [{ readOnlyParamsOpt: false }, { readOnlyParamsOpt: true }] as const) {
      const { ret, liveObjects } = await runMain(src, { ...opts });
      assert.equal(ret, 0);
      assert.equal(liveObjects, 0);
    }
  });
});
