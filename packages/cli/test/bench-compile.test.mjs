/**
 * Black-box tests of `rho bench`'s compile refusal — the one discovery-surface
 * refusal bench.test.mjs does not pin: a `*.bench.rho` file that never becomes
 * a module. The gate rides its documented test seam (RHO_BENCH_GATE_MOCK,
 * reading healthy), so the verdicts here are the machine's only in the ways
 * the gate cannot move: a file that fails to PARSE and one that fails to
 * CHECK both refuse with their diagnostics, nothing is measured beyond the
 * broken file, and `--json`'s record is never written. Each run starts the
 * built CLI as a new process, exactly the way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** A mocked gate that reads healthy: the calibration inside its band, the load quiet. */
const HEALTHY = { RHO_BENCH_GATE_MOCK: "8.0/0.5" };

/** Run the CLI from inside `dir` with the healthy mock's env. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    cwd: dir,
    env: { ...process.env, ...HEALTHY },
  });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-benchcomp-"));
  try {
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** One speaking bench kernel named `name` in `file`. */
function writeBenchFile(dir, name, file) {
  writeFileSync(
    join(dir, file),
    [
      'import "std/bench";',
      "",
      "fn main() -> i32 {",
      `  let r = bench.bench("${name}", 10, fn() -> unit {`,
      "    let x = 1 + 1;",
      "  });",
      "  println(bench.summarize(r));",
      "  0",
      "}",
      "",
    ].join("\n"),
  );
}

describe("rho bench — a file that does not compile", () => {
  it("a parse-broken file refuses with its diagnostics, and nothing beyond it is measured", () =>
    inScratch((dir) => {
      // The broken file sorts FIRST, so the refusal fires before the healthy
      // sibling is ever compiled into the measurement loop.
      writeFileSync(join(dir, "a-broken.bench.rho"), "fn broken( {\n");
      writeBenchFile(dir, "good", "z-good.bench.rho");
      const result = rhoIn(dir, "bench");
      assert.equal(result.status, 1);
      // The parse diagnostics print in full, pointed like `rho check`'s.
      assert.match(result.stderr, /a-broken\.bench\.rho:1:12: error\[E0100\]: expected '\)', found '\{'/);
      // The refusal names the file, what did not happen, and the record.
      assert.equal(
        result.stderr.split("\n").find((line) => line.startsWith("error: ")),
        "error: 'a-broken.bench.rho' does not compile — nothing measured beyond this point, and no record is written",
      );
      // The healthy sibling was never measured: no kernel line, no tally.
      assert.ok(!result.stdout.includes("good:"), `nothing beyond the broken file may measure:\n${result.stdout}`);
      assert.ok(!result.stdout.includes("kernel"), result.stdout);
    }));

  it("a file that parses but fails to check refuses the same way, naming its type error", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "sick.bench.rho"), 'fn main() -> i32 {\n  let x: i32 = "no";\n  0\n}\n');
      const result = rhoIn(dir, "bench");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /sick\.bench\.rho:2:16: error\[E0200\]: initializing 'x': expected 'i32', found 'string'/);
      assert.equal(
        result.stderr.split("\n").find((line) => line.startsWith("error: ")),
        "error: 'sick.bench.rho' does not compile — nothing measured beyond this point, and no record is written",
      );
    }));

  it("the refusal holds under --json: the diagnostics print, no record file lands", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "a-broken.bench.rho"), "fn broken( {\n");
      const result = rhoIn(dir, "bench", "--json", "rec.json");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /error\[E0100\]/);
      assert.match(result.stderr, /does not compile — nothing measured beyond this point, and no record is written/);
      assert.equal(existsSync(join(dir, "rec.json")), false, "no record is written past a refusal");
    }));
});
