/**
 * The worker thread `rho dts --parallel` runs its share of the declaration
 * pass on: each worker compiles the `.rho` files it was handed (through the
 * SAME `.rho-cache/` the parent and every other worker read and write —
 * entries land through a temp file renamed into place, so concurrent
 * compiles of one project cannot tear an entry) and reports one outcome per
 * file: `{ file, fresh }`, where `fresh` is true when a `.d.ts` existed only
 * after this pass wrote it. The parent prints the lines in file order, so
 * the pass's output is byte-identical to the serial pass's, whatever the
 * workers' scheduling.
 *
 * Importing embed.js is safe here (the same law run-worker.ts states for
 * cli.js): it is a library module, and a worker is never the entry script.
 */

import { existsSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";

import { writeStandaloneDeclarations, type StandaloneDeclarationsOptions } from "./embed.js";

/** The parent's task payload, posted as workerData. */
interface DtsWorkerTask {
  /** The absolute `.rho` file paths this worker owns. */
  files: string[];
  /** The writeStandaloneDeclarations options, one shape for every file. */
  opts: StandaloneDeclarationsOptions;
}

interface DtsWorkerOutcome {
  file: string;
  /** True when a `.d.ts` exists after the pass (written now, or already there). */
  written: boolean;
  /** True when a `.d.ts` existed only after this pass wrote it (the parent's print). */
  fresh: boolean;
}

const port = parentPort;
const task = workerData as DtsWorkerTask;

const outcomes: DtsWorkerOutcome[] = [];
for (const file of task.files) {
  const before = existsSync(`${file}.d.ts`);
  await writeStandaloneDeclarations(file, task.opts);
  const written = existsSync(`${file}.d.ts`);
  outcomes.push({ file, written, fresh: written && !before });
}
port?.postMessage({ ok: true, outcomes });
