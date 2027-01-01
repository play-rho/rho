// The threads tier's data-parallel suite: std/parallel's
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
import { ensureStdInstall } from "./std-install.mjs";
import { compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { diskResolver, stdScopes } from "./import-resolver.mjs";

// The CLI legs compile through the proof project's declared routes; the
// install rides the repo's node_modules. The proofs' manifest
// (tests/threads/rho.toml) declares std, kernels and ndarray, and rho run
// resolves every declared route eagerly — a missing link fails the run
// before main's first line. The suite runs its own process on CI, so it
// must not rely on another suite's install having landed first.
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
    const plain = compile(`fn main() -> i32 { 0 }`, join(rootDir, "tools", "prog.rho"));
    const withImport = compile(`import "std/parallel";\nfn main() -> i32 { 0 }`, join(rootDir, "tools", "prog.rho"));
    assert.equal(plain.result.ok, true);
    assert.equal(withImport.result.ok, true, "a threads-off build imports std/parallel cleanly (the unit compiles to nothing)");
    assert.equal(withImport.result.wasm.length, plain.result.wasm.length, "the dropped unit costs zero bytes of module");
  });

  it("a threads-off use of std/parallel refuses naming the #[cfg(threads)] variant", () => {
    const result = compile(
      `import "std/parallel";\nfn main() -> i32 {\n  0 + parallel.sliceLen(8, 2, 0)\n}`,
      join(rootDir, "tools", "prog.rho"),
    );
    assert.equal(result.result.ok, false);
    const text = result.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n");
    assert.match(text, /cfg\(threads\)/, "the refusal names the #[cfg(threads)] variant");
  });

  it("a threads build runs the same use", () => {
    const result = compile(
      `import "std/parallel";\nfn main() -> i32 {\n  parallel.sliceStart(10, 3, 2) + parallel.chunkLen(100, 64, 1)\n}`,
      join(rootDir, "tools", "prog.rho"),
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
      "capFloor=true",
      "qlen0=true",
      "qlen1=1",
      "qhandle=true popped=true empty=true",
      // The cancellation flag: a fresh region reads 0, the request
      // stores 1, and there is no un-cancel.
      "cancel0=true",
      "cancel1=1",
      // The free queuePop: published slots pop without parking, FIFO
      // across two cells, the drain reads back empty.
      "popFree=true drained=true",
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

// --------------------------------------- the pool-free parallel doors --

describe("std/parallel: the pool-free doors (copy kernels, folds, snapshot handles, split edges)", () => {
  it("the single-threaded faces answer their exact values on the main instance (rho run)", () => {
    // tests/threads/parallel-doors.rho: the faces the pooled proofs
    // never name or drive only under a pool — the f32/f64 copy kernels'
    // exact-bit round trips (the srcStart window form included), the
    // i32/i64/f32/f64 folds' worker-id order with the workers-below-1
    // identity answers, ringLen/ringCap and the SpscRing handle, the
    // ringInit and queueInit clamps, the still-fresh capacity answer,
    // queueCap and the Queue handle, and regionPlan/chunkCount/chunkLen
    // at their boundaries. Deterministic — one round pins it.
    const run = runCli(["run", join(proofsDir, "parallel-doors.rho")]);
    assert.equal(run.status, 0, `failed: ${run.stderr}`);
    assert.ok(
      run.stdout.includes("doors=ok fold=match copy=match ring=match queue=match plan=match chunk=match"),
      `stdout: ${run.stdout}`,
    );
  });
});

// --------------------------------------------------- the SPSC ring API --

describe("std/parallel: the bounded SPSC ring at its documented boundary", () => {
  it("answers the ring driver's pinned lines, single-threaded and leak-free", async () => {
    // std/tests/parallel_ring_api.rho: the fast paths only — the layout
    // laws, the FIFO order across the slots' wrap, one wide pattern
    // riding as one word, the main-side handle. The blocking paths need
    // the other party present; the two-worker proof below drives those.
    const entry = join(stdDir, "tests", "parallel_ring_api.rho");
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
      "cap=4 len0=0",
      "full=4",
      "fifo=true len=2",
      "wrap=true empty=0",
      "f32=true",
      "handle=true",
      "",
    ].join("\n"));
  });
});

// ------------------------------------------------- the SPSC ring proof --

describe("std/parallel: the bounded SPSC ring's two-worker proof", () => {
  it("producer and consumer exchange 100k items exactly through the parked handoff (rho run --workers 2)", () => {
    // tests/threads/ring-spsc.rho: worker 0 pushes 0..99999 in order
    // through a 64-slot ring, worker 1 pops exactly 100000 items holding
    // each against its position (any lost, doubled or reordered item
    // breaks the out-of-order count), and main pins the count and the
    // exact i64 sum — 100000 and 4999950000 — after both done flags
    // answer. The run's own exit law carries the leak check (main
    // allocates nothing but the printed lines; the workers cannot
    // allocate at all), and the status is 0 only when every worker
    // exited clean. Five rounds: the blocking handoff parks and wakes
    // tens of thousands of times per run, so a flaky verdict says so.
    for (let round = 0; round < 5; round++) {
      const run = runCli(["run", "--workers", "2", join(proofsDir, "ring-spsc.rho")]);
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(
        run.stdout.includes("spsc=true count=100000 sum=4999950000"),
        `round ${round} stdout: ${run.stdout}`,
      );
    }
  });

  it("two producers and two consumers push and pop 40000 items through the MPMC queue, exact across rounds (rho run --workers 4)", () => {
    // tests/threads/queue-mpmc.rho: workers 0 and 1 push their contiguous
    // halves of 0..39999 through the 32-slot queue (std/parallel's queue
    // surface — the cas claim loop over the slot turnstiles, the futex
    // handoff parking full producers and empty consumers), workers 2 and 3
    // pop exactly 20000 items each. The multiset of popped values is the
    // pushed multiset whatever the interleaving, so the totals are exact
    // in every round: count 40000, the i64 sums 799980000 together, bad 0
    // (any value outside the pushed range). Five rounds: the handoff parks
    // and wakes tens of thousands of times per run, so a flaky verdict
    // says so.
    for (let round = 0; round < 5; round++) {
      const run = runCli(["run", "--workers", "4", join(proofsDir, "queue-mpmc.rho")]);
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(
        run.stdout.includes("mpmc=ok count=40000 sum=799980000 bad=0"),
        `round ${round} stdout: ${run.stdout}`,
      );
    }
  });

  it("two producers and two consumers share TWO queue slots, 4000 items exact (rho run --workers 4)", () => {
    // tests/threads/queue-mpmc-cap2.rho: the extreme-contention twin of
    // the 32-slot proof, at the queue's own minimum capacity (the init's
    // floor — the API driver's capFloor pin). Two slots over four parties
    // keep the blocking cycle in the steady state: a producer parks
    // whenever both slots hold unconsumed items, a consumer parks
    // whenever the queue is empty or its claim outran the publish, and
    // both claims race the same tail cell while both consumers race the
    // same head. The multiset law holds whatever the interleaving: count
    // 4000, the i64 sums 7998000 together, bad 0. Three rounds:
    // thousands of parks per round across four parties, so a flaky
    // verdict says so.
    for (let round = 0; round < 3; round++) {
      const run = runCli(["run", "--workers", "4", join(proofsDir, "queue-mpmc-cap2.rho")]);
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(
        run.stdout.includes("mpmc2=ok count=4000 sum=7998000 bad=0"),
        `round ${round} stdout: ${run.stdout}`,
      );
    }
  });

  it("a cancelled chunked map stops at the chunk boundary with clean state (rho run --workers 2)", () => {
    // tests/threads/cancel-map.rho: ten chunks of ten elements, the
    // kernel out[e] = e * 2 + 1; after the fourth chunk's copy-out main
    // calls cancelRun() and keeps publishing — the workers observe the
    // flag at their chunk boundaries and arrive empty (the chunk IS the
    // time slice), main skips the copy-out past the boundary. Three facts
    // hold in every round, whatever the scheduler did: the prefix (cells
    // 0..39) is exact and the suffix (cells 40..99) keeps its sentinel -
    // 1; each worker's kernel ran exactly four times (the worked counters
    // — the drained chunks ran no kernel anywhere); the protocol ends
    // clean (every barrier answers, the shutdown drains, the exit is 0).
    // Three rounds.
    for (let round = 0; round < 3; round++) {
      const run = runCli(["run", "--workers", "2", join(proofsDir, "cancel-map.rho")]);
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(
        run.stdout.includes("cancel=ok prefix=40 w0=4 w1=4"),
        `round ${round} stdout: ${run.stdout}`,
      );
    }
  });

  it("a request landing MID-CHUNK never tears a slice and never maps a later chunk (rho run --workers 2)", () => {
    // tests/threads/cancel-map-midchunk.rho: main publishes chunk 0 and
    // sets the flag before the wait — the request lands while the chunk
    // is in flight. The observation point is each worker's own chunk
    // entry (a fast worker can run its whole slice and finish the chunk
    // before a slow worker's first check — the pool spawn race — so
    // WHICH workers map chunk 0 is the scheduler's business), and the
    // proof holds only what every schedule answers: cells 10..99 keep
    // their sentinel (no worker's chunk-1 check can precede the set),
    // each worker's half of chunk 0 is all-or-nothing (a torn slice is
    // the failure the cooperative law forbids — the kernel is never
    // interrupted mid-slice), the drain ran no kernel, and the protocol
    // ends clean. Three rounds.
    for (let round = 0; round < 3; round++) {
      const run = runCli(["run", "--workers", "2", join(proofsDir, "cancel-map-midchunk.rho")]);
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.match(run.stdout, /cancel=ok mapped=\d+ w0=\d w1=\d/, `round ${round} stdout: ${run.stdout}`);
    }
  });

  it("a request landing BEFORE any work drains the run whole — zero kernels, clean exit (rho run --workers 2)", () => {
    // tests/threads/cancel-map-immediate.rho: main sets the flag before
    // the first publish. Every chunk arrives empty, no output cell is
    // ever touched (all 100 keep the sentinel), the worked counters read
    // 0 and 0, and the shutdown drains a pool that never worked — a
    // cancel that arrives before any work is the run's ordinary end, not
    // a stuck pool. Three rounds.
    for (let round = 0; round < 3; round++) {
      const run = runCli(["run", "--workers", "2", join(proofsDir, "cancel-map-immediate.rho")]);
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(
        run.stdout.includes("cancel=ok prefix=0 w0=0 w1=0"),
        `round ${round} stdout: ${run.stdout}`,
      );
    }
  });

  it("a worker panicking mid-chunk surfaces as a named failure and leaves no worker behind (rho run --workers 2)", () => {
    // tests/threads/cancel-map-panic.rho: the kernel traps at the run's
    // element 3 (a checked zero division), so worker 0 — whose slice the
    // split gives the low half, whatever the scheduler did — writes
    // elements 0..2 and dies before its arrival. The chunk's barrier
    // never rises, and main's watchdog (a budget orders of magnitude past
    // any healthy chunk) is the surfacing: stderr names the state (the
    // mapped prefix and the untouched trap cell — worker 0's fate is
    // fixed, so cells 0..4 are not racy) and traps, the run exits 1, and
    // the exit arriving at all is the no-leak law (a parked worker left
    // behind would hold the process open). Three rounds: every round must
    // answer with the same lines — a wedged run would ride the runCli
    // ceiling out as a killed leg, named.
    for (let round = 0; round < 3; round++) {
      const run = runCli(["run", "--workers", "2", join(proofsDir, "cancel-map-panic.rho")]);
      assert.equal(run.status, 1, `round ${round} must fail, not hang: stdout ${run.stdout} stderr ${run.stderr}`);
      assert.match(
        run.stderr,
        /watchdog: barrier stuck — a worker trapped mid-chunk; at0=1 at3=-1/,
        `round ${round}: the surfaced state must name the mid-chunk evidence: ${run.stderr}`,
      );
      assert.match(
        run.stderr,
        /watchdog: the chunk's arrival barrier never rose/,
        `round ${round}: the trap must name the stuck barrier: ${run.stderr}`,
      );
    }
  });
});

describe("std/parallel: the MPMC queue's cross-thread occupancy law", () => {
  it("main reads the workers' occupancy exactly at gated rendezvous points, and the queueAt handle law holds across two consumption rounds (rho run --workers 2)", () => {
    // tests/threads/queue-occupancy.rho: worker 0 pushes 16 items into a
    // queue whose capacity IS 16 (the fullness park never fires), worker
    // 1 drains them in two gated rounds of 5 and 11. Every reading point
    // is a rendezvous where no party is mid-exchange — the counters are
    // quiescent, so queueLen's snapshot law answers the exact occupancy
    // across threads: after the producer's done flag, 16 through BOTH the
    // free function and the queueAt handle (the consumer still parked on
    // its round gate); after round 1's flag, 11 through the handle and
    // through the consumer's own stored reading; after the consumer's
    // done flag, 0 again through both doors, with the handle's capacity
    // and address riding along — one live queue across both rounds. One
    // producer, one consumer, no reset between the rounds: the FIFO law
    // is exact (each pop must answer the running index — bad stays 0, the
    // i64 sum 120). The gates are signalDone/waitDone pairs — the
    // no-lost-wake handoff, no sleeps. Three rounds: a flaky verdict says
    // so.
    for (let round = 0; round < 3; round++) {
      const run = runCli(["run", "--workers", "2", join(proofsDir, "queue-occupancy.rho")]);
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(
        run.stdout.includes("qocc=true full=16 mid=11 midW=11 drained=0 got=16 bad=0 sum=120"),
        `round ${round} stdout: ${run.stdout}`,
      );
    }
  });
});

describe("std/parallel: the capacity-1 ring's two-worker proof", () => {
  it("push blocks until pop on every item through a one-slot ring (rho run --workers 2)", () => {
    // tests/threads/ring-spsc-cap1.rho: at capacity 1 the producer parks
    // on EVERY push after the first and the consumer on every pop until a
    // push lands — the blocking cycle is the loop's steady state, not an
    // occasional path. 2000 items keep their FIFO order (any lost,
    // doubled or reordered item breaks the out-of-order count) and the
    // exact i64 sum. Three rounds: two thousand parks per round, so a
    // flaky verdict says so.
    for (let round = 0; round < 3; round++) {
      const run = runCli(["run", "--workers", "2", join(proofsDir, "ring-spsc-cap1.rho")]);
      assert.equal(run.status, 0, `round ${round} failed: ${run.stderr}`);
      assert.ok(run.stdout.includes("cap1=true count=2000 sum=1999000"), `round ${round} stdout: ${run.stdout}`);
    }
  });
});
