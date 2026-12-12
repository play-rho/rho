/**
 * `assets/run-worker.js`: runs one compiled module per message, off the page's
 * thread. The page that owns this worker may terminate it at any time, which
 * is how a program that never returns gets stopped without freezing the page.
 * `input`, when present, is the program's stdin: the page's textarea bytes,
 * served to the module as one chunk followed by end of input.
 */

import { executeProgram } from "@play-rho/playground/core";

interface RunRequest {
  id: number;
  wasm: Uint8Array;
  input?: Uint8Array;
  /** The program text the wasm was compiled from: a trap's record offset
   * resolves against it so the reported failure names its line:col. */
  source?: string;
}

// Typed by hand: this file is bundled for a worker, while the project's
// library set describes a window.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<RunRequest>) => void) | null;
  postMessage(message: unknown): void;
};

scope.onmessage = (event) => {
  const { id, wasm, input, source } = event.data;
  void executeProgram(wasm, input, source).then((result) => scope.postMessage({ id, result }));
};
