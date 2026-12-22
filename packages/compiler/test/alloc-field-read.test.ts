import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * A temp an allocation reads keeps its store.
 *
 * The emit plan's fold laws (plan.ts `note` scan) judge a single-write temp
 * by its total read count: a producer folds its trailing `local.set` away
 * (the value rides the operand stack into the adjacent consumer) only when
 * the temp is read exactly once. The scan's read counts missed the operand
 * sources of the three allocation shapes — `allocStruct` fields, `allocEnum`
 * payloads, `allocClosure` captures — while the enumeration twin
 * (`instrReadLocals`) and the consumer-boundary predicate
 * (`instrReadsLocal`) both count them. A temp read by an adjacent binop AND
 * by a surviving `allocStruct` field therefore looked single-read: the fold
 * suppressed the store, and the allocation's `local.get` answered an unset
 * wasm local — zero — where the spelling demands the produced value.
 *
 * Observed live in std/wasm's rho-side ABI reader (item 125 slice 1): the
 * prologue's `abiMajor as u32` — compared once early, then read again by the
 * `Abi` construction ~340 lines later — answered 0 (the unwritten slot's
 * default), not the 1 the compare had accepted. The lane worked around it
 * by binding the value early; this file pins the law itself.
 *
 * The miscompile needed every leg together: the same operand expression
 * spelled twice (the GVN commons the two `u16 as u32` converts into the
 * first's temp), the first instance consumed by an adjacent comparison (the
 * pair fold's consumer), and an ESCAPING struct construction reading the
 * temp (escape promotion dissolves a non-escaping constructor into frame
 * slots whose `declareLocal` init the scan already counted, which is why
 * the shape hides until the struct actually allocates).
 *
 * These pins compile and run the real pipeline and hold the fresh-read
 * values; the claim registry carries the same law as
 * `opt/alloc-field-read-fresh`.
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

const MINIMAL = `struct Out {
  v: u32,
}
fn main() -> i32 {
  let x: u16 = 1;
  if x as u32 != 1 {
    return 1;
  }
  let mut sink: Array[Out] = Array.new();
  sink.push(Out { v: x as u32 });
  let o = sink.get(0);
  if o.v != 1 {
    return 2;
  }
  0
}
`;

// The reported shape: the same operand temp read once by an adjacent
// comparison, then again by the escaping construction after a call-heavy
// walk of loops and allocations.
const WALK = `struct Out {
  v: u32,
}
fn mix(acc: i32, i: i32) -> i32 {
  acc + i * 2
}
fn main() -> i32 {
  let x: u16 = 1;
  if x as u32 != 1 {
    return 1;
  }
  let mut sink: Array[Out] = Array.new();
  let mut acc = 0;
  let mut i = 0;
  while i < 40 {
    acc = mix(acc, i);
    let mut junk: Array[i32] = Array.new();
    junk.push(acc);
    junk.push(i * 2);
    let probe = junk.get(0) + junk.len();
    acc = acc + (probe - acc);
    i += 1;
  }
  sink.push(Out { v: x as u32 });
  let o = sink.get(0);
  if o.v != 1 {
    return 2;
  }
  if acc != 1640 {
    return 3;
  }
  0
}
`;

describe("emit plan: an allocation's operand read keeps the producer's store", () => {
  it("a temp also read by an escaping struct field answers its produced value", async () => {
    assert.equal(await runI32(MINIMAL), 0);
  });

  it("the same temp re-read by an escaping construction after a call-heavy walk answers fresh", async () => {
    assert.equal(await runI32(WALK), 0);
  });
});
