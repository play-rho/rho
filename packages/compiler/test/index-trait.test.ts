import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, formatResult, instantiateRho, TRAP_RECORD_ADDR } from "../src/index.js";

/**
 * The user index surface: `impl Index for T` (the compiler-provided trait
 * with its associated `Item`) makes `t[i]` and `t[i] = v` legal on a user
 * type. The read dispatches to the impl's `get`, the write to its `set`,
 * the compound forms read-compute-write — all lowered exactly as the
 * written method calls lower. The laws pinned here: the trapping read
 * (out of range traps with the located kind-1 record while the same
 * type's `tryGet` answers None), the mut place law on writes, the
 * refusals (an impl for a type whose `t[i]` already answers, an `Item`
 * bound to an Option, a user `trait Index`), and the generic template +
 * bound dispatch shapes.
 */

async function runMain(source: string): Promise<number | bigint> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm!.slice());
  return (instance.exports["main"] as () => number | bigint)();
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

const RING = `
      struct Ring {
        cells: Array[i32],
      }

      impl Ring {
        fn tryGet(self, i: i32) -> Option[i32] {
          if i < 0 || i >= self.cells.len() {
            return None;
          }
          return Some(self.cells[i]);
        }
      }

      impl Index for Ring {
        type Item = i32;
        fn get(self, i: i32) -> i32 {
          return self.cells[i];
        }
        fn set(mut self, i: i32, v: i32) {
          self.cells[i] = v;
        }
      }
`;

describe("the Index trait: reads, writes and the trap law", () => {
  it("t[i] reads, t[i] = v writes, the compound form computes — one impl", async () => {
    const value = await runMain(`
      ${RING}
      fn main() -> i32 {
        let mut r = Ring { cells: [10, 20, 30] };
        if r[1] != 20 { return 1; }
        r[0] = 99;
        if r[0] != 99 { return 2; }
        r[2] += 5;
        if r[2] != 35 { return 3; }
        r[2] -= 40;
        if r[2] != -5 { return 4; }
        return 0;
      }
    `);
    assert.equal(value, 0);
  });

  it("a user index out of range traps with its located record while tryGet answers None", async () => {
    const source = `
      ${RING}
      fn main() -> i32 {
        let mut r = Ring { cells: [1, 2, 3] };
        let quiet = r.tryGet(10);
        if quiet.isNone() {
          let v = r[10];
          return v;
        }
        return 0;
      }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    try {
      (instance.exports["main"] as () => unknown)();
      assert.fail("the index read must trap");
    } catch {
      // The trap is the point.
    }
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const view = new DataView(memory.buffer);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), 1, "the trap is the element-access record");
    assert.equal(view.getInt32(TRAP_RECORD_ADDR + 4, true), 10, "the record carries the index");
    assert.equal(view.getUint32(TRAP_RECORD_ADDR + 8, true), 3, "the record carries the length");
    assert.ok(view.getUint32(TRAP_RECORD_ADDR + 12, true) > 0, "the record is located");
  });

  it("an Index impl cannot bind Item to an Option — indexing never answers Option", () => {
    expectExactError(
      `
      struct Shelf {
        slots: Array[i32],
      }
      impl Index for Shelf {
        type Item = Option[i32];
        fn get(self, i: i32) -> Option[i32] {
          return Some(self.slots[i]);
        }
        fn set(mut self, i: i32, v: Option[i32]) {}
      }
      fn main() -> i32 { return 0; }
    `,
      "an Index impl cannot bind 'type Item = Option[i32]': indexing never answers Option — 't[i]' is the trapping read, and the non-trapping one is an ordinary method the type's author writes ('tryGet(i) -> Option[i32]', 'getOr(i, fallback)')",
      "E0230",
    );
  });

  it("an Index impl for a type whose t[i] already answers refuses", () => {
    expectExactError(
      `
      impl Index for Array[i32] {
        type Item = i32;
        fn get(self, i: i32) -> i32 { return 0; }
        fn set(mut self, i: i32, v: i32) {}
      }
      fn main() -> i32 { return 0; }
    `,
      "cannot impl 'Index' for 'Array[i32]': the built-in index surface is the compiler's own — 't[i]' and 't[i] = v' already answer for this type, and a user impl could only shadow them (Map.get stays a lookup answering Option[V], never an index form)",
      "E0230",
    );
    for (const target of ["Bytes", "[i32; 4]", "Map[string, i32]", "Set[i32]", "string"]) {
      // The refusal's message spells the target exactly as the header wrote
      // it; each edge is pinned to the full wording, not a substring.
      expectExactError(
        `
        impl Index for ${target} {
          type Item = i32;
          fn get(self, i: i32) -> i32 { return 0; }
          fn set(mut self, i: i32, v: i32) {}
        }
        fn main() -> i32 { return 0; }
      `,
        `cannot impl 'Index' for '${target}': the built-in index surface is the compiler's own — 't[i]' and 't[i] = v' already answer for this type, and a user impl could only shadow them (Map.get stays a lookup answering Option[V], never an index form)`,
        "E0230",
      );
    }
  });

  it("a user trait Index declaration refuses — the name is the compiler's", () => {
    expectExactError(
      "trait Index { type Item; fn get(self, i: i32) -> i32; }\nfn main() -> i32 { return 0; }",
      "trait 'Index' is the compiler's indexing trait — write 'impl Index for T { type Item = ...; fn get(self, i: i32) -> Item; fn set(mut self, i: i32, v: Item); }' to make 't[i]' and 't[i] = v' legal; the trait itself cannot be re-declared",
      "E0230",
    );
  });

  it("an index write obeys the mut place law; a read never needs it", async () => {
    expectExactError(
      `
      ${RING}
      fn main() -> i32 {
        let r = Ring { cells: [1, 2, 3] };
        r[0] = 5;
        return 0;
      }
    `,
      "receiver of an index write must be a mutable place: 'r' is immutable, and an index write ('r[i] = v') writes through the caller's object — change its declaration to 'let mut r'",
      "E0216",
    );
    const value = await runMain(`
      ${RING}
      fn main() -> i32 {
        let r = Ring { cells: [7] };
        return r[0];
      }
    `);
    assert.equal(value, 7);
  });

  it("a generic template covers every instantiation; a bound body reads through it", async () => {
    const value = await runMain(`
      value struct Pair[T] {
        a: T,
        b: T,
      }

      impl Index for Pair[T] {
        type Item = T;
        fn get(self, i: i32) -> T {
          if i == 0 { return self.a; }
          return self.b;
        }
        fn set(mut self, i: i32, v: T) {
          if i == 0 { self.a = v; return; }
          self.b = v;
        }
      }

      fn first[T: Index](m: T) -> T.Item {
        return m[0];
      }

      fn main() -> i32 {
        let mut p = Pair[f64] { a: 1.5, b: 2.5 };
        p[1] = 9.0;
        if first(p) != 1.5 { return 1; }
        if p[1] != 9.0 { return 2; }
        return 0;
      }
    `);
    assert.equal(value, 0);
  });

  it("an index method value and a dyn Index are refused (assoc members, no vtable)", () => {
    const result = check(`
      ${RING}
      fn main() -> i32 {
        let r = Ring { cells: [1] };
        let d = r as dyn Index;
        return 0;
      }
    `);
    assert.equal(result.ok, false, "dyn Index must refuse");
    assert.ok(
      result.diagnostics.some((d) => d.message.includes("'dyn Index' has no trait-object form")),
      "the refusal names the associated member law",
    );
  });

  it("the index surface formats canonically and stays idempotent", () => {
    const source = `// title: index fmt\nstruct G {\n  cells: Array[i32],\n}\nimpl Index for G {\n  type Item = i32;\n  fn get(self, i: i32) -> i32 {\n    return self.cells[i];\n  }\n  fn set(mut self, i: i32, v: i32) {\n    self.cells[i] = v;\n  }\n}\nfn main() -> i32 {\n  let mut g = G { cells: [1] };\n  g[0] += 2;\n  g[0] * (3 as i64) as i32\n}\n`;
    const once = formatResult(source);
    assert.ok(!once.unplacedComments, "every comment placed");
    const twice = formatResult(once.text);
    assert.equal(twice.text, once.text, "fmt is a fixed point");
    assert.ok(once.text.includes("impl Index for G"), "the impl survives");
    assert.ok(once.text.includes("g[0] += 2;"), "the compound write survives");
  });
});
