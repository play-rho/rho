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
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compile, parse, formatResult, instantiateRho } from "../packages/compiler/dist/src/index.js";

const FUZZ = fileURLToPath(new URL("./fuzz.mjs", import.meta.url));
const SEEDS_DIR = fileURLToPath(new URL("./fuzz-seeds/", import.meta.url));

function fuzz(...args) {
  const proc = spawnSync(process.execPath, [FUZZ, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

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
