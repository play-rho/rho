/**
 * `renderer/run-worker.js`: one compiled module per message, off the window's
 * thread — the same shape the website's run worker carries
 * (`packages/site/src/assets/run-worker.ts`), with the two things a desktop
 * host does better:
 *
 *   - stdout and stderr stream LIVE: `instantiateRho`'s write callback fires
 *     per `fd_write`, and each chunk is posted to the renderer as it is
 *     written (fd 1 stdout, fd 2 stderr), so a long-running program fills the
 *     panes while it runs instead of after.
 *   - the run stays stoppable: the renderer terminates this worker at its
 *     time limit (the site's law — a wasm call cannot be interrupted, only
 *     the thread carrying it killed).
 *
 * The compiler bundle is imported, not re-bundled: the same
 * `vendor/compiler.js` file the renderer loads, resolved through the app's
 * `rho-demo://` origin. The instantiate and trap-decode law mirrors
 * `@play-rho/playground/core`'s `executeProgram` (the site's run path): the
 * host clock bound exactly when the module declares `rho_clock`, stdin served
 * as one chunk followed by end of input, a checked trap decoded from the
 * module's fixed record with the failure's `line:col` resolved against the
 * composite source, and the live-object count read off the module after
 * `main` returns (rho frees deterministically, so a clean run leaves 0).
 */

import {
  instantiateRho,
  offsetToLineCol,
  rhoClockGroupFor,
  TRAP_RECORD_ADDR,
  TRAP_KIND_NONE,
  TRAP_KIND_INDEX_OOB,
  TRAP_KIND_OOM,
  TRAP_KIND_DIV_FAULT,
  TRAP_KIND_STACK,
  TRAP_KIND_ASSERT,
  TRAP_KIND_RESULT_ERR,
} from "../vendor/compiler.js";

/** What running one compiled module produced (mirrors the playground core's shape). */
interface ExecutionResult {
  ok: boolean;
  /** What `main()` returned, as text. */
  value?: string;
  /** What the program wrote to stdout, in order, newlines included. */
  printed?: string;
  /** What the program wrote to stderr, in order, newlines included. */
  stderr?: string;
  /** Instantiate plus call time, in milliseconds. */
  runMs?: number;
  /** Heap objects still alive after `main()` returned — 0 for a clean run. */
  liveObjects?: number;
  /** The module defines no `main` function. */
  noMain?: boolean;
  /** A WebAssembly trap or a checked runtime failure, decoded for display. */
  runtimeError?: string;
  /** The renderer stopped the worker because the run outgrew its limit. */
  timedOut?: boolean;
}

interface RunRequest {
  id: number;
  wasm: Uint8Array;
  /** The program's stdin, served as one chunk followed by end of input. */
  input?: Uint8Array;
  /** The composite source the wasm was compiled from; locates a trap's site. */
  source?: string;
}

/** Text form of a value returned by `main()` (the playground core's law). */
function formatValue(value: unknown): string {
  if (typeof value === "bigint") return value.toString();
  if (value === undefined) return "()";
  return String(value);
}

/**
 * Text of a runtime failure, the words `rho run` prints — the playground
 * core's `describeTrap` against the same fixed record: a checked site fills
 * it just before trapping, so the kinds decode from the module's memory.
 */
function describeTrap(
  instance: WebAssembly.Instance,
  fallback: string,
  source?: string,
): string {
  const memory = instance.exports["memory"] as WebAssembly.Memory | undefined;
  if (memory === undefined) return fallback;
  const view = new DataView(memory.buffer);
  const kind = view.getUint32(TRAP_RECORD_ADDR, true);
  if (kind === TRAP_KIND_NONE) return fallback;
  const index = view.getInt32(TRAP_RECORD_ADDR + 4, true);
  const length = view.getUint32(TRAP_RECORD_ADDR + 8, true);
  const offset = view.getUint32(TRAP_RECORD_ADDR + 12, true);
  let what: string;
  switch (kind) {
    case TRAP_KIND_INDEX_OOB:
      what = `index ${index} out of bounds (length ${length})`;
      break;
    case TRAP_KIND_OOM:
      what = `out of memory (${index} bytes)`;
      break;
    case TRAP_KIND_DIV_FAULT:
      what = `integer division fault (divisor ${index})`;
      break;
    case TRAP_KIND_STACK:
      what = `stack budget exceeded (used ${length} of ${index} bytes)`;
      break;
    case TRAP_KIND_ASSERT: {
      const msgPtr = view.getUint32(TRAP_RECORD_ADDR + 16, true);
      const msgLen = view.getUint32(TRAP_RECORD_ADDR + 20, true);
      const message = new TextDecoder().decode(new Uint8Array(memory.buffer, msgPtr, msgLen));
      what = `assertion failed: ${message}`;
      break;
    }
    case TRAP_KIND_RESULT_ERR:
      // A Result main's Err: the module printed the pointed diagnostic line
      // itself (stderr rides the same write path), so the record only names
      // the family here.
      what = "main returned Err";
      break;
    default:
      return fallback;
  }
  if (offset !== 0 && source !== undefined) {
    const at = offsetToLineCol(source, offset);
    return `${what} at ${at.line}:${at.col}`;
  }
  return what;
}

// Typed by hand: this file runs as a worker, while its TS project describes a
// window context.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<RunRequest>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

scope.onmessage = async (event) => {
  const { id, wasm, input, source } = event.data;
  const runStart = performance.now();
  let printed = "";
  let stderr = "";
  let fed = false;
  const read =
    input === undefined
      ? undefined
      : () => {
          if (fed) return null;
          fed = true;
          return input;
        };
  let instance: WebAssembly.Instance | undefined;
  try {
    // The write callback IS the live stream: each chunk goes to the renderer
    // as the module writes it, and lands in the pane while the program runs.
    const inst = await instantiateRho(
      new Uint8Array(wasm),
      (text, fd) => {
        if (fd === 2) stderr += text;
        else printed += text;
        scope.postMessage({ id, chunk: { fd, text } });
      },
      read,
      // The built-in host clock, bound exactly when the module declares it —
      // the same pair and field law `rho run` supplies by default.
      rhoClockGroupFor(wasm),
    );
    instance = inst;
    const main = inst.exports["main"];
    if (typeof main !== "function") {
      scope.postMessage({ id, result: { ok: false, noMain: true } satisfies ExecutionResult });
      return;
    }
    const value = main();
    const live = inst.exports["__rho_live_objects"] as (() => number) | undefined;
    const result: ExecutionResult = {
      ok: true,
      value: formatValue(value),
      ...(printed !== "" ? { printed } : {}),
      ...(stderr !== "" ? { stderr } : {}),
      runMs: performance.now() - runStart,
      ...(typeof live === "function" ? { liveObjects: live() } : {}),
    };
    scope.postMessage({ id, result });
  } catch (error) {
    const fallback = error instanceof Error ? error.message : String(error);
    const what = instance === undefined ? fallback : describeTrap(instance, fallback, source);
    scope.postMessage({
      id,
      result: {
        ok: false,
        runtimeError: what,
        ...(printed !== "" ? { printed } : {}),
        ...(stderr !== "" ? { stderr } : {}),
        runMs: performance.now() - runStart,
      } satisfies ExecutionResult,
    });
  }
};
