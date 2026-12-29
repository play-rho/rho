import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * Bounds-check elision edges the main suite never walks: a proven counting
 * loop whose body contains a NESTED `while` (the elision walk must descend
 * the inner loop's condition and body through its `while` arm), and the
 * write-count refusal (a length local written twice must never carry the
 * proof). Names are inspected in the IR the pass actually rewrites.
 */

/** Every runtime call name in the function, through nesting. */
function callsOf(fn: { body: unknown[] }): string[] {
  const out: string[] = [];
  const walk = (instrs: any[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call") out.push(instr.func);
      else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  walk(fn.body);
  return out;
}

async function runMain(source: string): Promise<{ value: unknown; liveObjects: number }> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => `${d.code}: ${d.message}`)));
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const value = (instance.exports["main"] as () => unknown)();
  const liveObjects = (instance.exports["__rho_live_objects"] as () => number)();
  return { value, liveObjects };
}

describe("bounds-check elision edges", () => {
  it("a proven loop with a nested scalar while still elides, through the while arm", async () => {
    // The elision walk descends the inner loop's condition and body through
    // its `while` arm: the inner scalar loop does not break the counting
    // proof, and the access inside it renames. The array builds through the
    // fill constructor — the pre-loop `push` spelling keeps its check today
    // (the refusing twin below): the snapshot-bound stability window sweeps
    // the whole entry block between the bound's def and the loop, and the
    // header-writing pushes ride inside it (the documented snapshot-bound
    // residue — the window is conservative, never wrong).
    const src = `
      fn main() -> i32 {
        let a: Array[i32] = Array.new(3, 5);
        let mut sum = 0;
        for i in 0..a.len() {
          let mut j = 0;
          while j < 2 {
            sum += a.get(i);
            j += 1;
          }
        }
        sum
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
    const names = callsOf(result.ir!.funcs.find((fn) => fn.name === "main")!);
    assert.ok(names.includes("rho_array_get_unchecked_b"), `get elided: ${names.join(",")}`);
    assert.ok(!names.includes("rho_array_get") && !names.includes("rho_array_get_b"), "no checked get left");
    // The nested loop must not have broken the proof: the values are exact.
    const { value, liveObjects } = await runMain(src);
    assert.equal(value, 30); // (5 + 5 + 5) * 2
    assert.equal(liveObjects, 0);
  });

  it("header-writing calls before the loop keep the check (the snapshot-bound window)", async () => {
    // The same nested shape with the pushes spelling: the loop's bound is
    // the len snapshot's carrier, whose def block holds the pushes too, so
    // the stability window (conservatively) includes them and keeps the
    // check. The refusal is the window being wide, never the proof being
    // wrong — the values are exact on the heap path.
    const src = `
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(10);
        a.push(20);
        a.push(30);
        let mut sum = 0;
        for i in 0..a.len() {
          let mut j = 0;
          while j < 2 {
            sum += a.get(i);
            j += 1;
          }
        }
        sum
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
    const names = callsOf(result.ir!.funcs.find((fn) => fn.name === "main")!);
    assert.ok(!names.some((c) => c.includes("_unchecked")), `nothing elided: ${names.join(",")}`);
    const { value, liveObjects } = await runMain(src);
    assert.equal(value, 120); // (10 + 20 + 30) * 2
    assert.equal(liveObjects, 0);
  });

  it("a length local written again after the loop still carries the proof", async () => {
    // The write-once refusal was an artifact of slot-imprecise reasoning:
    // on the form, the loop condition's bound IS the len load's value, so
    // a later assignment to the local writes a different value and the
    // proof holds. The loop is branchy (the `if` arm), so the vectorizer
    // declines it and the elision is the observable rename. A write that
    // makes the loop-entry value NOT the len load still refuses — the
    // merging twin below.
    const src = `
      fn main() -> i32 {
        let a: Array[i32] = Array.new(2, 7);
        let mut n = a.len();
        let mut sum = 0;
        for i in 0..n {
          if a.get(i) > 1 {
            sum += a.get(i);
          }
        }
        n = 0;
        sum
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
    const names = callsOf(result.ir!.funcs.find((fn) => fn.name === "main")!);
    assert.ok(names.includes("rho_array_get_unchecked_b"), `get elided: ${names.join(",")}`);
    const { value, liveObjects } = await runMain(src);
    assert.equal(value, 14);
    assert.equal(liveObjects, 0);
  });

  it("a length local whose entry value is a merge never carries the proof", async () => {
    // The refusal the write-once rule was chasing: a loop bound whose entry
    // value is NOT provably the receiver's length — here a merge of the len
    // load and a constant — keeps every check. The values are exact.
    const src = `
      fn main() -> i32 {
        let a: Array[i32] = Array.new(2, 7);
        let mut n = a.len();
        let c = 1;
        if c > 0 {
          n = 1;
        }
        let mut sum = 0;
        for i in 0..n {
          if a.get(i) > 1 {
            sum += a.get(i);
          }
        }
        sum
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
    const names = callsOf(result.ir!.funcs.find((fn) => fn.name === "main")!);
    assert.ok(!names.some((c) => c.includes("_unchecked")), `nothing elided: ${names.join(",")}`);
    const { value, liveObjects } = await runMain(src);
    assert.equal(value, 7);
    assert.equal(liveObjects, 0);
  });

  it("a length local written once before the loop still carries the proof", async () => {
    // The branchy loop body (the `if` arm) declines the vectorizer, so the
    // elision rename is the observable; the plain-body twin of this shape
    // rides the vectorizer's own window spelling (its sum loop pins it).
    const src = `
      fn main() -> i32 {
        let a: Array[i32] = Array.new(2, 7);
        let n = a.len();
        let mut sum = 0;
        for i in 0..n {
          if a.get(i) > 1 {
            sum += a.get(i);
          }
        }
        sum
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
    const names = callsOf(result.ir!.funcs.find((fn) => fn.name === "main")!);
    assert.ok(names.includes("rho_array_get_unchecked_b"), `get elided: ${names.join(",")}`);
    const { value } = await runMain(src);
    assert.equal(value, 14);
  });
});
