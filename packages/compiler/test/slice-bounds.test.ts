import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  instantiateRho,
  TRAP_KIND_INDEX_OOB,
  TRAP_RECORD_ADDR,
} from "../src/index.js";
import type { IrModule } from "../src/ir.js";

/**
 * Bounds elision over slice receivers. A `Slice[T]` view is an anonymous
 * value struct — three function-local words with no alias — so the view's
 * len word cannot change under a call the way a heap collection's can, and
 * the proofs admit it as a bound. The elided shape is not a call rename
 * (the slice check is inline IR, not a runtime helper): the pass DELETES
 * the check group — the len word read, the two compares, the trap branch —
 * leaving the `*_unchecked` access the lowering already emitted.
 *
 * What fires today, and what this file pins beside it. The condition-
 * spelled bound (`while i < s.len()`, the interval law over the len-word
 * condition snapshot) deletes the groups whole under the substrate — the
 * condition-spelled describe below holds at zero. The gap-spelled bound
 * (`let n = s.len(); while i < n`) elides under the whole-window law's
 * accounting: the tie chases the snapshot's def through the copies to the
 * view's len word, the stability stretch starts at the length read's own
 * instruction (whatever ran before the snapshot cannot move the length
 * after it — the view creation's prefix is exactly what the snapshot
 * exists to skip), and where the loop-header plumbing carries the bound
 * through its own parameter the route-B one-time prelude proves the
 * window against the view's len word, spelling the first out-of-range
 * trap once outside the loop. The elided shape is zero in-loop traps, the
 * `_unchecked` renames, and the exact runs — the gap-spelled describe
 * holds it, the refusal twins (the rebound view, the foreign index, the
 * post-step sites) keep their checks beside it. The computed-bound
 * interval shape (`i < v.len() - 1`) rides the same accounting on the
 * interval side.
 */

/** __rho_trap calls inside `while` bodies of the module (loop-borne checks). */
function loopTrapCalls(ir: NonNullable<ReturnType<typeof compile>["ir"]>): number {
  let n = 0;
  const walk = (instrs: any[], inLoop: boolean): void => {
    for (const instr of instrs) {
      if (instr.k === "call" && instr.func === "__rho_trap" && inLoop) n += 1;
      else if (instr.k === "if") {
        walk(instr.then, inLoop);
        walk(instr.else, inLoop);
      } else if (instr.k === "while") {
        walk(instr.condInstrs, true);
        walk(instr.body, true);
      } else if (instr.k === "blockScope") {
        walk(instr.body, inLoop);
      }
    }
  };
  for (const fn of ir.funcs) walk(fn.body, false);
  return n;
}

/** The same count scoped to one function: the body that actually runs the
 * loop once a small helper spliced into its caller (the IR keeps the
 * helper's own untouched copy beside the spliced one, and both carry the
 * loop's checks — the caller's copy is the one the residue law names). */
function loopTrapCallsIn(ir: NonNullable<ReturnType<typeof compile>["ir"]>, name: string): number {
  let n = 0;
  const walk = (instrs: any[], inLoop: boolean): void => {
    for (const instr of instrs) {
      if (instr.k === "call" && instr.func === "__rho_trap" && inLoop) n += 1;
      else if (instr.k === "if") {
        walk(instr.then, inLoop);
        walk(instr.else, inLoop);
      } else if (instr.k === "while") {
        walk(instr.condInstrs, true);
        walk(instr.body, true);
      } else if (instr.k === "blockScope") {
        walk(instr.body, inLoop);
      }
    }
  };
  const fn = ir.funcs.find((f) => f.name === name);
  if (fn) walk(fn.body, false);
  return n;
}

function allCalls(ir: IrModule): string[] {
  const out: string[] = [];
  const walk = (instrs: any[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call") out.push(instr.func);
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
  for (const fn of ir.funcs) walk(fn.body);
  return out;
}

/** Compile with the standard assertions and return the IR. */
function compileOk(source: string): NonNullable<ReturnType<typeof compile>["ir"]> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.ir);
  return result.ir;
}

/** Compile with the standard assertions and run main, catching traps. */
async function run(
  source: string,
): Promise<{ ret: unknown; trapped: boolean; live: number; kind: number; index: number; length: number }> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.ir);
  assert.equal(result.rcVerify?.ok, true, "RC balance must verify");
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  let ret: unknown;
  let trapped = false;
  try {
    ret = (instance.exports["main"] as () => unknown)();
  } catch {
    trapped = true;
  }
  const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
  return {
    ret,
    trapped,
    live: (instance.exports["__rho_live_objects"] as () => number)(),
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
  };
}

/** Four-element array, a window over it, the view binding and its bound. */
const SETUP = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  let mut s = a[0..4];
  let n = s.len();
  let mut i = 0;
`;

describe("slice bounds: the gap-spelled bound elides under the whole-window law (the snapshot's own window), the runs stay exact", () => {
  it("a gap-spelled user while deletes its check group and computes the same values", async () => {
    // The whole-window law cures the old snapshotted-length residue: the
    // tie chases the snapshot `n` through the copies to the view's len
    // word, and the stability stretch starts at the length read's own
    // instruction — the view creation's prefix (the pushes, the slice run)
    // is exactly what the snapshot exists to skip. The loop-header
    // plumbing carries the bound through its own parameter, so the proof
    // rides the one-time prelude: the check group deletes, the access
    // renames, and the chain spells the first out-of-range trap once
    // outside the loop.
    const src = `${SETUP
    }  let mut acc = 0;
  while i < n {
    acc += s[i];
    i += 1;
  }
  acc
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "the check group deleted: no loop-borne trap");
    assert.ok(allCalls(ir).some((n) => n.startsWith("rho_array_get_unchecked")), "the unchecked twin the lowering emitted");
    const r = await run(src);
    assert.equal(r.ret, 9, "3 + 1 + 4 + 1");
    assert.equal(r.trapped, false);
    assert.equal(r.live, 0);
  });

  it("a write site deletes both check groups and the write lands", async () => {
    // Both groups (read + write) delete under the same snapshot window:
    // the one-time prelude proves the loop's whole range against the
    // view's len word, and the writes stay visible through the owner
    // array.
    const src = `${SETUP
    }  while i < n {
    s[i] = s[i] + 10;
    i += 1;
  }
  s[0] * 1000 + s[3]
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "read and write check groups deleted");
    const r = await run(src);
    assert.equal(r.ret, 13011, "the writes are visible through the owner array");
    assert.equal(r.live, 0);
  });

  it("the GVN-shared shape deletes all three groups and computes the same values", async () => {
    // All three groups (the write and the two reads) delete under the one
    // prelude; the run answers the doubled-window checksum exactly.
    const src = `${SETUP
    }  let mut acc = 0;
  while i < n {
    s[i] = s[i] * 2;
    acc += s[i];
    i += 1;
  }
  acc * 10 + s[0]
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "all three check groups deleted");
    const r = await run(src);
    assert.equal(r.ret, 186, "doubled window 6+2+8+2 = 18, x10 + the doubled s[0]=6");
    assert.equal(r.live, 0);
  });

  it("for-in over a view elides the implicit element check", async () => {
    const src = `fn sum(v: Slice[i32]) -> i32 {
  let mut t = 0;
  for x in v { t += x; }
  t
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  sum(a[0..4])
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "the for-in element check must be gone");
    const r = await run(src);
    assert.equal(r.ret, 9);
    assert.equal(r.live, 0);
  });

  it("a view parameter roots the law the same way a local does", async () => {
    const src = `fn doubled(v: Slice[i32]) -> i32 {
  let n = v.len();
  let mut i = 0;
  let mut acc = 0;
  while i < n {
    acc += v[i] * 2;
    i += 1;
  }
  acc
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  doubled(a[1..4])
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "the parameter view's check must be gone");
    const r = await run(src);
    assert.equal(r.ret, 12, "(1 + 4 + 1) x 2");
    assert.equal(r.live, 0);
  });

  it("a foreign call taking the view elides under the snapshot window and answers exactly", async () => {
    // A view's words are function-local copies: a callee receives copies,
    // cannot write back (returns are refused) and cannot change the
    // window, so the foreign call inside the loop never joined the
    // stability stretch — and under the whole-window law the snapshot tie
    // now proves the loop outright. The check group deletes, the access
    // renames, the one-time chain spells the trap; the interval-law twin
    // at the bottom of the file pins the same contrast where the loop
    // bound is the condition spelling.
    const src = `fn take(v: Slice[i32]) -> i32 {
  let mut t = 0;
  for x in v { t += x; }
  t
}
${SETUP}
  let mut acc = 0;
  while i < n {
    acc += s[i] + take(s);
    i += 1;
  }
  acc
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "the check group deleted, foreign call notwithstanding");
    const r = await run(src);
    assert.equal(r.ret, 45, "each iteration: s[i] + 9 summed over 3,1,4,1");
    assert.equal(r.live, 0);
  });

  it("a byte view and an i64 view delete their gap-spelled checks and answer exactly", async () => {
    // Both slot helpers' views ride the same snapshot window: the
    // gap-spelled bound's check group deletes (the one-time chain spells
    // the trap outside the loop), and the runs answer exactly, leak-free.
    const bytes = `fn main() -> i32 {
  let mut b = Bytes.new();
  b.push(10); b.push(20); b.push(30);
  let w = b[0..3];
  let n = w.len();
  let mut i = 0;
  let mut acc = 0;
  while i < n {
    acc += w[i] as i32;
    i += 1;
  }
  acc
}
`;
    assert.equal(loopTrapCalls(compileOk(bytes)), 0, "the byte view's check group deleted");
    const rb = await run(bytes);
    assert.equal(rb.ret, 60);
    assert.equal(rb.live, 0);

    const wide = `fn main() -> i64 {
  let mut a: Array[i64] = Array.new();
  a.push(1); a.push(2); a.push(3);
  let w = a[0..3];
  let n = w.len();
  let mut i = 0;
  let mut acc: i64 = 0;
  while i < n {
    acc += w[i];
    i += 1;
  }
  acc
}
`;
    assert.equal(loopTrapCalls(compileOk(wide)), 0, "the i64 view's check group deleted");
    const rw = await run(wide);
    assert.equal(rw.ret, 6n);
    assert.equal(rw.live, 0);
  });

  it("a nested loop's site elides under the outer snapshot window and computes the same values", async () => {
    // The contributing-chase law: the site's index composes over the OUTER
    // loop's induction only — the inner counter never contributes — so the
    // outer snapshot tie governs the nested site outright and the check
    // deletes. The run answers exactly.
    const src = `${SETUP
    }  let mut acc = 0;
  let mut j = 0;
  while i < n {
    while j < 2 {
      acc += s[i];
      j += 1;
    }
    i += 1;
  }
  acc * 100 + j
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "the check group deleted under the outer proof");
    const r = await run(src);
    assert.equal(r.ret, 602, "s[0] twice (inner runs only while j < 2), x100 with j at 2");
    assert.equal(r.live, 0);
  });
});

describe("slice bounds: the interval law elides the condition-spelled bound", () => {
  it("while i < s.len() deletes every check group and computes the same values", async () => {
    // The v1 refusal's flip: the len word read is a condition snapshot — the
    // condition re-runs at the head of every iteration and the body walk
    // refuses the one mutator a view has (a rebind) — so the len word feeds
    // the same interval proof the heap shapes use, and the check group
    // deletes for pre-step sites (the pre-step law is inside the interval:
    // a post-step site's high endpoint reaches the word itself and the
    // slack folds to 0).
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  let mut s = a[0..4];
  let mut i = 0;
  let mut acc = 0;
  while i < s.len() {
    acc += s[i];
    i += 1;
  }
  acc
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "the loop's check group must be gone");
    assert.equal(allCalls(ir).filter((n) => n === "__rho_trap").length, 1, "exactly the view creation's check remains");
    const r = await run(src);
    assert.equal(r.ret, 9, "3 + 1 + 4 + 1");
    assert.equal(r.trapped, false);
    assert.equal(r.live, 0);
  });

  it("a condition-spelled write site (read-modify-write, GVN-shared compares) deletes all groups", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  let mut s = a[0..4];
  let mut i = 0;
  while i < s.len() {
    s[i] = s[i] * 2;
    i += 1;
  }
  s[0] * 1000 + s[3]
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "read and write check groups must be gone");
    const r = await run(src);
    assert.equal(r.ret, 6002, "the writes are visible through the owner array (6, 2)");
    assert.equal(r.live, 0);
  });

  it("a condition-spelled fill stores through the view without its checks", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(0); a.push(0); a.push(0); a.push(0);
  let mut s = a[0..4];
  let mut i = 0;
  while i < s.len() {
    s[i] = i * 2 + 1;
    i += 1;
  }
  s[0] * 100 + s[1] * 10 + s[2]
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "the fill's check groups must be gone");
    const r = await run(src);
    assert.equal(r.ret, 135, "1, 3, 5 painted through the owner");
    assert.equal(r.live, 0);
  });

  it("a view parameter and a computed bound keep the site's check (the residue) and answer exactly", async () => {
    // `while i < v.len() - 1`: the interval law reads the len-word atom,
    // but the bound's arithmetic over it does not fold into the entry
    // interval yet (the same capability accounting — the flip slice's
    // residue record). The site keeps its check and the run answers
    // exactly: the sum over the first three elements, the last index
    // excluded by the bound.
    const src = `fn headSum(v: Slice[i32]) -> i32 {
  let mut i = 0;
  let mut t = 0;
  while i < v.len() - 1 {
    t += v[i];
    i += 1;
  }
  t
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  headSum(a[0..4])
}
`;
    const ir = compileOk(src);
    // headSum's entry measures within the body budget, so the inliner splices
    // it into main; the residue law names the copy that runs (main's), and
    // the IR keeps headSum's own untouched copy beside it.
    assert.equal(loopTrapCallsIn(ir, "main"), 1, "the surviving check (the residue)");
    const r = await run(src);
    assert.equal(r.ret, 8, "3 + 1 + 4, the last index excluded by the bound");
    assert.equal(r.live, 0);
  });

  it("a foreign call taking the view does NOT refuse the interval law (a view is a value)", async () => {
    // The heap interval law refuses every foreign call in the body: a call
    // could reach the collection through an alias and change its length. A
    // view's words are function-local copies — a callee receives copies,
    // cannot write back and cannot change the window — so a loop whose only
    // tracked receiver is the view keeps the proof (the counting law's own
    // stance, now the interval law's too). The rule is scoped: the moment a
    // heap law sits beside the slice bound, the foreign call refuses the
    // loop (pinned below).
    const src = `fn take(v: Slice[i32]) -> i32 {
  let mut t = 0;
  for x in v { t += x; }
  t
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  let mut s = a[0..4];
  let mut i = 0;
  let mut acc = 0;
  while i < s.len() {
    acc += s[i] + take(s);
    i += 1;
  }
  acc
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "the view's check must survive the foreign call");
    const r = await run(src);
    assert.equal(r.ret, 45, "each iteration: s[i] + 9 summed over 3,1,4,1");
    assert.equal(r.live, 0);
  });

  it("a byte view elides through its own helper under the condition spelling", async () => {
    const src = `fn main() -> i32 {
  let mut b = Bytes.new();
  b.push(10); b.push(20); b.push(30);
  let w = b[0..3];
  let mut i = 0;
  let mut acc = 0;
  while i < w.len() {
    acc += w[i] as i32;
    i += 1;
  }
  acc
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "the byte view's check must be gone");
    const r = await run(src);
    assert.equal(r.ret, 60);
    assert.equal(r.live, 0);
  });

  it("a nested loop's site on the condition-spelled counter elides under the outer proof", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  let mut s = a[0..4];
  let mut i = 0;
  let mut acc = 0;
  let mut j = 0;
  while i < s.len() {
    while j < 2 {
      acc += s[i];
      j += 1;
    }
    i += 1;
  }
  acc * 100 + j
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "the outer counter bounds the nested site");
    const r = await run(src);
    assert.equal(r.ret, 602, "s[0] twice (inner runs only while j < 2), x100 with j at 2");
    assert.equal(r.live, 0);
  });

  it("the mixed window elides the second view's sites through the one-time chain", async () => {
    // The mixed window: the loop's condition ties the bound view's len
    // word (route A governs w's own sites outright), and the copy target's
    // sites ride the one-time chain spelled once against that tie — the
    // chain compares the second view's len word against the tie before the
    // loop, so every site on both views renames and no loop-borne trap
    // remains. The in-range copy answers exactly, leak-free.
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  let mut b: Array[i32] = Array.new();
  b.push(0); b.push(0); b.push(0); b.push(0);
  let w = a[0..4];
  let mut t = b[0..4];
  let mut i = 0;
  while i < w.len() {
    t[i] = w[i];
    i += 1;
  }
  t[0] * 1000 + t[3]
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "no loop-borne trap on either view");
    const calls = allCalls(ir);
    assert.ok(calls.some((n) => n.startsWith("rho_array_get_unchecked")), "the bound view's read elided");
    assert.ok(calls.some((n) => n.startsWith("__rho_trap")), "the one-time chain's trap spells outside the loop");
    const r = await run(src);
    assert.equal(r.ret, 3001, "the copy landed unchecked and exact");
    assert.equal(r.live, 0);
  });

  it("the mixed window's chain keeps the first out-of-range trap exact", async () => {
    // The first-trapping-site law the chain must preserve: with the copy
    // target shorter than the tie, the checked spelling runs the in-range
    // iterations and traps at the second view's own site (t[2], its length
    // 2) — the chain spells exactly that record before the loop.
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  let mut b: Array[i32] = Array.new();
  b.push(0); b.push(0);
  let w = a[0..4];
  let mut t = b[0..2];
  let mut i = 0;
  while i < w.len() {
    t[i] = w[i];
    i += 1;
  }
  0
}
`;
    compileOk(src);
    const r = await run(src);
    assert.equal(r.trapped, true, "the shortened second view traps");
    assert.equal(r.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(r.index, 2);
    assert.equal(r.length, 2);
  });
});

describe("slice bounds: the refusals keep the check (and the trap)", () => {
  it("a post-step site keeps its check and traps at the view's edge", async () => {
    // The counting law's pre-step gate (shared with the interval analysis):
    // the step may have run before the second site, and its observed value
    // reaches the bound itself. The pre-step first site still elides.
    const src = `${SETUP
    }  let mut acc = 0;
  while i < n {
    acc += s[i];
    i += 1;
    acc += s[i];
  }
  acc
}
`;
    const names = allCalls(compileOk(src));
    assert.ok(names.some((n) => n.startsWith("rho_array_get_unchecked")), "the pre-step get elides");
    const r = await run(src);
    assert.equal(r.trapped, true, "the post-step get must trap at s[4]");
    assert.equal(r.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(r.index, 4);
    assert.equal(r.length, 4);
  });

  it("a rebound view binding inside the loop keeps every check", async () => {
    // The one writer the value semantics cannot excuse: rebinding the view
    // slot changes the words every later site reads. The re-slice (which
    // moves nothing) is the legal rebinding spelling; after it the window
    // holds two elements and the check at s[2] MUST fire — the trap twin
    // proves the kept check is the live one.
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  let mut s = a[0..4];
  let n = s.len();
  let mut i = 0;
  let mut acc = 0;
  while i < n {
    acc += s[i];
    if i == 0 { s = s[0..2]; }
    i += 1;
  }
  acc
}
`;
    const ir = compileOk(src);
    assert.ok(loopTrapCalls(ir) > 0, "the rebound view keeps its checks");
    const r = await run(src);
    assert.equal(r.trapped, true);
    assert.equal(r.index, 2);
    assert.equal(r.length, 2);
  });

  it("a foreign index (the counter minus one) keeps its check", async () => {
    const src = `${SETUP
    }  let mut acc = 0;
  while i < n {
    acc += s[i - 1];
    i += 1;
  }
  acc
}
`;
    assert.ok(loopTrapCalls(compileOk(src)) > 0, "s[i - 1] is not the bare counter");
  });

  it("a post-step site keeps its check under the condition spelling and traps at the view's edge", async () => {
    // The interval twin of the counting law's pre-step gate: the step may
    // have run before the second site, and the interval shift puts its high
    // endpoint at the len word itself — slack 0, the check stays. The
    // pre-step first site still elides.
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  let mut s = a[0..4];
  let mut i = 0;
  let mut acc = 0;
  while i < s.len() {
    acc += s[i];
    i += 1;
    acc += s[i];
  }
  acc
}
`;
    const names = allCalls(compileOk(src));
    assert.ok(names.some((n) => n.startsWith("rho_array_get_unchecked")), "the pre-step get elides");
    const r = await run(src);
    assert.equal(r.trapped, true, "the post-step get must trap at s[4]");
    assert.equal(r.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(r.index, 4);
    assert.equal(r.length, 4);
  });

  it("a re-slice rebind inside the condition-spelled loop keeps every check", async () => {
    // The one mutator a view has: rebinding the slot changes the words the
    // condition re-derives its bound from, so the law's "one exact value per
    // run" premise dies and the walk refuses the loop. (The counting law's
    // rebound pin above traps because ITS bound is the pre-loaded snapshot;
    // the condition spelling re-reads the word and self-limits the loop —
    // the refusal here guards the proof's exactness, not a live read past
    // the window.) The kept checks still run and answer the rebind's value.
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  let mut s = a[0..4];
  let mut i = 0;
  let mut acc = 0;
  while i < s.len() {
    acc += s[i];
    if i == 0 { s = s[0..2]; }
    i += 1;
  }
  acc
}
`;
    const ir = compileOk(src);
    assert.ok(loopTrapCalls(ir) > 0, "the rebound view keeps its checks");
    const r = await run(src);
    assert.equal(r.trapped, false, "the re-read condition self-limits at the new bound");
    assert.equal(r.ret, 4, "3 + 1, the rebind's own window");
    assert.equal(r.live, 0);
  });

  it("a foreign index (the counter minus one) keeps its check under the condition spelling", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  let mut s = a[0..4];
  let mut i = 0;
  let mut acc = 0;
  while i < s.len() {
    acc += s[i - 1];
    i += 1;
  }
  acc
}
`;
    assert.ok(loopTrapCalls(compileOk(src)) > 0, "s[i - 1]'s interval dips below zero");
  });

  it("a heap law beside the slice bound stays strict: a foreign call refuses the loop", async () => {
    // The view's own looseness (a view is a value) is scoped to loops whose
    // every tracked receiver is a view. With an array snapshot in play, the
    // foreign call could reach THAT receiver through an alias — the heap
    // rules refuse the loop and nothing elides. (The heap receiver is a
    // second array: one binding yields one root view, so the array the
    // window borrows is moved and cannot be named here at all.) The value-
    // neutral padding keeps `take` past the inliner's body budget: the law
    // this pin names is the FOREIGN call's refusal, so the call must
    // survive to the bounds pass.
    const src = `fn take(v: Slice[i32]) -> i32 {
  let mut t = 0;
  for x in v { t += x; }
  let mut pad = 0;
  let mut k = 0;
  while k < 4 {
    pad += k * 5 - k * 3 - k - k;
    pad -= k * 5 - k * 3 - k - k;
    k += 1;
  }
  let mut k2 = 0;
  let mut pad2 = 0;
  while k2 < 3 {
    pad2 += k2 * 7 - k2 * 4 - k2 - k2 - k2;
    pad2 -= k2 * 7 - k2 * 4 - k2 - k2 - k2;
    k2 += 1;
  }
  t + pad + pad2
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  let mut b: Array[i32] = Array.new();
  b.push(1); b.push(2); b.push(3); b.push(4);
  let mut s = a[0..4];
  let n = b.len();
  let mut i = 0;
  let mut acc = 0;
  while i < s.len() {
    acc += b.get(i) + take(s);
    i += 1;
  }
  acc * 10 + n
}
`;
    const ir = compileOk(src);
    // Scope to main: `take`'s own body legitimately elides its for-in read.
    const mainFn = ir.funcs.find((f) => f.name === "main");
    const mainCalls: string[] = [];
    const walkMain = (instrs: any[]): void => {
      for (const ins of instrs) {
        if (ins.k === "call") mainCalls.push(ins.func);
        else if (ins.k === "if") {
          walkMain(ins.then);
          walkMain(ins.else);
        } else if (ins.k === "while") {
          walkMain(ins.condInstrs);
          walkMain(ins.body);
        } else if (ins.k === "blockScope") {
          walkMain(ins.body);
        }
      }
    };
    walkMain(mainFn?.body ?? []);
    // An array read's check lives inside the runtime helper (the slice check
    // is the inline one), so the marker here is the NAME: the heap read
    // keeps its checked helper, renamed by nothing.
    assert.ok(!mainCalls.some((n) => String(n).startsWith("rho_array_get_unchecked")), "the heap read was not renamed");
    const r = await run(src);
    assert.equal(r.ret, 464, "(10 + 4x9) x10 + 4 — computed with checks intact");
    assert.equal(r.live, 0);
  });

  it("a descending walk keeps its checks (an entry-list len word is not a condition snapshot)", async () => {
    // The len word appears in the counter's INIT, not in the condition: the
    // interval law has no snapshot to seed from, so the walk keeps its
    // checks. The honest boundary of the condition-spelled extension.
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  let mut s = a[0..4];
  let mut j = s.len() - 1;
  let mut acc = 0;
  while j >= 0 {
    acc += s[j];
    j -= 1;
  }
  acc
}
`;
    assert.ok(loopTrapCalls(compileOk(src)) > 0, "no condition snapshot, no deletion");
    const r = await run(src);
    assert.equal(r.ret, 9, "checked walk still sums 3+1+4+1");
    assert.equal(r.live, 0);
  });

  it("the bulk byte rewrite still refuses a slice window (the scalar loop stays)", async () => {
    // The bulk fill/copy recognition consumes the bounds proofs but its
    // flat-body law and receiver chase are keyed on collections, not views:
    // a byte-view fill keeps its scalar loop (checks now deleted by the
    // interval law above, the store helper untouched) and no bulk helper
    // call is emitted. Fill/copy over a slice window stays a named
    // follow-up, not a silent fire.
    const src = `fn main() -> i32 {
  let mut b = Bytes.new();
  b.push(0); b.push(0); b.push(0); b.push(0);
  let mut w = b[0..4];
  let mut i = 0;
  while i < w.len() {
    w[i] = 7;
    i += 1;
  }
  w[0] as i32 + w[3] as i32
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "the interval law still deletes the store's check group");
    const calls = allCalls(ir);
    assert.ok(calls.some((n) => n.startsWith("rho_bytes_set_unchecked")), "the scalar store remains");
    assert.ok(!calls.some((n) => n.startsWith("__rho_bytes_fill") || n.startsWith("__rho_bytes_copy")), "no bulk rewrite over a view");
    const r = await run(src);
    assert.equal(r.ret, 14);
    assert.equal(r.live, 0);
  });

  it("a site outside any proven loop keeps its check", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  let mut s = a[0..4];
  s[2]
}
`;
    // The creation check and the bare s[2] check are both top-level: two
    // trap calls, neither loop-borne.
    const total = allCalls(compileOk(src)).filter((n) => n === "__rho_trap").length;
    assert.ok(total >= 2, "no counting proof, no deletion");
    const r = await run(src);
    assert.equal(r.ret, 4);
  });
});
