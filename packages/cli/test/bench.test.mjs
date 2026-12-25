/**
 * Black-box tests of `rho bench`: discovery (the *.bench.rho convention),
 * the std/bench protocol the bench files speak, the quiet gate (driven by
 * synthetic readings through RHO_BENCH_GATE_MOCK, the gate's documented
 * test seam — a mocked gate is never a measurement), the record `--json`
 * writes, and the per-commit regression gate `--baseline` runs. Each run
 * starts the built CLI as a new process, exactly the way a user does.
 *
 * The pure half of the command (the protocol parse, the aggregation, the
 * baseline reader and the compare's boundary law) is pinned by importing
 * dist/benchcmd.js directly: those decisions are synthetic-number territory
 * (the wall-pins.test.ts law), and the round-shape refusal has no
 * deterministic black-box driver — a program cannot know which of the
 * runner's six runs it is. No test here asserts a wall-clock value: the
 * numbers a run reports are the machine's, and every gate reading comes
 * from the mock.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { declareWorkspace } from "./std-fixture.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const benchcmd = await import("../dist/benchcmd.js");

/** A mocked gate that reads healthy: the calibration inside its band, the load quiet. */
const HEALTHY = ["8.0", "0.5"];
/** A mocked gate that reads loaded: a 5x calibration over a quiet load. */
const LOADED = ["40", "0.8"];

/** Run the CLI from inside `dir` with `env` overrides added. */
function rhoIn(dir, env, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    cwd: dir,
    env: env === null ? process.env : { ...process.env, ...env },
  });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
function inScratch(body) {
    const dir = mkdtempSync(join(tmpdir(), "rho-bench-"));
  declareWorkspace(dir);
  try {
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The env for a mocked gate, as a plain record. */
function mockGate(cal, load) {
  return { RHO_BENCH_GATE_MOCK: `${cal}/${load}` };
}

/** Write the canonical bench file: one kernel named `name`, tiny workload. */
function writeBenchFile(dir, name = "fib", file = "fib.bench.rho") {
  writeFileSync(
    join(dir, file),
    [
      'import "std/bench";',
      "",
      "fn main() -> i32 {",
      `  let r = bench.bench("${name}", 100, fn() -> unit {`,
      "    let mut a = 0;",
      "    let mut b = 1;",
      "    let mut i = 0;",
      "    while i < 16 {",
      "      let t = a + b;",
      "      a = b;",
      "      b = t;",
      "      i += 1;",
      "    }",
      "  });",
      "  println(bench.summarize(r));",
      "  0",
      "}",
      "",
    ].join("\n"),
  );
}

describe("rho bench — discovery", () => {
  it("finds *.bench.rho files and ignores test and plain rho files (--list)", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "a.bench.rho"), "fn main() -> i32 { 0 }\n");
      writeFileSync(join(dir, "b.test.rho"), "fn main() -> i32 { 0 }\n");
      writeFileSync(join(dir, "c.rho"), "fn main() -> i32 { 0 }\n");
      writeFileSync(join(dir, "readme.md"), "not rho at all\n");
      const result = rhoIn(dir, null, "bench", "--list");
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.stdout.split("\n").filter((l) => l !== ""), ["a.bench.rho"]);
    }));

  it("with no paths it searches the working directory, recursively, skipping build trees", () =>
    inScratch((dir) => {
      mkdirSync(join(dir, "nested"), { recursive: true });
      mkdirSync(join(dir, "target"), { recursive: true });
      writeFileSync(join(dir, "nested", "deep.bench.rho"), "fn main() -> i32 { 0 }\n");
      writeFileSync(join(dir, "target", "skipped.bench.rho"), "fn main() -> i32 { 0 }\n");
      const result = rhoIn(dir, null, "bench", "--list");
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.stdout.split("\n").filter((l) => l !== ""), [join("nested", "deep.bench.rho")]);
    }));

  it("refuses a run with no bench files, naming what it searched", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "only.test.rho"), "fn main() -> i32 { 0 }\n");
      const result = rhoIn(dir, null, "bench");
      assert.equal(result.status, 2);
      assert.match(result.stderr, /no '\*\.bench\.rho' bench files found under/);
    }));

  it("refuses a compiled module named as a path, pointing at rho run", () =>
    inScratch((dir) => {
      const result = rhoIn(dir, null, "bench", "app.wasm");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /is a compiled module/);
      assert.match(result.stderr, /rho run/);
    }));
});

describe("rho bench — the quiet gate", () => {
  it("refuses a loaded mocked gate with exit 2 and the recipe's numbers, reporting nothing", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      const result = rhoIn(dir, mockGate(...LOADED), "bench");
      assert.equal(result.status, 2, result.stdout + result.stderr);
      assert.match(result.stderr, /machine not quiet \(calibration 5\.00x, load 0\.80\)/);
      assert.match(result.stderr, /quiet bar is load < 1\.50/);
      assert.doesNotMatch(result.stdout, /fib: best/);
    }));

  it("the gate line is the mock's and says it is not a measurement", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      const result = rhoIn(dir, mockGate(...LOADED), "bench", "--force");
      assert.equal(result.status, 0, result.stderr);
      assert.match(
        result.stdout,
        /gate: calibration 40\.0ms vs reference 8\.0ms \(5\.00x, loaded\), load 1m 0\.80.*mocked gate \(RHO_BENCH_GATE_MOCK\): not a measurement/,
      );
    }));

  it("--force overrides a loaded gate with the loud warning and reports with the gate named", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      const result = rhoIn(dir, mockGate(...LOADED), "bench", "--force");
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /FORCED by --force: numbers from a loaded machine are not a baseline/);
      assert.match(result.stdout, /fib: best .* \[calibration 5\.00x, load 0\.80\]/);
      assert.match(result.stdout, /1 kernel measured from 1 of 1 file/);
    }));

  it("a healthy mocked gate measures normally: no forcing, but the mock is always marked", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench");
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /\(1\.00x, healthy\), load 1m 0\.50/);
      assert.match(result.stdout, /mocked gate \(RHO_BENCH_GATE_MOCK\): not a measurement/);
      assert.doesNotMatch(result.stdout, /FORCED/);
    }));

  it("a malformed RHO_BENCH_GATE_MOCK spelling is a clean refusal", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      const result = rhoIn(dir, { RHO_BENCH_GATE_MOCK: "just-a-number" }, "bench");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /RHO_BENCH_GATE_MOCK must spell '<calibrationMs>\/<load1m>'/);
    }));
});

describe("rho bench — the protocol", () => {
  it("measures a speaking file: one kernel line per kernel, the gate named on every number", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      writeBenchFile(dir, "sum", "sum.bench.rho");
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench");
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /bench fib\.bench\.rho/);
      assert.match(result.stdout, /  fib: best [0-9.]+ms median [0-9.]+ms spread [0-9.na/]+x — 5 rounds x 5 batches x 100 iters \[calibration 1\.00x, load 0\.50\]/);
      assert.match(result.stdout, /  sum: best [0-9.]+ms median [0-9.]+ms spread [0-9.na/]+x — 5 rounds x 5 batches x 100 iters \[calibration 1\.00x, load 0\.50\]/);
      assert.match(result.stdout, /2 kernels measured from 2 of 2 files — 1 warm-up \+ 5 timed rounds per file/);
    }));

  it("ignores ordinary stdout lines and measures what speaks", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "prose.bench.rho"),
        [
          'import "std/bench";',
          "",
          "fn main() -> i32 {",
          '  println("a note about batches= without the marker");',
          '  let r = bench.bench("k", 10, fn() -> unit {',
      '    let x = 1 + 1;',
      '  });',
          "  println(bench.summarize(r));",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench");
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /  k: best /);
    }));

  it("refuses a malformed protocol line with the file and the line number", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "bad.bench.rho"),
        [
          "fn main() -> i32 {",
          '  println("k: batches=5 iters=100 min=oopsms median=1.0ms");',
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench");
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /error: bad\.bench\.rho \(warm-up\):1: malformed bench result line 'k: batches=5 iters=100 min=oopsms median=1\.0ms'/,
      );
      assert.match(result.stderr, /the protocol is std\/bench's summarize shape/);
    }));

  it("refuses a file that speaks no bench lines at all", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "quiet.bench.rho"), "fn main() -> i32 {\n  println(\"hello\");\n  0\n}\n");
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /speaks no bench lines/);
      assert.match(result.stderr, /std\/bench's bench\(\) per kernel/);
    }));

  it("refuses a kernel name stated twice in one run's output", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "twice.bench.rho"),
        [
          'import "std/bench";',
          "",
          "fn main() -> i32 {",
          '  let a = bench.bench("k", 10, fn() -> unit {',
      '    let x = 1;',
      '  });',
          '  let b = bench.bench("k", 20, fn() -> unit {',
      '    let y = 2;',
      '  });',
          "  println(bench.summarize(a));",
          "  println(bench.summarize(b));",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /kernel 'k' is stated twice/);
    }));

  it("refuses the same kernel name stated by two different files", () =>
    inScratch((dir) => {
      writeBenchFile(dir, "dup", "one.bench.rho");
      writeBenchFile(dir, "dup", "two.bench.rho");
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /kernel 'dup' is stated by both 'one\.bench\.rho' and 'two\.bench\.rho'/);
    }));

  it("a trapping kernel is a refusal carrying the trap, not a measurement", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "trap.bench.rho"),
        [
          'import "std/bench";',
          "",
          "fn main() -> i32 {",
          '  let r = bench.bench("boom", 10, fn() -> unit {',
          "    let a: Array[i32] = Array.new();",
          "    println(a[7]);",
          "  });",
          "  println(bench.summarize(r));",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /'trap\.bench\.rho' \(warm-up\) failed:/);
    }));

  it("a leaking kernel is refused — a bench run must end on a clean heap", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "leak.bench.rho"),
        [
          'import "std/bench";',
          "",
          "struct Node {",
          "  next: Option[Node],",
          "}",
          "",
          "fn ring() -> unit {",
          "  let mut a = Node { next: None };",
          "  let mut b = Node { next: None };",
          "  a.next = Some(b);",
          "  b.next = Some(a);",
          "}",
          "",
          "fn main() -> i32 {",
          '  let r = bench.bench("ring", 4, ring);',
          "  println(bench.summarize(r));",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /left [0-9]+ heap object\(s\) live after main\(\) returned/);
      assert.match(result.stderr, /a leaking kernel slows as it runs/);
    }));
});

describe("rho bench — the record and the baseline", () => {
  it("--json writes the record: the gate, the machine and the per-kernel numbers", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      const result = rhoIn(dir, mockGate(...LOADED), "bench", "--json", "rec.json", "--force");
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /wrote rec\.json \(1 kernel, quiet NO\)/);
      const record = JSON.parse(readFileSync(join(dir, "rec.json"), "utf8"));
      assert.equal(record.harness, "rho bench");
      assert.equal(record.gate.calibration.verdict, "loaded");
      assert.equal(record.gate.mocked, true);
      assert.equal(record.gate.forced, true);
      assert.equal(record.quiet, false);
      assert.match(record.machine.node, /^v/);
      assert.equal(typeof record.kernels.fib.best_ms, "number");
      assert.equal(typeof record.kernels.fib.median_ms, "number");
      assert.equal(record.kernels.fib.rounds, 5);
      assert.equal(record.kernels.fib.file, "fib.bench.rho");
      // The time-to-first-result columns: per file, the warm-up run's
      // instantiation and first main() call, with the engine named. The
      // numbers are the machine's; the pin is the columns' presence and
      // shape, never a wall-clock value.
      assert.equal(record.startup["fib.bench.rho"].engine, "builtin");
      assert.equal(typeof record.startup["fib.bench.rho"].instantiate_ms, "number");
      assert.equal(typeof record.startup["fib.bench.rho"].first_call_ms, "number");
    }));

  it("the start-up columns print under the file's line, per engine", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      const result = rhoIn(dir, mockGate(...LOADED), "bench", "--force");
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /start-up: instantiate [0-9.]+ms first call [0-9.]+ms — time to first result \(builtin engine, the warm-up run\)/);
    }));

  it("--json - puts the record on stdout, ahead of the compare's lines", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      // The baseline is fabricated, not measured: this pin is the stdout
      // plumbing (the record ahead of the compare's lines), and two live
      // wall measurements racing the suite's other legs turn the compare
      // into a load flake — the fast suite never asserts wall-clock
      // against a loaded machine. A slow baseline under the default bar
      // cannot regress whatever the fresh run measures.
      writeFileSync(
        join(dir, "rec.json"),
        JSON.stringify({ harness: "rho bench", kernels: { fib: { best_ms: 100000, median_ms: 100000, rounds: 5 } }, noise_bar: 1.5 }),
      );
      writeFileSync(join(dir, "rec.quiet.json"), "{}\n");
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench", "--json", "-", "--baseline", "rec.json");
      assert.equal(result.status, 0, result.stderr);
      const recordStart = result.stdout.indexOf("{");
      assert.ok(recordStart >= 0, "the record rides stdout");
      const record = JSON.parse(result.stdout.slice(recordStart, result.stdout.indexOf("}\n}") + 3));
      assert.equal(record.harness, "rho bench");
      assert.match(result.stdout, /no kernel regressed beyond the 1\.50x noise bar/);
    }));

  it("a compare against a sidecar-less record is refused; --allow-loaded proceeds with the warning", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      // The baseline is fabricated, not measured: the pin's subject is the
      // provenance plumbing, and two live wall measurements race the
      // suite's other legs (the fast suite never asserts wall-clock
      // against a loaded machine). A slow baseline under the default bar
      // cannot regress whatever the fresh run measures.
      writeFileSync(
        join(dir, "rec.json"),
        JSON.stringify({ harness: "rho bench", kernels: { fib: { best_ms: 100000, median_ms: 100000, rounds: 5 } }, noise_bar: 1.5 }),
      );
      const refused = rhoIn(dir, mockGate(...HEALTHY), "bench", "--baseline", "rec.json");
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /carries no quiet provenance \(no 'rec\.quiet\.json' beside it\)/);
      assert.match(refused.stderr, /numbers from a loaded machine are not a baseline/);
      assert.doesNotMatch(refused.stderr, /warning: baseline/);

      const allowed = rhoIn(dir, mockGate(...HEALTHY), "bench", "--baseline", "rec.json", "--allow-loaded");
      assert.equal(allowed.status, 0, allowed.stderr);
      assert.match(allowed.stderr, /warning: baseline 'rec\.json' carries no quiet provenance — numbers from a loaded machine are not a baseline; proceeding on --allow-loaded/);
      assert.match(allowed.stdout, /no kernel regressed beyond the 1\.50x noise bar/);
    }));

  it("a .quiet.json sidecar beside the record is the provenance the compare trusts", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      // The baseline is fabricated, not measured: the pin's subject is the
      // provenance plumbing, and two live wall measurements race the
      // suite's other legs (the fast suite never asserts wall-clock
      // against a loaded machine). A slow baseline under the default bar
      // cannot regress whatever the fresh run measures.
      writeFileSync(
        join(dir, "rec.json"),
        JSON.stringify({ harness: "rho bench", kernels: { fib: { best_ms: 100000, median_ms: 100000, rounds: 5 } }, noise_bar: 1.5 }),
      );
      // A sidecar's content is the walls-retake shape; only its presence
      // carries the provenance law here.
      writeFileSync(join(dir, "rec.quiet.json"), "{}\n");
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench", "--baseline", "rec.json");
      assert.equal(result.status, 0, result.stderr);
      assert.doesNotMatch(result.stderr, /warning: baseline/);
      assert.match(result.stdout, /baseline provenance: rec\.quiet\.json \(a quiet run's sidecar\)/);
    }));

  it("a regression beyond the noise bar names the kernel and the delta and exits 1", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      rhoIn(dir, mockGate(...HEALTHY), "bench", "--json", "rec.json");
      writeFileSync(join(dir, "rec.quiet.json"), "{}\n");
      // The fixture pretends the baseline ran 100x faster than the run's
      // reading: the ratio is what the compare judges, and the fixture is
      // a fixture — no wall claim rides it.
      const record = JSON.parse(readFileSync(join(dir, "rec.json"), "utf8"));
      record.kernels.fib.best_ms = record.kernels.fib.best_ms / 100;
      writeFileSync(join(dir, "rec.json"), JSON.stringify(record, null, 2));
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench", "--baseline", "rec.json");
      assert.equal(result.status, 1);
      assert.match(result.stdout, /REGRESSION fib: best .* vs baseline .* \([0-9]+[0-9.]*x > bar 1\.50x\)/);
      assert.match(result.stdout, /1 kernel regressed beyond the 1\.50x noise bar/);
    }));

  it("an improvement prints and exits 0; the bar gates regressions only", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      rhoIn(dir, mockGate(...HEALTHY), "bench", "--json", "rec.json");
      writeFileSync(join(dir, "rec.quiet.json"), "{}\n");
      const record = JSON.parse(readFileSync(join(dir, "rec.json"), "utf8"));
      record.kernels.fib.best_ms = record.kernels.fib.best_ms * 100;
      writeFileSync(join(dir, "rec.json"), JSON.stringify(record, null, 2));
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench", "--baseline", "rec.json");
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /improved fib: best .* \(0\.0[0-9]+x — the bar gates regressions only\)/);
      assert.match(result.stdout, /no kernel regressed beyond the 1\.50x noise bar/);
    }));

  it("the record's own noise_bar is the bar the compare judges by", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      rhoIn(dir, mockGate(...HEALTHY), "bench", "--json", "rec.json");
      writeFileSync(join(dir, "rec.quiet.json"), "{}\n");
      // The bar comes off the record, so the line names it and no drift the
      // machine can produce crosses a 100x bar: the same compare that sits
      // within the record's own bar would be a hair's breadth from
      // regressing under the recipe's default, and the fixture must not
      // gamble the verdict on which side of that hair the reading
      // lands. The default bar's behavior is pinned by the unit boundaries.
      const record = JSON.parse(readFileSync(join(dir, "rec.json"), "utf8"));
      record.noise_bar = 100;
      writeFileSync(join(dir, "rec.json"), JSON.stringify(record, null, 2));
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench", "--baseline", "rec.json");
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /noise bar 100\.00x \(the record's noise_bar\)/);
      assert.match(result.stdout, /fib: best .* <= bar 100\.00x/);
      assert.match(result.stdout, /no kernel regressed beyond the 100\.00x noise bar/);
    }));

  it("a baseline whose kernels do not match today's bench set is refused, both sides named", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      rhoIn(dir, mockGate(...HEALTHY), "bench", "--json", "rec.json");
      writeFileSync(join(dir, "rec.quiet.json"), "{}\n");
      const record = JSON.parse(readFileSync(join(dir, "rec.json"), "utf8"));
      record.kernels.extra = { ...record.kernels.fib };
      writeFileSync(join(dir, "rec.json"), JSON.stringify(record, null, 2));
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench", "--baseline", "rec.json");
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /the baseline's kernels do not match today's bench set — the record carries numbers today's bench set does not measure: extra \(today's bench set: fib; the record carries: fib, extra\)/,
      );
    }));

  it("a lab record's kernels.<name>.rho_ms is a baseline the compare reads", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      writeFileSync(
        join(dir, "lab.json"),
        JSON.stringify({
          date: "2026-12-20",
          machine: { load_1m: "12.11" },
          method: "min-of-9 timed runs",
          kernels: { fib: { rho_ms: 100.0, js_ms: 0.9 } },
        }),
      );
      writeFileSync(join(dir, "lab.quiet.json"), "{}\n");
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench", "--baseline", "lab.json");
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /improved fib: best .* vs baseline 100\.00ms \(0\.0[0-9]+x/);
    }));

  it("an unreadable record is refused by name, and a missing one gets the clean read error", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      writeFileSync(join(dir, "broken.json"), "{not json");
      writeFileSync(join(dir, "broken.quiet.json"), "{}\n");
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench", "--baseline", "broken.json");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /'broken\.json' is not valid JSON/);
      const missing = rhoIn(dir, mockGate(...HEALTHY), "bench", "--baseline", "nope.json");
      assert.equal(missing.status, 2);
      assert.match(missing.stderr, /'nope\.json' does not exist/);
    }));

  it("a record with no kernels table is refused, naming the shapes the reader knows", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      writeFileSync(join(dir, "empty.json"), JSON.stringify({ date: "2026-12-20" }));
      writeFileSync(join(dir, "empty.quiet.json"), "{}\n");
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench", "--baseline", "empty.json");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /carries no kernels table/);
      assert.match(result.stderr, /kernels\.<name>\.best_ms/);
      assert.match(result.stderr, /kernels\.<name>\.rho_ms/);
    }));

  it("--allow-loaded without --baseline is a refusal", () =>
    inScratch((dir) => {
      writeBenchFile(dir);
      const result = rhoIn(dir, mockGate(...HEALTHY), "bench", "--allow-loaded");
      assert.equal(result.status, 2);
      assert.match(result.stderr, /--allow-loaded only means something beside --baseline/);
    }));
});

describe("rho bench — the pure decisions (dist/benchcmd.js)", () => {
  it("parseBenchLine: the summarize shape parses; markers without a parse refuse; prose is ignored", () => {
    assert.deepEqual(benchcmd.parseBenchLine("fib: batches=5 iters=1000 min=1.25ms median=1.5ms"), {
      name: "fib",
      batches: 5,
      iters: 1000,
      minMs: 1.25,
      medianMs: 1.5,
    });
    assert.equal(benchcmd.parseBenchLine("k: batches=1 iters=1 min=2.5e-3ms median=0ms").minMs, 0.0025);
    assert.equal(benchcmd.parseBenchLine("k: batches=1 iters=1 min=NaNms median=1ms"), "malformed");
    assert.equal(benchcmd.parseBenchLine("k: batches=1 iters=1 min=Infinityms median=1ms"), "malformed");
    assert.equal(benchcmd.parseBenchLine("k: batches=1 iters=1 min=-1.0ms median=1ms"), "malformed", "a negative span is a broken clock, not a measurement");
    assert.equal(benchcmd.parseBenchLine("k: batches=1 iters=1 min=1ms"), "malformed");
    assert.equal(benchcmd.parseBenchLine("k: batches=x iters=1 min=1ms median=1ms"), "malformed");
    assert.equal(benchcmd.parseBenchLine(": batches=1 iters=1 min=1ms median=1ms"), "malformed");
    assert.equal(benchcmd.parseBenchLine("k: batches=1 iters=1 min=1ms median=1ms extra"), "malformed");
    assert.equal(benchcmd.parseBenchLine("a note about batches= without the marker"), "other");
    assert.equal(benchcmd.parseBenchLine(""), "other");
  });

  it("aggregateKernel: best is the rounds' min, median the rounds' median, spread max/min", () => {
    const s = (min, median) => ({ name: "k", batches: 5, iters: 10, minMs: min, medianMs: median });
    const stats = benchcmd.aggregateKernel("k", "k.bench.rho", [s(3, 4), s(2, 8), s(6, 5)]);
    assert.equal(stats.bestMs, 2);
    assert.equal(stats.medianMs, 5);
    assert.equal(stats.spread, 3);
    assert.equal(stats.rounds, 3);
    assert.equal(benchcmd.aggregateKernel("k", "f", [s(0, 0)]).spread, Infinity);
  });

  it("compareWithBaseline: the bar's boundaries — at it is within, past it regresses, under its reciprocal improves", () => {
    const stats = (ms) => [{ name: "k", file: "f", bestMs: ms, medianMs: ms, spread: 1, batches: 1, iters: 1, rounds: 1 }];
    const base = new Map([["k", 10]]);
    assert.equal(benchcmd.compareWithBaseline(stats(15), base, 1.5)[0].verdict, "within");
    assert.equal(benchcmd.compareWithBaseline(stats(15.0001), base, 1.5)[0].verdict, "regression");
    assert.equal(benchcmd.compareWithBaseline(stats(10 / 1.5), base, 1.5)[0].verdict, "within");
    assert.equal(benchcmd.compareWithBaseline(stats(10 / 1.5 - 1e-9), base, 1.5)[0].verdict, "improvement");
  });

  it("benchSetMismatch names both directions", () => {
    const mismatch = benchcmd.benchSetMismatch(["a", "b"], ["b", "c"]);
    assert.deepEqual(mismatch.missingInBaseline, ["a"]);
    assert.deepEqual(mismatch.notInBaseline, ["c"]);
  });

  it("readBaselineRecord: both shapes, the noise bar's source, and the refusals", () => {
    const ours = benchcmd.readBaselineRecord(
      JSON.stringify({ kernels: { fib: { best_ms: 3 } }, noise_bar: 2.5 }),
      "rec.json",
    );
    assert.equal(ours.kernels.get("fib"), 3);
    assert.equal(ours.noiseBar, 2.5);
    assert.match(ours.barSource, /the record's noise_bar/);
    const lab = benchcmd.readBaselineRecord(JSON.stringify({ kernels: { fib: { rho_ms: 4, js_ms: 5 } } }), "lab.json");
    assert.equal(lab.kernels.get("fib"), 4);
    assert.equal(lab.noiseBar, benchcmd.DEFAULT_NOISE_BAR);
    assert.match(lab.barSource, /the recipe's default/);
    assert.throws(() => benchcmd.readBaselineRecord("{oops", "x.json"), /is not valid JSON/);
    assert.throws(() => benchcmd.readBaselineRecord(JSON.stringify({ date: "x" }), "x.json"), /no kernels table/);
    assert.throws(
      () => benchcmd.readBaselineRecord(JSON.stringify({ kernels: { fib: { bytes: 12 } } }), "x.json"),
      /kernel 'fib' carries no comparable wall number/,
    );
  });

  it("quietSidecarPath: the .json suffix replaced, anything else appended", () => {
    assert.equal(benchcmd.quietSidecarPath("lab/results/rec.json"), "lab/results/rec.quiet.json");
    assert.equal(benchcmd.quietSidecarPath("rec"), "rec.quiet.json");
  });

  it("benchGateDecision: healthy and quiet proceeds; either leg alone refuses", () => {
    const healthy = { verdict: "healthy", observedMs: 8.1, referenceMs: 8.0, ratio: 1.01 };
    const loaded = { verdict: "loaded", observedMs: 40, referenceMs: 8.0, ratio: 5 };
    const gate = (calibration, load) => ({ calibration, loadavg1m: load, forced: false, mocked: true });
    assert.equal(benchcmd.benchGateDecision(gate(healthy, 0.4)).proceed, true);
    const byCalibration = benchcmd.benchGateDecision(gate(loaded, 0.4));
    assert.equal(byCalibration.proceed, false);
    assert.match(byCalibration.message, /machine not quiet \(calibration 5\.00x, load 0\.40\)/);
    const byLoad = benchcmd.benchGateDecision(gate(healthy, benchcmd.QUIET_LOADAVG_1M));
    assert.equal(byLoad.proceed, false, "the bar is strict: load < 1.5");
    assert.match(byLoad.message, /load 1\.50/);
  });
});
