import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile, DYNAMIC_POOL_BASE, generateAbiJson } from "@play-rho/compiler";
import { STD_PKG_ROOT, STD_UNITS_ROOT } from "./std-fixture.js";
import {
  DapServer,
  type DapEvent,
  type DapMessage,
  type DapRequest,
  type DapResponse,
} from "../src/debug/dap.js";
import { DebugSession } from "../src/debug/session.js";
import { WorkerRunner } from "../src/debug/runner.js";
import { compileDebugProject } from "../src/debug/project.js";

/**
 * The project-aware debug session, driven the way VS Code drives it — a
 * client stub over the real `DapServer`, the real `DebugSession`, the real
 * worker debuggee, and the real project compile (`compileDebugProject`, the
 * Node adapter's own hook). The three-tier law, held end to end:
 *
 * - Full rho-source debugging: a manifest project's breakpoints resolve and
 *   hit at the canonical file/line — in the launched root, in a vendored
 *   dependency that ships rho source (its rho.toml walked by the same
 *   resolver), in a configured custom source root, in the declared std's
 *   own rho source, and in an explicitly launched test file that stays the
 *   root. Stepping shows the rho stack frames (the shadow call stack's
 *   callers at their call sites), each with its canonical file; diagnostics
 *   land on the file that owns them.
 * - The opaque no-source boundary: TS/JS host files in the project never
 *   verify a breakpoint, never stop, never lend a rho location to a frame.
 *   A wasm-only dependency (a directory that ships `.wasm` + `.abi.json`
 *   and no rho source) stays opaque behind its doors: doors that carry
 *   scalars only leave the app fully debuggable (the rho call site stops
 *   and steps over the door; the dep never stops as rho and never lends a
 *   rho location), and a door that carries a heap value degrades the launch
 *   to the linked plain run — the dynamic-core shape composes with the
 *   release build only — naming the door and the value kind instead of
 *   pretending to debug.
 * - The source-less root: a compiled-artifact launch says so in the launch
 *   response and on the console, runs to completion, and verifies no
 *   breakpoint.
 */

/** Every stub's session lands here so a test that fails mid-flow cannot
 * leave a parked debuggee worker holding the process open. */
const liveSessions: DebugSession[] = [];

/** A DAP client stub over the real project compile and the real worker. */
class ProjectDapStub {
  readonly messages: DapMessage[] = [];
  private seq = 100;
  private readonly waiters: ((msg: DapMessage) => void)[] = [];
  readonly session: DebugSession;
  readonly server: DapServer;

  constructor() {
    this.session = new DebugSession(() => new WorkerRunner(), {
      compile: (source, path) => compileDebugProject(source, path),
      canonicalize: (path) => {
        try {
          return realpathSync(path);
        } catch {
          return path;
        }
      },
    });
    this.server = new DapServer(this.session, (msg) => {
      this.messages.push(msg);
      for (const waiter of [...this.waiters]) waiter(msg);
    }, {
      readFile: async (path) => readFileSync(path, "utf8"),
      readArtifact: async (path) => new Uint8Array(readFileSync(path)),
    });
    liveSessions.push(this.session);
  }

  request(command: string, args?: Record<string, unknown>): Promise<DapResponse> {
    const request: DapRequest = { seq: this.seq++, type: "request", command, ...(args !== undefined ? { arguments: args } : {}) };
    return this.server.handle(request);
  }

  /** The waits ride a generous ceiling: the debuggee is a worker and the
   * session compiles for real, and a working machine legitimately runs
   * other suites beside this one. */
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

  async waitEvent(name: string, timeoutMs = 45000): Promise<DapEvent | undefined> {
    return (await this.waitFor((m) => m.type === "event" && (m as DapEvent).event === name, timeoutMs)) as DapEvent | undefined;
  }

  /** The `name` event's nth arrival (1-based count), never settling for one
   * an earlier wait already saw. */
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

/** A scratch project directory, removed when the test ends. */
function scratch(label: string): string {
  return mkdtempSync(join(tmpdir(), `rho-dap-${label}-`));
}

/** The 1-based line of the first occurrence of a fragment in a file. */
function lineOf(path: string, fragment: string): number {
  const source = readFileSync(path, "utf8");
  const idx = source.indexOf(fragment);
  assert.ok(idx >= 0, `${path} contains ${fragment}`);
  return source.slice(0, idx).split("\n").length;
}

/** A manifest project with one vendored path dependency that declares its
 * own rho.toml — the shape the CLI's vendored fixtures build — plus the
 * standard library declared the way a real consumer spells it: the
 * `[dependencies]` entry and the node_modules install (a symlink to this
 * repo's own checkout), the route the declared-table walk resolves. */
function writeDepProject(dir: string): { main: string; vec: string } {
  mkdirSync(join(dir, "app", "src"), { recursive: true });
  mkdirSync(join(dir, "app", "vendor", "geom", "src"), { recursive: true });
  writeFileSync(
    join(dir, "app", "rho.toml"),
    '[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n\n[dependencies]\ngeom = "vendor/geom"\nstd = { package = "@play-rho/std", version = "^0.1.0" }\n',
  );
  // The std install: the workspace-symlink shape the LSP's manifest walk
  // realpaths into the canonical checkout.
  const stdScope = join(dir, "app", "node_modules", "@play-rho");
  mkdirSync(stdScope, { recursive: true });
  symlinkSync(STD_PKG_ROOT, join(stdScope, "std"), "dir");
  writeFileSync(
    join(dir, "app", "src", "main.rho"),
    [
      'import "geom/vec" as v;',
      "",
      "fn main() -> i32 {",
      "  let total = v.scale(3);",
      "  println(total);",
      "  0",
      "}",
      "",
    ].join("\n"),
  );
  writeFileSync(join(dir, "app", "vendor", "geom", "rho.toml"), '[package]\nname = "geom"\nversion = "0.2.0"\nentry = "src/vec.rho"\n');
  writeFileSync(
    join(dir, "app", "vendor", "geom", "src", "vec.rho"),
    [
      "pub fn scale(x: i32) -> i32 {",
      "  let mut acc = 0;",
      "  let mut i = 0;",
      "  while i < 3 {",
      "    acc += x;",
      "    i += 1;",
      "  }",
      "  acc",
      "}",
      "",
    ].join("\n"),
  );
  return {
    main: realpathSync(join(dir, "app", "src", "main.rho")),
    vec: realpathSync(join(dir, "app", "vendor", "geom", "src", "vec.rho")),
  };
}

/** A manifest project whose one dependency is a BINARY package: the
 * dependency's source compiles to the dynamic-library artifact set
 * (`geom.wasm` + `geom.abi.json`), staged into a vendor directory with no
 * `.rho` beside them — the wasm-only shape the CLI's link consumes. The
 * app's body names `g.<door>` the caller spells. Returns the app's
 * canonical root and the dependency's wasm path. */
function writeBinaryDepProject(dir: string, libSource: string, mainBody: string[]): { main: string; lib: string } {
  // The dependency: a dynamic library built from source, then staged as
  // bytes only. That is what makes the dependency wasm-only.
  const libReport: { heapStart?: number } = {};
  const lib = compile(libSource, {
    path: join(dir, "dep-src", "geom.rho"),
    build: { library: true, dynamicCore: true, poolBase: DYNAMIC_POOL_BASE, onReport: (r) => { libReport.heapStart = r.heapStart; } },
  });
  assert.equal(lib.ok, true, `the dependency's library build compiles: ${lib.ok ? "" : lib.diagnostics.map((d) => d.message).join("; ")}`);
  assert.ok(lib.wasm !== undefined);
  const abiJson = generateAbiJson(lib.wasm, {
    moduleName: "geom",
    dynamic: { staticDataBase: DYNAMIC_POOL_BASE, heapStart: libReport.heapStart! },
  });
  assert.ok(abiJson !== undefined, "the library module carries its abi description");
  mkdirSync(join(dir, "app", "src"), { recursive: true });
  mkdirSync(join(dir, "app", "vendor", "geom"), { recursive: true });
  const libPath = join(dir, "app", "vendor", "geom", "geom.wasm");
  writeFileSync(libPath, lib.wasm);
  writeFileSync(join(dir, "app", "vendor", "geom", "geom.abi.json"), abiJson);
  writeFileSync(join(dir, "app", "rho.toml"), '[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n\n[dependencies]\ngeom = "vendor/geom"\n');
  const mainPath = join(dir, "app", "src", "main.rho");
  writeFileSync(mainPath, ['import "geom" as g;', "", "fn main() -> i32 {", ...mainBody, "}", ""].join("\n"));
  return { main: realpathSync(mainPath), lib: libPath };
}

interface StackFrameBody {
  id: number;
  name: string;
  line: number;
  column: number;
  source?: { name?: string; path?: string; sourceReference?: number };
}

async function stackOf(client: ProjectDapStub): Promise<StackFrameBody[]> {
  const trace = await client.request("stackTrace", { threadId: 1 });
  assert.equal(trace.success, true);
  return (trace.body as { stackFrames: StackFrameBody[] }).stackFrames;
}

async function localsSorted(client: ProjectDapStub): Promise<[string, string][]> {
  const scopes = await client.request("scopes", { frameId: 0 });
  const ref = (scopes.body as { scopes: { variablesReference: number }[] }).scopes[0]!.variablesReference;
  const vars = await client.request("variables", { variablesReference: ref });
  return (vars.body as { variables: { name: string; value: string }[] }).variables
    .map((v) => [v.name, v.value] as [string, string])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

describe("the project-aware DAP session: the three-tier law", () => {
  afterEach(() => {
    for (const session of liveSessions.splice(0)) session.dispose();
  });

  it("hits a breakpoint inside a vendored dependency and reports the dependency's canonical path, with the caller's frame beneath", async () => {
    const dir = scratch("dep");
    try {
      const { main, vec } = writeDepProject(dir);
      const client = new ProjectDapStub();
      await client.request("initialize", {});
      await client.waitEvent("initialized");
      const launch = await client.request("launch", { program: main });
      assert.equal(launch.success, true, `launch: ${launch.message ?? ""}`);

      // The breakpoint sits INSIDE the dependency's file; the DAP request
      // names it the way VS Code does (the request's source).
      const bpLine = lineOf(vec, "acc += x;");
      const bps = await client.request("setBreakpoints", {
        source: { path: vec },
        breakpoints: [{ line: bpLine }],
      });
      assert.equal(bps.success, true);
      const bpBody = bps.body as { breakpoints: { verified: boolean; line: number; source?: { path?: string } }[] };
      assert.equal(bpBody.breakpoints.length, 1);
      assert.equal(bpBody.breakpoints[0]!.verified, true, JSON.stringify(bpBody.breakpoints[0]));
      assert.equal(bpBody.breakpoints[0]!.line, bpLine);
      assert.equal(bpBody.breakpoints[0]!.source?.path, vec, "the verified breakpoint echoes the dependency's canonical path");

      await client.request("configurationDone");
      const stopped = await client.waitEvent("stopped");
      assert.ok(stopped !== undefined, "the debuggee stops inside the dependency");

      // The stopped frame is the dependency's function at the dependency's
      // file; the caller's frame beneath names the app's file at the call.
      const frames = await stackOf(client);
      assert.equal(frames.length, 2, JSON.stringify(frames));
      assert.equal(frames[0]!.name, "vec.scale");
      assert.equal(frames[0]!.source?.path, vec);
      assert.equal(frames[0]!.line, bpLine);
      assert.equal(frames[1]!.name, "main");
      assert.equal(frames[1]!.source?.path, main);
      assert.equal(frames[1]!.line, lineOf(main, "let total = v.scale(3);"));
      // The locals panel reads the dependency's frame: before the first add.
      assert.deepEqual(await localsSorted(client), [
        ["acc", "0"],
        ["i", "0"],
        ["x", "3"],
      ]);

      // Step over lands on the dependency's own next statement.
      await client.request("next", { threadId: 1 });
      await client.waitEventCount("stopped", 2);
      const frames2 = await stackOf(client);
      assert.equal(frames2[0]!.source?.path, vec);
      assert.equal(frames2[0]!.line, bpLine + 1, "the step moved to the dependency's next line");
      assert.equal(frames2[0]!.name, "vec.scale");

      // Continue: the loop's breakpoint fires on each remaining iteration —
      // the values read before each stopped add — then the run exits with
      // the app's own output.
      await client.request("continue", { threadId: 1 });
      const second = await client.waitEventCount("stopped", 3);
      assert.ok(second !== undefined, "the breakpoint fires on the second iteration");
      assert.deepEqual(await localsSorted(client), [
        ["acc", "3"],
        ["i", "1"],
        ["x", "3"],
      ]);
      await client.request("continue", { threadId: 1 });
      const third = await client.waitEventCount("stopped", 4);
      assert.ok(third !== undefined, "the breakpoint fires on the third iteration");
      assert.deepEqual(await localsSorted(client), [
        ["acc", "6"],
        ["i", "2"],
        ["x", "3"],
      ]);
      await client.request("continue", { threadId: 1 });
      const exited = await client.waitEvent("exited");
      assert.ok(exited !== undefined, "the run exits");
      assert.equal((exited!.body as { exitCode: number }).exitCode, 0);
      const text = client.events("output").map((o) => (o.body as { output: string }).output).join("");
      assert.equal(text.trim(), "9", "the app printed the dependency's result");
      await client.request("disconnect", {});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves breakpoints per file in a multi-file project: each set names its own file and hits there", async () => {
    const dir = scratch("multi");
    try {
      mkdirSync(join(dir, "proj", "src"), { recursive: true });
      writeFileSync(join(dir, "proj", "rho.toml"), '[package]\nname = "proj"\nversion = "0.1.0"\nentry = "src/main.rho"\n');
      const mainPath = join(dir, "proj", "src", "main.rho");
      const helperPath = join(dir, "proj", "src", "helper.rho");
      writeFileSync(
        mainPath,
        [
          'import "helper";',
          "",
          "fn main() -> i32 {",
          "  let mut seen = 0;",
          "  let mut round = 0;",
          "  while round < 2 {",
          "    seen += helper.bump(round);",
          "    round += 1;",
          "  }",
          '  println(seen);',
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      writeFileSync(
        helperPath,
        [
          "pub fn bump(n: i32) -> i32 {",
          "  let bumped = n + 1;",
          "  bumped",
          "}",
          "",
        ].join("\n"),
      );
      const main = realpathSync(mainPath);
      const helper = realpathSync(helperPath);
      const client = new ProjectDapStub();
      await client.request("initialize", {});
      await client.waitEvent("initialized");
      const launch = await client.request("launch", { program: main });
      assert.equal(launch.success, true, `launch: ${launch.message ?? ""}`);

      // Two per-file uploads, the way a client sends them: one for the
      // helper's statement, one for the loop body in main.
      const helperBps = await client.request("setBreakpoints", {
        source: { path: helper },
        breakpoints: [{ line: lineOf(helper, "let bumped = n + 1;") }],
      });
      const helperBody = helperBps.body as { breakpoints: { verified: boolean; source?: { path?: string } }[] };
      assert.equal(helperBody.breakpoints[0]!.verified, true);
      assert.equal(helperBody.breakpoints[0]!.source?.path, helper);
      const mainBps = await client.request("setBreakpoints", {
        source: { path: main },
        breakpoints: [{ line: lineOf(main, "seen += helper.bump(round);") }],
      });
      const mainBody = mainBps.body as { breakpoints: { verified: boolean; source?: { path?: string } }[] };
      assert.equal(mainBody.breakpoints[0]!.verified, true);
      assert.equal(mainBody.breakpoints[0]!.source?.path, main);

      await client.request("configurationDone");
      // First stop: main's own breakpoint at the call statement — the root
      // file's coordinates, one frame.
      const first = await client.waitEvent("stopped");
      assert.ok(first !== undefined);
      const frames = await stackOf(client);
      assert.equal(frames.length, 1, JSON.stringify(frames));
      assert.equal(frames[0]!.name, "main");
      assert.equal(frames[0]!.source?.path, main);
      assert.equal(frames[0]!.line, lineOf(main, "seen += helper.bump(round);"));
      // Continue into the call: the helper's breakpoint fires inside the
      // callee's file, with main's caller frame beneath it at the call.
      await client.request("continue", { threadId: 1 });
      const second = await client.waitEventCount("stopped", 2);
      assert.ok(second !== undefined, "the helper's breakpoint fires inside the callee");
      const frames2 = await stackOf(client);
      assert.equal(frames2.length, 2, JSON.stringify(frames2));
      assert.equal(frames2[0]!.name, "helper.bump");
      assert.equal(frames2[0]!.source?.path, helper);
      assert.equal(frames2[0]!.line, lineOf(helper, "let bumped = n + 1;"));
      assert.equal(frames2[1]!.name, "main", JSON.stringify(frames2));
      assert.equal(frames2[1]!.source?.path, main);
      assert.equal(frames2[1]!.line, lineOf(main, "seen += helper.bump(round);"));
      // Step out lands on main's own next statement — the caller's file,
      // never the helper's line number misread onto main.
      await client.request("stepOut", { threadId: 1 });
      const third = await client.waitEventCount("stopped", 3);
      assert.ok(third !== undefined, "the step out lands on the caller's next statement");
      const frames3 = await stackOf(client);
      assert.equal(frames3.length, 1, JSON.stringify(frames3));
      assert.equal(frames3[0]!.name, "main");
      assert.equal(frames3[0]!.source?.path, main);
      assert.equal(frames3[0]!.line, lineOf(main, "round += 1;"));
      assert.deepEqual(await localsSorted(client), [
        ["round", "0"],
        ["seen", "1"],
      ]);
      // The per-file law: clearing the HELPER's set leaves main's armed —
      // the second round's call-site breakpoint fires.
      await client.request("setBreakpoints", { source: { path: helper }, breakpoints: [] });
      await client.request("continue", { threadId: 1 });
      const fourth = await client.waitEventCount("stopped", 4);
      assert.ok(fourth !== undefined, "main's breakpoint survives the helper's clear");
      const frames4 = await stackOf(client);
      assert.equal(frames4[0]!.source?.path, main);
      // Clearing main's set too: the run finishes untouched.
      await client.request("setBreakpoints", { source: { path: main }, breakpoints: [] });
      await client.request("continue", { threadId: 1 });
      const exited = await client.waitEvent("exited");
      assert.ok(exited !== undefined);
      assert.equal((exited!.body as { exitCode: number }).exitCode, 0);
      await client.request("disconnect", {});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a configured custom source root resolves the project's own imports: breakpoints and frames land on the canonical files under it", async () => {
    const dir = scratch("srcroot");
    try {
      // The manifest's `[package] source` points at "lib" — not the default
      // "src". The shared resolver's walk carries the root, so the route
      // imports resolve under it and the debug session maps them back.
      mkdirSync(join(dir, "proj", "lib"), { recursive: true });
      writeFileSync(join(dir, "proj", "rho.toml"), '[package]\nname = "proj"\nversion = "0.1.0"\nsource = "lib"\n');
      const mainPath = join(dir, "proj", "lib", "main.rho");
      const utilPath = join(dir, "proj", "lib", "util.rho");
      writeFileSync(
        mainPath,
        [
          'import "util";',
          "",
          "fn main() -> i32 {",
          "  let doubled = util.twice(21);",
          '  println(doubled);',
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      writeFileSync(utilPath, "pub fn twice(n: i32) -> i32 {\n  let m = n * 2;\n  m\n}\n");
      const main = realpathSync(mainPath);
      const util = realpathSync(utilPath);
      const client = new ProjectDapStub();
      await client.request("initialize", {});
      await client.waitEvent("initialized");
      const launch = await client.request("launch", { program: main });
      assert.equal(launch.success, true, `launch: ${launch.message ?? ""}`);
      const bps = await client.request("setBreakpoints", {
        source: { path: util },
        breakpoints: [{ line: lineOf(util, "let m = n * 2;") }],
      });
      const bpBody = bps.body as { breakpoints: { verified: boolean; source?: { path?: string } }[] };
      assert.equal(bpBody.breakpoints[0]!.verified, true);
      assert.equal(bpBody.breakpoints[0]!.source?.path, util);
      await client.request("configurationDone");
      await client.request("continue", { threadId: 1 });
      const stopped = await client.waitEvent("stopped");
      assert.ok(stopped !== undefined, "the breakpoint fires inside the custom-root file");
      const frames = await stackOf(client);
      assert.equal(frames.length, 2, JSON.stringify(frames));
      assert.equal(frames[0]!.source?.path, util);
      assert.equal(frames[1]!.source?.path, main);
      await client.request("setBreakpoints", { source: { path: util }, breakpoints: [] });
      await client.request("continue", { threadId: 1 });
      const exited = await client.waitEvent("exited");
      assert.ok(exited !== undefined);
      assert.equal((exited!.body as { exitCode: number }).exitCode, 0);
      const text = client
        .events("output")
        .filter((o) => (o.body as { category?: string }).category === "stdout")
        .map((o) => (o.body as { output: string }).output)
        .join("");
      assert.equal(text.trim(), "42");
      await client.request("disconnect", {});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a test-file launch keeps the launched file as the root, its breakpoints work, and the project's dependency graph rides along", async () => {
    const dir = scratch("testfile");
    try {
      const { main: _main, vec } = writeDepProject(dir);
      mkdirSync(join(dir, "app", "tests"), { recursive: true });
      const testPath = join(dir, "app", "tests", "vec.test.rho");
      writeFileSync(
        testPath,
        [
          'import "geom/vec" as v;',
          'import "std/test";',
          "",
          "fn main() -> i32 {",
          "  let mut s = test.suite();",
          '  s.eq("scale", 9, v.scale(3));',
          "  println(s.report());",
          "  s.exitCode()",
          "}",
          "",
        ].join("\n"),
      );
      const testFile = realpathSync(testPath);
      const client = new ProjectDapStub();
      await client.request("initialize", {});
      await client.waitEvent("initialized");
      // The launch names the TEST file, `rho test`-style: it stays the root.
      const launch = await client.request("launch", { program: testFile });
      assert.equal(launch.success, true, `launch: ${launch.message ?? ""}`);
      // A breakpoint in the test file itself...
      const suiteLine = lineOf(testFile, 's.eq("scale", 9, v.scale(3));');
      const testBps = await client.request("setBreakpoints", {
        source: { path: testFile },
        breakpoints: [{ line: suiteLine }],
      });
      const testBody = testBps.body as { breakpoints: { verified: boolean; source?: { path?: string } }[] };
      assert.equal(testBody.breakpoints[0]!.verified, true, JSON.stringify(testBody.breakpoints[0]));
      assert.equal(testBody.breakpoints[0]!.source?.path, testFile);
      // ...and one inside the dependency the test imports — the manifest's
      // graph resolved for the test launch too.
      const vecBps = await client.request("setBreakpoints", {
        source: { path: vec },
        breakpoints: [{ line: lineOf(vec, "acc += x;") }],
      });
      assert.equal((vecBps.body as { breakpoints: { verified: boolean }[] }).breakpoints[0]!.verified, true);
      // ...and one inside the declared std dependency, whose rho source
      // ships with the repo checkout the install symlinks: the same table,
      // the canonical disk path.
      const stdTest = realpathSync(join(STD_UNITS_ROOT, "test.rho"));
      // eq's body statement (the signature's next line) — the check the
      // test's own suite call runs through.
      const stdLine = lineOf(stdTest, "pub fn eq[T]") + 1;
      const stdBps = await client.request("setBreakpoints", {
        source: { path: stdTest },
        breakpoints: [{ line: stdLine }],
      });
      const stdBody = stdBps.body as { breakpoints: { verified: boolean; source?: { path?: string } }[] };
      assert.equal(stdBody.breakpoints[0]!.verified, true, JSON.stringify(stdBody.breakpoints[0]));
      assert.equal(stdBody.breakpoints[0]!.source?.path, stdTest);

      await client.request("configurationDone");
      // First stop: the test file's OWN breakpoint — the root's lines are
      // the client's coordinates, the stop's file is the test file.
      const stopped = await client.waitEvent("stopped");
      assert.ok(stopped !== undefined, "the test file's breakpoint fires first");
      const frames = await stackOf(client);
      assert.equal(frames.length, 1, JSON.stringify(frames));
      assert.equal(frames[0]!.name, "main");
      assert.equal(frames[0]!.source?.path, testFile, "the launched test file is the root");
      assert.equal(frames[0]!.line, suiteLine);
      // Continue into the call: the dependency's breakpoint fires, and the
      // caller's frame beneath is the TEST file's main.
      await client.request("continue", { threadId: 1 });
      const second = await client.waitEventCount("stopped", 2);
      assert.ok(second !== undefined, "the debuggee stops inside the dependency the test imports");
      const frames2 = await stackOf(client);
      assert.equal(frames2[0]!.source?.path, vec);
      assert.equal(frames2[1]!.name, "main");
      assert.equal(frames2[1]!.source?.path, testFile);
      assert.equal(frames2[1]!.line, suiteLine);
      // Clear the dependency's set (its own per-file clear — the loop's
      // remaining iterations run free), and the next stop is the std's own
      // breakpoint inside eq: the installed std's rho source debugs like
      // the project's own files.
      await client.request("setBreakpoints", { source: { path: vec }, breakpoints: [] });
      await client.request("continue", { threadId: 1 });
      const third = await client.waitEventCount("stopped", 3);
      assert.ok(third !== undefined, "the std's breakpoint fires");
      const frames3 = await stackOf(client);
      assert.equal(frames3[0]!.source?.path, stdTest);
      assert.equal(frames3[0]!.line, stdLine);
      assert.equal(frames3[1]!.source?.path, testFile);
      // Clear the root's set (the bare clear) and the std's, and the suite
      // finishes.
      await client.request("setBreakpoints", { lines: [] });
      await client.request("setBreakpoints", { source: { path: stdTest }, breakpoints: [] });
      await client.request("continue", { threadId: 1 });
      const exited = await client.waitEvent("exited");
      assert.ok(exited !== undefined, "the test run exits");
      assert.equal((exited!.body as { exitCode: number }).exitCode, 0, "the suite passed");
      await client.request("disconnect", {});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a test-file launch with no manifest above it refuses naming the std declaration cure", async () => {
    // `rho test`-style launches lean on the manifest for the std route and
    // every dependency. A test file with no rho.toml anywhere above it is
    // not a project — and its `import "std/test"` cannot resolve — so the
    // launch refuses with the same declaration-and-install cure the CLI
    // and the plain-runner path print, never a bare unresolved-import
    // shape and never a crash.
    const dir = scratch("manifestless");
    try {
      const testPath = join(dir, "vec.test.rho");
      writeFileSync(
        testPath,
        [
          'import "std/test";',
          "",
          "fn main() -> i32 {",
          "  let mut s = test.suite();",
          '  s.eq("two", 2, 1 + 1);',
          "  println(s.report());",
          "  s.exitCode()",
          "}",
          "",
        ].join("\n"),
      );
      const client = new ProjectDapStub();
      await client.request("initialize", {});
      const refused = await client.request("launch", { program: testPath });
      assert.equal(refused.success, false, "the manifest-less test file refuses the launch");
      assert.match(
        refused.message ?? "",
        /imports 'std\/test' and nothing answers — this directory has no rho\.toml.*— the standard library is an ordinary package: run 'rho add @play-rho\/std' \(it declares 'std = \{ package = "@play-rho\/std", version = "\^0\.1\.0" \}' in rho\.toml's \[dependencies\] and installs it\), or declare that entry and run 'npm install @play-rho\/std' by hand/,
        `the cure names the add and the hand steps: ${refused.message ?? ""}`,
      );
      await client.request("disconnect", {});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("maps a compile error to the file that owns it, in the file's own coordinates", async () => {
    const dir = scratch("diag");
    try {
      mkdirSync(join(dir, "proj", "src"), { recursive: true });
      writeFileSync(join(dir, "proj", "rho.toml"), '[package]\nname = "proj"\nversion = "0.1.0"\nentry = "src/main.rho"\n');
      const mainPath = join(dir, "proj", "src", "main.rho");
      const helperPath = join(dir, "proj", "src", "helper.rho");
      writeFileSync(mainPath, 'import "helper";\n\nfn main() -> i32 {\n  helper.bump(1)\n}\n');
      writeFileSync(helperPath, "pub fn bump(n: i32) -> i32 {\n  \"not a number\"\n}\n");
      const helper = realpathSync(helperPath);
      const client = new ProjectDapStub();
      await client.request("initialize", {});
      const launch = await client.request("launch", { program: realpathSync(mainPath) });
      assert.equal(launch.success, false, "the broken project refuses the launch");
      // The error's location names the file that owns it (the helper), at
      // the helper's own line/column — not the root's coordinates.
      assert.match(launch.message ?? "", new RegExp(helper.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ":2:"));
      await client.request("disconnect", {});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("TS/JS host code is never stepped as rho: its breakpoints refuse honestly, the launch runs", async () => {
    const dir = scratch("host");
    try {
      const { main } = writeDepProject(dir);
      // A TS/JS host file inside the project: the resolver's walk ignores
      // it, and so must the debugger.
      writeFileSync(join(dir, "app", "src", "host.ts"), "export function bootstrap(): void {}\n");
      const hostFile = join(dir, "app", "src", "host.ts");
      const client = new ProjectDapStub();
      await client.request("initialize", {});
      await client.waitEvent("initialized");
      const launch = await client.request("launch", { program: main });
      assert.equal(launch.success, true, `the host file does not fail the launch: ${launch.message ?? ""}`);
      const bpLine = lineOf(hostFile, "bootstrap");
      const bps = await client.request("setBreakpoints", {
        source: { path: hostFile },
        breakpoints: [{ line: bpLine }, { line: 1 }],
      });
      assert.equal(bps.success, true, "the refusal is per breakpoint, not a failed request");
      const bodies = (bps.body as { breakpoints: { verified: boolean; message?: string }[] }).breakpoints;
      assert.equal(bodies.length, 2);
      for (const bp of bodies) {
        assert.equal(bp.verified, false, JSON.stringify(bp));
        assert.match(bp.message ?? "", /no rho source/, "the refusal names the law");
      }
      // A path the compiled set cannot own at all refuses the same way.
      const outside = await client.request("setBreakpoints", {
        source: { path: join(dir, "elsewhere.rho") },
        breakpoints: [{ line: 1 }],
      });
      assert.equal((outside.body as { breakpoints: { verified: boolean; message?: string }[] }).breakpoints[0]!.verified, false);
      await client.request("configurationDone");
      const exited = await client.waitEvent("exited");
      assert.ok(exited !== undefined, "the run completes untouched by the refused breakpoints");
      assert.equal((exited!.body as { exitCode: number }).exitCode, 0);
      // No stop ever happened — stepping host code never stops as rho.
      assert.equal(client.events("stopped").length, 0);
      await client.request("disconnect", {});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a wasm-only dependency with scalar-only doors stays opaque: the rho call site stops, the door call steps over, no rho location is ever fabricated for the dep", async () => {
    const dir = scratch("wasmdep");
    try {
      const { main, lib } = writeBinaryDepProject(dir, "pub fn scale(x: i32) -> i32 {\n  x * 10\n}\n", ["  let x = g.scale(3);", "  println(x);", "  0"]);
      const client = new ProjectDapStub();
      await client.request("initialize", {});
      await client.waitEvent("initialized");
      const launch = await client.request("launch", { program: main });
      // The wasm-only dependency does NOT fail the launch, and the session
      // stays a rho-source session: the app kept the instruments.
      assert.equal(launch.success, true, `launch: ${launch.message ?? ""}`);
      assert.equal((launch.body as { rhoSource?: boolean }).rhoSource, true);
      // A breakpoint at the rho call site — the statement that calls the
      // dependency's door — verifies against the app's own file.
      const callLine = lineOf(main, "g.scale(3)");
      const bps = await client.request("setBreakpoints", {
        source: { path: main },
        breakpoints: [{ line: callLine }],
      });
      const bpBody = bps.body as { breakpoints: { verified: boolean; source?: { path?: string } }[] };
      assert.equal(bpBody.breakpoints[0]!.verified, true, JSON.stringify(bpBody.breakpoints[0]));
      assert.equal(bpBody.breakpoints[0]!.source?.path, main);
      // The dependency ships no rho source: its wasm file and its
      // synthesized link surface answer unverified — never a fabricated
      // binding, never a failed request.
      const wasmBp = await client.request("setBreakpoints", {
        source: { path: lib },
        breakpoints: [{ line: 1 }],
      });
      const wasmBody = (wasmBp.body as { breakpoints: { verified: boolean; message?: string }[] }).breakpoints[0]!;
      assert.equal(wasmBody.verified, false);
      assert.match(wasmBody.message ?? "", /no rho source/);
      const surfaceBp = await client.request("setBreakpoints", {
        source: { path: "<geom link surface>" },
        breakpoints: [{ line: 1 }],
      });
      const surfaceBody = (surfaceBp.body as { breakpoints: { verified: boolean; message?: string }[] }).breakpoints[0]!;
      assert.equal(surfaceBody.verified, false);
      assert.match(surfaceBody.message ?? "", /synthesized surface/);

      await client.request("configurationDone");
      // The stop lands AT the rho call site — the app's own file, the
      // app's own line. The stack carries only rho frames: the door call
      // contributes no frame and no fabricated location.
      const stopped = await client.waitEvent("stopped");
      assert.ok(stopped !== undefined, "the debuggee stops at the rho call site");
      const frames = await stackOf(client);
      assert.equal(frames.length, 1, JSON.stringify(frames));
      assert.equal(frames[0]!.name, "main");
      assert.equal(frames[0]!.source?.path, main);
      assert.equal(frames[0]!.line, callLine);
      // Stepping over the door call: the dependency executes opaquely (no
      // stop inside it), and the next stop is the app's own next statement.
      await client.request("next", { threadId: 1 });
      const second = await client.waitEventCount("stopped", 2);
      assert.ok(second !== undefined, "the step over the door lands on the next rho statement");
      const frames2 = await stackOf(client);
      assert.equal(frames2.length, 1, JSON.stringify(frames2));
      assert.equal(frames2[0]!.source?.path, main);
      assert.equal(frames2[0]!.line, lineOf(main, "println(x);"));
      // The door's answer is in the app's local: the scalar crossed the
      // boundary exactly.
      assert.deepEqual(await localsSorted(client), [["x", "30"]]);
      await client.request("continue", { threadId: 1 });
      const exited = await client.waitEvent("exited");
      assert.ok(exited !== undefined, "the run completes");
      assert.equal((exited!.body as { exitCode: number }).exitCode, 0);
      const text = client
        .events("output")
        .filter((o) => (o.body as { category?: string }).category === "stdout")
        .map((o) => (o.body as { output: string }).output)
        .join("");
      assert.equal(text.trim(), "30", "the dependency's door answered through the debug run");
      await client.request("disconnect", {});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a wasm-only dependency that cannot be linked refuses the launch, naming the file and the cure", async () => {
    // The link reads its memory law from the dependency's own artifacts; a
    // package whose bytes arrive without the abi.json that carries them, or
    // whose shipped windows collide with another's, refuses BEFORE any
    // compile — the launch fails with the same line the CLI's link prints.
    // The missing-artifact and overlapping-window shapes are the two laws
    // binaryDependenciesOf enforces; the unparseable and memory-less
    // records are the file's own corruption shapes.
    const dir = scratch("wasmrefuse");
    try {
      // The abi.json missing beside the wasm: the cure names the rebuild.
      const missing = writeBinaryDepProject(join(dir, "missing-abi"), "pub fn scale(x: i32) -> i32 {\n  x * 10\n}\n", ["  let x = g.scale(3);", "  0"]);
      rmSync(join(dir, "missing-abi", "app", "vendor", "geom", "geom.abi.json"));
      const clientA = new ProjectDapStub();
      await clientA.request("initialize", {});
      const refusedA = await clientA.request("launch", { program: missing.main });
      assert.equal(refusedA.success, false, "the launch refuses a dependency that ships no abi.json");
      assert.match(refusedA.message ?? "", /ships no geom\.abi\.json/);
      assert.match(refusedA.message ?? "", /rho build --lib/, "the refusal names the rebuild cure");
      await clientA.request("disconnect", {});

      // An abi.json that carries no memory block: the link cannot place the
      // dependency's pool.
      const noMemory = writeBinaryDepProject(join(dir, "no-memory"), "pub fn scale(x: i32) -> i32 {\n  x * 10\n}\n", ["  let x = g.scale(3);", "  0"]);
      writeFileSync(join(dir, "no-memory", "app", "vendor", "geom", "geom.abi.json"), JSON.stringify({ name: "geom" }));
      const clientB = new ProjectDapStub();
      await clientB.request("initialize", {});
      const refusedB = await clientB.request("launch", { program: noMemory.main });
      assert.equal(refusedB.success, false);
      assert.match(refusedB.message ?? "", /carries no memory block/);
      await clientB.request("disconnect", {});

      // An abi.json that does not parse: the read names the file.
      const badAbi = writeBinaryDepProject(join(dir, "bad-abi"), "pub fn scale(x: i32) -> i32 {\n  x * 10\n}\n", ["  let x = g.scale(3);", "  0"]);
      writeFileSync(join(dir, "bad-abi", "app", "vendor", "geom", "geom.abi.json"), "not json at all");
      const clientC = new ProjectDapStub();
      await clientC.request("initialize", {});
      const refusedC = await clientC.request("launch", { program: badAbi.main });
      assert.equal(refusedC.success, false);
      assert.match(refusedC.message ?? "", /failed to read '.*geom\.abi\.json'/);
      await clientC.request("disconnect", {});

      // Two dependencies whose shipped static-data windows overlap: both
      // libraries pool at the dynamic base, and two linked modules sharing
      // one memory would corrupt each other's literals.
      const overlapDir = join(dir, "overlap");
      const reportGeom: { heapStart?: number } = {};
      const reportAlt: { heapStart?: number } = {};
      // A static string gives each library a non-empty pool: heapStart sits
      // above staticDataBase, so both windows genuinely overlap at the
      // dynamic base. (An empty pool leaves the two windows disjoint — the
      // zero-width shape never overlaps.)
      const libGeom = compile("pub fn scale(x: i32) -> i32 {\n  x * 10\n}\n\npub fn label() -> string {\n  \"geom-literal-pool-data\"\n}\n", {
        path: join(overlapDir, "geom-src", "geom.rho"),
        build: { library: true, dynamicCore: true, poolBase: DYNAMIC_POOL_BASE, onReport: (r) => { reportGeom.heapStart = r.heapStart; } },
      });
      const libAlt = compile("pub fn twice(x: i32) -> i32 {\n  x * 2\n}\n\npub fn label() -> string {\n  \"alt-literal-pool-data\"\n}\n", {
        path: join(overlapDir, "alt-src", "alt.rho"),
        build: { library: true, dynamicCore: true, poolBase: DYNAMIC_POOL_BASE, onReport: (r) => { reportAlt.heapStart = r.heapStart; } },
      });
      assert.equal(libGeom.ok, true, "the geom library build compiles");
      assert.equal(libAlt.ok, true, "the alt library build compiles");
      const abiGeom = generateAbiJson(libGeom.wasm!, { moduleName: "geom", dynamic: { staticDataBase: DYNAMIC_POOL_BASE, heapStart: reportGeom.heapStart! } });
      const abiAlt = generateAbiJson(libAlt.wasm!, { moduleName: "alt", dynamic: { staticDataBase: DYNAMIC_POOL_BASE, heapStart: reportAlt.heapStart! } });
      assert.ok(abiGeom !== undefined && abiAlt !== undefined);
      mkdirSync(join(overlapDir, "app", "src"), { recursive: true });
      mkdirSync(join(overlapDir, "app", "vendor", "geom"), { recursive: true });
      mkdirSync(join(overlapDir, "app", "vendor", "alt"), { recursive: true });
      writeFileSync(join(overlapDir, "app", "vendor", "geom", "geom.wasm"), libGeom.wasm!);
      writeFileSync(join(overlapDir, "app", "vendor", "geom", "geom.abi.json"), abiGeom);
      writeFileSync(join(overlapDir, "app", "vendor", "alt", "alt.wasm"), libAlt.wasm!);
      writeFileSync(join(overlapDir, "app", "vendor", "alt", "alt.abi.json"), abiAlt);
      writeFileSync(
        join(overlapDir, "app", "rho.toml"),
        '[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n\n[dependencies]\ngeom = "vendor/geom"\nalt = "vendor/alt"\n',
      );
      const overlapMain = join(overlapDir, "app", "src", "main.rho");
      writeFileSync(overlapMain, ['import "geom" as g;', 'import "alt" as a;', "", "fn main() -> i32 {", "  let x = g.scale(3);", "  let y = a.twice(x);", "  println(y);", "  0", "}", ""].join("\n"));
      const clientD = new ProjectDapStub();
      await clientD.request("initialize", {});
      const refusedD = await clientD.request("launch", { program: realpathSync(overlapMain) });
      assert.equal(refusedD.success, false, "overlapping shipped windows refuse the launch");
      assert.match(refusedD.message ?? "", /overlapping static-data windows/);
      assert.match(refusedD.message ?? "", /'geom' and 'alt'/, "the refusal names both dependencies");
      await clientD.request("disconnect", {});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a wasm-only dependency whose doors carry heap values degrades to the linked plain run, and the launch names the door", async () => {
    const dir = scratch("wasmheapdep");
    try {
      // The door takes and returns a string — a heap value the two memories
      // cannot share, so the consumer must join the link's shared memory
      // (the dynamic-core shape, release-only) and the launch degrades.
      const { main } = writeBinaryDepProject(dir, 'pub fn shout(msg: string) -> string {\n  msg + "!"\n}\n', ['  let s = g.shout("hey");', "  println(s);", "  0"]);
      const client = new ProjectDapStub();
      await client.request("initialize", {});
      await client.waitEvent("initialized");
      const launch = await client.request("launch", { program: main });
      // The heap-carrying door does NOT fail the launch either.
      assert.equal(launch.success, true, `launch: ${launch.message ?? ""}`);
      const launchBody = launch.body as { rhoSource?: boolean; message?: string };
      assert.equal(launchBody.rhoSource, false, "the response states the session is not a rho-source session");
      assert.match(launchBody.message ?? "", /door '\$shout'/, "the degrade names the door");
      assert.match(launchBody.message ?? "", /'geom'/, "the degrade names the dependency");
      assert.match(launchBody.message ?? "", /heap value/, "the degrade names the law");
      const consoleNote = client
        .events("output")
        .map((o) => (o.body as { category?: string; output: string }).output)
        .join("");
      assert.match(consoleNote, /\$shout/, "the console says the degradation in words");
      // Breakpoints — even in the app's own rho file — cannot bind: the
      // linked consumer cannot carry the step hook.
      const bps = await client.request("setBreakpoints", {
        source: { path: main },
        breakpoints: [{ line: lineOf(main, "g.shout(") }],
      });
      const bpBody = (bps.body as { breakpoints: { verified: boolean; message?: string }[] }).breakpoints[0]!;
      assert.equal(bpBody.verified, false);
      assert.match(bpBody.message ?? "", /cannot bind/);
      // The synthesized surface is no breakpoint target either — the
      // degraded session's answer names its law.
      const surface = await client.request("setBreakpoints", {
        source: { path: "<geom link surface>" },
        breakpoints: [{ line: 1 }],
      });
      const surfaceBody = (surface.body as { breakpoints: { verified: boolean; message?: string }[] }).breakpoints[0]!;
      assert.equal(surfaceBody.verified, false);
      assert.match(surfaceBody.message ?? "", /cannot bind/);
      await client.request("configurationDone");
      // The run goes through the doors and completes honestly — the heap
      // value crossed the link's one shared memory.
      const exited = await client.waitEvent("exited");
      assert.ok(exited !== undefined, "the linked run completes");
      assert.equal((exited!.body as { exitCode: number }).exitCode, 0);
      const text = client
        .events("output")
        .filter((o) => (o.body as { category?: string }).category !== "console")
        .map((o) => (o.body as { output: string }).output)
        .join("");
      assert.match(text, /hey!/, "the dependency's door answered with the string it built");
      assert.equal(client.events("stopped").length, 0, "no rho stop ever fires in a linked launch");
      await client.request("disconnect", {});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a source-less root (a compiled artifact) states the degradation and runs to completion", async () => {
    const dir = scratch("artifact");
    try {
      // A release module the compiler built earlier: no rho_debug section,
      // no composite source — the source-less root.
      const built = compile('fn main() -> i32 {\n  println("artifact ran");\n  7\n}\n', { path: join(dir, "built.rho") });
      assert.equal(built.ok, true);
      assert.ok(built.wasm !== undefined);
      const artifactPath = join(dir, "built.wasm");
      writeFileSync(artifactPath, built.wasm);
      const client = new ProjectDapStub();
      await client.request("initialize", {});
      await client.waitEvent("initialized");
      const launch = await client.request("launch", { program: artifactPath });
      assert.equal(launch.success, true, `launch: ${launch.message ?? ""}`);
      const launchBody = launch.body as { rhoSource?: boolean; message?: string };
      assert.equal(launchBody.rhoSource, false);
      assert.match(launchBody.message ?? "", /no rho source/);
      assert.match(
        client.events("output").map((o) => (o.body as { output: string }).output).join(""),
        /no rho source/,
        "the console says the degradation in words",
      );
      // Breakpoints cannot bind, and say why.
      const bps = await client.request("setBreakpoints", { lines: [1] });
      const bpBody = (bps.body as { breakpoints: { verified: boolean; message?: string }[] }).breakpoints[0]!;
      assert.equal(bpBody.verified, false);
      assert.match(bpBody.message ?? "", /no rho source/);
      await client.request("configurationDone");
      const exited = await client.waitEvent("exited");
      assert.ok(exited !== undefined, "the artifact runs to completion");
      assert.equal((exited!.body as { exitCode: number }).exitCode, 7, "main's own status");
      const text = client
        .events("output")
        .filter((o) => (o.body as { category?: string }).category === "stdout")
        .map((o) => (o.body as { output: string }).output)
        .join("");
      assert.match(text, /artifact ran/);
      assert.equal(client.events("stopped").length, 0);
      // Frames: a session that never stopped answers empty — never a
      // fabricated location.
      const trace = await client.request("stackTrace", { threadId: 1 });
      assert.deepEqual(trace.body, { stackFrames: [], totalFrames: 0 });
      await client.request("disconnect", {});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a launch of bytes that are no rho module states the degradation, and the run's failure surfaces", async () => {
    const dir = scratch("notrho");
    try {
      const artifactPath = join(dir, "junk.wasm");
      writeFileSync(artifactPath, new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 9, 9, 9]));
      const client = new ProjectDapStub();
      await client.request("initialize", {});
      const launch = await client.request("launch", { program: artifactPath });
      assert.equal(launch.success, true, "the bytes launch as a source-less session");
      assert.equal((launch.body as { rhoSource?: boolean }).rhoSource, false);
      await client.request("configurationDone");
      const exited = await client.waitEvent("exited");
      assert.ok(exited !== undefined, "the run ends");
      assert.equal((exited!.body as { exitCode: number }).exitCode, 1);
      // The engine's refusal surfaces on the adapter's stderr voice.
      const stderr = client.events("output").filter((o) => (o.body as { category?: string }).category === "stderr");
      assert.ok(stderr.length > 0, "the instantiation failure is reported");
      await client.request("disconnect", {});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
