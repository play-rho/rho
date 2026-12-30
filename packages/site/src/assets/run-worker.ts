/**
 * `assets/run-worker.js`: runs one compiled module per message, off the page's
 * thread. The page that owns this worker may terminate it at any time, which
 * is how a program that never returns gets stopped without freezing the page —
 * and the page's pool hands this worker back only for messages whose runs
 * ended cleanly, so every message still meets a fresh instance over a fresh
 * heap. `input`, when present, is the program's stdin: the page's textarea
 * bytes, served to the module as one chunk followed by end of input. `call`,
 * when present, names an exported `pub fn` to invoke instead of `main`, with
 * its scalar arguments — the exports panel's Run buttons come through here,
 * so an export that never returns is stopped exactly like a program is.
 *
 * Both paths run through the playground core's `executeProgram`/
 * `callRhoExport`, which bind the built-in host groups for exactly the
 * modules that declare them: the host clock (`rho_clock` — the pair
 * std/clock wraps, performance.now() and Date.now() here), the host
 * canvas (`rho_canvas` — the surface web/canvas wraps, a real
 * OffscreenCanvas in this worker, where a drawing program renders without
 * ever touching the page), the host audio graph (`rho_webaudio` — the
 * graph web/webaudio wraps, the deterministic offline engine here, the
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

import { callRhoExport, executeProgram, executeProgramInteractive } from "@play-rho/playground/core";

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

  /** The JSPI interactive flavor: `readLine()` suspends at the fd_read shim
   * and the worker asks the page for each line ({kind: "line"} posts) until
   * the run ends. The page answers each request with a line reply. */
  interactive?: boolean;
}

/** A page's answer to a line request: the next stdin line, or EOF. */
interface LineReply {
  id: number;
  kind: "line";
  /** The line without its newline; null closes the program's stdin. */
  text: string | null;
}

/** The worker's ask, carrying what the program wrote so far, so the page
 * can show the prompt beside the terminal line it opens. */
interface LineRequest {
  id: number;
  kind: "line";
  printed: string;
}

// Typed by hand: this file is bundled for a worker, while the project's
// library set describes a window.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<RunRequest | LineReply>) => void) | null;
  postMessage(message: unknown): void;
};

/** The open line requests, per run id, in the order the program asked. */
const lineWaiters = new Map<number, ((line: string | null) => void)[]>();

scope.onmessage = (event) => {
  const data = event.data;
  if ((data as LineReply).kind === "line") {
    const reply = data as LineReply;
    const waiter = lineWaiters.get(reply.id)?.shift();
    if (waiter !== undefined) waiter(reply.text);
    return;
  }
  const { id, wasm, input, source, fsFiles, sourceMap, memory, call, interactive } = data as RunRequest;
  if (interactive === true) {
    // The JSPI flavor: the run suspends whenever stdin runs dry, and each
    // suspension asks the page for a line, carrying the program's output
    // so far. One wait at a time per run — the module's single stack parks
    // once — so the request's queue stays a FIFO of at most one.
    const work = executeProgramInteractive(wasm, (printed) => {
      const line = new Promise<string | null>((resolve) => {
        const queue = lineWaiters.get(id) ?? [];
        queue.push(resolve);
        lineWaiters.set(id, queue);
        scope.postMessage({ id, kind: "line", printed } satisfies LineRequest);
      });
      return line;
    }, source, fsFiles, sourceMap, memory);
    void work.then((result) => {
      lineWaiters.delete(id);
      scope.postMessage({ id, result });
    });
    return;
  }
  const work =
    call === undefined
      ? executeProgram(wasm, input, source, fsFiles, sourceMap, memory)
      : callRhoExport(wasm, call, call.args, source, sourceMap);
  void work.then((result) => scope.postMessage({ id, result }));
};
