import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrInstr, IrModule } from "../src/ir.js";

/**
 * The unroll rewrites' control-flow edges (the covwave9 lane): the shapes
 * where a copy's control would cross another copy's work, each pinned
 * value-exact across the opt levels and leak-free, with the trap-parity law
 * the rewrites must preserve.
 *
 * - **The early return inside a constant-trip body.** The full unroll
 *   duplicates the body; a conditional `return` in a copy must return from
 *   the FUNCTION, not fall into the next copy's work. The pin runs both
 *   faces — the early-return trip and the full-trip one — at every level.
 * - **The break that guards a would-be trap.** A trip-4 loop over a
 *   length-3 array whose break fires at the last trip: under the rewrite
 *   the final copy's `get` must stay behind its break guard, or speed would
 *   trap where none returns. The shape refuses the full unroll (the body
 *   guard) and keeps its loop; the value parity is the refusal's substance.
 * - **The continue crossing a constant trip with side effects.** An odd
 *   trip (7) whose body prints and skips: whether the rewrite keeps the
 *   loop (the continue's duplicated step refuses the copies) or unrolls it,
 *   the printed sequence must be byte-identical at every level.
 * - **The remainder tail with side effects.** The counting rewrite's
 *   spelling is prelude + group + verbatim tail; a runtime-bound loop of 7
 *   (2x group + 3-iteration tail) whose body prints pins the tail's side
 *   effects to the oracle's bytes — the tail is where a remainder bug would
 *   live.
 *
 * The trap-parity faces compare the trap's class (the error message's
 * leading text, stripped of the engine's location suffix a legitimate
 * inline may move) and the pre-trap stdout byte for byte.
 */

/** `while` nodes in the module (the loop-survival faces). */
function whileCount(ir: IrModule): number {
  let n = 0;
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "while") {
        n++;
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  for (const fn of ir.funcs) walk(fn.body);
  return n;
}

async function runMain(source: string, opt: "none" | "size" | "speed"): Promise<{ value: unknown; printed: string[] }> {
  const result = compile(source, { opt });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
  assert.ok(result.rcVerify?.ok, "RC balance must verify");
  const parts: string[] = [];
  const instance = await instantiateRho(result.wasm!.slice(), (t) => {
    parts.push(t);
  });
  const value = (instance.exports["main"] as () => unknown)();
  assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "leaked objects");
  return { value, printed: parts };
}

describe("unroll-control: the early return inside a constant-trip body", () => {
  it("a copy's return leaves the function on both faces, at every level", async () => {
    // findNeg(a) returns from the i == 2 copy (the -3 cell); findNeg(b)
    // runs all four trips and answers the trailing relay. A rewrite that
    // let the copy's return fall through into the next copy's reads would
    // double-count or misrelay.
    const src = `fn findNeg(a: Array[i32]) -> i32 {
  let mut i = 0;
  while i < 4 {
    if a.get(i) < 0 { return -(10 + i); }
    i += 1;
  }
  99
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(1); a.push(2); a.push(-3); a.push(4);
  let mut b: Array[i32] = Array.new();
  b.push(1); b.push(2); b.push(3); b.push(4);
  findNeg(a) * 1000 + findNeg(b)
}
`;
    const faces: { value: unknown }[] = [];
    for (const opt of ["none", "size", "speed"] as const) {
      faces.push(await runMain(src, opt));
    }
    assert.equal(faces[0]!.value, -11901, `the oracle face: ${faces[0]!.value}`);
    assert.equal(faces[1]!.value, faces[0]!.value, `size diverged: ${JSON.stringify(faces)}`);
    assert.equal(faces[2]!.value, faces[0]!.value, `speed diverged: ${JSON.stringify(faces)}`);
  });
});

describe("unroll-control: the break that guards a would-be trap", () => {
  it("the last copy's read stays behind its break at every level (no moved trap)", async () => {
    // Trip 4 over a length-3 array with the break at i == 3: every read
    // stays in range (1, 2, 3) and the run returns 123. A rewrite that let
    // the final copy's `a.get(3)` run before its break guard would trap
    // under speed where none returns — the parity face.
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(1); a.push(2); a.push(3);
  let mut s = 0;
  let mut i = 0;
  while i < 4 {
    if i == 3 { break; }
    s = s * 10 + a.get(i);
    i += 1;
  }
  s
}
`;
    const faces: { value: unknown }[] = [];
    for (const opt of ["none", "size", "speed"] as const) {
      faces.push(await runMain(src, opt));
    }
    assert.equal(faces[0]!.value, 123, `the oracle face: ${faces[0]!.value}`);
    assert.equal(faces[1]!.value, faces[0]!.value, `size diverged: ${JSON.stringify(faces)}`);
    assert.equal(faces[2]!.value, faces[0]!.value, `speed diverged: ${JSON.stringify(faces)}`);
    // The body guard refuses the full unroll: the loop survives as a loop,
    // which is why the strength register rides its site.
    assert.equal(whileCount(compile(src, { opt: "speed" }).ir!), 1, "the break keeps the loop whole");
  });
});

describe("unroll-control: the continue crossing a constant trip with side effects", () => {
  it("an odd-trip loop prints its skip sequence byte-identically at every level", async () => {
    // Trip 7, the body prints the odd cells and skips the even ones with a
    // continue (whose spelling duplicates the step): the printed bytes are
    // 1, 3, 5, 7, -1 and the relay 1357 at every level, whether the rewrite
    // keeps the loop or walks its copies.
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  for k in 0..7 { a.push(k + 1); }
  let n = a.len();
  let mut i = 0;
  let mut s = 0;
  while i < n {
    let v = a.get(i);
    if v % 2 == 0 { i += 1; continue; }
    s = s * 10 + v;
    print(v);
    i += 1;
  }
  print(-1);
  s
}
`;
    const faces: { value: unknown; printed: string[] }[] = [];
    for (const opt of ["none", "size", "speed"] as const) {
      faces.push(await runMain(src, opt));
    }
    assert.deepEqual(faces[0]!.printed, ["1", "3", "5", "7", "-1"], `the oracle bytes: ${JSON.stringify(faces[0]!.printed)}`);
    assert.equal(faces[0]!.value, 1357, `the oracle face: ${faces[0]!.value}`);
    assert.deepEqual(faces[1]!.printed, faces[0]!.printed, `size's bytes diverged: ${JSON.stringify(faces)}`);
    assert.equal(faces[1]!.value, faces[0]!.value, `size diverged: ${JSON.stringify(faces)}`);
    assert.deepEqual(faces[2]!.printed, faces[0]!.printed, `speed's bytes diverged: ${JSON.stringify(faces)}`);
    assert.equal(faces[2]!.value, faces[0]!.value, `speed diverged: ${JSON.stringify(faces)}`);
    assert.equal(whileCount(compile(src, { opt: "speed" }).ir!), 2, "the continue rides the 2x group + verbatim tail spelling (two whiles)");
  });
});

describe("unroll-control: the remainder tail with side effects", () => {
  it("a runtime-bound 2x group of seven prints every iteration, tail included", async () => {
    // The bound is a runtime snapshot (n = 7 from the array): the counting
    // rewrite's spelling is prelude + 2x group + verbatim tail, so three of
    // the seven printed lines come from the tail. A remainder bug — a tail
    // that skips, doubles, or re-runs its side effects — moves the bytes.
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  for k in 0..7 { a.push((k + 1) * 3); }
  let n = a.len();
  let mut i = 0;
  let mut s = 0;
  while i < n {
    let v = a.get(i);
    s = s * 100 + v;
    print(v);
    i += 1;
  }
  print(-1);
  s
}
`;
    const faces: { value: unknown; printed: string[] }[] = [];
    for (const opt of ["none", "size", "speed"] as const) {
      faces.push(await runMain(src, opt));
    }
    const wantPrinted = ["3", "6", "9", "12", "15", "18", "21", "-1"];
    assert.deepEqual(faces[0]!.printed, wantPrinted, `the oracle bytes: ${JSON.stringify(faces[0]!.printed)}`);
    // The relay wraps (the language's own i32 arithmetic): the digit-pair
    // fold reads 3060912151821 over Z, whose i32 spelling is -1399530227.
    assert.equal(faces[0]!.value, -1399530227, `the oracle face: ${faces[0]!.value}`);
    assert.deepEqual(faces[1]!.printed, faces[0]!.printed, `size's bytes diverged: ${JSON.stringify(faces)}`);
    assert.equal(faces[1]!.value, faces[0]!.value, `size diverged: ${JSON.stringify(faces)}`);
    assert.deepEqual(faces[2]!.printed, faces[0]!.printed, `speed's bytes diverged: ${JSON.stringify(faces)}`);
    assert.equal(faces[2]!.value, faces[0]!.value, `speed diverged: ${JSON.stringify(faces)}`);
  });
});

describe("unroll-control: the trap-parity face across the levels", () => {
  it("a loop whose trip outruns the array traps at the same site with the same pre-trap bytes", async () => {
    // The trip-4 loop reads past a length-2 array at i == 2: the trap
    // fires mid-sequence with two prints behind it. Whether any rewrite
    // touches the loop, the trap's class and the bytes written before it
    // must agree with the pass-free oracle.
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(1); a.push(2);
  let mut i = 0;
  let mut s = 0;
  while i < 4 {
    print(i);
    s = s * 10 + a.get(i);
    i += 1;
  }
  s
}
`;
    const faces: { printed: string[]; trap: string }[] = [];
    for (const opt of ["none", "size", "speed"] as const) {
      const parts: string[] = [];
      const result = compile(src, { opt });
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      const instance = await instantiateRho(result.wasm!.slice(), (t) => {
        parts.push(t);
      });
      let trap = "";
      try {
        (instance.exports["main"] as () => unknown)();
        assert.fail(`${opt}: the run must trap`);
      } catch (err) {
        trap = String((err as Error).message).split("(")[0]!.trim();
      }
      faces.push({ printed: parts, trap });
    }
    assert.deepEqual(faces[0]!.printed, ["0", "1", "2"], `the oracle pre-trap bytes: ${JSON.stringify(faces[0]!.printed)}`);
    assert.deepEqual(faces[1]!.printed, faces[0]!.printed, `size's pre-trap bytes diverged: ${JSON.stringify(faces)}`);
    assert.deepEqual(faces[2]!.printed, faces[0]!.printed, `speed's pre-trap bytes diverged: ${JSON.stringify(faces)}`);
    assert.equal(faces[1]!.trap, faces[0]!.trap, `size's trap class diverged: ${JSON.stringify(faces)}`);
    assert.equal(faces[2]!.trap, faces[0]!.trap, `speed's trap class diverged: ${JSON.stringify(faces)}`);
  });
});
