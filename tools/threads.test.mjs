// The threads tier's suite (todo item 20, phase 1): the probe matrix the
// lane recorded, the opt-in feature's byte shapes, the cfg gate, and the
// two deterministic 2-worker proofs run through the REAL pipeline — rho
// source, std/atomic, the compiler's atomic inlines, the imported shared
// memory, and the CLI's worker pool on Node's worker_threads.
//
// The engine law this suite pins: the default build never carries a
// shared memory (plain wasmtime refuses one — docs/engine-matrix.md's
// threads row), so every threads artifact here is built under the
// explicit `[build].features = ["threads"]` declaration and the off
// build's shapes are pinned byte-for-byte. The proofs' determinism comes
// from the protocols (an rmw-add total, a cas claim partition), not from
// the scheduler; both hold under repeated runs.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  instantiateRho,
  readRhoAbi,
  readSharedMemoryImport,
  wasmFeatureProbe,
} from "../packages/compiler/dist/src/index.js";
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

// ------------------------------------------------------------- probes --

describe("threads tier: the probe matrix", () => {
  it("the feature probe validates on this engine (Node 26 / V8: shared memory + atomics native)", () => {
    // features.ts's threads probe: a shared linear memory and one
    // i32.atomic.load — the proposal's minimum shape. The lane's recorded
    // probe matrix (lab/notes/threads.md): Node 26.15.0 / V8 answers this
    // natively, including worker_threads sharing one Memory object and
    // memory.atomic.wait/notify across threads from inside wasm;
    // wasmtime 40.0.0 default refuses a shared memory AT INSTANTIATE
    // ("shared memory support is disabled for this engine") and needs
    // `-W threads=y -W shared-memory=y` — the ceiling an opt-in tier
    // documents, never a default build's shape.
    assert.equal(WebAssembly.validate(wasmFeatureProbe("threads")), true, "the threads probe must validate here");
  });

  it("a shared memory created here reads back as a SharedArrayBuffer", () => {
    // The embedding shape the whole tier stands on: one Memory object,
    // its buffer a SAB, handed to every instance; a fresh one reads zero,
    // which is what the proofs' flag protocols initialize against. The
    // worker_threads leg (two workers sharing ONE Memory object through
    // postMessage, atomic rmw-add totals exact) is pinned end-to-end by
    // the proof runs below — this assertion keeps the primitive honest
    // in isolation.
    const mem = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
    assert.ok(mem.buffer instanceof SharedArrayBuffer, "memory.buffer must be a SharedArrayBuffer");
    assert.equal(new DataView(mem.buffer).getInt32(64, true), 0, "fresh shared memory reads zero");
  });
});

// ------------------------------------------------------- byte shapes --

describe("threads tier: the build shapes", () => {
  const program = `fn main() -> i32 { 0 }`;

  it("the default build defines its memory and imports nothing — byte shape unchanged", () => {
    const result = compile(program, join(rootDir, "prog.rho"));
    assert.equal(result.result.ok, true);
    const wasm = result.result.wasm;
    assert.equal(readSharedMemoryImport(wasm), undefined, "no shared memory import on the default build");
    // The memory section (id 5) carries one memory whose limits flags
    // byte is 0x00 (no maximum, not shared) for an auto-fitted default
    // build — and no rho_abi feature at all.
    assert.equal(memorySectionFlags(wasm), 0x00, "the default build's memory is a plain defined memory");
    assert.deepEqual(readRhoAbi(wasm).features, [], "the default build records no features");
  });

  it("the threads build imports a shared memory, exports it, and records the tier", () => {
    const result = compile(program, join(rootDir, "prog.rho"), { features: ["threads"] });
    assert.equal(result.result.ok, true);
    const wasm = result.result.wasm;
    const limits = readSharedMemoryImport(wasm);
    assert.ok(limits !== undefined, "the threads build imports its memory");
    assert.equal(limits.maximum >= limits.initial && limits.initial >= 1, true, "the shared memory declares initial and a maximum (the proposal's rule)");
    assert.deepEqual(readRhoAbi(wasm).features, ["threads"], "the declared tier is recorded for the host probe");
    assert.equal(memorySectionFlags(wasm), -1, "no memory section — the memory is an import");
    // The "memory" export still exists (it exports the imported memory),
    // so every consumer that reads exports.memory keeps working.
    assert.ok(moduleExportNames(wasm).includes("memory"), "the shared memory is exported");
  });

  it("importing std/atomic under the default build compiles to nothing and changes no shape", () => {
    // The dropped unit adds no section, no import, no feature record and
    // no memory change — the module keeps the baseline shape (and size;
    // the only bytes that differ are main's staged source offset, the
    // composite-position law every import line already carries).
    const plain = compile(`fn main() -> i32 { 0 }`, join(rootDir, "prog.rho"));
    const withImport = compile(`import "std/atomic";\nfn main() -> i32 { 0 }`, join(rootDir, "prog.rho"));
    assert.equal(plain.result.ok, true);
    assert.equal(withImport.result.ok, true, "a threads-off build imports std/atomic cleanly (the unit compiles to nothing)");
    assert.equal(withImport.result.wasm.length, plain.result.wasm.length, "the dropped unit costs zero bytes of module");
    assert.equal(readSharedMemoryImport(withImport.result.wasm), undefined, "no shared memory import");
    assert.deepEqual(readRhoAbi(withImport.result.wasm).features, [], "no features recorded");
    assert.equal(memorySectionFlags(withImport.result.wasm), 0x00, "the memory stays a plain defined memory");
  });
});

// Decode helpers over the module bytes (bounded section walks — the same
// discipline the host's readers keep).

/** The memory section's first limits flags byte; -1 when there is no memory section. */
function memorySectionFlags(wasm) {
  let p = 8;
  const u32 = () => {
    let r = 0, s = 0;
    for (;;) {
      const b = wasm[p++];
      r += (b & 0x7f) * 2 ** s;
      s += 7;
      if ((b & 0x80) === 0) return r;
    }
  };
  while (p < wasm.length) {
    const id = wasm[p++];
    const size = u32();
    const bodyEnd = p + size;
    if (id === 5) {
      const count = u32();
      if (count === 0) return -1;
      return wasm[p];
    }
    p = bodyEnd;
  }
  return -1;
}

function moduleExportNames(wasm) {
  let p = 8;
  const u32 = () => {
    let r = 0, s = 0;
    for (;;) {
      const b = wasm[p++];
      r += (b & 0x7f) * 2 ** s;
      s += 7;
      if ((b & 0x80) === 0) return r;
    }
  };
  const name = (len) => {
    let t = "";
    for (let i = 0; i < len; i++) t += String.fromCharCode(wasm[p++]);
    return t;
  };
  const names = [];
  while (p < wasm.length) {
    const id = wasm[p++];
    const size = u32();
    const bodyEnd = p + size;
    if (id === 7) {
      const count = u32();
      for (let i = 0; i < count; i++) {
        const len = u32();
        names.push(name(len));
        p += 1; // the kind byte
        u32(); // the index
      }
    }
    p = bodyEnd;
  }
  return names;
}

// ---------------------------------------------------------- the gate --

describe("threads tier: the cfg gate and the contract", () => {
  it("a threads-off build refuses a std/atomic use with the pointed cfg diagnostic", () => {
    const result = compile(
      `import "std/atomic";\nfn main() -> i32 {\n  0 + atomic.loadI32(0)\n}`,
      join(rootDir, "prog.rho"),
    );
    assert.equal(result.result.ok, false);
    const text = result.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n");
    assert.match(text, /cfg\(threads\)/, "the refusal names the #[cfg(threads)] variant");
  });

  it("a threads build runs the same use", () => {
    const result = compile(
      `import "std/atomic";\nfn main() -> i32 {\n  let h = atomic.atI32(0);\n  h.store(7);\n  h.add(3);\n  let hit = if h.cas(10, 1) == 10 { 0 } else { 1 };\n  h.load() - 10 + hit\n}`,
      join(rootDir, "prog.rho"),
      { features: ["threads"] },
    );
    assert.equal(result.result.ok, true, `compile failed: ${result.result.diagnostics.map((d) => d.message).join("; ")}`);
  });

  it("a stated #![requires(threads)] contract refuses on a threads-off build with E0213", () => {
    const result = compile(
      `#![requires(threads)]\nfn main() -> i32 { 0 }`,
      join(rootDir, "prog.rho"),
    );
    assert.equal(result.result.ok, false);
    const text = result.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n");
    assert.match(text, /E0213/, "the unmet contract is E0213");
    assert.match(text, /requires\(threads\)/, "naming the contract");
  });
});

// -------------------------------------------------- the std/atomic API --

describe("std/atomic: every primitive and handle at its documented boundary", () => {
  it("answers the API driver's pinned lines, single-threaded and leak-free", async () => {
    const entry = join(stdDir, "tests", "atomic_api.rho");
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
      "baseAligned=true",
      "old=0,5 rmw=12,10,8,11,10 cas=12,12",
      "counter=100 flag=0",
      "wide=1234567890124 oldW=1234567890123 subW=1234567890124 orW=1234567890122 xchgW=1234567890122 raw=1234567890124",
      "poll=1 woke=0 pollW=1",
      "narrow=255,171 65535,52719 127,4660",
      "raw=true load=100",
      "",
    ].join("\n"));
  });
});

// ------------------------------------------------------------- proofs --

describe("threads tier: the deterministic 2-worker proofs", () => {
  it("two workers' atomic adds total exactly 2N (rho run --workers 2)", () => {
    // tests/threads/workers-add.rho: each worker i32.atomic.rmw.add's 1
    // into one shared cell 1000 times, then publishes its done flag; main
    // spins on the flags and asserts the total. 2000 regardless of the
    // interleaving — run three times, so a flaky verdict says so.
    for (let round = 0; round < 3; round++) {
      const run = runCli(["run", "--workers", "2", join(proofsDir, "workers-add.rho")]);
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(run.stdout.includes("counter=2000"), `round ${round} stdout: ${run.stdout}`);
    }
  });

  it("workers claim ranges through atomic cas and the partition sums exactly (rho run --workers 2)", () => {
    // tests/threads/workers-claim.rho: two workers cas-claim ranges of
    // 0..999 off one shared cursor, accumulate their own sums in i64
    // cells, and main totals them. The claim loop is exactly-once by
    // construction, so the total is 499500 — the closed range's sum —
    // whatever the claim order was.
    for (let round = 0; round < 3; round++) {
      const run = runCli(["run", "--workers", "2", join(proofsDir, "workers-claim.rho")]);
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(run.stdout.includes("total=499500"), `round ${round} stdout: ${run.stdout}`);
    }
  });

  it("--workers refuses a module built without the threads feature, naming the tier", () => {
    // A default-built program (no manifest above tests/language) carries
    // no shared memory: the pool refusal names the tier.
    const run = runCli(["run", "--workers", "2", join(rootDir, "tests", "language", "int-widths.test.rho")]);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /threads feature/, "the refusal names the missing tier");
  });

  it("--workers 0 refuses the flag with the constraint named", () => {
    const run = runCli(["run", "--workers", "0", join(proofsDir, "workers-add.rho")]);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /--workers expects an integer in 1..64/);
  });

  it("two workers hold the seq_cst publish-then-flag law across 500 rounds (rho run --workers 2)", () => {
    // tests/threads/orderings.rho: worker 0 stores two payload words and
    // then the round's flag; worker 1 spins on the flag and then reads the
    // payload. Sequential consistency is exactly the claim that the reader
    // observing the flag observes the payload too — the message-passing
    // litmus the whole tier's protocols stand on, proved over 500 rounds
    // with alternating patterns (a stale or reordered word counts as bad).
    // Deterministic across rounds; run three, so a flaky verdict says so.
    for (let round = 0; round < 3; round++) {
      const run = runCli(["run", "--workers", "2", join(proofsDir, "orderings.rho")]);
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(run.stdout.includes("mp=ok rounds=500 bad=0"), `round ${round} stdout: ${run.stdout}`);
    }
  });
});
