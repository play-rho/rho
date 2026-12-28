import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, type IrInstr } from "../src/index.js";

/**
 * The borrowed-place window law (the mut-call receiver cure): a BORROWED
 * receiver read hands the call the owner chain's own reference at zero RC
 * cost — sound only while nothing between the read and the call can release
 * that chain. User code runs in exactly the windows the call site names:
 * the argument expressions, the receiver chain's own index/get steps, and
 * whatever bodies those reach. The cure upgrades the hazardous shapes to the
 * owned read (one dup, the call borrows the temp, one drop after the call —
 * the same evaluation order); every other site keeps the borrowed lowering
 * byte for byte.
 *
 * The pins hold three halves:
 *  - the value regressions: the shapes whose windows could run the freeing
 *    code (the field-path receiver, the captured plain local, the multi-hop
 *    chain, the reassignment frames down the call chain, the call nested in
 *    an index argument, the receiver-chain index step, the dyn mut dispatch,
 *    the fn-value callee, the unboxed-element round-trip and field write)
 *    answer the exact correct values — the pre-cure lowering wrote through
 *    freed objects and these programs computed wrong values (the stale
 *    write landing in a same-class block the allocator re-issued, visible
 *    through the scratch binding);
 *  - the structural pins: the hazardous call sites carry the owned shape —
 *    a drop immediately after the consuming call, the call still flagged
 *    `borrowRecv` — and the no-hazard site carries NO drop after the call
 *    (the borrowed shape, zero RC operations);
 *  - the sibling pins: a window that reassigns only a SIBLING field keeps
 *    the borrowed shape's visible write (the receiver object stays owned by
 *    the chain), and the builtin collection methods (owned receivers
 *    already) keep their exact results.
 *
 * Every run also holds the leak law: zero live objects at main's exit.
 */

// ---------------------------------------------------------------------------

const HELP = `
struct Counter { total: i64, arr: Array[i32] }
struct Engine { counter: Counter }
impl Counter {
  fn poke(mut self, v: i32) { self.arr[0] = v; }
}
`;

interface Compiled {
  ok: true;
  wasm: ArrayBuffer;
  ir: NonNullable<ReturnType<typeof compile>["ir"]>;
}

function compileOk(source: string): Compiled {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.rcVerify?.ok, `the RC balance check refused the build: ${JSON.stringify(result.rcVerify)}`);
  return result as unknown as Compiled;
}

async function runMain(source: string): Promise<number> {
  const compiled = compileOk(source);
  const instance = await instantiateRho(compiled.wasm.slice(), () => {});
  const ret = (instance.exports["main"] as () => number)();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  assert.equal(live, 0, `the run leaked ${live} object(s)`);
  return ret;
}

/** The top-level body flattened for sequence pins. */
function topLevel(ir: NonNullable<ReturnType<typeof compile>["ir"]>, fnName: string): IrInstr[] {
  const fn = ir.funcs.find((f) => f.name === fnName);
  assert.ok(fn !== undefined, `function ${fnName} not in the module`);
  return fn.body;
}

function findCall(instrs: IrInstr[], func: string): { instr: IrInstr; index: number } {
  const index = instrs.findIndex((i) => i.k === "call" && i.func === func);
  assert.ok(index >= 0, `no call to ${func} in the top-level body`);
  return { instr: instrs[index]!, index };
}

// ---------------------------------------------------------------------------
// The value regressions. Each window's probe: the hazard closure reassigns
// the receiver's owner AND re-allocates a same-size-class array, so a stale
// write through the dangling receiver lands in that live array's element
// slot — the pre-cure lowering surfaced as a wrong computed value there.
// ---------------------------------------------------------------------------

describe("the borrowed-place window: mut calls whose receiver is a field path", () => {
  it("a field-path receiver kept alive across the argument window: the poke lands nowhere visible", async () => {
    // Correct receiver-first semantics: y.counter evaluated before g() ran;
    // g replaced y; the poke's write is in the detached object — nothing
    // visible changes except scratch stays [5]. The pre-cure lowering wrote
    // through the freed Counter's field chain and the stale value landed in
    // scratch[0] (70005) — the deterministic corruption probe.
    const source = `
${HELP}
fn main() -> i32 {
  let mut y = Engine { counter: Counter { total: 0, arr: Array.new(1, 5) } };
  let mut scratch: Array[i32] = Array.new(1, 5);
  let g = fn() -> i32 {
    y = Engine { counter: Counter { total: 0, arr: Array.new(1, 5) } };
    scratch = Array.new(1, 5);
    7
  };
  y.counter.poke(g());
  return scratch[0] * 10000 + (y.counter.total as i32) * 100 + y.counter.arr[0];
}`;
    assert.equal(await runMain(source), 50005);
  });

  it("a captured plain-local receiver (the boxed cell) takes the same cure", async () => {
    const source = `
${HELP}
fn main() -> i32 {
  let mut c = Counter { total: 0, arr: Array.new(1, 5) };
  let mut scratch: Array[i32] = Array.new(1, 5);
  let g = fn() -> i32 {
    c = Counter { total: 0, arr: Array.new(1, 5) };
    scratch = Array.new(1, 5);
    7
  };
  c.poke(g());
  return scratch[0] * 10000 + (c.total as i32) * 100 + c.arr[0];
}`;
    assert.equal(await runMain(source), 50005);
  });

  it("a multi-hop field path (a.b.c) across the window", async () => {
    const source = `
${HELP}
struct Inner { c: Counter }
struct Outer { b: Inner }
fn main() -> i32 {
  let mut y = Outer { b: Inner { c: Counter { total: 0, arr: Array.new(1, 5) } } };
  let mut scratch: Array[i32] = Array.new(1, 5);
  let g = fn() -> i32 {
    y = Outer { b: Inner { c: Counter { total: 0, arr: Array.new(1, 5) } } };
    scratch = Array.new(1, 5);
    7
  };
  y.b.c.poke(g());
  return scratch[0] * 10000 + (y.b.c.total as i32) * 100 + y.b.c.arr[0];
}`;
    assert.equal(await runMain(source), 50005);
  });

  it("the reassignment two frames down the call chain still hits the window", async () => {
    const source = `
${HELP}
fn main() -> i32 {
  let mut y = Engine { counter: Counter { total: 0, arr: Array.new(1, 5) } };
  let mut scratch: Array[i32] = Array.new(1, 5);
  let inner = fn() -> i32 {
    y = Engine { counter: Counter { total: 0, arr: Array.new(1, 5) } };
    scratch = Array.new(1, 5);
    7
  };
  let outer = fn() -> i32 {
    inner()
  };
  y.counter.poke(outer());
  return scratch[0] * 10000 + (y.counter.total as i32) * 100 + y.counter.arr[0];
}`;
    assert.equal(await runMain(source), 50005);
  });

  it("a call nested inside an index-expression argument hits the window", async () => {
    const source = `
${HELP}
fn main() -> i32 {
  let mut y = Engine { counter: Counter { total: 0, arr: Array.new(1, 5) } };
  let mut other: Array[i32] = Array.new(2, 3);
  let mut scratch: Array[i32] = Array.new(1, 5);
  let g = fn() -> i32 {
    y = Engine { counter: Counter { total: 0, arr: Array.new(1, 5) } };
    scratch = Array.new(1, 5);
    0
  };
  y.counter.poke(other[g()]);
  return scratch[0] * 10000 + (y.counter.total as i32) * 100 + y.counter.arr[0];
}`;
    assert.equal(await runMain(source), 50005);
  });

  it("a receiver-chain index step that runs the freeing call takes the owned walk", async () => {
    const source = `
struct Counter { total: i64, arr: Array[i32] }
struct Rack { slots: Array[Counter] }
impl Counter {
  fn poke(mut self, v: i32) { self.arr[0] = v; }
}
fn main() -> i32 {
  let mut y = Rack { slots: Array.new(1, fn(i) => Counter { total: 0, arr: Array.new(1, 5) }) };
  let mut scratch: Array[i32] = Array.new(1, 5);
  let g = fn() -> i32 {
    y = Rack { slots: Array.new(1, fn(i) => Counter { total: 0, arr: Array.new(1, 5) }) };
    scratch = Array.new(1, 5);
    0
  };
  y.slots[g()].poke(7);
  return scratch[0] * 10000 + (y.slots[0].total as i32) * 100 + y.slots[0].arr[0];
}`;
    assert.equal(await runMain(source), 50005);
  });

  it("a dyn mut dispatch through a field path survives the window", async () => {
    const source = `
struct Counter { total: i64, arr: Array[i32] }
struct Engine { counter: dyn Sink }
trait Sink { fn push1(mut self, v: i32); }
impl Sink for Counter {
  fn push1(mut self, v: i32) { self.arr[0] = v; }
}
fn main() -> i32 {
  let mut y = Engine { counter: (Counter { total: 0, arr: Array.new(1, 5) } as dyn Sink) };
  let mut scratch: Array[i32] = Array.new(1, 5);
  let g = fn() -> i32 {
    y = Engine { counter: (Counter { total: 0, arr: Array.new(1, 5) } as dyn Sink) };
    scratch = Array.new(1, 5);
    7
  };
  y.counter.push1(g());
  return scratch[0] * 100 + scratch.len();
}`;
    assert.equal(await runMain(source), 501);
  });

  it("an fn-value callee freed by the argument window still runs the read closure", async () => {
    // Correct callee-first order: f's closure object was read before g ran,
    // so the answer is x + 1 — the pre-cure lowering dispatched through a
    // block g's same-class allocation had re-issued (the answer came out of
    // the WRONG function body).
    const source = `
fn main() -> i32 {
  let mut f = fn(x: i32) -> i32 { x + 1 };
  let g = fn() -> i32 {
    f = fn(x: i32) -> i32 { x + 2 };
    let h = fn(x: i32) -> i32 { x + 9 };
    0
  };
  return f(g());
}`;
    assert.equal(await runMain(source), 1);
  });

  it("an unboxed-element mut round-trip across the window writes the old element", async () => {
    const source = `
struct P { x: i32, y: i32 }
struct Rack { items: Array[P] }
impl P { fn bump(mut self, v: i32) { self.x += v; } }
fn main() -> i32 {
  let mut y = Rack { items: Array.new(2, fn(i) => P { x: 1, y: 2 }) };
  let mut scratch: Array[i32] = Array.new(8, 5);
  let g = fn() -> i32 {
    y = Rack { items: Array.new(2, fn(i) => P { x: 1, y: 2 }) };
    scratch = Array.new(8, 5);
    0
  };
  y.items[g()].bump(7);
  return scratch[0] * 100 + scratch[1] + y.items[0].x;
}`;
    // scratch untouched ([5,5]); y is the NEW rack, whose element stays 1.
    assert.equal(await runMain(source), 506);
  });

  it("an unboxed-element field write across the value window lands in the old element", async () => {
    const source = `
struct P { x: i32, y: i32 }
struct Rack { items: Array[P] }
fn main() -> i32 {
  let mut y = Rack { items: Array.new(2, fn(i) => P { x: 1, y: 2 }) };
  let mut scratch: Array[i32] = Array.new(8, 5);
  let g = fn() -> i32 {
    y = Rack { items: Array.new(2, fn(i) => P { x: 1, y: 2 }) };
    scratch = Array.new(8, 5);
    0
  };
  y.items[g()].x = 7;
  return scratch[0] * 100 + scratch[1] + y.items[0].x;
}`;
    assert.equal(await runMain(source), 506);
  });

  it("an unboxed-element write whose chain index runs a call keeps the exact element values", async () => {
    // The std toml tree builder's shape (`path[path.len() - 1].idx = v`):
    // the chain's own index step evaluates a call, the element type carries
    // a handle word, and the write lands through the get/set round-trip over
    // the owned array temp. The exact-element readback holds (the earlier
    // draft of this cure let the round-trip's array temp degrade into a
    // borrowed binding read and stranded its drop — the RC balance reds).
    const source = `
struct Seg { key: Bytes, idx: i32 }
fn main() -> i32 {
  let mut path: Array[Seg] = Array.new();
  path.push(Seg { key: "a".intoBytes(), idx: 0 - 1 });
  path.push(Seg { key: "b".intoBytes(), idx: 0 - 1 });
  let mut its: Array[i32] = Array.new(3, 7);
  path[path.len() - 1].idx = its.len() - 1;
  if path[1].idx == 2 {
    if path[0].idx == 0 - 1 {
      if path[1].key.len() == 1 {
        return 1;
      }
    }
  }
  return 0;
}`;
    assert.equal(await runMain(source), 1);
  });

  // -------------------------------------------------------------------------
  // The shapes whose windows cannot free the receiver: today's behavior must
  // not change, and the visible write must stay visible.
  // -------------------------------------------------------------------------

  it("a sibling-field reassignment keeps the borrowed shape's visible write", async () => {
    // The window freed only the sibling slot; the receiver object is still
    // owned by y.counter — the poke MUST be visible through it.
    const source = `
${HELP}
struct Wide { counter: Counter, other: Array[i32] }
fn main() -> i32 {
  let mut y = Wide { counter: Counter { total: 0, arr: Array.new(1, 5) }, other: Array.new(1, 1) };
  let g = fn() -> i32 {
    y.other = Array.new(1, 9);
    7
  };
  y.counter.poke(g());
  return y.counter.arr[0] * 100 + y.other[0];
}`;
    assert.equal(await runMain(source), 709);
  });

  it("a constant-argument call keeps the borrowed shape and its exact value", async () => {
    const source = `
${HELP}
fn main() -> i32 {
  let mut y = Engine { counter: Counter { total: 0, arr: Array.new(1, 5) } };
  y.counter.poke(9);
  return (y.counter.total as i32) * 100 + y.counter.arr[0];
}`;
    assert.equal(await runMain(source), 9);
  });

  it("a builtin mut method (the owned receiver) keeps its exact result across a root reassignment", async () => {
    // Builtin collection methods evaluate the receiver into an owned temp
    // already — the window never touches them; the pin holds that law in
    // place.
    const source = `
struct Buf { data: Array[i32] }
fn main() -> i32 {
  let mut y = Buf { data: Array.new(1, 1) };
  let mut scratch: Array[i32] = Array.new(1, 5);
  let g = fn() -> i32 {
    y = Buf { data: Array.new(1, 9) };
    scratch = Array.new(1, 5);
    7
  };
  y.data.push(g());
  return scratch[0] * 10000 + y.data[0] * 100 + y.data.len();
}`;
    assert.equal(await runMain(source), 50901);
  });

  // -------------------------------------------------------------------------
  // The structural pins: the cure's exact shape at the IR level.
  // -------------------------------------------------------------------------

  it("the hazardous call site carries the owned shape: drop after the call, borrowRecv stable", async () => {
    const source = `
${HELP}
fn main() -> i32 {
  let mut y = Engine { counter: Counter { total: 0, arr: Array.new(1, 5) } };
  let mut scratch: Array[i32] = Array.new(1, 5);
  let g = fn() -> i32 {
    y = Engine { counter: Counter { total: 0, arr: Array.new(1, 5) } };
    scratch = Array.new(1, 5);
    7
  };
  y.counter.poke(g());
  return scratch[0] * 10000 + (y.counter.total as i32) * 100 + y.counter.arr[0];
}`;
    const body = topLevel(compileOk(source).ir, "main");
    const { instr, index } = findCall(body, "Counter__poke");
    assert.equal((instr as Extract<IrInstr, { k: "call" }>).borrowRecv, true, "the callee ABI must keep borrowing the receiver temp");
    const after = body[index + 1];
    assert.ok(after !== undefined && after.k === "drop", `the owned receiver temp must drop immediately after the call, found ${after?.k}`);
  });

  it("the no-hazard call site carries NO drop after the call (the borrowed shape)", async () => {
    const source = `
${HELP}
fn main() -> i32 {
  let mut y = Engine { counter: Counter { total: 0, arr: Array.new(1, 5) } };
  y.counter.poke(9);
  return (y.counter.total as i32) * 100 + y.counter.arr[0];
}`;
    const body = topLevel(compileOk(source).ir, "main");
    const { instr, index } = findCall(body, "Counter__poke");
    assert.equal((instr as Extract<IrInstr, { k: "call" }>).borrowRecv, true, "the borrowed ABI flag must stay on the clean site");
    const after = body[index + 1];
    assert.ok(
      after === undefined || after.k !== "drop",
      `the clean site must not grow a receiver drop, found ${after?.k}`,
    );
  });

  it("the dyn dispatch's window cure drops its box temp after the call_indirect", async () => {
    const source = `
struct Counter { total: i64, arr: Array[i32] }
struct Engine { counter: dyn Sink }
trait Sink { fn push1(mut self, v: i32); }
impl Sink for Counter {
  fn push1(mut self, v: i32) { self.arr[0] = v; }
}
fn main() -> i32 {
  let mut y = Engine { counter: (Counter { total: 0, arr: Array.new(1, 5) } as dyn Sink) };
  let mut scratch: Array[i32] = Array.new(1, 5);
  let g = fn() -> i32 {
    y = Engine { counter: (Counter { total: 0, arr: Array.new(1, 5) } as dyn Sink) };
    scratch = Array.new(1, 5);
    7
  };
  y.counter.push1(g());
  return scratch[0] * 100 + scratch.len();
}`;
    const body = topLevel(compileOk(source).ir, "main");
    const index = body.findIndex((i) => i.k === "callIndirect");
    assert.ok(index >= 0, "no callIndirect in main");
    const after = body[index + 1];
    assert.ok(after !== undefined && after.k === "drop", `the owned dyn box must drop immediately after the dispatch, found ${after?.k}`);
  });

  it("the fn-value window cure reads the callee owned and drops it after the dispatch", async () => {
    const source = `
fn main() -> i32 {
  let mut f = fn(x: i32) -> i32 { x + 1 };
  let g = fn() -> i32 {
    f = fn(x: i32) -> i32 { x + 2 };
    let h = fn(x: i32) -> i32 { x + 9 };
    0
  };
  return f(g());
}`;
    const body = topLevel(compileOk(source).ir, "main");
    const index = body.findIndex((i) => i.k === "callIndirect");
    assert.ok(index >= 0, "no callIndirect in main");
    // The owned callee read: no borrowed load precedes the dispatch (the
    // borrowed shape's capture read is a `loadField borrowed`), and the
    // dropped local after the dispatch is the OWNED temp — a different slot
    // than the dispatch's borrowed callee view.
    const before = body.slice(0, index);
    assert.ok(
      !before.some((i) => i.k === "loadField" && i.borrowed === true),
      "the callee must be read owned, not through a borrowed hop",
    );
    const after = body[index + 1];
    const callee = (body[index] as Extract<IrInstr, { k: "callIndirect" }>).callee;
    assert.ok(after !== undefined && after.k === "drop", `the owned callee temp must drop immediately after the dispatch, found ${after?.k}`);
    assert.notEqual((after as Extract<IrInstr, { k: "drop" }>).local, callee, "the drop must target the owned temp, not the borrowed view");
  });

  it("the unboxed round-trip's window cure drops the owned array after the set", async () => {
    const source = `
struct P { x: i32, y: i32 }
struct Rack { items: Array[P] }
impl P { fn bump(mut self, v: i32) { self.x += v; } }
fn main() -> i32 {
  let mut y = Rack { items: Array.new(2, fn(i) => P { x: 1, y: 2 }) };
  let mut scratch: Array[i32] = Array.new(8, 5);
  let g = fn() -> i32 {
    y = Rack { items: Array.new(2, fn(i) => P { x: 1, y: 2 }) };
    scratch = Array.new(8, 5);
    0
  };
  y.items[g()].bump(7);
  return scratch[0] * 100 + scratch[1] + y.items[0].x;
}`;
    const body = topLevel(compileOk(source).ir, "main");
    const setIndex = body.findIndex((i) => i.k === "call" && i.func.startsWith("rho_array_set"));
    assert.ok(setIndex >= 0, "no element-set call in main");
    assert.equal((body[setIndex]! as Extract<IrInstr, { k: "call" }>).borrowRecv, true, "the set keeps borrowing the array temp");
    const after = body[setIndex + 1];
    assert.ok(after !== undefined && after.k === "drop", `the owned array temp must drop immediately after the set, found ${after?.k}`);
  });
});
