import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, lowerModule, verifyRcBalance } from "../src/index.js";
import { pipelineConfigOf, runPassPipeline } from "../src/pipeline.js";
import { elideIndexedElementRetains } from "../src/oir/borrow.js";
import type { IrInstr, IrModule } from "../src/ir.js";

/**
 * The indexed-element read's retained-window elision (oir/borrow.ts's
 * `elideIndexedElementRetains`): a read `ps[j].f` of a heap element lowers to
 * a borrowed-receiver get whose result arrives RETAINED (the element's strong
 * bump happens inside the get) plus a caller-side drop of the read temp. The
 * pass marks the call `borrowResult` and deletes the drop where the window
 * law pins the array slot — no calls, no control flow, the temp only in
 * borrow positions, the array binding never written or consumed — so the
 * read costs zero RC operations. These tests pin both halves:
 *
 *  - the promoted shapes lose the retain/release pair exactly (the IR pins)
 *    and answer the same values leak-free (the run pins);
 *  - every shape the law refuses — a move into a binding, a consuming call
 *    argument, a returned element, a match scrutinee, an owned receiver, a
 *    nested-array step, a call injected inside the window — compiles
 *    BYTE-IDENTICAL to the off build: the retained pair is real traffic
 *    there, and the switch must move nothing else.
 *
 * The struct-array lever moved the qualifying-struct shapes OFF this law:
 * their elements store inline and a field read `ps[j].f` answers through the
 * direct strided loads (the handle word riding the packed-handle dupReg
 * law) — no get, no window, nothing for the pass to see. The census below
 * keeps its element on the boxed law through a Drop hook, and the lever
 * shapes' own read law is pinned in the suite's unboxed-array file.
 */

/** Whole-module counts over every non-extern function, nested flow included. */
function moduleCounts(ir: NonNullable<ReturnType<typeof compile>["ir"]>): {
  borrowGets: number;
  drops: number;
} {
  let borrowGets = 0;
  let drops = 0;
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call" && instr.borrowResult === true) borrowGets += 1;
      if (instr.k === "drop") drops += 1;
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
  for (const fn of ir.funcs) {
    if (fn.extern !== undefined) continue;
    walk(fn.body);
  }
  return { borrowGets, drops };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Compile both lever states; assert the off build passes the verifier. */
function bothSides(source: string): {
  off: ReturnType<typeof compile>;
  on: ReturnType<typeof compile>;
} {
  const off = compile(source, { elementGetBorrowOpt: false });
  assert.equal(off.ok, true, JSON.stringify(off.diagnostics));
  assert.ok(off.rcVerify?.ok, `off build failed the RC balance check: ${JSON.stringify(off.rcVerify)}`);
  const on = compile(source, { elementGetBorrowOpt: true });
  assert.equal(on.ok, true, JSON.stringify(on.diagnostics));
  assert.ok(on.rcVerify?.ok, `on build failed the RC balance check: ${JSON.stringify(on.rcVerify)}`);
  return { off, on };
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
  const ret = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = ret();
  return { ret: value, out: captured.text, liveObjects: live() };
}

// The Drop hook keeps P OFF the struct-array lever (a drop-func element
// refuses the inline layout), so these windows speak the pointer-array law
// the pass was built for — the lever-qualifying shapes' own law (the direct
// strided loads, no window at all) is pinned in arr-unboxed-struct's suite.
const CENSUS_PARTICLES = `
  struct P { x: i32, y: i32 }
  impl Drop for P {
    fn drop(mut self) {}
  }
  fn main() -> i32 {
    let mut ps: Array[P] = [];
    let mut i = 0;
    while i < 8 { ps.push(P { x: i, y: i * 2 }); i += 1; }
    let mut t = 0;
    let mut j = 0;
    while j < 8 {
      t += ps[j].x * 3 + ps[j].y;
      j += 1;
    }
    t
  }
`;

describe("indexed-element read elision: the promoted shapes", () => {
  it("the field-read loop marks every get borrowResult and loses the read temps' drops", () => {
    const { off, on } = bothSides(CENSUS_PARTICLES);
    // Off: every read keeps its retained pair (the drop of the read temp;
    // the two frame/loop drops of the array and accumulator binding remain).
    const offCounts = moduleCounts(off.ir!);
    assert.equal(offCounts.borrowGets, 0);
    const onCounts = moduleCounts(on.ir!);
    // Two indexed reads in the loop body: both windows promote, both drops
    // go; the array's own scope-end release is the surviving drop.
    assert.equal(onCounts.borrowGets, 2);
    assert.equal(onCounts.drops, offCounts.drops - 2);
    assert.ok(onCounts.drops >= 1, "the array's own release must survive");
  });

  it("the checked get (an opaque index keeps the bounds check) promotes the same way", () => {
    // The index must stay genuinely opaque: a small helper inlines away
    // (its body folds, the range analysis proves the index, and the get
    // renames to the unchecked spelling — the elision twin's shape), so
    // the index comes from a callee past the inliner's budget (three
    // loops) whose result carries no range. The bounds check survives and
    // the promotion still rides the checked spelling.
    const src = `
      struct P { x: i32, y: i32 }
      impl Drop for P {
        fn drop(mut self) {}
      }
      fn opaque(j: i32) -> i32 {
        let mut t = 0;
        let mut i = 0;
        while i < 8 { t += i * j; i += 1; }
        while i < 16 { t += i + j; i += 1; }
        while i < 24 { t += i - j; i += 1; }
        t / 64
      }
      fn main() -> i32 {
        let mut ps: Array[P] = [];
        let mut i = 0;
        while i < 8 { ps.push(P { x: i, y: i * 2 }); i += 1; }
        let mut t = 0;
        let mut j = 0;
        while j < 8 { t += ps[opaque(j)].x + ps[opaque(j)].y; j += 1; }
        t
      }
    `;
    const { off, on } = bothSides(src);
    assert.equal(moduleCounts(off.ir!).borrowGets, 0);
    // Name coverage: the checked spelling (`rho_array_get_b`) rides the same
    // rewrite as the bounds-elided twin the range analysis renames to.
    let checkedBorrowedGets = 0;
    let promotedCheckedGets = 0;
    const walk = (instrs: IrInstr[]): void => {
      for (const instr of instrs) {
        if (instr.k === "call" && instr.func === "rho_array_get_b") {
          checkedBorrowedGets += 1;
          if (instr.borrowResult === true) promotedCheckedGets += 1;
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
    for (const fn of on.ir!.funcs) {
      if (fn.extern !== undefined) continue;
      walk(fn.body);
    }
    assert.ok(checkedBorrowedGets >= 1, "the shape must carry a checked borrowed get");
    assert.equal(promotedCheckedGets, checkedBorrowedGets, "every checked get promotes");
    assert.equal(moduleCounts(on.ir!).drops, moduleCounts(off.ir!).drops - 2);
  });

  it("a heap field read through an unboxed element copies the handle in place — no twin, no window", () => {
    // The lever shape: Named qualifies for the inline layout, so the
    // string's HANDLE word rides the element slot and `ps[j].name` answers
    // through the direct strided load with the packed-handle flag — rc-insert
    // rewrites the flag to the dupReg (the loadField law's twin), the copy
    // owns its own reference, and no get or window exists for the elision
    // pass to touch: both lever states emit byte-identical modules.
    const src = `
      struct Named { name: string }
      fn main() -> i32 {
        let mut ps: Array[Named] = [];
        let mut i = 0;
        while i < 4 { ps.push(Named { name: "n\${i}" }); i += 1; }
        let mut t = 0;
        let mut j = 0;
        while j < 4 { t += ps[j].name.len(); j += 1; }
        t
      }
    `;
    const { off, on } = bothSides(src);
    assert.equal(
      sameBytes(off.wasm!, on.wasm!),
      true,
      "the direct handle read is the lever's own law — the elision switch moves nothing",
    );
    assert.equal(moduleCounts(off.ir!).borrowGets, 0, "no get exists to promote");
    assert.equal(moduleCounts(on.ir!).borrowGets, 0);
    // The string itself is a heap field: the copy the length call consumes
    // is a real transfer and stays (the packed-handle flag's own bump).
    let dupRegs = 0;
    const walk = (instrs: IrInstr[]): void => {
      for (const instr of instrs) {
        if (instr.k === "dupReg") dupRegs += 1;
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
    for (const fn of on.ir!.funcs) {
      if (fn.extern !== undefined) continue;
      walk(fn.body);
    }
    assert.ok(dupRegs >= 1, "the handle copy must keep its bump");
    // The field answers through the packed loads (the direct element read's
    // strided loads), never through a boxed twin's field load.
    const main = on.ir!.funcs.find((f) => f.name === "main");
    assert.ok(main, "expected main in the IR");
    const all: IrInstr[] = [];
    const collect = (instrs: IrInstr[]): void => {
      for (const instr of instrs) {
        all.push(instr);
        if (instr.k === "if") {
          collect(instr.then);
          collect(instr.else);
        } else if (instr.k === "while") {
          collect(instr.condInstrs);
          collect(instr.body);
        } else if (instr.k === "blockScope") {
          collect(instr.body);
        }
      }
    };
    collect(main.body);
    assert.ok(
      all.some((i) => i.k === "loadPacked"),
      "the field words answer through the direct strided loads",
    );
    assert.equal(
      all.some((i) => i.k === "call" && typeof i.func === "string" && i.func.startsWith("rho_array_gets")),
      false,
      "no boxed twin is allocated for the field read",
    );
  });

  it("windows promote inside branch bodies too", () => {
    const src = `
      struct P { x: i32, y: i32 }
      impl Drop for P {
        fn drop(mut self) {}
      }
      fn main() -> i32 {
        let mut ps: Array[P] = [];
        let mut i = 0;
        while i < 4 { ps.push(P { x: i, y: i * 2 }); i += 1; }
        let mut t = 0;
        let mut j = 0;
        while j < 4 {
          if ps[j].x > 1 {
            t += ps[j].y;
          } else {
            t += ps[j].x;
          }
          j += 1;
        }
        t
      }
    `;
    const { off, on } = bothSides(src);
    assert.equal(moduleCounts(off.ir!).borrowGets, 0);
    // One read in the condition, one per branch: three windows across three
    // flat lists.
    assert.equal(moduleCounts(on.ir!).borrowGets, 3);
    assert.equal(moduleCounts(on.ir!).drops, moduleCounts(off.ir!).drops - 3);
  });
});

describe("indexed-element read elision: the run law", () => {
  it("the promoted read loop answers the same value, leak-free, byte-different only where promoted", async () => {
    const { off, on } = bothSides(CENSUS_PARTICLES);
    assert.equal(moduleCounts(on.ir!).borrowGets, 2);
    const a = await runMain(CENSUS_PARTICLES, { elementGetBorrowOpt: false });
    const b = await runMain(CENSUS_PARTICLES, { elementGetBorrowOpt: true });
    assert.equal(a.ret, b.ret);
    assert.equal(a.ret, 140); // sum(3x + y) with x=i, y=2i is sum(5i) = 5*28
    assert.equal(a.out, b.out);
    assert.equal(a.liveObjects, 0);
    assert.equal(b.liveObjects, 0);
    // The promoted build differs: the retain/release calls are gone.
    assert.equal(sameBytes(off.wasm!, on.wasm!), false);
  });

  it("a promoted loop over string-keyed structs answers identically and stays leak-free", async () => {
    const src = `
      struct Named { name: string }
      fn main() -> i32 {
        let mut ps: Array[Named] = [];
        let mut i = 0;
        while i < 6 { ps.push(Named { name: "n\${i}" }); i += 1; }
        let mut t = 0;
        let mut j = 0;
        while j < 6 {
          t += ps[j].name.len();
          j += 1;
        }
        println("\${t} \${ps[0].name}");
        t
      }
    `;
    const a = await runMain(src, { elementGetBorrowOpt: false });
    const b = await runMain(src, { elementGetBorrowOpt: true });
    assert.equal(a.ret, b.ret);
    assert.equal(a.ret, 12); // 1+1+1+1+2+2 n0..n5 byte lengths
    assert.equal(a.out, b.out);
    assert.equal(b.out, "12 n0\n");
    assert.equal(a.liveObjects, 0);
    assert.equal(b.liveObjects, 0);
  });

  it("weak modules observe the same strong count through promoted element reads", async () => {
    // The array's slot pins the element for the whole window (the law
    // refuses any call and any move of the array binding inside it), so the
    // object cannot die under the borrowed view and `weak_upgrade` answers
    // exactly as it does under the retained window.
    // The Drop hook keeps P off the lever (the census's own trick): the
    // weak pins the SLOT's object — identity the inline element law cannot
    // offer a copied-out value — and the loop's reads keep their windows.
    const src = `
      struct P { x: i32, y: i32 }
      impl Drop for P {
        fn drop(mut self) {}
      }
      fn main() -> i32 {
        let mut ps: Array[P] = [];
        let mut i = 0;
        while i < 4 { ps.push(P { x: i, y: i * 2 }); i += 1; }
        let w = Weak.new(ps[1]);
        let mut hits = 0;
        let mut t = 0;
        let mut j = 0;
        while j < 4 {
          if w.upgrade().isSome() {
            hits += 1;
          }
          t += ps[j].x + ps[j].y;
          j += 1;
        }
        hits * 100 + t
      }
    `;
    const a = await runMain(src, { elementGetBorrowOpt: false });
    const b = await runMain(src, { elementGetBorrowOpt: true });
    assert.equal(a.ret, b.ret);
    assert.equal(b.ret, 4 * 100 + 18); // 4 upgrades + sum(x+y) = sum(3i) = 18
    assert.equal(b.liveObjects, 0);
    // The reads promote: the window law's pin is what keeps the answers
    // equal, not a refusal.
    const onCounts = moduleCounts(compile(src, { elementGetBorrowOpt: true }).ir!);
    assert.equal(onCounts.borrowGets, 2);
  });
});

describe("indexed-element read elision: the refusals are byte-identical", () => {
  const REFUSALS: { name: string; src: string; want: number | bigint }[] = [
    {
      // The read's temp moves into a binding — a real transfer of the bump.
      name: "move into a binding",
      src: `
        struct P { x: i32, y: i32 }
        fn main() -> i32 {
          let mut ps: Array[P] = [];
          let mut i = 0;
          while i < 8 { ps.push(P { x: i, y: i * 2 }); i += 1; }
          let mut t = 0;
          let mut j = 0;
          while j < 8 {
            let e = ps[j];
            t += e.x + e.y;
            j += 1;
          }
          t
        }
      `,
      want: 84,
    },
    {
      // The element feeds a consuming call argument.
      name: "consuming call argument",
      src: `
        struct P { x: i32, y: i32 }
        fn take(p: P) -> i32 { p.x + p.y }
        fn main() -> i32 {
          let mut ps: Array[P] = [];
          let mut i = 0;
          while i < 8 { ps.push(P { x: i, y: i * 2 }); i += 1; }
          let mut t = 0;
          let mut j = 0;
          while j < 8 { t += take(ps[j]); j += 1; }
          t
        }
      `,
      want: 84,
    },
    {
      // The element is the function's result.
      name: "returned element",
      src: `
        struct P { x: i32, y: i32 }
        fn grab(ps: Array[P]) -> P { ps[2] }
        fn main() -> i32 {
          let mut ps: Array[P] = [];
          let mut i = 0;
          while i < 8 { ps.push(P { x: i, y: i * 2 }); i += 1; }
          let p = grab(ps);
          p.x + p.y
        }
      `,
      want: 6,
    },
    {
      // The match scrutinee moves the element into the match's own local.
      name: "match scrutinee",
      src: `
        enum Holder { Item(string), Pair(string, i32) }
        fn main() -> i32 {
          let mut ps: Array[Holder] = [];
          ps.push(Holder.Item("aa"));
          ps.push(Holder.Pair("bbb", 7));
          let mut t = 0;
          let mut j = 0;
          while j < 2 {
            match ps[j] {
              Item(s) => { t += s.len(); }
              Pair(s, n) => { t += s.len() + n; }
            }
            j += 1;
          }
          t
        }
      `,
      want: 12,
    },
    {
      // An owned receiver: the array arrives from a call, and the get
      // consumes it — the callee's receiver drop can free the whole array,
      // so a borrowed result would dangle inside the get itself.
      name: "owned receiver",
      src: `
        struct P { x: i32, y: i32 }
        fn mk() -> Array[P] {
          let mut ps: Array[P] = [];
          let mut i = 0;
          while i < 8 { ps.push(P { x: i, y: i * 2 }); i += 1; }
          ps
        }
        fn main() -> i32 {
          let mut t = 0;
          let mut j = 0;
          while j < 8 { t += mk()[j].x; j += 1; }
          t
        }
      `,
      want: 28,
    },
  ];

  for (const refusal of REFUSALS) {
    it(`${refusal.name}: the on build is byte-identical to the off build and answers the same`, async () => {
      const { off, on } = bothSides(refusal.src);
      assert.equal(
        sameBytes(off.wasm!, on.wasm!),
        true,
        `${refusal.name}: the refusal must leave the emitted module unchanged`,
      );
      assert.equal(moduleCounts(on.ir!).borrowGets, 0, "no get may carry borrowResult");
      const a = await runMain(refusal.src, { elementGetBorrowOpt: false });
      const b = await runMain(refusal.src, { elementGetBorrowOpt: true });
      assert.equal(a.ret, b.ret);
      assert.equal(b.ret, refusal.want);
      assert.equal(b.liveObjects, 0);
    });
  }

  it("a nested-array step over unboxed elements rides the borrowed outer get and the direct field load", async () => {
    // The old refusal moved: the inner elements store inline, so the chain's
    // outer step (Array[Array[P]]) keeps the pointer law's borrowed read —
    // the direct field read sources its row through it — and the field word
    // answers through the strided load. Both lever states emit byte-identical
    // modules (the direct read is the lowerer's own law, not the pass's), and
    // the outer step's borrowResult rides the lowerer's emission, never the
    // pass's rewrite.
    const src = `
      struct P { x: i32 }
      fn main() -> i32 {
        let mut outer: Array[Array[P]] = [];
        let mut i = 0;
        while i < 3 {
          let mut inner: Array[P] = [];
          let mut k = 0;
          while k < 3 { inner.push(P { x: i * 3 + k }); k += 1; }
          outer.push(inner);
          i += 1;
        }
        let mut t = 0;
        let mut j = 0;
        while j < 3 {
          let mut k = 0;
          while k < 3 { t += outer[j][k].x; k += 1; }
          j += 1;
        }
        t
      }
    `;
    const { off, on } = bothSides(src);
    assert.equal(
      sameBytes(off.wasm!, on.wasm!),
      true,
      "the lever's direct read is switch-independent — the modules must match",
    );
    // The outer steps ride the borrowed read: one site (the loop body's
    // chain), each visit a borrowed get with the row's bump inside.
    assert.equal(moduleCounts(on.ir!).borrowGets, 1, "the outer step keeps the borrowed read");
    const a = await runMain(src, { elementGetBorrowOpt: false });
    const b = await runMain(src, { elementGetBorrowOpt: true });
    assert.equal(a.ret, b.ret);
    assert.equal(b.ret, 36);
    assert.equal(b.liveObjects, 0);
  });
});

describe("indexed-element read elision: the window law on raw IR", () => {
  function loweredOf(source: string): IrModule {
    const res = check(source);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    return lowerModule(res);
  }

  /** The lowered module through the manager's rc-insert selection — the
   * registered pass the full compile runs, never a hand-rolled call list. */
  function lowerChecked(source: string): IrModule {
    const ir = loweredOf(source);
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
      only: ["rc-insert"],
    });
    return ir;
  }

  /** The elision pass through its own manager selection (the module arrives
   * rc-inserted; the pass is the next registered one the compile runs). */
  function elidedThroughManager(ir: IrModule): void {
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
      only: ["element-get-borrow"],
    });
  }

  function findRead(main: NonNullable<IrModule["funcs"][number]>): {
    list: IrInstr[];
    callIndex: number;
    dropIndex: number;
    recv: number;
  } {
    assert.ok(main, "main missing");
    // The census read sits in a while body: walk every flat list, parents
    // before sub-lists, and take the first read whose window is one list's
    // straight stretch.
    const lists: IrInstr[][] = [main.body];
    const frames: IrInstr[][] = [main.body];
    while (frames.length > 0) {
      for (const instr of frames.pop()!) {
        const subs: IrInstr[][] = [];
        if (instr.k === "if") subs.push(instr.then, instr.else);
        else if (instr.k === "while") subs.push(instr.condInstrs, instr.body);
        else if (instr.k === "blockScope") subs.push(instr.body);
        for (const sub of subs) {
          lists.push(sub);
          frames.push(sub);
        }
      }
    }
    for (const list of lists) {
      let callIndex = -1;
      let recv = -1;
      for (let i = 0; i < list.length; i++) {
        const instr = list[i]!;
        if (instr.k === "call" && instr.func.startsWith("rho_array_get") && instr.dst !== undefined) {
          callIndex = i;
          recv = instr.args[0]!;
          break;
        }
      }
      if (callIndex === -1) continue;
      for (let k = callIndex + 1; k < list.length; k++) {
        const instr = list[k]!;
        if (instr.k === "drop" && instr.local === (list[callIndex] as Extract<IrInstr, { k: "call" }>).dst) {
          return { list, callIndex, dropIndex: k, recv };
        }
        if (instr.k === "if" || instr.k === "while" || instr.k === "blockScope") break;
      }
    }
    assert.fail("no indexed read with a flat get/drop window found");
  }

  it("a call injected inside the window refuses the rewrite (the element-slot pin)", () => {
    // No current source shape can place a call between an indexed read's get
    // and its drop (each read's expression completes before the next operand
    // evaluates), so the no-call law is pinned on the IR the pass actually
    // walks: a straight-line window with a call before the drop must keep
    // its retained pair untouched.
    const ir = lowerChecked(CENSUS_PARTICLES);
    const main = ir.funcs.find((f) => f.name === "main")!;
    const read = findRead(main);
    // A void call naming neither the read temp nor the receiver — pure
    // no-call-law tripwire.
    read.list.splice(read.callIndex + 1, 0, { k: "call", func: "rho_probe_foreign", args: [] });
    const refusedGet = read.list[read.callIndex]!;
    assert.equal(refusedGet.k, "call");
    const refusedDst = refusedGet.k === "call" ? refusedGet.dst : -1;
    // The pass call is direct here because the test plants its mutation
    // BETWEEN the manager's rc-insert selection above and the pass — a
    // window state no source shape can produce, which is the pin's point.
    elideIndexedElementRetains(ir);
    // The injected window itself is untouched; its sibling (a second read in
    // the same body, no call inside) may still rewrite.
    const open = read.list[read.callIndex]!;
    if (open.k === "call") {
      assert.notEqual(open.borrowResult, true, "the call-bearing window must not carry borrowResult");
    }
    assert.ok(
      read.list.some((instr) => instr.k === "drop" && instr.local === refusedDst),
      "the refused window's release must survive",
    );
    assert.equal(verifyRcBalance(ir).ok, true, "the module stays balanced");
  });

  it("a clean straight-line window on raw IR rewrites to borrowResult and drops the release", () => {
    const ir = lowerChecked(CENSUS_PARTICLES);
    const main = ir.funcs.find((f) => f.name === "main")!;
    const read = findRead(main);
    elidedThroughManager(ir);
    const open = read.list[read.callIndex]!;
    assert.equal(open.k, "call");
    if (open.k === "call") {
      assert.equal(open.borrowResult, true, "the pinned window's get carries borrowResult");
    }
    const dst = open.k === "call" ? open.dst : -1;
    const dropGone = read.list.every((instr) => !(instr.k === "drop" && instr.local === dst));
    assert.equal(dropGone, true, "the read temp's release is deleted");
    assert.equal(verifyRcBalance(ir).ok, true, "the rewritten module stays balanced");
  });
});

describe("indexed-element read elision: the off build", () => {
  it("elementGetBorrowOpt: false keeps every retained pair, balanced and leak-free", async () => {
    const { off } = bothSides(CENSUS_PARTICLES);
    const counts = moduleCounts(off.ir!);
    assert.equal(counts.borrowGets, 0);
    const a = await runMain(CENSUS_PARTICLES, { elementGetBorrowOpt: false });
    assert.equal(a.ret, 140);
    assert.equal(a.liveObjects, 0);
  });
});
