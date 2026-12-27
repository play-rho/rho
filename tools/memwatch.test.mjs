// The memory watchdog's behaviour, exercised with small budgets and short
// lived native-memory hogs.  Nothing here measures the machine's available
// memory or asserts a wall-clock speed; the only real resource is a child
// deliberately killed at a few dozen MiB, never near the machine's capacity.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./memwatch.py", import.meta.url));
const python = process.env.PYTHON || "python3";

const pythonProbe = spawnSync(python, ["-I", "-c", "print(1)"], { encoding: "utf8" });
const pythonMissing = pythonProbe.error || pythonProbe.status !== 0
  ? `${python} is not available: the watchdog cannot run`
  : false;
const test = pythonMissing ? it.skip : it;

function guarded(args, options = {}) {
  return spawnSync(python, [script, "run", ...args], {
    encoding: "utf8",
    timeout: 12000,
    ...options,
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 4000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (predicate()) return true;
    await sleep(10);
  }
  return predicate();
}

/** A Python program that keeps touching fresh native pages until killed. */
function hogSource(chunkMiB = 4) {
  return [
    "import time",
    "chunks = []",
    "while True:",
    `    block = bytearray(${chunkMiB} * 1024 * 1024)`,
    "    for at in range(0, len(block), 4096):",
    "        block[at] = 1",
    "    chunks.append(block)",
    "    time.sleep(0.01)",
    "",
  ].join("\n");
}

/**
 * A process that records its pid in a marker file, optionally spawns the
 * next generation of the tree, waits out a start delay so every marker in
 * the chain is on disk first, then grows a few touched native chunks and
 * holds them until it is killed.  Writing the marker through a .tmp plus
 * rename keeps the test from reading a half-written pid.
 */
function growSource() {
  return [
    "import os, subprocess, sys, time",
    "chunk_mib, chunks, marker, hold, start_delay = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3], float(sys.argv[4]), float(sys.argv[5])",
    'with open(marker + ".tmp", "w") as f:',
    "    f.write(str(os.getpid()))",
    "os.replace(marker + '.tmp', marker)",
    "child = None",
    "if len(sys.argv) > 6:",
    "    child = subprocess.Popen([sys.executable, sys.argv[0]] + sys.argv[6:])",
    "time.sleep(start_delay)",
    "pieces = []",
    "for _ in range(chunks):",
    "    block = bytearray(chunk_mib * 1024 * 1024)",
    "    for at in range(0, len(block), 4096):",
    "        block[at] = 1",
    "    pieces.append(block)",
    "    time.sleep(0.03)",
    "time.sleep(hold)",
    "if child is not None:",
    "    child.wait()",
    "",
  ].join("\n");
}

/** True when the process behind a pid marker file is really gone. */
async function assertDead(dir, marker, label) {
  const pid = Number(readFileSync(join(dir, marker), "utf8"));
  const gone = await waitFor(() => {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    return false;
  });
  assert.ok(gone, `${label} ${pid} survived the group kill`);
}

describe("memwatch run: bounds one command tree", () => {
  test("passes stdio and exit status through, and logs a normal exit", () => {
    const ok = guarded([
      "--process-mib", "128", "--tree-mib", "256", "--",
      python, "-c", 'import sys; print("out-line"); print("err-line", file=sys.stderr); sys.exit(7)',
    ]);
    assert.equal(ok.status, 7);
    assert.equal(ok.signal, null);
    assert.equal(ok.stdout, "out-line\n");
    assert.match(ok.stderr, /err-line/);
    assert.match(ok.stderr, /\[memwatch .*\] start pid=\d+ processLimit=128\.0MiB treeLimit=256\.0MiB/);
    assert.match(ok.stderr, /command exited code=7 .*peakProcess=.*peakTree=/);
    assert.doesNotMatch(ok.stderr, /KILLED/);

    const quiet = guarded([
      "--quiet", "--process-mib", "128", "--tree-mib", "256", "--",
      python, "-c", "print('quiet-output')",
    ]);
    assert.equal(quiet.status, 0);
    assert.equal(quiet.stdout, "quiet-output\n");
    assert.equal(quiet.stderr, "");
  });

  test("an observed zero-footprint live process (a zombie child) is not treated as hidden", () => {
    // A child that exits while its parent never reaps stays in the tree
    // as a zombie: readable, alive by signal 0, resident zero. The
    // sampler sees it whole — zero bytes is an answer, not a broken
    // observation — so the watchdog must ride out the observe grace and
    // let the command finish. The browser legs' short-lived helpers live
    // exactly here (a leg that spawns and closes many headless browsers
    // leaves one unreaped for a moment): treating the zombie class as
    // unmeasurable fail-closed the whole tree with exit 125 on the
    // runners (run 52073202576's chrome-contract).
    const r = guarded([
      "--quiet", "--process-mib", "128", "--tree-mib", "256", "--observe-grace", "1", "--timeout", "15", "--",
      python, "-c", [
        "import subprocess, sys, time",
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(0.05)'])",
        "time.sleep(2.5)",
        "child.poll()",
        "print('zombie-ridden-parent-done')",
      ].join("\n"),
    ]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.signal, null);
    assert.equal(r.stdout, "zombie-ridden-parent-done\n");
    assert.doesNotMatch(r.stderr, /KILLED/);
  });

  test("the named tolerate-unobservable exemption rides an unmeasurable tree; the default still fails closed", () => {
    // MEMWATCH_FAULT_UNOBSERVABLE is the tool's own host-fault hook: every
    // footprint reads as nothing, the whole tree is alive-but-unmeasurable.
    // With the flag named at the call site the command rides (logged by
    // name, budgets and the wall clock still enforced); without it the
    // fail-closed law kills after the grace exactly as before.
    const common = [
      "--quiet", "--process-mib", "128", "--tree-mib", "256", "--observe-grace", "1", "--timeout", "10", "--",
      python, "-c", "import time; time.sleep(1.5); print('rode-it-out')",
    ];
    const ridden = guarded(["--tolerate-unobservable", ...common], {
      env: { ...process.env, MEMWATCH_FAULT_UNOBSERVABLE: "1" },
    });
    assert.equal(ridden.status, 0, ridden.stderr);
    assert.equal(ridden.stdout, "rode-it-out\n");
    assert.match(ridden.stderr, /tolerated by name at the call site/);
    assert.doesNotMatch(ridden.stderr, /KILLED/);

    const strict = guarded(common, {
      env: { ...process.env, MEMWATCH_FAULT_UNOBSERVABLE: "1" },
    });
    assert.equal(strict.status, 125, strict.stderr);
    assert.match(strict.stderr, /KILLED reason=unobservable/);
  });

  test("kills native memory growth that no JavaScript heap flag bounds", () => {
    // Buffer.alloc is native memory outside the V8 old space; the 32 MiB
    // max-old-space-size is deliberately irrelevant to the watchdog.
    const js = "const keep = []; for (;;) keep.push(Buffer.alloc(4 * 1024 * 1024, 1));";
    const r = guarded([
      "--quiet", "--process-mib", "128", "--tree-mib", "384", "--interval", "0.02", "--timeout", "8", "--",
      process.execPath, "--max-old-space-size=32", "-e", js,
    ]);
    assert.equal(r.signal, null);
    assert.equal(r.status, 137, r.stderr);
    assert.match(r.stderr, /KILLED reason=process-footprint pid=\d+ process=[\d.]+MiB processLimit=128\.0MiB/);
    assert.match(r.stderr, /command killed: memory -> exit 137/);
    assert.doesNotMatch(r.stderr, /reason=timeout/);
    const observed = Number(r.stderr.match(/process=([\d.]+)MiB/)[1]);
    assert.ok(observed >= 128, `observed ${observed}MiB should have crossed the 128MiB limit`);
  });

  test("kills the whole group when several descendants exceed the tree budget together", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-memwatch-tree-"));
    try {
      writeFileSync(join(dir, "alloc.py"), [
        "import os, sys, time",
        "mib, marker = int(sys.argv[1]), sys.argv[2]",
        'with open(marker + ".tmp", "w") as f:',
        "    f.write(str(os.getpid()))",
        "os.replace(marker + '.tmp', marker)",
        "size = mib * 1024 * 1024",
        "block = bytearray(size)",
        "for at in range(0, size, 4096):",
        "    block[at] = 1",
        "time.sleep(30)",
        "",
      ].join("\n"));
      writeFileSync(join(dir, "root.py"), [
        "import os, subprocess, sys",
        "here = os.path.dirname(os.path.abspath(__file__))",
        'alloc = os.path.join(here, "alloc.py")',
        'children = [subprocess.Popen([sys.executable, alloc, "55", os.path.join(here, f"pid{i}")]) for i in range(2)]',
        "for child in children:",
        "    child.wait()",
        "",
      ].join("\n"));
      const r = guarded([
        "--quiet", "--process-mib", "96", "--tree-mib", "100", "--interval", "0.02", "--timeout", "10", "--",
        python, join(dir, "root.py"),
      ]);
      assert.equal(r.signal, null);
      assert.equal(r.status, 137, r.stderr);
      // Neither child alone crosses the 96 MiB per-process line; the pair
      // plus their parent crosses the 100 MiB tree line.
      assert.match(r.stderr, /KILLED reason=tree-footprint tree=[\d.]+MiB treeLimit=100\.0MiB/);
      assert.match(r.stderr, /command killed: memory -> exit 137/);
      assert.ok(existsSync(join(dir, "pid0")) && existsSync(join(dir, "pid1")), "both children should have started");
      await assertDead(dir, "pid0", "descendant");
      await assertDead(dir, "pid1", "descendant");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("kills a growing parent, child and grandchild past a small cap with no orphan left", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-memwatch-three-"));
    try {
      writeFileSync(join(dir, "grow.py"), growSource());
      // Each generation spawns the next and then idles through a shared
      // start delay, so all three markers are on disk roughly 130 ms in,
      // long before growth pushes the tree total past its 45 MiB line
      // around half a second in.  No single generation reaches the 60 MiB
      // per-process line; the three together grow past the tree cap.
      const grandchild = ["3", "4", join(dir, "pid2"), "30", "0.4"];
      const child = ["3", "4", join(dir, "pid1"), "30", "0.4", ...grandchild];
      const rootArgs = ["3", "4", join(dir, "pid0"), "30", "0.4", ...child];
      const r = guarded([
        "--quiet", "--process-mib", "60", "--tree-mib", "45", "--interval", "0.02", "--timeout", "10", "--",
        python, join(dir, "grow.py"), ...rootArgs,
      ]);
      assert.equal(r.signal, null);
      assert.equal(r.status, 137, r.stderr);
      assert.match(r.stderr, /KILLED reason=tree-footprint tree=[\d.]+MiB treeLimit=45\.0MiB/);
      assert.ok(existsSync(join(dir, "pid0")) && existsSync(join(dir, "pid1")) && existsSync(join(dir, "pid2")),
        "all three generations should have started");
      // The kill report names every generation: the whole group went.
      const reported = new Set((r.stderr.match(/ pids=([\d,]+)/) || ["", ""])[1].split(",").filter(Boolean));
      const expected = ["pid0", "pid1", "pid2"].map((m) => String(readFileSync(join(dir, m), "utf8")));
      assert.deepEqual([...reported].sort(), expected.sort());
      await assertDead(dir, "pid0", "parent");
      await assertDead(dir, "pid1", "child");
      await assertDead(dir, "pid2", "grandchild");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("fails closed when it cannot observe the command tree", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-memwatch-blind-"));
    try {
      // A slow 1 MiB-per-step hog: even unobserved for the grace period it
      // stays at a few dozen MiB, far from the machine's capacity.
      writeFileSync(join(dir, "hog.py"), [
        "import os, sys, time",
        'with open(sys.argv[1] + ".tmp", "w") as f:',
        "    f.write(str(os.getpid()))",
        "os.replace(sys.argv[1] + '.tmp', sys.argv[1])",
        "chunks = []",
        "while True:",
        "    block = bytearray(1024 * 1024)",
        "    for at in range(0, len(block), 4096):",
        "        block[at] = 1",
        "    chunks.append(block)",
        "    time.sleep(0.02)",
        "",
      ].join("\n"));
      const r = guarded([
        "--quiet", "--process-mib", "16", "--tree-mib", "64",
        "--observe-grace", "0.4", "--interval", "0.02", "--timeout", "8", "--",
        python, join(dir, "hog.py"), join(dir, "pid"),
      ], { env: { ...process.env, MEMWATCH_FAULT_UNOBSERVABLE: "1" } });
      assert.equal(r.signal, null);
      assert.equal(r.status, 125, r.stderr);
      assert.match(r.stderr, /KILLED reason=unobservable .*grace=0\.4s/);
      assert.doesNotMatch(r.stderr, /reason=(process-footprint|tree-footprint|timeout)/);
      await assertDead(dir, "pid", "unobservable hog");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reports a command that cannot start with the conventional statuses", () => {
    const notFound = guarded(["--quiet", "--", "rho-memwatch-no-such-binary-xyz"]);
    assert.equal(notFound.status, 127);
    assert.match(notFound.stderr, /command not found/);

    const dir = mkdtempSync(join(tmpdir(), "rho-memwatch-exec-"));
    try {
      const blocked = join(dir, "blocked.sh");
      writeFileSync(blocked, "#!/bin/sh\nexit 0\n");
      chmodSync(blocked, 0o644);
      const notExec = guarded(["--quiet", "--", blocked]);
      assert.equal(notExec.status, 126);
      assert.match(notExec.stderr, /command not executable/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("kills on the wall timeout with its own exit status", () => {
    const r = guarded([
      "--quiet", "--process-mib", "128", "--tree-mib", "256", "--interval", "0.02", "--timeout", "0.15", "--",
      python, "-c", "import time; time.sleep(30)",
    ]);
    assert.equal(r.signal, null);
    assert.equal(r.status, 124, r.stderr);
    assert.match(r.stderr, /KILLED reason=timeout .*timeout=0\.15s/);
    assert.match(r.stderr, /command killed: timeout -> exit 124/);
  });
});

describe("memwatch watch: catches commands started without the runner", () => {
  test("kills a runaway whose cwd is inside a watched checkout, then stops cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-memwatch-watch-"));
    let watcher = null;
    let hog = null;
    let watcherExit = null;
    try {
      watcher = spawn(python, [
        script, "watch", "--root", dir, "--process-mib", "48", "--tree-mib", "256", "--interval", "0.02",
      ], { stdio: ["ignore", "ignore", "pipe"] });
      let log = "";
      watcher.stderr.setEncoding("utf8");
      watcher.stderr.on("data", (chunk) => { log += chunk; });
      watcher.once("exit", (code, signal) => { watcherExit = { code, signal }; });
      const started = await waitFor(() => log.includes("watching roots=") || watcherExit !== null);
      assert.ok(started, `watcher did not start: ${log}`);
      assert.equal(watcherExit, null, `watcher exited early: ${log}`);

      // The hog leads its own process group (detached), the shape every
      // memwatch run launch has. Shared with the test runner's group, the
      // group's TOTAL — the whole parallel suite tree, far past any small
      // test budget — fires the tree-footprint event before the hog alone
      // crosses the per-process one, the log then says tree-footprint and
      // this test's process-footprint assertion races the scheduler (the
      // macOS pass was that race, the Linux CI run lost it).
      hog = spawn(python, ["-c", hogSource(2)], { cwd: dir, stdio: "ignore", detached: true });
      const hogExit = await new Promise((resolve) => {
        hog.once("exit", (code, signal) => resolve({ code, signal }));
      });
      assert.equal(hogExit.signal, "SIGKILL", `watch should SIGKILL the hog; log so far: ${log}`);
      assert.ok(await waitFor(() => log.includes(`KILLED reason=process-footprint pid=${hog.pid}`), 2000), log);
      assert.match(log, /observed=[\d.]+MiB limit=48\.0MiB/);
      assert.match(log, /executable=.*python/);

      watcher.kill("SIGTERM");
      const stopped = await new Promise((resolve) => watcher.once("exit", (code, signal) => resolve({ code, signal })));
      assert.deepEqual(stopped, { code: 0, signal: null });
      assert.match(log, /stopped signal=15/);
    } finally {
      if (hog && hog.exitCode === null && hog.signalCode === null) hog.kill("SIGKILL");
      if (watcher && watcherExit === null) watcher.kill("SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
