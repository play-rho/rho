// The threads tier's data-parallel suite (todo item 20, phase 2): std/parallel's
// API driver at its documented boundary, the two deterministic pool proofs run
// through the REAL pipeline — rho source, std/parallel over std/atomic, the
// compiler's atomic inlines, the imported shared memory, and the CLI's worker
// pool on Node's worker_threads — and the unit's gate/shape pins.
//
// Determinism comes from the shape, not the scheduler: the split is a pure
// function of (count, workers) and the fold reads the partial cells in
// worker-id order, so the map proof's answer equals the serial loop's and the
// fold proof's answer names the order — both hold under repeated runs (three
// rounds each, so a flaky verdict says so). The proofs' workers() constant
// must equal the --workers flag the run passes: main's arrival barrier sizes
// itself from it, so the tests keep the two in step.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { diskResolver, stdScopes } from "./import-resolver.mjs";

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const stdDir = join(rootDir, "std");
const cliPath = join(rootDir, "packages", "cli", "dist", "cli.js");
const proofsDir = join(rootDir, "tests", "threads");

function runCli(args, opts = {}) {
  return spawnSync(process.execPath, [cliPath, ...args], { encoding: "utf8", ...opts });
}

/** Compile one source with the repo's shared resolver and builtin std scopes. */
function compile(source, entryPath, build) {
  return compileProject(source, {
    path: entryPath,
    resolve: diskResolver(),
    scopes: stdScopes(dirname(entryPath)),
    ...(build !== undefined ? { build } : {}),
  });
}

// ---------------------------------------------------------- the gate --

describe("std/parallel: the cfg gate and the shape", () => {
  it("a threads-off build imports std/parallel cleanly and changes no shape", () => {
    // The dropped unit adds no module bytes beyond the composite-position
    // offset every import line already carries — the same law the
    // std/atomic leg pins, and the reason the unit stays pure in the
    // capability matrix.
    const plain = compile(`fn main() -> i32 { 0 }`, join(rootDir, "prog.rho"));
    const withImport = compile(`import "std/parallel";\nfn main() -> i32 { 0 }`, join(rootDir, "prog.rho"));
    assert.equal(plain.result.ok, true);
    assert.equal(withImport.result.ok, true, "a threads-off build imports std/parallel cleanly (the unit compiles to nothing)");
    assert.equal(withImport.result.wasm.length, plain.result.wasm.length, "the dropped unit costs zero bytes of module");
  });

  it("a threads-off use of std/parallel refuses naming the #[cfg(threads)] variant", () => {
    const result = compile(
      `import "std/parallel";\nfn main() -> i32 {\n  0 + parallel.sliceLen(8, 2, 0)\n}`,
      join(rootDir, "prog.rho"),
    );
    assert.equal(result.result.ok, false);
    const text = result.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n");
    assert.match(text, /cfg\(threads\)/, "the refusal names the #[cfg(threads)] variant");
  });

  it("a threads build runs the same use", () => {
    const result = compile(
      `import "std/parallel";\nfn main() -> i32 {\n  parallel.sliceStart(10, 3, 2) + parallel.chunkLen(100, 64, 1)\n}`,
      join(rootDir, "prog.rho"),
      { features: ["threads"] },
    );
    assert.equal(result.result.ok, true, `compile failed: ${result.result.diagnostics.map((d) => d.message).join("; ")}`);
  });
});

// -------------------------------------------------- the std/parallel API --

describe("std/parallel: every function at its documented boundary", () => {
  it("answers the API driver's pinned lines, single-threaded and leak-free", async () => {
    const entry = join(stdDir, "tests", "parallel_api.rho");
    const project = compile(readFileSync(entry, "utf8"), entry, { features: ["threads"] });
    assert.equal(project.result.ok, true, `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`);
    assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
    const stdout = { text: "" };
    const instance = await instantiateRho(project.result.wasm.slice(), (chunk, fd) => {
      if (fd === 1) stdout.text += chunk;
    });
    instance.exports.main();
    assert.equal(instance.exports.__rho_live_objects(), 0, "__rho_live_objects() must be 0 after main()");
    assert.equal(stdout.text, [
      "plan=0,4 4,3 7,3",
      "sliceOk=true",
      "chunks=2 tail=36",
      "i32RoundTrip=true",
      "f32RoundTrip=true",
      "f64RoundTrip=true",
      "foldI32=314",
      "foldI64=45",
      "foldF32=true",
      "foldF64=true",
      "foldEmpty=true",
      "publish=true",
      "arrived=true",
      "signaled=true",
      "shutdown=true",
      "",
    ].join("\n"));
  });
});

// ------------------------------------------------------------- proofs --

describe("std/parallel: the deterministic data-parallel proofs", () => {
  it("two workers mapping disjoint chunk slices produce exactly the serial answer (rho run --workers 2)", () => {
    // tests/threads/map-parallel.rho: the pooled map over the chunked
    // region pipeline must equal the serial loop over the same LCG words,
    // element for element — the split is a pure function of (count,
    // workers), so the scheduler has no say in the answer. Three rounds,
    // so a flaky verdict says so.
    for (let round = 0; round < 3; round++) {
      const run = runCli(["run", "--workers", "2", join(proofsDir, "map-parallel.rho")]);
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(run.stdout.includes("map=ok"), `round ${round} stdout: ${run.stdout}`);
    }
  });

  it("the fold's order is worker-id order, pinned by a non-commutative combine (rho run --workers 2)", () => {
    // tests/threads/fold-order.rho: the workers' i64 partials fold with
    // acc = acc * 10 + partial — an order-sensitive combine. The printed
    // line carries both readings: the fold's (worker-id order) and the
    // same closure run over the swapped cells. They must differ (the
    // proof's own witness) and the fold must answer the worker-id order's
    // value — 126, not 270. Three rounds.
    for (let round = 0; round < 3; round++) {
      const run = runCli(["run", "--workers", "2", join(proofsDir, "fold-order.rho")]);
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(run.stdout.includes("fold=126 swapped=270"), `round ${round} stdout: ${run.stdout}`);
    }
  });
});
