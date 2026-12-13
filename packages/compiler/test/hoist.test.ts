import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compile } from "../src/index.js";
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
    assert.equal(countHoisted(body), 0, "the wild set refuses the loop's hoist");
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
    assert.equal(countHoisted(body), 0, "the call refuses the loop's hoist");
  });
});
