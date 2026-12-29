import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "../src/index.js";
import type { VectorizeRemark } from "../src/index.js";

/**
 * The vectorizer's refusal vocabulary, pinned string for string: one minimal
 * loop per reason, each asserting the remark's `vectorized === false` and the
 * exact reason text. The strings are a machine-stable surface twice over —
 * the CLI renders them verbatim into `vec <fn> @<span> scalar reason="..."`
 * lines (`rho build --vectorize-report`, pinned in the CLI's build suite) —
 * so a rewording anywhere in vec.ts's `fail(...)` calls is a breaking change
 * by construction and this file makes it a reviewed one.
 *
 * The eleven reasons the sibling vec files leave unpinned, with the loop
 * that names each:
 *
 * - `not a counting loop` — a `while` whose condition is not the
 *   `k < end` two-load shape (`i != n`);
 * - `step is not +1` — the counter steps by 2;
 * - `counter start is not a constant` — the counter starts from a runtime
 *   value (a parameter);
 * - `mixed families` — one body needs two lane families (the Bytes flavor's
 *   wrap ops ride i8x16 and its bitwise ops i32x4; an add beside an xor
 *   would need one constant splatted two ways) — and one body whose loads
 *   and stores disagree (an i32 load feeding a Bytes store: the store
 *   widens only under its own flavor);
 * - `reassociation` — a Bytes reduction (the byte window's lanes are packed
 *   4-byte groups; chaining them onto the accumulator would reorder the
 *   elements);
 * - `size budget` — a body the rewrite would duplicate past the instruction
 *   budget;
 * - `narrow mask` — a word-slot narrow array's op (`Array[u16]` add) whose
 *   production mask has no lane twin;
 * - `family budget` — the ninth candidate loop of one function (the
 *   per-function cap);
 * - `operand shape` — a reduction whose root is not a window (the
 *   accumulator only ever absorbs a loop-invariant scalar);
 * - `bound receiver is unstable` — the bound's receiver is a re-bound
 *   local, so `end` could outlive the length it was read from;
 * - `alias` — a body that reads a slot the same iteration already wrote.
 *
 * All of these are reachable from real source — none is a defensive
 * guard. The vocabulary's remaining strings are pinned in the sibling
 * files:
 * `bounds` and `guard is not a length proof` in vec-guard, the offset
 * windows' five (`access index is not the counter`, `offset base is not
 * invariant`, `offset mismatch`, `offset alignment`, `negative constant
 * offset`) in vec-offset, and `body shape` / `unsupported call` /
 * `trap parity` / `heap element` / `unsupported op` / `shift count` /
 * `bound receiver is unstable` — the one row whose refusal no source
 * spelling reaches any more (the registry's note carries its law).
 * vec-guard and vec-offset pin `body shape` too.
 *
 * One string retired with the substrate move: `guard is not a length
 * proof` belonged to the legacy stretch-guard admission, which the OIR
 * walk does not carry — the range law emits its per-receiver conjunct
 * instead and never scans the early-return guards, so no
 * default-pipeline source spelling names it any more. The string
 * survives in the legacy walk inside the vectorizer step (the
 * conversion-bail fallback's own scan, `oir/mirvec.ts`); the shapes that
 * used to name it are re-voiced in vec-guard as the firing pins they now
 * are.
 */

/** Compile and assert ok, returning the full result. */
function compileOk(source: string, opts?: Parameters<typeof compile>[1]) {
  const result = compile(source, opts);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  return result;
}

/** The remarks of a reported compile. */
function remarksOf(source: string): VectorizeRemark[] {
  const r = compileOk(source, { vectorizeReport: true });
  assert.ok(r.vectorizeReport, "the reported compile carries the report");
  return r.vectorizeReport.remarks;
}

/** The one remark naming `fn`, failing with the whole report when absent. */
function remarkFor(remarks: VectorizeRemark[], fn: string): VectorizeRemark {
  const found = remarks.filter((m) => m.fn === fn);
  assert.ok(found.length > 0, `no remark for ${fn}: ${JSON.stringify(remarks)}`);
  assert.equal(found.length, 1, `exactly one remark should name ${fn}: ${JSON.stringify(remarks)}`);
  return found[0]!;
}

/** Compile `source` and pin its single loop's refusal to `reason`. */
function assertRefused(source: string, fn: string, reason: string): void {
  const rem = remarkFor(remarksOf(source), fn);
  assert.equal(rem.vectorized, false, `the loop must stay scalar: ${JSON.stringify(rem)}`);
  assert.equal(rem.reason, reason, `the refusal must name the law: ${JSON.stringify(rem)}`);
}

describe("vec-reasons: the refusal vocabulary, pinned string for string", () => {
  it("a `!=` condition is not a counting loop", () => {
    assertRefused(
      `fn f(n: i32) -> i32 {
  let mut i = 0;
  while i != n { i += 1; }
  i
}
fn main() -> i32 { 0 }`,
      "f",
      "not a counting loop",
    );
  });

  it("a stride-2 counter is not a +1 step", () => {
    assertRefused(
      `fn stride(a: Array[f32], n: i32) -> f32 {
  let mut i = 0;
  let mut s: f32 = 0.0;
  while i < n {
    s += a[i];
    i += 2;
  }
  s
}
fn main() -> i32 { 0 }`,
      "stride",
      "step is not +1",
    );
  });

  it("a counter started from a parameter has no constant start", () => {
    assertRefused(
      `fn offset(a: Array[f32], start: i32) -> f32 {
  let n = a.len();
  let mut i = start;
  let mut s: f32 = 0.0;
  while i < n {
    s += a[i];
    i += 1;
  }
  s
}
fn main() -> i32 { 0 }`,
      "offset",
      "counter start is not a constant",
    );
  });

  it("a byte wrap add beside a bitwise xor needs two lane families", () => {
    // The Bytes flavor splits: `+` rides the i8x16 wrap family, `^` the
    // lane-blind i32x4 words — one candidate carries one family.
    assertRefused(
      `fn byteMix(mut b: Bytes) -> i32 {
  let n = b.len();
  let mut i = 0;
  while i < n {
    b[i] = (b[i] + 1) ^ 255;
    i += 1;
  }
  0
}
fn main() -> i32 { 0 }`,
      "byteMix",
      "mixed families",
    );
  });

  it("an i32 load feeding a Bytes store is a cross-flavor store the widening refuses", () => {
    // The store site's own flavor is the per-element narrowing the scalar
    // spelling applies (`pixels[k] = words[k]` stores the low byte of each
    // word). The loads agree on i32, and a window under the LOAD's family
    // at the Bytes receiver would write wide words at the wrong stride and
    // run past the byte buffer — the stores ride their own family, the
    // cross-flavor mix refuses, and the scalar tail keeps the loop.
    assertRefused(
      `fn copyWords(mut pixels: Bytes, words: Array[i32]) -> i32 {
  let n = pixels.len();
  let mut k = 0;
  while k < n {
    pixels[k] = words[k];
    k += 1;
  }
  0
}
fn main() -> i32 { 0 }`,
      "copyWords",
      "mixed families",
    );
  });

  it("a Bytes reduction refuses with the packed-lane law", () => {
    // The all-byte accumulator keeps the add off the widening lattice (no
    // convert rides between the get and the add), so the refusal is the
    // reduction/flavor law itself, not the widening's.
    assertRefused(
      `fn bytesSum(mut b: Bytes) -> i32 {
  let n = b.len();
  let mut total: byte = 0;
  let mut j = 0;
  while j < n {
    total += b[j];
    j += 1;
  }
  total as i32
}
fn main() -> i32 { 0 }`,
      "bytesSum",
      "reassociation",
    );
  });

  it("a body past the rewrite's size budget refuses on the budget", () => {
    // Forty independent element reads into distinct cells are sites the
    // walk admits — every (receiver, base) pair is clean — but forty
    // lowered sites ride past the 96-instruction cap the duplicated body
    // must stay under, and the budget check (which runs after the
    // statement walk, so a body the sites refuse names its site law)
    // names the refusal.
    const stmts = Array.from({ length: 40 }, (_, k) => `    out[${k}] = a[i];`).join("\n");
    assertRefused(
      `fn big(mut out: Array[f32], a: Array[f32]) -> i32 {
  let n = a.len();
  let mut i = 0;
  while i < n {
${stmts}
    i += 1;
  }
  0
}
fn main() -> i32 { 0 }`,
      "big",
      "size budget",
    );
  });

  it("a word-slot narrow array's add refuses on its production mask", () => {
    // Array[u16] elements ride full 4-byte words; the scalar op masks at
    // production and the lane vocabulary has no 16-bit mask.
    assertRefused(
      `fn narrowAdd(mut a: Array[u16], b: Array[u16]) -> i32 {
  let n = a.len();
  let mut i = 0;
  while i < n {
    a[i] = a[i] + b[i];
    i += 1;
  }
  0
}
fn main() -> i32 { 0 }`,
      "narrowAdd",
      "narrow mask",
    );
  });

  it("the ninth candidate loop of one function refuses on the family budget", () => {
    // Nine clean map loops share one function: the first eight plans are
    // collected, the ninth is recognized past the per-function cap and its
    // remark names the budget. The cap's remark lands during collection,
    // the vectorized remarks during the rewrite, so the pin reads the set,
    // not an order.
    const loop = (n: number) => `  i = 0;
  let n${n} = a.len();
  while i < n${n} { out[i] = a[i] + b[i]; i += 1; }
`;
    const src = `fn nine(mut out: Array[f32], a: Array[f32], b: Array[f32]) -> i32 {
  let mut i = 0;
  let n0 = a.len();
  while i < n0 { out[i] = a[i] + b[i]; i += 1; }
${[1, 2, 3, 4, 5, 6, 7, 8].map(loop).join("")}  0
}
fn main() -> i32 { 0 }`;
    const mine = remarksOf(src).filter((m) => m.fn === "nine");
    assert.equal(mine.length, 9, `nine loops, nine remarks: ${JSON.stringify(mine)}`);
    const budget = mine.filter((m) => m.vectorized === false && m.reason === "family budget");
    assert.equal(budget.length, 1, `exactly one refusal names the budget: ${JSON.stringify(mine)}`);
    const fired = mine.filter((m) => m.vectorized === true);
    assert.equal(fired.length, 8, `the cap admits eight rewrites: ${JSON.stringify(mine)}`);
    for (const rem of fired) assert.equal(rem.width, 4, `every admitted loop rides the 4-wide window: ${JSON.stringify(rem)}`);
  });

  it("a reduction whose root is a loop-invariant scalar has no window to chain", () => {
    // `total += k` never touches a container: the exact-order chain's root
    // plans to nothing, and the refusal names the operand law.
    assertRefused(
      `fn flat(k: f32, n: i32) -> f32 {
  let mut total: f32 = 0.0;
  let mut i = 0;
  while i < n {
    total += k;
    i += 1;
  }
  total
}
fn main() -> i32 { 0 }`,
      "flat",
      "operand shape",
    );
  });

  it("a re-bound receiver rides the substrate's per-receiver conjuncts, or refuses at the site layer", () => {
    // The substrate's move changed what a re-bound receiver means to the
    // walk. `x` is written twice (the init and the arm), so `x.len()`
    // could be read off one object while the loop iterates another — the
    // legacy law refused such a bound outright (`bound receiver is
    // unstable`, a site the flip left spelled in both walks but no source
    // spelling reaches any more). The substrate reads the SITE instead:
    // with the re-bound receiver out of the body, the window's per-
    // (receiver, base) range conjuncts prove the walk over the one array
    // the body names (the same law the two-receiver min-bound prelude
    // spells in the bounds pass), and the loop VECTORIZES; with the
    // re-bound receiver IN the body, the site layer refuses the shape
    // before the bound law runs.
    const stable = compileOk(`fn stable(a: Array[f32], b: Array[f32], pick: bool) -> f32 {
  let mut x = a;
  if pick {
    x = b;
  }
  let n = x.len();
  let mut s: f32 = 0.0;
  let mut i = 0;
  while i < n {
    s = s + a[i];
    i += 1;
  }
  s
}
fn main() -> i32 { 0 }`, { vectorizeReport: true });
    const stableRem = remarkFor(stable.vectorizeReport?.remarks ?? [], "stable");
    assert.equal(stableRem.vectorized, true, `the stable-body spelling vectorizes: ${JSON.stringify(stableRem)}`);
    const inBody = compileOk(`fn inbody(a: Array[f32], b: Array[f32], pick: bool) -> f32 {
  let mut x = a;
  if pick {
    x = b;
  }
  let n = x.len();
  let mut i = 0;
  while i < n {
    x[i] = 1.0;
    i += 1;
  }
  0.0
}
fn main() -> i32 { 0 }`, { vectorizeReport: true });
    const inBodyRem = remarkFor(inBody.vectorizeReport?.remarks ?? [], "inbody");
    assert.equal(inBodyRem.vectorized, false, `the re-bound receiver in the body stays scalar: ${JSON.stringify(inBodyRem)}`);
    assert.equal(inBodyRem.reason, "body shape", `the site layer refuses it first: ${JSON.stringify(inBodyRem)}`);
  });

  it("a body that reads a slot it already wrote this iteration refuses as an alias", () => {
    // The map shape is gets-then-sets: the second statement's get of `a`
    // runs after the first statement's set, so the windowed loads-then-
    // stores order would answer values the scalar's interleaved order
    // never produced.
    assertRefused(
      `fn aliasy(mut a: Array[f32], mut b: Array[f32]) -> f32 {
  let n = a.len();
  let mut i = 0;
  while i < n {
    a[i] = b[i] + 1.0;
    b[i] = a[i] * 2.0;
    i += 1;
  }
  0.0
}
fn main() -> i32 { 0 }`,
      "aliasy",
      "alias",
    );
  });

  it("a bound the loop itself re-writes is not a stable length", () => {
    // The bound local is re-defined inside the body (`cell = n`), so no
    // length proof survives the loop: the value the condition compares
    // against is a different definition every iteration, and a window
    // proven off the first iteration's bound would run past the array on
    // any later one.
    assertRefused(
      `fn rewritten(a: Array[i32], n: i32) -> i32 {
  let mut cell = n;
  let mut i = 0;
  let mut s = 0;
  while i < cell {
    s += i;
    cell = n;
    i += 1;
  }
  s
}
fn main() -> i32 { rewritten(Array.new(4, 0), 4) }`,
      "rewritten",
      "bound is not a length",
    );
  });
});

// ---------------------------------------------------------------------------
// The enumeration pin: the refusal vocabulary is a machine-checked set.
// The vectorizer's reasons live as string literals in the two vectorizer
// sources — `oir/vec.ts`'s recognition walk (`fail("...")` calls and the
// site-level `{ reason: "..." }` refusals it composes) and `oir/mirvec.ts`'s
// per-function fallback walk (`fail("...")` — the all-or-nothing law gives
// every function exactly one vectorizer path). This file is the registry:
// the test reads the compiled sources, extracts every literal of those two
// shapes, and holds the union to the table below string for string, both
// directions —
//
//  - a new refusal site lands in either walk: the extraction finds a
//    string the table does not name, and this pin reds until a row lands
//    here (with the minimal loop whose refusal spells it);
//  - a refusal site is renamed or removed: the extraction misses a string
//    the table names, and the pin reds until the table and its behavioral
//    pins move with it.
//
// The `pinnedIn` cell names the sibling file whose minimal loop refuses
// with that exact string (machine-checked below: the named file's compiled
// source must still contain the string). The site-layer helpers also spell
// a few refusal strings as bare returns (`guard is not a length proof`,
// `fix element`) — those are pinned behaviorally in vec-guard and
// vec-fixed and never flow through the extracted shapes, so the table
// carries the mechanically extracted vocabulary exactly.
// ---------------------------------------------------------------------------

const HERE = fileURLToPath(new URL(".", import.meta.url));
const VEC_SOURCE = readFileSync(join(HERE, "..", "src", "oir", "vec.js"), "utf8");
const MIRVEC_SOURCE = readFileSync(join(HERE, "..", "src", "oir", "mirvec.js"), "utf8");

/** Every reason string the two walks emit through the extracted shapes:
 * the `fail("...")` calls and the site-level `reason: "..."` literals. */
function extractedReasons(): Set<string> {
  const found = new Set<string>();
  for (const source of [VEC_SOURCE, MIRVEC_SOURCE]) {
    for (const m of source.matchAll(/\bfail\("([^"]+)"\)/g)) found.add(m[1]!);
    for (const m of source.matchAll(/\breason:\s*"([^"]+)"/g)) found.add(m[1]!);
  }
  return found;
}

/** The registry: every reason the vectorizer can name, with the sibling
 * file whose minimal loop refuses with exactly it. A row whose refusal no
 * spelling reaches any more carries `pinnedIn: null` and the note that
 * states why — the drift laws below still hold it (the string must stay
 * spelled in a walk; the day a spelling reaches the refusal again, the
 * row gains its behavioral pin). */
const VOCABULARY: ReadonlyArray<{ reason: string; pinnedIn: string | null; note?: string }> = [
  { reason: "access index is not the counter", pinnedIn: "vec-offset.test.js" },
  { reason: "alias", pinnedIn: "vec-reasons.test.js" },
  { reason: "body shape", pinnedIn: "vec-guard.test.js" },
  { reason: "bound is not a length", pinnedIn: "vec-reasons.test.js" },
  { reason: "bound receiver is unstable", pinnedIn: null, note: "the refusal site survives in both walks, but no source spelling reaches it since the substrate's move: the per-(receiver, base) range conjuncts prove the window the legacy law refused, or the site layer refuses the shape first" },
  { reason: "bounds", pinnedIn: "vec-guard.test.js" },
  { reason: "counter start is not a constant", pinnedIn: "vec-reasons.test.js" },
  { reason: "family budget", pinnedIn: "vec-reasons.test.js" },
  { reason: "heap element", pinnedIn: "vec.test.js" },
  { reason: "integer division", pinnedIn: "vec.test.js" },
  { reason: "mixed families", pinnedIn: "vec-reasons.test.js" },
  { reason: "narrow mask", pinnedIn: "vec-reasons.test.js" },
  { reason: "negative constant offset", pinnedIn: "vec-offset.test.js" },
  { reason: "not a counting loop", pinnedIn: "vec-reasons.test.js" },
  { reason: "offset alignment", pinnedIn: "vec-offset.test.js" },
  { reason: "offset base is not invariant", pinnedIn: "vec-offset.test.js" },
  { reason: "offset mismatch", pinnedIn: null, note: "the refusal site survives in the legacy walk only (oir/mirvec.ts, the conversion-bail fallback): the substrate's range law carries one conjunct per (receiver, base) pair and the dependence law aligns a store-load pair whose distance is a window-step multiple, so the one-receiver-two-bases shape the legacy law refused fires under the substrate (vec-offset's runtime twin pins the fired window's exactness); no default-pipeline spelling reaches the refusal today" },
  { reason: "operand shape", pinnedIn: "vec-reasons.test.js" },
  { reason: "reassociation", pinnedIn: "vec-reasons.test.js" },
  { reason: "shift count", pinnedIn: "vec.test.js" },
  { reason: "size budget", pinnedIn: "vec-reasons.test.js" },
  { reason: "step is not +1", pinnedIn: "vec-reasons.test.js" },
  { reason: "trap parity", pinnedIn: "vec.test.js" },
  { reason: "unsupported call", pinnedIn: "vec.test.js" },
  { reason: "unsupported op", pinnedIn: "vec.test.js" },
];

describe("vec-reasons: the refusal vocabulary, enumerated against the vectorizer's sources", () => {
  it("the extracted vocabulary is exactly the registry, both directions", () => {
    const extracted = extractedReasons();
    const registered = new Set(VOCABULARY.map((row) => row.reason));
    const strays = [...extracted].filter((r) => !registered.has(r));
    assert.deepEqual(
      strays,
      [],
      `the vectorizer emits reason(s) the registry does not name: ${JSON.stringify(strays)} — land a row in vec-reasons.test.ts's VOCABULARY with the minimal loop whose refusal spells it`,
    );
    const missing = [...registered].filter((r) => !extracted.has(r));
    assert.deepEqual(
      missing,
      [],
      `the registry names reason(s) neither walk emits any more: ${JSON.stringify(missing)} — the refusal site was renamed or removed; move the registry row and its behavioral pin with it`,
    );
  });

  it("every registry row carries its pin: a behavioral file, or the unreachable note", () => {
    for (const row of VOCABULARY) {
      if (row.pinnedIn === null) {
        assert.ok(
          row.note !== undefined && row.note.length > 20,
          `${row.reason}: a row without a behavioral pin must state why the refusal is unreachable`,
        );
        continue;
      }
      const pinSource = readFileSync(join(HERE, row.pinnedIn), "utf8");
      assert.ok(
        pinSource.includes(`"${row.reason}"`),
        `${row.reason}: the registry names ${row.pinnedIn} as its behavioral pin, but that file no longer carries the exact string — the pin moved or the refusal was reworded; update the registry and the pin together`,
      );
    }
  });

  it("every registry row's string is still spelled in a vectorizer source", () => {
    // The belt over the braces: the registry names only strings the walks
    // actually spell (the extraction law above holds the set equality;
    // this re-reads the two sources directly, so a registry row whose
    // literal vanished from both files reds even if the extraction shapes
    // drift past it).
    for (const row of VOCABULARY) {
      const spelled = VEC_SOURCE.includes(`"${row.reason}"`) || MIRVEC_SOURCE.includes(`"${row.reason}"`);
      assert.ok(
        spelled,
        `${row.reason}: neither oir/vec.ts nor oir/mirvec.ts spells this string any more — the refusal moved or was reworded; update the registry row and its behavioral pin together`,
      );
    }
  });
});
