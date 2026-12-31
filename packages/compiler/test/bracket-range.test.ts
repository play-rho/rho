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
 * The bracket range spellings on an `impl Index` type — the Slice-position
 * law's overload reading (`spec/reference/statements.md`): a bracket
 * component that is a range value resolves through the overloads and
 * answers what the overload declares. Pinned here:
 *
 * - the single spelling `g[a..b]` resolves the `get` overload taking the
 *   `Range` exactly as the bound spelling (`g[r]`) does — including the
 *   refusal: on an impl with no `Range` overload both spellings answer the
 *   byte-identical E0225;
 * - the multi-axis list `g[a..b, c..d]` — closed, stepped, reversed and
 *   inclusive components included — parses into the overload's
 *   `Array[Range]` shape, the same argument the method spelling's literal
 *   reaches the overload through;
 * - the dense builtins keep the borrowing-slice law byte-identical: the
 *   stepped-range bracket on an Array refuses naming the collection method
 *   and the dense-array bracket, the comma list refuses the one-index law,
 *   the plain-first list/slice mix and the single `..=` spelling refuse at
 *   the grammar with the messages they answered before this surface
 *   existed, and the borrowing view itself still slices and re-slices;
 * - a bracket range on a type with no `Index` impl keeps the cannot-slice
 *   refusal, and the open forms keep the unset-endpoint value law in the
 *   overload reading (the same E0208 the method spelling's literal
 *   element answers);
 * - the trapping voice keeps its law: the overload's body reads through
 *   the builtin index and traps out of range per the index law through
 *   both spellings;
 * - the arity law keeps its voice: a bound two-Range list refuses the
 *   honest overload refusal, a list on an impl with no `Array[Range]`
 *   member answers the bound literal list's exact refusal, the ragged
 *   list (a plain component in the tail) answers the array-literal
 *   element law, and the write surface refuses honestly (the set
 *   overload refusal for the list target, the grammar for the
 *   slice-shaped target).
 */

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
): Promise<{ trapped: boolean; kind: number; index: number; length: number }> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm!.slice());
  let trapped = false;
  try {
    (instance.exports["main"] as () => unknown)();
  } catch {
    trapped = true;
  }
  const memory = instance.exports["memory"] as WebAssembly.Memory | undefined;
  const view = new DataView(memory!.buffer);
  return {
    trapped,
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
  };
}

function expectExactError(source: string, message: string, code: string): void {
  const result = check(source);
  assert.equal(result.ok, false, "expected a compile error");
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  assert.equal(hit.code, code, `unexpected code for '${message}'`);
}

const GRID = `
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

        fn get(self, rs: Array[Range]) -> i32 {
          let mut s = 0;
          for r in rs {
            for k in r {
              s += self.cells[k];
            }
          }
          return s;
        }
      }

      fn build() -> Grid {
        return Grid { cells: [10, 20, 30, 40, 50, 60] };
      }
`;

describe("the bracket range spellings: the Slice-position law's overload reading", () => {
  it("the single literal spelling resolves the Range overload exactly as the bound spelling", async () => {
    const value = await runMain(`
      ${GRID}
      fn main() -> i32 {
        let g = build();
        let r = 0..2;
        if g[r] != 30 { return 1; }
        if g[0..2] != g[r] { return 2; }
        let inclusive = 1..=2;
        if g[inclusive] != 50 { return 3; }
        return 0;
      }
    `);
    assert.equal(value, 0);
  });

  it("the multi-axis list rides the overload's Array[Range] shape", async () => {
    const value = await runMain(`
      ${GRID}
      fn main() -> i32 {
        let g = build();
        let rs = [0..2, 2..4];
        if g[rs] != 100 { return 1; }
        if g[0..2, 2..4] != g[rs] { return 2; }
        return 0;
      }
    `);
    assert.equal(value, 0);
  });

  it("stepped, reversed and inclusive components ride the same list shape", async () => {
    const value = await runMain(`
      ${GRID}
      fn main() -> i32 {
        let g = build();
        let stepped = g[(0..6).step(2), 0..1];
        if stepped != 10 + 30 + 50 + 10 { return 1; }
        let reversed = g[(0..3).rev(), 0..1];
        if reversed != 30 + 20 + 10 + 10 { return 2; }
        let inclusive = g[1..=2, 0..1];
        if inclusive != 20 + 30 + 10 { return 3; }
        let mixed = g[(0..6).step(2), 2..=3];
        if mixed != 10 + 30 + 50 + 30 + 40 { return 4; }
        return 0;
      }
    `);
    assert.equal(value, 0);
  });

  it("the single spelling answers the bound spelling's exact refusal when no Range overload exists", () => {
    const impl = `
      struct Pair {
        a: i32,
        b: i32,
      }

      impl Index for Pair {
        type Item = i32;

        fn get(self, i: i32) -> i32 {
          return if i == 0 { self.a } else { self.b };
        }

        fn set(mut self, i: i32, v: i32) {
          if i == 0 { self.a = v; } else { self.b = v; };
        }
      }
    `;
    const bound = check(`${impl}\nfn main() -> i32 {\n  let p = Pair { a: 1, b: 2 };\n  let r = 0..1;\n  return p[r];\n}\n`);
    assert.equal(bound.ok, false, "expected the bound spelling to refuse");
    const boundHit = bound.diagnostics.find((d) => d.message.includes("argument 1 of 'get'"));
    assert.ok(boundHit !== undefined, "expected the argument mismatch");
    const literal = check(`${impl}\nfn main() -> i32 {\n  let p = Pair { a: 1, b: 2 };\n  return p[0..1];\n}\n`);
    assert.equal(literal.ok, false, "expected the literal spelling to refuse");
    const literalHit = literal.diagnostics.find((d) => d.message.includes("argument 1 of 'get'"));
    assert.ok(literalHit !== undefined, "expected the argument mismatch");
    assert.equal(literalHit.message, boundHit.message, "the spellings must answer the same message");
    assert.equal(literalHit.code, boundHit.code, "the spellings must answer the same code");

    // The same parity where the refusal is the overload set's own voice: an
    // impl whose `get` takes the arity (the Array[Range] door) but no Range
    // refuses both spellings with the byte-identical E0225.
    const doorImpl = `
      struct Grid2 {
        cells: Array[i32],
      }

      impl Index for Grid2 {
        type Item = i32;

        fn get(self, i: i32) -> i32 {
          return self.cells[i];
        }

        fn set(mut self, i: i32, v: i32) {
          self.cells[i] = v;
        }

        fn get(self, rs: Array[Range]) -> i32 {
          let mut s = 0;
          for r in rs {
            for k in r {
              s += self.cells[k];
            }
          }
          return s;
        }
      }
    `;
    const doorBound = check(`${doorImpl}\nfn main() -> i32 {\n  let g = Grid2 { cells: [1, 2, 3] };\n  let r = 0..1;\n  return g[r];\n}\n`);
    const doorLiteral = check(`${doorImpl}\nfn main() -> i32 {\n  let g = Grid2 { cells: [1, 2, 3] };\n  return g[0..1];\n}\n`);
    const doorBoundHit = doorBound.diagnostics.find((d) => d.code === "E0225");
    const doorLiteralHit = doorLiteral.diagnostics.find((d) => d.code === "E0225");
    assert.ok(doorBoundHit !== undefined, "expected the overload mismatch on the bound spelling");
    assert.ok(doorLiteralHit !== undefined, "expected the overload mismatch on the literal spelling");
    assert.equal(doorLiteralHit.message, doorBoundHit.message, "the spellings must answer the same message");
  });

  it("the dense builtins keep the borrowing-slice law: the view slices, walks and re-slices", async () => {
    const value = await runMain(`
      fn main() -> i32 {
        let xs: Array[i32] = [3, 1, 4, 1, 5, 9, 2, 6];
        let view = xs[2..6];
        if view.len() != 4 { return 1; }
        let inner = view[1..3];
        if inner.len() != 2 || inner[0] != 1 || inner[1] != 5 { return 2; }
        let mut s = 0;
        for i, v in view {
          s += i * v;
        }
        if s != 0 * 4 + 1 * 1 + 2 * 5 + 3 * 9 { return 3; }
        return 0;
      }
    `);
    assert.equal(value, 0);
  });

  it("the stepped range on a builtin refuses naming the collection method, byte-identical", () => {
    expectExactError(
      "fn main() -> i32 {\n  let xs: Array[i32] = [1, 2, 3, 4];\n  let r = (0..4).step(2);\n  let _v = xs[r];\n  return 0;\n}\n",
      "a range value does not take a builtin index reading on an Array — the borrowing view is the two-bound spelling ('xs[start..end]', the open ends 'xs[..end]', 'xs[start..]', 'xs[..]' included), a stepped or reversed walk spells 'for v in <the range>' over the indices, and a bracket that answers a range value is the impl-Index overload surface ('fn get(self, r: Range) -> Item')",
      "E0222",
    );
  });

  it("the multi-axis list on a builtin refuses the one-index law, byte-identical", () => {
    expectExactError(
      "fn main() -> i32 {\n  let xs: Array[i32] = [1, 2, 3, 4];\n  let _v = xs[0..2, 1..3];\n  return 0;\n}\n",
      "an Array takes one index per bracket — write 'a[i]'; a nested read chains the brackets ('grid[i][j]'), and a comma list is the impl-Index overload surface",
      "E0208",
    );
  });

  it("a plain-first list with a range tail refuses the mix at the grammar, byte-identical", () => {
    expectExactError(
      "fn main() -> i32 {\n  let xs: Array[i32] = [1, 2, 3, 4];\n  let _v = xs[1, 2..3];\n  return 0;\n}\n",
      "a slice takes exactly two bounds in its own bracket — write 'xs[start..end]'; an index list and a slice do not mix",
      "E0100",
    );
    expectExactError(
      "fn main() -> i32 {\n  let xs: Array[i32] = [1, 2, 3, 4];\n  let _v = xs[1, 2..=3];\n  return 0;\n}\n",
      "'..=' has no slice reading — a slice's end is exclusive (the design record's slice law); a list and a slice do not mix, and an inclusive range value rides the impl-Index overload surface through a binding",
      "E0100",
    );
  });

  it("the single inclusive spelling refuses the exclusive-end law, byte-identical", () => {
    expectExactError(
      "fn main() -> i32 {\n  let xs: Array[i32] = [1, 2, 3, 4];\n  let _v = xs[0..=1];\n  return 0;\n}\n",
      "'..=' has no slice reading — a slice's end is exclusive (the design record's slice law); write 'xs[start..end]' for the borrowing view, or ride an inclusive range value through the impl-Index overload surface with a binding",
      "E0100",
    );
  });

  it("a bracket range on a type with no Index impl keeps the cannot-slice refusal", () => {
    expectExactError(
      "struct Blob {\n  n: i32,\n}\n\nfn main() -> i32 {\n  let b = Blob { n: 1 };\n  let _x = b[0..2];\n  return 0;\n}\n",
      "cannot slice a value of type 'Blob'; only an Array[T] or Bytes binding (or an existing slice) can be sliced",
      "E0222",
    );
  });

  it("the open forms in the overload reading keep the unset-endpoint value law", () => {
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
    const message =
      "a range with an unset endpoint has no iteration and no length outside a sized bracket — write both bounds ('a..b' or 'a..=b') as a value, or slice a sized collection with the open form ('xs[a..]')";
    expectExactError(`${impl}\nfn main() -> i32 {\n  let g = Grid { cells: [1, 2, 3] };\n  return g[0..];\n}\n`, message, "E0208");
    expectExactError(`${impl}\nfn main() -> i32 {\n  let g = Grid { cells: [1, 2, 3] };\n  return g[..1];\n}\n`, message, "E0208");
    expectExactError(`${impl}\nfn main() -> i32 {\n  let g = Grid { cells: [1, 2, 3] };\n  return g[0..1, ..1];\n}\n`, message, "E0208");
  });

  it("the range walk traps out of range per the index law, single and list spellings alike", async () => {
    // The overload's body reads `self.cells[k]` — the builtin read traps per
    // the index law; the bracket spelling changes the door, never the trap.
    const single = await runTrap(
      `${GRID}\nfn main() -> i32 {\n  let g = build();\n  return g[4..9];\n}\n`,
    );
    assert.equal(single.trapped, true, "the single spelling traps on the first out-of-range read");
    assert.equal(single.kind, TRAP_KIND_INDEX_OOB, "the trap names the index law");
    assert.equal(single.index, 6, "cells[6] is the first out-of-range read (4..9 walks 4, 5, 6)");
    assert.equal(single.length, 6, "the owner's length is the record's bound");
    const list = await runTrap(
      `${GRID}\nfn main() -> i32 {\n  let g = build();\n  return g[0..2, 4..9];\n}\n`,
    );
    assert.equal(list.trapped, true, "the list spelling traps the same way");
    assert.equal(list.kind, TRAP_KIND_INDEX_OOB, "the trap names the index law");
    assert.equal(list.index, 6, "cells[6] is the first out-of-range read");
    assert.equal(list.length, 6, "the owner's length is the record's bound");
  });

  it("a bound range list keeps the arity law: two Range values refuse the honest overload refusal", () => {
    const result = check(
      `${GRID}\nfn main() -> i32 {\n  let g = build();\n  let a = 0..2;\n  let b = 1..3;\n  return g[a, b];\n}\n`,
    );
    assert.equal(result.ok, false, "the arity overload set has no two-Range member");
    const hit = result.diagnostics.find((d) => d.code === "E0225");
    assert.ok(hit !== undefined, "expected the overload refusal");
    assert.equal(
      hit.message,
      "no overload of 'Grid.get' takes 2 argument(s) beside the receiver; declared as 'Grid.get(i32) -> i32', 'Grid.get(Range) -> i32', 'Grid.get(Array[Range]) -> i32' — give the arguments types one member takes, or declare the missing overload in the impl",
      "the refusal names every declared overload",
    );
  });

  it("a list on an impl with no Array[Range] overload answers the bound literal list's exact refusal", () => {
    const rangeOnly = `
      struct Sparse {
        cells: Array[i32],
      }

      impl Index for Sparse {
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

      fn build() -> Sparse {
        return Sparse { cells: [10, 20, 30, 40, 50, 60] };
      }
    `;
    const literal = check(`${rangeOnly}\nfn main() -> i32 {\n  let g = build();\n  return g[0..2, 1..3];\n}\n`);
    const bound = check(`${rangeOnly}\nfn main() -> i32 {\n  let g = build();\n  return g[[0..2, 1..3]];\n}\n`);
    const literalHit = literal.diagnostics.find((d) => d.code === "E0225");
    const boundHit = bound.diagnostics.find((d) => d.code === "E0225");
    assert.ok(literalHit !== undefined, "expected the overload refusal on the list spelling");
    assert.ok(boundHit !== undefined, "expected the overload refusal on the bound literal list");
    assert.equal(literalHit.message, boundHit.message, "the spellings must answer the same message");
  });

  it("the ragged list answers the array-literal element law, byte-identical to the bound literal", () => {
    // `g[0..2, 3]` — a plain component joins the list as written and the
    // Array[Range] shape's element law judges it, exactly as the bound
    // literal `g[[0..2, 3]]` is judged.
    const literal = check(`${GRID}\nfn main() -> i32 {\n  let g = build();\n  return g[[0..2, 3]];\n}\n`);
    const ragged = check(`${GRID}\nfn main() -> i32 {\n  let g = build();\n  return g[0..2, 3];\n}\n`);
    const literalHit = literal.diagnostics.find((d) => d.message.includes("array literal element"));
    const raggedHit = ragged.diagnostics.find((d) => d.message.includes("array literal element"));
    assert.ok(literalHit !== undefined, "expected the element mismatch on the bound literal");
    assert.ok(raggedHit !== undefined, "expected the element mismatch on the ragged list");
    assert.equal(raggedHit.message, literalHit.message, "the spellings must answer the same message");
    assert.equal(raggedHit.code, literalHit.code, "the spellings must answer the same code");
  });

  it("the write surface keeps its laws: the list target refuses the set overload refusal, the slice shape refuses at the grammar", () => {
    expectExactError(
      `${GRID}\nfn main() -> i32 {\n  let mut g = build();\n  g[0..2, 0..3] = 1;\n  return 0;\n}\n`,
      "no overload of 'Grid.set' takes 3 argument(s) beside the receiver; declared as 'Grid.set(i32, i32) -> unit' — give the arguments types one member takes, or declare the missing overload in the impl",
      "E0225",
    );
    expectExactError(
      `${GRID}\nfn main() -> i32 {\n  let mut g = build();\n  g[0..2] = 1;\n  return 0;\n}\n`,
      "invalid assignment target",
      "E0100",
    );
  });
});
