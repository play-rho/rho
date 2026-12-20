/**
 * The help↔parser cross-check: the manuals and the argument parser can
 * never drift apart again. The parser's behavior is the ground truth —
 * every candidate flag is probed against the real CLI in a scratch
 * directory, where `error: unknown flag '…'` means refused and anything
 * else (a missing value, a missing manifest, a finished run) means the
 * parser accepted it. The directions, all enforced here:
 *
 * (a) manual → parser: every flag on a command's usage line is accepted,
 *     probed with the arm context the line itself spells (`--out` only
 *     beside `--lib`);
 * (b) parser → manual: every accepted flag is named in that command's own
 *     manual (usage line or topic paragraphs) — a new parser flag without
 *     a paragraph fails here;
 * (c) parser → hint: every plain-accepted flag is named in the
 *     accepted-flags hint the refusals print — the hint cannot lag the
 *     parser (this is the direction that once let `--depth-limit` go
 *     unnamed);
 * (d) hint → parser: every flag the hint names is really accepted — the
 *     hint cannot advertise what the parser refuses;
 * (e) manual → parser, globally: every flag named in any manual is
 *     accepted by some command or is a dispatcher flag (`--help`, `-h`)
 *     — a manual cannot name a typo;
 * (f) block ↔ manual: the usage block's flags per command equal the
 *     command manual's usage-line flags.
 *
 * The one blind spot a behavior probe cannot close: a flag the parser
 * accepts that is named nowhere and probed from nowhere. The law that
 * keeps it shut: a new flag lands together with an entry in FLAGS below
 * (one line), and directions (b)+(c) then force its manual paragraph and
 * its hint to name it.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** The commands with a per-command manual, in help order. */
const COMMANDS = ["build", "check", "run", "watch", "test", "fmt", "lint", "doc", "init", "new", "package", "help"];

/**
 * The universe of candidate flag spellings the probes draw from. Dispatcher
 * flags (`--help`, `-h`) never reach a command's parser — they are asserted
 * separately, not probed.
 */
const FLAGS = [
  "-o",
  "--diagnostics",
  "--dts",
  "--web",
  "--lib",
  "--out",
  "--report",
  "--compare",
  "--profile",
  "--initial-pages",
  "--max-pages",
  "--stack-budget",
  "--fixed-memory",
  "--oom-hook",
  "--wasmtime",
  "--extern",
  "--leak-report",
  "--run",
  "--list",
  "--filter",
  "--timeout",
  "--coverage",
  "--lcov",
  "-q",
  "--quiet",
  "--check",
  "--diff",
  "--fix",
  "--builtins",
  "--capabilities",
  "--force",
  "--version",
];
const DISPATCH_FLAGS = ["--help", "-h"];

/** Every flag-looking token in `text`: the `--long` forms and the bare `-x` forms. */
function flagsIn(text) {
  const found = [];
  for (const m of text.matchAll(/(?<![\w-])--[\w][\w-]*/g)) found.push(m[0]);
  for (const m of text.matchAll(/(?<![\w-])-[a-z](?![\w-])/g)) found.push(m[0]);
  return found;
}

/**
 * The flags of one usage arm, in order, each saying whether the line
 * brackets it (`[--dts]` — optional, stands alone) or not (`--lib` — a
 * bare arm gate the later flags may depend on).
 */
function armFlags(arm) {
  const tokens = [];
  let bracketed = false;
  for (const m of arm.matchAll(/(?<![\w-])(--[\w][\w-]*|-[a-z](?![\w-]))|(\[)|(\])/g)) {
    if (m[2]) bracketed = true;
    else if (m[3]) bracketed = false;
    else tokens.push({ flag: m[1], bracketed });
  }
  return tokens;
}

/** Run the CLI from `cwd`, resolved when the process exits. */
function rho(cwd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => resolve({ code, stdout: out, stderr: err }));
  });
}

/** Run `jobs` (thunks) with a small concurrency pool. */
async function runPool(jobs, limit = 16) {
  const results = new Array(jobs.length);
  let next = 0;
  async function worker() {
    while (next < jobs.length) {
      const i = next++;
      results[i] = await jobs[i]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, worker));
  return results;
}

describe("help ↔ parser cross-check", () => {
  /** Scratch roots: probes run in a manifest-less cwd; scaffolds land elsewhere. */
  let probeDir;
  let scaffoldDir;

  /** manual[c] = `rho help <c>` stdout; block[c] = the usage block's lines for c. */
  const manual = new Map();
  const block = new Map();
  /** accepted[c] = Set of flags the parser accepts (plain + contextual probes). */
  const accepted = new Map();
  /** hints[c] = the accepted-flags lines the command's refusals print (build: both modes). */
  const hints = new Map();

  before(async () => {
    probeDir = mkdtempSync(join(tmpdir(), "rho-help-probe-"));
    scaffoldDir = mkdtempSync(join(tmpdir(), "rho-help-scaffold-"));

    // The manuals and the usage block, one spawn per command plus the full help.
    const full = await rho(probeDir, ["--help"]);
    const lines = full.stdout.split("\n");
    const usageAt = lines.findIndex((l) => l === "Usage:");
    const blockLines = [];
    for (let i = usageAt + 1; i < lines.length && lines[i] !== ""; i++) blockLines.push(lines[i]);

    const jobs = COMMANDS.map((c) => async () => {
      const r = await rho(probeDir, ["help", c]);
      manual.set(c, r.stdout);
      block.set(
        c,
        blockLines.filter((l) => l.startsWith(`  rho ${c} `) || l.startsWith(`  rho ${c}[`)),
      );
    });
    await runPool(jobs);

    // The probes: every flag against every command. init/new get a target
    // directory so an accepted --force scaffolds into scratch, not at cwd.
    let scaffoldSeq = 0;
    const probeJobs = [];
    const record = (c, flag, r) => {
      const refused =
        r.stderr.startsWith(`error: unknown flag '${flag}'`) ||
        r.stderr.startsWith(`error: unknown command '${flag}'`);
      if (!refused) {
        if (!accepted.has(c)) accepted.set(c, new Set());
        accepted.get(c).add(flag);
      }
      return { c, flag, refused, r };
    };
    for (const c of COMMANDS) {
      for (const flag of FLAGS) {
        probeJobs.push(async () => {
          const args = [c, flag];
          if (c === "init" || c === "new") args.push(join(scaffoldDir, `probe-${scaffoldSeq++}`));
          return record(c, flag, await rho(probeDir, args));
        });
      }
    }
    // The contextual probes: each usage arm's unbracketed gate before a
    // bracketed flag (`build --lib [--out dist/]` — --out only beside --lib).
    for (const c of COMMANDS) {
      const usageLine = manual.get(c).split("\n").find((l) => l.startsWith(`Usage: rho ${c}`)) ?? "";
      const arms = usageLine.replace(`Usage: rho ${c} `, "").split(" | ");
      for (const arm of arms) {
        const tokens = armFlags(arm);
        for (let i = 0; i < tokens.length; i++) {
          const context = tokens.slice(0, i).filter((t) => !t.bracketed).map((t) => t.flag);
          if (context.length === 0) continue; // plain probe territory
          probeJobs.push(async () => {
            const args = [c, ...context, tokens[i].flag];
            if (c === "init" || c === "new") args.push(join(scaffoldDir, `probe-${scaffoldSeq++}`));
            return record(c, tokens[i].flag, await rho(probeDir, args));
          });
        }
      }
    }
    // The hint probes: one refused spelling per command (build twice — its
    // hint spells the --lib arm's flags only in lib mode).
    for (const c of COMMANDS) {
      for (const pre of c === "build" ? [[], ["--lib"]] : [[]]) {
        probeJobs.push(async () => {
          const r = await rho(probeDir, [c, ...pre, "--no-such-flag-anywhere"]);
          const line = r.stderr.split("\n").find((l) => l.startsWith("accepted flags: ")) ?? null;
          const key = pre.length > 0 ? `${c}:lib` : c;
          hints.set(key, line);
          return { c, hint: line, pre };
        });
      }
    }
    await runPool(probeJobs);
  });

  after(() => {
    rmSync(probeDir, { recursive: true, force: true });
    rmSync(scaffoldDir, { recursive: true, force: true });
  });

  it("bare `rho` prints the usage block and exits 0", async () => {
    const bare = await rho(probeDir, []);
    assert.equal(bare.code, 0);
    assert.ok(bare.stdout.includes("Usage:"), bare.stdout);
    assert.equal(bare.stdout, (await rho(probeDir, ["--help"])).stdout);
  });

  it("every command's manual prints, carries its usage line and the exit-status contract", () => {
    for (const c of COMMANDS) {
      const text = manual.get(c);
      assert.ok(text.includes(`Usage: rho ${c}`), `rho help ${c} must carry its usage line:\n${text}`);
      assert.ok(text.includes("Exit status: 0 on success"), `rho help ${c} states the exit contract`);
      assert.ok(text.includes("See 'rho --help' for every command and the full manual."), `rho help ${c} points back`);
    }
  });

  it("(a) every flag on a usage line is accepted, with the arm context the line spells", () => {
    for (const c of COMMANDS) {
      const usageLine = manual.get(c).split("\n").find((l) => l.startsWith(`Usage: rho ${c}`)) ?? "";
      const arms = usageLine.replace(`Usage: rho ${c} `, "").split(" | ");
      for (const arm of arms) {
        const tokens = armFlags(arm);
        for (let i = 0; i < tokens.length; i++) {
          const context = tokens.slice(0, i).filter((t) => !t.bracketed).map((t) => t.flag);
          assert.ok(
            accepted.get(c)?.has(tokens[i].flag),
            `rho ${c} usage line names '${tokens[i].flag}' (context: ${context.join(" ") || "none"}) but the parser refuses it`,
          );
        }
      }
    }
  });

  it("(b) every accepted flag is named in that command's own manual", () => {
    for (const c of COMMANDS) {
      const named = new Set(flagsIn(manual.get(c)));
      for (const flag of accepted.get(c) ?? []) {
        assert.ok(named.has(flag), `rho ${c} accepts '${flag}' but 'rho help ${c}' never names it`);
      }
    }
  });

  it("(c) every plain-accepted flag is named in the accepted-flags hint", () => {
    for (const c of COMMANDS) {
      // All the command's hint spellings, unioned: build prints one hint in
      // its default shape and another beside --lib, which alone names the
      // lib arm's flags.
      const lines = [hints.get(c), hints.get(`${c}:lib`)].filter((l) => typeof l === "string");
      if (lines.length === 0) continue; // `rho help` refuses flags as unknown commands: no hint exists
      for (const flag of accepted.get(c) ?? []) {
        assert.ok(
          lines.some((hint) => hint.includes(flag)),
          `rho ${c} accepts '${flag}' but no hint spelling names it: ${lines.join(" | ")}`,
        );
      }
    }
  });

  it("(d) every flag the hint names is really accepted", () => {
    for (const [key, hint] of hints) {
      if (hint === null) continue;
      const c = key.split(":")[0];
      const acceptedHere = new Set([...(accepted.get(c) ?? []), ...DISPATCH_FLAGS]);
      for (const flag of flagsIn(hint)) {
        assert.ok(acceptedHere.has(flag), `the rho ${c} hint advertises '${flag}' but the parser refuses it: ${hint}`);
      }
    }
  });

  it("(e) every flag named in any manual is accepted by some command or dispatches", () => {
    const globalAccepted = new Set([...DISPATCH_FLAGS]);
    for (const set of accepted.values()) for (const flag of set) globalAccepted.add(flag);
    for (const c of COMMANDS) {
      for (const flag of flagsIn(manual.get(c))) {
        assert.ok(globalAccepted.has(flag), `'rho help ${c}' names '${flag}' but no command accepts it`);
      }
    }
  });

  it("(f) the usage block's flags per command equal the manual's usage-line flags", () => {
    for (const c of COMMANDS) {
      const usageLine = manual.get(c).split("\n").find((l) => l.startsWith(`Usage: rho ${c}`)) ?? "";
      assert.deepEqual(
        [...new Set(flagsIn(block.get(c).join("\n")))].sort(),
        [...new Set(flagsIn(usageLine))].sort(),
        `the usage block and 'rho help ${c}' disagree on ${c}'s flags`,
      );
    }
  });

  it("an unknown flag names the accepted flags and the command's own manual", async () => {
    const r = await rho(probeDir, ["run", "--frobnicate"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /error: unknown flag '--frobnicate' for 'rho run'/);
    assert.match(r.stderr, /accepted flags: /);
    assert.match(r.stderr, /run 'rho help run' for this command's manual/);
  });
});

describe("refusal cures: did-you-mean suggestions and the help command's own edges", () => {
  let probeDir;

  before(() => {
    probeDir = mkdtempSync(join(tmpdir(), "rho-help-cures-"));
  });

  after(() => {
    rmSync(probeDir, { recursive: true, force: true });
  });

  /** Run the CLI from `probeDir`, resolved when the process exits. */
  function run(args) {
    return new Promise((resolve, reject) => {
      const p = spawn(process.execPath, [CLI, ...args], { cwd: probeDir, encoding: "utf8" });
      let out = "";
      let err = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (err += d));
      p.on("error", reject);
      p.on("close", (code) => resolve({ code, stdout: out, stderr: err }));
    });
  }

  it("the full manual carries every command manual's topic paragraph", async () => {
    // `rho help` promises "every command and every topic paragraph": each
    // topic block of each command's manual must appear in the full manual's
    // output verbatim. The check skips each manual's header, usage line,
    // summary line and trailing pointer — what stays is exactly the topics.
    const full = (await run(["--help"])).stdout;
    for (const c of COMMANDS) {
      const text = (await run(["help", c])).stdout;
      const blocks = text.split("\n").filter((line) => line !== "");
      const body = blocks.filter(
        (line) =>
          !/^rho \d+\.\d+\.\d+ — /.test(line) && // the version banner
          !line.startsWith("Usage: rho ") && // the usage line
          !line.startsWith("  ") && // the one-line summary
          line !== "See 'rho --help' for every command and the full manual.",
      );
      assert.ok(body.length > 0, `rho help ${c} keeps topic paragraphs to filter`);
      for (const paragraph of body) {
        assert.ok(
          full.includes(paragraph),
          `the full manual is missing 'rho help ${c}'s topic paragraph: ${paragraph.slice(0, 80)}…`,
        );
      }
    }
  });

  it("a typo'd flag names the closest real flag; a distant one guesses nothing", async () => {
    const near = await run(["build", "ok.rho", "--max-page", "4"]);
    assert.equal(near.code, 1);
    assert.match(near.stderr, /error: unknown flag '--max-page' for 'rho build' — did you mean '--max-pages'\?/);

    // A short flag suggests only its own case-variant, and only when the
    // case-variant exists on this command.
    const q = await run(["test", "-Q"]);
    assert.equal(q.code, 1);
    assert.match(q.stderr, /error: unknown flag '-Q' for 'rho test' — did you mean '-q'\?/);
    const qBuild = await run(["build", "ok.rho", "-Q"]);
    assert.equal(qBuild.code, 1);
    assert.doesNotMatch(qBuild.stderr, /did you mean/, "build has no -q: '-Q' must not guess '-o'");

    const far = await run(["build", "ok.rho", "--zzzqqq"]);
    assert.equal(far.code, 1);
    assert.doesNotMatch(far.stderr, /did you mean/, "nothing sits close: no suggestion");
    // The suggestion is additive: the hint and the manual pointer stay.
    assert.match(near.stderr, /accepted flags: /);
    assert.match(near.stderr, /run 'rho help build' for this command's manual/);
  });

  it("a typo'd command name names the closest command, at the dispatcher and in rho help", async () => {
    const dispatcher = await run(["buld"]);
    assert.equal(dispatcher.code, 1);
    assert.match(dispatcher.stderr, /error: unknown command 'buld' — did you mean 'build'\?/);
    // The known-commands list stays the no-suggestion cure.
    const stranger = await run(["frobnicate"]);
    assert.equal(stranger.code, 1);
    assert.doesNotMatch(stranger.stderr, /did you mean/);

    const viaHelp = await run(["help", "tst"]);
    assert.equal(viaHelp.code, 1);
    assert.match(viaHelp.stderr, /error: unknown command 'tst' — did you mean 'test'\?/);
  });

  it("'rho help <command>' takes one topic: an extra argument is refused, a later --help is not", async () => {
    const extra = await run(["help", "build", "extra"]);
    assert.equal(extra.code, 1);
    assert.equal(
      extra.stderr,
      "error: unexpected argument 'extra' for 'rho help' — it takes one command name; 'rho help' with none prints the full manual\n",
    );

    // A trailing --help is a help request, not a stray argument.
    const aliased = await run(["help", "build", "--help"]);
    assert.equal(aliased.code, 0);
    assert.equal(aliased.stdout, (await run(["help", "build"])).stdout);
  });
});
