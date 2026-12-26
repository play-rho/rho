/**
 * The pipeline-identity gate: the compiled corpus's wasm hashes compared
 * across two builds of the compiler, live — the before/after proof a
 * pass-pipeline change owes, as a command.
 *
 * `node tools/byteidentity.test.mjs` holds the corpus to the committed
 * fixture (tools/byteidentity-fixture.json); this script is the other half
 * of the law: it materializes TWO commits' compilers (git worktrees under a
 * temp dir, each built with the repo's own tsc), compiles the SAME corpus
 * through each (tools/byteidentity.mjs's corpus, resolved against each
 * worktree's own sources and std), and diffs the hash tables. The default
 * pair is the extraction boundary the pass manager rode: the last
 * hand-unrolled `compileChecked` (3eeb76d6e, the fixture's recording
 * commit) against the first registry-driven build (41d8d2815, the
 * extraction commit) — two commits whose trees differ inside
 * packages/compiler/src only, so every hash that moves is the pipeline's
 * and nothing else's.
 *
 * The shared-path law: the two builds run SEQUENTIALLY at the SAME worktree
 * path. A compile bakes the compile's own path into some built strings (the
 * Result-main Err site's ` at <path>:<line>:<col>` suffix — the display
 * identity the lowerer spells), so side-by-side worktrees would move those
 * entries by their directory names alone. One path, one ref at a time, and
 * the baked identity is identical across the runs; every move left is the
 * pipeline's, never the layout's.
 *
 * Usage:
 *   node tools/pipeline-identity.mjs                       # the boundary pair
 *   node tools/pipeline-identity.mjs --before <ref> --after <ref>
 *   node tools/pipeline-identity.mjs --keep                # keep the worktree
 *
 * Exit 0 = every entry compiled under both builds to identical bytes (the
 * key sets must match too — a corpus that differs between the refs is not a
 * comparison); exit 1 names every moved entry. The hashes are the evidence;
 * this script stores nothing.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const TSC = join(ROOT, "node_modules", "typescript", "bin", "tsc");

/** The extraction boundary: the last hand-unrolled build, the first pipeline build. */
const DEFAULT_BEFORE = "3eeb76d6e";
const DEFAULT_AFTER = "41d8d2815";

function git(args, cwd = ROOT) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

/**
 * Materialize one ref at `dir` (the same dir for every ref — the shared-path
 * law above) and build its compiler with the repo's own tsc; the compiler
 * package carries no dependencies, so the root node_modules symlink is the
 * whole install the build needs and nothing here touches the network.
 */
function materialize(ref, dir) {
  const resolved = git(["rev-parse", "--short", ref]);
  git(["worktree", "add", "--detach", dir, resolved]);
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"), "dir");
  execFileSync(process.execPath, [TSC, "-b", join(dir, "packages", "compiler")], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (!existsSync(join(dir, "tools", "byteidentity.mjs"))) {
    throw new Error(`${resolved} does not carry tools/byteidentity.mjs — the corpus gate predates this ref`);
  }
  return resolved;
}

/** The corpus's hash table for the build currently materialized at `dir`. */
async function hashesOf(dir, run) {
  // The ?run spelling keeps the two loads distinct modules: the same path
  // must yield a FRESH module graph per ref, never the first ref's cache.
  const entry = pathToFileURL(join(dir, "tools", "byteidentity.mjs")).href;
  const module = await import(`${entry}#run${run}`);
  return module.computeHashes();
}

function compare(before, after, hashesBefore, hashesAfter) {
  const keysBefore = Object.keys(hashesBefore);
  const keysAfter = Object.keys(hashesAfter);
  const missing = keysBefore.filter((k) => !(k in hashesAfter));
  const added = keysAfter.filter((k) => !(k in hashesBefore));
  if (missing.length > 0 || added.length > 0) {
    console.error(`pipeline-identity: the corpora differ — ${missing.length} entries only in ${before}, ${added.length} only in ${after}`);
    for (const k of [...missing, ...added]) console.error(`  ${k}`);
    return false;
  }
  const moved = keysBefore.filter((k) => hashesBefore[k] !== hashesAfter[k]);
  if (moved.length === 0) {
    console.log(
      `pipeline-identity: ${keysBefore.length} entries compiled under ${before} and ${after} — every hash identical`,
    );
    return true;
  }
  console.error(`pipeline-identity: ${moved.length} of ${keysBefore.length} entries moved between ${before} and ${after}:`);
  for (const k of moved) {
    console.error(`  ${k}\n    ${before} ${hashesBefore[k]}\n    ${after}  ${hashesAfter[k]}`);
  }
  return false;
}

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const keep = argv.includes("--keep");
const beforeRef = flag("--before") ?? DEFAULT_BEFORE;
const afterRef = flag("--after") ?? DEFAULT_AFTER;

const work = mkdtempSync(join(tmpdir(), "pipeline-identity-"));
const buildDir = join(work, "build"); // one path, both refs (the shared-path law)
let ok = false;
try {
  const before = materialize(beforeRef, buildDir);
  const hashesBefore = await hashesOf(buildDir, 1);
  git(["worktree", "remove", "--force", buildDir]);
  const after = materialize(afterRef, buildDir);
  const hashesAfter = await hashesOf(buildDir, 2);
  ok = compare(before, after, hashesBefore, hashesAfter);
} finally {
  if (!keep) {
    try {
      git(["worktree", "remove", "--force", buildDir]);
    } catch {
      // Already removed (or never added): the temp sweep below still cleans.
    }
    git(["worktree", "prune"]);
    rmSync(work, { recursive: true, force: true });
  } else {
    console.log(`pipeline-identity: worktree kept at ${buildDir}`);
  }
}
process.exit(ok ? 0 : 1);
