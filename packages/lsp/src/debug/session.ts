/**
 * The rho debug session: the engine-facing core the DAP adapter (`rho-dap`,
 * VS Code) and the playground debugger both drive. One session debugs one
 * program: it compiles the source with the instrumented build
 * (`debug = "full"`), manages breakpoints by source line, resumes the
 * debuggee (continue or one of the three step flavors), and answers
 * stack/variable questions from the module's `rho_debug` section and its
 * linear memory.
 *
 * The debuggee itself is behind `DebuggeeRunner`: the Node adapter runs it
 * in a worker thread (`runner.ts`, the blocking step hook parks in
 * `Atomics.wait`); the playground runs it in its own page worker over the
 * same seam. This file is browser-safe.
 */

import { compile, type Diagnostic } from "@play-rho/compiler";
import {
  decodeLocalValue,
  lineSpan,
  offsetToPosition,
  readDebugSection,
  stepCoversLine,
  type DebugSection,
  type DebugSectionFrame,
  type DebugSectionLocal,
} from "./section.js";

/** How a resume proceeds: run to the next breakpoint (or the exit), or
 * stop at the statement the flavor names. */
export type ResumeMode = "run" | "stepIn" | "stepOver" | "stepOut";

/** A breakpoint the debuggee arms: the (frame, stmt) pair a step call
 * carries. */
export interface ArmedBreakpoint {
  frame: number;
  stmt: number;
}

/** The runner seam the session drives; see `runner.ts` for the Node
 * worker implementation. */
export interface DebuggeeRunner {
  /**
   * Compile-free start: instantiate the instrumented module and run its
   * `main()` in the debuggee. `breakpoints` arm before the first statement
   * executes; `stopOnEntry` stops at the first statement site of the entry
   * frame.
   */
  start(opts: { wasm: Uint8Array; breakpoints: ArmedBreakpoint[]; stopOnEntry: boolean }): void;
  /** Resume a stopped debuggee: the mode decides the next stop. */
  resume(mode: ResumeMode, breakpoints: ArmedBreakpoint[]): void;
  /** The paused debuggee's whole linear memory (the reads the panel needs). */
  readMemory(): Promise<Uint8Array | undefined>;
  /** The debuggee stopped at a statement site. */
  onStopped(cb: (ev: { frame: number; stmt: number }) => void): void;
  /** The debuggee's decoded stdout, chunk by chunk as the module writes. */
  onOutput(cb: (text: string) => void): void;
  /** The debuggee's main returned (or the module failed to instantiate). */
  onExited(cb: (ev: { exit: number; error?: string }) => void): void;
  /** Tear the debuggee down. */
  dispose(): void;
}

/** The compile's verdict for one launch. */
export interface LaunchResult {
  ok: boolean;
  /** The formatted compile errors, one per line, when the source failed. */
  error?: string;
}

/** One breakpoint as the session reports it back: verified breakpoints
 * carry the line the site actually sits on. */
export interface SessionBreakpoint {
  verified: boolean;
  requestedLine: number;
  resolvedLine: number | undefined;
}

/**
 * The session. All async surface returns promises so a transport can call
 * it straight from DAP request handlers.
 */
export class DebugSession {
  private source = "";
  private path: string | undefined;
  private section: DebugSection | undefined;
  private runner: DebuggeeRunner | undefined;
  private breakpoints = new Map<number, ArmedBreakpoint>(); // requested line -> armed pair
  private stop = { frame: 0, stmt: 0 };
  private stopped = false;
  private exited = false;
  private disposed = false;
  private readonly stopListeners: ((ev: { frame: number; stmt: number }) => void)[] = [];
  private readonly exitListeners: ((ev: { exit: number; error?: string }) => void)[] = [];
  private readonly outputListeners: ((text: string) => void)[] = [];

  constructor(private readonly makeRunner: () => DebuggeeRunner) {}

  /** Subscribe to the debuggee's stops (the DAP layer emits StoppedEvent). */
  onStop(cb: (ev: { frame: number; stmt: number }) => void): void {
    this.stopListeners.push(cb);
  }

  /** Subscribe to the debuggee's exit (the DAP layer emits the exit pair). */
  onExit(cb: (ev: { exit: number; error?: string }) => void): void {
    this.exitListeners.push(cb);
  }

  /** Subscribe to the debuggee's stdout (the DAP layer emits OutputEvent). */
  onOutput(cb: (text: string) => void): void {
    this.outputListeners.push(cb);
  }

  /** The stopped frame's debug info, when a stop is live. */
  get currentFrame(): DebugSectionFrame | undefined {
    if (!this.stopped || this.section === undefined) return undefined;
    return this.section.frames.find((f) => f.id === this.stop.frame);
  }

  /** The stopped statement site, when a stop is live. */
  get currentStep() {
    return this.currentFrame?.steps.find((s) => s.stmt === this.stop.stmt);
  }

  /**
   * Compile the program for debugging. Diagnostics (when the source does
   * not compile) come back formatted, one per line.
   */
  async launch(source: string, path?: string): Promise<LaunchResult> {
    this.dispose();
    this.source = source;
    this.path = path;
    this.section = undefined;
    this.runner = undefined;
    this.compiledWasm = undefined;
    const compiled = compile(source, {
      ...(path !== undefined ? { path } : {}),
      build: { debug: "full" },
    });
    if (!compiled.ok) {
      return { ok: false, error: formatDiagnostics(compiled.diagnostics, source) };
    }
    const section = readDebugSection(compiled.wasm!);
    if (section === undefined || section.frames.length === 0) {
      // A program with no statement boundaries has nothing to stop at: it
      // would run to completion untouched. The compile succeeded, so the
      // message names the shape.
      return { ok: false, error: "this program has no statements to stop at; the debugger needs a statement boundary" };
    }
    this.section = section;
    this.compiledWasm = compiled.wasm!;
    return { ok: true };
  }

  /**
   * The 1-based line's breakpoint verdict: verified when a statement site
   * covers the line, with the line the site actually starts on.
   */
  resolveBreakpoint(line: number): SessionBreakpoint {
    if (this.section === undefined) return { verified: false, requestedLine: line, resolvedLine: undefined };
    for (const frame of this.section.frames) {
      for (const step of frame.steps) {
        if (stepCoversLine(step, this.source, line)) {
          const pos = offsetToPosition(this.source, step.start);
          return { verified: true, requestedLine: line, resolvedLine: pos.line };
        }
      }
    }
    return { verified: false, requestedLine: line, resolvedLine: undefined };
  }

  /** Install the breakpoints (replacing the previous set) and report them. */
  setBreakpoints(lines: number[]): SessionBreakpoint[] {
    this.breakpoints.clear();
    const resolved = lines.map((line) => this.resolveBreakpoint(line));
    for (const bp of resolved) {
      if (!bp.verified || bp.resolvedLine === undefined) continue;
      const pair = this.pairForLine(bp.resolvedLine);
      if (pair !== undefined) this.breakpoints.set(bp.requestedLine, pair);
    }
    return resolved;
  }

  private pairForLine(line: number): ArmedBreakpoint | undefined {
    for (const frame of this.section?.frames ?? []) {
      for (const step of frame.steps) {
        if (stepCoversLine(step, this.source, line)) return { frame: frame.id, stmt: step.stmt };
      }
    }
    return undefined;
  }

  private armedList(): ArmedBreakpoint[] {
    return [...this.breakpoints.values()];
  }

  /** Start the debuggee: instantiate and run `main()` under the armed
   * breakpoints. The stopped/exited callbacks fire as the run goes. */
  start(stopOnEntry = false): void {
    if (this.section === undefined || this.disposed) return;
    this.stopped = false;
    this.exited = false;
    const runner = this.makeRunner();
    this.runner = runner;
    const wasm = this.compiledWasm;
    if (wasm === undefined) return;
    runner.onStopped((ev) => {
      this.stop = { frame: ev.frame, stmt: ev.stmt };
      this.stopped = true;
      for (const cb of this.stopListeners) cb(ev);
    });
    runner.onExited((ev) => {
      this.exited = true;
      this.stopped = false;
      for (const cb of this.exitListeners) cb(ev);
    });
    runner.onOutput((text) => {
      for (const cb of this.outputListeners) cb(text);
    });
    runner.start({ wasm, breakpoints: this.armedList(), stopOnEntry });
  }

  private compiledWasm: Uint8Array | undefined;

  /** Resume: continue, or one of the three step flavors. */
  resume(mode: ResumeMode): void {
    if (!this.stopped && mode !== "run") return;
    this.stopped = false;
    this.runner?.resume(mode, this.armedList());
  }

  /**
   * The paused frame's locals, decoded: name, panel text, and the slot's
   * address for callers that want raw bytes. Empty when no stop is live.
   */
  async locals(): Promise<{ name: string; display: string; leaf: boolean }[]> {
    const frame = this.currentFrame;
    const step = this.currentStep;
    if (frame === undefined || step === undefined) return [];
    const bytes = (await this.runner?.readMemory()) ?? undefined;
    if (bytes === undefined) return [];
    return step.locals.map((local) => {
      const decoded = decodeLocalValue(bytes, local, frame.base);
      return { name: local.name, display: decoded.display, leaf: decoded.leaf };
    });
  }

  /**
   * Evaluate an expression in the stopped frame. The supported surface is
   * the frame's visible locals by name (the same values the variables
   * panel renders); anything else is refused with a pointed message —
   * there is no runtime evaluator for a compiled language, and this
   * adapter does not pretend otherwise.
   */
  async evaluate(expression: string): Promise<{ ok: boolean; result?: string; error?: string }> {
    const frame = this.currentFrame;
    const step = this.currentStep;
    if (frame === undefined || step === undefined) {
      return { ok: false, error: "evaluation needs a paused frame" };
    }
    const name = expression.trim();
    const local: DebugSectionLocal | undefined = step.locals.find((l) => l.name === name);
    if (local === undefined) {
      return {
        ok: false,
        error: `'${name}' does not resolve: evaluation supports the frame's visible locals (${step.locals.map((l) => l.name).join(", ") || "none"})`,
      };
    }
    const bytes = (await this.runner?.readMemory()) ?? undefined;
    if (bytes === undefined) return { ok: false, error: "the debuggee has no memory to read" };
    return { ok: true, result: decodeLocalValue(bytes, local, frame.base).display };
  }

  /** The stopped position: 1-based line/column of the statement's head. */
  get stoppedPosition(): { line: number; column: number; functionName: string } | undefined {
    const frame = this.currentFrame;
    const step = this.currentStep;
    if (frame === undefined || step === undefined) return undefined;
    const pos = offsetToPosition(this.source, step.start);
    return { line: pos.line, column: pos.column, functionName: frame.name };
  }

  /** Whether the debuggee has exited. */
  get hasExited(): boolean {
    return this.exited;
  }

  /** Whether a stop is live. */
  get isStopped(): boolean {
    return this.stopped;
  }

  /** The program source the session compiled (the client renders it). */
  get programSource(): string {
    return this.source;
  }

  /** The display path the session compiled with. */
  get programPath(): string | undefined {
    return this.path;
  }

  /** Tear the session down: the runner goes with it. */
  dispose(): void {
    this.disposed = true;
    this.runner?.dispose();
    this.runner = undefined;
    this.disposed = false;
    this.stopped = false;
    this.exited = false;
  }
}

/** The compile diagnostics, rendered one per line the way the CLI prints
 * them: `error[E0200]: message` with the 1-based position when known. */
function formatDiagnostics(diagnostics: Diagnostic[], source: string): string {
  return diagnostics
    .map((d) => {
      const pos = offsetToPosition(source, d.start);
      const file = d.file !== undefined ? `${d.file}:` : "";
      const severity = d.severity === "warning" ? "warning" : "error";
      const code = d.code !== undefined ? `[${d.code}] ` : "";
      return `${file}${pos.line}:${pos.column}: ${severity}: ${code}${d.message}`;
    })
    .join("\n");
}
