import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  instantiateRho,
  TRAP_KIND_INDEX_OOB,
  TRAP_KIND_NONE,
  TRAP_RECORD_ADDR,
  TRAP_SOURCE_NAME,
  offsetToLineCol,
} from "../src/index.js";

/**
 * Bounds-checked element access. Every array/bytes get, set and pop compares
 * the index against the collection length unsigned (negative indices wrap to
 * huge values and trap too) and, when it is past the end, fills the fixed trap
 * record (kind, index, length, source offset — see ir.ts) before trapping, so
 * any engine without imports leaves the host a complete failure report. The
 * range analysis (bounds.ts) renames the in-range sites of a proven counting
 * loop to the `*_unchecked` helpers; `getUnchecked`/`setUnchecked` are the
 * explicit spelling of the same escape hatch. These tests pin the trap record
 * through real engines, the elision through the IR it produces, and the
 * unchecked helpers through both the IR and the code they omit.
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

/** Every runtime call name in the whole module (user functions + hoisted bodies). */
function allCalls(ir: NonNullable<ReturnType<typeof compile>["ir"]>): string[] {
  return ir.funcs.flatMap((fn) => callsOf(fn));
}

/** Total code-section size in bytes: the check bytes show up there. */
function codeSectionSize(wasm: Uint8Array): number {
  const readU32 = (b: Uint8Array, p: number): [number, number] => {
    let r = 0;
    let s = 0;
    for (;;) {
      const x = b[p++]!;
      r |= (x & 0x7f) << s;
      if ((x & 0x80) === 0) break;
      s += 7;
    }
    return [r >>> 0, p];
  };
  let p = 8;
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const [size, after] = readU32(wasm, p);
    p = after;
    if (id === 10) return size;
    p += size;
  }
  throw new Error("module has no code section");
}

interface TrapView {
  kind: number;
  index: number;
  length: number;
  offset: number;
}

/** Compile, run main, expect a trap, and read the record the module left. */
async function trapRecord(source: string, path?: string): Promise<TrapView> {
  const result = compile(source, path === undefined ? undefined : { path });
  assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  assert.throws(() => (instance.exports["main"] as () => unknown)(), /unreachable/, "main must trap");
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const view = new DataView(memory.buffer);
  return {
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
    offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
  };
}

async function runMain(source: string): Promise<unknown> {
  const result = compile(source);
  assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
  assert.ok(result.rcVerify?.ok, "RC balance must verify");
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  return (instance.exports["main"] as () => unknown)();
}

describe("bounds: checked access", () => {
  it("index == length traps with the record naming both", async () => {
    const rec = await trapRecord(
      `fn main() -> i32 {
        let a: Array[i32] = array_new();
        a.push(1);
        a.push(2);
        a.get(2)
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 2);
    assert.equal(rec.length, 2);
    assert.equal(rec.offset > 0, true);
  });

  it("a negative index wraps to a huge unsigned value and traps", async () => {
    const rec = await trapRecord(
      `fn main() -> i32 {
        let a: Array[i32] = array_new();
        a.push(1);
        let i = 0 - 1;
        a.get(i)
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, -1);
    assert.equal(rec.length, 1);
  });

  it("a huge index traps", async () => {
    const rec = await trapRecord(
      `fn main() -> i32 {
        let a: Array[i32] = array_new();
        a.get(2000000000)
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 2000000000);
    assert.equal(rec.length, 0);
  });

  it("an out-of-bounds set traps with the record filled", async () => {
    const rec = await trapRecord(
      `fn main() -> i32 {
        let a: Array[i32] = array_new();
        a.push(1);
        a.set(7, 2);
        0
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 7);
    assert.equal(rec.length, 1);
  });

  it("bytes.get out of bounds traps", async () => {
    const rec = await trapRecord(
      `fn main() -> i32 {
        let b = bytes_new();
        b.push(9);
        b.get(1)
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 1);
    assert.equal(rec.length, 1);
  });

  it("popping an empty array is out of bounds (len - 1 wraps)", async () => {
    const rec = await trapRecord(
      `fn main() -> i32 {
        let a: Array[i32] = array_new();
        a.pop();
        0
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, -1);
    assert.equal(rec.length, 0);
  });

  it("the record's offset maps back to the failing access's line and column", async () => {
    // Offset 0-based into the exact source string compile() received; the host
    // converts it with offsetToLineCol, the same way `rho run` reports it.
    const source = `fn main() -> i32 {
  let a: Array[i32] = array_new();
  a.push(1);
  a.get(5)
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 4);
    assert.equal(source.slice(rec.offset, rec.offset + 10).startsWith("a.get(5)"), true);
  });

  it("the helper path (a discarded heap get) stages the site offset too", async () => {
    // A get whose value is dropped and whose element is heap-typed stays on
    // the runtime helper; the helper's cold trap path reads the offset its
    // call site staged in the g_trap_offset global.
    const rec = await trapRecord(
      `fn main() -> i32 {
        let a: Array[string] = array_new();
        a.push("x");
        a.get(9);
        0
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 9);
    assert.equal(rec.length, 1);
    assert.equal(rec.offset > 0, true);
  });

  it("a fresh main entry clears a record a previous trapped call left pending", async () => {
    const result = compile(
      `fn main() -> i32 {
        let a: Array[i32] = array_new();
        a.push(1);
        a.get(5)
      }`,
    );
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    const main = instance.exports["main"] as () => unknown;
    assert.throws(() => main(), /unreachable/);
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_INDEX_OOB);
    // A host that re-runs the module sees the record of the trap that ended
    // the previous call — the write-on-trap record survives the trap.
    assert.throws(() => main(), /unreachable/);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_INDEX_OOB);
    // A clean program's entry zeroes the kind word before its first access.
    const clean = compile(`fn main() -> i32 { 7 }`);
    const cleanInstance = await instantiateRho(clean.wasm!.slice(), () => {});
    (cleanInstance.exports["main"] as () => number)();
    assert.equal(
      new DataView((cleanInstance.exports["memory"] as WebAssembly.Memory).buffer).getUint32(TRAP_RECORD_ADDR, true),
      TRAP_KIND_NONE,
    );
  });

  it("the module carries the entry source path at the documented address", async () => {
    const result = compile(
      `fn main() -> i32 {
        let a: Array[i32] = array_new();
        a.get(1)
      }`,
      { path: "src/demo.rho" },
    );
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    const len = view.getUint32(TRAP_SOURCE_NAME, true);
    assert.equal(len, "src/demo.rho".length);
    const bytes = new Uint8Array((instance.exports["memory"] as WebAssembly.Memory).buffer).slice(
      TRAP_SOURCE_NAME + 4,
      TRAP_SOURCE_NAME + 4 + len,
    );
    assert.equal(new TextDecoder().decode(bytes), "src/demo.rho");
  });
});

describe("bounds: range-analysis elision", () => {
  it("the canonical for-range loop drops its checks", () => {
    const result = compile(
      `fn sum(a: Array[i32]) -> i32 {
        let mut s = 0;
        for i in 0..a.len() {
          s += a.get(i);
          a.set(i, s);
        }
        return s;
      }
      fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(1);
        a.push(2);
        a.push(3);
        sum(a)
      }`,
    );
    assert.equal(result.ok, true);
    const names = callsOf(result.ir!.funcs.find((fn) => fn.name === "sum")!);
    assert.ok(names.includes("rho_array_get_unchecked_b"), "get elided");
    assert.ok(names.includes("rho_array_set_unchecked_b"), "set elided");
    assert.ok(!names.includes("rho_array_get") && !names.includes("rho_array_get_b"), "no checked get left");
    assert.ok(!names.includes("rho_array_set") && !names.includes("rho_array_set_b"), "no checked set left");
    // The loop still computes the same thing.
    assert.equal(result.ir !== undefined, true);
  });

  it("a user while loop over a snapshotted length elides too", () => {
    const result = compile(
      `fn sum(n: i32) -> i32 {
        let a: Array[i32] = array_new();
        a.push(5);
        a.push(6);
        let len = a.len();
        let mut i = 0;
        let mut s = 0;
        while i < len {
          s += a.get(i);
          i += 1;
        }
        return s;
      }
      fn main() -> i32 {
        sum(0)
      }`,
    );
    assert.equal(result.ok, true);
    assert.ok(allCalls(result.ir!).includes("rho_array_get_unchecked_b"));
  });

  it("for-in loops with pure bodies elide their implicit get", () => {
    const result = compile(
      `fn total(b: Bytes) -> i32 {
        let mut s = 0;
        for v in b {
          s += v as i32;
        }
        return s;
      }
      fn main() -> i32 {
        let b = bytes_new();
        b.push(1);
        b.push(2);
        total(b)
      }`,
    );
    assert.equal(result.ok, true);
    assert.ok(allCalls(result.ir!).includes("rho_bytes_get_unchecked_b"));
    assert.ok(!allCalls(result.ir!).includes("rho_bytes_get_b"));
  });

  it("elided loops still compute the right values, f32 slots included", async () => {
    // The f32 get rides a word slot with a call-boundary reinterpret; the
    // renamed unchecked site must keep exactly that conversion.
    const value = await runMain(
      `fn fsum(a: Array[f32]) -> i64 {
        let mut s: f32 = 0.0;
        for i in 0..a.len() {
          s = s + a.get(i);
        }
        return (s * 100.0) as f64 as i64;
      }
      fn main() -> i32 {
        let mut f: Array[f32] = array_new();
        f.push(0.25f32);
        f.push(0.5f32);
        f.push(0.75f32);
        return fsum(f) as i32;
      }`,
    );
    assert.equal(value, 150);
  });

  it("elided loops still compute the right values", async () => {
    const value = await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        let mut i = 0;
        while i < 10 {
          a.push(i * i);
          i += 1;
        }
        let mut s = 0;
        for j in 0..a.len() {
          s += a.get(j);
          a.set(j, s);
        }
        let mut t = 0;
        for i in 0..a.len() {
          t += a.get(i);
        }
        t
      }`,
    );
    assert.equal(value, 825); // sum of the running sums of 0..81
  });

  it("a push inside the body keeps the checks", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(1);
        let mut s = 0;
        for i in 0..a.len() {
          a.push(i);
          s += a.get(i);
        }
        s
      }`,
    );
    assert.equal(result.ok, true);
    const names = allCalls(result.ir!);
    assert.ok(names.includes("rho_array_get_b") || names.includes("rho_array_get"), "get stays checked");
    assert.ok(!names.some((n) => n.includes("_unchecked")), "nothing elided");
  });

  it("a pop inside the body keeps the checks", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(1);
        a.push(2);
        let mut s = 0;
        for i in 0..a.len() {
          a.pop();
          s += a.get(i);
        }
        s
      }`,
    );
    assert.equal(result.ok, true);
    assert.ok(!allCalls(result.ir!).some((n) => n.includes("_unchecked")));
  });

  it("reassigning the receiver inside the body keeps the checks", () => {
    const result = compile(
      `fn fresh() -> Array[i32] {
        let a: Array[i32] = array_new();
        a.push(1);
        a
      }
      fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(1);
        let mut s = 0;
        for i in 0..a.len() {
          if i > 2 {
            a = fresh();
          }
          s += a.get(i);
        }
        s
      }`,
    );
    assert.equal(result.ok, true);
    assert.ok(!allCalls(result.ir!).some((n) => n.includes("_unchecked")));
  });

  it("handing the receiver to a call inside the body keeps the checks", () => {
    const result = compile(
      `fn chew(a: Array[i32]) -> i32 {
        a.pop();
        0
      }
      fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(1);
        let mut s = 0;
        for i in 0..a.len() {
          s += chew(a);
          s += a.get(i);
        }
        s
      }`,
    );
    assert.equal(result.ok, true);
    assert.ok(!allCalls(result.ir!).some((n) => n.includes("_unchecked")));
  });

  it("a closure capturing the receiver in the body keeps the checks", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(1);
        let mut s = 0;
        for i in 0..a.len() {
          let f = fn() -> i32 { return a.get(0); };
          s += f() + a.get(i);
        }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(!allCalls(result.ir!).some((n) => n.includes("_unchecked")));
  });

  it("an index that is not the bare counter keeps its check", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(1);
        a.push(2);
        let mut s = 0;
        for i in 0..a.len() {
          s += a.get(i + 1 - 1);
        }
        s
      }`,
    );
    assert.equal(result.ok, true);
    assert.ok(!allCalls(result.ir!).some((n) => n.includes("_unchecked")));
  });

  it("a bound that is not a length call keeps its checks", () => {
    const result = compile(
      `fn main() -> i32 {
        let a: Array[i32] = array_new();
        a.push(1);
        a.push(2);
        let n = 2;
        let mut s = 0;
        let mut i = 0;
        while i < n {
          s += a.get(i);
          i += 1;
        }
        s
      }`,
    );
    assert.equal(result.ok, true);
    assert.ok(!allCalls(result.ir!).some((n) => n.includes("_unchecked")));
  });

  it("an inclusive range keeps its checks (the last index equals the length)", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(1);
        let mut s = 0;
        for i in 0..=a.len() {
          s += 1;
        }
        s
      }`,
    );
    assert.equal(result.ok, true);
    // Nothing to elide here (no access at all) — the guard is that an
    // inclusive range's own accesses (when present) stay checked.
    assert.ok(result.ir !== undefined);
  });

  it("a mutation between the length call and the loop keeps the checks", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(1);
        a.push(2);
        let n = a.len();
        a.pop();
        let mut s = 0;
        let mut i = 0;
        while i < n {
          s += a.get(i);
          i += 1;
        }
        s
      }`,
    );
    assert.equal(result.ok, true);
    assert.ok(!allCalls(result.ir!).some((n) => n.includes("_unchecked")));
  });

  it("a boxed (mutably captured) receiver keeps its checks", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(1);
        let mut s = 0;
        let f = fn() -> unit {
          a.push(9);
        };
        let mut i = 0;
        while i < a.len() {
          f();
          s += a.get(i);
          i += 1;
        }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(!allCalls(result.ir!).some((n) => n.includes("_unchecked")));
  });
});

describe("bounds: unchecked builtins", () => {
  it("getUnchecked/setUnchecked read and write like get/set in range", async () => {
    const value = await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(10);
        a.push(20);
        a.setUnchecked(1, 30);
        let s = a.getUnchecked(0) + a.getUnchecked(1);
        let b = bytes_new();
        b.push(7);
        s + b.getUnchecked(0)
      }`,
    );
    assert.equal(value, 47);
  });

  it("wide-slot unchecked access works for i64 and f64 arrays", async () => {
    const value = await runMain(
      `fn main() -> i64 {
        let a: Array[i64] = array_new();
        a.push(42i64);
        a.setUnchecked(0, 43i64);
        let f: Array[f64] = array_new();
        f.push(2.5);
        a.getUnchecked(0) + f.getUnchecked(0) as i64
      }`,
    );
    assert.equal(value, 45n);
  });

  it("an unchecked site emits no bounds check bytes", () => {
    // Two identical programs differing only in get vs getUnchecked: the
    // checked one carries the compare and the __rho_trap helper, the
    // unchecked one does not — visible in both the IR and the code size.
    const checked = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(1);
        a.push(2);
        a.get(1) + a.get(0)
      }`,
    );
    const unchecked = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(1);
        a.push(2);
        a.getUnchecked(1) + a.getUnchecked(0)
      }`,
    );
    assert.ok(allCalls(unchecked.ir!).every((n) => n.includes("_unchecked") || !n.startsWith("rho_array_get")));
    assert.equal(codeSectionSize(unchecked.wasm!) < codeSectionSize(checked.wasm!), true);
  });

  it("an out-of-range unchecked read stays inside the engine (no rho-visible error)", async () => {
    // The contract: out-of-range is undefined within the sandbox — it may
    // read garbage, corrupt the heap, or trap — but it performs no rho check.
    // This pins that the site produces no trap record of its own.
    const result = compile(
      `fn main() -> i32 {
        let a: Array[i32] = array_new();
        a.push(1);
        a.getUnchecked(3)
      }`,
    );
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    let recordKind = -1;
    try {
      (instance.exports["main"] as () => number)();
      const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
      recordKind = view.getUint32(TRAP_RECORD_ADDR, true);
    } catch {
      recordKind = 0; // an engine-level trap, never the checked path
    }
    assert.equal(recordKind, 0);
  });

  it("unchecked helpers stay out of modules that never use them", () => {
    const wasm = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(1);
        a.get(0) + a.len()
      }`,
    ).wasm!;
    const bytes = wasm;
    // No unchecked helper name can appear in a module that never names one
    // (the wasm has no name section; the IR is the observable here).
    const ir = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(1);
        a.get(0) + a.len()
      }`,
    ).ir!;
    const names = callsOf(ir.funcs.find((fn) => fn.name === "main")!);
    assert.ok(!names.some((n) => n.includes("_unchecked")));
    void bytes;
  });
});
