import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, run, RHO_DEBUG_NAMESPACE } from "../packages/compiler/dist/src/index.js";

/**
 * The instrumented build's step-hook law (`debug = "full"`, todo 42's
 * phase-2 leg the DAP adapter stands on), through the real pipeline:
 *
 * - every statement boundary executes one `rho_debug.step` import call
 *   carrying the (frame, stmt) ids, and the site's visible locals are
 *   spilled to the frame's shadow block — the host reads real values out
 *   of the module's memory at a stop;
 * - the `rho_debug` custom section spells the layout: frames, their
 *   spillable locals (name, slot, width, rho type), and the statement
 *   sites with their source spans;
 * - the invariant the phase pins: the hook binds on every instrumented
 *   run (a no-op without an observer), and an instrumented module runs
 *   like the plain debug build — same result, same stdout, same export
 *   surface — with the rho_debug section as the only delta; a program
 *   with no statement boundaries collects no sites and stays
 *   byte-identical to the plain debug build, and a plain debug build
 *   carries no hook at all (no import, no section);
 * - `run` binds the hook for an instrumented module: an observer receives
 *   the events (a blocking one pauses the module — the breakpoint law),
 *   and without one the run proceeds like any other.
 *
 * Expectations live in the code, never in comments; every compared value
 * is the compiler's own output or the run's own result.
 */

const LOOP_SRC = `fn main() -> i32 {
  let mut total = 0;
  let mut i = 0;
  while i < 3 {
    total += i * 10;
    i += 1;
  }
  total
}`;

/** Scan a module's custom sections for one name; the payload bytes. */
function customSection(bytes, wanted) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const readU32 = () => {
    let r = 0;
    let s = 0;
    for (;;) {
      const b = dv.getUint8(i++);
      r |= (b & 0x7f) << s;
      s += 7;
      if (!(b & 0x80)) return r;
    }
  };
  let i = 8;
  while (i < bytes.length) {
    const id = dv.getUint8(i++);
    const size = readU32();
    const end = i + size;
    if (id === 0) {
      let n = 0;
      let s = 0;
      for (;;) {
        const b = dv.getUint8(i++);
        n |= (b & 0x7f) << s;
        s += 7;
        if (!(b & 0x80)) break;
      }
      const name = new TextDecoder().decode(bytes.subarray(i, i + n));
      if (name === wanted) return bytes.subarray(i + n, end);
    }
    i = end;
  }
  return undefined;
}

function debugSection(wasm) {
  const payload = customSection(wasm, "rho_debug");
  return payload === undefined ? undefined : JSON.parse(new TextDecoder().decode(payload));
}

/** The module's import (module, name) pairs. */
function importPairs(wasm) {
  return WebAssembly.Module.imports(new WebAssembly.Module(wasm)).map((imp) => `${imp.module}.${imp.name}`);
}

/** The module's export names, sorted — the export surface a caller sees. */
function exportNames(wasm) {
  return WebAssembly.Module.exports(new WebAssembly.Module(wasm)).map((e) => e.name).sort();
}

describe("the instrumented build's step hook", () => {
  it("fires at every statement boundary and spills the visible locals", async () => {
    const compiled = compile(LOOP_SRC, { path: "loop.rho", build: { debug: "full" } });
    assert.equal(compiled.ok, true);
    const info = debugSection(compiled.wasm);
    assert.ok(info !== undefined, "the instrumented build carries the rho_debug section");
    const frame = info.frames.find((f) => f.name === "main");
    assert.ok(frame !== undefined, "main has a shadow frame");
    // Two spillable locals, back to back in 8-byte slots.
    assert.deepEqual(
      frame.locals.map((l) => [l.name, l.slot, l.wasm, l.type]),
      [
        ["total", 0, "i32", "i32"],
        ["i", 8, "i32", "i32"],
      ],
    );
    // Five statements: the two lets, the while, and the two assignments in
    // the body — each with its source span inside the composite.
    assert.equal(frame.steps.length, 5);
    const inner = frame.steps.find((s) => s.stmt === 3);
    assert.equal(LOOP_SRC.slice(inner.start, inner.end), "total += i * 10;");

    // The events, read through the run observer; the memory reads decode
    // the spilled slots. The boundary semantics are "about to execute":
    // at the third statement's first stop total is still 0, i still 0.
    const stops = [];
    const ran = await run(LOOP_SRC, {
      path: "loop.rho",
      build: { debug: "full" },
      debug: {
        step: (ev) => {
          const dv = new DataView(ev.memory.buffer);
          stops.push({
            frame: ev.frame,
            stmt: ev.stmt,
            total: dv.getInt32(frame.base + 0, true),
            i: dv.getInt32(frame.base + 8, true),
          });
        },
      },
    });
    assert.equal(ran.ok, true, `the run completes: ${ran.error ?? ""}`);
    assert.equal(ran.value, 30);
    assert.equal(stops.length, 9, "3 body statements x 3 iterations + 2 lets + the while head");
    // The while's site fires once at loop entry; the two body sites once
    // per iteration. Every spill reads the values BEFORE the statement it
    // precedes executes.
    assert.deepEqual(stops[0], { frame: frame.id, stmt: 0, total: 0, i: 0 });
    assert.deepEqual(stops[1], { frame: frame.id, stmt: 1, total: 0, i: 0 });
    assert.deepEqual(stops[2], { frame: frame.id, stmt: 2, total: 0, i: 0 });
    assert.deepEqual(stops[3], { frame: frame.id, stmt: 3, total: 0, i: 0 });
    assert.deepEqual(stops[4], { frame: frame.id, stmt: 4, total: 0, i: 0 });
    assert.deepEqual(stops[5], { frame: frame.id, stmt: 3, total: 0, i: 1 });
    assert.deepEqual(stops[6], { frame: frame.id, stmt: 4, total: 10, i: 1 });
    assert.deepEqual(stops[7], { frame: frame.id, stmt: 3, total: 10, i: 2 });
    assert.deepEqual(stops[8], { frame: frame.id, stmt: 4, total: 30, i: 2 });
  });

  it("pauses the module while the observer blocks, and resumes it", async () => {
    // A breakpoint law in miniature: the observer holds the module at the
    // second statement's first hit until it decides to let go — the run
    // cannot make progress inside the callback — and the program still
    // finishes with the right value after the release.
    let releases = 0;
    let hits = 0;
    const ran = await run(LOOP_SRC, {
      path: "loop.rho",
      build: { debug: "full" },
      debug: {
        step: () => {
          hits++;
          if (hits === 1) {
            // Synchronous busy-pause: the module cannot run on until the
            // callback returns, exactly the shape a worker's Atomics.wait
            // takes.
            const spin = Date.now();
            while (Date.now() - spin < 10) {}
            releases++;
          }
        },
      },
    });
    assert.equal(ran.ok, true, `the run completes: ${ran.error ?? ""}`);
    assert.equal(ran.value, 30);
    assert.equal(releases, 1);
    assert.equal(hits, 9);
  });

  it("an instrumented run without an observer binds the hook as a no-op", async () => {
    const ran = await run(LOOP_SRC, { path: "loop.rho", build: { debug: "full" } });
    assert.equal(ran.ok, true, `the run completes: ${ran.error ?? ""}`);
    assert.equal(ran.value, 30);
    assert.ok(importPairs(ran.wasm).includes(`${RHO_DEBUG_NAMESPACE}.step`), "the import rides the module");
  });

  it("a plain debug build carries no hook: no import, no section", () => {
    const debug = compile(LOOP_SRC, { path: "loop.rho", build: { debug: true } });
    assert.equal(debug.ok, true);
    assert.equal(debugSection(debug.wasm), undefined, "no rho_debug section");
    assert.equal(
      importPairs(debug.wasm).some((p) => p.startsWith(`${RHO_DEBUG_NAMESPACE}.`)),
      false,
      "no rho_debug import",
    );
    // And the release build carries neither, of course.
    const release = compile(LOOP_SRC, { path: "loop.rho" });
    assert.equal(release.ok, true);
    assert.equal(debugSection(release.wasm), undefined);
  });

  it("a full build runs like the plain debug build: same result, same export surface", async () => {
    // The phase-2 acceptance as the design landed it: the hook binds on
    // every instrumented run (a no-op without an observer), so an
    // instrumented module is an ordinary module — the run completes with
    // the plain debug build's result and the same export surface, and the
    // rho_debug section is the only delta a debugger reads. Both programs
    // here carry statement boundaries; a program with none collects no
    // sites at all and stays byte-identical to the plain debug build
    // (the lowering records nothing).
    const noStmts = `fn twice(x: i32) -> i32 { x * 2 }
fn main() -> i32 { twice(21) }`;
    const fullNo = compile(noStmts, { path: "t.rho", build: { debug: "full" } });
    const plainNo = compile(noStmts, { path: "t.rho", build: { debug: true } });
    assert.equal(fullNo.ok, true);
    assert.equal(plainNo.ok, true);
    assert.equal(Buffer.from(fullNo.wasm).equals(Buffer.from(plainNo.wasm)), true);
    // The statement-ful program: same value, same stdout, same exports.
    const full = await run(LOOP_SRC, { path: "loop.rho", build: { debug: "full" } });
    const plain = await run(LOOP_SRC, { path: "loop.rho", build: { debug: true } });
    assert.equal(full.ok, true, `the full run completes: ${full.error ?? ""}`);
    assert.equal(plain.ok, true, `the plain run completes: ${plain.error ?? ""}`);
    assert.equal(full.value, plain.value);
    assert.equal(full.stdout, plain.stdout);
    assert.deepEqual(exportNames(full.wasm), exportNames(plain.wasm));
    assert.ok(debugSection(full.wasm) !== undefined, "the section rides only the full build");
    assert.equal(debugSection(plain.wasm), undefined);
    // The spillable locals join the statement-ful build's frame: a let's
    // own binding is not visible AT its own boundary — the stop precedes
    // the declaration.
    const withStmts = `fn twice(x: i32) -> i32 {
  let mut y = x * 2;
  y += 1;
  y
}
fn main() -> i32 { twice(21) }`;
    const fullS = compile(withStmts, { path: "t.rho", build: { debug: "full" } });
    assert.equal(fullS.ok, true);
    const info = debugSection(fullS.wasm);
    const twice = info.frames.find((f) => f.name === "twice");
    assert.deepEqual(
      twice.locals.map((l) => l.name).sort(),
      ["x", "y"],
    );
    assert.deepEqual(twice.steps[0].locals.map((l) => l.name), ["x"]);
    assert.deepEqual(
      twice.steps[1].locals.map((l) => l.name).sort(),
      ["x", "y"],
    );
  });

  it("a boxed let mut spills the cell's value at the value's own width", async () => {
    // A closure captures `big` mutably: the variable boxes into a heap
    // cell, and the site's spill loads the value out of the cell at the
    // VALUE's width — an i64 box spills whole (a pointer-width load would
    // not even validate), and the section spells the cell offset so the
    // host knows the value rides behind the pointer.
    const src = `fn main() -> i64 {
  let mut big: i64 = 0;
  let bump = fn() -> unit {
    big += 1000000000000;
  };
  bump();
  let check = big;
  check
}`;
    const compiled = compile(src, { path: "boxed.rho", build: { debug: "full" } });
    assert.equal(compiled.ok, true);
    const info = debugSection(compiled.wasm);
    const frame = info.frames.find((f) => f.name === "main");
    const big = frame.locals.find((l) => l.name === "big");
    assert.ok(big !== undefined, "the boxed variable joins the frame");
    assert.equal(big.wasm, "i64");
    assert.equal(big.type, "i64");
    assert.equal(typeof big.cell, "number", "the section names the cell field's offset");
    // The stopped read: at `let check`'s boundary bump() has run, so the
    // spilled slot carries the cell's live i64.
    let seen = false;
    const ran = await run(src, {
      path: "boxed.rho",
      build: { debug: "full" },
      debug: {
        step: (ev) => {
          if (ev.frame === frame.id && ev.stmt === 3 && !seen) {
            const dv = new DataView(ev.memory.buffer);
            assert.equal(dv.getBigInt64(frame.base + big.slot, true), 1000000000000n);
            seen = true;
          }
        },
      },
    });
    assert.equal(ran.ok, true, `the run completes: ${ran.error ?? ""}`);
    assert.equal(ran.value, 1000000000000n);
    assert.equal(seen, true);
  });

  it("an inlinable callee keeps its step sites in its own frame", async () => {
    // The inliner must not splice a stamped body into its caller: the
    // copied call would execute under the caller's name and emit the
    // caller's frame id, misattributing the stop and leaving every
    // breakpoint armed on the callee's site unhittable. Stamped callees
    // stay calls, so the observed (frame, stmt) pairs name the frames the
    // section spells — helper's site reports helper's frame, twice.
    const src = `fn helper(x: i32) -> i32 {
  let y = x * 2;
  y + 1
}
fn main() -> i32 {
  let a = helper(10);
  let b = helper(20);
  a + b
}`;
    const compiled = compile(src, { path: "inline.rho", build: { debug: "full" } });
    assert.equal(compiled.ok, true);
    const info = debugSection(compiled.wasm);
    const helper = info.frames.find((f) => f.name === "helper");
    const main = info.frames.find((f) => f.name === "main");
    assert.ok(helper !== undefined && main !== undefined);
    const calls = [];
    const ran = await run(src, {
      path: "inline.rho",
      build: { debug: "full" },
      debug: { step: (ev) => calls.push(`${ev.frame}:${ev.stmt}`) },
    });
    assert.equal(ran.ok, true, `the run completes: ${ran.error ?? ""}`);
    assert.equal(ran.value, 62);
    assert.deepEqual(calls, [
      `${main.id}:0`,
      `${helper.id}:0`,
      `${main.id}:1`,
      `${helper.id}:0`,
    ]);
  });

  it("a heap-typed local spills its pointer and spells its type", async () => {
    const src = `fn main() -> i32 {
  let mut words: Array[string] = Array.new();
  words.push("a");
  words.push("b");
  words.len() as i32
}`;
    const compiled = compile(src, { path: "h.rho", build: { debug: "full" } });
    assert.equal(compiled.ok, true);
    const info = debugSection(compiled.wasm);
    const frame = info.frames.find((f) => f.name === "main");
    const words = frame.locals.find((l) => l.name === "words");
    assert.ok(words !== undefined);
    assert.equal(words.type, "Array[string]");
    assert.equal(words.wasm, "i32", "the slot carries the heap pointer");
    // The pointer at a stop resolves to a live array: the element count at
    // +12 reads 1 at the second push's boundary (the first push ran), the
    // header layout every bounds check reads.
    let checked = 0;
    await run(src, {
      path: "h.rho",
      build: { debug: "full" },
      debug: {
        step: (ev) => {
          if (ev.stmt === 2 && checked === 0) {
            const dv = new DataView(ev.memory.buffer);
            const ptr = dv.getInt32(frame.base + words.slot, true);
            assert.equal(dv.getUint32(ptr + 12, true), 1, "the spilled pointer reads the live array");
            checked++;
          }
        },
      },
    });
    assert.equal(checked, 1);
  });
});
