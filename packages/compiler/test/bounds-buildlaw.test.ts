import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  instantiateRho,
  TRAP_KIND_INDEX_OOB,
  TRAP_RECORD_ADDR,
  offsetToLineCol,
} from "../src/index.js";

/**
 * Adversarial coverage for the build-loop exact-length law (the substrate's
 * bounds pass, oir/facts.ts's `buildLengthsOf` + oir/bounds.ts's route A/B
 * consumption): a heap array whose only mutation is one push inside a strict
 * ascending step-1 counting loop holds exactly its bound's length once the
 * loop exits, and later accesses below that proven length read dead checks.
 *
 * Every face here attacks one clause of the law's strictness and holds the
 * answer to the observable: either the proof refuses and the checked
 * spelling's first out-of-bounds access still traps with its exact record
 * (kind, index, length, and the offset mapping back to the failing access's
 * own source text — the first-trapping-site law), or the proof fires and the
 * run computes the exact push semantics. A fact that fired on a conditional
 * push, transferred to an untied receiver, or swept a mid-build mutation
 * would swallow one of these traps or shift one of these values — the trap
 * parity is the pin.
 *
 * The untied faces ride the one-time prelude (route B's mixed window): the
 * sites rename under a runtime guard comparing the receiver's actual length
 * against the bound, so the module still traps exactly where the checked
 * spelling traps. The pins assert the trap, never the rename — the rename is
 * the prelude's own coverage (bounds.test.ts's prelude pins), not this law's.
 */

interface TrapView {
  kind: number;
  index: number;
  length: number;
  offset: number;
}

/** Compile, run main, expect a trap, read the record the module left. */
async function trapRecord(source: string): Promise<TrapView> {
  const result = compile(source);
  assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  assert.throws(() => (instance.exports["main"] as () => unknown)(), /unreachable/, "main must trap");
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const view = new DataView(memory.buffer);
  return {
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
    offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
  };
}

/** Compile, run main, return its value; RC balance must verify. */
async function runMain(source: string): Promise<unknown> {
  const result = compile(source);
  assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
  assert.ok(result.rcVerify?.ok, "RC balance must verify");
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  return (instance.exports["main"] as () => unknown)();
}

/** The guarded build both conditional-push faces share: a holds [0, 1]
 * (length 2) while the bound n reads 5. */
const guardedBuild = `fn main() -> i32 {
  let n = 5;
  let mut flag = 1;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    if flag == 1 {
      a.push(i);
    }
    if i == 1 {
      flag = 0;
    }
    i += 1;
  }
`;

describe("bounds: the build law refuses the conditional push (the fact is count-exact)", () => {
  it("a push under a guard inside the loop: the consumer keeps its check and traps at the length", async () => {
    // The law's shape demands one unconditional push per iteration; the
    // guard's branch in the body frame voids it (length 2 against the bound
    // 5). A fact that accepted the conditional push would elide the
    // consumer's get and the reads past the length would return garbage
    // with no trap — the record names the first one instead.
    const source = `${guardedBuild}
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a.get(j);
    j += 1;
  }
  s
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 2, "the first out-of-bounds index is the length itself");
    assert.equal(rec.length, 2, "the actual length the guarded build left");
    const loc = offsetToLineCol(source, rec.offset);
    const site = source.indexOf("a.get(j)");
    assert.ok(site >= 0, "the pinned access text is present");
    assert.equal(loc.line, offsetToLineCol(source, site).line,
      "the record's offset maps to the access's own line");
    assert.equal(source.slice(rec.offset, rec.offset + 8).startsWith("a.get(j)"), true);
  });

  it("a compound condition that skips pushes (i < n && i < 3): the check stays, the trap names (3, 3)", async () => {
    // The second conjunct can end the loop early: three pushes against the
    // bound 5. The induction record reads the branch's whole condition, so
    // the shape is not the law's — and a fact that read only the first
    // conjunct would prove length 5.
    const source = `fn main() -> i32 {
  let n = 5;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n && i < 3 {
    a.push(i);
    i += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a.get(j);
    j += 1;
  }
  s
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 3);
    assert.equal(rec.length, 3);
    const loc = offsetToLineCol(source, rec.offset);
    const site = source.indexOf("a.get(j)");
    assert.ok(site >= 0, "the pinned access text is present");
    assert.equal(loc.line, offsetToLineCol(source, site).line,
      "the record's offset maps to the access's own line");
    assert.equal(source.slice(rec.offset, rec.offset + 8).startsWith("a.get(j)"), true);
  });

  it("a flag conjunct a parameter can drop (guard(5, 0)): the zero-trip build traps at index 0", async () => {
    // The build loop never runs (the flag is 0 before the first test), the
    // length is 0, and the consumer's first read is out of bounds at once.
    const source = `fn guard(n: i32, flag: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n && flag == 1 {
    a.push(i);
    i += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a.get(j);
    j += 1;
  }
  s
}
fn main() -> i32 {
  guard(5, 0)
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 0);
    assert.equal(rec.length, 0);
    const loc = offsetToLineCol(source, rec.offset);
    const site = source.indexOf("a.get(j)");
    assert.ok(site >= 0, "the pinned access text is present");
    assert.equal(loc.line, offsetToLineCol(source, site).line,
      "the record's offset maps to the access's own line");
    assert.equal(source.slice(rec.offset, rec.offset + 8).startsWith("a.get(j)"), true);
  });

  it("a continue that skips the push mid-loop: the check stays, the trap names (4, 4)", async () => {
    // The skipped iteration leaves a hole: a holds [0, 1, 3, 4] (length 4)
    // against the bound 5. The continue edge is also not a natural latch,
    // the law's own latch clause.
    const source = `fn main() -> i32 {
  let n = 5;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    if i == 2 {
      i += 1;
      continue;
    }
    a.push(i);
    i += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a.get(j);
    j += 1;
  }
  s
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 4);
    assert.equal(rec.length, 4);
    const loc = offsetToLineCol(source, rec.offset);
    const site = source.indexOf("a.get(j)");
    assert.ok(site >= 0, "the pinned access text is present");
    assert.equal(loc.line, offsetToLineCol(source, site).line,
      "the record's offset maps to the access's own line");
    assert.equal(source.slice(rec.offset, rec.offset + 8).startsWith("a.get(j)"), true);
  });

  it("a slice window past a guarded build's length keeps the range check and traps", async () => {
    // The proven length would have made `a[0..n]` exact; with the law voided
    // the window's end check runs and the slice machinery traps with the
    // owner's actual length (the record spells the range's start and the
    // owner's length).
    const source = `${guardedBuild}
  let mut s = 0;
  for x in a[0..n] {
    s += x;
  }
  s
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.length, 2, "the record names the owner's actual length");
    const loc = offsetToLineCol(source, rec.offset);
    const site = source.indexOf("a[0..n]");
    assert.ok(site >= 0, "the pinned access text is present");
    assert.equal(loc.line, offsetToLineCol(source, site).line,
      "the record's offset maps to the access's own line");
    assert.equal(source.slice(rec.offset, rec.offset + 8).startsWith("a[0..n]"), true);
  });

  it("the same slice exactly at the guarded build's length computes the exact values", async () => {
    const source = `${guardedBuild}
  let mut s = 0;
  for x in a[0..2] {
    s += x;
  }
  s
}`;
    assert.equal(await runMain(source), 1);
  });
});

describe("bounds: the build law's fact does not transfer across receivers", () => {
  it("a consumer over the tied bound reading an untied array keeps its check and traps at (3, 3)", async () => {
    // b holds three constants — no build loop ties its length to n. A fact
    // that keyed on the bound value alone would prove len(b) == 6.
    const source = `fn main() -> i32 {
  let n = 6;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  let mut b: Array[i32] = Array.new();
  b.push(9);
  b.push(9);
  b.push(9);
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += b.get(j);
    j += 1;
  }
  s
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 3);
    assert.equal(rec.length, 3);
    const loc = offsetToLineCol(source, rec.offset);
    const site = source.indexOf("b.get(j)");
    assert.ok(site >= 0, "the pinned access text is present");
    assert.equal(loc.line, offsetToLineCol(source, site).line,
      "the record's offset maps to the access's own line");
    assert.equal(source.slice(rec.offset, rec.offset + 8).startsWith("b.get(j)"), true);
  });

  it("a mixed loop (the tied and the untied receiver) traps at the untied get, not the tied one", async () => {
    // a.get(j) is in bounds for every j the loop runs; the first
    // out-of-bounds access in program order is b.get(3) — the record must
    // name b's get, wherever a's own checks went.
    const source = `fn main() -> i32 {
  let n = 6;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  let mut b: Array[i32] = Array.new();
  b.push(9);
  b.push(9);
  b.push(9);
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a.get(j) + b.get(j);
    j += 1;
  }
  s
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 3);
    assert.equal(rec.length, 3);
    const loc = offsetToLineCol(source, rec.offset);
    const site = source.indexOf("b.get(j)");
    assert.ok(site >= 0, "the pinned access text is present");
    assert.equal(loc.line, offsetToLineCol(source, site).line,
      "the record's offset maps to the access's own line");
    assert.equal(source.slice(rec.offset, rec.offset + 16).startsWith("b.get(j)"), true);
  });

  it("a filled twin shorter than the tied bound traps at its own first out-of-bounds access", async () => {
    // Array.new(3, 7) creates length 3 with no build loop — the creation is
    // not the build law's shape, and the tie must not ride the bound value.
    const source = `fn main() -> i32 {
  let n = 6;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  let b: Array[i32] = Array.new(3, 7);
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a.get(j) + b.get(j);
    j += 1;
  }
  s
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 3);
    assert.equal(rec.length, 3);
    const loc = offsetToLineCol(source, rec.offset);
    const site = source.indexOf("b.get(j)");
    assert.ok(site >= 0, "the pinned access text is present");
    assert.equal(loc.line, offsetToLineCol(source, site).line,
      "the record's offset maps to the access's own line");
    assert.equal(source.slice(rec.offset, rec.offset + 16).startsWith("b.get(j)"), true);
  });

  it("the same filled twin at the tied bound computes the exact values (the prelude's guard passes)", async () => {
    const source = `fn main() -> i32 {
  let n = 6;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  let b: Array[i32] = Array.new(n, 7);
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a.get(j) + b.get(j);
    j += 1;
  }
  s
}`;
    assert.equal(await runMain(source), 57);
  });

  it("the build bound of one array is a len read of another: the identity refuses and the trap is exact", async () => {
    // m = a.len() names a's length by the read law; b's build bound is
    // m - 2, so the build fact keys on the subtraction, not on m. A
    // consumer over m reading b has no fact for it — the prelude's guard
    // compares len(b) = 4 against 6 and spells the checked spelling's own
    // record (4, 4).
    const source = `fn main() -> i32 {
  let n = 6;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  let m = a.len();
  let mut b: Array[i32] = Array.new();
  let mut k = 0;
  while k < m - 2 {
    b.push(k);
    k += 1;
  }
  let mut s = 0;
  let mut p = 0;
  while p < m {
    s += b.get(p);
    p += 1;
  }
  s
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 4);
    assert.equal(rec.length, 4);
    const loc = offsetToLineCol(source, rec.offset);
    const site = source.indexOf("b.get(p)");
    assert.ok(site >= 0, "the pinned access text is present");
    assert.equal(loc.line, offsetToLineCol(source, site).line,
      "the record's offset maps to the access's own line");
    assert.equal(source.slice(rec.offset, rec.offset + 8).startsWith("b.get(p)"), true);
  });

  it("the same identity shape inside the bounds computes the exact values", async () => {
    // b built over m (a's exact length): b's own law ties its length to m,
    // b's consumer elides against it, and a's consumer over m runs the
    // plain checks (m names a by the read law, but the site's receiver is a
    // — the identity gate holds) — both sums exact.
    const source = `fn main() -> i32 {
  let n = 6;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  let m = a.len();
  let mut b: Array[i32] = Array.new();
  let mut k = 0;
  while k < m {
    b.push(k * 2);
    k += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < m {
    s += b.get(j);
    j += 1;
  }
  let mut t = 0;
  let mut p = 0;
  while p < m {
    t += a.get(p);
    p += 1;
  }
  s + t
}`;
    assert.equal(await runMain(source), 45);
  });
});

describe("bounds: the build loop's own body keeps its mutation checks", () => {
  it("a set before the push inside the build loop keeps its check and traps at (0, 0)", async () => {
    // At i = 0 the array holds nothing: the set is the first out-of-bounds
    // access. The build law's fact establishes at the loop's EXIT — a
    // stability stretch that swept the build's own body would prove the set
    // against the final length and swallow this trap.
    const source = `fn main() -> i32 {
  let n = 4;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.set(i, i);
    a.push(i);
    i += 1;
  }
  0
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 0);
    assert.equal(rec.length, 0);
    const loc = offsetToLineCol(source, rec.offset);
    const site = source.indexOf("a.set(i, i)");
    assert.ok(site >= 0, "the pinned access text is present");
    assert.equal(loc.line, offsetToLineCol(source, site).line,
      "the record's offset maps to the access's own line");
    assert.equal(source.slice(rec.offset, rec.offset + 11).startsWith("a.set(i, i)"), true);
  });

  it("a set after the push at a fixed index runs the exact values", async () => {
    // The set's index is a constant the build never makes dead: the push
    // grows the length under it. a holds [300, 1, 2, 3].
    const source = `fn main() -> i32 {
  let n = 4;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    a.set(0, i * 100);
    i += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a.get(j);
    j += 1;
  }
  s
}`;
    assert.equal(await runMain(source), 306);
  });

  it("a set at the counter after the push runs the exact values", async () => {
    // The set's index equals the pre-push length — always in bounds; the
    // values pin the store order (push, then overwrite at the same index).
    const source = `fn main() -> i32 {
  let n = 4;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    a.set(i, i * 100);
    i += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a.get(j);
    j += 1;
  }
  s
}`;
    assert.equal(await runMain(source), 600);
  });
});

describe("bounds: the build law's shapes run the exact push semantics", () => {
  it("nested build loops: each array's length is exact, the reads compute exactly", async () => {
    // a holds n = 3 elements, b holds n * m = 12 — b's per-iteration build
    // is not the law's shape (the inner exit does not dominate the return),
    // so b's consumer over m rides its own checks and the values stay.
    const source = `fn main() -> i32 {
  let n = 3;
  let m = 4;
  let mut a: Array[i32] = Array.new();
  let mut b: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    let mut j = 0;
    while j < m {
      b.push(j);
      j += 1;
    }
    a.push(i);
    i += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < m {
    s += b.get(j);
    j += 1;
  }
  s + a.get(0) + a.get(2)
}`;
    assert.equal(await runMain(source), 8);
  });

  it("a zero-trip build (n = 0): the first element access keeps its check and traps at (0, 0)", async () => {
    const source = `fn main() -> i32 {
  let n = 0;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  a.get(0)
}`;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 0);
    assert.equal(rec.length, 0);
    const loc = offsetToLineCol(source, rec.offset);
    const site = source.indexOf("a.get(0)");
    assert.ok(site >= 0, "the pinned access text is present");
    assert.equal(loc.line, offsetToLineCol(source, site).line,
      "the record's offset maps to the access's own line");
    assert.equal(source.slice(rec.offset, rec.offset + 8).startsWith("a.get(0)"), true);
  });

  it("a zero-trip build's vacuous consumer computes 0 without touching the array", async () => {
    const source = `fn main() -> i32 {
  let n = 0;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a.get(j);
    j += 1;
  }
  s
}`;
    assert.equal(await runMain(source), 0);
  });

  it("the step-before-push order builds the exact length and the exact values", async () => {
    // The build law fires for this order too (one push per iteration, the
    // length equal to the bound at exit); the element values pin the push
    // semantics — the presize rewrite refuses the order (its own order
    // law, presize.test.ts), so the pushes stay and the sum is exact.
    const source = `fn main() -> i32 {
  let n = 5;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    i += 1;
    a.push(i * 10);
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a.get(j);
    j += 1;
  }
  s
}`;
    assert.equal(await runMain(source), 150);
  });

  it("two build loops on two bounds: both consumers read the exact values", async () => {
    const source = `fn main() -> i32 {
  let n = 6;
  let m = 4;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  let mut b: Array[i32] = Array.new();
  let mut k = 0;
  while k < m {
    b.push(k * 2);
    k += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a.get(j);
    j += 1;
  }
  let mut t = 0;
  let mut p = 0;
  while p < m {
    t += b.get(p);
    p += 1;
  }
  s + t
}`;
    assert.equal(await runMain(source), 27);
  });

  it("a Bytes build loop's consumer reads the exact values", async () => {
    const source = `fn main() -> i32 {
  let n = 5;
  let mut a: Bytes = Bytes.new();
  let mut i = 0;
  while i < n {
    a.push(i * 2);
    i += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a.get(j);
    j += 1;
  }
  s
}`;
    assert.equal(await runMain(source), 20);
  });

  it("a parameter-bounded build's consumer reads the exact values", async () => {
    const source = `fn f(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i + 1);
    i += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a.get(j);
    j += 1;
  }
  s
}
fn main() -> i32 {
  f(4)
}`;
    assert.equal(await runMain(source), 10);
  });

  it("a live len read as the consumer's bound: the exact values over the built array", async () => {
    const source = `fn main() -> i32 {
  let n = 6;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i * 2);
    i += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < a.len() {
    s += a.get(j);
    j += 1;
  }
  s
}`;
    assert.equal(await runMain(source), 30);
  });

  it("a push after the build and before the len-bound consumer: the consumer sees the grown length", async () => {
    // The build law's fact is about the bound n; the consumer's bound is
    // the live len read (6), not the law's n (4) — the reads cover the
    // grown array exactly.
    const source = `fn main() -> i32 {
  let n = 4;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  a.push(100);
  a.push(101);
  let mut s = 0;
  let mut j = 0;
  while j < a.len() {
    s += a.get(j);
    j += 1;
  }
  s
}`;
    assert.equal(await runMain(source), 207);
  });

  it("a pop between the build and the len-bound consumer: the consumer sees the shrunk length", async () => {
    const source = `fn main() -> i32 {
  let n = 4;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  a.pop();
  let mut s = 0;
  let mut j = 0;
  while j < a.len() {
    s += a.get(j);
    j += 1;
  }
  s
}`;
    assert.equal(await runMain(source), 3);
  });

  it("a second build loop on the same array: the appended values read exactly (the double-build refusal)", async () => {
    // The second loop's pushes void the first build's law (the array's
    // length is n + 2, not n); the consumer's bound n + 2 carries no fact
    // and the values pin the appended tail.
    const source = `fn main() -> i32 {
  let n = 4;
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  let mut k = 0;
  while k < 2 {
    a.push(100 + k);
    k += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n + 2 {
    s += a.get(j);
    j += 1;
  }
  s
}`;
    assert.equal(await runMain(source), 207);
  });
});
