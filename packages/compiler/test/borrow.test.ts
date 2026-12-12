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
        let a: Array[i32] = array_new();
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

  it("a receiver temp consumed by the call keeps the owned path", async () => {
    const source = `fn make() -> Array[i32] {
        let a: Array[i32] = array_new();
        a.push(7);
        return a;
      }
      fn main() -> i32 {
        make().push(5);
        let a = make();
        return a.get(0) + a.len();
      }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const mainCalls = callsOf(result.ir!, "main");
    // `make()` is small enough to inline, so each push call site lands in
    // main twice: the inlined region's own `a.push(7)` on a reused local
    // (borrows, exactly as it did inside make's body), and the statement's
    // `make().push(5)` on the region's carrier — still a fresh owned temp
    // handed straight to the call (no loadLocal feeds it, so no borrowed
    // proof is available), so the callee drops it and the owned variant
    // stays. Before inlining landed, the same source produced the same owned
    // call from the un-inlined call result.
    const pushes = mainCalls.filter((c) => c.func.startsWith("rho_array_push"));
    // make() is called at two sites, so its region — and its borrowed
    // `a.push(7)` — appears twice; the statement's `make().push(5)` is the
    // one owned call.
    const borrowed = pushes.filter((c) => c.func === "rho_array_push_b");
    const owned = pushes.filter((c) => c.func === "rho_array_push");
    assert.equal(borrowed.length, 2, "each inlined region's reused local borrows");
    assert.equal(owned.length, 1, "consumed temp keeps the owned variant");
    assert.equal(owned[0]!.borrowRecv, undefined);
    // The reads of the second make()'s result local still borrow.
    assert.ok(mainCalls.some((c) => c.func === "rho_array_get_b"));
    // The array pushed on (7, then 5) dies with the call; the second
    // make()'s array reads back 7 of length 1 — 8, nothing left live.
    await runMain(source, 8);
  });

  it("a mutable-capture cell receiver keeps the owned path", async () => {
    const source = `fn main() -> i32 {
      let mut m: Map[i32, i32] = map_new();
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
        let a: Array[i64] = array_new();
        a.push(4294967297i64);
        a.set(0, 5i64);
        let x = a.get(0);
        let f: Array[f64] = array_new();
        f.push(0.5);
        let y = f.get(0);
        let m: Map[i32, i64] = map_new();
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
        "rho_map_get8_b",
      ],
      "width suffix stays next to the op; `_b` comes last",
    );
  });

  it("for-loop sequence receivers borrow (len + get + snapshots)", () => {
    const result = compile(
      `fn main() -> i32 {
        let a: Array[i32] = array_new();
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
        let m: Map[i32, i32] = map_new();
        m.set(3, 4);
        for k in m.keys() {
          s += k;
        }
        for v in m.values() {
          s += v;
        }
        let st: Set[i32] = set_new();
        st.add(5);
        for q in st {
          s += q;
        }
        let b = bytes_new();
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
    // The for-loop's len/get receivers and the snapshot helpers all borrow;
    // only the constructors (no receiver) stay owned.
    assert.equal(names.filter((n) => n === "rho_array_len").length, 0);
    assert.equal(names.filter((n) => n === "rho_array_get").length, 0);
    assert.equal(names.filter((n) => n === "rho_set_elems").length, 0);
    assert.equal(names.filter((n) => n === "rho_map_keys").length, 0);
    assert.equal(names.filter((n) => n === "rho_map_values").length, 0);
    assert.ok(names.includes("rho_array_len_b"));
    assert.ok(names.includes("rho_array_get_b"));
    assert.ok(names.includes("rho_set_elems_b"));
    assert.ok(names.includes("rho_map_keys_b"));
    assert.ok(names.includes("rho_map_values_b"));
    assert.ok(names.includes("rho_bytes_len_b"));
    assert.ok(names.includes("rho_bytes_get_b"));
  });
});

describe("borrow: runtime behavior per call shape", () => {
  // (a) Every collection builtin on a local reused after each call.
  it("reused local receiver: values correct, no leaks, RC balanced", async () => {
    await runMain(
      `fn main() -> i32 {
        let a: Array[i32] = array_new();
        a.push(1);
        a.push(2);
        a.set(1, 3);
        let mut s = a.get(0) + a.get(1);
        s += a.len();
        s += a.pop();
        let b = bytes_new();
        b.push(250);
        s += b.get(0) as i32;
        s += b.len();
        let m: Map[i32, i32] = map_new();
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
        let st: Set[i32] = set_new();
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

  // (b) Every receiver is an expression temp consumed by the call.
  it("consumed temp receiver: owned path, values correct, no leaks", async () => {
    await runMain(
      `fn mkA() -> Array[i32] {
        let a: Array[i32] = array_new();
        a.push(30);
        return a;
      }
      fn mkB() -> Bytes {
        let b = bytes_new();
        b.push(7);
        return b;
      }
      fn mkM() -> Map[i32, i32] {
        let m: Map[i32, i32] = map_new();
        m.set(1, 10);
        return m;
      }
      fn mkS() -> Set[i32] {
        let s: Set[i32] = set_new();
        s.add(2);
        return s;
      }
      fn main() -> i32 {
        let mut s = 0;
        mkA().push(1);
        let g = mkA().get(0);
        s += g;
        s += mkA().len();
        s += mkA().pop();
        mkB().push(9);
        s += mkB().get(0) as i32;
        s += mkB().len();
        mkM().set(2, 20);
        let gg = match mkM().get(1) { Some(v) => v, None => 0 };
        s += gg;
        if mkM().has(1) {
          s += 100;
        }
        s += mkM().len();
        if mkM().remove(1) {
          s += 200;
        }
        mkS().add(3);
        if mkS().has(2) {
          s += 1000;
        }
        s += mkS().len();
        if mkS().remove(2) {
          s += 2000;
        }
        return s;
      }
    `,
      // 30 + 30 + 30(pop) + 7 + 1 + 10 + 100 + 1 + 200 + 1000 + 1 + 2000
      3381,
    );
  });

  // (c) Every collection builtin inside a loop body.
  it("receivers inside a loop: values correct across iterations, no leaks", async () => {
    await runMain(
      `fn main() -> i32 {
        let a: Array[i32] = array_new();
        let b = bytes_new();
        let m: Map[i32, i32] = map_new();
        let st: Set[i32] = set_new();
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
        let mut m: Map[i32, i32] = map_new();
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
        let a: Array[i64] = array_new();
        a.push(4294967297i64);
        a.push(6i64);
        a.set(1, 7i64);
        let mut s: i64 = 0;
        s += a.get(0);
        s += a.get(1);
        s += a.pop();
        s += a.len() as i64;
        let f: Array[f64] = array_new();
        f.push(0.25);
        f.set(0, 1.5);
        let ok = f.get(0) == 1.5;
        f.pop();
        if f.len() == 0 && ok {
          s += 1i64;
        }
        let m: Map[i32, i64] = map_new();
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
        let mf: Map[string, f64] = map_new();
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
        let a: Array[i32] = array_new();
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
        let a: Array[i32] = array_new();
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
        let a: Array[i32] = array_new();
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
      let m: Map[i32, i32] = map_new();
      let mut i = 0;
      while i < 4 {
        m.set(i + 0, mkVal(i));
        i += 1;
      }
      let mut s = m.len();
      for k in m.keys() {
        s += 1;
      }
      let a: Array[i32] = array_new();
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
  // read. Each `+1` in a const chain lowers to two instructions (const, binop),
  // so a chain of N ones spans 1 + 2*(N-1) instructions and tunes the call's
  // scan offset by two per link; map.set's extra tag consts make the plain
  // offset odd (7) and array.push's even (2), which together reach offsets
  // 63, 64 (the last scanned slot), and 65 (one past the window).
  it("a call at scan offset 63 (inside the window) borrows", async () => {
    const key = Array(29).fill("1").join("+"); // call lands 63 instrs after the read
    const source = `fn main() -> i32 {
      let m: Map[i32, i32] = map_new();
      m.set(${key}, 2);
      return match m.get(29) { Some(v) => v, None => 0 };
    }
    `;
    await runMain(source, 2);
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(callsOf(result.ir!).some((c) => c.func === "rho_map_set_b"), true);
    assert.equal(dupCount(result.ir!), 0, "borrowed receivers must not dup");
  });

  it("a call at scan offset 64 (the last scanned slot) borrows", async () => {
    const elem = Array(32).fill("1").join("+"); // call lands exactly 64 instrs after the read
    const source = `fn main() -> i32 {
      let a: Array[i32] = array_new();
      a.push(${elem});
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
    // stays — correct and leak-free, just not borrowed.
    const key = Array(30).fill("1").join("+"); // call lands 65 instrs after the read
    const source = `fn main() -> i32 {
      let m: Map[i32, i32] = map_new();
      m.set(${key}, 2);
      return match m.get(30) { Some(v) => v, None => 0 };
    }
    `;
    await runMain(source, 2);
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(callsOf(result.ir!).some((c) => c.func === "rho_map_set"), true, "owned call kept");
    assert.equal(callsOf(result.ir!).some((c) => c.func === "rho_map_set_b"), false);
    assert.ok(dupCount(result.ir!) >= 1, "the owned path dups the receiver");
  });

  it("control flow at scan offset 64 (the cutoff lands mid-argument-chain) bails to the owned path", async () => {
    // An if-expression in the key argument puts an `if` instruction exactly at
    // the last scanned slot: the scan hits control flow at the boundary and
    // keeps the dup. (The consuming call itself is far past the window.)
    const key = Array(30).fill("1").join("+");
    const source = `fn main() -> i32 {
      let m: Map[i32, i32] = map_new();
      let c = 1;
      m.set(${key} + (if c > 0 { 1 } else { 2 }), 2);
      return match m.get(31) { Some(v) => v, None => 0 };
    }
    `;
    await runMain(source, 2);
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(callsOf(result.ir!).some((c) => c.func === "rho_map_set"), true, "owned call kept");
    assert.ok(dupCount(result.ir!) >= 1, "the owned path dups the receiver");
  });
});
