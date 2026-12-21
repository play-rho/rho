/**
 * The trap law (item 128), end to end through the real pipeline: a trap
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
    // The record stays pending across clean calls (write-on-trap; only
    // main's re-entry clears it), so the host reads the pair right after
    // the trap; the leaked difference now reads against the probe's own
    // entry — its net allocation, zero.
    assert.equal(mem.entry(), state.leaked, "the probe's entry re-recorded the live count");
    assert.deepEqual(trapState(instance), { kind: TRAP_KIND_OOM, leaked: 0 });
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
});
