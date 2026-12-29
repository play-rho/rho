import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  instantiateRho,
  TRAP_KIND_INDEX_OOB,
  TRAP_RECORD_ADDR,
} from "../src/index.js";

/**
 * The negative and edge-case pins the newest surfaces' audit named and the
 * positive lanes' files do not carry — each refusal byte-exact where the
 * diagnostic law pins bytes, each edge behavior an exact-value check:
 *
 * - the range-list door's remaining spellings: the zero step's refusal at
 *   the inclusive walk and at the `len()` position (the value position is
 *   the diagnostics registry's pin), the both-unset and stepped-unset
 *   value spellings and the fully open `g[..]` in the overload reading
 *   (the half-open pins live in bracket-range.test.ts), the dense
 *   builtins' refusals through the BOUND spelling — a range value takes no
 *   builtin index reading in either spelling, byte-identical to the
 *   literal's — and the write surface's whole law: a declared
 *   `set(Range, Item)` serves the bound spelling, the literal spelling
 *   still refuses at the grammar, a per-component `set(Range, Range,
 *   Item)` serves the two-axis list, an `Array[Range]`-shaped setter does
 *   NOT serve it, and the write traps per the overload body's own index
 *   law; plus the inclusive walk's own computed-zero-step record
 *   (range.test.ts pins the exclusive arm);
 * - the raw-vector operator law's coherence and compound edges: one trait
 *   has one impl per type even on V128, a compound assignment spells the
 *   unimplemented operator's refusal with its own site voice, and Neg on
 *   the scalar primitives keeps the primitives' refusal;
 * - the ext-target law's remaining negative: the compiler-provided Range
 *   names neither a user struct nor one of the four builtin containers;
 * - the typed byte loads' Array[byte] carrier: the crossing width and the
 *   negative offset name the offset and the byte length in their records
 *   the same way the Bytes carrier's do (bytes-scalar-mem.test.ts pins
 *   that carrier).
 */

function expectExactError(source: string, message: string, code: string): void {
  const result = check(source);
  assert.equal(result.ok, false, "expected a compile error");
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => `${d.code}: ${d.message}`))}`,
  );
  assert.equal(hit.code, code, `unexpected code for '${message}'`);
}

function expectCode(source: string, code: string, needle: string): void {
  const result = check(source);
  const hit = result.diagnostics.find((d) => d.code === code && d.message.includes(needle));
  assert.ok(
    hit,
    `expected ${code} containing '${needle}'\n Got:\n${result.diagnostics.map((d) => `  ${d.code}: ${d.message}`).join("\n")}`,
  );
}

async function runMain(source: string): Promise<number | bigint> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm!.slice());
  return (instance.exports["main"] as () => number | bigint)();
}

/** Compile, run main catching the trap, and read the recorded trap fields. */
async function runTrap(
  source: string,
): Promise<{ kind: number; w1: number; w2: number; w3: number }> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  const instance = await instantiateRho(result.wasm!.slice());
  try {
    (instance.exports["main"] as () => unknown)();
  } catch {
    // The trap is the point.
  }
  const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
  return {
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    w1: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    w2: view.getInt32(TRAP_RECORD_ADDR + 8, true),
    w3: view.getUint32(TRAP_RECORD_ADDR + 12, true),
  };
}

const STEP_ZERO_MSG =
  "a step of zero is refused at compile time: the walk would never move (the design record's step law) — spell the step you mean; a computed zero raises the invariant trap at the walk";
const UNSET_MSG =
  "a range with an unset endpoint has no iteration and no length outside a sized bracket — write both bounds ('a..b' or 'a..=b') as a value, or slice a sized collection with the open form ('xs[a..]')";
const ARRAY_BOUND_MSG =
  "a range value does not take a builtin index reading on an Array — the borrowing view is the two-bound spelling ('xs[start..end]', the open ends 'xs[..end]', 'xs[start..]', 'xs[..]' included), a stepped or reversed walk spells 'for v in <the range>' over the indices, and a bracket that answers a range value is the impl-Index overload surface ('fn get(self, r: Range) -> Item')";
const BYTES_BOUND_MSG =
  "a range value does not take a builtin index reading on a Bytes buffer — the borrowing view is the two-bound spelling ('xs[start..end]', the open ends 'xs[..end]', 'xs[start..]', 'xs[..]' included), a stepped or reversed walk spells 'for v in <the range>' over the indices, and a bracket that answers a range value is the impl-Index overload surface ('fn get(self, r: Range) -> Item')";

describe("the range-list door: the audit's remaining negative spellings", () => {
  it("the zero step refuses at the inclusive walk and at the len() position, byte-identical", () => {
    expectExactError(
      "fn main() -> i32 {\n  let mut n = 0;\n  for v in (0..=6).step(0) { n += 1; }\n  return n;\n}\n",
      STEP_ZERO_MSG,
      "E0230",
    );
    expectExactError(
      "fn main() -> i32 {\n  return (0..6).step(0).len();\n}\n",
      STEP_ZERO_MSG,
      "E0230",
    );
  });

  it("the both-unset and stepped-unset value spellings keep the unset law, byte-identical", () => {
    expectExactError("fn main() -> i32 {\n  let r = ..;\n  return 0;\n}\n", UNSET_MSG, "E0207");
    expectExactError(
      "fn main() -> i32 {\n  let r = (1..).step(2);\n  return 0;\n}\n",
      UNSET_MSG,
      "E0207",
    );
  });

  it("the fully open bracket in the overload reading keeps the unset law, byte-identical", () => {
    const impl = `
      struct Grid {
        cells: Array[i32],
      }

      impl Index for Grid {
        type Item = i32;

        fn get(self, i: i32) -> i32 {
          return self.cells[i];
        }

        fn set(mut self, i: i32, v: i32) {
          self.cells[i] = v;
        }

        fn get(self, r: Range) -> i32 {
          let mut s = 0;
          for k in r {
            s += self.cells[k];
          }
          return s;
        }
      }
    `;
    expectExactError(
      `${impl}\nfn main() -> i32 {\n  let g = Grid { cells: [1, 2, 3] };\n  return g[..];\n}\n`,
      UNSET_MSG,
      "E0207",
    );
  });

  it("the dense Array keeps its refusal through the BOUND spelling, byte-identical to the literal", () => {
    // A range VALUE rides no builtin index reading in either spelling: the
    // borrowing view is the two-bound literal only. The binding changes the
    // spelling, never the law.
    const literal = check(
      "fn main() -> i32 {\n  let xs: Array[i32] = [1, 2, 3, 4];\n  let _v = xs[(0..4).step(2)];\n  return 0;\n}\n",
    );
    const literalHit = literal.diagnostics.find((d) => d.code === "E0221");
    assert.ok(literalHit !== undefined, "expected the stepped literal refusal");
    expectExactError(
      "fn main() -> i32 {\n  let xs: Array[i32] = [1, 2, 3, 4];\n  let r = (0..4).step(2);\n  let _v = xs[r];\n  return 0;\n}\n",
      literalHit.message,
      "E0221",
    );
    // A plain range binding refuses the same voice — the slice is the
    // two-bound spelling, not a range value's reading.
    expectExactError(
      "fn main() -> i32 {\n  let xs: Array[i32] = [1, 2, 3, 4];\n  let r = 0..2;\n  let _v = xs[r];\n  return 0;\n}\n",
      ARRAY_BOUND_MSG,
      "E0221",
    );
    // The inclusive binding rides the same refusal.
    expectExactError(
      "fn main() -> i32 {\n  let xs: Array[i32] = [1, 2, 3, 4];\n  let r = 0..=2;\n  let _v = xs[r];\n  return 0;\n}\n",
      ARRAY_BOUND_MSG,
      "E0221",
    );
  });

  it("the dense Bytes keeps its own-voiced refusal through the bound spelling", () => {
    expectExactError(
      "fn main() -> i32 {\n  let b = Bytes.new(4, 1);\n  let r = (0..4).step(2);\n  let _v = b[r];\n  return 0;\n}\n",
      BYTES_BOUND_MSG,
      "E0221",
    );
    expectExactError(
      "fn main() -> i32 {\n  let b = Bytes.new(4, 1);\n  let r = 0..2;\n  let _v = b[r];\n  return 0;\n}\n",
      BYTES_BOUND_MSG,
      "E0221",
    );
  });

  it("the inclusive walk's computed zero step traps with the inclusive flags word", async () => {
    const rec = await runTrap(
      "fn mk(z: i32) -> Range { return (0..=6).step(z); }\nfn main() -> i32 { let mut n = 0; for v in mk(0) { n += 1; } return n; }",
    );
    assert.equal(rec.kind, 14, "the invariant trap");
    assert.equal(rec.w1, 7, "the flags word: start and end set, inclusive");
    assert.equal(rec.w2, 0, "the offending step");
  });
});

describe("the write through the impl-Index door: the overload surface's own law", () => {
  const WRITER = `
    struct Writer {
      cells: Array[i32],
    }

    impl Index for Writer {
      type Item = i32;

      fn get(self, i: i32) -> i32 {
        return self.cells[i];
      }

      fn set(mut self, i: i32, v: i32) {
        self.cells[i] = v;
      }

      fn set(mut self, r: Range, v: i32) {
        for k in r {
          self.cells[k] = v;
        }
      }
    }

    fn build() -> Writer {
      return Writer { cells: [1, 2, 3] };
    }
  `;

  it("a declared set(Range, Item) serves the bound spelling: the write lands", async () => {
    const value = await runMain(
      `${WRITER}\nfn main() -> i32 {\n  let mut w = build();\n  let r = 0..2;\n  w[r] = 9;\n  return w.cells[0] * 10 + w.cells[1];\n}\n`,
    );
    assert.equal(value, 99, "the overload body's walk wrote both cells");
  });

  it("the literal spelling still refuses at the grammar even with the overload declared", () => {
    expectExactError(
      `${WRITER}\nfn main() -> i32 {\n  let mut w = build();\n  w[0..1] = 9;\n  return 0;\n}\n`,
      "invalid assignment target",
      "E0100",
    );
  });

  it("a per-component set(Range, Range, Item) serves the two-axis list write", async () => {
    const perComponent = `
      struct PairWriter {
        cells: Array[i32],
      }

      impl Index for PairWriter {
        type Item = i32;

        fn get(self, i: i32) -> i32 {
          return self.cells[i];
        }

        fn set(mut self, i: i32, v: i32) {
          self.cells[i] = v;
        }

        fn set(mut self, a: Range, b: Range, v: i32) {
          self.cells[a.start] = v;
          self.cells[b.start] = v + 1;
        }
      }
    `;
    const value = await runMain(
      `${perComponent}\nfn main() -> i32 {\n  let mut w = PairWriter { cells: [1, 2, 3] };\n  w[0..1, 1..2] = 7;\n  return w.cells[0] * 10 + w.cells[1];\n}\n`,
    );
    assert.equal(value, 78, "the list write dispatches the per-component overload");
  });

  it("an Array[Range]-shaped setter does not serve the list write: the honest overload refusal", () => {
    const erasedSetter = `
      struct ErasedWriter {
        cells: Array[i32],
      }

      impl Index for ErasedWriter {
        type Item = i32;

        fn get(self, i: i32) -> i32 {
          return self.cells[i];
        }

        fn set(mut self, i: i32, v: i32) {
          self.cells[i] = v;
        }

        fn get(self, rs: Array[Range]) -> i32 {
          return rs.len();
        }

        fn set(mut self, rs: Array[Range], v: i32) {
          self.cells[0] = v;
        }
      }
    `;
    expectExactError(
      `${erasedSetter}\nfn main() -> i32 {\n  let mut w = ErasedWriter { cells: [1, 2, 3] };\n  w[0..1, 1..2] = 7;\n  return 0;\n}\n`,
      "no overload of 'ErasedWriter.set' takes 3 argument(s) beside the receiver; declared as 'ErasedWriter.set(i32, i32) -> unit', 'ErasedWriter.set(Array[Range], i32) -> unit' — give the arguments types one member takes, or declare the missing overload in the impl",
      "E0224",
    );
  });

  it("the write through the door traps per the overload body's own index law", async () => {
    const rec = await runTrap(
      `${WRITER}\nfn main() -> i32 {\n  let mut w = build();\n  let r = 2..6;\n  w[r] = 9;\n  return 0;\n}\n`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB, "the bracket changes the door, never the trap");
    assert.equal(rec.w1, 3, "cells[3] is the first out-of-range write (2..6 walks 2, 3)");
    assert.equal(rec.w2, 3, "the owner's length is the record's bound");
  });
});

describe("operator impls on V128: the coherence and compound edges", () => {
  it("one trait has one impl per type on V128: the second block refuses, byte-exact", () => {
    expectExactError(
      `impl Add for V128 {
        fn add(self, rhs: V128) -> V128 {
          return self.i32x4Add(rhs);
        }
      }
      impl Add for V128 {
        fn add(self, rhs: V128) -> V128 {
          return rhs;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      "two impls of trait 'Add' for 'V128' overlap — coherence: one trait has one impl per type, so the second block never dispatches and the bound reads twice",
      "E0207",
    );
  });

  it("a compound assignment on an unimplemented operator names its own site voice", () => {
    expectExactError(
      `fn main() -> i32 {
        let a = I32x4.splat(1).bits();
        let b = I32x4.splat(2).bits();
        let mut c = a;
        c *= b;
        return c.asI32x4().lane(0);
      }
      `,
      "type 'V128' has no impl of 'Mul'; 'x *= y' needs one",
      "E0230",
    );
    expectExactError(
      `fn main() -> i32 {
        let a = I32x4.splat(1).bits();
        let b = I32x4.splat(2).bits();
        let mut c = a;
        c -= b;
        return c.asI32x4().lane(0);
      }
      `,
      "type 'V128' has no impl of 'Sub'; 'x -= y' needs one",
      "E0230",
    );
  });

  it("Neg on the scalar primitives keeps the primitives' refusal, byte-exact", () => {
    expectExactError(
      `impl Neg for i32 {
        fn neg(self) -> i32 {
          return 0 - self;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      "cannot impl 'Neg' for 'i32': primitives keep their built-in operators",
      "E0230",
    );
    expectExactError(
      `impl Neg for f32 {
        fn neg(self) -> f32 {
          return 0.0 - self;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      "cannot impl 'Neg' for 'f32': primitives keep their built-in operators",
      "E0230",
    );
  });
});

describe("ext blocks: the target the law does not name", () => {
  it("the compiler-provided Range refuses the ext target, byte-exact", () => {
    expectExactError(
      `ext Range {
        fn doubled(self) -> Range {
          return self;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      "an ext block extends a user struct or enum, or a builtin container ('Array', 'Map', 'Set', 'Bytes') — 'Range' names neither: the primitives and string keep their operator surfaces, Option/Result and Slice carry the compiler's own method vocabularies, and a user type must be declared before a block extends it",
      "E0235",
    );
  });

  it("a compiler-provided method name of the Bytes family refuses inside the Bytes block", () => {
    expectCode(
      `ext Bytes {
        pub fn show(self) -> string {
          return "";
        }
      }
      fn main() -> i32 { return 0; }
      `,
      "E0235",
      "already defined on 'Bytes' by the builtin surface",
    );
  });
});

describe("typed byte loads: the Array[byte] carrier's records", () => {
  it("a crossing width names the offset and the byte length", async () => {
    const rec = await runTrap(`
      fn main() -> i32 {
        let mut a: Array[byte] = Array.new();
        let mut i = 0;
        while i < 8 { a.push(7); i += 1; }
        return a.loadI32(5);
      }
    `);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB, "the index law names the carrier's trap");
    assert.equal(rec.w1, 5, "the record names the offset");
    assert.equal(rec.w2, 8, "the record names the byte length");
  });

  it("a negative offset carries the signed offset in the record", async () => {
    const rec = await runTrap(`
      fn main() -> i32 {
        let mut a: Array[byte] = Array.new();
        let mut i = 0;
        while i < 8 { a.push(7); i += 1; }
        let mut n = 3;
        n = 0 - n;
        return a.loadI32(n);
      }
    `);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.w1, -3, "the record names the signed offset");
    assert.equal(rec.w2, 8);
  });
});
