/**
 * The Debug Adapter Protocol layer over `DebugSession`: the request
 * handlers, response/event envelopes and sequencing a DAP client (VS Code,
 * the test stub, the playground's panel) speaks. Transport-free and
 * browser-safe — `main.ts` wires it to stdio for `rho-dap`; the tests and
 * the playground drive it through the same `handle` entry.
 *
 * The surface is the breakpoint-and-step core of the protocol: initialize,
 * launch, setBreakpoints, configurationDone, threads, stackTrace, scopes,
 * variables, evaluate, continue/next/stepIn/stepOut, and the disconnect
 * pair. One thread, a stopped event per stop, output events for the
 * module's stdout, and the exited/terminated pair when `main` returns.
 *
 * The source law: breakpoints name their file (the request's `source`)
 * and resolve against the session's compiled set — the canonical rho file
 * a launch actually loaded, the root project AND its dependencies. A file
 * the build holds no rho source for (host TS/JS, a wasm-only dependency,
 * anything outside the compiled set) answers unverified with the reason;
 * the launch itself never fails on it. Stack frames map through the same
 * set: rho frames carry their canonical file, a frame inside a binary
 * dependency's surface or a site-less shadow entry renders opaque — the
 * label only, never a fabricated file or line. A launch whose program is a
 * compiled artifact (`.wasm`) is a source-less session: the response says
 * so, the console says it in words, and the module runs to completion.
 */

import type { DebugSession, ResumeMode, SessionBreakpoint } from "./session.js";

/** The DAP envelopes, narrowed to the shapes this adapter speaks. */
export interface DapRequest {
  seq: number;
  type: "request";
  command: string;
  arguments?: Record<string, unknown>;
}

export interface DapResponse {
  seq: number;
  type: "response";
  request_seq: number;
  success: boolean;
  command: string;
  message?: string;
  body?: Record<string, unknown>;
}

export interface DapEvent {
  seq: number;
  type: "event";
  event: string;
  body?: Record<string, unknown>;
}

export type DapMessage = DapRequest | DapResponse | DapEvent;

/** The launch arguments the adapter accepts: a program path (read through
 * the injected reader — a `.rho` source, or a compiled `.wasm` artifact
 * through the artifact reader), or the source text itself (the playground's
 * shape). */
export interface DapLaunchArgs {
  program?: string;
  source?: string;
  path?: string;
  stopOnEntry?: boolean;
}

/** Whether a program path names a compiled module: the `.wasm` extension,
 * case-insensitively — the file `rho build` writes. */
function isWasmPath(path: string): boolean {
  return path.toLowerCase().endsWith(".wasm");
}

/**
 * The adapter. `send` receives every outgoing message (responses and
 * events, seq-numbered); `handle` answers one incoming request. The
 * constructor takes the session's runner factory so the transport decides
 * where the debuggee runs.
 */
export class DapServer {
  private seq = 1;
  private readonly scopesRefs = new Map<number, { frameName: string }>();
  private nextScopeRef = 1;
  private launched = false;
  private configured = false;
  private pendingLines: number[] = [];
  private stopOnEntry = false;

  constructor(
    private readonly session: DebugSession,
    private readonly send: (msg: DapMessage) => void,
    private readonly opts: {
      /** The program file reader (launch by path). Node's fs in main.ts. */
      readFile?: (path: string) => Promise<string>;
      /** The compiled-module reader (launch a `.wasm` artifact by path).
       * Node's fs in main.ts; absent, a wasm launch is refused with the
       * cure named. */
      readArtifact?: (path: string) => Promise<Uint8Array>;
    } = {},
  ) {
    this.session.onStop(() => {
      const pos = this.session.stoppedPosition;
      this.event("stopped", {
        reason: "breakpoint",
        ...(pos !== undefined ? { description: `paused at ${pos.functionName}` } : {}),
        threadId: 1,
        allThreadsStopped: true,
      });
    });
    this.session.onOutput((text) => {
      this.event("output", { category: "stdout", output: text });
    });
    this.session.onExit((ev) => {
      // The module's own failure story (a failed instantiation, a trap the
      // engine named) surfaces as the adapter's stderr voice, ahead of the
      // exit pair — the client sees why the run died.
      if (ev.error !== undefined) {
        this.event("output", { category: "stderr", output: `${ev.error}\n` });
      }
      this.event("exited", { exitCode: ev.exit });
      this.event("terminated", {});
    });
  }

  /** One outgoing event, seq-numbered. */
  private event(name: string, body: Record<string, unknown>): void {
    const payload: DapEvent = { seq: this.seq++, type: "event", event: name, body };
    this.send(payload);
  }

  /** One outgoing response, seq-numbered. */
  private respond(request: DapRequest, success: boolean, body?: Record<string, unknown>, message?: string): DapResponse {
    const payload: DapResponse = {
      seq: this.seq++,
      type: "response",
      request_seq: request.seq,
      success,
      command: request.command,
      ...(message !== undefined ? { message } : {}),
      ...(body !== undefined ? { body } : {}),
    };
    this.send(payload);
    return payload;
  }

  /**
   * The request entry: dispatch, respond. Unknown commands fail the way a
   * DAP client expects (success false with the command named).
   */
  async handle(request: DapRequest): Promise<DapResponse> {
    try {
      return await this.dispatch(request);
    } catch (err) {
      return this.respond(request, false, undefined, err instanceof Error ? err.message : String(err));
    }
  }

  private async dispatch(request: DapRequest): Promise<DapResponse> {
    const args = (request.arguments ?? {}) as Record<string, unknown>;
    switch (request.command) {
      case "initialize": {
        const reply = this.respond(request, true, {
          supportsConfigurationDoneRequest: true,
          supportsSetVariable: true,
          supportsConditionalBreakpoints: true,
          supportsEvaluateForHovers: true,
          supportsStepBack: false,
          supportsRestartRequest: false,
          supportsTerminateRequest: true,
          supportTerminateDebuggee: true,
        });
        // The DAP law: the initialized event follows the initialize
        // response — the client's breakpoint upload waits for it.
        this.event("initialized", {});
        return reply;
      }
      case "launch": {
        const launch = args as unknown as DapLaunchArgs;
        let source: string;
        let path: string | undefined = launch.path;
        if (launch.source !== undefined) {
          source = launch.source;
          path ??= launch.path;
        } else if (launch.program !== undefined) {
          // A compiled artifact launch: a source-less session — the
          // degradation tier, run to completion, never a failed launch.
          if (isWasmPath(launch.program)) {
            if (this.opts.readArtifact === undefined) {
              return this.respond(request, false, undefined, "launching a compiled module needs an artifact reader");
            }
            let bytes: Uint8Array;
            try {
              bytes = await this.opts.readArtifact(launch.program);
            } catch (err) {
              return this.respond(request, false, undefined, err instanceof Error ? err.message : String(err));
            }
            const artifact = this.session.launchArtifact(bytes);
            if (!artifact.ok) {
              return this.respond(request, false, undefined, artifact.error);
            }
            this.launched = true;
            this.stopOnEntry = false;
            // The degradation is stated where the client looks: the
            // response body carries it, and the console says it in words.
            const note =
              "this launch is a compiled module with no rho source attached: the session runs it to completion — breakpoints and stepping are unavailable";
            this.event("output", { category: "console", output: `${note}\n` });
            return this.respond(request, true, { rhoSource: false, message: note });
          }
          if (this.opts.readFile === undefined) {
            return this.respond(request, false, undefined, "launch by program needs a file reader");
          }
          path = launch.program;
          source = await this.opts.readFile(launch.program);
        } else {
          return this.respond(request, false, undefined, "launch needs 'program' or 'source'");
        }
        const result = await this.session.launch(source, path);
        if (!result.ok) {
          return this.respond(request, false, undefined, result.error);
        }
        this.launched = true;
        this.stopOnEntry = launch.stopOnEntry === true;
        if (result.degraded !== undefined) {
          // A degraded launch: not a rho-source debugging session. The
          // response body carries the fact and, when the compile named the
          // precise cause (the door and dependency behind it), that too;
          // the console says it in words either way.
          const note =
            result.degradedDetail ??
            (result.degraded === "no-source"
              ? "this launch is a compiled module with no rho source attached: the session runs it to completion — breakpoints and stepping are unavailable"
              : "this launch links binary dependencies whose doors carry heap values — the linked consumer runs uninstrumented: the session runs the program to completion, breakpoints and stepping are unavailable");
          this.event("output", { category: "console", output: `${note}\n` });
          return this.respond(request, true, { rhoSource: false, message: note });
        }
        return this.respond(request, true, { rhoSource: true });
      }
      case "setBreakpoints": {
        // The wire carries either the breakpoint objects (with optional
        // conditions — the shape VS Code sends) or the bare lines (the
        // playground's minimal client, and the older test calls). The
        // request's `source` names the file the breakpoints belong to; a
        // file the debug build holds no rho source for answers unverified
        // with the reason — never a fabricated line, never a failed launch.
        const rawBreakpoints = args.breakpoints as Array<{ line: number; condition?: string }> | undefined;
        const lines = (args.lines as number[] | undefined) ?? [];
        const file = (args.source as { path?: string } | undefined)?.path;
        const entries: Array<number | { file?: string; line: number; condition?: string }> =
          rawBreakpoints !== undefined
            ? rawBreakpoints.map((bp) => {
                const entry: { file?: string; line: number; condition?: string } = {
                  line: bp.line,
                  ...(file !== undefined ? { file } : {}),
                };
                return typeof bp.condition === "string" ? { ...entry, condition: bp.condition } : entry;
              })
            : lines;
        this.pendingLines = entries.map((entry) => (typeof entry === "number" ? entry : entry.line));
        // Breakpoints can be (re)set before or during a pause; the live
        // set applies at the next resume. A set that lands after launch
        // (the client's configuration phase) is what start() arms — a set
        // before launch resolves against no compiled section, every line
        // answers unverified, and the client re-sends after launch.
        const resolved = this.session.setBreakpoints(entries, file);
        return this.respond(request, true, {
          breakpoints: resolved.map((bp) => this.breakpointBody(bp)),
        });
      }
      case "setVariable": {
        const name = String(args.name ?? "");
        const value = String(args.value ?? "");
        const result = await this.session.setVariable(name, value);
        if (!result.ok) {
          return this.respond(request, false, undefined, result.error);
        }
        return this.respond(request, true, {
          value: result.display ?? value,
          variablesReference: 0,
        });
      }
      case "setExceptionBreakpoints":
        return this.respond(request, true, { breakpoints: [] });
      case "configurationDone": {
        this.configured = true;
        if (this.launched) {
          this.session.start(this.stopOnEntry);
        }
        return this.respond(request, true, {});
      }
      case "threads":
        return this.respond(request, true, {
          threads: [{ id: 1, name: "main" }],
        });
      case "stackTrace": {
        const pos = this.session.stoppedPosition;
        if (pos === undefined) {
          return this.respond(request, true, { stackFrames: [], totalFrames: 0 });
        }
        // The whole rho stack, innermost first: the stopped statement's
        // frame, then the shadow call stack's callers at their call sites.
        // A rho frame names its canonical file; an opaque frame (a binary
        // dependency's surface, a site-less entry) carries no path and no
        // line — the label only, never a fabricated location.
        const frames = this.session.stackFrames();
        return this.respond(request, true, {
          totalFrames: frames.length,
          stackFrames: frames.map((frame, i) => ({
            id: i,
            name: frame.name,
            line: frame.line ?? 0,
            column: frame.column ?? 0,
            ...(frame.file !== undefined
              ? {
                  source: {
                    name: this.sourceName(frame.file),
                    path: frame.file,
                    sourceReference: 0,
                  },
                }
              : frame.opaque !== undefined
                ? { source: { name: frame.opaque, sourceReference: 0 }, presentationHint: "subtle" as const }
                : { source: { name: this.sourceName(undefined), sourceReference: 0 } }),
          })),
        });
      }
      case "scopes": {
        if (!this.session.isStopped) return this.respond(request, false, undefined, "no paused frame");
        const ref = this.nextScopeRef++;
        const pos = this.session.stoppedPosition;
        this.scopesRefs.set(ref, { frameName: pos?.functionName ?? "frame" });
        return this.respond(request, true, {
          scopes: [{ name: "Locals", presentationHint: "locals", variablesReference: ref, expensive: false }],
        });
      }
      case "variables": {
        const ref = args.variablesReference as number;
        if (!this.scopesRefs.has(ref)) return this.respond(request, true, { variables: [] });
        const locals = await this.session.locals();
        return this.respond(request, true, {
          variables: locals.map((l, i) => ({
            name: l.name,
            value: l.display,
            variablesReference: l.leaf ? 0 : this.nextScopeRef + 1000 + i,
          })),
        });
      }
      case "evaluate": {
        const result = await this.session.evaluate(String(args.expression ?? ""));
        if (!result.ok) return this.respond(request, false, undefined, result.error);
        return this.respond(request, true, { result: result.result, variablesReference: 0 });
      }
      case "continue":
      case "next":
      case "stepIn":
      case "stepOut": {
        if (!this.session.isStopped) {
          return this.respond(request, false, undefined, `cannot ${request.command}: the debuggee is running or exited`);
        }
        const mode: ResumeMode =
          request.command === "continue"
            ? "run"
            : request.command === "next"
              ? "stepOver"
              : request.command === "stepIn"
                ? "stepIn"
                : "stepOut";
        this.session.resume(mode);
        return this.respond(request, true, { allThreadsContinued: true });
      }
      case "disconnect":
      case "terminate": {
        this.session.dispose();
        // Terminate is the adapter's own kill: the client that asked for it
        // waits for the terminated event to learn the debuggee is gone (a
        // disconnect needs no such event — the client drove the end itself).
        if (request.command === "terminate") this.event("terminated", {});
        return this.respond(request, true, {});
      }
      default:
        return this.respond(request, false, undefined, `unknown command '${request.command}'`);
    }
  }

  private breakpointBody(bp: SessionBreakpoint): Record<string, unknown> {
    if (bp.verified) {
      return {
        verified: true,
        line: bp.resolvedLine,
        ...(bp.file !== undefined ? { source: { name: this.sourceName(bp.file), path: bp.file, sourceReference: 0 } } : {}),
        ...(bp.condition !== undefined ? { condition: bp.condition } : {}),
      };
    }
    return {
      verified: false,
      line: bp.requestedLine,
      message: bp.message ?? bp.conditionError ?? "no statement starts on this line",
    };
  }

  /** A path's basename — the display name a DAP source carries. */
  private sourceName(path: string | undefined): string {
    if (path !== undefined) {
      const base = path.split(/[\\/]/).pop();
      if (base !== undefined && base !== "") return base;
    }
    return "program.rho";
  }

  /**
   * Whether the launch/configuration handshake completed and the debuggee
   * should be running (the stdio entry uses it to decide when the process
   * is done).
   */
  get isRunning(): boolean {
    return this.launched && this.configured;
  }

  /** The pending breakpoint lines the client set before configuration. */
  get pendingBreakpointLines(): number[] {
    return this.pendingLines;
  }
}
