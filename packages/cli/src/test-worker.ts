/**
 * The worker entry `rho test` runs its files on: one worker per lane, kept
 * alive across that lane's files and replaced when a file's run kills it
 * (the `--timeout` terminate, or a crash). The worker answers one `run`
 * message per file with the file's outcome — the same `runOneTest` verdict
 * a serial run computed, through the same engines, on this worker's own
 * thread, so a hung test blocks only its worker while the parent's timers
 * keep ticking. Importing cli-impl.js is safe here: its command runs only
 * from the thin bin entry (cli.ts), which a worker never is.
 */

import { parentPort } from "node:worker_threads";
import { relative } from "node:path";
import type { EmitOptions, ProjectScope, EncoderTranscript, MidiTranscript, SerialTranscript, WebglTranscript, WebgpuTranscript } from "@play-rho/compiler";
import { runOneTest, type TestOutcome } from "./cli-impl.js";

/** One `run` message's payload: everything one file's run needs. */
interface TestWorkerTask {
  file: string;
  wasmtime: boolean;
  build: EmitOptions;
  scopes?: ProjectScope[];
  unitFeatures?: { declared: readonly string[]; enabled: readonly string[] };
  timeoutSec: number;
  serialTranscripts?: SerialTranscript[];
  webcodecsTranscripts?: EncoderTranscript[];
  webglTranscripts?: WebglTranscript[];
  webgpuTranscripts?: WebgpuTranscript[];
  midiTranscripts?: MidiTranscript[];
}

const port = parentPort;
if (port === null) {
  // Not a worker (someone ran this file as a script): nothing to answer.
  process.exit(1);
}

port.on("message", (msg: { kind?: string; task?: TestWorkerTask }) => {
  if (msg?.kind !== "run" || msg.task === undefined) return;
  const { file, wasmtime, build, scopes, unitFeatures, timeoutSec, serialTranscripts, webcodecsTranscripts, webglTranscripts, webgpuTranscripts, midiTranscripts } = msg.task;
  void runOneTest(file, wasmtime, build, {
    ...(scopes !== undefined ? { scopes } : {}),
    ...(unitFeatures !== undefined ? { unitFeatures } : {}),
    timeoutSec,
    ...(serialTranscripts !== undefined ? { serialTranscripts } : {}),
    ...(webcodecsTranscripts !== undefined ? { webcodecsTranscripts } : {}),
    ...(webglTranscripts !== undefined ? { webglTranscripts } : {}),
    ...(webgpuTranscripts !== undefined ? { webgpuTranscripts } : {}),
    ...(midiTranscripts !== undefined ? { midiTranscripts } : {}),
    hooks: {
      // The display name crosses first, so a run that later has to be
      // killed (the parent's `--timeout` terminate) can still be named by
      // its `// title:` rather than its path alone.
      onStart: (name) => {
        port.postMessage({ kind: "name", name });
      },
      // The test's own output crosses as it is written: whatever a run
      // printed before a kill is the partial output the failure shows.
      onStdout: (text) => {
        port.postMessage({ kind: "stdout", text });
      },
    },
  })
    .then((outcome: TestOutcome) => {
      port.postMessage({ kind: "outcome", outcome });
    })
    .catch((err: unknown) => {
      // An engine bug must fail the file, not lose it — the parent's exit
      // handler would report a worker without a verdict. The name falls
      // back to the path the way an unreadable file's outcome does.
      const outcome: TestOutcome = {
        name: relative(process.cwd(), file),
        passed: false,
        reason: `test engine failed: ${err instanceof Error ? err.message : String(err)}`,
      };
      port.postMessage({ kind: "outcome", outcome });
    });
});
