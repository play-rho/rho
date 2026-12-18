// The npm -> rho runner: a plain Node project whose dependencies are two
// real npm packages — `pluralize` (count-aware English plurals) and
// `leven` (Levenshtein edit distance) — wired into a rho program's wasm
// imports. The rho side (../words) declares the three externs; the
// generated glue (../words/build/app.js, from `rho build --web --dts`)
// wraps each host function so the implementations below stay plain JS:
// strings arrive DECODED and string results are plain JS strings the
// glue allocates into the module's heap; the i32 result crosses as a
// number. The keys are the import section's own: the npm package name is
// the wasm import MODULE, and each field carries the `words::` prefix of
// the rho unit the extern was declared in — exactly what
// ../words/build/app.d.ts spells (AppRhoImports).
//
// The run's rho output is pinned: the four report lines are captured
// through the glue's `write` callback, compared line for line, and the
// exit code and the module's leak counter are checked too. Any drift
// throws (node:assert), so the run CHECKS what it prints.
//
// The npm packages are version-pinned in package.json on purpose:
// pluralize's rule table is its behavior, and the pinned output is only
// honest against a pinned host.
//
// @ts-check
import { strictEqual, deepStrictEqual } from "node:assert";
import { readFileSync } from "node:fs";
import pluralize from "pluralize";
import leven from "leven";
import { loadApp } from "../words/build/app.js";

console.log("== words: a rho program calling real npm packages ==");

// The rho output lands here through the `write` callback below.
const captured = [];

const app = await loadApp(readFileSync(new URL("../words/build/app.wasm", import.meta.url)), {
  // The glue wraps these (decode strings in, allocate string results out
  // through the module's own rho_abi_alloc) — the functions below see
  // and return plain JS values, exactly what the npm packages export.
  imports: {
    pluralize: {
      "words::pluralizeRaw": (word, count) => pluralize(word, count),
      "words::singularRaw": (word) => pluralize.singular(word),
    },
    leven: {
      "words::distanceRaw": (a, b) => leven(a, b),
    },
  },
  // The program's println rides the WASI fd_write shim the glue builds;
  // fd 1 is stdout, and the lines are captured for the pin below.
  write: (text, fd) => {
    (fd === 1 ? process.stdout : process.stderr).write(text);
    if (fd === 1) {
      for (const line of text.split("\n")) {
        if (line !== "") captured.push(line);
      }
    }
  },
});

const exit = app.report();

const pinned = [
  "inventory: 1 box, 2 children, 3 sheep, 4 leaves, 5 people, 6 cacti",
  "back to singular: children=child leaves=leaf people=person",
  "spell-check acheive: receive=3, believe=5, achieve=2",
  "nearest: achieve (distance 2)",
];
deepStrictEqual(captured, pinned);
strictEqual(exit, 0);
strictEqual(app.liveObjects(), 0);

console.log(`report() -> ${exit}`);
console.log(`liveObjects() -> ${app.liveObjects()}`);
console.log(`pinned rho output: ${captured.length}/${pinned.length} lines, exact`);

// The boundary refuses a bad host loudly, before anything crosses: a
// missing npm function is a load-time TypeError naming the import pair.
try {
  await loadApp(readFileSync(new URL("../words/build/app.wasm", import.meta.url)), {
    imports: {
      pluralize: {
        "words::pluralizeRaw": (word, count) => pluralize(word, count),
        "words::singularRaw": (word) => pluralize.singular(word),
      },
      leven: {},
    },
  });
  throw new Error("the incomplete imports object must refuse to load");
} catch (err) {
  strictEqual(err instanceof TypeError, true);
  strictEqual(
    err.message.includes('imports "leven.words::distanceRaw"'),
    true,
    `the refusal names the missing pair, got: ${err.message}`,
  );
  console.log(`missing npm fn refused: ${err.message}`);
}
