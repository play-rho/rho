import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The word-slot bulk-copy law and the fill-then-overwrite fusion
 * (bulkcopy.ts): a bounds-proven counting loop moving whole 4-byte or
 * 8-byte slots between collections becomes one `__rho_words_copy` /
 * `__rho_wides_copy` call (memory.copy, with the scalar-twin slot loop
 * kept for the one overlap direction memmove would get wrong), and a
 * construction fill (`Array.new(n, v)`) whose fresh buffer a recognized
 * copy loop provably overwrites EVERY cell of becomes the no-fill
 * allocation `__rho_array_alloc_new*` — the whole-window proof. A partial
 * overwrite keeps the fill: the negative pins below hold the
 * conservativeness both in the IR (the fill call survives) and at run
 * time (the untouched cell reads the painted zero, over a free list
 * deliberately seeded with non-zero bytes, so a wrongly fused buffer
 * reads the dirt and reds).
 *
 * The firing set follows the bounds elision's proofs (the `_unchecked`
 * names ARE the proof), exactly like the byte law the bulkcopy-edges
 * file pins:
 * - a loop the elision cannot prove (a too-short destination, an
 *   unguarded parameter bound) keeps its checks and stays scalar — no
 *   helper anywhere;
 * - a heap-typed element (string slots) refuses: the trailing heap flag
 *   is 1, and a reference count cannot survive a bulk move;
 * - mixed widths refuse: a word load feeding a byte store is a value
 *   CONVERSION (the low byte), never a bit move;
 * - the fusion refuses on a smaller count, on a non-zero destination
 *   offset, and on a self-copy — each keeps the painted fill, and the
 *   runs hold the painted cells exactly.
 */

/** Every runtime call name in the module, through nesting. */
function callsOf(ir: { funcs: Array<{ body: unknown[] }> }): string[] {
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
      } else if (instr.k === "blockScope") walk(instr.body);
    }
  };
  for (const fn of ir.funcs) walk(fn.body);
  return out;
}

function compileOk(source: string) {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  assert.ok(result.ir, "expected the lowered IR on the result");
  return result;
}

function fired(source: string): string[] {
  return callsOf(compileOk(source).ir!).filter((name) =>
    name === "__rho_words_copy" ||
    name === "__rho_wides_copy" ||
    name === "__rho_bytes_copy" ||
    name === "__rho_array_alloc_new" ||
    name === "__rho_array_alloc_new8" ||
    name === "__rho_array_alloc_new1" ||
    name === "rho_array_fill_val" ||
    name === "rho_array_fill_val8" ||
    name === "rho_array_fill_val8f" ||
    name === "rho_array_fill_val1",
  );
}

/** The fired helper names inside ONE function's body only (the fusion's
 * per-function law: a construction fill another function keeps is not
 * this function's fill). */
function firedInFn(ir: { funcs: Array<{ name: string; body: unknown[] }> }, fnName: string): string[] {
  const fn = ir.funcs.find((f) => f.name === fnName);
  assert.ok(fn !== undefined, `function ${fnName} exists in the IR`);
  return callsOf({ funcs: [fn!] }).filter((name) =>
    name === "__rho_words_copy" ||
    name === "__rho_wides_copy" ||
    name === "__rho_bytes_copy" ||
    name === "__rho_array_alloc_new" ||
    name === "__rho_array_alloc_new8" ||
    name === "__rho_array_alloc_new1" ||
    name === "rho_array_fill_val" ||
    name === "rho_array_fill_val8" ||
    name === "rho_array_fill_val8f" ||
    name === "rho_array_fill_val1",
  );
}

/** Compile, run main(), return its value and the live-object count. */
async function runMain(source: string): Promise<{ value: number; live: number }> {
  const result = compileOk(source);
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const value = (instance.exports["main"] as () => number)();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  return { value, live };
}

describe("bulkcopy words: the word/wide slot copies fire", () => {
  it("the guarded i32 copy loop rides __rho_words_copy and answers exactly", async () => {
    const src = `fn build(cells: Array[i32], n: i32) -> Array[i32] {
  if n > cells.len() {
    return cells;
  }
  let mut buf: Array[i32] = Array.new(n, 0);
  let mut i = 0;
  while i < n {
    buf[i] = cells[i];
    i += 1;
  }
  return buf;
}
fn main() -> i32 {
  let mut cells: Array[i32] = Array.new(64, 0);
  let mut k = 0;
  while k < 64 {
    cells[k] = k * 3 + 1;
    k += 1;
  }
  let buf = build(cells, 64);
  let mut ck: i64 = 0;
  let mut j = 0;
  while j < 64 {
    ck = ck + (buf[j] as i64);
    j += 1;
  }
  if ck != 6112 {
    return 1;
  }
  return 0;
}`;
    const names = fired(src);
    assert.ok(names.includes("__rho_words_copy"), `word copy fired: ${JSON.stringify(names)}`);
    const { value, live } = await runMain(src);
    assert.equal(value, 0, "the run's checksum holds");
    assert.equal(live, 0, "the run is leak-free");
  });

  it("the f32 twin rides the word copy (bits move, not values)", async () => {
    const src = `fn build(cells: Array[f32], n: i32) -> Array[f32] {
  if n > cells.len() {
    return cells;
  }
  let mut buf: Array[f32] = Array.new(n, 0.0);
  let mut i = 0;
  while i < n {
    buf[i] = cells[i];
    i += 1;
  }
  return buf;
}
fn main() -> i32 {
  let mut cells: Array[f32] = Array.new(32, 0.0);
  let mut k = 0;
  while k < 32 {
    cells[k] = k as i32 as f32 / 8.0;
    k += 1;
  }
  let buf = build(cells, 32);
  let mut ck: i64 = 0;
  let mut j = 0;
  while j < 32 {
    ck = ck + (buf[j].toBits() as i64);
    j += 1;
  }
  if ck != 33176944640 {
    return 1;
  }
  return 0;
}`;
    assert.ok(fired(src).includes("__rho_words_copy"), "the f32 slots ride the word copy");
    const { value, live } = await runMain(src);
    assert.equal(value, 0, "the bit-pattern checksum holds");
    assert.equal(live, 0, "the run is leak-free");
  });

  it("the i64 twin rides __rho_wides_copy", async () => {
    const src = `fn build(cells: Array[i64], n: i32) -> Array[i64] {
  if n > cells.len() {
    return cells;
  }
  let mut buf: Array[i64] = Array.new(n, 0i64);
  let mut i = 0;
  while i < n {
    buf[i] = cells[i];
    i += 1;
  }
  return buf;
}
fn main() -> i32 {
  let mut cells: Array[i64] = Array.new(16, 0i64);
  let mut k = 0;
  while k < 16 {
    cells[k] = (k as i64) * 1000000000i64;
    k += 1;
  }
  let buf = build(cells, 16);
  let mut ck: i64 = 0;
  let mut j = 0;
  while j < 16 {
    ck = ck + buf[j];
    j += 1;
  }
  if ck != 120000000000i64 {
    return 1;
  }
  return 0;
}`;
    assert.ok(fired(src).includes("__rho_wides_copy"), "the wide slots ride the wide copy");
    const { value, live } = await runMain(src);
    assert.equal(value, 0, "the run's checksum holds");
    assert.equal(live, 0, "the run is leak-free");
  });
});

describe("bulkcopy words: the refusals keep the scalar walk", () => {
  it("an unguarded bound rides the one-time prelude's proof, and the prelude keeps the trap", async () => {
    // The bounds elision renames the loop's accesses when its ONE-TIME
    // prelude can carry the first trapping site (`if n > cells.len()`,
    // the per-element record hoisted) — the same route the byte law
    // rides. The rewrite consumes those `_unchecked` names, so the
    // unguarded loop fires; a build longer than the source traps in the
    // prelude exactly as the checked scalar loop would, before any
    // element moves.
    const src = `fn build(cells: Array[i32], n: i32) -> Array[i32] {
  let mut buf: Array[i32] = Array.new(n, 0);
  let mut i = 0;
  while i < n {
    buf[i] = cells[i];
    i += 1;
  }
  return buf;
}
fn main() -> i32 {
  let mut cells: Array[i32] = Array.new(8, 5);
  let buf = build(cells, 100);
  return buf[3];
}`;
    const names = fired(src);
    assert.ok(names.includes("__rho_words_copy"), `the prelude's proof fires the copy: ${JSON.stringify(names)}`);
    const result = compileOk(src);
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    assert.throws(() => (instance.exports["main"] as () => number)(), "the over-long build traps in the prelude");
  });

  it("a heap-typed element refuses (the flag is 1, the counts cannot move)", () => {
    const src = `fn build(cells: Array[string], n: i32) -> Array[string] {
  if n > cells.len() {
    return cells;
  }
  let mut buf: Array[string] = Array.new(n, "");
  let mut i = 0;
  while i < n {
    buf[i] = cells[i];
    i += 1;
  }
  return buf;
}
fn main() -> i32 { 0 }`;
    const names = fired(src);
    assert.equal(names.includes("__rho_words_copy"), false, `heap slots refuse: ${JSON.stringify(names)}`);
  });

  it("mixed widths refuse: a word load feeding a byte store is a conversion", async () => {
    const src = `fn build(cells: Array[i32], n: i32) -> Array[byte] {
  if n > cells.len() {
    return Array.new(0, 0 as byte);
  }
  let mut buf: Array[byte] = Array.new(n, 0 as byte);
  let mut i = 0;
  while i < n {
    buf[i] = cells[i] as byte;
    i += 1;
  }
  return buf;
}
fn main() -> i32 {
  let mut cells: Array[i32] = Array.new(8, 0);
  let mut k = 0;
  while k < 8 {
    cells[k] = 300 + k;
    k += 1;
  }
  let buf = build(cells, 8);
  let mut ck: i64 = 0;
  let mut j = 0;
  while j < 8 {
    ck = ck + (buf[j] as i64);
    j += 1;
  }
  if ck != 380 {
    return 1;
  }
  return 0;
}`;
    const names = fired(src);
    assert.equal(names.includes("__rho_words_copy"), false, `mixed widths refuse: ${JSON.stringify(names)}`);
    assert.equal(names.includes("__rho_bytes_copy"), false, "no byte twin either: the low bytes are a conversion");
    const { value, live } = await runMain(src);
    assert.equal(value, 0, "the low-byte law holds (300..307 truncate to 44..51, sum 380)");
    assert.equal(live, 0, "the run is leak-free");
  });
});

describe("bulkcopy words: the fill-then-overwrite fusion", () => {
  it("a whole-window word copy drops the construction fill (alloc_new beside the word copy)", async () => {
    const src = `fn build(cells: Array[i32], n: i32) -> Array[i32] {
  if n > cells.len() {
    return cells;
  }
  let mut buf: Array[i32] = Array.new(n, 0);
  let mut i = 0;
  while i < n {
    buf[i] = cells[i];
    i += 1;
  }
  return buf;
}
fn main() -> i32 {
  let mut cells: Array[i32] = Array.new(64, 0);
  let mut k = 0;
  while k < 64 {
    cells[k] = k + 1;
    k += 1;
  }
  let buf = build(cells, 64);
  let mut ck: i64 = 0;
  let mut j = 0;
  while j < 64 {
    ck = ck + (buf[j] as i64);
    j += 1;
  }
  if ck != 2080 {
    return 1;
  }
  return 0;
}`;
    const names = fired(src);
    assert.ok(names.includes("__rho_array_alloc_new"), `the fill fused away: ${JSON.stringify(names)}`);
    assert.ok(names.includes("__rho_words_copy"), `the copy stays: ${JSON.stringify(names)}`);
    // Per function: build's construction fill is gone (fused); main's own
    // `Array.new(64, 0)` keeps its fill (its slots are written by a word
    // fill loop, which the byte-only fill recognition refuses).
    const buildNames = firedInFn(compileOk(src).ir!, "build");
    assert.equal(buildNames.includes("rho_array_fill_val"), false, `no construction fill survives in build: ${JSON.stringify(buildNames)}`);
    assert.ok(buildNames.includes("__rho_array_alloc_new") && buildNames.includes("__rho_words_copy"), `build's pair: ${JSON.stringify(buildNames)}`);
    const { value, live } = await runMain(src);
    assert.equal(value, 0, "the run's checksum holds over the unfilled buffer");
    assert.equal(live, 0, "the run is leak-free");
  });

  it("the wide twin fuses to alloc_new8 beside the wides copy", () => {
    const src = `fn build(cells: Array[f64], n: i32) -> Array[f64] {
  if n > cells.len() {
    return cells;
  }
  let mut buf: Array[f64] = Array.new(n, 0.0);
  let mut i = 0;
  while i < n {
    buf[i] = cells[i];
    i += 1;
  }
  return buf;
}
fn main() -> i32 { 0 }`;
    const names = fired(src);
    assert.ok(names.includes("__rho_array_alloc_new8"), `the wide fill fused: ${JSON.stringify(names)}`);
    assert.ok(names.includes("__rho_wides_copy"), `the wide copy stays: ${JSON.stringify(names)}`);
  });

  it("the byte twin fuses to alloc_new1 beside the bytes copy", () => {
    const src = `fn build(cells: Array[byte], n: i32) -> Array[byte] {
  if n > cells.len() {
    return cells;
  }
  let mut buf: Array[byte] = Array.new(n, 0 as byte);
  let mut i = 0;
  while i < n {
    buf[i] = cells[i];
    i += 1;
  }
  return buf;
}
fn main() -> i32 { 0 }`;
    const names = fired(src);
    assert.ok(names.includes("__rho_array_alloc_new1"), `the byte fill fused: ${JSON.stringify(names)}`);
    assert.ok(names.includes("__rho_bytes_copy"), `the byte copy stays: ${JSON.stringify(names)}`);
  });
});

describe("bulkcopy words: the negative pins — a partial overwrite keeps the fill", () => {
  it("a smaller count keeps rho_array_fill_val and the painted tail reads zero over seeded dirt", async () => {
    // The free list is seeded with non-zero bytes first (a dropped array
    // whose slots hold 1..64): the allocator hands the same size class
    // back, so a WRONGLY fused buffer's untouched tail reads the dirt and
    // reds. The law keeps the fill, so the tail reads the painted zero.
    const src = `fn build(cells: Array[i32], n: i32, half: i32) -> Array[i32] {
  if n > cells.len() {
    return cells;
  }
  if half > n {
    return cells;
  }
  let mut buf: Array[i32] = Array.new(n, 0);
  let mut i = 0;
  while i < half {
    buf[i] = cells[i];
    i += 1;
  }
  return buf;
}
fn main() -> i32 {
  let mut noisy: Array[i32] = Array.new(64, 0);
  let mut s = 0;
  while s < 64 {
    noisy[s] = s + 1;
    s += 1;
  }
  let mut cells: Array[i32] = Array.new(64, 0);
  let mut k = 0;
  while k < 64 {
    cells[k] = k + 100;
    k += 1;
  }
  let buf = build(cells, 64, 32);
  let mut j = 32;
  while j < 64 {
    if buf[j] != 0 {
      return 1;
    }
    j += 1;
  }
  if buf[0] != 100 || buf[31] != 131 {
    return 1;
  }
  return 0;
}`;
    const names = fired(src);
    assert.ok(names.includes("rho_array_fill_val"), `the fill survives a partial overwrite: ${JSON.stringify(names)}`);
    assert.equal(names.includes("__rho_array_alloc_new"), false, `no fusion on a smaller count: ${JSON.stringify(names)}`);
    const { value, live } = await runMain(src);
    assert.equal(value, 0, "the painted tail reads zero (head copied, tail painted)");
    assert.equal(live, 0, "the run is leak-free");
  });

  it("a non-zero destination offset keeps the fill and the painted head reads zero", async () => {
    const src = `fn build(cells: Array[i32], n: i32) -> Array[i32] {
  if n > cells.len() {
    return cells;
  }
  if n > 62 {
    return cells;
  }
  let mut buf: Array[i32] = Array.new(n + 1, 0);
  let mut i = 0;
  while i < n {
    buf[i + 1] = cells[i];
    i += 1;
  }
  return buf;
}
fn main() -> i32 {
  let mut cells: Array[i32] = Array.new(32, 0);
  let mut k = 0;
  while k < 32 {
    cells[k] = k + 7;
    k += 1;
  }
  let buf = build(cells, 32);
  if buf[0] != 0 {
    return 1;
  }
  if buf[1] != 7 || buf[32] != 38 {
    return 1;
  }
  return 0;
}`;
    const names = fired(src);
    assert.ok(names.includes("rho_array_fill_val"), `the fill survives an offset window: ${JSON.stringify(names)}`);
    assert.equal(names.includes("__rho_array_alloc_new"), false, `no fusion on an offset window: ${JSON.stringify(names)}`);
    const { value, live } = await runMain(src);
    assert.equal(value, 0, "the painted head reads zero (offset cells copied)");
    assert.equal(live, 0, "the run is leak-free");
  });

  it("a self-copy keeps the fill (an unfilled read would see the dirt)", async () => {
    const src = `fn main() -> i32 {
  let mut buf: Array[i32] = Array.new(16, 0);
  let n = buf.len();
  let mut i = 0;
  while i < n {
    buf[i] = buf[i];
    i += 1;
  }
  let mut j = 0;
  while j < n {
    if buf[j] != 0 {
      return 1;
    }
    j += 1;
  }
  return 0;
}`;
    const names = fired(src);
    assert.ok(names.includes("rho_array_fill_val"), `the fill survives a self-copy: ${JSON.stringify(names)}`);
    assert.equal(names.includes("__rho_array_alloc_new"), false, `no fusion on a self-copy: ${JSON.stringify(names)}`);
    const { value, live } = await runMain(src);
    assert.equal(value, 0, "the painted cells read zero");
    assert.equal(live, 0, "the run is leak-free");
  });
});
