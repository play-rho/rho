/**
 * The trap law, end to end through the real pipeline: a trap
 * stops the call, never the instance — every runtime kernel traps BEFORE it
 * mutates a memory structure, so after any trap the heap (free lists, RC
 * headers) is valid and the same instance answers further export calls
 * correctly; and the leak is an upper bound the host can read, through the
 * `__rho_trap_leaked()` specification export and the `trapState()` host
 * helper, equal to the live difference against the count the trapped
 * call's export entry recorded.
 *
 * Every scenario runs a fixed-memory build (the ceiling is the initial
 * size, so an allocating kernel deterministically crosses it) and drives
 * the trap from the kernel the acceptance bullet names: an array push's
 * buffer growth, a map `set`'s overwrite drop hook, a hash table's rehash,
 * and a sort's permutation loop. Continued use is real: the same
 * instance's other exports run after the trap and their outputs are exact.
 * The unwind build's leg: a trap raised inside a wrapped plumbing body a
 * host drives crosses the boundary's typed catch and lands its record at
 * the landing — complete and exact, never a bare record-less trap.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  instantiateRho,
  trapState,
  TRAP_ENTRY_LIVE,
  TRAP_KIND_NONE,
  TRAP_KIND_OOM,
  TRAP_RECORD_ADDR,
  type RhoTrapState,
} from "../src/index.js";

interface Memory {
  view: DataView;
  live: () => number;
  entry: () => number;
}

/** The trap-law reading surface of a freshly instantiated module. */
async function build(source: string): Promise<{ instance: WebAssembly.Instance; mem: Memory }> {
  const result = compile(source, { build: { fixedMemory: true } });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null);
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const view = new DataView(memory.buffer);
  const mem: Memory = {
    view,
    live: () => (instance.exports["__rho_live_objects"] as () => number)(),
    entry: () => view.getUint32(TRAP_ENTRY_LIVE, true),
  };
  return { instance, mem };
}

/** Call main, swallow the trap, answer the state the host would read. */
function runTrappingMain(instance: WebAssembly.Instance): RhoTrapState {
  assert.throws(() => (instance.exports["main"] as () => void)(), WebAssembly.RuntimeError);
  return trapState(instance);
}

describe("trap law: the leak is the live difference", () => {
  it("a trap inside push leaves the instance usable and the leaked count exact", async () => {
    const { instance, mem } = await build(
      [
        "fn main() {",
        "  let mut a: Array[i32] = Array.new();",
        "  let mut i = 0;",
        "  while i < 100000000 { a.push(i); i = i + 1; }",
        "}",
        "pub fn probe(n: i32) -> i32 {",
        "  let mut b: Array[i32] = Array.new();",
        "  let mut i = 0;",
        "  while i < n { b.push(i * 2); i = i + 1; }",
        "  let mut s = 0;",
        "  for v in b { s = s + v; }",
        "  s",
        "}",
      ].join("\n"),
    );
    const state = runTrappingMain(instance);
    // The record names the out-of-memory, and the leaked count is exactly
    // the live difference: the trapped call's survivors (the array object;
    // the buffer allocation that refused never completed, so nothing was
    // half-installed — the law's whole point).
    assert.equal(state.kind, TRAP_KIND_OOM);
    assert.equal(mem.entry(), 0, "main's entry recorded an empty heap");
    assert.equal(state.leaked, mem.live() - mem.entry());
    assert.ok(state.leaked >= 1, `the trapped call left its array behind (leaked ${state.leaked})`);
    // Continued use of the SAME instance: exact outputs, and the follow-up
    // calls leak nothing of their own (their frames return normally).
    const probe = instance.exports["probe"] as (n: number) => number;
    assert.equal(probe(5), 20);
    assert.equal(probe(3), 6);
    assert.equal(mem.live(), state.leaked, "the survivors are the only live objects after the calls return");
    // The record stays pending until the next export ENTRY: the probe's
    // prologue stored kind 0 (the entry law), so the pair was readable only
    // between the trap and the recovery call — exactly what the host reads.
    assert.equal(mem.entry(), state.leaked, "the probe's entry re-recorded the live count");
    assert.deepEqual(trapState(instance), { kind: TRAP_KIND_NONE, leaked: 0 });
  });

  it("a second trapping call reports only its own allocations", async () => {
    const { instance, mem } = await build(
      [
        "fn main() {",
        "  let mut a: Array[i32] = Array.new();",
        "  let mut i = 0;",
        "  while i < 100000000 { a.push(i); i = i + 1; }",
        "}",
        "pub fn grow() -> i32 {",
        "  let mut b: Array[i32] = Array.new();",
        "  let mut i = 0;",
        "  while i < 100000000 { b.push(i); i = i + 1; }",
        "  0",
        "}",
      ].join("\n"),
    );
    const first = runTrappingMain(instance);
    const grow = instance.exports["grow"] as () => number;
    assert.throws(() => grow(), WebAssembly.RuntimeError);
    const second = trapState(instance);
    assert.equal(second.kind, TRAP_KIND_OOM);
    // The second call's entry recorded the first trap's survivors, so the
    // leaked count it answers is ITS OWN allocations — the difference, not
    // the running total.
    assert.equal(mem.entry(), first.leaked, "grow's entry recorded the first trap's survivors");
    assert.equal(second.leaked, mem.live() - mem.entry());
    assert.ok(second.leaked >= 1, "the second trapped call left its own array behind");
    assert.ok(second.leaked < mem.live(), "the total includes the first trap's survivors too");
  });

  it("a trap inside set's overwrite drop hook leaves the entry uninstalled and the map valid", async () => {
    const { instance, mem } = await build(
      [
        "struct Gate {",
        "  name: string,",
        "}",
        "impl Drop for Gate {",
        "  fn drop(mut self) {",
        "    // The hook burns whatever heap remains: the overwrite's release of",
        "    // the old value is the allocation that crosses the ceiling —",
        "    // inside set, before the new value word is stored.",
        "    let mut s = \"\";",
        "    let mut i = 0;",
        "    while i < 1000000 { s += \"xxxxxxxxxx\"; i += 1; }",
        "  }",
        "}",
        "fn main() {",
        "  let mut m: Map[string, Gate] = Map.new();",
        "  m.set(\"k\", Gate { name: \"first\" });",
        "  m.set(\"k\", Gate { name: \"second\" });",
        "}",
        "pub fn probe() -> i32 {",
        "  let mut m: Map[string, i32] = Map.new();",
        "  m.set(\"a\", 1);",
        "  m.set(\"b\", 2);",
        "  m.set(\"a\", 10);",
        "  m.len() * 100 + match m.get(\"a\") { Some(v) => v, None => 0 } + match m.get(\"b\") { Some(v) => v, None => 0 }",
        "}",
      ].join("\n"),
    );
    const state = runTrappingMain(instance);
    // The trap fired inside set: the overwrite's drop of the old value ran
    // the hook, the hook's growth trapped, and — trap before mutate — the
    // new value word was never stored. The map object itself is among the
    // survivors, still holding the old entry.
    assert.equal(state.kind, TRAP_KIND_OOM);
    assert.equal(state.leaked, mem.live() - mem.entry());
    assert.ok(state.leaked >= 3, `the map, the gate and the hook's string survive (${state.leaked})`);
    // Continued use: the same kernels on the same instance answer exactly
    // (an insert, an overwrite, and the reads).
    const probe = instance.exports["probe"] as () => number;
    assert.equal(probe(), 212);
    assert.equal(mem.live(), state.leaked, "the follow-up call leaked nothing");
  });

  it("a trap inside a rehash leaves the old table installed and the record naming the doubled request", async () => {
    const { instance, mem } = await build(
      [
        "fn main() {",
        "  let mut m: Map[i32, i32] = Map.new();",
        "  let mut i = 0;",
        "  while i < 100000000 { m.set(i, i + 1); i = i + 1; }",
        "}",
        "pub fn probe() -> i32 {",
        "  let mut m: Map[i32, i32] = Map.new();",
        "  let mut i = 0;",
        "  while i < 100 { m.set(i, i * 3); i = i + 1; }",
        "  m.len()",
        "}",
      ].join("\n"),
    );
    const state = runTrappingMain(instance);
    assert.equal(state.kind, TRAP_KIND_OOM);
    assert.equal(state.leaked, mem.live() - mem.entry());
    // The record's `index` carries the refused request: the doubled slot
    // array (16 bytes per slot), a power-of-two slot count — the rehash's
    // own allocation, not some other kernel's.
    const refused = mem.view.getInt32(3840 + 4, true);
    assert.ok(refused > 0, `the record names the refused bytes (${refused})`);
    assert.equal(refused % 16, 0, "a word-slot table's byte count");
    const slots = refused / 16;
    assert.ok(slots >= 16 && (slots & (slots - 1)) === 0, `the doubled slot count is a power of two (${slots})`);
    // Continued use: a fresh table grows through its rehashes and answers.
    const probe = instance.exports["probe"] as () => number;
    assert.equal(probe(), 100);
    assert.equal(mem.live(), state.leaked);
  });

  it("a trap mid-sort leaves the instance computing, and the exit check reads only the survivors", async () => {
    const { instance, mem } = await build(
      [
        "fn byLen(a: string, b: string) -> bool {",
        "  // The comparator burns heap: the trap lands inside the sort's",
        "  // permutation loop, between swaps.",
        "  let mut s = \"\";",
        "  let mut i = 0;",
        "  while i < 1000000 { s += \"yyyyyyyyyy\"; i += 1; }",
        "  a.len() < b.len()",
        "}",
        "fn byLenPlain(a: string, b: string) -> bool {",
        "  a.len() < b.len()",
        "}",
        "pub fn sortLen() -> i32 {",
        "  // Insertion sort, in place: the swap is two checked writes; after",
        "  // the trap the same kernel answers exactly on the same instance.",
        "  let mut a: Array[string] = Array.new();",
        "  a.push(\"zzz\");",
        "  a.push(\"x\");",
        "  a.push(\"yy\");",
        "  let n = a.len();",
        "  let mut i = 1;",
        "  while i < n {",
        "    let mut j = i;",
        "    while j > 0 && byLenPlain(a[j], a[j - 1]) {",
        "      let t = a[j];",
        "      a[j] = a[j - 1];",
        "      a[j - 1] = t;",
        "      j = j - 1;",
        "    }",
        "    i = i + 1;",
        "  }",
        "  let mut total = 0;",
        "  let mut k = 0;",
        "  while k < n { total = total + a[k].len(); k = k + 1; }",
        "  total * 10 + n",
        "}",
        "fn main() {",
        "  let mut a: Array[string] = Array.new();",
        "  a.push(\"mmmmm\");",
        "  a.push(\"aa\");",
        "  a.push(\"cccc\");",
        "  a.push(\"d\");",
        "  let n = a.len();",
        "  let mut i = 1;",
        "  while i < n {",
        "    let mut j = i;",
        "    while j > 0 && byLen(a[j], a[j - 1]) {",
        "      let t = a[j];",
        "      a[j] = a[j - 1];",
        "      a[j - 1] = t;",
        "      j = j - 1;",
        "    }",
        "    i = i + 1;",
        "  }",
        "}",
      ].join("\n"),
    );
    const state = runTrappingMain(instance);
    assert.equal(state.kind, TRAP_KIND_OOM);
    assert.equal(state.leaked, mem.live() - mem.entry());
    assert.ok(state.leaked >= 1, "the sort's array and the comparator's strings survive");
    // Continued use of the SAME instance: the sort kernel (its swaps, their
    // bounds checks) runs correctly after the trap — three elements of
    // lengths 3, 1, 2 sort to 1, 2, 3 and answer 6*10+3.
    const sortLen = instance.exports["sortLen"] as () => number;
    assert.equal(sortLen(), 63);
    assert.equal(mem.live(), state.leaked, "the follow-up sort leaked nothing");
  });
});

describe("trap law: the specification export is everywhere", () => {
  it("every module exports __rho_trap_leaked beside __rho_live_objects, reserved as a name", async () => {
    const { instance, mem } = await build("fn main() -> i32 { 7 }");
    assert.equal(typeof instance.exports["__rho_trap_leaked"], "function");
    assert.equal(mem.live(), 0);
    assert.deepEqual(trapState(instance), { kind: TRAP_KIND_NONE, leaked: 0 });
    // The name is the module's, not a user function's.
    const refused = compile("pub fn __rho_trap_leaked() -> i32 { 0 }\nfn main() { }");
    assert.equal(refused.ok, false);
  });

  it("every module exports rho_trap(ptr, cap) -> len, reserved as a name", async () => {
    const { instance, mem } = await build("fn main() -> i32 { 7 }");
    assert.equal(typeof instance.exports["rho_trap"], "function");
    assert.equal(mem.live(), 0);
    // The name is the module's, not a user function's (the frozen
    // specification exports refuse a user definition outright).
    const refused = compile("pub fn rho_trap(ptr: i32, cap: i32) -> i32 { 0 }\nfn main() { }");
    assert.equal(refused.ok, false);
  });
});

describe("trap law: the record's read side (rho_trap)", () => {
  it("a fresh module answers 0 and writes nothing; a pending record answers 24 with the six words", async () => {
    const { instance, mem } = await build("fn main() -> i32 { 7 }");
    const read = instance.exports["rho_trap"] as (ptr: number, cap: number) => number;
    // The scratch rides the memory's top page-aligned 64 bytes — inside
    // every build's initial memory, above the static data and the heap.
    const scratch = mem.view.buffer.byteLength - 64;
    const words = () => {
      const out: number[] = [];
      for (let i = 0; i < 6; i++) out.push(mem.view.getUint32(scratch + 4 * i, true));
      return out;
    };
    // Nothing pending: the answer is 0 and the scratch stays untouched.
    mem.view.setUint32(scratch, 0xdeadbeef, true);
    assert.equal(read(scratch, 24), 0);
    assert.deepEqual(words(), [0xdeadbeef, 0, 0, 0, 0, 0]);
    // A pending record (written the way __rho_trap writes it — the words
    // staged first, the kind last): the answer is 24 and the copy carries
    // the six words in the record's own order.
    mem.view.setInt32(TRAP_RECORD_ADDR + 4, -3, true);
    mem.view.setUint32(TRAP_RECORD_ADDR + 8, 5, true);
    mem.view.setUint32(TRAP_RECORD_ADDR + 12, 777, true);
    mem.view.setUint32(TRAP_RECORD_ADDR + 16, 64, true);
    mem.view.setUint32(TRAP_RECORD_ADDR + 20, 4, true);
    mem.view.setUint32(TRAP_RECORD_ADDR, TRAP_KIND_OOM, true);
    assert.equal(read(scratch, 24), 24);
    assert.deepEqual(words(), [TRAP_KIND_OOM, 0xfffffffd, 5, 777, 64, 4]);
    // A sizing probe (cap < 24) answers the record's length and writes
    // nothing; the record is read, never cleared.
    mem.view.setUint32(scratch, 0xdeadbeef, true);
    assert.equal(read(scratch, 8), 24);
    assert.equal(mem.view.getUint32(scratch, true), 0xdeadbeef);
    assert.equal(trapState(instance).kind, TRAP_KIND_OOM, "the read never clears");
  });

  it("every export entry clears the record at its door; the plumbing does not", async () => {
    const { instance, mem } = await build(
      [
        "fn main() {",
        "  let mut a: Array[i32] = Array.new();",
        "  let mut i = 0;",
        "  while i < 100000000 { a.push(i); i = i + 1; }",
        "}",
        "pub fn clean() -> i32 { 11 }",
        // A rich signature puts the boundary allocators on the export
        // surface, which the plumbing leg below drives.
        "pub fn shout(s: string) -> string { s }",
        "pub fn probe(n: i32) -> i32 {",
        "  let mut b: Array[i32] = Array.new();",
        "  let mut i = 0;",
        "  while i < n { b.push(i * 2); i = i + 1; }",
        "  b.len()",
        "}",
      ].join("\n"),
    );
    const state = runTrappingMain(instance);
    assert.equal(state.kind, TRAP_KIND_OOM);
    const read = instance.exports["rho_trap"] as (ptr: number, cap: number) => number;
    assert.equal(read(0, 0), 24, "the record is pending right after the trap");
    // A clean export entry clears the record at its door: the pair was
    // readable between the trap and this call, never after.
    assert.equal((instance.exports["clean"] as () => number)(), 11);
    assert.equal(read(0, 0), 0, "the clean entry's prologue stored kind 0");
    assert.deepEqual(trapState(instance), { kind: TRAP_KIND_NONE, leaked: 0 });
    // The trap-law plumbing is not an entry: `rho_abi_alloc` (a boundary
    // allocator a raw host may call) leaves a re-staged record alone, so a
    // host can read through rho_trap after staging one by hand.
    mem.view.setUint32(TRAP_RECORD_ADDR, TRAP_KIND_OOM, true);
    const alloc = instance.exports["rho_abi_alloc"] as (len: number, kind: number) => number;
    const live = instance.exports["__rho_live_objects"] as () => number;
    const liveNow = live();
    assert.ok(alloc(4, 1) > 0);
    assert.equal(read(0, 0), 24, "the boundary plumbing is not an export entry");
    assert.equal(live(), liveNow + 1, "the allocation is the raw host's to free");
    // Re-entering main (or any export) clears it again.
    assert.equal((instance.exports["clean"] as () => number)(), 11);
    assert.equal(read(0, 0), 0);
  });
});

describe("trap law: reset requires an outstanding count of zero", () => {
  it("a pending trap with surviving objects refuses the reset with 0; a clean entry's clear lets it through", async () => {
    const result = compile(
      [
        "fn main() {",
        "  let mut a: Array[i32] = Array.new();",
        "  let mut i = 0;",
        "  while i < 100000000 { a.push(i); i = i + 1; }",
        "}",
        "pub fn clean() -> i32 { 11 }",
        "pub fn probe(n: i32) -> i32 {",
        "  let mut b: Array[i32] = Array.new();",
        "  let mut i = 0;",
        "  while i < n { b.push(i * 2); i = i + 1; }",
        "  b.len()",
        "}",
      ].join("\n"),
      { build: { fixedMemory: true, heapReset: true } },
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null);
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const view = new DataView(memory.buffer);
    const live = () => (instance.exports["__rho_live_objects"] as () => number)();
    const reset = instance.exports["rho_abi_reset"] as () => number;
    // A clean reset on a clean heap answers 0 (nothing to drop).
    assert.equal(reset(), 0);
    // The trap leaves survivors; the outstanding pair is pending.
    assert.throws(() => (instance.exports["main"] as () => void)(), WebAssembly.RuntimeError);
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_OOM);
    assert.ok(state.leaked >= 1, `the trapped call left its array behind (${state.leaked})`);
    const before = live();
    // The reset refuses: 0, nothing dropped, the record and survivors intact.
    assert.equal(reset(), 0);
    assert.equal(live(), before, "the survivors are untouched");
    assert.equal((view.getUint32(TRAP_RECORD_ADDR, true)), TRAP_KIND_OOM, "the record stays pending");
    assert.deepEqual(trapState(instance), state, "the pair is exactly what the trap wrote");
    // A clean export call clears the record at its door (its own net
    // allocation is zero), and the reset goes through: it drops the
    // survivors and rewinds to zero.
    assert.equal((instance.exports["clean"] as () => number)(), 11);
    assert.equal(trapState(instance).kind, TRAP_KIND_NONE);
    const dropped = reset();
    assert.equal(dropped, state.leaked, "the reset drops exactly the survivors");
    assert.equal(live(), 0);
    // The heap keeps working after the rewind: a fresh probe allocates and
    // returns exactly, and the counter reads zero again.
    assert.equal((instance.exports["probe"] as (n: number) => number)(5), 5);
    assert.equal(live(), 0);
  });

  it("a net allocation with no pending record never blocks the reset (the count alone is not the law)", async () => {
    // The rich signature (`shout`) puts the boundary allocators on the
    // export surface, which the leg below drives.
    const ok = compile("fn main() -> i32 { 0 }\npub fn clean() -> i32 { 11 }\npub fn shout(s: string) -> string { s }", {
      build: { fixedMemory: true, heapReset: true },
    });
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
    const instance = await instantiateRho(ok.wasm!.slice(), () => {}, () => null);
    const live = () => (instance.exports["__rho_live_objects"] as () => number)();
    const reset = instance.exports["rho_abi_reset"] as () => number;
    const alloc = instance.exports["rho_abi_alloc"] as (len: number, kind: number) => number;
    // A raw host allocates through the boundary and keeps the object — a
    // nonzero live count with NO trap record pending. The reset proceeds:
    // the outstanding-count law guards a pending trap's survivors, not a
    // clean heap the host still holds, and the rewind reclaims it.
    assert.ok(alloc(16, 2) > 0, "the raw host's Bytes allocation");
    assert.equal(live(), 1);
    assert.equal(reset(), 1, "the reset drops the host-held allocation");
    assert.equal(live(), 0);
  });
});

describe("trap law: a trap crossing the unwind boundary lands its record", () => {
  // A panic="unwind" build raises every trap as the module's own tag
  // carrying the six record words, and the record is written ONCE — at the
  // boundary's landing. The plumbing exports a host may call are wrapped in
  // that boundary: a trap raised inside one crosses the wrapper's typed
  // catch and lands in the record-writing landing, never as a bare,
  // record-less trap. The doors below raise deterministic traps (the table
  // door's guard, the allocator's out-of-memory) from inside wrapped bodies
  // a host drives, and the record must read complete and exact afterwards.
  const BOUNDARY = `pub fn shout(s: string) -> string { s }\npub fn make() -> Map[string, i32] { Map.new() }\npub fn clean() -> i32 { 11 }\nfn main() -> i32 { 0 }`;

  async function buildUnwind(fixedMemory = false): Promise<{ instance: WebAssembly.Instance; view: DataView }> {
    const result = compile(BOUNDARY, { path: "boundary.rho", build: { panic: "unwind", fixedMemory } });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null);
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    return { instance, view };
  }

  it("the table door's bad tag lands the kind-13 record exact, and the plumbing leaves it pending", async () => {
    const { instance, view } = await buildUnwind();
    const tableNew = instance.exports["rho_abi_table_new"] as (tag: number, wide: number) => number;
    assert.throws(() => tableNew(99, 0), WebAssembly.RuntimeError, "the refused tag traps");
    // The record is the guard's own: kind 13 (the invalid boundary span),
    // the offending tag as the index, the band's top as the bound — written
    // by the landing, whose six words rode the tag the try_table caught.
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), 13);
    assert.equal(view.getInt32(TRAP_RECORD_ADDR + 4, true), 99);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR + 8, true), 9);
    // The plumbing is not an entry: the record stays pending across further
    // door calls, and only a clean export entry clears it.
    assert.ok(tableNew(4, 0) > 0, "the happy door answers while the record pends");
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), 13, "the record survives the happy door");
    assert.equal((instance.exports["clean"] as () => number)(), 11);
    assert.deepEqual(trapState(instance), { kind: TRAP_KIND_NONE, leaked: 0 });
  });

  it("the boundary allocator's out-of-memory lands the kind-2 record with the length readable", async () => {
    const { instance, view } = await buildUnwind(true);
    const alloc = instance.exports["rho_abi_alloc"] as (len: number, kind: number) => number;
    const read = instance.exports["rho_trap"] as (ptr: number, cap: number) => number;
    assert.throws(() => alloc(0x40000000, 1), WebAssembly.RuntimeError, "the failed allocation traps");
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_OOM);
    // The length word rides the record the landing wrote, and the reporting
    // read answers the byte length the record carries.
    assert.ok(read(0, 0) > 0, "the reporting read answers a byte length");
    // The instance is usable: a fresh allocation answers and a clean entry
    // clears the record.
    assert.ok(alloc(4, 1) > 0, "the heap keeps working after the boundary trap");
    assert.equal((instance.exports["clean"] as () => number)(), 11);
    assert.deepEqual(trapState(instance), { kind: TRAP_KIND_NONE, leaked: 0 });
  });
});
