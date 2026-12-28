import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ALLOC_LOG_STATE_ADDR,
  check,
  compile,
  formatResult,
  instantiateRho,
  type IrInstr,
} from "../src/index.js";

/**
 * The bracket index list: `a[i, j]` (and the write `a[i, j] = v`, the
 * compound forms included) lowers to a call of the receiver's `Index` impl
 * `get`/`set` with the components as the call's arguments in written order —
 * no index array and no tuple is built, whatever the arity. The laws pinned
 * here:
 * - the allocation pin: a program that reads and writes through lists
 *   allocates exactly what the same program through the single-index form
 *   allocates (an index array or a tuple per access would ride above it in
 *   the alloc-log's used count), at two and three components;
 * - the compound form reads the components ONCE (one `get` call in the IR)
 *   and writes ONCE (one `set` call in the IR);
 * - the resolution law: an exact match beats a member reachable only by
 *   widening, two widening-only members are the ambiguity, and a list no
 *   overload takes is refused at the call naming the candidate signatures
 *   (E0224);
 * - the one refusal that holds for every index form: no overload's answer is
 *   a `Result` or an `Option` (E0255), the required `get` included;
 * - the typed-call gate's precedence: a bracket list before the call's `(`
 *   whose entries spell types is the explicit-type-argument reading
 *   (`pair[i32, f64](1, 2.0)`), while an index list before a call stays an
 *   index (`grids[0, 1](3)`);
 * - the builtin surfaces keep the one-index law (a list on `Array` refuses,
 *   E0207) and the parser's pointed refusals (a trailing comma, a list and a
 *   slice mixed) hold;
 * - the formatter round-trips the new forms without losing a comment.
 */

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
        fn get(self, i: i32, j: i32) -> i32 {
          return self.cells[i] * 10 + self.cells[j];
        }
        fn get(self, i: i32, j: i32, k: i32) -> i32 {
          return (self.cells[i] * 10 + self.cells[j]) * 10 + self.cells[k];
        }
        fn set(mut self, i: i32, j: i32, v: i32) {
          self.cells[i] = v;
        }
      }
`;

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

/** Every call instruction in one function's body, nested flow included. */
function callsIn(fnName: string, ir: NonNullable<ReturnType<typeof compile>["ir"]>): string[] {
  const out: string[] = [];
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call") out.push(instr.func);
      if (instr.k === "if") {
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
  for (const fn of ir.funcs) {
    if (fn.name !== fnName) continue;
    walk(fn.body);
  }
  return out;
}

/** The alloc-log's used count: every rho_alloc the run made, live or freed. */
async function allocsUsed(wasm: Uint8Array): Promise<number> {
  const instance = await instantiateRho(wasm.slice(), () => {});
  (instance.exports["main"] as () => number | bigint)();
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const view = new DataView(memory.buffer);
  return view.getUint32(ALLOC_LOG_STATE_ADDR + 8, true);
}

describe("bracket index lists: the list rides the impl's overload call", () => {
  it("a two- and three-component read and write answer through the overloads", async () => {
    const source = `${GRID}
      fn main() -> i32 {
        let mut g = Grid { cells: [1, 2, 3, 4] };
        let read2 = g[1, 2];
        let read3 = g[0, 1, 2];
        g[1, 3] = 9;
        return read2 * 1000 + read3 * 10 + g[1];
      }`;
    // read2 = 2*10+3 = 23; read3 = (1*10+2)*10+3 = 123; write 9 at 1.
    // 23*1000 + 123*10 + 9 = 24239.
    assert.equal(await runMain(source), 24239);
  });

  it("the compound form reads the components once and writes once (the IR pin)", async () => {
    const source = `${GRID}
      fn main() -> i32 {
        let mut g = Grid { cells: [1, 2, 3, 4] };
        g[0, 2] += 4;
        return 0;
      }`;
    // The statement's semantics ride the run: the read is cells[0]*10 +
    // cells[2] = 13, +4 = 17 stored at 0 — verified through the checker's
    // own surface in tests/syntax/index-lists.rho; the IR pin is the shape.
    assert.equal(await runMain(source), 0);
    // The optimizing passes off: the inliner splices small members' bodies
    // into the caller at the default level (the optimizer's own business),
    // and the reads-once/writes-once law reads the PRE-optimization shape.
    const result = compile(source, { opt: "none" });
    assert.equal(result.ok, true);
    const mainCalls = callsIn("main", result.ir!);
    assert.equal(
      mainCalls.filter((name) => name.startsWith("Grid__get")).length,
      1,
      `the compound form must call one get member; calls: ${mainCalls.join(", ")}`,
    );
    assert.equal(
      mainCalls.filter((name) => name.startsWith("Grid__set")).length,
      1,
      `the compound form must call one set member; calls: ${mainCalls.join(", ")}`,
    );
  });

  it("a plain list read is one get call and a plain list write is one set call", async () => {
    const source = `${GRID}
      fn main() -> i32 {
        let g = Grid { cells: [1, 2, 3, 4] };
        return g[0, 3];
      }`;
    assert.equal(await runMain(source), 1 * 10 + 4);
    const readResult = compile(source, { opt: "none" });
    assert.equal(readResult.ok, true);
    const readCalls = callsIn("main", readResult.ir!);
    assert.equal(readCalls.filter((name) => name.startsWith("Grid__get")).length, 1);
    assert.equal(readCalls.filter((name) => name.startsWith("Grid__set")).length, 0);

    const writeSource = `${GRID}
      fn main() -> i32 {
        let mut g = Grid { cells: [1, 2, 3, 4] };
        g[0, 3] = 7;
        return 0;
      }`;
    const writeResult = compile(writeSource, { opt: "none" });
    assert.equal(writeResult.ok, true);
    const writeCalls = callsIn("main", writeResult.ir!);
    assert.equal(writeCalls.filter((name) => name.startsWith("Grid__get")).length, 0);
    assert.equal(writeCalls.filter((name) => name.startsWith("Grid__set")).length, 1);
  });

  it("the allocation pin: the list form builds no index array and no tuple at any arity", async () => {
    // Two programs doing the same work: one through the list form (six list
    // accesses at two and three components), one through the single-index
    // form with the same access count. If a list access built an index
    // array or a tuple — whatever the arity — the list program's
    // allocation count would ride above the single-index program's.
    const listSource = `${GRID}
      fn main() -> i32 {
        let mut g = Grid { cells: [1, 2, 3, 4] };
        let mut acc = 0;
        acc += g[0, 1];
        acc += g[1, 2];
        acc += g[0, 1, 2];
        g[1, 2] = 9;
        acc += g[2, 3];
        g[0, 3] += 1;
        acc += g[0, 1, 3];
        return acc;
      }`;
    const singleSource = `${GRID}
      fn main() -> i32 {
        let mut g = Grid { cells: [1, 2, 3, 4] };
        let mut acc = 0;
        acc += g[0];
        acc += g[1];
        acc += g[2];
        g[1] = 9;
        acc += g[2];
        g[0] += 1;
        acc += g[3];
        return acc;
      }`;
    const listResult = compile(listSource, { build: { allocLog: true } });
    assert.equal(listResult.ok, true, JSON.stringify(listResult.diagnostics));
    const singleResult = compile(singleSource, { build: { allocLog: true } });
    assert.equal(singleResult.ok, true, JSON.stringify(singleResult.diagnostics));
    assert.equal(await allocsUsed(listResult.wasm!), await allocsUsed(singleResult.wasm!));
    // The list program leaks nothing.
    const listInstance = await instantiateRho(listResult.wasm!.slice(), () => {});
    (listInstance.exports["main"] as () => number | bigint)();
    assert.equal((listInstance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("an exact match beats a member reachable only by widening", async () => {
    // Members (i32, i32) and (i64, i64): two i32 bindings match the first
    // EXACTLY and the second only through the lossless widening — the exact
    // member answers.
    const source = `
      struct Pair {
        a: i32,
        b: i64,
      }
      impl Index for Pair {
        type Item = i64;
        fn get(self, i: i32) -> i64 {
          return if i == 0 { self.a as i64 } else { self.b };
        }
        fn set(mut self, i: i32, v: i64) {
          if i == 0 {
            self.a = v as i32;
          } else {
            self.b = v;
          }
        }
        fn get(self, i: i32, j: i32) -> i64 {
          return self.a as i64 * 100 + j as i64;
        }
        fn get(self, i: i64, j: i64) -> i64 {
          return self.b * 100 + j + 1000000;
        }
      }
      fn main() -> i32 {
        let p = Pair { a: 3, b: 4 };
        let x: i32 = 1;
        let y: i32 = 2;
        let wide = p[x, y];
        return wide as i32;
      }`;
    // The exact member: a * 100 + 2 = 302 (the widening member would answer
    // b * 100 + 2 + 1000000).
    assert.equal(await runMain(source), 302);
  });

  it("two members reachable only by widening are the ambiguity", () => {
    // Members (i16, i16) and (i64, i64): a byte widens losslessly to both,
    // so the call has no exact match and two rank-1 candidates — the
    // ambiguity valve refuses, naming the two signatures.
    expectExactError(
      `
      struct S {
        n: i32,
      }
      impl Index for S {
        type Item = i32;
        fn get(self, i: i32) -> i32 {
          return self.n;
        }
        fn set(mut self, i: i32, v: i32) {
          self.n = v;
        }
        fn get(self, i: i16, j: i16) -> i32 {
          return i as i32 + j as i32;
        }
        fn get(self, i: i64, j: i64) -> i32 {
          return i as i32 + j as i32;
        }
      }
      fn main() -> i32 {
        let s = S { n: 1 };
        let a: byte = 1;
        let b: byte = 2;
        return s[a, b];
      }`,
      "call to 'S.get' is ambiguous between 'S.get(i16, i16) -> i32' and 'S.get(i64, i64) -> i32'; give one argument an explicit type (a suffix, an annotation or a cast) so a single member matches",
      "E0224",
    );
  });

  it("a list no overload takes is refused at the call, naming the candidate signatures", () => {
    // The impl carries ONLY the trait's required pair: a two-component list
    // takes no member at any argument shape, and the refusal names the
    // candidates (the required get and set) with the fix.
    const PAIR_ONLY = `
      struct Cell {
        n: i32,
      }
      impl Index for Cell {
        type Item = i32;
        fn get(self, i: i32) -> i32 {
          return self.n;
        }
        fn set(mut self, i: i32, v: i32) {
          self.n = v;
        }
      }
`;
    expectExactError(
      `${PAIR_ONLY}
      fn main() -> i32 {
        let c = Cell { n: 1 };
        return c[0, 1];
      }`,
      "no overload of 'Cell.get' takes 2 argument(s) beside the receiver; declared as 'Cell.get(i32) -> i32' — give the arguments types one member takes, or declare the missing overload in the impl",
      "E0224",
    );
    expectExactError(
      `${PAIR_ONLY}
      fn main() -> i32 {
        let mut c = Cell { n: 1 };
        c[0, 1] = 2;
        return 0;
      }`,
      "no overload of 'Cell.set' takes 3 argument(s) beside the receiver; declared as 'Cell.set(i32, i32) -> unit' — give the arguments types one member takes, or declare the missing overload in the impl",
      "E0224",
    );
    // The single arity match whose slots refuse the arguments keeps the
    // ordinary argument voice — the same law the written `g.get(x, y)` call
    // lives by (one surface, one rule). The two-index member takes the
    // arity; its slots refuse the i64 arguments.
    expectExactError(
      `${GRID}
      fn main() -> i32 {
        let g = Grid { cells: [1, 2, 3, 4] };
        let x: i64 = 1;
        return g[x, x];
      }`,
      "argument 1 of 'get': expected 'i32', found 'i64'",
      "E0207",
    );
  });

  it("no overload's answer is a Result or an Option: the overload refuses (E0255)", () => {
    // A further overload answering Option refuses at the impl, naming the
    // trait, the overload and the trap law — and never registers (the list
    // and the written call cannot reach it).
    expectExactError(
      `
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
        fn get(self, i: i32, j: i32) -> Option[i32] {
          return None;
        }
      }
      fn main() -> i32 { 0 }`,
      "an Index impl's 'get' cannot answer 'Option[i32]': no overload of an index form answers Option — the bracket's read is the trapping one ('t[i]' traps out of range, and the required 'get' answers the trait's 'Item', never an 'Option'), and a read that may fail is an ordinary method this type's author writes under its own name ('tryGet(...) -> Option[...]', 'getOr(i, fallback)')",
      "E0255",
    );
    // The required single-index `get` answers the trait's `Item` — spelled
    // as an `Option` directly, the same refusal.
    expectExactError(
      `
      struct S {
        n: i32,
      }
      impl Index for S {
        type Item = i32;
        fn get(self, i: i32) -> Option[i32] {
          return None;
        }
        fn set(mut self, i: i32, v: i32) {
          self.n = v;
        }
      }
      fn main() -> i32 { 0 }`,
      "an Index impl's 'get' cannot answer 'Option[i32]': no overload of an index form answers Option — the bracket's read is the trapping one ('t[i]' traps out of range, and the required 'get' answers the trait's 'Item', never an 'Option'), and a read that may fail is an ordinary method this type's author writes under its own name ('tryGet(...) -> Option[...]', 'getOr(i, fallback)')",
      "E0255",
    );
    // A `Result` answer refuses the same way.
    expectExactError(
      `
      struct S {
        n: i32,
      }
      impl Index for S {
        type Item = i32;
        fn get(self, i: i32) -> i32 {
          return self.n;
        }
        fn set(mut self, i: i32, v: i32) {
          self.n = v;
        }
        fn get(self, i: i32, j: i32) -> Result[i32, i32] {
          return Ok(self.n);
        }
      }
      fn main() -> i32 { 0 }`,
      "an Index impl's 'get' cannot answer 'Result[i32, i32]': no overload of an index form answers Result — the bracket's read is the trapping one ('t[i]' traps out of range, and the required 'get' answers the trait's 'Item', never an 'Option'), and a read that may fail is an ordinary method this type's author writes under its own name ('tryGet(...) -> Option[...]', 'getOr(i, fallback)')",
      "E0255",
    );
    // The `set` branch answers the same refusal: a write's overload cannot
    // answer an Option either.
    expectExactError(
      `
      struct S {
        n: i32,
      }
      impl Index for S {
        type Item = i32;
        fn get(self, i: i32) -> i32 {
          return self.n;
        }
        fn set(mut self, i: i32, v: i32) -> Option[i32] {
          self.n = v;
          return None;
        }
      }
      fn main() -> i32 { 0 }`,
      "an Index impl's 'set' cannot answer 'Option[i32]': no overload of an index form answers Option — the bracket's read is the trapping one ('t[i]' traps out of range, and the required 'get' answers the trait's 'Item', never an 'Option'), and a read that may fail is an ordinary method this type's author writes under its own name ('tryGet(...) -> Option[...]', 'getOr(i, fallback)')",
      "E0255",
    );
    // Nor a Result answer on `set`.
    expectExactError(
      `
      struct S {
        n: i32,
      }
      impl Index for S {
        type Item = i32;
        fn get(self, i: i32) -> i32 {
          return self.n;
        }
        fn set(mut self, i: i32, v: i32) -> Result[i32, i32] {
          self.n = v;
          return Ok(v);
        }
      }
      fn main() -> i32 { 0 }`,
      "an Index impl's 'set' cannot answer 'Result[i32, i32]': no overload of an index form answers Result — the bracket's read is the trapping one ('t[i]' traps out of range, and the required 'get' answers the trait's 'Item', never an 'Option'), and a read that may fail is an ordinary method this type's author writes under its own name ('tryGet(...) -> Option[...]', 'getOr(i, fallback)')",
      "E0255",
    );
    // The generic template's required pair resolves per instantiation: the
    // written return is the impl's parameter (`-> T`), and the instantiation
    // that binds it to the trap family refuses with the same voice. The
    // required `get` answers `Option[i32]` at `Wrap[Option[i32]]`.
    expectExactError(
      `
      struct Wrap[T] {
        v: T,
      }
      impl Index for Wrap[T] {
        type Item = T;
        fn get(self, i: i32) -> T {
          return self.v;
        }
        fn set(mut self, i: i32, v: T) {
          self.v = v;
        }
      }
      fn main() -> i32 {
        let mut w: Wrap[Option[i32]] = Wrap { v: Some(7) };
        let x = w[0];
        return 0;
      }`,
      "an Index impl's 'get' cannot answer 'Option[i32]': no overload of an index form answers Option — the bracket's read is the trapping one ('t[i]' traps out of range, and the required 'get' answers the trait's 'Item', never an 'Option'), and a read that may fail is an ordinary method this type's author writes under its own name ('tryGet(...) -> Option[...]', 'getOr(i, fallback)')",
      "E0255",
    );
  });

  it("a generic template's overload members materialize per instance and answer", async () => {
    // `impl Index for Pair[T]` carries further get/set overloads beside the
    // required pair; an instantiation materializes them per receiver under
    // their overload-mangled keys, and the list answers through them.
    const source = `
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
        fn get(self, i: i32, j: i32) -> T {
          return self.a;
        }
        fn set(mut self, i: i32, j: i32, v: T) {
          self.b = v;
        }
      }
      fn main() -> i32 {
        let mut p = Pair { a: 1, b: 2 };
        let one = p[0];
        let two = p[0, 1];
        p[0, 2] = 7;
        let three = p[1];
        return one * 100 + two * 10 + three;
      }`;
    // one = 1, two = 1, the list write sets b = 7, three = 7:
    // 1*100 + 1*10 + 7 = 117.
    assert.equal(await runMain(source), 117);
  });

  it("the typed-call gate runs first: typed entries before '(' stay type arguments", async () => {
    // `pair[i32, f64](1, 2.0)` — the bracket list's entries spell types and
    // the call's `(` follows, so the explicit-type-argument reading wins
    // over the index list (the gate's precedence, unchanged).
    const source = `
      fn pair[T, U](a: T, b: U) -> i64 {
        return 40 + 2;
      }
      fn main() -> i32 {
        return pair[i32, f64](1, 2.0) as i32;
      }`;
    assert.equal(await runMain(source), 42);
  });

  it("an index list before a call stays an index (the list reads, then the call)", async () => {
    // `p[0, 1](3)` — the bracket list reads through the impl's overload and
    // the call applies the fn value the read answers. The parser's
    // typed-call gate reads the constant list as type arguments first; the
    // checker's repair rebuilds the index the list spells, and the ordinary
    // call path answers.
    const source = `
      fn triple(v: i32) -> i32 {
        return v * 3;
      }
      struct Picker {
        which: i32,
      }
      impl Index for Picker {
        type Item = i32;
        fn get(self, i: i32) -> i32 {
          return self.which;
        }
        fn set(mut self, i: i32, v: i32) {
          self.which = v;
        }
        fn get(self, i: i32, j: i32) -> (i32) -> i32 {
          return triple;
        }
      }
      fn main() -> i32 {
        let p = Picker { which: 0 };
        return p[0, 1](3);
      }`;
    // The list read answers `triple`; the call applies it: 9.
    assert.equal(await runMain(source), 9);
  });

  it("the builtin surfaces keep the one-index law: a list on Array refuses", () => {
    expectExactError(
      `fn main() -> i32 {
        let xs = [1, 2, 3];
        return xs[0, 1];
      }`,
      "an Array takes one index per bracket — write 'a[i]'; a nested read chains the brackets ('grid[i][j]'), and a comma list is the impl-Index overload surface",
      "E0207",
    );
  });

  it("the parser's pointed refusals hold: no trailing comma, no list-and-slice mix", () => {
    const trailing = check(`${GRID}
      fn main() -> i32 {
        let g = Grid { cells: [1, 2, 3, 4] };
        return g[0, 1,];
      }`);
    assert.equal(trailing.ok, false);
    assert.ok(
      trailing.diagnostics.some((d) =>
        d.message.startsWith("an index list names one expression per component"),
      ),
      JSON.stringify(trailing.diagnostics.map((d) => d.message)),
    );
    const mixed = check(`${GRID}
      fn main() -> i32 {
        let g = Grid { cells: [1, 2, 3, 4] };
        return g[0, 1..2];
      }`);
    assert.equal(mixed.ok, false);
    assert.ok(
      mixed.diagnostics.some((d) =>
        d.message.startsWith("a slice takes exactly two bounds in its own bracket"),
      ),
      JSON.stringify(mixed.diagnostics.map((d) => d.message)),
    );
  });

  it("the formatter round-trips the list forms without losing a comment", () => {
    const source = `${GRID}
      fn main() -> i32 {
        let mut g = Grid { cells: [1, 2, 3, 4] };
        // a comment above a list read
        let y = g[1, 2]; // trailing on the read
        g[0, 3] = 9;
        g[1, 2] += 4;
        return y;
      }`;
    const first = formatResult(source);
    assert.equal(first.unplacedComments, 0, "the list forms must place every comment");
    assert.equal(first.diagnostics.length, 0);
    const second = formatResult(first.text);
    assert.equal(second.unplacedComments, 0, "the round trip must place every comment");
    assert.equal(second.text, first.text, "fmt∘fmt must be idempotent");
  });
});
