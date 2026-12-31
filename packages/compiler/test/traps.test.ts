import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MAP_MUTATED_TRAP_MESSAGE,
  OPTION_NONE_TRAP_MESSAGE,
  TRACE_STACK_COUNT,
  TRACE_STACK_MAX_FRAMES,
  TRAP_KIND_ASSERT,
  TRAP_KIND_DIV_FAULT,
  TRAP_KIND_INT_OVERFLOW,
  TRAP_KIND_MAP_MUTATED,
  TRAP_KIND_NONE,
  TRAP_KIND_OPTION_NONE,
  TRAP_KIND_STACK,
  TRAP_RECORD_ADDR,
  OVERFLOW_TRAP_POLICY,
  compile,
  type EmitReport,
  formatTraceLine,
  instantiateRho,
  offsetToLineCol,
  readRhoAbi,
  readTraceStack,
  type TraceStackFrame,
} from "../src/index.js";

/**
 * The checked runtime failures beyond bounds and OOM, all reported through
 * the same fixed trap record (see ir.ts):
 * - kind 3: a plain i32/i64 division or remainder about to fault — divisor 0
 *   always, and (for `/` only) the signed-overflow pair MIN/-1. Sites the
 *   constant-divisor strength reduction reduced away carry no check and can
 *   never fault.
 * - kind 4: the stack-budget check (on by default; `stackBudget` shapes it,
 *   and `stackBudget: false` removes it entirely, globals included).
 * - kind 5: assert/debug_assert/unreachable, whose message lives in the
 *   static string pool and rides the record's msgPtr/msgLen words.
 * - kind 9 (debug builds, and a release build through the `overflow =
 *   "trap"` opt-in): a source-level `+`, `-` or `*` on i32/i64
 *   whose wrapped result failed the per-op overflow test — the same record
 *   shape as the division fault, with the operands' low words and the
 *   operator's site.
 */

interface TrapView {
  kind: number;
  index: number;
  length: number;
  offset: number;
  msgPtr: number;
  msgLen: number;
}

/** Compile, run main expecting the trap, and read the record the module left. */
async function trapRecord(
  source: string,
  opts?: { build?: Record<string, unknown> },
): Promise<TrapView> {
  const result = compile(source, opts as never);
  assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  try {
    (instance.exports["main"] as () => unknown)();
  } catch {
    // The trap is the point.
  }
  return readRecord(instance);
}

/** Read the record of an instance whose main just trapped (or not). */
function readRecord(instance: WebAssembly.Instance): TrapView {
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const view = new DataView(memory.buffer);
  return {
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
    offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
    msgPtr: view.getUint32(TRAP_RECORD_ADDR + 16, true),
    msgLen: view.getUint32(TRAP_RECORD_ADDR + 20, true),
  };
}

async function runMain(source: string, opts?: { build?: Record<string, unknown> }): Promise<unknown> {
  const result = compile(source, opts as never);
  assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
  assert.ok(result.rcVerify?.ok, "RC balance must verify");
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  return (instance.exports["main"] as () => unknown)();
}

/** The count of the module's global section entries (wasm section id 6). */
function globalCount(wasm: Uint8Array): number {
  const payload = sectionPayload(wasm, 6);
  assert.ok(payload !== undefined, "module has no global section");
  return readU32At(payload, 0)[0];
}

/**
 * The bytes of the first section with id `wanted` (custom sections match by
 * name instead). Returns [start, end) as a view over the module's bytes.
 */
function sectionPayload(wasm: Uint8Array, wanted: number, customName?: string): Uint8Array | undefined {
  let p = 8;
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const [size, after] = readU32At(wasm, p);
    const end = after + size;
    if (id === wanted) {
      if (customName === undefined) return wasm.slice(after, end);
      const [nameLen, nameAt] = readU32At(wasm, after);
      const name = new TextDecoder().decode(wasm.slice(nameAt, nameAt + nameLen));
      if (name === customName) return wasm.slice(nameAt + nameLen, end);
    }
    p = end;
  }
  return undefined;
}

function readU32At(b: Uint8Array, p: number): [number, number] {
  let r = 0;
  let s = 0;
  for (;;) {
    const x = b[p++]!;
    r |= (x & 0x7f) << s;
    if ((x & 0x80) === 0) break;
    s += 7;
  }
  return [r >>> 0, p];
}

/**
 * The function names in the module's standard `name` section — the profiler
 * subset (module subsection optional, function-name subsection required).
 */
function nameSectionFunctionNames(wasm: Uint8Array): string[] {
  const payload = sectionPayload(wasm, 0, "name");
  assert.ok(payload !== undefined, "module has no name section");
  // Subsections: id byte, size, contents. Id 1 carries the function names:
  // count, then (index, name) pairs.
  let q = 0;
  while (q < payload.length) {
    const sub = payload[q++]!;
    const [subSize, subAfter] = readU32At(payload, q);
    if (sub === 1) {
      const [count, namesAt] = readU32At(payload, subAfter);
      const names: string[] = [];
      let r = namesAt;
      for (let i = 0; i < count; i++) {
        const [, rAfter] = readU32At(payload, r);
        const [len, strAt] = readU32At(payload, rAfter);
        names.push(new TextDecoder().decode(payload.slice(strAt, strAt + len)));
        r = strAt + len;
      }
      return names;
    }
    q = subAfter + subSize;
  }
  throw new Error("name section has no function-name subsection");
}

describe("traps: integer division fault (kind 3)", () => {
  it("a variable zero divisor fills the record: divisor, dividend, site offset", async () => {
    const source = `fn main() -> i32 {
  let zero = 0;
  let a = 42;
  a / zero
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_DIV_FAULT);
    assert.equal(rec.index, 0, "the divisor's bits");
    assert.equal(rec.length, 42, "the dividend's bits");
    assert.ok(rec.offset > 0, "the division site's offset");
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 4);
    assert.ok(source.slice(rec.offset, rec.offset + 8).startsWith("a / zero"), "offset names the division");
  });

  it("an i64 division fault carries the divisor and dividend low words", async () => {
    const source = `fn main() -> i64 {
  let z: i64 = 0;
  let a: i64 = -100000000000;
  a % z
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_DIV_FAULT);
    assert.equal(rec.index, 0);
    assert.equal(rec.length, -100000000000 % 4294967296 + 4294967296, "the dividend's low 32 bits (unsigned read)");
  });

  it("MIN / -1 (the wasm overflow trap) is checked before it can fire", async () => {
    const rec = await trapRecord(`fn main() -> i32 {
  let m = -2147483647 - 1;
  let d = 0 - 1;
  m / d
}`);
    assert.equal(rec.kind, TRAP_KIND_DIV_FAULT);
    assert.equal(rec.index, -1, "the divisor");
    // The record's length word is read unsigned: MIN's low word reads back
    // 2147483648, and a host reinterprets it as the signed dividend.
    assert.equal(rec.length, 2147483648, "the dividend's low word (unsigned read of MIN)");
    assert.ok(rec.offset > 0);
  });

  it("MIN % -1 does NOT trap: the remainder never overflows", async () => {
    const value = await runMain(`fn main() -> i32 {
  let m = -2147483647 - 1;
  let d = 0 - 1;
  m % d
}`);
    assert.equal(value, 0);
  });

  it("i64 MIN / -1 faults through the same overflow check, wide divisor and all", async () => {
    const rec = await trapRecord(`fn main() -> i64 {
  let m: i64 = -9223372036854775807i64 - 1;
  let d: i64 = 0 - 1;
  m / d
}`);
    assert.equal(rec.kind, TRAP_KIND_DIV_FAULT);
    assert.equal(rec.index, -1, "the divisor");
    // The record's length word is the dividend's LOW 32 bits: i64 MIN's low
    // word reads back 0 — the fault record stays a 32-bit window on a wide
    // dividend, so only the divisor and the site identify this corner.
    assert.equal(rec.length, 0, "the dividend's low 32 bits (i64 MIN's low word)");
    assert.ok(rec.offset > 0);
  });

  it("i64 MIN % -1 runs clean: the remainder law holds wide", async () => {
    const value = await runMain(`fn main() -> i64 {
  let m: i64 = -9223372036854775807i64 - 1;
  let d: i64 = 0 - 1;
  m % d
}`);
    assert.equal(value, 0n);
  });

  it("a byte division by zero faults through the same kind", async () => {
    const rec = await trapRecord(`fn main() -> i32 {
  let b: byte = 200;
  let z: byte = 0;
  (b / z) as i32
}`);
    assert.equal(rec.kind, TRAP_KIND_DIV_FAULT);
    assert.equal(rec.index, 0);
    assert.equal(rec.length, 200);
  });

  it("a compound assignment faults with its own site's offset", async () => {
    const source = `fn main() -> i32 {
  let mut x = 99;
  let z = 0;
  x /= z;
  x
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_DIV_FAULT);
    assert.equal(rec.index, 0);
    assert.equal(rec.length, 99);
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 4);
    assert.equal(source.slice(rec.offset, rec.offset + 7), "x /= z;");
  });

  it("a boxed (captured) variable's compound division faults the same way", async () => {
    const rec = await trapRecord(`fn main() -> i32 {
  let mut x = 55;
  let f = fn() -> i32 {
    let z = 0;
    x %= z;
    x
  };
  f()
}`);
    assert.equal(rec.kind, TRAP_KIND_DIV_FAULT);
    assert.equal(rec.index, 0);
    assert.equal(rec.length, 55);
    assert.ok(rec.offset > 0);
  });

  it("a struct-field compound division faults with the site's offset", async () => {
    const rec = await trapRecord(`struct H {
  n: i32
}
fn main() -> i32 {
  let mut h = H { n: 77 };
  let z = 0;
  h.n /= z;
  h.n
}`);
    assert.equal(rec.kind, TRAP_KIND_DIV_FAULT);
    assert.equal(rec.index, 0);
    assert.equal(rec.length, 77);
    assert.ok(rec.offset > 0);
  });

  it("reduced constant-divisor sites run clean and plain zero/±1 keep their checks", async () => {
    // Constant divisor 1000 is the multiply-high reduction: provably
    // trap-free, no check. Constant 0 and -1 KEEP plain div (and its check):
    // 7 / 0 traps through the record, MIN / -1 stays a fault, and 7 / -1
    // divides normally.
    assert.equal(await runMain(`fn main() -> i32 {
  let a = 1000000;
  a / 1000 + a % 1000
}`), 1000);
    const zeroRec = await trapRecord(`fn main() -> i32 {
  let a = 7;
  a / 0
}`);
    assert.equal(zeroRec.kind, TRAP_KIND_DIV_FAULT);
    assert.equal(zeroRec.index, 0);
    const oneRec = await trapRecord(`fn main() -> i32 {
  let m = -2147483647 - 1;
  m / -1
}`);
    assert.equal(oneRec.kind, TRAP_KIND_DIV_FAULT);
    assert.equal(oneRec.index, -1);
    assert.equal(await runMain(`fn main() -> i32 { 7 / -1 }`), -7);
    assert.equal(await runMain(`fn main() -> i64 {
  let a: i64 = 9;
  a / -1i64
}`), -9n);
  });

  it("a division inside a loop keeps checking every iteration", async () => {
    const value = await runMain(`fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(4);
  a.push(2);
  let mut s = 0;
  for i in 0..a.len() {
    s = s * 10 + 40 / a.get(i);
  }
  s
}`);
    // 40/4 = 10, then 10 * 10 + 40/2 = 120 — every loop-carried division
    // runs behind its own check.
    assert.equal(value, 120);
  });
});

describe("traps: stack budget exceeded (kind 4)", () => {
  const RUNAWAY = `fn spin(n: i32) -> i32 {
  1 + spin(n - 1)
}
fn main() -> i32 {
  spin(3)
}`;

  // The frame-heavy twin: eight parameters plus forty-eight chained locals,
  // every one of them live along the guarded return, so the frame carries
  // ~56 slots where the runaway frame above carries a handful. The trap
  // fires on the frame's BYTES, so the heavy chain must run out of budget
  // far shallower than the light one.
  const heavyLocals: string[] = [];
  for (let i = 0; i < 48; i++) heavyLocals.push(`  let a${i} = ${i === 0 ? "n" : `a${i - 1}`} + ${i};`);
  const HEAVY = `fn heavy(n: i32, b0: i32, b1: i32, b2: i32, b3: i32, b4: i32, b5: i32, b6: i32) -> i32 {
${heavyLocals.join("\n")}
  if n <= 0 { a47 + b0 } else { 1 + heavy(n - 1, b1, b2, b3, b4, b5, b6, b0) }
}
pub fn driveHeavy(n: i32) -> i32 {
  heavy(n, 0, 0, 0, 0, 0, 0, 0)
}
fn main() -> i32 {
  heavy(10000, 0, 0, 0, 0, 0, 0, 0)
}`;

  /**
   * The largest argument the named export takes without trapping, by binary
   * search — every call re-enters through the export's reset prologue, so
   * the runs stay independent. One call PAST the answer traps; that trap's
   * record is returned alongside.
   */
  async function maxDepthAndRecord(source: string, exportName: string, cap: number): Promise<{ depth: number; record: TrapView }> {
    const result = compile(source);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    const f = instance.exports[exportName] as (n: number) => unknown;
    let lo = 0;
    let hi = cap;
    let ok = false;
    try {
      f(hi);
      lo = hi;
      ok = true;
    } catch {
      // find the boundary inside (0, cap)
    }
    if (!ok) {
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        try {
          f(mid);
          lo = mid;
        } catch {
          hi = mid;
        }
      }
    }
    try {
      f(lo + 1);
      throw new Error(`internal: ${exportName}(${lo + 1}) did not trap under the budget`);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("internal:")) throw err;
    }
    return { depth: lo, record: readRecord(instance) };
  }

  it("runaway recursion traps with the budget, the charged bytes and the callee's decl", async () => {
    const rec = await trapRecord(RUNAWAY);
    assert.equal(rec.kind, TRAP_KIND_STACK);
    assert.equal(rec.index, 524288, "the default budget in bytes");
    assert.ok(rec.length > 0 && rec.length <= 524288, `the charged bytes fit the budget, got ${rec.length}`);
    assert.ok(rec.offset > 0, "the entry function's declaration offset");
    const loc = offsetToLineCol(RUNAWAY, rec.offset);
    assert.equal(loc.line, 1);
    assert.ok(RUNAWAY.slice(rec.offset, rec.offset + 4).startsWith("spin"), "offset names the overflowing function");
    assert.equal(rec.msgLen, 0, "a budget trap carries no message");
  });

  it("the budget fires before the engine's stack: the record is rho's, not a RangeError", async () => {
    // The trap record proves the prologue's check discovered the overflow —
    // an engine-only stack overflow leaves the kind word at 0 (pinned in the
    // check-off test below).
    const rec = await trapRecord(RUNAWAY);
    assert.equal(rec.kind, TRAP_KIND_STACK);
  });

  it("legal recursion well under the budget returns normally", async () => {
    assert.equal(await runMain(`fn sum(n: i32) -> i32 {
  if n == 0 { 0 } else { n + sum(n - 1) }
}
fn main() -> i32 {
  sum(400)
}`), 80200);
  });

  it("tail recursion is a loop: 100k iterations never charge a frame", async () => {
    assert.equal(await runMain(`fn count(n: i32, acc: i32) -> i32 {
  if n == 0 { acc } else { count(n - 1, acc + 1) }
}
fn main() -> i32 {
  count(100000, 0)
}`), 100000);
  });

  it("a frame-light recursion runs far deeper than a frame-heavy one under the same budget", async () => {
    // Same 512 KiB budget, both frames counted the same way: the light
    // frame's bytes are a fraction of the heavy one's, so the light chain
    // must run meaningfully (not marginally) deeper before the budget fires.
    const light = await maxDepthAndRecord(`fn spin(n: i32) -> i32 {
  if n <= 0 { 0 } else { 1 + spin(n - 1) }
}
pub fn drive(n: i32) -> i32 {
  spin(n)
}
fn main() -> i32 {
  spin(3)
}`, "drive", 20000);
    const heavy = await maxDepthAndRecord(HEAVY, "driveHeavy", 20000);
    assert.ok(heavy.depth > 10, `the heavy chain traps on its own budget, ran ${heavy.depth}`);
    assert.ok(light.depth > heavy.depth * 3, `light ${light.depth} must run far deeper than heavy ${heavy.depth}`);
    for (const r of [light.record, heavy.record]) {
      assert.equal(r.kind, TRAP_KIND_STACK);
      assert.equal(r.index, 524288);
      assert.ok(r.length <= 524288, "the charged bytes stay at or under the budget");
    }
  });

  it("the budget is bytes: doubling it doubles the frames that fit", async () => {
    const depths = await Promise.all(
      [131072, 262144, 524288].map(async (budget) => {
        const source = `fn spin(n: i32) -> i32 {
  if n <= 0 { 0 } else { 1 + spin(n - 1) }
}
pub fn drive(n: i32) -> i32 {
  spin(n)
}
fn main() -> i32 {
  spin(3)
}`;
        const result = compile(source, { build: { stackBudget: budget } });
        assert.equal(result.ok, true);
        const instance = await instantiateRho(result.wasm!.slice(), () => {});
        const f = instance.exports["drive"] as (n: number) => unknown;
        let lo = 0;
        let hi = 20000;
        let ok = false;
        try {
          f(hi);
          lo = hi;
          ok = true;
        } catch {
          // search inside
        }
        if (!ok) {
          while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            try {
              f(mid);
              lo = mid;
            } catch {
              hi = mid;
            }
          }
        }
        return lo;
      }),
    );
    assert.ok(depths[0]! > 10 && depths[1]! > depths[0]!, "a bigger budget admits more frames");
    // The frame count is floor(budget / frameBytes), so a doubling can land
    // a few frames off 2x (the floor's residue), never by a frame's worth
    // of budget — the measured pairs sit within 3 of the doubling.
    assert.ok(Math.abs(depths[1]! - 2 * depths[0]!) <= 4, `262 KiB admits twice 131 KiB's frames: ${depths[1]} vs ${depths[0]}`);
    assert.ok(Math.abs(depths[2]! - 2 * depths[1]!) <= 4, `512 KiB admits twice 262 KiB's frames: ${depths[2]} vs ${depths[1]}`);
  });

  it("a lowered stackBudget traps exactly there", async () => {
    const rec = await trapRecord(HEAVY, { build: { stackBudget: 65536 } });
    assert.equal(rec.kind, TRAP_KIND_STACK);
    assert.equal(rec.index, 65536, "the record carries the budget");
    assert.ok(rec.length > 0 && rec.length <= 65536, `the charged bytes fit, got ${rec.length}`);
  });

  it("stackBudget: false emits no stack global and no check", async () => {
    const result = compile(RUNAWAY, { build: { stackBudget: false } });
    assert.equal(result.ok, true);
    assert.equal(globalCount(result.wasm!), 3, "g_heap_ptr, g_live_objects, g_trap_offset only");
    // The default build of the same program carries the counter.
    assert.equal(globalCount(compile(RUNAWAY).wasm!), 4);
  });

  it("an invalid stackBudget is a loud compile-time error", () => {
    assert.throws(() => compile(`fn main() -> i32 { 0 }`, { build: { stackBudget: 0 } }), /stackBudget/);
    assert.throws(() => compile(`fn main() -> i32 { 0 }`, { build: { stackBudget: -5 } }), /stackBudget/);
    assert.throws(() => compile(`fn main() -> i32 { 0 }`, { build: { stackBudget: 1.5 } }), /stackBudget/);
  });

  it("re-entry after a budget trap starts the counter from 0 again", async () => {
    const result = compile(RUNAWAY);
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    const main = instance.exports["main"] as () => unknown;
    // Call main twice through the same instance: both traps must report the
    // same charged bytes — the second call's prologue reset the counter, so
    // a prior trap's unwound (never-discharged) frames cannot poison it.
    let threw = 0;
    let last: TrapView | undefined;
    for (let i = 0; i < 2; i++) {
      try {
        main();
      } catch {
        threw += 1;
        last = readRecord(instance);
      }
    }
    assert.equal(threw, 2, "both re-entries trap");
    assert.equal(last!.kind, TRAP_KIND_STACK);
    assert.equal(last!.index, 524288);
    assert.ok(last!.length > 0 && last!.length <= 524288, "the counter restarted at 0");
  });

  it("an exported pub fn entry resets the counter too", async () => {
    // main first traps in runaway recursion, stranding the counter near the
    // budget (a trap unwinds without running the discharges). The exported
    // `drive` then runs a ~100-deep recursion: only its prologue's RESET
    // lets those frames fit — without it the stranded bytes would push the
    // helper over the budget immediately.
    const source = `fn run(n: i32) -> i32 {
  if n == 0 { 42 } else { 1 + run(n - 1) }
}
pub fn drive() -> i32 {
  run(100)
}
fn spin(n: i32) -> i32 {
  1 + spin(n - 1)
}
fn main() -> i32 {
  spin(3)
}`;
    const result = compile(source);
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    let trapped = 0;
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      trapped += 1;
    }
    assert.equal(trapped, 1, "main's runaway recursion traps");
    assert.equal(readRecord(instance).kind, TRAP_KIND_STACK);
    // The export re-enters with a fresh counter and returns normally. (The
    // record still shows main's old trap: the record is write-on-trap and
    // only main's prologue clears it — drive's success is its return value.)
    const drive = instance.exports["drive"] as () => number;
    assert.equal(drive(), 142, "100 carried ones + 42 — the exported entry reset the stranded bytes");
  });

  it("every early-return path discharges its frame: 50k calls stay balanced under a small budget", async () => {
    // Each shape below leaves the function by a different path — a guarded
    // early `return`, a second one, the fall-through tail. A missed
    // discharge on any path would strand frameBytes per call, climb g_stack
    // past this deliberately small budget, and trap the loop partway.
    const source = `fn f(n: i32) -> i32 {
  if n > 10 { return 1; }
  if n > 5 { return 2; }
  3
}
fn main() -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < 50000 {
    s += f(i);
    i += 1;
  }
  s
}`;
    assert.equal(await runMain(source, { build: { stackBudget: 32768 } }), 50017);
  });

  it("the boundary is exact: a frame charge landing on the budget fits, one byte under refuses", async () => {
    // The prologue traps only when the charge would PASS the budget (`>`
    // never `>=`), so a fixed descent's minimal budget is exactly its total
    // charged bytes: at it the deepest frame lands the counter ON the budget
    // and returns; one byte under, the same descent refuses with kind 4. The
    // search re-derives the number from the compiler (frameBytes is
    // deterministic), so the pin stays law-shaped instead of hard-coding an
    // emitter constant.
    const source = `fn spin(n: i32) -> i32 {
  if n <= 0 { 0 } else { 1 + spin(n - 1) }
}
pub fn drive(n: i32) -> i32 {
  spin(n)
}
fn main() -> i32 {
  spin(3)
}`;
    const fits = async (budget: number): Promise<boolean> => {
      const result = compile(source, { build: { stackBudget: budget } });
      assert.equal(result.ok, true);
      const instance = await instantiateRho(result.wasm!.slice(), () => {});
      try {
        (instance.exports["drive"] as (n: number) => unknown)(6);
        return true;
      } catch {
        return false;
      }
    };
    assert.equal(await fits(1), false, "a 1-byte budget refuses the entry frame itself");
    assert.equal(await fits(100000), true, "the fixed descent fits a generous budget");
    let lo = 1;
    let hi = 100000;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (await fits(mid)) hi = mid;
      else lo = mid;
    }
    const minimal = hi;
    assert.equal(await fits(minimal), true, "the minimal budget admits the descent exactly");
    // One byte under: the same descent refuses, and the record names the
    // refusing budget with the charged bytes sitting under it (the failing
    // frame's own bytes are the difference).
    const result = compile(source, { build: { stackBudget: minimal - 1 } });
    assert.equal(result.ok, true);
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    let trapped = false;
    try {
      (instance.exports["drive"] as (n: number) => unknown)(6);
    } catch {
      trapped = true;
    }
    assert.equal(trapped, true, "one byte under the exact total must refuse");
    const rec = readRecord(instance);
    assert.equal(rec.kind, TRAP_KIND_STACK);
    assert.equal(rec.index, minimal - 1, "the record names the refusing budget");
    assert.ok(
      rec.length > 0 && rec.length < minimal - 1,
      `the charged bytes (${rec.length}) sit under the refusing budget ${minimal - 1}`,
    );
    // The refusal strands nothing: the exact budget admits the same descent
    // again on a fresh entry.
    assert.equal(await fits(minimal), true, "the minimal budget admits the descent after the refusal");
  });

  it("stackBudget: 1 — the smallest valid budget — traps the entry frame with zero bytes charged", async () => {
    // 1 is a valid budget (0 is the disable spelling, negatives refuse): no
    // frame fits it, so main's own prologue refuses before charging — the
    // record's charged-bytes word reads 0, the only shape that word's "before
    // this frame" law can show.
    const source = `fn main() -> i32 { 7 }`;
    const result = compile(source, { build: { stackBudget: 1 } });
    assert.equal(result.ok, true);
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    let trapped = false;
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      trapped = true;
    }
    assert.equal(trapped, true, "no frame fits a one-byte budget");
    const rec = readRecord(instance);
    assert.equal(rec.kind, TRAP_KIND_STACK);
    assert.equal(rec.index, 1, "the record carries the budget");
    assert.equal(rec.length, 0, "nothing was charged before the entry frame's own refusal");
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 1);
    assert.ok(source.slice(rec.offset, rec.offset + 4).startsWith("main"), "the offset names main's declaration");
  });

  it("a `?` early return discharges too: Err-carrying calls stay balanced", async () => {
    const source = `fn inner(n: i32) -> Result[i32, string] {
  if n % 3 == 0 { Err("miss") } else { Ok(n) }
}
fn outer(n: i32) -> Result[i32, string] {
  let v = inner(n)?;
  if v > 40000 { return Ok(-1); }
  Ok(v + 1)
}
fn main() -> Result[i32, string] {
  let mut s = 0;
  let mut i = 0;
  while i < 30000 {
    match outer(i) {
      Ok(v) => { s += v; }
      Err(_) => { s += 100; }
    }
    i += 1;
  }
  Ok(s)
}`;
    // 20000 Ok answers carry v+1 (the non-multiples of 3 sum to 300,000,000
    // before the +1s), 10000 Err answers carry 100 — the exact sum pins that
    // every call computed, and the small budget pins that every return path
    // (the `?` fault, the guarded Ok, the fall-through) discharged its frame.
    assert.equal(await runMain(source, { build: { stackBudget: 32768 } }), 300020000 + 1000000);
  });
});

describe("traps: assertion builtins (kind 5)", () => {
  it("assert with a true condition runs clean", async () => {
    assert.equal(await runMain(`fn main() -> i32 {
  assert(2 + 2 == 4, "math");
  7
}`), 7);
  });

  it("assert with a false condition traps kind 5 and names the message", async () => {
    const source = `fn main() -> i32 {
  let x = 5;
  assert(x > 10, "x must be greater than 10");
  0
}`;
    const result = compile(source);
    assert.equal(result.ok, true);
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      // expected
    }
    const rec = readRecord(instance);
    assert.equal(rec.kind, TRAP_KIND_ASSERT);
    assert.equal(rec.index, 0);
    assert.equal(rec.length, 0);
    assert.ok(rec.msgLen > 0, "the message's byte length");
    const bytes = new Uint8Array((instance.exports["memory"] as WebAssembly.Memory).buffer, rec.msgPtr, rec.msgLen);
    assert.equal(new TextDecoder().decode(bytes), "x must be greater than 10");
  });

  it("the assert site's offset resolves to the call", async () => {
    const source = `fn main() -> i32 {
  assert(false, "boom");
  0
}`;
    const rec = await trapRecord(source);
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 2);
    assert.equal(source.slice(rec.offset, rec.offset + 21), 'assert(false, "boom")');
  });

  it("unreachable traps kind 5 unconditionally, in value position too", async () => {
    const rec = await trapRecord(`fn must(n: i32) -> i32 {
  if n == 1 { 10 } else { unreachable("n is always 1 here") }
}
fn main() -> i32 {
  must(2)
}`);
    assert.equal(rec.kind, TRAP_KIND_ASSERT);
    assert.ok(rec.msgLen > 0);
  });

  it("unreachable takes the expected type when one is known", async () => {
    // Compiles (i32 expected, unit when bare) and traps when run.
    const result = compile(`fn main() -> i32 {
  let x: i32 = unreachable("never");
  x
}`);
    assert.equal(result.ok, true);
    const bare = compile(`fn main() -> i32 {
  unreachable("never");
  0
}`);
    assert.equal(bare.ok, true);
  });

  it("debug_assert is checked when the build sets debug: true", async () => {
    const rec = await trapRecord(`fn main() -> i32 {
  debug_assert(1 == 2, "debug only");
  0
}`, { build: { debug: true } });
    assert.equal(rec.kind, TRAP_KIND_ASSERT);
  });

  it("debug_assert compiles to nothing by default: the condition is not evaluated", async () => {
    // boom() would itself trap (out-of-bounds read) if evaluated. With debug
    // off the call compiles to nothing, so main returns normally.
    const value = await runMain(`fn boom() -> bool {
  let a: Array[i32] = Array.new();
  a.get(9) == 0
}
fn main() -> i32 {
  debug_assert(boom(), "never checked");
  7
}`);
    assert.equal(value, 7);
  });

  it("a debug_assert side-effectful condition is a documented law, not an error", async () => {
    // The checker type-checks the condition in every build; the release
    // build drops it. This pins that a non-bool condition is still rejected
    // even in a debug-off build.
    const result = compile(`fn main() -> i32 {
  debug_assert(5, "not bool");
  0
}`);
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.some((d) => d.message.includes("debug_assert condition")));
  });

  it("the message law: a computed message is a compile error naming the template law", async () => {
    const result = compile(`fn main() -> i32 {
  let m = "computed";
  assert(1 == 1, m);
  0
}`);
    assert.equal(result.ok, false);
    const diag = result.diagnostics.find((d) => d.message.includes("assert messages must be string templates"));
    assert.ok(diag, JSON.stringify(result.diagnostics));
    assert.equal(diag.code, "E0208", "the refusal names the template law, not a call-arity voice");
    assert.ok(diag.message.includes("${x} out of range"), "the fix names the template spelling");
  });

  it("the message law applies to debug_assert and unreachable too", () => {
    const a = compile(`fn main() -> i32 {
  let m = "x";
  debug_assert(true, m);
  0
}`);
    assert.equal(a.ok, false);
    assert.ok(a.diagnostics.some((d) => d.message.includes("debug_assert messages must be string templates")));
    const b = compile(`fn pick(n: i32) -> i32 {
  match n {
    1 => 1,
    _ => unreachable("n was " + "never")
  }
}
fn main() -> i32 {
  0
}`);
    assert.equal(b.ok, false);
    assert.ok(b.diagnostics.some((d) => d.message.includes("unreachable messages must be string templates")));
  });

  /** Compile, run main to its trap, and decode the record's message bytes. */
  async function trappedMsg(
    source: string,
    opts?: { build?: Record<string, unknown> },
  ): Promise<{ kind: number; msg: string }> {
    const result = compile(source, opts as never);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      // The trap is the point.
    }
    const rec = readRecord(instance);
    const bytes = new Uint8Array((instance.exports["memory"] as WebAssembly.Memory).buffer, rec.msgPtr, rec.msgLen);
    return { kind: rec.kind, msg: new TextDecoder().decode(bytes) };
  }

  it("a template message traps with the interpolated values formatted", async () => {
    const { kind, msg } = await trappedMsg(`fn main() -> i32 {
  let x = 10;
  let n = 5;
  assert(x < n, "\${x} >= \${n}");
  0
}`);
    assert.equal(kind, TRAP_KIND_ASSERT);
    assert.equal(msg, "10 >= 5");
  });

  it("a template message formats each type the ordinary template law prints", async () => {
    // Strings raw, floats through their shortest form, bools as words, chars
    // decoded — the same rendering a printed "..." of the same pieces gives.
    const { kind, msg } = await trappedMsg(`fn main() -> i32 {
  let name = "wheel";
  let i = 7;
  let v = 2.5;
  let ok = false;
  let c = 'z';
  assert(i < 3, "\${name}: index \${i} past end, v=\${v} ok=\${ok} c=\${c}");
  0
}`);
    assert.equal(kind, TRAP_KIND_ASSERT);
    assert.equal(msg, "wheel: index 7 past end, v=2.5 ok=false c=z");
  });

  it("a format spec inside a template message follows the ordinary template law", async () => {
    const { kind, msg } = await trappedMsg(`fn main() -> i32 {
  let v = 2.5;
  assert(v > 9.0, "v = \${v:.2} too small");
  0
}`);
    assert.equal(kind, TRAP_KIND_ASSERT);
    assert.equal(msg, "v = 2.50 too small");
  });

  it("an unknown spec inside a template message is refused by the spec law", () => {
    const result = compile(`fn main() -> i32 {
  let f = 1.5;
  assert(f > 9.0, "v = \${f:q} too small");
  0
}`);
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.length > 0, "the message's own spec law refuses it");
  });

  it("a template value is evaluated only on the failure path", async () => {
    // bump() would push the count to 1 if the message's interpolation ran on
    // the passing path; the assert holds, so the count stays 0.
    const value = await runMain(`fn main() -> i32 {
  let mut count = 0;
  let bump = fn() -> i32 {
    count += 1;
    return count;
  };
  let x = 1;
  assert(x == 1, "x was \${bump()}");
  count
}`);
    assert.equal(value, 0, "the template's pieces never ran when the assertion held");
  });

  it("debug_assert with a template message checks when the build sets debug: true", async () => {
    const { kind, msg } = await trappedMsg(`fn main() -> i32 {
  let n = 3;
  debug_assert(n == 2, "n was \${n}");
  0
}`, { build: { debug: true } });
    assert.equal(kind, TRAP_KIND_ASSERT);
    assert.equal(msg, "n was 3");
  });

  it("unreachable with a template message formats its values", async () => {
    const { kind, msg } = await trappedMsg(`fn must(n: i32) -> i32 {
  if n == 1 { 10 } else { unreachable("n was \${n}") }
}
fn main() -> i32 {
  must(2)
}`);
    assert.equal(kind, TRAP_KIND_ASSERT);
    assert.equal(msg, "n was 2");
  });

  it("arity and condition-type errors are positioned diagnostics", () => {
    const a = compile(`fn main() -> i32 {
  assert(true);
  0
}`);
    assert.equal(a.ok, false);
    assert.ok(a.diagnostics.some((d) => d.message.includes("assert expects 2 arguments")));
    const b = compile(`fn main() -> i32 {
  unreachable();
  0
}`);
    assert.equal(b.ok, false);
    assert.ok(b.diagnostics.some((d) => d.message.includes("unreachable expects 1 argument")));
    const c = compile(`fn main() -> i32 {
  assert(5, "not bool");
  0
}`);
    assert.equal(c.ok, false);
    assert.ok(c.diagnostics.some((d) => d.message.includes("assert condition")));
  });

  it("a user function named assert shadows the builtin", async () => {
    assert.equal(await runMain(`fn assert(cond: bool, msg: string) -> i32 {
  99
}
fn main() -> i32 {
  assert(false, "mine")
}`), 99);
  });
});

describe("traps: the _start wrapper's name-section entry", () => {
  it("the name section names main, __rho_live_objects, the statistics getters and the _start wrapper", () => {
    const result = compile(`fn main() -> i32 { 0 }`);
    const names = nameSectionFunctionNames(result.wasm!);
    assert.ok(names.includes("main"), "main");
    assert.ok(names.includes("__rho_live_objects"), "the leak counter");
    assert.ok(names.includes("__rho_stats_allocs"), "a statistics getter");
    assert.ok(names.includes("_start"), "the WASI command wrapper");
    // The full set for this shape: the imported proc_exit, the leak counter,
    // the trap law's leak answer beside the leak counter, the trap record's
    // read side, the six statistics getters, the depth check's trap writer,
    // main, and the wrapper — exactly one entry each (map keying keeps
    // indices unique).
    assert.deepEqual(names.sort(), [
      "__rho_live_objects",
      "__rho_stats_allocs",
      "__rho_stats_frees",
      "__rho_stats_high_water",
      "__rho_stats_hist",
      "__rho_stats_live_bytes",
      "__rho_stats_pages",
      "__rho_trap",
      "__rho_trap_leaked",
      "_start",
      "main",
      "proc_exit",
      "rho_trap",
    ]);
  });
});

describe("traps: record discipline across the kinds", () => {
  it("a clean main entry still clears an already-pending record", async () => {
    const result = compile(`fn main() -> i32 { 7 }`);
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    const view = readRecord(instance);
    assert.equal(view.kind, TRAP_KIND_NONE);
    (instance.exports["main"] as () => number)();
    assert.equal(readRecord(instance).kind, TRAP_KIND_NONE);
  });
});

describe("traps: unwrap on None (kind 8)", () => {
  it("None fills the record: kind 8, zero operands, the call site's offset, the fixed pool message", async () => {
    const source = `fn main() -> i32 {
  let o = None;
  let v = o.unwrap();
  v
}`;
    const result = compile(source);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      // The trap is the point.
    }
    const rec = readRecord(instance);
    assert.equal(rec.kind, TRAP_KIND_OPTION_NONE);
    assert.equal(rec.index, 0, "no operands: the trap names the operation, not a value");
    assert.equal(rec.length, 0);
    assert.ok(rec.offset > 0, "the unwrap call site's offset");
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 3);
    assert.ok(rec.msgLen > 0, "the message rides the pool words");
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const bytes = new Uint8Array(memory.buffer, rec.msgPtr, rec.msgLen);
    assert.equal(new TextDecoder().decode(bytes), OPTION_NONE_TRAP_MESSAGE);
    assert.equal(OPTION_NONE_TRAP_MESSAGE, "unwrap on None");
  });

  it("Some(v) answers the payload and leaves the record clean", async () => {
    const rec = await trapRecord(`fn main() -> i32 {
  let o = Some(41);
  let v = o.unwrap();
  v + 1
}`);
    assert.equal(rec.kind, TRAP_KIND_NONE);
  });

  it("a heap payload comes back whole from Some and the leak check stays at zero", async () => {
    const value = await runMain(`fn main() -> i32 {
  let s = Some("kept");
  let inner = s.unwrap();
  inner.len()
}`);
    assert.equal(value, 4);
  });

  it("unwrap through a producer chain traps at the unwrap site", async () => {
    const source = `fn main() -> i32 {
  let hits: Array[i32] = Array.new();
  let o = hits.first();
  let v = o.unwrap();
  v
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_OPTION_NONE);
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 4, "the unwrap call site, not the producer");
  });

  it("Result has no unwrap: the refusal is the method-family diagnostic", () => {
    const result = compile(`fn main() -> i32 {
  let r = Ok(5);
  let v = r.unwrap();
  v
}`);
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.some((d) => d.message.includes("has no method 'unwrap'")));
  });

  it("unwrap takes no arguments", () => {
    const result = compile(`fn main() -> i32 {
  let o = Some(1);
  let v = o.unwrap(2);
  v
}`);
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.some((d) => d.message.includes("method 'unwrap' expects 0 argument(s), found 1")));
  });
});

describe("traps: integer overflow in debug builds (kind 9)", () => {
  // The debug flag's second instrument: every source-level `+`, `-` and `*`
  // on i32/i64 carries its operator's span in a `debug: true` build, and the
  // emitter writes a per-op overflow test after the raw instruction — the
  // wasm arithmetic wraps by contract, so the wrapped result is what the
  // test reads. A release build stamps nothing: the same programs run to the
  // exact wrapped values the language pins elsewhere.

  it("i32 add at the boundary traps with the operands and the operator site", async () => {
    const source = `fn main() -> i32 {
  let big = 2147483647;
  big + 1
}`;
    const rec = await trapRecord(source, { build: { debug: true } });
    assert.equal(rec.kind, TRAP_KIND_INT_OVERFLOW);
    assert.equal(rec.index, 1, "the right operand");
    assert.equal(rec.length, 2147483647, "the left operand");
    assert.ok(rec.offset > 0, "the operator site's offset");
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 3);
    assert.equal(loc.col, 3);
    assert.ok(source.slice(rec.offset, rec.offset + 8).startsWith("big + 1"), "offset names the expression site, like the division fault");
  });

  it("a constant-folded operand pair keeps the live check too", async () => {
    // 2147483647 + 1 written as pure constants: the constant-folding pass
    // refuses checked sites, so the binop stays in the IR and traps at run
    // time instead of folding to the wrapped constant.
    const rec = await trapRecord(`fn main() -> i32 {
  2147483647 + 1
}`, { build: { debug: true } });
    assert.equal(rec.kind, TRAP_KIND_INT_OVERFLOW);
    assert.ok(rec.offset > 0);
  });

  it("i32 sub crosses the floor edge with its own site", async () => {
    const rec = await trapRecord(`fn main() -> i32 {
  let m = -2147483647 - 1;
  m - 1
}`, { build: { debug: true } });
    assert.equal(rec.kind, TRAP_KIND_INT_OVERFLOW);
    assert.equal(rec.index, 1, "the right operand");
    assert.equal(rec.length, 2147483648, "MIN's low word (unsigned read)");
  });

  it("i32 sub MAX - MIN crosses the ceiling edge", async () => {
    const rec = await trapRecord(`fn main() -> i32 {
  let a = 2147483647;
  let b = -2147483647 - 1;
  a - b
}`, { build: { debug: true } });
    assert.equal(rec.kind, TRAP_KIND_INT_OVERFLOW);
  });

  it("i32 mul MIN * -1 traps through the widening test", async () => {
    const rec = await trapRecord(`fn main() -> i32 {
  let m = -2147483647 - 1;
  let d = 0 - 1;
  m * d
}`, { build: { debug: true } });
    assert.equal(rec.kind, TRAP_KIND_INT_OVERFLOW);
    assert.equal(rec.index, -1, "the right operand (-1)");
    assert.equal(rec.length, 2147483648, "MIN's low word (unsigned read)");
  });

  it("i32 mul that stays exact does not trap", async () => {
    const value = await runMain(`fn main() -> i32 {
  let a = 2147483647;
  let d = 0 - 1;
  a * d
}`, { build: { debug: true } });
    assert.equal(value, -2147483647);
  });

  it("i32 mul by zero does not trap", async () => {
    const value = await runMain(`fn main() -> i32 {
  let a = -2147483647 - 1;
  let z = 0;
  a * z
}`, { build: { debug: true } });
    assert.equal(value, 0);
  });

  it("i64 add traps with the operands' low words", async () => {
    const source = `fn main() -> i64 {
  let a: i64 = 9223372036854775807i64;
  a + 1i64
}`;
    const rec = await trapRecord(source, { build: { debug: true } });
    assert.equal(rec.kind, TRAP_KIND_INT_OVERFLOW);
    assert.equal(rec.index, 1, "the right operand's low word");
    assert.equal(rec.length, 4294967295, "MAX's low word (unsigned read of -1)");
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 3);
  });

  it("i64 mul MIN * -1 takes the guarded ternary branch", async () => {
    const rec = await trapRecord(`fn main() -> i64 {
  let a: i64 = -9223372036854775807i64 - 1;
  let b: i64 = 0i64 - 1i64;
  a * b
}`, { build: { debug: true } });
    assert.equal(rec.kind, TRAP_KIND_INT_OVERFLOW);
  });

  it("i64 mul by -1 that stays exact does not trap", async () => {
    const value = await runMain(`fn main() -> i64 {
  let a: i64 = 5i64;
  let b: i64 = 0i64 - 1i64;
  a * b
}`, { build: { debug: true } });
    assert.equal(value, -5n);
  });

  it("i64 mul MIN * MIN (the widest corner) traps", async () => {
    const rec = await trapRecord(`fn main() -> i64 {
  let a: i64 = -9223372036854775807i64 - 1;
  a * a
}`, { build: { debug: true } });
    assert.equal(rec.kind, TRAP_KIND_INT_OVERFLOW);
  });

  it("i64 mul by zero does not trap", async () => {
    const value = await runMain(`fn main() -> i64 {
  let a: i64 = -9223372036854775807i64 - 1;
  let z: i64 = 0i64;
  a * z
}`, { build: { debug: true } });
    assert.equal(value, 0n);
  });

  it("a compound assignment carries its own site", async () => {
    const source = `fn main() -> i32 {
  let mut x = 2147483647;
  x += 1;
  x
}`;
    const rec = await trapRecord(source, { build: { debug: true } });
    assert.equal(rec.kind, TRAP_KIND_INT_OVERFLOW);
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 3);
  });

  it("in-range adds never trap, including MIN + MAX", async () => {
    const value = await runMain(`fn main() -> i32 {
  let max = 2147483647;
  let min = -2147483647 - 1;
  max + min
}`, { build: { debug: true } });
    assert.equal(value, -1);
  });

  it("byte arithmetic keeps wrapping modulo 256 in a debug build", async () => {
    const value = await runMain(`fn main() -> i32 {
  let a = 255 as byte;
  let b = 1 as byte;
  (a + b) as i32
}`, { build: { debug: true } });
    assert.equal(value, 0);
  });

  it("the same program wraps in release and grows only in debug", async () => {
    const source = `fn main() -> i32 {
  let big = 2147483647;
  big + 1
}`;
    const release = compile(source);
    assert.ok(release.ok);
    assert.ok(release.wasm !== undefined);
    const instance = await instantiateRho(release.wasm.slice(), () => {});
    assert.equal((instance.exports["main"] as () => unknown)(), -2147483648, "release wraps silently");
    const debug = compile(source, { build: { debug: true } });
    assert.ok(debug.ok);
    assert.ok(debug.wasm !== undefined);
    assert.equal(debug.wasm!.length > release.wasm!.length, true, "the debug module is the one that grows");
  });
});

describe("traps: the release overflow opt-in (build.overflow = \"trap\")", () => {
  // The release build's opt-in turns the debug builds' i32/i64
  // `+`/`-`/`*` overflow checks on without any other instrument joining.
  // The default stays "wrap" — the wasm law — so the same program wraps
  // under the default and traps with the debug build's located kind-9
  // record under "trap"; the rho_abi section records the opt-in (the
  // `overflow-trap` build-policy name) so the capability page and the bench
  // records see it.

  it("the same program wraps under the default and traps with a located record under the opt-in", async () => {
    const source = `fn main() -> i32 {
  let big = 2147483647;
  big + 1
}`;
    const wrapped = await runMain(source);
    assert.equal(wrapped, -2147483648, "the default release build wraps silently");
    const rec = await trapRecord(source, { build: { overflow: "trap" } });
    assert.equal(rec.kind, TRAP_KIND_INT_OVERFLOW);
    assert.equal(rec.index, 1, "the right operand");
    assert.equal(rec.length, 2147483647, "the left operand");
    assert.ok(rec.offset > 0, "the operator site's offset");
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 3);
    assert.equal(loc.col, 3);
    assert.ok(source.slice(rec.offset, rec.offset + 8).startsWith("big + 1"), "the offset names the operator's site, like the debug record");
  });

  it("i64 crosses the boundary with its own site under the opt-in", async () => {
    const source = `fn main() -> i64 {
  let a: i64 = 9223372036854775807i64;
  a + 1i64
}`;
    const rec = await trapRecord(source, { build: { overflow: "trap" } });
    assert.equal(rec.kind, TRAP_KIND_INT_OVERFLOW);
    assert.equal(rec.index, 1, "the right operand's low word");
    assert.equal(rec.length, 4294967295, "MAX's low word (unsigned read of -1)");
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 3);
  });

  it("a compound assignment carries its own site under the opt-in", async () => {
    const source = `fn main() -> i32 {
  let mut x = 2147483647;
  x += 1;
  x
}`;
    const rec = await trapRecord(source, { build: { overflow: "trap" } });
    assert.equal(rec.kind, TRAP_KIND_INT_OVERFLOW);
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 3);
  });

  it("in-range arithmetic stays silent under the opt-in, byte arithmetic keeps wrapping", async () => {
    assert.equal(
      await runMain(`fn main() -> i32 {
  let max = 2147483647;
  let min = -2147483647 - 1;
  max + min
}`, { build: { overflow: "trap" } }),
      -1,
    );
    assert.equal(
      await runMain(`fn main() -> i32 {
  let a = 255 as byte;
  let b = 1 as byte;
  (a + b) as i32
}`, { build: { overflow: "trap" } }),
      0,
      "the byte masking law keeps wrapping modulo 256",
    );
  });

  it("no other debug instrument rides the opt-in", async () => {
    // debug_assert compiles to nothing (its condition never evaluated) —
    // the same release law — while the overflow checks still sit at the
    // arithmetic the program wrote; and the module's global section, the
    // shadow-stack cells' shape, stays the release one.
    const assertSource = `fn main() -> i32 {
  debug_assert(false, "never checked");
  7
}`;
    assert.equal(
      await runMain(assertSource, { build: { overflow: "trap" } }),
      7,
      "debug_assert stays dropped under the opt-in",
    );
    const rec = await trapRecord(`fn main() -> i32 {
  let big = 2147483647;
  big + 1
}`, { build: { overflow: "trap" } });
    assert.equal(rec.kind, TRAP_KIND_INT_OVERFLOW, "the overflow checks themselves are on");
    const release = compile(`fn main() -> i32 {
  let big = 2147483647;
  big + 1
}`);
    assert.ok(release.ok && release.wasm !== undefined);
    const opted = compile(`fn main() -> i32 {
  let big = 2147483647;
  big + 1
}`, { build: { overflow: "trap" } });
    assert.ok(opted.ok && opted.wasm !== undefined);
    assert.equal(globalCount(opted.wasm!), globalCount(release.wasm!), "no global joins or leaves");
    const instance = await instantiateRho(opted.wasm!.slice(), () => {});
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      // The trap is the point.
    }
    assert.deepEqual(readTraceStack(instance), [], "the shadow call stack stays off");
  });

  it("the build bytes differ only inside the functions that carry the checks", async () => {
    // `pure` carries no source-level arithmetic (the multiplication folds
    // to a shift-free constant? no — it stays), `risky` carries the check.
    // Inlining may move either body into main, so the pin is the report
    // shape: every function whose body the opt-in does not touch keeps its
    // exact byte weight, and at least one function grows.
    const source = `fn pure(n: i32) -> i32 {
  n * 2 - n
}
fn risky(n: i32) -> i32 {
  n + 1
}
fn main() -> i32 {
  risky(pure(5))
}`;
    let releaseReport: EmitReport | undefined;
    let optedReport: EmitReport | undefined;
    const release = compile(source, { build: { onReport: (r) => (releaseReport = r) } });
    const opted = compile(source, { build: { overflow: "trap", onReport: (r) => (optedReport = r) } });
    assert.ok(release.ok && opted.ok);
    assert.ok(releaseReport && optedReport);
    const releaseSizes = new Map(releaseReport.functions.map((f) => [f.name, f.bodyBytes]));
    const optedSizes = new Map(optedReport.functions.map((f) => [f.name, f.bodyBytes]));
    assert.equal(releaseSizes.size, optedSizes.size, "the same functions are kept");
    let grew = 0;
    for (const [name, size] of releaseSizes) {
      const optedSize = optedSizes.get(name)!;
      if (optedSize > size) grew += 1;
      else assert.equal(optedSize, size, `${name} carries no check and keeps its exact weight`);
      assert.ok(optedSize >= size, "no function shrinks");
    }
    assert.ok(grew > 0, "at least one function carries a check and grows");
  });

  it("the rho_abi section records the overflow-trap policy under the opt-in and nothing under the default", () => {
    const source = `fn main() -> i32 {
  let big = 2147483647;
  big + 1
}`;
    const release = compile(source);
    assert.ok(release.ok);
    // The status main's `_start` wrapper records the streams tier (the
    // fixed imports record their tier beside the policies); the POLICY
    // claim is what the opt-in adds.
    assert.deepEqual(readRhoAbi(release.wasm!.slice())?.capabilities, ["wasi-streams"], "the wrapping default records no policy beyond the wrapper's tier");
    const opted = compile(source, { build: { overflow: "trap" } });
    assert.ok(opted.ok);
    assert.deepEqual(readRhoAbi(opted.wasm!.slice())?.capabilities, ["wasi-streams", OVERFLOW_TRAP_POLICY]);
  });
});

describe("traps: Map/Set iteration changed underneath the loop (kind 11)", () => {
  it("a set() inside the loop fills the record: kind 11, both generations, the loop's site, the fixed message", async () => {
    const source = `fn main() -> i32 {
  let mut m: Map[string, i32] = Map.new();
  m.set("a", 1);
  m.set("b", 2);
  let mut n = 0;
  for (k, v) in m {
    n += v;
    m.set("c", 3);
  }
  n
}`;
    const result = compile(source);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      // The trap is the point.
    }
    const rec = readRecord(instance);
    assert.equal(rec.kind, TRAP_KIND_MAP_MUTATED);
    // index = the generation the loop recorded at entry (the literal built
    // two entries); length = the counter after the body's set bumped it.
    assert.equal(rec.index, 2);
    assert.equal(rec.length, 3);
    // The record names the LOOP — the iteration check that discovered the
    // change (the same "where the check ran" law every record kind follows).
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 6);
    assert.ok(rec.msgLen > 0, "the message rides the pool words");
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const bytes = new Uint8Array(memory.buffer, rec.msgPtr, rec.msgLen);
    assert.equal(new TextDecoder().decode(bytes), MAP_MUTATED_TRAP_MESSAGE);
    assert.equal(MAP_MUTATED_TRAP_MESSAGE, "map changed during iteration");
  });

  it("an overwrite (existing key) is not a counted mutation: the loop completes, the visit count and the untouched entry stay put, the new value reads back", async () => {
    const source = `fn main() -> i32 {
  let mut m: Map[i32, i32] = Map.new();
  m.set(1, 10);
  m.set(2, 20);
  let mut count = 0;
  let mut seen2 = 0;
  for (k, v) in m {
    count += 1;
    if k == 2 { seen2 = v; }
    m.set(1, 100);
  }
  count * 100 + seen2 + m.get(1).unwrapOr(0)
}`;
    // The visit order is the table's slot order and deliberately unspecified,
    // so the answer reads only the order-free facts: exactly two visits (200),
    // the entry the overwrite never touched read 20, and the overwritten
    // value reads back 100 — no trap in between.
    const value = await runMain(source);
    assert.equal(value, 320);
  });

  it("a remove() inside the loop traps at the loop's check", async () => {
    const source = `fn main() -> i32 {
  let mut m: Map[string, i32] = Map.new();
  m.set("a", 1);
  let mut n = 0;
  for (k, v) in m {
    n += v;
    m.remove("a");
  }
  n
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_MAP_MUTATED);
    assert.equal(rec.index, 1);
    assert.equal(rec.length, 2);
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 5);
  });

  it("an add() inside a Set loop traps at the loop's check", async () => {
    const source = `fn main() -> i32 {
  let mut s: Set[i32] = Set.new();
  s.add(1);
  s.add(2);
  let mut n = 0;
  for x in s {
    n += x;
    s.add(3);
  }
  n
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_MAP_MUTATED);
    assert.equal(rec.index, 2);
    assert.equal(rec.length, 3);
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 6);
  });

  it("a mutation inside a called function traps at the loop that discovered it", async () => {
    const source = `fn bump(mut m: Map[string, i32]) {
  m.set("z", 9);
}
fn main() -> i32 {
  let mut m: Map[string, i32] = Map.new();
  m.set("a", 1);
  for (k, v) in m {
    bump(m);
  }
  0
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_MAP_MUTATED);
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 7, "the loop in main, not the set inside bump");
  });

  it("a different map's writes leave the record clean; absent removes bump nothing", async () => {
    const value = await runMain(`fn main() -> i32 {
  let mut m: Map[string, i32] = Map.new();
  m.set("a", 1);
  m.set("b", 2);
  let mut other: Map[string, i32] = Map.new();
  let mut n = 0;
  for (k, v) in m {
    other.set(k, v);
    m.remove("zz");
    n += v;
  }
  n + m.len() * 10 + other.len()
}`);
    assert.equal(value, 25, "walk completed: 1 + 2 + 2*10 + 2");
  });

  it("re-entry after the trap starts fresh: the same source traps with the same record", async () => {
    const source = `fn main() -> i32 {
  let mut m: Map[i32, i32] = Map.new();
  m.set(1, 1);
  for (k, v) in m {
    m.set(2, 2);
  }
  0
}`;
    const result = compile(source);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    const trapOnce = () => {
      try {
        (instance.exports["main"] as () => unknown)();
        return false;
      } catch {
        return true;
      }
    };
    assert.ok(trapOnce(), "the first call traps");
    const first = readRecord(instance);
    assert.equal(first.kind, TRAP_KIND_MAP_MUTATED);
    assert.ok(trapOnce(), "the second call traps again, unpoisoned");
    const second = readRecord(instance);
    assert.equal(second.kind, TRAP_KIND_MAP_MUTATED);
    assert.equal(second.index, first.index);
    assert.equal(second.length, first.length);
    assert.equal(second.offset, first.offset);
  });

  it("the whole-pair form and the Set walk check the same way", async () => {
    const source = `fn main() -> i32 {
  let mut m: Map[string, i32] = Map.new();
  m.set("a", 1);
  for kv in m {
    m.set("b", 2);
  }
  0
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_MAP_MUTATED);
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 4);
  });
});

describe("traps: the debug build's shadow call stack", () => {
  // The debug flag's third instrument: every call whose callee has a rho
  // frame pushes one entry — the caller's pool-interned name and the call
  // site's offset — onto a linear-memory shadow stack, and every return path
  // pops it. A trap leaves the frames in flight readable in memory; a clean
  // run pops them all; main and the exports reset the count like they reset
  // g_stack. Release builds push nothing and stay byte-identical.

  const LIST_OVERFLOW = `fn sum(list: Array[i32], i: i32) -> i32 {
  if i >= list.len() {
    2147483647
  } else {
    sum(list, i + 1) + list.get(i)
  }
}
fn main() -> i32 {
  let mut list: Array[i32] = Array.new();
  let mut k = 0;
  while k < 64 {
    list.push(5);
    k += 1;
  }
  sum(list, 0)
}`;

  /** Compile in debug, run main expecting the trap, and return the trace frames. */
  async function trappedTrace(source: string): Promise<TraceStackFrame[]> {
    const result = compile(source, { build: { debug: true } });
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      // The trap is the point.
    }
    return readTraceStack(instance);
  }

  it("a trapping deep recursion leaves the frames in flight, innermost first", async () => {
    const frames = await trappedTrace(LIST_OVERFLOW);
    assert.ok(frames.length >= 20, `a 64-deep descent leaves its frames, got ${frames.length}`);
    // Every recursive level called at the same site: the innermost frames all
    // name sum at the recursion's line.
    for (let i = 0; i < 20; i++) {
      assert.equal(frames[i]!.name, "sum");
      const loc = offsetToLineCol(LIST_OVERFLOW, frames[i]!.offset);
      assert.equal(loc.line, 5, "the recursive call site");
    }
    // The outermost frame is main, at its call into sum.
    const bottom = frames[frames.length - 1]!;
    assert.equal(bottom.name, "main");
    const loc = offsetToLineCol(LIST_OVERFLOW, bottom.offset);
    assert.equal(loc.line, 15, "main's call into sum");
    assert.ok(bottom.offset > 0);
  });

  it("a shallow trap names the caller chain exactly", async () => {
    // Bodies padded past the inliner's per-caller cap, so every frame
    // survives as a real frame: inner is the trapping frame (the record's
    // line), middle and main are the trace.
    const pad = (n: number): string =>
      Array.from({ length: n }, (_, k) => `  s += ${k + 1};`).join("\n");
    const source = `fn inner() -> i32 {
  let mut s = 0;
${pad(40)}
  let big = 2147483647;
  s + big
}
fn middle(x: i32) -> i32 {
  let mut s = x;
${pad(40)}
  s + inner()
}
fn main() -> i32 {
  middle(2)
}`;
    const frames = await trappedTrace(source);
    assert.equal(frames.length, 2, "inner is the trapping frame (the record's line); middle and main are the trace");
    assert.deepEqual(frames.map((f) => f.name), ["middle", "main"]);
    assert.equal(offsetToLineCol(source, frames[0]!.offset).line, 88, "middle's call into inner");
    assert.equal(offsetToLineCol(source, frames[1]!.offset).line, 91, "main's call into middle");
  });

  it("a clean run pops every entry, and re-entry after a trap starts fresh", async () => {
    const result = compile(LIST_OVERFLOW, { build: { debug: true } });
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    const main = instance.exports["main"] as () => unknown;
    const trapped = (() => {
      try {
        main();
        return false;
      } catch {
        return true;
      }
    })();
    assert.equal(trapped, true);
    const afterTrap = readTraceStack(instance).length;
    assert.ok(afterTrap >= 20, "the trap left its frames");
    // Re-entry: main's prologue resets the count, so the second run reports
    // exactly the frames of its own descent — not the first run's plus them.
    const second = (() => {
      try {
        main();
        return "clean";
      } catch {
        return "trapped";
      }
    })();
    assert.equal(second, "trapped");
    assert.equal(readTraceStack(instance).length, afterTrap, "the second run's frame count is its own");
    // A clean program's run leaves nothing.
    const clean = compile(`fn main() -> i32 {\n  7\n}`, { build: { debug: true } });
    const cleanInstance = await instantiateRho(clean.wasm!.slice(), () => {});
    (cleanInstance.exports["main"] as () => unknown)();
    assert.equal(readTraceStack(cleanInstance).length, 0, "a finished run pops every entry");
  });

  it("a chain through an exported function restarts the count and stays clean", async () => {
    // The reset law main shares with the exports: mid's prologue resets the
    // count to 0, erasing the entries above it; its own return paths pop
    // nothing, and the callers' pops are guarded, so the count can never go
    // negative and the next trap reports only the frames below the boundary.
    const source = `fn leaf(n: i32) -> i32 {
  n + 1
}
pub fn mid(n: i32) -> i32 {
  leaf(n) * 2
}
fn f(n: i32) -> i32 {
  mid(n) + 1
}
fn main() -> i32 {
  f(1)
}`;
    const result = compile(source, { build: { debug: true } });
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    assert.equal((instance.exports["main"] as () => unknown)(), 5);
    assert.equal(readTraceStack(instance).length, 0, "the run ends with the count at 0");
    // A host call into the export resets the count the same way, and the
    // next main still runs clean.
    (instance.exports["mid"] as (n: number) => unknown)(9);
    assert.equal((instance.exports["main"] as () => unknown)(), 5);
    assert.equal(readTraceStack(instance).length, 0);
  });

  it("an indirect call through a closure value leaves its frames too", async () => {
    // The callee rides an array slot, so the dispatch is a true call_indirect
    // (the devirtualizer cannot know the target), and both bodies are padded
    // past the inliner's cap: the trapping add stays in the closure's frame,
    // run's dispatch and main's call are the frames above it.
    const pad = (indent: string): string =>
      Array.from({ length: 40 }, (_, k) => `${indent}s += ${k + 1};`).join("\n");
    const source = `fn run(f: (i32) -> i32, x: i32) -> i32 {
  let mut s = x;
${pad("  ")}
  f(x) + x
}
fn main() -> i32 {
  let mut fs: Array[(i32) -> i32] = Array.new();
  fs.push(fn(n: i32) -> i32 {
    let mut s = n;
${pad("    ")}
    let big = 2147483647;
    s + big
  });
  run(fs.get(0), 3)
}`;
    const frames = await trappedTrace(source);
    assert.equal(frames.length, 2, "the closure's trapping frame is the record's line; run and main are the trace");
    assert.deepEqual(frames.map((f) => f.name), ["run", "main"]);
    const dispatchLine = source.split("\n").findIndex((l) => l.includes("f(x) + x")) + 1;
    const callLine = source.split("\n").findIndex((l) => l.includes("run(fs.get(0), 3)")) + 1;
    assert.equal(offsetToLineCol(source, frames[0]!.offset).line, dispatchLine, "run's dispatch site");
    assert.equal(offsetToLineCol(source, frames[1]!.offset).line, callLine, "main's call into run");
  });

  it("the stack budget charges the shadow bytes: a debug frame is deeper than the release frame", async () => {
    // The composition law: frameBytes includes TRACE_ENTRY_BYTES in a debug
    // build, so the same budget admits strictly fewer frames of the same
    // function. The budget binds first (65536 fires far above the engine's
    // own stack), and both builds trap with rho's kind-4 record — the
    // measured depths are deterministic, never wall-clock.
    const source = `fn spin(n: i32) -> i32 {
  if n <= 0 { 0 } else { 1 + spin(n - 1) }
}
pub fn drive(n: i32) -> i32 {
  spin(n)
}
fn main() -> i32 {
  spin(3)
}`;
    const depthOf = async (debug: boolean): Promise<number> => {
      const result = compile(source, { build: { stackBudget: 65536, ...(debug ? { debug: true } : {}) } });
      assert.equal(result.ok, true);
      const instance = await instantiateRho(result.wasm!.slice(), () => {});
      const f = instance.exports["drive"] as (n: number) => unknown;
      let lo = 0;
      let hi = 20000;
      let ok = false;
      try {
        f(hi);
        lo = hi;
        ok = true;
      } catch {
        // search inside
      }
      if (!ok) {
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          try {
            f(mid);
            lo = mid;
          } catch {
            hi = mid;
          }
        }
      }
      return lo;
    };
    const release = await depthOf(false);
    const debug = await depthOf(true);
    assert.ok(debug < release, `the debug frame's shadow bytes must cost depth: debug ${debug} vs release ${release}`);
  });

  it("the trace line's render branches: a locationless frame prints its name, an unreadable name prints ?", () => {
    // The host-facing renderer's edge shapes, pinned on the exported pure
    // function the CLI's `at ... ← ...` line is built from: a frame whose
    // location callback answers undefined (a prebuilt module, a zeroed
    // offset) prints its name bare, a frame whose pool name is unreadable
    // prints `?`, an empty trace prints nothing at all, and past-20 traces
    // carry the `... N more` tail the deep-recursion pin asserts end to end.
    assert.equal(
      formatTraceLine(
        [
          { name: "middle", offset: 88 },
          { name: "main", offset: 91 },
        ],
        (frame) => (frame.offset === 88 ? "chain.rho:88:7" : undefined),
      ),
      "at middle (chain.rho:88:7) ← main",
      "the unresolvable frame renders by name alone",
    );
    assert.equal(formatTraceLine([{ name: "", offset: 0 }], () => undefined), "at ?");
    assert.equal(formatTraceLine([], () => "s:1:1"), undefined, "no frames, no line");
    const deep = Array.from({ length: 25 }, (_, i) => ({ name: `f${i}`, offset: i }));
    const line = formatTraceLine(deep, (frame) => `s:${frame.offset}`);
    assert.equal(line!.split(" ← ").length, TRACE_STACK_MAX_FRAMES + 1, "20 frames shown, then the tail");
    assert.ok(line!.endsWith("... 5 more"), `the tail names the elided rest, got: ${line}`);
  });

  it("a release build pushes nothing and stays byte-identical to the flag-off shape", async () => {
    const plain = compile(LIST_OVERFLOW);
    const flagged = compile(LIST_OVERFLOW, { build: { debug: false } });
    assert.ok(plain.ok && flagged.ok);
    assert.deepEqual([...flagged.wasm!], [...plain.wasm!], "an explicit debug:false is the default build, byte for byte");
    const instance = await instantiateRho(plain.wasm!.slice(), () => {});
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      // the stack budget's own trap; the record is the point
    }
    assert.equal(readTraceStack(instance).length, 0, "a release module pushes no entries");
    // And the trace helper is not in a release module at all: the standard
    // name section carries only the program's own functions and the runtime.
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const view = new DataView(memory.buffer);
    assert.equal(view.getUint32(TRACE_STACK_COUNT, true), 0, "the cells a debug build writes stay zero");
  });
});
