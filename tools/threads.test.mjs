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
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureStdInstall } from "./std-install.mjs";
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
// install rides the repo's node_modules.
ensureStdInstall(["std"]);

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const stdDir = join(rootDir, "packages", "std");
const cliPath = join(rootDir, "packages", "cli", "dist", "cli.js");
const proofsDir = join(rootDir, "tests", "threads");

function runCli(args, opts = {}) {
  // The ceiling keeps a hung protocol (the proofs' own lost-wake failure
  // mode) a failed leg with a named status instead of a stuck suite.
  return spawnSync(process.execPath, [cliPath, ...args], { encoding: "utf8", timeout: 120000, ...opts });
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
    // The knob without the tier refuses at the check stage (E0256): the
    // manifest loader passes the key through on purpose — a profile may
    // layer the feature in — so the pairing is the compile's own contract,
    // answered as the build gate's diagnostic naming the cure. The
    // value-shape backstops keep their emit-time throws (no host path
    // reaches them; the manifest loader refuses the shapes itself).
    const orphan = compile(`fn main() -> i32 { 0 }`, join(rootDir, "tools", "prog.rho"), { sharedRegionBytes: 8192 });
    assert.equal(orphan.result.ok, false, "the knob without the tier refuses");
    assert.ok(
      orphan.result.diagnostics.some((d) => d.code === "E0256"),
      `the orphan refuses with the E0256 diagnostic, got: ${JSON.stringify(orphan.result.diagnostics.map((d) => d.code))}`,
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

  it("a stated #![requires(threads)] contract refuses on a threads-off build with E0213", () => {
    const result = compile(
      `#![requires(threads)]\nfn main() -> i32 { 0 }`,
      join(rootDir, "tools", "prog.rho"),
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
      "wide=42 oldW=1234567890123 subW=1234567890124 andW=1234567890122 xorW=202 orW=58 xchgW=58 casW=1234567890124,1234567890124 raw=42",
      "poll=1 woke=0 pollW=1",
      "narrow=255,171 65535,52719 127,4660",
      "packed=1450718226",
      "raw=true load=100",
      "hand=0 handW=0 gen=41 genW=4242 missed=41",
      "barrier=1,0,1 parties=1",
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
      assert.equal(first.code, "E0205", `atomic.${member} refuses as an unknown member`);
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

  it("the handoff pattern carries both tokens with no lost wake, three rounds", () => {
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
      const run = runCli(["run", "--workers", "2", join(proofsDir, "pattern-handoff.rho")]);
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(run.stdout.includes("handoff=true tokens=4117,123456789"), `round ${round} stdout: ${run.stdout}`);
    }
  });

  it("the generation counter answers every round exactly once per worker, three rounds", () => {
    // tests/threads/pattern-generation.rho: main publishes three
    // generations through the handoff and the wide round through
    // waitPastI64's wide handoff; each worker parks past the value its
    // blocking decision read and answers every round exactly once — the
    // sums are exactly 60 per worker, the last epochs exactly 30, and
    // the wide answers exactly 7. Main advances only after both ready
    // flags, so the handshake itself is the proof's spine.
    for (let round = 0; round < 3; round++) {
      const run = runCli(["run", "--workers", "2", join(proofsDir, "pattern-generation.rho")]);
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(
        run.stdout.includes("sum0=60 sum1=60 last0=30 last1=30 wide=0,0"),
        `round ${round} stdout: ${run.stdout}`,
      );
    }
  });

  it("the barrier synchronizes three rounds with the data dependence exact, three rounds", () => {
    // tests/threads/pattern-barrier.rho: two workers through the same
    // laid-out barrier three times; nobody passes a round before every
    // party arrived, so the counters read r1=2, r2=40, r3=8000 exactly,
    // both workers finish carrying the same fresh sense (1), and the
    // sense cell answers 1 after the 0 -> 1 -> 0 -> 1 flips. An early
    // release would read r1=1 and the dependent counters would say so.
    for (let round = 0; round < 3; round++) {
      const run = runCli(["run", "--workers", "2", join(proofsDir, "pattern-barrier.rho")]);
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(run.stdout.includes("r=2,40,8000 senses=1,1 sense=1"), `round ${round} stdout: ${run.stdout}`);
    }
  });

  it("shared-region-bytes doubles the region and the pool works past 4096 (rho run --workers 2)", () => {
    // tests/threads/region/: its manifest spells shared-region-bytes = 8192
    // and every cell the proof touches sits past the default's 4096 bytes —
    // the workers' cells at +6000/+6144 and the done flags at +6208. The
    // totals are exact (the knob's reservation is real, the pool works in
    // its far half), and the parent directory's proofs still run at the
    // default, unchanged.
    for (let round = 0; round < 3; round++) {
      const run = runCli(["run", "--workers", "2", join(proofsDir, "region", "main.rho")]);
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

  it("a trapped worker's verdict carries its own record, rendered located like main's", () => {
    // tests/threads/worker-trap.rho: worker 1 divides by zero inside its
    // own body (the kind-3 record's divisor word), while worker 0 finishes
    // and signals; main succeeds, and the POOL's verdict fails the run
    // with the trapped worker's own record — read at trap time from its
    // instance before the verdict posted — rendered the way main's traps
    // render, naming the worker, the fault, and the file:line:col.
    const run = runCli(["run", "--workers", "2", join(proofsDir, "worker-trap.rho")]);
    assert.equal(run.status, 1, `the trapped worker fails the run: ${run.stderr}`);
    assert.match(run.stderr, /worker 1: integer division fault \(divisor 0\) at .*worker-trap\.rho:27:5/);
  });

  it("a trapped worker's verdict names its own record across repeated loaded rounds (rho run --workers 2)", async () => {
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
    const located = /worker 1: integer division fault \(divisor 0\) at .*worker-trap\.rho:27:5/;
    const assertRound = (run, tag) => {
      assert.equal(run.status, 1, `${tag} must fail: ${run.stderr}`);
      assert.match(run.stderr, located, `${tag}: the verdict must name the worker's own record`);
      assert.ok(
        !run.stderr.includes("unreachable"),
        `${tag}: the fallback text must not ride a record-carrying verdict: ${run.stderr}`,
      );
    };
    for (let round = 0; round < 6; round++) {
      assertRound(runCli(["run", "--workers", "2", join(proofsDir, "worker-trap.rho")]), `serial round ${round}`);
    }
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
        pools.map(
          (p, k) =>
            new Promise((resolve) => {
              let stderr = "";
              p.stderr.on("data", (chunk) => {
                stderr += chunk;
              });
              p.on("close", (code) => resolve({ status: code ?? -1, stderr, tag: `wave ${wave} pool ${k}` }));
            }),
        ),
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
