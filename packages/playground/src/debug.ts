/**
 * The playground debugger: gutter breakpoints, a call-stack/locals panel,
 * and a debuggee in a page worker, all driven through the same
 * `DebugSession` the rho-dap adapter (VS Code) drives.
 *
 * Integration shape, on the record. The session (`@play-rho/lsp/debug-session`)
 * is the shared driver — breakpoint resolution against the `rho_debug`
 * statement tables, the resume state machine, the locals decoding — so the
 * playground and VS Code cannot drift apart on the semantics. What differs
 * is the transport under it, and honestly so:
 *
 * - The Node adapter (rho-dap) blocks its worker thread in `Atomics.wait`
 *   on a SharedArrayBuffer and wakes it with resume commands.
 * - The playground's debuggee is a web worker, and a browser has exactly
 *   one way to park a thread that wasm called synchronously: the step hook
 *   blocks in `Atomics.wait` too. The control channel is therefore the same
 *   SAB cell law the Node pair spells (`runner.ts` / `debugWorker.ts`: CMD,
 *   ARG0, ARG1, SEQ, RES_SEQ, RES_LEN, ERR, payload region), with one
 *   browser-shaped addition: the page thread may not `Atomics.wait`, so the
 *   "re-arm breakpoints and resume" pair rides ONE command (`CMD_ARM_RESUME`,
 *   breakpoints JSON in the payload, the mode in ARG0) instead of the Node
 *   pair's two-phase arm-then-wake — no blocking ack is ever needed. The
 *   remaining command (`CMD_READ_MEMORY`) acknowledges through RES_SEQ like
 *   its Node twin, polled from the page instead of waited on.
 * - This is not a full DAP-over-postMessage: the page talks to the session
 *   directly (its methods and callbacks), which is strictly smaller than a
 *   protocol layer and keeps the DAP surface where it belongs — the VS Code
 *   transport. The panel is a view over `DebugSession`, not a DAP client.
 *
 * The worker file itself is the page's (`site/src/assets/debug-worker.ts`),
 * handed in as a factory — the same bundling law as the plain run worker
 * (`run-worker.ts`), where the bundler owns the URL. Everything here is
 * browser DOM + the SAB: no Node APIs, mirroring the package's charter.
 *
 * Parking needs `SharedArrayBuffer`, which browsers only expose to a
 * cross-origin-isolated page (COOP/COEP response headers; meta tags do not
 * count in Chromium). A page served without them disables the debugger —
 * the honest message names the requirement — and every other playground
 * path runs exactly as before.
 */

import { Decoration, EditorView, GutterMarker, gutter, type DecorationSet } from "@codemirror/view";
import { StateEffect, StateField, type Extension } from "@codemirror/state";
import {
  DebugSession,
  type DebuggeeRunner,
  type DebugStackFrame,
  type ResumeMode,
} from "@play-rho/lsp/debug-session";

/** The session's resume spellings, re-exported for a page that names them
 * (the facade's `resume` takes one). */
export type { ResumeMode };

/** The debuggee worker factory the page supplies (the bundler owns the URL). */
export type DebugWorkerFactory = () => Worker;

// ---- The control channel (the Node pair's SAB cell law) ----

/** The payload region's offset in the SAB, and its byte capacity. */
const PAYLOAD_OFFSET = 16;
const PAYLOAD_BYTES = 4 * 1024 * 1024;

/** The cells, by index (see `runner.ts` in @play-rho/lsp — one law, two hosts). */
const CMD = 0;
const ARG0 = 1;
const ARG1 = 2;
const SEQ = 3;
const RES_SEQ = 4;
const RES_LEN = 5;
const ERR = 6;

/** Resume codes — the Node pair's, so the two workers read alike. */
const MODE_CODES: Record<ResumeMode, number> = { run: 1, stepOver: 2, stepIn: 3, stepOut: 4 };

/** Read memory (the parked worker copies its linear memory into the payload). */
const CMD_READ_MEMORY = 5;
/** Arm the payload's breakpoints, then resume with the mode in ARG0 — the
 * browser-shaped command (see the module comment). */
const CMD_ARM_RESUME = 7;

export interface BrowserDebugRunnerOptions {
  /** The debuggee worker factory (the site's `debug-worker.ts` chunk). */
  makeWorker: DebugWorkerFactory;
  /** The ack poll interval, ms (the page thread may not `Atomics.wait`). */
  pollMs?: number;
  /** How long a memory read waits for the parked worker before giving up. */
  ackTimeoutMs?: number;
}

/** The runner's stopped event: the park, with the shadow call stack. */
export interface BrowserStopEvent {
  frame: number;
  stmt: number;
  stack?: DebugStackFrame[];
}

/** The runner's exit event: the status, and what the heap looked like. */
export interface BrowserExitEvent {
  exit: number;
  error?: string;
  live?: number;
  /** `main()`'s return, as text (a bigint rides its own spelling). */
  value?: string;
}

/**
 * The browser `DebuggeeRunner`: one web worker per start, the SAB control
 * channel between them, the stop/output/exit flow over postMessage. The
 * same seam `WorkerRunner` fills for rho-dap.
 */
export class BrowserDebugRunner implements DebuggeeRunner {
  private readonly makeWorker: DebugWorkerFactory;
  private readonly pollMs: number;
  private readonly ackTimeoutMs: number;
  private sab: SharedArrayBuffer | undefined;
  private cells: Int32Array | undefined;
  private worker: Worker | undefined;
  private seq = 0;
  private stopCb: ((ev: BrowserStopEvent) => void) | undefined;
  private exitCb: ((ev: BrowserExitEvent) => void) | undefined;
  private outputCb: ((text: string) => void) | undefined;
  private lastExit: BrowserExitEvent | undefined;

  constructor(options: BrowserDebugRunnerOptions) {
    this.makeWorker = options.makeWorker;
    this.pollMs = options.pollMs ?? 5;
    this.ackTimeoutMs = options.ackTimeoutMs ?? 5000;
  }

  start(opts: {
    wasm: Uint8Array;
    breakpoints: { frame: number; stmt: number }[];
    stopOnEntry: boolean;
    input?: Uint8Array | undefined;
  }): void {
    this.disposeWorker();
    this.lastExit = undefined;
    this.sab = new SharedArrayBuffer(PAYLOAD_OFFSET + PAYLOAD_BYTES);
    this.cells = new Int32Array(this.sab);
    this.worker = this.makeWorker();
    this.worker.onmessage = (event: MessageEvent<Record<string, unknown>>) => {
      const msg = event.data;
      if (msg.type === "stopped") {
        this.stopCb?.({
          frame: msg.frame as number,
          stmt: msg.stmt as number,
          ...(Array.isArray(msg.stack) ? { stack: msg.stack as DebugStackFrame[] } : {}),
        });
      } else if (msg.type === "output") {
        this.outputCb?.(msg.text as string);
      } else if (msg.type === "armFailed") {
        // The debuggee refused the last arm-and-resume (the breakpoints
        // payload did not decode): the run keeps waiting in its park, and
        // the visitor should know why their new breakpoint did not apply.
        console.warn(`the debuggee did not arm the fresh breakpoint set: ${msg.text as string}`);
      } else if (msg.type === "exited") {
        this.lastExit = {
          exit: msg.exit as number,
          ...(msg.error !== undefined ? { error: msg.error as string } : {}),
          ...(msg.live !== undefined ? { live: msg.live as number } : {}),
          ...(msg.value !== undefined ? { value: msg.value as string } : {}),
        };
        this.exitCb?.(this.lastExit);
      }
    };
    this.worker.onerror = (event) => {
      // The worker script itself failed (a missing chunk, a throw outside
      // the run): report the exit the run never did, once — with the
      // engine's own words, which locate the failure honestly.
      event.preventDefault();
      if (this.lastExit === undefined) {
        const reason = (event as ErrorEvent).message || "the debuggee worker failed to start";
        this.lastExit = { exit: 1, error: reason };
        this.exitCb?.(this.lastExit);
      }
    };
    this.worker.postMessage({
      type: "start",
      sab: this.sab,
      wasm: opts.wasm,
      breakpoints: opts.breakpoints,
      stopOnEntry: opts.stopOnEntry,
      ...(opts.input !== undefined ? { input: opts.input } : {}),
    });
  }

  resume(mode: ResumeMode, breakpoints: { frame: number; stmt: number }[]): void {
    const cells = this.cells;
    if (cells === undefined || this.sab === undefined) return;
    // The payload carries the fresh breakpoint set; the mode rides ARG0.
    // One atomic command, so no blocking ack is needed (the page thread
    // could not block anyway) — see the module comment.
    const payload = new TextEncoder().encode(JSON.stringify(breakpoints));
    if (payload.length > PAYLOAD_BYTES) throw new Error("too many breakpoints for the control channel");
    new Uint8Array(this.sab, PAYLOAD_OFFSET, payload.length).set(payload);
    Atomics.store(cells, ARG0, MODE_CODES[mode]);
    Atomics.store(cells, ARG1, payload.length);
    Atomics.store(cells, SEQ, ++this.seq);
    Atomics.store(cells, CMD, CMD_ARM_RESUME);
    Atomics.notify(cells, CMD);
  }

  async readMemory(): Promise<Uint8Array | undefined> {
    const cells = this.cells;
    if (cells === undefined || this.sab === undefined) return undefined;
    const seq = ++this.seq;
    Atomics.store(cells, ARG0, 0);
    Atomics.store(cells, ARG1, -1); // the whole memory
    Atomics.store(cells, SEQ, seq);
    Atomics.store(cells, CMD, CMD_READ_MEMORY);
    Atomics.notify(cells, CMD);
    try {
      await this.waitAck(seq);
    } catch {
      return undefined;
    }
    if (Atomics.load(cells, ERR) === 1) return undefined;
    const len = Atomics.load(cells, RES_LEN);
    return new Uint8Array(this.sab.slice(PAYLOAD_OFFSET, PAYLOAD_OFFSET + len));
  }

  /** Poll RES_SEQ until the parked worker completes `seq` — the page thread
   * may not `Atomics.wait`, so the Node pair's futex sleep becomes a timer
   * poll (the debuggee is parked for the whole wait, and a human-scale
   * interval costs nothing). */
  private waitAck(seq: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const cells = this.cells!;
      const deadline = Date.now() + this.ackTimeoutMs;
      const tick = (): void => {
        if (Atomics.load(cells, RES_SEQ) === seq) {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error("the debuggee stopped answering the control channel"));
          return;
        }
        setTimeout(tick, this.pollMs);
      };
      tick();
    });
  }

  onStopped(cb: (ev: BrowserStopEvent) => void): void {
    this.stopCb = cb;
  }

  onOutput(cb: (text: string) => void): void {
    this.outputCb = cb;
  }

  onExited(cb: (ev: BrowserExitEvent) => void): void {
    this.exitCb = cb;
    if (this.lastExit !== undefined) cb(this.lastExit);
  }

  dispose(): void {
    this.disposeWorker();
    this.sab = undefined;
    this.cells = undefined;
  }

  private disposeWorker(): void {
    this.worker?.terminate();
    this.worker = undefined;
  }
}

// ---- The editor side: the gutter and the stopped line ----

/** Replace the breakpoint set (doc positions, one per marked line). */
const SetBreakpoints = StateEffect.define<readonly number[]>();

/** Move the stopped-line highlight (a doc position) or clear it (null). */
const SetStopLine = StateEffect.define<number | null>();

/** The dot the gutter carries for a marked line. */
class BreakpointMarker extends GutterMarker {
  toDOM(): HTMLElement {
    const dot = document.createElement("span");
    dot.className = "cm-debug-dot";
    dot.setAttribute("aria-hidden", "true");
    return dot;
  }
}

const breakpointMarker = new BreakpointMarker();

/**
 * The breakpoint positions, one per marked line (kept at the line's start
 * so a change map relocates them with their lines). The debugger mirrors
 * them into its per-file model on every read, so this field stays the
 * editor-side truth while a document is being edited.
 */
const breakpointsField = StateField.define<readonly number[]>({
  create: () => [],
  update(value, tr) {
    let next = tr.docChanged ? value.map((p) => tr.changes.mapPos(p, -1)) : value;
    for (const effect of tr.effects) {
      if (effect.is(SetBreakpoints)) next = [...effect.value];
    }
    return next;
  },
});

/** The stopped statement's line wash, at most one at a time. */
const stopLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(SetStopLine)) {
        const pos = effect.value;
        next =
          pos === null
            ? Decoration.none
            : Decoration.set([Decoration.line({ class: "rho-debug-stop-line" }).range(pos)]);
      }
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export interface DebugGutter {
  /** The extensions: the gutter itself plus the stopped-line field. */
  extension: Extension;
  /** Show `lines` (1-based) as breakpoints; replaces the previous set. */
  show(lines: readonly number[]): void;
  /** The marked lines, 1-based, after every change map since the last write. */
  lines(): number[];
  /** Highlight the stopped line; undefined clears the wash. */
  showStopLine(line: number | undefined): void;
  /** Register the toggle callback (the gutter's mousedown path). */
  onToggle(cb: (line: number) => void): void;
}

/**
 * The breakpoint gutter: a dot per marked line, click to toggle, plus the
 * stopped-line wash. The extensions join the editor's late-extension batch
 * (the site composes them with the language services), so enabling the
 * debugger is data, never a reconfigure. With no markers set the gutter is
 * an empty column — the ordinary editor, byte for byte.
 */
export function debugGutter(view: EditorView): DebugGutter {
  let toggleCb: ((line: number) => void) | undefined;

  const gutterExtension = gutter({
    class: "cm-debug-gutter",
    lineMarker(_view, line) {
      for (const pos of view.state.field(breakpointsField)) {
        if (pos >= line.from && pos <= line.to) return breakpointMarker;
      }
      return null;
    },
    // The gutter re-renders its markers only when told they may have
    // changed: the breakpoints field's identity moves on every toggle and
    // every change-mapped edit, which is exactly the signal.
    lineMarkerChange(update) {
      return update.startState.field(breakpointsField) !== update.state.field(breakpointsField);
    },
    domEventHandlers: {
      mousedown(_view, line, event) {
        event.preventDefault();
        toggleCb?.(view.state.doc.lineAt(line.from).number);
        return true;
      },
    },
  });

  const dispatchBreakpoints = (lines: readonly number[]): void => {
    const doc = view.state.doc;
    const positions = lines
      .filter((line) => line >= 1 && line <= doc.lines)
      .map((line) => doc.line(line).from);
    view.dispatch({ effects: SetBreakpoints.of(positions) });
  };

  return {
    extension: [breakpointsField, stopLineField, gutterExtension],
    show: dispatchBreakpoints,
    lines() {
      const doc = view.state.doc;
      return view.state.field(breakpointsField).map((pos) => doc.lineAt(pos).number);
    },
    showStopLine(line) {
      view.dispatch({
        effects: SetStopLine.of(line === undefined ? null : view.state.doc.line(Math.min(Math.max(1, line), view.state.doc.lines)).from),
      });
    },
    onToggle(cb) {
      toggleCb = cb;
    },
  };
}

// ---- The composite mapping: tab lines <-> composite lines ----

/** One module of the compiled project, as the mapper needs it. */
export interface CompositeModuleInfo {
  path: string;
  /** Offset of the module's first character in the composite source. */
  base: number;
  source: string;
}

export interface CompositeMapper {
  /** The composite line of `line` in `file` (undefined when the file is not
   * part of the project or the line is out of range). */
  toCompositeLine(file: string, line: number): number | undefined;
  /** The file and its 1-based line/column for a composite offset — the
   * inverse path a stop takes back to the editor. */
  locate(offset: number): { file: string; line: number; column: number } | undefined;
}

/** Line-start offsets of `source`, shared by both mapping directions. */
function lineStarts(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

/** The greatest index whose start is <= offset (binary search). */
function lineIndexOf(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * The mapper over one compiled project: the root file is the composite's
 * head (its lines are the composite's), each imported module sits at its
 * `base` offset — the facts the compiler records in `ProjectModuleInfo`.
 */
export function compositeMapper(modules: readonly CompositeModuleInfo[]): CompositeMapper {
  const composite = modules.map((m) => m.source).join("\n");
  const compositeStarts = lineStarts(composite);
  const byPath = new Map(modules.map((m) => [m.path, m]));
  return {
    toCompositeLine(file, line) {
      const module = byPath.get(file);
      if (module === undefined) return undefined;
      const starts = lineStarts(module.source);
      if (line < 1 || line > starts.length) return undefined;
      const offset = module.base + starts[line - 1]!;
      return lineIndexOf(compositeStarts, offset) + 1;
    },
    locate(offset) {
      if (offset < 0 || offset > composite.length) return undefined;
      let owner = modules[0]!;
      for (const module of modules) {
        if (module.base <= offset && module.base >= owner.base) owner = module;
      }
      const local = offset - owner.base;
      const starts = lineStarts(owner.source);
      const index = lineIndexOf(starts, local);
      return {
        file: owner.path,
        line: index + 1,
        column: local - starts[index]! + 1,
      };
    },
  };
}

// ---- The debugger facade the page engine drives ----

/** The panel's labels and status lines, in the page's language. */
export interface DebuggerStrings {
  /** The stop row's text: paused at `fn` (line:col). */
  pausedAt: (fn: string, line: number, col: number) => string;
  running: string;
  finished: (exit: number) => string;
  failed: (error: string) => string;
  stoppedByVisitor: string;
  timedOut: (seconds: number) => string;
  stackHeading: string;
  localsHeading: string;
  continue: string;
  stepOver: string;
  stepIn: string;
  stepOut: string;
  stop: string;
  /** A breakpoint line with no statement start (never arms). */
  unverifiedNote: (count: number) => string;
}

/** What the compile hook (the page engine) hands back for a debug run. */
export interface DebugCompileOutcome {
  ok: boolean;
  wasm?: Uint8Array;
  /** The composite source the wasm's statement offsets address. */
  composite?: string;
  /** The project's modules (at least the root), for the line mapping. */
  modules?: readonly CompositeModuleInfo[];
}

/** The editor surface the debugger touches (the site's Editor, structurally). */
export interface DebuggerEditor {
  view: EditorView;
  revealRange(start: number, end: number): void;
}

export interface PlaygroundDebuggerOptions {
  editor: DebuggerEditor;
  gutter: DebugGutter;
  panel: HTMLElement;
  makeWorker: DebugWorkerFactory | undefined;
  /** The run's total budget, ms — suspended while the debuggee is parked. */
  limitMs: number;
  /** The page engine's instrumented compile (the whole project, std layer in). */
  compileDebug: () => Promise<DebugCompileOutcome>;
  /** The program's stdin bytes, as the plain run serves them. */
  stdin?: () => Uint8Array | undefined;
  /** Switch the editor to `file` and land the caret on `line` (a stop in
   * another tab). The engine owns the tabs; the debugger only asks. */
  showFile?: (file: string, line: number) => void;
  /** The debuggee parked (a breakpoint or a step): the engine may open the
   * Debugger tab. Fires before `onFinished` (which fires at the END of the
   * run, exit included). */
  onStop?: () => void;
  /** The run finished (exit, visitor stop, watchdog, or failure): the
   * engine renders the Output tab's result from it. */
  onFinished: (result: DebugFinishedResult) => void;
  /** Output chunks as they print (the Output tab streams like a plain run). */
  onOutput?: (text: string) => void;
  /** The active tab's name, and the status-line channel for notes. */
  activeFile: () => string;
  flash: (text: string) => void;
  strings: DebuggerStrings;
}

/** The honest outcome one debug run ended with (the engine's Output shape). */
export interface DebugFinishedResult {
  ok: boolean;
  value?: string;
  printed?: string;
  runtimeError?: string;
  timedOut?: boolean;
  liveObjects?: number;
  /** The running time actually spent (parked time excluded — a park
   * suspends the budget, and the same law governs the reported time). */
  runMs?: number;
}

/** The debugger's phase, as the engine and the tests read it. */
export type DebugPhase = "off" | "idle" | "running" | "stopped" | "exited";

export interface DebugPanelState {
  on: boolean;
  phase: DebugPhase;
  breakpoints: Record<string, number[]>;
  stop?: { file: string; line: number; column: number; functionName: string };
  stack: Array<{ name: string; file?: string; line?: number; column?: number }>;
  locals: Array<{ name: string; display: string }>;
  printed: string;
}

/**
 * The playground debugger over one editor. Owns the per-file breakpoint
 * model, the debug session (adopt -> breakpoints -> run), the watchdog that
 * suspends while the debuggee is parked, and the panel.
 */
export function attachPlaygroundDebugger(options: PlaygroundDebuggerOptions) {
  let on = false;
  let phase: DebugPhase = "off";
  /** The breakpoint lines per tab; the gutter mirrors the active tab's set. */
  const byFile = new Map<string, Set<number>>();
  let mapper: CompositeMapper | undefined;
  let session: DebugSession | undefined;
  let runner: BrowserDebugRunner | undefined;
  let printed = "";
  let stopInfo: DebugPanelState["stop"];
  let stackRows: DebugPanelState["stack"] = [];
  let localsRows: DebugPanelState["locals"] = [];
  let latestRun = 0;
  /** Running milliseconds spent so far in the live run (parked time
   * excluded) — the honest `runMs` a finish reports. */
  let spentMs = 0;
  const watchdog = { timer: undefined as ReturnType<typeof setTimeout> | undefined, remainingMs: 0, startedAt: 0 };

  // ---- The panel's static frame ----
  const bar = document.createElement("div");
  bar.className = "pg-debug-bar";
  const statusLine = document.createElement("span");
  statusLine.className = "pg-debug-status";
  const stackBox = document.createElement("div");
  stackBox.className = "pg-debug-stack";
  const localsBox = document.createElement("div");
  localsBox.className = "pg-debug-locals";
  const body = document.createElement("div");
  body.className = "pg-debug-body";
  body.append(stackBox, localsBox);
  options.panel.classList.add("pg-debug-panel");
  options.panel.replaceChildren(bar, body);

  const buttons = new Map<string, HTMLButtonElement>();
  const makeButton = (key: string, action: () => void): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `btn btn-small pg-debug-${key}`;
    b.addEventListener("click", action);
    buttons.set(key, b);
    return b;
  };
  const resumeButton = makeButton("continue", () => resume("run"));
  const stepOverButton = makeButton("step-over", () => resume("stepOver"));
  const stepInButton = makeButton("step-in", () => resume("stepIn"));
  const stepOutButton = makeButton("step-out", () => resume("stepOut"));
  const stopButton = makeButton("stop", () => stopRun());
  bar.append(resumeButton, stepOverButton, stepInButton, stepOutButton, stopButton, statusLine);

  // ---- Rendering ----

  function renderButtons(): void {
    const stopped = phase === "stopped";
    const live = phase === "running" || stopped;
    for (const [key, b] of buttons) {
      b.disabled = !on || (key === "stop" ? !live : !stopped);
    }
  }

  function renderStatus(): void {
    statusLine.classList.remove("is-error");
    if (on && phase === "stopped" && stopInfo !== undefined) {
      statusLine.textContent = options.strings.pausedAt(
        stopInfo.functionName,
        stopInfo.line,
        stopInfo.column,
      );
    } else if (on && phase === "running") {
      statusLine.textContent = options.strings.running;
    } else {
      statusLine.textContent = "";
    }
  }

  function renderStack(): void {
    if (stackRows.length === 0) {
      stackBox.classList.add("is-empty");
      stackBox.replaceChildren();
      return;
    }
    stackBox.classList.remove("is-empty");
    const heading = document.createElement("h3");
    heading.textContent = options.strings.stackHeading;
    const list = document.createElement("ol");
    for (const row of stackRows) {
      const item = document.createElement("li");
      item.className = "pg-debug-frame";
      item.textContent =
        row.file !== undefined && row.line !== undefined
          ? `${row.name} (${row.file}:${row.line}${row.column !== undefined ? `:${row.column}` : ""})`
          : row.name;
      list.append(item);
    }
    stackBox.replaceChildren(heading, list);
  }

  function renderLocals(): void {
    if (localsRows.length === 0) {
      localsBox.classList.add("is-empty");
      localsBox.replaceChildren();
      return;
    }
    localsBox.classList.remove("is-empty");
    const heading = document.createElement("h3");
    heading.textContent = options.strings.localsHeading;
    const list = document.createElement("dl");
    list.className = "pg-debug-locals-list";
    for (const row of localsRows) {
      const name = document.createElement("dt");
      name.textContent = row.name;
      const value = document.createElement("dd");
      value.className = "pg-debug-value";
      value.textContent = row.display;
      list.append(name, value);
    }
    localsBox.replaceChildren(heading, list);
  }

  function renderAll(): void {
    renderButtons();
    renderStatus();
    renderStack();
    renderLocals();
  }

  /** The panel's button labels, re-read from the current strings. */
  function renderLabels(): void {
    const s = options.strings;
    resumeButton.textContent = s.continue;
    stepOverButton.textContent = s.stepOver;
    stepInButton.textContent = s.stepIn;
    stepOutButton.textContent = s.stepOut;
    stopButton.textContent = s.stop;
  }

  // ---- The gutter <-> per-file model ----

  function storeActiveBreakpoints(): void {
    byFile.set(options.activeFile(), new Set(options.gutter.lines()));
  }

  function loadBreakpointsFor(file: string): void {
    options.gutter.show([...(byFile.get(file) ?? [])]);
  }

  /** Toggle `line` in the active tab (the gutter's click path). A no-op
   * while the debugger is off — the gutter is a debug affordance only. */
  function toggleLine(line: number): void {
    if (!on) return;
    storeActiveBreakpoints();
    const file = options.activeFile();
    const set = byFile.get(file) ?? new Set<number>();
    if (set.has(line)) set.delete(line);
    else set.add(line);
    byFile.set(file, set);
    loadBreakpointsFor(file);
    armSessionBreakpoints();
  }

  /** Push the whole per-file model into the live session, as composite
   * lines (one setBreakpoints call: the session replaces its set). */
  function armSessionBreakpoints(): void {
    if (session === undefined || mapper === undefined) return;
    const lines: number[] = [];
    for (const [file, set] of byFile) {
      for (const line of set) {
        const composite = mapper.toCompositeLine(file, line);
        if (composite !== undefined) lines.push(composite);
      }
    }
    const verdicts = session.setBreakpoints(lines);
    const unverified = verdicts.filter((v) => !v.verified).length;
    if (unverified > 0) {
      options.flash(options.strings.unverifiedNote(unverified));
    }
  }

  // ---- The watchdog: the run budget suspends while parked ----

  function disarmWatchdogTimer(): void {
    if (watchdog.timer !== undefined) {
      clearTimeout(watchdog.timer);
      watchdog.timer = undefined;
    }
  }

  function armWatchdog(): void {
    disarmWatchdogTimer();
    watchdog.startedAt = Date.now();
    watchdog.timer = setTimeout(() => {
      void onWatchdogFired();
    }, Math.max(1, watchdog.remainingMs));
  }

  /** Park: spend the running time out of the budget and stop the timer —
   * a debug session may sit on a breakpoint for minutes, and the limit
   * must never kill a parked run. */
  function suspendWatchdog(): void {
    if (watchdog.timer === undefined) return;
    const elapsed = Date.now() - watchdog.startedAt;
    watchdog.remainingMs = Math.max(0, watchdog.remainingMs - elapsed);
    spentMs += elapsed;
    disarmWatchdogTimer();
  }

  /** The running time spent when no timer is live (between parks). */
  function runningMs(): number {
    return spentMs + (watchdog.timer !== undefined ? Date.now() - watchdog.startedAt : 0);
  }

  async function onWatchdogFired(): Promise<void> {
    if (phase !== "running") return;
    runner?.dispose();
    finish(
      { ok: false, ...(printed !== "" ? { printed } : {}), timedOut: true },
      options.strings.timedOut(options.limitMs / 1000),
    );
  }

  // ---- The session lifecycle ----

  function teardownSession(): void {
    disarmWatchdogTimer();
    session?.dispose();
    session = undefined;
    runner = undefined;
    options.gutter.showStopLine(undefined);
    stopInfo = undefined;
    stackRows = [];
    localsRows = [];
  }

  function finish(result: DebugFinishedResult, statusText?: string): void {
    phase = on ? "exited" : "off";
    const withTime: DebugFinishedResult = { runMs: runningMs(), ...result };
    teardownSession();
    renderAll();
    options.onFinished(withTime);
    if (statusText !== undefined) options.flash(statusText);
  }

  /** The stopped event: park the watchdog, then render everything the panel
   * and the editor can honestly show at this statement boundary. */
  function handleStop(ev: { frame: number; stmt: number; stack?: DebugStackFrame[] }): void {
    if (session === undefined) return;
    suspendWatchdog();
    phase = "stopped";
    const pos = session.stoppedPosition;
    const step = session.currentStep;
    const located = pos !== undefined && step !== undefined && mapper !== undefined
      ? mapper.locate(step.start)
      : undefined;
    if (pos !== undefined && located !== undefined) {
      stopInfo = {
        file: located.file,
        line: located.line,
        column: located.column,
        functionName: pos.functionName,
      };
    } else {
      stopInfo = undefined;
    }
    // The editor: switch tabs when the stop is elsewhere, then wash the line.
    if (stopInfo !== undefined) {
      if (stopInfo.file !== options.activeFile()) {
        options.showFile?.(stopInfo.file, stopInfo.line);
      }
      options.gutter.showStopLine(stopInfo.line);
      const from = view().state.doc.line(
        Math.min(Math.max(1, stopInfo.line), view().state.doc.lines),
      ).from;
      options.editor.revealRange(from, from);
    }
    options.onStop?.();
    // The shadow call stack the worker read at the park, mapped to files.
    stackRows = (ev.stack ?? []).map((frame) => {
      const at = mapper?.locate(frame.offset);
      return {
        name: frame.name || "?",
        ...(at !== undefined ? { file: at.file, line: at.line, column: at.column } : {}),
      };
    });
    renderAll();
    // The locals read the parked worker's memory (async: the page polls the
    // control channel while the debuggee waits in its step hook).
    void session.locals().then((locals) => {
      if (phase !== "stopped") return;
      localsRows = locals.map((l) => ({ name: l.name, display: l.display }));
      renderLocals();
    });
  }

  function view(): EditorView {
    return options.editor.view;
  }

  function handleExit(ev: BrowserExitEvent): void {
    finish(
      {
        ok: ev.error === undefined,
        ...(ev.value !== undefined ? { value: ev.value } : {}),
        ...(printed !== "" ? { printed } : {}),
        ...(ev.error !== undefined ? { runtimeError: ev.error } : {}),
        ...(ev.live !== undefined ? { liveObjects: ev.live } : {}),
      },
      ev.error === undefined ? options.strings.finished(ev.exit) : undefined,
    );
  }

  /** Run under the debugger: compile instrumented, adopt, arm, go. Returns
   * "refused" when the compile failed (the engine showed the problems) or
   * the module has nothing to stop at — the engine may fall back to the
   * plain run. */
  async function run(): Promise<"started" | "refused"> {
    if (!on || options.makeWorker === undefined) return "refused";
    const id = ++latestRun;
    storeActiveBreakpoints();
    phase = "running";
    renderAll();
    const compiled = await options.compileDebug();
    if (id !== latestRun || !on) return "refused";
    if (!compiled.ok || compiled.wasm === undefined || compiled.composite === undefined) {
      phase = "idle";
      renderAll();
      return "refused";
    }
    teardownSession();
    printed = "";
    mapper = compositeMapper(
      compiled.modules ?? [{ path: options.activeFile(), base: 0, source: compiled.composite }],
    );
    runner = new BrowserDebugRunner({ makeWorker: options.makeWorker });
    session = new DebugSession(() => runner!);
    session.onStop((ev) => {
      if (id === latestRun) handleStop(ev);
    });
    session.onOutput((text) => {
      printed += text;
      options.onOutput?.(text);
    });
    session.onExit((ev) => {
      if (id === latestRun) handleExit(ev);
    });
    const adopted = session.adopt(compiled.wasm, compiled.composite);
    if (!adopted.ok) {
      // No statement tables (or no boundaries): the debugger cannot help.
      // Say so honestly; the engine decides whether to run plain.
      phase = "idle";
      renderAll();
      options.flash(options.strings.failed(adopted.error ?? ""));
      return "refused";
    }
    armSessionBreakpoints();
    watchdog.remainingMs = options.limitMs;
    phase = "running";
    renderStatus();
    renderButtons();
    armWatchdog();
    session.start(false, options.stdin?.());
    return "started";
  }

  function resume(mode: ResumeMode): void {
    if (phase !== "stopped" || session === undefined) return;
    phase = "running";
    stopInfo = undefined;
    stackRows = [];
    localsRows = [];
    options.gutter.showStopLine(undefined);
    renderAll();
    armWatchdog();
    session.resume(mode);
  }

  /** Stop the run: tear the debuggee down and report the honest outcome. */
  function stopRun(): void {
    if (phase !== "running" && phase !== "stopped") return;
    runner?.dispose();
    finish(
      { ok: false, ...(printed !== "" ? { printed } : {}) },
      options.strings.stoppedByVisitor,
    );
  }

  // ---- The surface ----

  const debuggerFacade = {
    setOn(next: boolean): void {
      if (next === on) return;
      on = next;
      if (!on) {
        stopRun();
        teardownSession();
        phase = "off";
        byFile.clear();
        options.gutter.show([]);
        options.gutter.showStopLine(undefined);
      }
      renderAll();
    },
    isOn(): boolean {
      return on;
    },
    /** Whether the debuggee can park at all (SharedArrayBuffer present). */
    available(): boolean {
      return options.makeWorker !== undefined;
    },
    /** The tab is about to switch: the editor's doc still holds `file`'s
     * text, so this is the moment the gutter's (change-mapped) lines are
     * stored under it. The engine calls this BEFORE the doc swap. */
    stashTab(file: string): void {
      if (!on) return;
      byFile.set(file, new Set(options.gutter.lines()));
    },
    /** The tab switched and the editor's doc now holds `file`'s text: load
     * its breakpoints and re-land the stopped-file wash when its tab
     * returns. The engine calls this AFTER the doc swap. */
    enterTab(file: string): void {
      if (!on) return;
      loadBreakpointsFor(file);
      if (phase === "stopped" && stopInfo !== undefined && stopInfo.file === file) {
        options.gutter.showStopLine(stopInfo.line);
      } else {
        options.gutter.showStopLine(undefined);
      }
    },
    toggleLine,
    breakpointsOf(file: string): number[] {
      return [...(byFile.get(file) ?? [])].sort((a, b) => a - b);
    },
    run,
    resume,
    stop: stopRun,
    phase(): DebugPhase {
      return phase;
    },
    /** Whether a debug run is in flight (the engine's Run button follows). */
    busy(): boolean {
      return phase === "running" || phase === "stopped";
    },
    state(): DebugPanelState {
      return {
        on,
        phase,
        breakpoints: Object.fromEntries(
          [...byFile.entries()].map(([file, set]) => [file, [...set].sort((a, b) => a - b)]),
        ),
        ...(stopInfo !== undefined ? { stop: { ...stopInfo } } : {}),
        stack: stackRows.map((row) => ({ ...row })),
        locals: localsRows.map((row) => ({ ...row })),
        printed,
      };
    },
    setStrings(next: DebuggerStrings): void {
      options.strings = next;
      renderLabels();
      renderStatus();
    },
    dispose(): void {
      teardownSession();
      phase = "off";
      renderAll();
    },
  };
  renderLabels();
  renderAll();
  return debuggerFacade;
}

export type PlaygroundDebugger = ReturnType<typeof attachPlaygroundDebugger>;
