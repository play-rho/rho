import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * Induction-address strength reduction. Every counting loop whose element
 * sites the hoist claimed and whose indexes resolve to `m * i + R` over the
 * induction gets one loop-carried address register per site; the register's
 * lockstep with the induction is the soundness law, so every test here pins
 * either the register's presence (the IR carries `addrLocal`) or — for the
 * refused shapes — its absence with the exact value a run must still produce.
 *
 * The refused shapes below are the ones the register law cannot hold across:
 * a `continue` path that duplicates the induction's step (the register would
 * advance once while the induction advances twice), a site whose hoisted
 * pointer word the hoist wrote for an inner loop (the word does not exist
 * before the outer loop's prologue would read it), an index independent of
 * the induction (nothing to reduce), and a non-affine index.
 */

/** The main function's element-access calls, with their annotations. */
function siteInstrs(ir: NonNullable<ReturnType<typeof compile>["ir"]>): { func: string; addr: boolean }[] {
  const out: { func: string; addr: boolean }[] = [];
  const walk = (instrs: any[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call" && /rho_(array|bytes)_(get|set)/.test(instr.func)) {
        out.push({ func: instr.func, addr: instr.addrLocal !== undefined });
      } else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  for (const fn of ir.funcs) walk(fn.body);
  return out;
}

async function runMain(source: string): Promise<unknown> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
  assert.ok(result.rcVerify?.ok, "RC balance must verify");
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const value = (instance.exports["main"] as () => unknown)();
  assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "leaked objects");
  return value;
}

function buildList(n: number): string {
  const lines = ["  let mut a: Array[i32] = Array.new();"];
  for (let i = 0; i < n; i++) lines.push(`  a.push(${i * 2});`);
  return lines.join("\n");
}

describe("strength: the register fires", () => {
  it("a manual counting loop reduces its bare-counter site", () => {
    const result = compile(`fn main() -> i32 {
${buildList(8)}
  let mut s = 0;
  let mut i = 0;
  let n = a.len();
  while i < n { s += a.get(i); i += 1; }
  s
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const sites = siteInstrs(result.ir!);
    assert.ok(sites.every((s) => s.func.includes("_unchecked")), `elided: ${JSON.stringify(sites)}`);
    // The counting loop unrolls (unroll.ts): the group's two body copies and
    // the tail loop each carry the site. The group copies get their own
    // address registers (the register delta follows the induction's +2 step);
    // the tail's site is refused — its start is the group loop's exit write,
    // which the domination law will not chase across — and runs at most once,
    // so it keeps the plain arithmetic.
    assert.equal(sites.length, 3);
    assert.ok(sites[0]!.addr && sites[1]!.addr, "the group copies carry address registers");
    assert.ok(!sites[2]!.addr, "the tail's site refuses the register (start behind the group loop)");
  });

  it("a for-in loop reduces its implicit element read (const-init cursor)", () => {
    // The lowerer const-initializes a for-in's cursor temp directly — a
    // spelling the start law now resolves like the declare spelling.
    const result = compile(`fn main() -> i32 {
${buildList(8)}
  let mut s = 0;
  for v in a { s += v; }
  s
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const sites = siteInstrs(result.ir!);
    // Unrolled like the manual counting loop: one site per group copy plus
    // the tail's. The group copies register; the tail's start sits behind the
    // group loop, so the domination law refuses it its register.
    assert.equal(sites.length, 3);
    assert.ok(sites.every((s) => s.func.includes("_unchecked")), `elided: ${JSON.stringify(sites)}`);
    assert.ok(sites[0]!.addr && sites[1]!.addr, "the group copies carry address registers");
    assert.ok(!sites[2]!.addr, "the tail's site keeps the plain arithmetic");
  });

  it("a for-range loop over a const bound reduces its site (copy-init cursor)", () => {
    const result = compile(`fn main() -> i32 {
${buildList(8)}
  let mut s = 0;
  for i in 0..8 { s += a.get(i); }
  s
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const sites = siteInstrs(result.ir!);
    assert.equal(sites.length, 1);
    assert.ok(sites[0]!.addr, "the for-range site carries an address register");
  });

  it("the register's values are exact across a loop the inner pass skipped", async () => {
    // The nested shape: the inner loop's pass refuses the site (the index is
    // independent of the inner induction), the outer pass reduces it. Every
    // element must be read exactly twice (once per inner iteration).
    const value = await runMain(`fn main() -> i32 {
${buildList(4)}
  let mut sum = 0;
  for i in 0..4 {
    let mut j = 0;
    while j < 2 {
      sum += a.get(i);
      j += 1;
    }
  }
  sum
}`);
    assert.equal(value, (0 + 2 + 4 + 6) * 2);
  });

  it("the start form reads its write-once snapshots, not a re-derivation over a multi-write local", async () => {
    // THE FROZEN-VALUE LAW (the item-99 stage-C shape): the second loop's
    // induction starts at `intStart + intLen + 1`, where `intLen = i -
    // intStart` was computed from a MULTI-WRITE `i` that a later loop
    // advances again. The register base must read the frozen snapshots —
    // with the old descent the resolver canceled `i - intStart` into the
    // constant 0, dropped the intLen term from the base, and every read
    // landed intLen elements early. The push in the loop is what lets the
    // stage-C hoist qualify it (the push's args share no root with cs),
    // which is what makes the register reachable here at all.
    const src = `fn fracSum(text: string) -> i32 {
  let cs = text.chars();
  let n = cs.len();
  let mut i = 0;
  let intStart = 0;
  while i < n && cs[i] != '.' { i += 1; }
  let intLen = i - intStart;
  if i < n {
    let mut j = i + 1;
    while j < n && cs[j] != '#' { j += 1; }
    i = j;
  }
  let mut b: Array[i32] = Array.new();
  let mut k2 = intStart + intLen + 1;
  while k2 < n { b.push(cs[k2] as i32 - 48); k2 += 1; }
  let mut v = 0;
  for x in b { v = v * 10 + x; }
  v
}
fn main() -> i32 { fracSum("12.34") }`;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // The k2 loop's site carries the register. The scan loops' `&&`
    // conditions refuse the reducer's condition law; the closing for-in's
    // two unrolled copies add their own two register sites on b.
    const addrSites = siteInstrs(result.ir!).filter((s) => s.addr);
    assert.equal(addrSites.length, 3, `addr sites: ${JSON.stringify(siteInstrs(result.ir!))}`);
    const value = await runMain(src);
    assert.equal(value, 34, "the fraction digits must be read from intStart+intLen+1");
  });
});

describe("strength: the refusals", () => {
  it("a continue path that duplicates the step refuses the register", async () => {
    // The lowerer re-emits the step under the continue's guard `if`. Two
    // advancing writes mean the register cannot stay in lockstep, so the
    // site keeps its per-access address arithmetic — and the run must be
    // exact: the skipped element contributes nothing, the others once.
    const result = compile(`fn main() -> i32 {
${buildList(4)}
  let mut sum = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    if i == 0 { i += 1; continue; }
    sum += a.get(i);
    i += 1;
  }
  sum * 100 + i
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const sites = siteInstrs(result.ir!);
    assert.equal(sites.length, 1);
    assert.ok(!sites[0]!.addr, "the duplicated-step loop refuses the register");
    const value = await runMain(`fn main() -> i32 {
${buildList(4)}
  let mut sum = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    if i == 0 { i += 1; continue; }
    sum += a.get(i);
    i += 1;
  }
  sum * 100 + i
}`);
    assert.equal(value, (2 + 4 + 6) * 100 + 4);
  });

  it("a site whose hoisted pointer is an inner loop's word refuses the outer register", () => {
    // The hoist claimed the site for the inner loop, so the pointer word is
    // loaded inside the outer loop; an outer register would read it before
    // it exists. The site stays with the hoist's per-access header load.
    const result = compile(`fn main() -> i32 {
${buildList(4)}
  let mut sum = 0;
  for i in 0..4 {
    let mut j = 0;
    while j < 2 { sum += a.get(i); j += 1; }
  }
  sum
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const sites = siteInstrs(result.ir!);
    assert.equal(sites.length, 1);
    assert.ok(!sites[0]!.addr, "the inner-claimed pointer word refuses the outer register");
  });

  it("an index independent of the induction reduces nothing", () => {
    const result = compile(`fn main() -> i32 {
${buildList(4)}
  let mut s = 0;
  let mut k = 0;
  while k < 4 { s += a.get(0); k += 1; }
  s
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const sites = siteInstrs(result.ir!);
    assert.equal(sites.length, 1);
    assert.ok(!sites[0]!.addr, "m = 0: nothing to reduce");
  });

  it("a non-affine index refuses the register", () => {
    const result = compile(`fn main() -> i32 {
${buildList(8)}
  let mut s = 0;
  let mut k = 0;
  while k < 8 { s += a.get((k * 7) % 8); k += 1; }
  s
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const sites = siteInstrs(result.ir!);
    assert.equal(sites.length, 1);
    assert.ok(!sites[0]!.addr, "the modulo leaves affine form");
  });
});
