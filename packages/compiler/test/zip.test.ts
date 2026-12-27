import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  format,
  formatResult,
  instantiateRho,
  MAP_MUTATED_TRAP_MESSAGE,
  TRAP_KIND_MAP_MUTATED,
  TRAP_RECORD_ADDR,
} from "../src/index.js";

// `for a, b in xs, ys` — the two-sequence zip form:
// - the header's two names are element bindings, one per sequence,
//   position-wise to the shorter side;
// - both sequences evaluate once, in order, at loop entry;
// - each side keeps its own single-sequence iteration law (arrays read live
//   through the entry window, tables fail-fast on their modification
//   counter, strings decode in place, Bytes read the entry length);
// - the index form (`for i, v in xs`) is unchanged; every zip header that
//   lacks its second sequence or names an unrideable side refuses, naming
//   the zip spelling.
//
// Every program compiles through the real pipeline, runs in-process, returns
// an exact value and ends with zero live objects.

const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runMain(source: string): Promise<{ value: unknown; liveObjects: number }> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const { instance } = await WebAssembly.instantiate(result.wasm.slice(), IMPORTS);
  const main = instance.exports["main"] as () => unknown;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  return { value, liveObjects: live() };
}

function expectMain(source: string, want: unknown): void {
  it(
    source.split("\n").filter((l) => l.trim() && !l.trim().startsWith("//"))[0]?.trim() ?? "main",
    async () => {
      const { value, liveObjects } = await runMain(source);
      if (typeof want === "bigint" || typeof want === "number" || typeof want === "boolean") {
        assert.equal(BigInt(value as number | bigint), BigInt(want as number | bigint));
      } else {
        assert.deepEqual(value, want);
      }
      assert.equal(liveObjects, 0, "leaked objects");
    },
  );
}

function expectDiag(source: string, message: string, code: string): void {
  const result = check(source);
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected diagnostic '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
  );
  assert.equal(hit.code, code, `wrong code for '${message}'`);
}

describe("zip: runs, position-wise to the shorter side", () => {
  expectMain(
    "fn main() -> i32 {\n  let xs = [1, 2, 3];\n  let ys = [2, 3, 4];\n  let mut acc = 0;\n  for a, b in xs, ys {\n    acc += a * b;\n  }\n  acc\n}\n",
    20,
  );

  expectMain(
    "fn main() -> i32 {\n  let xs = [10, 20, 30];\n  let ys = [1, 2];\n  let mut acc = 0;\n  for a, b in xs, ys {\n    acc += a * b;\n  }\n  acc\n}\n",
    50,
  );

  expectMain(
    // The shorter side decides; an empty side zips zero times.
    "fn main() -> i32 {\n  let mut n = 0;\n  for a, b in [1, 2, 3], Array.new[i32]() {\n    n += 1;\n  }\n  n\n}\n",
    0,
  );

  expectMain(
    // Both sequences evaluate once, in order: the log records 1 then 2,
    // then the single iteration's dot.
    "fn order() -> string {\n  let mut log = \"\";\n  let mk = fn (tag: string) -> Array[i32] {\n    log = log + tag;\n    return [1];\n  };\n  for a, b in mk(\"1\"), mk(\"2\") {\n    log = log + \".\";\n  }\n  log\n}\nfn main() -> i32 {\n  order().len()\n}\n",
    3,
  );

  expectMain(
    // Heap element types on both sides move out of their reads, one owner
    // per binding per iteration, and the run stays leak-free.
    "fn main() -> i32 {\n  let xs = [\"a\", \"b\"];\n  let ys = [1, 2, 3];\n  let mut acc = 0;\n  for w, n in xs, ys {\n    acc += n + w.len();\n  }\n  acc\n}\n",
    5,
  );
});

describe("zip: the sides keep their single-sequence laws", () => {
  expectMain(
    // A Map side rides the live table walk (slot order, hash-determined —
    // the sum is order-free), the array side the entry window.
    "fn main() -> i32 {\n  let mut m: Map[i32, i32] = Map.new();\n  m.set(1, 10);\n  m.set(2, 20);\n  let mut acc = 0;\n  for kv, y in m, [7, 7, 7, 7] {\n    acc += kv.1 + y;\n  }\n  acc\n}\n",
    44,
  );

  expectMain(
    // A string side decodes in place to the shorter side (hé = 2 scalars).
    "fn main() -> i32 {\n  let mut total = 0;\n  for c, x in \"hé\", [1, 2, 3, 4, 5] {\n    total += x;\n  }\n  total\n}\n",
    3,
  );

  expectMain(
    // A Bytes side reads its entry length.
    "fn main() -> i32 {\n  let mut total = 0;\n  for b, x in b\"\\x01\\x02\", [100, 200, 300] {\n    total += x;\n  }\n  total\n}\n",
    300,
  );

  expectMain(
    // A Set side walks its live slots; the array side's window decides the
    // count when the set is longer.
    "fn main() -> i32 {\n  let mut s: Set[i32] = Set.new();\n  s.add(2);\n  s.add(4);\n  s.add(6);\n  let mut acc = 0;\n  for x, y in s, [1, 1, 1, 1, 1, 1] {\n    acc += x;\n  }\n  acc\n}\n",
    12,
  );

  it("a table side's modification counter trips under zip (the fail-fast rule extends)", async () => {
    const source = "fn main() -> i32 {\n  let mut s: Set[i32] = Set.new();\n  s.add(5);\n  s.add(7);\n  for x, c in s, \"ab\" {\n    s.add(9);\n  }\n  0\n}\n";
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      // The trap is the point.
    }
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const view = new DataView(memory.buffer);
    const kind = view.getUint32(TRAP_RECORD_ADDR, true);
    assert.equal(kind, TRAP_KIND_MAP_MUTATED, "the kind-11 record fills");
    // index = the generation the loop recorded at entry; length = the
    // counter after the body's add bumped it.
    assert.equal(view.getInt32(TRAP_RECORD_ADDR + 4, true), 2);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR + 8, true), 3);
    // The record names the check's own site — the zip side whose check
    // discovered the change (the same "where the check ran" law every
    // record kind follows; the side's iterable expression is that site).
    const offset = view.getUint32(TRAP_RECORD_ADDR + 12, true);
    const sideSpan = source.indexOf("in s") + 3;
    assert.equal(source.slice(sideSpan, sideSpan + 1), "s", "the side iterable's span");
    assert.equal(offset, sideSpan, "the discovering side's check site");
    const msgPtr = view.getUint32(TRAP_RECORD_ADDR + 16, true);
    const msgLen = view.getUint32(TRAP_RECORD_ADDR + 20, true);
    const bytes = new Uint8Array(memory.buffer, msgPtr, msgLen);
    assert.equal(new TextDecoder().decode(bytes), MAP_MUTATED_TRAP_MESSAGE);
    // No live-object law here: the trap abandons the wasm stack without
    // running any drop code, so the tables the loop held stay live (the
    // same answer every mid-loop trap record leaves behind).
  });

  expectMain(
    // A no-op add (the element is already held) bumps nothing and never
    // trips the walk — the same silence the single-sequence law keeps. Two
    // set elements so the second iteration's mod check actually runs.
    "fn main() -> i32 {\n  let mut s: Set[i32] = Set.new();\n  s.add(5);\n  s.add(7);\n  let mut n = 0;\n  for x, c in s, \"ab\" {\n    s.add(5);\n    n += 1;\n  }\n  n\n}\n",
    2,
  );
});

describe("zip: composes with labels, continue, mut, wildcards", () => {
  expectMain(
    "fn main() -> i32 {\n  let mut acc = 0;\n  let mut passes = 0;\n  outer: for a, b in [1, 2, 3], [10, 20, 30] {\n    passes += 1;\n    if a == 2 {\n      continue outer;\n    }\n    acc += b;\n  }\n  acc + passes\n}\n",
    43,
  );

  expectMain(
    "fn main() -> i32 {\n  let mut firstBig = 0;\n  outer: for a, b in [1, 2, 3], [10, 20, 30] {\n    if b >= 20 {\n      firstBig = b;\n      break outer;\n    }\n  }\n  firstBig\n}\n",
    20,
  );

  expectMain(
    // The header's one `mut` relaxes both element bindings (writes through
    // them under the one mutability law).
    "fn main() -> i32 {\n  let rows = [[1], [2]];\n  let ys = [10, 20];\n  for mut a, b in rows, ys {\n    a.push(b);\n  }\n  rows[0].len() * 10 + rows[1].len()\n}\n",
    22,
  );

  expectMain(
    "fn main() -> i32 {\n  let mut n = 0;\n  for a, _ in [1, 2], [5, 6] {\n    n += a;\n  }\n  n\n}\n",
    3,
  );

  expectMain(
    // A zip inside a value loop: the zip's result lands in a binding the
    // loop's own `break EXPR;` hands out (a break inside the zip targets
    // the zip, which exits with no value).
    "fn main() -> i32 {\n  loop {\n    let mut found = -1;\n    for a, b in [1, 2], [10, 20] {\n      if a * b > 15 {\n        found = a * b;\n      }\n    }\n    break found;\n  }\n}\n",
    40,
  );
});

describe("zip: refusals, exactly worded", () => {
  it("one name with two sequences names the zip spelling", () => {
    expectDiag(
      "fn main() -> i32 {\n  for v in [1, 2], [3] {\n    print(v);\n  }\n  0\n}\n",
      "the zip form binds one name per sequence: 'for a, b in xs, ys' — a single name iterates one sequence",
      "E0100",
    );
  });

  it("a range side refuses: a range's counter is its own loop variable", () => {
    expectDiag(
      "fn main() -> i32 {\n  let ys = [1];\n  for a, b in 0..2, ys {\n    print(a);\n  }\n  0\n}\n",
      "the zip form iterates collections: a range's counter is its own loop variable — write 'for a, b in xs, ys' over two collections, or a plain range for-loop beside one",
      "E0207",
    );
  });

  it("a range as the second side refuses with the same law", () => {
    expectDiag(
      "fn main() -> i32 {\n  let xs = [1];\n  for a, b in xs, 0..2 {\n    print(a);\n  }\n  0\n}\n",
      "the zip form iterates collections: a range's counter is its own loop variable — write 'for a, b in xs, ys' over two collections, or a plain range for-loop beside one",
      "E0207",
    );
  });

  it("a fixed array side refuses: the zip rides the index loop", () => {
    expectDiag(
      "fn main() -> i32 {\n  let fx: [i32; 2] = [1, 2];\n  let ys = [1];\n  for a, b in fx, ys {\n    print(a);\n  }\n  0\n}\n",
      "the zip form rides the index loop: a fixed array's 'for' unrolls element-wise — iterate it alone ('for v in arr') or through a slice",
      "E0207",
    );
  });

  it("an uniterable side refuses with the iterate law", () => {
    expectDiag(
      "fn main() -> i32 {\n  for a, b in [1], 7 {\n    print(a);\n  }\n  0\n}\n",
      "cannot iterate a value of type 'i32'; only Array[T] values, Set[T] values, Map[K, V] values, Bytes values, string values and integer ranges can be iterated — a value whose type implements the iterator trait ('Iterator': an associated 'type Item' plus 'fn next(mut self) -> Option[Item]') iterates through 'for' as well",
      "E0207",
    );
  });
});

describe("zip: the index form is unchanged", () => {
  expectMain(
    // `for i, v in xs` stays the index form: one sequence, the first name
    // the immutable i32 counter.
    "fn main() -> i32 {\n  let mut acc = 0;\n  for i, v in [5, 6, 7] {\n    acc += i * v;\n  }\n  acc\n}\n",
    20,
  );

  it("a third sequence refuses naming the two-side law", () => {
    const result = check(
      "fn main() -> i32 {\n  for a, b in [1], [2], [3] {\n    print(a);\n  }\n  0\n}\n",
    );
    assert.ok(
      result.diagnostics.some((d) => d.message.includes("only two sequences zip")),
      JSON.stringify(result.diagnostics),
    );
  });
});

describe("zip: formatter", () => {
  it("prints the zip header back, idempotently, comments intact", () => {
    const src =
      "fn main() -> i32 {\n  // before\n  let mut acc = 0;\n  // header comment\n  outer: for a, b in [1, 2], [10, 20] {\n    // inside\n    acc += a * b; // tail\n  }\n  // after\n  acc\n}\n";
    const once = format(src);
    assert.equal(formatResult(src).unplacedComments, 0, "all comments placed");
    assert.ok(once.includes("outer: for a, b in [1, 2], [10, 20] {"), once);
    assert.equal(format(once), once, "fmt-of-fmt idempotent");
    const result = compile(once);
    assert.equal(result.ok, true, "formatted output compiles");
  });
});
