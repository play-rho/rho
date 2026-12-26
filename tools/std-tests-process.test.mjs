// std/process — the process unit over its rho_process group and the WASI
// exit shim: the driver's poll laws under a never-cancelled host, the
// group's own binding and refusal laws, the RhoExit path (catchable with
// .code, the trap record empty, the next export call running), the
// host-cancelled loop stopping at its next poll with zero live objects,
// the real-subprocess exit statuses under `rho run` (in-process and
// wasmtime), and the interrupt registration refused by name everywhere.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { declareStdDependency } from "../packages/cli/test/std-fixture.mjs";
import {
  compileProject,
  instantiateRho,
  RhoExit,
  RhoRefused,
  rhoProcessGroupFor,
  TRAP_KIND_NONE,
  TRAP_RECORD_ADDR,
} from "../packages/compiler/dist/src/index.js";
import { generateGlue } from "../packages/cli/dist/glue.js";
import { SCRATCH_ROOT } from "../packages/cli/test/scratch-root.mjs";
import { resolverTarget } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { testsDir, root } from "./std-test-shared.mjs";

/** Compile a source through the repo's dependency table (std included). */
function compileOk(source, name = "process-probe.rho") {
  const path = join(testsDir, name);
  const project = compileProject(source, {
    path,
    scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
    resolve: (p, importingFile) => {
      try {
        return readFileSync(resolverTarget(p, importingFile), "utf8");
      } catch {
        return null;
      }
    },
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  return project.result.wasm;
}

/** The instance's trap record's kind word (TRAP_KIND_NONE = no record written). */
function trapRecordKind(instance) {
  const memory = instance.exports["memory"];
  if (!(memory instanceof WebAssembly.Memory)) return undefined;
  const view = new DataView(memory.buffer);
  if (TRAP_RECORD_ADDR + 4 > view.byteLength) return undefined;
  return view.getUint32(TRAP_RECORD_ADDR, true);
}

describe("std/process", () => {
  it("the driver's poll laws under a never-cancelled host, leak-free", async () => {
    const wasm = compileOk(readFileSync(join(testsDir, "process_api.rho"), "utf8"), "process_api.rho");
    const out = { text: "" };
    const host = rhoProcessGroupFor(wasm);
    assert.ok(host !== undefined, "a process-reading module builds the group");
    const instance = await instantiateRho(wasm.slice(), (chunk) => {
      out.text += chunk;
    }, undefined, { imports: host });
    instance.exports.main();
    assert.equal(out.text, "before=false\nspins=40\nafter=false\n");
    assert.equal(instance.exports.__rho_live_objects(), 0, "the run is leak-free");
  });

  it("the group's law: qualified bindings, the host's flag, the pure module's none", async () => {
    const wasm = compileOk(readFileSync(join(testsDir, "process_api.rho"), "utf8"), "process_api.rho");
    const group = rhoProcessGroupFor(wasm);
    assert.equal(group.rho_process["process.cancelPoll"](), 0, "the plain default answers never-cancelled");
    const flagged = rhoProcessGroupFor(wasm, { cancelled: () => true });
    assert.equal(flagged.rho_process["process.cancelPoll"](), 1, "the host's flag answers 1");
    // A module that reads no process surface builds no group at all: the
    // empty-import default keeps.
    const pure = compileOk("fn main() -> i32 { 0 }", "pure-probe.rho");
    assert.equal(rhoProcessGroupFor(pure), undefined);
  });

  it("exit: RhoExit with .code, the trap record empty, the next export call runs", async () => {
    const wasm = compileOk(`
import "std/process";

pub fn check() -> i32 {
  41
}

fn main() -> i32 {
  println("before");
  process.exit(7);
  0
}
`);
    const out = { text: "" };
    const instance = await instantiateRho(wasm.slice(), (chunk) => {
      out.text += chunk;
    }, undefined, { imports: rhoProcessGroupFor(wasm) });
    let code = undefined;
    try {
      instance.exports.main();
      assert.fail("main must not return through exit()");
    } catch (err) {
      assert.ok(err instanceof RhoExit, `the throw is RhoExit, got ${err?.name}`);
      code = err.code;
    }
    assert.equal(code, 7, "the status crosses as .code");
    assert.equal(out.text, "before\n", "the output before the exit landed");
    assert.equal(trapRecordKind(instance), TRAP_KIND_NONE, "no trap record was written");
    // The instance stays usable: the next export call runs, and the leak
    // counter answers (the exited run's stranded locals are the abort
    // mode's law, not this pin's — check() allocates nothing).
    assert.equal(instance.exports.check(), 41);
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });

  it("a host-cancelled loop stops at its next poll with zero live objects", async () => {
    const wasm = compileOk(`
import "std/process";

pub fn spin() -> i32 {
  let mut spins = 0;
  while !process.cancelled() && spins < 100000 {
    spins += 1;
  }
  spins
}

fn main() -> i32 {
  spin()
}
`);
    let cancelled = false;
    const instance = await instantiateRho(wasm.slice(), () => {}, undefined, {
      imports: rhoProcessGroupFor(wasm, { cancelled: () => cancelled }),
    });
    assert.equal(instance.exports.spin(), 100000, "unflagged, the loop runs to its bound");
    cancelled = true;
    assert.equal(instance.exports.spin(), 0, "flagged, the loop stops at its first poll");
    assert.equal(instance.exports.__rho_live_objects(), 0, "zero live objects after the stop");
  });

  it("onInterrupt: refused by name at the call, the instance stays usable", async () => {
    const wasm = compileOk(`
import "std/process";

pub fn check() -> i32 {
  42
}

fn handler() -> () {
  println("cleanup")
}

fn main() -> i32 {
  process.onInterrupt(handler);
  0
}
`);
    const instance = await instantiateRho(wasm.slice(), () => {}, undefined, {
      imports: rhoProcessGroupFor(wasm),
    });
    assert.throws(() => instance.exports.main(), RhoRefused);
    try {
      instance.exports.main();
    } catch (err) {
      assert.equal(err.name, "RhoRefused");
      assert.ok(err.message.includes("onInterrupt"), "the refusal names the function");
      assert.ok(err.message.includes("cancelled()"), "the refusal names the alternative");
    }
    assert.equal(trapRecordKind(instance), TRAP_KIND_NONE, "no trap record was written");
    // The instance stays usable after the refusal: the next export call
    // runs and answers identically. (The abandoned call's objects strand —
    // the handler value among them — the same law a trap's in-flight
    // locals keep: a host-side refusal is not a cleanup path, so the count
    // is nonzero and a further clean call leaves it unchanged.)
    const stranded = instance.exports.__rho_live_objects();
    assert.ok(stranded >= 1, "the abandoned call's objects strand");
    assert.equal(instance.exports.check(), 42);
    assert.equal(instance.exports.__rho_live_objects(), stranded, "a clean call strands nothing new");
  });

  it("the generated glue: RhoExit catchable, the flag settable, the refusal named", async () => {
    const wasm = compileOk(`
import "std/process";

pub fn check() -> i32 {
  41
}

pub fn quit() -> i32 {
  process.exit(9);
  0
}

pub fn spin() -> i32 {
  let mut spins = 0;
  while !process.cancelled() && spins < 100000 {
    spins += 1;
  }
  spins
}

pub fn interruptMe() -> i32 {
  process.onInterrupt(fn() -> () { println("cleanup") });
  0
}

fn main() -> i32 {
  0
}
`);
    const imports = WebAssembly.Module.imports(await WebAssembly.compile(wasm.slice())).map((imp) => ({
      module: imp.module,
      name: imp.name,
      kind: imp.kind,
    }));
    const generated = generateGlue(wasm, imports, { moduleName: "process-demo" });
    assert.ok(generated !== undefined, "the glue generates");
    // The glue is the browser build's exact bytes; Node loads it from a
    // file beside the workspace — the bare "@play-rho/runtime" import
    // resolves the way any consumer project's does (a data: URL has no
    // node_modules to walk, the way a page's bundler answers it there).
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-process-glue-"));
    const gluePath = join(dir, "glue.js");
    writeFileSync(gluePath, generated.js);
    let glue;
    try {
      glue = await import(pathToFileURL(gluePath).href);
      const mod = await glue.loadProcessDemo(wasm.slice());
    // Exit: the caller catches RhoExit with .code; the instance keeps.
    assert.throws(() => mod.quit(), (err) => err.name === "RhoExit" && err.code === 9);
    assert.equal(mod.check(), 41, "the next export call runs after the exit");
    assert.equal(mod.liveObjects(), 0);
    // The host-cancelled loop: set the flag, the spin stops at its first
    // poll with zero live objects; clear it and the loop runs to its bound.
    mod.setCancelled();
    assert.equal(mod.spin(), 0);
    assert.equal(mod.liveObjects(), 0, "zero live objects after the stop");
    mod.setCancelled(false);
    assert.equal(mod.spin(), 100000);
    // The interrupt registration: refused by name (the browser build's law).
    assert.throws(() => mod.interruptMe(), (err) => err.name === "RhoRefused" && err.message.includes("onInterrupt"));
    assert.equal(mod.check(), 41, "still usable after the refusal");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rho run (in-process): the process exits with the code; a leaked frame does not turn it red", () => {
    const cli = join(root, "packages", "cli", "dist", "cli.js");
    // The OS tmpdir, not the repo root: the toml leg's manifest walk sweeps
    // the tree, and a scratch dir created and removed here raced that walk
    // (an ENOENT mid-descent reded an unrelated law).
    const dir = mkdtempSync(join(tmpdir(), "rho-process-run-"));
    declareStdDependency(dir);
    const src = `import "std/process";

fn main() -> i32 {
  let held = "a string the exit abandons";
  println("held \${held.len()} bytes");
  process.exit(7);
  0
}
`;
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "exit7.rho");
    writeFileSync(file, src);
    try {
      const run = spawnSync(process.execPath, [cli, "run", file], { encoding: "utf8", timeout: 60000 });
      assert.equal(run.status, 7, `the status is the relayed code, got ${run.status}: ${run.stderr}`);
      assert.equal(run.stdout, "held 26 bytes\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rho run: the interrupt registration refuses by name on the failure line", () => {
    const cli = join(root, "packages", "cli", "dist", "cli.js");
    // The OS tmpdir, not the repo root: the toml leg's manifest walk sweeps
    // the tree, and a scratch dir created and removed here raced that walk
    // (an ENOENT mid-descent reded an unrelated law).
    const dir = mkdtempSync(join(tmpdir(), "rho-process-run-"));
    declareStdDependency(dir);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "interrupt.rho");
    writeFileSync(
      file,
      `import "std/process";

fn handler() -> () {
  println("cleanup")
}

fn main() -> i32 {
  process.onInterrupt(handler);
  0
}
`,
    );
    try {
      const run = spawnSync(process.execPath, [cli, "run", file], { encoding: "utf8", timeout: 60000 });
      assert.equal(run.status, 1);
      assert.ok(run.stderr.includes("onInterrupt"), `the failure names the function, got: ${run.stderr}`);
      assert.ok(run.stderr.includes("cancelled()"), "the failure names the alternative");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const wasmtimeOnPath = spawnSync("wasmtime", ["--version"], { encoding: "utf8" }).status === 0;

  it(
    "rho run --wasmtime: the engine's own process exits with the code",
    // The skip option, not an in-body t.skip(): a skip mark does not stop
    // the body, so the spawn below ran on wasmtime-less machines (the first
    // CI legs had no wasmtime) and its ENOENT failure red what should have
    // been a named skip.
    { skip: wasmtimeOnPath ? false : "no wasmtime on PATH" },
    () => {
      const cli = join(root, "packages", "cli", "dist", "cli.js");
      // The OS tmpdir, not the repo root: the toml leg's manifest walk sweeps
      // the tree, and a scratch dir created and removed here raced that walk
      // (an ENOENT mid-descent reded an unrelated law).
      const dir = mkdtempSync(join(tmpdir(), "rho-process-run-"));
      declareStdDependency(dir);
      mkdirSync(dir, { recursive: true });
      const file = join(dir, "exit7.rho");
      writeFileSync(
        file,
        `import "std/process";

fn main() -> i32 {
  println("before");
  process.exit(7);
  0
}
`,
      );
      try {
        const run = spawnSync(process.execPath, [cli, "run", "--wasmtime", file], {
          encoding: "utf8",
          timeout: 120000,
        });
        assert.equal(run.status, 7, `the engine exits with the relayed code, got ${run.status}: ${run.stderr}`);
        assert.equal(run.stdout, "before\n");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it(
    "rho run --wasmtime: the cancellation poll answers through the bridge; the registration refuses by name before the spawn",
    // The same skip-option law as the exit-relay leg above.
    { skip: wasmtimeOnPath ? false : "no wasmtime on PATH" },
    () => {
      const cli = join(root, "packages", "cli", "dist", "cli.js");
      // The OS tmpdir, not the repo root: the toml leg's manifest walk sweeps
      // the tree, and a scratch dir created and removed here raced that walk
      // (an ENOENT mid-descent reded an unrelated law).
      const dir = mkdtempSync(join(tmpdir(), "rho-process-run-"));
      declareStdDependency(dir);
      mkdirSync(dir, { recursive: true });
      const poll = join(dir, "poll.rho");
      writeFileSync(
        poll,
        `import "std/process";

fn main() -> i32 {
  let mut spins = 0;
  while !process.cancelled() && spins < 40 {
    spins += 1;
  }
  println("before=\${process.cancelled()}");
  println("spins=\${spins}");
  0
}
`,
      );
      const interrupt = join(dir, "interrupt.rho");
      writeFileSync(
        interrupt,
        `import "std/process";

fn handler() -> () {
  println("cleanup")
}

fn main() -> i32 {
  process.onInterrupt(handler);
  0
}
`,
      );
      try {
        const polled = spawnSync(process.execPath, [cli, "run", "--wasmtime", poll], {
          encoding: "utf8",
          timeout: 120000,
        });
        assert.equal(polled.status, 0, `the bridge serves the poll, got ${polled.status}: ${polled.stderr}`);
        assert.equal(polled.stdout, "before=false\nspins=40\n");
        const refused = spawnSync(process.execPath, [cli, "run", "--wasmtime", interrupt], {
          encoding: "utf8",
          timeout: 120000,
        });
        assert.equal(refused.status, 1);
        assert.ok(
          refused.stderr.includes("onInterrupt"),
          `the refusal names the function, got: ${refused.stderr}`,
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
