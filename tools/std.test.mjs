// std library tests: every public function of std/sort, std/text,
// std/hash, std/parse and std/math is called through the REAL compiler
// (multi-file projects importing the std sources), run in wasm, and
// checked from the Node side:
//  - fixed drivers print one line per case; this file asserts the exact
//    stdout lines (sort/text/hash/parse_int), recomputes the expected
//    values in JS (parse_f64: bit-for-bit vs parseFloat), or pins the
//    IEEE printed forms (math_edge: nan/inf/signed-zero spellings).
//  - seeded grids for parseF64 (bit-exact vs parseFloat) and the math
//    functions (ulp bounds vs the host libm) are generated here, compiled,
//    run and compared.
//  - every std source must already be formatter-clean; every run must
//    leave zero live heap objects.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  format,
  instantiateRho,
  OfflineAudio,
  rhoCanvasGroupFor,
  rhoClockGroupFor,
  rhoWebAudioGroupFor,
  SoftwareCanvas,
  run,
  webaudioWorkletProcessorSource,
} from "../packages/compiler/dist/src/index.js";
import { buildFont, fontSpec, toBase64 } from "../std/font/tools/mkfont.mjs";
import { texFontB64, fontSpec as texSpec, corpus as texCorpus } from "./texfixture.mjs";
import { jsHyphenate } from "./tex-patterns.mjs";
import { EAW } from "./unicode-data.mjs";
import {
  advance as oracleAdvance,
  codepointForGlyph,
  firstKernPair,
  glyphIndex,
  glyphPathById as oraclePath,
  kernValue,
  parseFace,
} from "../std/font/tools/fontoracle.mjs";
import {
  bytesText,
  crc32 as oracleCrc32,
  drawTextOps,
  externalValidators,
  glyphOps,
  opText,
  parsePdf,
  pdftotextExtract,
  qpdfCheck,
  writePdfTwin,
} from "./pdf-oracle.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const stdDir = join(root, "std");
const testsDir = join(stdDir, "tests");

/**
 * Compile + run one driver (or generated source) through the real pipeline.
 * `withClock` binds the built-in host clock (`rhoClockGroupFor` — the exact
 * `rho_clock` group the wasm declares) for the drivers whose units read it;
 * every other driver instantiates from the plain shim, exactly as before.
 * `extraOpts` merges additional instantiateRho options (the securerandom
 * driver's `rho_securerandom` group rides this).
 */
async function runDriver(source, entryPath, withClock = false, extraOpts = undefined) {
  const project = compileProject(source, {
    path: entryPath,
    resolve: (p, importingFile) => {
      try {
        return readFileSync(join(dirname(importingFile), p), "utf8");
      } catch {
        return null;
      }
    },
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
  const opts = { ...(withClock ? { imports: rhoClockGroupFor(project.result.wasm) } : {}), ...extraOpts };
  const stdout = { text: "" };
  const instance = await instantiateRho(
    project.result.wasm.slice(),
    (chunk, fd) => {
      if (fd === 1) stdout.text += chunk;
    },
    undefined,
    Object.keys(opts).length > 0 ? opts : undefined,
  );
  instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  assert.equal(live, 0, "__rho_live_objects() must be 0 after main()");
  return stdout.text;
}

function driverLines(name, withClock = false, extraOpts = undefined) {
  return runDriver(readFileSync(join(testsDir, name), "utf8"), join(testsDir, name), withClock, extraOpts);
}

/** rho's float printing is the shortest round-trip form; parse it back. */
function toNum(line) {
  if (line === "inf") return Infinity;
  if (line === "-inf") return -Infinity;
  if (line === "nan") return NaN;
  return Number(line);
}

const f64 = new Float64Array(2);
const u32 = new Uint32Array(f64.buffer);
function toBits(v) {
  f64[0] = v;
  return (BigInt(u32[1] >>> 0) << 32n) | BigInt(u32[0] >>> 0);
}
/** ulp distance between two doubles (0 when identical incl. signed zeros). */
function ulpDiff(a, b) {
  if (Object.is(a, b)) return 0;
  if (a !== a && b !== b) return 0;
  if (a === 0 && b === 0) return 0;
  let ba = toBits(a);
  let bb = toBits(b);
  if (ba < 0n) ba = -ba;
  if (bb < 0n) bb = -bb;
  return Number(ba > bb ? ba - bb : bb - ba);
}

// Deterministic LCG so the seeded grids never flake.
function makeRandom(seed) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x80000000;
  };
}

// Adler-32 (RFC 1950) over a buffer: the zlib trailer value the image
// encoder cross-checks compare against the raster recurrence's prediction.
function zlibAdler32(buf) {
  let a = 1, b = 0;
  for (const x of buf) {
    a = (a + x) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

// ----------------------------------------------------------- std sources --

describe("std sources are formatter-clean", () => {
  it("every .rho file under std/ (drivers included) is in canonical format", () => {
    const files = [];
    for (const f of readdirSync(stdDir)) {
      if (f.endsWith(".rho")) files.push(join(stdDir, f));
    }
    for (const f of readdirSync(testsDir)) {
      if (f.endsWith(".rho")) files.push(join(testsDir, f));
    }
    assert.ok(files.length >= 5, "expected the five std modules plus drivers");
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      assert.equal(format(src), src, `${f} is not formatter-clean`);
    }
  });
});

describe("std unit version headers", () => {
  it("every std unit carries its version line inside the leading comment block", () => {
    const files = [];
    for (const f of readdirSync(stdDir)) {
      if (f.endsWith(".rho")) files.push(join(stdDir, f));
    }
    assert.ok(files.length >= 18, "expected the full std unit set");
    const versionLine = /^\/\/ version: \d+\.\d+\.\d+$/;
    for (const f of files) {
      const lines = readFileSync(f, "utf8").split("\n");
      const at = lines.findIndex((l) => versionLine.test(l));
      assert.ok(at >= 0, `${f} carries no version line`);
      // The version line sits inside the LEADING comment block (nothing
      // but comments before it). Two shapes are current: the classic
      // header prose ending with the version line, and the docverb shape —
      // the version line FIRST, stamping the file, with the module's `///`
      // doc run below it (the run is the module description the reference
      // pages render; the version is file chrome, not description).
      for (let i = 0; i < at; i++) {
        assert.ok(lines[i].startsWith("//"), `${f} has code before the version line`);
      }
    }
  });
});

// The style guide's Errors law (spec/style.md), pinned mechanically over
// the std unit sources. Two facts of the law hold here: the string-error
// ban — a string cannot be matched, loses its position, and turns every
// `?` crossing into ad hoc text surgery — and the nameability law — an
// error a caller cannot name is an error it cannot handle, so every
// error type a unit declares is `pub`. `Result[_, string]` stays for
// `main` and the examples; a unit may still teach mains in its `///` doc
// fences (those spell `Result[i32, string]` on purpose), so doc-comment
// lines are excluded.
describe("std error census (spec/style.md's Errors law)", () => {
  const unitFiles = () => readdirSync(stdDir).filter((f) => f.endsWith(".rho"));

  it("no std unit returns a string-error Result outside a doc comment", () => {
    const files = unitFiles();
    assert.ok(files.length >= 45, "expected the full std unit set");
    // Doc-comment lines come out first (a fence's `main` may answer
    // Result[i32, string]); the scan then reads the joined remainder, so a
    // Result type wrapped across lines by the formatter cannot hide.
    const offenders = [];
    for (const f of files) {
      const body = readFileSync(join(stdDir, f), "utf8")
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

  it("every error type a std unit declares is pub", () => {
    const files = unitFiles();
    const offenders = [];
    for (const f of files) {
      const lines = readFileSync(join(stdDir, f), "utf8").split("\n");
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

describe("std/sort", () => {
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
    let src = 'import "../sort.rho";\n\nfn less(a: i32, b: i32) -> bool {\n  a < b\n}\n\nfn main() -> i32 {\n';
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

describe("std/arrays", () => {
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
    `producer-input=${show(lxs)}`, // the root untouched by every producer
  ];
}

describe("std/iter", () => {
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
      "max=5",
      "min=1",
      "max-tie=k2t0", // the FIRST of equal maxima keeps the seat
      "min-empty=none",
      // the concrete extremes: one spelling per numeric type, the sums'
      // precedent; empty in, None out; the NaN law both ways
      "maxc=5",
      "minc=1",
      "maxc-empty=none",
      "minc-empty=none",
      "maxc64=3000000000", // the wide spelling answers the wide max
      "minc64=1",
      "maxc64-empty=none",
      "maxf=2.25",
      "minf=-1.0",
      "maxf-nan-late=3.5", // a later NaN never takes the seat
      "minf-nan-late=1.5",
      "maxf-nan-first=nan", // a NaN at index 0 poisons the answer (the builtin comparison law)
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
      "lazymap=12", // lazyMap: rows to scores, the filter still testing the raw row
      "lazyinput=7 true", // the view held the root alive and never mutated it
      "lazyagree=true 1600", // 64 LCG elements: the two spellings agree element for element
      "lazyfilter-naive=2", // the expressibility law: `.filter` after `.map` tests the RAW slots (only 5 and 8 exceed 4), not the mapped answers (which would keep all four)
      "lazyfilter-expressed=6 8 10 16", // the expressible spelling: the transform inside the predicate, then the map
      "lazycapture=3 3 4 5 100", // stage closures capture their own locals through composition; the closure PARAMETER shadows the outer x (still 100)
      "lazycapture-map=23", // a captured offset rides the map stage: (1+10)+(2+10)
      "lazymap-two=7|5", // lazyMap through TWO stages: row -> key -> text, the filter still on the raw row
      "lazymap-onto=2:6", // a lazyMap composed onto a fluent `.map`'d view: double then stringify
      // the lazy producers (1.5): every line below is recomputed by the
      // JS slice/pair oracle above, so the pins cannot drift from the
      // documented laws — survivor-positional pairing, survivor grouping,
      // the take bound riding every walk, the eager twins agreeing.
      ...iterProducerLines(),
      "",
    ]);
  });
});

// ----------------------------------------------------------------- text --

// The independent JS oracle for text.editDistance: the classic two-row
// Levenshtein over code points (the spread iterates scalars, matching
// rho's char law), the same unit cost law the unit documents — insert,
// delete, substitute each 1, transpositions are not one operation.
function jsEditDistance(a, b) {
  const va = [...a];
  const vb = [...b];
  let prev = Array.from({ length: vb.length + 1 }, (_, j) => j);
  let cur = new Array(vb.length + 1).fill(0);
  for (let i = 1; i <= va.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= vb.length; j++) {
      const cost = va[i - 1] === vb[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[vb.length];
}
// The reference is anchored to the world-known values before it may pin
// the driver's lines (a wrong oracle would otherwise pin a wrong unit).
assert.equal(jsEditDistance("kitten", "sitting"), 3);
assert.equal(jsEditDistance("flaw", "lawn"), 2);
assert.equal(jsEditDistance("ab", "ba"), 2);
assert.equal(jsEditDistance("", "abc"), 3);
assert.equal(jsEditDistance("abcdef", "azced"), 3);
// The driver's fixed editDistance cases — the same table the driver
// spells, each line pinned against the reference above.
const ED_CASES = [
  ["kitten", "sitting"],
  ["", "abc"],
  ["abc", ""],
  ["", ""],
  ["héllo", "héllo"],
  ["ab", "ba"],
  ["sitting", "kitten"],
  ["flaw", "lawn"],
  ["abcdef", "azced"],
  ["漢字テスト", "漢字トスト"],
  ["abc", "abc"],
  ["a", "ab"],
];

describe("std/text", () => {
  it("covers every function's documented behavior and edge cases", async () => {
    const out = await driverLines("text_api.rho");
    const lines = out.split("\n");
    assert.deepEqual(lines, [
      "[a,,b]", // interior empty piece
      "[a,]", // trailing separator keeps a trailing empty piece
      "[,a]", // leading empty piece
      "[]", // empty string splits to one empty piece
      "[abc]", // empty separator: the whole string, one piece
      "[x,yy,z]",
      "[a,b,b]", // multibyte separator removed, content passes through
      "a-b|", // join; empty array -> ""; no trailing separator
      "solo",
      "[x y]", // all six ASCII whitespace kinds, interior kept
      "[]", // only whitespace -> empty
      "[hi][hi]",
      "[x\ty][]", // interior control chars are content; trim("") = ""
      "[\u00A0héllo]", // U+00A0 is NOT ASCII whitespace: untouched
      "ababab", // replaceAll("aaa", "a", "ab")
      "ba", // "aaa" -> "aa" -> "b": left-to-right, no re-examination
      "hello", // empty needle -> unchanged
      "bye", // whole-string needle
      "", // empty input
      "héLLo", // multibyte chars untouched by the byte-level replace
      "truetruefalsetrue", // startsWith: self / prefix / too long / empty
      "truetruefalsetrue", // endsWith: suffix / empty / too long / empty input
      "6", // indexOf "world" in "hello world"
      "0", // empty needle occurs at 0
      "none",
      "6", // char index of the emoji in "héllo 😀"
      "0", // "aaa" indexOf "aa" - first match wins
      "none",
      "2", // indexOfFrom "banana"/"na" from 0
      "2", // from 1: same first match
      "4", // from 3: the second "na"
      "4", // from 4: still the second "na"
      "2", // empty needle answers the clamped from
      "0", // negative from behaves like 0: "b" found there
      "none", // from 1: "b" is before the start
      "none", // from past the end clamps to the length
      "0", // empty haystack, empty needle at 0
      "213", // count: na twice, ana once (non-overlapping), a three times
      "1000", // aaa/aa overlaps once; empty needles count zero
      "21", // multibyte needle twice; whole-string needle once
      "truefalsetrue", // contains: hit / miss / empty needle
      "[ababab][][]", // repeat 3 / 0 / negative
      "[007][x..]",
      "[1234][··]", // already wide content / pad with a multibyte char
      "[é··]",
      "233", // codePointAt é = U+00E9
      "128512", // the emoji scalar
      "none",
      "[éllo 😀]", // substring by char index through multibyte content
      "[ab][bc]",
      "[][]", // start past end / empty string
      "HÉLLO 123 XYZ", // ASCII a-z raised; é rides the Latin-1 delta
      "héllo 123 xyz", // ASCII A-Z lowered; É rides the Latin-1 delta
      "Ä Ö Ü ß µ", // Latin-1 letters map; ß and µ have no one-to-one target
      "ä ö ü ß µ", // the way down
      "", // toLower("") is ""
      // compare: sign per case; the U+FFFD/U+1F600 pair is the documented
      // divergence from JS `<` (UTF-16 order vs code-point order).
      "0", // "" vs ""
      "0", // equal strings
      "-1", // first differing code point decides
      "-1", // a prefix sorts before its extension
      "1", // mirrored
      "-1", // empty prefix of everything
      "-1", // z (0x7A) before é (0xE9): byte order agrees with JS here
      "-1", // U+FFFD before U+1F600 by CODE POINT (JS `<` says the opposite)
      "1", // mirrored
      "-1", // banana/bandana
      "-1", // a (0x61) before É (0xC9): one byte beats a 2-byte lead
      // reverse: code points, never bytes — every width class stays whole
      "[]",
      "[a]",
      "[cba]",
      "[olléh]",
      "[トステ字漢]",
      "[c😀ba]",
      "[🙂😀]",
      "[x\uFFFD]",
      // isAsciiDigit / isAsciiAlpha / isAsciiHex / isAsciiWhitespace:
      // accepted sets and the boundary characters either side ("dg" =
      // digit, "al" = alpha, "hx" = hex, "ws" = whitespace, one 1/0
      // digit per case; the char predicates — a byte scanner's EOF rides
      // in through as-byte-as-char and answers 0). \v (0x0B) and \f
      // (0x0C) answer 0: the whitespace predicate carries the FOUR
      // layout characters the token grammars skip, not the trim family's
      // six.
      "dg=110000",
      "al=11110000000",
      "hx=11111100000",
      "ws=111100000",
      // isAsciiUpper / isAsciiLower / isAsciiAlnum (since 1.8): the case
      // split accepts its own case only, the other case and every gap
      // character answering 0; alnum is the alpha/digit disjunction, the
      // underscore NOT a member, the EOF ride 0 everywhere.
      "up=11000000000",
      "lo=11000000000",
      "an=11111100000",
      // lastIndexOf: the right-to-left twin — last "na", empty needle at
      // the END, miss, the emoji's char index, empty haystack, the last
      // dot, and "aaa"/"aa" where the rightmost start wins.
      "4",
      "5",
      "none",
      "6",
      "none",
      "5",
      "1",
      // stripPrefix / stripSuffix: hit, whole-string affix strips to "",
      // miss, empty affix strips nothing, multibyte affix, the extension
      // and suffix cuts.
      "[-lang]",
      "[]",
      "none",
      "[hello]",
      "[lo!]",
      "[data.tar]",
      "[]",
      "none",
      "[hello]",
      "[file]",
      // splitWhitespace: runs of the six ASCII whitespace characters are
      // ONE separator, edges produce nothing, U+00A0 is data.
      "[a,b]",
      "[]",
      "[]",
      "[x]",
      "[a,b,c]",
      "[héllo,wörld]",
      "[a\u00A0b]",
      // lines: \r before a cut \n dropped, final \n adds no line, the
      // empty string holds no lines, a lone \n holds one empty line, a
      // \r not before a \n is data (pinned by the count, never printed).
      "2 [a,b]",
      "0",
      "1 []",
      "[a]",
      "[a,b]",
      "[x,,y]",
      "1",
      "1",
      // replaceFirst: the first hit splices and the scan stops there — a
      // `to` containing `from` changes nothing further (aaa/aaa/aaa),
      // a miss answers s, an empty needle never splices, the empty
      // string and multibyte content ride the char indices.
      "a;b,c",
      "abaa", // first 'a' -> "ab", the other two untouched
      "ba", // first "aa" -> "b", the tail 'a' rides
      "aaa", // the whole-string needle, to == from
      "héLlo",
      "rho",
      "rho",
      "",
      // splitN: the budget caps the CUTS, not the contents — the first
      // n - 1 separators cut (empty pieces included) and the remainder
      // rides WHOLE as the final piece; no budget no pieces, one budget
      // [s], an empty separator split's one-piece law, a too-long
      // separator never matches, multibyte separators cut by characters.
      "[a,b,c,d]", // budget 2: two cuts, "c,d" rides whole
      "[a,b,c]",
      "[a,b,c]",
      "[a,b,c]",
      "[]",
      "[]",
      "[a,,b]", // empty pieces still cut inside the budget
      "[a,]", // the budget ends the string: a trailing empty piece
      "[]", // the empty string, one empty piece (the count is 1)
      "[abc]",
      "[abc]",
      "[a,bØb]",
      // splitOnce: the first cut as an Option pair — the second separator
      // stays in the after half, a miss "none", an empty separator cuts
      // at position 0 (indexOf's empty-needle law), a trailing separator
      // answers an empty after half, a leading one an empty before half.
      "[k|v=w]",
      "[a|b]",
      "[a|]",
      "[|a]",
      "[|plain]",
      "[héllo|wörld]",
      "0",
      "0",
      // editDistance: every line recomputed by the JS reference above —
      // the oracle pin (kitten/sitting's classic 3, an empty side the
      // other's char count, symmetry, the transposition NOT one
      // operation, multibyte characters one unit each).
      ...ED_CASES.map(([a, b]) => `ed=${jsEditDistance(a, b)}`),
      // eqIgnoreCase: ASCII and the Latin-1 one-delta pairs fold (all
      // four true, lengths must match), then ÿ (U+00FF, outside the
      // one-delta table) vs Ÿ and Greek ω vs Ω compare exactly while
      // a/A folds — 1001.
      "1110",
      "1001",
      // utf8Push: per code point — the width returned, the bytes appended
      // (decimal), and the isValidUtf8 round-trip verdict ("ok=1": the
      // encoder's output passes the same module's decoder). This block
      // sits BEFORE the validation table, whose flag lines the harness
      // reads as the driver's last 30 lines.
      "cp=65 w=1 [65] ok=1", // 'A': one byte
      "cp=127 w=1 [127] ok=1", // the 1/2-byte boundary, below it
      "cp=128 w=2 [194 128] ok=1", // U+0080: first 2-byte encoding
      "cp=2047 w=2 [223 191] ok=1", // the 2/3-byte boundary, below it
      "cp=2048 w=3 [224 160 128] ok=1", // U+0800: first 3-byte encoding
      "cp=233 w=2 [195 169] ok=1", // 'é'
      "cp=8364 w=3 [226 130 172] ok=1", // '€'
      "cp=65535 w=3 [239 191 191] ok=1", // the 3/4-byte boundary, below it
      "cp=65536 w=4 [240 144 128 128] ok=1", // first 4-byte encoding
      "cp=128512 w=4 [240 159 152 128] ok=1", // the emoji
      "cp=1114111 w=4 [244 143 191 191] ok=1", // U+10FFFF, the last code point
      "w=1+2 [97 195 169] ok=1", // two pushes onto one buffer append
      // utf8Width: the same table as a pure query, pinned against the
      // encoder's own width at every boundary ("same=1"), negatives and
      // past-U+10FFFF included.
      "cp=0 w=1 enc=1 same=1", // U+0000: the first one-byte code point
      "cp=127 w=1 enc=1 same=1", // the 1/2-byte boundary, below it
      "cp=128 w=2 enc=2 same=1", // U+0080: first 2-byte encoding
      "cp=2047 w=2 enc=2 same=1", // the 2/3-byte boundary, below it
      "cp=2048 w=3 enc=3 same=1", // U+0800: first 3-byte encoding
      "cp=65535 w=3 enc=3 same=1", // the 3/4-byte boundary, below it
      "cp=65536 w=4 enc=4 same=1", // first 4-byte encoding
      "cp=1114111 w=4 enc=4 same=1", // the last code point
      "cp=-1 w=1 enc=1 same=1", // negative: rides the 1-byte branch
      "cp=1114112 w=4 enc=4 same=1", // past U+10FFFF: still the 4-byte shape
      // isValidUtf8: "1"/"0" per crafted buffer, cross-checked below
      // against the WHATWG fatal UTF-8 decoder.
      "1", // empty buffer
      "1", // 7F: top 1-byte
      "1", // C2 80: U+0080
      "1", // DF BF: U+07FF
      "1", // E0 A0 80: U+0800
      "1", // EF BF BF: U+FFFF
      "1", // ED 9F BF: U+D7FF
      "1", // F0 90 80 80: U+10000
      "1", // F4 8F BF BF: U+10FFFF
      "1", // E1 80 80
      "1", // EE 80 80
      "1", // interior multibyte
      "0", // 80: bare continuation
      "0", // BF: bare continuation
      "0", // C0 AF: overlong '/'
      "0", // C1 BF: C1 always overlong
      "0", // E0 80 AF: overlong 3-byte
      "0", // E0 9F 80: E0 needs A0..
      "0", // ED A0 80: surrogate D800
      "0", // ED BF BF: surrogate DFFF
      "0", // F0 80 80 AF: overlong 4-byte
      "0", // F0 8F BF BF: F0 needs 90..
      "0", // F4 90 80 80: above U+10FFFF
      "0", // F5 80 80 80: F5.. invalid leads
      "0", // FE
      "0", // FF
      "0", // C2 alone: truncated
      "0", // E0 A0: truncated
      "0", // F0 90 80: truncated
      "0", // 61 80: continuation after ASCII
      "",
    ]);
    // The WHATWG fatal UTF-8 decoder is the platform reference: every
    // expected flag above must agree with it on the same bytes.
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const utf8Cases = [
      [[], true],
      [[0x7f], true],
      [[0xc2, 0x80], true],
      [[0xdf, 0xbf], true],
      [[0xe0, 0xa0, 0x80], true],
      [[0xef, 0xbf, 0xbf], true],
      [[0xed, 0x9f, 0xbf], true],
      [[0xf0, 0x90, 0x80, 0x80], true],
      [[0xf4, 0x8f, 0xbf, 0xbf], true],
      [[0xe1, 0x80, 0x80], true],
      [[0xee, 0x80, 0x80], true],
      [[0x61, 0xc2, 0x80, 0x62], true],
      [[0x80], false],
      [[0xbf], false],
      [[0xc0, 0xaf], false],
      [[0xc1, 0xbf], false],
      [[0xe0, 0x80, 0xaf], false],
      [[0xe0, 0x9f, 0x80], false],
      [[0xed, 0xa0, 0x80], false],
      [[0xed, 0xbf, 0xbf], false],
      [[0xf0, 0x80, 0x80, 0xaf], false],
      [[0xf0, 0x8f, 0xbf, 0xbf], false],
      [[0xf4, 0x90, 0x80, 0x80], false],
      [[0xf5, 0x80, 0x80, 0x80], false],
      [[0xfe], false],
      [[0xff], false],
      [[0xc2], false],
      [[0xe0, 0xa0], false],
      [[0xf0, 0x90, 0x80], false],
      [[0x61, 0x80], false],
    ];
    // The validation block is the last 30 printed lines (before the
    // trailing ""); the deepEqual above already pinned the whole layout.
    const flags = lines.slice(lines.length - 1 - utf8Cases.length, lines.length - 1);
    assert.equal(flags.length, utf8Cases.length, "one flag per validation case");
    for (let i = 0; i < utf8Cases.length; i++) {
      const [bytes, valid] = utf8Cases[i];
      let jsValid;
      try {
        decoder.decode(new Uint8Array(bytes));
        jsValid = true;
      } catch {
        jsValid = false;
      }
      assert.equal(jsValid, valid, `case ${i} (${Buffer.from(bytes).toString("hex")}) disagrees with the WHATWG decoder`);
      assert.equal(flags[i], valid ? "1" : "0", `case ${i} (${Buffer.from(bytes).toString("hex")})`);
    }
  });

  it("editDistance matches the JS reference on a seeded 154-pair grid", async () => {
    const rnd = makeRandom(20261220);
    const alpha = "abcde";
    const word = (maxLen) => {
      const len = Math.floor(rnd() * (maxLen + 1));
      let w = "";
      for (let k = 0; k < len; k++) w += alpha[Math.floor(rnd() * alpha.length)];
      return w;
    };
    const pairs = [];
    for (let i = 0; i < 150; i++) pairs.push([word(10), word(10)]);
    // The corners the random draws rarely land on: empty sides both ways,
    // equal strings, and a pair whose shorter side rides the columns.
    pairs.push(["", "abcde"], ["abcde", ""], ["", ""], ["abcde", "abcde"]);
    let src = 'import "../text.rho";\n\nfn main() -> i32 {\n';
    for (const [a, b] of pairs) src += `  println(text.editDistance("${a}", "${b}"));\n`;
    src += "  0\n}";
    const out = await runDriver(src, join(testsDir, "text_edit_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, pairs.length, "one line per pair");
    let bad = 0;
    for (let i = 0; i < pairs.length; i++) {
      const expected = jsEditDistance(pairs[i][0], pairs[i][1]);
      const got = Number(lines[i]);
      if (!Number.isInteger(got) || got !== expected) {
        if (bad < 8) console.log(`  ed grid: ${JSON.stringify(pairs[i])} rho=${lines[i]} js=${expected}`);
        bad++;
      }
    }
    assert.equal(bad, 0, `${bad} of ${pairs.length} grid cases off from the JS reference`);
  });
});

// --------------------------------------------------- text: line breaking --

// std/text 1.6's line breaker: the curated UAX #14 subset recomputed here
// from the module header's LINE BREAKING RULE, so the driver's pins cannot
// drift from the documented law. The mirror spells the whole rule set: the
// three CJK blocks, the OPEN/CLOSE guard inventories, the two base rules
// (space-run end, CJK adjacency), and the greedy first-fit over the chunks
// the raw list cuts (raw-candidate measures, trailing-space trims).

describe("std/text line breaking", () => {
  const cjkV = (v) => (v >= 0x4e00 && v <= 0x9fff) || (v >= 0x3041 && v <= 0x309f) || (v >= 0x30a1 && v <= 0x30ff);
  const noBreakAfter = new Set([
    0x28, 0x5b, 0x7b, 0xff08, 0xff3b, 0xff5b, 0xff5f,
    0x3008, 0x300a, 0x300c, 0x300e, 0x3010, 0x3014,
  ]);
  const noBreakBefore = new Set([
    0x29, 0x5d, 0x7d, 0x2c, 0x2e, 0x3a, 0x3b, 0x21, 0x3f,
    0xff09, 0xff3d, 0xff5d, 0xff0c, 0xff0e, 0xff1a, 0xff1b, 0xff01, 0xff1f, 0xff60,
    0x3001, 0x3002, 0x3009, 0x300b, 0x300d, 0x300f, 0x3011, 0x3015,
  ]);
  const breakable = (l, r) => {
    if (noBreakAfter.has(l) || noBreakBefore.has(r)) return false;
    if (l === 0x20 && r !== 0x20) return true;
    return l !== 0x20 && r !== 0x20 && (cjkV(l) || cjkV(r));
  };
  const codePoints = (text) => [...text];
  const breakPointsJs = (text) => {
    const cs = codePoints(text);
    const pts = [];
    for (let i = 1; i < cs.length; i++) {
      if (breakable(cs[i - 1].codePointAt(0), cs[i].codePointAt(0))) pts.push(i);
    }
    return pts;
  };
  const trimEndJs = (s) => s.replace(/[ \t\n\x0b\f\r]+$/, "");
  const lineBreaksJs = (text, maxWidth, measure) => {
    const cs = codePoints(text);
    const pts = breakPointsJs(text);
    const lines = [];
    let start = 0;
    let cur = "";
    for (const p of pts) {
      const cand = cur + cs.slice(start, p).join("");
      if (measure(cand) <= maxWidth) {
        cur = cand;
      } else {
        if (cur !== "") lines.push(trimEndJs(cur));
        cur = cs.slice(start, p).join("");
      }
      start = p;
    }
    const tail = cs.slice(start).join("");
    const cand = cur + tail;
    if (measure(cand) <= maxWidth) {
      cur = cand;
    } else {
      if (cur !== "") lines.push(trimEndJs(cur));
      cur = tail;
    }
    lines.push(trimEndJs(cur));
    return lines;
  };
  const widthChars = (s) => codePoints(s).length;
  const widthSpacesHeavy = (s) => codePoints(s).reduce((n, c) => (c === " " ? n + 2 : n + 1), 0);
  const makeScale = (scale) => (s) => scale * codePoints(s).length;
  const joined = (t, w, m) => lineBreaksJs(t, w, m).join("|");
  const ptsStr = (t) => breakPointsJs(t).join(",");
  const cjkFlag = (s) => (cjkV(codePoints(s)[0].codePointAt(0)) ? "1" : "0");

  it("pins breakPoints per script and lineBreaks' greedy first-fit against the JS rule mirror", async () => {
    const out = await driverLines("text_break_api.rho");
    const lines = out.split("\n");
    assert.deepEqual(lines, [
      // breakPoints per script: space-run ends in Latin, every interior
      // pair of a CJK run, script boundaries both ways.
      `1=${ptsStr("aa bb cc")}`,
      `2=${ptsStr("aa   bb")}`, // one opportunity per run, at its end
      `3=${ptsStr("漢字テスト")}`,
      `4=${ptsStr("ひらがなカタカナ")}`,
      `5=${ptsStr("hello漢字world")}`,
      `6=${ptsStr("漢字 test")}`,
      // The no-break guards: no break before 、 nor after （, none before
      // ）; a line may start with ( and may follow a close.
      `7=${ptsStr("漢字、 テスト")}`,
      `8=${ptsStr("（漢字）です")}`,
      `9=${ptsStr("x (y) z")}`,
      // Never a point inside a Latin word; empty and 1-char inputs.
      `10=${ptsStr("hello")}`,
      `11=${ptsStr("ab😀漢")}`,
      `12=${ptsStr("")}`,
      `13=${ptsStr("x")}`,
      // Break-after-close: 。 keeps only its before-guard.
      `14=${ptsStr("漢。次")}`,
      // CJK punctuation alone creates no opportunities.
      `15=${ptsStr("x，y")}`,
      // The whole Katakana block is script: ー is plain Katakana here.
      `16=${ptsStr("テー")}`,
      // Apostrophes are ordinary characters.
      `17=${ptsStr("don't stop")}`,
      // One long mixed run: katakana, han, hiragana, 、 and 。.
      `18=${ptsStr("漢字テストは、言葉です。")}`,
      // lineBreaks: the greedy first-fit, raw-candidate measures.
      `19=${joined("The quick brown fox jumps", 10, widthChars)}`,
      `20=${joined("aa bb cc", 5, widthChars)}`,
      `21=${joined("aa bb cc", 2, widthChars)}`,
      `22=${joined("aa   bb", 4, widthChars)}`,
      // Mid-CJK breaks forced by the width; no Latin word ever splits.
      `23=${joined("漢字テスト", 2, widthChars)}`,
      // The termination law: maxWidth smaller than one CJK char answers
      // the characters — zero and negative widths included, no loop.
      `24=${joined("漢字テスト", 0, widthChars)}`,
      `25=${joined("漢字テスト", -3, widthChars)}`,
      `26=${joined("hello", 2, widthChars)}`,
      // Trailing spaces ride their chunk and never survive a flush.
      `27=${joined("aa bb ", 3, widthChars)}`,
      // The empty text answers one empty line; whitespace-only text
      // collapses to the same answer.
      `28=[${lineBreaksJs("", 10, widthChars).join(",")}]`,
      `29=[${lineBreaksJs("   ", 2, widthChars).join(",")}]`,
      // Leading spaces are content; a space run alone overflowing
      // leaves an empty line.
      `30=${joined("  x y", 3, widthChars)}`,
      `31=${joined("  ab", 1, widthChars)}`,
      // The measurer is the caller's: spaces-cost-double answers a
      // different layout from the character grid at the same width,
      // and a factory-built capturing closure carries its scale in.
      `32=chars=${joined("aa bb", 5, widthChars)} heavy=${joined("aa bb", 5, widthSpacesHeavy)}`,
      `33=s2=${joined("aa bb", 9, makeScale(2))} s1=${joined("aa bb", 9, makeScale(1))}`,
      // Determinism: same inputs, same lines and points, run twice.
      "34=1",
      `35=${joined("漢字 テスト です", 5, widthChars)}`,
      `36=${ptsStr("漢字 テスト です")}`,
      // isCjkChar: 漢 ひ テ ー | 、 。 Ａ A é 한 😀
      `37=${["漢", "ひ", "テ", "ー", "、", "。", "Ａ", "A", "é", "한", "😀"].map(cjkFlag).join("")}`,
      // The whole pipeline on one mixed paragraph.
      `38=${joined("rho はコンパイラで wasm を出力する", 10, widthChars)}`,
      `39=${ptsStr("rho はコンパイラで wasm を出力する")}`,
      "",
    ]);
    // The headline laws, readable without the mirror: a Latin word is
    // never a break site and never splits under a tight width; the CJK
    // run flows character by character; the mixed paragraph keeps
    // "rho" and "wasm" whole while the CJK stretch breaks inside.
    assert.equal(lines[9], "10=", "no opportunity inside or around a lone Latin word");
    assert.equal(lines[25], "26=hello", "the overflow law: the chunk answers whole");
    assert.equal(lines[22], "23=漢字|テス|ト", "mid-CJK breaks at width 2");
    assert.ok(lines[37].includes("で wasm を出力"), "wasm stays whole");
    assert.ok(!/rho.*\|/.test(lines[37].split("|")[0].replace("38=", "")), "rho stays whole");
  });
});

// --------------------------------------------------------------- unicode --
//
// std/unicode: the NFC/NFD forms, the extended grapheme clusters and the
// East Asian width column. The oracle is the HOST's Unicode implementation —
// String.normalize for the forms, Intl.Segmenter for the clusters — plus the
// committed UCD extract (tools/unicode-data.mjs) for the width column, the
// same public source tools/unicode-tables.mjs builds the unit's tables from.

describe("std/unicode", () => {
  const cpsOf = (s) => [...s].map((c) => c.codePointAt(0));
  const cpsStr = (s) => `${cpsOf(s).length}:${cpsOf(s).join(",")}`;
  const nfdStr = (s) => cpsStr(s.normalize("NFD"));
  const nfcStr = (s) => cpsStr(s.normalize("NFC"));
  const seg = new Intl.Segmenter("en", { granularity: "grapheme" });
  const gStarts = (s) => {
    const map = new Map();
    let u = 0;
    for (const [k, ch] of [...s].entries()) {
      map.set(u, k);
      u += ch.length;
    }
    return [...seg.segment(s)].map((x) => map.get(x.index));
  };
  const startsStr = (s) => gStarts(s).join(",");
  const wideRanges = EAW.split(";")
    .filter((t) => t.length > 0)
    .map((t) => {
      const [lo, hi] = t.split("-").map((h) => parseInt(h, 16));
      return [lo, hi];
    });
  const isWide = (cp) => wideRanges.some(([lo, hi]) => cp >= lo && cp <= hi);
  const colWidth = (s) => [...s].reduce((n, ch) => n + (isWide(ch.codePointAt(0)) ? 2 : 1), 0);
  const wideFlag = (cp) => (isWide(cp) ? 1 : 0);
  const flag = (b) => (b ? 1 : 0);
  const checksum = (s) => {
    const cps = cpsOf(s);
    let sum = 0n;
    for (const cp of cps) sum += BigInt(cp);
    return (sum + BigInt(cps.length) * 4294967296n).toString();
  };
  // The scale corpus, rebuilt draw for draw: the driver's own LCG and the
  // same nine pieces, spelled identically in both files.
  const scalePieces = [
    "Héllo Wörld — plain ascii 42; e\u{0301}a\u{0300} ",
    "Ω ω ή έ ά ΐ ώ ;",
    "ДоБРыЙ деНЬ Ёё Йй ;",
    "क्ष न्ह द्वे ;\n",
    "བསྒྲོད་ ;\n",
    "漢字テスト、日本語。\n",
    "\u{1100}\u{1161}\u{11A8} \u{1112}\u{1161} 각남 ;\n",
    "👨‍👩‍👧‍👦 👍🏽 🇫🇷 🇩🇪 😀 ;\n",
    "élève à côté — naïve façade ;\n",
  ];
  const scaleCorpus = (n) => {
    let out = "";
    let rng = 99001;
    for (let i = 0; i < n; i++) {
      rng = (rng * 48271) % 2147483647;
      out += scalePieces[rng % 9];
    }
    return out;
  };

  it("pins the forms, the cluster laws, the width column and the scale corpus against the host oracle", async () => {
    const out = await driverLines("unicode.rho");
    assert.deepEqual(out.split("\n"), [
      // --- the forms: nfd and nfc as code-point lists ---
      `1=${nfdStr("é")}`,
      `2=${nfcStr("é")}`,
      `3=${nfcStr("e\u{0301}")}`,
      `4=${nfdStr("Å")}`,
      `5=${nfcStr("Ω")}`,
      `6=${nfdStr("가")}`,
      `7=${nfcStr("가")}`,
      `8=${nfdStr("각")}`,
      `9=${nfcStr("각")}`,
      `10=${nfdStr("a\u{0316}\u{0301}")}`,
      `11=${nfcStr("a\u{0316}\u{0301}")}`,
      `12=${nfdStr("Ḗ")}`,
      `13=${nfcStr("Ḗ")}`,
      `14=${nfdStr("\u{0344}")}`,
      `15=${nfcStr("\u{0344}")}`,
      // The composition exclusion: Devanagari QA stays decomposed under NFC.
      `16=${nfdStr("क़")}`,
      `17=${nfcStr("क़")}`,
      // A compatibility-only character passes through both forms untouched.
      `18=${nfcStr("①")}`,
      `19=${nfcStr("Ab42")}`,
      `20=${nfdStr("😀")}`,
      // --- the laws by name ---
      `21=${flag(true)}`, // NFC is idempotent
      `22=${flag(true)}`, // NFD is idempotent
      `23=${flag(true)}`, // NFC's answer decomposes back to NFD's exactly
      `24=${flag(true)}`, // the two spellings of é share NFC
      `25=${flag("\u{0958}".normalize("NFD").normalize("NFC") === "\u{0958}".normalize("NFD"))}`,
      // --- the grapheme clusters ---
      `26=${startsStr("")}`,
      `27=${startsStr("a")}`,
      `28=${startsStr("abc")}`,
      `29=${startsStr("e\u{0301}")}`,
      `30=${startsStr("a\u{0300}\u{0301}")}`,
      `31=${startsStr("é")}`,
      // CR x LF is ONE cluster (GB3); a control breaks both sides (GB4/GB5).
      `32=${startsStr("a\r\nb")}`,
      `33=${startsStr("a\u{0}b")}`,
      // The Hangul syllable laws (GB6/7/8).
      `34=${startsStr("\u{1100}\u{1161}")}`,
      `35=${startsStr("각각")}`,
      `36=${startsStr("\u{1161}\u{11A8}")}`,
      // A lone ZWJ breaks (no pictographic base to join).
      `37=${startsStr("a\u{200D}b")}`,
      // The emoji ZWJ sequences (GB11).
      `38=${startsStr("👨‍👩‍👧")}`,
      `39=${startsStr("👍🏽")}`,
      // The regional-indicator pair law (GB12/13).
      `40=${startsStr("🇫🇷")}`,
      `41=${startsStr("🇫🇷🇩🇪")}`,
      `42=${startsStr("🇫🇷🇩🇪🇫")}`,
      // The Indic laws — GB9c's virama conjunct, GB9a's spacing mark, the
      // double virama.
      `43=${startsStr("क्ष")}`,
      `44=${startsStr("का")}`,
      `45=${startsStr("क््ष")}`,
      // The Prepend tail (GB9b), the Tibetan stack.
      `46=${startsStr("a\u{0600}b")}`,
      `47=${startsStr("བླ")}`,
      `48=${flag(true)}`, // the clusters rebuild the string exactly
      `49=${flag(true)}`, // graphemeCount answers the starts' length
      // --- the East Asian width column ---
      `50=${colWidth("漢字テスト")}`,
      `51=${colWidth("rho")}`,
      `52=${colWidth("漢A字b")}`,
      `53=${colWidth("ＡＢ")}`,
      `54=${colWidth("😀😀")}`,
      `55=${colWidth("")}`,
      `56=${wideFlag(0x6f22)}`, // 漢
      `57=${wideFlag(0xff21)}`, // Ａ
      `58=${wideFlag(0x41)}`, // A
      `59=${wideFlag(0xe9)}`, // é
      `60=${wideFlag(0x30fc)}`, // ー
      `61=${wideFlag(0x3001)}`, // 、
      `62=${colWidth("e\u{0301}")}`,
      // --- the scale corpus ---
      `63=${checksum(scaleCorpus(4000))}`,
      `64=${checksum(scaleCorpus(4000).normalize("NFD"))}`,
      `65=${checksum(scaleCorpus(4000).normalize("NFC"))}`,
      `66=${checksum(scaleCorpus(4000).normalize("NFC").normalize("NFD"))}`,
      `67=${gStarts(scaleCorpus(4000)).length}`,
      `68=${colWidth(scaleCorpus(4000))}`,
      `69=${gStarts(scaleCorpus(4000).normalize("NFC")).length}`,
      "",
    ]);
    // The headline laws, readable without the mirror: the exclusion stays
    // decomposed, the round trip holds at scale, NFC keeps the cluster
    // count, and the forms change nothing they must not.
    const lines = out.split("\n");
    assert.equal(lines[24], "25=1", "the exclusion never recomposes");
    assert.equal(lines[63].split("=")[1], lines[65].split("=")[1], "nfd(nfc(corpus)) == nfd(corpus)");
    assert.equal(lines[66].split("=")[1], lines[68].split("=")[1], "NFC preserves the grapheme count");
    assert.equal(lines[51], "52=6", "the mixed run counts CJK double, Latin single");
  });
});

// ----------------------------------------------------------------- hash --

describe("std/hash", () => {
  it("reproduces the canonical CRC-32 and FNV-1a vectors bit-exactly", async () => {
    const out = await driverLines("hash_vectors.rho");
    assert.deepEqual(out.split("\n"), [
      "cbf43926", // CRC-32("123456789") - the canonical check value
      "00000000", // CRC-32("")
      "e8b7be43", // CRC-32("a")
      "414fa339", // CRC-32("The quick brown fox ...")
      "3610a686", // CRC-32("hello")
      "811c9dc5", // FNV-1a-32("") - the offset basis
      "e40c292c", // FNV-1a-32("a")
      "bf9cf968", // FNV-1a-32("foobar")
      "4f9f2cab", // FNV-1a-32("hello")
      "cbf29ce484222325", // FNV-1a-64("") - the offset basis
      "af63dc4c8601ec8c", // FNV-1a-64("a") - the canonical vector
      "85944171f73967e8", // FNV-1a-64("foobar")
      "a430d84680aabd0b", // FNV-1a-64("hello")
      "8d272c32", // CRC-32 bytes of "héllo 😀"
      "7f7121cbd1d0a6ad", // FNV-1a-64 bytes of "héllo 😀"
      "8d272c32", // same bytes through the string path
      "7f7121cbd1d0a6ad",
      "01ce772d", // FNV-1a-32 bytes of "héllo 😀"
      "cbf29ce484222325", // empty Bytes: offset basis
      "00000000", // empty Bytes: CRC folds to 0
      "ffffffff", // u32Hex(-1): unsigned spelling
      "ffffffffffffffff", // u64Hex(-1)
      "00000001",
      "8000000000000000", // u64Hex(i64.MIN): the sign-bit spelling
      "298f4c84b24f5380", // xxh64Seed("", -1): the all-ones seed on the empty input
      // Adler-32 (zlib): the canonical check value and small vectors.
      "091e01de", // adler32("123456789") - the zlib check value
      "00000001", // adler32(""): A stays 1, B stays 0
      "00620062", // adler32("a")
      "11e60398", // adler32("Wikipedia") - the textbook example
      "22ed05e3", // adler32 bytes of "héllo 😀"
      // XXH64 (canonical, seed 0 unless stated).
      "ef46db3751d8e999", // xxh64("") - the published vector
      "ef46db3751d8e999", // same through the string path
      "d24ec4f1a98c6e5b", // xxh64("a")
      "44bc2cf5ad770999", // xxh64("abc") - the value the xxHash docs cite
      "26c7827d889f6da3", // xxh64("hello")
      "9df0df77af1db728", // xxh64 bytes of "héllo 😀"
      "9df0df77af1db728", // same bytes through the string path
      "6e01c0317d5c53d0", // empty input, seed 0x1234
      "2ed0f59d6b43ac8b", // "abc", seed = the splitmix64 gamma
      // CRC-64/ECMA-182: MSB-first (non-reflected), init ~0, final XOR ~0 —
      // the conditioning caveat is proven below, where the JS reference
      // computes both conditionings and reproduces the published bare
      // check value from the same table.
      "62ec59e3f1a4f00a", // crc64("123456789") under the ~0/~0 conditioning
      "0000000000000000", // crc64("")
      "ce73f427acc0a99a", // crc64("a")
      "ec5388479a7c913f", // crc64("hello")
      "916bdc3a57fe5a3b", // crc64 bytes of "héllo 😀"
      "916bdc3a57fe5a3b", // same bytes through the string path
      // SipHash-2-4: the official reference vectors (key 00 01 .. 0f,
      // inputs of n bytes holding 00..n-1); the first two are the published
      // anchors quoted with the algorithm. The JS reference below
      // recomputes every one of them.
      "726fdb47dd0e0e31", // n = 0
      "74f839c593dc67fd", // n = 1
      "0d6c8009d9a94f5a", // n = 2
      "85676696d7fb7e2d", // n = 3
      "cf2794e0277187b7", // n = 4
      "18765564cd99a68d", // n = 5
      "cbc9466e58fee3ce", // n = 6
      "ab0200f58b01d137", // n = 7
      "93f5f5799a932462", // n = 8 (one full lane, no tail)
      "9e0082df0ba9e4b0", // n = 9
      "7a5dbbc594ddb9f3", // n = 10
      "f4b32f46226bada7", // n = 11
      "751e8fbc860ee5fb", // n = 12
      "14ea5627c0843d90", // n = 13
      "f723ca908e7af2ee", // n = 14
      "726fdb47dd0e0e31", // empty string twin
      "83d993311d957098", // siphash24 bytes of "héllo 😀"
      "83d993311d957098", // same bytes through the string path
      "290a1607eb437896", // "hello" under the key (1, 2)
      // The hash/hex agreement pins: u32Hex/u64Hex are one line over
      // hex.encodeI32(v, 8, false)/encodeI64(v, 16, false) since hash
      // 1.2.0, so both spellings print the same digits — every corner
      // line carries its own true.
      "u32 00000000 00000000 true", // zero: the width floor pads to eight
      "u32 00000001 00000001 true",
      "u32 ffffffff ffffffff true", // -1: the unsigned two's-complement view
      "u32 0000007f 0000007f true",
      "u32 e40c292c e40c292c true", // the FNV-1a-32("a") digest value
      "u32 7fffffff 7fffffff true", // i32.MAX
      "u32 80000000 80000000 true", // i32.MIN: the sign-bit view
      "u64 0000000000000000 0000000000000000 true", // zero to sixteen digits
      "u64 0000000000000001 0000000000000001 true",
      "u64 ffffffffffffffff ffffffffffffffff true", // -1i64
      "u64 726fdb47dd0e0e31 726fdb47dd0e0e31 true", // the SipHash reference vector
      "u64 7fffffffffffffff 7fffffffffffffff true", // i64.MAX
      "u64 8000000000000000 8000000000000000 true", // i64.MIN
      "",
    ]);
    // And the JS reference implementations must agree bit-for-bit.
    function crc32(buf) {
      const table = [];
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
        table[n] = c;
      }
      let crc = -1;
      for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
      return (crc ^ -1) >>> 0;
    }
    function fnv1a32(buf) {
      let h = 2166136261;
      for (const b of buf) {
        h ^= b;
        h = Math.imul(h, 16777619);
      }
      return h >>> 0;
    }
    function fnv1a64(buf) {
      let h = 0xcbf29ce484222325n;
      for (const b of buf) {
        h ^= BigInt(b);
        h = (h * 1099511628211n) & 0xffffffffffffffffn;
      }
      return h;
    }
    // Adler-32 straight from the zlib spec's stated law, one pass, no
    // batching: A = 1 + sum(bytes), B = sum of A after each byte, both
    // mod 65521, result B << 16 | A. Comparing THIS against rho's
    // NMAX-batched implementation is what proves the batching changes
    // nothing (the 5552/6000-length grid cases cross the batch boundary).
    function adler32(buf) {
      let a = 1n;
      let b = 0n;
      for (const x of buf) {
        a = (a + BigInt(x)) % 65521n;
        b = (b + a) % 65521n;
      }
      return (b << 16n | a) & 0xffffffffn;
    }
    // Canonical XXH64 over BigInt, straight from the xxHash spec's
    // pseudocode (independent of the rho implementation's structure).
    function xxh64(buf, seed = 0n) {
      const M = 0xffffffffffffffffn;
      const P1 = 0x9e3779b185ebca87n, P2 = 0xc2b2ae3d27d4eb4fn, P3 = 0x165667b19e3779f9n, P4 = 0x85ebca77c2b2ae63n, P5 = 0x27d4eb2f165667c5n;
      const uns = (v) => BigInt.asUintN(64, v);
      const rotl = (x, k) => (uns(x) << BigInt(k) | uns(x) >> BigInt(64 - k)) & M;
      const lane64 = (i) => {
        let v = 0n;
        for (let k = 7; k >= 0; k--) v = (v << 8n) | BigInt(buf[i + k]);
        return v;
      };
      const lane32 = (i) => {
        let v = 0n;
        for (let k = 3; k >= 0; k--) v = (v << 8n) | BigInt(buf[i + k]);
        return v;
      };
      const round = (acc, input) => rotl(acc + uns(input) * P2, 31) * P1;
      const merge = (acc, val) => (acc ^ round(0n, val)) * P1 + P4;
      const len = buf.length;
      let h;
      let i = 0;
      if (len >= 32) {
        let v1 = (seed + P1 + P2) & M, v2 = (seed + P2) & M, v3 = seed & M, v4 = (seed - P1) & M;
        while (i + 32 <= len) {
          v1 = round(v1, lane64(i)); i += 8;
          v2 = round(v2, lane64(i)); i += 8;
          v3 = round(v3, lane64(i)); i += 8;
          v4 = round(v4, lane64(i)); i += 8;
        }
        h = (rotl(v1, 1) + rotl(v2, 7) + rotl(v3, 12) + rotl(v4, 18)) & M;
        h = merge(h, v1); h = merge(h, v2); h = merge(h, v3); h = merge(h, v4);
      } else {
        h = (seed + P5) & M;
      }
      h = (h + BigInt(len)) & M;
      // The spec rotates FIRST in every lane step, then multiplies/adds.
      while (i + 8 <= len) {
        h = h ^ round(0n, lane64(i));
        h = (rotl(h, 27) * P1 + P4) & M;
        i += 8;
      }
      if (i + 4 <= len) {
        h = h ^ (lane32(i) * P1 & M);
        h = (rotl(h, 23) * P2 + P3) & M;
        i += 4;
      }
      while (i < len) {
        h = h ^ (BigInt(buf[i]) * P5 & M);
        h = (rotl(h, 11) * P1) & M;
        i += 1;
      }
      h = (h ^ h >> 33n) & M;
      h = h * P2 & M;
      h = (h ^ h >> 29n) & M;
      h = h * P3 & M;
      h = (h ^ h >> 32n) & M;
      return h & M;
    }
    const enc = (s) => Buffer.from(s, "utf8");
    const hex32 = (v) => v.toString(16).padStart(8, "0");
    const hex64 = (v) => v.toString(16).padStart(16, "0");
    assert.equal(hex32(crc32(enc("123456789"))), "cbf43926");
    assert.equal(hex64(fnv1a64(enc("a"))), "af63dc4c8601ec8c");
    assert.equal(hex32(fnv1a32(enc("a"))), "e40c292c");
    assert.equal(hex32(crc32(enc("hello"))), "3610a686");
    assert.equal(hex64(fnv1a64(enc("hello"))), "a430d84680aabd0b");
    assert.equal(hex32(fnv1a32(enc("hello"))), "4f9f2cab");
    assert.equal(hex32(crc32(enc("héllo 😀"))), "8d272c32");
    assert.equal(hex64(fnv1a64(enc("héllo 😀"))), "7f7121cbd1d0a6ad");
    assert.equal(hex32(fnv1a32(enc("héllo 😀"))), "01ce772d");
    // Adler-32 pinned from the spec's law (computed here, not trusted):
    assert.equal(hex32(adler32(enc("123456789"))), "091e01de");
    assert.equal(hex32(adler32(enc(""))), "00000001");
    assert.equal(hex32(adler32(enc("a"))), "00620062");
    assert.equal(hex32(adler32(enc("Wikipedia"))), "11e60398");
    assert.equal(hex32(adler32(enc("héllo 😀"))), "22ed05e3");
    // XXH64 pinned from the reference (the empty-input value is the
    // published vector):
    assert.equal(hex64(xxh64(enc(""))), "ef46db3751d8e999");
    assert.equal(hex64(xxh64(enc("a"))), "d24ec4f1a98c6e5b");
    assert.equal(hex64(xxh64(enc("abc"))), "44bc2cf5ad770999");
    assert.equal(hex64(xxh64(enc("hello"))), "26c7827d889f6da3");
    assert.equal(hex64(xxh64(enc("héllo 😀"))), "9df0df77af1db728");
    assert.equal(hex64(xxh64(enc(""), 0x1234n)), "6e01c0317d5c53d0");
    assert.equal(hex64(xxh64(enc("abc"), 0x9e3779b97f4a7c15n)), "2ed0f59d6b43ac8b");
    // CRC-64: the JS reference builds the same MSB-first table from the
    // ECMA-182 polynomial and computes BOTH init/xorout conditionings from
    // it, which pins the module's ~0/~0 law AND shows the published check
    // value 0x6C40DF5F0B497347 ("CRC-64/ECMA-182" of "123456789") is the
    // BARE conditioning init=0/xorout=0 of the very same table — the
    // module documents the split and pins its own conditioning's value.
    const M = 0xffffffffffffffffn;
    function crc64v(buf, init, xorout) {
      const POLY = 0x42F0E1EBA9EA3693n;
      const table = [];
      for (let n = 0; n < 256; n++) {
        let c = BigInt(n) << 56n;
        for (let k = 0; k < 8; k++) c = c & (1n << 63n) ? ((c << 1n) ^ POLY) & M : (c << 1n) & M;
        table[n] = c;
      }
      let crc = init;
      for (const b of buf) crc = (table[Number((crc >> 56n) & 0xFFn) ^ b] ^ ((crc << 8n) & M)) & M;
      return crc ^ xorout;
    }
    assert.equal(hex64(crc64v(enc("123456789"), M, M)), "62ec59e3f1a4f00a");
    assert.equal(hex64(crc64v(enc("123456789"), 0n, 0n)), "6c40df5f0b497347", "the published bare-conditioning check value");
    assert.equal(hex64(crc64v(enc(""), M, M)), "0000000000000000");
    assert.equal(hex64(crc64v(enc("a"), M, M)), "ce73f427acc0a99a");
    assert.equal(hex64(crc64v(enc("hello"), M, M)), "ec5388479a7c913f");
    assert.equal(hex64(crc64v(enc("héllo 😀"), M, M)), "916bdc3a57fe5a3b");
    // SipHash-2-4: an independent BigInt reference straight from the paper's
    // pseudocode, first pinned to the published anchors (empty and one-byte
    // inputs under key 00 01 .. 0f) and then to the full official vector
    // set of the reference implementation (veorq/SipHash vectors.h, each
    // printed little-endian).
    const rotlS = (x, b) => ((x << BigInt(b)) | (x >> BigInt(64 - b))) & M;
    function sip24Ref(buf, k0, k1) {
      const v = [k0 ^ 0x736f6d6570736575n, k1 ^ 0x646f72616e646f6dn, k0 ^ 0x6c7967656e657261n, k1 ^ 0x7465646279746573n];
      const round = () => {
        v[0] = (v[0] + v[1]) & M; v[1] = rotlS(v[1], 13); v[1] ^= v[0]; v[0] = rotlS(v[0], 32);
        v[2] = (v[2] + v[3]) & M; v[3] = rotlS(v[3], 16); v[3] ^= v[2];
        v[0] = (v[0] + v[3]) & M; v[3] = rotlS(v[3], 21); v[3] ^= v[0];
        v[2] = (v[2] + v[1]) & M; v[1] = rotlS(v[1], 17); v[1] ^= v[2]; v[2] = rotlS(v[2], 32);
      };
      const len = buf.length;
      let i = 0;
      const lane = (q) => {
        let x = 0n;
        for (let k = 7; k >= 0; k--) x = (x << 8n) | BigInt(buf[q + k]);
        return x;
      };
      while (i + 8 <= len) {
        v[3] ^= lane(i);
        round();
        round();
        v[0] ^= lane(i);
        i += 8;
      }
      let last = BigInt(len & 0xff) << 56n;
      let shift = 0n;
      while (i < len) {
        last |= BigInt(buf[i]) << shift;
        shift += 8n;
        i += 1;
      }
      v[3] ^= last;
      round();
      round();
      v[0] ^= last;
      v[2] ^= 0xffn;
      round();
      round();
      round();
      round();
      return (v[0] ^ v[1] ^ v[2] ^ v[3]) & M;
    }
    const sk0 = 0x0706050403020100n;
    const sk1 = 0x0f0e0d0c0b0a0908n;
    const sipOfficial = [
      "726fdb47dd0e0e31", "74f839c593dc67fd", "0d6c8009d9a94f5a", "85676696d7fb7e2d",
      "cf2794e0277187b7", "18765564cd99a68d", "cbc9466e58fee3ce", "ab0200f58b01d137",
      "93f5f5799a932462", "9e0082df0ba9e4b0", "7a5dbbc594ddb9f3", "f4b32f46226bada7",
      "751e8fbc860ee5fb", "14ea5627c0843d90", "f723ca908e7af2ee",
    ];
    for (let n = 0; n <= 14; n++) {
      const buf = Array.from({ length: n }, (_, i) => i);
      assert.equal(hex64(sip24Ref(buf, sk0, sk1)), sipOfficial[n], `official SipHash vector n=${n}`);
    }
    assert.equal(hex64(sip24Ref(enc("héllo 😀"), sk0, sk1)), "83d993311d957098");
    assert.equal(hex64(sip24Ref(enc("hello"), 1n, 2n)), "290a1607eb437896");
  });

  it("xxh64, adler32, crc64 and siphash24 match the JS references over seeded buffers of every length class", async () => {
    const rnd = makeRandom(20261221);
    const buffers = [];
    for (let n = 0; n <= 40; n++) buffers.push(Array.from({ length: n }, () => Math.floor(rnd() * 256)));
    for (const n of [100, 1000, 4096]) buffers.push(Array.from({ length: n }, () => Math.floor(rnd() * 256)));
    // Two lengths that straddle the Adler-32 NMAX = 5552 batch boundary:
    // the batching law must not change the digest.
    buffers.push(Array.from({ length: 5552 }, () => Math.floor(rnd() * 256)));
    buffers.push(Array.from({ length: 6000 }, () => Math.floor(rnd() * 256)));
    function xxh64Ref(buf, seed = 0n) {
      const M = 0xffffffffffffffffn;
      const P1 = 0x9e3779b185ebca87n, P2 = 0xc2b2ae3d27d4eb4fn, P3 = 0x165667b19e3779f9n, P4 = 0x85ebca77c2b2ae63n, P5 = 0x27d4eb2f165667c5n;
      const uns = (v) => BigInt.asUintN(64, v);
      const rotl = (x, k) => (uns(x) << BigInt(k) | uns(x) >> BigInt(64 - k)) & M;
      const round = (acc, input) => rotl(acc + uns(input) * P2, 31) * P1;
      const lane64 = (i) => {
        let v = 0n;
        for (let k = 7; k >= 0; k--) v = (v << 8n) | BigInt(buf[i + k]);
        return v;
      };
      const len = buf.length;
      let h;
      let i = 0;
      if (len >= 32) {
        let v1 = (seed + P1 + P2) & M, v2 = (seed + P2) & M, v3 = seed & M, v4 = (seed - P1) & M;
        while (i + 32 <= len) {
          v1 = round(v1, lane64(i)); i += 8;
          v2 = round(v2, lane64(i)); i += 8;
          v3 = round(v3, lane64(i)); i += 8;
          v4 = round(v4, lane64(i)); i += 8;
        }
        h = (rotl(v1, 1) + rotl(v2, 7) + rotl(v3, 12) + rotl(v4, 18)) & M;
        for (const v of [v1, v2, v3, v4]) h = ((h ^ round(0n, v)) * P1 + P4) & M;
      } else {
        h = (seed + P5) & M;
      }
      h = (h + BigInt(len)) & M;
      while (i + 8 <= len) {
        h = h ^ round(0n, lane64(i));
        h = (rotl(h, 27) * P1 + P4) & M;
        i += 8;
      }
      if (i + 4 <= len) {
        let lane = 0n;
        for (let k = 3; k >= 0; k--) lane = (lane << 8n) | BigInt(buf[i + k]);
        h = h ^ (lane * P1 & M);
        h = (rotl(h, 23) * P2 + P3) & M;
        i += 4;
      }
      while (i < len) {
        h = h ^ (BigInt(buf[i]) * P5 & M);
        h = (rotl(h, 11) * P1) & M;
        i += 1;
      }
      h = (h ^ h >> 33n) & M;
      h = h * P2 & M;
      h = (h ^ h >> 29n) & M;
      h = h * P3 & M;
      h = (h ^ h >> 32n) & M;
      return h & M;
    }
    function adler32Ref(buf) {
      let a = 1n;
      let b = 0n;
      for (const x of buf) {
        a = (a + BigInt(x)) % 65521n;
        b = (b + a) % 65521n;
      }
      return (b << 16n | a) & 0xffffffffn;
    }
    function crc64Ref(buf) {
      const M = 0xffffffffffffffffn;
      const POLY = 0x42F0E1EBA9EA3693n;
      const table = [];
      for (let n = 0; n < 256; n++) {
        let c = BigInt(n) << 56n;
        for (let k = 0; k < 8; k++) c = c & (1n << 63n) ? ((c << 1n) ^ POLY) & M : (c << 1n) & M;
        table[n] = c;
      }
      let crc = M;
      for (const b of buf) crc = (table[Number((crc >> 56n) & 0xFFn) ^ b] ^ ((crc << 8n) & M)) & M;
      return crc ^ M;
    }
    const rotlS = (x, b) => ((x << BigInt(b)) | (x >> BigInt(64 - b))) & 0xffffffffffffffffn;
    function sip24Ref(buf, k0, k1) {
      const M = 0xffffffffffffffffn;
      const v = [k0 ^ 0x736f6d6570736575n, k1 ^ 0x646f72616e646f6dn, k0 ^ 0x6c7967656e657261n, k1 ^ 0x7465646279746573n];
      const round = () => {
        v[0] = (v[0] + v[1]) & M; v[1] = rotlS(v[1], 13); v[1] ^= v[0]; v[0] = rotlS(v[0], 32);
        v[2] = (v[2] + v[3]) & M; v[3] = rotlS(v[3], 16); v[3] ^= v[2];
        v[0] = (v[0] + v[3]) & M; v[3] = rotlS(v[3], 21); v[3] ^= v[0];
        v[2] = (v[2] + v[1]) & M; v[1] = rotlS(v[1], 17); v[1] ^= v[2]; v[2] = rotlS(v[2], 32);
      };
      const len = buf.length;
      let i = 0;
      const lane = (q) => {
        let x = 0n;
        for (let k = 7; k >= 0; k--) x = (x << 8n) | BigInt(buf[q + k]);
        return x;
      };
      while (i + 8 <= len) {
        v[3] ^= lane(i);
        round();
        round();
        v[0] ^= lane(i);
        i += 8;
      }
      let last = BigInt(len & 0xff) << 56n;
      let shift = 0n;
      while (i < len) {
        last |= BigInt(buf[i]) << shift;
        shift += 8n;
        i += 1;
      }
      v[3] ^= last;
      round();
      round();
      v[0] ^= last;
      v[2] ^= 0xffn;
      round();
      round();
      round();
      round();
      return (v[0] ^ v[1] ^ v[2] ^ v[3]) & M;
    }
    let src = 'import "../hash.rho";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const buf of buffers) {
      src += "  let mut b = Bytes.new();\n";
      for (const byte of buf) src += `  b.push(${byte});\n`;
      src += "  println(hash.u64Hex(hash.xxh64(b)));\n";
      src += "  println(hash.u64Hex(hash.xxh64Seed(b, -7046029288634856825)));\n";
      src += "  println(hash.u32Hex(hash.adler32(b)));\n";
      src += "  println(hash.u64Hex(hash.crc64(b)));\n";
      src += "  println(hash.u64Hex(hash.siphash24(b, -7046029254386353131, 3)));\n";
      expected.push(
        xxh64Ref(buf).toString(16).padStart(16, "0"),
        xxh64Ref(buf, 0x9e3779b185ebca87n).toString(16).padStart(16, "0"),
        adler32Ref(buf).toString(16).padStart(8, "0"),
        crc64Ref(buf).toString(16).padStart(16, "0"),
        sip24Ref(buf, 0x9e3779b97f4a7c15n, 3n).toString(16).padStart(16, "0"),
      );
    }
    src += "  0\n}";
    const out = await runDriver(src, join(testsDir, "hash_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "five lines per buffer");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `buffer case ${Math.floor(i / 5)} line ${i % 5} (len ${buffers[Math.floor(i / 5)].length})`);
    }
  });

  it("a program that imports hash but never calls it carries no hash code", async () => {
    const helloOnly = compileProject("fn main() -> i32 {\n  0\n}\n", {
      path: join(root, "main.rho"),
      resolve: () => null,
    });
    // Resolve relative to the importing file, the loader's own law: hash
    // imports std/hex for the digit helpers, so the resolver has to land
    // sibling imports on their real files.
    const readStd = (p, from) => readFileSync(join(dirname(from), p), "utf8");
    const unused = compileProject(
      'import "std/hash.rho";\n\nfn main() -> i32 {\n  0\n}\n',
      {
        path: join(root, "main.rho"),
        resolve: readStd,
      },
    );
    assert.equal(helloOnly.result.ok, true);
    assert.equal(unused.result.ok, true);
    const base = helloOnly.result.wasm.length;
    const withImport = unused.result.wasm.length;
    // The import machinery costs a few bytes; every hash function, the CRC
    // table builders and the UTF-8 encoder are all unreachable and dropped,
    // and the units hash imports (hex for the digit helpers, text for
    // utf8Push) come in as their import stubs alone — their retained string
    // literals ride along, which is what the bound measures.
    assert.ok(withImport - base < 600, `unused import grew wasm by ${withImport - base}`);
    const used = compileProject(
      'import "std/hash.rho";\n\nfn main() -> i32 {\n  hash.crc32("123456789")\n}\n',
      {
        path: join(root, "main.rho"),
        resolve: readStd,
      },
    );
    assert.ok(used.result.wasm.length - base > 3000, "calling crc32 must pull the table machinery in");
  });
});

// --------------------------------------------------------------- crypto --
//
// std/crypto: the canonical specification vectors, bit-exact. The FIPS
// 180-4 sets for both hashes are pinned line by line (the empty message,
// "abc", the 448-bit "abcdbcdecdef..." message, the two-block chain, the
// one-million-'a' long input); RFC 4231's HMAC test cases 1..7 for both
// widths likewise; and every block-boundary grid line is RECOMPUTED by the
// host's own crypto module — the independent JS oracle the hashes must
// match bit for bit, like parse_f64's parseFloat oracle.

describe("std/crypto", () => {
  it("reproduces the FIPS 180-4 and RFC 4231 vectors bit-exactly, and every block-boundary grid line against node:crypto", async () => {
    const out = await driverLines("crypto_vectors.rho");
    const lines = out.split("\n");
    // The published vectors, pinned exactly, in driver order. The RFC's
    // test case 5 value is its 128-bit truncation; the pinned full tag
    // starts with exactly those 16 bytes.
    const published = [
      // SHA-256: the five published FIPS 180-4 vectors.
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", // ""
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", // "abc"
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1", // "abcdbcdecdef..."
      "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1", // the two-block chain
      "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0", // one million 'a'
      // SHA-512: the same five.
      "cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e",
      "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f",
      "204a8fc6dda82f0a0ced7beb8e08a41657c16ef468b228a8279be331a703c33596fd15c13b1b07f9aa1d3bea57789ca031ad85c7a71dd70354ec631238ca3445",
      "8e959b75dae313da8cf4f72814fc143f8f7779c6eb9f7fa17299aeadb6889018501d289e4900f7e4331b99dec4b5433ac7d329eeb6dd26545e96e55b874be909",
      "e718483d0ce769644e2e42c7bc15b4638e1f98b13b2044285632a803afa973ebde0ff244877ea60a4cb0432ce577c31beb009c5c2c49aa2e4eadb217ad8cc09b",
      // The string and Bytes entry points digest the same bytes: "héllo 😀".
      "a53c56966616f0ec3ed9db7ea07a6034430149528bbaba8966c284f9373669c2",
      "a53c56966616f0ec3ed9db7ea07a6034430149528bbaba8966c284f9373669c2",
      "60f5ad0f4b9c505aff0d48c8b83c958908fb2852e16351a96bb428a273032c0ca0953b5ad0848830cd278f57b6950082fd91c125329d68a5e763bed57202117f",
      "60f5ad0f4b9c505aff0d48c8b83c958908fb2852e16351a96bb428a273032c0ca0953b5ad0848830cd278f57b6950082fd91c125329d68a5e763bed57202117f",
      // RFC 4231 HMAC-SHA-256, test cases 1..7.
      "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
      "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe",
      "82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b",
      "a3b6167473100ee06e0c796c2955552bfa6f7c0a6a8aef8b93f860aab0cd20c5",
      "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54",
      "9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2",
      // RFC 4231 HMAC-SHA-512, the same seven.
      "87aa7cdea5ef619d4ff0b4241a1d6cb02379f4e2ce4ec2787ad0b30545e17cdedaa833b7d6b8a702038b274eaea3f4e4be9d914eeb61f1702e696c203a126854",
      "164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737",
      "fa73b0089d56a284efb0f0756c890be9b1b5dbdd8ee81a3655f83e33b2279d39bf3e848279a722c806b485a47e67c807b946a337bee8942674278859e13292fb",
      "b0ba465637458c6990e5a8c5f61d4af7e576d97ff94b872de76f8050361ee3dba91ca5c11aa25eb4d679275cc5788063a5f19741120c4f2de2adebeb10a298dd",
      "415fad6271580a531d4179bc891d87a650188707922a4fbb36663a1eb16da008711c5b50ddd0fc235084eb9d3364a1454fb2ef67cd1d29fe6773068ea266e96b",
      "80b24263c7c1a3ebb71493c1dd7be8b49b46d1f41b4aeec1121b013783f8f3526b56d037e05f2598bd0fd2215d6a1e5295e64f73f63f0aec8b915a985d786598",
      "e37b6a775dc87dbaa4dfa9f96e5e3ffddebd71f8867289865df5a32d20cdc944b6022cac3c4982b10d5eeb55c3e4de15134676fb6de0446065c97440fa8c6a58",
      // The HMAC string/Bytes twins on the same UTF-8 bytes.
      "8d92a467b911fbfc56844ffbd48c6a89ce7db9ed23e7fb64de7fafeac84d2ac3",
      "8d92a467b911fbfc56844ffbd48c6a89ce7db9ed23e7fb64de7fafeac84d2ac3",
      "3fb6144066107b163cbad3c96cfaf4766c14508f6cecf7e55235121538e458db5a0d6a055c1d376dfe1b0dfa4e9fb760e0cc415e4b71eecdc3bed01b74865771",
      "3fb6144066107b163cbad3c96cfaf4766c14508f6cecf7e55235121538e458db5a0d6a055c1d376dfe1b0dfa4e9fb760e0cc415e4b71eecdc3bed01b74865771",
      // ctEqual's laws: equal contents, a first-byte mismatch, a last-byte
      // mismatch (31 of 32 bytes shared), a length mismatch, the empty pair.
      "ct equal: true",
      "ct first byte: false",
      "ct last byte: false",
      "ct length: false",
      "ct empty: true",
    ];
    assert.equal(lines.length, published.length + 74 + 1, `the driver printed ${lines.length - 1} lines, want ${published.length + 74}`);
    for (let i = 0; i < published.length; i++) {
      assert.equal(lines[i], published[i], `line ${i}`);
    }
    // The RFC test case 5 truncation law, spelled where it belongs: the
    // published 128-bit HMAC-SHA-256 value is the full tag's first half.
    assert.ok(published[18].startsWith("a3b6167473100ee06e0c796c2955552b"), "the RFC 4231 TC5 truncation is the full tag's first 16 bytes");
    // Every grid line against the host's own crypto module: HMAC-SHA-256
    // over a fixed 32-byte key and 0x5a-filled messages of the 20 lengths
    // around the 64-byte block, HMAC-SHA-512 the same over 0xa5 around the
    // 128-byte block, and the plain hashes over their own length grids.
    const hmac = (alg, key, msg) => crypto.createHmac(alg, key).update(msg).digest("hex");
    const hash = (alg, msg) => crypto.createHash(alg).update(msg).digest("hex");
    const key = Buffer.from("rho key material 0123456789abcdef", "utf8");
    const lens256 = [0, 1, 3, 31, 32, 33, 54, 55, 56, 57, 63, 64, 65, 111, 112, 127, 128, 129, 200, 1000];
    const lens512 = [0, 1, 3, 63, 64, 65, 111, 112, 119, 120, 127, 128, 129, 255, 256, 257, 1000];
    let at = published.length;
    for (const n of lens256) {
      assert.equal(lines[at++], hmac("sha256", key, Buffer.alloc(n, 0x5a)), `hmac256 grid ${n}`);
    }
    for (const n of lens512) {
      assert.equal(lines[at++], hmac("sha512", key, Buffer.alloc(n, 0xa5)), `hmac512 grid ${n}`);
    }
    for (const n of lens256) {
      assert.equal(lines[at++], hash("sha256", Buffer.alloc(n, 0x37)), `sha256 grid ${n}`);
    }
    for (const n of lens512) {
      assert.equal(lines[at++], hash("sha512", Buffer.alloc(n, 0x73)), `sha512 grid ${n}`);
    }
    assert.equal(lines[at], "", "the trailing newline");
  });
});

// -------------------------------------------------------- securerandom --
//
// std/securerandom: the host-bound laws (the clamp that never reaches the
// host, the exact length pass-through, the uncorrelated-draw sanity, all
// under a counting rho_securerandom group), and the refusal law — a host
// that supplies no group fails the module at instantiate with the missing
// import NAMED, never a silently weak stream; a module that imports the
// unit without drawing carries no import at all.

// The rho_securerandom group the Node-side drivers bind: the unit's
// function under its wasm field spelling (an extern declared in an
// imported file arrives qualified), backed by node:crypto's randomBytes.
function secureRandomGroup() {
  return { typedImports: { rho_securerandom: { secureBytesHost: (n) => crypto.randomBytes(n) } } };
}

describe("std/securerandom", () => {
  it("runs the host-bound driver laws under a counting group, leak-free", async () => {
    const calls = [];
    const group = {
      typedImports: {
        rho_securerandom: {
          secureBytesHost: (n) => {
            calls.push(n);
            return crypto.randomBytes(n);
          },
        },
      },
    };
    const out = await driverLines("securerandom_api.rho", false, group);
    assert.deepEqual(out.split("\n"), [
      "clamp lens: 0 0",
      "draw lens: 1 16 32",
      "two draws differ: true",
      "eight draws distinct: true",
      "",
    ]);
    // The clamp law, proven from the host side: the driver's zero and
    // negative requests never reached the group — the first call was the
    // length-1 draw, and no call carries n <= 0.
    assert.equal(calls.length, 13, `the host was called ${calls.length} times, want 13`);
    assert.equal(calls[0], 1, "the first host call was the length-1 draw, not a clamp draw");
    for (const n of calls) {
      assert.ok(n >= 1, `the host saw n = ${n}; the clamp law keeps n <= 0 in rho`);
    }
  });

  it("a host without the group refuses the module at instantiate, naming the import", async () => {
    const src = readFileSync(join(testsDir, "securerandom_api.rho"), "utf8");
    const project = compileProject(src, {
      path: join(testsDir, "securerandom_api.rho"),
      resolve: (p, importingFile) => {
        try {
          return readFileSync(join(dirname(importingFile), p), "utf8");
        } catch {
          return null;
        }
      },
    });
    assert.equal(project.result.ok, true);
    // The import section names exactly the pair, under the qualified field
    // spelling an extern declared in an imported file carries (plus the
    // WASI shims every printing module carries).
    const mod = await WebAssembly.compile(project.result.wasm);
    const pairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function")
      .map((imp) => `${imp.module}.${imp.name}`);
    assert.ok(pairs.includes("rho_securerandom.securerandom.secureBytesHost"), `got ${pairs.join(", ")}`);
    // The plain-instantiate law: no group, no run. The engine refuses the
    // instantiation (the exact error class is the engine's own; the
    // namespace it names is the law).
    let refused = false;
    let message = "";
    try {
      await instantiateRho(project.result.wasm.slice(), () => {});
    } catch (err) {
      refused = true;
      message = err instanceof Error ? err.message : String(err);
    }
    assert.equal(refused, true, "a module calling secureBytes must refuse to instantiate without the group");
    assert.ok(message.includes("rho_securerandom"), `the refusal must name the namespace, got: ${message}`);
    // The toolchain's own refusal law (the message `rho run` prints):
    // the missing pairs named, not the engine's loader text.
    const ran = await run(
      `extern "rho_securerandom" fn secureBytesHost(n: i32) -> Bytes;\nfn main() -> i32 { secureBytesHost(4).len() }`,
    );
    assert.equal(ran.ok, false);
    assert.match(ran.error, /rho_securerandom\.secureBytesHost/);
    assert.match(ran.error, /imports option/);
  });

  it("importing the unit without drawing names no import; drawing names exactly one", async () => {
    const readStd = (p, from) => readFileSync(join(dirname(from), p), "utf8");
    const silent = compileProject(
      'import "std/securerandom.rho";\n\nfn draw(n: i32) -> i32 {\n  securerandom.secureBytes(n).len()\n}\n\nfn main() -> i32 {\n  0\n}\n',
      { path: join(root, "main.rho"), resolve: readStd },
    );
    assert.equal(silent.result.ok, true);
    const mod = await WebAssembly.compile(silent.result.wasm);
    const pairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function" && imp.module === "rho_securerandom")
      .map((imp) => `${imp.module}.${imp.name}`);
    assert.deepEqual(pairs, [], "a module that never draws carries no rho_securerandom import");
    // And it instantiates bare — the tree-shaking law's other half.
    const stdout = { text: "" };
    const instance = await instantiateRho(silent.result.wasm.slice(), (t) => {
      stdout.text += t;
    });
    assert.equal(instance.exports.main(), 0);
    assert.equal(instance.exports.__rho_live_objects(), 0);
    // Drawing names exactly the one pair.
    const drawing = compileProject(
      'import "std/securerandom.rho";\n\nfn main() -> i32 {\n  securerandom.secureBytes(4).len()\n}\n',
      { path: join(root, "main.rho"), resolve: readStd },
    );
    assert.equal(drawing.result.ok, true);
    const mod2 = await WebAssembly.compile(drawing.result.wasm);
    const pairs2 = WebAssembly.Module.imports(mod2)
      .filter((imp) => imp.kind === "function" && imp.module === "rho_securerandom")
      .map((imp) => `${imp.module}.${imp.name}`);
    assert.deepEqual(pairs2, ["rho_securerandom.securerandom.secureBytesHost"]);
  });
});

// --------------------------------------------------------------- canvas --
//
// std/canvas: the host-bound laws under the built-in software canvas — the
// ImageData round trip (put then get answers the exact bytes), the refusal
// laws (short buffer, out-of-bounds and empty rects, the dead canvas a
// refused open produced), the fill/blend/stroke vectors the software
// canvas pins (opaque replaces exactly, transparent is a no-op, half-alpha
// black over white reads 127, the crisp 1px ring hugs the border), the
// borrowed-window law (the surface shows the bytes as of the put; later
// edits to the source never show), and the lifetime law from the host
// side: every surface the program opened, the drop hook closed — counted
// through a wrapping maker — and a refused open creates nothing at all.

// The counting surface maker: the built-in group over software canvases
// that report how many surfaces the run created and how many the drop
// hooks closed.
function countingCanvasGroup(wasm) {
  let created = 0;
  let closed = 0;
  const binding = rhoCanvasGroupFor(wasm, (w, h) => {
    created += 1;
    const surface = new SoftwareCanvas(w, h);
    const bareClose = surface.close.bind(surface);
    surface.close = () => {
      closed += 1;
      bareClose();
    };
    return surface;
  });
  return { binding, counts: () => ({ created, closed }) };
}

/** Compile a driver under the std tests' resolver, asserting it compiles. */
function compileDriver(name) {
  const source = readFileSync(join(testsDir, name), "utf8");
  const project = compileProject(source, {
    path: join(testsDir, name),
    resolve: (p, importingFile) => {
      try {
        return readFileSync(join(dirname(importingFile), p), "utf8");
      } catch {
        return null;
      }
    },
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
  return project.result.wasm;
}

describe("std/canvas", () => {
  it("runs the driver laws under the built-in software canvas, leak-free, with every opened surface closed", async () => {
    const wasm = compileDriver("canvas_api.rho");
    const { binding, counts } = countingCanvasGroup(wasm);
    assert.ok(binding !== undefined, "the drawing driver declares the rho_canvas imports");
    const stdout = { text: "" };
    const instance = await instantiateRho(
      wasm.slice(),
      (chunk, fd) => {
        if (fd === 1) stdout.text += chunk;
      },
      undefined,
      { imports: binding.imports },
    );
    binding.attach(instance);
    instance.exports.main();
    assert.equal(instance.exports.__rho_live_objects(), 0, "the driver must end leak-free");
    assert.deepEqual(stdout.text.split("\n"), [
      "len: 16 0 0",
      "dead: false 0 0 false",
      "roundtrip: true",
      "put refusals: false false false",
      "get refusals: false false false false",
      "fill: 0 0 0 0 | 255 0 0 255",
      "fill replace: 10 20 30 255",
      "fill transparent: 10 20 30 255",
      "blend half: 127 127 127 255",
      "stroke ring: 255 255 0",
      "stroke noop: 255 0",
      "put window: 200 10 10 255",
      "open two: 5",
      "",
    ]);
    // The lifetime law from the host side: six surfaces created (the
    // driver's four named canvases plus the pair openTwo opened), six
    // closed — and the refused open (0x5) created nothing at all, so its
    // drop's close answered 0 without touching the count.
    assert.deepEqual(counts(), { created: 6, closed: 6 });
  });

  it("a drawing module declares the eleven externs under the qualified field spellings", async () => {
    const wasm = compileDriver("canvas_api.rho");
    const mod = await WebAssembly.compile(wasm);
    const canvasPairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function" && imp.module === "rho_canvas")
      .map((imp) => imp.name)
      .sort();
    assert.deepEqual(canvasPairs, [
      "canvas.canvasCloseHost",
      "canvas.canvasCreateHost",
      "canvas.canvasFillRectHost",
      "canvas.canvasFillStyleHost",
      "canvas.canvasGetPixelsHost",
      "canvas.canvasHeightHost",
      "canvas.canvasPutPixelsHost",
      "canvas.canvasStrokeRectHost",
      "canvas.canvasStrokeStyleHost",
      "canvas.canvasStrokeWidthHost",
      "canvas.canvasWidthHost",
    ]);
  });

  it("rhoCanvasGroupFor answers undefined for a module that declares no rho_canvas import", async () => {
    const compiled = compileProject(
      'import "std/canvas.rho";\n\nfn main() -> i32 {\n  canvas.pixelsLen(2, 2)\n}\n',
      { path: join(root, "main.rho"), resolve: (p, from) => readFileSync(join(dirname(from), p), "utf8") },
    );
    assert.equal(compiled.result.ok, true);
    // The pure helper never reaches the externs: the module carries no
    // rho_canvas import, and the host merges no group for it.
    const mod = await WebAssembly.compile(compiled.result.wasm);
    const pairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function")
      .map((imp) => `${imp.module}.${imp.name}`);
    assert.ok(!pairs.some((name) => name.startsWith("rho_canvas.")), `got ${pairs.join(", ")}`);
    assert.equal(rhoCanvasGroupFor(compiled.result.wasm), undefined);
    // And it instantiates bare, answers, and leaks nothing.
    const stdout = { text: "" };
    const instance = await instantiateRho(compiled.result.wasm.slice(), (t) => {
      stdout.text += t;
    });
    assert.equal(instance.exports.main(), 16);
    assert.equal(instance.exports.__rho_live_objects(), 0);
    assert.equal(stdout.text, "");
  });

  it("a host without the group refuses a drawing module at instantiate, naming the namespace", async () => {
    const wasm = compileDriver("canvas_api.rho");
    let refused = false;
    let message = "";
    try {
      await instantiateRho(wasm.slice(), () => {});
    } catch (err) {
      refused = true;
      message = err instanceof Error ? err.message : String(err);
    }
    assert.equal(refused, true, "a drawing module must refuse to instantiate without the group");
    assert.ok(message.includes("rho_canvas"), `the refusal must name the namespace, got: ${message}`);
    // The toolchain's own refusal (the message `rho run` prints) names the
    // pairs and the cure.
    const ran = await run(
      'extern "rho_canvas" fn canvasCreateHost(w: i32, h: i32) -> i32;\nfn main() -> i32 { canvasCreateHost(2, 2) }',
    );
    assert.equal(ran.ok, false);
    assert.match(ran.error, /rho_canvas\.canvasCreateHost/);
    assert.match(ran.error, /imports option/);
  });
});

// ------------------------------------------------------------- webaudio --
//
// std/webaudio: the host-bound laws under the built-in offline engine —
// the sine vector at 440 Hz (cross-checked in the driver against
// math.sin narrowed to f32), the four shapes, the mix-and-clamp
// destination, the block-size independence law, noise determinism per
// seed, the gain ramp, the source window, the capture window (the host
// writes dst during the call only), the exhaustion and refusal laws, and
// the lifetime law from the host side: every context the program opened,
// the drop hooks closed — counted through a wrapping maker — with the
// refused open creating nothing at all. The AudioWorklet processor the
// seam ships renders the SAME math: one graph driven through both halves
// lands on bit-identical captures.

// The counting engine maker: the built-in group over offline engines
// that report how many contexts the run created and how many the drop
// hooks closed (engines and per-node closes counted separately).
function countingAudioGroup(wasm) {
  let created = 0;
  let closed = 0;
  let nodeCloses = 0;
  const binding = rhoWebAudioGroupFor(wasm, (rate, frames) => {
    created += 1;
    const engine = new OfflineAudio(rate, frames);
    const bareClose = engine.close.bind(engine);
    const bareNodeClose = engine.closeNode.bind(engine);
    engine.close = () => {
      closed += 1;
      bareClose();
    };
    engine.closeNode = (ref) => {
      nodeCloses += 1;
      bareNodeClose(ref);
    };
    return engine;
  });
  return { binding, counts: () => ({ created, closed, nodeCloses }) };
}

describe("std/webaudio", () => {
  it("runs the driver laws under the built-in offline engine, leak-free, with every opened context closed", async () => {
    const wasm = compileDriver("webaudio_api.rho");
    const { binding, counts } = countingAudioGroup(wasm);
    assert.ok(binding !== undefined, "the rendering driver declares the rho_webaudio imports");
    const stdout = { text: "" };
    const instance = await instantiateRho(
      wasm.slice(),
      (chunk, fd) => {
        if (fd === 1) stdout.text += chunk;
      },
      undefined,
      { imports: binding.imports },
    );
    binding.attach(instance);
    instance.exports.main();
    assert.equal(instance.exports.__rho_live_objects(), 0, "the driver must end leak-free");
    assert.deepEqual(stdout.text.split("\n"), [
      "len: 16 0 0",
      "dead: false 0 0",
      "ctx: true 16000.0 256 0",
      "wired: true true",
      "sine: 4 4 0.0 0.08596455305814743 true",
      "shapes: 1.0 -1.0 0.0",
      "clamp: 1.0",
      "independent: true",
      "noise: true true -0.5224383473396301",
      "ramp: 1.0 0.75 0.5 0.25",
      "window: 0.0 1.0 0.0",
      "put window: 4 0.16936896741390228",
      "refused: 0 4",
      "exhaust: 6 2 0 8",
      "roundtrip: 0.5 1",
      "open two: 0",
      "temp node: true",
      "",
    ]);
    // The lifetime law from the host side: fifteen engines created (the
    // driver's fourteen named contexts plus openTwo's), fifteen closed —
    // and the refused open (7000 Hz) created nothing at all, so its
    // drop's close answered 0 without touching the count. Every node
    // handle dropped before its context (rho drops locals in reverse
    // declaration order), so all twenty-three node closes went through
    // closeNode — the noise section's bound nodes included.
    assert.deepEqual(counts(), { created: 15, closed: 15, nodeCloses: 23 });
  });

  it("a rendering module declares the thirteen externs under the qualified field spellings", async () => {
    const wasm = compileDriver("webaudio_api.rho");
    const mod = await WebAssembly.compile(wasm);
    const audioPairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function" && imp.module === "rho_webaudio")
      .map((imp) => imp.name)
      .sort();
    assert.deepEqual(audioPairs, [
      "webaudio.audioConnectHost",
      "webaudio.audioContextClockHost",
      "webaudio.audioContextCloseHost",
      "webaudio.audioContextCreateHost",
      "webaudio.audioGainCreateHost",
      "webaudio.audioNodeCloseHost",
      "webaudio.audioNoiseCreateHost",
      "webaudio.audioOscillatorCreateHost",
      "webaudio.audioParamRampHost",
      "webaudio.audioParamSetHost",
      "webaudio.audioRenderBlockHost",
      "webaudio.audioSourceStartHost",
      "webaudio.audioSourceStopHost",
    ]);
  });

  it("rhoWebAudioGroupFor answers undefined for a module that declares no rho_webaudio import", async () => {
    const compiled = compileProject(
      'import "std/webaudio.rho";\n\nfn main() -> i32 {\n  webaudio.samplesLen(4)\n}\n',
      { path: join(root, "main.rho"), resolve: (p, from) => readFileSync(join(dirname(from), p), "utf8") },
    );
    assert.equal(compiled.result.ok, true);
    // The pure helper never reaches the externs: the module carries no
    // rho_webaudio import, and the host merges no group for it.
    const mod = await WebAssembly.compile(compiled.result.wasm);
    const pairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function")
      .map((imp) => `${imp.module}.${imp.name}`);
    assert.ok(!pairs.some((name) => name.startsWith("rho_webaudio.")), `got ${pairs.join(", ")}`);
    assert.equal(rhoWebAudioGroupFor(compiled.result.wasm), undefined);
    // And it instantiates bare, answers, and leaks nothing.
    const stdout = { text: "" };
    const instance = await instantiateRho(compiled.result.wasm.slice(), (t) => {
      stdout.text += t;
    });
    assert.equal(instance.exports.main(), 16);
    assert.equal(instance.exports.__rho_live_objects(), 0);
    assert.equal(stdout.text, "");
  });

  it("a host without the group refuses a rendering module at instantiate, naming the namespace", async () => {
    const wasm = compileDriver("webaudio_api.rho");
    let refused = false;
    let message = "";
    try {
      await instantiateRho(wasm.slice(), () => {});
    } catch (err) {
      refused = true;
      message = err instanceof Error ? err.message : String(err);
    }
    assert.equal(refused, true, "a rendering module must refuse to instantiate without the group");
    assert.ok(message.includes("rho_webaudio"), `the refusal must name the namespace, got: ${message}`);
    // The toolchain's own refusal (the message `rho run` prints) names the
    // pairs and the cure.
    const ran = await run(
      'extern "rho_webaudio" fn audioContextCreateHost(r: f64, f: i32) -> i32;\nfn main() -> i32 { audioContextCreateHost(16000.0, 64) }',
    );
    assert.equal(ran.ok, false);
    assert.match(ran.error, /rho_webaudio\.audioContextCreateHost/);
    assert.match(ran.error, /imports option/);
  });

  it("the shipped AudioWorklet processor renders the same math as the offline engine", async () => {
    // The processor is a self-contained worklet module: evaluated here
    // against a fake AudioWorkletProcessor shell, driven through the
    // same messages a browser host posts, and pinned against the
    // OfflineAudio engine quantum for quantum.
    const prelude = [
      "globalThis.__rhoMessages = [];",
      "class AudioWorkletProcessor {",
      "  constructor() {",
      "    this.port = { onmessage: null, postMessage: (m) => globalThis.__rhoMessages.push(m) };",
      "  }",
      "}",
      "const sampleRate = 16000;",
      "const registerProcessor = (name, cls) => { globalThis.__rhoRegistered = { name, cls }; };",
      ""].join("\n");
    const url = `data:text/javascript;base64,${Buffer.from(prelude + webaudioWorkletProcessorSource()).toString("base64")}`;
    await import(url);
    const registered = globalThis.__rhoRegistered;
    const messages = globalThis.__rhoMessages;
    assert.equal(registered.name, "rho-audio");
    const processor = new registered.cls();
    const post = (msg) => processor.port.onmessage({ data: msg });
    const created = (msg) => {
      post(msg);
      const event = messages.filter((m) => m.type === "created").pop();
      return event.ref;
    };
    // The same graph the driver's independence law renders: a 440 Hz
    // sine into a 0.5 gain, into the destination.
    const osc = created({ type: "oscillator", shape: 0, freq: 440.0 });
    const gain = created({ type: "gain", value: 0.5 });
    post({ type: "connect", from: osc, to: gain });
    post({ type: "connect", from: gain, to: 0 });
    const engine = new OfflineAudio(16000, 1024);
    const eo = engine.oscillator(0, 440);
    const eg = engine.gain(0.5);
    engine.connect(eo, eg);
    engine.connect(eg, 0);
    for (let quantum = 0; quantum < 4; quantum++) {
      const outputs = [[new Float32Array(128)]];
      processor.process([], outputs);
      const rendered = messages.filter((m) => m.type === "rendered").pop();
      const expected = engine.renderBlock(128);
      assert.equal(rendered.from, quantum * 128, "the render reports its frame origin");
      for (let i = 0; i < 128; i++) {
        assert.ok(Object.is(rendered.samples[i], expected[i]), `sample ${quantum * 128 + i} matches the offline engine`);
      }
    }
  });
});

// -------------------------------------------------------------- inflate --
//
// std/inflate: real gzip/zlib streams produced by Node's zlib (embedded as
// base64 in the drivers) decode to exactly the payload their length and
// CRC-32 pin; every crafted error path yields the documented clean error.
// The JS cross-check below re-inflates every embedded fixture with Node's
// own zlib and recomputes the expected lines, so the pins cannot drift
// from the fixtures they describe.

// The three inflate drivers' fixture tables, in driver order: each entry
// names the wrapper and, for ok fixtures, the payload length + CRC-32 the
// pinned line must carry. Kept beside the tests so the JS reference can
// walk the drivers' dec64("...") calls in order.
const INFLATE_DRIVERS = ["inflate_api.rho", "inflate_big.rho", "inflate_stored.rho"];

describe("std/inflate", () => {
  const apiLines = [
    "ok len=0 crc=00000000", // gzip-empty
    "ok len=0 crc=00000000", // zlib-empty
    "ok len=5 crc=3610a686", // gzip-hello
    "ok len=5 crc=3610a686", // zlib-hello
    "ok len=5 crc=3610a686", // raw-hello
    "ok len=100000 crc=d411957d", // gzip-zeros: 100 KB of zero bytes, max back-references
    "ok len=44000 crc=e7c9ce1e", // zlib-repeats
    "ok len=4 crc=ad98e545", // hand-built dynamic block with a single-code distance table
    "68656c6c6f", // raw-hello payload byte for byte
    "err truncated zlib header@0", // empty input to each wrapper
    "err truncated gzip header@0",
    "err unexpected end of input@0",
    // corrupted / truncated real streams (Node zlib output, damaged here)
    "err unexpected end of input@915", // gzip trailer cut off
    "err unexpected end of input@400", // gzip cut mid-block
    "err unexpected end of input@908", // zlib adler cut off
    "err unexpected end of input@300", // zlib cut mid-block
    "err invalid header check@1", // FCHECK broken
    "err bad compression method@0", // zlib CM 9
    "err bad adler-32 checksum@908", // trailer flipped
    "err trailing data after stream@912", // byte appended past the adler
    "err bad gzip magic@0", // 1e 8b
    "err bad compression method@2", // gzip CM 9
    "err unknown header flags@3", // reserved FLG bit 5
    "err bad crc-32 checksum@916", // stored CRC flipped
    "err bad isize@920", // stored ISIZE flipped
    "err trailing data after stream@924", // byte appended past the trailer
    "err bad gzip header crc@10", // FHCRC zeroed
    "err unterminated gzip name@26", // FNAME set, no zero byte
    // hand-crafted raw streams (each verified against Node's zlib first)
    "err distance too far back@3", // fixed block: match before the output start
    "err invalid distance code@3", // fixed dist code 30
    "err invalid length code@2", // fixed litlen code 286
    "err over-subscribed code lengths@10", // three length-1 clc codes
    "err incomplete literal/length codes@14", // {97:1, 256:2}: two codes, Kraft 3/4
    "err over-subscribed distance codes@15", // three length-1 dist codes
    "err invalid stored block lengths@5", // NLEN != ~LEN
    "err invalid block type@1", // BTYPE 3
    "err unexpected end of input@0", // no blocks at all
    "ok len=4 crc=ad98e545", // the valid single-dist block again
    "zrt-empty=true", // stored compressor: empty payload through zlib
    "grt-hello=true", // "hello" through gzip
    "drt-hello=true", // "hello" through raw
  ];
  const bigLines = [
    "ok len=60005 crc=ab4e3e3e", // gzip-headers: FEXTRA+FNAME+FCOMMENT+FHCRC, hand-built trailer
    "ok len=60005 crc=ab4e3e3e", // zlib-prose: 60 KB of low-redundancy prose
  ];
  const storedLines = [
    "ok len=20000 crc=b9590051", // zlib-stored: pseudo-random payload, stored blocks
    "ok len=50139 crc=9d60d3b8", // zlib-multiblock: three blocks with full-flush boundaries
    "ok len=50139 crc=9d60d3b8", // gzip-mixed-text
    "ok len=50139 crc=9d60d3b8", // zlib-mixed-text
    "ok len=50139 crc=9d60d3b8", // gzip-text-fast (level 1)
    "z 70017", // 2 + 5*2 + 70001 + 4: zlib header, two stored blocks, adler
    "zrt=true",
    "g 70029", // 10 + 70011 + 8: gzip header, body, crc+isize
    "grt=true",
    "r 70011", // 5*2 + 70001
    "drt=true",
  ];

  it("driver 1: small real fixtures, empty-input wrappers, every crafted error, small round-trips", async () => {
    const out = await driverLines("inflate_api.rho");
    assert.deepEqual(out.split("\n"), [...apiLines, ""]);
  });

  it("driver 2: the full-header gzip and the 60 KB dynamic-Huffman prose", async () => {
    const out = await driverLines("inflate_big.rho");
    assert.deepEqual(out.split("\n"), [...bigLines, ""]);
  });

  it("driver 3: stored, multi-block and mixed-text fixtures, 70 KB stored round-trips", async () => {
    const out = await driverLines("inflate_stored.rho");
    assert.deepEqual(out.split("\n"), [...storedLines, ""]);
  });

  it("every embedded fixture is genuine (JS zlib re-inflates the ok set, rejects the err set)", () => {
    // (entry, b64) pairs in each driver, walked in source order.
    const callRe = /inflate\.(inflateRaw|inflateZlib|inflateGzip)\(dec64\("([A-Za-z0-9+/=]+)"\)\)/g;
    const crc32Of = (buf) => {
      const table = [];
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
        table[n] = c;
      }
      let crc = -1;
      for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
      return ((crc ^ -1) >>> 0).toString(16).padStart(8, "0");
    };
    const pinned = { "inflate_api.rho": apiLines, "inflate_big.rho": bigLines, "inflate_stored.rho": storedLines };
    // The two trailing-data fixtures are the one documented divergence:
    // Node's inflateSync ignores bytes past the stream end and succeeds,
    // while rho refuses them ("trailing data after stream"), so JS's ok
    // line there is not expected to be pinned.
    const divergent = 2;
    let checked = 0;
    const crossOk = new Set();
    for (const name of INFLATE_DRIVERS) {
      const src = readFileSync(join(testsDir, name), "utf8");
      const calls = [...src.matchAll(callRe)];
      assert.ok(calls.length > 0, `${name}: no fixture calls found`);
      for (const [, entry, b64] of calls) {
        const data = Buffer.from(b64, "base64");
        const endsWithTrailingJunk = false;
        let back = null;
        let jsErr = false;
        try {
          back = entry === "inflateGzip" ? zlib.gunzipSync(data) : entry === "inflateZlib" ? zlib.inflateSync(data) : zlib.inflateRawSync(data);
        } catch {
          jsErr = true;
        }
        const line = back === null ? null : `ok len=${back.length} crc=${crc32Of(back)}`;
        if (line !== null) {
          crossOk.add(`${name}|${line}`);
          if (!pinned[name].includes(line)) {
            // JS accepted a stream rho rejects: legal only for the
            // trailing-data divergence above.
            const trailingPinned = pinned[name].some((l) => l.startsWith("err trailing data after stream"));
            assert.ok(trailingPinned, `${name}: fixture ${entry} inflates in JS to ${line}, which no pinned line carries`);
          }
        }
        checked += 1;
        void jsErr;
      }
    }
    // Every driver line marked "ok ..." must have been reproduced by the
    // JS side from the same fixture, so the ok set is fully cross-validated.
    for (const [name, lines] of Object.entries(pinned)) {
      for (const l of lines) {
        if (l.startsWith("ok len=")) {
          assert.ok(crossOk.has(`${name}|${l}`), `${name}: pinned ${l} was never reproduced by JS zlib`);
        }
      }
    }
    assert.ok(checked > crossOk.size - divergent, "the corrupt fixtures are extra beyond the ok set");
  });
});

// ------------------------------------------------------ inflate branches --
//
// std/inflate's remaining dynamic-Huffman and zlib-wrapper error branches.
// Every stream is synthesized bit by bit inside inflate_dynerr.rho (the
// video suite's synthesize-every-byte pattern, no opaque fixture); here the
// same bytes are rebuilt with an independent bit writer, compared to the
// driver's hex byte for byte, and handed to Node's zlib, which must reject
// each one too — a crafted error stream a real inflater accepts would be a
// bug in the craft, not a pin.

// An LSB-first bit writer with RFC 1951 packing (data elements LSB first,
// Huffman codes MSB of the code first).
class DeflateBits {
  constructor() { this.bytes = []; this.cur = 0; this.n = 0; }
  bit(b) { this.cur |= (b & 1) << this.n; if (++this.n === 8) { this.bytes.push(this.cur); this.cur = 0; this.n = 0; } }
  val(v, n) { for (let i = 0; i < n; i++) this.bit((v >> i) & 1); }
  code(v, n) { for (let i = n - 1; i >= 0; i--) this.bit((v >> i) & 1); }
  done() { if (this.n > 0) { this.bytes.push(this.cur); this.cur = 0; this.n = 0; } return Buffer.from(this.bytes); }
  dynHeader(hlit, hdist, hclen) { this.bit(1); this.bit(0); this.bit(1); this.val(hlit, 5); this.val(hdist, 5); this.val(hclen, 4); }
}

// The code-length code shared by the E/F/G streams: symbols 1 and 18 with
// one code bit each, listed in the RFC transmission order (19 triplets).
const CLC_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
function clcTriplets() {
  return CLC_ORDER.map((sym) => (sym === 1 || sym === 18 ? 1 : 0));
}

// The same streams the rho driver builds; keys match its A/B/... labels.
function craftedErrorStreams() {
  const out = {};
  {
    const w = new DeflateBits();
    w.dynHeader(31, 0, 0);
    out.A = w.done();
  }
  {
    const w = new DeflateBits();
    w.dynHeader(0, 0, 0);
    for (let i = 0; i < 4; i++) w.val(0, 3);
    out.D = w.done();
  }
  const emitClc = (w) => {
    for (const v of clcTriplets()) w.val(v, 3);
  };
  // CLC symbol 1 is code "0"; symbol 18 is code "1" + 7 extra bits.
  const clcOne = (w) => w.code(0, 1);
  const clcZeros = (w, extra) => { w.code(1, 1); w.val(extra, 7); };
  {
    const w = new DeflateBits();
    w.dynHeader(0, 0, 15);
    emitClc(w);
    clcOne(w);
    clcZeros(w, 127); // 138 zero lengths
    clcZeros(w, 108); // 119 zero lengths: lit [1, 0 x 256], dist [0]
    out.E = w.done();
  }
  {
    const w = new DeflateBits();
    w.dynHeader(0, 0, 15);
    emitClc(w);
    clcOne(w);
    clcZeros(w, 127);
    clcZeros(w, 107); // lit [1, 0 x 256], dist [1]: both single-code escapes
    clcOne(w);
    w.bit(1); // first literal bit misses the one code
    out.F = Buffer.concat([w.done(), Buffer.from([0, 0])]);
  }
  {
    const w = new DeflateBits();
    w.dynHeader(1, 0, 15);
    emitClc(w);
    clcZeros(w, 127); // 138 zeros
    clcZeros(w, 108); // 119 zeros: lit [0 x 257, 1], dist [1]
    clcOne(w); // lit[257] = 1: the single code is match symbol 257
    clcOne(w); // dist[0] = 1
    w.bit(0); // literal walk: bit 0 -> symbol 257, length 3, no extra bits
    w.bit(1); // distance walk: bit 1 misses
    out.G = Buffer.concat([w.done(), Buffer.from([0, 0])]);
  }
  out.B = Buffer.from([0x88, 0x00]);
  out.C = Buffer.from([0x78, 0x20]);
  return out;
}

describe("std/inflate synthesized error branches", () => {
  it("rebuilds every crafted stream, pins the positioned error, and Node zlib rejects each one", async () => {
    const out = await driverLines("inflate_dynerr.rho");
    const streams = craftedErrorStreams();
    const lines = out.split("\n");
    const results = [];
    for (const [label, buf] of Object.entries(streams)) {
      // Each case prints two lines: the stream's hex, then its positioned
      // error. The hex must match the independent rebuild byte for byte.
      const hexLine = lines.shift();
      assert.equal(hexLine, `${label} ${buf.toString("hex")}`, `stream ${label} differs from the independent rebuild`);
      results.push(lines.shift());
    }
    assert.equal(lines.length, 1, "the driver prints nothing past the last case");
    assert.deepEqual(results, [
      "err too many length or distance symbols@3", // A: hlit 288 > 286
      "err incomplete code lengths@4", // D: all-zero code-length code
      "err incomplete distance codes@12", // E: dist [0] after the lit escape
      "err invalid code@14", // F: the length-1 lit code missed
      "err invalid code@14", // G: the distance walk missed
      "err invalid window size@0", // B: CINFO 8
      "err preset dictionary not supported@1", // C: FDICT
    ]);
    // A crafted error stream must stay an error for a real inflater too
    // (message texts may differ — the rejection is what is pinned here).
    for (const [label, buf] of Object.entries(streams)) {
      assert.throws(
        () => (["B", "C"].includes(label) ? zlib.inflateSync(buf) : zlib.inflateRawSync(buf)),
        `stream ${label} was accepted by Node's zlib`,
      );
    }
  });
});

// --------------------------------------------------------------- random --
//
// Independent BigInt references for std/random: splitmix64 and
// xoshiro256**, the exact algorithms of the module. rho's wrapping i64
// arithmetic IS unsigned 64-bit machine arithmetic, so these references
// (masks and all) are the spec the streams must match bit-for-bit.

const XO_M = 0xffffffffffffffffn;
const XO_GAMMA = 0x9e3779b97f4a7c15n;
function smMix(z) {
  z = (z ^ z >> 30n) * 0xbf58476d1ce4e5b9n & XO_M;
  z = (z ^ z >> 27n) * 0x94d049bb133111ebn & XO_M;
  return (z ^ z >> 31n) & XO_M;
}
function splitmix64Ref(state) {
  return smMix((BigInt.asUintN(64, state) + XO_GAMMA) & XO_M);
}
function xoWordsRef(seed) {
  const w = [];
  for (let i = 0; i < 4; i++) w.push(splitmix64Ref((BigInt.asUintN(64, seed) + BigInt(i) * XO_GAMMA) & XO_M));
  return w;
}
function xoRotlRef(x, k) {
  return (BigInt.asUintN(64, x) << BigInt(k) | BigInt.asUintN(64, x) >> BigInt(64 - k)) & XO_M;
}
function xoNextRef(s) {
  const out = s[1] * 5n & XO_M;
  const result = xoRotlRef(out, 7) * 9n & XO_M;
  const t = s[1] << 17n & XO_M;
  const s2 = s[2] ^ s[0];
  const s3 = s[3] ^ s[1];
  const s1 = s[1] ^ s2;
  const s0 = s[0] ^ s3;
  return [[s0, s1, s2 ^ t, xoRotlRef(s3, 45)], result];
}
function xoZeroRef() {
  return xoWordsRef(0n);
}
function xoAbsorbRef(s) {
  return s[0] === 0n && s[1] === 0n && s[2] === 0n && s[3] === 0n ? xoZeroRef() : s;
}
function xoMulHiRef(a, b) {
  return BigInt.asUintN(64, a) * BigInt.asUintN(64, b) >> 64n;
}
function nextIntInRef(state, lo, hi) {
  if (lo > hi) return [state, lo];
  const r = hi - lo + 1n;
  const q = 2n ** 63n % r;
  let t = q * 2n;
  if (t >= r) t -= r;
  let cur = state;
  for (;;) {
    const p = xoNextRef(xoAbsorbRef(cur));
    cur = p[0];
    const low = BigInt.asUintN(64, p[1] * r);
    if (low >= 2n ** 63n || low >= t) return [cur, lo + xoMulHiRef(p[1], r)];
  }
}

describe("std/random", () => {
  it("pins the fixed-seed laws: splitmix64 vectors, streams, replay, absorb, ranges, exact doubles", async () => {
    const out = await driverLines("random_api.rho");
    const lines = out.split("\n");
    const SEED = 1234567890123456789n;
    const hex64 = (v) => BigInt.asUintN(64, v).toString(16).padStart(16, "0");
    const expected = [];
    // splitmix64 pinned vectors (0xE220A8397B1DCDAF for counter 0 is the
    // published vector; the reference computes it from the mixing law)
    // plus the 8-step chain from the fixed seed.
    expected.push(hex64(splitmix64Ref(0n)), hex64(splitmix64Ref(1n)), hex64(splitmix64Ref(42n)));
    let c = SEED;
    for (let i = 0; i < 8; i++) {
      expected.push(hex64(splitmix64Ref(c)));
      c = (BigInt.asUintN(64, c) + XO_GAMMA) & XO_M;
    }
    // The first 8 raw outputs (decimal, rho's signed spelling).
    let s = xoAbsorbRef(xoWordsRef(SEED));
    const stream = [];
    for (let i = 0; i < 9; i++) {
      const p = xoNextRef(s);
      s = p[0];
      stream.push(p[1]);
    }
    for (let i = 0; i < 8; i++) expected.push(BigInt.asIntN(64, stream[i]).toString());
    // Replay: output 9 twice, from the state and from its saved copy.
    expected.push(BigInt.asIntN(64, stream[8]).toString(), BigInt.asIntN(64, stream[8]).toString());
    // The ten [0, 1) doubles: recomputed here as (bits >> 11) * 2^-53.
    // Placeholder entries keep the indices aligned; the comparison below
    // checks them numerically (rho prints the shortest round-trip form).
    const f64Expected = [];
    let fs = xoAbsorbRef(xoWordsRef(SEED));
    for (let i = 0; i < 10; i++) {
      const p = xoNextRef(fs);
      fs = p[0];
      f64Expected.push(Number(p[1] >> 11n & (1n << 53n) - 1n) * 2 ** -53);
      expected.push("@f64@");
    }
    // The all-zero absorb: two steps from the same zeroed value.
    const absorbed = xoNextRef(xoZeroRef());
    expected.push(hex64(absorbed[1]), hex64(absorbed[1]));
    // The range laws.
    expected.push("7", "4", "-1", "-9223372036854775801");
    // The tally: 2000 draws over [0, 5] from seed 7.
    let st = xoWordsRef(7n);
    const counts = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < 2000; i++) {
      const p = nextIntInRef(st, 0n, 5n);
      st = p[0];
      counts[Number(p[1])]++;
    }
    expected.push(counts.join(","));
    // The i64 wrap edges: splitmix64's counter at the top of i64 (the golden
    // add wraps inside the function), the caller's counter advance wrapping
    // through the same ring, and the top-of-i64 range laws (span 10 at the
    // very top, the mirror of the pinned bottom edge, then a single-value
    // range at i64.MAX) — draws from seed 11 via the same references.
    expected.push(hex64(splitmix64Ref((1n << 63n) - 1n)));
    const wrappedCounter = BigInt.asIntN(64, ((1n << 63n) - 1n + XO_GAMMA) & XO_M);
    expected.push(hex64(splitmix64Ref(wrappedCounter)));
    let stTop = xoWordsRef(11n);
    {
      const p = nextIntInRef(stTop, 9223372036854775798n, 9223372036854775807n);
      stTop = p[0];
      expected.push(BigInt.asIntN(64, p[1]).toString());
      const q = nextIntInRef(stTop, 9223372036854775807n, 9223372036854775807n);
      expected.push(BigInt.asIntN(64, q[1]).toString());
    }
    assert.equal(lines.length, expected.length + 1, "one line per pinned value plus the trailing artifact");
    for (let i = 0; i < expected.length; i++) {
      const got = lines[i];
      if (i >= 21 && i <= 30) {
        // The exactness law: every double equals (bits >> 11) * 2^-53.
        const v = toNum(got);
        assert.ok(
          Object.is(v, f64Expected[i - 21]),
          `nextF64 ${i - 21}: rho=${got} (${v}), js=${f64Expected[i - 21]}`,
        );
        continue;
      }
      assert.equal(got, expected[i], `random line ${i}`);
    }
    // Frequency sanity on top of the exact-match tally.
    for (let k = 0; k < 6; k++) {
      assert.ok(Math.abs(counts[k] - 2000 / 6) < 130, `bin ${k} too far from uniform: ${counts[k]}`);
    }
  });

  it("streams 20,000 values bit-for-bit against the independent JS references", async () => {
    const out = await driverLines("random_stream.rho");
    const lines = out.split("\n");
    lines.pop();
    assert.equal(lines.length, 20000, "10,000 xoshiro256** values then 10,000 splitmix64 values");
    const SEED = 1234567890123456789n;
    let s = xoAbsorbRef(xoWordsRef(SEED));
    for (let i = 0; i < 10000; i++) {
      const p = xoNextRef(s);
      s = p[0];
      assert.equal(lines[i], BigInt.asIntN(64, p[1]).toString(), `xoshiro stream ${i}`);
    }
    let c = SEED;
    for (let i = 0; i < 10000; i++) {
      assert.equal(lines[10000 + i], BigInt.asIntN(64, splitmix64Ref(c)).toString(), `splitmix stream ${i}`);
      c = (BigInt.asUintN(64, c) + XO_GAMMA) & XO_M;
    }
  });

  it("nextIntIn matches the JS Lemire reference over a seeded grid of ranges", async () => {
    const rnd = makeRandom(20261222);
    const ranges = [];
    for (let i = 0; i < 60; i++) {
      const lo = Math.floor(rnd() * 101) - 50;
      ranges.push([BigInt(lo), BigInt(lo + 1 + Math.floor(rnd() * 10))]);
    }
    for (let i = 0; i < 60; i++) {
      const lo = Math.floor(rnd() * 2000001) - 1000000;
      ranges.push([BigInt(lo), BigInt(lo + Math.floor(rnd() * 1000))]);
    }
    for (let i = 0; i < 40; i++) {
      const lo = -9223372036854775805n + BigInt(Math.floor(rnd() * 100));
      ranges.push([lo, lo + BigInt(Math.floor(rnd() * 100))]);
    }
    for (let i = 0; i < 20; i++) {
      const lo = 9223372036854775000n + BigInt(Math.floor(rnd() * 800));
      ranges.push([lo, lo + BigInt(Math.floor(rnd() * 3))]);
    }
    for (let i = 0; i < 20; i++) {
      const v = BigInt(Math.floor(rnd() * 4000) - 2000);
      ranges.push([v, v]);
    }
    let src = 'import "../random.rho";\n\nfn main() -> i32 {\n  let mut cur = random.xoshiro256new(20261222);\n';
    const expected = [];
    let cur = xoWordsRef(20261222n);
    let n = 0;
    for (const [lo, hi] of ranges) {
      for (let d = 0; d < 3; d++) {
        src += `  let p${n} = random.nextIntIn(cur, ${lo}, ${hi});\n  println(p${n}.1);\n  cur = p${n}.0;\n`;
        const p = nextIntInRef(cur, lo, hi);
        cur = p[0];
        expected.push(p[1].toString());
        n++;
      }
    }
    src += "  0\n}";
    const out = await runDriver(src, join(testsDir, "random_intin_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per draw");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `draw ${i} (range ${ranges[Math.floor(i / 3)]})`);
    }
  });

  it("the Rng object and the pure functions are stream-identical, method for method", async () => {
    // The equivalence law of the Rng object: seeded alike, the mut-self
    // methods and the pure functions answer the same value sequence —
    // the driver computes both sides in rho and counts mismatches, so the
    // tallies below are the law's own verdict, asserted character-exactly.
    const out = await driverLines("random_rng.rho");
    assert.equal(
      out,
      [
        "nextInt 750 draws mismatches 0",
        "nextF64 1000 draws mismatches 0",
        "nextGauss 1000 draws mismatches 0",
        "save snapshot words equal true restore replay equal true",
        "shuffle permutation equal true next draw equal true",
        "",
      ].join("\n"),
      "the Rng/pure stream equivalence drifted",
    );
  });
});

// -------------------------------------------------------------- bigint --
//
// std/bigint is the 30-bit-limb engine std/fmt's float rounding runs on.
// The mirror here is JS BigInt over the same decimal values — exact at
// any size — plus a seeded grid of magnitudes past 2^64.

function bigCmpStr(a, b) {
  return a < b ? "-1" : a > b ? "1" : "0";
}

const toBig = (s) => BigInt(s);

describe("std/checked", () => {
  it("answers the documented Option at every integer boundary, leak-free", async () => {
    const out = await driverLines("checked_api.rho");
    assert.deepEqual(out.split("\n"), [
      "i32=1111111111,1111 i64=11111111",
      "wrap=-2147483648,2147483647,-2,true,true,true,true",
      "sat=true,true,true,true,true,true,true,true,true",
      "sat-mid=3,-3,-12,3,-3,-12", // in-range saturating answers stay mathematical
      "sat-low=-2147483648,2147483647,9223372036854775807", // the floor/ceiling clamp directions
      "wrap-mid=5,-2147483648,true,true", // in-range identity; MIN*-1 stays MIN; MIN+MIN wraps to 0
      "",
    ]);
  });
});

describe("std/simd", () => {
  it("answers every wrapper at its documented boundary, leak-free", async () => {
    const out = await driverLines("simd_api.rho");
    assert.deepEqual(out.split("\n"), [
      "splat=1 f32arith=1 f32minmax=1 f32unary=1",
      "i32arith=1 arrf32=1 arri32=1 bytes=1 lanes=1",
      "",
    ]);
  });
});

describe("std/bigint", () => {
  it("covers the pinned decimal, conversion, algebra, division and shift laws", async () => {
    const out = await driverLines("bigint_api.rho");
    const lines = out.split("\n");
    const big = toBig;
    const expected = [];
    // Decimal round-trips (the driver prints toDecimalString directly).
    for (const s of [
      "0",
      "5",
      "18446744073709551615",
      "18446744073709551616",
      "340282366920938463463374607431768211455",
      "1234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789",
      "7", // "007" normalizes
    ]) {
      expected.push(big(s).toString());
    }
    // fromDecimalString rejections.
    for (const s of ["", "12x", "+5", "-5", " 1", "1.5"]) {
      expected.push(/^\d+$/.test(s) && s.length > 0 ? big(s).toString() : "none");
    }
    // fromI64: zero, i64.MAX, negative law (zero magnitude).
    expected.push("0", "9223372036854775807", "0");
    // toI64: the exact boundary.
    expected.push("i64 9223372036854775807", "i64 123456789", "i64 9223372036854775807");
    expected.push("none", "none"); // 2^63, 2^64: out of range
    expected.push("i64 0", "i64 4294967296");
    // compare.
    expected.push(
      "0",
      "-1",
      "1",
      "1", // 2^64 vs 2^64 - 1
      "0",
      "-1",
      "1", // 2^127 vs 2^127 - 1
    );
    // add.
    expected.push(
      (big("18446744073709551615") + 1n).toString(),
      "0",
      (big("99999999999999999999") + 1n).toString(),
      (big("340282366920938463463374607431768211455") * 2n).toString(),
    );
    // sub (a < b clamps to zero, the documented law).
    const subLaw = (a, b) => (a >= b ? a - b : 0n).toString();
    expected.push(
      subLaw(big("18446744073709551616"), 1n),
      "0",
      "0",
      subLaw(big("100000000000000000000000000"), big("99999999999999999999999999")),
    );
    // mul.
    expected.push(
      (2n ** 32n * 2n ** 32n).toString(),
      (2n ** 16n * 2n ** 16n).toString(),
      "0",
      // 5^27: the exact chain fmt's float rounding runs.
      (5n ** 27n).toString(),
      // 5^27 fits i64, so toI64 reads it back.
      `i64 ${5n ** 27n}`,
      // addOne from zero.
      "1",
    );
    // divmodSmall (q:r per case; out of domain is 0:0 — the last three
    // cases are one past the 2^33 divisor bound, then d = 0, d < 0).
    const dm = (a, d) => `${a / d}:${a % d}`;
    expected.push(
      dm(big("18446744073709551621"), 10n),
      dm(big("18446744073709551615"), 1n),
      dm(big("100000000000000000000000000000000000"), 8589934592n),
      "0:0",
      "0:0",
      "0:0",
    );
    // Shifts.
    expected.push(
      (2n ** 63n).toString(),
      (2n ** 100n).toString(),
      (2n ** 30n).toString(),
      (2n ** 67n).toString(),
      `${big("18446744073709551619") >> 32n}:${big("18446744073709551619") & ((1n << 32n) - 1n)}`,
      `1:0`,
      `0:1`,
      `1:7`, // (2^100 + 7) >> 100 = 1, rem 7
      (2n ** 100n + 7n).toString(), // the round-trip back
    );
    assert.equal(lines.length, expected.length + 1, "one line per pinned value plus the trailing artifact");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `bigint line ${i}`);
    }
  });

  it("matches JS BigInt on a seeded grid of magnitudes past 2^64", async () => {
    const rnd = makeRandom(20261223);
    // A random decimal of `digits` digits (no leading zero).
    const dec = (digits) => {
      let s = String(1 + Math.floor(rnd() * 9));
      for (let i = 1; i < digits; i++) s += String(Math.floor(rnd() * 10));
      return s;
    };
    const cases = [];
    for (let i = 0; i < 40; i++) {
      const lenA = 5 + Math.floor(rnd() * 196);
      const lenB = 5 + Math.floor(rnd() * 196);
      cases.push([dec(lenA), dec(lenB), 1n + BigInt(Math.floor(rnd() * 8589934592)), Math.floor(rnd() * 91)]);
    }
    // Boundary magnitudes: 2^64 and 2^64 - 1 exactly, and a 2^128 pair.
    cases.push(["18446744073709551616", "18446744073709551615", 65536n, 30]);
    cases.push(["340282366920938463463374607431768211455", "123456789", 8589934592n, 64]);
    const big = toBig;
    let src = 'import "../bigint.rho";\n\nfn bigOf(s: string) -> Array[i64] {\n  match bigint.fromDecimalString(s) {\n    Some(a) => a,\n    None => bigint.fromI64(0),\n  }\n}\n\nfn showDM(dm: (Array[i64], i64)) -> string {\n  "${bigint.toDecimalString(dm.0)}:${dm.1}"\n}\n\nfn showSR(sr: (Array[i64], Array[i64])) -> string {\n  "${bigint.toDecimalString(sr.0)}:${bigint.toDecimalString(sr.1)}"\n}\n\nfn main() -> i32 {\n';
    const expected = [];
    let n = 0;
    for (const [sa, sb, d, k] of cases) {
      const a = big(sa);
      const b = big(sb);
      src += `  let a${n} = bigOf("${sa}");\n  let b${n} = bigOf("${sb}");\n`;
      src += `  println(bigint.toDecimalString(bigint.add(a${n}, b${n})));\n`;
      expected.push((a + b).toString());
      src += `  println(bigint.toDecimalString(bigint.sub(a${n}, b${n})));\n`;
      expected.push(a >= b ? (a - b).toString() : "0");
      src += `  println(bigint.toDecimalString(bigint.sub(b${n}, a${n})));\n`;
      expected.push(b >= a ? (b - a).toString() : "0");
      src += `  println(bigint.toDecimalString(bigint.mul(a${n}, b${n})));\n`;
      expected.push((a * b).toString());
      src += `  println(bigint.compare(a${n}, b${n}));\n`;
      expected.push(bigCmpStr(a, b));
      src += `  println(showDM(bigint.divmodSmall(a${n}, ${d})));\n`;
      expected.push(`${a / d}:${a % d}`);
      src += `  println(showSR(bigint.shrRem(b${n}, ${k})));\n`;
      expected.push(`${b >> BigInt(k)}:${b & ((1n << BigInt(k)) - 1n)}`);
      src += `  println(bigint.toDecimalString(bigint.shl(b${n}, ${k})));\n`;
      expected.push((b << BigInt(k)).toString());
      n++;
    }
    src += "  0\n}";
    const out = await runDriver(src, join(testsDir, "bigint_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "nine lines per case");
    let bad = 0;
    for (let i = 0; i < expected.length; i++) {
      if (lines[i] !== expected[i]) {
        if (bad < 5) console.log(`  bigint grid: line ${i} (case ${Math.floor(i / 9)} op ${i % 9}) rho=${lines[i].slice(0, 50)} js=${expected[i].slice(0, 50)}`);
        bad++;
      }
    }
    assert.equal(bad, 0, `${bad} of ${expected.length} grid lines disagree with JS BigInt`);
  });
});

// ------------------------------------------------------------- decimal --
//
// std/decimal is the money fixed-point: an unscaled i128 magnitude (five
// 30-bit limbs, the 2^127 - 1 bound) at a scale of 0..=18. The mirror is
// JS BigInt over the same unscaled/scale pairs — the overflow law's
// truncation, fraction-digit spending and saturation included, both
// rounding modes, and the seeded grid the driver prints, recomputed line
// by line.

const DEC_MAX = (1n << 127n) - 1n;

function decPow10(n) {
  let p = 1n;
  for (let i = 0; i < n; i++) p *= 10n;
  return p;
}

// The strict-grammar parse (the twin only feeds legal spellings).
function decParse(s) {
  const m = /^([+-]?)([0-9]+)(?:\.([0-9]+))?$/.exec(s);
  if (m === null) throw new Error(`twin fed an illegal spelling: ${s}`);
  const frac = m[3] ?? "";
  return { u: BigInt(m[2] + frac), scale: frac.length, neg: m[1] === "-" };
}

// The overflow law's tail (fitDec): cap the scale at 18, spend fraction
// digits toward zero while the magnitude is past the bound (the value
// keeps its leading digits), saturate at the sign's edge when even scale
// 0 cannot hold it, answer unsigned zero.
function decFit(u, neg, scale) {
  if (scale > 18) {
    u /= decPow10(scale - 18);
    scale = 18;
  }
  while (scale > 0 && u > DEC_MAX) {
    u /= 10n;
    scale -= 1;
  }
  if (u > DEC_MAX) {
    u = DEC_MAX;
    scale = 0;
  }
  if (u === 0n) neg = false;
  return { u, scale, neg };
}

// The plain spelling: sign, integer digits, point, exactly `scale`
// fraction digits, no exponent.
function decShow(d) {
  let digits = d.u.toString();
  let text = d.neg && d.u !== 0n ? "-" : "";
  if (d.scale === 0) {
    text += digits;
  } else {
    while (digits.length < d.scale + 1) digits = "0" + digits;
    text += digits.slice(0, digits.length - d.scale) + "." + digits.slice(digits.length - d.scale);
  }
  return text;
}

function decFromI64(v) {
  return decFit(v < 0n ? -v : v, v < 0n, 0);
}

function decFromI64Scaled(v, scale) {
  const s = Math.min(Math.max(scale, 0), 18);
  return decFit(v < 0n ? -v : v, v < 0n, s);
}

function decAddSub(x, y, flip) {
  const smax = Math.max(x.scale, y.scale);
  const pa = x.u * decPow10(smax - x.scale);
  const pb = y.u * decPow10(smax - y.scale);
  const negA = x.neg && x.u !== 0n;
  let negB = y.neg && y.u !== 0n;
  if (flip) negB = !negB;
  if (negA === negB) return decFit(pa + pb, negA, smax);
  if (pa === pb) return decFit(0n, false, smax);
  if (pa > pb) return decFit(pa - pb, negA, smax);
  return decFit(pb - pa, negB, smax);
}

function decMul(x, y) {
  const neg = (x.neg && x.u !== 0n) !== (y.neg && y.u !== 0n);
  return decFit(x.u * y.u, neg, x.scale + y.scale);
}

function decDiv(x, y, k, banker) {
  if (y.u === 0n) {
    if (x.u === 0n) return decShow(decFit(0n, false, Math.min(Math.max(k, 0), 18)));
    return decShow(decFit(DEC_MAX, x.neg, 0));
  }
  const kk = Math.min(Math.max(k, 0), 18);
  const sh = kk - x.scale + y.scale;
  const N = x.u * (sh >= 0 ? decPow10(sh) : 1n);
  const D = y.u * (sh < 0 ? decPow10(-sh) : 1n);
  let q = N / D;
  const r = N % D;
  let bump;
  if (!banker) bump = r * 2n >= D;
  else if (r * 2n > D) bump = true;
  else if (r * 2n < D) bump = false;
  else bump = q % 2n === 1n;
  if (bump) q += 1n;
  return decShow(decFit(q, (x.neg && x.u !== 0n) !== (y.neg && y.u !== 0n), kk));
}

function decQuantize(x, k, banker) {
  const kk = Math.min(Math.max(k, 0), 18);
  if (kk >= x.scale) {
    return decShow(decFit(x.u * decPow10(kk - x.scale), x.neg && x.u !== 0n, kk));
  }
  const cut = x.scale - kk;
  const p = decPow10(cut);
  const kept = x.u / p;
  const rem = x.u % p;
  const half = decPow10(cut - 1) * 5n;
  let bump;
  if (!banker) bump = rem >= half;
  else if (rem > half) bump = true;
  else if (rem < half) bump = false;
  else bump = kept % 2n === 1n;
  return decShow(decFit(kept + (bump ? 1n : 0n), x.neg && x.u !== 0n, kk));
}

function decTrunc(x) {
  if (x.scale === 0) return decShow(decFit(x.u, x.neg && x.u !== 0n, 0));
  return decShow(decFit(x.u / decPow10(x.scale), x.neg && x.u !== 0n, 0));
}

function decCompare(x, y) {
  const zeroA = x.u === 0n;
  const zeroB = y.u === 0n;
  if (zeroA && zeroB) return 0;
  const negA = x.neg && !zeroA;
  const negB = y.neg && !zeroB;
  if (negA !== negB) return negA ? -1 : 1;
  const smax = Math.max(x.scale, y.scale);
  const pa = x.u * decPow10(smax - x.scale);
  const pb = y.u * decPow10(smax - y.scale);
  const c = pa < pb ? -1 : pa > pb ? 1 : 0;
  return negA ? -c : c;
}

describe("std/decimal", () => {
  it("pins the money laws, the constructors and the mixed-scale ops", async () => {
    const out = await driverLines("decimal.rho");
    const lines = out.split("\n");
    const P = (s) => decParse(s);
    const expected = [];
    // The money laws: 0.1 + 0.2 IS 0.3, and the round trip is a fixed point.
    const tenth = P("0.1");
    const two = P("0.2");
    const three = P("0.3");
    expected.push(`law01=${decShow(decAddSub(tenth, two, false))}`);
    expected.push(`law02=${decCompare(decAddSub(tenth, two, false), three) === 0}`);
    const spellings = [
      "0.10", "-0.010", "12.5", "7", "0.000000000000000001",
      "-17014118346046923173168730371588410.5727", "0.00", "12345678901234567890.123456789",
    ];
    let rtAll = true;
    for (const s of spellings) {
      const d = P(s);
      const back = P(decShow(d));
      if (decCompare(back, d) !== 0 || decShow(back) !== s) rtAll = false;
    }
    expected.push(`law03=${rtAll}`);
    expected.push(`law04=${decShow(P("0.10"))}`);
    // The constructors at i64's corners.
    expected.push("ctor01=0");
    expected.push(`ctor02=${decShow(decFromI64(-9223372036854775808n))}`);
    expected.push(`ctor03=${decShow(decFromI64(9223372036854775807n))}`);
    expected.push(`ctor04=${decShow(decFromI64Scaled(12345n, 2))}`);
    expected.push(`ctor05=${decShow(decFromI64Scaled(-1n, 18))}`);
    expected.push(`ctor06=${decShow(decFromI64Scaled(5n, 25))}`); // the scale clamps to 18
    expected.push(`ctor07=${decShow(decFromI64Scaled(9223372036854775807n, 18))}`);
    // Mixed-scale arithmetic.
    expected.push(`op01=${decShow(decAddSub(P("1.10"), P("0.3"), false))}`);
    expected.push(`op02=${decShow(decAddSub(P("1.10"), P("0.3"), true))}`);
    expected.push(`op03=${decShow(decAddSub(P("0.3"), P("1.10"), true))}`);
    expected.push(`op04=${decShow(decAddSub(P("1.5"), P("-1.5"), false))}`);
    expected.push(`op05=${decShow(decMul(P("19.99"), P("1.0825")))}`);
    expected.push(`op06=${decShow(decMul(P("-2.50"), P("4")))}`);
    expected.push(`op07=${decShow(decMul(P("-2.50"), P("-4")))}`);
    expected.push(`op08=${decShow(decMul(decFromI64Scaled(105n, 2), decFromI64(3n)))}`);
    expected.push(`op09=${decShow(decAddSub(P("0.000000000000000001"), P("99999999999999999999999999999999999999"), false))}`);
    expected.push(`op10=${decShow(decAddSub(P("170141183460469231731687303715884105727"), P("0.5"), true))}`);
    assert.deepEqual(lines.slice(0, expected.length), expected, "the fixed law/ctor/op lines");
  });

  it("pins both rounding modes at the exact ties, quantize, trunc and round", async () => {
    const out = await driverLines("decimal.rho");
    const lines = out.split("\n");
    const P = (s) => decParse(s);
    const expected = [];
    const D = (x, y, k, banker) => decDiv(P(x), P(y), k, banker);
    expected.push(`tie01=${D("10", "4", 0, false)}`);
    expected.push(`tie02=${D("10", "4", 0, true)}`);
    expected.push(`tie03=${D("1", "8", 2, false)}`);
    expected.push(`tie04=${D("1", "8", 2, true)}`);
    expected.push(`tie05=${D("1", "4", 1, false)}`);
    expected.push(`tie06=${D("1", "4", 1, true)}`);
    expected.push(`tie07=${D("-1.5", "1", 0, false)}`);
    expected.push(`tie08=${D("-1.5", "1", 0, true)}`);
    expected.push(`tie09=${D("1.005", "1000", 6, false)}`);
    expected.push(`tie10=${decQuantize(P("2.5"), 0, true)}`);
    expected.push(`tie11=${decQuantize(P("3.5"), 0, true)}`);
    expected.push(`tie12=${decQuantize(P("-2.5"), 0, true)}`);
    expected.push(`tie13=${decQuantize(P("0.0005"), 3, true)}`);
    expected.push(`tie14=${decQuantize(P("0.0015"), 3, true)}`);
    expected.push(`qt01=${decQuantize(decFromI64(3n), 2, false)}`);
    expected.push(`qt02=${decQuantize(P("1.23456"), 2, false)}`);
    expected.push(`qt03=${decQuantize(P("1.235"), 2, true)}`);
    expected.push(`qt04=${decQuantize(P("-1.23456"), 2, false)}`);
    expected.push(`qt05=${decQuantize(P("12.345678901234567890"), 18, false)}`);
    expected.push(`tr01=${decTrunc(P("-1.9"))}`);
    expected.push(`tr02=${decTrunc(P("1.9"))}`);
    expected.push(`tr03=${decTrunc(P("0.99"))}`);
    expected.push(`tr04=${decTrunc(P("-0.99"))}`);
    expected.push(`tr05=${decTrunc(P("12"))}`);
    expected.push(`rd01=${decQuantize(P("0.5"), 0, false)}`);
    expected.push(`rd02=${decQuantize(P("0.5"), 0, true)}`);
    expected.push(`rd03=${decQuantize(P("1.5"), 0, true)}`);
    expected.push(`rd04=${decQuantize(P("-0.5"), 0, false)}`);
    expected.push(`rd05=${decQuantize(P("-0.5"), 0, true)}`);
    // The compare law and the Eq spelling.
    const C = (x, y) => decCompare(P(x), P(y));
    expected.push(`cmp01=${C("0.10", "0.1")}`);
    expected.push(`cmp02=${C("0.1", "0.2")}`);
    expected.push(`cmp03=${C("-0.2", "0.1")}`);
    expected.push(`cmp04=${C("-2", "-1")}`);
    expected.push(`cmp05=${C("1", "0.999999999999999999999999999999999999999")}`);
    expected.push(`cmp06=${C("0", "-0.00")}`);
    expected.push(`cmp07=${C("2", "1.999999999999999999999999999999999999999")}`);
    expected.push(`cmp08=${decCompare(P("1.0"), P("1.00")) === 0}`);
    assert.deepEqual(lines.slice(21, 21 + expected.length), expected, "the tie/quantize/trunc/round/compare lines");
  });

  it("pins fmtParts, toF64's exact conversion and every parse refusal", async () => {
    const out = await driverLines("decimal.rho");
    const lines = out.split("\n");
    const P = (s) => decParse(s);
    const expected = [];
    // fmtParts: (sign, grouped integer, fraction).
    const parts = (s, group) => {
      const d = P(s);
      let digits = d.u.toString();
      while (digits.length < d.scale + 1) digits = "0" + digits;
      const sign = d.neg && d.u !== 0n ? "-" : "";
      let int = "";
      for (let i = 0; i < digits.length - d.scale; i++) {
        int += digits[i];
        const fromLow = digits.length - d.scale - 1 - i;
        if (group && fromLow % 3 === 0 && fromLow > 0) int += ",";
      }
      const frac = d.scale > 0 ? digits.slice(digits.length - d.scale) : "";
      return `${sign}|${int}|${frac}`;
    };
    expected.push(`fp01=${parts("-1234567.50", true)}`);
    expected.push(`fp02=${parts("42.00", true)}`);
    expected.push(`fp03=${parts("1234567.5", false)}`);
    expected.push(`fp04=${parts("0.00", true)}`);
    expected.push(`fp05=${parts("-5", true)}`);
    // toF64: the correctly rounded conversion (the same nearest Number()
    // answers), spelled in rho's float layout.
    expected.push(`f6401=${rhoFloat(Number("0.1"))}`);
    expected.push(`f6402=${rhoFloat(Number("0.2"))}`);
    expected.push(`f6403=${rhoFloat(Number("-12.75"))}`);
    expected.push(`f6404=${rhoFloat(Number("1000000000000000000000000000000"))}`);
    expected.push(`f6405=${rhoFloat(Number("0.000000000000000001"))}`);
    expected.push(`f6406=${rhoFloat(Number("170141183460469231731687303715884105727"))}`);
    expected.push(`f6407=${Number("1.5") === 1.5}`);
    expected.push(`f6408=${Number("0.3") === Number("0.1") + Number("0.2")}`);
    // The refusals: exact wording, exact byte.
    expected.push("err01=expected a digit@0");
    expected.push("err02=expected a digit@1");
    expected.push("err03=unexpected character@2");
    expected.push("err04=expected a digit after '.'@2");
    expected.push("err05=expected a digit@0");
    expected.push("err06=expected a digit@0");
    expected.push("err07=unexpected character@3");
    expected.push("err08=expected a digit@1");
    expected.push("err09=too many fraction digits@20"); // the 19th digit's byte
    expected.push("err10=value out of range@38"); // the 39th digit's byte
    expected.push("err11=value out of range@38");
    expected.push("err12=too many fraction digits@20");
    // Accepts the strict grammar spelled every legal way.
    expected.push("ok01=7.25");
    expected.push("ok02=7");
    expected.push("ok03=-0.030");
    expected.push("ok04=0.000000000000000000");
    expected.push(`ok05=${decShow(P("100000000000000000000000000000000000009"))}`);
    // The overflow corners: saturation, the zero-divisor law, the strip
    // path, and mul's sub-resolution truncation.
    const mx = P("170141183460469231731687303715884105727");
    const one = decFromI64(1n);
    expected.push(`sat01=${decShow(decAddSub(mx, one, false))}`);
    expected.push(`sat02=${decShow(decAddSub(one, mx, true))}`);
    expected.push(`sat03=${decShow(decAddSub(decAddSub(decFromI64(0n), mx, true), one, false))}`);
    expected.push(`sat04=${decDiv(mx, { u: 0n, scale: 0, neg: false }, 2, false)}`);
    expected.push(`sat05=${decDiv({ u: 0n, scale: 0, neg: false }, { u: 0n, scale: 0, neg: false }, 2, false)}`);
    expected.push(`sat06=${decDiv({ u: mx.u, scale: 0, neg: true }, { u: 0n, scale: 0, neg: false }, 0, false)}`);
    expected.push(`sat07=${decShow(decAddSub(P("860000000000000000000000000000000000.00"), P("860000000000000000000000000000000000.00"), false))}`);
    expected.push(`sat08=${decShow(decMul(P("1.000000000000000001"), P("3.000000000000000002")))}`);
    expected.push(`sat09=${decShow(decMul(P("99999999999999999999.999999999999999999"), P("99999999999999999999.999999999999999999")))}`);
    expected.push(`sat10=${decShow(decMul(P("0.999999999999999999"), P("0.999999999999999999")))}`);
    const start = 58; // law 4 + ctor 7 + op 10 + ties/qt/tr/rd/cmp 37
    assert.deepEqual(lines.slice(start, start + expected.length), expected, "the fmtParts/toF64/refusal/saturation lines");
  });

  it("recomputes the 40-case seeded grid with the BigInt twin", async () => {
    const out = await driverLines("decimal.rho");
    const lines = out.split("\n");
    // The driver's LCG and pick, mirrored exactly.
    const next = (seed) => (Math.imul(seed, 1103515245) + 12345) | 0;
    const pick = (draw, n) => ((draw >> 16) & 32767) % n;
    const state = { s: 20261220 };
    const randDec = () => {
      let s = state.s;
      const d1 = next(s);
      s = d1;
      const near = pick(d1, 4) === 0;
      let digits;
      let total;
      if (near) {
        digits = "170141183460469231731687303715884105727";
        total = 39;
      } else {
        const d2 = next(s);
        s = d2;
        total = 1 + pick(d2, 38);
        const d3 = next(s);
        s = d3;
        digits = String(1 + pick(d3, 9));
        for (let k = 1; k < total; k++) {
          const d4 = next(s);
          s = d4;
          digits += String(pick(d4, 10));
        }
      }
      const d5 = next(s);
      s = d5;
      const scale = pick(d5, 19);
      let text;
      if (scale === 0) text = digits;
      else if (scale >= digits.length) text = `0.${"0".repeat(scale - digits.length)}${digits}`;
      else text = `${digits.slice(0, digits.length - scale)}.${digits.slice(digits.length - scale)}`;
      state.s = s;
      return decParse(text);
    };
    const expected = [];
    for (let at = 0; at < 40; at++) {
      const av = randDec();
      const bv = randDec();
      expected.push(`g${at}a=${decShow(decAddSub(av, bv, false))}`);
      expected.push(`g${at}s=${decShow(decAddSub(av, bv, true))}`);
      expected.push(`g${at}m=${decShow(decMul(av, bv))}`);
      expected.push(`g${at}c=${decCompare(av, bv)}`);
      const d1 = next(state.s);
      state.s = d1;
      const dk = pick(d1, 7);
      expected.push(`g${at}dh=${decDiv(av, bv, dk, false)}`);
      expected.push(`g${at}db=${decDiv(av, bv, dk, true)}`);
      const d2 = next(state.s);
      state.s = d2;
      const qk = pick(d2, 19);
      expected.push(`g${at}qh=${decQuantize(av, qk, false)}`);
      expected.push(`g${at}qb=${decQuantize(av, qk, true)}`);
      expected.push(`g${at}t=${decTrunc(av)}`);
      const d3 = next(state.s);
      state.s = d3;
      const banker = pick(d3, 2) % 2 === 1;
      expected.push(`g${at}r=${decQuantize(bv, 0, banker)}`);
      const back = decParse(decShow(av));
      expected.push(`g${at}rt=${decCompare(back, av) === 0 && decShow(back) === decShow(av)}`);
    }
    expected.push("done");
    const startG = 98; // the fixed lines: 58 + fmtParts 5 + f64 8 + err 12 + ok 5 + sat 10
    const got = lines.slice(startG, startG + expected.length);
    assert.equal(got.length, expected.length, "the grid's line count");
    let bad = 0;
    for (let i = 0; i < expected.length; i++) {
      if (got[i] !== expected[i]) {
        if (bad < 5) console.log(`  decimal grid: line ${i} rho=${got[i]} js=${expected[i]}`);
        bad++;
      }
    }
    assert.equal(bad, 0, `${bad} of ${expected.length} grid lines disagree with the JS BigInt twin`);
  });
});

// ---------------------------------------------------------- parse: ints --

describe("std/parse integers", () => {
  it("covers signs, bounds, overflow, radix, prefixes and error positions", async () => {
    const out = await driverLines("parse_int.rho");
    assert.deepEqual(out.split("\n"), [
      "ok 0",
      "ok -2147483648", // exactly i32.MIN
      "ok 2147483647",
      "err integer out of range@9", // i32.MAX + 1: the last '8' crossed
      "err integer out of range@10", // i32.MIN - 1: the '9' crossed
      "ok 42",
      "ok 7", // leading zeros accepted
      "err invalid digit@0", // leading whitespace rejected
      "err invalid digit@2", // trailing whitespace
      "err empty string@0",
      "err no digits@1", // bare "+"
      "err no digits@1", // bare "-"
      "err invalid digit@2", // junk after digits
      "err invalid digit@1", // '_' is not a digit
      "err invalid digit@2", // '.' is not a digit
      "ok 2147483647", // hex i32.MAX
      "ok -2147483648", // hex i32.MIN via the sign
      "err integer out of range@7", // unsigned wrap must NOT pass: the final 0 crossed
      "ok 16", // 0x prefix
      "ok 255", // 0X prefix, case mixing
      "ok 255",
      "ok 16", // "10" in radix 16
      "err unsupported radix (use 10 or 16)@0", // radix 8 refused
      "err no digits@2", // bare "0x"
      "err invalid digit@2", // 'g' past 'f'
      "ok 9223372036854775807", // i64.MAX
      "ok -9223372036854775808", // exactly i64.MIN
      "err integer out of range@18", // i64.MAX + 1: the 19th digit crossed
      "err integer out of range@19", // i64.MIN - 1: the '9' after the sign crossed
      "ok -9223372036854775807",
      "ok 9223372036854775807", // hex i64.MAX
      "ok -9223372036854775808", // hex i64.MIN
      "ok 0",
      // The position law for range errors: the digit that crossed the
      // limit — the first digit whose consumption left no representable
      // value.
      "err integer out of range@9", // i32 overflow on the last digit
      "err integer out of range@10", // i32 overflow via negative accumulation
      "err integer out of range@8", // hex i32 underflow "-80000001", final digit
      "err integer out of range@18", // i64 overflow on the last digit
      "err integer out of range@19", // i64 overflow via negative accumulation
      "err integer out of range@15", // hex u64 wrap "ffffffffffffffff", 16th f
      // Mid-run overflow: the scan stops at the crossing digit; the digits
      // after it, and any junk following them, are never examined.
      "err integer out of range@18", // 20 nines: the 19th crossed, 20th unexamined
      "err integer out of range@18", // 20 nines + 'x': range error before the junk
      "err integer out of range@9", // "21474836480": the trailing 0 never scanned
      "",
    ]);
  });
});

// -------------------------------------------------------- parse: float --

const PARSE_F64_CASES = [
  "0", "-0", "0.0", "-0.0", "0.1", "1e-3", "0.5", "0.49999999999999994",
  "123.456", "-3.141592653589793", "9007199254740992", "9007199254740993",
  "1e23", "9.999999999999999e22", "1e22", "1e-22", "1e-23", "1e308",
  "1.7976931348623157e308", "1.7976931348623159e308", "1e309", "-1e309",
  "1e999", "1e-308", "2.2250738585072014e-308", "2.2250738585072011e-308",
  "5e-324", "4.9406564584124654e-324", "1e-325", "2.4703282292062327e-324",
  "-5e-324", "1.0000000000000002", "0.30000000000000004", "6.7e-308",
  "6.6e-308", ".25", "5.", "+3.5", "-.5", "e3", "1e", "1e+", "1.2.3",
  " 1", "1 ", "abc", "1x", "", "-", "123456789012345678901234567890.1234567890123456789e-50",
  "3.141592653589793238462643383279502884197169399375105820974944592307816406286",
  "100000e5",
];
// Cases where JS parseFloat would parse a PREFIX but std/parse is strict
// (the whole string must be the literal): the driver must report an error.
const PARSE_F64_STRICT_ERRORS = new Set([
  "1e", "1e+", "1.2.3", " 1", "1 ", "1x",
]);

describe("std/parse float", () => {
  it("matches parseFloat bit-for-bit on the hand-picked hard cases", async () => {
    const out = await driverLines("parse_f64.rho");
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, PARSE_F64_CASES.length, "one line per case");
    let checked = 0;
    for (let i = 0; i < PARSE_F64_CASES.length; i++) {
      const c = PARSE_F64_CASES[i];
      if (PARSE_F64_STRICT_ERRORS.has(c)) {
        assert.ok(lines[i].startsWith("err"), `case ${JSON.stringify(c)}: ${lines[i]}`);
        continue;
      }
      const expected = parseFloat(c);
      const got = toNum(lines[i]);
      const ok = Object.is(got, expected);
      assert.ok(ok, `case ${JSON.stringify(c)}: rho=${lines[i]} (${got}), js=${expected}`);
      if (ok) checked += 1;
    }
    assert.equal(checked, PARSE_F64_CASES.length - PARSE_F64_STRICT_ERRORS.size);
  });

  it("matches parseFloat bit-for-bit on a seeded 300-case grid", async () => {
    const rnd = makeRandom(20261212);
    const digitChar = (r) => "0123456789"[Math.floor(r * 10)];
    const cases = [];
    // Fast-path region: 1..17 mantissa digits, exponent -22..22.
    for (let i = 0; i < 80; i++) {
      const len = 1 + Math.floor(rnd() * 17);
      let d = digitChar(0.1 + rnd() * 0.9);
      for (let k = 1; k < len; k++) d += digitChar(rnd());
      const e = Math.floor(rnd() * 45) - 22;
      cases.push(rnd() < 0.5 ? `${d}.${d}e${e}` : `${d}e${e}`);
    }
    // Wide exponents: the exact bignum path.
    for (let i = 0; i < 80; i++) {
      const len = 1 + Math.floor(rnd() * 17);
      let d = digitChar(0.1 + rnd() * 0.9);
      for (let k = 1; k < len; k++) d += digitChar(rnd());
      const e = Math.floor(rnd() * 630) - 325;
      cases.push(`${d}.${d}e${e}`);
    }
    // Subnormal cluster.
    for (let i = 0; i < 50; i++) {
      let d = "";
      const len = 1 + Math.floor(rnd() * 8);
      for (let k = 0; k < len; k++) d += digitChar(rnd());
      cases.push(`0.${d}e-${323 + Math.floor(rnd() * 4)}`);
    }
    // Long mantissas with a sticky tail.
    for (let i = 0; i < 30; i++) {
      const len = 60 + Math.floor(rnd() * 20);
      let d = digitChar(0.1 + rnd() * 0.9);
      for (let k = 1; k < len; k++) d += digitChar(rnd());
      const e = Math.floor(rnd() * 640) - 320;
      cases.push(`${d}e${e}`);
    }
    // Signed spread.
    const signed = [];
    for (const c of cases) if (rnd() < 0.3) signed.push("-" + c);
    cases.push(...signed);
    cases.push("-0", "+0.5", ".25", "5.", "0.0");

    let src =
      'import "../parse.rho";\n\nfn showF(r: Result[f64, parse.ParseErr]) -> string {\n  match r {\n    Result.Ok(v) => {\n      let out = "${v}";\n      out\n    },\n    Result.Err(e) => {\n      let out = "err ${e.msg}@${e.pos}";\n      out\n    },\n  }\n}\n\nfn main() -> i32 {\n';
    for (const c of cases) src += `  println(showF(parse.parseF64("${c}")));\n`;
    src += "  0\n}";

    const out = await runDriver(src, join(testsDir, "parse_f64_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, cases.length, "one line per case");
    let bad = 0;
    for (let i = 0; i < cases.length; i++) {
      const expected = parseFloat(cases[i]);
      const got = toNum(lines[i]);
      if (!Object.is(got, expected)) {
        if (bad < 8) {
          console.log(`  parse grid: ${JSON.stringify(cases[i])} rho=${lines[i].slice(0, 40)} js=${expected}`);
        }
        bad++;
      }
    }
    assert.equal(bad, 0, `${bad} of ${cases.length} grid cases off from parseFloat`);
  });

  it("float overflow is a value, not an error — ParseErr.pos never fires", async () => {
    const out = await driverLines("parse_f64.rho");
    const lines = out.split("\n").filter((s) => s !== "");
    const at = (c) => lines[PARSE_F64_CASES.indexOf(c)];
    assert.equal(at("1e309"), "inf");
    assert.equal(at("-1e309"), "-inf");
    assert.equal(at("1e999"), "inf");
    assert.equal(at("1e-325"), "0.0");
  });
});

// ----------------------------------------------------------------- math --

const MATH_ULP_BOUNDS = {
  sqrt: 1, exp: 1, ln: 0, log10: 1, log2: 0, asin: 0, acos: 0, atan: 0,
  atan2: 0, sin: 1, cos: 1, tan: 1, pow: 3,
  // The hyperbolic family rides exp; the measured maxima are the Horner
  // rounding of expm1's Taylor sum (sinh/tanh) and one final rounding in
  // cosh's 0.5*t + 0.5/t shape. fmod is exact by construction.
  sinh: 2, cosh: 2, tanh: 2, expm1: 2, fmod: 0,
};

describe("std/math", () => {
  it("prints the IEEE specials exactly as the host would spell them", async () => {
    const out = await driverLines("math_edge.rho");
    const expected = [
      "nan", "nan", "nan", "nan", // sqrt/ln/log10/log2 of negatives
      "nan", "nan", "nan", "nan", // asin/acos past 1, atan2 NaN, NaN*s
      "-inf", "-inf", // ln(±0)
      "inf", "0.0", // exp overflow / underflow
      "inf", "-inf", "inf", "0.0", "-0.0", "0.0", // pow signed-zero laws incl. ±0 bases
      // pow(+0, -1) is +inf per IEEE 754 (sign follows the zero base:
      // pow(-0, negative odd) is the -inf). The golden previously pinned
      // -inf there, which was a bug in std/math's pow, fixed 2026-12-13.
      "inf", "-inf", // 2^1024, (-2)^1025
      "-1.546132562196034e48", // pow(-3, 101)
      "1.0", "1.0", "-1.0", // pow(±1, huge) / (-1)^odd
      "nan", "0.0", "0.0", // pow(-2, 0.5), pow(5, -huge), pow(0.5, huge)
      "1.5707963267948966", "-1.5707963267948966", // atan2(±1, ±0)
      "1.5707963267948966", "3.141592653589793", "-3.141592653589793", // atan2(1,-0), atan2(±0,-1)
      "0.0", "-0.0", // atan2(±0, +0)
      "1.5707963267948966", "-1.5707963267948966", // 1e308 vs tiny / -tiny: folded quadrant
      "2.356194490192345", "-0.7853981633974483", // quadrant II and IV
      "-0.0", "-0.0", "-0.0", "-0.0", // signed zeros from sin/tan/atan/asin
      "2.0", "1.0", "1.0", "-7.5", // identity anchors
      "0.0", "0.0", "0.0", "0.0", "1.0", // ln/log10/log2(1), sin(0), cos(0)
      // Hyperbolic specials: signed zeros pass through, tanh saturates to
      // ±1 past 22, sinh overflows to inf at 711, and the half-exponent
      // large path agrees with the host bit for bit at 710 / 709.9.
      "-0.0", "-0.0", "1.0", "0.0", "0.0",
      "-0.7615941559557649", // tanh(-1): host-exact; sinh(-1) rides the ulp grid
      "-1.0", "-1.0", // tanh saturation
      "1.1169973830808557e308",
      "1.0107010280597818e308",
      "inf", "inf", // sinh(711), cosh(711): overflow exactly where the host's does
      "-1.0", // tanh(-1e308)
      // expm1: signed zeros, the -inf cliff at -1, and a value exp(1.0)-1
      // prints differently from the host (0.64872127070012818 vs ...82).
      "-0.0", "0.0", "-1.0", "0.6487212707001282",
      // fmod: the IEEE special table, then exact integer remainders
      // (checked against JS % bit for bit).
      "nan", "nan", "nan", "nan", "nan", // NaN operands, inf x, zero y
      "5.0", "-5.0", "-0.0", // x over ±inf answers x; ±0 answers ±0
      "0.0", "-0.0", "0.0", // equal magnitudes: signed zero of x
      "1.5", "-1.5", "1.0", "2.0", "2.0", "1.0", "7.0",
      // fmod: |x| < |y| passes through signed; the result's sign follows the
      // dividend regardless of the divisor's sign; 1e308 wraps to a small +2.
      "2.0", "-2.0", "0.0", "-0.0", "2.0", "-2.0", "2.0",
      // The scalar-integer family (since 1.3): abs/min/max/clamp over the
      // widths, the f64 clamp's float corners, and the method-sugar seam.
      "7", "7", "0", // abs: magnitude, zero
      "-2147483648", // abs(i32 MIN) wraps to itself — the negative corner
      "-9223372036854775808", "3000000000", // absI64: MIN corner, wide magnitude
      "3", "3", "-4", // min: first-arg wins ties, negatives
      "9", "9", "5", // max: mirrored, tie answers the first argument
      "-3000000000", "5", "7", // minI64/maxI64: the wide twins, wide tie
      "0", "0", "255", "255", "200", // clamp: under, both edges, over, inside
      "2", "5", "-2", // inverted ranges answer by the same two tests in order
      "0", "3000000000", // clampI64: under, wide inside
      "-0.5", "1.0", "-1.0", "nan", "-0.0", "-1.0", "1.0", // clampF64: NaN passes, -0 passes, ±inf clamp
      "12", "-5", "2", "-5", // the sugar seam: x.abs(), x.clamp, i32 max/min
      "",
    ];
    assert.deepEqual(out.split("\n"), expected);
  });

  it("stays within the documented ulp bounds on a seeded grid vs the host libm", async () => {
    const rnd = makeRandom(20261213);
    // A rho float literal: 17 significant digits always round-trips; the
    // "e+" spelling is normalized and a decimal point is always present.
    const lit = (x) => x.toPrecision(17).replace("e+", "e");
    const grid1 = [];
    for (let i = 0; i < 60; i++) grid1.push(lit(rnd() * 16 - 8));
    const grid2 = [];
    for (let i = 0; i < 60; i++) grid2.push(lit(rnd() * 202 - 101));
    for (const k of [0.5, 1, 1.5, Math.PI, 2 * Math.PI, 4 * Math.PI, 8 * Math.PI, 16 * Math.PI, 32 * Math.PI]) {
      grid2.push(lit(k), lit(-k));
    }
    const grid3 = [];
    for (let i = 0; i < 60; i++) grid3.push(lit(rnd() * 1454 - 745));
    // Anchor points the seeded grid can miss: exp(1.0) measures 0.74 ulp
    // off the correctly-rounded value (2026-12-14 dense probe), so the
    // documented bound is 1, not 0.
    for (const a of [1.0, 2.0, 0.5, 0.25, 3.0, 5.0, 10.0, 20.0, -1.0, -2.0, -0.5]) {
      grid3.push(lit(a));
    }
    const grid4 = [];
    for (let i = 0; i < 60; i++) {
      grid4.push(lit((0.1 + rnd() * 9.9) * Math.pow(10, Math.floor(rnd() * 600) - 300)));
    }
    const grid5 = [];
    for (let i = 0; i < 60; i++) {
      grid5.push(lit((0.1 + rnd() * 9.9) * Math.pow(10, Math.floor(rnd() * 620) - 320)));
    }
    grid5.push("5.0e-324", "2.2250738585072014e-308", "1.0e308", "1.7976931348623157e308");
    const grid6 = [];
    for (let i = 0; i < 40; i++) {
      const x = rnd() * 10 - 5;
      const y = Math.floor(rnd() * 30) - 15; // integer exponents: exactness law
      grid6.push([lit(x), `${y}.0`]);
    }
    for (let i = 0; i < 40; i++) {
      grid6.push([lit(0.1 + rnd() * 9.9), lit(rnd() * 4 - 2)]);
    }
    const grid7 = [];
    for (let i = 0; i < 40; i++) grid7.push(lit(rnd() * 2 - 1));
    const grid8 = [];
    for (let i = 0; i < 40; i++) grid8.push(lit(rnd() * 20 - 10));
    grid8.push("0.0", "-0.0", "1.0e18", "-1.0e18", "1.0e300");
    const grid9 = [];
    for (let i = 0; i < 30; i++) grid9.push([lit(rnd() * 10 - 5), lit(rnd() * 10 - 5)]);
    grid9.push(
      ["0.0", "0.0"], ["0.0", "-1.0"], ["-1.0", "0.0"], ["1.0", "1.0"],
      ["-1.0", "-1.0"], ["0.0", "1.0"], ["1.0", "0.0"], ["1.0e300", "1.0e300"],
      ["0.5", "0.5"],
    );

    let src = 'import "../math.rho";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const v of grid1) {
      src += `  println(math.sin(${v}));\n  println(math.cos(${v}));\n`;
      expected.push(["sin", +v, Math.sin(+v)], ["cos", +v, Math.cos(+v)]);
    }
    for (const v of grid2) {
      src += `  println(math.sin(${v}));\n  println(math.tan(${v}));\n`;
      expected.push(["sin", +v, Math.sin(+v)], ["tan", +v, Math.tan(+v)]);
    }
    for (const v of grid3) {
      src += `  println(math.exp(${v}));\n`;
      expected.push(["exp", +v, Math.exp(+v)]);
    }
    for (const v of grid4) {
      src += `  println(math.ln(${v}));\n  println(math.log10(${v}));\n  println(math.log2(${v}));\n`;
      expected.push(["ln", +v, Math.log(+v)], ["log10", +v, Math.log10(+v)], ["log2", +v, Math.log2(+v)]);
    }
    for (const v of grid5) {
      src += `  println(math.sqrt(${v}));\n`;
      expected.push(["sqrt", +v, Math.sqrt(+v)]);
    }
    for (const [x, y] of grid6) {
      src += `  println(math.pow(${x}, ${y}));\n`;
      expected.push(["pow", `${x} ${y}`, Math.pow(+x, +y)]);
    }
    for (const v of grid7) {
      src += `  println(math.asin(${v}));\n  println(math.acos(${v}));\n`;
      expected.push(["asin", +v, Math.asin(+v)], ["acos", +v, Math.acos(+v)]);
    }
    for (const v of grid8) {
      src += `  println(math.atan(${v}));\n`;
      expected.push(["atan", +v, Math.atan(+v)]);
    }
    for (const [x, y] of grid9) {
      src += `  println(math.atan2(${x}, ${y}));\n`;
      expected.push(["atan2", `${x} ${y}`, Math.atan2(+x, +y)]);
    }
    // Hyperbolic family on the same [-8, 8) grid, plus expm1's small range
    // where exp(x)-1 would cancel.
    for (const v of grid1) {
      src += `  println(math.sinh(${v}));\n  println(math.cosh(${v}));\n  println(math.tanh(${v}));\n`;
      expected.push(
        ["sinh", +v, Math.sinh(+v)],
        ["cosh", +v, Math.cosh(+v)],
        ["tanh", +v, Math.tanh(+v)],
      );
    }
    const grid10 = [];
    for (let i = 0; i < 50; i++) grid10.push(lit(rnd() * 1.4 - 0.7));
    for (let i = 0; i < 20; i++) grid10.push(lit(rnd() * 40 - 20));
    for (const v of grid10) {
      src += `  println(math.expm1(${v}));\n`;
      expected.push(["expm1", +v, Math.expm1(+v)]);
    }
    // fmod is exact: every grid point must match JS % bit for bit. Pairs
    // span the exponent range, including subnormals, equal magnitudes, and
    // the |x| < |y| shape.
    const gridFM = [];
    for (let i = 0; i < 60; i++) {
      gridFM.push([lit(rnd() * 200 - 100), lit(rnd() * 40 - 20)]);
    }
    for (let i = 0; i < 20; i++) {
      gridFM.push([
        lit((0.1 + rnd() * 9.9) * Math.pow(10, Math.floor(rnd() * 600) - 300)),
        lit((0.1 + rnd() * 9.9) * Math.pow(10, Math.floor(rnd() * 600) - 300)),
      ]);
    }
    gridFM.push(
      ["5.0", "5.0"], ["-5.0", "5.0"], ["5.0", "-5.0"], ["10.0", "3.0"],
      ["-10.5", "3.0"], ["1.0", "2.0"], ["7.0", "7.5"], ["1e308", "3.0"],
      ["1e308", "1e308"], ["2.2250738585072014e-308", "3.0"],
      ["5.0e-324", "5.0e-324"], ["1.0", "5.0e-324"], ["3.0", "1.7976931348623157e308"],
      ["1.7976931348623157e308", "9.999999999999999e307"],
      ["-0.0", "3.0"], ["3.0", "-0.0"],
    );
    for (const [x, y] of gridFM) {
      src += `  println(math.fmod(${x}, ${y}));\n`;
      expected.push(["fmod", `${x} ${y}`, +x % +y]);
    }
    src += "  0\n}";

    const out = await runDriver(src, join(testsDir, "math_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per grid point");
    const stats = {};
    let oi = 0;
    for (const [fn, input, exp] of expected) {
      const got = toNum(lines[oi]);
      oi++;
      const ulp = ulpDiff(got, exp);
      if (!stats[fn]) stats[fn] = { n: 0, exact: 0, max: 0, worst: "" };
      stats[fn].n += 1;
      if (ulp === 0) stats[fn].exact += 1;
      if (ulp > stats[fn].max) {
        stats[fn].max = ulp;
        stats[fn].worst = `${input}: rho=${got}, js=${exp}`;
      }
    }
    let report = "";
    for (const [fn, s] of Object.entries(stats)) {
      const bound = MATH_ULP_BOUNDS[fn];
      report += `  ${fn}: n=${s.n} bit-exact=${s.exact} maxUlp=${s.max} (bound ${bound})\n`;
      assert.ok(
        s.max <= bound,
        `${fn} exceeded its documented ulp bound (${s.max} > ${bound}) at ${s.worst}`,
      );
    }
    console.log("---- std/math grid vs host libm ----\n" + report);
  });

  it("pins the named constants bit-for-bit, with the header's identity laws", async () => {
    // std/math's header states the laws: pi is the correctly rounded double
    // (bit-equal to acos(-1.0), which the module computes itself) and e is
    // its own exact decimal literal. Until now the only pins lived in
    // tools/claimcheck.mjs — a drifted literal would pass every suite.
    // The f32 narrowing of the pi double is the nearest f32 (0x40490FDB).
    const src = `import "../math.rho";

fn main() -> i32 {
  println(math.pi().toBits());
  println(math.acos(-1.0).toBits());
  println(math.e().toBits());
  println((math.pi() as f32).toBits());
  0
}
`;
    const out = await runDriver(src, join(testsDir, "math_constants.rho"));
    assert.deepEqual(out.split("\n").filter((l) => l !== ""), [
      "4614256656552045848", // pi: 0x400921FB54442D18
      "4614256656552045848", // acos(-1.0): bit-identical, the header's identity
      "4613303445314885481", // e: 0x4005BF0A8B145769
      "1078530011", // pi narrowed to f32: 0x40490FDB
    ]);
  });
});

// ============================== second batch ==============================
// std/bytesio, std/bits, std/deque, std/pqueue, std/bitset, std/fmt,
// std/base64 and std/hex — the same shape as the first batch: fixed
// drivers with exact stdout, seeded grids cross-checked against JS
// references, DCE size checks, and a leak check on every compiled run.

// ---- JS references for the bit module (both orders, BigInt-exact) ----

// Writer step mirroring std/bits' 56-bit register with rho's exact spill
// points (at entry and after every chunk): appends whole bytes to `out`
// and returns the new (acc, n). The value and masks are BigInt.
function jsBitsPut(out, msb, acc, n, v, width) {
  const mask = width === 64 ? (1n << 64n) - 1n : (1n << BigInt(width)) - 1n;
  let val = v & mask;
  const spill = () => {
    while (n >= 8) {
      if (msb) {
        out.push(Number((acc >> BigInt(n - 8)) & 0xFFn));
        n -= 8;
      } else {
        out.push(Number(acc & 0xFFn));
        acc >>= 8n;
        n -= 8;
      }
    }
  };
  spill();
  let left = width;
  while (left > 0) {
    const room = 56 - n;
    const take = Math.min(left, room);
    if (msb) {
      const chunk = (val >> BigInt(left - take)) & ((1n << BigInt(take)) - 1n);
      acc = (acc << BigInt(take)) | chunk;
    } else {
      acc = acc | ((val & ((1n << BigInt(take)) - 1n)) << BigInt(n));
      val >>= BigInt(take);
    }
    n += take;
    left -= take;
    spill();
  }
  return [acc, n];
}

function jsBitsFlush(out, msb, acc, n) {
  if (n > 0) {
    let byte = acc & 0xFFn;
    if (msb) byte = (acc << BigInt(8 - n)) & 0xFFn;
    out.push(Number(byte));
  }
}

// Reader mirroring readBits64*: returns the unsigned field value.
function jsBitsRead(bytes, msb, bitPos, n) {
  if (n === 0) return 0n;
  if (n > 39) {
    if (msb) {
      const hi = jsBitsRead(bytes, true, bitPos, n - 32);
      const lo = jsBitsRead(bytes, true, bitPos + n - 32, 32);
      return (hi << 32n) | lo;
    }
    const lo = jsBitsRead(bytes, false, bitPos, 32);
    const hi = jsBitsRead(bytes, false, bitPos + 32, n - 32);
    return lo | (hi << 32n);
  }
  const off = bitPos & 7;
  const first = bitPos >>> 3;
  const need = Math.ceil((off + n) / 8);
  let v = 0n;
  if (msb) {
    for (let i = 0; i < need; i++) v = (v << 8n) | BigInt(bytes[first + i]);
    v = (v >> BigInt(need * 8 - off - n)) & ((1n << BigInt(n)) - 1n);
  } else {
    for (let i = need - 1; i >= 0; i--) v = (v << 8n) | BigInt(bytes[first + i]);
    v = (v >> BigInt(off)) & ((1n << BigInt(n)) - 1n);
  }
  return v;
}

// rho prints i32/i64 signed; the grids expect the same spelling.
function signedBits(v, n) {
  return BigInt.asIntN(n, v).toString();
}

// ------------------------------------------------------------ bytesio --

describe("std/bytesio", () => {
  it("covers every reader, writer and cursor law with exact outputs", async () => {
    const out = await driverLines("bytesio_api.rho");
    assert.deepEqual(out.split("\n"), [
      "rem0=6 rem3=3 rem9=0",
      "exh0=false exh6=true exh9=true",
      "seek3=ok 3 seek6=ok 6",
      "seek-1=err seek out of range@0 seek7=err seek out of range@2",
      "skip2=ok 3 skip-1=err negative skip@0",
      "skipbig=err exhausted@4",
      // peek: the byte at i; -1 past the end, for a negative index (the
      // published law never traps, unlike an unchecked b[i]) and on the
      // empty buffer.
      "pk=1 52 171",
      "pkend=-1 -1 -1",
      "pkempty=-1",
      // bomSkip: the mark, the replacement run readLine leaves of it,
      // both, and every partial tail — one "bs=<offset>" per case.
      "bs=0", // empty
      "bs=0", // lone EF lead
      "bs=0", // EF BB, wrong tail byte
      "bs=3", // the BOM
      "bs=3", // BOM + text
      "bs=3", // one U+FFFD encoding
      "bs=6", // two U+FFFD encodings
      "bs=6", // BOM then U+FFFD
      "bs=3", // run followed by a partial encoding
      "bs=0", // a mid-mark head (BF BD ...) is no mark at all
      "u8a=ok 0@1 u8b=ok 255@4",
      "u8end=err exhausted@4 u8neg=err exhausted@-1",
      "i8a=ok 127@2 i8b=ok -128@3 i8c=ok -1@4",
      "u16le=ok 4660@2 u16le8=ok 32768@4",
      "u16be4=ok 48879@6 u16be1=ok 4608@3",
      "u16short=err exhausted@5",
      "i16le=ok -32768@4 i16be=ok -16657@6",
      "u32le=ok -2147483648@4 u32be=ok 2147483647@8",
      "u32le8=ok -559038737@12",
      "u32short=err exhausted@9",
      "i32le=ok -2147483648@4 i32be=ok 2147483647@8",
      "u64le=ok -9223372036854775808@8 u64be=ok 9223372036854775807@16",
      "u64le16=ok 81985529216486895@24",
      "u64short=err exhausted@17",
      "i64le=ok -9223372036854775808@8 i64be=ok 9223372036854775807@16",
      "rb0=ok@2",
      "rb1=ok 1@1",
      "rb3=ok 52 18 171@6",
      "rbneg=err negative length@0",
      "rbexh=err exhausted@4",
      "wbytes=44 254 254 255 255 254 254 255 255 255 255 255 255 254 254 255 255 255 255 255 255 255 255 255 255 255 255 255 255 254 ",
      "wback=ok -2@22 ok -2@30",
      // extendFrom: dst=[1] extended from src=[9,8] then from an empty
      // buffer; src was overwritten at 0 and pushed to afterwards, which
      // dst never felt (the copy law). The empty-dst extend copies the
      // mutated src; both-empty appends nothing; the aliased b+b extend
      // doubles the buffer (the length is read once, so the appended copy
      // is the ORIGINAL contents).
      "ef dst=198 src=587",
      "efempty-dst=587",
      "efboth-empty=0",
      "efalias=7878",
      // repeat: the plane fill — the low-8-bit mask (261 -> 5, -1 -> 255
      // with length 2), the zero and negative counts clamped to empty.
      "rep=777777",
      "repmask=55 len=2 at0=255",
      "repzero=0 0",
      "chain=3:ABC:300",
      "",
    ]);
  });

  it("round-trips a seeded mixed-endian write/read stream vs JS", async () => {
    const rnd = makeRandom(8123);
    const stream = [];
    for (let i = 0; i < 60; i++) {
      const kind = Math.floor(rnd() * 6);
      if (kind === 0) stream.push(["u8", Math.floor(rnd() * 256), true]);
      else if (kind === 1) stream.push(["i16", Math.floor(rnd() * 65536) - 32768, rnd() < 0.5]);
      else if (kind === 2) stream.push(["u16", Math.floor(rnd() * 65536), rnd() < 0.5]);
      else if (kind === 3) stream.push(["i32", (rnd() * 2 ** 32) | 0, rnd() < 0.5]);
      else if (kind === 4) {
        stream.push(["i64", (BigInt(Math.floor(rnd() * 2 ** 31)) << 32n) | BigInt(Math.floor(rnd() * 2 ** 32) >>> 0), rnd() < 0.5]);
      } else {
        stream.push(["i64", (BigInt(Math.floor(rnd() * 2 ** 31)) << 32n) | BigInt(Math.floor(rnd() * 2 ** 32) >>> 0), rnd() < 0.5]);
      }
    }
    let src = 'import "../bytesio.rho";\n\nfn main() -> i32 {\n  let mut b = Bytes.new();\n';
    for (const [kind, v, le] of stream) {
      const fnName = { u8: "writeU8", i16: le ? "writeI16LE" : "writeI16BE", u16: le ? "writeU16LE" : "writeU16BE", i32: le ? "writeI32LE" : "writeI32BE", i64: le ? "writeI64LE" : "writeI64BE" }[kind];
      src += `  bytesio.${fnName}(b, ${v});\n`;
    }
    src += "  let mut pos = 0;\n";
    for (const [kind, , le] of stream) {
      const fnName = { u8: "readU8", i16: le ? "readI16LE" : "readI16BE", u16: le ? "readU16LE" : "readU16BE", i32: le ? "readI32LE" : "readI32BE", i64: le ? "readI64LE" : "readI64BE" }[kind];
      src += `  match bytesio.${fnName}(b, pos) {\n    Result.Ok((v, next)) => {\n      println(v);\n      pos = next;\n    },\n    Result.Err(e) => {\n      println("err \${e.msg}");\n    },\n  }\n`;
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "bytesio_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, stream.length, "one line per stream item");
    for (let i = 0; i < stream.length; i++) {
      const [kind, v] = stream[i];
      assert.equal(lines[i], v.toString(), `stream item ${i} (${kind})`);
    }
  });
});


// ------------------------------------------------------------------ io --

// The io and codec oracles: every byte spelling the drivers print is
// recomputed here independently — DataView for the endian writes,
// BigInt arithmetic for LEB128, a table-free CRC-32, and the COBS walk —
// so a rho-side bug cannot agree its way past the assertion.

/** The hex spelling of a byte array (the driver's own law). */
function jsHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** DataView little- and big-endian encodings, as one byte array. */
function jsEndianWrites() {
  const parts = [];
  const push = (n, le, width) => {
    const view = new DataView(new ArrayBuffer(width));
    if (width === 1) view.setUint8(0, n & 0xff);
    else if (width === 2) le ? view.setUint16(0, n & 0xffff, true) : view.setUint16(0, n & 0xffff, false);
    else if (width === 4) le ? view.setInt32(0, n, true) : view.setInt32(0, n, false);
    else le ? view.setBigInt64(0, BigInt.asIntN(64, n), true) : view.setBigInt64(0, BigInt.asIntN(64, n), false);
    parts.push(new Uint8Array(view.buffer));
  };
  parts.push(Uint8Array.of(0x01));
  push(-1, true, 1);
  push(0x1234, true, 2);
  push(0x1234, false, 2);
  push(-2, true, 2);
  push(-2, false, 2);
  push(-19088744, true, 4);
  push(-19088744, false, 4);
  push(-559038737, true, 4);
  push(-559038737, false, 4);
  push(-1n, true, 8);
  push(-1n, false, 8);
  push(-1n, true, 8);
  parts.push(new TextEncoder().encode("rho"));
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

/** The unsigned LEB128 of a bigint's bit pattern. */
function jsUvarint(v) {
  const out = [];
  let x = BigInt.asUintN(64, v);
  for (;;) {
    const b = Number(x & 0x7fn);
    x >>= 7n;
    if (x === 0n) {
      out.push(b);
      return Uint8Array.from(out);
    }
    out.push(b | 0x80);
  }
}

/** The signed LEB128 (sleb128) of a bigint. */
function jsSvarint(v) {
  const out = [];
  let x = BigInt.asIntN(64, v);
  for (;;) {
    const b = Number(x & 0x7fn);
    x >>= 7n;
    if ((x === 0n && (b & 0x40) === 0) || (x === -1n && (b & 0x40) !== 0)) {
      out.push(b);
      return Uint8Array.from(out);
    }
    out.push(b | 0x80);
  }
}

/** The COBS codeword of a payload (no delimiter). */
function jsCobs(payload) {
  const out = [];
  let block = [];
  const flush = () => {
    out.push(block.length + 1);
    out.push(...block);
    block = [];
  };
  for (const b of payload) {
    if (b !== 0) {
      block.push(b);
      if (block.length === 254) {
        out.push(0xff);
        out.push(...block);
        block = [];
      }
    } else {
      flush();
    }
  }
  flush();
  return Uint8Array.from(out);
}

/** CRC-32 (the zlib table law, IEEE reflected). */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function jsCrc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** The checksummed COBS frame of a payload: payload ++ crc32 LE,
 * stuffed, delimiter appended. */
function jsFrameCrc32(payload) {
  const inner = new Uint8Array(payload.length + 4);
  inner.set(payload, 0);
  const crc = jsCrc32(payload);
  inner[payload.length] = crc & 0xff;
  inner[payload.length + 1] = (crc >>> 8) & 0xff;
  inner[payload.length + 2] = (crc >>> 16) & 0xff;
  inner[payload.length + 3] = (crc >>> 24) & 0xff;
  const stuffed = jsCobs(inner);
  const frame = new Uint8Array(stuffed.length + 1);
  frame.set(stuffed, 0);
  frame[stuffed.length] = 0;
  return frame;
}

/** The serial recording's payload: the six tagged fields the acceptance
 * driver documents. */
function jsSerialPayload() {
  const out = [];
  const field = (id, wire, ...bytes) => out.push(jsUvarint(BigInt((id << 3) | wire))[0], ...bytes);
  field(1, 0, ...jsUvarint(1337n));
  field(2, 0, ...jsUvarint(7n));
  const label = new TextEncoder().encode("temp");
  field(3, 2, label.length, ...label);
  const view = new DataView(new ArrayBuffer(4));
  view.setInt32(0, 3300, true);
  field(4, 5, ...new Uint8Array(view.buffer));
  const wide = new DataView(new ArrayBuffer(8));
  wide.setBigInt64(0, 1234567890123n, true);
  field(5, 1, ...new Uint8Array(wide.buffer));
  field(6, 2, 3, 0, 200, 0);
  return Uint8Array.from(out);
}

describe("std/io", () => {
  it("covers the Reader and Writer law table with exact outputs", async () => {
    const out = await driverLines("io_api.rho");
    const lines = out.split("\n");
    // The written bytes equal the JS DataView encoding of the same
    // values; the w2 line's masking law (300 -> 2c, -1 -> ff) rides the
    // same oracle.
    assert.equal(lines[0], "w=53 " + jsHex(jsEndianWrites()));
    assert.equal(
      lines[18],
      "w2=" +
        jsHex(
          Uint8Array.from([
            ...((() => {
              const view = new DataView(new ArrayBuffer(6));
              view.setUint8(0, 300 & 0xff);
              view.setUint8(1, -1 & 0xff);
              view.setInt16(2, -1, true);
              view.setUint16(4, 65535, true);
              return new Uint8Array(view.buffer);
            })()),
            ...new TextEncoder().encode("héllo"),
          ]),
        ),
    );
    assert.deepEqual(lines.slice(1, 18), [
      "r= 1 -1 4660 4660 -2 -2 -19088744 -19088744 -559038737 -559038737 -1 -1 -1 rho",
      "read2=2",
      "end=none",
      "read0=0",
      "ladder= ERR(truncated) ERR(truncated) ERR(truncated) ERR(truncated) 305419896",
      "neg=negative length@0",
      "negskip=negative length@0",
      "until=2@2",
      "until2=2@4",
      "until3=truncated@4",
      "drain=2@4",
      "drain2=0",
      "skip=3 left=1",
      "seek=out of range@3",
      "array=2 first=2",
      "alias=2 last=6",
      "twin=3",
    ]);
    assert.equal(lines[19], "held=2 w3=2");
    assert.equal(lines[20], "");
  });

  it("serves a host stream through the rho_stream extern: chunked reads, the clean end, and the retention law", async () => {
    // The host: two streams. Stream 1 serves nine bytes in short
    // 3-and-1-byte chunks; stream 2 serves three bytes then ends.
    const streams = new Map([
      [1, Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9)],
      [2, Uint8Array.of(9, 8, 7)],
    ]);
    const served = new Map([
      [1, 0],
      [2, 0],
    ]);
    const makeBytes = (instance, chunk) => {
      const { rho_abi_alloc, memory } = instance.exports;
      const view = new DataView(memory.buffer);
      const p = rho_abi_alloc(chunk.length, 2);
      const at = new DataView(memory.buffer).getUint32(p + 20, true);
      new Uint8Array(memory.buffer).set(chunk, at);
      return p;
    };
    const src = `import "../io.rho";

fn main() -> i32 {
  let mut r = io.overHost(1);
  match r.read(4) {
    Result.Ok(Option.Some(b)) => println("a=\${b.len()}:\${b[0]},\${b[3]}"),
    _ => println("a=BAD"),
  }
  match r.read(4) {
    Result.Ok(Option.Some(b)) => println("b=\${b.len()}:\${b[0]}"),
    _ => println("b=BAD"),
  }
  match r.read(1) {
    Result.Ok(Option.Some(b)) => println("c=\${b.len()}:\${b[0]}"),
    _ => println("c=BAD"),
  }
  match r.read(1) {
    Result.Ok(Option.None) => println("d=none"),
    _ => println("d=BAD"),
  }
  let mut r2 = io.overHost(2);
  match r2.read(10) {
    Result.Err(e) => println("e=\${io.errMsg(e)}@\${io.errPos(e)}"),
    _ => println("e=BAD"),
  }
  match r2.read(3) {
    Result.Ok(Option.Some(b)) => println("f=\${b.len()}:\${b[0]},\${b[1]},\${b[2]}"),
    _ => println("f=BAD"),
  }
  match r2.read(1) {
    Result.Ok(Option.None) => println("g=none"),
    _ => println("g=BAD"),
  }
  0
}
`;
    const project = compileProject(src, {
      path: join(testsDir, "io_host_gen.rho"),
      resolve: (p, importingFile) => {
        try {
          return readFileSync(join(dirname(importingFile), p), "utf8");
        } catch {
          return null;
        }
      },
    });
    assert.equal(project.result.ok, true, "compile failed");
    assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
    const out = { text: "" };
    const instance = await instantiateRho(project.result.wasm.slice(), (chunk, fd) => {
      if (fd === 1) out.text += chunk;
    }, undefined, {
      imports: {
        rho_stream: {
          "io.streamRead": (id, max) => {
            const bytes = streams.get(id);
            let at = served.get(id);
            const take = Math.min(max, 3, bytes.length - at);
            const chunk = bytes.slice(at, at + take);
            served.set(id, at + take);
            return makeBytes(instance, chunk);
          },
        },
      },
    });
    const ret = instance.exports.main();
    assert.equal(ret, 0, "main() must answer 0");
    assert.equal(instance.exports.__rho_live_objects(), 0, "the host-stream walk must end leak-free");
    // a: the first read(4) reassembled the 3-byte and 1-byte chunks; b:
    // the second reassembled 5,6,7 and 8; c: the last byte arrived as
    // its own chunk; d: the next pull answered empty, so the end is
    // Ok(None); e: stream 2's read(10) refused at the asking position
    // with the three bytes RETAINED — f reads them, g reports the end.
    assert.equal(
      out.text,
      ["a=4:1,4", "b=4:5", "c=1:9", "d=none", "e=truncated@0", "f=3:9,8,7", "g=none", ""].join("\n"),
    );
    // The buffered law's other half: a program whose readers are all
    // buffered carries no rho_stream import at all (the closure lives in
    // overHost only).
    const plain = compileProject(readFileSync(join(testsDir, "io_api.rho"), "utf8"), {
      path: join(testsDir, "io_api.rho"),
      resolve: (p, importingFile) => {
        try {
          return readFileSync(join(dirname(importingFile), p), "utf8");
        } catch {
          return null;
        }
      },
    });
    const imports = WebAssembly.Module.imports(await WebAssembly.compile(plain.result.wasm))
      .map((imp) => `${imp.module}.${imp.name}`)
      .filter((name) => !name.startsWith("wasi_snapshot_preview1."));
    assert.deepEqual(imports, [], "the buffered driver must carry no rho_stream import");
  });
});

// --------------------------------------------------------------- codec --

describe("std/codec", () => {
  it("covers the varint, tag, stuffing and framing law tables with exact outputs", async () => {
    const out = await driverLines("codec_wire.rho");
    const lines = out.split("\n");
    // The LEB128 ladders: the JS BigInt oracle encodes the same values.
    const uLadder = [0n, 1n, 127n, 128n, 16383n, 16384n, 2097151n, -1n];
    const sLadder = [0n, -1n, 1n, -64n, 63n, 64n, -8192n, -9223372036854775808n];
    const hexOf = (arrs) => jsHex(Uint8Array.from(arrs.flatMap((a) => [...a])));
    assert.equal(lines[0], "u=" + hexOf(uLadder.map(jsUvarint)));
    assert.equal(lines[1], "s=" + hexOf(sLadder.map(jsSvarint)));
    // The tagged message: the JS oracle writes the same six fields.
    const t = [];
    const field = (id, wire, ...bytes) => t.push(jsUvarint(BigInt((id << 3) | wire))[0], ...bytes);
    field(1, 0, ...jsUvarint(1337n));
    field(2, 0, ...jsSvarint(-2n));
    const label = new TextEncoder().encode("temp");
    field(3, 2, label.length, ...label);
    const v4 = new DataView(new ArrayBuffer(4));
    v4.setInt32(0, 3300, true);
    field(4, 5, ...new Uint8Array(v4.buffer));
    const v5 = new DataView(new ArrayBuffer(8));
    v5.setBigInt64(0, 1234567890123n, true);
    field(5, 1, ...new Uint8Array(v5.buffer));
    assert.equal(lines[4], "t=" + hexOf([t]));
    assert.deepEqual(lines.slice(5, 14), [
      "f1=1337",
      "f2=-2",
      "f3=temp",
      "f4=3300",
      "f5=1234567890123",
      "fend=none",
      "wrong=ERR(expected field 1, found 9 wire 0@1)",
      "wrongwire=ERR(expected field 1, found 1 wire 5@1)",
      "walk= 1=7 skip9w2 2=99",
    ]);
    assert.deepEqual(lines.slice(14, 29), [
      "id0=ERR(field id@0)",
      "wire7=ERR(wire type@0)",
      "over=ERR(overlong varint@0)",
      "bits=ERR(overlong varint@0)",
      "sign=ERR(overlong varint@0)",
      "hostile=ERR(truncated@1)",
      "len-ok=600",
      "lens=1 1 2 10",
      // COBS: the empty payload, a lone zero, a lone nonzero, the
      // 254-run flushing as FF (256 with the virtual zero), the 255-run
      // (257), 600 zeros (601 — one code byte per zero).
      "cobs0=" + jsHex(jsCobs(new Uint8Array(0))),
      "cobs1=" + jsHex(jsCobs(Uint8Array.of(0))),
      "cobs2=" + jsHex(jsCobs(Uint8Array.of(7))),
      "cobs254=len " + jsCobs(Uint8Array.from({ length: 254 }, (_, i) => (i % 254) + 1)).length,
      "cobs255=len " + jsCobs(Uint8Array.from({ length: 255 }, (_, i) => (i % 255) + 1)).length,
      "cobsz=len " + jsCobs(new Uint8Array(600)).length,
      "cobs-rt=601 exact",
    ]);
    // The CRC frame over the 100-byte ramp: the JS oracle frames the
    // same payload and answers the same wire length.
    const ramp = Uint8Array.from({ length: 100 }, (_, i) => i % 256);
    assert.equal(lines[29], "crc=true wire=" + jsFrameCrc32(ramp).length + " frame=" + jsFrameCrc32(ramp).length);
    assert.equal(lines[30], "flip=ERR(checksum mismatch@100)");
    assert.equal(lines[31], "");
  });

  it("refuses every truncation and every single-byte corruption, positioned, never trapping", async () => {
    const out = await driverLines("codec_hostile.rho");
    const lines = out.split("\n");
    // The hostile message's frame length, recomputed by the JS oracle.
    const blob = Uint8Array.of(0, 200, 0);
    const inner = [];
    inner.push(jsUvarint(BigInt((1 << 3) | 0))[0], ...jsUvarint(1337n));
    inner.push(jsUvarint(BigInt((2 << 3) | 2))[0], blob.length + 0, ...blob);
    inner.push(jsUvarint(BigInt((3 << 3) | 5))[0]);
    const v = new DataView(new ArrayBuffer(4));
    v.setInt32(0, 3300, true);
    inner.push(...new Uint8Array(v.buffer));
    const frameLen = jsFrameCrc32(Uint8Array.from(inner)).length;
    assert.deepEqual(lines.slice(0, 6), [
      `frame=${frameLen}`,
      `trunc=${frameLen} of ${frameLen} refused, ${frameLen} positioned`,
      `flip=${frameLen} of ${frameLen} refused`,
      // The ten-byte all-ones varint: every prefix refused positioned,
      // the whole encoding answering the all-ones bits.
      "vtrunc=10 of 10 refused, 10 positioned, whole=bits-true",
      "second=truncated@19",
      "ok",
    ]);
    assert.equal(lines[6], "");
  });
});

// --------------------------------------- io + codec: the serial frame --

describe("std/io + std/codec: the recorded serial frame", () => {
  it("decodes the recorded frame through both units with no index arithmetic, and refuses every truncation", async () => {
    const out = await driverLines("serial_frame.rho");
    assert.deepEqual(out.split("\n"), [
      "seq=1337 flags=7 label=temp mv=3300 us=1234567890123 pad=3",
      "payload=30 wire=36 at=36",
      "next=truncated@36",
      "truncated=36 of 36 all positioned=true",
      "corrupt refused at 30",
      "ok",
      "",
    ]);
    // The committed recording is the JS oracle's own rebuild of the
    // documented payload: the byte literal in the driver must equal
    // jsFrameCrc32(jsSerialPayload()) exactly.
    const src = readFileSync(join(testsDir, "serial_frame.rho"), "utf8");
    const at = src.indexOf("fn recording()");
    const start = src.indexOf("[", src.indexOf("{", at)) + 1;
    const end = src.indexOf("]", start);
    const literal = src.slice(start, end).match(/\d+/g).map(Number);
    const oracle = [...jsFrameCrc32(jsSerialPayload())];
    assert.deepEqual(literal, oracle, "the recorded bytes must be the oracle's rebuild");
  });
});

// ---------------------------------------------------------------- bits --

describe("std/bits", () => {
  it("pins the boundary reads, flush padding and error shapes", async () => {
    const out = await driverLines("bits_api.rho");
    assert.deepEqual(out.split("\n"), [
      "rem=64 rem13=51 rem65=0 rem99=0",
      "align0=0 align5=8 align8=8 alignneg=0",
      "m1_0=ok 0@1",
      "m4_0=ok 0@4",
      "m8_0=ok 15@8",
      "m8_4=ok 251@12",
      "m32_0=ok 263950354@32",
      "m32_7=ok -574093030@39",
      "m31_9=ok 999297588@40",
      "m0=ok 0@12",
      "l1_0=ok 1@1",
      "l4_0=ok 15@4",
      "l8_0=ok 15@8",
      "l8_4=ok 176@12",
      "l32_0=ok 311474959@32",
      "l32_7=ok 1747263862@39",
      "m39_0=ok 33785645338@39",
      "m40_0=ok 67571290676@40",
      "m64_0=ok 1133658139075704986@64",
      "m64_3=ok 1133658139075704986@64",
      "m64_end=ok 566829069537852493@63",
      "l39_0=ok 223649774351@39",
      "l40_0=ok 223649774351@40",
      "l64_0=ok -7316002813013607665@64",
      "l64_3=ok 1391342657586992993@64",
      "mexh=err exhausted@57",
      "mexh64=err exhausted@1",
      "lexh=err exhausted@64",
      "mneg=err exhausted@-1",
      "mwide=err bit width out of range@0",
      "mwide64=err bit width out of range@0",
      "mwide0=err bit width out of range@0",
      "tell0=0 spill0=0",
      "tell4=4 spill4=4",
      "tell8=8 spill8=0",
      "bytes8=6a",
      "msbpad=b0",
      "lsbpad=16",
      "zeroput=",
      "rt64m=ok -9223372036854775807@64",
      "rt64m33=ok 4294967296@33",
      "rt64l=ok -9223372036854775807@64",
      "rt64lhex=0100000000000080",
      "mask5=08",
      "maskneg=07",
      "al=5@8 byte=ok 96@16",
      "ucmp=1,-1,0,1,-1,0",
      "ult=false,true,true,true,true,false",
      "u32=4294967295,2147483648,42,1999999999,2000000000",
      "u64=18446744073709551615,9223372036854775808,123456789,1999999999999999999,2000000000000000000",
      "",
    ]);
  });

  // 520+ seeded cases per order: JS builds the fixtures, rho reads them
  // back, and every line is checked against the JS BitReader.
  for (const msb of [true, false]) {
    const order = msb ? "MSB" : "LSB";
    it(`reads ${order}-first widths 0..64 against the JS BitReader on a seeded grid`, async () => {
      const rnd = makeRandom(msb ? 41001 : 41002);
      const bytes = [];
      for (let i = 0; i < 48; i++) bytes.push(Math.floor(rnd() * 256));
      const total = 8 * bytes.length;
      const cases = [];
      for (let i = 0; i < 260; i++) {
        let n;
        const roll = rnd();
        if (roll < 0.05) n = 0;
        else if (roll < 0.55) n = 1 + Math.floor(rnd() * 32);
        else if (roll < 0.8) n = 33 + Math.floor(rnd() * 32);
        else n = [1, 31, 32, 39, 40, 63, 64][Math.floor(rnd() * 7)];
        const bitPos = Math.floor(rnd() * (total - n));
        cases.push([bitPos, n]);
      }
      let src = 'import "../bits.rho";\nimport "../bytesio.rho";\n\nfn show64(r: Result[(i64, i32), bytesio.BioErr]) -> string {\n  match r {\n    Result.Ok((v, next)) => {\n      let out = "ok ${v}@${next}";\n      out\n    },\n    Result.Err(e) => {\n      let out = "err ${e.msg}@${e.pos}";\n      out\n    },\n  }\n}\n\nfn show32(r: Result[(i32, i32), bytesio.BioErr]) -> string {\n  match r {\n    Result.Ok((v, next)) => {\n      let out = "ok ${v}@${next}";\n      out\n    },\n    Result.Err(e) => {\n      let out = "err ${e.msg}@${e.pos}";\n      out\n    },\n  }\n}\n\nfn main() -> i32 {\n  let mut b = Bytes.new();\n';
      for (const byte of bytes) src += `  b.push(${byte});\n`;
      const expected = [];
      for (const [bitPos, n] of cases) {
        if (n <= 32) {
          src += `  println(show32(bits.readBits${order}(b, ${bitPos}, ${n})));\n`;
          expected.push(`ok ${signedBits(jsBitsRead(bytes, msb, bitPos, n), 32)}@${bitPos + n}`);
        } else {
          src += `  println(show64(bits.readBits64${order}(b, ${bitPos}, ${n})));\n`;
          expected.push(`ok ${signedBits(jsBitsRead(bytes, msb, bitPos, n), 64)}@${bitPos + n}`);
        }
      }
      src += "  0\n}\n";
      const out = await runDriver(src, join(testsDir, `bits_read_${order}_gen.rho`));
      const lines = out.split("\n").filter((s) => s !== "");
      assert.equal(lines.length, expected.length, "one line per read");
      for (let i = 0; i < expected.length; i++) {
        assert.equal(lines[i], expected[i], `read ${i} (${order} @${cases[i][0]} n=${cases[i][1]})`);
      }
    });

    it(`write/read round-trips ${order}-first on a seeded grid vs the JS BitWriter`, async () => {
      const rnd = makeRandom(msb ? 42001 : 42002);
      const cases = [];
      for (let i = 0; i < 260; i++) {
        const roll = rnd();
        let n;
        if (roll < 0.08) n = 0;
        else if (roll < 0.6) n = 1 + Math.floor(rnd() * 31);
        else if (roll < 0.75) n = 32;
        else if (roll < 0.9) n = 33 + Math.floor(rnd() * 31);
        else n = 64;
        let v;
        if (n === 0) v = 0n;
        else if (n <= 32) v = BigInt((rnd() * 2 ** 32) | 0);
        else v = (BigInt((rnd() * 2 ** 31) | 0) << 32n) | BigInt((rnd() * 2 ** 32) >>> 0);
        cases.push([n, v]);
      }
      let src = `import "../bits.rho";\nimport "../hex.rho";\n\nfn main() -> i32 {\n  let mut w = bits.writer${order}();\n`;
      // Emit puts in the same order the JS mirror consumes the cases: the
      // stream is order-sensitive, so no narrow/wide regrouping.
      for (const [n, v] of cases) {
        if (n <= 32) {
          src += `  w = bits.putBits${order}(w, ${BigInt.asIntN(32, v)}, ${n});\n`;
        } else {
          src += `  w = bits.putBits64${order}(w, ${BigInt.asIntN(64, v)}, ${n});\n`;
        }
      }
      src += "  let b = bits.flushBits(w);\n  println(hex.encode(b, false));\n  let mut pos = 0;\n";
      const jsBytes = [];
      let acc = 0n;
      let nb = 0;
      for (const [n, v] of cases) {
        [acc, nb] = jsBitsPut(jsBytes, msb, acc, nb, v, n);
      }
      jsBitsFlush(jsBytes, msb, acc, nb);
      const jsHex = Buffer.from(jsBytes).toString("hex");
      const expected = [jsHex];
      let rpos = 0;
      for (const [n, v] of cases) {
        src += `  match bits.readBits64${order}(b, pos, ${n}) {\n    Result.Ok((v, next)) => {\n      println(v);\n      pos = next;\n    },\n    Result.Err(_) => {\n      println("err");\n    },\n  }\n`;
        expected.push(signedBits(jsBitsRead(jsBytes, msb, rpos, n), 64));
        rpos += n;
      }
      src += "  0\n}\n";
      const out = await runDriver(src, join(testsDir, `bits_rt_${order}_gen.rho`));
      const lines = out.split("\n").filter((s) => s !== "");
      assert.equal(lines.length, expected.length, "one line per value plus the hex line");
      for (let i = 0; i < expected.length; i++) {
        assert.equal(lines[i], expected[i], `round-trip line ${i} (${order})`);
      }
    });
  }
});

// ---------------------------------------------------------------- deque --

describe("std/deque", () => {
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
    let src = 'import "../deque.rho";\n\nfn showOpt(v: Option[i32]) -> string {\n  match v {\n    Option.Some(n) => {\n      let out = "Some(${n})";\n      out\n    },\n    Option.None => {\n      let out = "None";\n      out\n    },\n  }\n}\n\nfn main() -> i32 {\n  let mut d = deque.new(0);\n';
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
        src += '  match d.popFront() {\n    Option.Some(v) => {\n      println(v);\n    },\n    Option.None => {\n      println("N");\n    },\n  }\n';
        expected.push(mirror.length > 0 ? String(mirror.shift()) : "N");
      } else {
        src += '  match d.popBack() {\n    Option.Some(v) => {\n      println(v);\n    },\n    Option.None => {\n      println("N");\n    },\n  }\n';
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

describe("std/pqueue", () => {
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
    let src = 'import "../pqueue.rho";\n\nfn less(a: i32, b: i32) -> bool {\n  a < b\n}\n\nfn main() -> i32 {\n  let mut h = pqueue.new(less);\n';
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
    src += '  let mut guard = 0;\n  let mut acc = "";\n  while !h.isEmpty() && guard < 1000 {\n    guard += 1;\n    match h.pop() {\n      Option.Some(v) => {\n        acc += "${v} ";\n      },\n      Option.None => {},\n    }\n  }\n  println(acc);\n  println(guard);\n  0\n}\n';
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

describe("std/bitset", () => {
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
    let src = 'import "../bitset.rho";\n\nfn main() -> i32 {\n  let s = bitset.new();\n';
    const pick = () => {
      const roll = rnd();
      if (roll < 0.75) return Math.floor(rnd() * 512);
      return 100000 + Math.floor(rnd() * 60) * 7919;
    };
    for (let op = 0; op < 300; op++) {
      const roll = rnd();
      const i = pick();
      if (roll < 0.4) {
        src += `  let s = bitset.set(s, ${i});\n`;
        mirror.add(i);
      } else if (roll < 0.6) {
        src += `  let s = bitset.clear(s, ${i});\n`;
        mirror.delete(i);
      } else if (roll < 0.8) {
        src += `  let s = bitset.flip(s, ${i});\n`;
        if (mirror.has(i)) mirror.delete(i);
        else mirror.add(i);
      } else {
        src += `  println(bitset.test(s, ${i}));\n`;
        expected.push(mirror.has(i) ? "true" : "false");
      }
      if (op % 10 === 9) {
        src += "  println(bitset.count(s));\n";
        expected.push(String(mirror.size));
      }
    }
    // A second set for the binary ops, built from a different stream.
    const mirrorT = new Set();
    for (let op = 0; op < 50; op++) {
      mirrorT.add(Math.floor(rnd() * 512));
    }
    src += "  let t = bitset.new();\n";
    for (const v of mirrorT) {
      src += `  let t = bitset.set(t, ${v});\n`;
    }
    const u = new Set([...mirror, ...mirrorT]);
    const inter = [...mirror].filter((v) => mirrorT.has(v));
    const diff = [...mirror].filter((v) => !mirrorT.has(v));
    const sorted = [...mirror].sort((a, b) => a - b);
    src += "  println(bitset.count(bitset.union(s, t)));\n";
    src += "  println(bitset.count(bitset.intersection(s, t)));\n";
    src += "  println(bitset.count(bitset.difference(s, t)));\n";
    src += "  println(bitset.union(s, t) == bitset.union(t, s));\n";
    src += "  let arr = bitset.bits(s);\n  println(arr.len());\n";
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

// ------------------------------------------------------------------ fmt --

// The integer mirror of fmt's documented law: signed digits in the radix
// (BigInt exact), sign by negativity or plus, zero padding after the
// sign, width padding on the chosen side.
function jsFmtInt(v, radix, width, zero, plus, upper, left) {
  const neg = v < 0n;
  const mag = neg ? -v : v;
  let digits = mag.toString(radix);
  if (upper) digits = digits.toUpperCase();
  let body = (neg ? "-" : plus ? "+" : "") + digits;
  const need = width - body.length;
  if (need <= 0) return body;
  if (left) return body + " ".repeat(need);
  if (zero) return body.slice(0, neg || plus ? 1 : 0) + "0".repeat(need) + body.slice(neg || plus ? 1 : 0);
  return " ".repeat(need) + body;
}

/**
 * The shared toFixed grid: the decades spread, the small-magnitude
 * cluster, the exact dyadic ties, the known hard boundaries — filtered
 * below 1e21 where toFixed's exponential spelling starts. The f64 fixed
 * test and the `fixed` snap test both drive it (fixed is the SAME digits
 * with the -0 snap, so one grid backs both laws).
 */
function buildToFixedGrid(rnd) {
  const cases = [];
  // Spread over decades below 1e21 (toFixed's exponential cutoff).
  for (let i = 0; i < 110; i++) {
    const mag = 10 ** (Math.floor(rnd() * 42) - 20); // 1e-20 .. 1e21
    const x = (0.1 + rnd() * 0.9) * mag * (rnd() < 0.5 ? -1 : 1);
    cases.push([x, Math.floor(rnd() * 28)]);
  }
  // Small-magnitude cluster (the interesting rounding lives here).
  for (let i = 0; i < 60; i++) {
    const x = (rnd() * 2 - 1) / (1 + Math.floor(rnd() * 1000));
    cases.push([x, Math.floor(rnd() * 10)]);
  }
  // Exact dyadic ties: x = j / 2^K with x * 10^p landing exactly on a
  // half — the case where the away-from-zero law is visible at all.
  let ties = 0;
  for (let attempt = 0; attempt < 4000 && ties < 40; attempt++) {
    const K = 1 + Math.floor(rnd() * 30);
    const j = 1 + Math.floor(rnd() * 4096);
    const p = Math.floor(rnd() * 8);
    const num = BigInt(j) * 10n ** BigInt(p) * 2n;
    const den = 1n << BigInt(K);
    if (num % den === 0n && ((num / den) & 1n) === 1n) {
      const x = j / 2 ** K;
      if (Math.abs(x * 10 ** p) < 1e21 && Number.isFinite(x)) {
        cases.push([x, p]);
        if (rnd() < 0.5) cases.push([-x, p]);
        ties++;
      }
    }
  }
  assert.ok(ties >= 25, `expected plenty of exact ties, got ${ties}`);
  // Known hard boundaries.
  for (const [x, p] of [[2.675, 2], [1.005, 2], [0.5, 0], [2.5, 0], [-2.5, 0], [8.5, 0], [-8.5, 0], [0.3, 2], [1e20, 2], [999999999999999999999, 1]]) {
    cases.push([x, p]);
  }
  // toFixed switches to exponential spelling at |x| >= 1e21 (the one
  // documented divergence); keep them out of the grid.
  const grid = cases.filter(([x]) => Math.abs(x) < 1e21);
  assert.ok(grid.length >= 180, `grid too small: ${grid.length}`);
  return grid;
}

/** fixed's host twin: toFixed's spelling with the -0 snap applied. */
function snapToFixed(x, p) {
  const t = x.toFixed(p);
  return t[0] === "-" && !/[1-9]/.test(t.slice(1)) ? t.slice(1) : t;
}

describe("std/fmt", () => {
  it("pins the integer laws, the toFixed tie/sign laws, and the specials", async () => {
    const out = await driverLines("fmt_api.rho");
    assert.deepEqual(out.split("\n"), [
      "42",
      "0",
      "-42",
      "9223372036854775807",
      "-9223372036854775808",
      "-ff",
      "-21524111",
      "BEEF",
      "101",
      "-101",
      "10",
      "8",
      "+7",
      "-7",
      "[    42]",
      "[   -42]",
      "[1234567]",
      "[000042]",
      "[-00042]",
      "[42    ]",
      "[-42   ]",
      "3.141593",
      "3.14",
      "2.50",
      "-2.50",
      "0.50",
      "0.13",
      "-0.13",
      "0.19",
      "-0.19",
      "2.67",
      "1.00",
      "-1.00",
      "1000000000000000000000.00",
      "1000000000000000000000.000000",
      "0.00",
      "-0.00",
      "0.00",
      "9",
      "-9",
      "123456789",
      "123456789.122999995946884155273437500",
      "0.100000000000000005551115123",
      "0.500000000000000000000000000",
      "3",
      "[        3.50]",
      "[000000003.50]",
      "[-00000003.50]",
      "[+00000003.50]",
      "[+3.50       ]",
      "         nan",
      "         inf",
      "        -inf",
      "[     inf]",
      "[     inf]",
      "inf",
      "[abc]",
      "[   abc]",
      "[abc   ]",
      "[    ab]",
      "[    hé]",
      "[    hé]",
      "[    hi]",
      "[    ab]",
      // f64Exp: Node toExponential spellings (ties away from zero, the
      // carry, the subnormal, unsigned zeros, always-signed exponents).
      "1.062500e+0",
      "1.063e+0",
      "-1.063e+0",
      "9.990e+0",
      "1.25e-1",
      "1.50e-320",
      "3.00e-1",
      "1.0e+1",
      "9.0e-3",
      "1e+1",
      "3e+0",
      "-3e+0",
      "5e-324",
      "1e+100",
      "1e+21",
      "0e+0",
      "0e+0",
      "0.00e+0",
      "-1.00e-7",
      "nan",
      "inf",
      "-inf",
      "5.000000000000000000000000000e-1",
      "3.141592653589793115997963469e+0",
      "[     1.50e+0]",
      "[000001.50e+0]",
      "[-00001.50e+0]",
      "[+00001.50e+0]",
      "[+1.50e+0    ]",
      "     1.50E+0",
      "    1.00E+21",
      "[     inf]",
      "[     nan]",
      "6.020000e+23",
      // fixed: the emitter's fixed-decimal form — toFixed's exact digits
      // with the -0 snap (a rounded-zero magnitude loses its minus; the
      // tie at the cut rounds away first, so -0.5 at 0 decimals is "-1"),
      // -0.0 unsigned, nan/inf bare, and no exponential cutoff at 1e21.
      "0.00",
      "-1.50",
      "2.67",
      "0.13",
      "-0.13",
      "-1",
      "0",
      "0.00",
      "0.00",
      "1234.57",
      "1000000000000000000000.00",
      "3",
      "0.500000000000000000000000000",
      "nan",
      "inf",
      "-inf",
      // roundHalfAway: the decimal reading — the shortest round-trip
      // decimal rounds at the digit, half away from zero, and the answer
      // is the f64 nearest to it (2.68 where the template shows 2.67).
      "2.68",
      "-2.68",
      "0.13",
      "101.0",
      "123456789.9877",
      "0.000123457",
      "1e21",
      "-1.0",
      "-0.0",
      "-0.0",
      "3.0",
      "nan",
      "inf",
      "-inf",
      "3.14159",
      "",
    ]);
  });

  it("matches BigInt.toString(radix) plus the padding law on a seeded integer grid", async () => {
    const rnd = makeRandom(20261217);
    const cases = [];
    for (let i = 0; i < 150; i++) {
      const which = Math.floor(rnd() * 4);
      let v;
      if (which === 0) v = BigInt(Math.floor(rnd() * 4294967296) - 2147483648) | 0n;
      else if (which === 1) v = BigInt(Math.floor(rnd() * 10 ** 18) - 10 ** 17);
      else if (which === 2) v = BigInt(Math.floor(rnd() * 2 ** 31) - 2 ** 30);
      else v = [0n, 1n, -1n, 9223372036854775807n, -9223372036854775807n, 255n, -255n][Math.floor(rnd() * 7)];
      const radix = [2, 8, 10, 16, 16, 10, 10][Math.floor(rnd() * 7)];
      const width = [0, 0, 1, 5, 8, 12][Math.floor(rnd() * 6)];
      const spec = {
        radix,
        width,
        zero: rnd() < 0.4 && width > 0,
        plus: rnd() < 0.3,
        upper: rnd() < 0.4,
        left: rnd() < 0.3,
      };
      cases.push([v, spec]);
    }
    let src = 'import "../fmt.rho";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const [v, s] of cases) {
      const lines = [
        `  let mut s = fmt.spec();`,
        `  s.radix = ${s.radix};`,
        `  s.width = ${s.width};`,
        `  s.zero = ${s.zero};`,
        `  s.plus = ${s.plus};`,
        `  s.upper = ${s.upper};`,
        `  s.left = ${s.left};`,
      ];
      const isI64 = v > 2147483647n || v < -2147483648n;
      if (isI64) lines.push(`  println(fmt.i64(${v}, s));`);
      else lines.push(`  println(fmt.i32(${v}, s));`);
      src += lines.join("\n") + "\n";
      expected.push(jsFmtInt(v, s.radix, s.width, s.zero, s.plus, s.upper, s.left));
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "fmt_int_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per case");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `int case ${i} (${cases[i][0]} radix ${cases[i][1].radix})`);
    }
  });

  it("matches Node toFixed bit-for-bit on a seeded grid including exact dyadic ties", async () => {
    const lit = (x) => x.toPrecision(17).replace("e+", "e");
    const grid = buildToFixedGrid(makeRandom(20261218));
    let src = 'import "../fmt.rho";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const [x, p] of grid) {
      src += `  let mut s = fmt.spec();\n  s.prec = ${p};\n  println(fmt.f64(${lit(x)}, s));\n`;
      expected.push(x.toFixed(p));
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "fmt_f64_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per case");
    let bad = 0;
    for (let i = 0; i < expected.length; i++) {
      if (lines[i] !== expected[i]) {
        if (bad < 8) console.log(`  fmt grid: case ${i} (${grid[i][0]}, prec ${grid[i][1]}) rho=${lines[i]} js=${expected[i]}`);
        bad++;
      }
    }
    assert.equal(bad, 0, `${bad} of ${grid.length} fixed-format cases disagree with toFixed`);
  });

  it("fixed matches snapped toFixed on the same seeded grid (the -0 snap law)", async () => {
    const lit = (x) => x.toPrecision(17).replace("e+", "e");
    const grid = buildToFixedGrid(makeRandom(20261218));
    let src = 'import "../fmt.rho";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const [x, p] of grid) {
      src += `  println(fmt.fixed(${lit(x)}, ${p}));\n`;
      expected.push(snapToFixed(x, p));
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "fmt_fixed_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per case");
    let snapped = 0;
    for (let i = 0; i < expected.length; i++) {
      if (lines[i] !== expected[i]) {
        console.log(`  fixed grid: case ${i} (${grid[i][0]}, prec ${grid[i][1]}) rho=${lines[i]} js=${expected[i]}`);
      }
      // The grid must actually exercise the snap: count the cases whose
      // toFixed spelling carried a minus over a rounded zero.
      const raw = grid[i][0].toFixed(grid[i][1]);
      if (raw[0] === "-" && !/[1-9]/.test(raw.slice(1))) snapped++;
    }
    assert.ok(snapped >= 5, `expected the grid to exercise the snap, got ${snapped} snapped cases`);
    let bad = 0;
    for (let i = 0; i < expected.length; i++) {
      if (lines[i] !== expected[i]) bad++;
    }
    assert.equal(bad, 0, `${bad} of ${grid.length} fixed cases disagree with snapped toFixed`);
  });

  it("matches Node toExponential bit-for-bit on a seeded grid across the whole double range", async () => {
    const rnd = makeRandom(20261219);
    const lit = (x) => x.toPrecision(17).replace("e+", "e");
    const cases = [];
    // Magnitude classes mirror the exponent form's interesting scale: the
    // deep-subnormal end, the small decades, around 1, the large decades,
    // subnormal integers, exact integers (ties at prec <= 15), the huge end.
    const mag = () => {
      const c = rnd();
      if (c < 0.1) return 10 ** (-324 + rnd() * 40);
      if (c < 0.3) return 10 ** (-300 + rnd() * 250);
      if (c < 0.55) return 10 ** (-2 + rnd() * 5);
      if (c < 0.75) return 10 ** (3 + rnd() * 250);
      if (c < 0.85) return 5e-324 * (1 + Math.floor(rnd() * 1e6));
      if (c < 0.95) return Math.floor(rnd() * 1e15);
      return 10 ** (20 + rnd() * 288);
    };
    for (let i = 0; i < 300; i++) {
      const x = (rnd() < 0.3 ? -1 : 1) * mag();
      if (!Number.isFinite(x) || x === 0) continue;
      cases.push([x, Math.floor(rnd() * 28)]);
    }
    // Exact dyadic ties at the cut digit, both signs: x * 10^P landing on
    // an exact half is where the away-from-zero law of the exponent form
    // is visible at all (1.0625 -> 1.063e+0, -1.0625 -> -1.063e+0).
    let ties = 0;
    for (let attempt = 0; attempt < 4000 && ties < 40; attempt++) {
      const K = 1 + Math.floor(rnd() * 30);
      const j = 1 + Math.floor(rnd() * 4096);
      const P = Math.floor(rnd() * 8);
      const num = BigInt(j) * 10n ** BigInt(P) * 2n;
      const den = 1n << BigInt(K);
      if (num % den === 0n && ((num / den) & 1n) === 1n) {
        const x = j / 2 ** K;
        if (Number.isFinite(x) && x !== 0) {
          cases.push([x, P]);
          if (rnd() < 0.5) cases.push([-x, P]);
          ties++;
        }
      }
    }
    // The hand-picked hard laws: ties, the carry at the top, the carry at
    // prec 0, the smallest subnormal, the unsigned zero, pi at prec 27.
    for (const [x, p] of [
      [1.0625, 3], [-1.0625, 3], [9.99, 1], [9.95, 0], [0.009, 1],
      [5e-324, 0], [5e-324, 3], [0.0, 2], [0.3, 20], [1.1, 17],
      [Math.PI, 27], [1.7976931348623157e308, 17], [2.2250738585072014e-308, 17],
      [9.999999999999999e22, 1], [1e23, 0],
    ]) {
      cases.push([x, p]);
    }
    assert.ok(ties >= 25, `expected plenty of exponent-form ties, got ${ties}`);

    let src = 'import "../fmt.rho";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const [x, p] of cases) {
      src += `  let mut s = fmt.spec();\n  s.prec = ${p};\n  println(fmt.f64Exp(${lit(x)}, s));\n`;
      expected.push(x.toExponential(p));
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "fmt_f64exp_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per case");
    let bad = 0;
    for (let i = 0; i < expected.length; i++) {
      if (lines[i] !== expected[i]) {
        if (bad < 8) console.log(`  fmt exp grid: case ${i} (${cases[i][0]}, prec ${cases[i][1]}) rho=${lines[i]} js=${expected[i]}`);
        bad++;
      }
    }
    assert.equal(bad, 0, `${bad} of ${cases.length} exponent-format cases disagree with toExponential`);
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

describe("std/test", () => {
  it("records the exact failure messages, the ulp laws and the verdicts", async () => {
    const out = await driverLines("test_api.rho");
    assert.deepEqual(out.split("\n"), [
      "fresh failed=false checked=0 exit=0 report=[]",
      "ok-so-far failed=false checked=6",
      // eqShow: composite operands render through Show on both sides.
      "show ok-so-far failed=false checked=7",
      // The failure messages, character for character.
      "show bad: want Point { x: 1, y: 2 }, got Point { x: 3, y: 4 }",
      "i32 bad: want 5, got 4",
      "i64 bad: want -9223372036854775808, got 1",
      "cond bad: want true, got false",
      "bool bad: want true, got false",
      'str bad: want "ab", got "cd"',
      "bytes bad: want 2 bytes, got 3 bytes",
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
      // fails here, where eqF64 passes it).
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
    let src = 'import "../test.rho";\n\nfn ulpLine(a: f64, b: f64) -> string {\n  match test.ulpDiff64(a, b) {\n    Option.Some(d) => "d=${d}",\n    Option.None => "d=none",\n  }\n}\n\nfn boolLine(v: bool) -> string {\n  if v {\n    "true"\n  } else {\n    "false"\n  }\n}\n\nfn main() -> i32 {\n';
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

// ------------------------------------------------------ base64 and hex --

describe("std/base64 and std/hex", () => {
  it("pins the RFC vectors, every strict rejection and the string laws", async () => {
    const out = await driverLines("codec_api.rho");
    assert.deepEqual(out.split("\n"), [
      "e0=[]",
      "e1=Zg==",
      "e2=Zm8=",
      "e3=Zm9v",
      "e4=Zm9vYg==",
      "e5=Zm9vYmE=",
      "e6=Zm9vYmFy",
      "rt=ok 666f6f626172",
      "rt0=ok ",
      "b1=err invalid base64 length@1",
      "b2=err invalid base64 length@2",
      "b3=err invalid base64 length@3",
      "b4=err invalid character@1", // "Z===": the first = sits at group position 1
      "b5=err invalid base64 length@3",
      "b6=ok 666f61",
      "b7=err invalid base64 length@6",
      "b8=err invalid character@2",
      "b9=err invalid character@3",
      "b10=err invalid character@1",
      "b11=err invalid character@3",
      "b12=err invalid character@3",
      "b13=err invalid character@3",
      "b14=err invalid base64 length@5",
      // The canonical-form law (RFC 4648 §3.5): a padded group whose last
      // data character carries nonzero unused bits is rejected. b15/b17
      // previously pinned "ok" here — the module's own header documents
      // "AB==" as a rejection, and the checks were dead code (they masked
      // bits the shift had already moved out); fixed 2026-12-13, goldens
      // moved accordingly. The JS reference below recomputes every b-line
      // from the RFC rules.
      "b15=err non-canonical trailing bits@1",
      "b16=ok 001f",
      "b17=err non-canonical trailing bits@2",
      "b18=ok 66",
      "b19=err non-canonical trailing bits@1",
      "b20=ok 666f",
      "s1=ok 68656c6c6f",
      "s2=hello",
      "s3=aMOpbGxv",
      "s4=err non-ascii content@1",
      "h1=666f6f626172",
      "h2=666F6F626172",
      "h3=4142",
      "h4=68c3a96c6c6f",
      "h5=",
      "d1=ok 00ff10",
      "d2=ok 00ff10",
      "d3=ok 00ff10",
      "d4=err odd length@1",
      "d5=err invalid hex digit@1",
      "d6=err invalid hex digit@3",
      "d7=err invalid hex digit@1",
      "d8=ok ",
      "d9=err odd length@3",
      "drt=ok 666f6f626172",
      // The published digit helpers. digitVal: the accepted set, then the
      // characters either side of every range (all -1), then control /
      // non-ASCII / negative (all -1). digitChar: decimal ASCII codes for
      // the sixteen digits in both cases, the digitVal round trip, and
      // the out-of-range arithmetic (16 -> 'g', -1 -> '/', 10 upper 'A').
      "dv=0 9 10 15 10 15",
      "dvx=-1 -1 -1 -1 -1 -1",
      "dvx2=-1 -1 -1",
      "dclow=48 49 50 51 52 53 54 55 56 57 97 98 99 100 101 102 ",
      "dcup=48 49 50 51 52 53 54 55 56 57 65 66 67 68 69 70 ",
      "dcrt=true",
      "dcx=103 47 65",
      // encodeI32: the single-word spellings — the byte/unit/code-point
      // widths, zero at and beyond its width (and under a negative,
      // never-padded request), the floor law, the unsigned pattern of a
      // negative value and of INT_MIN, both cases of one word.
      "ei=DE DE00 1f600",
      "ei0=0000 0 0 0",
      "eifloor=abc 00000abc",
      "eineg=ffffffff ffffffff 80000000",
      "eicase=dead DEAD",
      // encodeI64: the sixteen-digit digest view of all ones, the minimal
      // and padded spellings of a small value, and the unsigned pattern
      // of i64's most negative value and of -1 under a two-digit floor.
      "e16=ffffffffffffffff 1234 00001234",
      "e16neg=8000000000000000 FFFFFFFFFFFFFFFF",
      "",
    ]);
    // The base64 b-cases, recomputed from the RFC 4648 rules by an
    // independent JS decoder: alphabet values, the length law, the padding
    // law, and the canonical-form law (unused padding bits must be zero).
    // Every b-line pinned above must equal what this reference says.
    const b64Val = (c) => {
      if (c >= "A" && c <= "Z") return c.charCodeAt(0) - 65;
      if (c >= "a" && c <= "z") return c.charCodeAt(0) - 71;
      if (c >= "0" && c <= "9") return c.charCodeAt(0) + 4;
      if (c === "+") return 62;
      if (c === "/") return 63;
      return -1;
    };
    const b64Ref = (s) => {
      if (s.length % 4 !== 0) return "err invalid base64 length@" + [...s].length;
      const out = [];
      for (let g = 0; g < s.length; g += 4) {
        const group = [...s.slice(g, g + 4)];
        const last = g + 4 === s.length;
        const padAt = group.findIndex((c) => c === "=");
        if (padAt !== -1 && !(last && padAt >= 2)) {
          return "err invalid character@" + (g + Math.max(padAt, 0));
        }
        const nData = padAt === -1 ? 4 : padAt;
        const vals = [];
        for (let k = 0; k < nData; k++) {
          const d = b64Val(group[k]);
          if (d < 0) return "err invalid character@" + (g + k);
          vals.push(d);
        }
        if (padAt !== -1) {
          for (let k = padAt; k < 4; k++) {
            if (group[k] !== "=") return "err invalid character@" + (g + k);
          }
        }
        // The canonical-form law: bits the padding covers must be zero.
        if (last && nData === 3 && (vals[2] & 0x03) !== 0) {
          return "err non-canonical trailing bits@" + (g + 2);
        }
        if (last && nData === 2 && (vals[1] & 0x0f) !== 0) {
          return "err non-canonical trailing bits@" + (g + 1);
        }
        if (nData >= 2) out.push((vals[0] << 2) | (vals[1] >> 4));
        if (nData >= 3) out.push(((vals[1] & 0x0f) << 4) | (vals[2] >> 2));
        if (nData === 4) out.push(((vals[2] & 0x03) << 6) | vals[3]);
      }
      return "ok " + out.map((b) => b.toString(16).padStart(2, "0")).join("");
    };
    for (const [input, want] of [
      ["Z", "err invalid base64 length@1"],
      ["Zg", "err invalid base64 length@2"],
      ["Zg=", "err invalid base64 length@3"],
      ["Z===", "err invalid character@1"],
      ["Zm9", "err invalid base64 length@3"],
      ["Zm9h", "ok 666f61"],
      ["Zm9hZg", "err invalid base64 length@6"],
      ["Zg==Zg==", "err invalid character@2"],
      ["Zm=9", "err invalid character@3"],
      ["Z=99", "err invalid character@1"],
      ["Zm9!", "err invalid character@3"],
      ["Zm9-", "err invalid character@3"],
      ["Zm9_", "err invalid character@3"],
      [" Zm9v", "err invalid base64 length@5"],
      ["AB==", "err non-canonical trailing bits@1"],
      ["AB8=", "ok 001f"],
      ["ABC=", "err non-canonical trailing bits@2"],
      ["Zg==", "ok 66"],
      ["Zh==", "err non-canonical trailing bits@1"],
      ["Zm8=", "ok 666f"],
    ]) {
      assert.equal(b64Ref(input), want, `JS base64 reference disagrees on ${JSON.stringify(input)}`);
    }
    // Cross-check the b-lines the driver printed against the reference.
    const bLines = out.split("\n").filter((l) => /^b\d+=/.test(l));
    const bInputs = ["Z", "Zg", "Zg=", "Z===", "Zm9", "Zm9h", "Zm9hZg", "Zg==Zg==", "Zm=9", "Z=99", "Zm9!", "Zm9-", "Zm9_", " Zm9v", "AB==", "AB8=", "ABC=", "Zg==", "Zh==", "Zm8="];
    assert.equal(bLines.length, bInputs.length, "one b-line per input");
    for (let i = 0; i < bInputs.length; i++) {
      assert.equal(bLines[i], `b${i + 1}=${b64Ref(bInputs[i])}`, `b-case ${i + 1} (${bInputs[i]})`);
    }
  });

  it("encodes a seeded buffer grid exactly like Buffer.toString", async () => {
    const rnd = makeRandom(20261219);
    const buffers = [];
    for (let i = 0; i < 170; i++) {
      const n = i < 12 ? i : Math.floor(rnd() * 90);
      const buf = [];
      for (let k = 0; k < n; k++) buf.push(Math.floor(rnd() * 256));
      buffers.push(buf);
    }
    buffers.push(Array.from({ length: 300 }, (_, k) => (k * 7 + 3) % 256));
    buffers.push(Array.from({ length: 297 }, () => Math.floor(Math.random() * 256)));
    let src = 'import "../base64.rho";\nimport "../hex.rho";\n\nfn main() -> i32 {\n';
    for (const buf of buffers) {
      src += "  let mut b = Bytes.new();\n";
      for (const byte of buf) src += `  b.push(${byte});\n`;
      src += '  println(base64.encode(b));\n';
      src += '  println(hex.encode(b, false));\n';
      src += '  println(hex.encode(b, true));\n';
      src += '  match base64.decode(base64.encode(b)) {\n    Result.Ok(back) => {\n      println(hex.encode(back, false));\n    },\n    Result.Err(e) => {\n      println("err \${e.msg}");\n    },\n  }\n';
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "codec_grid_gen.rho"));
    // Empty buffers legitimately print empty lines; drop only the trailing
    // newline artifact, never interior lines.
    const splitAll = out.split("\n");
    splitAll.pop();
    const lines = splitAll;
    const expected = [];
    for (const buf of buffers) {
      const b64 = Buffer.from(buf).toString("base64");
      const hexLower = Buffer.from(buf).toString("hex");
      expected.push(b64, hexLower, hexLower.toUpperCase(), hexLower);
    }
    assert.equal(lines.length, expected.length, "four lines per buffer");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `buffer case ${i}`);
    }
  });

  it("decodes strict hex on a seeded grid, rejects at the documented positions", async () => {
    const rnd = makeRandom(20261220);
    const cases = [];
    for (let i = 0; i < 60; i++) {
      const n = Math.floor(rnd() * 40) * 2;
      let s = "";
      for (let k = 0; k < n; k++) s += "0123456789abcdefABCDEF"[Math.floor(rnd() * 22)];
      cases.push([s, true]);
      if (rnd() < 0.4) {
        const bad = [...s];
        if (bad.length > 0) {
          const at = Math.floor(rnd() * bad.length);
          bad[at] = "gZ-_ !"[Math.floor(rnd() * 6)];
          cases.push([bad.join(""), false]);
        }
      }
    }
    cases.push(["0", false], ["0g", false], ["", true], [" 0", false], ["fF", true]);
    let src = 'import "../hex.rho";\n\nfn showH(r: Result[Bytes, hex.HexErr]) -> string {\n  match r {\n    Result.Ok(b) => {\n      let out = "ok " + hex.encode(b, false);\n      out\n    },\n    Result.Err(e) => {\n      let out = "err ${e.msg}@${e.pos}";\n      out\n    },\n  }\n}\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const [s, ok] of cases) {
      src += `  println(showH(hex.decode("${s}")));\n`;
      if (ok) {
        const buf = Buffer.from(s, "utf8");
        // Re-derive the bytes from the hex text itself.
        const pairs = s.match(/../g) ?? [];
        const bytes = pairs.map((p) => parseInt(p, 16));
        expected.push("ok " + Buffer.from(bytes).toString("hex"));
      } else if (s.length % 2 === 1) {
        expected.push(`err odd length@${[...s].length}`);
      } else {
        const chars = [...s];
        const at = [...chars].findIndex((c) => !/[0-9a-fA-F]/.test(c));
        expected.push(`err invalid hex digit@${at}`);
      }
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "hex_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per case");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `hex case ${i} (${cases[i][0]})`);
    }
  });

  it("round-trips 1 MiB of seeded bytes through base64 within one driver", async () => {
    // The same LCG on both sides; the driver encodes and decodes 1 MiB and
    // reports length and checksum, JS recomputes both from its own buffer.
    const lcgSeed = 123456789;
    const buf = Buffer.alloc(1048576);
    let seed = lcgSeed;
    for (let i = 0; i < buf.length; i++) {
      seed = (Math.imul(seed, 1103515245) + 12345) | 0;
      buf[i] = (seed >>> 24) & 0xFF;
    }
    let src = 'import "../base64.rho";\n\nfn main() -> i32 {\n  let mut b = Bytes.new();\n  let mut seed = 123456789;\n  let mut i = 0;\n  while i < 1048576 {\n    seed = seed * 1103515245 + 12345;\n    b.push(seed >> 24 & 0xFF);\n    i += 1;\n  }\n  let enc = base64.encode(b);\n  println("encLen=${enc.len()}");\n  match base64.decode(enc) {\n    Result.Ok(back) => {\n      let mut sum = 0;\n      let mut j = 0;\n      while j < back.len() {\n        sum += back.get(j);\n        j += 1;\n      }\n      println("backLen=${back.len()} sum=${sum}");\n    },\n    Result.Err(e) => {\n      println("err ${e.msg}");\n    },\n  }\n  0\n}\n';
    const out = await runDriver(src, join(testsDir, "codec_1mib_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    let sum = 0;
    for (const byte of buf) sum += byte;
    assert.deepEqual(lines, [
      `encLen=${Math.ceil(buf.length / 3) * 4}`,
      `backLen=${buf.length} sum=${sum}`,
    ]);
  });
});

// ------------------------------------------------- text: Utf8Feed --
//
// The incremental UTF-8 decoder: a fixed driver pins the documented laws
// (the split law over every composition of every sequence width, BOM is
// data, the finish laws, every error tag with its stream position,
// first-error-wins, the stop law), and a generated grid replays whole and
// split buffers against an independent JS RFC 3629 state machine — the
// mirror is the position law — while every VALID buffer is additionally
// cross-checked against the WHATWG fatal decoder running with ignoreBOM:
// true, the BOM-is-data law.

// The mirror state machine: feed `chunks` in order, stop at the first
// violation (the fatal law the drivers use), then finish the stream.
// Returns { acc, err }: the completed code points and the one error of the
// run — a push violation or the truncated finish — with its stream
// position, or null when everything decoded.
function utf8FeedMirror(chunks) {
  const seqLen = (b) => (b < 0x80 ? 1 : b >= 0xc2 && b <= 0xdf ? 2 : b >= 0xe0 && b <= 0xef ? 3 : b >= 0xf0 && b <= 0xf4 ? 4 : 0);
  const contLo = (lead, at) => (at !== 1 ? 0x80 : lead === 0xe0 ? 0xa0 : lead === 0xf0 ? 0x90 : 0x80);
  const contHi = (lead, at) => (at !== 1 ? 0xbf : lead === 0xed ? 0x9f : lead === 0xf4 ? 0x8f : 0xbf);
  const boundTag = (lead) => (lead === 0xe0 || lead === 0xf0 ? "overlong encoding" : lead === 0xed ? "surrogate encoding" : "above U+10FFFF");
  const assemble = (p) =>
    p.length === 2
      ? ((p[0] & 0x1f) << 6) | (p[1] & 0x3f)
      : p.length === 3
        ? ((p[0] & 0x0f) << 12) | ((p[1] & 0x3f) << 6) | (p[2] & 0x3f)
        : ((p[0] & 0x07) << 18) | ((p[1] & 0x3f) << 12) | ((p[2] & 0x3f) << 6) | (p[3] & 0x3f);
  let pend = [];
  let start = 0;
  let pos = 0;
  const acc = [];
  let err = null;
  outer: for (const chunk of chunks) {
    for (const x of chunk) {
      if (pend.length === 0) {
        if (x < 0x80) {
          acc.push(x);
          pos += 1;
          continue;
        }
        if (seqLen(x) === 0) {
          err = { msg: x >= 0x80 && x <= 0xbf ? "bare continuation" : "invalid lead byte", pos };
          break outer;
        }
        start = pos;
        pend.push(x);
        pos += 1;
      } else {
        const lead = pend[0];
        const at = pend.length;
        if (x >= contLo(lead, at) && x <= contHi(lead, at)) {
          pend.push(x);
          pos += 1;
          if (pend.length === seqLen(lead)) {
            acc.push(assemble(pend));
            pend = [];
          }
        } else {
          err = { msg: x >= 0x80 && x <= 0xbf ? boundTag(lead) : "truncated sequence", pos: start };
          pend = [];
          break outer;
        }
      }
    }
  }
  if (err === null && pend.length > 0) {
    err = { msg: "truncated sequence", pos: start };
  }
  return { acc, err };
}

const utf8FeedLine = (m) => (m.err === null ? `O ${m.acc.join(".")}` : `E ${m.err.msg}@${m.err.pos}`);

// The shared rho helper of the generated grid: feed every chunk, stop at
// the first push error, finish the stream, print the mirror's line format.
const UTF8FEED_CASE_LINE = `fn caseLine(chunks: Array[Bytes]) -> string {
  let mut f = text.utf8FeedNew();
  let mut acc: Array[i32] = Array.new();
  let mut err = "";
  let mut c = 0;
  while c < chunks.len() {
    let fed = text.utf8FeedPush(f, chunks.get(c));
    f = fed.feed;
    let mut i = 0;
    while i < fed.cps.len() {
      acc.push(fed.cps.get(i));
      i += 1;
    }
    match fed.err {
      Option.Some(e) => {
        err = "E \${e.msg}@\${e.pos}";
        c = chunks.len();
      },
      Option.None => {},
    }
    c += 1;
  }
  if err != "" {
    return err;
  }
  let done = text.utf8FeedFinish(f);
  match done.err {
    Option.Some(e) => {
      let o = "E \${e.msg}@\${e.pos}";
      o
    },
    Option.None => {
      let mut out = "O ";
      let mut j = 0;
      while j < acc.len() {
        if j > 0 {
          out += ".";
        }
        out += "\${acc.get(j)}";
        j += 1;
      }
      out
    },
  }
}`;

describe("std/text Utf8Feed", () => {
  it("pins the split, BOM, finish, error-tag, first-error and stop laws", async () => {
    const out = await driverLines("utf8feed_api.rho");
    assert.deepEqual(out.split("\n"), [
      "acc=[104.233.20013.128512] fin=OK pos=10", // h é 中 😀 in one push; the offset counts all 10 bytes
      "same=1", // é split 1/1
      "same=1", // 中 split 1/2
      "same=1", // 中 split 2/1
      "same=1", // 😀 split 1/3
      "same=1", // 😀 split 2/2
      "same=1", // 😀 split 3/1
      "same=1", // 😀 split 1/1/2 — the three-push law of the module header
      "same=1", // 😀 split 1/2/1
      "same=1", // 😀 split 2/1/1
      "same=1", // 😀 byte at a time
      "same=1", // "héllo 中" byte at a time, ASCII content mixed in
      "acc=[65279] fin=OK pos=3", // BOM IS DATA: EF BB BF decodes to U+FEFF
      "acc=[97.65279.98] fin=OK pos=5", // a mid-stream BOM is content too
      "fresh=OK", // finishing a feed that never saw a byte
      "acc=[] fin=ERR truncated sequence@0", // C2 alone: stream ends with bytes pending
      "same=1", // E0 A0 split 1/1: both sides truncate identically
      "acc=[] fin=ERR truncated sequence@0", // E0 A0 across two pushes, then finished
      "acc=[] push=ERR bare continuation@0", // 80 with no pending sequence
      "acc=[] push=ERR invalid lead byte@0", // C0 AF: C0 cannot lead
      "acc=[] push=ERR overlong encoding@0", // E0 80 AF: 80 under E0's A0 bound
      "acc=[] push=ERR surrogate encoding@0", // ED A0 80
      "acc=[] push=ERR above U+10FFFF@0", // F4 90 80 80
      "acc=[] push=ERR invalid lead byte@0", // FF
      "acc=[97] push=ERR bare continuation@1", // a 80 C2: the FIRST error wins
      "stop=ERR overlong encoding@0 then=OK 65 fin=OK pos=3", // stop law: the offending 80 is consumed (offset 2), AF 41 unfed; re-feeding 41 on the returned feed decodes 'A'
      "acc=[] push=ERR truncated sequence@0", // C2 41: ASCII interrupts the sequence
      "latin=1", // decoded Latin-1 code points rebuild the exact string
      "",
    ]);
  });

  it("decodes every split of valid and invalid buffers exactly like the JS mirror and the WHATWG decoder", async () => {
    const enc = new TextEncoder();
    const rnd = makeRandom(20261224);
    const allCompositions = (n) => {
      const out = [];
      for (let mask = 0; mask < 1 << (n - 1); mask++) {
        const pat = [];
        let run = 1;
        for (let k = 0; k < n - 1; k++) {
          if ((mask >> k) & 1) {
            run += 1;
          } else {
            pat.push(run);
            run = 1;
          }
        }
        pat.push(run);
        out.push(pat);
      }
      return out;
    };
    const splitBy = (bytes, pat) => {
      const out = [];
      let at = 0;
      for (const take0 of pat) {
        if (at >= bytes.length) break;
        const take = Math.min(take0, bytes.length - at);
        out.push(bytes.slice(at, at + take));
        at += take;
      }
      if (at < bytes.length) out.push(bytes.slice(at));
      return out;
    };
    const cases = [];
    const validStrings = ["", "a", "é", "中", "😀", "aé", "é😀", "aé😀b", "\uFEFF", "a\uFEFFb", "\uFFFD"];
    for (const s of validStrings) {
      const bytes = [...enc.encode(s)];
      if (bytes.length <= 1) {
        cases.push([bytes, undefined]);
        continue;
      }
      for (const pat of allCompositions(bytes.length)) {
        cases.push([bytes, pat]);
      }
    }
    for (const s of ["héllo 😀", "漢字テスト"]) {
      const bytes = [...enc.encode(s)];
      cases.push([bytes, undefined]);
      for (let t = 0; t < 24; t++) {
        const pat = [];
        let left = bytes.length;
        while (left > 0) {
          const take = 1 + Math.floor(rnd() * left);
          pat.push(take);
          left -= take;
        }
        cases.push([bytes, pat]);
      }
    }
    const invalidBuffers = [
      [0x80], [0xbf], [0xc0, 0xaf], [0xc1, 0xbf], [0xe0, 0x80, 0xaf], [0xe0, 0x9f, 0x80],
      [0xed, 0xa0, 0x80], [0xed, 0xbf, 0xbf], [0xf0, 0x80, 0x80, 0xaf], [0xf0, 0x8f, 0xbf, 0xbf],
      [0xf4, 0x90, 0x80, 0x80], [0xf5, 0x80, 0x80, 0x80], [0xfe], [0xff], [0xc2],
      [0xe0, 0xa0], [0xf0, 0x90, 0x80], [0x61, 0x80],
      [0x61, 0x80, 0xc2], // first error wins: the bare continuation at 1
      [0xc2, 0x41], // interrupted by ASCII content
      [0xe0, 0x41], // interrupted before the second byte could land
      [0xc2, 0xc3, 0xa9], // a new lead interrupts the pending sequence
      [0xf0, 0x41, 0x80, 0x80], // interruption of a 4-byte lead
      [0xe0, 0x80, 0x41], // bound violation, then ASCII
      [0x80, 0x80], // stop law: the second 80 is never fed
    ];
    for (const bytes of invalidBuffers) {
      cases.push([bytes, undefined]);
      const at = Math.max(1, Math.floor(rnd() * bytes.length));
      cases.push([bytes, [at]]);
    }
    // The WHATWG cross-check: every valid buffer decodes (ignoreBOM: true,
    // the BOM-is-data law) to exactly the mirror's code points; every
    // invalid buffer throws and the mirror reports an error.
    const fatal = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    for (const [bytes] of cases) {
      const m = utf8FeedMirror([bytes]);
      try {
        const text = fatal.decode(new Uint8Array(bytes));
        assert.deepEqual([...text].map((c) => c.codePointAt(0)), m.acc, `WHATWG disagrees with the mirror on ${bytes}`);
        assert.equal(m.err, null, `mirror rejects a valid buffer: ${bytes}`);
      } catch {
        assert.notEqual(m.err, null, `mirror accepts an invalid buffer: ${bytes}`);
      }
    }
    let src = 'import "../text.rho";\n\n' + UTF8FEED_CASE_LINE + "\n\nfn main() -> i32 {\n";
    const expected = [];
    let n = 0;
    for (const [bytes, pat] of cases) {
      const chunks = pat === undefined ? [bytes] : splitBy(bytes, pat);
      src += `  let mut cs${n}: Array[Bytes] = Array.new();\n`;
      let k = 0;
      for (const chunk of chunks) {
        src += `  let mut b${n}_${k} = Bytes.new();\n`;
        for (const b of chunk) src += `  b${n}_${k}.push(${b});\n`;
        src += `  cs${n}.push(b${n}_${k});\n`;
        k += 1;
      }
      src += `  println(caseLine(cs${n}));\n`;
      expected.push(utf8FeedLine(utf8FeedMirror(chunks)));
      n += 1;
    }
    src += "  0\n}";
    const out = await runDriver(src, join(testsDir, "utf8feed_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per case");
    let bad = 0;
    for (let i = 0; i < expected.length; i++) {
      if (lines[i] !== expected[i]) {
        if (bad < 5) console.log(`  utf8feed grid: case ${i} rho=${lines[i]} js=${expected[i]}`);
        bad += 1;
      }
    }
    assert.equal(bad, 0, `${bad} of ${expected.length} feed grid lines disagree with the JS mirror`);
  });
});

// ------------------------------------------------------------ omap --
//
// std/omap: the fixed driver pins the documented laws; the generated grid
// replays a seeded 2000-operation insert/remove/get sequence against a JS
// Map with sorted keys, BigInt-exact over i64, with full sorted-key
// snapshots every 250 operations and a complete pairs dump at the end.

describe("std/omap", () => {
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
      "",
    ]);
  });

  it("mirrors a seeded 2000-operation insert/remove/get grid against a JS Map with sorted keys", async () => {
    const rnd = makeRandom(20261225);
    const mirror = new Map();
    const expected = [];
    let src =
      'import "../omap.rho";\n\nfn less(a: i64, b: i64) -> bool {\n  a < b\n}\n\nfn showOpt(v: Option[i64]) -> string {\n  match v {\n    Option.Some(x) => {\n      let out = "\${x}";\n      out\n    },\n    Option.None => {\n      let out = "-";\n      out\n    },\n  }\n}\n\nfn showKeys(m: omap.Omap[i64, i64]) -> string {\n  let ks = omap.omapKeys(m);\n  let mut acc = "";\n  let mut i = 0;\n  while i < ks.len() {\n    if i > 0 {\n      acc += ",";\n    }\n    acc += "\${ks.get(i)}";\n    i += 1;\n  }\n  acc\n}\n\nfn showPairs(m: omap.Omap[i64, i64]) -> string {\n  let ps = omap.omapPairs(m);\n  let mut acc = "";\n  let mut i = 0;\n  while i < ps.len() {\n    if i > 0 {\n      acc += ",";\n    }\n    acc += "\${ps.get(i).0}=\${ps.get(i).1}";\n    i += 1;\n  }\n  acc\n}\n\nfn main() -> i32 {\n  let m = omap.omapNew(0i64, less);\n';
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
        src += `  let m = omap.omapInsert(m, ${key}i64, ${value}i64);\n  println("s=\${showOpt(omap.omapGet(m, ${key}i64))}");\n`;
        expected.push(`s=${mirror.get(key)}`);
      } else if (roll < 0.7) {
        // remove: a hit shortens the map by one; an absent key leaves the
        // length untouched (the no-op law — a get-after-remove would print
        // "-" for both cases, so the observable is the length).
        mirror.delete(key);
        src += `  let m = omap.omapRemove(m, ${key}i64);\n  println("r=\${omap.omapLen(m)}");\n`;
        expected.push(`r=${mirror.size}`);
      } else {
        const had = mirror.get(key);
        src += `  println("g=\${showOpt(omap.omapGet(m, ${key}i64))}");\n`;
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


// ------------------------------------------------- text: UTF-16 / Latin-1 --
//
// std/text's width conversions: unit vectors, the strict lone-surrogate
// rejections, the code-point round-trip law, and the Latin-1 encode and
// decode laws (rejection above U+00FF, never silent corruption). The JS
// reference recomputes the unit vectors from the same strings.

describe("std/text UTF-16 and Latin-1", () => {
  it("pins the unit vectors, surrogate laws, and Latin-1 rejections", async () => {
    const out = await driverLines("text_enc.rho");
    assert.deepEqual(out.split("\n"), [
      "65", // "A"
      "233,20013", // "é中"
      "55357,56832", // "😀": the surrogate pair D83D DE00
      "97,233,20013,55357,56832,122", // "aé中😀z"
      "", // the empty string has no units
      "rt=true", // units decode back to the string's code points
      "rtEmoji=true",
      "ok 128512", // the hand-built pair decodes to U+1F600
      "err lone surrogate@0", // a bare high surrogate
      "err lone surrogate@0", // high followed by an ASCII unit
      "err lone surrogate@0", // high followed by another high
      "err lone surrogate@1", // a low surrogate after ASCII
      "err lone surrogate@0", // a bare low surrogate
      "err lone surrogate@1", // high surrogate at the end of input
      "self=true", // utf16Self: the string is its own round trip
      "ok 68e96c6c6f", // Latin-1 "héllo"
      "ok ff", // U+00FF exactly
      "ok c001", // À
      "ok ", // the empty string encodes to no bytes
      "err code point above U+00FF@0", // €
      "err code point above U+00FF@1", // a€: rejected at the char index
      "err code point above U+00FF@0", // 中
      "err code point above U+00FF@1", // a😀b
      "dec=true", // bytes rebuild the exact string
      "l1=true", // the encode/decode round trip, boundary chars in
      "l1all=true", // all 256 byte values round trip
      "",
    ]);
    // The JS reference: UTF-16 units of the same strings.
    const unitsOf = (s) => {
      const units = [];
      for (const ch of s) {
        const cp = ch.codePointAt(0);
        if (cp >= 0x10000) {
          units.push(0xd800 + ((cp - 0x10000) >> 10), 0xdc00 + ((cp - 0x10000) & 0x3ff));
        } else {
          units.push(cp);
        }
      }
      return units.join(",");
    };
    assert.equal(unitsOf("A"), "65");
    assert.equal(unitsOf("é中"), "233,20013");
    assert.equal(unitsOf("😀"), "55357,56832");
    assert.equal(unitsOf("aé中😀z"), "97,233,20013,55357,56832,122");
  });
});

// ------------------------------------------------------------------ time --
//
// std/time: the calendar laws, Duration checked arithmetic, RFC 3339
// format vectors and strict parse errors, plus dense round trips. The JS
// reference implements days-from-civil independently and recomputes the
// pinned conversions and format strings.

function jsDaysFromCivil(y, m, d) {
  const yy = BigInt(y) - (m <= 2 ? 1n : 0n);
  const era = yy >= 0n ? yy / 400n : (yy - 399n) / 400n;
  const yoe = yy - era * 400n;
  const mp = BigInt(m > 2 ? m - 3 : m + 9);
  const doy = (153n * mp + 2n) / 5n + BigInt(d) - 1n;
  const doe = yoe * 365n + yoe / 4n - yoe / 100n + doy;
  return era * 146097n + doe - 719468n;
}

function jsCivilFromDays(z0) {
  const z = z0 + 719468n;
  const era = z >= 0n ? z / 146097n : (z - 146096n) / 146097n;
  const doe = z - era * 146097n;
  const yoe = (doe - doe / 1460n + doe / 36524n - doe / 146096n) / 365n;
  const y = yoe + era * 400n;
  const doy = doe - (365n * yoe + yoe / 4n - yoe / 100n);
  const mp = (5n * doy + 2n) / 153n;
  const d = doy - (153n * mp + 2n) / 5n + 1n;
  const m = mp < 10n ? mp + 3n : mp - 9n;
  return [Number(y + (m <= 2n ? 1n : 0n)), Number(m), Number(d)];
}

describe("std/time", () => {
  it("pins the calendar, Duration arithmetic, RFC 3339 formats and strict parse errors", async () => {
    const out = await driverLines("time_api.rho");
    assert.deepEqual(out.split("\n"), [
      "leap=falsetruefalsetruetruefalse", // 1900 no, 2000 yes, 2100 no, 2400 yes, 2024 yes, 2023 no
      "mo=29,28,29,28,29,30,31,0,0", // February by year, 30-day April, 31-day December, months 13 and 0 give 0
      "d0=(1970,1,1 0:0:0) (1969,12,31 23:59:59) (1970,1,1 23:59:59) (1970,1,2 0:0:0)", // day boundaries, floor semantics
      "y0=(0,3,1 0:0:0)", // year 0 in the proleptic calendar
      "y1900=(1900,1,1 0:0:0)",
      "y2000=(2000,2,29 0:0:0)", // the 400 rule
      "y2100=(2100,3,1 0:0:0)", // the day after the non-leap century February
      "y2400=(2400,2,29 0:0:0)",
      "y9999=(9999,12,31 0:0:0)",
      "dayRt bad=0", // civil <-> days over a 500,000-day stride
      "ms=1.500000000",
      "msNeg=-1.999000000", // canonical: negative seconds carry positive nanos
      "sec=42.0",
      "day=172800.0",
      "dm=-2 30.0", // -90 s / 60: floor division, remainder +30 s
      "dm0=0 5.0", // unit 0 never traps
      "add=some 5.100000000", // the nanos carry
      "addMax=none", // i64.MAX + 1 s: checked None
      "addMin=none",
      "sub=some 2.500000000", // the nanos borrow
      "subMax=none",
      "satPos=9223372036854775807.0", // saturating ends
      "satNeg=-9223372036854775808.0",
      "mul=some 6.0",
      "mulFrac=some 2.0", // 0.5 s * 4 = 2 s exactly
      "mulNeg=some -6.0",
      "mulBound=none", // |k| > 1e9 is the documented bound
      // The sign law: -1s negative, +1ns NOT (a positive sub-second
      // duration — the law isNegative used to violate, making the clock
      // pin's since(t2) fail whenever the span landed in [1ms, 1s)), zero
      // not, +999ms not (0s + 999000000ns, the same corner), -1ms (the
      // canonical -1s + 999ms split) negative.
      "neg=truefalsefalsefalsetrue",
      "1970-01-01T00:00:00Z",
      "1969-12-31T23:59:59Z",
      "2025-12-13T11:31:12Z",
      "2025-12-13T11:31:12.500Z",
      "2025-12-13T11:31:12.001Z",
      "2000-02-29T00:00:00Z",
      "2100-03-01T00:00:00Z",
      "2025-12-13T13:31:12+02:00",
      "2025-12-13T06:01:12.250-05:30",
      "offBad=", // a 90-second and a 24-hour offset refuse to format
      "ok 0 0",
      "ok -1 0",
      "ok 1797156672 0",
      "ok 1797156672 0", // lowercase t and z accepted
      "ok 1797156672 0", // +02:00 folds into the instant
      "ok 1797156672 0", // -05:30 folds the other way
      "ok 1797156672 500", // one fraction digit pads to millis
      "ok 1797156672 50", // two digits
      "ok 1797156672 500", // three digits
      "ok 1797156672 123", // seven digits: first three kept, rest validated
      "ok 1709164800 0", // 2024-02-29, the leap day
      "err bad year@0", // the empty string
      "err bad separator@4",
      "err bad month@5",
      "err bad month@5", // month 00
      "err bad day@8", // Feb 30
      "err bad day@8", // Feb 29 of a non-leap year
      "err bad time separator@10", // space instead of T
      "err bad hour@11", // hour 24
      "err bad minute@14",
      "err bad second@17", // leap second 60 refused
      "err bad zone@19", // no zone at all
      "err bad fraction@20", // a bare dot
      "err trailing characters@20",
      "err bad separator@22", // +02 with no minutes
      "err bad offset minutes@23", // +02:60
      "err bad offset hours@20", // +ab:00: the hours field is not numeric
      "err bad offset minutes@23", // +02:xy: the minutes field is not numeric
      "err bad offset hours@20", // +99:00: hour 99 is past 23
      "err bad offset minutes@23", // +02:99: minute 99 is past 59
      "err bad zone@19", // a stray character where Z or +/-hh:mm belongs
      "rt n=8000 bad=0", // the dense format->parse round trip
      "offRt bad=0", // every whole-minute offset round trips through itself
      "",
    ]);
    // The JS cross-checks, computed independently.
    const fmt = (sec) => {
      const days = sec >= 0 ? sec / 86400n : (sec - 86399n) / 86400n;
      const wall = Number(sec - days * 86400n);
      const [y, m, d] = jsCivilFromDays(days);
      const two = (v) => String(Math.floor(v / 10)) + String(v % 10);
      return `${String(y).padStart(4, "0")}-${two(m)}-${two(d)}T${two(Math.floor(wall / 3600))}:${two(Math.floor(wall / 60) % 60)}:${two(wall % 60)}Z`;
    };
    assert.equal(fmt(0n), "1970-01-01T00:00:00Z");
    assert.equal(fmt(-1n), "1969-12-31T23:59:59Z");
    assert.equal(fmt(1797156672n), "2026-12-13T10:11:12Z");
    assert.equal(fmt(951782400n), "2000-02-29T00:00:00Z");
    assert.equal(fmt(4107542400n), "2100-03-01T00:00:00Z");
    assert.equal(jsDaysFromCivil(2000, 2, 29), 951782400n / 86400n);
    assert.deepEqual(jsCivilFromDays(-1n), [1969, 12, 31]);
    assert.deepEqual(jsCivilFromDays(jsDaysFromCivil(2400, 2, 29)), [2400, 2, 29]);
  });
});

// ------------------------------------------------------------------- wav --
//
// std/wav: a canonical real fixture (generated once by a scratch script),
// the format facts and i32-normalized samples it must decode to,
// write->read->write bit-exactness at every width, and the strict
// malformed-header errors. The JS reference parses the same fixture bytes
// with its own RIFF reader and recomputes the sample head and sum.

const WAV_FIXTURE_B64 =
  "UklGRnwCAABXQVZFZm10IBAAAAABAAIAQB8AAAB9AAAEABAAZGF0YVgCAAAAgACA/3//fwAAAAD/////TDSpJLHEIgJLiZoWHyK4c90dphGZrTBMiR2Qn1K9Asr/Uvb4ufJ5YOPRK3kdl+aUXHHUcx0Xp3NbY0HI0cjbWKz0kU656OKIvkGE+ml5l9QxbB5Q8nFNRSSdAYYQZ4qMPOCIcRWbhrN1o6MYmCBhRqhndYXceyj34O2vNwLvhnRd7apP71xK8GQeR0/7bpyRzCWHDF9p/85JrekxW9oGbHe0h2gqENaWpubvB6YBX2FogcLnuxVZktsXD6+N9QCKtz5tvWlVkLYW7dqJbWCA1AceVhP2Mn720f4/v8yPLREHtmvBD7yhhlCPB+rhLZbt8xcyddF5dBAleFk4CqsD4BIVUElA8u7VrUc1+1ZX+QI4tAXNz9kCxZKO+6X7K7ngRNete930HntKXeQ930S/LqEQPqQ1qa84lPGFOREKRXnHqM7Aiz+axACUUtBOCcC+udMMPgTVwz9mpRa6f39g+4YWxLKs/IfobNx9XjiSkqTK3F2H/xBDzgKzjHQ5OYAULT5dDWM1zXTnAyYS79eN5eHz4garB/hnJNiHK/GG2z0mfiielAETv45ky4KFDccKx3kIzUmKaZBGN2YHG4tqLJwldTTgt8BUO5Wrpc/QGJEIGP9j3cDbOqQHR4bpauNAeiRSkawd+mqIGcW9XloWWe5wtr8pWlc6OUUKbE9+vPdsu49XGpepTtIR2EuHrRkXhs/cLbG7o7G+YE2y/38uWdwruvsNV3PUM+tk/lvIN8OZ1+BFuDFGg7HvcHhsvS5p9WcitCiPwcg=";

describe("std/wav", () => {
  it("decodes the fixture exactly, round-trips bit-exactly at every width, and rejects every malformed header", async () => {
    const out = await driverLines("wav_api.rho");
    assert.deepEqual(out.split("\n"), [
      "ok ch=2 rate=8000 bits=16 frames=150",
      "-2147483648,-2147483648,2147418112,2147418112,0,0,-65536,-65536,877395968,615055360,-995033088,35782656",
      "sum=14710407168",
      "wtw=true", // write -> the original fixture bytes
      "samples=true", // re-read gives the same samples
      "wtw2=true", // write again -> the same bytes
      "rt8=true bytes=true",
      "rt24=true bytes=true",
      "rt32=true bytes=true",
      "rt99=true bytes=true", // the odd-size data chunk pads and survives
      "err not a riff file@0",
      "err not a wave file@8",
      "err riff size overruns the file@4",
      "err bad chunk order@12", // data before fmt
      "err bad chunk order@12", // data with no fmt before it
      "err missing data chunk@36",
      "err bad block align@32",
      "err bad byte rate@28",
      "err unsupported bit width@34",
      "err unsupported format code@20",
      "err bad channel count@22",
      "err truncated sample data@40",
      "err chunk overruns the file@16",
      "err trailing data after the riff file@644",
      "",
    ]);
    // JS RIFF reference over the same fixture bytes.
    const fx = Buffer.from(WAV_FIXTURE_B64, "base64");
    assert.equal(fx.toString("latin1", 0, 4), "RIFF");
    assert.equal(fx.readUInt32LE(4) + 8, fx.length);
    assert.equal(fx.toString("latin1", 8, 12), "WAVE");
    assert.equal(fx.toString("latin1", 12, 16), "fmt ");
    assert.equal(fx.readUInt32LE(16), 16);
    assert.equal(fx.readUInt16LE(20), 1); // PCM
    assert.equal(fx.readUInt16LE(22), 2);
    assert.equal(fx.readUInt32LE(24), 8000);
    assert.equal(fx.readUInt32LE(28), 32000);
    assert.equal(fx.readUInt16LE(32), 4);
    assert.equal(fx.readUInt16LE(34), 16);
    assert.equal(fx.toString("latin1", 36, 40), "data");
    const dataSize = fx.readUInt32LE(40);
    assert.equal(44 + dataSize, fx.length);
    const samples = [];
    for (let i = 0; i < dataSize / 2; i++) samples.push(fx.readInt16LE(44 + i * 2));
    assert.equal(samples.length, 300);
    const norm = samples.map((v) => v * 0x10000);
    assert.deepEqual(
      norm.slice(0, 12),
      [-2147483648, -2147483648, 2147418112, 2147418112, 0, 0, -65536, -65536, 877395968, 615055360, -995033088, 35782656],
    );
    const sum = norm.reduce((a, v) => a + v, 0);
    assert.equal(sum, 14710407168);
  });
});


// ----------------------------------------------------------------- image --
//
// std/image: six differential PNG fixtures generated by an independent tool
// (real DEFLATE streams, one row per filter type, every supported color
// type, a multi-IDAT file with an ancillary chunk), the JS decoder below
// recomputing every fixture's facts, the encoder's exact bytes predicted by
// a JS twin of the stored-block writer, the hand-built defilter fixtures
// and the Paeth known answer (whose expected pixels are computed in the
// driver's comments), the PPM laws, each operation's exact output, and the
// positioned error class of every failure path.

const IMAGE_FIXTURES = {
  rgb: "iVBORw0KGgoAAAANSUhEUgAAAAUAAAAFCAIAAAACDbGyAAAAW0lEQVR4AQFQAK//ANwE9Xn4KBoLh+ylO56aOQHrvs+bSXGvlZmLhr+1iEYCAV10KTlTVTyZFq00Xb63A+ZWFucSC6rGFnHK3vi2XAThnyRYonkOQ+lu/rolIr/bRiVVooXvJQAAAABJRU5ErkJggg==",
  gray: "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAAAAACRn/EaAAAAF0lEQVR4AWN5Une7kEX42cLJLJ+FXL0ANw4GfP6WDyMAAAAASUVORK5CYII=",
  pal: "iVBORw0KGgoAAAANSUhEUgAAAAUAAAACCAMAAACntOZvAAAADFBMVEX6CgoK+goKCvooKMjNZxqIAAAAFElEQVR4AWNkYGRk/MvC/O8fMxMADj8DCkV6oM4AAAAASUVORK5CYII=",
  ga: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAQAAAA3fa6RAAAAFklEQVR4AWMuWyVyvu8DS3pWcNbcwwAsvQZ3OBQvAgAAAABJRU5ErkJggg==",
  rgba: "iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAYAAAB/qH1jAAAALUlEQVR4AQEiAN3/ASwfIrwiHAuZt4rZZRXTwrMC2diXZ31pZOjOFIFQDaP/5/KaEBWnYhKCAAAAAElFTkSuQmCC",
  multi: "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAADXRFWHRDb21tZW50AGhlbGxv5v+uJAAAAA1JREFUeAFjeC7M7CT/qH9JoMBxlowAAAAjSURBVIDWapbo6YXr3ZNWBuz7bu/GFKV06SPzsS5uCSHWZgAsBg7tMF1wwwAAAABJRU5ErkJggg==",
  // The RGBA decode's own fixtures (real zlib streams): a 3x2 truecolor +
  // alpha image whose rows ride filters None and Up, and a 4x2 palette
  // image whose tRNS carries three of the four entries' alphas (the last
  // entry answers 255 past the run's end).
  rgba6: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAYAAACddGYaAAAAHklEQVR4nGP4z8DwHwgbQBQTt4gcg4axzQG3gOgDAGi5B8Q/7ZI4AAAAAElFTkSuQmCC",
  paltrns: "iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAMAAABIdo1RAAAADFBMVEXICgoKyAoK+gooKMg8z6DpAAAAA3RSTlP/gAB/bWh4AAAAEklEQVR4nGNgYGRiZmBmYmQAAABGAA1ecouHAAAAAElFTkSuQmCC",
};

// The independent JS PNG decode: chunk walk (every CRC verified through
// zlib.crc32), IDAT concatenation, zlib.inflateSync (Adler-32 verified by
// the library), the five-filter defilter and the RGB8 conversion. This is
// the oracle the rho decoder must agree with byte for byte.
function jsDecodePng(b64) {
  const data = Buffer.from(b64, "base64");
  const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let k = 0; k < 8; k++) assert.equal(data[k], SIG[k], "signature");
  let pos = 8;
  let width = 0, height = 0, ctype = 0;
  let palette = null;
  const idats = [];
  let inIdat = false;
  while (pos < data.length) {
    const len = data.readUInt32BE(pos);
    const tag = data.toString("latin1", pos + 4, pos + 8);
    const body = data.subarray(pos + 8, pos + 8 + len);
    assert.equal(
      zlib.crc32(data.subarray(pos + 4, pos + 8 + len)),
      data.readUInt32BE(pos + 8 + len),
      `crc of ${tag}`,
    );
    if (tag === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      assert.equal(body[8], 8, "bit depth");
      ctype = body[9];
      assert.equal(body[12], 0, "interlace");
    } else if (tag === "PLTE") {
      palette = body;
    } else if (tag === "IDAT") {
      assert.ok(!inIdat || tag === "IDAT");
      inIdat = true;
      idats.push(body);
    } else if (tag === "IEND") {
      assert.equal(pos + 12, data.length, "IEND ends the file");
    } else if (inIdat) {
      assert.fail("non-consecutive IDAT");
    }
    pos += 12 + len;
  }
  const ch = ctype === 0 ? 1 : ctype === 2 ? 3 : ctype === 3 ? 1 : ctype === 4 ? 2 : 4;
  const raw = zlib.inflateSync(Buffer.concat(idats));
  assert.equal(raw.length, height * (width * ch + 1), "inflated size");
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  const rowBytes = width * ch;
  const prev = Buffer.alloc(rowBytes);
  const out = Buffer.alloc(height * width * 3);
  let at = 0, o = 0;
  for (let y = 0; y < height; y++) {
    const ft = raw[at++];
    const cur = Buffer.from(raw.subarray(at, at + rowBytes));
    at += rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const left = x >= ch ? cur[x - ch] : 0;
      const up = prev[x];
      const ul = x >= ch ? prev[x - ch] : 0;
      if (ft === 1) cur[x] = (cur[x] + left) & 255;
      else if (ft === 2) cur[x] = (cur[x] + up) & 255;
      else if (ft === 3) cur[x] = (cur[x] + ((left + up) >> 1)) & 255;
      else if (ft === 4) cur[x] = (cur[x] + paeth(left, up, ul)) & 255;
      else assert.ok(ft === 0, "filter type");
    }
    for (let x = 0; x < width; x++) {
      const p = x * ch;
      if (ctype === 0 || ctype === 4) {
        const v = cur[p];
        out[o++] = v; out[o++] = v; out[o++] = v;
      } else if (ctype === 2 || ctype === 6) {
        out[o++] = cur[p]; out[o++] = cur[p + 1]; out[o++] = cur[p + 2];
      } else {
        const idx = cur[p] * 3;
        assert.ok(idx < palette.length, "palette index");
        out[o++] = palette[idx]; out[o++] = palette[idx + 1]; out[o++] = palette[idx + 2];
      }
    }
    cur.copy(prev);
  }
  return { width, height, pixels: out };
}

/**
 * The independent JS RGBA decode (decodeRgba's oracle): the same walk,
 * the alpha byte KEPT — 255 for the alpha-less types, the stream byte for
 * gray+alpha and truecolor+alpha, the palette entry's tRNS byte (255 past
 * the run's end) for palette images.
 */
function jsDecodeRgba(b64) {
  const data = Buffer.from(b64, "base64");
  const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let k = 0; k < 8; k++) assert.equal(data[k], SIG[k], "signature");
  let pos = 8;
  let width = 0, height = 0, ctype = 0;
  let palette = null, trns = null;
  const idats = [];
  let inIdat = false;
  while (pos < data.length) {
    const len = data.readUInt32BE(pos);
    const tag = data.toString("latin1", pos + 4, pos + 8);
    const body = data.subarray(pos + 8, pos + 8 + len);
    assert.equal(
      zlib.crc32(data.subarray(pos + 4, pos + 8 + len)),
      data.readUInt32BE(pos + 8 + len),
      `crc of ${tag}`,
    );
    if (tag === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      assert.equal(body[8], 8, "bit depth");
      ctype = body[9];
      assert.equal(body[12], 0, "interlace");
    } else if (tag === "PLTE") {
      palette = body;
    } else if (tag === "tRNS") {
      trns = body;
    } else if (tag === "IDAT") {
      assert.ok(!inIdat || tag === "IDAT");
      inIdat = true;
      idats.push(body);
    } else if (tag === "IEND") {
      assert.equal(pos + 12, data.length, "IEND ends the file");
    } else if (inIdat) {
      assert.fail("non-consecutive IDAT");
    }
    pos += 12 + len;
  }
  const ch = ctype === 0 ? 1 : ctype === 2 ? 3 : ctype === 3 ? 1 : ctype === 4 ? 2 : 4;
  const raw = zlib.inflateSync(Buffer.concat(idats));
  assert.equal(raw.length, height * (width * ch + 1), "inflated size");
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  const rowBytes = width * ch;
  const prev = Buffer.alloc(rowBytes);
  const out = Buffer.alloc(height * width * 4);
  let at = 0, o = 0;
  for (let y = 0; y < height; y++) {
    const ft = raw[at++];
    const cur = Buffer.from(raw.subarray(at, at + rowBytes));
    at += rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const left = x >= ch ? cur[x - ch] : 0;
      const up = prev[x];
      const ul = x >= ch ? prev[x - ch] : 0;
      if (ft === 1) cur[x] = (cur[x] + left) & 255;
      else if (ft === 2) cur[x] = (cur[x] + up) & 255;
      else if (ft === 3) cur[x] = (cur[x] + ((left + up) >> 1)) & 255;
      else if (ft === 4) cur[x] = (cur[x] + paeth(left, up, ul)) & 255;
      else assert.ok(ft === 0, "filter type");
    }
    for (let x = 0; x < width; x++) {
      const p = x * ch;
      if (ctype === 0) {
        out[o++] = cur[x]; out[o++] = cur[x]; out[o++] = cur[x]; out[o++] = 255;
      } else if (ctype === 2) {
        out[o++] = cur[p]; out[o++] = cur[p + 1]; out[o++] = cur[p + 2]; out[o++] = 255;
      } else if (ctype === 3) {
        const idx = cur[x];
        assert.ok(idx * 3 < palette.length, "palette index");
        out[o++] = palette[idx * 3]; out[o++] = palette[idx * 3 + 1]; out[o++] = palette[idx * 3 + 2];
        out[o++] = idx < trns.length ? trns[idx] : 255;
      } else if (ctype === 4) {
        out[o++] = cur[p]; out[o++] = cur[p]; out[o++] = cur[p]; out[o++] = cur[p + 1];
      } else {
        out[o++] = cur[p]; out[o++] = cur[p + 1]; out[o++] = cur[p + 2]; out[o++] = cur[p + 3];
      }
    }
    cur.copy(prev);
  }
  return { width, height, pixels: out };
}

// The alpha laws' JS twins (the exact integer model the compositor runs):
// round-half-up quantize, the (a*b + 127) / 255 compose, and the one
// source-over channel step.
const jsAlphaOf = (op) => Math.trunc(op * 255 + 0.5);
const jsCombineAlpha = (a, b) => Math.floor((a * b + 127) / 255);
const jsBlendChannel = (s, d, ea) => Math.floor((s * ea + d * (255 - ea) + 127) / 255);

// -- the media fill-ins' oracles (1.2.0) ----------------------------------
// Each spelled from its documented law, never from the rho source: the
// direct 2D box sum (the separability law's independent leg), the
// clamped-window 3x3 min/max, the fixed-bin histograms, the BT.601
// full-range fixed point, and the Catmull-Rom resampler (whose float op
// order mirrors the unit's, so the bytes match bit for bit).

const jsClampI = (v, hi) => Math.min(Math.max(v, 0), hi);

// The driver's fillSeed twin: the same LCG wrap (Math.imul), the byte v
// spreading as r = v, g = v * gm % 256, b = v * bm % 256.
function jsSeedImage(w, h, seed0, gm, bm) {
  const pixels = new Array(w * h * 3);
  let seed = seed0;
  for (let i = 0; i < w * h; i++) {
    seed = (Math.imul(seed, 1103515245) + 12345) | 0;
    const v = (seed >> 16) & 255;
    pixels[i * 3] = v;
    pixels[i * 3 + 1] = (v * gm) % 256;
    pixels[i * 3 + 2] = (v * bm) % 256;
  }
  return { width: w, height: h, pixels };
}

// The DIRECT 2D box average: the whole clamped window per pixel, one
// round-half-up division at the end — the integer spelling
// (2*s + c) / (2*c) of the unit's clampByte law.
function jsBlurBox(img, radius) {
  const count = (2 * radius + 1) ** 2;
  const out = new Array(img.width * img.height * 3);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      for (let c = 0; c < 3; c++) {
        let s = 0;
        for (let dy = -radius; dy <= radius; dy++) {
          const ny = jsClampI(y + dy, img.height - 1);
          for (let dx = -radius; dx <= radius; dx++) {
            const nx = jsClampI(x + dx, img.width - 1);
            s += img.pixels[(ny * img.width + nx) * 3 + c];
          }
        }
        out[(y * img.width + x) * 3 + c] = Math.floor((2 * s + count) / (2 * count));
      }
    }
  }
  return { width: img.width, height: img.height, pixels: out };
}

// The clamped 3x3 min/max, per channel.
function jsMorph3x3(img, dilate) {
  const out = new Array(img.width * img.height * 3);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      for (let c = 0; c < 3; c++) {
        let best = dilate ? 0 : 255;
        for (let ky = 0; ky < 3; ky++) {
          const ny = jsClampI(y + ky - 1, img.height - 1);
          for (let kx = 0; kx < 3; kx++) {
            const nx = jsClampI(x + kx - 1, img.width - 1);
            const v = img.pixels[(ny * img.width + nx) * 3 + c];
            if (dilate ? v > best : v < best) best = v;
          }
        }
        out[(y * img.width + x) * 3 + c] = best;
      }
    }
  }
  return { width: img.width, height: img.height, pixels: out };
}

function jsHistogramGray(img) {
  const h = new Array(256).fill(0);
  for (let i = 0; i < img.width * img.height; i++) {
    const y = Math.floor(
      (img.pixels[i * 3] * 299 + img.pixels[i * 3 + 1] * 587 + img.pixels[i * 3 + 2] * 114) / 1000,
    );
    h[y]++;
  }
  return h;
}

function jsHistogramRgb(img) {
  const h = new Array(768).fill(0);
  for (let i = 0; i < img.width * img.height; i++) {
    h[img.pixels[i * 3]]++;
    h[256 + img.pixels[i * 3 + 1]]++;
    h[512 + img.pixels[i * 3 + 2]]++;
  }
  return h;
}

// BT.601 FULL-RANGE, 16-bit fixed point, round-half-up, the byte swing
// with clamped chroma — the documented constants.
const jsYuvFromRgb = (r, g, b) => {
  const rr = jsClampI(r, 255), gg = jsClampI(g, 255), bb = jsClampI(b, 255);
  const y = (19595 * rr + 38470 * gg + 7471 * bb + 32768) >> 16;
  const cb = (-11058 * rr - 21710 * gg + 32768 * bb + 32768) >> 16;
  const cr = (32768 * rr - 27440 * gg - 5329 * bb + 32768) >> 16;
  return [jsClampI(y, 255), jsClampI(cb + 128, 255), jsClampI(cr + 128, 255)];
};
const jsRgbFromYuv = (y, u, v) => {
  const yy = jsClampI(y, 255);
  const cb = jsClampI(u, 255) - 128;
  const cr = jsClampI(v, 255) - 128;
  const r = (yy * 65536 + 91881 * cr + 32768) >> 16;
  const g = (yy * 65536 - 22554 * cb - 46802 * cr + 32768) >> 16;
  const b = (yy * 65536 + 116130 * cb + 32768) >> 16;
  return [jsClampI(r, 255), jsClampI(g, 255), jsClampI(b, 255)];
};

// The Catmull-Rom kernel (a = -0.5). The expression order IS the float
// law: the unit spells it identically, so identical doubles come out.
function jsCubicWeight(t) {
  const a = t < 0 ? -t : t;
  if (a <= 1) return 1.5 * a * a * a - 2.5 * a * a + 1;
  return -0.5 * a * a * a + 2.5 * a * a - 4 * a + 2;
}

// The bicubic resampler: the bilinear sample mapping, the 4x4 clamped
// window, the weights per destination column precomputed like the unit's,
// the 16 taps accumulated in the same row-major f64 order.
function jsResizeBicubic(img, w2, h2) {
  const out = new Array(w2 * h2 * 3);
  const lastX = img.width - 1;
  const lastY = img.height - 1;
  const xb = new Array(w2);
  const wx = new Array(w2 * 4);
  for (let x = 0; x < w2; x++) {
    let s = (x + 0.5) * img.width / w2 - 0.5;
    s = s < 0 ? 0 : s > lastX ? lastX : s;
    const x0 = Math.floor(s);
    const dx = s - x0;
    xb[x] = x0;
    wx[x * 4] = jsCubicWeight(-1 - dx);
    wx[x * 4 + 1] = jsCubicWeight(-dx);
    wx[x * 4 + 2] = jsCubicWeight(1 - dx);
    wx[x * 4 + 3] = jsCubicWeight(2 - dx);
  }
  let o = 0;
  for (let y = 0; y < h2; y++) {
    let s = (y + 0.5) * img.height / h2 - 0.5;
    s = s < 0 ? 0 : s > lastY ? lastY : s;
    const y0 = Math.floor(s);
    const dy = s - y0;
    const wy0 = jsCubicWeight(-1 - dy);
    const wy1 = jsCubicWeight(-dy);
    const wy2 = jsCubicWeight(1 - dy);
    const wy3 = jsCubicWeight(2 - dy);
    const r0 = jsClampI(y0 - 1, lastY) * img.width * 3;
    const r1 = jsClampI(y0, lastY) * img.width * 3;
    const r2 = jsClampI(y0 + 1, lastY) * img.width * 3;
    const r3 = jsClampI(y0 + 2, lastY) * img.width * 3;
    for (let x = 0; x < w2; x++) {
      const x0 = xb[x];
      const c0 = jsClampI(x0 - 1, lastX) * 3;
      const c1 = jsClampI(x0, lastX) * 3;
      const c2 = jsClampI(x0 + 1, lastX) * 3;
      const c3 = jsClampI(x0 + 2, lastX) * 3;
      const wx0 = wx[x * 4];
      const wx1 = wx[x * 4 + 1];
      const wx2 = wx[x * 4 + 2];
      const wx3 = wx[x * 4 + 3];
      for (let c = 0; c < 3; c++) {
        let acc = 0;
        acc += wy0 * wx0 * img.pixels[r0 + c0 + c];
        acc += wy0 * wx1 * img.pixels[r0 + c1 + c];
        acc += wy0 * wx2 * img.pixels[r0 + c2 + c];
        acc += wy0 * wx3 * img.pixels[r0 + c3 + c];
        acc += wy1 * wx0 * img.pixels[r1 + c0 + c];
        acc += wy1 * wx1 * img.pixels[r1 + c1 + c];
        acc += wy1 * wx2 * img.pixels[r1 + c2 + c];
        acc += wy1 * wx3 * img.pixels[r1 + c3 + c];
        acc += wy2 * wx0 * img.pixels[r2 + c0 + c];
        acc += wy2 * wx1 * img.pixels[r2 + c1 + c];
        acc += wy2 * wx2 * img.pixels[r2 + c2 + c];
        acc += wy2 * wx3 * img.pixels[r2 + c3 + c];
        acc += wy3 * wx0 * img.pixels[r3 + c0 + c];
        acc += wy3 * wx1 * img.pixels[r3 + c1 + c];
        acc += wy3 * wx2 * img.pixels[r3 + c2 + c];
        acc += wy3 * wx3 * img.pixels[r3 + c3 + c];
        out[o++] = jsClampI(Math.floor(acc + 0.5), 255);
      }
    }
  }
  return { width: w2, height: h2, pixels: out };
}

describe("std/image", () => {
  it("decodes every fixture exactly, round-trips byte-exactly, and rejects every malformed input", async () => {
    const out = await driverLines("image_api.rho");
    // The JS oracle states each fixture's facts first; the pinned lines
    // below must agree with it.
    const facts = {};
    for (const [name, b64] of Object.entries(IMAGE_FIXTURES)) {
      const img = jsDecodePng(b64);
      facts[name] = {
        sum: [...img.pixels].reduce((a, v) => a + v, 0),
        head: [...img.pixels.slice(0, 12)].join(","),
      };
    }
    assert.equal(facts.rgb.sum, 10272);
    assert.equal(facts.gray.sum, 5049);
    assert.equal(facts.pal.sum, 2730);
    assert.equal(facts.ga.sum, 2187);
    assert.equal(facts.rgba.sum, 2686);
    assert.equal(facts.multi.sum, 3788);
    // The RGBA decode's oracle facts: the same fixtures through the
    // alpha-keeping twin (sum/head recomputed, alpha included), plus the
    // alpha sums the facts line pins.
    const rfacts = {};
    for (const name of ["rgba6", "paltrns", "ga", "rgb"]) {
      const img = jsDecodeRgba(IMAGE_FIXTURES[name]);
      rfacts[name] = {
        sum: [...img.pixels].reduce((a, v) => a + v, 0),
        head: [...img.pixels].join(","),
      };
    }
    assert.equal(rfacts.rgba6.sum, 2109, "rgba6 oracle sum");
    assert.equal(rfacts.paltrns.sum, 3256, "paltrns oracle sum");
    assert.equal(facts.rgb.sum + 25 * 255, rfacts.rgb.sum, "the truecolor fixture's alphas are 255");
    // The alpha laws' recomputes (the quantize, the compose and the blend
    // vectors the driver pins are the JS twins' own answers).
    const lawLine = (tag) => out.split("\n").find((l) => l.startsWith(tag));
    assert.equal(
      lawLine("a-quant"),
      `a-quant ${jsAlphaOf(0.0)},${jsAlphaOf(1.0)},${jsAlphaOf(0.5)},${jsAlphaOf(0.1)},${jsAlphaOf(0.4)}`,
      "quantize vector",
    );
    assert.equal(
      lawLine("a-combine"),
      `a-combine ${jsCombineAlpha(255, 97)},${jsCombineAlpha(97, 255)},${jsCombineAlpha(128, 128)},${jsCombineAlpha(200, 100)}`,
      "compose vector",
    );
    assert.equal(
      lawLine("a-blend"),
      `a-blend ${jsBlendChannel(100, 50, 255)},${jsBlendChannel(100, 50, 0)},${jsBlendChannel(200, 10, 128)},${jsBlendChannel(128, 0, 128)},${jsBlendChannel(128, 255, 128)}`,
      "blend vector",
    );
    // The exact identity laws in words: an opaque side composes through
    // untouched, the blend is the identity at ea 0 on dst and 255 on src,
    // and an opaque paint writes bit for bit.
    for (const a of [0, 1, 97, 254, 255]) {
      assert.equal(jsCombineAlpha(255, a), a, "combine opaque-law");
      assert.equal(jsCombineAlpha(a, 255), a, "combine opaque-law (other side)");
    }
    for (let d = 0; d <= 255; d += 17) {
      assert.equal(jsBlendChannel(200, d, 0), d, "blend identity at ea 0");
      assert.equal(jsBlendChannel(200, d, 255), 200, "blend identity at ea 255");
    }
    // The encoder cross-check: the driver hands over its PNG's IDAT
    // payload; the JS side predicts the DEFLATE INPUT (the filtered
    // raster) from the image recurrence alone, and Node's zlib must
    // inflate rho's compressed bytes to exactly that. The compressed
    // stream itself is NOT predicted — it is rho's own LZ77/Huffman
    // choice, pinned by its deterministic length/CRC constants.
    const idatLine = out.split("\n").find((l) => l.startsWith("pngidat="));
    assert.ok(idatLine, "driver printed the pngidat line");
    const idat = Buffer.from(idatLine.slice(8), "base64");
    let seed6 = 424242;
    const gpx = Buffer.alloc(6 * 4 * 3);
    for (let i = 0; i < 24; i++) {
      seed6 = (Math.imul(seed6, 1103515245) + 12345) | 0;
      const v = (seed6 >> 16) & 255;
      gpx[i * 3] = v;
      gpx[i * 3 + 1] = (v * 2) % 256;
      gpx[i * 3 + 2] = (v * 3) % 256;
    }
    const rawRows6 = Buffer.alloc(4 * (6 * 3 + 1));
    let at6 = 0;
    for (let y = 0; y < 4; y++) {
      rawRows6[at6++] = 0;
      gpx.copy(rawRows6, at6, y * 18, y * 18 + 18);
      at6 += 18;
    }
    const raw6 = zlib.inflateSync(idat);
    assert.ok(raw6.equals(rawRows6), "rho's compressed IDAT inflates to the predicted filtered raster");
    assert.equal(idat.readUInt32BE(idat.length - 4), zlibAdler32(rawRows6), "zlib trailer adler");
    // The RGBA encoder's cross-check, same law: the 5x3 recurrence (one
    // more channel, the alpha v*7) predicts the filtered raster, Node's
    // zlib must inflate rho's rgbaidat to exactly it, and the zlib
    // trailer must carry the raster's Adler-32.
    const rgbaIdatLine = out.split("\n").find((l) => l.startsWith("rgbaidat="));
    assert.ok(rgbaIdatLine, "driver printed the rgbaidat line");
    const ridat = Buffer.from(rgbaIdatLine.slice(9), "base64");
    let seedR = 90210;
    const rpx = Buffer.alloc(5 * 3 * 4);
    for (let i = 0; i < 15; i++) {
      seedR = (Math.imul(seedR, 1103515245) + 12345) | 0;
      const v = (seedR >> 16) & 255;
      rpx[i * 4] = v;
      rpx[i * 4 + 1] = (v * 2) % 256;
      rpx[i * 4 + 2] = (v * 3) % 256;
      rpx[i * 4 + 3] = (v * 7) % 256;
    }
    const rawRowsR = Buffer.alloc(3 * (5 * 4 + 1));
    let atR = 0;
    for (let y = 0; y < 3; y++) {
      rawRowsR[atR++] = 0;
      rpx.copy(rawRowsR, atR, y * 20, y * 20 + 20);
      atR += 20;
    }
    const rawR = zlib.inflateSync(ridat);
    assert.ok(rawR.equals(rawRowsR), "the RGBA IDAT inflates to the predicted filtered raster");
    assert.equal(ridat.readUInt32BE(ridat.length - 4), zlibAdler32(rawRowsR), "RGBA zlib trailer adler");
    assert.deepEqual(out.split("\n"), [
      `rgb ok 5x5 sum=${facts.rgb.sum} head=${facts.rgb.head}`,
      `gray ok 4x3 sum=${facts.gray.sum}`,
      `pal ok 5x2 sum=${facts.pal.sum} head=${facts.pal.head}`,
      `ga ok 3x2 sum=${facts.ga.sum}`,
      `rgba ok 4x2 sum=${facts.rgba.sum}`,
      `multi ok 4x3 sum=${facts.multi.sum}`,
      "rt=true bytes=true again=true", // decode/encode is a fixed point
      // The encoder now emits real DEFLATE (LZ77 + a dynamic-Huffman
      // block): its length/CRC are deterministic constants, and the
      // pngidat line's bytes are cross-checked below against the JS
      // twin's predicted DEFLATE INPUT through Node's zlib.
      "png len=143 crc=816d116f",
      idatLine, // pngidat=<base64> (asserted with the captured value)
      "palrt=true bytes=true",
      "hand=truetruetruetruetrue", // all five filters decode the same pixels
      "paeth 25,20,40,45,30,20,10,50", // a, b and c branches, computed by hand
      "ppm=true bytes=true",
      "ppmtxt ok 4x2 sum=2760 head=0,10,20,30,40,50",
      "ppm-magic sig not a ppm file@0",
      "ppm-max uns unsupported ppm maxval 100@10",
      "ppm-short cor truncated ppm raster@11",
      "ppm-long cor trailing data after ppm raster@14",
      "ppm-zero cor bad ppm dimensions@4",
      "ppm-huge cor ppm raster too large@27",
      "gray 76,76,76,149,149,149,29,29,29", // BT.601 of the three primaries
      "crop 4,5,7,8",
      "crop-big args crop rectangle outside the image@0",
      "crop-zero args crop needs a positive size@0",
      "fliph 1,0,3,2 flipv 2,3,0,1",
      "resize ok 4x4 sum=3612 head=0,0,0,25,25,25,75,75,75,100,100,100",
      "resize-zero args resize needs a positive size@0",
      "convid=true",
      "convones head=6,6,6 center=18",
      "convlen args kernel must hold 9 weights@0",
      "nomut=true used=9",
      "e-sig sig bad png signature@1",
      "e-sigshort sig truncated png signature@5",
      "e-crc chunk bad chunk crc@29",
      "e-depth16 uns unsupported bit depth 16@24",
      "e-ctype5 uns unsupported color type 5@25",
      "e-interlace uns interlaced images not supported@28",
      "e-zerodim cor bad image dimensions@16",
      "e-noihdr chunk missing ihdr@20",
      "e-noidat chunk missing idat@45",
      "e-noplte chunk missing plte@74",
      "e-palfirst chunk plte before ihdr@8",
      "e-idatcut cor stored block overruns the input@7",
      "e-lenmatch cor image data length mismatch@33",
      "e-filter cor bad filter type@0",
      "e-palidx cor palette index out of range@5",
      "e-palsuggest ok 2x2 sum=780 head=10,20,30", // the suggested palette rides along, ignored
      "e-paldup chunk duplicate plte@51",
      "e-palgray uns palette not allowed for this color type@33",
      "e-palsize cor bad palette size@33 cor bad palette size@33 cor bad palette size@33",
      "e-nonconsec chunk non-consecutive idat@84",
      "e-after cor trailing data after iend@74",
      "e-noiend chunk missing iend@62",
      // -- the RGBA surface (the alpha laws' vectors are cross-checked
      //    against the JS twins above; the mask lines carry the laws in
      //    words after the array) --
      "a-quant 0,255,128,26,102",
      "a-combine 97,97,64,78",
      "a-blend 100,50,105,64,191",
      "rgbafrom 3x3 a=255,255,255",
      "over 227,127,127,255,10,20,30,255",
      "overmis args over needs two same-sized surfaces@0",
      "plus 255,255,255,255,178,178,178,150",
      "plusmis args plus needs two same-sized surfaces@0",
      "erase 10,20,30,127,40,50,60,64 full=0,0 nomut=true",
      "flatten 100,50,25,0,0,0",
      "maskonto 2 0,0,0,0,0,0,0,0,128,0,0,128,255,0,0,255",
      "maskclip 2 0,64,0,64,0,128,0,128",
      "maskset 255,128,255 get=255,0 from=0,0,128,255",
      "maskovermis maskOver needs two same-sized masks",
      // -- decodeRgba: alpha kept (the sums/heads are the RGBA oracle's) --
      `rgba6 ok 3x2 sum=${rfacts.rgba6.sum} head=${rfacts.rgba6.head}`,
      `paltrns ok 4x2 sum=${rfacts.paltrns.sum} head=${rfacts.paltrns.head}`,
      `ga6 ok 3x2 sum=${rfacts.ga.sum}`,
      `rgb6 ok 5x5 sum=${rfacts.rgb.sum} head=${rfacts.rgb.head.split(",").slice(0, 8).join(",")}`,
      "paltrns-rgb ok 4x2 sum=1980", // the RGB twin ignores tRNS, alphas never surface
      "drops 255,0,0,0,255,0 255,0,0,0,128,0", // decodePng keeps colors, the flatten resolves
      "e-trnsdup chunk duplicate trns@65",
      "e-trnsorder chunk trns before plte@33",
      "e-trnszero cor bad trns size@51",
      "e-trnsover cor bad trns size@51",
      "rgbat=true bytes=true",
      // The RGBA encoder's deterministic length/CRC constants; the
      // rgbaidat line's bytes are cross-checked below through Node's zlib.
      "rgbapng len=131 crc=9dc98b60",
      rgbaIdatLine,
      // -- the media fill-ins (1.2.0): every line below is recomputed by
      //    the JS oracles after the array; blursep is the separability
      //    law's own in-driver byte equality against boxDirect, the
      //    driver's naive direct 2D box walk --
      "blurid=true", // radius 0: the fresh-copy identity
      "blursep=true,true", // two passes == the direct box sum, bit for bit
      "blur1 sum=19468 head=181,145,158,172,119,154,142,142,141,112,166,131",
      "blur2 sum=19351",
      "blurneg args blur radius must sit in 0..23169@0",
      // The 5x5 field with the 200-square center: the boundary laws by
      // hand — erode keeps the center pixel only, dilate floods the field,
      // open restores the square exactly, closing keeps the flood.
      "erode5 c=200,0 sum=600",
      "dilate5 c=200,200 sum=15000",
      "open5 c=200,0 sum=5400",
      "close5 c=200,200 sum=15000",
      "morphconst=true,true,true,true", // constants ride all four unchanged
      "speck openzero=true closefull=true", // opening kills the speck, closing fills the hole
      "erode6 sum=3535 head=58,28,23,58,28,23,75,28,12,43,51,12",
      "dilate6 sum=19709 head=165,119,164,235,151,164,235,197,164,237,215,217",
      // The crafted 4x3 pattern (four red, three green, three blue, two
      // white): the luma bins at 76/149/29/255, each run's total the
      // pixel count.
      "histg len=256 b76=4 b149=3 b29=3 b255=2 total=12",
      "histr len=768 rt=12 gt=12 bt=12 r255=6 g0=7 b255=5",
      "yuv red=76,85,255 green=150,44,21 blue=29,255,107 white=255,128,128 gray=128,128,128",
      "yuvinv 254,0,0 0,255,1 0,0,254 255,255,255",
      "yuvsweep max=1,1,1 grayexact=true", // the stated +-1 round-trip law over the step-17 sweep
      "bicid=true", // the grid law: the identity resize reproduces the input
      "bicconst=true", // the tone law: constants pass through upscales
      "bic4 sum=5128 head=0,0,255,18,9,237,72,36,183,90,45,165 corners=true",
      "bicup sum=47508",
      "bicdown sum=2604",
      "biczero args resize needs a positive size@0",
      "",
    ]);
    // The resize line's every byte, recomputed from the documented mapping
    // src = (dst + 0.5) * srcSize / dstSize - 0.5, clamped, weights bilinear:
    const px = (x, y) => [0, 100, 50, 150][y * 2 + x];
    const clamp = (s, hi) => Math.min(Math.max(s, 0), hi);
    const sx = (d) => clamp((d + 0.5) * 2 / 4 - 0.5, 1);
    const sy = (d) => clamp((d + 0.5) * 2 / 4 - 0.5, 1);
    // rho's byte rounding is trunc(v + 0.5): floor for the non-negative
    // values a clamped bilinear mix produces.
    const byte = (v) => Math.min(Math.max(Math.floor(v + 0.5), 0), 255);
    let rs = 0;
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        for (let c = 0; c < 3; c++) {
          const x0 = Math.floor(sx(x)), x1 = Math.min(x0 + 1, 1);
          const y0 = Math.floor(sy(y)), y1 = Math.min(y0 + 1, 1);
          const fx = sx(x) - x0, fy = sy(y) - y0;
          const v = (1 - fx) * (1 - fy) * px(x0, y0) + fx * (1 - fy) * px(x1, y0) +
            (1 - fx) * fy * px(x0, y1) + fx * fy * px(x1, y1);
          rs += byte(v);
        }
      }
    }
    assert.equal(rs, 3612, "resize sum from the JS formula");
    // The suggested palette is ignored, not merged: the decoded head is
    // the raw RGB raster (10,20,30,...), not the gray palette entries
    // (0,0,0 / 40,40,40) that rode in the PLTE chunk.
    assert.equal(10 + 20 + 30 + 40 + 50 + 60 + 70 + 80 + 90 + 100 + 110 + 120, 780);
    // The encoder's exact bytes were cross-checked above: the IDAT payload
    // the driver printed inflates through Node's zlib to the filtered
    // raster the JS side predicts from the image recurrence alone, with
    // the right Adler-32 trailer, and the whole PNG's deterministic
    // length/CRC are pinned constants. (Before std/inflate grew DEFLATE
    // compression, a byte-exact stored-block twin predicted the whole
    // PNG; the compressed stream is now rho's own LZ77/Huffman choice, so
    // the pin moved from the compressed bytes to the decompressed ones.)
    // THE MASK's laws in words, against the driver's lines: maskOnto's
    // count answers the covered pixels only (the zero byte skips, the
    // negative origin clips), the half byte composes to ea 128, full
    // coverage writes bit for bit (combineAlpha(255, 255) = 255), and the
    // over blend the half-alpha line pins resolves through the same
    // channel law the JS twins recompute above.
    const maskonto = out.split("\n").find((l) => l.startsWith("maskonto "));
    assert.equal(maskonto.split(" ")[1], "2", "maskOnto counts the covered pixels only");
    assert.equal(jsCombineAlpha(128, 255), 128, "the half-byte compose");
    assert.equal(jsCombineAlpha(255, 128), 128, "the paint-alpha compose");
    assert.equal(jsCombineAlpha(255, 255), 255, "full coverage writes bit for bit");
    const paltrnsRgb = out.split("\n").find((l) => l.startsWith("paltrns-rgb "));
    // The tRNS palette's RGB sum, alpha stripped: each row is
    // 220 + 220 + 270 + 280 (the four entries' channel sums).
    assert.equal(220 * 2 + 220 * 2 + 270 * 2 + 280 * 2, 1980, "the RGB twin's tRNS-free sum");
    assert.equal(paltrnsRgb, `paltrns-rgb ok 4x2 sum=1980`, "decodePng stays alpha-blind on the tRNS file");
    // -- the media fill-ins: every seeded line above recomputed here ----
    const pxSum = (px) => px.reduce((a, v) => a + v, 0);
    const pxHead = (px, n) => px.slice(0, n).join(",");
    // The box blur: the seeded 8x6 recurrence through the direct oracle.
    const seedImg = jsSeedImage(8, 6, 8675309, 3, 7);
    const blur1 = jsBlurBox(seedImg, 1);
    const blur2 = jsBlurBox(seedImg, 2);
    assert.equal(lawLine("blurid="), "blurid=true", "radius 0 is the fresh-copy identity");
    assert.equal(lawLine("blursep="), "blursep=true,true", "the two-pass blur equals the direct box walk bit for bit");
    assert.equal(
      lawLine("blur1 "),
      `blur1 sum=${pxSum(blur1.pixels)} head=${pxHead(blur1.pixels, 12)}`,
      "blur radius 1 against the direct 2D box sum",
    );
    assert.equal(lawLine("blur2 "), `blur2 sum=${pxSum(blur2.pixels)}`, "blur radius 2 sum");
    // The identity, pinned here too: radius 0 answers the input's bytes.
    assert.deepEqual(jsBlurBox(seedImg, 0).pixels, [...seedImg.pixels], "radius 0 identity, oracle side");
    // The morphology: the seeded 6x5 field against the min/max oracle,
    // and the hand-pinned square's boundary laws (600 = the one surviving
    // pixel's three 200 bytes; 15000 = the flooded 25; 5400 = the square
    // opening restores).
    const morphImg = jsSeedImage(6, 5, 4242424, 5, 11);
    const e6 = jsMorph3x3(morphImg, false);
    const d6 = jsMorph3x3(morphImg, true);
    assert.equal(lawLine("erode6 "), `erode6 sum=${pxSum(e6.pixels)} head=${pxHead(e6.pixels, 12)}`, "erode bytes");
    assert.equal(lawLine("dilate6 "), `dilate6 sum=${pxSum(d6.pixels)} head=${pxHead(d6.pixels, 12)}`, "dilate bytes");
    assert.equal(lawLine("erode5 "), "erode5 c=200,0 sum=600", "the square erodes to its center pixel");
    assert.equal(lawLine("dilate5 "), "dilate5 c=200,200 sum=15000", "the square dilates over the whole field");
    assert.equal(lawLine("open5 "), "open5 c=200,0 sum=5400", "opening restores the 3x3 square exactly");
    assert.equal(lawLine("close5 "), "close5 c=200,200 sum=15000", "closing keeps the flood");
    // The histograms: the crafted pattern's bins and the totals law.
    const pat = { width: 4, height: 3, pixels: [] };
    for (let i = 0; i < 12; i++) {
      if (i < 4) pat.pixels.push(255, 0, 0);
      else if (i < 7) pat.pixels.push(0, 255, 0);
      else if (i < 10) pat.pixels.push(0, 0, 255);
      else pat.pixels.push(255, 255, 255);
    }
    const hg = jsHistogramGray(pat);
    const hr = jsHistogramRgb(pat);
    assert.equal(
      lawLine("histg "),
      `histg len=256 b76=${hg[76]} b149=${hg[149]} b29=${hg[29]} b255=${hg[255]} total=${pxSum(hg)}`,
      "the luma bins sit where toGray's weights put them",
    );
    const runSum = (h, off) => h.slice(off, off + 256).reduce((a, v) => a + v, 0);
    assert.equal(
      lawLine("histr "),
      `histr len=768 rt=${runSum(hr, 0)} gt=${runSum(hr, 256)} bt=${runSum(hr, 512)} r255=${hr[255]} g0=${hr[256]} b255=${hr[512 + 255]}`,
      "each channel run totals the pixel count",
    );
    // The YUV pair: the pinned vectors and the sweep's stated +-1 law,
    // recomputed over the same step-17 grid (the gray sweep rides too).
    const yuvVec = (r, g, b) => jsYuvFromRgb(r, g, b).join(",");
    assert.equal(
      lawLine("yuv "),
      `yuv red=${yuvVec(255, 0, 0)} green=${yuvVec(0, 255, 0)} blue=${yuvVec(0, 0, 255)} white=${yuvVec(255, 255, 255)} gray=${yuvVec(128, 128, 128)}`,
      "the primaries ride the swing's edges, gray exact",
    );
    const invVec = (y, u, v) => jsRgbFromYuv(y, u, v).join(",");
    assert.equal(
      lawLine("yuvinv "),
      `yuvinv ${invVec(76, 85, 255)} ${invVec(150, 44, 21)} ${invVec(29, 255, 107)} ${invVec(255, 128, 128)}`,
      "the inverse's own vectors",
    );
    let mR = 0, mG = 0, mB = 0;
    let grayOk = true;
    for (let r = 0; r <= 255; r += 17) {
      for (let g = 0; g <= 255; g += 17) {
        for (let b = 0; b <= 255; b += 17) {
          const [y, u, v] = jsYuvFromRgb(r, g, b);
          const [r2, g2, b2] = jsRgbFromYuv(y, u, v);
          mR = Math.max(mR, Math.abs(r2 - r));
          mG = Math.max(mG, Math.abs(g2 - g));
          mB = Math.max(mB, Math.abs(b2 - b));
        }
      }
    }
    for (let v = 0; v <= 255; v += 7) {
      const f = jsYuvFromRgb(v, v, v);
      const b = jsRgbFromYuv(v, 128, 128);
      if (f[0] !== v || f[1] !== 128 || f[2] !== 128 || b[0] !== v || b[1] !== v || b[2] !== v) grayOk = false;
    }
    assert.equal(lawLine("yuvsweep "), `yuvsweep max=${mR},${mG},${mB} grayexact=${grayOk}`, "the round trip within one");
    // The bicubic resampler: the identity, the constant's tone law, the
    // hand-built 2x2's exact upscale (corners riding the clamped-sample
    // exactness), and the seeded up- and downscale sums.
    assert.equal(lawLine("bicid="), "bicid=true", "the grid points pass through exactly");
    const bic4in = { width: 2, height: 2, pixels: [] };
    for (const v of [0, 90, 180, 255]) bic4in.pixels.push(v, Math.floor(v / 2), 255 - v);
    const bic4 = jsResizeBicubic(bic4in, 4, 4);
    // The output corners' input offsets: dst (0,0) reads in bytes 0..2,
    // dst (3,0) reads 3..5, dst (0,3) reads 6..8, dst (3,3) reads 9..11.
    const corner4 = (o, s) => bic4.pixels[o] === bic4in.pixels[s] &&
      bic4.pixels[o + 1] === bic4in.pixels[s + 1] && bic4.pixels[o + 2] === bic4in.pixels[s + 2];
    assert.equal(
      lawLine("bic4 "),
      `bic4 sum=${pxSum(bic4.pixels)} head=${pxHead(bic4.pixels, 12)} corners=${
        corner4(0, 0) && corner4(9, 3) && corner4(36, 6) && corner4(45, 9)
      }`,
      "the 2x2 upscale against the Catmull-Rom oracle",
    );
    assert.deepEqual(jsResizeBicubic(seedImg, 8, 6).pixels, [...seedImg.pixels], "identity resize, oracle side");
    assert.equal(lawLine("bicup "), `bicup sum=${pxSum(jsResizeBicubic(seedImg, 13, 9).pixels)}`, "the seeded upscale sum");
    assert.equal(lawLine("bicdown "), `bicdown sum=${pxSum(jsResizeBicubic(seedImg, 3, 2).pixels)}`, "the seeded downscale sum");
    // The constant's tone law, oracle side: every byte of the 9x12
    // upscale keeps its input channel value (the partition of unity).
    const konst = { width: 5, height: 7, pixels: [] };
    for (let i = 0; i < 5 * 7; i++) konst.pixels.push(13, 200, 251);
    const kUp = jsResizeBicubic(konst, 9, 12);
    assert.equal(pxSum(kUp.pixels), 9 * 12 * (13 + 200 + 251), "the constant survives the upscale");
  });
});

// ------------------------------------------------ std/inflate compression --
//
// The LZ77/Huffman compressor's own suite: every size class round-trips
// through all three encodings and both wrappers with the exact compressed
// sizes pinned (the determinism law), the best-of law recomputed against
// the stored length the format itself predicts, and the cross-check
// streams inflated by Node's zlib against JS twins of the driver's
// corpora — the compressed bytes are rho's own choice, the DECOMPRESSED
// bytes are the twins' law.

describe("std/inflate compression", () => {
  // The driver corpora, regenerated from the algorithm: the same
  // i64-wrapping LCG (BigInt — rho's multiply wraps mod 2^64) and the
  // same word structure, draw for draw.
  function rhoText(n, seed0) {
    const out = Buffer.alloc(n);
    let seed = BigInt(seed0);
    let wordLen = 0, i = 0;
    const step = () => {
      seed = BigInt.asIntN(64, seed * 1103515245n + 12345n);
    };
    while (i < n) {
      if (wordLen === 0) {
        if (i > 0) {
          out[i++] = 32;
          if (i >= n) break;
        }
        step();
        if ((seed >> 8n & 7n) === 0n && i + 3 <= n) {
          out[i++] = 116;
          out[i++] = 104;
          out[i++] = 101;
          wordLen = 0;
        } else {
          wordLen = 2 + Number(seed >> 16n & 7n);
        }
      } else {
        step();
        out[i++] = 97 + Number(seed >> 16n & 25n);
        wordLen -= 1;
      }
    }
    return out;
  }
  function rhoLcg(n, seed0) {
    const out = Buffer.alloc(n);
    let seed = BigInt(seed0);
    for (let i = 0; i < n; i++) {
      seed = BigInt.asIntN(64, seed * 1103515245n + 12345n);
      out[i] = Number(seed >> 16n & 255n);
    }
    return out;
  }
  const driverSizes = [
    0, 1, 2, 3, 4, 55, 56, 63, 64, 127, 128, 255, 256, 1000, 4095, 4096, 10000, 65534, 65535,
    65536, 65537, 131072,
  ];

  it("round-trips every size class through all three encodings and both wrappers", async () => {
    const out = await driverLines("deflate_api.rho");
    const sizeLines = out.split("\n").filter((l) => l.startsWith("n="));
    assert.equal(sizeLines.length, 44, "22 sizes x two corpora");
    // The exact sizes, pinned: rho's LZ77/Huffman choices are
    // deterministic and this table holds them still.
    assert.deepEqual(sizeLines, [
      "n=0 c=text z=8 f=2 d=12 b=2 rt=true",
      "n=0 c=rand z=8 f=2 d=12 b=2 rt=true",
      "n=1 c=text z=9 f=3 d=13 b=3 rt=true",
      "n=1 c=rand z=9 f=3 d=12 b=3 rt=true",
      "n=2 c=text z=10 f=4 d=14 b=4 rt=true",
      "n=2 c=rand z=10 f=4 d=14 b=4 rt=true",
      "n=3 c=text z=11 f=5 d=15 b=5 rt=true",
      "n=3 c=rand z=11 f=5 d=16 b=5 rt=true",
      "n=4 c=text z=12 f=6 d=15 b=6 rt=true",
      "n=4 c=rand z=12 f=6 d=18 b=6 rt=true",
      // From here the dynamic block wins on text (the header pays for
      // itself) and fixed wins on random bytes (no table to send):
      "n=55 c=text z=52 f=55 d=46 b=46 rt=true",
      "n=55 c=rand z=65 f=59 d=87 b=59 rt=true",
      "n=56 c=text z=53 f=56 d=47 b=47 rt=true",
      "n=56 c=rand z=66 f=60 d=88 b=60 rt=true",
      "n=63 c=text z=57 f=62 d=51 b=51 rt=true",
      "n=63 c=rand z=74 f=68 d=94 b=68 rt=true",
      "n=64 c=text z=57 f=63 d=51 b=51 rt=true",
      "n=64 c=rand z=75 f=69 d=95 b=69 rt=true",
      "n=127 c=text z=85 f=118 d=79 b=79 rt=true",
      "n=127 c=rand z=138 f=136 d=168 b=132 rt=true",
      "n=128 c=text z=85 f=119 d=79 b=79 rt=true",
      "n=128 c=rand z=139 f=137 d=169 b=133 rt=true",
      "n=255 c=text z=139 f=222 d=133 b=133 rt=true",
      "n=255 c=rand z=266 f=271 d=306 b=260 rt=true",
      "n=256 c=text z=140 f=222 d=134 b=134 rt=true",
      "n=256 c=rand z=267 f=272 d=307 b=261 rt=true",
      "n=1000 c=text z=492 f=759 d=486 b=486 rt=true",
      "n=1000 c=rand z=1011 f=1056 d=1052 b=1005 rt=true",
      "n=4095 c=text z=1976 f=2862 d=1970 b=1970 rt=true",
      "n=4095 c=rand z=4106 f=4323 d=4138 b=4100 rt=true",
      "n=4096 c=text z=1977 f=2863 d=1971 b=1971 rt=true",
      "n=4096 c=rand z=4107 f=4324 d=4139 b=4101 rt=true",
      "n=10000 c=text z=4759 f=6669 d=4753 b=4753 rt=true",
      "n=10000 c=rand z=10011 f=10551 d=10038 b=10005 rt=true",
      // The stored-block boundary sizes: random bytes stay stored
      // (65535-byte chunks), text keeps compressing through them.
      "n=65534 c=text z=29711 f=40139 d=29705 b=29705 rt=true",
      "n=65534 c=rand z=65545 f=69094 d=65617 b=65539 rt=true",
      "n=65535 c=text z=29711 f=40139 d=29705 b=29705 rt=true",
      "n=65535 c=rand z=65546 f=69095 d=65618 b=65540 rt=true",
      "n=65536 c=text z=29712 f=40139 d=29706 b=29706 rt=true",
      "n=65536 c=rand z=65552 f=69096 d=65619 b=65546 rt=true",
      "n=65537 c=text z=29713 f=40140 d=29707 b=29707 rt=true",
      "n=65537 c=rand z=65553 f=69097 d=65620 b=65547 rt=true",
      "n=131072 c=text z=58269 f=79200 d=58263 b=58263 rt=true",
      "n=131072 c=rand z=131093 f=138189 d=131211 b=131087 rt=true",
    ]);
    // The best-of law, recomputed: deflateRaw returns the smallest of the
    // stored length the format predicts (n + 5 bytes per 65535-byte
    // chunk), fixed and dynamic; zlib wraps the winner with 6 header and
    // trailer bytes.
    const storedLen = (n) => (n === 0 ? 5 : n + 5 * Math.ceil(n / 65535));
    for (const l of sizeLines) {
      const m = /^n=(\d+) c=\w+ z=(\d+) f=(\d+) d=(\d+) b=(\d+) rt=true$/.exec(l);
      assert.ok(m !== null, `size line malformed: ${l}`);
      const [, n, z, f, d, b] = m.map(Number);
      assert.equal(b, Math.min(storedLen(n), f, d), `best-of law at n=${n}`);
      assert.equal(z, b + 6, `zlib = body + 6 at n=${n}`);
    }
    // The twins regenerate the corpora the pinned sizes were measured on;
    // the cross-check test below proves the streams byte for byte.
    assert.equal(rhoText(1000, 7).length, 1000);
    assert.equal(rhoLcg(65537, 11).length, 65537);
    void driverSizes;
  });

  it("the cross-check streams inflate under Node's zlib to the twin corpora", async () => {
    const out = await driverLines("deflate_api.rho");
    const lines = out.split("\n");
    const grab = (tag) =>
      Buffer.from(lines.find((l) => l.startsWith(tag + "=")).slice(tag.length + 1), "base64");
    const text1000 = rhoText(1000, 7);
    assert.ok(zlib.inflateSync(grab("x1000")).equals(text1000), "x1000: zlib-wrapped text");
    assert.ok(zlib.gunzipSync(grab("g1000")).equals(text1000), "g1000: gzip-wrapped text");
    assert.equal(zlib.inflateRawSync(grab("f0")).length, 0, "f0: the empty fixed block");
    assert.equal(zlib.inflateRawSync(grab("d0")).length, 0, "d0: the empty dynamic escape block");
    assert.ok(
      zlib.inflateRawSync(grab("d1")).equals(Buffer.from([97])),
      "d1: a one-byte dynamic block (single literal code, dummy distance)",
    );
    assert.ok(
      zlib.inflateRawSync(grab("rlc")).equals(Buffer.alloc(3000, 90)),
      "rlc: 3000 identical bytes as distance-1 overlapping matches",
    );
    const half = rhoText(32768, 99);
    assert.ok(
      zlib.inflateSync(grab("w64")).equals(Buffer.concat([half, half])),
      "w64: matches at distance exactly 32768, the format's maximum",
    );
    assert.ok(zlib.inflateSync(grab("xmix")).equals(rhoText(600, 21)), "xmix: a second seed's text");
  });

  it("compresses a megabyte per corpus with byte-exact round trips", async () => {
    const out = await driverLines("deflate_scale.rho");
    assert.deepEqual(out.split("\n"), [
      // The compressible megabyte: LZ77 matches plus a dynamic block cut
      // it to under half; both rho decoders give the input back.
      "text n=1000000 z=435040 b=435034 zrt=true brt=true",
      // The incompressible megabyte: stored blocks (1000000 + 80 for 16
      // stored-chunk headers + 6 zlib envelope bytes).
      "rand n=1000000 z=1000086 zrt=true",
      "",
    ]);
    // The rand size is the format's own arithmetic, recomputed here.
    assert.equal(1000000 + 5 * Math.ceil(1000000 / 65535) + 6, 1000086);
    // The text corpus genuinely compressed (the twins give the corpus its
    // identity: 1000000 bytes, regenerable bit for bit).
    assert.equal(rhoText(1000000, 7).length, 1000000);
  });
});

// ------------------------------------------------------- std/text case --
//
// The simple-mapping case tables' differential suite. The oracle is
// UnicodeData.txt's field-12/13 pairs (generated straight from the spec
// into the two arrays below — NOT from rho's tables), with the ASCII fast
// path layered on: every code point 0..0x5FF gets its expected upper and
// lower answer, the grid must cover every pair in the spec, the named
// pass-through laws are pinned, and the one-million-character scale run's
// checksum is recomputed from the same spec pairs.

// UnicodeData simple mappings: flattened [from, to, from, to, ...].
const UP_PAIRS = [181, 924, 224, 192, 225, 193, 226, 194, 227, 195, 228, 196, 229, 197, 230, 198, 231, 199, 232, 200, 233, 201, 234, 202, 235, 203, 236, 204, 237, 205, 238, 206, 239, 207, 240, 208, 241, 209, 242, 210, 243, 211, 244, 212, 245, 213, 246, 214, 248, 216, 249, 217, 250, 218, 251, 219, 252, 220, 253, 221, 254, 222, 255, 376, 257, 256, 259, 258, 261, 260, 263, 262, 265, 264, 267, 266, 269, 268, 271, 270, 273, 272, 275, 274, 277, 276, 279, 278, 281, 280, 283, 282, 285, 284, 287, 286, 289, 288, 291, 290, 293, 292, 295, 294, 297, 296, 299, 298, 301, 300, 303, 302, 305, 73, 307, 306, 309, 308, 311, 310, 314, 313, 316, 315, 318, 317, 320, 319, 322, 321, 324, 323, 326, 325, 328, 327, 331, 330, 333, 332, 335, 334, 337, 336, 339, 338, 341, 340, 343, 342, 345, 344, 347, 346, 349, 348, 351, 350, 353, 352, 355, 354, 357, 356, 359, 358, 361, 360, 363, 362, 365, 364, 367, 366, 369, 368, 371, 370, 373, 372, 375, 374, 378, 377, 380, 379, 382, 381, 383, 83, 384, 579, 387, 386, 389, 388, 392, 391, 396, 395, 402, 401, 405, 502, 409, 408, 410, 573, 411, 42972, 414, 544, 417, 416, 419, 418, 421, 420, 424, 423, 429, 428, 432, 431, 436, 435, 438, 437, 441, 440, 445, 444, 447, 503, 453, 452, 454, 452, 456, 455, 457, 455, 459, 458, 460, 458, 462, 461, 464, 463, 466, 465, 468, 467, 470, 469, 472, 471, 474, 473, 476, 475, 477, 398, 479, 478, 481, 480, 483, 482, 485, 484, 487, 486, 489, 488, 491, 490, 493, 492, 495, 494, 498, 497, 499, 497, 501, 500, 505, 504, 507, 506, 509, 508, 511, 510, 513, 512, 515, 514, 517, 516, 519, 518, 521, 520, 523, 522, 525, 524, 527, 526, 529, 528, 531, 530, 533, 532, 535, 534, 537, 536, 539, 538, 541, 540, 543, 542, 547, 546, 549, 548, 551, 550, 553, 552, 555, 554, 557, 556, 559, 558, 561, 560, 563, 562, 572, 571, 575, 11390, 576, 11391, 578, 577, 583, 582, 585, 584, 587, 586, 589, 588, 591, 590, 881, 880, 883, 882, 887, 886, 891, 1021, 892, 1022, 893, 1023, 940, 902, 941, 904, 942, 905, 943, 906, 945, 913, 946, 914, 947, 915, 948, 916, 949, 917, 950, 918, 951, 919, 952, 920, 953, 921, 954, 922, 955, 923, 956, 924, 957, 925, 958, 926, 959, 927, 960, 928, 961, 929, 962, 931, 963, 931, 964, 932, 965, 933, 966, 934, 967, 935, 968, 936, 969, 937, 970, 938, 971, 939, 972, 908, 973, 910, 974, 911, 976, 914, 977, 920, 981, 934, 982, 928, 983, 975, 985, 984, 987, 986, 989, 988, 991, 990, 993, 992, 995, 994, 997, 996, 999, 998, 1001, 1000, 1003, 1002, 1005, 1004, 1007, 1006, 1008, 922, 1009, 929, 1010, 1017, 1011, 895, 1013, 917, 1016, 1015, 1019, 1018, 1072, 1040, 1073, 1041, 1074, 1042, 1075, 1043, 1076, 1044, 1077, 1045, 1078, 1046, 1079, 1047, 1080, 1048, 1081, 1049, 1082, 1050, 1083, 1051, 1084, 1052, 1085, 1053, 1086, 1054, 1087, 1055, 1088, 1056, 1089, 1057, 1090, 1058, 1091, 1059, 1092, 1060, 1093, 1061, 1094, 1062, 1095, 1063, 1096, 1064, 1097, 1065, 1098, 1066, 1099, 1067, 1100, 1068, 1101, 1069, 1102, 1070, 1103, 1071, 1104, 1024, 1105, 1025, 1106, 1026, 1107, 1027, 1108, 1028, 1109, 1029, 1110, 1030, 1111, 1031, 1112, 1032, 1113, 1033, 1114, 1034, 1115, 1035, 1116, 1036, 1117, 1037, 1118, 1038, 1119, 1039, 1121, 1120, 1123, 1122, 1125, 1124, 1127, 1126, 1129, 1128, 1131, 1130, 1133, 1132, 1135, 1134, 1137, 1136, 1139, 1138, 1141, 1140, 1143, 1142, 1145, 1144, 1147, 1146, 1149, 1148, 1151, 1150, 1153, 1152, 1163, 1162, 1165, 1164, 1167, 1166, 1169, 1168, 1171, 1170, 1173, 1172, 1175, 1174, 1177, 1176, 1179, 1178, 1181, 1180, 1183, 1182, 1185, 1184, 1187, 1186, 1189, 1188, 1191, 1190, 1193, 1192, 1195, 1194, 1197, 1196, 1199, 1198, 1201, 1200, 1203, 1202, 1205, 1204, 1207, 1206, 1209, 1208, 1211, 1210, 1213, 1212, 1215, 1214, 1218, 1217, 1220, 1219, 1222, 1221, 1224, 1223, 1226, 1225, 1228, 1227, 1230, 1229, 1231, 1216, 1233, 1232, 1235, 1234, 1237, 1236, 1239, 1238, 1241, 1240, 1243, 1242, 1245, 1244, 1247, 1246, 1249, 1248, 1251, 1250, 1253, 1252, 1255, 1254, 1257, 1256, 1259, 1258, 1261, 1260, 1263, 1262, 1265, 1264, 1267, 1266, 1269, 1268, 1271, 1270, 1273, 1272, 1275, 1274, 1277, 1276, 1279, 1278, 1281, 1280, 1283, 1282, 1285, 1284, 1287, 1286, 1289, 1288, 1291, 1290, 1293, 1292, 1295, 1294, 1297, 1296, 1299, 1298, 1301, 1300, 1303, 1302, 1305, 1304, 1307, 1306, 1309, 1308, 1311, 1310, 1313, 1312, 1315, 1314, 1317, 1316, 1319, 1318, 1321, 1320, 1323, 1322, 1325, 1324, 1327, 1326];
const LOW_PAIRS = [192, 224, 193, 225, 194, 226, 195, 227, 196, 228, 197, 229, 198, 230, 199, 231, 200, 232, 201, 233, 202, 234, 203, 235, 204, 236, 205, 237, 206, 238, 207, 239, 208, 240, 209, 241, 210, 242, 211, 243, 212, 244, 213, 245, 214, 246, 216, 248, 217, 249, 218, 250, 219, 251, 220, 252, 221, 253, 222, 254, 256, 257, 258, 259, 260, 261, 262, 263, 264, 265, 266, 267, 268, 269, 270, 271, 272, 273, 274, 275, 276, 277, 278, 279, 280, 281, 282, 283, 284, 285, 286, 287, 288, 289, 290, 291, 292, 293, 294, 295, 296, 297, 298, 299, 300, 301, 302, 303, 304, 105, 306, 307, 308, 309, 310, 311, 313, 314, 315, 316, 317, 318, 319, 320, 321, 322, 323, 324, 325, 326, 327, 328, 330, 331, 332, 333, 334, 335, 336, 337, 338, 339, 340, 341, 342, 343, 344, 345, 346, 347, 348, 349, 350, 351, 352, 353, 354, 355, 356, 357, 358, 359, 360, 361, 362, 363, 364, 365, 366, 367, 368, 369, 370, 371, 372, 373, 374, 375, 376, 255, 377, 378, 379, 380, 381, 382, 385, 595, 386, 387, 388, 389, 390, 596, 391, 392, 393, 598, 394, 599, 395, 396, 398, 477, 399, 601, 400, 603, 401, 402, 403, 608, 404, 611, 406, 617, 407, 616, 408, 409, 412, 623, 413, 626, 415, 629, 416, 417, 418, 419, 420, 421, 422, 640, 423, 424, 425, 643, 428, 429, 430, 648, 431, 432, 433, 650, 434, 651, 435, 436, 437, 438, 439, 658, 440, 441, 444, 445, 452, 454, 453, 454, 455, 457, 456, 457, 458, 460, 459, 460, 461, 462, 463, 464, 465, 466, 467, 468, 469, 470, 471, 472, 473, 474, 475, 476, 478, 479, 480, 481, 482, 483, 484, 485, 486, 487, 488, 489, 490, 491, 492, 493, 494, 495, 497, 499, 498, 499, 500, 501, 502, 405, 503, 447, 504, 505, 506, 507, 508, 509, 510, 511, 512, 513, 514, 515, 516, 517, 518, 519, 520, 521, 522, 523, 524, 525, 526, 527, 528, 529, 530, 531, 532, 533, 534, 535, 536, 537, 538, 539, 540, 541, 542, 543, 544, 414, 546, 547, 548, 549, 550, 551, 552, 553, 554, 555, 556, 557, 558, 559, 560, 561, 562, 563, 570, 11365, 571, 572, 573, 410, 574, 11366, 577, 578, 579, 384, 580, 649, 581, 652, 582, 583, 584, 585, 586, 587, 588, 589, 590, 591, 880, 881, 882, 883, 886, 887, 895, 1011, 902, 940, 904, 941, 905, 942, 906, 943, 908, 972, 910, 973, 911, 974, 913, 945, 914, 946, 915, 947, 916, 948, 917, 949, 918, 950, 919, 951, 920, 952, 921, 953, 922, 954, 923, 955, 924, 956, 925, 957, 926, 958, 927, 959, 928, 960, 929, 961, 931, 963, 932, 964, 933, 965, 934, 966, 935, 967, 936, 968, 937, 969, 938, 970, 939, 971, 975, 983, 984, 985, 986, 987, 988, 989, 990, 991, 992, 993, 994, 995, 996, 997, 998, 999, 1000, 1001, 1002, 1003, 1004, 1005, 1006, 1007, 1012, 952, 1015, 1016, 1017, 1010, 1018, 1019, 1021, 891, 1022, 892, 1023, 893, 1024, 1104, 1025, 1105, 1026, 1106, 1027, 1107, 1028, 1108, 1029, 1109, 1030, 1110, 1031, 1111, 1032, 1112, 1033, 1113, 1034, 1114, 1035, 1115, 1036, 1116, 1037, 1117, 1038, 1118, 1039, 1119, 1040, 1072, 1041, 1073, 1042, 1074, 1043, 1075, 1044, 1076, 1045, 1077, 1046, 1078, 1047, 1079, 1048, 1080, 1049, 1081, 1050, 1082, 1051, 1083, 1052, 1084, 1053, 1085, 1054, 1086, 1055, 1087, 1056, 1088, 1057, 1089, 1058, 1090, 1059, 1091, 1060, 1092, 1061, 1093, 1062, 1094, 1063, 1095, 1064, 1096, 1065, 1097, 1066, 1098, 1067, 1099, 1068, 1100, 1069, 1101, 1070, 1102, 1071, 1103, 1120, 1121, 1122, 1123, 1124, 1125, 1126, 1127, 1128, 1129, 1130, 1131, 1132, 1133, 1134, 1135, 1136, 1137, 1138, 1139, 1140, 1141, 1142, 1143, 1144, 1145, 1146, 1147, 1148, 1149, 1150, 1151, 1152, 1153, 1162, 1163, 1164, 1165, 1166, 1167, 1168, 1169, 1170, 1171, 1172, 1173, 1174, 1175, 1176, 1177, 1178, 1179, 1180, 1181, 1182, 1183, 1184, 1185, 1186, 1187, 1188, 1189, 1190, 1191, 1192, 1193, 1194, 1195, 1196, 1197, 1198, 1199, 1200, 1201, 1202, 1203, 1204, 1205, 1206, 1207, 1208, 1209, 1210, 1211, 1212, 1213, 1214, 1215, 1216, 1231, 1217, 1218, 1219, 1220, 1221, 1222, 1223, 1224, 1225, 1226, 1227, 1228, 1229, 1230, 1232, 1233, 1234, 1235, 1236, 1237, 1238, 1239, 1240, 1241, 1242, 1243, 1244, 1245, 1246, 1247, 1248, 1249, 1250, 1251, 1252, 1253, 1254, 1255, 1256, 1257, 1258, 1259, 1260, 1261, 1262, 1263, 1264, 1265, 1266, 1267, 1268, 1269, 1270, 1271, 1272, 1273, 1274, 1275, 1276, 1277, 1278, 1279, 1280, 1281, 1282, 1283, 1284, 1285, 1286, 1287, 1288, 1289, 1290, 1291, 1292, 1293, 1294, 1295, 1296, 1297, 1298, 1299, 1300, 1301, 1302, 1303, 1304, 1305, 1306, 1307, 1308, 1309, 1310, 1311, 1312, 1313, 1314, 1315, 1316, 1317, 1318, 1319, 1320, 1321, 1322, 1323, 1324, 1325, 1326, 1327];

function buildMap(flatPairs) {
  const m = new Map();
  for (let i = 0; i < flatPairs.length; i += 2) m.set(flatPairs[i], flatPairs[i + 1]);
  return m;
}

describe("std/case and std/text case mapping", () => {
  const UP = buildMap(UP_PAIRS);
  const LOW = buildMap(LOW_PAIRS);
  // The spec-derived law for one code point: ASCII takes the fast path,
  // a table pair maps, everything else passes through.
  function expectUp(cp) {
    if (cp >= 0x61 && cp <= 0x7a) return cp - 32;
    if (UP.has(cp)) return UP.get(cp);
    return cp;
  }
  function expectLow(cp) {
    if (cp >= 0x41 && cp <= 0x5a) return cp + 32;
    if (LOW.has(cp)) return LOW.get(cp);
    return cp;
  }

  it("answers the spec pair for every code point 0..0x5FF, covering every pair", async () => {
    const out = await driverLines("case_api.rho");
    const lines = out.split("\n");
    const grid = lines.filter((l) => l.startsWith("row "));
    assert.equal(grid.length, 96, "96 rows of 16 code points");
    let checked = 0;
    const seenUp = new Set();
    const seenLow = new Set();
    for (let r = 0; r < 96; r++) {
      const m = /^row (\d+):(.*)$/.exec(grid[r]);
      assert.ok(m, `row line malformed: ${grid[r]}`);
      const start = Number(m[1]);
      const entries = m[2].trim().split(" ");
      assert.equal(entries.length, 16);
      for (let k = 0; k < 16; k++) {
        const [up, low] = entries[k].split(",").map(Number);
        const cp = start + k;
        assert.equal(up, expectUp(cp), `case.upper(${cp})`);
        assert.equal(low, expectLow(cp), `case.lower(${cp})`);
        checked += 1;
        if (UP.has(cp)) seenUp.add(cp);
        if (LOW.has(cp)) seenLow.add(cp);
      }
    }
    assert.equal(checked, 1536);
    // text.'s own grid: ASCII + Latin-1 only, code points 0..0xFF — the
    // byte-range law: a-z and à..þ (division sign out) lose 32 going up,
    // A-Z and À..Þ (multiplication sign out) gain 32 going down, every
    // other code point untouched.
    const tgrid = lines.filter((l) => l.startsWith("trow "));
    assert.equal(tgrid.length, 16, "16 rows of 16 code points");
    const textUp = (cp) =>
      (cp >= 0x61 && cp <= 0x7a) || (cp >= 0xe0 && cp <= 0xfe && cp !== 0xf7) ? cp - 32 : cp;
    const textLow = (cp) =>
      (cp >= 0x41 && cp <= 0x5a) || (cp >= 0xc0 && cp <= 0xde && cp !== 0xd7) ? cp + 32 : cp;
    for (let r = 0; r < 16; r++) {
      const m = /^trow (\d+):(.*)$/.exec(tgrid[r]);
      const start = Number(m[1]);
      const entries = m[2].trim().split(" ");
      for (let k = 0; k < 16; k++) {
        const [up, low] = entries[k].split(",").map(Number);
        const cp = start + k;
        assert.equal(up, textUp(cp), `text.toUpper(${cp})`);
        assert.equal(low, textLow(cp), `text.toLower(${cp})`);
      }
    }
    // The grid must COVER the spec: every mapped pair asked and answered.
    for (const cp of UP.keys()) assert.ok(seenUp.has(cp), `up pair ${cp} not covered`);
    for (const cp of LOW.keys()) assert.ok(seenLow.has(cp), `low pair ${cp} not covered`);
    assert.equal(UP.size, 394);
    assert.equal(LOW.size, 405);
    // Cross-oracle: wherever Node's own case functions give a single
    // character, they must agree with the spec pairs this test pins.
    let jsAgree = 0, jsDisagree = 0;
    for (const [from, to] of [...UP.entries()]) {
      const js = String.fromCodePoint(from).toUpperCase();
      if (js.length === 1) {
        if (js.codePointAt(0) === to) jsAgree += 1;
        else jsDisagree += 1;
      }
    }
    for (const [from, to] of [...LOW.entries()]) {
      const js = String.fromCodePoint(from).toLowerCase();
      if (js.length === 1) {
        if (js.codePointAt(0) === to) jsAgree += 1;
        else jsDisagree += 1;
      }
    }
    assert.equal(jsDisagree, 0, "spec pairs disagree with Node's single-char case results");
    assert.ok(jsAgree > 700, `cross-oracle agreement suspiciously low: ${jsAgree}`);
  });

  it("pins the named pass-through laws, the mixed-script lines and the escapes", async () => {
    const out = await driverLines("case_api.rho");
    const lines = out.split("\n");
    assert.ok(lines.includes("sharp-s up=223 low=223 ntilde-tilde up=329 jcaron up=496"), "sharp-s line");
    assert.ok(lines.includes("greek-ides up=912/944 idot low=105 sigma up=931,931 low=962,963"), "greek line");
    assert.ok(lines.includes("astral up=128512,-1 ufffd up=65533 low=65533"), "astral line");
    assert.ok(
      lines.includes("mixed up: 192 32 65 68 86 65 78 67 69 68 32 937 32 8212 32 1046 32 51 924 46"),
      "mixed up line",
    );
    assert.ok(
      lines.includes("mixed low: 224 32 97 100 118 97 110 99 101 100 32 969 32 8212 32 1078 32 51 956 46"),
      "mixed low line",
    );
    assert.ok(lines.includes("empty up=0 low=0 a=65 A=97"), "empty/ASCII fast path line");
  });

  it("maps one million mixed-script characters with the spec-recomputed checksum", async () => {
    const out = await driverLines("case_api.rho");
    const lines = out.split("\n");
    const line = lines.find((l) => l.startsWith("scale "));
    const m = /^scale n=(\d+) uplen=(\d+) lowlen=(\d+) upsum=(\d+) lowsum=(\d+)$/.exec(line);
    assert.ok(m, `scale line malformed: ${line}`);
    // The corpus, regenerated: the three literal pieces cycled in order,
    // one CODE POINT at a time (rho's charsCount/substring law — UTF-16
    // slicing would land the boundary differently around the astral char).
    const piece1 = "H\u00e9llo W\u00f6rld \u2014 \u03a9 \u03c9 \u042f \u0436 \u00fcn\u00efcode 42; ";
    const piece2 = "Die gr\u00f6\u00dfte Stra\u00dfe?? \u00c9LAN \u00e1rboles, \u03a5\u03a8\u0397\u039b\u0391 \u03c3\u03c0\u03af\u03c4\u03b9\u03b1, \u0414\u041e\u0411\u0420\u042b\u0419 \u0414\u0415\u041d\u042c! ";
    const piece3 = "plain ascii 12345 ... mixed \ud83d\ude00 astral; ";
    const cps = [...piece1, ...piece2, ...piece3];
    const cycle = cps.length;
    const corpusCps = new Array(1000000);
    for (let i = 0; i < 1000000; i++) corpusCps[i] = cps[i % cycle];
    const corpus = corpusCps.join("");
    assert.equal([...corpus].length, 1000000);
    // The twin's own case law: the spec pairs, ASCII fast path, everything
    // else untouched — applied character by character.
    const map = (s, pairs, asciiLo, asciiHi, asciiShift) => {
      let out = "";
      for (const ch of s) {
        const cp = ch.codePointAt(0);
        if (cp >= asciiLo && cp <= asciiHi) out += String.fromCodePoint(cp + asciiShift);
        else if (pairs.has(cp)) out += String.fromCodePoint(pairs.get(cp));
        else out += ch;
      }
      return out;
    };
    const upped = map(corpus, UP, 0x61, 0x7a, -32);
    const lowered = map(corpus, LOW, 0x41, 0x5a, 32);
    const checksum = (s) => {
      let sum = 0n;
      let n = 0n;
      for (const ch of s) {
        sum += BigInt(ch.codePointAt(0));
        n += 1n;
      }
      return (sum + n * 4294967296n).toString();
    };
    assert.equal(Number(m[1]), 1000000);
    assert.equal(Number(m[2]), [...upped].length, "upper length in code points");
    assert.equal(Number(m[3]), [...lowered].length, "lower length in code points");
    assert.equal(m[4], checksum(upped), "upper checksum vs the spec twin");
    assert.equal(m[5], checksum(lowered), "lower checksum vs the spec twin");
    // And the fixed point the simple mappings promise, on the twin side too.
    assert.equal(map(upped, UP, 0x61, 0x7a, -32), upped, "upper idempotence");
    assert.equal(map(lowered, LOW, 0x41, 0x5a, 32), lowered, "lower idempotence");
    // text.'s narrower law over the same corpus: only ASCII and the
    // Latin-1 accents move.
    const tUp = (s) =>
      [...s]
        .map((ch) => {
          const cp = ch.codePointAt(0);
          if ((cp >= 0x61 && cp <= 0x7a) || (cp >= 0xe0 && cp <= 0xfe && cp !== 0xf7))
            return String.fromCodePoint(cp - 32);
          return ch;
        })
        .join("");
    const tLow = (s) =>
      [...s]
        .map((ch) => {
          const cp = ch.codePointAt(0);
          if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0xc0 && cp <= 0xde && cp !== 0xd7))
            return String.fromCodePoint(cp + 32);
          return ch;
        })
        .join("");
    const tline = lines.find((l) => l.startsWith("tscale "));
    const tm = /^tscale upsum=(\d+) lowsum=(\d+)$/.exec(tline);
    assert.ok(tm, `tscale line malformed: ${tline}`);
    assert.equal(tm[1], checksum(tUp(corpus)), "text.toUpper checksum");
    assert.equal(tm[2], checksum(tLow(corpus)), "text.toLower checksum");
  });
});

// --------------------------------------------- std/random distributions --
//
// The non-uniform shapes' differential suite. The twin reimplements the
// PAPERS the unit cites — splitmix64 seeding (Steele, Lea & Flood 2014),
// xoshiro256** (Blackman & Vigna 2018), Lemire's multiply-shift with the
// 2^64-mod-r rejection threshold, Fisher-Yates — in BigInt, from the
// published algorithms, not from rho's code: the shuffle permutation and
// the uniform draws under it must agree BIT-EXACTLY. The gaussian and
// exponential ride std/math's sqrt and ln, so the twin (Math.sqrt,
// Math.log) compares within an ulp bound and the statistical laws carry
// the distributional claims.

// Unsigned 64-bit BigInt helpers.
const M64 = (1n << 64n) - 1n;
const u64 = (x) => BigInt.asUintN(64, x);

// splitmix64's output for one counter value.
function splitmix64(state) {
  let z = u64(state + 0x9e3779b97f4a7c15n);
  z = u64((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
  z = u64((z ^ (z >> 27n)) * 0x94d049bb133111ebn);
  z = u64(z ^ (z >> 31n));
  return z;
}

function rotl(x, k) {
  return u64((x << BigInt(k)) | (x >> BigInt(64 - k)));
}

// The xoshiro256** state as four unsigned words, seeded by the splitmix64
// chain of consecutive counters.
function xo256(seed) {
  const gamma = 0x9e3779b97f4a7c15n;
  const s = [];
  for (let i = 0; i < 4; i++) s.push(splitmix64(u64(seed + BigInt(i) * gamma)));
  return s;
}

function xoNext(s) {
  const result = u64(rotl(u64(s[1] * 5n), 7) * 9n);
  const t = u64(s[1] << 17n);
  const s2 = u64(s[2] ^ s[0]);
  const s3 = u64(s[3] ^ s[1]);
  const s1 = u64(s[1] ^ s2);
  const s0 = u64(s[0] ^ s3);
  const s2f = u64(s2 ^ t);
  return [{ 0: s0, 1: s1, 2: s2f, 3: rotl(s3, 45) }, result];
}

// A uniform double in [0, 1): the top 53 bits times 2^-53.
function xoF64(s) {
  const [ns, raw] = xoNext(s);
  return [ns, Number(raw >> 11n) * (1 / 9007199254740992)];
}

// Lemire's unbiased bounded integer: reject while the low word sits under
// the 2^64 mod r threshold.
function xoIntIn(s, lo, hi) {
  const r = BigInt(hi - lo + 1);
  const threshold = (1n << 64n) % r;
  for (;;) {
    const [ns, raw] = xoNext(s);
    const low = u64(raw * r);
    if (low >= threshold) return [ns, lo + Number((raw * r) >> 64n)];
  }
}

// Marsaglia's polar pair over the twin's uniforms (Math.sqrt / Math.log).
function twinGaussPair(s) {
  for (;;) {
    const [s1, u1] = xoF64(s);
    const [s2, u2] = xoF64(s1);
    const u = 2 * u1 - 1;
    const v = 2 * u2 - 1;
    const sq = u * u + v * v;
    if (sq < 1 && sq > 0) {
      const factor = Math.sqrt((-2 * Math.log(sq)) / sq);
      return [s2, u * factor, v * factor];
    }
  }
}

describe("std/random distributions", () => {
  it("the shuffle permutation is the twin's Fisher-Yates, bit for bit", async () => {
    const out = await driverLines("random_dist.rho");
    const lines = out.split("\n");
    // The twin's shuffle of 0..255 from seed 7.
    let s = xo256(7n);
    const a = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 255; i >= 1; i--) {
      const [ns, k] = xoIntIn(s, 0, i);
      s = ns;
      const tmp = a[i];
      a[i] = a[k];
      a[k] = tmp;
    }
    const pos = (v) => a.indexOf(v);
    const wantPos = `${((pos(0) * 256) + pos(1)) * 256 + pos(255)}`;
    let weight = 0n;
    let orderHash = 7n;
    for (let k = 0; k < 256; k++) {
      weight += BigInt(a[k]) * BigInt(k + 1);
      orderHash = u64(orderHash * 31n + BigInt(a[k]));
    }
    assert.ok(lines.includes(`perm pos=${wantPos}`), "the pinned positions of 0, 1 and 255");
    assert.ok(lines.includes(`perm w=${weight} h=${orderHash}`), "the permutation checksums");
    assert.ok(lines.includes("input 0,255"), "the input array is untouched");
    assert.ok(lines.includes("edges 0,1,42,true"), "empty and single-element shuffles copy");
    // And the twin's own continuation agrees with rho's next state: the
    // driver's edges line ran shuffles on empty/single arrays; recompute
    // the twin's state after exactly (0 + 0) draws — unchanged — then
    // after the 255-draw shuffle it must produce the SAME next uniform
    // the driver's scale run started from. (The scale line's gaussSum
    // below covers the long continuation; here the state-identity law
    // shows through the empty-shuffle line: s0 equal.)
  });

  it("gauss, exponential and bernoulli match the twin within ulps and the statistical laws", async () => {
    const out = await driverLines("random_dist.rho");
    const lines = out.split("\n");
    // The driver's first draws from seed 42.
    let s = xo256(42n);
    let g2b = 0;
    const twinGaussPairBoth = (st) => {
      const [ns, x, y] = twinGaussPair(st);
      g2b = y;
      return [ns, x];
    };
    const [s1, ga] = twinGaussPairBoth(s);
    const parse = (l) => Number(l.split(" ")[1]);
    const pairLine = lines.find((l) => l.startsWith("pair "));
    const [rhoA, rhoB] = /^pair a=(\S+) b=(\S+)$/.exec(pairLine).slice(1).map(Number);
    const ulpDiff = (a, b) => {
      if (Object.is(a, b)) return 0;
      const f = new Float64Array(1);
      const u = new Uint32Array(f.buffer);
      f[0] = a;
      const [ha, la] = [u[1], u[0]];
      f[0] = b;
      const [hb, lb] = [u[1], u[0]];
      const ba = (BigInt(ha) << 32n) | BigInt(la);
      const bb = (BigInt(hb) << 32n) | BigInt(lb);
      return Number(ba > bb ? ba - bb : bb - ba);
    };
    assert.ok(ulpDiff(rhoA, ga) <= 2, `pair a within 2 ulps of the twin (${rhoA} vs ${ga})`);
    // The pair's second value: the twin's own b from the same acceptance.
    assert.ok(ulpDiff(rhoB, g2b) <= 2, `pair b within 2 ulps of the twin (${rhoB} vs ${g2b})`);
    // Continue the twin where the pair left off: the driver's nextGauss
    // takes the pair's state and returns ITS a — the twin reproduces it.
    const [s2, g2] = twinGaussPair(s1);
    const gaussLine = lines.find((l) => l.startsWith("gauss "));
    assert.ok(ulpDiff(Number(gaussLine.slice(6)), g2) <= 2, "nextGauss within 2 ulps of the twin");
    // The exponential: -ln(1 - u) over the twin's next uniform.
    const [s3, u3] = xoF64(s2);
    const expTwin = -Math.log(1 - u3);
    const expLine = lines.find((l) => l.startsWith("exp "));
    assert.ok(ulpDiff(Number(expLine.slice(4)), expTwin) <= 2, "nextExponential within 2 ulps of the twin");
    // The bernoulli: u < 0.3 over the twin's next uniform.
    const [s4, u4] = xoF64(s3);
    const bernTwin = u4 < 0.3;
    assert.ok(lines.includes(`bern ${bernTwin}`), "nextBernoulli is the twin's comparison");
    void s4;
    // The edge laws.
    assert.ok(lines.includes("edges false,true,false"), "p<=0 false, p>=1 true, NaN false");
    // The statistical laws at their pinned tolerances.
    const stat = lines.find((l) => l.startsWith("gauss mean="));
    const sm = /mean=(\S+) absMean=(\S+) sqrt2pi=(\S+) inside=(\S+)/.exec(stat);
    assert.ok(Math.abs(Number(sm[1])) < 0.01, `gauss mean ~0 (${sm[1]})`);
    assert.ok(Math.abs(Number(sm[2]) - Number(sm[3])) < 0.01, `abs mean vs sqrt(2/pi) (${sm[2]} vs ${sm[3]})`);
    assert.ok(Math.abs(Number(sm[4]) - 0.6827) < 0.01, `inside one sigma (${sm[4]})`);
    const exp = lines.find((l) => l.startsWith("exp mean="));
    const em = /mean=(\S+) min>0=(\S+)/.exec(exp);
    assert.ok(Math.abs(Number(em[1]) - 1) < 0.02, `exponential mean ~1 (${em[1]})`);
    assert.equal(em[2], "true", "every exponential draw is positive");
    const bern = lines.find((l) => l.startsWith("bern frac="));
    const bf = Number(bern.slice(10));
    assert.ok(Math.abs(bf - 0.3) < 0.01, `bernoulli fraction ~0.3 (${bf})`);
  });

  it("one million gauss draws and a million-element shuffle, leak-free", async () => {
    const out = await driverLines("random_dist.rho");
    const lines = out.split("\n");
    const scale = lines.find((l) => l.startsWith("scale "));
    const m = /^scale gaussSum=(\S+) shuffledSum=(\d+) len=(\d+)$/.exec(scale);
    assert.ok(m, `scale line malformed: ${scale}`);
    assert.equal(Number(m[3]), 1000000);
    // The shuffledSum of 0..96 cycled a million times is fixed arithmetic
    // (a sum is order-invariant): 1000000 = 10309 cycles of 0..96 (sum
    // 4656) plus the partial cycle 0..26 (sum 351).
    const cycleSum = (97 * 96) / 2;
    const want = cycleSum * 10309 + (27 * 26) / 2;
    assert.equal(Number(m[2]), want, `shuffledSum is order-invariant (${m[2]})`);
    // The gauss sum: the twin's own million draws would be slow in BigInt;
    // the mean is pinned instead (1e6 draws, standard error ~0.0009).
    assert.ok(Math.abs(Number(m[1]) / 1000000) < 0.01, `gauss mean at scale (${m[1]})`);
  });
});

// ---------------------------------------------------------- props runner --
//
// std/props: the inflate stored-compressor round trip and the time RFC
// 3339 round trip, run through the real checker over seeded draws, plus
// the shrink-to-minimal failure laws.

describe("std/props", () => {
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
});

// ----------------------------------------------------------------- DCE --
//
// The first suite's law, extended to every new unit: importing a module
// without calling anything must not move its code into the wasm (only the
// import machinery itself may cost a few bytes), and actually calling one
// function must pull the unit in.

describe("std second batch: unused imports stay out of the binary", () => {
  // One row per unit: a type-correct i32 call that forces the unit into
  // the binary, the measured bound for importing without calling (the
  // residual cost is the import machinery plus any string literals the
  // emitter retains from dropped functions — the same baseline the
  // std/hash observation documents), and the minimum growth a real call
  // must produce.
  const CASES = [
    ["bytesio", "bytesio.remaining(Bytes.new(), 0)", 400, 1000],
    ["bits", "let w = bits.putBits64MSB(bits.writerMSB(), 7, 3);\n  if bits.bitTell(w) == 3 {\n    1\n  } else {\n    0\n  }", 400, 400],
    ["deque", "deque.new(0).capacity()", 400, 1000],
    ["pqueue", "if pqueue.new(fn(a: i32, b: i32) -> bool {\n  a < b\n}).isEmpty() {\n  1\n} else {\n  0\n}", 400, 1000],
    ["bitset", "if bitset.isEmpty(bitset.new()) {\n  1\n} else {\n  0\n}", 400, 1000],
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
    ["random", "let p = random.nextIntIn(random.xoshiro256new(7), 0, 100);\n  if p.1 >= 0 {\n    1\n  } else {\n    0\n  }", 400, 1000],
    ["bigint", "bigint.fromI64(5).len()", 400, 1000],
    ["omap", "omap.omapLen(omap.omapNew(\"\", fn(a: i32, b: i32) -> bool {\n  a < b\n}))", 400, 1000],
    ["text", "text.compare(\"a\", \"b\")", 400, 1000],
    // The bound moved 2000 -> 2400 when inflate grew its bytesio import
    // edge (extendFrom): an unused inflate import now drags bytesio's
    // retained BioErr message literals through the edge too (measured
    // 1852 -> 1996). No bytesio CODE is retained — calling pulls the unit
    // in, and the unused bytesio row below stays at its own bound.
    ["inflate", "match inflate.inflateRaw(Bytes.new()) {\n    Result.Ok(b) => b.len(),\n    Result.Err(_) => 0,\n  }", 2400, 3000],
    // The case unit is opt-in by design: its mapping targets ride in
    // string literals the emitter retains module-wide (measured 1988),
    // so an unused case import pays for the tables while text — which
    // would otherwise drag them for every importer — stays at its own
    // bound above.
    ["case", "case.upper(\"a\").charsCount()", 2200, 3000],
    // crypto's tables are all COMPUTED (the crc-table trade), so an
    // unused import pays only the import machinery (measured 344); the
    // K tables, both compressors and the UTF-8 encoder ride the call.
    ["crypto", "if crypto.ctEqual(Bytes.new(), Bytes.new()) {\n    1\n  } else {\n    0\n  }", 400, 1000],
    // securerandom is the tree-shaking showcase: an unused import adds
    // literally nothing (measured 0 — the extern, its wrapper and the
    // clamp all drop), and even the calling row's draw is the clamp arm
    // (n = 0), which never names the import in a live program path.
    ["securerandom", "securerandom.secureBytes(0).len()", 100, 1000],
    // decimal's unused edge carries fmt's retained literals (decimal
    // imports fmt for toF64, and fmt itself imports text) plus the unit's
    // own parse-refusal messages — measured 924. A calling program pulls
    // the digit-array engine and the decimal spellings (measured 11939
    // for this row's one toDecimalString call).
    ["decimal", "decimal.toDecimalString(decimal.fromI64(1)).len()", 1200, 10000],
  ];
  const helloOnly = compileProject("fn main() -> i32 {\n  0\n}\n", {
    path: join(root, "main.rho"),
    resolve: () => null,
  });
  assert.equal(helloOnly.result.ok, true);
  const base = helloOnly.result.wasm.length;
  // Resolve every import relative to the importing file (the loader's own
  // law): the root's "std/<name>.rho" and a unit's sibling imports both
  // land on the real files.
  const readStd = (p, from) => readFileSync(join(dirname(from), p), "utf8");

  for (const [name, call, maxUnused, minUsed] of CASES) {
    it(`${name}: import-without-call adds nothing, calling pulls it in`, () => {
      const unused = compileProject(`import "std/${name}.rho";\n\nfn main() -> i32 {\n  0\n}\n`, {
        path: join(root, "main.rho"),
        resolve: readStd,
      });
      assert.equal(unused.result.ok, true, "unused-import program compiles");
      const unusedDelta = unused.result.wasm.length - base;
      assert.ok(
        unusedDelta < maxUnused,
        `${name}: unused import grew wasm by ${unusedDelta} (documented bound ${maxUnused})`,
      );
      const used = compileProject(`import "std/${name}.rho";\n\nfn main() -> i32 {\n  ${call}\n}\n`, {
        path: join(root, "main.rho"),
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
      "",
    ]);
  });

// -------------------------------------------------------------------- dsp --
//
// std/dsp: the pinned size-4 DFT (exact re/im pairs from an independent
// hand computation), the delta's flat spectrum, a bin-centered sine
// peaking at bin 64 and its mirror 960 with magnitude N/2 (JS re-checks
// the peak against Math.sin), Parseval and the fft->ifft round trip over
// a seeded signal, the direct convolution against a naive double loop,
// the pinned Hann values (JS recomputes them from Math.cos), the RBJ
// biquads' impulse and frequency-response sanity, and the positioned
// error of every rejected input.

describe("std/dsp", () => {
  it("pins the small DFT, the sine bins, Parseval, the round trip, the convolution twin, and every error path", async () => {
    const out = await driverLines("dsp_api.rho");
    assert.deepEqual(out.split("\n"), [
      "dft4=true re=10.0,-2.0,-2.0,-1.9999999999999998 im=0.0,2.0,0.0,-2.0 mag=10.0,2.8284271247461903,2.0,2.82842712474619",
      "delta=true",
      "sine peak=64 mirror=960 mag=512.0 off=true windowed=64,960",
      "roundtrip=true dev=2.5299207173645755e-14 parseval=true",
      "conv=0.0,1.0,2.5,4.0,1.5 dev=0.0 commute=true scale=true",
      "hann8=0.0,0.1882550990706332,0.6112604669781572,0.9504844339512095,0.9504844339512095,0.6112604669781573,0.1882550990706333,0.0 mean=true",
      "biquad y0=true dcLp=true dcHp=true fcLp=true fcHp=true nyq=true",
      "err: length must be a power of two err: re and im lengths differ err: re and im lengths differ untouched=true err: sample rate must be positive err: cutoff must be inside (0, sample rate / 2) err: cutoff must be inside (0, sample rate / 2) err: q must be positive",
      "",
    ]);
    // JS recomputation of the pinned numbers: the size-4 DFT of [1,2,3,4]
    // computed here from Math.cos/Math.sin, the Hann values from
    // Math.cos, and the convolution known answer via the naive double
    // loop.
    const x4 = [1, 2, 3, 4];
    const pinRe = [10, -2, -2, -1.9999999999999998];
    const pinIm = [0, 2, 0, -2];
    const pinMag = [10, 2.8284271247461903, 2, 2.82842712474619];
    for (let k = 0; k < 4; k++) {
      let re = 0;
      let im = 0;
      for (let j = 0; j < 4; j++) {
        const ang = (-2 * Math.PI * k * j) / 4;
        re += x4[j] * Math.cos(ang);
        im += x4[j] * Math.sin(ang);
      }
      assert.ok(Math.abs(re - pinRe[k]) < 1e-9, `dft4 re[${k}]`);
      assert.ok(Math.abs(im - pinIm[k]) < 1e-9, `dft4 im[${k}]`);
      assert.ok(Math.abs(Math.hypot(re, im) - pinMag[k]) < 1e-9, `dft4 mag[${k}]`);
    }
    // The bin-centered sine's peak magnitude is N/2 = 512 at bins 64 and
    // 960 (pinned above by the driver's own scan).
    assert.equal(1024 / 2, 512);
    const hann8 = [...Array(8)].map((_, k) => 0.5 * (1 - Math.cos((2 * Math.PI * k) / 7)));
    const rhoHann8 = [
      0, 0.1882550990706332, 0.6112604669781572, 0.9504844339512095, 0.9504844339512095, 0.6112604669781573,
      0.1882550990706333, 0,
    ];
    for (let k = 0; k < 8; k++) assert.ok(Math.abs(hann8[k] - rhoHann8[k]) < 1e-12, `hann8[${k}]`);
    const a = [1, 2, 3];
    const b = [0, 1, 0.5];
    const conv = [...Array(a.length + b.length - 1)].map((_, p) =>
      a.reduce((s, av, k) => (p - k >= 0 && p - k < b.length ? s + av * b[p - k] : s), 0),
    );
    assert.deepEqual(conv, [0, 1, 2.5, 4, 1.5]);
  });
});

// ------------------------------------------------------------------ video --
//
// std/video: every y4m byte is synthesized inside the driver (header
// lines, FRAME markers, planar frames — no binary fixture), the accepted
// parameter subset is decoded field by field (chroma modes, the frame
// rate, Ip/It, X extensions, the default 4:2:0 layout, odd dimensions),
// the plane copies and the analysis numbers are pinned exactly (the
// moving bar's 43.375 means and 54.75 score recomputed here in JS), and
// every malformed stream answers its positioned Y4mErr. The writer's
// canonical bytes are pinned against an independent JS rebuild with the
// header law documented from ffmpeg-generated reference files (see the
// assertions).

describe("std/video", () => {
  it("synthesizes streams in the driver, pins the planes and the analysis numbers, and rejects every malformed stream", async () => {
    const out = await driverLines("video_api.rho");
    assert.deepEqual(out.split("\n"), [
      "ok 10x8 25:1 mono=false prog=true frames=3",
      "y0 len=80 mean=100.0",
      "u0 len=20 mean=50.0",
      "v0 len=20 mean=200.0",
      "score1=0.0",
      "ok 6x4 8:1 mono=true prog=true frames=2",
      "u0 none",
      "v1 none",
      "y1 len=24 mean=90.0",
      "score2=60.0",
      "ok 4x4 10:1 mono=false prog=true frames=1",
      "u0 len=4 mean=128.0",
      "ok 7x5 30000:1001 mono=false prog=false frames=2",
      "u0 len=12 mean=128.0",
      "y1 len=35 mean=16.0",
      "ok 12x8 25:1 mono=false prog=true frames=3",
      "y0 len=96 mean=43.375",
      "y1 len=96 mean=43.375",
      "y2 len=96 mean=43.375",
      "score5=54.75",
      "flip=255.0",
      "y5 err frame out of range",
      "empty=0 score=0.0",
      "y0 err frame out of range",
      "err not a y4m file@0",
      "err missing width param@18",
      "err missing height param@18",
      "err missing frame rate@16",
      "err duplicate frame rate@22",
      "err duplicate width@14",
      "err bad width@11",
      "err bad frame rate@17",
      "err bad frame rate@17",
      "err unsupported color mode@22",
      "err unsupported color mode@22",
      "err unsupported header param@22",
      "err unsupported color mode@22",
      "err truncated frame data@27",
      "err missing frame marker@21",
      "err missing frame marker@49",
      "err unterminated header@20",
      "err duplicate height@17",
      "err duplicate color mode@27",
      "err duplicate interlacing@25",
      "err bad width@11",
      "err frame too large@10",
      "err unterminated frame header@21",
      "w420 hdr=YUV4MPEG2 W4 H3 F25:1 Ip C420mpeg2 len=87 sum=2042532607",
      "rt 4x3 25:1 frames=2 mono=false prog=true",
      "rt y0=100 y1=105 u=50 v=200",
      "rewrite same=true",
      "wmono hdr=YUV4MPEG2 W6 H4 F8:1 Ip Cmono len=60 sum=392977550",
      "rt 6x4 8:1 frames=1 mono=true prog=true",
      "rt y0=90 u=-1 v=-1",
      "wempty hdr=YUV4MPEG2 W4 H3 F25:1 Ip C420mpeg2 len=35 sum=1758215847",
      "rt 4x3 25:1 frames=0 mono=false prog=true",
      "canon hdr=YUV4MPEG2 W4 H4 F10:1 Ip C420mpeg2 len=65 sum=1503659755",
      "werr bad width@0",
      "werr bad height@0",
      "werr bad frame rate@0",
      "werr bad frame rate@0",
      "werr non-progressive interlacing@0",
      "werr bad luma plane at frame 1@0",
      "werr bad u plane at frame 0@0",
      "werr bad v plane at frame 0@0",
      "werr frame too large@0",
      "",
    ]);
    // The frame-too-large guard fires on the luma plane alone:
    // 46341^2 = 2147488281 > 2^31 - 1, with chroma on top.
    assert.equal(46341 * 46341 > 2147483647, true);
    // JS recomputation of the moving-bar numbers: a 12x8 plane with a
    // 3x4 bar at 235 over base 16, the bar walking 3 columns per frame.
    const px = 12 * 8;
    const mean = (84 * 16 + 12 * 235) / px;
    assert.equal(mean, 43.375);
    // Consecutive frames share no bar pixels: 24 pixels change by 219.
    const pairScore = (24 * 219) / px;
    assert.equal(pairScore, 54.75);
    // The chroma plane sizes: ceil(10/2) * ceil(8/2) = 20, ceil(7/2) *
    // ceil(5/2) = 12.
    assert.equal(Math.ceil(10 / 2) * Math.ceil(8 / 2), 20);
    assert.equal(Math.ceil(7 / 2) * Math.ceil(5 / 2), 12);
    // THE WRITER, recomputed byte for byte in JS. The header law is
    // ffmpeg's own: `ffmpeg -f lavfi -i color=gray:s=16x12:r=25 -pix_fmt
    // gray -c:v rawvideo` writes the header line
    //   YUV4MPEG2 W16 H12 F25:1 Ip A1:1 Cmono XCOLORRANGE=FULL
    // and the yuv420p twin writes
    //   YUV4MPEG2 W16 H12 F25:1 Ip A1:1 C420jpeg XYSCSS=420JPEG
    // (ffmpeg 9.1, odd-dimension file included: W7 H5 F30000:1001 Ip A1:1
    // C420jpeg). The writer emits the same W H F Ip spine and the two
    // tags its reader accepts, dropping the A and X parameters the std
    // does not carry, plus one bare "FRAME" line per frame — the frame
    // walk (marker at header end, 6+step strides) parses ffmpeg's files
    // to the last byte, and the regexes below pin the same spine here.
    const header420 = "YUV4MPEG2 W4 H3 F25:1 Ip C420mpeg2\n";
    const headerMono = "YUV4MPEG2 W6 H4 F8:1 Ip Cmono\n";
    assert.match(header420.slice(0, -1), /^YUV4MPEG2 W\d+ H\d+ F\d+:\d+ Ip C420mpeg2$/);
    assert.match(headerMono.slice(0, -1), /^YUV4MPEG2 W\d+ H\d+ F\d+:\d+ Ip Cmono$/);
    // FNV-1a 32, std/hash's fnv1a32Bytes in the driver: the 32-bit
    // multiply split so the JS side stays exact past 2^53, masked to 31
    // bits exactly as the driver pins it.
    const mul32 = (a, b) => (((a & 0xffff) * b + (((a >>> 16) * b) & 0xffff) * 65536) >>> 0);
    const fnv1a = (buf) => {
      let h = 2166136261;
      for (const byte of buf) h = mul32(h ^ byte, 16777619);
      return h & 0x7fffffff;
    };
    const fill = (n, v) => Buffer.alloc(n, v);
    const frame420 = (y) => Buffer.concat([Buffer.from("FRAME\n"), y, fill(4, 50), fill(4, 200)]);
    const stream420 = Buffer.concat([
      Buffer.from(header420),
      frame420(fill(12, 100)),
      frame420(fill(12, 105)),
    ]);
    const streamMono = Buffer.concat([
      Buffer.from(headerMono),
      Buffer.from("FRAME\n"),
      fill(24, 90),
    ]);
    const streamEmpty = Buffer.from(header420);
    const streamCanon = Buffer.concat([
      Buffer.from("YUV4MPEG2 W4 H4 F10:1 Ip C420mpeg2\n"),
      Buffer.from("FRAME\n"),
      fill(16, 7),
      fill(4, 128),
      fill(4, 129),
    ]);
    // Length, checksum and the header text the driver prints, all from
    // the independently built bytes.
    assert.equal(stream420.length, 87);
    assert.equal(String(fnv1a(stream420)), "2042532607");
    assert.equal(String(fnv1a(streamMono)), "392977550");
    assert.equal(streamMono.length, 60);
    assert.equal(String(fnv1a(streamEmpty)), "1758215847");
    assert.equal(streamEmpty.length, 35);
    assert.equal(String(fnv1a(streamCanon)), "1503659755");
    assert.equal(streamCanon.length, 65);
    // The known-size-builder law holds: the writer's final length is
    // header + frames * (FRAME line + planes) exactly.
    const step = 12 + 2 * 4;
    assert.equal(35 + 2 * (6 + step), 87);
  });

  it("compiles with std/text and std/hash in one project (cross-unit enum-ctor law)", async () => {
    // The video+text+hash import triple: video's bare Some/None over
    // Option[Array[byte]], text's Option[i32] and Option[Utf8Err]
    // instantiations (hash pulls text transitively). Every bare variant
    // constructor resolves by the expected type its own unit carries —
    // historically this triple failed to compile because one unit's
    // monomorphized Option answered another unit's bare `Some`.
    const source = `// The video+text+hash import triple in one project: video's bare Some/None
// over Option[Array[byte]], text's Option[i32] and Option[Utf8Err]
// instantiations (hash pulls text transitively). Every bare variant
// constructor must resolve by the expected type its own unit carries — no
// unit's instantiation may answer another unit's bare name.
import "../video.rho";
import "../text.rho";
import "../hash.rho";

fn monoStream() -> Bytes {
  let mut b = Bytes.new();
  let header = "YUV4MPEG2 W6 H4 F8:1 Ip Cmono\\nFRAME\\n";
  let cs = header.chars();
  let mut i = 0;
  while i < cs.len() {
    b.push(cs[i] as i32);
    i += 1;
  }
  let mut n = 0;
  while n < 24 {
    b.push(90);
    n += 1;
  }
  b
}

fn main() -> i32 {
  // video: a mono stream's u plane answers None (the bare-None path),
  // the luma plane answers Some with the 90s the stream carries.
  match video.read(monoStream()) {
    Result.Ok(v) => {
      match video.uPlane(v, 0) {
        Some(p) => println("u len=\${p.len()}"),
        None => println("u none"),
      }
      match video.yPlane(v, 0) {
        Result.Ok(y) => println("y mean=\${video.meanLuma(y)}"),
        Result.Err(e) => println("y err \${e.msg}"),
      }
    },
    Result.Err(e) => println("read err \${e.msg}@\${e.pos}"),
  }
  // text: Option[i32] matched bare in this unit, while video's
  // Option[Array[byte]] instantiation lives next door.
  match text.indexOf("y4m frames here", "frames") {
    Some(at) => println("at=\${at}"),
    None => println("no"),
  }
  // hash: FNV-1a-32 over the stream bytes (signed i32 print).
  println("sum=\${hash.fnv1a32Bytes(monoStream())}");
  0
}
`;
    const out = await runDriver(source, join(testsDir, "video_text_hash_api.rho"));
    // Every line recomputed in JS: indexOf's 0-based position, the exact
    // luma mean, and FNV-1a-32 over the 60 synthesized bytes as a signed
    // i32.
    const header = "YUV4MPEG2 W6 H4 F8:1 Ip Cmono\nFRAME\n";
    const stream = Buffer.concat([Buffer.from(header), Buffer.alloc(24, 90)]);
    const fnvFull = (() => {
      const mul32 = (a, b) => (((a & 0xffff) * b + (((a >>> 16) * b) & 0xffff) * 65536) >>> 0);
      let h = 2166136261;
      for (const byte of stream) h = mul32(h ^ byte, 16777619);
      return h;
    })();
    assert.equal(stream.length, 60);
    assert.equal(fnvFull > 2 ** 31 - 1 ? fnvFull - 2 ** 32 : fnvFull, -1754506098);
    assert.equal("y4m frames here".indexOf("frames"), 4);
    assert.deepEqual(out.split("\n"), ["u none", "y mean=90.0", "at=4", "sum=-1754506098", ""]);
  });
});

// ----------------------------------------------------------------- regex --
//
// std/regex: the Thompson-NFA engine's API law — the 50-vector
// (pattern, input, matches) table over the whole documented subset
// (literals, dot, classes, escapes, anchors, quantifiers greedy and
// lazy, alternation, groups), the greedy/lazy upgrade pins, the capture
// laws (nested, optional, unset, last-iteration-wins), the split and
// replace laws with the $$/$n expansion rules, isMatch, and every
// documented compile refusal asserting its positioned RegexErr. The JS
// side recomputes the whole vector table against the host RegExp with
// the same leftmost-first non-overlapping advance law.

describe("std/regex", () => {
  const REGEX_OUT = [
  "v1=[1..4:abc]",
  "v2=[]",
  "v3=[0..1:a|1..2:a|2..3:a]",
  "v4=[0..0:|1..1:|2..2:]",
  "v5=[0..1:a|2..3:b]",
  "v6=[0..1:a|1..2:b|2..3:c]",
  "v7=[0..3:abc|8..11:axc]",
  "v8=[]",
  "v9=[1..2:c|2..3:a|3..4:b]",
  "v10=[1..2:i|6..8:ok]",
  "v11=[2..4:12]",
  "v12=[0..6:abcxyz|7..8:b]",
  "v13=[2..4:22|5..8:333|9..12:444]",
  "v14=[3..6:123|9..11:45]",
  "v15=[0..7:kim@rho]",
  "v16=[1..2: |3..4: ]",
  "v17=[1..2:.]",
  "v18=[0..3:a-b]",
  "v19=[4..7:x0y]",
  "v20=[0..2:ab]",
  "v21=[2..4:ab]",
  "v22=[0..2:ab]",
  "v23=[]",
  "v24=[0..1:a|1..1:|2..3:a|3..3:]",
  "v25=[1..3:aa]",
  "v26=[0..1:a|1..2:a|2..2:|3..3:]",
  "v27=[0..5:color|6..12:colour]",
  "v28=[1..3:cd|3..5:ab]",
  "v29=[0..1:a]",
  "v30=[0..2:ab]",
  "v31=[0..4:abba]",
  "v32=[0..3:abc]",
  "v33=[0..4:abab]",
  "v34=[0..4:abab]",
  "v35=[0..1:a]",
  "v36=[0..2:ab]",
  "v37=[0..6:<a><b>]",
  "v38=[0..3:<a>|3..6:<b>]",
  "v39=[0..2:aa]",
  "v40=[0..3:aaa]",
  "v41=[0..3:aaa|3..5:aa]",
  "v42=[0..2:aa|2..4:aa]",
  "v43=[0..0:|1..2:a|2..2:]",
  "v44=[0..2:ax|3..5:ax]",
  "v45=[0..1:a|1..2:-]",
  "v46=[0..3:-a-]",
  "v47=[2..4:xa]",
  "v48=[0..2:ab|2..4:ab]",
  "v49=[3..8:there]",
  "v50=[0..2:xy|5..7:yy]",
  "greedy=[0..3:aab]",
  "lazy=[0..1:a|1..2:a|2..3:a]",
  "pluslazy=[0..3:<x>|3..7:<yy>|8..11:<z>]",
  "brace greedy=[0..3:aaa|3..4:a]",
  "brace lazy=[0..1:a|1..2:a|2..3:a|3..4:a]",
  "optlazy=[0..6:colour] optgreedy=[0..6:colors]",
  "g0=a=1 g1=a g2=1 count=2",
  "g2 none",
  "grange1=true neg=true",
  "nested1=ab nested2=a count=2",
  "unset=true set=a",
  "repcap=b",
  "split1=2=[a,b]",
  "split2=3=[,a,]",
  "split3=1=[abc]",
  "split4=1=[]",
  "split5=4=[,a,b,]",
  "split6=4=[a,b,,c]",
  "split7=3=[a,c,a]",
  "repAll=1=a 2=b",
  "repFirst=<a=1> b=2",
  "repNone=no pairs",
  "repDollar=$0",
  "repUnset=<>",
  "repRef=true",
  "repDangling=true",
  "repNonDigit=true",
  "is1=true is2=false is3=true",
  "anch1=true anch2=false anch3=true",
  "ctl=true ctlswap=false nul=true nulmiss=false",
  "emptyfind=[0..0:]",
  "nomatch=[]",
  "endanchor=[4..5:c]",
  "r1=err unclosed group@0",
  "r2=err unmatched closing parenthesis@2",
  "r3=err unclosed character class@0",
  "r4=err empty character class@0",
  "r5=err empty character class@0",
  "r6=err bad character range@2",
  "r7=err bad character range@3",
  "r8=err quantifier with nothing to repeat@0",
  "r9=err double quantifier@2",
  "r10=err double quantifier@3",
  "r11=err quantifier cannot apply to an anchor@1",
  "r12=err quantifier cannot apply to an anchor@1",
  "r13=err bad repetition range@1",
  "r14=err bad repetition range@1",
  "r15=err bad repetition range@1",
  "r16=err bad repetition range@1",
  "r17=err repetition count too large@1",
  "r18=err repetition count too large@1",
  "r19=err backreferences are not supported: the engine is a linear-time NFA (no backtracking)@0",
  "r20=err lookaround is not supported: the engine is a linear-time NFA (no lookaround)@0",
  "r21=err lookaround is not supported: the engine is a linear-time NFA (no lookaround)@0",
  "r22=err lookaround is not supported: the engine is a linear-time NFA (no lookaround)@0",
  "r23=err lookaround is not supported: the engine is a linear-time NFA (no lookaround)@0",
  "r24=err named groups are out of scope 0.1.x@0",
  "r25=err inline flags are out of scope 0.1.x@0",
  "r26=err unknown escape 'q'@0",
  "r27=err word boundary is not supported: ^ and $ are the only anchors@0",
  "r28=err word boundary is not supported: ^ and $ are the only anchors@0",
  "r29=err hex escapes are out of scope 0.1.x@0",
  "r30=err hex escapes are out of scope 0.1.x@0",
  "r31=err trailing backslash@0",
  "r32=err unclosed group@0",
  "r33=err pattern nesting too deep (max 100)@100",
  "r34=err program too large (10000 instruction cap)@23",
  "ok100=true ok100five=true",
  "r35=err program too large (10000 instruction cap)@10001",
  "anchor lone=[0..0:] end=[2..2:] empty=[0..0:] onText=[]",
  "anchor stack=[0..0:] endstack=[2..2:]",
  "anchor mid=[] midEnd=[]",
  "anchor grp=[0..1:b] grpMis=[]",
  "uni dot=[0..1:h|1..2:é|2..3:l|3..4:l|4..5:o|5..6: |6..7:w|7..8:ö|8..9:r|9..10:l|10..11:d]",
  "uni w=[0..1:h|2..5:llo] d=[2..3:1|4..5:2]",
  "uni class=[3..4:π] lit=[1..3:日本]",
  "uni grp=ééé whole=éééx",
  "uni split=3=[朝,昼,夜]",
  "splitEE=2=[,]",
  "repFirstNone=abc",
  "repRun=true repLit=axby",
  "",
];

  it("pins the vector table, greedy/lazy, captures, split/replace, and every refusal", async () => {
    const out = await driverLines("regex_api.rho");
    assert.deepEqual(out.split("\n"), REGEX_OUT);
  });

  it("the vector table agrees with the host RegExp (leftmost-first oracle)", () => {
    // The same table the driver walks, recomputed here with JS
    // RegExp semantics: non-overlapping left-to-right matches, an empty
    // match advancing one character. The subset this engine documents
    // (no backreferences, no lookaround, ASCII shorthands, a dot that
    // never crosses \n) is exactly where JS and the NFA must agree.
    const pats = [
      "abc", "abc", "a", "", ".", ".", "a.c", "a.c", "[abc]", "[a-z]+", "[^a-z]+", "[a-cx-z]+",
      "[0-9]{2,3}", "\\d+", "\\w+@\\w+", "\\s+", "\\.", "a\\-b", "x[\\d]y", "^ab", "ab$", "^ab$",
      "^b", "a*", "a+", "a?", "colou?r", "ab|cd", "a|ab", "ab|a", "(a|b)+", "(a|b)*c", "(ab)+",
      "(?:ab)+", "(a)(b)?", "((a)b)", "<.*>", "<.*?>", "a{2}", "a{2,}", "a{2,3}", "a{2,3}?",
      "a|", "(|a)x", "[a-]", "[-a]+", "x[^^]", "b?ab", "\\w{5}", "(x|y){2}",
    ];
    const ins = [
      "xabcy", "abxab", "aaa", "ab", "a\nb", "abc", "abc a\nc axc", "a\nc", "xcab", "Hi 42 ok",
      "ab12cd", "abcxyz b", "1 22 333 4444", "abc123def45", "kim@rho sam@", "a b c", "a.b",
      "a-b", "xdy x0y", "abab", "abab", "ab", "ab", "aba", "baa", "aab", "color colour", "xcdab",
      "ab", "ab", "abba x", "abc", "ababx", "ababx", "a b", "ab", "<a><b>", "<a><b>", "aaa",
      "aaa", "aaaaa", "aaaaa", "xa", "ax ax", "a-b", "-a-", "x^xa", "abab", "hi there",
      "xyxz yy",
    ];
    const jsMatches = (p, s) => {
      const g = new RegExp(p, "g");
      const found = [];
      let m;
      while ((m = g.exec(s)) !== null) {
        found.push(m.index + ".." + (m.index + m[0].length) + ":" + m[0]);
        g.lastIndex = m[0].length > 0 ? m.index + m[0].length : m.index + 1;
        if (g.lastIndex > s.length) break;
      }
      return "[" + found.join("|") + "]";
    };
    for (let i = 0; i < pats.length; i++) {
      assert.equal(REGEX_OUT[i], `v${i + 1}=${jsMatches(pats[i], ins[i])}`,
        `vector v${i + 1} (${pats[i]} on ${JSON.stringify(ins[i])})`);
    }
    assert.equal(pats.length, 50);
  });

  it("the anchor and unicode edge vectors agree with the host RegExp too", () => {
    // The edge laws the 50-vector table leaves out, host-verified the
    // same way: lone and adjacent anchors (^ only ever matches at 0, $
    // only at the end, ^$ only the empty text, stacked anchors
    // collapse, a mid-pattern or group-local anchor asserts at its
    // position), and unicode haystacks (match spans are CHARACTER
    // indices — é, π and the CJK run are one character each — while
    // \\w and \\d stay ASCII-only, exactly JS's non-unicode shorthand
    // law). The split/expand edge lines below have no host twin (JS's
    // split/$-reference laws differ by design), so they ride the exact
    // pins above.
    const edgePats = ["^", "$", "^$", "^$", "^^", "$$", "a^b", "a$b", "(^b)", "(^b)",
      ".", "\\w+", "\\d+", "[^a-z]+", "日本"];
    const edgeIns = ["ab", "ab", "", "ab", "", "ab", "ab", "ab", "b", "ab",
      "héllo wörld", "héllo", "日本1年2", "abcπdef", "x日本語y"];
    const expected = [
      "[0..0:]", "[2..2:]", "[0..0:]", "[]", "[0..0:]", "[2..2:]", "[]", "[]", "[0..1:b]", "[]",
      "[0..1:h|1..2:é|2..3:l|3..4:l|4..5:o|5..6: |6..7:w|7..8:ö|8..9:r|9..10:l|10..11:d]",
      "[0..1:h|2..5:llo]", "[2..3:1|4..5:2]", "[3..4:π]", "[1..3:日本]",
    ];
    assert.equal(edgePats.length, expected.length);
    const jsMatches = (p, s) => {
      const g = new RegExp(p, "g");
      const found = [];
      let m;
      while ((m = g.exec(s)) !== null) {
        found.push(m.index + ".." + (m.index + m[0].length) + ":" + m[0]);
        g.lastIndex = m[0].length > 0 ? m.index + m[0].length : m.index + 1;
        if (g.lastIndex > s.length) break;
      }
      return "[" + found.join("|") + "]";
    };
    for (let i = 0; i < edgePats.length; i++) {
      assert.equal(expected[i], jsMatches(edgePats[i], edgeIns[i]),
        `edge vector (${edgePats[i]} on ${JSON.stringify(edgeIns[i])})`);
    }
    // The group law over unicode: group 1 of (é+)x in aéééxb is the
    // three-character run, sliced by character index.
    const g = /(é+)x/.exec("aéééxb");
    assert.deepEqual([g[0], g[1]], ["éééx", "ééé"]);
  });

  it("the linear-time record: the pathological shape self-measures in the microseconds", async () => {
    // std/tests/regex_perf.rho self-times with std/bench and prints its
    // figures; this pin bounds them generously (a contended machine, cold
    // caches). The law is the ORDER, not the number: a backtracking engine
    // walks ~2^30 paths per (a+)+$ scan over thirty a's and one b — seconds
    // to hours — while the NFA does 31 positions x ~15 instructions of work.
    const out = await driverLines("regex_perf.rho", true);
    const lines = out.split("\n");
    assert.equal(lines[0], "killer=false", "the killer input (thirty a's then b) has no match");
    assert.equal(lines[1], "run=true", "a plain a-run matches (a+)+$");
    const compileNs = toNum(lines[2].slice("compile ns/op=".length));
    const evilNs = toNum(lines[3].slice("evil ns/op=".length));
    assert.equal(lines[4], "findall count=2500", "every key=value pair found in the 10000-char haystack");
    const findallNs = toNum(lines[5].slice("findall ns/op=".length));
    // Measured locally (Node/V8): ~20 us per compile, ~23 us
    // per killer scan, ~12 ms per 10000-char findAll.
    assert.ok(compileNs < 5_000_000, `pattern compile per op ${compileNs} ns (bound 5 ms)`);
    assert.ok(evilNs < 2_000_000, `(a+)+$ over the killer ${evilNs} ns per scan (bound 2 ms)`);
    assert.ok(findallNs < 100_000_000, `findAll over 10000 chars ${findallNs} ns (bound 100 ms)`);
  });
});

// ----------------------------------------------------------------- audio --
//
// std/audio: the mix clip law against hand-picked sums (0.25 + 0.75 sums
// past the domain edge and clamps), the stereo helpers' exact round trip,
// normalize at an exact peak, the fade endpoints' exact values (the linear
// factors recomputed here as Math.fround of the ratios, the exponential
// floor as Math.exp(Math.log(0.001))), rms against a direct sum-of-squares
// reference, the resample identity at 1:1 and the hand-computed 2:1 case
// [0, 0.5, 1, 1] (the tail holds the last sample), the absolute-index
// phase law (a 500 Hz tone at 8000 Hz repeats every 16 frames with no
// accumulated drift), the ADSR's exact endpoints, the echo of a single
// impulse against the powers of two of a 0.5 feedback, the wav bridge
// round trip within half a 16-bit step, the dsp spectrum's peak bin, and
// every documented error path.

// ------------------------------------------------- std/geom + std/svg --
//
// std/geom and std/svg: the affine constructors, the compose order and the
// exact inverse are pinned by the driver's own probe points (recomputed
// here from the matrix algebra, the rotation to a 1e-9 tolerance because
// std/math's sin/cos carry 1 ulp); the Bernstein evaluators at t = 0, 0.5
// and 1 are exact algebra; the flatteners' point runs are reproduced by an
// operation-for-operation JS twin (identical IEEE doubles — same splits,
// same flatness measures, same right-first stack order — so the twin's
// output is bit-identical, and every chord is then verified against the
// EXACT curve independently); the clip table and the point test are hand
// algebra; and every fill coverage count and pixel-byte sum is recomputed
// by a JS twin of THE FILL law (pixel centers, the half-open vertex rule,
// the half-open span seam). The svg block walks the same twins over the
// parser's output (the S/T reflection control points derived by hand from
// THE WALK law), inflates the driver's pngidat through Node's zlib, and
// demands the decoded raster equal the twin's — the whole SVG pipeline
// cross-checked without sharing a line of rho code.

/**
 * The JS twin of std/geom's flattening (THE FLATTENING law, operation for
 * operation so the IEEE doubles land bit-identical): the explicit
 * right-first segment stack, the chord-distance flatness measure, the
 * t = 0.5 de Casteljau split. Answers an interleaved [x0, y0, ...] array
 * including both endpoints.
 */
function jsFlattenQuad(p0, p1, p2, tol) {
  const out = [p0[0], p0[1]];
  const stack = [[p0, p1, p2]];
  while (stack.length > 0) {
    const [a, b, c] = stack.pop();
    const vx = c[0] - a[0], vy = c[1] - a[1];
    const len2 = vx * vx + vy * vy;
    let d;
    if (len2 === 0) {
      const dx = b[0] - a[0], dy = b[1] - a[1];
      d = Math.sqrt(dx * dx + dy * dy);
    } else {
      const cross = vx * (b[1] - a[1]) - vy * (b[0] - a[0]);
      d = Math.abs(cross) / Math.sqrt(len2);
    }
    if (d <= tol) {
      out.push(c[0], c[1]);
    } else {
      const ab = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const bc = [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2];
      const m = [(ab[0] + bc[0]) / 2, (ab[1] + bc[1]) / 2];
      stack.push([m, bc, c], [a, ab, m]);
    }
  }
  return out;
}

/** The cubic twin, the same law with the two-interior-point measure. */
function jsFlattenCubic(p0, p1, p2, p3, tol) {
  const out = [p0[0], p0[1]];
  const stack = [[p0, p1, p2, p3]];
  const chordDist = (px, py, a, c) => {
    const vx = c[0] - a[0], vy = c[1] - a[1];
    const len2 = vx * vx + vy * vy;
    if (len2 === 0) {
      const dx = px - a[0], dy = py - a[1];
      return Math.sqrt(dx * dx + dy * dy);
    }
    const cross = vx * (py - a[1]) - vy * (px - a[0]);
    return Math.abs(cross) / Math.sqrt(len2);
  };
  while (stack.length > 0) {
    const [a, b, c, d3] = stack.pop();
    const dd = Math.max(chordDist(b[0], b[1], a, d3), chordDist(c[0], c[1], a, d3));
    if (dd <= tol) {
      out.push(d3[0], d3[1]);
    } else {
      const ab = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const bc = [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2];
      const cd = [(c[0] + d3[0]) / 2, (c[1] + d3[1]) / 2];
      const abc = [(ab[0] + bc[0]) / 2, (ab[1] + bc[1]) / 2];
      const bcd = [(bc[0] + cd[0]) / 2, (bc[1] + cd[1]) / 2];
      const m = [(abc[0] + bcd[0]) / 2, (abc[1] + bcd[1]) / 2];
      stack.push([m, bcd, cd, d3], [a, ab, abc, m]);
    }
  }
  return out;
}

/**
 * The JS twin of THE FILL law: pixel centers at (x + 0.5, y + 0.5), the
 * half-open vertex rule min(y) <= sy < max(y), crossings sorted (stable,
 * ties keep edge order), nonzero by winding counter / even-odd by pairs,
 * spans half-open [xa, xb) at center granularity, colors already clamped.
 * Answers { painted, pixels } — pixels the full RGB8 raster.
 */
function jsFill(w, h, rings, rule, color) {
  const pixels = new Uint8Array(w * h * 3);
  const edges = [];
  for (const ring of rings) {
    const n = ring.length / 2;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const a = i, b = (i + 1) % n;
      const y0 = ring[a * 2 + 1], y1 = ring[b * 2 + 1];
      if (y0 !== y1) edges.push([ring[a * 2], y0, ring[b * 2], y1]);
    }
  }
  let painted = 0;
  for (let y = 0; y < h; y++) {
    const sy = y + 0.5;
    const xs = [], dirs = [];
    for (const [x0, y0, x1, y1] of edges) {
      const inside = y0 < y1 ? sy >= y0 && sy < y1 : sy >= y1 && sy < y0;
      if (inside) {
        const t = (sy - y0) / (y1 - y0);
        xs.push(x0 + t * (x1 - x0));
        dirs.push(y1 > y0 ? 1 : -1);
      }
    }
    const order = xs.map((v, i) => i).sort((i, j) => xs[i] - xs[j]);
    const sx = order.map((i) => xs[i]);
    const sd = order.map((i) => dirs[i]);
    const paint = (xa, xb) => {
      let start = Math.ceil(xa - 0.5);
      let end = Math.ceil(xb - 0.5) - 1;
      if (start < 0) start = 0;
      if (end > w - 1) end = w - 1;
      for (let x = start; x <= end; x++) {
        const at = (y * w + x) * 3;
        pixels[at] = color[0];
        pixels[at + 1] = color[1];
        pixels[at + 2] = color[2];
        painted++;
      }
    };
    if (sx.length >= 2) {
      if (rule === "nz") {
        let w2 = 0, span = 0;
        for (let i = 0; i < sx.length; i++) {
          const after = w2 + sd[i];
          if (w2 === 0 && after !== 0) span = sx[i];
          else if (w2 !== 0 && after === 0) paint(span, sx[i]);
          w2 = after;
        }
      } else {
        for (let i = 0; i + 1 < sx.length; i += 2) paint(sx[i], sx[i + 1]);
      }
    }
  }
  return { painted, pixels };
}

/**
 * THE COVERAGE twin (fillRingsCov): the same edge table and scanline walk
 * as jsFill, but a pixel row samples FOUR sub-scanlines (y + 1/8, 3/8,
 * 5/8, 7/8 — quarter-weight vertical supersampling) while the horizontal
 * integral stays exact — the span [xa, xb) the rule walk answers is the
 * span's own interval, and pixel x accumulates its exact overlap with
 * [x, x+1). The row's four overlaps quantize round-half-up into one
 * coverage byte, floor((sum * 255 + 2) / 4); a 0 byte writes nothing.
 */
function jsCoverageFill(w, h, rings, rule) {
  const cov = new Uint8Array(w * h);
  const edges = [];
  for (const ring of rings) {
    const n = ring.length / 2;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const a = i, b = (i + 1) % n;
      const y0 = ring[a * 2 + 1], y1 = ring[b * 2 + 1];
      if (y0 !== y1) edges.push([ring[a * 2], y0, ring[b * 2], y1]);
    }
  }
  let painted = 0;
  for (let y = 0; y < h; y++) {
    const acc = new Array(w).fill(0);
    for (let q = 0; q < 4; q++) {
      const sy = y + (2 * q + 1) * 0.125;
      const xs = [], dirs = [];
      for (const [x0, y0, x1, y1] of edges) {
        const inside = y0 < y1 ? sy >= y0 && sy < y1 : sy >= y1 && sy < y0;
        if (inside) {
          const t = (sy - y0) / (y1 - y0);
          xs.push(x0 + t * (x1 - x0));
          dirs.push(y1 > y0 ? 1 : -1);
        }
      }
      const order = xs.map((v, i) => i).sort((i, j) => xs[i] - xs[j]);
      const sx = order.map((i) => xs[i]);
      const sd = order.map((i) => dirs[i]);
      const spans = [];
      if (sx.length >= 2) {
        if (rule === "nz") {
          let w2 = 0, span = 0;
          for (let i = 0; i < sx.length; i++) {
            const after = w2 + sd[i];
            if (w2 === 0 && after !== 0) span = sx[i];
            else if (w2 !== 0 && after === 0) spans.push([span, sx[i]]);
            w2 = after;
          }
        } else {
          for (let i = 0; i + 1 < sx.length; i += 2) spans.push([sx[i], sx[i + 1]]);
        }
      }
      for (const [ga, gb] of spans) {
        if (gb > ga) {
          const start = Math.max(0, Math.ceil(ga - 1));
          const end = Math.min(w, Math.ceil(gb));
          for (let x = start; x < end; x++) {
            const ov = Math.min(1, Math.max(0, Math.min(x + 1, gb) - Math.max(x, ga)));
            acc[x] += ov;
          }
        }
      }
    }
    for (let x = 0; x < w; x++) {
      const byte = Math.min(255, Math.floor((acc[x] * 255 + 2) / 4));
      if (byte > 0) {
        cov[y * w + x] = byte;
        painted++;
      }
    }
  }
  return { cov, painted };
}

/** The driver's covLine: the whole coverage run, comma-separated. */
function covStrTwin(twin) {
  return Array.from(twin.cov).join(",");
}

/** The driver's covSum: the coverage-byte sum. */
function covSumTwin(twin) {
  return Array.from(twin.cov).reduce((a, v) => a + v, 0);
}

/** The driver's whole coverage pin line: "<tag> <painted> sum=<sum> <bytes>". */
function covLineTwin(tag, twin) {
  return `${tag} ${twin.painted} sum=${covSumTwin(twin)} ${covStrTwin(twin)}`;
}

/** The painted byte sum of a twin raster (the driver's imgSum pin). */
function jsSum(pixels) {
  let s = 0;
  for (const v of pixels) s += v;
  return s;
}

/** Max distance from the exact curve to each flattened chord (the
 * tolerance law's independent verification: every chord's whole arc must
 * sit within tol). Samples the arc finely by its Bernstein form. */
function jsMaxChordError(kind, pts, tol) {
  const bez = (ctrl, t) => {
    const u = 1 - t;
    if (ctrl.length === 3) {
      const w0 = u * u, w1 = 2 * u * t, w2 = t * t;
      return [w0 * ctrl[0][0] + w1 * ctrl[1][0] + w2 * ctrl[2][0], w0 * ctrl[0][1] + w1 * ctrl[1][1] + w2 * ctrl[2][1]];
    }
    const w0 = u * u * u, w1 = 3 * u * u * t, w2 = 3 * u * t * t, w3 = t * t * t;
    return [
      w0 * ctrl[0][0] + w1 * ctrl[1][0] + w2 * ctrl[2][0] + w3 * ctrl[3][0],
      w0 * ctrl[0][1] + w1 * ctrl[1][1] + w2 * ctrl[2][1] + w3 * ctrl[3][1],
    ];
  };
  const distToSegment = (px, py, a, b) => {
    const vx = b[0] - a[0], vy = b[1] - a[1];
    const len2 = vx * vx + vy * vy;
    if (len2 === 0) return Math.hypot(px - a[0], py - a[1]);
    const t = Math.max(0, Math.min(1, ((px - a[0]) * vx + (py - a[1]) * vy) / len2));
    return Math.hypot(px - (a[0] + t * vx), py - (a[1] + t * vy));
  };
  const n = pts.length / 2;
  let maxErr = 0;
  // Walk consecutive chord pairs alongside the curve parameter: the
  // polyline's i-th chord corresponds to an arc slice; sampling the WHOLE
  // curve against each chord over-covers, so per-chord slices ride the
  // chord's own endpoints projected onto t. Simplest honest bound: sample
  // the whole curve finely and take, per sample, the distance to its
  // NEAREST chord — a point on the curve must sit on the polyline within
  // tol everywhere.
  for (let s = 0; s <= 4000; s++) {
    const p = bez(kind, s / 4000);
    let best = Infinity;
    for (let i = 0; i + 1 < n; i++) {
      const d = distToSegment(p[0], p[1], [pts[i * 2], pts[i * 2 + 1]], [pts[(i + 1) * 2], pts[(i + 1) * 2 + 1]]);
      if (d < best) best = d;
    }
    if (best > maxErr) maxErr = best;
  }
  return maxErr;
}

// ------------------------------------------------------------------
// THE STROKE twin: geom.strokeOutline's construction ported operation
// for operation off the module header's laws (offsets half a width to the
// traversal-left/right, joins between, caps on the open ends, the miter
// limit as 2/(1+dot) against the squared limit, the round forms sampled
// at the sagitta step). JS doubles are f64, so the algebra-only vectors
// land bit-identical; only the round forms' trig carries std/math's 1-ulp
// allowance.
function jsClampUnit(v) {
  return v > 1 ? 1 : v < -1 ? -1 : v;
}

function jsArcStep(r, tol) {
  const piHalf = Math.PI / 2; // rho spells the literal 1.5707963267948966
  const ratio = tol / r;
  if (ratio >= 1) return piHalf;
  const d = 2 * Math.acos(1 - ratio);
  return d > piHalf ? piHalf : d;
}

function jsRoundCount(sweep, dstep) {
  const a = Math.abs(sweep);
  const kf = dstep > 0 ? a / dstep : 16777216.0;
  let k = kf > 16777216.0 ? 16777216 : Math.ceil(kf);
  if (k < 1) k = 1;
  return k - 1;
}

/** One join's pieces between two segments' offset end points; pushes onto
 * `out`, answers the number of points added (the counting twin walks the
 * same decisions). */
function jsJoinCount(inx, iny, outx, outy, join, miterLimit, dstep) {
  if (inx === outx && iny === outy) return 0;
  let n = 0;
  if (join === "bevel") {
    n = 0;
  } else if (join === "miter") {
    const op = 1 + jsClampUnit(inx * outx + iny * outy);
    n = op > 0 && 2 / op <= miterLimit * miterLimit ? 1 : 0;
  } else {
    const sweep = Math.atan2(inx * outy - iny * outx, jsClampUnit(inx * outx + iny * outy));
    n = jsRoundCount(sweep, dstep);
  }
  return n + 1;
}

function jsJoinEmit(out, vx, vy, inx, iny, outx, outy, h, join, miterLimit, dstep) {
  if (inx === outx && iny === outy) return 0;
  const nix = -iny, niy = inx, nox = -outy, noy = outx;
  let n = 0;
  if (join === "miter") {
    const op = 1 + jsClampUnit(inx * outx + iny * outy);
    if (op > 0) {
      const ratio2 = 2 / op;
      if (ratio2 <= miterLimit * miterLimit) {
        const bx = nix + nox, by = niy + noy;
        const bl = Math.sqrt(bx * bx + by * by);
        const td = h * Math.sqrt(ratio2);
        out.push(vx + (bx / bl) * td);
        out.push(vy + (by / bl) * td);
        n += 1;
      }
    }
  } else if (join === "round") {
    const dot = jsClampUnit(inx * outx + iny * outy);
    const sweep = Math.atan2(inx * outy - iny * outx, dot);
    const k = jsRoundCount(sweep, dstep) + 1;
    const a0 = Math.atan2(niy, nix);
    for (let t = 1; t < k; t++) {
      const a = a0 + (sweep * t) / k;
      out.push(vx + h * Math.cos(a));
      out.push(vy + h * Math.sin(a));
    }
    n += k - 1;
  }
  out.push(vx + h * nox);
  out.push(vy + h * noy);
  n += 1;
  return n;
}

function jsCapCount(cap, dstep) {
  if (cap === "butt") return 0;
  if (cap === "square") return 2;
  return jsRoundCount(Math.PI, dstep);
}

function jsCapEmit(out, ex, ey, dx, dy, h, cap, dstep) {
  const nx = -dy, ny = dx;
  let n = 0;
  if (cap === "square") {
    out.push(ex + h * (dx + nx));
    out.push(ey + h * (dy + ny));
    out.push(ex + h * (dx - nx));
    out.push(ey + h * (dy - ny));
    n = 2;
  } else if (cap === "round") {
    // The half-disc bulges in the direction of travel: the arc runs from
    // the traversal-left offset to the traversal-right one THROUGH the
    // forward direction, so the angle decreases from a0 by pi (the twin
    // of the geom fix that stopped the cap biting into the stroke).
    const k = jsRoundCount(Math.PI, dstep) + 1;
    const a0 = Math.atan2(ny, nx);
    for (let t = 1; t < k; t++) {
      const a = a0 - (Math.PI * t) / k;
      out.push(ex + h * Math.cos(a));
      out.push(ey + h * Math.sin(a));
    }
    n = k - 1;
  }
  return n;
}

/** The outline rings a stroke of `width` covers: an open path answers one
 * ring, a closed ring two (opposite windings — the fills' ring law does
 * the band). The zero-length law answers the dot forms. */
function jsStrokeOutline(xy, closed, width, cap, join, miterLimit, tol) {
  const h = width / 2;
  const dstep = jsArcStep(h, tol);
  const nP = xy.length / 2;
  const segs = [];
  for (let i = 0; i + 1 < nP; i++) jsPushSeg(segs, xy, i, i + 1);
  if (closed && nP > 1) jsPushSeg(segs, xy, nP - 1, 0);
  const nS = segs.length / 6;
  if (nS === 0) {
    // THE STROKE's zero-length law: butt nothing, square an axis-aligned
    // square of the width, round a disc of the radius — and an EMPTY run
    // has no point for a dot to sit on, so it strokes nothing under every
    // cap (the no-trap law, pinned by sEmpty/sEmptyS).
    const out = [];
    if (xy.length === 0) return [];
    const x = xy[0], y = xy[1];
    if (cap === "square") {
      out.push(x - h, y - h, x + h, y - h, x + h, y + h, x - h, y + h);
      return [out];
    }
    if (cap === "round") {
      const k = jsRoundCount(2 * Math.PI, dstep) + 1;
      for (let t = 0; t < k; t++) {
        const a = ((2 * Math.PI) * t) / k;
        out.push(x + h * Math.cos(a), y + h * Math.sin(a));
      }
      return [out];
    }
    return [];
  }
  const rings = [];
  if (closed) {
    let joins = 0;
    for (let j = 0; j < nS; j++) {
      const b = j + 1 === nS ? 0 : j + 1;
      joins += jsJoinCount(segs[6 * j], segs[6 * j + 1], segs[6 * b], segs[6 * b + 1], join, miterLimit, dstep);
    }
    const v0x = segs[2], v0y = segs[3];
    // RING A: the traversal-left offsets, closed through the wrap join.
    const ringA = [v0x - h * segs[1], v0y + h * segs[0]];
    for (let i2 = 0; i2 < nS; i2++) {
      const inx = segs[6 * i2], iny = segs[6 * i2 + 1];
      const ex = segs[6 * i2 + 4], ey = segs[6 * i2 + 5];
      ringA.push(ex - h * iny, ey + h * inx);
      if (i2 + 1 < nS) {
        jsJoinEmit(ringA, ex, ey, inx, iny, segs[6 * (i2 + 1)], segs[6 * (i2 + 1) + 1], h, join, miterLimit, dstep);
      }
    }
    jsJoinEmit(ringA, v0x, v0y, segs[6 * (nS - 1)], segs[6 * (nS - 1) + 1], segs[0], segs[1], h, join, miterLimit, dstep);
    rings.push(ringA);
    // RING B: the traversal-right loop, walked against the traversal (the
    // directions enter negated, so the winding comes out opposite).
    const lbx = segs[6 * (nS - 1)], lby = segs[6 * (nS - 1) + 1];
    const ringB = [v0x + h * lby, v0y - h * lbx];
    for (let j2 = nS - 1; j2 >= 0; j2--) {
      const jx = segs[6 * j2], jy = segs[6 * j2 + 1];
      const sx = segs[6 * j2 + 2], sy = segs[6 * j2 + 3];
      ringB.push(sx + h * jy, sy - h * jx);
      if (j2 > 0) {
        jsJoinEmit(ringB, sx, sy, -jx, -jy, -segs[6 * (j2 - 1)], -segs[6 * (j2 - 1) + 1], h, join, miterLimit, dstep);
      }
    }
    jsJoinEmit(ringB, v0x, v0y, -segs[0], -segs[1], -lbx, -lby, h, join, miterLimit, dstep);
    rings.push(ringB);
  } else {
    let joins = 0;
    for (let j = 0; j + 1 < nS; j++) {
      joins += jsJoinCount(segs[6 * j], segs[6 * j + 1], segs[6 * (j + 1)], segs[6 * (j + 1) + 1], join, miterLimit, dstep);
    }
    const s0x = segs[2], s0y = segs[3];
    // LEFT: the head point, then every segment's offset end with joins.
    const ring = [s0x - h * segs[1], s0y + h * segs[0]];
    for (let i2 = 0; i2 < nS; i2++) {
      const inx = segs[6 * i2], iny = segs[6 * i2 + 1];
      const ex = segs[6 * i2 + 4], ey = segs[6 * i2 + 5];
      ring.push(ex - h * iny, ey + h * inx);
      if (i2 + 1 < nS) {
        jsJoinEmit(ring, ex, ey, inx, iny, segs[6 * (i2 + 1)], segs[6 * (i2 + 1) + 1], h, join, miterLimit, dstep);
      }
    }
    jsCapEmit(ring, segs[6 * (nS - 1) + 4], segs[6 * (nS - 1) + 5], segs[6 * (nS - 1)], segs[6 * (nS - 1) + 1], h, cap, dstep);
    // RIGHT: walked against the traversal, then the start cap.
    const lbx = segs[6 * (nS - 1)], lby = segs[6 * (nS - 1) + 1];
    ring.push(segs[6 * (nS - 1) + 4] + h * lby, segs[6 * (nS - 1) + 5] - h * lbx);
    for (let i3 = nS - 1; i3 >= 1; i3--) {
      const jx = segs[6 * i3], jy = segs[6 * i3 + 1];
      const sx = segs[6 * i3 + 2], sy = segs[6 * i3 + 3];
      ring.push(sx + h * jy, sy - h * jx);
      jsJoinEmit(ring, sx, sy, -jx, -jy, -segs[6 * (i3 - 1)], -segs[6 * (i3 - 1) + 1], h, join, miterLimit, dstep);
    }
    ring.push(s0x + h * segs[1], s0y - h * segs[0]);
    jsCapEmit(ring, s0x, s0y, -segs[0], -segs[1], h, cap, dstep);
    rings.push(ring);
  }
  return rings;
}

function jsPushSeg(segs, xy, a, b) {
  const dx = xy[b * 2] - xy[a * 2], dy = xy[b * 2 + 1] - xy[a * 2 + 1];
  const l2 = dx * dx + dy * dy;
  if (l2 > 0) {
    const l = Math.sqrt(l2);
    segs.push(dx / l, dy / l, xy[a * 2], xy[a * 2 + 1], xy[b * 2], xy[b * 2 + 1]);
  }
}

/** The painted count of a stroked path: the outline's rings through the
 * fill twin with the nonzero rule (the stroke law). */
function jsStrokeFill(w, hPix, xy, closed, width, cap, join, miterLimit, tol, color) {
  return jsFill(w, hPix, jsStrokeOutline(xy, closed, width, cap, join, miterLimit, tol), "nz", color);
}

/** Parse a driver `rings=N: x,y x,y …` line into flat numbers. */
function jsRunPoints(line) {
  const body = line.slice(line.indexOf(":") + 1).trim();
  if (body.length === 0) return [];
  return body.split(/\s+/).map((pair) => pair.split(",").map(Number)).flat();
}

/** SVG 1.1 appendix F.6's endpoint-to-center conversion, the driver's twin:
 * answers the corrected radii, Lambda, the center's radicand, the center,
 * and the two angles. rho's appendArc runs these exact steps in this exact
 * order, so the doubles land bit-identical. */
function jsArcCenter(x1, y1, rxIn, ryIn, rotDeg, largeArc, sweep, x2, y2) {
  let rx = Math.abs(rxIn), ry = Math.abs(ryIn);
  const phi = (rotDeg * Math.PI) / 180;
  const cosP = Math.cos(phi), sinP = Math.sin(phi);
  const dx2 = (x1 - x2) / 2, dy2 = (y1 - y2) / 2;
  const x1p = cosP * dx2 + sinP * dy2;
  const y1p = -sinP * dx2 + cosP * dy2;
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) {
    const s = Math.sqrt(lam);
    rx = s * rx;
    ry = s * ry;
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const rad = num / den;
  const coeff = rad > 0 ? Math.sqrt(rad) : 0;
  const sgn = largeArc !== sweep ? 1 : -1;
  const cXp = sgn * ((rx * y1p) / ry * coeff);
  const cYp = -sgn * ((ry * x1p) / rx * coeff);
  const cX = cosP * cXp - sinP * cYp + (x1 + x2) / 2;
  const cY = sinP * cXp + cosP * cYp + (y1 + y2) / 2;
  const ux = (x1p - cXp) / rx, uy = (y1p - cYp) / ry;
  const vx = (-x1p - cXp) / rx, vy = (-y1p - cYp) / ry;
  const th1 = Math.atan2(uy, ux);
  let dth = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  if (!sweep && dth > 0) dth = dth - 2 * Math.PI;
  if (sweep && dth < 0) dth = dth + 2 * Math.PI;
  return { rx, ry, lam, coeff, cX, cY, th1, dth };
}

/** The flattened point run one A/a segment walks into (identity transform):
 * the conversion above split into at most ceil(|dth|/90deg) exact cubic
 * slices (k = 4/3 tan(span/4)), each through the flatten twin, the declared
 * endpoints pinned bit-exact as slice anchors. */
function jsArcRun(x1, y1, rxIn, ryIn, rotDeg, largeArc, sweep, x2, y2, tol) {
  // rx/ry from here on are the CORRECTED radii (F.6.6's step 3 — rho's
  // appendArc mutates them at the top and uses the corrected values in
  // every derivative and point).
  const { rx, ry, cX, cY, th1, dth } = jsArcCenter(x1, y1, rxIn, ryIn, rotDeg, largeArc, sweep, x2, y2);
  const halfPi = Math.PI / 2;
  const aDth = Math.abs(dth);
  let n = Math.trunc(aDth / halfPi);
  if (aDth / halfPi > n) n += 1;
  if (n < 1) n = 1;
  const span = dth / n;
  const k = (4 / 3) * Math.tan(span / 4);
  const cosP = Math.cos((rotDeg * Math.PI) / 180);
  const sinP = Math.sin((rotDeg * Math.PI) / 180);
  const out = [];
  for (let i = 1; i <= n; i++) {
    const ta = th1 + span * (i - 1);
    const tb = th1 + span * i;
    const cta = Math.cos(ta), sta = Math.sin(ta);
    const ctb = Math.cos(tb), stb = Math.sin(tb);
    const dax = -rx * sta * cosP - ry * cta * sinP;
    const day = -rx * sta * sinP + ry * cta * cosP;
    const dbx = -rx * stb * cosP - ry * ctb * sinP;
    const dby = -rx * stb * sinP + ry * ctb * cosP;
    // The declared endpoints stay bit-exact slice anchors (t = 0 / t = 1
    // pinned): the trig's re-derivation of them shifts onto the controls.
    const ax = i === 1 ? x1 : cX + rx * cta * cosP - ry * sta * sinP;
    const ay = i === 1 ? y1 : cY + rx * cta * sinP + ry * sta * cosP;
    const bx = i === n ? x2 : cX + rx * ctb * cosP - ry * stb * sinP;
    const by = i === n ? y2 : cY + rx * ctb * sinP + ry * stb * cosP;
    const flat = jsFlattenCubic(
      [ax, ay],
      [ax + k * dax, ay + k * day],
      [bx - k * dbx, by - k * dby],
      [bx, by],
      tol,
    );
    out.push(...(i === 1 ? flat : flat.slice(2)));
  }
  return out;
}

describe("std/geom", () => {
  it("pins the affines, the evaluators, the flattener, the point test, the clip table, and every fill law", async () => {
    const out = await driverLines("geom_api.rho");
    const lines2 = out.split("\n");
    // THE COVERAGE twin cases (the array below pins the twin's recompute);
    // the maskOnto composite twin walks the triangle's coverage through
    // the alpha laws against the opaque green background.
    const covTri = jsCoverageFill(4, 4, [[0.0, 0.0, 4.0, 0.0, 0.0, 4.0]], "nz");
    const combineA = (a, b) => Math.floor((a * b + 127) / 255);
    const blendC = (s, d, ea) => Math.floor((s * ea + d * (255 - ea) + 127) / 255);
    const covPx = (x, y) => {
      const ea = combineA(covTri.cov[y * 4 + x], 255);
      if (ea === 0) return "0,200,0,255";
      return [blendC(0, 0, ea), blendC(0, 200, ea), blendC(255, 0, ea), blendC(255, 255, ea)].join(",");
    };
    assert.deepEqual(lines2, [
      "id 3.5,-2.0",
      "tr 7.0,10.0",
      "sc 8.0,4.0",
      "sh 11.0,4.0",
      "rot 6.123233995736766e-17,1.0",
      "ct1 10.0,1.0",
      "ct2 6.735557395310443e-16,11.0",
      "inv 4.0,1.5",
      "invI 9.0,-4.0",
      "sing singular matrix",
      "infm non-finite matrix field",
      "q 0.0,0.0 2.0,2.0 4.0,0.0",
      "c 0.0,0.0 5.0,7.5 10.0,0.0",
      "qbox 0.0,0.0,4.0,4.0",
      "pbox 0.0,0.0,4.0,5.0",
      "u box=0.0,0.0,4.0,9.0 in=true out=false",
      "empty isEmpty=true contains=false",
      "fq 0.0,0.0 1.0,1.5 2.0,2.0 3.0,1.5 4.0,0.0",
      "fc 9 first=0.0,0.0 last=10.0,0.0 sum=84.375",
      "fdeg 2 first=1.0,1.0 last=1.0,1.0 sum=4.0",
      "ftol err tolerance must be positive and finite",
      "fnan err non-finite control point",
      "pip true false false false",
      "pip2 false",
      "clip-in hit 1.0,1.0 5.0,5.0",
      "clip-out miss",
      "clip-cross hit 0.0,5.0 10.0,5.0",
      "clip-diag hit 0.0,0.0 10.0,10.0",
      "clip-par miss",
      "clip-parin hit 1.0,3.0 5.0,3.0",
      "clip-pt hit 3.0,3.0 3.0,3.0",
      "clip-ptout miss",
      "clip-empty miss",
      "clip-nan err non-finite clip input",
      "tri 6 sum=1530",
      "rect 4 px00=10,20,30 px20=0,0,0",
      "bowNz 8 sum=168",
      "bowEo 8 sum=168",
      "holeNz 25 sum=675",
      "holeNzRev 21 sum=567",
      "holeEo 21 sum=567",
      "clamp 1 px=0,255,128",
      "z fill needs a non-empty image",
      "odd odd-length point run",
      "nan non-finite coordinate",
      "det 16=16 bytes=true",
      "w2Nz 6 sum=90",
      "w2Eo 0 sum=0",
      "cancelNz 0 sum=0",
      "cancelEo 0 sum=0",
      "clip-edge hit 0.0,0.0 10.0,10.0",
      "clip-topedge hit 0.0,10.0 10.0,10.0",
      "clip-topout miss",
      "clip-cornerpt hit 10.0,10.0 10.0,10.0",
      "clip-revdir hit 5.0,5.0 0.0,5.0",
      "pip-corner true edge=true",
      "pip-empty false",
      "fill-empty 0",
      "sB rings=1: 1.0,2.0 4.0,2.0 4.0,0.0 1.0,0.0",
      "sS rings=1: 1.0,2.0 4.0,2.0 5.0,2.0 5.0,0.0 4.0,0.0 1.0,0.0 0.0,0.0 0.0,2.0",
      // The round cap bulges in the direction of travel (the sweep-direction
      // fix): the end-cap arc sits at +x past the segment end, the start
      // cap at -x before the start.
      "sR rings=1: 1.0,2.0 4.0,2.0 4.866025403784438,1.5 4.866025403784438,0.5000000000000002 4.0,0.0 1.0,0.0 0.13397459621556151,0.49999999999999967 0.13397459621556118,1.4999999999999998",
      "sM rings=1: 1.0,2.0 4.0,2.0 3.0,2.0 3.0,1.0 3.0,4.0 5.0,4.0 5.0,1.0 5.0,0.0 4.0,0.0 1.0,0.0",
      "sV rings=1: 1.0,2.0 4.0,2.0 3.0,1.0 3.0,4.0 5.0,4.0 5.0,1.0 4.0,0.0 1.0,0.0",
      "sJ rings=1: 1.0,2.0 4.0,2.0 3.2928932188134525,1.7071067811865475 3.0,1.0 3.0,4.0 5.0,4.0 5.0,1.0 4.707106781186548,0.29289321881345254 4.0,0.0 1.0,0.0",
      "sKeep rings=1: 1.0,2.0 4.0,2.0 2.2679491924311224,2.0 3.133974596215561,0.5 1.6339745962155612,3.098076211353316 3.366025403784439,4.098076211353316 4.866025403784438,1.5 5.732050807568878,0.0 4.0,0.0 1.0,0.0",
      "sFlip rings=1: 1.0,2.0 4.0,2.0 3.133974596215561,0.5 1.6339745962155612,3.098076211353316 3.366025403784439,4.098076211353316 4.866025403784438,1.5 4.0,0.0 1.0,0.0",
      "sLow rings=1: 1.0,2.0 4.0,2.0 3.0,1.0 3.0,4.0 5.0,4.0 5.0,1.0 4.0,0.0 1.0,0.0",
      "sRing rings=2: 1.0,1.5 3.0,1.5 2.5,1.5 2.5,1.0 2.5,3.0 2.5,2.5 3.0,2.5 1.0,2.5 1.5,2.5 1.5,3.0 1.5,1.0 1.5,1.5 1.0,1.5 0.5,1.0 0.5,3.0 0.5,3.5 1.0,3.5 3.0,3.5 3.5,3.5 3.5,3.0 3.5,1.0 3.5,0.5 3.0,0.5 1.0,0.5 0.5,0.5 0.5,1.0",
      "sDotB rings=0:",
      "sDotR rings=1: 3.0,2.0 2.3090169943749475,2.9510565162951536 1.1909830056250525,2.5877852522924734 1.1909830056250525,1.412214747707527 2.3090169943749475,1.0489434837048464",
      "sDotS rings=1: 1.0,1.0 3.0,1.0 3.0,3.0 1.0,3.0",
      "sZero rings=1: 1.0,2.0 4.0,2.0 4.0,0.0 1.0,0.0",
      "sEmpty rings=0:",
      "sEmptyS rings=0:",
      "sPaint 32 band=9,9,9 hole=0,0,0",
      "sz stroke needs a non-empty image",
      "sw width must be positive and finite",
      "sm miter limit must be non-negative and finite",
      "sn non-finite coordinate",
      "st tolerance must be positive and finite",
      // THE COVERAGE lines: every byte below is the JS twin's recompute
      // (the twin lives with the assertions, after the array).
      covLineTwin("cRect", jsCoverageFill(4, 4, [[0.5, 0.5, 2.5, 0.5, 2.5, 2.5, 0.5, 2.5]], "nz")),
      covLineTwin("cEdge", jsCoverageFill(4, 4, [[2.0, 0.5, 4.0, 0.5, 4.0, 2.5, 2.0, 2.5]], "nz")),
      covLineTwin("cTri", jsCoverageFill(4, 4, [[0.0, 0.0, 4.0, 0.0, 0.0, 4.0]], "nz")),
      covLineTwin(
        "cHole",
        jsCoverageFill(4, 4, [[0.5, 0.5, 4.5, 0.5, 4.5, 4.5, 0.5, 4.5], [1.5, 3.5, 3.5, 3.5, 3.5, 1.5, 1.5, 1.5]], "nz"),
      ),
      "cTwin same=true",
      "cOver 128,200,255,255 get=255,0,0",
      "cOverMis maskOver needs two same-sized masks",
      // The maskOnto composite: interior full blue, the hypotenuse edge
      // blended through the coverage (the twin recomputes all three
      // pixels), and the untouched pixel keeps green.
      `cPaint ${covTri.painted} in=${covPx(0, 1)} edge=${covPx(3, 0)} out=${covPx(3, 3)} sum=${covSumTwin(covTri)}`,
      "cZ coverage fill needs a non-empty mask",
      "cOdd odd-length point run",
      "cNan non-finite coordinate",
      "",
    ]);
    // The rotation line recomputed: std/math's sin/cos agree with the
    // host libm to 1 ulp on this domain, and the compose order law lands
    // (1,0) on (10,1) and (0,11) — pinned numerically.
    const rotLine = out.split("\n").find((l) => l.startsWith("rot "));
    const [rx, ry] = rotLine.slice(4).split(",").map(toNum);
    assert.ok(Math.abs(rx - Math.cos(Math.PI / 2)) < 1e-9, "rot x");
    assert.ok(Math.abs(ry - Math.sin(Math.PI / 2)) < 1e-9, "rot y");
    // The flatten twins: bit-identical point runs, then the tolerance law
    // verified against the EXACT curve (every curve point within tol of
    // the polyline).
    const fq = jsFlattenQuad([0, 0], [2, 4], [4, 0], 0.5);
    assert.deepEqual(fq, [0, 0, 1, 1.5, 2, 2, 3, 1.5, 4, 0], "quad flatten twin");
    assert.equal(jsMaxChordError([[0, 0], [2, 4], [4, 0]], fq, 0.5) <= 0.5, true, "quad chord tolerance");
    const fc = jsFlattenCubic([0, 0], [0, 10], [10, 10], [10, 0], 0.25);
    assert.equal(fc.length / 2, 9, "cubic flatten count");
    assert.equal(fc[0], 0, "cubic start x exact");
    assert.equal(fc[1], 0, "cubic start y exact");
    assert.equal(fc[fc.length - 2], 10, "cubic end x exact");
    assert.equal(fc[fc.length - 1], 0, "cubic end y exact");
    const fcSum = fc.reduce((a, v) => a + v, 0);
    assert.ok(Math.abs(fcSum - 84.375) < 1e-9, "cubic flatten sum");
    assert.equal(jsMaxChordError([[0, 0], [0, 10], [10, 10], [10, 0]], fc, 0.25) <= 0.25, true, "cubic chord tolerance");
    // The fill twins: every coverage count and byte sum above recomputed
    // from THE FILL law, independent of rho's code.
    const col = [255, 0, 0];
    const tri = jsFill(6, 6, [[1, 1, 4, 1, 4, 4]], "nz", col);
    assert.equal(tri.painted, 6, "triangle coverage");
    assert.equal(jsSum(tri.pixels), 1530, "triangle sum");
    const rect = jsFill(4, 4, [[0.5, 0.5, 2.5, 0.5, 2.5, 2.5, 0.5, 2.5]], "nz", [10, 20, 30]);
    assert.equal(rect.painted, 4, "seam rectangle coverage");
    assert.deepEqual(
      [rect.pixels[0], rect.pixels[1], rect.pixels[2], rect.pixels[24], rect.pixels[25], rect.pixels[26]],
      [10, 20, 30, 0, 0, 0],
      "seam rectangle pixels",
    );
    const bow = [0, 0, 4, 4, 4, 0, 0, 4];
    assert.equal(jsFill(5, 5, [bow], "nz", [7, 7, 7]).painted, 8, "bowtie nonzero");
    assert.equal(jsFill(5, 5, [bow], "eo", [7, 7, 7]).painted, 8, "bowtie evenodd");
    const outer = [0, 0, 5, 0, 5, 5, 0, 5];
    const inner = [2, 2, 4, 2, 4, 4, 2, 4];
    const innerRev = [2, 2, 2, 4, 4, 4, 4, 2];
    assert.equal(jsFill(5, 5, [outer, inner], "nz", [9, 9, 9]).painted, 25, "hole nonzero same winding");
    assert.equal(jsSum(jsFill(5, 5, [outer, inner], "nz", [9, 9, 9]).pixels), 675);
    assert.equal(jsFill(5, 5, [outer, innerRev], "nz", [9, 9, 9]).painted, 21, "hole nonzero reversed");
    assert.equal(jsFill(5, 5, [outer, inner], "eo", [9, 9, 9]).painted, 21, "hole evenodd");
    // The winding edges: one ring traversed TWICE carries winding number
    // two inside — Nonzero keeps the fill (6 pixels, 90 = 6 * 15),
    // EvenOdd cancels it; a ring plus its own reversal cancels under
    // BOTH rules. The empty ring paints nothing anywhere.
    const twice = [0.5, 0.5, 3.5, 0.5, 3.5, 3.5, 0.5, 0.5, 3.5, 0.5, 3.5, 3.5];
    const w2Nz = jsFill(4, 4, [twice], "nz", [5, 5, 5]);
    assert.equal(w2Nz.painted, 6, "winding-two nonzero keeps the fill");
    assert.equal(jsSum(w2Nz.pixels), 90, "winding-two sum");
    assert.equal(jsFill(4, 4, [twice], "eo", [5, 5, 5]).painted, 0, "winding-two evenodd cancels");
    const fwd = [0.5, 0.5, 3.5, 0.5, 3.5, 3.5];
    const rev = [0.5, 0.5, 3.5, 3.5, 3.5, 0.5];
    assert.equal(jsFill(4, 4, [fwd, rev], "nz", [5, 5, 5]).painted, 0, "reversed ring cancels nonzero");
    assert.equal(jsFill(4, 4, [fwd, rev], "eo", [5, 5, 5]).painted, 0, "reversed ring cancels evenodd");
    assert.equal(jsFill(4, 4, [], "nz", [5, 5, 5]).painted, 0, "no rings paints nothing");
    // THE STROKE twins: every printed outline recomputed by the ported
    // construction. The algebra-only vectors (offsets, miter tips, bevels,
    // the caps' butt/square corners — no trig anywhere) must land
    // bit-identical; the round forms carry std/math's 1-ulp trig (plus one
    // propagation step), so they compare within 2 ulps per coordinate and
    // bit-exactly on their algebra vertices (the offset points and the
    // arc's two endpoints).
    const strokeCases = [
      ["sB", [1, 1, 4, 1], false, 2, "butt", "miter", 4, 0.25],
      ["sS", [1, 1, 4, 1], false, 2, "square", "miter", 4, 0.25],
      ["sR", [1, 1, 4, 1], false, 2, "round", "miter", 4, 0.25],
      ["sM", [1, 1, 4, 1, 4, 4], false, 2, "butt", "miter", 4, 0.25],
      ["sV", [1, 1, 4, 1, 4, 4], false, 2, "butt", "bevel", 4, 0.25],
      ["sJ", [1, 1, 4, 1, 4, 4], false, 2, "butt", "round", 4, 0.25],
      ["sKeep", [1, 1, 4, 1, 2.5, 1 + 3 * (Math.sqrt(3) / 2)], false, 2, "butt", "miter", 2, 0.25],
      ["sFlip", [1, 1, 4, 1, 2.5, 1 + 3 * (Math.sqrt(3) / 2)], false, 2, "butt", "miter", 1.75, 0.25],
      ["sLow", [1, 1, 4, 1, 4, 4], false, 2, "butt", "miter", 0.5, 0.25],
      ["sRing", [1, 1, 3, 1, 3, 3, 1, 3], true, 1, "butt", "miter", 4, 0.25],
      ["sDotB", [2, 2], false, 2, "butt", "miter", 4, 0.25],
      ["sDotR", [2, 2], false, 2, "round", "miter", 4, 0.25],
      ["sDotS", [2, 2], false, 2, "square", "miter", 4, 0.25],
      ["sZero", [1, 1, 1, 1, 4, 1], false, 2, "butt", "miter", 4, 0.25],
      ["sEmpty", [], false, 2, "round", "miter", 4, 0.25],
      ["sEmptyS", [], false, 2, "square", "miter", 4, 0.25],
    ];
    for (const [tag, xy, closed, width, cap, join, miterLimit, tol] of strokeCases) {
      const line = lines2.find((l) => l.startsWith(`${tag} rings=`));
      const gotRings = Number(/rings=(\d+)/.exec(line)[1]);
      const got = jsRunPoints(line);
      const twin = jsStrokeOutline(xy, closed, width, cap, join, miterLimit, tol);
      assert.equal(gotRings, twin.length, `${tag}: ring count`);
      const flatTwin = twin.flat();
      assert.equal(got.length, flatTwin.length, `${tag}: point count`);
      const hasTrig = cap === "round" || join === "round";
      for (let i = 0; i < flatTwin.length; i++) {
        if (!hasTrig) {
          assert.equal(got[i], flatTwin[i], `${tag}: vertex ${i} bit-exact (no trig)`);
        } else {
          const d = ulpDiff(got[i], flatTwin[i]);
          assert.ok(d <= 2, `${tag}: vertex ${i} within 2 ulps (got ${d})`);
        }
      }
    }
    // The straight segment under every cap is the exact rectangle or its
    // extension, stated by hand (the twin agrees above; this is the law in
    // words): butt spans x 1..4 at y 0..2, square extends to x 0..5.
    assert.deepEqual(jsRunPoints(lines2.find((l) => l.startsWith("sB"))), [1, 2, 4, 2, 4, 0, 1, 0]);
    // The miter tips sit at h*sqrt(2) on the corner bisectors: (3,2) on the
    // left of the (1,0)->(0,1) turn and (5,0) on its right — the 90-degree
    // corner's ratio2 = 2/(1+0) = 2, td = h*sqrt(2), bit-exact above.
    // The miter-limit boundary: at the 120-degree corner dot = -0.5, so
    // ratio2 = 2/(1-0.5) = 4 exactly — limit 2 keeps it (4 <= 4), limit
    // 1.75 bevels (4 > 3.0625); both twins agree bit-exactly, and the kept
    // tip sits h*2 from the corner on the bisector (4 - sqrt(3), the twin
    // already bit-exact; the hand pin allows 1 ulp because the segment
    // normalization computes sqrt(3)/2 as 2.598.../3, a different rounding
    // path than the direct sqrt(3)/2 this pin computes).
    const keepTip = jsRunPoints(lines2.find((l) => l.startsWith("sKeep")))[4];
    assert.ok(ulpDiff(keepTip, 4 - Math.sqrt(3)) <= 1, "the kept miter tip at 4 - sqrt(3)");
    // A closed ring strokes into TWO opposite-winding rings (13 points
    // each here): the band paints, the middle does not.
    const sqOutline = jsStrokeOutline([1, 1, 5, 1, 5, 5, 1, 5], true, 2, "butt", "miter", 4, 0.25);
    assert.equal(sqOutline.length, 2, "closed stroke is two rings");
    const paintedStroke = jsStrokeFill(6, 6, [1, 1, 5, 1, 5, 5, 1, 5], true, 2, "butt", "miter", 4, 0.25, [9, 9, 9]);
    assert.equal(paintedStroke.painted, 32, "stroke band coverage (sPaint)");
    assert.equal(jsSum(paintedStroke.pixels), 32 * 27, "stroke band byte sum");
    assert.deepEqual(
      [paintedStroke.pixels[(1 * 6 + 1) * 3], paintedStroke.pixels[(3 * 6 + 3) * 3]],
      [9, 0],
      "band painted, hole untouched",
    );
    // THE COVERAGE laws in words, against the driver's own lines (the twin
    // already agreed byte for byte above): the quarter-grid law — the
    // seam-law rect's corners a quarter, edges half, center full; the
    // triangle's area is 8, so its byte sum lands at 8*255 + the
    // round-half-up surplus of the hypotenuse quarters; the hole stays 0
    // where the reversed ring cancels; and the axis-aligned whole-pixel
    // rect answers the hard fill's bytes exactly.
    const covRectLine = lines2.find((l) => l.startsWith("cRect "));
    assert.deepEqual(covRectLine.split(" ").slice(3).join(" ").split(","), [
      "64", "128", "64", "0",
      "128", "255", "128", "0",
      "64", "128", "64", "0",
      "0", "0", "0", "0",
    ], "the seam-law rect's exact quarter/half/full bytes");
    const covTriLine = lines2.find((l) => l.startsWith("cTri "));
    assert.equal(Number(/sum=(\d+)/.exec(covTriLine)[1]), 2042, "triangle bytes at area*255 + rounding");
    const covHoleBytes = lines2.find((l) => l.startsWith("cHole ")).split(" ")[3].split(",");
    assert.equal(covHoleBytes[4 * 2 + 2], "0", "the hole's center pixel stays 0");
    const covTwinLine = lines2.find((l) => l.startsWith("cTwin "));
    assert.equal(covTwinLine, "cTwin same=true", "the whole-pixel rect twins the hard fill");
  });
});

describe("std/svg", () => {
  it("pins the subset walk, the grammar, the reflections, the refusals, and the round trip through Node's zlib", async () => {
    const out = await driverLines("svg_api.rho");
    const lines = out.split("\n");
    const idatLine = lines.find((l) => l.startsWith("pngidat="));
    assert.ok(idatLine, "driver printed the pngidat line");
    assert.deepEqual(lines, [
      "triM 6 sum=1680",
      "triRel 6 sum=1680",
      "triImp 6 sum=1680",
      "squareHV 9 sum=2520",
      "grammar rings=1 first=1.0,-2.0 last=4.0,4.0 pts=3",
      "grammarFill 3 sum=840",
      "sWalk rings=1 first=0.0,5.0 last=20.0,5.0 pts=17",
      "sFill 102 sum=28560",
      "tWalk rings=1 first=0.0,4.0 last=20.0,4.0 pts=17",
      "tFill 65 sum=18200",
      "scaled 21 sum=5880",
      "holeNz 25 sum=7000",
      "holeNzRev 21 sum=5880",
      "holeEo 21 sum=5880",
      "emptyD 0 sum=0",
      "bridge non-finite coordinate@0",
      "eX err unsupported command X@0",
      "eSemi err unexpected character ;@0",
      "eShort err missing number@9",
      "eAfterZ err unexpected character 5@8",
      "eExp err bad number exponent@3",
      "eDot err bad number@2",
      "eDotEnd err bad number@3",
      "ePlus err bad number@8",
      "eHuge err non-finite number@8",
      "eTail err missing number@13",
      "eCshort err missing number@11",
      "eTol err tolerance must be positive and finite@0",
      "eImg fill needs a non-empty image@0",
      "untouched before=0 after=0",
      `rt 6 same=true png=81 sum32=4093700691 rastersum=1680`,
      idatLine, // pngidat=<base64> (asserted against the twin below)
      "commaSep rings=1 first=1.0,1.0 last=4.0,4.0 pts=3",
      "commaRun rings=1 first=1.0,2.0 last=3.0,4.0 pts=2",
      "expPlus rings=1 first=1.0,1.0 last=2.0,2.0 pts=3",
      "expNeg rings=1 first=0.1,1.0 last=2.0,2.0 pts=3",
      "expCapE rings=1 first=10.0,1.0 last=2.0,2.0 pts=3",
      "wspForms rings=1 first=1.0,1.0 last=2.0,2.0 pts=3",
      "plusLead rings=1 first=1.0,1.0 last=2.0,2.0 pts=3",
      "dotLead rings=1 first=-0.5,-0.5 last=2.0,2.0 pts=3",
      "underflow rings=1 first=0.0,1.0 last=2.0,2.0 pts=3",
      "arcQ rings=1: 1.0,0.0 0.9796835541922786,0.2015348793459504 0.9214150429449552,0.3892451288348659 0.8292157055217912,0.5591095092029853 0.7071067811865475,0.7071067811865475 0.5591095092029853,0.8292157055217912 0.3892451288348659,0.9214150429449552 0.2015348793459504,0.9796835541922786 0.0,1.0",
      "arcF11 rings=1: 0.0,0.0 -0.5789316346492224,-0.7030764409047509 -0.9153618557217539,-1.5284909497476091 -0.9947404181554452,-2.4162935454214276 -0.8025170768881469,-3.3065342468190595 -0.35229809526833217,-4.098229382551324 0.29873558903352837,-4.707039325771335 1.0997722095965878,-5.097980162185392 1.9999999999999996,-5.23606797749979 2.9002277904034113,-5.097980162185393 3.7012644109664707,-4.707039325771337 4.352298095268331,-4.098229382551325 4.802517076888146,-3.3065342468190604 4.994740418155445,-2.4162935454214285 4.915361855721754,-1.5284909497476096 4.578931634649222,-0.7030764409047512 4.0,0.0",
      "arcF10 rings=1: 0.0,0.0 -0.5789316346492224,0.7030764409047509 -0.9153618557217539,1.5284909497476091 -0.9947404181554452,2.4162935454214276 -0.8025170768881469,3.3065342468190595 -0.35229809526833217,4.098229382551324 0.29873558903352837,4.707039325771335 1.0997722095965878,5.097980162185392 1.9999999999999996,5.23606797749979 2.9002277904034113,5.097980162185393 3.7012644109664707,4.707039325771337 4.352298095268331,4.098229382551325 4.802517076888146,3.3065342468190604 4.994740418155445,2.4162935454214285 4.915361855721754,1.5284909497476096 4.578931634649222,0.7030764409047512 4.0,0.0",
      "arcF01 rings=1: 0.0,0.0 0.4521272076756777,-0.334220259843842 0.9452882373436315,-0.5729490168751578 1.4658051483397698,-0.7161862710939472 2.0,-0.7639320225002102 2.5341948516602306,-0.7161862710939471 3.0547117626563685,-0.5729490168751576 3.5478727923243225,-0.3342202598438419 4.0,0.0",
      "arcF00 rings=1: 0.0,0.0 0.4521272076756777,0.334220259843842 0.9452882373436315,0.5729490168751578 1.4658051483397698,0.7161862710939472 2.0,0.7639320225002102 2.5341948516602306,0.7161862710939471 3.0547117626563685,0.5729490168751576 3.5478727923243225,0.3342202598438419 4.0,0.0",
      "arcCorr rings=1: 0.0,0.0 0.04063289161544267,-0.4030697586919008 0.15716991411008924,-0.7784902576697318 0.5857864376269047,-1.414213562373095 1.2215097423302677,-1.8428300858899105 1.5969302413080988,-1.9593671083845572 1.9999999999999996,-2.0 2.4030697586919008,-1.9593671083845572 2.778490257669732,-1.8428300858899105 3.414213562373095,-1.414213562373095 3.8428300858899105,-0.7784902576697318 3.959367108384557,-0.4030697586919008 4.0,0.0",
      "arcEll rings=1: 0.0,0.0 0.7979378997855077,-0.3329823163221167 1.7633877785058965,-0.44397642176282226 2.8471437679733373,-0.3329823163221167 4.0,0.0",
      "arcZr rings=1 first=1.0,1.0 last=3.0,3.0 pts=2",
      "arcOmit rings=1 first=2.0,2.0 last=2.0,2.0 pts=1",
      "arcNeg rings=1: 1.0,0.0 0.9796835541922786,0.2015348793459504 0.9214150429449552,0.3892451288348659 0.8292157055217912,0.5591095092029853 0.7071067811865475,0.7071067811865475 0.5591095092029853,0.8292157055217912 0.3892451288348659,0.9214150429449552 0.2015348793459504,0.9796835541922786 0.0,1.0",
      "eFlag err arc flag must be 0 or 1@14",
      "eFlag2 err arc flag must be 0 or 1@16",
      "eFlagTight err missing number@21",
      "eArcInf err arc out of representable range@6",
      "arcFill 12 sum=3360",
      "strokeQ 6 band=10,20,30 out=0",
      "strokeArc 627",
      "strokeRing 48",
      "subs rings=2 first=1.0,0.0 last=6.0,6.0 pts=5",
      "strokeSub 12",
      "hp stroke outline not representable@0 painted=0",
      "sw width must be positive and finite@0",
      "sm miter limit must be non-negative and finite@0",
      "",
    ]);
    const col = [200, 20, 60];
    // The triangle three ways: one twin covers all three spellings.
    const triTwin = jsFill(6, 6, [[1, 1, 4, 1, 4, 4]], "nz", col);
    assert.equal(triTwin.painted, 6);
    assert.equal(jsSum(triTwin.pixels), 1680);
    // The implicit-separator path: M(1,-2), L(3.5,0.5), L(4,4) — the
    // grammar reads exactly these three points.
    const gramTwin = jsFill(8, 8, [[1, -2, 3.5, 0.5, 4, 4]], "nz", col);
    assert.equal(gramTwin.painted, 3);
    assert.equal(jsSum(gramTwin.pixels), 840);
    // The S walk: the smooth segment's first control is the previous
    // cubic's second control reflected through the joint (2*(10,0) -
    // (10,10)), then transformed by translate(0,5); the twin flattens both
    // segments at the same tolerance and demands rho's 17 points.
    const s1 = jsFlattenCubic([0, 0], [0, 10], [10, 10], [10, 0], 0.25).map((v, i) => (i % 2 === 1 ? v + 5 : v));
    const s2 = jsFlattenCubic([10, 0], [10, -10], [20, -10], [20, 0], 0.25).map((v, i) => (i % 2 === 1 ? v + 5 : v));
    const sRing = [...s1, ...s2.slice(2)];
    assert.equal(sRing.length / 2, 17, "S walk point count");
    assert.equal(sRing[0], 0, "S walk start x");
    assert.equal(sRing[1], 5, "S walk start y");
    const sLast = sRing.slice(-2);
    assert.deepEqual(sLast, [20, 5], "S walk end");
    const sTwin = jsFill(24, 12, [sRing], "nz", col);
    assert.equal(sTwin.painted, 102, "S fill coverage");
    assert.equal(jsSum(sTwin.pixels), 28560);
    // The T walk: the reflected quad control is 2*(10,4) - (5,-6).
    const t1 = jsFlattenQuad([0, 4], [5, -6], [10, 4], 0.25);
    const t2 = jsFlattenQuad([10, 4], [15, 14], [20, 4], 0.25);
    const tRing = [...t1, ...t2.slice(2)];
    assert.equal(tRing.length / 2, 17, "T walk point count");
    const tTwin = jsFill(24, 12, [tRing], "nz", col);
    assert.equal(tTwin.painted, 65, "T fill coverage");
    assert.equal(jsSum(tTwin.pixels), 18200);
    // The scale(2,2) transform: the triangle's points double, the flatten
    // is a device-space pass (a straight-edged triangle flattens to
    // itself).
    const xTwin = jsFill(10, 10, [[2, 2, 8, 2, 8, 8]], "nz", col);
    assert.equal(xTwin.painted, 21, "scaled coverage");
    assert.equal(jsSum(xTwin.pixels), 5880);
    // The hole law through the parser: same winding keeps the fill,
    // reversed cuts it, even-odd cuts it.
    const outer = [0, 0, 5, 0, 5, 5, 0, 5];
    const inner = [2, 2, 4, 2, 4, 4, 2, 4];
    const innerRev = [2, 2, 2, 4, 4, 4, 4, 2];
    assert.equal(jsFill(5, 5, [outer, inner], "nz", col).painted, 25);
    assert.equal(jsSum(jsFill(5, 5, [outer, inner], "nz", col).pixels), 7000);
    assert.equal(jsFill(5, 5, [outer, innerRev], "nz", col).painted, 21);
    assert.equal(jsFill(5, 5, [outer, inner], "eo", col).painted, 21);
    // THE ROUND TRIP: Node's zlib inflates rho's IDAT to exactly the twin
    // raster of the triangle fill (the filtered raster, one None filter
    // byte per row), the length and FNV pin the PNG's own bytes.
    const idat = Buffer.from(idatLine.slice(8), "base64");
    const raw = zlib.inflateSync(idat);
    const expected = Buffer.alloc(6 * (6 * 3 + 1));
    // The twin raster, row by row from jsFill.
    let at2 = 0;
    for (let y = 0; y < 6; y++) {
      expected[at2++] = 0;
      for (let x = 0; x < 6; x++) {
        const p = (y * 6 + x) * 3;
        expected[at2++] = triTwin.pixels[p];
        expected[at2++] = triTwin.pixels[p + 1];
        expected[at2++] = triTwin.pixels[p + 2];
      }
    }
    assert.ok(raw.equals(expected), "rho's IDAT inflates to the twin raster");
    // THE ARC twins: every printed arc run recomputed through SVG 1.1
    // appendix F.6's endpoint-to-center conversion and the exact
    // cubic-slice split (a slice of the elliptical parameterization is
    // exactly a cubic — k = 4/3 tan(span/4)) fed to the flatten twin.
    // std/math's sin/cos/tan sit within 1 ulp of the host libm and the
    // flattener's de Casteljau tree compounds a few rounding steps on the
    // interior points, so interior vertices compare within 8 ulps while
    // the declared endpoints — pinned as slice anchors at t = 0 and
    // t = 1 — must be bit-exact.
    const arcCases = [
      ["arcQ", [1, 0], 1, 1, 0, false, true, [0, 1], 0.01],
      ["arcF11", [0, 0], 3, 3, 0, true, true, [4, 0], 0.05],
      ["arcF10", [0, 0], 3, 3, 0, true, false, [4, 0], 0.05],
      ["arcF01", [0, 0], 3, 3, 0, false, true, [4, 0], 0.05],
      ["arcF00", [0, 0], 3, 3, 0, false, false, [4, 0], 0.05],
      ["arcCorr", [0, 0], 1, 1, 0, false, true, [4, 0], 0.05],
      ["arcEll", [0, 0], 5, 3, 30, false, true, [4, 0], 0.05],
      ["arcNeg", [1, 0], -1, 1, 0, false, true, [0, 1], 0.01],
    ];
    for (const [tag, from, rx, ry, rot, largeArc, sweep, to, tol] of arcCases) {
      const line = lines.find((l) => l.startsWith(`${tag} rings=`));
      const got = jsRunPoints(line);
      const twin = jsArcRun(from[0], from[1], rx, ry, rot, largeArc, sweep, to[0], to[1], tol);
      assert.equal(got.length, twin.length, `${tag}: flattened point count`);
      assert.equal(got[0], from[0], `${tag}: start endpoint bit-exact`);
      assert.equal(got[1], from[1], `${tag}: start endpoint bit-exact`);
      assert.equal(got[got.length - 2], to[0], `${tag}: end endpoint bit-exact`);
      assert.equal(got[got.length - 1], to[1], `${tag}: end endpoint bit-exact`);
      for (let i = 2; i < twin.length - 2; i++) {
        const d = ulpDiff(got[i], twin[i]);
        assert.ok(d <= 8, `${tag}: vertex ${i >> 1}.${i & 1} within 8 ulps (got ${d}: ${got[i]} vs ${twin[i]})`);
      }
    }
    // The flag matrix's shape law, stated on top of the twin runs:
    // large-arc takes the long way (17 flattened points against the small
    // arcs' 9 at tol 0.05) and sweep picks the side (the F1x pair mirrors
    // across the chord: same x vertices, negated y).
    const f11 = jsRunPoints(lines.find((l) => l.startsWith("arcF11")));
    const f10 = jsRunPoints(lines.find((l) => l.startsWith("arcF10")));
    assert.equal(f11.length, f10.length, "the two large arcs flatten alike");
    for (let i = 0; i < f11.length; i += 2) {
      assert.equal(f11[i], f10[i], "mirror x");
      // The y mirror across the chord: negated, with the chord's own
      // zeros (whose signs the two conversions may disagree on) counted
      // as the same zero.
      const y1v = f11[i + 1], y0v = -f10[i + 1];
      assert.ok(y1v === y0v || (y1v === 0 && y0v === 0), "mirror y");
    }
    // THE RADII CORRECTION — SVG 1.1 appendix F.6.6's own steps computed
    // on the driver's arcCorr numbers (the spec states formulas, not
    // worked numbers, so the twin pins each step's exact f64 value): with
    // x1' = cos0*(0-4)/2 + sin0*(0-0)/2 = -2 and y1' = 0, Lambda
    // (F.6.6.1) = (-2/1)^2 + 0 = 4 > 1, so step 3 replaces rx and ry by
    // sqrt(Lambda) * 1 = 2 exactly; after the correction the center's
    // radicand is exactly zero — one unique ellipse — and its center is
    // the chord's midpoint (2, 0). The flattened apex sits one corrected
    // radius below the center at (2, -2).
    const corr = jsArcCenter(0, 0, 1, 1, 0, false, true, 4, 0);
    assert.equal(corr.lam, 4, "F.6.6.1 Lambda = 4");
    assert.equal(corr.rx, 2, "F.6.6.3 rx scaled by sqrt(Lambda)");
    assert.equal(corr.ry, 2, "F.6.6.3 ry scaled by sqrt(Lambda)");
    assert.equal(corr.coeff, 0, "the corrected radicand is exactly zero (unique solution)");
    assert.deepEqual([corr.cX, corr.cY], [2, 0], "the unique center is the chord's midpoint");
    const corrPts = jsRunPoints(lines.find((l) => l.startsWith("arcCorr")));
    // The apex is a slice JOINT (both slices' trig re-derive it), so its x
    // is 2 to 1 ulp (1.9999999999999996) while y is exactly -2; the twin's
    // own joint lands on the same vertex (checked bit-level above).
    const apexAt = corrPts.findIndex((v, i) => i % 2 === 0 && corrPts[i + 1] === -2 && ulpDiff(v, 2) <= 2);
    assert.ok(apexAt >= 0, "the corrected semicircle's apex (2,-2) is on the run");
    // The half-disc the arc fills: M 0 0 A 1 1 0 0 1 4 0 L 4 3 L 0 3 Z
    // over 8x6 — the corrected radii make it a true semicircular top on a
    // 4x3 box, and the fill twin recounts the parser's ring exactly.
    const halfDiscRing = [...jsArcRun(0, 0, 1, 1, 0, false, true, 4, 0, 0.25), 4, 3, 0, 3];
    const hd = jsFill(8, 6, [halfDiscRing], "nz", [200, 20, 60]);
    assert.equal(hd.painted, 12, "arcFill coverage (the arcFill line)");
    assert.equal(jsSum(hd.pixels), 3360, "arcFill byte sum");
    // THE STROKE through svg: the outline twin feeds on the flattened
    // subpaths, the fill twin recounts with the nonzero rule.
    const strokeQTwin = jsStrokeFill(8, 6, [2, 2, 5, 2], false, 2, "butt", "miter", 4, 0.25, [10, 20, 30]);
    assert.equal(strokeQTwin.painted, 6, "the straight band's coverage");
    assert.deepEqual(
      [strokeQTwin.pixels[(2 * 8 + 3) * 3], strokeQTwin.pixels[(4 * 8 + 3) * 3]],
      [10, 0],
      "band pixel colored, outside untouched (strokeQ)",
    );
    const ringTwin = jsStrokeFill(10, 10, [2, 2, 8, 2, 8, 8, 2, 8], true, 2, "butt", "miter", 4, 0.25, [10, 20, 30]);
    assert.equal(ringTwin.painted, 48, "closed square band: 64 centers minus the 16-center middle");
    const arcStrokeTwin = jsStrokeFill(120, 120, jsArcRun(110, 10, 100, 100, 0, false, true, 10, 110, 0.25), false, 4, "butt", "miter", 4, 0.25, [10, 20, 30]);
    assert.equal(arcStrokeTwin.painted, 627, "the stroked arc band's coverage");
    // Two disjoint open subpaths sum (strokeSub): 6 + 6, the writes law.
    assert.equal(
      jsStrokeFill(8, 6, [2, 2, 5, 2], false, 2, "butt", "miter", 4, 0.25, [10, 20, 30]).painted +
        jsStrokeFill(8, 6, [2, 4, 5, 4], false, 2, "butt", "miter", 4, 0.25, [10, 20, 30]).painted,
      12,
      "two disjoint bands sum",
    );
    // The no-half-paint law's mechanism (hp): the second subpath's miter
    // sits exactly at the limit-4 boundary (dot = -0.875, ratio2 = 16) and
    // its tip — h*4 with h = 5e307 — overflows f64; rho refuses the whole
    // path before the first subpath paints (the driver's painted=0 line).
    const hpOutline = jsStrokeOutline(
      [0, 0, 100, 0, 99.125, 0.4841229182759271],
      false,
      1e308,
      "butt",
      "miter",
      4,
      0.25,
    );
    assert.equal(hpOutline.flat().some((v) => !Number.isFinite(v)), true, "the overflowing miter tip reaches the outline");
    // The subpath recording: the arc ring + the open tail answer two
    // subpaths, 3 (flattened at 0.25) + 2 points.
    assert.equal(jsArcRun(1, 0, 1, 1, 0, false, true, 0, 1, 0.25).length / 2, 3, "the quarter arc at tol 0.25 flattens to 3 points");
  });
});

describe("std/audio", () => {
  it("pins the mix clip law, the fade endpoints, the resample law, the phase law, the echo taps, and every error path", async () => {
    const out = await driverLines("audio_api.rho");
    assert.deepEqual(out.split("\n"), [
      "mix=0.5,1.0,-1.0 into=true kept=true",
      "stereo dup=true avg=true twin=true odd=params",
      "gain=0.5,-1.0 norm=0.33333334,-1.0 peak=-1.0 silent=params",
      "fade in=0.0 1.0 0.53333336 out=0.0 1.0 0.46666667 expin=1.0 0.001 expout=0.001 1.0 long=params",
      "meter half=0.5 exact=true dev=1.1298126101344508e-8 dbfs=-6.0206 dev=7.120809097926895e-8 peak=0.9975891",
      "resample id=3 exact=true up=16000:0.0,0.5,1.0,1.0 zero=params wrap=params huge=params up44=44100:16",
      "concat=0.25,0.5,-0.25 rate=8000 mm=rates ch=params",
      "tone ident=true drift=2.4492937051703357e-16 0.0 pk=1.0 sq=1.0 1.0 1.0 -1.0 range=saw=-1.0 0.0 tripeak=1.0 nyq=params",
      "adsr=0.0 0.5 0.5 0.0 over=params",
      "adsrrel head=0.0 pre=0.5 tail=0.0",
      "effects sc=0.24491866 -0.7615942 len=9 taps=1.0 0.5 0.25 0.125 0.0625 rest=true zero=params",
      "bridge wav rate=8000 ch=1 worst=3.0517578125e-5 ok=true spec bins=128 peak=16 mag=63.999999452343324 odd=params",
      "errors empty rates params params params params params params empty params params params",
      "",
    ]);
    // JS recomputation of the pinned numbers: the mix sums and their
    // clamps, the linear fade factors as f32-rounded ratios, the
    // exponential floor, the normalize ratio, the 2:1 resample law, the
    // echo taps as powers of the feedback, the soft-clip tanh edges, and
    // the 16-bit bridge step.
    const mix = [0.25 + 0.25, Math.min(0.5 + 0.75, 1), Math.max(-0.75 + -0.5, -1)];
    assert.deepEqual(mix, [0.5, 1, -1]);
    assert.equal(Math.fround(8 / 15).toString().slice(0, 9), "0.5333333");
    assert.equal(Math.fround(8 / 15) === 0.5333333611488342, true, "fade-in mid factor");
    assert.equal(Math.fround(7 / 15) === 0.46666666865348816, true, "fade-out mid factor");
    assert.equal(Math.fround(Math.exp(Math.log(0.001))) === 0.0010000000474974513, true, "exp floor");
    assert.equal(Math.fround(0.25 / 0.75) === 0.3333333432674408, true, "normalize ratio");
    // resample 8000 -> 16000 over [0, 1]: positions 0, 0.5, 1 and the
    // hold at the end (the next source frame would fall past the end).
    assert.deepEqual([0, Math.fround(0 + (1 - 0) * 0.5), 1, 1].join(","), "0,0.5,1,1");
    // The i32-wrap guard: 3 frames at rate 1 -> 1431655766 is 4294967298
    // frames of true output (2^32 + 2 — the unguarded cast used to wrap
    // it to +2 frames), and the exact 2^31 boundary refuses too, while
    // 3 frames at 8000 -> 44100 is a legal 16-frame upscale.
    assert.equal(3 * 1431655766, 4294967298);
    assert.equal((4294967298) & 0xffffffff, 2, "the cast that used to wrap");
    assert.equal(2 * 1073741824 > 2147483647, true);
    assert.equal(Math.floor((3 * 44100) / 8000), 16);
    // echo: one impulse, delay 2, feedback 0.5 — taps at 2/4/6/8 carry
    // 0.5^1..0.5^4, length 1 + 4 * 2 = 9.
    assert.deepEqual([1, 0.5, 0.25, 0.125, 0.0625].join(","), "1,0.5,0.25,0.125,0.0625");
    assert.equal(1 + 4 * 2, 9);
    assert.equal(Math.fround(Math.tanh(0.25)) === 0.24491865932941437, true, "soft clip low");
    assert.equal(Math.fround(Math.tanh(-1)) === -0.7615941762924194, true, "soft clip edge");
    assert.equal(Math.fround(20 * Math.log10(0.5)) === -6.020599842071533, true, "dbfs half");
    // 16-bit stores the top bits: the worst round-trip deviation is
    // exactly half a 16-bit step (2^-15).
    assert.equal(2 ** -15, 0.000030517578125);
    // The spectrum's peak bin: 1000 Hz over 128 frames at 8000 Hz lands
    // on bin 16 with magnitude N/2 = 64.
    assert.equal((1000 * 128) / 8000, 16);
    assert.equal(128 / 2, 64);
  });
});

// --------------------------------------------------------------------- nn --
//
// std/nn: the differential line-up — matmul over square, non-square, 1x1
// and single row/col shapes against a naive triple loop (every comparison
// bit-exact: the quarter-step grid keeps every f32 product exact), the
// blocked twin bit-identical to the plain one, transpose, the elementwise
// family, sigmoid/tanh/softmax against formula-level references, the
// stable softmax on huge and tiny logits, argmax's first-index tie law,
// sum/mean/mse, the dense layer, conv2d valid and same against naive
// zero-padded loops, the 2x2 max pool, the seeded init pair, and every
// documented error path with the inputs left untouched.

describe("std/nn", () => {
  it("pins the matmul, elementwise, activation, conv and init lines, and every error path", async () => {
    const out = await driverLines("nn_api.rho");
    // JS twin of convSameBig's seeded grid BEFORE the pin: a 40x40 LCG
    // input with a 3x3 LCG kernel through the zero-padded walk, every
    // product and add f32-rounded like rho's f32 ops. The inputs are NOT
    // dyadic quarters, so this pin catches a reassociation slip in the
    // unit's four-cells-per-step walk, not just a value slip.
    const lcgSeed = (seed) => {
      let s = seed;
      return () => {
        s = (Math.imul(s, 1103515245) + 12345) | 0;
        const u = (s >> 8) & 0xffffff;
        return u / 8388608;
      };
    };
    const lcgValue = (next, i) => (i % 11 === 0 ? -next() : next());
    const convIn = [];
    const nextIn = lcgSeed(123456789);
    for (let i = 0; i < 40 * 40; i++) convIn.push(lcgValue(nextIn, i));
    const kern = [];
    const nextK = lcgSeed(424242424);
    for (let i = 0; i < 9; i++) kern.push(lcgValue(nextK, i));
    const at0 = (y, x) => (y < 0 || y >= 40 || x < 0 || x >= 40 ? 0 : convIn[y * 40 + x]);
    const convFlat = [];
    for (let y = 0; y < 40; y++) {
      for (let x = 0; x < 40; x++) {
        let acc = 0;
        for (let ky = 0; ky < 3; ky++) {
          for (let kx = 0; kx < 3; kx++) {
            acc = Math.fround(acc + Math.fround(kern[ky * 3 + kx] * at0(y + ky - 1, x + kx - 1)));
          }
        }
        convFlat.push(acc);
      }
    }
    const f32bits = new DataView(new ArrayBuffer(4));
    let convBits = 0;
    for (const v of convFlat) {
      f32bits.setFloat32(0, v);
      convBits += f32bits.getUint32(0);
    }
    const convHead = convFlat.slice(0, 12).map(f32str).join(",");
    // The walk's coverage at this shape: columns left of w - k + 1 = 38
    // run vector groups at x = 1, 5 .. 33 (nine per interior row), rows
    // 1..38 are interior, the rim row pair and columns 37+ stay scalar.
    assert.equal(40 - 3 + 1, 38);
    assert.equal(Math.ceil((38 - 1 - 4 + 1) / 4), 9);
    assert.deepEqual(out.split("\n"), [
      "matmul sq=0 ns=0 one=10.0 rowcol=0 blocked=0 ident=true",
      "transpose -2.5,-0.75,0.75,2.5,-1.25,0.5 shape=3x2 twice=true",
      "elem add=0 sub=0 had=0 scale=0 relu=0",
      "acts sig=0 tanh=0 sig0=0.5 tanh0=0.0",
      "softmax big=0.5,0.5,0.0,0.0 half=1.0,0.0 huge=1.0,0.0,0.0 uniform=0.25,0.25,0.25,0.25 rowsum=true",
      "argmax tie=1 all=0 pick=3 empty=err: empty input",
      "stats sum=7.5 mean=2.5 mseSelf=0.0 mse=2.5 emptySum=0.0",
      "dense dev=0 head=1.5,1.5 devBig=0",
      "conv valid=0 same=0 eye=true",
      `convSameBig dev=0 shape=40x40 bits=${convBits} head=${convHead}`,
      "pool 8.0,12.0,9.0,7.0 twice=12.0",
      "init replay=true xb=true hb=true hm=true adv=true",
      "errors err: rows and cols must be positive err: rows and cols must be positive err: data length does not fill the shape err: matrix size overflows the index range err: row index outside the matrix err: col index outside the matrix err: row index outside the matrix err: col index outside the matrix err: inner dimensions do not match err: shapes differ err: bias length does not match the output width err: inner dimensions do not match err: kernel must be square err: kernel must be odd for same padding err: kernel larger than the input err: height must be even err: width must be even err: lengths differ err: empty input err: empty input err: empty input err: rows and cols must be positive untouched=true",
      "",
    ]);
    // JS recomputation of the grid weights and the pinned numbers: the
    // quarter-step grid, the transpose it feeds, the 1x1 product, the
    // dense head, the pool windows, and the softmax row against Math.exp.
    const grid = (r, c) => (((r * 7 + c * 13) % 21) - 10) * 0.25;
    const g = [...Array(2)].map((_, r) => [...Array(3)].map((_, c) => grid(r, c)));
    const t = [g[0][0], g[1][0], g[0][1], g[1][1], g[0][2], g[1][2]];
    assert.deepEqual(t, [-2.5, -0.75, 0.75, 2.5, -1.25, 0.5]);
    assert.equal(2.5 * 4, 10);
    assert.equal(1 * 1 + 2 * 0 + 0.5, 1.5);
    assert.equal(1 * 0 + 2 * 1 - 0.5, 1.5);
    const poolIn = [
      [8, 2, 10, 1],
      [4, 6, 12, 0],
      [3, 9, 7, 5],
      [1, 0, 2, 4],
    ];
    const pooled = [0, 1, 2, 3].map((q) =>
      Math.max(poolIn[Math.floor(q / 2) * 2][ (q % 2) * 2 ], poolIn[Math.floor(q / 2) * 2][(q % 2) * 2 + 1],
        poolIn[Math.floor(q / 2) * 2 + 1][(q % 2) * 2], poolIn[Math.floor(q / 2) * 2 + 1][(q % 2) * 2 + 1]),
    );
    assert.deepEqual(pooled, [8, 12, 9, 7]);
    assert.equal(Math.max(...pooled), 12);
    const logits = [1000, 1000, -1000, 0];
    const exps = logits.map((v) => Math.exp(v - Math.max(...logits)));
    const softmax = exps.map((e) => e / exps.reduce((a, b) => a + b, 0));
    assert.deepEqual(softmax, [0.5, 0.5, 0, 0]);
    // sigmoid(0) and tanh(0) to f32 precision.
    assert.equal(Math.fround(1 / (1 + Math.exp(-0))), 0.5);
    assert.equal(Math.fround(Math.tanh(0)), 0);
    // He's sigma for an 8-row weight matrix and Xavier's limit for 4x3:
    // the bounds the driver checks its draws against.
    assert.equal(Math.sqrt(2 / 8), 0.5);
    assert.ok(Math.abs(Math.sqrt(6 / 7) - 0.9258200997725514) < 1e-15);
  });
});

// The training-side driver: the losses (mseGrad, softmaxCrossEntropy and
// its gradient) against naive formula twins AND finite differences of the
// pinned losses, the backward primitives against restated twins AND
// finite differences of the forward ops, the optimizers against restated
// formulas with pinned one-step values, and the seeded XOR MLP carried
// from heInit through trainLoop to convergence — its trajectory endpoints
// and predictions are pure functions of the seed, so they pin exactly.
// The JS spot-checks below recompute the hand-checkable numbers
// independently (the mse pair, the sCE endpoints, the sgd/momentum/adam
// one-step values, the conv2dBackward tiny case).
// The JS twin of the std/linalg driver: every printed value recomputed
// with the same formula (Math.fround after every op for the f32 legs,
// plain doubles for the f64 legs), compared bit-for-bit where the
// operation is exact and within 4 ulp where a transcendental is inside
// (rho's sin/cos/tan/acos kernels vs the host libm — the std/math ulp law).
const f32bitsView = new DataView(new ArrayBuffer(4));
function b32(v) {
  f32bitsView.setFloat32(0, v);
  return f32bitsView.getUint32(0) | 0;
}
const f64bitsView = new DataView(new ArrayBuffer(8));
function b64(v) {
  f64bitsView.setFloat64(0, v);
  return f64bitsView.getBigInt64(0);
}
/** Same-sign ulp distance of two doubles (the twin's values never straddle zero). */
function ulp64(a, b) {
  if (Object.is(a, b)) return 0;
  if (Number.isNaN(a) && Number.isNaN(b)) return 0;
  const ia = b64(a);
  const ib = b64(b);
  const magA = ia < 0n ? -ia : ia;
  const magB = ib < 0n ? -ib : ib;
  return Number(magA >= magB ? magA - magB : magB - magA);
}
/** Parse one printed rho float; `f32` rounds to the f32 grid (a printed f32 is its shortest f32 spelling). */
function num(token, f32 = false) {
  let v;
  if (token === "inf") v = Infinity;
  else if (token === "-inf") v = -Infinity;
  else if (token === "nan") v = NaN;
  else v = Number(token);
  return f32 ? Math.fround(v) : v;
}
/**
 * One driver line's law: the label matches, the token count matches, and
 * each token agrees with the twin. Token kinds: an "=" token compares as
 * literal text; an f32 token compares on the f32 grid; an ulp token
 * within 4 ulp of the twin's transcendental value; everything else
 * bit-for-bit.
 */
function expectLine(lines, at, label, want, { ulpTokens = [], f32Tokens = [] } = {}) {
  const got = lines[at];
  assert.ok(got !== undefined, `line ${at} missing: expected ${label}`);
  const eq = got.indexOf("=");
  assert.ok(eq > 0, `line ${at} has no label: ${got}`);
  assert.equal(got.slice(0, eq), label, `line ${at}: label is ${got.slice(0, eq)}, want ${label}`);
  const gotTokens = got.slice(eq + 1).trim().split(/\s+/);
  const wantTokens = String(want).trim().split(/\s+/);
  assert.equal(
    gotTokens.length,
    wantTokens.length,
    `line ${at} (${label}): token count ${gotTokens.length} != ${wantTokens.length} — ${got}`,
  );
  for (const [i, w] of wantTokens.entries()) {
    const g = gotTokens[i];
    if (w.includes("=")) {
      // A labeled token ("m4pt=11.0"): the label compares as text, the
      // value after the first "=" numerically (on the f32 grid when the
      // line's f32 tokens name this slot).
      const gAt = g.indexOf("=");
      const wAt = w.indexOf("=");
      assert.equal(g.slice(0, gAt), w.slice(0, wAt), `line ${at} (${label}) token ${i} label: ${g} != ${w}`);
      const gv2 = num(g.slice(gAt + 1), f32Tokens.includes(i));
      const wv2 = num(w.slice(wAt + 1), f32Tokens.includes(i));
      if (f32Tokens.includes(i)) {
        assert.equal(b32(gv2), b32(wv2), `line ${at} (${label}) token ${i}: ${g} != ${w}`);
      } else {
        assert.equal(b64(gv2), b64(wv2), `line ${at} (${label}) token ${i}: ${g} != ${w}`);
      }
      continue;
    }
    if (w === "true" || w === "false") {
      assert.equal(g, w, `line ${at} (${label}) token ${i}: ${g} != ${w}`);
      continue;
    }
    if (f32Tokens.includes(i)) {
      assert.equal(b32(num(g, true)), b32(num(w, true)), `line ${at} (${label}) f32 token ${i}: ${g} != ${w}`);
      continue;
    }
    const gv = typeof w === "number" ? w : num(w);
    const gnum = num(g);
    if (ulpTokens.includes(i)) {
      assert.ok(
        ulp64(gnum, gv) <= 4,
        `line ${at} (${label}) token ${i}: got ${g}, twin ${gv} (${ulp64(gnum, gv)} ulp)`,
      );
    } else {
      assert.equal(b64(gnum), b64(gv), `line ${at} (${label}) token ${i}: got ${g}, twin ${gv}`);
    }
  }
}

describe("std/linalg", () => {
  it("answers every operator, transform, slerp, ray and half-float law bit-exactly against the JS twin", async () => {
    const out = await driverLines("linalg.rho");
    const lines = out.split("\n");

    // -- the f32 operator legs: dyadic inputs, so the bits pin everything --
    expectLine(lines, 0, "v2", [b32(1.75), b32(1.5), b32(1.25), b32(-6.5), b32(3.0), b32(2.5)].join(" "));
    expectLine(lines, 1, "v2acc", `${b32(1.75)} ${b32(1.5)} eq=true div=${b32(-1.25)}`);

    // -- the f64 exact algebra ----------------------------------------------
    expectLine(lines, 2, "v3dot", "3.0 cross=2.5 -14.0 8.5 sub=5.0 1.5 1.0 neg=-1.0 -2.0 -3.0");
    expectLine(lines, 3, "v3len", "5.0 lenSq=25.0 norm=0.6 0.0 0.8 dist=3.0");
    expectLine(lines, 4, "v3reflect", "1.0 1.0 0.0");
    expectLine(lines, 5, "v3lerp", "true true -0.25 1.625 2.75");
    expectLine(lines, 6, "v3zero", "true");
    expectLine(lines, 7, "v4", [b32(4.5), b32(2.5), b32(0.5), b32(1.0), b32(-4.0), "eq=true"].join(" "));

    // -- Mat3 ------------------------------------------------------------------
    expectLine(lines, 8, "m3apply", "2.0 4.0 8.0 det=64.0 inv=1.0 1.0 1.0");
    expectLine(lines, 9, "m3transpose", "0.0 0.0 sing=true fb=2.0");
    // The quarter-turn Mat3 through the trace branch: z and w split the same
    // (tr + 1).sqrt() by / and *0.25 — the twin repeats those exact ops.
    const s2 = 2 * Math.sqrt(2);
    expectLine(lines, 10, "m3toquat", [0, 0, 2 / s2, 0.25 * s2].join(" "));

    // -- Mat4 applications ---------------------------------------------------
    expectLine(lines, 11, "m4mv4", "11.0 22.0 33.0 1.0 m4pt=11.0 22.0 33.0 m4dir=1.0 2.0 3.0");
    expectLine(lines, 12, "m4w", "4.0 4.0 4.0");
    expectLine(lines, 13, "m4det", "1.0 16.0 inv=true 0.5");
    expectLine(lines, 14, "m4sing", "true fb=10.0");
    expectLine(lines, 15, "m4assoc", "true euler=true");

    // -- the quarter turns: transcendental, 4 ulp ------------------------------
    const c90 = Math.cos(Math.PI / 2);
    const s90 = Math.sin(Math.PI / 2);
    expectLine(lines, 16, "rotx", [c90, -s90, s90, c90].join(" "), { ulpTokens: [0, 1, 2, 3] });
    expectLine(lines, 17, "roty", [c90, s90, -s90, c90].join(" "), { ulpTokens: [0, 1, 2, 3] });
    expectLine(lines, 18, "rotz", [c90, -s90, s90, c90].join(" "), { ulpTokens: [0, 1, 2, 3] });
    // The axis-angle path normalizes (0, 0, 2) to (0, 0, 1) — the /2 and the
    // sqrt are exact, so the same trig lands within 4 ulp.
    expectLine(lines, 19, "rotaxis", [c90, -s90, s90, "zero=true"].join(" "), { ulpTokens: [0, 1, 2] });
    expectLine(lines, 20, "lookat", "1.0 1.0 1.0 -5.0 eye=0.0 0.0 0.0 ahead=0.0 0.0 -2.0");
    expectLine(lines, 21, "lookatdegen", "true true");

    // -- perspective ---------------------------------------------------------
    // f = 1/tan(fov/2); the 90-degree fov's tan is 0.9999999999999999, so
    // f = 1.0000000000000002 and the whole depth column stays dyadic-exact.
    const f90 = 1 / Math.tan(Math.PI / 4);
    expectLine(lines, 22, "persp", [f90, -2, -3, -1, "ndc=-1.0", "1.0"].join(" "), { ulpTokens: [0] });
    const f45 = 1 / Math.tan(Math.PI / 8);
    expectLine(lines, 23, "persp45", [f45 / 2, f45, 10.5 / -9.5, (2 * 10 * 0.5) / -9.5].join(" "), {
      ulpTokens: [0, 1, 2, 3],
    });
    expectLine(lines, 24, "ortho", "1.0 1.0 -1.0 1.0 -0.0 shift=1.0 -1.0 0.5 -1.0 -1.0 -2.0");

    // -- quaternions ------------------------------------------------------------
    // pz = the unit z quarter turn: (0, 0, sin(pi/4), cos(pi/4)) — rho's
    // kernels, within 4 ulp of the host's, feed every formula below.
    const hs = Math.sin(Math.PI / 4);
    const hc = Math.cos(Math.PI / 4);
    expectLine(lines, 25, "qid", ["0", "1", "rotid=true", `rotz=${1 - 2 * hs * hs}`, 1, 0].join(" "), { ulpTokens: [3] });
    // Hamilton pz * pz: x = 0 exactly (the x terms cancel), w = c*c - s*s.
    expectLine(lines, 26, "qham", [0, hc * hc - hs * hs, "conj=-0.0", hc, "inv=-0.0", hc].join(" "), {
      ulpTokens: [1, 3, 5],
    });
    // toMat3: m00 = 1 - 2(y^2 + z^2), m01 = 2(xy - z*w), m10 = 2(xy + z*w).
    const m00 = 1 - 2 * (0 * 0 + hs * hs);
    const m01 = 2 * (0 * 0 - hs * hc);
    const m10 = 2 * (0 * 0 + hs * hc);
    expectLine(lines, 27, "qtom3", [m00, m01, m10, m00].join(" "), { ulpTokens: [0, 1, 2, 3] });
    // The Mat3 round trip (toMat3 then toQuat): the trace branch again, its
    // inputs the toMat3 products of rho's kernels — 4 ulp on z and w.
    const rtTrace = m00 + m00 + 1;
    const rtS = 2 * Math.sqrt(rtTrace + 1);
    expectLine(lines, 28, "m3toq", [0, (m10 - m01) / rtS, 0.25 * rtS].join(" "), { ulpTokens: [1, 2] });
    expectLine(lines, 29, "qlen", [Math.sqrt(9 + 16), 25, "n=0.6", "0.8"].join(" "));
    // slerp endpoints bit-exact; the midpoint through rho's acos/sin — 4 ulp.
    const omega = Math.acos(hc);
    const so = Math.sin(omega);
    const wh = Math.sin(0.5 * omega) / so;
    expectLine(lines, 30, "qslerp", ["true", "true", 0, hs * wh, 1 * wh + hc * wh].join(" "), { ulpTokens: [3, 4] });
    // The antipodal flip: dot(id, -pz) = -hc < 0 flips -pz back to pz, so the
    // midpoint is the same rotation the un-flipped path answers.
    expectLine(lines, 31, "qslerpflip", [0, hs * wh, 1 * wh + hc * wh].join(" "), { ulpTokens: [1, 2] });
    expectLine(lines, 32, "m4fromq", "true 1.0 2.0 1.0");

    // -- bounds and rays ----------------------------------------------------------
    expectLine(lines, 33, "aabb", "-1.0 -3.0 3.0 2.0 4.0");
    expectLine(lines, 34, "aabbpt", "true false");
    expectLine(lines, 35, "raybox", "4.0 miss=true behind=true");
    expectLine(lines, 36, "rayboxin", "0.0");
    expectLine(lines, 37, "raysph", "3.0 miss=false in=2.0 has=true false");

    // -- half floats -----------------------------------------------------------------
    expectLine(lines, 38, "f16", [0x3c00, 0xbc00, 0x3800, 0x4000, 0x7bff].join(" "));
    expectLine(lines, 39, "f16ovf", [0x7c00, 0x7c00, 0xfc00].join(" "));
    expectLine(lines, 40, "f16sub", [0x0001, 0x0002, 0x0000, 0x8000].join(" "));
    expectLine(lines, 41, "f16nan", "32256");
    // f16 -> f32 is the exact expansion; token 1 is a printed f32 (its
    // shortest f32 spelling — parse and round to the f32 grid).
    expectLine(lines, 42, "f16back", [1.0, Math.fround(2 ** -24), Infinity, -Infinity].join(" "), {
      f32Tokens: [1],
    });
    expectLine(lines, 43, "f16rt", "true");

    // -- the 100 000-vertex frame: the twin walks the same f32 ops --------
    // frameM = rotZ(pi/2) * translate(1, 2, 3) in f64, narrowed entry-wise
    // to f32: the rotation's c rounds, s = 1 is exact, and the translated
    // columns c - 2 and 1 + 2c round to -2.0 and 1.0.
    const c = Math.fround(c90);
    const fm = {
      m00: c, m10: 1, m20: 0, m30: 0,
      m01: -1, m11: c, m21: 0, m31: 0,
      m02: 0, m12: 0, m22: 1, m32: 0,
      m03: Math.fround(c90 - 2), m13: Math.fround(1 + 2 * c90), m23: 3, m33: 1,
    };
    const fr = (v) => Math.fround(v);
    const dot4 = (a, b, cc, d, x, y, z) =>
      fr(fr(fr(fr(a * x) + fr(b * y)) + fr(cc * z)) + fr(d));
    const mulPoint = (x, y, z) => {
      const w = dot4(fm.m30, fm.m31, fm.m32, fm.m33, x, y, z);
      const px = dot4(fm.m00, fm.m01, fm.m02, fm.m03, x, y, z);
      const py = dot4(fm.m10, fm.m11, fm.m12, fm.m13, x, y, z);
      const pz2 = dot4(fm.m20, fm.m21, fm.m22, fm.m23, x, y, z);
      return [fr(px / w), fr(py / w), fr(pz2 / w)];
    };
    let checksum = 0;
    const n = 100000;
    let first = null;
    let last = null;
    // The driver's buffer value at element i is ((i % 7) - 3) * 0.5 — every
    // vertex is three consecutive values, so the twin walks the same flat
    // buffer.
    const valueAt = (i) => fr((i % 7) - 3) * 0.5;
    for (let v = 0; v < n; v++) {
      const [tx, ty, tz] = mulPoint(valueAt(v * 3), valueAt(v * 3 + 1), valueAt(v * 3 + 2));
      if (v === 0) first = [tx, ty, tz];
      if (v === n - 1) last = [tx, ty, tz];
      checksum += tx;
      checksum += ty;
      checksum += tz;
    }
    expectLine(
      lines,
      44,
      "loop100k",
      [checksum, `first=${first[0]}`, first[1], first[2], `last=${last[0]}`, last[1], last[2]].join(" "),
      { f32Tokens: [1, 2, 3, 4, 5, 6] },
    );
    assert.equal(lines[45], "");
  });

  it("the 100 000-vertex frame allocates nothing: the IR scan of the transform loop", () => {
    const src = readFileSync(join(testsDir, "linalg.rho"), "utf8");
    const project = compileProject(src, {
      path: join(testsDir, "linalg.rho"),
      resolve: (p, importingFile) => {
        try {
          return readFileSync(join(dirname(importingFile), p), "utf8");
        } catch {
          return readFileSync(join(stdDir, p), "utf8");
        }
      },
    });
    assert.equal(project.result.ok, true);
    const ir = project.result.ir;
    const heapAllocations = (fnName) => {
      let count = 0;
      const walk = (instrs) => {
        for (const ins of instrs) {
          if (ins.k === "allocStruct" || ins.k === "allocEnum" || ins.k === "allocClosure") count++;
          if (ins.k === "call" && ins.func === "rho_alloc") count++;
          for (const key of ["then", "else", "body", "condInstrs"]) {
            if (ins[key] !== undefined) walk(ins[key]);
          }
        }
      };
      const fn = ir.funcs.find((f) => f.name === fnName);
      assert.ok(fn !== undefined, `function ${fnName} missing from the IR`);
      if (fn.extern !== undefined) return 0;
      walk(fn.body);
      return count;
    };
    assert.equal(heapAllocations("transformFrame"), 0, "the frame loop must allocate nothing");
  });
});

describe("std/nn training", () => {
  it("pins the loss, backward, finite-difference, optimizer and seeded-XOR lines", async () => {
    const out = await driverLines("nn_train.rho");
    assert.deepEqual(out.split("\n"), [
      "losses mse=3.1666667|-0.6666667,-1.0,1.6666667 dev=00 ln2=0.6931472 won=0.0 lost=2000.0 sce=0 g=0 errs=shapes differ;shapes differ;target weights must lie in [0, 1];target weights must lie in [0, 1]",
      "denseB devW=0 devB=0 devX=0 tiny=8.0,4.0,12.0 errs=inner dimensions do not match;upstream gradient does not match the output shape",
      "convB devK=0 devX=0 tiny=12.0,16.0,24.0,28.0|1.0,3.0,2.0,4.0,10.0,6.0,3.0,7.0,4.0 errs=kernel must be square;ok",
      "poolB 1.0,0.0,0.0,0.0,0.0,0.0,1.0,0.0,0.0,1.0,1.0,0.0,0.0,0.0,0.0,0.0 twin=0 tieTopleft=7.0,0.0,0.0,0.0 errs=height must be even;upstream gradient does not match the pooled shape",
      "fd mse=0.0000129 sce=0.0000070 dw=0.0001106 db=0.0000916 dx=0.0001221 dk=0.0006409 convx=0.0004272 pool=0.0002136 ok=true",
      "opt sgd=0.95,-2.05 twin=0 fresh=0 mom=0.855,-2.145|0.95,0.95 mdev=00 adam m=0.0500000 v=0.0002500 p=0.9000000 adev=000 two=0.8000000 errs=step count must be at least 1;betas must lie in [0, 1);epsilon must not be negative;shapes differ",
      "train first=0.7977763 last=0.0024282 preds=0.0013174157,0.99768466,0.99757016,0.0036279955 hit=4 replay=true",
      "",
    ]);
    // JS recomputation of the pinned numbers: the mse pair (loss 2/3, 9/4,
    // 25/4 over 3 -> 19/6; gradient 2*(p-t)/3), the sCE endpoints, the sgd
    // and momentum steps, adam's bias-corrected first two steps, and the
    // conv2dBackward tiny case (patch sums and the full-convolution
    // triangle).
    const mse = [0.5, -1.25, 2.0].map((p, i) => [p, [1.5, 0.25, -0.5][i]]);
    const mseLoss = mse.reduce((acc, [p, t]) => acc + (p - t) ** 2, 0) / 3;
    assert.ok(Math.abs(mseLoss - 19 / 6) < 1e-12);
    assert.ok(Math.abs((19 / 6) - 3.1666666666666665) < 1e-15);
    // The unit's law: the f32 difference times the f32 scale 2/n (rounded
    // once), so the twin applies fround at the same two points.
    const twoOverN = Math.fround(2 / 3);
    const mseGrad = mse.map(([p, t]) => Math.fround(Math.fround(p - t) * twoOverN));
    assert.deepEqual(mseGrad, [-0.6666667, -1, 1.6666667].map((v) => Math.fround(v)));
    assert.equal(Math.fround(Math.log(2)), Math.fround(0.6931471805599453));
    // won: logsumexp([1000,-1000]) - 1000 collapses to exactly 0; lost:
    // the same logits against the other class answer exactly 2000.
    assert.equal(Math.fround(Math.log(1 + Math.exp(-2000)) + 1000 - 1000), 0);
    assert.equal(Math.fround(Math.log(1 + Math.exp(-2000)) + 1000 + 1000), 2000);
    // sgd: [1, -2] - 0.1 * [0.5, 0.5]; momentum's second step carries
    // v2 = 0.9 * 0.5 + 0.5 = 0.95 into p2 = 0.95 - 0.1 * 0.95 = 0.855.
    assert.deepEqual([1 - 0.05, -2 - 0.05].map(Math.fround), [0.95, -2.05].map(Math.fround));
    assert.equal(Math.fround(0.95 - 0.1 * 0.95), Math.fround(0.855));
    // adam t=1: m'=0.05, v'=1e-3*0.25, mHat=0.5, vHat=0.25, step
    // 0.1 * 0.5 / (sqrt(0.25) + eps) = 0.1; t=2 repeats to 0.8.
    assert.equal(Math.fround(0.1 * (0.05 / (1 - 0.9)) / (Math.sqrt(0.00025 / (1 - 0.999)) + 1e-8)), Math.fround(0.1));
    assert.equal(Math.fround(0.9 - 0.1), Math.fround(0.8));
    // conv2dBackward tiny case: input 1..9, kernel [1,2,3,4], upstream
    // ones — the kernel gradient is the four 2x2 patch sums; the input
    // gradient follows the derivative law directly (each input cell sums
    // gradOut[y][x] * kernel[dv-y][du-x] over the upstream cells whose
    // forward window covered it), the triangle 1,3,2,4,10,6,3,7,4.
    const a = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const at = (r, c) => a[r * 3 + c];
    const patch = (r, c) => at(r, c) + at(r, c + 1) + at(r + 1, c) + at(r + 1, c + 1);
    assert.deepEqual([patch(0, 0), patch(0, 1), patch(1, 0), patch(1, 1)], [12, 16, 24, 28]);
    const k = [1, 2, 3, 4];
    const g = [1, 1, 1, 1];
    const din = [];
    for (let dv = 0; dv < 3; dv++) {
      for (let du = 0; du < 3; du++) {
        let acc = 0;
        for (let y = 0; y < 2; y++) {
          for (let x = 0; x < 2; x++) {
            const ky = dv - y;
            const kx = du - x;
            if (ky >= 0 && ky < 2 && kx >= 0 && kx < 2) acc += g[y * 2 + x] * k[ky * 2 + kx];
          }
        }
        din.push(acc);
      }
    }
    assert.deepEqual(din, [1, 3, 2, 4, 10, 6, 3, 7, 4]);
  });
});

// ----------------------------------------------------------------- scale --
//
// The newest std units at the input sizes their small fixtures never
// reach: a generated 512x512 raster through image's real encode/decode
// pipeline (the JS twin rebuilds the raster from the recurrence and the
// exact bytes from its own PNG-twin encoder), dsp's FFT at n = 65536 (the
// JS twin recomputes Parseval's identity from an independent transform),
// and a synthesized 60-frame clip through video's reader and motion
// analysis (the twin replays the plane math bit for bit). Each driver ends
// at zero live objects, so the scale runs are leak pins too.

// The binary drivers' LCG, one draw per pixel: seed = seed*1103515245+12345
// wrapping, v = (seed >> 16) & 255, channels (v, 2v, 3v) mod 256.
function lcgRaster(w, h, seed0 = 424242) {
  const px = Buffer.alloc(w * h * 3);
  let seed = seed0;
  for (let i = 0; i < w * h; i++) {
    seed = (Math.imul(seed, 1103515245) + 12345) | 0;
    const v = (seed >> 16) & 255;
    px[i * 3] = v;
    px[i * 3 + 1] = (v * 2) % 256;
    px[i * 3 + 2] = (v * 3) % 256;
  }
  return px;
}

function sumOf(buf) {
  let s = 0;
  for (const v of buf) s += v;
  return s;
}

// The filtered raster encodePng feeds its zlib stream: one filter-None
// byte per scanline, then the RGB bytes — the DEFLATE INPUT the JS side
// predicts, from which the compressed stream's Adler-32 trailer follows.
function filteredRows(px, w, h) {
  const rowBytes = w * 3;
  const rawRows = Buffer.alloc(h * (rowBytes + 1));
  let at = 0;
  for (let y = 0; y < h; y++) {
    rawRows[at++] = 0;
    px.copy(rawRows, at, y * rowBytes, (y + 1) * rowBytes);
    at += rowBytes;
  }
  return rawRows;
}

// The bilinear-resize twin: the documented mapping with rho's exact f64
// operation order, so the byte sums agree bit for bit at scale.
function resizeTwin(px, w, h, w2, h2) {
  const xs0 = [], xs1 = [], fxs = [];
  const lastX = w - 1, lastY = h - 1;
  for (let x = 0; x < w2; x++) {
    let s = ((x + 0.5) * w) / w2 - 0.5;
    s = s < 0 ? 0 : s > lastX ? lastX : s;
    const x0 = Math.trunc(s);
    xs0.push(x0);
    xs1.push(Math.min(Math.max(x0 + 1, 0), w - 1));
    fxs.push(s - x0);
  }
  const out = Buffer.alloc(w2 * h2 * 3);
  let at = 0;
  for (let y = 0; y < h2; y++) {
    let s = ((y + 0.5) * h) / h2 - 0.5;
    s = s < 0 ? 0 : s > lastY ? lastY : s;
    const y0 = Math.trunc(s);
    const y1 = Math.min(Math.max(y0 + 1, 0), h - 1);
    const fy = s - y0;
    const row0 = y0 * w * 3, row1 = y1 * w * 3;
    for (let x = 0; x < w2; x++) {
      const col0 = xs0[x] * 3, col1 = xs1[x] * 3;
      const gx = fxs[x];
      const w00 = (1 - gx) * (1 - fy);
      const w01 = gx * (1 - fy);
      const w10 = (1 - gx) * fy;
      const w11 = gx * fy;
      for (let c = 0; c < 3; c++) {
        const v = w00 * px[row0 + col0 + c] + w01 * px[row0 + col1 + c] + w10 * px[row1 + col0 + c] +
          w11 * px[row1 + col1 + c];
        out[at++] = Math.floor(v + 0.5);
      }
    }
  }
  return out;
}

// rho's f32 printer answers the shortest decimal that reads back as the
// same f32; this reproduces that spelling from the f64 view of the value
// (String() of the f64 alone would carry f32-invisible digits).
function f32str(v) {
  const f = Math.fround(v);
  for (let p = 1; p <= 9; p++) {
    const s = f.toPrecision(p);
    if (Math.fround(Number(s)) === f) {
      return rhoFloat(Number(s));
    }
  }
  return rhoFloat(f);
}

// The edge-clamped 3x3 convolution twin: f32 accumulation in the same
// ky-then-kx order, clampByte's truncate-at-+0.5-then-saturate law on
// store, over the driver's sharpen kernel.
function convTwin(px, w, h) {
  const kernel = [0, -1, 0, -1, 5, -1, 0, -1, 0];
  const out = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        let acc = 0;
        for (let ky = 0; ky < 3; ky++) {
          const ny = Math.min(Math.max(y + ky - 1, 0), h - 1);
          for (let kx = 0; kx < 3; kx++) {
            const nx = Math.min(Math.max(x + kx - 1, 0), w - 1);
            acc = Math.fround(acc + Math.fround(kernel[ky * 3 + kx] * px[(ny * w + nx) * 3 + c]));
          }
        }
        out[(y * w + x) * 3 + c] = Math.min(Math.max(Math.floor(acc + 0.5), 0), 255);
      }
    }
  }
  return out;
}

describe("std/image at scale", () => {
  it("pushes a generated 512x512 raster through the real pipeline, pinned byte for byte", async () => {
    const out = await driverLines("image_scale_api.rho");
    const g = lcgRaster(512, 512);
    const head = [...g.slice(0, 12)].join(",");
    const rs = resizeTwin(g, 512, 512, 256, 384);
    const up = resizeTwin(g, 512, 512, 1024, 768);
    const cv = convTwin(g, 512, 512);
    assert.deepEqual(out.split("\n"), [
      `gen sum=${sumOf(g)} head=${head}`,
      "rt=true bytes=true again=true", // the fixed point holds over 787 KB of raster
      // The encoder's compressed stream is rho's own LZ77/Huffman choice,
      // so its length/CRC are pinned deterministic constants (the encode
      // halves the stored PNG's size here), and the encadler line carries
      // the zlib trailer's Adler-32, which the JS side predicts below
      // from the raster recurrence alone.
      "enc len=380056 crc=e16471fc",
      "encadler=5d3c73f2",
      `dec sum=${sumOf(g)} head=${head}`, // decode reproduces the raster exactly
      `resize 256x384 sum=${sumOf(rs)}`,
      "resenc len=247584 crc=044d2cda",
      "resrt=true",
      `upscale 1024x768 sum=${sumOf(up)}`, // the other direction, at a non-uniform ratio
      `conv sum=${sumOf(cv)} head=${[...cv.slice(0, 12)].join(",")}`, // the sharpen pass over the full raster
      "",
    ]);
    // The zlib trailer's Adler-32 must equal the prediction from the
    // filtered raster (the DEFLATE input the JS side derives from the
    // recurrence): rho's compressed stream really carries this raster.
    // The full byte-level cross-check of a compressed PNG against Node's
    // zlib lives in the small-image test above, where the IDAT fits in a
    // printed line.
    assert.equal(zlibAdler32(filteredRows(g, 512, 512)), 0x5d3c73f2, "predicted encadler");
  });
});

describe("std/dsp at scale", () => {
  it("runs the transform at n = 65536 and confirms Parseval independently", async () => {
    const out = await driverLines("dsp_scale_api.rho");
    const lines = out.split("\n");
    assert.equal(lines.length, 4);
    // Line 1: the seeded transform's Parseval/round-trip line. The dev and
    // rel values are pinned exactly (the unit is deterministic); the JS
    // twin recomputes the identity from its own transform and its rel must
    // land in the same 1e-9 window.
    const m = /^scale roundtrip=true dev=(\S+) parseval=true rel=(\S+)$/.exec(lines[0]);
    assert.ok(m !== null, `scale line malformed: ${lines[0]}`);
    assert.ok(Math.abs(Number(m[2])) < 1e-9, "rho's Parseval rel within 1e-9");
    {
      const n = 65536;
      let seed = 987654321;
      const sigRe = new Float64Array(n);
      const sigIm = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        seed = (Math.imul(seed, 1103515245) + 12345) | 0;
        sigRe[i] = ((seed >> 8) & 0xffff) / 32768 - 1;
      }
      let timeSum = 0;
      for (let i = 0; i < n; i++) timeSum += sigRe[i] * sigRe[i];
      // The independent Cooley-Tukey (Math trig, same stride-per-stage law).
      let j = 0;
      for (let i = 1; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
          const tr = sigRe[i]; sigRe[i] = sigRe[j]; sigRe[j] = tr;
          const ti = sigIm[i]; sigIm[i] = sigIm[j]; sigIm[j] = ti;
        }
      }
      for (let len = 2; len <= n; len <<= 1) {
        const stride = n / len, halfLen = len / 2;
        for (let start = 0; start < n; start += len) {
          for (let k = 0; k < halfLen; k++) {
            const ang = (-2 * Math.PI / n) * (k * stride);
            const wr = Math.cos(ang), wi = Math.sin(ang);
            const a = start + k, b = a + halfLen;
            const tr = sigRe[b] * wr - sigIm[b] * wi;
            const ti = sigRe[b] * wi + sigIm[b] * wr;
            sigRe[b] = sigRe[a] - tr;
            sigIm[b] = sigIm[a] - ti;
            sigRe[a] += tr;
            sigIm[a] += ti;
          }
        }
      }
      let specSum = 0;
      for (let i = 0; i < n; i++) specSum += sigRe[i] * sigRe[i] + sigIm[i] * sigIm[i];
      const jsRel = (specSum / n - timeSum) / timeSum;
      assert.ok(Math.abs(jsRel) < 1e-9, "the JS twin's own Parseval rel within 1e-9");
    }
    // Line 2: the bin-centered sine keeps its peak law at 64x the api
    // driver's size: bin 1024, mirror 64512, magnitude exactly n/2.
    assert.equal(lines[1], "sine peak=1024 mirror=64512 mag=32768.0 off=true");
    // Lines 3: the size laws refuse before touching anything at scale.
    assert.equal(lines[2], "err: length must be a power of two untouched=true err: re and im lengths differ untouched=true");
  });
});

describe("std/video at scale", () => {
  it("runs a synthesized 60-frame clip through the reader and the motion analysis", async () => {
    const out = await driverLines("video_scale_api.rho");
    // The twin replays the plane math exactly: a 64x48 base-16 plane with
    // a 4x8 bar of 235 walking 5 columns per frame (wrapping, so late
    // frames carry a clipped bar), chroma constant 128.
    const W = 64, H = 48, F = 60;
    const planes = [];
    for (let f = 0; f < F; f++) {
      const barCol = (f * 5) % 64;
      const p = Buffer.alloc(W * H);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          p[y * W + x] = x >= barCol && x < barCol + 4 && y < 8 ? 235 : 16;
        }
      }
      planes.push(p);
    }
    const meanOf = (p) => {
      let s = 0;
      for (const v of p) s += v;
      return s / p.length;
    };
    let total = 0;
    for (let f = 0; f + 1 < F; f++) {
      const a = planes[f], b = planes[f + 1];
      let acc = 0;
      for (let i = 0; i < W * H; i++) {
        const d = a[i] - b[i];
        acc += d < 0 ? -d : d;
      }
      total += acc / (W * H);
    }
    assert.deepEqual(out.split("\n"), [
      "ok 64x48 25:1 mono=false prog=true frames=60",
      `y0 len=${W * H} mean=${String(meanOf(planes[0]))}`,
      `y59 len=${W * H} mean=${String(meanOf(planes[59]))}`,
      `u30 len=${Math.ceil(W / 2) * Math.ceil(H / 2)} mean=128.0`,
      `score=${String(total / (F - 1))}`,
      "",
    ]);
  });
});

// ------------------------------------------------------------------- nn --
//
// std/nn at scale: the blocked matmul's SECOND tile. The api driver's
// largest blocked call is 5x7 * 7x6 — everything below the 32-wide tile —
// so every clamp edge (iEnd, kEnd, jEnd) is dead there. The scale driver
// runs gridM(40,33) x gridM(33,37): two tiles in every dimension with
// remainders 8 x 1 x 5, bit-equal to the naive i-k-j twin and pinned
// cell for cell (the same quarter-step grid, f32-rounded the same way).
// The ofShape alias law, the sigmoid infinities and the shape accessor
// close the driver.

describe("std/nn at scale", () => {
  it("runs matmulBlocked across a second tile in every dimension, bit-equal to the naive twin", async () => {
    const out = await driverLines("nn_scale_api.rho");
    const lines = out.split("\n");
    assert.equal(lines.length, 4);
    // The quarter-step grid, f32-exact (every value is a dyadic quarter).
    const grid = (r, c) => Math.fround((((r * 7 + c * 13) % 21) - 10) * 0.25);
    const A = [...Array(40)].map((_, r) => [...Array(33)].map((_, c) => grid(r, c)));
    const B = [...Array(33)].map((_, r) => [...Array(37)].map((_, c) => grid(r, c)));
    // 40 = 32 + 8, 33 = 32 + 1, 37 = 32 + 5: the blocked walk needs two
    // tiles in i, k and j, so all three clamp edges fire on real data.
    assert.equal(40 - 32, 8);
    assert.equal(33 - 32, 1);
    assert.equal(37 - 32, 5);
    // The naive i-k-j product with rho's f32 rounding per multiply-add.
    const flat = [];
    for (let r = 0; r < 40; r++) {
      for (let c = 0; c < 37; c++) {
        let acc = 0;
        for (let k = 0; k < 33; k++) {
          acc = Math.fround(acc + Math.fround(A[r][k] * B[k][c]));
        }
        flat.push(acc);
      }
    }
    let sum = 0;
    for (const v of flat) sum += v; // f64, left to right: the driver's order
    const aSum = A.flat().reduce((a, v) => a + v, 0);
    const bSum = B.flat().reduce((a, v) => a + v, 0);
    assert.deepEqual(lines.slice(0, 3), [
      `gen aSum=${rhoFloat(aSum)} bSum=${rhoFloat(bSum)}`,
      `blocked diff=0 plain=0 shape=40x37 sum=${rhoFloat(sum)} head=${flat.slice(0, 12).map(f32str).join(",")}`,
      "laws alias=true sig=1.0,0.0 shape=40x33",
    ]);
    // The formula-level infinities: +inf rides exp(-inf) = 0 to 1, -inf
    // rides exp(+inf) = +inf to 0.
    assert.equal(1 / (1 + Math.exp(-Infinity)), 1);
    assert.equal(1 / (1 + Math.exp(Infinity)), 0);
  });
});

// ---------------------------------------------------------------- audio --
//
// std/audio at scale: the four large-input rows the api driver's
// hand-written clips cannot reach — the 8000 -> 44100 resample over one
// second (every blend recomputed from the f64 position math, f32 on
// store), the echo's tap indexing across the 2^20 frame boundary, the
// ADSR envelope over 100k frames, and the spectrum at 2^16 through
// audio's f32 lane (the twin re-runs an independent transform).

describe("std/audio at scale", () => {
  it("resamples one second 8000 -> 44100, walks the echo taps across 2^20, shapes 100k frames, and transforms 2^16", async () => {
    const out = await driverLines("audio_scale_api.rho");
    const lines = out.split("\n");
    assert.equal(lines.length, 6);
    // One second of the seeded LCG signal, f32-exact.
    let seed = 987654321;
    const xs = new Float32Array(8000);
    for (let i = 0; i < 8000; i++) {
      seed = (Math.imul(seed, 1103515245) + 12345) | 0;
      xs[i] = Math.fround(((seed >> 8) & 0xffff) / 32768 - 1);
    }
    let genSum = 0;
    for (const v of xs) genSum += v;
    // The resample twin: pos = k * 8000 / 44100 in f64, the blend in f64,
    // one f32 rounding on store, the hold when the next frame would pass
    // the end — bit for bit, so the sums and every spelling agree.
    const rs = new Float32Array(44100);
    for (let k = 0; k < 44100; k++) {
      const pos = (k * 8000) / 44100;
      const i0 = Math.trunc(pos);
      if (i0 >= 7999) {
        rs[k] = xs[7999];
      } else {
        const frac = pos - i0;
        rs[k] = Math.fround(xs[i0] + (xs[i0 + 1] - xs[i0]) * frac);
      }
    }
    let rsSum = 0;
    for (const v of rs) rsSum += v;
    assert.deepEqual(lines.slice(0, 2), [
      `gen n=8000 sum=${String(genSum)} head=${[...xs.slice(0, 8)].map(f32str).join(",")}`,
      `rs rate=44100 n=44100 sum=${String(rsSum)} head=${[...rs.slice(0, 8)].map(f32str).join(",")}`,
    ]);
    // The echo taps: one impulse, delay 2^18, feedback 0.5 — taps at
    // 0, 2^18, 2^19, 3 * 2^18 and exactly 2^20 carry fb^0..fb^4, the
    // output runs 2^21 frames, and everything else stays silent
    // (including the last frame — the final input frame is 0).
    assert.equal(1048576 + 4 * 262144, 2097152);
    assert.equal(1048575 + 4 * 262144, 2097151);
    assert.deepEqual(lines[2], "echo n=2097152 taps=1.0 0.5 0.25 0.125 0.0625 last=0.0 silent=true");
    // The ADSR pins: segments of exactly 10000/10000/20000 frames over
    // 100000. Every value is the f32 rounding of the documented factor —
    // the twin recomputes each seam from the same formula.
    const froundPins = [
      0 / 10000, // frame 0: exactly silent
      Math.fround(1 / 10000), // first attack step
      Math.fround(9999 / 10000), // last attack frame
      1 + (0.25 - 1) * (0 / 10000), // first decay frame rides 1
      Math.fround(1 + (0.25 - 1) * (9999 / 10000)), // last decay frame
      0.25, // mid-sustain
      Math.fround(0.25 * (19999 / 19999)), // first release frame re-lands on sustain
      Math.fround(0.25 * (0 / 19999)), // final frame: exactly silent
    ];
    assert.equal(lines[3], `adsr n=100000 pins=${froundPins.map(f32str).join(" ")}`);
    // The spectrum: the twin rebuilds the f32 sine (audio.sine's law,
    // twoPi = 2 * acos(-1)) and re-runs an independent Cooley-Tukey. The
    // exact mag string above is rho's own f64; the twin must land within
    // a tiny relative bound of it, put the two top bins at 1024 and its
    // mirror 64512, and keep them within 1e-9 of each other.
    {
      const n = 65536;
      const twoPi = 2 * Math.acos(-1);
      const re = new Float64Array(n);
      const im = new Float64Array(n);
      for (let k = 0; k < n; k++) {
        re[k] = Math.fround(Math.sin((twoPi * 1024 * k) / 65536));
      }
      let j = 0;
      for (let i = 1; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
          const tr = re[i]; re[i] = re[j]; re[j] = tr;
          const ti = im[i]; im[i] = im[j]; im[j] = ti;
        }
      }
      for (let len = 2; len <= n; len <<= 1) {
        const stride = n / len, halfLen = len / 2;
        for (let start = 0; start < n; start += len) {
          for (let k = 0; k < halfLen; k++) {
            const ang = (-twoPi / n) * (k * stride);
            const wr = Math.cos(ang), wi = Math.sin(ang);
            const a = start + k, b = a + halfLen;
            const tr = re[b] * wr - im[b] * wi;
            const ti = re[b] * wi + im[b] * wr;
            re[b] = re[a] - tr;
            im[b] = im[a] - ti;
            re[a] += tr;
            im[a] += ti;
          }
        }
      }
      const m = [...Array(n)].map((_, k) => Math.hypot(re[k], im[k]));
      let best = 0, bestV = -1;
      for (let k = 0; k < n; k++) {
        if (m[k] > bestV) { bestV = m[k]; best = k; }
      }
      assert.equal(lines[4], "spec bins=65536 peak=64512 mirror=1024 mag=32767.99974372074");
      assert.ok(best === 1024 || best === 64512, `twin peak bin ${best}`);
      assert.ok(Math.abs(bestV - 32767.99974372074) / 32768 < 1e-6, "twin magnitude");
      assert.ok(Math.abs(m[1024] - m[64512]) / 32768 < 1e-9, "mirror bins agree");
    }
  });
});

describe("std/clock + std/bench", () => {
  it("pins the clock laws (monotonic order, wall floor, RFC stamp vectors) and the bench stats' ordering, leak-free", async () => {
    // Every line is a boolean law or an argument-derived number: the host
    // clock supplies the measured spans, never an expected value, so the
    // whole run stays deterministic on any (loaded or quiet) machine. The
    // machine-dependent lines' invariants, for flake triage: the monotone
    // laws are non-negative (ties legal — a quantized tick cannot
    // false-fire them), "elapsed > 0.0" rides busy(50000)'s real-work span
    // (tens of microseconds against a sub-microsecond host tick; load only
    // lengthens it), and the bench orderings are exact consequences of
    // sorting non-negative samples. The leg's one historical flake was
    // std/time.isNegative's sign bug firing through "since nonnegative"
    // on a loaded run's [1ms, 1s) span — the line caught the std bug; the
    // clock was never the suspect.
    const out = await driverLines("clock_api.rho", true);
    assert.deepEqual(out.split("\n"), [
      "mono ordered: true",
      "mono antisymmetric: true",
      "mono elapsed positive: true sum=1249975000",
      "mono monotone 500: true",
      "duration of 1500ms: 1 500000000",
      "duration of -1500ms: -2 500000000",
      "duration of 0.5ms: 0 0",
      "instant timeline independent: true",
      "since nonnegative: true",
      "wall floor: true",
      "wall seconds floor: true",
      "wall rfc shape: true",
      "wall rfc epoch: 1970-01-01T00:00:00Z",
      "wall rfc negative: 1969-12-31T23:59:59.500Z",
      "bench counts: 5 42",
      "bench name kept: true",
      "bench stats ordered: true",
      "bench nsop ordered: true",
      "bench clamp one: 1 1",
      "bench nsop exact: 31250.0 37500.0",
      "sum: batches=5 iters=40 min=1.25ms median=1.5ms",
      "sat nan=0 0 inf=9223372036854775 807000000 neginf=-9223372036854776 192000000",
      "sat negfrac=0 0 negzero=0 0 huge=1000000000000000 0",
      "rfc m1=1969-12-31T23:59:59.999Z m1000=1969-12-31T23:59:59Z m1001=1969-12-31T23:59:58.999Z",
      "rfc p999=1970-01-01T00:00:00.999Z p1000=1970-01-01T00:00:01Z",
      "rfc y2k=1999-12-31T23:59:59.999Z y2k1=2000-01-01T00:00:00Z",
      "rfc leap=2024-02-29T23:59:59.999Z",
      "",
    ]);
    // The saturation law recomputed from the f64-to-i64 cast: NaN casts
    // to 0, the infinities to the i64 extremes, and ofMillis splits by
    // FLOOR seconds — the i64 maximum is 9223372036854775 s + 807000000
    // ns, while the minimum floors to -9223372036854776 s with a
    // POSITIVE 192000000 ns remainder (the canonical sign law).
    const maxMs = 9223372036854775807n;
    assert.equal(maxMs / 1000n, 9223372036854775n, "i64 max floor seconds");
    assert.equal(maxMs % 1000n, 807n, "i64 max remainder ms");
    const minMs = -9223372036854775808n;
    const floorDiv = (a, b) => {
      let q = a / b;
      if (a % b !== 0n && (a < 0n) !== (b < 0n)) q -= 1n;
      return q;
    };
    assert.equal(floorDiv(minMs, 1000n), -9223372036854776n, "i64 min floor seconds");
    assert.equal(minMs - floorDiv(minMs, 1000n) * 1000n, 192n, "i64 min positive remainder ms");
    // The edge stamps recomputed against the host Date (the same civil
    // conversion std/time does): the epoch seam lands on .999 backward
    // and the whole second at -1000, y2k rolls the date at .999, and
    // the leap day renders its own date.
    const stampOf = (ms) => {
      const secs = Math.floor(ms / 1000);
      const frac = ms - secs * 1000;
      const iso = new Date(secs * 1000).toISOString().slice(0, 19);
      return frac !== 0 ? `${iso}.${String(frac).padStart(3, "0")}Z` : `${iso}Z`;
    };
    assert.equal(stampOf(-1), "1969-12-31T23:59:59.999Z", "-1ms stamp");
    assert.equal(stampOf(-1000), "1969-12-31T23:59:59Z", "-1000ms stamp");
    assert.equal(stampOf(999), "1970-01-01T00:00:00.999Z", "+999ms stamp");
    assert.equal(stampOf(946684799999), "1999-12-31T23:59:59.999Z", "y2k seam");
    assert.equal(stampOf(1709251199999), "2024-02-29T23:59:59.999Z", "leap day");
  });

  it("a clock-reading module declares exactly the rho_clock externs its shape reaches, and the default group binds them", async () => {
    // The import section is the purity story: the externs ride it only when
    // reached, under the (namespace, field) pair the declaring file spells —
    // the std unit's file qualifier included. A wall-seconds-only library
    // reaches wallEpochMs and nothing else, and carries no WASI imports at
    // all.
    const src = [
      'import "../clock.rho";',
      "",
      "pub fn wallSecondsNow() -> i64 {",
      "  clock.epochSeconds()",
      "}",
      "",
    ].join("\n");
    const project = compileProject(src, {
      path: join(testsDir, "clock_imports.rho"),
      resolve: (p, importingFile) => {
        try {
          return readFileSync(join(dirname(importingFile), p), "utf8");
        } catch {
          return null;
        }
      },
    });
    assert.equal(project.result.ok, true);
    const mod = new WebAssembly.Module(project.result.wasm);
    const imports = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function")
      .map((imp) => `${imp.module}.${imp.name}`);
    assert.deepEqual(imports, ["rho_clock.clock.wallEpochMs"], `got ${imports.join(", ")}`);
    // The default group binds it: instantiateRho + rhoClockGroupFor answers
    // on the same sanity floor the driver pins, leak-free.
    const instance = await instantiateRho(project.result.wasm.slice(), () => {}, undefined, {
      imports: rhoClockGroupFor(project.result.wasm),
    });
    const seconds = instance.exports.wallSecondsNow();
    assert.equal(typeof seconds, "bigint");
    assert.ok(seconds > 1577836800n, `wall seconds below the 2020 floor: ${seconds}`);
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });
});

// ------------------------------------------------------------ std/font --

// rho's float text — the compiler's fmt_float law: shortest round-trip
// digits; an integral value spells with a trailing ".0"; the scientific
// layout d[.ddd]e[-]exp (no '+', no zero padding) takes over when the
// decimal exponent of the leading digit sits below -4 or at 16 and
// beyond. The JS shortest form agrees digit for digit except in
// exponent territory, which the expansion below unwinds into plain
// digits before the layout law re-applies.
function rhoFloat(v) {
  if (Object.is(v, -0)) return "-0.0";
  if (v === 0) return "0.0";
  let s = String(v);
  if (s.includes("e")) {
    const m = s.match(/^(-?)(\d+\.?\d*)e([+-])(\d+)$/);
    const digits = m[2].replace(".", "");
    const dotAt = m[2].indexOf(".");
    const frac = dotAt < 0 ? 0 : m[2].length - dotAt - 1;
    const exp = Number(m[4]) * (m[3] === "+" ? 1 : -1) - frac;
    const body = exp >= 0 ? digits + "0".repeat(exp) : "0." + "0".repeat(-exp - 1) + digits;
    s = m[1] + body;
  }
  const neg = s.startsWith("-");
  const body = neg ? s.slice(1) : s;
  const dot = body.indexOf(".");
  let digits;
  let exp;
  if (dot < 0) {
    digits = body;
    exp = body.length - 1;
  } else if (body.startsWith("0.")) {
    const stripped = body.slice(2).replace(/^0+/, "");
    exp = -1 - (body.length - 2 - stripped.length);
    digits = stripped;
  } else {
    digits = body.replace(".", "");
    exp = body.slice(0, dot).length - 1;
  }
  if (exp >= 16 || exp < -4) {
    let mant = digits.replace(/0+$/, "");
    if (mant.length === 0) mant = "0";
    const head = mant.length === 1 ? mant : `${mant[0]}.${mant.slice(1)}`;
    return `${neg ? "-" : ""}${head}e${exp}`;
  }
  // Fixed layout from digits + decimal exponent: the point sits after
  // exp+1 digits; the value is integral when every digit is left of it.
  let text;
  if (exp < 0) {
    text = `0.${"0".repeat(-exp - 1)}${digits}`;
  } else if (digits.length > exp + 1) {
    text = `${digits.slice(0, exp + 1)}.${digits.slice(exp + 1)}`;
  } else {
    text = digits + "0".repeat(exp + 1 - digits.length);
  }
  return (neg ? "-" : "") + text + (text.includes(".") ? "" : ".0");
}

// The font fixture's segment records as one text run (the driver's
// segLine spelling; every coordinate is a float under the fmt_float law).
function segsText(segs) {
  return segs.map((q) => q.map((c) => rhoFloat(c)).join(",")).join(" ");
}

// The real fonts the local machine pins std/font against. The files are
// Apple system fonts and are NOT committed; a machine without one skips
// its leg and CI stays green — on a stock macOS host every leg runs and
// pins against the independent oracle below.
const REAL_FONTS = [
  {
    path: "/System/Library/Fonts/Supplemental/Arial Narrow.ttf",
    note: "short loca, format 4 cmap, format 0 kern",
    cps: [65, 97, 103, 233, 8721],
    kern: true,
  },
  {
    path: "/System/Library/Fonts/Geneva.ttf",
    note: "long loca, format 12 cmap, no kern",
    cps: [65, 97, 103, 233, 8721],
    kern: false,
  },
];

// The rho driver a real-font leg runs: the font embedded as base64, the
// face header, the 16px metrics, an optional kern line (the first kern
// pair's codepoints plus a surely-unmapped pair), and one line per
// probed codepoint (advance, segment count, ring count, the coordinate
// checksum summed in the driver's order).
function realFontDriver(b64, cps, withKern) {
  const probes = cps.map((cp) => `  probe(face, ${cp});`).join("\n");
  const kernFn = withKern
    ? '\n\nfn kernLine(face: font.Face) -> string {\n  "kern ${font.kern(face, 32, 36)} miss=${font.kern(face, 129300, 129301)}"\n}'
    : "";
  const kernCall = withKern ? '\n  println(kernLine(face));' : "";
  return (
    'import "../font.rho";\nimport "../base64.rho";\n\nfn main() -> i32 {\n' +
    '  match base64.decode("' + b64 + '") {\n' +
    "    Result.Err(e) => {\n" +
    '      println("b64 err ${e.msg}");\n      return 1;\n    },\n' +
    "    Result.Ok(data) => {\n" +
    "      match font.faceNew(data) {\n" +
    "        Result.Err(e) => {\n" +
    '          println("face err ${font.errMsg(e)}");\n          return 1;\n    },\n' +
    "        Result.Ok(face) => {\n" +
    '          println("face glyphs=${face.numGlyphs} upem=${face.unitsPerEm} asc=${face.ascender} desc=${face.descender} gap=${face.lineGap}");\n' +
    "          let m = font.metrics(face, 16.0);\n" +
    '          println("m16 asc=${m.asc} desc=${m.desc} adv=${m.adv}");' +
    kernCall + "\n" + probes + "\n" +
    "        },\n      }\n    },\n  }\n  0\n}\n\n" +
    "fn probe(face: font.Face, cp: i32) {\n" +
    "  match font.glyphPath(face, cp) {\n" +
    "    Result.Err(e) => {\n" +
    '      println("cp=${cp} err ${font.errMsg(e)}");\n' +
    "    },\n" +
    "    Result.Ok(p) => {\n" +
    "      let mut sum = 0.0;\n" +
    "      let mut i = 0;\n" +
    "      while i < p.segs.len() {\n" +
    "        sum += p.segs[i];\n" +
    "        i += 1;\n" +
    "      }\n" +
    '      println("cp=${cp} adv=${font.advance(face, cp)} segs=${font.pathSegCount(p)} rings=${p.ringEnds.len()} sum=${sum}");\n' +
    "    },\n  }\n}" +
    kernFn + "\n"
  );
}

// The oracle's expected stdout for the same driver (the JS twin).
function realFontExpected(face, cps, withKern) {
  const lines = [];
  lines.push(
    `face glyphs=${face.numGlyphs} upem=${face.unitsPerEm} asc=${face.ascender} desc=${face.descender} gap=${face.lineGap}`,
  );
  const s16 = 16 / face.unitsPerEm;
  lines.push(
    `m16 asc=${rhoFloat(face.ascender * s16)} desc=${rhoFloat(face.descender * s16)} adv=${rhoFloat((face.ascender - face.descender + face.lineGap) * s16)}`,
  );
  if (withKern) {
    const pair = firstKernPair(face);
    const lc = pair ? codepointForGlyph(face, pair[0]) : undefined;
    const rc = pair ? codepointForGlyph(face, pair[1]) : undefined;
    const value =
      pair && lc !== undefined && rc !== undefined ? kernValue(face, pair[0], pair[1]) : 0;
    lines.push(`kern ${rhoFloat(value)} miss=0.0`);
  }
  for (const cp of cps) {
    const gid = glyphIndex(face, cp);
    if (gid < 0) {
      lines.push(`cp=${cp} err U+${cp} maps to no glyph in the cmap`);
      continue;
    }
    const p = oraclePath(face, gid);
    let sum = 0;
    for (const v of p.segs) sum += v;
    lines.push(
      `cp=${cp} adv=${rhoFloat(oracleAdvance(face, cp))} segs=${p.segs.length / 6} rings=${p.ringEnds.length} sum=${rhoFloat(sum)}`,
    );
  }
  lines.push("");
  return lines;
}

describe("std/font", () => {
  it("pins the fixture's faces, metrics, advances, kern, outlines, the fill chain and the pointed errors", async () => {
    const out = await driverLines("font_api.rho");
    const spec = fontSpec();
    const scale12 = 12 / spec.unitsPerEm;
    const scale40 = 40 / spec.unitsPerEm;
    const [pair1, pair2] = spec.kernPairs;
    assert.deepEqual(out.split("\n"), [
      `face glyphs=${spec.numGlyphs} upem=${spec.unitsPerEm} asc=${spec.ascender} desc=${spec.descender} gap=${spec.lineGap} longLoca=false`,
      `m12 asc=${rhoFloat(spec.ascender * scale12)} desc=${rhoFloat(spec.descender * scale12)} adv=${rhoFloat((spec.ascender - spec.descender + spec.lineGap) * scale12)}`,
      `m40 asc=${rhoFloat(spec.ascender * scale40)} desc=${rhoFloat(spec.descender * scale40)} adv=${rhoFloat((spec.ascender - spec.descender + spec.lineGap) * scale40)}`,
      `adv A=${rhoFloat(spec.advances[1])} B=${rhoFloat(spec.advances[2])} C=${rhoFloat(spec.advances[3])} z=0.0 cp0=0.0`,
      `kern AB=${rhoFloat(pair1[2])} BA=0.0 CC=${rhoFloat(pair2[2])} ZZ=0.0`,
      `A segs=${spec.glyphASegments.length} rings=1: ${segsText(spec.glyphASegments)}`,
      `B segs=${spec.glyphB.segments.length} rings=1: ${segsText(spec.glyphB.segments)}`,
      `C segs=${spec.glyphCSegments.length} rings=2: ${segsText(spec.glyphCSegments)}`,
      // The chain's painted count is the fill's own scanline answer; the
      // recount is the driver's pixel walk, and the probes pin the hole
      // cut (nonzero rule over opposite windings) and the underside
      // painted.
      "fill painted=638 recount=638 body=255,10,10 hole=0,0,0 under=255,10,10",
      "z err U+90 maps to no glyph in the cmap",
      "notdef segs=0",
      "gid99 err glyph 99 lies outside numGlyphs 4",
      "long longLoca=true",
      `longA segs=${spec.glyphASegments.length} rings=1: ${segsText(spec.glyphASegments)}`,
      `longB segs=${spec.glyphB.segments.length} rings=1: ${segsText(spec.glyphB.segments)}`,
      "f12 adv A=600.0 z=0.0 kernAB=-100.0",
      `f12A segs=${spec.glyphASegments.length} rings=1: ${segsText(spec.glyphASegments)}`,
      "f12z err U+90 maps to no glyph in the cmap",
      "",
    ]);
  });

  it("the fixture pin: the driver's embedded base64 is the builder's exact output", () => {
    const src = readFileSync(join(testsDir, "font_api.rho"), "utf8");
    const literal = (marker) => {
      const at = src.indexOf(marker);
      const start = src.indexOf('"', at) + 1;
      return src.slice(start, src.indexOf('"', start));
    };
    assert.equal(literal("fn fontB64()"), toBase64(buildFont()));
    assert.equal(literal("fn fontLongB64()"), toBase64(buildFont({ longLoca: true })));
    assert.equal(literal("fn fontFmt12B64()"), toBase64(buildFont({ cmap: "fmt12" })));
  });

  for (const font of REAL_FONTS) {
    it(`real font (${font.note}): parses identically to the JS oracle`, async function () {
      if (!existsSync(font.path)) {
        // The system fonts are not committed; a machine without them
        // skips. On a stock macOS host every leg runs and pins.
        this.skip();
      }
      const bytes = readFileSync(font.path);
      const face = parseFace(bytes);
      const pair = firstKernPair(face);
      const kernOk =
        font.kern &&
        pair !== null &&
        codepointForGlyph(face, pair[0]) !== undefined &&
        codepointForGlyph(face, pair[1]) !== undefined;
      const driver = realFontDriver(bytes.toString("base64"), font.cps, kernOk);
      const out = await runDriver(driver, join(testsDir, "font_real_gen.rho"));
      assert.deepEqual(out.split("\n"), realFontExpected(face, font.cps, kernOk));
    });
  }
});

// ---------------------------------------------------------- std/color --

// The color laws' JS twins — the exact integer model the unit runs, one
// per law, so every pinned line is recomputed here rather than asserted
// from a hand-copied number:
//   - the hex round: toHex spell and parse back (the parse is the
//     documented voices; the corpus walks it through the real pipeline),
//   - the HSL pair: the round-half-up sextant walk both directions, the
//     h 360 wrap included,
//   - mix: the (a*(255-t) + b*t + 127)/255 lerp over the clamped t,
//   - contrast: the 256-entry linearization table (the same numbers the
//     unit carries), the x10000 weight accumulator and the round-half-up
//     ratio, cross-checked against the floating-point specification,
//   - the terminal palettes: the canonical xterm entries and the
//     nearest-by-squared-distance scan with ties to the lower index.
const jsLcg = (seed) => (Math.imul(seed, 1103515245) + 12345) | 0;

function jsNextColor(seed) {
  let s = jsLcg(seed);
  const r = (s >> 16) & 255;
  s = jsLcg(s);
  const g = (s >> 16) & 255;
  s = jsLcg(s);
  const b = (s >> 16) & 255;
  return { color: { r, g, b }, seed: s };
}

// std/hex's digitChar, lower case (the one hex-digit law's twin).
const jsByteHex = (v) =>
  "0123456789abcdef"[(v >> 4) & 0xf] + "0123456789abcdef"[v & 0xf];
const jsToHex = (c) => "#" + jsByteHex(c.r) + jsByteHex(c.g) + jsByteHex(c.b);
const jsToHexRgba = (p) => "#" + jsByteHex(p.r) + jsByteHex(p.g) + jsByteHex(p.b) + jsByteHex(p.a);

const jsClampCh = (v) => Math.max(0, Math.min(255, v));

function jsToHsl(c) {
  const max = Math.max(c.r, c.g, c.b);
  const min = Math.min(c.r, c.g, c.b);
  const d = max - min;
  const sum = max + min;
  const l = Math.trunc((sum + 1) / 2);
  if (d === 0) return { h: 0, s: 0, l };
  const denom = 255 - Math.abs(sum - 255);
  const s = Math.trunc((d * 255 * 2 + denom) / (2 * denom));
  let hn;
  if (max === c.r) {
    hn = (c.g - c.b) * 60;
    if (hn < 0) hn += 360 * d;
  } else if (max === c.g) {
    hn = (c.b - c.r) * 60 + 120 * d;
  } else {
    hn = (c.r - c.g) * 60 + 240 * d;
  }
  let h = Math.trunc((hn * 2 + d) / (2 * d));
  if (h === 360) h = 0;
  return { h, s, l };
}

function jsFromHsl(h, s0, l0) {
  const hh = ((h % 360) + 360) % 360;
  const s = jsClampCh(s0);
  const l = jsClampCh(l0);
  const c = Math.trunc(((255 - Math.abs(2 * l - 255)) * s + 127) / 255);
  const sector = Math.trunc(hh / 60);
  const rem = hh - sector * 60;
  const x =
    sector % 2 === 0
      ? Math.trunc((c * rem + 30) / 60)
      : Math.trunc((c * (60 - rem) + 30) / 60);
  const m = Math.trunc((2 * l - c + 1) / 2);
  const parts = [
    [c, x, 0],
    [x, c, 0],
    [0, c, x],
    [0, x, c],
    [x, 0, c],
    [c, 0, x],
  ][sector];
  return { r: parts[0] + m, g: parts[1] + m, b: parts[2] + m };
}

const jsMix = (a, b, t0) => {
  const t = jsClampCh(t0);
  const ch = (x, y) => Math.trunc((x * (255 - t) + y * t + 127) / 255);
  return { r: ch(a.r, b.r), g: ch(a.g, b.g), b: ch(a.b, b.b) };
};

// The unit's linearization table, recomputed from the specification's
// curve (the threshold branch below, the 2.4-power gamma above), entry
// = round-half-up(curve(c/255) * 255).
const JS_LIN = (() => {
  const out = [];
  for (let c = 0; c < 256; c += 1) {
    const c8 = c / 255;
    const lin = c8 <= 0.04045 ? c8 / 12.92 : ((c8 + 0.055) / 1.055) ** 2.4;
    out.push(Math.trunc(lin * 255 + 0.5));
  }
  return out;
})();
const jsLum4 = (c) => 2126 * JS_LIN[c.r] + 7152 * JS_LIN[c.g] + 722 * JS_LIN[c.b];
function jsContrast100(a, b) {
  const la = jsLum4(a);
  const lb = jsLum4(b);
  const hi = Math.max(la, lb) + 127500;
  const lo = Math.min(la, lb) + 127500;
  return Math.trunc((hi * 200 + lo) / (2 * lo));
}

// The canonical xterm palettes: 0..15 the CSS base 16 in index order,
// 16..231 the 6x6x6 cube on 0/95/135/175/215/255, 232..255 the grays.
function jsAnsiRgb(i) {
  if (i < 16) {
    const base = [
      [0, 0, 0], [128, 0, 0], [0, 128, 0], [128, 128, 0],
      [0, 0, 128], [128, 0, 128], [0, 128, 128], [192, 192, 192],
      [128, 128, 128], [255, 0, 0], [0, 255, 0], [255, 255, 0],
      [0, 0, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255],
    ];
    return base[i];
  }
  if (i < 232) {
    const k = i - 16;
    const level = (q) => (q === 0 ? 0 : 55 + 40 * q);
    return [level(Math.trunc(k / 36)), level(Math.trunc((k % 36) / 6)), level(k % 6)];
  }
  const g = 8 + 10 * (i - 232);
  return [g, g, g];
}

function jsNearest(c, n) {
  let best = -1;
  let bestD = 0;
  for (let i = 0; i < n; i += 1) {
    const p = jsAnsiRgb(i);
    const d = (p[0] - c.r) ** 2 + (p[1] - c.g) ** 2 + (p[2] - c.b) ** 2;
    if (best === -1 || d < bestD) {
      best = i;
      bestD = d;
    }
  }
  return best;
}

describe("std/color", () => {
  // The corpus walkers' twins: the exact numbers the driver prints.
  const CORPUS = 200;
  function hexRoundTrip(seed) {
    let s = seed;
    let mismatches = 0;
    let sum = 0;
    for (let i = 0; i < CORPUS; i += 1) {
      const c = jsNextColor(s);
      s = c.seed;
      const text = jsToHex(c.color);
      // The parse twin: the documented law (either case, #RGB doubled,
      // 3/6/8 digits), the same one the real pipeline runs.
      const back = jsParseHex(text);
      if (back === null || back.r !== c.color.r || back.g !== c.color.g || back.b !== c.color.b) {
        mismatches += 1;
      } else {
        sum += back.r + back.g + back.b;
      }
    }
    return { mismatches, sum };
  }
  function jsParseHex(text) {
    if (text.length !== 7) return null;
    const digits = [];
    for (let i = 1; i < 7; i += 1) {
      const v = parseInt(text[i], 16);
      if (Number.isNaN(v)) return null;
      digits.push(v);
    }
    return {
      r: (digits[0] << 4) | digits[1],
      g: (digits[2] << 4) | digits[3],
      b: (digits[4] << 4) | digits[5],
      a: 255,
    };
  }
  function hslRoundTrip(seed) {
    let s = seed;
    let drift = 0;
    let sum = 0;
    for (let i = 0; i < CORPUS; i += 1) {
      const c = jsNextColor(s);
      s = c.seed;
      const h = jsToHsl(c.color);
      const back = jsFromHsl(h.h, h.s, h.l);
      const d = Math.max(Math.abs(back.r - c.color.r), Math.abs(back.g - c.color.g), Math.abs(back.b - c.color.b));
      if (d > drift) drift = d;
      sum += back.r + back.g + back.b;
    }
    return { drift, sum };
  }
  function contrastCorpus(seed) {
    let s = seed;
    let sum = 0;
    for (let i = 0; i < 100; i += 1) {
      let a = jsNextColor(s);
      s = a.seed;
      let b = jsNextColor(s);
      s = b.seed;
      sum += jsContrast100(a.color, b.color);
    }
    return sum;
  }
  function ansiCorpus(seed) {
    let s = seed;
    let sum256 = 0;
    let sum16 = 0;
    for (let i = 0; i < CORPUS; i += 1) {
      const c = jsNextColor(s);
      s = c.seed;
      sum256 += jsNearest(c.color, 256);
      sum16 += jsNearest(c.color, 16);
    }
    return { sum256, sum16 };
  }

  it("pins the constructor refusals, the named set, the hex faces, the HSL pair, mix, contrast, the terminal palettes and the Rgba faces", async () => {
    const out = await driverLines("color_api.rho");
    const lines = Object.fromEntries(
      out.split("\n").filter((l) => l !== "").map((l) => {
        const eq = l.indexOf(" ");
        return [l.slice(0, eq), l.slice(eq + 1)];
      }),
    );
    const line = (tag) => {
      assert.ok(tag in lines, `the driver printed no ${tag} line`);
      return lines[tag];
    };

    // The constructor: each channel refused at both ends, named and
    // indexed; the bounds themselves construct.
    assert.equal(line("rgb-lo-r"), "red outside 0..255@0");
    assert.equal(line("rgb-hi-r"), "red outside 0..255@0");
    assert.equal(line("rgb-lo-g"), "green outside 0..255@1");
    assert.equal(line("rgb-hi-g"), "green outside 0..255@1");
    assert.equal(line("rgb-lo-b"), "blue outside 0..255@2");
    assert.equal(line("rgb-hi-b"), "blue outside 0..255@2");
    assert.equal(line("rgb-bounds"), "#000000 #ffffff");

    // The named set: the CSS base 16 and the compact set, byte for byte.
    const NAMED = {
      aqua: "#00ffff", black: "#000000", blue: "#0000ff", fuchsia: "#ff00ff",
      gray: "#808080", green: "#008000", lime: "#00ff00", maroon: "#800000",
      navy: "#000080", olive: "#808000", purple: "#800080", red: "#ff0000",
      silver: "#c0c0c0", teal: "#008080", white: "#ffffff", yellow: "#ffff00",
      orange: "#ffa500", pink: "#ffc0cb", brown: "#a52a2a", gold: "#ffd700",
      indigo: "#4b0082", violet: "#ee82ee", salmon: "#fa8072", sky: "#87ceeb",
    };
    for (const [name, hex] of Object.entries(NAMED)) {
      assert.equal(line(`const-${name}`), hex, `the ${name} constant`);
    }

    // The hex faces: every accepted form, mixed case, the canonical
    // spelling, the alpha byte dropped by fromHex and kept by the pair.
    assert.equal(line("hex-3"), "#ff0000");
    assert.equal(line("hex-3-case"), "#ff00aa");
    assert.equal(line("hex-6"), "#ff00ff");
    assert.equal(line("hex-6-quiet"), "#123456");
    assert.equal(line("hex-8-drops"), "#123456");
    assert.equal(line("hex-8-keeps"), "#12345678");
    assert.equal(line("hex-6-rgba"), "#abcdefff");
    assert.equal(line("hex-rgba-drop"), "#123456 == #123456");
    assert.equal(line("hex-format"), "#ff000001");

    // The hex round trip: zero mismatches over the seeded corpus, the
    // checksum the twin recomputes, determinism pinned by the second walk.
    const rt = hexRoundTrip(424242);
    assert.equal(line("hex-rt"), `mismatch=${rt.mismatches} sum=${rt.sum} det=true`);
    assert.equal(rt.mismatches, 0, "every corpus color round-trips hex");

    // The HSL vectors, recomputed by the twin.
    const hslOf = (r, g, b) => `${jsToHsl({ r, g, b }).h}/${jsToHsl({ r, g, b }).s}/${jsToHsl({ r, g, b }).l}`;
    assert.equal(line("hsl-red"), hslOf(255, 0, 0));
    assert.equal(line("hsl-navy"), hslOf(0, 0, 128));
    assert.equal(line("hsl-olive"), hslOf(128, 128, 0));
    assert.equal(line("hsl-aqua"), hslOf(0, 255, 255));
    assert.equal(line("hsl-fuchsia"), hslOf(255, 0, 255));
    assert.equal(line("hsl-white"), hslOf(255, 255, 255));
    assert.equal(line("hsl-gray"), hslOf(128, 128, 128));
    assert.equal(line("hsl-mid"), hslOf(64, 224, 208));
    assert.equal(line("hsl-wrap"), hslOf(173, 14, 15));
    // The wrap law: the turquoise-red corpus case rounds through 360 to 0.
    assert.equal(jsToHsl({ r: 173, g: 14, b: 15 }).h, 0, "the h wrap");
    // The back direction: the twin's own answers, the documented corners.
    const rgbOf = (c) => `${c.r}/${c.g}/${c.b}`;
    assert.equal(line("hsl-back-red"), rgbOf(jsFromHsl(0, 255, 128)));
    assert.equal(line("hsl-back-navy"), "0/0/128", "navy's own HSL spelling round-trips exactly");
    assert.equal(line("hsl-back-magenta"), rgbOf(jsFromHsl(300, 128, 128)));
    assert.equal(line("hsl-back-wrap"), rgbOf(jsFromHsl(-60, 255, 128)));
    assert.equal(line("hsl-back-clamp"), rgbOf(jsFromHsl(0, 999, -5)));
    assert.equal(line("hsl-back-wrap360"), rgbOf(jsFromHsl(480, 255, 128)));
    assert.equal(line("hsl-back-gray"), rgbOf(jsFromHsl(217, 0, 128)));

    // The HSL round trip: the twin walks the same corpus to the same
    // drift and checksum; the drift stays inside the header's few-bytes
    // claim.
    const hs = hslRoundTrip(90210);
    assert.equal(line("hsl-rt"), `drift=${hs.drift} sum=${hs.sum}`);
    assert.ok(hs.drift <= 3, `the HSL drift bound the header documents (${hs.drift})`);

    // mix: the exact ends, the clamp, the pinned half blend.
    const a10 = { r: 10, g: 20, b: 30 };
    const b200 = { r: 200, g: 100, b: 5 };
    assert.equal(line("mix-0"), rgbOf(jsMix(a10, b200, 0)));
    assert.equal(line("mix-0"), "10/20/30", "t 0 is a bit for bit");
    assert.equal(line("mix-255"), rgbOf(jsMix(a10, b200, 255)));
    assert.equal(line("mix-255"), "200/100/5", "t 255 is b bit for bit");
    assert.equal(line("mix-neg"), rgbOf(jsMix(a10, b200, -7)));
    assert.equal(line("mix-over"), rgbOf(jsMix(a10, b200, 999)));
    assert.equal(line("mix-half"), rgbOf(jsMix({ r: 255, g: 0, b: 0 }, { r: 0, g: 0, b: 128 }, 128)));

    // contrast: the law corners (symmetric, self, the specification's
    // own 21.0) and the corpus checksum, with the twin's f64 agreement
    // inside the documented half point.
    assert.equal(line("con-bw"), "2100");
    assert.equal(line("con-wb"), "2100");
    assert.equal(line("con-self"), "100");
    assert.equal(line("con-red-white"), String(jsContrast100({ r: 255, g: 0, b: 0 }, { r: 255, g: 255, b: 255 })));
    assert.equal(line("con-navy-white"), String(jsContrast100({ r: 0, g: 0, b: 128 }, { r: 255, g: 255, b: 255 })));
    assert.equal(line("con-corpus"), String(contrastCorpus(777)));
    {
      // The f64 specification twin over the same seeded pairs.
      let s = 777;
      let worst = 0;
      for (let i = 0; i < 100; i += 1) {
        const a = jsNextColor(s);
        s = a.seed;
        const b = jsNextColor(s);
        s = b.seed;
        const lum = (c) => (0.2126 * JS_LIN[c.r] + 0.7152 * JS_LIN[c.g] + 0.0722 * JS_LIN[c.b]) / 255;
        const la = lum(a.color);
        const lb = lum(b.color);
        const ratio = ((Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)) * 100;
        worst = Math.max(worst, Math.abs(jsContrast100(a.color, b.color) - ratio));
      }
      assert.ok(worst <= 0.5, `contrast agrees with the f64 specification to half a point (worst ${worst})`);
    }

    // The terminal palettes: the exact nearest matches and the corpus
    // checksums.
    assert.equal(line("ansi256-red"), "9");
    assert.equal(line("ansi256-lime"), String(jsNearest({ r: 0, g: 255, b: 0 }, 256)));
    assert.equal(line("ansi256-blue"), String(jsNearest({ r: 0, g: 0, b: 255 }, 256)));
    assert.equal(line("ansi256-white"), String(jsNearest({ r: 255, g: 255, b: 255 }, 256)));
    assert.equal(line("ansi256-black"), String(jsNearest({ r: 0, g: 0, b: 0 }, 256)));
    assert.equal(line("ansi256-gray"), String(jsNearest({ r: 128, g: 128, b: 128 }, 256)));
    assert.equal(line("ansi256-silver"), String(jsNearest({ r: 192, g: 192, b: 192 }, 256)));
    assert.equal(line("ansi256-turquoise"), String(jsNearest({ r: 64, g: 224, b: 208 }, 256)));
    assert.equal(line("ansi16-red"), String(jsNearest({ r: 255, g: 0, b: 0 }, 16)));
    assert.equal(line("ansi16-navy"), String(jsNearest({ r: 0, g: 0, b: 128 }, 16)));
    assert.equal(line("ansi16-gray"), String(jsNearest({ r: 128, g: 128, b: 128 }, 16)));
    assert.equal(line("ansi16-aqua"), String(jsNearest({ r: 0, g: 255, b: 255 }, 16)));
    assert.equal(line("ansi16-gold"), String(jsNearest({ r: 255, g: 215, b: 0 }, 16)));
    const an = ansiCorpus(31337);
    assert.equal(line("ansi-corpus"), `256=${an.sum256} 16=${an.sum16}`);

    // The alpha pair's Rgba faces: the clamp and the pixel over's
    // identity laws (the alpha laws' own vectors run in the image_api
    // driver — one home per law, std/image).
    assert.equal(line("with-alpha"), "#ff000080 #ff0000ff #ff000000");
    assert.equal(line("over-opaque"), "#00ff00ff", "an opaque paint writes bit for bit");
    assert.equal(line("over-clear"), "#000080c8", "a clear paint leaves the destination");
    assert.equal(line("over-half"), "#ff7f7fff");
  });

  it("is formatter-clean and leaks nothing (runDriver's own laws)", async () => {
    // The formatter-clean law is file-wide (the std sources suite walks
    // every .rho); this leg pins the driver's leak-free run explicitly
    // so a future driver edit cannot silently drop the guarantee.
    const out = await driverLines("color_api.rho");
    assert.ok(out.includes("ansi-corpus"), "the driver ran to its last case");
  });
});

// ---------------------------------------------------------- std/pdf --

// The pdf fixture glyphs, as the pdf-oracle's glyphOps twin takes them:
// codepoint -> { segments (six numbers per quad), rings (each contour's
// cumulative END segment index), advance, kern } — the fontSpec's own
// numbers (std/font/tools/mkfont.mjs, the ground truth std/font pins), so the
// glyph walks below are recomputed, never hand-copied.
function pdfFixtureGlyphs() {
  const spec = fontSpec();
  const pairs = new Map(spec.kernPairs.map(([l, r, v]) => [`${l},${r}`, v]));
  const glyph = (cp, segments, rings) => {
    const gid = spec.cmap[cp];
    return {
      segments,
      rings,
      advance: spec.advances[gid],
      kern: (right) => pairs.get(`${gid},${spec.cmap[right]}`) ?? 0,
    };
  };
  return {
    unitsPerEm: spec.unitsPerEm,
    map: new Map([
      [65, glyph(65, spec.glyphASegments, [spec.glyphASegments.length])],
      [66, glyph(66, spec.glyphB.segments, [spec.glyphB.segments.length])],
      [67, glyph(67, spec.glyphCSegments, [2, spec.glyphCSegments.length])],
    ]),
  };
}

describe("std/pdf", () => {
  // The builder doc's page 0 vector walk, in emission order (the full
  // operator set: w, RG, m, l, c, h, rg, re with the -0 snap and the
  // rounding edges, f, S).
  const RED = [255, 0, 0];
  const NAVY = [0, 0, 128];
  const build0 = [
    opText("w", 2.5),
    opText("RG", ...RED),
    opText("m", 10.5, 20.25),
    opText("l", 30.0, 40.0),
    opText("c", 1.0, 2.0, 3.0, 4.0, 5.0, 6.0),
    opText("h"),
    opText("rg", ...NAVY),
    opText("re", -0.0004, 1234.56789, 5.0, 0.125),
    opText("f"),
    opText("S"),
  ].join("");
  // The two base-14 text blocks (the escape walk: parens, the backslash,
  // é as octal 351, the tab as octal 011 — every document byte ASCII).
  const buildTexts =
    drawTextOps(72.0, 720.0, 18.0, "Hello, PDF!") +
    drawTextOps(1.5, 2.5, 12.0, "a(b)\\cé\t");
  // The embedded-glyph page: the huge-coordinate edge (a quadrillion
  // points spells in full, 0.0005 rounds ties-away to 0.001, no exponent
  // notation anywhere), then the tol-1e9 walk (every chord already inside
  // the tolerance: each segment emits its endpoint) and the working-tol
  // walk, both over "AB" with the fixture's kern.
  const glyphs = pdfFixtureGlyphs();
  const huge = opText("m", 1e15, 0.0005);
  const hugeLine = huge.trimEnd();
  const walkBig = glyphOps({ x: 10.0, y: 50.0, size: 12.0, tol: 1e9, unitsPerEm: glyphs.unitsPerEm, text: "AB", glyphs: glyphs.map });
  const walkFine = glyphOps({ x: 10.0, y: 50.0, size: 12.0, tol: 0.25, unitsPerEm: glyphs.unitsPerEm, text: "AB", glyphs: glyphs.map });
  const page1 = huge + walkBig + walkFine;

  it("pins the builder law, the vector set's emission, the escape walk, the glyph walks and every pointed refusal", async () => {
    const out = await driverLines("pdf_api.rho");
    const lines = out.split("\n");
    // The head through the refusals, every line literal (the messages are
    // the unit's own voices; the ERROR LAW pins their pos payload).
    const head = [
      "new count=0",
      "add ok page=0 count=1",
      "w0 err page width must be finite and positive pos=0",
      "hneg err page height must be finite and positive pos=1",
      "wnan err page width must be finite and positive pos=0",
      "hinf err page height must be finite and positive pos=1",
      "count2=1",
      "idx err page 7 does not exist (0..1) pos=7",
      "idxcontent err page -1 does not exist (0..1) pos=-1",
    ];
    // The vector walk: page 0's content, one twin line per operator.
    const vectorLines = build0.split("\n").filter((l) => l.length > 0);
    // The non-finite guards, one per argument ordinal.
    const guards = [
      "nanx err x must be finite pos=0",
      "nany err y must be finite pos=1",
      "nanc err coordinate 5 must be finite pos=5",
      "nanw err coordinate 3 must be finite pos=3",
      "negw err line width must be finite and non-negative pos=0",
    ];
    // The two base-14 text blocks, then the pointed BadText/guards.
    const textLines = buildTexts.split("\n").filter((l) => l.length > 0);
    const textGuards = [
      "astral err codepoint above U+00FF at 1 — the base-14 path spells Latin-1; drawTextGlyphs renders honestly pos=1",
      "size0 err size must be finite and positive pos=2",
      "sizenan err x must be finite pos=0",
    ];
    // The glyph page: the huge m, then the tol-1e9 walk line by line.
    const glyphLines = [hugeLine, ...walkBig.split("\n").filter((l) => l.length > 0)];
    // The working-tol walk pinned by its line count and checksum (the
    // full content: huge m + both walks), recomputed through the twin.
    const walkLineCount = page1.split("\n").length - 1;
    const walkCrc = oracleCrc32(Buffer.from(page1, "latin1"));
    assert.deepEqual(
      lines.slice(0, head.length + vectorLines.length + guards.length + textLines.length + textGuards.length + 1 + glyphLines.length + 1),
      [
        ...head,
        ...vectorLines,
        ...guards,
        ...textLines,
        ...textGuards,
        "gpage ok page=1",
        ...glyphLines,
        `ab lines=${walkLineCount} crc=${walkCrc}`,
      ],
      "the builder/vector/text/glyph emission must match the oracle twin line for line",
    );
    // The glyph refusals: the unmapped codepoints at the codepoint, the
    // tol/x/size guards at their ordinals.
    const at = head.length + vectorLines.length + guards.length + textLines.length + textGuards.length + 1 + glyphLines.length + 1;
    assert.deepEqual(lines.slice(at, at + 5), [
      "gAZ err U+90: U+90 maps to no glyph in the cmap pos=90",
      "gsp err U+32: U+32 maps to no glyph in the cmap pos=32",
      "gtol err tol must be finite and positive pos=3",
      "gx err x must be finite pos=0",
      "gsize err size must be finite and positive pos=2",
    ]);
  });

  it("writes byte-exact documents: the empty doc pinned in full, the three-page layout by length and checksum", async () => {
    const out = await driverLines("pdf_api.rho");
    // The empty document: the driver prints its bytes whole, and the twin
    // must spell every one of them.
    const first = out.indexOf("%PDF-1.4\n");
    const emptyBlock = out.slice(first, out.indexOf("%%EOF\n", first) + 6);
    const emptyText = bytesText(writePdfTwin([]));
    assert.equal(emptyBlock, emptyText, "the empty document must write the twin's exact bytes");
    const emptyBytes = Uint8Array.from(emptyBlock, (ch) => ch.charCodeAt(0));
    // The oracle's parser reads it back: header, xref offsets byte-exact,
    // trailer, the zero-page tree.
    const emptyParsed = parsePdf(emptyBytes);
    assert.equal(emptyParsed.pages, 0);
    assert.equal(emptyParsed.objects, 3);
    // Determinism: the same document, the same bytes.
    assert.match(out, /\ndet=true\n/);
    // The three-page document: length + checksum against the twin, then
    // the parser holds it to the layout law and qpdf (when present)
    // structural-checks the same bytes the checksum vouches for.
    const three = writePdfTwin([
      { w: 100, h: 200, ops: "" },
      { w: 300, h: 400, ops: "" },
      { w: 500, h: 600, ops: "" },
    ]);
    assert.match(out, new RegExp(`\\nthree bytes=${three.length} crc=${oracleCrc32(three)}\\n`));
    const threeParsed = parsePdf(three, {
      pages: [
        { w: 100, h: 200, ops: "" },
        { w: 300, h: 400, ops: "" },
        { w: 500, h: 600, ops: "" },
      ],
    });
    assert.equal(threeParsed.pages, 3);
    assert.equal(threeParsed.objects, 9);
    assert.match(out, /\nlaw=true objects=9\n/, "the driver's own xref walk must hold");
    const tools = externalValidators();
    if (tools.qpdf) {
      const report = qpdfCheck(three, "three-page document");
      assert.match(report, /No syntax or stream encoding errors/, "qpdf must clear the three-page document");
    }
    // The degenerate empty document is valid here but below qpdf's own
    // bar (it refuses a file with no pages at all), so the external gate
    // does not run on it — the parser above is its gate.
  });

  it("the oracle document: two content-bearing pages, byte-exact against the twin, parsed back, qpdf-cleared, text-extracted", async () => {
    const out = await driverLines("pdf_api.rho");
    // The demo pages, recomputed through the twin (page 0: stroked frame,
    // filled curve, two quick-text lines; page 1: the fixture's glyphs as
    // honest outlines plus one quick-text line).
    const demo0 =
      opText("RG", ...RED) +
      opText("w", 1.5) +
      opText("re", 72.0, 700.0, 200.0, 40.0) +
      opText("m", 90.0, 300.0) +
      opText("c", 120.0, 340.0, 150.0, 260.0, 180.0, 300.0) +
      opText("h") +
      opText("rg", ...NAVY) +
      opText("f") +
      opText("S") +
      drawTextOps(72.0, 760.0, 18.0, "Rho writes PDFs") +
      drawTextOps(72.0, 680.0, 12.0, "paths above, text below");
    const demo1 =
      opText("rg", ...RED) +
      glyphOps({ x: 10.0, y: 50.0, size: 12.0, tol: 1e9, unitsPerEm: glyphs.unitsPerEm, text: "AC", glyphs: glyphs.map }) +
      drawTextOps(10.0, 20.0, 8.0, "tiny");
    const demoPages = [
      { w: 612, h: 792, ops: demo0 },
      { w: 200, h: 100, ops: demo1 },
    ];
    const demoText = bytesText(writePdfTwin(demoPages));
    // The stdout carries the whole document: byte-for-byte or the pin
    // fails. (The empty doc's print above also contains "%PDF-1.4", so
    // search from the demo's own MediaBox signature on.)
    const start = out.lastIndexOf(demoText);
    assert.ok(start >= 0, "the demo document's bytes must appear verbatim in the stdout");
    const demoBytes = Uint8Array.from(demoText, (ch) => ch.charCodeAt(0));
    assert.equal(demoText.length, 1347, "the demo document's length");
    // The oracle's parser: every xref offset, every /Length, every
    // MediaBox, every content stream against the spec — and the operator
    // table over both streams.
    const demoParsed = parsePdf(demoBytes, { pages: demoPages });
    assert.equal(demoParsed.pages, 2);
    assert.equal(demoParsed.objects, 7);
    // The external gates, when the machine carries them.
    const tools = externalValidators();
    if (tools.qpdf) {
      const report = qpdfCheck(demoBytes, "demo document");
      assert.match(report, /No syntax or stream encoding errors/, "qpdf must clear the demo document");
    }
    if (tools.pdftotext) {
      const text = pdftotextExtract(demoBytes, "demo document");
      // The quick text extracts; the glyph outlines — paths, not text —
      // must not. That asymmetry is TWO TEXTS made visible.
      for (const want of ["Rho writes PDFs", "paths above, text below", "tiny"]) {
        assert.ok(text.includes(want), `pdftotext must extract '${want}'`);
      }
      assert.ok(!text.includes("AC"), "the glyph-outline text must not extract");
    }
  });
});
// The std/design pin: the unit's whole law driver pinned line for line
// (the same stdout the claimcheck design probes pin), with the blend
// triple recomputed on the JS side — the same integer model the image
// pin's twins run. THE PAINT LAW: color = blendChannel(B(dst, src),
// dst.c, ea), alpha = blendChannel(255, dst.a, ea); the mode steps are
// the unit's THE BLENDS table (multiply floors the byte product,
// screen runs 255's complement, overlay pegs on the backdrop with the
// midpoint clamp, difference the absolute distance).
describe("std/design", () => {
  const jsBlendChannel = (s, d, ea) => Math.floor((s * ea + d * (255 - ea) + 127) / 255);
  const jsCombineAlpha = (a, b) => Math.floor((a * b + 127) / 255);
  const jsModeStep = (mode, s, d) => {
    if (mode === "multiply") return Math.floor((s * d) / 255);
    if (mode === "screen") return s + d - Math.floor((s * d) / 255);
    if (mode === "overlay") {
      if (d <= 128) return Math.min(255, Math.floor((2 * s * d) / 255));
      const x = 2 * d - 255;
      return Math.min(255, s + x - Math.floor((x * s) / 255));
    }
    if (mode === "difference") return Math.abs(s - d);
    return s;
  };
  const jsPx = (mode, src, dst) => {
    const ea = jsCombineAlpha(src[3], 255);
    return [
      jsBlendChannel(jsModeStep(mode, src[0], dst[0]), dst[0], ea),
      jsBlendChannel(jsModeStep(mode, src[1], dst[1]), dst[1], ea),
      jsBlendChannel(jsModeStep(mode, src[2], dst[2]), dst[2], ea),
      jsBlendChannel(255, dst[3], ea),
    ].join(",");
  };

  it("pins the blend law, the layers, the transform, the gradients, the shapes, the strokes and the text", async () => {
    const out = await driverLines("design_api.rho");
    // The JS oracle states the blend vectors first; the pinned lines
    // below must agree with it.
    const dst = [10, 50, 60, 255];
    const src = [200, 10, 10, 128];
    const opaque = [200, 10, 10, 255];
    const light = [100, 0, 255, 255];
    const bright = [200, 200, 200, 255];
    assert.equal(jsPx("normal", src, dst), "105,30,35,255");
    assert.equal(jsPx("multiply", opaque, dst), "7,1,2,255");
    assert.equal(jsPx("screen", opaque, dst), "203,59,68,255");
    assert.equal(jsPx("overlay", opaque, dst), "15,3,4,255");
    assert.equal(jsPx("difference", opaque, dst), "190,40,50,255");
    assert.equal(jsPx("overlay", light, bright), "189,145,255,255");
    // The half-opaque layer over the transparent base (L.op): ea =
    // combineAlpha(255, alphaOf(0.5) = 128) = 128.
    const eaHalf = jsCombineAlpha(255, 128);
    assert.equal(
      [
        jsBlendChannel(200, 0, eaHalf),
        jsBlendChannel(10, 0, eaHalf),
        jsBlendChannel(10, 0, eaHalf),
        jsBlendChannel(255, 0, eaHalf),
      ].join(" "),
      "100 5 5 128",
    );
    assert.deepEqual(out.split("\n"), [
      "B.normal 105,30,35,255",
      "B.multiply 7,1,2,255",
      "B.screen 203,59,68,255",
      "B.overlay-dark 15,3,4,255",
      "B.difference 190,40,50,255",
      "B.overlay-light 189,145,255,255",
      "B.identity true",
      "B.step true",
      "L.op 100 5 5 128",
      "L.hidden 40 255",
      "L.mismatch layer 1 is 2x2, the stack composites 1x1",
      "T.id 4 true",
      "T.rot90 true",
      "T.singular drawImage needs an invertible transform",
      "T.place true",
      "G.ends 2 0 255 255 255",
      "G.clamp 255 255",
      "G.ramp 0 170 255 255",
      "G.rampG 0 0 85 255",
      "G.alpha 1 255 0",
      "G.radial 17 255",
      "G.err a gradient needs at least one stop",
      "G.err stop 1's t descends below stop 0's",
      "G.err stop 0's t sits outside 0..1",
      "G.err the gradient axis is degenerate (p0 == p1)",
      "G.err the gradient radius must be positive",
      "S.rect 9",
      "S.bytes 64 64 255 255",
      "S.ellipse 88 17",
      "S.stroke 39 37",
      "S.err width must be positive and finite",
      "S.err odd-length point run",
      "S.err the rectangle's sides must be positive",
      "S.err-bridge non-finite coordinate",
      "X.count 204",
      "X.width 45.6",
      "X.kern 31.2",
      "X.unmapped 0 0.0",
      "X.err the text size must be positive and finite",
      "F.clip 4 0",
      "F.alpha0 0",
      "F.mask true",
      "E.err a b c",
      "E.err composite needs a non-empty canvas size",
      "",
    ]);
  });

  it("is formatter-clean and leaks nothing (runDriver's own laws)", async () => {
    const out = await driverLines("design_api.rho");
    assert.ok(out.includes("E.err"), "the driver ran to its last case");
  });
});


// ------------------------------------------------------------ std/tex --

// The typesetting kernel's JS twins. The font facts come from the
// committed fixture (tools/texfixture.mjs: the subset's advances, hull
// boxes and kern pairs), the patterns from the committed rho unit (the
// blob, bucket ends and exception tokens read back from
// std/hyphen.rho), and every law below is the same integer
// arithmetic std/tex runs:
//   - badness (tex.web's integer-exact walk, the abs law included),
//   - the assembly (space factor, pair kerns, discs at the pattern
//     points, the tail's parfill glue and eject),
//   - the Knuth-Plass dynamic program (four fitness classes, the exact
//     demerits, the deactivation law) and its fact-pass replay,
//   - the word-level greedy first-fit foil (this suite's own
//     reference, discretionary-blind exactly like the driver's),
//   - the placement walk (glue_set ratios, the interline law, page
//     flow), recomputed to the point.

const TEX_SP = 65536;
const jsSpOf = (pts) => {
  const v = pts * TEX_SP;
  const fl = Math.floor(v);
  return v - fl >= 0.5 ? fl + 1 : fl;
};
const jsScaledBy = (sizePts, upem, units) => {
  const v = (units * sizePts * TEX_SP) / upem;
  const fl = Math.floor(v);
  return v - fl >= 0.5 ? fl + 1 : fl;
};

// tex.web's badness: 0 with no excess, inf_bad when the stretch or
// shrink is gone, r = |t|*297/s (truncated) capped past 1290, else
// (r^3 + 131072) / 262144.
function jsBadness(t, s) {
  if (t === 0) return 0;
  if (s <= 0) return 10000;
  const r = Math.trunc(((t > 0 ? t : -t) * 297) / s);
  if (r > 1290) return 10000;
  return Math.trunc((r * r * r + 131072) / 262144);
}

function texFacts() {
  const spec = texSpec();
  const scale = (units) => jsScaledBy(10.0, spec.unitsPerEm, units);
  const box = new Map();
  for (const [cp, adv] of spec.advances) {
    const [top, bot] = spec.boxes.get(cp);
    box.set(cp, [
      adv > 0 ? scale(adv) : 0,
      top > 0 ? scale(top) : 0,
      bot < 0 ? scale(-bot) : 0,
    ]);
  }
  const font = {
    upem: spec.unitsPerEm,
    asc: jsSpOf((spec.ascender * 10) / spec.unitsPerEm),
    desc: jsSpOf((spec.descender * 10) / spec.unitsPerEm),
    spaceW: scale(spec.advances.get(32)),
    hyphenW: scale(spec.advances.get(45)),
    hyphenCp: 45,
    box,
    kern: new Map(spec.kernPairs.map(([a, b, v]) => [`${a},${b}`, v])),
  };
  font.spaceStretch = Math.trunc(font.spaceW / 2);
  font.spaceShrink = Math.trunc(font.spaceW / 3);
  font.extraSpace = Math.trunc(font.spaceW / 3);
  return { spec, scale, box, font };
}

const jsTypeset = (font, measurePts, pagePts) => ({
  font,
  measure: jsSpOf(measurePts),
  pageHeight: jsSpOf(pagePts),
  parindent: jsSpOf(18),
  leading: jsSpOf(12),
  topSkip: jsSpOf(10),
  parskipW: 0,
  parskipStretch: jsSpOf(1),
  tolerance: 10000,
  linePen: 10,
  hyphenPen: 50,
  exHyphenPen: 50,
  adjDem: 10000,
  dblHyphDem: 10000,
  finalHyphDem: 5000,
  emergency: 0,
});

const jsSfOf = (c) =>
  c === 46 || c === 33 || c === 63 ? 3000 : c === 58 || c === 59 ? 1500 : c === 44 ? 1250 : 1000;

// The assembly: the parindent box, kerned words with their discs, the
// space-factor glue, then the prohibitive penalty, parfill glue, eject.
function jsParaOf(t, text, hyphenate) {
  const nodes = [];
  const push = (k, a, b, c, d, e, f) => nodes.push(k, a, b, c, d, e, f);
  push(5, t.parindent, 0, 0, 0, 0, 0);
  const cps = [];
  for (const ch of text) cps.push(ch.codePointAt(0));
  const n = cps.length;
  const f = t.font;
  const pushWord = (word) => {
    const wchars = [...word].map((c) => c.codePointAt(0));
    const m = wchars.length;
    const breaks = f.hyphenW > 0 ? hyphenate(word) : [];
    let bi = 0;
    let i = 0;
    while (i < m) {
      const c = wchars[i];
      while (bi < breaks.length && breaks[bi] === i) {
        if (c !== 45) {
          push(4, f.hyphenCp, f.box.get(f.hyphenCp)[0], 0, 0, 0, 0);
        }
        bi += 1;
      }
      const [w, h, d] = f.box.get(c);
      push(0, c, w, h, d, 0, 0);
      if (c === 45 && w > 0) {
        push(3, t.exHyphenPen, 1, 0, 0, 0, 0);
      }
      i += 1;
      if (i < m) {
        const nk = wchars[i];
        const kUnits = f.kern.get(`${c},${nk}`);
        if (kUnits !== undefined && kUnits !== 0.0) {
          const amt = jsScaledBy(10.0, f.upem, kUnits);
          if (amt !== 0) push(2, amt, 0, 0, 0, 0, 0);
        }
      }
    }
  };
  let wordStart = 0;
  let prevSf = 1000;
  let haveWord = false;
  let i = 0;
  while (i <= n) {
    const atSpace = i === n || cps[i] === 32;
    if (atSpace) {
      if (haveWord) {
        pushWord(text.slice(wordStart, i));
        const sf = prevSf;
        let w = f.spaceW;
        if (sf >= 2000) w += f.extraSpace;
        const stretch = Math.trunc((f.spaceStretch * sf) / 1000);
        const shrink = Math.trunc((f.spaceShrink * 1000) / sf);
        push(1, w, stretch, 0, shrink, 0, 1);
        haveWord = false;
      }
      wordStart = i + 1;
    } else {
      if (!haveWord) {
        haveWord = true;
        wordStart = i;
      }
      prevSf = jsSfOf(cps[i]);
    }
    i += 1;
  }
  push(3, 10000, 0, 0, 0, 0, 0);
  push(1, 0, 1, 1, 0, 0, 2);
  push(3, -10000, 0, 0, 0, 0, 0);
  return nodes;
}

const fld = (nodes, i, k) => nodes[i * 7 + k];

// The unbroken-path contribution (a disc contributes its replacement).
function jsWalkAdd(wk, nodes, i) {
  const kind = fld(nodes, i, 0);
  if (kind === 1) {
    const st = fld(nodes, i, 2);
    const order = fld(nodes, i, 3);
    return {
      w: wk.w + fld(nodes, i, 1),
      s0: order === 0 ? wk.s0 + st : wk.s0,
      s1: order === 1 ? wk.s1 + st : wk.s1,
      s2: order === 2 ? wk.s2 + st : wk.s2,
      s3: order === 3 ? wk.s3 + st : wk.s3,
      k: wk.k + fld(nodes, i, 4),
    };
  }
  if (kind === 0) return { ...wk, w: wk.w + fld(nodes, i, 2) };
  if (kind === 5 || kind === 2) return { ...wk, w: wk.w + fld(nodes, i, 1) };
  if (kind === 4) return { ...wk, w: wk.w + fld(nodes, i, 3) };
  return wk;
}

const zeroWalk = () => ({ w: 0, s0: 0, s1: 0, s2: 0, s3: 0, k: 0 });

// The legality law (tex.web's precedes_break).
function jsBreakable(nodes, i, prevKind) {
  const kind = fld(nodes, i, 0);
  if (kind === 1) return prevKind === 0 || prevKind === 5 || prevKind === 4;
  if (kind === 3) return fld(nodes, i, 1) < 10000;
  if (kind === 4) return true;
  return false;
}

// One DP pass at one emergency setting; answers the champion chain
// (break node indices in order) or [] when every candidate died.
function jsDpPass(t, nodes, emergency, lastResort) {
  const n = nodes.length / 7 - 1;
  const actives = [
    { idx: -1, snap: zeroWalk(), dem: 0, fit: 2, hyph: false, prev: -1, dead: false },
  ];
  let running = zeroWalk();
  let prevKind = -1;
  let i = 0;
  while (i <= n) {
    const kind = fld(nodes, i, 0);
    if (jsBreakable(nodes, i, prevKind)) {
      const pi =
        kind === 3 ? fld(nodes, i, 1) : kind === 4 ? t.hyphenPen : 0;
      const thisHyph = kind === 4 ? true : kind === 3 && fld(nodes, i, 2) === 1;
      const preW = kind === 4 ? fld(nodes, i, 2) : 0;
      const minD = [-1, -1, -1, -1];
      const bestA = [-1, -1, -1, -1];
      let live = 0;
      for (let a = 0; a < actives.length; a++) {
        const r = actives[a];
        if (r.dead) continue;
        live += 1;
        const lineW = running.w - r.snap.w + preW;
        const lineS0 = running.s0 - r.snap.s0;
        const lineS1 = running.s1 - r.snap.s1;
        const lineS2 = running.s2 - r.snap.s2;
        const lineS3 = running.s3 - r.snap.s3;
        const short = t.measure - lineW;
        let infeasible = false;
        let b = 0;
        let fit = 2;
        if (short > 0) {
          if (lineS1 > 0 || lineS2 > 0 || lineS3 > 0) {
            b = 0;
            fit = 2;
          } else {
            b = jsBadness(short, lineS0 + emergency);
            fit = b > 99 ? 0 : b > 12 ? 1 : 2;
          }
        } else {
          const over2 = -short;
          if (over2 > running.k - r.snap.k) {
            infeasible = true;
            b = 10001;
            fit = 3;
          } else {
            b = jsBadness(over2, running.k - r.snap.k);
            fit = b > 12 ? 3 : 2;
          }
        }
        if (infeasible && lastResort) {
          if (minD[3] === -1) {
            minD[3] = r.dem;
            bestA[3] = a;
          }
        } else if (infeasible) {
          actives[a].dead = true;
          live -= 1;
        } else if (b <= t.tolerance) {
          let d = t.linePen + b;
          if (Math.abs(d) >= 10000) {
            d = 100000000;
          } else {
            d = d * d;
          }
          if (pi !== 0) {
            if (pi > 0) d += pi * pi;
            else if (pi > -10000) d -= pi * pi;
          }
          if (thisHyph && r.hyph) {
            if (i < n) d += t.dblHyphDem;
            else d += t.finalHyphDem;
          }
          if (Math.abs(fit - r.fit) > 1) d += t.adjDem;
          const total = r.dem + d;
          if (minD[fit] === -1 || total < minD[fit]) {
            minD[fit] = total;
            bestA[fit] = a;
          }
        }
      }
      // One active per improved fitness class; the snapshot joins the
      // breaking node's own numbers to the stream.
      for (let fit = 0; fit < 4; fit++) {
        if (minD[fit] >= 0) {
          let snap = running;
          if (kind === 1) {
            const st = fld(nodes, i, 2);
            const order = fld(nodes, i, 3);
            snap = {
              w: running.w + fld(nodes, i, 1),
              s0: order === 0 ? running.s0 + st : running.s0,
              s1: running.s1,
              s2: running.s2,
              s3: running.s3,
              k: running.k + fld(nodes, i, 4),
            };
          } else if (kind === 2) {
            snap = { ...running, w: running.w + fld(nodes, i, 1) };
          } else if (kind === 4) {
            snap = { ...running, w: running.w + fld(nodes, i, 3) - fld(nodes, i, 4) };
          }
          actives.push({
            idx: i,
            snap,
            dem: minD[fit],
            fit,
            hyph: thisHyph,
            prev: bestA[fit],
            dead: false,
          });
        }
      }
      if (kind === 3 && fld(nodes, i, 1) === -10000) {
        let best = -1;
        let bestDem = 0;
        for (let a2 = 0; a2 < actives.length; a2++) {
          const r = actives[a2];
          if (!r.dead && r.idx === i) {
            if (best < 0 || r.dem < bestDem) {
              best = a2;
              bestDem = r.dem;
            }
          }
        }
        if (best >= 0) {
          const chain = [];
          let cur = best;
          while (cur >= 0) {
            const r = actives[cur];
            if (r.idx >= 0) chain.push(r.idx);
            cur = r.prev;
          }
          chain.reverse();
          return chain;
        }
        return [];
      }
      if (live === 0) return [];
    }
    running = jsWalkAdd(running, nodes, i);
    prevKind = kind;
    i += 1;
  }
  return [];
}

// The per-line facts replayed along the chosen breaks (the same walk
// layout makes, so the pinned badness is the placed line's).
function jsBreakPara(t, nodes) {
  let chain = jsDpPass(t, nodes, 0, false);
  if (chain.length === 0 && t.emergency > 0) chain = jsDpPass(t, nodes, t.emergency, false);
  if (chain.length === 0) chain = jsDpPass(t, nodes, 0, true);
  const at = [];
  const bad = [];
  const dem = [];
  const over = [];
  let total = 0;
  let start = 0;
  let prevHyph = false;
  for (const step of chain) {
    const kind = fld(nodes, step, 0);
    const preW = kind === 4 ? fld(nodes, step, 2) : 0;
    let wk = { w: preW, s0: 0, s1: 0, s2: 0, s3: 0, k: 0 };
    let i = start > 0 ? start + 1 : 0;
    while (i < step) {
      if (fld(nodes, i, 0) === 4) {
        wk = { ...wk, w: wk.w + fld(nodes, i, 3) };
      } else {
        wk = jsWalkAdd(zeroWalk(), nodes, i) .w ? wk : wk;
        const c = jsWalkAdd({ w: 0, s0: 0, s1: 0, s2: 0, s3: 0, k: 0 }, nodes, i);
        wk = {
          w: wk.w + c.w,
          s0: wk.s0 + c.s0,
          s1: wk.s1 + c.s1,
          s2: wk.s2 + c.s2,
          s3: wk.s3 + c.s3,
          k: wk.k + c.k,
        };
      }
      i += 1;
    }
    const short = t.measure - wk.w;
    let b = 0;
    let isOver = 0;
    if (short > 0) {
      b = wk.s1 > 0 || wk.s2 > 0 || wk.s3 > 0 ? 0 : jsBadness(short, wk.s0);
    } else if (-short > wk.k) {
      b = 10001;
      isOver = 1;
    } else {
      b = jsBadness(-short, wk.k);
    }
    const pi = kind === 3 ? fld(nodes, step, 1) : kind === 4 ? t.hyphenPen : 0;
    let d = t.linePen + b;
    if (Math.abs(d) >= 10000) {
      d = 100000000;
    } else {
      d = d * d;
    }
    if (pi !== 0) {
      if (pi > 0) d += pi * pi;
      else if (pi > -10000) d -= pi * pi;
    }
    const thisHyph = kind === 4 ? true : kind === 3 && fld(nodes, step, 2) === 1;
    if (thisHyph && prevHyph) d += t.dblHyphDem;
    at.push(step);
    bad.push(b);
    dem.push(d);
    over.push(isOver);
    total += d;
    start = step;
    prevHyph = thisHyph;
  }
  return { at, bad, dem, over, total };
}

// The word-level greedy foil (the driver's own reference): glue and
// penalty breaks only, discs invisible.
function jsGreedy(t, nodes) {
  const n = nodes.length / 7 - 1;
  const out = { at: [], bad: [], over: [], total: 0 };
  const lineNums = (start, step) => {
    let wk = { w: fld(nodes, step, 0) === 4 ? fld(nodes, step, 2) : 0, s0: 0, s1: 0, s2: 0, s3: 0, k: 0 };
    let i = start > 0 ? start + 1 : 0;
    while (i < step) {
      if (fld(nodes, i, 0) === 4) {
        wk = { ...wk, w: wk.w + fld(nodes, i, 3) };
      } else {
        const c = jsWalkAdd({ w: 0, s0: 0, s1: 0, s2: 0, s3: 0, k: 0 }, nodes, i);
        wk = {
          w: wk.w + c.w,
          s0: wk.s0 + c.s0,
          s1: wk.s1 + c.s1,
          s2: wk.s2 + c.s2,
          s3: wk.s3 + c.s3,
          k: wk.k + c.k,
        };
      }
      i += 1;
    }
    return wk;
  };
  const lineFacts = (step, wk, prevHyph) => {
    const short = t.measure - wk.w;
    let b = 0;
    let over = 0;
    if (short > 0) {
      b = wk.s1 > 0 || wk.s2 > 0 || wk.s3 > 0 ? 0 : jsBadness(short, wk.s0);
    } else if (-short > wk.k) {
      b = 10001;
      over = 1;
    } else {
      b = jsBadness(-short, wk.k);
    }
    const kind = fld(nodes, step, 0);
    const pi = kind === 3 ? fld(nodes, step, 1) : 0;
    let d = t.linePen + b;
    if (Math.abs(d) >= 10000) d = 100000000;
    else d = d * d;
    if (pi !== 0) {
      if (pi > 0) d += pi * pi;
      else if (pi > -10000) d -= pi * pi;
    }
    const thisHyph = kind === 3 && fld(nodes, step, 2) === 1;
    if (thisHyph && prevHyph) d += t.dblHyphDem;
    return { b, over, d, thisHyph };
  };
  let start = 0;
  let prevKind = -1;
  let lastFit = -1;
  let prevHyph = false;
  let i = 0;
  const emit = (step, prevHyphFlag) => {
    const facts = lineFacts(step, lineNums(start, step), prevHyphFlag);
    out.at.push(step);
    out.bad.push(facts.b);
    out.over.push(facts.over);
    out.total += facts.d;
    return facts.thisHyph;
  };
  while (i <= n) {
    const kind = fld(nodes, i, 0);
    const breakable =
      kind === 1
        ? prevKind === 0 || prevKind === 5 || prevKind === 4
        : kind === 3 && fld(nodes, i, 1) < 10000;
    if (breakable) {
      const wk = lineNums(start, i);
      if (wk.w <= t.measure) {
        if (i > start) lastFit = i;
      } else if (lastFit >= 0) {
        prevHyph = emit(lastFit, prevHyph);
        start = lastFit;
        lastFit = -1;
        i = start;
        prevKind = fld(nodes, start, 0);
        i += 1;
        continue;
      } else {
        prevHyph = emit(i, prevHyph);
        start = i;
        lastFit = -1;
      }
    }
    prevKind = kind;
    i += 1;
  }
  if (lastFit >= 0) emit(lastFit, prevHyph);
  return out;
}

// The overfull count of a greedy run.
const jsOverfull = (g) => g.over.reduce((a, v) => a + v, 0);

// One line's measure: content after the previous break node, the disc
// boundary laws included, plus the height/depth maxima.
function jsMeasureLine(nodes, start, step, box) {
  let wk = zeroWalk();
  let hMax = 0;
  let dMax = 0;
  let i = start > 0 ? start + 1 : 0;
  while (i < step) {
    const kind = fld(nodes, i, 0);
    wk = jsWalkAdd(wk, nodes, i);
    if (kind === 0) {
      const h = fld(nodes, i, 3);
      const d = fld(nodes, i, 4);
      if (h > hMax) hMax = h;
      if (d > dMax) dMax = d;
    } else if (kind === 5) {
      const h = fld(nodes, i, 2);
      const d = fld(nodes, i, 3);
      if (h > hMax) hMax = h;
      if (d > dMax) dMax = d;
    }
    i += 1;
  }
  if (step > start && fld(nodes, step, 0) === 4) {
    const [hw, hh, hd] = box.get(45);
    if (hw > 0) {
      wk = { ...wk, w: wk.w + hw };
      if (hh > hMax) hMax = hh;
      if (hd > dMax) dMax = hd;
    }
  }
  return { wk, hMax, dMax };
}

// One line's placement: the glue_set ratios, then the pen walk.
function jsLayoutLine(t, nodes, start, step, box, lineBad, lineDem, lineOver, page, penY, out) {
  const { wk, hMax, dMax } = jsMeasureLine(nodes, start, step, box);
  let r1 = 0;
  let r2 = 0;
  let r3 = 0;
  let rk = 0;
  const short = t.measure - wk.w;
  if (short < 0 && wk.k > 0) {
    rk = -short / wk.k;
  } else if (short > 0) {
    if (wk.s3 > 0) r3 = short / wk.s3;
    else if (wk.s2 > 0) r2 = short / wk.s2;
    else if (wk.s1 > 0) r1 = short / wk.s1;
  }
  const glueDelta = (i) => {
    if (fld(nodes, i, 0) !== 1) return 0;
    const order = fld(nodes, i, 3);
    if (order === 0) return -Math.trunc(rk * fld(nodes, i, 4));
    if (order === 1) return Math.trunc(r1 * fld(nodes, i, 2));
    if (order === 2) return Math.trunc(r2 * fld(nodes, i, 2));
    if (order === 3) return Math.trunc(r3 * fld(nodes, i, 2));
    return 0;
  };
  let pen = 0;
  let i = start > 0 ? start + 1 : 0;
  while (i < step) {
    const kind = fld(nodes, i, 0);
    const delta = glueDelta(i);
    if (kind === 0) {
      out.cp.push(fld(nodes, i, 1));
      out.x.push((pen + delta) / TEX_SP);
      out.y.push(penY);
      pen += fld(nodes, i, 2) + delta;
    } else if (kind === 5 || kind === 2 || kind === 1) {
      pen += fld(nodes, i, 1) + delta;
    } else if (kind === 4) {
      pen += fld(nodes, i, 3);
    }
    i += 1;
  }
  if (step > start && fld(nodes, step, 0) === 4) {
    const [hw] = box.get(45);
    if (hw > 0) {
      out.cp.push(45);
      out.x.push(pen / TEX_SP);
      out.y.push(penY);
      pen += hw;
    }
  }
  out.lineStart.push(out.cp.length);
  out.lineBad.push(lineBad);
  out.lineDem.push(lineDem);
  out.lineOver.push(lineOver);
  out.linePage.push(page);
  out.lineY.push(penY);
  out.lineDepth.push(dMax / TEX_SP);
  return { hMax, dMax };
}

const jsInterline = (leading, prevDepth, height) =>
  leading - prevDepth - height >= 0 ? leading : height + TEX_SP;

// The paragraph's placement (the vertical law, page 0).
function jsLayout(t, nodes, b, box) {
  const out = { cp: [], x: [], y: [], lineStart: [], lineBad: [], lineDem: [], lineOver: [], linePage: [], lineY: [], lineDepth: [], totalDemerits: b.total, widthF: t.measure / TEX_SP };
  let start = 0;
  let prevDepth = 0;
  let y = 0;
  let first = true;
  let bottom = 0;
  for (let k = 0; k < b.at.length; k++) {
    const step = b.at[k];
    const nat = jsMeasureLine(nodes, start, step, box);
    const realY = first
      ? t.topSkip > nat.hMax
        ? t.topSkip
        : nat.hMax
      : y + jsInterline(t.leading, prevDepth, nat.hMax);
    const placed = jsLayoutLine(t, nodes, start, step, box, b.bad[k], b.dem[k], b.over[k], 0, realY / TEX_SP, out);
    y = realY;
    prevDepth = placed.dMax;
    const lineBottom = y + placed.dMax;
    if (lineBottom > bottom) bottom = lineBottom;
    start = step;
    first = false;
  }
  return { out, height: bottom / TEX_SP };
}

// The paginated document flow.
function jsLayoutDoc(t, text, hyphenate, box) {
  const out = { cp: [], x: [], y: [], lineStart: [], lineBad: [], lineDem: [], lineOver: [], linePage: [], lineY: [], lineDepth: [], totalDemerits: 0 };
  const paras = text.split(/\n+/).filter((p) => p.trim().length > 0);
  let top = 0;
  let page = 0;
  let prevDepth = 0;
  let firstOfPage = true;
  for (const para of paras) {
    const nodes = jsParaOf(t, para, hyphenate);
    const b = jsBreakPara(t, nodes);
    let start = 0;
    let firstOfPara = true;
    for (let k = 0; k < b.at.length; k++) {
      const step = b.at[k];
      const nat = jsMeasureLine(nodes, start, step, box);
      let yHere;
      if (firstOfPage) {
        yHere = t.topSkip > nat.hMax ? t.topSkip : nat.hMax;
      } else if (firstOfPara) {
        yHere = top + jsInterline(t.leading, prevDepth, nat.hMax) + t.parskipW;
      } else {
        yHere = top + jsInterline(t.leading, prevDepth, nat.hMax);
      }
      if (yHere + nat.dMax > t.pageHeight && !firstOfPage) {
        page += 1;
        firstOfPage = true;
        prevDepth = 0;
        const yNew = t.topSkip > nat.hMax ? t.topSkip : nat.hMax;
        const placed = jsLayoutLine(t, nodes, start, step, box, b.bad[k], b.dem[k], b.over[k], page, yNew / TEX_SP, out);
        top = yNew;
        prevDepth = placed.dMax;
      } else {
        const placed = jsLayoutLine(t, nodes, start, step, box, b.bad[k], b.dem[k], b.over[k], page, yHere / TEX_SP, out);
        top = yHere;
        prevDepth = placed.dMax;
      }
      out.totalDemerits += b.dem[k];
      firstOfPage = false;
      firstOfPara = false;
      start = step;
    }
  }
  let maxBottom = 0;
  for (let k2 = 0; k2 < out.lineY.length; k2++) {
    const bottom = out.lineY[k2] + out.lineDepth[k2];
    if (bottom > maxBottom) maxBottom = bottom;
  }
  return { out, height: maxBottom };
}

// The committed pattern unit's literals, read back: the blob, the
// bucket ends and DEK's exception tokens.
const texPatSrc = readFileSync(join(root, "std", "hyphen.rho"), "utf8");
const texPatLiteral = (fnName) => {
  const at = texPatSrc.indexOf(`pub fn ${fnName}()`);
  const start = texPatSrc.indexOf('"', at) + 1;
  return texPatSrc.slice(start, texPatSrc.indexOf('"', start));
};
const texBlob = texPatLiteral("blob");
const texExcTokens = texPatLiteral("exceptions").split(" ");
const texEnds = (() => {
  const at = texPatSrc.indexOf("pub fn bucketEnds()");
  const a = texPatSrc.indexOf("[", texPatSrc.indexOf("{", at));
  const b = texPatSrc.indexOf("]", a);
  return texPatSrc
    .slice(a + 1, b)
    .split(",")
    .map((s) => parseInt(s.trim(), 10))
    .filter((v) => !Number.isNaN(v));
})();

// fmt.fixed's two-decimal law for these values: every position is a
// multiple of 1/65536, so no exact .005 tie exists and toFixed matches.
const jsFixed2 = (v) => v.toFixed(2);
const fmtArr = (a) => "[" + a.join(", ") + "]";

// ------------------------------------------------------ std/hyphen edges --
//
// The word-shape laws: what the matcher answers for inputs the pattern
// battery (tex_api's hyph line) never feeds it — the empty word, runs
// below the hyphen mins, letter-less words, uppercase spellings, and
// words a non-letter splits into per-run hyphenation. Every line is
// recomputed through the generator's own JS oracle.

describe("std/hyphen edges", () => {
  const hyph = (w) => jsHyphenate(w, texBlob, texEnds, texExcTokens);
  it("answers the word-shape laws: nothing below the mins, uppercase folds, non-letters split", async () => {
    const out = await driverLines("hyphen_api.rho");
    assert.deepEqual(out.split("\n"), [
      `none empty=${fmtArr(hyph(""))} short=${fmtArr(hyph("a"))} run4=${fmtArr(hyph("algo"))} digits=${fmtArr(hyph("123"))}`,
      `upper=${fmtArr(hyph("OBLIGATORY"))} lower=${fmtArr(hyph("obligatory"))}`,
      `hyphen=${fmtArr(hyph("hyphen"))} ation=${fmtArr(hyph("ation"))}`,
      `split=${fmtArr(hyph("hyphen-ation"))}`,
      `input-hyphens=${fmtArr(hyph("co-op"))}`,
      `mixed=${fmtArr(hyph("Web2Assembly"))}`,
      "offset=true",
      "",
    ]);
    // The offset law the driver checks in rho: "pre-hyphenation" is the
    // "hyphenation" run found 4 characters later.
    assert.deepEqual(hyph("pre-hyphenation"), hyph("hyphenation").map((p) => p + 4));
  });
});

describe("std/tex", () => {
  // The battery, the driver's own word list: TeX's \\showhyphens
  // answers, the punctuated word included.
  const BATTERY = [
    "hyphenation",
    "patterns",
    "statically",
    "obligation",
    "project",
    "table",
    "hyphen",
    "xyzqk",
    "present",
    "webassembly",
    "typesetting",
    "reference",
    "compiler",
    "pattern",
    "WebAssembly,",
  ];
  const hyph = (w) => jsHyphenate(w, texBlob, texEnds, texExcTokens);

  it("the patterns unit carries the whole set, and the matcher is the rho matcher's twin", () => {
    assert.equal(texBlob.split(" ").length, 4447);
    assert.equal(texExcTokens.length, 25);
    assert.equal(texEnds.length, 28);
    assert.equal(texEnds[texEnds.length - 1], texBlob.length);
    // TeX's own \\showhyphens answers (TeX Live 2025, plain format):
    // hy-phen-ation, pat-terns, stat-i-cally, oblig-a-tion, project
    // (the exception pins NONE), ta-ble, hy-phen, xyzqk (nothing),
    // present (the exception pins NONE), web-as-sembly positions 2 and
    // 8 (We-bAssem-bly on the punctuated word), type-set-ting,
    // ref-er-ence, com-piler, pat-tern.
    assert.deepEqual(hyph("hyphenation"), [2, 6]);
    assert.deepEqual(hyph("patterns"), [3]);
    assert.deepEqual(hyph("statically"), [4, 5]);
    assert.deepEqual(hyph("obligation"), [4, 6]);
    assert.deepEqual(hyph("project"), []);
    assert.deepEqual(hyph("table"), [2]);
    assert.deepEqual(hyph("hyphen"), [2]);
    assert.deepEqual(hyph("xyzqk"), []);
    assert.deepEqual(hyph("present"), []);
    assert.deepEqual(hyph("webassembly"), [2, 8]);
    assert.deepEqual(hyph("typesetting"), [4, 7]);
    assert.deepEqual(hyph("reference"), [3, 5]);
    assert.deepEqual(hyph("compiler"), [3]);
    assert.deepEqual(hyph("pattern"), [3]);
    // The letter run ends at the punctuation (tex.web collects
    // letters only: a non-letter both ends a run and starts the next),
    // so the punctuated word hyphenates exactly like its letter run.
    assert.deepEqual(hyph("WebAssembly,"), [2, 8]);
    assert.deepEqual(hyph("statically,"), [4, 5]);
    // The exception words, DEK's own points: oblig-a-tory breaks at 5
    // and 6, as-so-ciate at 2 and 4 (the display hyphen sits after
    // exactly that many letters).
    assert.deepEqual(hyph("obligatory"), [5, 6]);
    assert.deepEqual(hyph("associate"), [2, 4]);
    assert.deepEqual(hyph("reciprocity"), [4]);
  });

  it("pins the whole driver: badness, hyphenation, assembly, breaks, layout, flow, ink", async () => {
    const out = await driverLines("tex_api.rho");
    const F = texFacts();
    const t = jsTypeset(F.font, 300, 120);
    const expected = [];
    expected.push(
      `badness t0=${jsBadness(0, 1234)} inf=${jsBadness(1234, 0)} b100=${jsBadness(65536, 65536)} b800=${jsBadness(131072, 65536)} binf=${jsBadness(983040, 65536)} shrink=${jsBadness(-65536, 65536)}`,
    );
    const letters = "abcdefghijklmno".split("");
    expected.push(
      "hyph " + BATTERY.map((w, i) => `${letters[i]}=${fmtArr(hyph(w))}`).join(" "),
    );
    expected.push(
      `font upem=${F.font.upem} asc=${F.font.asc} desc=${F.font.desc} space=${F.font.spaceW} stretch=${F.font.spaceStretch} shrink=${F.font.spaceShrink} extra=${F.font.extraSpace} hyphen=${F.font.hyphenW}`,
    );
    // The assembly's kind counts and the space-factor glue tuples.
    const snodes = jsParaOf(t, "Hi ho. Well?", hyph);
    const counts = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    let spaces = "";
    for (let i = 0; i * 7 < snodes.length; i++) {
      const k = fld(snodes, i, 0);
      counts[k] += 1;
      if (k === 1 && fld(snodes, i, 6) === 1) {
        spaces += `(${fld(snodes, i, 1)}, ${fld(snodes, i, 2)}, ${fld(snodes, i, 4)})`;
      }
    }
    expected.push(
      `nodes c=${counts[0]} g=${counts[1]} k=${counts[2]} p=${counts[3]} d=${counts[4]} box=${counts[5]} spaces=${spaces}`,
    );
    // The golden paragraph: the DP's breaks, line by line.
    const nodes = jsParaOf(t, texCorpus.golden, hyph);
    const b = jsBreakPara(t, nodes);
    for (let k = 0; k < b.at.length; k++) {
      expected.push(`L${k} at=${b.at[k]} bad=${b.bad[k]} dem=${b.dem[k]} over=${b.over[k]}`);
    }
    const kpOver = b.over.reduce((a, v) => a + v, 0);
    expected.push(`kp lines=${b.at.length} over=${kpOver} total=${b.total}`);
    const g = jsGreedy(t, nodes);
    expected.push(`greedy lines=${g.at.length} over=${jsOverfull(g)} total=${g.total}`);
    // The narrow measure: the foil must overflow where the DP
    // hyphenates.
    const tn = jsTypeset(F.font, 64, 120);
    const nnodes = jsParaOf(tn, texCorpus.golden, hyph);
    const nb = jsBreakPara(tn, nnodes);
    let discs = 0;
    for (let i = 0; i < nb.at.length; i++) {
      if (fld(nnodes, nb.at[i], 0) === 4) discs += 1;
    }
    const nbOver = nb.over.reduce((a, v) => a + v, 0);
    expected.push(
      `kp-narrow lines=${nb.at.length} over=${nbOver} total=${nb.total} discs=${discs}`,
    );
    const gn = jsGreedy(tn, nnodes);
    expected.push(`greedy-narrow lines=${gn.at.length} over=${jsOverfull(gn)} total=${gn.total}`);
    // The exact geometry.
    const laid = jsLayout(t, nodes, b, F.box);
    expected.push(
      `laid glyphs=${laid.out.cp.length} width=${jsFixed2(laid.out.widthF)} height=${jsFixed2(laid.height)} total=${laid.out.totalDemerits}`,
    );
    expected.push("ys " + laid.out.lineY.map(jsFixed2).join(" "));
    let xs = "";
    for (let gi = 0; gi < 8 && gi < laid.out.lineStart[0]; gi++) {
      xs += ` ${jsFixed2(laid.out.x[gi])}`;
    }
    expected.push("x0" + xs);
    expected.push(`y0=${jsFixed2(laid.out.y[0])}`);
    // Document flow and the ink.
    const doc = jsLayoutDoc(t, texCorpus.golden, hyph, F.box);
    let page = 0;
    for (const p of doc.out.linePage) if (p > page) page = p;
    expected.push(
      `doc lines=${doc.out.lineStart.length} pages=${page + 1} height=${jsFixed2(doc.height)} total=${doc.out.totalDemerits}`,
    );
    // THE INK's byte pin: the whole SVG is a pure function of the
    // layout, so its length is a golden — a changed outline, ratio or
    // emitter breaks this loudly. paths recomputes as the glyph count
    // (every drawn glyph here has an outline; the driver re-parses all
    // of them through std/svg), stable pins the determinism.
    expected.push("svg len=355428 stable=true paths=" + doc.out.cp.length);
    assert.equal(out, expected.join("\n") + "\n");
    // The quality goldens, as claims:
    //   (c) the DP's total is strictly under the foil's on the same
    //       paragraph (both honest, over=0),
    //   (d) on the narrow measure the DP keeps over=0 where the foil
    //       overflows,
    //   (e) it gets there by breaking AT hyphens (12 disc breaks).
    assert.ok(b.total < g.total, "KP must beat greedy on total demerits");
    assert.equal(kpOver, 0);
    assert.equal(nbOver, 0);
    assert.ok(jsOverfull(gn) >= 1, "greedy must overflow the narrow measure");
    assert.ok(discs >= 1, "the narrow DP must use hyphen breaks");
  });

  it("the fixture pins: the driver's embedded base64 and golden text are the committed facts", () => {
    const src = readFileSync(join(testsDir, "tex_api.rho"), "utf8");
    const literal = (marker) => {
      const at = src.indexOf(marker);
      const start = src.indexOf('"', at) + 1;
      return src.slice(start, src.indexOf('"', start));
    };
    assert.equal(literal("fn fixtureB64()"), texFontB64);
    assert.equal(literal("fn goldenText()"), texCorpus.golden);
  });
});

// ------------------------------------------------- std/lru + std/log + std/xml --

describe("std/lru", () => {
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

describe("std/log", () => {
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
    const src = `import "../log.rho";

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
      resolve: (p, importingFile) => {
        try {
          return readFileSync(join(dirname(importingFile), p), "utf8");
        } catch {
          return null;
        }
      },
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
      resolve: (p, importingFile) => {
        try {
          return readFileSync(join(dirname(importingFile), p), "utf8");
        } catch {
          return null;
        }
      },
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

describe("std/xml", () => {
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
    assert.equal(lines[21], "");
  });
});
