// The memory watchdog's behaviour, exercised with small budgets and short
// lived native-memory hogs.  Nothing here measures the machine's available
// memory or asserts a wall-clock speed; the only real resource is a child
// deliberately killed at a few dozen MiB — a couple hundred once the
// daemon's settle is waited out — never near the machine's capacity.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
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

  test("the Linux status reader answers zero for a zombie, and None only for what it cannot see", () => {
    // /proc/<pid>/status of a zombie carries no VmRSS line — the mm left
    // with the exit — so a reader that believes only VmRSS calls the zombie
    // class unmeasurable, and the fail-closed law kills the whole command
    // tree after the grace (run 52087455417: the outer watchdog killed the
    // whole test batch on the zombie the test below spawns). The reader is
    // a pure function of the status text, so its law is pinned here on
    // every host, macOS included, against the shapes /proc answers.
    const read = (status) =>
      spawnSync(python, ["-c", [
        "import sys",
        "sys.path.insert(0, sys.argv[1])",
        "import memwatch",
        "answer = memwatch._proc_status_footprint(sys.stdin.read())",
        "print('None' if answer is None else answer)",
      ].join("\n"), fileURLToPath(new URL(".", import.meta.url))], { input: status, encoding: "utf8" });
    const exited = [
      "Name:\tpython3",
      "Umask:\t0022",
      "State:\tSTATE",
      "Tgid:\t4321",
      "Ngid:\t0",
      "Pid:\t4321",
      "PPid:\t4320",
      "TracerPid:\t0",
      "Uid:\t1001\t1001\t1001\t1001",
      "Gid:\t1001\t1001\t1001\t1001",
      "FDSize:\t0",
      "Groups:\t",
      "NStgid:\t4321",
      "NSpid:\t4321",
      "NSpgid:\t4320",
      "NSsid:\t4300",
      "Kthread:\t0",
      "Voluntary_ctxt_switches:\t1",
      "Nonvoluntary_ctxt_switches:\t0",
      "",
    ].join("\n");
    const kernelThread = [
      "Name:\tkthreadd",
      "Umask:\t0000",
      "State:\tI (idle)",
      "Tgid:\t2",
      "Ngid:\t0",
      "Pid:\t2",
      "PPid:\t0",
      "TracerPid:\t0",
      "Uid:\t0\t0\t0\t0",
      "Gid:\t0\t0\t0\t0",
      "FDSize:\t64",
      "Groups:\t",
      "NStgid:\t2",
      "NSpid:\t2",
      "NSpgid:\t0",
      "NSsid:\t0",
      "Kthread:\t1",
      "",
    ].join("\n");
    const live = [
      "Name:\tnode",
      "Umask:\t0022",
      "State:\tS (sleeping)",
      "Tgid:\t111",
      "Ngid:\t0",
      "Pid:\t111",
      "PPid:\t1",
      "TracerPid:\t0",
      "Uid:\t1001\t1001\t1001\t1001",
      "Gid:\t1001\t1001\t1001\t1001",
      "FDSize:\t256",
      "Groups:\t1001 ",
      "NStgid:\t111",
      "NSpid:\t111",
      "NSpgid:\t111",
      "NSsid:\t111",
      "VmPeak:\t  200000 kB",
      "VmSize:\t  150000 kB",
      "VmLck:\t       0 kB",
      "VmPin:\t       0 kB",
      "VmHWM:\t   90000 kB",
      "VmRSS:\t   80000 kB",
      "RssAnon:\t   50000 kB",
      "RssFile:\t   30000 kB",
      "RssShmem:\t       0 kB",
      "VmData:\t   20000 kB",
      "VmStk:\t     132 kB",
      "VmExe:\t    5000 kB",
      "VmLib:\t   10000 kB",
      "VmPTE:\t     200 kB",
      "VmSwap:\t       0 kB",
      "CoreDumping:\t0",
      "THP_enabled:\t0",
      "Threads:\t8",
      "",
    ].join("\n");
    const zeroFootprint = String(0);
    const cases = [
      ["a zombie", exited.replace("STATE", "Z (zombie)"), zeroFootprint],
      ["a dead task on a kernel that still shows it", exited.replace("STATE", "X (dead)"), zeroFootprint],
      ["a kernel thread", kernelThread, "None"],
      ["a live process, VmRSS in kB", live, String(80000 * 1024)],
    ];
    for (const [label, status, expected] of cases) {
      const r = read(status);
      assert.equal(r.status, 0, `${label}: ${r.stderr}`);
      assert.equal(r.stdout, `${expected}\n`, label);
    }
  });

  test("a status read that loses the race against the process's exit answers None, not a crash", () => {
    // The sampler reads /proc/<pid>/status for pids it has only just
    // listed; on a busy host the process can exit between the listing and
    // the read, and the read then answers ESRCH (ProcessLookupError), not
    // ENOENT (FileNotFoundError). Only ENOENT was mapped to "gone", so the
    // watch daemon's unguarded per-pid query died on the ESRCH —
    // unhandled SamplerError, exit 1, the coordination suite with it (CI
    // run 52189785041, node 24). The mapping lives in
    // _status_read_answer, a pure function of the read's outcome, so this
    // pin runs on every host, macOS included.
    const answer = (raiseLine) =>
      spawnSync(python, ["-I", "-c", [
        "import sys",
        "sys.path.insert(0, sys.argv[1])",
        "import memwatch",
        `def read(): raise ${raiseLine}`,
        "try:",
        "    answer = memwatch._status_read_answer(read, 4321)",
        "    print('None' if answer is None else answer)",
        "except memwatch.SamplerError as exc:",
        "    print(f'SamplerError: {exc}')",
      ].join("\n"), fileURLToPath(new URL(".", import.meta.url))], { encoding: "utf8" });
    const cases = [
      ["a read answering ENOENT", "FileNotFoundError(2, 'No such file or directory')", "None\n"],
      ["a read answering ESRCH", "ProcessLookupError(3, 'No such process')", "None\n"],
      ["a task caught mid-exit", "ValueError('invalid literal for int()')", "None\n"],
      ["a host that hides the process", "PermissionError(13, 'Permission denied')",
        "SamplerError: cannot read /proc/4321/status: [Errno 13] Permission denied\n"],
    ];
    for (const [label, raiseLine, expected] of cases) {
      const r = answer(raiseLine);
      assert.equal(r.status, 0, `${label}: ${r.stderr}`);
      assert.equal(r.stdout, expected, label);
    }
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
    const ownReg = mkdtempSync(join(tmpdir(), "rho-memwatch-watchreg-"));
    let watcher = null;
    let hog = null;
    let watcherExit = null;
    try {
      // The daemon's registry set must not inherit the suite's
      // $RHO_MEMWATCH_REGISTRY: under the scripted suite this whole test
      // file runs inside an outer `run`'s tree, and the coordination law
      // shields every descendant of a live registered run's root — an
      // inherited override let this daemon read the outer run's record and
      // hold the hog forever (the test waits on a hog that never dies, the
      // hog grows unbounded, and the outer runner kills the whole batch at
      // its budget). The empty registry of its own keeps the judgment
      // local, the isolation every coordination test below spells.
      watcher = spawn(python, [
        script, "watch", "--root", dir, "--process-mib", "48", "--tree-mib", "256", "--interval", "0.02",
      ], { env: { ...process.env, RHO_MEMWATCH_REGISTRY: ownReg }, stdio: ["ignore", "ignore", "pipe"] });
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
      rmSync(ownReg, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// The budget registry: `run` publishes its budgets under its pid for the
// command's lifetime, and a patrolling daemon defers to registered trees
// instead of double-enforcing them with its own defaults.  Every test here
// runs against an isolated registry dir (the $RHO_MEMWATCH_REGISTRY
// override) and an isolated --root, so neither the resident daemons on a
// working machine nor other lanes' processes can see these trees.
// ---------------------------------------------------------------------------

/** Grow to roughly capChunks x 4 MiB, hold, then exit cleanly. */
function holdSource(capChunks = 12, holdS = 1.2, chunkMiB = 4) {
  return [
    "import time",
    "chunks = []",
    `for _ in range(${capChunks}):`,
    `    block = bytearray(${chunkMiB} * 1024 * 1024)`,
    "    for at in range(0, len(block), 4096):",
    "        block[at] = 1",
    "    chunks.append(block)",
    "    time.sleep(0.03)",
    `time.sleep(${holdS})`,
    "print('registered-tree-survived')",
  ].join("\n");
}

const jsonFiles = (dir) => (existsSync(dir) ? readdirSync(dir) : []).filter((f) => f.endsWith(".json"));

function startDaemon(root, reg, processMib, treeMib) {
  // A null reg is the production daemon's shape: no override, every
  // registry found through checkout discovery alone.
  const env = { ...process.env };
  if (reg) {
    env.RHO_MEMWATCH_REGISTRY = reg;
  } else {
    delete env.RHO_MEMWATCH_REGISTRY;
  }
  const child = spawn(
    python,
    [script, "watch", "--root", root, "--process-mib", String(processMib), "--tree-mib", String(treeMib), "--interval", "0.02"],
    { env, stdio: ["ignore", "ignore", "pipe"] },
  );
  let log = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { log += chunk; });
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  return {
    child,
    log: () => log,
    exited,
    async ready() {
      const ok = await waitFor(() => log.includes("watching roots=") || child.exitCode !== null);
      assert.ok(ok, `watcher did not start: ${log}`);
      assert.equal(child.exitCode, null, `watcher exited early: ${log}`);
    },
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      const stopped = await exited;
      assert.deepEqual(stopped, { code: 0, signal: null }, `watcher did not stop cleanly: ${log}`);
      return stopped;
    },
  };
}

function startRun(reg, budgetArgs, command, cwd) {
  const child = spawn(
    python,
    [script, "run", ...budgetArgs, "--", python, "-c", command],
    { env: { ...process.env, RHO_MEMWATCH_REGISTRY: reg }, cwd, stdio: ["ignore", "pipe", "pipe"] },
  );
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { out += chunk; });
  child.stderr.on("data", (chunk) => { err += chunk; });
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  return { child, out: () => out, err: () => err, exited };
}

/** A bare detached hog in the watched root: the daemon's proper prey. */
function startBareHog(root, chunkMiB = 2) {
  return spawn(python, ["-c", hogSource(chunkMiB)], { cwd: root, stdio: "ignore", detached: true });
}

describe("memwatch budget coordination: run registers, watch defers", () => {
  test("a registered tree rides out a daemon whose own defaults would kill it", async () => {
    const root = mkdtempSync(join(tmpdir(), "rho-memwatch-coord-"));
    const reg = mkdtempSync(join(tmpdir(), "rho-memwatch-coordreg-"));
    let daemon = null;
    let run = null;
    try {
      daemon = startDaemon(root, reg, 16, 32);
      await daemon.ready();
      // The registry is found through the checkout root too, not only the
      // override: both directories are named on the watching line.
      assert.match(daemon.log(), new RegExp(`registries=[^\\n]*${realpathSync(reg).replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}`));
      assert.match(daemon.log(), new RegExp(`registries=[^\\n]*${join(realpathSync(root), "tools", ".memwatch-registry").replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}`));

      // ~48 MiB: past both of the daemon's budgets (16/32), under the
      // run's own 128 MiB.  The production incident exactly: a locally
      // named budget higher than the daemon's used to be unenforceable.
      run = startRun(reg, ["--process-mib", "128", "--tree-mib", "256", "--timeout", "10"], holdSource(), root);
      const runExit = await run.exited;
      assert.deepEqual(runExit, { code: 0, signal: null }, `run stderr:\n${run.err()}\ndaemon log:\n${daemon.log()}`);
      assert.equal(run.out(), "registered-tree-survived\n");
      assert.doesNotMatch(run.err(), /KILLED/);
      assert.doesNotMatch(daemon.log(), /KILLED/);
      assert.match(daemon.log(), /held reason=process-footprint pid=\d+ observed=[\d.]+MiB daemonLimit=16\.0MiB registeredRun pid=\d+ processMib=128 treeMib=256/);
      assert.match(daemon.log(), /held reason=tree-footprint pid=\d+ observed=[\d.]+MiB daemonLimit=32\.0MiB registeredRun pid=\d+ processMib=128 treeMib=256/);
      assert.ok(await waitFor(() => jsonFiles(reg).length === 0), `record should be removed on exit: ${jsonFiles(reg)}`);
      await daemon.stop();
    } finally {
      if (run && run.child.exitCode === null && run.child.signalCode === null) run.child.kill("SIGKILL");
      if (daemon && daemon.child.exitCode === null && daemon.child.signalCode === null) daemon.child.kill("SIGKILL");
      rmSync(root, { recursive: true, force: true });
      rmSync(reg, { recursive: true, force: true });
    }
  });

  test("inside a registered tree the run's own watchdog does the killing, at its own budget", async () => {
    const root = mkdtempSync(join(tmpdir(), "rho-memwatch-authority-"));
    const reg = mkdtempSync(join(tmpdir(), "rho-memwatch-authorityreg-"));
    let daemon = null;
    let run = null;
    try {
      daemon = startDaemon(root, reg, 16, 32);
      await daemon.ready();
      // The hog crosses the daemon's 16 MiB line long before the run's
      // 48 MiB one; only the run may act, so the kill report names the
      // run's budget and the daemon's log holds its hand the whole time.
      run = startRun(reg, ["--process-mib", "48", "--tree-mib", "256", "--interval", "0.02", "--timeout", "10"], hogSource(4), root);
      const runExit = await run.exited;
      assert.deepEqual(runExit, { code: 137, signal: null }, `run stderr:\n${run.err()}\ndaemon log:\n${daemon.log()}`);
      assert.match(run.err(), /KILLED reason=process-footprint pid=\d+ process=[\d.]+MiB processLimit=48\.0MiB/);
      assert.match(run.err(), /command killed: memory -> exit 137/);
      assert.doesNotMatch(daemon.log(), /KILLED/);
      assert.match(daemon.log(), /held reason=process-footprint .*daemonLimit=16\.0MiB registeredRun pid=\d+ processMib=48/);
      const killedPid = Number(run.err().match(/KILLED reason=process-footprint pid=(\d+)/)[1]);
      const gone = await waitFor(() => {
        try {
          process.kill(killedPid, 0);
        } catch {
          return true;
        }
        return false;
      });
      assert.ok(gone, `the run's own kill should reap the hog ${killedPid}`);
      assert.ok(await waitFor(() => jsonFiles(reg).length === 0), "record removed on exit");
      await daemon.stop();
    } finally {
      if (run && run.child.exitCode === null && run.child.signalCode === null) run.child.kill("SIGKILL");
      if (daemon && daemon.child.exitCode === null && daemon.child.signalCode === null) daemon.child.kill("SIGKILL");
      rmSync(root, { recursive: true, force: true });
      rmSync(reg, { recursive: true, force: true });
    }
  });

  test("a run wrapper met before its record lands does not doom its process group", async () => {
    // A run's wrapper is observable for the moments its interpreter takes
    // to publish its record, and judged inside that window it is an
    // unregistered tool process in its process group — a group over the
    // tree budget dies as a whole, so a daemon meeting a lane's first run
    // killed the lane's own group on sight (CI run 52087455417: node 24's
    // batch died 0.4s into the coordination tests above, the whole suite
    // with it). The daemon lets prey be seen for the settle before judging
    // it. The group here is a detached leader's own, never the test
    // runner's: a regression must red this test, not kill the suite.
    const root = mkdtempSync(join(tmpdir(), "rho-memwatch-settle-"));
    const reg = mkdtempSync(join(tmpdir(), "rho-memwatch-settlereg-"));
    let daemon = null;
    let leader = null;
    let leaderExit = null;
    try {
      daemon = startDaemon(root, reg, 16, 32);
      await daemon.ready();
      // The wrapper's record lands 0.5s after the daemon can already see
      // it: the startup window, stretched to a deterministic width.
      const wrapperSource = [
        "import runpy, sys, time",
        "time.sleep(0.5)",
        "sys.argv = [sys.argv[1], 'run', '--process-mib', '128', '--tree-mib', '256', '--timeout', '10', '--', sys.executable, '-c', sys.argv[2]]",
        "runpy.run_path(sys.argv[0], run_name='__main__')",
      ].join("\n");
      // The leader holds real unregistered mass in its group and, from
      // inside it, starts the run.
      leader = spawn(python, ["-c", [
        "import subprocess, sys",
        "script, root, hold, wrapper_source = sys.argv[1:5]",
        "mass = bytearray(64 * 1024 * 1024)",
        "for at in range(0, len(mass), 4096):",
        "    mass[at] = 1",
        "wrapper = subprocess.Popen([sys.executable, '-c', wrapper_source, script, hold], cwd=root)",
        "wrapper.wait()",
        "print('leader-survived' if wrapper.returncode == 0 else f'wrapper-exited-{wrapper.returncode}')",
        "sys.exit(wrapper.returncode)",
      ].join("\n"), script, root, holdSource(), wrapperSource], {
        env: { ...process.env, RHO_MEMWATCH_REGISTRY: reg },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });
      let out = "";
      leader.stdout.setEncoding("utf8");
      leader.stdout.on("data", (chunk) => { out += chunk; });
      leader.once("exit", (code, signal) => { leaderExit = { code, signal }; });
      assert.ok(await waitFor(() => leaderExit !== null, 20000), `the leader never exited; daemon log:\n${daemon.log()}`);
      assert.deepEqual(leaderExit, { code: 0, signal: null }, `daemon log:\n${daemon.log()}`);
      assert.match(out, /registered-tree-survived/);
      assert.match(out, /leader-survived/);
      assert.doesNotMatch(daemon.log(), /KILLED/);
      assert.match(daemon.log(), /settle=1s/);
      await daemon.stop();
    } finally {
      if (leader && leader.exitCode === null && leader.signalCode === null) leader.kill("SIGKILL");
      if (daemon && daemon.child.exitCode === null && daemon.child.signalCode === null) daemon.child.kill("SIGKILL");
      rmSync(root, { recursive: true, force: true });
      rmSync(reg, { recursive: true, force: true });
    }
  });

  test("an unregistered hog beside a registered run still faces the daemon's defaults", async () => {
    const root = mkdtempSync(join(tmpdir(), "rho-memwatch-unreg-"));
    const reg = mkdtempSync(join(tmpdir(), "rho-memwatch-unregreg-"));
    let daemon = null;
    let run = null;
    let hog = null;
    try {
      daemon = startDaemon(root, reg, 16, 32);
      await daemon.ready();
      // A registered run that stays small and spans the whole test: the
      // registry is live, but it shields only its own tree.
      run = startRun(reg, ["--process-mib", "128", "--tree-mib", "256", "--timeout", "12"], "import time; time.sleep(3); print('registered-run-done')", root);
      assert.ok(await waitFor(() => jsonFiles(reg).length === 1), `the run should publish exactly one record: ${jsonFiles(reg)}`);
      hog = startBareHog(root, 2);
      const hogExit = await new Promise((resolve) => hog.once("exit", (code, signal) => resolve({ code, signal })));
      assert.equal(hogExit.signal, "SIGKILL", `the unregistered hog must face the daemon; log so far: ${daemon.log()}`);
      assert.ok(await waitFor(() => daemon.log().includes(`KILLED reason=process-footprint pid=${hog.pid}`), 2000), daemon.log());
      // The registered neighbour rode through untouched.
      const runExit = await run.exited;
      assert.deepEqual(runExit, { code: 0, signal: null }, `run stderr:\n${run.err()}\ndaemon log:\n${daemon.log()}`);
      assert.equal(run.out(), "registered-run-done\n");
      await daemon.stop();
    } finally {
      if (hog && hog.exitCode === null && hog.signalCode === null) hog.kill("SIGKILL");
      if (run && run.child.exitCode === null && run.child.signalCode === null) run.child.kill("SIGKILL");
      if (daemon && daemon.child.exitCode === null && daemon.child.signalCode === null) daemon.child.kill("SIGKILL");
      rmSync(root, { recursive: true, force: true });
      rmSync(reg, { recursive: true, force: true });
    }
  });

  test("stale records fall back to daemon enforcement: dead root pid and expired wall deadline", async () => {
    const root = mkdtempSync(join(tmpdir(), "rho-memwatch-stale-"));
    const reg = mkdtempSync(join(tmpdir(), "rho-memwatch-stalereg-"));
    let daemon = null;
    let hog = null;
    let sleeper = null;
    try {
      daemon = startDaemon(root, reg, 16, 32);
      await daemon.ready();
      // A record whose root pid can never exist: darwin pids stay under
      // 100000 and Linux pid_max under 2^22, so 2^31-1 is deterministically
      // dead on both.  Backdated so the reader may prune it.
      const dead = join(reg, "2147483647.json");
      writeFileSync(dead, JSON.stringify({
        version: 1, pid: 2147483647, interpreter: "python3",
        process_mib: 4096, tree_mib: 8192, timeout_s: 0,
        started: Date.now() / 1000, deadline: 0, command: "stale-dead-root",
      }));
      const old = new Date(Date.now() - 120000);
      utimesSync(dead, old, old);
      hog = startBareHog(root, 2);
      const hogExit = await new Promise((resolve) => hog.once("exit", (code, signal) => resolve({ code, signal })));
      assert.equal(hogExit.signal, "SIGKILL", `a dead-root record must not shield; log so far: ${daemon.log()}`);
      assert.ok(await waitFor(() => daemon.log().includes(`KILLED reason=process-footprint pid=${hog.pid}`), 2000), daemon.log());
      assert.ok(await waitFor(() => !existsSync(dead), 3000), "the stale record should be pruned by a reader");
      if (hog.exitCode === null && hog.signalCode === null) hog.kill("SIGKILL");

      // Same defaults behind a live root whose wall deadline ran out:
      // expiry plus grace invalidates before liveness even matters.
      sleeper = spawn(python, ["-c", "import time; time.sleep(20)"], { stdio: "ignore" });
      const expired = join(reg, `${sleeper.pid}.json`);
      writeFileSync(expired, JSON.stringify({
        version: 1, pid: sleeper.pid, interpreter: "python3",
        process_mib: 4096, tree_mib: 8192, timeout_s: 1,
        started: Date.now() / 1000 - 100, deadline: Date.now() / 1000 - 99, command: "stale-expired",
      }));
      hog = startBareHog(root, 2);
      const secondExit = await new Promise((resolve) => hog.once("exit", (code, signal) => resolve({ code, signal })));
      assert.equal(secondExit.signal, "SIGKILL", `an expired record must not shield; log so far: ${daemon.log()}`);
      assert.ok(await waitFor(() => daemon.log().includes(`KILLED reason=process-footprint pid=${hog.pid}`), 2000), daemon.log());
      await daemon.stop();
    } finally {
      if (sleeper && sleeper.exitCode === null && sleeper.signalCode === null) sleeper.kill("SIGKILL");
      if (hog && hog.exitCode === null && hog.signalCode === null) hog.kill("SIGKILL");
      if (daemon && daemon.child.exitCode === null && daemon.child.signalCode === null) daemon.child.kill("SIGKILL");
      rmSync(root, { recursive: true, force: true });
      rmSync(reg, { recursive: true, force: true });
    }
  });

  test("a corrupt registry degrades to daemon enforcement without breaking the daemon", async () => {
    const root = mkdtempSync(join(tmpdir(), "rho-memwatch-corrupt-"));
    const reg = mkdtempSync(join(tmpdir(), "rho-memwatch-corruptreg-"));
    let daemon = null;
    let hog = null;
    try {
      writeFileSync(join(reg, "broken.json"), "{not json at all");
      // Whole JSON, wrong shape: no version, so it never shields — and
      // being fresh it is not pruned either; the daemon just rides past
      // it every sweep.
      writeFileSync(join(reg, "wrongshape.json"), JSON.stringify({ pid: 2147483647, deadline: 0 }));
      daemon = startDaemon(root, reg, 16, 32);
      await daemon.ready();
      hog = startBareHog(root, 2);
      const hogExit = await new Promise((resolve) => hog.once("exit", (code, signal) => resolve({ code, signal })));
      assert.equal(hogExit.signal, "SIGKILL", `corrupt records must degrade to defaults; log so far: ${daemon.log()}`);
      assert.ok(await waitFor(() => daemon.log().includes(`KILLED reason=process-footprint pid=${hog.pid}`), 2000), daemon.log());
      await daemon.stop();
    } finally {
      if (hog && hog.exitCode === null && hog.signalCode === null) hog.kill("SIGKILL");
      if (daemon && daemon.child.exitCode === null && daemon.child.signalCode === null) daemon.child.kill("SIGKILL");
      rmSync(root, { recursive: true, force: true });
      rmSync(reg, { recursive: true, force: true });
    }
  });

  test("concurrent runs keep distinct records and each cleans up its own", async () => {
    const reg = mkdtempSync(join(tmpdir(), "rho-memwatch-concurrent-"));
    let a = null;
    let b = null;
    try {
      a = startRun(reg, ["--process-mib", "111", "--tree-mib", "222", "--timeout", "10"], "import time; time.sleep(1.2); print('a-done')", process.cwd());
      b = startRun(reg, ["--process-mib", "333", "--tree-mib", "444", "--timeout", "10"], "import time; time.sleep(1.2); print('b-done')", process.cwd());
      assert.ok(await waitFor(() => jsonFiles(reg).length === 2), `both records should be live at once: ${jsonFiles(reg)}`);
      const byPid = new Map(jsonFiles(reg).map((f) => [Number(f.slice(0, -".json".length)), JSON.parse(readFileSync(join(reg, f), "utf8"))]));
      assert.deepEqual(new Set(byPid.keys()), new Set([a.child.pid, b.child.pid]), `records must key on the run pids: ${[...byPid.keys()]}`);
      assert.equal(byPid.get(a.child.pid).process_mib, 111);
      assert.equal(byPid.get(a.child.pid).tree_mib, 222);
      assert.equal(byPid.get(b.child.pid).process_mib, 333);
      assert.equal(byPid.get(b.child.pid).tree_mib, 444);
      const [exitA, exitB] = await Promise.all([a.exited, b.exited]);
      assert.deepEqual(exitA, { code: 0, signal: null }, a.err());
      assert.deepEqual(exitB, { code: 0, signal: null }, b.err());
      assert.equal(a.out(), "a-done\n");
      assert.equal(b.out(), "b-done\n");
      assert.ok(await waitFor(() => jsonFiles(reg).length === 0), `both records should be gone after exit: ${jsonFiles(reg)}`);
    } finally {
      for (const r of [a, b]) {
        if (r && r.child.exitCode === null && r.child.signalCode === null) r.child.kill("SIGKILL");
      }
      rmSync(reg, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Worktree lane and registry discovery.  A lane working in a git worktree
// typically overrides $RHO_MEMWATCH_REGISTRY to its own checkout root
// ($PWD/.memwatch-registry), which the daemon used to never read — it
// consulted only <checkout>/tools/.memwatch-registry, and a worktree that
// appeared after the daemon started was not discovered at all, so the
// daemon judged the lane's processes unregistered and killed them at its
// own defaults (the production incident: a worktree lane's vite build,
// peak 2066.5 MiB, exit 137 while its run had named 2048/4096+).  The
// pure-function tests here derive the checkout set from a fake layout (the
// script is copied into the fake repo, so _watch_roots anchors there); the
// live tests replay the incident against isolated roots, the way every
// coordination test above stays invisible to resident daemons.
// ---------------------------------------------------------------------------

const gitProbe = spawnSync("git", ["--version"], { encoding: "utf8" });
const gitMissing = gitProbe.error || gitProbe.status !== 0
  ? "git is not available: registered-worktree discovery cannot run"
  : false;
const gtest = gitMissing ? it.skip : it;

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Run the checkout/registry derivation against a copy of the script: the
 * copy's location anchors _watch_roots' default mode, exactly as the real
 * daemon's script location anchors it.  Prints one "root <path>" or
 * "registry <path>" line per discovered entry, with $RHO_MEMWATCH_REGISTRY
 * removed from the child's environment so the derivation exercises
 * discovery alone (the override is tested everywhere else in this file).
 */
function derive(memwatchCopyDir, explicit = null) {
  return spawnSync(python, ["-I", "-c", [
    "import os, sys",
    "sys.path.insert(0, sys.argv[1])",
    "import memwatch",
    "os.environ.pop('RHO_MEMWATCH_REGISTRY', None)",
    "explicit = None if sys.argv[2] == '-' else sys.argv[2].split('|')",
    "roots = memwatch._watch_roots(explicit)",
    "for root in roots:",
    "    print('root ' + root)",
    "for directory in memwatch._registry_dirs(roots):",
    "    print('registry ' + directory)",
  ].join("\n"), memwatchCopyDir, explicit === null ? "-" : explicit.join("|")], {
    encoding: "utf8",
    env: { ...process.env },
  });
}

function fakeRepo(home) {
  const main = join(home, "main");
  mkdirSync(join(main, "tools"), { recursive: true });
  writeFileSync(join(main, "tools", "memwatch.py"), readFileSync(script));
  return main;
}

function parseDerivation(out) {
  const roots = [];
  const registries = [];
  for (const line of out.stdout.split("\n")) {
    if (line.startsWith("root ")) roots.push(line.slice("root ".length));
    if (line.startsWith("registry ")) registries.push(line.slice("registry ".length));
  }
  return { roots, registries };
}

describe("memwatch watch: worktree lane and registry discovery", () => {
  test("the checkout scan finds worktree folders inside and beside the repo and consults registries in both shapes", () => {
    const home = mkdtempSync(join(tmpdir(), "rho-memwatch-disc-"));
    try {
      const main = fakeRepo(home);
      mkdirSync(join(main, "worktrees", "laneA", "tools"), { recursive: true });
      mkdirSync(join(home, "worktrees", "laneB"), { recursive: true });
      const { roots, registries } = parseDerivation(derive(join(main, "tools"), null));
      assert.equal(roots[0], realpathSync(main), "the repo itself is watched first");
      for (const checkout of [
        join(home, "worktrees"),
        join(home, "worktrees", "laneB"),
        join(main, "worktrees"),
        join(main, "worktrees", "laneA"),
      ]) {
        assert.ok(roots.includes(realpathSync(checkout)), `roots should include ${checkout}: got\n${roots.join("\n")}`);
      }
      for (const checkout of [main, join(main, "worktrees", "laneA"), join(home, "worktrees", "laneB")]) {
        const real = realpathSync(checkout);
        assert.ok(registries.includes(join(real, "tools", ".memwatch-registry")), `tools/ shape consulted for ${checkout}`);
        assert.ok(registries.includes(join(real, ".memwatch-registry")), `checkout-root shape consulted for ${checkout} (the lane override)`);
      }

      // A worktree that existed at the previous scan and is gone now drops
      // out of the watch: a deleted tree can hold neither prey nor records.
      mkdirSync(join(main, "worktrees", "gone"));
      const before = parseDerivation(derive(join(main, "tools"), null));
      const goneReal = join(realpathSync(join(main, "worktrees")), "gone");
      assert.ok(before.roots.includes(goneReal), "the live worktree is watched");
      rmSync(join(main, "worktrees", "gone"), { recursive: true, force: true });
      const after = parseDerivation(derive(join(main, "tools"), null));
      assert.ok(!after.roots.includes(goneReal), "a deleted worktree drops out of the watch");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  gtest("registered git worktrees are watched wherever they park; a locked one stays and a deleted one drops", () => {
    const home = mkdtempSync(join(tmpdir(), "rho-memwatch-gitdisc-"));
    try {
      const main = fakeRepo(home);
      const git = (...args) => spawnSync("git", ["-C", main, ...args], { encoding: "utf8" });
      assert.equal(git("init", "-q").status, 0, git("status").stderr);
      assert.equal(
        git("-c", "user.email=memwatch@test", "-c", "user.name=memwatch", "commit", "--allow-empty", "-q", "-m", "init").status,
        0,
        "the fake repo needs one commit for worktrees to hang off",
      );
      mkdirSync(join(home, "lanes"), { recursive: true });
      const inContainer = join(main, "worktrees", "wt-in");
      const outside = join(home, "lanes", "wt-out");
      const locked = join(home, "lanes", "wt-locked");
      const gone = join(main, "worktrees", "wt-gone");
      for (const [path, branch] of [[inContainer, "wt-in"], [outside, "wt-out"], [locked, "wt-locked"], [gone, "wt-gone"]]) {
        assert.equal(git("worktree", "add", "-q", "-b", branch, path).status, 0, `worktree add ${path}`);
      }
      assert.equal(git("worktree", "lock", locked).status, 0, "lock one worktree");
      rmSync(gone, { recursive: true, force: true });
      const { roots } = parseDerivation(derive(join(main, "tools"), null));
      for (const path of [inContainer, outside, locked]) {
        assert.ok(roots.includes(realpathSync(path)), `a registered worktree is watched wherever it parks: ${path}\n${roots.join("\n")}`);
      }
      const goneReal = join(realpathSync(join(main, "worktrees")), "wt-gone");
      assert.ok(!roots.includes(goneReal), `a registered but deleted worktree is not watched:\n${roots.join("\n")}`);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("an explicit --root patrols the checkout folders directly inside it too", () => {
    const home = mkdtempSync(join(tmpdir(), "rho-memwatch-expl-"));
    try {
      const main = fakeRepo(home);
      const anchor = join(home, "anchor");
      mkdirSync(join(anchor, "laneX", "tools"), { recursive: true });
      const { roots, registries } = parseDerivation(derive(join(main, "tools"), [anchor]));
      assert.ok(roots.includes(realpathSync(anchor)), `the anchor itself is watched:\n${roots.join("\n")}`);
      assert.ok(roots.includes(realpathSync(join(anchor, "laneX"))), `a lane directly inside the anchor is watched:\n${roots.join("\n")}`);
      const laneReal = realpathSync(join(anchor, "laneX"));
      assert.ok(registries.includes(join(laneReal, "tools", ".memwatch-registry")), "the lane's tools/ registry is consulted");
      assert.ok(registries.includes(join(laneReal, ".memwatch-registry")), "the lane's checkout-root registry is consulted");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("the incident replay: a daemon without the override holds a lane run that published at <worktree>/.memwatch-registry", async () => {
    const root = mkdtempSync(join(tmpdir(), "rho-memwatch-wtlane-"));
    let daemon = null;
    let run = null;
    try {
      const lane = join(root, "testcov");
      mkdirSync(lane);
      const laneReg = join(lane, ".memwatch-registry");
      daemon = startDaemon(root, null, 16, 32);
      await daemon.ready();
      const laneRegReal = join(realpathSync(lane), ".memwatch-registry");
      assert.match(
        daemon.log(),
        new RegExp(`registries=[^\\n]*${escapeRe(laneRegReal)}`),
        `the daemon must name the lane's checkout-root registry among the ones it reads:\n${daemon.log()}`,
      );

      // ~48 MiB against the daemon's own 16/32 defaults — exactly the
      // incident: a worktree lane's run, its budget named locally, its
      // record sitting at the checkout root the daemon used to miss.
      run = startRun(laneReg, ["--process-mib", "128", "--tree-mib", "256", "--timeout", "10"], holdSource(), lane);
      const runExit = await run.exited;
      assert.deepEqual(runExit, { code: 0, signal: null }, `run stderr:\n${run.err()}\ndaemon log:\n${daemon.log()}`);
      assert.equal(run.out(), "registered-tree-survived\n");
      assert.doesNotMatch(run.err(), /KILLED/);
      assert.doesNotMatch(daemon.log(), /KILLED/);
      assert.match(daemon.log(), /held reason=process-footprint pid=\d+ observed=[\d.]+MiB daemonLimit=16\.0MiB registeredRun pid=\d+ processMib=128 treeMib=256/);
      assert.ok(await waitFor(() => jsonFiles(laneReg).length === 0), `record should be removed on exit: ${jsonFiles(laneReg)}`);
      await daemon.stop();
    } finally {
      if (run && run.child.exitCode === null && run.child.signalCode === null) run.child.kill("SIGKILL");
      if (daemon && daemon.child.exitCode === null && daemon.child.signalCode === null) daemon.child.kill("SIGKILL");
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a worktree lane created after the daemon started joins the watch within a sweep and its registry is honored", async () => {
    const root = mkdtempSync(join(tmpdir(), "rho-memwatch-wtlate-"));
    let daemon = null;
    let run = null;
    try {
      daemon = startDaemon(root, null, 16, 32);
      await daemon.ready();
      // The lane and its registry exist only from now on: the daemon's
      // marks tell (the anchor's members changed) must re-scan within a
      // sweep, well inside the settle that would otherwise judge the
      // run's wrapper unregistered at the daemon's defaults.
      const lane = join(root, "late-lane");
      const laneReg = join(lane, ".memwatch-registry");
      mkdirSync(lane);
      run = startRun(laneReg, ["--process-mib", "128", "--tree-mib", "256", "--timeout", "10"], holdSource(), lane);
      const runExit = await run.exited;
      assert.deepEqual(runExit, { code: 0, signal: null }, `run stderr:\n${run.err()}\ndaemon log:\n${daemon.log()}`);
      assert.equal(run.out(), "registered-tree-survived\n");
      assert.doesNotMatch(daemon.log(), /KILLED/);
      assert.match(daemon.log(), new RegExp(`worktrees changed[^\\n]*${escapeRe(realpathSync(lane))}`));
      assert.match(daemon.log(), /held reason=process-footprint pid=\d+ observed=[\d.]+MiB daemonLimit=16\.0MiB registeredRun pid=\d+ processMib=128/);
      await daemon.stop();
    } finally {
      if (run && run.child.exitCode === null && run.child.signalCode === null) run.child.kill("SIGKILL");
      if (daemon && daemon.child.exitCode === null && daemon.child.signalCode === null) daemon.child.kill("SIGKILL");
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a discovered lane registry's stale and corrupt records shield nothing", async () => {
    const root = mkdtempSync(join(tmpdir(), "rho-memwatch-wtstale-"));
    let daemon = null;
    let hog = null;
    try {
      // The lane's checkout-root registry (the override shape) holding a
      // record whose root pid can never exist — darwin pids stay under
      // 100000 and Linux pid_max under 2^22, so 2^31-1 is deterministically
      // dead on both — plus one corrupt file.  The fail-safe law is per
      // discovered registry: dead and unreadable records fall back to the
      // daemon's defaults exactly as they do in the main checkout's.
      const lane = join(root, "lane");
      const laneReg = join(lane, ".memwatch-registry");
      mkdirSync(laneReg, { recursive: true });
      const dead = join(laneReg, "2147483647.json");
      writeFileSync(dead, JSON.stringify({
        version: 1, pid: 2147483647, interpreter: "python3",
        process_mib: 4096, tree_mib: 8192, timeout_s: 0,
        started: Date.now() / 1000, deadline: 0, command: "stale-dead-root",
      }));
      const old = new Date(Date.now() - 120000);
      utimesSync(dead, old, old);
      writeFileSync(join(laneReg, "broken.json"), "{not json at all");
      daemon = startDaemon(root, null, 16, 32);
      await daemon.ready();
      hog = startBareHog(lane, 2);
      const hogExit = await new Promise((resolve) => hog.once("exit", (code, signal) => resolve({ code, signal })));
      assert.equal(hogExit.signal, "SIGKILL", `a discovered registry's stale records must not shield; log so far: ${daemon.log()}`);
      assert.ok(await waitFor(() => daemon.log().includes(`KILLED reason=process-footprint pid=${hog.pid}`), 2000), daemon.log());
      assert.ok(await waitFor(() => !existsSync(dead), 3000), "the stale record in the discovered registry should be pruned by a reader");
      await daemon.stop();
    } finally {
      if (hog && hog.exitCode === null && hog.signalCode === null) hog.kill("SIGKILL");
      if (daemon && daemon.child.exitCode === null && daemon.child.signalCode === null) daemon.child.kill("SIGKILL");
      rmSync(root, { recursive: true, force: true });
    }
  });
});
