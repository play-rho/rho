import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, check, lowerCheckedForTest } from "../src/index.js";
import { walkInstrs } from "../src/irwalk.js";
import type { BailCensus } from "../src/pipeline.js";

/**
 * The conversion census pin (spec/internals/optimization-ir.md, the census
 * law): the structured-SSA substrate is THE pipeline, and NO function
 * declines conversion for a loop — or for anything else the language's own
 * shapes spell. The pin compiles a slice that carries every shape the
 * migration's residue ever bailed on (the lab census,
 * lab/results/bail-census-*.json, holds the whole-corpus record) and holds
 * every substrate pass's conversion split to zero bails:
 *
 *   - `match-carrier` — the twice-converted group-row shape: a match's
 *     result carrier (an inline enum is a group row — several wasm locals
 *     under one row) read across sibling arms after a one-edge write. The
 *     residue's first cure declares every invented carrier of a heap or
 *     group row (legalize.ts's homing walk).
 *   - `partial-move` — the post-RC shape: a heap binding one arm moves and
 *     the sibling arm keeps, its release drop reading the row after a join
 *     whose incoming paths disagree. The row-cell mark (form.ts's seal)
 *     re-derives the row on the paths that run the read.
 *   - `loop-carriers` — the loop construction's own shapes: a heap binding
 *     carried through a loop header with a labeled break (the brk exit's
 *     carrier spills), a continue edge, and a reassigned accumulator
 *     through a nested loop (the multi-carry hand-off the legalizer's dup
 *     discipline answers).
 *   - `guarded-release` — the guarded-inline-enum wave's post-RC faces: a
 *     string-payload enum's slot riding the tag-guarded bump and release
 *     kinds (the construction walk's dupGuarded/dropGuarded/
 *     dropFieldGuarded cases) beside the loop-fresh row's maybe-unwritten
 *     release the corpus's inlined std bodies spell.
 *
 * A new bail reason reds with its pass, reason and count — a shrinking
 * bail set must not hide inside one aggregate number, and a growing one
 * must not hide at all.
 */

interface PassSplit {
  oirFuncs: number;
  bailedFuncs: number;
  bailReasons: Record<string, number>;
}

function censusOf(source: string, opt: "speed" | "size"): Record<string, PassSplit> {
  const result = compile(source, { opt });
  assert.equal(
    result.ok,
    true,
    `the census slice must compile: ${result.diagnostics
      .filter((d) => d.severity === "error")
      .map((d) => d.message)
      .join("; ")}`,
  );
  assert.notEqual(result.bailCensus, undefined, "an optimized build must carry the bail census");
  return result.bailCensus as Record<string, PassSplit>;
}

/** The zero-decline law for one compile's census: every pass that ran
 * converted every function it walked — no bails, no reasons. A violation
 * names the pass, the reason and the count. */
function assertNoDeclines(census: Record<string, PassSplit>, label: string): void {
  const declines = Object.entries(census)
    .filter(([, e]) => e.bailedFuncs > 0 || Object.keys(e.bailReasons).length > 0)
    .map(
      ([pass, e]) =>
        `${pass}: ${e.bailedFuncs} bailed (${Object.entries(e.bailReasons)
          .map(([r, n]) => `${r} x${n}`)
          .join(", ")})`,
    );
  assert.deepEqual(declines, [], `${label}: every function must ride its substrate pass — a decline is a construction bug, not a shape`);
}

// The degenerate shapes: a function with no body statements, a function
// with a single straight-line block and no loop, a loop whose condition is
// false on entry (the zero-trip walk), a nested loop whose inner body
// breaks, and a labeled break out of the outer loop. Nothing here names a
// candidate shape, yet every pass still walks the module — the census law
// holds at the empty end of every shape class, where a mis-sealed join or
// a mis-spelled exit edge would decline or miscompile rather than answer.
const DEGENERATE_SHAPES = `
fn nop() {}

fn main() -> i32 {
  nop();
  let x = 2 + 3;
  let mut total = 0;
  let mut i = 0;
  while i < 0 {
    total += 1;
    i += 1;
  }
  let mut j = 0;
  outer: while j < 3 {
    let mut k = 0;
    while k < 10 {
      if k == 2 {
        break;
      }
      total += k;
      k += 1;
    }
    if j == 1 {
      break outer;
    }
    j += 1;
  }
  println(total);
  println(x);
  0
}
`;

// The runtime zero-trip walk: the loop bound is an empty array's length,
// so every pass's renames and elisions must stay honest when the trip
// count answers zero (the window keeps its proof, the vectorizer's guard
// keeps the scalar trap, the answers ride the oracle).
const ZERO_TRIP_WINDOW = `
fn main() -> i32 {
  let a: Array[i32] = Array.new(0, 0);
  let mut sum = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    sum += a[i];
    i += 1;
  }
  println(sum);
  0
}
`;

const PROGRAMS: Record<string, string> = {
  // The match-result carrier: inline enums are group rows, the match arms'
  // values are carried across joins, and the arms' results are read after
  // the joins — the twice-converted shape the whole corpus's examples and
  // test suites ride (every std function returning Option).
  "match-carrier": `
enum Opt {
  Item(i32),
  Empty,
}

fn bump(v: Opt) -> Opt {
  match v {
    Opt.Item(x) => Opt.Item(x + 1),
    Opt.Empty => Opt.Empty,
  }
}

fn chain(v: Opt) -> i32 {
  match bump(v) {
    Opt.Item(x) => match bump(Opt.Item(x)) {
      Opt.Item(y) => y,
      Opt.Empty => 0 - 1,
    },
    Opt.Empty => 0 - 2,
  }
}

fn show(v: Opt) -> string {
  match v {
    Opt.Item(x) => "item \${x}",
    Opt.Empty => "empty",
  }
}

fn main() -> i32 {
  println(chain(Opt.Item(4)));
  println(show(bump(Opt.Empty)));
  0
}
`,

  // The partial move: a heap binding one arm moves and the sibling arm
  // keeps — the release drop the RC pass spells reads the row after the
  // join whose incoming paths disagree about the move. The row-cell law
  // keeps the read on the paths that hold the row.
  "partial-move": `
fn sum(a: Array[i32]) -> i32 {
  let mut t = 0;
  let mut i = 0;
  while i < a.len() {
    t += a.get(i);
    i += 1;
  }
  t
}

fn pick(which: bool, a: Array[i32]) -> i32 {
  if which {
    sum(a)
  } else {
    let mut t = 1;
    let mut i = 0;
    while i < a.len() {
      t += a.get(i);
      i += 1;
    }
    t
  }
}

fn main() -> i32 {
  let a = Array.new(8, 2);
  println(pick(true, a));
  println(pick(false, Array.new(4, 3)));
  0
}
`,

  // The loop construction's own shapes: a heap binding carried through a
  // loop header with a labeled break (the brk exit's carrier spills), a
  // continue edge, and an accumulator reassigned inside a nested loop —
  // the multi-carry hand-off whose stores spell the dup discipline.
  "loop-carriers": `
fn findWord(parts: Array[string], want: string) -> string {
  let mut hit = "";
  let mut i = 0;
  while i < parts.len() {
    if parts.get(i) == want {
      hit = parts.get(i);
      break;
    }
    i += 1;
  }
  hit
}

fn digitSums(n: i32) -> i32 {
  let mut rest = Array.new(1, n);
  let mut r = 0;
  while r < 3 {
    let mut nxt = Array.new(1, 0);
    let mut c = 0;
    while c < rest.len() {
      nxt.set(0, nxt.get(0) + rest.get(c) % 10);
      rest.set(c, rest.get(c) / 10);
      c += 1;
    }
    rest = nxt;
    r += 1;
  }
  rest.get(0)
}

fn mains() -> i32 {
  let mut parts = Array.new(3, "x");
  parts.set(1, "y");
  println(findWord(parts, "y").len());
  println(digitSums(987));
  0
}

fn main() -> i32 {
  println(mains());
  0
}
`,

  // The guarded-release shapes the post-RC bodies spell (the
  // guarded-inline-enum wave's RC ops the construction walk must model):
  // a string-payload enum's slot rides the tag-guarded bump and release
  // kinds (dupGuarded after the guarded group read's copy, dropGuarded at
  // the slot's frame-end release), and the loop-fresh row's maybe-unwritten
  // release (the per-iteration release of a fn-frame row first homed
  // inside the loop, spelled on the body ends and brk/continue exits its
  // first assignment does not reach) reads the row's zero — the RC op's
  // range check making that drop the no-op the body spells, so the walk
  // keeps it instead of refusing. The corpus's own std-heavy rows (the
  // inlined Option-combing bodies of the examples and test suites) carry
  // that release face through the differential gate every run; this slice
  // carries the guarded-op modeling into the compiler suite itself.
  "guarded-release": `
enum Named {
  Tagged(string),
  Bare,
}

fn classify(n: i32) -> Named {
  if n % 2 == 0 {
    return Named.Tagged("even");
  }
  Named.Bare
}

fn main() -> i32 {
  let mut total = 0;
  let mut i = 0;
  while i < 6 {
    let named = classify(i);
    match named {
      Named.Tagged(t) => {
        total += t.len();
      }
      Named.Bare => {
        total += 1;
      }
    }
    i += 1;
  }
  println(total);
  0
}
`,

  // The trap-tail match (the census's answerOf shapes): a generic whose
  // T.TAG match leaves one arm per instantiation — the monomorphized
  // spelling's flag guards become comptime constants, the unselected
  // arms' code comptime-dead — and the selected arm carries an inner
  // Result match whose every arm diverges (the Ok arm returns the
  // payload, the Err arm falls through `unreachable`), the match's
  // result row read after the construct and at the function's tail. The
  // construction refused the shape `read-before-write`: the trap branch
  // closed the arm at the `__rho_trap` call and killed the frame, the
  // lowerer's residual zero store for the match-result row (spelled
  // behind the call) never reached the arm-end env, and the residual
  // read — which the source program can never reach — read the row
  // through a join whose env had no definition for it. The cure spells
  // the call as the leaf the MIR body spells whenever instructions
  // follow it in the same frame: the residual walks, the arm reaches its
  // join alive (the raw's own trailing `unreachable` terminates it
  // inside the construct that spells it), and the frame-ending shape —
  // the check group's trap arm — keeps master's closed-block spelling
  // the bounds facts' recognizer reads.
  "trap-tail-match": `
trait Tag {
  const TAG: i32;
}

impl Tag for i32 {
  const TAG: i32 = 1;
}

impl Tag for f64 {
  const TAG: i32 = 2;
}

fn inner(ok: bool) -> Result[i32, i32] {
  if ok {
    return Ok(7);
  }
  return Err(5);
}

fn answer[T: Tag](ok: bool) -> Result[i32, i32] {
  match T.TAG {
    1 => match inner(ok) {
      Ok(v) => return Ok(v),
      Err(_) => {
        unreachable("the invariant broke")
      },
    },
    _ => match inner(ok) {
      Ok(v) => return Ok(v),
      Err(_) => {
        unreachable("the invariant broke")
      },
    },
  }
}

fn main() -> Result[i32, i32] {
  let v = answer[i32](true)?;
  println(v);
  Ok(v)
}
`,
  // The mixed two-receiver compound window (the merged tree's regex faces,
  // the regex VM's route walker shape): one compound access with a product
  // base the linear index algebra cannot carry — the compound prelude
  // route — beside a plain one over ONE loop's frame, the plain receiver a
  // struct's row. The compound chain priced every check's records off a
  // base slot and read `baseSlot` off the plain check's undefined: the
  // prelude spelled a `loadLocal` with no index word, and the re-walk the
  // five loop passes run refused `read-undefined` — regex-log, logsum and
  // parsing all bailed `read-undefined x1` per loop pass on the merged
  // tip (15 bails, the census's vectorize split reading 32464/3). The cure
  // refuses the across-receiver mix at the spec assembly — the plain
  // receiver's check has no base to load, the two chain shapes are not
  // priced together — and the mixed window keeps its checks whole,
  // trap-exact. The pin holds the zero-decline law and, beside it, the
  // conservative direction: the mixed loop's checks stay spelled (nothing
  // renames), the run answers the oracle exactly.
  "mixed-compound-window": `
struct Box {
  cell: Array[i32],
}

fn walk(mut box: Box, caps: Array[i32], pc: i32, nslots: i32) -> unit {
  let base = pc * nslots;
  let mut k = 0;
  while k < nslots {
    box.cell[k] = caps[base + k];
    k += 1;
  }
}

fn main() -> i32 {
  let nslots = 4;
  let mut caps: Array[i32] = Array.new(12, 0);
  let mut i = 0;
  while i < 12 { caps[i] = i; i += 1; }
  let b: Box = Box { cell: Array.new(nslots, 0) };
  walk(b, caps, 2, nslots);
  let mut s = 0;
  i = 0;
  while i < nslots { s += b.cell[i]; i += 1; }
  println(s);
  0
}
`,

  // The guarded inline enum's lifecycle ops (the guarded-inline lever's
  // post-RC spellings): an inline enum whose payload slots carry heap
  // handles rides rc-insert's dupGuarded/dropGuarded forms, and the
  // frame-end releases ride per-iteration (the writeback reassignment
  // releases the previous iteration's temp). The walk refused both shapes
  // wholesale — `unmodeled-kind:dupGuarded` — until it modeled the guarded
  // ops' value laws (the null-safe release family included); the corpus
  // names them device-session, regex-log, logsum, parsing and streams
  // (18 declines on the pre-cure tree). The payload's heap type is
  // incidental to the shape — an Array keeps the single-source census
  // slice import-free — and the string-payload Result's `?` desugar
  // carries the same shape through the error copy (the next slice).
  "guarded-enum-lifecycle": `
enum Src {
  Got(Array[i32]),
  Done,
}

fn take(b: Array[i32], k: i32) -> Src {
  if k < b.len() {
    Src.Got(b)
  } else {
    Src.Done
  }
}

fn scan(b: Array[i32]) -> i32 {
  let mut n = 0;
  let mut k = 0;
  while k < 6 {
    let s = take(b, k);
    match s {
      Src.Got(bb) => {
        n += bb.get(k % bb.len());
      },
      Src.Done => {
        n += 1;
      },
    }
    k += 1;
  }
  n
}

fn main() -> i32 {
  let b = Array.new(8, 0);
  println(scan(b));
  0
}
`,

  // The string-payload error enum's `?` copy: the Err arm's error value
  // copies member-wise through the guard-bumped temps inside a
  // loop-bearing function — the try operator's desugar mints the guarded
  // copies (two declines on the pre-cure tree, the witness re-derived
  // from the graphics/svg shapes).
  "guarded-error-copy": `
enum ParseErr {
  Msg(string),
  Code(i32),
}

fn flattenish(n: i32) -> Result[i32, ParseErr] {
  if n > 0 {
    Ok(n)
  } else {
    Err(ParseErr.Msg("no path"))
  }
}

fn appendish(n: i32) -> Result[i32, ParseErr] {
  let pts = flattenish(n)?;
  let mut t = 0;
  let mut i = 2;
  while i < pts + 2 {
    t += i;
    i += 1;
  }
  Ok(pts + t)
}

fn main() -> i32 {
  match appendish(-1) {
    Ok(v) => println(v),
    Err(_) => println("err"),
  };
  match appendish(3) {
    Ok(v) => println(v),
    Err(_) => println("err"),
  };
  0
}
`,

  // The census law at the degenerate end of every shape class: the empty
  // body, the single straight-line block, the false-on-entry loop, the
  // nested loop whose inner body breaks, the labeled break out of the
  // outer loop.
  "degenerate-shapes": DEGENERATE_SHAPES,

  // The runtime zero-trip walk: every rename and elision stays honest
  // when the trip count answers zero.
  "zero-trip-window": ZERO_TRIP_WINDOW,

  // The vectorizer's candidate gate: one loop-bearing function beside
  // loop-free helpers, and main calls only the loop-free ones (an inlined
  // loop would copy the while into its caller and change the vectorize
  // step's admission set mid-pipeline). The vectorize step converts only
  // the bodies whose shape names a loop (the hoist step's gate; a
  // no-while body's form is loop-free, so the rewrite's sites/tree zip
  // could only run zero iterations and the conversion is provably a
  // no-op). The split's converted count is the loop-bearing functions
  // exactly, and under the whole function count — the two halves the
  // gate's regression reds.
  "vectorize-gate": `
fn twice(x: i32) -> i32 {
  return x * 2;
}

fn labelOf(n: i32) -> string {
  if n > 0 {
    return "pos";
  }
  "neg"
}

fn sumTo(n: i32) -> i32 {
  let mut t = 0;
  let mut i = 0;
  while i < n {
    t += i;
    i += 1;
  }
  t
}

fn main() -> i32 {
  println(twice(3));
  println(labelOf(2));
  0
}
`,
};

describe("the conversion census (the substrate's zero-decline law)", () => {
  for (const [label, source] of Object.entries(PROGRAMS)) {
    for (const opt of ["speed", "size"] as const) {
      it(`${label}@${opt}: every function rode its substrate pass`, () => {
        const census = censusOf(source, opt);
        assertNoDeclines(census, `${label}@${opt}`);
      });
    }
  }

  it("the speed level's census carries every substrate pass that ran, with the conversion split", () => {
    const census: BailCensus = censusOf(PROGRAMS["loop-carriers"]!, "speed");
    // The default level runs all seven substrate passes; the slice bears
    // loops, so each pass's judgment ran on real functions (the loop
    // passes only walk functions whose shape names a candidate — the
    // split's converted count is the functions they walked).
    for (const pass of [
      "oir-constprop",
      "oir-bounds",
      "oir-vectorize",
      "oir-hoist",
      "oir-strength",
    ]) {
      const e = census[pass];
      assert.notEqual(e, undefined, `${pass} must record its split at the speed level`);
      assert.ok(
        e!.oirFuncs > 0,
        `${pass} converted ${e!.oirFuncs} function(s) — the slice's shapes should give it work`,
      );
      assert.equal(e!.bailedFuncs, 0, `${pass} declined ${e!.bailedFuncs} function(s)`);
      assert.deepEqual(e!.bailReasons, {}, `${pass} named a bail reason — the census law reds`);
    }
  });

  it("the vectorizer's candidate gate: the split's converted count is the lowered module's loop-bearing functions exactly, and under the whole function count", () => {
    // The lowered module's own loop-bearing count (the slice is
    // inline-stable: main calls no loop-bearing function, so the inliner
    // copies no while into a caller and the vectorize step's admission set
    // is the lowered module's).
    const checked = check(PROGRAMS["vectorize-gate"]!, { opt: "speed" });
    assert.equal(checked.ok, true, "the gate slice must check");
    const ir = lowerCheckedForTest(checked);
    let loopBearing = 0;
    let nonExtern = 0;
    for (const fn of ir.funcs) {
      if (fn.extern !== undefined) continue;
      nonExtern++;
      let has = false;
      walkInstrs(fn.body, (instr) => {
        if (instr.k === "while") has = true;
      });
      if (has) loopBearing++;
    }
    assert.ok(loopBearing >= 1, "the gate slice must carry at least one loop");
    assert.ok(loopBearing < nonExtern, "the gate slice must carry loop-free functions beside the loop");
    const census = censusOf(PROGRAMS["vectorize-gate"]!, "speed");
    const e = census["oir-vectorize"];
    assert.notEqual(e, undefined, "the vectorizer must record its split at the speed level");
    assert.equal(
      e!.oirFuncs,
      loopBearing,
      `the split's converted count is ${e!.oirFuncs} against ${loopBearing} loop-bearing functions — the candidate gate walks only the bodies whose shape names a loop (a no-while body converts to an empty loop tree, so its conversion is provably a no-op); a count above the loop-bearing functions means the gate regressed`,
    );
    assert.equal(e!.bailedFuncs, 0);
    assert.deepEqual(e!.bailReasons, {});
  });

  it("the none level runs no substrate pass and carries no census", () => {
    const result = compile(PROGRAMS["match-carrier"]!, { opt: "none" });
    assert.equal(result.ok, true);
    assert.equal(result.bailCensus, undefined, "the none level records no conversion census");
  });
});

// The degenerate shapes' answer law: the same module compiles at every
// level, runs, and answers the exact stdout with exit 0 and zero live
// objects — the census's zero-decline law beside its observable twin (a
// mis-sealed join or a mis-spelled exit edge would show here before any
// census row moves).
describe("the degenerate shapes' answers at every level", () => {
  const EXPECTED: Record<string, string> = {
    // The zero-trip walk adds nothing, each surviving outer pass adds the
    // inner loop's 0 + 1 (the k == 2 break), and the labeled break fires
    // on j == 1 — total 2, then the folded constant 5.
    "degenerate-shapes": "2\n5\n",
    "zero-trip-window": "0\n",
  };

  for (const [label, source] of Object.entries({ "degenerate-shapes": DEGENERATE_SHAPES, "zero-trip-window": ZERO_TRIP_WINDOW })) {
    for (const opt of ["none", "speed", "size"] as const) {
      it(`${label}@${opt}: compiles, runs, leaks nothing, answers the oracle`, async () => {
        const result = compile(source, { opt });
        assert.equal(result.ok, true, result.ok ? "" : result.diagnostics.map((d) => `${d.code} ${d.message}`).join("; "));
        let out = "";
        const instance = await instantiateRho(result.wasm!.slice(), (t) => {
          out += t;
        });
        assert.equal((instance.exports["main"] as () => number)(), 0, `${label}@${opt}: exit 0`);
        assert.equal(out, EXPECTED[label]!, `${label}@${opt}: the exact oracle stdout`);
        assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, `${label}@${opt}: leak-free`);
      });
    }
  }
});
