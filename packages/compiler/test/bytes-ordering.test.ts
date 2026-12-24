import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  check,
  compile,
  compileProject,
  instantiateRho,
  type ProjectOptions,
} from "../src/index.js";

/**
 * The builtin `Bytes` ordering: `<`, `<=`, `>`, `>=` compare lexicographic
 * by unsigned byte, the shorter operand ordering first on a prefix tie —
 * the standard byte-string order, the content law `==` spells bytewise
 * extended to a total order. Every runtime test compiles, statically
 * verifies RC balance, runs, and pins zero live objects — the ordering
 * sites borrow both operands (the runtime compare reads without
 * consuming), exactly the shape where a dropped or double-held reference
 * hides. Ordering stays Bytes-only: `Array[T]` and tuples are
 * equality-only, and a mixed-type operand refuses with the pointed
 * message.
 */

// dist/test/ → dist → the compiler package → packages → the repo root
const REPO_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "..", "..");

/** The toolchain's own std sort: the e2e orders real `Bytes` through it. */
const STD_SORT = readFileSync(join(REPO_ROOT, "packages", "std", "src", "sort.rho"), "utf8");

async function runMain(
  source: string,
  expected: number | bigint,
  wantOutput?: string,
): Promise<string> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);

  let out = "";
  const instance = await instantiateRho(result.wasm.slice(), (t) => {
    out += t;
  });
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  if (typeof expected === "bigint" || typeof value === "bigint") {
    assert.equal(BigInt(value), BigInt(expected));
  } else {
    assert.equal(value, expected);
  }
  assert.equal(live(), 0, "program must end with zero live objects");
  if (wantOutput !== undefined) {
    assert.equal(out, wantOutput);
  }
  return out;
}

function reject(source: string, messagePart: string): void {
  const result = check(source);
  assert.equal(result.ok, false, "expected the program to be rejected");
  assert.ok(
    result.diagnostics.some((d) => d.message.includes(messagePart)),
    JSON.stringify(result.diagnostics),
  );
}

/** An in-memory resolver over a map of file name -> source. */
function files(map: Record<string, string>): NonNullable<ProjectOptions["resolve"]> {
  return (path) => map[path.replace(/^\.\//, "")] ?? null;
}

/** Two single-byte buffers; `0x80`-shaped bytes pin the unsigned law. */
const TWO_BYTES = `
fn main() -> i32 {
  let mut a = Bytes.new();
  a.push(0x7f);
  let mut b = Bytes.new();
  b.push(0x80);
  let mut acc = 0;
  if a < b { acc += 1; }
  if b > a { acc += 10; }
  if a <= b { acc += 100; }
  if b >= a { acc += 1000; }
  if !(b < a) { acc += 10000; }
  if !(a > b) { acc += 100000; }
  if !(a >= b) { acc += 1000000; }
  if !(b <= a) { acc += 10000000; }
  acc
}
`;

describe("Bytes ordering", () => {
  it("orders by unsigned byte: 0x7f < 0x80 on all four operators", async () => {
    // The signed reading of the byte words would answer every arm the
    // other way around (127 vs -128): the composite pins the unsigned law.
    await runMain(TWO_BYTES, 11111111);
  });

  it("answers the prefix tie with the shorter operand first", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut a = Bytes.new();
        a.push(1);
        let mut b = Bytes.new();
        b.push(1);
        b.push(0);
        let mut acc = 0;
        if a < b { acc += 1; }
        if b > a { acc += 10; }
        if a <= b { acc += 100; }
        if b >= a { acc += 1000; }
        if !(b < a) && !(b <= a) { acc += 100000; }
        acc
      }
      `,
      101111,
    );
  });

  it("answers equal buffers consistently with == on every operator", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut a = Bytes.new();
        a.push(0xe2);
        a.push(0x82);
        a.push(0xac);
        let mut b = Bytes.new();
        b.push(0xe2);
        b.push(0x82);
        b.push(0xac);
        let mut acc = 0;
        if a == b && !(a != b) { acc += 1; }
        if !(a < b) && !(a > b) { acc += 10; }
        if a <= b && a >= b { acc += 100; }
        acc
      }
      `,
      111,
    );
  });

  it("answers the empty buffer: it orders before any non-empty peer", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut e1 = Bytes.new();
        let mut e2 = Bytes.new();
        let mut one = Bytes.new();
        one.push(0);
        let mut acc = 0;
        if e1 == e2 && e1 <= e2 && e1 >= e2 && !(e1 < e2) && !(e1 > e2) { acc += 1; }
        if e1 < one && one > e1 && e1 <= one && one >= e1 { acc += 10; }
        acc
      }
      `,
      11,
    );
  });

  it("lets the first differing byte decide across multibyte shapes", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut euro = Bytes.new();
        euro.push(0xe2);
        euro.push(0x82);
        euro.push(0xac);
        let mut smile = Bytes.new();
        smile.push(0xf0);
        smile.push(0x9f);
        smile.push(0x98);
        smile.push(0x80);
        let mut acc = 0;
        if euro < smile { acc += 1; }
        if smile > euro { acc += 10; }
        if !(smile < euro) { acc += 100; }
        acc
      }
      `,
      111,
    );
  });

  it("consumes nothing: comparisons answer right after operands crossed calls", async () => {
    // `lo`/`mid`/`hi` ride through two calls first (a call borrows its
    // arguments; the caller keeps ownership) and the comparisons still
    // answer the true order — the borrowed-operand lowering neither drops
    // nor double-holds, which the leak check pins.
    await runMain(
      `
      fn pick(mid: Bytes, lo: Bytes, hi: Bytes) -> i32 {
        if lo < mid && mid < hi {
          1
        } else {
          0
        }
      }
      fn main() -> i32 {
        let mut lo = Bytes.new();
        lo.push(1);
        let mut mid = Bytes.new();
        mid.push(2);
        let mut hi = Bytes.new();
        hi.push(3);
        let a = pick(mid, lo, hi);
        let b = pick(mid, lo, hi);
        let mut ascending = lo < mid;
        ascending = mid < hi;
        a * 10 + b + (if ascending { 1 } else { 0 })
      }
      `,
      12,
    );
  });

  it("refuses a mixed-type operand with the pointed message", () => {
    reject(
      `
      fn main() -> i32 {
        let mut b = Bytes.new();
        b.push(1);
        if b < 2 {
          return 1;
        }
        0
      }
      `,
      "cannot compare values of type 'Bytes' and 'i32' with '<'",
    );
    reject(
      `
      fn main() -> bool {
        let mut b = Bytes.new();
        b.push(1);
        b >= "x"
      }
      `,
      "cannot compare values of type 'Bytes' and 'string' with '>='",
    );
  });

  it("keeps Array and tuple ordering refused (equality-only)", () => {
    reject(
      `
      fn main() -> bool {
        let xs: Array[i32] = [1, 2];
        let ys: Array[i32] = [1, 3];
        xs < ys
      }
      `,
      "cannot compare values of type 'Array[i32]' and 'Array[i32]' with '<'",
    );
    reject(
      `
      fn main() -> bool {
        let mut b = Bytes.new();
        b.push(1);
        let xs: Array[i32] = [1];
        b <= xs
      }
      `,
      "cannot compare values of type 'Bytes' and 'Array[i32]' with '<='",
    );
  });

  it("sorts an Array[Bytes] through std/sort with the operator as the predicate", async () => {
    let out = "";
    const project = compileProject(
      `
      import "std/sort";

      fn lessBytes(a: Bytes, b: Bytes) -> bool {
        a < b
      }

      fn describe(bs: Bytes) -> string {
        let mut s = "len=\${bs.len()}";
        if bs.len() > 0 {
          s += " first=\${bs[0]} last=\${bs[bs.len() - 1]}";
        }
        s
      }

      fn main() -> i32 {
        let mut hi = Bytes.new();
        hi.push(0x02);
        let mut empty = Bytes.new();
        let mut ff = Bytes.new();
        ff.push(0x01);
        ff.push(0xff);
        let mut one = Bytes.new();
        one.push(0x01);
        let mut ffx = Bytes.new();
        ffx.push(0x01);
        ffx.push(0xff);
        ffx.push(0x00);
        let xs: Array[Bytes] = [hi, empty, ff, one, ffx];
        for bs in sort.sortBy(xs, lessBytes) {
          println(describe(bs));
        }
        0
      }
      `,
      { resolve: files({ "std/sort.rho": STD_SORT }) },
    );
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
    );
    assert.ok(project.result.rcVerify?.ok, "RC verify failed");
    const instance = await instantiateRho(project.result.wasm!.slice(), (t) => {
      out += t;
    });
    const main = instance.exports["main"] as () => number | bigint;
    assert.equal(main(), 0);
    assert.equal(
      out,
      [
        "len=0",
        "len=1 first=1 last=1",
        "len=2 first=1 last=255",
        "len=3 first=1 last=0",
        "len=1 first=2 last=2",
        "",
      ].join("\n"),
      "the sorted order is empty < 01 < 01 ff < 01 ff 00 < 02",
    );
    const live = instance.exports["__rho_live_objects"] as () => number;
    assert.equal(live(), 0, "program must end with zero live objects");
  });

  it("decides a multibyte tie at an interior 0x80 byte by the unsigned law", async () => {
    // The first bytes tie; the deciding byte is 0x7f vs 0x80 — the signed
    // reading of the byte words would order [1, 0x80, 0] FIRST (-128 < 127),
    // so the composite pins the unsigned law where it actually decides.
    await runMain(
      `
      fn main() -> i32 {
        let mut lo = Bytes.new();
        lo.push(1); lo.push(0x7f); lo.push(2);
        let mut hi = Bytes.new();
        hi.push(1); hi.push(0x80); hi.push(0);
        let mut acc = 0;
        if lo < hi { acc += 1; }
        if hi > lo { acc += 10; }
        if lo <= hi && hi >= lo { acc += 100; }
        if !(hi < lo) && !(lo >= hi) { acc += 1000; }
        acc
      }
      `,
      1111,
    );
  });

  it("orders fresh call-result operands without dropping or double-holding them", async () => {
    // Every operand is a call result — a value no binding owns. The borrowed
    // lowering must neither drop one early nor hold one twice; the leak
    // check pins the balance.
    await runMain(
      `
      fn mk(v: i32) -> Bytes {
        let mut b = Bytes.new();
        b.push(v);
        return b;
      }
      fn main() -> i32 {
        let mut acc = 0;
        if mk(1) < mk(2) { acc += 1; }
        if mk(2) > mk(1) { acc += 10; }
        if mk(5) <= mk(5) && mk(5) >= mk(5) { acc += 100; }
        if mk(3) != mk(4) { acc += 1000; }
        acc
      }
      `,
      1111,
    );
  });

  it("sorts mixed-length keys that tie at every position, through the predicate", async () => {
    // Every pair in the input ties somewhere: 7f vs 7f7f7f (prefix tie),
    // 7f7f7f vs 7f7f80 (tie at two positions, the third byte decides — the
    // interior 0x80 again), 7f80 vs 7f7f80 (tie at one position), 80 last
    // (the unsigned boundary). The sort's answer is the total order's.
    let out = "";
    const project = compileProject(
      `
      import "std/sort";

      fn lessBytes(a: Bytes, b: Bytes) -> bool {
        a < b
      }

      fn spell(bs: Bytes) -> string {
        let mut s = "";
        let mut i = 0;
        while i < bs.len() {
          if i > 0 { s += " "; }
          s += "\${bs[i]}";
          i += 1;
        }
        s
      }

      fn main() -> i32 {
        let mut a = Bytes.new(); a.push(0x7f);
        let mut b = Bytes.new(); b.push(0x80);
        let mut c = Bytes.new(); c.push(0x7f); c.push(0x80);
        let mut d = Bytes.new(); d.push(0x7f); d.push(0x7f); d.push(0x80);
        let mut e = Bytes.new(); e.push(0x7f); e.push(0x7f); e.push(0x7f);
        let xs: Array[Bytes] = [b, e, a, d, c];
        for bs in sort.sortBy(xs, lessBytes) {
          println(spell(bs));
        }
        0
      }
      `,
      { resolve: files({ "std/sort.rho": STD_SORT }) },
    );
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
    );
    assert.ok(project.result.rcVerify?.ok, "RC verify failed");
    const instance = await instantiateRho(project.result.wasm!.slice(), (t) => {
      out += t;
    });
    const main = instance.exports["main"] as () => number | bigint;
    assert.equal(main(), 0);
    assert.equal(
      out,
      ["127", "127 127 127", "127 127 128", "127 128", "128", ""].join("\n"),
      "ties at every position: prefix length, then the first differing unsigned byte",
    );
    const live = instance.exports["__rho_live_objects"] as () => number;
    assert.equal(live(), 0, "program must end with zero live objects");
  });
});