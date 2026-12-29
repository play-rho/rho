import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { run } from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";

const TESTS_DIR = fileURLToPath(new URL("../tests/language/", import.meta.url));
const BOUNDS_PATH = join(TESTS_DIR, "random-bounds.test.rho");
const BOUNDS_PROGRAM = readFileSync(BOUNDS_PATH, "utf8");

/**
 * std/random's debug-build face, through `run()` — the entry `rho run`
 * drives. The generator's wrapping arithmetic (splitmix's gamma steps,
 * xoshiro's output scrambler, Lemire's low word and high-half lanes) is
 * the algorithm itself, so the module spells every wrapping `+`/`*`
 * through the `u64` word, whose operators carry no debug overflow check
 * (the checks instrument source-level i32/i64 operators only). The law
 * that buys: a `debug = true` build runs the same draws trap-free and the
 * STREAM IS FIXED ACROSS BUILDS — release and debug answer draw-for-draw
 * identical sequences. Both halves are pinned here: the same draw program
 * compiles under both builds and must print byte-identical stdout, and
 * the range-law suite (tests/language/random-bounds.test.rho — the
 * full-range and overflowing-span `lo` exits, the spans one step inside
 * the width, the single-point and inverted rows) must pass its checks
 * under the debug build exactly as the language-tests leg runs it under
 * release.
 *
 * Expectations live in the code, never in comments; the compared stdout
 * is the run's own output.
 */

const DRAW_PROGRAM = `import "std/random";

fn main() -> i32 {
  // seeding: the splitmix64 chain plus the output scrambler
  let x = random.xoshiro256new(42);
  let p1 = x.nextXo();
  let p2 = p1.0.nextXo();
  println(p1.1);
  println(p2.1);
  // Lemire bounded draws: the small span, the negative span, the widest
  // fitting span (one step inside the width), the exact corners
  let mut r = random.new(7);
  println(r.nextInt(1, 6));
  println(r.nextInt(-1000, 999));
  println(r.nextInt(0, 9223372036854775806i64));
  let iMax = 9223372036854775807i64;
  let iMin = -9223372036854775807i64 - 1;
  println(random.xoshiro256new(3).nextIntIn(0i64, iMax - 1i64).1);
  println(random.xoshiro256new(11).nextIntIn(iMin / 2i64, iMax / 2i64).1);
  println(random.xoshiro256new(7).nextIntIn(0i64, iMax).1);
  println(random.xoshiro256new(7).nextIntIn(iMin, iMax).1);
  println(random.xoshiro256new(7).nextIntIn(5i64, 5i64).1);
  println(random.xoshiro256new(7).nextIntIn(9i64, 3i64).1);
  // floats, distributions, shuffle, direct splitmix
  println(r.nextF64());
  println(r.nextGauss());
  let e = x.nextExponential();
  println(e.1);
  let b = x.nextBernoulli(0.5);
  println(b.1);
  let xs: Array[i32] = [3, 1, 4, 1, 5, 9, 2, 6];
  let sh = random.xoshiro256new(9).shuffle(xs);
  let mut line = "";
  let mut i = 0;
  while i < sh.items.len() {
    if i > 0 {
      line += " ";
    }
    line += "\${sh.items[i]}";
    i += 1;
  }
  println(line);
  println(random.splitmix64(123456789));
  0
}`;

describe("std/random under debug = true (the stream is fixed across builds)", () => {
  const resolveImport = diskResolver();

  it("the same draw program answers byte-identical stdout in release and debug", async () => {
    const runOpts = {
      path: "random-draw.rho",
      resolve: resolveImport,
      scopes: [{ dir: TESTS_DIR.replace(/[/\\]+$/, ""), dependencies: repoDependencyTable() }],
    };
    const release = await run(DRAW_PROGRAM, runOpts);
    assert.equal(release.ok, true, `release: ${release.error ?? ""}`);
    assert.equal(release.exit, 0);
    const debug = await run(DRAW_PROGRAM, { ...runOpts, build: { debug: true } });
    assert.equal(debug.ok, true, `debug: ${debug.error ?? ""}`);
    assert.equal(debug.exit, 0);
    assert.equal(debug.stdout, release.stdout, "the debug stream must equal the release stream");
  });

  it("the range-law suite passes its checks under the debug build", async () => {
    const runOpts = {
      path: BOUNDS_PATH,
      resolve: resolveImport,
      scopes: [{ dir: TESTS_DIR.replace(/[/\\]+$/, ""), dependencies: repoDependencyTable() }],
    };
    const release = await run(BOUNDS_PROGRAM, runOpts);
    assert.equal(release.ok, true, `release: ${release.error ?? release.stdout}`);
    assert.equal(release.exit, 0);
    const debug = await run(BOUNDS_PROGRAM, { ...runOpts, build: { debug: true } });
    assert.equal(debug.ok, true, `debug: ${debug.error ?? debug.stdout}`);
    assert.equal(debug.exit, 0, `the suite's own checks must hold under debug: ${debug.stdout}`);
  });
});
