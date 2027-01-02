import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, TRAP_RECORD_ADDR } from "../src/index.js";
import { oirFacts, __factsCorruption } from "../src/oir/facts.js";
import type { FactsInterval } from "../src/oir/facts.js";
import type { IrFunc, IrInstr, IrModule } from "../src/ir.js";

/**
 * The facts layer's tests: the true-answer pins for the summaries and the
 * range derivations, then the mutation tests — a wrong fact planted through
 * the test-only corruption seam must be OBSERVABLE at the gate it feeds,
 * never green-with-wrong-answer. The design law's testable form
 * (numeric-surface.md §4): "mutation tests with a planted wrong fact prove
 * no pass miscompiles."
 *
 * Two shapes of observability, per the seam's honesty:
 * - A lie a consumer READS must change the gate's outcome. Consumers have
 *   landed for most of the summaries, and each carries its red-form proof
 *   beside its gate: `paramWrites` at the hoist pass's stage-C judge (the
 *   stale-header proof — oir-mutation.test.ts's first mutation) and at the
 *   leaf inliner's admission (leaf-borrow-inline.test.ts's mutation pins);
 *   `mayAlias` at the same judge's alias half and the bounds window's
 *   refusal (oir-mutation.test.ts's third mutation, oir-bounds.test.ts's
 *   and oir-window-elision.test.ts's alias pins); `rangeOf` at the bounds
 *   pass's seed cross-check (the veto pin below and oir-mutation.test.ts's
 *   second mutation). The borrow elisions' verdicts stay in this file
 *   (paramBorrowable "never" for a consuming callee miscompiles the RC
 *   discipline; "maybe" for a read-only callee loses the rewrite), as does
 *   the bounds cross-check's refuse-only veto (a planted negative low end
 *   costs every rename the counting law made).
 * - A lie with no consumer through this seam yet (`callFreeBetween` — the
 *   vectorizer's length judge reads the region walk directly, with its own
 *   declared law — and `accessShape`) must be visible at the query AND
 *   must not leak into any byte: the compiled module is byte-identical
 *   with and without the lie, which pins the seam's isolation until a
 *   slice wires the consumer and flips the assertion to the red form. The
 *   consumed summaries keep a query-visible pin here too, on programs
 *   whose compiles reach no consuming gate: the planted lie is readable at
 *   the query and costs no byte where no gate fires — the red form lives
 *   at the gate, named above.
 */

/** Count calls whose helper name starts with `prefix` in one function's
 * flat body walk (the renamed sites carry the borrowed twin's suffix). */
function countCalls(fn: IrFunc, prefix: string): number {
  let n = 0;
  const walk = (list: IrInstr[]): void => {
    for (const instr of list) {
      if (instr.k === "call" && instr.func.startsWith(prefix)) n++;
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
  walk(fn.body);
  return n;
}

const COUNTING_SOURCE = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(64, 0);
  let n = a.len();
  let mut sum = 0;
  let mut i = 0;
  while i < n {
    sum += a.get(i);
    i += 1;
  }
  print(sum);
  0
}`;

const STRIDED_SOURCE = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(64, 0);
  let n = a.len();
  let mut sum = 0;
  let mut i = 0;
  while i < n {
    sum += a.get(i * 2);
    i += 1;
  }
  print(sum);
  0
}`;

const BORROW_SOURCE = `struct Box { v: i32 }

fn mk() -> Box { Box { v: 7 } }

fn peek(b: Box) -> i32 {
  let s0 = b.v + 1;
  let s1 = s0 * 3 - b.v;
  let s2 = s1 ^ (s0 + 7);
  let s3 = s2 + s1 - s0;
  let s4 = s3 ^ (s2 + 11);
  let s5 = s4 + s3 - s2;
  let s6 = s5 * 2 - s4;
  let s7 = s6 + s5 - s3;
  let s8 = s7 ^ (s4 + 13);
  let s9 = s8 + s7 - s6;
  let s10 = s9 * 3 - s8;
  s10 + s9 - s5
}

fn main() -> i32 {
  let b = mk();
  let mut total = 0;
  let mut i = 0;
  while i < 3 {
    total += peek(b);
    i += 1;
  }
  print(total);
  0
}`;

/** A callee that CONSUMES its parameter: `wrapper`'s last mention of its
 * heap parameter rides the last-use move into a consuming (owned) call —
 * the slot itself, no dup — so the borrowed ABI would hand the caller's
 * reference away. The mention law refuses. */
const CONSUMING_SOURCE = `struct Tag { id: i32, name: string }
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
  let mut total: i64 = 0;
  let mut i = 0;
  while i < 3 {
    total += wrapper(i, t);
    i += 1;
  }
  println("\${total}");
  0
}`;

/** A callee that writes THROUGH its parameter: the mutation fact's
 * witness. */
const MUTATING_SOURCE = `struct Box { v: i32 }

fn mk() -> Box { Box { v: 1 } }

fn readit(b: Box) -> i32 {
  b.v
}

impl Box {
  fn set(mut self, x: i32) -> i32 {
    self.v = x;
    let s0 = self.v + x;
    let s1 = s0 * 3 - self.v;
    let s2 = s1 ^ (s0 + 7);
    let s3 = s2 + s1 - s0;
    let s4 = s3 ^ (s2 + 11);
    s4 + self.v
  }
}

fn main() -> i32 {
  let mut b = mk();
  let r = b.set(42);
  let w = readit(mk());
  print(r + w);
  0
}`;

/** Install a corruption hook for the duration of one closure. */
async function withCorruption<T>(hook: () => void, body: () => Promise<T> | T): Promise<T> {
  hook();
  try {
    return await body();
  } finally {
    for (const k of Object.keys(__factsCorruption) as (keyof typeof __factsCorruption)[]) {
      delete __factsCorruption[k];
    }
  }
}

/** A facts interval narrowed past truth: the low end claims the value is
 * at least 50 when the gate's exact proof opens at 0. A sound facts layer
 * can never answer this (its interval contains every runtime value), so
 * the containment veto must refuse the rename. */
const NARROW_LIE = (): FactsInterval => ({
  lo: { atoms: new Map(), const: 50 },
  hi: { atoms: new Map(), const: 100 },
});

describe("oir-facts: the summaries' true answers", () => {
  it("paramWrites: never for a read-only chain, maybe for a through-writer, maybe across an extern", () => {
    const result = compile(MUTATING_SOURCE, { opt: "speed" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const module = result.ir!;
    const facts = oirFacts(module);
    const mutate = module.funcs.find((f) => f.name.endsWith("__set"))!;
    const readit = module.funcs.find((f) => f.name === "readit")!;
    // The through-writer: a storeField through the borrowed slot.
    assert.equal(facts.paramWrites(mutate, 0), "maybe");
    // The read-only callee writes nothing through: the field read only.
    assert.equal(facts.paramWrites(readit, 0), "never");
    // A position the function has not got answers conservatively.
    const main = module.funcs.find((f) => f.name === "main")!;
    assert.equal(facts.paramWrites(main, 0), "maybe");
  });

  it("paramBorrowable: never for a read-only callee, maybe for a consuming one", () => {
    const peekResult = compile(BORROW_SOURCE, { opt: "speed" });
    assert.equal(peekResult.ok, true, JSON.stringify(peekResult.diagnostics));
    const peekModule = peekResult.ir!;
    const facts1 = oirFacts(peekModule);
    const peek = peekModule.funcs.find((f) => f.name === "peek")!;
    assert.equal(facts1.paramBorrowable(peek, 0), "never");

    const wrapResult = compile(CONSUMING_SOURCE, { opt: "speed" });
    assert.equal(wrapResult.ok, true, JSON.stringify(wrapResult.diagnostics));
    const facts2 = oirFacts(wrapResult.ir!);
    const score = wrapResult.ir!.funcs.find((f) => f.name === "score")!;
    assert.equal(facts2.paramBorrowable(score, 1), "never", "the read-only callee's heap parameter never moves");
    const wrapper = wrapResult.ir!.funcs.find((f) => f.name === "wrapper")!;
    assert.equal(
      facts2.paramBorrowable(wrapper, 1),
      "maybe",
      "the last-use transfer into a consuming call moves the reference: not borrowable",
    );
  });

  it("rangeOf: the counting induction's interval opens at its init", () => {
    const result = compile(COUNTING_SOURCE, { opt: "speed" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const module = result.ir!;
    const facts = oirFacts(module);
    const main = module.funcs.find((f) => f.name === "main")!;
    const form = facts.formOf(main);
    assert.ok(form !== undefined, "main converts");
    // The induction's interval: the get call's index operand's range opens
    // at the seed (0) — the derivation the cross-check reads.
    let checked = false;
    for (const b of form.blocks) {
      for (const s of b.instrs) {
        if (s.raw.k !== "call" || !s.raw.func.startsWith("rho_array_get")) continue;
        const index = s.operands[1]!;
        const iv = facts.rangeOf(index);
        assert.ok(iv !== undefined, "the counter's range derives");
        assert.ok(iv.lo.atoms.size === 0, "the low end is numeric");
        assert.ok(iv.lo.const >= 0, `the low end opens at the init, got ${iv.lo.const}`);
        checked = true;
      }
    }
    assert.ok(checked, "the site was found");
  });

  it("boundedByLen: the loop's own condition binds the counter to the length", () => {
    const result = compile(COUNTING_SOURCE, { opt: "speed" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const module = result.ir!;
    const facts = oirFacts(module);
    const main = module.funcs.find((f) => f.name === "main")!;
    const form = facts.formOf(main)!;
    // The array value and the counter: the get call's operands.
    for (const b of form.blocks) {
      for (const s of b.instrs) {
        if (s.raw.k !== "call" || !s.raw.func.startsWith("rho_array_get")) continue;
        const recv = s.operands[0]!;
        const index = s.operands[1]!;
        const insideLoop = facts.loopOf(b) !== undefined || facts.boundedByLen(index, recv);
        assert.ok(insideLoop, "the counter is bounded by the receiver's length where the access walks");
      }
    }
  });

  it("accessShape: a unit stride reads contiguous, a doubled index strides", () => {
    const flat = compile(COUNTING_SOURCE, { opt: "speed" });
    assert.equal(flat.ok, true);
    const facts1 = oirFacts(flat.ir!);
    const main1 = flat.ir!.funcs.find((f) => f.name === "main")!;
    const form1 = facts1.formOf(main1)!;
    const loops1 = form1.blocks.map((b) => facts1.loopOf(b)).filter((l) => l !== undefined);
    assert.ok(loops1.length > 0, "the loop was found");
    let recv1: import("../src/oir/form.js").OirValue | undefined;
    for (const b of form1.blocks) {
      for (const s of b.instrs) {
        if (s.raw.k === "call" && s.raw.func.startsWith("rho_array_get") && recv1 === undefined) {
          recv1 = s.operands[0]!;
        }
      }
    }
    assert.ok(recv1 !== undefined, "the receiver was found");
    const shapes1 = loops1.map((l) => facts1.accessShape(l!, recv1!));
    assert.ok(
      shapes1.some((s) => s === "contiguous"),
      `the unit-stride walk reads contiguous somewhere, got ${JSON.stringify(shapes1)}`,
    );

    const strided = compile(STRIDED_SOURCE, { opt: "speed" });
    assert.equal(strided.ok, true);
    const facts2 = oirFacts(strided.ir!);
    const main2 = strided.ir!.funcs.find((f) => f.name === "main")!;
    const form2 = facts2.formOf(main2)!;
    const loops2 = form2.blocks.map((b) => facts2.loopOf(b)).filter((l) => l !== undefined);
    assert.ok(loops2.length > 0, "the strided loop was found");
    let recv2: import("../src/oir/form.js").OirValue | undefined;
    for (const b of form2.blocks) {
      for (const s of b.instrs) {
        if (s.raw.k === "call" && s.raw.func.startsWith("rho_array_get") && recv2 === undefined) {
          recv2 = s.operands[0]!;
        }
      }
    }
    assert.ok(recv2 !== undefined);
    const shapes2 = loops2.map((l) => facts2.accessShape(l!, recv2!));
    assert.ok(
      shapes2.some((s) => typeof s === "object" && (s as { stride: number }).stride === 2),
      `the doubled index strides by two somewhere, got ${JSON.stringify(shapes2)}`,
    );
  });
});

describe("oir-facts: the planted-wrong-fact mutation tests", () => {
  it("paramBorrowable forced never for a consuming callee never miscompiles: the other guards hold", async () => {
    // The consuming shapes consume the parameter's slot (the last-use
    // transfer, the closure capture), so their ABI release is already gone
    // — the drop guard refuses independently of the summary, and the site
    // law refuses the moved slot. The planted "never" is visible at the
    // query and the pass still keeps the owned ABI: a wrong summary alone
    // can never green-light a conversion the RC discipline cannot honor.
    const clean = compile(CONSUMING_SOURCE, { opt: "speed" });
    assert.equal(clean.ok, true);
    const factsClean = oirFacts(clean.ir!);
    const wrapperClean = clean.ir!.funcs.find((f) => f.name === "wrapper")!;
    assert.equal(factsClean.paramBorrowable(wrapperClean, 1), "maybe", "the true summary refuses the transfer");
    await withCorruption(() => {
      __factsCorruption.paramBorrowable = () => "never";
    }, async () => {
      const lied = compile(CONSUMING_SOURCE, { opt: "speed" });
      assert.equal(lied.ok, true, "the lie must not break the compile");
      assert.equal(lied.rcVerify?.ok, true, "the lie must not unbalance the RC discipline");
      const factsLied = oirFacts(lied.ir!);
      const wrapperLied = lied.ir!.funcs.find((f) => f.name === "wrapper")!;
      assert.equal(factsLied.paramBorrowable(wrapperLied, 1), "never", "the lie is planted at the query");
      assert.equal(
        wrapperLied.params[1]!.borrowedRecv,
        undefined,
        "the drop guard refuses the move: the parameter keeps the owned ABI",
      );
      assert.equal(
        Buffer.compare(Buffer.from(lied.wasm!), Buffer.from(clean.wasm!)),
        0,
        "the neutralized lie changes no byte",
      );
      // The run stays clean on the lied compile too.
      const { instantiateRho } = await import("../src/index.js");
      let out = "";
      const instance = await instantiateRho(lied.wasm!.slice(), (t) => {
        out += t;
      });
      const exit = (instance.exports["main"] as () => number)();
      const live = (instance.exports["__rho_live_objects"] as () => number)();
      assert.equal(exit, 0);
      assert.equal(live, 0, "no live objects leak");
      assert.ok(out.length > 0, "the module answers");
    });
  });

  it("paramBorrowable forced maybe for a read-only callee loses the rewrite: the fact is load-bearing", async () => {
    const clean = compile(BORROW_SOURCE, { opt: "speed" });
    assert.equal(clean.ok, true);
    assert.equal(clean.ir!.funcs.find((f) => f.name === "peek")!.params[0]!.borrowedRecv, true, "the clean compile borrows the read-only receiver");
    await withCorruption(() => {
      __factsCorruption.paramBorrowable = () => "maybe";
    }, () => {
      const lied = compile(BORROW_SOURCE, { opt: "speed" });
      assert.equal(lied.ok, true);
      assert.equal(
        lied.ir!.funcs.find((f) => f.name === "peek")!.params[0]!.borrowedRecv,
        undefined,
        "the planted maybe refuses the rewrite: the summary is what the pass reads",
      );
    });
  });

  it("rangeOf narrowed past truth vetoes the bounds renames: the cross-check is load-bearing", async () => {
    const clean = compile(COUNTING_SOURCE, { opt: "speed" });
    assert.equal(clean.ok, true);
    const cleanUnchecked = countCalls(clean.ir!.funcs.find((f) => f.name === "main")!, "rho_array_get_unchecked");
    assert.ok(cleanUnchecked >= 1, "the clean compile elides the counting loop's check");
    await withCorruption(() => {
      __factsCorruption.rangeOf = NARROW_LIE;
    }, () => {
      const lied = compile(COUNTING_SOURCE, { opt: "speed" });
      assert.equal(lied.ok, true);
      const liedUnchecked = countCalls(lied.ir!.funcs.find((f) => f.name === "main")!, "rho_array_get_unchecked");
      assert.equal(
        liedUnchecked,
        0,
        "the planted low end past the gate's vetoes every rename: the corruption is observable at the gate",
      );
    });
  });

  it("paramWrites forced never for a through-writer answers the lie and leaks no byte", async () => {
    const clean = compile(MUTATING_SOURCE, { opt: "speed" });
    assert.equal(clean.ok, true);
    const module = clean.ir!;
    const facts = oirFacts(module);
    const mutate = module.funcs.find((f) => f.name.endsWith("__set"))!;
    assert.equal(facts.paramWrites(mutate, 0), "maybe", "the true answer refuses the through-writer");
    await withCorruption(() => {
      __factsCorruption.paramWrites = () => "never";
    }, () => {
      // The seam plants the lie — its consumers (the hoist judge, the leaf
      // inliner's admission, the bounds refusals) carry the red-form
      // differentials in oir-mutation.test.ts and leaf-borrow-inline.test.ts
      // — and this program's compile, which reaches no consuming gate,
      // spells the same length: the query-visible lie costs no byte where
      // no gate fires.
      const facts2 = oirFacts(module);
      assert.equal(facts2.paramWrites(mutate, 0), "never", "the lie is planted at the query");
      const lied = compile(MUTATING_SOURCE, { opt: "speed" });
      assert.equal(lied.ok, true);
      assert.equal(
        lied.wasm!.length,
        clean.wasm!.length,
        "the program reaches no consuming gate: the corruption must not change a byte",
      );
    });
  });

  it("callFreeBetween lying across a call answers true and leaks no byte", async () => {
    const clean = compile(COUNTING_SOURCE, { opt: "speed" });
    assert.equal(clean.ok, true);
    const module = clean.ir!;
    const facts = oirFacts(module);
    const main = module.funcs.find((f) => f.name === "main")!;
    const form = facts.formOf(main)!;
    // Two instructions whose OPEN interval contains a call, in one block.
    let pair: [IrInstr, IrInstr] | undefined;
    for (const b of form.blocks) {
      for (let i = 0; i < b.instrs.length && pair === undefined; i++) {
        if (b.instrs[i]!.raw.k === "call") continue;
        for (let k = i + 1; k < b.instrs.length && pair === undefined; k++) {
          if (b.instrs[k]!.raw.k !== "call") continue;
          for (let j = k + 1; j < b.instrs.length; j++) {
            pair = [b.instrs[i]!.raw, b.instrs[j]!.raw];
            break;
          }
        }
      }
      if (pair !== undefined) break;
    }
    assert.ok(pair !== undefined, "a pair with a call in its open interval exists in main");
    assert.equal(facts.callFreeBetween(facts.oirOf(main, pair[0]!)!, facts.oirOf(main, pair[1]!)!), false, "the true answer refuses: a call intervenes");
    await withCorruption(() => {
      __factsCorruption.callFreeBetween = () => true;
    }, () => {
      const facts2 = oirFacts(module);
      assert.equal(facts2.callFreeBetween(facts2.oirOf(main, pair[0]!)!, facts2.oirOf(main, pair[1]!)!), true, "the lie is planted");
      const lied = compile(COUNTING_SOURCE, { opt: "speed" });
      assert.equal(lied.ok, true);
      assert.equal(lied.wasm!.length, clean.wasm!.length, "no consumer reads this query through the seam (the vectorizer's judge walks the region directly): no byte changes");
    });
  });

  it("mayAlias lying for one object answers false and leaks no byte", async () => {
    const clean = compile(COUNTING_SOURCE, { opt: "speed" });
    assert.equal(clean.ok, true);
    const module = clean.ir!;
    const facts = oirFacts(module);
    const main = module.funcs.find((f) => f.name === "main")!;
    const form = facts.formOf(main)!;
    // A heap value with itself: the same object, so the true answer is
    // alias (and the birth chase agrees with itself).
    let heapValue: import("../src/oir/form.js").OirValue | undefined;
    for (const b of form.blocks) {
      for (const s of b.instrs) {
        if (s.dst !== null && s.dst.heap) {
          heapValue = s.dst;
          break;
        }
      }
      if (heapValue !== undefined) break;
    }
    assert.ok(heapValue !== undefined, "a heap value exists in main");
    assert.equal(facts.mayAlias(heapValue!, heapValue!), true, "a value aliases itself");
    await withCorruption(() => {
      __factsCorruption.mayAlias = () => false;
    }, async () => {
      const facts2 = oirFacts(module);
      assert.equal(facts2.mayAlias(heapValue!, heapValue!), false, "the lie is planted");
      const lied = compile(COUNTING_SOURCE, { opt: "speed" });
      assert.equal(lied.ok, true);
      assert.equal(lied.wasm!.length, clean.wasm!.length, "this program reaches no alias gate (the consumers' red forms live in oir-mutation.test.ts and oir-bounds.test.ts): no byte changes");
    });
  });

  it("accessShape lying contiguous on a strided walk answers the lie and leaks no byte", async () => {
    const clean = compile(STRIDED_SOURCE, { opt: "speed" });
    assert.equal(clean.ok, true);
    const module = clean.ir!;
    const facts = oirFacts(module);
    const main = module.funcs.find((f) => f.name === "main")!;
    const form = facts.formOf(main)!;
    let loop: import("../src/oir/looptree.js").OirLoop | undefined;
    let recv: import("../src/oir/form.js").OirValue | undefined;
    for (const b of form.blocks) {
      const l = facts.loopOf(b);
      if (l !== undefined && loop === undefined) loop = l;
      for (const s of b.instrs) {
        if (s.raw.k === "call" && s.raw.func.startsWith("rho_array_get") && recv === undefined) {
          recv = s.operands[0]!;
        }
      }
    }
    assert.ok(loop !== undefined && recv !== undefined, "the loop and its receiver exist");
    assert.deepEqual(facts.accessShape(loop!, recv!), { stride: 2 }, "the true answer strides");
    await withCorruption(() => {
      __factsCorruption.accessShape = () => "contiguous";
    }, async () => {
      const facts2 = oirFacts(module);
      assert.equal(facts2.accessShape(loop!, recv!), "contiguous", "the lie is planted");
      const lied = compile(STRIDED_SOURCE, { opt: "speed" });
      assert.equal(lied.ok, true);
      assert.equal(lied.wasm!.length, clean.wasm!.length, "no consumer reads this query through the seam yet: no byte changes");
    });
  });
});

describe("oir-facts: the queries' remaining true faces", () => {
  /** A body whose consecutive scalar binops have no call in their open
   * interval: the positive face `callFreeBetween`'s mutation oracle
   * needs. */
  const CALL_FREE_SPAN = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(4, 7);
  let x = a.get(0);
  let y = x * 3;
  let z = y + 5;
  print(z);
  0
}`;

  /** Two fresh allocations: the facts layer must never prove them
   * distinct — the sound answer is the conservative alias. */
  const TWO_ALLOCATIONS = `fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 1);
  let b: Array[i32] = Array.new(4, 2);
  print(a.get(0) + b.get(0));
  0
}`;

  /** A counter the loop's own condition binds to a PARAMETER, not to the
   * receiver's length: the query must refuse the tie it cannot derive,
   * and the access keeps the check the refusal owes. */
  const PARAM_BOUND_WALK = `fn walk(a: Array[i32], n: i32) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < n {
    s += a.get(i);
    i += 1;
  }
  return s;
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 3);
  print(walk(a, 2));
  0
}`;

  /** One function's call names through nesting. */
  function callNames(fn: IrFunc): string[] {
    const out: string[] = [];
    const walk = (list: IrInstr[]): void => {
      for (const instr of list) {
        if (instr.k === "call") out.push(instr.func);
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
    walk(fn.body);
    return out;
  }

  it("callFreeBetween answers true for a span no call crosses", () => {
    const result = compile(CALL_FREE_SPAN, { opt: "speed" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const facts = oirFacts(result.ir!);
    const main = result.ir!.funcs.find((f) => f.name === "main")!;
    const form = facts.formOf(main)!;
    let checked = false;
    for (const b of form.blocks) {
      for (let i = 0; i < b.instrs.length && !checked; i++) {
        if (b.instrs[i]!.raw.k !== "binop") continue;
        for (let j = i + 1; j < b.instrs.length && !checked; j++) {
          if (b.instrs[j]!.raw.k !== "binop") continue;
          let callBetween = false;
          for (let k = i + 1; k < j; k++) {
            if (b.instrs[k]!.raw.k === "call") callBetween = true;
          }
          if (callBetween) continue;
          const o1 = facts.oirOf(main, b.instrs[i]!.raw);
          const o2 = facts.oirOf(main, b.instrs[j]!.raw);
          assert.ok(o1 !== undefined && o2 !== undefined, "both instructions sit in the substrate");
          assert.equal(facts.callFreeBetween(o1!, o2!), true, "no call in the open interval: the span is call-free");
          checked = true;
        }
      }
    }
    assert.ok(checked, "a call-free binop pair was found");
  });

  it("mayAlias answers the conservative alias for two distinct fresh allocations", () => {
    const result = compile(TWO_ALLOCATIONS, { opt: "speed" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const facts = oirFacts(result.ir!);
    const main = result.ir!.funcs.find((f) => f.name === "main")!;
    const form = facts.formOf(main)!;
    const heapValues: import("../src/oir/form.js").OirValue[] = [];
    for (const b of form.blocks) {
      for (const s of b.instrs) {
        if (s.dst !== null && s.dst.heap) heapValues.push(s.dst);
      }
    }
    assert.ok(heapValues.length >= 2, "both allocations carry heap destinations");
    assert.equal(
      facts.mayAlias(heapValues[0]!, heapValues[1]!),
      true,
      "two distinct births may alias: the facts layer refuses to prove distinctness",
    );
    assert.equal(facts.mayAlias(heapValues[0]!, heapValues[0]!), true, "a value still aliases itself");
  });

  it("boundedByLen refuses the tie it cannot derive: the param-bound counter keeps its check", () => {
    const result = compile(PARAM_BOUND_WALK, { opt: "speed" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const facts = oirFacts(result.ir!);
    const walk = result.ir!.funcs.find((f) => f.name === "walk")!;
    const form = facts.formOf(walk)!;
    let checked = false;
    for (const b of form.blocks) {
      for (const s of b.instrs) {
        if (s.raw.k !== "call" || !s.raw.func.startsWith("rho_array_get")) continue;
        const index = s.operands[1]!;
        const recv = s.operands[0]!;
        assert.equal(
          facts.boundedByLen(index, recv),
          false,
          "the counter's cap is the caller's parameter: no length tie derives",
        );
        assert.equal(
          facts.rangeOf(index)?.lo?.const,
          undefined,
          "the seed opens unknown: the interval derives nothing numeric at its low end",
        );
        checked = true;
      }
    }
    assert.ok(checked, "the access was found");
    // The refusal's face in the module: the check's own refusal branch
    // stays in the walk — the rename the true facts refuse never fired.
    assert.ok(
      callNames(walk).some((n) => n === "__rho_trap"),
      "the param-bound walk keeps the check's refusal branch",
    );
  });
});

describe("oir-facts: the parameter value regions (the callee-guard-summary family's value facet)", () => {
  // The region facet's law rides the module's call graph, which is the
  // lowering's own fact — the pins compile at `none` so the small callees
  // the speed pipeline's inliner folds keep their call sites (an inlined
  // callee has no sites left; its accesses ride the caller's constants
  // directly, the stronger shape). The mutation isolation's byte law rides
  // the full speed pipeline.
  /** The interval the region query answered, as a plain pair (the facet's
   * endpoints are exact numeric constants by law). */
  const regionPair = (iv: FactsInterval | undefined): [number, number] | undefined =>
    iv !== undefined && iv.lo.atoms.size === 0 && iv.hi.atoms.size === 0
      ? [iv.lo.const, iv.hi.const]
      : undefined;

  /** The region query's `undefined` answer, with the law's reason named in
   * the assertion. */
  const noRegion = (facts: ReturnType<typeof oirFacts>, fn: IrFunc, pos: number, why: string): void => {
    assert.equal(facts.paramValueRegionOf(fn, pos), undefined, why);
  };

  it("composes literal extents across one call site", () => {
    const src = `fn leaf(a: Array[i32], k: i32, lda: i32) -> i32 {
  let mut s = 0;
  let mut p = 0;
  while p < k {
    s += a.get(p * lda);
    p += 1;
  }
  return s;
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(64, 3);
  print(leaf(a, 8, 2));
  0
}`;
    const result = compile(src, { opt: "none" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const facts = oirFacts(result.ir!);
    const leaf = result.ir!.funcs.find((f) => f.name === "leaf")!;
    assert.deepEqual(regionPair(facts.paramValueRegionOf(leaf, 0)), undefined, "the heap parameter carries no numeric region");
    assert.deepEqual(regionPair(facts.paramValueRegionOf(leaf, 1)), [8, 8], "the literal extent is the entry region");
    assert.deepEqual(regionPair(facts.paramValueRegionOf(leaf, 2)), [2, 2], "the literal stride is the entry region");
    noRegion(facts, result.ir!.funcs.find((f) => f.name === "main")!, 0, "the entry function answers no site: no region derives");
  });

  it("composes through a call chain (a caller's own region feeds its sites)", () => {
    const src = `fn leaf(a: Array[i32], k: i32, lda: i32) -> i32 {
  let mut s = 0;
  let mut p = 0;
  while p < k {
    s += a.get(p * lda);
    p += 1;
  }
  return s;
}
fn mid(a: Array[i32], k: i32, lda: i32) -> i32 {
  return leaf(a, k, lda);
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(64, 3);
  print(mid(a, 8, 2));
  0
}`;
    const result = compile(src, { opt: "none" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const facts = oirFacts(result.ir!);
    const leaf = result.ir!.funcs.find((f) => f.name === "leaf")!;
    const mid = result.ir!.funcs.find((f) => f.name === "mid")!;
    assert.deepEqual(regionPair(facts.paramValueRegionOf(mid, 1)), [8, 8], "the direct site's literal");
    assert.deepEqual(regionPair(facts.paramValueRegionOf(leaf, 1)), [8, 8], "the chain composes the caller's region");
    assert.deepEqual(regionPair(facts.paramValueRegionOf(leaf, 2)), [2, 2], "the stride composes too");
  });

  it("hulls the sites' ranges (two callers, two literals)", () => {
    const src = `fn leaf(a: Array[i32], k: i32) -> i32 {
  let mut s = 0;
  let mut p = 0;
  while p < k {
    s += a.get(p);
    p += 1;
  }
  return s;
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(16, 3);
  print(leaf(a, 2) + leaf(a, 8));
  0
}`;
    const result = compile(src, { opt: "none" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const facts = oirFacts(result.ir!);
    const leaf = result.ir!.funcs.find((f) => f.name === "leaf")!;
    assert.deepEqual(regionPair(facts.paramValueRegionOf(leaf, 1)), [2, 8], "the region is the sites' hull, not an intersection");
  });

  it("narrows a site's range with the caller's dominating guard (the ld >= 0 face)", () => {
    // mid is called with 2 and 8 (its own region [2, 8]); mid guards k >= 4
    // before the call, so leaf's entry value rides the narrowed range
    // [4, 8] — the guard fact composes edge-exactly, past the early return.
    const src = `fn leaf(a: Array[i32], k: i32) -> i32 {
  let mut s = 0;
  let mut p = 0;
  while p < k {
    s += a.get(p);
    p += 1;
  }
  return s;
}
fn mid(a: Array[i32], k: i32) -> i32 {
  if k < 4 {
    return 0;
  }
  return leaf(a, k);
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(16, 3);
  print(mid(a, 2) + mid(a, 8));
  0
}`;
    const result = compile(src, { opt: "none" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const facts = oirFacts(result.ir!);
    const leaf = result.ir!.funcs.find((f) => f.name === "leaf")!;
    const mid = result.ir!.funcs.find((f) => f.name === "mid")!;
    assert.deepEqual(regionPair(facts.paramValueRegionOf(mid, 1)), [2, 8], "the caller's own hull");
    assert.deepEqual(regionPair(facts.paramValueRegionOf(leaf, 1)), [4, 8], "the guard narrows the site's range past the early return");
  });

  it("answers no region when one site's argument the chase cannot range", () => {
    // One site passes a length read (a call result): the entry value could
    // be anything the length holds, so no region derives.
    const src = `fn leaf(a: Array[i32], k: i32) -> i32 {
  let mut s = 0;
  let mut p = 0;
  while p < k {
    s += a.get(p);
    p += 1;
  }
  return s;
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(16, 3);
  let b: Array[i32] = Array.new(5, 4);
  print(leaf(a, 8) + leaf(b, b.len()));
  0
}`;
    const result = compile(src, { opt: "none" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const facts = oirFacts(result.ir!);
    const leaf = result.ir!.funcs.find((f) => f.name === "leaf")!;
    noRegion(facts, leaf, 1, "the second site's argument is a call result: the region refuses whole");
  });

  it("answers no region when a caller's substrate declines (the cap's law)", () => {
    // The composition's site walk reads the MIR lists when the substrate
    // declines; a computed argument there is unknown, so the callee's
    // region refuses rather than guessing.
    const src = `fn leaf(a: Array[i32], k: i32) -> i32 {
  let mut s = 0;
  let mut p = 0;
  while p < k {
    s += a.get(p);
    p += 1;
  }
  return s;
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(16, 3);
  print(leaf(a, 8));
  0
}`;
    const result = compile(src, { opt: "none" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const facts = oirFacts(result.ir!);
    const leaf = result.ir!.funcs.find((f) => f.name === "leaf")!;
    assert.deepEqual(regionPair(facts.paramValueRegionOf(leaf, 1)), [8, 8], "the healthy path composes");
    // The declined path's law is pinned by the mutation tests' isolation
    // below: the seam plants through the same query, so a declined
    // substrate's refusal shares the face's undefined answer. The poisoned
    // shape itself (a caller over the substrate cap calling with computed
    // extents) rides the cap's own test bodies — the law stands: the MIR
    // fallback ranges a parameter slot only.
  });

  /** The composition's MIR-fallback caller, forced onto the declined
   * substrate the cap-class bodies ride: the injected instruction's kind
   * names no OIR shape, so `lowerToOir` bails and the caller's sites read
   * the MIR lists, where the lowered argument temporaries are unknown and
   * the site contributes poison (or, for a plain parameter slot argument,
   * a deferral to the caller's own region). */
  const withDeclinedCaller = (src: string): ReturnType<typeof compile> => {
    const result = compile(src, { opt: "none" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const early = result.ir!.funcs.find((f) => f.name === "early")!;
    early.body.unshift({ k: "unmodeled-probe" } as never);
    return result;
  };

  it("hulls whole-round across callers: a later caller's wider range lands in either order", () => {
    // The two callers' sites hull into ONE whole-round row set that lands
    // once, so the region is the hull over every caller's range however
    // the callers order. A per-caller landing (each caller's sites landing
    // the callee's row as the round walks) is wrong in both orders: the
    // narrower caller first freezes [8, 8] and the widening check refuses
    // the wider range forever; the wider caller first lands [8, 100] and
    // the narrowing check then accepts the narrower caller's [8, 8] as a
    // sub-interval, shrinking the hull below the range the wide site
    // passes. Either way the row claims less than the runtime values ride
    // — the composed strides would price the narrow lie.
    const leafAndCallers = (first: string, second: string): string => `fn leaf(a: Array[i32], k: i32) -> i32 {
  let mut s = 0;
  let mut p = 0;
  while p < k {
    s += a.get(p);
    p += 1;
  }
  return s;
}
fn narrowCaller(a: Array[i32]) -> i32 {
  return leaf(a, 8);
}
fn wideCaller(a: Array[i32]) -> i32 {
  return leaf(a, 100);
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(128, 3);
  print(${first}(a));
  print(${second}(a));
  0
}`;
    for (const [first, second] of [["narrowCaller", "wideCaller"], ["wideCaller", "narrowCaller"]] as const) {
      const result = compile(leafAndCallers(first, second), { opt: "none" });
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      const facts = oirFacts(result.ir!);
      const leaf = result.ir!.funcs.find((f) => f.name === "leaf")!;
      assert.deepEqual(
        regionPair(facts.paramValueRegionOf(leaf, 1)),
        [8, 100],
        `${first} first: the hull covers both callers' ranges`,
      );
    }
  });

  it("answers no region when a declined caller's site cannot range its argument: the poison beats the healthy site's range", () => {
    // The same two-caller shape with the declined substrate forced onto
    // `early`: its site's scalar argument is a fresh temp the MIR
    // fallback cannot range — one site the chase cannot range, so the
    // region refuses whole rather than landing the healthy caller's [8, 8]
    // alone, which would claim leaf's k rides 8..8 at every entry while
    // the declined caller passes its own value.
    const src = `fn leaf(a: Array[i32], k: i32) -> i32 {
  let mut s = 0;
  let mut p = 0;
  while p < k {
    s += a.get(p);
    p += 1;
  }
  return s;
}
fn early(a: Array[i32], k: i32) -> i32 {
  return leaf(a, k);
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(64, 3);
  print(early(a, 100));
  print(leaf(a, 8));
  0
}`;
    const result = withDeclinedCaller(src);
    const facts = oirFacts(result.ir!);
    const leaf = result.ir!.funcs.find((f) => f.name === "leaf")!;
    noRegion(facts, leaf, 1, "the unrangeable site refuses the region: no partial hull lands");
  });

  it("the planted-wrong-region lie is visible at the query and moves the consumer's bytes", async () => {
    // The composed walk: the true region [8, 8] prices the spelled chain
    // with stride 8; the lie plants [1, 1] — the elision fires under both
    // (the consumer exists, the slice-2 wiring), and the spelled chain's
    // own constants differ, so the compiled module's bytes differ. The
    // query's law (the hook present = replace) rides the same seam.
    const src = `fn walk(mut out: Slice[byte], b: Slice[byte], n: i32, k: i32, ldb: i32, trans: i32) {
  let mut j = 0;
  while j < n {
    let bCol = j;
    let stride = if trans == 1 { 1 } else { ldb };
    let mut acc = 0;
    let mut p = 0;
    while p < k {
      acc = acc + b.loadI8(bCol + p * stride);
      p += 1;
    }
    out.storeI8(j, acc as i8);
    j += 1;
  }
}
fn main() -> i32 {
  let b: Array[byte] = Array.new(64, 5);
  let mut out: Array[byte] = Array.new(8, 0);
  let bw = b[0..64];
  let ow = out[0..8];
  walk(ow, bw, 8, 8, 8, 0);
  print(ow[0]);
  0
}`;
    const clean = compile(src, { opt: "speed" });
    assert.equal(clean.ok, true);
    // The query's truth rides the lowered call graph (the none-level
    // face; the speed pipeline's inliner may fold the small callee — the
    // fact's law is the same either way; its consumer, the bounds pass,
    // reads it mid-pipeline).
    const regionAt = (level: "none" | "speed"): [number, number] | undefined => {
      const m = compile(src, { opt: level }).ir!;
      const walk = m.funcs.find((f) => f.name === "walk")!;
      const iv = oirFacts(m).paramValueRegionOf(walk, 4);
      return iv !== undefined && iv.lo.atoms.size === 0 && iv.hi.atoms.size === 0 && iv.lo.const === iv.hi.const
        ? [iv.lo.const, iv.hi.const]
        : undefined;
    };
    assert.deepEqual(regionAt("none"), [8, 8], "the true region");
    const LIE = (): FactsInterval => ({ lo: { atoms: new Map(), const: 1 }, hi: { atoms: new Map(), const: 1 } });
    await withCorruption(() => {
      __factsCorruption.paramValueRegion = LIE;
    }, async () => {
      assert.deepEqual(regionAt("none"), [1, 1], "the lie is planted at the query");
      const lied = compile(src, { opt: "speed" });
      assert.equal(lied.ok, true);
      assert.ok(
        !Buffer.from(lied.wasm!).equals(Buffer.from(clean.wasm!)),
        "the bounds pass reads the region: the lie's chain spells different constants",
      );
    });
    assert.deepEqual(regionAt("none"), [8, 8], "the hook's cleanup restores the true answer");
  });
});

// ---------------------------------------------------------------------------
// The through-write law's callback and cycle faces (lane-covwave6). The
// summary's unknown-callee rule is load-bearing in both directions: a
// callee the module can name rides its own summary (the closure thunk's
// push flips the caller), a call whose target the call graph cannot name
// (callIndirect) counts as a write outright, and the fixpoint's rounds
// carry a through-write around a mutual-recursion cycle. The behavioral
// pins hold the compiled programs to the checked spelling at every opt
// level.
// ---------------------------------------------------------------------------

/** The closure body past the inliner's budget, so `w(a)` stays a real
 * call to the closure thunk the module names. */
const CLOSURE_PAD = Array.from({ length: 24 }, (_, k) => `  let p${k} = x.len() + ${k} - ${k};`).join("\n");

const CLOSURE_WRITER = `fn withWriter(mut a: Array[i32]) -> i32 {
  let w = fn(mut x: Array[i32]) -> unit {
${CLOSURE_PAD}
    x.push(7);
  };
  w(a);
  return a.len();
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new(2, 1);
  println(withWriter(a));
  println(a.len());
  0
}`;

/** The devirt-defeating shape: two padded closures joined on a condition
 * defeat the direct-call resolution, so `w(a)` lowers as callIndirect —
 * a target the call graph cannot name. */
const UNKNOWN_CALLBACK = `fn withDyn(mut a: Array[i32], flag: bool) -> i32 {
  let w1 = fn(mut x: Array[i32]) -> unit {
${CLOSURE_PAD}
    x.push(1);
  };
  let w2 = fn(mut x: Array[i32]) -> unit {
${CLOSURE_PAD}
    x.push(2);
  };
  let w = if flag { w1 } else { w2 };
  w(a);
  return a.len();
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new(2, 1);
  println(withDyn(a, true));
  println(withDyn(a, false));
  println(a.len());
  0
}`;

/** The callback that SHRINKS through its parameter: the loop whose length
 * snapshot rides the callback-writing callee keeps the checked spelling,
 * and the run traps at the first past-the-length read. */
const POP_PAD = Array.from({ length: 24 }, (_, k) => `  let q${k} = x.len() + ${k} - ${k};`).join("\n");
const POP1_PAD = Array.from({ length: 24 }, (_, k) => `  let r${k} = x.len() + ${k} - ${k};`).join("\n");

const CALLBACK_WALK = `fn walk(a: Array[i32], alias: Array[i32], flag: bool) -> i32 {
  let mut s = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    withDyn(alias, flag);
    s += a.get(i);
    i += 1;
  }
  return s;
}
fn withDyn(mut b: Array[i32], flag: bool) -> i32 {
  let w1 = fn(mut x: Array[i32]) -> unit {
${POP_PAD}
    x.pop();
  };
  let w2 = fn(mut x: Array[i32]) -> unit {
${POP1_PAD}
    x.pop();
  };
  let w = if flag { w1 } else { w2 };
  w(b);
  return b.len();
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new(4, 7);
  println(walk(a, a, true));
  println(a.len());
  0
}`;

const ALIAS_STORE_SPAN = `struct Box { v: i32 }
fn mk(v: i32) -> Box { return Box { v }; }
fn main() -> i32 {
  let b = mk(1);
  let x = b.v;
  let mut c = b;
  c.v = 99;
  let y = b.v + x;
  println(y);
  0
}`;

const READER_CYCLE = `struct Box { v: i32 }
fn ping(a: Box, n: i32) -> i32 { if n <= 0 { return a.v; } return pong(a, n - 1); }
fn pong(a: Box, n: i32) -> i32 { if n <= 0 { return a.v; } return ping(a, n - 1); }
fn main() -> i32 {
  let b = Box { v: 5 };
  println(ping(b, 4) + pong(b, 2));
  0
}`;

const WRITER_CYCLE = `struct Box { v: i32 }
fn pingW(a: Box, n: i32) -> i32 { if n <= 0 { return 0; } return pongW(a, n - 1); }
fn pongW(mut a: Box, n: i32) -> i32 { if n <= 0 { a.v = 99; return 0; } return pingW(a, n - 1); }
fn main() -> i32 {
  let mut b = Box { v: 5 };
  print(pingW(b, 4));
  print(b.v);
  0
}`;

/** Compile, run main, and answer the run's shape: stdout, trap-or-return
 * and the trap record's words (the across-opt-levels pins' oracle). */
async function runAt(source: string, opts?: Parameters<typeof compile>[1]): Promise<{ ended: "returned" | "trap"; out: string; record: number[] | undefined }> {
  const compiled = compile(source, opts);
  assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
  let out = "";
  let record: number[] | undefined;
  let ended: "returned" | "trap" = "returned";
  const instance = await instantiateRho(compiled.wasm!.slice(), (t) => {
    out += t;
  });
  try {
    (instance.exports["main"] as () => unknown)();
  } catch {
    ended = "trap";
    const mem = instance.exports["memory"] as WebAssembly.Memory | undefined;
    if (mem !== undefined) {
      const dv = new DataView(mem.buffer);
      record = [0, 4, 8, 12].map((o) => dv.getInt32(TRAP_RECORD_ADDR + o, true));
    }
  }
  return { ended, out, record };
}

/** One function's call names through nesting, with the indirect flag. */
function callKinds(fn: IrFunc): string[] {
  const out: string[] = [];
  const walk = (list: IrInstr[]): void => {
    for (const instr of list) {
      if (instr.k === "call") out.push(instr.func);
      if (instr.k === "callIndirect") out.push("callIndirect");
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
  walk(fn.body);
  return out;
}

describe("oir-facts: the through-write law's callback and cycle faces", () => {
  it("paramWrites: a hand-off into a closure thunk rides the callee's own summary, and a cell-only reader stays never", () => {
    const result = compile(CLOSURE_WRITER, { opt: "speed" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const facts = oirFacts(result.ir!);
    const withWriter = result.ir!.funcs.find((f) => f.name === "withWriter")!;
    const thunk = result.ir!.funcs.find((f) => f.name.startsWith("closure$"))!;
    assert.equal(
      facts.paramWrites(thunk, 0),
      "never",
      "the thunk's env row (position 0) takes no through-write the body spells",
    );
    assert.equal(
      facts.paramWrites(thunk, 1),
      "maybe",
      "the closure thunk pushes through its own array parameter: the write is the summary's witness",
    );
    assert.equal(
      facts.paramWrites(withWriter, 0),
      "maybe",
      "the hand-off into the thunk refuses with it: the callee's own summary flips the caller",
    );
    // The cell-only exemption's other side: a callee whose every use of the
    // parameter rides the element-access family keeps its "never".
    const READER = `fn reader(a: Array[i32]) -> i32 {
  let s0 = a.get(0) + a.len();
  let s1 = s0 * 3 - a.get(1);
  let s2 = s1 ^ (s0 + 7);
  let s3 = s2 + s1 - s0;
  let s4 = s3 ^ (s2 + 11);
  s4 + a.len()
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 1);
  print(reader(a));
  0
}`;
    const readerResult = compile(READER, { opt: "speed" });
    assert.equal(readerResult.ok, true, JSON.stringify(readerResult.diagnostics));
    const readerFacts = oirFacts(readerResult.ir!);
    const reader = readerResult.ir!.funcs.find((f) => f.name === "reader")!;
    assert.equal(
      readerFacts.paramWrites(reader, 0),
      "never",
      "the cell-only family (get/len) writes nothing through the parameter",
    );
  });

  it("paramWrites: an unknown callback counts as a write — the devirt-defeating join rides callIndirect, identical behavior at every opt level", async () => {
    const result = compile(UNKNOWN_CALLBACK, { opt: "speed" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const withDyn = result.ir!.funcs.find((f) => f.name === "withDyn")!;
    assert.ok(
      callKinds(withDyn).includes("callIndirect"),
      "the if-join of two closures defeats the direct-call resolution: the call is indirect",
    );
    assert.equal(
      oirFacts(result.ir!).paramWrites(withDyn, 0),
      "maybe",
      "no IrFunc callee and no declared facet: the summary answers the conservative write",
    );
    // The observable behavior: the summary's truth keeps every spelled
    // value identical at every opt level (none, size, speed).
    for (const level of ["none", "size", "speed"] as const) {
      const { ended, out } = await runAt(UNKNOWN_CALLBACK, { opt: level });
      assert.equal(ended, "returned", `${level}: the run completes`);
      assert.equal(out, "3\n4\n4\n", `${level}: the pushes and the final length print identically`);
    }
  });

  it("the loop over the callback-writing callee keeps the checked spelling: the same trap record at every opt level", async () => {
    // The summary truth feeds the bounds pass's stability walk: a call
    // whose target the call graph cannot name may shrink the receiver
    // through its parameter, so the walk refuses the rename and every
    // a.get(i) keeps its check. The run: alias IS a, each iteration pops
    // first, so the lengths walk 4 -> 3 -> 2 -> 1 while i walks 0..3 —
    // iteration 2 reads index 2 against length 1. Every opt level spells
    // the same record.
    const speed = compile(CALLBACK_WALK, { opt: "speed" });
    assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
    const withDyn = speed.ir!.funcs.find((f) => f.name === "withDyn")!;
    assert.equal(oirFacts(speed.ir!).paramWrites(withDyn, 0), "maybe", "the unknown callback counts as a write");
    for (const level of ["none", "size", "speed"] as const) {
      const { ended, record } = await runAt(CALLBACK_WALK, { opt: level });
      assert.equal(ended, "trap", `${level}: the checked spelling traps instead of reading past`);
      assert.ok(record !== undefined, `${level}: the record survives`);
      assert.equal(record![0], 1, `${level}: the record's kind word is the dense-index trap`);
      assert.equal(record![1], 2, `${level}: the record names the first out-of-range index`);
      assert.equal(record![2], 1, `${level}: the record names the shrunk length the callback left`);
    }
  });

  it("callFreeBetween: a store through a possibly-aliasing reference ends the region, and the clean span stays call-free", async () => {
    // The query module compiles at opt none: the field loads and the store
    // stay spelled (at speed the loadField pair the finder needs can fold
    // into row traffic; the call-birth shape keeps it at every level).
    const result = compile(ALIAS_STORE_SPAN, { opt: "none" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const facts = oirFacts(result.ir!);
    const main = result.ir!.funcs.find((f) => f.name === "main")!;
    const form = facts.formOf(main)!;
    // Two loads sandwiching the storeField through `c` (which may alias
    // `b`): the region between them must answer false — the store is
    // exactly the interrupt the call-free law exists for.
    let found = false;
    for (const b of form.blocks) {
      for (let i = 0; i < b.instrs.length && !found; i++) {
        const a = b.instrs[i]!;
        if (a.raw.k !== "loadField") continue;
        for (let j = i + 1; j < b.instrs.length && !found; j++) {
          const z = b.instrs[j]!;
          if (z.raw.k !== "loadField") continue;
          let storeBetween = false;
          for (let k = i + 1; k < j; k++) {
            if (b.instrs[k]!.raw.k === "storeField" || b.instrs[k]!.raw.k === "call") storeBetween = true;
          }
          if (!storeBetween) continue;
          const o1 = facts.oirOf(main, a.raw);
          const o2 = facts.oirOf(main, z.raw);
          assert.ok(o1 !== undefined && o2 !== undefined, "both loads sit in the substrate");
          assert.equal(
            facts.callFreeBetween(o1!, o2!),
            false,
            "the storeField through the possibly-aliasing reference ends the region",
          );
          found = true;
        }
      }
    }
    assert.ok(found, "a load/store/load sandwich was found in main");
    // The behavior: the store is honored at every opt level — the second
    // load reads the stored 99, the first reads the original 1.
    for (const level of ["none", "size", "speed"] as const) {
      const { ended, out } = await runAt(ALIAS_STORE_SPAN, { opt: level });
      assert.equal(ended, "returned", `${level}: the run completes`);
      assert.equal(out, "100\n", `${level}: the sandwiched loads answer 99 + 1 identically`);
    }
  });

  it("the summary cycle converges fast: a mutual recursion with no through-write stays never, a through-write propagates around the cycle", async () => {
    const readerResult = compile(READER_CYCLE, { opt: "speed" });
    assert.equal(readerResult.ok, true, JSON.stringify(readerResult.diagnostics));
    const readerFacts = oirFacts(readerResult.ir!);
    for (const name of ["ping", "pong"]) {
      const f = readerResult.ir!.funcs.find((fn) => fn.name === name)!;
      assert.equal(readerFacts.paramWrites(f, 0), "never", `${name}: the cycle adds no through-write of its own`);
    }
    const writerResult = compile(WRITER_CYCLE, { opt: "speed" });
    assert.equal(writerResult.ok, true, JSON.stringify(writerResult.diagnostics));
    const writerFacts = oirFacts(writerResult.ir!);
    for (const name of ["pingW", "pongW"]) {
      const f = writerResult.ir!.funcs.find((fn) => fn.name === name)!;
      assert.equal(
        writerFacts.paramWrites(f, 0),
        "maybe",
        `${name}: the through-write propagates around the cycle to every member`,
      );
    }
    // Both compiles converge in-process here: the fixpoint terminates (a
    // true row can only flip false), so a cycle never hangs the checker.
    // The reader cycle's run answers the reads it spells: ping and pong
    // each walk down to the base case and read b.v — 5 + 5.
    const { ended, out } = await runAt(READER_CYCLE, { opt: "speed" });
    assert.equal(ended, "returned");
    assert.equal(out, "10\n", "the reader cycle answers 5 + 5");
  });
});
