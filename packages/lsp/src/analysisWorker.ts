/**
 * The analysis worker: every parse and type check of the language server
 * runs here, so the server thread never blocks on a project check and a
 * superseded analysis dies at its next checkpoint instead of finishing in
 * the queue's order.
 *
 * The thread does no I/O. Each job arrives with the whole file universe its
 * import walk may touch — the server thread read the files, applied the
 * open buffers' overlay, and validated the mtimes — and the resolver below
 * answers purely from that snapshot. A candidate the snapshot lacks comes
 * back as a `need` answer, and the server thread reads it and re-posts the
 * job; the loop bounds itself because an import closure is finite.
 *
 * Cancellation rides shared memory, not messages: a synchronous job never
 * returns to this thread's event loop, so a `postMessage` cancel would
 * never be seen mid-job. The server writes the job's sequence number into
 * the cancel cell (and, for tests pinning the checkpoint law, the hold
 * cell), and the checkpoints — before the project check, between module
 * loads, before the query analysis — read it through Atomics and abandon
 * the run.
 */

import { parentPort, workerData } from "node:worker_threads";
import { basename, dirname, resolve as resolvePath, sep } from "node:path";
import {
  createParsedModuleCache,
  runAnalysis,
  AnalysisAborted,
  type AnalysisSpec,
  type ServedEntry,
} from "./analysisJob.js";

/** Where one universe file's text stands: a validated disk read (with the
 * mtime the snapshot will record), an open buffer's current text, or a
 * known absence. */
export type UniverseFile =
  | { kind: "disk"; text: string; mtimeMs: number }
  | { kind: "buffer"; text: string }
  | { kind: "absent" };

/** One job's input: the spec plus the file and directory universes. */
export interface AnalysisJobMessage {
  type: "run";
  seq: number;
  spec: AnalysisSpec;
  files: Map<string, UniverseFile>;
  /** Directory → the `.rho` names a directory module's enumeration reads
   * (units only: `mod.rho` excluded as the entry, `*.test.rho` excluded as
   * the loaders' own law spells it), sorted. */
  dirs: Map<string, string[]>;
}

export type WorkerOutbound =
  | { type: "ok"; seq: number; published: unknown; importedGroups: unknown; state: unknown; projectCheckThrew: boolean; served: Array<{ path: string; serve: ServedEntry }> }
  | { type: "failed"; seq: number }
  | { type: "cancelled"; seq: number }
  | { type: "need"; seq: number; files: string[]; dirs: string[] };

/**
 * The shared control cells (Int32Array over the SharedArrayBuffer the
 * server handed in via `workerData`): 0 = the running job's sequence,
 * 1 = the sequence to cancel, 2 = the sequence to hold at its checkpoints,
 * 3 = the hold epoch the release bump wakes.
 */
const CELLS = { active: 0, cancel: 1, hold: 2, holdEpoch: 3 };

const cells: Int32Array = workerData.cells;
const port = parentPort;

/**
 * The worker's parsed-module supply: one per thread, for the thread's whole
 * life — the worker is persistent, so the entries outlive any single job and
 * a keystroke's re-analysis of the same project feeds on the previous one's
 * parses. The loader validates every entry against the served text (and the
 * build's cfg vocabulary), so a unit whose file moved — or an open buffer
 * whose text changed — misses and parses fresh exactly as before; only the
 * unchanged closure rides the cache. Bounded at the session cap, evicting by
 * insertion order; the entries never cross a thread boundary, so the
 * structured clone law above does not apply to them.
 */
const parsedModules = createParsedModuleCache();

if (port !== null) {
  port.on("message", (msg: AnalysisJobMessage | { type: "dispose" }) => {
    if (msg.type !== "run") return;
    runJob(msg);
  });
  port.postMessage({ type: "started" });
}

function runJob(msg: AnalysisJobMessage): void {
  const seq = msg.seq;
  Atomics.store(cells, CELLS.active, seq);
  const served = new Map<string, ServedEntry>();
  const needFiles = new Set<string>();
  const needDirs = new Set<string>();

  const onServe = (path: string, serve: ServedEntry): void => {
    served.set(path, serve);
  };

  /** One universe lookup: text, a known absence, or a miss the retry must fill. */
  const readUniverse = (
    candidate: string,
  ): { miss: true } | { miss: false; absent: true } | { miss: false; absent: false; text: string } => {
    const entry = msg.files.get(candidate);
    if (entry === undefined) {
      needFiles.add(candidate);
      return { miss: true };
    }
    if (entry.kind === "absent") {
      onServe(candidate, { kind: "absent" });
      return { miss: false, absent: true };
    }
    onServe(candidate, entry.kind === "buffer" ? { kind: "buffer" } : { kind: "disk", mtimeMs: entry.mtimeMs });
    return { miss: false, absent: false, text: entry.text };
  };

  // The import resolution law, spelled exactly as the server's disk
  // resolver spells it: candidates resolve relative to the importing file,
  // a `mod.rho` probe answers the whole directory module (entry plus its
  // sorted sibling units), and an answer that cannot be read surfaces as a
  // failed candidate — a diagnostic on the import line, never a silent skip.
  const resolve: Parameters<typeof runAnalysis>[1]["resolve"] = (path, importingFile) => {
    if (importingFile === "<root>") return null;
    const baseDir = dirname(resolvePath(importingFile));
    const candidate = resolvePath(baseDir, path);
    const read = readUniverse(candidate);
    if (read.miss || read.absent) return null;
    const display = candidate.split(sep).join("/");
    if (basename(candidate) !== "mod.rho") {
      return { source: read.text, display };
    }
    const dir = dirname(candidate);
    let siblings = msg.dirs.get(dir);
    if (siblings === undefined) {
      needDirs.add(dir);
      siblings = [];
    }
    const files: Array<{ path: string; source: string }> = [{ path: display, source: read.text }];
    for (const name of siblings) {
      const siblingPath = resolvePath(dir, name);
      const sibling = readUniverse(siblingPath);
      if (!sibling.miss && !sibling.absent) {
        files.push({ path: siblingPath.split(sep).join("/"), source: sibling.text });
      }
    }
    return { entry: display, files };
  };

  const checkpoint = (): void => {
    // A miss the snapshot must fill dooms this round: abandon at the next
    // checkpoint instead of finishing a run whose resolver answered null.
    if (needFiles.size > 0 || needDirs.size > 0) {
      throw new AnalysisAborted();
    }
    if (Atomics.load(cells, CELLS.cancel) === seq) {
      throw new AnalysisAborted();
    }
    if (Atomics.load(cells, CELLS.hold) === seq) {
      // Park until the server releases the hold (or cancels through it),
      // then answer the cancel that may have arrived while parked.
      while (Atomics.load(cells, CELLS.hold) === seq) {
        Atomics.wait(cells, CELLS.holdEpoch, Atomics.load(cells, CELLS.holdEpoch));
      }
      if (Atomics.load(cells, CELLS.cancel) === seq) {
        throw new AnalysisAborted();
      }
    }
  };

  let result;
  try {
    result = runAnalysis(msg.spec, { resolve, onServe, parsedModules, checkpoint });
  } catch (err) {
    if (err instanceof AnalysisAborted) {
      if (needFiles.size > 0 || needDirs.size > 0) {
        port?.postMessage({
          type: "need",
          seq,
          files: [...needFiles],
          dirs: [...needDirs],
        } satisfies WorkerOutbound);
      } else {
        port?.postMessage({ type: "cancelled", seq } satisfies WorkerOutbound);
      }
      return;
    }
    port?.postMessage({ type: "failed", seq } satisfies WorkerOutbound);
    return;
  }
  if (result.status === "failed") {
    port?.postMessage({ type: "failed", seq } satisfies WorkerOutbound);
    return;
  }
  if (needFiles.size > 0 || needDirs.size > 0) {
    // A candidate the snapshot lacked: answer nothing this round — the
    // server reads the misses and re-posts, and no snapshot entry or
    // publish of this attempt survives it.
    port?.postMessage({
      type: "need",
      seq,
      files: [...needFiles],
      dirs: [...needDirs],
    } satisfies WorkerOutbound);
    return;
  }
  port?.postMessage({
    type: "ok",
    seq,
    published: result.published,
    importedGroups: result.importedGroups,
    state: result.state,
    projectCheckThrew: result.projectCheckThrew,
    served: [...served].map(([path, serve]) => ({ path, serve })),
  } satisfies WorkerOutbound);
}
