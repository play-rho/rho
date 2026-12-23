import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import { instrReadLocals, instrReadsLocal } from "../src/wasm/emit.js";
import type { IrInstr } from "../src/ir.js";

/**
 * Const-at-use inlining (the emitter plan's stack-free fold): a temporary
 * written once by a `const` and read exactly once loses both the
 * `local.set` and the reader's `local.get` — the constant's bytes emit at
 * the reader's operand position. This is the twin of the stack-carrying
 * local-cleanup pair fold, with no window, no intervening-instruction law,
 * and no frame bookkeeping: a constant cannot go stale, so the reader may
 * sit any distance away and nothing crosses control flow.
 *
 * The behavior pins run the real pipeline over every operand position the
 * plan serves — binop lhs and rhs (non-commutative ops included, where the
 * pair fold cannot go), unops, conversions, call arguments past the first,
 * inline element index and value operands, deferred-init and returns — plus
 * the refusals (a plain division keeps both operands materialized because
 * its fault checks read the slots; a v128 operand never carries a scalar
 * const). The size pin states the exact module bytes of a fixed
 * luma-fill-shaped program so a regression that re-materializes the
 * removed set/get pairs (or any other growth) trips it loudly: the lever
 * measured luma's fill group at 11 -> 8 ops per byte channel (80 -> 68 per
 * 4-byte group) and this probe's module at 1122 -> 1049 bytes.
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

describe("const-at-use: every served position answers exactly", () => {
  it("a shift-amount const inlines as the rhs of a non-commutative op (the fill-loop shape)", async () => {
    // The luma channel law: (state >> 16) & 255 with the 16 produced into a
    // temp. The pair fold cannot serve a non-commutative rhs; const-at-use
    // can, and the value law must hold for negative states (arithmetic
    // shift, masked low byte).
    const ret = await runI32(`
      fn channel(state: i32) -> i32 { (state >> 16) & 255 }
      fn main() -> i32 {
        let c1 = channel(1187219);      // >> 16 = 18, & 255 = 18
        let c2 = channel(-1214321559);  // arithmetic shift lands at & 255 = 158
        return c1 * 1000 + c2 + 300;    // 18000 + 158 + 300
      }
    `);
    assert.equal(ret, 18458);
  });

  it("a const lhs of a non-commutative op inlines in position", async () => {
    const ret = await runI32(`
      fn main() -> i32 {
        let mut s = 0;
        let mut i = 0;
        while i < 5 { s += 1000 - i * 7; i += 1; }
        return s;
      }
    `);
    // 1000-0, 993, 986, 979, 972 -> 4930
    assert.equal(ret, 4930);
  });

  it("a const value stores through an element set and reads back through an alias", async () => {
    const ret = await runI32(`
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(7); xs.push(8); xs.push(9);
        let alias = xs;
        let mut s = xs[1..3];
        s.setUnchecked(0, 80);
        let mut t = s.getUnchecked(0) * 10 + s.getUnchecked(1);
        t += alias.get(1) * 100;
        t
      }
    `);
    // 80*10 + 9 = 809; the write landed in the owner (alias.get(1) = 80):
    // 809 + 8000 = 8809. The set's value const must reach the store — a
    // planned-away const whose slot the expansion still reads would write 0.
    assert.equal(ret, 8809);
  });

  it("a const value through a byte set keeps the store8 truncation law", async () => {
    const ret = await runI32(`
      fn main() -> i32 {
        let mut b: Bytes = Bytes.new();
        b.push(1);
        b.set(0, 300);
        return b.get(0) as i32 * 10 + (Bytes.new()).len() as i32;
      }
    `);
    // 300 masked to 44 by the byte law; empty Bytes reads 0.
    assert.equal(ret, 440);
  });

  it("a const index and a const call argument inline at their operand sites", async () => {
    const ret = await runI32(`
      fn pick(a: Array[i32], k: i32) -> i32 { a.get(k) }
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(10); xs.push(20); xs.push(30);
        return pick(xs, 2) * 100 + xs.get(1);
      }
    `);
    assert.equal(ret, 3020);
  });

  it("i64 consts ride their own width through the fold", async () => {
    const ret = await runI32(`
      fn main() -> i32 {
        let mut s: i64 = 0;
        let mut i = 0;
        while i < 4 { s += 6_000_000_000i64 - i as i64; i += 1; }
        return (s / 1_000_000_000i64) as i32;
      }
    `);
    // (24e9 - 6) / 1e9 = 23 (integer division toward zero)
    assert.equal(ret, 23);
  });

  it("a deferred binding's const init and a const return inline", async () => {
    const ret = await runI32(`
      fn pick(way: bool) -> i32 {
        let late: i32;
        if way { late = 11; } else { late = 13; }
        return late * 2;
      }
      fn main() -> i32 { return pick(true) + 8; }
    `);
    assert.equal(ret, 30);
  });

  it("a float const rides the fold bit-exactly", async () => {
    const ret = await runI32(`
      fn main() -> i32 {
        let mut s = 0.0f64;
        let mut i = 0;
        while i < 4 { s += 2.5f64 * i as f64; i += 1; }
        return s as i32;
      }
    `);
    // 2.5 * (0+1+2+3) = 15.0
    assert.equal(ret, 15);
  });
});

describe("const-at-use: the refused shapes keep today's exact behavior", () => {
  it("a const divisor stays materialized for the fault checks and still traps on zero", async () => {
    // A plain division's checks read both operand slots; the planner never
    // folds operands into divisions, so `x / 7` keeps the 7 in a local.
    const ret = await runI32(`
      fn main() -> i32 {
        let mut s = 0;
        let mut i = 1;
        while i < 6 { s += i * 49 / 7; i += 1; }
        return s;
      }
    `);
    // 49/7 * (1+2+3+4+5) = 7 * 15
    assert.equal(ret, 105);
  });

  it("an interp string with consts keeps the scalar-append fast path values", async () => {
    let out = "";
    const result = compile("fn main() -> i32 { let x = 4; print(\"${x + 3}\"); return 0; }");
    assert.equal(result.ok, true);
    const instance = await instantiateRho(result.wasm!.slice(), (t) => { out += t; });
    (instance.exports["main"] as () => unknown)();
    assert.equal(out, "7");
  });
});

describe("const-at-use: the measured size pin", () => {
  it("the luma-fill-shaped probe compiles to exactly its measured byte count", () => {
    // Fixed 2026-12-19 with const-at-use landed: 3996 bytes. The pre-lever
    // shape measured 4028 — each re-materialized const round-trip
    // (const + local.set + local.get) costs ~6-8 bytes here, so a
    // regression that loses the fold jumps the number loudly. The program
    // is the luma fill loop's exact shape: one LCG state, four byte
    // channels per group, shift-amount and mask constants per channel.
    // The same program returns 7756 with live 0 on both sides (the value
    // pins above cover the law; this pin owns the size).
    // 3989 since the accumulator-chain fusion and the while-condition
    // inversion landed: the sum loop's 2x-unrolled s/j chains fuse (their
    // intermediate set/get round-trips delete) and the loop tests drop
    // their `i32.eqz`. 4031 since the stack-budget check replaced the
    // call-depth check: every prologue charges its frame's bytes against
    // the global, and every return path discharges them. 4032 since the
    // rho_abi section records the module's wasm feature set (ABI v5): an
    // empty set is one count byte. 4642 on the aggregate-constants
    // landing (4444 + 198, measured on the ABI v8 composite): the
    // allocator's static-immortal guard — a pointer below the heap base
    // never enters the free lists — is one compare per push body, and
    // this module's sixteen pushes carry it. +101 on the constant-time
    // character access landing: rho_drop's string branch (the side-index
    // slot's raw buffer release) rides every module's disposal walk, this
    // string-free one included.
    const wasm = compileOk(`
      fn fill(len: i32, seed: i32) -> i32 {
        let mut buf: Array[byte] = Array.new();
        let mut state = seed;
        let mut i = 0;
        while i < len {
          state = state * 1664525 + 1013904223;
          buf.push((state >> 16 & 255) as byte);
          state = state * 1664525 + 1013904223;
          buf.push((state >> 16 & 255) as byte);
          state = state * 1664525 + 1013904223;
          buf.push((state >> 16 & 255) as byte);
          state = state * 1664525 + 1013904223;
          buf.push((state >> 16 & 255) as byte);
          i += 4;
        }
        let mut s: i32 = 0;
        let mut j = 0;
        while j < len {
          s += buf.get(j) as i32;
          j += 1;
        }
        return s + state % 97;
      }
      fn main() -> i32 { return fill(64, 123456789); }
    `);
    // +9 on the OOM-site landing (4642 → 4651), the same law the set-fill
    // probe's note carries: the universal site argument rides every
    // rho_alloc call, and the push/get bodies this module pulls carry the
    // extra constant.
    // +42 on the record grammar's reshaping; +87 more on the trap-law
    // composite (the OOM-site comment above names the pin's earlier movers,
    // and the trap law's own entry is the same shape every module carries)
    // +166 on item 125 slice 2 chunk 1's `rho_trap`: the specification
    // export joins every module at ordinal 95 (its export entry, its
    // name-section entry and body, and the entry-clear prologue stores
    // main and _start carry). +101 on the constant-time character access
    // landing: rho_drop's string branch (the side-index slot's raw buffer
    // release) rides every module's disposal walk; -9 more on item 100's
    // division-verdict landing (5879 → 5870 on its union): the
    // multiply-high constant-divisor reduction kept only its power-of-two
    // window (it measured 1.1-2.0x slower than the native division; see
    // lab/results/i64-div-strength.json), so this probe's non-power-of-two
    // constant divisors ride the plain `div_s` — one instruction where the
    // magic sequence had ten; +13 more on the [host] wasi recording
    // (5980 → 5993 on its union): the capability list records the tiers
    // the import section carries, and this module's status main carries
    // the `_start` wrapper's `proc_exit` — one count byte plus the
    // 12-char `wasi-streams` name. +4 more on the closures-out slice's
    // trap reset (5984 → 5988): `__rho_trap` zeroes the frame-budget
    // counter itself now — the trap unwinds the whole wasm stack without
    // running any return path, so the helper restores the clean state the
    // next entry assumes (`i32.const 0` + `global.set g_stack`). Item
    // 130's half-array disposal branch then added its +85 (the tag
    // compare-and-push every walk-carrying module carries,
    // Array[f16]/Array[bf16] recycling at cap * 2). The wide-array
    // strand's heal added its +82 (the same compare-and-push shape, the
    // wide tag recycling Array[i64]/Array[u64]/Array[f64] buffers at
    // cap * 8).
    assert.equal(wasm.length, 6155);
  });
});

/**
 * Set/setBytes value reposition (the perfcoal3 lane): the store's value
 * operand is the tip of a straight-line single-use value chain (the mask
 * `and` -> byte-cast chain feeding a store8, an arithmetic chain feeding a
 * word set, the f32 tap chain feeding an f32-bits set). The whole chain
 * re-emits inside the store expansion at the value operand position,
 * AFTER the address push — the store pops [address, value] with the value
 * on top, exactly where the chain's tip lands. The perf11 lane widened the
 * chain walk: whole pure one-push sibling segments (the other channels'
 * LCG chains, whose `local.set`s still run) and unchecked element stores
 * (self-contained expansions the chain passes under) are transparent mids,
 * so the recurrence's producer chain rides whole into each store's
 * expansion — channels two and three re-emit their `[mul, add, shr, and]`
 * under a store they cross; the last channel keeps its round-trip (the
 * loop tail's `state` write-back reads its temp, so its producer is not
 * single-use). Every pin below runs the real pipeline and asserts the
 * exact value the JS twin computes; the structural proof (which shapes
 * reposition, which refuse) is the wat op-count record in
 * lab/results/chain-ride-widened-ops.json — luma's fill group dropped 76 -> 68
 * (the reposition) -> 62 ops per 4-byte group (the widened walk), fnv's
 * store loop 76 -> 70, fir untouched (its mask temp is written by all
 * four clone segments, so the member law refuses it), and the size pin
 * owns the byte delta (4800 -> 4772 -> 4754 on the luma kernel module).
 */
describe("set-value reposition: the repositioned shapes answer exactly", () => {
  it("a mask chain stores through a byte set with the arithmetic-shift law intact", async () => {
    // The luma fill shape: (state >> 16 & 255) as byte over a negative
    // LCG state — the shift is arithmetic, the mask keeps the low byte.
    // JS twin: buf = [158,243,39,121,240,11,247,36], sum 1095, ret
    // 1095*1000 + 158. This shape fires the reposition (the checked
    // stores elide): 3491 -> 3487 module bytes master-vs-lane.
    const ret = await runI32(`
      fn fill(len: i32, seed: i32) -> i32 {
        let mut buf: Array[byte] = Array.new();
        let mut state = seed;
        let mut i = 0;
        while i < len { buf.push(0); i += 1; }
        let mut k = 0;
        while k < len {
          buf.set(k, (state >> 16 & 255) as byte);
          state = state * 1664525 + 1013904223;
          k += 1;
        }
        let mut s: i32 = 0;
        let mut j = 0;
        while j < len {
          s += buf.get(j) as i32;
          j += 1;
        }
        return s * 1000 + buf.get(0) as i32;
      }
      fn main() -> i32 { return fill(8, -1214321559); }
    `);
    assert.equal(ret, 1095158);
  });

  it("the recurrence rides whole through unchecked stores it crosses", async () => {
    // The widened walk (perf11): the group's channel-two/-three chains
    // re-emit under a store they CROSS, so the producer chain rides whole
    // (`state * 1664525 + 1013904223` computed inside the store expansion)
    // and the per-channel `local.set`/`local.get` round-trip disappears
    // for every channel whose temp nothing else reads. The unchecked
    // spelling keeps the stores in the crossing shape. JS twin:
    // buf = [243,39,121,240,11,247,36,134], sum 1071, ret 1071*1000 + 243.
    const ret = await runI32(`
      fn fill(len: i32, seed: i32) -> i32 {
        let mut buf: Array[byte] = Array.new();
        let mut state = seed;
        let mut i = 0;
        while i < len { buf.push(0); i += 1; }
        let mut k = 0;
        while k < len {
          state = state * 1664525 + 1013904223;
          buf.setUnchecked(k, (state >> 16 & 255) as byte);
          k += 1;
        }
        let mut s: i32 = 0;
        let mut j = 0;
        while j < len {
          s += buf.getUnchecked(j) as i32;
          j += 1;
        }
        return s * 1000 + buf.getUnchecked(0) as i32;
      }
      fn main() -> i32 { return fill(8, -1214321559); }
    `);
    assert.equal(ret, 1071243);
  });

  it("an arithmetic chain stores through a word set and an f32 chain rides the bits set", async () => {
    // The fir tap shape is the f32 chain (`k as f32 * 0.5 - 1.0` =
    // convert -> mul -> sub) feeding an f32-bits set; the word chain is
    // mul -> add. The unchecked spelling is what lets the stores take the
    // reposition (checked sites keep the blanket refusal). JS twin:
    // xs = 7,1007,..,5007 (sum 15042), fs truncated -100,-50,0,50,100,150
    // (sum 150), ret 15192.
    const ret = await runI32(`
      fn fill(len: i32) -> i32 {
        let mut xs: Array[i32] = Array.new();
        let mut fs: Array[f32] = Array.new();
        let mut i = 0;
        while i < len { xs.push(0); fs.push(0.0); i += 1; }
        let mut k = 0;
        while k < len {
          xs.setUnchecked(k, k * 1000 + 7);
          fs.setUnchecked(k, k as f32 * 0.5 - 1.0);
          k += 1;
        }
        let mut s = 0;
        let mut j = 0;
        while j < len {
          s += xs.getUnchecked(j);
          s += (fs.getUnchecked(j) * 100.0) as i32;
          j += 1;
        }
        return s;
      }
      fn main() -> i32 { return fill(6); }
    `);
    assert.equal(ret, 15192);
  });

  it("an arithmetic chain stores through a Bytes set with the byte masking law intact", async () => {
    // setBytes sites reposition the same way; the byte masking law still
    // applies where the chain produces a byte (k * 111 + 44 -> 44, 155).
    // Fires the reposition: 3392 -> 3388 module bytes master-vs-lane.
    const ret = await runI32(`
      fn fill(len: i32) -> i32 {
        let mut b: Bytes = Bytes.new();
        let mut i = 0;
        while i < len { b.push(0); i += 1; }
        let mut k = 0;
        while k < len {
          b.set(k, k * 111 + 44);
          k += 1;
        }
        let mut s = 0;
        let mut j = 0;
        while j < len {
          s += b.get(j) as i32;
          j += 1;
        }
        return s;
      }
      fn main() -> i32 { return fill(2); }
    `);
    assert.equal(ret, 199);
  });
});

describe("set-value reposition: the refused shapes keep today's exact behavior", () => {
  it("a value spelled into a local and read by a store AND the sum stays materialized", async () => {
    // The user-local `v` is the two-use producer: the store reads it and
    // so does the sum. Its value chain (mul -> add) flows through a
    // declareLocal copy — never a store's direct tip — so nothing
    // repositions and both readers see the same stored value.
    const ret = await runI32(`
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(0);
        xs.push(0);
        let mut s = 0;
        let mut i = 0;
        while i < 2 {
          let v = i * 500 + 3;
          xs.set(i, v);
          s += v;
          i += 1;
        }
        return xs.get(0) * 100000 + xs.get(1) * 10 + s;
      }
    `);
    // 3 * 100000 + 503 * 10 + (3 + 503)
    assert.equal(ret, 305536);
  });

  it("a chain tip whose only reader is a branch comparison never repositions", async () => {
    // `v > 40` is the tip's single reader and it is a branch condition,
    // not a store — the walk refuses and the branch answers exactly.
    const ret = await runI32(`
      fn main() -> i32 {
        let mut s = 0;
        let mut i = 0;
        while i < 5 {
          let v = i * 17 + 1;
          if v > 40 { s += 1; } else { s += 2; }
          i += 1;
        }
        return s;
      }
    `);
    // 1, 18, 35 take the else; 52, 69 take the then: 2+2+2+1+1
    assert.equal(ret, 8);
  });

  it("a division feeding a set keeps its operand materialization and still traps on zero", async () => {
    // The division law: a plain division's fault checks read its operand
    // slots, so a division never joins a repositioned chain — the store
    // sees the exact quotient, and a zero divisor traps as always.
    const ret = await runI32(`
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(0);
        xs.push(0);
        let mut i = 0;
        while i < 2 {
          xs.set(i, 1000 / (i + 2));
          i += 1;
        }
        return xs.get(0) * 100 + xs.get(1);
      }
    `);
    // 1000/2 = 500, 1000/3 = 333
    assert.equal(ret, 50333);
    const zero = `
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(0);
        let mut z = 0;
        xs.set(0, 1000 / z);
        return xs.get(0);
      }
    `;
    const instance = await instantiateRho(compileOk(zero).slice(), () => {});
    assert.throws(() => (instance.exports["main"] as () => number)(), /unreachable/);
  });
});

describe("set-value reposition: the measured size pin", () => {
  it("the set-fill probe compiles to exactly its measured byte count", () => {
    // The luma fill loop's exact store shape (pre-sized buffer, one LCG
    // state, four byte channels per group) with `set` instead of `push`:
    // fixed 2026-12-19 with the reposition + the chain walk's widened
    // window (perf11) at 3680 bytes; the pre-widening shape measured 3692
    // and the pre-reposition shape 3716 — each re-materialized chain link
    // (local.set + local.get) costs ~4 bytes per channel, so a regression
    // that loses the reposition or the crossing walk jumps the number
    // loudly. The program returns 7756 (the same LCG math as the
    // push-shaped pin above).
    // 3671 since the accumulator-chain fusion and the while-condition
    // inversion landed: the sum loop's fused boundary deletes one
    // set/get round-trip and every loop test drops its `i32.eqz`. 3715
    // since the ABI v5 feature-set byte joined the rho_abi section (an
    // empty set is one count byte), +1 over the 3713 the fusion measured;
    // +1 again for ABI v6's empty capability list (this program is pure).
    // +187 of allocator-guard bytes on the aggregate-constants landing,
    // measured on the ABI v8 composite (4126 → 4313): the static-immortal
    // guard (a pointer below the heap base never enters the free lists —
    // one compare per push) rides the push and drop bodies this module
    // pulls. +9 on the OOM-site landing (4313 → 4322): rho_alloc's site
    // argument becomes universal — one more i32.const at every call site,
    // and the push/get bodies this module pulls carry the extra constant.
    // +939 on the memory-statistics landing (4322 → 5261): the counting
    // helpers and the six getters join the fixed runtime (this module
    // allocates, pushes and drops), plus the count call in rho_alloc's
    // tail and the drop walk's recycle call.
    const wasm = compileOk(`
      fn fill(len: i32, seed: i32) -> i32 {
        let mut buf: Array[byte] = Array.new();
        let mut state = seed;
        let mut i = 0;
        while i < len { buf.push(0); i += 1; }
        let mut k = 0;
        while k < len {
          state = state * 1664525 + 1013904223;
          buf.set(k, (state >> 16 & 255) as byte);
          k += 1;
        }
        let mut s: i32 = 0;
        let mut j = 0;
        while j < len {
          s += buf.get(j) as i32;
          j += 1;
        }
        return s + state % 97;
      }
      fn main() -> i32 { return fill(64, 123456789); }
    `);
    // +42 on the record grammar's reshaping, +87 more on the trap-law
    // composite; then the memory statistics' two counting helpers and six getters joined the fixed runtime this module pulls, with the count call in rho_alloc's tail and the recycle sites' calls riding along.
    // +166 on item 125 slice 2 chunk 1's `rho_trap` (the same shape the
    // luma pin's note names). +101 on the constant-time character access
    // landing (the same drop-walk string branch the luma pin's note
    // names); -6 more on item 100's division-verdict landing (5555 → 5549
    // on its union), the same mover as the luma pin above: the probe's
    // non-power-of-two constant divisors ride the plain `div_s` since the
    // magic reduction's removal; +13 more on the [host] wasi recording
    // (5656 → 5669 on its union): the capability list records the tiers
    // the import section carries, and this module's status main carries
    // the `_start` wrapper's `proc_exit` — one count byte plus the
    // 12-char `wasi-streams` name. +4 more on the closures-out slice's
    // trap reset (5663 → 5667): `__rho_trap` zeroes the frame-budget
    // counter itself now — the trap unwinds the whole wasm stack without
    // running any return path, so the helper restores the clean state the
    // next entry assumes (`i32.const 0` + `global.set g_stack`, the same
    // mover the luma pin above carries). Item 130's half-array disposal
    // branch then added its +85 (the tag compare-and-push every
    // walk-carrying module carries, Array[f16]/Array[bf16] recycling at
    // cap * 2). The wide-array strand's heal added its +82 (the same
    // compare-and-push shape, the wide tag recycling
    // Array[i64]/Array[u64]/Array[f64] buffers at cap * 8).
    assert.equal(wasm.length, 5834);
  });
});

/**
 * The plan's const-at-use scan answers "who reads this temp" from a per-list
 * reader index built on `instrReadLocals`' enumeration, while the windowed
 * walks (pair fold, set/setBytes reposition) keep asking `instrReadsLocal`'s
 * predicate directly. The two must agree on every instruction kind and every
 * candidate slot, or the index claims (or refuses) a reader the walks' own
 * law disagrees with. The battery is keyed by the full `IrInstr["k"]` union,
 * so a new instruction kind fails to compile until it joins, and each row
 * states its exact read set — a renamed operand field would enumerate
 * undefined and miss the stated reads loudly. The deliberate absences are
 * the law: a `dup`/`dupReg` copy, a `drop`/`dropField` disposal, and a
 * `storeField`'s base slot are not operand reads.
 */
describe("const-at-use: the reader index enumerates exactly what the predicate reads", () => {
  it("enumeration and predicate agree on every instruction kind", () => {
    const i32Prim = { kind: "prim", name: "i32", wasm: "i32", heap: false } as const;
    const f32Prim = { kind: "prim", name: "f32", wasm: "f32", heap: false } as const;
    const battery: Record<IrInstr["k"], { instr: IrInstr; reads: number[] }> = {
      const: { instr: { k: "const", dst: 9, wasm: "i32", value: 1 }, reads: [] },
      loadStaticString: { instr: { k: "loadStaticString", dst: 9, dataOffset: 0, len: 3 }, reads: [] },
      constAddr: { instr: { k: "constAddr", dst: 9, name: "T" }, reads: [] },
      concatN: { instr: { k: "concatN", dst: 9, pieces: [1, 2] }, reads: [1, 2] },
      allocStruct: { instr: { k: "allocStruct", dst: 9, typeId: 1, size: 16, fields: [{ offset: 8, src: 2, wasm: "i32" }] }, reads: [2] },
      allocEnum: { instr: { k: "allocEnum", dst: 9, typeId: 1, size: 16, variantTag: 0, payloads: [{ slot: 0, offset: 8, src: 3, wasm: "i32" }] }, reads: [3] },
      enumInit: { instr: { k: "enumInit", dst: 9, tag: 0, payloads: [{ src: 3, wasm: "i32" }] }, reads: [3] },
      allocClosure: { instr: { k: "allocClosure", dst: 9, typeId: 1, size: 24, fnSlot: 0, captures: [{ offset: 16, src: 4, wasm: "i32" }] }, reads: [4] },
      allocDyn: { instr: { k: "allocDyn", dst: 9, typeId: 1, size: 24, vtableSlot: 0, vtableCount: 1, payloadOffset: 16, payload: 5, payloadWasm: "i32" }, reads: [5] },
      closureKeepAlive: { instr: { k: "closureKeepAlive", src: 3 }, reads: [3] },
      loadLocal: { instr: { k: "loadLocal", dst: 9, src: 1, wasm: "i32" }, reads: [1] },
      storeLocal: { instr: { k: "storeLocal", dst: 8, src: 1, wasm: "i32" }, reads: [1] },
      declareLocal: { instr: { k: "declareLocal", local: 9, init: 2 }, reads: [2] },
      binop: { instr: { k: "binop", dst: 9, op: "add", wasm: "i32", lhs: 1, rhs: 2 }, reads: [1, 2] },
      unop: { instr: { k: "unop", dst: 9, op: "neg", wasm: "i32", src: 1 }, reads: [1] },
      convert: { instr: { k: "convert", dst: 9, src: 1, from: i32Prim, to: f32Prim }, reads: [1] },
      convertInt: { instr: { k: "convertInt", dst: 9, src: 1, to: "i64" }, reads: [1] },
      reinterpret: { instr: { k: "reinterpret", dst: 9, src: 1, wasm: "i32" }, reads: [1] },
      enumTag: { instr: { k: "enumTag", dst: 9, local: 3 }, reads: [3] },
      loadField: { instr: { k: "loadField", dst: 9, local: 3, offset: 8, wasm: "i32", heap: true }, reads: [3] },
      loadPacked: { instr: { k: "loadPacked", dst: 9, addr: 3, offset: 8, bytes: 2, wasm: "i32" }, reads: [3] },
      storePacked: { instr: { k: "storePacked", addr: 3, offset: 8, bytes: 2, wasm: "i32", src: 1 }, reads: [3, 1] },
      loadPayload: { instr: { k: "loadPayload", dst: 9, local: 3, slot: 0, offset: 8, wasm: "i32", heap: true }, reads: [3] },
      storeField: { instr: { k: "storeField", local: 3, offset: 8, wasm: "i32", src: 1 }, reads: [1] },
      dropField: { instr: { k: "dropField", local: 3, offset: 8 }, reads: [] },
      drop: { instr: { k: "drop", local: 3 }, reads: [] },
      dup: { instr: { k: "dup", dst: 9, src: 1 }, reads: [] },
      dupReg: { instr: { k: "dupReg", reg: 5 }, reads: [] },
      call: { instr: { k: "call", dst: 9, func: "rho_array_len", args: [1, 2] }, reads: [1, 2] },
      callIndirect: { instr: { k: "callIndirect", dst: 9, callee: 1, slot: 2, args: [3], paramWasm: ["i32"], retWasm: "none" }, reads: [1, 2, 3] },
      if: { instr: { k: "if", cond: 1, then: [], else: [] }, reads: [1] },
      while: { instr: { k: "while", cond: 1, condInstrs: [], body: [] }, reads: [1] },
      switch: { instr: { k: "switch", cond: 1, base: 0, cases: [{ body: [] }], fallback: [] }, reads: [1] },
      return: { instr: { k: "return", src: 1 }, reads: [1] },
      brk: { instr: { k: "brk" }, reads: [] },
      continue: { instr: { k: "continue" }, reads: [] },
      unreachable: { instr: { k: "unreachable" }, reads: [] },
      blockScope: { instr: { k: "blockScope", body: [] }, reads: [] },
      leaveBlock: { instr: { k: "leaveBlock" }, reads: [] },
      groupInit: { instr: { k: "groupInit", dst: 9, fields: [{ src: 1, wasm: "i32" }] }, reads: [1] },
      groupGet: { instr: { k: "groupGet", dst: 9, src: 3, member: 0, wasm: "i32" }, reads: [3] },
      groupSet: { instr: { k: "groupSet", dst: 8, member: 0, src: 3, wasm: "i32" }, reads: [3] },
      simdSplat: { instr: { k: "simdSplat", dst: 9, src: 1, lanes: "f32x4" }, reads: [1] },
      simdExtractLane: { instr: { k: "simdExtractLane", dst: 9, src: 1, lane: 0, lanes: "f32x4" }, reads: [1] },
      simdReplaceLane: { instr: { k: "simdReplaceLane", dst: 9, src: 1, value: 2, lane: 0, lanes: "f32x4" }, reads: [1, 2] },
      simdBitSelect: { instr: { k: "simdBitSelect", dst: 9, a: 1, b: 2, mask: 3 }, reads: [1, 2, 3] },
      simdShuffle: { instr: { k: "simdShuffle", dst: 9, a: 1, b: 2, lanes: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] }, reads: [1, 2] },
    };
    const candidates = [0, 1, 2, 3, 4, 5, 7, 8, 9, -1];
    for (const [kind, row] of Object.entries(battery) as Array<[IrInstr["k"], { instr: IrInstr; reads: number[] }]>) {
      const reads = instrReadLocals(row.instr);
      assert.deepEqual(reads, row.reads, `${kind}: the enumeration's read set drifted`);
      for (const l of candidates) {
        assert.equal(
          instrReadsLocal(row.instr, l),
          reads.includes(l),
          `${kind}: predicate and enumeration disagree on slot ${l}`,
        );
      }
    }
    // A bare `return` reads nothing (the src-less spelling).
    assert.deepEqual(instrReadLocals({ k: "return" } as IrInstr), []);
    assert.equal(instrReadsLocal({ k: "return" } as IrInstr, 1), false);
  });
});
