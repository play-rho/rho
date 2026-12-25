import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { compile, type Diagnostic } from "@play-rho/compiler";
import { DapServer, type DapEvent, type DapMessage, type DapRequest, type DapResponse } from "../src/debug/dap.js";
import { DebugSession } from "../src/debug/session.js";
import { offsetToPosition } from "../src/debug/section.js";
import { WorkerRunner } from "../src/debug/runner.js";
import { startDapServer } from "../src/debug/main.js";

/**
 * The DAP adapter's protocol law, driven the way VS Code drives it — a
 * client stub over the real `DapServer`, the real `DebugSession`, the real
 * worker debuggee: launch, breakpoints verified against the statement
 * sites, configurationDone, a stopped event per breakpoint hit, the
 * stack/scopes/variables round trip reading real spilled values, the three
 * step flavors, evaluate, and the exited/terminated pair. No real VS Code:
 * the protocol behavior is the contract the extension's launch type and
 * the playground's panel both stand on.
 *
 * Expectations live in the code; the compared values are the protocol
 * messages and the decoded locals. The locals panel reads the values
 * BEFORE the stopped statement executes (the boundary semantics), and a
 * let's own binding is not visible at its own boundary.
 */

/** The compile diagnostics, rendered one per line the way the CLI prints
 * them — the same rendering `main.ts` binds for the real transport. */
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

/** Every stub's session lands here so a test that fails mid-flow cannot
 * leave a parked debuggee worker holding the process open. */
const liveSessions: DebugSession[] = [];

/** A DAP client stub: sends requests, collects everything that arrives. */
class DapClientStub {
  readonly messages: DapMessage[] = [];
  private seq = 100;
  private readonly waiters: ((msg: DapMessage) => void)[] = [];
  readonly session: DebugSession;
  readonly server: DapServer;

  constructor(opts: { readFile?: (path: string) => Promise<string> } = {}) {
    this.session = new DebugSession(() => new WorkerRunner(), {
      compile: (source, path) => {
        const compiled = compile(source, {
          ...(path !== undefined ? { path } : {}),
          build: { debug: "full" },
        });
        return compiled.ok && compiled.wasm !== undefined
          ? { ok: true, wasm: compiled.wasm }
          : { ok: false, error: formatDiagnostics(compiled.diagnostics, source) };
      },
    });
    this.server = new DapServer(this.session, (msg) => {
      this.messages.push(msg);
      for (const waiter of [...this.waiters]) waiter(msg);
    }, opts);
    liveSessions.push(this.session);
  }

  request(command: string, args?: Record<string, unknown>): Promise<DapResponse> {
    const request: DapRequest = { seq: this.seq++, type: "request", command, ...(args !== undefined ? { arguments: args } : {}) };
    return this.server.handle(request);
  }

  /** The next message matching the predicate, polling until the timeout.
   * The ceiling rides high: the debuggee is a worker and the session
   * compiles for real, and a working machine legitimately runs other
   * suites beside this one — a saturated box must red as a wall of
   * timeouts, never as a protocol failure. */
  async waitFor(predicate: (msg: DapMessage) => boolean, timeoutMs = 45000): Promise<DapMessage | undefined> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.messages.find(predicate);
      if (found !== undefined) return found;
      const remaining = deadline - Date.now();
      if (remaining <= 0) return undefined;
      await new Promise<void>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const waiter = (): void => {
          if (timer !== undefined) clearTimeout(timer);
          const i = this.waiters.indexOf(waiter);
          if (i >= 0) this.waiters.splice(i, 1);
          resolve();
        };
        timer = setTimeout(waiter, Math.min(remaining, 50));
        this.waiters.push(waiter);
      });
    }
  }

  events(name: string): DapEvent[] {
    return this.messages.filter((m): m is DapEvent => m.type === "event" && m.event === name);
  }

  /** The first event of `name` once it arrives (its body, typed). */
  async waitEvent(name: string, timeoutMs = 45000): Promise<DapEvent | undefined> {
    const msg = await this.waitFor((m) => m.type === "event" && (m as DapEvent).event === name, timeoutMs);
    return msg as DapEvent | undefined;
  }

  /** Wait until `name` has arrived `count` times — a repeated stop must wait
   * for a NEW event, never settle for one the earlier waits already saw. */
  async waitEventCount(name: string, count: number, timeoutMs = 45000): Promise<DapEvent | undefined> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const seen = this.events(name);
      if (seen.length >= count) return seen[seen.length - 1];
      const remaining = deadline - Date.now();
      if (remaining <= 0) return undefined;
      await new Promise<void>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const waiter = (): void => {
          if (timer !== undefined) clearTimeout(timer);
          const i = this.waiters.indexOf(waiter);
          if (i >= 0) this.waiters.splice(i, 1);
          resolve();
        };
        timer = setTimeout(waiter, Math.min(remaining, 50));
        this.waiters.push(waiter);
      });
    }
  }
}

const LOOP_PROGRAM = `fn main() -> i32 {
  let mut total = 0;
  let mut i = 0;
  while i < 3 {
    total += i * 10;
    i += 1;
  }
  total
}`;

const SHAPES_PROGRAM = `enum Shape {
  Dot,
  Line(i32, i32),
}
struct Order {
  id: i32,
  cents: i32,
}
fn main() -> i32 {
  let n: i32 = 42;
  let big: i64 = 7;
  let f: f64 = 1.5;
  let flag: bool = true;
  let c: char = 'x';
  let s: string = "hi";
  let mut a: Array[i32] = Array.new();
  a.push(1);
  a.push(2);
  let m: Map[string, i32] = { "k": 5 };
  let sh: Shape = Shape.Line(3, 4);
  let o: Order = Order { id: 7, cents: 2000 };
  let t: (i32, string) = (1, "two");
  println("mark");
  n + big as i32 + f as i32 + a.len() + m.len() + o.id + o.cents
}`;

const TRAP_PROGRAM = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(0);
  let i = 99;
  a[i]
}`;

const NEG_EXIT_PROGRAM = `fn main() -> i32 {
  println("bye");
  return -1;
}`;

const STDERR_PROGRAM = `fn main() -> i32 {
  println("to stdout");
  eprintln("to stderr");
  0
}`;

const LONG_PROGRAM = `fn main() -> i32 {
  let mut i = 0;
  while i < 1000000 {
    i += 1;
  }
  i
}`;

/** The 1-based line of the first occurrence of a source fragment. */
function lineOf(source: string, fragment: string): number {
  const idx = source.indexOf(fragment);
  assert.ok(idx >= 0, `the fixture contains ${fragment}`);
  return source.slice(0, idx).split("\n").length;
}

/** The paused frame's locals as the variables request answers them,
 * sorted by name — the panel's own order is the spill's (innermost scope
 * first), the values BEFORE the stopped statement executes. */
async function localsSorted(client: DapClientStub): Promise<[string, string][]> {
  const scopes = await client.request("scopes", { frameId: 0 });
  const ref = (scopes.body as { scopes: { variablesReference: number }[] }).scopes[0]!.variablesReference;
  const vars = await client.request("variables", { variablesReference: ref });
  return (vars.body as { variables: { name: string; value: string }[] }).variables
    .map((v) => [v.name, v.value] as [string, string])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

describe("the rho-dap adapter over a DAP client stub", () => {
  afterEach(() => {
    for (const session of liveSessions.splice(0)) session.dispose();
  });

  it("stops at a breakpoint, shows locals, steps, evaluates, and finishes", async () => {
    const client = new DapClientStub();
    const init = await client.request("initialize", { adapterID: "rho" });
    assert.equal(init.success, true);
    assert.equal((init.body as { supportsConfigurationDoneRequest: boolean }).supportsConfigurationDoneRequest, true);
    // The initialized event answers the initialize response (the DAP law
    // the client's breakpoint upload waits for).
    await client.waitEvent("initialized");

    const launch = await client.request("launch", { source: LOOP_PROGRAM, path: "loop.rho" });
    assert.equal(launch.success, true, `launch: ${launch.message ?? ""}`);

    const bpLine = lineOf(LOOP_PROGRAM, "total += i * 10;");
    const bps = await client.request("setBreakpoints", { source: { path: "loop.rho" }, lines: [bpLine] });
    assert.equal(bps.success, true);
    const bpBody = bps.body as { breakpoints: { verified: boolean; line: number }[] };
    assert.equal(bpBody.breakpoints.length, 1);
    assert.equal(bpBody.breakpoints[0]!.verified, true);
    assert.equal(bpBody.breakpoints[0]!.line, bpLine);

    const configured = await client.request("configurationDone");
    assert.equal(configured.success, true);

    // First stop: the breakpoint's statement about to execute.
    const stopped = await client.waitEvent("stopped");
    assert.ok(stopped !== undefined, "the debuggee stops at the breakpoint");
    assert.equal((stopped!.body as { reason: string }).reason, "breakpoint");

    const trace = await client.request("stackTrace", { threadId: 1 });
    const frameBody = trace.body as { totalFrames: number; stackFrames: { id: number; name: string; line: number; column: number }[] };
    assert.equal(frameBody.totalFrames, 1);
    assert.equal(frameBody.stackFrames[0]!.name, "main");
    assert.equal(frameBody.stackFrames[0]!.line, bpLine);
    // The statement's head column: the loop body indents four spaces, so
    // `total` sits at column 5 (1-based).
    assert.equal(frameBody.stackFrames[0]!.column, 5);

    assert.deepEqual(await localsSorted(client), [
      ["i", "0"],
      ["total", "0"],
    ]);

    // Step over: the next statement (i += 1) — total has taken its first
    // (zero) add, i has not stepped yet.
    const next = await client.request("next", { threadId: 1 });
    assert.equal(next.success, true);
    assert.equal((next.body as { allThreadsContinued: boolean }).allThreadsContinued, true);
    const secondStop = await client.waitEventCount("stopped", 2);
    assert.ok(secondStop !== undefined, "the step lands on the next statement");
    assert.deepEqual(await localsSorted(client), [
      ["i", "0"],
      ["total", "0"],
    ]);

    // Evaluate a visible local, and refuse what is not one.
    const evalOk = await client.request("evaluate", { frameId: 0, expression: "i" });
    assert.equal(evalOk.success, true);
    assert.equal((evalOk.body as { result: string }).result, "0");
    const evalBad = await client.request("evaluate", { frameId: 0, expression: "nothing" });
    assert.equal(evalBad.success, false);
    assert.match(evalBad.message ?? "", /does not resolve/);

    // Step in — a plain statement steps in place — lands on the second
    // iteration's add.
    const stepIn = await client.request("stepIn", { threadId: 1 });
    assert.equal(stepIn.success, true);
    const thirdStop = await client.waitEventCount("stopped", 3);
    assert.ok(thirdStop !== undefined, "the step-in lands on the next iteration");
    assert.deepEqual(await localsSorted(client), [
      ["i", "1"],
      ["total", "0"],
    ]);

    // Continue: the breakpoint fires once more (the third iteration), then
    // the loop ends and the run exits clean.
    const cont = await client.request("continue", { threadId: 1 });
    assert.equal(cont.success, true);
    assert.equal((cont.body as { allThreadsContinued: boolean }).allThreadsContinued, true);
    const second = await client.waitEventCount("stopped", 4);
    assert.ok(second !== undefined, "the third iteration hits the breakpoint");
    const evalThird = await client.request("evaluate", { frameId: 0, expression: "i" });
    assert.equal((evalThird.body as { result: string }).result, "2");

    const cont2 = await client.request("continue", { threadId: 1 });
    assert.equal(cont2.success, true);
    const exited = await client.waitEvent("exited");
    assert.ok(exited !== undefined, "the run exits");
    // The exit code is main's return, the law `rho run` runs on: this
    // program's main returns 30 (the loop total).
    assert.equal((exited!.body as { exitCode: number }).exitCode, 30);
    const terminated = await client.waitEvent("terminated");
    assert.ok(terminated !== undefined, "the session terminates");
    // The disconnect pair tears the debuggee down — a paused worker (a
    // debuggee stopped mid-run) would otherwise hold the process open.
    await client.request("disconnect", {});
  });

  it("steps out of a call back to the caller's next statement", async () => {
    const src = `fn helper(x: i32) -> i32 {
  let y = x * 2;
  y + 1
}
fn main() -> i32 {
  let a = helper(10);
  let b = a + 5;
  b
}`;
    const client = new DapClientStub();
    await client.request("initialize", {});
    await client.waitEvent("initialized");
    const launch = await client.request("launch", { source: src, path: "call.rho" });
    assert.equal(launch.success, true);
    // Break on helper's first statement — the program stops INSIDE the
    // callee frame. (`y + 1` is the tail expression: it carries no site,
    // the boundary law the statement sites keep.)
    const bpLine = lineOf(src, "let y = x * 2;");
    const bps = await client.request("setBreakpoints", { lines: [bpLine] });
    assert.equal((bps.body as { breakpoints: { verified: boolean }[] }).breakpoints[0]!.verified, true);
    await client.request("configurationDone");
    await client.waitEvent("stopped");
    const trace = await client.request("stackTrace", { threadId: 1 });
    assert.equal((trace.body as { stackFrames: { name: string }[] }).stackFrames[0]!.name, "helper");

    // Step out: the callee finishes, the caller's next statement stops.
    const out = await client.request("stepOut", { threadId: 1 });
    assert.equal(out.success, true);
    await client.waitEventCount("stopped", 2);
    const trace2 = await client.request("stackTrace", { threadId: 1 });
    const frame2 = (trace2.body as { stackFrames: { name: string; line: number }[] }).stackFrames[0]!;
    assert.equal(frame2.name, "main");
    assert.equal(frame2.line, lineOf(src, "let b = a + 5;"));
    // `a` reads the call's result — helper(10) is 21 (y + 1) — and `b` is
    // not visible yet (the stop precedes its own let).
    assert.deepEqual(await localsSorted(client), [["a", "21"]]);
    await client.request("disconnect", {});
  });

  it("refuses breakpoint lines without a statement and failed launches", async () => {
    const client = new DapClientStub();
    await client.request("initialize", {});
    const launch = await client.request("launch", { source: "fn main() -> i32 {\n  1 + 1\n}\n", path: "x.rho" });
    // The program compiles but has no statement boundaries to stop at.
    assert.equal(launch.success, false);
    assert.match(launch.message ?? "", /no statements to stop at/);
    const bad = await client.request("launch", { source: "fn main() -> i32 { let x = ; }", path: "y.rho" });
    assert.equal(bad.success, false);
    assert.match(bad.message ?? "", /E[0-9]+/);

    const ok = await client.request("launch", { source: LOOP_PROGRAM, path: "loop.rho" });
    assert.equal(ok.success, true);
    // Line 1 is the `fn` signature: no statement starts there, so the
    // breakpoint stays unverified with the reason named.
    const bps = await client.request("setBreakpoints", { lines: [1] });
    const bpBody = bps.body as { breakpoints: { verified: boolean; message?: string }[] };
    assert.equal(bpBody.breakpoints[0]!.verified, false);
    assert.match(bpBody.breakpoints[0]!.message ?? "", /no statement/);
    await client.request("disconnect", {});
  });

  it("streams the module's stdout as output events and runs to exit", async () => {
    const src = `fn main() -> i32 {
  println("debugger sees this");
  0
}`;
    const client = new DapClientStub();
    await client.request("initialize", {});
    const launch = await client.request("launch", { source: src, path: "p.rho" });
    assert.equal(launch.success, true);
    await client.request("configurationDone");
    const output = await client.waitEvent("output");
    assert.ok(output !== undefined, "the module's write surfaces as an output event");
    assert.match((output!.body as { output: string }).output, /debugger sees this/);
    const exited = await client.waitEvent("exited");
    assert.ok(exited !== undefined);
    assert.equal((exited!.body as { exitCode: number }).exitCode, 0);
    await client.request("disconnect", {});
  });

  it("answers unknown commands with a failed response naming the command", async () => {
    const client = new DapClientStub();
    const reply = await client.request("restartFrame", { frameId: 0 });
    assert.equal(reply.success, false);
    assert.match(reply.message ?? "", /restartFrame/);
  });

  it("advertises setVariable and conditional breakpoints on initialize", async () => {
    const client = new DapClientStub();
    const init = await client.request("initialize", { adapterID: "rho" });
    assert.equal((init.body as { supportsSetVariable: boolean }).supportsSetVariable, true);
    assert.equal((init.body as { supportsConditionalBreakpoints: boolean }).supportsConditionalBreakpoints, true);
  });

  const SET_PROGRAM = `fn main() -> i32 {
  let mut total = 0;
  let mut i = 0;
  while i < 3 {
    total += i * 10;
    i += 1;
  }
  total
}`;

  it("writes a visible local through setVariable, and the run's result carries the write", async () => {
    const client = new DapClientStub();
    await client.request("initialize", {});
    await client.waitEvent("initialized");
    const launch = await client.request("launch", { source: SET_PROGRAM, path: "set.rho" });
    assert.equal(launch.success, true);
    const bpLine = lineOf(SET_PROGRAM, "total += i * 10;");
    const bps = await client.request("setBreakpoints", { lines: [bpLine] });
    assert.equal((bps.body as { breakpoints: { verified: boolean }[] }).breakpoints[0]!.verified, true);
    await client.request("configurationDone");
    await client.waitEvent("stopped");

    // The write lands in linear memory: the panel reads it back...
    const scopes = await client.request("scopes", { frameId: 0 });
    const ref = (scopes.body as { scopes: { variablesReference: number }[] }).scopes[0]!.variablesReference;
    const set = await client.request("setVariable", { variablesReference: ref, name: "total", value: "100" });
    assert.equal(set.success, true, `setVariable: ${set.message ?? ""}`);
    assert.equal((set.body as { value: string }).value, "100", "the display is the value as re-decoded");
    assert.deepEqual(await localsSorted(client), [
      ["i", "0"],
      ["total", "100"],
    ]);
    // ...evaluate agrees...
    const evalOk = await client.request("evaluate", { frameId: 0, expression: "total" });
    assert.equal((evalOk.body as { result: string }).result, "100");

    // ...and the program itself runs on with the written value: with the
    // breakpoints cleared, the loop adds 0, 10 and 20 to the written 100,
    // so main returns 130.
    await client.request("setBreakpoints", { lines: [] });
    await client.request("continue", { threadId: 1 });
    const exited = await client.waitEvent("exited");
    assert.ok(exited !== undefined, "the run exits");
    assert.equal((exited!.body as { exitCode: number }).exitCode, 130);
    await client.request("disconnect", {});

    // A second session proves the refusal shapes: a non-scalar value text,
    // a name that is not visible, and a write with no paused frame.
    const client2 = new DapClientStub();
    await client2.request("initialize", {});
    await client2.waitEvent("initialized");
    await client2.request("launch", { source: SET_PROGRAM, path: "set2.rho" });
    await client2.request("setBreakpoints", { lines: [bpLine] });
    await client2.request("configurationDone");
    await client2.waitEvent("stopped");
    const badValue = await client2.request("setVariable", { name: "total", value: "not-a-number" });
    assert.equal(badValue.success, false);
    assert.match(badValue.message ?? "", /not a whole number/);
    const badName = await client2.request("setVariable", { name: "ghost", value: "1" });
    assert.equal(badName.success, false);
    assert.match(badName.message ?? "", /is not visible/);
    await client2.request("disconnect", {});
    const client3 = new DapClientStub();
    await client3.request("initialize", {});
    const noFrame = await client3.request("setVariable", { name: "x", value: "1" });
    assert.equal(noFrame.success, false);
    assert.match(noFrame.message ?? "", /paused frame/);
    await client3.request("disconnect", {});
  });

  it("honors a conditional breakpoint: the iterations the condition refuses never stop", async () => {
    const client = new DapClientStub();
    await client.request("initialize", {});
    await client.waitEvent("initialized");
    const launch = await client.request("launch", { source: SET_PROGRAM, path: "cond.rho" });
    assert.equal(launch.success, true);
    const bpLine = lineOf(SET_PROGRAM, "total += i * 10;");
    // The condition refuses i = 0 and i = 1: the FIRST stop carries i = 2.
    const bps = await client.request("setBreakpoints", {
      source: { path: "cond.rho" },
      breakpoints: [{ line: bpLine, condition: "i >= 2" }],
    });
    assert.equal(bps.success, true);
    const bpBody = bps.body as { breakpoints: { verified: boolean; line: number; condition?: string }[] };
    assert.equal(bpBody.breakpoints[0]!.verified, true);
    assert.equal(bpBody.breakpoints[0]!.condition, "i >= 2");
    await client.request("configurationDone");
    const stopped = await client.waitEvent("stopped");
    assert.ok(stopped !== undefined, "the debuggee stops once the condition first holds");
    const evalAt = await client.request("evaluate", { frameId: 0, expression: "i" });
    assert.equal((evalAt.body as { result: string }).result, "2", "the skipped iterations never stopped");
    // Exactly one stopped event for the whole run: the refused iterations
    // resumed silently, no event was emitted for them.
    await client.request("continue", { threadId: 1 });
    const exited = await client.waitEvent("exited");
    assert.ok(exited !== undefined, "the run exits clean");
    assert.equal(client.events("stopped").length, 1, JSON.stringify(client.events("stopped").map((e) => e.body)));
    await client.request("disconnect", {});
  });

  it("a condition that never holds runs to exit without a stop, and an unparseable one is unverified", async () => {
    const client = new DapClientStub();
    await client.request("initialize", {});
    await client.waitEvent("initialized");
    await client.request("launch", { source: SET_PROGRAM, path: "never.rho" });
    const bpLine = lineOf(SET_PROGRAM, "total += i * 10;");
    const bps = await client.request("setBreakpoints", {
      breakpoints: [{ line: bpLine, condition: "i > 99" }],
    });
    assert.equal((bps.body as { breakpoints: { verified: boolean }[] }).breakpoints[0]!.verified, true);
    await client.request("configurationDone");
    const exited = await client.waitEvent("exited");
    assert.ok(exited !== undefined, "the run finishes with the breakpoint never firing");
    assert.equal((exited!.body as { exitCode: number }).exitCode, 30, "the program's own result");
    assert.equal(client.events("stopped").length, 0, "no stopped event ever fires");
    await client.request("disconnect", {});

    // An unparseable condition can never hit: the breakpoint answers
    // unverified with the reason, the message the editor shows.
    const client2 = new DapClientStub();
    await client2.request("initialize", {});
    await client2.waitEvent("initialized");
    await client2.request("launch", { source: SET_PROGRAM, path: "badcond.rho" });
    const bad = await client2.request("setBreakpoints", {
      breakpoints: [{ line: bpLine, condition: "i ==" }],
    });
    const badBody = bad.body as { breakpoints: { verified: boolean; message?: string }[] };
    assert.equal(badBody.breakpoints[0]!.verified, false);
    assert.match(badBody.breakpoints[0]!.message ?? "", /condition/);
    // A bare boolean local is a condition too: `flag` hits when it reads
    // true.
    const flagProgram = `fn main() -> i32 {
  let mut flag = false;
  let mut n = 0;
  while n < 3 {
    flag = n == 1;
    n += 1;
  }
  n
}`;
    await client2.request("disconnect", {});
    const client3 = new DapClientStub();
    await client3.request("initialize", {});
    await client3.waitEvent("initialized");
    const launch3 = await client3.request("launch", { source: flagProgram, path: "flag.rho" });
    assert.equal(launch3.success, true);
    const nLine = lineOf(flagProgram, "n += 1;");
    const flagBps = await client3.request("setBreakpoints", {
      breakpoints: [{ line: nLine, condition: "flag" }],
    });
    assert.equal((flagBps.body as { breakpoints: { verified: boolean }[] }).breakpoints[0]!.verified, true);
    await client3.request("configurationDone");
    await client3.waitEvent("stopped");
    const nEval = await client3.request("evaluate", { frameId: 0, expression: "n" });
    assert.equal((nEval.body as { result: string }).result, "1", "the bare condition fires on the true iteration");
    await client3.request("continue", { threadId: 1 });
    await client3.waitEvent("exited");
    assert.equal(client3.events("stopped").length, 1);
    await client3.request("disconnect", {});
  });

  it("refuses a launch without a program or source, a readerless program launch, and a missing program file, and keeps serving", async () => {
    const client = new DapClientStub();
    await client.request("initialize", {});
    const noArgs = await client.request("launch", {});
    assert.equal(noArgs.success, false);
    assert.match(noArgs.message ?? "", /launch needs 'program' or 'source'/);
    const noReader = await client.request("launch", { program: "app.rho" });
    assert.equal(noReader.success, false);
    assert.match(noReader.message ?? "", /needs a file reader/);

    // A launch by program through the real reader: the missing file turns
    // into the failed response (the read's error text names the path), the
    // request never hangs.
    const disk = new DapClientStub({ readFile: async (p) => readFileSync(p, "utf8") });
    await disk.request("initialize", {});
    const missing = await disk.request("launch", { program: "/nonexistent-dir-for-dap/app.rho" });
    assert.equal(missing.success, false);
    assert.match(missing.message ?? "", /app\.rho/);
    // The server is unharmed: the next requests are answered, and a good
    // launch still starts a run.
    const after = await disk.request("threads", {});
    assert.equal(after.success, true);
    const launch = await disk.request("launch", { source: LOOP_PROGRAM, path: "loop.rho" });
    assert.equal(launch.success, true);
    await disk.request("disconnect", {});
  });

  it("launches by program path: the frame's source names the file and carries the path", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rho-dap-"));
    const program = join(dir, "launch.rho");
    await writeFile(program, LOOP_PROGRAM, "utf8");
    try {
      const client = new DapClientStub({ readFile: async (p) => readFileSync(p, "utf8") });
      await client.request("initialize", {});
      const launch = await client.request("launch", { program });
      assert.equal(launch.success, true, `launch: ${launch.message ?? ""}`);
      const bpLine = lineOf(LOOP_PROGRAM, "total += i * 10;");
      await client.request("setBreakpoints", { lines: [bpLine] });
      await client.request("configurationDone");
      await client.waitEvent("stopped");
      const trace = await client.request("stackTrace", { threadId: 1 });
      const frame = (trace.body as { stackFrames: { source: { name?: string; path?: string; sourceReference: number } }[] }).stackFrames[0]!;
      assert.equal(frame.source.name, "launch.rho", "the source name is the path's basename");
      assert.equal(frame.source.path, program);
      assert.equal(frame.source.sourceReference, 0);
      await client.request("disconnect", {});
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("names the source program.rho and drops the path field when the launch carries no path", async () => {
    const client = new DapClientStub();
    await client.request("initialize", {});
    const launch = await client.request("launch", { source: LOOP_PROGRAM });
    assert.equal(launch.success, true);
    const bpLine = lineOf(LOOP_PROGRAM, "total += i * 10;");
    await client.request("setBreakpoints", { lines: [bpLine] });
    await client.request("configurationDone");
    await client.waitEvent("stopped");
    const trace = await client.request("stackTrace", { threadId: 1 });
    const frame = (trace.body as { stackFrames: { source: { name?: string; path?: string } }[] }).stackFrames[0]!;
    assert.equal(frame.source.name, "program.rho");
    assert.equal(frame.source.path, undefined);
    await client.request("disconnect", {});
  });

  it("stops on entry at main's first statement, before any of it runs", async () => {
    const client = new DapClientStub();
    await client.request("initialize", {});
    const launch = await client.request("launch", { source: LOOP_PROGRAM, path: "loop.rho", stopOnEntry: true });
    assert.equal(launch.success, true);
    const bpLine = lineOf(LOOP_PROGRAM, "total += i * 10;");
    await client.request("setBreakpoints", { lines: [bpLine] });
    await client.request("configurationDone");
    const stopped = await client.waitEvent("stopped");
    assert.ok(stopped !== undefined, "the entry stop fires");
    assert.equal((stopped!.body as { reason: string }).reason, "breakpoint");
    assert.equal((stopped!.body as { description: string }).description, "paused at main");
    assert.equal((stopped!.body as { allThreadsStopped: boolean }).allThreadsStopped, true);
    const trace = await client.request("stackTrace", { threadId: 1 });
    const frame = (trace.body as { stackFrames: { line: number; column: number }[] }).stackFrames[0]!;
    // Main's first statement site is `let mut total = 0;`, whose head sits
    // at column 3.
    assert.equal(frame.line, lineOf(LOOP_PROGRAM, "let mut total = 0;"));
    assert.equal(frame.column, 3);
    // The boundary precedes the statement: nothing is live yet.
    assert.deepEqual(await localsSorted(client), []);
    // The resume lands on the armed breakpoint — which fires at EVERY loop
    // iteration — and the last continue finishes the run.
    await client.request("continue", { threadId: 1 });
    const firstBreak = await client.waitEventCount("stopped", 2);
    assert.ok(firstBreak !== undefined, "the breakpoint fires after the entry stop");
    assert.deepEqual(await localsSorted(client), [
      ["i", "0"],
      ["total", "0"],
    ]);
    await client.request("continue", { threadId: 1 });
    const secondBreak = await client.waitEventCount("stopped", 3);
    assert.ok(secondBreak !== undefined, "the breakpoint fires on the second iteration");
    assert.deepEqual(await localsSorted(client), [
      ["i", "1"],
      ["total", "0"],
    ]);
    await client.request("continue", { threadId: 1 });
    const thirdBreak = await client.waitEventCount("stopped", 4);
    assert.ok(thirdBreak !== undefined, "the breakpoint fires on the third iteration");
    assert.deepEqual(await localsSorted(client), [
      ["i", "2"],
      ["total", "10"],
    ]);
    await client.request("continue", { threadId: 1 });
    const exited = await client.waitEvent("exited");
    assert.ok(exited !== undefined);
    assert.equal((exited!.body as { exitCode: number }).exitCode, 30);
    await client.request("disconnect", {});
  });

  it("answers threads everywhere, keeps stackTrace empty without a stop, and refuses frame work while nothing is paused", async () => {
    const client = new DapClientStub();
    await client.request("initialize", {});
    // Before any launch: one main thread, no frames, no paused-frame work.
    const threads = await client.request("threads", {});
    assert.deepEqual(threads.body, { threads: [{ id: 1, name: "main" }] });
    const trace = await client.request("stackTrace", { threadId: 1 });
    assert.deepEqual(trace.body, { stackFrames: [], totalFrames: 0 });
    const scopes = await client.request("scopes", { frameId: 0 });
    assert.equal(scopes.success, false);
    assert.match(scopes.message ?? "", /no paused frame/);
    const cont = await client.request("continue", { threadId: 1 });
    assert.equal(cont.success, false);
    assert.match(cont.message ?? "", /cannot continue/);
    const step = await client.request("next", { threadId: 1 });
    assert.equal(step.success, false);
    assert.match(step.message ?? "", /cannot next/);
    const evalNoFrame = await client.request("evaluate", { expression: "x" });
    assert.equal(evalNoFrame.success, false);
    assert.match(evalNoFrame.message ?? "", /needs a paused frame/);

    // Run a program to exit with no breakpoints: the same laws hold after
    // the run, and the refusal names the exit.
    await client.request("launch", { source: LOOP_PROGRAM, path: "loop.rho" });
    await client.request("configurationDone");
    const exited = await client.waitEvent("exited");
    assert.ok(exited !== undefined);
    const threadsAfter = await client.request("threads", {});
    assert.deepEqual(threadsAfter.body, { threads: [{ id: 1, name: "main" }] });
    const traceAfter = await client.request("stackTrace", { threadId: 1 });
    assert.deepEqual(traceAfter.body, { stackFrames: [], totalFrames: 0 });
    const contAfter = await client.request("continue", { threadId: 1 });
    assert.equal(contAfter.success, false);
    assert.match(contAfter.message ?? "", /running or exited/);
    // The exception-breakpoint upload is a no-op success.
    const exc = await client.request("setExceptionBreakpoints", { filters: ["all"] });
    assert.equal(exc.success, true);
    assert.deepEqual(exc.body, { breakpoints: [] });
    await client.request("disconnect", {});
  });

  it("answers unverified for a breakpoint set before launch; the re-sent set is what arms", async () => {
    const client = new DapClientStub();
    await client.request("initialize", {});
    const bpLine = lineOf(LOOP_PROGRAM, "total += i * 10;");
    // Before any launch there is no compiled section: every line answers
    // unverified and arms nothing — the client re-sends after launch.
    const early = await client.request("setBreakpoints", { lines: [bpLine, 9999] });
    assert.equal(early.success, true);
    const earlyBody = early.body as { breakpoints: { verified: boolean; line: number }[] };
    assert.deepEqual(
      earlyBody.breakpoints.map((b) => [b.verified, b.line]),
      [[false, bpLine], [false, 9999]],
    );
    assert.equal(client.server.pendingBreakpointLines.length, 2);
    assert.equal(client.server.isRunning, false);

    const launch = await client.request("launch", { source: LOOP_PROGRAM, path: "loop.rho" });
    assert.equal(launch.success, true);
    assert.equal(client.server.isRunning, false, "launch alone does not run the debuggee");
    const again = await client.request("setBreakpoints", { lines: [bpLine] });
    const againBody = again.body as { breakpoints: { verified: boolean; line: number }[] };
    assert.deepEqual([againBody.breakpoints[0]!.verified, againBody.breakpoints[0]!.line], [true, bpLine]);
    await client.request("configurationDone");
    assert.equal(client.server.isRunning, true);
    const stopped = await client.waitEvent("stopped");
    assert.ok(stopped !== undefined, "the re-sent breakpoint arms and fires");

    // An upload with neither field clears the set: the run finishes with
    // no further stop.
    const cleared = await client.request("setBreakpoints", {});
    assert.equal(cleared.success, true);
    assert.deepEqual(cleared.body, { breakpoints: [] });
    assert.equal(client.server.pendingBreakpointLines.length, 0);
    await client.request("continue", { threadId: 1 });
    const exited = await client.waitEvent("exited");
    assert.ok(exited !== undefined);
    assert.equal(client.events("stopped").length, 1);
    await client.request("disconnect", {});
  });

  it("renders every spilled shape: scalars plain, strings and chars quoted, collections and structs summarized", async () => {
    const client = new DapClientStub();
    await client.request("initialize", {});
    await client.waitEvent("initialized");
    const launch = await client.request("launch", { source: SHAPES_PROGRAM, path: "shapes.rho" });
    assert.equal(launch.success, true, `launch: ${launch.message ?? ""}`);
    const bpLine = lineOf(SHAPES_PROGRAM, 'println("mark");');
    const bps = await client.request("setBreakpoints", { lines: [bpLine] });
    assert.equal((bps.body as { breakpoints: { verified: boolean }[] }).breakpoints[0]!.verified, true);
    await client.request("configurationDone");
    await client.waitEvent("stopped");

    const scopes = await client.request("scopes", { frameId: 0 });
    const ref = (scopes.body as { scopes: { variablesReference: number }[] }).scopes[0]!.variablesReference;
    const vars = await client.request("variables", { variablesReference: ref });
    const variables = (vars.body as { variables: { name: string; value: string; variablesReference: number }[] }).variables;
    const byName = new Map(variables.map((v) => [v.name, v]));
    // The spill's order is the panel's order (declaration order here).
    assert.deepEqual(variables.map((v) => v.name), ["n", "big", "f", "flag", "c", "s", "a", "m", "o", "t"]);
    // Scalars read plain, an i64 carries its suffix, a float round-trips,
    // a bool spells true/false.
    assert.equal(byName.get("n")!.value, "42");
    assert.equal(byName.get("big")!.value, "7i64");
    assert.equal(byName.get("f")!.value, "1.5");
    assert.equal(byName.get("flag")!.value, "true");
    // Chars and strings render JSON-quoted.
    assert.equal(byName.get("c")!.value, '"x"');
    assert.equal(byName.get("s")!.value, '"hi"');
    // Collections, structs and tuples summarize as `<type> @<address>`:
    // the section carries no field layouts, so there is nothing to expand.
    assert.match(byName.get("a")!.value, /^Array\[i32\] @[0-9]+$/);
    assert.match(byName.get("m")!.value, /^Map\[string, i32\] @[0-9]+$/);
    assert.match(byName.get("o")!.value, /^Order @[0-9]+$/);
    assert.match(byName.get("t")!.value, /^\(i32, string\) @[0-9]+$/);
    for (const v of variables) assert.equal(v.variablesReference, 0, `${v.name} is a leaf`);
    // An enum-typed local is not spilled at all: the panel cannot show it.
    assert.equal(byName.has("sh"), false);

    // Evaluate agrees with the panel for the shapes it answers, trims the
    // expression, and refuses anything that is not a bare visible name.
    const evalString = await client.request("evaluate", { frameId: 0, expression: "s" });
    assert.equal((evalString.body as { result: string }).result, '"hi"');
    const evalI64 = await client.request("evaluate", { frameId: 0, expression: "big" });
    assert.equal((evalI64.body as { result: string }).result, "7i64");
    const evalBool = await client.request("evaluate", { frameId: 0, expression: "flag" });
    assert.equal((evalBool.body as { result: string }).result, "true");
    const evalCollection = await client.request("evaluate", { frameId: 0, expression: "a" });
    assert.match((evalCollection.body as { result: string }).result, /^Array\[i32\] @[0-9]+$/);
    const evalExpr = await client.request("evaluate", { frameId: 0, expression: "n + 1" });
    assert.equal(evalExpr.success, false);
    assert.match(evalExpr.message ?? "", /does not resolve/);
    const evalTrimmed = await client.request("evaluate", { frameId: 0, expression: "  n  " });
    assert.equal((evalTrimmed.body as { result: string }).result, "42");
    await client.request("disconnect", {});
  });

  it("a trapping run exits without a stop, and the frames are gone afterwards", async () => {
    const client = new DapClientStub();
    await client.request("initialize", {});
    const launch = await client.request("launch", { source: TRAP_PROGRAM, path: "trap.rho" });
    assert.equal(launch.success, true);
    await client.request("configurationDone");
    const exited = await client.waitEvent("exited");
    assert.ok(exited !== undefined, "the trap surfaces as the exit pair");
    assert.equal((exited!.body as { exitCode: number }).exitCode, 1);
    assert.equal(client.events("stopped").length, 0, "a trap is not a stop: no stopped event");
    const terminated = await client.waitEvent("terminated");
    assert.ok(terminated !== undefined);
    const trace = await client.request("stackTrace", { threadId: 1 });
    assert.deepEqual(trace.body, { stackFrames: [], totalFrames: 0 });
    await client.request("disconnect", {});
  });

  it("main's negative return wraps into the exit code's low byte", async () => {
    const client = new DapClientStub();
    await client.request("initialize", {});
    await client.request("launch", { source: NEG_EXIT_PROGRAM, path: "neg.rho" });
    await client.request("configurationDone");
    const exited = await client.waitEvent("exited");
    assert.ok(exited !== undefined);
    assert.equal((exited!.body as { exitCode: number }).exitCode, 255);
    const terminated = await client.waitEvent("terminated");
    assert.ok(terminated !== undefined);
    await client.request("disconnect", {});
  });

  it("output events carry both print channels under the stdout category, and all precede the exit pair", async () => {
    const client = new DapClientStub();
    await client.request("initialize", {});
    await client.request("launch", { source: STDERR_PROGRAM, path: "fd.rho" });
    await client.request("configurationDone");
    const exited = await client.waitEvent("exited");
    assert.ok(exited !== undefined);
    const terminated = await client.waitEvent("terminated");
    assert.ok(terminated !== undefined);
    // The adapter's single output channel carries stdout and stderr alike,
    // every event under the stdout category.
    const outputs = client.events("output");
    assert.ok(outputs.length >= 4, `both writes arrived: ${outputs.length}`);
    for (const o of outputs) assert.equal((o.body as { category: string }).category, "stdout");
    const text = outputs.map((o) => (o.body as { output: string }).output).join("");
    assert.equal(text, "to stdout\nto stderr\n");
    // Ordering: every output precedes the exited event, exited precedes
    // terminated.
    const kinds = client.messages.map((m) => (m.type === "event" ? `event:${m.event}` : m.type));
    const lastOutput = kinds.lastIndexOf("event:output");
    const exitedAt = kinds.indexOf("event:exited");
    const terminatedAt = kinds.indexOf("event:terminated");
    assert.ok(lastOutput !== -1 && lastOutput < exitedAt, "the output completes before the exit");
    assert.ok(exitedAt < terminatedAt, "exited precedes terminated");
    await client.request("disconnect", {});
  });

  it("sequences every outgoing message and answers initialize before the initialized event", async () => {
    const client = new DapClientStub();
    const init = await client.request("initialize", { adapterID: "rho" });
    // The response lands first; the initialized event follows it.
    assert.equal(client.messages[0]!.type, "response");
    assert.equal((client.messages[0] as DapResponse).request_seq, init.request_seq);
    assert.equal((client.messages[0] as DapResponse).command, "initialize");
    assert.equal(client.messages[1]!.type, "event");
    assert.equal((client.messages[1] as DapEvent).event, "initialized");
    // Across a whole session every outgoing message carries the next
    // sequence number.
    await client.request("launch", { source: LOOP_PROGRAM, path: "loop.rho" });
    await client.request("setBreakpoints", { lines: [2] });
    await client.request("configurationDone");
    await client.waitEvent("stopped");
    await client.request("disconnect", {});
    let expected = 1;
    for (const msg of client.messages) {
      assert.equal(msg.seq, expected, "sequence numbers increase by one");
      expected += 1;
    }
  });

  it("configurationDone before a launch answers success and starts nothing until the one after the launch", async () => {
    const client = new DapClientStub();
    await client.request("initialize", {});
    const early = await client.request("configurationDone");
    assert.equal(early.success, true);
    const launch = await client.request("launch", { source: LOOP_PROGRAM, path: "loop.rho" });
    assert.equal(launch.success, true);
    // Nothing runs: the start waits for the configurationDone that follows
    // the launch.
    assert.equal(client.events("exited").length, 0);
    assert.equal(client.events("stopped").length, 0);
    const started = await client.request("configurationDone");
    assert.equal(started.success, true);
    const exited = await client.waitEvent("exited");
    assert.ok(exited !== undefined, "the configurationDone after the launch starts the run");
    await client.request("disconnect", {});
  });

  it("a relaunch runs free of the previous run's breakpoints", async () => {
    const client = new DapClientStub();
    await client.request("initialize", {});
    await client.waitEvent("initialized");
    const launch = await client.request("launch", { source: LOOP_PROGRAM, path: "loop.rho" });
    assert.equal(launch.success, true);
    const bpLine = lineOf(LOOP_PROGRAM, "total += i * 10;");
    await client.request("setBreakpoints", { lines: [bpLine] });
    await client.request("configurationDone");
    const stopped = await client.waitEvent("stopped");
    assert.ok(stopped !== undefined, "the first run stops at the breakpoint");
    // The client launches the same program again without re-sending
    // breakpoints: the rerun inherits nothing from the run it replaced.
    const relaunch = await client.request("launch", { source: LOOP_PROGRAM, path: "loop.rho" });
    assert.equal(relaunch.success, true);
    await client.request("configurationDone");
    const exited = await client.waitEvent("exited");
    assert.ok(exited !== undefined, "the rerun exits clean");
    assert.equal((exited!.body as { exitCode: number }).exitCode, 30);
    assert.equal(client.events("stopped").length, 1, "the rerun never stops: no breakpoint carried over");
    await client.request("disconnect", {});
  });

  it("disconnect mid-run tears the debuggee down and keeps the server serving; terminate signals the death", async () => {
    const client = new DapClientStub();
    await client.request("initialize", {});
    const launch = await client.request("launch", { source: LONG_PROGRAM, path: "long.rho" });
    assert.equal(launch.success, true);
    await client.request("configurationDone");
    // The run is live: the disconnect kills the debuggee where it stands.
    const off = await client.request("disconnect", {});
    assert.equal(off.success, true);
    const after = await client.request("threads", {});
    assert.equal(after.success, true, "the server answers past the disconnect");
    const again = await client.request("disconnect", {});
    assert.equal(again.success, true, "a second disconnect is a no-op success");

    // Terminate is the same teardown plus the terminated event the client
    // waits for.
    const client2 = new DapClientStub();
    await client2.request("initialize", {});
    await client2.request("launch", { source: LOOP_PROGRAM, path: "loop.rho" });
    const bpLine = lineOf(LOOP_PROGRAM, "total += i * 10;");
    await client2.request("setBreakpoints", { lines: [bpLine] });
    await client2.request("configurationDone");
    await client2.waitEvent("stopped");
    assert.equal(client2.events("terminated").length, 0);
    const term = await client2.request("terminate", {});
    assert.equal(term.success, true);
    const terminated = await client2.waitEvent("terminated");
    assert.ok(terminated !== undefined, "terminate reports the debuggee's death");
    const cont = await client2.request("continue", { threadId: 1 });
    assert.equal(cont.success, false, "nothing resumes after the teardown");
    await client2.request("disconnect", {});
  });

  it("a launch carrying unknown keys ignores them and honors the known ones", async () => {
    // The adapter's launch contract is the four keys of DapLaunchArgs; a
    // client that sends extra keys (a VS Code template's engine/args/env, a
    // hand-written workers knob) is answered as if they were not there —
    // the law is silent acceptance, the same law every DAP adapter keeps
    // for options it does not implement (a refused launch would break the
    // stock launch.json templates the extension ships). The keys the
    // adapter DOES implement still work: the entry stop fires, the
    // breakpoint arms, the run exits with the program's own status.
    const client = new DapClientStub();
    await client.request("initialize", {});
    await client.waitEvent("initialized");
    const launch = await client.request("launch", {
      source: LOOP_PROGRAM,
      path: "loop.rho",
      stopOnEntry: true,
      // The keys DapLaunchArgs does not name.
      engine: "v8",
      args: ["--verbose", "42"],
      env: { RHO_DEBUG: "1" },
      workers: 4,
      type: "rho",
      request: "launch",
    });
    assert.equal(launch.success, true, `launch: ${launch.message ?? ""}`);
    assert.equal((launch.body as { rhoSource: boolean }).rhoSource, true, "unknown keys do not degrade the launch");
    await client.request("configurationDone");
    const stopped = await client.waitEvent("stopped");
    assert.ok(stopped !== undefined, "stopOnEntry still fires past the unknown keys");
    assert.equal((stopped!.body as { description: string }).description, "paused at main");
    // No breakpoints arm: the one resume runs to the program's own exit.
    await client.request("continue", { threadId: 1 });
    const exited = await client.waitEvent("exited");
    assert.ok(exited !== undefined, "the run completes");
    assert.equal((exited!.body as { exitCode: number }).exitCode, 30, "the program's own result");
    await client.request("disconnect", {});
  });

  it("a program whose extern imports the debug chain cannot bind: the run dies naming the import, the server keeps serving", async () => {
    // A debuggee that declares a custom extern group: the compile succeeds
    // (extern declarations need no host at compile time), the launch
    // succeeds — and the debug chain serves only its own step hook, so the
    // instantiation fails in the debuggee. What the user sees is the
    // run's death story: the engine's own missing-import error (the
    // namespace named) as the adapter's stderr voice, ahead of the
    // exited(1)/terminated pair — no stopped event, no fabricated stack.
    const src = `extern "custom_ns" fn answer() -> i32;

fn main() -> i32 {
  let mut total = 0;
  let mut i = 0;
  while i < 3 {
    total += i * 10;
    i += 1;
  }
  total + answer()
}
`;
    const client = new DapClientStub();
    await client.request("initialize", {});
    const launch = await client.request("launch", { source: src, path: "custom.rho" });
    assert.equal(launch.success, true, `launch: ${launch.message ?? ""}`);
    assert.equal((launch.body as { rhoSource: boolean }).rhoSource, true);
    await client.request("configurationDone");
    const exited = await client.waitEvent("exited");
    assert.ok(exited !== undefined, "the unbindable import ends the run");
    assert.equal((exited!.body as { exitCode: number }).exitCode, 1);
    const terminated = await client.waitEvent("terminated");
    assert.ok(terminated !== undefined);
    assert.equal(client.events("stopped").length, 0, "a failed instantiation is never a stop");
    // The stderr voice names the missing namespace — the refusal the user
    // reads (the engine's own missing-import error, the pair named).
    const stderr = client
      .events("output")
      .filter((o) => (o.body as { category?: string }).category === "stderr")
      .map((o) => (o.body as { output: string }).output)
      .join("");
    assert.match(stderr, /custom_ns/, `the refusal names the missing namespace: ${stderr}`);
    assert.match(stderr, /[Ii]mport/, `the engine's import error: ${stderr}`);
    // The server is unharmed: threads answers, and a good launch still runs.
    const threads = await client.request("threads", {});
    assert.equal(threads.success, true);
    const good = await client.request("launch", { source: LOOP_PROGRAM, path: "loop.rho" });
    assert.equal(good.success, true);
    await client.request("configurationDone");
    const okExit = await client.waitEventCount("exited", 2);
    assert.ok(okExit !== undefined, "the next launch runs to its exit");
    assert.equal((okExit!.body as { exitCode: number }).exitCode, 30);
    await client.request("disconnect", {});
  });

  it("answers malformed requests with failures or empty successes and keeps serving", async () => {
    const client = new DapClientStub();
    await client.request("initialize", {});
    // A garbage variablesReference answers an empty success, not an error.
    const vars = await client.request("variables", { variablesReference: "garbage" });
    assert.equal(vars.success, true);
    assert.deepEqual(vars.body, { variables: [] });
    // An evaluate without an expression is still an evaluate: the
    // paused-frame guard answers before the expression ever resolves.
    const evalEmpty = await client.request("evaluate", {});
    assert.equal(evalEmpty.success, false);
    assert.match(evalEmpty.message ?? "", /needs a paused frame/);
    // A scopes request without a frame id is refused like any other
    // no-paused-frame ask.
    const scopes = await client.request("scopes", {});
    assert.equal(scopes.success, false);
    // The server is unharmed: a full session still runs to a stop.
    await client.request("launch", { source: LOOP_PROGRAM, path: "loop.rho" });
    const bpLine = lineOf(LOOP_PROGRAM, "total += i * 10;");
    await client.request("setBreakpoints", { lines: [bpLine] });
    await client.request("configurationDone");
    const stopped = await client.waitEvent("stopped");
    assert.ok(stopped !== undefined, "the session works after the malformed traffic");
    await client.request("disconnect", {});
  });
});

describe("the rho-dap stdio framing", () => {
  it("frames responses with Content-Length, skips a garbage body, and keeps serving", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on("data", (chunk: Buffer) => chunks.push(chunk));
    const done = new Promise<void>((resolve) => startDapServer(input, output, resolve));
    const send = (body: string): void => {
      input.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    };
    send(JSON.stringify({ seq: 0, type: "request", command: "initialize", arguments: { adapterID: "rho" } }));
    // A framed message whose JSON does not parse is skipped: no response,
    // no crash. The next request arrives split across two writes (header
    // and body) and must still be reassembled and answered.
    const garbage = '{"broken":oup';
    input.write(`Content-Length: ${Buffer.byteLength(garbage)}\r\n\r\n${garbage}`);
    input.write(`Content-Length: ${Buffer.byteLength('{"seq":1,"type":"request","command":"threads"}')}\r\n\r\n`);
    input.write('{"seq":1,"type":"request","command":"threads"}');

    // Walk the outgoing frames back until the threads response arrives;
    // the walk itself is the Content-Length check (a wrong length would
    // desync the parse).
    const frames: Record<string, unknown>[] = [];
    const deadline = Date.now() + 10000;
    for (;;) {
      let buf = Buffer.concat(chunks);
      const parsed: Record<string, unknown>[] = [];
      for (;;) {
        const head = buf.indexOf("\r\n\r\n");
        if (head === -1) break;
        const header = buf.subarray(0, head).toString("utf8");
        const length = Number(/Content-Length: (\d+)/.exec(header)?.[1]);
        if (!Number.isInteger(length) || head + 4 + length > buf.length) break;
        parsed.push(JSON.parse(buf.subarray(head + 4, head + 4 + length).toString("utf8")) as Record<string, unknown>);
        buf = buf.subarray(head + 4 + length);
      }
      frames.length = 0;
      frames.push(...parsed);
      if (frames.some((f) => f.type === "response" && f.command === "threads")) break;
      if (Date.now() > deadline) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(frames.length >= 2, "the initialize pair and the threads response all arrived framed");
    assert.equal(frames[0]!.type, "response");
    assert.equal((frames[0] as { command: string }).command, "initialize");
    assert.equal(frames[1]!.type, "event");
    assert.equal((frames[1] as { event: string }).event, "initialized");
    const threads = frames.find((f) => f.type === "response" && f.command === "threads");
    assert.ok(threads !== undefined, "the request after the garbage body is answered");
    input.end();
    await done;
  });
});
