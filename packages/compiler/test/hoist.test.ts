import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compile, instantiateRho } from "../src/index.js";
import type { IrInstr } from "../src/ir.js";

/** The hoist annotations anywhere in a function body, counted. */
function countHoisted(body: IrInstr[]): number {
  let n = 0;
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call") {
        if (instr.hoistedLen !== undefined || instr.hoistedPtr !== undefined) n++;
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
  walk(body);
  return n;
}

/**
 * The hoist annotations inside ONE loop of the body (by index among the
 * body's top-level whiles). The perf12 computed-fill pre-sizing pass rewrites
 * build loops (push -> element store), and a store loop legitimately hoists —
 * so refusal tests must scope the count to the CONSUMING loop whose refusal
 * they pin, not to the whole function.
 */
function countHoistedInLoop(body: IrInstr[], index: number): number {
  const loops: Extract<IrInstr, { k: "while" }>[] = [];
  for (const instr of body) {
    if (instr.k === "while") loops.push(instr);
  }
  const loop = loops[index]!;
  let n = 0;
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call") {
        if (instr.hoistedLen !== undefined || instr.hoistedPtr !== undefined) n++;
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
  walk(loop.condInstrs);
  walk(loop.body);
  return n;
}

/** Compile a program and hand back main's body (ok and RC-verified). */
function mainBody(source: string): IrInstr[] {
  const result = compile(source);
  assert.equal(result.ok, true, result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; "));
  assert.ok(result.rcVerify?.ok, "RC balance must verify");
  return result.ir!.funcs.find((f) => f.name === "main")!.body;
}

describe("loop-invariant access hoisting", () => {
  it("a summing loop over a locally built array hoists its sites", () => {
    // The canonical shape: the build loop pins the length, the read loop
    // cannot change any header (gets only, no calls but the runtime reads),
    // so both sites annotate.
    const body = mainBody(`fn main() -> i32 {
  let n = 100;
  let mut a: Array[i32] = array_new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a.get(j);
    j += 1;
  }
  s
}
`);
    assert.ok(countHoisted(body) >= 1, "the read loop's get carries a hoist annotation");
  });

  it("a user-facing setUnchecked refuses the hoist for its whole loop", () => {
    // The soundness gate: an unchecked store can write anywhere inside the
    // sandbox — including the hoisted header words themselves — so one wild
    // set in the loop refuses the hoist for every site in that loop.
    const body = mainBody(`fn main() -> i32 {
  let n = 100;
  let mut a: Array[i32] = array_new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    a.setUnchecked(j, s);
    s += a.get(j);
    j += 1;
  }
  s
}
`);
    assert.equal(countHoistedInLoop(body, 1), 0, "the wild set refuses the consuming loop's hoist");
  });

  it("a user-facing bytes setUnchecked refuses the hoist for its whole loop", () => {
    // The same gate on the Bytes spelling: b.setUnchecked(i, v) lowers to
    // the same unchecked store name a bounds.ts rename produces, so the
    // header-neutrality scan cannot tell it apart from a wild Array store
    // — and refuses the loop the same way.
    const body = mainBody(`fn main() -> i32 {
  let n = 100;
  let mut b = bytes_new();
  let mut i = 0;
  while i < n {
    b.push(i);
    i += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    b.setUnchecked(j, s);
    s += b.get(j);
    j += 1;
  }
  s
}
`);
    assert.equal(countHoistedInLoop(body, 1), 0, "the wild bytes set refuses the consuming loop's hoist");
  });

  it("a foreign call in the loop refuses the hoist", () => {
    // A call may allocate, grow a buffer, or drop the receiver — every
    // header word is suspect after one, so the loop keeps per-access loads.
    // The call must survive to the hoist scan: the inliner folds small
    // direct calls (a len-only helper disappears into rho_array_len_b,
    // leaving the loop legitimately clean) and self-recursion rides the
    // tail-call rewrite, so the callee here is past the 30-instruction
    // static body budget — three loops of its own the pass cannot fold.
    const body = mainBody(`fn touch(x: Array[i32], k: i32) -> i32 {
  let mut t = 0;
  let mut i = 0;
  while i < 8 {
    t += i * k;
    i += 1;
  }
  while i < 16 {
    t += i + k;
    i += 1;
  }
  while i < 24 {
    t += i - k;
    i += 1;
  }
  t + x.len() as i32
}
fn main() -> i32 {
  let n = 100;
  let mut a: Array[i32] = array_new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += touch(a, j) + a.get(j);
    j += 1;
  }
  s
}
`);
    assert.equal(countHoistedInLoop(body, 1), 0, "the call refuses the consuming loop's hoist");
  });

  it("a compound index assignment in a loop compiles and refuses the hoist on its loop-variant receiver temp", () => {
    // `a[i] += 1` lowers the receiver to a dup into a fresh temp INSIDE the
    // loop; hoisting that temp's header words before the loop reads a local
    // the balance verifier sees as uninitialized. The scan must count the
    // dup (every dst write) as a write, so the compound form's loop keeps
    // per-access header loads — while the same read loop over an outer
    // local (the next loop) still hoists.
    const body = mainBody(`fn main() -> i32 {
  let n = 100;
  let mut a: Array[i32] = array_new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  let mut k = 0;
  while k < n {
    a[k] += 1;
    k += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a[j];
    j += 1;
  }
  s
}
`);
    assert.ok(countHoisted(body) >= 1, "the plain-read loop over the outer local still hoists");
  });

  it("a compound index assignment is exact at every width and element kind", async () => {
    // The value law behind the lowering: `a[i] op= v` is exactly
    // `a.set(i, a.get(i) op v)` — pinned here for i64 element arithmetic
    // and byte masking, inside loops (the shape that tripped the hoist).
    const run = async (source: string): Promise<number | bigint> => {
      const result = compile(source);
      assert.equal(result.ok, true, result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; "));
      assert.ok(result.rcVerify?.ok, "RC balance must verify");
      const instance = await instantiateRho(result.wasm!.slice());
      return (instance.exports.main as () => number | bigint)();
    };
    assert.equal(
      String(
        await run(`fn main() -> i64 {
  let mut a: Array[i64] = array_new();
  a.push(5);
  a.push(6);
  let mut i = 0;
  while i < 2 {
    a[i] *= a[i];
    i += 1;
  }
  a[0] + a[1]
}`),
      ),
      "61",
      "i64 element squares itself in place",
    );
    assert.equal(
      String(
        await run(`fn main() -> i32 {
  let mut v: Array[i32] = array_new();
  v.push(90);
  v.push(7);
  v[1] -= 2;
  v[0] += v[1];
  return v[0] * 100 + v[1];
}`),
      ),
      "9505",
      "i32 compound subtract and a cross-element add stay exact",
    );
    // The Bytes flavor: `b[i] op= v` is exactly `b.set(i, b.get(i) op v)` —
    // the read answers i32, the store keeps the low eight bits, and the
    // receiver is borrowed for the read and consumed by the write-back, so
    // the loop-carried shape that tripped the array hoist must stay exact
    // (and leak-free) here too: 250 + 8 stores 2, 10 + 8 stores 18.
    assert.equal(
      String(
        await run(`fn main() -> i32 {
  let mut b = bytes_new();
  b.push(250);
  b.push(10);
  let mut i = 0;
  while i < 2 {
    b[i] += 8;
    i += 1;
  }
  b[0] * 100 + b[1]
}`),
      ),
      "218",
      "Bytes compound add wraps at the byte edge in a loop",
    );
  });

  // -- the length-read collapse: annotated len-shaped calls inside a
  //    qualifying loop become copies of the hoisted length local, so the
  //    natural `while i < a.len()` spelling compares against one prologue
  //    load with no call left in the loop. --

  /** The call instructions anywhere inside one function body, in order. */
  function callsIn(body: IrInstr[]): Extract<IrInstr, { k: "call" }>[] {
    const out: Extract<IrInstr, { k: "call" }>[] = [];
    const scan = (instrs: IrInstr[]): void => {
      for (const instr of instrs) {
        if (instr.k === "call") out.push(instr);
        else if (instr.k === "if") scan(instr.then), scan(instr.else);
        else if (instr.k === "while") scan(instr.condInstrs), scan(instr.body);
        else if (instr.k === "blockScope") scan(instr.body);
      }
    };
    scan(body);
    return out;
  }

  it("a condition-spelled length bound collapses onto the hoisted local", () => {
    // `while i < a.len()`: the hoist qualifies (pure scalar body), and the
    // per-iteration len call in the condition becomes a copy of the hoisted
    // word — after coalescing, the comparison names the hoisted local
    // directly and the loop holds no call at all. The shape the hand-hoisted
    // `let n = a.len(); while i < n` spelling emits.
    const source = `fn sum(a: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < a.len() {
    s += a.get(i);
    i += 1;
  }
  s
}
fn main() -> i32 {
  let mut a: Array[i32] = array_new();
  let mut i = 0;
  while i < 10 {
    a.push(i);
    i += 1;
  }
  sum(a)
}
`;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const sum = result.ir!.funcs.find((f) => f.name === "sum")!;
    const loop = sum.body.find((instr) => instr.k === "while") as Extract<IrInstr, { k: "while" }>;
    assert.ok(loop, "the read loop is present");
    const lensInLoop = [...callsIn(loop.condInstrs), ...callsIn(loop.body)].filter((c) =>
      /^(rho_array_len|rho_bytes_len|rho_str_len)/.test(c.func),
    );
    assert.equal(
      lensInLoop.length,
      0,
      "no length call survives inside the collapsed loop (element accesses stay, the emitter expands them in place)",
    );
    // The hoisted length word: one loadField of +12 before the loop, and the
    // condition's comparison names that local directly.
    const hoisted = sum.body.find(
      (instr) => instr.k === "loadField" && instr.offset === 12,
    ) as Extract<IrInstr, { k: "loadField" }> | undefined;
    assert.ok(hoisted, "the prologue hoists the receiver's length word");
    const cmp = loop.condInstrs.find(
      (instr) => instr.k === "binop" && instr.op === "lt",
    ) as Extract<IrInstr, { k: "binop" }>;
    assert.ok(cmp, "the condition keeps its comparison");
    assert.ok(
      cmp.lhs === hoisted.dst || cmp.rhs === hoisted.dst,
      "the comparison reads the hoisted length local directly",
    );
  });

  it("a string length condition collapses too (the one len that stays a call)", () => {
    // `rho_str_len` is the one collection len the emitter does not expand in
    // place — before the collapse it was a real runtime call every
    // iteration. The header-neutrality law covers it (a string's count word
    // is immutable), so the loop qualifies and the call disappears.
    const result = compile(`fn count(s: string) -> i32 {
  let mut hits = 0;
  let mut i = 0;
  while i < s.len() {
    hits += i;
    i += 1;
  }
  hits
}
fn main() -> i32 {
  let mut s = "";
  let mut k = 0;
  while k < 10 {
    s = s + "abcdefghij";
    k += 1;
  }
  count(s)
}
`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const count = result.ir!.funcs.find((f) => f.name === "count")!;
    const lens = callsIn(count.body).filter((c) => c.func.startsWith("rho_str_len"));
    assert.equal(lens.length, 0, "no string-len call survives in the loop");
    const loop = count.body.find((instr) => instr.k === "while") as Extract<IrInstr, { k: "while" }>;
    const hoisted = count.body.find(
      (instr) => instr.k === "loadField" && instr.offset === 12,
    ) as Extract<IrInstr, { k: "loadField" }> | undefined;
    assert.ok(hoisted, "the prologue hoists the string's count word");
    const cmp = loop.condInstrs.find(
      (instr) => instr.k === "binop" && instr.op === "lt",
    ) as Extract<IrInstr, { k: "binop" }>;
    assert.ok(
      cmp.lhs === hoisted!.dst || cmp.rhs === hoisted!.dst,
      "the comparison reads the hoisted count local directly",
    );
  });

  it("a push in the body keeps the per-iteration length call", () => {
    // The refusal the collapse hangs on: the loop can change the length, so
    // the hoist refuses the whole loop and the condition's len call keeps
    // re-reading the live header every iteration (the guarded push keeps
    // the program terminating so the run below is real).
    const result = compile(`fn grow(n: i32) -> i32 {
  let mut a: Array[i32] = array_new();
  let mut i = 0;
  while i < n {
    a.push(7);
    i += 1;
  }
  let mut s = 0;
  let mut i = 0;
  while i < a.len() {
    s += a.get(i);
    if s > 1000000 {
      a.push(1);
    }
    i += 1;
  }
  s
}
fn main() -> i32 {
  grow(10)
}
`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const grow = result.ir!.funcs.find((f) => f.name === "grow")!;
    const lens = callsIn(grow.body).filter((c) => c.func.startsWith("rho_array_len"));
    assert.equal(lens.length, 1, "the length call survives the refused loop");
    // Scoped to the CONSUMING loop: the perf12 pre-sizing pass rewrites the
    // build loop into element stores, and that store loop legitimately
    // hoists — the refusal this test pins is the consuming loop's own.
    assert.equal(countHoistedInLoop(grow.body, 1), 0, "no hoist annotation in the refused consuming loop");
  });

  it("a rebound receiver keeps the call", () => {
    // Rebinding the receiver inside the loop: the hoisted word would name
    // the OLD object's length after the rebind, so the loop is refused and
    // the call keeps reading the live header.
    const result = compile(`fn pick(n: i32) -> i32 {
  let mut a: Array[i32] = array_new();
  let b: Array[i32] = array_new();
  let mut i = 0;
  while i < n {
    a.push(7);
    i += 1;
  }
  let mut s = 0;
  let mut i = 0;
  while i < a.len() {
    s += a.get(i);
    if s > 1000000 {
      a = b;
    }
    i += 1;
  }
  s
}
fn main() -> i32 {
  pick(10)
}
`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const pick = result.ir!.funcs.find((f) => f.name === "pick")!;
    const lens = callsIn(pick.body).filter((c) => c.func.startsWith("rho_array_len"));
    assert.equal(lens.length, 1, "the rebound receiver keeps its length call");
    assert.equal(countHoistedInLoop(pick.body, 1), 0, "no hoist annotation in the rebound consuming loop");
  });

  it("a nested while with a mutation keeps the outer loop's call", () => {
    // The outer scan descends into the nested loop and sees the guarded
    // push: the OUTER loop is refused wholesale (a header could change), so
    // its condition's len call stays per-iteration.
    const result = compile(`fn nest(n: i32) -> i32 {
  let mut a: Array[i32] = array_new();
  let mut i = 0;
  while i < n {
    a.push(7);
    i += 1;
  }
  let mut s = 0;
  let mut i = 0;
  while i < a.len() {
    let mut j = 0;
    while j < 2 {
      if j == 99 {
        a.push(j);
      }
      j += 1;
    }
    s += 1;
    i += 1;
  }
  s
}
fn main() -> i32 {
  nest(10)
}
`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const nest = result.ir!.funcs.find((f) => f.name === "nest")!;
    const lens = callsIn(nest.body).filter((c) => c.func.startsWith("rho_array_len"));
    assert.equal(lens.length, 1, "the outer loop's length call survives");
    // Scoped to the consuming loop (the build loop hoists after the perf12
    // presize rewrite): the nested guarded push still refuses the OUTER
    // loop's hoist wholesale.
    assert.equal(countHoistedInLoop(nest.body, 1), 0, "no hoist annotation under the nested mutation");
  });
});
