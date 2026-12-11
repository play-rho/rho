import type { CompilerApi } from "./api.js";
import { instantiateRho } from "@play-rho/compiler";
import type { Diagnostic } from "@play-rho/compiler";

/** A diagnostic with a 1-based line and column for display. */
export interface LocatedDiagnostic {
  severity: "error" | "warning";
  message: string;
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
  | { ok: true; wasm: Uint8Array; diagnostics: LocatedDiagnostic[]; compileMs: number }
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

/** Type-check and compile `source`, without running it. */
export function compileProgram(api: CompilerApi, source: string): CompileOutcome {
  const compileStart = performance.now();
  const compiled = api.compile(source);
  const compileMs = performance.now() - compileStart;
  const diagnostics = locateDiagnostics(api, source, compiled.diagnostics);
  return compiled.ok && compiled.wasm !== undefined
    ? { ok: true, wasm: compiled.wasm, diagnostics, compileMs }
    : { ok: false, diagnostics, compileMs };
}

/**
 * Instantiate a compiled module and call its `main` once, on the calling
 * thread. Whatever the program prints is collected and reported. `input`, when
 * given, is the whole of the program's stdin, served as one chunk followed by
 * end of input — `read_line()` hands it out line by line. A program that never
 * returns blocks the caller; pages that run untrusted edits should execute in
 * a worker instead.
 */
export async function executeProgram(wasm: Uint8Array, input?: Uint8Array): Promise<ExecutionResult> {
  const runStart = performance.now();
  let printed = "";
  let fed = false;
  const read = input === undefined ? undefined : () => {
    if (fed) return null;
    fed = true;
    return input;
  };
  try {
    // A fresh copy is typed `Uint8Array<ArrayBuffer>`, the shape `instantiate` accepts.
    const instance = await instantiateRho(new Uint8Array(wasm), (text) => {
      printed += text;
    }, read);
    const main = instance.exports["main"];
    if (typeof main !== "function") {
      return { ok: false, noMain: true };
    }
    const value = main();
    const live = instance.exports["__rho_live_objects"] as (() => number) | undefined;
    return {
      ok: true,
      value: formatValue(value),
      ...(printed !== "" ? { printed } : {}),
      runMs: performance.now() - runStart,
      ...(typeof live === "function" ? { liveObjects: live() } : {}),
    };
  } catch (error) {
    return { ok: false, runtimeError: error instanceof Error ? error.message : String(error) };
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
    compiled.ok ? await executeProgram(compiled.wasm, input) : undefined,
  );
}
