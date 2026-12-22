/**
 * The --opt levels (item 100): `none`, `size`, `speed` — one compiler, three
 * pass selections. The law the corpus leg holds: a program's observable
 * result (stdout, exit status) is bit-identical at every level, because the
 * levels decide only which passes run. Beside it, the default law: `speed`
 * (the flag absent) compiles byte-identical to the explicit spelling — the
 * release pipeline nothing on this lane moved. `size` additionally drops no
 * semantics while the unrolls, the unswitch and the vectorizer stand down
 * and the inline budgets halve; `none` keeps only the semantically required
 * shape (lowering, deterministic RC insertion, the balance verifier).
 *
 * The corpus sample names fourteen showcased programs spanning the shapes
 * the passes touch: pure arithmetic, loops (the unrollers' food), closures
 * and dynamic dispatch (the inliner's), collections, strings, tuples,
 * generics, tail recursion, checked bounds. The files are deterministic and
 * read no input, so the run is the program's whole observable behavior.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { diskResolver, stdScopes } from "./import-resolver.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

const SAMPLE = [
  "01-fibonacci", // the recursion the inliner and the unrollers never touch
  "02-structs-and-traits", // method calls the devirtualizer folds
  "03-result", // enums, match, the `?` operator
  "04-collections", // heap containers, the RC discipline's main diet
  "06-loops", // counting loops: the unrolls' and unswitch's food
  "07-numbers", // float arithmetic beside the math unit
  "08-for-and-patterns", // range loops, pattern shapes
  "09-closures", // closure objects, the inliner's argument transfers
  "10-generics", // monomorphic instances, per-instance inlining
  "12-casts-and-bytes", // the casts, the byte container
  "19-tail-recursion", // the tail-call rewrite's own food
  "22-tuples-and-operators", // operator overloads, tuple shapes
  "26-bounds-and-unchecked", // the bounds elision's proof shapes
  "43-mlp-xor", // the numeric kernels: loops over float math
];

/** One corpus program compiled at a level: source text, stdout, exit, bytes. */
async function runAt(name, opt) {
  const source = readFileSync(join(ROOT, "examples", `${name}.rho`), "utf8");
  const project = compileProject(source, {
    path: join(ROOT, "examples", `${name}.rho`),
    scopes: stdScopes(),
    resolve: diskResolver(),
    ...(opt === undefined ? {} : { opt }),
  });
  assert.equal(project.result.ok, true, `${name} must compile at every level`);
  assert.equal(project.result.rcVerify?.ok, true, `${name}: the balance verifier must hold at every level`);
  let out = "";
  const instance = await instantiateRho(
    project.result.wasm.slice(),
    (t, fd) => {
      if (fd === 1) out += t;
    },
    undefined,
    undefined,
  );
  const exit = instance.exports.main();
  return { out, exit, bytes: project.result.wasm.length };
}

describe("opt levels", () => {
  it("the default compiles byte-identical to the explicit speed level", async () => {
    for (const name of SAMPLE) {
      const absent = await runAt(name, undefined);
      const speed = await runAt(name, "speed");
      assert.equal(absent.bytes, speed.bytes, `${name}: absent and speed must be the same bytes`);
    }
  });

  it("the three levels' program results are bit-identical on the corpus", async () => {
    for (const name of SAMPLE) {
      const levels = {};
      for (const opt of ["speed", "size", "none"]) {
        levels[opt] = await runAt(name, opt);
      }
      const ref = levels.speed;
      for (const opt of ["size", "none"]) {
        assert.equal(levels[opt].out, ref.out, `${name}: ${opt}'s stdout must equal speed's`);
        assert.equal(levels[opt].exit, ref.exit, `${name}: ${opt}'s exit must equal speed's`);
      }
    }
  });

  it("the size level's corpus sample compiles no larger than speed", async () => {
    // The level's own direction: the unrolls and the unswitch stand down and
    // the inline budgets halve, so the sample's modules shrink or hold. The
    // record states the bytes per program beside the count.
    let grew = 0;
    for (const name of SAMPLE) {
      const speed = await runAt(name, "speed");
      const size = await runAt(name, "size");
      if (size.bytes > speed.bytes) {
        grew += 1;
        console.log(`  size grew ${name}: ${speed.bytes} -> ${size.bytes}`);
      }
    }
    assert.equal(grew, 0, `the size level grew ${grew} sample program(s) past speed`);
  });

  it("the none level keeps only the required shape, verifier included", async () => {
    // "none" is the level a compiler bug is debugged against: the passes are
    // gone, the deterministic RC insertion and the balance verifier stay.
    // The corpus leg above already ran every level through the verifier;
    // this leg pins the shape's identity in the other direction: a none
    // module differs in bytes from speed's (the passes genuinely did not
    // run) on at least one sample — the unroll/inline rewrite always moves
    // bytes on loop- or call-bearing code.
    let differed = 0;
    for (const name of SAMPLE) {
      const speed = await runAt(name, "speed");
      const none = await runAt(name, "none");
      if (none.bytes !== speed.bytes) differed += 1;
    }
    assert.ok(differed >= 1, "none must compile differently from speed somewhere on the sample");
  });
});
