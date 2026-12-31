import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  instantiateRho,
  ALLOC_LOG_STATE_ADDR,
  ALLOC_LOG_ENTRY_SIZE,
  IrModule,
} from "../src/index.js";

/**
 * The alloc-log side table (`EmitOptions.allocLog` — `[build] alloc-log`,
 * implied by debug builds): every `rho_alloc` files (address, type tag,
 * allocation site) in a bump-reserved open-addressing table whose state
 * cells sit at the fixed address ALLOC_LOG_STATE_ADDR, and the disposal walk
 * tombstones the entry. The laws pinned here:
 * - a leaking program's live entries name the leaked type tags and the exact
 *   source offsets of the allocating expressions (the leak report's data);
 * - a clean program leaves zero live entries and the tombstones behind;
 * - churn past the initial capacity rehashes and stays consistent;
 * - a build without the flag carries no table (the state cells stay zero)
 *   and compiles byte-identical to the default build;
 * - the alloc-log build's own bytes are stable across compiles.
 *
 * The reads go through the same memory layout the host's leak report walks:
 * the four state words, then `cap` 12-byte entries keyed by block address.
 */
async function runWithLog(source: string): Promise<{
  live: number;
  used: number;
  tombs: number;
  cap: number;
  entries: { ptr: number; tag: number; site: number }[];
  instance: WebAssembly.Instance;
}> {
  const result = compile(source, { build: { allocLog: true } });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  (instance.exports["main"] as () => unknown)();
  const liveExport = instance.exports["__rho_live_objects"] as () => number;
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const view = new DataView(memory.buffer);
  const base = view.getUint32(ALLOC_LOG_STATE_ADDR, true);
  const cap = view.getUint32(ALLOC_LOG_STATE_ADDR + 4, true);
  const used = view.getUint32(ALLOC_LOG_STATE_ADDR + 8, true);
  const tombs = view.getUint32(ALLOC_LOG_STATE_ADDR + 12, true);
  const entries: { ptr: number; tag: number; site: number }[] = [];
  if (base !== 0 && cap !== 0) {
    for (let slot = 0; slot < cap; slot++) {
      const entry = base + slot * ALLOC_LOG_ENTRY_SIZE;
      const ptr = view.getUint32(entry, true);
      if (ptr === 0 || ptr === 0xffffffff) continue;
      entries.push({
        ptr,
        tag: view.getUint32(entry + 4, true),
        site: view.getUint32(entry + 8, true),
      });
    }
  }
  return { live: liveExport(), used, tombs, cap, entries, instance };
}

/** The type ids of a program's structs and enums, by name, from its IR. */
function typeIds(ir: IrModule | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of ir?.structs ?? []) out.set(s.name, s.typeId);
  for (const e of ir?.enums ?? []) out.set(e.name, e.typeId);
  return out;
}

describe("alloc-log: the leak report's side table", () => {
  const LEAK = `struct Node { next: Option[Node] }
fn main() -> i32 {
  let mut a = Node { next: None };
  let mut b = Node { next: None };
  a.next = Some(b);
  b.next = Some(a);
  0
}`;

  it("a leaking cycle's live entries name the type tags and the allocation sites", async () => {
    const { live, used, entries } = await runWithLog(LEAK);
    // The two Nodes are stranded: the counts hold each other at one, so
    // nothing reaches zero. The `Some(...)` values ride the nullable-pointer
    // repr (Option[Node] takes the niche — 0 is None, the payload pointer is
    // Some), so no wrapper object is ever allocated and the cycle strands
    // exactly the two pointees. The guarded inline enum lever never reaches
    // here: its machinery knob refuses Option/Result instances outright, so
    // the Option def keeps master's niche repr and the niche law stands.
    assert.equal(live, 2);
    assert.equal(used, 2, "the table's live entries count what the leak counter counts");
    const ids = typeIds((await compile(LEAK, { build: { allocLog: true } })).ir);
    const nodeTag = ids.get("Node")!;
    const optionTag = ids.get("Option[Node]")!;
    const byTag = new Map<number, number[]>();
    for (const e of entries) {
      const sites = byTag.get(e.tag) ?? [];
      sites.push(e.site);
      byTag.set(e.tag, sites);
    }
    // Two Nodes, allocated at the two struct literals (lines 3 and 4 — the
    // offsets the IR stamped on the allocStruct instructions).
    assert.deepEqual(byTag.get(nodeTag)!.sort((a, b) => a - b), [68, 103]);
    // The niche repr allocates no Option object: no entry names the
    // Option[Node] tag, at the `Some(...)` sites or anywhere else.
    assert.equal(byTag.get(optionTag), undefined, "no wrapper object ever files an entry");
  });

  it("a clean program ends with zero live entries and the tombstones behind", async () => {
    const CLEAN = `struct Node { n: i32 }
fn main() -> i32 {
  let a = Node { n: 1 };
  if a.n != 1 {
    return 1;
  }
  0
}`;
    const { live, used, entries } = await runWithLog(CLEAN);
    assert.equal(live, 0);
    assert.equal(used, 0);
    // Every entry the run filed was tombstoned (the death walk removed it);
    // a physical pass sees no live entry left.
    assert.equal(entries.length, 0);
  });

  it("a freed block's address is reusable: its entry moves, never duplicates", async () => {
    // `keep = Item { ... }` reuses the dropped block's address for the next
    // Item; the table must hold exactly one live entry for it at any time —
    // the old entry was tombstoned at the death, the new one filed at the
    // alloc — and end at zero live entries when the program drops everything.
    const CHURN = `struct Item { v: i32 }
fn main() -> i32 {
  let mut keep = Item { v: -1 };
  let mut i = 0;
  while i < 300 {
    keep = Item { v: i };
    i += 1;
  }
  0
}`;
    const { live, used } = await runWithLog(CHURN);
    assert.equal(live, 0);
    assert.equal(used, 0);
  });

  it("churn past the initial capacity rehashes and stays consistent", async () => {
    // The first table holds 64 entries; growth doubles it. A hundred leaking
    // mutual pairs (200 objects under the nullable-pointer repr — the
    // Option[P] wrappers never allocate) survive every rehash with their
    // counts intact.
    const GROW = `struct P { q: Option[P] }
fn main() -> i32 {
  let mut i = 0;
  while i < 100 {
    let mut a = P { q: None };
    let mut b = P { q: None };
    a.q = Some(b);
    b.q = Some(a);
    i += 1;
  }
  0
}`;
    const { live, used } = await runWithLog(GROW);
    // The exact count the leak counter reports is the count the table
    // reports — through every rehash.
    assert.equal(live, used, "the table's used count tracks __rho_live_objects exactly");
    assert.equal(live, 200, "each iteration strands one mutual pair");
    assert.ok(used > 64, "the run crossed the initial capacity and rehashed");
  });

  it("a rehash under churn carries live entries only — tombstones never ride a growth", async () => {
    // The growth-with-tombstones shape: the holder keeps dying and being
    // refilled while same-round junk keeps dying too, so the first rehash
    // fires with tombstones in the table. The fresh array must carry real
    // addresses only — a tombstone copied forward sits uncounted while its
    // slot is occupied, the tomb count drifts negative on the first reuse,
    // and the load law under-fires until a probe runs past the last empty
    // slot (on regression this run spins).
    const CHURN = `struct Item { v: i32 }
fn main() -> i32 {
  let mut keep = Item { v: -1 };
  let mut i = 0;
  while i < 300 {
    keep = Item { v: i };
    let junk = Item { v: i + 1 };
    i += 1;
  }
  0
}`;
    const { live, used, tombs, cap, entries } = await runWithLog(CHURN);
    assert.equal(live, 0, "every Item dies before main returns");
    assert.equal(used, live, "the table's used count tracks the live set through every rehash");
    assert.equal(entries.length, used, "the physical scan finds exactly the entries the counter counts");
    // The honest tomb count: deaths since the last rehash. A negative drift
    // reads back huge through the unsigned cell — this pin is what the
    // ghost-tombstone bug broke.
    assert.ok(tombs <= cap, `the tomb count stays inside the table: ${tombs} vs cap ${cap}`);
    assert.ok(tombs + used <= cap, "used + tombs never exceed the capacity");
  });

  it("a build without the flag carries no table and compiles byte-identical to the default", async () => {
    const SOURCE = `struct Node { n: i32, next: Option[Node] }
fn main() -> i32 {
  let a = Node { n: 1, next: None };
  if a.n != 1 {
    return 1;
  }
  0
}`;
    const plain = compile(SOURCE);
    const explicitOff = compile(SOURCE, { build: { allocLog: false } });
    assert.equal(plain.ok, true);
    assert.equal(explicitOff.ok, true);
    assert.deepEqual(
      [...plain.wasm!],
      [...explicitOff.wasm!],
      "allocLog: false compiles byte-identical to the flag's absence",
    );
    const instance = await instantiateRho(plain.wasm!.slice(), () => {});
    (instance.exports["main"] as () => unknown)();
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    // No log: the state cells stay zeroed — the host reads "no allocation
    // log" and the report names the build flags.
    assert.equal(view.getUint32(ALLOC_LOG_STATE_ADDR, true), 0);
    assert.equal(view.getUint32(ALLOC_LOG_STATE_ADDR + 4, true), 0);
  });

  it("the alloc-log build compiles byte-stable across runs", async () => {
    // The node escapes into an array store, so the allocation survives
    // escape promotion and the log table has a site to file — an unused
    // constructor would dissolve into frame slots, and since the whole-value
    // move widening a by-value call argument dissolves too (`sink(a)` copies
    // the slots into the callee's frame), both builds would go alloc-free,
    // identical. Only a genuinely escaping use pins the log table here.
    const source = `struct Node { n: i32 }\nfn main() -> i32 { let mut xs: Array[Node] = Array.new(); let a = Node { n: 1 }; xs.push(a); xs.get(0).n }`;
    const first = compile(source, { build: { allocLog: true } });
    const second = compile(source, { build: { allocLog: true } });
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.deepEqual([...first.wasm!], [...second.wasm!]);
    // And the log build is NOT the release build: the table code is there.
    const plain = compile(source);
    assert.notDeepEqual([...first.wasm!], [...plain.wasm!]);
    // The whole-value move's flip side: a struct consumed only by a by-value
    // call argument dissolves into frame slots in BOTH builds — alloc-free,
    // byte-identical, no table to file into.
    const argOnly = `struct Node { n: i32 }\nfn sink(n: Node) -> i32 { n.n }\nfn main() -> i32 { let a = Node { n: 1 }; sink(a) }`;
    const argLog = compile(argOnly, { build: { allocLog: true } });
    const argPlain = compile(argOnly);
    assert.equal(argLog.ok, true);
    assert.deepEqual([...argLog.wasm!], [...argPlain.wasm!]);
  });

  it("the spec-string float formatters validate and answer under the alloc-log build", async () => {
    // The regression this holds: the hand-rolled runtime formatters in
    // wasm/fmt_spec.ts called `rho_alloc` with two arguments where the
    // alloc-log signature takes three (size, type tag, site), and every
    // module that pulled a float spec helper in failed to validate at
    // instantiate — the shape `rho test tests/examples` compiles (the
    // leak-fail default's alloc-log build), where the failure surfaced as
    // `rho_fmt_f64_fixed ... not enough arguments on the stack for call
    // (need 3, got 2)`. Both families the builders emit — the fixed digits
    // and the scientific — must compile, validate and answer exactly. The
    // values ride a loop so no piece folds to a constant: a folded
    // interpolation would drop the helper from the module and the pin
    // would silently stop covering.
    const source = [
      "fn main() -> i32 {",
      "  let mut pi = 3.14159;",
      "  let mut big = 1.0;",
      "  let mut i = 0;",
      "  while i < 1 {",
      "    pi += 0.0000001;",
      "    big = big * 1e21;",
      "    i += 1;",
      "  }",
      '  let mut out = "|${pi:.2}|${pi:08.2}|${pi:+.2}|";',
      '  out += "\\n|${big:e}|${big:E}|";',
      "  print(out);",
      "  0",
      "}",
    ].join("\n");
    const result = compile(source, { build: { allocLog: true } });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
    let printed = "";
    const instance = await instantiateRho(result.wasm!.slice(), (text) => {
      printed += text;
    });
    (instance.exports["main"] as () => unknown)();
    assert.equal(
      printed,
      "|3.14|00003.14|+3.14|\n|1e21|1E21|",
      "the fixed and scientific spec formatters answer under the alloc-log build",
    );
  });
});
