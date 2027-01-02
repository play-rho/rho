import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrFunc, IrInstr } from "../src/index.js";
import { isGuardedInlineEnum } from "../src/types.js";

/**
 * The guarded enum temp's member-FILL law (the balance machine's groupSet
 * face): a struct literal splice of a guarded enum field read out of a heap
 * row lowers to a member-wise fill — one `groupSet` per member word of a
 * fresh guarded-enum temp (the tag word, then the handle word) — and the
 * insert pass and the balance verifier must agree that the fill sequence
 * initializes the row EXACTLY ONCE, at the first member, with no release
 * between the fills.
 *
 * Before the cure the two halves disagreed: the inserter's plain path ran
 * `initSlot` on EVERY member write, so the second member's write inserted a
 * whole-row `dropGuarded` between the tag fill and the handle fill — a
 * mid-sequence release that guard-tests the NEW tag word over a later
 * fill's live payload word (the same hazard the span-row read's fill law
 * already names on the read side) — while the verifier's groupSet case
 * preserved the row's state and never initialized it, so the inserted drop
 * read "never-initialized" and the row's later consume read "use after
 * move". Every program whose loop body spliced a guarded enum field out of
 * a heap row refused to compile with E9000 (the balance machine's own two
 * diagnoses, on the reused temp's second iteration).
 *
 * The pinned faces:
 *
 *  - the loop-splice program (a `while` whose body builds a struct literal
 *    from a heap element's guarded enum field, the reused temp riding every
 *    iteration) compiles, verifies, runs value-exact and ends leak-free;
 *  - the straight-line splice (one fill, no loop) answers the same law;
 *  - the IR really carries the shape: a groupSet whose destination is a
 *    guarded group slot, inside the loop body.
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

describe("rc: a guarded enum temp's member fill initializes once, at the first member", () => {
  it("the loop-splice face compiles, verifies and runs leak-free", async () => {
    // The while body's `Holder { tag: i, t: ps[i].t }` splices the guarded
    // enum field out of the heap element member-wise into a fresh guarded
    // temp — the temp is the function's own declaration, so the SAME two
    // groupSet fills re-run every iteration. Before the cure the compile
    // refused with E9000 ("drop of never-initialized slot" on the first
    // iteration's handle fill, "consumed after being consumed" on the
    // second's).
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
          T.Nil => 0,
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
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify?.diagnostics)}`);
    // The compile really rides the cured shape: the loop body fills a
    // guarded group slot member-wise (the groupSet pair the law exists for).
    const main = result.ir!.funcs.find((f) => f.name === "main")!;
    assert.ok(main !== undefined, "the fixture has a main");
    assert.ok(
      guardedGroupSetFills(main).length >= 2,
      "main must carry the guarded temp's member-wise fill (tag word + handle word)",
    );
    await runMain(source, 6);
  });

  it("the straight-line splice face compiles, verifies and runs leak-free", async () => {
    // One fill, no loop: the same two member writes into a fresh guarded
    // temp, consumed once by the Holder allocation. The law's simplest face.
    const source = `
      enum T {
        Nil,
        Text(string),
      }
      struct Holder {
        tag: i32,
        t: T,
      }
      fn describe(t: T) -> i64 {
        match t {
          T.Nil => 0,
          T.Text(s) => s.len() as i64,
        }
      }
      fn main() -> i64 {
        let mut hs: Array[Holder] = Array.new();
        hs.push(Holder { tag: 1, t: T.Text("abcd") });
        hs.push(Holder { tag: 2, t: T.Nil });
        hs.push(Holder { tag: 3, t: hs[0].t });
        let mut acc = 0i64;
        for h in hs {
          acc += describe(h.t);
        }
        acc
      }
    `;
    await runMain(source, 8);
  });

  it("the splice feeding a boxed wrapper face compiles, verifies and runs leak-free", async () => {
    // The spliced guarded enum field consumed by a boxed enum construction
    // (the Option payload) — the fill temp's allocation move rides the same
    // fill law on the consumption side.
    const source = `
      enum T {
        Nil,
        Text(string),
      }
      struct Holder {
        t: T,
      }
      fn describe(t: T) -> i64 {
        match t {
          T.Nil => -1,
          T.Text(s) => s.len() as i64,
        }
      }
      fn main() -> i64 {
        let mut hs: Array[Holder] = Array.new();
        hs.push(Holder { t: T.Text("hello") });
        let picked: Option[T] = Some(hs[0].t);
        let mut acc = 0i64;
        match picked {
          Some(t) => { acc += describe(t); },
          None => { acc += -100; },
        }
        acc += describe(hs[0].t);
        acc
      }
    `;
    await runMain(source, 10);
  });
});
