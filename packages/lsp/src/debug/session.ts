/**
 * The rho debug session: the engine-facing core the DAP adapter (`rho-dap`,
 * VS Code) and the playground debugger both drive. One session debugs one
 * program: it compiles the source with the instrumented build
 * (`debug = "full"`), manages breakpoints by source line (per canonical
 * file when the launch carries the compiled set's source table), resumes
 * the debuggee (continue or one of the three step flavors), and answers
 * stack/variable questions from the module's `rho_debug` section and its
 * linear memory.
 *
 * The source table is the project law: when the injected compile reports
 * the composite and the files it loaded (the root project AND every
 * dependency whose rho source shipped), every breakpoint, stop position and
 * stack frame maps through the table to the canonical rho file and its own
 * line/column. A frame whose offset resolves into no disk-backed rho file —
 * a binary dependency's synthesized link surface, a site-less shadow entry
 * — reports opaque under an honest label, never a fabricated file or line.
 * A binary dependency stays opaque at the boundary: when its doors carry
 * scalars only, the consumer keeps the instruments (its own memory) and the
 * dependency instantiates against a core provider the debuggee builds — the
 * rho call site stops and steps over the door, and no stop ever lands
 * inside the dependency. When a door carries a heap value, the consumer
 * must join the link's shared memory (a dynamic-core module) and the
 * dynamic shape composes with the release build only — the launch degrades
 * to plain execution and says so.
 * A launch whose bytes carry no rho source at all (a compiled artifact) is
 * not a rho-source debugging session: `launchArtifact` succeeds with the
 * degradation named, arms nothing, and runs the module to completion.
 *
 * The debuggee itself is behind `DebuggeeRunner`: the Node adapter runs it
 * in a worker thread (`runner.ts`, the blocking step hook parks in
 * `Atomics.wait`); the playground runs it in its own page worker over the
 * same seam. This file is browser-safe in the strong sense — it imports
 * nothing from the compiler bundle. The instrumented compile is injected
 * (`DebugSessionOptions.compile`): the Node adapter passes the compiler's
 * own `compile` (the project shape a launched program needs), and the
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
import { SourceTable, type DebugSourceFile, type SourceLocation } from "./sources.js";

export { isSyntheticSourcePath, SourceTable } from "./sources.js";
export type { DebugSourceFile, SourceLocation } from "./sources.js";

/** What an injected compile answers for `launch`: the instrumented wasm,
 * or the compile's story as pre-formatted lines. */
export interface DebugCompileOutput {
  ok: boolean;
  /** The compile errors, one per line, when `ok` is false. */
  error?: string;
  /** The module when `ok` is true (instrumented, unless `degraded`). */
  wasm?: Uint8Array;
  /**
   * The compiled set's source table when the compile loaded rho sources: the
   * composite source the wasm's statement offsets address, plus every file
   * at its composite offset (the root file AND every dependency whose rho
   * source the compile pulled in). Without it a launch debugs one source —
   * the composite is the launched text itself.
   */
  sources?: DebugCompiledSources;
  /**
   * The launch's degradation, when the module cannot carry the step hook:
   * "no-source" for a compiled artifact launch (no rho source attached),
   * "no-instrument" for a launch whose binary dependencies' doors carry
   * heap values (the link's shared-memory law makes the consumer a
   * dynamic-core module, and that shape composes with the release build
   * only). The session runs the module to completion — plain execution,
   * breakpoints and stepping unavailable — and the launch result names the
   * reason.
   */
  degraded?: "no-source" | "no-instrument";
  /**
   * The degradation's precise cause, when `degraded` is set and the compile
   * knows it: the dependency and the door whose boundary values keep the
   * instruments off. The adapter states it where the client reads.
   */
  degradedDetail?: string;
  /**
   * The load chain a linked (binary-dependency) module instantiates
   * against: the shared heap's floor and every dependency's bytes under the
   * import key its doors bind. The debuggee builds the core instance and
   * instantiates the chain before the app. Present for BOTH linked shapes —
   * the debuggable one (scalar-only doors: the consumer keeps the
   * instruments and its own memory) and the degraded one (heap-carrying
   * doors: the consumer joins the release chain).
   */
  chain?: DebugLinkChain;
}

/** The compiled set's source facts. */
export interface DebugCompiledSources {
  /** The composite source the wasm's statement offsets address. */
  composite: string;
  /** Every loaded rho file at its composite offset, root first. */
  files: DebugSourceFile[];
}

/** One linked dependency of a degraded linked launch: the import key the
 * consumer's doors bind under, and the dependency's module bytes. */
export interface DebugLinkDependency {
  key: string;
  wasm: Uint8Array;
}

/** The chain a linked consumer instantiates against: the shared heap's
 * floor — above every module's relocated static pool — and the
 * dependencies. */
export interface DebugLinkChain {
  heapTop: number;
  deps: DebugLinkDependency[];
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
  /**
   * The path canonicalizer breakpoint lookups run through (the host's
   * filesystem law — the Node adapter realpaths so `/tmp` answers
   * `/private/tmp` on macOS). A client's breakpoint path and the table's
   * canonical path must reduce to one spelling for the match to happen;
   * without the hook, exact and forward-slash-normalized spellings match.
   */
  canonicalize?: (path: string) => string;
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
    /** The load chain a linked (binary-dependency) module instantiates
     * against — core instance, dependencies, app. */
    chain?: DebugLinkChain | undefined;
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
  /**
   * The launch's degradation when the module cannot carry the step hook:
   * "no-source" for a compiled artifact (no rho source attached),
   * "no-instrument" for a launch whose binary dependencies' doors carry
   * heap values (the link's shared-memory law makes the consumer a
   * dynamic-core module, and that shape composes with the release build
   * only). The session runs the module to completion — plain execution,
   * breakpoints cannot bind, stepping cannot stop — and the reason names
   * itself.
   */
  degraded?: "no-source" | "no-instrument";
  /** The degradation's precise cause (the dependency and door behind it). */
  degradedDetail?: string;
}

/** One breakpoint as the session reports it back: verified breakpoints
 * carry the line the site actually sits on (and the canonical file when the
 * request named one); a condition that does not parse, or a file the debug
 * build holds no rho source for, marks the breakpoint unverifiable and says
 * why. */
export interface SessionBreakpoint {
  verified: boolean;
  requestedLine: number;
  resolvedLine: number | undefined;
  /** The canonical file a file-named breakpoint resolved into. */
  file?: string;
  /** The condition text the breakpoint carries, when one was spelled. */
  condition?: string;
  /** The condition's parse refusal, when the condition cannot ever hit. */
  conditionError?: string;
  /** The honest refusal when the breakpoint cannot bind (no rho source for
   * the file, a source-less launch). */
  message?: string;
}

/** One rho stack frame as the session reports it: the canonical file and
 * 1-based line/column when the frame's offset resolves into a disk-backed
 * rho file of the compiled set; `opaque` carries the honest label when no
 * rho location exists (a frame inside a binary dependency's surface, or a
 * site-less shadow entry) — never a fabricated file or line. */
export interface SessionStackFrame {
  name: string;
  file?: string;
  line?: number;
  column?: number;
  /** The honest non-rho label: the synthesized surface's name, or the raw
   * composite offset when that is all the frame carries. */
  opaque?: string;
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
  /** The compiled set's source table, when the launch carried one (a
   * project compile). One source without it: the table maps nothing. */
  private table: SourceTable | undefined;
  /** A source-less artifact launch: run to completion, no rho stops. */
  private artifact: Uint8Array | undefined;
  /** The load chain a linked (binary-dependency) module instantiates
   * against, when the launch linked through doors. */
  private linkChain: DebugLinkChain | undefined;
  /** The live launch's degradation reason, when it degraded. */
  private degradedReason: "no-source" | "no-instrument" | undefined;
  /** The armed (frame, stmt) pairs, one bucket per source the client set
   * breakpoints in — the DAP law: a per-file upload replaces that file's
   * set and leaves every other file's alone. The composite bucket (the
   * empty name) holds the file-less and root-label entries. */
  private breakpoints = new Map<string, Map<number, ArmedBreakpoint>>();
  /** The condition text per bucket and line (the hit-time predicate). */
  private readonly conditions = new Map<string, Map<number, string>>();
  private stop = { frame: 0, stmt: 0 };
  /** The shadow call stack at the last park (innermost first, caller
   * entries): the stackTrace's outer frames. */
  private stopStack: DebugStackFrame[] = [];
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
   * compile) come back formatted, one per line. When the compile reports
   * the compiled set's sources, they build the session's source table —
   * breakpoints, stop positions and stack frames resolve to canonical
   * files; without them everything resolves against the launched text as
   * one composite.
   */
  async launch(source: string, path?: string): Promise<LaunchResult> {
    this.dispose();
    this.source = source;
    this.path = path;
    this.section = undefined;
    this.runner = undefined;
    this.compiledWasm = undefined;
    this.table = undefined;
    this.artifact = undefined;
    this.stopStack = [];
    this.linkChain = undefined;
    this.degradedReason = undefined;
    if (this.opts.compile === undefined) {
      return { ok: false, error: "the session has no compiler bound: pass DebugSessionOptions.compile or adopt a compiled module" };
    }
    const compiled = this.opts.compile(source, path);
    if (!compiled.ok || compiled.wasm === undefined) {
      return { ok: false, error: compiled.error ?? "the compile produced no module" };
    }
    if (compiled.sources !== undefined) {
      this.source = compiled.sources.composite;
    }
    if (compiled.degraded !== undefined) {
      // The module cannot carry the step hook (no rho source attached, or
      // the heap-carrying doors' linked shape): the launch succeeds as a
      // plain-execution session and names the reason.
      this.artifact = compiled.wasm;
      this.linkChain = compiled.chain;
      this.degradedReason = compiled.degraded;
      if (compiled.sources !== undefined) {
        this.table = SourceTable.build(compiled.sources.files);
      }
      return {
        ok: true,
        degraded: compiled.degraded,
        ...(compiled.degradedDetail !== undefined ? { degradedDetail: compiled.degradedDetail } : {}),
      };
    }
    const result = this.adopt(compiled.wasm, this.source, path);
    if (compiled.sources !== undefined) {
      this.table = SourceTable.build(compiled.sources.files);
    }
    // A linked launch whose doors carry scalars only: the consumer keeps
    // the instruments and its own memory, and the dependencies instantiate
    // against a core provider the debuggee builds — the chain rides the
    // start like the degraded shape's does.
    if (compiled.chain !== undefined) {
      this.linkChain = compiled.chain;
    }
    return result;
  }

  /**
   * Launch a compiled artifact (a `.wasm` a previous build produced): a
   * source-less session. The launch succeeds — the artifact runs to
   * completion untouched — and the result says the session is NOT a
   * rho-source debugging session: no breakpoints can bind, no step can
   * stop, so the adapter degrades to plain execution instead of offering
   * breakpoints that cannot fire. Self-describing prebuilt debug
   * information is not part of this law: an artifact is always degraded.
   */
  launchArtifact(wasm: Uint8Array): LaunchResult {
    this.dispose();
    this.source = "";
    this.path = undefined;
    this.section = undefined;
    this.runner = undefined;
    this.compiledWasm = undefined;
    this.table = undefined;
    this.artifact = wasm;
    this.linkChain = undefined;
    this.degradedReason = "no-source";
    this.stopStack = [];
    this.breakpoints.clear();
    this.conditions.clear();
    return { ok: true, degraded: "no-source" };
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
    this.table = undefined;
    this.artifact = undefined;
    this.linkChain = undefined;
    this.degradedReason = undefined;
    this.stopStack = [];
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
   * The 1-based line's breakpoint verdict, against the composite source:
   * verified when a statement site covers the line, with the line the site
   * actually starts on. (The composite-line law — the playground's shape;
   * the DAP layer names files and goes through `setBreakpoints`'s file law.)
   */
  resolveBreakpoint(line: number): SessionBreakpoint {
    if (this.section === undefined) return { verified: false, requestedLine: line, resolvedLine: undefined };
    for (const frame of this.section.frames) {
      for (const step of frame.steps) {
        if (stepCoversLine(step, this.source, line)) {
          const pos = offsetToPosition(this.source, step.start);
          // The verdict names the file the site really sits in — the root
          // file's spelling when the composite is the launched text alone,
          // the canonical owner when the compiled set spans files.
          const located = this.table?.locate(step.start);
          return {
            verified: true,
            requestedLine: line,
            resolvedLine: pos.line,
            ...(located !== undefined ? { file: located.file } : this.path !== undefined ? { file: this.path } : {}),
          };
        }
      }
    }
    return { verified: false, requestedLine: line, resolvedLine: undefined };
  }

  /**
   * The breakpoint verdict for one entry. A file-less entry resolves by
   * composite line (the launched text, or the project composite); an entry
   * naming a file resolves by canonical file and per-file line — the file
   * must be one the launch's compile actually loaded rho source for. A
   * source-less (artifact) launch verifies nothing: there is no rho source
   * for a breakpoint to bind to, and the honest answer says so.
   */
  private resolveEntry(entry: { file?: string; line: number; condition?: string }): SessionBreakpoint {
    if (this.artifact !== undefined) {
      const why =
        this.degradedReason === "no-instrument"
          ? "this launch links binary dependencies — the instrumented build is unavailable for linked modules"
          : "this launch carries no rho source (a compiled artifact)";
      return {
        verified: false,
        requestedLine: entry.line,
        resolvedLine: undefined,
        message: `${why}: breakpoints cannot bind — the session runs the module to completion`,
      };
    }
    if (this.section === undefined) {
      // The set landed before any launch: no compiled section exists to
      // resolve against. Every line answers unverified and the client
      // re-sends after the launch (the DAP configuration law).
      return {
        verified: false,
        requestedLine: entry.line,
        resolvedLine: undefined,
        message: "no program is launched in this session yet — breakpoints arm after the launch, when the compiled set exists",
      };
    }
    if (entry.file === undefined || this.samePath(entry.file, this.path)) {
      // No file named, or the launched file's own label echoed back: the
      // composite law — the launched text, or the project composite whose
      // head the root file is.
      return this.attachCondition(entry, this.resolveBreakpoint(entry.line));
    }
    const file = this.lookupTableFile(entry.file);
    if (file === undefined) {
      return {
        verified: false,
        requestedLine: entry.line,
        resolvedLine: undefined,
        message: `'${entry.file}' carries no rho source in this launch's compiled set — breakpoints bind only where rho source was compiled`,
      };
    }
    if (file.synthetic === true) {
      return {
        verified: false,
        requestedLine: entry.line,
        resolvedLine: undefined,
        message: `'${file.path}' is a synthesized surface (a binary dependency's link surface), not rho source — breakpoints cannot bind here`,
      };
    }
    return this.attachCondition(entry, this.resolveInFile(file, entry.line));
  }

  /** The verdict with the entry's condition text attached (the hit-time
   * predicate rides every verdict, verified or not). */
  private attachCondition(entry: { condition?: string }, verdict: SessionBreakpoint): SessionBreakpoint {
    return { ...verdict, ...(entry.condition !== undefined ? { condition: entry.condition } : {}) };
  }

  /** The table file a breakpoint path names, through the session's
   * canonicalizer (the host's filesystem law). */
  private lookupTableFile(path: string): DebugSourceFile | undefined {
    const table = this.table;
    if (table === undefined) return undefined;
    const direct = table.fileFor(path);
    if (direct !== undefined) return direct;
    const canonical = this.opts.canonicalize?.(path) ?? path;
    return table.fileFor(canonical);
  }

  /** Whether two spellings name one file: exact, forward-slash-normalized,
   * or through the session's canonicalizer. */
  private samePath(a: string, b: string | undefined): boolean {
    if (b === undefined) return false;
    if (a === b) return true;
    if (a.split("\\").join("/") === b.split("\\").join("/")) return true;
    const can = this.opts.canonicalize;
    return can !== undefined ? can(a) === can(b) : false;
  }

  /** The per-file line's verdict: verified when a statement site's head
   * starts on that line of THAT file, with the file's own line. */
  private resolveInFile(file: DebugSourceFile, line: number): SessionBreakpoint {
    for (const frame of this.section?.frames ?? []) {
      for (const step of frame.steps) {
        const local = step.start - file.base;
        if (local < 0 || local >= file.source.length) continue;
        const pos = offsetToPosition(file.source, local);
        if (pos.line === line) {
          return { verified: true, requestedLine: line, resolvedLine: pos.line, file: file.path };
        }
      }
    }
    return { verified: false, requestedLine: line, resolvedLine: undefined, file: file.path };
  }

  /**
   * The armed (frame, stmt) pair a verified breakpoint binds to — the same
   * walk its verdict ran. The law follows the ENTRY's shape, not the
   * verdict's `file` field (the composite verdict names the launched file
   * even when no table stands): an entry that named a file OTHER than the
   * launched one walks that table file's own lines; every other entry —
   * file-less, or the launched file's own label — walks the composite.
   */
  private pairFor(entryFile: string | undefined, resolvedLine: number): ArmedBreakpoint | undefined {
    if (entryFile !== undefined && !this.samePath(entryFile, this.path)) {
      const tableFile = this.lookupTableFile(entryFile);
      if (tableFile === undefined) return undefined;
      for (const frame of this.section?.frames ?? []) {
        for (const step of frame.steps) {
          const local = step.start - tableFile.base;
          if (local < 0 || local >= tableFile.source.length) continue;
          const pos = offsetToPosition(tableFile.source, local);
          if (pos.line === resolvedLine) return { frame: frame.id, stmt: step.stmt };
        }
      }
      return undefined;
    }
    for (const frame of this.section?.frames ?? []) {
      for (const step of frame.steps) {
        if (stepCoversLine(step, this.source, resolvedLine)) return { frame: frame.id, stmt: step.stmt };
      }
    }
    return undefined;
  }

  /** The composite bucket's name: file-less entries and the launched
   * file's own label arm here. */
  private static readonly COMPOSITE_BUCKET = "";

  /**
   * Install the breakpoints (replacing the previous set) and report them.
   * Each entry is a plain line (the composite law), a `{ line, condition }`
   * or a `{ file, line, condition }` (the canonical-file law the DAP
   * client's per-file setBreakpoints speaks). The condition is checked at
   * hit time over the stopped frame's spilled locals, and a condition that
   * does not parse marks the breakpoint unverifiable (it can never hit, so
   * arming it would be a lie).
   */
  setBreakpoints(entries: Array<number | { file?: string; line: number; condition?: string }>, file?: string): SessionBreakpoint[] {
    const normalized: Array<{ file?: string; line: number; condition?: string }> = entries.map((entry) =>
      typeof entry === "number" ? { line: entry } : entry,
    );
    // The upload replaces the named sources' sets — and only theirs: a
    // second file's breakpoints survive untouched (the DAP per-file law).
    // An empty upload names the source the request carries (the composite
    // when none does): that source's set clears, the rest stand.
    const buckets =
      normalized.length > 0
        ? new Set(normalized.map((entry) => this.bucketOf(entry.file)))
        : new Set([this.bucketOf(file)]);
    for (const bucket of buckets) {
      this.breakpoints.delete(bucket);
      this.conditions.delete(bucket);
    }
    const resolved = normalized.map((entry) => {
      if (entry.condition !== undefined) {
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
      }
      return this.resolveEntry(entry);
    });
    for (let i = 0; i < resolved.length; i++) {
      const bp = resolved[i]!;
      if (!bp.verified || bp.resolvedLine === undefined) continue;
      const entry = normalized[i]!;
      const bucket = this.bucketOf(entry.file);
      const pair = this.pairFor(entry.file, bp.resolvedLine);
      if (pair !== undefined) {
        let lines = this.breakpoints.get(bucket);
        if (lines === undefined) {
          lines = new Map();
          this.breakpoints.set(bucket, lines);
        }
        lines.set(bp.requestedLine, pair);
        if (entry.condition !== undefined) {
          let condLines = this.conditions.get(bucket);
          if (condLines === undefined) {
            condLines = new Map();
            this.conditions.set(bucket, condLines);
          }
          condLines.set(bp.requestedLine, entry.condition);
        }
      }
    }
    return resolved;
  }

  /** The bucket a breakpoint entry belongs under: the file's own label,
   * or the composite bucket for a file-less entry and for the launched
   * file's label echoed back (both resolve by the composite law). */
  private bucketOf(file: string | undefined): string {
    return file === undefined || this.samePath(file, this.path) ? DebugSession.COMPOSITE_BUCKET : file;
  }

  private armedList(): ArmedBreakpoint[] {
    const armed: ArmedBreakpoint[] = [];
    for (const lines of this.breakpoints.values()) {
      for (const pair of lines.values()) armed.push(pair);
    }
    return armed;
  }

  /** Start the debuggee: instantiate and run `main()` under the armed
   * breakpoints. The stopped/exited callbacks fire as the run goes.
   * `input`, when given, is the program's whole stdin (one chunk, then end
   * of input). A source-less (artifact) launch runs the artifact bare: no
   * breakpoints arm, entry never stops — plain execution, as the
   * degradation promised. */
  start(stopOnEntry = false, input?: Uint8Array): void {
    const wasm = this.artifact ?? this.compiledWasm;
    if (this.artifact === undefined && this.section === undefined) return;
    if (wasm === undefined || this.disposed) return;
    this.stopped = false;
    this.exited = false;
    const runner = this.makeRunner();
    this.runner = runner;
    const degraded = this.artifact !== undefined;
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
    runner.start({
      wasm,
      breakpoints: degraded ? [] : this.armedList(),
      stopOnEntry: degraded ? false : stopOnEntry,
      ...(this.linkChain !== undefined ? { chain: this.linkChain } : {}),
      ...(input !== undefined ? { input } : {}),
    });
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
    this.stopStack = ev.stack ?? [];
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
    for (const [bucket, lines] of this.breakpoints) {
      for (const [line, pair] of lines) {
        if (pair.frame === frame && pair.stmt === stmt) {
          return this.conditions.get(bucket)?.get(line);
        }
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

  /** The stopped position: 1-based line/column of the statement's head,
   * with the canonical file when the source table resolves the offset into
   * a disk-backed rho file. A stop whose offset the compiled set cannot own
   * falls back to the composite position and carries no file. */
  get stoppedPosition(): { file?: string; line: number; column: number; functionName: string } | undefined {
    const frame = this.currentFrame;
    const step = this.currentStep;
    if (frame === undefined || step === undefined) return undefined;
    const located = this.table?.locate(step.start);
    if (located === undefined || located.synthetic === true) {
      const pos = offsetToPosition(this.source, step.start);
      return { line: pos.line, column: pos.column, functionName: frame.name };
    }
    return { file: located.file, line: located.line, column: located.column, functionName: frame.name };
  }

  /**
   * The whole rho stack at the live stop, innermost first: the stopped
   * statement's frame, then the shadow call stack's caller entries — each
   * at its call site. Every frame maps through the source table; a frame
   * whose offset resolves into no disk-backed rho file (a binary
   * dependency's synthesized surface, a site-less shadow entry) reports
   * opaque under its honest label — never a fabricated file or line.
   */
  stackFrames(): SessionStackFrame[] {
    const frames: SessionStackFrame[] = [];
    const frame = this.currentFrame;
    const step = this.currentStep;
    if (frame !== undefined && step !== undefined) {
      frames.push(this.frameView(frame.name, step.start));
    }
    for (const entry of this.stopStack) {
      frames.push(this.frameView(entry.name.length > 0 ? entry.name : "?", entry.offset));
    }
    return frames;
  }

  /** One frame's view: the canonical location when the table owns the
   * offset, the composite position when no table stands (the single-source
   * law), the honest opaque label when a table exists but no disk-backed
   * rho file owns the offset. */
  private frameView(name: string, offset: number): SessionStackFrame {
    const table = this.table;
    if (table === undefined) {
      const pos = offsetToPosition(this.source, offset);
      return this.path !== undefined
        ? { name, file: this.path, line: pos.line, column: pos.column }
        : { name, line: pos.line, column: pos.column };
    }
    const located = table.locate(offset);
    if (located !== undefined && located.synthetic !== true) {
      return { name, file: located.file, line: located.line, column: located.column };
    }
    return {
      name,
      ...(located?.synthetic === true
        ? { opaque: located.file }
        : offset > 0
          ? { opaque: `composite offset ${offset}` }
          : {}),
    };
  }

  /** Whether the debuggee has exited. */
  get hasExited(): boolean {
    return this.exited;
  }

  /** Whether a stop is live. */
  get isStopped(): boolean {
    return this.stopped;
  }

  /** Whether this session launched a source-less artifact — the
   * degradation tier: plain execution to completion, no rho stops, no
   * breakpoints. */
  get isSourceLess(): boolean {
    return this.artifact !== undefined;
  }

  /** The program source the session compiled: the composite when the
   * launch carried the compiled set (every loaded file after a newline),
   * the launched text otherwise. Empty for a source-less artifact launch. */
  get programSource(): string {
    return this.source;
  }

  /** The display path the session compiled with. */
  get programPath(): string | undefined {
    return this.path;
  }

  /** The compiled set's source table, when the launch carried one — the
   * canonical file list the DAP layer's breakpoint law echoes. */
  get sources(): SourceTable | undefined {
    return this.table;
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
