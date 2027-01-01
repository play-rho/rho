/**
 * Black-box tests of `rho run --leak-report`: the host reads the alloc-log
 * side table after `main` returns and prints the histogram to stderr — one
 * line per leaked type, `2 × Node (allocated at main.rho:3, main.rho:4)` —
 * resolving every site offset against the source it compiled. A clean run
 * prints nothing extra; a module without the log names the build flags;
 * `--wasmtime` cannot read the table, so the pair refuses. The leak exit
 * check (leaks fail by default) makes every leaking run here exit 1 under
 * its report — `--leak-report` alone, on an opted-out build, keeps the
 * report-and-pass shape.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** The fix note every leak report closes with (the check's own remedy line). */
const FIX_NOTE =
  "leak fix: break the cycle with a weak reference — store 'Weak.new(x)', read it back with '.upgrade()' — or drop every owner before main returns; '[build] allow-leaks = true' turns this check off";

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run the CLI inside `dir` (project mode resolves the manifest from cwd). */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-leak-report-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const LEAKY = `struct Node { next: Option[Node] }
fn main() -> i32 {
  let mut a = Node { next: None };
  let mut b = Node { next: None };
  a.next = Some(b);
  b.next = Some(a);
  0
}
`;

const CLEAN = `struct Node { n: i32 }
fn main() -> i32 {
  let a = Node { n: 1 };
  if a.n != 1 {
    return 1;
  }
  0
}
`;

describe("rho run --leak-report", () => {
  it("a stranded drop hook's row is marked [Drop]", async () => {
    await inScratch(async (dir) => {
      // A cycle of Drop structs: the hooks never run (a count that never
      // reaches zero), and the report names the stranded type with its
      // marker — the one row shape a hook-carrying type can leak into.
      const file = join(dir, "main.rho");
      writeFileSync(
        file,
        `struct Node { peer: Option[Node], name: string }
impl Drop for Node {
  fn drop(mut self) {
    println("dropped \${self.name}");
  }
}
fn main() -> i32 {
  let mut a = Node { peer: None, name: "a" };
  let mut b = Node { peer: None, name: "b" };
  a.peer = Some(b);
  b.peer = Some(a);
  0
}
`,
      );
      const run = rho("run", file, "--leak-report");
      assert.equal(run.status, 1, run.stderr);
      // The hooks never ran: no "dropped" output ever prints. The leaking
      // run fails, so its quiet return value never prints either.
      assert.equal(run.stdout, "", run.stdout);
      assert.ok(run.stderr.includes(`error: '${file}' leaked — 2 live objects alive at exit`), run.stderr);
      assert.ok(run.stderr.includes("leak report: 2 live objects at exit"), run.stderr);
      assert.ok(
        /2 × Node \[Drop\] \(allocated at .*main\.rho:8, .*main\.rho:9\)/.test(run.stderr),
        run.stderr,
      );
      // The Option payload rides the niche repr (no wrapper box), so the
      // stranded heap is the two Nodes alone — and no row can carry a
      // hook-less Option spelling.
      assert.ok(!run.stderr.includes("Option[Node]"), run.stderr);
      assert.ok(run.stderr.includes(FIX_NOTE), run.stderr);
    });
  });

  it("a clean Drop program prints no report and runs its hooks", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "main.rho");
      writeFileSync(
        file,
        `struct Gate { name: string }
impl Drop for Gate {
  fn drop(mut self) {
    println("drop " + self.name);
  }
}
fn main() -> i32 {
  let g = Gate { name: "g" };
  0
}
`,
      );
      const run = rho("run", file, "--leak-report");
      assert.equal(run.status, 0, run.stderr);
      // The hook printed (the program wrote to fd 1, so the return value
      // stays quiet) and the run ended clean: no report.
      assert.equal(run.stdout.trim(), "drop g", run.stdout);
      assert.equal(run.stderr, "", `expected no report, got: ${run.stderr}`);
    });
  });

  it("a leaking program's report names the type and the allocation lines", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "main.rho");
      writeFileSync(file, LEAKY);
      const run = rho("run", file, "--leak-report");
      assert.equal(run.status, 1, run.stderr);
      // The histogram rides stderr (diagnostics stay off the program's
      // stdout); the leaking run fails, so the return value never prints.
      assert.equal(run.stdout, "", run.stdout);
      assert.ok(run.stderr.includes(`error: '${file}' leaked — 2 live objects alive at exit`), run.stderr);
      assert.ok(run.stderr.includes("leak report: 2 live objects at exit"), run.stderr);
      // One line per leaked type, the sites resolved to source lines: the
      // cycle is the two Nodes alone (the Option payload rides the niche
      // repr — no wrapper boxes).
      assert.ok(
        /2 × Node \(allocated at .*main\.rho:3, .*main\.rho:4\)/.test(run.stderr),
        run.stderr,
      );
      assert.ok(run.stderr.includes(FIX_NOTE), run.stderr);
    });
  });

  it("a clean program prints no report", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "main.rho");
      writeFileSync(file, CLEAN);
      const run = rho("run", file, "--leak-report");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stderr, "", `expected no report, got: ${run.stderr}`);
    });
  });

  it("a module without the log reports the live count and names the build flags", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "main.rho");
      writeFileSync(file, LEAKY);
      const out = join(dir, "leak.wasm");
      const build = rho("build", file, "-o", out);
      assert.equal(build.status, 0, build.stderr);
      const run = rho("run", out, "--leak-report");
      assert.equal(run.status, 1, run.stderr);
      assert.ok(run.stderr.includes("2 live objects at exit"), run.stderr);
      assert.ok(run.stderr.includes("alloc-log"), run.stderr);
      assert.ok(run.stderr.includes(FIX_NOTE), run.stderr);
      // The degraded report still cannot name lines (no compile in hand).
      assert.ok(!run.stderr.includes("main.rho:3"), run.stderr);
    });
  });

  it("the manifest's alloc-log builds the log the run reads", async () => {
    await inScratch(async (dir) => {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.rho"), LEAKY);
      writeFileSync(
        join(dir, "rho.toml"),
        '[package]\nname = "leakproj"\n\n[build]\nalloc-log = true\n',
      );
      // The project run compiles with the manifest's log and names lines.
      const run = rhoIn(dir, "run", "--leak-report");
      assert.equal(run.status, 1, run.stderr);
      assert.ok(run.stderr.includes("leak report: 2 live objects at exit"), run.stderr);
      assert.ok(/2 × Node \(allocated at .*main\.rho:3/.test(run.stderr), run.stderr);
    });
  });

  it("debug = true implies the allocation log", async () => {
    await inScratch(async (dir) => {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.rho"), LEAKY);
      writeFileSync(
        join(dir, "rho.toml"),
        '[package]\nname = "leakproj"\n\n[build]\ndebug = true\n',
      );
      const run = rhoIn(dir, "run", "--leak-report");
      assert.equal(run.status, 1, run.stderr);
      assert.ok(run.stderr.includes("leak report: 2 live objects at exit"), run.stderr);
    });
  });

  it("--wasmtime refuses the leak report by name", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "main.rho");
      writeFileSync(file, LEAKY);
      const run = rho("run", file, "--leak-report", "--wasmtime");
      assert.equal(run.status, 2);
      assert.ok(run.stderr.includes("--leak-report applies to the in-process engine only"), run.stderr);
      // The refusal fires before any spawn: no wasmtime output reaches the
      // streams even when wasmtime sits on PATH.
      assert.equal(run.stdout, "");
    });
  });

  it("the run's manual names the flag", () => {
    const help = rho("help", "run");
    assert.equal(help.status, 0);
    assert.ok(help.stdout.includes("--leak-report"), help.stdout);
    assert.ok(help.stdout.includes("leak histogram"), help.stdout);
  });

  it("one allocation site leaking N objects prints one line with the full count; frequency orders the lines", async () => {
    await inScratch(async (dir) => {
      // Two leak shapes in one program: forty self-cycling P objects whose
      // every element comes from the SAME struct literal (each iteration's
      // reassignment strands the last — the (tag, site) buckets collapse to
      // one line carrying the whole count) and a two-object cycle through
      // a table-holding struct (the table object itself is allocated inside
      // the shared runtime helper, which has no source site; the Option
      // payloads ride the niche repr — no wrapper boxes). The histogram
      // prints one line per type, bigger totals first, ties in name order —
      // the exact stderr pins the whole shape.
      const file = join(dir, "main.rho");
      writeFileSync(
        file,
        `struct H { next: Option[H], m: Map[string, i32] }
struct P { q: Option[P] }
fn main() -> i32 {
  let mut a = H { next: None, m: Map.new() };
  let mut b = H { next: None, m: Map.new() };
  a.next = Some(b);
  b.next = Some(a);
  let mut i = 0;
  while i < 40 {
    let mut p = P { q: None };
    p.q = Some(p);
    i += 1;
  }
  0
}
`,
      );
      const run = rhoIn(dir, "run", "main.rho", "--leak-report");
      assert.equal(run.status, 1, run.stderr);
      assert.equal(
        run.stderr,
        [
          `error: 'main.rho' leaked — 44 live objects alive at exit (a run that leaks fails by default)`,
          "leak report: 44 live objects at exit",
          "  40 × P (allocated at main.rho:10)",
          "  2 × H (allocated at main.rho:4, main.rho:5)",
          "  2 × Map (allocated at runtime helpers)",
          FIX_NOTE,
          "",
        ].join("\n"),
        run.stderr,
      );
    });
  });

  it("a prebuilt module built with the log names bare type tags and source offsets", async () => {
    await inScratch(async (dir) => {
      // The run holds no compile result for a prebuilt module, so the
      // entries cannot resolve to names and lines: the histogram falls back
      // to the IR's bare type tags and raw source offsets — still the exact
      // live count, still bucketed per (tag, site).
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(
        join(dir, "src", "main.rho"),
        `struct P { q: Option[P] }
fn main() -> i32 {
  let mut i = 0;
  while i < 5 {
    let mut p = P { q: None };
    p.q = Some(p);
    i += 1;
  }
  0
}
`,
      );
      writeFileSync(join(dir, "rho.toml"), '[package]\nname = "pre"\n\n[build]\nalloc-log = true\n');
      const build = rhoIn(dir, "build", "-o", "out.wasm");
      assert.equal(build.status, 0, build.stderr);
      const run = rhoIn(dir, "run", "out.wasm", "--leak-report");
      assert.equal(run.status, 1, run.stderr);
      // The niche repr's face: the five P objects self-cycle with no
      // wrapper boxes, so the bare-tag histogram carries one line.
      assert.ok(run.stderr.includes("leak report: 5 live objects at exit"), run.stderr);
      const tagLines = run.stderr.split("\n").filter((l) => l.includes("× type tag"));
      assert.equal(tagLines.length, 1, `one line per leaked type tag, got: ${run.stderr}`);
      for (const line of tagLines) {
        assert.match(line, /5 × type tag \d+ \(allocated at source offset \d+\)/, run.stderr);
      }
      assert.ok(!run.stderr.includes("main.rho"), run.stderr);
    });
  });
});
