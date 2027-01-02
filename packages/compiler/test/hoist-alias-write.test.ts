import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import { parse } from "../src/parser.js";
import { checkModule } from "../src/checker.js";
import { lowerModule } from "../src/lower.js";
import { oirFacts, __factsCorruption } from "../src/oir/facts.js";
import type { IrModule } from "../src/ir.js";

/**
 * The hoist stage-C judge's through-write closure, attacked at the two
 * producer classes the copy-level alias chase used to miss (the covwave9
 * lane's wrong-code finding and its cure, both pinned here).
 *
 * The summary's law: `paramWrites(callee, position)` answers "never" only
 * when the body provably writes nothing through the parameter's object —
 * including writes that ride a row the parameter's handle REACHES through a
 * producer the plain copy chase does not spell. Two real source shapes used
 * to mint such rows without joining the alias sets:
 *
 * - **The returned alias.** `let b = identity(arr); b.push(x)` mutates
 *   `arr` through the callee's return value; a summary that answered
 *   "never" let the hoist pin the array's header pair across the mutating
 *   call, the condition-spelled `a.len()` collapsed onto the stale word,
 *   and the loop stopped at the old length — size and speed printed 123
 *   where none printed 1315547 (the probe's own record). The cure joins a
 *   call result to the alias sets of the positions holding its arguments'
 *   slots (the cell-only extern family exempt — its results are elements
 *   or fresh objects, never an argument's own object).
 * - **The field write-through.** `mut h: Holder` with `h.arr === p` at the
 *   call site mutates `p` through the field read; the same stale-pin face
 *   fires. The cure joins a heap-typed field/payload/member read's result
 *   to every non-empty position's set.
 *
 * Every test here holds the end-to-end law: the value at `size` and
 * `speed` equals the value at `none` (the pass-free oracle), the RC
 * balance verifies, and clean runs are leak-free. The facts-level tests
 * pin the summary's answers directly — the truthfulness is the cure, and
 * a regression to a lying "never" reds before any codegen reads it.
 */

/** Compile, assert ok and RC balance, run main, assert leak-free. */
async function runMain(source: string, opt: "none" | "size" | "speed"): Promise<unknown> {
  const result = compile(source, { opt });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
  assert.ok(result.rcVerify?.ok, "RC balance must verify");
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const value = (instance.exports["main"] as () => unknown)();
  assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "leaked objects");
  return value;
}

/** The value must be identical at every opt level (the oracle law). */
async function valueAtEveryLevel(source: string): Promise<unknown[]> {
  const values: unknown[] = [];
  for (const opt of ["none", "size", "speed"] as const) {
    values.push(await runMain(source, opt));
  }
  assert.equal(values[1], values[0], `size diverged from none: ${values}`);
  assert.equal(values[2], values[0], `speed diverged from none: ${values}`);
  return values;
}

/** The lowered module's facts face (the summary pins read it directly). */
function factsOf(source: string): { facts: ReturnType<typeof oirFacts>; ir: IrModule } {
  const parsed = parse(source);
  const checked = checkModule(parsed.module, parsed.diagnostics, {});
  assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
  const ir = lowerModule(checked, { source });
  return { facts: oirFacts(ir), ir };
}

// The pads hold both callees past the inliner's body budget so the shape
// reaches the hoist as calls (the inlined spelling dissolves the alias into
// plain copy edges the chase already flows; the pad keeps the hole live).
const PAD30 = [
  "  let mut pad = 0;",
  ...Array.from({ length: 30 }, (_, k) => `  pad += ${k} * 2 - ${k};`),
].join("\n");

const IDENTITY_RETURN_PROG = `fn identity(a: Array[i32]) -> Array[i32] {
  let mut t = 0;
  let n = a.len();
  let mut i = 0;
  while i < n { t += a.get(i) * 3; i += 1; }
${PAD30}
  if t < 0 { let mut q: Array[i32] = Array.new(); q.push(t); return q; }
  a
}
fn pusher(arr: Array[i32]) -> i32 {
  let mut b = identity(arr);
  b.push(77);
${PAD30}
  b.len()
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(1); a.push(2); a.push(3);
  let mut fuel = 4;
  let mut i = 0;
  let mut s = 0;
  while i < a.len() {
    s = s * 10 + a.get(i);
    if fuel > 0 { s += pusher(a) * 0; fuel -= 1; }
    i += 1;
  }
  s
}
`;

const FIELD_WRITE_PROG = `struct Holder { arr: Array[i32] }
fn fieldPusher(p: Array[i32], mut h: Holder) -> i32 {
${PAD30}
  h.arr.push(77);
  h.arr.len()
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(1); a.push(2); a.push(3);
  let h = Holder { arr: a };
  let mut fuel = 4;
  let mut i = 0;
  let mut s = 0;
  while i < a.len() {
    s = s * 10 + a.get(i);
    if fuel > 0 { s += fieldPusher(a, h) * 0; fuel -= 1; }
    i += 1;
  }
  s
}
`;

describe("hoist-alias-write: the summary stays truthful through hidden aliases", () => {
  it("the returned alias answers maybe (the identity-return shape)", () => {
    const { facts, ir } = factsOf(IDENTITY_RETURN_PROG);
    const pusher = ir.funcs.find((f) => f.name === "pusher")!;
    const identity = ir.funcs.find((f) => f.name === "identity")!;
    // The lie's face: pusher writes through `arr` via identity's return
    // value; a "never" here let the hoist pin the stale header pair.
    assert.equal(facts.paramWrites(pusher, 0), "maybe", "the returned-alias through-write must answer maybe");
    // The cure is targeted: identity itself only reads its parameter, and
    // its scalar-only body keeps its "never" (the read-only callers the
    // inliner vouches stay vouched).
    assert.equal(facts.paramWrites(identity, 0), "never", "a read-only body must keep its never");
  });

  it("the field write-through answers maybe (the Holder-field shape)", () => {
    const { facts, ir } = factsOf(FIELD_WRITE_PROG);
    const fieldPusher = ir.funcs.find((f) => f.name === "fieldPusher")!;
    // Both positions: the push rides `h.arr`, a heap-typed field read whose
    // result can name `p` (the caller passes `Holder { arr: a }`), so the
    // through-write is visible from both parameters' sets.
    assert.equal(facts.paramWrites(fieldPusher, 0), "maybe", "the aliased field write-through must answer maybe for p");
    assert.equal(facts.paramWrites(fieldPusher, 1), "maybe", "the field write-through must answer maybe for h");
  });
});

describe("hoist-alias-write: the loop beside a hidden-alias mutator stays exact", () => {
  it("the returned-alias mutator keeps every iteration at every opt level", async () => {
    // none: the condition re-reads the growing length and the loop runs
    // seven iterations (s builds 1, 12, 123, then the pushed 77s read
    // through the reallocated buffer). A stale pin would stop it at three.
    const values = await valueAtEveryLevel(IDENTITY_RETURN_PROG);
    assert.equal(values[0], 1315547, `the oracle face: ${values[0]}`);
  });

  it("the field write-through mutator keeps every iteration at every opt level", async () => {
    const values = await valueAtEveryLevel(FIELD_WRITE_PROG);
    assert.equal(values[0], 1315547, `the oracle face: ${values[0]}`);
  });
});

describe("hoist-alias-write: the mutation proof (the lie the cure removes reds the pins)", () => {
  /** One corruption closure, cleared in `finally` (the seam's discipline:
   * no lie ever outlives its closure). */
  async function withCorruption<T>(body: () => Promise<T>): Promise<T> {
    __factsCorruption.paramWrites = () => "never";
    try {
      return await body();
    } finally {
      for (const k of Object.keys(__factsCorruption) as (keyof typeof __factsCorruption)[]) {
        delete __factsCorruption[k];
      }
    }
  }

  it("a forced never flips the returned-alias program to the stale-pin value", async () => {
    const truthful = await runMain(IDENTITY_RETURN_PROG, "speed");
    assert.equal(truthful, 1315547);
    const lied = await withCorruption(() => runMain(IDENTITY_RETURN_PROG, "speed"));
    // The lie re-arms the exact miscompile the cure removed: the header
    // pair pins across the mutating call, the condition collapses onto the
    // stale length, and the loop stops after three iterations.
    assert.equal(lied, 123, "the forced never must reproduce the stale-pin value, not a fresh face");
    // And the seam is clean afterwards.
    assert.equal(await runMain(IDENTITY_RETURN_PROG, "speed"), 1315547, "the lie must not outlive its closure");
  });
});

describe("hoist-alias-write: the hoisted shape's trap faces", () => {
  it("a zero-trip loop beside a hoisted receiver never fires the body's trap", async () => {
    // The header pair pins before the loop; the body (whose `get(5)` would
    // trap against the length-1 array) never runs. A hoisted header read
    // itself cannot trap — the receiver is a valid object and the pinned
    // words are plain loads — so both faces stay clean.
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(1);
  let n = 0;
  let mut i = 0;
  let mut s = 0;
  while i < n {
    print("x");
    s += a.get(5);
    i += 1;
  }
  print("done");
  s + 7
}
`;
    for (const opt of ["none", "speed"] as const) {
      let printed = "";
      const result = compile(src, { opt });
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      assert.ok(result.rcVerify?.ok, "RC balance must verify");
      const instance = await instantiateRho(result.wasm!.slice(), (t) => {
        printed += t;
      });
      assert.equal((instance.exports["main"] as () => unknown)(), 7, `${opt}: the loop must run zero times`);
      assert.equal(printed, "done", `${opt}: only the after-loop print fires`);
      assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "leaked objects");
    }
  });

  it("the first trapping site names the same class with the same pre-trap stdout at none and speed", async () => {
    // The loop traps at i == 0 (get(5) against the length-2 array) after
    // one print. The hoisted header pair must not move that first trap:
    // the pinned reads are header loads (cannot trap), the checked get
    // keeps its check, and the pre-trap stdout agrees byte for byte.
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(1); a.push(2);
  let n = 3;
  let mut i = 0;
  let mut s = 0;
  while i < n {
    print(i);
    s += a.get(5);
    i += 1;
  }
  s
}
`;
    const faces: { opt: string; printed: string; trap: string }[] = [];
    for (const opt of ["none", "speed"] as const) {
      let printed = "";
      const result = compile(src, { opt });
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      const instance = await instantiateRho(result.wasm!.slice(), (t) => {
        printed += t;
      });
      let trap = "";
      try {
        (instance.exports["main"] as () => unknown)();
        assert.fail(`${opt}: the run must trap`);
      } catch (err) {
        trap = String((err as Error).message).split("(")[0]!.trim();
      }
      faces.push({ opt, printed, trap });
    }
    assert.equal(faces[0]!.printed, faces[1]!.printed, `pre-trap stdout must agree: ${JSON.stringify(faces)}`);
    assert.equal(faces[0]!.printed, "0", "the trap fires at the first iteration, after one print");
    assert.equal(faces[0]!.trap, faces[1]!.trap, `the trap class must agree: ${JSON.stringify(faces)}`);
  });
});
