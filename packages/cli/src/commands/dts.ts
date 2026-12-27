/**
 * The `rho dts` arm — the declarations pass the bundler plugins run at build
 * start, spelled for CI: every `.rho` under the project root compiles
 * (through the shared `.rho-cache/`) and its declarations land beside it, so
 * a fresh checkout type-checks before any build runs.
 */

import { existsSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { rhoSourcesUnderRoot } from "../cache.js";
import { writeStandaloneDeclarations } from "../embed.js";
import type { StandaloneDeclarationsOptions } from "../embed.js";
import { findManifest, loadManifest } from "../manifest.js";
import { USAGE_EXIT, displayPath, parseArgs, withManifestErrors } from "./shared.js";
import type { CommandContext } from "./context.js";

export async function runDts({ args }: CommandContext): Promise<void> {
  const { values } = parseArgs(
    "dts",
    args.slice(1),
    ["--project"],
    "accepted flags: --project <dir|rho.toml>",
    ["--project"],
    false,
    true,
  );
  const projectValue = values.get("--project");
  let manifest: ReturnType<typeof loadManifest>;
  let root: string;
  if (projectValue !== undefined) {
    const target = resolve(process.cwd(), projectValue);
    let targetStat;
    try {
      targetStat = statSync(target);
    } catch {
      console.error(`error: --project '${projectValue}' names nothing on disk`);
      process.exit(USAGE_EXIT);
    }
    const manifestPath = targetStat.isDirectory()
      ? findManifest(target)
      : basename(target) === "rho.toml"
        ? target
        : null;
    if (manifestPath === null) {
      console.error(
        `error: --project '${projectValue}' names no rho.toml — a directory with a rho.toml at or above it, or the rho.toml itself`,
      );
      process.exit(USAGE_EXIT);
    }
    manifest = withManifestErrors(() => loadManifest(manifestPath));
    root = manifest.dir;
  } else {
    // The default is the enclosing project, the way the help page spells it
    // and every sibling command behaves: a manifest-less working directory
    // refuses — a silent walk of whatever tree the shell sits in is never
    // the declarations pass a user meant.
    const found = findManifest(process.cwd());
    if (found === null) {
      console.error(
        `error: no rho.toml found in this directory or above — 'rho dts' walks a rho project's tree; 'rho init' scaffolds one`,
      );
      process.exit(USAGE_EXIT);
    }
    manifest = withManifestErrors(() => loadManifest(found));
    root = manifest.dir;
  }
  const files = rhoSourcesUnderRoot(root);
  let written = 0;
  let skipped = 0;
  const opts: StandaloneDeclarationsOptions = {
    host: "cli",
    mode: "release",
    config: manifest.filePath,
    generator: "@play-rho/cli",
  };
  // The pass runs parallel over the worker pool when the tree is big
  // enough to amortize the worker startup (the bundler plugins run this at
  // build start, so a fresh checkout's first build pays it). Every worker
  // compiles through the SAME `.rho-cache/` — entries land by rename, so
  // concurrent compiles share it safely — and the parent prints the
  // per-file lines in file order, whatever the workers' scheduling, so the
  // parallel pass's output is byte-identical to the serial pass's.
  // `RHO_DTS_SERIAL=1` pins the serial pass (CI, debugging).
  const parallel =
    process.env.RHO_DTS_SERIAL !== "1" && files.length >= 8;
  if (parallel) {
    const workers = Math.max(2, Math.min(availableParallelism(), Math.ceil(files.length / 8)));
    // The worker entry sits beside cli.js one directory up — this module
    // lives under commands/, the workers under dist/ itself.
    const workerUrl = new URL("../dts-worker.js", import.meta.url);
    const shares: string[][] = Array.from({ length: workers }, () => []);
    files.forEach((file, i) => shares[i % workers]!.push(file));
    const outcomes = await Promise.all(
      shares.map(
        (share) =>
          new Promise<{ file: string; written: boolean; fresh: boolean }[]>((resolveWorker, rejectWorker) => {
            const worker = new Worker(workerUrl, {
              workerData: { files: share, opts },
              stdout: true,
              stderr: true,
            });
            worker.once("message", (message: { ok: boolean; outcomes: { file: string; written: boolean; fresh: boolean }[] }) => {
              if (message.ok) resolveWorker(message.outcomes);
              else rejectWorker(new Error("the declaration worker failed"));
            });
            worker.once("error", rejectWorker);
          }),
      ),
    );
    const byFile = new Map<string, { written: boolean; fresh: boolean }>();
    for (const share of outcomes) {
      for (const outcome of share) byFile.set(outcome.file, outcome);
    }
    for (const file of files) {
      const outcome = byFile.get(file);
      if (outcome !== undefined && outcome.written) {
        written++;
        if (outcome.fresh) console.log(`wrote ${displayPath(`${file}.d.ts`)}`);
      } else {
        skipped++;
      }
    }
  } else {
    for (const file of files) {
      const before = existsSync(`${file}.d.ts`);
      await writeStandaloneDeclarations(file, opts);
      if (existsSync(`${file}.d.ts`) || before) {
        written++;
        if (!before) console.log(`wrote ${displayPath(`${file}.d.ts`)}`);
      } else {
        skipped++;
      }
    }
  }
  const pluralW = written === 1 ? "" : "s";
  console.log(`${written} declaration${pluralW} under ${displayPath(root)}`);
  if (skipped > 0) {
    const pluralS = skipped === 1 ? "" : "s";
    console.log(
      `note: ${skipped} file${pluralS} compile only inside their project's imports — no declarations beside them`,
    );
  }
  process.exit(0);
}
