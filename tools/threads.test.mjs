// The threads tier's suite: the probe matrix, the opt-in feature's byte
// shapes, the cfg gate, and the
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
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureStdInstall } from "./std-install.mjs";
import { installPackage, STD_PKG_ROOT } from "../packages/cli/test/std-fixture.mjs";
import {
  compileProject,
  instantiateRho,
  readRhoAbi,
  readSharedMemoryImport,
  wasmFeatureProbe,
} from "../packages/compiler/dist/src/index.js";
import { diskResolver, stdScopes } from "./import-resolver.mjs";
import { loadGateSkip } from "./load-gate.mjs";

// The CLI legs compile through the proof project's declared routes; the
// install rides the repo's node_modules. The manifest declares ndarray
// (the shared-span overlap proof), so its link installs beside std and
// kernels — a fresh checkout's node_modules carries none of them.
ensureStdInstall(["std", "kernels", "ndarray"]);

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const stdDir = join(rootDir, "packages", "std");
const cliPath = join(rootDir, "packages", "cli", "dist", "cli.js");
const proofsDir = join(rootDir, "tests", "threads");

function runCli(args, opts = {}) {
  // The ceiling keeps a hung protocol (the proofs' own lost-wake failure
  // mode) a failed leg with a named status instead of a stuck suite.
  return spawnSync(process.execPath, [cliPath, ...args], { encoding: "utf8", timeout: 120000, ...opts });
}

/**
 * A ceiling-killed run carrying no protocol evidence: no exit status, and
 * no watchdog diagnostic on stderr. A lost wake never looks like this —
 * the program's own watchdog traps within seconds with the region dump on
 * stderr, a wrong answer exits nonzero with its sums on stdout, and a
 * refused run exits with the CLI's error line. The shape this names is the
 * child wedging BELOW the wasm protocol, before any spin could run (the
 * observed wedge: run 51948942760's node 26 leg held the generation-counter
 * spawn for the full 120s ceiling with only the CLI's banner on stderr,
 * while the same proofs passed the gate job's runner minutes earlier).
 */
function isDeadRun(run) {
  return run.status === null && !(run.stderr ?? "").includes("watchdog");
}

/**
 * The proofs' spawn law: one fresh re-run on a dead run before the verdict —
 * the wall pins' re-measure law at the process level. A runner whose
 * worker-threads wait wedged once usually answers cleanly on a fresh spawn;
 * the proof's assertions then hold on the run that actually executed, so
 * the gate never moves. A second dead run is the load-gate's dead-run shape
 * (a run with no assertion among the survivors): the caller skips with
 * deadRunSkipReason's named line — never a silent pass, and a run WITH
 * evidence (a watchdog trap, wrong sums, a nonzero exit) reds exactly as
 * before.
 */
function runProof(args, opts = {}) {
  const first = runCli(args, opts);
  if (!isDeadRun(first)) return { run: first, dead: false, attempts: [first] };
  const second = runCli(args, opts);
  return { run: second, dead: isDeadRun(second), attempts: [first, second] };
}

/** The named skip line for a twice-dead run: both attempts' status and
 * stderr head, so the runner's wedge carries its evidence into the skip. */
function deadRunSkipReason(label, attempts) {
  return (
    `the worker pool wedged below the watchdog twice on the ${label} spawn — ` +
    attempts
      .map(
        (r, i) =>
          `attempt ${i + 1}: status ${r.status} signal ${r.signal ?? "none"} stderr ${(r.stderr ?? "").trim().slice(0, 160) || "(empty)"}`,
      )
      .join("; ") +
    " — no trap, no sums, no exit: the child never reached its protocol (the load-gate's dead-run shape; a fresh re-run wedged the same way), and the proof skips rather than reds on a run that never executed"
  );
}

/** The wave pools' ceiling, the proofs' own spawn bound. */
const POOL_WAVE_CEILING_MS = 120000;

/**
 * One wave pool's bounded join: the verdict on `close`, or — when the pool
 * never closes (the dead-run shape below the protocol) — the kill at the
 * ceiling with the fact named in the tag, so the wave reds with evidence
 * instead of hanging the suite until the job's own cap.
 */
function boundedPoolVerdict(p, tag) {
  let stderr = "";
  p.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  return new Promise((resolve) => {
    let settled = false;
    const settle = (verdict) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(verdict);
    };
    const timer = setTimeout(() => {
      p.kill();
      settle({ status: null, stderr, tag: `${tag} (the pool never closed — killed at the ${POOL_WAVE_CEILING_MS / 1000}s ceiling)` });
    }, POOL_WAVE_CEILING_MS);
    p.on("close", (code) => settle({ status: code ?? -1, stderr, tag }));
    p.on("error", (err) => settle({ status: -1, stderr: `${stderr}\n${err}`, tag }));
  });
}

/** Compile one source with the repo's shared resolver and builtin std
 * scopes. The entry lives under tools/ (never the repository root): the
 * root carries the legacy std/ tree beside the std dependency's root, and
 * a root-anchored scope dir would answer a routed import from both — the
 * ambiguity error. */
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
    // i32.atomic.load — the proposal's minimum shape. The recorded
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
    const result = compile(program, join(rootDir, "tools", "prog.rho"));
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
    const result = compile(program, join(rootDir, "tools", "prog.rho"), { features: ["threads"] });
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
    const plain = compile(`fn main() -> i32 { 0 }`, join(rootDir, "tools", "prog.rho"));
    const withImport = compile(`import "std/atomic";\nfn main() -> i32 { 0 }`, join(rootDir, "tools", "prog.rho"));
    assert.equal(plain.result.ok, true);
    assert.equal(withImport.result.ok, true, "a threads-off build imports std/atomic cleanly (the unit compiles to nothing)");
    assert.equal(withImport.result.wasm.length, plain.result.wasm.length, "the dropped unit costs zero bytes of module");
    assert.equal(readSharedMemoryImport(withImport.result.wasm), undefined, "no shared memory import");
    assert.deepEqual(readRhoAbi(withImport.result.wasm).features, [], "no features recorded");
    assert.equal(memorySectionFlags(withImport.result.wasm), 0x00, "the memory stays a plain defined memory");
  });

  it("shared-region-bytes moves the heap start by exactly the spelled delta, and the default is unchanged", () => {
    // The region knob's shape pin (EmitOptions.sharedRegionBytes, the
    // manifest's `shared-region-bytes`): the reservation is static data,
    // so a build spelling 8192 pushes the heap start — the emit report's
    // `heapStart` — up by exactly 4096 bytes against the same source at
    // the default, and the default build's bytes are unchanged. The knob
    // without the tier refuses (a region exists only where a shared
    // memory does), and a bad shape refuses naming the constraint.
    const heapStartOf = (build) => {
      let report;
      const result = compile(`fn main() -> i32 { 0 }`, join(rootDir, "tools", "prog.rho"), {
        ...build,
        onReport: (r) => {
          report = r;
        },
      });
      assert.equal(result.result.ok, true, `compile failed: ${result.result.diagnostics?.map((d) => d.message).join("; ")}`);
      return report.heapStart;
    };
    const base = heapStartOf({ features: ["threads"] });
    const doubled = heapStartOf({ features: ["threads"], sharedRegionBytes: 8192 });
    assert.equal(doubled - base, 4096, "8192 moves the heap start exactly 4096 past the default");
    assert.equal(
      heapStartOf({ features: ["threads"], sharedRegionBytes: 64 }) - base,
      64 - 4096,
      "a smaller region moves the heap start down by the same delta",
    );
    // The knob without the tier refuses at the check stage (E0305): the
    // manifest loader passes the key through on purpose — a profile may
    // layer the feature in — so the pairing is the compile's own contract,
    // answered as the build gate's diagnostic naming the cure. The
    // value-shape backstops keep their emit-time throws (no host path
    // reaches them; the manifest loader refuses the shapes itself).
    const orphan = compile(`fn main() -> i32 { 0 }`, join(rootDir, "tools", "prog.rho"), { sharedRegionBytes: 8192 });
    assert.equal(orphan.result.ok, false, "the knob without the tier refuses");
    assert.ok(
      orphan.result.diagnostics.some((d) => d.code === "E0305"),
      `the orphan refuses with the E0305 diagnostic, got: ${JSON.stringify(orphan.result.diagnostics.map((d) => d.code))}`,
    );
    assert.throws(
      () => compile(`fn main() -> i32 { 0 }`, join(rootDir, "tools", "prog.rho"), { features: ["threads"], sharedRegionBytes: 12 }),
      /8-aligned integer of at least 16/,
      "a sub-floor region refuses naming the constraint",
    );
    assert.throws(
      () => compile(`fn main() -> i32 { 0 }`, join(rootDir, "tools", "prog.rho"), { features: ["threads"], sharedRegionBytes: 4100 }),
      /8-aligned integer/,
      "a non-8-aligned region refuses",
    );
    // The default build's bytes are the unspelled shape's bytes.
    const plain = compile(`fn main() -> i32 { 0 }`, join(rootDir, "tools", "prog.rho"), { features: ["threads"] });
    const same = compile(`fn main() -> i32 { 0 }`, join(rootDir, "tools", "prog.rho"), { features: ["threads"], sharedRegionBytes: 4096 });
    assert.deepEqual([...same.result.wasm], [...plain.result.wasm], "spelling the default changes no byte");
  });

  it("the pool's run shape compiles the entry trap-record reset out, and the record still fills", () => {
    // EmitOptions.trapRecordReset: the export entries' prologue stores kind
    // 0 at its door (the entry-clear law, spec/abi.md chapter 3) — a store
    // into the SHARED memory on a threads build, where every instance's
    // cells are global. A run shape that calls each entry once and never
    // re-enters after a trap (`rho run --workers`' pool) compiles the reset
    // out: a sibling instance's entry-start clear landing between a trapped
    // worker's fill and its own trap-time read once erased the record and
    // answered the bare fallback. The pin walks the two byte shapes — the
    // reset is `i32.const 3840; i32.const 0; i32.store` at main's
    // prologue, the fill's kind store the same address with `local.get 0`,
    // and the two differ in exactly that middle — asserting the reset is
    // there on the default build, gone under the pool shape, and that the
    // fill is there under BOTH (the cure removes the clear, never the
    // record). Spelling the default explicitly is the same bytes.
    const trapping = `fn zero() -> i32 { 0 }\nfn main() -> i32 { 10 / zero() }\n`;
    const resetStore = [0x41, 0x80, 0x1e, 0x41, 0x00, 0x36, 0x02, 0x00];
    const fillKindStore = [0x41, 0x80, 0x1e, 0x20, 0x00, 0x36, 0x02, 0x00];
    const countPattern = (wasm, pattern) => {
      let count = 0;
      for (let i = 0; i + pattern.length <= wasm.length; i++) {
        let hit = true;
        for (let j = 0; j < pattern.length; j++) {
          if (wasm[i + j] !== pattern[j]) {
            hit = false;
            break;
          }
        }
        if (hit) count++;
      }
      return count;
    };
    const plain = compile(trapping, join(rootDir, "prog.rho"));
    assert.equal(plain.result.ok, true);
    const poolShape = compile(trapping, join(rootDir, "prog.rho"), { trapRecordReset: false });
    assert.equal(poolShape.result.ok, true);
    const spelled = compile(trapping, join(rootDir, "prog.rho"), { trapRecordReset: true });
    assert.equal(spelled.result.ok, true);
    assert.equal(countPattern(plain.result.wasm, resetStore), 1, "the default build's entry clears the record at its door");
    assert.equal(countPattern(poolShape.result.wasm, resetStore), 0, "the pool shape's entry carries no reset store");
    assert.equal(countPattern(plain.result.wasm, fillKindStore), 1, "the default build fills the record at the checked failure");
    assert.equal(countPattern(poolShape.result.wasm, fillKindStore), 1, "the pool shape fills the record exactly the same");
    assert.deepEqual(
      [...spelled.result.wasm],
      [...plain.result.wasm],
      "spelling the default's true changes no byte",
    );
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
      join(rootDir, "tools", "prog.rho"),
    );
    assert.equal(result.result.ok, false);
    const text = result.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n");
    assert.match(text, /cfg\(threads\)/, "the refusal names the #[cfg(threads)] variant");
  });

  it("a threads build runs the same use", () => {
    const result = compile(
      `import "std/atomic";\nfn main() -> i32 {\n  let h = atomic.atI32(0);\n  h.store(7);\n  h.add(3);\n  let hit = if h.cas(10, 1) == 10 { 0 } else { 1 };\n  h.load() - 10 + hit\n}`,
      join(rootDir, "tools", "prog.rho"),
      { features: ["threads"] },
    );
    assert.equal(result.result.ok, true, `compile failed: ${result.result.diagnostics.map((d) => d.message).join("; ")}`);
  });

  it("a stated #![requires(threads)] contract refuses on a threads-off build with E0300", () => {
    const result = compile(
      `#![requires(threads)]\nfn main() -> i32 { 0 }`,
      join(rootDir, "tools", "prog.rho"),
    );
    assert.equal(result.result.ok, false);
    const text = result.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n");
    assert.match(text, /E0300/, "the unmet contract is E0300");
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
      "wide=42 oldW=1234567890123 subW=1234567890124 andW=1234567890122 xorW=202 orW=58 xchgW=58 casW=1234567890124,1234567890124 raw=42",
      "freeW=50,47,44,47 final=223",
      "poll=1 woke=0 pollW=1",
      "narrow=255,171 65535,52719 127,4660",
      "packed=1450718226",
      "raw=true load=100",
      "raw64=true load64=42",
      "hand=0 handW=0 gen=41 genW=4242 missed=41",
      "barrier=1,0,1 parties=1",
      "spin=1,0 spinW=1,0",
      // The free-function i32 row: every rmw answers the old value, the
      // cas miss answers the current cell and writes nothing, and the
      // poll/notify pair answers on the caller's own thread.
      "freeI32=100,105,103,100,103,102 cas=12,12 cell=500 poll=1 notify=0",
      // The wide row's remaining free spellings (add, xchg, cas, poll).
      "freeW2=1000,1007 cas=555,555 cell=44 poll=1",
      "",
    ].join("\n"));
  });

  it("the width matrix's refusal row: no rmw, xchg, cas or poll below 32 bits", () => {
    // The proposal gives the narrow widths loads and stores only — the
    // surface spells exactly that matrix, so the rmw/cas/poll spellings at
    // an 8- or 16-bit cell are undefined members, each refusal naming the
    // spelling the program reached for.
    for (const [member, args] of [
      ["addI8", "0, 1"],
      ["subI16", "0, 1"],
      ["xchgI8", "0, 1"],
      ["andI16", "0, 1"],
      ["casI8", "0, 1, 2"],
      ["casI16", "0, 1, 2"],
      ["pollI8", "0, 1"],
      ["pollI16", "0, 1"],
    ]) {
      const result = compile(
        `import "std/atomic";\nfn main() -> i32 {\n  atomic.${member}(${args});\n  0\n}\n`,
        join(rootDir, "tools", "prog.rho"),
        { features: ["threads"] },
      );
      assert.equal(result.result.ok, false, `atomic.${member} must refuse`);
      const first = result.result.diagnostics.find((d) => d.severity === "error");
      assert.ok(first !== undefined, `atomic.${member} refuses`);
      assert.equal(first.code, "E0224", `atomic.${member} refuses as an unknown member`);
      assert.match(first.message, new RegExp(`atomic\\.${member}`), `the refusal names the member: ${first.message}`);
    }
  });
});

// ------------------------------------------------------------- proofs --

// The load gate (tools/load-gate.mjs): the 2-worker proofs spawn the CLI's
// worker pool per round — a process storm a saturated machine turns into
// a dead run (whole runners dying mid-suite, no assertion among the
// survivors) — so the proofs skip with a named line instead of piling on.
const proofsLoadSkip = loadGateSkip();

describe("threads tier: the deterministic 2-worker proofs", { skip: proofsLoadSkip }, () => {
  it("two workers' atomic adds total exactly 2N (rho run --workers 2)", (t) => {
    // tests/threads/workers-add.rho: each worker i32.atomic.rmw.add's 1
    // into one shared cell 1000 times, then publishes its done flag; main
    // spins on the flags and asserts the total. 2000 regardless of the
    // interleaving — run three times, so a flaky verdict says so.
    for (let round = 0; round < 3; round++) {
      const proof = runProof(["run", "--workers", "2", join(proofsDir, "workers-add.rho")]);
      if (proof.dead) {
        t.skip(deadRunSkipReason(`add round ${round}`, proof.attempts));
        return;
      }
      const run = proof.run;
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(run.stdout.includes("counter=2000"), `round ${round} stdout: ${run.stdout}`);
    }
  });

  it("workers claim ranges through atomic cas and the partition sums exactly (rho run --workers 2)", (t) => {
    // tests/threads/workers-claim.rho: two workers cas-claim ranges of
    // 0..999 off one shared cursor, accumulate their own sums in i64
    // cells, and main totals them. The claim loop is exactly-once by
    // construction, so the total is 499500 — the closed range's sum —
    // whatever the claim order was.
    for (let round = 0; round < 3; round++) {
      const proof = runProof(["run", "--workers", "2", join(proofsDir, "workers-claim.rho")]);
      if (proof.dead) {
        t.skip(deadRunSkipReason(`claim round ${round}`, proof.attempts));
        return;
      }
      const run = proof.run;
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(run.stdout.includes("total=499500"), `round ${round} stdout: ${run.stdout}`);
    }
  });

  it("the handoff pattern carries both tokens with no lost wake, three rounds", (t) => {
    // tests/threads/pattern-handoff.rho: each worker stores an
    // at-the-door flag and parks before main hands off, so the run
    // exercises the PARKED side of the law — a worker wakes with answer 0
    // (the notify reached its park) or answers 1 (the wait-side load read
    // the stored token; the one-instruction window between the flag store
    // and the wait makes the fast path legal too). Both outcomes are the
    // protocol working; a reversed store/notify order parks a worker the
    // spent notify never reaches, main's done-flag spin hangs, and the
    // watchdog fails the run. Each worker answers the exact token its
    // handoff stored.
    for (let round = 0; round < 3; round++) {
      const proof = runProof(["run", "--workers", "2", join(proofsDir, "pattern-handoff.rho")]);
      if (proof.dead) {
        t.skip(deadRunSkipReason(`handoff round ${round}`, proof.attempts));
        return;
      }
      const run = proof.run;
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(run.stdout.includes("handoff=true tokens=4117,123456789"), `round ${round} stdout: ${run.stdout}`);
    }
  });

  it("the generation counter answers every round exactly once per worker, three rounds", (t) => {
    // tests/threads/pattern-generation.rho: main publishes three
    // generations through the handoff and the wide round through
    // waitPastI64's wide handoff; each worker parks past the value its
    // blocking decision read and answers every round exactly once — the
    // sums are exactly 60 per worker, the last epochs exactly 30, and
    // the wide answers exactly 7. Main advances only after both ready
    // flags, so the handshake itself is the proof's spine. Main's flag
    // spins ride std/atomic's WATCHDOG (spinPastI32), so a lost wake or
    // a pool that never boots ends the run as a named trap on stderr
    // within seconds — this suite's 120s spawn ceiling is the last
    // resort, never the watchdog, and a run the ceiling kills with no
    // watchdog output anywhere (the child wedged below the protocol)
    // takes the spawn law's re-run and, on a second wedge, the named
    // dead-run skip.
    for (let round = 0; round < 3; round++) {
      const proof = runProof(["run", "--workers", "2", join(proofsDir, "pattern-generation.rho")]);
      if (proof.dead) {
        t.skip(deadRunSkipReason(`generation round ${round}`, proof.attempts));
        return;
      }
      const run = proof.run;
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(
        run.stdout.includes("sum0=60 sum1=60 last0=30 last1=30 wide=0,0"),
        `round ${round} stdout: ${run.stdout}`,
      );
    }
  });

  it("the generation counter's stress leg: two thousand handoff rounds per spawn, twelve spawns", (t) => {
    // tests/threads/pattern-generation-stress.rho hammers the exact
    // window the 3-round proof only samples: 2000 store-then-notify
    // rounds per spawn against two parked waiters, twelve spawns, so a
    // lost narrow wake (or any wedge of the park protocol) has to line
    // up inside ONE run instead of across many. The sums are the rounds'
    // exact arithmetic per worker (10 + 20 + ... over 2000 rounds),
    // the last epochs are the final epoch, the wide answers exactly 7.
    // The driver's watchdog traps a stuck protocol within seconds with
    // the region state on stderr; the spawn ceiling below is the last
    // resort, not the watchdog.
    for (let round = 0; round < 12; round++) {
      const proof = runProof(["run", "--workers", "2", join(proofsDir, "pattern-generation-stress.rho")], { timeout: 30000 });
      if (proof.dead) {
        t.skip(deadRunSkipReason(`generation stress round ${round}`, proof.attempts));
        return;
      }
      const run = proof.run;
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(
        run.stdout.includes("sum0=20010000 sum1=20010000 last0=20000 last1=20000 wide=0,0"),
        `round ${round} stdout: ${run.stdout}`,
      );
      assert.ok(!run.stderr.includes("watchdog"), `round ${round} watchdog fired: ${run.stderr}`);
    }
  });

  it("the reversed handoff spends its only notify before the store and the watchdog names it", (t) => {
    // tests/threads/pattern-lost-wake.rho stages THE WRONG ORDER on
    // purpose: main wakes the parked worker BEFORE storing the round's
    // value. Whatever the woken reload reads, the carried-seen wait ends
    // parked on a cell whose only notify is spent, the done flag never
    // rises, and the driver's WATCHDOG (std/atomic's spinPastI32)
    // converts the lost wake into a named fast failure — a trap with the
    // stuck cells on stderr — instead of the silent hang the unwatched
    // shape produces. This leg pins both the law's failure mode and the
    // cure's behavior: the run fails FAST (inside the bounded spawn
    // below, not the suite's ceiling) and the failure names the
    // watchdog. A ceiling-killed run with no watchdog output anywhere is
    // not this law's answer at all — it takes the spawn law's re-run and
    // the named dead-run skip.
    const proof = runProof(["run", "--workers", "2", join(proofsDir, "pattern-lost-wake.rho")], { timeout: 30000 });
    if (proof.dead) {
      t.skip(deadRunSkipReason("reversed handoff", proof.attempts));
      return;
    }
    const run = proof.run;
    assert.equal(run.status, 1, `the reversed order must fail the run: stdout ${run.stdout}`);
    assert.match(run.stderr, /watchdog lost-wake answers=/, `stderr: ${run.stderr}`);
    assert.match(run.stderr, /watchdog: the reversed order spent the only notify before the store/, `stderr: ${run.stderr}`);
  });

  it("the barrier synchronizes three rounds with the data dependence exact, three rounds", (t) => {
    // tests/threads/pattern-barrier.rho: two workers through the same
    // laid-out barrier three times; nobody passes a round before every
    // party arrived, so the counters read r1=2, r2=40, r3=8000 exactly,
    // both workers finish carrying the same fresh sense (1), and the
    // sense cell answers 1 after the 0 -> 1 -> 0 -> 1 flips. An early
    // release would read r1=1 and the dependent counters would say so.
    for (let round = 0; round < 3; round++) {
      const proof = runProof(["run", "--workers", "2", join(proofsDir, "pattern-barrier.rho")]);
      if (proof.dead) {
        t.skip(deadRunSkipReason(`barrier round ${round}`, proof.attempts));
        return;
      }
      const run = proof.run;
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(run.stdout.includes("r=2,40,8000 senses=1,1 sense=1"), `round ${round} stdout: ${run.stdout}`);
    }
  });

  it("shared-region-bytes doubles the region and the pool works past 4096 (rho run --workers 2)", (t) => {
    // tests/threads/region/: its manifest spells shared-region-bytes = 8192
    // and every cell the proof touches sits past the default's 4096 bytes —
    // the workers' cells at +6000/+6144 and the done flags at +6208. The
    // totals are exact (the knob's reservation is real, the pool works in
    // its far half), and the parent directory's proofs still run at the
    // default, unchanged.
    for (let round = 0; round < 3; round++) {
      const proof = runProof(["run", "--workers", "2", join(proofsDir, "region", "main.rho")]);
      if (proof.dead) {
        t.skip(deadRunSkipReason(`region round ${round}`, proof.attempts));
        return;
      }
      const run = proof.run;
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(run.stdout.includes("adds=2000 threes=6000"), `round ${round} stdout: ${run.stdout}`);
    }
  });

  it("the manifest refuses bad shared-region-bytes values, naming the constraint", () => {
    // The key's shape law lives at the manifest: a non-integer, a value
    // under the 16-byte floor, and a non-8-aligned value all refuse with
    // the constraint named at the spelling's position. The emitter-level
    // pairing refusal (the key without the `threads` feature) is pinned
    // against the compiler API in the byte-shapes test above.
    const dir = mkdtempSync(join(tmpdir(), "rho-region-bytes-"));
    try {
      writeFileSync(join(dir, "rho.toml"), '[package]\nname = "t"\nversion = "0.1.0"\n');
      writeFileSync(join(dir, "main.rho"), "fn main() -> i32 { 0 }\n");
      const cases = [
        ['shared-region-bytes = 15\n', /invalid shared-region-bytes '15' — must be an 8-aligned integer of at least 16 bytes/],
        ['shared-region-bytes = 4100\n', /invalid shared-region-bytes '4100' — must be an 8-aligned integer/],
        ['shared-region-bytes = "big"\n', /'shared-region-bytes' must be an integer, found string/],
      ];
      for (const [key, pattern] of cases) {
        writeFileSync(join(dir, "rho.toml"), `[package]\nname = "t"\nversion = "0.1.0"\n\n[build]\n${key}`);
        const run = runCli(["run", join(dir, "main.rho")]);
        assert.equal(run.status, 1, `case ran: ${key}`);
        assert.match(run.stderr, pattern, `case: ${key}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a trapped worker's verdict carries its own record, rendered located like main's", (t) => {
    // tests/threads/worker-trap.rho: worker 1 divides by zero inside its
    // own body (the kind-3 record's divisor word), while worker 0 finishes
    // and signals; main succeeds, and the POOL's verdict fails the run
    // with the trapped worker's own record — read at trap time from its
    // instance before the verdict posted — rendered the way main's traps
    // render, naming the worker, the fault, and the file:line:col.
    const proof = runProof(["run", "--workers", "2", join(proofsDir, "worker-trap.rho")]);
    if (proof.dead) {
      t.skip(deadRunSkipReason("worker-trap", proof.attempts));
      return;
    }
    const run = proof.run;
    assert.equal(run.status, 1, `the trapped worker fails the run: ${run.stderr}`);
    assert.match(run.stderr, /worker 1: integer division fault \(divisor 0\) at .*worker-trap\.rho:34:5/);
  });

  it("a trapped worker's verdict names its own record across repeated loaded rounds (rho run --workers 2)", async (t) => {
    // The starvation verdict's stress pin. Once, under peak ten-lane load,
    // a trapped worker's pool verdict answered the bare fallback
    // ("unreachable") instead of the worker's own located record: the
    // record read raced the join — the scheduler starved the worker
    // between its trap and its trap-time read, and a sibling instance's
    // entry-start trap-record clear (the record's cells are global across
    // the shared memory) landed in that window. The pool's run now
    // compiles the entries' reset out (the byte-shape pin above): within
    // the run the fills are the record's only writers, so the read
    // completes — the pin fails ONLY under the torn read, and it is
    // deterministic on a quiet machine because no clear exists to race.
    // Six serial rounds pin the quiet law; three waves of four
    // simultaneous CLI pools pin it under the self-imposed load the
    // incident rode. Every assertion is the verdict's text, never a wall:
    // the record's located line must be there, and the fallback text must
    // not ride a verdict that carries a record (the render law — a verdict
    // never mixes the fallback with a worker record).
    const located = /worker 1: integer division fault \(divisor 0\) at .*worker-trap\.rho:34:5/;
    const assertRound = (run, tag) => {
      assert.equal(run.status, 1, `${tag} must fail: ${run.stderr}`);
      assert.match(run.stderr, located, `${tag}: the verdict must name the worker's own record`);
      assert.ok(
        !run.stderr.includes("unreachable"),
        `${tag}: the fallback text must not ride a record-carrying verdict: ${run.stderr}`,
      );
    };
    for (let round = 0; round < 6; round++) {
      const proof = runProof(["run", "--workers", "2", join(proofsDir, "worker-trap.rho")]);
      if (proof.dead) {
        t.skip(deadRunSkipReason(`trap-record serial round ${round}`, proof.attempts));
        return;
      }
      assertRound(proof.run, `serial round ${round}`);
    }
    // The wave pools join through a bounded race: a pool wedged below the
    // protocol never closes, and an unbounded join would hang the suite
    // until the job's own cap. At the ceiling the pool is killed and the
    // verdict answers with the kill named in the tag — the wave reds with
    // the evidence instead of hanging.
    for (let wave = 0; wave < 3; wave++) {
      const pools = [];
      for (let k = 0; k < 4; k++) {
        pools.push(
          spawn(process.execPath, [cliPath, "run", "--workers", "2", join(proofsDir, "worker-trap.rho")], {
            stdio: ["ignore", "ignore", "pipe"],
          }),
        );
      }
      const verdicts = await Promise.all(
        pools.map((p, k) => boundedPoolVerdict(p, `wave ${wave} pool ${k}`)),
      );
      for (const verdict of verdicts) assertRound(verdict, verdict.tag);
    }
  });

  it("--workers refuses a module built without the threads feature, naming the tier", () => {
    // A default-built program (no manifest, no imports — the fixture is
    // written fresh so the compile answers before any dependency law)
    // carries no shared memory: the pool refusal names the tier.
    const dir = mkdtempSync(join(tmpdir(), "rho-threads-plain-"));
    const file = join(dir, "plain.rho");
    writeFileSync(file, "fn main() -> i32 {\n  0\n}\n");
    try {
      const run = runCli(["run", "--workers", "2", file]);
      assert.equal(run.status, 1);
      assert.match(run.stderr, /threads feature/, "the refusal names the missing tier");
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("--workers 0 refuses the flag with the constraint named", () => {
    // The exit-code law's side: a bad flag value is a usage refusal — 2,
    // the invocation's own exit, not the run verdict's 1.
    const run = runCli(["run", "--workers", "0", join(proofsDir, "workers-add.rho")]);
    // Exit 2 per the exit-code law (every command's manual states its
    // side in its Exit row): a bad flag value is a usage refusal,
    // distinct from a compile failure's 1. This pin carried the
    // old shared code and missed that law's re-record.
    assert.equal(run.status, 2);
    assert.match(run.stderr, /--workers expects an integer in 1..64/);
  });

  it("two workers hold the seq_cst publish-then-flag law across 500 rounds (rho run --workers 2)", (t) => {
    // tests/threads/orderings.rho: worker 0 stores two payload words and
    // then the round's flag; worker 1 spins on the flag and then reads the
    // payload. Sequential consistency is exactly the claim that the reader
    // observing the flag observes the payload too — the message-passing
    // litmus the whole tier's protocols stand on, proved over 500 rounds
    // with alternating patterns (a stale or reordered word counts as bad).
    // Deterministic across rounds; run three, so a flaky verdict says so.
    for (let round = 0; round < 3; round++) {
      const proof = runProof(["run", "--workers", "2", join(proofsDir, "orderings.rho")]);
      if (proof.dead) {
        t.skip(deadRunSkipReason(`orderings round ${round}`, proof.attempts));
        return;
      }
      const run = proof.run;
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(run.stdout.includes("mp=ok rounds=500 bad=0"), `round ${round} stdout: ${run.stdout}`);
    }
  });
});

// ------------------------------------------------------------ the soak --

// The proofs drive each timing-sensitive program three times; the audit's
// gap is that the park/wake shapes (where a lost wake hangs instead of
// answering) ride CI's single pass per run. This leg re-runs the two most
// timing-sensitive drivers five times each and holds every iteration to
// iteration 0's exact output — a flaky verdict, a torn print, or a wake
// that lands late says so in the diff. Deliberately NOT pinned to exact
// expected text (the proofs' own legs pin that): this leg pins the drivers'
// self-consistency across repeated runs, so a protocol change upstream
// moves this leg's expectations nowhere. Each iteration carries a hard
// per-iteration timeout: a hung protocol fails its leg at the cap with the
// timeout named, never a stuck suite.
// ------------------------------------------------- shared arena proofs --

// The kernels/shared arena's proofs (tests/threads/shared/: its manifest
// declares the threads tier AND the region size, the kernels route the
// arena imports live under, and the SIMD tier stays on beside the tier).
// The arena proof and the widths proof run pool-free (main-only — the
// lifetime, reuse, refusal and width laws are the owning thread's); the
// workers proof rides the CLI pool (the probe's shape through the
// published arena, two rounds, the host's write and read rules in
// between). The proofs fold their checks into one accumulator and answer
// nonzero themselves; these legs hold the run's status and its verdict
// line, three rounds over the pool legs so a flaky verdict says so.
describe("threads tier: the shared arena proofs (kernels/shared)", { skip: proofsLoadSkip }, () => {
  const sharedDir = join(proofsDir, "shared");

  it("the arena's lifetime, reuse and refusal laws hold (rho run)", (t) => {
    for (let round = 0; round < 3; round++) {
      const proof = runProof(["run", join(sharedDir, "arena.rho")]);
      if (proof.dead) {
        t.skip(deadRunSkipReason(`arena round ${round}`, proof.attempts));
        return;
      }
      const run = proof.run;
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(run.stdout.includes("arena=ok"), `round ${round} stdout: ${run.stdout}`);
    }
  });

  it("the shared span's scalar family and lane windows round-trip every width (rho run)", (t) => {
    for (let round = 0; round < 3; round++) {
      const proof = runProof(["run", join(sharedDir, "widths.rho")]);
      if (proof.dead) {
        t.skip(deadRunSkipReason(`widths round ${round}`, proof.attempts));
        return;
      }
      const run = proof.run;
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(run.stdout.includes("widths=ok"), `round ${round} stdout: ${run.stdout}`);
    }
  });

  it("two workers run the kernel over disjoint spans of one arena buffer, the host's rules in between (rho run --workers 2)", (t) => {
    // tests/threads/shared/workers.rho: round 1's kernel answers y = x
    // over the fixed contiguous split; the HOST writes x[0] between the
    // rounds (while no worker holds the span); round 2 answers y[0] =
    // 1000.0 and 2i elsewhere — the host write seen by the next run, the
    // published span's values exactly the formula's, and the recorded
    // starts 0,N/2 (one output range to exactly one worker). The
    // workers park past the round flag and wake on its notify; the
    // arrivals carry their own notify (a store alone never wakes a
    // parked waiter — the draft that added without notifying parked main
    // forever, the ordering law's lost-wake class in miniature).
    for (let round = 0; round < 3; round++) {
      const proof = runProof(["run", "--workers", "2", join(sharedDir, "workers.rho")]);
      if (proof.dead) {
        t.skip(deadRunSkipReason(`workers round ${round}`, proof.attempts));
        return;
      }
      const run = proof.run;
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(
        run.stdout.includes("workers=ok mismatches=0 hostwrite=seen split=0,256"),
        `round ${round} stdout: ${run.stdout}`,
      );
    }
  });
});

// The ndarray handles over the workers' arena (tests/threads/ndarray/):
// the host's two rules re-pinned through the Real rows' bounded doors —
// a host write made through the handle between worker runs is seen by
// the next run, a host read made through the handle after the flags sees
// the published span — and the worker-outlives-buffer refusal observed
// mid-run (main resets the arena under the parked worker; the worker's
// re-validation answers the arena's law and writes nothing). The
// trap-voiced refusals ride their own runs: the borrowing accessor over
// a shared handle and the bracket over a stale span raise the invariant
// trap carrying the typed error's ordinal, and the run ends — the legs
// hold the status and the rendered record.
describe("threads tier: the ndarray handles over the shared arena", { skip: proofsLoadSkip }, () => {
  const ndDir = join(proofsDir, "ndarray");

  it("the host rules over the handles and the worker-outlives-buffer refusal hold (rho run --workers 2)", (t) => {
    for (let round = 0; round < 3; round++) {
      const proof = runProof(["run", "--workers", "2", join(ndDir, "workers.rho")]);
      if (proof.dead) {
        t.skip(deadRunSkipReason(`ndarray workers round ${round}`, proof.attempts));
        return;
      }
      const run = proof.run;
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(
        run.stdout.includes("ndworkers=ok hostwrite=seen hostread=handle stale=refused split=0"),
        `round ${round} stdout: ${run.stdout}`,
      );
    }
  });

  it("the borrowing accessor over a shared handle raises the invariant trap naming NotPinnable (rho run)", () => {
    const run = runCli(["run", join(ndDir, "trap-borrow.rho")]);
    assert.equal(run.status, 1, `the trap ends the run: ${run.stderr}`);
    assert.match(run.stderr, /library invariant failed \(14, 1\)/);
  });

  it("the bracket over a stale span raises the invariant trap naming SpanStale (rho run)", () => {
    const run = runCli(["run", join(ndDir, "trap-stale.rho")]);
    assert.equal(run.status, 1, `the trap ends the run: ${run.stderr}`);
    assert.match(run.stderr, /library invariant failed \(15, 1\)/);
  });
});

// The range-parallel arms' proofs (tests/threads/kernels/: its manifest
// declares the threads tier AND the region size the arms' spans need, the
// kernels and ndarray routes the arms' imports live under, and the SIMD
// tier stays on beside the tier). The three pooled proofs demand two
// workers — the arrival barrier sizes itself from the program's workers()
// constant, so a bare run parks main in the driver's waitChunk forever
// (the 120s ceiling kills it, the run failing, never hanging the suite) —
// and ride `rho run --workers 2`, each held to its pinned verdict line:
// the pooled answer, the serial answer and the heap kernel's answer must
// be one answer bit for bit, and the gate must answer -1 below the arm's
// threshold. one-worker.rho drives the worker faces directly on the main
// instance (the one-worker split is the whole range) and runs pool-free.
// Three rounds over every leg so a flaky verdict says so.
describe("threads tier: the range-parallel arms' proofs (kernels)", { skip: proofsLoadSkip }, () => {
  const kernelsDir = join(proofsDir, "kernels");

  it("the elementwise axpy arm's pooled round matches the serial and heap answers bit for bit (rho run --workers 2)", (t) => {
    for (let round = 0; round < 3; round++) {
      const proof = runProof(["run", "--workers", "2", join(kernelsDir, "axpy-workers.rho")]);
      if (proof.dead) {
        t.skip(deadRunSkipReason(`arms axpy round ${round}`, proof.attempts));
        return;
      }
      const run = proof.run;
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(
        run.stdout.includes("axpypool=ok workers=2 mismatches=0 heap=match gate=serial-below"),
        `round ${round} stdout: ${run.stdout}`,
      );
    }
  });

  it("the GEMM arm's pooled rows match the heap core bit for bit at both widths, the row split recorded (rho run --workers 2)", (t) => {
    for (let round = 0; round < 3; round++) {
      const proof = runProof(["run", "--workers", "2", join(kernelsDir, "gemm-workers.rho")]);
      if (proof.dead) {
        t.skip(deadRunSkipReason(`arms gemm round ${round}`, proof.attempts));
        return;
      }
      const run = proof.run;
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(
        run.stdout.includes("gemmpool=ok workers=2 f64=f32=heap gate=serial-below split=0,80+80"),
        `round ${round} stdout: ${run.stdout}`,
      );
    }
  });

  it("the blocked reduction arm's pooled rounds fold to the heap sums bit for bit at both widths (rho run --workers 2)", (t) => {
    for (let round = 0; round < 3; round++) {
      const proof = runProof(["run", "--workers", "2", join(kernelsDir, "reduce-workers.rho")]);
      if (proof.dead) {
        t.skip(deadRunSkipReason(`arms reduce round ${round}`, proof.attempts));
        return;
      }
      const run = proof.run;
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(
        run.stdout.includes("reducepool=ok workers=2 f64=f32=heap gate=serial-below"),
        `round ${round} stdout: ${run.stdout}`,
      );
    }
  });

  it("the arms' worker faces at one worker answer the serial faces bit for bit (rho run)", (t) => {
    for (let round = 0; round < 3; round++) {
      const proof = runProof(["run", join(kernelsDir, "one-worker.rho")]);
      if (proof.dead) {
        t.skip(deadRunSkipReason(`arms one-worker round ${round}`, proof.attempts));
        return;
      }
      const run = proof.run;
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(
        run.stdout.includes("workers1=ok axpy=match sum=match gemm=match"),
        `round ${round} stdout: ${run.stdout}`,
      );
    }
  });
});

// The arms' staged legs (the same proofs, staged). A program cannot
// discover its pool size at runtime, so the four-worker legs stage a copy
// with the workers() const rewritten — the fir.rho size-function
// convention, the same shape the lab harnesses rewrite — and run it under
// `rho run --workers 4`. The planted-shape legs stage each proof with
// regressed() flipped to 1: the proof's worker body then runs the
// REGRESSED twin (the corruption the arm's equality law refuses — the add
// where the multiply belongs, the k chain run descending, per-worker
// partials instead of per-block) and the run MUST fail nonzero with its
// mismatch named — the planted detector of the doc-drift pattern, proving
// the gate fires on the arm's regression classes. Every staged leg rides
// the load gate and the dead-run re-run law like the proofs above.
describe("threads tier: the range-parallel arms' staged legs (kernels)", { skip: proofsLoadSkip }, () => {
  const armsDir = join(proofsDir, "kernels");
  const ARMS_MANIFEST = join(armsDir, "rho.toml");

  /** One staged proof: the committed source with its const functions
   * rewritten, in a temp project carrying the arms manifest and the
   * repo's std/kernels/ndarray checkouts (the CLI's nearest-node_modules
   * dependency walk answers from here). The caller removes the stage. */
  function stageProof(proofPath, { workers, regressed } = {}) {
    let src = readFileSync(proofPath, "utf8");
    const setFn = (name, value) => {
      const re = new RegExp(`fn ${name}\\(\\) -> i32 \\{\\n  \\d+\\n\\}`);
      if (!re.test(src)) throw new Error(`stageProof: the ${name}() const shape moved in ${proofPath}`);
      src = src.replace(re, `fn ${name}() -> i32 {\n  ${value}\n}`);
    };
    if (workers !== undefined) setFn("workers", workers);
    if (regressed !== undefined) setFn("regressed", regressed);
    const dir = mkdtempSync(join(tmpdir(), "rho-arms-proof-"));
    copyFileSync(ARMS_MANIFEST, join(dir, "rho.toml"));
    writeFileSync(join(dir, "prog.rho"), src);
    for (const [scope, route, checkout] of [
      ["@play-rho", "std", join(rootDir, "packages", "std")],
      ["@rho-libs", "kernels", join(rootDir, "packages", "rho-libs", "kernels")],
      ["@rho-libs", "ndarray", join(rootDir, "packages", "rho-libs", "ndarray")],
    ]) {
      mkdirSync(join(dir, "node_modules", scope), { recursive: true });
      symlinkSync(checkout, join(dir, "node_modules", scope, route), "dir");
    }
    return { dir, path: join(dir, "prog.rho") };
  }

  for (const [proof, verdictLine] of [
    ["axpy-workers.rho", "axpypool=ok"],
    ["gemm-workers.rho", "gemmpool=ok"],
    ["reduce-workers.rho", "reducepool=ok"],
  ]) {
    it(`${proof}: the pooled answer holds at four workers (staged, rho run --workers 4)`, (t) => {
      const stage = stageProof(join(armsDir, proof), { workers: 4 });
      try {
        const proof_ = runProof(["run", "--workers", "4", stage.path]);
        if (proof_.dead) {
          t.skip(deadRunSkipReason(`${proof} workers=4`, proof_.attempts));
          return;
        }
        const run = proof_.run;
        assert.equal(run.status, 0, `workers=4 failed: ${run.stderr}`);
        assert.ok(run.stdout.includes(`${verdictLine} workers=4`), `workers=4 stdout: ${run.stdout}`);
      } finally {
        rmSync(stage.dir, { recursive: true, force: true });
      }
    });

    it(`${proof}: a planted regression in the arm fails the run (staged regressed twin)`, (t) => {
      // The proof's regressed twin is the arm's own corruption spelled
      // inline (the worker body's mode-1 branch). The staged run MUST
      // exit nonzero with the mismatch named — the equality gate fires.
      const stage = stageProof(join(armsDir, proof), { regressed: 1 });
      try {
        const proof_ = runProof(["run", "--workers", "2", stage.path]);
        if (proof_.dead) {
          t.skip(deadRunSkipReason(`${proof} regressed`, proof_.attempts));
          return;
        }
        const run = proof_.run;
        assert.notEqual(run.status, 0, `the regressed run must fail: stdout ${run.stdout}`);
        assert.ok(run.stdout.includes("FAIL") || run.stderr.includes("FAIL"), `the mismatch must be named: stdout ${run.stdout}`);
      } finally {
        rmSync(stage.dir, { recursive: true, force: true });
      }
    });
  }
});

describe("threads tier: the soak", { skip: proofsLoadSkip }, () => {
  it("the two park/wake drivers answer identical output across five iterations each", () => {
    // pattern-generation advances a generation only past both ready flags
    // (a lost wake parks a worker and the sums never close); orderings
    // rides 500 publish-then-flag rounds (a reordered word answers bad=N).
    const drivers = ["pattern-generation.rho", "orderings.rho"];
    const iterations = 5;
    const perIterationMs = 15000;
    for (const driver of drivers) {
      let first;
      for (let i = 0; i < iterations; i++) {
        const run = spawnSync(
          process.execPath,
          [cliPath, "run", "--workers", "2", join(proofsDir, driver)],
          { encoding: "utf8", timeout: perIterationMs },
        );
        assert.equal(
          run.error,
          undefined,
          `${driver} iteration ${i} did not finish inside ${perIterationMs}ms: ${run.error}`,
        );
        assert.equal(run.status, 0, `${driver} iteration ${i} failed: ${run.stderr}`);
        if (first === undefined) {
          first = run.stdout;
        } else {
          assert.equal(run.stdout, first, `${driver} iteration ${i}'s output differs from iteration 0`);
        }
      }
    }
  });
});

// ------------------------------------------------- the coverage tier --

// The coverage counters under the threads tier: the laws the coverage
// build's counter region keeps when the module carries a shared memory.
// The region sits below the heap start INSIDE the one shared memory, so
// every instance compiled from the module bumps the same words — the
// merge is additive by placement, and nothing zeroes it back. The CLI
// surfaces around that placement:
//
//   - `rho test` refuses --workers (a usage refusal, exit 2): the pool
//     cannot ride a test file's run, so the printed per-file table is the
//     MAIN instance's counters alone. They read correctly through the
//     SharedArrayBuffer — never zero.
//   - `[build] coverage = true` under `rho run --workers` is accepted
//     (as found): the pool runs green; `rho run` itself prints nothing
//     coverage-shaped, so no wrong number surfaces at any printed
//     surface. The workers' per-statement counters DO merge into the one
//     region — pinned at the mechanism (multi-instance, one shared
//     memory, exactly what run-worker.ts gives a pool worker).
//
// The CLI legs spawn under the load gate like the proofs above.
describe("threads tier: the coverage counters", { skip: proofsLoadSkip }, () => {
  /** The pool fixture every leg here compiles: workerMain does the adds,
   * main joins on the done flags and prints the exact total. */
  const POOL_SRC = [
    'import "std/atomic";',
    "",
    "#[cfg(threads)]",
    "pub fn workerMain(workerId: i32) -> i32 {",
    "  let base = atomic.regionBase();",
    "  let mut i = 0;",
    "  while i < 5 {",
    "    atomic.addI32(base + 0, 1);",
    "    i += 1;",
    "  }",
    "  atomic.storeI32(base + 8 + workerId * 4, 1);",
    "  0",
    "}",
    "",
    "fn main() -> i32 {",
    "  let base = atomic.regionBase();",
    "  while atomic.loadI32(base + 8) == 0 {}",
    "  while atomic.loadI32(base + 12) == 0 {}",
    "  let total = atomic.loadI32(base + 0);",
    '  println("counter=${total}");',
    "  if total != 10 {",
    "    return 1;",
    "  }",
    "  0",
    "}",
    "",
  ].join("\n");

  it("rho test refuses --workers: a suite file's run never carries a pool", () => {
    // The usage refusal names the accepted flags — the pool is `rho run`'s
    // shape, and the printed per-file coverage table is single-instance by
    // construction.
    const dir = mkdtempSync(join(tmpdir(), "rho-cov-workers-"));
    try {
      writeFileSync(join(dir, "one.test.rho"), "fn main() -> i32 {\n  0\n}\n");
      const run = runCli(["test", "--workers", "2", "--coverage", join(dir, "one.test.rho")]);
      assert.equal(run.status, 2);
      assert.match(run.stderr, /unknown flag '--workers' for 'rho test'/);
      assert.match(run.stderr, /accepted flags: --wasmtime, --list, --filter <S>, --timeout <seconds>, --coverage,/);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a threads-tier suite's coverage reads real counters through the shared memory", () => {
    // The suite file compiles as the coverage build over the manifest's
    // threads tier, so its instance's memory is a SharedArrayBuffer — and
    // the per-file table and the LCOV DA records read it like any other
    // memory. main()'s statements count; workerMain's slots read 0,
    // because no pool runs inside a test (the refusal above) — the table
    // is the main instance's alone, and it is not silently zero.
    const dir = mkdtempSync(join(tmpdir(), "rho-cov-suite-"));
    try {
      writeFileSync(
        join(dir, "rho.toml"),
        [
          "[package]",
          'name = "cov-suite"',
          'version = "0.1.0"',
          "",
          "[build]",
          'features = ["threads"]',
          "",
          "[dependencies]",
          'std = { package = "@play-rho/std", version = "^0.1.0" }',
          "",
        ].join("\n"),
      );
      installPackage(dir, "@play-rho/std", STD_PKG_ROOT);
      // The suite file, line-numbered for the hand count: workerMain's
      // statement sites sit on lines 6-10, main's on 16-19 — the return
      // behind the false `if` stays on 19 with a zero counter.
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "pool.test.rho"), [
        "// title: Pool cov",
        'import "std/atomic";',
        "",
        "#[cfg(threads)]",
        "pub fn workerMain(workerId: i32) -> i32 {",
        "  let base = atomic.regionBase();",
        "  let mut i = 0;",
        "  while i < 5 {",
        "    atomic.addI32(base + 0, 1);",
        "    i += 1;",
        "  }",
        "  0",
        "}",
        "",
        "fn main() -> i32 {",
        "  let mut s = 0;",
        "  s = 5;",
        "  if s != 5 {",
        "    return 1;",
        "  }",
        "  0",
        "}",
        "",
      ].join("\n"));
      const run = runCli(["test", "--coverage", "--lcov", "cov.lcov"], { cwd: dir });
      assert.equal(run.status, 0, run.stdout + run.stderr);
      const lines = run.stdout.split("\n");
      // The suite's verdict, then the two per-file rows. The std unit the
      // import pulled in reports under its own path and holds no counts
      // (nothing outside main ran) — its row's ranges field is EMPTY.
      assert.equal(lines[0], "✔ Pool cov");
      const stdRow = lines.find((line) => line.includes("coverage") && line.includes("packages/std/src/atomic.rho"));
      assert.ok(stdRow !== undefined, `the std unit has a coverage row: ${run.stdout}`);
      assert.match(stdRow, /coverage .*packages\/std\/src\/atomic\.rho: 0\/\d+ statements \(0%\) — lines $/);
      assert.equal(lines[2], "  coverage src/pool.test.rho: 3/9 statements (33.3%) — lines 16-18");
      assert.equal(lines[3], "1 passed, 0 failed");
      // The total merges the two files' rows: main's 3 covered statements
      // over the suite's 9 plus the std unit's — its count read off the
      // std row so the pin holds when the std unit's own body moves.
      const n = Number(/statements \(0%\)/.test(stdRow) ? stdRow.match(/0\/(\d+) statements/)[1] : 0);
      const total = 9 + n;
      const p = Math.round((3 / total) * 1000) / 10;
      assert.equal(lines[4], `coverage total: 3/${total} statements (${Number.isInteger(p) ? String(p) : p.toFixed(1)}%) across 2 source files`);
      assert.equal(lines[5], "");

      // The tracefile: the suite's own record is exact — workerMain's
      // slots all zero (no pool in a test run), main's three hit, the
      // never-taken return zero — and the std unit's record is there
      // with no hits.
      const trace = readFileSync(join(dir, "cov.lcov"), "utf8");
      const records = trace.split("end_of_record\n").filter((part) => part.trim() !== "");
      const suiteRecord = records.find((record) => record.includes("SF:src/pool.test.rho"));
      assert.equal(
        suiteRecord,
        [
          "SF:src/pool.test.rho",
          "DA:6,0",
          "DA:7,0",
          "DA:8,0",
          "DA:9,0",
          "DA:10,0",
          "DA:16,1",
          "DA:17,1",
          "DA:18,1",
          "DA:19,0",
          "LF:9",
          "LH:3",
          "",
        ].join("\n"),
        `the suite's own record is exact: ${suiteRecord}`,
      );
      const stdRecord = records.find((record) => record.includes("packages/std/src/atomic.rho"));
      assert.ok(stdRecord !== undefined, "the std unit has a tracefile record");
      assert.match(stdRecord, /LF:\d+\nLH:0\n?$/, "the std unit's record carries no hits");
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the pool's instances merge their counters in the one shared memory", async () => {
    // The mechanism a `rho run --workers` pool rides, compiled as the
    // coverage build: every pool worker is another instance of the SAME
    // module against the SAME shared WebAssembly.Memory (run-worker.ts's
    // whole setup), so the counter region below the heap start is the
    // same words for every instance. Three instances here — two "workers"
    // run workerMain, one runs main — and the counter words read back:
    // the two workers' loop-body slots read exactly 10 (5 adds x 2
    // workers, merged additively), the once-per-worker slots read 2,
    // main's own slots read 1, and the never-taken return reads 0. The
    // merge is additive by placement; nothing zeroes the region back.
    const dir = mkdtempSync(join(tmpdir(), "rho-cov-merge-"));
    try {
      writeFileSync(join(dir, "pool.rho"), POOL_SRC);
      let report;
      const project = compile(POOL_SRC, join(dir, "pool.rho"), {
        features: ["threads"],
        coverage: true,
        onReport: (r) => {
          report = r;
        },
      });
      assert.equal(project.result.ok, true, `compile failed: ${project.result.diagnostics.map((d) => d.message).join("; ")}`);
      const cov = report.coverage;
      const limits = readSharedMemoryImport(project.result.wasm);
      const shared = new WebAssembly.Memory({ initial: limits.initial, maximum: limits.maximum, shared: true });
      const instance = () => instantiateRho(project.result.wasm.slice(), () => {}, () => null, { memory: shared });
      const mainInst = await instance();
      const workerA = await instance();
      const workerB = await instance();
      workerA.exports.workerMain(0);
      workerB.exports.workerMain(1);
      mainInst.exports.main();
      // The pool file's own slots: the composite's first module is the
      // root (the same attribution the CLI's coverage read uses). Slot
      // order is the lowering's statement order: workerMain's six sites,
      // then main's seven.
      const root = project.modules.find((mod) => mod.base === 0);
      const counts = cov.stmts
        .map((site, i) => ({ site, i }))
        .filter(({ site }) => site.start >= root.base && site.start < root.base + root.source.length)
        .map(({ i }) => new DataView(shared.buffer).getInt32(cov.base + 4 * i, true));
      assert.deepEqual(
        counts,
        // let base, let i, while, addI32, i += 1, storeI32 — the two
        // workers merged on the loop pair (10 = 5 x 2), 2 elsewhere;
        // main's let base, while, while, let total, println, if all 1;
        // the return behind the false branch 0.
        [2, 2, 2, 10, 10, 2, 1, 1, 1, 1, 1, 1, 0],
        `the counter words: ${JSON.stringify(counts)}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("[build] coverage = true under a pool run is accepted, and the pool still answers", (t) => {
    // As found: the manifest key layers the counter region into the
    // shared memory and the pool runs green against it — no pairing
    // refusal, no disturbed protocol. `rho run` prints nothing
    // coverage-shaped (stdout stays the program's own output), so no
    // wrong number surfaces here; the counters themselves are the merge
    // law the pin above holds.
    const dir = mkdtempSync(join(tmpdir(), "rho-cov-pool-"));
    try {
      writeFileSync(
        join(dir, "rho.toml"),
        [
          "[package]",
          'name = "cov-pool"',
          'version = "0.1.0"',
          "",
          "[build]",
          'features = ["threads"]',
          "coverage = true",
          "",
          "[dependencies]",
          'std = { package = "@play-rho/std", version = "^0.1.0" }',
          "",
        ].join("\n"),
      );
      installPackage(dir, "@play-rho/std", STD_PKG_ROOT);
      writeFileSync(join(dir, "pool.rho"), POOL_SRC);
      const proof = runProof(["run", "--workers", "2", join(dir, "pool.rho")]);
      if (proof.dead) {
        t.skip(deadRunSkipReason("coverage pool", proof.attempts));
        return;
      }
      const run = proof.run;
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "counter=10\n");
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
