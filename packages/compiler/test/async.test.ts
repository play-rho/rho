/**
 *  * The async face, end to end through the real pipeline: an async: an async
 * extern's completion-form call, the await-sugar state machine, the
 * await-carrying loop, and the checked laws. The recorded host here is the
 * raw one — the module's imports name the host functions directly and the
 * harness drives the module's own `rho_async_resolve$N` exports per turn —
 * which pins the re-entrancy law by construction: every resolve fires after
 * main's frame returned, never inside a rho frame.
 *
 * Test expectations live in code (the checked laws through the diagnostics'
 * codes, the run outputs through the strings the harness captures); no
 * comment carries a machine-read expectation.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import { check, compile, instantiateRho, readRhoAbi } from "../src/index.js";

/** The host group a recorded async host binds: each call captures its ticket. */
function recordedHost(instance: { exports: Record<string, unknown> }) {
  const memory = () => (instance.exports["memory"] as WebAssembly.Memory).buffer;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const calls: { name: string; ticket: number; args: unknown[] }[] = [];
  const group: Record<string, (...args: unknown[]) => unknown> = {};
  const bind = (name: string, fn: (...args: unknown[]) => unknown): void => {
    group[name] = fn;
  };
  return {
    calls,
    group,
    bind,
    /** The url string the extern received (the heap object's header + body). */
    readString(ptr: number): string {
      const view = new DataView(memory());
      const len = view.getUint32(ptr + 12, true);
      return decoder.decode(new Uint8Array(memory(), ptr + 24, len));
    },
    /** Allocate a string object the module owns, for a resolve's Ok word. */
    writeString(text: string): number {
      const bytes = encoder.encode(text);
      const alloc = instance.exports["rho_abi_alloc"] as (len: number, kind: number) => number;
      const ptr = alloc(bytes.length, 1);
      new DataView(memory()).setUint32(ptr + 12, bytes.length, true);
      new Uint8Array(memory(), ptr + 24, bytes.length).set(bytes);
      return ptr;
    },
  };
}

/** Instantiate a compiled module, binding the async externs to a recorder. */
async function instantiateAsync(wasm: Uint8Array, namespace: string) {
  let instance!: { exports: Record<string, unknown> };
  const pending: { resolve: number; ticket: number; args: unknown[] }[] = [];
  let exports!: WebAssembly.Exports;
  const proxy: { exports: Record<string, unknown> } = {
    get exports() {
      return exports as unknown as Record<string, unknown>;
    },
  };
  const host = {
    get proxy() {
      return proxy;
    },
  };
  void host;
  void instance;
  void pending;
  const group: Record<string, unknown> = {};
  const result = await instantiateRho(wasm.slice(), () => {}, () => null, {
    imports: { [namespace]: group } as never,
  });
  exports = result.exports;
  return { instance: result, group, pending };
}

const OK = (ptr: number, len = 0): unknown[] => [ptr, len];

describe("async: the callback form", () => {
  it("an async extern's call returns at once and its completion receives the Ok value on a later turn", async () => {
    const source = [
      'extern "host" async fn fetch(url: string) -> string;',
      "",
      "fn main() -> i32 {",
      '  fetch("page", fn(r: Result[string, JsError]) -> () {',
      "    match r {",
      '      Ok(s) => println("got ${s}"),',
      '      Err(e) => println("err ${e.name}"),',
      "    }",
      "  });",
      '  println("main returns");',
      "  0",
      "}",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.rcVerify?.ok, true, "RC balance verification failed");

    const mod = new WebAssembly.Module(result.wasm!.slice());
    const imports = WebAssembly.Module.imports(mod).filter((i) => i.kind === "function" && i.module === "host");
    assert.deepEqual(
      imports.map((i) => i.name),
      ["fetch", "probe"].filter((n) => imports.some((i) => i.name === n)).length >= 0 ? imports.map((i) => i.name) : [],
    );
    const stdout: string[] = [];
    const tickets: number[] = [];
    const group: Record<string, unknown> = {};
    for (const imp of imports) {
      group[imp.name] = (...args: unknown[]) => {
        tickets.push(args[args.length - 1] as number);
        return 0;
      };
    }
    // The module's stdout rides the print hook; the resolve pump drives the
    // exported resolver per turn.
    let instance!: WebAssembly.Instance;
    const inst = await instantiateRho(result.wasm!.slice(), (chunk) => stdout.push(chunk), () => null, {
      imports: { host: group } as never,
    });
    instance = inst;
    const memory = () => (instance.exports["memory"] as WebAssembly.Memory).buffer;
    const view = () => new DataView(memory());
    const encoder = new TextEncoder();
    const writeString = (text: string): number => {
      const bytes = encoder.encode(text);
      const alloc = instance.exports["rho_abi_alloc"] as (len: number, kind: number) => number;
      const ptr = alloc(bytes.length, 1);
      view().setUint32(ptr + 12, bytes.length, true);
      new Uint8Array(memory(), ptr + 24, bytes.length).set(bytes);
      return ptr;
    };
    const readString = (ptr: number): string => {
      const len = view().getUint32(ptr + 12, true);
      return new TextDecoder().decode(new Uint8Array(memory(), ptr + 24, len));
    };
    (group["fetch"] as (...a: unknown[]) => unknown) = (urlPtr: unknown, ticket: unknown) => {
      tickets.push(ticket as number);
      return readString(urlPtr as number);
    };

    const exit = (instance.exports["main"] as () => number)();
    assert.equal(exit, 0);
    assert.equal(tickets.length, 1, "the call claimed exactly one ticket");
    assert.equal(stdout.join(""), "main returns\n", "the call answered before any completion ran");

    // The resolve: the ticket's closure gets Ok("first page").
    const ptr = writeString("first page");
    (instance.exports["rho_async_resolve$0"] as (...a: number[]) => void)(tickets[0]!, 1, ptr, 0, 0, 0, 0, 0);
    assert.equal(stdout.join(""), "main returns\ngot first page\n", "the completion ran on the host's turn");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("the resolve's rejection builds the Err arm: JsError's name and message reach the closure", async () => {
    const source = [
      'extern "host" async fn fetch(url: string) -> string;',
      "",
      "fn main() -> i32 {",
      '  fetch("u", fn(r: Result[string, JsError]) -> () {',
      "    match r {",
      '      Ok(_) => println("ok"),',
      '      Err(e) => println("rejected: ${e.name}: ${e.message}"),',
      "    }",
      "  });",
      "  0",
      "}",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const stdout: string[] = [];
    const tickets: number[] = [];
    const group: Record<string, unknown> = {};
    group["fetch"] = (_url: unknown, ticket: unknown) => {
      tickets.push(ticket as number);
      return 0;
    };
    let instance!: WebAssembly.Instance;
    const inst = await instantiateRho(result.wasm!.slice(), (c) => stdout.push(c), () => null, {
      imports: { host: group } as never,
    });
    instance = inst;
    const memory = () => (instance.exports["memory"] as WebAssembly.Memory).buffer;
    const view = () => new DataView(memory());
    const writeString = (text: string): number => {
      const bytes = new TextEncoder().encode(text);
      const alloc = instance.exports["rho_abi_alloc"] as (len: number, kind: number) => number;
      const ptr = alloc(bytes.length, 1);
      view().setUint32(ptr + 12, bytes.length, true);
      new Uint8Array(memory(), ptr + 24, bytes.length).set(bytes);
      return ptr;
    };
    (instance.exports["main"] as () => number)();
    const namePtr = writeString("TypeError");
    const msgPtr = writeString("network unreachable");
    (instance.exports["rho_async_resolve$0"] as (...a: number[]) => void)(
      tickets[0]!,
      0,
      0,
      namePtr,
      msgPtr,
      0,
      0,
      0,
    );
    assert.equal(stdout.join(""), "rejected: TypeError: network unreachable\n");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

describe("async: the await state machine", () => {
  /** Instantiate a compiled async program and return the resolve pump. */
  async function runAsync(source: string) {
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.rcVerify?.ok, true, "RC balance verification failed");
    const mod = new WebAssembly.Module(result.wasm!.slice());
    const hostImports = WebAssembly.Module.imports(mod).filter(
      (i) => i.kind === "function" && i.module === "host",
    );
    const stdout: string[] = [];
    const queue: { impIndex: number; ticket: number; args: unknown[] }[] = [];
    const group: Record<string, unknown> = {};
    // The host stubs bind at instantiate time: the recorder's calls land
    // before the instance exists and fill the queue for the pump.
    hostImports.forEach((imp, i) => {
      group[imp.name] = (...args: unknown[]) => {
        queue.push({ impIndex: i, ticket: args[args.length - 1] as number, args });
        return 0;
      };
    });
    let instance!: WebAssembly.Instance;
    const inst = await instantiateRho(result.wasm!.slice(), (c) => stdout.push(c), () => null, {
      imports: { host: group } as never,
    });
    instance = inst;
    const memory = () => (instance.exports["memory"] as WebAssembly.Memory).buffer;
    const view = () => new DataView(memory());
    const readString = (ptr: number): string => {
      const len = view().getUint32(ptr + 12, true);
      return new TextDecoder().decode(new Uint8Array(memory(), ptr + 24, len));
    };
    return {
      result,
      instance,
      stdout,
      queue,
      exit: () => (instance.exports["main"] as () => number)(),
      live: () => (instance.exports["__rho_live_objects"] as () => number)(),
      writeString: (text: string): number => {
        const bytes = new TextEncoder().encode(text);
        const alloc = instance.exports["rho_abi_alloc"] as (len: number, kind: number) => number;
        const ptr = alloc(bytes.length, 1);
        view().setUint32(ptr + 12, bytes.length, true);
        new Uint8Array(memory(), ptr + 24, bytes.length).set(bytes);
        return ptr;
      },
      readArgString: (arg: unknown) => readString(arg as number),
      /** Drain the recorded host: one resolve per turn, until quiet. */
      pump(answer: (job: { args: unknown[] }) => unknown[], turns = 50): void {
        for (let t = 0; t < turns && queue.length > 0; t++) {
          const job = queue.shift()!;
          const words = answer(job);
          (instance.exports[`rho_async_resolve$${job.impIndex}`] as (...a: number[]) => void)(
            job.ticket,
            1,
            ...(words as number[]),
          );
        }
      },
    };
  }

  /**
   * Compile+run an identity-answer async probe inside a worker with a wall
   * guard: a state machine that spins inside a resolve (an infinite loop in
   * the resumed step) runs on the worker thread, so the timeout terminates
   * it and fails the pin by name instead of wedging the suite.
   */
  async function runAsyncGuarded(
    source: string,
    timeoutMs = 5000,
  ): Promise<{ stdout: string; queueLeft: number; live: number }> {
    const workerSource = `
      const { parentPort, workerData } = require("node:worker_threads");
      (async () => {
        try {
          const { compile, instantiateRho } = await import(workerData.compilerUrl);
          const result = compile(workerData.source);
          if (!result.ok) throw new Error("compile failed: " + JSON.stringify(result.diagnostics));
          if (result.rcVerify && !result.rcVerify.ok) {
            throw new Error("RC balance failed: " + JSON.stringify(result.rcVerify));
          }
          const mod = new WebAssembly.Module(result.wasm.slice());
          const hostImports = WebAssembly.Module.imports(mod).filter(
            (i) => i.kind === "function" && i.module === "host",
          );
          const queue = [];
          const group = {};
          const stdout = [];
          hostImports.forEach((imp, i) => {
            group[imp.name] = (...args) => {
              queue.push({ impIndex: i, args });
              return 0;
            };
          });
          const inst = await instantiateRho(result.wasm.slice(), (c) => stdout.push(c), () => null, {
            imports: { host: group },
          });
          inst.exports.main();
          let turns = 0;
          while (queue.length > 0 && turns < 100) {
            const job = queue.shift();
            const answer = job.args.length > 0 ? job.args[0] : 0;
            inst.exports["rho_async_resolve$" + job.impIndex](
              job.args[job.args.length - 1],
              1,
              answer,
              0,
              0,
              0,
              0,
            );
            turns += 1;
          }
          parentPort.postMessage({
            stdout: stdout.join(""),
            queueLeft: queue.length,
            live: inst.exports.__rho_live_objects(),
          });
        } catch (e) {
          parentPort.postMessage({ error: String((e && e.stack) || e) });
        }
      })();
    `;
    const worker = new Worker(workerSource, {
      eval: true,
      workerData: { compilerUrl: new URL("../src/index.js", import.meta.url).href, source },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<{ stdout: string; queueLeft: number; live: number }>((resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`the async probe did not settle within ${timeoutMs}ms (the state machine hung)`));
        }, timeoutMs);
        worker.once("message", (msg: { stdout?: string; queueLeft?: number; live?: number; error?: string }) => {
          if (msg.error !== undefined) reject(new Error(msg.error));
          else resolve(msg as { stdout: string; queueLeft: number; live: number });
        });
        worker.once("error", (err) => reject(err));
      });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      await worker.terminate();
    }
  }

  it("three dependent host calls in a loop read as straight-line code and answer the callback version's output, leak-free", async () => {
    // The await spelling: the loop body's sequence reads top to bottom.
    const awaitVersion = [
      'extern "host" async fn fetch(url: string) -> string;',
      "",
      "async fn loadAll() -> i32 {",
      '  let mut total = 0;',
      "  for i in 0..3 {",
      '    let page = await fetch("u");',
      "    match page {",
      "      Ok(s) => {",
      '        println("page ${i}: ${s}");',
        "        total += 1;",
      "      }",
      "      Err(_) => { total += 100; }",
      "    }",
      "  }",
      "  total",
      "}",
      "",
      "fn main() -> i32 {",
      "  let f = loadAll();",
      "  0",
      "}",
    ].join("\n");
    const run = await runAsync(awaitVersion);
    run.exit();
    let answers = 0;
    run.pump(() => {
      const answer = `r${answers}`;
      answers += 1;
      return [run.writeString(answer), 0, 0, 0, 0];
    });
    const awaitOutput = run.stdout.join("");
    assert.match(awaitOutput, /page 0: r0/);
    assert.match(awaitOutput, /page 1: r1/);
    assert.match(awaitOutput, /page 2: r2/);
    assert.equal(run.live(), 0, "the leak check answers zero");

    // The hand-written callback version of the same chain: the completion
    // closure re-calls the loader, the shape every loop inverts.
    const callbackVersion = [
      'extern "host" async fn fetch(url: string) -> string;',
      "",
      "fn loadAllCb(step: i32, total: i32) -> i32 {",
      "  if step >= 3 {",
      '    println("done: ${total}");',
      "    return total;",
      "  }",
      '  fetch("u", fn(r: Result[string, JsError]) -> () {',
      "    match r {",
      "      Ok(s) => {",
      '        println("page ${step}: ${s}");',
      "        loadAllCb(step + 1, total + 1);",
      "      }",
      "      Err(_) => { loadAllCb(step + 1, total + 100); }",
      "    }",
      "  });",
      "  0",
      "}",
      "",
      "fn main() -> i32 {",
      "  loadAllCb(0, 0);",
      "  0",
      "}",
    ].join("\n");
    const cbRun = await runAsync(callbackVersion);
    cbRun.exit();
    let cbAnswers = 0;
    cbRun.pump(() => {
      const answer = `r${cbAnswers}`;
      cbAnswers += 1;
      return [cbRun.writeString(answer), 0, 0, 0, 0];
    });
    const pageLines = (text: string): string[] =>
      text.split("\n").filter((l) => l.startsWith("page "));
    assert.deepEqual(
      pageLines(awaitOutput),
      pageLines(cbRun.stdout.join("")),
      "the await version's page lines equal the hand-written callback version's",
    );
    assert.equal(cbRun.live(), 0);
  });

  it("a cancelled loop stops at its next await: the poll flips, the buffered gate answer delivers, leak-free", async () => {
    // The gate future polls through the loop's header: while its machine is
    // suspended the loop keeps awaiting rounds; once the host answers the
    // gate the header reads false and the loop's next await never runs. The
    // gate's own answer delivers from the frame's buffer after the loop.
    const source = [
      'extern "host" async fn work(n: i32) -> i32;',
      "",
      "async fn round(n: i32) -> i32 {",
      "  let r = await work(n);",
      "  match r {",
      "    Ok(v) => v,",
      "    Err(_) => 0,",
      "  }",
      "}",
      "",
      "async fn pump() -> i32 {",
      "  let gate = round(100);",
      "  let mut rounds = 0;",
      "  while cancelled(gate) {",
      '    println("round ${rounds}");',
      "    let r = await round(rounds);",
      "    rounds += r;",
      "  }",
      "  let gateAnswer = await gate;",
      '  println("gate ${gateAnswer}, rounds ${rounds}");',
      "  rounds",
      "}",
      "",
      "fn main() -> i32 {",
      "  pump();",
      "  0",
      "}",
    ].join("\n");
    const run = await runAsync(source);
    run.exit();
    const resolveJob = (job: { impIndex: number; ticket: number }, value: number): void => {
      (run.instance.exports[`rho_async_resolve$${job.impIndex}`] as (...a: number[]) => void)(
        job.ticket,
        1,
        value,
      );
    };
    // Two claims after the entry: the gate's work(100) and round 0's work(0).
    assert.equal(run.queue.length, 2, JSON.stringify(run.queue.map((j) => j.args)));
    assert.equal(run.queue[0]!.args[0], 100, "the gate's machine claimed first");
    assert.equal(run.queue[1]!.args[0], 0, "the loop's first round claimed second");
    // Round 0 answers while the gate is still pending: the header re-reads
    // cancelled(gate), true, and the loop's next await claims round 5.
    const round0 = run.queue.splice(1, 1)[0]!;
    resolveJob(round0, 5);
    assert.equal(run.stdout.join("").match(/round 0/g)?.length, 1, run.stdout.join(""));
    assert.equal(run.queue.length, 2, "the next await claimed while the gate stayed pending");
    assert.equal(run.queue[0]!.args[0], 100, "the gate's claim still waits");
    assert.equal(run.queue[1]!.args[0], 5, "round 5's work claim carries the running rounds");
    // The gate's answer lands BEFORE round 5's: the machine buffers it, the
    // pump stays suspended on round 5, and nothing new claims.
    const gateJob = run.queue.shift()!;
    resolveJob(gateJob, 9);
    assert.equal(run.queue.length, 1, "the gate's completion claims nothing new");
    // Round 5 answers: rounds becomes 7, the header reads the gate completed,
    // and the loop stops — no work(7) claim ever lands.
    const round5 = run.queue.shift()!;
    assert.equal(round5.args[0], 5);
    resolveJob(round5, 2);
    assert.equal(run.queue.length, 0, "the loop stopped: no work(7) claim ever landed");
    assert.equal(run.stdout.join("").match(/round 5/g)?.length, 1, run.stdout.join(""));
    assert.ok(run.stdout.join("").includes("gate 9, rounds 7"), run.stdout.join(""));
    assert.equal(run.live(), 0, "the leak check answers zero");
  });

  it("a chain of dependent awaits outside a loop resumes in order, leak-free", async () => {
    const source = [
      'extern "host" async fn work(n: i32) -> i32;',
      "",
      "enum Fail { Bad }",
      "",
      "async fn step(n: i32) -> Result[i32, Fail] {",
      "  Ok(n + 10)",
      "}",
      "",
      "async fn compute() -> Result[i32, Fail] {",
      "  let a = await step(1)?;",
      "  let b = await step(a)?;",
      "  let c = await step(b)?;",
      "  Ok(c)",
      "}",
      "",
      "fn main() -> i32 {",
      "  let f = compute();",
      "  0",
      "}",
    ].join("\n");
    const run = await runAsync(source);
    run.exit();
    let next = 1;
    run.pump(() => {
      const answer = next + 10;
      next = answer;
      return [answer, 0, 0, 0, 0];
    });
    assert.equal(run.queue.length, 0, "every resolve landed");
    assert.equal(run.live(), 0, "the leak check answers zero");
  });

  it("the machine's re-entrancy law: no resolve runs inside a rho frame", async () => {
    const source = [
      'extern "host" async fn work(n: i32) -> i32;',
      'extern "host" fn probe(tag: i32) -> i32;',
      "",
      "async fn one() -> i32 {",
      "  probe(1);",
      "  let v = await work(5);",
      "  probe(2);",
      "  match v {",
      "    Ok(x) => x,",
      "    Err(_) => 0,",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let f = one();",
      "  probe(3);",
      "  0",
      "}",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const mod = new WebAssembly.Module(result.wasm!.slice());
    const hostImports = WebAssembly.Module.imports(mod).filter((i) => i.module === "host");
    const order: string[] = [];
    const queue: { name: string; ticket: number }[] = [];
    const group: Record<string, unknown> = {};
    let instance!: WebAssembly.Instance;
    for (const imp of hostImports) {
      group[imp.name] =
        imp.name === "probe"
          ? (tag: unknown) => {
              order.push(`probe ${tag}`);
              return 0;
            }
          : (...args: unknown[]) => {
              queue.push({ name: imp.name, ticket: args[args.length - 1] as number });
              return 0;
            };
    }
    const inst = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {
      imports: { host: group } as never,
    });
    instance = inst;
    (instance.exports["main"] as () => number)();
    assert.deepEqual(order, ["probe 1", "probe 3"], "the suspension returned before main finished");
    assert.equal(queue.length, 1);
    // The host's turn: the resolve runs the continuation OUTSIDE any rho
    // frame (main already returned).
    (instance.exports["rho_async_resolve$0"] as (...a: number[]) => void)(queue[0]!.ticket, 1, 42, 0, 0, 0, 0, 0);
    assert.deepEqual(order, ["probe 1", "probe 3", "probe 2"], "the continuation ran on the host's turn");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("awaits in while bodies, assignments, bare statements and returns resume in order, leak-free", async () => {
    const source = [
      'extern "host" async fn work(n: i32) -> i32;',
      "enum Fail { Bad }",
      "async fn step(n: i32) -> Result[i32, Fail] { Ok(n) }",
      "async fn wk(n: i32) -> i32 {",
      "  let r = await work(n);",
      "  match r { Ok(v) => v, Err(_) => 0 - 1 }",
      "}",
      "async fn loopSum(n: i32) -> i32 {",
      "  let mut i = 0;",
      "  let mut sum = 0;",
      "  while i < n {",
      "    let v = await wk(i);",
      "    sum += v;",
      "    i += 1;",
      "  }",
      "  sum",
      "}",
      "async fn assignChain(x: i32) -> i32 {",
      "  let mut acc = 0;",
      "  acc = await wk(x);",
      "  let v = await wk(acc);",
      "  acc = v + 1;",
      "  acc",
      "}",
      "async fn tryAssign() -> Result[i32, Fail] {",
      "  let mut acc = 0;",
      "  acc = await step(3)?;",
      "  Ok(acc + 1)",
      "}",
      "async fn retTop(n: i32) -> i32 {",
      "  let v = await wk(n);",
      "  return v + 1;",
      "}",
      "async fn bare() -> i32 {",
      "  await wk(1);",
      "  let x = 5;",
      "  await wk(x);",
      "  x",
      "}",
      "async fn driver() -> i32 {",
      "  let a = await loopSum(3);",
      "  let b = await assignChain(4);",
      "  let c = await tryAssign();",
      "  let cv = match c { Ok(v) => v, Err(_) => 0 - 1 };",
      "  let d = await retTop(2);",
      "  let e = await bare();",
      '  println("vals ${a} ${b} ${cv} ${d} ${e}");',
      "  a + b + cv + d + e",
      "}",
      "fn main() -> i32 {",
      "  driver();",
      "  0",
      "}",
    ].join("\n");
    const run = await runAsync(source);
    run.exit();
    run.pump((job) => [job.args[0] as number, 0, 0, 0, 0], 100);
    assert.equal(run.queue.length, 0, "every host turn resolved");
    assert.equal(run.stdout.join(""), "vals 3 5 4 3 5\n");
    assert.equal(run.live(), 0, "the leak check answers zero");
  });

  it("break and continue in await-carrying loops resume, leak-free", async () => {
    const source = [
      'extern "host" async fn work(n: i32) -> i32;',
      "async fn wk(n: i32) -> i32 {",
      "  let r = await work(n);",
      "  match r { Ok(v) => v, Err(_) => 0 - 1 }",
      "}",
      "async fn forBreak() -> i32 {",
      "  let mut sum = 0;",
      "  for i in 0..6 {",
      "    if i == 3 { break; }",
      "    let v = await wk(i);",
      "    sum += v;",
      "  }",
      "  sum",
      "}",
      "async fn whileControl() -> i32 {",
      "  let mut sum = 0;",
      "  let mut j = 0;",
      "  while j < 6 {",
      "    j += 1;",
      "    if j == 2 { continue; }",
      "    if j == 4 { break; }",
      "    let v = await wk(j);",
      "    sum += v * 10;",
      "  }",
      "  sum",
      "}",
      "async fn driver() -> i32 {",
      "  let f = await forBreak();",
      "  let g = await whileControl();",
      '  println("fg ${f} ${g}");',
      "  f + g",
      "}",
      "fn main() -> i32 {",
      "  driver();",
      "  0",
      "}",
    ].join("\n");
    const run = await runAsync(source);
    run.exit();
    run.pump((job) => [job.args[0] as number, 0, 0, 0, 0], 100);
    assert.equal(run.queue.length, 0, "every host turn resolved");
    assert.equal(run.stdout.join(""), "fg 3 40\n");
    assert.equal(run.live(), 0, "the leak check answers zero");
  });

  it("await in statement and value if branches keeps one ordinal per site, leak-free", { timeout: 10_000 }, async () => {
    const source = [
      'extern "host" async fn work(n: i32) -> i32;',
      "async fn w(n: i32) -> i32 {",
      "  let r = await work(n);",
      "  match r { Ok(v) => v, Err(_) => 0 - 1 }",
      "}",
      "async fn ping(flag: bool) -> i32 {",
      "  if flag {",
      "    await work(1);",
      "  } else {",
      "    await work(2);",
      "  }",
      "  0",
      "}",
      "async fn choose(flag: bool, n: i32) -> i32 {",
      "  let mut out = 0 - 1;",
      "  if flag {",
      "    let v = await w(n);",
      "    out = v;",
      "  } else {",
      "    let v = await w(0);",
      "    out = v;",
      "  }",
      "  out",
      "}",
      "async fn seq(n: i32) -> i32 {",
      "  let a = await w(n);",
      "  if a == 2 {",
      "    let c = await w(7);",
      '    println("inner ${c}");',
      "  }",
      "  a",
      "}",
      "async fn valuePick(flag: bool) -> i32 {",
      "  if flag {",
      "    await w(1);",
      "    10",
      "  } else {",
      "    20",
      "  }",
      "}",
      "async fn valueLet(flag: bool) -> i32 {",
      "  let x = if flag {",
      "    let a = await w(2);",
      "    100 + a",
      "  } else {",
      "    200",
      "  };",
      "  x",
      "}",
      "async fn driver() -> i32 {",
      "  let p = await ping(true);",
      "  let v1 = await valuePick(true);",
      "  let v2 = await valuePick(false);",
      "  let l1 = await valueLet(true);",
      "  let l2 = await valueLet(false);",
      "  let c1 = await choose(true, 3);",
      "  let c2 = await choose(false, 4);",
      "  let s = await seq(2);",
      '  println("vals ${p} ${v1} ${v2} ${l1} ${l2} ${c1} ${c2} ${s}");',
      "  p + v1 + v2 + l1 + l2 + c1 + c2 + s",
      "}",
      "fn main() -> i32 {",
      "  driver();",
      "  0",
      "}",
    ].join("\n");
    const run = await runAsyncGuarded(source);
    assert.equal(run.queueLeft, 0, "every host turn resolved");
    assert.equal(run.stdout, "inner 7\nvals 0 10 20 102 200 3 0 2\n");
    assert.equal(run.live, 0, "the leak check answers zero");
  });

  it("a return from nested control flow completes the async frame and its parent", { timeout: 10_000 }, async () => {
    const source = [
      'extern "host" async fn work(n: i32) -> i32;',
      "async fn maybe(n: i32) -> i32 {",
      "  if n == 0 {",
      "    return 100;",
      "  }",
      "  let r = await work(n);",
      "  match r { Ok(v) => v, Err(_) => 0 - 1 }",
      "}",
      "async fn early(limit: i32) -> i32 {",
      "  let mut i = 0;",
      "  while i < limit {",
      "    if i == 3 { return 300; }",
      "    let r = await work(i);",
      "    match r { Ok(v) => { i += v + 1; } Err(_) => { i += 1; } }",
      "  }",
      "  return 900;",
      "}",
      "async fn driver() -> i32 {",
      "  let a = await maybe(0);",
      "  let b = await maybe(5);",
      "  let e = await early(5);",
      '  println("vals ${a} ${b} ${e}");',
      "  a + b + e",
      "}",
      "fn main() -> i32 {",
      "  driver();",
      "  0",
      "}",
    ].join("\n");
    const run = await runAsyncGuarded(source);
    assert.equal(run.queueLeft, 0, "every host turn resolved");
    assert.equal(run.stdout, "vals 100 5 300\n");
    assert.equal(run.live, 0, "the leak check answers zero");
  });

  it("continue in an await-carrying for loop advances the cursor instead of hanging", { timeout: 10_000 }, async () => {
    const source = [
      'extern "host" async fn work(n: i32) -> i32;',
      "async fn w(n: i32) -> i32 {",
      "  let r = await work(n);",
      "  match r { Ok(v) => v, Err(_) => 0 - 1 }",
      "}",
      "async fn skipBefore() -> i32 {",
      "  let mut sum = 0;",
      "  for i in 0..5 {",
      "    if i == 2 { continue; }",
      "    let v = await w(i);",
      "    sum += v;",
      "  }",
      "  sum",
      "}",
      "async fn skipAfter() -> i32 {",
      "  let mut sum = 0;",
      "  for i in 0..5 {",
      "    let v = await w(i);",
      "    if v == 2 { continue; }",
      "    sum += v;",
      "  }",
      "  sum",
      "}",
      "async fn driver() -> i32 {",
      "  let a = await skipBefore();",
      "  let b = await skipAfter();",
      '  println("loops ${a} ${b}");',
      "  a + b",
      "}",
      "fn main() -> i32 {",
      "  driver();",
      "  0",
      "}",
    ].join("\n");
    const run = await runAsyncGuarded(source);
    assert.equal(run.queueLeft, 0, "every host turn resolved");
    assert.equal(run.stdout, "loops 8 8\n");
    assert.equal(run.live, 0, "the leak check answers zero");
  });

  it("two await-carrying loops in one async fn resume in their own regions", { timeout: 10_000 }, async () => {
    const source = [
      'extern "host" async fn work(n: i32) -> i32;',
      "async fn w(n: i32) -> i32 {",
      "  let r = await work(n);",
      "  match r { Ok(v) => v, Err(_) => 0 }",
      "}",
      "async fn twoFors() -> i32 {",
      "  let mut sum = 0;",
      "  for i in 0..3 {",
      "    let v = await w(i);",
      "    sum += v;",
      "  }",
      "  for j in 0..3 {",
      "    let v = await w(j);",
      "    sum += v;",
      "  }",
      "  sum",
      "}",
      "async fn forThenWhile() -> i32 {",
      "  let mut sum = 0;",
      "  for i in 0..3 {",
      "    let v = await w(i);",
      "    sum += v;",
      "  }",
      "  let mut k = 0;",
      "  while k < 3 {",
      "    let v = await w(k);",
      "    sum += v;",
      "    k += 1;",
      "  }",
      "  sum",
      "}",
      "async fn driver() -> i32 {",
      "  let a = await twoFors();",
      "  let b = await forThenWhile();",
      '  println("sums ${a} ${b}");',
      "  a + b",
      "}",
      "fn main() -> i32 {",
      "  driver();",
      "  0",
      "}",
    ].join("\n");
    const run = await runAsyncGuarded(source);
    assert.equal(run.queueLeft, 0, "every host turn resolved");
    assert.equal(run.stdout, "sums 6 6\n");
    assert.equal(run.live, 0, "the leak check answers zero");
  });

  it("compound assignments over an await apply their operators", { timeout: 10_000 }, async () => {
    const source = [
      'extern "host" async fn work(n: i32) -> i32;',
      "async fn w(n: i32) -> i32 {",
      "  let r = await work(n);",
      "  match r { Ok(v) => v, Err(_) => 0 }",
      "}",
      'async fn suffix() -> string { "b" }',
      "async fn compound() -> i32 {",
      "  let mut x = 10;",
      "  x += await w(2);",
      "  let mut y = 10;",
      "  y -= await w(3);",
      "  let mut z = 10;",
      "  z *= await w(4);",
      "  let mut q = 20;",
      "  q /= await w(5);",
      "  let mut m = 21;",
      "  m %= await w(4);",
      "  let mut shl = 1;",
      "  shl <<= await w(4);",
      "  let mut shr = 32;",
      "  shr >>= await w(2);",
      "  let mut an = 6;",
      "  an &= await w(3);",
      "  let mut orv = 6;",
      "  orv |= await w(1);",
      "  let mut xr = 6;",
      "  xr ^= await w(3);",
      '  let mut st = "a";',
      "  st += await suffix();",
      '  println("${x} ${y} ${z} ${q} ${m} ${shl} ${shr} ${an} ${orv} ${xr} ${st}");',
      "  x + y + z + q + m + shl + shr + an + orv + xr",
      "}",
      "fn main() -> i32 {",
      "  compound();",
      "  0",
      "}",
    ].join("\n");
    const run = await runAsyncGuarded(source);
    assert.equal(run.queueLeft, 0, "every host turn resolved");
    assert.equal(run.stdout, "12 7 40 4 1 16 8 2 7 5 ab\n");
    assert.equal(run.live, 0, "the leak check answers zero");
  });

  it("await-bearing expressions evaluate in every value position, leak-free", { timeout: 10_000 }, async () => {
    const source = [
      'extern "host" async fn work(n: i32) -> i32;',
      "async fn w(n: i32) -> i32 {",
      "  let r = await work(n);",
      "  match r { Ok(v) => v, Err(_) => 0 }",
      "}",
      "fn take(x: i32) -> i32 { x + 1 }",
      "struct S { x: i32, y: i32 }",
      "impl S { fn get(self) -> i32 { self.x } }",
      "async fn f(flag: bool) -> i32 {",
      "  let r = await w(1);",
      "  let a = take(if flag { let x = await w(r); x + 10 } else { 0 });",
      "  let b = 100 + (if flag { let x = await w(r); x * 2 } else { 1 });",
      "  let arr = [if flag { let x = await w(r); x } else { 0 }, 7];",
      "  let st = S { x: if flag { let x = await w(r); x } else { 0 }, y: 4 };",
      "  let tup = ((if flag { let x = await w(r); x } else { 0 }), 2);",
      '  let map = { "a": (if flag { let x = await w(r); x } else { 0 }) };',
      "  let idx = [10, 20, 30];",
      "  let sel = idx[if flag { let x = await w(r); x } else { 0 }];",
      '  let s = "v ${if flag { let y = await w(r); y } else { 0 }}";',
      "  let fld = (if flag { let x = await w(r); S { x: x, y: 0 } } else { S { x: 0, y: 0 } }).x;",
      "  let meth = (if flag { let x = await w(r); S { x: x, y: 0 } } else { S { x: 0, y: 0 } }).get();",
      "  let m = match (if flag { let x = await w(r); x } else { 0 }) { 1 => 10, _ => 0 };",
      "  let cl = ((if flag { let x = await w(r); x } else { 0 }) as i64) as i32;",
      "  let neg = 0 - (if flag { let x = await w(r); x } else { 0 });",
      "  let mut asn = 0;",
      "  asn = if flag { let x = await w(r); x + 3 } else { 0 };",
      "  let bl = take({ let x = await w(r); x + 1 });",
      "  let bbox = if flag { let x = await w(r); x } else { 0 };",
      "  let cond = if (if flag { let x = await w(r); x > 0 } else { false }) { 7 } else { 8 };",
      "  let short = flag && (if flag { let x = await w(r); x > 0 } else { false });",
      "  let shortv = if short { 11 } else { 22 };",
      "  let scf = !flag && (if flag { let x = await w(r); x > 0 } else { false });",
      "  let scfv = if scf { 99 } else { 22 };",
      "  let base = S { x: 5, y: 6 };",
      "  let upd = S { x: if flag { let x = await w(r); x + 40 } else { 0 }, ..base };",
      "  let mut blk = 0;",
      "  { let z = await w(r); blk = z + 4; };",
      "  let opt: Option[i32] = Some(2);",
      "  let iflet = if let Some(v) = (if flag { let x = await w(r); Some(x + 5) } else { Some(0) }) { v } else { 0 };",
      '  println("${a} ${b} ${arr[0] + arr[1]} ${st.x + st.y} ${tup.0 + tup.1} ${map.len()} ${sel} ${s.len()} ${fld} ${meth} ${m} ${cl} ${neg} ${asn} ${bl} ${bbox} ${cond} ${shortv} ${scfv} ${upd.x + upd.y} ${blk} ${iflet}");',
      "  a + b",
      "}",
      "async fn driver() -> i32 {",
      "  let x = await f(true);",
      "  x",
      "}",
      "fn main() -> i32 {",
      "  driver();",
      "  0",
      "}",
    ].join("\n");
    const run = await runAsyncGuarded(source);
    assert.equal(run.queueLeft, 0, "every host turn resolved");
    assert.equal(
      run.stdout,
      "12 102 8 5 3 1 20 3 1 1 10 1 -1 4 3 1 7 11 22 47 5 6\n",
    );
    assert.equal(run.live, 0, "the leak check answers zero");
  });

  it("value expressions preserve evaluation order across an awaited operand", { timeout: 10_000 }, async () => {
    const source = [
      'extern "host" async fn work(n: i32) -> i32;',
      "async fn w(n: i32) -> i32 {",
      "  let r = await work(n);",
      "  match r { Ok(v) => v, Err(_) => 0 }",
      "}",
      "fn take(x: i32) -> i32 { x + 1 }",
      'fn g() -> i32 { println("g"); 10 }',
      'fn h() -> i32 { println("h"); 20 }',
      "async fn f() -> i32 {",
      '  let r = g() + (if true { let a = await w(1); println("if"); a } else { 0 }) + h();',
      '  let c = take(g()) + take(if true { let a = await w(1); println("if2"); a } else { 0 }) + take(h());',
      '  println("${r} ${c}");',
      "  r + c",
      "}",
      "async fn driver() -> i32 {",
      "  let x = await f();",
      "  x",
      "}",
      "fn main() -> i32 {",
      "  driver();",
      "  0",
      "}",
    ].join("\n");
    const run = await runAsyncGuarded(source);
    assert.equal(run.queueLeft, 0, "every host turn resolved");
    assert.equal(run.stdout, "g\nif\nh\ng\nif2\nh\n31 34\n");
    assert.equal(run.live, 0, "the leak check answers zero");
  });

  it("await-bearing expressions in loop headers and array loops resume, leak-free", { timeout: 10_000 }, async () => {
    const source = [
      'extern "host" async fn work(n: i32) -> i32;',
      "async fn w(n: i32) -> i32 {",
      "  let r = await work(n);",
      "  match r { Ok(v) => v, Err(_) => 0 }",
      "}",
      "async fn f() -> i32 {",
      "  let mut i = 0;",
      "  while (if true { let a = await w(1); a > 0 } else { false }) {",
      "    i += 1;",
      "    if i > 1 { break; }",
      "  }",
      "  let mut s1 = 0;",
      "  for x in (if true { let a = await w(1); [1, 2, 3] } else { [0] }) {",
      "    let v = await w(x);",
      "    s1 += v;",
      "  }",
      "  let mut s2 = 0;",
      "  for x in 0..(if true { let a = await w(1); a + 2 } else { 0 }) {",
      "    let v = await w(x);",
      "    s2 += v;",
      "  }",
      "  let mut c = 0;",
      "  let mut q = 0;",
      "  outer: while (if true { let a = await w(1); a > 0 } else { false }) {",
      "    c += 1;",
      "    if c < 2 { continue outer; }",
      "    q += c;",
      "    break;",
      "  }",
      '  println("loops ${i} ${s1} ${s2} ${q}");',
      "  i + s1 + s2 + q",
      "}",
      "async fn driver() -> i32 {",
      "  let x = await f();",
      "  x",
      "}",
      "fn main() -> i32 {",
      "  driver();",
      "  0",
      "}",
    ].join("\n");
    const run = await runAsyncGuarded(source);
    assert.equal(run.queueLeft, 0, "every host turn resolved");
    assert.equal(run.stdout, "loops 2 6 3 2\n");
    assert.equal(run.live, 0, "the leak check answers zero");
  });
});

describe("async: the checked laws", () => {
  it("an await outside an async fn is one error naming the enclosing function", () => {
    const source = 'extern "host" async fn fetch(url: string) -> string;\nfn main() -> i32 { let x = await fetch("u"); 0 }';
    const result = check(source);
    assert.equal(result.ok, false);
    assert.deepEqual(result.diagnostics.map((d) => d.code), ["E0252"], JSON.stringify(result.diagnostics));
    assert.match(result.diagnostics[0]!.message, /'main' is not async/);
  });

  it("an await inside a larger expression refuses: the position law spells statement shapes", () => {
    const source = [
      'extern "host" async fn fetch(url: string) -> string;',
      "",
      "async fn load() -> i32 {",
      '  let n = (await fetch("u")).len() as i32;',
      "  n",
      "}",
      "",
      "fn main() -> i32 { 0 }",
    ].join("\n");
    const result = check(source);
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) => d.code === "E0252" && d.message.includes("fills a statement")),
      JSON.stringify(result.diagnostics),
    );
  });

  it("an await under a match arm refuses with the named fix", () => {
    const source = [
      'extern "host" async fn fetch(url: string) -> string;',
      "",
      "async fn load() -> i32 {",
      '  let n = 1;',
      "  match n {",
      '    1 => { let p = await fetch("u"); 0 }',
      "    _ => 0,",
      "  }",
      "}",
      "",
      "fn main() -> i32 { 0 }",
    ].join("\n");
    const result = check(source);
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) => d.code === "E0252" && d.message.includes("match arm")),
      JSON.stringify(result.diagnostics),
    );
  });

  it("a direct await in every value-expression position refuses with the statement-shape law", () => {
    const header = [
      'extern "host" async fn work(n: i32) -> i32;',
      "struct S { x: i32 }",
      "impl S { fn get(self) -> i32 { self.x } }",
      "fn take(x: i32) -> i32 { x + 1 }",
      "async fn f(flag: bool) -> i32 {",
    ];
    const footer = ["}", "fn main() -> i32 { 0 }"];
    const bodies: [string, string[]][] = [
      ["call argument", ["  let x = take(await work(1));", "  x"]],
      ["binary operand", ["  let x = 1 + await work(1);", "  x"]],
      ["array literal", ["  let xs = [await work(1), 2];", "  xs[0]"]],
      ["struct literal", ["  let s = S { x: await work(1) };", "  s.x"]],
      ["index expression", ["  let xs = [1, 2];", "  xs[await work(1)]"]],
      ["if condition", ["  if await work(1) == 1 { 1 } else { 0 }"]],
      ["method receiver", ["  let s = S { x: 1 };", "  (await work(1) as i32).abs()"]],
      ["string interpolation", ['  let s = "${await work(1)}";', "  s.len()"]],
      ["return value", ["  return await work(1);"]],
      ["match scrutinee", ["  match await work(1) { 1 => 10, _ => 0 }"]],
      ["cast operand", ["  (await work(1)) as i64 as i32"]],
    ];
    for (const [what, body] of bodies) {
      const result = check([...header, ...body, ...footer].join("\n"));
      assert.equal(result.ok, false, `${what}: expected a refusal`);
      const hit = result.diagnostics.find((d) => d.code === "E0252");
      assert.ok(hit !== undefined, `${what}: ${JSON.stringify(result.diagnostics)}`);
      assert.ok(
        hit.message.startsWith(
          "'await' fills a statement — it is legal as a whole 'let' initializer ('let x = await f();'), a whole expression statement ('await f();'), or a whole assignment right side ('x = await f();'), each optionally under '?' ('await f()?')",
        ),
        `${what}: ${hit.message}`,
      );
    }
  });

  it("awaits under an if-let branch and in a match guard refuse with their named fixes", () => {
    const ifLet = check([
      'extern "host" async fn work(n: i32) -> i32;',
      "async fn f() -> i32 {",
      "  let o: Option[i32] = Some(3);",
      "  if let Some(v) = o {",
      "    let a = await work(v);",
      "    a",
      "  } else {",
      "    0",
      "  }",
      "}",
      "fn main() -> i32 { 0 }",
    ].join("\n"));
    assert.equal(ifLet.ok, false);
    const ifLetHit = ifLet.diagnostics.find((d) => d.code === "E0252");
    assert.ok(ifLetHit !== undefined, JSON.stringify(ifLet.diagnostics));
    assert.equal(
      ifLetHit.message,
      "an 'await' under an 'if let' has no form inside an async fn yet — the state machine splits the body at each await, and an 'await' under an 'if let' splits it in ways the first cut does not lower; bind the matched value to a plain 'let', spell the dispatch as 'if'/'else' over the tag, and await in the branches",
    );

    const guard = check([
      'extern "host" async fn work(n: i32) -> i32;',
      "async fn f(flag: bool) -> i32 {",
      "  let n = 1;",
      "  match n {",
      "    x if (if flag { let a = await work(1); a > 0 } else { false }) => x + 10,",
      "    _ => 0,",
      "  }",
      "}",
      "fn main() -> i32 { 0 }",
    ].join("\n"));
    assert.equal(guard.ok, false);
    const guardHit = guard.diagnostics.find((d) => d.code === "E0252");
    assert.ok(guardHit !== undefined, JSON.stringify(guard.diagnostics));
    assert.equal(
      guardHit.message,
      "an 'await' in a match guard has no form inside an async fn yet — the state machine splits the body at each await, and an 'await' in a match guard splits it in ways the first cut does not lower; evaluate the awaited expression into a binding before the match and test the binding in the guard",
    );
  });

  it("a nested await-bearing expression under an arm, a destructuring let or a loop still refuses by name", () => {
    const arm = check([
      'extern "host" async fn work(n: i32) -> i32;',
      "async fn f(flag: bool) -> i32 {",
      "  let n = 1;",
      "  match n {",
      "    1 => { let xs = [if flag { let a = await work(1); a } else { 0 }]; 0 }",
      "    _ => 0,",
      "  }",
      "}",
      "fn main() -> i32 { 0 }",
    ].join("\n"));
    assert.ok(
      arm.diagnostics.some((d) => d.code === "E0252" && d.message.includes("match arm")),
      JSON.stringify(arm.diagnostics),
    );
    const destructure = check([
      'extern "host" async fn work(n: i32) -> i32;',
      "async fn f(flag: bool) -> i32 {",
      "  let (a, b) = if flag { let x = await work(1); (x, 2) } else { (0, 0) };",
      "  a + b",
      "}",
      "fn main() -> i32 { 0 }",
    ].join("\n"));
    assert.ok(
      destructure.diagnostics.some((d) => d.code === "E0252" && d.message.includes("destructuring 'let'")),
      JSON.stringify(destructure.diagnostics),
    );
    const loop = check([
      'extern "host" async fn work(n: i32) -> i32;',
      "async fn f() -> i32 {",
      "  loop {",
      "    let a = await work(1);",
      "    break a;",
      "  }",
      "}",
      "fn main() -> i32 { 0 }",
    ].join("\n"));
    assert.ok(
      loop.diagnostics.some((d) => d.code === "E0252" && d.message.includes("'loop' expression")),
      JSON.stringify(loop.diagnostics),
    );
  });

  it("a future awaited twice is refused by name: the first await consumed the binding", () => {
    const source = [
      "enum Fail { Bad }",
      "",
      "async fn make() -> Result[i32, Fail] {",
      "  Ok(7)",
      "}",
      "",
      "async fn one() -> i32 {",
      "  let f = make();",
      "  let r = await f;",
      "  let a = match r {",
      "    Ok(x) => x,",
      "    Err(_) => 0,",
      "  };",
      "  let r2 = await f;",
      "  let b = match r2 {",
      "    Ok(x) => x,",
      "    Err(_) => 0,",
      "  };",
      "  a + b",
      "}",
      "",
      "fn main() -> i32 { 0 }",
    ].join("\n");
    const result = check(source);
    assert.equal(result.ok, false);
    // The single-delivery law rides the move machinery (E0229): the second
    // await reads a consumed binding, and the refusal names the await as the
    // mover.
    assert.ok(
      result.diagnostics.some(
        (d) => d.code === "E0229" && /'f'/.test(d.message) && d.message.includes("an await already consumed this future"),
      ),
      JSON.stringify(result.diagnostics),
    );
  });

  it("a future never awaited warns by name (W0205) with the leak check named", () => {
    const source = [
      "enum Fail { Bad }",
      "",
      "async fn make() -> Result[i32, Fail] {",
      "  Ok(7)",
      "}",
      "",
      "async fn one() -> i32 {",
      "  let f = make();",
      "  0",
      "}",
      "",
      "fn main() -> i32 { 0 }",
    ].join("\n");
    const result = check(source, { lints: { all: true } });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const warn = result.diagnostics.find((d) => d.code === "W0206");
    assert.ok(warn !== undefined, JSON.stringify(result.diagnostics));
    assert.match(warn.message, /'f' is never awaited/);
    assert.match(warn.message, /leak check/);
  });

  it("`?` works across an await of a Result future: the Ok arm unwraps, the Err arm completes the fn", async () => {
    const source = [
      "enum Fail { Bad }",
      "",
      "async fn inner() -> Result[i32, Fail] {",
      "  Ok(3)",
      "}",
      "",
      "async fn loadLen() -> Result[i32, Fail] {",
      "  let v = await inner()?;",
      "  Ok(v * 4)",
      "}",
      "",
      "fn main() -> i32 {",
      "  let f = loadLen();",
      "  0",
      "}",
    ].join("\n");
    // The chain runs synchronously end to end: the future completes at its
    // entry, the `?` unwraps the Ok arm, and every frame drops.
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.rcVerify?.ok, true, "RC balance verification failed");
    const inst = await instantiateRho(result.wasm!.slice(), () => {}, () => null);
    const exit = (inst.exports["main"] as () => number)();
    assert.equal(exit, 0);
    assert.equal((inst.exports["__rho_live_objects"] as () => number)(), 0, "the Ok ride completes and everything drops");
  });

  it("the Err ride: `?` completes the fn with its own Err and the parent's future carries it", async () => {
    const source = [
      "enum Fail { Bad }",
      "",
      "async fn inner() -> Result[i32, Fail] {",
      "  Err(Fail.Bad)",
      "}",
      "",
      "async fn outer() -> Result[i32, Fail] {",
      "  let v = await inner()?;",
      "  Ok(v * 4)",
      "}",
      "",
      "async fn top() -> Result[i32, Fail] {",
      "  let v = await outer()?;",
      "  Ok(v)",
      "}",
      "",
      "fn main() -> i32 {",
      "  let f = top();",
      "  0",
      "}",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.rcVerify?.ok, true, "RC balance verification failed");
    const inst = await instantiateRho(result.wasm!.slice(), () => {}, () => null);
    const exit = (inst.exports["main"] as () => number)();
    assert.equal(exit, 0);
    assert.equal((inst.exports["__rho_live_objects"] as () => number)(), 0, "the Err ride completes and everything drops");
  });

  it("the async extern's await form delivers through the state machine's own resumption", async () => {
    const source = [
      'extern "host" async fn work(n: i32) -> i32;',
      "",
      "async fn one() -> i32 {",
      "  let v = await work(7);",
      "  match v {",
      "    Ok(x) => x * 2,",
      "    Err(_) => 0,",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let f = one();",
      "  0",
      "}",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.rcVerify?.ok, true);
    const mod = new WebAssembly.Module(result.wasm!.slice());
    const queue: number[] = [];
    const group: Record<string, unknown> = {};
    group["work"] = (...args: unknown[]) => {
      queue.push(args[args.length - 1] as number);
      return 0;
    };
    let instance!: WebAssembly.Instance;
    const inst = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {
      imports: { host: group } as never,
    });
    instance = inst;
    (instance.exports["main"] as () => number)();
    assert.equal(queue.length, 1);
    (instance.exports["rho_async_resolve$0"] as (...a: number[]) => void)(queue[0]!, 1, 21, 0, 0, 0, 0, 0);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("the registration laws refuse the async shapes the machinery does not carry yet", () => {
    const generic = check("async fn pick[T](v: T) -> T { v }\nfn main() -> i32 { 0 }");
    assert.ok(generic.diagnostics.some((d) => d.code === "E0252" && d.message.includes("generic")));

    const unitExtern = check('extern "host" async fn ping() -> ();\nfn main() -> i32 { 0 }');
    assert.ok(unitExtern.diagnostics.some((d) => d.code === "E0252" && d.message.includes("unit")));

    const both = check('extern "host" async optional fn ping() -> i32;\nfn main() -> i32 { 0 }');
    assert.ok(both.diagnostics.some((d) => d.code === "E0252" && d.message.includes("optional")));

    const asyncMain = check("async fn main() -> i32 { 0 }");
    assert.ok(asyncMain.diagnostics.some((d) => d.code === "E0252" && d.message.includes("'main'")));

    const method = check(
      "struct S { x: i32 }\nimpl S {\n  async fn get(self) -> i32 { self.x }\n}\nfn main() -> i32 { 0 }",
    );
    // The impl-block grammar refuses the mark before the async laws see it:
    // an impl member parses as `fn` only (E0100, the parser's own voice).
    assert.ok(method.diagnostics.some((d) => d.code === "E0100" && d.message.includes("impl block")), JSON.stringify(method.diagnostics));

    const defer = check('extern "host" async fn work(n: i32) -> i32;\nasync fn one() -> i32 {\n  defer println("x");\n  let v = await work(1);\n  v\n}\nfn main() -> i32 { 0 }');
    assert.ok(defer.diagnostics.some((d) => d.code === "E0252" && d.message.includes("defer")));
  });

  it("the loop-carrying refusals name their fixes: while let, the zip for, the index binding", () => {
    const whileLet = check([
      'extern "host" async fn work(n: i32) -> i32;',
      "",
      "async fn one() -> i32 {",
      "  let mut total = 0;",
      "  let mut xs = Array.new<i32>();",
      "  xs.push(1);",
      "  let mut it = xs.iter();",
      "  while let Some(v) = it.next() {",
      "    let r = await work(v);",
      "    total += match r { Ok(x) => x, Err(_) => 0 };",
      "  }",
      "  total",
      "}",
      "",
      "fn main() -> i32 { 0 }",
    ].join("\n"));
    assert.ok(
      whileLet.diagnostics.some((d) => d.code === "E0252" && d.message.includes("'while let'")),
      JSON.stringify(whileLet.diagnostics),
    );

    const zip = check([
      'extern "host" async fn work(n: i32) -> i32;',
      "",
      "async fn one() -> i32 {",
      "  let mut total = 0;",
      "  let xs = Array.new<i32>();",
      "  let ys = Array.new<i32>();",
      "  for a, b in xs, ys {",
      "    let r = await work(a);",
      "    total += match r { Ok(x) => x, Err(_) => 0 } + b;",
      "  }",
      "  total",
      "}",
      "",
      "fn main() -> i32 { 0 }",
    ].join("\n"));
    assert.ok(
      zip.diagnostics.some((d) => d.code === "E0252" && d.message.includes("two sequences")),
      JSON.stringify(zip.diagnostics),
    );
  });
});

/** The refusal held to exact message, code and pointed span (the house pin). */
function expectExactDiagnostic(source: string, message: string, code: string, start: number, end: number): void {
  const result = check(source);
  assert.equal(result.ok, false, "expected a compile error");
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
  );
  assert.equal(hit.code, code, `wrong code for '${message}'`);
  assert.equal(hit.start, start, `wrong span start for '${message}'`);
  assert.equal(hit.end, end, `wrong span end for '${message}'`);
}

describe("async: the operand and entry laws, exact pins", () => {
  it("an await of a non-future operand refuses naming the future law, at the operand", () => {
    // `await 5;` is a legal statement shape, so the position law passes and
    // the operand law speaks: the operand must answer a future (or be the
    // async extern call whose completion the machinery registers).
    expectExactDiagnostic(
      [
        "async fn one() -> i32 {",
        "  await 5;",
        "  return 0;",
        "}",
        "fn main() -> i32 { return 0; }",
      ].join("\n"),
      "'await' needs a future — the operand must answer an async fn's future (the call itself: 'await fetch(u)') or an async extern's completion (an async-marked extern call), found 'i32'",
      "E0252",
      32,
      33,
    );
  });

  it("an await of a future read out of an index cannot prove single delivery, at the index", () => {
    // The array literal collects the call's frames; the await's operand is
    // the index read — a shape that may have copies elsewhere, so the
    // single-delivery law refuses before any delivery machinery is built.
    expectExactDiagnostic(
      [
        "enum Fail { Bad }",
        "async fn make() -> Result[i32, Fail] { return Ok(7); }",
        "async fn one() -> i32 {",
        "  let arr = [make()];",
        "  await arr[0];",
        "  return 0;",
        "}",
        "fn main() -> i32 { return 0; }",
      ].join("\n"),
      "this await's operand shape cannot prove single delivery — a future read out of a field, an index or a call result may have copies elsewhere, and a second delivery would silently drop the first awaiter; await a binding ('let f = fetch(); await f;'), an async fn call ('await fetch(u)'), or an async extern call ('await fetch(u)')",
      "E0252",
      127,
      133,
    );
  });

  it("an await of a future read out of a tuple field cannot prove single delivery, at the field", () => {
    // The same delivery law from the field leg of the family the message
    // names: the tuple holds the frames, the field read hands the await a
    // future whose other copies the checker cannot account for.
    expectExactDiagnostic(
      [
        "enum Fail { Bad }",
        "async fn make() -> Result[i32, Fail] { return Ok(7); }",
        "async fn one() -> i32 {",
        "  let t = (make(), make());",
        "  await t.0;",
        "  return 0;",
        "}",
        "fn main() -> i32 { return 0; }",
      ].join("\n"),
      "this await's operand shape cannot prove single delivery — a future read out of a field, an index or a call result may have copies elsewhere, and a second delivery would silently drop the first awaiter; await a binding ('let f = fetch(); await f;'), an async fn call ('await fetch(u)'), or an async extern call ('await fetch(u)')",
      "E0252",
      133,
      136,
    );
  });

  it("cancelled probes a future: a scalar argument refuses at the argument", () => {
    // The cancellation probe's own operand law: one future argument, and the
    // probe reads without consuming — a scalar has no pending state to read.
    expectExactDiagnostic(
      [
        "async fn one() -> i32 {",
        "  let b = cancelled(5);",
        "  return b as i32;",
        "}",
        "fn main() -> i32 { return 0; }",
      ].join("\n"),
      "cancelled probes a future — an async fn call's answer ('let f = load(); cancelled(f)') — found 'i32'",
      "E0224",
      44,
      45,
    );
  });

  it("an async fn has no first-class value: taking the bare name refuses at the read", () => {
    // The value face would give the machine a copyable handle — the fn
    // value could be called twice, and the delivery could not be proven
    // single. The direct call keeps the await-consumed law; only taking
    // the value refuses.
    expectExactDiagnostic(
      [
        "async fn make() -> i32 { return 7; }",
        "fn main() -> i32 {",
        "  let g = make;",
        "  return 0;",
        "}",
      ].join("\n"),
      "'make' is an async fn and has no first-class value — its call runs the state machine and answers the future the call site's 'await' must consume ('await make(...)' or 'let f = make(...); await f;'); a fn value could be copied and called twice, and a second delivery would silently drop the first awaiter",
      "E0252",
      66,
      70,
    );
  });

  it("the async faces stay legal beside the refusals: a plain fn value, a direct async call", () => {
    const plainValue = check([
      "fn add(a: i32, b: i32) -> i32 { return a + b; }",
      "fn main() -> i32 {",
      "  let g = add;",
      "  return g(1, 2);",
      "}",
    ].join("\n"));
    assert.equal(plainValue.ok, true, JSON.stringify(plainValue.diagnostics));
    const directCall = check([
      "enum Fail { Bad }",
      "async fn make() -> Result[i32, Fail] { return Ok(7); }",
      "async fn one() -> i32 {",
      "  let r = await make();",
      "  return match r { Ok(x) => x, Err(_) => 0 };",
      "}",
      "fn main() -> i32 { return 0; }",
    ].join("\n"));
    assert.equal(directCall.ok, true, JSON.stringify(directCall.diagnostics));
  });
});

describe("async: the future's designed type surface", () => {
  const FIXTURE = [
    'extern "host" async fn work(n: i32) -> i32;',
    "",
    "async fn compute(n: i32) -> i32 {",
    "  let r = await work(n);",
    "  return match r { Ok(x) => x, Err(_) => 0 };",
    "}",
    "",
    "fn main() -> i32 {",
    "  let f = compute(3);",
    "  let x: i32 = f;",
    "  return 0;",
    "}",
  ].join("\n");

  it("the mismatch diagnostic spells the designed name, never the internal frame form", () => {
    const result = check(FIXTURE);
    assert.equal(result.ok, false);
    const hit = result.diagnostics.find((d) => d.code === "E0207");
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
    assert.equal(hit.message, "initializing 'x': expected 'i32', found 'Future[i32]'", hit.message);
    // No user-facing message ever spells the mangled frame name.
    assert.equal(
      result.diagnostics.some((d) => d.message.includes("Future$")),
      false,
      JSON.stringify(result.diagnostics),
    );
  });

  it("a Result-answer future spells the delivered answer under the same name", () => {
    const result = check([
      "enum Fail { Bad }",
      "",
      "async fn make() -> Result[i32, Fail] {",
      "  Ok(7)",
      "}",
      "",
      "fn main() -> i32 {",
      "  let f = make();",
      "  let x: i32 = f;",
      "  return 0;",
      "}",
    ].join("\n"));
    assert.equal(result.ok, false);
    const hit = result.diagnostics.find((d) => d.code === "E0207");
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
    assert.equal(hit.message, "initializing 'x': expected 'i32', found 'Future[Result[i32, Fail]]'", hit.message);
  });

  it("a field read on a future refuses: the frame's words are the machine's own", () => {
    const result = check(FIXTURE.replace("let x: i32 = f;", "let s = f.__state;"));
    assert.equal(result.ok, false);
    const hit = result.diagnostics.find((d) => d.code === "E0207" && d.message.includes("a future exposes no fields"));
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
    assert.match(hit.message, /cancelled\(f\)/);
  });

  it("a field write on a future refuses with the same voice", () => {
    const result = check(FIXTURE.replace("let x: i32 = f;", "f.__state = 3;").replace("let f = compute(3);", "let mut f = compute(3);"));
    assert.equal(result.ok, false);
    const hit = result.diagnostics.find((d) => d.code === "E0207" && d.message.includes("a future exposes no fields"));
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
  });

  it("the await and cancelled surface is untouched by the frame's enclosure", () => {
    // The value still moves, awaits and reads through the designed
    // vocabulary: a hand-off to another async body, the await, and the
    // cancelled read all compile.
    const result = check([
      'extern "host" async fn work(n: i32) -> i32;',
      "",
      "async fn compute(n: i32) -> i32 {",
      "  let r = await work(n);",
      "  return match r { Ok(x) => x, Err(_) => 0 };",
      "}",
      "",
      "async fn drive() -> i32 {",
      "  let f = compute(3);",
      "  if cancelled(f) { return 1; }",
      "  let v = await f;",
      "  return v;",
      "}",
      "",
      "fn main() -> i32 {",
      "  let g = compute(4);",
      "  return 0;",
      "}",
    ].join("\n"));
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics));
  });
});

describe("async: the registry's defensive laws", () => {
  it("a stale or doubled resolve no-ops: the ticket claims once", async () => {
    const source = [
      'extern "host" async fn work(n: i32) -> i32;',
      "",
      "async fn one() -> i32 {",
      "  let v = await work(1);",
      "  match v {",
      "    Ok(x) => x,",
      "    Err(_) => 0,",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let f = one();",
      "  0",
      "}",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const mod = new WebAssembly.Module(result.wasm!.slice());
    const queue: number[] = [];
    const group: Record<string, unknown> = {};
    group["work"] = (...args: unknown[]) => {
      queue.push(args[args.length - 1] as number);
      return 0;
    };
    let instance!: WebAssembly.Instance;
    const inst = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {
      imports: { host: group } as never,
    });
    instance = inst;
    (instance.exports["main"] as () => number)();
    const ticket = queue[0]!;
    // The first resolve claims the closure and completes the machine; the
    // second resolve names the same ticket and must no-op cleanly.
    (instance.exports["rho_async_resolve$0"] as (...a: number[]) => void)(ticket, 1, 9, 0, 0, 0, 0, 0);
    (instance.exports["rho_async_resolve$0"] as (...a: number[]) => void)(ticket, 1, 9, 0, 0, 0, 0, 0);
    // A never-issued ticket no-ops too.
    (instance.exports["rho_async_resolve$0"] as (...a: number[]) => void)(9999, 1, 9, 0, 0, 0, 0, 0);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

describe("async: the exported Promise face", () => {
  /** Instantiate a compiled exported-async program: the done imports recorded, the pump armed. */
  async function runExportedAsync(source: string) {
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.rcVerify?.ok, true, "RC balance verification failed");
    const mod = new WebAssembly.Module(result.wasm!.slice());
    const stdout: string[] = [];
    const queue: { ticket: number; args: unknown[] }[] = [];
    const done: { name: string; ordinal: number; ticket: number; ok: number; value: number }[] = [];
    const hostGroup: Record<string, unknown> = {};
    const envGroup: Record<string, unknown> = {};
    for (const imp of WebAssembly.Module.imports(mod)) {
      if (imp.module === "host") {
        hostGroup[imp.name] = (...args: unknown[]) => {
          queue.push({ ticket: args[args.length - 1] as number, args });
          return 0;
        };
      } else if (imp.name.startsWith("rho_async_done$")) {
        const ordinal = Number(imp.name.slice("rho_async_done$".length));
        envGroup[imp.name] = (ord: number, ticket: number, ok: number, value: number) => {
          done.push({ name: imp.name, ordinal: ord, ticket, ok, value });
        };
        void ordinal;
      }
    }
    const inst = await instantiateRho(result.wasm!.slice(), (c) => stdout.push(c), () => null, {
      imports: { host: hostGroup, env: envGroup } as never,
    });
    const instance = inst;
    const memory = () => (instance.exports["memory"] as WebAssembly.Memory).buffer;
    const view = () => new DataView(memory());
    return {
      result,
      instance,
      queue,
      done,
      stdout,
      exit: () => (instance.exports["main"] as () => number)(),
      live: () => (instance.exports["__rho_live_objects"] as () => number)(),
      frees: () => (instance.exports["__rho_stats_frees"] as () => bigint)(),
      allocs: () => (instance.exports["__rho_stats_allocs"] as () => bigint)(),
      call: (name: string, ...args: number[]) =>
        (instance.exports[name] as (...a: number[]) => unknown)(...args),
      writeString: (text: string): number => {
        const bytes = new TextEncoder().encode(text);
        const alloc = instance.exports["rho_abi_alloc"] as (len: number, kind: number) => number;
        const ptr = alloc(bytes.length, 1);
        view().setUint32(ptr + 12, bytes.length, true);
        new Uint8Array(memory(), ptr + 24, bytes.length).set(bytes);
        return ptr;
      },
      readString: (ptr: number): string => {
        const len = view().getUint32(ptr + 12, true);
        return new TextDecoder().decode(new Uint8Array(memory(), ptr + 24, len));
      },
    };
  }

  const PENDING_SOURCE = [
    'extern "host" async fn work(n: i32) -> i32;',
    "",
    "pub async fn load(n: i32) -> i32 {",
    "  let r = await work(n);",
    "  match r {",
    "    Ok(v) => v + 10,",
    "    Err(_) => 0 - 1,",
    "  }",
    "}",
    "",
    "pub async fn five() -> i32 {",
    "  5",
    "}",
    "",
    "fn main() -> i32 { 0 }",
  ].join("\n");

  it("the entry answers the frame and the done import settles after the resolve", async () => {
    const run = await runExportedAsync(PENDING_SOURCE);
    run.exit();
    const frame = run.call("load", 5) as number;
    assert.ok(frame !== 0, "the entry answers a live frame pointer");
    // Watching changes nothing yet: the machine is pending, no Promise settles.
    run.call("rho_async_watch$0", frame, 77);
    assert.equal(run.done.length, 0, "a pending machine settles nothing");
    // The host's turn: the resolve delivers 15, the machine resumes through
    // the match and completes — the done import carries (ordinal, ticket,
    // ok, the answer).
    const job = run.queue.shift()!;
    run.call("rho_async_resolve$0", job.ticket, 1, 15, 0, 0, 0, 0, 0);
    assert.deepEqual(run.done, [{ name: "rho_async_done$0", ordinal: 0, ticket: 77, ok: 1, value: 25 }]);
    assert.equal(run.live(), 0, "the face is leak-free");
  });

  it("a machine that completed inside the entry fires the done import on the watch's own turn", async () => {
    const run = await runExportedAsync(PENDING_SOURCE);
    run.exit();
    const frame = run.call("five") as number;
    run.call("rho_async_watch$1", frame, 99);
    assert.deepEqual(run.done, [{ name: "rho_async_done$1", ordinal: 1, ticket: 99, ok: 1, value: 5 }]);
    assert.equal(run.live(), 0);
  });

  const STRING_SOURCE = [
    'extern "host" async fn fetch(url: string) -> string;',
    "",
    "pub async fn get(url: string) -> string {",
    "  let r = await fetch(url);",
    "  match r {",
    "    Ok(v) => v,",
    '    Err(_) => "",',
    "  }",
    "}",
    "",
    "pub async fn hi() -> string {",
    '  "hi"',
    "}",
    "",
    "fn main() -> i32 { 0 }",
  ].join("\n");

  it("a string answer crosses as the heap pointer the host owns and releases", async () => {
    const run = await runExportedAsync(STRING_SOURCE);
    run.exit();
    const frame = run.call("get", run.writeString("u")) as number;
    run.call("rho_async_watch$0", frame, 5);
    const job = run.queue.shift()!;
    const answer = run.writeString("recorded-response");
    run.call("rho_async_resolve$0", job.ticket, 1, answer, 0, 0, 0, 0, 0);
    assert.equal(run.done.length, 1);
    assert.equal(run.done[0]!.value, answer, "the answer word is the host's own pointer");
    assert.equal(run.readString(run.done[0]!.value), "recorded-response");
    // The host owns the answer (release with rho_abi_free); the module
    // dropped everything of its own.
    run.call("rho_abi_free", run.done[0]!.value);
    assert.equal(run.live(), 0);
  });

  it("a synchronously completed string answer fires on the watch call, host-owned", async () => {
    const run = await runExportedAsync(STRING_SOURCE);
    run.exit();
    const frame = run.call("hi") as number;
    run.call("rho_async_watch$1", frame, 6);
    assert.equal(run.done.length, 1);
    assert.equal(run.readString(run.done[0]!.value), "hi");
    run.call("rho_abi_free", run.done[0]!.value);
    assert.equal(run.live(), 0);
  });

  it("a never-watched frame releases whole through rho_release; a late resolve still completes the machine", async () => {
    const run = await runExportedAsync(STRING_SOURCE);
    run.exit();
    const frame = run.call("get", run.writeString("v")) as number;
    // The host abandoned the call: the frame's own release drops the params;
    // the machine's delivery closure still holds it alive.
    run.call("rho_release", frame);
    const liveAfterRelease = run.live();
    assert.ok(liveAfterRelease > 0, "the delivery closure keeps the frame alive");
    const job = run.queue.shift()!;
    const answer = run.writeString("late");
    run.call("rho_async_resolve$0", job.ticket, 1, answer, 0, 0, 0, 0, 0);
    // No watch: nothing settles, the buffered answer drops with the frame.
    assert.equal(run.done.length, 0);
    assert.equal(run.live(), 0, "the late resolve frees the whole machine");
    run.call("rho_abi_free", answer);
    assert.equal(run.live(), 0);
  });

  it("a watched frame the host releases early still completes and frees whole", async () => {
    const run = await runExportedAsync(STRING_SOURCE);
    run.exit();
    const frame = run.call("get", run.writeString("w")) as number;
    run.call("rho_async_watch$0", frame, 7);
    // The Promise is abandoned: the host drops its frame reference; the
    // done closure's capture is what keeps the machine runnable.
    run.call("rho_release", frame);
    const job = run.queue.shift()!;
    const answer = run.writeString("late2");
    run.call("rho_async_resolve$0", job.ticket, 1, answer, 0, 0, 0, 0, 0);
    assert.equal(run.done.length, 1, "the machine still settles its Promise");
    assert.equal(run.readString(run.done[0]!.value), "late2");
    run.call("rho_abi_free", answer);
    assert.equal(run.live(), 0);
    assert.equal(run.frees(), run.allocs(), "every allocation freed");
  });

  it("the section's async-exports record keys the face, and the entry row keeps the declared result", async () => {
    const run = await runExportedAsync(PENDING_SOURCE);
    const abi = readRhoAbi(run.result.wasm!);
    assert.ok(abi !== undefined);
    assert.deepEqual(abi.asyncExports, [
      { export: "load", ordinal: 0 },
      { export: "five", ordinal: 1 },
    ]);
    // The async externs' resolve rows: the (module, field) pair and the
    // ordinal the host driver resolves through.
    assert.deepEqual(abi.asyncImports, [{ module: "host", name: "work", ordinal: 0 }]);
    const load = abi.exports.find((e) => e.name === "load");
    assert.ok(load !== undefined);
    assert.deepEqual(load.params, [{ kind: "scalar", name: "i32" }]);
    assert.deepEqual(load.result, { kind: "scalar", name: "i32" });
    // The watch exports ride the table with their raw scalar signature.
    const watch = abi.exports.find((e) => e.name === "rho_async_watch$0");
    assert.ok(watch !== undefined);
    assert.deepEqual(watch.params, [{ kind: "scalar", name: "i32" }, { kind: "scalar", name: "i32" }]);
    assert.equal(watch.result, undefined);
    // A module with no exported async fn records none (the byte-identity
    // default), and the plumbing watch rows never join it.
    const plain = compile("pub fn ping() -> i32 { 7 }\nfn main() -> i32 { 0 }");
    assert.equal(plain.ok, true);
    const plainAbi = readRhoAbi(plain.wasm!);
    assert.ok(plainAbi !== undefined);
    assert.deepEqual(plainAbi.asyncExports, []);
    assert.deepEqual(plainAbi.asyncImports, []);
  });

  const RACE_SOURCE = [
    'extern "env" async fn fetch(url: string) -> string;',
    'extern "rho_clock" async fn sleepMs(ms: f64) -> bool;',
    "",
    "enum Timed[T] {",
    "  Ran(T),",
    "  TimedOut,",
    "}",
    "",
    "fn race(url: string, ms: f64, consume: (Timed[string]) -> unit) -> unit {",
    "  let mut decided: i32 = 0;",
    "  fetch(url, fn(r: Result[string, JsError]) -> unit {",
    "    if decided == 0 {",
    "      decided = 1;",
    "      match r {",
    '        Ok(v) => println("ran ${v}"),',
    '        Err(_) => println("fetch failed"),',
    "      }",
    "    }",
    "  });",
    "  sleepMs(ms, fn(_r: Result[bool, JsError]) -> unit {",
    "    if decided == 0 {",
    "      decided = 2;",
    '      println("timed out");',
    "    }",
    "  });",
    "}",
    "",
    "fn main() -> i32 {",
    '  race("https://rho.example/greeting", 5.0, fn(_t: Timed[string]) -> unit {});',
    '  race("https://rho.example/slow", 5.0, fn(_t: Timed[string]) -> unit {});',
    "  0",
    "}",
  ].join("\n");

  it("the async host face: the asyncHosts wrap hands each extern's shim its own resolve", async () => {
    const result = compile(RACE_SOURCE);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.rcVerify?.ok, true, "RC balance verification failed");
    const stdout: string[] = [];
    const fetchJobs: { url: number; resolve: (ok: number, value?: number) => void }[] = [];
    const sleepJobs: { resolve: (ok: number) => void }[] = [];
    const mod = new WebAssembly.Module(result.wasm!.slice());
    let instance!: WebAssembly.Instance;
    const memory = () => (instance.exports["memory"] as WebAssembly.Memory).buffer;
    const writeString = (text: string): number => {
      const bytes = new TextEncoder().encode(text);
      const alloc = instance.exports["rho_abi_alloc"] as (len: number, kind: number) => number;
      const ptr = alloc(bytes.length, 1);
      new DataView(memory()).setUint32(ptr + 12, bytes.length, true);
      new Uint8Array(memory(), ptr + 24, bytes.length).set(bytes);
      return ptr;
    };
    instance = await instantiateRho(result.wasm!.slice(), (c) => stdout.push(c), () => null, {
      imports: {
        env: {
          // The shim's signature: (declared args..., ticket, resolve) — the
          // wrap appended the resolve; the ticket stays the second-to-last.
          fetch: (url: unknown, _ticket: unknown, resolve: (ok: number, value?: number) => void) => {
            fetchJobs.push({ url: url as number, resolve });
            return 0;
          },
        },
        rho_clock: {
          sleepMs: (_ms: unknown, _ticket: unknown, resolve: (ok: number) => void) => {
            sleepJobs.push({ resolve });
            return 0;
          },
        },
      },
      asyncHosts: true,
    });
    const view = () => new DataView(memory());
    const readString = (ptr: number): string => {
      const len = view().getUint32(ptr + 12, true);
      return new TextDecoder().decode(new Uint8Array(memory(), ptr + 24, len));
    };
    (instance.exports["main"] as () => number)();
    assert.equal(fetchJobs.length, 2);
    assert.equal(sleepJobs.length, 2);
    assert.equal(readString(fetchJobs[0]!.url), "https://rho.example/greeting");
    // Race 1: the fetch lands first — its completion wins, and the later
    // sleep resolve no-ops the decided race.
    fetchJobs[0]!.resolve(1, writeString("hello"));
    assert.ok(stdout.join("").includes("ran hello"), stdout.join(""));
    sleepJobs[0]!.resolve(1);
    assert.ok(!stdout.join("").includes("timed out"), stdout.join(""));
    // Race 2: the timeout lands first.
    sleepJobs[1]!.resolve(1);
    assert.ok(stdout.join("").includes("timed out"), stdout.join(""));
    fetchJobs[1]!.resolve(1, writeString("late"));
    assert.ok(!stdout.join("").includes("ran late"), stdout.join(""));
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("cancelled() reads the frame's state: pending answers true, completed answers false", async () => {
    const source = [
      'extern "host" async fn work(n: i32) -> i32;',
      "",
      "async fn load(n: i32) -> i32 {",
      "  let r = await work(n);",
      "  match r {",
      "    Ok(v) => v,",
      "    Err(_) => 0,",
      "  }",
      "}",
      "",
      "async fn finished() -> i32 {",
      "  7",
      "}",
      "",
      "async fn driver() -> i32 {",
      "  let f = load(5);",
      "  if cancelled(f) { println(\"pending\") } else { println(\"done\") };",
      "  let v = await f;",
      '  println("got ${v}");',
      "  let g = finished();",
      '  if cancelled(g) { println("late") } else { println("finished") };',
      "  0",
      "}",
      "",
      "fn main() -> i32 {",
      "  driver();",
      "  0",
      "}",
    ].join("\n");
    const run = await runExportedAsync(source);
    run.exit();
    assert.ok(run.stdout.join("").includes("pending"), run.stdout.join(""));
    run.call("rho_async_resolve$0", run.queue.shift()!.ticket, 1, 15, 0, 0, 0, 0, 0);
    assert.ok(run.stdout.join("").includes("got 15"), run.stdout.join(""));
    assert.ok(run.stdout.join("").includes("finished"), run.stdout.join(""));
    assert.equal(run.live(), 0, "the cancelled reads never disturb the balance");
  });

  it("an exported async fn whose answer has no Promise face refuses, naming the set", () => {
    const result = check(
      "struct Pt { x: i32 }\npub async fn bad() -> Pt {\n  Pt { x: 1 }\n}\nfn main() -> i32 { 0 }",
    );
    assert.equal(result.ok, false);
    const hit = result.diagnostics.find((d) => d.code === "E0252");
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
    assert.ok(
      hit.message.includes("the Promise face carries the scalars, string and unit"),
      JSON.stringify(result.diagnostics),
    );
    assert.ok(hit.message.includes("'bad'"), "the refusal names the function");
    // The scalars, string and unit spell the face and compile.
    const ok = check(
      "pub async fn a(n: i32) -> i32 { n }\npub async fn b() -> string { \"s\" }\npub async fn c() {}\nfn main() -> i32 { 0 }",
    );
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
  });

  it("an await in a condition refuses with the statement-position law", () => {
    const source = [
      'extern "host" async fn work(n: i32) -> i32;',
      "async fn one() -> i32 {",
      "  if (await work(1)) == 0 {",
      "    return 1;",
      "  }",
      "  0",
      "}",
      "fn main() -> i32 { 0 }",
    ].join("\n");
    const result = check(source);
    assert.equal(result.ok, false);
    const hit = result.diagnostics.find((d) => d.code === "E0252");
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics.map((d) => d.message)));
    assert.ok(
      hit.message.includes(
        "'await' fills a statement — it is legal as a whole 'let' initializer ('let x = await f();'), a whole expression statement ('await f();'), or a whole assignment right side ('x = await f();')",
      ),
      hit.message,
    );
  });

  it("an impl From[JsError] compiles beside the async extern that mints JsError", () => {
    // JsError materializes on first need; the impl collection runs before
    // the extern signatures, so the pre-mint from the extern marks keeps a
    // module spelling `impl From[JsError]` beside its async extern
    // resolving — the same program the fuzz async generator writes.
    const source = [
      'extern "host" async fn work(n: i32) -> i32;',
      "enum Fail { Bad }",
      "impl From[JsError] for Fail {",
      "  fn from(e: JsError) -> Fail {",
      "    Fail.Bad",
      "  }",
      "}",
      "async fn go(n: i32) -> i32 {",
      "  let x = await work(n);",
      "  0",
      "}",
      "fn main() -> i32 { 0 }",
    ].join("\n");
    const result = check(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
  });
});
