// The wide-array drop-walk strand probe (optsurvey 2026-12-24): the drop
// walk states an array buffer's recycling size at cap*4 for every scalar
// array (packages/compiler/src/wasm/emit/drop.ts), while a wide-slot array
// (i64/f64 elements) was bumped at cap*8 — the class difference between the
// two statements is stranded by the exact-class free lists (no split), so
// every create-then-drop of a wide array leaks the difference, and an i32
// twin of the same shape recycles exactly (cap*4 stated, cap*4 true).
//
// The measurement is the page-delta channel (deterministic,
// load-independent — the memsurvey channel): initial pages, post-main pages,
// and `__rho_live_objects` (0 both sides — the strand is a free-list
// mis-listing, not an RC leak). No wall numbers anywhere in the record.
//
//   node lab/optsurvey-wide-drop.mjs [--out lab/results/wide-drop-strand.json]

import { writeFileSync } from "node:fs";
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";

const args = process.argv.slice(2);
const out = (() => {
  const i = args.indexOf("--out");
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : "lab/results/wide-drop-strand.json";
})();

const PAGES = 65536; // the wasm page
const ITERS = 20000;
const ELEMS = 256; // per-array fill; 256 wide slots = 2048 B true, listed 1024 B

const program = (elemTy, lit) => `fn churn(n: i32) -> i32 {
  let mut sink = 0;
  let mut i = 0;
  while i < n {
    let mut a: Array[${elemTy}] = Array.new();
    let mut j = 0;
    while j < ${ELEMS} { a.push(${lit}); j += 1; }
    sink += a.len();
    i += 1;
  }
  sink
}

fn main() -> i32 {
  let warm = churn(1);
  let churned = churn(${ITERS});
  warm + churned
}
`;

async function runCase(name, elemTy, lit) {
  const compiled = compile(program(elemTy, lit), { path: `${name}.rho` });
  if (!compiled.ok) {
    throw new Error(`${name}: compile failed: ${JSON.stringify(compiled.diagnostics.slice(0, 3))}`);
  }
  let stdout = "";
  const inst = await instantiateRho(compiled.wasm.slice(), (t) => {
    stdout += t;
  });
  const before = inst.exports.memory.buffer.byteLength;
  const answer = inst.exports.main();
  const after = inst.exports.memory.buffer.byteLength;
  const live = inst.exports.__rho_live_objects();
  return {
    case: name,
    element: elemTy,
    iterations: ITERS,
    elemsPerArray: ELEMS,
    answer,
    stdout: stdout.trim(),
    pagesBefore: before / PAGES,
    pagesAfter: after / PAGES,
    pagesGrown: (after - before) / PAGES,
    liveObjects: live,
  };
}

const wide = await runCase("wide-f64", "f64", "1.5");
const word = await runCase("word-i32", "i32", "7");

const record = {
  probe: "the wide-array drop-walk strand (optsurvey 2026-12-24)",
  channel: "page-delta (deterministic, load-independent; no wall numbers)",
  law: "the drop walk states each scalar array's element buffer at the width its header tag names (cap*1 byte, cap*2 half, cap*4 word, cap*8 wide); a wide-slot buffer stated cap*4 rides a class below its cap*8 bump reservation, which the exact-class free lists (no split) strand per create-then-drop",
  site: "packages/compiler/src/wasm/emit/drop.ts (the buffer push per header tag: ARRAY_WIDE_TYPE_TAG states cap*8)",
  control: "the i32 twin states cap*4 against a cap*4 truth and must stay flat",
  wide,
  word,
  verdict:
    wide.pagesGrown > 0 && word.pagesGrown === 0 && wide.liveObjects === 0 && word.liveObjects === 0
      ? `STRAND CONFIRMED: the f64 churn grows ${wide.pagesGrown} pages (~${((wide.pagesGrown * PAGES) / ITERS).toFixed(1)} B/iteration stranded) while the i32 twin stays flat; live_objects 0 both sides — a free-list mis-listing, not an RC leak`
      : wide.pagesGrown === 0 && word.pagesGrown === 0 && wide.liveObjects === 0 && word.liveObjects === 0
        ? "CURE CONFIRMED: the f64 churn holds the page counter flat (0 pages grown) beside the flat i32 twin; live_objects 0 both sides — every buffer recycles into the class its bump reservation used"
        : "shape did not fire as expected — read the numbers before quoting",
  note: "main runs churn(1) warm first so the growth reallocs' one-time recycle effects cannot mask the churn shape; the two cases compile and run as separate instances",
};

writeFileSync(out, `${JSON.stringify(record, null, 1)}\n`);
console.log(JSON.stringify({ wide: wide.pagesGrown, word: word.pagesGrown, verdict: record.verdict }, null, 1));
