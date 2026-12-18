import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DIAGNOSTIC_CODES } from "../src/diagnostics.js";

/**
 * The numbering law, pinned against the registry itself (not a hand copy of
 * it): codes are grouped by phase into blocks, and inside a block the used
 * numbers are contiguous — the next new family takes the next unallocated
 * number, numbers are never reused and never skipped. A block therefore
 * never grows a hole, and the first free slot in each block is always the
 * documented next code. This is the production standard "error codes never
 * gap" encoded as a test: any allocation that skips a number, splits a
 * block, or leaves a catalog row half-filled fails here.
 *
 * The drift census (diagnostics-codes.test.ts) pins the SAME law from the
 * compiler side — that the compiled surface and the spec pages match the
 * table exactly. This file pins the table's internal shape, so the law holds
 * even for rows the other suites do not reach.
 */

/** A code's block: the letter plus the hundreds digit (`E0202` -> `E02`). */
function blockOf(code: string): string {
  return code.slice(0, 3);
}

/** The code's numeric part (`E0202` -> 202). */
function numberOf(code: string): number {
  return Number(code.slice(1));
}

/** The code for a block letter plus a number (`E`, 202 -> `E0202`). */
function codeOf(letter: string, n: number): string {
  return `${letter}${String(n).padStart(4, "0")}`;
}

describe("diagnostics numbering law", () => {
  it("every catalog entry carries phase, family, summary and example", () => {
    for (const row of DIAGNOSTIC_CODES) {
      assert.ok(row.phase.length > 0, `${row.code} needs a phase`);
      assert.ok(row.family.length > 0, `${row.code} needs a family`);
      assert.ok(row.summary.length > 0, `${row.code} needs a summary`);
      assert.ok(row.example.length > 0, `${row.code} needs an example message`);
    }
  });

  it("used numbers are contiguous inside each block: a block never grows a hole", () => {
    // A design may RESERVE the next code for a lane it names before it
    // lands — a reservation is a documented skip, not a hole, and the
    // contiguity walk steps over exactly the reserved numbers and nothing
    // else. No number is reserved right now: the data-layout trio landed
    // whole (E0215 fixed-array indexing, E0216 slice laws) and the
    // mut-self lane took E0217, so the block is contiguous through E0217.
    const reserved = new Set<string>([]);
    const blocks = new Map<string, number[]>();
    for (const row of DIAGNOSTIC_CODES) {
      const list = blocks.get(blockOf(row.code)) ?? [];
      list.push(numberOf(row.code));
      blocks.set(blockOf(row.code), list);
    }
    assert.ok(blocks.size >= 4, `expected at least four blocks, got ${blocks.size}`);
    for (const [block, numbers] of blocks) {
      numbers.sort((a, b) => a - b);
      assert.ok(
        new Set(numbers).size === numbers.length,
        `${block}: number ${codeOf(block[0]!, numbers[0]!)} range holds a duplicate`,
      );
      for (let i = 1; i < numbers.length; i++) {
        let expected = numbers[i - 1]! + 1;
        while (reserved.has(codeOf(block[0]!, expected))) expected++;
        assert.equal(
          numbers[i]!,
          expected,
          `${block}: gap between ${codeOf(block[0]!, numbers[i - 1]!)} and ${codeOf(block[0]!, numbers[i]!)} — numbers are never skipped (a skip needs a design-documented reservation, see \`reserved\`)`,
        );
      }
    }
  });

  it("the next new family takes the documented next code: W0203 for warnings, E0220 for the checker", () => {
    // The first free slot of a block IS its documented next code; the pin
    // holds that order against accidental renumbering. W0202 went to the
    // deprecation lint (the legacy bare constructor builtins), so the
    // warning block's next family takes W0203; E0213 went to the
    // build-feature-gates family (the simd-off surface rejection), E0214
    // to the value-type placements family (the value-struct lane's refusal
    // set), E0215 to the fixed-array indexing family (the compile-time
    // index law), E0216 to the slice laws family (the view's placement
    // and outlives refusals), E0217 to the top-level-constant family
    // (the scalar-literal initializer law), E0218 to the mutating-methods
    // family (the mut-self refusal set) and E0219 to the From conversion
    // impls family (the '?' operator's cross-error-type conversion
    // surface), so the checker block's next family takes E0220.
    // (the scalar-literal initializer law) and E0218 to the
    // mutating-methods family (the mut-self lane's refusal set) — so the
    // checker block's next family takes E0219.

    const firstFree = (letter: string, block: string): string => {
      const used = new Set(
        DIAGNOSTIC_CODES.filter((row) => row.code.startsWith(block)).map((row) =>
          numberOf(row.code),
        ),
      );
      const reserved =
        block === "E02" ? new Set([216]) : new Set<number>();
      let n = 100 * Number(block[2]);
      while (used.has(n) || reserved.has(n)) n++;
      return codeOf(letter, n);
    };
    const next = [firstFree("W", "W02"), firstFree("E", "E02")];
    assert.deepEqual(
      next,
      ["W0203", "E0220"],
      "the documented next-code order must match the first free slot of each block",
    );
  });

  it("a family owns exactly one code, and stays inside one block", () => {
    const byCode = new Map<string, string>();
    for (const row of DIAGNOSTIC_CODES) {
      const prev = byCode.get(row.code);
      assert.ok(
        prev === undefined,
        `${row.code} is claimed by both '${prev}' and '${row.family}'`,
      );
      byCode.set(row.code, row.family);
    }
    // A family may serve several phases that share a block (the driver's
    // families live in the checker's E02 block), but never two blocks: the
    // block is the family's home.
    const home = new Map<string, string>();
    for (const row of DIAGNOSTIC_CODES) {
      const prev = home.get(row.family);
      if (prev !== undefined) {
        assert.equal(
          blockOf(row.code),
          prev,
          `family '${row.family}' spans blocks ${prev} and ${blockOf(row.code)}`,
        );
      } else {
        home.set(row.family, blockOf(row.code));
      }
    }
  });
});
