/**
 * capsmooth differential: the observable face of the whole corpus, one
 * compiler build per invocation — compile every program (the wasmparity
 * corpus: examples, manifest projects, std drivers, the tests/ groups)
 * plus the perfscan match rungs whose optimization face the cap move
 * changes, run each module twice in-process on `rho run`'s own engine leg
 * (wasmparity's nodeLeg, verbatim), and record per program: exit status,
 * stdout sha256 + bytes, stderr sha256, the end class (returned / trap /
 * error), and the live-object count. Two runs per face make each program
 * its own determinism control; a program whose two runs disagree is
 * self-nondeterministic and excluded from the cross-face comparison (its
 * line says so, never a silent drop).
 *
 *   node lab/capsmooth-diff.mjs <out.json> [--compare <baseline.json>]
 *
 * Run once on the before face and once on the after face; the two JSONs
 * diff per label (status, stdout hash, stderr hash, live, ended). With
 * --compare, the record embeds the cross-face tally against the baseline
 * take (per-field drift counts over the programs both faces ran
 * deterministically) so the after record states the differential
 * verdict itself. The record names the machine and the window's load —
 * the identity claim is load-independent, the compile walls are not.
 * Every heavy launch goes under tools/memwatch.py run.
 */

import { writeFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import { collectCorpus, nodeLeg } from "../tools/wasmparity.mjs";
import { compile } from "../packages/compiler/dist/src/index.js";
import { performance } from "node:perf_hooks";

const args = process.argv.slice(2);
const outPath = args[0];
const compareIdx = args.indexOf("--compare");
const comparePath = compareIdx !== -1 ? args[compareIdx + 1] : undefined;
if (outPath === undefined) {
  console.error("usage: node lab/capsmooth-diff.mjs <out.json> [--compare <baseline.json>]");
  process.exit(1);
}

function loopMatchSource(arms) {
  let src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(7);
  let mut t = 0;
  let x = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    t += match x {
`;
  for (let k = 0; k < arms; k++) {
    src += `      ${k} => ${k % 100 === 0 ? "a.get(i)" : "t"},\n`;
  }
  src += `      _ => 0,
    };
    i += 1;
  }
  t
}
`;
  return src;
}

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

function compileInline(label, source) {
  const t0 = performance.now();
  const result = compile(source);
  const wallMs = Math.round((performance.now() - t0) * 10) / 10;
  return {
    label,
    compile() {
      return {
        ok: result.ok === true,
        wasm: result.wasm,
        diagnostics: result.diagnostics ?? [],
        wallMs,
        bailCensus: result.bailCensus ?? null,
      };
    },
  };
}

const programs = [...collectCorpus()];
for (const arms of [10000, 20000]) {
  programs.push(compileInline(`capsmooth/match-${arms}`, loopMatchSource(arms)));
}

const records = [];
let clockImporting = 0;
for (const entry of programs) {
  const rec = { label: entry.label };
  try {
    const c = entry.compile();
    rec.ok = c.ok;
    rec.compileWallMs = c.wallMs ?? null;
    rec.bailCensus = c.bailCensus ?? null;
    if (!c.ok) {
      rec.ended = "compile-error";
      records.push(rec);
      continue;
    }
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(c.wasm));
    rec.clock = imports.some((i) => i.module === "rho" && i.name === "rho_clock");
    if (rec.clock) clockImporting++;
    const runs = [];
    for (let rep = 0; rep < 2; rep++) {
      const r = await nodeLeg(c.wasm);
      runs.push({
        ended: r.ended,
        status: r.status,
        stdoutSha: sha(r.stdout),
        stdoutBytes: r.stdout.length,
        stderrSha: sha(r.stderr),
        live: r.live ?? null,
        error: r.error ?? null,
      });
    }
    rec.runs = runs;
    rec.deterministic =
      runs[0].ended === runs[1].ended &&
      runs[0].status === runs[1].status &&
      runs[0].stdoutSha === runs[1].stdoutSha &&
      runs[0].stderrSha === runs[1].stderrSha &&
      runs[0].live === runs[1].live;
  } catch (err) {
    rec.ended = "probe-error";
    rec.error = String(err?.message ?? err).slice(0, 300);
  }
  records.push(rec);
}

// The record header: the machine and the window's load, named so the
// identity verdict rides its own weather. The comparison (when asked)
// tallies the fields every differential exists to hold: per program, the
// two faces must agree on the compile result, the run's end class, exit
// status, stdout and stderr hashes, and the live-object count — over the
// programs BOTH faces ran deterministically (a program either face found
// self-nondeterministic is named, never silently dropped).
const out = {
  record: "capsmooth differential: the observable face of the whole corpus, two in-process runs per program",
  date: new Date().toISOString(),
  machine: {
    node: process.version,
    cpu: os.cpus()[0]?.model ?? "unknown",
    os: `${os.type()} ${os.arch()} ${os.release()}`,
    loadavg1m: Math.round(os.loadavg()[0] * 100) / 100,
    loadLabel:
      "the identity claim is load-independent (byte hashes and exit statuses); the compileWallMs columns carry this window's weather",
  },
  method:
    "the wasmparity corpus plus the perfscan match rungs (10000/20000 arms), compiled once per program through the public compile(), each module run twice in-process on wasmparity's nodeLeg; per program: exit status, stdout/stderr sha256 + bytes, end class, live-object count, bail census",
  clockImporting,
  total: records.length,
  records,
};

if (comparePath !== undefined) {
  const base = JSON.parse(readFileSync(comparePath, "utf8"));
  const byLabel = new Map(base.records.map((r) => [r.label, r]));
  const fields = ["ended", "status", "stdoutSha", "stderrSha", "live"];
  const drift = {};
  const driftedLabels = [];
  const nondeterministic = [];
  let compared = 0;
  let matched = 0;
  for (const r of records) {
    const b = byLabel.get(r.label);
    if (b === undefined || !b.deterministic || !r.deterministic) {
      if (b !== undefined && (!b.deterministic || !r.deterministic)) {
        nondeterministic.push({ label: r.label, baseline: b.deterministic === true, face: r.deterministic === true });
      }
      continue;
    }
    compared++;
    const diffs = [];
    if ((b.ok === true) !== (r.ok === true)) diffs.push("ok");
    for (const f of fields) {
      if (b.runs[0][f] !== r.runs[0][f]) diffs.push(f);
    }
    if (diffs.length === 0) matched++;
    else {
      driftedLabels.push(r.label);
      for (const d of diffs) drift[d] = (drift[d] ?? 0) + 1;
    }
  }
  out.compare = {
    baseline: comparePath,
    baselineDate: base.date,
    baselineTotal: base.total,
    compared,
    matched,
    driftFields: drift,
    driftedLabels,
    onlyHere: records.filter((r) => !byLabel.has(r.label)).map((r) => r.label),
    nondeterministic,
    verdict:
      drift === undefined || Object.keys(drift).length === 0
        ? `${matched}/${compared} compared programs identical (ended, status, stdout sha, stderr sha, live) — zero drift`
        : `${Object.keys(drift).length} drift faces over ${compared} compared programs: ${JSON.stringify(drift)}`,
  };
}

writeFileSync(outPath, JSON.stringify(out, null, 1));
console.log(`capsmooth differential: ${records.length} programs (${clockImporting} clock-importing) -> ${outPath}`);
if (out.compare !== undefined) console.log(`capsmooth differential compare: ${out.compare.verdict}`);
