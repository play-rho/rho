import type { CompilerApi } from "./api.js";
import {
  emptyEnvSnapshot,
  formatTraceLine,
  instantiateRho,
  offsetToLineCol,
  readTraceStack,
  rhoCanvasGroupFor,
  rhoClockGroupFor,
  rhoEnvGroupFor,
  rhoProcessGroupFor,
  rhoWebAudioGroupFor,
  softwareCanvasMaker,
  wasiImports,
  wasiTierForFunction,
  TRAP_RECORD_ADDR,
  TRAP_KIND_NONE,
  TRAP_KIND_INDEX_OOB,
  TRAP_KIND_OOM,
  TRAP_KIND_DIV_FAULT,
  TRAP_KIND_STACK,
  TRAP_KIND_ASSERT,
  TRAP_KIND_OPTION_NONE,
  TRAP_KIND_RESULT_ERR,
  TRAP_KIND_INT_OVERFLOW,
  TRAP_KIND_INVARIANT,
  TRAP_KIND_UNSUPPORTED_SHAPE,
  TRAP_KIND_BUFFER_CHANGED,
  TRAP_KIND_DENSE_INDEX_OOB,
  TRAP_KIND_LIBRARY_BASE,
  TRAP_KIND_NEG_LEN,
  TraceStackFrame,
} from "@play-rho/compiler";
import type { Diagnostic, EmitOptions } from "@play-rho/compiler";
import { parseWasmSourceMap, type WasmStackFrameTable } from "@play-rho/runtime";
import { browserCanvasSurfaceMaker } from "./canvas.js";
import { rhoFetchGroupFor } from "./fetch.js";
import { wasiFileRootImports, type FsSeedFiles } from "./fs.js";
export type { FsSeedFiles };

/**
 * The `SharedArrayBuffer` binding read through `globalThis`: a browser page
 * the COOP/COEP headers do not isolate has no such binding at all, and a
 * bare `instanceof` would raise a ReferenceError there — the shared-buffer
 * checks below sit on paths every run takes (the trap message's decode).
 */
const sharedTag = (globalThis as { SharedArrayBuffer?: typeof SharedArrayBuffer }).SharedArrayBuffer;

/** A diagnostic with a 1-based line and column for display. */
export interface LocatedDiagnostic {
  /** The compiler's severity, the lint table's hint voice included. */
  severity: "error" | "warning" | "hint";
  message: string;
  /** The diagnostic's family code (E0215, W0200, ...), when the compiler assigned one. */
  code?: string;
  line: number;
  col: number;
  endLine: number;
  endCol: number;
  /** Offsets into the source, so an editor can select the range. */
  start: number;
  end: number;
}

/** What running a compiled module produced. */
export interface ExecutionResult {
  /** False when there is no `main`, the program trapped or it had to be stopped. */
  ok: boolean;
  /** What `main()` returned, as text. */
  value?: string;
  /** What the program wrote to stdout, in order, newlines included. */
  printed?: string;
  /** Instantiate plus call time, in milliseconds. */
  runMs?: number;
  /**
   * Heap objects still alive after `main()` returned. rho's reference
   * counting frees objects deterministically, so a finished program leaves 0.
   */
  liveObjects?: number;
  /** The module defines no `main` function. */
  noMain?: boolean;
  /** A WebAssembly trap, such as an integer division by zero. */
  runtimeError?: string;
  /**
   * The call stack's rendered frames, one `at <fn> (<line>:<col>)` entry per
   * frame, innermost first — the same frames `runtimeError`'s text carries
   * on its second line, structured for a panel that wants to render the
   * call stack itself. A debug build's frames read the shadow stack; a
   * release build's (when the compile carried a source map) translate the
   * engine's wasm frames through it. Undefined on every run that left no
   * frames to name.
   */
  stackTrace?: string[];
  /** The program did not finish in time and was stopped. */
  timedOut?: boolean;
}

/** A compile step joined with the result of running what it produced. */
export interface RunResult extends ExecutionResult {
  diagnostics: LocatedDiagnostic[];
  compileMs: number;
  wasmBytes?: number;
  /** The compiled module, for saving to a file. */
  wasm?: Uint8Array;
}

export type CompileOutcome =
  | {
      ok: true;
      wasm: Uint8Array;
      diagnostics: LocatedDiagnostic[];
      compileMs: number;
      /**
       * The build's source map JSON (`build.sourcemap`), when the compile
       * carried one: the release run path translates a trap's engine stack
       * through it, so the error panel names the .rho lines without the
       * debug build's shadow stack. Absent on a build that asked for none.
       */
      sourceMap?: string;
    }
  | { ok: false; diagnostics: LocatedDiagnostic[]; compileMs: number };

/** Give diagnostics 1-based line and column numbers for display. */
export function locateDiagnostics(
  api: CompilerApi,
  source: string,
  diagnostics: readonly Diagnostic[],
): LocatedDiagnostic[] {
  return diagnostics.map((diagnostic) => {
    const start = api.offsetToLineCol(source, diagnostic.start);
    const end = api.offsetToLineCol(source, Math.max(diagnostic.end, diagnostic.start));
    return {
      severity: diagnostic.severity,
      message: diagnostic.message,
      ...(diagnostic.code !== undefined ? { code: diagnostic.code } : {}),
      line: start.line,
      col: start.col,
      endLine: end.line,
      endCol: end.col,
      start: diagnostic.start,
      end: diagnostic.end,
    };
  });
}

/** Text form of a value returned by `main()`. */
export function formatValue(value: unknown): string {
  if (typeof value === "bigint") return value.toString();
  if (value === undefined) return "()";
  return String(value);
}

/**
 * Type-check and compile `source`, without running it. `opts.build`, when
 * given, rides the compile (`build: { debug: "full" }` is the debugger's
 * instrumented build); without it the compile is byte-identical to the
 * plain path — the debug options exist only for the caller that asks.
 */
export function compileProgram(
  api: CompilerApi,
  source: string,
  opts?: { build?: EmitOptions },
): CompileOutcome {
  const compileStart = performance.now();
  const compiled = api.compile(source, {
    ...(opts?.build !== undefined ? { build: opts.build } : {}),
  });
  const compileMs = performance.now() - compileStart;
  const diagnostics = locateDiagnostics(api, source, compiled.diagnostics);
  return compiled.ok && compiled.wasm !== undefined
    ? {
        ok: true,
        wasm: compiled.wasm,
        diagnostics,
        compileMs,
        ...(compiled.sourceMap !== undefined ? { sourceMap: compiled.sourceMap } : {}),
      }
    : { ok: false, diagnostics, compileMs };
}

/**
 * Text form of a runtime failure, the words `rho run` prints, plus the debug
 * build's shadow call stack when the run left frames in flight. A trap from a
 * checked site fills the fixed record in the module's exported memory just
 * before trapping, so the kinds decode from there: out-of-bounds with the
 * failing site's source offset, out of memory with the refused size,
 * division faults with the divisor, stack-budget overflow with the budget
 * and charged bytes, assertions with their message living in the string pool. An engine trap
 * the compiler did not instrument — a stack overflow with the depth check
 * off, say — leaves the kind word zero, and the engine's own message is the
 * honest text then. `source`, when given, resolves record offsets to
 * `line:col` — and the trace frames' offsets the same way, so a debug
 * build's second line reads `at fn (line:col) ← ...`, innermost first.
 */
function describeTrap(
  instance: WebAssembly.Instance,
  fallback: string,
  source?: string,
): { text: string; frames: string[] } {
  const memory = instance.exports["memory"] as WebAssembly.Memory | undefined;
  if (memory === undefined) return { text: fallback, frames: [] };
  const view = new DataView(memory.buffer);
  const kind = view.getUint32(TRAP_RECORD_ADDR, true);
  if (kind === TRAP_KIND_NONE) return { text: fallback, frames: [] };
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
    case TRAP_KIND_INT_OVERFLOW:
      // A debug build's overflow check on a source-level + - * fired; the
      // operands' low 32 bits ride the record's index/length words and the
      // site offset resolves below.
      what = "integer overflow";
      break;
        case TRAP_KIND_STACK:
      what = `stack budget exceeded (used ${length} of ${index} bytes)`;
      break;
    case TRAP_KIND_ASSERT: {
      const msgPtr = view.getUint32(TRAP_RECORD_ADDR + 16, true);
      const msgLen = view.getUint32(TRAP_RECORD_ADDR + 20, true);
      const raw = new Uint8Array(memory.buffer, msgPtr, msgLen);
      const message = new TextDecoder().decode(
        // A shared memory's span (the threads build's) copies before the
        // decode — TextDecoder refuses a shared-buffer view. The binding
        // check rides the module-scope `sharedTag`: a non-isolated page
        // has no `SharedArrayBuffer` binding to name bare.
        sharedTag !== undefined && raw.buffer instanceof sharedTag ? raw.slice() : raw,
      );
      what = `assertion failed: ${message}`;
      break;
    }
    case TRAP_KIND_OPTION_NONE:
      // unwrap() on None: the record's pool words carry the fixed message;
      // there is no payload to interpolate.
      what = "unwrap on None";
      break;
    case TRAP_KIND_NEG_LEN:
      // A negative constructor count (Array.new(count, fill) / Bytes.new
      // (count, fill)): the record's index carries the count as computed.
      what = `negative length (count ${index})`;
      break;
    case TRAP_KIND_RESULT_ERR:
      // A Result main's Err: the module printed the pointed diagnostic line
      // itself (stderr rides the same write path), so the record only names
      // the family here — with the exit site resolved below like a trap's.
      what = "main returned Err";
      break;
    case TRAP_KIND_INVARIANT:
      // The library trap entry's invariant kind: the use's pair in the
      // first two operand words, the third unused (0).
      what = `library invariant failed (${index}, ${length})`;
      break;
    case TRAP_KIND_UNSUPPORTED_SHAPE:
      // The entry's shape kind: the first offending axis and both lengths
      // whole — the record names both shapes.
      what = `unsupported shape (axis ${index}: ${length} vs ${offset})`;
      break;
    case TRAP_KIND_BUFFER_CHANGED:
      // The entry's buffer-changed kind: the lengths the operation
      // validated and the ones it found after the callback.
      what = `buffer changed under a callback (expected ${index}, found ${length})`;
      break;
    case TRAP_KIND_DENSE_INDEX_OOB:
      // The entry's dense-index kind: the offending index, that axis's
      // length, and the axis and the rank packed in one word.
      what = `dense index ${index} out of range (length ${length}, axis ${offset & 0xffff}, rank ${offset >>> 16})`;
      break;
    default:
      return { text: fallback, frames: [] };
  }
  // The debug build's shadow call stack: the frames still in flight when the
  // trap fired, innermost first, rendered like the record's own site above
  // (a single source resolves offsets to `line:col`; a frame whose offset
  // cannot resolve — a compiler-introduced dispatch — renders as a bare
  // `at <fn>`). The joined line rides the text under the trap's own line,
  // and the rendered frames go back structured for a panel that wants to
  // lay the call stack out itself.
  const frames = readTraceStack(instance);
  // One rendered frame per entry, mirroring the joined line's shape: the
  // innermost frame carries the `at` prefix, the rest are bare.
  const renderedFrames = frames.map((frame: TraceStackFrame, i: number) => {
    const name = frame.name || "?";
    if (source === undefined || frame.offset === 0) {
      return i === 0 ? `at ${name}` : name;
    }
    const at = offsetToLineCol(source, frame.offset);
    const body = `${name} (${at.line}:${at.col})`;
    return i === 0 ? `at ${body}` : body;
  });
  const traceLine = formatTraceLine(frames, (frame: TraceStackFrame) => {
    if (source === undefined || frame.offset === 0) return undefined;
    const at = offsetToLineCol(source, frame.offset);
    return `${at.line}:${at.col}`;
  });
  // The LIBRARY kinds (14-17) spend all three operand words, so their trap
  // site rides the record's message-pointer word — the same source offset
  // the offset word carries for every other kind.
  const site =
    kind >= TRAP_KIND_LIBRARY_BASE ? view.getUint32(TRAP_RECORD_ADDR + 16, true) : offset;
  let text = what;
  if (site !== 0 && source !== undefined) {
    const at = offsetToLineCol(source, site);
    text = `${what} at ${at.line}:${at.col}`;
  }
  if (traceLine !== undefined) {
    text = `${text}\n${traceLine}`;
  }
  return { text, frames: renderedFrames };
}

/**
/**
 * Whether the module's import section declares a preview1 FS-TIER function
 * (the path and file functions — anything wasiTierForFunction answers
 * `wasi-fs` for). The streams tier's fd_read/fd_write/proc_exit ride every
 * run's own shim; the fs tier is what the seeded in-memory root binds.
 * The scan reads the compiled module's own import section, the same judge
 * the compiler's fs-refusal law applies at instantiation.
 */
function declaresWasiFsTier(wasm: Uint8Array): boolean {
  let mod: WebAssembly.Module;
  try {
    // The re-wrap is the ArrayBuffer-backed view the engine accepts (the
    // same shape `instantiateRho` documents for its own bytes); the copy is
    // nothing next to a run, and the path is only taken for a seeded root.
    mod = new WebAssembly.Module(new Uint8Array(wasm));
  } catch {
    return false;
  }
  return WebAssembly.Module.imports(mod).some(
    (imp) => imp.module === "wasi_snapshot_preview1" && wasiTierForFunction(imp.name) === "wasi-fs",
  );
}

/**
 * The host groups this package's run path binds: `hostRunOptions` below
 * answers the clock, canvas, audio and env groups — and no others — so a
 * module declaring any further built-in group (`rho_securerandom`,
 * `rho_stream`, `rho_log`) instantiates only where the host around the
 * playground binds it. The std picker's capability marking answers every
 * unit against this set (the site's generated index crosses it with the
 * engine grid's browser row), so the list's badge names exactly the group a
 * run here would refuse. Keep the constant and `hostRunOptions` in step:
 * this file is the set's home, and the playground package's core test pins
 * the run behavior both ways (a bound group's unit runs, an unbound group's
 * unit refuses).
 */
export const BOUND_HOST_GROUPS: readonly string[] = [
  "rho_clock",
  "rho_canvas",
  "rho_webaudio",
  "rho_env",
  "rho_process",
  "rho_fetch",
];

/**
 * The instantiate options a page-side run carries: the built-in host clock,
 * the built-in host canvas, the built-in host audio graph and the built-in
 * program environment, each bound
 * exactly when the module declares that namespace's functions
 * (`rhoClockGroupFor`/`rhoCanvasGroupFor`/`rhoWebAudioGroupFor`/
 * `rhoEnvGroupFor` — the same
 * groups and the same field law `rho run` supplies by default). A program
 * that reads the clock, draws, renders or reads its argv runs here just as
 * it does in the CLI; a module that declares none of them merges no group
 * at all, so the
 * empty-import default keeps. The canvas surfaces come from the browser
 * maker — an OffscreenCanvas in a worker, a page canvas on the main
 * thread — falling back to the deterministic software canvas where the
 * environment has neither; the audio graph binds the deterministic offline
 * engine everywhere (the engine the recorded pins speak for — a real
 * device would render through an AudioWorklet-backed engine, the seam
 * `webaudioWorkletProcessorSource` packages), and the returned `attach`
 * hands the bindings their instance the way every host that builds these
 * groups does. The env group answers the page's own program: the bare
 * program name as argv[0] — a page has no command line — and no
 * environment.
 */
function hostRunOptions(wasm: Uint8Array): {
  imports: WebAssembly.Imports;
  attach?: (instance: WebAssembly.Instance) => void;
  sweep?: () => void;
} | undefined {
  const clock = rhoClockGroupFor(wasm);
  const canvas = rhoCanvasGroupFor(wasm, (w, h) =>
    browserCanvasSurfaceMaker(w, h) ?? softwareCanvasMaker(w, h),
  );
  const audio = rhoWebAudioGroupFor(wasm);
  const env = rhoEnvGroupFor(wasm, emptyEnvSnapshot());
  const fetchGroup = rhoFetchGroupFor(wasm);
  // The process surface: exit throws the run's end (executeProgram's caller
  // reports it), the cancellation poll answers false — the page interrupts a
  // long loop by terminating the worker, not by the flag — and the
  // interrupt registration refuses by name.
  const proc = rhoProcessGroupFor(wasm);
  if (
    clock === undefined &&
    canvas === undefined &&
    audio === undefined &&
    env === undefined &&
    proc === undefined &&
    fetchGroup === undefined
  ) {
    return undefined;
  }
  return {
    imports: {
      ...(clock ?? {}),
      ...(canvas?.imports ?? {}),
      ...(audio?.imports ?? {}),
      ...(env ?? {}),
      ...(proc ?? {}),
      ...(fetchGroup?.imports ?? {}),
    },
    ...(canvas !== undefined || audio !== undefined || fetchGroup !== undefined
      ? {
          attach: (instance: WebAssembly.Instance) => {
            canvas?.attach(instance);
            audio?.attach(instance);
            fetchGroup?.attach(instance);
          },
        }
      : {}),
    ...(fetchGroup !== undefined ? { sweep: fetchGroup.sweep } : {}),
  };
}

/**
 * Instantiate a compiled module and call its `main` once, on the calling
 * thread. Whatever the program prints is collected and reported. `input`, when
 * given, is the whole of the program's stdin, served as one chunk followed by
 * end of input — `readLine()` hands it out line by line. `source`, when
 * given, is the program text the wasm was compiled from; a trap's record
 * offset resolves against it so the failure names its `line:col`. `fsFiles`,
 * when given, seeds the in-memory preview1 file root the run binds (the
 * playground's fs shim, fs.ts): a module reading the file system runs
 * against the seeded names exactly as it runs under `rho run` over the same
 * bytes. A module that declares the fs tier with `fsFiles` left undefined
 * instantiates with no fs shim, and the compiler's named fs refusal
 * (`RhoFsUnavailable`) surfaces as the run's runtime error — the page
 * reports it like any other refusal. A program that never returns blocks
 * the caller; pages that run untrusted edits should execute in a worker
 * instead. `memory`, when given, is the shared memory the run binds as
 * `rho.memory` — the threads tier's worker-pool shape: the caller spawned
 * the pool over the same module bytes and hands its memory here, so the
 * run's main half and every worker share one linear memory (a threads
 * module without it instantiates against a fresh unshared memory, and no
 * worker could ever see its cells).
 */
export async function executeProgram(
  wasm: Uint8Array,
  input?: Uint8Array,
  source?: string,
  fsFiles?: FsSeedFiles,
  sourceMap?: string,
  memory?: WebAssembly.Memory,
): Promise<ExecutionResult> {
  const runStart = performance.now();
  let printed = "";
  let fed = false;
  const read = input === undefined ? undefined : () => {
    if (fed) return null;
    fed = true;
    return input;
  };
  let instance: WebAssembly.Instance | undefined;
  try {
    // The fs host, bound only when the module reads the file system AND the
    // caller seeded a root: its imports merge over the streams shim's
    // fd_read/fd_write per function, so stdio and the files obey one shim
    // set either way, and the memory hook attaches with the other groups'.
    let fsHost: ReturnType<typeof wasiFileRootImports> | undefined;
    if (fsFiles !== undefined && declaresWasiFsTier(wasm)) {
      fsHost = wasiFileRootImports(fsFiles, (text) => {
        printed += text;
      }, input);
    }
    const host = hostRunOptions(wasm);
    const options =
      host === undefined && fsHost === undefined && memory === undefined
        ? undefined
        : {
            ...(host ?? {}),
            ...(fsHost === undefined
              ? {}
              : { imports: { ...(host?.imports ?? {}), ...fsHost.imports } }),
            ...(memory !== undefined ? { memory } : {}),
          };
    // A fresh copy is typed `Uint8Array<ArrayBuffer>`, the shape `instantiate` accepts.
    instance = await instantiateRho(new Uint8Array(wasm), (text) => {
      printed += text;
    }, read, { ...options, asyncHosts: true });
    // The canvas and audio groups' functions touch module memory during
    // each pixel or capture call — hand them the instance before any
    // module code runs. The fs shim's memory hook rides the same moment.
    host?.attach?.(instance);
    fsHost?.attach(instance);
    const main = instance.exports["main"];
    if (typeof main !== "function") {
      return { ok: false, noMain: true };
    }
    const value = main();
    // The async face's deliveries land after main's frame returned (the
    // re-entrancy law): give the queued resolves and the clock's timer
    // their turns before the run reads its output — the poll ends at the
    // settled state (a program with no pending async face reads it on the
    // first turn and answers directly).
    const live = instance.exports["__rho_live_objects"] as (() => number) | undefined;
    for (let turn = 0; turn < 50; turn++) {
      await new Promise((r) => setTimeout(r, 5));
      if (live === undefined || live() === 0) break;
    }
    // The recorded host's end-of-run sweep: the run has decided its
    // races; every ticket still pending settles with a rejection (a
    // losing arm's decided flag makes that delivery a no-op) and one
    // more turn lands it — the shape tools/example-harness.mjs sweeps,
    // so a page run prints exactly the run the recorded pins speak for.
    host?.sweep?.();
    await new Promise((r) => setTimeout(r, 5));
    return {
      ok: true,
      value: formatValue(value),
      ...(printed !== "" ? { printed } : {}),
      runMs: performance.now() - runStart,
      ...(typeof live === "function" ? { liveObjects: live() } : {}),
    };
  } catch (error) {
    const fallback = error instanceof Error ? error.message : String(error);
    if (instance === undefined) return { ok: false, runtimeError: fallback };
    const trap = describeTrap(instance, fallback, source);
    if (trap.frames.length > 0) {
      return { ok: false, runtimeError: trap.text, stackTrace: trap.frames };
    }
    // A release build's frames: the shadow stack a debug build reads does
    // not exist here, so the engine's own stack translates through the
    // build's source map — the wasm frames that map to a .rho line render
    // exactly the debug frames' shape (`at fn (line:col)`, innermost
    // first), the runtime helpers' frames (no mapping) staying out. No map,
    // no frames: the panel carries the trap's own located line alone.
    const mappedFrames = error instanceof Error && sourceMap !== undefined
      ? releaseStackFrames(error.stack ?? "", sourceMap)
      : [];
    return {
      ok: false,
      runtimeError: trap.text,
      ...(mappedFrames.length > 0 ? { stackTrace: mappedFrames } : {}),
    };
  }
}

/**
 * The JSPI API pair the interactive stdin path needs, typed loosely: the
 * engine either carries both (`WebAssembly.Suspending` wrapping an import
 * whose Promise result suspends the wasm call, `WebAssembly.promising`
 * wrapping an export so the suspension can cross back into JavaScript) or
 * carries neither — the feature ships as a pair. The proposal's old
 * `WebAssembly.Suspender` name is gone from engines that ship the pair.
 */
interface JspiWebAssembly {
  Suspending: new <T extends (...args: never[]) => unknown>(fn: T) => T;
  promising: <F extends (...args: never[]) => unknown>(fn: F) => (...args: Parameters<F>) => Promise<unknown>;
}

/**
 * Whether this engine can suspend a running module at `fd_read` through the
 * WebAssembly JSPI pair: the detection every page runs before offering the
 * interactive stdin flavor. Absent (the engines' common case) — the page falls
 * back to the pre-filled stdin form, and the same lesson runs both ways.
 */
export function jspiAvailable(): boolean {
  const api = WebAssembly as unknown as Partial<JspiWebAssembly>;
  return typeof api.promising === "function" && typeof api.Suspending === "function";
}

/**
 * The interactive flavor of `executeProgram`: `readLine()` suspends the
 * module through JSPI whenever stdin runs dry, and `waitForLine` answers
 * the next line (without its newline; `null` closes stdin for good). The
 * caller owns the wait — on a page, the terminal line a visitor types into.
 * Bytes already handed over are served synchronously (no suspension), so a
 * program reading from a full buffer never crosses into JavaScript, and a
 * visitor who never types simply leaves the run parked at the shim — the
 * page's time cap stops it there. Everything else — the host groups, the
 * seeded fs root, the trap record's decode, the leak count — is the plain
 * path's machinery, unchanged. Requires `jspiAvailable()`; the fd_read wrap
 * through `WebAssembly.Suspending` is the only new host surface.
 */
export async function executeProgramInteractive(
  wasm: Uint8Array,
  waitForLine: (printed: string) => Promise<string | null>,
  source?: string,
  fsFiles?: FsSeedFiles,
  sourceMap?: string,
  memory?: WebAssembly.Memory,
): Promise<ExecutionResult> {
  if (!jspiAvailable()) {
    // The caller gated on detection; the refusal here is the honest belt
    // for a race (a feature-disabled worker, a flag flipped mid-session).
    return { ok: false, runtimeError: "this engine cannot suspend a run at stdin (no WebAssembly JSPI)" };
  }
  const jspi = WebAssembly as unknown as JspiWebAssembly;
  const runStart = performance.now();
  let printed = "";
  // The interactive buffer: lines the visitor has typed and not yet served.
  // `feed` appends one line's bytes (the line, then its newline — exactly
  // the bytes a piped `rho run` line carries); `take` serves only what is
  // buffered and answers end-of-input otherwise, so the sync fd_read under
  // the wrap never waits.
  const buffered: Uint8Array[] = [];
  const encoder = new TextEncoder();
  let stdinClosed = false;
  const feed = (line: string): void => {
    const text = encoder.encode(`${line}\n`);
    if (text.length > 0) buffered.push(text);
  };
  const take = (): Uint8Array | null => {
    const next = buffered.shift();
    return next === undefined ? null : next;
  };
  let instance: WebAssembly.Instance | undefined;
  try {
    let fsHost: ReturnType<typeof wasiFileRootImports> | undefined;
    if (fsFiles !== undefined && declaresWasiFsTier(wasm)) {
      fsHost = wasiFileRootImports(fsFiles, (text) => {
        printed += text;
      });
    }
    const host = hostRunOptions(wasm);
    const options =
      host === undefined && fsHost === undefined && memory === undefined
        ? undefined
        : {
            ...(host ?? {}),
            ...(fsHost === undefined
              ? {}
              : { imports: { ...(host?.imports ?? {}), ...fsHost.imports } }),
            ...(memory !== undefined ? { memory } : {}),
          };
    const host2 = wasiImports((text) => {
      printed += text;
    }, take, options);
    // The JSPI wrap, installed on the built shim before instantiation: a
    // call that finds the buffer empty suspends the module (the wrapped
    // function returned a Promise) until the next line lands, then re-reads
    // synchronously. A closed stdin answers end-of-input from then on —
    // the end is sticky, like a pipe's.
    const wasiTable = host2.imports.wasi_snapshot_preview1 as Record<string, unknown>;
    const syncRead = wasiTable["fd_read"] as
      | ((fd: number, iovs: number, iovsLen: number, nread: number) => number)
      | undefined;
    if (syncRead !== undefined) {
      wasiTable["fd_read"] = new jspi.Suspending((fd: number, iovs: number, iovsLen: number, nread: number) => {
        if (fd !== 0 || stdinClosed) return syncRead(fd, iovs, iovsLen, nread);
        return (async () => {
          while (buffered.length === 0 && !stdinClosed) {
            // The ask carries what the program wrote so far, so the page
            // can show the prompt beside the terminal line it opens.
            const line = await waitForLine(printed);
            if (line === null) stdinClosed = true;
            else feed(line);
          }
          return syncRead(fd, iovs, iovsLen, nread);
        })();
      });
    }
    // A fresh copy is typed `Uint8Array<ArrayBuffer>`, the shape `instantiate` accepts.
    instance = await instantiateRho(new Uint8Array(wasm), (text) => {
      printed += text;
    }, take, host2);
    // The canvas and audio groups' functions touch module memory during
    // each pixel or capture call — hand them the instance before any
    // module code runs. The fs shim's memory hook rides the same moment.
    host?.attach?.(instance);
    fsHost?.attach(instance);
    host2.attach(instance);
    const main = instance.exports["main"];
    if (typeof main !== "function") {
      return { ok: false, noMain: true };
    }
    // The promising wrap: main's body may suspend at the stdin shim, so the
    // call returns a Promise that settles when the module's stack unwinds —
    // page stays responsive the whole time, the suspension being the point.
    const mainCall = jspi.promising(main as (...args: unknown[]) => unknown);
    const value = (await mainCall()) as unknown;
    const live = instance.exports["__rho_live_objects"] as (() => number) | undefined;
    return {
      ok: true,
      value: formatValue(value),
      ...(printed !== "" ? { printed } : {}),
      runMs: performance.now() - runStart,
      ...(typeof live === "function" ? { liveObjects: live() } : {}),
    };
  } catch (error) {
    const fallback = error instanceof Error ? error.message : String(error);
    if (instance === undefined) return { ok: false, runtimeError: fallback };
    const trap = describeTrap(instance, fallback, source);
    if (trap.frames.length > 0) {
      return { ok: false, runtimeError: trap.text, stackTrace: trap.frames };
    }
    const mappedFrames = error instanceof Error && sourceMap !== undefined
      ? releaseStackFrames(error.stack ?? "", sourceMap)
      : [];
    return {
      ok: false,
      runtimeError: trap.text,
      ...(mappedFrames.length > 0 ? { stackTrace: mappedFrames } : {}),
    };
  }
}

/**
 * A release run's stack frames, read off the ENGINE stack through the
 * build's source map: every `at fn (…:wasm-function[N]:0xOFFSET)` frame
 * whose offset maps to a source renders in the debug frames' shape —
 * `at fn (line:col)`, or `at fn (file:line:col)` when the map names more
 * than one file (a multi-file program's honest location). The runtime
 * helpers' frames carry no mapping and stay out. Innermost first, the
 * engine's own order.
 */
function releaseStackFrames(stack: string, sourceMap: string): string[] {
  let table: WasmStackFrameTable;
  try {
    table = parseWasmSourceMap(sourceMap);
  } catch {
    return [];
  }
  const rows = table.frames.map((row) =>
    Array.isArray(row)
      ? { offset: row[0]!, source: row[1]!, line: row[2]!, column: row[3]! }
      : row,
  );
  const frames: string[] = [];
  for (const match of stack.matchAll(/\s*at (.+?) \(.*wasm-function\[\d+\]:0x([0-9a-fA-F]+)\)/g)) {
    const offset = parseInt(match[2]!, 16);
    let found: { source: number; line: number; column: number } | undefined;
    for (const row of rows) {
      if (row.offset <= offset) found = row;
      else break;
    }
    if (found === undefined) continue;
    const file = table.sources[found.source];
    if (file === undefined) continue;
    const where = table.sources.length > 1 ? `${file}:${found.line + 1}:${found.column + 1}` : `${found.line + 1}:${found.column + 1}`;
    frames.push(`at ${match[1]!} (${where})`);
  }
  return frames;
}

/**
 * The signature a host needs to call one export: the name, the parameters'
 * rho boundary types in order, and the result's type when it has one (a unit
 * result is absent). The panel rows carry exactly this, and the site's run
 * worker echoes it back with a call.
 */
export interface RhoExportSignature {
  name: string;
  params: string[];
  result?: string;
}

/**
 * Call one of a module's exported `pub fn`s with scalar arguments, and
 * report the result the way `executeProgram` reports a run: the value in
 * JavaScript terms (`boolean` for a bool result — the wasm i32 0/1 is
 * converted), what the call printed, and a trap decoded through the same
 * trap-record machinery the program path uses, located against `source`.
 *
 * Every call instantiates a FRESH instance from the same module bytes. That
 * is deliberate. The instance a program's run used is not reachable from a
 * page (the site executes runs in a worker that is terminated right after;
 * `executeProgram` never hands the instance out), and reuse after a trap
 * would be unsound anyway: a trap unwinds the wasm stack without running the
 * reference-counting cleanups, and the write-on-trap record is only cleared
 * by `main`'s prologue, so a stale record could mislabel a later engine
 * trap. Fresh instances give every Run a pristine heap and record, so the
 * same arguments always produce the same answer.
 *
 * `args` must match `signature.params` in length and kind — panel input
 * comes from `parseScalarArgument`, which guarantees it. A `bool` argument
 * may arrive as a boolean (it rides the wasm i32 as 1/0).
 */
export async function callRhoExport(
  wasm: Uint8Array,
  signature: RhoExportSignature,
  args: readonly unknown[],
  source?: string,
  sourceMap?: string,
): Promise<ExecutionResult> {
  const runStart = performance.now();
  let printed = "";
  let instance: WebAssembly.Instance | undefined;
  try {
    const host = hostRunOptions(wasm);
    // A fresh copy is typed `Uint8Array<ArrayBuffer>`, the shape `instantiate` accepts.
    instance = await instantiateRho(new Uint8Array(wasm), (text) => {
      printed += text;
    }, undefined, host);
    // The canvas group's attach, exactly as the program path applies it.
    host?.attach?.(instance);
    const fn = instance.exports[signature.name];
    if (typeof fn !== "function") {
      return { ok: false, runtimeError: `the module exports no function named '${signature.name}'` };
    }
    const callArgs = signature.params.map((type, i) =>
      type === "bool" ? (args[i] ? 1 : 0) : args[i],
    );
    const raw = (fn as (...args: unknown[]) => unknown)(...callArgs);
    const value = signature.result === "bool" ? Boolean(raw) : raw;
    const live = instance.exports["__rho_live_objects"] as (() => number) | undefined;
    return {
      ok: true,
      value: formatValue(value),
      ...(printed !== "" ? { printed } : {}),
      runMs: performance.now() - runStart,
      ...(typeof live === "function" ? { liveObjects: live() } : {}),
    };
  } catch (error) {
    const fallback = error instanceof Error ? error.message : String(error);
    if (instance === undefined) return { ok: false, runtimeError: fallback };
    const trap = describeTrap(instance, fallback, source);
    if (trap.frames.length > 0) {
      return { ok: false, runtimeError: trap.text, stackTrace: trap.frames };
    }
    // A release build's frames: the shadow stack a debug build reads does
    // not exist here, so the engine's own stack translates through the
    // build's source map — the wasm frames that map to a .rho line render
    // exactly the debug frames' shape (`at fn (line:col)`, innermost
    // first), the runtime helpers' frames (no mapping) staying out. No map,
    // no frames: the panel carries the trap's own located line alone.
    const mappedFrames = error instanceof Error && sourceMap !== undefined
      ? releaseStackFrames(error.stack ?? "", sourceMap)
      : [];
    return {
      ok: false,
      runtimeError: trap.text,
      ...(mappedFrames.length > 0 ? { stackTrace: mappedFrames } : {}),
    };
  }
}

/** Join a compile step with the result of running what it produced. */
export function withExecution(
  compiled: CompileOutcome,
  execution?: ExecutionResult,
): RunResult {
  if (!compiled.ok) {
    return { ok: false, diagnostics: compiled.diagnostics, compileMs: compiled.compileMs };
  }
  return {
    ok: execution?.ok === true,
    diagnostics: compiled.diagnostics,
    compileMs: compiled.compileMs,
    wasmBytes: compiled.wasm.length,
    wasm: compiled.wasm,
    ...(execution ?? {}),
  };
}

/** Compile `source` and, if it compiles, run its `main` once on this thread. */
export async function runProgram(api: CompilerApi, source: string, input?: Uint8Array): Promise<RunResult> {
  const compiled = compileProgram(api, source);
  return withExecution(
    compiled,
    compiled.ok ? await executeProgram(compiled.wasm, input, source, undefined, compiled.sourceMap) : undefined,
  );
}
