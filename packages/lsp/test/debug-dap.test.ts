import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, type Diagnostic } from "@play-rho/compiler";
import { DapServer, type DapEvent, type DapMessage, type DapRequest, type DapResponse } from "../src/debug/dap.js";
import { DebugSession } from "../src/debug/session.js";
import { offsetToPosition } from "../src/debug/section.js";
import { WorkerRunner } from "../src/debug/runner.js";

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

/** A DAP client stub: sends requests, collects everything that arrives. */
class DapClientStub {
  readonly messages: DapMessage[] = [];
  private seq = 100;
  private readonly waiters: ((msg: DapMessage) => void)[] = [];

  readonly server = new DapServer(new DebugSession(() => new WorkerRunner(), {
    compile: (source, path) => {
      const compiled = compile(source, {
        ...(path !== undefined ? { path } : {}),
        build: { debug: "full" },
      });
      return compiled.ok && compiled.wasm !== undefined
        ? { ok: true, wasm: compiled.wasm }
        : { ok: false, error: formatDiagnostics(compiled.diagnostics, source) };
    },
  }), (msg) => {
    this.messages.push(msg);
    for (const waiter of [...this.waiters]) waiter(msg);
  }, {});

  request(command: string, args?: Record<string, unknown>): Promise<DapResponse> {
    const request: DapRequest = { seq: this.seq++, type: "request", command, ...(args !== undefined ? { arguments: args } : {}) };
    return this.server.handle(request);
  }

  /** The next message matching the predicate, polling until the timeout. */
  async waitFor(predicate: (msg: DapMessage) => boolean, timeoutMs = 15000): Promise<DapMessage | undefined> {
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
  async waitEvent(name: string, timeoutMs = 15000): Promise<DapEvent | undefined> {
    const msg = await this.waitFor((m) => m.type === "event" && (m as DapEvent).event === name, timeoutMs);
    return msg as DapEvent | undefined;
  }

  /** Wait until `name` has arrived `count` times — a repeated stop must wait
   * for a NEW event, never settle for one the earlier waits already saw. */
  async waitEventCount(name: string, count: number, timeoutMs = 15000): Promise<DapEvent | undefined> {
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
});
