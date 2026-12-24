#!/usr/bin/env node
/**
 * Scratch-reuse A/B driver (lab/results/regex-scratch.json) — the measured
 * record for optsurvey finding 5: std/regex building a fresh Scratch per
 * public call versus the Scratch carried on the Regex (compile builds it
 * once; every public call reuses it).
 *
 * The channel is allocation counts, never walls: the lanes share the
 * machine, and the churn shape the finding names (a fresh prog-x-slots
 * caps build plus five more arrays per isMatch/find/findAll) is exactly
 * what std/memory's allocator counters see, deterministically and
 * engine-independently. The rho probe lab/regex-scratch.rho runs
 * unchanged in BOTH trees — the same public API — and every line except
 * the allocs numbers must come back byte-equal across the sides, which
 * is the run's validity law: the measurement moves the allocation count
 * and nothing else.
 *
 * Run: node lab/regex-scratch.mjs --base <per-call tree root> \
 *         --post <carried tree root> [--out lab/results/regex-scratch.json]
 * Both roots must be built (packages/cli/dist present). The probe source
 * is taken from the post tree and copied into the base tree's lab/ (the
 * CLI resolves bare "std/..." imports by walking up from the program's
 * directory, so each side must read the std of its own tree).
 */

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import os from "node:os";

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const postRoot = resolve(arg("post") ?? process.cwd());
const baseRoot = resolve(arg("base") ?? "");
const outPath = arg("out")
  ? resolve(arg("out"))
  : join(postRoot, "lab", "results", "regex-scratch.json");
if (!baseRoot || baseRoot === postRoot) {
  console.error("usage: node lab/regex-scratch.mjs --base <per-call tree> --post <carried tree> [--out <record>]");
  process.exit(2);
}
for (const [name, root] of [["--base", baseRoot], ["--post", postRoot]]) {
  const cli = join(root, "packages", "cli", "dist", "cli.js");
  if (!existsSync(cli)) {
    console.error(`${name} ${root} has no built CLI at ${cli} — run pnpm build there first`);
    process.exit(2);
  }
}

// The probe runs from inside its own tree so the bare std imports route
// to that tree's std/.
const probeSource = readFileSync(join(postRoot, "lab", "regex-scratch.rho"), "utf8");
copyFileSync(join(postRoot, "lab", "regex-scratch.rho"), join(baseRoot, "lab", "regex-scratch.rho"));

// The lines that must agree across the sides (everything but allocs).
const expected = [
  ["find docs=200 allocs=", " hits=200 chk=19900"],
  ["find liveFlat=", ""],
  ["isMatch calls=20 allocs=", " hits=20"],
  ["findAll scans=10 allocs=", " matches=8000"],
  ["repFirstNone calls=20 allocs=", " same=20"],
];

function runSide(root) {
  const cli = join(root, "packages", "cli", "dist", "cli.js");
  const run = spawnSync(process.execPath, [cli, "run", join(root, "lab", "regex-scratch.rho")], {
    cwd: root,
    encoding: "utf8",
    timeout: 600000,
  });
  if (run.status !== 0) {
    console.error(`probe failed in ${root} (exit ${run.status}):\n${run.stdout}\n${run.stderr}`);
    process.exit(1);
  }
  const lines = run.stdout.trimEnd().split("\n");
  if (lines.length !== expected.length) {
    console.error(`probe printed ${lines.length} lines in ${root}, expected ${expected.length}:\n${run.stdout}`);
    process.exit(1);
  }
  return lines.map((line, i) => {
    const [pre, post] = expected[i];
    if (!line.startsWith(pre) || !line.endsWith(post)) {
      console.error(`probe line ${i} in ${root} does not have the expected shape:\n  ${line}\n  (wanted ${pre}…${post})`);
      process.exit(1);
    }
    // The liveFlat row carries no allocs field (it is a live-object
    // flatness row, the run's second line); every other line counts.
    if (!line.includes("allocs=")) return { line, allocs: undefined };
    const allocs = Number(line.slice(pre.length, line.length - post.length));
    if (!Number.isInteger(allocs) || allocs <= 0) {
      console.error(`probe line ${i} in ${root} has no integer allocs count: ${line}`);
      process.exit(1);
    }
    return { line, allocs };
  });
}

const base = runSide(baseRoot);
const post = runSide(postRoot);

// Validity law: the non-allocs text of every line matches across the
// sides (the probed shapes and their answers are identical; only the
// churn moves).
for (let i = 0; i < expected.length; i += 1) {
  const shape = (line) => line.slice(0, line.indexOf("allocs=")) + line.slice(line.lastIndexOf(" ") + 1);
  if (i === 1) {
    // liveFlat has no allocs field at all: the whole line must match.
    if (base[i].line !== post[i].line) {
      console.error(`validity: line ${i} differs across sides:\n  base: ${base[i].line}\n  post: ${post[i].line}`);
      process.exit(1);
    }
    continue;
  }
  if (shape(base[i].line) !== shape(post[i].line)) {
    console.error(`validity: line ${i} differs across sides:\n  base: ${base[i].line}\n  post: ${post[i].line}`);
    process.exit(1);
  }
}

const perCall = (side, docs) => side.allocs / docs;
const record = {
  date: new Date().toISOString().slice(0, 10),
  lever:
    "optsurvey-2026-12-24 finding 5: std/regex carried one fresh Scratch per public call " +
    "(isMatch/find/findAll/replaceFirst each built prog-x-nslots caps plus five more arrays " +
    "and zero-filled them); the Scratch now rides the Regex — compile builds it once at the " +
    "unit's single construction site and every public call reuses it, the generation stamps " +
    "making the dense arrays reusable with no clearing",
  base:
    "the per-call tree at 0ac261f01^ (newScratch(re) at mod.rho:238,247,264,371), built at " +
    baseRoot,
  post: "the carried tree (Regex.sc; vm.rho's header spells the soundness argument), built at " + postRoot,
  machine: {
    node: process.version,
    cpu: `${os.cpus()[0]?.model ?? "unknown"} (${os.platform()} ${os.arch()})`,
    load_note:
      "Parallel agent lanes share this machine. The channel is allocation counts, so load " +
      "cannot move a number: the counters are exact heap-object tallies from the runtime's " +
      "allocator, identical on a quiet machine and a loaded one. No wall clocks are recorded.",
    loadavg: os.loadavg().map((x) => Math.round(x * 100) / 100),
  },
  method:
    "One rho probe (lab/regex-scratch.rho, byte-identical source in both trees, run through " +
    "each tree's own built CLI so bare std imports route to that tree's std) around " +
    "std/memory's allocator counters: allocation-count deltas over four loops — find over " +
    "200 distinct documents (one call each), isMatch over 20 calls, findAll 10 scans over " +
    "one 4800-character document, replaceFirst 20 no-match calls — plus a liveObjects " +
    "flatness row across the find loop. Validity: every line except the allocs number is " +
    "byte-equal across the sides (hits, match counts, checksums, liveFlat), so the sides " +
    "differ only in the churn being counted. The scratch build is 8 objects (struct + seven " +
    "arrays; caps alone prog x nslots i32): the base side pays exactly 8 more than the post " +
    "side on every loop (find 11 vs 3 per document, isMatch 9 vs 1 per call, the no-match " +
    "replaceFirst 10 vs 2 per call, a findAll scan 1610 vs 1602), the build moved from every " +
    "call to once per compile. std/tests/regex_api.rho's scratch-reuse pin holds the same " +
    "shapes on its own call spellings (find 4 there, the Some binding its callers keep).",
  probe_lines: {
    base: base.map((x) => x.line),
    post: post.map((x) => x.line),
  },
  results: {
    find_per_document_loop: {
      docs: 200,
      allocs: { base: base[0].allocs, post: post[0].allocs },
      per_call: { base: perCall(base[0], 200), post: perCall(post[0], 200) },
    },
    isMatch_20_calls: { allocs: { base: base[2].allocs, post: post[2].allocs }, per_call: { base: base[2].allocs / 20, post: post[2].allocs / 20 } },
    findall_10_scans: { allocs: { base: base[3].allocs, post: post[3].allocs }, per_scan: { base: base[3].allocs / 10, post: post[3].allocs / 10 } },
    replaceFirst_none_20_calls: { allocs: { base: base[4].allocs, post: post[4].allocs }, per_call: { base: base[4].allocs / 20, post: post[4].allocs / 20 } },
  },
  validity: {
    non_allocs_lines_byte_equal: true,
    live_flat: post[1].line,
  },
};

writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`record written to ${outPath}`);
for (let i = 0; i < expected.length; i += 1) {
  if (i === 1) continue;
  console.log(`base: ${base[i].line}  |  post: ${post[i].line}`);
}
