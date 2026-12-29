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

/** How many calls to one runtime name one top-level loop's body carries —
 * the "this loop is the vectorizer's" shape pin beside the hoist counts. */
function countCallsInLoop(body: IrInstr[], index: number, func: string): number {
  const loops: Extract<IrInstr, { k: "while" }>[] = [];
  for (const instr of body) {
    if (instr.k === "while") loops.push(instr);
  }
  const loop = loops[index]!;
  let n = 0;
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call" && instr.func === func) n++;
      else if (instr.k === "if") {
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

/** Compile a program and hand back one function's body (ok and RC-verified). */
function mainBody(source: string, name = "main"): IrInstr[] {
  const result = compile(source);
  assert.equal(result.ok, true, result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; "));
  assert.ok(result.rcVerify?.ok, "RC balance must verify");
  return result.ir!.funcs.find((f) => f.name === name)!.body;
}

/** The local whose header a hoisted word was loaded from (the loadField's `local`). */
function fieldSourceFor(body: IrInstr[], dstLocal: number): number | undefined {
  let found: number | undefined;
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "loadField" && instr.dst === dstLocal) found = instr.local;
      else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "blockScope") walk(instr.body);
    }
  };
  walk(body);
  return found;
}

/** Every `dup` destination anywhere in the body (the lowering's per-form temps). */
function dupWrittenLocals(body: IrInstr[]): Set<number> {
  const dsts = new Set<number>();
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "dup") dsts.add(instr.dst);
      else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "blockScope") walk(instr.body);
    }
  };
  walk(body);
  return dsts;
}

/** Every access call whose receiver is a dup temp (the compound form's sites). */
function dupFedSites(body: IrInstr[]): Extract<IrInstr, { k: "call" }>[] {
  const dsts = dupWrittenLocals(body);
  const sites: Extract<IrInstr, { k: "call" }>[] = [];
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call" && instr.args.length > 0 && dsts.has(instr.args[0]!)) sites.push(instr);
      else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "blockScope") walk(instr.body);
    }
  };
  walk(body);
  return sites;
}

/** Every hoist-annotated call anywhere in the body. */
function annotatedCallsIn(body: IrInstr[]): Extract<IrInstr, { k: "call" }>[] {
  const sites: Extract<IrInstr, { k: "call" }>[] = [];
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call") {
        if (instr.hoistedLen !== undefined || instr.hoistedPtr !== undefined) sites.push(instr);
      } else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "blockScope") walk(instr.body);
    }
  };
  walk(body);
  return sites;
}

describe("loop-invariant access hoisting", () => {
  it("a summing loop over a locally built array hoists its sites", () => {
    // The canonical shape: the build loop pins the length, the read loop
    // cannot change any header (gets only, no calls but the runtime reads),
    // so both sites annotate.
    const body = mainBody(`fn main() -> i32 {
  let n = 100;
  let mut a: Array[i32] = Array.new();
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
  let mut a: Array[i32] = Array.new();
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
  let mut b = Bytes.new();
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
    // A call whose summary the facts cannot clear may allocate, grow a
    // buffer, or drop the receiver — every header word is suspect after
    // one, so the loop keeps per-access loads. The judge leans on the
    // callee summary (`facts.paramWrites`), so the pinned callee must be a
    // TRUE through-writer: a len-only body reads the runtime's cell-only
    // family, the summary answers "never" and the sites legitimately hoist
    // beside it (the companion pin below). The call must survive to the
    // hoist scan: the inliner folds small direct calls and self-recursion
    // rides the tail-call rewrite, so the callee here is past the
    // 30-instruction static body budget — three loops of its own the pass
    // cannot fold — with the push through its parameter as the write.
    const body = mainBody(`fn touch(mut x: Array[i32], k: i32) -> i32 {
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
  x.push(k);
  t
}
fn main() -> i32 {
  let n = 100;
  let mut a: Array[i32] = Array.new();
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

  it("a read-only foreign call's summary answers never: the loop hoists beside it", () => {
    // The cure's precision face, pinned beside the refusal: a foreign
    // callee whose body only reads its parameter through the runtime's
    // cell-only family (a len read) answers "never" — the summary sees the
    // receiver row the len read rides (a plain i32 temp a loadLocal fills)
    // and the facets clear it — so the judge does not poison the receiver
    // and the loop's sites hoist. Before the closure cure the row never
    // joined the parameter's alias set and the unnamed-builtin refusal
    // answered "maybe" wholesale; both faces now answer the true summary.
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
  let mut a: Array[i32] = Array.new();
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
    assert.ok(countHoistedInLoop(body, 1) >= 1, "the len-only callee's summary is never: the sites hoist");
  });

  it("a compound index assignment resolves its dup-temp receiver to the invariant source and hoists", () => {
    // `a[k] += 1` lowers the receiver to a dup into a fresh temp INSIDE the
    // loop (`dup a -> t`, then get/set on `t`; the set consumes the temp).
    // The temp names a's object for the whole loop — `a` is never written or
    // dropped in it — so the scan resolves the dup one hop and the prologue
    // reads a's header words, not the temp's (the temp is uninitialized at
    // loop entry; the source is the local that stays pinned). Both sites
    // annotate onto the one pair, and the plain-read loop over the same
    // outer local keeps its own. The count rides a parameter so no
    // constant-trip rewrite can dissolve the loops.
    const fnBody = mainBody(`fn pinned(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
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
fn main() -> i32 {
  pinned(100)
}
`, "pinned");
    // The compound form's get and set carry annotations (the unroll may
    // duplicate the pairs; every copy counts).
    const fed = dupFedSites(fnBody);
    assert.ok(fed.length >= 2, "the compound form's sites are present");
    const fedAnnotated = fed.filter((s) => s.hoistedLen !== undefined || s.hoistedPtr !== undefined);
    assert.ok(fedAnnotated.length >= 2, "the compound form's get and set annotate onto the source's pair");
    // The resolution's fingerprint: every dup-fed site's hoisted words load
    // from ONE header local — the outer `a`, never the per-iteration temps —
    // and that same local serves a direct-receiver site (the plain-read
    // loop's get) unchanged.
    const word = (s: (typeof fed)[number]): number => s.hoistedPtr ?? s.hoistedLen!;
    const source = fieldSourceFor(fnBody, word(fedAnnotated[0]!));
    assert.ok(source !== undefined, "the resolved pair's pointer word has a loadField");
    for (const site of fedAnnotated) {
      assert.equal(fieldSourceFor(fnBody, word(site)), source, "every resolved site reads the one source local");
      assert.notEqual(source, site.args[0], "no hoisted word is read from the per-iteration temp itself");
    }
    assert.ok(
      annotatedCallsIn(fnBody).some((s) => s.args[0] === source),
      "the source local also serves a direct-receiver site unchanged",
    );
  });

  it("a compound index assignment over a rebound source keeps the per-iteration loads", () => {
    // The resolution's gate on the SOURCE: reassigning `a` inside the loop
    // (a storeLocal write plus the old value's drop) makes the dup's source
    // loop-variant — the hoisted words would name the previous object after
    // the rebind — so the compound form's sites keep per-access header loads,
    // under the guarded rebind idiom the rebound-receiver pin below uses.
    const fnBody = mainBody(`fn pinned(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut b: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    b.push(i);
    i += 1;
  }
  let mut k = 0;
  while k < n {
    if k > 1000000 {
      a = b;
    }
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
fn main() -> i32 {
  pinned(100)
}
`, "pinned");
    const fed = dupFedSites(fnBody);
    assert.ok(fed.length >= 2, "the compound form's sites are present");
    assert.equal(
      fed.filter((s) => s.hoistedLen !== undefined || s.hoistedPtr !== undefined).length,
      0,
      "the variant source refuses every compound site's hoist",
    );
    assert.ok(
      annotatedCallsIn(fnBody).length >= 1,
      "the plain-read loop after it still hoists",
    );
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
  let mut a: Array[i64] = Array.new();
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
  let mut v: Array[i32] = Array.new();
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
  let mut b = Bytes.new();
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
  let mut a: Array[i32] = Array.new();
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
  let mut a: Array[i32] = Array.new();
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
  let mut a: Array[i32] = Array.new();
  let b: Array[i32] = Array.new();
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
  let mut a: Array[i32] = Array.new();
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
    // loop's hoist — the push's receiver is the loop's own array, so the
    // stage-C alias chase poisons exactly that receiver.
    assert.equal(countHoistedInLoop(nest.body, 1), 0, "no hoist annotation under the nested mutation");
  });

  it("stage B: an escaping allocation in the loop does not refuse the other receivers", async () => {
    // The stage-B widening: allocStruct/allocEnum/allocClosure/
    // concatN/storeField/dropField are provably header-neutral (a fresh
    // object has no aliases; a field store touches a struct's own field
    // words; a drop writes only a +0 strong count), so the allocation-shaped
    // loop hoists the sites whose receivers it cannot touch. The push's own
    // receiver stays per-iteration by the stage-C judge (the call names the
    // array itself).
    const source = `fn fill(n: i32) -> i32 {
  let mut xs: Array[i32] = Array.new(n, 0);
  let mut boxes: Array[Bx] = [];
  let mut i = 0;
  let mut state = 123456789;
  while i < n {
    state = state * 1103515245 + 12345;
    let b = Bx { v: (state >> 16) & 1023 };
    boxes.push(b);
    xs.set(i, xs.get(i) + (b.v & 255));
    i += 1;
  }
  let mut s: i64 = 0;
  let mut k = 0;
  while k < n {
    s = s + xs.get(k) as i64;
    k += 1;
  }
  s as i32 + boxes.get(0).v
}
struct Bx { v: i32 }
fn main() -> i32 {
  fill(64)
}
`;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    const fill = result.ir!.funcs.find((f) => f.name === "fill")!;
    // The consuming loop is index 1 among fill's top-level whiles (0 is the
    // boxes build loop presize materialized... it stays a push loop here, so
    // the consuming loop is index 0's successor); count only the loop whose
    // body allocates.
    assert.ok(countHoistedInLoop(fill.body, 0) >= 2, "the xs sites hoist beside the escaping allocation");
    const instance = await instantiateRho(result.wasm!.slice());
    (instance.exports.main as () => number | bigint)();
  });

  it("stage B: a string append beside array sites keeps the arrays hoisted", () => {
    // concatN/rho_str_concat allocate fresh strings — header-neutral for the
    // other receivers; the string accumulator itself is poisoned by the same
    // call (its receiver rides the call's arguments).
    const source = `fn render(n: i32) -> i32 {
  let mut xs: Array[i32] = Array.new(n, 7);
  let mut out = "";
  let mut i = 0;
  while i < n {
    out += "\${xs.get(i)}";
    i += 1;
  }
  out.len() as i32 + xs.get(0)
}
fn main() -> i32 {
  render(16)
}
`;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    const render = result.ir!.funcs.find((f) => f.name === "render")!;
    assert.ok(countHoistedInLoop(render.body, 0) >= 1, "the array sites hoist beside the string append");
  });

  it("stage C: a scalar-only foreign call does not refuse the receivers", async () => {
    // The stage-C widening: a call whose every argument is a scalar
    // cannot reach any heap object (rho locals escape only through call
    // arguments and closure captures), so the loop's array sites hoist. The
    // callee is past the inliner's budget (three loops of its own).
    const source = `fn mix(a: i32, b: i32) -> i32 {
  let mut t = a;
  let mut i = 0;
  while i < 8 {
    t += i * b;
    i += 1;
  }
  while i < 16 {
    t += i + b;
    i += 1;
  }
  while i < 24 {
    t += i - b;
    i += 1;
  }
  t
}
fn drive(n: i32) -> i32 {
  let mut xs: Array[i32] = Array.new(n, 0);
  let mut i = 0;
  let mut state = 7;
  while i < n {
    state = mix(state, i & 255);
    xs.set(i, state & 4095);
    i += 1;
  }
  let mut s = 0;
  let mut k = 0;
  while k < n {
    s += xs.get(k);
    k += 1;
  }
  s
}
fn main() -> i32 {
  drive(32)
}
`;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    const drive = result.ir!.funcs.find((f) => f.name === "drive")!;
    // The stage-C claim lives in the loop the scalar call sits in (index 0
    // today): the set beside the `mix` call carries the hoisted header pair,
    // so the scalar-only call refused nothing. The consuming loop (index 1)
    // is the vectorizer's now — its sum walks the SIMD load spelling, and
    // the vector tail's get still rides its own hoisted pair — so the old
    // count-hoisted-sites-in-that-loop pin moved with the loop's owner.
    assert.ok(countHoistedInLoop(drive.body, 0) >= 1, "the array sites hoist beside the scalar call");
    const vectorLoads = countCallsInLoop(drive.body, 1, "rho_simd_load_i32x4_unchecked_b");
    assert.ok(vectorLoads >= 1, "the consuming loop rides the vectorizer's window spelling");
    const instance = await instantiateRho(result.wasm!.slice());
    (instance.exports.main as () => number | bigint)();
  });

  it("stage C: a call naming another heap local of unknown root still refuses", () => {
    // The alias chase is conservative where identity is unknown: a heap
    // parameter (or any multi-write heap local) may alias the receiver, so
    // a call passing it poisons the receiver even though the names differ —
    // when the callee's summary is "maybe". The pinned callee is therefore
    // a TRUE through-writer (the push through its parameter, padded past
    // the inliner's budget): a len-only body's summary answers "never" and
    // the companion pins carry that precision face.
    const source = `fn touch(mut xs: Array[i32], k: i32) -> i32 {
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
  xs.push(k);
  t
}
fn drive(n: i32, other: Array[i32]) -> i32 {
  let mut xs: Array[i32] = Array.new(n, 0);
  let mut i = 0;
  while i < n {
    xs.set(i, touch(other, i));
    i += 1;
  }
  xs.get(0)
}
fn main() -> i32 {
  let mut other: Array[i32] = Array.new(4, 1);
  other.push(2);
  drive(4, other)
}
`;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const drive = result.ir!.funcs.find((f) => f.name === "drive")!;
    // `other` is a heap parameter (unknown root, may alias xs's fresh
    // object under no law this pass has), so the may-write touch call
    // poisons xs.
    assert.equal(countHoistedInLoop(drive.body, 0), 0, "the unknown-root heap argument refuses the receiver");
  });

  it("stage C: an unknown-root argument to a read-only callee no longer refuses", () => {
    // The same aliasing shape with the summary cleared: `other` may alias
    // xs under no law, but the len-only callee answers "never" — the
    // unknown-root argument alone refuses nothing, the summary does the
    // talking. Before the cure the unnamed len read answered "maybe" and
    // the loop kept its per-iteration loads.
    const source = `fn touch(xs: Array[i32], k: i32) -> i32 {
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
  t + xs.len() as i32
}
fn drive(n: i32, other: Array[i32]) -> i32 {
  let mut xs: Array[i32] = Array.new(n, 0);
  let mut i = 0;
  while i < n {
    xs.set(i, touch(other, i));
    i += 1;
  }
  xs.get(0)
}
fn main() -> i32 {
  let mut other: Array[i32] = Array.new(4, 1);
  other.push(2);
  drive(4, other)
}
`;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const drive = result.ir!.funcs.find((f) => f.name === "drive")!;
    assert.ok(countHoistedInLoop(drive.body, 0) >= 1, "the read-only summary clears the unknown-root argument");
  });
});
