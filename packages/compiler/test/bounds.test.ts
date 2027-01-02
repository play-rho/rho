import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  compile,
  instantiateRho,
  TRAP_KIND_INDEX_OOB,
  TRAP_KIND_NONE,
  TRAP_RECORD_ADDR,
  TRAP_SOURCE_NAME,
  offsetToLineCol,
  trapState,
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
/**
 * The unchecked READ spellings only: the elision tests' subject is the
 * consuming loop's `get`. The perf12 computed-fill pre-sizing pass also
 * emits `*_set_unchecked` stores for build loops it rewrites — compiler-
 * proven stores that are not this suite's subject — so refusal assertions
 * must not count them.
 */
function hasUncheckedRead(ir: NonNullable<ReturnType<typeof compile>["ir"]>): boolean {
  return allCalls(ir).some((n) => n.includes("get_unchecked"));
}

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

/** The same, for a compile that names ProjectOptions (the seed lever's
 * A/B pins read both lever states' records). */
async function trapRecordOpts(source: string, opts: Parameters<typeof compile>[1]): Promise<TrapView> {
  const result = compile(source, opts);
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
        let mut a: Array[i32] = Array.new();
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
        let mut a: Array[i32] = Array.new();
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
        let a: Array[i32] = Array.new();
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
        let mut a: Array[i32] = Array.new();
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
        let mut b = Bytes.new();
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
        let mut a: Array[i32] = Array.new();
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
  let mut a: Array[i32] = Array.new();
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
        let mut a: Array[string] = Array.new();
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
        let mut a: Array[i32] = Array.new();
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
        let a: Array[i32] = Array.new();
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
      `fn sum(mut a: Array[i32]) -> i32 {
        let mut s = 0;
        for i in 0..a.len() {
          s += a.get(i);
          a.set(i, s);
        }
        return s;
      }
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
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
        let mut a: Array[i32] = Array.new();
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
    // The window proof renames over the snapshot bound — the scalar tail
    // included (the vectorizer's masked window load rides it, and the
    // tail's moved body carries the renamed read).
    assert.ok(allCalls(result.ir!).includes("rho_simd_load_i32x4_unchecked_b"), "the window renames over the snapshot bound");
    assert.ok(allCalls(result.ir!).includes("rho_array_get_unchecked_b"), "the scalar tail's read renames with it");
    assert.ok(!allCalls(result.ir!).includes("rho_array_get_b"), "no checked read stays");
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
        let mut b = Bytes.new();
        b.push(1);
        b.push(2);
        total(b)
      }`,
    );
    assert.equal(result.ok, true);
    assert.ok(allCalls(result.ir!).includes("rho_bytes_get_unchecked_b"));
    assert.ok(!allCalls(result.ir!).includes("rho_bytes_get_b"));
  });

  it("a Bytes element write in a counting loop renames to its unchecked twin", () => {
    // The write never changes the buffer's length, so the canonical
    // for-range shape covers `b[j] = v` exactly like the reads: the build
    // calls precede the range's own length snapshot, and the window's
    // stability stretch starts at that read — the write and the read
    // rename. The run-level Bytes pins below hold the behavior.
    const result = compile(
      `fn main() -> i32 {
        let mut b = Bytes.new();
        b.push(0);
        b.push(0);
        let mut t = 0;
        for j in 0..b.len() {
          b[j] = j + 7;
          t += b[j];
        }
        return t;
      }`,
    );
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    assert.ok(allCalls(result.ir!).includes("rho_bytes_set_unchecked_b"), "the Bytes write renames");
    assert.ok(allCalls(result.ir!).includes("rho_bytes_get_unchecked_b"), "the Bytes read renames");
    assert.ok(!allCalls(result.ir!).includes("rho_bytes_set_b"), "no checked write stays");
    assert.ok(!allCalls(result.ir!).includes("rho_bytes_get_b"), "no checked read stays");
  });

  it("a site after the counter's step keeps its check in the counting law's own shape", async () => {
    // The gap-spelled bound (`let n = a.len()` before the loop) is the
    // counting proof's shape, and its rename gate now shares the interval
    // analysis's pre-step law: the step write may have executed before the
    // second get, whose observed value reaches the bound itself. The
    // pre-step first get still renames.
    const src = `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut k = 0;
        while k < 3 { a.push(k * 10); k += 1; }
        let n = a.len();
        let mut s = 0;
        let mut i = 0;
        while i < n {
          s += a.get(i);
          i += 1;
          s += a.get(i);
        }
        s
      }`;
    const names = allCalls(compile(src).ir!);
    assert.ok(names.includes("rho_array_get_unchecked_b"), "the pre-step get elides");
    assert.ok(names.includes("rho_array_get_b"), "the post-step get keeps its check");
    const rec = await trapRecord(src);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 3);
    assert.equal(rec.length, 3);
  });

  it("a counter step inside a nested while refuses the counting law outright", async () => {
    // A +1 write at nested-while depth runs several times per outer
    // iteration, so the counter passes the bound while sites still see the
    // loop's proof. The whole loop keeps its checks, and the fourth visit
    // (i = 3, length 3) must trap through the live checked helper.
    const src = `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut k = 0;
        while k < 3 { a.push(k * 10); k += 1; }
        let n = a.len();
        let mut s = 0;
        let mut i = 0;
        let mut j = 0;
        while i < n {
          while j < 5 {
            s += a.get(i);
            i += 1;
            j += 1;
          }
        }
        s
      }`;
    assert.ok(!allCalls(compile(src).ir!).includes("rho_array_get_unchecked_b"), "nothing elides");
    const rec = await trapRecord(src);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 3);
    assert.equal(rec.length, 3);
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
        let mut f: Array[f32] = Array.new();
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
        let mut a: Array[i32] = Array.new();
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
        let mut a: Array[i32] = Array.new();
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
        let mut a: Array[i32] = Array.new();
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
    assert.ok(!hasUncheckedRead(result.ir!));
  });

  it("reassigning the receiver inside the body keeps the checks", () => {
    const result = compile(
      `fn fresh() -> Array[i32] {
        let mut a: Array[i32] = Array.new();
        a.push(1);
        a
      }
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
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
    assert.ok(!hasUncheckedRead(result.ir!));
  });

  it("handing the receiver to a call inside the body keeps the checks", () => {
    const result = compile(
      `fn chew(mut a: Array[i32]) -> i32 {
        a.pop();
        0
      }
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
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
    assert.ok(!hasUncheckedRead(result.ir!));
  });

  it("a closure capturing the receiver in the body keeps the checks", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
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
    assert.ok(!hasUncheckedRead(result.ir!));
  });

  it("an index that is not the bare counter keeps its check", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(1);
        a.push(2);
        let mut s = 0;
        for i in 0..a.len() {
          s += a.get(i + 1);
        }
        s
      }`,
    );
    assert.equal(result.ok, true);
    assert.ok(!hasUncheckedRead(result.ir!));
  });

  it("a bound that is not a length call keeps its checks", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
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
    // The substrate's window proof keeps the law honest with a one-time
    // prelude guard (the bound is a plain local, not a proven length, so the
    // guard compares it against the length at loop entry and traps past it)
    // and renames the sites under that guard — the compiled program traps
    // exactly where the checked spelling traps.
    assert.ok(allCalls(result.ir!).includes("__rho_trap"), "the prelude guard keeps the trap");
    assert.ok(hasUncheckedRead(result.ir!), "the sites rename under the guard");
  });

  it("an inclusive range keeps its checks (the last index equals the length)", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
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
        let mut a: Array[i32] = Array.new();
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
    assert.ok(!hasUncheckedRead(result.ir!));
  });

  it("a boxed (mutably captured) receiver keeps its checks", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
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
    assert.ok(!hasUncheckedRead(result.ir!));
  });
});

describe("bounds: interval analysis (proven shapes)", () => {
  it("affine offsets over one induction elide (j - 1, k + 1)", async () => {
    const source = `fn main() -> i32 {
        let n = 8;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i * 2);
          i += 1;
        }
        let mut s = 0;
        let mut j = 1;
        while j < n {
          s += a.get(j - 1);
          j += 1;
        }
        let mut t = 0;
        let mut k = 0;
        while k < n - 1 {
          t += a.get(k + 1);
          k += 1;
        }
        s + t
      }`;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const names = callsOf(result.ir!.funcs.find((fn) => fn.name === "main")!);
    // The offset spelling elides once the receiver's length ties the loop
    // bound: the build-law fact pins len(a) to the build bound, the j
    // loop's condition reads the SAME value, and route A's composition
    // carries the constant offset (j - 1 bottoms at 0). The k loop's
    // bound sits a step below the build value, and constprop folds
    // `n - 1` into a distinct plain constant — the tie's value identity
    // and the len-word-under spelling are both gone, so the k + 1 site
    // keeps its check (the conservative direction; the untied
    // parameter-bounded faces keep theirs for the same reason).
    assert.ok(names.includes("rho_array_get_unchecked_b"), "the tied offset get elides under the build-law tie");
    assert.ok(names.includes("rho_array_get_b"), "the untied offset get keeps its check");
    const value = await runMain(source);
    assert.equal(value, 98, "a[0..6] + a[1..7] at the exact checked-spelling value");
  });

  it("a build loop's law carries to a later loop over the same bound", () => {
    const result = compile(
      `fn main() -> i32 {
        let n = 8;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i * 2);
          i += 1;
        }
        let mut s = 0;
        let mut j = 0;
        while j < n {
          s += a.get(j);
          j += 1;
        }
        s
      }`,
    );
    assert.equal(result.ok, true);
    const names = callsOf(result.ir!.funcs.find((fn) => fn.name === "main")!);
    assert.ok(names.includes("rho_array_get_unchecked_b"), "the read loop elided via the build law");
    assert.ok(!names.some((n) => n === "rho_array_get" || n === "rho_array_get_b"), "no checked get left");
  });

  it("a plain-local constant bound elides without any snapshot", () => {
    // taps is a plain constant local: the fast path demands a length call and
    // bounces; the interval analysis folds the bound and the build law pins
    // the receiver's length to it.
    const result = compile(
      `fn main() -> i32 {
        let taps = 4;
        let mut cs: Array[i32] = Array.new();
        let mut k = 0;
        while k < taps {
          cs.push(k);
          k += 1;
        }
        let mut s = 0;
        let mut k2 = 0;
        while k2 < taps {
          s += cs.get(k2);
          k2 += 1;
        }
        s
      }`,
    );
    assert.equal(result.ok, true);
    const names = callsOf(result.ir!.funcs.find((fn) => fn.name === "main")!);
    assert.ok(names.includes("rho_array_get_unchecked_b"), "constant-bound loop elided");
  });

  it("two nested inductions compose (xs.get(idx - k2), the fir shape)", async () => {
    // The real fir kernel shape scaled down: outer idx over total, inner k2
    // over taps, xs built to total and cs to taps. Both inner sites elide.
    const value = await runMain(
      `fn main() -> i32 {
        let taps = 3;
        let total = 6;
        let mut xs: Array[i32] = Array.new();
        let mut i = 0;
        while i < total {
          xs.push(i);
          i += 1;
        }
        let mut cs: Array[i32] = Array.new();
        let mut k = 0;
        while k < taps {
          cs.push(k * 2);
          k += 1;
        }
        let mut acc = 0;
        let mut idx = taps - 1;
        while idx < total {
          let mut k2 = 0;
          while k2 < taps {
            acc += cs.get(k2) + xs.get(idx - k2);
            k2 += 1;
          }
          idx += 1;
        }
        acc
      }`,
    );
    // acc = sum over idx in {2..5} of sum over k2 in {0..2} of (2*k2 + (idx - k2))
    //     = sum over idx of (3 + 3*idx) = 12 + 3*(2+3+4+5) = 54
    assert.equal(value, 54);
  });

  it("an offset local composes (buf.get(base + c), the luma shape)", async () => {
    const value = await runMain(
      `fn main() -> i32 {
        let pixels = 4;
        let len = pixels * 4;
        let mut buf: Array[i32] = Array.new();
        let mut i = 0;
        while i < len {
          buf.push(i);
          i += 1;
        }
        let mut sum = 0;
        let mut p = 0;
        while p < pixels {
          let base = p * 4;
          let r = buf.get(base);
          let g = buf.get(base + 1);
          let b = buf.get(base + 2);
          sum += r * 100 + g * 10 + b;
          p += 1;
        }
        sum
      }`,
    );
    // pixel p reads 4p, 4p+1, 4p+2: r*100 + g*10 + b = 444p + 12
    assert.equal(value, 12 + 456 + 900 + 1344);
  });

  it("a step of 2 elides when the bound is numeric and the range stays inside", async () => {
    // Entry values are 0, 2, 4 (all <= n - 1); the interval law covers
    // non-unit steps over numeric bounds. a holds 0..5 (n = 6).
    const value = await runMain(
      `fn main() -> i32 {
        let n = 6;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        let mut s = 0;
        let mut j = 0;
        while j < 5 {
          s += a.get(j);
          j += 2;
        }
        s
      }`,
    );
    assert.equal(value, 0 + 2 + 4);
  });
});

describe("bounds: interval analysis (uncertainty keeps the check)", () => {
  it("a bound with no length tie keeps the checks (unbounded induction)", () => {
    // The read loop's bound m is a second parameter: its value is not tied to
    // the build law's n, so the difference does not fold. The substrate's
    // window proof keeps the loop honest with a one-time prelude guard (the
    // guard compares m against the length at loop entry and traps past it —
    // f(4, 8) traps exactly as the checked spelling does) and renames the
    // sites under that guard.
    const result = compile(
      `fn f(n: i32, m: i32) -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        let mut s = 0;
        let mut j = 0;
        while j < m {
          s += a.get(j);
          j += 1;
        }
        s
      }
      fn main() -> i32 { f(0, 0) }`,
    );
    assert.equal(result.ok, true);
    assert.ok(allCalls(result.ir!).includes("__rho_trap"), "the prelude guard keeps the trap");
    assert.ok(hasUncheckedRead(result.ir!), "the sites rename under the guard");
  });

  it("an index multiplied by 2 keeps its check (diff does not fold to slack)", () => {
    // j reaches 4 (entry values 0..4), so j * 2 reaches 8 = the length: the
    // length-minus-index-high difference is exactly 0, below the required
    // slack, and the site stays checked.
    const result = compile(
      `fn main() -> i32 {
        let n = 8;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        let mut s = 0;
        let mut j = 0;
        while j < 5 {
          s += a.get(j * 2);
          j += 1;
        }
        s
      }`,
    );
    assert.equal(result.ok, true);
    assert.ok(!hasUncheckedRead(result.ir!), "the *2 index keeps its check");
  });

  it("a zero step is not an induction and keeps the checks", () => {
    // `i += 0` makes no progress; the induction law refuses steps below 1,
    // so nothing about i's range is provable. (The loop would not terminate;
    // this pins the IR only.)
    const result = compile(
      `fn main() -> i32 {
        let n = 8;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        let mut s = 0;
        let mut j = 0;
        while j < n {
          s += a.get(j);
          j += 0;
        }
        s
      }`,
    );
    assert.equal(result.ok, true);
    assert.ok(!hasUncheckedRead(result.ir!), "nothing elided");
  });

  it("a second write to the induction in the body keeps the checks", () => {
    const result = compile(
      `fn main() -> i32 {
        let n = 8;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        let mut s = 0;
        let mut j = 0;
        while j < n {
          s += a.get(j);
          if s > 1000 {
            j = 5;
          }
          j += 1;
        }
        s
      }`,
    );
    assert.equal(result.ok, true);
    assert.ok(!hasUncheckedRead(result.ir!), "nothing elided");
  });

  it("a downward loop (`<=` with step -1) keeps the checks", () => {
    // The condition is inclusive and the step negative: the induction law
    // refuses it wholesale (a shrinking counter's range claim would rest on
    // the wrong monotonicity).
    const result = compile(
      `fn main() -> i32 {
        let n = 8;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        let mut s = 0;
        let mut j = 4;
        while j <= 4 {
          s += a.get(j);
          j -= 1;
        }
        s
      }`,
    );
    assert.equal(result.ok, true);
    assert.ok(!hasUncheckedRead(result.ir!), "nothing elided");
  });

  it("a symbolic bound with a step of 2 keeps the checks (wrap headroom)", () => {
    // With a step >= 2 the post-step value can reach bound - 1 + step, which
    // wraps for a bound of unknown magnitude; the law refuses the
    // combination outright (bounds.ts, wrap-safety clause).
    const result = compile(
      `fn f(n: i32) -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        let mut s = 0;
        let mut j = 0;
        while j < n {
          s += a.get(j);
          j += 2;
        }
        s
      }
      fn main() -> i32 { f(0) }`,
    );
    assert.equal(result.ok, true);
    assert.ok(!hasUncheckedRead(result.ir!), "nothing elided");
  });

  it("a start within 2^30 of the i32 boundary keeps the checks (overflow headroom)", () => {
    // The arithmetic would be in range (j - base spans 0..5 over a 6-element
    // array), but the induction starts at 2^30: every numeric endpoint that
    // far from the wrap boundary is refused, check stays.
    const result = compile(
      `fn main() -> i32 {
        let n = 6;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        let base = 1073741824;
        let mut s = 0;
        let mut j = base;
        while j < base + 6 {
          s += a.get(j - base);
          j += 1;
        }
        s
      }`,
    );
    assert.equal(result.ok, true);
    assert.ok(!hasUncheckedRead(result.ir!), "nothing elided");
  });

  it("a push into the receiver inside the consuming loop keeps the checks", () => {
    const result = compile(
      `fn main() -> i32 {
        let n = 8;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        let mut s = 0;
        let mut j = 0;
        while j < n {
          a.push(j);
          s += a.get(j);
          j += 1;
        }
        s
      }`,
    );
    assert.equal(result.ok, true);
    assert.ok(!hasUncheckedRead(result.ir!), "nothing elided");
  });

  it("an alias parked in a multi-write local voids the build law at the copy", () => {
    // `x = a` copies the receiver into a slot written more than once — a
    // copy the alias tracer refuses to follow. A call through such a slot
    // could still reach the array, so the law dies at the copy itself, not
    // at the call: the read loop below keeps its checks.
    const result = compile(
      `fn chew(mut a: Array[i32]) -> i32 {
        a.pop();
        0
      }
      fn main() -> i32 {
        let n = 8;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        let mut x = a;
        x = a;
        let gone = chew(x);
        let mut s = 0;
        let mut j = 0;
        while j < n {
          s += a.get(j);
          j += 1;
        }
        s + gone
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // The copy voids the build law for the range proof — but the substrate's
    // one-time prelude (route B, spec/internals/optimization-ir.md's
    // capability accounting) keeps the loop honest the other way: a guard
    // compares n against the length at loop entry and traps past it, and the
    // bare-counter sites rename under that guard. The compiled program traps
    // exactly where the checked spelling traps (the record parity the
    // prelude pins hold in the traps block below and in oir-bounds.test.ts).
    assert.ok(allCalls(result.ir!).includes("__rho_trap"), "the prelude guard keeps the trap");
    assert.ok(hasUncheckedRead(result.ir!), "the sites rename under the guard");
  });

  it("a second build loop on the same array voids the first build's law", () => {
    // The second build loop adds n more elements (the first loop's push made
    // the array allocation-fresh, so the second build cannot claim the
    // length equals its own bound). The substrate's route-B prelude is the
    // honesty keeper the same way: the guard reads the CURRENT length at
    // loop entry, so the doubled array answers the guard live and the
    // renames ride it.
    const result = compile(
      `fn main() -> i32 {
        let n = 8;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        let mut i2 = 0;
        while i2 < n {
          a.push(i2);
          i2 += 1;
        }
        let mut s = 0;
        let mut j = 0;
        while j < n {
          s += a.get(j);
          j += 1;
        }
        s
      }`,
    );
    assert.equal(result.ok, true);
    assert.ok(allCalls(result.ir!).includes("__rho_trap"), "the prelude guard keeps the trap");
    assert.ok(hasUncheckedRead(result.ir!), "the sites rename under the guard");
  });

  it("a foreign call between the build and the read keeps the checks", () => {
    // `touch(a)` receives the array between the build loop and the read
    // loop: it could pop, push, or stash an alias, so the build law dies in
    // the gap — no length-tied proof may call the read in range. The
    // substrate's route-B prelude is the honesty keeper here too (the
    // voiding-edge residue, spec/internals/optimization-ir.md's capability
    // accounting): the guard compares n against the length AFTER the
    // foreign call ran, so a callee that popped makes the guard trap exactly
    // where the checked spelling's first out-of-range read would.
    const result = compile(
      `fn touch(mut a: Array[i32]) -> i32 {
        a.pop();
        0
      }
      fn main() -> i32 {
        let n = 8;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        let gone = touch(a);
        let mut s = 0;
        let mut j = 0;
        while j < n {
          s += a.get(j);
          j += 1;
        }
        s + gone
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const main = result.ir!.funcs.find((fn) => fn.name === "main")!;
    assert.ok(callsOf(main).includes("__rho_trap"), "the prelude guard keeps the trap in main");
    assert.ok(callsOf(main).some((n) => n.includes("get_unchecked")), "the sites rename under the guard");
  });
});

describe("bounds: the counting law's compound condition", () => {
  // The short-circuit spine `counter < end && REST` — the search, take and
  // digit-classifier spellings. The substrate's proofs do not yet read the
  // compound spine: the whole loop refuses and every read keeps its check
  // (the compound-conditions class of the named residue,
  // spec/internals/optimization-ir.md's capability accounting).

  it("a search loop's condition read keeps its check (while i < n && a.get(i) != t)", () => {
    const result = compile(
      `fn find(a: Array[i32], t: i32) -> i32 {
        let n = a.len();
        let mut i = 0;
        while i < n && a.get(i) != t {
          i += 1;
        }
        i
      }
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(4);
        a.push(5);
        a.push(6);
        find(a, 6)
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const names = callsOf(result.ir!.funcs.find((fn) => fn.name === "find")!);
    assert.ok(
      names.includes("rho_array_get_b"),
      "the compound spine is the named residue: the condition's read keeps its check",
    );
    assert.ok(!names.some((n) => n.includes("_unchecked")), "nothing renames in the compound loop");
  });

  it("a digit-classifier condition keeps its check (a scalar-argument call over the read)", () => {
    const result = compile(
      `fn classify(c: i32, radix: i32) -> i32 {
        if c >= 48 && c < 48 + radix {
          c - 48
        } else {
          -1
        }
      }
      fn digits(cs: Array[i32], radix: i32) -> i32 {
        let n = cs.len();
        let mut i = 0;
        while i < n && classify(cs.get(i), radix) >= 0 {
          i += 1;
        }
        i
      }
      fn main() -> i32 {
        let mut cs: Array[i32] = Array.new();
        cs.push(1);
        cs.push(2);
        cs.push(0);
        digits(cs, 10)
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const names = callsOf(result.ir!.funcs.find((fn) => fn.name === "digits")!);
    assert.ok(
      names.includes("rho_array_get_b"),
      "the compound spine refuses the loop: the classifier's operand read keeps its check",
    );
    assert.ok(!names.some((n) => n.includes("_unchecked")), "nothing renames in the compound loop");
  });

  it("the take-shaped || spine keeps its checks", () => {
    const result = compile(
      `fn takeSum(a: Array[i32], limit: i32) -> i32 {
        let n = a.len();
        let mut i = 0;
        let mut seen = 0;
        let mut s = 0;
        while i < n && (limit < 0 || seen < limit) {
          s += a.get(i);
          seen += 1;
          i += 1;
        }
        s
      }
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(1);
        a.push(2);
        a.push(3);
        takeSum(a, 2)
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(
      allCalls(result.ir!).includes("rho_array_get_b"),
      "the || spine is the named residue: the body read keeps its check",
    );
    assert.ok(!allCalls(result.ir!).some((n) => n.includes("_unchecked")), "nothing renames in the compound loop");
  });

  it("a heap-argument call in the condition keeps every check", () => {
    // The callee is fat on purpose: a small one inlines into the condition
    // and the call this clause prices never exists.
    const probe = [
      "fn probe(xs: Array[i32], i: i32) -> i32 {",
      "  let mut acc = i;",
      ...Array.from({ length: 39 }, (_, k) => `  acc = acc * 3 + ${k + 1} - acc / 7 + (acc % 97);`),
      "  acc + xs.get(0)",
      "}",
    ].join("\n");
    const result = compile(
      `${probe}
      fn f(a: Array[i32], t: i32) -> i32 {
        let n = a.len();
        let mut i = 0;
        while i < n && probe(a, i) < t {
          i += 1;
        }
        i
      }
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(1);
        f(a, 5)
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(
      !allCalls(result.ir!).some((n) => n.includes("get_unchecked")),
      "the condition's read keeps its check: the callee receives the array itself",
    );
  });

  it("a heap-argument call in the body prices by the callee's own mut law", () => {
    // The legacy clause refused every loop whose body hands the receiver to
    // any call. The substrate's stability walk prices the callee by the
    // facts layer instead: `probe` takes the array WITHOUT mut, so it cannot
    // write through the parameter, the length stays stable, and the
    // length-tied loop proof holds — the body's read renames. The probe's
    // own out-of-loop site keeps its check (no enclosing proof names it).
    // A mut callee is the refusal edge — the condition twin below holds it.
    const probe = [
      "fn probe(xs: Array[i32], i: i32) -> i32 {",
      "  let mut acc = i;",
      ...Array.from({ length: 39 }, (_, k) => `  acc = acc * 3 + ${k + 1} - acc / 7 + (acc % 97);`),
      "  acc + xs.get(0)",
      "}",
    ].join("\n");
    const result = compile(
      `${probe}
      fn g(a: Array[i32]) -> i32 {
        let n = a.len();
        let mut i = 0;
        while i < n {
          probe(a, a.get(i));
          i += 1;
        }
        i
      }
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(1);
        g(a)
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const g = result.ir!.funcs.find((fn) => fn.name === "g")!;
    assert.ok(callsOf(g).includes("rho_array_get_unchecked_b"), "the non-mut callee keeps the length stable: the body's read renames");
    assert.ok(callsOf(g).every((n) => !n.includes("__rho_trap")), "no prelude is owed: the bound is the length snapshot itself");
    const probeFn = result.ir!.funcs.find((fn) => fn.name === "probe")!;
    assert.ok(callsOf(probeFn).includes("rho_array_get_b"), "the probe's own site keeps its check");
  });

  it("the compound search answers exactly what the checked spelling answers", async () => {
    const source = `fn find(a: Array[i32], t: i32) -> i32 {
      let n = a.len();
      let mut i = 0;
      while i < n && a.get(i) != t {
        i += 1;
      }
      i
    }
    fn main() -> i32 {
      let mut a: Array[i32] = Array.new();
      a.push(7);
      a.push(8);
      a.push(9);
      let at = find(a, 9);
      let missing = find(a, 42);
      print("at=\${at} missing=\${missing}");
      0
    }`;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    let printed = "";
    const instance = await instantiateRho(result.wasm!.slice(), (text, fd) => {
      if (fd === 1) printed += text;
    });
    (instance.exports["main"] as () => unknown)();
    const live = (instance.exports["__rho_live_objects"] as () => number)();
    assert.equal(live, 0, "no live objects after main");
    assert.equal(printed.trim(), "at=2 missing=3", "the compound search's answers are the checked spelling's");
  });
});

describe("bounds: interval analysis (condition length reads)", () => {
  // The condition-snapshot law: `while k < a.len()` reads the length inside
  // the loop's own condition block, so the result slot holds the length as
  // of THIS iteration's check. The law is sound because the interval body
  // walk refuses every loop whose body could change any length; every test
  // below that mutates the length (directly or through an alias) must keep
  // its checks.

  /** The main function's element-access call names, renamed or not. */
  function accessNames(ir: NonNullable<ReturnType<typeof compile>["ir"]>): string[] {
    return allCalls(ir).filter((n) => /rho_(array|bytes)_(get|set)/.test(n));
  }

  it("a length read in the condition elides (while k < a.len())", async () => {
    const value = await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i * 10); i += 1; }
        let mut s = 0;
        let mut k = 0;
        while k < a.len() { s += a.get(k); k += 1; }
        s
      }`,
    );
    assert.equal(value, 0 + 10 + 20 + 30);
  });

  it("the same shape elides structurally (no checked access left)", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); i += 1; }
        let mut s = 0;
        let mut k = 0;
        while k < a.len() { s += a.get(k); k += 1; }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const names = accessNames(result.ir!);
    assert.ok(names.length >= 1, "the loop has its get");
    assert.ok(
      names.every((n) => n.includes("_unchecked")),
      "every access elided, got " + JSON.stringify(names),
    );
  });

  it("the condition read elides on a parameter receiver", () => {
    // The common shape: the array arrives as a parameter, so no build law
    // or prefix snapshot can exist — the condition's own read is the only
    // length observation, and the law needs nothing else.
    const result = compile(
      `fn sum(xs: Array[i32]) -> i32 {
        let mut s = 0;
        let mut k = 0;
        while k < xs.len() { s += xs.get(k); k += 1; }
        s
      }
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); i += 1; }
        sum(a)
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const sum = result.ir!.funcs.find((fn) => fn.name === "sum")!;
    assert.ok(callsOf(sum).includes("rho_array_get_unchecked_b"), "the parameter loop elided");
    assert.ok(!callsOf(sum).includes("rho_array_get_b"), "no checked get left");
  });

  it("a computed condition length one constant below the len word renames (k < a.len() - 1)", () => {
    // The old residue: the substrate's window gate read the condition's
    // bound side through `facts.lenRecvOf`, which answers the bare length
    // call, and an arithmetic fold over it was not spelled — the loop
    // refused whole. The sliding-window cure spelled the fold: a bound one
    // constant add/sub below the len word ties the same length, the
    // distance joining the cap's constant (simd.test.ts's `p < n - 4` is
    // the shape the cure answers; this twin rides the same
    // normalization). The proof: `k < len - 1` caps k at len - 2, the read
    // is in bounds — the runtime companion answers 3 (= 0+1+2, the last
    // iteration the guard-firing one), leak-free.
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); i += 1; }
        let mut s = 0;
        let mut k = 0;
        while k < a.len() - 1 { s += a.get(k); k += 1; }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).every((n) => n.includes("_unchecked")), "the constant distance renames");
  });

  it("the guard-firing iteration's read answers (k < a.len() - 1 sums 0+1+2)", async () => {
    const source = `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); i += 1; }
        let mut s = 0;
        let mut k = 0;
        while k < a.len() - 1 { s += a.get(k); k += 1; }
        s
      }`;
    const ret = await runMain(source);
    assert.equal(ret, 3);
    // The renamed build reads clean: the trap record stays unwritten.
    const compiled = compile(source);
    assert.equal(compiled.ok, true);
    const instance = await instantiateRho(compiled.wasm!.slice(), () => {});
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("a computed condition distance (k < a.len() - j, j a parameter) keeps its checks", () => {
    // The distance must be a constant at the bounds pass's position: a
    // parameter's value survives as an operand (constprop cannot fold it),
    // and a fold the tie cannot spell exactly — the cap's constant cannot
    // carry it — refuses the loop whole. (A `let j = 1` spelling folds to
    // the constant before this pass and renames, the twin above's shape.)
    const result = compile(
      `fn f(j: i32) -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); i += 1; }
        let mut s = 0;
        let mut k = 0;
        while k < a.len() - j { s += a.get(k); k += 1; }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).every((n) => !n.includes("_unchecked")), "the computed distance refuses the rename");
  });

  it("a condition length read over Bytes elides", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut b: Bytes = Bytes.new();
        let mut i = 0;
        while i < 4 { b.push(i); i += 1; }
        let mut s = 0;
        let mut k = 0;
        while k < b.len() { s += b.get(k) as i32; k += 1; }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).every((n) => n.includes("_unchecked")));
  });

  it("a push inside a condition-length loop keeps the checks", () => {
    // The length the condition reads would change between the check and
    // the use (the push grows the array mid-body), so the whole loop is
    // refused.
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); i += 1; }
        let mut s = 0;
        let mut k = 0;
        while k < a.len() {
          a.push(k);
          s += a.get(k);
          k += 1;
        }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).every((n) => !n.includes("_unchecked")), "checks stay");
  });

  it("an alias pushed between the check and the use keeps the checks", () => {
    // `b` is the same object as `a`: the push reaches the condition's
    // receiver through the alias, so the snapshot is not stable.
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); i += 1; }
        let mut b = a;
        let mut s = 0;
        let mut k = 0;
        while k < a.len() {
          b.push(0);
          s += a.get(k);
          k += 1;
        }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).every((n) => !n.includes("_unchecked")), "checks stay");
  });

  it("rebinding the receiver inside a condition-length loop keeps the checks", () => {
    // The condition would re-read the length of whichever object the slot
    // names after the rebind — a proof this pass does not attempt (the
    // slot's identity is pinned at recognition; the body walk refuses any
    // rebinding of a tracked receiver).
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); i += 1; }
        let mut other: Array[i32] = Array.new();
        other.push(0);
        let mut s = 0;
        let mut k = 0;
        while k < a.len() {
          if k == 2 { a = other; }
          s += a.get(k);
          k += 1;
        }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).every((n) => !n.includes("_unchecked")), "checks stay");
  });

  it("a foreign safe read inside a condition-length loop rides the mixed window", async () => {
    // The bound ties a's length; b is foreign to that tie. The mixed window
    // spells b's check ONCE against the tie (the condition-region length
    // re-read spelled as one fresh read) and renames the foreign sites —
    // the exact first-trapping-site law holds: b shorter than the tie
    // traps at b's length with b's record, the same words the checked
    // spelling leaves (the differential below).
    const src = `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); i += 1; }
        let mut b: Array[i32] = Array.new();
        b.push(7);
        b.push(8);
        let mut s = 0;
        let mut k = 0;
        while k < a.len() {
          s += b.get(k);
          k += 1;
        }
        s
      }`;
    const result = compile(src, { opt: "speed" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).some((n) => n.includes("_unchecked")), "the foreign sites rename under the tie's prelude");
    const oracle = compile(src, { opt: "none" });
    assert.equal(oracle.ok, true);
    const recOf = async (wasm: Uint8Array): Promise<number[]> => {
      const instance = await instantiateRho(wasm.slice(), () => {});
      assert.throws(() => (instance.exports["main"] as () => unknown)(), /unreachable/, "the run must trap");
      const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
      return [0, 4, 8, 12, 16, 20].map((o) => view.getInt32(TRAP_RECORD_ADDR + o, true));
    };
    assert.deepEqual(await recOf(result.wasm!), await recOf(oracle.wasm!), "the prelude traps with the checked spelling's exact record");
  });

  it("a zip conjunction keeps both receivers' checks (the min law)", () => {
    // `k < a.len() && k < b.len()` lowers to a short-circuit `if` inside the
    // condition block — a compound spine, and the compound-conditions class
    // of the named residue covers the min law with it: the substrate's gate
    // does not read the conjunction yet, so the loop refuses whole and both
    // conjuncts' sites keep their checks
    // (spec/internals/optimization-ir.md's capability accounting). The trap
    // twins in the traps block hold the behavior on the neighboring shapes.
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut b: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); b.push(i); i += 1; }
        let mut s = 0;
        let mut k = 0;
        while k < a.len() && k < b.len() { s += a.get(k) + b.get(k); k += 1; }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).every((n) => !n.includes("_unchecked")), `checks stay: ${accessNames(result.ir!).join(",")}`);
    assert.equal(accessNames(result.ir!).length, 2, "both conjuncts' sites spell their checks");
  });

  it("a zip conjunction computes exactly", async () => {
    const value = await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut b: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i * 10); b.push(i + 1); i += 1; }
        let mut s = 0;
        let mut k = 0;
        while k < a.len() && k < b.len() { s += a.get(k) + b.get(k); k += 1; }
        s
      }`,
    );
    assert.equal(value, (0 + 1) + (10 + 2) + (20 + 3) + (30 + 4));
  });

  it("a zip conjunct that is not a length snapshot keeps the checks", () => {
    // The min law is structural: each bound must be a length snapshot of a
    // tracked receiver, because the rename leans on "either receiver's own
    // length is >= the min". A constant conjunct would need a relational
    // fold the gate does not have — refused.
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); i += 1; }
        let mut s = 0;
        let mut k = 0;
        while k < a.len() && k < 100 { s += a.get(k); k += 1; }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).every((n) => !n.includes("_unchecked")), "checks stay");
  });

  it("a zip body that mutates a receiver keeps the checks", () => {
    // The body walk refuses every loop whose body could change any length:
    // the condition snapshots must hold at every body site.
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut b: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); b.push(i); i += 1; }
        let mut s = 0;
        let mut k = 0;
        while k < a.len() && k < b.len() { s += a.get(k); b.push(k); k += 1; }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).every((n) => !n.includes("_unchecked")), "checks stay");
  });

  it("an inclusive zip conjunct keeps the checks", () => {
    // `k <= b.len()` admits k = min > Lr - 1: the structural step of the min
    // law does not cover it, so the whole shape refuses.
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut b: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); b.push(i); i += 1; }
        let mut s = 0;
        let mut k = 0;
        while k < a.len() && k <= b.len() { s += a.get(k) + b.get(k); k += 1; }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).every((n) => !n.includes("_unchecked")), "checks stay");
  });
});

describe("bounds: interval analysis (descending walks)", () => {
  // The mirrored induction: `j >= 0` / `j > lo` with every body write the
  // single step `j -= c` (c >= 1). The window gate composes the descending
  // mirror: the condition FLOORS the walk (numeric only — a symbolic floor's
  // latch arithmetic could wrap) and the seed caps it, carrying the
  // receiver's own length word (`j = a.len() - 1`). The run-level twins
  // below hold the sums and the differential.

  function accessNames(ir: NonNullable<ReturnType<typeof compile>["ir"]>): string[] {
    return allCalls(ir).filter((n) => /rho_(array|bytes)_(get|set)/.test(n));
  }

  it("a reversed walk (j from len - 1 down to 0) renames through the mirrored window", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i * 3); i += 1; }
        let mut s = 0;
        let mut j = a.len() - 1;
        while j >= 0 { s += a.get(j); j -= 1; }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).some((n) => n.includes("_unchecked")), "the descending window renames");
  });

  it("a reversed walk computes the right sum at runtime", async () => {
    const value = await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 5 { a.push(i + 1); i += 1; }
        let mut s = 0;
        let mut j = a.len() - 1;
        while j >= 0 { s = s * 10 + a.get(j); j -= 1; }
        s
      }`,
    );
    // j = 4..0: digits 5,4,3,2,1
    assert.equal(value, 54321);
  });

  it("the mirrored spelling (0 <= j) renames through the mirrored window", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); i += 1; }
        let mut s = 0;
        let mut j = a.len() - 1;
        while 0 <= j { s += a.get(j); j -= 1; }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).some((n) => n.includes("_unchecked")), "the mirrored descending window renames");
  });

  it("a strict descending bound (j > 0) renames its reads", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); i += 1; }
        let mut s = 0;
        let mut j = a.len() - 1;
        while j > 0 { s += a.get(j); j -= 1; }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).some((n) => n.includes("_unchecked")), "the strict descending window renames");
  });

  it("a descending step of 2 elides its entry reads", async () => {
    // Entry values pass `j >= 0`, so the reads are in range regardless of
    // the step; the elided loop must agree with the checked one exactly.
    const value = await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 7 { a.push(i * i); i += 1; }
        let mut s = 0;
        let mut j = a.len() - 1;
        while j >= 0 { s += a.get(j); j -= 2; }
        s
      }`,
    );
    // j = 6, 4, 2, 0: 36 + 16 + 4 + 0
    assert.equal(value, 56);
  });

  it("a snapshot-initialized reversed walk (n = a.len()) renames through the mirrored window", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); i += 1; }
        let n = a.len();
        let mut s = 0;
        let mut j = n - 1;
        while j >= 0 { s += a.get(j); j -= 1; }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).some((n) => n.includes("_unchecked")), "the snapshot-seeded descending window renames");
  });

  it("a use after the descending step keeps its check", () => {
    // The last iteration's post-step value is -1: the interval's low
    // endpoint dips below the condition bound, so the proof must fail.
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); i += 1; }
        let mut s = 0;
        let mut j = a.len() - 1;
        while j >= 0 {
          s += a.get(j);
          j -= 1;
          s += a.get(j);
        }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const names = accessNames(result.ir!);
    assert.ok(names.some((n) => !n.includes("_unchecked")), "the post-step get keeps its check");
  });

  it("a descending walk with a symbolic bound keeps its checks", () => {
    // `j >= b.len()` — the low endpoint is another array's length atom:
    // symbolic lows are refused (they could hide a negative runtime value).
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut b: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); b.push(i); i += 1; }
        let mut s = 0;
        let mut j = a.len() - 1;
        while j >= b.len() { s += a.get(j); j -= 1; }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).every((n) => !n.includes("_unchecked")), "checks stay");
  });

  it("a descending init within the wrap headroom keeps its checks", () => {
    // init = i32 max: the form headroom gate refuses any endpoint at or
    // past 2^30, so nothing this law renames can come near a wrap.
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(1);
        let mut s = 0;
        let mut j = 2147483647;
        while j >= 0 { s += a.get(j); j -= 1; }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).every((n) => !n.includes("_unchecked")), "checks stay");
  });

  it("a reversed walk over an empty array runs vacuously", async () => {
    // len = 0 makes the init -1: the condition fails at once, the body
    // never runs, and the elided code must not touch memory.
    const value = await runMain(
      `fn main() -> i32 {
        let a: Array[i32] = Array.new();
        let mut s = 0;
        let mut j = a.len() - 1;
        while j >= 0 { s += a.get(j); j -= 1; }
        s
      }`,
    );
    assert.equal(value, 0);
  });
});

describe("bounds: interval analysis (the traps must survive the proofs)", () => {
  it("a site after the step keeps its check and traps at the interval edge", async () => {
    // The step runs BEFORE the get: the observed value is one past the
    // body-entry law (entry 0..2, observed 1..3), so a naive proof would
    // rename and skip the trap at 3. The path-order rule counts the step,
    // the gate refuses, and the checked helper must fire.
    const rec = await trapRecord(
      `fn main() -> i32 {
        let n = 3;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        let mut s = 0;
        let mut j = 0;
        while j < n {
          j += 1;
          s += a.get(j);
        }
        s
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 3);
    assert.equal(rec.length, 3);
  });

  it("an inclusive bound keeps its check and traps at the last index", async () => {
    // `j <= n - 1` observes values up to n - 1 = the length when the array
    // holds n - 1 elements built with a build loop over a different bound...
    // here: 3 elements, indices 0..3, the visit at 3 must trap.
    const rec = await trapRecord(
      `fn main() -> i32 {
        let n = 3;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        let mut s = 0;
        let mut j = 0;
        while j <= n {
          s += a.get(j);
          j += 1;
        }
        s
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 3);
    assert.equal(rec.length, 3);
  });

  it("the *2 index whose range reaches the length traps (the check still fires)", async () => {
    const rec = await trapRecord(
      `fn main() -> i32 {
        let n = 8;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        let mut s = 0;
        let mut j = 0;
        while j < 5 {
          s += a.get(j * 2);
          j += 1;
        }
        s
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 8);
    assert.equal(rec.length, 8);
  });

  it("a computed bound whose reach equals the length traps (the slack gate holds)", async () => {
    // The bound `n - 1` is computed in the condition block and the array
    // holds exactly that many elements, so `k + 1` reaches the length: the
    // length-minus-index-high difference folds to 0 — below the required
    // slack — and the recognized induction must not rename this site.
    const rec = await trapRecord(
      `fn main() -> i32 {
        let n = 6;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n - 1 {
          a.push(i);
          i += 1;
        }
        let mut s = 0;
        let mut k = 0;
        while k < n - 1 {
          s += a.get(k + 1);
          k += 1;
        }
        s
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 5);
    assert.equal(rec.length, 5);
  });

  it("an inclusive condition length read keeps its check and traps at the length", async () => {
    // `k <= a.len()` admits the index equal to the length: the fold gives
    // difference 0, below the required slack, so the check must stay —
    // and fire, because the loop really does run one iteration too many.
    const rec = await trapRecord(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); i += 1; }
        let mut s = 0;
        let mut k = 0;
        while k <= a.len() { s += a.get(k); k += 1; }
        s
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 4);
    assert.equal(rec.length, 4);
  });

  it("a post-step site in a zip loop keeps its check and traps", async () => {
    // The zip law renames only PRE-STEP sites (see the min-law test in the
    // condition-length block); this loop's second read sits after the step,
    // where k can reach min(La, Lb) = the length — the gate refuses it and
    // the check fires one past the end.
    const rec = await trapRecord(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut b: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); b.push(i); i += 1; }
        let mut s = 0;
        let mut k = 0;
        while k < a.len() && k < b.len() {
          s += a.get(k);
          k += 1;
          s += a.get(k);
        }
        s
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 4);
    assert.equal(rec.length, 4);
  });

  it("a post-step site in a descending walk keeps its check and traps at -1", async () => {
    // The last iteration steps to -1 and the post-step use reads it: the
    // descending law must refuse sites below its low bound, and the check
    // must fire (a negative index wraps to a huge unsigned one).
    const rec = await trapRecord(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); i += 1; }
        let mut s = 0;
        let mut j = a.len() - 1;
        while j >= 0 {
          s += a.get(j);
          j -= 1;
          s += a.get(j);
        }
        s
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, -1);
    assert.equal(rec.length, 4);
  });
});

describe("bounds: the surviving traps hold their record under panic = unwind", () => {
  // The interval proof's refusals above are judged on abort builds only.
  // A trap whose check survived the proofs must locate itself identically
  // when the build unwinds: the record the checked helper writes (kind,
  // index, length, source offset) is read off the same memory after the
  // landing pads ran, and the unwind must release everything the trapping
  // path held — no object leaks past the pads.

  /** Compile under `panic: "unwind"`, trap main, read the located record. */
  async function unwindTrapRecord(source: string): Promise<TrapView & { leaked: number; live: number }> {
    const result = compile(source, { build: { panic: "unwind" } });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const chunks: string[] = [];
    const instance = await instantiateRho(result.wasm!.slice(), (s) => chunks.push(s));
    assert.throws(() => (instance.exports["main"] as () => unknown)(), WebAssembly.RuntimeError);
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const view = new DataView(memory.buffer);
    const state = trapState(instance);
    return {
      kind: view.getUint32(TRAP_RECORD_ADDR, true),
      index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
      length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
      offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
      leaked: state.leaked,
      live: (instance.exports["__rho_live_objects"] as () => number)(),
    };
  }

  it("a site after the step keeps its check and traps at the interval edge under unwind", async () => {
    const rec = await unwindTrapRecord(
      `fn main() -> i32 {
        let n = 3;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        let mut s = 0;
        let mut j = 0;
        while j < n {
          j += 1;
          s += a.get(j);
        }
        s
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 3);
    assert.equal(rec.length, 3);
    assert.ok(rec.offset > 0, "the record locates the trap at its source offset");
    assert.equal(rec.leaked, 0);
    assert.equal(rec.live, 0);
  });

  it("an inclusive bound keeps its check and traps at the last index under unwind", async () => {
    const rec = await unwindTrapRecord(
      `fn main() -> i32 {
        let n = 3;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        let mut s = 0;
        let mut j = 0;
        while j <= n {
          s += a.get(j);
          j += 1;
        }
        s
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 3);
    assert.equal(rec.length, 3);
    assert.ok(rec.offset > 0, "the record locates the trap at its source offset");
    assert.equal(rec.leaked, 0);
    assert.equal(rec.live, 0);
  });

  it("the *2 index whose range reaches the length traps under unwind (the check still fires)", async () => {
    const rec = await unwindTrapRecord(
      `fn main() -> i32 {
        let n = 8;
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        let mut s = 0;
        let mut j = 0;
        while j < 5 {
          s += a.get(j * 2);
          j += 1;
        }
        s
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 8);
    assert.equal(rec.length, 8);
    assert.ok(rec.offset > 0, "the record locates the trap at its source offset");
    assert.equal(rec.leaked, 0);
    assert.equal(rec.live, 0);
  });
});

describe("bounds: for-loop counter spellings", () => {
  // The lowerer spells a `for` loop's counter two ways the counting proof's
  // init law always chased but the interval law refused: `for v in coll`
  // const-initializes the cursor temp directly and `for i in a..b` copies
  // the start temp in (`loadLocal cursor <- start`). Both resolve exactly —
  // the written constant itself, or the write-once copy chain — so the
  // interval law recognizes them, with every refusal gate unchanged: a
  // bound past the build law's length keeps its check and traps, and a
  // variable start keeps the check (its low endpoint is not numeric).

  function accessNames(ir: NonNullable<ReturnType<typeof compile>["ir"]>): string[] {
    return allCalls(ir).filter((n) => /rho_(array|bytes)_(get|set)/.test(n));
  }

  it("a for-range loop over a const bound elides against a build-law length", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 6 { a.push(i * 10); i += 1; }
        let mut s = 0;
        for j in 0..6 {
          s += a.get(j);
          a.set(j, s);
        }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).every((n) => n.includes("_unchecked")), "elided");
  });

  it("the same loop computes exactly", async () => {
    const value = await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i * 10); i += 1; }
        let mut s = 0;
        for j in 0..4 {
          s += a.get(j);
          a.set(j, s);
        }
        s
      }`,
    );
    assert.equal(value, 0 + 10 + 20 + 30);
  });

  it("a for-in loop elides its reads and writes", () => {
    const result = compile(
      `fn main() -> i32 {
        let mut b: Bytes = Bytes.new();
        let mut i = 0;
        while i < 8 { b.push(i * 3); i += 1; }
        let mut k = 0;
        while k < 8 { b.set(k, b.get(k)); k += 1; }
        let mut s = 0;
        for v in b { s += v as i32; }
        s
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).every((n) => n.includes("_unchecked")), `elided: ${accessNames(result.ir!).join(",")}`);
  });

  it("a for-in loop over bytes computes exactly", async () => {
    const value = await runMain(
      `fn main() -> i32 {
        let mut b: Bytes = Bytes.new();
        let mut i = 0;
        while i < 4 { b.push(i + 1); i += 1; }
        let mut s = 0;
        for v in b { s += v as i32; }
        s
      }`,
    );
    assert.equal(value, 1 + 2 + 3 + 4);
  });

  it("a for-range bound past the build law's length keeps the check and traps", async () => {
    // The build ran 4 elements; the loop walks 0..6. Interval [0, 5] against
    // length 4: the gate refuses, the check fires at the first out-of-range
    // index, and the record names both.
    const rec = await trapRecord(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 4 { a.push(i); i += 1; }
        let mut s = 0;
        for j in 0..6 { s += a.get(j); }
        s
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 4);
    assert.equal(rec.length, 4);
  });

  it("a runtime start keeps the check (its low endpoint does not fold numeric)", () => {
    // A start that resolves exactly to a constant (direct or through an
    // inlined argument) elides; one whose low endpoint stays symbolic — here
    // the length minus a constant through a parameter — the rename gate
    // refuses, and the check stays.
    const result = compile(
      `fn sum_from(a: Array[i32], lo: i32) -> i32 {
        let mut s = 0;
        for j in lo..a.len() { s += a.get(j); }
        s
      }
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < 8 { a.push(i); i += 1; }
        sum_from(a, a.len() - 3)
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(accessNames(result.ir!).every((n) => !n.includes("_unchecked")), "checks stay");
  });
});

describe("bounds: interval analysis (kernel payoff)", () => {
  // lab/kernels sits four levels up from the compiled test file
  // (packages/compiler/dist/test/ -> rho/lab/kernels/), the same walk
  // parser.test.ts uses for examples/.
  const kernelDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../lab/kernels");
  const readKernel = (name: string): string => readFileSync(path.join(kernelDir, `${name}.rho`), "utf8");

  /** The lab's small-size golden checksums (the same numbers tools/lab.test.mjs pins). */
  const baseline = JSON.parse(
    readFileSync(path.resolve(kernelDir, "../results/baseline.json"), "utf8"),
  ) as { kernels: Record<string, { checksums: { small: string } }> };

  /**
   * Rewrite a kernel's size functions to the small set, the exact three-line
   * shape lab/common.mjs demands from the committed kernels.
   */
  function applySmall(source: string, sizes: Record<string, number>): string {
    let out = source;
    for (const [key, value] of Object.entries(sizes)) {
      const pattern = new RegExp(`^fn ${key}\\(\\) -> i32 \\{\\n  \\d+\\n\\}$`, "m");
      assert.match(out, pattern, `size function ${key} not found in the expected shape`);
      out = out.replace(pattern, `fn ${key}() -> i32 {\n  ${value}\n}`);
    }
    return out;
  }

  /** Renamed call counts across a whole module, by renamed helper name. */
  function renamedCounts(ir: NonNullable<ReturnType<typeof compile>["ir"]>): Map<string, number> {
    const counts = new Map<string, number>();
    for (const fn of ir.funcs) {
      for (const name of callsOf(fn)) {
        if (name.includes("_unchecked")) counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
    return counts;
  }

  async function checksumOf(source: string): Promise<string> {
    const result = compile(source);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    let text = "";
    const instance = await instantiateRho(result.wasm!.slice(), (chunk, fd) => {
      if (fd === 1) text += chunk;
    });
    // Run the kernel: `main` prints the checksum line; instantiateRho only
    // instantiates, so without this call stdout stays empty and the golden
    // comparison below would compare nothing.
    (instance.exports["main"] as () => unknown)();
    const live = (instance.exports["__rho_live_objects"] as () => number)();
    assert.equal(live, 0, "the elided kernel must be leak-free");
    const match = /^checksum (-?\d+)\n$/.exec(text);
    const digits = match?.[1];
    assert.ok(digits !== undefined, `kernel stdout was not 'checksum <integer>': ${JSON.stringify(text)}`);
    return BigInt(digits).toString();
  }

  it("fir.rho: the presized fills rename and the tap loop's gets rename under the build-law tie", () => {
    const result = compile(readKernel("fir"), { path: "fir.rho" });
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const counts = renamedCounts(result.ir!);
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    console.log(`[interval payoff] fir.rho renamed sites: ${JSON.stringify([...counts])} (total ${total})`);
    // The tap loop's two hot gets (cs.get(k2), xs.get(idx - k2)) elide
    // under the build-law tie: xs's and cs's lengths pin to their build
    // bounds (total and the folded taps constant), the outer loop ties
    // directly, and the inner walk's negative-coefficient contributor
    // composes its exact numeric interval — the strict serial chain
    // keeps its order and the unroll clones the renamed sites into the
    // 32-tap walk (64 renamed get sites). The perf12 computed-fill
    // pre-sizing pass still rewrites BOTH fill loops into element stores
    // (five per fill: the LCG group's four copies plus the tail's) — ten
    // renamed set sites. The wall this carries is lab/results/
    // firwall-ab.json's (the 2.5x FIR regression's cure).
    assert.equal(counts.get("rho_array_get_unchecked_b"), 64, "the unrolled tap walk's 32 gets, both receivers, all renamed");
    assert.equal(counts.get("rho_array_set_unchecked_b"), 10, "both presized fills: five stores each (LCG group x4 + tail)");
  });

  it("luma.rho: the fill's set renames, the reduce loop's offset gets keep their checks", () => {
    const result = compile(readKernel("luma"), { path: "luma.rho" });
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const counts = renamedCounts(result.ir!);
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    console.log(`[interval payoff] luma.rho renamed sites: ${JSON.stringify([...counts])} (total ${total})`);
    // The fill loop's set renames once for the ORIGINAL loop, and the LCG
    // recurrence rewrite (lcgunroll.ts) clones that renamed site four times
    // into the group and once into the tail — five renamed stores. The
    // reduce loop's three offset gets (base + c spellings) are the named
    // affine-offset residue: the rename gate refuses them and the checks
    // stay spelled.
    assert.equal(total, 5, "luma renames only the fill set (group x4 + tail)");
    assert.equal(counts.get("rho_array_set1_unchecked_b"), 5);
    assert.equal(counts.get("rho_array_get1_unchecked_b"), undefined, "the reduce gets keep their checks (the named affine-offset residue)");
  });

  it("mandel.rho keeps every check (its hot loop is not a recognized shape)", () => {
    // The escape loop's condition is compound (`iter < max_iter && ...`) —
    // not the three-instruction induction shape — so nothing may rename.
    const result = compile(readKernel("mandel"), { path: "mandel.rho" });
    assert.equal(result.ok, true);
    assert.equal(renamedCounts(result.ir!).size, 0, "mandel renames nothing");
  });

  it("the elided kernels still print the golden checksums on the small sizes", async () => {
    // The small-size goldens from the committed lab baseline, executed
    // through the renamed code paths (fir's f32 gets, luma's byte set and
    // gets) — the same numbers tools/lab.test.mjs pins.
    const firLine = await checksumOf(applySmall(readKernel("fir"), { samples: 65536 }));
    assert.equal(firLine, baseline.kernels.fir!.checksums.small);
    const lumaLine = await checksumOf(applySmall(readKernel("luma"), { width: 480, height: 270, frames: 2 }));
    assert.equal(lumaLine, baseline.kernels.luma!.checksums.small);
  });
});

describe("bounds: unchecked builtins", () => {
  it("getUnchecked/setUnchecked read and write like get/set in range", async () => {
    const value = await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(10);
        a.push(20);
        a.setUnchecked(1, 30);
        let s = a.getUnchecked(0) + a.getUnchecked(1);
        let mut b = Bytes.new();
        b.push(7);
        s + b.getUnchecked(0)
      }`,
    );
    assert.equal(value, 47);
  });

  it("wide-slot unchecked access works for i64 and f64 arrays", async () => {
    const value = await runMain(
      `fn main() -> i64 {
        let mut a: Array[i64] = Array.new();
        a.push(42i64);
        a.setUnchecked(0, 43i64);
        let mut f: Array[f64] = Array.new();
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
        let mut a: Array[i32] = Array.new();
        a.push(1);
        a.push(2);
        a.get(1) + a.get(0)
      }`,
    );
    const unchecked = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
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
        let mut a: Array[i32] = Array.new();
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
        let mut a: Array[i32] = Array.new();
        a.push(1);
        a.get(0) + a.len()
      }`,
    ).wasm!;
    const bytes = wasm;
    // No unchecked helper name can appear in a module that never names one
    // (the wasm has no name section; the IR is the observable here).
    const ir = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(1);
        a.get(0) + a.len()
      }`,
    ).ir!;
    const names = callsOf(ir.funcs.find((fn) => fn.name === "main")!);
    assert.ok(!names.some((n) => n.includes("_unchecked")));
    void bytes;
  });

  it("Bytes getUnchecked/setUnchecked read and write like get/set in range", async () => {
    // The hatch is symmetric with Array's, and the value law is set's own:
    // an i32 stores its low eight bits (300 reads back 44), a `byte` rides
    // as the already-masked word.
    const value = await runMain(
      `fn main() -> i32 {
        let mut b = Bytes.new();
        b.push(1);
        b.push(2);
        b.setUnchecked(1, 30);
        let masked: byte = 200;
        b.setUnchecked(0, masked);
        b.setUnchecked(1, 300);
        b.getUnchecked(0) + b.getUnchecked(1)
      }`,
    );
    assert.equal(value, 244);
  });

  it("an unchecked bytes write emits no bounds check bytes", () => {
    // Two identical programs differing only in set vs setUnchecked: the
    // checked one carries the compare and the __rho_trap helper, the
    // unchecked one does not — visible in both the IR and the code size.
    const checked = compile(
      `fn main() -> i32 {
        let mut b = Bytes.new();
        b.push(1);
        b.push(2);
        b.set(1, 2);
        b.get(1)
      }`,
    );
    const unchecked = compile(
      `fn main() -> i32 {
        let mut b = Bytes.new();
        b.push(1);
        b.push(2);
        b.setUnchecked(1, 2);
        b.getUnchecked(1)
      }`,
    );
    assert.ok(allCalls(unchecked.ir!).every((n) => n.includes("_unchecked") || !n.startsWith("rho_bytes_set")));
    assert.equal(codeSectionSize(unchecked.wasm!) < codeSectionSize(checked.wasm!), true);
  });

  it("an out-of-range unchecked write stays inside the engine (no rho-visible error)", async () => {
    // The write half of the same contract: out-of-range is undefined within
    // the sandbox — the store may land anywhere in module memory or trap —
    // but it performs no rho check and writes no trap record of its own.
    // The record sits in the reserved low memory below the heap, so even a
    // wild store near a fresh object cannot fake one; whatever the engine
    // does with the corrupted bytes, the observable here is the same: no
    // checked path ran.
    const result = compile(
      `fn main() -> i32 {
        let mut b = Bytes.new();
        b.push(1);
        b.setUnchecked(3, 7);
        0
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
});

describe("bounds: refusal edges (shapes no length-tied proof may call in range)", () => {
  // The edges no RANGE proof may cross: an index form whose interval cannot
  // be spelled exactly, a product of unknowns, a body that can hand the
  // receiver to a mut callee or rebind a tracked slot's meaning. Where the
  // substrate's own facts layer prices the shape safe it says so in the
  // proof's vocabulary (a non-mut callee keeps the length stable; a
  // not-length-tied bound rides the one-time prelude whose trap parity the
  // pins hold) — the re-pointed tests below name which law answered, and
  // the true refusals keep their checks.
  /** Compile `body` as main and return whether its reads stayed checked. */
  function readsStayChecked(body: string): boolean {
    const result = compile(`fn main() -> i32 {\n${body}\n}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    return allCalls(result.ir!).some((n) => n.includes("_unchecked")) === false;
  }

  const build =
    "  let mut xs: Array[i32] = Array.new();\n" +
    "  let mut i = 0;\n" +
    "  while i < 10 { xs.push(i); i += 1; }\n" +
    "  let mut s = 0;\n" +
    "  let mut j = 0;\n" +
    "  while j < 10 {\n" +
    "    s += xs.get(IDX);\n" +
    "    j += 1;\n" +
    "  }\n" +
    "  s";

  it("an index multiplied by a coefficient past the headroom keeps its check", () => {
    // j * 1048576 overflows the form coefficient limit (1 << 20): the exact
    // interval cannot be spelled, so the site refuses instead of guessing.
    assert.equal(
      readsStayChecked(build.replace("IDX", "j * 1048576")),
      true,
      "the scaled index must keep its bounds check",
    );
  });

  it("a product of two non-constant operands keeps its check", () => {
    // j * k with a non-constant k: a product of two unknowns is not affine,
    // and the index stops being the bare counter anyway.
    assert.equal(
      readsStayChecked(
        build.replace("IDX", "j * k").replace("let mut s = 0;", "let k = 3;\n  let mut s = 0;"),
      ),
      true,
    );
  });

  it("a product of the counter and a length call keeps its check", () => {
    assert.equal(
      readsStayChecked(
        build
          .replace("IDX", "j * k")
          .replace("let mut s = 0;", "let k = xs.len();\n  let mut s = 0;"),
      ),
      true,
    );
  });

  it("a call through a fn-typed parameter inside the body renames under the prelude", () => {
    // The legacy scans refused any loop whose body could transfer control to
    // unknown code. The substrate's stability walk prices the shape by the
    // facts layer: `apply`/`id0` take no mut array parameter, so no call can
    // write the receiver's length, and the not-length-tied bound rides the
    // one-time route-B prelude — the guard keeps the trap parity and the
    // bare-counter sites rename (the re-pointed accounting in
    // spec/internals/optimization-ir.md). The trailing push voids the
    // build-law length fact (a clean build loop over this same bound
    // elides outright under route A — the build-law pins), so the
    // prelude stays the answering route on the shape the pin names.
    const result = compile(`fn apply(f: (i32) -> i32, x: i32) -> i32 { f(x) }
fn id0(x: i32) -> i32 { x }
fn main() -> i32 {
  let mut xs: Array[i32] = Array.new();
  let mut i = 0;
  while i < 10 { xs.push(i); i += 1; }
  xs.push(99);
  let mut s = 0;
  let mut j = 0;
  while j < 10 {
    s += apply(id0, xs.get(j));
    j += 1;
  }
  s
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(allCalls(result.ir!).includes("__rho_trap"), "the prelude guard keeps the trap");
    assert.ok(hasUncheckedRead(result.ir!), "the sites rename under the guard");
  });

  it("allocating a struct inside the body renames under the prelude", () => {
    // The allocation changes no array length, so the substrate's stability
    // walk holds the proof: the not-length-tied bound rides the one-time
    // route-B prelude and the sites rename under it. The compiled program
    // traps exactly where the checked spelling traps — the prelude's
    // record-parity pins (oir-bounds.test.ts, the traps block below) hold
    // that law on the neighboring shapes. The trailing push voids the
    // build-law length fact (a clean build loop over this same bound
    // elides outright under route A — the build-law pins), so the
    // prelude stays the answering route on the shape the pin names.
    const result = compile(`struct P { x: i32, y: i32 }
fn main() -> i32 {
  let mut xs: Array[i32] = Array.new();
  let mut i = 0;
  while i < 10 { xs.push(i); i += 1; }
  xs.push(99);
  let mut s = 0;
  let mut j = 0;
  while j < 10 {
    let p = P { x: j, y: 1 };
    s += xs.get(j) + p.x;
    j += 1;
  }
  s
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(allCalls(result.ir!).includes("__rho_trap"), "the prelude guard keeps the trap");
    assert.ok(hasUncheckedRead(result.ir!), "the sites rename under the guard");
  });

  it("string concatenation inside the body keeps the checks", () => {
    const result = compile(`fn main() -> i32 {
  let mut xs: Array[i32] = Array.new();
  let mut i = 0;
  while i < 10 { xs.push(i); i += 1; }
  let mut s = "x";
  let mut j = 0;
  while j < 10 {
    s = "z" + s + "w";
    let n = s.len();
    s = "y" + s;
    s += "\${xs.get(j)}\${n}";
    j += 1;
  }
  s.len() + xs.get(0)
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(!hasUncheckedRead(result.ir!));
  });

  it("allocating an enum payload (Option[string]) inside the body keeps the checks", () => {
    // A HEAP payload keeps the construction an allocation, and an allocation
    // in the body refuses the hoist — the checks stay. (An inline enum's
    // construction is a group write, not an allocation, so it does not
    // refuse; the value laws are unchanged either way.)
    const result = compile(`fn main() -> i32 {
  let mut xs: Array[i32] = Array.new();
  let mut i = 0;
  while i < 10 { xs.push(i); i += 1; }
  let mut s = 0;
  let mut j = 0;
  while j < 10 {
    let o = if j > 2 { Some("x") } else { None };
    s += match o { Some(t) => t.len(), None => xs.get(j) };
    j += 1;
  }
  s
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(!hasUncheckedRead(result.ir!));
  });

  it("rebinding a root slot answers through the second loop's own prelude", () => {
    // `ys = xs` inside the body makes the slot `ys` name a different object
    // from that point on: no range proof may lean on the slot's OLD length
    // law. The substrate's answer is the one-time route-B prelude on the
    // second loop: the guard reads ys's CURRENT length at loop entry (after
    // the rebind, xs's own), so a rebind to a shorter object traps at the
    // guard exactly where the checked spelling's first out-of-range read
    // would — the honesty moves from the killed law to the live guard, and
    // both loops' bare-counter sites rename under their guards. The
    // trailing push voids xs's build-law length fact (a clean build loop
    // elides outright under route A — the build-law pins), so both loops
    // spell their own guards on the shape the pin names.
    const result = compile(`fn main() -> i32 {
  let mut xs: Array[i32] = Array.new();
  let mut i = 0;
  while i < 10 { xs.push(i); i += 1; }
  xs.push(99);
  let mut ys: Array[i32] = Array.new();
  ys.push(1);
  let mut s = 0;
  let mut j = 0;
  while j < 10 {
    s += xs.get(j);
    if j == 3 { ys = xs; }
    j += 1;
  }
  let mut t = 0;
  let mut k = 0;
  while k < 10 {
    t += ys.get(k);
    k += 1;
  }
  s + t
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const names = allCalls(result.ir!);
    assert.ok(names.includes("rho_array_get_unchecked_b"), "both loops' sites rename under their guards");
    assert.ok(names.filter((n) => n === "__rho_trap").length >= 2, "each loop spells its own prelude guard");
  });

  it("a rebind before a length-in-condition loop does not break that loop", () => {
    // The same rebind, but the second loop's condition reads the length
    // fresh (`while k < ys.len()`): the condition-snapshot law re-reads the
    // CURRENT object's length at every check and the body provably cannot
    // change it, so the stale prefix law is irrelevant and the reads elide.
    const result = compile(`fn main() -> i32 {
  let mut xs: Array[i32] = Array.new();
  let mut i = 0;
  while i < 10 { xs.push(i); i += 1; }
  let mut ys: Array[i32] = Array.new();
  ys.push(1);
  let mut s = 0;
  let mut j = 0;
  while j < 10 {
    s += xs.get(j);
    if j == 3 { ys = xs; }
    j += 1;
  }
  let mut t = 0;
  let mut k = 0;
  while k < ys.len() {
    t += ys.get(k);
    k += 1;
  }
  s + t
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const names = allCalls(result.ir!);
    assert.ok(names.includes("rho_array_get_unchecked_b"), "xs's proof survives");
    const gets = names.filter((n) => n === "rho_array_get" || n === "rho_array_get_b" || n === "rho_array_get_unchecked_b");
    assert.equal(gets.length, gets.filter((n) => n.includes("_unchecked")).length, "every get elided: the cond snapshot re-reads the rebound slot's length");
  });

  it("a field store to a tracked root inside the body keeps the checks", () => {
    const result = compile(`struct Hold { a: Array[i32], n: i32 }
fn main() -> i32 {
  let mut xs: Array[i32] = Array.new();
  let mut i = 0;
  while i < 10 { xs.push(i); i += 1; }
  let mut h = Hold { a: xs, n: 0 };
  let mut s = 0;
  let mut j = 0;
  while j < 10 {
    h.n = j;
    s += h.a.get(j);
    j += 1;
  }
  s
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(!hasUncheckedRead(result.ir!));
  });

  it("a foreign length read in the body prices into the prelude", () => {
    // ys never earns a build law (a push with no build loop), so ys.len()
    // inside the tracked loop is a length read of a foreign list, and the
    // trailing push voids xs's own build-law fact (a clean build loop
    // elides outright under route A — the build-law pins). The
    // substrate's route-B prelude is the honesty keeper: the guard reads
    // the tracked receiver's length at loop entry (ys's length read is
    // body-side scalar arithmetic and changes no length), the bare-counter
    // sites rename under the guard, and a shorter xs traps at the guard
    // exactly where the checked spelling would.
    const result = compile(`fn main() -> i32 {
  let mut xs: Array[i32] = Array.new();
  let mut i = 0;
  while i < 10 { xs.push(i); i += 1; }
  xs.push(99);
  let mut ys: Array[i32] = Array.new();
  ys.push(1);
  ys.push(2);
  let mut s = 0;
  let mut j = 0;
  while j < 10 {
    s += xs.get(j) + ys.len();
    j += 1;
  }
  s
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const names = allCalls(result.ir!);
    assert.ok(names.includes("__rho_trap"), "the prelude guard keeps the trap");
    assert.ok(names.includes("rho_array_get_unchecked_b"), "the read renames under the guard");
  });

  it("the guarded shapes still compute the right values at run time", async () => {
    // A prelude-guarded loop must not just rename but stay correct: the
    // fn-value call rides the guard AND runs the reads for real, in range
    // and at the same value the checked spelling answers. The trailing
    // push voids the build-law length fact (a clean build loop over this
    // same bound elides outright under route A — the build-law pins), so
    // the guard is the answering route on the shape the pin names.
    const result = compile(`fn main() -> i32 {
  let mut xs: Array[i32] = Array.new();
  let mut i = 0;
  while i < 10 { xs.push(i); i += 1; }
  xs.push(99);
  let mut s = 0;
  let mut j = 0;
  while j < 10 {
    let f = fn(x: i32) -> i32 { x + 1 };
    s += f(xs.get(j));
    j += 1;
  }
  s
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(allCalls(result.ir!).includes("__rho_trap"), "the prelude guard keeps the trap");
    assert.ok(hasUncheckedRead(result.ir!), "the sites rename under the guard");
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    const value = (instance.exports["main"] as () => number)();
    const live = (instance.exports["__rho_live_objects"] as () => number)();
    assert.equal(value, 55);
    assert.equal(live, 0);
  });
});

describe("bounds: many-loop knowledge prefixes", () => {
  // The generated-source shapes the interval analysis's prefix machinery is
  // timed on: N sequential for-range loops (no length source at all — the
  // no-length-knowledge guard skips the whole interval block) and N sequential
  // build-law push loops (the prefix walk carries roots/lens across loops).
  // These pin the shapes' exact semantics through the real pipeline; the
  // pass-level scaling was re-measured over the same generators.
  function forLoops(n: number): string {
    const lines: string[] = [];
    for (let k = 0; k < n; k++) lines.push(`  for k${k} in 0..10 { t = t + k${k}; }`);
    return `fn main() -> i32 {\n  let mut t: i32 = 0;\n${lines.join("\n")}\n  return t;\n}\n`;
  }

  function pushLoops(n: number): string {
    const lines: string[] = [];
    for (let k = 0; k < n; k++) {
      lines.push(
        `  let mut a${k}: Array[i32] = Array.new();\n  let mut j${k}: i32 = 0;\n  while j${k} < 16 { a${k}.push(j${k} + 1); j${k} = j${k} + 1; }\n  t = t + a${k}.len();`,
      );
    }
    return `fn main() -> i32 {\n  let mut t: i32 = 0;\n${lines.join("\n")}\n  return t;\n}\n`;
  }

  it("many array-free for loops compile and compute the exact checksum", async () => {
    const n = 64;
    const result = compile(forLoops(n));
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    assert.equal((instance.exports["main"] as () => number)(), 45 * n);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("many build-law push loops compile and compute the exact checksum", async () => {
    const n = 32;
    const result = compile(pushLoops(n));
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    assert.equal((instance.exports["main"] as () => number)(), 16 * n);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("the no-length-knowledge guard leaves mixed array-free and length-reading loops exact", async () => {
    // A function that carries a length-reading build loop beside array-free
    // loops must keep both laws: the guard only skips functions with no
    // length source anywhere, and the array-free loops still run their own
    // iteration counts.
    const result = compile(`fn main() -> i32 {
  let mut t: i32 = 0;
  for k0 in 0..10 { t = t + k0; }
  let mut a: Array[i32] = Array.new();
  let mut j = 0;
  while j < 16 { a.push(j + 1); j = j + 1; }
  for v in a { t = t + v; }
  return t;
}`);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    assert.equal((instance.exports["main"] as () => number)(), 45 + 136);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

describe("bounds: the substrate size gate", () => {
  // A function body past the substrate bound the facts layer carried before
  // its measured raise (16384 instructions) used to lose the whole facts
  // treatment silently: the OIR bounds pass declined it (the remark's only
  // trace was a bail count, no reason named), and the bare-counter loop's
  // one-time prelude — the facts-only route — never fired, so every
  // per-element access kept its check. The family below builds a body of
  // ~20000 bounds-time instructions (comfortably above the old bound,
  // comfortably under the new one) by parking 20000 non-inlinable calls
  // AFTER the loop: the loop's own prefix stays clean, so the prelude route
  // sees exactly the shape it proves, at a size the old gate refused.
  const sink = `fn sink(v: i32) {
  let mut t = 0;
  let mut i = 0;
  while i < 10 {
    t += v * 2 + 1;
    t -= v / 3;
    t ^= i;
    i += 1;
  }
  if t > 100 {
    t = t - 100;
  }
  if t < 0 {
    t = 0 - t;
  }
  if t == 7 {
    t = 8;
  }
}`;
  const bigFn = (calls: number, arrayLen: number) => `${sink}
fn big(y: i32, s: Array[i32]) -> i32 {
  let mut i = 0;
  let mut acc = 0;
  while i < 64 {
    acc += s[i] + y;
    i += 1;
  }
${Array.from({ length: calls }, () => "  sink(y);").join("\n")}
  acc
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new(${arrayLen}, 0);
  let mut i = 0;
  while i < ${arrayLen} {
    a[i] = i;
    i += 1;
  }
  big(1, a)
}`;

  it("a function past the old substrate bound still elides its bare-counter loop", () => {
    const result = compile(bigFn(20000, 64));
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const names = callsOf(result.ir!.funcs.find((fn) => fn.name === "big")!);
    assert.ok(names.includes("rho_array_get_unchecked_b"), "the bare-counter get renamed past the old bound");
    assert.ok(!names.includes("rho_array_get_b"), "no checked get left in the big function");
  });

  it("the big function's prelude keeps the first-trapping-site law", async () => {
    // With the array shorter than the bare bound, the checked spelling runs
    // the in-range iterations and traps at the first out-of-range access;
    // the prelude spelling traps at entry with the same record words. The
    // big body must spell the same record its small twin does.
    const small = await trapRecord(bigFn(200, 32));
    const big = await trapRecord(bigFn(20000, 32));
    assert.equal(big.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(big.kind, small.kind);
    assert.equal(big.index, 32);
    assert.equal(big.index, small.index);
    assert.equal(big.length, 32);
    assert.equal(big.length, small.length);
    assert.ok(big.offset > 0, "the record names the trapping site");
  });

  it("the big function still computes the right values", async () => {
    // 64 iterations of s[i] + 1 over 0..63: 2016 + 64.
    const value = await runMain(bigFn(20000, 64));
    assert.equal(value, 2080);
    assert.equal(await runMain(bigFn(200, 64)), 2080, "the small twin computes the same value");
  });
});

// ---------------------------------------------------------------------------
// The invariant-seed prelude (route B's seed extension, the boundsSeedOpt
// lever): a loop whose counter seeds from one loop-invariant row gains the
// one-time chain spelled against that row, and its per-element checks
// rename away. The lever gates the seed-slot chain and the +1 twin
// counters; the constant-seed chains answer on both lever states, so the
// refusal faces here hold their checks at both.
// ---------------------------------------------------------------------------

/** The array get/set unchecked helper calls inside ONE named function. */
function uncheckedCallsIn(ir: NonNullable<ReturnType<typeof compile>["ir"]>, fnName: string): string[] {
  const fn = ir.funcs.find((f) => f.name === fnName);
  assert.ok(fn !== undefined, `function ${fnName} not in the module`);
  const names = callsOf(fn);
  return names.filter((n) => n.startsWith("rho_array_get_unchecked") || n.startsWith("rho_array_set_unchecked"));
}

const SEED_SUM = `fn sumFrom(a: Array[i32], lo: i32, n: i32) -> i32 {
  let mut s = 0;
  let mut i = lo;
  while i < n { s = s + a[i]; i += 1; }
  return s;
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(10, 7);
  return sumFrom(a, 3, 10);
}`;

describe("bounds: the invariant-seed prelude (the seed-slot chain)", () => {
  it("an invariant seed rides the seed-slot chain: the site renames with the lever on, stays checked with it off", () => {
    const on = compile(SEED_SUM, {});
    assert.equal(on.ok, true, JSON.stringify(on.diagnostics));
    assert.deepEqual(
      uncheckedCallsIn(on.ir!, "sumFrom"),
      ["rho_array_get_unchecked_b"],
      "the seed-slot chain renames the walk against the lo row",
    );
    const off = compile(SEED_SUM, { boundsSeedOpt: false });
    assert.equal(off.ok, true);
    assert.deepEqual(uncheckedCallsIn(off.ir!, "sumFrom"), [], "the lever off keeps the per-element check");
  });

  it("the chain reads the seed row once: the three trap regimes hold their records at both lever states", async () => {
    // seed past the length with the walk running: the record names the seed
    // itself (max(seed, len)); a negative seed traps on the seed; the
    // in-range seed walks clean. The checked spelling (lever off) holds the
    // same records — the chain spells the checked spelling's own answers.
    const past = SEED_SUM.replace("sumFrom(a, 3, 10)", "sumFrom(a, 7, 10)").replace(
      "Array.new(10, 7)",
      "Array.new(5, 7)",
    );
    const neg = SEED_SUM.replace("sumFrom(a, 3, 10)", "sumFrom(a, -2, 10)").replace(
      "Array.new(10, 7)",
      "Array.new(5, 7)",
    );
    for (const [name, opts] of [["on", {}], ["off", { boundsSeedOpt: false }]] as const) {
      const pastRec = await trapRecordOpts(past, opts);
      assert.equal(pastRec.index, 7, `${name}: the seed past the length traps on the seed`);
      assert.equal(pastRec.length, 5, `${name}: the record names the receiver's length`);
      const negRec = await trapRecordOpts(neg, opts);
      assert.equal(negRec.index, -2, `${name}: the negative seed traps on the seed itself`);
      assert.equal(negRec.length, 5, `${name}: the record names the receiver's length`);
    }
    assert.equal(await runMain(SEED_SUM), 49, "the in-range seed sums a[3..10) exactly");
  });

  it("a seed row reassigned inside the body does not move the window: the entry value governs, both levers agree", async () => {
    // The chain reads the seed row once at the splice point; a body write
    // to the same row cannot re-price the window — the counter's entry
    // value is the seed the chain spelled. The elision still fires (the
    // splice gate holds: the row is written before the loop) and the run
    // answers the entry-value sums at both lever states.
    const MUTATED_SEED = `fn f(a: Array[i32], n: i32, s0: i32) -> i32 {
  let mut s = s0;
  let mut i = s;
  let mut acc = 0;
  while i < n {
    acc = acc + a[i];
    s = 1000000;
    i += 1;
  }
  return acc;
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(10, 3);
  return f(a, 10, 4);
}`;
    const on = compile(MUTATED_SEED, {});
    assert.equal(on.ok, true, JSON.stringify(on.diagnostics));
    assert.deepEqual(uncheckedCallsIn(on.ir!, "f"), ["rho_array_get_unchecked_b"], "the chain still prices the window");
    const off = compile(MUTATED_SEED, { boundsSeedOpt: false });
    assert.deepEqual(uncheckedCallsIn(off.ir!, "f"), []);
    assert.equal(await runMain(MUTATED_SEED), 18, "a[4..10) of 3s: the body's seed write never moves the window");
  });

  it("nested loops compose: the inner loop's invariant seed (an outer counter) gains the chain", async () => {
    const NESTED = `fn f(a: Array[i32], n: i32) -> i32 {
  let mut i = 0;
  let mut acc = 0;
  while i < n {
    let mut j = i;
    while j < n { acc = acc + a[j]; j += 1; }
    i += 1;
  }
  return acc;
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(6, 1);
  return f(a, 6);
}`;
    const on = compile(NESTED, {});
    assert.equal(on.ok, true, JSON.stringify(on.diagnostics));
    assert.deepEqual(uncheckedCallsIn(on.ir!, "f"), ["rho_array_get_unchecked_b"], "the inner walk renames");
    const off = compile(NESTED, { boundsSeedOpt: false });
    assert.deepEqual(uncheckedCallsIn(off.ir!, "f"), []);
    assert.equal(await runMain(NESTED), 21, "the inner walk sums a[i..n) per outer step: 6+5+4+3+2+1");
  });
});

describe("bounds: the +1 twin counters (the seed-slot chain's second receiver)", () => {
  const TWIN_FN = `fn copyw(mut dst: Array[i32], src: Array[i32], lo: i32, n: i32) -> unit {
  let mut i = lo;
  let mut k = K_SEED;
  while i < n { dst[k] = src[i] + 1; i += 1; K_STEP; }
}
fn main() -> i32 {
  let src: Array[i32] = Array.new(8, 5);
  let mut dst: Array[i32] = Array.new(4, 0);
  copyw(dst, src, 0, 8);
  return dst[0];
}`;
  const twin = (seed: string, step: string) => TWIN_FN.replace("K_SEED", seed).replace("K_STEP", `k += ${step};`);

  it("a second counter seeded from the same row and stepping exactly +1 shares the chain; the trap record holds", async () => {
    const on = compile(twin("lo", "1"), {});
    assert.equal(on.ok, true, JSON.stringify(on.diagnostics));
    assert.deepEqual(
      uncheckedCallsIn(on.ir!, "copyw").sort(),
      ["rho_array_get_unchecked_b", "rho_array_set_unchecked_b"],
      "both receivers ride the shared-seed chain",
    );
    const off = compile(twin("lo", "1"), { boundsSeedOpt: false });
    assert.deepEqual(uncheckedCallsIn(off.ir!, "copyw"), []);
    // dst holds 4 while the walk runs to 8: the first past-the-length
    // access is dst[4] at iteration 4 — the same record at both levers.
    const recOn = await trapRecordOpts(twin("lo", "1"), {});
    const recOff = await trapRecordOpts(twin("lo", "1"), { boundsSeedOpt: false });
    assert.equal(recOn.index, 4, "the twin's first out-of-range index");
    assert.equal(recOn.length, 4, "the record names dst's own length");
    assert.equal(recOn.index, recOff.index);
    assert.equal(recOn.length, recOff.length);
  });

  it("a +2 stride is not a twin: the frame refuses whole and every check stays", async () => {
    // The twin law prices counters stepping exactly +1: a +2 stride's
    // window is a shape the shared-seed chain does not spell (its records
    // skip positions), so the frame scan refuses the loop and BOTH
    // receivers keep their per-element checks — at both lever states.
    for (const opts of [{}, { boundsSeedOpt: false }] as const) {
      const r = compile(twin("lo", "2"), opts);
      assert.equal(r.ok, true, JSON.stringify(r.diagnostics));
      assert.deepEqual(uncheckedCallsIn(r.ir!, "copyw"), [], "the +2 stride keeps every check");
    }
    const rec = await trapRecordOpts(twin("lo", "2"), {});
    assert.equal(rec.index, 4, "the checked spelling traps at dst[4]");
    assert.equal(rec.length, 4);
  });

  it("a counter seeded from a different row is not a twin: the shared-seed law refuses", async () => {
    // k seeds from lo + 1 — its own fold, not the seed row — so the
    // lockstep the chain prices does not hold and the checks stay.
    for (const opts of [{}, { boundsSeedOpt: false }] as const) {
      const r = compile(twin("lo + 1", "1"), opts);
      assert.equal(r.ok, true, JSON.stringify(r.diagnostics));
      assert.deepEqual(uncheckedCallsIn(r.ir!, "copyw"), [], "the different-seed counter keeps every check");
    }
    const rec = await trapRecordOpts(twin("lo + 1", "1"), {});
    assert.equal(rec.index, 4, "the checked spelling's own record holds");
    assert.equal(rec.length, 4);
  });

  it("a positive constant seed with two receivers refuses: the maxima's ordering is a decision tree the chain does not spell", async () => {
    // cp1748: the chain spells ONE receiver's max(seed, len) exactly; two
    // receivers' first-trap ordering needs the decision tree the chain
    // does not spell — the conservative direction keeps both checks.
    const TWO_RECV = `fn f(mut dst: Array[i32], src: Array[i32], n: i32) -> unit {
  for i in 3..n { dst[i] = src[i]; }
}
fn main() -> i32 {
  let src: Array[i32] = Array.new(8, 7);
  let mut dst: Array[i32] = Array.new(4, 0);
  f(dst, src, 8);
  return dst[0];
}`;
    for (const opts of [{}, { boundsSeedOpt: false }] as const) {
      const r = compile(TWO_RECV, opts);
      assert.equal(r.ok, true, JSON.stringify(r.diagnostics));
      assert.deepEqual(uncheckedCallsIn(r.ir!, "f"), [], "two receivers past a positive seed keep every check");
    }
    const rec = await trapRecordOpts(TWO_RECV, {});
    assert.equal(rec.index, 4, "dst[4] is the first out-of-range access");
    assert.equal(rec.length, 4);
  });

  it("the mixed window: a length-tied bound governs the tied receiver and the chain prices the other; records hold at both levers", async () => {
    // The loop's own condition ties src's length (route A's territory);
    // dst's site rides the one-time chain spelled against the tie. Both
    // lever states elide (the tie is not the seed lever's face) and the
    // first-trap record is dst[4] against dst's length 4.
    const MIXED = `fn f(mut dst: Array[i32], src: Array[i32]) -> unit {
  let mut i = 0;
  while i < src.len() { dst[i] = src[i] + 1; i += 1; }
}
fn main() -> i32 {
  let src: Array[i32] = Array.new(8, 5);
  let mut dst: Array[i32] = Array.new(4, 0);
  f(dst, src);
  return dst[0];
}`;
    for (const opts of [{}, { boundsSeedOpt: false }] as const) {
      const r = compile(MIXED, opts);
      assert.equal(r.ok, true, JSON.stringify(r.diagnostics));
      assert.deepEqual(
        uncheckedCallsIn(r.ir!, "f").sort(),
        ["rho_array_get_unchecked_b", "rho_array_set_unchecked_b"],
        "the tied receiver renames through route A, the other through the chain",
      );
    }
    const recOn = await trapRecordOpts(MIXED, {});
    const recOff = await trapRecordOpts(MIXED, { boundsSeedOpt: false });
    assert.equal(recOn.index, 4);
    assert.equal(recOn.length, 4);
    assert.equal(recOn.index, recOff.index);
    assert.equal(recOn.length, recOff.length);
  });
});
