/**
 * The `rho fmt` arm: one file in place, or every `*.rho` under the given
 * roots (the working directory by default) — written canonical, checked
 * (`--check`), previewed (`--diff`), each mode with its channels, its
 * summary line and its exit law. `--format json` rides the same walk and
 * writes one document.
 */

import { readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { unifiedDiff } from "../diff.js";
import { renderFmtJson } from "../reporters.js";
import { blockedNote, expandLibraryRoots, discoverRhoFiles, type UnreadableDir } from "./discover.js";
import { printDiagnostics, readSource } from "./project.js";
import { isWasmPath, refuseWasmInput } from "./wasm.js";
import { LOG, USAGE_EXIT, formatResult, loadCompiler, logStep, parseArgs, writeStdout } from "./shared.js";
import type { CommandContext } from "./context.js";

export async function runFmt({ args, cmd }: CommandContext): Promise<void> {
  // This arm compiles (formatResult): the pipeline loads here, once, before any
  // of the arm's work.
  await loadCompiler();
  const { inputs, flags, values } = parseArgs(
    "fmt",
    args.slice(1),
    ["--check", "--diff", "--format"],
    "accepted flags: --check, --diff, --format <human|json>",
    ["--format"],
    true,
  );
  const checkOnly = flags.has("--check");
  const diffOnly = flags.has("--diff");
  // The machine reporter: `--format json` writes the pass's per-file rows
  // as ONE JSON document on stdout — the changed files, the already-clean
  // ones, the unplaced-comment law's untouched files and the failures —
  // and the exit status keeps its law. The diff is stdout's payload too,
  // so `--diff` refuses the reporter; an unknown format name is a usage
  // refusal naming the valid values.
  const fmtFormat = values.get("--format") ?? "human";
  if (fmtFormat !== "human" && fmtFormat !== "json") {
    console.error(`error: unknown format '${fmtFormat}' for 'rho fmt' (accepted: human, json)`);
    process.exit(USAGE_EXIT);
  }
  if (fmtFormat === "json" && diffOnly) {
    console.error(
      "error: --format json and --diff both write stdout — one channel, one document; drop --diff or drop --format",
    );
    process.exit(USAGE_EXIT);
  }
  const fmtMachine = fmtFormat === "json";
  const fmtMode: "write" | "check" = checkOnly || diffOnly ? "check" : "write";
  const fmtWriteDoc = (doc: {
    changed: string[];
    unchanged: string[];
    unplacedComments: string[];
    failed: { file: string; message: string }[];
  }): void => {
    writeStdout(renderFmtJson({ mode: fmtMode, ...doc }));
  };
  // `--diff` alone is the patchable preview: the diff is stdout's payload,
  // stderr stays silent. `--check --diff` is the CI shape: the check keeps
  // its own channels and the diff rides stderr as the diagnostic it is.
  // Either way nothing is written and a would-change file exits nonzero.
  const diffStream = checkOnly ? process.stderr : process.stdout;

  // The files to format: each path given is one file as it stands, or a
  // directory searched for *.rho with the same rules `rho test` searches
  // with; with no paths the working directory is searched.
  let hadDirectory = false;
  const files = new Set<string>();
  // The directories the searches could not read: the nothing-found refusal
  // below names every one of them — a skip is a named line, never a silent
  // one.
  const blocked: UnreadableDir[] = [];
  for (const root of inputs.length > 0 ? inputs : [process.cwd()]) {
    let stats;
    try {
      stats = statSync(root);
    } catch {
      console.error(`error: '${root}' does not exist`);
      process.exit(USAGE_EXIT);
    }
    // Roots are taken through realpath, the way `rho test` takes them, so a
    // path spelled through a symlink displays and dedupes as the path
    // relative to the working directory.
    let base: string;
    try {
      base = realpathSync(root);
    } catch {
      base = resolve(root);
    }
    if (stats.isDirectory()) {
      hadDirectory = true;
      // The std root spells the whole library: the std tree plus every
      // @rho-libs package (the packages law's one surface).
      for (const lib of expandLibraryRoots(base)) {
        const walk = discoverRhoFiles(lib, ".rho");
        for (const file of walk.files) files.add(resolve(file));
        blocked.push(...walk.blocked);
      }
    } else {
      // A compiled module is not a formatting candidate: refused with the
      // pointed cure, never fed to the parser as text.
      if (isWasmPath(root)) refuseWasmInput(cmd, root);
      files.add(resolve(base));
    }
  }
  const ordered = [...files].sort();
  if (ordered.length === 0) {
    console.error(
      (inputs.length > 0
        ? `error: no '*.rho' files found under ${inputs.join(", ")}`
        : "error: no '*.rho' files found under the current directory") + blockedNote(blocked),
    );
    process.exit(USAGE_EXIT);
  }

  // One explicitly named file keeps the single-file behavior: quiet, its
  // messages as they have always been. Anything else — several files, a
  // directory, or the default search — is a batch: one line per touched
  // file and a closing summary.
  if (inputs.length === 1 && !hadDirectory) {
    const input = inputs[0]!;
    const source = readSource(input);
    const result = formatResult(source);
    if (result.diagnostics.length > 0) {
      printDiagnostics(source, result.diagnostics, input);
      process.exit(1);
    }
    if (result.unplacedComments > 0) {
      // A comment is never dropped: a file the formatter cannot handle completely is left alone.
      if (!fmtMachine) {
        console.error(
          `${input}: left unchanged, ${result.unplacedComments} comment(s) sit where the formatter would have to move them`,
        );
      } else {
        fmtWriteDoc({ changed: [], unchanged: [], unplacedComments: [input], failed: [] });
      }
      // Such a file is not a verified-formatted file, so --check and --diff
      // fail on it exactly alike — and in place the run fails too, or a
      // chained `rho fmt && rho test` would never learn the formatting did
      // not happen. The summary line names the count and the file.
      if (checkOnly || diffOnly) process.exit(1);
      if (!fmtMachine) console.log(`could not format 1 file: ${input}`);
      process.exit(1);
    }
    if (checkOnly || diffOnly) {
      if (result.changed) {
        // The diff: stdout when --diff runs alone (a patchable preview),
        // stderr beside --check so the check verdict keeps its channels.
        diffStream.write(unifiedDiff(source, result.text, input));
        if (checkOnly && !fmtMachine) console.error(`${input}: not formatted`);
        if (fmtMachine) fmtWriteDoc({ changed: [input], unchanged: [], unplacedComments: [], failed: [] });
        process.exit(1);
      }
      if (fmtMachine) fmtWriteDoc({ changed: [], unchanged: [input], unplacedComments: [], failed: [] });
      process.exit(0);
    }
    if (result.changed) {
      writeFileSync(input, result.text, "utf8");
      if (fmtMachine) fmtWriteDoc({ changed: [input], unchanged: [], unplacedComments: [], failed: [] });
      else console.log(`formatted ${input}`);
    } else if (fmtMachine) {
      fmtWriteDoc({ changed: [], unchanged: [input], unplacedComments: [], failed: [] });
    }
    process.exit(0);
  }

  // The batch: one bad file is one failed file, never a dead run — every
  // other file is still formatted or checked, and the summary counts it.
  // The machine reporter's rows ride the same walk, in the same order.
  let formatted = 0; // rewritten in place
  let already = 0; // already formatted, nothing written
  let unformatted = 0; // --check: formatting it would change it
  let checked = 0; // --check: verified formatted
  let warnings = 0; // left alone: a comment the formatter cannot place
  let firstUnplaced: string | undefined; // the first such file, named by the summary
  let failed = 0; // unreadable or unparseable
  const fmtChanged: string[] = [];
  const fmtUnchanged: string[] = [];
  const fmtUnplaced: string[] = [];
  const fmtFailed: { file: string; message: string }[] = [];
  for (const file of ordered) {
    const label = relative(process.cwd(), file);
    let source: string;
    try {
      source = readFileSync(file, "utf8");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to read '${label}': ${msg}`);
      fmtFailed.push({ file: label, message: msg });
      logStep(`fmt ${label}: unreadable`);
      failed += 1;
      continue;
    }
    const result = formatResult(source);
    if (result.diagnostics.length > 0) {
      if (!fmtMachine) printDiagnostics(source, result.diagnostics, label);
      fmtFailed.push({ file: label, message: result.diagnostics[0]?.message ?? "failed to parse" });
      logStep(`fmt ${label}: failed to parse`);
      failed += 1;
      continue;
    }
    if (result.unplacedComments > 0) {
      warnings += 1;
      if (firstUnplaced === undefined) firstUnplaced = label;
      fmtUnplaced.push(label);
      logStep(`fmt ${label}: left, ${result.unplacedComments} unplaced comment(s)`);
      if (!fmtMachine && !LOG.quiet) {
        if (checkOnly || diffOnly) {
          console.log(`unplaced comments: ${label}`);
        } else {
          // A comment is never dropped: the file stays exactly as it is.
          console.error(
            `${label}: left unchanged, ${result.unplacedComments} comment(s) sit where the formatter would have to move them`,
          );
        }
      }
      continue;
    }
    if (checkOnly || diffOnly) {
      // The batch preview: one diff per file that would change, nothing
      // written — the summary lines and the exit status are --check's, and
      // the diff rides the stream --check leaves alone (stderr in the
      // combined `--check --diff` mode, stdout when --diff runs alone).
      if (result.changed) {
        if (diffOnly) diffStream.write(unifiedDiff(source, result.text, label));
        if (checkOnly && !fmtMachine && !LOG.quiet) console.log(`unformatted: ${label}`);
        fmtChanged.push(label);
        unformatted += 1;
        logStep(`fmt ${label}: would change`);
      } else {
        fmtUnchanged.push(label);
        checked += 1;
        logStep(`fmt ${label}: canonical`);
      }
      continue;
    }
    if (result.changed) {
      try {
        writeFileSync(file, result.text, "utf8");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`error: failed to write '${label}': ${msg}`);
        fmtFailed.push({ file: label, message: msg });
        failed += 1;
        continue;
      }
      if (!fmtMachine && !LOG.quiet) console.log(`formatted ${label}`);
      fmtChanged.push(label);
      formatted += 1;
      logStep(`fmt ${label}: formatted`);
    } else {
      fmtUnchanged.push(label);
      already += 1;
      logStep(`fmt ${label}: canonical`);
    }
  }

  if (fmtMachine) {
    // The machine channel: one JSON document, nothing else on stdout.
    fmtWriteDoc({ changed: fmtChanged, unchanged: fmtUnchanged, unplacedComments: fmtUnplaced, failed: fmtFailed });
  } else {
    const parts: string[] = [];
    if (checkOnly || diffOnly) {
      if (checked > 0) parts.push(`${checked} formatted`);
      if (unformatted > 0) parts.push(`${unformatted} unformatted`);
    } else {
      if (formatted > 0) parts.push(`${formatted} formatted`);
      if (already > 0) parts.push(`${already} already formatted`);
    }
    if (warnings > 0) {
      // The check modes keep the warning count; in place the count comes with
      // the first file's name — the run's failure must say where the
      // formatting did not happen.
      parts.push(
        checkOnly || diffOnly
          ? `${warnings} warning${warnings === 1 ? "" : "s"}`
          : `could not format ${warnings} file${warnings === 1 ? "" : "s"}: ${firstUnplaced}`,
      );
    }
    if (failed > 0) parts.push(`${failed} failed`);
    console.log(parts.join(", "));
  }
  // An unplaced-comment file fails every mode: in place its bytes needed
  // reformatting and the run left them alone, so a chained command must
  // see 1 — the same signal --check and --diff have always given.
  process.exit(failed > 0 || unformatted > 0 || warnings > 0 ? 1 : 0);
}
