/**
 * The help surface's laws and the help↔parser cross-check.
 *
 * Shape laws (the help surface itself):
 *
 * (s1) every command has a page — `rho help <command>` answers for each,
 *      and `rho <command> --help`/-h print the same page;
 * (s2) every page carries the shape: a usage line, a one-line summary, an
 *      Options list, at least one real example, and the command's own
 *      exit-status line;
 * (s3) a page fits one screen — the line ceiling below, measured from this
 *      implementation (the widest page is `rho help build`), generous
 *      enough that the law is a shape, not a byte chase;
 * (s4) the stale-list law: a page must not hardcode a count or enumerate a
 *      list another surface owns. Pinned on the lint page — it names no
 *      lint code and no lint count, and points at `rho lint --list` and
 *      `rho --explain`, the surfaces that own the registry — and on the
 *      build page, whose reserved feature tiers must equal the compiler's
 *      own table (a tier the compiler gains must appear, so a hand-written
 *      list cannot drift);
 * (s5) the command list (`rho help`, `rho --help`, bare `rho` — one source,
 *      several spellings) names exactly the manual commands, in help
 *      order, with each row's summary equal to the page's own summary.
 *
 * Cross-checks with the argument parser, whose behavior is the ground
 * truth — every candidate flag is probed against the real CLI in a scratch
 * directory, where `error: unknown flag '…'` means refused and anything
 * else (a missing value, a missing manifest, a finished run) means the
 * parser accepted it. The directions, all enforced here:
 *
 * (a) manual → parser: every flag on a command's usage line is accepted,
 *     probed with the arm context the line itself spells (`--out` only
 *     beside `--lib`);
 * (b) parser → manual: every accepted flag is named in that command's own
 *     page (usage line or options/notes) — a new parser flag without a
 *     row fails here;
 * (c) parser → hint: every plain-accepted flag is named in the
 *     accepted-flags hint the refusals print — the hint cannot lag the
 *     parser (this is the direction that once let `--depth-limit` go
 *     unnamed);
 * (d) hint → parser: every flag the hint names is really accepted — the
 *     hint cannot advertise what the parser refuses;
 * (e) manual → parser, globally: every flag named in any page is accepted
 *     by some command or is a dispatcher verb (`--help`, `-h`, `--explain`,
 *     `--version`) — a page cannot name a typo.
 *
 * The one blind spot a behavior probe cannot close: a flag the parser
 * accepts that is named nowhere and probed from nowhere. The law that
 * keeps it shut: a new flag lands together with an entry in FLAGS below
 * (one line), and directions (b)+(c) then force its options row and its
 * hint to name it.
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
const COMMANDS = ["build", "api", "abi", "check", "dts", "run", "watch", "test", "bench", "fmt", "lint", "doc", "externs", "init", "new", "add", "remove", "deps", "package", "pack", "sync", "help"];

/**
 * The one-screen budget for a page. Measured from this implementation: the
 * widest page is `rho help build` at 48 — its rows carry the env-argv pair,
 * the build-identity rows (--build-info, --set, --build-id), the
 * memory-statistics --mem-report row, the --opt row, the why-analyzer row
 * (`rho build --report=why:std/json.parse`, the keep chain of one item),
 * and the global output flags' row (`-q/--quiet, --verbose`, appended to
 * every page by the renderer) takes the one after it — so the pin trips
 * only when a page stops being a page.
 */
const PAGE_LINE_CEILING = 48;

/**
 * The universe of candidate flag spellings the probes draw from. Dispatcher
 * verbs (`--help`, `-h`, `--explain`, `--version`) never reach a command's
 * parser — they are asserted separately, not probed.
 */
const FLAGS = [
  "-o",
  "--diagnostics",
  "--dts",
  "--web",
  "--component",
  "--lib",
  "--out",
  "--shared",
  "--names",
  "--ns",
  "--report",
  "--compare",
  "--profile",
  "--features",
  "--inline-max-bytes",
  "--initial-pages",
  "--max-pages",
  "--stack-budget",
  "--fixed-memory",
  "--oom-hook",
  "--debug",
  "--wasm-opt",
  "--set",
  "--build-id",
  "--opt",
  "--sourcemap",
  "--vectorize-report",
  "--build-info",
  "--no-cache",
  "--wasmtime",
  "--extern",
  "--serial-transcripts",
  "--webcodecs-transcripts",
  "--midi-transcripts",
  "--webgl-transcripts",
  "--webgpu-transcripts",
  "--leak-report",
  "--mem-report",
  "--workers",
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
  "--std-profile",
  "--builtins",
  "--capabilities",
  "--force",
  "--as",
  "--allow-loaded",
  "--baseline",
  "--json",
  "--project",
  "--reporter",
  "--format",
  "--verbose",
  "--version",
];
const DISPATCH_FLAGS = ["--help", "-h", "--explain", "--version", "-v", "-V", "version"];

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

/** The line after the page's usage line and its blank: the one-line summary. */
function summaryOf(command, page) {
  const lines = page.split("\n");
  const usageAt = lines.findIndex((l) => l.startsWith(`Usage: rho ${command}`));
  assert.ok(usageAt >= 0, `rho help ${command} carries a usage line`);
  const summary = lines[usageAt + 2];
  assert.ok(summary !== undefined && summary.startsWith("  "), `rho help ${command} carries a summary line under its usage`);
  return summary.trim();
}

/** The lines of one page section (`Options:`, `Notes:`, `Examples:`). */
function sectionLines(page, header) {
  const lines = page.split("\n");
  const at = lines.findIndex((l) => l === header);
  if (at < 0) return [];
  const rows = [];
  for (let i = at + 1; i < lines.length && lines[i] !== ""; i++) rows.push(lines[i]);
  return rows;
}

/** The command list's rows: name → summary, in list order. */
function listRows(listText) {
  const lines = listText.split("\n");
  const at = lines.findIndex((l) => l === "Commands:");
  assert.ok(at >= 0, "the command list carries a Commands: section");
  const rows = new Map();
  for (let i = at + 1; i < lines.length && lines[i] !== ""; i++) {
    const m = /^  (rho [a-z]+) {2}(.+)$/.exec(lines[i]);
    assert.ok(m, `the command list's row shape holds: '${lines[i]}'`);
    rows.set(m[1].replace(/^rho /, ""), m[2].trim());
  }
  return rows;
}

describe("help surface laws", () => {
  /** Scratch roots: probes run in a manifest-less cwd; scaffolds land elsewhere. */
  let probeDir;
  let scaffoldDir;

  /** manual[c] = `rho help <c>` stdout; list = the command list's stdout. */
  const manual = new Map();
  let listText = "";
  /** accepted[c] = Set of flags the parser accepts (plain + contextual probes). */
  const accepted = new Map();
  /** hints[c] = the accepted-flags lines the command's refusals print (build: both modes). */
  const hints = new Map();

  before(async () => {
    probeDir = mkdtempSync(join(tmpdir(), "rho-help-probe-"));
    scaffoldDir = mkdtempSync(join(tmpdir(), "rho-help-scaffold-"));

    // The command list and the manuals, one spawn per command.
    listText = (await rho(probeDir, ["--help"])).stdout;
    const jobs = COMMANDS.map((c) => async () => {
      manual.set(c, (await rho(probeDir, ["help", c])).stdout);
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

  it("(s1) bare `rho`, `rho --help`, `-h` and `rho help` print the same command list, exit 0", async () => {
    for (const spelling of [[], ["--help"], ["-h"], ["help"]]) {
      const r = await rho(probeDir, spelling);
      assert.equal(r.code, 0);
      assert.equal(r.stdout, listText, `spelling '${spelling.join(" ") || "bare"}' prints the same list`);
    }
    assert.match(listText, /Commands:/, listText);
  });

  it("(s2) every command's page: usage, summary, options, an example, its exit status, the pointer back", () => {
    for (const c of COMMANDS) {
      const text = manual.get(c);
      const lines = text.split("\n");
      assert.ok(
        lines.some((l) => l === `Usage: rho ${c}` || l.startsWith(`Usage: rho ${c} `)),
        `rho help ${c} must carry its usage line:\n${text}`,
      );
      assert.ok(summaryOf(c, text).length > 0, `rho help ${c} carries a one-line summary`);
      assert.ok(sectionLines(text, "Options:").length > 0, `rho help ${c} carries an Options list`);
      const examples = sectionLines(text, "Examples:").filter((l) => l.trim().startsWith("rho "));
      assert.ok(examples.length >= 1, `rho help ${c} carries at least one real example:\n${text}`);
      assert.ok(sectionLines(text, "Examples:").every((l) => l.includes("# ")), `rho help ${c}'s examples say what they do`);
      assert.match(text, /^Exit status: /m, `rho help ${c} states its exit status`);
      assert.ok(
        text.includes("See 'rho --help' for the command list."),
        `rho help ${c} points back at the command list`,
      );
    }
  });

  it("(s2) the exit lines name the usage refusals the commands really take", () => {
    // The exit line is the scripting contract: every exit-2 class the
    // command answers with is named there, so a CI can read the page
    // instead of probing the binary. Pinned per page at the exact class:
    // an input or search that resolves to nothing is a 2 everywhere the
    // command takes a path argument, and the pages that never take one do
    // not carry the words.
    const expectations = {
      run: /an input or project that does not resolve/,
      test: /a search or a filter matching nothing, an input that does not resolve/,
      bench: /an input or project that does not resolve among them/,
      fmt: /an input that does not exist, a search finding no \*\.rho files/,
      lint: /an input that does not exist, a search finding no \*\.rho files/,
      build: /an input or project that does not resolve/,
      check: /an input that does not resolve/,
      doc: /an input that does not exist/,
      watch: /the target not resolving at start/,
      abi: /a module file that does not resolve/,
      api: /a module file that does not resolve/,
      dts: /no rho\.toml anywhere above it/,
    };
    for (const [command, pattern] of Object.entries(expectations)) {
      const text = manual.get(command);
      const exitLine = text.split("\n").find((l) => l.startsWith("Exit status: "));
      assert.ok(exitLine !== undefined, `rho help ${command} carries an exit line`);
      assert.match(exitLine, pattern, `the exit line of 'rho help ${command}' names the class`);
    }
    // The scaffolding commands take no input path: their 2s are the target
    // directory's shapes, never a missing input.
    for (const command of ["init", "new"]) {
      assert.doesNotMatch(
        manual.get(command),
        /does not resolve|does not exist/,
        `'rho help ${command}' takes no input path and names no missing-input class`,
      );
    }
  });

  it("(s3) every page fits one screen", () => {
    for (const c of COMMANDS) {
      const n = manual.get(c).split("\n").length;
      assert.ok(
        n <= PAGE_LINE_CEILING,
        `rho help ${c} is ${n} lines — over the ${PAGE_LINE_CEILING}-line screen budget`,
      );
    }
  });

  it("(s4) the lint page owns no lint list: no code, no count — it points at the surfaces that do", () => {
    const text = manual.get("lint");
    assert.doesNotMatch(
      text,
      /W0\d{3}\b/,
      "the lint page names a specific lint code — the registry is 'rho lint --list''s to enumerate",
    );
    assert.doesNotMatch(text, /\b\d+ lints?\b/, "the lint page hardcodes a lint count");
    assert.match(text, /rho lint --list/, "the lint page points at the registry list");
    assert.match(text, /rho --explain/, "the lint page points at the code explainer");
    // The page still says what the command is for, and what a finding is.
    assert.match(text, /warning/, text);
  });

  it("(s4) the reserved feature tiers on the build page derive from the compiler's own table", async () => {
    const compiler = await import("@play-rho/compiler");
    const reserved = compiler.WASM_FEATURES.filter((f) => compiler.wasmFeatureTier(f) === "reserved");
    const text = manual.get("build");
    for (const tier of reserved) {
      assert.ok(text.includes(tier), `the reserved tier '${tier}' is named on 'rho help build' — the page derives it from the compiler's table`);
    }
    assert.match(text, /"simd" is the default/, text);
  });

  it("(s5) the command list and the manuals agree: same commands, same order, same summaries", () => {
    const rows = listRows(listText);
    assert.deepEqual(
      [...rows.keys()],
      COMMANDS,
      "the command list names exactly the manual commands, in help order",
    );
    for (const c of COMMANDS) {
      assert.equal(rows.get(c), summaryOf(c, manual.get(c)), `the list's summary for '${c}' must equal 'rho help ${c}'s own summary`);
    }
    // The dispatcher verbs that are not commands sit in their own section.
    assert.match(listText, /rho --explain <CODE>/, listText);
    assert.match(listText, /rho --version/, listText);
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

  it("(b) every accepted flag is named in that command's own page", () => {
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

  it("(e) every flag named in any page is accepted by some command or dispatches", () => {
    const globalAccepted = new Set([...DISPATCH_FLAGS]);
    for (const set of accepted.values()) for (const flag of set) globalAccepted.add(flag);
    for (const c of COMMANDS) {
      for (const flag of flagsIn(manual.get(c))) {
        assert.ok(globalAccepted.has(flag), `'rho help ${c}' names '${flag}' but no command accepts it`);
      }
    }
    for (const flag of flagsIn(listText)) {
      assert.ok(globalAccepted.has(flag), `the command list names '${flag}' but no command accepts it`);
    }
  });

  it("an unknown flag names the accepted flags and the command's own manual", async () => {
    const r = await rho(probeDir, ["run", "--frobnicate"]);
    // The usage-refusal law: an unknown flag exits 2, distinct from a
    // compile failure's 1.
    assert.equal(r.code, 2);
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

  it("a page carries only that command's material", async () => {
    const runPage = await run(["help", "run"]);
    assert.match(runPage.stdout, /stdin streams to the program as readLine/);
    assert.match(runPage.stdout, /--extern/);
    assert.doesNotMatch(runPage.stdout, /Format \*\.rho files in place/);
    assert.doesNotMatch(runPage.stdout, /the publishable library set/);
    assert.match(runPage.stdout, /See 'rho --help' for the command list\./);

    const build = await run(["help", "build"]);
    assert.match(build.stdout, /--diagnostics json/);
    assert.match(build.stdout, /the publishable library set/);
    assert.doesNotMatch(build.stdout, /Run \*\.test\.rho files/);
  });

  it("a typo'd flag names the closest real flag; a distant one guesses nothing", async () => {
    const near = await run(["build", "ok.rho", "--max-page", "4"]);
    assert.equal(near.code, 2);
    assert.match(near.stderr, /error: unknown flag '--max-page' for 'rho build' — did you mean '--max-pages'\?/);

    // A short flag suggests only its own case-variant, and only when the
    // case-variant exists on this command.
    const q = await run(["test", "-Q"]);
    assert.equal(q.code, 2);
    assert.match(q.stderr, /error: unknown flag '-Q' for 'rho test' — did you mean '-q'\?/);
    const qBuild = await run(["build", "ok.rho", "-Q"]);
    assert.equal(qBuild.code, 2);
    assert.doesNotMatch(qBuild.stderr, /did you mean/, "build has no -q: '-Q' must not guess '-o'");

    const far = await run(["build", "ok.rho", "--zzzqqq"]);
    assert.equal(far.code, 2);
    assert.doesNotMatch(far.stderr, /did you mean/, "nothing sits close: no suggestion");
    // The suggestion is additive: the hint and the manual pointer stay.
    assert.match(near.stderr, /accepted flags: /);
    assert.match(near.stderr, /run 'rho help build' for this command's manual/);
  });

  it("a typo'd command name names the closest command, at the dispatcher and in rho help", async () => {
    const dispatcher = await run(["buld"]);
    assert.equal(dispatcher.code, 2);
    assert.match(dispatcher.stderr, /error: unknown command 'buld' — did you mean 'build'\?/);
    // The known-commands list stays the no-suggestion cure.
    const stranger = await run(["frobnicate"]);
    assert.equal(stranger.code, 2);
    assert.doesNotMatch(stranger.stderr, /did you mean/);

    const viaHelp = await run(["help", "tst"]);
    assert.equal(viaHelp.code, 2);
    assert.match(viaHelp.stderr, /error: unknown command 'tst' — did you mean 'test'\?/);
  });

  it("'rho help <command>' takes one topic: an extra argument is refused, a later --help is not", async () => {
    const extra = await run(["help", "build", "extra"]);
    assert.equal(extra.code, 2);
    assert.equal(
      extra.stderr,
      "error: unexpected argument 'extra' for 'rho help' — it takes one command name; 'rho help' with none prints the command list\n",
    );

    // A trailing --help is a help request, not a stray argument.
    const aliased = await run(["help", "build", "--help"]);
    assert.equal(aliased.code, 0);
    assert.equal(aliased.stdout, (await run(["help", "build"])).stdout);
  });
});
