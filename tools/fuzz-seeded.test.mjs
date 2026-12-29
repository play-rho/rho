/**
 * The fuzz harness's seeded reproducibility, pinned with short runs so the
 * fast suite stays fast: the same seeds drive the same draws, so two runs
 * over the same seed window print the same summary (modulo the elapsed-time
 * figures) and exit 0 — and the gen seed that once exposed the
 * canonicalizer's span-key false positive (`segmentSpans` escaping the
 * AST-comparison filter, fixed 2026-12) stays green. Each family rides the
 * same pin — deterministic draws and verdicts over its window — and every
 * family has a standing leg here: gen, routes (manifest/resolver shapes),
 * fmtgen (the formatter over comment-placed corpora), smap (the sourcemap
 * laws), and the six remaining families' two-seed smokes (multi projects,
 * extern host shims, inflate streams, corpus mutants, surface API shapes,
 * manifest tables). The temp directories the routes family lays its
 * packages under differ per run, but the accept/refuse shape and every
 * counter a summary carries must not.
 *
 * The second half is the replay fence: `fuzz-seeds/` holds the minimized
 * failing sources past fuzzer campaigns recorded (the live dump area
 * `tools/fuzz-fail/` is gitignored scratch — current bugs land there, and
 * each fixed one graduates here). Every seed replays through the same
 * invariants the fuzzer enforces — the compiler never throws, every
 * diagnostic obeys the span law, the formatter contract on anything
 * parseable (the formatted text re-parses, fmt∘fmt is idempotent, no
 * comment is lost, an unplaceable comment leaves the source untouched,
 * and the formatted text re-parses to the same AST up to spans) — and a
 * seed that compiles runs too, deterministic stdout and main() twice with
 * zero live objects at the end. One named case per seed file, so a
 * regression names its seed.
 *
 * The third block is the bounded-children law: every executable generated
 * program runs in a child process under the memory watchdog, and the
 * harness's verdicts around that are pinned here with the watchdog stub —
 * a memory kill quarantines the seed (recorded with seed, mode, generator
 * kind and observed peak, never retried), the last started seed is logged
 * before the generated program is entered (the resume boundary an
 * automatic resumption moves past, never onto), a killed child is spawned
 * exactly once, a window with quarantines keeps running to its own
 * boundary with the breaches named in the summary, a seed only counts
 * executed when its run
 * completed under the child budget, mut's wall timeout stays the expected
 * non-terminating-mutant abandonment (not a quarantine), a child killed by
 * the harness's own cap — the "watchdog hung?" stall the 2026-12-30
 * campaign hit under load — preserves its per-child watchdog log beside the
 * program dump with the red line naming it (the green window preserves
 * nothing), a red window prints the same tally a green one does (the seeds
 * consumed and every family's counts, the fail-cap's early stop included),
 * and a missing watchdog refuses the run outright (exit 125) instead of
 * falling back to an unbounded thread. The real-script leg replays the
 * wide-literal incident seed under the real watchdog where one is landed,
 * and skips with a named reason where it is not.
 */

import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, parse, formatResult, instantiateRho } from "../packages/compiler/dist/src/index.js";

const FUZZ = fileURLToPath(new URL("./fuzz.mjs", import.meta.url));
const SEEDS_DIR = fileURLToPath(new URL("./fuzz-seeds/", import.meta.url));
const QUARANTINE_DIR = fileURLToPath(new URL("./fuzz-quarantine/", import.meta.url));
// The live dump area (gitignored scratch): the stall-path legs read the
// evidence the harness preserves there and clean up after themselves.
const FAIL_DIR = fileURLToPath(new URL("./fuzz-fail/", import.meta.url));
const preservedWatchdogLogs = () =>
  existsSync(FAIL_DIR) ? readdirSync(FAIL_DIR).filter((n) => n.endsWith(".watchdog.log")) : [];

// ---------- the watchdog stub ----------
// The harness runs every executable generated program under the memory
// watchdog (tools/memwatch.py). These tests point RHO_MEMWATCH at a stub
// that speaks the same contract — the command's own exit status normally,
// 137 for a memory kill, 124 for a wall timeout — without the sampling, so
// the harness's classification, its resume-boundary log and its no-retry
// law are pinned hermetically, on tiny budgets, with no real memory
// pressure. The real-script leg at the bottom skips (and says so) where no
// watchdog is landed yet.
const STUB_DIR = mkdtempSync(join(tmpdir(), "fuzz-watchdog-stub-"));
const STUB = join(STUB_DIR, "watchdog-stub.py");
writeFileSync(STUB, `#!/usr/bin/env python3
"""The memwatch run-mode contract without the sampling: the command's own
exit status normally, 137 for a memory kill, 124 for a wall timeout.
FUZZ_STUB_BREACH=memory|timeout simulates the watchdog's verdict instead of
running the command (the KILLED line carries the peak the harness parses
into the quarantine record); FUZZ_STUB_BREACH=hang is the stall synthesis —
a watchdog that writes its event log (the same --log contract the real
runner speaks) and then never comes back, so only the harness's own cap can
end the child; FUZZ_STUB_BREACH=logwrite writes a normal exit event to the
log and runs the command, exercising the green path's read-and-remove;
FUZZ_STUB_BREACH=noverdict swallows the command's stdout so the runner
produces no verdict and the harness fails the seed; FUZZ_STUB_COUNT counts
every spawn so a test can pin that a killed child is never re-spawned."""
import os
import subprocess
import sys

def write_log(argv, line):
    i = argv.index("--log") if "--log" in argv else -1
    if i >= 0:
        with open(argv[i + 1], "a", encoding="utf-8") as f:
            f.write(line + "\\n")

def main():
    argv = sys.argv[1:]
    i = argv.index("--") if "--" in argv else -1
    cmd = argv[i + 1:] if i >= 0 else []
    count = os.environ.get("FUZZ_STUB_COUNT")
    if count:
        with open(count, "a", encoding="utf-8") as f:
            f.write("spawn\\n")
    breach = os.environ.get("FUZZ_STUB_BREACH", "")
    if breach == "hang":
        write_log(argv, "[memwatch stub] start pid=1 processLimit=512.0MiB treeLimit=512.0MiB interval=0.02s")
        import time
        time.sleep(600)
        return 0
    if breach == "logwrite":
        write_log(argv, "[memwatch stub] command exited code=0 elapsed=0.01s peakProcess=42.0MiB peakTree=42.0MiB")
    if breach in ("memory", "timeout"):
        peak = os.environ.get("FUZZ_STUB_PEAK", "612.5")
        limit = os.environ.get("FUZZ_STUB_LIMIT", "512.0")
        code = 137 if breach == "memory" else 124
        reason = "process-footprint" if breach == "memory" else "timeout"
        print(
            f"[memwatch stub] KILLED reason={reason} pid=1 process={peak}MiB "
            f"processLimit={limit}MiB tree={peak}MiB treeLimit={limit}MiB "
            f"elapsed=0.10s peakProcess={peak}MiB peakTree={peak}MiB",
            file=sys.stderr,
        )
        print(f"[memwatch stub] command killed: {breach} -> exit {code}", file=sys.stderr)
        return code
    if breach == "noverdict":
        if not cmd:
            print("fuzz watchdog stub: no command after --", file=sys.stderr)
            return 125
        with open(os.devnull, "w") as devnull:
            return subprocess.call(cmd, stdout=devnull)
    if not cmd:
        print("fuzz watchdog stub: no command after --", file=sys.stderr)
        return 125
    return subprocess.call(cmd)

if __name__ == "__main__":
    sys.exit(main())
`);
after(() => rmSync(STUB_DIR, { recursive: true, force: true }));

function fuzzWithEnv(env, ...args) {
  const proc = spawnSync(process.execPath, [FUZZ, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

function fuzz(...args) {
  return fuzzWithEnv({ RHO_MEMWATCH: STUB }, ...args);
}

const clearQuarantine = () => rmSync(QUARANTINE_DIR, { recursive: true, force: true });
const quarantineRecord = (name) => JSON.parse(readFileSync(join(QUARANTINE_DIR, name), "utf8"));

/**
 * Strip the elapsed-time figures the run legitimately varies in. The
 * summary's trailing ", Ns" rides the whole run's wall time, so the strip
 * must anchor past the summary line's own newline — a plain `$` never
 * matches before it, and two back-to-back runs that straddle a second
 * boundary would compare unequal on the one figure the law says to aside.
 */
const detime = (s) => s.replace(/\(\d+ s\)/g, "(T s)").replace(/, \d+s(?=\n|$)/, ", Ts");

describe("the fuzz harness's seeded reproducibility", () => {
  it("the same seeds twice print the same findings summary and exit 0", () => {
    const a = fuzz("--seeds", "6", "--mode", "gen", "--quiet");
    const b = fuzz("--seeds", "6", "--mode", "gen", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    assert.match(a.stdout, /^FUZZ OK — 6 seeds,/);
    assert.equal(
      detime(a.stdout),
      detime(b.stdout),
      "same seed window, same draws: the summaries must agree byte for byte (times aside)",
    );
  });

  it("the gen seeds that exposed the segmentSpans canon false positive stay green", () => {
    // Seeds 1-2 generate a From impl whose qualified callee carries
    // segmentSpans beside a formatter layout change; before the canon filter
    // dropped plural span keys, seed 2 failed as "formatter changed the AST".
    const run = fuzz("--seeds", "2", "--start", "1", "--mode", "gen");
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /^FUZZ OK — 2 seeds,/m);
    assert.equal(run.stdout.includes("FUZZ FAIL"), false);
  });

  it("the routes family is deterministic in its draws and fires every law", () => {
    const a = fuzz("--seeds", "5", "--mode", "routes", "--quiet");
    const b = fuzz("--seeds", "5", "--mode", "routes", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    assert.match(a.stdout, /routes \d+ accepted \/ \d+ refused \(\d+ keyword pins/);
    assert.equal(detime(a.stdout), detime(b.stdout), "same seeds, same route shapes, same verdicts");
  });

  it("the fmtgen family is deterministic and its whole-line placement pin fires", () => {
    const a = fuzz("--seeds", "5", "--mode", "fmtgen", "--quiet");
    const b = fuzz("--seeds", "5", "--mode", "fmtgen", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    assert.match(a.stdout, /fmtgen 5 cases \+ \d+ parse pins/);
    assert.equal(detime(a.stdout), detime(b.stdout), "same seeds, same comment placements, same verdicts");
  });

  it("the routes seeds that once red the compile leg's mutated-manifest law stay green", () => {
    // The compile leg once demanded success of every loaded manifest: a
    // mutated manifest may lawfully lose its dependency routing (the rename
    // op on `source`, the byte drop on the table) or answer a source root
    // the layout does not honor, and the pipeline's refusal — or the entry
    // read missing — is the lawful-fail-anywhere license holding, not a
    // finding (campaign finds 890515 the refusal shape, 897728 the entry
    // miss). One seed per shape, replayed against the fixed leg.
    for (const start of [890515, 897728]) {
      const run = fuzz("--seeds", "1", "--start", String(start), "--mode", "routes", "--quiet");
      assert.equal(run.status, 0, run.stdout + run.stderr);
    }
  });

  it("the manifest seeds that once red the walk's spelled-source boundary stay green", () => {
    // The walk once demanded the ROOT scope's dir exist for every loaded
    // manifest: the default `src` stands unvalidated by design (the
    // source-roots suite's own law), so a manifest without the key may
    // answer the not-there default, and only a spelled source's root is
    // the load-validated directory the walk must answer (campaign find
    // 916123).
    const run = fuzz("--seeds", "1", "--start", "916123", "--mode", "manifest", "--quiet");
    assert.equal(run.status, 0, run.stdout + run.stderr);
  });

  it("the smap family is deterministic and its laws fire", () => {
    const a = fuzz("--seeds", "5", "--mode", "smap", "--quiet");
    const b = fuzz("--seeds", "5", "--mode", "smap", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    assert.match(a.stdout, /smap \d+ maps \/ \d+ entries \(\d+ file-set equalities/);
    assert.equal(detime(a.stdout), detime(b.stdout), "same seeds, same maps, same verdicts");
  });

  // The remaining families' standing HEAD legs: two deterministic seeds
  // each, the same shape — exit 0, the family's own counters in the
  // summary, and two runs whose summaries agree byte for byte (times
  // aside). Every family here stays a fraction of a second per seed; the
  // counts pinned are the two-seed window's exact draws.
  it("the multi family is deterministic over its project shapes", () => {
    const a = fuzz("--seeds", "2", "--start", "1", "--mode", "multi", "--quiet");
    const b = fuzz("--seeds", "2", "--start", "1", "--mode", "multi", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    assert.match(a.stdout, /^FUZZ OK — 2 seeds, 8 programs executed, 0 cleanly rejected,/);
    assert.match(a.stdout, /formatter: 8 structural, semantic oracle 2 compared/);
    assert.equal(detime(a.stdout), detime(b.stdout), "same seeds, same projects, same verdicts");
  });

  it("the extern family is deterministic over its host shims", () => {
    const a = fuzz("--seeds", "2", "--start", "1", "--mode", "extern", "--quiet");
    const b = fuzz("--seeds", "2", "--start", "1", "--mode", "extern", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    assert.match(a.stdout, /^FUZZ OK — 2 seeds, 4 programs executed, 0 cleanly rejected,/);
    assert.match(a.stdout, /formatter: 2 structural, semantic oracle 2 compared/);
    assert.equal(detime(a.stdout), detime(b.stdout), "same seeds, same externs, same verdicts");
  });

  it("the inflate family is deterministic over its generated streams", () => {
    const a = fuzz("--seeds", "2", "--start", "1", "--mode", "inflate", "--quiet");
    const b = fuzz("--seeds", "2", "--start", "1", "--mode", "inflate", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    // Each seed's driver compiles and runs (2 programs executed) and its
    // own source is emitted canonical, so the formatter oracle skips
    // unchanged twice.
    assert.match(a.stdout, /^FUZZ OK — 2 seeds, 4 programs executed, 0 cleanly rejected,/);
    assert.match(a.stdout, /semantic oracle 0 compared \/ 2 skipped \(unchanged 2/);
    assert.equal(detime(a.stdout), detime(b.stdout), "same seeds, same streams, same verdicts");
  });

  it("the mut family is deterministic over its corpus mutants", () => {
    const a = fuzz("--seeds", "2", "--start", "1", "--mode", "mut", "--quiet");
    const b = fuzz("--seeds", "2", "--start", "1", "--mode", "mut", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    // The pinned window's draws: both seeds' mutants of the corpus
    // sources are cleanly rejected (the usual outcome for a small window
    // — a mutation usually breaks the source), which is the family's
    // honest verdict for these seeds, not a skipped run.
    assert.match(a.stdout, /^FUZZ OK — 2 seeds, 0 programs executed, 2 cleanly rejected,/);
    assert.equal(detime(a.stdout), detime(b.stdout), "same seeds, same mutants, same verdicts");
  });

  it("the surface family is deterministic over its API shapes and oom forms", () => {
    const a = fuzz("--seeds", "2", "--start", "1", "--mode", "surface", "--quiet");
    const b = fuzz("--seeds", "2", "--start", "1", "--mode", "surface", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    assert.match(a.stdout, /^FUZZ OK — 2 seeds, 4 programs executed, 0 cleanly rejected,/);
    assert.match(a.stdout, /surface 2 runs \+ 0 oom shapes/);
    assert.equal(detime(a.stdout), detime(b.stdout), "same seeds, same shapes, same verdicts");
  });

  it("the manifest family is deterministic over its rho.toml shapes", () => {
    const a = fuzz("--seeds", "2", "--start", "1", "--mode", "manifest", "--quiet");
    const b = fuzz("--seeds", "2", "--start", "1", "--mode", "manifest", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    // The pinned window's draws: one manifest accepted (compiled), one
    // refused — the pair the family's accept/refuse laws answer for.
    assert.match(a.stdout, /manifest 1 accepted \/ 1 refused \(1 mutated/);
    assert.equal(detime(a.stdout), detime(b.stdout), "same seeds, same manifests, same verdicts");
  });
});

// ---------- the replay fence ----------
// The oracle legs, word for word the fuzzer's own (checkFormatter,
// spanLaw and the run oracle in fuzz.mjs): a replay must judge a seed
// exactly as the campaign would, or the fence drifts from the fuzzer.

function spanLawViolation(diags, src) {
  for (const d of diags) {
    if (
      !(
        Number.isInteger(d.start) &&
        Number.isInteger(d.end) &&
        d.start >= 0 &&
        d.start <= d.end &&
        d.end <= src.length
      )
    ) {
      return `span law violated: [${d.start}, ${d.end}) len=${src.length} msg=${JSON.stringify(d.message)}`;
    }
    if (typeof d.message !== "string" || d.message.length === 0) return "empty diagnostic message";
  }
  return null;
}

/**
 * The structural formatter contract for anything parseable: the formatted
 * text parses, fmt∘fmt is idempotent, no comment is lost, unplacedComments
 * implies the source came back untouched, and the formatted text re-parses
 * to the same AST up to spans (the same canonicalization the fuzzer
 * compares with: spans dropped, BigInts type-tagged, import runs folded to
 * sorted paths). Returns the reason the contract broke, or null.
 */
function formatterViolation(src) {
  const parsed = parse(src);
  if (parsed.diagnostics.length > 0) return null; // the contract covers parseable sources only
  const res = formatResult(src);
  if (res.unplacedComments > 0) {
    return res.text !== src ? "unplacedComments set but the source was modified (must leave the file alone)" : null;
  }
  const reparsed = parse(res.text);
  const sl = spanLawViolation(reparsed.diagnostics, res.text);
  if (sl) return sl;
  if (reparsed.diagnostics.length > 0) {
    return `formatted output must re-parse: ${reparsed.diagnostics[0].message}`;
  }
  const again = formatResult(res.text);
  if (again.text !== res.text) return "fmt∘fmt not idempotent";
  const count = (s) => (s.match(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g) || []).length;
  if (count(src) !== count(res.text)) {
    return `comment count changed: ${count(src)} -> ${count(res.text)}`;
  }
  const canon = (node) =>
    JSON.stringify(node, (k, v) => {
      if (typeof v === "bigint") return "BIGINT:" + v.toString();
      if (k === "span" || k.endsWith("Span") || k.endsWith("Spans")) return undefined;
      return v;
    });
  const canonModule = (mod) => {
    const items = [];
    let run = [];
    const flushRun = () => {
      if (run.length > 0) {
        items.push({ kind: "ImportDecl", paths: run.map((imp) => imp.path).sort() });
        run = [];
      }
    };
    for (const item of mod.items) {
      if (item.kind === "ImportDecl") run.push(item);
      else {
        flushRun();
        items.push(item);
      }
    }
    flushRun();
    return canon({ ...mod, items });
  };
  const before = canonModule(parsed.module);
  const after = canonModule(reparsed.module);
  if (before !== after) {
    let at = 0;
    while (at < before.length && before[at] === after[at]) at++;
    return `formatter changed the AST at byte ${at}: original ${before.slice(at, at + 80)} vs formatted ${after.slice(at, at + 80)}`;
  }
  return null;
}

describe("the fuzz-seeds replay fence", () => {
  const seedNames = readdirSync(SEEDS_DIR).filter((n) => n.endsWith(".rho")).sort();
  const seedSrc = (name) => readFileSync(SEEDS_DIR + name, "utf8");

  it("the fence holds a real corpus, not a hollow directory", () => {
    assert.ok(seedNames.length >= 10, `the replay fence holds only ${seedNames.length} seeds`);
    // Each mode that ever recorded a failure keeps its graduate here, so a
    // family losing its fence names itself.
    for (const mode of ["gen", "multi", "fmtgen"]) {
      assert.ok(
        seedNames.some((n) => n.startsWith(`${mode}-`)),
        `no ${mode} seeds remain in the replay fence`,
      );
    }
  });

  for (const name of seedNames) {
    it(`replays ${name} through the fuzzer's invariants`, async () => {
      const src = seedSrc(name);
      const problems = [];
      let compiled;
      try {
        compiled = compile(src);
      } catch (e) {
        compiled = undefined;
        problems.push(`compiler threw: ${e.stack || e}`);
      }
      if (compiled !== undefined) {
        const sl = spanLawViolation(compiled.diagnostics, src);
        if (sl) problems.push(sl);
        if (compiled.ok) {
          // The run oracle: two runs answer the same stdout and the same
          // main() value, and the module ends with zero live objects.
          let out1 = "";
          let out2 = "";
          let ret1;
          let ret2;
          try {
            const i1 = await instantiateRho(compiled.wasm.slice(), (t) => {
              out1 += t;
            });
            ret1 = typeof i1.exports.main === "function" ? i1.exports.main() : undefined;
            const live = i1.exports.__rho_live_objects ? i1.exports.__rho_live_objects() : -1;
            if (live > 0) problems.push(`leaked ${live} objects after main()`);
            const i2 = await instantiateRho(compiled.wasm.slice(), (t) => {
              out2 += t;
            });
            ret2 = typeof i2.exports.main === "function" ? i2.exports.main() : undefined;
            if (out1 !== out2) {
              problems.push(`nondeterministic stdout: ${JSON.stringify(out1)} vs ${JSON.stringify(out2)}`);
            }
            if (ret1 !== ret2 || typeof ret1 !== typeof ret2) {
              problems.push(`nondeterministic main(): ${ret1} vs ${ret2}`);
            }
          } catch (e) {
            problems.push(`run threw: ${e.message}`);
          }
        }
      }
      try {
        const fv = formatterViolation(src);
        if (fv) problems.push(fv);
      } catch (e) {
        problems.push(`formatter threw: ${e.stack || e}`);
      }
      assert.deepEqual(problems, [], `seed ${name} broke the replay invariants`);
    });
  }
});

// ---------- the bounded-children law ----------
// The quarantine classifications, the resume boundary and the no-retry law,
// pinned against the watchdog stub: no real memory pressure, tiny windows,
// every verdict the harness itself renders.

describe("the fuzz harness's bounded children", () => {
  it("a memory kill quarantines the seed with its record, peak and replay hint, and never spawns it again", () => {
    clearQuarantine();
    const count = join(STUB_DIR, "count-memory");
    rmSync(count, { force: true });
    // Seed 1's stress draw (generator kind 6) compiles fast and reaches the
    // bounded child; the stub answers the kill the real watchdog would.
    const run = fuzzWithEnv(
      { RHO_MEMWATCH: STUB, FUZZ_STUB_BREACH: "memory", FUZZ_STUB_COUNT: count },
      "--seeds", "1", "--mode", "stress",
    );
    // The quarantine is the containment working, not a compiler failure:
    // the window's exit stays tied to the compiler's verdicts, and the
    // summary names the breach.
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stderr, /seed 1 QUARANTINED \(memory, peak 612\.5 MiB over the 512 MiB budget, mode=stress kind=6\)/);
    assert.match(run.stderr, /never retried/);
    const rec = quarantineRecord("stress-1.json");
    assert.equal(rec.seed, 1);
    assert.equal(rec.mode, "stress");
    assert.equal(rec.kind, 6);
    assert.equal(rec.reason, "memory");
    assert.equal(rec.fired, "process-footprint");
    assert.equal(rec.peakMib, 612.5);
    assert.equal(rec.limitMib, 512);
    assert.match(rec.replay, /--mode stress --start 1 --seeds 1/);
    assert.ok(existsSync(join(QUARANTINE_DIR, "stress-1.rho")), "the quarantined draw's source is dumped beside the record");
    // The no-retry law: the child was spawned exactly once — a memory kill
    // is never retried or re-entered.
    assert.equal(readFileSync(count, "utf8").split("\n").filter((l) => l === "spawn").length, 1);
    // The clean-count law: the killed child's run never completed, so the
    // seed never counts as executed.
    assert.match(run.stdout, /FUZZ OK — 1 seeds, 0 programs executed,/);
    assert.match(run.stdout, /1 quarantined \(memory 1, timeout 0\)/);
    clearQuarantine();
  });

  it("a window with a quarantined seed keeps running to its own boundary — no respawn loop", () => {
    clearQuarantine();
    const count = join(STUB_DIR, "count-window");
    rmSync(count, { force: true });
    const run = fuzzWithEnv(
      { RHO_MEMWATCH: STUB, FUZZ_STUB_BREACH: "memory", FUZZ_STUB_COUNT: count },
      "--seeds", "3", "--mode", "stress",
    );
    // The window completes (all three seeds processed, each child spawned
    // once — no killed seed re-runs), the quarantines are named in the
    // summary, and nothing stopped the window.
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /FUZZ OK — 3 seeds, 0 programs executed,/);
    assert.match(run.stdout, /3 quarantined \(memory 3, timeout 0\)/);
    assert.equal(readFileSync(count, "utf8").split("\n").filter((l) => l === "spawn").length, 3);
    for (const seed of [1, 2, 3]) {
      assert.ok(existsSync(join(QUARANTINE_DIR, `stress-${seed}.json`)), `seed ${seed}'s quarantine record exists`);
    }
    clearQuarantine();
  });

  it("the last started seed is logged before the generated program is entered", () => {
    clearQuarantine();
    const log = join(STUB_DIR, "progress-breach.log");
    rmSync(log, { force: true });
    const run = fuzzWithEnv(
      { RHO_MEMWATCH: STUB, FUZZ_STUB_BREACH: "memory" },
      "--seeds", "1", "--mode", "stress", "--log", log,
    );
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const lines = readFileSync(log, "utf8").split("\n").filter((l) => l.trim() !== "");
    assert.deepEqual(lines, [
      "  ... seed 1 started (mode=stress)",
      "  ... seed 1 QUARANTINED (memory, peak 612.5 MiB over the 512 MiB budget, mode=stress kind=6) — recorded in tools/fuzz-quarantine/stress-1.json; never retried",
    ]);
    clearQuarantine();
    // The green window's boundary too: one line per seed, the last naming
    // the last started seed, stdout carrying the same lines when not quiet.
    const greenLog = join(STUB_DIR, "progress-green.log");
    rmSync(greenLog, { force: true });
    const green = fuzz("--seeds", "3", "--mode", "gen", "--log", greenLog);
    assert.equal(green.status, 0, green.stdout + green.stderr);
    const greenLines = readFileSync(greenLog, "utf8").split("\n").filter((l) => l.trim() !== "");
    assert.deepEqual(greenLines, [
      "  ... seed 1 started (mode=gen)",
      "  ... seed 2 started (mode=gen)",
      "  ... seed 3 started (mode=gen)",
    ]);
    assert.match(green.stdout, /  \.\.\. seed 3 started \(mode=gen\)/);
  });

  it("a wall timeout quarantines a generated seed, but mut's timeout stays an abandoned run", () => {
    clearQuarantine();
    const stress = fuzzWithEnv(
      { RHO_MEMWATCH: STUB, FUZZ_STUB_BREACH: "timeout" },
      "--seeds", "1", "--mode", "stress",
    );
    assert.equal(stress.status, 0, stress.stdout + stress.stderr);
    const rec = quarantineRecord("stress-1.json");
    assert.equal(rec.reason, "timeout");
    assert.match(stress.stderr, /seed 1 QUARANTINED \(timeout,/);
    clearQuarantine();
    // mut's own law is untouched: a wall timeout is the expected
    // non-terminating mutant — abandoned and counted, not a quarantine,
    // and the window still exits 0. The 60-seed window is wide enough that
    // at least one mutant survives compilation and reaches the bounded
    // child (each killed child is spawned exactly once).
    const count = join(STUB_DIR, "count-mut");
    rmSync(count, { force: true });
    const mut = fuzzWithEnv(
      { RHO_MEMWATCH: STUB, FUZZ_STUB_BREACH: "timeout", FUZZ_STUB_COUNT: count },
      "--seeds", "60", "--mode", "mut", "--quiet",
    );
    assert.equal(mut.status, 0, mut.stdout + mut.stderr);
    assert.match(mut.stdout, /FUZZ OK — 60 seeds,/);
    const abandoned = mut.stdout.match(/(\d+) non-terminating runs abandoned/);
    assert.ok(abandoned !== null && Number(abandoned[1]) >= 1, `a killed mutant must count abandoned: ${mut.stdout}`);
    const spawns = readFileSync(count, "utf8").split("\n").filter((l) => l === "spawn").length;
    assert.equal(spawns, Number(abandoned[1]), "every killed mutant's child spawned exactly once");
    assert.equal(existsSync(QUARANTINE_DIR), false, "no quarantine records for mut timeouts");
    clearQuarantine();
  });

  it("the green path reads and removes the per-child watchdog log — nothing is preserved", () => {
    // The logwrite stub speaks the real runner's --log contract, so the
    // close handler actually has a log to read; a green window must leave
    // no preserved copy in the fail dir — preservation is the stall path's
    // alone, and the green cleanup stays as it always was.
    for (const name of preservedWatchdogLogs()) rmSync(join(FAIL_DIR, name), { force: true });
    const run = fuzzWithEnv({ RHO_MEMWATCH: STUB, FUZZ_STUB_BREACH: "logwrite" }, "--seeds", "1", "--mode", "stress");
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.deepEqual(preservedWatchdogLogs(), [], "a green window never preserves a watchdog log");
  });

  it("a child killed at the harness cap preserves its watchdog log beside the program dump, and the red window prints its tally", function () {
    // The stall synthesis: a watchdog that never comes back. The cap is
    // max(2x wall, wall+10) — with --run-seconds 1 it fires at 11s, so this
    // leg costs eleven seconds, the price of pinning that a stall reproduces
    // its own evidence (the 2026-12-30 campaign's stall legs lost theirs:
    // the per-child log rode a temp dir the process wiped, and the red
    // window printed no family tally to compare a cure against).
    for (const name of preservedWatchdogLogs()) rmSync(join(FAIL_DIR, name), { force: true });
    const run = fuzzWithEnv(
      { RHO_MEMWATCH: STUB, FUZZ_STUB_BREACH: "hang" },
      "--seeds", "1", "--mode", "stress", "--run-seconds", "1",
    );
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, /watchdog hung\?/);
    const named = run.stderr.match(/the child's watchdog log is preserved at (.+watchdog\.log)/);
    assert.ok(named !== null, `the red line must name the preserved log: ${run.stderr}`);
    assert.ok(existsSync(named[1]), "the preserved watchdog log exists on disk");
    const text = readFileSync(named[1], "utf8");
    // The log carries the events the watchdog wrote before it stalled —
    // here the stub's start line naming its budgets; an absent or empty log
    // is preserved too, as the named proof no event was ever written.
    assert.match(text, /memwatch stub\] start pid=1 processLimit=512\.0MiB/);
    assert.match(text, /the harness cap \(11s\) SIGKILLed seed 1's bounded child \(mode=stress\)/);
    assert.ok(existsSync(join(FAIL_DIR, "stress-1.rho")), "the program dump sits beside the preserved log");
    // The tally law on the same red window: the seeds consumed and every
    // family's counts ride the FAILED summary — the same lines a green
    // window prints — so a post-cure replay compares like-for-like.
    assert.match(run.stdout, /FUZZ FAILED — 1 failure\(s\); see /);
    assert.match(run.stdout, /FUZZ TALLY — 1 seeds, 0 programs executed, 0 cleanly rejected,/);
    assert.match(run.stdout, /families: manifest 0 accepted \/ 0 refused/);
    assert.match(run.stdout, /, \d+s$/m);
    // The evidence is durable scratch; the leg cleans up after itself.
    rmSync(named[1], { force: true });
    rmSync(join(FAIL_DIR, "stress-1.rho"), { force: true });
  });

  it("the fail-cap's early stop prints the tally too", () => {
    // The noverdict stub makes the runner produce no verdict — an ordinary
    // fail() — and FUZZ_FAIL_CAP=0 stops the window on the first one, so the
    // cap-stop's own exit path is pinned: the tally survives there as well,
    // not only on the summary the loop falls through to.
    const run = fuzzWithEnv(
      { RHO_MEMWATCH: STUB, FUZZ_STUB_BREACH: "noverdict", FUZZ_FAIL_CAP: "0" },
      "--seeds", "1", "--mode", "stress",
    );
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, /FUZZ FAIL \[stress seed=1 seed=1\] bounded run failed: the runner produced no verdict/);
    assert.match(run.stderr, /too many failures; stopping/);
    assert.match(run.stderr, /FUZZ TALLY — 1 seeds, 0 programs executed/);
    assert.match(run.stderr, /families: manifest 0 accepted \/ 0 refused/);
    rmSync(join(FAIL_DIR, "stress-1.rho"), { force: true });
  });

  it("a missing watchdog refuses the run outright instead of falling back to an unbounded thread", () => {
    const missing = join(STUB_DIR, "not-there.py");
    const run = fuzzWithEnv({ RHO_MEMWATCH: missing }, "--seeds", "2", "--mode", "gen");
    assert.equal(run.status, 125, run.stdout + run.stderr);
    assert.match(run.stderr, /the memory watchdog is missing/);
    assert.match(run.stderr, /never in this process unbounded/);
    assert.equal(run.stdout, "", "no seed runs, no boundary lines, no summary");
  });

  it("the real watchdog kills a real child past a tiny ceiling and the harness quarantines it", function (t) {
    // The real memwatch.py is the memory-bounded runner the root scripts
    // wrap; until then the machine's shared copy answers RHO_MEMWATCH. Without
    // either, this leg says so and skips — the stub legs above carry the
    // classification law everywhere else.
    const real = process.env.RHO_MEMWATCH !== undefined && process.env.RHO_MEMWATCH !== ""
      ? process.env.RHO_MEMWATCH
      : fileURLToPath(new URL("./memwatch.py", import.meta.url));
    if (!existsSync(real)) {
      t.skip(`no real memory watchdog at ${real} — land tools/memwatch.py or point RHO_MEMWATCH at it`);
      return;
    }
    clearQuarantine();
    // A 16 MiB child ceiling sits under Node's own startup footprint, so
    // any child that lives past the sampler's first sweep dies under the
    // real watchdog. Seed 4's wide-literal draw guarantees that lifetime
    // (a wide module to instantiate), on the cured compiler and off it
    // alike — a real watchdog kill of a real child, classified and
    // recorded by the harness end to end.
    const run = fuzzWithEnv(
      { RHO_MEMWATCH: real },
      "--seeds", "1", "--start", "4", "--mode", "stress", "--run-mib", "16",
    );
    assert.equal(run.status, 0, run.stdout + run.stderr);
    // The kill may come from this run's watchdog (whose KILLED line names
    // the budget) or from the machine's resident patrol reaching the
    // grandchild first — either way the breach is named, with a peak, and
    // the record holds the classification.
    assert.match(run.stderr, /seed 4 QUARANTINED \(memory, (peak \d+(\.\d+)? MiB over the 16 MiB budget|last observed peak \d+(\.\d+)? MiB, budget 16 MiB), mode=stress kind=10/);
    const rec = quarantineRecord("stress-4.json");
    assert.equal(rec.seed, 4);
    assert.equal(rec.mode, "stress");
    assert.equal(rec.reason, "memory");
    assert.equal(rec.limitMib, 16);
    assert.ok(rec.peakMib !== null && rec.peakMib >= 16, `the observed peak crossed the ceiling: ${rec.peakMib}`);
    assert.match(rec.replay, /--mode stress --start 4 --seeds 1/);
    // The clean-count law: the killed child's run never completed.
    assert.match(run.stdout, /FUZZ OK — 1 seeds, 0 programs executed,/);
    assert.match(run.stdout, /1 quarantined \(memory 1, timeout 0\)/);
    clearQuarantine();
  });

  it("an ordinary window runs green through the real watchdog at the law's default budget", function (t) {
    const real = process.env.RHO_MEMWATCH !== undefined && process.env.RHO_MEMWATCH !== ""
      ? process.env.RHO_MEMWATCH
      : fileURLToPath(new URL("./memwatch.py", import.meta.url));
    if (!existsSync(real)) {
      t.skip(`no real memory watchdog at ${real} — land tools/memwatch.py or point RHO_MEMWATCH at it`);
      return;
    }
    clearQuarantine();
    const run = fuzzWithEnv({ RHO_MEMWATCH: real }, "--seeds", "2", "--start", "1", "--mode", "gen");
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /FUZZ OK — 2 seeds, 4 programs executed,/);
    // The quarantine segment only names breaches; a green window carries
    // zero in the formatter's skip buckets and no records on disk.
    assert.doesNotMatch(run.stdout, /\d+ quarantined \(memory/);
    assert.match(run.stdout, /quarantined 0\)/);
    assert.equal(existsSync(QUARANTINE_DIR), false, "no quarantine records in a green window");
    assert.match(run.stdout, /  \.\.\. seed 1 started \(mode=gen\)/);
    clearQuarantine();
  });
});
