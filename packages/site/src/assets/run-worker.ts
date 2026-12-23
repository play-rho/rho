/**
 * `assets/run-worker.js`: runs one compiled module per message, off the page's
 * thread. The page that owns this worker may terminate it at any time, which
 * is how a program that never returns gets stopped without freezing the page.
 * `input`, when present, is the program's stdin: the page's textarea bytes,
 * served to the module as one chunk followed by end of input. `call`, when
 * present, names an exported `pub fn` to invoke instead of `main`, with its
 * scalar arguments — the exports panel's Run buttons come through here, so
 * an export that never returns is stopped exactly like a program is.
 *
 * Both paths run through the playground core's `executeProgram`/
 * `callRhoExport`, which bind the built-in host groups for exactly the
 * modules that declare them: the host clock (`rho_clock` — the pair
 * std/clock wraps, performance.now() and Date.now() here), the host
 * canvas (`rho_canvas` — the surface std/canvas wraps, a real
 * OffscreenCanvas in this worker, where a drawing program renders without
 * ever touching the page), the host audio graph (`rho_webaudio` — the
 * graph std/webaudio wraps, the deterministic offline engine here, the
 * engine the recorded pins speak for) and the program environment
 * (`rho_env` — the group std/env wraps, answered with the page's own
 * program: the bare program name, no environment) and the process surface
 * (`rho_process` — the group std/process wraps: exit ends the run's
 * result, the cancellation poll answers false on a page host, the
 * interrupt registration refuses by name), so a clock-, canvas-, audio-,
 * env- or process-reading program runs on the site the way it runs under
 * `rho run`. When the page seeds `fsFiles`, the file-reading programs run
 * against the same in-memory preview1 root the playground's fs shim spells
 * — the seeded names a card's documented run opens, the bytes the card
 * shows.
 */

import { callRhoExport, executeProgram } from "@play-rho/playground/core";

interface RunRequest {
  id: number;
  wasm: Uint8Array;
  input?: Uint8Array;
  /** The program text the wasm was compiled from: a trap's record offset
   * resolves against it so the reported failure names its line:col. */
  source?: string;
  /** The in-memory file root the run binds, when the page seeds one. */
  fsFiles?: Record<string, string>;
  /** The build's source map JSON (`build.sourcemap`): a release run's trap
   * translates the engine's wasm frames through it. */
  sourceMap?: string;

  /** The threads run's shared memory (the pool's — the run binds it as
   * rho.memory, so main and every pool worker share one linear memory). */
  memory?: WebAssembly.Memory;

  /** When present, call this export instead of running `main`. */
  call?: { name: string; params: string[]; result?: string; args: unknown[] };
}

// Typed by hand: this file is bundled for a worker, while the project's
// library set describes a window.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<RunRequest>) => void) | null;
  postMessage(message: unknown): void;
};

scope.onmessage = (event) => {
  const { id, wasm, input, source, fsFiles, sourceMap, memory, call } = event.data;
  const work =
    call === undefined
      ? executeProgram(wasm, input, source, fsFiles, sourceMap, memory)
      : callRhoExport(wasm, call, call.args, source, sourceMap);
  void work.then((result) => scope.postMessage({ id, result }));
};
