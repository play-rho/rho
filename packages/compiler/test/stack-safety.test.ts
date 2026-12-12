import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, inlineFunctions, lowerModule } from "../src/index.js";
import { IrFunc, IrInstr, IrModule } from "../src/ir.js";

/**
 * Stack- and engine-limit safety pins for compiler passes whose inputs grow
 * with user program size. Two of the four defects this file pins threw real
 * engine errors on the pre-fix build; the comments record those observations
 * (machine: Apple Silicon mac, node v24, default stack) since a test cannot
 * always reproduce a crash and a fix in one commit.
 */

// A compiled module with a `main` imports `proc_exit` for its generated
// `_start` wrapper; these tests call `main` directly, so the shim never runs.
const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runMain(source: string, build?: { initialPages?: number }): Promise<{ value: number | bigint; liveObjects: number }> {
  const compiled = compile(source, build !== undefined ? { build } : undefined);
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  const { instance } = await WebAssembly.instantiate(compiled.wasm.slice(), IMPORTS);
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  return { value, liveObjects: live() };
}

/** Max nesting depth of if/while/blockScope lists, counted iteratively. */
function nestingDepth(body: IrInstr[]): number {
  let max = 0;
  const stack: { instrs: IrInstr[]; depth: number }[] = [{ instrs: body, depth: 0 }];
  while (stack.length > 0) {
    const frame = stack.pop()!;
    for (const instr of frame.instrs) {
      const depth = frame.depth + 1;
      if (depth > max) max = depth;
      if (instr.k === "if") {
        stack.push({ instrs: instr.then, depth }, { instrs: instr.else, depth });
      } else if (instr.k === "while") {
        stack.push({ instrs: instr.condInstrs, depth }, { instrs: instr.body, depth });
      } else if (instr.k === "blockScope") {
        stack.push({ instrs: instr.body, depth });
      }
    }
  }
  return max;
}

/** Every remaining `call` targeting `name`, counted iteratively. */
function countCalls(body: IrInstr[], name: string): number {
  let n = 0;
  const stack: IrInstr[][] = [body];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      if (instr.k === "call" && instr.func === name) n++;
      if (instr.k === "if") stack.push(instr.then, instr.else);
      else if (instr.k === "while") stack.push(instr.condInstrs, instr.body);
      else if (instr.k === "blockScope") stack.push(instr.body);
    }
  }
  return n;
}

describe("inline: deep instruction trees", () => {
  it("rewrites a call site at the bottom of a 60000-deep nesting without overflowing", async () => {
    // transformList used to recurse one JS frame per nesting level; lowered
    // match arms nest one `if` per arm, so the recursion depth grew with the
    // arm count and overflowed past ~8000 nested ifs (observed manually on
    // this machine: a 10000-arm match threw RangeError: Maximum call stack
    // size exceeded with frames of transformList; 2026-12-13). rc.ts's
    // RcInserter.walk and the emitter's emitList were rewritten the same way
    // for the same reason. The other passes that bound how deep a SOURCE
    // program may nest (the checker's visitors and bounds-check elision)
    // have their own limits, so this test builds the deep IR directly and
    // exercises inlineFunctions in isolation, where the inliner's own stack
    // safety is the only thing under test.
    const checked = check(`
      fn helper(a: i32) -> i32 { return a + 1; }
      fn main() -> i32 { return helper(41); }
    `);
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    const module: IrModule = lowerModule(checked);
    const main = module.funcs.find((f: IrFunc) => f.name === "main")!;
    assert.ok(main, "main must lower");
    const cond = main.locals.find((l) => l.wasm === "i32")!;

    // Wrap main's body 60000 levels deep, cycling all three nested-list
    // instruction kinds so every frame/job kind of the walk runs at depth.
    let body = main.body;
    for (let i = 0; i < 60000; i++) {
      const kind = i % 3;
      if (kind === 0) {
        body = [{ k: "blockScope", body }];
      } else if (kind === 1) {
        body = [{ k: "if", cond: cond.index, then: body, else: [] }];
      } else {
        body = [{ k: "while", condInstrs: [], cond: cond.index, body }];
      }
    }
    const wrapped = body;
    const preDepth = nestingDepth(wrapped);
    assert.ok(preDepth >= 60000, `test setup: wrapping must reach depth 60000, got ${preDepth}`);

    main.body = wrapped;
    const result = inlineFunctions(module);
    assert.equal(result.sites, 1, "the helper call site must inline");
    assert.equal(countCalls(main.body, "helper"), 0, "no call to helper may survive");
    const postDepth = nestingDepth(main.body);
    assert.ok(
      postDepth >= 60000,
      `inlining must preserve the nesting depth, got ${postDepth}`,
    );
  });
});

describe("lowerer: string pool", () => {
  it("compiles and runs a 200KB string literal", async () => {
    // addString used to append a literal's bytes with one spread call
    // `poolBytes.push(...immortal)`; the spread passes every byte as a call
    // argument, and V8 throws once the argument frame exceeds the machine
    // stack (observed on the pre-fix build: a 200KB literal threw
    // `RangeError: Maximum call stack size exceeded`, and 1MB/5MB literals
    // threw the same way; 2026-12-13). The chunked copy keeps every push
    // call's argument count bounded regardless of literal size.
    const len = 200_000;
    // The default build starts linear memory at one 64KiB page, and a static
    // data segment must fit the INITIAL memory to load — a pre-existing
    // emitter limitation independent of this fix (a pool this size could
    // never be reached before, because the spread push crashed first). Give
    // the module enough initial pages to hold the pool.
    const { value, liveObjects } = await runMain(
      `
      fn main() -> i32 {
        let s = "${"x".repeat(len)}";
        s.len()
      }
      `,
      { initialPages: 16 },
    );
    assert.equal(value, len);
    assert.equal(liveObjects, 0);
  });
});

describe("checker: duplicate struct fields keep first-occurrence matching", () => {
  // A struct declaration with two fields of one name is an error, but the
  // compiler recovers and lays the def out with BOTH fields; every field
  // lookup by name must keep matching the FIRST declaration (the pre-memo
  // code scanned the array with `find`/`some`, which return the first hit,
  // and the lazy name->index memo deliberately stores the first occurrence
  // for the same reason).
  it("a literal field unifies against the first declared duplicate", () => {
    const res = check(`
      struct D { v: i32, v: string }
      fn main() -> i32 {
        let d = D { v: 5 };
        d.v
      }
    `);
    const messages = res.diagnostics.map((d) => d.message);
    assert.ok(
      messages.includes("duplicate field 'v' in struct 'D'"),
      `expected the declaration duplicate error, got: ${JSON.stringify(messages)}`,
    );
    assert.equal(
      messages.length,
      1,
      `the literal's 'v' must bind to the first (i32) field with no further errors, got: ${JSON.stringify(messages)}`,
    );
  });

  it("a literal field of the wrong type reports the first duplicate's type", () => {
    const res = check(`
      struct D { v: i32, v: string }
      fn main() -> i32 {
        let d = D { v: "x" };
        0
      }
    `);
    const messages = res.diagnostics.map((d) => d.message);
    assert.ok(
      messages.includes("duplicate field 'v' in struct 'D'"),
      `expected the declaration duplicate error, got: ${JSON.stringify(messages)}`,
    );
    assert.ok(
      messages.some((m) => m.includes("field 'v'") && m.includes("expected 'i32'")),
      `expected a unify error against the first field's i32, got: ${JSON.stringify(messages)}`,
    );
  });

  it("a generic literal's inference reads the first declared duplicate", () => {
    const res = check(`
      struct G[T] { f: T, f: T }
      fn main() -> i32 {
        let g = G { f: 7 };
        g.f
      }
    `);
    const messages = res.diagnostics.map((d) => d.message);
    assert.ok(
      messages.includes("duplicate field 'f' in struct 'G'"),
      `expected the declaration duplicate error, got: ${JSON.stringify(messages)}`,
    );
    assert.equal(
      messages.length,
      1,
      `inference must bind T from the first field (i32) with no further errors, got: ${JSON.stringify(messages)}`,
    );
  });
});
