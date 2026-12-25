#!/usr/bin/env node
/**
 * The freeze gate: the criterion spec/versions.md states for calling a
 * release, computed. docs/release-gates.md carries it as the `freeze` gate
 * row; this script is its command.
 *
 * The criterion's three legs:
 *
 * 1. The changelog calm — CHANGELOG.md's unreleased section (`## [Unreleased]`,
 *    or `## [<version>] - Unreleased` once the content is settled under its
 *    one version name) carries no `### Breaking` entry, and has carried none
 *    for FREEZE_DAYS consecutive days. Read from the section's own git
 *    history: the newest commit whose Unreleased carried a breaking entry
 *    ends the previous window, and the days count from the commit that
 *    removed it. A breaking entry sitting in Unreleased today (committed or
 *    not) is red on sight. A shallow checkout cannot compute this leg and is
 *    red for that reason, never green.
 * 2. The syntax index — `node --test tools/syntax-index.test.mjs`, the
 *    executable form of the reference (tests/syntax/), compiles, runs and
 *    stays formatter-clean.
 * 3. The gate run — `node tools/release-gate.mjs` green. This script cannot
 *    run the runner from inside a gate, so this leg is the run itself: the
 *    freeze gate rides in it, and the run's exit status is the leg's verdict.
 *
 * Exit status: 0 only when legs 1 and 2 are green (leg 3 is the caller's).
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CHANGELOG = join(ROOT, "CHANGELOG.md");
const FREEZE_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The Unreleased section's text of a changelog document, or null.
 *
 * The unreleased section is the release heading whose date slot says
 * Unreleased: `## [Unreleased]`, or — once the release's content is
 * settled under its one version name — `## [0.1.0] - Unreleased`.
 */
function unreleasedOf(text) {
  let start = -1;
  let headerLength = 0;
  for (const match of text.matchAll(/^## \[(.+?)\](?: - (.+))?$/gm)) {
    if (match[1] === "Unreleased" || match[2] === "Unreleased") {
      start = match.index;
      headerLength = match[0].length;
      break;
    }
  }
  if (start === -1) return null;
  const rest = text.slice(start + headerLength);
  const next = rest.search(/^## /m);
  return next === -1 ? rest : rest.slice(0, next);
}

/** The `### Breaking` heading lines inside an Unreleased section. */
function breakingLines(section) {
  if (section === null) return [];
  return section.split("\n").filter((line) => /^### Breaking\b/.test(line));
}

function fail(message) {
  console.log(`freeze-check: RED — ${message}`);
  process.exit(1);
}

/** ---------- leg 1: the changelog calm ---------- */

const calm = { reds: [], lines: [] };

const shallow = spawnSync("git", ["rev-parse", "--is-shallow-repository"], {
  cwd: ROOT, encoding: "utf8",
});
if (shallow.status !== 0) {
  fail("git is unavailable or this is not a repository (leg 1 needs the changelog's history)");
}
if (shallow.stdout.trim() === "true") {
  fail("this checkout is shallow (fetch the full history — leg 1 reads CHANGELOG.md's past)");
}

const head = breakingLines(unreleasedOf(readFileSync(CHANGELOG, "utf8")));
if (head.length > 0) {
  fail(`a breaking entry sits in the unreleased section today:\n    ${head.join("\n    ")}`);
}
calm.lines.push("leg 1: the unreleased section carries no `### Breaking` entry");

// The newest commit whose Unreleased section carried a breaking entry. The
// walk is newest-first; the calm starts at the commit right after it.
const log = spawnSync("git", ["log", "--format=%H%x09%ad", "--date=short", "--", "CHANGELOG.md"], {
  cwd: ROOT, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
});
if (log.status !== 0) {
  fail(`git log failed: ${log.stderr.trim()}`);
}
const commits = log.stdout.split("\n").filter((l) => l.trim() !== "").map((line) => {
  const [sha, date] = line.split("\t");
  return { sha, date };
});
if (commits.length === 0) {
  fail("CHANGELOG.md has no committed history to read the calm from");
}

// The working tree is clean of markers; if even the newest commit carried
// one, the removal is uncommitted and the clock has not started.
const newestBlob = spawnSync("git", ["show", `${commits[0].sha}:CHANGELOG.md`], {
  cwd: ROOT, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
});
if (newestBlob.status !== 0) {
  fail(`git show ${commits[0].sha} failed: ${newestBlob.stderr.trim()}`);
}
if (breakingLines(unreleasedOf(newestBlob.stdout)).length > 0) {
  fail("the newest commit still carries the breaking entry in [Unreleased] — " +
    "the removal sits uncommitted; commit it to start the fourteen days");
}

let calmStart;
let found = false;
for (let i = 1; i < commits.length; i++) {
  const blob = spawnSync("git", ["show", `${commits[i].sha}:CHANGELOG.md`], {
    cwd: ROOT, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
  });
  if (blob.status !== 0) {
    fail(`git show ${commits[i].sha} failed: ${blob.stderr.trim()}`);
  }
  if (breakingLines(unreleasedOf(blob.stdout)).length > 0) {
    // commits[i] is the newest commit with a marker; commits[i - 1] is the
    // first commit of the calm window.
    calmStart = new Date(`${commits[i - 1].date}T00:00:00Z`);
    found = true;
    break;
  }
}

if (!found) {
  calm.lines.push(`leg 1: no breaking entry in [Unreleased] across the section's whole recorded history (${commits.length} commits) — the calm holds`);
} else {
  const days = Math.floor((Date.now() - calmStart.getTime()) / DAY_MS);
  if (days < FREEZE_DAYS) {
    fail(`the calm began ${calmStart.toISOString().slice(0, 10)} — ${days} consecutive day(s), ${FREEZE_DAYS - days} more needed`);
  }
  calm.lines.push(`leg 1: the last breaking entry left [Unreleased] before ${calmStart.toISOString().slice(0, 10)} — ${days} consecutive calm day(s) (need ${FREEZE_DAYS})`);
}

for (const line of calm.lines) console.log(`freeze-check: ${line}`);

/** ---------- leg 2: the syntax index ---------- */

console.log("freeze-check: leg 2 — running the syntax index (node --test tools/syntax-index.test.mjs)");
const index = spawnSync(process.execPath, ["--test", join(ROOT, "tools", "syntax-index.test.mjs")], {
  cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024,
});
if (index.status !== 0) {
  const tail = `${index.stdout ?? ""}${index.stderr ?? ""}`.split("\n").filter((l) => l.trim() !== "").slice(-15).join("\n    ");
  fail(`the syntax index is red (exit ${index.status}):\n    ${tail}\n    (a fresh tree needs \`pnpm build\` first — the index compiles against packages/compiler/dist)`);
}
console.log("freeze-check: leg 2: the syntax index is green");

console.log("freeze-check: leg 3 is the gate run this check rides in — `node tools/release-gate.mjs` must be green for the criterion to hold");
console.log("freeze-check: PASS — the freeze criterion's computable legs are green");
