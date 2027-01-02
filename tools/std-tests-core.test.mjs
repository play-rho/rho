// std's base units and the runner surface: the std sources census
// (formatter-clean, version headers, error census), sort, arrays, iter
// with the lazy producers, deque, pqueue, bitset, the std/test harness,
// omap, the props runner, the DCE size laws over std imports, and lru,
// log and xml. The shared drivers and oracles live in
// tools/std-test-shared.mjs.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import crypto from "node:crypto";
import { dirname, join } from "node:path";
import {
  compileProject,
  format,
  instantiateRho,
} from "../packages/compiler/dist/src/index.js";
// The checker's own operator-trait table, deep-imported for the generic
// sum's coverage cross-pin: std's Zero impl set must equal the Add row.
import { primOperatorTraitSupport } from "../packages/compiler/dist/src/checker/trait-decls.js";
import { diskResolver, stdScopes } from "./import-resolver.mjs";
import { LIBRARIES, libRoot, repoDependencyTable } from "./package-catalog.mjs";
import { gatedDescribe, root, stdDir, testsDir, runDriver, driverLines, suiteDriver, toBits, makeRandom } from "./std-test-shared.mjs";

// ----------------------------------------------------------- std sources --

describe("the library sources are formatter-clean", () => {
  it("every .rho file under std/ and every @rho-libs package (drivers included) is in canonical format", () => {
    const files = [];
    for (const f of readdirSync(stdDir)) {
      if (f.endsWith(".rho")) files.push(join(stdDir, f));
    }
    for (const f of readdirSync(testsDir)) {
      if (f.endsWith(".rho")) files.push(join(testsDir, f));
    }
    for (const lib of LIBRARIES) {
      const dir = libRoot(lib.pkg);
      for (const f of readdirSync(dir)) {
        if (f.endsWith(".rho")) files.push(join(dir, f));
      }
    }
    assert.ok(files.length >= 5, "expected the library sources plus drivers");
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      assert.equal(format(src), src, `${f} is not formatter-clean`);
    }
  });
});



// The style guide's Errors law (spec/style.md), pinned mechanically over
// the std unit sources. std and the @rho-libs packages are the library
// tier of the two-tier law: their public APIs answer nameable, matchable
// error types, and the census keeps that shape from drifting — no unit
// returns a string-error Result outside a doc comment (a string cannot
// be matched, loses its position, and turns every `?` crossing into ad
// hoc text surgery), and every error type a unit declares is `pub` (an
// error a caller cannot name is an error it cannot handle). The plain
// application tier — `Result[T, string]`, the library's own error type,
// or a small project enum — is the applications', examples' and
// scripts' choice, not a unit's obligation; a unit may still teach mains
// in its `///` doc fences (those spell `Result[i32, string]` on
// purpose), so doc-comment lines are excluded.
describe("the error census (spec/style.md's Errors law)", () => {
  // Every shipped unit, std's and the @rho-libs packages': one law over
  // one library surface, wherever a unit lives.
  const unitFiles = () => {
    const files = [];
    for (const f of readdirSync(stdDir)) {
      if (f.endsWith(".rho")) files.push(join(stdDir, f));
    }
    for (const lib of LIBRARIES) {
      const dir = libRoot(lib.pkg);
      for (const f of readdirSync(dir)) {
        if (f.endsWith(".rho")) files.push(join(dir, f));
      }
    }
    return files;
  };

  it("no unit returns a string-error Result outside a doc comment", () => {
    const files = unitFiles();
    assert.ok(files.length >= 45, "expected the full unit set");
    // Doc-comment lines come out first (a fence's `main` may answer
    // Result[i32, string]); the scan then reads the joined remainder, so a
    // Result type wrapped across lines by the formatter cannot hide.
    const offenders = [];
    for (const f of files) {
      const body = readFileSync(f, "utf8")
        .split("\n")
        .filter((l) => !l.trimStart().startsWith("///"))
        .join("\n");
      const re = /Result\[(?:[^\[\]]|\[[^\[\]]*\])*,\s*string\s*\]/g;
      let m;
      while ((m = re.exec(body)) !== null) {
        const line = body.slice(0, m.index).split("\n").length;
        offenders.push(`${f}:${line}: ${m[0]}`);
      }
    }
    assert.deepEqual(offenders, []);
  });

  it("every error type a unit declares is pub", () => {
    const files = unitFiles();
    const offenders = [];
    for (const f of files) {
      const lines = readFileSync(f, "utf8").split("\n");
      lines.forEach((l, i) => {
        if (l.trimStart().startsWith("///")) return;
        const m = /^(?:struct|enum)\s+\w*Err\b/.exec(l.trim());
        if (m) offenders.push(`${f}:${i + 1}: ${l.trim()}`);
      });
    }
    assert.deepEqual(offenders, [], "an error type a caller cannot name is one it cannot handle");
  });
});

// ----------------------------------------------------------------- sort --

gatedDescribe("std/sort", () => {
  it("sorts exactly, proves stability, and covers every helper's edges", async () => {
    const out = await driverLines("sort_api.rho");
    assert.deepEqual(out.split("\n"), [
      "stable=1302", // equal keys keep input tag order: 1,3 then 0,2
      "empty=",
      "single=9",
      "sorted-len=4",
      "desc=321",
      "desc-empty=0",
      "desc-single=7",
      "lb20=1 ub20=3", // 10 20 20 30: range [1, 3)
      "lb25=3 ub20miss=3", // missing value: both bounds at 3
      "lb5=0 ub35=4", // below all / above all
      "lb-empty=0 ub-empty=0",
      "bs20=1", // binarySearch lands on the first of the equal pair
      "bs25=none",
      "bs5=none",
      "bs35=none",
      "bs-empty=none",
      "ones=0..3", // all equal: full range
      "bs-ones=0", // all equal: the search lands on the first element
      "dedup=123 len=3",
      "dedup-empty=0",
      "dedup-single=7",
      "dedup-all=5 len=1",
      "rev=213", // sortBy never mutates its input (3,1,2 -> 2,1,3)
      "rev-single=7",
      "rev-empty=0",
      "fill-all=3 v=999",
      "fill-part=1 v=959",
      "fill-clamp=3 v=777",
      "fill-inverted=0 v=777",
      "retain=5 v=17737 len=5", // 1 7 7 3 7 kept in input order, in place
      "retain-alias=2 alias-len=2", // the copied value shares the compaction
      "retain-empty=0",
      "retain-none=0 len=0", // nothing survives; the array truncates to empty
      "retain-all=4 len=4", // everything survives; the array is unchanged
      "retain-stable=2 tags=02", // surviving records keep their input order
      "bycmp-asc=123 desc=321", // the sign closure: flip the subtraction, walk both ways
      "bycmp-empty=0",
      "bycmp-stable=1302", // the sign form keeps the stability law
      "", // concat/slice/copyOf run in the arrays_api driver (one home per fn)
    ]);
  });

  it("sortBy is exact on a seeded random grid vs Array.prototype.sort", async () => {
    const rnd = makeRandom(4711);
    const cases = [];
    let src = 'import "std/sort";\n\nfn less(a: i32, b: i32) -> bool {\n  a < b\n}\n\nfn main() -> i32 {\n';
    for (let c = 0; c < 8; c++) {
      const n = 1 + Math.floor(rnd() * 40);
      const vals = [];
      let lit = `  let mut a${c}: Array[i32] = Array.new();\n`;
      for (let i = 0; i < n; i++) {
        const v = Math.floor(rnd() * 20) - 10; // heavy duplication on purpose
        vals.push(v);
        lit += `  a${c}.push(${v});\n`;
      }
      src += lit + `  let s${c} = sort.sortBy(a${c}, less);\n`;
      for (let i = 0; i < n; i++) src += `  println(s${c}.get(${i}));\n`;
      cases.push([...vals].sort((a, b) => a - b));
    }
    src += "  0\n}";
    const out = await runDriver(src, join(testsDir, "sort_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    let k = 0;
    for (const sorted of cases) {
      for (const v of sorted) {
        assert.equal(Number(lines[k]), v, `grid row ${k}`);
        k++;
      }
    }
    assert.equal(k, lines.length, "one line per element");
  });
});

// -------------------------------------------------------------- arrays --

gatedDescribe("std/arrays", () => {
  it("covers every construction and combination helper, clamp and step laws included", async () => {
    const out = await driverLines("arrays_api.rho");
    assert.deepEqual(out.split("\n"), [
      "cat=1 2 3 4 5",
      "cat-empty=0",
      "cat-left=1",
      "cat-right=3",
      "cat-input=15", // filling the concat COPY left both inputs alone (a[0]=1, b[2]=5)
      "cat-len=5",
      "slice=20 30",
      "slice-clamp=4", // [-5, 99) clamps to the whole array
      "slice-past=0", // start at len: empty
      "slice-inverted=0", // empty range
      "slice-point=0", // start == end: empty
      "slice-empty=0",
      "copy=78 copy=2", // the copy is independent; filling it left f alone
      "rep=3 3 3 3",
      "rep-zero=0",
      "rep-neg=0", // the negative clamp: empty
      "rep-str=abab",
      "range=0 1 2 3 4",
      "range-stride=0 3 6 9",
      "range-down=5 4 3 2 1",
      "range-neg=0 -4 -8", // a negative step walks down, stopping before end
      "range-zero-step=0", // THE STEP LAW: a zero step answers empty, never spins
      "range-up-eq=0", // start == end with an upward step: empty
      "range-wrong-dir=0", // upward step, start >= end: empty
      "range-wrong-neg=0", // downward step, start <= end: empty
      "range-skip-end=0 2 4", // end is exclusive
      "range-big=3", // -3, -1, 1 — 3 is past end
      "join=a.b.c",
      "join-none=hey", // the empty separator spells chars() back to its string
      "join-empty=0",
      "text-join=x-yy", // the Array[string] spelling lives in std/text
      // zip: position-wise pairs to the SHORTER side; flatten: one level
      // of nesting removed; neither ever touches its input
      "zip=1:a 2:b",
      "zip-short=3",
      "zip-empty=0",
      "zip-input=3 a",
      "flat=1 2 3", // the empty inner array contributes nothing
      "flat-empty=0",
      "flat-input=3 2",
      "",
    ]);
  });
});

// ----------------------------------------------------------------- iter --

// ------------------------------------------- std/iter: lazy producers --
//
// The JS slice/pair oracle for the 1.5 lazy producers: the same inputs the
// driver spells, recomputed here with plain JS slice/group logic, so the
// driver's pins cannot drift from the documented laws — chunks/windows are
// runs and windows over the SURVIVORS, zip/enumerate pair by survivor
// position, chain bounds the tail not the take, flatten bounds the pieces.
function iterProducerLines() {
  const lxs = [3, 1, 4, 1, 5, 2, 8];
  const isEven = (v) => v % 2 === 0;
  const evens = lxs.filter(isEven);
  const rows = [[1, 2], [3], [], [4]];
  const names = ["a", "b", "c", "d"];
  const tail = [9, 7];
  const show = (a) => a.join(" ");
  const showRows = (rs) => rs.map(show).join("|");
  const showPairs = (ps) => ps.map(([i, v]) => `${i}:${v}`).join(" ");
  const showZip = (ps) => ps.map(([v, name]) => `${v}:${name}`).join(" ");
  const chunks = (xs, n) => {
    const out = [];
    for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
    return out;
  };
  const windows = (xs, n) => {
    const out = [];
    for (let i = 0; i + n <= xs.length; i++) out.push(xs.slice(i, i + n));
    return out;
  };
  const enumed = (xs) => xs.map((v, i) => [i, v]);
  const zip = (xs, ys) => {
    const out = [];
    for (let i = 0; i < xs.length && i < ys.length; i++) out.push([xs[i], ys[i]]);
    return out;
  };
  const zipped = zip(evens, names);
  const deep = zip(zipped, zip(lxs, names));
  return [
    `lazyenum=${showPairs(enumed(evens))}`, // survivor indices, not raw slots
    `lazyenum-eager=${showPairs(enumed(evens))}`,
    `lazyenum-take=${showPairs(enumed(evens.slice(0, 2)))}`, // the bound rides the indices
    "lazyenum-empty=0",
    `chunk2=${showRows(chunks(lxs, 2))}`, // runs of survivors, tail short
    `chunk3=${showRows(chunks(lxs, 3))}`,
    "chunk-empty=0",
    "chunk-zero=0",
    "chunk-neg=0",
    `chunk-filter=${showRows(chunks(evens, 2))}`, // the SURVIVORS group, never raw slots
    `chunk-take=${showRows(chunks(evens.slice(0, 2), 2))}`, // take ends the stream mid-run
    `chunk-eager=${showRows(chunks(lxs, 2))}`,
    `win2=${showRows(windows(lxs, 2))}`, // survivors - n + 1 windows
    `win3=${showRows(windows(lxs, 3))}`,
    "win-n=0", // fewer survivors than n: no window, not a short one
    "win-zero=0",
    "win-neg=0",
    `win-filter=${showRows(windows(evens, 2))}`,
    `win-eager=${showRows(windows(lxs, 2))}`,
    "win-reuse=true 6", // stateless per run: the same view answers twice
    `lazychain=${show([...evens, ...tail])}`,
    `lazychain-eager=${show([...evens, ...tail])}`,
    `lazychain-take=${show([...evens.slice(0, 2), ...tail])}`, // the tail rides whole
    `lazychain-empty=${show(tail)}`,
    `lazyzip=${showZip(zip(evens, names))}`, // the k-th SURVIVOR takes ys[k]
    `lazyzip-eager=${showZip(zip(evens, names))}`,
    `lazyzip-short=${showZip(zip(evens, ["x"]))}`, // the shorter side ends the walk
    "lazyzip-empty=0",
    `lazyzip-take=${showZip(zip(evens.slice(0, 2), names))}`,
    `lazyflat=${show(rows.flat())}`, // empty piece contributes nothing
    `lazyflat-eager=${show(rows.flat())}`,
    `lazyflat-take=${show(rows.slice(0, 2).flat())}`, // take bounds the PIECES
    "lazyflat-empty=0",
    `lazyflat-filter=${show(rows.filter((p) => p.length > 1).flat())}`,
    // The free producers' inference shapes: every type parameter unifies
    // from the call alone — mapped views (U from the closure's answer, the
    // closure's parameter unannotated), tuple elements (the product
    // re-enters lazy), a tuple-typed ys side, the pieces' type inside the
    // nested Array[W] argument, and the generic bodies — no annotation at
    // any call site.
    `zipinfer-map=${showZip(zip(lxs.map((v) => v * 10), names))}`,
    `zipinfer-relazy=${show(zipped.map(([v]) => v + 1))}`,
    `zipinfer-nested=${showPairs(zip(zipped.map(([v]) => v), tail))}`,
    `zipinfer-deep=${deep.length} ${deep[0][1][0]} ${deep[0][1][1]}`,
    `zipinfer-generic=${showPairs(zip(evens, [1, 2]))}`,
    `flatinfer-map=${show(lxs.map((v) => [v, v + 1]).flat())}`,
    `flatinfer-chain=${show(lxs.filter(isEven).map((v) => [v, v + 1]).slice(0, 2).flat())}`,
    `flatinfer-zip=${show(zipped.map(([v, name]) => [v, name.length]).flat())}`,
    `flatinfer-generic=${show([[10, 20], [30]].flat())}`,
    // andThen: the option stage — None drops, Some unwraps; the earlier
    // stages apply first (a map rides ahead of the option test) and take
    // bounds the survivors after the option filter like after any stage.
    "lazyandthen=2 1 4", // lxs's evens halve: 4->2, 2->1, 8->4; odds drop
    "lazyandthen-empty=",
    "lazyandthen-none=", // every element answers None: nothing survives
    "lazyandthen-map=1 2 3 4", // the doubling rides AHEAD of the option test
    "lazyandthen-take=2 1", // take bounds the survivors after the filter
    `producer-input=${show(lxs)}`, // the root untouched by every producer
  ];
}

gatedDescribe("std/iter", () => {
  it("pins every combinator's answer, order law and vacuous case, and a chained pipeline", async () => {
    const out = await driverLines("iter_api.rho");
    assert.deepEqual(out.split("\n"), [
      "map=6 2 8 2 10", // in input order
      "map-empty=0",
      "filter=4", // the evens of 3 1 4 1 5
      "filter-count=1",
      "take=3 1 4",
      "take-zero=0",
      "take-neg=0", // the clamp: empty
      "take-past=5", // past the end: a copy of everything
      "drop=4 1 5",
      "drop-zero=3 1 4 1 5", // a copy of everything
      "drop-neg=3 1 4 1 5",
      "drop-past=0",
      "input=3 1 4 1 5", // no combinator mutated the input (reverse pins run in the sort_api driver)
      "fold=14", // ((0+3)+1)+4+1+5
      "fold-empty=7", // init answered, combine never called
      "sum=14",
      "sum-empty=0",
      "sum64=3000000003", // exact wide walk
      "sumf=2.75",
      // the generic sum's coverage table, executable form: every width the
      // operator table's Add row names beyond the twins' three, plus string
      // (whose zero is ""), each answering the same left-to-right walk;
      // empty in, the width's zero out
      "sumf32=0.75",
      "sumf32-empty=0.0", // the float spelling prints its zero as 0.0
      "sumi8=3",
      "sumi8-empty=0",
      "sumi16=3",
      "sumi16-empty=0",
      "sumu16=3",
      "sumu16-empty=0",
      "sumu32=3",
      "sumu32-empty=0",
      "sumu64=3",
      "sumu64-empty=0",
      "sumbyte=3",
      "sumbyte-empty=0",
      "sumstr=abcdef", // string's zero is "" — the concatenation walk
      "sumstr-empty=",
      "max=5",
      "min=1",
      "max-tie=k2t0", // the FIRST of equal maxima keeps the seat
      "min-empty=none",
      // the generic extremes: one T: Cmp walk over every ordered width
      // and char; empty in, None out; the NaN law both ways
      "maxc=5",
      "minc=1",
      "maxc-empty=none",
      "minc-empty=none",
      "maxc64=3000000000", // the same walk answers the wide max
      "minc64=1",
      "maxc64-empty=none",
      "maxc64-tie=7", // ties keep the FIRST maximum's seat
      "minc64-tie=3", // ties keep the FIRST minimum's seat
      "maxf=2.25",
      "minf=-1.0",
      "maxf-nan-late=3.5", // a later NaN never takes the seat
      "minf-nan-late=1.5",
      "maxf-nan-first=nan", // a NaN at index 0 poisons the answer (the builtin comparison law)
      "maxch=z", // char orders by code point through the same walk
      "minch=a",
      "minch-empty=none",
      "count=1",
      "count-empty=0",
      "any=true",
      "any-none=false", // any of empty is false
      "all=true",
      "all-vacuous=true", // all of empty is true
      "pos=2", // the FIRST even element's index
      "pos-empty=none",
      // find: the element-shaped twin of position — the first match whole,
      // the miss and the empty array None, the walk agreeing with position
      "find=to", // the first 2-character word stops the walk
      "find-miss=none",
      "find-empty=none",
      "find-num=4",
      "find-pos-agree=true", // find's element sits at position's index
      // flatMap: map-to-arrays concatenated in input order, one walk
      "flatmap=1 2 3 1 1 2", // each n expands to its own run, runs in order
      "flatmap-empty-run=5", // an empty run contributes nothing
      "flatmap-empty-in=0",
      "flatmap-input=3 5", // the inputs keep their lengths (never mutated)
      "fcontains-nan=false", // the builtin membership law over floats: the machine's f64 equality
      "findexof-nan=-1", // NaN is found by nothing
      "feq-zero=true", // -0.0 IS 0.0 element-wise
      "findexof-negzero=0", // either spelling answers the same slot
      "fcontains-negzero=true",
      "fe=3 1 4 1 5", // forEach ran once per element, in order
      "pipe=8", // take 2 of map double of filter evens: the one intermediate array
      // the lazy view (1.4): the same laws, one fused loop per terminal,
      // every answer riding with its eager twin so the spellings cannot drift
      "lazysum=28", // evens 4 2 8 doubled, summed — the bench pipeline's shape
      "lazysum-eager=28", // the eager twin answers the same number
      "lazycompose=40 60", // filter∘filter then map∘map: written order = application order
      "lazyfilter-raw=8 4 16", // THE VIEW'S OWN LAW: filter tests the RAW element even after a map
      "lazyfilter-raw-eager=6 2 8 2 10 4 16", // the eager twin spells the OTHER reading (all doubled values are even)
      "lazytake=4 2", // take bounds the first two SURVIVORS, not the first two raw slots
      "lazytake-zero=0", // the clamp law
      "lazytake-neg=0",
      "lazytake-past=3", // past the end: everything that passes
      "lazytake-clamp=2 2", // two takes clamp to the smaller bound, in either order
      "lazyfirst=4 after 3 visits", // the short circuit: the walk stopped at the first survivor
      "lazyfirst-hit=4",
      "lazyfirst-miss=none", // filter-all answers None
      "lazyfirst-empty=none", // the empty root answers None
      "lazyempty-sum=0", // the vacuous cases, per terminal: empty root
      "lazyempty-count=0",
      "lazyempty-join=", // empty in, "" out
      "lazyempty-collect=0",
      "lazyall-sum=0", // filter-all: nothing survives any terminal
      "lazyall-count=0",
      "lazyall-join=",
      "lazyforeach=2 4", // forEach ran on the survivors, in order; the empty root contributed nothing
      "lazyjoin=rho!|to!|wasm!", // the separator rides between answers
      "lazyjoin-nums=2, 4, 6", // numbers print through the interpolation law
      "lazysum64=3000000003", // the wide spelling, same-shaped as the eager one
      "lazysumf=2.75", // the float spelling
      "lazymap=12", // `.map[V]`: rows to scores, the filter still testing the raw row
      "lazyinput=7 true", // the view held the root alive and never mutated it
      "lazyagree=true 1600", // 64 LCG elements: the two spellings agree element for element
      "lazyfilter-naive=2", // the expressibility law: `.filter` after `.map` tests the RAW slots (only 5 and 8 exceed 4), not the mapped answers (which would keep all four)
      "lazyfilter-expressed=6 8 10 16", // the expressible spelling: the transform inside the predicate, then the map
      "lazycapture=3 3 4 5 100", // stage closures capture their own locals through composition; the closure PARAMETER shadows the outer x (still 100)
      "lazycapture-map=23", // a captured offset rides the map stage: (1+10)+(2+10)
      "lazymap-two=7|5", // `.map` through TWO stages: row -> key -> text, the filter still on the raw row
      "lazymap-onto=2:6", // a `.map` composed onto a `.map`'d view: double then stringify
      "lazyandthen=4 8", // the bind: Some keeps, None drops, the element type changes
      "lazyandthen-join=2,4", // the bind rides the string stage too
      // the lazy producers (1.5): every line below is recomputed by the
      // JS slice/pair oracle above, so the pins cannot drift from the
      // documented laws — survivor-positional pairing, survivor grouping,
      // the take bound riding every walk, the eager twins agreeing.
      ...iterProducerLines(),
      "",
    ]);
  });
});

// -------------------------------------------------------- the generic sum --

/**
 * The generic sum's gate legs (std/iter's `sum[T: Zero + Add]`, the one
 * walk that replaced the width-named sum/sumI64/sumF64): the coverage
 * cross-pin holds std's Zero impl set — read from the std source —
 * against the checker's own Add row, so the two tables cannot drift in
 * either direction, and the refusal faces hold the two diagnostics an
 * uncovered element type answers (one E0231 per missed bound: the Zero
 * miss plain — it is not an operator trait — and the Add miss carrying
 * the primitive-operator note). Each refusal compiles its own one-call
 * unit against the real std sources, the same resolver the drivers ride.
 */
gatedDescribe("the generic sum's zero law", () => {
  it("the Zero impl set is the checker's Add row, read from the std source", () => {
    const src = readFileSync(join(stdDir, "iter", "mod.rho"), "utf8");
    const impls = [...src.matchAll(/^impl Zero for (\w+) \{$/gm)].map((m) => m[1]);
    assert.equal(impls.length, 11, `expected the eleven impls, found: ${impls.join(", ")}`);
    const prims = [
      "i8", "i16", "i32", "i64", "u16", "u32", "u64", "byte", "f32", "f64",
      "f16", "bf16", "bool", "char", "string", "unit",
      "V128", "F32x4", "I32x4", "F64x2", "I64x2", "I16x8", "I8x16",
    ];
    for (const name of prims) {
      assert.equal(
        impls.includes(name),
        primOperatorTraitSupport("Add", name),
        `Zero's impl set and the checker's Add row disagree on '${name}'`,
      );
    }
  });

  it("sum over bool refuses E0231 twice: the Zero miss plain, the Add miss with the operator note", () => {
    const project = compileProject(
      [
        'import "std/iter";',
        "",
        "fn main() -> i32 {",
        "  println(iter.sum([true, false]));",
        "  0",
        "}",
      ].join("\n"),
      {
        path: join(testsDir, "sum-refusal-bool.rho"),
        scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
        resolve: diskResolver(),
      },
    );
    assert.equal(project.result.ok, false, "the bool array must refuse");
    const misses = project.result.diagnostics.filter((d) => d.severity === "error" && d.code === "E0231");
    assert.equal(misses.length, 2, `expected exactly two E0231 misses, got: ${JSON.stringify(misses.map((d) => d.message))}`);
    assert.ok(
      misses.some((d) => d.message === "'bool' does not implement 'iter.Zero' (bound of parameter 'T' in 'iter.sum')"),
      `expected the plain Zero miss, got: ${JSON.stringify(misses.map((d) => d.message))}`,
    );
    assert.ok(
      misses.some((d) =>
        d.message ===
        "'bool' does not implement 'Add' (bound of parameter 'T' in 'iter.sum') — the trait holds on a primitive only where its operator is defined: 'bool' carries none of 'Add'"
      ),
      `expected the Add miss with the primitive-operator note, got: ${JSON.stringify(misses.map((d) => d.message))}`,
    );
  });

  it("sum over char refuses E0231 twice: the Zero miss plain, the Add miss with the operator note", () => {
    const project = compileProject(
      [
        'import "std/iter";',
        "",
        "fn main() -> i32 {",
        "  println(iter.sum(['a', 'b']));",
        "  0",
        "}",
      ].join("\n"),
      {
        path: join(testsDir, "sum-refusal-char.rho"),
        scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
        resolve: diskResolver(),
      },
    );
    assert.equal(project.result.ok, false, "the char array must refuse");
    const misses = project.result.diagnostics.filter((d) => d.severity === "error" && d.code === "E0231");
    assert.equal(misses.length, 2, `expected exactly two E0231 misses, got: ${JSON.stringify(misses.map((d) => d.message))}`);
    assert.ok(
      misses.some((d) => d.message === "'char' does not implement 'iter.Zero' (bound of parameter 'T' in 'iter.sum')"),
      `expected the plain Zero miss, got: ${JSON.stringify(misses.map((d) => d.message))}`,
    );
    assert.ok(
      misses.some((d) =>
        d.message ===
        "'char' does not implement 'Add' (bound of parameter 'T' in 'iter.sum') — the trait holds on a primitive only where its operator is defined: 'char' carries none of 'Add'"
      ),
      `expected the Add miss with the primitive-operator note, got: ${JSON.stringify(misses.map((d) => d.message))}`,
    );
  });
});

// ---------------------------------------------------------------- deque --

gatedDescribe("std/deque", () => {
  it("covers the empty laws, wraparound at cap 4/8, growth and aliasing", async () => {
    const out = await driverLines("deque_api.rho");
    assert.deepEqual(out.split("\n"), [
      "empty len=0 cap=4 isEmpty=true",
      "popEmpty front=None len=0",
      "popEmptyBack=None",
      "frontEmpty=None backEmpty=None",
      "single len=1 isEmpty=false front=Some(1) back=Some(1)",
      "singleF front=Some(2) back=Some(2)",
      "popSingle=0 isEmpty=true",
      "popBackSingle isEmpty=true",
      "cap4 len=4 cap=4 front=Some(1) back=Some(4)",
      "after2 len=2 front=Some(3)",
      "wrapBack len=4 front=Some(3) back=Some(6) cap=4",
      "seq=3456",
      "wrapFront len=4 front=Some(8) back=Some(4)",
      "seq2=8734",
      "grown cap=8 len=5 front=Some(10) back=Some(50)",
      "grown seq=10,20,30,40,50",
      "from front=Some(7) len=2",
      "from drained isEmpty=true len=0",
      "drained pop=None",
      // The mut-method aliasing law: one deque object, every alias sees the
      // advance (the old pin held the free-fn snapshot shape: viewLen=1).
      "alias viewLen=2 dLen=2 viewBack=Some(2)",
      "",
    ]);
  });

  it("mirrors a seeded operation grid against JS shift/unshift/push/pop", async () => {
    const rnd = makeRandom(20261214);
    const mirror = [];
    const expected = [];
    let src = 'import "collections/deque";\n\nfn showOpt(v: Option[i32]) -> string {\n  match v {\n    Some(n) => {\n      let out = "Some(${n})";\n      out\n    },\n    None => {\n      let out = "None";\n      out\n    },\n  }\n}\n\nfn main() -> i32 {\n  let mut d = deque.new[i32]();\n';
    for (let op = 0; op < 340; op++) {
      const roll = rnd();
      if (roll < 0.3) {
        const v = Math.floor(rnd() * 101) - 50;
        src += `  d.pushFront(${v});\n`;
        mirror.unshift(v);
      } else if (roll < 0.6) {
        const v = Math.floor(rnd() * 101) - 50;
        src += `  d.pushBack(${v});\n`;
        mirror.push(v);
      } else if (roll < 0.8) {
        src += '  match d.popFront() {\n    Some(v) => {\n      println(v);\n    },\n    None => {\n      println("N");\n    },\n  }\n';
        expected.push(mirror.length > 0 ? String(mirror.shift()) : "N");
      } else {
        src += '  match d.popBack() {\n    Some(v) => {\n      println(v);\n    },\n    None => {\n      println("N");\n    },\n  }\n';
        expected.push(mirror.length > 0 ? String(mirror.pop()) : "N");
      }
      src += "  println(d.len());\n";
      expected.push(String(mirror.length));
      // Front/back snapshots land in the grid every 16 ops; the values are
      // computed on the JS side, so rho must agree exactly.
      if (op % 16 === 15) {
        const f = mirror.length > 0 ? `Some(${mirror[0]})` : "None";
        const b = mirror.length > 0 ? `Some(${mirror[mirror.length - 1]})` : "None";
        src += '  println("fb=${showOpt(d.front())}/${showOpt(d.back())}");\n';
        expected.push(`fb=${f}/${b}`);
      }
    }
    src += '  let arr = d.toFrontArray();\n  let mut acc = "";\n  for x in arr {\n    acc += "${x}";\n  }\n  println(acc);\n  0\n}\n';
    expected.push(mirror.join(""));
    const out = await runDriver(src, join(testsDir, "deque_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per mirrored line");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `op ${i}`);
    }
  });
});

// --------------------------------------------------------------- pqueue --

gatedDescribe("std/pqueue", () => {
  it("covers the empty laws, both comparator directions and duplicate keys", async () => {
    const out = await driverLines("pqueue_api.rho");
    assert.deepEqual(out.split("\n"), [
      "empty len=0 isEmpty=true peek=None",
      "popEmpty v=None len=0",
      "single len=1 peek=Some(42)",
      "popSingle v=Some(42) isEmpty=true",
      "filled len=6 peek=Some(1)",
      "asc=Some(1),Some(3),Some(3),Some(5),Some(8),Some(9)",
      "drained isEmpty=true len=0 peek=None",
      "desc=Some(8),Some(5),Some(3),Some(1)",
      "inter len=4 peek=Some(0)",
      "inter pops=0267 guard=4",
      "recKeys=1122",
      "recPoppedAll=true",
      "",
    ]);
  });

  it("pops a seeded duplicate-heavy grid in sorted multiset order", async () => {
    const rnd = makeRandom(20261215);
    const pushed = [];
    const lens = [];
    let src = 'import "collections/pqueue";\n\nfn less(a: i32, b: i32) -> bool {\n  a < b\n}\n\nfn main() -> i32 {\n  let mut h = pqueue.new(less);\n';
    for (let i = 0; i < 220; i++) {
      const v = Math.floor(rnd() * 30) - 10; // heavy duplication on purpose
      src += `  h.push(${v});\n`;
      pushed.push(v);
      if (i % 11 === 10) {
        lens.push(String(pushed.length));
        src += "  println(h.len());\n";
      }
    }
    lens.push(String(pushed.length));
    src += "  println(h.len());\n";
    src += '  let mut guard = 0;\n  let mut acc = "";\n  while !h.isEmpty() && guard < 1000 {\n    guard += 1;\n    match h.pop() {\n      Some(v) => {\n        acc += "${v} ";\n      },\n      None => {},\n    }\n  }\n  println(acc);\n  println(guard);\n  0\n}\n';
    const out = await runDriver(src, join(testsDir, "pqueue_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, lens.length + 2, "len snapshots + pops + guard");
    for (let i = 0; i < lens.length; i++) {
      assert.equal(lines[i], lens[i], `len snapshot ${i}`);
    }
    const pops = lines[lens.length].trim().split(/\s+/).filter((s) => s !== "").map(Number);
    const want = [...pushed].sort((a, b) => a - b);
    assert.equal(pops.length, want.length, "all elements popped");
    pops.sort((a, b) => a - b);
    assert.deepEqual(pops, want, "pop multiset equals the pushed multiset (equal keys in any order: the documented law)");
    assert.equal(lines[lens.length + 1], "220", "guard counts the pops");
  });
});

// --------------------------------------------------------------- bitset --

gatedDescribe("std/bitset", () => {
  it("covers the boundary, negative, sparse, range, complement and Eq laws", async () => {
    const out = await driverLines("bitset_api.rho");
    assert.deepEqual(out.split("\n"), [
      "empty count=0 isEmpty=true words=0 t0=false",
      "boundary words=2 count=4",
      "t0=true t61=false t62=true t63=true t64=true t65=false",
      "flip63=false flip64=false count=2",
      "cleared isEmpty=true words=0",
      "negSetEq=true negTest=false negClearEq=true negFlipEq=true",
      "sparse words=46876 count=3 t2000000=true t2000001=false",
      // has: test's twin spelling — the same walk answers both, across a
      // word boundary (3 inside the first word, 70 in the second), the
      // negative and the empty set.
      "has t3=true t4=false t70=true neg=false empty0=false",
      "range words=2 count=10 t59=false t60=true t69=true",
      "clearRange count=5 t60=false t65=true",
      "clearBig isEmpty=true words=0",
      "invCount=0",
      "negRange count=3 t0=true t2=true t3=false",
      "union count=3",
      "inter count=1 t63=true t0=false",
      "diff count=2 t63=false t0=true",
      "diffBSame=true",
      "comp words=1 count=63 t0=true t62=true t63=false",
      "compEmptyEq=true",
      "eq=true ne=false ne3=true eqEmpty=true",
      "iterLen=3 first=1000000 last=3000001",
      "iterA=0,63,64 len=3",
      "iterEmpty=0",
      "full64 words=1 count=64 t63=true t64=false",
      "full128 words=2 count=128 t127=true",
      "fullTrim count=64 words=1",
      "",
    ]);
  });

  it("mirrors a seeded set/clear/flip/test grid and the set ops against JS", async () => {
    const rnd = makeRandom(20261216);
    const mirror = new Set();
    const expected = [];
    let src = 'import "collections/bitset";\n\nfn main() -> i32 {\n  let mut s = bitset.new();\n';
    const pick = () => {
      const roll = rnd();
      if (roll < 0.75) return Math.floor(rnd() * 512);
      return 100000 + Math.floor(rnd() * 60) * 7919;
    };
    for (let op = 0; op < 300; op++) {
      const roll = rnd();
      const i = pick();
      if (roll < 0.4) {
        src += `  s[${i}] = true;\n`;
        mirror.add(i);
      } else if (roll < 0.6) {
        src += `  s[${i}] = false;\n`;
        mirror.delete(i);
      } else if (roll < 0.8) {
        src += `  s.flip(${i});\n`;
        if (mirror.has(i)) mirror.delete(i);
        else mirror.add(i);
      } else {
        src += `  println(s.test(${i}));\n`;
        expected.push(mirror.has(i) ? "true" : "false");
      }
      if (op % 10 === 9) {
        src += "  println(s.count());\n";
        expected.push(String(mirror.size));
      }
    }
    // A second set for the binary ops, built from a different stream.
    const mirrorT = new Set();
    for (let op = 0; op < 50; op++) {
      mirrorT.add(Math.floor(rnd() * 512));
    }
    src += "  let mut t = bitset.new();\n";
    for (const v of mirrorT) {
      src += `  t[${v}] = true;\n`;
    }
    const u = new Set([...mirror, ...mirrorT]);
    const inter = [...mirror].filter((v) => mirrorT.has(v));
    const diff = [...mirror].filter((v) => !mirrorT.has(v));
    const sorted = [...mirror].sort((a, b) => a - b);
    src += "  println(s.union(t).count());\n";
    src += "  println(s.intersection(t).count());\n";
    src += "  println(s.difference(t).count());\n";
    src += "  println(s.union(t) == t.union(s));\n";
    src += "  let arr = s.bits();\n  println(arr.len());\n";
    expected.push(String(u.size), String(inter.length), String(diff.length), "true", String(mirror.size));
    // Keep every get provably in range: only ask for the last bit when the
    // mirror says the set is non-empty.
    if (mirror.size > 0) {
      src += "  println(arr.get(arr.len() - 1));\n";
      expected.push(String(sorted[sorted.length - 1]));
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "bitset_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per mirrored line");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `line ${i}`);
    }
  });
});

// ----------------------------------------------------------- std/test --

// The IEEE bits of a double as a signed BigInt (the DataView spelling of
// the language's toBits()).
const F64VIEW = new DataView(new ArrayBuffer(8));
function jsBits(x) {
  F64VIEW.setFloat64(0, x, true);
  return F64VIEW.getBigInt64(0, true);
}

// The JS mirror of test.ulpDiff64's sign-magnitude law: |magA - magB|
// for equal signs, magA + magB across the boundary, NaN -> null, the
// cross-sign sum saturating at the i64 maximum.
function jsUlpDiff(a, b) {
  if (a !== a || b !== b) return null;
  const ba = jsBits(a);
  const bb = jsBits(b);
  const magA = ba & 0x7fffffffffffffffn;
  const magB = bb & 0x7fffffffffffffffn;
  if ((ba < 0n) !== (bb < 0n)) {
    const sum = magA + magB;
    return sum > 9223372036854775807n ? 9223372036854775807n : sum;
  }
  return magA > magB ? magA - magB : magB - magA;
}

// The JS mirror of test.approxF64's law. `maxUlps` stays a BigInt so the
// threshold comparison is exact at the i64 extremes.
function jsApprox(a, b, maxUlps, absTol) {
  if (a !== a || b !== b) return false;
  if (a === b) return true;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  if (Math.abs(a - b) <= absTol) return true;
  const d = jsUlpDiff(a, b);
  return d !== null && d <= maxUlps;
}

gatedDescribe("std/test", () => {
  it("records the exact failure messages, the ulp laws and the verdicts", async () => {
    const out = await driverLines("test_api.rho");
    assert.deepEqual(out.split("\n"), [
      "fresh failed=false checked=0 exit=0 report=[]",
      "ok-so-far failed=false checked=6",
      // The struct check: composite operands in their Show renderings.
      "show ok-so-far failed=false checked=7",
      // The failure messages, character for character.
      "show bad: want Point { x: 1, y: 2 }, got Point { x: 3, y: 4 }",
      "i32 bad: want 5, got 4",
      "i64 bad: want -9223372036854775808, got 1",
      "cond bad: want true, got false",
      "bool bad: want true, got false",
      "str bad: want ab, got cd",
      "bytes bad: want 0x0102, got 0x010203",
      "f64 bad: want 2.5, got 2.75",
      "inf split: want inf, got -inf",
      "bad exit=1 checked=9",
      // ulpDiff64: adjacent, decade, zeros, cross-sign subnormal, +-1,
      // +-max (saturated), cross-sign 1 vs min-subnormal, NaN, equal max.
      "some=1",
      "some=4503599627370496",
      "some=0",
      "some=2",
      "some=9214364837600034816",
      "some=9223372036854775807",
      "some=4607182418800017409",
      "none",
      "some=0",
      // approxF64: window, maxUlps=0, decade miss, absTol escape, no
      // escape, NaN absTol disables only the escape, inf pairs, NaN
      // refusal, the zeros.
      "true",
      "false",
      "false",
      "true",
      "false",
      "true",
      "false",
      "false",
      "false",
      "true",
      // approx's message law: ulp suffix when computable, none with NaN.
      "norm: want 1.0, got 1.0000001 (off by 450359963 ulp)",
      "nan msg: want 1.0, got nan",
      // eq[T], the generic == check: the builtin structural equality over
      // the primitives, tuples and arrays, a user Eq impl over the struct
      // and the enum. The checked count pins the receiver spelling's
      // in-place record (the method-form mutation law over the one suite
      // object); the failure lines carry both sides in their Show
      // renderings, and the f64 pair pins the plain IEEE == (the NaN pair
      // fails here — NaN equals nothing, so a NaN pin spells isTrue instead).
      "generic ok failed=false checked=11",
      "gen i32 bad: want 3, got 4",
      'gen tuple bad: want (1, "x"), got (1, "y")',
      "gen array bad: want [7], got [9]",
      "gen struct bad: want Point { x: 1, y: 2 }, got Point { x: 3, y: 4 }",
      "gen enum bad: want Circle(1.5), got Circle(2.5)",
      "gen enum unit bad: want Nil, got Circle(0.0)",
      "gen nan bad: want nan, got nan",
      "generic bad exit=1 checked=7",
      "final failed=true checked=11 exit=1",
      // The skip law: the named line records without a failure — the
      // counter stays, the exit stays 0, the report carries the reason;
      // the mixed suite reports failures first, skips after, exits 1.
      "skip-only failed=false checked=0 exit=0",
      "device pin: skipped (no such device)",
      "after-skip failed=false checked=1 exit=0",
      "broken: want 1, got 2",
      "device pin: skipped (no such device)",
      "mixed exit=1 checked=1",
      "",
    ]);
  });

  it("mirrors ulpDiff64 and approxF64 on a seeded grid of IEEE corners", async () => {
    const rnd = makeRandom(20261220);
    const vals = [0.0, -0.0, 5e-324, -5e-324, 1.0, -1.0, 2.0, 0.5,
      1.0000000000000002, 1.7976931348623157e308, -1.7976931348623157e308,
      2.2250738585072014e-308, -2.2250738585072014e-308, 1e300, -1e-300,
      Number.NaN, 1.0 / 0.0, -1.0 / 0.0];
    for (let i = 0; i < 130; i++) {
      // Random doubles from bit patterns (every IEEE corner reachable).
      const bits = (BigInt(Math.floor(rnd() * 2 ** 31) - 2 ** 30) << 32n)
        | BigInt(Math.floor(rnd() * 2 ** 32) >>> 0);
      F64VIEW.setBigUint64(0, BigInt.asUintN(64, bits), true);
      vals.push(F64VIEW.getFloat64(0, true));
      vals.push(-F64VIEW.getFloat64(0, true));
    }
    const pairs = [];
    for (let i = 0; i < 170; i++) {
      const a = vals[Math.floor(rnd() * vals.length)];
      const b = vals[Math.floor(rnd() * vals.length)];
      const maxUlps = [0n, 1n, 4n, 100n, 4503599627370496n, 9223372036854775807n][Math.floor(rnd() * 6)];
      const absTol = [0.0, 5e-324, 1e-12, 1.0, Number.NaN][Math.floor(rnd() * 5)];
      pairs.push([a, b, maxUlps, absTol]);
    }
    let src = 'import "std/test";\n\nfn ulpLine(a: f64, b: f64) -> string {\n  match test.ulpDiff64(a, b) {\n    Some(d) => "d=${d}",\n    None => "d=none",\n  }\n}\n\nfn boolLine(v: bool) -> string {\n  if v {\n    "true"\n  } else {\n    "false"\n  }\n}\n\nfn main() -> i32 {\n';
    const expected = [];
    // A rho float literal for any double the grid can hold, spelling the
    // IEEE specials the way rho spells them.
    const al = (x) => {
      if (x !== x) return "0.0 / 0.0";
      if (x === 1.0 / 0.0) return "1.0 / 0.0";
      if (x === -1.0 / 0.0) return "-1.0 / 0.0";
      if (Object.is(x, -0)) return "-0.0";
      return `${x}`;
    };
    for (const [a, b, maxUlps, absTol] of pairs) {
      const tolLit = Number.isNaN(absTol) ? "0.0 / 0.0" : al(absTol);
      src += `  println(ulpLine(${al(a)}, ${al(b)}));\n`;
      src += `  println(boolLine(test.approxF64(${al(a)}, ${al(b)}, ${maxUlps}i64, ${tolLit})));\n`;
      const d = jsUlpDiff(a, b);
      expected.push(d === null ? "d=none" : `d=${d}`);
      expected.push(jsApprox(a, b, maxUlps, absTol) ? "true" : "false");
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "test_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "two lines per pair");
    let bad = 0;
    for (let i = 0; i < expected.length; i++) {
      if (lines[i] !== expected[i]) {
        if (bad < 6) console.log(`  test grid: pair ${Math.floor(i / 2)} line ${i % 2} rho=${lines[i]} js=${expected[i]}`);
        bad++;
      }
    }
    assert.equal(bad, 0, `${bad} of ${lines.length} grid lines disagree with the JS mirrors`);
  });
});

// -------------------------------------------------------------- bench --
//
// std/bench: the unit's own API law. The spans are the host clock's (the
// leg binds the rho_clock group, the way the clock driver's leg does); the
// pinned line is the meter's verdict — the counts, the clamp, the
// min-of-N ordering, the ns-per-op arithmetic and the summary shape — and
// a failing check prints its report line ahead of the verdict.

gatedDescribe("std/bench", () => {
  it("driver: the meter's counts, the clamp, min-of-N ordering, the ns-per-op forms and the summary shape", async () => {
    const out = await driverLines("bench_api.rho", true); // the host clock binds (rho_clock)
    assert.deepEqual(out.split("\n"), ["failed=false checked=17 exit=0", ""]);
  });
});

// -------------------------------------------------------------- error --
//
// std/error: the unit's own API law — context on Err vs Ok, the chained
// wraps printing newest-message-first, the wrapped answer staying a
// Result, a second T/E pair instantiating the same wrap, the hand-built
// layer reading and rendering by the same "msg: inner" law.

gatedDescribe("std/error", () => {
  it("driver: context on Err vs Ok, the nested chains, the generic instantiations, the hand-built layer", async () => {
    const out = await driverLines("error_api.rho");
    assert.deepEqual(out.split("\n"), ["failed=false checked=9 exit=0", ""]);
  });
});

// ------------------------------------------------------------ omap --
//
// std/omap: the fixed driver pins the documented laws; the generated grid
// replays a seeded 2000-operation insert/remove/get sequence against a JS
// Map with sorted keys, BigInt-exact over i64, with full sorted-key
// snapshots every 250 operations and a complete pairs dump at the end.

gatedDescribe("std/omap", () => {
  it("covers the empty laws, both insert directions, the duplicate and storage laws, bounds and removals", async () => {
    const out = await driverLines("omap_api.rho");
    assert.deepEqual(out.split("\n"), [
      "empty len=0 get=None min=None max=None lb=0 ub=0 keys= values=",
      "asc keys=1,2,3 values=one,two,three min=Some(1=one) max=Some(3=three)",
      "desc keys=1,2,3 values=one,two,three", // every insert landed at the front
      "dup keys=1,2,3 values=one,TWO,three len=3 get=Some(TWO)", // replace keeps the position
      "snap old keys=1,2,3 old get=Some(TWO)", // the storage law: an in-place replace is visible through the old map value
      "get1=Some(one) get3=Some(three) get2=Some(TWO) get0=None get25=None get9=None",
      "bounds lb1=0 ub1=1 lb2=1 ub2=2 lb0=0 ub0=0 lb25=3 ub25=3 lb9=3 ub9=3",
      "rm keys=2,3/1,3/1,2", // head / middle / tail removals keep the rest sorted
      "rmAbs len=3/3 keys=1,2,3", // removing an absent key is the documented no-op
      "rmEmpty len=0",
      "single min=Some(42=a) max=Some(42=a)",
      "afterRm min=Some(1=one) max=Some(3=three)",
      "str Apple:0 apple:1 banana:2 pear:3", // string keys in code-point order (std/text compare)
      "i64 -9223372036854775808=20,-1=10,0=40,9223372036854775807=30 min=Some(-9223372036854775808=20)",
      // omapGetOr: the fallback read — hits answer the stored value (the
      // counting loop lands 7 three times, 2 and 5 once each), a miss and
      // an empty map answer the caller's fallback.
      "or7=3 or2=1 or5=1",
      "orMiss=-1 orEmpty=-1",
      // omapHas and omapAt: the presence test
      // without carrying the value out — hits and misses on the three-key
      // map and the empty map — and the slot read (slot 0 the least key,
      // slot len-1 the greatest; len, a negative slot and the empty map
      // answer None, never a trap).
      "has1=true has2=true has3=true has0=false has9=false hasEmpty=false",
      "at0=Some(1=one) at2=Some(3=three) at3=None atNeg=None atEmpty=None",
      // The unordered map's sorted reads: the builtin table iterates in
      // hash-table slot order, so the sorted twins answer the stated
      // order — the line carries the key snapshot's slot i beside the
      // pairs' slot i (key, its value), and an empty table answers empty
      // snapshots from both.
      "sorted 2=2:b,5=5:e,7=7:g len=3/3",
      "sortedEmpty 0/0",
      "",
    ]);
  });

  it("mirrors a seeded 2000-operation insert/remove/get grid against a JS Map with sorted keys", async () => {
    const rnd = makeRandom(20261225);
    const mirror = new Map();
    const expected = [];
    let src =
      'import "std/omap";\n\nfn less(a: i64, b: i64) -> bool {\n  a < b\n}\n\nfn showOpt(v: Option[i64]) -> string {\n  match v {\n    Some(x) => {\n      let out = "\${x}";\n      out\n    },\n    None => {\n      let out = "-";\n      out\n    },\n  }\n}\n\nfn showKeys(m: omap.Omap[i64, i64]) -> string {\n  let ks = m.keys();\n  let mut acc = "";\n  let mut i = 0;\n  while i < ks.len() {\n    if i > 0 {\n      acc += ",";\n    }\n    acc += "\${ks.get(i)}";\n    i += 1;\n  }\n  acc\n}\n\nfn showPairs(m: omap.Omap[i64, i64]) -> string {\n  let ps = m.pairs();\n  let mut acc = "";\n  let mut i = 0;\n  while i < ps.len() {\n    if i > 0 {\n      acc += ",";\n    }\n    acc += "\${ps.get(i).0}=\${ps.get(i).1}";\n    i += 1;\n  }\n  acc\n}\n\nfn main() -> i32 {\n  let mut m = omap.new[i64, i64](less);\n';
    const sortedKeys = () => [...mirror.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    let vcounter = 0;
    for (let op = 0; op < 2000; op++) {
      const key = BigInt(Math.floor(rnd() * 3000) - 1500);
      const roll = rnd();
      if (roll < 0.45) {
        // insert (upsert): the value is new on a fresh key, replaced on an
        // equivalent one — either way a get right after must see it.
        vcounter += 1;
        const value = BigInt(vcounter * 7 + 1);
        mirror.set(key, value);
        src += `  m = m.insert(${key}i64, ${value}i64);\n  println("s=\${showOpt(m.get(${key}i64))}");\n`;
        expected.push(`s=${mirror.get(key)}`);
      } else if (roll < 0.7) {
        // remove: a hit shortens the map by one; an absent key leaves the
        // length untouched (the no-op law — a get-after-remove would print
        // "-" for both cases, so the observable is the length).
        mirror.delete(key);
        src += `  m = m.remove(${key}i64);\n  println("r=\${m.len()}");\n`;
        expected.push(`r=${mirror.size}`);
      } else {
        const had = mirror.get(key);
        src += `  println("g=\${showOpt(m.get(${key}i64))}");\n`;
        expected.push(`g=${had === undefined ? "-" : had}`);
      }
      if (op % 250 === 249) {
        src += `  println("c=\${showKeys(m)}");\n`;
        expected.push(`c=${sortedKeys().join(",")}`);
      }
    }
    src += '  println("p=${showPairs(m)}");\n  0\n}\n';
    expected.push(`p=${sortedKeys().map((k) => `${k}=${mirror.get(k)}`).join(",")}`);
    const out = await runDriver(src, join(testsDir, "omap_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per op plus the checkpoints and pairs");
    let bad = 0;
    for (let i = 0; i < expected.length; i++) {
      if (lines[i] !== expected[i]) {
        if (bad < 5) console.log(`  omap grid: line ${i} rho=${lines[i].slice(0, 60)} js=${expected[i].slice(0, 60)}`);
        bad += 1;
      }
    }
    assert.equal(bad, 0, `${bad} of ${expected.length} omap grid lines disagree with the JS mirror`);
  });
});


// ---------------------------------------------------------- props runner --
//
// std/props: the inflate stored-compressor round trip and the time RFC
// 3339 round trip, run through the real checker over seeded draws, plus
// the shrink-to-minimal failure laws.

gatedDescribe("std/props", () => {
  it("proves the inflate round trip, shrinks failures to the minimum, and checks every generator", async () => {
    const out = await driverLines("props_inflate.rho");
    assert.deepEqual(out.split("\n"), [
      "raw pass=true n=200", // decompress(compress_stored(x)) == x, seeded
      "zlib pass=true n=200",
      "gzip pass=true n=200",
      "shrink pass=false min=4 first=252", // "len < 4" shrinks to a 4-byte buffer
      "intShrink pass=false min=-1", // "v >= 0" shrinks a negative to -1
      "bool pass=true n=100",
      "f64 pass=true n=200", // bounded, finite, no NaN
      "str pass=true n=200", // the UTF-16 round trip over seeded strings
      "arr pass=true n=150", // the array size-cap law
      "pair pass=true n=100",
      "char pass=true n=200", // every draw a constructible character (32..=255)
      "charShrink pass=false min=32", // ">= 'a'" shrinks a sub-'a' draw to ' '
      "",
    ]);
  });

  it("round trips RFC 3339 over seeded (seconds, millis) pairs and the civil conversions", async () => {
    const out = await driverLines("props_time.rho");
    assert.deepEqual(out.split("\n"), [
      "utc pass=true n=300",
      "offset pass=true n=300", // the +05:30 form round trips through its offset
      "civil pass=true n=300", // civil <-> days over the seeded range
      "dur pass=true n=300", // (a + b) - b == a under checked arithmetic
      "",
    ]);
  });

  it("shrinks failing string draws per genString's candidate rows: one scalar keeps itself, longer draws land on two scalars", async () => {
    const out = await driverLines("props_string.rho");
    assert.deepEqual(out.split("\n"), [
      // The candidate rows, called directly on the shrink function:
      // "a" (one scalar), "" (empty), then the first half ("a" for both
      // "abc" and "ab" — half of 3 and of 2 is 1).
      "abc n=3 0=len=1 97 1=len=0 2=len=1 97",
      "ab n=3 0=len=1 97 1=len=0 2=len=1 97",
      "a n=1 0=len=0", // a one-scalar string proposes only the empty string
      "empty n=0", // the empty string proposes nothing
      // The runner over "exactly one scalar fails": the empty candidate
      // passes, so the failing draw itself is the minimal case — kept
      // whole, one scalar, its own code (seed 43 draws ö, U+00F6).
      "one pass=false min=len=1 246 code=246",
      // The runner over "exactly two scalars fail": the halves shrink the
      // first longer failing draw until the half stops failing; "a" and ""
      // pass, so the minimal case carries two scalars (seed 43 draws "W.").
      "two pass=false min=len=2 87 46",
      // A second seed holds the same shape law over its own draw.
      "one-97 pass=false min=len=1 78",
      "",
    ]);
  });
});

// ----------------------------------------------------------------- DCE --
//
// The first suite's law, extended to every new unit: importing a module
// without calling anything must not move its code into the wasm (only the
// import machinery itself may cost a few bytes), and actually calling one
// function must pull the unit in.

gatedDescribe("std second batch: unused imports stay out of the binary", () => {
  // One row per unit: a type-correct i32 call that forces the unit into
  // the binary, the measured bound for importing without calling (the
  // residual cost is the import machinery plus any string literals the
  // emitter retains from dropped functions — the same baseline the
  // std/hash observation documents), and the minimum growth a real call
  // must produce.
  const CASES = [
    ["bytesio", "bytesio.remaining(Bytes.new(), 0)", 400, 1000],
    ["bits", "let mut w = bits.writerMSB();\n  w.put64(7, 3);\n  if w.tell() == 3 {\n    1\n  } else {\n    0\n  }", 400, 400],
    ["collections/deque", "deque.new[i32]().capacity()", 400, 1000],
    ["collections/pqueue", "if pqueue.new(fn(a: i32, b: i32) -> bool {\n  a < b\n}).isEmpty() {\n  1\n} else {\n  0\n}", 400, 1000],
    ["collections/bitset", "if bitset.new().isEmpty() {\n  1\n} else {\n  0\n}", 400, 1000],
    // The bound moved 400 -> 700 when fmt grew its text import edge (the
    // string spec cuts through text.substring now): an unused fmt import
    // drags text's retained message literals through the edge too
    // (measured 292 -> 608; 632 since decimalToF64 was published for
    // std/decimal — the machinery's doc run rides the export). No text
    // CODE is retained — calling pulls the unit in, and the unused text
    // row below stays at its own bound.
    ["fmt", "fmt.i32(7, fmt.spec()).len()", 700, 1000],
    ["base64", "base64.encodeStr(\"\").len()", 800, 1000],
    ["hex", "hex.encodeStr(\"\", false).len()", 600, 1000],
    ["random", "let p = random.xoshiro256new(7).nextIntIn(0,  100);\n  if p.1 >= 0 {\n    1\n  } else {\n    0\n  }", 400, 1000],
    ["bigint", "bigint.fromI64(5).len()", 400, 1000],
    // std/omap (the unit @rho-libs/collections gave std): measured 0
    // unused at the move — the sibling sort edge retains nothing, where
    // the old dependency-routed spelling paid the import machinery — and
    // the calling row still pulls the unit in (measured ~4000).
    ["omap", "let mut m = omap.new[i32, string](fn(a: i32, b: i32) -> bool {\n  a < b\n});\n  m.len()", 400, 1000],
    ["text", "text.compare(\"a\", \"b\")", 400, 1000],
    // The bound moved 2000 -> 2400 when inflate grew its bytesio import
    // edge (extendFrom): an unused inflate import now drags bytesio's
    // retained BioErr message literals through the edge too (measured
    // 1852 -> 1996). No bytesio CODE is retained — calling pulls the unit
    // in, and the unused bytesio row below stays at its own bound.
    ["binary/inflate", "match inflate.inflateRaw(Bytes.new()) {\n    Ok(b) => b.len(),\n    Err(_) => 0,\n  }", 2400, 3000],
    // The case unit is opt-in by design: its mapping targets ride in
    // string literals the emitter retains module-wide, so an unused case
    // import pays for the tables while text — which would otherwise drag
    // them for every importer — stays at its own bound above. The bound
    // moved 2200 -> 6000 when the aggregate-constants landing (1e728a9e)
    // turned the per-call table rebuilders into static pool objects: an
    // unused import edge now retains the tables as pool data, not the
    // rebuilding code (measured 1988 -> 5207).
    ["case", "case.upper(\"a\").charsCount()", 6000, 3000],
    // crypto's tables are all COMPUTED (the crc-table trade), so an
    // unused import pays only the import machinery (measured 344); the
    // K tables, both compressors and the UTF-8 encoder ride the call.
    ["crypto/crypto", "if crypto.ctEqual(Bytes.new(), Bytes.new()) {\n    1\n  } else {\n    0\n  }", 400, 1000],
    // securerandom is the tree-shaking showcase: an unused import adds
    // literally nothing (measured 0 — the extern, its wrapper and the
    // clamp all drop), and even the calling row's draw is the clamp arm
    // (n = 0), which never names the import in a live program path.
    ["securerandom", "securerandom.secureBytes(0).len()", 100, 1000],
    // decimal's unused edge carries nothing retained (measured 0: the
    // tree-shake keeps an unmentioned decimal import free of fmt's
    // literals). A calling program pulls the digit-array engine and the
    // decimal spellings (measured 12549 for this row's one
    // toDecimalString call).
    ["decimal/decimal", "decimal.fromI64(1).toDecimalString().len()", 1200, 10000],
  ];
  const helloOnly = compileProject("fn main() -> i32 {\n  0\n}\n", {
    path: join(root, "tools", "main.rho"),
    resolve: () => null,
  });
  assert.equal(helloOnly.result.ok, true);
  const base = helloOnly.result.wasm.length;
  // Resolve every import candidate relative to the importing file (the
  // loader's own law): the root's "std/<name>" probes and a unit's sibling
  // imports both land on the real files, and a shape that answers nothing
  // is a null, not an error.
  const readStd = diskResolver();

  for (const [name, call, maxUnused, minUsed] of CASES) {
    it(`${name}: import-without-call adds nothing, calling pulls it in`, () => {
      const imp = name.includes("/") ? name : `std/${name}`;
      const unused = compileProject(`import "${imp}";\n\nfn main() -> i32 {\n  0\n}\n`, {
        path: join(root, "tools", "main.rho"),
        scopes: [{ dir: join(root, "tools"), dependencies: repoDependencyTable() }],
        resolve: readStd,
      });
      assert.equal(unused.result.ok, true, "unused-import program compiles");
      const unusedDelta = unused.result.wasm.length - base;
      assert.ok(
        unusedDelta < maxUnused,
        `${name}: unused import grew wasm by ${unusedDelta} (documented bound ${maxUnused})`,
      );
      const used = compileProject(`import "${name.includes("/") ? name : `std/${name}`}";\n\nfn main() -> i32 {\n  ${call}\n}\n`, {
        path: join(root, "tools", "main.rho"),
        scopes: [{ dir: join(root, "tools"), dependencies: repoDependencyTable() }],
        resolve: readStd,
      });
      assert.equal(used.result.ok, true, "calling program compiles");
      const usedDelta = used.result.wasm.length - base;
      assert.ok(
        usedDelta > minUsed,
        `${name}: calling grew wasm by only ${usedDelta} (expected > ${minUsed})`,
      );
      console.log(`  dce ${name}: unused +${unusedDelta}B (bound ${maxUnused}), calling +${usedDelta}B`);
    });
  }
});

  it("driver: the json unit's own API law — exact numbers, positioned errors, depth unbounded by the call stack", async () => {
    const out = await driverLines("json_api.rho");
    assert.deepEqual(out.split("\n"), [
      "v1=[null,true,false,1,-2,0.5,\"s\"]",
      "v2={\"a\":[true,null],\"b\":1,\"c\":{\"m\":2,\"z\":1}}",
      "v3={\"a\":3,\"b\":2}",
      "v4={\"a\":[1,2],\"b\":{\"c\":null}}",
      "v5=[]",
      "v6={}",
      "v7=\"q\\\"b\\\\c\\n\\t\\r\\b\\fA\\xc3\\xa9\\xf0\\x9f\\x98\\x80\"",
      "v8=ERR unescaped control character in string@2",
      "v9=ERR high surrogate not followed by low surrogate@1",
      "v10=ERR high surrogate not followed by low surrogate@7",
      "v11=ERR lone low surrogate escape@1",
      "v12=ERR invalid escape sequence@1",
      "v13=ERR unterminated string@5",
      // The bad-\u-escape branch (2026 coverage audit): a \u opener whose
      // four hex digits are cut short by a non-hex byte or by the end of
      // the input, positioned at the first digit slot.
      "v14=ERR bad \\u escape@3",
      "v15=ERR bad \\u escape@3",
      "v16=ERR bad \\u escape@3",
      // \u0000 rides through the surrogate law's lowest arm: decoded to the
      // NUL byte, re-escaped on output as \u0000. The surrogate pairs at
      // the astral boundaries — U+10000, U+10FFFF — cross as one scalar
      // (four UTF-8 bytes) each.
      "v17=\"\\u0000\"",
      "v18=\"\\xf0\\x90\\x80\\x80\"",
      "v19=\"\\xf4\\x8f\\xbf\\xbf\"",
      "n1=0",
      "n2=-0",
      "n3=0.5",
      "n4=0.1",
      "n5=0.00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001",
      "n6=0.000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000005",
      "n7=100000000000000001097906362944045541740492309677311846336810682903157585404911491537163328978494688899061249669721172515611590283743140088328307009198146046031271664502933027185697489699588559043338384466165001178426897626212945177628091195786707458122783970171784415105291802893207873272974885715430223118336",
      "n8=1e999",
      "n9=-1e999",
      "n10=9007199254740992",
      "n11=9007199254740993",
      "n12=9223372036854775807",
      "n13=-9223372036854775808",
      "n14=9223372036854775808",
      "n15=-9223372036854775808",
      "n16=123456789012345677877719597056",
      "n17=ERR leading zero in number@1",
      "n18=ERR expected a digit after '.'@2",
      "n19=ERR expected a digit in exponent@2",
      "n20=ERR expected a digit in number@1",
      "n21=ERR unexpected character@0",
      "n22=ERR expected a digit in exponent@3",
      // f64 boundary spellings: the largest finite double and the smallest
      // normal double in their exact minimal decimals, and the
      // integral-float spellings the minimal printer answers.
      "n23=179769313486231570814527423731704356798070567525844996598917476803157260780028538760589558632766878171540458953514382464234321326889464182768467546703537516986049910576551282076245490090389328944075868508455133942304583236903222948165808559332123348274797826204144723168738177180919299881250404026184124858368",
      "n24=0.000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000022250738585072014",
      "n25=0",
      "n26=10",
      "e1=ERR unterminated array@4",
      "e2=ERR trailing characters after value@5",
      "e3=ERR invalid literal@0",
      "e4=ERR invalid literal@0",
      "e5=ERR invalid literal@0",
      "e6=ERR expected ':' after object key@5",
      "e7=ERR expected ',' or ']' in array@3",
      "e8=ERR unterminated array@2",
      "e9=ERR unterminated object@6",
      "e10=ERR unexpected character@1",
      "e11=ERR expected object key string@1",
      "e12=ERR unexpected end of input@0",
      "e13=ERR unexpected end of input@2",
      // The object's comma arm (the negative-path audit): a completed
      // member value followed by neither ',' nor '}' — the twin of e7's
      // array arm, positioned at the offending token.
      "e14=ERR expected ',' or '}' in object@7",
      "q1=true",
      "q2=false",
      "q3=false",
      "q4=true",
      "q5=true",
      "d1=5",
      "d2=6",
      "d3=1",
      "a1=6",
      "a2=3",
      "a3=20",
      "a4=none",
      "a5=none",
      "a6=a",
      "a7=none",
      "a8=2.5",
      "a9=t isNull=false",
      "a10=none at-1=none",
      "a11=none",
      "a12=0 depth=3",
      // string-key spellings: get / asText / member — the .intoBytes()
      // tax carried at the boundary, the UTF-8 decode folded into one
      // Option, the builder twin; hand-built members stay in key order
      // because serialize does not sort.
      "g1=pièce",
      "g2=none",
      "g3=some",
      "g4=none",
      "g5=none",
      "g6={\"a\":\"w\",\"z\":1}",
      "g7=1",
      "s1=null",
      "s2=false",
      "s3=-9223372036854775808",
      "s4=-0",
      "s5=-1",
      "s6=0",
      "deep1=10001",
      "deep2=true",
      "deep3=true",
      // getOr / atOr: the fallback reads — hits answer like get/at, misses
      // answer the caller's value (the Null stand-in keeps the shape
      // questions total; a usable-Str fallback reads through asText; the
      // wrong-shape reads stay total over non-objects and non-arrays).
      "go1=3",
      "go2=-1",
      "go3=dflt",
      "go4=attic",
      "go5=-1",
      "ao1=22",
      "ao2=-1",
      "ao3=-1",
      "ao4=21.5",
      "ao5=-1",
      // The member-sort laws: a 30-member object rides the
      // sort's large-list branch, and reverse-ordered, duplicate-laden and
      // already-sorted inputs must all answer the same canonical array —
      // keys ascending, equal keys collapsed to the first position with
      // the last value.
      "ms1={\"k0\":319,\"k1\":308,\"k10\":209,\"k11\":198,\"k12\":187,\"k13\":176,\"k14\":165,\"k15\":154,\"k16\":143,\"k17\":132,\"k18\":121,\"k19\":110,\"k2\":297,\"k20\":99,\"k21\":88,\"k22\":77,\"k23\":66,\"k24\":55,\"k25\":44,\"k26\":33,\"k27\":22,\"k28\":11,\"k29\":0,\"k3\":286,\"k4\":275,\"k5\":264,\"k6\":253,\"k7\":242,\"k8\":231,\"k9\":220}",
      "ms2={\"k0\":29,\"k1\":28,\"k10\":19,\"k11\":18,\"k12\":17,\"k13\":16,\"k14\":15,\"k15\":14,\"k16\":13,\"k17\":12,\"k18\":11,\"k19\":10,\"k2\":27,\"k20\":9,\"k21\":8,\"k22\":7,\"k23\":6,\"k24\":5,\"k25\":4,\"k26\":3,\"k27\":2,\"k28\":1,\"k29\":0,\"k3\":26,\"k4\":25,\"k5\":24,\"k6\":23,\"k7\":22,\"k8\":21,\"k9\":20}",
      "ms3={\"k0\":0,\"k1\":11,\"k10\":110,\"k11\":121,\"k12\":132,\"k13\":143,\"k14\":154,\"k15\":165,\"k16\":176,\"k17\":187,\"k18\":198,\"k19\":209,\"k2\":22,\"k20\":220,\"k21\":231,\"k22\":242,\"k23\":253,\"k24\":264,\"k25\":275,\"k26\":286,\"k27\":297,\"k28\":308,\"k29\":319,\"k3\":33,\"k4\":44,\"k5\":55,\"k6\":66,\"k7\":77,\"k8\":88,\"k9\":99}",
      "ms4={\"solo\":7}",
      "ms5={\"a\":3}",
      "ms6=319 154 0 30",
      // Raw UTF-8 pass-through (the scan's law: bytes >= 0x20 ride the
      // document unvalidated, DEL 0x7F included), the \u00xx re-escape
      // spellings with their lower-case hex, and \/ decoding to a raw
      // slash the serializer emits unescaped.
      "u1=\"\\xc3\\xa9\\xf0\\x9f\\x98\\x80\"",
      "u2=\"\\x7f\"",
      "u3=\"\\u0001\\u000b\\u001f\"",
      "u4=\"/\"",
      // Number grammar edges: the exponent's uppercase E and explicit
      // plus, the rejected '+' starts, the whole non-JSON literal words,
      // the float spelling of negative zero, and the exponent clamp.
      "n27=100",
      "n28=0.0025",
      "n29=100",
      "n30=ERR unexpected character@0", // "+1": '+' starts no value
      "n31=ERR expected a digit after '.'@2",
      "n32=ERR unexpected character@5", // {"a":+1}
      "n33=ERR unexpected character@0", // NaN is not a JSON literal
      "n34=ERR unexpected character@0", // Infinity is not a JSON literal
      "n35=-0",
      "n36=1e999",
      "n37=0",
      "n38=0", // the plain zero-fraction spelling
      // Equality edges: signed zeros compare equal across the numeric
      // pair, exact i64 magnitudes past 2^53 stay distinct.
      "q6=true",
      "q7=true",
      "q8=false",
      // Keys sort by BYTES: 'Z' (0x5A) before 'a' (0x61) before é.
      "ks1={\"Z\":2,\"a\":3,\"\\xc3\\xa9\":1}",
      // Objects nest deep without the call stack too: parse, depth and
      // serialize all walk explicit stacks, and serialize∘parse is the
      // fixed point at 10,000 object levels.
      "deepObj1=10001",
      "deepObj2=true",
      // The builder: obj sorts into a new array, obj never merges (the
      // duplicate rides its array order), serializeText answers the
      // canonical text, and a hand-built Str with non-UTF-8 bytes keeps
      // its bytes through serialize while asText answers None (the
      // empty serializeText answer is that decode guard).
      "b1={\"a\":\"w\",\"m\":2.5,\"z\":1}",
      "b2={\"k\":1,\"k\":2}",
      "b3=none",
      "b4=",
      "b5=\"\\xff\\xfe\"",
      // Constructed non-finite floats take the serialization law's
      // non-finite arm: ±1e999, NaN riding the positive spelling (it is
      // unordered, so the sign test never fires). The old writer silently
      // emitted 0 for the NaN case.
      "b6=1e999",
      "b7=1e999",
      "b8=-1e999",
      // parseAs: parse and the synthesized decode in one call; a decode
      // miss names the member and answers pos -1 (no document offsets).
      "pa1=34",
      "pa2=field 'y': missing@-1",
      // Container tails: a comma with no value behind it, in both shapes.
      "e15=ERR unexpected character@5",
      "e16=ERR unexpected character@3",
      // Hostile: ten thousand opens that never close refuse positioned at
      // the input's end — the value slot's EOF arm for the bare spellings
      // (arrays at 10000, objects at 50000) and the close arm's
      // unterminated-array answer once a value rides the whole stack. The
      // explicit frames carry the depth; the error, never a stack crash.
      "du1=ERR unexpected end of input@10000",
      "du2=ERR unterminated array@10001",
      "du3=ERR unexpected end of input@50000",
      // Hostile: duplicate keys at scale — 4000 members over 2000 keys in
      // reverse order sort and dedup to the first position with the last
      // value, exactly the small objects' law.
      "du4=mc=2000 k0=101999 k1999=100000",
      "",
    ]);
  });

  it("driver: json's edge faces — the whitespace law's other three bytes, the BOM's four positions, the truncation arms between the cut rows", async () => {
    const out = await driverLines("json_edge.rho");
    assert.deepEqual(out.split("\n"), [
      // The whitespace law: tab, LF, CR and the CRLF pair between every
      // token class answer exactly the space spelling's parse (v4).
      "w1={\"a\":[1,2]}",
      "w2={\"a\":[1,2]}",
      "w3={\"a\":[1,2]}",
      "w4={\"a\":1}",
      // All four kinds interleaved in one document, and a scalar trailed
      // by every kind.
      "w5=[true,false]",
      "w6=7",
      // The whitespace-only document refuses where the space spelling
      // refuses: the empty input's law, positioned at the end.
      "w7=ERR unexpected end of input@4",
      // Whitespace inside the empty containers.
      "w8=[] w9={}",
      // The BOM's four faces: at the head it is the value slot's
      // unexpected character; after a complete value it is trailing
      // garbage; between tokens the grammar slot's own refusal; inside a
      // string it is data (the three UTF-8 bytes round-trip).
      "b1=ERR unexpected character@0",
      "b2=ERR trailing characters after value@1",
      "b3=ERR unexpected character@3",
      "b4=\"a\\xef\\xbb\\xbfb\"",
      // The truncation arms: the bare `{` (key slot EOF), the key's
      // opening quote (unterminated string in the key slot), the complete
      // key (the colon arm), the complete colon (the value slot's EOF arm
      // at depth 1 — du3's arm at full depth), the comma then EOF (the
      // next-key slot), and the array's comma then EOF (the value slot
      // behind a comma, e16's trailing-comma twin without the closer).
      "t1=ERR expected object key string@1",
      "t2=ERR unterminated string@2",
      "t3=ERR expected ':' after object key@4",
      "t4=ERR unexpected end of input@5",
      "t5=ERR expected object key string@7",
      "t6=ERR unexpected end of input@3",
      "",
    ]);
  });

  // ------------------------------------------------------------ base64 + hex --
  //
  // The two strict text codecs: RFC 4648 vectors and padding shapes,
  // every rejection at its documented position (length before characters,
  // strict alphabet, strict padding shape, canonical-form trailing
  // bits), decodeToStr's ASCII ceiling, hex's case law and word
  // spellings, and the round trips over edge corpora up to all 256 byte
  // values.

  it("driver: base64's RFC 4648 law — vectors, padding, canonical bits, positioned rejections, ASCII ceiling, round trips", async () => {
    const out = await driverLines("base64_hex_api.rho");
    assert.deepEqual(out.split("\n"), [
      // The RFC 4648 section 10 vectors, one per padding shape.
      "v0=[]",
      "v1=Zg==",
      "v2=Zm8=",
      "v3=Zm9v",
      "v4=Zm9vYg==",
      "v5=Zm9vYmE=",
      "v6=Zm9vYmFy",
      "v7=SGVsbG8sIHJobyE=",
      // Boundary bytes: all-zero, all-ones, the '+'/'/' spellings.
      "v8=AA==",
      "v9=/w==",
      "v10=AP8=",
      "v11=+++/",
      "v12=AAAA",
      // The vectors ride back; the empty input round trips both ways.
      "d1=ok(1)f",
      "d2=ok(6)foobar",
      "d3=ok(0)",
      "d4=ok(1)\\xff",
      "d5=ok(3)\\xfb\\xef\\xbf",
      // Length first ("Zm9" at the count, a 7- and a 13-character input
      // at theirs — even a stray space fails the length law before any
      // character is looked at), then '=' off the final one-or-two
      // positions of the final group (at the '=' itself, at the data
      // character that follows padding, at a pad run that cannot make a
      // group, at a leading '=', at padding carried into an earlier
      // group), then the URL-safe alphabet and whitespace, then the
      // canonical-form law: the unused bits of the final group's last
      // data character must be zero, named at that character.
      "x1=err invalid base64 length@3",
      "x2=err invalid base64 length@7",
      "x3=err invalid character@1",
      "x4=err invalid character@3",
      "x5=err invalid character@1",
      "x6=err invalid character@0",
      "x7=err invalid character@2",
      "x8=err non-canonical trailing bits@1",
      "x9=err non-canonical trailing bits@2",
      "x10=err invalid character@3",
      "x11=err invalid character@3",
      "x12=err invalid base64 length@5",
      "x13=err invalid base64 length@13",
      // decodeToStr: text rides through, a byte >= 0x80 refuses at its
      // own index, the empty input answers the empty text.
      "t1=ok[foobar]",
      "t2=err non-ascii content@0",
      "t3=err non-ascii content@1",
      "t4=ok[]",
      // Round trips: the edge corpus (NUL, controls, DEL, high bytes,
      // the '+'/'/' producers, all-ones) and all 256 byte values through
      // both codecs, both hex cases.
      "rt1=ok true",
      "rt2=ok true",
      "rt3=ok true",
      "rt4=ok true",
      // Hex: case is the encoder's choice, the decoder reads either
      // mixed freely; the string flavor hexes the UTF-8 bytes.
      "h1=[]",
      "h2=00ff",
      "h3=00FF",
      "h4=0ff0",
      "h5=72686f",
      "h6=c3a9",
      "h7=ok(2)fo",
      "h8=ok(1)\\xff",
      "h9=ok(3)\\x00\\xff\\x10",
      "h10=ok(3)\\xab\\xcd\\xef",
      // Strict: odd length at the count where the missing digit would
      // sit (before any character is looked at), a non-hex digit at its
      // index, no prefixes, no whitespace.
      "hx1=err odd length@3",
      "hx2=err invalid hex digit@1",
      "hx3=err invalid hex digit@0",
      "hx4=err odd length@3",
      "hx5=err invalid hex digit@1",
      "hx6=err odd length@3",
      "rt5=ok true",
      "rt6=ok(4)\\xff\\x0a\\x10\\xff",
      // The word spellings: the unsigned pattern (a negative i32/i64 is
      // its two's-complement bits), digits a floor never a cap (the
      // pattern's own width when wider; zero or negative never pads),
      // the answer never empty (zero is "0" or its pad).
      "w1=00000000",
      "w2=0",
      "w3=DE00",
      "w4=02",
      "w5=1f600",
      "w6=ffffffff",
      "w7=ffffffff",
      "w8=12345678",
      "w9=f000000",
      "w10=10",
      "w11=10",
      "w12=ffffffffffffffff",
      "w13=ffffffffffffffff",
      "w14=0000000000000000",
      "w15=1234",
      "w16=8000000000000000",
      "w17=7FFFFFFFFFFFFFFF",
      // The digit tables at every documented boundary: the characters
      // either side of each accepted range answer -1.
      "g1=-1 0 9 -1 -1 10 15 -1 -1 10 15 -1 -1",
      "g2=0 9 a f A F",
      "g3=g G / /",
      "",
    ]);
  });

  it("driver: the csv unit's own API law — every strict error shape, round trips, wired writer", async () => {
    const out = await driverLines("csv_api.rho");
    assert.deepEqual(out.split("\n"), [
      "p1=ok",
      "p2=ok",
      "p3=ok",
      "p4=ok",
      "p5=ok",
      "p6=ok",
      "p7=ok",
      "p8=ok",
      "p9=ok",
      "p10=err 1:3: unexpected '\"' in unquoted field",
      "p11=ok",
      "p12=ok",
      "x1=err 2:1: row 2 has 1 fields, header has 2",
      "x2=err 2:1: row 2 has 3 fields, header has 2",
      "x3=err 2:1: unterminated quoted field",
      "x4=err 2:4: unexpected text after closing quote",
      "x5=err 2:2: unexpected '\"' in unquoted field",
      "x6=err 2:3: unexpected text after closing quote",
      "c1=3",
      "c2=3 f1=3 f2=3",
      "c3=id",
      "c4=has, comma",
      "c5=q\"x\\ny",
      "c6=",
      "c7= f9=0",
      "j1={\"header\":[],\"rows\":[]}\\n",
      "j2={\"header\":[\"a\",\"b\"],\"rows\":[[\"1\",\"2\"]]}\\n",
      "j3={\"header\":[\"a\",\"x\\ny\",\"q\\\"z\"],\"rows\":[[\"\",\"\",\"s t\"]]}\\n",
      "j4={\"header\":[\"\\xc3\\xa9\"],\"rows\":[[\"\\xc3\\xa9,x\"]]}\\n",
      "w1=",
      "w2=plain,has space,\"q\"\"x\",\"c,m\"\\nmulti,\"a\\nb\",z,1\\n",
      "w3=true",
      "w4=true",
      // The writers' allocation shape (std/memory counters, the regex
      // driver's scratch-reuse pin's law): one counted object per write,
      // flat in the document — the presized output Bytes itself; the
      // hint's arithmetic allocates nothing. The byte lens ride the same
      // rows so the presize targets stay pinned against the outputs.
      "alloc csvWrite=1 len=30",
      "alloc csvWriteBig=1 len=3200",
      "alloc csvWrite20=20 sum=64000",
      "alloc jsonWrite=1 len=68",
      "alloc jsonWrite20=20 sum=96400",
      // Hostile: an unterminated quoted field spanning five thousand
      // embedded newlines refuses at its opening quote (line 2, col 3) —
      // the whole field is walked, the error names where the quote opened,
      // never the input's end; a ragged record after ten thousand
      // conforming rows names its own row 10002.
      "hs1=err 2:3: unterminated quoted field",
      "hs2=err 10002:1: row 10002 has 3 fields, header has 2",
      "",
    ]);
  });

  it("driver: the ini unit's own API law — the value forms, the section laws, the byte accessors at their bounds, both writers", async () => {
    const out = await driverLines("ini_api.rho");
    assert.deepEqual(out.split("\n"), [
      // parse: the plain form, keys before any header under "" (always
      // first), the quoted form's five escapes, the unknown escape's
      // literal backslash (the \t unescapes — the pin shows both), the
      // single-quoted raw form, the trimmed padding with the empty
      // value, the reopened section at its first position, the last-wins
      // duplicate key, the whole-line comments, the mid-value `;`/`#`
      // data, the BOM skip, and the missing trailing newline.
      "p1=ok",
      "j1={\"s\":{\"k\":\"v\"}}\\n",
      "p2=ok",
      "j2={\"\":{\"k\":\"v\"},\"s\":{\"x\":\"1\"}}\\n",
      "p3=ok",
      "j3={\"\":{\"k\":\"a\\nb\\tc\\rd\\\"e\\\\f\"}}\\n",
      "p4=ok",
      "j4={\"\":{\"k\":\"C:\\temp\\\\x\"}}\\n",
      "p5=ok",
      "j5={\"\":{\"k\":\"a\\\\nb\"}}\\n",
      "p6=ok",
      "j6={\"\":{\"k\":\"v\",\"e\":\"\"}}\\n",
      "p7=ok",
      "j7={\"s\":{\"a\":\"1\",\"b\":\"2\"},\"t\":{\"x\":\"1\"}}\\n",
      "p8=ok",
      "j8={\"s\":{\"k\":\"2\"}}\\n",
      "p9=ok",
      "j9={\"s\":{\"k\":\"v\"}}\\n",
      "p10=ok",
      "j10={\"\":{\"k\":\"a;b#c\"}}\\n",
      "p11=ok",
      "p12=ok",
      // The refusal ladder (2026 audit): one row per message the scanner
      // raises — header, key and value laws alike — each with its
      // 1-based line:col.
      "n1=err 1:3: section header must end with ']'",
      "n2=err 1:2: empty section name",
      "n3=err 1:5: unexpected text after section header",
      "n4=err 1:2: expected '='",
      "n5=err 1:1: empty key",
      "n6=err 1:3: unterminated quoted value",
      "n7=err 1:3: unterminated quoted value",
      "n8=err 1:7: unexpected text after value",
      "n9=err 1:7: unexpected text after value",
      // access: keyBytes raw, valueBytes unescaped, the empty value, and
      // every out-of-range section or item (past either bound, either
      // negative) reading empty — never a trap.
      "c1=x=one\\ntwo",
      "c2=y=r\\n",
      "c3=z=",
      "c4=///",
      "c5=///",
      // writeIni: the empty document writes zero bytes, the normalized
      // blank-free lines, the quoting law (a `;`-leading value quotes),
      // the escape re-quoting, UTF-8 passing through raw, and the
      // round-trip fixed point (the reparse's writeJson identical, the
      // second write byte-identical).
      "w1=",
      "w2=[a]\\nx = 1\\n[b]\\ny = 2\\n",
      "w3=k = \";x\"\\n",
      "w4=k = \"a\\nb\"\\n",
      "w5=k = \\xc3\\xa9\\n",
      "w6=true",
      "w7=true",
      // Hostile: an unterminated "..." value on a one-hundred-thousand-byte
      // line refuses at its opening quote (line 1, col 3) — the whole line
      // is walked, the error names where the quote opened.
      "h1=err 1:3: unterminated quoted value",
      "",
    ]);
  });

// ------------------------------------------------- std/lru + std/log + std/xml --

gatedDescribe("std/lru", () => {
  it("covers the LRU and LFU law tables with exact outputs", async () => {
    const out = await driverLines("lru_api.rho");
    assert.deepEqual(out.split("\n").slice(0, 12), [
      // law1: the get re-stamps "a", so the third put evicts "b" (the
      // oldest USE, not the oldest insert).
      "law1=true false true",
      // law2: pairs is eviction order, victim first, and the re-stamp
      // moves "a" behind the puts that follow it (stamps b@2 c@3 a@4 d@5).
      "law2=b=2 c=3 a=1 d=4 ",
      // law3: the LFU victim reads hits first — "y" sits at one use while
      // "x" was re-used, so the third put evicts "y".
      "law3=true false true",
      // law4: equal hit counts break toward the older stamp ("p").
      "law4=false true true",
      // law5: a replace keeps the entry — len stays 1, the peek (which
      // records no use) sees the new value.
      "law5=1 new",
      // law6: a replace counts as a use under LFU ("m" reaches hits 3),
      // so "n" is the next victim.
      "law6=n",
      // law7: remove answers whether an entry was dropped; the second is
      // the documented no-op.
      "law7=true false 0",
      // law8: clear empties in place, capacity and policy survive.
      "law8=0 true 5 false",
      // law9: the degenerate cap — cap 0 and a negative cap hold nothing
      // and answer None everywhere (no trap, no spin).
      "law9=0 true 0 true",
      // law10: peek and has record no use — "a" keeps the oldest stamp
      // and evicts first.
      "law10=false true true",
      // law11: the empty cache answers its empties.
      "law11=0 true true 0",
      // law12: three puts into a cap-2 cache end at two entries, both
      // policies.
      "law12=2 2",
    ]);
    assert.equal(out.split("\n")[12], "");
  });
});

gatedDescribe("std/log", () => {
  it("covers the level, gate and sink law tables with exact outputs", async () => {
    const out = await driverLines("log_api.rho");
    assert.deepEqual(out.split("\n").slice(0, 14), [
      // law1: the default gate is Info — the collector saw the info, warn
      // and error lines (rank:msg), the trace and debug stopped.
      "law1=2:i;3:w;4:e;",
      "law1c=3 2",
      // law2: the rank and name tables.
      "law2=0 1 2 3 4",
      "law2n=trace info error",
      // law3: levelOf clamps into the five levels; == reads the enum.
      "law3=true true true true",
      // law4: levelParse reads any ASCII casing; unknown word, rank
      // number and empty string answer None.
      "law4=warn",
      "law4=info",
      "law4x=true true true",
      // law5: setGate raises the gate; gate() reads the level back.
      "law5=1 1 error",
      // law6: atLevel is the caller's own gate.
      "law6=true false",
      // law7: a sink swap replaces the destination.
      "law7=aone;btwo;",
      // law8: clearCounts resets the window only.
      "law8=0 0",
      // law9: the default sink is the no-op — the error line went nowhere
      // and `calls` still counted it.
      "law9=1 0",
      // law10: a copied logger is another view of the SAME gate and sink.
      "law10=1 1",
    ]);
    assert.equal(out.split("\n")[14], "");
  });

  it("serves the host sink through the rho_log extern: lines arrive at the host, gated writes never do", async () => {
    const lines = [];
    const src = `import "std/log";

fn main() -> i32 {
  let mut lg = log.newHostLogger();
  lg.debug("quiet");
  lg.warn("warm");
  lg.error("boom");
  lg.setGate(log.Level.Error);
  lg.warn("stopped");
  println("calls=\${lg.calls()} gated=\${lg.gated()}");
  0
}
`;
    const project = compileProject(src, {
      path: join(testsDir, "log_host_gen.rho"),
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    assert.equal(project.result.ok, true, "compile failed");
    assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
    // The import section names exactly the pair, under the qualified field
    // spelling an extern declared in an imported file carries.
    const mod = await WebAssembly.compile(project.result.wasm);
    const pairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function")
      .map((imp) => `${imp.module}.${imp.name}`)
      .filter((name) => !name.startsWith("wasi_snapshot_preview1."));
    assert.deepEqual(pairs, ["rho_log.log.logWriteHost"]);
    const out = { text: "" };
    const instance = await instantiateRho(
      project.result.wasm.slice(),
      (chunk, fd) => {
        if (fd === 1) out.text += chunk;
      },
      undefined,
      {
        typedImports: {
          rho_log: {
            "log.logWriteHost": (level, msg) => {
              lines.push(`${level}:${msg}`);
            },
          },
        },
      },
    );
    const ret = instance.exports.main();
    assert.equal(ret, 0, "main() must answer 0");
    assert.equal(instance.exports.__rho_live_objects(), 0, "the host-sink walk must end leak-free");
    // The debug write gated (default gate Info); warn and error reached
    // the host with the level's rank; the raised gate stopped the last
    // warn. The counters say the same from the rho side.
    assert.deepEqual(lines, ["3:warm", "4:boom"]);
    assert.equal(out.text, "calls=2 gated=2\n");
  });

  it("a program whose loggers all carry rho sinks carries no rho_log import at all", async () => {
    // The dead-extern law (the module header's reach law): the extern is
    // named only inside newHostLogger's closure, so the driver — every
    // sink a rho closure — instantiates from the empty import object.
    const project = compileProject(readFileSync(join(testsDir, "log_api.rho"), "utf8"), {
      path: join(testsDir, "log_api.rho"),
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    assert.equal(project.result.ok, true);
    const mod = await WebAssembly.compile(project.result.wasm);
    const pairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function")
      .map((imp) => `${imp.module}.${imp.name}`)
      .filter((name) => !name.startsWith("wasi_snapshot_preview1."));
    assert.deepEqual(pairs, [], "the rho-sink driver must carry no rho_log import");
  });
});

gatedDescribe("std/xml", () => {
  // The recovery oracle: an independent JS reimplementation of the
  // tokenizer's RECOVERY rules only — which inputs recover where. The
  // sweep legs pin the unit's counts against this oracle; the happy path
  // pins the exact token lines the constructs predict.
  function xmlRecoveryPositions(src) {
    const cs = [...src];
    const n = cs.length;
    const recs = [];
    let pos = 0;
    const isWs = (c) => c === " " || c === "\t" || c === "\r" || c === "\n";
    const isNameStart = (c) => /[A-Za-z_:]/.test(c);
    const isNameChar = (c) => /[A-Za-z0-9_.:-]/.test(c);
    const isHex = (c) => /[0-9a-fA-F]/.test(c);
    const nameRun = () => {
      const start = pos;
      if (pos < n && isNameStart(cs[pos])) {
        pos++;
        while (pos < n && isNameChar(cs[pos])) pos++;
      }
      return [start, pos];
    };
    const skipWs = () => {
      while (pos < n && isWs(cs[pos])) pos++;
    };
    const findSeq = (seq) => {
      while (pos + seq.length <= n) {
        let ok = true;
        for (let j = 0; j < seq.length; j++) {
          if (cs[pos + j] !== seq[j]) {
            ok = false;
            break;
          }
        }
        if (ok) return pos;
        pos++;
      }
      return -1;
    };
    const refEnd = (amp) => {
      let j = amp + 1;
      if (j >= n) return -1;
      if (cs[j] === "#") {
        j++;
        if (j < n && cs[j] === "x") j++;
        const d0 = j;
        while (j < n && isHex(cs[j])) j++;
        if (j === d0) return -2;
        if (j < n && cs[j] === ";") return j + 1;
        return -2;
      }
      if (cs[j] === ";") return -2;
      if (!isNameChar(cs[j])) return -1;
      while (j < n && isNameChar(cs[j])) j++;
      if (j < n && cs[j] === ";") return j + 1;
      return -2;
    };
    const scanText = () => {
      while (pos < n) {
        const c = cs[pos];
        if (c === "<") {
          if (pos + 1 < n) {
            const c2 = cs[pos + 1];
            if (isNameStart(c2) || c2 === "/" || c2 === "!" || c2 === "?") break;
          }
          pos++;
          continue;
        }
        if (c === "&") {
          const end = refEnd(pos);
          if (end === -2) {
            recs.push(pos);
            pos++;
            continue;
          }
          pos = end === -1 ? pos + 1 : end;
          continue;
        }
        pos++;
      }
    };
    const scanOpen = () => {
      const start = pos;
      pos++;
      nameRun();
      const names = [];
      for (;;) {
        skipWs();
        if (pos >= n) {
          recs.push(start);
          break;
        }
        const c = cs[pos];
        if (c === ">") {
          pos++;
          break;
        }
        if (c === "/") {
          pos++;
          if (pos < n && cs[pos] === ">") {
            pos++;
            break;
          }
          continue;
        }
        const at = pos;
        const [ns, ne] = nameRun();
        pos = ne;
        if (ne === ns) {
          pos++;
          continue;
        }
        const aname = cs.slice(ns, ne).join("");
        skipWs();
        let valueEnd = ne;
        if (pos < n && cs[pos] === "=") {
          pos++;
          skipWs();
          if (pos < n && (cs[pos] === '"' || cs[pos] === "'")) {
            const q = cs[pos];
            pos++;
            const vs = pos;
            while (pos < n && cs[pos] !== q) pos++;
            valueEnd = pos;
            if (pos >= n) recs.push(vs);
            else pos++;
          } else {
            while (pos < n && !isWs(cs[pos]) && cs[pos] !== ">") pos++;
            valueEnd = pos;
          }
        }
        if (names.includes(aname)) recs.push(at);
        else names.push(aname);
      }
    };
    const scanClose = () => {
      const start = pos;
      pos += 2;
      if (pos < n && isWs(cs[pos])) {
        recs.push(pos);
        skipWs();
      }
      nameRun();
      let discard = false;
      for (;;) {
        skipWs();
        if (pos >= n) {
          recs.push(start);
          break;
        }
        if (cs[pos] === ">") {
          pos++;
          break;
        }
        if (!discard) {
          recs.push(pos);
          discard = true;
        }
        pos++;
      }
    };
    const scanBang = () => {
      const start = pos;
      const at = (s) => {
        for (let j = 0; j < s.length; j++) {
          if (cs[start + j] !== s[j]) return false;
        }
        return true;
      };
      if (at("<!--")) {
        pos = start + 4;
        const end = findSeq("-->");
        if (end < 0) {
          recs.push(start);
          pos = n;
        } else pos = end + 3;
        return;
      }
      if (at("<![CDATA[")) {
        pos = start + 9;
        const end = findSeq("]]>");
        if (end < 0) {
          recs.push(start);
          pos = n;
        } else pos = end + 3;
        return;
      }
      pos = start + 2;
      let depth = 0;
      while (pos < n) {
        const c = cs[pos];
        if (c === "[") depth++;
        else if (c === "]") depth--;
        else if (c === ">" && depth === 0) break;
        pos++;
      }
      if (pos >= n) recs.push(start);
      else pos++;
    };
    const scanPI = () => {
      const start = pos;
      pos = start + 2;
      nameRun();
      skipWs();
      const end = findSeq("?>");
      if (end < 0) {
        recs.push(start);
        pos = n;
      } else pos = end + 2;
    };
    while (pos < n) {
      if (cs[pos] === "<" && pos + 1 < n) {
        const c2 = cs[pos + 1];
        if (c2 === "/") {
          scanClose();
          continue;
        }
        if (c2 === "!") {
          scanBang();
          continue;
        }
        if (c2 === "?") {
          scanPI();
          continue;
        }
        if (isNameStart(c2)) {
          scanOpen();
          continue;
        }
      }
      scanText();
    }
    return recs;
  }

  it("covers the happy-path token law table with exact outputs", async () => {
    const out = await driverLines("xml_api.rho");
    assert.deepEqual(out.split("\n").slice(0, 40), [
      "-- all",
      "open@0 p false {class=intro q=true}",
      "text@17 [Hi &amp; bye]",
      "close@29 p",
      "comment@33 [ note ]",
      "cdata@46 [raw <x> & text]",
      'doctype@72 [DOCTYPE html [ <!ENTITY w "wide"> ]]',
      "pi@110 php [echo 1; ]",
      "open@126 br true",
      "open@131 hr true",
      "eof",
      "recs=0",
      "-- attrs",
      // The attribute law: quoted double, quoted single, the unquoted run,
      // the valueless boolean form; the self-closing bit on <a ... />.
      "open@0 a true {h=x y q=true} {s=z q=true} {u=wq q=false} {plain= q=false}",
      "open@29 b false {checked= q=false}",
      "close@40 b",
      "eof",
      "recs=0",
      "-- text",
      // The text seam: a prose ampersand, a '<' that begins no markup and
      // a bare '>' are ordinary text; completed references ride raw.
      "text@0 [1 < 2 & 3 > 2 &amp; 4 &lt; 5]",
      "eof",
      "recs=0",
      "-- refs",
      "text@0 [&name; &#12; &#x1F;]",
      "eof",
      "recs=0",
      "-- names",
      "open@0 ll:_ns:x9-a.b false {v=1 q=true}",
      "close@21 ll:_ns:x9-a.b",
      "eof",
      "recs=0",
      "-- empty",
      "eof",
      "recs=0",
      "",
    ]);
  });

  it("survives truncation and corruption at every position, with the recovery counts the oracle predicts", async () => {
    const out = await driverLines("xml_hostile.rho");
    const lines = out.split("\n");
    // The sample document, exactly the driver's: every construct plus the
    // hostile seeds (a broken reference, a prose ampersand).
    const doc = '<r a="1" b=\'2\' c=d>text &amp; more & bad <!-- c --><![CDATA[x]]><!DOCTYPE d [<!ENTITY e "f">]><?pi p?></r>';
    assert.equal(lines[0], `doc=${doc.length}`);
    // Truncation sweep: every prefix through the oracle. The pinned line
    // is the oracle's arithmetic, not the driver's own claim.
    let recPrefixes = 0;
    let recs = 0;
    for (let t = 1; t <= doc.length; t++) {
      const r = xmlRecoveryPositions(doc.slice(0, t));
      recs += r.length;
      if (r.length > 0) recPrefixes++;
    }
    assert.equal(lines[1], `trunc=${recPrefixes} of ${doc.length} prefixes, recs=${recs}, positioned=true`);
    // Corruption sweep: every single character swapped for '&', '<' and
    // '"', through the same oracle.
    let corrRecs = 0;
    for (const h of ["&", "<", '"']) {
      for (let i = 0; i < doc.length; i++) {
        corrRecs += xmlRecoveryPositions(doc.slice(0, i) + h + doc.slice(i + 1)).length;
      }
    }
    assert.equal(lines[2], `corr=recs ${corrRecs}, positioned=true`);
    // The named recoveries, word for word, each at its pinned position.
    assert.deepEqual(lines.slice(3, 18), [
      "unterminated attribute value@12",
      "truncated tag@0",
      "close tag carries attributes@6",
      "truncated tag@0",
      "duplicate attribute@9",
      "whitespace after '</'@2",
      "close tag carries attributes@6",
      "truncated comment@3",
      "truncated CDATA section@1",
      "truncated declaration@0",
      "truncated processing instruction@0",
      "unterminated reference@1",
      "unterminated reference@6",
      "unterminated reference@12",
      "empty reference@1",
    ]);
    // The prose ampersands: && and a & b recover nothing, AT&T's &T is a
    // started reference and recovers exactly once.
    assert.equal(lines[18], "prose=1");
    // Deep nesting rides one flat loop: 10,000 opens and 10,000 closes,
    // no recoveries; 10,000 lone '<' ride as one text token.
    assert.equal(lines[19], "deep=10000 10000 recs=0");
    assert.equal(lines[20], "lts=2 recs=0");
    // The vocabulary census: every recovery the sweeps and the crafted
    // inputs answered, deduped — exactly the module header's documented
    // set (a message outside the law would push the count past eleven,
    // a rewording would blank its boolean).
    assert.equal(lines[21], "vocab=11");
    assert.equal(lines[22], "known=truetruetruetruetruetruetruetruetruetruetrue");
    assert.equal(lines[23], "");
  });

  it("the iterator adoption: for and the pull spelling walk one stream, and the stream ends once", async () => {
    const { rc, live } = await suiteDriver("xml_iter.rho");
    assert.equal(rc, 0, "xml_iter.rho: test.exitCode must be 0 — a check failed");
    assert.equal(live, 0, "__rho_live_objects() must be 0 after main()");
  });

  it("the builtin hash tables' edge laws, held in code (mapset_edge.rho): one order for keys()/values()/for, the overwrite-in-place law mid-loop, the rehash set law, the remove/re-insert walk, the Bytes content key, Set's duplicates", async () => {
    const { rc, live } = await suiteDriver("mapset_edge.rho");
    assert.equal(rc, 0, "mapset_edge.rho: test.exitCode must be 0 — a check failed");
    assert.equal(live, 0, "__rho_live_objects() must be 0 after main()");
  });
});

// ------------------------------------------------- json number law fuzz --

// The unit-level cross-check behind the number law the json driver pins:
// generated and hand-picked numeric inputs are parsed by std/json and
// re-serialized, and each printed form is held bit-for-bit against what
// Node's own JSON.parse/Number give — the independent oracle the in-rho
// fixtures cannot be. (Moved here from the retired demo JSON showcase,
// whose unique verification role this file now carries.)

/** Deterministic LCG so the suite never flakes. */
const WIDTH = 28; // padding width for one fuzz case, spaces to the right

function pushCaseLines(cases) {
  const lines = [];
  lines.push("fn c28(mut b: Bytes, p1: char, p2: char, p3: char, p4: char, p5: char, p6: char, p7: char, p8: char, p9: char, p10: char, p11: char, p12: char, p13: char, p14: char, p15: char, p16: char, p17: char, p18: char, p19: char, p20: char, p21: char, p22: char, p23: char, p24: char, p25: char, p26: char, p27: char, p28: char) {");
  for (let i = 1; i <= 28; i++) {
    lines.push(`  b.push(p${i} as i32);`);
  }
  lines.push("}");
  lines.push("");
  lines.push("fn printAscii(b: Bytes) {");
  lines.push("  let mut i = 0;");
  lines.push("  while i < b.len() {");
  lines.push("    let c = b.get(i);");
  lines.push("    if c >= 0x20 && c < 0x7F {");
  lines.push('      print("${c as byte as char}");');
  lines.push("    } else {");
  lines.push('      print("?");');
  lines.push("    }");
  lines.push("    i += 1;");
  lines.push("  }");
  lines.push("}");
  lines.push("");
  lines.push("fn main() -> i32 {");
  for (const digits of cases) {
    lines.push("  let f = Bytes.new();");
    const chars = [...digits.padEnd(WIDTH, " ")];
    const args = chars
      .map((ch) => (ch === " " ? "' '" : `'${ch}'`))
      .join(", ");
    lines.push(`  c28(f, ${args});`);
    lines.push("  let r = json.parse(f);");
    lines.push("  match r {");
    lines.push("    Ok(v) => {");
    lines.push("      let text = v.serialize();");
    lines.push("      printAscii(text);");
    lines.push('      println("");');
    lines.push("    },");
    lines.push("    Err(_) => {");
    lines.push('      println("!");');
    lines.push("    },");
    lines.push("  }");
  }
  lines.push("  0");
  lines.push("}");
  return lines.join("\n");
}

function fuzzCases() {
  const random = makeRandom(20261211);
  const cases = [];
  const digitChar = (r) => "0123456789"[Math.floor(r * 10)];

  // Fast-path region: 1..16 mantissa digits, exponent -22..22.
  for (let i = 0; i < 60; i++) {
    const len = 1 + Math.floor(random() * 16);
    let d = digitChar(0.1 + random() * 0.9); // 1..9: JSON forbids leading zeros
    for (let k = 1; k < len; k++) {
      d += digitChar(random());
    }
    const e = Math.floor(random() * 45) - 22;
    if (random() < 0.5) {
      cases.push(`${d}.${d}e${e}`);
    } else {
      cases.push(`${d}e${e}`);
    }
  }
  // Slow-path region: wide exponents.
  for (let i = 0; i < 60; i++) {
    const len = 1 + Math.floor(random() * 16);
    let d = digitChar(0.1 + random() * 0.9); // 1..9: JSON forbids leading zeros
    for (let k = 1; k < len; k++) {
      d += digitChar(random());
    }
    const e = Math.floor(random() * 620) - 320;
    cases.push(`${d}e${e}`);
  }
  // Subnormal cluster.
  for (let i = 0; i < 40; i++) {
    const len = 1 + Math.floor(random() * 8);
    let d = "";
    for (let k = 0; k < len; k++) {
      d += digitChar(random());
    }
    const e = -(320 + Math.floor(random() * 5));
    cases.push(`0.${d}e${e}`);
  }
  // Power-of-two boundary integers.
  for (const bits of [52, 53, 62, 63, 64]) {
    const base = 2n ** BigInt(bits);
    for (const off of [-2n, -1n, 0n, 1n, 2n]) {
      cases.push((base + off).toString());
    }
  }
  // Random pure integers, in and out of i64 range.
  for (let i = 0; i < 30; i++) {
    const len = 1 + Math.floor(random() * 25);
    let d = digitChar(random() * 0.9 + 0.05); // 1..9 leading
    for (let k = 1; k < len; k++) {
      d += digitChar(random());
    }
    cases.push(random() < 0.5 ? "-" + d : d);
  }
  // Doubles from Node's own shortest repr (includes e-notation inputs).
  for (let i = 0; i < 20; i++) {
    const v = (random() * 2 - 1) * 10 ** (random() * 600 - 300);
    cases.push(String(v));
  }
  // Hand-picked specials.
  cases.push(
    "0",
    "-0",
    "0.0",
    "-0.0",
    "1e999",
    "-1e999",
    "1e-999",
    "9007199254740993",
    "9223372036854775807",
    "-9223372036854775808",
    String(1.7976931348623157e308),
    String(2.2250738585072014e-308),
    String(Number.MIN_VALUE),
    "0.0000001",
  );
  // The push width is fixed; keep only cases that fit.
  return cases.filter((c) => c.length <= WIDTH - 2);
}

describe("json number fuzz vs Node", () => {
  const cases = fuzzCases();

  it(`parses and re-serializes ${cases.length} cases bit-exactly`, async () => {
    // The generated driver is the root program and imports std/json;
    // the library's `pub` stays inert there (public-surface notation), the
    // way every consumer of the unit compiles it.
    const driver = 'import "json";\n\n' + pushCaseLines(cases) + "\n";
    const project = compileProject(driver, {
      path: join(stdDir, "fuzz_driver.rho"),
      resolve: diskResolver(),
      scopes: stdScopes(),
    });
    assert.equal(
      project.result.ok,
      true,
      `fuzz program failed to compile:\n${project.result.diagnostics
        .map((d) => d.message)
        .join("\n")}`,
    );
    const stdout = { text: "" };
    const instance = await instantiateRho(project.result.wasm.slice(), (chunk, fd) => {
      if (fd === 1) stdout.text += chunk;
    });
    assert.equal(instance.exports.main(), 0);
    assert.equal(instance.exports.__rho_live_objects(), 0, "fuzz leaked");

    const lines = stdout.text.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    assert.equal(lines.length, cases.length, "one output line per case");

    let checked = 0;
    for (let i = 0; i < cases.length; i++) {
      const digits = cases[i];
      const rhoText = lines[i];
      assert.ok(!rhoText.startsWith("!"), `case ${digits} failed to parse`);
      if (/^-?\d+$/.test(digits) && digits !== "-0") {
        // Integer law: fits i64 -> exact decimal out.
        const v = BigInt(digits);
        if (
          v >= -(2n ** 63n) &&
          v <= 2n ** 63n - 1n
        ) {
          assert.equal(BigInt(rhoText), v, `integer case ${digits}`);
          checked += 1;
          continue;
        }
      }
      // Float law: the printed decimal denotes the identical double.
      const expected = JSON.parse(digits);
      const actual = Number(rhoText);
      assert.ok(
        Object.is(actual, expected),
        `float case ${digits}: rho printed ${rhoText} (=${actual}), Node gives ${expected}`,
      );
      // The printed form must itself be valid JSON that parses back.
      assert.ok(
        Object.is(JSON.parse(rhoText), expected),
        `reparse of ${rhoText} diverged from ${expected}`,
      );
      checked += 1;
    }
    assert.ok(checked >= cases.length);
  });
});
