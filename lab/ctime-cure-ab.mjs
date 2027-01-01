#!/usr/bin/env node
/**
 * The compile-time cure's A/B composer: reads the BEFORE and AFTER
 * phase-profile records (lab/ctime-profile.mjs's schema, same corpus, same
 * harness, same machine class) and writes the cure record — the ratio form
 * (per program per phase, the pipeline's interior per pass, the corpus
 * aggregates) with both runs' load named, the differential faces and the
 * verification faces carried beside the numbers.
 *
 * The comparison class: BOTH sides ride the profile harness's loaded-window
 * form (the profile runs beside the machine's other work; the min across
 * interleaved rounds is the load-robust estimator on each side and the
 * RANKING and the ratio are same-harness, same-day, same-machine-class
 * readings — a same-machine noise floor rides both sides equally; the
 * record names each side's
 * loadavg readings so the reader can judge). No record here judges a
 * quiet-window absolute wall; the quiet re-take is the walls ledger's
 * retake command.
 *
 * COMMAND.
 *
 *   node lab/ctime-cure-ab.mjs --before lab/results/ctime-profile-<date>.json \
 *     --after lab/results/ctime-profile-after-<date>.json \
 *     --out lab/results/ctime-cure-<date>.json \
 *     --what "<the cure's one-line mechanism>" --verification <path>...
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const flags = (name) => {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name) out.push(args[++i]);
  }
  return out;
};
const beforePath = flag("--before");
const afterPath = flag("--after");
const outPath = flag("--out");
const what = flag("--what") ?? "";
const cureCommit = flag("--cure-commit");
const noteFile = flag("--notes");
const verification = flags("--verification");
if (!beforePath || !afterPath || !outPath) {
  console.error("ctime-cure-ab: --before, --after and --out are required");
  process.exit(2);
}

const before = JSON.parse(readFileSync(beforePath, "utf8"));
const after = JSON.parse(readFileSync(afterPath, "utf8"));

const PHASES = ["front", "lower", "pipeline", "emit"];
const ratio = (a, b) => (b > 0 && a > 0 ? Math.round((a / b) * 1000) / 1000 : undefined);

// Per program: phase mins and the whole walls, before -> after.
const programs = [];
for (const pb of before.programs) {
  const pa = after.programs.find((x) => x.name === pb.name);
  if (pa === undefined) continue;
  programs.push({
    name: pb.name,
    class: pb.class,
    wall: { before_ms: pb.wall_min_ms, after_ms: pa.wall_min_ms, ratio: ratio(pa.wall_min_ms, pb.wall_min_ms) },
    phases: Object.fromEntries(
      PHASES.map((p) => [p, { before_ms: pb.phase_min_ms[p], after_ms: pa.phase_min_ms[p], ratio: ratio(pa.phase_min_ms[p], pb.phase_min_ms[p]) }]),
    ),
    passes: Object.fromEntries(
      [...new Set([...Object.keys(pb.passes_min_ms), ...Object.keys(pa.passes_min_ms)])].map((n) => [
        n,
        { before_ms: pb.passes_min_ms[n] ?? 0, after_ms: pa.passes_min_ms[n] ?? 0, ratio: ratio(pa.passes_min_ms[n] ?? 0, pb.passes_min_ms[n] ?? 0) },
      ]),
    ),
    wasm_sha256: { before: pb.wasm_sha256, after: pa.wasm_sha256, identical: pb.wasm_sha256 === pa.wasm_sha256 },
  });
}
programs.sort((a, b) => (a.wall.ratio ?? 9) - (b.wall.ratio ?? 9));

// Corpus aggregates.
const agg = PHASES.map((p) => {
  const b = before.aggregate.phase_totals_ms[p];
  const a = after.aggregate.phase_totals_ms[p];
  return { phase: p, before_ms: b, after_ms: a, ratio: ratio(a, b) };
});
const beforeTotal = before.aggregate.phase_total_ms;
const afterTotal = after.aggregate.phase_total_ms;
const beforeWall = before.programs.reduce((s, p) => s + p.wall_min_ms, 0);
const afterWall = after.programs.reduce((s, p) => s + p.wall_min_ms, 0);

const passRows = [...new Set([...before.aggregate.pass_ranking.map((x) => x.pass), ...after.aggregate.pass_ranking.map((x) => x.pass)])].map((n) => {
  const b = before.aggregate.pass_ranking.find((x) => x.pass === n)?.ms ?? 0;
  const a = after.aggregate.pass_ranking.find((x) => x.pass === n)?.ms ?? 0;
  return { pass: n, before_ms: b, after_ms: a, ratio: ratio(a, b) };
});
passRows.sort((x, y) => y.before_ms - x.before_ms);

const record = {
  date: new Date().toISOString().slice(0, 10),
  what,
  adr: "the compile-time lane's phase profile (lab/results/ctime-profile-<date>.json) ranked the pipeline's per-pass table; this record lands the cure at the top of the actionable ranking",
  runner: `node lab/ctime-cure-ab.mjs --before ${beforePath} --after ${afterPath} --out ${outPath}`,
  method: `the two sides are the same harness (lab/ctime-profile.mjs) over the same 11-program corpus, ${before.method_detail?.rounds ?? "?"} interleaved rounds per side, min-of-rounds per phase per program, one process per side, taken the same day on the same machine class; the ratio is the after side over the before side per phase per program and per corpus aggregate; both sides ride the loaded-window form (the lane runs beside other lanes — each record's gate block carries its start/boundary/final load readings, and the record names them here) — the ratio rides the same noise floor both sides, and a quiet re-take is the walls ledger's retake command`,
  method_detail: {
    estimator: "min across interleaved rounds per phase per program; corpus aggregate = summed mins; ratio = after/before",
    comparison_class: "same-day, same-harness, same-machine-class A/B under the loaded-window form — never a quiet-window absolute; absolute walls are floors only",
    before_record: beforePath,
    after_record: afterPath,
    ...(cureCommit !== undefined ? { cure_commit: cureCommit } : {}),
  },
  machine: {
    before: { platform: before.machine?.platform, cpus: before.machine?.cpus, node: before.machine?.node, loadavg_start: before.machine?.loadavg_start, loadavg_end: before.machine?.loadavg_end, gate_start: before.gate?.start, gate_final: before.gate?.final },
    after: { platform: after.machine?.platform, cpus: after.machine?.cpus, node: after.machine?.node, loadavg_start: after.machine?.loadavg_start, loadavg_end: after.machine?.loadavg_end, gate_start: after.gate?.start, gate_final: after.gate?.final },
  },
  ab: {
    phases: agg,
    phase_total: { before_ms: beforeTotal, after_ms: afterTotal, ratio: ratio(afterTotal, beforeTotal) },
    whole_walls: {
      summed_min: { before_ms: Math.round(beforeWall), after_ms: Math.round(afterWall), ratio: ratio(afterWall, beforeWall) },
      per_program_worst: programs[0],
    },
    passes: passRows,
    programs,
  },
  verification: verification.length > 0 ? { faces: verification } : undefined,
  ...(noteFile !== undefined ? { notes: JSON.parse(readFileSync(noteFile, "utf8")) } : {}),
};
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(record, null, 1) + "\n");
console.log(`cure record written to ${outPath}`);
console.log(`phase totals: ${JSON.stringify(record.ab.phase_total)}`);
console.log(`whole walls (summed min): ${JSON.stringify(record.ab.whole_walls.summed_min)}`);
console.log(`worst per-program wall ratio: ${programs[0]?.name} ${programs[0]?.wall.ratio}`);
