// the async unit: std/future — the timeout race's decision laws under a
// scripted delivery host. The unit's own discoverable leg: the pins moved
// here from the host-device media file, whose groups are unrelated to the
// async surface, so `std/future` answers by its own file the way every
// other std unit does. The shared drivers live in tools/std-test-shared.mjs.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  compileProject,
  instantiateRho,
  rhoClockGroupFor,
} from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { gatedDescribe, testsDir } from "./std-test-shared.mjs";

//
// std/future: the timeout race's decision laws under a scripted delivery
// host (future_api.rho) — the operation's Ok wins over the clock's span
// (both turns queued for the same host turn, the operation's first), the
// clock wins a held operation, the operation's Err maps to TimedOut under
// a span only the delivery could beat, the losing delivery's turn is a
// no-op (the decided flag: the late answer prints nothing), and the Timed
// face is plain data both variants match. The clock's async member is
// scripted by the span (short delivers on the next turn, long holds), so
// every decision is a scripted turn order, never a wall reading — the
// spans the driver names are the script, and no timer outlives the run.
gatedDescribe("std/future", () => {
  it("runs the timeout race's decision laws under a scripted delivery host, leak-free", async () => {
    const source = readFileSync(join(testsDir, "future_api.rho"), "utf8");
    const project = compileProject(source, {
      path: join(testsDir, "future_api.rho"),
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    assert.equal(project.result.ok, true, "compile failed");
    assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
    // The string crossing: rho strings cross as (len, bytes) over the abi
    // allocator — the recorded net's helpers in tools/example-harness.mjs,
    // verbatim.
    let instanceRef = null;
    const readString = (ptr) => {
      const view = new DataView(instanceRef.exports.memory.buffer);
      const len = view.getUint32(ptr + 12, true);
      return new TextDecoder().decode(new Uint8Array(instanceRef.exports.memory.buffer, ptr + 24, len));
    };
    const writeString = (text) => {
      const bytes = new TextEncoder().encode(text);
      const ptr = instanceRef.exports.rho_abi_alloc(bytes.length, 1);
      new DataView(instanceRef.exports.memory.buffer).setUint32(ptr + 12, bytes.length, true);
      new Uint8Array(instanceRef.exports.memory.buffer, ptr + 24, bytes.length).set(bytes);
      return ptr;
    };
    // The scripted operation per tag: a fast Ok, a held nothing, a fast
    // Err, and a late Ok (a real timer — the one turn the microtask queue
    // cannot order against itself). The held tickets join the end-of-run
    // sweep: every race has decided by then, and the decided flag makes
    // the settling a no-op.
    const opHeld = [];
    const clockHeld = [];
    const op = {
      op: (tagPtr, _ticket, resolve) => {
        const tag = readString(tagPtr);
        if (tag === "op-fast") queueMicrotask(() => resolve(1, writeString("fast")));
        else if (tag === "op-err") queueMicrotask(() => resolve(0));
        else if (tag === "late") setTimeout(() => resolve(1, writeString("slow")), 25);
        else opHeld.push(resolve);
      },
    };
    // The scripted clock: the span IS the script — a short span delivers
    // its Ok on the next turn, a long one holds for the sweep. The group
    // rides rhoClockGroupFor (the qualification law: an extern declared in
    // an imported unit arrives under the qualified field, future.sleepMs
    // here) with the async member overridden in place — the sync pair the
    // module declares stays the default table's.
    const clockGroup = { ...(rhoClockGroupFor(project.result.wasm)?.rho_clock ?? {}) };
    for (const key of Object.keys(clockGroup)) {
      if (key === "sleepMs" || key.endsWith(".sleepMs")) {
        clockGroup[key] = (ms, _ticket, resolve) => {
          if (typeof resolve !== "function") return 0;
          if (ms >= 1000) clockHeld.push(resolve);
          else queueMicrotask(() => resolve(1));
          return 0;
        };
      }
    }
    const stdout = { text: "" };
    const instance = await instantiateRho(
      project.result.wasm.slice(),
      (chunk, fd) => {
        if (fd === 1) stdout.text += chunk;
      },
      undefined,
      { imports: { rho_clock: clockGroup, rho_future_op: op }, asyncHosts: true },
    );
    instanceRef = instance;
    const rc = instance.exports.main();
    // The turns: the microtask deliveries land on the first turns, the
    // late one near 25ms; then the sweep settles every held ticket and one
    // more turn lands it — the example harness's end-of-run law.
    for (let turn = 0; turn < 50; turn++) {
      await new Promise((r) => setTimeout(r, 5));
      if (instance.exports.__rho_live_objects() === 0 && turn >= 6) break;
    }
    for (const resolve of opHeld) resolve(0);
    for (const resolve of clockHeld) resolve(0);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(rc === undefined ? 0 : rc, 0, "main answers 0");
    assert.equal(instance.exports.__rho_live_objects(), 0, "the race must leak nothing");
    // The Timed face's lines print while main runs (they are synchronous);
    // the races' outcome lines print on the deliveries' turns, in the queue
    // order the races were started.
    assert.equal(stdout.text, [
      "ran hello",
      "timed out",
      "op-fast: ran fast",
      "held: timed out",
      "op-err: timed out",
      "late: timed out",
      "",
    ].join("\n"));
  });
});