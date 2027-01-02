import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, lowerModule } from "../src/index.js";
import { runPassPipeline, pipelineConfigOf } from "../src/pipeline.js";
import { verifyRcBalance } from "../src/rc.js";
import type { IrFunc, IrInstr, RcVerifyResult } from "../src/index.js";
import { isGuardedInlineEnum, isGuardedSpanRowType } from "../src/types.js";

/**
 * The guarded enum temp's member-fill law's widened faces — every splice
 * shape the landed three-face pin (rc-guarded-fill.test.ts) does not carry,
 * plus the verifier's own refusal faces over the fill sequence.
 *
 * The shapes: the splice through a range-`for` body, the splice nested two
 * levels deep (a value-struct assembly reading its enum piece member-wise
 * off the filled temp — the shape that refused on master with two distinct
 * balance diagnoses, cured by the piece-read laws), a literal splicing two
 * guarded members at once, the re-fill of a temp the previous iteration's
 * allocation consumed member-wise (the borrowed transition: its counts live
 * in the allocation, so no release expects the row), the reused destination
 * whose overwrite pre-release fires on every iteration after the first, the
 * splice of a NON-first payload variant (the fill still keys on member 0 —
 * the tag word — whichever variant's tag lands), and the guarded payload
 * moved into a boxed container and read back out through two matches (the
 * embedded payload's counts dup per read).
 *
 * The refusal faces follow rc-verify.test.ts's crafted-IR law: the mutation
 * plants the exact shape the one-initSlot rule exists to prevent (a second
 * fill with no release between, a fill whose initializing member was
 * stripped), and the pin holds the verifier's exact wording — the diagnosis
 * the honest lowering must never earn.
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

describe("rc: the guarded splice's widened shapes", () => {
  it("the range-for splice face compiles, verifies and runs leak-free", async () => {
    // The range-`for` desugars to the ordinary `while`; the indexed read
    // `ps[i].t` inside its body rides the same unboxed-element lever and
    // spells the same member-wise fill pair. The IR assertion pins the pair
    // to the loop body (the fill is the loop's own per-iteration word).
    const source = `
      enum T {
        Nil,
        Text(string),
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
        ps.push(Pair { name: "b", t: T.Nil });
        let mut acc = 0i64;
        for i in 0..ps.len() {
          let t2: T = ps[i].t;
          acc += describe(t2);
        }
        acc
      }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 2));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify?.diagnostics)}`);
    const main = result.ir!.funcs.find((f) => f.name === "main")!;
    assert.ok(main !== undefined, "the fixture has a main");
    // The fill pair lives inside the desugared while: one tag-word fill
    // (member 0) and one handle fill (member 1) onto the same guarded temp.
    const loopFills = main.body.filter(
      (instr): instr is Extract<IrInstr, { k: "while" }> => instr.k === "while",
    ).flatMap((loop) => loop.body.filter((i) => i.k === "groupSet"));
    const guardedLoopFills = loopFills.filter(
      (instr): instr is Extract<IrInstr, { k: "groupSet" }> =>
        isGuardedInlineEnum(main.locals[instr.dst]!.type),
    );
    assert.ok(
      guardedLoopFills.some((i) => i.member === 0) && guardedLoopFills.some((i) => i.member === 1),
      "the loop body must carry the member-wise fill (tag word, then handle word)",
    );
    assert.equal(
      new Set(guardedLoopFills.map((i) => i.dst)).size,
      1,
      "both member fills land on the same guarded temp",
    );
    await runMain(source, 4);
  });

  it("the nested holders face (two splices deep) compiles, verifies and runs leak-free", async () => {
    // `Outer { inner: Inner { t: ps[i].t } }`: the inner literal's enum
    // piece reads ride the filled temp member-wise into the Inner value
    // group, and the Inner group rides the Outer allocation as a field.
    // Master refused this shape twice over — the verifier double-wrote the
    // heap-typed handle piece (the guarded group read's paired member bump
    // is the piece's single write, not a second one) and the Inner
    // assembly's own piece read off the Inner row carried no count. The
    // IR assertion pins the whole chain: the fill pair, the two member
    // reads off the filled temp, the value-struct assembly.
    const source = `
      enum T {
        Nil,
        Text(string),
      }
      struct Pair {
        name: string,
        t: T,
      }
      value struct Inner {
        t: T,
      }
      struct Outer {
        tag: i32,
        inner: Inner,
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
        ps.push(Pair { name: "b", t: T.Nil });
        let mut os: Array[Outer] = Array.new();
        for i in 0..ps.len() {
          os.push(Outer { tag: i, inner: Inner { t: ps[i].t } });
        }
        let mut acc = 0i64;
        for o in os {
          acc += o.tag as i64 * 100 + describe(o.inner.t);
        }
        acc
      }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 2));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify?.diagnostics)}`);
    const main = result.ir!.funcs.find((f) => f.name === "main")!;
    const instrs = allInstrs(main);
    const fills = guardedGroupSetFills(main);
    assert.ok(fills.some((i) => i.member === 0), "the nested splice fills the tag word");
    const fillTemp = fills.find((i) => i.member === 0)!.dst;
    const pieceReads = instrs.filter(
      (instr): instr is Extract<IrInstr, { k: "groupGet" }> =>
        instr.k === "groupGet" && instr.src === fillTemp,
    );
    assert.ok(
      pieceReads.length >= 2,
      "the value-struct assembly reads the filled temp's words member-wise",
    );
    const assembly = instrs.find(
      (instr): instr is Extract<IrInstr, { k: "groupInit" }> =>
        instr.k === "groupInit" && instr.fields.some((f) => f.src === pieceReads[0]!.dst),
    );
    assert.ok(assembly !== undefined, "the pieces assemble the inner value group");
    await runMain(source, 104);
  });

  it("the double-nest face (value struct in value struct) compiles, verifies and runs leak-free", async () => {
    // `Wrap { inner: Inner { t: ps[i].t } }` with BOTH carriers value
    // structs: the Wrap assembly reads the Inner row's handle piece into a
    // plain heap-typed slot — the piece owns the count of the word it
    // lifts (the dupReg bump), because the Inner row keeps its own and
    // dies at its frame end. Master refused the honest lowering with
    // "consumed before initialization" — the piece never took its write.
    const source = `
      enum T {
        Nil,
        Text(string),
      }
      struct Pair {
        name: string,
        t: T,
      }
      value struct Inner {
        t: T,
      }
      value struct Wrap {
        inner: Inner,
        tag: i32,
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
        let mut acc = 0i64;
        let mut i = 0;
        while i < ps.len() {
          let w = Wrap { tag: i, inner: Inner { t: ps[i].t } };
          acc += describe(w.inner.t) + w.tag as i64;
          i += 1;
        }
        acc
      }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 2));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify?.diagnostics)}`);
    const main = result.ir!.funcs.find((f) => f.name === "main")!;
    const instrs = allInstrs(main);
    // The span-row piece read carries its own count bump: a dupReg rides
    // the groupGet that lifts a heap-typed handle piece off a VALUE row
    // (the reads off the guarded enum temp itself bump under the member
    // form's own law — the dupGuarded pair — so only the row-sourced reads
    // answer this one).
    const rowReads = instrs.filter(
      (instr): instr is Extract<IrInstr, { k: "groupGet" }> =>
        instr.k === "groupGet" && isGuardedSpanRowType(main.locals[instr.src]!.type),
    );
    const heapRowReads = rowReads.filter((i) => main.locals[i.dst]!.heap === true);
    assert.ok(heapRowReads.length >= 1, "the fixture reads a heap-typed piece off a value row");
    for (const read of heapRowReads) {
      const at = instrs.indexOf(read);
      assert.equal(
        instrs[at + 1]!.k,
        "dupReg",
        "the heap piece's read must take its own count (the dupReg bump)",
      );
    }
    await runMain(source, 7);
  });

  it("the multiple guarded members face fills two independent temps in one literal", async () => {
    // `Two { a: ps[j].t, b: ps[j + 1].t }`: each splice is its own fill
    // sequence onto its own guarded temp — the law keys per temp, never
    // per literal, so the second temp's first fill initializes IT, not
    // the first temp's row.
    const source = `
      enum T {
        Nil,
        Text(string),
      }
      struct Pair {
        name: string,
        t: T,
      }
      struct Two {
        a: T,
        b: T,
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
        let mut acc = 0i64;
        let mut j = 0;
        while j + 1 < ps.len() {
          let two = Two { a: ps[j].t, b: ps[j + 1].t };
          acc += describe(two.a) + describe(two.b);
          j += 1;
        }
        acc
      }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 2));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify?.diagnostics)}`);
    const main = result.ir!.funcs.find((f) => f.name === "main")!;
    const tagFills = guardedGroupSetFills(main).filter((i) => i.member === 0);
    assert.ok(
      new Set(tagFills.map((i) => i.dst)).size >= 2,
      "the literal's two guarded members fill two distinct guarded temps",
    );
    await runMain(source, 6);
  });

  it("the borrowed re-fill face releases nothing for a temp the allocation consumed", async () => {
    // The loop splice's temp is consumed MEMBER-WISE by every iteration's
    // Holder allocation — the consumeStoredGroup transition lands it
    // borrowed, its counts living in the allocation — so the next
    // iteration's first fill must NOT insert a release for it (the
    // defensive whole-row drop fires only on owned/maybe rows). The IR
    // assertion pins the absence: no drop of any spelling names the fill
    // temp anywhere in the function.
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
    const main = result.ir!.funcs.find((f) => f.name === "main")!;
    const fills = guardedGroupSetFills(main);
    const fillTemps = new Set(fills.map((i) => i.dst));
    const releases = allInstrs(main).filter(
      (instr) =>
        (instr.k === "drop" || instr.k === "dropGuarded") &&
        fillTemps.has((instr as { local: number }).local),
    );
    assert.deepEqual(releases, [], "a borrowed fill temp's counts live in the allocation: no release names it");
    await runMain(source, 6);
  });

  it("the reused destination face releases the old word before every re-store", async () => {
    // `t = ps[i].t` three times through the loop: the destination local is
    // the reused temp, and its previous word's pre-release (the
    // dropGuarded the assignment law inserts ahead of the copy) rides the
    // body — at runtime it fires on iterations two and three. The IR
    // assertion pins the release directly ahead of the copy store.
    const source = `
      enum T {
        Nil,
        Text(string),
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
        ps.push(Pair { name: "c", t: T.Text("z") });
        let mut t: T = T.Nil;
        let mut acc = 0i64;
        let mut i = 0;
        while i < ps.len() {
          t = ps[i].t;
          acc += describe(t);
          i += 1;
        }
        acc + describe(t)
      }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 2));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify?.diagnostics)}`);
    const main = result.ir!.funcs.find((f) => f.name === "main")!;
    const loop = main.body.find(
      (instr): instr is Extract<IrInstr, { k: "while" }> => instr.k === "while",
    );
    assert.ok(loop !== undefined, "the fixture has the desugared while");
    // The re-assignment is a top-level statement of the loop body: its
    // guarded copy store sits in the body's own list (the match inside the
    // body spells its own guarded carrier copies, a different law). Scan
    // the top level only.
    let saw = false;
    for (let i = 0; i < loop.body.length; i++) {
      const instr = loop.body[i]!;
      if (instr.k === "storeLocal" && instr.guardedCopy === true) {
        saw = true;
        assert.equal(
          loop.body[i - 1]!.k,
          "dropGuarded",
          "the destination's previous word releases directly ahead of the re-store",
        );
      }
    }
    assert.ok(saw, "the loop re-stores the guarded destination");
    await runMain(source, 8);
  });

  it("the non-first payload variant face keys the fill on the tag word regardless", async () => {
    // The three-variant enum splices its THIRD variant's payload (and its
    // second's): the fill law's first member is member 0 — the tag word —
    // whichever variant's tag lands there. A fill keyed on the variant
    // (or on the handle's position) would leave the row uninitialized.
    const source = `
      enum T {
        Unit,
        Num(i32),
        Text(string),
      }
      struct Pair {
        name: string,
        t: T,
      }
      fn describe(t: T) -> i64 {
        match t {
          T.Unit => -1,
          T.Num(n) => n as i64,
          T.Text(s) => s.len() as i64,
        }
      }
      fn main() -> i64 {
        let mut ps: Array[Pair] = Array.new();
        ps.push(Pair { name: "a", t: T.Text("abcd") });
        ps.push(Pair { name: "b", t: T.Num(7) });
        ps.push(Pair { name: "c", t: T.Unit });
        let mut hs: Array[Pair] = Array.new();
        let mut i = 0;
        while i < ps.len() {
          hs.push(Pair { name: ps[i].name, t: ps[i].t });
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
    const main = result.ir!.funcs.find((f) => f.name === "main")!;
    const loopFills = guardedGroupSetFills(main);
    assert.ok(
      loopFills.some((i) => i.member === 0),
      "the fill still keys on member 0 (the tag word) for the non-first variant",
    );
    await runMain(source, 10);
  });

  it("the boxed spill face reads the embedded payload out twice, leak-free", async () => {
    // The spliced guarded enum moved INTO a boxed container (the Option
    // payload — the spill site for embedded-guarded shapes) and read back
    // out through TWO matches: every read dups the embedded payload's
    // count under its own piece, the container releases once. The IR
    // assertion pins the spill: the allocation's payload names the filled
    // temp, and each match's read carries its bump.
    const source = `
      enum T {
        Nil,
        Text(string),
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
        let picked: Option[T] = Some(ps[0].t);
        let mut acc = 0i64;
        match picked {
          Some(t) => { acc += describe(t); },
          None => { acc += -100; },
        }
        match picked {
          Some(t) => { acc += describe(t) * 10; },
          None => { acc += -100; },
        }
        acc += describe(ps[0].t);
        acc
      }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 2));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify?.diagnostics)}`);
    const main = result.ir!.funcs.find((f) => f.name === "main")!;
    const instrs = allInstrs(main);
    const fills = guardedGroupSetFills(main);
    const fillTemps = new Set(fills.map((i) => i.dst));
    const spills = instrs.filter(
      (instr): instr is Extract<IrInstr, { k: "allocEnum" }> =>
        instr.k === "allocEnum" && instr.payloads.some((p) => fillTemps.has(p.src)),
    );
    assert.ok(spills.length >= 1, "the boxed container's allocation spills the filled temp's words");
    // Each match reads the embedded payload out under its own dup'd count
    // (the dupGuarded bump riding the read); a later last-use read may move
    // instead — the two matches answer the borrowed container twice.
    const reads = instrs.filter(
      (instr): instr is Extract<IrInstr, { k: "loadPayload" }> => instr.k === "loadPayload",
    );
    assert.ok(reads.length >= 2, "the fixture reads the embedded payload out twice");
    const duppedReads = reads.filter((read) => instrs[instrs.indexOf(read) + 1]!.k === "dupGuarded");
    assert.ok(
      duppedReads.length >= 2,
      "the borrowed reads dup the embedded payload's count per read",
    );
    await runMain(source, 48);
  });
});

// ---------------------------------------------------------------------------
// The verifier's refusal faces over the fill sequence, crafted per
// rc-verify.test.ts's law: lower a real program, run the real rc-insert,
// then break the IR in the one way the one-initSlot rule exists to prevent.
// No rho source can reach these shapes (the deterministic pass balances by
// construction), so the mutations plant them and the pins hold the exact
// wording the honest lowering must never earn.
// ---------------------------------------------------------------------------

/** Lower + insert RC over `source`, hand `main`'s body to `mutate`, verify. */
function verifyAfterMutation(
  source: string,
  mutate: (body: IrInstr[], fn: IrFunc) => void,
): RcVerifyResult {
  const res = check(source);
  assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  const ir = lowerModule(res);
  runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
    only: ["rc-insert"],
  });
  const fn = ir.funcs.find((f) => f.name === "main")!;
  assert.ok(fn !== undefined, "fixture expected a function named 'main'");
  mutate(fn.body, fn);
  return runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
    only: ["rc-verify"],
  }).rcVerify!;
}

const SPLICE_SOURCE = `
  enum T {
    Nil,
    Text(string),
  }
  struct Pair {
    name: string,
    t: T,
  }
  fn main() -> i32 {
    let mut ps: Array[Pair] = Array.new();
    ps.push(Pair { name: "a", t: T.Text("abcd") });
    let t2: T = ps[0].t;
    return 0;
  }
`;

describe("rc: the verifier refuses a genuinely broken fill sequence", () => {
  it("a second fill with no release between: overwritten while still owned", () => {
    // The exact shape the one-initSlot rule prevents: the fill pair runs
    // twice with no release between — the reused temp's second fill meets
    // a row still owned, the mirrored twin's diagnosis. The landed cure's
    // pre-history rode this wording through every loop splice on master.
    const verify = verifyAfterMutation(SPLICE_SOURCE, (body) => {
      const fillAts: number[] = [];
      for (const [i, instr] of body.entries()) {
        if (instr.k === "groupSet" && (instr.member === 0 || instr.member === 1)) fillAts.push(i);
      }
      assert.ok(fillAts.length >= 2, "fixture expected the member-wise fill pair");
      const last = fillAts[fillAts.length - 1]!;
      const pair = fillAts.slice(0, 2).map((at) => structuredClone(body[at]!));
      body.splice(last + 1, 0, ...pair);
    });
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) =>
        d.message.endsWith("is overwritten while still owned (missing drop)"),
      ),
      JSON.stringify(verify.diagnostics),
    );
  });

  it("the initializing member stripped: the row's release reads never-initialized", () => {
    // Strip the tag-word fill (member 0) and the binding that consumed the
    // temp: the sequence keeps only the handle fill — no instruction ever
    // initializes the row — and the scope-end release fires the guarded
    // drop law's never-initialized diagnosis.
    const verify = verifyAfterMutation(SPLICE_SOURCE, (body, fn) => {
      const first = body.findIndex(
        (i): i is Extract<IrInstr, { k: "groupSet" }> => i.k === "groupSet" && i.member === 0,
      );
      assert.ok(first >= 0, "fixture expected the tag-word fill");
      const fillTemp = (body[first] as Extract<IrInstr, { k: "groupSet" }>).dst;
      body.splice(first, 1);
      const declareAt = body.findIndex(
        (i): i is Extract<IrInstr, { k: "declareLocal" }> =>
          i.k === "declareLocal" && i.local !== undefined && i.init === fillTemp,
      );
      assert.ok(declareAt >= 0, "fixture expected the binding consuming the filled temp");
      body.splice(declareAt, 1);
      assert.ok(
        fn.locals[fillTemp] !== undefined && isGuardedInlineEnum(fn.locals[fillTemp]!.type),
        "the stripped fill's temp is the guarded row",
      );
    });
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) => d.message.startsWith("drop of never-initialized slot")),
      JSON.stringify(verify.diagnostics),
    );
  });
});
