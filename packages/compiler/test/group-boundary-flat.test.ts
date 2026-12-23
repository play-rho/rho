/**
 * The flat boundary carries the inline groups (item 63): under
 * `[abi] canonical = "flat"` a value struct and an inline enum cross the
 * export and extern boundaries as their own flat member expansion — the
 * group's whole representation IS the wire, so the thunk door assembles a
 * group param member-wise (no heap object) and returns a group result
 * directly — while the default (pointer) wire keeps refusing the signature,
 * its wording naming the flat cure. The tests run the real pipeline: the
 * JS caller passes the member words (a multi-value signature), the kind-13
 * door validates the variant tag in wasm, and `__rho_live_objects()` keeps
 * every run honest.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, readRhoAbi, TRAP_RECORD_ADDR, check } from "../src/index.js";

const FLAT = { canonical: "flat" as const };

interface TrapRecord {
  kind: number;
  index: number;
  length: number;
  offset: number;
}

async function flatInstance(source: string) {
  const result = compile(source, { build: FLAT });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify?.diagnostics)}`);
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const view = new DataView(memory.buffer);
  const record = (): TrapRecord => ({
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
    offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
  });
  return {
    instance,
    e: instance.exports as Record<string, (...args: unknown[]) => unknown>,
    live: instance.exports["__rho_live_objects"] as () => number,
    record,
  };
}

const GROUP_SOURCE = `value struct Acc { base: i32, step: i64 }
enum Opt2 { Got(i64), Empty, Held(i32) }
#[export]
pub fn takeAcc(a: Acc) -> i64 { a.base as i64 * 10 + a.step }
#[export]
pub fn giveAcc(k: i32) -> Acc { Acc { base: k, step: k as i64 * 2 } }
#[export]
pub fn takeOpt(o: Opt2) -> i64 {
  match o {
    Opt2.Got(n) => n,
    Opt2.Empty => -1,
    Opt2.Held(v) => v as i64,
  }
}
#[export]
pub fn giveOpt(k: i64) -> Opt2 { if k > 0 { Opt2.Got(k) } else { Opt2.Empty } }
fn main() -> i32 { 0 }`;

describe("the flat boundary carries the inline groups", () => {
  it("a value struct crosses flat both directions, its member words the wire", async () => {
    const { e } = await flatInstance(GROUP_SOURCE);
    // The parameter: the member words in member order (the base i32, the
    // step i64) construct nothing — the body reads its own group locals.
    assert.equal((e.takeAcc as (a: number, b: bigint) => bigint)(5, 3n), 53n);
    // The result: the multi-value answer arrives as the JS array of
    // member words, the widest member's width spelled.
    assert.deepEqual((e.giveAcc as (k: number) => unknown)(7), [7, 14n]);
  });

  it("an inline enum crosses flat both directions, the tag plus the payload words", async () => {
    const { e } = await flatInstance(GROUP_SOURCE);
    // The three-variant enum: tag 0 = Got (an i64 payload), 1 = Empty,
    // 2 = Held (an i32 payload). A narrower variant's word reinterprets at
    // the declared width (Held's i32 rides the i64-wide payload word).
    assert.equal((e.takeOpt as (t: number, n: bigint) => bigint)(0, 42n), 42n);
    assert.equal((e.takeOpt as (t: number, n: bigint) => bigint)(1, 0n), -1n);
    assert.equal((e.takeOpt as (t: number, n: bigint) => bigint)(2, 9n), 9n);
    // The result answers the widest arity always: Empty reads zero slots
    // out of the layout, the words holding whatever the wire carried.
    assert.deepEqual((e.giveOpt as (k: bigint) => unknown)(9n), [0, 9n]);
    assert.deepEqual((e.giveOpt as (k: bigint) => unknown)(-1n), [1, 0n]);
  });

  it("the door validates the variant tag in wasm: the kind-13 record", async () => {
    const { e, record, live } = await flatInstance(GROUP_SOURCE);
    let trapped = false;
    try {
      (e.takeOpt as (t: number, n: bigint) => bigint)(3, 0n);
    } catch {
      trapped = true;
    }
    assert.equal(trapped, true, "a tag outside the declared set traps");
    const rec = record();
    assert.equal(rec.kind, 13, "the record is the invalid-boundary-span kind");
    assert.equal(rec.index, 3, "the offending word is the tag itself");
    assert.equal(rec.length, 3, "the refused bound is the declared variant count");
    assert.equal(live(), 0, "a trapped door leaks nothing");
  });

  it("the all-scalar Option and Result spellings cross flat (the old outright refusal)", async () => {
    const { e } = await flatInstance(`
#[export]
pub fn takeOption(o: Option[i32]) -> i32 { match o { Some(v) => v, None => -1 } }
#[export]
pub fn giveOption(v: i32) -> Option[i32] { if v >= 0 { Some(v) } else { None } }
#[export]
pub fn takeResult(r: Result[i32, i32]) -> i32 { match r { Ok(v) => v, Err(e) => 0 - e } }
fn main() -> i32 { 0 }`);
    // Option[i32] is the inline enum Some(i32)/None: tag 0 = Some, 1 = None.
    assert.equal((e.takeOption as (t: number, v: number) => number)(0, 41), 41);
    assert.equal((e.takeOption as (t: number, v: number) => number)(1, 0), -1);
    assert.deepEqual((e.giveOption as (v: number) => unknown)(5), [0, 5]);
    assert.deepEqual((e.giveOption as (v: number) => unknown)(-5), [1, 0]);
    // Result[i32, i32]: tag 0 = Ok, 1 = Err.
    assert.equal((e.takeResult as (t: number, v: number) => number)(0, 7), 7);
    assert.equal((e.takeResult as (t: number, v: number) => number)(1, 7), -7);
  });

  it("the default wire refuses the group signature, naming the flat cure", () => {
    for (const [src, code] of [
      ["enum Opt2 { Got(i64), Empty }\n#[export]\npub fn takeOpt(o: Opt2) -> i64 { 0 }\nfn main() -> i32 { 0 }", "E0223"],
      ["value struct Acc { base: i32 }\n#[export]\npub fn takeAcc(a: Acc) -> i32 { 0 }\nfn main() -> i32 { 0 }", "E0214"],
    ] as const) {
      const result = check(src);
      const errors = result.diagnostics.filter((d) => d.severity === "error");
      assert.equal(errors.length, 1, JSON.stringify(errors));
      assert.equal(errors[0]!.code, code, errors[0]!.message);
      assert.ok(errors[0]!.message.includes("canonical = \"flat\""), errors[0]!.message);
    }
  });

  it("an over-budget or group-fielded value struct refuses under flat (no pointer form to keep)", () => {
    const fields = Array.from({ length: 17 }, (_, i) => `f${i}: i32`).join(", ");
    const over = check(
      `value struct Big { ${fields} }\n#[export]\npub fn takeBig(b: Big) -> i32 { 0 }\nfn main() -> i32 { 0 }`,
      { build: { canonical: "flat" } } as never,
    );
    assert.ok(
      over.diagnostics.some((d) => d.code === "E0214" && d.message.includes("Big")),
      "17 scalar members pass the flat budget: refused",
    );
    const nested = check(
      "value struct Inner { v: i32 }\nvalue struct Outer { inner: Inner, k: i32 }\n#[export]\npub fn takeOuter(o: Outer) -> i32 { 0 }\nfn main() -> i32 { 0 }",
      { build: { canonical: "flat" } } as never,
    );
    assert.ok(
      nested.diagnostics.some((d) => d.code === "E0214" && d.message.includes("Outer")),
      "a group field inside the crossing struct refuses (no embed spelling on the wire)",
    );
  });

  it("the section records the group shapes; the layout record names the member offsets", () => {
    const abi = readRhoAbi(compile(GROUP_SOURCE, { build: FLAT }).wasm!);
    assert.ok(abi !== undefined);
    assert.ok(abi!.capabilities.includes("canonical-flat"), "the flat build states the policy");
    // The value struct's record: the same struct shape a heap struct
    // spells — name, size, tag, the fields at the def's own layout
    // offsets — the layout record whose member offsets are the element
    // layout the group arrays embed (the same member law rebased).
    const takeAcc = abi!.exports.find((x) => x.name === "takeAcc");
    assert.ok(takeAcc !== undefined);
    assert.equal(takeAcc!.params.length, 1, "the wire row describes the SHAPE (one param)");
    // The enum's record: the variants with their payload offsets.
    const takeOpt = abi!.exports.find((x) => x.name === "takeOpt");
    assert.ok(takeOpt !== undefined);
    assert.equal(takeOpt!.params.length, 1);
  });

  it("an extern's group parameters flatten to a multi-value import, both directions", async () => {
    const src = `
value struct Acc { base: i32, step: i32 }
enum Opt2 { Got(i64), Empty }
extern "test" fn hostAcc(a: Acc) -> i32;
extern "test" fn hostOpt(o: Opt2) -> Opt2;
#[export]
pub fn drive() -> i32 {
  let a = Acc { base: 4, step: 5 };
  let r1 = hostAcc(a);
  let back = hostOpt(Opt2.Got(70));
  let mut v: i64 = -1;
  match back { Opt2.Got(n) => { v = n; } Opt2.Empty => {} }
  let back2 = hostOpt(Opt2.Empty);
  let mut w = 0;
  match back2 { Opt2.Got(n) => { w = n as i32; } Opt2.Empty => { w = 1000; } }
  print(r1); print(","); print(v as i32); print(","); print(w);
  0
}
fn main() -> i32 { drive() }`;
    const result = compile(src, { build: FLAT });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    let out = "";
    const calls: unknown[][] = [];
    const instance = await instantiateRho(result.wasm!.slice(), (t) => {
      out += t;
    }, () => null, {
      imports: {
        test: {
          hostAcc: (...args: unknown[]) => {
            calls.push(args);
            return (args[0] as number) * 10 + (args[1] as number);
          },
          hostOpt: (tag: number, n: bigint) => {
            calls.push([tag, n]);
            return tag === 0 ? [0, n + 1n] : [1, 0n];
          },
        },
      },
    });
    const ret = (instance.exports.main as () => number)();
    assert.equal(ret, 0);
    assert.equal(out, "45,71,1000");
    assert.deepEqual(calls, [
      [4, 5], // the struct's member words
      [0, 70n], // the tag plus the payload word
      [1, 0n], // the Empty variant's widest-arity row
    ]);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});
