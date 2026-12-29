import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  instantiateRho,
  lowerModule,
  offsetToLineCol,
  TRAP_RECORD_ADDR,
} from "../src/index.js";
import { pipelineConfigOf, runPassPipeline } from "../src/pipeline.js";
import { oirFacts, __factsCorruption } from "../src/oir/facts.js";
import type { IrFunc } from "../src/ir.js";

/**
 * The mutation proofs: the facts layer's analyses are load-bearing, proved
 * honestly. For each planted wrong fact the SAME program is compiled twice —
 * once through the untouched pipeline (the true-fact run, the oracle) and
 * once with the lie planted through `__factsCorruption`, the facts layer's
 * test-only corruption seam (every hook is per-facet, named for testing, and
 * read by no production code) — and the lied compile must diverge from the
 * oracle observably: wrong output bytes, a lost trap record, or a pinned
 * stale header. Never green-with-wrong-answer.
 *
 * Three mutations, each naming its consuming pass:
 *
 * - **A false "read-only" callee summary** (`paramWrites` forced "never" for
 *   a callee that pushes through its parameter) flows through the hoist
 *   pass's stage-C judge (`oir/hoist.ts`): the true summary poisons the
 *   receiver, the lie clears it, the header-word pair is pinned before the
 *   loop, and every in-loop `len` reads the STALE word — the printed
 *   lengths stay at the pre-loop value while the array grows underneath.
 * - **A false range fact that under-states a loop bound** (`rangeOf` forced
 *   to the constant interval [0, 0]) flows through the bounds pass's window
 *   gate (`oir/bounds.ts`): the gate composes the loop seed's interval from
 *   the same query it later cross-checks, so a lie that narrows the seed
 *   past truth poisons the proof itself — the rename fires, and a loop
 *   seeded from a runtime element silently reads past the receiver's
 *   length where the checked spelling traps at the first out-of-range
 *   access with the exact record.
 * - **A false alias fact** (`mayAlias` forced false) flows through the same
 *   hoist judge's alias half (`makeAliasJudge`): two bindings naming one
 *   object must poison the receiver through the query; the lie answers
 *   "cannot alias" for the pair and the stale pin fires as in the first
 *   mutation.
 *
 * The seam's discipline, kept by every test here: the hooks are cleared in
 * a `finally` (no lie ever outlives its closure), and both compiles run
 * through the RC balance verifier and the leak counter — the miscompiles
 * these lies produce are semantic, not balance breakage, and the tests hold
 * that line.
 */

/** Install a corruption hook for the duration of one closure. */
async function withCorruption<T>(hook: () => void, body: () => Promise<T>): Promise<T> {
  hook();
  try {
    return await body();
  } finally {
    for (const k of Object.keys(__factsCorruption) as (keyof typeof __factsCorruption)[]) {
      delete __factsCorruption[k];
    }
  }
}

interface RunView {
  ended: "returned" | "trap";
  out: string;
  live: number | undefined;
  record: number[] | undefined;
}

/** Compile (asserting the build and its RC balance), run main, and answer
 * the run's shape: stdout, trap-or-return, the leak counter and, after a
 * trap, the six record words. */
async function runMain(
  source: string,
  opts?: Parameters<typeof compile>[1],
): Promise<{ compiled: ReturnType<typeof compile>; run: RunView }> {
  const compiled = compile(source, opts);
  assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
  assert.ok(compiled.rcVerify?.ok, `the RC balance check refused the build: ${JSON.stringify(compiled.rcVerify)}`);
  let out = "";
  let record: number[] | undefined;
  let ended: "returned" | "trap" = "returned";
  let live: number | undefined;
  const instance = await instantiateRho(compiled.wasm!.slice(), (t) => {
    out += t;
  });
  try {
    (instance.exports["main"] as () => unknown)();
    live = (instance.exports["__rho_live_objects"] as () => number)();
  } catch {
    ended = "trap";
    const mem = (instance.exports["memory"] as WebAssembly.Memory | undefined) ??
      (instance.exports["mem"] as WebAssembly.Memory | undefined);
    if (mem !== undefined) {
      const dv = new DataView(mem.buffer);
      record = [0, 4, 8, 12, 16, 20].map((o) => dv.getInt32(TRAP_RECORD_ADDR + o, true));
    }
  }
  return { compiled, run: { ended, out, live, record } };
}

/** One function's call names (with the elided flag) through nesting. */
function callsIn(ir: NonNullable<ReturnType<typeof compile>["ir"]>, fnName: string, prefix?: string): string[] {
  const fn = ir.funcs.find((f) => f.name === fnName);
  assert.ok(fn !== undefined, `function ${fnName} not in the module`);
  const out: string[] = [];
  const walk = (list: IrFunc["body"]): void => {
    for (const instr of list) {
      if (instr.k === "call" && (prefix === undefined || instr.func.startsWith(prefix))) {
        out.push(instr.func + (instr.elided ? "*" : ""));
      } else if (instr.k === "if") {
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

// ---------------------------------------------------------------------------
// Mutation (a): the false "read-only" callee summary, at the hoist's judge.
// The callee must SURVIVE inlining (a summary nobody consults proves
// nothing), hence the padded body — past the inliner's per-callee body
// budget — whose one real effect is the push through its parameter.
// ---------------------------------------------------------------------------

const PAD_LINES = Array.from({ length: 24 }, (_, k) => `  let p${k} = a.len() + ${k} - ${k};`).join("\n");

const THROUGH_WRITER = `fn feed(mut a: Array[i32]) {
${PAD_LINES}
  a.push(7);
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new(1, 5);
  let mut i = 0;
  while i < 3 {
    feed(a);
    print(a.len());
    i += 1;
  }
  0
}`;

// ---------------------------------------------------------------------------
// Mutation (b): the false range fact that under-states a loop bound. The
// loop's seed is an element read (its true interval is unknown — the gate
// refuses), and the second call seeds it negative so the checked spelling
// traps at the first access with the exact record.
// ---------------------------------------------------------------------------

const SEEDED_WALK = `fn walk(a: Array[i32], base: Array[i32]) -> i32 {
  let n = a.len();
  let mut s = 0;
  let mut i = base.get(0);
  while i < n { s += a.get(i); i += 1; }
  s
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new(8, 7);
  let mut base: Array[i32] = Array.new(1, 2);
  print(walk(a, base));
  base.set(0, 0 - 3);
  print(walk(a, base));
  0
}`;

// ---------------------------------------------------------------------------
// Mutation (c): the false alias fact. Two bindings, one object: `poke`
// grows the array through `b` while the loop reads `a`'s length word.
// ---------------------------------------------------------------------------

const ALIASED_WRITER = `fn poke(mut x: Array[i32]) {
  x.push(99);
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new(1, 5);
  let b = a;
  let mut i = 0;
  while i < 3 {
    poke(b);
    print(a.len());
    i += 1;
  }
  0
}`;

// ---------------------------------------------------------------------------
// The finding witness: a through-writer whose summary the BOUNDS-time face
// once answered wrongly. `shrink` pops through its parameter; its body is
// padded past the inliner's budget so the call (and the summary query)
// survives to the bounds pass. The true answer is "maybe"; before the
// closure cure the pre-bounds face answered "never" — the pop's receiver
// rode a fresh NON-heap i32 row a `loadLocal` filled, and the summary's
// alias closure only grew across HEAP-typed `storeLocal`/`declareLocal`
// hand-offs, so the row never joined the parameter's alias set. The cure
// grows the closure across every handle-defining op regardless of the
// row's heapness and exempts only the runtime's cell-access family from
// the extern rule; both faces now answer the true summary, and the
// behavioral pins below hold the compiled program to the checked
// spelling's law.
// ---------------------------------------------------------------------------

const POP_PAD = Array.from({ length: 24 }, (_, k) => `  let q${k} = b.len() + ${k} - ${k};`).join("\n");

const SHRINKING_WALK = `fn shrink(mut b: Array[i32]) {
${POP_PAD}
  b.pop();
}
fn walk(a: Array[i32], alias: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    shrink(alias);
    s += a.get(i);
    i += 1;
  }
  s
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new(4, 7);
  print(walk(a, a));
  print(a.len());
  0
}`;

/** The flat through-writer: the same pop, small enough to inline. */
const SHRINKING_FLAT = SHRINKING_WALK.replace(
  `${POP_PAD}\n  b.pop();`,
  "  b.pop();",
);

describe("oir-mutation: the planted-wrong-fact proofs", () => {
  it("(a) a false read-only callee summary pins a stale header: the hoist judge is load-bearing", async () => {
    // The oracle: the true facts refuse the pin (feed may write through its
    // parameter), the in-loop length read stays, and the run prints the
    // growing lengths 2, 3, 4.
    const { compiled: clean, run: oracle } = await runMain(THROUGH_WRITER, { opt: "speed" });
    assert.ok(
      callsIn(clean.ir!, "main", "rho_array_len").length >= 1,
      "the true summary poisons the receiver: the in-loop length read stays",
    );
    assert.equal(oracle.ended, "returned");
    assert.equal(oracle.out, "234", "the oracle prints the growing lengths");
    assert.equal(oracle.live, 0, "the oracle run is leak-free");

    await withCorruption(() => {
      __factsCorruption.paramWrites = () => "never";
    }, async () => {
      const { compiled: lied, run: wrong } = await runMain(THROUGH_WRITER, { opt: "speed" });
      assert.ok(
        callsIn(lied.ir!, "main", "rho_array_len").length === 0,
        "the lie clears the poisoning: the in-loop length read folds into the pinned pre-loop word",
      );
      assert.equal(wrong.ended, "returned", "the pinned spelling never traps — the miscompile is silent");
      assert.notEqual(wrong.out, oracle.out, "the planted summary changes the printed bytes");
      assert.equal(wrong.out, "111", "every length read answers the stale pre-loop word (1)");
      assert.equal(wrong.live, 0, "the lied run is leak-free too (semantic, not balance, breakage)");
    });
  });

  it("(b) a false range fact that under-states the seed renames the loop and loses the first trap", async () => {
    // The oracle: the seed is an element read whose interval the true facts
    // cannot bound, so every access keeps its check; seeded at -3, the walk
    // traps at the FIRST access with the exact record, whose offset names
    // that access's own spelling.
    const { compiled: clean, run: oracle } = await runMain(SEEDED_WALK, { opt: "speed" });
    assert.ok(
      callsIn(clean.ir!, "walk", "rho_array_get").every((n) => !n.includes("_unchecked")),
      "the true facts refuse the rename: every access stays checked",
    );
    assert.equal(oracle.ended, "trap", "the checked walk traps at the first out-of-range access");
    assert.ok(oracle.out.startsWith("42"), "the in-range first call answers exactly before the trap");
    assert.ok(oracle.record !== undefined);
    assert.equal(oracle.record![0], 1, "the record's kind word is the dense-index trap");
    assert.equal(oracle.record![1], -3, "the record names the index that fired");
    assert.equal(oracle.record![2], 8, "the record names the receiver's length");
    const loc = offsetToLineCol(SEEDED_WALK, oracle.record![3]!);
    assert.equal(loc.line, 5, "the record's offset resolves to the access's own line");
    assert.ok(SEEDED_WALK.slice(oracle.record![3]!, oracle.record![3]! + 8).startsWith("a.get(i)"), "the offset points at the exact access");

    // The lie: every interval claimed [0, 0]. The gate composes the seed's
    // interval from the same query, so the proof poisons itself — the
    // rename fires, and the walk reads past the length silently.
    await withCorruption(() => {
      __factsCorruption.rangeOf = () => ({ lo: { atoms: new Map(), const: 0 }, hi: { atoms: new Map(), const: 0 } });
    }, async () => {
      const { compiled: lied, run: wrong } = await runMain(SEEDED_WALK, { opt: "speed" });
      assert.ok(
        callsIn(lied.ir!, "walk", "rho_array_get").some((n) => n.includes("_unchecked")),
        "the planted narrow seed fires the rename",
      );
      assert.equal(wrong.ended, "returned", "the elided walk never traps — the first-trapping-site law is lost");
      assert.notEqual(`${wrong.ended}:${wrong.out}`, `${oracle.ended}:${oracle.out}`, "the lied run diverges from the oracle");
      assert.equal(wrong.live, 0, "the lied run is leak-free (the reads land inside linear memory)");
    });
  });

  it("(c) a false no-alias fact clears the poisoning: the alias judge is load-bearing", async () => {
    // The oracle: `b` aliases `a` (one object, two bindings), so the true
    // alias answer poisons the receiver and the in-loop length read stays.
    const { compiled: clean, run: oracle } = await runMain(ALIASED_WRITER, { opt: "speed" });
    assert.ok(
      callsIn(clean.ir!, "main", "rho_array_len").length >= 1,
      "the true alias fact poisons the receiver: the in-loop length read stays",
    );
    assert.equal(oracle.out, "234", "the oracle prints the growing lengths");
    assert.equal(oracle.live, 0);

    await withCorruption(() => {
      __factsCorruption.mayAlias = () => false;
    }, async () => {
      const { compiled: lied, run: wrong } = await runMain(ALIASED_WRITER, { opt: "speed" });
      assert.ok(
        callsIn(lied.ir!, "main", "rho_array_len").length === 0,
        "the lie answers cannot-alias for the pair: the header pair pins and the length read folds",
      );
      assert.equal(wrong.ended, "returned");
      assert.notEqual(wrong.out, oracle.out, "the planted alias fact changes the printed bytes");
      assert.equal(wrong.out, "111", "every length read answers the stale pre-loop word");
      assert.equal(wrong.live, 0);
    });
  });
});

describe("oir-mutation: the bounds-time summary's finding, cured (the closure pin)", () => {
  it("a surviving through-writer's summary answers maybe at BOTH faces: the handle-row closure cure", async () => {
    // The finding, pinned at the fact level. `shrink` pops through its
    // parameter and is padded past the inliner's budget, so the bounds pass
    // consults its summary. The true answer is "maybe" (the pop writes the
    // length word through the parameter), and after the closure cure both
    // faces answer it: the alias closure grows across every handle-defining
    // op — `loadLocal` (the receiver read the builtin call lowers through,
    // its row a plain NON-heap i32 temp), `dup`, `storeLocal`, a
    // declare-with-init — regardless of the row's heapness, so the pop's
    // receiver row joins the parameter's alias set and the extern rule
    // refuses (rho_array_pop is no cell-only read). Before the cure this
    // face answered "never" and the stability walk renamed the loop past
    // the shrinking callee; the hoist gate's judge — the consumer mutation
    // (a) proves — already read the true summary from the later face.
    const ck = check(SHRINKING_WALK, { path: "<root>" });
    assert.equal(ck.ok, true, JSON.stringify(ck.diagnostics));
    const irPre = lowerModule(ck, {});
    runPassPipeline(
      irPre,
      pipelineConfigOf({ opt: "speed", fnDecls: ck.fnDecls }),
      undefined,
      undefined,
      { only: ["tailrec", "inline", "devirt", "devirt-inter", "oir-constprop"] },
    );
    const shrinkPre = irPre.funcs.find((f) => f.name === "shrink")!;
    const factsPre = oirFacts(irPre);
    assert.equal(
      factsPre.paramWrites(shrinkPre, 0),
      "maybe",
      "the bounds-time face answers the true summary — the cured closure sees the non-heap receiver row",
    );

    const compiled = compile(SHRINKING_WALK, { opt: "speed" });
    assert.equal(compiled.ok, true);
    const factsPost = oirFacts(compiled.ir!);
    const shrinkPost = compiled.ir!.funcs.find((f) => f.name === "shrink")!;
    assert.equal(
      factsPost.paramWrites(shrinkPost, 0),
      "maybe",
      "the post-pipeline face answers the true summary",
    );

    // What actually guards the flat program: the callee inlines, the walk
    // sees the pop itself, and the unknown-callee rule refuses the window —
    // the check stays and the run keeps the exact first-trapping-site law.
    const flat = compile(SHRINKING_FLAT, { opt: "speed" });
    assert.equal(flat.ok, true, JSON.stringify(flat.diagnostics));
    assert.ok(
      callsIn(flat.ir!, "walk", "rho_array_get").every((n) => !n.includes("_unchecked")),
      "the inlined shape keeps every check: the inliner is today's guard for the flat program",
    );
  });

  it("the loop over the shrinking callee keeps the checked spelling: it traps at the first past-the-length read, never reads past", async () => {
    // The behavioral pin behind the fact: with the summary true, the
    // stability walk refuses the rename (the callee may shrink the
    // receiver through its parameter), so every `a.get(i)` keeps its
    // check. The run: `alias` IS `a`, each iteration pops first, so the
    // lengths walk 4 -> 3 -> 2 -> 1 while `i` walks 0..3 — iteration 2
    // reads index 2 against length 1 and the checked spelling traps there
    // with the exact record (kind 1, index 2, length 1, the access's own
    // span). The pre-cure build renamed the accesses and silently summed
    // reads past the shrunk length instead.
    const { run } = await runMain(SHRINKING_WALK, { opt: "speed" });
    assert.equal(run.ended, "trap", "the checked spelling traps instead of reading past the shrunk length");
    assert.ok(run.record !== undefined, "the trap carries its record");
    assert.equal(run.record![0], 1, "the record's kind word is the dense-index trap");
    assert.equal(run.record![1], 2, "the record names the first out-of-range index");
    assert.equal(run.record![2], 1, "the record names the shrunk length the callee left");
    const loc = offsetToLineCol(SHRINKING_WALK, run.record![3]!);
    assert.equal(loc.line, 34, "the record's offset resolves to the access's own line");
    assert.ok(
      SHRINKING_WALK.slice(run.record![3]!, run.record![3]! + 8).startsWith("a.get(i)"),
      "the offset points at the exact access",
    );
  });

  it("the loop whose bound re-reads the shrinking callee's length answers the correct sums, no trap", async () => {
    // The correct-sums face of the same shape: the condition re-reads the
    // length the callee shrinks, so the walk stops in time and the checked
    // accesses stay in range — two full elements at 7 each, the array left
    // at length 2. The cure must not disturb this spelling's answer (and
    // the checks the refused rename keeps are invisible here: every access
    // is in range).
    const BOUNDED_WALK = SHRINKING_WALK.replace("while i < n {", "while i < a.len() {").replace("  let n = a.len();\n", "");
    const { run } = await runMain(BOUNDED_WALK, { opt: "speed" });
    assert.equal(run.ended, "returned", "the re-reading bound stops before the shrunk length");
    assert.equal(run.out, "142", "the sums of the in-range elements, then the shrunk length 2");
    assert.equal(run.live, 0, "the run is leak-free");
  });
});
