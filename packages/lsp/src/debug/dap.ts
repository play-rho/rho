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
 * pair. One thread, one paused frame (the shadow-block locals are the
 * innermost frame's — the design the compiler's step hook spills), a
 * stopped event per stop, output events for the module's stdout, and the
 * exited/terminated pair when `main` returns.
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
 * the injected reader), or the source text itself (the playground's
 * shape). */
export interface DapLaunchArgs {
  program?: string;
  source?: string;
  path?: string;
  stopOnEntry?: boolean;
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
        return this.respond(request, true, {});
      }
      case "setBreakpoints": {
        // The wire carries either the breakpoint objects (with optional
        // conditions — the shape VS Code sends) or the bare lines (the
        // playground's minimal client, and the older test calls).
        const rawBreakpoints = args.breakpoints as Array<{ line: number; condition?: string }> | undefined;
        const lines = (args.lines as number[] | undefined) ?? [];
        const entries: Array<number | { line: number; condition?: string }> =
          rawBreakpoints !== undefined
            ? rawBreakpoints.map((bp) =>
                typeof bp.condition === "string" ? { line: bp.line, condition: bp.condition } : bp.line,
              )
            : lines;
        this.pendingLines = entries.map((entry) => (typeof entry === "number" ? entry : entry.line));
        // Breakpoints can be (re)set before or during a pause; the live
        // set applies at the next resume. A set that lands after launch
        // (the client's configuration phase) is what start() arms — a set
        // before launch resolves against no compiled section, every line
        // answers unverified, and the client re-sends after launch.
        const resolved = this.session.setBreakpoints(entries);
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
        return this.respond(request, true, {
          totalFrames: 1,
          stackFrames: [
            {
              id: 0,
              name: pos.functionName,
              line: pos.line,
              column: pos.column,
              source: {
                name: this.sourceName(),
                ...(this.session.programPath !== undefined ? { path: this.session.programPath } : {}),
                sourceReference: 0,
              },
            },
          ],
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
    return bp.verified
      ? { verified: true, line: bp.resolvedLine, ...(bp.condition !== undefined ? { condition: bp.condition } : {}) }
      : {
          verified: false,
          line: bp.requestedLine,
          message: bp.conditionError ?? "no statement starts on this line",
        };
  }

  private sourceName(): string | undefined {
    const path = this.session.programPath;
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
