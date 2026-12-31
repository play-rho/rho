import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import {
  churnReading,
  revalidateWallPin,
  skipOnLoadedMachine,
  skipOnReloadedMachine,
  skipOnSaturatedMachine,
  skipWallPin,
} from "./wall-pins.js";
import {
  check,
  compile,
  compileProject,
  verifyRcBalance,
  IrModule,
  instantiateRho,
  offsetToLineCol,
  RhoExit,
  RhoOOM,
  TRAP_RECORD_ADDR,
  TRAP_KIND_OOM,
  TRAP_KIND_DIV_FAULT,
} from "../src/index.js";

/**
 * Compile `source`, run its main, and read the trap record the module left
 * after the (expected) trap — the runMain contract, one record read built in.
 */
async function recordOf(source: string): Promise<{ kind: number; index: number; length: number; offset: number }> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  try {
    (instance.exports["main"] as () => unknown)();
  } catch {
    // The trap is the point.
  }
  const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
  return {
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
    offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
  };
}

// A compiled module with a `main` imports `proc_exit` for its generated
// `_start` wrapper; these tests call `main` directly, so the shim never runs.
const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runMain<T = number>(source: string): Promise<{
  value: T;
  liveObjects: number;
  rcOk: boolean;
}> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);

  const { instance } = await WebAssembly.instantiate(result.wasm.slice(), IMPORTS);
  const main = instance.exports["main"] as () => T;
  const live = instance.exports["__rho_live_objects"] as () => number;
  assert.equal(typeof main, "function", "expected exported main function");
  const value = main();
  const liveObjects = live();
  return { value, liveObjects, rcOk: result.rcVerify!.ok };
}

describe("end-to-end wasm execution", () => {
  it("the empty program compiles, instantiates clean, and exports no functions", async () => {
    // `""` is a valid module with no items: the pipeline answers with a
    // module whose surface is exactly the runtime's own exports — memory,
    // the leak probe, the trap-law twin `__rho_trap_leaked` beside it, the
    // trap record's read side `rho_trap` and the memory statistics'
    // getters — and no `main`, so a host that calls into it finds nothing
    // to call and nothing leaks.
    const result = compile("", { path: "empty.rho" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.wasm, "expected wasm output");
    assert.equal(result.rcVerify?.ok, true, JSON.stringify(result.rcVerify?.diagnostics));
    const instance = await instantiateRho(result.wasm.slice(), () => {});
    assert.deepEqual(Object.keys(instance.exports).sort(), [
      "__rho_live_objects",
      "__rho_stats_allocs",
      "__rho_stats_frees",
      "__rho_stats_high_water",
      "__rho_stats_hist",
      "__rho_stats_live_bytes",
      "__rho_stats_pages",
      "__rho_trap_leaked",
      "memory",
      "rho_trap",
    ]);
    assert.equal(instance.exports["main"], undefined, "no main exists to call");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("executes i32 arithmetic, comparisons, and boolean logic", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let a = 10 + 5 * 4 - 6 / 2;
        let b = a % 10;
        if a == 27 && b == 7 && !(a < 0) {
          a + b
        } else {
          0
        }
      }
    `);
    assert.equal(value, 34);
  });

  it("executes i64 arithmetic", async () => {
    const { value } = await runMain<bigint>(`
      fn main() -> i64 {
        let a: i64 = 10000000000i64;
        let b: i64 = 2500000000i64;
        (a + b) * 2 - 5000000000
      }
    `);
    assert.equal(value, 20000000000n);
  });

  it("executes f32 and f64 arithmetic", async () => {
    const f32Res = await runMain<number>(`
      fn main() -> i32 {
        let x: f32 = 1.5f32;
        let y: f32 = 2.5f32;
        let r = -(x + y) * 2.0f32;
        if r == -8.0f32 { r as i32 } else { 999 }
      }
    `);
    assert.equal(f32Res.value, -8);

    const f64Res = await runMain<number>(`
      fn main() -> i32 {
        let x = 3.5;
        let y = 1.5;
        let r = (x + y) / 2.0;
        if r == 2.5 { 1 } else { 0 }
      }
    `);
    assert.equal(f64Res.value, 1);
  });

  it("executes if/else expressions and else-if chains", async () => {
    const { value } = await runMain(`
      fn classify(n: i32) -> i32 {
        if n < 0 {
          -1
        } else if n == 0 {
          0
        } else {
          1
        }
      }

      fn main() -> i32 {
        classify(-5) * 100 + classify(0) * 10 + classify(42)
      }
    `);
    assert.equal(value, -99);
  });

  it("executes if/else chains whose branch blocks all return early, in an i64 fn", async () => {
    // Every branch block ends in `return` (no tail expression), so each
    // branch writes a default into the if's destination carrier. That default
    // must carry the carrier's own wasm type, or the module fails validation.
    const { value, liveObjects } = await runMain<bigint>(`
      fn sign(n: i64) -> i64 {
        if n > 0 {
          return 1;
        } else if n < 0 {
          return -1;
        } else {
          return 0;
        }
      }

      fn main() -> i64 {
        return sign(9) + sign(-9) * 10 + sign(0) * 100;
      }
    `);
    // 1 + (-1) * 10 + 0 = -9
    assert.equal(value, -9n);
    assert.equal(liveObjects, 0);
  });

  it("executes while loops with break, continue, and compound assignments", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut sum = 0;
        let mut i = 0;
        while i < 20 {
          i += 1;
          if i % 2 == 0 {
            continue;
          }
          if i > 10 {
            break;
          }
          sum += i;
        }
        sum
      }
    `);
    // Odd numbers <= 10: 1 + 3 + 5 + 7 + 9 = 25
    assert.equal(value, 25);
  });

  it("executes recursive functions (fibonacci and factorial)", async () => {
    const { value } = await runMain(`
      fn fib(n: i32) -> i32 {
        if n <= 1 {
          return n;
        }
        fib(n - 1) + fib(n - 2)
      }

      fn fact(n: i32) -> i32 {
        if n <= 1 { 1 } else { n * fact(n - 1) }
      }

      fn main() -> i32 {
        fib(10) + fact(5)
      }
    `);
    // fib(10) = 55, fact(5) = 120
    assert.equal(value, 175);
  });

  it("executes struct construction, field access, mutation, and nested structs with zero leaks", async () => {
    const { value, liveObjects, rcOk } = await runMain(`
      struct Vec2 {
        x: i32,
        y: i32,
      }

      struct Segment {
        start: Vec2,
        end: Vec2,
      }

      fn make_vec(x: i32, y: i32) -> Vec2 {
        Vec2 { x: x, y: y }
      }

      fn manhattan(s: Segment) -> i32 {
        let dx = s.end.x - s.start.x;
        let dy = s.end.y - s.start.y;
        dx + dy
      }

      fn main() -> i32 {
        let mut a = make_vec(1, 2);
        a.x += 4;
        let b = make_vec(10, 20);
        let seg = Segment { start: a, end: b };
        manhattan(seg)
      }
    `);
    // a = (5, 2), b = (10, 20) => dx=5, dy=18 => 23
    assert.equal(value, 23);
    assert.equal(rcOk, true);
    assert.equal(liveObjects, 0, "all heap structs should be dropped to zero live objects");
  });

  it("executes enum construction and match with Option-like payload extraction", async () => {
    const { value, liveObjects, rcOk } = await runMain(`
      enum IntOption {
        Some(i32),
        None,
      }

      fn safe_div(a: i32, b: i32) -> IntOption {
        if b == 0 {
          IntOption.None
        } else {
          IntOption.Some(a / b)
        }
      }

      fn unwrap_or(opt: IntOption, fallback: i32) -> i32 {
        match opt {
          IntOption.Some(v) => v,
          IntOption.None => fallback,
        }
      }

      fn main() -> i32 {
        let ok = safe_div(84, 2);
        let err = safe_div(10, 0);
        unwrap_or(ok, -1) + unwrap_or(err, 100)
      }
    `);
    assert.equal(value, 142);
    assert.equal(rcOk, true);
    assert.equal(liveObjects, 0, "all heap enums should be dropped to zero live objects");
  });

  it("handles enums carrying heap struct payloads and frees nested objects cleanly", async () => {
    const { value, liveObjects } = await runMain(`
      struct Boxed {
        val: i64,
      }

      enum MaybeBox {
        Just(Boxed),
        Empty,
      }

      fn read_or_zero(m: MaybeBox) -> i64 {
        match m {
          MaybeBox.Just(b) => b.val,
          MaybeBox.Empty => 0i64,
        }
      }

      fn main() -> i64 {
        let m1 = MaybeBox.Just(Boxed { val: 9999999999i64 });
        let m2 = MaybeBox.Empty;
        read_or_zero(m1) + read_or_zero(m2)
      }
    `);
    assert.equal(value, 9999999999n);
    assert.equal(liveObjects, 0);
  });

  it("allocates and drops structs repeatedly in a loop without leaks or crashes", async () => {
    const { value, liveObjects, rcOk } = await runMain(`
      struct Node {
        id: i32,
        weight: i32,
      }

      fn main() -> i32 {
        let mut acc = 0;
        let mut current = Node { id: 0, weight: 0 };
        let mut i = 1;
        while i <= 500 {
          current = Node { id: i, weight: i * 2 };
          acc += current.id;
          i += 1;
        }
        acc + current.weight
      }
    `);
    // sum(1..500) = 125250, last weight = 1000 => 126250
    assert.equal(value, 126250);
    assert.equal(rcOk, true);
    assert.equal(liveObjects, 0, "loop allocations should all be dropped cleanly");
  });

  it("verifyRcBalance rejects unbalanced IR with leaked heap slots", () => {
    const leakIr: IrModule = {
      structs: [],
      enums: [],
      funcs: [
        {
          name: "leaker",
          params: [],
          locals: [
            {
              index: 0,
              name: "leakedStr",
              type: { kind: "prim", name: "string", wasm: "i32", heap: true },
              wasm: "i32",
              heap: true,
              isParam: false,
              isTemp: false,
            },
          ],
          retType: { kind: "prim", name: "unit", wasm: "none", heap: false },
          wasmRet: "none",
          body: [{ k: "loadStaticString", dst: 0, dataOffset: 0, len: 5 }],
        },
      ],
      stringPool: { bytes: Uint8Array.of(104, 101, 108, 108, 111), entries: new Map() },
      heapStart: 80,
    };

    const res = verifyRcBalance(leakIr);
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) => d.message.includes("unbalanced RC")));
  });

  it("short-circuits && and || without evaluating right-hand side", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let a = false && (1 / 0 == 0);
        let b = true || (1 / 0 == 0);
        if !a && b { 1 } else { 0 }
      }
    `);
    assert.equal(value, 1);
  });

  it("drops heap objects cleanly on early return, break, continue, and heap field mutation", async () => {
    const { value, liveObjects, rcOk } = await runMain(`
      struct Item { val: i32 }
      struct Holder { item: Item }

      fn find_target(limit: i32) -> i32 {
        let mut h = Holder { item: Item { val: 0 } };
        let mut i = 0;
        while i < limit {
          i += 1;
          let tmp = Item { val: i * 10 };
          if i == 2 {
            continue;
          }
          h.item = tmp;
          if i == 4 {
            return h.item.val;
          }
        }
        h.item.val
      }

      fn main() -> i32 {
        let s = "hello rho";
        let mut p = Item { val: 7 };
        p = p;
        find_target(10) + p.val
      }
    `);
    assert.equal(value, 47);
    assert.equal(rcOk, true);
    assert.equal(liveObjects, 0, "all heap objects including strings and mutated fields should be freed");
  });

  it("supports unqualified enum constructors and patterns", async () => {
    const { value, liveObjects } = await runMain(`
      enum Opt { Some(i32), None }
      fn get(o: Opt) -> i32 {
        match o {
          Some(x) => x + 1,
          None => 0,
        }
      }
      fn main() -> i32 {
        get(Some(41)) + get(Opt.None)
      }
    `);
    assert.equal(value, 42);
    assert.equal(liveObjects, 0);
  });

  it("executes an exclusive range for loop", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut sum = 0;
        for i in 0..10 {
          sum += i;
        }
        sum
      }
    `);
    // 0 + 1 + ... + 9
    assert.equal(value, 45);
  });

  it("executes an inclusive range for loop", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut sum = 0;
        for i in 1..=10 {
          sum += i;
        }
        sum
      }
    `);
    // 1 + 2 + ... + 10
    assert.equal(value, 55);
  });

  it("executes an i64 range for loop across 32-bit bounds", async () => {
    const { value } = await runMain<bigint>(`
      fn main() -> i64 {
        let mut last: i64 = 0i64;
        let mut count: i64 = 0i64;
        for i in 4294967290i64..4294967296i64 {
          last = i;
          count += 1i64;
        }
        last * 1000i64 + count
      }
    `);
    // six iterations 4294967290..=4294967295
    assert.equal(value, 4294967295000n + 6n);
  });

  it("terminates an inclusive i64 range ending at i64 max without wrapping", async () => {
    const { value } = await runMain<bigint>(`
      fn main() -> i64 {
        let mut count: i64 = 0i64;
        for i in 9223372036854775805i64..=9223372036854775807i64 {
          count += 1i64;
        }
        count
      }
    `);
    // Stepping past i64 max would wrap negative and loop forever; the loop
    // must instead run exactly three iterations and stop.
    assert.equal(value, 3n);
  });

  it("executes a byte range for loop", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let lo: byte = 0;
        let hi: byte = 10;
        let mut total: byte = 0;
        for b in lo..=hi {
          total += b;
        }
        total as i32
      }
    `);
    assert.equal(value, 55);
  });

  it("runs an empty range zero times in both directions", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut ran = 0;
        for i in 5..2 {
          ran += 1;
        }
        for j in 3..3 {
          ran += 10;
        }
        for k in 9byte..=2byte {
          ran += 100;
        }
        ran
      }
    `);
    assert.equal(value, 0);
  });

  it("iterates an Array[i32] with a for loop", async () => {
    const { value, liveObjects, rcOk } = await runMain(`
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(7);
        a.push(8);
        a.push(9);
        let mut sum = 0;
        for v in a {
          sum += v;
        }
        sum
      }
    `);
    assert.equal(value, 24);
    assert.equal(rcOk, true);
    assert.equal(liveObjects, 0);
  });

  it("iterates an Array[string] with a for loop and drops every element binding", async () => {
    const { value, liveObjects, rcOk } = await runMain(`
      fn main() -> i32 {
        let mut words: Array[string] = Array.new();
        words.push("alpha");
        words.push("beta");
        words.push("gamma");
        let mut total = 0;
        for w in words {
          total += w.len();
        }
        total
      }
    `);
    // 5 + 4 + 5
    assert.equal(value, 14);
    assert.equal(rcOk, true);
    assert.equal(liveObjects, 0, "each per-iteration string binding must be dropped");
  });

  it("iterates an Array of heap structs and frees them all", async () => {
    const { value, liveObjects, rcOk } = await runMain(`
      struct P { x: i32, y: i32 }

      fn main() -> i32 {
        let mut ps: Array[P] = Array.new();
        ps.push(P { x: 1, y: 2 });
        ps.push(P { x: 10, y: 20 });
        let mut acc = 0;
        for p in ps {
          acc += p.x + p.y;
        }
        acc
      }
    `);
    assert.equal(value, 33);
    assert.equal(rcOk, true);
    assert.equal(liveObjects, 0);
  });

  it("executes nested for loops", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut acc = 0;
        for i in 0..4 {
          for j in 0..=i {
            acc += j;
          }
        }
        acc
      }
    `);
    // 0 + (0+1) + (0+1+2) + (0+1+2+3)
    assert.equal(value, 10);
  });

  it("executes break and continue inside a range for loop", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut sum = 0;
        for i in 0..20 {
          if i % 2 == 0 {
            continue;
          }
          if i > 9 {
            break;
          }
          sum += i;
        }
        sum
      }
    `);
    // odd numbers up to 9: 1 + 3 + 5 + 7 + 9
    assert.equal(value, 25);
  });

  it("executes break and continue inside an array for loop", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut words: Array[string] = Array.new();
        words.push("aa");
        words.push("skip");
        words.push("bb");
        words.push("stop");
        words.push("cc");
        let mut total = 0;
        for w in words {
          if w == "skip" {
            continue;
          }
          if w == "stop" {
            break;
          }
          total += w.len();
        }
        total
      }
    `);
    // "aa" and "bb" only
    assert.equal(value, 4);
    assert.equal(liveObjects, 0);
  });

  it("advances an inclusive range past continue without wrapping", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut sum = 0;
        for i in 0..=6 {
          if i % 2 == 1 {
            continue;
          }
          sum += i;
        }
        sum
      }
    `);
    // 0 + 2 + 4 + 6
    assert.equal(value, 12);
  });

  it("returns from inside a for loop and drops loop state", async () => {
    const { value, liveObjects, rcOk } = await runMain(`
      fn first_ge(a: Array[i32], limit: i32) -> i32 {
        for v in a {
          if v >= limit {
            return v;
          }
        }
        -1
      }

      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(3);
        a.push(10);
        a.push(40);
        first_ge(a, 10) * 10 + first_ge(a, 100) + 1
      }
    `);
    // 10 * 10 + (-1) + 1
    assert.equal(value, 100);
    assert.equal(rcOk, true);
    assert.equal(liveObjects, 0);
  });

  it("evaluates range bounds and the array expression exactly once at loop entry", async () => {
    const { value, liveObjects } = await runMain(`
      fn shrink(mut a: Array[i32]) -> i32 {
        let _ = a.pop();
        a.len()
      }

      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(1);
        a.push(2);
        a.push(3);
        a.push(4);
        let mut sum = 0;
        // shrink(a) removes one element and returns the new length; if the
        // bound were re-evaluated per iteration it would shrink mid-loop.
        for i in 0..shrink(a) {
          sum += i;
        }
        sum * 10 + a.len()
      }
    `);
    // bound = 3 once: i = 0,1,2 => sum 3; the array keeps its 3 remaining elements
    assert.equal(value, 33);
    assert.equal(liveObjects, 0);
  });

  it("shadows an outer variable with the for loop variable", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let i = 100;
        let mut sum = 0;
        for i in 0..3 {
          sum += i;
        }
        sum + i
      }
    `);
    // loop adds 0+1+2, outer i stays 100
    assert.equal(value, 103);
  });
});

describe("bitwise operators, shifts, compound assignments, and the byte law", () => {
  it("executes bitwise and shift operators on i32", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let a = 12 & 10;        // 8
        let b = a | 3;          // 11
        let c = b ^ 7;          // 12
        let d = c << 2;         // 48
        let e = d >> 2;         // 12
        e
      }
    `);
    assert.equal(value, 12);
  });

  it("executes bitwise and shift operators on i64", async () => {
    const { value } = await runMain<bigint>(`
      fn main() -> i64 {
        let a: i64 = 0xF0F0i64;
        let b: i64 = 0x0FF0i64;
        let c = a & b;          // 0x00F0
        let d = a ^ b;          // 0xFF00
        let e = c | d;          // 0xFFF0
        let f = e << 4;         // 0xFFF0
        let g = f >> 4;
        g & 0xFFFFi64
      }
    `);
    assert.equal(value, 0xFFF0n);
  });

  it("shifts i32 and i64 right arithmetically (sign-propagating)", async () => {
    const i32Res = await runMain(`
      fn main() -> i32 {
        -8 >> 1
      }
    `);
    assert.equal(i32Res.value, -4);

    const i64Res = await runMain<bigint>(`
      fn main() -> i64 {
        -8i64 >> 1
      }
    `);
    assert.equal(i64Res.value, -4n);

    const signBits = await runMain(`
      fn main() -> i32 {
        let mut x = -1;
        x >>= 20;
        x
      }
    `);
    assert.equal(signBits.value, -1);
  });

  it("wraps i32 shift counts modulo 32 like wasm", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        1 << 33
      }
    `);
    assert.equal(value, 2);
  });

  it("accepts shift counts of any int type for any int left operand", async () => {
    // The count keeps its flexible law (any int type), and the pair law
    // widens the LEFT operand to the count's width when the count is wider:
    // `16 >> n` and `200 << n` are i64 shifts answering i64.
    const { value } = await runMain(`
      fn main() -> i32 {
        let n: i64 = 2;
        let a = 16 >> n;        // i32 left, i64 count: 4, as i64
        let m = 3;
        let b: i64 = 5i64 << m; // i64 left, i32 count: 40
        let c = 200 << n;       // byte left, i64 count: 800, as i64
        if a == 4 && b == 40 && c == 800 { 1 } else { 0 }
      }
    `);
    assert.equal(value, 1);
  });

  it("groups shifts, bitwise, comparison, and logical precedence correctly", async () => {
    // Binding tightest to loosest: << >>, &, ^, |, comparisons, ==/!=, &&, ||.
    const { value } = await runMain(`
      fn main() -> i32 {
        let chain = 1 | 2 ^ 3 & 4;        // 1 | (2 ^ (3 & 4)) = 3
        let shift = 1 << 2 + 3;           // 1 << (2 + 3) = 32
        let cmp = 12 & 1 << 2 == 4;       // ((12 & (1 << 2)) == 4) = true
        let logic = cmp && 4 | 1 > 2;     // cmp && ((4 | 1) > 2) = true
        if chain == 3 && shift == 32 && logic { 1 } else { 0 }
      }
    `);
    assert.equal(value, 1);
  });

  it("executes every compound assignment operator on i32", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut x = 7;
        x *= 3;   // 21
        x /= 2;   // 10
        x %= 4;   // 2
        x <<= 4;  // 32
        x >>= 1;  // 16
        x |= 3;   // 19
        x &= 30;  // 18
        x ^= 5;   // 23
        x += 2;   // 25
        x -= 5;   // 20
        x
      }
    `);
    assert.equal(value, 20);
  });

  it("executes compound assignments on i64 with counts of either width", async () => {
    const { value } = await runMain<bigint>(`
      fn main() -> i64 {
        let mut x: i64 = 1i64;
        let mut n = 5;
        x <<= n;          // i32 count on an i64 place: 32
        x |= 3i64;        // 35
        x ^= 7i64;        // 36
        x >>= 2;          // 9
        x
      }
    `);
    assert.equal(value, 9n);
  });

  it("masks byte+byte results to the low 8 bits; widened operands compute in i32", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let b: byte = 200;
        let sum = b + 100;   // the literal adapts to byte: 300 & 0xFF = 44
        let zero: byte = 255 + 1;  // 0
        let narrowed = b + (100 as byte); // byte + byte: 300 & 0xFF = 44
        let widened = b << 1; // the shift's left side widens: 400 as i32
        let back = 0 - 1;    // i32 stays -1; the byte law is byte-only
        if sum == 44 && zero == 0 && narrowed == 44 && widened == 400 && back == -1 { 1 } else { 0 }
      }
    `);
    assert.equal(value, 1);
  });

  it("keeps 0 - 1 == 255 and unary negation inside byte", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let z: byte = 0;
        let m = z - 1;   // 255
        let five: byte = 5;
        let neg = -five; // 251
        if m == 255 && neg == 251 { 1 } else { 0 }
      }
    `);
    assert.equal(value, 1);
  });

  it("shifts byte right logically (zeros shift in)", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let b: byte = 200;
        let hi = b >> 1;      // 100, not sign-extended
        let allOnes: byte = 255;
        let low = allOnes >> 1; // 127, not -1 / 255
        if hi == 100 && low == 127 { 1 } else { 0 }
      }
    `);
    assert.equal(value, 1);
  });

  it("masks byte results returned from a -> byte function", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        if double(200) == 144 && mix(200, 100) == 44 { 1 } else { 0 }
      }

      fn double(b: byte) -> byte {
        b + b
      }

      fn mix(a: byte, b: byte) -> byte {
        a + b
      }
    `);
    assert.equal(value, 1);
  });

  it("masks byte compound assignments on locals and struct fields", async () => {
    const { value } = await runMain(`
      struct Holder { v: byte }

      fn main() -> i32 {
        let mut b: byte = 200;
        b += 100;   // 44
        let step1 = b;
        b <<= 1;    // 88
        let step2 = b;
        b ^= 255;   // 167 (255 - 88)
        let step3 = b;
        b >>= 2;    // 41 (logical)
        let step4 = b;

        let mut h = Holder { v: 250 };
        h.v += 10;  // 4
        h.v *= 2;   // 8

        if step1 == 44 && step2 == 88 && step3 == 167 && step4 == 41
          && h.v == 8 { 1 } else { 0 }
      }
    `);
    assert.equal(value, 1);
  });

  it("interpolates masked byte values as decimal 0..255", async () => {
    let out = "";
    const source = `
      fn main() {
        let b: byte = 200;
        let c = b + b;
        let d: byte = 255 + 1;
        println("c=\${c}");
        println("d=\${d}");
      }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), (text) => (out += text));
    (instance.exports["main"] as () => void)();
    assert.equal(out, "c=144\nd=0\n");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

describe("cast expressions (`as`)", () => {
  it("converts i32 to i64 (sign-extend) and i64 to i32 (wrap)", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let big: i64 = 5000000000i64;
        let neg: i64 = -3000000000i64;
        let up = 2000000000 as i64;
        let i32Min = -2147483648;
        let upNeg = i32Min as i64;
        if big as i32 == 705032704 { 1 } else { 0 }
          + if neg as i32 == 1294967296 { 10 } else { 0 }
          + if up == 2000000000i64 { 100 } else { 0 }
          + if upNeg == -2147483648i64 { 1000 } else { 0 }
      }
    `);
    assert.equal(value, 1111);
    assert.equal(liveObjects, 0);
  });

  it("saturates float to i32: truncate toward zero, NaN to 0, range clamped", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let nan = 0.0 / 0.0;
        let huge = 1e300;
        let tiny = -1e300;
        let towardZero = -1.9;
        let negF32 = -3.9f32;
        if 3.9 as i32 == 3 { 1 } else { 0 }
          + if negF32 as i32 == -3 { 10 } else { 0 }
          + if towardZero as i32 == -1 { 100 } else { 0 }
          + if nan as i32 == 0 { 1000 } else { 0 }
          + if huge as i32 == 2147483647 { 10000 } else { 0 }
          + if tiny as i32 == -2147483647 - 1 { 100000 } else { 0 }
      }
    `);
    assert.equal(value, 111111);
    assert.equal(liveObjects, 0);
  });

  it("saturates float to i64: truncate toward zero, NaN to 0, range clamped", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let nan = 0.0 / 0.0;
        let huge = 1e300;
        let tiny = -1e300;
        let towardZero = -3.9;
        let exact = 1e10;
        if 3.9 as i64 == 3i64 { 1 } else { 0 }
          + if towardZero as i64 == -3i64 { 10 } else { 0 }
          + if nan as i64 == 0i64 { 100 } else { 0 }
          + if huge as i64 == 9223372036854775807i64 { 1000 } else { 0 }
          + if tiny as i64 < -9223372036854775807i64 { 10000 } else { 0 }
          + if exact as i64 == 10000000000i64 { 100000 } else { 0 }
      }
    `);
    assert.equal(value, 111111);
    assert.equal(liveObjects, 0);
  });

  it("converts i32 and i64 to f32 and f64 (verified through int round-trips)", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let neg = -8;
        let neg64 = -8i64;
        let a = 7 as f64;
        let b = 7 as f32;
        let c = 10000000000i64 as f64;
        let d = 9765625i64 as f32;
        let e = neg as f64;
        let f = neg64 as f32;
        if a as i32 == 7 && b as i32 == 7 { 1 } else { 0 }
          + if c as i64 == 10000000000i64 && d as i64 == 9765625i64 { 10 } else { 0 }
          + if e as i32 == -8 && f as i64 == -8i64 { 100 } else { 0 }
      }
    `);
    assert.equal(value, 111);
    assert.equal(liveObjects, 0);
  });

  it("promotes f32 to f64 and demotes f64 to f32", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let x = 2.5f32;
        let up = x as f64;
        let down = 6.25 as f32;
        if up as i64 == 2i64 && up as i64 == 2i64 { 1 } else { 0 }
          + if down as i32 == 6 && down as i32 == 6 { 10 } else { 0 }
      }
    `);
    assert.equal(value, 11);
    assert.equal(liveObjects, 0);
  });

  it("zero-extends byte into i32 and i64", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let b: byte = 255;
        let zero: byte = 0;
        if b as i32 == 255 && zero as i32 == 0 { 1 } else { 0 }
          + if b as i64 == 255i64 && zero as i64 == 0i64 { 10 } else { 0 }
      }
    `);
    assert.equal(value, 11);
    assert.equal(liveObjects, 0);
  });

  // byte -> f32/f64: the UNSIGNED conversion. Byte is unsigned 0..255, so
  // every value is exactly representable and 255 lands on 255.0 — bit-exact
  // through toBits (the signed conversion would have produced -1.0).
  it("converts byte into f32 and f64 with the unsigned conversion, edge values bit-exact", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let b: byte = 255;
        let zero: byte = 0;
        let mid: byte = 200;
        let f32Bits = b as f32;
        let f64Bits = b as f64;
        // 255.0f32 = 0x437F0000 = 1132462080; 255.0f64 = 0x407FE00000000000
        if f32Bits.toBits() == 1132396544 { 1 } else { 0 }
          + if f64Bits.toBits() == 4643176031446892544i64 { 10 } else { 0 }
          + if (zero as f32).toBits() == 0 && (zero as f64).toBits() == 0i64 { 100 } else { 0 }
          + if (mid as f32).toBits() == 1128792064 { 1000 } else { 0 }
          + if (mid as f64).toBits() == 4641240890982006784i64 { 10000 } else { 0 }
          + if b as f64 == 255.0 && (b as f32) as f64 == 255.0 { 100000 } else { 0 }
      }
    `);
    assert.equal(value, 111111);
    assert.equal(liveObjects, 0);
  });

  it("masks i32 and i64 into byte with the low 8 bits", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let neg = -1;
        let neg64 = -1i64;
        if 300 as byte == 44 { 1 } else { 0 }
          + if neg as byte == 255 && neg64 as byte == 255 { 10 } else { 0 }
          + if 256 as byte == 0 && 65 as byte == 65 { 100 } else { 0 }
      }
    `);
    assert.equal(value, 111);
    assert.equal(liveObjects, 0);
  });

  it("saturates float into byte in 0..255: NaN to 0, negatives to 0, 300.9 to 255", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let nan = 0.0 / 0.0;
        let neg = -5.0;
        let negF = -1.5f32;
        if 300.9 as byte == 255 { 1 } else { 0 }
          + if neg as byte == 0 && nan as byte == 0 { 10 } else { 0 }
          + if 42.7 as byte == 42 { 100 } else { 0 }
          + if 300.5f32 as byte == 255 && negF as byte == 0 && 1e10f32 as byte == 255 { 1000 } else { 0 }
      }
    `);
    assert.equal(value, 1111);
    assert.equal(liveObjects, 0);
  });

  it("maps byte to char as Latin-1 and char to i32/byte", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let latin = 200 as byte as char;
        if latin as i32 == 200 && latin == '\\xc8' { 1 } else { 0 }
          + if 'A' as i32 == 65 && '\\n' as i32 == 10 { 10 } else { 0 }
          + if 'é' as i32 == 233 { 100 } else { 0 }
      }
    `);
    assert.equal(value, 111);
    assert.equal(liveObjects, 0);
  });

  it("keeps the full Unicode scalar value in char to i32, including outside the BMP", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let glyph = '𝕏';
        if glyph as i32 == 120143 { 1 } else { 0 }
          + if ('A' as byte) == 65 && (glyph as byte) == 79 { 10 } else { 0 }
      }
    `);
    assert.equal(value, 11);
    assert.equal(liveObjects, 0);
  });

  it("lets casts compose with field access, calls, chains, and binary operators", async () => {
    const { value, liveObjects } = await runMain(`
      struct Scaled { v: i64, scale: i64 }

      fn scaleTen(x: i32) -> i32 {
        x * 10
      }

      fn main() -> i32 {
        let p = Scaled { v: 7i64, scale: 3i64 };
        let a = p.scale as i32 + 1;
        let b = scaleTen(4) as byte;
        let c = (a + b as i32) as i64 + 1;
        let d = 9 as i64;
        let e = x2(21 as i64) as i32;
        if a == 4 && b == 40 && c == 45i64 && d == 9i64 { 1 } else { 0 }
          + if e == 42 && (p.v as i32) == 7 { 10 } else { 0 }
      }

      fn x2(v: i64) -> i64 {
        v * 2
      }
    `);
    assert.equal(value, 11);
    assert.equal(liveObjects, 0);
  });
});

describe("end-to-end closures and function values", () => {
  it("compiles and runs closures, captures, and fn-typed values with no leaks", async () => {
    const { value, liveObjects } = await runMain(`
      struct Calc { f: (i32) -> i32, label: string }

      enum Op {
        Map((i32) -> i32),
        Id,
      }

      fn twice(x: i32) -> i32 { return x * 2; }

      fn apply(f: (i32) -> i32, v: i32) -> i32 { return f(v); }

      fn makeAdder(base: i32) -> (i32) -> i32 {
        return fn(x: i32) -> i32 { return base + x; };
      }

      fn runOp(op: Op, v: i32) -> i32 {
        match op {
          Map(g) => g(v),
          Id => v,
        }
      }

      fn main() -> i32 {
        // closure via variable, fn value, fn-typed parameter
        let f = fn(x: i32) -> i32 { return x + 1; };
        let mut sum = f(1) + apply(twice, 10);

        // string capture with later use of the original
        let greeting = "hey";
        let greet = fn() -> i32 { return greeting.len(); };
        sum += greet() + greeting.len();

        // escaping closure returned from a call
        let adder = makeAdder(500);
        sum += adder(30);

        // closures in a struct field and an array
        let mut calc = Calc { f: fn(x: i32) -> i32 { return x * 3; }, label: "x3" };
        sum += calc.f(2);
        calc = Calc { f: fn(x: i32) -> i32 { return x * 4; }, label: "x4" };
        sum += calc.f(2);
        let mut fns: Array[(i32) -> i32] = Array.new();
        fns.push( fn(x: i32) -> i32 { return x * 5; });
        sum += fns.get( 0)(2);

        // closure in an enum payload
        sum += runOp(Op.Map(fn(x: i32) -> i32 { return x * 6; }), 2);

        // closures created per iteration capture that iteration's value
        let mut loopFns: Array[(i32) -> i32] = Array.new();
        for i in 0..3 {
          loopFns.push( fn(x: i32) -> i32 { return x + i * 100; });
        }
        for i in 0..3 {
          sum += loopFns.get( i)(1);
        }

        // chained captures through nested closures
        let chain = fn(a: i32) -> (i32) -> i32 {
          return fn(b: i32) -> i32 { return a + b; };
        };
        sum += chain(10)(20);
        sum
      }
    `);
    // 2 + 20 + (3 + 3) + 530 + 6 + 8 + 10 + 12 + (1 + 101 + 201) + 30
    assert.equal(value, 927);
    assert.equal(liveObjects, 0);
  });

  it("runs a closure stored in a Map value and reports no leaks", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut m: Map[i32, () -> i32] = Map.new();
        m.set( 1, fn() -> i32 { return 7; });
        let mut s = 0;
        match m.get( 1) {
          Some(g) => { s += g(); }
          None => { s += 1; }
        }
        s
      }
    `);
    assert.equal(value, 7);
    assert.equal(liveObjects, 0);
  });

  it("the Op fixture's enum rides the guarded inline layout and its death releases the fn and the env", async () => {
    // The audit's layout fact for this fixture: the enum's payload slot
    // carries the fn value (a heap handle), so the user-declared enum
    // qualifies INLINE — the guarded lever's tag word plus the guarded
    // handle word, no heap record — and the frame-end walk's dropGuarded
    // releases the word under the enum's own tag. The disposal chain then
    // runs the whole way down: the fn value's closure object dies with the
    // word, and the env's heap capture releases with the closure. The pins:
    // the layout off the compile IR, the value through a copy of the enum,
    // and the live count after the frame slot's death.
    const layoutSource = `
      struct Bx { v: i32 }
      enum Op { Map(() -> i32), Id }
      fn main() -> i32 { 0 }
    `;
    const layout = compile(layoutSource);
    assert.equal(layout.ok, true, JSON.stringify(layout.diagnostics));
    const ir = layout.ir!;
    const op = ir.enums.find((e) => e.name === "Op")!;
    assert.ok(op !== undefined, "the fixture declares Op");
    assert.equal(op.inline, true, "Op rides the guarded inline layout");
    assert.equal(op.variants[0]!.slots[0]!.heap, true, "Op.Map's slot is the guarded heap handle");
    const { value, liveObjects } = await runMain(`
      struct Bx { v: i32 }
      enum Op { Map(() -> i32), Id }
      fn run(op: Op) -> i32 {
        match op {
          Map(g) => g(),
          Id => 0,
        }
      }
      fn main() -> i32 {
        let b = Bx { v: 42 };
        let op = Op.Map(fn() -> i32 { b.v });
        let op2 = op;
        run(op) * 10 + run(op2)
      }
    `);
    assert.equal(value, 462);
    assert.equal(liveObjects, 0, "the enum's death released the fn value and the env's capture");
  });

  it("rejects comparing function values with ==", () => {
    const res = check(`
      fn twice(x: i32) -> i32 { return x * 2; }
      fn main() -> i32 {
        let f = twice;
        if f == f { return 1; }
        return 0;
      }
    `);
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) => d.message.includes("function values cannot be compared")));
  });
});

describe("a user declaration shadows the builtin of the same name (runs)", () => {
  it("calls the user's fn, not the builtin, inside the declaring module", async () => {
    // The builtin takes 0 arguments and answers Array[T]; the user's takes
    // one and answers i32 — the call's result proves whose body ran.
    const { value, liveObjects } = await runMain(`
      fn array_new(x: i32) -> i32 { return x + 100; }
      fn main() -> i32 { return array_new(3); }
    `);
    assert.equal(value, 103);
    assert.equal(liveObjects, 0);
  });

  it("a module that never declares the name still reaches the builtin", async () => {
    // lib.rho's array_new lives under `lib.array_new`, so the root's bare
    // call keeps reaching the builtin while lib's own qualified call runs
    // lib's body.
    const project = compileProject(
      'import "lib";\nfn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(9);\n  return a.len() * 10 + lib.array_new(1);\n}',
      { resolve: (path) => (path === "lib.rho" ? "pub fn array_new(x: i32) -> i32 { return x + 100; }\n" : null) },
    );
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    assert.ok(project.result.wasm, "expected wasm output");
    const { instance } = await WebAssembly.instantiate(project.result.wasm!.slice(), IMPORTS);
    const value = (instance.exports["main"] as () => number)();
    const liveObjects = (instance.exports["__rho_live_objects"] as () => number)();
    assert.equal(value, 111);
    assert.equal(liveObjects, 0);
  });

  it("a trait method or parameter named like a builtin leaves dispatch elsewhere intact", async () => {
    const { value, liveObjects } = await runMain(`
      trait Op {
        fn array_new(self) -> i32;
      }
      struct Unit { n: i32 }
      impl Op for Unit {
        fn array_new(self) -> i32 { return self.n; }
      }
      fn probe(array_new: i32) -> i32 { return array_new; }
      fn main() -> i32 {
        let u = Unit { n: 7 };
        let mut a: Array[i32] = Array.new();
        return u.array_new() * 10 + probe(0) + a.len();
      }
    `);
    assert.equal(value, 70);
    assert.equal(liveObjects, 0);
  });
});

describe("readLine (stdin)", () => {
  const encoder = new TextEncoder();

  /** A byte source handing out the given chunks, then end of input. */
  function byteSource(...chunks: string[]): () => Uint8Array | null {
    let next = 0;
    return () => (next < chunks.length ? encoder.encode(chunks[next++]) : null);
  }

  async function runWithStdin(
    source: () => Uint8Array | null,
    body: string,
  ): Promise<{ value: unknown; printed: string; liveObjects: number }> {
    const result = compile(body);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, JSON.stringify(result.rcVerify));
    let printed = "";
    const instance = await instantiateRho(result.wasm!.slice(), (text) => (printed += text), source);
    const value = (instance.exports["main"] as () => unknown)();
    const liveObjects = (instance.exports["__rho_live_objects"] as () => number)();
    return { value, printed, liveObjects };
  }

  it("serves the lines of one chunk, then None at end of input", async () => {
    const { value, liveObjects } = await runWithStdin(
      byteSource("alpha\nbeta\ngamma\n"),
      `fn main() -> i32 {
        if readLine() == Some("alpha") { 1 } else { 0 }
          + if readLine() == Some("beta") { 10 } else { 0 }
          + if readLine() == Some("gamma") { 100 } else { 0 }
          + if readLine() == None { 1000 } else { 0 }
      }
    `,
    );
    assert.equal(value, 1111);
    assert.equal(liveObjects, 0);
  });

  it("buffers bytes that span chunks for later calls", async () => {
    const { value, liveObjects } = await runWithStdin(
      byteSource("alp", "ha\nbe", "ta\n"),
      `fn main() -> i32 {
        if readLine() == Some("alpha") { 1 } else { 0 }
          + if readLine() == Some("beta") { 10 } else { 0 }
      }
    `,
    );
    assert.equal(value, 11);
    assert.equal(liveObjects, 0);
  });

  it("strips a \\r before the newline (CRLF input)", async () => {
    const { value, liveObjects } = await runWithStdin(
      byteSource("one\r\ntwo\r\n"),
      `fn main() -> i32 {
        if readLine() == Some("one") { 1 } else { 0 }
          + if readLine() == Some("two") { 10 } else { 0 }
      }
    `,
    );
    assert.equal(value, 11);
    assert.equal(liveObjects, 0);
  });

  it("returns the trailing line without a newline at end of input, then None", async () => {
    const { value, liveObjects } = await runWithStdin(
      byteSource("end"),
      `fn main() -> i32 {
        let a = readLine();
        let b = readLine();
        let c = readLine();
        let d = readLine();
        if a == Some("end") && b == None && c == None && d == None { 1 } else { 0 }
      }
    `,
    );
    assert.equal(value, 1);
    assert.equal(liveObjects, 0);
  });

  it("reads a line longer than the queue whole (spilled across refills)", async () => {
    const { value, liveObjects } = await runWithStdin(
      byteSource("x".repeat(3000) + "\n" + "tail\n"),
      `fn main() -> i32 {
        let line = readLine();
        let tail = readLine();
        (match line { Some(s) => if s.len() == 3000 { 1 } else { 0 }, None => 0 })
          + (if tail == Some("tail") { 1 } else { 0 })
      }
    `,
    );
    assert.equal(value, 2);
    assert.equal(liveObjects, 0);
  });

  it("drops a \\r that sits exactly at the queue boundary before a later newline", async () => {
    // The 'a' line fills the queue exactly (1024 bytes) with no newline in it;
    // the newline arrives in the next refill and must still strip the '\r'.
    const { value, liveObjects } = await runWithStdin(
      byteSource("a".repeat(1023) + "\r\n" + "b\n"),
      `fn main() -> i32 {
        let a = readLine();
        let b = readLine();
        (match a { Some(s) => if s.len() == 1023 { 1 } else { 0 }, None => 0 })
          + (if b == Some("b") { 1 } else { 0 })
      }
    `,
    );
    assert.equal(value, 2);
    assert.equal(liveObjects, 0);
  });

  it("an empty stdin answers None and allocates no string", async () => {
    const { value, liveObjects } = await runWithStdin(
      byteSource(),
      `fn main() -> i32 {
        match readLine() { None => 5, Some(_) => 0 }
      }
    `,
    );
    assert.equal(value, 5);
    assert.equal(liveObjects, 0);
  });

  it("what the program prints includes the line it read", async () => {
    const { printed, value } = await runWithStdin(
      byteSource("hello\n"),
      `fn main() -> i32 {
        let line = readLine();
        print(match line { Some(s) => s, None => "" });
        print("!");
        0
      }
    `,
    );
    assert.equal(printed, "hello!");
    assert.equal(value, 0);
  });

  it("imports only WASI, ordered fd_write before fd_read then proc_exit, and rho.oom never by default", async () => {
    // rho.oom left the default build: OOM reports through the trap record, so
    // a quiet program (no print, no read, no allocation) imports nothing at
    // all, and everything here is standard WASI a plain engine provides.
    const quiet = compile("fn main() -> i32 { 0 }");
    const printing = compile(`fn main() -> i32 { print("x"); 0 }`);
    const reading = compile("fn main() -> i32 { readLine(); 0 }");
    const both = compile(
      'fn main() -> i32 { let line = readLine(); print(match line { Some(s) => s, None => "" }); 0 }',
    );
    assert.deepEqual(
      WebAssembly.Module.imports(new WebAssembly.Module(quiet.wasm!.slice())).map((i) => i.name),
      ["proc_exit"],
    );
    assert.deepEqual(
      WebAssembly.Module.imports(new WebAssembly.Module(printing.wasm!.slice())).map((i) => i.name),
      ["fd_write", "proc_exit"],
    );
    assert.deepEqual(
      WebAssembly.Module.imports(new WebAssembly.Module(reading.wasm!.slice())).map((i) => i.name),
      ["fd_read", "proc_exit"],
    );
    assert.deepEqual(
      WebAssembly.Module.imports(new WebAssembly.Module(both.wasm!.slice())).map((i) => i.name),
      ["fd_write", "fd_read", "proc_exit"],
    );
    // Hook mode is the opt-in path that brings rho.oom back, ahead of WASI.
    const hook = compile("fn main() -> i32 { 0 }", {
      build: { oom: "hook", initialPages: 2 },
    });
    assert.deepEqual(
      WebAssembly.Module.imports(new WebAssembly.Module(hook.wasm!.slice())).map(
        (i) => `${i.module}.${i.name}`,
      ),
      // Nothing allocates, so even hook mode leaves rho.oom out.
      ["wasi_snapshot_preview1.proc_exit"],
    );
    const hookAlloc = compile(
      "fn main() -> i32 { let mut a: Array[i32] = Array.new(); a.push(1); a.len() }",
      { build: { oom: "hook" } },
    );
    assert.deepEqual(
      WebAssembly.Module.imports(new WebAssembly.Module(hookAlloc.wasm!.slice())).map(
        (i) => `${i.module}.${i.name}`,
      ),
      ["rho.oom", "wasi_snapshot_preview1.proc_exit"],
    );
    // Allocation-reachable reaches past the allocators themselves: a string
    // print drops its borrow, so the disposal walk's stack push rides in — a
    // bump-path body — and hook mode owes it the rho.oom import even though
    // the literal print allocates nothing.
    const hookPrint = compile(`fn main() -> i32 { println("hi"); 0 }`, { build: { oom: "hook" } });
    assert.equal(hookPrint.ok, true, JSON.stringify(hookPrint.diagnostics));
    assert.deepEqual(
      WebAssembly.Module.imports(new WebAssembly.Module(hookPrint.wasm!.slice())).map(
        (i) => `${i.module}.${i.name}`,
      ),
      ["rho.oom", "wasi_snapshot_preview1.fd_write", "wasi_snapshot_preview1.proc_exit"],
    );

    // And the both module runs: the line is printed, main returns 0.
    let printed = "";
    const instance = await instantiateRho(
      both.wasm!.slice(),
      (text) => (printed += text),
      byteSource("abc\n"),
    );
    assert.equal((instance.exports["main"] as () => unknown)(), 0);
    assert.equal(printed, "abc");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

describe("print of a primitive writes digits straight to the host", () => {
  /** Compile, run `main`, return the stdout text and the leak count. */
  async function printedOf(body: string): Promise<{ printed: string; liveObjects: number }> {
    const result = compile(body);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, JSON.stringify(result.rcVerify));
    let printed = "";
    const instance = await instantiateRho(result.wasm!.slice(), (text) => (printed += text));
    const value = (instance.exports["main"] as () => unknown)();
    assert.equal(value, 0, "main returns 0");
    const liveObjects = (instance.exports["__rho_live_objects"] as () => number)();
    return { printed, liveObjects };
  }

  it("print and println of i32, byte and char match the formatted bytes", async () => {
    const { printed, liveObjects } = await printedOf(
      `fn main() -> i32 {
        print(0); print(-1); print(2147483647); print(-2147483648);
        println(12345); println(-2147483648);
        print(0byte); println(255byte);
        print('A'); println(' ');
        print('é'); println('日');
        0
      }`,
    );
    assert.equal(
      printed,
      "0-12147483647-214748364812345\n-2147483648\n0255\nA \né日\n",
    );
    assert.equal(liveObjects, 0, "the direct helpers allocate nothing");
  });

  it("println of i64 covers both extremes in one fd_write", async () => {
    const { printed, liveObjects } = await printedOf(
      `fn main() -> i32 {
        print(9223372036854775807i64);
        println(-9223372036854775807i64 - 1i64);
        println(0i64);
        println(-1i64);
        0
      }`,
    );
    assert.equal(printed, "9223372036854775807-9223372036854775808\n0\n-1\n");
    assert.equal(liveObjects, 0);
  });

  it("an integer-only printing module pulls its direct helper, not the string one", () => {
    const result = compile(`fn main() -> i32 { println(7); 0 }`);
    assert.equal(result.ok, true);
    const names = WebAssembly.Module.imports(new WebAssembly.Module(result.wasm!.slice())).map(
      (i) => i.name,
    );
    // fd_write comes with the direct helper; the string-printing twin stays
    // out (no heap string is ever built), and no rho.oom exists to import.
    assert.deepEqual(names, ["fd_write", "proc_exit"]);
  });

  it("i64's minimum formats as -9223372036854775808 through interpolation too", async () => {
    // The unsigned-remainder law the digit writers share: the magnitude of
    // i64's minimum is its own unsigned bit pattern, and its last digit is 8.
    const { printed } = await printedOf(
      `fn main() -> i32 {
        println("min=\${-9223372036854775807i64 - 1i64}");
        println("max=\${9223372036854775807i64}");
        0
      }`,
    );
    assert.equal(printed, "min=-9223372036854775808\nmax=9223372036854775807\n");
  });

  // The stream law: print/println go to fd 1, eprint/eprintln to fd 2, each
  // an fd_write in program order. The CLI splits its output on these fds; the
  // host callback receives `(text, fd)` per write, so the law is pinned here
  // exactly as the WASI boundary delivers it (one entry per fd_write, chunk
  // boundaries included).
  async function streamOf(body: string): Promise<Array<[number, string]>> {
    const result = compile(body);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, JSON.stringify(result.rcVerify));
    const stream: Array<[number, string]> = [];
    const instance = await instantiateRho(result.wasm!.slice(), (text, fd) => stream.push([fd, text]));
    const value = (instance.exports["main"] as () => unknown)();
    assert.equal(value, 0, "main returns 0");
    const liveObjects = (instance.exports["__rho_live_objects"] as () => number)();
    assert.equal(liveObjects, 0);
    return stream;
  }

  it("print/println write fd 1 and eprint/eprintln write fd 2, in program order", async () => {
    const stream = await streamOf(`fn main() -> i32 {
      print("a");
      print("b");
      println("c");
      eprint("E1");
      eprintln("E2");
      println(42);
      eprintln(-7i64);
      println("x\${1 + 1}y");
      0
    }`);
    assert.deepEqual(stream, [
      [1, "a"],
      [1, "b"],
      [1, "c"],
      [1, "\n"],
      [2, "E1"],
      [2, "E2"],
      [2, "\n"],
      [1, "42\n"],
      [2, "-7\n"],
      [1, "x2y"],
      [1, "\n"],
    ]);
    // The law in aggregate: the two streams carry disjoint texts, however the
    // emitter chunks them.
    const stdout = stream.filter(([fd]) => fd === 1).map(([, t]) => t).join("");
    const stderr = stream.filter(([fd]) => fd === 2).map(([, t]) => t).join("");
    assert.equal(stdout, "abc\n42\nx2y\n");
    assert.equal(stderr, "E1E2\n-7\n");
  });

  it("a program that prints nothing performs no fd_write at all", async () => {
    const stream = await streamOf(`fn main() -> i32 {
      let x = 1 + 1;
      0
    }`);
    assert.deepEqual(stream, [], "silent programs must leave both streams untouched");
  });
});

describe("the `_start` WASI-command wrapper", () => {
  /** Compile, instantiate and run `_start`; return the status proc_exit carried. */
  async function startStatus(source: string): Promise<{ code: number | undefined; threw: boolean }> {
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice());
    const start = instance.exports["_start"] as () => void;
    assert.equal(typeof start, "function", "expected exported _start function");
    try {
      start();
      return { code: undefined, threw: false };
    } catch (err) {
      assert.ok(err instanceof RhoExit, `expected a RhoExit, got ${String(err)}`);
      return { code: err.code, threw: true };
    }
  }

  it("relays an i32 main() result to proc_exit, truncated to 0..255", async () => {
    const status = await startStatus("fn main() -> i32 { 300 }");
    assert.equal(status.threw, true);
    assert.equal(status.code, 300 & 255);

    const small = await startStatus("fn main() -> i32 { 7 }");
    assert.equal(small.code, 7);
  });

  it("a RhoExit carries a message naming the exit status", async () => {
    const result = compile("fn main() -> i32 { 7 }");
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice());
    try {
      (instance.exports["main"] as () => unknown)();
      assert.fail("main() returning 7 must surface as a thrown RhoExit via _start");
    } catch (err) {
      // `main` itself returns normally; the wrapper `_start` throws RhoExit.
      void err;
    }
    const start = instance.exports["_start"] as () => void;
    try {
      start();
      assert.fail("_start must throw RhoExit");
    } catch (err) {
      assert.ok(err instanceof RhoExit, `expected a RhoExit, got ${String(err)}`);
      assert.equal(err.message, "rho module exited with status 7");
    }
  });

  it("wraps an i64 main() result to i32 before proc_exit", async () => {
    const status = await startStatus("fn main() -> i64 { 300 }");
    assert.equal(status.threw, true);
    assert.equal(status.code, 300 & 255);

    // The wrap keeps the low 32 bits before the truncation: 2^32 + 300
    // arrives as 44, exactly like the same value returned as i32.
    const wrapped = await startStatus("fn main() -> i64 { 4294967596 }");
    assert.equal(wrapped.code, 44);
  });

  it("lets a unit main return without proc_exit", async () => {
    const status = await startStatus("fn main() { 0; }");
    assert.equal(status.threw, false);
    assert.equal(status.code, undefined);
  });

  it("exports main and _start from a module with a main", async () => {
    const result = compile("fn main() -> i32 { 300 }");
    assert.equal(result.ok, true);
    const mod = new WebAssembly.Module(result.wasm!.slice());
    assert.deepEqual(
      WebAssembly.Module.exports(mod)
        .filter((e) => e.kind === "function")
        .map((e) => e.name),
      // The trap law's `__rho_trap_leaked` rides every module's export
      // surface right after its leak-counter twin, the trap record's read
      // side `rho_trap` beside it, then the six statistics getters.
      [
        "__rho_live_objects",
        "__rho_trap_leaked",
        "rho_trap",
        "__rho_stats_allocs",
        "__rho_stats_frees",
        "__rho_stats_live_bytes",
        "__rho_stats_high_water",
        "__rho_stats_pages",
        "__rho_stats_hist",
        "main",
        "_start",
      ],
    );
    assert.deepEqual(
      WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}`),
      ["wasi_snapshot_preview1.proc_exit"],
    );
    // A unit main's `_start` wrapper never calls proc_exit, so a quiet
    // unit-main program is the zero-import program build.
    const unit = compile("fn main() { 0; }");
    assert.deepEqual(
      WebAssembly.Module.imports(new WebAssembly.Module(unit.wasm!.slice())).map(
        (i) => `${i.module}.${i.name}`,
      ),
      [],
    );
  });
});

describe("runtime traps", () => {
  /** Compile and run `source`; return the error calling main() threw. */
  async function trapOf(source: string): Promise<Error> {
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const { instance } = await WebAssembly.instantiate(result.wasm!.slice(), IMPORTS);
    try {
      (instance.exports["main"] as () => number)();
    } catch (err) {
      return err as Error;
    }
    assert.fail("expected main() to trap");
  }

  it("traps 7 / 0 through the division check: record kind 3, engine never sees the fault", async () => {
    // The emitted check intercepts the fault BEFORE the raw div: the record
    // carries kind 3 with divisor, dividend and the site's offset, and the
    // wasm trap itself is the check's `unreachable` — the engine's own
    // "divide by zero" class is unreachable for checked programs.
    const source = "fn main() -> i32 {\n  let zero = 0;\n  return 7 / zero;\n}\n";
    const err = await trapOf(source);
    assert.ok(err instanceof WebAssembly.RuntimeError, `expected a WebAssembly.RuntimeError, got ${String(err)}`);
    const rec = await recordOf(source);
    assert.equal(rec.kind, TRAP_KIND_DIV_FAULT);
    assert.equal(rec.index, 0, "divisor");
    assert.equal(rec.length, 7, "dividend");
    assert.ok(rec.offset > 0, "the division site's offset is recorded");
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 3);
    assert.equal(source.slice(rec.offset, rec.offset + 8), "7 / zero");
  });

  it("traps 7 % 0 through the division check: record kind 3, engine never sees the fault", async () => {
    const source = "fn main() -> i32 {\n  let zero = 0;\n  return 7 % zero;\n}\n";
    const err = await trapOf(source);
    assert.ok(err instanceof WebAssembly.RuntimeError, `expected a WebAssembly.RuntimeError, got ${String(err)}`);
    const rec = await recordOf(source);
    assert.equal(rec.kind, TRAP_KIND_DIV_FAULT);
    assert.equal(rec.index, 0, "divisor");
    assert.equal(rec.length, 7, "dividend");
  });
});

describe("runtime pin: negative shift counts wrap modulo the width", () => {
  it("masks a negative i32 shift count mod 32: 1 << -1 is the minimum", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        1 << -1
      }
    `);
    // -1 mod 32 is 31, so the bit lands at the top of the word.
    assert.equal(value, -2147483648);
    assert.equal(liveObjects, 0);
  });

  it("masks a negative i64 shift count mod 64: 1i64 << -1 is i64's minimum", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i64 {
        1i64 << -1
      }
    `);
    assert.equal(value, -9223372036854775808n);
    assert.equal(liveObjects, 0);
  });
});

describe("runtime pin: self-assignment is a self-copy", () => {
  it("keeps `x = x` on a value type correct", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut x = 5;
        x = x;
        x
      }
    `);
    assert.equal(value, 5);
    assert.equal(liveObjects, 0);
  });

  it("keeps `s = s` on a heap type correct and leak-free", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut s = "abc";
        s = s;
        s.len()
      }
    `);
    assert.equal(value, 3);
    assert.equal(liveObjects, 0, "self-assignment must not dup without a matching drop");
  });
});

describe("reference counting at scale and shape", () => {
  it("leaks exactly four objects for a two-node struct cycle (the known cycle law)", async () => {
    // RC has no cycle collector: a <-> b built through mutable enum fields
    // keeps both nodes alive forever. This pins the documented limitation,
    // not a defect to fix in 0.1.x. The count rides the enum repr: under
    // the guarded inline layout (the user-declared non-generic enum's
    // lever) the two Slots are inline member groups with no heap record of
    // their own, so the cycle's permanent population is the 2 Node records
    // (the peer words hold each other past main's drops); the boxed-repr
    // face read 4 (the two heap Slots beside).
    const { value, liveObjects } = await runMain(`
      enum Slot {
        Held(Node),
        Empty
      }

      struct Node {
        peer: Slot,
      }

      fn main() -> i32 {
        let mut a = Node { peer: Slot.Empty };
        let mut b = Node { peer: Slot.Held(a) };
        a.peer = Slot.Held(b);
        0
      }
    `);
    assert.equal(value, 0);
    assert.equal(liveObjects, 2);
  });

  it("drops a weak reference's temporary target: upgrade() is None immediately", async () => {
    const { value, liveObjects } = await runMain(`
      struct S {
        x: i32,
      }

      fn main() -> i32 {
        let w: Weak[S] = Weak.new(S { x: 5 });
        match w.upgrade() {
          Some(s) => s.x,
          None => 100,
        }
      }
    `);
    // The only strong reference to S { x: 5 } dies at the end of the
    // Weak.new statement, so the upgrade must find nothing.
    assert.equal(value, 100);
    assert.equal(liveObjects, 0);
  });

  it("grows an Array[i32] to one million elements and sums it with no leaks", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 1000000 {
          a.push(i);
          i += 1;
        }
        let mut s: i64 = 0;
        for v in a {
          s += v as i64;
        }
        s as i32
      }
    `);
    // The exact total 499999500000 needs i64; as i32 it wraps to this.
    assert.equal(value, 1783293664);
    assert.equal(liveObjects, 0);
  });

  it("holds a Map of 100k string keys and answers lookups without leaking", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        let mut i = 0;
        while i < 100000 {
          m.set("key-\${i}", i);
          i += 1;
        }
        let mut s = 0;
        match m.get("key-0") {
          Some(v) => { s += v; }
          None => { s += -1; }
        }
        match m.get("key-99999") {
          Some(v) => { s += v; }
          None => { s += -1; }
        }
        match m.get("missing") {
          Some(_) => { s += -100; }
          None => { s += 100; }
        }
        s + m.len() as i32 - 100000
      }
    `);
    // 0 + 99999 + 100 (missing -> None) + 0
    assert.equal(value, 100099);
    assert.equal(liveObjects, 0);
  });

  it("builds a 1 MiB string from 1000 appends of a 1 KiB chunk", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let unit = "0123456789012345678901234567890123456789012345678901234567890123";
        let mut chunk = "";
        let mut k = 0;
        while k < 16 {
          chunk = chunk + unit;
          k += 1;
        }
        let mut s = "";
        let mut i = 0;
        while i < 1000 {
          s = s + chunk;
          i += 1;
        }
        s.len() as i32
      }
    `);
    assert.equal(value, 1024000);
    assert.equal(liveObjects, 0);
  });

  it("frees nested Array[Array[i32]] rows cleanly", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut outer: Array[Array[i32]] = Array.new();
        let mut i = 0;
        while i < 10 {
          let mut inner: Array[i32] = Array.new();
          let mut j = 0;
          while j < 10 {
            inner.push(i * 10 + j);
            j += 1;
          }
          outer.push(inner);
          i += 1;
        }
        let mut s = 0;
        for row in outer {
          for v in row {
            s += v;
          }
        }
        s
      }
    `);
    assert.equal(value, 4950);
    assert.equal(liveObjects, 0);
  });

  it("lays out, sums and frees a 50-field struct", async () => {
    const fields: string[] = [];
    const values: string[] = [];
    const sum: string[] = [];
    for (let i = 0; i < 50; i++) {
      fields.push(`f${i}: i32,`);
      values.push(`f${i}: ${i + 1},`);
      sum.push(`s.f${i} +`);
    }
    const source = `struct Big {\n  ${fields.join("\n  ")}\n}\n\nfn main() -> i32 {\n  let s = Big {\n    ${values.join("\n    ")}\n  };\n  ${sum.join("\n  ").slice(0, -1)}\n}\n`;
    const { value, liveObjects } = await runMain(source);
    assert.equal(value, 1275); // 1 + 2 + ... + 50
    assert.equal(liveObjects, 0);
  });

  it("matches an enum with 100 payload variants", async () => {
    const variants: string[] = [];
    const arms: string[] = [];
    for (let i = 0; i < 100; i++) {
      variants.push(`V${i}(i32),`);
      arms.push(`Big.V${i}(v) => { return v; }`);
    }
    const source = `enum Big {\n  ${variants.join("\n  ")}\n}\n\nfn pick(b: Big) -> i32 {\n  match b {\n    ${arms.join("\n    ")}\n  }\n}\n\nfn main() -> i32 {\n  pick(Big.V99(42))\n}\n`;
    const { value, liveObjects } = await runMain(source);
    assert.equal(value, 42);
    assert.equal(liveObjects, 0);
  });

  it("keeps a captured string alive for a closure that outlives its scope", async () => {
    const { value, liveObjects } = await runMain(`
      fn make(s: string) -> () -> i32 {
        return fn() -> i32 {
          return s.len();
        };
      }

      fn main() -> i32 {
        let f = {
          let s = "hello heap";
          make(s)
        };
        f()
      }
    `);
    assert.equal(value, 10);
    assert.equal(liveObjects, 0);
  });
});

describe("deep disposal walk (iterative rho_drop)", () => {
  // The runtime's disposal walk queues dying children on a heap-backed drop
  // stack instead of recursing, so freeing depth is bounded by memory. These
  // tests sit far past the old recursion threshold, where the recursive walk
  // trapped with "maximum call stack size exceeded".

  it("drops a 10k-deep Cons chain built in a loop, with no trap and no leak", async () => {
    const { value, liveObjects } = await runMain(`
      enum List {
        Nil,
        Cons(i32, List),
      }

      fn main() -> i32 {
        let mut list: List = List.Nil;
        for i in 0..10000 {
          list = List.Cons(i, list);
        }
        0
      }
    `);
    assert.equal(value, 0);
    assert.equal(liveObjects, 0, "all 10000 cons cells must be disposed and recycled");
  });

  it("drops a 100k-deep Cons chain quickly and leak-free", async () => {
    const { value, liveObjects } = await runMain(`
      enum List {
        Nil,
        Cons(i32, List),
      }

      fn main() -> i32 {
        let mut list: List = List.Nil;
        for i in 0..100000 {
          list = List.Cons(i, list);
        }
        0
      }
    `);
    assert.equal(value, 0);
    assert.equal(liveObjects, 0);
  });

  it("consumes a 10k-deep chain through a match loop, keeping every payload", async () => {
    const { value, liveObjects } = await runMain(`
      enum List {
        Nil,
        Cons(i32, List),
      }

      fn main() -> i32 {
        let mut list: List = List.Nil;
        for i in 0..10000 {
          list = List.Cons(i, list);
        }
        let mut count = 0;
        let mut sum: i64 = 0;
        let mut cur: List = list;
        while true {
          match cur {
            List.Cons(v, rest) => {
              count += 1;
              sum += v as i64;
              cur = rest;
            }
            List.Nil => {
              break;
            }
          }
        }
        if count == 10000 && sum == 49995000i64 { 1 } else { 0 }
      }
    `);
    assert.equal(value, 1);
    assert.equal(liveObjects, 0);
  });

  it("rebuilds and drops a 5k-deep chain 50 times in a loop without drifting", async () => {
    // Every iteration frees the chain back to the size-class free lists and
    // the next build pops the same blocks, so the live count must land back
    // at zero and the freelist recycling must stay intact under repetition.
    // The layout law beside the runtime law: the recursive spine (the
    // flat payload walk cannot terminate over `List`) keeps the BOXED
    // layout — the qualification refuses, every node stays a heap object
    // with an RC header, and this test's drop recycling exercises exactly
    // that layout.
    const layout = compile(`
      enum List {
        Nil,
        Cons(i32, List),
      }
      fn main() -> i32 { 0 }
    `);
    assert.equal(layout.ok, true, JSON.stringify(layout.diagnostics));
    assert.equal(
      layout.ir!.enums.find((e) => e.name === "List")!.inline,
      undefined,
      "the recursive spine refuses the inline layout (the flag deletes) — the chain's nodes are heap objects",
    );
    const { value, liveObjects } = await runMain(`
      enum List {
        Nil,
        Cons(i32, List),
      }

      fn main() -> i32 {
        let mut checksum = 0;
        for r in 0..50 {
          let mut list: List = List.Nil;
          for i in 0..5000 {
            list = List.Cons(i, list);
          }
          checksum += r;
        }
        checksum
      }
    `);
    assert.equal(value, 1225);
    assert.equal(liveObjects, 0);
  });

  it("drops 10k-deep mutual enum nesting (two enums alternating)", async () => {
    const { value, liveObjects } = await runMain(`
      enum StepA {
        Done,
        Go(StepB),
      }

      enum StepB {
        Back(StepA),
      }

      fn main() -> i32 {
        let mut a: StepA = StepA.Done;
        for i in 0..5000 {
          a = StepA.Go(StepB.Back(a));
        }
        let mut depth = 0;
        let mut cur: StepA = a;
        while true {
          match cur {
            StepA.Done => {
              break;
            }
            StepA.Go(inner) => {
              match inner {
                StepB.Back(next) => {
                  depth += 1;
                  cur = next;
                }
              }
            }
          }
        }
        depth
      }
    `);
    assert.equal(value, 5000);
    assert.equal(liveObjects, 0);
  });

  it("drops 8k-deep alternating struct/enum nesting", async () => {
    const { value, liveObjects } = await runMain(`
      struct Outer {
        inner: Option[Inner],
      }

      struct Inner {
        next: Option[Outer],
      }

      fn main() -> i32 {
        let mut acc: Option[Outer] = None;
        for i in 0..4000 {
          acc = Some(Outer { inner: Some(Inner { next: acc }) });
        }
        let mut depth = 0;
        let mut cur: Option[Outer] = acc;
        while true {
          match cur {
            Some(o) => {
              match o.inner {
                Some(inner) => {
                  depth += 1;
                  cur = inner.next;
                }
                None => {
                  break;
                }
              }
            }
            None => {
              break;
            }
          }
        }
        depth
      }
    `);
    assert.equal(value, 4000);
    assert.equal(liveObjects, 0);
  });

  it("drops a deep chain whose head is held by a weak reference", async () => {
    // The head dies with weak_rc > 0, so the walk disposes it but leaves the
    // block addressable; the upgrade must observe the disposal (None) and the
    // final weak drop must retire the block (live count back to zero).
    const { value, liveObjects } = await runMain(`
      enum List {
        Nil,
        Cons(i32, List),
      }

      fn main() -> i32 {
        let mut list: List = List.Nil;
        for i in 0..10000 {
          list = List.Cons(i, list);
        }
        let w = Weak.new(list);
        list = List.Nil;
        let alive = match w.upgrade() {
          Some(_) => 1,
          None => 0,
        };
        alive
      }
    `);
    assert.equal(value, 0);
    assert.equal(liveObjects, 0);
  });

  it("drops a deep chain whose members weak-drop successors already on the walk stack", async () => {
    // Each node holds a weak reference to its successor. Field order makes
    // the disposal drop `next` (pushing the successor, weak-reachable, onto
    // the walk stack) before `watch` (whose rho_weak_drop retires that
    // pending block). The walk must dispose every pending-but-retired block
    // exactly once and never recycle it a second time — exercised harder by
    // allocating fresh cons cells afterwards, which pop the same free lists.
    const { value, liveObjects } = await runMain(`
      struct Node {
        next: Option[Node],
        watch: Option[Weak[Node]],
      }

      enum List {
        Nil,
        Cons(i32, List),
      }

      fn main() -> i32 {
        let mut acc: Option[Node] = None;
        for i in 0..5000 {
          let mut n = Node { next: acc, watch: None };
          match n.next {
            Some(child) => {
              n.watch = Some(Weak.new(child));
            }
            None => {}
          }
          acc = Some(n);
        }
        let mut after: List = List.Nil;
        for i in 0..100 {
          after = List.Cons(i, after);
        }
        let mut sum = 0;
        let mut cur: List = after;
        while true {
          match cur {
            List.Cons(v, rest) => {
              sum += v;
              cur = rest;
            }
            List.Nil => {
              break;
            }
          }
        }
        sum
      }
    `);
    assert.equal(value, 4950);
    assert.equal(liveObjects, 0);
  });
});

describe("out-of-memory handling", () => {
  // The module defines its own memory, so a host cannot cap it. To reach
  // the real grow-failure branch the tests rewrite the memory section to
  // (min 1, max 1): after 64 KiB every allocation must grow and fail.
  const capMemoryAtOnePage = (wasm: Uint8Array): Uint8Array => {
    const b = Buffer.from(wasm);
    let off = 8;
    while (off < b.length) {
      const id = b[off++]!;
      let size = 0;
      let shift = 0;
      const sizeStart = off;
      for (;;) {
        const byte = b[off++]!;
        size |= (byte & 0x7f) << shift;
        shift += 7;
        if ((byte & 0x80) === 0) break;
      }
      if (id === 5) {
        const payload = b.subarray(off, off + size);
        assert.deepEqual(
          [...payload],
          [1, 0, 1],
          "expected the memory section (1 page, no maximum)",
        );
        const head = b.subarray(0, sizeStart);
        const rest = b.subarray(off + size);
        // size 4, count 1, flags 0x01 (has maximum), min 1, max 1
        return new Uint8Array(Buffer.concat([head, Buffer.from([0x04, 0x01, 0x01, 0x01, 0x01]), rest]));
      }
      off += size;
    }
    assert.fail("no memory section found");
  };

  const growPastOnePage = (build?: { oom: "hook" }) =>
    compile(
      `
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 100000 {
          a.push(i);
          i += 1;
        }
        a.len()
      }
    `,
      build ? { build } : undefined,
    );

  it("surfaces a failed memory grow as a trap carrying the kind-2 record in the default build", async () => {
    // Default build: no rho.oom import exists, so the allocator fills the
    // fixed trap record (kind 2, the refused allocation size) and traps.
    // Any host reads the record from the exported memory after the trap.
    const result = growPastOnePage();
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(capMemoryAtOnePage(result.wasm!).slice());
    assert.throws(
      () => (instance.exports["main"] as () => number)(),
      /unreachable/,
      "a failed memory grow must trap in the default build",
    );
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const record = new DataView(memory.buffer).getInt32(TRAP_RECORD_ADDR, true);
    const size = new DataView(memory.buffer).getInt32(TRAP_RECORD_ADDR + 4, true);
    assert.equal(record, TRAP_KIND_OOM, "the trap record names out of memory");
    assert.ok(size > 0, "the record carries the allocation size that did not fit");
    // The allocation that refused is one element slot, not a whole page.
    assert.ok(size <= 65536, `the recorded size is an allocation size, got ${size}`);
  });

  it("surfaces a failed memory grow as RhoOOM carrying the bytes and the site from main() in hook mode", async () => {
    // Opt-in `oom: "hook"` restores the catchable error: the allocator calls
    // the imported rho.oom(bytes, site) and the host shim throws RhoOOM
    // carrying both — the same two facts the trap-mode record carries. This
    // program's wall is the array's buffer growth, an allocation a shared
    // runtime helper makes, so the site reads 0 (the same 0-law the trap
    // record's offset word keeps); a host that compiled the source resolves
    // a non-zero site to file:line:col the way it resolves a record's.
    const result = growPastOnePage({ oom: "hook" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(capMemoryAtOnePage(result.wasm!).slice(), () => {}, () => null, {
      oomHook: true,
    });
    let oom: RhoOOM | undefined;
    assert.throws(
      () => (instance.exports["main"] as () => number)(),
      (err: unknown) => {
        if (err instanceof RhoOOM) {
          oom = err;
          return true;
        }
        return false;
      },
      "a failed memory grow must surface as RhoOOM, not a bare trap",
    );
    assert.ok(oom !== undefined, "the thrown error is the RhoOOM shim's");
    assert.ok(/^out of memory \(\d+ bytes\)$/.test(oom.message), `the message names the bytes: ${oom.message}`);
    assert.ok((oom.bytes ?? 0) > 0, "the error carries the refused allocation's byte count");
    assert.equal(oom.site, 0, "a helper-side allocation carries no site");
  });

  it("leaves the aborted instance unusable: calling main again aborts again instead of resuming", async () => {
    // The abort unwinds through the wasm frame, so the aborted run has no
    // state to resume from; the contract is that the instance is dead and
    // the embedder compiles/instantiates afresh. Pin the observable half of
    // that: re-entry does not limp on — the very next allocation refuses the
    // same way (the bump pointer sits at the cap with the working set still
    // on the heap), so a second call aborts again, never returns a partial
    // result. Pinned in both reporting modes.
    const result = growPastOnePage();
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));

    const trapped = await instantiateRho(capMemoryAtOnePage(result.wasm!).slice());
    const mainTrap = trapped.exports["main"] as () => number;
    assert.throws(() => mainTrap(), /unreachable/, "the first run must abort");
    assert.throws(
      () => mainTrap(),
      /unreachable/,
      "a second call on the aborted instance must abort again, not resume",
    );

    const hookResult = growPastOnePage({ oom: "hook" });
    assert.equal(hookResult.ok, true, JSON.stringify(hookResult.diagnostics));
    const hooked = await instantiateRho(capMemoryAtOnePage(hookResult.wasm!).slice(), () => {}, () => null, {
      oomHook: true,
    });
    const mainHook = hooked.exports["main"] as () => number;
    assert.throws(() => mainHook(), RhoOOM, "the first run must abort with RhoOOM");
    assert.throws(
      () => mainHook(),
      RhoOOM,
      "a second call on the aborted instance must throw again, not resume",
    );
  });

  it("keeps the aborted run invisible: a fresh instantiation computes the true result", async () => {
    // Nothing from the aborted run can leak into a later one: heap state is
    // per-instance, so a fresh instantiation of the same program (uncapped)
    // runs the full loop and returns the true length. This pins the
    // documented contract: after RhoOOM there is no observable half-state to
    // recover — the only correct move is a fresh compile/instantiate.
    const result = growPastOnePage();
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice());
    assert.equal((instance.exports["main"] as () => number)(), 100000);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

describe("memory section: static-data auto-fit", () => {
  // The static data (runtime low-memory areas, the string pool, the source
  // name region) ends at `heapStart`, and a data segment reaching past the
  // initial memory makes instantiation fail before any code runs. Default
  // builds auto-fit the initial pages up to the data; an explicit
  // initialPages is a contract that fails compilation when too small (see
  // EmitOptions.initialPages). These pins read the memory section's payload
  // bytes: [count, limits flags, min] without a maximum, [count, flags, min,
  // max] with one.

  /** The memory section's payload bytes, or undefined when there is none. */
  function memorySectionOf(wasm: Uint8Array): number[] | undefined {
    const b = Buffer.from(wasm);
    let off = 8;
    while (off < b.length) {
      const id = b[off++]!;
      let size = 0;
      let shift = 0;
      for (;;) {
        const byte = b[off++]!;
        size |= (byte & 0x7f) << shift;
        shift += 7;
        if ((byte & 0x80) === 0) break;
      }
      if (id === 5) return [...b.subarray(off, off + size)];
      off += size;
    }
    return undefined;
  }

  /** A module whose string pool alone pushes heapStart to byte 204096. */
  const poolHeavy = (build?: Record<string, unknown>) =>
    compile(
      `fn main() -> i32 {
        let s = "${"x".repeat(200_000)}";
        s.len()
      }
    `,
      build === undefined ? undefined : { build: build as never },
    );

  it("auto-fits a pool-heavy default build to 4 pages and the module instantiates", async () => {
    const result = poolHeavy();
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // The pool rides the literal's static header (32 bytes): heapStart =
    // align16(4096 + 32 + 200000) = 204128; ceil(204128 / 65536) = 4.
    assert.deepEqual(memorySectionOf(result.wasm!), [1, 0, 4], "min 4 pages, no maximum");
    const instance = await instantiateRho(result.wasm!.slice());
    assert.equal((instance.exports["main"] as () => number)(), 200_000);
    assert.equal((instance.exports["memory"] as WebAssembly.Memory).buffer.byteLength, 4 * 65536);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("an explicit initialPages that fits emits exactly that count", () => {
    const result = poolHeavy({ initialPages: 4 });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.deepEqual(memorySectionOf(result.wasm!), [1, 0, 4], "the explicit count, byte-identical to the auto-fit");
    // A maximum rides along unchanged.
    const capped = poolHeavy({ initialPages: 4, maxPages: 8 });
    assert.equal(capped.ok, true, JSON.stringify(capped.diagnostics));
    assert.deepEqual(memorySectionOf(capped.wasm!), [1, 1, 4, 8]);
  });

  it("an explicit initialPages too small for the data is a compile-time error naming the pages", () => {
    assert.throws(
      () => poolHeavy({ initialPages: 2 }),
      /initialPages 2 cannot hold this module's static data, which ends at byte 204128 and needs 4 pages \(64 KiB each\); pass at least 4, or drop initialPages to auto-fit/,
      "the error must carry the required page count",
    );
  });

  it("fixedMemory pins the maximum at the auto-fitted initial size", () => {
    const result = poolHeavy({ fixedMemory: true });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.deepEqual(memorySectionOf(result.wasm!), [1, 1, 4, 4], "min = max = the auto-fitted count");
  });

  it("a small-pool default build keeps the byte-identical 1-page section", () => {
    // The law that keeps every existing module byte-identical: static data
    // within one page never changes the section.
    const quiet = compile("fn main() -> i32 { 0 }");
    assert.equal(quiet.ok, true, JSON.stringify(quiet.diagnostics));
    assert.deepEqual(memorySectionOf(quiet.wasm!), [1, 0, 1]);
  });
});

describe("string interpolation folds into one allocation", () => {
  it("joins many pieces to the same value and leaves nothing on the heap", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let s = "a\${1}b\${22}c\${333}d\${4444}e\${55555}f";
        if s == "a1b22c333d4444e55555f" {
          s.len()
        } else {
          -1
        }
      }
    `);
    assert.equal(value, 21); // len("a1b22c333d4444e55555f")
    assert.equal(liveObjects, 0);
  });

  it("folds in a loop without leaking, including the pieces' temporaries", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut acc = 0;
        let mut i = 0;
        while i < 1000 {
          let s = "a\${i}b\${i}c\${i}d\${i}e";
          acc += s.len();
          i += 1;
        }
        acc
      }
    `);
    // 5 fixed characters plus 4 copies of i's decimal length per row.
    let expected = 5000;
    for (let i = 0; i < 1000; i++) expected += 4 * String(i).length;
    assert.equal(value, expected);
    assert.equal(liveObjects, 0);
  });
});

describe("runtime audit: cycles, ranges, wrapping, growth, exit status", () => {
  it("collects a weak self-cycle: an object weak to itself leaves nothing live", async () => {
    // A strong self-cycle leaks (the documented cycle law above); routing the
    // back-edge through Weak[] must collect cleanly.
    const { value, liveObjects } = await runMain(`
      struct N {
        s: Option[Weak[N]],
      }

      fn main() -> i32 {
        let mut n = N { s: None };
        n.s = Some(Weak.new(n));
        n = N { s: None };
        return 0;
      }
    `);
    assert.equal(value, 0);
    assert.equal(liveObjects, 0);
  });

  it("collects a mutual weak cycle and upgrades to None once the strongs drop", async () => {
    const { value, liveObjects } = await runMain(`
      struct A {
        b: Option[Weak[B]],
      }

      struct B {
        a: Option[Weak[A]],
      }

      fn main() -> i32 {
        let mut a = A { b: None };
        let mut b = B { a: Some(Weak.new(a)) };
        a.b = Some(Weak.new(b));
        let whileAlive = match b.a {
          Some(w) => match w.upgrade() { Some(x) => 1, None => 0 },
          None => 0,
        };
        let w = match b.a { Some(w) => w, None => Weak.new(A { b: None }) };
        a = A { b: None };
        b = B { a: None };
        let after = match w.upgrade() { Some(x) => 1, None => 0 };
        return whileAlive * 10 + after;
      }
    `);
    assert.equal(value, 10, "upgrade must succeed while alive and fail after both strongs drop");
    assert.equal(liveObjects, 0);
  });

  it("runs an inclusive i64 range starting at i64 min exactly three times", async () => {
    const { value } = await runMain<bigint>(`
      fn main() -> i64 {
        let min = -9223372036854775807i64 - 1;
        let mut count: i64 = 0;
        let mut sum: i64 = 0;
        for i in min..=(min + 2) {
          count += 1;
          sum += i;
        }
        if count != 3 { return -1; }
        return sum;
      }
    `);
    // min + (min+1) + (min+2), wrapped to i64: 3*min + 3 modulo 2^64.
    assert.equal(value, -9223372036854775805n);
  });

  it("treats a reversed inclusive range as empty instead of wrapping forever", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut count = 0;
        for i in 5..=3 {
          count += 1;
        }
        return count;
      }
    `);
    assert.equal(value, 0);
  });

  it("wraps byte arithmetic at the 255/256 boundary and shifts zeros in", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut b: byte = 255;
        b += 1;
        let at256 = b as i32;
        b = 0;
        b -= 1;
        let atMinus1 = b as i32;
        b = 128;
        b <<= 1;
        return at256 * 1000000 + atMinus1 * 1000 + b as i32;
      }
    `);
    assert.equal(value, 255_000);
  });

  it("the i32 minima spell directly; the wrap window is gone", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let x = -2147483648;
        let y = 2147483647;
        if x == 0 - 2147483647 - 1 && y == 2147483647 { 1 } else { 0 }
      }
    `);
    assert.equal(value, 1);
    const refused = compile("fn main() -> i32 { let x: i32 = 2147483648; return x; }");
    assert.equal(refused.ok, false, "the old wrap window is refused");
    assert.ok(
      refused.diagnostics.some((d) => d.message.includes("out of range for i32")),
      JSON.stringify(refused.diagnostics),
    );
  });

  it("grows `string +=` across every size class with exact lengths", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut s = "";
        let mut i = 0;
        while i < 40 {
          s += "x";
          if s.len() != i + 1 { return -1; }
          i += 1;
        }
        let mut t = "ab";
        t += "cd";
        t += "efgh";
        if t != "abcdefgh" { return -2; }
        return s.len() + t.len();
      }
    `);
    assert.equal(value, 48);
    assert.equal(liveObjects, 0);
  });

  it("keeps a 70,000-byte `string +=` loop exact and leak-free", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut s = "";
        let mut i = 0;
        while i < 7000 {
          s += "abcdefghij";
          i += 1;
        }
        if s.len() != 70000 { return -1; }
        return s.len() / 7000;
      }
    `);
    assert.equal(value, 10);
    assert.equal(liveObjects, 0);
  });

  it("closures escaping a loop with a mutable cell per iteration leak nothing", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut fns: Array[() -> i32] = Array.new();
        for i in 0..50 {
          let mut cell = i;
          fns.push( fn() -> i32 { cell += 1; return cell; });
        }
        let mut sum = 0;
        for f in fns {
          sum += f();
        }
        return sum;
      }
    `);
    // 1 + 2 + ... + 50, each closure mutating only its own iteration's cell.
    assert.equal(value, 1275);
    assert.equal(liveObjects, 0);
  });

  it("upgrades a weak to None once the source program's last strong is gone", async () => {
    // Reads and field mutations must not extend an object's observable life:
    // after `s = S { x: 6 }`, the old sensor upgrades to None even though
    // compiler temps that read it earlier in the scope still exist.
    const { value, liveObjects } = await runMain(`
      struct S { x: i32 }
      fn main() -> i32 {
        let mut s = S { x: 5 };
        let w = Weak.new(s);
        let r = s.x + 1;
        s = S { x: 6 };
        let upgraded = match w.upgrade() { Some(v) => v.x, None => 0 };
        return upgraded * 100 + r;
      }
    `);
    assert.equal(value, 6, "upgrade must be None (0) after the reassignment; r is 6");
    assert.equal(liveObjects, 0);
  });

  it("wraps the exit status to the low byte: 256 exits 0 and -1 exits 255", async () => {
    const status = async (src: string): Promise<number | null> => {
      const result = compile(src);
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      try {
        const instance = await instantiateRho(result.wasm!.slice(), () => {});
        (instance.exports["_start"] as () => void)();
        return null;
      } catch (e) {
        return e instanceof RhoExit ? e.code : null;
      }
    };
    assert.equal(await status("fn main() -> i32 { 256 }"), 0);
    assert.equal(await status("fn main() -> i32 { 257 }"), 1);
    assert.equal(await status("fn main() -> i32 { -1 }"), 255);
    assert.equal(await status("fn main() -> i32 { 255 }"), 255);
  });
});

describe("runtime audit sweep: char output, literal windows, key laws, scaling", () => {
  /** Compile, run, capture stdout, and assert the run leaked nothing. */
  async function runPrinting(source: string): Promise<string> {
    const result = compile(source);
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    assert.ok(result.rcVerify?.ok, JSON.stringify(result.rcVerify));
    let out = "";
    const instance = await instantiateRho(result.wasm!.slice(), (text) => (out += text));
    (instance.exports["main"] as () => void)();
    assert.equal(
      (instance.exports["__rho_live_objects"] as () => number)(),
      0,
      "formatted strings must all be freed",
    );
    return out;
  }

  it("prints every non-ASCII char as correct UTF-8", async () => {
    // Regression: rho_fmt_char wrote multi-byte sequences without masking the
    // continuation bytes (no `& 0x3F`), so any char >= U+0080 printed as
    // replacement characters. Every width — 1, 2, 3 and 4 bytes — is pinned.
    const out = await runPrinting(`
      fn main() -> i32 {
        println('A');
        println('\\x7f');
        println('é');
        println('日');
        println('𐍈');
        println('©');
        return 0;
      }
    `);
    assert.equal(out, "A\n\x7f\né\n日\n𐍈\n©\n");
  });

  it("interpolates non-ASCII chars the same way it prints them", async () => {
    const out = await runPrinting(`
      fn main() -> i32 {
        let c = '日';
        println("c=\${c}");
        println("\${'𐍈'}!");
        return 0;
      }
    `);
    assert.equal(out, "c=日\n𐍈!\n");
  });

  it("interpolates a lone char at every UTF-8 width, pinning the exact stdout bytes", async () => {
    // `let s = "${c}";` is the one-piece scalar path: with no literal text to
    // ride along, lowering formats the char through rho_fmt_char alone. That
    // helper once wrote multi-byte sequences without masking the continuation
    // bytes; this pins the exact bytes for all four UTF-8 widths (1, 2, 3 and
    // 4 bytes: U+007F, U+00E9, U+4E2D, U+10348).
    const out = await runPrinting(`
      fn main() -> i32 {
        let c1 = '\\x7f';
        let c2 = 'é';
        let c3 = '中';
        let c4 = '𐍈';
        let s1 = "\${c1}";
        let s2 = "\${c2}";
        let s3 = "\${c3}";
        let s4 = "\${c4}";
        println(s1);
        println(s2);
        println(s3);
        println(s4);
        return 0;
      }
    `);
    assert.equal(out, "\x7f\né\n中\n𐍈\n");
    // And the very bytes on the wire, one line per width, each ending in \n.
    assert.equal(
      Buffer.from(out, "utf8").toString("hex"),
      "7f0a" + "c3a90a" + "e4b8ad0a" + "f0908d880a",
    );
  });

  it("byte's range is 0..255 spelled -0..255, and the wrap is arithmetic", async () => {
    // The fold makes `-0` a byte literal, but the domain holds no negative
    // value: `-1` is out of range, and byte arithmetic wraps — the
    // ARITHMETIC law (byte + byte masks) — which keeps the same value
    // reachable.
    const rejected = compile("fn main() -> i32 { let b: byte = -1; return 0; }");
    assert.equal(rejected.ok, false);
    assert.ok(
      rejected.diagnostics.some((d) => d.message.includes("out of range for byte")),
      JSON.stringify(rejected.diagnostics),
    );
    const out = await runPrinting(`
      fn main() -> i32 {
        let b: byte = 0;
        let wrapped = b - 1byte;
        println(wrapped as i32);
        return wrapped as i32;
      }
    `);
    assert.equal(out, "255\n");
    const rejected256 = compile("fn main() -> i32 { let b: byte = 256; return 0; }");
    assert.equal(rejected256.ok, false);
    assert.ok(
      rejected256.diagnostics.some((d) => d.message === "integer literal 256 is out of range for byte (0..255)"),
      JSON.stringify(rejected256.diagnostics),
    );
    const negativeLiteral = compile("fn main() -> i32 { let b: byte = -256; return 0; }");
    assert.equal(negativeLiteral.ok, false, "the literal 256 under the unary minus must not adapt to byte");
  });

  it("a spelling below the i32 floor is out of range", async () => {
    // `-2147483649` folds into one negative literal, and the signed range
    // refuses it: the window that read it as i32 max is gone.
    const result = compile("fn main() -> i32 { let x: i32 = -2147483649; return x; }");
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) =>
        d.message.includes("-2147483649 is out of range for i32 (-2147483648..2147483647)"),
      ),
      JSON.stringify(result.diagnostics),
    );
  });

  it("the i64 floor spells directly; only past the domain is rejected", async () => {
    const result = compile("fn main() -> i64 { let x: i64 = -9223372036854775808i64; return x; }");
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const { instance } = await WebAssembly.instantiate(result.wasm!.slice(), IMPORTS);
    const value = (instance.exports["main"] as () => bigint)();
    assert.equal(value, -9223372036854775808n);
    // The subtraction idiom keeps working beside it.
    const idiom = compile("fn main() -> i64 { let x: i64 = -9223372036854775807i64 - 1i64; return x; }");
    assert.equal(idiom.ok, true, JSON.stringify(idiom.diagnostics));
    for (const spelling of ["18446744073709551615i64", "9223372036854775808i64"]) {
      const rejected = compile(`fn main() -> i64 { let x: i64 = ${spelling}; return x; }`);
      assert.equal(rejected.ok, false, `${spelling} must not compile`);
      assert.ok(
        rejected.diagnostics.some((d) => d.message.includes("is out of range for i64")),
        JSON.stringify(rejected.diagnostics),
      );
    }
  });

  it("self-referential generic structs instantiate", async () => {
    // Every struct is a reference, so a struct whose field has its own type is
    // a fixed-size cell; construction simply needs a value to link from, so
    // the chain bottoms out in an Option (or None).
    const { value, liveObjects } = await runMain(`
      struct S[T] { f: Option[S[T]], v: T }
      fn main() -> i32 {
        let inner: S[i32] = S { f: None, v: 7 };
        let outer: S[i32] = S { f: Some(inner), v: 3 };
        let nested = match outer.f {
          Some(node) => node.v,
          None => 0,
        };
        return outer.v * 10 + nested;
      }
    `);
    assert.equal(value, 37);
    assert.equal(liveObjects, 0);
  });

  it("mutually recursive generic structs compile and instantiate", async () => {
    const { value, liveObjects } = await runMain(`
      struct A[T] { b: Option[B[T]], v: T }
      struct B[T] { a: Option[A[T]], w: T }
      fn main() -> i32 {
        let b: B[i32] = B { a: None, w: 9 };
        let a: A[i32] = A { b: Some(b), v: 4 };
        let seen = match a.b {
          Some(side) => side.w,
          None => 0,
        };
        return a.v * 10 + seen;
      }
    `);
    assert.equal(value, 49);
    assert.equal(liveObjects, 0);
  });

  it("every hashable primitive works as a map key", async () => {
    // The key law: bool, byte, char, string, i32 and i64 hash; everything
    // else is rejected at the declaration site.
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut mb: Map[bool, i32] = Map.new();
        mb.set(true, 1);
        mb.set(false, 2);
        let mut mbyte: Map[byte, i32] = Map.new();
        mbyte.set(200, 3);
        let mut mc: Map[char, i32] = Map.new();
        mc.set('é', 4);
        let mut ms: Map[string, i32] = Map.new();
        ms.set("k", 5);
        let mut m64: Map[i64, i32] = Map.new();
        m64.set(4294967297i64, 6);
        return pick(mb.get(true)) + pick(mb.get(false)) + pick(mbyte.get(200))
          + pick(mc.get('é')) + pick(ms.get("k")) + pick(m64.get(4294967297i64));
      }
      fn pick(o: Option[i32]) -> i32 {
        return match o {
          Some(v) => v,
          None => 0,
        };
      }
    `);
    assert.equal(value, 21);
    assert.equal(liveObjects, 0);
  });

  it("map and set reject every non-key type with the reason named; composites of key types compile", async () => {
    for (const [key, what] of [
      ["f64", "'f64'"],
      ["f32", "'f32'"],
      ["Array[i32]", "'Array[i32]'"],
      ["(i32) -> i32", undefined],
    ] as const) {
      const map = compile(`fn main() -> i32 { let m: Map[${key}, i32] = Map.new(); return 0; }`);
      assert.equal(map.ok, false, `Map[${key}, i32] must not compile`);
      assert.ok(
        map.diagnostics.some(
          (d) =>
            d.message.startsWith("Map keys: ") &&
            d.message.includes(" cannot be hashed"),
        ),
        `Map[${key}]: ${JSON.stringify(map.diagnostics)}`,
      );
      if (what !== undefined) {
        assert.ok(
          map.diagnostics.some((d) => d.message.includes(what)),
          `the message must name '${key}': ${JSON.stringify(map.diagnostics)}`,
        );
      }
      const set = compile(`fn main() -> i32 { let s: Set[${key}] = Set.new(); return 0; }`);
      assert.equal(set.ok, false, `Set[${key}] must not compile`);
      assert.ok(
        set.diagnostics.some((d) => d.message.startsWith("Set elements: ")),
        JSON.stringify(set.diagnostics),
      );
    }
    // A struct, an enum and Option over a key type are KEYS now: the table
    // synthesizes the member walks. A struct with a user `impl Eq` stays
    // refused, with the reason spelled.
    const struct = compile(
      "struct P { x: i32 }\nfn main() -> i32 { let m: Map[P, i32] = Map.new(); return 0; }",
    );
    assert.equal(struct.ok, true, JSON.stringify(struct.diagnostics));
    const enumKey = compile(
      "enum E { A, B }\nfn main() -> i32 { let m: Map[E, i32] = Map.new(); return 0; }",
    );
    assert.equal(enumKey.ok, true, JSON.stringify(enumKey.diagnostics));
    const eq = compile(
      "struct P { x: i32 }\nimpl Eq for P { fn eq(self, other: P) -> bool { return self.x == other.x; } }\nfn main() -> i32 { let m: Map[P, i32] = map_new(); return 0; }",
    );
    assert.equal(eq.ok, false);
    assert.ok(
      eq.diagnostics.some((d) => d.message.includes("'P' cannot be hashed") && d.message.includes("impl Eq")),
      JSON.stringify(eq.diagnostics),
    );
  });

  it("the rejected ends of the cast table carry their exact messages", async () => {
    const rejected = (
      expr: string,
      message: string,
    ): void => {
      const result = compile(`fn main() -> i32 { let q = ${expr}; return 0; }`);
      assert.equal(result.ok, false, `${expr} must not compile`);
      assert.ok(
        result.diagnostics.some((d) => d.message === message),
        `${expr}: expected '${message}' in ${JSON.stringify(result.diagnostics)}`,
      );
    };
    rejected("'a' as i64", "cannot cast 'char' to 'i64'");
    rejected("5 as char", "cannot cast 'i32' to 'char': a char must stay a valid Unicode scalar value; cast to byte first for the Latin-1 range");
    rejected("5.0 as char", "cannot cast 'f64' to 'char': only byte can be cast to char (Latin-1)");
    rejected("true as i32", "cannot cast 'bool' to 'i32': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[bool] for i32' with a 'from' method ('s as i32'), or through 'impl TryFrom[bool] for i32' when it can fail ('s as? i32')");
    rejected('"s" as i32', "cannot cast 'string' to 'i32': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[string] for i32' with a 'from' method ('s as i32'), or through 'impl TryFrom[string] for i32' when it can fail ('s as? i32')");
    rejected("() as i32", "cannot cast 'unit' to 'i32': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[unit] for i32' with a 'from' method ('s as i32'), or through 'impl TryFrom[unit] for i32' when it can fail ('s as? i32')");
  });

  it("a 2000-arm literal match compiles and runs (iterative arm lowering)", async () => {
    // Regression pin: the arm chain is lowered iteratively, so arm count is
    // bounded by memory, not the JavaScript stack.
    let arms = "";
    for (let k = 0; k < 2000; k++) arms += `    ${k} => ${k + 1},\n`;
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut n = 0;
        for i in 0..3 {
          n = i;
        }
        match n {
${arms}    _ => -1,
        }
      }
    `);
    assert.equal(value, 3);
    assert.equal(liveObjects, 0);
  });

  it("a module of 2000 functions compiles in bounded time", (t) => {
    // A wall pin, so it runs under the wall-pin law (test/wall-pins.ts, the
    // shared guard kit scaling.test.ts and constprop.test.ts open their timed
    // pins with). Observed live on 2026-12-22 red at 12852ms under a 1-minute
    // load average of 130-210 and at 11421ms under ~180, while quiet isolated
    // reruns of the same pin on the same machine read 2023ms and 2769ms — the
    // pass was healthy, the clock was biased. The gates run in the kit's
    // order: the calibration kernel against its quiet anchor first (the
    // uniform-slowdown skip names the observed ratio), then the 1-minute load
    // average against the saturation bar, then the churn probe — five warm
    // reps of a small module of this same shape, whose readings showed the
    // surrounding load in 3 of 4 rounds while this guard was wired. The
    // bound itself is untouched: after revalidateWallPin re-reads the
    // machine, a breach takes one more re-measure round on the re-validated
    // quiet clock and throws only if the minimum across rounds still
    // breaches — load inflates a reading, never deflates it. The residual is
    // the kit's own, named in wall-pins.ts's header: sustained same-priority
    // compile-only inflation below the saturation bar with no spread
    // anywhere is the one shape no cheap detector sees.
    if (skipOnLoadedMachine(t)) return;
    if (skipOnSaturatedMachine(t)) return;
    const functionsModuleSource = (n: number): string => {
      let source = "";
      for (let i = 0; i < n; i++) {
        source += `fn f${i}(x: i32) -> i32 {\n  let y = x * ${i} + 7;\n  return y - 3;\n}\n`;
      }
      return source + "fn main() -> i32 { return f0(1) + f1(2); }\n";
    };
    // The churn probe's workload: the pin's own shape at a size whose five
    // warm reps cost a few percent of one measured round, big enough that a
    // scheduling gap shows in their spread and small enough to open the pin.
    const probeSource = functionsModuleSource(400);
    const probeCompile = (): void => {
      const r = compile(probeSource);
      assert.equal(r.ok, true, JSON.stringify(r.diagnostics));
    };
    probeCompile(); // warm the probe's costs before the churn reps compare them
    const probe = churnReading(probeCompile);
    if (skipWallPin(t, probe)) return;
    const source = functionsModuleSource(2000);
    const timedFullCompileMs = (): number => {
      const t0 = performance.now();
      const result = compile(source);
      const elapsed = performance.now() - t0;
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 2));
      return elapsed;
    };
    const elapsed = timedFullCompileMs();
    // The gate's verdicts are seconds stale by here; revalidateWallPin
    // re-reads the machine (saturation bar, calibration kernel, the probe
    // re-run against its gate-time floor) before the bound may speak.
    if (revalidateWallPin(t, probeCompile, probe.min)) return;
    if (elapsed < 5000) return;
    // The bound breached: one more round on the re-validated quiet clock,
    // then the min across rounds decides.
    const again = timedFullCompileMs();
    if (skipOnReloadedMachine(t)) return;
    const finalMs = Math.min(elapsed, again);
    assert.ok(finalMs < 5000, `compiling 2000 functions took ${finalMs.toFixed(0)}ms (min across rounds) — must stay linear`);
  });

  it("the digit separator law holds end to end", async () => {
    // `_` may sit anywhere inside a digit run — doubled, trailing, leading
    // after a radix prefix — and never changes the value.
    const { value, liveObjects } = await runMain(`
      fn main() -> i64 {
        return (1__2 + 1_ + 0x_FF) as i64;
      }
    `);
    assert.equal(value, 268n);
    assert.equal(liveObjects, 0);
  });

  it("a NUL byte rides in a string unchanged", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let s = "a\\x00b";
        let built = "a" + "\\x00" + "b";
        if s.len() == 3 && s == built { 1 } else { 0 }
      }
    `);
    assert.equal(value, 1);
    assert.equal(liveObjects, 0);
  });

  it("string += grows across 10,000 appends with the exact final text", async () => {
    // The amortized-growth law: repeated appends stay correct, and the buffer
    // is reused rather than leaking one allocation per append.
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut s = "";
        let mut i = 0;
        while i < 10_000 {
          s += "xy";
          i += 1;
        }
        return s.len() - 20000;
      }
    `);
    assert.equal(value, 0);
    assert.equal(liveObjects, 0);
  });

  it("shadowing rebinds in the same scope and the initializer reads the shadowed value", async () => {
    // Lowering scopes the new name only after its own initializer evaluates:
    // `let x = x + 1` reads the outer x, and a
    // string redeclaration must not fail the RC balance check as a read before init.
    // The checker always resolved the initializer to the outer binding; the
    // two passes must agree.
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let x = 1;
        let x = x + 1;
        let s = "a";
        let s = s + "b";
        if s == "ab" { x } else { 999 }
      }
    `);
    assert.equal(value, 2);
    assert.equal(liveObjects, 0);
  });

  it("shadowing a closure-captured cell keeps both laws: cell shared, new local fresh", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut x = 1;
        let inc = fn() -> i32 {
          x += 1;
          return x;
        };
        let x = inc();
        let y = inc();
        return x * 10 + y;
      }
    `);
    assert.equal(value, 23, "the new x holds inc()'s first result (2); inc() keeps counting the cell (3)");
    assert.equal(liveObjects, 0);
  });
});

describe("misc lowering paths", () => {
  it("named fns are first-class values: mutual recursion rides the bound fn value", async () => {
    // The re-entrancy face the fn-value pins never spell: two named fns
    // that call each other, reached through ordinary `let` bindings rather
    // than their own names. Every call goes through the indirect invoke
    // set while the previous frame is still live — isEven(10) re-enters
    // odd ten deep, isOdd(7) even seven deep, and the leak counter holds
    // zero through the whole mutual unwind.
    const { value, liveObjects } = await runMain(`
      fn even(n: i32) -> bool { if n == 0 { return true; } return odd(n - 1); }
      fn odd(n: i32) -> bool { if n == 0 { return false; } return even(n - 1); }
      fn main() -> i32 {
        let isEven = even;
        let isOdd = odd;
        if isEven(10) && isOdd(7) { return 1; }
        return 0;
      }
    `);
    assert.equal(value, 1);
    assert.equal(liveObjects, 0);
  });

  it("unit locals, unit early returns and unit expression statements lower and run", async () => {
    const { value } = await runMain(`
      fn side(flag: bool) {
        if flag {
          return;
        }
      }
      fn main() -> i32 {
        let u: unit = ();
        ();
        side(true);
        side(false);
        return 7;
      }
    `);
    assert.equal(value, 7);
  });

  it("string += accumulates through rho_str_concat", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut s = "a";
        s += "b";
        s += "cde";
        return s.len();
      }
    `);
    assert.equal(value, 5, "\"a\"+\"b\"+\"cde\" is five characters");
  });

  it("i64 shifts take a widened i32 count; heap and scalar array gets both run", async () => {
    // `b << 1` widens the byte left operand to the count's i32: the shift
    // computes in i32 (400), while byte + byte keeps the masked wrap (200 as
    // a byte + 100 as a byte is 44).
    const { value } = await runMain(`
      fn main() -> i32 {
        let x: i64 = 1;
        let big = x << 2;
        let mut nums: Array[i32] = Array.new();
        nums.push(40);
        let mut words: Array[string] = Array.new();
        words.push("w");
        let b: byte = 200;
        return big as i32 + nums.get(0) + words.get(0).len() + (b << 1) + (b + 100 as byte) as i32;
      }
    `);
    assert.equal(value, 4 + 40 + 1 + 400 + 44);
  });
});

describe("UTF-8 decode: EE/EF leads accept second bytes A0..BF", () => {
  // The three-byte decoder's surrogate-exclusion law applies to the ED lead
  // only: EE and EF leads accept second bytes A0..BF, so U+FEFF, U+FFFD
  // itself and all of U+F000..U+FFFF decode through. Raw bytes reach the
  // runtime decoder through readLine.
  const encoder = new TextEncoder();
  async function charsCountOf(bytes: Uint8Array): Promise<{ count: number; printed: string }> {
    const result = compile(
      `fn main() -> i32 {\n  let line = match readLine() { Some(t) => t, None => "" };\n  println(line.charsCount());\n  return line.charsCount() as i32;\n}\n`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    let idx = 0;
    let printed = "";
    const instance = await instantiateRho(
      result.wasm!.slice(),
      (text) => (printed += text),
      () => (idx++ === 0 ? bytes : null),
    );
    const value = (instance.exports["main"] as () => number)();
    return { count: value, printed };
  }

  const cases: Array<[string, Uint8Array, number]> = [
    ["BOM U+FEFF", new Uint8Array([0xef, 0xbb, 0xbf, 0x0a]), 1],
    ["U+FFFD itself", new Uint8Array([0xef, 0xbf, 0xbd, 0x0a]), 1],
    ["U+E000 (private use, EE lead)", new Uint8Array([0xee, 0xa0, 0x80, 0x0a]), 1],
    ["U+F000 (EF lead A0 second)", new Uint8Array([0xef, 0xa0, 0x80, 0x0a]), 1],
    ["U+FFFD-ed U+FFFE", new Uint8Array([0xef, 0xbf, 0xbe, 0x0a]), 1],
    ["ED high surrogate lead still rejected", new Uint8Array([0xed, 0xa0, 0x80, 0x0a]), 3],
    ["euro sign E2 82 AC", new Uint8Array([0xe2, 0x82, 0xac, 0x0a]), 1],
  ];
  for (const [name, bytes, want] of cases) {
    it(`decodes ${name} to ${want} scalar(s)`, async () => {
      const { count } = await charsCountOf(bytes);
      assert.equal(Number(count), want);
    });
  }
});
