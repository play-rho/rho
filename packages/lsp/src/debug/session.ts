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
 * same seam. This file is browser-safe in the strong sense — it imports
 * nothing from the compiler bundle. The instrumented compile is injected
 * (`DebugSessionOptions.compile`): the Node adapter passes the compiler's
 * own `compile` (the single-file shape a launched program needs), and the
 * browser playground passes its project compile (the loaded `compileProject`
 * with the std layer and `debug: "full"`), or skips the compile altogether
 * through `adopt` when it already holds the instrumented wasm.
 */

import {
  decodeLocalScalar,
  decodeLocalValue,
  encodeScalarBytes,
  lineSpan,
  offsetToPosition,
  readDebugSection,
  stepCoversLine,
  type DebugSection,
  type DebugSectionFrame,
  type DebugSectionLocal,
} from "./section.js";

/** What an injected compile answers for `launch`: the instrumented wasm,
 * or the compile's story as pre-formatted lines. */
export interface DebugCompileOutput {
  ok: boolean;
  /** The compile errors, one per line, when `ok` is false. */
  error?: string;
  /** The instrumented module when `ok` is true. */
  wasm?: Uint8Array;
}

/** The compile hook a host injects (see the module comment for both shapes). */
export type DebugCompile = (source: string, path?: string) => DebugCompileOutput;

/** Construction options: everything that varies by host. */
export interface DebugSessionOptions {
  /**
   * The instrumented compile `launch` uses. The Node adapter (rho-dap)
   * passes the compiler's own `compile` with `build: { debug: "full" }` and
   * the diagnostics rendered; the playground passes its project compile.
   * Without it `launch` fails with a pointed message — `adopt` needs no
   * compile and works regardless.
   */
  compile?: DebugCompile;
}

/** How a resume proceeds: run to the next breakpoint (or the exit), or
 * stop at the statement the flavor names. */
export type ResumeMode = "run" | "stepIn" | "stepOver" | "stepOut";

/** A breakpoint the debuggee arms: the (frame, stmt) pair a step call
 * carries. */
export interface ArmedBreakpoint {
  frame: number;
  stmt: number;
}

/** One shadow-call-stack frame, read at the moment the debuggee parked:
 * the executing function's name and the statement site's 0-based offset
 * into the composite source. The DAP layer reports one frame; the
 * playground's call-stack panel renders the rest. */
export interface DebugStackFrame {
  name: string;
  offset: number;
}

/** The runner seam the session drives; see `runner.ts` for the Node
 * worker implementation. */
export interface DebuggeeRunner {
  /**
   * Compile-free start: instantiate the instrumented module and run its
   * `main()` in the debuggee. `breakpoints` arm before the first statement
   * executes; `stopOnEntry` stops at the first statement site of the entry
   * frame. `input`, when given, is the whole of the program's stdin
   * (served as one chunk followed by end of input — the same law
   * `executeProgram` applies); the Node debuggee serves it the same way.
   */
  start(opts: {
    wasm: Uint8Array;
    breakpoints: ArmedBreakpoint[];
    stopOnEntry: boolean;
    input?: Uint8Array | undefined;
  }): void;
  /** Resume a stopped debuggee: the mode decides the next stop. */
  resume(mode: ResumeMode, breakpoints: ArmedBreakpoint[]): void;
  /** The paused debuggee's whole linear memory (the reads the panel needs). */
  readMemory(): Promise<Uint8Array | undefined>;
  /**
   * Write `bytes` at absolute linear-memory address `addr`, the write a
   * `setVariable` lands. The paused debuggee's memory only; the runner
   * answers false (or the method is absent, the optionality the
   * playground's browser runner rides) when the write cannot happen, and
   * the session refuses with a pointed error rather than pretending.
   */
  writeMemory?(addr: number, bytes: Uint8Array): Promise<boolean>;
  /** The debuggee stopped at a statement site. `stack`, when given, is the
   * shadow call stack at the park (innermost first). */
  onStopped(cb: (ev: { frame: number; stmt: number; stack?: DebugStackFrame[] }) => void): void;
  /** The debuggee's decoded stdout, chunk by chunk as the module writes. */
  onOutput(cb: (text: string) => void): void;
  /** The debuggee's main returned (or the module failed to instantiate).
   * `live`, when given, is the heap's live-object count after the return. */
  onExited(cb: (ev: { exit: number; error?: string; live?: number }) => void): void;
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
 * carry the line the site actually sits on; a condition that does not
 * parse marks the breakpoint unverifiable and says why. */
export interface SessionBreakpoint {
  verified: boolean;
  requestedLine: number;
  resolvedLine: number | undefined;
  /** The condition text the breakpoint carries, when one was spelled. */
  condition?: string;
  /** The condition's parse refusal, when the condition cannot ever hit. */
  conditionError?: string;
}

// ---------------------------------------------------------------------------
// Conditional breakpoints: the predicate engine
// ---------------------------------------------------------------------------

/** One parsed breakpoint condition's comparison half. */
interface BreakpointComparison {
  kind: "comparison";
  name: string;
  op: "==" | "!=" | "<" | "<=" | ">" | ">=";
  literal: BreakpointLiteral;
}

/** A bare name: the breakpoint hits when the local's boolean reads true. */
interface BreakpointBare {
  kind: "bare";
  name: string;
}

type BreakpointPredicate = BreakpointComparison | BreakpointBare;

/**
 * A condition literal: a number (an integer or a float, an `i64`/`f32`/`f64`
 * suffix accepted and dropped), a boolean, a char (its codepoint), or a
 * quoted string.
 */
interface BreakpointLiteral {
  kind: "number" | "bool" | "char" | "string";
  number?: number;
  bool?: boolean;
  code?: number;
  text?: string;
}

/**
 * Parse one breakpoint condition, the small honest surface a compiled
 * program's debugger can stand behind: `name` (hits when the boolean local
 * reads true) or `name op literal` with op one of == != < <= > >= and a
 * numeric, boolean, char or string literal. Anything else refuses with the
 * reason — a condition this engine cannot answer must never silently
 * become unconditional.
 */
export function parseBreakpointCondition(text: string): { ok: true; predicate: BreakpointPredicate } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { ok: false, error: "the condition is empty" };
  const comparison = /^([A-Za-z_][A-Za-z0-9_]*)\s*(==|!=|<=|>=|<|>)\s*(.+)$/.exec(trimmed);
  if (comparison !== null) {
    const [, name, op, literalText] = comparison;
    const literal = parseBreakpointLiteral(literalText!.trim());
    if (literal === undefined) {
      return { ok: false, error: `the condition's literal '${literalText!.trim()}' is not a number, a bool, a char or a string` };
    }
    return { ok: true, predicate: { kind: "comparison", name: name!, op: op as BreakpointComparison["op"], literal } };
  }
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) {
    return { ok: true, predicate: { kind: "bare", name: trimmed } };
  }
  return { ok: false, error: `the condition '${trimmed}' is not a local name or 'name op literal' comparison` };
}

function parseBreakpointLiteral(text: string): BreakpointLiteral | undefined {
  if (text === "true") return { kind: "bool", bool: true };
  if (text === "false") return { kind: "bool", bool: false };
  const quotedString = /^"(?:[^"\\]|\\.)*"$/.exec(text);
  if (quotedString !== null) {
    try {
      return { kind: "string", text: JSON.parse(text) as string };
    } catch {
      return undefined;
    }
  }
  const quotedChar = /^'(?:[^'\\]|\\.)'$/.exec(text);
  if (quotedChar !== null) {
    const body = text.slice(1, -1);
    const code = body === "\\'" ? 39 : body === '\\\\"' ? 34 : body === "\\\\" ? 92 : body.codePointAt(0);
    return code !== undefined ? { kind: "char", code } : undefined;
  }
  const numeric = /^-?[0-9][0-9_]*(\.[0-9]+)?([eE][+-]?[0-9]+)?(i64|f32|f64)?$/.exec(text);
  if (numeric !== null) {
    const value = Number(text.replace(/_/g, "").replace(/(i64|f32|f64)$/, ""));
    return Number.isFinite(value) ? { kind: "number", number: value } : undefined;
  }
  return undefined;
}

/**
 * Whether one condition holds at a stop, read off the frame's spilled
 * locals: true when the comparison answers true — and, deliberately, when
 * the engine cannot decide (the name is not visible at this stop, the
 * local is not a comparable scalar, the literal's kind does not match).
 * An answerable condition that refuses is the only false: a condition the
 * debugger cannot evaluate must behave as unconditional (the user stops
 * and sees why) rather than silently skip the breakpoint forever.
 */
export function breakpointConditionHolds(predicate: BreakpointPredicate, locals: DebugSectionLocal[], bytes: Uint8Array | undefined, frameBase: number): boolean {
  const local = locals.find((entry) => entry.name === predicate.name);
  if (local === undefined || bytes === undefined) return true; // undecided: stop
  const value = decodeLocalScalar(bytes, local, frameBase);
  if (value === undefined) return true; // undecided: stop
  if (predicate.kind === "bare") {
    return typeof value === "boolean" ? value : true; // a non-bool is undecided: stop
  }
  const literal = predicate.literal;
  switch (predicate.op) {
    case "==":
    case "!=": {
      let equal: boolean;
      if (typeof value === "number" && literal.kind === "number") equal = value === literal.number;
      else if (typeof value === "number" && literal.kind === "char") equal = value === literal.code;
      else if (typeof value === "boolean" && literal.kind === "bool") equal = value === literal.bool;
      else if (typeof value === "string" && literal.kind === "string") equal = value === literal.text;
      else return true; // kind mismatch: undecided, stop
      return predicate.op === "==" ? equal : !equal;
    }
    case "<":
    case "<=":
    case ">":
    case ">=": {
      if (typeof value !== "number") return true; // undecided, stop
      if (literal.kind !== "number" && literal.kind !== "char") return true;
      const other = literal.kind === "number" ? literal.number! : literal.code!;
      switch (predicate.op) {
        case "<": return value < other;
        case "<=": return value <= other;
        case ">": return value > other;
        default: return value >= other;
      }
    }
  }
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
  /** The condition text per requested line (the hit-time predicate). */
  private readonly conditions = new Map<number, string>();
  private stop = { frame: 0, stmt: 0 };
  private stopped = false;
  private exited = false;
  private disposed = false;
  private readonly stopListeners: ((ev: { frame: number; stmt: number; stack?: DebugStackFrame[] }) => void)[] = [];
  private readonly exitListeners: ((ev: { exit: number; error?: string; live?: number }) => void)[] = [];
  private readonly outputListeners: ((text: string) => void)[] = [];

  constructor(
    private readonly makeRunner: () => DebuggeeRunner,
    private readonly opts: DebugSessionOptions = {},
  ) {}

  /** Subscribe to the debuggee's stops (the DAP layer emits StoppedEvent). */
  onStop(cb: (ev: { frame: number; stmt: number; stack?: DebugStackFrame[] }) => void): void {
    this.stopListeners.push(cb);
  }

  /** Subscribe to the debuggee's exit (the DAP layer emits the exit pair). */
  onExit(cb: (ev: { exit: number; error?: string; live?: number }) => void): void {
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
   * Compile the program for debugging (through the injected compile) and
   * hold it ready for `start`. Diagnostics (when the source does not
   * compile) come back formatted, one per line.
   */
  async launch(source: string, path?: string): Promise<LaunchResult> {
    this.dispose();
    this.source = source;
    this.path = path;
    this.section = undefined;
    this.runner = undefined;
    this.compiledWasm = undefined;
    if (this.opts.compile === undefined) {
      return { ok: false, error: "the session has no compiler bound: pass DebugSessionOptions.compile or adopt a compiled module" };
    }
    const compiled = this.opts.compile(source, path);
    if (!compiled.ok || compiled.wasm === undefined) {
      return { ok: false, error: compiled.error ?? "the compile produced no module" };
    }
    return this.adopt(compiled.wasm, source, path);
  }

  /**
   * Adopt an already-compiled instrumented module: the playground's shape,
   * where the page compiled the whole project itself (`compileProject` with
   * the std layer and `build: { debug: "full" }` — a compile the session's
   * single-source `launch` cannot spell). The source is the composite the
   * wasm's statement offsets address; every breakpoint and stop position
   * resolves against it. Undefined-on-no-tables follows `launch`: a module
   * without a readable `rho_debug` section (or without statement sites)
   * gives the debugger nothing to stop at.
   */
  adopt(wasm: Uint8Array, source: string, path?: string): LaunchResult {
    this.dispose();
    this.source = source;
    this.path = path;
    this.section = undefined;
    this.runner = undefined;
    this.compiledWasm = undefined;
    // One session debugs one program: the armed (frame, stmt) pairs and the
    // condition texts of a program this session replaced spell the OLD
    // module's sites and must never carry into the new one.
    this.breakpoints.clear();
    this.conditions.clear();
    const section = readDebugSection(wasm);
    if (section === undefined || section.frames.length === 0) {
      // A program with no statement boundaries has nothing to stop at: it
      // would run to completion untouched. The compile succeeded, so the
      // message names the shape.
      return { ok: false, error: "this program has no statements to stop at; the debugger needs a statement boundary" };
    }
    this.section = section;
    this.compiledWasm = wasm;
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

  /**
   * Install the breakpoints (replacing the previous set) and report them.
   * Each entry is a plain line or a `{ line, condition }` — the condition
   * is checked at hit time over the stopped frame's spilled locals, and a
   * condition that does not parse marks the breakpoint unverifiable (it
   * can never hit, so arming it would be a lie).
   */
  setBreakpoints(entries: Array<number | { line: number; condition?: string }>): SessionBreakpoint[] {
    this.breakpoints.clear();
    this.conditions.clear();
    const normalized = entries.map((entry) =>
      typeof entry === "number" ? { line: entry, condition: undefined } : entry,
    );
    const resolved = normalized.map((entry) => {
      if (entry.condition === undefined) {
        const verdict = this.resolveBreakpoint(entry.line);
        return { ...verdict };
      }
      const parsed = parseBreakpointCondition(entry.condition);
      if (!parsed.ok) {
        return {
          verified: false,
          requestedLine: entry.line,
          resolvedLine: undefined,
          condition: entry.condition,
          conditionError: parsed.error,
        };
      }
      const verdict = this.resolveBreakpoint(entry.line);
      return { ...verdict, condition: entry.condition };
    });
    for (const bp of resolved) {
      if (!bp.verified || bp.resolvedLine === undefined) continue;
      const pair = this.pairForLine(bp.resolvedLine);
      if (pair !== undefined) {
        this.breakpoints.set(bp.requestedLine, pair);
        if (bp.condition !== undefined) this.conditions.set(bp.requestedLine, bp.condition);
      }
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
   * breakpoints. The stopped/exited callbacks fire as the run goes.
   * `input`, when given, is the program's whole stdin (one chunk, then end
   * of input). */
  start(stopOnEntry = false, input?: Uint8Array): void {
    if (this.section === undefined || this.disposed) return;
    this.stopped = false;
    this.exited = false;
    const runner = this.makeRunner();
    this.runner = runner;
    const wasm = this.compiledWasm;
    if (wasm === undefined) return;
    runner.onStopped((ev) => {
      void this.handleStop(ev);
    });
    runner.onExited((ev) => {
      this.exited = true;
      this.stopped = false;
      for (const cb of this.exitListeners) cb(ev);
    });
    runner.onOutput((text) => {
      for (const cb of this.outputListeners) cb(text);
    });
    runner.start({ wasm, breakpoints: this.armedList(), stopOnEntry, ...(input !== undefined ? { input } : {}) });
  }

  private compiledWasm: Uint8Array | undefined;

  /** Resume: continue, or one of the three step flavors. */
  resume(mode: ResumeMode): void {
    if (!this.stopped && mode !== "run") return;
    this.stopped = false;
    this.runner?.resume(mode, this.armedList());
  }

  /**
   * One stop's intake: record the site, then — when the hit breakpoint
   * carries a condition the engine can answer false — resume silently, no
   * stopped event, the debuggee keeps running as if the breakpoint were
   * not there. An answerable condition, a stop the condition engine
   * cannot decide (the name is not live at this site, the value is not a
   * comparable scalar), and every conditionless stop report to the
   * listeners as before.
   */
  private async handleStop(ev: { frame: number; stmt: number; stack?: DebugStackFrame[] }): Promise<void> {
    this.stop = { frame: ev.frame, stmt: ev.stmt };
    const condition = this.conditionAt(ev.frame, ev.stmt);
    if (condition !== undefined) {
      const holds = await this.conditionHolds(condition);
      if (!holds) {
        this.runner?.resume("run", this.armedList());
        return;
      }
    }
    this.stopped = true;
    for (const cb of this.stopListeners) cb(ev);
  }

  /** The condition text of the armed breakpoint this stop hit, if any. */
  private conditionAt(frame: number, stmt: number): string | undefined {
    for (const [line, pair] of this.breakpoints) {
      if (pair.frame === frame && pair.stmt === stmt) {
        return this.conditions.get(line);
      }
    }
    return undefined;
  }

  /** Whether the condition holds at the current (provisional) stop. The
   * frame resolves straight off the provisional stop site — the
   * `currentFrame` getter gates on `stopped`, which is not yet set while
   * the condition decides. */
  private async conditionHolds(condition: string): Promise<boolean> {
    const parsed = parseBreakpointCondition(condition);
    if (!parsed.ok) return true; // cannot decide: stop
    const frame = this.section?.frames.find((entry) => entry.id === this.stop.frame);
    const step = frame?.steps.find((entry) => entry.stmt === this.stop.stmt);
    if (frame === undefined || step === undefined) return true;
    const bytes = (await this.runner?.readMemory()) ?? undefined;
    return breakpointConditionHolds(parsed.predicate, step.locals, bytes, frame.base);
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
   * Write one visible local's value in the stopped frame — the debugger's
   * setVariable. The surface is the scalars the panel can spell back (an
   * int, an i64, a float, a bool): the value text parses by the local's
   * own width and the bytes land at the slot's address through the
   * runner's memory write. Strings, collections and composites refuse —
   * the section carries no heap layouts, so a write there would corrupt
   * the object header the RC law owns. The returned display is the value
   * as re-decoded from memory: what the panel will now show.
   */
  async setVariable(name: string, value: string): Promise<{ ok: boolean; display?: string; error?: string }> {
    const frame = this.currentFrame;
    const step = this.currentStep;
    if (frame === undefined || step === undefined) {
      return { ok: false, error: "setting a variable needs a paused frame" };
    }
    const local: DebugSectionLocal | undefined = step.locals.find((entry) => entry.name === name);
    if (local === undefined) {
      return {
        ok: false,
        error: `'${name}' is not visible in this frame (${step.locals.map((entry) => entry.name).join(", ") || "no locals"})`,
      };
    }
    const parsed = this.parseVariableValue(local, value.trim());
    if (parsed.error !== undefined) {
      return { ok: false, error: parsed.error };
    }
    const bytes = encodeScalarBytes(local, parsed.value!);
    if (bytes === undefined) {
      return { ok: false, error: `a '${local.type}' local is not a settable scalar` };
    }
    if (this.runner?.writeMemory === undefined) {
      return { ok: false, error: "this debuggee runner cannot write memory" };
    }
    const wrote = await this.runner.writeMemory(frame.base + local.slot, bytes);
    if (!wrote) {
      return { ok: false, error: "the debuggee refused the write" };
    }
    const after = (await this.runner.readMemory()) ?? undefined;
    if (after === undefined) {
      return { ok: true };
    }
    return { ok: true, display: decodeLocalValue(after, local, frame.base).display };
  }

  /**
   * The scalar a variable's value text spells, by the slot's own width and
   * rho type: a bool accepts true/false, an int a decimal integer, an i64
   * any integer, a float a decimal (an `f32` rounds). Anything else refuses
   * with the reason — the value the user typed must never be guessed at.
   */
  private parseVariableValue(local: DebugSectionLocal, text: string): { value?: number | bigint | boolean; error?: string } {
    const refuse = (why: string): { value?: never; error: string } => ({ error: `the value '${text}' is not ${why}` });
    switch (local.wasm) {
      case "i32":
        if (local.type === "bool") {
          if (text === "true") return { value: true };
          if (text === "false") return { value: false };
          return refuse("true or false");
        }
        if (!/^-?[0-9]+$/.test(text) || !Number.isSafeInteger(Number(text))) {
          return refuse("a whole number that fits an i32");
        }
        return { value: Number(text) };
      case "i64": {
        if (!/^-?[0-9]+$/.test(text)) return refuse("a whole number");
        try {
          return { value: BigInt(text) };
        } catch {
          return refuse("a whole number that fits an i64");
        }
      }
      case "f32":
      case "f64": {
        const value = Number(text);
        if (text.length === 0 || !Number.isFinite(value)) return refuse("a number");
        return { value };
      }
      default:
        return { error: `a '${local.type}' local is not a settable scalar (strings, collections and composites are read-only here)` };
    }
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
