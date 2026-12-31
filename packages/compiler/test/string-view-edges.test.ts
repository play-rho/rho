import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * The string's no-view seam and the collection sharing law — the edges the
 * owning suites split across files and never pin together:
 *
 * - a string refuses both view spellings (`s[a..b]` and `s[i]`), each with
 *   the fix-naming refusal the slice surface pins for `Blob` and the fixed
 *   arrays but never for `string` (slices.test.ts holds the Slice[T]
 *   placement laws; bracket-range and feature-edges-audit hold the other
 *   types' creation refusals);
 * - the near-misses compile and RUN: an Array and Bytes slice view answer
 *   their windows exactly, and the string's own readers (`charAt`,
 *   `byteAt`) answer across a mixed-width string, past its end and on the
 *   empty string;
 * - the assignment sharing law runs: two bindings of one Array[T] name one
 *   array — a `push` through the second name grows the first — while the
 *   immutable alias refuses the write and `clone()` breaks the sharing;
 * - the Option-of-collection edge: `None` and `Some(empty)` are distinct
 *   values that both answer, and equal-content options compare equal.
 *
 * Every run asserts the leak counter — the shared array's push, the clone
 * and the option payloads are heap objects, so a lost drop shows up live.
 */

interface Diag {
  code: string;
  severity: string;
  message: string;
  start: number;
  end: number;
}

function errorsOf(source: string): Diag[] {
  return check(source).diagnostics.filter((d) => d.severity === "error") as Diag[];
}

function expectExactDiag(
  source: string,
  code: string,
  message: string,
  span?: [number, number],
): void {
  const diags = errorsOf(source);
  const hit = diags.find((d) => d.message === message);
  assert.ok(hit !== undefined, `expected '${message}' in: ${JSON.stringify(diags)}`);
  assert.equal(hit.code, code, `wrong code for '${message}'`);
  if (span !== undefined) {
    assert.equal(hit.start, span[0], `wrong span start for '${message}'`);
    assert.equal(hit.end, span[1], `wrong span end for '${message}'`);
  }
}

async function runMain(source: string): Promise<{ value: number | bigint; stdout: string }> {
  const compiled = compile(source);
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  assert.equal(
    compiled.rcVerify?.ok,
    true,
    `RC balance failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
  );
  let stdout = "";
  const instance = await instantiateRho(compiled.wasm!.slice(), (text, fd) => {
    if (fd === 1) stdout += text;
  });
  const ret = (instance.exports["main"] as () => unknown)();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  assert.equal(live, 0, "the program must end with zero live objects");
  return { value: ret as number | bigint, stdout };
}

const STRING_SLICE_MSG =
  "cannot slice a value of type 'string'; strings have no slice view — walk chars with for..in or copy through bytes with strIntoBytes(s)";
const STRING_INDEX_MSG =
  "cannot index a value of type 'string'; use for..in to walk characters, s.charAt(i) for one character, or s.byteAt(i) for one byte";

describe("string views: the no-view refusals", () => {
  it("s[1..3] refuses with the no-slice-view law, span on the sliced value", () => {
    const src = `fn main() -> i32 { let s = "hello"; return s[1..3].len(); }`;
    // The refusal's span is the sliced value itself: 's' at offset 43.
    expectExactDiag(src, "E0222", STRING_SLICE_MSG, [43, 44]);
  });

  it("s[0] refuses with the index law naming the three readers", () => {
    const src = `fn main() -> i32 { let s = "hello"; return 0; }\nfn other() -> i32 { let s = "hi"; let c = s[0]; return 0; }`;
    const diags = errorsOf(src);
    const hit = diags.find((d) => d.message === STRING_INDEX_MSG);
    assert.ok(hit !== undefined, `expected the index refusal in: ${JSON.stringify(diags)}`);
    assert.equal(hit.code, "E0208");
  });

  it("both refusals fire from the language law, not one shape: a parameter string too", () => {
    const slice = errorsOf(
      `fn f(s: string) -> i32 { return s[0..1].len(); }\nfn main() -> i32 { return 0; }`,
    );
    assert.ok(slice.some((d) => d.message === STRING_SLICE_MSG && d.code === "E0222"));
    const index = errorsOf(
      `fn f(s: string) -> i32 { return s[0] as i32; }\nfn main() -> i32 { return 0; }`,
    );
    assert.ok(index.some((d) => d.message === STRING_INDEX_MSG && d.code === "E0208"));
  });
});

describe("string views: the near-misses run", () => {
  it("an Array slice answers its window exactly and leak-free", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let a: Array[i32] = [1, 2, 3, 4];
        let s = a[1..3];
        let mut sum = 0;
        for v in s { sum += v; }
        return sum * 10 + s.len();
      }
    `);
    assert.equal(ran.value, 52);
  });

  it("a Bytes slice answers its window and its bytes", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let b = "abcd".intoBytes();
        let s = b[1..3];
        return s.len() * 100 + s[0] as i32 * 10 + s[1] as i32;
      }
    `);
    assert.equal(ran.value, 1279);
  });

  it("charAt reads across a mixed-width string by scalars, answers None past the end and on the empty string", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let s = "a\\u{1D11E}b";
        let mut acc = 0;
        match s.charAt(0) { Some(c) => { if c == 'a' { acc += 1; } } None => { acc += 100; } }
        match s.charAt(1) { Some(c) => { if c == '\\u{1D11E}' { acc += 10; } } None => { acc += 100; } }
        match s.charAt(2) { Some(c) => { if c == 'b' { acc += 100; } } None => { acc += 1000; } }
        match s.charAt(3) { Some(_) => { acc += 10000; } None => {} }
        match "".charAt(0) { Some(_) => { acc += 100000; } None => {} }
        return acc;
      }
    `);
    assert.equal(ran.value, 111);
  });

  it("byteAt reads the exact UTF-8 bytes of a multibyte string", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let s = "a\\u{00E9}";
        return s.byteAt(0) as i32 * 100000 + s.byteAt(1) as i32 * 100 + s.byteAt(2) as i32;
      }
    `);
    assert.equal(ran.value, 9719669);
  });
});

describe("the collection sharing law", () => {
  it("two bindings of one Array name one array: the push grows both, leak-free", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let a: Array[i32] = [1, 2, 3];
        let mut b = a;
        b.push(4);
        let mut reads = 0;
        if a.len() == 4 { reads += 1; }
        if b.len() == 4 { reads += 10; }
        if a[3] == 4 { reads += 100; }
        if b[0] == 1 { reads += 1000; }
        return reads;
      }
    `);
    assert.equal(ran.value, 1111);
  });

  it("the immutable alias refuses the mut call, naming the second binding", () => {
    const diags = errorsOf(
      `fn main() -> i32 { let a: Array[i32] = [1, 2, 3]; let b = a; b.push(4); return a.len(); }`,
    );
    const hit = diags.find((d) =>
      d.message.startsWith("receiver of a mut call must be a mutable place: 'b' is immutable"),
    );
    assert.ok(hit !== undefined, `expected the alias refusal in: ${JSON.stringify(diags)}`);
    assert.equal(hit.code, "E0217");
  });

  it("clone breaks the sharing: the copy grows alone and the original keeps its own length", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let a: Array[i32] = [1, 2, 3];
        let mut c = a.clone();
        c.push(5);
        c.push(6);
        let mut reads = 0;
        if a.len() == 3 { reads += 1; }
        if c.len() == 5 { reads += 10; }
        if a[2] == 3 { reads += 100; }
        if c[4] == 6 { reads += 1000; }
        return reads;
      }
    `);
    assert.equal(ran.value, 1111);
  });
});

describe("the Option-of-collection edge", () => {
  it("None and Some(empty) are distinct values, both arms answer, leak-free", async () => {
    const ran = await runMain(`
      fn lenOf(o: Option[Array[i32]]) -> i32 {
        match o {
          Some(a) => { return 100 + a.len(); }
          None => { return 1; }
        }
      }
      fn main() -> i32 {
        let n: Option[Array[i32]] = None;
        let e: Option[Array[i32]] = Some([]);
        let mut reads = 0;
        if lenOf(n) == 1 { reads += 1; }
        if lenOf(e) == 100 { reads += 10; }
        if n != e { reads += 100; }
        if n == None { reads += 1000; }
        return reads;
      }
    `);
    assert.equal(ran.value, 1111);
  });

  it("equal-content string options compare equal across distinct allocations", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let a: Option[string] = Some("he" + "llo");
        let b: Option[string] = Some("hello");
        let n: Option[string] = None;
        let mut reads = 0;
        if a == b { reads += 1; }
        if n != a { reads += 10; }
        if a == Some("hello") { reads += 100; }
        return reads;
      }
    `);
    assert.equal(ran.value, 111);
  });
});
