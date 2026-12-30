import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrInstr, IrModule } from "../src/index.js";

/**
 * Borrowed-receiver collection calls.
 *
 * rc-insert replaces the `dup receiver; owned call` pair with a single call to
 * the `<name>_b` runtime variant (identical body, no final receiver drop) when
 * its state machine can prove the receiver local keeps its own reference
 * across the call. These tests pin down both halves of the contract:
 *
 *  - the IR shape: which call sites pick the borrowed variant and which keep
 *    the owned path (consumed expression temps, mutable-capture cells);
 *  - the runtime behavior: every collection builtin works through every call
 *    shape (reused local, consumed temp, loop body, boxed cell, wide slots)
 *    with correct values, zero leaked objects, and statically balanced RC.
 */

/** Flatten every call of a function body (through if/while/blockScope) in order. */
function callsOf(ir: IrModule, fnName = "main"): Extract<IrInstr, { k: "call" }>[] {
  const out: Extract<IrInstr, { k: "call" }>[] = [];
  const scan = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call") out.push(instr);
      else if (instr.k === "if") {
        scan(instr.then);
        scan(instr.else);
      } else if (instr.k === "while") {
        scan(instr.condInstrs);
        scan(instr.body);
      } else if (instr.k === "blockScope") {
        scan(instr.body);
      }
    }
  };
  const fn = ir.funcs.find((f) => f.name === fnName);
  assert.ok(fn, `function '${fnName}' not found in IR`);
  scan(fn.body);
  return out;
}

function dupCount(ir: IrModule, fnName = "main"): number {
  let n = 0;
  const scan = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "dup") n += 1;
      else if (instr.k === "if") {
        scan(instr.then);
        scan(instr.else);
      } else if (instr.k === "while") {
        scan(instr.condInstrs);
        scan(instr.body);
      } else if (instr.k === "blockScope") {
        scan(instr.body);
      }
    }
  };
  const fn = ir.funcs.find((f) => f.name === fnName);
  assert.ok(fn, `function '${fnName}' not found in IR`);
  scan(fn.body);
  return n;
}

/** Compile, statically verify RC balance, run main, assert value + zero leaks. */
async function runMain(source: string, expected: number | bigint): Promise<void> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  assert.ok(result.ir, "expected IR in the compile result");

  const instance = await instantiateRho(result.wasm.slice(), () => {});
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  if (typeof expected === "bigint" || typeof value === "bigint") {
    assert.equal(BigInt(value), BigInt(expected));
  } else {
    assert.equal(value, expected);
  }
  assert.equal(live(), 0, "program must end with zero live objects");
}

describe("borrow: IR shape of the selection", () => {
  it("a.push(x) on a still-owned local emits the borrowed call with no dup", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(10);
        a.push(20);
        return a.len();
      }
    `,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const calls = callsOf(result.ir!);
    const collection = calls.filter((c) => c.func.startsWith("rho_array_"));
    assert.deepEqual(
      collection.map((c) => c.func),
      // `array_new` takes no receiver and stays owned; every method call on
      // the reused local borrows.
      ["rho_array_new", "rho_array_push_b", "rho_array_push_b", "rho_array_len_b"],
      "every collection method call must pick the borrowed variant",
    );
    assert.ok(
      collection.filter((c) => c.func.endsWith("_b")).every((c) => c.borrowRecv === true),
      "borrowed calls must carry the borrowRecv flag",
    );
    // The receiver dup is gone: no dup remains anywhere in main.
    assert.equal(dupCount(result.ir!), 0, "borrowed receivers must not dup");
  });

  it("a receiver the call consumes through an element read keeps the owned path", async () => {
    // Under the one mutability law a call-result receiver is refused
    // outright (the write would die with the temp), so the owned-receiver
    // shape rides the element read: `grid[0]` hands the push a fresh owned
    // reference the callee drops — the temp case.
    const source = `fn mkA() -> Array[i32] {
        let mut a: Array[i32] = Array.new();
        a.push(7);
        return a;
      }
      fn main() -> i32 {
        let mut grid: Array[Array[i32]] = Array.new();
        grid.push(mkA());
        grid[0].push(5);
        let g = mkA();
        return g.get(0) + g.len() + grid[0].get(0) - 5;
      }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const mainCalls = callsOf(result.ir!, "main");
    // The push sites the law allows split by their receiver read: the
    // outer `grid.push` names a reused local and borrows; the element read
    // `grid[0]` hands the call a fresh reference no loadLocal names, so
    // that site keeps the owned variant. The inliner fires at this size,
    // so main carries both mkA bodies as inlined regions — their own
    // pushes borrow, and the window's walk crosses a region's body (its
    // leaveBlock is the region's exit, not intervening control flow) to
    // reach the consuming push past it.
    const pushes = mainCalls.filter((c) => c.func.startsWith("rho_array_push"));
    const borrowed = pushes.filter((c) => c.func === "rho_array_push_b");
    const owned = pushes.filter((c) => c.func === "rho_array_push");
    assert.equal(borrowed.length, 3, "the two inlined mkA regions and grid.push borrow");
    assert.equal(owned.length, 1, "the element-read receiver keeps the owned variant");
    // The reads of mkA()'s result local still borrow.
    assert.ok(mainCalls.some((c) => c.func === "rho_array_get_b"));
    // g reads 7 of length 1; the grid's row reads its 7 after the push —
    // 10, nothing left live.
    await runMain(source, 10);
  });

  it("a mutable-capture cell receiver keeps the owned path", async () => {
    const source = `fn main() -> i32 {
      let mut m: Map[i32, i32] = Map.new();
      let put = fn() -> unit {
        m.set(1, 2);
      };
      put();
      put();
      let mut acc = 0;
      if m.has(1) {
        acc += 1;
      }
      return m.len() * 10 + acc;
    }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // The closure body reads the receiver through the shared cell; rc-insert
    // has no proof for a field read, so the dup + owned call stay.
    for (const fn of result.ir!.funcs) {
      if (!fn.body.some((i) => i.k === "call")) continue;
      const calls = callsOf(result.ir!, fn.name);
      for (const call of calls) {
        if (call.func.startsWith("rho_map_set")) {
          assert.equal(call.func, "rho_map_set", "cell receiver keeps the owned variant");
          assert.equal(call.borrowRecv, undefined);
        }
      }
    }
    // m.len() is 1 (same key set twice) and the closure ran once per call.
    await runMain(source, 11);
  });

  it("wide-slot receivers pick the composed borrowed names (`8`/`8f` + `_b` last)", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i64] = Array.new();
        a.push(4294967297i64);
        a.set(0, 5i64);
        let x = a.get(0);
        let mut f: Array[f64] = Array.new();
        f.push(0.5);
        let y = f.get(0);
        let mut m: Map[i32, i64] = Map.new();
        m.set(1, 2i64);
        let g = match m.get(1) { Some(v) => v, None => 0i64 };
        return (x + g) as i32 + y as i32;
      }
    `,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const names = callsOf(result.ir!).map((c) => c.func);
    assert.deepEqual(
      names.filter((n) => n.startsWith("rho_array_push") || n.startsWith("rho_array_set") || n.startsWith("rho_array_get") || n.startsWith("rho_map_set") || n.startsWith("rho_map_get")),
      [
        "rho_array_push8_b",
        "rho_array_set8_b",
        "rho_array_get8_b",
        "rho_array_push8f_b",
        "rho_array_get8f_b",
        "rho_map_set8_b",
        // Map[i32, i64]'s get answers Option[i64] — an INLINE enum, so the
        // flat (tag, value) lookup flavor carries the site (and its borrowed
        // twin keeps the receiver law).
        "rho_map_get8_o_b",
      ],
      "width suffix stays next to the op; `_b` comes last",
    );
  });

  it("for-loop sequence receivers borrow (len + get + snapshots)", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(1);
        a.push(2);
        let mut s = 0;
        for v in a {
          s += v;
        }
        // A body that pushes keeps the sequence read checked (the range
        // analysis cannot prove the length stable), and the checked get still
        // borrows its receiver.
        let mut w = 0;
        for v in a {
          a.push(v);
          w += v;
        }
        let mut m: Map[i32, i32] = Map.new();
        m.set(3, 4);
        for k in m.keys() {
          s += k;
        }
        for v in m.values() {
          s += v;
        }
        let mut st: Set[i32] = Set.new();
        st.add(5);
        for q in st {
          s += q;
        }
        let mut b = Bytes.new();
        b.push(6);
        for r in b {
          s += r as i32;
        }
        for r in b {
          b.push(r);
          w += r as i32;
        }
        return s;
      }
    `,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const names = callsOf(result.ir!).map((c) => c.func);
    // The for-loop's len/get receivers, the snapshot helpers and the live
    // table walk all borrow; only the constructors (no receiver) stay owned.
    assert.equal(names.filter((n) => n === "rho_array_len").length, 0);
    assert.equal(names.filter((n) => n === "rho_array_get").length, 0);
    // The Set loop walks the live table (no snapshot helper either way).
    assert.equal(names.filter((n) => n === "rho_set_elems").length, 0);
    assert.equal(names.filter((n) => n === "rho_set_elems_b").length, 0);
    assert.equal(names.filter((n) => n === "rho_map_keys").length, 0);
    assert.equal(names.filter((n) => n === "rho_map_values").length, 0);
    // The live walk itself borrows: the loop owns the table across the walk.
    assert.ok(names.includes("rho_ht_live_b"));
    assert.ok(names.includes("rho_ht_key_b"));
    assert.ok(names.includes("rho_map_keys_b"));
    assert.ok(names.includes("rho_map_values_b"));
    assert.ok(names.includes("rho_array_len_b"));
    assert.ok(names.includes("rho_array_get_b"));
    assert.ok(names.includes("rho_bytes_len_b"));
    assert.ok(names.includes("rho_bytes_get_b"));
  });
});

describe("borrow: string length", () => {
  // The receiver law of `s.len()` matches the collection lens (the callee
  // reads the byte count at +12 and drops its argument), so a reused string
  // local borrows exactly like `a.len()` does.
  it("s.len() on a reused local picks the borrowed variant and never dups", async () => {
    // The loop-body site: rc-insert still makes the borrowed decision on it
    // (upstream of the hoist pass), but the hoist pass then collapses the
    // call into a copy of the loop's hoisted length local, so the compiled
    // main carries no rho_str_len call at all — and no dup. The
    // borrowed-variant law on a SURVIVING site is pinned by the refused twin
    // below and by the consumed-temp test's `t.len()` site.
    const source = `fn main() -> i32 {
      let s = "hello";
      let mut n = 0;
      let mut i = 0;
      while i < 5 {
        n += s.len();
        i += 1;
      }
      return n;
    }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const lens = callsOf(result.ir!).filter((c) => c.func.startsWith("rho_str_len"));
    assert.equal(lens.length, 0, "the loop's len call collapsed onto the hoisted local");
    assert.equal(dupCount(result.ir!), 0, "the collapsed site never duped the receiver");
    await runMain(source, 25);
  });

  it("a len call beside a read-only callee collapses onto the hoisted local", async () => {
    // The same shape with one foreign call in the loop (past the inliner's
    // budget, three loops) whose argument is the receiver itself: a heap
    // local of unknown birth, so the fresh-birth chase cannot clear it.
    // The stage-C judge's second half decides — the callee's paramWrites
    // summary proves `heavy` never writes through its string parameter (a
    // string has no mutator the callee could reach), so the call cannot
    // touch the receiver's header words and the loop hoists: the
    // per-iteration len call collapses onto the hoisted local and no dup
    // ever happens. A surviving site keeps the borrowed variant rc-insert
    // picked — pinned by the consumed-temp twin above and the
    // mutable-capture cell test.
    const source = `fn heavy(ks: string, k: i32) -> i32 {
      let mut t = 0;
      let mut i = 0;
      while i < 8 {
        t += i * k;
        i += 1;
      }
      while i < 16 {
        t += i + k;
        i += 1;
      }
      while i < 24 {
        t += i - k;
        i += 1;
      }
      t
    }
    fn main() -> i32 {
      let s = "hello";
      let mut n = 0;
      let mut i = 0;
      while i < 5 {
        n += heavy(s, i) + s.len();
        i += 1;
      }
      return n;
    }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const lens = callsOf(result.ir!, "main").filter((c) => c.func.startsWith("rho_str_len"));
    assert.equal(lens.length, 0, "the read-only callee's loop hoists: the len call collapsed");
    assert.equal(dupCount(result.ir!, "main"), 0, "the collapsed site never duped the receiver");
    // heavy(i) = 28i + 248 (three loops summed), five iterations plus the
    // five len reads: sum(28i + 253) for i in 0..5 = 280 + 1265.
    await runMain(source, 1545);
  });

  it("a consumed temp receiver keeps the owned rho_str_len", async () => {
    const source = `fn mkStr() -> string {
      return "abc" + "d";
    }
    fn main() -> i32 {
      let mut n = mkStr().len();
      let t = "xy";
      n += t.len();
      return n;
    }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const lens = callsOf(result.ir!, "main").filter((c) => c.func.startsWith("rho_str_len"));
    const owned = lens.filter((c) => c.func === "rho_str_len");
    const borrowed = lens.filter((c) => c.func === "rho_str_len_b");
    // `mkStr()` hands a fresh owned temp straight to the call (no loadLocal
    // feeds it, so no borrowed proof is available); the reused local `t`
    // borrows. Inside mkStr the concat result also rides a fresh temp, so its
    // return path stays owned too.
    assert.equal(owned.length, 1, "consumed temp keeps the owned variant");
    assert.equal(owned[0]!.borrowRecv, undefined);
    assert.equal(borrowed.length, 1, "the reused local borrows");
    await runMain(source, 6);
  });

  it("a mutable-capture cell receiver keeps the owned path", async () => {
    const source = `fn main() -> i32 {
      let mut s = "cell";
      let read = fn() -> i32 {
        return s.len();
      };
      let a = read();
      s = "cell2";
      let b = read();
      return a * 10 + b;
    }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // The closure body reads the receiver through the shared cell; rc-insert
    // has no proof for a field read, so the dup + owned call stay there.
    for (const fn of result.ir!.funcs) {
      if (!fn.body.some((i) => i.k === "call")) continue;
      for (const call of callsOf(result.ir!, fn.name)) {
        if (call.func.startsWith("rho_str_len")) {
          assert.equal(call.func, "rho_str_len", "cell receiver keeps the owned variant");
          assert.equal(call.borrowRecv, undefined);
        }
      }
    }
    await runMain(source, 45);
  });

  it("a 10k-iteration string-length loop runs clean with zero leaks", async () => {
    const source = `fn main() -> i32 {
      let mut a: Array[string] = Array.new();
      let mut i = 0;
      while i < 10000 {
        let s = "item " + "x";
        a.push(s);
        i += 1;
      }
      let mut total = 0;
      let mut j = 0;
      while j < a.len() {
        let t = a.get(j);
        total += t.len();
        j += 1;
      }
      return total;
    }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const names = callsOf(result.ir!).map((c) => c.func);
    assert.ok(names.includes("rho_str_len_b"), "the read loop's len borrows");
    assert.ok(!names.includes("rho_str_len"), "no owned len call remains");
    await runMain(source, 60000);
  });
});

describe("borrow: string equality (two-operand borrow)", () => {
  /** Count the drop instructions of one function's flattened body. */
  function dropCount(ir: IrModule, fnName = "main"): number {
    let n = 0;
    const scan = (instrs: IrInstr[]): void => {
      for (const instr of instrs) {
        if (instr.k === "drop") n += 1;
        else if (instr.k === "if") {
          scan(instr.then);
          scan(instr.else);
        } else if (instr.k === "while") {
          scan(instr.condInstrs);
          scan(instr.body);
        } else if (instr.k === "blockScope") {
          scan(instr.body);
        }
      }
    };
    const fn = ir.funcs.find((f) => f.name === fnName);
    assert.ok(fn, `function '${fnName}' not found in IR`);
    scan(fn.body);
    return n;
  }

  it("comparing two owned locals picks rho_str_eq_borrow and drops the dup pair", async () => {
    const source = `fn main() -> i32 {
      let s = "hello";
      let want = "hell" + "o";
      let mut hits = 0;
      let mut i = 0;
      while i < 5 {
        if s == want {
          hits += 1;
        }
        if s != want {
          hits += 100;
        }
        i += 1;
      }
      return hits;
    }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const eqs = callsOf(result.ir!).filter((c) => c.func.startsWith("rho_str_eq"));
    assert.equal(eqs.length, 2, "one == and one != comparison site");
    for (const eq of eqs) {
      assert.equal(eq.func, "rho_str_eq_borrow", "owned-local comparisons must borrow");
      assert.equal(eq.borrowArgs, true, "borrowed comparisons must carry the borrowArgs flag");
      assert.equal(eq.borrowRecv, undefined);
    }
    // The dup pair is gone and each source local keeps exactly its own
    // function-end drop (ownership untouched by the borrowed reads).
    assert.equal(dupCount(result.ir!), 0, "borrowed operands must not dup");
    assert.equal(dropCount(result.ir!), 2, "both sources still drop at function end");
    await runMain(source, 5);
  });

  it("an operand temp the call would consume keeps the owned rho_str_eq", async () => {
    // Both compares mix a consumed expression temp (the concat/call result,
    // dead after the compare and consumed by the owned call) with another
    // operand. The rewrite is all-or-nothing across the argument list, so the
    // owned pair stays — exactly the keep-out the dead-temp rule demands.
    const source = `fn mk() -> string {
      return "ab" + "c";
    }
    fn main() -> i32 {
      let mut n = 0;
      if mk() == "abc" {
        n += 1;
      }
      let t = "abc";
      if mk() == t {
        n += 10;
      }
      return n;
    }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const eqs = callsOf(result.ir!, "main").filter((c) => c.func.startsWith("rho_str_eq"));
    assert.equal(eqs.length, 2, "both comparisons stay in main");
    for (const eq of eqs) {
      assert.equal(eq.func, "rho_str_eq", "a consumed operand temp keeps the owned variant");
      assert.equal(eq.borrowArgs, undefined);
    }
    await runMain(source, 11);
  });

  it("a branch-merged operand keeps the owned rho_str_eq", async () => {
    // The right operand is an if-expression's carrier local: no dup feeds it,
    // so there is no borrowed proof for that side.
    const source = `fn main() -> i32 {
      let s = "abc";
      let c = 1;
      let mut n = 0;
      if s == (if c > 0 { "abc" } else { "zz" }) {
        n += 1;
      }
      return n;
    }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const eqs = callsOf(result.ir!).filter((c) => c.func.startsWith("rho_str_eq"));
    assert.equal(eqs.length, 1);
    assert.equal(eqs[0]!.func, "rho_str_eq", "branch-merged operand keeps the owned variant");
    assert.equal(eqs[0]!.borrowArgs, undefined);
    await runMain(source, 1);
  });

  it("a compare inside a call argument borrows too", async () => {
    // `hits(n, s == want)` evaluates the comparison straight into the outer
    // call's argument slot; the borrowed read of the two locals stays sound
    // there exactly as in a bare `if`, so the rewrite is not suppressed.
    const source = `fn hits(n: i32, eq: bool) -> i32 {
      if eq {
        return n + 1;
      }
      return n;
    }
    fn main() -> i32 {
      let s = "hello";
      let want = "hell" + "o";
      let mut n = 0;
      let mut i = 0;
      while i < 5 {
        n = hits(n, s == want);
        i += 1;
      }
      return n;
    }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const eqs = callsOf(result.ir!, "main").filter((c) => c.func.startsWith("rho_str_eq"));
    assert.equal(eqs.length, 1);
    assert.equal(eqs[0]!.func, "rho_str_eq_borrow", "compare in argument position borrows");
    assert.equal(eqs[0]!.borrowArgs, true);
    assert.equal(dupCount(result.ir!, "main"), 0);
    await runMain(source, 5);
  });

  it("a 10k-iteration compare loop runs clean with zero leaks", async () => {
    const source = `fn main() -> i32 {
      let mut a: Array[string] = Array.new();
      let mut i = 0;
      while i < 10000 {
        let s = "line " + "x";
        a.push(s);
        i += 1;
      }
      let mut hits = 0;
      let want = "line x";
      let mut j = 0;
      while j < a.len() {
        let t = a.get(j);
        if t == want {
          hits += 1;
        }
        j += 1;
      }
      return hits;
    }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const names = callsOf(result.ir!).map((c) => c.func);
    assert.ok(names.includes("rho_str_eq_borrow"), "the compare loop borrows");
    assert.ok(!names.includes("rho_str_eq"), "no owned str_eq remains");
    await runMain(source, 10000);
  });
});

describe("borrow: last-use move into a consuming call", () => {
  it("a build loop's per-iteration local moves into push with no dup and no frame-end drop", async () => {
    const source = `fn main() -> i32 {
      let mut a: Array[string] = Array.new();
      let mut i = 0;
      while i < 10000 {
        let s = "line " + "x";
        a.push(s);
        i += 1;
      }
      let mut total = 0;
      let mut j = 0;
      while j < a.len() {
        let t = a.get(j);
        total += t.len();
        j += 1;
      }
      return total;
    }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // The element argument names the loop-local string directly (the push is
    // a plain consuming position), the dup pair is gone, and only the two
    // unavoidable drops remain: the read loop's element (its last read is a
    // borrowed len, so it still dies at frame end) and the array itself.
    const push = callsOf(result.ir!).filter((c) => c.func === "rho_array_push_b");
    assert.equal(push.length, 1);
    assert.equal(push[0]!.borrowRecv, true);
    assert.equal(dupCount(result.ir!), 0, "the moved element must not dup");
    await runMain(source, 60000);
  });

  it("a loop-carried local keeps its dup even when the loop is its last use", async () => {
    // The string is declared outside the loop and never mentioned after it:
    // the mention count hits zero, but the loop re-runs the push, so a move
    // would hand null to the second iteration. The loop-carried veto (the
    // slot's home frame sits outside the loop frame) must keep the dup.
    const source = `fn main() -> i32 {
      let mut a: Array[string] = Array.new();
      let s = "carried";
      let mut i = 0;
      while i < 3 {
        a.push(s);
        i += 1;
      }
      return a.len();
    }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(dupCount(result.ir!) >= 1, "a loop-carried source must stay dup'd");
    await runMain(source, 3);
  });

  it("a last use inside a while condition keeps the dup", async () => {
    // The condition re-runs every iteration; its frame is marked `cond` and
    // the move guard vetoes the rewrite there outright.
    const source = `fn main() -> i32 {
      let mut m: Map[string, i32] = Map.new();
      m.set("k", 1);
      let k = "k";
      let mut runs = 0;
      while m.has(k) {
        runs += 1;
        if runs == 2 {
          break;
        }
      }
      return runs;
    }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(dupCount(result.ir!) >= 1, "a condition last-use must stay dup'd");
    await runMain(source, 2);
  });

  it("a module that can observe RC timing keeps every local copy", async () => {
    // `upgrade()` answers None once the last strong reference is gone, so
    // any module naming the weak builtins disables the move outright: `f`'s
    // copy must survive its `Weak.new` until scope end, and `s` keeps its
    // push-site dup like any other local.
    const source = `fn main() -> i32 {
      let mut a: Array[string] = Array.new();
      let s = "moved?";
      let f = fn() -> i32 { return 9; };
      let w = Weak.new(f);
      a.push(s);
      match w.upgrade() {
        Some(g) => { return a.len() * 10 + g(); }
        None => { return -1; }
      }
    }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // Both f and s must keep their copies (the weak handle and the closure
    // value g add more dups of their own, so only a floor is pinned); the
    // returned value is the load-bearing half — without the gate the move
    // lets f die inside Weak.new, upgrade() answers None, and main
    // returns -1 instead of 19.
    assert.ok(dupCount(result.ir!) >= 2, "both f and s keep their copies");
    await runMain(source, 19);
  });
});

describe("borrow: runtime behavior per call shape", () => {
  // (a) Every collection builtin on a local reused after each call.
  it("reused local receiver: values correct, no leaks, RC balanced", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(1);
        a.push(2);
        a.set(1, 3);
        let mut s = a.get(0) + a.get(1);
        s += a.len();
        s += a.pop();
        let mut b = Bytes.new();
        b.push(250);
        s += b.get(0) as i32;
        s += b.len();
        let mut m: Map[i32, i32] = Map.new();
        m.set(4, 40);
        let g = match m.get(4) { Some(v) => v, None => 0 };
        s += g;
        if m.has(4) {
          s += 100;
        }
        s += m.len();
        if m.remove(4) {
          s += 200;
        }
        let mut st: Set[i32] = Set.new();
        st.add(5);
        if st.has(5) {
          s += 1000;
        }
        s += st.len();
        if st.remove(5) {
          s += 2000;
        }
        let mut ks = 0;
        m.set(6, 60);
        for k in m.keys() {
          ks += k;
        }
        for v in m.values() {
          ks += v;
        }
        return s + ks;
      }
    `,
      // 1+3 +2(len) +3(pop) +250 +1 +40 +100 +1 +200 +1000 +1 +2000 + 6 + 60
      3668,
    );
  });

  // (b) Every receiver is an element read the call consumes (a call-result
  // receiver is refused under the one mutability law).
  it("element-read receiver: values correct, no leaks", async () => {
    await runMain(
      `fn mkA() -> Array[i32] {
        let mut a: Array[i32] = Array.new();
        a.push(30);
        return a;
      }
      fn mkB() -> Bytes {
        let mut b = Bytes.new();
        b.push(7);
        return b;
      }
      fn mkM() -> Map[i32, i32] {
        let mut m: Map[i32, i32] = Map.new();
        m.set(1, 10);
        return m;
      }
      fn mkS() -> Set[i32] {
        let mut s: Set[i32] = Set.new();
        s.add(2);
        return s;
      }
      fn main() -> i32 {
        let mut grids: Array[Array[i32]] = Array.new();
        let mut bufs: Array[Bytes] = Array.new();
        let mut maps: Array[Map[i32, i32]] = Array.new();
        let mut sets: Array[Set[i32]] = Array.new();
        grids.push(mkA());
        bufs.push(mkB());
        maps.push(mkM());
        sets.push(mkS());
        let mut s = 0;
        grids[0].push(1);
        let g = grids[0].get(0);
        s += g;
        s += grids[0].len();
        s += grids[0].pop();
        grids[0].push(30);
        s += grids[0].get(0);
        bufs[0].push(9);
        s += bufs[0].get(0) as i32;
        s += bufs[0].len();
        maps[0].set(2, 20);
        let gg = match maps[0].get(1) { Some(v) => v, None => 0 };
        s += gg;
        if maps[0].has(1) {
          s += 100;
        }
        s += maps[0].len();
        if maps[0].remove(1) {
          s += 200;
        }
        sets[0].add(3);
        if sets[0].has(2) {
          s += 1000;
        }
        s += sets[0].len();
        if sets[0].remove(2) {
          s += 2000;
        }
        return s;
      }
    `,
      // grids 30+2+1+30, bufs 7+2, maps 10+100+2+200, sets 1000+2+2000
      3386,
    );
  });

  // (c) Every collection builtin inside a loop body.
  it("receivers inside a loop: values correct across iterations, no leaks", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut b = Bytes.new();
        let mut m: Map[i32, i32] = Map.new();
        let mut st: Set[i32] = Set.new();
        let mut i = 0;
        while i < 5 {
          a.push(i);
          b.push(i as byte);
          m.set(i, i * 2);
          st.add(i);
          i += 1;
        }
        let mut s = 0;
        i = 0;
        while i < a.len() {
          s += a.get(i);
          s += b.get(i) as i32;
          let v = match m.get(i) { Some(w) => w, None => 0 };
          s += v;
          if m.has(i) {
            s += 1;
          }
          if st.has(i) {
            s += 1;
          }
          i += 1;
        }
        s += m.len();
        s += st.len();
        s += a.len();
        s += b.len();
        while a.len() > 0 {
          s += a.pop();
        }
        return s;
      }
    `,
      // array 10 + bytes 10 + map values 20 + has 5 + set-has 5 + lens 20 + pops 10
      80,
    );
  });

  // (d) The receiver lives in a mutable-capture cell (boxed variable shared
  // with a closure): the dup path must stay there, and the boxed cell must
  // keep the collection alive across borrowed calls on non-captured reads.
  it("boxed cell receiver mixed with borrowed reads stays leak-free", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut m: Map[i32, i32] = Map.new();
        let put = fn() -> unit {
          m.set(1, 10);
          m.set(2, 20);
        };
        put();
        put();
        let mut s = 0;
        if m.has(1) {
          s += 1;
        }
        let v = match m.get(2) { Some(w) => w, None => 0 };
        s += v;
        s += m.len();
        return s * 10 + m.len();
      }
    `,
      // (1 + 20 + 2) * 10 + 2
      232,
    );
  });

  // (e) Wide-slot receivers: i64 and f64 arrays, i64- and f64-valued maps.
  it("wide-slot receivers: values exact, no leaks", async () => {
    await runMain(
      `fn main() -> i64 {
        let mut a: Array[i64] = Array.new();
        a.push(4294967297i64);
        a.push(6i64);
        a.set(1, 7i64);
        let mut s: i64 = 0;
        s += a.get(0);
        s += a.get(1);
        s += a.pop();
        s += a.len() as i64;
        let mut f: Array[f64] = Array.new();
        f.push(0.25);
        f.set(0, 1.5);
        let ok = f.get(0) == 1.5;
        f.pop();
        if f.len() == 0 && ok {
          s += 1i64;
        }
        let mut m: Map[i32, i64] = Map.new();
        m.set(3, 5000000000i64);
        let g = match m.get(3) { Some(v) => v, None => 0i64 };
        s += g;
        if m.has(3) && m.len() == 1 {
          s += 10i64;
        }
        if m.remove(3) {
          s += 100i64;
        }
        m.set(8, 9i64);
        let mut mf: Map[string, f64] = Map.new();
        mf.set("k", 2.5);
        let gf = match mf.get("k") { Some(v) => v, None => 0.0 };
        if gf == 2.5 {
          s += 1000i64;
        }
        let mut acc: i64 = 0;
        for k in m.keys() {
          acc += k as i64;
        }
        for v in m.values() {
          acc += v;
        }
        return s + acc;
      }
    `,
      // 4294967297 + 7 + 7 + 1 + 1 + 5000000000 + 10 + 100 + 1000 + 8 + 9
      9294968440n,
    );
  });

  it("method chain on one receiver borrows twice and keeps the receiver owned", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(40);
        a.push(2);
        let first = a.get(0);
        let n = a.len();
        return first + n;
      }
    `,
      42,
    );
  });

  it("a parameter receiver borrows and the parameter is dropped at scope end", async () => {
    await runMain(
      `fn total(v: Array[i32]) -> i32 {
        let mut s = 0;
        let mut i = 0;
        while i < v.len() {
          s += v.get(i);
          i += 1;
        }
        return s;
      }
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(20);
        a.push(22);
        return total(a);
      }
    `,
      42,
    );
  });

  it("borrowed calls inside branches stay balanced on every path", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(5);
        let mut s = 0;
        if a.len() == 1 {
          s += a.get(0);
        } else {
          s += a.pop();
        }
        if a.len() == 2 {
          s += a.get(1);
        } else {
          s += 100;
        }
        return s;
      }
    `,
      105,
    );
  });

  it("argument evaluation between the receiver read and the call still borrows", async () => {
    // The receiver read sits a few instructions ahead of the call when a key
    // or value argument itself evaluates calls; the window holds only fresh
    // temps, so the borrowed rewrite stays valid.
    const source = `fn mkVal(n: i32) -> i32 {
      return n * 2;
    }
    fn main() -> i32 {
      let mut m: Map[i32, i32] = Map.new();
      let mut i = 0;
      while i < 4 {
        m.set(i + 0, mkVal(i));
        i += 1;
      }
      let mut s = m.len();
      for k in m.keys() {
        s += 1;
      }
      let mut a: Array[i32] = Array.new();
      a.push(mkVal(21));
      s += a.get(0);
      return s;
    }
    `;
    await runMain(source, 50);
    // And the IR confirms both call shapes picked the borrowed variant.
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const names = callsOf(result.ir!).map((c) => c.func);
    assert.ok(names.includes("rho_map_set_b"), "set with a called argument borrows");
    assert.ok(names.includes("rho_array_push_b"), "push with a called argument borrows");
    assert.ok(!names.includes("rho_map_set"));
    assert.ok(!names.includes("rho_array_push"));
  });

  // The scan window is BORROW_SCAN_LIMIT = 64 instructions after the receiver
  // read. Each `+1` in a const chain lowers to one binop — the substrate's
  // GVN commons the `1` itself — so a chain of N ones spans N-1 instructions
  // and tunes the call's scan offset by one per link; map.set's tag consts
  // and the match dispatch add a fixed prefix, which together reach offsets
  // 63, 64 (the last scanned slot), and 65 (one past the window).
  it("a call at scan offset 63 (inside the window) borrows", async () => {
    // The chain rides an opaque base (`m.len()`): an all-constant chain
    // would hand the whole sum to the constant-folding pass (constprop.ts)
    // and the call would land inside the window through no fault of the
    // scanner. N = 59 puts the call 63 instructions after the read.
    const key = Array(59).fill("1").join("+");
    const source = `fn main() -> i32 {
      let mut m: Map[i32, i32] = Map.new();
      let b = m.len();
      m.set(b + ${key}, 2);
      return match m.get(59) { Some(v) => v, None => 0 };
    }
    `;
    await runMain(source, 2);
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(callsOf(result.ir!).some((c) => c.func === "rho_map_set_b"), true);
    assert.equal(dupCount(result.ir!), 0, "borrowed receivers must not dup");
  });

  it("a call at scan offset 64 (the last scanned slot) borrows", async () => {
    // Opaque base for the same reason as the 63 case; N = 63 puts the call
    // exactly 64 instructions after the read.
    const elem = Array(63).fill("1").join("+");
    const source = `fn main() -> i32 {
      let mut a: Array[i32] = Array.new();
      let b = a.len();
      a.push(b + ${elem});
      return a.len();
    }
    `;
    await runMain(source, 1);
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(callsOf(result.ir!).some((c) => c.func === "rho_array_push_b"), true);
    assert.equal(dupCount(result.ir!), 0, "borrowed receivers must not dup");
  });

  it("a call at scan offset 65 (one past the window) keeps the owned dup path", async () => {
    // The consuming call sits one instruction beyond the scan cutoff: the
    // rewrite never fires, and the ordinary `dup receiver; owned call` pair
    // stays — correct and leak-free, just not borrowed. Opaque base as in
    // the 63 case; N = 61 puts the call 65 instructions after the read.
    const key = Array(61).fill("1").join("+");
    const source = `fn main() -> i32 {
      let mut m: Map[i32, i32] = Map.new();
      let b = m.len();
      m.set(b + ${key}, 2);
      return match m.get(61) { Some(v) => v, None => 0 };
    }
    `;
    await runMain(source, 2);
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(callsOf(result.ir!).some((c) => c.func === "rho_map_set"), true, "owned call kept");
    assert.equal(callsOf(result.ir!).some((c) => c.func === "rho_map_set_b"), false);
    assert.ok(dupCount(result.ir!) >= 1, "the owned path dups the receiver");
  });

  it("a value-selection if between the read and the call prices through (the branch-join window)", async () => {
    // An if-expression in the key argument puts an `if` instruction exactly
    // at the last scanned slot. The branch-join law prices through it: the
    // arms hold pure constants — nothing names the receiver temp, nothing
    // moves the receiver local — so the borrowed selection fires across the
    // join and the dup never happens. (The consuming call itself is far
    // past the window.)
    const key = Array(30).fill("1").join("+");
    const source = `fn main() -> i32 {
      let mut m: Map[i32, i32] = Map.new();
      let c = 1;
      m.set(${key} + (if c > 0 { 1 } else { 2 }), 2);
      return match m.get(31) { Some(v) => v, None => 0 };
    }
    `;
    await runMain(source, 2);
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(callsOf(result.ir!).some((c) => c.func === "rho_map_set_b"), true, "the borrowed twin across the join");
    assert.equal(dupCount(result.ir!), 0, "the branch-join window needs no dup");
  });

  it("an arm the branch-join law cannot price keeps the owned path", async () => {
    // A loop inside the arm re-runs whatever the window would have to
    // cover; the scan refuses and the dup stays.
    const source = `fn main() -> i32 {
      let mut m: Map[i32, i32] = Map.new();
      let c = 1;
      m.set((if c > 0 { let mut q = 0; while q < 3 { q += 1; } q } else { 2 }), 2);
      return match m.get(31) { Some(v) => v, None => 0 };
    }
    `;
    await runMain(source, 0);
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(callsOf(result.ir!).some((c) => c.func === "rho_map_set"), true, "owned call kept");
    assert.ok(dupCount(result.ir!) >= 1, "the owned path dups the receiver");
  });
});
