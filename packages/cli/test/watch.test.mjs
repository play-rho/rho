/**
 * Black-box tests of `rho watch` — the dev loop. Each test starts the built
 * CLI as a new process watching a scratch project, exactly the way a user
 * does, pokes watched files with atomic saves, and reads the one-line reports
 * back: the opening build, the rebuild lines, the diagnostic line, the
 * --run child's streamed output, and the Ctrl-C summary. The debounce runs
 * at RHO_WATCH_DEBOUNCE_MS so the waits are short and deterministic, and a
 * failed assertion always stops its session — a leaked watcher would hang
 * the whole suite.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { declareWorkspace } from "./std-fixture.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI to completion and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/**
 * A save a watching session can never see half-written: the text lands in a
 * sibling temp file and rename(2) swaps it in, so the watcher's polled read
 * sees either the old bytes or the new ones — never a truncated middle. A
 * plain writeFileSync holds a torn state for as long as the write takes, and
 * a poll landing inside that window counts an extra error build plus an
 * extra ok build that the exact build-count pins below refuse.
 */
function save(file, text) {
  const tmp = `${file}.watchtest-tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
    const dir = mkdtempSync(join(tmpdir(), "rho-watch-"));
  declareWorkspace(dir);
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Run `body` with a watch session over `args` from `cwd`; the session is
 * stopped whatever `body` does — an assertion failure must never leave a
 * watcher (or a run child) behind.
 */
async function withSession(cwd, args, body, debounceMs = 25) {
  const session = new Watch(cwd, args, debounceMs);
  try {
    return await body(session);
  } finally {
    session.stop();
  }
}

/** The watch children's command lines on this machine, for one target path. */
function runnersOf(realTarget) {
  const needle = `cli.js run ${realTarget}`;
  return execFileSync("ps", ["-axo", "command="], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line.includes(needle));
}

/** Last resort of the kill-law test: nothing of a failed assertion may keep spinning. */
function killRunners(realTarget) {
  try {
    execFileSync("pkill", ["-f", `cli.js run ${realTarget}`]);
  } catch {
    // pkill exits nonzero when nothing matched — that is the good case.
  }
}

/** A watch session: the CLI as a child process, its output accumulated, waits against it. */
class Watch {
  /**
   * `cwd` is the session's working directory; `args` the watch arguments
   * (`["watch", "proj", "--run"]`). The debounce always comes from the env
   * override so the waits are short.
   */
  constructor(cwd, args, debounceMs) {
    this.proc = spawn(process.execPath, [CLI, ...args], {
      cwd,
      env: { ...process.env, RHO_WATCH_DEBOUNCE_MS: String(debounceMs) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.stdout = "";
    this.stderr = "";
    this.proc.stdout.on("data", (d) => (this.stdout += d));
    this.proc.stderr.on("data", (d) => (this.stderr += d));
    this.exited = new Promise((resolve) => this.proc.once("close", (code) => resolve(code)));
  }

  /** Wait until `stdout` matches `regex`; with `nth`, until it has that many matches. */
  async waitFor(regex, nth = null, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const matches = this.stdout.match(regex);
      if (matches !== null && (nth === null || matches.length >= nth)) return matches;
      if (Date.now() > deadline) {
        throw new Error(
          `timed out waiting for ${regex} — stdout:\n${this.stdout}\nstderr:\n${this.stderr}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  /** Make sure nothing new arrives for `quietMs`: pins a change that must NOT rebuild. */
  async assertQuiet(regex, quietMs) {
    const before = (this.stdout.match(regex) ?? []).length;
    await new Promise((resolve) => setTimeout(resolve, quietMs));
    const after = (this.stdout.match(regex) ?? []).length;
    assert.equal(after, before, `nothing should rebuild in ${quietMs} ms, stdout:\n${this.stdout}`);
  }

  stop(signal = "SIGINT") {
    this.proc.kill(signal);
  }
}

const OK_LINE = /^\d\d:\d\d:\d\d ok — \d+\.\d+ ms$/gm;

/** A program that prints its marker and then spins for a minute: the kill law's victim. */
const SPINNER = (marker) =>
  [
    'import "std/clock";',
    "",
    "fn main() -> i32 {",
    `  println("${marker}");`,
    "  let mut spin = 0;",
    "  let start = clock.monotonicMs();",
    "  while clock.monotonicMs() - start < 60000.0 {",
    "    spin += 1;",
    "  }",
    "  if spin > 0 { 1 } else { 0 }",
    "}",
    "",
  ].join("\n");

/** A two-file project (rho.toml + src/main.rho importing src/util.rho). */
function writeClosureProject(proj) {
  mkdirSync(join(proj, "src"), { recursive: true });
  writeFileSync(join(proj, "rho.toml"), '[package]\nname = "watched"\nversion = "0.1.0"\n');
  writeFileSync(join(proj, "src", "main.rho"), 'import "util";\n\nfn main() -> i32 {\n  util.answer()\n}\n');
  writeFileSync(join(proj, "src", "util.rho"), "pub fn answer() -> i32 {\n  42\n}\n");
}

describe("rho watch — the dev loop", () => {
  it("reports the opening build, rebuilds on a save, prints one diagnostic line, recovers, and Ctrl-C sums it up at exit 0", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "app.rho");
      writeFileSync(file, "fn main() -> i32 {\n  7\n}\n");

      await withSession(dir, ["watch", "app.rho"], async (session) => {
        await session.waitFor(/watching 1 file from app\.rho \(Ctrl-C to stop\)\n/);
        await session.waitFor(OK_LINE); // the opening build's report
        assert.equal(session.stderr, "");

        // A clean save: one more ok line, nothing else.
        save(file, "fn main() -> i32 {\n  8\n}\n");
        await session.waitFor(OK_LINE, 2);

        // A broken save: the first diagnostic, one line, in the CLI's voice.
        save(file, 'fn main() -> i32 {\n  let x: i32 = "s";\n  0\n}\n');
        await session.waitFor(/^\d\d:\d\d:\d\d error — app\.rho:2:16: \[E0207\] /m);

        // The fix: back to ok.
        save(file, "fn main() -> i32 {\n  9\n}\n");
        await session.waitFor(OK_LINE, 3);

        session.stop();
        assert.equal(await session.exited, 0, "clean Ctrl-C exits 0");
        assert.equal(session.stderr, "", "a clean session keeps stderr empty");
        assert.match(session.stdout, /watching 1 file from app\.rho \(Ctrl-C to stop\)\n/);
        assert.match(session.stdout, /watched 1 file, 4 builds, 1 error\n/);
      });
    });
  });

  it("SIGTERM closes as cleanly as Ctrl-C", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "app.rho");
      writeFileSync(file, "fn main() -> i32 {\n  7\n}\n");

      await withSession(dir, ["watch", "app.rho"], async (session) => {
        await session.waitFor(OK_LINE);

        session.stop("SIGTERM");
        assert.equal(await session.exited, 0, "SIGTERM is a clean stop too");
        assert.match(session.stdout, /watched 1 file, 1 build, 0 errors\n/);
      });
    });
  });

  it("the watch set is the import closure plus the manifests: a dependency's save and rho.toml's rebuild, a stranger's does not", async () => {
    await inScratch(async (dir) => {
      const proj = join(dir, "proj");
      writeClosureProject(proj);

      await withSession(dir, ["watch", "proj"], async (session) => {
        await session.waitFor(/watching 3 files under proj \(Ctrl-C to stop\)\n/);
        await session.waitFor(OK_LINE);

        // An imported file's save rebuilds.
        save(join(proj, "src", "util.rho"), "pub fn answer() -> i32 {\n  43\n}\n");
        await session.waitFor(OK_LINE, 2);

        // The manifest's save rebuilds ([build] and [dependencies] ride it).
        save(join(proj, "rho.toml"), '[package]\nname = "watched"\nversion = "0.2.0"\n');
        await session.waitFor(OK_LINE, 3);

        // A file the build never loads is outside the set: no rebuild.
        save(join(proj, "src", "stranger.rho"), "pub fn unused() -> i32 {\n  0\n}\n");
        await session.assertQuiet(OK_LINE, 700);

        session.stop();
        assert.equal(await session.exited, 0);
        assert.match(session.stdout, /watched 3 files, 3 builds, 0 errors\n/);
      });
    });
  });

  it("a save-all storm inside the debounce window is one rebuild", async () => {
    await inScratch(async (dir) => {
      const proj = join(dir, "proj");
      writeClosureProject(proj);

      // A wide window: the storm's writes land well inside it.
      await withSession(dir, ["watch", "proj"], async (session) => {
        await session.waitFor(OK_LINE);

        // The storm: three participating files written back to back.
        save(join(proj, "src", "main.rho"), 'import "util";\n\nfn main() -> i32 {\n  util.answer() + 1\n}\n');
        save(join(proj, "src", "util.rho"), "pub fn answer() -> i32 {\n  43\n}\n");
        save(join(proj, "rho.toml"), '[package]\nname = "watched"\nversion = "0.1.1"\n');
        await session.waitFor(OK_LINE, 2);

        // Past the window: nothing else may have fired, however the OS
        // spread the saves' events.
        await session.assertQuiet(OK_LINE, 1500);

        session.stop();
        assert.equal(await session.exited, 0);
        assert.match(session.stdout, /watched 3 files, 2 builds, 0 errors\n/);
      });
    }, 1000);
  });

  it("--run streams the program's output and re-executes it after every good build", async () => {
    await inScratch(async (dir) => {
      const proj = join(dir, "proj");
      mkdirSync(join(proj, "src"), { recursive: true });
      writeFileSync(join(proj, "rho.toml"), '[package]\nname = "rerun"\nversion = "0.1.0"\n');
      writeFileSync(join(proj, "src", "main.rho"), 'fn main() -> i32 {\n  println("v1");\n  0\n}\n');

      await withSession(dir, ["watch", "proj", "--run"], async (session) => {
        await session.waitFor(/watching 2 files under .*proj — re-running on save \(Ctrl-C to stop\)\n/);
        await session.waitFor(OK_LINE);
        await session.waitFor(/v1\n/);

        // The save re-executes: v2 streams from the replacement run.
        save(join(proj, "src", "main.rho"), 'fn main() -> i32 {\n  println("v2");\n  0\n}\n');
        await session.waitFor(OK_LINE, 2);
        await session.waitFor(/v2\n/);

        session.stop();
        assert.equal(await session.exited, 0);
        assert.match(session.stdout, /watched 2 files, 2 builds, 0 errors\n/);
        assert.doesNotMatch(session.stdout, /run exited/);
      });
    });
  });

  it("--run kills the previous run's whole process group on the next save, and the shutdown kills the last one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-watch-kill-"));
    const proj = join(dir, "proj");
    try {
      mkdirSync(join(proj, "src"), { recursive: true });
      declareWorkspace(proj);
      writeFileSync(join(proj, "rho.toml"), '[package]\nname = "killlaw"\nversion = "0.1.0"\n\n[dependencies]\nstd = { package = "@play-rho/std", version = "^0.1.0" }\n');
      writeFileSync(join(proj, "src", "main.rho"), SPINNER("spin v1"));
      const realProj = realpathSync(proj); // the spelling the run child carries

      await withSession(dir, ["watch", "proj", "--run"], async (session) => {
        await session.waitFor(OK_LINE);
        await session.waitFor(/spin v1\n/);

        // The first run holds the process while watch stays responsive.
        await new Promise((resolve) => setTimeout(resolve, 400));
        const holding = runnersOf(realProj);
        assert.equal(holding.length, 1, "exactly one run holds:\n" + holding.join("\n"));

        // The save kills that group and starts the replacement.
        save(join(proj, "src", "main.rho"), SPINNER("spin v2"));
        await session.waitFor(OK_LINE, 2);
        await session.waitFor(/spin v2\n/);
        await new Promise((resolve) => setTimeout(resolve, 400));
        const after = runnersOf(realProj);
        assert.equal(after.length, 1, "the killed run left no orphan:\n" + after.join("\n"));

        // The shutdown kills the last one too: no survivors, exit 0.
        session.stop();
        assert.equal(await session.exited, 0);
        await new Promise((resolve) => setTimeout(resolve, 400));
        const survivors = runnersOf(realProj);
        assert.equal(survivors.length, 0, "no run survives the shutdown:\n" + survivors.join("\n"));
        // The summary's build and error counts are this test's law; the
        // file count follows the declared std route's own tree (the
        // spinner's clock import joins std's modules and manifest to the
        // closure), so only its shape is pinned here.
        assert.match(session.stdout, /watched \d+ files, 2 builds, 0 errors\n/);
      });
    } finally {
      try {
        killRunners(realpathSync(proj));
      } catch {
        // Nothing was created; nothing can be left spinning.
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a startup refusal exits nonzero before anything is watched", async () => {
    await inScratch(async (dir) => {
      // A file that does not exist.
      const missing = rho("watch", join(dir, "missing.rho"));
      assert.equal(missing.status, 2);
      assert.match(missing.stderr, /error: .*does not exist/);
      assert.equal(missing.stdout, "");

      // A compiled module: nothing to watch, the cure is rho run.
      writeFileSync(join(dir, "app.wasm"), "\0asm");
      const wasm = rho("watch", join(dir, "app.wasm"));
      assert.equal(wasm.status, 2);
      assert.match(wasm.stderr, /is a compiled module/);
      assert.match(wasm.stderr, /'rho run'/);

      // No manifest at or above the directory: the probe takes a bare
      // temporary directory of its own — the shared scratch declares the
      // std workspace (every watch session here needs it), so a manifest
      // always sits above `dir` and the bare walk would start watching
      // instead of refusing.
      const bareDir = mkdtempSync(join(tmpdir(), "rho-watch-bare-"));
      try {
        const bare = spawnSync(process.execPath, [CLI, "watch"], { cwd: bareDir, encoding: "utf8" });
        assert.equal(bare.status, 2);
        assert.match(bare.stderr, /error: no rho.toml found in this directory or above/);
        assert.equal(bare.stdout, "");
      } finally {
        rmSync(bareDir, { recursive: true, force: true });
      }

      // An unknown flag names the accepted flags and the manual.
      const flag = rho("watch", "--bogus");
      assert.equal(flag.status, 2);
      assert.match(flag.stderr, /error: unknown flag '--bogus' for 'rho watch'/);
      assert.match(flag.stderr, /accepted flags: --run/);
      assert.match(flag.stderr, /run 'rho help watch' for this command's manual/);
    });
  });

  it("a rho.toml edit that breaks the manifest is a located error line, and the session stays up for the fix", async () => {
    await inScratch(async (dir) => {
      const proj = join(dir, "proj");
      writeClosureProject(proj);

      await withSession(dir, ["watch", "proj"], async (session) => {
        await session.waitFor(OK_LINE);

        // The manifest save that cannot parse: the error names the spot.
        save(join(proj, "rho.toml"), '[package\nname = "broken"\n');
        await session.waitFor(/^\d\d:\d\d:\d\d error — .*rho\.toml:1:9: /m);

        // The fix: back to a clean build — the session never died.
        save(join(proj, "rho.toml"), '[package]\nname = "watched"\nversion = "0.1.0"\n');
        await session.waitFor(OK_LINE, 2);

        session.stop();
        assert.equal(await session.exited, 0, "the manifest error was a line, not an exit");
        assert.match(session.stdout, /watched 3 files, 3 builds, 1 error\n/);
      });
    });
  });

  it("a watched file deleted mid-watch reports, stays up, and its recreation rebuilds", async () => {
    await inScratch(async (dir) => {
      const proj = join(dir, "proj");
      writeClosureProject(proj);

      await withSession(dir, ["watch", "proj"], async (session) => {
        await session.waitFor(OK_LINE);

        // The deletion: the next build reports the broken import — a line,
        // not an exit.
        rmSync(join(proj, "src", "util.rho"));
        await session.waitFor(/^\d\d:\d\d:\d\d error — /m);
        await session.waitFor(/E0201\] cannot resolve import 'util'; tried 'util\.rho', 'util\/mod\.rho'/);

        // The recreation: the file the failed build shed nothing of — the
        // errored build keeps the old set joined to what it loaded — so the
        // recreation itself is seen and rebuilds.
        save(join(proj, "src", "util.rho"), "pub fn answer() -> i32 {\n  42\n}\n");
        await session.waitFor(OK_LINE, 2);

        session.stop();
        assert.equal(await session.exited, 0);
        assert.match(session.stdout, /watched 3 files, 3 builds, 1 error\n/);
      });
    });
  });

  it("RHO_WATCH_DEBOUNCE_MS=0 still coalesces and never spins", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "app.rho");
      writeFileSync(file, "fn main() -> i32 {\n  1\n}\n");

      await withSession(dir, ["watch", "app.rho"], async (session) => {
        await session.waitFor(/watching 1 file from app\.rho \(Ctrl-C to stop\)\n/);
        await session.waitFor(OK_LINE);

        save(file, "fn main() -> i32 {\n  2\n}\n");
        await session.waitFor(OK_LINE, 2);

        // The zero window arms the rebuild on the next tick; the build's own
        // save rides the fresh snapshot, so the loop goes quiet again —
        // no tight rebuild spin.
        await session.assertQuiet(OK_LINE, 800);

        session.stop();
        assert.equal(await session.exited, 0);
        assert.match(session.stdout, /watched 1 file, 2 builds, 0 errors\n/);
      });
    }, 0);
  });

  it("two saves of the same file inside one debounce window are one rebuild", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "app.rho");
      writeFileSync(file, "fn main() -> i32 {\n  1\n}\n");

      // A wide window: both saves land well inside it.
      await withSession(dir, ["watch", "app.rho"], async (session) => {
        await session.waitFor(OK_LINE);

        save(file, "fn main() -> i32 {\n  2\n}\n");
        save(file, "fn main() -> i32 {\n  3\n}\n");
        await session.waitFor(OK_LINE, 2);

        // Past the window: the second save's events were that same save's
        // tails against the fresh snapshot — nothing else fires.
        await session.assertQuiet(OK_LINE, 1800);

        session.stop();
        assert.equal(await session.exited, 0);
        assert.match(session.stdout, /watched 1 file, 2 builds, 0 errors\n/);
      });
    }, 1000);
  });

  it("a save that grows the import closure adopts the new file into the watch set", async () => {
    await inScratch(async (dir) => {
      const proj = join(dir, "proj");
      writeClosureProject(proj);

      await withSession(dir, ["watch", "proj"], async (session) => {
        await session.waitFor(/watching 3 files under proj \(Ctrl-C to stop\)\n/);
        await session.waitFor(OK_LINE);

        // The stranger arrives first: outside the set, so nothing rebuilds.
        save(join(proj, "src", "extra.rho"), "pub fn bonus() -> i32 {\n  1\n}\n");
        await session.assertQuiet(OK_LINE, 400);

        // The import lands: the rebuild adopts extra.rho — the summary at
        // exit counts four watched files.
        save(
          join(proj, "src", "main.rho"),
          'import "util";\nimport "extra";\n\nfn main() -> i32 {\n  util.answer() + extra.bonus()\n}\n',
        );
        await session.waitFor(OK_LINE, 2);

        session.stop();
        assert.equal(await session.exited, 0);
        assert.match(session.stdout, /watched 4 files, 2 builds, 0 errors\n/);
      });
    });
  });

  it("a [dependencies] table edit re-routes mid-session: the new route's module joins the closure without a restart", async () => {
    await inScratch(async (dir) => {
      const proj = join(dir, "proj");
      writeClosureProject(proj);
      // The route the dependency table will name later, its module already
      // on disk and outside the session's set.
      mkdirSync(join(proj, "vendor", "geom"), { recursive: true });
      // The route's target is a rho source package: its rho.toml opts it
      // into rho source consumption (the manifest-less shape refuses).
      writeFileSync(join(proj, "vendor", "geom", "rho.toml"), '[package]\nname = "geom"\nversion = "0.1.0"\nsource = "."\n');
      writeFileSync(join(proj, "vendor", "geom", "vec.rho"), "pub fn three() -> i32 {\n  3\n}\n");

      await withSession(dir, ["watch", "proj"], async (session) => {
        await session.waitFor(/watching 3 files under proj \(Ctrl-C to stop\)\n/);
        await session.waitFor(OK_LINE);

        // The dependency table's save rebuilds on its own — the version is
        // untouched, the table is the whole edit.
        save(
          join(proj, "rho.toml"),
          '[package]\nname = "watched"\nversion = "0.1.0"\n\n[dependencies]\ngeom = "vendor/geom"\n',
        );
        await session.waitFor(OK_LINE, 2);

        // The import lands: the rebuild resolves the new route and adopts
        // its module — the summary at exit counts the fourth watched file.
        save(
          join(proj, "src", "main.rho"),
          'import "util";\nimport "geom/vec";\n\nfn main() -> i32 {\n  util.answer() + vec.three()\n}\n',
        );
        await session.waitFor(OK_LINE, 3);

        // The adopted route's file is watched from here on: its save
        // rebuilds — the session re-resolved mid-flight, no restart.
        save(join(proj, "vendor", "geom", "vec.rho"), "pub fn three() -> i32 {\n  4\n}\n");
        await session.waitFor(OK_LINE, 4);

        session.stop();
        assert.equal(await session.exited, 0);
        // Five files: the session's three plus the adopted route's vec.rho
        // and the rho.toml that opts its package into rho source imports —
        // a dependency manifest is a watched input like any manifest.
        assert.match(session.stdout, /watched 5 files, 4 builds, 0 errors\n/);
      });
    });
  });

  it("a RHO_WATCH_DEBOUNCE_MS that is not a nonnegative integer refuses before anything is watched", async () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "app.rho"), "fn main() -> i32 {\n  1\n}\n");
      for (const bad of ["abc", "-5", "1.5"]) {
        const proc = spawnSync(process.execPath, [CLI, "watch", "app.rho"], {
          cwd: dir,
          encoding: "utf8",
          env: { ...process.env, RHO_WATCH_DEBOUNCE_MS: bad },
          timeout: 15000,
        });
        assert.equal(proc.status, 2, `RHO_WATCH_DEBOUNCE_MS=${bad} must refuse`);
        assert.equal(
          proc.stderr,
          `error: RHO_WATCH_DEBOUNCE_MS must be a nonnegative integer (milliseconds), found '${bad}'\n`,
          `RHO_WATCH_DEBOUNCE_MS=${bad}`,
        );
        // No banner, no build line: the refusal is the whole session.
        assert.equal(proc.stdout, "", `RHO_WATCH_DEBOUNCE_MS=${bad} must not start watching`);
      }
    }));
});
