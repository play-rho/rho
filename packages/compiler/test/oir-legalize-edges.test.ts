import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The legalizer's edge pins (oir/legalize.ts). The constprop suite pins
 * the construction/legalization round-trip through the pass's own
 * helpers; these pins hold the faces the round-trip pins do not:
 *
 * - the move repair's honesty law: the repair fires only where the
 *   balance model would refuse — a clean body takes no copy at all, so
 *   a compile with the repair disabled (`RHO_REPAIR_OFF`, the walk's
 *   debug knob) must be byte-identical to the compile with the repair
 *   active, and skipping the function by name (`RHO_REPAIR_SKIP`) must
 *   change nothing either. A repair that perturbs a clean body — or a
 *   knob that stops working — reds here;
 * - the wide join: a thirty-arm match whose every arm reassigns the
 *   same four locals spells a join whose block arguments carry every
 *   disagreeing value; the legalizer materializes each incoming edge's
 *   hand-off and the run answers every arm exactly, leak-free;
 * - the deep carry: heap bindings carried through three nested loops,
 *   the innermost exiting through a labeled break across all three
 *   levels — the hand-off discipline every edge spells, held at the
 *   run with the leak counter.
 */

async function runMain(source: string): Promise<{ ended: "returned" | "trap"; out: string; live: number }> {
  const result = compile(source, { opt: "speed" });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.rcVerify?.ok, `the RC balance refused the build: ${JSON.stringify(result.rcVerify)}`);
  let out = "";
  const instance = await instantiateRho(result.wasm!.slice(), (t) => {
    out += t;
  });
  let ended: "returned" | "trap" = "returned";
  try {
    (instance.exports["main"] as () => unknown)();
  } catch {
    ended = "trap";
  }
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  return { ended, out, live };
}

/** The repair-adjacent shape: a match whose arms move heap values, a loop
 * carrying a heap binding beside them — every shape the repair's walk
 * models. A clean body: the repair must copy nothing. */
const REPAIR_ADJACENT = `enum Shape { Dot, Seg, Ring }

fn label(s: Shape, names: Array[string]) -> string {
  return match s {
    Shape.Dot => names.get(0),
    Shape.Seg => names.get(1),
    Shape.Ring => names.get(2),
  };
}

fn main() -> i32 {
  let mut names: Array[string] = Array.new(3, "x");
  names.set(0, "dot");
  names.set(1, "seg");
  names.set(2, "ring");
  let mut shown = "";
  let mut i = 0;
  while i < 3 {
    let shape = if i == 0 { Shape.Dot } else if i == 1 { Shape.Seg } else { Shape.Ring };
    shown = shown + label(shape, names);
    i += 1;
  }
  print(shown);
  0
}`;

const WIDE_MATCH_ARMS = 30;

const WIDE_JOIN = (() => {
  const variants = Array.from({ length: WIDE_MATCH_ARMS }, (_, k) => `V${k}`);
  const arms = variants
    .map((v, k) => `    E.${v} => { a = ${k} * 1; b = ${k} * 2; c = ${k} * 3; d = ${k} * 4; }`)
    .join("\n");
  return `enum E { ${variants.join(", ")} }

fn pick(e: E) -> i32 {
  let mut a = 0;
  let mut b = 0;
  let mut c = 0;
  let mut d = 0;
  match e {
${arms}
  }
  return a + b + c + d;
}

fn main() -> i32 {
  let mut total = 0;
  let mut k = 0;
  while k < ${WIDE_MATCH_ARMS} {
    let e = if k == 0 { E.V0 } else if k == 1 { E.V1 } else if k == 2 { E.V2 } else if k == 3 { E.V3 } else if k == 4 { E.V4 } else if k == 5 { E.V5 } else if k == 6 { E.V6 } else if k == 7 { E.V7 } else if k == 8 { E.V8 } else if k == 9 { E.V9 } else if k == 10 { E.V10 } else if k == 11 { E.V11 } else if k == 12 { E.V12 } else if k == 13 { E.V13 } else if k == 14 { E.V14 } else if k == 15 { E.V15 } else if k == 16 { E.V16 } else if k == 17 { E.V17 } else if k == 18 { E.V18 } else if k == 19 { E.V19 } else if k == 20 { E.V20 } else if k == 21 { E.V21 } else if k == 22 { E.V22 } else if k == 23 { E.V23 } else if k == 24 { E.V24 } else if k == 25 { E.V25 } else if k == 26 { E.V26 } else if k == 27 { E.V27 } else if k == 28 { E.V28 } else { E.V29 };
    total += pick(e);
    k += 1;
  }
  print(total);
  0
}`;
})();

const DEEP_CARRY = `fn main() -> i32 {
  let outer_s = "O";
  let mid_s = "M";
  let inner_s = "I";
  let mut shown = "";
  let mut i = 0;
  top: while i < 3 {
    let mut j = 0;
    while j < 3 {
      let mut k = 0;
      while k < 3 {
        if i == 1 && j == 1 && k == 1 { break top; }
        shown = shown + outer_s + mid_s + inner_s + " ";
        k += 1;
      }
      j += 1;
    }
    i += 1;
  }
  print(shown);
  print(outer_s + mid_s + inner_s);
  0
}`;

describe("oir-legalize-edges: the move repair's honesty law", () => {
  it("a clean body compiles byte-identically with the repair disabled", () => {
    const active = compile(REPAIR_ADJACENT, { opt: "speed" });
    assert.equal(active.ok, true, JSON.stringify(active.diagnostics));
    assert.ok(active.rcVerify?.ok, "the balance holds with the repair active");
    const off = process.env["RHO_REPAIR_OFF"];
    try {
      process.env["RHO_REPAIR_OFF"] = "1";
      const disabled = compile(REPAIR_ADJACENT, { opt: "speed" });
      assert.equal(disabled.ok, true, "the disabled walk must not turn a clean body into a refusal");
      assert.ok(disabled.rcVerify?.ok, "the balance holds with the repair disabled too");
      assert.equal(
        Buffer.compare(Buffer.from(active.wasm!), Buffer.from(disabled.wasm!)),
        0,
        "the repair copies nothing on a clean body: the bytes are identical",
      );
    } finally {
      if (off === undefined) delete process.env["RHO_REPAIR_OFF"];
      else process.env["RHO_REPAIR_OFF"] = off;
    }
  });

  it("skipping the function by name changes nothing on a clean body", () => {
    const active = compile(REPAIR_ADJACENT, { opt: "speed" });
    assert.equal(active.ok, true);
    const skip = process.env["RHO_REPAIR_SKIP"];
    try {
      process.env["RHO_REPAIR_SKIP"] = "main,label";
      const skipped = compile(REPAIR_ADJACENT, { opt: "speed" });
      assert.equal(skipped.ok, true);
      assert.ok(skipped.rcVerify?.ok, "the skipped functions stay balance-clean");
      assert.equal(
        Buffer.compare(Buffer.from(active.wasm!), Buffer.from(skipped.wasm!)),
        0,
        "the repair declines a clean body whether it walks it or skips it: the bytes are identical",
      );
    } finally {
      if (skip === undefined) delete process.env["RHO_REPAIR_SKIP"];
      else process.env["RHO_REPAIR_SKIP"] = skip;
    }
  });

  it("the repair-adjacent shape answers exactly and leak-free", async () => {
    const run = await runMain(REPAIR_ADJACENT);
    assert.equal(run.ended, "returned");
    assert.equal(run.out, "dotsegring", "the match's carriers move through the loop exact");
    assert.equal(run.live, 0);
  });
});

describe("oir-legalize-edges: the wide join", () => {
  it("a thirty-arm match reassigning four locals joins every edge's hand-off", async () => {
    const run = await runMain(WIDE_JOIN);
    assert.equal(run.ended, "returned");
    // Every arm hands 10*k through the join (k*1 + k*2 + k*3 + k*4):
    // the sum over k in 0..29 is 10 * 29 * 30 / 2.
    assert.equal(run.out, String(10 * (29 * 30) / 2), "every arm's four hand-offs land through the wide join");
    assert.equal(run.live, 0);
  });
});

describe("oir-legalize-edges: the deep carry", () => {
  it("heap bindings carried through three nested loops exit exactly through the labeled break", async () => {
    const run = await runMain(DEEP_CARRY);
    assert.equal(run.ended, "returned");
    // The walk visits: i=0 pays three j-arms (3+3+3 visits), i=1 pays the
    // j=0 arm (3 visits) and the j=1 arm's first k visit — then the labeled
    // break leaves all three levels at i=1, j=1, k=1. Thirteen spellings,
    // then the bindings still answer after the break.
    assert.equal(run.out, `${"OMI ".repeat(13)}OMI`, "the carried bindings spell through every level, then once after the break");
    assert.equal(run.live, 0);
  });
});
