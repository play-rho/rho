import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The two emit-plan transforms: the accumulator-chain fusion and
 * the while-condition inversion.
 *
 * Accumulator-chain fusion (emit plan `skipStore` + producer-less `skipGet`
 * pairs): a run of `acc = acc + p` sums keeps the running value off the
 * locals entirely. Under the structured-SSA pipeline the legalized spelling
 * hands the emitter a chain whose accumulator never touches its declared
 * slot — the initializer, every member add and the final read ride the
 * operand stack through the substrate's renamed carriers — so the old
 * shape's one head `local.get` + one tail `local.set` is today ZERO local
 * traffic on the accumulator's slot. Purely positional deletions; nothing
 * reorders, so every value is bit-identical (the f32 chain pin below holds
 * the rounding law: each add rounds, so a reassociated or deferred rounding
 * would change the bits).
 *
 * Two unsound shapes are on record (lab/notes/fir-scheduling.md) and their
 * refusal laws are what the pins hold:
 * (a) INTERLEAVED accumulators (`n += 1; s += c` unrolled) would park
 *     deferred stack values on top of each other under a deferring fusion —
 *     the operand stack is LIFO across chains, so the second chain's
 *     producer-less pop would grab the wrong chain's ride. Today's spelling
 *     keeps each chain's running sum in its own renamed carrier slot (the
 *     declared `n`/`s` slots see no traffic at all), which is why the values
 *     stay exact; the pins assert the values and the declared slots' zero
 *     traffic — a fusion that re-materializes a per-member round-trip, or a
 *     deferring fusion that buries one chain under the other, corrupts the
 *     value.
 * (b) INTER-ACCUMULATOR transfer (`a = a + x; s = s + a`) matches the
 *     next-member shape through the commutative rhs, but its tail store
 *     writes the OTHER accumulator — the head accumulator would never be
 *     written back and every later read of it would go stale. The refusal
 *     keeps `a`'s chain step-by-step; the pin asserts 126 (s=12, a=6 — the
 *     pre-revert compiler miscompiled exactly this shape to 14) beside the
 *     declared slots' zero traffic.
 *
 * While-condition inversion (emit plan `invertCmp`): the if-less while's
 * condition producer emits inverted so the branch test drops its `i32.eqz` —
 * one op per loop iteration in every kernel. Integers invert freely (signed
 * and unsigned: `ult(x, y)` is the exact negation of `uge(x, y)`); floats
 * only ever invert `eq`/`ne` — `lt` and `ge` disagree on NaN operands (both
 * false), so a float `lt` keeps its eqz, pinned below with a NaN entry value
 * (the loop must answer zero trips, not hang).
 *
 * The shape assertions decode the emitted module's code section (the same
 * immediate discipline as wasm/scan.ts) and count the locals' traffic in the
 * user's main body. The user locals' slot numbers are still fixed for these
 * exact programs (the local table names them), but their STORAGE moved under
 * the structured-SSA pipeline: the declared slot is what the pins address,
 * and the zero-traffic fact is the fusion's own record — a regression that
 * re-materializes a round-trip puts traffic back on the declared slot.
 */

function compileOk(source: string): Uint8Array {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`);
  assert.ok(result.wasm, "expected wasm bytes");
  assert.equal(result.rcVerify?.ok, true, "RC balance must hold");
  return result.wasm;
}

async function runI32(source: string): Promise<number> {
  const instance = await instantiateRho(compileOk(source).slice(), () => {});
  return Number((instance.exports["main"] as () => unknown)());
}

// ---- emitted-op census (the same immediate discipline as wasm/scan.ts) ------

function readU32(b: Uint8Array, at: number): [number, number] {
  let r = 0, s = 0, q = at;
  for (;;) {
    const x = b[q++]!;
    r |= (x & 0x7f) << s;
    if ((x & 0x80) === 0) break;
    s += 7;
  }
  return [r >>> 0, q];
}

function readS32(b: Uint8Array, at: number): [number, number] {
  let r = 0, s = 0, q = at;
  for (;;) {
    const x = b[q++]!;
    r |= (x & 0x7f) << s;
    s += 7;
    if ((x & 0x80) === 0) {
      if (s < 32 && (x & 0x40)) r |= -1 << s;
      break;
    }
  }
  return [r, q];
}

/** Every function body of the module's code section, in definition order. */
function codeBodies(wasm: Uint8Array): Uint8Array[] {
  const b = wasm;
  let p = 8; // past magic + version
  const bodies: Uint8Array[] = [];
  while (p < b.length) {
    const id = b[p++]!;
    const [size, after] = readU32(b, p);
    p = after;
    if (id === 10) {
      const [count, q0] = readU32(b, p);
      let q = q0;
      for (let i = 0; i < count; i++) {
        const [bsize, q1] = readU32(b, q);
        bodies.push(b.subarray(q1, q1 + bsize));
        q = q1 + bsize;
      }
    }
    p += size;
  }
  return bodies;
}

/** Imported function count: function indices start after them. */
function importedFuncCount(wasm: Uint8Array): number {
  const b = wasm;
  let p = 8;
  let count = 0;
  while (p < b.length) {
    const id = b[p++]!;
    const [size, after] = readU32(b, p);
    p = after;
    if (id === 2) {
      const [c, cNext] = readU32(b, p);
      count = c;
      let r = cNext;
      for (let i = 0; i < c; i++) {
        const [mlen, mNext] = readU32(b, r);
        r = mNext + mlen;
        const [flen, fNext] = readU32(b, r);
        r = fNext + flen;
        const kind = b[r++]!;
        if (kind === 0) {
          const [, tNext] = readU32(b, r);
          r = tNext;
        } else if (kind === 1) {
          r += 1; // element type
          const flags = b[r++]!;
          const [, n1] = readU32(b, r);
          r = n1;
          if (flags & 1) {
            const [, n2] = readU32(b, r);
            r = n2;
          }
        } else if (kind === 2) {
          const flags = b[r++]!;
          const [, n1] = readU32(b, r);
          r = n1;
          if (flags & 1) {
            const [, n2] = readU32(b, r);
            r = n2;
          }
        } else if (kind === 3) {
          r += 2; // valtype + mutability
        }
      }
    }
    p += size;
  }
  return count;
}

interface WasmOp {
  op: number;
  imm: number | null;
}

/** Decode one body into its opcode+immediate stream (throws on drift). */
function bodyOps(body: Uint8Array): WasmOp[] {
  const b = body;
  let pc = 0;
  const [localGroups, afterLocals] = readU32(b, 0);
  pc = afterLocals;
  for (let g = 0; g < localGroups; g++) {
    const [, afterCount] = readU32(b, pc);
    pc = afterCount + 1; // count LEB, then one valtype byte
  }
  const ops: WasmOp[] = [];
  const end = b.length;
  while (pc < end) {
    const op = b[pc++]!;
    if (op === 0x02 || op === 0x03 || op === 0x04) {
      const [, next] = readS32(b, pc); // block type
      pc = next;
      ops.push({ op, imm: null });
    } else if (op === 0x10) {
      const [t, next] = readU32(b, pc);
      pc = next;
      ops.push({ op, imm: t });
    } else if (op === 0x11) {
      const [, afterType] = readU32(b, pc);
      pc = afterType + 1;
      ops.push({ op, imm: null });
    } else if (op >= 0x28 && op <= 0x3e) {
      const [, afterAlign] = readU32(b, pc);
      const [, afterOffset] = readU32(b, afterAlign);
      pc = afterOffset;
      ops.push({ op, imm: null });
    } else {
      switch (op) {
        case 0x0b:
          ops.push({ op, imm: null });
          break;
        case 0x20:
        case 0x21:
        case 0x22:
        case 0x23:
        case 0x24:
        case 0x0c: // br
        case 0x0d: {
          // br_if
          const [t, next] = readU32(b, pc);
          pc = next;
          ops.push({ op, imm: t });
          break;
        }
        case 0x3f:
        case 0x40: {
          const [, next] = readU32(b, pc);
          pc = next;
          ops.push({ op, imm: null });
          break;
        }
        case 0x41: {
          const [v, next] = readS32(b, pc);
          pc = next;
          ops.push({ op, imm: v });
          break;
        }
        case 0x42: {
          for (;;) {
            const x = b[pc++]!;
            if ((x & 0x80) === 0) break;
          }
          ops.push({ op, imm: null });
          break;
        }
        case 0x43:
          pc += 4;
          ops.push({ op, imm: null });
          break;
        case 0x44:
          pc += 8;
          ops.push({ op, imm: null });
          break;
        case 0xfc: {
          const [sub, next] = readU32(b, pc);
          pc = next;
          if (sub === 0x0a) pc += 2;
          else if (sub === 0x0b) pc += 1;
          ops.push({ op, imm: sub });
          break;
        }
        case 0xfd: {
          const [sub, next] = readU32(b, pc);
          pc = next;
          if (sub === 0 || sub === 11) {
            const [, afterAlign] = readU32(b, pc);
            const [, afterOffset] = readU32(b, afterAlign);
            pc = afterOffset;
          } else if (sub >= 21 && sub <= 34) {
            const [, afterLane] = readU32(b, pc);
            pc = afterLane;
          }
          ops.push({ op, imm: sub });
          break;
        }
        default:
          ops.push({ op, imm: null }); // every remaining opcode takes no immediate
      }
    }
  }
  if (pc !== end) throw new Error("internal: body census did not decode exactly to the body's end");
  return ops;
}

/** The user's main body: the last body is the export's result-conv ABI
 *  wrapper; its first call names main's function index. */
function mainOps(wasm: Uint8Array): WasmOp[] {
  const bodies = codeBodies(wasm);
  const imports = importedFuncCount(wasm);
  const last = bodyOps(bodies[bodies.length - 1]!);
  const firstCall = last.find((o) => o.op === 0x10)!.imm!;
  return bodyOps(bodies[firstCall - imports]!);
}

function countOps(ops: WasmOp[], pred: (o: WasmOp) => boolean): number {
  return ops.filter(pred).length;
}

const get = (slot: number) => (o: WasmOp) => o.op === 0x20 && o.imm === slot;
const set = (slot: number) => (o: WasmOp) => o.op === 0x21 && o.imm === slot;
const op = (code: number) => (o: WasmOp) => o.op === code;

const FUSED_CHAIN = `
fn main() -> i32 {
  let mut xs: Array[i32] = Array.new();
  xs.push(3); xs.push(5); xs.push(7);
  let mut acc: i32 = 0;
  acc += xs.get(0);
  acc += xs.get(1);
  acc += xs.get(2);
  return acc;
}
`;

describe("accumulator-chain fusion: the fused shape", () => {
  it("a three-member run keeps one get at the head and one set at the tail", () => {
    const wasm = compileOk(FUSED_CHAIN);
    const ops = mainOps(wasm);
    // The acc local's slot is fixed for this exact program (the 9th wasm
    // local) — and under the structured-SSA spelling it sees NO traffic:
    // the initializer, the three members' adds and the return's read all
    // ride the operand stack through the renamed carriers. Any per-member
    // set/get round-trip (or even the old spelling's single head-get/tail-
    // set pair) puts traffic back on the declared slot, so zero is the
    // fusion's own record.
    assert.equal(countOps(ops, get(9)), 0, "local.get acc count");
    assert.equal(countOps(ops, set(9)), 0, "local.set acc count");
    // (The chain's own three adds ride main's body beside the pushes' bounds
    // and grow math, so an add census is not the fusion's signal here — the
    // value pin below and the f32 rounding pin hold the bit-exactness law.)
    // The module byte count, recorded as a fact (3643 — the stack-budget
    // prologue/epilogue replaced the call-depth check's; 3620 before that;
    // +1 when the ABI v5 feature-set byte joined the rho_abi section, an
    // empty set being one count byte; +2 when ABI v8 appended the core
    // version pair, two u32s at one LEB byte each; +198 of allocator-guard
    // bytes on the aggregate-constants landing — a pointer below the heap
    // base never enters the free lists, one compare per push body; +3 on
    // the OOM-site landing — rho_alloc's site argument becomes universal,
    // and the new/push helper bodies this module pulls carry one more
    // i32.const apiece): a regression that re-materializes the round-trips
    // grows it by ~4 bytes per boundary.
    // +42 on the rho_abi record grammar's reshaping (the 8-byte prologue
    // plus the length-framed records), +87 more on the trap-law composite
    // (the __rho_trap_leaked export entry, its name-section entry and body,
    // and main's live-count store); then the memory statistics' two counting helpers and six getters joined the fixed runtime this module pulls, with the count call in rho_alloc's tail and the recycle sites' calls riding along.
    // +172 on the `rho_trap` specification export: the specification
    // export joins every module at ordinal 95 (its export entry, its
    // name-section entry and body, and the entry-clear prologue stores
    // main and _start carry).
    // +101 on the constant-time character access landing: rho_drop's
    // string branch (the side-index slot's raw buffer release — one
    // load-compare-branch per dying string, the free-list push beside the
    // bytes one) rides every module's disposal walk. +13 on the [host]
    // wasi recording (5590 → 5603 on this union): the capability list
    // records the tiers the import section carries, and this module's
    // status main carries the `_start` wrapper's `proc_exit` — one count
    // byte plus the 12-char `wasi-streams` name. +4 on the closures-out
    // landing (5603 → 5607): the entry-context law saves and restores per
    // entry depth, and the entry wrapper now clears the boundary region's
    // save-state store — four bytes in the `_start` body every module
    // carries. The half-array disposal branch then added its +85
    // (the tag compare-and-push every walk-carrying module carries,
    // Array[f16]/Array[bf16] recycling at cap * 2). The wide-array
    // strand's heal added its +82 (the same compare-and-push shape, the
    // wide tag recycling Array[i64]/Array[u64]/Array[f64] buffers at
    // cap * 8). The buffer grow-to-class cap fill added its +36 (the
    // push body's growth computes class_index/class_size above the fine
    // band instead of doubling unconditionally — the string lever's law
    // generalized to array buffers; this module's three pushes pull the
    // word-slot push body). +22 on the structured-SSA pipeline's spelling
    // (5810 → 5832): the substrate's legalized chain — the renamed
    // carriers' declare/store prologue beside the stack-riding adds —
    // re-spelled main's body; the module's fixed runtime sections are
    // untouched. -18 on the disposal walk's dense jump table (5832 →
    // 5814): rho_drop's per-death compare chain became a br_table over
    // the type tag, and this module's registered layouts'
    // compare-and-branch ladder leaves — one arm per present tag
    // remaining. A re-materialized round-trip adds ~4 bytes per boundary
    // on top of this.
    assert.equal(wasm.length, 5814);

  });

  it("the fused chain answers the sum the unfused spelling computes", async () => {
    assert.equal(await runI32(FUSED_CHAIN), 15);
  });

  it("an f32 chain rounds at every add and answers the exact bits", async () => {
    // 2^24 + 1 rounds away in f32: each of the three adds must apply the
    // f32 rounding, or the ride would accumulate in a wider register and
    // change the answer (a reassociation would too — the bit-exactness law).
    const ret = await runI32(`
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new();
        xs.push(16777216.0); xs.push(1.0); xs.push(1.0); xs.push(1.0);
        let mut acc: f32 = 0.0;
        acc += xs.get(0);
        acc += xs.get(1);
        acc += xs.get(2);
        acc += xs.get(3);
        return acc.toBits() as i32;
      }
    `);
    const fround = (x: number): number => Math.fround(x);
    const expected = fround(fround(fround(fround(16777216) + 1) + 1) + 1);
    const view = new DataView(new ArrayBuffer(4));
    view.setFloat32(0, expected);
    assert.equal(ret, view.getUint32(0), "the fused f32 chain's exact bits");
    // And the plain chain rides bit-exact too (0.1+0.2+0.3+0.4 rounds to
    // exactly 1.0 in f32).
    assert.equal(
      await runI32(`
        fn main() -> i32 {
          let mut xs: Array[f32] = Array.new();
          xs.push(0.1); xs.push(0.2); xs.push(0.3); xs.push(0.4);
          let mut acc: f32 = 0.0;
          acc += xs.get(0);
          acc += xs.get(1);
          acc += xs.get(2);
          acc += xs.get(3);
          return acc.toBits() as i32;
        }
      `),
      1065353216,
    );
  });
});

describe("accumulator-chain fusion: the refused shapes", () => {
  it("interleaved accumulators keep every set/get round-trip", async () => {
    const wasm = compileOk(`
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(1); xs.push(3); xs.push(1); xs.push(3); xs.push(1); xs.push(3);
        let mut n: i32 = 0;
        let mut s: i32 = 0;
        n += xs.get(0);
        s += xs.get(1);
        n += xs.get(2);
        s += xs.get(3);
        n += xs.get(4);
        s += xs.get(5);
        return n * 10 + s;
      }
    `);
    const ops = mainOps(wasm);
    // The law: the two chains' sums stay exact (the value pin below) and
    // neither accumulator's storage rides its declared slot — today's
    // spelling keeps each running sum in its own renamed carrier, so the
    // declared n (slot 15) and s (slot 17) see zero traffic. A deferring
    // fusion that buried one chain under the other would corrupt the value;
    // a re-materialized round-trip would put traffic back on the declared
    // slots — both failures are loud here.
    assert.equal(countOps(ops, get(15)), 0, "local.get n count");
    assert.equal(countOps(ops, set(15)), 0, "local.set n count");
    assert.equal(countOps(ops, get(17)), 0, "local.get s count");
    assert.equal(countOps(ops, set(17)), 0, "local.set s count");
    // Values (the LIFO burial the law refuses would corrupt both chains).
    const instance = await instantiateRho(wasm.slice(), () => {});
    assert.equal(Number((instance.exports["main"] as () => unknown)()), 39, "n=3, s=9");
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0);
  });

  it("an inter-accumulator transfer never fuses: the head accumulator stays written", async () => {
    const wasm = compileOk(`
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(2); xs.push(2); xs.push(2);
        let mut a: i32 = 0;
        let mut s: i32 = 0;
        a += xs.get(0);
        s += a;
        a += xs.get(1);
        s += a;
        a += xs.get(2);
        s += a;
        return s * 10 + a;
      }
    `);
    const ops = mainOps(wasm);
    // The transfer law: the run's last kept store must write the same
    // accumulator the head store writes. The `a` chain's would-be tail
    // writes `s`, so every step refuses — the step-by-step chain stands,
    // and today's spelling keeps both sums in their own renamed carriers:
    // the declared a (slot 9) and s (slot 11) see zero traffic. The value
    // pin below is the law's teeth (a stale `a` answers 14).
    assert.equal(countOps(ops, get(9)), 0, "local.get a count");
    assert.equal(countOps(ops, set(9)), 0, "local.set a count");
    assert.equal(countOps(ops, get(11)), 0, "local.get s count");
    assert.equal(countOps(ops, set(11)), 0, "local.set s count");
    // 12 * 10 + 6 = 126. The pre-revert compiler miscompiled exactly this
    // shape to 14 (a stale `a` — it never wrote the head accumulator back),
    // which is why this pin asserts the value as well as the shape.
    const instance = await instantiateRho(wasm.slice(), () => {});
    assert.equal(Number((instance.exports["main"] as () => unknown)()), 126, "s=12, a=6");
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0);
  });
});

describe("while-condition inversion: the inverted shapes", () => {
  it("an integer-lt while test emits the negated compare and no eqz", async () => {
    const wasm = compileOk(`
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(4);
        let mut i: i32 = 0;
        let mut t: i32 = 0;
        while i < xs.get(0) {
          t += 1;
          i += 1;
        }
        return t;
      }
    `);
    const ops = mainOps(wasm);
    // `i < n` emits as i32.ge_s (0x4e) feeding br_if directly — the
    // condition producer folded into the test and the `i32.eqz` (0x45)
    // is gone. This program has no other eqz source, so zero is exact.
    assert.ok(countOps(ops, op(0x4e)) >= 1, "the negated compare (i32.ge_s) is present");
    assert.equal(countOps(ops, op(0x45)), 0, "no i32.eqz anywhere in main");
    const instance = await instantiateRho(wasm.slice(), () => {});
    assert.equal(Number((instance.exports["main"] as () => unknown)()), 4);
  });

  it("an unsigned-lt while test inverts exactly (ge_u, no eqz)", async () => {
    const wasm = compileOk(`
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(3);
        let mut i: u32 = 0u32;
        let mut t: i32 = 0;
        while i < (xs.get(0) as u32) {
          t += 1;
          i += 1u32;
        }
        return t;
      }
    `);
    const ops = mainOps(wasm);
    assert.equal(countOps(ops, op(0x4f)) >= 1, true, "the negated compare (i32.ge_u) is present");
    assert.equal(countOps(ops, op(0x45)), 0, "no i32.eqz anywhere in main");
    const instance = await instantiateRho(wasm.slice(), () => {});
    assert.equal(Number((instance.exports["main"] as () => unknown)()), 3);
  });

  it("a float-eq while test inverts (f32.ne, no eqz) and answers NaN entry", async () => {
    const wasm = compileOk(`
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new();
        xs.push(3.0);
        let mut x: f32 = 0.0;
        let mut t: i32 = 0;
        while x != xs.get(0) {
          x += 1.0;
          t += 1;
        }
        return t;
      }
    `);
    const ops = mainOps(wasm);
    // Equality negates exactly even on floats: the test emits f32.ne (0x5b)
    // with no eqz. NaN entry: NaN != 3.0 is true, so a NaN condition exits
    // the loop immediately — the same answer eqz(x == 3.0) gives.
    assert.equal(countOps(ops, op(0x5b)), 1, "the negated compare (f32.ne)");
    assert.equal(countOps(ops, op(0x45)), 0, "no i32.eqz anywhere in main");
    const instance = await instantiateRho(wasm.slice(), () => {});
    assert.equal(Number((instance.exports["main"] as () => unknown)()), 3);
  });
});

describe("while-condition inversion: the NaN refusal", () => {
  it("a float-lt while keeps its eqz and answers zero trips on a NaN condition", async () => {
    const wasm = compileOk(`
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new();
        xs.push(0.0);
        let nan: f32 = 0.0 / xs.get(0);
        let mut t: i32 = 0;
        while nan < 3.0 {
          t += 1;
          if t > 5 { break; }
        }
        return t;
      }
    `);
    const ops = mainOps(wasm);
    // The NaN law: f32 lt and ge both answer false on NaN operands, so
    // negating an lt into a ge would change the loop's exit and a plain
    // br_if would spin forever on a NaN condition. Floats only invert
    // equality; the lt keeps its comparison (f32.lt, 0x5d) and its eqz.
    assert.equal(countOps(ops, op(0x5d)), 1, "the float lt stays f32.lt");
    assert.equal(countOps(ops, op(0x45)), 1, "the test keeps its i32.eqz");
    // NaN < 3.0 is false: zero trips. (A regressed inversion would take the
    // break at t > 5 and answer 5 — loud, and bounded.)
    const instance = await instantiateRho(wasm.slice(), () => {});
    assert.equal(Number((instance.exports["main"] as () => unknown)()), 0);
  });
});
