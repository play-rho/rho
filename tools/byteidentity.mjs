/**
 * The byte-identity fixture: the compiler's compiled wasm bytes, hashed per
 * corpus entry, pinned in `tools/byteidentity-fixture.json`.
 *
 * The gate the pass pipeline rides: the optimization sequence's extraction
 * into a pass manager must not move a byte at any opt level, so every
 * refactor commit compiles this corpus and holds the hashes. A legitimate
 * codegen change regenerates the fixture deliberately
 * (`node tools/byteidentity.mjs --write`) and says so in its commit message;
 * a hash that moves on a byte-identity-gated commit is a pipeline bug, never
 * a fixture update.
 *
 * The corpus spans the shapes the passes touch: the showcased examples
 * (loops, closures, collections, fixed arrays, bounds proofs, the RC-heavy
 * dial), an inline vectorizer-active source (the zip shape vec.test.ts
 * pins — the rewrite fires at speed and the build differs from size's), a
 * slice of the tests corpora (`tests/examples/*.test.rho`, std/test suites
 * compiled the way `tools/example-tests.test.mjs` compiles them), and
 * switch variants — every A/B lever off at speed (the off-build plumbing
 * pins) and tail-call off at none (the tailrec pass runs at every level).
 *
 * Machine independence: every compile passes `modulePath` (a fixed
 * `corpus/...` display path), so the trap source name the emitter records is
 * fixed and the hashes do not carry the checkout's absolute paths — verified
 * by compiling the same corpus from two different roots and matching hashes.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject } from "../packages/compiler/dist/src/index.js";
import { diskResolver, stdScopes } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** The showcased examples, one entry per opt level. */
const EXAMPLES = [
  "fibonacci", // recursion the inliner and unrollers never touch
  "tail-recursion", // the tail-call rewrite's own food
  "loops", // counting loops: the unrolls' and unswitch's food
  "collections", // heap containers, the RC discipline's main diet
  "structs-and-traits", // method calls the devirtualizer folds
  "result", // enums, match, the `?` operator
  "closures", // closure objects, the inliner's argument transfers
  "generics", // monomorphic instances, per-instance inlining
  "fixed-arrays", // the fixed-array lane's write-once-copy shapes
  "bounds-and-unchecked", // the bounds elision's proof shapes
  "slice-walks", // slice walks, the hoist's annotations
  "simd-lanes", // the std/simd surface, the vectorizer's tier
  "word-frequency", // maps and strings, the coalescer's diet
  "sort-once", // sorting loops, the strength pass's induction addresses
  "mlp-xor", // the float kernels: loops over f32 math
  "heat-plate", // the ndarray stencil: f64 sweeps over generic handles
  "grain-filter", // the ndarray median stencil: per-cell two-axis windows through sort
  "undo-journal", // enum edits and the rev() LIFO walks over an array of lines
  "arc-dial", // the RC-heavy showcase: every borrow pass's food
];

/**
 * The vectorizer-active inline source (the zip shape `vec.test.ts` pins):
 * the rewrite fires at speed (one vectorized loop), so a moved pass turn
 * shows up as bytes.
 */
const VEC_ZIP_SOURCE = `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(1024, 0.0);
  let mut b: Array[f32] = Array.new(1024, 0.0);
  let mut c: Array[f32] = Array.new(1024, 0.0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    c.set(j, a.get(j) + b.get(j));
    j += 1;
  }
  0
}`;

/** The tests-corpora slice: std/test suites, compiled as the example-tests leg compiles them. */
const TEST_FILES = ["basics.test.rho", "structs.test.rho", "collections.test.rho", "ml-random.test.rho"];

/** Every A/B switch the pipeline knows, the off-build plumbing's one knob set. */
const ALL_AB_OFF = {
  tailCallOpt: false,
  borrowSandwichOpt: false,
  elementGetBorrowOpt: false,
  boundsCompoundOpt: false,
  readOnlyCallOpt: false,
  readOnlyParamsOpt: false,
  devirtInterOpt: false,
  strengthDivRemOpt: false,
  leafBorrowInlineOpt: false,
  borrowBindingsInlineOpt: false,
};

/** One compile of one corpus source at one option set: the wasm bytes. */
function compileAt(name, source, path, opts) {
  const project = compileProject(source, {
    path,
    // The fixed display path keeps the trap source name (the one place a
    // path lands in the bytes) off the checkout's absolute layout.
    modulePath: `corpus/${name}.rho`,
    scopes: stdScopes(),
    resolve: diskResolver(),
    ...opts,
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} failed to compile: ${project.result.diagnostics.map((d) => d.message).join("; ")}`,
    );
  }
  return project.result.wasm;
}

/**
 * The corpus, fully enumerated: every entry is a `{ name, compile }` pair
 * whose `compile` returns the wasm bytes. The order is the fixture's key
 * order's source — a new entry appends.
 */
export function corpusEntries() {
  const entries = [];
  const push = (name, fn) => entries.push({ name, compile: fn });
  for (const example of EXAMPLES) {
    for (const opt of ["speed", "size", "none"]) {
      push(`examples/${example}@${opt}`, () => compileExample(example, { opt }));
    }
  }
  push("inline/vec-zip@speed", () => compileVecZip({ opt: "speed" }));
  push("inline/vec-zip@size", () => compileVecZip({ opt: "size" }));
  push("inline/vec-zip@none", () => compileVecZip({ opt: "none" }));
  const testsDir = join(ROOT, "tests", "examples");
  const testScopes = [{ dir: testsDir, dependencies: repoDependencyTable() }];
  for (const file of TEST_FILES) {
    const source = readFileSync(join(testsDir, file), "utf8");
    const path = join(testsDir, file);
    for (const opt of ["speed", "size", "none"]) {
      push(
        `tests/${file}@${opt}`,
        () =>
          compileProject(source, {
            path,
            modulePath: `corpus/${file}`,
            scopes: testScopes,
            resolve: diskResolver(),
            dependencyUnits: ["test"],
            ...(opt === undefined ? {} : { opt }),
          }).result.wasm,
      );
    }
  }
  // The switch variants: the A/B plumbing's off builds, one entry each —
  // every lever off at speed over the two shapes the borrow passes own, and
  // the tail-call rewrite off at none (the pass runs at every level).
  push("examples/arc-dial@speed+ab-off", () => compileExample("arc-dial", { opt: "speed", ...ALL_AB_OFF }));
  push("examples/loops@speed+ab-off", () => compileExample("loops", { opt: "speed", ...ALL_AB_OFF }));
  push("examples/fibonacci@none+tailcall-off", () => compileExample("fibonacci", { opt: "none", tailCallOpt: false }));
  return entries;
}

/** One example compiled with `opts` (plus the fixture's fixed module path). */
export function compileExample(example, opts) {
  const source = readFileSync(join(ROOT, "examples", `${example}.rho`), "utf8");
  return compileAt(example, source, join(ROOT, "examples", `${example}.rho`), opts);
}

/**
 * One example compiled through an ARBITRARY display path spelling, the
 * modulePath held fixed — the byte-identity law's own lever. The law: the
 * bytes carry the module's display identity (`modulePath` when the driver
 * supplies one), never the checkout layout the compile ran in, so two
 * spellings of different length must compile to identical bytes. The pin
 * (tools/byteidentity.test.mjs's law leg) holds `examples/result.rho` —
 * whose Result-main Err epilogue bakes an ` at <file>:<line>:<col>` suffix —
 * to that, which is what makes this header's checkout-independence claim
 * true: a fixture generated at one root verifies at any other.
 */
export function compileExampleAt(example, path, opts) {
  const source = readFileSync(join(ROOT, "examples", `${example}.rho`), "utf8");
  return compileAt(example, source, path, opts);
}

/** The vectorizer-active shape compiled with `opts` (plus the fixed module path). */
export function compileVecZip(opts) {
  return compileAt("vec-zip", VEC_ZIP_SOURCE, join(ROOT, "examples", "vec-zip.rho"), opts);
}

/** sha256 hex of the bytes, the fixture's value shape. */
export function hashWasm(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The full hash table, name -> sha256. */
export function computeHashes() {
  const hashes = {};
  for (const entry of corpusEntries()) {
    hashes[entry.name] = hashWasm(entry.compile());
  }
  return hashes;
}

const FIXTURE = new URL("./byteidentity-fixture.json", import.meta.url);

/** Run as a script: `node tools/byteidentity.mjs --write` regenerates the fixture. */
if (process.argv[1] && process.argv[1].endsWith("byteidentity.mjs")) {
  const hashes = computeHashes();
  const fixture = `${JSON.stringify({ about: "Recompute with: node tools/byteidentity.mjs --write", hashes }, null, 2)}\n`;
  if (process.argv.includes("--write")) {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(FIXTURE, fixture);
    console.log(`wrote ${Object.keys(hashes).length} hashes to tools/byteidentity-fixture.json`);
  } else {
    process.stdout.write(fixture);
  }
}
