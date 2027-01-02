import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrFunc, IrInstr } from "../src/index.js";
import { isGuardedInlineEnum } from "../src/types.js";

/**
 * Adversarial coverage for the guarded-enum member-fill law (rc.ts's
 * one-initSlot-at-first-member and the verifier's mirrored twin): a struct
 * literal splice of a guarded enum field read out of a heap row lowers to a
 * member-wise fill of a fresh guarded-enum temp — one groupSet per member
 * word, tag first, handle second — and the fill initializes the row EXACTLY
 * ONCE, at the first member, with no release between the fills.
 *
 * The law's pinned home faces (rc-guarded-fill.test.ts) cover the loop
 * splice, the straight-line splice and the boxed consumption. These faces
 * attack the control flow AROUND the fill: a guard that skips whole
 * iterations, a reused destination read after the loop, an early return
 * carrying the filled temp's state out mid-loop, and a break into the exit
 * join. Every face holds the compile to the balance verifier, the run to the
 * exact values, and the exit to zero live objects — a fill that initialized
 * twice, released mid-sequence, or lost its handle word across a back-edge
 * would red one of them (E9000 on the compile, a leak or a wrong value on the
 * run).
 */

/** Every instruction in `fn`'s body, nested flow included, in order. */
function allInstrs(fn: IrFunc): IrInstr[] {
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
  walk(fn.body);
  return out;
}

/** The groupSet instructions whose destination is a guarded group slot. */
function guardedGroupSetFills(fn: IrFunc): Extract<IrInstr, { k: "groupSet" }>[] {
  return allInstrs(fn).filter(
    (instr): instr is Extract<IrInstr, { k: "groupSet" }> =>
      instr.k === "groupSet" && isGuardedInlineEnum(fn.locals[instr.dst]!.type),
  );
}

async function runMain(source: string, expected: number | bigint): Promise<void> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 2));
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify?.diagnostics)}`);
  const instance = await instantiateRho(result.wasm!.slice());
  assert.equal(BigInt((instance.exports["main"] as () => number)()), BigInt(expected), "the splice's value");
  assert.equal(
    (instance.exports["__rho_live_objects"] as () => number)(),
    0,
    "every heap object must be released",
  );
}

describe("rc: the member-fill law's control-flow faces around the splice", () => {
  it("a splice under a guard inside the while body compiles, verifies and runs leak-free", async () => {
    // The fill runs only on the iterations the guard admits; the reused
    // temp's state joins the if's merge with the fill either run or not
    // run — the one-initSlot law must hold on the arm that fills and the
    // merge must not invent a release on the arm that does not.
    const source = `
      enum T {
        Nil,
        Text(string),
      }
      struct Holder {
        tag: i32,
        t: T,
      }
      struct Pair {
        name: string,
        t: T,
      }
      fn describe(t: T) -> i64 {
        match t {
          T.Nil => -1,
          T.Text(s) => s.len() as i64,
        }
      }
      fn main() -> i64 {
        let mut ps: Array[Pair] = Array.new();
        ps.push(Pair { name: "a", t: T.Text("abcd") });
        ps.push(Pair { name: "b", t: T.Text("xy") });
        ps.push(Pair { name: "c", t: T.Nil });
        let mut hs: Array[Holder] = Array.new();
        let mut i = 0;
        while i < ps.len() {
          if i != 1 {
            hs.push(Holder { tag: i, t: ps[i].t });
          }
          i += 1;
        }
        let mut acc = 0i64;
        for h in hs {
          acc += describe(h.t);
        }
        acc
      }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 2));
    const main = result.ir!.funcs.find((f) => f.name === "main")!;
    assert.ok(
      guardedGroupSetFills(main).length >= 2,
      "the guarded body carries the member-wise fill pair",
    );
    await runMain(source, 3);
  });

  it("a reused destination filled in the loop and read after it keeps the last fill's handle", async () => {
    // `cur` is declared outside the loop and reassigned from the splice
    // every iteration: each fill's pre-release rides initSlot's defensive
    // whole-row drop, and the LAST fill's handle word must survive the
    // back-edge and the natural exit — the read after the loop names it.
    const source = `
      enum T {
        Nil,
        Text(string),
      }
      struct Holder {
        tag: i32,
        t: T,
      }
      struct Pair {
        name: string,
        t: T,
      }
      fn describe(t: T) -> i64 {
        match t {
          T.Nil => -1,
          T.Text(s) => s.len() as i64,
        }
      }
      fn main() -> i64 {
        let mut ps: Array[Pair] = Array.new();
        ps.push(Pair { name: "a", t: T.Text("abcd") });
        ps.push(Pair { name: "b", t: T.Text("xy") });
        ps.push(Pair { name: "c", t: T.Nil });
        let mut cur = Holder { tag: -1, t: T.Nil };
        let mut i = 0;
        while i < ps.len() - 1 {
          cur = Holder { tag: i, t: ps[i].t };
          i += 1;
        }
        describe(cur.t) + cur.tag
      }
    `;
    await runMain(source, 3);
  });

  it("an early return after the splice compiles, verifies and runs leak-free", async () => {
    // The return path leaves the loop with the fill consumed by the push;
    // the return block joins the natural-exit state without a second drop
    // of the fill temp.
    const source = `
      enum T {
        Nil,
        Text(string),
      }
      struct Holder {
        tag: i32,
        t: T,
      }
      struct Pair {
        name: string,
        t: T,
      }
      fn describe(t: T) -> i64 {
        match t {
          T.Nil => -1,
          T.Text(s) => s.len() as i64,
        }
      }
      fn buildUntil(ps: Array[Pair], stop: i32) -> Array[Holder] {
        let mut hs: Array[Holder] = Array.new();
        let mut i = 0;
        while i < ps.len() {
          hs.push(Holder { tag: i, t: ps[i].t });
          if i == stop {
            return hs;
          }
          i += 1;
        }
        hs
      }
      fn main() -> i64 {
        let mut ps: Array[Pair] = Array.new();
        ps.push(Pair { name: "a", t: T.Text("abcd") });
        ps.push(Pair { name: "b", t: T.Text("xy") });
        ps.push(Pair { name: "c", t: T.Nil });
        let mut acc = 0i64;
        for h in buildUntil(ps, 1) {
          acc += describe(h.t);
        }
        acc
      }
    `;
    await runMain(source, 6);
  });

  it("a break after the splice joins the exit with the fill consumed and runs leak-free", async () => {
    // The break edge carries the loop's state into the exit block the
    // natural latch also reaches; the fill temp's consumed state must merge
    // without a double drop and without a leak on either path.
    const source = `
      enum T {
        Nil,
        Text(string),
      }
      struct Holder {
        tag: i32,
        t: T,
      }
      struct Pair {
        name: string,
        t: T,
      }
      fn describe(t: T) -> i64 {
        match t {
          T.Nil => -1,
          T.Text(s) => s.len() as i64,
        }
      }
      fn main() -> i64 {
        let mut ps: Array[Pair] = Array.new();
        ps.push(Pair { name: "a", t: T.Text("abcd") });
        ps.push(Pair { name: "b", t: T.Text("xy") });
        ps.push(Pair { name: "c", t: T.Nil });
        let mut hs: Array[Holder] = Array.new();
        let mut i = 0;
        while i < ps.len() {
          hs.push(Holder { tag: i, t: ps[i].t });
          if i == 1 {
            break;
          }
          i += 1;
        }
        let mut acc = 0i64;
        for h in hs {
          acc += describe(h.t);
        }
        acc
      }
    `;
    await runMain(source, 6);
  });

  it("two splices from two source rows in one body fill two temps and run leak-free", async () => {
    // Two member-wise fills per iteration, each from its own heap read:
    // the one-initSlot law holds per temp, and the two reads each take
    // their own dup counts.
    const source = `
      enum T {
        Nil,
        Text(string),
      }
      struct Holder {
        tag: i32,
        t: T,
      }
      struct Pair {
        name: string,
        t: T,
      }
      fn describe(t: T) -> i64 {
        match t {
          T.Nil => -1,
          T.Text(s) => s.len() as i64,
        }
      }
      fn main() -> i64 {
        let mut ps: Array[Pair] = Array.new();
        ps.push(Pair { name: "a", t: T.Text("abcd") });
        ps.push(Pair { name: "b", t: T.Text("xy") });
        ps.push(Pair { name: "c", t: T.Text("hello") });
        let mut hs: Array[Holder] = Array.new();
        let mut i = 0;
        while i + 1 < ps.len() {
          hs.push(Holder { tag: i, t: ps[i].t });
          hs.push(Holder { tag: i + 1, t: ps[i + 1].t });
          i += 2;
        }
        let mut acc = 0i64;
        for h in hs {
          acc += describe(h.t);
        }
        acc
      }
    `;
    // The pair walk covers (0, 1) only (i + 1 < 3): describe = 4 + 2 = 6.
    await runMain(source, 6);
  });
});
